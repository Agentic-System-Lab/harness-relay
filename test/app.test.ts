import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../src/server/errors';
import { removeTree } from '../src/server/fsRemove';
import { triggerKey } from '../src/shared/schedule';
import {
  type MessageChanges,
  ATTACHMENT_LIMITS,
  FILE_LIMITS,
  OPEN_PROVIDERS,
  SHARE_FILES_MAX,
  SHARE_FILES_MAX_BYTES,
  SHARE_FILE_MAX_BYTES,
  SHARE_FILE_REFUSED,
  SHARE_FILE_URL_MAX,
  SHARE_MAX_BYTES,
  DEFAULT_LIMITS,
  STOP_HELD,
  TEAM_WORKTREE,
  type ChatMessage,
  type CliLoginView,
  type Conversation,
  type ConversationSchedule,
  type ConversationSummary,
  type ProviderModels,
  type ServerLimits,
  type SettingsView,
  type ShareFileInfo,
  type TeamPreset,
  type TeamRevision,
  type WorkingDirectories,
} from '../src/shared/types';
import { shareFileHref, shareLinkUrl } from '../src/shared/share';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-app-')));
process.env.RELAY_DATA_DIR = join(root, 'data');

const { createApp, hookHash } = await import('../src/server/app');
const { AppPreviews } = await import('../src/server/appPreviews');
const { openDatabase, withholdFile } = await import('../src/server/db');
const { Hub } = await import('../src/server/hub');
const { t } = await import('../src/server/i18n');
const { Orchestrator } = await import('../src/server/orchestrator');
const { ProviderService } = await import('../src/server/providers');
const { SettingsStore } = await import('../src/server/settings');
const { Store } = await import('../src/server/store');
const { AgentRunError, runners } = await import('../src/server/agents');
const { NativeSetupService } = await import('../src/server/native');
const { AgentsViewSync } = await import('../src/server/agentsview');
const { expandPath, sameFolder } = await import('../src/server/validate');
const { attachmentsDir } = await import('../src/server/attachments');
const { readZip } = await import('./zipReader');
const { REVISER_BRIEFING } = await import('../src/server/planner');
const { ShareError } = await import('../src/server/share');
const { Updates } = await import('../src/server/updates');
type FolderPicker = import('../src/server/folderPicker').FolderPicker;

/** A folder dialog that is never there, so tests answer the same on any computer. */
const noPicker: FolderPicker = { available: () => false, pick: async () => [] };

let app: ReturnType<typeof createApp>;
let orchestrator: InstanceType<typeof Orchestrator>;
let store: InstanceType<typeof Store>;
let hub: InstanceType<typeof Hub>;
let project: string;
let n = 0;

// A fake CLI that writes a file, then waits until it is stopped.
beforeAll(() => {
  runners.claude = {
    provider: 'claude',
    async run(o) {
      writeFileSync(join(o.cwd, 'out.txt'), 'x\n');
      o.onEvent({ type: 'text', text: 'working…' });
      if (!o.signal?.aborted) await new Promise((r) => o.signal?.addEventListener('abort', r, { once: true }));
      throw new AgentRunError('stopped', true);
    },
  };
});

// An open agent's home keeps its config read-only (the model lookups write one): taken apart as runs leave it.
afterAll(() => removeTree(root, { restore: true }));

beforeEach(() => {
  const db = openDatabase(':memory:');
  const settings = new SettingsStore(db);
  store = new Store(db);
  hub = new Hub();
  orchestrator = new Orchestrator(store, hub, settings);
  app = createApp({ auth: null, store, settings, hub, orchestrator, providers: new ProviderService(settings), folderPicker: noPicker });
  project = join(root, `project-${++n}`);
  mkdirSync(project, { recursive: true });
});

const HOST = { host: '127.0.0.1:8787' };
const json = (method: string, body: unknown, headers: Record<string, string> = {}) => ({
  method,
  headers: { ...HOST, 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});
const get = (path: string, headers: Record<string, string> = {}) => app.request(path, { headers: { ...HOST, ...headers } });

it('validates common app picker queries and returns only non-cacheable readiness states', async () => {
  expect((await get('/api/apps/availability?app=other')).status).toBe(400);
  expect((await get('/api/apps/availability?app=local&permission=other')).status).toBe(400);
  expect((await app.request('/api/apps/availability/slack/verify', json('POST', { permission: 'other' }))).status).toBe(400);
  const result = await get('/api/apps/availability?app=local');
  expect(result.status).toBe(200);
  expect(result.headers.get('cache-control')).toBe('no-store');
  expect(await result.json()).toMatchObject({
    mail: 'needs-connection',
    calendar: 'needs-connection',
    teams: 'unavailable',
    slack: 'unavailable',
  });
});

async function createConversation(settings: Record<string, unknown> = {}): Promise<Conversation> {
  const res = await app.request(
    '/api/conversations',
    json('POST', {
      agents: [{ name: 'Alice', provider: 'claude', role: '' }],
      settings: { mode: 'roundtable', permission: 'edit', cwd: project, ...settings },
    }),
  );
  expect(res.status).toBe(200);
  return (await res.json()) as Conversation;
}

describe('hosted account status', () => {
  it('validates the service and provider account and requires an explicit boolean for a profile check', async () => {
    const { HostedAppChecks } = await import('../src/server/connectors/hostedApps');
    const probe = vi.spyOn(HostedAppChecks.prototype, 'check').mockResolvedValue('available');
    try {
      const post = (path: string, input: unknown) => app.request('/api/apps/' + path, json('POST', input));
      expect(await (await post('slack/hosted/codex', {})).json()).toEqual({ status: 'available' });
      expect(probe).toHaveBeenLastCalledWith('slack', 'codex', '', false);
      expect((await post('slack/hosted/claude?account=default', { verify: true })).status).toBe(200);
      expect(probe).toHaveBeenLastCalledWith('slack', 'claude', '', true);
      expect((await post('slack/hosted/codex', { verify: 'true' })).status).toBe(400);
      for (const path of [
        'teams/hosted/codex',
        'teams/hosted/claude',
        'drive/hosted/codex',
        'drive/hosted/claude',
        'slack/hosted/codex?account=missing',
        'unknown/hosted/codex',
        'slack/hosted/grok',
        'constructor/hosted/claude',
      ]) {
        expect((await post(path, {})).status).toBe(404);
      }
      expect(probe).toHaveBeenCalledTimes(2);
    } finally {
      probe.mockRestore();
    }
  });
});

describe('creating a chat with its first question', () => {
  const create = (firstMessage: unknown, attachments?: unknown) =>
    app.request(
      '/api/conversations',
      json('POST', {
        firstMessage,
        attachments,
        settings: { autoTeam: true, permission: 'read-only', cwd: project },
      }),
    );

  it('checks the question before creating a chat and rolls back a refused send', async () => {
    expect((await create({ text: 'bad input' })).status).toBe(400);
    expect((await create('Review', {})).status).toBe(400);
    expect((await create('  ', [{ name: 'notes.txt', data: 'YQ==' }])).status).toBe(400);
    expect((await create('Review', [{ name: 'bad.txt' }])).status).toBe(400);
    expect(await (await get('/api/conversations')).json()).toEqual([]);
    const send = vi.spyOn(orchestrator, 'send').mockRejectedValueOnce(new HttpError(409, 'busy'));
    try {
      expect((await create('  My first task  ')).status).toBe(409);
      expect(send).toHaveBeenCalledWith(expect.any(String), 'My first task', undefined, false, undefined, {});
      expect(await (await get('/api/conversations')).json()).toEqual([]);
      expect((await create('  ')).status).toBe(200);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      send.mockRestore();
    }
  });
});

describe('skills picked in New chat, New automation and New project', () => {
  const create = (b: Record<string, unknown>) =>
    app.request(
      '/api/conversations',
      json('POST', { agents: [], settings: { autoTeam: true, permission: 'read-only', cwd: project }, ...b }),
    );
  const alpha = { name: 'alpha', source: 'library', provider: 'claude' };

  it("lists a new chat's menu for its folders and permission, refusing a permission that is none", async () => {
    const menu = await app.request('/api/new-chat/skills', json('POST', { cwd: project, permission: 'read-only' }));
    expect(menu.status).toBe(200);
    expect(Array.isArray(((await menu.json()) as { groups: unknown }).groups)).toBe(true);
    // A folder the form will create is asked about by no CLI: the menu is still there.
    const missing = await app.request('/api/new-chat/skills', json('POST', { cwd: join(project, 'not-yet') }));
    expect(missing.status).toBe(200);
    expect((await app.request('/api/new-chat/skills', json('POST', { permission: 'root' }))).status).toBe(400);
  });

  it("asks a new chat's menu in the folders that are there, leaving out one New chat will make, and in the default ones when none is chosen", async () => {
    const docs = join(project, 'menu-docs');
    mkdirSync(docs, { recursive: true });
    const menu = vi.spyOn(orchestrator, 'newChatSkillMenu').mockResolvedValue({ groups: [] });
    const ask = (b: Record<string, unknown>) => app.request('/api/new-chat/skills', json('POST', b));
    try {
      // A missing extra folder: the main one and the other extra one still asked.
      expect((await ask({ cwd: project, extraCwds: [join(project, 'not-yet'), docs], permission: 'edit' })).status).toBe(200);
      expect(menu).toHaveBeenLastCalledWith({ cwd: project, extraCwds: [docs], permission: 'edit' });
      // The main folder missing: the first extra one that is there takes its place.
      expect((await ask({ cwd: join(project, 'not-yet'), extraCwds: [docs] })).status).toBe(200);
      expect(menu).toHaveBeenLastCalledWith({ cwd: docs, permission: 'read-only' });
      // None chosen: the default folders, as the chat would have.
      expect((await app.request('/api/settings', json('PUT', { defaultCwd: project, defaultExtraCwds: [docs] }))).status).toBe(200);
      expect((await ask({ cwd: '' })).status).toBe(200);
      expect(menu).toHaveBeenLastCalledWith({ cwd: project, extraCwds: [docs], permission: 'read-only' });
    } finally {
      menu.mockRestore();
    }
  });

  it("has the lead member design the team when a chat's automation is saved with several skills it did not have, and refuses it, saving nothing, when it could not now", async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const [a, b] = conv.agents;
    const put = (text: string) =>
      app.request(
        `/api/conversations/${conv.id}/schedule`,
        json('PUT', { text, repeat: { kind: 'manual' }, timeZone: 'UTC', skills: [alpha, { ...alpha, name: 'beta' }] }),
      );
    const uses = [
      { ...alpha, agentId: a!.id, agentName: a!.name },
      { ...alpha, name: 'beta', agentId: (b ?? a)!.id, agentName: (b ?? a)!.name },
    ];
    const check = vi.spyOn(orchestrator, 'scheduleSkills').mockResolvedValue(uses as never);
    const design = vi.spyOn(orchestrator, 'designForSchedule').mockResolvedValue();
    try {
      // Refused while the lead member could not design now: nothing saved, nothing designed.
      const busy = vi.spyOn(orchestrator, 'checkSkillsDesign').mockImplementationOnce(() => {
        throw new HttpError(409, 'busy');
      });
      expect((await put('/alpha /beta weekly')).status).toBe(409);
      expect(store.get(conv.id)!.schedule).toBeUndefined();
      expect(design).not.toHaveBeenCalled();
      busy.mockRestore();
      // Saved, then designed for.
      expect((await put('/alpha /beta weekly')).status).toBe(200);
      expect(store.get(conv.id)!.schedule!.skills).toEqual(uses);
      expect(design).toHaveBeenCalledTimes(1);
      expect(design).toHaveBeenCalledWith(conv.id);
      // The same skills again (another message): not designed again.
      expect((await put('/alpha /beta every Monday')).status).toBe(200);
      expect(design).toHaveBeenCalledTimes(1);
      // A design that could not start: saved all the same, and the chat says why.
      check.mockResolvedValueOnce([uses[0], { ...alpha, name: 'gamma', agentId: a!.id, agentName: a!.name }] as never);
      design.mockRejectedValueOnce(new Error('no lead'));
      expect((await put('/alpha /gamma weekly')).status).toBe(200);
      expect(store.get(conv.id)!.schedule!.skills!.map((u) => u.name)).toEqual(['alpha', 'gamma']);
      expect(JSON.stringify(store.get(conv.id)!.messages.at(-1))).toContain('no lead');
      // One the user's Stop called off (pressed while the save was on its way): saved, and no failure to tell.
      const said = store.get(conv.id)!.messages.length;
      check.mockResolvedValueOnce([uses[0], { ...alpha, name: 'delta', agentId: a!.id, agentName: a!.name }] as never);
      design.mockRejectedValueOnce(new HttpError(409, 'You pressed Stop after this: do it again to go on', STOP_HELD));
      expect((await put('/alpha /delta weekly')).status).toBe(200);
      expect(store.get(conv.id)!.schedule!.skills!.map((u) => u.name)).toEqual(['alpha', 'delta']);
      expect(store.get(conv.id)!.messages).toHaveLength(said);
    } finally {
      check.mockRestore();
      design.mockRestore();
    }
  });

  it('refuses saving an automation with several new skills while the lead member could not design now, keeping the one saved before; and one whose design waits, until it is answered', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const [a] = conv.agents;
    const uses = [
      { ...alpha, agentId: a!.id, agentName: a!.name },
      { ...alpha, name: 'beta', agentId: a!.id, agentName: a!.name },
    ];
    const put = (text: string, skills: unknown[]) =>
      app.request(`/api/conversations/${conv.id}/schedule`, json('PUT', { text, repeat: { kind: 'manual' }, timeZone: 'UTC', skills }));
    const check = vi.spyOn(orchestrator, 'scheduleSkills').mockResolvedValue(uses as never);
    const design = vi.spyOn(orchestrator, 'designForSchedule').mockResolvedValue();
    const runs = (orchestrator as unknown as { runs: Map<string, unknown> }).runs;
    try {
      // One skill first: saved, nothing designed.
      check.mockResolvedValueOnce([uses[0]] as never);
      expect((await put('/alpha weekly', [alpha])).status).toBe(200);
      const before = JSON.stringify(store.get(conv.id)!.schedule);
      const live = store.get(conv.id)!;
      // While a member waits for the user's answer, messages wait, or the team replies: 409, the saved one as it was.
      const holds: [string, () => void, () => void][] = [
        [
          'pause',
          () => (live.pause = { mode: 'roundtable', askers: [a!.id], rest: [], participants: [a!.id], round: 1, rounds: 1 }),
          () => delete live.pause,
        ],
        ['queue', () => (live.queue = [{ ...live.messages[0]!, id: 'waiting' }]), () => delete live.queue],
        ['busy', () => runs.set(conv.id, {}), () => runs.delete(conv.id)],
      ];
      for (const [hold, on, off] of holds) {
        on();
        try {
          const res = await put('/alpha /beta weekly', [alpha, { ...alpha, name: 'beta' }]);
          expect(res.status, hold).toBe(409);
        } finally {
          off();
        }
        expect(JSON.stringify(store.get(conv.id)!.schedule), hold).toBe(before);
      }
      expect(design).not.toHaveBeenCalled();
      // Nothing holds it: saved, then designed for.
      expect((await put('/alpha /beta weekly', [alpha, { ...alpha, name: 'beta' }])).status).toBe(200);
      expect(design).toHaveBeenCalledTimes(1);
      // Its design waits for the user: the automation is saved again only once it is answered, as any design's.
      live.messages.push({
        id: 'plan',
        author: { kind: 'system' },
        parts: [],
        createdAt: Date.now(),
        status: 'done',
        plan: { status: 'ready', awaitingConfirmation: true, forSchedule: true, agents: [] },
      } as unknown as Conversation['messages'][number]);
      const waiting = JSON.stringify(store.get(conv.id)!.schedule);
      const res = await put('/alpha /beta every Monday', [alpha, { ...alpha, name: 'beta' }]);
      expect(res.status).toBe(409);
      expect(JSON.stringify(store.get(conv.id)!.schedule)).toBe(waiting);
      expect(design).toHaveBeenCalledTimes(1);
    } finally {
      check.mockRestore();
      design.mockRestore();
    }
  });

  it("checks a new automation's skills in its folders that are there, then makes the missing one and keeps them all", async () => {
    const fresh = join(project, 'fresh');
    let asked: Conversation['settings'] | undefined;
    const member = { id: 'm', name: 'Claude', provider: 'claude' as const, role: '' };
    const check = vi.spyOn(orchestrator, 'newScheduleSkills').mockImplementationOnce(async (conv) => {
      asked = { ...conv.settings };
      return { skills: [{ ...alpha, agentId: member.id, agentName: member.name }] as never, sole: member };
    });
    try {
      const res = await app.request(
        '/api/schedules',
        json('POST', {
          settings: { cwd: project, extraCwds: [fresh] },
          createCwd: true,
          schedule: { text: '/alpha go', repeat: { kind: 'manual' }, timeZone: 'UTC', skills: [alpha] },
        }),
      );
      expect(res.status).toBe(200);
      // Asked in the folder that was there, not the default ones.
      expect(asked).toMatchObject({ cwd: project });
      expect(asked!.extraCwds ?? []).toEqual([]);
      const conv = (await res.json()) as Conversation;
      expect(conv.settings).toMatchObject({ cwd: project, extraCwds: [fresh] });
      expect(statSync(fresh).isDirectory()).toBe(true);
      expect(conv.agents.map((a) => a.id)).toEqual(['m']);
      await orchestrator.deleteConversation(conv.id);
    } finally {
      check.mockRestore();
    }
  });

  it('makes no working directory for a new automation whose skill is refused', async () => {
    const dir = join(project, 'skilled', 'new');
    const create = (skills: unknown) =>
      app.request(
        '/api/schedules',
        json(
          'POST',
          {
            settings: { cwd: dir },
            createCwd: true,
            schedule: { text: '/alpha go', repeat: { kind: 'manual' }, timeZone: 'UTC', skills },
          },
          { 'x-relay-lang': 'en' },
        ),
      );
    const check = vi.spyOn(orchestrator, 'newScheduleSkills').mockRejectedValueOnce(new HttpError(409, 'gone'));
    try {
      expect((await create([alpha])).status).toBe(409);
      // Checked in a chat whose folder is not made yet: the default one stands in.
      expect(check.mock.calls[0]![0].settings.cwd).not.toBe(dir);
    } finally {
      check.mockRestore();
    }
    expect(existsSync(dir)).toBe(false);
    expect(store.list(() => false)).toEqual([]);
  });

  it('sends the first question with its skills, each for a CLI, only in a chat whose lead member designs the team', async () => {
    for (const bad of [
      { firstMessage: '/alpha go', skills: [{ ...alpha, provider: undefined, agentId: 'a' }] },
      { firstMessage: '/alpha go', skills: [alpha], settings: { autoTeam: false, permission: 'read-only', cwd: project } },
      { skills: [alpha] },
      { firstMessage: '/alpha /alpha', skills: [alpha, alpha] },
    ]) {
      expect((await create(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(await (await get('/api/conversations')).json()).toEqual([]);
    const send = vi.spyOn(orchestrator, 'send').mockResolvedValueOnce({ queued: false });
    try {
      expect((await create({ firstMessage: '/alpha go', skills: [alpha] })).status).toBe(200);
      expect(send).toHaveBeenCalledWith(expect.any(String), '/alpha go', undefined, false, undefined, { skills: [alpha] });
    } finally {
      send.mockRestore();
    }
  });

  it("refuses an automation's skills with no CLI or member, or with only its fixed command", async () => {
    const schedule = { text: '/alpha go', repeat: { kind: 'manual' }, timeZone: 'UTC' };
    const newOne = (skills: unknown) =>
      app.request(
        '/api/schedules',
        json('POST', { settings: { cwd: project }, schedule: { ...schedule, skills } }, { 'x-relay-lang': 'en' }),
      );
    expect((await newOne([{ name: 'alpha', source: 'library', agentId: 'a' }])).status).toBe(400);
    expect((await newOne([])).status).toBe(400);
    const conv = await createConversation({ permission: 'read-only' });
    const put = (b: unknown) => app.request(`/api/conversations/${conv.id}/schedule`, json('PUT', b, { 'x-relay-lang': 'en' }));
    expect(
      (await put({ ...schedule, repeat: { kind: 'daily', time: '09:00' }, command: 'c1', commandOnly: true, skills: [alpha] })).status,
    ).toBe(400);
    // Each checked for the team's members, and kept as they are given.
    const given = [{ ...alpha, agentId: conv.agents[0]!.id, agentName: conv.agents[0]!.name }];
    const check = vi.spyOn(orchestrator, 'scheduleSkills').mockResolvedValueOnce(given as never);
    try {
      const saved = await put({ ...schedule, skills: [alpha] });
      expect(saved.status).toBe(200);
      expect(check).toHaveBeenCalledWith(expect.objectContaining({ id: conv.id }), [alpha]);
      expect(((await saved.json()) as ConversationSchedule).skills).toEqual(given);
    } finally {
      check.mockRestore();
    }
  });
});

describe('an attached folder', () => {
  it('is sent as one attachment, downloads as a ZIP file of it, and is refused when malformed', async () => {
    const b64 = (text: string) => Buffer.from(text).toString('base64');
    const res = await app.request(
      '/api/conversations',
      json('POST', {
        firstMessage: 'Look at these',
        attachments: [
          { name: 'notes.txt', data: b64('n') },
          {
            name: 'site',
            mimeType: 'inode/directory',
            files: [
              { path: 'index.html', data: b64('<h1>hi</h1>') },
              { path: 'css/style.css', data: b64('body{}') },
            ],
          },
        ],
        agents: [{ name: 'Alice', provider: 'claude' }],
        settings: { cwd: project, permission: 'read-only' },
      }),
    );
    expect(res.status).toBe(200);
    const conv = (await res.json()) as Conversation;
    try {
      const parts = store.get(conv.id)!.messages.find((m) => m.author.kind === 'user')!.parts;
      const dir = parts.find((p) => p.type === 'attachment' && p.name === 'site');
      expect(dir).toMatchObject({ mimeType: 'inode/directory', files: 2, size: 17 });
      const zip = await get(`/api/conversations/${conv.id}/attachments/${(dir as { id: string }).id}`);
      expect(zip.status).toBe(200);
      expect(zip.headers.get('content-type')).toBe('application/zip');
      expect(zip.headers.get('content-disposition')).toContain('site.zip');
      expect(zip.headers.get('content-security-policy')).toContain('sandbox');
      const entries = readZip(Buffer.from(await zip.arrayBuffer()));
      expect(entries.map((e) => e.name).sort()).toEqual(['site/', 'site/css/', 'site/css/style.css', 'site/index.html']);
      expect(entries.find((e) => e.name === 'site/index.html')!.data.toString()).toBe('<h1>hi</h1>');
      // Gone from the disk, it is not found.
      rmSync(join(attachmentsDir(conv.id), (dir as { id: string }).id), { recursive: true, force: true });
      expect((await get(`/api/conversations/${conv.id}/attachments/${(dir as { id: string }).id}`)).status).toBe(404);
    } finally {
      orchestrator.stop(conv.id);
    }
    const send = (files: unknown) =>
      app.request(
        '/api/conversations',
        json('POST', {
          firstMessage: 'Look',
          attachments: [{ name: 'x', mimeType: 'inode/directory', files }],
          settings: { autoTeam: true, permission: 'read-only', cwd: project },
        }),
      );
    for (const bad of [
      [],
      'x',
      [{ path: 'a' }],
      [
        { path: 'A', data: '' },
        { path: 'a', data: '' },
      ],
    ]) {
      expect((await send(bad)).status, JSON.stringify(bad)).toBe(400);
    }
  });
});

describe('retrying a task after losing the HTTP response', () => {
  it('retries a refused send and replays the original result once it starts', async () => {
    const conv = await createConversation();
    const path = '/api/conversations/' + conv.id + '/messages';
    const post = (requestId: string) => app.request(path, json('POST', { requestId, text: 'Run the task' }));
    expect((await post('invalid')).status).toBe(400);
    for (const followUp of [false, '', {}]) {
      expect((await app.request(path, json('POST', { text: 'Why?', followUp }))).status).toBe(400);
    }
    expect((await app.request(path, json('POST', { text: 'Why?', followUp: 'stale-reply' }))).status).toBe(409);
    // A skill picked with `/`: well formed, for a member or a CLI (never both), else refused before anything runs.
    for (const skill of [
      'doctor',
      {},
      { name: '', source: 'builtin', agentId: 'a' },
      { name: 'x', source: 'other', agentId: 'a' },
      { name: 'x', source: 'cli' },
      { name: 'x', source: 'cli', agentId: 'a', provider: 'claude' },
      { name: 'x', source: 'cli', provider: 'nope' },
      { name: 'x'.repeat(101), source: 'cli', agentId: 'a' },
    ]) {
      expect((await app.request(path, json('POST', { text: '/x', skill }))).status, JSON.stringify(skill)).toBe(400);
    }
    expect((await app.request(path, json('POST', { text: '/x', skill: { name: 'x', source: 'cli', agentId: 'nobody' } }))).status).toBe(
      409,
    );
    const menu = await get('/api/conversations/' + conv.id + '/skills');
    expect(menu.status).toBe(200);
    expect(((await menu.json()) as { groups: { skills: { name: string }[] }[] }).groups[0]?.skills[0]?.name).toBe('harness-relay-doctor');
    expect((await get('/api/conversations/nope/skills')).status).toBe(404);
    const requestId = 'b'.repeat(32);
    const prepare = vi.spyOn(orchestrator, 'prepareWorkspace').mockRejectedValueOnce(new HttpError(409, 'busy'));
    try {
      expect((await post(requestId)).status).toBe(409);
      const [one, two] = await Promise.all([post(requestId), post(requestId)]);
      for (const response of [one, two, await post(requestId)]) expect(await response.json()).toEqual({ ok: true, queued: false });
      expect(store.get(conv.id)?.messages.filter((m) => m.author.kind === 'user')).toHaveLength(1);
      expect(store.get(conv.id)?.queue ?? []).toEqual([]);
    } finally {
      prepare.mockRestore();
      orchestrator.stop(conv.id);
    }
  });

  it('creates one chat with its first task and queues one copy of a retried follow-up', async () => {
    const requestId = 'a'.repeat(32);
    const body = {
      requestId,
      firstMessage: 'First task',
      attachments: [{ name: 'notes.txt', data: 'YQ==' }],
      agents: [{ name: 'Alice', provider: 'claude' }],
      settings: { cwd: project, permission: 'read-only' },
    };
    const create = () => app.request('/api/conversations', json('POST', body));
    const [one, two] = await Promise.all([create(), create()]);
    expect([one.status, two.status]).toEqual([200, 200]);
    const first = (await one.json()) as Conversation;
    expect(((await two.json()) as Conversation).id).toBe(first.id);
    const parts = store.get(first.id)!.messages.find((m) => m.author.kind === 'user')!.parts;
    expect(parts.filter((p) => p.type === 'attachment')).toEqual([expect.objectContaining({ name: 'notes.txt', size: 1 })]);
    const path = '/api/conversations/' + first.id + '/messages';
    const send = (text: string) => app.request(path, json('POST', { requestId, text }));
    try {
      const replies = await Promise.all([send('Again'), send('Again')]);
      for (const r of replies) expect(await r.json()).toEqual({ ok: true, queued: true });
      expect(store.get(first.id)?.queue).toHaveLength(1);
      expect(store.get(first.id)?.messages.filter((m) => m.author.kind === 'user')).toHaveLength(1);
      expect((await send('Different')).status).toBe(409);
      const queued = store.get(first.id)!.queue![0]!;
      orchestrator.withdraw(first.id, queued.id);
      expect(await (await send('Again')).json()).toEqual({ ok: true, queued: true });
      expect(store.get(first.id)?.queue).toHaveLength(0);
      expect((await create()).status).toBe(200);
      expect(await (await get('/api/conversations')).json()).toHaveLength(1);
    } finally {
      orchestrator.stop(first.id);
    }
  });
});

describe("Harness Relay's own folder as a working directory", () => {
  it('is refused in edit mode, on creating, scheduling and changing a conversation', async () => {
    const { RELAY_ROOT } = await import('../src/server/protect');
    const agents = [{ name: 'Alice', provider: 'claude', role: '' }];
    const refused = await app.request(
      '/api/conversations',
      json('POST', { agents, settings: { mode: 'roundtable', permission: 'edit', cwd: RELAY_ROOT } }, { 'x-relay-lang': 'en' }),
    );
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: 'relay-folder', error: expect.stringMatching(/holds Harness Relay itself/) });
    const schedule = { text: 'Daily check', repeat: { kind: 'daily', time: '09:00' }, timeZone: 'UTC', enabled: true };
    expect(
      (await app.request('/api/schedules', json('POST', { settings: { permission: 'edit', cwd: RELAY_ROOT }, schedule }))).status,
    ).toBe(400);
    // Read-only asks before writing: allowed, but not switched to edit later.
    const reader = await createConversation({ permission: 'read-only', cwd: RELAY_ROOT });
    const change = await app.request(
      `/api/conversations/${reader.id}`,
      json('PATCH', { settings: { ...reader.settings, permission: 'edit' } }),
    );
    expect(change.status).toBe(400);
    expect((await createConversation({ permission: 'full', cwd: RELAY_ROOT })).settings.permission).toBe('full');
    // A folder it would have to create there is refused before it is made.
    const missing = join(RELAY_ROOT, `relay-refused-${Date.now()}`);
    const made = await app.request(
      '/api/conversations',
      json('POST', { agents, settings: { mode: 'roundtable', permission: 'edit', cwd: missing }, createCwd: true }),
    );
    expect(made.status).toBe(400);
    expect(existsSync(missing)).toBe(false);
  });

  it('is refused for the home folder in edit mode, where its settings decide how the agents run', async () => {
    const agents = [{ name: 'Alice', provider: 'claude', role: '' }];
    const res = await app.request(
      '/api/conversations',
      json('POST', { agents, settings: { mode: 'roundtable', permission: 'edit', cwd: homedir() } }, { 'x-relay-lang': 'en' }),
    );
    expect(res.status).toBe(400);
    // (Harness Relay may be inside it too, which is then the reason given.)
    expect(await res.json()).toMatchObject({ code: 'relay-folder', error: expect.stringContaining(homedir()) });
  });
});

describe('app preview control and content', () => {
  const emptyLockfile = JSON.stringify({ lockfileVersion: 3, packages: { '': {} } });

  it('refuses to run a different project when the Files root changes after the user picked a folder', async () => {
    const conv = await createConversation();
    const route = '/api/conversations/' + conv.id;
    const shown = await (await get(route + '/files')).json();
    const other = join(project, 'other');
    mkdirSync(other);
    writeFileSync(join(other, 'index.html'), 'other project');
    expect((await app.request(route, json('PATCH', { settings: { cwd: other } }))).status).toBe(200);
    const result = await app.request(
      route + '/preview',
      json('POST', { mode: 'static', root: 'cwd', folder: '', expectedFolder: shown.canonicalRoot }),
    );
    expect(result.status).toBe(409);
  });
  it('chooses the npm script for a folder or package link, including npm’s server.js default', async () => {
    const conv = await createConversation();
    const target = (entry?: string) =>
      app.request('/api/conversations/' + conv.id + '/preview/target', json('POST', { folder: '', entry, mode: 'static' }));
    const pkg = (scripts: object) => writeFileSync(join(project, 'package.json'), JSON.stringify({ scripts }));
    const choice = (mode: string) => ({ folder: project, entry: 'package.json', mode });
    writeFileSync(join(project, 'package-lock.json'), emptyLockfile);
    pkg({ build: 'vite build' });
    writeFileSync(join(project, 'index.html'), '<h1>Front page</h1>');
    expect(await (await target()).json()).toEqual(choice('build'));
    pkg({ start: 'node app.js' });
    expect(await (await target('package.json')).json()).toEqual(choice('server'));
    pkg({ build: 'vite build', start: 'node app.js' });
    expect(await (await target()).json()).toEqual(choice('server'));
    pkg({});
    expect(await (await target()).json()).toEqual({ folder: project, mode: 'static', entry: 'index.html' });
    writeFileSync(join(project, 'server.js'), '');
    expect(await (await target()).json()).toEqual(choice('server'));
  });

  it('uses an adjacent npm project for a source index and serves ordinary and built HTML directly', async () => {
    const conv = await createConversation();
    const target = (folder: string, entry?: string) =>
      app.request('/api/conversations/' + conv.id + '/preview/target', json('POST', { folder, entry, mode: 'server' }));
    const source = "<script src='/src/main.tsx?x' type=module></script>";
    writeFileSync(join(project, 'package.json'), JSON.stringify({ scripts: { build: 'vite build' } }));
    writeFileSync(join(project, 'package-lock.json'), emptyLockfile);
    writeFileSync(join(project, 'index.html'), source);
    expect(await (await target('', 'index.html')).json()).toEqual({ folder: project, mode: 'build', entry: 'package.json' });
    writeFileSync(
      join(project, 'index.html'),
      '<!--' + source + '--><script>const example = ' + JSON.stringify(source) + '</script><script type="module" src="./app.js"></script>',
    );
    expect(await (await target('', 'index.html')).json()).toEqual({ folder: project, mode: 'static', entry: 'index.html' });
    writeFileSync(join(project, 'demo.htm'), '<h1>Demo</h1>');
    expect(await (await target('', 'demo.htm')).json()).toEqual({ folder: project, mode: 'static', entry: 'demo.htm' });
    mkdirSync(join(project, 'dist'));
    writeFileSync(join(project, 'dist', 'index.html'), '<script type="module" src="/assets/bundle.js"></script>');
    expect(await (await target('dist')).json()).toEqual({ folder: join(project, 'dist'), mode: 'static', entry: 'index.html' });
    writeFileSync(join(project, 'index.html'), source);
    writeFileSync(join(project, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }));
    const unsupported = await target('', 'index.html');
    expect(unsupported.status).toBe(400);
    expect((await unsupported.json()).error).toContain('package.json');
  });

  it('checks npm file prerequisites before choosing Docker while ordinary HTML stays usable', async () => {
    const conv = await createConversation();
    const target = (entry: string) => app.request('/api/conversations/' + conv.id + '/preview/target', json('POST', { folder: '', entry }));
    writeFileSync(join(project, 'package.json'), JSON.stringify({ scripts: { start: 'node app.js' } }));
    writeFileSync(join(project, 'index.html'), '<h1>Hello</h1>');
    const lock = join(project, 'package-lock.json');
    const missing = await target('package.json');
    expect(missing.status).toBe(400);
    expect((await missing.json()).error).toContain('package-lock.json');
    expect(await (await target('index.html')).json()).toEqual({ folder: project, entry: 'index.html', mode: 'static' });
    const outside = join(root, 'lock-' + n);
    writeFileSync(outside, emptyLockfile);
    linkSync(outside, lock);
    expect((await (await target('package.json')).json()).error).toContain('package-lock.json');
    rmSync(lock);
    writeFileSync(lock, emptyLockfile);
    for (const name of ['.npmrc', 'npm-shrinkwrap.json']) {
      writeFileSync(join(project, name), '');
      const unsupported = await target('package.json');
      expect(unsupported.status).toBe(400);
      expect((await unsupported.json()).error).toContain('shrinkwrap');
      expect((await target('index.html')).status).toBe(200);
      rmSync(join(project, name));
    }
    expect((await target('package.json')).status).toBe(200);
    withholdFile(lock);
    expect((await (await target('package.json')).json()).error).toContain('package-lock.json');
  });

  it('finds an npm workspace member’s lockfile at the workspace root, as npm finds the root', async () => {
    const conv = await createConversation();
    const target = () =>
      app.request('/api/conversations/' + conv.id + '/preview/target', json('POST', { folder: 'apps/web', entry: 'package.json' }));
    const web = join(project, 'apps', 'web');
    mkdirSync(web, { recursive: true });
    writeFileSync(join(web, 'package.json'), JSON.stringify({ scripts: { build: 'vite build' } }));
    const workspaces = (patterns: unknown) => writeFileSync(join(project, 'package.json'), JSON.stringify({ workspaces: patterns }));
    const chosen = { folder: web, entry: 'package.json', mode: 'build' };
    workspaces(['apps/*']);
    expect((await (await target()).json()).error).toContain('package-lock.json');
    writeFileSync(join(project, 'package-lock.json'), emptyLockfile);
    expect(await (await target()).json()).toEqual(chosen);
    for (const patterns of [['./apps/web/'], ['**'], { packages: ['apps/**'] }, ['apps/w?b'], ['apps/*', '!apps/api']]) {
      workspaces(patterns);
      expect(await (await target()).json()).toEqual(chosen);
    }
    for (const patterns of [['packages/*'], ['apps/*', '!apps/web'], ['apps'], ['../*'], 'apps/*']) {
      workspaces(patterns);
      expect((await (await target()).json()).error).toContain('package-lock.json');
    }
    // A package.json in between that is not a workspace root does not stop the search.
    workspaces(['apps/*']);
    writeFileSync(join(project, 'apps', 'package.json'), '{}');
    expect(await (await target()).json()).toEqual(chosen);
    for (const [folder, name] of [
      [project, '.npmrc'],
      [web, '.npmrc'],
      [project, 'npm-shrinkwrap.json'],
    ]) {
      writeFileSync(join(folder, name), '');
      expect((await (await target()).json()).error).toContain('shrinkwrap');
      rmSync(join(folder, name));
    }
    // The member's own lockfile makes it a standalone project.
    rmSync(join(project, 'package-lock.json'));
    writeFileSync(join(web, 'package-lock.json'), emptyLockfile);
    expect(await (await target()).json()).toEqual(chosen);
  });

  it('chooses a container recipe: compose before a Dockerfile, either before npm, and says when a folder has none', async () => {
    const conv = await createConversation();
    const target = (input: object) =>
      app.request('/api/conversations/' + conv.id + '/preview/target', json('POST', { folder: '', ...input }));
    writeFileSync(join(project, 'package.json'), JSON.stringify({ scripts: { build: 'vite build' } }));
    writeFileSync(join(project, 'package-lock.json'), emptyLockfile);
    writeFileSync(join(project, 'index.html'), '<h1>Home</h1>');
    expect(await (await target({})).json()).toEqual({ folder: project, entry: 'package.json', mode: 'build' });
    writeFileSync(join(project, 'Dockerfile'), 'FROM python:3.13-slim');
    const docker = { folder: project, entry: 'Dockerfile', mode: 'container' };
    expect(await (await target({})).json()).toEqual(docker);
    // A link to the npm project runs the way the project says it runs.
    expect(await (await target({ entry: 'package.json' })).json()).toEqual(docker);
    expect(await (await target({ entry: 'Dockerfile' })).json()).toEqual(docker);
    // A link to a page is still that page.
    expect(await (await target({ entry: 'index.html' })).json()).toEqual({ folder: project, entry: 'index.html', mode: 'static' });
    writeFileSync(join(project, 'docker-compose.yml'), 'services: {}');
    expect(await (await target({})).json()).toEqual({ ...docker, entry: 'docker-compose.yml' });
    writeFileSync(join(project, 'compose.yaml'), 'services: {}');
    expect(await (await target({})).json()).toEqual({ ...docker, entry: 'compose.yaml' });
    for (const entry of ['Dockerfile.dev', 'dockerfile', '../Dockerfile', 'sub/Dockerfile'])
      expect((await target({ entry })).status).toBe(400);
    // Starting one checks its entry again.
    const start = (input: object) => app.request('/api/conversations/' + conv.id + '/preview', json('POST', { folder: '', ...input }));
    expect((await start({ mode: 'container', entry: 'package.json' })).status).toBe(400);
    expect((await start({ mode: 'container' })).status).toBe(400);
    mkdirSync(join(project, 'go'));
    writeFileSync(join(project, 'go', 'main.go'), 'package main');
    expect((await start({ mode: 'container', entry: 'Dockerfile', folder: 'go' })).status).toBe(404);
    const none = await target({ folder: 'go' });
    expect(none.status).toBe(404);
    expect(await none.json()).toMatchObject({ code: 'preview-no-recipe' });
    writeFileSync(join(project, 'go', 'package.json'), '{}');
    const noScript = await target({ folder: 'go', entry: 'package.json' });
    expect(noScript.status).toBe(400);
    expect(await noScript.json()).toMatchObject({ code: 'preview-no-recipe', error: expect.stringContaining('Dockerfile') });
  });

  it("streams a container preview's terminal to the browser that started it, takes its keystrokes and size, and runs it again", async () => {
    const events: object[] = [
      { type: 'output', data: Buffer.from('Your name? ').toString('base64'), replay: true },
      { type: 'phase', phase: 'running', command: 'python app.py' },
    ];
    const terminal = {
      subscribe: vi.fn((listener: (e: object) => void) => {
        for (const e of events) listener(e);
        setTimeout(() => listener({ type: 'closed' }), 10);
        return () => {};
      }),
      input: vi.fn((data: string) => data !== 'after exit'),
      resize: vi.fn(async () => {}),
      run: vi.fn(async () => {}),
    };
    const stop = vi.fn(async () => {});
    const container = vi.fn(() => ({ request: async () => new Response('page'), stop, terminal }));
    const settings = new SettingsStore(openDatabase(':memory:'));
    const previews = new AppPreviews('test', undefined, Date.now, container);
    app = createApp({
      auth: null,
      store,
      settings,
      hub,
      orchestrator,
      providers: new ProviderService(settings),
      folderPicker: noPicker,
      previews,
    });
    const conv = await createConversation();
    writeFileSync(join(project, 'Dockerfile'), 'FROM python:3.13-slim');
    const route = '/api/conversations/' + conv.id + '/preview';
    const started = await app.request(route, json('POST', { mode: 'container', folder: '', entry: 'Dockerfile' }));
    const session = (await started.json()) as { id: string; terminal?: boolean };
    expect(session.terminal).toBe(true);
    expect(container).toHaveBeenCalledWith(expect.objectContaining({ recipe: 'Dockerfile' }));

    const stream = await get(route + '/' + session.id + '/terminal');
    expect(stream.headers.get('content-type')).toContain('text/event-stream');
    const text = await stream.text();
    expect(text.match(/^data: .*$/gm)!.map((line) => JSON.parse(line.slice(6)))).toEqual([...events, { type: 'closed' }]);

    const send = (body: object, path = '/terminal', headers = {}) =>
      app.request(route + '/' + session.id + path, json('POST', body, headers));
    expect((await send({ input: 'Relay\r' })).status).toBe(200);
    expect(terminal.input).toHaveBeenLastCalledWith('Relay\r');
    expect((await send({ input: 'after exit' })).status).toBe(409);
    expect((await send({ input: 3 })).status).toBe(400);
    expect((await send({ cols: 120, rows: 40 })).status).toBe(200);
    expect(terminal.resize).toHaveBeenLastCalledWith(120, 40);
    for (const size of [{ cols: 0, rows: 40 }, { cols: 120 }, { cols: 1.5, rows: 2 }, { cols: 2000, rows: 40 }])
      expect((await send(size)).status).toBe(400);
    expect((await send({ command: 'python app.py --debug' }, '/run')).status).toBe(200);
    expect(terminal.run).toHaveBeenLastCalledWith('python app.py --debug');
    expect((await send({}, '/run')).status).toBe(200);
    expect(terminal.run).toHaveBeenLastCalledWith(undefined);
    for (const command of ['', '  ', 'a\nb', 7, 'x'.repeat(5000)]) expect((await send({ command }, '/run')).status).toBe(400);
    expect((await send({ input: 'x' }, '/terminal', { origin: 'http://localhost:5555' })).status).toBe(403);
    expect((await app.request(route + '/unknown/terminal', json('POST', { input: 'x' }))).status).toBe(404);
    expect((await get(route + '/unknown/terminal')).status).toBe(404);
    expect(terminal.run).toHaveBeenCalledTimes(2);
    expect((await app.request(route + '/' + session.id, json('DELETE', {}))).status).toBe(200);
    expect(stop).toHaveBeenCalled();
    expect((await send({ input: 'x' })).status).toBe(404);
  });

  it('ends a terminal stream whose browser stopped reading instead of queueing without end', async () => {
    const big = Buffer.alloc(900 * 1024, 120).toString('base64');
    const terminal = {
      subscribe: vi.fn((listener: (e: object) => void) => {
        // An app writing faster than this stream is read: all of it before the first write.
        for (let i = 0; i < 4; i++) listener({ type: 'output', data: big });
        return () => {};
      }),
      input: vi.fn(() => true),
      resize: vi.fn(async () => {}),
      run: vi.fn(async () => {}),
    };
    const container = vi.fn(() => ({ request: async () => new Response(), stop: async () => {}, terminal }));
    const settings = new SettingsStore(openDatabase(':memory:'));
    app = createApp({
      auth: null,
      store,
      settings,
      hub,
      orchestrator,
      providers: new ProviderService(settings),
      folderPicker: noPicker,
      previews: new AppPreviews('test', undefined, Date.now, container),
    });
    const conv = await createConversation();
    writeFileSync(join(project, 'Dockerfile'), 'FROM scratch');
    const route = '/api/conversations/' + conv.id + '/preview';
    const session = (await (await app.request(route, json('POST', { mode: 'container', folder: '', entry: 'Dockerfile' }))).json()) as {
      id: string;
    };
    const text = await (await get(route + '/' + session.id + '/terminal')).text();
    // It ended by itself, before the 3.6 MB were all held, without saying the preview closed.
    expect(text.length).toBeLessThan(2 * 1024 * 1024);
    expect(text).not.toContain('"closed"');
  });

  it('recognizes literal imports of local source in inline modules without running them or reading other script text as imports', async () => {
    const conv = await createConversation();
    const target = async (script: string) => {
      writeFileSync(join(project, 'index.html'), '<script type="module">' + script + '</script>');
      return (
        await app.request('/api/conversations/' + conv.id + '/preview/target', json('POST', { folder: '', entry: 'index.html' }))
      ).json();
    };
    writeFileSync(join(project, 'package.json'), JSON.stringify({ scripts: { build: 'vite build' } }));
    writeFileSync(join(project, 'package-lock.json'), emptyLockfile);
    for (const script of ["import './src/main.ts'", "import { render } from './src/main.tsx'; render()", "import('/src/page.js')"]) {
      expect(await target(script)).toEqual({ folder: project, entry: 'package.json', mode: 'build' });
    }
    for (const script of [
      "import { render } from './assets/app.js'; render()",
      "import('https://example.test/src/main.ts')",
      `/* import './src/main.ts' */ const label = "import './src/main.ts'"`,
      'const invalid = import(',
    ])
      expect(await target(script)).toEqual({ folder: project, entry: 'index.html', mode: 'static' });
  });

  it('opens a large standalone index directly and uses the adjacent npm project when source detection is inconclusive', async () => {
    const conv = await createConversation();
    const target = () =>
      app.request('/api/conversations/' + conv.id + '/preview/target', json('POST', { folder: '', entry: 'index.html' }));
    writeFileSync(
      join(project, 'index.html'),
      '<h1>Gallery</h1><img src="data:image/png;base64,' + 'A'.repeat(FILE_LIMITS.maxPreviewBytes) + '">',
    );
    expect(await (await target()).json()).toEqual({ folder: project, entry: 'index.html', mode: 'static' });
    writeFileSync(join(project, 'package.json'), '{}');
    const folder = await app.request('/api/conversations/' + conv.id + '/preview/target', json('POST', { folder: '' }));
    expect(await folder.json()).toEqual({ folder: project, entry: 'index.html', mode: 'static' });
    writeFileSync(
      join(project, 'index.html'),
      ' '.repeat(FILE_LIMITS.maxPreviewBytes) + "<script type=module>import './src/app.ts'</script>",
    );
    writeFileSync(join(project, 'package.json'), JSON.stringify({ scripts: { build: 'vite build' } }));
    writeFileSync(join(project, 'package-lock.json'), emptyLockfile);
    expect(await (await target()).json()).toEqual({ folder: project, entry: 'package.json', mode: 'build' });
  });

  it('inspects only bounded, unlinked entries in previewable folders and honors the Files pin', async () => {
    const conv = await createConversation();
    const target = (input: object) =>
      app.request('/api/conversations/' + conv.id + '/preview/target', json('POST', { folder: '', ...input }));
    const outside = join(root, 'private-pkg-' + n);
    writeFileSync(outside, JSON.stringify({ scripts: { start: 'node app.js' } }));
    linkSync(outside, join(project, 'package.json'));
    expect((await target({ entry: 'package.json' })).status).toBe(404);
    rmSync(join(project, 'package.json'));
    writeFileSync(join(project, 'package.json'), '{}');
    expect((await target({ expectedFolder: root })).status).toBe(409);
    writeFileSync(join(project, 'package.json'), ' '.repeat(FILE_LIMITS.maxPreviewBytes) + '{}');
    expect((await target({ entry: 'package.json' })).status).toBe(413);
    for (const name of ['.hidden', 'credentials', 'node_modules']) {
      mkdirSync(join(project, name));
      writeFileSync(join(project, name, 'package.json'), '{}');
      expect((await target({ folder: name, entry: 'package.json' })).status).toBe(404);
    }
    symlinkSync(root, join(project, 'alias'), 'junction');
    expect((await target({ folder: join('alias', basename(project)), entry: 'package.json' })).status).toBe(404);
  });

  it('inspects the same selected worktree for reply links and Files even when the chat root has another project', async () => {
    const conv = await createConversation();
    const live = store.get(conv.id)!;
    const agentId = live.agents[0]!.id;
    const worktree = join(root, 'preview-worktree-' + n);
    mkdirSync(worktree);
    live.worktrees[agentId] = [{ root: project, path: worktree, branch: 'relay/test', base: 'b', needsReset: false }];
    live.messages.push({
      id: 'isolated',
      author: { kind: 'agent', agentId },
      createdAt: Date.now(),
      parts: [],
      status: 'done',
      changes: [{ root: project, base: 'b', head: 'h', files: [], isolated: true }],
    });
    writeFileSync(join(project, 'package.json'), JSON.stringify({ scripts: { start: 'node app.js' } }));
    writeFileSync(join(worktree, 'package.json'), JSON.stringify({ scripts: { build: 'vite build' } }));
    for (const folder of [project, worktree]) writeFileSync(join(folder, 'package-lock.json'), emptyLockfile);
    const target = (input: object) =>
      app.request('/api/conversations/' + conv.id + '/preview/target', json('POST', { folder: '', ...input }));
    const chosen = { folder: worktree, entry: 'package.json', mode: 'build' };
    expect(await (await target({ messageId: 'isolated', entry: 'package.json' })).json()).toEqual(chosen);
    expect(await (await target({ root: agentId })).json()).toEqual(chosen);
    writeFileSync(join(worktree, 'package.json'), '{}');
    expect((await target({ messageId: 'isolated', entry: 'package.json' })).status).toBe(400);
  });
  it('finds the app a turn made from the files it changed: the nearest folder that says how it runs, in the files of its own', async () => {
    const second = join(root, 'second-' + n);
    mkdirSync(second);
    const conv = await createConversation({ extraCwds: [second] });
    const live = store.get(conv.id)!;
    const agentId = live.agents[0]!.id;
    const changed = (id: string, repo: string, files: string[], extra: Partial<MessageChanges> = {}) =>
      live.messages.push({
        id,
        author: { kind: 'agent', agentId },
        createdAt: Date.now(),
        parts: [],
        status: 'done',
        changes: [
          {
            root: repo,
            base: 'b',
            head: 'h',
            isolated: false,
            files: files.map((path) => ({ path, status: 'A' as const, added: 1, deleted: 0 })),
            ...extra,
          },
        ],
      });
    const find = (body: object) => app.request('/api/conversations/' + conv.id + '/preview/changed', json('POST', body));
    const found = async (messageId: string) => (await find({ messageId })).json();
    // A page in an npm project's public/: the project, which runs its start script.
    mkdirSync(join(project, 'shop', 'public'), { recursive: true });
    writeFileSync(join(project, 'shop', 'public', 'index.html'), '<h1>shop</h1>');
    writeFileSync(join(project, 'shop', 'package.json'), JSON.stringify({ scripts: { start: 'node server.js' } }));
    writeFileSync(join(project, 'shop', 'package-lock.json'), emptyLockfile);
    changed('page', project, ['shop/public/index.html']);
    expect(await found('page')).toEqual({
      folder: join(project, 'shop'),
      entry: 'package.json',
      mode: 'server',
      shown: 'shop/package.json',
    });
    // At the same depth, a Dockerfile says more than a package.json; what runs nothing does not count.
    mkdirSync(join(project, 'api'));
    writeFileSync(join(project, 'api', 'Dockerfile'), 'FROM scratch');
    changed('both', project, ['shop/public/index.html', 'api/Dockerfile', 'notes.md']);
    expect(await found('both')).toEqual({ folder: join(project, 'api'), entry: 'Dockerfile', mode: 'container', shown: 'api/Dockerfile' });
    // A page with nothing above it that runs: the page as it is.
    mkdirSync(join(project, 'docs'));
    writeFileSync(join(project, 'docs', 'guide.html'), '<h1>guide</h1>');
    changed('guide', project, ['docs/guide.html']);
    expect(await found('guide')).toEqual({ folder: join(project, 'docs'), entry: 'guide.html', mode: 'static', shown: 'docs/guide.html' });
    // A project without a lockfile does not run: the next candidate, or none.
    mkdirSync(join(project, 'lib'));
    writeFileSync(join(project, 'lib', 'package.json'), JSON.stringify({ scripts: { start: 'node .' } }));
    changed('unlocked', project, ['lib/package.json', 'docs/guide.html']);
    expect(await found('unlocked')).toEqual({
      folder: join(project, 'docs'),
      entry: 'guide.html',
      mode: 'static',
      shown: 'docs/guide.html',
    });
    // A new app that does not run yet: why, for the chat to say and to ask its author to fix.
    changed('nothing', project, ['lib/package.json']);
    const notReady = await find({ messageId: 'nothing' });
    expect(notReady.status).toBe(409);
    expect(await notReady.json()).toMatchObject({ code: 'preview-not-ready', error: expect.stringMatching(/^lib .*package-lock\.json/) });
    // An edit of one (not a new app) is not told about.
    changed('edited', project, ['lib/package.json'], {
      files: [{ path: 'lib/package.json', status: 'M', added: 1, deleted: 1 }],
    });
    expect((await find({ messageId: 'edited' })).status).toBe(404);
    // A library's package.json, with nothing in it that runs, is no app; nor is what a dependency folder holds.
    mkdirSync(join(project, 'pkg'));
    writeFileSync(join(project, 'pkg', 'package.json'), JSON.stringify({ name: 'pkg', version: '1.0.0' }));
    mkdirSync(join(project, '.venv', 'tool'), { recursive: true });
    writeFileSync(join(project, '.venv', 'tool', 'main.py'), 'print(1)');
    changed('library', project, ['pkg/package.json', '.venv/tool/main.py']);
    expect((await find({ messageId: 'library' })).status).toBe(404);
    // An app's entry in another language: the nearest folder above it that runs, or, new and with
    // nothing to run it, why not.
    mkdirSync(join(project, 'api', 'src'));
    writeFileSync(join(project, 'api', 'src', 'app.py'), 'print(1)');
    changed('python', project, ['api/src/app.py'], { files: [{ path: 'api/src/app.py', status: 'M', added: 1, deleted: 1 }] });
    expect(await found('python')).toEqual({
      folder: join(project, 'api'),
      entry: 'Dockerfile',
      mode: 'container',
      shown: 'api/Dockerfile',
    });
    mkdirSync(join(project, 'snake'));
    writeFileSync(join(project, 'snake', 'main.py'), 'print(1)');
    changed('snake', project, ['snake/main.py']);
    const noWay = await find({ messageId: 'snake' });
    expect(noWay.status).toBe(409);
    expect(await noWay.json()).toMatchObject({ code: 'preview-not-ready', error: expect.stringContaining('snake') });
    // A page that is not the index of a project stays a page, though a project around it runs.
    mkdirSync(join(project, 'shop', 'reports'));
    writeFileSync(join(project, 'shop', 'reports', 'summary.html'), '<h1>summary</h1>');
    changed('report', project, ['shop/reports/summary.html']);
    expect(await found('report')).toEqual({
      folder: join(project, 'shop', 'reports'),
      entry: 'summary.html',
      mode: 'static',
      shown: 'shop/reports/summary.html',
    });
    // An index page whose project does not run (a package.json for tools only) opens as it is.
    mkdirSync(join(project, 'lib', 'www'));
    writeFileSync(join(project, 'lib', 'www', 'index.html'), '<h1>www</h1>');
    changed('tools', project, ['lib/www/index.html']);
    expect(await found('tools')).toEqual({
      folder: join(project, 'lib', 'www'),
      entry: 'index.html',
      mode: 'static',
      shown: 'lib/www/index.html',
    });
    // The second working directory: its own project, though the first has one at the same place.
    writeFileSync(join(project, 'package.json'), JSON.stringify({ scripts: { start: 'node a.js' } }));
    writeFileSync(join(project, 'package-lock.json'), emptyLockfile);
    writeFileSync(join(second, 'package.json'), JSON.stringify({ scripts: { build: 'vite build' } }));
    writeFileSync(join(second, 'package-lock.json'), emptyLockfile);
    changed('second', second, ['package.json']);
    expect(await found('second')).toEqual({ folder: second, entry: 'package.json', mode: 'build', shown: 'package.json' });
    // A parallel member's change: the files in its own worktree, not the working directory's.
    const worktree = join(root, 'changed-worktree-' + n);
    mkdirSync(join(worktree, 'site'), { recursive: true });
    writeFileSync(join(worktree, 'site', 'index.html'), '<h1>mine</h1>');
    live.worktrees[agentId] = [{ root: project, path: worktree, branch: 'relay/mine', base: 'b', needsReset: false }];
    changed('isolated', project, ['site/index.html'], { isolated: true, branch: 'relay/mine' });
    expect(await found('isolated')).toEqual({
      folder: join(worktree, 'site'),
      entry: 'index.html',
      mode: 'static',
      shown: 'site/index.html',
    });
    // The worktree recorded through a link (a data folder under /tmp on a Mac): found at its real path.
    const linked = join(root, 'changed-link-' + n);
    symlinkSync(worktree, linked, 'junction');
    live.worktrees[agentId] = [{ root: project, path: linked, branch: 'relay/mine', base: 'b', needsReset: false }];
    changed('linked', project, ['site/index.html'], { isolated: true, branch: 'relay/mine' });
    expect(await found('linked')).toEqual({
      folder: join(realpathSync.native(worktree), 'site'),
      entry: 'index.html',
      mode: 'static',
      shown: 'site/index.html',
    });
    // A deleted file, another's reply, or no reply at all.
    live.messages.push({
      id: 'gone',
      author: { kind: 'agent', agentId },
      createdAt: Date.now(),
      parts: [],
      status: 'done',
      changes: [
        { root: project, base: 'b', head: 'h', isolated: false, files: [{ path: 'api/Dockerfile', status: 'D', added: 0, deleted: 1 }] },
      ],
    });
    expect((await find({ messageId: 'gone' })).status).toBe(404);
    expect((await find({ messageId: 'missing' })).status).toBe(404);
    expect((await find({})).status).toBe(400);
  });

  it('gives the browser that started a preview a single-use address that opens its page in a tab of its own', async () => {
    const conv = await createConversation();
    writeFileSync(join(project, 'index.html'), '<h1>in a tab</h1>');
    const route = '/api/conversations/' + conv.id + '/preview';
    const preview = (await (await app.request(route, json('POST', { mode: 'static', folder: '', entry: 'index.html' }))).json()) as {
      url: string;
      id: string;
    };
    const res = await app.request(route + '/' + preview.id + '/tab', json('POST', {}));
    expect(res.status).toBe(200);
    const tab = new URL(((await res.json()) as { url: string }).url);
    expect(tab.host).toBe(new URL(preview.url).host);
    const open = (path: string, headers = {}) => app.request(tab.origin + path, { headers: { host: tab.host, ...headers } });
    const opened = await open(tab.pathname);
    expect(opened.status).toBe(200);
    const cookie = opened.headers.get('set-cookie')!.split(';')[0]!;
    expect((await open(tab.pathname)).status).toBe(403);
    const reload = { cookie, 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
    expect(await (await open('/', reload)).text()).toContain('in a tab');
    expect((await app.request(route + '/unknown/tab', json('POST', {}))).status).toBe(404);
    expect((await app.request(route + '/' + preview.id + '/tab', json('POST', {}, { origin: 'http://localhost:5555' }))).status).toBe(403);
  });

  it('serves only the selected snapshot at its preview origin and revokes it when the conversation is deleted', async () => {
    const conv = await createConversation();
    writeFileSync(join(project, 'index.html'), '<h1>my preview</h1>');
    const route = '/api/conversations/' + conv.id + '/preview';
    const input = { mode: 'static', folder: '', entry: 'index.html' };
    const start = (extra = {}) => app.request(route, json('POST', input, extra));
    expect((await start({ origin: 'http://localhost:5555' })).status).toBe(403);
    expect(await (await app.request(route + '/target', json('POST', input))).json()).toEqual({
      folder: project,
      entry: 'index.html',
      mode: 'static',
    });
    expect((await app.request(route, json('POST', { ...input, root: 'unrelated' }))).status).toBe(404);
    expect((await app.request(route, json('POST', { ...input, folder: '../' }))).status).toBe(400);
    const res = await start();
    expect(res.status).toBe(200);
    const preview = (await res.json()) as { url: string; origin: string; id: string };
    const ticket = new URL(preview.url);
    expect(ticket.hostname).toMatch(/^p-[a-f0-9]+\.localhost$/);
    const fetchAt = (path: string, headers = {}) => app.request(ticket.origin + path, { headers: { host: ticket.host, ...headers } });
    expect((await fetchAt('/')).status).toBe(403);
    const signed = await fetchAt(ticket.pathname + ticket.search);
    const cookie = signed.headers.get('set-cookie')!.split(';')[0];
    expect(signed.headers.get('set-cookie')).toContain('HttpOnly');
    expect((await fetchAt(ticket.pathname + ticket.search)).status).toBe(403);
    writeFileSync(join(project, 'index.html'), 'changed');
    const page = await fetchAt('/', { cookie });
    expect(page.headers.get('content-security-policy')).toContain("connect-src 'self'");
    expect(await page.text()).toContain('my preview');
    expect((await fetchAt('/api/settings', { cookie })).status).toBe(404);
    expect((await app.request('/api/conversations/' + conv.id, json('DELETE', {}))).status).toBe(200);
    expect((await fetchAt('/', { cookie })).status).toBe(404);
  });

  it('previews static HTML from a project board folder, enforces board-only scope, and stops on project removal or deletion', async () => {
    const groupRes = await app.request('/api/groups', json('POST', { name: 'Board Preview' }));
    expect(groupRes.status).toBe(200);
    const group = (await groupRes.json()) as { id: string };
    const route = `/api/groups/${group.id}/preview`;
    const input = { mode: 'static', folder: '', entry: 'index.html' };
    // A plain (non-project) group is refused with 409.
    expect((await app.request(`${route}/target`, json('POST', input))).status).toBe(409);
    expect((await app.request(route, json('POST', input))).status).toBe(409);
    // Make it a project without a root first: preview routes must fail with 404.
    const noRoot = await app.request(`/api/groups/${group.id}/task`, json('PUT', { task: true, goal: 'Build a landing page' }));
    expect(noRoot.status).toBe(200);
    expect((await app.request(`${route}/target`, json('POST', input))).status).toBe(404);
    expect((await app.request(route, json('POST', input))).status).toBe(404);

    // Attach the project folder and write a static HTML page.
    writeFileSync(join(project, 'index.html'), '<h1>project board preview</h1>');
    const withRoot = await app.request(
      `/api/groups/${group.id}/task`,
      json('PUT', { task: true, goal: 'Build a landing page', root: project }),
    );
    expect(withRoot.status).toBe(200);

    // Board preview rejects chat-only messageId, non-cwd root, and parent traversal.
    expect((await app.request(`${route}/target`, json('POST', { ...input, messageId: 'm1' }))).status).toBe(400);
    expect((await app.request(`${route}/target`, json('POST', { ...input, root: 'agent-1' }))).status).toBe(400);
    expect((await app.request(route, json('POST', { ...input, messageId: 'm1' }))).status).toBe(400);
    expect((await app.request(route, json('POST', { ...input, root: 'agent-1' }))).status).toBe(400);
    expect((await app.request(route, json('POST', { ...input, folder: '../' }))).status).toBe(400);

    // Target resolution and preview start succeed from the project folder.
    const targetRes = await app.request(`${route}/target`, json('POST', input));
    expect(targetRes.status).toBe(200);
    expect(await targetRes.json()).toEqual({ folder: realpathSync(project), entry: 'index.html', mode: 'static' });

    const startRes = await app.request(route, json('POST', input));
    expect(startRes.status).toBe(200);
    const preview = (await startRes.json()) as { url: string; origin: string; id: string };
    const ticket = new URL(preview.url);
    const fetchAt = (path: string, headers = {}) => app.request(ticket.origin + path, { headers: { host: ticket.host, ...headers } });
    const signed = await fetchAt(ticket.pathname + ticket.search);
    const cookie = signed.headers.get('set-cookie')!.split(';')[0]!;
    expect(await (await fetchAt('/', { cookie })).text()).toContain('project board preview');

    // Single-use tab endpoint works for the project preview too.
    const tabRes = await app.request(`${route}/${preview.id}/tab`, json('POST', {}));
    expect(tabRes.status).toBe(200);
    const tab = new URL(((await tabRes.json()) as { url: string }).url);
    expect(tab.host).toBe(ticket.host);

    // Turning the project back into a plain group revokes its board preview.
    expect((await app.request(`/api/groups/${group.id}/task`, json('PUT', { task: false }))).status).toBe(200);
    expect((await fetchAt('/', { cookie })).status).toBe(404);

    // Re-enabling and starting again, then deleting the group revokes the preview too.
    expect(
      (await app.request(`/api/groups/${group.id}/task`, json('PUT', { task: true, goal: 'Build again', root: project }))).status,
    ).toBe(200);
    const preview2 = (await (await app.request(route, json('POST', input))).json()) as { url: string; id: string };
    const ticket2 = new URL(preview2.url);
    const signed2 = await app.request(ticket2.origin + ticket2.pathname + ticket2.search, { headers: { host: ticket2.host } });
    const cookie2 = signed2.headers.get('set-cookie')!.split(';')[0]!;
    expect((await app.request(`/api/groups/${group.id}`, json('DELETE', {}))).status).toBe(200);
    expect((await app.request(ticket2.origin + '/', { headers: { host: ticket2.host, cookie: cookie2 } })).status).toBe(404);
  });
});

describe('request checks', () => {
  it('only lets the local UI in', async () => {
    expect((await app.request('/api/settings', { headers: { host: 'evil.example' } })).status).toBe(403);
    expect((await get('/api/settings', { origin: 'https://evil.example' })).status).toBe(403);
    expect((await get('/api/settings', { origin: 'http://localhost:5173' })).status).toBe(200);
  });

  it('requires a JSON content type for writes, not just one that mentions it', async () => {
    const send = (type: string) => app.request('/api/presets', { method: 'POST', headers: { ...HOST, 'content-type': type }, body: '{}' });
    expect((await send('text/plain; x=application/json')).status).toBe(415);
    expect((await send('text/plain')).status).toBe(415);
    expect((await send('application/json; charset=utf-8')).status).toBe(400); // passes the check, then fails validation
  });
});

describe('request bodies', () => {
  it('must be JSON objects', async () => {
    for (const raw of ['null', '[]', '"text"', '{bad']) {
      const res = await app.request('/api/settings', {
        method: 'PUT',
        headers: { ...HOST, 'content-type': 'application/json' },
        body: raw,
      });
      expect(res.status, raw).toBe(400);
    }
  });
});

describe('DELETE /api/conversations/:id', () => {
  it('stops a conversation that is replying and deletes it without crashing the server', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const conv = await createConversation();
      expect((await app.request(`/api/conversations/${conv.id}/messages`, json('POST', { text: 'go' }))).status).toBe(202);
      // Wait until the agent's turn is under way (its message is streaming).
      await vi.waitFor(() => expect(orchestrator.activeAgentIds(conv.id)).toHaveLength(1));
      await new Promise((r) => setTimeout(r, 50));

      const res = await app.request(`/api/conversations/${conv.id}`, {
        method: 'DELETE',
        headers: { ...HOST, 'content-type': 'application/json' },
      });
      expect(res.status).toBe(200);
      expect(orchestrator.isRunning(conv.id)).toBe(false);
      expect((await get(`/api/conversations/${conv.id}`)).status).toBe(404);
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

describe('PATCH /api/conversations/:id', () => {
  it('keeps "Approve for me" (approvals: auto) with Edit only, as it is created and changed', async () => {
    const conv = await createConversation({ approvals: 'auto' });
    expect(conv.settings).toMatchObject({ permission: 'edit', approvals: 'auto' });
    expect((await createConversation({ permission: 'read-only', approvals: 'auto' })).settings).not.toHaveProperty('approvals');
    const patch = async (settings: Record<string, unknown>) => {
      const res = await app.request(`/api/conversations/${conv.id}`, json('PATCH', { settings: { ...conv.settings, ...settings } }));
      expect(res.status).toBe(200);
      return ((await res.json()) as Conversation).settings;
    };
    // Full access asks nothing: no approvals to review.
    expect(await patch({ permission: 'full' })).not.toHaveProperty('approvals');
    expect(await patch({ permission: 'edit', approvals: 'auto' })).toMatchObject({ approvals: 'auto' });
    expect(await patch({ permission: 'edit', approvals: 'deny' })).toMatchObject({ approvals: 'deny' });
    expect(await patch({ permission: 'edit', approvals: 'something else' })).not.toHaveProperty('approvals');
  });

  it('refuses team and settings changes while the team replies, but allows renaming', async () => {
    const conv = await createConversation();
    await app.request(`/api/conversations/${conv.id}/messages`, json('POST', { text: 'go' }));
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(true));
    const patch = (body: unknown) => app.request(`/api/conversations/${conv.id}`, json('PATCH', body));
    expect((await patch({ settings: { ...conv.settings, permission: 'full' } })).status).toBe(409);
    const renamed = await patch({ title: 'Renamed' });
    expect(renamed.status).toBe(200);
    expect(((await renamed.json()) as Conversation).title).toBe('Renamed');
    orchestrator.stop(conv.id);
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
  });

  it("does not send the agents' session bookkeeping to the browser", async () => {
    const conv = await createConversation();
    await app.request(`/api/conversations/${conv.id}/messages`, json('POST', { text: 'go' }));
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(true));
    orchestrator.stop(conv.id);
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
    const body = (await (await get(`/api/conversations/${conv.id}`)).json()) as Conversation;
    expect(body.messages.length).toBeGreaterThan(0);
    expect(body.agentState).toEqual({});
  });
});

describe('settings', () => {
  it('rejects values of the wrong type and a default directory that is a file', async () => {
    const put = (body: unknown) => app.request('/api/settings', json('PUT', body));
    expect((await put({ defaultCwd: 42 })).status).toBe(400);
    const file = join(project, 'file.txt');
    writeFileSync(file, '');
    expect((await put({ defaultCwd: file })).status).toBe(400);
    expect((await put({ defaultCwd: project })).status).toBe(200);
    expect((await put({ lead: { provider: 'claude', effort: 'not an effort!' } })).status).toBe(400);
    expect((await put({ lead: { provider: 'claude', model: 7 } })).status).toBe(400);
    expect((await put({ lead: { provider: 'claude', model: 'opus', effort: 'high' } })).status).toBe(200);

    const provider = (body: unknown) => app.request('/api/settings/providers/claude', json('PUT', body));
    expect((await provider({ bin: 123 })).status).toBe(400);
    // Defaults and what runs leave out are each account's: named here, the whole request is refused.
    for (const field of [{ defaultModel: 'sonnet' }, { defaultEffort: 'low' }, { nativeOff: [] }, { nativeItems: {} }, { nativeOn: [] }]) {
      expect((await provider({ bin: '/opt/claude-x', ...field })).status, JSON.stringify(field)).toBe(400);
    }
    const unchanged = (await (await app.request('/api/settings', { headers: HOST })).json()) as SettingsView;
    expect(unchanged.providers.find((p) => p.provider === 'claude')!.bin).toBe('');

    const account = (body: unknown) => app.request('/api/settings/providers/claude/accounts/default', json('PUT', body));
    expect((await account({ defaultEffort: 'way too much effort' })).status).toBe(400);
    expect((await account({ defaultModel: 7 })).status).toBe(400);
    expect((await account({ defaultModel: 'sonnet', defaultEffort: 'low' })).status).toBe(200);
    expect((await account({ nativeOff: 'skills' })).status).toBe(400);
    expect((await account({ nativeOff: ['skills', 'rules'] })).status).toBe(400);
    const off = await account({ nativeOff: ['mcp', 'skills'] });
    expect(off.status).toBe(200);
    const view = (await off.json()) as SettingsView;
    expect(view.providers.find((p) => p.provider === 'claude')!.accounts[0]).toMatchObject({
      defaultModel: 'sonnet',
      defaultEffort: 'low',
      nativeOff: ['skills', 'mcp'],
    });
    const more = (await (await account({ nativeOff: ['plugins', 'hooks', 'agents'] })).json()) as SettingsView;
    expect(more.providers.find((p) => p.provider === 'claude')!.accounts[0]!.nativeOff).toEqual(['hooks', 'agents', 'plugins']);

    // Single items: lists of ids by known kind.
    expect((await account({ nativeItems: ['skills'] })).status).toBe(400);
    expect((await account({ nativeItems: null })).status).toBe(400);
    expect((await account({ nativeItems: { rules: ['x'] } })).status).toBe(400);
    expect((await account({ nativeItems: { skills: 'commit' } })).status).toBe(400);
    expect((await account({ nativeItems: { skills: [''] } })).status).toBe(400);
    expect((await account({ nativeItems: { skills: [7] } })).status).toBe(400);
    expect((await account({ nativeItems: { skills: ['x'.repeat(4097)] } })).status).toBe(400);
    expect((await account({ nativeItems: { skills: Array.from({ length: 2001 }, (_, i) => `s${i}`) } })).status).toBe(400);
    const items = await account({ nativeItems: { skills: ['commit'], mcpTools: ['mcp__local__fetch'], hooks: ['h1'] } });
    expect(items.status).toBe(200);
    const withItems = ((await items.json()) as SettingsView).providers.find((p) => p.provider === 'claude')!.accounts[0]!;
    expect(withItems.nativeItems).toEqual({ skills: ['commit'], mcpTools: ['mcp__local__fetch'] });
    expect(withItems.nativeOff).toEqual(['hooks', 'agents', 'plugins']);

    // What runs turn on (its workflows, and ultracode with them): known parts only, what the CLI has.
    expect((await account({ nativeOn: 'workflows' })).status).toBe(400);
    expect((await account({ nativeOn: ['workflows', 'autopilot'] })).status).toBe(400);
    const ultra = ((await (await account({ nativeOn: ['ultracode'] })).json()) as SettingsView).providers.find(
      (p) => p.provider === 'claude',
    )!;
    expect(ultra.accounts[0]!.nativeOn).toEqual([]); // ultracode needs workflows
    const flows = ((await (await account({ nativeOn: ['ultracode', 'workflows'] })).json()) as SettingsView).providers.find(
      (p) => p.provider === 'claude',
    )!;
    expect(flows.accounts[0]!.nativeOn).toEqual(['workflows', 'ultracode']);
    // Its subagents off, as a part of its own: kept beside the rest.
    const noAgents = (
      (await (await account({ nativeOff: ['hooks', 'agents', 'plugins', 'subagents'] })).json()) as SettingsView
    ).providers.find((p) => p.provider === 'claude')!;
    expect(noAgents.accounts[0]!.nativeOff).toEqual(['hooks', 'agents', 'plugins', 'subagents']);
    // A CLI with no workflow switch keeps none.
    const codex = (body: unknown) => app.request('/api/settings/providers/codex/accounts/default', json('PUT', body));
    const codexView = ((await (await codex({ nativeOn: ['workflows'] })).json()) as SettingsView).providers.find(
      (p) => p.provider === 'codex',
    )!;
    expect(codexView.accounts[0]!.nativeOn).toEqual([]);

    // OpenHands' terminal in the sandbox: a boolean, off by default, no secret in it.
    const openhands = (body: unknown) => app.request('/api/settings/providers/openhands', json('PUT', body));
    expect((await openhands({ sandboxTerminal: 'yes' })).status).toBe(400);
    expect((await openhands({ sandboxTerminal: 1 })).status).toBe(400);
    const on = await openhands({ sandboxTerminal: true });
    expect(on.status).toBe(200);
    expect(((await on.json()) as SettingsView).providers.find((p) => p.provider === 'openhands')).toMatchObject({
      sandboxTerminal: true,
      apiKeyMasked: '',
    });
    const offAgain = (await (await openhands({ sandboxTerminal: false })).json()) as SettingsView;
    expect(offAgain.providers.find((p) => p.provider === 'openhands')!.sandboxTerminal).toBe(false);
    // Back as they were, for the tests after this one.
    expect((await account({ defaultModel: '', defaultEffort: '', nativeOff: [], nativeItems: {}, nativeOn: [] })).status).toBe(200);
  });

  it("names another provider's keys a CLI is not given, never their values, and passes on those the user lists", async () => {
    for (const k of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'XAI_API_KEY', 'HF_TOKEN', 'GEMINI_API_KEY', 'MISTRAL_API_KEY']) vi.stubEnv(k, '');
    vi.stubEnv('OPENAI_API_KEY', 'sk-openai-value-in-the-shell');
    vi.stubEnv('HF_TOKEN', 'hf-value-in-the-shell');
    try {
      const claude = (body: unknown) => app.request('/api/settings/providers/claude', json('PUT', body));
      const envOf = (v: SettingsView, p: string) => v.providers.find((x) => x.provider === p)!.environment;
      const read = await (await app.request('/api/settings', { headers: HOST })).text();
      expect(read).not.toMatch(/value-in-the-shell/);
      const view = JSON.parse(read) as SettingsView;
      expect(envOf(view, 'claude')!.withheld).toEqual(expect.arrayContaining(['OPENAI_API_KEY', 'HF_TOKEN']));
      expect(envOf(view, 'codex')!.withheld).not.toContain('OPENAI_API_KEY');
      expect(envOf(view, 'opencode')).toBeUndefined();

      for (const bad of ['OPENAI_API_KEY', ['1BAD'], ['A B'], [7], null, Array.from({ length: 33 }, (_, i) => `V${i}`)]) {
        expect((await claude({ passEnv: bad })).status, JSON.stringify(bad)).toBe(400);
      }
      const refused = await claude({ passEnv: ['A-B'] });
      expect(((await refused.json()) as { error: string }).error).toMatch(/A-B/);
      // An open agent has nothing of the server's to pass on.
      expect((await app.request('/api/settings/providers/opencode', json('PUT', { passEnv: ['HF_TOKEN'] }))).status).toBe(400);

      const passed = await claude({ passEnv: [' HF_TOKEN ', 'HF_TOKEN', 'NOT_SET'] });
      expect(passed.status).toBe(200);
      const after = (await passed.json()) as SettingsView;
      expect(envOf(after, 'claude')!.pass).toEqual(['HF_TOKEN', 'NOT_SET']);
      expect(envOf(after, 'claude')!.withheld).toContain('OPENAI_API_KEY');
      expect(envOf(after, 'claude')!.withheld).not.toContain('HF_TOKEN');
      // Another CLI still does not get it (what each run is given: test/agent-env.test.ts).
      expect(envOf(after, 'grok')!.withheld).toContain('HF_TOKEN');
      expect(envOf((await (await claude({ passEnv: [] })).json()) as SettingsView, 'claude')!.withheld).toContain('HF_TOKEN');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("sets the CLIs' own folder: created when missing, never the home folder itself", async () => {
    const put = (body: unknown) => app.request('/api/settings', json('PUT', body));
    const home = join(project, 'relay-agents');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const set = await put({ agentHome: home });
    expect(set.status).toBe(200);
    expect(((await set.json()) as SettingsView).agentHome).toBe(home);
    expect(statSync(home).isDirectory()).toBe(true);
    // In a temp folder (as the tests' are), where any run may write: said in the server's log (none on Windows).
    const said = warn.mock.calls.flat().filter((m) => String(m).includes(`The CLIs' own folder ${home} is in a temp folder`));
    expect(said.length).toBe(process.platform === 'win32' ? 0 : 1);
    // Moved on: the folder just left, still there and still holding its accounts' folders, said too.
    warn.mockClear();
    expect((await put({ agentHome: join(project, 'relay-agents-2') })).status).toBe(200);
    const left = warn.mock.calls.flat().filter((m) => String(m).includes(`${home}, a folder the CLIs' own folder was in`));
    warn.mockRestore();
    expect(left.length).toBe(process.platform === 'win32' ? 0 : 1);

    expect((await put({ agentHome: '~' })).status).toBe(400);
    expect((await put({ agentHome: '/' })).status).toBe(400);
    expect((await put({ agentHome: 7 })).status).toBe(400);
    const file = join(project, 'plain.txt');
    writeFileSync(file, '');
    expect((await put({ agentHome: file })).status).toBe(400);
    // A path the CLIs' sandboxes would read as a pattern, in the account folders they keep from one another: never made.
    // Taken on Windows, where no CLI keeps a path from a run (and `*` and `?` name no file).
    if (process.platform === 'win32') expect((await put({ agentHome: join(project, 'agents [work]') })).status).toBe(200);
    else
      for (const name of ['agents [work]', 'agents*', 'agents?']) {
        const res = await put({ agentHome: join(project, name) });
        expect(res.status, name).toBe(400);
        expect(((await res.json()) as { error: string }).error, name).toBe(t().agentHomePattern(join(project, name)));
        expect(existsSync(join(project, name)), name).toBe(false);
      }

    const off = (await (await put({ agentHome: '  ' })).json()) as SettingsView;
    expect(off.agentHome).toBe('');
  });

  it("accepts AgentsView only on this computer, sends a renamed conversation, and shows the last update's failure", async () => {
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    const store = new Store(db);
    const hub = new Hub();
    const sent: string[] = [];
    // AgentsView is not running.
    const fetchImpl = (async (input: string | URL | Request) => {
      sent.push(new URL(String(input)).origin);
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    }) as typeof fetch;
    const agentsView = new AgentsViewSync(() => settings.agentsViewUrl, fetchImpl);
    const orchestrator = new Orchestrator(store, hub, settings, undefined, agentsView);
    const app = createApp({ auth: null, store, settings, hub, orchestrator, providers: new ProviderService(settings), agentsView });
    const put = async (body: unknown) => app.request('/api/settings', json('PUT', body));

    for (const url of ['http://example.com:8080', 'ftp://127.0.0.1:21', 'http://me:secret@127.0.0.1:8080', 'not a url', 42]) {
      expect((await put({ agentsViewUrl: url })).status).toBe(400);
    }
    // Saved as its origin.
    expect(((await (await put({ agentsViewUrl: 'http://localhost:8080' })).json()) as SettingsView).agentsViewUrl).toBe(
      'http://localhost:8080',
    );
    expect(((await (await put({ agentsViewUrl: 'http://[::1]:8080' })).json()) as SettingsView).agentsViewUrl).toBe('http://[::1]:8080');
    const set = (await (await put({ agentsViewUrl: 'http://127.0.0.1:9999/sessions?x=1' })).json()) as SettingsView;
    expect(set.agentsViewUrl).toBe('http://127.0.0.1:9999');

    // Renaming sends the conversation (its title names the thread), here to an AgentsView that is down.
    const conv: Conversation = {
      id: 'conv-renamed',
      title: 'Old name',
      createdAt: 0,
      updatedAt: 0,
      agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 3, permission: 'read-only', cwd: project },
      messages: [{ id: 'm1', author: { kind: 'user' }, createdAt: 1, parts: [{ type: 'text', text: 'hello' }], status: 'done' }],
      agentState: {},
      worktrees: {},
    };
    store.create(conv);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect((await app.request(`/api/conversations/${conv.id}`, json('PATCH', { title: 'New name' }))).status).toBe(200);
      await agentsView.idle();
    } finally {
      warn.mockRestore();
    }
    expect(sent).toContain('http://127.0.0.1:9999');
    const failing = (await (await app.request('/api/settings', { headers: HOST })).json()) as SettingsView;
    expect(failing.agentsViewError).toBe('http://127.0.0.1:9999: ECONNREFUSED');

    // Another address: the old failure is not about it.
    const moved = (await (await put({ agentsViewUrl: 'http://127.0.0.1:8080' })).json()) as SettingsView;
    expect(moved.agentsViewError).toBeUndefined();
    const off = (await (await put({ agentsViewUrl: '' })).json()) as SettingsView;
    expect(off).toMatchObject({ agentsViewUrl: '' });
    expect(off.agentsViewError).toBeUndefined();
  });

  it('takes any http(s) address to open AgentsView, without changing where conversations go', async () => {
    const put = (body: unknown) => app.request('/api/settings', json('PUT', body));
    for (const link of [
      'javascript:alert(1)',
      'ftp://my-computer.tail1234.ts.net',
      'https://me:secret@my-computer.tail1234.ts.net',
      'not a url',
      7,
    ]) {
      expect((await put({ agentsViewLink: link })).status).toBe(400);
    }
    await put({ agentsViewUrl: 'http://127.0.0.1:9999' });
    const set = (await (await put({ agentsViewLink: ' https://my-computer.tail1234.ts.net:9999 ' })).json()) as SettingsView;
    expect(set).toMatchObject({ agentsViewLink: 'https://my-computer.tail1234.ts.net:9999/', agentsViewUrl: 'http://127.0.0.1:9999' });
    const off = (await (await put({ agentsViewLink: '' })).json()) as SettingsView;
    expect(off).toMatchObject({ agentsViewLink: '', agentsViewUrl: 'http://127.0.0.1:9999' });
  });

  it("keeps the CLIs' own folder out of Harness Relay's folder and the default working directory", async () => {
    const put = (body: unknown) => app.request('/api/settings', json('PUT', body));
    expect((await put({ agentHome: 'relay-agents' })).status).toBe(400); // relative
    expect((await put({ agentHome: join(process.cwd(), 'relay-agents-test') })).status).toBe(400);
    expect(existsSync(join(process.cwd(), 'relay-agents-test'))).toBe(false);
    expect((await put({ defaultCwd: project })).status).toBe(200);
    expect((await put({ agentHome: join(project, '.agents') })).status).toBe(400);
    // Changing the default working directory in the same request is checked against the new one.
    const other = join(root, `other-${n}`);
    mkdirSync(other, { recursive: true });
    expect((await put({ defaultCwd: other, agentHome: join(other, 'agents') })).status).toBe(400);
    expect((await put({ defaultCwd: other, agentHome: join(project, '.agents') })).status).toBe(200);
  });

  it("drops cached sign-in state and sign-ins in progress when the CLIs' folder changes, and not when it stays", async () => {
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    const store = new Store(db);
    const hub = new Hub();
    const providers = new ProviderService(settings);
    const invalidate = vi.spyOn(providers, 'invalidate');
    const cancelLogins = vi.spyOn(providers, 'cancelLogins');
    const app = createApp({ auth: null, store, settings, hub, orchestrator: new Orchestrator(store, hub, settings), providers });
    const put = (body: unknown) => app.request('/api/settings', json('PUT', body));
    const home = join(project, 'homes');
    expect((await put({ agentHome: home })).status).toBe(200);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(cancelLogins).toHaveBeenCalledTimes(1);
    // The same folder spelled another way changes nothing.
    expect((await put({ agentHome: `${home}/` })).status).toBe(200);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("refuses to move the CLIs' folder while a conversation runs", async () => {
    const conv = await createConversation();
    await app.request(`/api/conversations/${conv.id}/messages`, json('POST', { text: 'go' }));
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(true));
    const busy = await app.request('/api/settings', json('PUT', { agentHome: join(project, 'homes') }));
    expect(busy.status).toBe(409);
    expect(existsSync(join(project, 'homes'))).toBe(false); // nothing created for a refused change
    await app.request(`/api/conversations/${conv.id}/stop`, json('POST', {}));
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
    expect((await app.request('/api/settings', json('PUT', { agentHome: join(project, 'homes') }))).status).toBe(200);
  });

  it('tells the same folder written another way: a trailing slash, .., ~, a symlink', () => {
    expect(sameFolder(`${project}/`, project)).toBe(true);
    expect(sameFolder(join(project, 'x', '..'), project)).toBe(true);
    expect(sameFolder('~', homedir())).toBe(true);
    const link = join(root, `link-${n}`);
    symlinkSync(project, link);
    expect(sameFolder(link, project)).toBe(true);
    expect(sameFolder(join(project, 'other'), project)).toBe(false);
  });

  it('reads ~ as the home folder, the Windows way too', () => {
    expect(expandPath('~')).toBe(homedir());
    expect(expandPath('~/.relay-agents')).toBe(join(homedir(), '.relay-agents'));
    expect(expandPath('~\\.relay-agents')).toBe(join(homedir(), '.relay-agents'));
  });

  it('creates a missing default directory only when asked to', async () => {
    const put = (body: unknown) => app.request('/api/settings', json('PUT', body));
    const dir = join(project, 'new', 'chats');
    const missing = await put({ defaultCwd: dir });
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { code?: string }).code).toBe('cwd-missing');
    expect(existsSync(dir)).toBe(false);

    // A bad lead is refused before anything is created.
    expect((await put({ defaultCwd: dir, createCwd: true, lead: { provider: 'nope' } })).status).toBe(400);
    expect(existsSync(dir)).toBe(false);

    const created = await put({ defaultCwd: dir, createCwd: true });
    expect(created.status).toBe(200);
    expect(((await created.json()) as { defaultCwd: string }).defaultCwd).toBe(dir);
    expect(statSync(dir).isDirectory()).toBe(true);
    // Saving an existing directory again is fine.
    expect((await put({ defaultCwd: dir, createCwd: true })).status).toBe(200);

    // A path through a file cannot be created.
    const file = join(project, 'plain.txt');
    writeFileSync(file, '');
    expect((await put({ defaultCwd: file, createCwd: true })).status).toBe(400);
    expect((await put({ defaultCwd: join(file, 'sub'), createCwd: true })).status).toBe(400);
  });

  it('allows only a signed-in JSON POST to start Git installation', async () => {
    const { AuthStore, SESSION_COOKIE } = await import('../src/server/auth');
    const { GitInstall } = await import('../src/server/gitInstall');
    const db = openDatabase(':memory:');
    const auth = new AuthStore(db);
    const signIn = auth.redeem(auth.createCode(60_000).code, 'Git setup test')!;
    const settings = new SettingsStore(db);
    const ownStore = new Store(db);
    const ownHub = new Hub();
    let available = false;
    const install = vi.fn(async () => {
      available = true;
    });
    const gitInstall = new GitInstall(
      { packageManager: () => 'apt', adminWay: () => 'sudo', install },
      { platform: 'linux', hasGit: async () => available },
    );
    const own = createApp({
      auth,
      store: ownStore,
      settings,
      hub: ownHub,
      orchestrator: new Orchestrator(ownStore, ownHub, settings),
      providers: new ProviderService(settings),
      gitInstall,
    });
    const url = '/api/git-install';
    const signedIn = { ...HOST, cookie: `${SESSION_COOKIE}=${signIn.cookie}`, 'x-relay-key': signIn.key };
    try {
      expect((await own.request(url, json('POST', {}))).status).toBe(401);
      expect((await own.request(url, json('POST', {}, { ...signedIn, origin: 'https://another.example' }))).status).toBe(403);
      expect((await own.request(url, { method: 'POST', headers: signedIn })).status).toBe(415);
      expect(await (await own.request(url, { headers: signedIn })).json()).toMatchObject({ available: false, method: 'linux' });
      expect(install).not.toHaveBeenCalled();
      const started = await own.request(url, json('POST', {}, signedIn));
      expect(started.status).toBe(200);
      expect(install).toHaveBeenCalledExactlyOnceWith(expect.anything(), ['git']);
      await vi.waitFor(async () => {
        expect(await (await own.request(url, { headers: signedIn })).json()).toMatchObject({ available: true });
      });
    } finally {
      await gitInstall.shutdown();
      db.close();
    }
  });

  it('offers to install missing Git only when the conversation needs it, then allows a retry', async () => {
    const process = await import('../src/server/process');
    const capture = process.capture;
    const spy = vi.spyOn(process, 'capture').mockImplementation(async (bin, args, env, opts) => {
      if (args.includes('--show-toplevel')) throw new process.CommandNotFoundError(bin);
      return capture(bin, args, env, opts);
    });
    const post = (permission: string) =>
      app.request(
        '/api/conversations',
        json('POST', {
          agents: [{ name: 'Alice', provider: 'claude', role: '' }],
          settings: { cwd: project, permission },
        }),
      );
    try {
      const missing = await post('edit');
      expect(missing.status).toBe(400);
      expect(await missing.json()).toMatchObject({ code: 'git-missing' });
      expect(store.list(() => false)).toHaveLength(0);
      expect(existsSync(join(project, '.git'))).toBe(false);
      expect((await post('read-only')).status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    expect((await post('edit')).status).toBe(200);
    expect(existsSync(join(project, '.git'))).toBe(true);
  });

  it('creates a missing conversation directory only when asked to, after checking the team', async () => {
    const post = (body: Record<string, unknown>) => app.request('/api/conversations', json('POST', body));
    const agents = [{ name: 'Alice', provider: 'claude', role: '' }];
    const dir = join(project, 'brand', 'new');
    expect((await post({ agents, settings: { cwd: dir } })).status).toBe(404);
    expect(existsSync(dir)).toBe(false);

    // An invalid team is refused before anything is created.
    expect((await post({ agents: [{ name: 'Bad name!', provider: 'claude' }], settings: { cwd: dir }, createCwd: true })).status).toBe(400);
    expect(existsSync(dir)).toBe(false);

    const res = await post({ agents, settings: { cwd: dir }, createCwd: true });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Conversation).settings.cwd).toBe(dir);
    expect(statSync(dir).isDirectory()).toBe(true);

    // Auto team needs no agents, and still creates the directory.
    const auto = join(project, 'auto', 'team');
    expect((await post({ settings: { cwd: auto, autoTeam: true }, createCwd: true })).status).toBe(200);
    expect(statSync(auto).isDirectory()).toBe(true);
  });

  it('keeps lead review as asked (only `true` turns it on), turns it off with a PATCH, and switches it at any time on its own', async () => {
    const post = (body: Record<string, unknown>) => app.request('/api/conversations', json('POST', body));
    const agents = [{ name: 'Alice', provider: 'claude', role: '' }];
    const on = (await (await post({ agents, settings: { cwd: project, leadReview: true } })).json()) as Conversation;
    expect(on.settings.leadReview).toBe(true);
    const odd = (await (await post({ agents, settings: { cwd: project, leadReview: 'yes' } })).json()) as Conversation;
    expect(odd.settings.leadReview).toBeUndefined();

    const off = await app.request(`/api/conversations/${on.id}`, json('PATCH', { settings: { ...on.settings, leadReview: false } }));
    expect(((await off.json()) as Conversation).settings.leadReview).toBeUndefined();
    expect(store.get(on.id)!.settings.leadReview).toBeUndefined();

    const set = (id: string, body: unknown) => app.request(`/api/conversations/${id}/lead-review`, json('PUT', body));
    const res = await set(on.id, { on: true });
    expect(res.status).toBe(200);
    // Just the setting, not the whole conversation.
    expect(await res.json()).toEqual({ leadReview: true });
    expect(store.get(on.id)!.settings.leadReview).toBe(true);
    expect((await set(on.id, { on: 'yes' })).status).toBe(400);
    // Switched on the card while a settings change prepares the workspace: the switch came later, and stands.
    const prepare = vi.spyOn(orchestrator, 'prepareWorkspace').mockImplementationOnce(async () => {
      orchestrator.setLeadReview(on.id, false);
      return { isolated: false };
    });
    const saved = await app.request(
      `/api/conversations/${on.id}`,
      json('PATCH', { settings: { ...store.get(on.id)!.settings, leadReview: true, rounds: 2 } }),
    );
    expect(saved.status).toBe(200);
    expect(store.get(on.id)!.settings).toMatchObject({ rounds: 2 });
    expect(store.get(on.id)!.settings.leadReview).toBeUndefined();
    prepare.mockRestore();
    expect((await set(on.id, { on: true })).status).toBe(200);
    expect((await set('nope', { on: true })).status).toBe(404);
    expect((await set(on.id, { on: false })).status).toBe(200);
    expect(store.get(on.id)!.settings.leadReview).toBeUndefined();
  });

  it('keeps steering as asked (only `true` turns it on), turns it off with a PATCH, and switches it at any time on its own', async () => {
    const post = (body: Record<string, unknown>) => app.request('/api/conversations', json('POST', body));
    const agents = [{ name: 'Alice', provider: 'claude', role: '' }];
    const on = (await (await post({ agents, settings: { cwd: project, steer: true } })).json()) as Conversation;
    expect(on.settings.steer).toBe(true);
    const odd = (await (await post({ agents, settings: { cwd: project, steer: 'yes' } })).json()) as Conversation;
    expect(odd.settings.steer).toBeUndefined();

    const off = await app.request(`/api/conversations/${on.id}`, json('PATCH', { settings: { ...on.settings, steer: false } }));
    expect(((await off.json()) as Conversation).settings.steer).toBeUndefined();
    expect(store.get(on.id)!.settings.steer).toBeUndefined();

    const set = (id: string, body: unknown) => app.request(`/api/conversations/${id}/steer`, json('PUT', body));
    const res = await set(on.id, { on: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ steer: true });
    expect(store.get(on.id)!.settings.steer).toBe(true);
    expect((await set(on.id, { on: 'yes' })).status).toBe(400);
    // Switched while a settings change prepares the workspace: the switch came later, and stands.
    const prepare = vi.spyOn(orchestrator, 'prepareWorkspace').mockImplementationOnce(async () => {
      orchestrator.setSteer(on.id, false);
      return { isolated: false };
    });
    const saved = await app.request(
      `/api/conversations/${on.id}`,
      json('PATCH', { settings: { ...store.get(on.id)!.settings, rounds: 2 } }),
    );
    expect(saved.status).toBe(200);
    expect(store.get(on.id)!.settings).toMatchObject({ rounds: 2 });
    expect(store.get(on.id)!.settings.steer).toBeUndefined();
    prepare.mockRestore();
    expect((await set('nope', { on: true })).status).toBe(404);
  });

  it('keeps team checks as given, tidied, refuses one that cannot be used, and keeps them with a template', async () => {
    const post = (body: Record<string, unknown>) => app.request('/api/conversations', json('POST', body, { 'x-relay-lang': 'en' }));
    const agents = [{ name: 'Alice', provider: 'claude', role: '' }];
    const made = await post({
      agents,
      settings: { cwd: project, checks: { protectedPaths: [' ./.env ', '.env', '', 'secrets\\keys/'], commitPattern: ' ^feat ' } },
    });
    expect(made.status).toBe(200);
    const conv = (await made.json()) as Conversation;
    expect(conv.settings.checks).toEqual({ protectedPaths: ['.env', 'secrets/keys/'], commitPattern: '^feat' });
    expect(store.get(conv.id)!.settings.checks).toEqual(conv.settings.checks);

    const refused = async (checks: unknown) => {
      const res = await post({ agents, settings: { cwd: project, checks } });
      expect(res.status).toBe(400);
      return ((await res.json()) as { error: string }).error;
    };
    expect(await refused({ protectedPaths: ['../outside'] })).toContain('../outside');
    expect(await refused({ protectedPaths: Array.from({ length: 51 }, (_, i) => `f${i}`) })).toContain('50');
    expect(await refused({ commitPattern: '(' })).toMatch(/not a valid regular expression/);
    expect(await refused({ commitPattern: 'x'.repeat(501) })).toContain('500');
    expect(await refused({ protectedPaths: '.env' })).toContain('checks.protectedPaths');
    expect(await refused([])).toContain('checks');

    // A PATCH that leaves them out has none (the team drawer sends the settings whole).
    const { checks: _gone, ...rest } = conv.settings;
    const patched = await app.request(`/api/conversations/${conv.id}`, json('PATCH', { settings: rest }));
    expect(((await patched.json()) as Conversation).settings.checks).toBeUndefined();

    const preset = await app.request(
      '/api/presets',
      json('POST', { name: 'Checked', agents, settings: { mode: 'roundtable', permission: 'edit', checks: { protectedPaths: ['.env'] } } }),
    );
    expect(((await preset.json()) as TeamPreset).settings.checks).toEqual({ protectedPaths: ['.env'] });
  });

  it('keeps team checks commands as given, each with an id, and refuses one that cannot be used', async () => {
    const post = (checks: unknown) =>
      app.request(
        '/api/conversations',
        json(
          'POST',
          { agents: [{ name: 'Alice', provider: 'claude', role: '' }], settings: { cwd: project, checks } },
          { 'x-relay-lang': 'en' },
        ),
      );
    const made = (await (
      await post({
        commands: [
          { run: ' npm test ', cwd: 'apps\\web', timeoutMin: 10, localPorts: true, unixSockets: 'yes' },
          { id: 'lint', run: 'npm run lint', timeoutMin: 3 },
        ],
      })
    ).json()) as Conversation;
    const [test, lint] = made.settings.checks!.commands!;
    expect(test).toEqual({ id: expect.stringMatching(/^[\w-]{8}$/), run: 'npm test', cwd: 'apps/web', localPorts: true });
    expect(lint).toEqual({ id: 'lint', run: 'npm run lint', timeoutMin: 3 });
    const refused = async (commands: unknown) => {
      const res = await post({ commands });
      expect(res.status).toBe(400);
      return ((await res.json()) as { error: string }).error;
    };
    expect(await refused([{ run: '  ' }])).toContain('cannot be empty');
    expect(await refused([{ run: 'x'.repeat(1001) }])).toContain('1000');
    expect(await refused([{ run: 'x', cwd: '../up' }])).toContain('"../up"');
    expect(await refused([{ run: 'x', timeoutMin: 61 }])).toContain('60');
    expect(await refused(Array.from({ length: 11 }, () => ({ run: 'x' })))).toContain('10');
    expect(await refused('npm test')).toContain('checks.commands');
  });

  it("keeps the team's hooks as given, each with an id, the default time limit left out, and refuses one that cannot be used", async () => {
    const post = (checks: unknown) =>
      app.request(
        '/api/conversations',
        json(
          'POST',
          { agents: [{ name: 'Alice', provider: 'claude', role: '' }], settings: { cwd: project, checks } },
          { 'x-relay-lang': 'en' },
        ),
      );
    const made = (await (
      await post({
        hooks: [
          { when: 'before', tools: 'command', run: ' ./allow.sh ', cwd: 'tools\\hooks', timeoutSec: 60 },
          { id: 'fmt', when: 'after', tools: 'edit', run: 'npx prettier --check "$RELAY_HOOK_FILES"', timeoutSec: 20 },
        ],
      })
    ).json()) as Conversation;
    const [allow, fmt] = made.settings.checks!.hooks!;
    expect(allow).toEqual({
      id: expect.stringMatching(/^[\w-]{8}$/),
      when: 'before',
      tools: 'command',
      run: './allow.sh',
      cwd: 'tools/hooks',
    });
    expect(fmt).toEqual({ id: 'fmt', when: 'after', tools: 'edit', run: 'npx prettier --check "$RELAY_HOOK_FILES"', timeoutSec: 20 });
    const refused = async (hooks: unknown) => {
      const res = await post({ hooks });
      expect(res.status).toBe(400);
      return ((await res.json()) as { error: string }).error;
    };
    const ok = { when: 'before', tools: 'command', run: 'x' };
    expect(await refused([{ ...ok, run: ' ' }])).toContain('cannot be empty');
    expect(await refused([{ ...ok, when: 'during' }])).toContain('checks.hooks.when');
    expect(await refused([{ ...ok, tools: 'reads' }])).toContain('checks.hooks.tools');
    expect(await refused([{ ...ok, cwd: '../up' }])).toContain('"../up"');
    expect(await refused([{ ...ok, timeoutSec: 601 }])).toContain('600 seconds');
    expect(await refused(Array.from({ length: 11 }, () => ok))).toContain('10 hooks');
    expect(await refused('x')).toContain('checks.hooks');
    // A list with hooks alone is a list: Settings keeps it as the default.
    const settings = await app.request('/api/settings', json('PUT', { checksDefault: { hooks: [ok] } }));
    expect(settings.status).toBe(200);
    expect(((await settings.json()) as { checksDefault?: { hooks?: unknown[] } }).checksDefault?.hooks).toHaveLength(1);
  });

  it('applies a parallel result with the team checks first, says which card held it, and applies it anyway with force', async () => {
    const apply = vi.spyOn(orchestrator, 'applyAgentWork');
    try {
      apply.mockResolvedValueOnce({ files: [], held: 'card' });
      const at = (body?: unknown) =>
        app.request(
          '/api/conversations/conv/agents/b/apply',
          body === undefined ? { method: 'POST', headers: { ...HOST, 'content-type': 'application/json' } } : json('POST', body),
        );
      expect(await (await at()).json()).toEqual({ ok: true, files: [], held: 'card' });
      expect(apply).toHaveBeenLastCalledWith('conv', 'b', { force: false, confirm: false });
      apply.mockResolvedValueOnce({ files: [{ path: 'a', status: 'A', added: 1, deleted: 0 }] });
      expect(await (await at({ force: true })).json()).toEqual({ ok: true, files: [{ path: 'a', status: 'A', added: 1, deleted: 0 }] });
      expect(apply).toHaveBeenLastCalledWith('conv', 'b', { force: true, confirm: false });
      apply.mockResolvedValueOnce({ files: [] });
      await at({ confirm: true });
      expect(apply).toHaveBeenLastCalledWith('conv', 'b', { force: false, confirm: true });
      // The team's own worktrees, by their key as the page encodes it.
      apply.mockResolvedValueOnce({ files: [] });
      await app.request(`/api/conversations/conv/agents/${encodeURIComponent(TEAM_WORKTREE)}/apply`, json('POST', {}));
      expect(apply).toHaveBeenLastCalledWith('conv', TEAM_WORKTREE, { force: false, confirm: false });
    } finally {
      apply.mockRestore();
    }
    const diff = vi.spyOn(orchestrator, 'agentDiff').mockResolvedValue('diff');
    try {
      const res = await app.request(`/api/conversations/conv/agents/${encodeURIComponent(TEAM_WORKTREE)}/diff`, { headers: HOST });
      expect(await res.text()).toBe('diff');
      expect(diff).toHaveBeenCalledWith('conv', TEAM_WORKTREE);
    } finally {
      diff.mockRestore();
    }
  });

  it("tries a command of the list being edited, and says what this computer's sandbox can do", async () => {
    const tried = vi.spyOn(orchestrator, 'tryCheckCommand').mockResolvedValue({ rule: 'command', status: 'passed', commandId: 'x' });
    const recheck = vi.spyOn(orchestrator, 'recheckChecks').mockResolvedValue({ id: 'c2' } as ChatMessage);
    try {
      const res = await app.request('/api/conversations/conv/checks/try', json('POST', { command: { id: 'x', run: ' npm test ' } }));
      expect(await res.json()).toEqual({ rule: 'command', status: 'passed', commandId: 'x' });
      expect(tried).toHaveBeenCalledWith('conv', { id: 'x', run: 'npm test' }, undefined);
      // With the permission the drawer shows, which the route checks.
      await app.request('/api/conversations/conv/checks/try', json('POST', { command: { id: 'x', run: 'true' }, permission: 'edit' }));
      expect(tried).toHaveBeenLastCalledWith('conv', { id: 'x', run: 'true' }, 'edit');
      expect(
        (await app.request('/api/conversations/conv/checks/try', json('POST', { command: { run: 'true' }, permission: 'root' }))).status,
      ).toBe(400);
      expect((await app.request('/api/conversations/conv/checks/try', json('POST', { command: { run: '' } }))).status).toBe(400);
      expect((await app.request('/api/conversations/conv/checks/try', json('POST', {}))).status).toBe(400);
      await app.request('/api/conversations/conv/checks/c1/recheck', json('POST', { confirm: true }));
      expect(recheck).toHaveBeenLastCalledWith('conv', 'c1', { confirm: true });
      await app.request('/api/conversations/conv/checks/c1/recheck', json('POST', { confirm: 'yes' }));
      expect(recheck).toHaveBeenLastCalledWith('conv', 'c1', { confirm: false });
    } finally {
      tried.mockRestore();
      recheck.mockRestore();
    }
    // The sandbox is never started by a test: what it would answer is stood in for.
    const saved = orchestrator.checkCommandDeps;
    orchestrator.checkCommandDeps = { ...saved, platform: 'linux', sandboxAvailable: async () => ({ ok: false, reason: 'no bubblewrap' }) };
    try {
      expect(await (await get('/api/checks/environment')).json()).toEqual({ platform: 'linux', sandbox: 'no bubblewrap' });
      orchestrator.checkCommandDeps = { ...saved, platform: 'darwin', sandboxAvailable: async () => ({ ok: true }) };
      expect(await (await get('/api/checks/environment')).json()).toEqual({ platform: 'darwin' });
    } finally {
      orchestrator.checkCommandDeps = saved;
    }
  });

  it('checks the latest team checks result again, skips it, or asks a member to fix it', async () => {
    const recheck = vi.spyOn(orchestrator, 'recheckChecks').mockResolvedValue({ id: 'c2' } as ChatMessage);
    const skip = vi.spyOn(orchestrator, 'skipChecks').mockReturnValue({ id: 'c1' } as ChatMessage);
    const fix = vi.spyOn(orchestrator, 'fixChecks').mockResolvedValue();
    try {
      const at = (what: string, body: unknown = {}) => app.request(`/api/conversations/conv/checks/c1/${what}`, json('POST', body));
      expect(await (await at('recheck')).json()).toEqual({ id: 'c2' });
      expect(recheck).toHaveBeenCalledWith('conv', 'c1', { confirm: false });
      expect(await (await at('skip')).json()).toEqual({ id: 'c1' });
      expect(skip).toHaveBeenCalledWith('conv', 'c1');
      expect((await at('fix', { agentId: 'a' })).status).toBe(202);
      expect(fix).toHaveBeenCalledWith('conv', 'c1', 'a');
      expect((await at('fix', {})).status).toBe(400);
    } finally {
      recheck.mockRestore();
      skip.mockRestore();
      fix.mockRestore();
    }
    // Without the mock: a result that is not there.
    expect((await app.request('/api/conversations/nope/checks/c1/skip', json('POST', {}))).status).toBe(404);
  });

  it('takes several working directories, each once and at most eight, and names all those missing', async () => {
    const post = (body: Record<string, unknown>) => app.request('/api/conversations', json('POST', body, { 'x-relay-lang': 'en' }));
    const agents = [{ name: 'Alice', provider: 'claude', role: '' }];
    const docs = join(project, 'docs');
    mkdirSync(docs);
    const [newA, newB] = ['new-a', 'new-b'].map((name) => join(project, name));

    const missing = await post({ agents, settings: { cwd: project, extraCwds: [newA, docs, newB] } });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: 'cwd-missing', paths: [newA, newB] });
    expect(existsSync(newA)).toBe(false);

    const made = await post({ agents, settings: { cwd: project, extraCwds: [newA, ' ', docs, newB] }, createCwd: true });
    expect(made.status).toBe(200);
    expect(((await made.json()) as Conversation).settings).toMatchObject({ cwd: project, extraCwds: [newA, docs, newB] });
    expect(statSync(newB).isDirectory()).toBe(true);
    // One folder: no extraCwds.
    expect(
      ((await (await post({ agents, settings: { cwd: project, extraCwds: [] } })).json()) as Conversation).settings,
    ).not.toHaveProperty('extraCwds');

    // The same folder twice, spelled another way, is refused; so are more than eight, and a list that is not one.
    const twice = await post({ agents, settings: { cwd: project, extraCwds: [docs, `${project}/./docs/`] } });
    expect(twice.status).toBe(400);
    expect((await twice.json()).error).toMatch(/listed twice/);
    const many = Array.from({ length: 8 }, (_, i) => join(project, `many-${i}`));
    for (const dir of many) mkdirSync(dir);
    expect((await post({ agents, settings: { cwd: project, extraCwds: many } })).status).toBe(400);
    expect((await post({ agents, settings: { cwd: project, extraCwds: many.slice(1) } })).status).toBe(200);
    expect((await post({ agents, settings: { cwd: project, extraCwds: 'nope' } })).status).toBe(400);
  });

  it("keeps a conversation's other working directories when settings come without a cwd, and takes a cwd alone as the only one", async () => {
    const docs = join(project, 'docs');
    mkdirSync(docs);
    const conv = await createConversation({ extraCwds: [docs] });
    const patch = (body: Record<string, unknown>) =>
      app.request(`/api/conversations/${conv.id}`, json('PATCH', body, { 'x-relay-lang': 'en' }));
    const settings = async () => store.get(conv.id)!.settings;
    expect(await settings()).toMatchObject({ cwd: project, extraCwds: [docs] });
    // Without a cwd: the folders it has.
    expect((await patch({ settings: { mode: 'relay' } })).status).toBe(200);
    expect(await settings()).toMatchObject({ mode: 'relay', cwd: project, extraCwds: [docs] });
    // A missing one is named, and created when asked; each one became a repository (edit mode).
    const more = join(project, 'more');
    const missing = await patch({ settings: { cwd: project, extraCwds: [docs, more] } });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: 'cwd-missing', paths: [more] });
    expect((await patch({ settings: { cwd: project, extraCwds: [docs, more] }, createCwd: true })).status).toBe(200);
    expect(await settings()).toMatchObject({ extraCwds: [docs, more] });
    expect(existsSync(join(project, '.git'))).toBe(true);
    // A cwd alone: the only one.
    expect((await patch({ settings: { cwd: project } })).status).toBe(200);
    expect(await settings()).not.toHaveProperty('extraCwds');
    // Edit mode in Harness Relay's own folder is refused after the first too.
    const { RELAY_ROOT } = await import('../src/server/protect');
    const refused = await patch({ settings: { cwd: project, extraCwds: [RELAY_ROOT], permission: 'edit' } });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: 'relay-folder' });
  });

  it('refuses edit mode in any working directory that holds Harness Relay, also one after the first', async () => {
    const { RELAY_ROOT } = await import('../src/server/protect');
    const agents = [{ name: 'Alice', provider: 'claude', role: '' }];
    const refused = await app.request(
      '/api/conversations',
      json(
        'POST',
        { agents, settings: { mode: 'roundtable', permission: 'edit', cwd: project, extraCwds: [RELAY_ROOT] } },
        { 'x-relay-lang': 'en' },
      ),
    );
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: 'relay-folder' });
  });

  it('says when edit mode is refused in the default working directories, where New chat and New automation start read-only', async () => {
    const put = (body: unknown) => app.request('/api/settings', json('PUT', body));
    // A project's folder: nothing said, so they start with Approve for me.
    expect(await (await put({ defaultCwd: project })).json()).not.toHaveProperty('defaultEditRefused');
    expect(await (await get('/api/settings')).json()).not.toHaveProperty('defaultEditRefused');
    // The home folder, where the agents' own settings are (the desktop app's default).
    expect(await (await put({ defaultCwd: homedir() })).json()).toMatchObject({ defaultEditRefused: true });
    expect(await (await get('/api/settings')).json()).toMatchObject({ defaultEditRefused: true });
    // One after the first that holds Harness Relay is enough.
    const { RELAY_ROOT } = await import('../src/server/protect');
    expect(await (await put({ defaultCwd: project, defaultExtraCwds: [RELAY_ROOT] })).json()).toMatchObject({ defaultEditRefused: true });
    expect(await (await put({ defaultCwd: project, defaultExtraCwds: [] })).json()).not.toHaveProperty('defaultEditRefused');
  });

  it('keeps several default working directories, which new conversations and the list get', async () => {
    const put = (body: unknown) => app.request('/api/settings', json('PUT', body));
    const docs = join(project, 'docs');
    mkdirSync(docs);
    const saved = await put({ defaultCwd: project, defaultExtraCwds: [docs] });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ defaultCwd: project, defaultExtraCwds: [docs] });
    expect(((await (await get('/api/cwds')).json()) as WorkingDirectories).dirs).toEqual([
      { path: project, default: true },
      { path: docs, default: true },
    ]);
    // A conversation that names no folder gets them all.
    const auto = await app.request('/api/conversations', json('POST', { settings: { autoTeam: true } }));
    expect(((await auto.json()) as Conversation).settings).toMatchObject({ cwd: project, extraCwds: [docs] });
    // The CLIs' own folder may not be inside any of them.
    expect((await put({ agentHome: join(docs, 'agents') })).status).toBe(400);
    // The default given alone has none after it.
    expect(await (await put({ defaultCwd: project })).json()).toMatchObject({ defaultExtraCwds: [] });
  });

  it('creates a missing directory when the team settings change, only when asked to', async () => {
    const conv = await createConversation();
    const patch = (id: string, body: Record<string, unknown>) => app.request(`/api/conversations/${id}`, json('PATCH', body));
    const dir = join(project, 'moved', 'here');
    const settings = { ...conv.settings, cwd: dir };

    const missing = await patch(conv.id, { settings });
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { code?: string }).code).toBe('cwd-missing');
    expect(existsSync(dir)).toBe(false);
    // A conversation that does not exist is also a 404, but not about the directory.
    const gone = await patch('no-such-conversation', { settings, createCwd: true });
    expect(gone.status).toBe(404);
    expect(((await gone.json()) as { code?: string }).code).toBeUndefined();
    expect(existsSync(dir)).toBe(false);

    // An invalid team is refused before anything is created.
    expect((await patch(conv.id, { agents: [{ name: 'Bad name!', provider: 'claude' }], settings, createCwd: true })).status).toBe(400);
    expect(existsSync(dir)).toBe(false);

    const res = await patch(conv.id, { settings, createCwd: true });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Conversation).settings.cwd).toBe(dir);
    expect(statSync(dir).isDirectory()).toBe(true);
  });
});

describe('accounts', () => {
  /** An app of its own, with the CLIs' own folder in the test's folder and the CLIs kept out of it. */
  function accountsApp(limits?: ServerLimits) {
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    settings.setAgentHome(join(root, `agents-${++n}`));
    const s = new Store(db);
    const hub = new Hub();
    const providers = new ProviderService(settings);
    const logout = vi.spyOn(providers, 'logout').mockResolvedValue('');
    const logoutIn = vi.spyOn(providers, 'logoutIn').mockResolvedValue('');
    const codexKey = vi.spyOn(providers, 'codexApiKeyLogin').mockResolvedValue('');
    const orch = new Orchestrator(s, hub, settings);
    const local = createApp({ auth: null, store: s, settings, hub, orchestrator: orch, providers, ...(limits ? { limits } : {}) });
    const call = (method: string, path: string, body: unknown = {}) => local.request(path, json(method, body, { 'x-relay-lang': 'en' }));
    const read = (path: string) => local.request(path, { headers: HOST });
    return { settings, providers, logout, logoutIn, codexKey, orch, call, read, store: s };
  }

  it('adds, names and lists accounts of a CLI, the default one first', async () => {
    const { call } = accountsApp();
    const add = await call('POST', '/api/settings/providers/codex/accounts', { label: ' Work ' });
    expect(add.status).toBe(200);
    const { id, settings: view } = (await add.json()) as { id: string; settings: SettingsView };
    const codex = view.providers.find((p) => p.provider === 'codex')!;
    expect(codex.accounts.map((a) => [a.id, a.label])).toEqual([
      ['', ''],
      [id, 'Work'],
    ]);
    expect(codex.accounts[1]!.home).toMatch(new RegExp(`codex-${id}$`));

    const renamed = (await (
      await call('PUT', `/api/settings/providers/codex/accounts/${id}`, { label: 'Personal' })
    ).json()) as SettingsView;
    expect(renamed.providers.find((p) => p.provider === 'codex')!.accounts[1]!.label).toBe('Personal');
    const def = (await (await call('PUT', '/api/settings/providers/codex/accounts/default', { label: 'Company' })).json()) as SettingsView;
    expect(def.providers.find((p) => p.provider === 'codex')!.accounts[0]!.label).toBe('Company');

    // Names on one line, of a sensible length; accounts the CLI has.
    expect((await call('POST', '/api/settings/providers/codex/accounts', { label: 'a\nb' })).status).toBe(400);
    expect((await call('POST', '/api/settings/providers/codex/accounts', { label: 'x'.repeat(41) })).status).toBe(400);
    expect((await call('POST', '/api/settings/providers/codex/accounts', { label: 7 })).status).toBe(400);
    expect((await call('PUT', '/api/settings/providers/claude/accounts/' + id, { label: 'x' })).status).toBe(404);
    expect((await call('PUT', '/api/settings/providers/nope/accounts/default', { label: 'x' })).status).toBe(404);
  });

  it("gives each account's plan usage, asked again on request, for accounts the CLI has", async () => {
    const { call, read, providers } = accountsApp();
    const id = ((await (await call('POST', '/api/settings/providers/claude/accounts', { label: 'Work' })).json()) as { id: string }).id;
    const usage = vi.spyOn(providers, 'usage').mockImplementation(async (p, account = '') => ({
      provider: p,
      account,
      plan: 'max',
      limits: [{ span: 'week', usedPercent: 55 }],
      checkedAt: 1,
    }));
    const def = await read('/api/providers/claude/usage');
    expect(def.status).toBe(200);
    expect(await def.json()).toEqual({
      provider: 'claude',
      account: '',
      plan: 'max',
      limits: [{ span: 'week', usedPercent: 55 }],
      checkedAt: 1,
    });
    expect((await (await read(`/api/providers/claude/usage?account=${id}&refresh=1`)).json()) as { account: string }).toMatchObject({
      account: id,
    });
    expect((await read('/api/providers/claude/usage?account=default')).status).toBe(200);
    expect(usage.mock.calls).toEqual([
      ['claude', '', false],
      ['claude', id, true],
      ['claude', '', false],
    ]);
    expect((await read('/api/providers/claude/usage?account=nope')).status).toBe(404);
    expect((await read('/api/providers/nope/usage')).status).toBe(404);
    expect(usage).toHaveBeenCalledTimes(3);
  });

  it("keeps each account's defaults and what its runs leave out apart, without asking the CLIs again", async () => {
    const { call, settings, providers } = accountsApp();
    const id = ((await (await call('POST', '/api/settings/providers/claude/accounts', { label: 'Work' })).json()) as { id: string }).id;
    const invalidate = vi.spyOn(providers, 'invalidate');
    const res = await call('PUT', `/api/settings/providers/claude/accounts/${id}`, {
      defaultModel: 'sonnet',
      defaultEffort: 'high',
      nativeOff: ['hooks'],
      nativeItems: { skills: ['commit'] },
    });
    expect(res.status).toBe(200);
    const accounts = ((await res.json()) as SettingsView).providers.find((p) => p.provider === 'claude')!.accounts;
    expect(accounts.map((a) => [a.id, a.defaultModel, a.defaultEffort, a.nativeOff, a.nativeItems])).toEqual([
      ['', '', '', [], {}],
      [id, 'sonnet', 'high', ['hooks'], { skills: ['commit'] }],
    ]);
    expect([settings.defaultModel('claude'), settings.defaultModel('claude', id)]).toEqual(['', 'sonnet']);
    // The models are layered with each account's defaults at every request: nothing to ask again.
    expect(invalidate).not.toHaveBeenCalled();
    expect((await call('PUT', `/api/settings/providers/claude/accounts/${id}`, { defaultEffort: 'not an effort!' })).status).toBe(400);
    expect((await call('PUT', '/api/settings/providers/claude/accounts/nope', { defaultModel: 'opus' })).status).toBe(404);
    // Its name is in the status: that is checked again.
    await call('PUT', `/api/settings/providers/claude/accounts/${id}`, { label: 'Office' });
    expect(invalidate).toHaveBeenCalledWith('claude');
  });

  it('signs a Codex account in with its key and saves its defaults in the same request', async () => {
    const { call, settings, codexKey } = accountsApp();
    const id = ((await (await call('POST', '/api/settings/providers/codex/accounts', { label: 'Work' })).json()) as { id: string }).id;
    const res = await call('PUT', `/api/settings/providers/codex/accounts/${id}`, {
      apiKey: 'sk-codex-work',
      defaultModel: 'gpt-b',
      nativeOff: ['hooks'],
    });
    expect(res.status).toBe(200);
    expect(codexKey).toHaveBeenCalledWith('sk-codex-work', id);
    expect([settings.defaultModel('codex', id), settings.nativeOff('codex', id), settings.hasStoredApiKey('codex', id)]).toEqual([
      'gpt-b',
      ['hooks'],
      false,
    ]);
    // A sign-in that fails saves nothing.
    codexKey.mockRejectedValueOnce(new Error('bad key'));
    expect((await call('PUT', `/api/settings/providers/codex/accounts/${id}`, { apiKey: 'sk-bad', defaultModel: 'gpt-c' })).status).toBe(
      500,
    );
    expect(settings.defaultModel('codex', id)).toBe('gpt-b');
  });

  it("lists every account's models over HTTP, each with its own defaults", async () => {
    const { call, read, settings } = accountsApp();
    // Not installed: no CLI runs (Claude Code's models are read from its settings file, Muse Code's are a list of Harness Relay's own).
    settings.update('codex', { bin: join(root, 'no-such-codex') });
    settings.update('grok', { bin: join(root, 'no-such-grok') });
    for (const p of OPEN_PROVIDERS) settings.update(p, { bin: join(root, `no-such-${p}`) });
    const id = ((await (await call('POST', '/api/settings/providers/claude/accounts', { label: 'Work' })).json()) as { id: string }).id;
    await call('PUT', `/api/settings/providers/claude/accounts/${id}`, { defaultModel: 'sonnet' });
    await call('PUT', '/api/settings/providers/claude/accounts/default', { defaultModel: 'opus' });
    const models = (await (await read('/api/models')).json()) as ProviderModels[];
    expect(models.map((m) => [m.provider, m.account ?? '', m.defaultModel])).toEqual([
      ['claude', '', 'opus'],
      ['claude', id, 'sonnet'],
      ['codex', '', undefined],
      ['grok', '', undefined],
      ['antigravity', '', undefined],
      ['copilot', '', undefined],
      ['muse', '', undefined],
      // The open agents have their default account only.
      ...OPEN_PROVIDERS.map((p) => [p, '', undefined]),
    ]);
    // And no other: they have no sign-in.
    expect((await call('POST', '/api/settings/providers/opencode/accounts', { label: 'Work' })).status).toBe(400);
  });

  it('gives the UI the limits the environment sets, and keeps to them for accounts and teams', async () => {
    expect(await (await app.request('/api/limits', { headers: HOST })).json()).toEqual(DEFAULT_LIMITS);
    const limits = { ...DEFAULT_LIMITS, maxAccounts: 2, maxTeamAgents: 3, turnTimeoutMinutes: 90, jobsPerChat: 1, jobMaxHours: 48 };
    const { call, read } = accountsApp(limits);
    expect(await (await read('/api/limits')).json()).toEqual(limits);
    expect((await call('POST', '/api/settings/providers/codex/accounts', { label: 'Work' })).status).toBe(200);
    const more = await call('POST', '/api/settings/providers/codex/accounts', { label: 'One more' });
    expect(more.status).toBe(409);
    expect((await more.json()).error).toMatch(/up to 2 accounts/);

    const team = (size: number) => Array.from({ length: size }, (_, i) => ({ name: `A${i}`, provider: 'claude', role: '' }));
    expect((await call('POST', '/api/conversations', { agents: team(3), settings: { cwd: project } })).status).toBe(200);
    const big = await call('POST', '/api/conversations', { agents: team(4), settings: { cwd: project } });
    expect(big.status).toBe(400);
    expect((await big.json()).error).toBe('At most 3 members');
    expect((await call('POST', '/api/presets', { name: 'Big', agents: team(4) })).status).toBe(400);
  });

  it('allows up to ten accounts per CLI, the default one included', async () => {
    const { call } = accountsApp();
    for (let i = 0; i < 9; i++) expect((await call('POST', '/api/settings/providers/grok/accounts', { label: `A${i}` })).status).toBe(200);
    const more = await call('POST', '/api/settings/providers/grok/accounts', { label: 'One more' });
    expect(more.status).toBe(409);
    expect((await more.json()).error).toMatch(/up to 10 accounts/);
    expect((await call('POST', '/api/settings/providers/claude/accounts', { label: 'Other CLI' })).status).toBe(200);
  });

  it("keeps each account's key: Claude Code's and Grok's in Harness Relay, Codex's by signing it in", async () => {
    const { call, codexKey, settings } = accountsApp();
    const claude = ((await (await call('POST', '/api/settings/providers/claude/accounts', { label: 'Work' })).json()) as { id: string }).id;
    const codex = ((await (await call('POST', '/api/settings/providers/codex/accounts', { label: 'Work' })).json()) as { id: string }).id;
    const view = (await (
      await call('PUT', `/api/settings/providers/claude/accounts/${claude}`, { apiKey: 'sk-ant-work-98765' })
    ).json()) as SettingsView;
    // Shorter than 20 characters: nothing of it shows (`maskSecret`).
    expect(view.providers[0]!.accounts[1]!.apiKeyMasked).toBe('••••');
    expect(view.providers[0]!.apiKeyMasked).toBe(''); // the default account's is its own
    expect(settings.env('claude', claude).ANTHROPIC_API_KEY).toBe('sk-ant-work-98765');
    await call('PUT', `/api/settings/providers/codex/accounts/${codex}`, { apiKey: 'sk-codex-key' });
    expect(codexKey).toHaveBeenCalledWith('sk-codex-key', codex);
    await call('PUT', '/api/settings/providers/codex/accounts/default', { apiKey: 'sk-codex-default' });
    expect(codexKey).toHaveBeenLastCalledWith('sk-codex-default', '');
    expect(settings.hasStoredApiKey('codex', codex)).toBe(false);
    const removed = (await (
      await call('PUT', `/api/settings/providers/claude/accounts/${claude}`, { apiKey: null })
    ).json()) as SettingsView;
    expect(removed.providers[0]!.accounts[1]!.apiKeyMasked).toBe('');
  });

  it.skipIf(process.platform === 'win32')('refuses a sign-in on a CLI too old to start, saying which version it needs', async () => {
    const { call, settings } = accountsApp();
    const bin = join(root, `codex-too-old-${++n}`);
    writeFileSync(bin, `#!/bin/sh\necho "$*" >> "${bin}.starts"\n[ "$1" = "--version" ] && echo "codex-cli 0.27.0"\nexit 0\n`, {
      mode: 0o755,
    });
    settings.update('codex', { bin });
    const res = await call('POST', '/api/providers/codex/login', { method: 'device' });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/^Codex 0\.27\.0 is too old: Harness Relay needs \d+\.\d+\.\d+ or later/);
    // `codex login` was never started.
    expect(readFileSync(`${bin}.starts`, 'utf8').trim().split('\n')).toEqual(['--version']);
  });

  it('refuses a Google sign-in for an Antigravity account besides the default one, which signs in with its key', async () => {
    const { call, read } = accountsApp();
    const id = ((await (await call('POST', '/api/settings/providers/antigravity/accounts', { label: 'Team' })).json()) as { id: string })
      .id;
    const res = await call('POST', `/api/providers/antigravity/login?account=${id}`, { method: 'google' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Gemini API key/);
    expect((await (await read('/api/providers/antigravity/login-methods')).json()).map((m: { id: string }) => m.id)).toEqual(['google']);
  });

  it('refuses a Meta sign-in for a Muse Code account besides the default one, which signs in with its key', async () => {
    const { call, read } = accountsApp();
    const id = ((await (await call('POST', '/api/settings/providers/muse/accounts', { label: 'Team' })).json()) as { id: string }).id;
    const res = await call('POST', `/api/providers/muse/login?account=${id}`, { method: 'meta' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/runs on a Meta API key only/);
    // The default account signs in with its Meta account (a device code).
    expect(await (await read('/api/providers/muse/login-methods')).json()).toEqual([
      { id: 'meta', label: expect.stringContaining('Meta'), description: expect.any(String) },
    ]);
  });

  it('signs each account in and out on its own, and refuses accounts the CLI does not have', async () => {
    const { call, read, providers, logout } = accountsApp();
    const id = ((await (await call('POST', '/api/settings/providers/claude/accounts', { label: 'Work' })).json()) as { id: string }).id;
    const start = vi.spyOn(providers, 'startLogin').mockImplementation((p, method, account = '') => ({
      id: 'l1',
      provider: p,
      account,
      method: method ?? '',
      state: 'running',
      startedAt: 1,
      output: '',
      urls: [],
      codes: [],
      wantsInput: false,
    }));
    const started = await call('POST', `/api/providers/claude/login?account=${id}`, { method: 'claudeai' });
    expect(await started.json()).toMatchObject({ account: id, method: 'claudeai' });
    expect(start).toHaveBeenCalledWith('claude', 'claudeai', id);
    await call('POST', '/api/providers/claude/login', { method: 'console' });
    expect(start).toHaveBeenLastCalledWith('claude', 'console', '');
    await call('POST', `/api/providers/claude/logout?account=${id}`);
    expect(logout).toHaveBeenCalledWith('claude', id);
    expect(await (await read(`/api/providers/claude/login?account=${id}`)).json()).toBeNull();

    for (const res of [
      await call('POST', '/api/providers/claude/login?account=missing1', { method: 'claudeai' }),
      await call('POST', '/api/providers/codex/logout?account=' + id),
      await call('POST', '/api/providers/claude/login/input?account=missing1', { text: 'x' }),
      await call('DELETE', '/api/providers/claude/login?account=missing1'),
    ]) {
      expect(res.status).toBe(404);
      expect((await res.json()).error).toMatch(/has no account/);
    }
  });

  it('removes an account: signs it out, deletes its folder, and its agents use the default account', async () => {
    const { call, settings, logoutIn } = accountsApp();
    const id = ((await (await call('POST', '/api/settings/providers/grok/accounts', { label: 'Team' })).json()) as { id: string }).id;
    const home = settings.env('grok', id).GROK_HOME!;
    writeFileSync(join(home, 'auth.json'), '{}');
    settings.setLead({ provider: 'grok', account: id });
    // While the CLI signs out (up to 15 s), a turn that starts runs as the default account, not in the
    // folder about to be deleted; the sign-out itself is the account's, never the default one's.
    const during: { known: boolean; turnHome?: string }[] = [];
    logoutIn.mockImplementation(async () => {
      during.push({ known: settings.hasAccount('grok', id), turnHome: settings.env('grok', id).GROK_HOME });
      return '';
    });

    expect((await call('DELETE', '/api/settings/providers/grok/accounts/default')).status).toBe(400);
    const res = await call('DELETE', `/api/settings/providers/grok/accounts/${id}`);
    expect(res.status).toBe(200);
    expect(logoutIn).toHaveBeenCalledWith('grok', expect.objectContaining({ GROK_HOME: home }), 15_000, false);
    expect(during).toEqual([{ known: false, turnHome: settings.agentHomeFor('grok') }]);
    expect(existsSync(home)).toBe(false);
    const view = (await res.json()) as SettingsView;
    expect(view.providers.find((p) => p.provider === 'grok')!.accounts.map((a) => a.id)).toEqual(['']);
    expect(view.lead).toEqual({ provider: 'grok' });
    expect(settings.env('grok', id).GROK_HOME).toBe(settings.agentHomeFor('grok'));
    expect((await call('DELETE', `/api/settings/providers/grok/accounts/${id}`)).status).toBe(404);
  });

  it('refuses to remove an account while a conversation runs', async () => {
    const { call, orch } = accountsApp();
    const id = ((await (await call('POST', '/api/settings/providers/claude/accounts', { label: 'Work' })).json()) as { id: string }).id;
    vi.spyOn(orch, 'anyRunning').mockReturnValue(true);
    const busy = await call('DELETE', `/api/settings/providers/claude/accounts/${id}`);
    expect(busy.status).toBe(409);
    expect((await busy.json()).error).toMatch(/before removing an account/);
  });

  it("keeps each member's account and the lead agent's, dropping anything that is not an account id", async () => {
    const { call, store: s } = accountsApp();
    const id = ((await (await call('POST', '/api/settings/providers/codex/accounts', { label: 'Work' })).json()) as { id: string }).id;
    const res = await call('POST', '/api/conversations', {
      agents: [
        { name: 'Ann', provider: 'codex', role: '', account: id },
        { name: 'Bob', provider: 'codex', role: '', account: '../evil' },
        { name: 'Cy', provider: 'codex', role: '' },
      ],
      settings: { mode: 'roundtable', permission: 'read-only', cwd: project },
    });
    const conv = (await res.json()) as Conversation;
    expect(conv.agents.map((a) => a.account)).toEqual([id, undefined, undefined]);
    expect(s.get(conv.id)!.agents[0]!.account).toBe(id);

    const lead = (await (await call('PUT', '/api/settings', { lead: { provider: 'codex', account: id } })).json()) as SettingsView;
    expect(lead.lead).toEqual({ provider: 'codex', account: id });
    // One the CLI does not have is the default account.
    const other = (await (await call('PUT', '/api/settings', { lead: { provider: 'claude', account: id } })).json()) as SettingsView;
    expect(other.lead).toEqual({ provider: 'claude' });
  });

  it("keeps each member's own limit for the CLIs that have one, drops another CLI's, and refuses one out of bounds", async () => {
    const { call, store: s } = accountsApp();
    const res = await call('POST', '/api/conversations', {
      agents: [
        { name: 'Ann', provider: 'claude', role: '', limits: { usd: 1.5 } },
        { name: 'Bob', provider: 'opencode', role: '', limits: { steps: 30, usd: 9 } },
        { name: 'Cy', provider: 'codex', role: '', limits: { usd: 4 } },
        { name: 'Di', provider: 'claude', role: '', limits: null },
      ],
      settings: { mode: 'roundtable', permission: 'read-only', cwd: project },
    });
    expect(res.status).toBe(200);
    const conv = (await res.json()) as Conversation;
    expect(conv.agents.map((a) => a.limits)).toEqual([{ usd: 1.5 }, { steps: 30 }, undefined, undefined]);
    expect(s.get(conv.id)!.agents[0]!.limits).toEqual({ usd: 1.5 });
    for (const limits of [{ aiCredits: 10 }, { aiCredits: 30.5 }, { aiCredits: 'many' }]) {
      const bad = await call('POST', '/api/presets', {
        name: 'Capped',
        agents: [{ name: 'Pilot', provider: 'copilot', role: '', limits }],
      });
      expect(bad.status).toBe(400);
      expect((await bad.json()).error).toBe('Member "Pilot" has an invalid limit: it must be from 30 to 1000000');
    }
    const saved = await call('POST', '/api/presets', {
      name: 'Capped',
      agents: [{ name: 'Pilot', provider: 'copilot', role: '', limits: { aiCredits: 60 } }],
    });
    expect(((await saved.json()) as TeamPreset).agents[0]!.limits).toEqual({ aiCredits: 60 });
  });
});

describe('default team checks', () => {
  it('keeps the list new chats start with in Settings, tidied, for every browser and after a restart, and none when emptied', async () => {
    const db = openDatabase(':memory:');
    const s = new SettingsStore(db);
    const store = new Store(db);
    const hub = new Hub();
    const orchestrator = new Orchestrator(store, hub, s);
    const app = createApp({ auth: null, store, settings: s, hub, orchestrator, providers: new ProviderService(s) });
    const put = async (body: unknown) => app.request('/api/settings', json('PUT', body));
    const view = async () => (await (await app.request('/api/settings', { headers: HOST })).json()) as SettingsView;
    expect((await view()).checksDefault).toBeUndefined();

    const set = await put({
      checksDefault: { protectedPaths: ['  .env ', '.env', '/secrets/'], commands: [{ run: ' npm test ' }], fromDefault: true },
    });
    expect(set.status).toBe(200);
    const list = ((await set.json()) as SettingsView).checksDefault!;
    // Tidied as a chat's list is; never marked as a copy of itself.
    expect(list).toMatchObject({ protectedPaths: ['.env', '/secrets/'], commands: [{ run: 'npm test' }] });
    expect(list.fromDefault).toBeUndefined();
    expect((await view()).checksDefault).toEqual(list);
    // Kept in the database: another server on it has it too.
    expect(new SettingsStore(db).view().checksDefault).toEqual(list);

    // A list that cannot be used changes nothing.
    expect((await put({ checksDefault: { protectedPaths: ['../outside'] } })).status).toBe(400);
    expect((await put({ checksDefault: 'npm test' })).status).toBe(400);
    expect((await view()).checksDefault).toEqual(list);
    // Emptied, or null: none.
    expect(((await (await put({ checksDefault: {} })).json()) as SettingsView).checksDefault).toBeUndefined();
    await put({ checksDefault: { commitPattern: '^feat' } });
    expect(((await (await put({ checksDefault: null })).json()) as SettingsView).checksDefault).toBeUndefined();
    expect(new SettingsStore(db).view().checksDefault).toBeUndefined();
  });

  it('merges independent edits to default hooks and checks, including clears, and rejects invalid patches atomically', async () => {
    const patch = (fields: unknown) => app.request('/api/settings/checks-default', json('PATCH', fields));
    const view = async () => ((await (await app.request('/api/settings', { headers: HOST })).json()) as SettingsView).checksDefault;
    const hooks = [{ id: 'hook', when: 'before', tools: 'command', run: 'echo hook' }];
    const protectedPaths = ['*.pem'];
    const results = await Promise.all([patch({ hooks }), patch({ protectedPaths })]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(await view()).toEqual({ hooks, protectedPaths });

    expect((await patch({ protectedPaths: [], hooks: 'invalid' })).status).toBe(400);
    expect(await view()).toEqual({ hooks, protectedPaths });
    expect(await (await patch({ protectedPaths: [] })).json()).toEqual({ hooks });
    expect(await (await patch({ hooks: [] })).json()).toEqual({});
    expect(await view()).toBeUndefined();
    // The app preview rule and fixing by itself: true keeps one, false takes it out, anything else is refused.
    expect(await (await patch({ previewApp: true, autoFix: true })).json()).toEqual({ previewApp: true, autoFix: true });
    expect((await patch({ previewApp: 'yes' })).status).toBe(400);
    expect(await (await patch({ previewApp: false })).json()).toEqual({ autoFix: true });
    // Fixing by itself alone is kept, for the rules a template brings.
    expect(await view()).toEqual({ autoFix: true });
  });

  it('keeps the mark of a copied default in a new chat, and never in a template', async () => {
    const conv = await createConversation({ checks: { protectedPaths: ['.env'], fromDefault: true } });
    expect(store.get(conv.id)!.settings.checks).toEqual({ protectedPaths: ['.env'], fromDefault: true });
    // Without rules there is nothing to replace: no mark.
    const empty = await createConversation({ checks: { fromDefault: true } });
    expect(store.get(empty.id)!.settings.checks).toEqual({});
    const res = await app.request(
      '/api/presets',
      json('POST', {
        name: 'From a chat',
        agents: [{ name: 'A', provider: 'claude', role: '' }],
        settings: { mode: 'roundtable', permission: 'edit', checks: { protectedPaths: ['.env'], fromDefault: true } },
      }),
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as TeamPreset).settings.checks).toEqual({ protectedPaths: ['.env'] });
  });
});

describe('POST /api/presets', () => {
  it('never takes the id of a built-in template', async () => {
    const res = await app.request(
      '/api/presets',
      json('POST', { id: 'builtin-general', name: 'Mine', agents: [{ name: 'A', provider: 'claude', role: '' }] }),
    );
    expect(res.status).toBe(200);
    const preset = (await res.json()) as { id: string };
    expect(preset.id).toMatch(/^user-/);
    const presets = (await (await get('/api/presets')).json()) as { id: string; name: string }[];
    expect(presets.filter((p) => p.id === 'builtin-general')).toHaveLength(1);
  });
});

describe('shared templates and the template gallery', () => {
  const BASE = 'https://gallery.example/';
  const ID = 'abcdefghijk2';
  const template = (o: Record<string, unknown> = {}) => ({
    format: 'harness-relay/template',
    version: 1,
    name: 'Shared team',
    settings: { mode: 'roundtable', rounds: 2 },
    agents: [{ name: 'Writer', provider: 'claude', role: 'Write it.' }],
    ...o,
  });

  /** The gallery's side: its templates (published), those sent from here (by id, with their key), and every call. */
  let remote: {
    calls: { method: string; url: string; auth?: string; body?: { author: string; template: Record<string, unknown> } }[];
    sent: Map<string, { key: string; author: string; template: Record<string, unknown>; state: Record<string, unknown> }>;
    down: boolean;
  };
  let keyring: Map<string, string>;

  /**
   * The app with a gallery at BASE whose fetch is a fake answering as the gallery's Worker does (the
   * gallery repository's src/api.mjs), and a credential store in memory.
   */
  async function galleryApp(o: { keyring?: boolean } = {}) {
    const { Gallery } = await import('../src/server/gallery');
    remote = { calls: [], sent: new Map(), down: false };
    keyring = new Map();
    const db = openDatabase(':memory:');
    const secrets = {
      storage: 'keychain' as const,
      get: (n: string) => keyring.get(n) ?? null,
      set: (n: string, v: string) => void keyring.set(n, v),
      delete: (n: string) => void keyring.delete(n),
    };
    const settings = new SettingsStore(db, o.keyring === false ? undefined : secrets);
    store = new Store(db);
    const hub = new Hub();
    const reply = (status: number, body?: unknown) => new Response(body === undefined ? '' : JSON.stringify(body), { status });
    const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
      if (remote.down) throw new TypeError('fetch failed');
      const method = init?.method ?? 'GET';
      const auth = ((init?.headers ?? {}) as Record<string, string>).authorization?.replace(/^Bearer /, '');
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      remote.calls.push({ method, url: String(url), auth, body });
      const path = String(url).slice(BASE.length);
      if (path === 'api/templates' && method === 'GET') {
        return reply(200, {
          format: 'harness-relay/gallery',
          version: 1,
          templates: [
            {
              id: ID,
              name: 'Shared team',
              author: 'Someone',
              publishedAt: '2026-11-01T00:00:00Z',
              mode: 'roundtable',
              agents: [{ name: 'Writer', provider: 'claude' }],
            },
          ],
        });
      }
      if (path === `api/templates/${ID}` && method === 'GET')
        return reply(200, { ...template(), id: ID, author: 'Someone', publishedAt: '2026-11-01T00:00:00Z' });
      if (path === 'api/templates' && method === 'POST') {
        const id = `sent${remote.sent.size + 1}`.padEnd(12, 'x');
        remote.sent.set(id, {
          key: `key-${id}-${'k'.repeat(30)}`,
          author: body.author,
          template: body.template,
          state: { published: false, pending: true },
        });
        return reply(201, { id, editKey: remote.sent.get(id)!.key, state: { published: false, pending: true } });
      }
      const m = /^api\/templates\/([a-z0-9]+)(\/state)?$/.exec(path);
      const mine = m && remote.sent.get(m[1]!);
      if (!mine) return reply(404, { error: 'not-found' });
      if (auth !== mine.key) return reply(401, { error: 'unauthorized' });
      if (m[2] && method === 'GET') return reply(200, { id: m[1], state: mine.state });
      if (method === 'PUT') {
        Object.assign(mine, { author: body.author, template: body.template, state: { ...mine.state, pending: true } });
        return reply(200, { id: m[1], state: mine.state });
      }
      if (method === 'DELETE') {
        remote.sent.delete(m[1]!);
        return reply(200, { ok: true });
      }
      return reply(404, { error: 'not-found' });
    }) as typeof fetch;
    const gallery = new Gallery({ url: BASE, fetch: fetchFn });
    app = createApp({
      auth: null,
      store,
      settings,
      hub,
      orchestrator: new Orchestrator(store, hub, settings),
      providers: new ProviderService(settings),
      folderPicker: noPicker,
      gallery,
    });
    return { settings, db };
  }

  const presets = async () =>
    (await (await get('/api/presets')).json()) as {
      id: string;
      name: string;
      source?: unknown;
      published?: unknown;
      settings: { permission: string };
    }[];
  const mine = async (agents: unknown[] = [{ name: 'A', provider: 'claude', role: 'Do it.', account: 'work', tools: { memory: true } }]) =>
    (await (await app.request('/api/presets', json('POST', { name: 'Mine', agents }))).json()) as { id: string };

  it("lists the gallery's templates", async () => {
    await galleryApp();
    const res = await get('/api/templates/gallery');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ url: BASE, templates: [{ id: ID, author: 'Someone' }] });
  });

  it('reads a template to show it, saving nothing', async () => {
    await galleryApp();
    const before = (await presets()).length;
    const res = await app.request('/api/templates/preview', json('POST', { url: `${BASE}t/?id=${ID}` }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      template: { id: ID, author: 'Someone', name: 'Shared team', agents: [{ name: 'Writer', role: 'Write it.' }] },
      source: { kind: 'gallery', id: ID, author: 'Someone', url: `${BASE}t/?id=${ID}` },
    });
    expect(await presets()).toHaveLength(before);
    // A file that is not a template, a link that is not into the gallery, one the gallery lacks.
    expect((await app.request('/api/templates/preview', json('POST', { text: '{"format":"other"}' }))).status).toBe(400);
    expect((await app.request('/api/templates/preview', json('POST', { url: 'https://evil.example/t/?id=x-1' }))).status).toBe(400);
    expect((await app.request('/api/templates/preview', json('POST', { url: `${BASE}t/?id=gone1` }))).status).toBe(404);
  });

  it("loads a template as a copy of the user's own, which keeps where it came from", async () => {
    await galleryApp();
    const res = await app.request('/api/templates/import', json('POST', { url: ID }));
    expect(res.status).toBe(200);
    const loaded = (await res.json()) as { id: string; source: { kind: string; author: string } };
    expect(loaded.id).toMatch(/^user-/);
    expect(loaded.source).toMatchObject({ kind: 'gallery', id: ID, author: 'Someone' });
    expect((await presets()).find((p) => p.id === loaded.id)).toMatchObject({
      name: 'Shared team',
      settings: { permission: 'read-only' },
      source: { author: 'Someone' },
    });

    // Changed and saved again in the editor (which sends no source): still from the gallery.
    const saved = await app.request(
      '/api/presets',
      json('POST', { id: loaded.id, name: 'Mine now', agents: [{ name: 'Writer', provider: 'claude', role: 'Edit it.' }] }),
    );
    expect(await saved.json()).toMatchObject({ id: loaded.id, name: 'Mine now', source: { kind: 'gallery', author: 'Someone' } });

    const fromFile = await app.request('/api/templates/import', json('POST', { text: JSON.stringify(template({ name: 'From a file' })) }));
    expect(await fromFile.json()).toMatchObject({ name: 'From a file', source: { kind: 'file' } });
    // A source the browser sends is not taken.
    const made = await app.request(
      '/api/presets',
      json('POST', {
        name: 'Made here',
        source: { kind: 'gallery', author: 'famous', importedAt: 1 },
        agents: [{ name: 'A', provider: 'claude', role: '' }],
      }),
    );
    expect(await made.json()).not.toHaveProperty('source');
  });

  it("exports a template of the user's as its file, never a built-in one", async () => {
    await galleryApp();
    const { id } = await mine();
    const exported = await get(`/api/presets/${id}/export`, { 'x-relay-lang': 'en' });
    expect(await exported.json()).toEqual({
      format: 'harness-relay/template',
      version: 1,
      name: 'Mine',
      lang: 'en',
      settings: { mode: 'roundtable', rounds: 1, maxHops: 8 },
      agents: [{ name: 'A', provider: 'claude', role: 'Do it.' }],
    });
    expect((await get('/api/presets/builtin-general/export')).status).toBe(400);
    expect((await get('/api/presets/user-missing/export')).status).toBe(404);
  });

  it('publishes a template without an account, keeps its key in the credential store, updates it and takes it down', async () => {
    const { db } = await galleryApp();
    const { id } = await mine();
    expect(await (await get(`/api/presets/${id}/publication`)).json()).toBeNull();

    const sent = await app.request(`/api/presets/${id}/publish`, json('POST', { author: '  Mei   Lin ' }));
    expect(sent.status).toBe(200);
    const pub = (await sent.json()) as { galleryId: string; author: string; url: string; state: unknown };
    expect(pub).toEqual({
      galleryId: pub.galleryId,
      author: 'Mei Lin',
      url: `${BASE}t/?id=${pub.galleryId}`,
      state: { published: false, pending: true },
    });
    const there = remote.sent.get(pub.galleryId)!;
    // What went: the template as its file holds it, without the account or tools; under the author name.
    expect(remote.calls.at(-1)).toMatchObject({
      method: 'POST',
      url: `${BASE}api/templates`,
      auth: undefined,
      body: { author: 'Mei Lin' },
    });
    expect(JSON.stringify(there.template)).not.toMatch(/work|memory|permission/);
    // The key: in the credential store, never in the database or the answers.
    expect(keyring.get(`template-${pub.galleryId}`)).toBe(there.key);
    expect(JSON.stringify(db.prepare('SELECT * FROM published_templates').all())).not.toContain(there.key);
    expect(JSON.stringify(pub)).not.toContain(there.key);
    expect((await presets()).find((p) => p.id === id)).toMatchObject({ published: { galleryId: pub.galleryId, author: 'Mei Lin' } });

    // Where it stands, asked with its key.
    there.state = { published: false, pending: false, rejected: 'Empty roles.' };
    expect(await (await get(`/api/presets/${id}/publication`)).json()).toMatchObject({
      galleryId: pub.galleryId,
      state: { rejected: 'Empty roles.' },
    });
    expect(remote.calls.at(-1)).toMatchObject({ method: 'GET', url: `${BASE}api/templates/${pub.galleryId}/state`, auth: there.key });

    // An update: the saved template, under the name given now.
    await app.request(
      '/api/presets',
      json('POST', { id, name: 'Mine', agents: [{ name: 'A', provider: 'claude', role: 'Do it better.' }] }),
    );
    const updated = await app.request(`/api/presets/${id}/publish`, json('POST', { author: 'Mei' }));
    expect(await updated.json()).toMatchObject({ galleryId: pub.galleryId, author: 'Mei', state: { pending: true } });
    expect(remote.calls.at(-1)).toMatchObject({
      method: 'PUT',
      auth: there.key,
      body: { author: 'Mei', template: { agents: [{ role: 'Do it better.' }] } },
    });

    // Taken down: out of the gallery, and forgotten here with its key.
    expect(await (await app.request(`/api/presets/${id}/publish`, json('DELETE', {}))).json()).toEqual({ ok: true, removed: true });
    expect(remote.sent.has(pub.galleryId)).toBe(false);
    expect(keyring.size).toBe(0);
    expect(await (await get(`/api/presets/${id}/publication`)).json()).toBeNull();
    expect((await app.request(`/api/presets/${id}/publish`, json('DELETE', {}))).status).toBe(404);
  });

  it('needs an author name, and never publishes a built-in template', async () => {
    await galleryApp();
    const { id } = await mine();
    for (const author of [undefined, '', '   ', 'x'.repeat(41), 'a\u0007b']) {
      expect((await app.request(`/api/presets/${id}/publish`, json('POST', { author }))).status).toBe(400);
    }
    expect((await app.request('/api/presets/builtin-general/publish', json('POST', { author: 'Mei' }))).status).toBe(400);
    expect(remote.calls).toHaveLength(0);
  });

  it('takes a published template out of the gallery before deleting it, and deletes nothing when the gallery is down', async () => {
    await galleryApp();
    const { id } = await mine();
    const pub = (await (await app.request(`/api/presets/${id}/publish`, json('POST', { author: 'Mei' }))).json()) as { galleryId: string };
    remote.down = true;
    const refused = await app.request(`/api/presets/${id}`, json('DELETE', {}));
    expect(refused.status).toBe(502);
    expect((await presets()).some((p) => p.id === id)).toBe(true);
    // While the gallery is down, where it stands says why it is not known.
    expect(await (await get(`/api/presets/${id}/publication`)).json()).toMatchObject({
      galleryId: pub.galleryId,
      stateError: expect.stringMatching(/fetch failed/),
    });
    remote.down = false;
    expect((await app.request(`/api/presets/${id}`, json('DELETE', {}))).status).toBe(200);
    expect(remote.sent.size).toBe(0);
    expect(keyring.size).toBe(0);
    expect((await presets()).some((p) => p.id === id)).toBe(false);
  });

  it('keeps the key in the database without a credential store, and only forgets a template whose key the gallery refuses', async () => {
    const { db } = await galleryApp({ keyring: false });
    const { id } = await mine();
    const pub = (await (await app.request(`/api/presets/${id}/publish`, json('POST', { author: 'Mei' }))).json()) as { galleryId: string };
    const there = remote.sent.get(pub.galleryId)!;
    expect(db.prepare('SELECT edit_key FROM published_templates').get()).toEqual({ edit_key: there.key });

    there.key = 'changed-on-the-gallery-side-xxxxxxxxxx';
    expect((await app.request(`/api/presets/${id}/publish`, json('POST', { author: 'Mei' }))).status).toBe(409);
    expect(await (await app.request(`/api/presets/${id}/publish`, json('DELETE', {}))).json()).toEqual({ ok: true, removed: false });
    expect(remote.sent.has(pub.galleryId)).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM published_templates').get()).toEqual({ n: 0 });
  });
});

describe('images, videos and audio in replies', () => {
  async function replyIn(): Promise<{ conv: Conversation; base: string }> {
    const conv = await createConversation({ permission: 'read-only' });
    const live = store.get(conv.id)!;
    const msg = {
      id: 'reply-1',
      author: { kind: 'agent' as const, agentId: live.agents[0]!.id },
      createdAt: Date.now(),
      parts: [],
      status: 'done' as const,
    };
    live.messages.push(msg);
    mkdirSync(join(project, 'out'), { recursive: true });
    writeFileSync(join(project, 'out', 'chart.png'), 'not really a png');
    writeFileSync(join(project, 'out', 'demo.mp4'), '0123456789');
    writeFileSync(join(project, 'out', 'voice.mp3'), 'ID3abcdefg');
    writeFileSync(join(project, 'notes.txt'), 'secret');
    return { conv, base: `/api/conversations/${conv.id}/messages/reply-1/media?path=` };
  }

  it('serves media files from the working directory so they cannot run in the app', async () => {
    const { base } = await replyIn();
    const res = await get(base + encodeURIComponent('out/chart.png'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
    expect(await res.text()).toBe('not really a png');
    const absolute = await get(base + encodeURIComponent(join(project, 'out', 'chart.png')));
    expect(absolute.status).toBe(200);
    // Unchanged since: no body again.
    expect((await get(base + 'out/chart.png', { 'if-none-match': res.headers.get('etag')! })).status).toBe(304);
  });

  it('serves video in byte ranges', async () => {
    const { base } = await replyIn();
    const res = await get(base + 'out/demo.mp4', { range: 'bytes=2-5' });
    expect(res.status).toBe(206);
    // Seeking is never turned into a whole download (If-Range applies to downloads only).
    expect((await get(base + 'out/demo.mp4', { range: 'bytes=2-5', 'if-range': 'W/"x"' })).status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 2-5/10');
    expect(await res.text()).toBe('2345');
    expect((await get(base + 'out/demo.mp4', { range: 'bytes=50-' })).status).toBe(416);
  });

  it('serves audio to play, in byte ranges, so that it cannot run in the app', async () => {
    const { base } = await replyIn();
    const res = await get(base + 'out/voice.mp3');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/mpeg');
    expect(res.headers.get('content-disposition')).toContain('inline');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
    const part = await get(base + 'out/voice.mp3', { range: 'bytes=3-5' });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe('abc');
  });

  it('refuses anything else', async () => {
    const { conv, base } = await replyIn();
    expect((await get(base + 'notes.txt')).status).toBe(404);
    expect((await get(base + encodeURIComponent('../' + 'x.png'))).status).toBe(404);
    expect((await get(base + 'missing.png')).status).toBe(404);
    expect((await get(base)).status).toBe(404);
    expect((await get(`/api/conversations/${conv.id}/messages/nope/media?path=out/chart.png`)).status).toBe(404);
    expect((await get(base + 'out/chart.png', { origin: 'https://evil.example' })).status).toBe(403);
  });
});

describe('files replies link to', () => {
  async function replyIn(): Promise<{ conv: Conversation; base: string }> {
    const conv = await createConversation({ permission: 'read-only' });
    const live = store.get(conv.id)!;
    live.messages.push({
      id: 'reply-1',
      author: { kind: 'agent', agentId: live.agents[0]!.id },
      createdAt: Date.now(),
      parts: [],
      status: 'done',
    });
    mkdirSync(join(project, 'out'), { recursive: true });
    mkdirSync(join(project, '.git'), { recursive: true });
    writeFileSync(join(project, 'out', 'Q3 報告.pdf'), '%PDF-1.7 0123456789');
    writeFileSync(join(project, 'out', 'slides.html'), '<script>alert(1)</script>');
    writeFileSync(join(project, '.git', 'config'), 'secret');
    return { conv, base: `/api/conversations/${conv.id}/messages/reply-1/download?path=` };
  }

  it('serves any file in the working directory as a download that cannot run in the app', async () => {
    const { base } = await replyIn();
    const res = await get(base + encodeURIComponent('out/Q3 報告.pdf'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="Q3 __.pdf"; filename*=UTF-8''${encodeURIComponent('Q3 報告.pdf')}`,
    );
    expect(res.headers.get('content-length')).toBe('19');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
    expect(await res.text()).toBe('%PDF-1.7 0123456789');
    // An HTML file is a download too, never a page in this origin.
    const html = await get(base + 'out/slides.html');
    expect(html.headers.get('content-type')).toBe('application/octet-stream');
    expect(html.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect((await get(base + encodeURIComponent(join(project, 'out', 'slides.html')))).status).toBe(200);
    // A download that was cut off can go on where it stopped, unless the file changed since.
    const pdf = base + encodeURIComponent('out/Q3 報告.pdf');
    const since = res.headers.get('last-modified')!;
    const rest = await get(pdf, { range: 'bytes=9-', 'if-range': since });
    expect(rest.status).toBe(206);
    expect(await rest.text()).toBe('0123456789');
    const changed = await get(pdf, { range: 'bytes=9-', 'if-range': 'Thu, 01 Jan 2015 00:00:00 GMT' });
    expect(changed.status).toBe(200);
    expect(await changed.text()).toBe('%PDF-1.7 0123456789');
    // A weak ETag may not be used for If-Range: the whole file again.
    expect((await get(pdf, { range: 'bytes=9-', 'if-range': res.headers.get('etag')! })).status).toBe(200);
    expect((await get(pdf, { range: 'bytes=50-' })).status).toBe(416);
    expect((await get(pdf, { 'if-none-match': res.headers.get('etag')! })).status).toBe(304);
  });

  it('answers HEAD with the headers only, so the chat can check a link first', async () => {
    const { base } = await replyIn();
    const head = await app.request(base + 'out/slides.html', { method: 'HEAD', headers: HOST });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe('25');
    expect(head.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(await head.text()).toBe('');
    expect((await app.request(base + 'out/missing.pdf', { method: 'HEAD', headers: HOST })).status).toBe(404);
  });

  // A stream reads ahead 64 KiB: a smaller file closes by itself, a larger one stayed open for good.
  it.skipIf(process.platform === 'win32')('opens no file for HEAD, so checking links leaves nothing open', async () => {
    const { base } = await replyIn();
    writeFileSync(join(project, 'out', 'big.pptx'), Buffer.alloc(1024 * 1024, 1));
    const open = () => readdirSync('/dev/fd').length;
    const before = open();
    for (let i = 0; i < 40; i++) {
      const res = await app.request(base + 'out/big.pptx', { method: 'HEAD', headers: HOST });
      expect(res.headers.get('content-length')).toBe(String(1024 * 1024));
    }
    await new Promise((r) => setTimeout(r, 100));
    expect(open() - before).toBeLessThan(10);
  });

  it("serves an isolated turn's file from the agent's own worktree, and attached files", async () => {
    const { conv, base } = await replyIn();
    const live = store.get(conv.id)!;
    const agentId = live.agents[0]!.id;
    const wt = join(root, `worktree-${n}`);
    mkdirSync(join(wt, 'out'), { recursive: true });
    writeFileSync(join(wt, 'out', 'slides.html'), 'from the worktree');
    live.worktrees[agentId] = [{ root: project, path: wt, branch: 'relay/x', base: 'b', needsReset: false }];
    const reply = live.messages.find((m) => m.id === 'reply-1')!;
    reply.changes = [{ root: project, base: 'b', head: 'h', files: [], isolated: true }];
    expect(await (await get(base + 'out/slides.html')).text()).toBe('from the worktree');
    // Not yet applied, so only the worktree has it; a shared turn looks in the working directory first.
    writeFileSync(join(wt, 'out', 'only-here.csv'), 'a,b');
    expect((await get(base + 'out/only-here.csv')).status).toBe(200);
    reply.changes = [{ ...reply.changes[0]!, isolated: false }];
    expect(await (await get(base + 'out/slides.html')).text()).toBe('<script>alert(1)</script>');

    const attached = join(attachmentsDir(conv.id), 'att-1', 'brief.docx');
    mkdirSync(join(attachmentsDir(conv.id), 'att-1'), { recursive: true });
    writeFileSync(attached, 'docx');
    expect(await (await get(base + encodeURIComponent(attached))).text()).toBe('docx');
  });

  it('works through a host name the server was told to allow, such as its Tailscale name', async () => {
    const { base } = await replyIn();
    // As started with RELAY_ALLOWED_HOSTS=my-computer.tail1234.ts.net, behind `tailscale serve`.
    const settings = new SettingsStore(openDatabase(':memory:'));
    app = createApp({
      auth: null,
      store,
      settings,
      hub: new Hub(),
      orchestrator,
      providers: new ProviderService(settings),
      extraHosts: ['my-computer.tail1234.ts.net'],
    });
    const viaTailnet = (host: string) => app.request(base + 'out/slides.html', { headers: { host } });
    expect((await viaTailnet('my-computer.tail1234.ts.net')).status).toBe(200);
    expect((await viaTailnet('my-computer.tail1234.ts.net:443')).status).toBe(200);
    expect((await viaTailnet('other.tail1234.ts.net')).status).toBe(403);
  });

  it('refuses files outside the working directory, in .git, folders and unknown messages', async () => {
    const { conv, base } = await replyIn();
    writeFileSync(join(root, `outside-${n}.pdf`), 'pdf');
    for (const bad of ['', 'out', 'missing.pdf', '.git/config', '.GIT/config', `../outside-${n}.pdf`, join(root, `outside-${n}.pdf`)]) {
      expect((await get(base + encodeURIComponent(bad))).status, bad).toBe(404);
    }
    expect((await get(`/api/conversations/${conv.id}/messages/nope/download?path=out/slides.html`)).status).toBe(404);
    expect((await get(base + 'out/slides.html', { origin: 'https://evil.example' })).status).toBe(403);
  });
});

describe('a team design waiting for confirmation', () => {
  async function waiting(): Promise<Conversation> {
    const conv = await createConversation({ permission: 'read-only' });
    const live = store.get(conv.id)!;
    live.messages.push(
      { id: 'req', author: { kind: 'user' }, createdAt: Date.now(), parts: [{ type: 'text', text: 'I need a team' }], status: 'done' },
      {
        id: 'plan',
        author: { kind: 'system' },
        createdAt: Date.now(),
        parts: [],
        status: 'done',
        plan: {
          status: 'ready',
          lead: { provider: 'claude' },
          source: 'template',
          name: 'x',
          agents: live.agents,
          awaitingConfirmation: true,
        },
      },
    );
    return conv;
  }

  it('holds messages until it is confirmed, then the team answers them', async () => {
    const conv = await waiting();
    const send = () => app.request(`/api/conversations/${conv.id}/messages`, json('POST', { text: 'first question' }));
    const sent = await send();
    expect(sent.status).toBe(202);
    expect(await sent.json()).toEqual({ ok: true, queued: true });
    expect(store.get(conv.id)!.queue).toHaveLength(1);
    expect(orchestrator.isRunning(conv.id)).toBe(false);

    const res = await app.request(`/api/conversations/${conv.id}/messages/plan/confirm-plan`, json('POST', {}));
    expect(res.status).toBe(200);
    expect(store.get(conv.id)!.messages[1]!.plan).toMatchObject({ confirmedAt: expect.any(Number) });
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(true));
    expect(store.get(conv.id)!.messages[2]).toMatchObject({ parts: [{ type: 'text', text: 'first question' }] });
    orchestrator.stop(conv.id);
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
    expect((await app.request(`/api/conversations/${conv.id}/messages/nope/confirm-plan`, json('POST', {}))).status).toBe(404);
  });

  it("starts the team the user confirms, or sets by hand, after their Stop: the user's own act, which ends the hold", async () => {
    for (const how of ['confirm', 'by hand'] as const) {
      const conv = await waiting();
      // Held by the user's Stop (a card's command they stopped while the design waited, say).
      const live = store.get(conv.id)!;
      live.heldByStop = true;
      store.saveHeldByStop(live);
      const res =
        how === 'confirm'
          ? await app.request(`/api/conversations/${conv.id}/messages/plan/confirm-plan`, json('POST', {}))
          : await app.request(
              `/api/conversations/${conv.id}`,
              json('PATCH', { agents: [{ name: 'Zed', provider: 'claude', role: 'Mine.' }] }),
            );
      expect(res.status, how).toBe(200);
      await vi.waitFor(() => expect(orchestrator.isRunning(conv.id), how).toBe(true));
      expect(store.get(conv.id)!.heldByStop, how).toBeUndefined();
      orchestrator.stop(conv.id);
      await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
    }
  });

  it('can be declined: the current team stays and answers', async () => {
    const conv = await waiting();
    const live = store.get(conv.id)!;
    live.messages[1]!.plan!.agents = [{ id: 'z', name: 'Zed', provider: 'claude', role: '' }];
    const res = await app.request(`/api/conversations/${conv.id}/messages/plan/decline-plan`, json('POST', {}));
    expect(res.status).toBe(200);
    expect(live.messages[1]!.plan).toMatchObject({ declinedAt: expect.any(Number) });
    expect(live.agents.map((a) => a.name)).toEqual(['Alice']);
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(true));
    orchestrator.stop(conv.id);
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
    expect((await app.request(`/api/conversations/${conv.id}/messages/nope/decline-plan`, json('POST', {}))).status).toBe(404);
  });

  it('is confirmed by a team set by hand, which then answers', async () => {
    const conv = await waiting();
    const res = await app.request(
      `/api/conversations/${conv.id}`,
      json('PATCH', { agents: [{ name: 'Zed', provider: 'claude', role: 'Mine.' }] }),
    );
    expect(res.status).toBe(200);
    expect(store.get(conv.id)!.messages[1]!.plan!.awaitingConfirmation).toBeUndefined();
    // The team set by hand is the one that answers, not the design.
    expect(store.get(conv.id)!.agents.map((a) => a.name)).toEqual(['Zed']);
    // Its card shows that team, confirmed, and says the user adjusted it.
    expect(store.get(conv.id)!.messages[1]!.plan).toMatchObject({
      agents: [{ name: 'Zed', role: 'Mine.' }],
      confirmedAt: expect.any(Number),
      adjustedAt: expect.any(Number),
    });
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(true));
    orchestrator.stop(conv.id);
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
  });

  it('has the team set by hand answer the question its design was for, before a message that waited meanwhile', async () => {
    const conv = await waiting();
    // Sent while the design waits for confirmation: it waits in the queue.
    const sent = await app.request(`/api/conversations/${conv.id}/messages`, json('POST', { text: 'ALSO THIS' }));
    expect(await sent.json()).toEqual({ ok: true, queued: true });
    const res = await app.request(
      `/api/conversations/${conv.id}`,
      json('PATCH', { agents: [{ name: 'Zed', provider: 'claude', role: 'Mine.' }] }),
    );
    expect(res.status).toBe(200);
    // The run that starts once the request lets go is the team's answer to the designed question, the waiting message
    // taken along: not a run for that message alone, which would leave the question unanswered.
    await vi.waitFor(() => expect(store.durable.activeRun(conv.id)?.checkpoint.resume?.question).toBe('req'));
    expect(store.get(conv.id)!.messages.some((m) => m.parts.some((p) => p.type === 'text' && p.text === 'ALSO THIS'))).toBe(true);
    expect(store.get(conv.id)!.queue ?? []).toEqual([]);
    orchestrator.stop(conv.id);
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
  });

  it('is confirmed as it is by its own team saved unchanged, which says nothing of an adjustment', async () => {
    const conv = await waiting();
    const live = store.get(conv.id)!;
    live.messages[1]!.plan!.settings = { mode: 'roundtable', rounds: 1, maxHops: 8 };
    const res = await app.request(`/api/conversations/${conv.id}`, json('PATCH', { agents: live.messages[1]!.plan!.agents }));
    expect(res.status).toBe(200);
    expect(live.messages[1]!.plan!.confirmedAt).toEqual(expect.any(Number));
    expect(live.messages[1]!.plan!.adjustedAt).toBeUndefined();
    orchestrator.stop(conv.id);
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
  });

  it('once used, shows the team as the user changes it later, also after a later design is declined', async () => {
    const conv = await waiting();
    const live = store.get(conv.id)!;
    const plan = live.messages[1]!.plan!;
    delete plan.awaitingConfirmation;
    plan.confirmedAt = 1;
    plan.settings = { mode: 'roundtable', rounds: 1, maxHops: 8 };
    const events: { type: string; message?: ChatMessage }[] = [];
    const off = hub.subscribe(conv.id, (e) => events.push(e as never));
    const patch = (body: Record<string, unknown>) => app.request(`/api/conversations/${conv.id}`, json('PATCH', body));
    try {
      // A member renamed in the team drawer.
      expect((await patch({ agents: [{ ...live.agents[0]!, name: 'Ada' }] })).status).toBe(200);
      expect(plan.agents!.map((a) => a.name)).toEqual(['Ada']);
      expect(plan.adjustedAt).toEqual(expect.any(Number));
      expect(store.get(conv.id)!.messages[1]!.plan!.agents!.map((a) => a.name)).toEqual(['Ada']);
      // The chat hears of it.
      expect(events.some((e) => e.type === 'message' && e.message?.id === 'plan' && e.message.plan?.agents?.[0]?.name === 'Ada')).toBe(
        true,
      );
      // How they take turns, changed alone.
      expect((await patch({ settings: { ...live.settings, mode: 'relay', maxHops: 4 } })).status).toBe(200);
      expect(plan.settings).toEqual({ mode: 'relay', rounds: 1, maxHops: 4 });
      // Saved again as it is: nothing to tell.
      events.length = 0;
      expect((await patch({ agents: live.agents })).status).toBe(200);
      expect(events.filter((e) => e.type === 'message')).toEqual([]);

      // A later design declined: the team is still the one this design shows, which follows it; the
      // declined card stays as the lead made it.
      live.messages.push({
        id: 'no',
        author: { kind: 'system' },
        createdAt: Date.now(),
        parts: [],
        status: 'done',
        plan: {
          status: 'ready',
          lead: { provider: 'claude' },
          source: 'custom',
          agents: [{ id: 'z', name: 'Zed', provider: 'claude', role: '' }],
          declinedAt: 2,
        },
      });
      expect((await patch({ agents: [{ ...live.agents[0]!, name: 'Bea' }] })).status).toBe(200);
      expect(plan.agents!.map((a) => a.name)).toEqual(['Bea']);
      expect(live.messages[2]!.plan!.agents!.map((a) => a.name)).toEqual(['Zed']);
      expect(live.messages[2]!.plan!.adjustedAt).toBeUndefined();

      // Saved as a template once adjusted, it is the team as adjusted.
      plan.source = 'custom';
      plan.name = 'Mine';
      const saved = await app.request(`/api/conversations/${conv.id}/messages/plan/save-plan`, json('POST', { name: 'Mine' }));
      expect(saved.status).toBe(200);
      expect(((await saved.json()) as TeamPreset).agents.map((a) => a.name)).toEqual(['Bea']);
    } finally {
      off();
    }
  });

  it('is left waiting, as the lead designed it, when only the settings change', async () => {
    const conv = await waiting();
    const live = store.get(conv.id)!;
    const res = await app.request(`/api/conversations/${conv.id}`, json('PATCH', { settings: { ...live.settings, mode: 'relay' } }));
    expect(res.status).toBe(200);
    expect(live.messages[1]!.plan).toMatchObject({ awaitingConfirmation: true });
    expect(live.messages[1]!.plan!.adjustedAt).toBeUndefined();
    expect(orchestrator.isRunning(conv.id)).toBe(false);
  });

  it("is changed by the lead agent at the user's request, then saved: the changed team answers", async () => {
    const conv = await waiting();
    const live = store.get(conv.id)!;
    const before = runners.claude;
    const briefings: string[] = [];
    runners.claude = {
      provider: 'claude',
      async run(o) {
        if (o.systemPrompt === REVISER_BRIEFING) {
          const team = {
            agents: [
              { name: 'Alice', provider: 'claude' },
              { name: 'Tester', provider: 'claude', role: 'Test it.' },
            ],
            reason: 'Added a tester.',
          };
          o.onEvent({ type: 'text', text: JSON.stringify(team) });
          return {};
        }
        briefings.push(o.systemPrompt);
        if (!o.signal?.aborted) await new Promise((r) => o.signal?.addEventListener('abort', r, { once: true }));
        throw new AgentRunError('stopped', true);
      },
    };
    try {
      const plan = live.messages[1]!.plan!;
      const res = await app.request(
        `/api/conversations/${conv.id}/revise-team`,
        json('POST', { request: 'add a tester', agents: plan.agents, settings: { mode: 'roundtable', rounds: 1, maxHops: 8 } }),
      );
      const revised = (await res.json()) as TeamRevision;
      // Nothing changes until it is saved: the design still waits.
      expect(live.messages[1]!.plan!.awaitingConfirmation).toBe(true);
      expect(live.agents.map((a) => a.name)).toEqual(['Alice']);

      const saved = await app.request(`/api/conversations/${conv.id}`, json('PATCH', { agents: revised.agents }));
      expect(saved.status).toBe(200);
      expect(live.messages[1]!.plan!.awaitingConfirmation).toBeUndefined();
      expect(live.agents.map((a) => [a.id, a.name])).toEqual([
        [conv.agents[0]!.id, 'Alice'],
        [revised.agents[1]!.id, 'Tester'],
      ]);
      // The changed team answers the question its design was for.
      await vi.waitFor(() => expect(briefings).toHaveLength(1));
      expect(briefings[0]).toContain('You are @Alice');
      expect(briefings[0]).toContain('@Tester');
    } finally {
      orchestrator.stop(conv.id);
      await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
      runners.claude = before;
    }
  });

  it('keeps auto team on when the team or settings are changed by hand, and saves whether to ask', async () => {
    const res = await app.request(
      '/api/conversations',
      json('POST', { settings: { autoTeam: true, mode: 'roundtable', permission: 'read-only', cwd: project } }),
    );
    const conv = (await res.json()) as Conversation;
    expect(conv.settings).toMatchObject({ autoTeam: true });
    expect(conv.settings.autoConfirm).toBeUndefined();
    const patch = (body: Record<string, unknown>) => app.request(`/api/conversations/${conv.id}`, json('PATCH', body));

    // The settings, without autoTeam (the drawer may leave it out): it stays on; autoConfirm follows.
    const patched = (await (
      await patch({ settings: { ...conv.settings, autoTeam: undefined, autoConfirm: true } })
    ).json()) as Conversation;
    expect(patched.settings).toMatchObject({ autoTeam: true, autoConfirm: true });
    // A team set by hand does not switch it off either.
    const team = (await (await patch({ agents: [{ name: 'Zed', provider: 'claude', role: '' }] })).json()) as Conversation;
    expect(team.settings).toMatchObject({ autoTeam: true, autoConfirm: true });
    // Nor can an edit switch it on in a conversation without it.
    const fixed = await createConversation({ permission: 'read-only' });
    const on = await app.request(`/api/conversations/${fixed.id}`, json('PATCH', { settings: { ...fixed.settings, autoTeam: true } }));
    expect(((await on.json()) as Conversation).settings.autoTeam).toBeUndefined();
  });
});

describe('POST /api/conversations/:id/revise-team', () => {
  const revise = (id: string, body: unknown, init: RequestInit = {}) =>
    app.request(`/api/conversations/${id}/revise-team`, { ...json('POST', body, { 'x-relay-lang': 'en' }), ...init });

  it("returns the lead agent's change to the team sent, and saves nothing", async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const before = runners.claude;
    let prompt = '';
    runners.claude = {
      provider: 'claude',
      async run(o) {
        prompt = o.prompt;
        const team = {
          mode: 'parallel',
          rounds: 2,
          agents: [
            { name: 'Alice', provider: 'claude', role: 'Lead.' },
            { name: 'Bob', provider: 'claude', role: 'Check.' },
          ],
          reason: 'Added Bob.',
        };
        o.onEvent({ type: 'text', text: JSON.stringify(team) });
        return {};
      },
    };
    try {
      const res = await revise(conv.id, { request: 'add Bob', agents: conv.agents, settings: conv.settings });
      expect(res.status).toBe(200);
      const r = (await res.json()) as TeamRevision;
      expect(r).toMatchObject({ reason: 'Added Bob.', settings: { mode: 'parallel', rounds: 2, maxHops: conv.settings.maxHops } });
      expect(r.agents.map((a) => a.name)).toEqual(['Alice', 'Bob']);
      expect(r.agents[0]!.id).toBe(conv.agents[0]!.id);
      expect(prompt).toContain('<request>\nadd Bob\n</request>');
    } finally {
      runners.claude = before;
    }
    const saved = (await (await get(`/api/conversations/${conv.id}`)).json()) as Conversation;
    expect(saved.agents).toEqual(conv.agents);
    expect(saved.settings).toEqual(conv.settings);

    const empty = await revise(conv.id, { request: ' ', agents: conv.agents, settings: conv.settings });
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as { error: string }).error).toBe('Say how the team should change first');
  });

  it("refuses to change the CLIs' own folder while the lead agent changes a team", async () => {
    // The fake CLI waits until it is stopped.
    const conv = await createConversation({ permission: 'read-only' });
    const closed = new AbortController();
    const res = revise(conv.id, { request: 'more', agents: conv.agents, settings: conv.settings }, { signal: closed.signal });
    await vi.waitFor(() => expect(orchestrator.anyRunning()).toBe(true));
    const busy = await app.request('/api/settings', json('PUT', { agentHome: join(project, 'agents') }, { 'x-relay-lang': 'en' }));
    expect(busy.status).toBe(409);
    expect(((await busy.json()) as { error: string }).error).toContain('changing a team');
    closed.abort();
    expect((await res).status).toBe(409);
  });

  it('stops the lead agent when the request is closed', async () => {
    // The fake CLI waits until it is stopped.
    const conv = await createConversation({ permission: 'read-only' });
    const closed = new AbortController();
    const res = revise(conv.id, { request: 'more', agents: conv.agents, settings: conv.settings }, { signal: closed.signal });
    await vi.waitFor(() => expect(orchestrator.anyRunning()).toBe(true));
    closed.abort();
    expect((await res).status).toBe(409);
    expect(orchestrator.anyRunning()).toBe(false);
  });
});

describe('messages sent while the team replies', () => {
  it('wait in the queue, can be withdrawn, and interrupt sends one now', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const send = (b: Record<string, unknown>) => app.request(`/api/conversations/${conv.id}/messages`, json('POST', b));
    const withdraw = (messageId: string) =>
      app.request(`/api/conversations/${conv.id}/queue/${messageId}`, {
        method: 'DELETE',
        headers: { ...HOST, 'content-type': 'application/json' },
      });
    expect(await (await send({ text: 'go' })).json()).toEqual({ ok: true, queued: false });
    await vi.waitFor(() => expect(orchestrator.activeAgentIds(conv.id)).toHaveLength(1));

    const queued = await send({ text: 'and this' });
    expect(queued.status).toBe(202);
    expect(await queued.json()).toEqual({ ok: true, queued: true });
    const waiting = store.get(conv.id)!.queue![0]!;
    const taken = await withdraw(waiting.id);
    expect(taken.status).toBe(200);
    expect(await taken.json()).toMatchObject({ id: waiting.id, parts: [{ type: 'text', text: 'and this' }], queued: true });
    expect(store.get(conv.id)!.queue).toEqual([]);
    expect((await withdraw(waiting.id)).status).toBe(404);

    // Stop the team and send this now.
    expect(await (await send({ text: 'do this instead', interrupt: true })).json()).toEqual({ ok: true, queued: false });
    const live = store.get(conv.id)!;
    expect(live.messages.map((m) => m.author.kind)).toEqual(['user', 'agent', 'system', 'user', 'agent']);
    expect(live.messages[1]!.status).toBe('aborted');
    expect(live.messages[3]!.parts).toEqual([{ type: 'text', text: 'do this instead' }]);
    orchestrator.stop(conv.id);
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
  });
});

describe('POST /api/conversations/:id/messages/:messageId/branch', () => {
  it("answers with a new conversation holding the messages up to the reply, and refuses the user's messages", async () => {
    const conv = await createConversation({ permission: 'read-only' });
    await app.request(`/api/conversations/${conv.id}/messages`, json('POST', { text: 'go' }));
    await vi.waitFor(() => expect(orchestrator.activeAgentIds(conv.id)).toHaveLength(1));
    const [question, reply] = store.get(conv.id)!.messages;
    const branch = (messageId: string, headers: Record<string, string> = {}) =>
      app.request(`/api/conversations/${conv.id}/messages/${messageId}/branch`, json('POST', {}, headers));
    // Not from a reply still being written.
    expect((await branch(reply!.id)).status).toBe(409);
    orchestrator.stop(conv.id);
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));

    const pointUrl = `/api/conversations/${conv.id}/branch-point`;
    const point = await (await get(pointUrl)).json();
    expect(point).toMatchObject({ id: reply!.id, createdAt: reply!.createdAt });
    expect((await get(`${pointUrl}?messageId=${question!.id}`)).status).toBe(400);
    expect((await get(`${pointUrl}?messageId=gone`)).status).toBe(404);
    expect((await app.request(`/api/conversations/${conv.id}/messages/${reply!.id}/branch?kind=bad`, json('POST', {}))).status).toBe(400);

    const res = await branch(reply!.id, { 'X-Relay-Lang': 'en' });
    expect(res.status).toBe(200);
    const made = (await res.json()) as Conversation;
    expect(made.title).toBe('Branch · go');
    expect(made.messages.map((m) => m.author.kind)).toEqual(['user', 'agent']);
    expect(made.branch).toEqual({ fromId: conv.id, fromTitle: 'go', afterId: made.messages[1]!.id });
    expect(store.get(made.id)!.agentState).toEqual({});
    const list = (await (await get('/api/conversations')).json()) as { id: string }[];
    expect(list.map((c) => c.id)).toContain(made.id);

    expect((await branch(question!.id)).status).toBe(400);
    expect((await branch('nope')).status).toBe(404);
    orchestrator.stopAll();
    expect((await branch(reply!.id)).status).toBe(503);
  });
});

describe('sidebar groups', () => {
  const create = (name: unknown, lang = 'en') => app.request('/api/groups', json('POST', { name }, { 'x-relay-lang': lang }));

  it('creates, renames and deletes groups, with names that tell them apart', async () => {
    const res = await create('  Front   end ');
    expect(res.status).toBe(200);
    const front = (await res.json()) as { id: string; name: string };
    expect(front.name).toBe('Front end');
    expect((await create('Docs')).status).toBe(200);

    // Names must be new, not empty, not too long, and not the default group's, in either language.
    // The default group's name, now (Chats, 對話) or before (Other, 其他), in any case, is taken too.
    for (const name of ['front END', '', '   ', 'x'.repeat(41), 'Chats', '對話', 'chats', 'Other', '其他', 'other']) {
      const bad = await create(name);
      expect(bad.status, name).toBe(400);
    }
    expect(((await (await create('docs', 'zh-TW')).json()) as { error: string }).error).toBe('已經有叫「docs」的群組了');

    const renamed = await app.request(`/api/groups/${front.id}`, json('PATCH', { name: 'Web' }));
    expect(await renamed.json()).toEqual({ id: front.id, name: 'Web' });
    expect((await app.request(`/api/groups/${front.id}`, json('PATCH', { name: 'web' }))).status).toBe(200); // its own name
    expect((await app.request(`/api/groups/${front.id}`, json('PATCH', { name: 'Docs' }))).status).toBe(400);
    expect((await app.request('/api/groups/nope', json('PATCH', { name: 'x' }))).status).toBe(404);

    expect(((await (await get('/api/groups')).json()) as { name: string }[]).map((g) => g.name)).toEqual(['web', 'Docs']);
    expect((await app.request(`/api/groups/${front.id}`, json('DELETE', {}))).status).toBe(200);
    expect(((await (await get('/api/groups')).json()) as { name: string }[]).map((g) => g.name)).toEqual(['Docs']);
    expect((await app.request(`/api/groups/${front.id}`, json('DELETE', {}))).status).toBe(404);
  });

  it('moves a conversation between groups; deleting its group puts it in Other', async () => {
    const conv = await createConversation();
    const group = (await (await create('Docs')).json()) as { id: string };
    const move = (groupId: unknown) => app.request(`/api/conversations/${conv.id}/group`, json('PUT', { groupId }));
    const listed = async () =>
      ((await (await get('/api/conversations')).json()) as { id: string; groupId?: string }[]).find((c) => c.id === conv.id)!.groupId;

    expect((await move(group.id)).status).toBe(200);
    expect(await listed()).toBe(group.id);
    expect((await move('missing')).status).toBe(404);
    expect(await listed()).toBe(group.id);
    expect((await app.request('/api/conversations/nope/group', json('PUT', { groupId: group.id }))).status).toBe(404);

    expect((await move(null)).status).toBe(200);
    expect(await listed()).toBeUndefined();
    await move(group.id);
    await app.request(`/api/groups/${group.id}`, json('DELETE', {}));
    expect(await listed()).toBeUndefined();
  });

  it('pins a conversation to the top of the sidebar and unpins it', async () => {
    const conv = await createConversation();
    const pin = (b: unknown, id = conv.id) => app.request(`/api/conversations/${id}/pin`, json('PUT', b));
    const listed = async () => ((await (await get('/api/conversations')).json()) as ConversationSummary[]).find((c) => c.id === conv.id)!;
    const before = await listed();
    expect(before.pinnedAt).toBeUndefined();

    expect((await pin({ pinned: true })).status).toBe(200);
    const at = (await listed()).pinnedAt;
    expect(at).toBeGreaterThan(0);
    // Pinning it again keeps its place; neither is activity.
    expect((await pin({ pinned: true })).status).toBe(200);
    expect((await listed()).pinnedAt).toBe(at);
    expect((await listed()).updatedAt).toBe(before.updatedAt);

    expect((await pin({ pinned: 'yes' })).status).toBe(400);
    expect((await pin({})).status).toBe(400);
    expect((await pin({ pinned: true }, 'nope')).status).toBe(404);
    expect((await listed()).pinnedAt).toBe(at);

    expect((await pin({ pinned: false })).status).toBe(200);
    expect((await listed()).pinnedAt).toBeUndefined();
  });

  it('moves a branched conversation with its family, and lists where each was branched from', async () => {
    const original = await createConversation();
    const branch = await createConversation();
    const live = store.get(branch.id)!;
    live.branch = { fromId: original.id, fromTitle: 'Before', afterId: 'm1' };
    store.saveMeta(live);
    const group = (await (await create('Docs')).json()) as { id: string };

    expect((await app.request(`/api/conversations/${branch.id}/group`, json('PUT', { groupId: group.id }))).status).toBe(200);
    const list = (await (await get('/api/conversations')).json()) as ConversationSummary[];
    const byId = Object.fromEntries(list.map((c) => [c.id, c]));
    expect(byId[original.id]!.groupId).toBe(group.id);
    expect(byId[branch.id]).toMatchObject({ groupId: group.id, branchFrom: { id: original.id, title: 'Before' } });
    expect(typeof byId[branch.id]!.createdAt).toBe('number');
  });
});

describe('GET /api/about', () => {
  it('says which Harness Relay this is and on what, for a problem report', async () => {
    const s = new SettingsStore(openDatabase(':memory:'));
    const own = createApp({
      auth: null,
      store,
      settings: s,
      hub: new Hub(),
      orchestrator,
      providers: new ProviderService(s),
      desktopApp: true,
      version: async () => '2026-11-10',
    });
    const res = await own.request('/api/about', { headers: HOST });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ version: '2026-11-10', desktop: true, os: expect.any(String), node: process.version });
  });
});

describe('/api/update', () => {
  it("gives this version and what the desktop app says of its updates, and passes the chat's asks on to it", async () => {
    const s = new SettingsStore(openDatabase(':memory:'));
    const sent: unknown[] = [];
    let say: (u: { updates: boolean; available?: { version: string; changes: string }; checkedAt?: number }) => void = () => {};
    const updates = new Updates({ send: (m) => sent.push(m), onUpdate: (fn) => (say = fn) }, async () => '2026-11-11');
    const own = createApp({ auth: null, store, settings: s, hub: new Hub(), orchestrator, providers: new ProviderService(s), updates });
    const get = async () => (await own.request('/api/update', { headers: HOST })).json();

    expect(await get()).toEqual({ updates: false, current: '2026-11-11' });
    // Nothing to update to yet: said so.
    const none = await own.request('/api/update/install', json('POST', {}));
    expect(none.status).toBe(409);
    const noneText = ((await none.json()) as { error: string }).error;
    expect(noneText).toMatch(/no newer version|沒有可以更新的新版本/);

    say({ updates: true });
    const checked = own.request('/api/update/check', json('POST', {}));
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([{ type: 'update-check', id: 1 }]);
    const available = { version: '2026-11-12', changes: 'https://github.com/x/y/compare/2026-11-11...2026-11-12' };
    say({ updates: true, available, checkedAt: 7, answered: [1] } as Parameters<typeof say>[0]);
    expect(await (await checked).json()).toEqual({ updates: true, available, checkedAt: 7, current: '2026-11-11' });

    const res = await own.request('/api/update/install', json('POST', {}));
    expect(res.status).toBe(200);
    expect(sent).toEqual([{ type: 'update-check', id: 1 }, { type: 'update-install' }]);

    // Under way: said so, not that there is nothing to update to.
    say({ updates: true, available, progress: { kind: 'installing' } } as Parameters<typeof say>[0]);
    const busy = await own.request('/api/update/install', json('POST', {}));
    expect(busy.status).toBe(409);
    const busyText = ((await busy.json()) as { error: string }).error;
    expect(busyText).toMatch(/under way|進行中/);
    expect(busyText).not.toBe(noneText);
  });
});

describe('/api/desktop/lang', () => {
  it("tells the desktop app the language its window's chat shows, and nothing that is not one", async () => {
    const s = new SettingsStore(openDatabase(':memory:'));
    const told: string[] = [];
    const own = createApp({
      auth: null,
      store,
      settings: s,
      hub: new Hub(),
      orchestrator,
      providers: new ProviderService(s),
      desktopLang: (lang) => told.push(lang),
    });
    expect((await own.request('/api/desktop/lang', json('PUT', { lang: 'zh-TW' }))).status).toBe(200);
    expect((await own.request('/api/desktop/lang', json('PUT', { lang: 'en' }))).status).toBe(200);
    for (const bad of [{ lang: 'fr' }, { lang: 'EN' }, { lang: 1 }, {}]) {
      const res = await own.request('/api/desktop/lang', json('PUT', bad, { 'x-relay-lang': 'en' }));
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('Invalid value for "lang"');
    }
    expect(told).toEqual(['zh-TW', 'en']);
  });

  it("is taken only from this computer, where the app's window is: never from a phone through the tailnet", async () => {
    const s = new SettingsStore(openDatabase(':memory:'));
    const told: string[] = [];
    const own = createApp({
      auth: null,
      store,
      settings: s,
      hub: new Hub(),
      orchestrator,
      providers: new ProviderService(s),
      extraHosts: ['my-computer.tail1234.ts.net'],
      desktopLang: (lang) => told.push(lang),
    });
    const phone = await own.request(
      '/api/desktop/lang',
      json('PUT', { lang: 'zh-TW' }, { host: 'my-computer.tail1234.ts.net', 'x-relay-lang': 'en' }),
    );
    expect(phone.status).toBe(403);
    expect(((await phone.json()) as { error: string }).error).toMatch(/desktop app's own window/);
    expect((await own.request('/api/desktop/lang', json('PUT', { lang: 'zh-TW' }, { host: 'localhost:8787' }))).status).toBe(200);
    expect(told).toEqual(['zh-TW']);
  });

  it('answers without a desktop app too (npm start): there is no one to tell', async () => {
    const s = new SettingsStore(openDatabase(':memory:'));
    const own = createApp({ auth: null, store, settings: s, hub: new Hub(), orchestrator, providers: new ProviderService(s) });
    const res = await own.request('/api/desktop/lang', json('PUT', { lang: 'en' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
});

describe('/api/report/screenshots', () => {
  const ID = 'f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff';
  // A PNG whole enough to be read through: signature, then IEND (length, type, CRC).
  const PNG = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
  ]).toString('base64');
  type Upload = { name: string; data: Buffer };
  function shotsApp(gists: { upload?: (files: Upload[]) => Promise<{ id: string; url: string }>; remove?: (id: string) => Promise<void> }) {
    const s = new SettingsStore(openDatabase(':memory:'));
    const never = async () => {
      throw new Error('should not be called');
    };
    return createApp({
      auth: null,
      store,
      settings: s,
      hub: new Hub(),
      orchestrator,
      providers: new ProviderService(s),
      screenshotGists: { upload: gists.upload ?? never, remove: gists.remove ?? never },
    });
  }

  it('uploads the screenshots as named by their place, and deletes only an upload made here', async () => {
    const uploads: Upload[][] = [];
    const removed: string[] = [];
    const own = shotsApp({
      upload: async (files) => {
        uploads.push(files);
        return { id: ID, url: `https://gist.github.com/someone/${ID}` };
      },
      remove: async (id) => {
        removed.push(id);
      },
    });
    // None made here yet.
    expect((await own.request(`/api/report/screenshots/${ID}`, json('DELETE', {}))).status).toBe(404);

    const res = await own.request('/api/report/screenshots', json('POST', { files: [{ data: PNG }, { data: PNG }] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: ID, url: `https://gist.github.com/someone/${ID}` });
    expect(uploads.map((files) => files.map((f) => f.name))).toEqual([['screenshot-1.png', 'screenshot-2.png']]);

    const del = await own.request(`/api/report/screenshots/${ID}`, json('DELETE', {}));
    expect(del.status).toBe(200);
    expect(removed).toEqual([ID]);
    // Once only.
    expect((await own.request(`/api/report/screenshots/${ID}`, json('DELETE', {}))).status).toBe(404);
  });

  it('refuses what is not a screenshot before anything goes up', async () => {
    const own = shotsApp({});
    const res = await own.request('/api/report/screenshots', json('POST', { files: [{ data: Buffer.from('<svg/>').toString('base64') }] }));
    expect(res.status).toBe(400);
    expect((await own.request('/api/report/screenshots', json('POST', {}))).status).toBe(400);
  });

  it("passes on gh's trouble with its code, for the dialog to say what to do", async () => {
    const own = shotsApp({
      upload: async () => {
        throw new ShareError('gh is missing', 'gh-missing');
      },
    });
    const res = await own.request('/api/report/screenshots', json('POST', { files: [{ data: PNG }] }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'gh is missing', code: 'gh-missing' });
  });
});

describe('GET /api/search', () => {
  it('finds conversations by title and by what was written in them', async () => {
    const conv = await createConversation();
    const stored = store.get(conv.id)!;
    stored.title = 'Release checklist';
    store.saveMeta(stored);
    const msg = {
      id: 'm1',
      author: { kind: 'user' as const },
      createdAt: 1,
      parts: [{ type: 'text' as const, text: '部署到 staging 之前要跑測試' }],
      status: 'done' as const,
    };
    stored.messages.push(msg);
    store.saveMessage(conv.id, msg, true);

    const search = async (q: string) =>
      (await (await get(`/api/search?q=${encodeURIComponent(q)}`)).json()) as { id: string; snippet?: string }[];
    expect((await search('release')).map((r) => r.id)).toEqual([conv.id]);
    const [hit] = await search('staging 測試');
    expect(hit?.id).toBe(conv.id);
    expect(hit?.snippet).toBe('部署到 staging 之前要跑測試');
    expect(await search('production')).toEqual([]);
    expect(await search('')).toEqual([]);
  });
});

describe('GET /api/cwds', () => {
  it('offers the default working directory, then those in use, the most recently used first, only folders that exist', async () => {
    expect((await app.request('/api/settings', json('PUT', { defaultCwd: project }))).status).toBe(200);
    const [a, b, gone] = ['a', 'b with spaces', 'gone'].map((name) => join(project, name));
    for (const [cwd, at] of [
      [a, 3],
      [b, 2],
      [gone, 4],
      [project, 1],
      [a, 1],
    ] as const) {
      mkdirSync(cwd, { recursive: true });
      const conv = store.get((await createConversation({ cwd })).id)!;
      conv.updatedAt = at;
      store.saveMeta(conv);
    }
    rmSync(gone, { recursive: true, force: true });

    const res = await get('/api/cwds');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ home: homedir(), dirs: [{ path: project, default: true }, { path: a }, { path: b }] });
  });

  it('expands a ~ in the default, as a new conversation reads it', async () => {
    const before = process.env.RELAY_DEFAULT_CWD;
    process.env.RELAY_DEFAULT_CWD = '~';
    try {
      const db = openDatabase(':memory:');
      const s = new SettingsStore(db);
      const st = new Store(db);
      const hub = new Hub();
      const own = createApp({
        auth: null,
        store: st,
        settings: s,
        hub,
        orchestrator: new Orchestrator(st, hub, s),
        providers: new ProviderService(s),
      });
      const res = await own.request('/api/cwds', { headers: HOST });
      expect(((await res.json()) as WorkingDirectories).dirs).toEqual([{ path: homedir(), default: true }]);
    } finally {
      if (before === undefined) delete process.env.RELAY_DEFAULT_CWD;
      else process.env.RELAY_DEFAULT_CWD = before;
    }
  });

  it('lists a folder once, also spelled in another case where the filesystem ignores case', async () => {
    expect((await app.request('/api/settings', json('PUT', { defaultCwd: project }))).status).toBe(200);
    const conv = await createConversation();
    // Saved as it is: on a case-insensitive filesystem (macOS, Windows) it is the same folder.
    const other = join(root, basename(project).toUpperCase());
    store.create({ ...conv, id: 'upper', updatedAt: conv.updatedAt + 1, settings: { ...conv.settings, cwd: other } });
    expect(((await (await get('/api/cwds')).json()) as WorkingDirectories).dirs).toEqual([{ path: project, default: true }]);
  });

  it('leaves the default out once its folder is gone', async () => {
    const other = join(project, 'other');
    mkdirSync(other);
    await createConversation({ cwd: other });
    const def = join(project, 'default');
    mkdirSync(def);
    expect((await app.request('/api/settings', json('PUT', { defaultCwd: def }))).status).toBe(200);
    const dirs = async () => ((await (await get('/api/cwds')).json()) as WorkingDirectories).dirs;
    expect(await dirs()).toEqual([{ path: def, default: true }, { path: other }]);

    rmSync(def, { recursive: true, force: true });
    expect(await dirs()).toEqual([{ path: other }]);
  });
});

describe('the folder dialog', () => {
  /** An app whose folder dialog answers `answer` and records where it was opened. */
  function withPicker(
    answer: (o: { title: string; start: string; signal?: AbortSignal }) => Promise<string[]>,
    opts: { available?: boolean; extraHosts?: string[] } = {},
  ) {
    const opened: { title: string; start: string; signal?: AbortSignal }[] = [];
    const settings = new SettingsStore(openDatabase(':memory:'));
    const own = createApp({
      auth: null,
      store,
      settings,
      hub: new Hub(),
      orchestrator,
      providers: new ProviderService(settings),
      extraHosts: opts.extraHosts,
      folderPicker: {
        available: () => opts.available ?? true,
        pick: (o) => {
          opened.push(o);
          return answer(o);
        },
      },
    });
    return { own, opened, settings };
  }
  const pick = (own: ReturnType<typeof createApp>, start: unknown, headers: Record<string, string> = {}) =>
    own.request('/api/cwds/pick', json('POST', start === undefined ? {} : { start }, headers));

  it('is offered to a browser on this computer that has one, not through the tailnet nor without one', async () => {
    const { own } = withPicker(async () => [], { extraHosts: ['my-computer.tail1234.ts.net'] });
    const cwds = async (a: typeof own, host: string) =>
      ((await (await a.request('/api/cwds', { headers: { host } })).json()) as WorkingDirectories).pick;
    expect(await cwds(own, '127.0.0.1:8787')).toBe(true);
    expect(await cwds(own, 'localhost:5173')).toBe(true);
    expect(await cwds(own, 'my-computer.tail1234.ts.net')).toBeUndefined();
    expect(await cwds(withPicker(async () => [], { available: false }).own, '127.0.0.1:8787')).toBeUndefined();
  });

  it('opens at the folder in the box, or the nearest one above it that exists, and answers the folders chosen', async () => {
    const chosen = [join(project, 'chosen'), join(project, 'and this')];
    const { own, opened } = withPicker(async () => chosen);
    const res = await pick(own, join(project, 'not', 'yet'), { 'x-relay-lang': 'en' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ paths: chosen });
    expect(opened).toEqual([{ title: 'Choose a folder', start: project, signal: expect.any(AbortSignal) }]);

    await pick(own, project, { 'x-relay-lang': 'zh-TW' });
    expect(opened[1]).toMatchObject({ title: '選擇資料夾', start: project });
  });

  it('opens at the default working directory when the box is empty, and reads ~ as the server does', async () => {
    const { own, opened, settings } = withPicker(async () => []);
    settings.setDefaultCwd(project);
    for (const start of ['', '  ', undefined, 42]) {
      const res = await pick(own, start);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ paths: [] });
    }
    expect(opened.map((o) => o.start)).toEqual([project, project, project, project]);
    await pick(own, '~');
    expect(opened.at(-1)!.start).toBe(expandPath('~'));
  });

  it('opens one dialog at a time, and closes it when the request is gone', async () => {
    let close!: (paths: string[]) => void;
    const { own, opened } = withPicker(
      (o) =>
        new Promise((done) => {
          close = done;
          o.signal?.addEventListener('abort', () => done([]), { once: true });
        }),
    );
    const first = pick(own, project);
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    const second = await pick(own, project, { 'x-relay-lang': 'en' });
    expect(second.status).toBe(409);
    expect((await second.json()).error).toMatch(/open already/);
    close([project]);
    expect(await (await first).json()).toEqual({ paths: [project] });
    // Free again.
    const stop = new AbortController();
    const third = own.request('/api/cwds/pick', { ...json('POST', { start: project }), signal: stop.signal });
    await vi.waitFor(() => expect(opened).toHaveLength(2));
    stop.abort();
    await Promise.resolve(third).catch(() => {});
    expect(opened[1]!.signal?.aborted).toBe(true);
  });

  it('is refused through the tailnet and without a dialog, and says why it failed', async () => {
    const tailnet = withPicker(async () => [project], { extraHosts: ['my-computer.tail1234.ts.net'] });
    const far = await pick(tailnet.own, project, { host: 'my-computer.tail1234.ts.net', 'x-relay-lang': 'en' });
    expect(far.status).toBe(403);
    expect((await far.json()).error).toMatch(/only on the computer that runs Harness Relay/);
    expect(tailnet.opened).toEqual([]);

    const none = await pick(withPicker(async () => [project], { available: false }).own, project, { 'x-relay-lang': 'en' });
    expect(none.status).toBe(503);
    expect((await none.json()).error).toMatch(/zenity or kdialog/);

    const broken = await pick(
      withPicker(async () => {
        throw new Error('No user interaction allowed. (-1713)');
      }).own,
      project,
      { 'x-relay-lang': 'en' },
    );
    expect(broken.status).toBe(502);
    expect((await broken.json()).error).toBe('Could not open the folder dialog (No user interaction allowed. (-1713))');
  });
});

describe('mail accounts and calendars', () => {
  it('saves an account with its password masked, tries it, finds calendars, and removes it', async () => {
    const { fakeImap, fakeSmtp, fakeCalDav } = await import('./fake-mail-servers');
    const imap = await fakeImap([]);
    const smtp = await fakeSmtp();
    const cal = await fakeCalDav([]);
    try {
      const put = (path: string, b: unknown) => app.request(path, json('PUT', b, { 'x-relay-lang': 'en' }));
      const account = {
        name: 'Work',
        address: 'me@example.com',
        username: 'me@example.com',
        password: 'app-pass',
        imap: { host: '127.0.0.1', port: imap.port, security: 'none' },
        smtp: { host: '127.0.0.1', port: smtp.port, security: 'none' },
      };
      expect((await put('/api/connectors/mail/Bad Id', account)).status).toBe(400);
      expect(
        (await put('/api/connectors/mail/work', { ...account, imap: { host: 'imap.example.com', port: 143, security: 'none' } })).status,
      ).toBe(400);
      const saved = (await (await put('/api/connectors/mail/work', account)).json()) as { mail: { password: string }[] };
      expect(saved.mail[0]!.password).toBe('••••');
      expect(JSON.stringify(await (await get('/api/connectors')).json())).not.toContain('app-pass');

      const test = (kind: string, id: string) =>
        app.request(`/api/connectors/${kind}/${id}/test`, json('POST', {}, { 'x-relay-lang': 'en' }));
      expect(await (await test('mail', 'work')).json()).toEqual({ ok: true, message: 'Connected: the user name and password work.' });
      await put('/api/connectors/mail/work', { ...account, password: 'wrong' });
      expect(await (await test('mail', 'work')).json()).toMatchObject({
        ok: false,
        error: expect.stringMatching(/^Not connected: .*did not accept/),
      });
      // In the user's language, the server's own words after it.
      const zh = await app.request('/api/connectors/mail/work/test', json('POST', {}, { 'x-relay-lang': 'zh-TW' }));
      expect(await zh.json()).toMatchObject({ ok: false, error: expect.stringMatching(/^連不上：郵件伺服器不接受這組使用者名稱與密碼：/) });
      expect((await test('mail', 'missing')).status).toBe(404);

      const root = cal.url.replace('/cal/me/', '/');
      const found = await app.request(
        '/api/connectors/calendar/discover',
        json('POST', { url: root, username: 'me@example.com', password: 'app-pass' }),
      );
      expect(await found.json()).toEqual({ ok: true, calendars: [{ name: 'Personal', url: cal.url }] });
      expect(
        (
          await app.request(
            '/api/connectors/calendar/discover',
            json('POST', { url: root, username: 'me@example.com' }, { 'x-relay-lang': 'en' }),
          )
        ).status,
      ).toBe(400);
      await put('/api/connectors/calendar/home', { name: 'Home', url: cal.url, username: 'me@example.com', password: 'app-pass' });
      expect(await (await test('calendar', 'home')).json()).toMatchObject({ ok: true });
      // Found again with the password kept for the calendar being edited.
      expect(
        await (
          await app.request('/api/connectors/calendar/discover', json('POST', { url: root, username: 'me@example.com', id: 'home' }))
        ).json(),
      ).toMatchObject({ ok: true });
      // The kept password never goes to another server: there it must be typed again.
      const elsewhere = await app.request(
        '/api/connectors/calendar/discover',
        json('POST', { url: 'http://localhost:5232/', username: 'me@example.com', id: 'home' }, { 'x-relay-lang': 'en' }),
      );
      expect(elsewhere.status).toBe(400);
      expect(await elsewhere.text()).toContain('enter the password again');
      expect(
        (await put('/api/connectors/calendar/home', { name: 'Home', url: 'http://localhost:5232/me/', username: 'me@example.com' })).status,
      ).toBe(400);

      expect((await app.request('/api/connectors/mail/work', json('DELETE', {}))).status).toBe(200);
      expect((await app.request('/api/connectors/mail/work', json('DELETE', {}))).status).toBe(404);
      expect((await app.request('/api/connectors/other/work', json('DELETE', {}))).status).toBe(404);
      expect(((await (await get('/api/connectors')).json()) as { mail: unknown[] }).mail).toEqual([]);
    } finally {
      await Promise.all([imap.close(), smtp.close(), cal.close()]);
    }
  });
});

describe('the outbox', () => {
  it("sends or discards an item only on the user's answer, and refuses anything else", async () => {
    const { Outbox } = await import('../src/server/outbox');
    const conv = await createConversation({ permission: 'read-only' });
    const db = (store as unknown as { db: ReturnType<typeof import('../src/server/db').openDatabase> }).db;
    const outbox = new Outbox(db);
    orchestrator.outbox = outbox;
    const sent: unknown[] = [];
    orchestrator.gateway = { tool: () => ({ send: async (a: unknown) => (sent.push(a), 'ok') }) } as never;
    const { item } = outbox.add(
      { convId: conv.id, messageId: 'm', agentId: 'a', agentName: 'Alice', tool: 'mail_send', title: 'Mail', preview: { fields: [] } },
      { to: 'x' },
    );
    const answer = (id: string, body: unknown) =>
      app.request(`/api/conversations/${conv.id}/outbox/${id}`, json('POST', body, { 'x-relay-lang': 'en' }));
    expect((await answer(item.id, { action: 'maybe' })).status).toBe(400);
    expect((await answer('missing', { action: 'send' })).status).toBe(404);
    const res = await answer(item.id, { action: 'send' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: item.id, status: 'sent', result: 'ok' });
    expect(sent).toEqual([{ to: 'x' }]);
    expect((await answer(item.id, { action: 'discard' })).status).toBe(409);
    const list = (await (await get('/api/conversations')).json()) as { id: string; waiting?: boolean }[];
    expect(list.find((c) => c.id === conv.id)!.waiting).toBeUndefined();
    outbox.add(
      { convId: conv.id, messageId: 'm', agentId: 'a', agentName: 'Alice', tool: 'mail_send', title: 'Mail 2', preview: { fields: [] } },
      { to: 'y' },
    );
    const waiting = (await (await get('/api/conversations')).json()) as { id: string; waiting?: boolean }[];
    expect(waiting.find((c) => c.id === conv.id)!.waiting).toBe(true);
  });
});

describe('tool library', () => {
  it('saves MCP servers with masked values and refuses bad input', async () => {
    const save = (name: string, body: unknown) => app.request(`/api/tools/mcp/${name}`, json('PUT', body, { 'x-relay-lang': 'en' }));
    const ok = await save('github', {
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'gh'],
      env: [{ name: 'GITHUB_TOKEN', value: 'ghp_secret_value_123' }],
      providers: ['claude', 'grok'],
    });
    expect(ok.status).toBe(200);
    const view = await ok.json();
    expect(JSON.stringify(view)).not.toContain('ghp_secret_value_123');
    expect(view.mcpServers[0]).toMatchObject({
      name: 'github',
      providers: ['claude', 'grok'],
      env: [{ name: 'GITHUB_TOKEN', masked: 'ghp…123' }],
    });
    expect(JSON.stringify(await (await get('/api/tools')).json())).not.toContain('ghp_secret_value_123');

    expect((await save('bad.name', { transport: 'stdio', command: 'x' })).status).toBe(400);
    // Harness Relay's own tools' name, and names OpenCode would join with a tool into theirs (`relay_mail` + `send`).
    for (const name of ['relay', 'Relay', 'relay_mail']) {
      const r = await save(name, { transport: 'stdio', command: 'x' });
      expect(r.status).toBe(400);
      expect((await r.json()).error).toContain("is taken by Harness Relay's own tools");
    }
    expect((await save('x', { transport: 'stdio', command: '' })).status).toBe(400);
    expect((await save('x', { transport: 'http', url: 'file:///etc/passwd' })).status).toBe(400);
    expect((await save('x', { transport: 'stdio', command: 'x', providers: ['gemini'] })).status).toBe(400);
    expect((await save('x', { transport: 'stdio', command: 'x', env: [{ name: 'A B', value: '1' }] })).status).toBe(400);
    expect((await save('GitHub', { transport: 'stdio', command: 'x' })).status).toBe(409);
    expect(
      (await app.request('/api/tools/mcp/nope', { method: 'DELETE', headers: { ...HOST, 'content-type': 'application/json' } })).status,
    ).toBe(404);
    const del = await app.request('/api/tools/mcp/github', { method: 'DELETE', headers: { ...HOST, 'content-type': 'application/json' } });
    expect((await del.json()).mcpServers).toEqual([]);
  });

  it('saves skills and memory, and gives agents what applies to them', async () => {
    const skills = join(project, 'skills', 'commit');
    mkdirSync(skills, { recursive: true });
    writeFileSync(join(skills, 'SKILL.md'), '---\nname: commit\ndescription: Commit well.\n---\n');
    const res = await app.request(
      '/api/tools',
      json('PUT', { skills: [{ path: join(project, 'skills'), providers: ['codex'] }], memory: { all: 'Be brief.', claude: 'Use pnpm.' } }),
    );
    expect(res.status).toBe(200);
    const view = await res.json();
    expect(view.skills).toEqual([{ path: skills, name: 'commit', description: 'Commit well.', providers: ['codex'] }]);
    expect(view.memory).toEqual({
      all: 'Be brief.',
      claude: 'Use pnpm.',
      codex: '',
      grok: '',
      antigravity: '',
      copilot: '',
      muse: '',
      opencode: '',
      goose: '',
      cline: '',
      openhands: '',
      pi: '',
    });
    expect((await app.request('/api/tools', json('PUT', { memory: { gemini: 'x' } }))).status).toBe(400);
    // Harness Relay's own tool groups: known groups, each with a list of CLIs.
    expect((await app.request('/api/tools', json('PUT', { relayTools: { teleport: ['claude'] } }))).status).toBe(400);
    expect((await app.request('/api/tools', json('PUT', { relayTools: { browser: 'claude' } }))).status).toBe(400);
    expect((await app.request('/api/tools', json('PUT', { relayTools: { browser: ['gemini'] } }))).status).toBe(400);
    // The browser to start: a file there now (as a full path), or empty to find one by itself again.
    const nowhere = join(root, 'no-such-browser');
    const refused = await app.request('/api/tools', json('PUT', { browser: nowhere }));
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain(nowhere);
    expect((await app.request('/api/tools', json('PUT', { browser: 42 }))).status).toBe(400);
    const chosen = (await (await app.request('/api/tools', json('PUT', { browser: ` ${process.execPath} ` }))).json()) as {
      browser: { path?: string };
    };
    expect(chosen.browser.path).toBe(process.execPath);
    expect(((await (await app.request('/api/tools', json('PUT', { browser: '' }))).json()) as { browser: object }).browser).toEqual({});
    const relay = (await (await app.request('/api/tools', json('PUT', { relayTools: { browser: ['codex', 'claude'] } }))).json()) as {
      relayTools: unknown;
      gateway: unknown;
    };
    expect(relay.relayTools).toEqual([
      { group: 'browser', providers: ['claude', 'codex'] },
      { group: 'computer', providers: [] },
      { group: 'mail', providers: [] },
      { group: 'calendar', providers: [] },
      ...['drive', 'obsidian', 'github', 'teams', 'slack'].map((group) => ({ group, providers: [] })),
    ]);
    expect(relay.gateway).toEqual({ available: false, reason: 'not-started' });
    expect((await app.request('/api/tools', json('PUT', { memory: { all: 'x'.repeat(20_001) } }))).status).toBe(400);
    expect((await app.request('/api/tools', json('PUT', { skills: [{ path: join(project, 'nothing-here') }] }))).status).toBe(400);
  });

  it('links complete Obsidian batches, deduplicates canonical paths and disconnects exactly one vault', async () => {
    const first = join(project, 'work', 'Notes'),
      second = join(project, 'home', 'Notes'),
      inner = join(first, 'Nested');
    for (const path of [first, second, inner]) mkdirSync(join(path, '.obsidian'), { recursive: true });
    writeFileSync(join(first, 'Keep.md'), 'original');
    const route = '/api/apps/obsidian';
    const add = (paths: unknown) => app.request(route, json('POST', { paths }));
    const view = async () => (await get('/api/tools')).json();
    expect((await view()).obsidianVaults).toEqual([]);
    for (const invalid of [[], null, first, [first, ''], [first, 23], [first, join(project, 'missing')], [inner, second, first]]) {
      expect((await add(invalid)).status).toBe(400);
      expect((await view()).obsidianVaults).toEqual([]);
    }
    const alias = join(project, 'vault-alias');
    symlinkSync(first, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const firstResult = await (await add([first, first, alias])).json();
    const old = firstResult.obsidianVaults[0];
    expect(firstResult.obsidianVaults).toEqual([{ id: expect.any(String), path: realpathSync.native(first) }]);
    expect(firstResult.obsidianVault).toBe(old.path);
    expect((await add([second, inner])).status).toBe(400);
    expect((await view()).obsidianVaults).toEqual([old]);
    const both = await (await add([second, first])).json();
    const latest = both.obsidianVaults[1];
    expect(both.obsidianVaults).toEqual([old, { id: expect.any(String), path: realpathSync.native(second) }]);
    expect(latest.id).not.toBe(old.id);
    expect(both.obsidianVault).toBeUndefined();
    for (const path of ['', first]) expect((await app.request(route, json('PUT', { path }))).status).toBe(409);
    expect((await app.request(route + '/unknown', json('DELETE', {}))).status).toBe(404);
    expect((await view()).obsidianVaults).toEqual(both.obsidianVaults);
    const remaining = await (await app.request(route + '/' + old.id, json('DELETE', {}))).json();
    expect(remaining.obsidianVaults).toEqual([latest]);
    expect(remaining.obsidianVault).toBe(latest.path);
    expect(readFileSync(join(first, 'Keep.md'), 'utf8')).toBe('original');
    const readded = (await (await add([first])).json()).obsidianVaults;
    expect(readded[0]).toEqual(latest);
    expect(readded[1].path).toBe(old.path);
    expect(readded[1].id).not.toBe(old.id);
  });

  it('links only an existing Obsidian vault and forgets it without deleting notes', async () => {
    const path = join(project, 'notes');
    mkdirSync(path, { recursive: true });
    expect((await app.request('/api/apps/obsidian', json('PUT', { path }))).status).toBe(400);
    mkdirSync(join(path, '.obsidian'));
    writeFileSync(join(path, 'Note.md'), 'A note');
    expect((await (await app.request('/api/apps/obsidian', json('PUT', { path }))).json()).obsidianVault).toBe(realpathSync.native(path));
    expect((await (await get('/api/tools')).json()).obsidianVault).toBe(realpathSync.native(path));
    expect((await (await app.request('/api/apps/obsidian', json('PUT', { path: '' }))).json()).obsidianVault).toBeUndefined();
    expect(readFileSync(join(path, 'Note.md'), 'utf8')).toBe('A note');
    expect((await app.request('/api/apps/other/signin', json('POST', {}))).status).toBe(404);
  });

  it('lists the skills under a folder without adding them', async () => {
    for (const name of ['one', 'two']) {
      mkdirSync(join(project, 'pack', name), { recursive: true });
      writeFileSync(join(project, 'pack', name, 'SKILL.md'), `---\nname: ${name}\n---\n`);
    }
    const res = await get(`/api/tools/skills/scan?path=${encodeURIComponent(join(project, 'pack'))}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      path: join(project, 'pack'),
      skills: [
        { path: join(project, 'pack', 'one'), name: 'one', description: '', added: false },
        { path: join(project, 'pack', 'two'), name: 'two', description: '', added: false },
      ],
    });
    expect((await (await get('/api/tools')).json()).skills).toEqual([]);
    expect((await get('/api/tools/skills/scan?path=')).status).toBe(400);
  });

  it("keeps an agent's tool exceptions and drops unknown keys", async () => {
    const res = await app.request(
      '/api/conversations',
      json('POST', {
        agents: [
          {
            name: 'Alice',
            provider: 'claude',
            role: '',
            tools: {
              'mcp:github': false,
              memory: true,
              'memory:codex': true,
              // Harness Relay's own tool groups, as the member's tool picker offers them; not a group it has.
              'relay:mail': true,
              'relay:browser': false,
              'relay:calendar': true,
              'relay:files': true,
              bogus: true,
              'mcp:x': 'yes',
            },
          },
        ],
        settings: { mode: 'roundtable', permission: 'read-only', cwd: project },
      }),
    );
    expect(res.status).toBe(200);
    const conv = (await res.json()) as Conversation;
    expect(conv.agents[0]!.tools).toEqual({
      'mcp:github': false,
      memory: true,
      'memory:codex': true,
      'relay:mail': true,
      'relay:browser': false,
      'relay:calendar': true,
    });
  });

  it('hands each agent its library items when it runs', async () => {
    writeFileSync(join(project, 'SKILL.md'), '---\nname: solo\n---\n');
    await app.request('/api/tools', json('PUT', { skills: [{ path: project }], memory: { all: 'Shared note.' } }));
    await app.request('/api/tools/mcp/gh', json('PUT', { transport: 'stdio', command: 'gh-mcp', env: [{ name: 'T', value: 'tok' }] }));
    const seen: { mcp: unknown; readDirs: unknown; briefing: string }[] = [];
    const before = runners.claude;
    runners.claude = {
      provider: 'claude',
      async run(o) {
        seen.push({ mcp: o.mcpServers, readDirs: o.readDirs, briefing: o.systemPrompt });
        o.onEvent({ type: 'text', text: 'ok' });
        return {};
      },
    };
    try {
      const conv = await createConversation({ permission: 'read-only' });
      await app.request(`/api/conversations/${conv.id}/messages`, json('POST', { text: 'hi' }));
      await vi.waitFor(() => expect(seen).toHaveLength(1));
    } finally {
      runners.claude = before;
    }
    expect(seen[0]!.mcp).toEqual([
      { name: 'gh', transport: 'stdio', command: 'gh-mcp', args: [], url: '', env: { T: 'tok' }, headers: {} },
    ]);
    expect(seen[0]!.readDirs).toEqual([project]);
    expect(seen[0]!.briefing).toContain('Shared note.');
    expect(seen[0]!.briefing).toContain(`- solo (${join(project, 'SKILL.md')})`);
  });
});

describe('browsing files', () => {
  it('lists folders, previews text and serves images safely', async () => {
    mkdirSync(join(project, 'src'));
    writeFileSync(join(project, 'src', 'a.ts'), 'const a = 1;\n');
    writeFileSync(join(project, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const conv = await createConversation({ permission: 'read-only' });
    const base = `/api/conversations/${conv.id}/files`;

    const list = await (await get(`${base}?root=cwd&path=`)).json();
    expect(list.roots).toEqual([{ id: 'cwd', path: project }]);
    expect(list.entries.map((e: { name: string }) => e.name)).toEqual(['src', 'pic.png']);
    expect((await (await get(`${base}?path=src`)).json()).entries).toMatchObject([{ name: 'a.ts', kind: 'file', size: 13 }]);

    const preview = await (await get(`${base}/preview?path=src/a.ts`)).json();
    expect(preview).toMatchObject({ path: 'src/a.ts', kind: 'text', text: 'const a = 1;\n' });
    expect((await (await get(`${base}/preview?path=pic.png`)).json()).kind).toBe('image');

    const raw = await get(`${base}/raw?path=pic.png`);
    expect(raw.status).toBe(200);
    expect(raw.headers.get('content-type')).toBe('image/png');
    expect(raw.headers.get('x-content-type-options')).toBe('nosniff');
    expect(raw.headers.get('content-security-policy')).toContain('sandbox');
    expect((await get(`${base}/raw?path=src/a.ts`)).status).toBe(404);

    // An audio file is played from the same route.
    writeFileSync(join(project, 'voice.m4a'), 'ftypM4A ');
    expect((await (await get(`${base}/preview?path=voice.m4a`)).json()).kind).toBe('audio');
    const audio = await get(`${base}/raw?path=voice.m4a`);
    expect(audio.status).toBe(200);
    expect(audio.headers.get('content-type')).toBe('audio/mp4');
    expect(audio.headers.get('content-security-policy')).toContain('sandbox');
    // Never what an audio name links to (a file link needs a privilege on Windows).
    if (process.platform !== 'win32') {
      symlinkSync(join(project, 'src', 'a.ts'), join(project, 'take.mp3'));
      expect((await get(`${base}/raw?path=take.mp3`)).status).toBe(404);
      rmSync(join(project, 'take.mp3'));
    }

    // Any file can be downloaded, never so that it runs in the app.
    const download = await get(`${base}/download?path=src/a.ts`);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-type')).toBe('application/octet-stream');
    expect(download.headers.get('content-disposition')).toBe(`attachment; filename="a.ts"; filename*=UTF-8''a.ts`);
    expect(download.headers.get('x-content-type-options')).toBe('nosniff');
    expect(download.headers.get('content-security-policy')).toContain('sandbox');
    expect(await download.text()).toBe('const a = 1;\n');
    mkdirSync(join(project, '.git'), { recursive: true });
    writeFileSync(join(project, '.git', 'config'), 'secret');
    for (const bad of ['src', '.git/config', '.GIT/config', '../x', '/etc/passwd', 'missing']) {
      expect((await get(`${base}/download?path=${encodeURIComponent(bad)}`)).status, bad).toBe(404);
    }

    for (const bad of ['..', '../..', '/etc/passwd', '.git', 'missing']) {
      expect((await get(`${base}?path=${encodeURIComponent(bad)}`)).status, bad).toBe(404);
      expect((await get(`${base}/preview?path=${encodeURIComponent(bad)}`)).status, bad).toBe(404);
    }
    expect((await get(`${base}?root=someone`)).status).toBe(404);
    expect((await get(`/api/conversations/nope/files`)).status).toBe(404);
    expect((await app.request(`${base}?path=`, { headers: { host: 'evil.example' } })).status).toBe(403);
  });

  it("lists each working directory, and each agent's worktree of each, to browse", async () => {
    const docs = join(project, 'docs');
    mkdirSync(docs);
    writeFileSync(join(docs, 'guide.md'), '# Guide\n');
    const conv = await createConversation({ permission: 'read-only', extraCwds: [docs] });
    const base = `/api/conversations/${conv.id}/files`;
    const list = await (await get(`${base}?root=${encodeURIComponent('cwd:1')}`)).json();
    expect(list.roots).toEqual([
      { id: 'cwd', path: project },
      { id: 'cwd:1', path: docs, cwd: 1 },
    ]);
    expect(list.entries.map((e: { name: string }) => e.name)).toEqual(['guide.md']);
    expect((await (await get(`${base}/preview?root=${encodeURIComponent('cwd:1')}&path=guide.md`)).json()).text).toBe('# Guide\n');

    // In parallel mode, an agent's worktree of each: of the second folder's repository as `<agent>:1`.
    const live = store.get(conv.id)!;
    const agentId = live.agents[0]!.id;
    const [wtA, wtB] = ['wt-a', 'wt-b'].map((name) => join(root, `${name}-${n}`));
    mkdirSync(wtA);
    mkdirSync(wtB);
    live.worktrees[agentId] = [
      { root: project, path: wtA, branch: 'relay/x', base: 'b', needsReset: false },
      { root: docs, path: wtB, branch: 'relay/x', base: 'c', needsReset: false },
    ];
    // docs is inside project, but a repository of its own: its worktree is the agent's of docs.
    expect((await (await get(base)).json()).roots).toEqual([
      { id: 'cwd', path: project },
      { id: 'cwd:1', path: docs, cwd: 1 },
      { id: agentId, path: wtA, agentId },
      { id: `${agentId}:1`, path: wtB, agentId, cwd: 1 },
    ]);
    // Its ZIP file is named after the folder and the agent.
    const check = await get(`${base}/zip/check?root=${encodeURIComponent(`${agentId}:1`)}&path=`);
    expect(check.status).toBe(200);

    // The team's own worktree (a run while another conversation wrote in the folder): listed first, as `@team`.
    const wtT = join(root, `wt-team-${n}`);
    mkdirSync(wtT);
    writeFileSync(join(wtT, 'team.md'), '# Team\n');
    live.worktrees[TEAM_WORKTREE] = [{ root: project, path: wtT, branch: `relay/x/${TEAM_WORKTREE}`, base: 'b', needsReset: false }];
    expect((await (await get(base)).json()).roots).toContainEqual({ id: TEAM_WORKTREE, path: wtT, agentId: TEAM_WORKTREE });
    const teamZip = await get(`${base}/zip?root=${encodeURIComponent(TEAM_WORKTREE)}&path=`);
    expect(teamZip.status).toBe(200);
    expect(teamZip.headers.get('content-disposition')).toContain(`filename*=UTF-8''${basename(project)}-team.zip`);
  });

  it('downloads a folder, or the whole working directory, as a ZIP file', async () => {
    mkdirSync(join(project, 'src', 'empty'), { recursive: true });
    writeFileSync(join(project, 'src', 'a.ts'), 'const a = 1;\n');
    writeFileSync(join(project, '報告.md'), '# 報告\n');
    const conv = await createConversation({ permission: 'read-only' });
    const base = `/api/conversations/${conv.id}/files`;
    const top = basename(project);

    expect(await (await get(`${base}/zip/check?path=`)).json()).toEqual({ all: { files: 2, bytes: 13 + Buffer.byteLength('# 報告\n') } });
    const res = await get(`${base}/zip?root=cwd&path=`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toContain(`filename*=UTF-8''${top}.zip`);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
    const all = readZip(Buffer.from(await res.arrayBuffer()));
    expect(all.map((e) => e.name).sort()).toEqual(
      [`${top}/`, `${top}/src/`, `${top}/src/a.ts`, `${top}/src/empty/`, `${top}/報告.md`].sort(),
    );
    expect(all.find((e) => e.name.endsWith('報告.md'))!.data.toString()).toBe('# 報告\n');

    // HEAD: the headers only.
    const head = await app.request(`${base}/zip?path=src`, { method: 'HEAD', headers: HOST });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-type')).toBe('application/zip');
    expect(head.body).toBeNull();

    const src = readZip(Buffer.from(await (await get(`${base}/zip?path=src`)).arrayBuffer()));
    expect(src.map((e) => e.name)).toEqual(['src/', 'src/a.ts', 'src/empty/']);
    for (const bad of ['src/a.ts', '..', '.git', 'missing']) {
      expect((await get(`${base}/zip?path=${encodeURIComponent(bad)}`)).status, bad).toBe(404);
      expect((await get(`${base}/zip/check?path=${encodeURIComponent(bad)}`)).status, bad).toBe(404);
    }
  });

  it('offers a folder too large to zip without what git ignores, and refuses all of it', async () => {
    // A lower limit than the 10,000 of FILE_LIMITS (read on each request), for a tenth of the files to
    // write: Windows takes a while for each.
    const items = FILE_LIMITS.zipItems;
    FILE_LIMITS.zipItems = 1_000;
    try {
      const conv = await createConversation({ permission: 'edit' }); // a git repository
      writeFileSync(join(project, '.gitignore'), 'node_modules/\n');
      writeFileSync(join(project, 'index.js'), 'require("pkg");\n');
      const modules = join(project, 'node_modules', 'pkg');
      mkdirSync(modules, { recursive: true });
      for (let i = 0; i <= FILE_LIMITS.zipItems; i++) writeFileSync(join(modules, `f${i}.js`), '');
      const base = `/api/conversations/${conv.id}/files`;

      const check = await (await get(`${base}/zip/check?path=`)).json();
      expect(check).toEqual({
        all: null,
        unignored: { files: 2, bytes: Buffer.byteLength('node_modules/\n') + Buffer.byteLength('require("pkg");\n') },
      });
      const big = await get(`${base}/zip?path=`, { 'x-relay-lang': 'en' });
      expect(big.status).toBe(413);
      expect(((await big.json()) as { error: string }).error).toMatch(/too large for a ZIP file: at most 1,000 files and folders, 1 GB/);
      const res = await get(`${base}/zip?path=&unignored=1`);
      expect(res.status).toBe(200);
      expect(
        readZip(Buffer.from(await res.arrayBuffer()))
          .map((e) => e.name.split('/').slice(1).join('/'))
          .sort(),
      ).toEqual(['', '.gitignore', 'index.js']);
    } finally {
      FILE_LIMITS.zipItems = items;
    }
  });
});

describe('what each CLI loads by itself', () => {
  it('asks the CLI for the default working directory, only from the app itself', async () => {
    const asked: ([string, string, boolean] | [string, string, boolean, string])[] = [];
    const reported: { path: string; kind: 'instructions' }[] = [];
    const answer = (provider: string, cwd: string) => ({
      provider,
      cwd,
      skills: [],
      mcpServers: [],
      memory: [...reported],
      memoryFromFiles: true,
      problems: [{ kind: 'timeout' }],
      checkedAt: 1,
    });
    const looked: (string | undefined)[] = [];
    const native = {
      get: async (provider: string, cwd: string, refresh = false, account?: string) => {
        asked.push(account === undefined ? [provider, cwd, refresh] : [provider, cwd, refresh, account]);
        return answer(provider, cwd);
      },
      // Opening a reported file checks the latest answer and does not start the CLI.
      latest: async (provider: string, cwd: string, account?: string) => {
        looked.push(account);
        return answer(provider, cwd);
      },
    } as unknown as InstanceType<typeof NativeSetupService>;
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    settings.setDefaultCwd(project);
    const s = new Store(db);
    const hub = new Hub();
    const local = createApp({
      auth: null,
      store: s,
      settings,
      hub,
      orchestrator: new Orchestrator(s, hub, settings),
      providers: new ProviderService(settings),
      native,
    });
    const call = (path: string, body: unknown = {}) => local.request(path, json('POST', body, { 'x-relay-lang': 'en' }));

    const res = await call('/api/providers/codex/native');
    expect(await res.json()).toEqual({
      provider: 'codex',
      cwd: project,
      skills: [],
      mcpServers: [],
      memory: [],
      memoryFromFiles: true,
      errors: ['Codex did not answer in time.'],
      checkedAt: 1,
    });
    // A folder cannot be chosen: other sites must not be able to start a CLI in one.
    await call('/api/providers/grok/native', { refresh: true, cwd: root });
    expect(asked.slice(0, 2)).toEqual([
      ['codex', project, false],
      ['grok', project, true],
    ]);
    expect((await call('/api/providers/gemini/native')).status).toBe(404);
    // Another account: asked in its home, with what its runs leave out; one the CLI does not have is refused.
    const work = settings.addAccount('claude', 'Work');
    await call(`/api/providers/claude/native?account=${work}`, { refresh: true });
    await call('/api/providers/claude/native?account=default');
    expect(asked.slice(2)).toEqual([
      ['claude', project, true, work],
      ['claude', project, false],
    ]);
    expect((await call('/api/providers/claude/native?account=nope')).status).toBe(404);
    expect((await call(`/api/providers/codex/native?account=${work}`)).status).toBe(404);
    asked.length = 2;

    // Reading a reported file, and nothing else.
    const notes = join(project, 'CLAUDE.md');
    writeFileSync(notes, '# Notes\n');
    reported.push({ path: notes, kind: 'instructions' });
    const file = await call('/api/providers/claude/native/file', { path: notes });
    expect(await file.json()).toMatchObject({ path: notes, kind: 'text', text: '# Notes\n' });
    for (const path of [join(project, 'other.md'), '/etc/passwd', `${project}/../${project.split('/').pop()}/CLAUDE.md`, '']) {
      expect((await call('/api/providers/claude/native/file', { path })).status, path).toBe(404);
    }
    // Of the account whose answer listed it.
    expect((await call(`/api/providers/claude/native/file?account=${work}`, { path: notes })).status).toBe(200);
    expect((await call('/api/providers/claude/native/file?account=nope', { path: notes })).status).toBe(404);
    expect(looked.at(-1)).toBe(work);
    expect(looked.slice(0, -1).every((a) => a === undefined)).toBe(true);
    rmSync(notes);
    expect((await call('/api/providers/claude/native/file', { path: notes })).status).toBe(404);
    expect(asked).toHaveLength(2);

    // Not a GET, and not a form post: a page elsewhere cannot set it off.
    expect((await local.request('/api/providers/claude/native', { headers: HOST })).status).toBe(404);
    expect(
      (
        await local.request('/api/providers/claude/native', {
          method: 'POST',
          headers: { ...HOST, 'content-type': 'text/plain' },
          body: '{}',
        })
      ).status,
    ).toBe(415);
  });
});

// The stand-in grok is a script run by its `#!` line, which Windows cannot start.
describe.skipIf(process.platform === 'win32')("Grok's folder trust", () => {
  /*
   * A stand-in for `grok inspect --json` that keys trust the way grok 1.0.77 does: on the repository
   * root (reported with a trailing `/`), else on the folder it runs in, links resolved either way.
   * With FAKE_GROK_REFUSE set it reports every folder untrusted, as an organisation policy would.
   * It looks no higher than the test's folder: a \`.git\` above it, such as the empty one Codex's
   * sandbox on Linux leaves in /tmp (which grok itself passes over), is none of this test's.
   */
  const FAKE_GROK = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const cwd = process.cwd();
const top = ${JSON.stringify(root)};
let root;
for (let d = cwd; ; d = path.dirname(d)) {
  if (fs.existsSync(path.join(d, '.git'))) { root = d; break; }
  if (d === top || path.dirname(d) === d) break;
}
let store = '';
try { store = fs.readFileSync(path.join(process.env.GROK_HOME, 'trusted_folders.toml'), 'utf8'); } catch {}
const trusted = !process.env.FAKE_GROK_REFUSE && store.includes('[folders.' + JSON.stringify(root || cwd) + ']\\ntrusted = true');
process.stdout.write(JSON.stringify({ cwd, projectRoot: root ? root + '/' : null, projectTrusted: trusted }));
`;

  it('trusts the folder Grok decides trust for: the repository root, links resolved', async () => {
    const home = join(root, `grok-home-${++n}`);
    const storeFile = join(home, 'trusted_folders.toml');
    const fakeGrok = join(root, `fake-grok-${n}`);
    writeFileSync(fakeGrok, FAKE_GROK, { mode: 0o755 });
    const repo = join(root, `repo-${n}`);
    const sub = join(repo, 'packages', 'app');
    mkdirSync(join(repo, '.git'), { recursive: true });
    mkdirSync(sub, { recursive: true });
    const link = join(root, `link-${n}`);
    symlinkSync(project, link);
    const saved = { home: process.env.GROK_HOME, refuse: process.env.FAKE_GROK_REFUSE };
    process.env.GROK_HOME = home;
    delete process.env.FAKE_GROK_REFUSE;
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    settings.setDefaultCwd(project);
    const s = new Store(db);
    const hub = new Hub();
    // The real probe, running the stand-in.
    const native = new NativeSetupService({ bin: () => fakeGrok, env: () => settings.env('grok') });
    const local = createApp({
      auth: null,
      store: s,
      settings,
      hub,
      orchestrator: new Orchestrator(s, hub, settings),
      providers: new ProviderService(settings),
      native,
    });
    const call = (body: unknown) => local.request('/api/providers/grok/folder-trust', json('POST', body, { 'x-relay-lang': 'en' }));
    try {
      // A folder outside a repository: trust is decided for that folder.
      expect(await (await call({})).json()).toEqual({ cwd: project, folder: project, above: false, trusted: false });

      // A repository's subfolder: the repository root is the one trusted, and the answer says it is above.
      expect(await (await call({ cwd: sub })).json()).toEqual({ cwd: sub, folder: repo, above: true, trusted: false });
      // Trusting a folder other than the one the user confirmed is refused, and nothing is written.
      const wrong = await call({ cwd: sub, trust: true, folder: sub });
      expect(wrong.status).toBe(409);
      expect((await wrong.json()).error).toContain(repo);
      expect(existsSync(storeFile)).toBe(false);
      expect(await (await call({ cwd: sub, trust: true, folder: repo })).json()).toEqual({
        cwd: sub,
        folder: repo,
        above: true,
        trusted: true,
      });
      const afterRepo = readFileSync(storeFile, 'utf8');
      expect(afterRepo).toContain(`[folders."${repo}"]`);
      expect(afterRepo).not.toContain(sub);

      // A folder reached through a link: its real path is the one trusted.
      expect(await (await call({ cwd: link })).json()).toEqual({ cwd: link, folder: project, above: false, trusted: false });

      // Grok does not take the entry (a policy): the store is put back as it was, byte for byte.
      process.env.FAKE_GROK_REFUSE = '1';
      const refused = await call({ cwd: link, trust: true, folder: project });
      expect(refused.status).toBe(409);
      expect((await refused.json()).error).toMatch(/undone/);
      expect(readFileSync(storeFile, 'utf8')).toBe(afterRepo);
      delete process.env.FAKE_GROK_REFUSE;

      expect(await (await call({ cwd: link, trust: true, folder: project })).json()).toEqual({
        cwd: link,
        folder: project,
        above: false,
        trusted: true,
      });
      expect(readFileSync(storeFile, 'utf8')).toContain(`[folders."${project}"]`);
      expect(readFileSync(storeFile, 'utf8')).not.toContain(link);

      expect((await call({ cwd: join(root, 'missing') })).status).toBe(404);
      expect(
        (
          await local.request('/api/providers/grok/folder-trust', {
            method: 'POST',
            headers: { ...HOST, 'content-type': 'text/plain' },
            body: '{}',
          })
        ).status,
      ).toBe(415);
    } finally {
      if (saved.home === undefined) delete process.env.GROK_HOME;
      else process.env.GROK_HOME = saved.home;
      if (saved.refuse === undefined) delete process.env.FAKE_GROK_REFUSE;
      else process.env.FAKE_GROK_REFUSE = saved.refuse;
    }
  });

  it('trusts the folder for every Grok account, each in its own folder, and undoes it for all when Grok does not take it', async () => {
    const fakeGrok = join(root, `fake-grok-${++n}`);
    writeFileSync(fakeGrok, FAKE_GROK, { mode: 0o755 });
    const saved = process.env.FAKE_GROK_REFUSE;
    delete process.env.FAKE_GROK_REFUSE;
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    settings.setDefaultCwd(project);
    settings.setAgentHome(join(root, `agents-${n}`));
    const work = settings.addAccount('grok', 'Work');
    const s = new Store(db);
    const hub = new Hub();
    const native = new NativeSetupService({ bin: () => fakeGrok, env: () => settings.env('grok') });
    const local = createApp({
      auth: null,
      store: s,
      settings,
      hub,
      orchestrator: new Orchestrator(s, hub, settings),
      providers: new ProviderService(settings),
      native,
    });
    const stores = [settings.env('grok').GROK_HOME!, settings.env('grok', work).GROK_HOME!].map((h) => join(h, 'trusted_folders.toml'));
    try {
      process.env.FAKE_GROK_REFUSE = '1';
      expect((await local.request('/api/providers/grok/folder-trust', json('POST', { trust: true, folder: project }))).status).toBe(409);
      for (const f of stores) expect(existsSync(f)).toBe(false);
      delete process.env.FAKE_GROK_REFUSE;
      const res = await local.request('/api/providers/grok/folder-trust', json('POST', { trust: true, folder: project }));
      expect(await res.json()).toMatchObject({ folder: project, trusted: true });
      for (const f of stores) expect(readFileSync(f, 'utf8')).toContain(`[folders."${project}"]`);
    } finally {
      if (saved === undefined) delete process.env.FAKE_GROK_REFUSE;
      else process.env.FAKE_GROK_REFUSE = saved;
    }
  });

  it("records trust for all Grok accounts or none, and gives an account added later the default account's trust", async () => {
    const fakeGrok = join(root, `fake-grok-${++n}`);
    writeFileSync(fakeGrok, FAKE_GROK, { mode: 0o755 });
    const saved = process.env.FAKE_GROK_REFUSE;
    delete process.env.FAKE_GROK_REFUSE;
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    settings.setDefaultCwd(project);
    settings.setAgentHome(join(root, `agents-${n}`));
    const broken = settings.addAccount('grok', 'Broken');
    const s = new Store(db);
    const hub = new Hub();
    const native = new NativeSetupService({ bin: () => fakeGrok, env: () => settings.env('grok') });
    const local = createApp({
      auth: null,
      store: s,
      settings,
      hub,
      orchestrator: new Orchestrator(s, hub, settings),
      providers: new ProviderService(settings),
      native,
    });
    const store = (id = '') => join(settings.env('grok', id).GROK_HOME!, 'trusted_folders.toml');
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // The second account's store cannot be written: the default account's entry is put back too.
      mkdirSync(store(broken));
      const failed = await local.request('/api/providers/grok/folder-trust', json('POST', { trust: true, folder: project }));
      expect(failed.status).toBe(500);
      expect(existsSync(store())).toBe(false);
      rmSync(store(broken), { recursive: true });

      expect(
        await (await local.request('/api/providers/grok/folder-trust', json('POST', { trust: true, folder: project }))).json(),
      ).toMatchObject({ trusted: true });
      // A Grok account added now trusts what the default account trusts.
      const added = await local.request('/api/settings/providers/grok/accounts', json('POST', { label: 'Later' }));
      const { id } = (await added.json()) as { id: string };
      expect(readFileSync(store(id), 'utf8')).toBe(readFileSync(store(), 'utf8'));
      expect(statSync(store(id)).mode & 0o777).toBe(0o600);
      // Another CLI's account gets nothing of Grok's.
      const claude = (await (await local.request('/api/settings/providers/claude/accounts', json('POST', { label: 'C' }))).json()) as {
        id: string;
      };
      expect(existsSync(join(settings.env('claude', claude.id).CLAUDE_CONFIG_DIR!, 'trusted_folders.toml'))).toBe(false);
    } finally {
      warn.mockRestore();
      if (saved === undefined) delete process.env.FAKE_GROK_REFUSE;
      else process.env.FAKE_GROK_REFUSE = saved;
    }
  });

  it('removes the store again when there was none and Grok does not take the entry', async () => {
    const home = join(root, `grok-home-${++n}`);
    const fakeGrok = join(root, `fake-grok-${n}`);
    writeFileSync(fakeGrok, FAKE_GROK, { mode: 0o755 });
    const saved = { home: process.env.GROK_HOME, refuse: process.env.FAKE_GROK_REFUSE };
    process.env.GROK_HOME = home;
    process.env.FAKE_GROK_REFUSE = '1';
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    settings.setDefaultCwd(project);
    const s = new Store(db);
    const hub = new Hub();
    const native = new NativeSetupService({ bin: () => fakeGrok, env: () => settings.env('grok') });
    const local = createApp({
      auth: null,
      store: s,
      settings,
      hub,
      orchestrator: new Orchestrator(s, hub, settings),
      providers: new ProviderService(settings),
      native,
    });
    try {
      const res = await local.request('/api/providers/grok/folder-trust', json('POST', { trust: true, folder: project }));
      expect(res.status).toBe(409);
      expect(existsSync(join(home, 'trusted_folders.toml'))).toBe(false);
    } finally {
      if (saved.home === undefined) delete process.env.GROK_HOME;
      else process.env.GROK_HOME = saved.home;
      if (saved.refuse === undefined) delete process.env.FAKE_GROK_REFUSE;
      else process.env.FAKE_GROK_REFUSE = saved.refuse;
    }
  });
});

describe('schedules', () => {
  const HOUR = 3_600_000;
  const valid = { text: 'check the build', repeat: { kind: 'daily', time: '09:00' }, timeZone: 'UTC' };
  const put = (id: string, b: unknown) => app.request(`/api/conversations/${id}/schedule`, json('PUT', b, { 'x-relay-lang': 'en' }));

  it('saves a schedule, works out when it sends next, and shows it with the conversation', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const before = Date.now();
    const res = await put(conv.id, valid);
    expect(res.status).toBe(200);
    const saved = (await res.json()) as NonNullable<Conversation['schedule']>;
    expect(saved).toMatchObject({ text: 'check the build', enabled: true, approvals: 'deny', missed: 'skip', lang: 'en', timeZone: 'UTC' });
    expect(saved.nextRunAt! - before).toBeGreaterThan(0);
    expect(saved.nextRunAt! - before).toBeLessThanOrEqual(24 * HOUR);
    expect(new Date(saved.nextRunAt!).getUTCHours()).toBe(9);

    expect(((await (await get(`/api/conversations/${conv.id}`)).json()) as Conversation).schedule).toEqual(saved);
    const list = (await (await get('/api/conversations')).json()) as { id: string; schedule?: unknown }[];
    expect(list.find((c) => c.id === conv.id)!.schedule).toEqual({ enabled: true, nextRunAt: saved.nextRunAt, timeZone: 'UTC' });

    // Switched off, it has no next time; deleted, it is gone.
    const off = (await (await put(conv.id, { ...valid, enabled: false })).json()) as NonNullable<Conversation['schedule']>;
    expect(off.enabled).toBe(false);
    expect(off.nextRunAt).toBeUndefined();
    expect((await app.request(`/api/conversations/${conv.id}/schedule`, json('DELETE', {}))).status).toBe(200);
    expect(((await (await get(`/api/conversations/${conv.id}`)).json()) as Conversation).schedule).toBeUndefined();
  });

  it('validates added and retained automation attachments together and leaves the saved definition intact on rejection', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const file = { name: 'note.txt', data: Buffer.from('original').toString('base64') };
    expect((await put(conv.id, { ...valid, attachments: [file] })).status).toBe(200);
    const saved = store.get(conv.id)!.schedule!;
    const id = saved.attachments![0]!.id;
    const batch = Array.from({ length: ATTACHMENT_LIMITS.maxFiles }, (_, i) => ({ ...file, name: 'note-' + i + '.txt' }));
    const retry = await put(conv.id, { ...valid, attachments: [file] });
    expect(((await retry.json()) as ConversationSchedule).attachments).toEqual(saved.attachments);
    expect((await (await put(conv.id, { ...valid, text: 'new wording' })).json()) as ConversationSchedule).toMatchObject({
      attachments: saved.attachments,
    });
    for (const change of [{ attachments: batch }, { removeAttachments: [id], attachments: [{}] }, { removeAttachments: 'all' }]) {
      expect((await put(conv.id, { ...valid, ...change })).status).toBe(400);
      expect(store.get(conv.id)!.schedule).toMatchObject({ text: 'new wording', attachments: saved.attachments });
    }
    const replaced = await put(conv.id, { ...valid, attachments: batch, removeAttachments: [id] });
    expect(replaced.status).toBe(200);
    const files = ((await replaced.json()) as ConversationSchedule).attachments!;
    expect(files).toHaveLength(ATTACHMENT_LIMITS.maxFiles);
    expect(files.some((f) => f.id === id)).toBe(false);
  });

  it('saves an automation with a folder, and refuses one whose folder is malformed', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const b64 = (t: string) => Buffer.from(t).toString('base64');
    const folder = {
      name: 'specs',
      mimeType: 'inode/directory',
      files: [
        { path: 'api.md', data: b64('# API') },
        { path: 'ui/screens.md', data: b64('# Screens') },
        { path: '.git/config', data: b64('[core]') },
      ],
    };
    const res = await put(conv.id, { ...valid, attachments: [folder] });
    expect(res.status).toBe(200);
    // The .git folder is left out, as the browser leaves it out.
    expect(((await res.json()) as ConversationSchedule).attachments).toEqual([
      { type: 'attachment', id: expect.any(String), name: 'specs', mimeType: 'inode/directory', size: 14, files: 2 },
    ]);
    const clash = { ...folder, name: 'other', files: [...folder.files, { path: 'API.md', data: b64('x') }] };
    expect((await put(conv.id, { ...valid, attachments: [clash] })).status).toBe(400);
    expect(store.get(conv.id)!.schedule!.attachments).toHaveLength(1);
    // No check folder is left behind.
    expect(readdirSync(join(root, 'data', 'attachments')).filter((n) => n.startsWith('check-'))).toEqual([]);
  });

  it('refuses a schedule that could never send, and one for a team that is not confirmed yet', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const bad = await put(conv.id, { ...valid, repeat: { kind: 'weekly', time: '09:00', days: [] } });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/at least one day/);
    expect((await put('missing', valid)).status).toBe(404);

    const res = await app.request(
      '/api/conversations',
      json('POST', { settings: { autoTeam: true, mode: 'roundtable', permission: 'read-only', cwd: project } }),
    );
    const auto = (await res.json()) as Conversation;
    const refused = await put(auto.id, valid);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toMatch(/Confirm the team/);
    expect((await put(auto.id, { ...valid, enabled: false })).status).toBe(200); // kept off until there is a team

    // Once it has a team, the current team takes the scheduled messages.
    store.get(auto.id)!.agents = [{ id: 'z', name: 'Zed', provider: 'claude', role: '' }];
    expect((await put(auto.id, valid)).status).toBe(200);
  });

  it('saves an automation that starts when new mail comes, for a mail account there is, and checks it on Check now', async () => {
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    const localStore = new Store(db);
    const orch = new Orchestrator(localStore, hub, settings);
    const checked: [string, boolean | undefined][] = [];
    // The stand-in check records the first thing it waits for.
    const scheduler = {
      check: async (id: string, force?: boolean) => {
        checked.push([id, force]);
        const conv = localStore.get(id)!;
        const s = conv.schedule!;
        const key = s.repeat.kind === 'event' ? triggerKey(s.repeat.triggers[0]!) : 'k';
        conv.schedule = {
          ...s,
          watches: [{ key, nextCheckAt: 1, checkedAt: 1, lastUid: 4, seen: ['standup@1'], files: { 'a.csv': '1:2' } }],
        };
        localStore.saveSchedule(conv);
      },
    };
    const local = createApp({
      auth: null,
      store: localStore,
      settings,
      hub,
      orchestrator: orch,
      providers: new ProviderService(settings),
      scheduler,
    });
    const req = (path: string, method: string, b: unknown) => local.request(path, json(method, b, { 'x-relay-lang': 'en' }));
    const conv = (await (
      await req('/api/conversations', 'POST', {
        agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }],
        settings: { mode: 'roundtable', permission: 'read-only', cwd: project },
      })
    ).json()) as Conversation;
    const watch = (account: string, extra: Record<string, unknown> = {}) => ({
      text: 'triage it',
      repeat: { kind: 'event', triggers: [{ source: 'mail', account, ...extra }] },
      timeZone: 'UTC',
    });
    const inboxKey = triggerKey({ source: 'mail', account: 'work', folder: 'INBOX' });
    const kept = { key: inboxKey, nextCheckAt: 1, checkedAt: 1, lastUid: 4 };
    // No such calendar: refused too; GitHub and files need nothing from Settings.
    const calendar = await req(`/api/conversations/${conv.id}/schedule`, 'PUT', {
      text: 'prepare',
      repeat: { kind: 'event', triggers: [{ source: 'calendar', account: 'home', minutes: 10 }] },
      timeZone: 'UTC',
    });
    expect(calendar.status).toBe(400);
    expect(((await calendar.json()) as { error: string }).error).toMatch(/calendar this automation checks is gone/);
    for (const trigger of [
      { source: 'github', repo: 'octo/app', on: 'pr' },
      { source: 'file', pattern: 'reports/*.csv' },
    ])
      expect(
        (
          await req(`/api/conversations/${conv.id}/schedule`, 'PUT', {
            text: 'go',
            repeat: { kind: 'event', triggers: [trigger] },
            timeZone: 'UTC',
          })
        ).status,
      ).toBe(200);
    // No such account: refused.
    const none = await req(`/api/conversations/${conv.id}/schedule`, 'PUT', watch('work'));
    expect(none.status).toBe(400);
    expect(((await none.json()) as { error: string }).error).toMatch(/mail account this automation checks is gone/);
    settings.connectors.saveMail('work', {
      name: 'Work',
      address: 'me@example.com',
      username: 'me@example.com',
      password: 'app-pass',
      imap: { host: '127.0.0.1', port: 1, security: 'none' },
      smtp: { host: '127.0.0.1', port: 2, security: 'none' },
    });
    // As a browser that knew only one thing to wait for sends it: answered with the list.
    const saved = (await (
      await req(`/api/conversations/${conv.id}/schedule`, 'PUT', {
        ...watch('work'),
        repeat: { kind: 'event', trigger: { source: 'mail', account: 'work' } },
      })
    ).json()) as ConversationSchedule;
    expect(saved).toMatchObject({
      repeat: { kind: 'event', triggers: [{ source: 'mail', account: 'work', folder: 'INBOX' }] },
      enabled: true,
    });
    expect(saved.repeat).not.toHaveProperty('trigger');
    expect(saved.nextRunAt).toBeUndefined();

    // Check now: the scheduler checks it (even off), and the answer is the schedule as it is then.
    const res = await req(`/api/conversations/${conv.id}/schedule/check`, 'POST', {});
    expect(res.status).toBe(200);
    const answered = ((await res.json()) as ConversationSchedule).watches![0]!;
    expect(answered).toMatchObject({ lastUid: 4 });
    expect(checked).toEqual([[conv.id, true]]);
    // What it saw of each event and file stays in the server: not in the answer, the conversation,
    // its `conversation` event, nor the schedule a save answers, though it is kept.
    expect(answered).not.toHaveProperty('seen');
    expect(answered).not.toHaveProperty('files');
    const got = (await (await local.request(`/api/conversations/${conv.id}`, { headers: HOST })).json()) as Conversation;
    expect(got.schedule!.watches).toEqual([kept]);
    const events: { type: string; schedule?: ConversationSchedule }[] = [];
    const unsubscribe = hub.subscribe(conv.id, (e) => events.push(e as (typeof events)[number]));
    const resaved = (await (await req(`/api/conversations/${conv.id}/schedule`, 'PUT', watch('work'))).json()) as ConversationSchedule;
    unsubscribe();
    expect(resaved.watches).toEqual([kept]);
    expect(events.find((e) => e.type === 'conversation')!.schedule!.watches).toEqual([kept]);
    expect(localStore.get(conv.id)!.schedule!.watches![0]).toMatchObject({ seen: ['standup@1'], files: { 'a.csv': '1:2' } });
    const list = (await (await local.request('/api/conversations', { headers: HOST })).json()) as { id: string; schedule?: unknown }[];
    expect(list.find((c) => c.id === conv.id)!.schedule).toEqual({
      enabled: true,
      triggers: [{ source: 'mail', account: 'work', folder: 'INBOX' }],
    });

    // Saved again with other conditions, it keeps its place; another folder, or turned on again, starts afresh.
    const same = (await (
      await req(`/api/conversations/${conv.id}/schedule`, 'PUT', watch('work', { from: 'bob' }))
    ).json()) as ConversationSchedule;
    expect(same.watches).toEqual([kept]);

    // Several things: each keeps its own while it stays (in any order), one added starts afresh, one removed goes.
    const csv = { source: 'file', pattern: 'reports/*.csv' };
    const several = (triggers: unknown[], extra: Record<string, unknown> = {}) =>
      req(`/api/conversations/${conv.id}/schedule`, 'PUT', {
        text: 'triage it',
        repeat: { kind: 'event', triggers },
        timeZone: 'UTC',
        ...extra,
      });
    const both = (await (await several([csv, { source: 'mail', account: 'work', from: 'bob' }])).json()) as ConversationSchedule;
    expect(both.repeat).toEqual({
      kind: 'event',
      triggers: [csv, { source: 'mail', account: 'work', folder: 'INBOX', from: 'bob' }],
    });
    expect(both.watches).toEqual([kept]);
    expect((await (await several([csv])).json()) as ConversationSchedule).not.toHaveProperty('watches');
    // Each mail account and calendar named is there, the same thing never twice, at most 5.
    const calendarToo = await several([
      { source: 'mail', account: 'work' },
      { source: 'calendar', account: 'home', minutes: 10 },
    ]);
    expect(calendarToo.status).toBe(400);
    expect(((await calendarToo.json()) as { error: string }).error).toMatch(/calendar this automation checks is gone/);
    expect(
      (
        await several([
          { source: 'mail', account: 'work' },
          { source: 'mail', account: 'gone', folder: 'Alerts' },
        ])
      ).status,
    ).toBe(400);
    expect(
      (
        await several(
          [
            { source: 'mail', account: 'work' },
            { source: 'mail', account: 'gone' },
          ],
          { enabled: false },
        )
      ).status,
    ).toBe(200);
    const twice = await several([csv, { ...csv, pattern: './reports/*.csv' }]);
    expect(twice.status).toBe(400);
    expect(((await twice.json()) as { error: string }).error).toMatch(/^Two of the things to wait for are the same/);
    const six = await several(Array.from({ length: 6 }, (_, i) => ({ source: 'file', pattern: `${i}/*.csv` })));
    expect(((await six.json()) as { error: string }).error).toBe('An automation waits for 1 to 5 things');
    const listed = (await (await local.request('/api/conversations', { headers: HOST })).json()) as { id: string; schedule?: unknown }[];
    expect(listed.find((c) => c.id === conv.id)!.schedule).toMatchObject({
      triggers: [
        { source: 'mail', account: 'work', folder: 'INBOX' },
        { source: 'mail', account: 'gone', folder: 'INBOX' },
      ],
    });
    // Check now checks every one (the scheduler is asked once, with force).
    checked.length = 0;
    await req(`/api/conversations/${conv.id}/schedule/check`, 'POST', {});
    expect(checked).toEqual([[conv.id, true]]);

    await req(`/api/conversations/${conv.id}/schedule`, 'PUT', watch('work'));
    await req(`/api/conversations/${conv.id}/schedule/check`, 'POST', {});
    const other = (await (
      await req(`/api/conversations/${conv.id}/schedule`, 'PUT', watch('work', { folder: 'Alerts' }))
    ).json()) as ConversationSchedule;
    expect(other.watches).toBeUndefined();
    // Turned off, it keeps its place (the same folder); turned on again, it starts afresh.
    await req(`/api/conversations/${conv.id}/schedule/check`, 'POST', {});
    const off = (await (
      await req(`/api/conversations/${conv.id}/schedule`, 'PUT', { ...watch('work', { folder: 'Alerts' }), enabled: false })
    ).json()) as ConversationSchedule;
    expect(off.watches).toEqual([{ ...kept, key: triggerKey({ source: 'mail', account: 'work', folder: 'Alerts' }) }]);
    const back = (await (
      await req(`/api/conversations/${conv.id}/schedule`, 'PUT', watch('work', { folder: 'Alerts' }))
    ).json()) as ConversationSchedule;
    expect(back.watches).toBeUndefined();

    // Its account removed in Settings: it can still be turned off, not on.
    expect((await req(`/api/conversations/${conv.id}/schedule`, 'PUT', { ...watch('gone'), enabled: false })).status).toBe(200);
    expect((await req(`/api/conversations/${conv.id}/schedule`, 'PUT', watch('gone'))).status).toBe(400);
    // New automation: refused for an account that is not there.
    const fresh = await req('/api/schedules', 'POST', {
      schedule: watch('gone'),
      settings: { mode: 'roundtable', permission: 'read-only', cwd: project },
    });
    expect(fresh.status).toBe(400);
    expect(((await fresh.json()) as { error: string }).error).toMatch(/mail account this automation checks is gone/);
    // Off, too: a new one names an account that is there.
    const freshOff = await req('/api/schedules', 'POST', {
      schedule: { ...watch('gone'), enabled: false },
      settings: { mode: 'roundtable', permission: 'read-only', cwd: project },
    });
    expect(freshOff.status).toBe(400);

    // An automation with times has nothing to check.
    await req(`/api/conversations/${conv.id}/schedule`, 'PUT', valid);
    expect((await req(`/api/conversations/${conv.id}/schedule/check`, 'POST', {})).status).toBe(409);
  });

  it('runs the schedule now: sent, then waiting while the team replies, then held back', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const run = () => app.request(`/api/conversations/${conv.id}/schedule/run`, json('POST', {}, { 'x-relay-lang': 'en' }));
    expect((await run()).status).toBe(404); // no schedule yet
    await put(conv.id, valid);

    const first = await run();
    expect(first.status).toBe(202);
    expect(await first.json()).toEqual({ ok: true, queued: false });
    expect(orchestrator.isRunning(conv.id)).toBe(true);
    expect(await (await run()).json()).toEqual({ ok: true, queued: true });
    const third = await run();
    expect(third.status).toBe(409);
    expect(((await third.json()) as { error: string }).error).toBe("The automation's previous message is still waiting to be delivered");

    const live = store.get(conv.id)!;
    expect(live.messages[0]).toMatchObject({ scheduled: true });
    expect(live.queue).toEqual([expect.objectContaining({ scheduled: true })]);
    expect(live.schedule!.lastResult).toBeUndefined(); // running it by hand leaves the schedule's record as it is
    orchestrator.stop(conv.id);
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
  });

  it("runs the schedule now after the user's Stop: their own click, which goes and ends the hold", async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const run = () => app.request(`/api/conversations/${conv.id}/schedule/run`, json('POST', {}, { 'x-relay-lang': 'en' }));
    await put(conv.id, valid);
    expect((await run()).status).toBe(202);
    expect(orchestrator.isRunning(conv.id)).toBe(true);
    orchestrator.stop(conv.id);
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
    expect(store.get(conv.id)!.heldByStop).toBe(true);
    // Not an automation acting on its own, which would wait: the user's click starts the run, and the chat is theirs.
    const again = await run();
    expect(again.status).toBe(202);
    expect(await again.json()).toEqual({ ok: true, queued: false });
    expect(orchestrator.isRunning(conv.id)).toBe(true);
    expect(store.get(conv.id)!.heldByStop).toBeUndefined();
    orchestrator.stop(conv.id);
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
  });

  it('keeps a goal and what the agents said of it while the goal stays the same, and starts afresh on a new one', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    // A run in flight stays the schedule's while it stays on with the same goal, and is no longer once it is switched
    // off, or given another goal (its record's `tracking`).
    await put(conv.id, { ...valid, goal: 'Ship' });
    const flight = (sourceId: string) => ({ sourceId, due: 1, attempt: 0, retries: true });
    const run = store.durable.createRun({ conversationId: conv.id, origin: 'schedule', checkpoint: { tracking: flight(conv.id) } });
    await put(conv.id, { ...valid, goal: 'Ship', text: 'other' });
    expect(store.durable.inFlight(run.id)).toEqual(flight(conv.id));
    await put(conv.id, { ...valid, goal: 'Ship', enabled: false });
    expect(store.durable.inFlight(run.id)).toBeUndefined();
    const regoaled = store.durable.createRun({ conversationId: conv.id, origin: 'schedule', checkpoint: { tracking: flight(conv.id) } });
    await put(conv.id, { ...valid, goal: 'Ship it' });
    expect(store.durable.inFlight(regoaled.id)).toBeUndefined();

    const tooLong = await put(conv.id, { ...valid, goal: 'x'.repeat(2001) });
    expect(tooLong.status).toBe(400);
    expect(((await tooLong.json()) as { error: string }).error).toBe('A goal can be at most 2000 characters');
    expect((await put(conv.id, { ...valid, goal: 42 })).status).toBe(400);

    const saved = (await (await put(conv.id, { ...valid, goal: '  CI passes  ' })).json()) as NonNullable<Conversation['schedule']>;
    expect(saved).toMatchObject({ goal: 'CI passes', tracking: { status: 'working', notes: [] } });
    const live = store.get(conv.id)!;
    live.schedule!.tracking = {
      status: 'done',
      notes: [{ at: 1, status: 'done', text: 'green', agent: 'Alice' }],
      retry: { due: 1, attempt: 1, at: 2 },
    };
    store.saveSchedule(live);

    // Saved again with the same goal and on: the notes stay, and the goal is worked on again.
    const again = (await (await put(conv.id, { ...valid, goal: 'CI passes' })).json()) as NonNullable<Conversation['schedule']>;
    expect(again.tracking).toEqual({ status: 'working', notes: [{ at: 1, status: 'done', text: 'green', agent: 'Alice' }] });
    const other = (await (await put(conv.id, { ...valid, goal: 'Docs build' })).json()) as NonNullable<Conversation['schedule']>;
    expect(other.tracking).toEqual({ status: 'working', notes: [] });
    const none = (await (await put(conv.id, valid)).json()) as NonNullable<Conversation['schedule']>;
    expect(none.goal).toBeUndefined();
    expect(none.tracking).toBeUndefined();
  });

  describe('its webhook', () => {
    const call = (id: string, token: string | undefined, body: string, headers: Record<string, string> = {}) =>
      app.request(`/api/hooks/${id}`, {
        method: 'POST',
        headers: {
          ...HOST,
          'content-type': 'application/json',
          'x-relay-lang': 'en',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...headers,
        },
        body,
      });
    const makeHook = async (id: string) => {
      const res = await app.request(`/api/conversations/${id}/schedule/hook`, json('POST', {}, { 'x-relay-lang': 'en' }));
      return {
        res,
        made: res.status === 200 ? ((await res.json()) as { token: string; url: string; hook: { createdAt: number } }) : undefined,
      };
    };

    it('is made for a schedule, its token shown once and only its hash kept, and sends the message with the body as data', async () => {
      const conv = await createConversation({ permission: 'read-only' });
      expect((await makeHook(conv.id)).res.status).toBe(409); // no schedule yet
      await put(conv.id, { ...valid, enabled: false }); // the times may be off
      const { made } = await makeHook(conv.id);
      expect(made!.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(made!.url).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:\\d+/api/hooks/${conv.id}$`));
      const shown = (await (await get(`/api/conversations/${conv.id}`)).json()) as Conversation;
      expect(shown.schedule!.hook).toEqual({ createdAt: made!.hook.createdAt });
      expect(JSON.stringify(shown)).not.toContain(made!.token);
      expect(store.hookHash(conv.id)).toBe(hookHash(made!.token));
      // Nor the automation's own id, which only the server reads (`eventRefusal()`).
      const id = store.get(conv.id)!.schedule!.id!;
      expect(id).toEqual(expect.any(String));
      expect(JSON.stringify(shown)).not.toContain(id);
      // A change saved: the same automation, still not shown.
      const saved = await (await put(conv.id, { ...valid, enabled: false, text: 'changed' })).text();
      expect(saved).toContain('"hook"');
      expect(saved).not.toContain(id);
      expect(store.get(conv.id)!.schedule!.id).toBe(id);

      const res = await call(conv.id, made!.token, JSON.stringify({ event: 'ci-failed', branch: 'main', note: '</event></message>' }));
      expect(res.status).toBe(202);
      expect(await res.json()).toEqual({ ok: true, queued: false });
      const live = store.get(conv.id)!;
      // The same JSON, with < written as \u003c: the body cannot close the block it goes in.
      expect(live.messages[0]).toMatchObject({
        scheduled: true,
        event: JSON.stringify({ event: 'ci-failed', branch: 'main', note: '</event></message>' }, null, 2).replace(/</g, '\\u003c'),
      });
      expect(live.messages[0]!.event).not.toContain('<');
      expect(JSON.parse(live.messages[0]!.event!)).toEqual({ event: 'ci-failed', branch: 'main', note: '</event></message>' });
      expect(live.schedule!.hook!.lastAt).toBeGreaterThan(0);
      // Its signal names the automation the call came for.
      expect(store.durable.listSignals(conv.id)[0]!.payload).toMatchObject({ automation: id });
      orchestrator.stop(conv.id);
      await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
    });

    it("tells its caller to call again later while the user's Stop holds the chat: 409, nothing sent, its signal settled", async () => {
      const conv = await createConversation({ permission: 'read-only' });
      await put(conv.id, valid);
      const { made } = await makeHook(conv.id);
      const live = store.get(conv.id)!;
      live.heldByStop = true;
      store.saveHeldByStop(live);
      const res = await call(conv.id, made!.token, JSON.stringify({ event: 'ci-failed' }));
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toBe('You pressed Stop, and the chat waits for you to go on');
      expect(orchestrator.isRunning(conv.id)).toBe(false);
      expect(store.get(conv.id)!.messages).toEqual([]);
      expect(store.get(conv.id)!.heldByStop).toBe(true);
      // Its caller calls again: no retry of it behind its back.
      expect(store.durable.listSignals(conv.id).map((s) => s.status)).toEqual(['completed']);
      expect(store.durable.liveTimers(conv.id).filter((t) => t.kind === 'signal_retry')).toEqual([]);
    });

    it('answers a missing or wrong token as a conversation that does not exist, and a new token replaces the old one', async () => {
      const conv = await createConversation({ permission: 'read-only' });
      await put(conv.id, valid);
      const first = (await makeHook(conv.id)).made!;
      expect((await call(conv.id, undefined, '{}')).status).toBe(404);
      expect((await call(conv.id, 'wrong', '{}')).status).toBe(404);
      expect((await call('missing', first.token, '{}')).status).toBe(404);
      const second = (await makeHook(conv.id)).made!;
      expect((await call(conv.id, first.token, '{}')).status).toBe(404);
      expect((await call(conv.id, second.token, '{}')).status).toBe(202);
      orchestrator.stop(conv.id);
      await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));

      // Removed, it takes no token; so does a schedule deleted with it.
      expect((await app.request(`/api/conversations/${conv.id}/schedule/hook`, json('DELETE', {}))).status).toBe(200);
      expect(store.hookHash(conv.id)).toBeUndefined();
      expect((await call(conv.id, second.token, '{}')).status).toBe(404);
      const third = (await makeHook(conv.id)).made!;
      await app.request(`/api/conversations/${conv.id}/schedule`, json('DELETE', {}));
      expect(store.hookHash(conv.id)).toBeUndefined();
      expect((await call(conv.id, third.token, '{}')).status).toBe(404);
    });

    it('takes one call every 10 seconds, JSON of at most 20 KB, and keeps the usual checks', async () => {
      const conv = await createConversation({ permission: 'read-only' });
      await put(conv.id, valid);
      const { token } = (await makeHook(conv.id)).made!;
      expect((await call(conv.id, token, 'not json')).status).toBe(400);
      expect((await call(conv.id, token, JSON.stringify({ x: 'y'.repeat(20_001) }))).status).toBe(413);
      expect((await call(conv.id, token, '{}', { 'content-type': 'text/plain' })).status).toBe(415);
      expect((await call(conv.id, token, '{}', { host: 'evil.test' })).status).toBe(403);
      expect((await call(conv.id, token, '{}', { origin: 'https://evil.test' })).status).toBe(403);
      // A body that says it is too large is refused before it is read.
      expect((await call(conv.id, token, '{}', { 'content-length': '20001' })).status).toBe(413);
      expect((await call(conv.id, token, '')).status).toBe(202); // an empty body is an empty event
      const soon = await call(conv.id, token, '{}');
      expect(soon.status).toBe(429);
      expect(((await soon.json()) as { error: string }).error).toBe('This webhook can be called at most once every 10 seconds');
      orchestrator.stop(conv.id);
      await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
    });

    it('refuses once the goal it tracks is reached and the schedule is off', async () => {
      const conv = await createConversation({ permission: 'read-only' });
      await put(conv.id, { ...valid, goal: 'CI passes' });
      const { token } = (await makeHook(conv.id)).made!;
      const live = store.get(conv.id)!;
      live.schedule = { ...live.schedule!, enabled: false, tracking: { status: 'done', notes: [] } };
      store.saveSchedule(live);
      const res = await call(conv.id, token, '{}');
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toMatch(/goal this automation tracks is reached/);
    });
  });

  it('refuses a schedule while the team design waits for confirmation', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const live = store.get(conv.id)!;
    live.messages.push({
      id: 'plan',
      author: { kind: 'system' },
      createdAt: 1,
      parts: [],
      status: 'done',
      plan: { status: 'ready', lead: { provider: 'claude' }, source: 'template', name: 'x', agents: [], awaitingConfirmation: true },
    });
    expect((await put(conv.id, valid)).status).toBe(409);
  });

  it("keeps how it went last time across a save, and an interval's cadence while its times stay the same", async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const every6 = { ...valid, repeat: { kind: 'interval', hours: 6 } };
    const first = (await (await put(conv.id, every6)).json()) as NonNullable<Conversation['schedule']>;
    const live = store.get(conv.id)!;
    Object.assign(live.schedule!, { lastRunAt: 5, lastResult: 'failed', lastError: 'boom' });

    const renamed = (await (await put(conv.id, { ...every6, text: 'another message' })).json()) as NonNullable<Conversation['schedule']>;
    expect(renamed).toMatchObject({ text: 'another message', updatedAt: first.updatedAt, nextRunAt: first.nextRunAt });
    expect(renamed).toMatchObject({ lastRunAt: 5, lastResult: 'failed', lastError: 'boom' });

    await new Promise((r) => setTimeout(r, 5));
    const retimed = (await (await put(conv.id, { ...every6, repeat: { kind: 'interval', hours: 2 } })).json()) as NonNullable<
      Conversation['schedule']
    >;
    expect(retimed.updatedAt).toBeGreaterThan(first.updatedAt); // new times: a new cadence
    expect(retimed.nextRunAt).toBe(retimed.updatedAt + 2 * HOUR);
  });

  it('opens a new chat each time when asked, says which one "Run now" opened, and keeps the last one across a save', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const run = () => app.request(`/api/conversations/${conv.id}/schedule/run`, json('POST', {}, { 'x-relay-lang': 'en' }));
    const saved = (await (await put(conv.id, { ...valid, newChat: true })).json()) as NonNullable<Conversation['schedule']>;
    expect(saved.newChat).toBe(true);
    expect(((await (await get(`/api/conversations/${conv.id}`)).json()) as Conversation).schedule!.newChat).toBe(true);

    const res = await run();
    expect(res.status).toBe(202);
    const sent = (await res.json()) as { ok: true; queued: boolean; chatId: string };
    expect(sent).toEqual({ ok: true, queued: false, chatId: expect.any(String) });
    expect(sent.chatId).not.toBe(conv.id);
    expect(orchestrator.isRunning(sent.chatId)).toBe(true);
    expect(orchestrator.isRunning(conv.id)).toBe(false);
    const list = (await (await get('/api/conversations')).json()) as { id: string }[];
    expect(list.map((c) => c.id)).toContain(sent.chatId);
    const chat = (await (await get(`/api/conversations/${sent.chatId}`)).json()) as Conversation;
    expect(chat.messages.map((m) => m.author.kind)).toEqual(['system', 'user', 'agent']);
    expect(chat.messages[1]).toMatchObject({ scheduled: true });
    // Its team is busy in the new chat only: "Run now" opens another one.
    const second = (await (await run()).json()) as { chatId: string };
    expect(second.chatId).not.toBe(sent.chatId);

    Object.assign(store.get(conv.id)!.schedule!, { lastRunAt: 5, lastResult: 'sent', lastChatId: sent.chatId });
    const again = (await (await put(conv.id, { ...valid, text: 'another message' })).json()) as NonNullable<Conversation['schedule']>;
    expect(again).toMatchObject({ newChat: false, lastResult: 'sent', lastChatId: sent.chatId });
    for (const id of [sent.chatId, second.chatId]) {
      orchestrator.stop(id);
      await vi.waitFor(() => expect(orchestrator.isRunning(id)).toBe(false));
    }
  });

  it('creates a schedule in a chat of its own, whose lead agent designs its team now and nothing else runs', async () => {
    const create = (b: Record<string, unknown>) => app.request('/api/schedules', json('POST', b, { 'x-relay-lang': 'en' }));
    const res = await create({
      settings: { permission: 'read-only', cwd: project },
      schedule: { ...valid, text: 'Weekly report\nwith numbers', newChat: true },
    });
    expect(res.status).toBe(200);
    const conv = (await res.json()) as Conversation;
    expect(conv.title).toBe('Weekly report');
    expect(conv.agents).toEqual([]);
    expect(conv.settings).toMatchObject({ autoTeam: true, permission: 'read-only', cwd: project });
    expect(conv.schedule).toMatchObject({
      text: 'Weekly report\nwith numbers',
      enabled: true,
      newChat: true,
      lang: 'en',
      nextRunAt: expect.any(Number),
    });
    const live = store.get(conv.id)!;
    expect(orchestrator.isRunning(conv.id)).toBe(true); // the lead agent designs the team
    expect(live.messages.map((m) => m.author.kind)).toEqual(['system', 'system']);
    expect(live.messages[0]!.parts).toEqual([{ type: 'text', text: expect.stringMatching(/^Automation created\./) }]);
    expect(live.messages[1]!.plan).toMatchObject({ status: 'planning' });
    expect(live.messages.some((m) => m.author.kind === 'user')).toBe(false);

    const design = () => app.request(`/api/conversations/${conv.id}/schedule/design`, json('POST', {}, { 'x-relay-lang': 'en' }));
    expect((await design()).status).toBe(409); // designing already
    orchestrator.stop(conv.id);
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
    // A design that was stopped can be asked for again.
    expect((await design()).status).toBe(202);
    expect(orchestrator.isRunning(conv.id)).toBe(true);
    orchestrator.stop(conv.id);
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));

    const titled = (await (
      await create({ title: ' Reports ', settings: { cwd: project, leadReview: true }, schedule: valid })
    ).json()) as Conversation;
    expect(titled.title).toBe('Reports');
    // Lead review, as the New schedule page asked.
    expect(titled.settings.leadReview).toBe(true);
    orchestrator.stop(titled.id);
    await vi.waitFor(() => expect(orchestrator.isRunning(titled.id)).toBe(false));
  });

  it('creates its webhook with it when asked (New automation\'s "Create a webhook too"), the token in the answer this once', async () => {
    const create = (b: Record<string, unknown>) => app.request('/api/schedules', json('POST', b, { 'x-relay-lang': 'en' }));
    const plain = (await (await create({ settings: { cwd: project }, schedule: valid })).json()) as Conversation & { newHook?: unknown };
    expect(plain.newHook).toBeUndefined();
    expect(plain.schedule!.hook).toBeUndefined();
    // Only a real `true` makes one: a string or a number does not.
    for (const hook of ['true', 1]) {
      const other = (await (await create({ settings: { cwd: project }, schedule: valid, hook })).json()) as Conversation & {
        newHook?: unknown;
      };
      expect(other.newHook).toBeUndefined();
      expect(other.schedule!.hook).toBeUndefined();
      orchestrator.stop(other.id);
      await vi.waitFor(() => expect(orchestrator.isRunning(other.id)).toBe(false));
    }
    const res = await create({ settings: { cwd: project }, schedule: { ...valid, manual: true }, hook: true });
    expect(res.status).toBe(200);
    const conv = (await res.json()) as Conversation & {
      newHook?: { token: string; url: string; hook: { createdAt: number }; platform: string };
    };
    expect(conv.newHook!.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(conv.newHook!.url).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:\\d+/api/hooks/${conv.id}$`));
    expect(conv.newHook!.platform).toBe(process.platform);
    expect(conv.schedule!.hook).toEqual({ createdAt: conv.newHook!.hook.createdAt });
    // Only its hash is kept; the conversation shown again has no token.
    expect(store.hookHash(conv.id)).toBe(hookHash(conv.newHook!.token));
    expect(JSON.stringify(await (await get(`/api/conversations/${conv.id}`)).json())).not.toContain(conv.newHook!.token);
    for (const id of [plain.id, conv.id]) {
      orchestrator.stop(id);
      await vi.waitFor(() => expect(orchestrator.isRunning(id)).toBe(false));
    }
    // A program's call with that token is taken (a wrong one is a conversation that does not exist); it
    // sends nothing before the team is confirmed.
    const call = (token: string) =>
      app.request(`/api/hooks/${conv.id}`, {
        method: 'POST',
        headers: { ...HOST, 'content-type': 'application/json', 'x-relay-lang': 'en', authorization: `Bearer ${token}` },
        body: '{}',
      });
    expect((await call('wrong')).status).toBe(404);
    const taken = await call(conv.newHook!.token);
    expect(taken.status).toBe(409);
    expect(((await taken.json()) as { error: string }).error).not.toMatch(/No such/i);
    expect(store.get(conv.id)!.schedule!.hook!.lastAt).toBeGreaterThan(0);
  });

  it("answers a webhook's call whose automation is removed while it is sent, settling its event in the language it came in", async () => {
    const create = (b: Record<string, unknown>) => app.request('/api/schedules', json('POST', b, { 'x-relay-lang': 'en' }));
    const conv = (await (
      await create({ settings: { cwd: project }, schedule: { ...valid, manual: true }, hook: true })
    ).json()) as Conversation & {
      newHook: { token: string };
    };
    orchestrator.stop(conv.id);
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
    const send = vi.spyOn(orchestrator, 'sendScheduled').mockImplementationOnce(async (id) => {
      const c = store.get(id)!;
      c.schedule = undefined;
      store.saveSchedule(c);
      return { result: 'busy', reason: 'busy' };
    });
    const res = await app.request(`/api/hooks/${conv.id}`, {
      method: 'POST',
      headers: { ...HOST, 'content-type': 'application/json', 'x-relay-lang': 'en', authorization: `Bearer ${conv.newHook.token}` },
      body: '{}',
    });
    expect(send).toHaveBeenCalledOnce();
    expect(res.status).toBe(409);
    expect(store.durable.listSignals(conv.id)).toEqual([expect.objectContaining({ kind: 'webhook', status: 'completed' })]);
  });

  it("sorts a new schedule's chat into the user's groups by its message, and creates nothing while the server stops", async () => {
    const create = (b: Record<string, unknown>) => app.request('/api/schedules', json('POST', b, { 'x-relay-lang': 'en' }));
    await app.request('/api/groups', json('POST', { name: 'Reports' }));
    const conv = (await (await create({ settings: { cwd: project }, schedule: valid })).json()) as Conversation;
    expect(orchestrator.isSorting(conv.id)).toBe(true);
    await orchestrator.deleteConversation(conv.id); // stops the design and the sorting
    expect(orchestrator.isSorting(conv.id)).toBe(false);
    expect(orchestrator.isRunning(conv.id)).toBe(false);

    orchestrator.stopAll();
    expect((await create({ settings: { cwd: project }, schedule: valid })).status).toBe(503);
    expect(store.list(() => false)).toEqual([]);
  });

  it('creates no schedule that could never send, nor a working directory it was not asked to', async () => {
    const create = (b: Record<string, unknown>) => app.request('/api/schedules', json('POST', b, { 'x-relay-lang': 'en' }));
    const dir = join(project, 'brand', 'new');
    const bad = await create({ settings: { cwd: dir }, createCwd: true, schedule: { ...valid, text: ' ' } });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/Type the message/);
    expect(existsSync(dir)).toBe(false); // checked before anything is created
    expect((await create({ settings: { cwd: dir }, schedule: valid })).status).toBe(404);
    expect(existsSync(dir)).toBe(false);
    expect(store.list(() => false)).toEqual([]);

    const made = await create({ settings: { cwd: dir }, createCwd: true, schedule: valid });
    expect(made.status).toBe(200);
    expect(statSync(dir).isDirectory()).toBe(true);
    const id = ((await made.json()) as Conversation).id;
    orchestrator.stop(id);
    await vi.waitFor(() => expect(orchestrator.isRunning(id)).toBe(false));
    expect((await app.request('/api/conversations/missing/schedule/design', json('POST', {}))).status).toBe(404);
  });

  it('runs a switched-off schedule now, and says why when the conversation is busy', async () => {
    const conv = await createConversation({ permission: 'read-only' });
    const run = () => app.request(`/api/conversations/${conv.id}/schedule/run`, json('POST', {}, { 'x-relay-lang': 'en' }));
    await put(conv.id, { ...valid, enabled: false });
    let release!: () => void;
    const held = orchestrator.exclusive(conv.id, 'busy', () => new Promise<void>((r) => (release = r)));
    const busy = await run();
    expect(busy.status).toBe(409);
    expect(((await busy.json()) as { error: string }).error).toBe('The conversation is busy with a settings change or an apply');
    release();
    await held;
    expect((await run()).status).toBe(202);
    orchestrator.stop(conv.id);
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
  });
});

describe('sharing conversations', () => {
  const ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const link = (id = ID) => ({ id, url: shareLinkUrl('me', id), gistUrl: `https://gist.github.com/me/${id}` });

  type Upload = { name: string; data: Buffer };
  type Link = ReturnType<typeof link> & { filesGist?: string };
  const FILES = 'f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff';
  function shareApp(gists: {
    create?: (html: string, description: string, files?: Upload[], onFilesGist?: (gist: Link) => void) => Promise<Link>;
    remove?: (id: string) => Promise<void>;
  }) {
    const s = new SettingsStore(openDatabase(':memory:'));
    const never = async () => {
      throw new Error('should not be called');
    };
    return createApp({
      auth: null,
      store,
      settings: s,
      hub: new Hub(),
      orchestrator,
      providers: new ProviderService(s),
      gists: { create: gists.create ?? never, remove: gists.remove ?? never },
    });
  }

  it('opens, observes and cancels a Teams device sign-in without a publisher registration', async () => {
    const s = new SettingsStore(openDatabase(':memory:'));
    let state: import('../src/shared/types').TeamsConnection = { status: 'missing-module' };
    const teams = {
      status: async () => state,
      install: async () => (state = { status: 'installing' }),
      connect: async () => (state = { status: 'signing-in', code: 'ABC123' }),
      connectPosting: async () => (state = { status: 'connected', account: 'sender', posting: { status: 'signing-in' } }),
      disconnectPosting: () => {
        state = { status: 'connected', account: 'sender' };
      },
      disconnect: () => {
        state = { status: 'signed-out' };
      },
    };
    const own = createApp({ auth: null, store, settings: s, hub: new Hub(), orchestrator, providers: new ProviderService(s), teams });
    const request = async (path = '', method = 'GET') => {
      const res = await own.request('/api/apps/teams' + path, {
        method,
        headers: { ...HOST, 'content-type': 'application/json' },
        body: method === 'POST' ? '{}' : undefined,
      });
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(await request()).toEqual({ status: 'missing-module' });
    expect(await request('/install', 'POST')).toEqual({ status: 'installing' });
    expect(await request('/signin', 'POST')).toEqual({ status: 'signing-in', code: 'ABC123' });
    expect(await request()).toEqual({ status: 'signing-in', code: 'ABC123' });
    state = { status: 'connected', account: 'sender' };
    expect(await request('/posting', 'POST')).toEqual({ status: 'connected', account: 'sender', posting: { status: 'signing-in' } });
    expect(await request('/posting', 'DELETE')).toEqual({ status: 'connected', account: 'sender' });
    expect(await request('/signin', 'DELETE')).toEqual({ status: 'signed-out' });
  });
  it('installs only the requested common-app prerequisite through an explicit authenticated write', async () => {
    const { AppDependencies } = await import('../src/server/appDependencies');
    const installed = new Set<string>();
    const dep = (name: string) => ({
      available: () => installed.has(name),
      plan: () => ({
        install: async () => {
          installed.add(name);
        },
      }),
    });
    const docker = {
      ...dep('docker'),
      probe: async () => ({ state: installed.has('docker') ? ('unavailable' as const) : ('missing' as const) }),
    };
    const appDependencies = new AppDependencies({ github: dep('github'), browser: dep('browser'), cua: dep('cua') }, docker);
    const s = new SettingsStore(openDatabase(':memory:'));
    const own = createApp({
      auth: null,
      store,
      settings: s,
      hub: new Hub(),
      orchestrator,
      providers: new ProviderService(s),
      appDependencies,
    });
    for (const name of ['github', 'browser', 'cua']) {
      const path = '/api/apps/' + name + '/install';
      expect(await (await own.request(path, { headers: HOST })).json()).toMatchObject({ available: false, canInstall: true });
      expect(installed.has(name)).toBe(false);
      const bad = await own.request(path, { method: 'POST', headers: { ...HOST, origin: 'https://unrelated.example' } });
      expect(bad.ok).toBe(false);
      expect(installed.has(name)).toBe(false);
      const accepted = await own.request(path, { method: 'POST', headers: { ...HOST, 'content-type': 'application/json' }, body: '{}' });
      expect(accepted.ok).toBe(true);
      expect(await (await own.request(path, { headers: HOST })).json()).toMatchObject({ available: true, job: { state: 'success' } });
    }
    const dockerPath = '/api/apps/docker/install';
    expect(await (await own.request(dockerPath, { headers: HOST })).json()).toMatchObject({
      available: false,
      canInstall: true,
      state: 'missing',
    });
    const rejected = await own.request(dockerPath, { method: 'POST', headers: { ...HOST, origin: 'https://unrelated.example' } });
    expect(rejected.ok).toBe(false);
    expect(installed.has('docker')).toBe(false);
    const accepted = await own.request(dockerPath, {
      method: 'POST',
      headers: { ...HOST, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(accepted.ok).toBe(true);
    expect(await (await own.request(dockerPath, { headers: HOST })).json()).toMatchObject({
      available: false,
      canInstall: false,
      state: 'unavailable',
      job: { state: 'success' },
    });
    expect(
      (
        await own.request('/api/apps/arbitrary/install', {
          method: 'POST',
          headers: { ...HOST, 'content-type': 'application/json' },
          body: '{}',
        })
      ).status,
    ).toBe(404);
  });
  it("runs gh's own sign-in for sharing when the dialog asks, shows it, and stops it", async () => {
    const view = (state: CliLoginView['state']): CliLoginView => ({
      id: 'l1',
      state,
      startedAt: 1,
      output: '! First copy your one-time code: ABCD-1234',
      urls: ['https://github.com/login/device'],
      codes: ['ABCD-1234'],
      wantsInput: false,
    });
    let current: CliLoginView | null = null;
    const calls: string[] = [];
    const s = new SettingsStore(openDatabase(':memory:'));
    const ghLogin = {
      start: () => {
        calls.push('start');
        return (current = view('running'));
      },
      view: () => current,
      cancel: () => {
        calls.push('cancel');
        current = current && view('cancelled');
      },
    };
    const own = createApp({ auth: null, store, settings: s, hub: new Hub(), orchestrator, providers: new ProviderService(s), ghLogin });
    const json = { ...HOST, 'content-type': 'application/json' };
    expect(await (await own.request('/api/gh/login', { headers: HOST })).json()).toBeNull();
    expect(await (await own.request('/api/gh/login', { method: 'POST', headers: json, body: '{}' })).json()).toMatchObject({
      state: 'running',
      codes: ['ABCD-1234'],
    });
    expect(await (await own.request('/api/gh/login', { headers: HOST })).json()).toMatchObject({
      state: 'running',
      urls: ['https://github.com/login/device'],
    });
    expect((await own.request('/api/gh/login', { method: 'DELETE', headers: json })).status).toBe(200);
    expect(await (await own.request('/api/gh/login', { headers: HOST })).json()).toMatchObject({ state: 'cancelled' });
    // Like any write, only from Harness Relay's own pages (the middleware's Host and content-type checks).
    expect(
      (
        await own.request('/api/gh/login', {
          method: 'POST',
          headers: { host: 'evil.example', 'content-type': 'application/json' },
          body: '{}',
        })
      ).status,
    ).toBe(403);
    expect(
      (await own.request('/api/gh/login', { method: 'POST', headers: { ...HOST, 'content-type': 'text/plain' }, body: '{}' })).status,
    ).toBe(415);
    expect(calls).toEqual(['start', 'cancel']);
  });

  it("puts the page on the web, described by the conversation's title, and lists it", async () => {
    const conv = await createConversation();
    const calls: [string, string][] = [];
    const own = shareApp({
      create: async (html, description) => {
        calls.push([html, description]);
        return link();
      },
    });
    const res = await own.request(`/api/conversations/${conv.id}/share`, json('POST', { html: '<!doctype html><p>hi</p>' }));
    expect(res.status).toBe(200);
    const shared = await res.json();
    expect(shared).toMatchObject({ ...link(), conversationId: conv.id, title: conv.title });
    expect(shared.upTo).toBeUndefined();
    expect(calls).toEqual([['<!doctype html><p>hi</p>', `${conv.title} · Harness Relay`]]);
    expect(await (await own.request('/api/shares', { headers: HOST })).json()).toEqual([shared]);
  });

  it('records the agent reply a page ends with', async () => {
    const conv = await createConversation();
    const agentId = conv.agents[0]!.id;
    const cached = store.get(conv.id)!;
    cached.messages.push({
      id: 'r1',
      author: { kind: 'agent', agentId },
      agentName: 'Alice',
      createdAt: 1,
      parts: [{ type: 'text', text: 'hi' }],
      status: 'done',
    });
    const own = shareApp({ create: async () => link() });
    const res = await own.request(`/api/conversations/${conv.id}/share`, json('POST', { html: '<p>hi</p>', upTo: 'r1' }));
    expect((await res.json()).upTo).toEqual({ messageId: 'r1', agentName: 'Alice' });
  });

  it('records no reply for an upTo that is not an agent reply of the conversation', async () => {
    const conv = await createConversation();
    store
      .get(conv.id)!
      .messages.push({ id: 'u1', author: { kind: 'user' }, createdAt: 1, parts: [{ type: 'text', text: 'hi' }], status: 'done' });
    let n = 0;
    const own = shareApp({ create: async () => link((++n).toString(16).padStart(32, '0')) });
    for (const upTo of ['u1', 'missing', 42]) {
      const res = await own.request(`/api/conversations/${conv.id}/share`, json('POST', { html: '<p>hi</p>', upTo }));
      expect(res.status).toBe(200);
      expect((await res.json()).upTo, String(upTo)).toBeUndefined();
    }
  });

  it('refuses an empty page, one over the 10 MB a shared page can hold, and an unknown conversation', async () => {
    const conv = await createConversation();
    const own = shareApp({});
    const send = (id: string, body: unknown) => own.request(`/api/conversations/${id}/share`, json('POST', body));
    expect((await send(conv.id, { html: '  ' })).status).toBe(400);
    expect((await send(conv.id, { html: 42 })).status).toBe(400);
    // The raw file the viewer reads is whole up to 10 MB; counted in UTF-8 bytes (é is two).
    expect(SHARE_MAX_BYTES).toBe(10_000_000);
    const big = await send(conv.id, { html: 'é'.repeat(SHARE_MAX_BYTES / 2 + 1) });
    expect(big.status).toBe(413);
    // Rounded up: 2 bytes over reads 10.1 MB, never "10.0 MB, over the 10 MB".
    expect((await big.json()).error).toBe('這個分享頁有 10.1 MB，超過分享頁能放的 10 MB。請改成分享到比較前面的某則回覆。');
    expect((await send('missing', { html: '<p>hi</p>' })).status).toBe(404);
    expect(store.listShares()).toEqual([]);
  });

  it("reports gh's trouble to the user, with the code the UI explains, and records nothing", async () => {
    const conv = await createConversation();
    const own = shareApp({
      create: async () => {
        throw new ShareError('GitHub CLI (gh) is not signed in.', 'gh-signed-out');
      },
    });
    const res = await own.request(`/api/conversations/${conv.id}/share`, json('POST', { html: '<p>hi</p>' }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'GitHub CLI (gh) is not signed in.', code: 'gh-signed-out' });
    const other = shareApp({
      create: async () => {
        throw new ShareError('Could not create the gist: HTTP 500');
      },
    });
    const failed = await other.request(`/api/conversations/${conv.id}/share`, json('POST', { html: '<p>hi</p>' }));
    expect(await failed.json()).toEqual({ error: 'Could not create the gist: HTTP 500' });
    expect(store.listShares()).toEqual([]);
  });

  it('deletes the gist, then forgets the share', async () => {
    const conv = await createConversation();
    const removed: string[] = [];
    const own = shareApp({ create: async () => link(), remove: async (id) => void removed.push(id) });
    await own.request(`/api/conversations/${conv.id}/share`, json('POST', { html: '<p>hi</p>' }));
    const res = await own.request(`/api/shares/${ID}`, { method: 'DELETE', headers: { ...HOST, 'content-type': 'application/json' } });
    expect(res.status).toBe(200);
    expect(removed).toEqual([ID]);
    expect(store.listShares()).toEqual([]);
  });

  it('keeps a share whose gist could not be deleted, and knows only its own', async () => {
    const conv = await createConversation();
    const own = shareApp({
      create: async () => link(),
      remove: async () => {
        throw new ShareError('Could not delete the gist: HTTP 500');
      },
    });
    await own.request(`/api/conversations/${conv.id}/share`, json('POST', { html: '<p>hi</p>' }));
    const del = (id: string) =>
      own.request(`/api/shares/${id}`, { method: 'DELETE', headers: { ...HOST, 'content-type': 'application/json' } });
    expect((await del(ID)).status).toBe(502);
    expect(store.listShares().map((s) => s.id)).toEqual([ID]);
    expect((await del('ffffffffffffffffffffffff')).status).toBe(404);
    expect((await del('--help')).status).toBe(404);
  });

  /** A file of `size` bytes that takes no room on disk (none of the share routes should read it). */
  const sparse = (path: string, size: number) => {
    writeFileSync(path, '');
    truncateSync(path, size);
  };
  /** The bytes of a PNG's start, and two NULs: a file no gist made through GitHub's API could hold. */
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

  /** A conversation whose replies r1–r3 link to files in its folder: text, binary, empty, too large… */
  async function withFiles(): Promise<Conversation> {
    const conv = await createConversation({ permission: 'read-only' });
    const live = store.get(conv.id)!;
    const agentId = live.agents[0]!.id;
    for (const id of ['r1', 'r2', 'r3']) {
      live.messages.push({
        id,
        author: { kind: 'agent', agentId },
        agentName: 'Alice',
        createdAt: 1,
        parts: [{ type: 'text', text: id }],
        status: 'done',
      });
    }
    mkdirSync(join(project, 'out'), { recursive: true });
    mkdirSync(join(project, 'docs'), { recursive: true });
    mkdirSync(join(project, '.git'), { recursive: true });
    writeFileSync(join(project, 'out', 'report.md'), '# Report\n');
    writeFileSync(join(project, 'docs', 'report.md'), '# Other report\n');
    writeFileSync(join(project, 'out', 'data.csv'), 'a,b\n');
    writeFileSync(join(project, 'out', 'chart.png'), PNG);
    writeFileSync(join(project, 'out', 'empty.txt'), '  \n');
    sparse(join(project, 'out', 'big.log'), SHARE_FILE_MAX_BYTES + 1);
    writeFileSync(join(project, '.git', 'config'), 'secret');
    writeFileSync(join(root, `outside-${n}.md`), 'outside');
    return conv;
  }
  const ref = (messageId: string, path: string) => ({ messageId, path });
  const fileLink = (i: number, text = 'file') => `<a class="file-link" href="${shareFileHref(i)}">${text}</a>`;

  it('lists the files the shared replies link to, each once, with why one cannot go along', async () => {
    const conv = await withFiles();
    const refs = [
      ref('r1', 'out/report.md'),
      ref('r2', './out/report.md'), // the same file, from another reply
      ref('r1', 'out/data.csv'),
      ref('r1', 'out/chart.png'),
      ref('r1', 'out/empty.txt'),
      ref('r1', 'out/big.log'),
      ref('r1', '.git/config'),
      ref('r1', `../outside-${n}.md`),
      ref('r1', join(root, `outside-${n}.md`)),
      ref('r1', 'out/missing.md'),
      ref('r1', 'out'),
      ref('r3', 'out/data.csv'), // after the reply the share ends with
      ref('nope', 'out/data.csv'),
      ref('r1', 'out/alias.md'), // a link to out/report.md
    ];
    symlinkSync(join(project, 'out', 'report.md'), join(project, 'out', 'alias.md'));
    const res = await app.request(`/api/conversations/${conv.id}/share/files`, json('POST', { files: refs, upTo: 'r2' }));
    expect(res.status).toBe(200);
    const { files } = (await res.json()) as { files: ShareFileInfo[] };
    expect(files).toEqual([
      { name: 'report.md', path: 'out/report.md', size: 9, refs: [0, 1, 13] },
      { name: 'data.csv', path: 'out/data.csv', size: 4, refs: [2] },
      // Any kind of file goes along: binary, blank or empty.
      { name: 'chart.png', path: 'out/chart.png', size: 10, refs: [3] },
      { name: 'empty.txt', path: 'out/empty.txt', size: 3, refs: [4] },
      { name: 'big.log', path: 'out/big.log', size: SHARE_FILE_MAX_BYTES + 1, problem: 'too-large', refs: [5] },
      { name: 'config', path: '.git/config', problem: 'outside', refs: [6] },
      { name: `outside-${n}.md`, path: `../outside-${n}.md`, problem: 'outside', refs: [7] },
      { name: `outside-${n}.md`, path: join(root, `outside-${n}.md`), problem: 'outside', refs: [8] },
      { name: 'missing.md', path: 'out/missing.md', problem: 'missing', refs: [9] },
      { name: 'out', path: 'out', problem: 'missing', refs: [10] },
      { name: 'data.csv', path: 'out/data.csv', problem: 'missing', refs: [11, 12] },
    ]);
    // Never what the files hold.
    const said = JSON.stringify(files);
    for (const held of ['# Report', 'secret', 'a,b', 'content']) expect(said).not.toContain(held);
  });

  it("finds nothing for another conversation's reply, or when the share ends at a reply that is not there", async () => {
    const conv = await withFiles();
    const other = await createConversation({ permission: 'read-only' });
    const live = store.get(other.id)!;
    live.messages.push({ id: 'theirs', author: { kind: 'agent', agentId: live.agents[0]!.id }, createdAt: 1, parts: [], status: 'done' });
    const check = async (body: unknown) => {
      const res = await app.request(`/api/conversations/${conv.id}/share/files`, json('POST', body));
      return ((await res.json()) as { files: ShareFileInfo[] }).files.map((f) => f.problem);
    };
    expect(await check({ files: [ref('theirs', 'out/report.md')] })).toEqual(['missing']);
    expect(await check({ files: [ref('r1', 'out/report.md')], upTo: 'gone' })).toEqual(['missing']);
    expect(await check({ files: [ref('r1', 'out/report.md')], upTo: 'r1' })).toEqual([undefined]);
    // Nor does a share take it along.
    const own = shareApp({});
    const res = await own.request(
      `/api/conversations/${conv.id}/share`,
      json('POST', { html: fileLink(0), files: [ref('theirs', 'out/report.md')] }),
    );
    expect(res.status).toBe(409);
  });

  it('refuses a list of files that is not one', async () => {
    const conv = await withFiles();
    const check = (body: unknown, id = conv.id) => app.request(`/api/conversations/${id}/share/files`, json('POST', body));
    expect((await check({ files: 'out/report.md' })).status).toBe(400);
    expect((await check({ files: [{ path: 'out/report.md' }] })).status).toBe(400);
    expect((await check({ files: [] }, 'missing')).status).toBe(404);
    expect((await check({ files: [] }, conv.id)).status).toBe(200);
    expect((await check({ files: [ref('r1', 'out/report.md')] }, conv.id)).headers.get('content-type')).toContain('application/json');
    expect(
      (
        await app.request(`/api/conversations/${conv.id}/share/files`, {
          method: 'POST',
          headers: { ...HOST, 'content-type': 'text/plain' },
          body: '{}',
        })
      ).status,
    ).toBe(415);
  });

  it('takes the files the page links to along, each once and named apart, and records them and their gist', async () => {
    const conv = await withFiles();
    const calls: { html: string; files?: Upload[] }[] = [];
    const own = shareApp({
      create: async (html, _d, files) => {
        calls.push({ html, files });
        return { ...link(), filesGist: FILES };
      },
    });
    writeFileSync(join(project, 'out', 'none.txt'), '');
    const files = [
      ref('r1', 'out/report.md'),
      ref('r1', 'out/data.csv'),
      ref('r2', './out/report.md'),
      ref('r2', 'docs/report.md'),
      ref('r1', 'out/chart.png'),
      ref('r1', 'out/empty.txt'),
      ref('r1', 'out/none.txt'),
      ref('r1', 'out/big.log'),
    ];
    // Linked: data.csv, report.md (twice, by two paths), docs/report.md, chart.png, none.txt; empty.txt
    // and big.log (not linked) stay behind, and big.log, too large, is not even read.
    const html = `<!doctype html>${fileLink(1, 'data')}${fileLink(0, 'report')}${fileLink(2, 'again')}${fileLink(3, 'other')}${fileLink(4, 'chart')}${fileLink(6, 'none')}`;
    const res = await own.request(`/api/conversations/${conv.id}/share`, json('POST', { html, files, upTo: 'r2' }));
    expect(res.status).toBe(200);
    const shared = await res.json();
    expect(shared).toMatchObject({ ...link(), files: 5, filesGist: FILES, upTo: { messageId: 'r2', agentName: 'Alice' } });
    expect(calls).toHaveLength(1);
    // Each file's bytes, as they are: the PNG's NULs too.
    expect(calls[0]!.files).toEqual([
      { name: 'data.csv', data: Buffer.from('a,b\n') },
      { name: 'report.md', data: Buffer.from('# Report\n') },
      { name: 'report-2.md', data: Buffer.from('# Other report\n') },
      { name: 'chart.png', data: PNG },
      { name: 'none.txt', data: Buffer.alloc(0) },
    ]);
    // The page's links now name the gist's files, by their place in that list.
    expect(calls[0]!.html).toBe(
      `<!doctype html>${fileLink(0, 'data')}${fileLink(1, 'report')}${fileLink(1, 'again')}${fileLink(2, 'other')}${fileLink(3, 'chart')}${fileLink(4, 'none')}`,
    );
    expect(store.listShares()).toEqual([shared]);
  });

  it('shares a page without files as before', async () => {
    const conv = await withFiles();
    const calls: (Upload[] | undefined)[] = [];
    const own = shareApp({ create: async (_h, _d, files) => (calls.push(files), link()) });
    const res = await own.request(
      `/api/conversations/${conv.id}/share`,
      json('POST', { html: '<p>hi</p>', files: [ref('r1', 'out/report.md')] }),
    );
    expect((await res.json()).files).toBeUndefined();
    expect(calls).toEqual([[]]);
  });

  it('refuses a file the download link would not serve, or that cannot go along, before anything goes up', async () => {
    const conv = await withFiles();
    const own = shareApp({});
    const send = (files: unknown, html = `<p>${fileLink(0)}</p>`, upTo?: string) =>
      own.request(`/api/conversations/${conv.id}/share`, json('POST', { html, files, upTo }, { 'x-relay-lang': 'en' }));
    for (const path of ['.git/config', `../outside-${n}.md`, join(root, `outside-${n}.md`), 'out/big.log', 'out/missing.md']) {
      const res = await send([ref('r1', path)]);
      expect(res.status, path).toBe(409);
      const body = (await res.json()) as { error: string; code: string };
      expect(body.code).toBe(SHARE_FILE_REFUSED);
      expect(body.error).toContain('Cannot include');
    }
    expect((await send([ref('r3', 'out/report.md')], undefined, 'r2')).status).toBe(409); // a reply the page does not hold
    // A link to a file the request does not name, or a list that is not one.
    expect((await send([])).status).toBe(400);
    expect((await send('out/report.md')).status).toBe(400);
    expect(store.listShares()).toEqual([]);
  });

  it('refuses more files, or more bytes, than a share takes along, and a page that would grow too large', async () => {
    const conv = await withFiles();
    const own = shareApp({});
    const send = (files: unknown, html: string) => own.request(`/api/conversations/${conv.id}/share`, json('POST', { html, files }));
    const many = Array.from({ length: SHARE_FILES_MAX + 1 }, (_, i) => {
      writeFileSync(join(project, 'out', `${i}.md`), `${i}\n`);
      return ref('r1', `out/${i}.md`);
    });
    expect((await send(many, many.map((_, i) => fileLink(i)).join(''))).status).toBe(413);
    // Each small enough, too many bytes in all: refused as measured, before any of it is read (none
    // could be: reading one would make it a file that cannot go along, 409).
    const heavy = Array.from({ length: Math.floor(SHARE_FILES_MAX_BYTES / SHARE_FILE_MAX_BYTES) + 1 }, (_, i) => {
      const path = join(project, 'out', `heavy-${i}.csv`);
      sparse(path, SHARE_FILE_MAX_BYTES);
      chmodSync(path, 0);
      return ref('r1', `out/heavy-${i}.csv`);
    });
    expect((await send(heavy, heavy.map((_, i) => fileLink(i)).join(''))).status).toBe(413);
    // (Unreadable indeed, unless the tests run as root, or on Windows, where chmod only makes it read-only.)
    if (process.platform !== 'win32' && process.getuid?.() !== 0) expect((await send(heavy.slice(0, 1), fileLink(0))).status).toBe(409);
    // Each link leaves room for the address it gets on GitHub.
    const near = 'x'.repeat(SHARE_MAX_BYTES - SHARE_FILE_URL_MAX);
    expect((await send([ref('r1', 'out/report.md')], near + fileLink(0))).status).toBe(413);
    expect(store.listShares()).toEqual([]);
  });

  it('lists a files gist left without its page, to be removed, and removes only that gist', async () => {
    const conv = await withFiles();
    const removed: string[] = [];
    const leftover = { id: FILES, url: '', gistUrl: `https://gist.github.com/${FILES}` };
    const own = shareApp({
      create: async () => {
        throw new ShareError('Could not make the shared page, nor delete the files', undefined, leftover);
      },
      remove: async (id) => void removed.push(id),
    });
    const res = await own.request(
      `/api/conversations/${conv.id}/share`,
      json('POST', { html: fileLink(0), files: [ref('r1', 'out/report.md')] }),
    );
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'Could not make the shared page, nor delete the files' });
    const [listed] = store.listShares();
    expect(listed).toEqual(expect.objectContaining({ ...leftover, conversationId: conv.id, files: 1, unfinished: true }));
    expect(listed!.filesGist).toBeUndefined();
    const del = await own.request(`/api/shares/${FILES}`, { method: 'DELETE', headers: { ...HOST, 'content-type': 'application/json' } });
    expect(del.status).toBe(200);
    expect(removed).toEqual([FILES]);
    expect(store.listShares()).toEqual([]);
  });

  it('lists the files gist as unfinished while the share is made, and forgets it once the page is up', async () => {
    const conv = await withFiles();
    const during: unknown[] = [];
    const own = shareApp({
      create: async (_h, _d, _f, onFilesGist) => {
        onFilesGist!({ id: FILES, url: '', gistUrl: `https://gist.github.com/${FILES}` });
        during.push(store.listShares());
        return { ...link(), filesGist: FILES };
      },
    });
    const res = await own.request(
      `/api/conversations/${conv.id}/share`,
      json('POST', { html: fileLink(0), files: [ref('r1', 'out/report.md')] }),
    );
    expect(res.status).toBe(200);
    // Listed while the files went up, so it could be removed had the server stopped then.
    expect(during).toEqual([[expect.objectContaining({ id: FILES, url: '', unfinished: true, conversationId: conv.id, files: 1 })]]);
    expect(store.listShares()).toEqual([await res.json()]);
    expect(store.listShares()[0]).toMatchObject({ id: ID, filesGist: FILES });
    expect(store.listShares()[0]!.unfinished).toBeUndefined();
  });

  it('neither lists nor removes a share still being made, and lists its files gist after a restart', async () => {
    const conv = await withFiles();
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    let told!: () => void;
    const madeGist = new Promise<void>((r) => (told = r));
    const removed: string[] = [];
    const own = shareApp({
      create: async (_h, _d, _f, onFilesGist) => {
        onFilesGist!({ id: FILES, url: '', gistUrl: `https://gist.github.com/${FILES}` });
        told();
        await released;
        return { ...link(), filesGist: FILES };
      },
      remove: async (id) => void removed.push(id),
    });
    const sharing = own.request(
      `/api/conversations/${conv.id}/share`,
      json('POST', { html: fileLink(0), files: [ref('r1', 'out/report.md')] }),
    );
    await madeGist;
    // Recorded, for a restart, but not listed nor removed while its files go up.
    expect(store.getShare(FILES)).toMatchObject({ unfinished: true });
    expect(await (await own.request('/api/shares', { headers: HOST })).json()).toEqual([]);
    const del = await own.request(`/api/shares/${FILES}`, {
      method: 'DELETE',
      headers: { ...HOST, 'content-type': 'application/json', 'x-relay-lang': 'en' },
    });
    expect(del.status).toBe(409);
    expect((await del.json()).error).toContain('still being made');
    expect(removed).toEqual([]);
    // After a restart (another app on the same records) it is listed, to be removed.
    const restarted = shareApp({});
    expect(await (await restarted.request('/api/shares', { headers: HOST })).json()).toEqual([
      expect.objectContaining({ id: FILES, unfinished: true }),
    ]);
    release();
    expect((await sharing).status).toBe(200);
    expect(await (await own.request('/api/shares', { headers: HOST })).json()).toEqual([
      expect.objectContaining({ id: ID, filesGist: FILES }),
    ]);
  });

  it('forgets the files gist when it was deleted again, and keeps it listed when it may still be on GitHub', async () => {
    const conv = await withFiles();
    const gist = { id: FILES, url: '', gistUrl: `https://gist.github.com/${FILES}` };
    const send = (fail: () => never) =>
      shareApp({
        create: async (_h, _d, _f, onFilesGist) => {
          onFilesGist!(gist);
          fail();
        },
      }).request(`/api/conversations/${conv.id}/share`, json('POST', { html: fileLink(0), files: [ref('r1', 'out/report.md')] }));
    // Deleted again: nothing left to list.
    const undone = await send(() => {
      throw new ShareError('Could not make the shared page, so the files were deleted again');
    });
    expect(undone.status).toBe(502);
    expect(store.listShares()).toEqual([]);
    // Left on GitHub: listed, to be removed.
    const left = await send(() => {
      throw new ShareError('Could not make the shared page, nor delete the files', undefined, gist);
    });
    expect(left.status).toBe(502);
    expect(store.listShares()).toEqual([expect.objectContaining({ id: FILES, unfinished: true })]);
    store.deleteShare(FILES);
    // Stopped by something unforeseen: whether it is still there is not known, so it stays listed.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = await send(() => {
      throw new Error('disk full');
    });
    expect(broken.status).toBe(500);
    expect(store.listShares()).toEqual([expect.objectContaining({ id: FILES, unfinished: true })]);
    vi.restoreAllMocks();
  });

  it('records nothing when a share with files fails and leaves nothing behind', async () => {
    const conv = await withFiles();
    const own = shareApp({
      create: async () => {
        throw new ShareError('GitHub CLI (gh) is not signed in.', 'gh-signed-out');
      },
    });
    const res = await own.request(
      `/api/conversations/${conv.id}/share`,
      json('POST', { html: fileLink(0), files: [ref('r1', 'out/report.md')] }),
    );
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'GitHub CLI (gh) is not signed in.', code: 'gh-signed-out' });
    expect(store.listShares()).toEqual([]);
  });

  it('deletes both gists of a share, the files first, and forgets it only once both are gone', async () => {
    const conv = await withFiles();
    const removed: string[] = [];
    let failFiles = true;
    const own = shareApp({
      create: async () => ({ ...link(), filesGist: FILES }),
      remove: async (id) => {
        removed.push(id);
        if (id === FILES && failFiles) throw new ShareError('Could not delete the gist: HTTP 500');
      },
    });
    await own.request(`/api/conversations/${conv.id}/share`, json('POST', { html: fileLink(0), files: [ref('r1', 'out/report.md')] }));
    const del = () => own.request(`/api/shares/${ID}`, { method: 'DELETE', headers: { ...HOST, 'content-type': 'application/json' } });
    // The files gist could not be deleted: the page's is tried all the same, and the share stays listed.
    const first = await del();
    expect(first.status).toBe(502);
    expect(await first.json()).toEqual({ error: 'Could not delete the gist: HTTP 500' });
    expect(removed).toEqual([FILES, ID]);
    expect(store.listShares().map((s) => [s.id, s.filesGist])).toEqual([[ID, FILES]]);
    // Removed again (a gist already gone counts as deleted): both are gone, and so is the share.
    failFiles = false;
    expect((await del()).status).toBe(200);
    expect(removed).toEqual([FILES, ID, FILES, ID]);
    expect(store.listShares()).toEqual([]);
  });
});
