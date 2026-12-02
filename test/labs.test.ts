import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { SecretStore } from '../src/server/secrets';
import type { LabsView, ModelBackendsView, ProviderModels, ProviderStatus } from '../src/shared/types';
import {
  labChanged,
  labChoice,
  labCliAccounts,
  labCliModels,
  labConnections,
  labDraft,
  labEnvName,
  labMissingAccount,
  labModelSuggestions,
  labEdited,
  labSaves,
  labSourceKey,
  labSourceOf,
} from '../src/web/labs';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-labs-')));
process.env.RELAY_DATA_DIR = join(root, 'data');

const { openDatabase } = await import('../src/server/db');
const { SettingsStore } = await import('../src/server/settings');
const { createApp } = await import('../src/server/app');
const { Hub } = await import('../src/server/hub');
const { Orchestrator } = await import('../src/server/orchestrator');
const { ProviderService } = await import('../src/server/providers');
const { Store } = await import('../src/server/store');

afterAll(() => rmSync(root, { recursive: true, force: true }));

function fakeKeyring(): SecretStore {
  const data = new Map<string, string>();
  return {
    storage: 'keychain',
    get: (name) => data.get(name) ?? null,
    set: (name, value) => void data.set(name, value),
    delete: (name) => void data.delete(name),
  };
}

describe('Settings → Advanced → Labs, as the server keeps it', () => {
  let settings: InstanceType<typeof SettingsStore>;
  beforeEach(() => {
    settings = new SettingsStore(openDatabase(':memory:'), fakeKeyring());
  });

  it("is off unless chosen, the environment's until changed in Settings, and Settings' from then on", () => {
    expect(settings.labs({ runCode: false })).toEqual({ mode: 'off', source: 'default' });
    expect(settings.labs({ runCode: true })).toEqual({ mode: 'code', source: 'env' });
    expect(settings.labs({ runCode: true, rlmModel: 'anthropic/claude-haiku-5-5' })).toEqual({
      mode: 'rlm',
      rlmModel: 'anthropic/claude-haiku-5-5',
      source: 'env',
    });
    // Once saved, also off, the environment no longer decides.
    settings.setLabs({ mode: 'off' });
    expect(settings.labs({ runCode: true, rlmModel: 'anthropic/claude-haiku-5-5' })).toEqual({ mode: 'off', source: 'saved' });
    settings.setLabs({ mode: 'rlm', rlmModel: 'homelab/qwen' });
    expect(settings.labs({ runCode: false })).toEqual({ mode: 'rlm', rlmModel: 'homelab/qwen', source: 'saved' });
    // A model kept only with RLM.
    settings.setLabs({ mode: 'code', rlmModel: 'homelab/qwen' });
    expect(settings.labs({ runCode: false })).toEqual({ mode: 'code', source: 'saved' });
  });

  it('has background jobs on by default unless the environment says off, and keeps a choice saved over both', () => {
    // On by default (RELAY_BACKGROUND_JOBS unset), off where it says off (the tests' setup).
    expect(settings.jobsOn(true)).toBe(true);
    expect(settings.labs({ runCode: false, backgroundJobs: true })).toEqual({ mode: 'off', jobs: true, source: 'default' });
    expect(settings.jobsOn()).toBe(false);
    expect(settings.labs({ runCode: false, backgroundJobs: false })).toEqual({ mode: 'off', source: 'default' });
    // Turned off in Labs, they stay off whatever the environment says; turned on, on.
    settings.setJobs(false);
    expect(settings.jobsOn(true)).toBe(false);
    expect(settings.labs({ runCode: false, backgroundJobs: true })).toEqual({ mode: 'off', source: 'default' });
    settings.setJobs(true);
    expect(settings.jobsOn(false)).toBe(true);
    expect(settings.labs({ runCode: true })).toEqual({ mode: 'code', jobs: true, source: 'env' });
    settings.setLabs({ mode: 'off' });
    expect(settings.labs({ runCode: true })).toEqual({ mode: 'off', jobs: true, source: 'saved' });
    settings.setJobs(false);
    expect(settings.labs({ runCode: false })).toEqual({ mode: 'off', source: 'saved' });
  });
});

describe('Settings → Advanced → Labs, over the HTTP API', () => {
  /** What every view says on native Windows besides: background jobs do not run there. */
  const onThisSystem = process.platform === 'win32' ? { jobsUnavailable: expect.any(String) } : {};
  let settings: InstanceType<typeof SettingsStore>;
  let unavailable: string | undefined;
  let app: ReturnType<typeof createApp>;
  const HOST = { host: '127.0.0.1:8787' };
  const put = (body: unknown) =>
    app.request('/api/labs', { method: 'PUT', headers: { ...HOST, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  beforeEach(() => {
    const db = openDatabase(':memory:');
    settings = new SettingsStore(db, fakeKeyring());
    unavailable = undefined;
    const hub = new Hub();
    const store = new Store(db);
    app = createApp({
      auth: null,
      store,
      settings,
      hub,
      orchestrator: new Orchestrator(store, hub, settings),
      providers: new ProviderService(settings),
      labsUnavailable: async () => unavailable,
    });
  });

  it('gives the mode on now and where it comes from, and keeps one mode at a time', async () => {
    const view = await app.request('/api/labs', { headers: HOST });
    expect(view.status).toBe(200);
    expect(await view.json()).toEqual({ mode: 'off', source: 'default', ...onThisSystem });
    const code = await put({ mode: 'code', rlmModel: 'anthropic/claude-haiku-5-5' });
    expect(await code.json()).toEqual({ mode: 'code', source: 'saved', ...onThisSystem });
    expect(settings.labs()).toMatchObject({ mode: 'code' });
  });

  it('takes RLM only with a sub-model on a model connection set up now, as <backend>/<model>', async () => {
    const refused = async (body: unknown) => {
      const res = await put(body);
      expect(res.status).toBe(400);
      return ((await res.json()) as { error: string }).error;
    };
    expect(await refused({ mode: 'everything' })).toMatch(/off|關閉/i);
    expect(await refused({ mode: 'rlm' })).toBeTruthy();
    expect(await refused({ mode: 'rlm', rlmModel: 'claude-haiku-5-5' })).toContain('claude-haiku-5-5');
    expect(await refused({ mode: 'rlm', rlmModel: 'anthropic/claude-haiku-5-5' })).toContain('anthropic');
    expect(settings.labs()).toMatchObject({ mode: 'off' });

    settings.backends.setApiKey('anthropic', 'sk-ant-test');
    const ok = await put({ mode: 'rlm', rlmModel: ' anthropic/claude-haiku-5-5 ' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ mode: 'rlm', rlmModel: 'anthropic/claude-haiku-5-5', source: 'saved', ...onThisSystem });
    // One of the user's own endpoints, whose model's name holds a `/`.
    settings.backends.putEndpoint('homelab', { name: 'Home lab', baseUrl: 'http://10.0.0.5:8000/v1', models: ['Qwen/Qwen3-30B-A3B'] });
    expect((await put({ mode: 'rlm', rlmModel: 'homelab/Qwen/Qwen3-30B-A3B' })).status).toBe(200);
  });

  it('takes RLM through an account of a CLI it can be asked through, and no other', async () => {
    const refused = async (body: unknown) => {
      const res = await put(body);
      expect(res.status).toBe(400);
      return ((await res.json()) as { error: string }).error;
    };
    // The default account is always there; another only while the CLI has it.
    const ok = await put({ mode: 'rlm', rlmModel: ' cli:claude/haiku ' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ mode: 'rlm', rlmModel: 'cli:claude/haiku', source: 'saved', ...onThisSystem });
    expect((await put({ mode: 'rlm', rlmModel: 'cli:copilot' })).status).toBe(200);
    expect(await refused({ mode: 'rlm', rlmModel: 'cli:muse:nope/muse-spark-1.3' })).toContain('nope');
    // A CLI whose runs keep a tool reads as no sub-model at all.
    expect(await refused({ mode: 'rlm', rlmModel: 'cli:codex/gpt-6.2-sol' })).toContain('cli:codex');
    // A model of the user's own endpoints (or API keys) through a CLI would go to the CLI's maker.
    expect(await refused({ mode: 'rlm', rlmModel: 'cli:claude/homelab/qwen' })).toMatch(/model connection|模型連線/);
    expect(settings.labs()).toMatchObject({ rlmModel: 'cli:copilot' });
  });

  it('says why the modes cannot run on this computer', async () => {
    unavailable = 'bubblewrap is not installed';
    expect(await (await app.request('/api/labs', { headers: HOST })).json()).toEqual({
      mode: 'off',
      source: 'default',
      unavailable: 'bubblewrap is not installed',
      ...onThisSystem,
    });
  });

  it('turns background jobs on and off apart from the mode, which stays where it comes from', async () => {
    const jobs = (body: unknown) =>
      app.request('/api/labs/jobs', {
        method: 'PUT',
        headers: { ...HOST, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await jobs({ on: 'yes' })).status).toBe(400);
    expect((await jobs({})).status).toBe(400);
    const on = await jobs({ on: true });
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ mode: 'off', jobs: true, source: 'default', ...onThisSystem });
    expect(settings.jobsOn()).toBe(true);
    // Saving a mode keeps them on; turning them off keeps the mode.
    await put({ mode: 'code' });
    expect(settings.labs()).toMatchObject({ mode: 'code', jobs: true, source: 'saved' });
    expect(await (await jobs({ on: false })).json()).toEqual({ mode: 'code', source: 'saved', ...onThisSystem });
    expect(settings.jobsOn()).toBe(false);
  });
});

describe('Settings → Advanced → Labs, on the page', () => {
  const backends: ModelBackendsView = {
    apis: [
      { id: 'openai', keyMasked: '', keyStorage: 'keychain' },
      { id: 'anthropic', keyMasked: 'sk-…test', keyStorage: 'keychain' },
      { id: 'xai', keyMasked: '', keyStorage: 'keychain' },
    ],
    endpoints: [
      {
        id: 'homelab',
        name: 'Home lab',
        baseUrl: 'http://10.0.0.5:8000/v1',
        models: ['qwen', 'gemma'],
        keyMasked: '',
        keyStorage: 'keychain',
      },
    ],
    deletedEndpoints: [],
  };

  it("offers the connections set up, the endpoints' models first", () => {
    expect(labConnections(backends)).toEqual(['anthropic', 'homelab']);
    expect(labModelSuggestions(backends)).toEqual(['homelab/qwen', 'homelab/gemma', 'anthropic/']);
    expect(labConnections(undefined)).toEqual([]);
  });

  it('saves a mode at once, and RLM only with a model on one of those connections', () => {
    const on = labConnections(backends);
    expect(labDraft('off', '', on)).toEqual({ settings: { mode: 'off' } });
    expect(labDraft('code', 'ignored/model', on)).toEqual({ settings: { mode: 'code' } });
    expect(labDraft('rlm', '', on)).toEqual({ problem: 'model' });
    expect(labDraft('rlm', 'qwen', on)).toEqual({ problem: 'model' });
    expect(labDraft('rlm', 'openai/gpt-5.4-nano', on)).toEqual({ problem: 'connection' });
    expect(labDraft('rlm', ' homelab/qwen ', on)).toEqual({ settings: { mode: 'rlm', rlmModel: 'homelab/qwen' } });
  });

  it('saves with its one Save the mode when it was changed, and the jobs’ switch when it was, never pinning the environment’s for the switch', () => {
    const env: LabsView = { mode: 'code', source: 'env' };
    const code = { settings: { mode: 'code' as const } };
    // Unchanged in the form: an environment's mode is not edited.
    expect(labEdited(env, code, 'code', '')).toBe(false);
    expect(labEdited(env, { settings: { mode: 'off' } }, 'off', '')).toBe(true);
    expect(labEdited({ mode: 'rlm', rlmModel: 'a/b', source: 'saved' }, { settings: { mode: 'rlm', rlmModel: 'a/c' } }, 'rlm', 'a/c')).toBe(
      true,
    );
    expect(labEdited({ mode: 'off', source: 'saved' }, {}, 'rlm', 'x')).toBe(true);
    // The switch alone: the mode from the environment is not kept here by it.
    expect(labSaves(env, code, false, true)).toEqual({ jobs: true });
    // Nothing changed but the mode comes from the environment: Save keeps it here, as before.
    expect(labSaves({ ...env, jobs: true }, code, false, true)).toEqual({ mode: { mode: 'code' } });
    expect(labSaves({ mode: 'code', source: 'saved' }, code, false, false)).toBeUndefined();
    expect(labSaves({ mode: 'off', source: 'saved', jobs: true }, code, true, false)).toEqual({ mode: { mode: 'code' }, jobs: false });
    // A mode that changed and cannot be saved yet holds the switch back too.
    expect(labSaves({ mode: 'off', source: 'saved' }, {}, true, true)).toBeUndefined();
    expect(labSaves(undefined, { settings: { mode: 'off' } }, false, true)).toBeUndefined();
  });

  it('has something to save when the draft differs, or the mode comes from the environment', () => {
    const saved: LabsView = { mode: 'rlm', rlmModel: 'homelab/qwen', source: 'saved' };
    expect(labChanged(saved, { mode: 'rlm', rlmModel: 'homelab/qwen' })).toBe(false);
    expect(labChanged(saved, { mode: 'rlm', rlmModel: 'homelab/gemma' })).toBe(true);
    expect(labChanged(saved, { mode: 'off' })).toBe(true);
    const env: LabsView = { mode: 'code', source: 'env' };
    expect(labChanged(env, { mode: 'code' })).toBe(true);
    expect(labEnvName(env)).toBe('RELAY_RUN_CODE');
    expect(labEnvName({ mode: 'rlm', rlmModel: 'x/y', source: 'env' })).toBe('RELAY_RLM');
    expect(labChanged(undefined, { mode: 'off' })).toBe(false);
  });

  it('asks through a CLI account with any model, or its default, and reads a saved one back', () => {
    const claude = labSourceOf('cli:claude:');
    expect(claude).toEqual({ kind: 'cli', provider: 'claude', account: '' });
    expect(labSourceOf('cli:codex:')).toEqual({ kind: 'connection' });
    expect(labSourceKey({ kind: 'cli', provider: 'copilot', account: 'work' })).toBe('cli:copilot:work');
    expect(labDraft('rlm', '', [], claude)).toEqual({ settings: { mode: 'rlm', rlmModel: 'cli:claude' } });
    expect(labDraft('rlm', ' haiku ', [], claude)).toEqual({ settings: { mode: 'rlm', rlmModel: 'cli:claude/haiku' } });
    expect(labDraft('rlm', 'gpt-6', [], { kind: 'cli', provider: 'copilot', account: 'work' })).toEqual({
      settings: { mode: 'rlm', rlmModel: 'cli:copilot:work/gpt-6' },
    });
    expect(labChoice('cli:copilot:work/gpt-6')).toEqual({ source: { kind: 'cli', provider: 'copilot', account: 'work' }, model: 'gpt-6' });
    expect(labChoice('homelab/qwen')).toEqual({ source: { kind: 'connection' }, model: 'homelab/qwen' });
    expect(labChoice(undefined)).toEqual({ source: { kind: 'connection' }, model: '' });
    // Never one of the user's endpoints' models, which the CLI would send to its own service.
    expect(labDraft('rlm', 'homelab/qwen', ['homelab'], claude)).toEqual({ problem: 'cliModel' });
  });

  it('keeps a saved account the list no longer has as an option of its own', () => {
    const accounts = [{ provider: 'claude' as const, account: '', label: '', usable: true }];
    expect(labMissingAccount({ kind: 'cli', provider: 'claude', account: '' }, accounts)).toBe(false);
    expect(labMissingAccount({ kind: 'cli', provider: 'claude', account: 'gone' }, accounts)).toBe(true);
    expect(labMissingAccount({ kind: 'cli', provider: 'muse', account: '' }, accounts)).toBe(true);
    expect(labMissingAccount({ kind: 'connection' }, accounts)).toBe(false);
  });

  it("lists the installed CLIs' accounts, and their own models only", () => {
    const auth = (loggedIn: boolean) => ({ loggedIn });
    const status = (provider: ProviderStatus['provider'], installed: boolean, accounts: { id: string; label: string; in: boolean }[]) =>
      ({
        provider,
        installed,
        bin: provider,
        auth: auth(accounts[0]?.in ?? false),
        usingStoredApiKey: false,
        accounts: accounts.map((a) => ({ id: a.id, label: a.label, auth: auth(a.in), usingStoredApiKey: false })),
      }) as ProviderStatus;
    const providers = [
      status('codex', true, [{ id: '', label: '', in: true }]),
      status('muse', false, [{ id: '', label: '', in: true }]),
      status('claude', true, [
        { id: '', label: '', in: true },
        { id: 'work', label: 'Work', in: false },
      ]),
    ];
    expect(labCliAccounts(providers)).toEqual([
      { provider: 'claude', account: '', label: '', usable: true },
      { provider: 'claude', account: 'work', label: 'Work', usable: false },
    ]);
    const catalog = [
      {
        provider: 'claude',
        account: 'work',
        models: [{ id: 'haiku' }, { id: 'homelab/qwen', endpoint: 'homelab' }],
        efforts: [],
        source: 'cli',
      },
    ] as unknown as ProviderModels[];
    expect(labCliModels(catalog, { kind: 'cli', provider: 'claude', account: 'work' })).toEqual(['haiku']);
    expect(labCliModels(catalog, { kind: 'connection' })).toEqual([]);
  });
});
