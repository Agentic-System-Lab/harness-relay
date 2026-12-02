/*
 * Background jobs over the HTTP API: their switch, Settings → Advanced → Tool library → Background jobs
 * (`GET`/`PUT /api/jobs/settings`, `SettingsStore.jobs()`), on by default, off by the environment until saved,
 * and no longer part of Labs; and Stop on a job's card (`POST /api/conversations/:id/jobs/:jobId/stop`), which
 * finds the job in that chat only, and stops only one that runs.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { ChatMessage, Conversation } from '../src/shared/types';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-jobs-api-')));
process.env.RELAY_DATA_DIR = join(root, 'data');

const { openDatabase } = await import('../src/server/db');
const { SettingsStore } = await import('../src/server/settings');
const { createApp } = await import('../src/server/app');
const { Hub } = await import('../src/server/hub');
const { Orchestrator } = await import('../src/server/orchestrator');
const { ProviderService } = await import('../src/server/providers');
const { Store } = await import('../src/server/store');

afterAll(() => rmSync(root, { recursive: true, force: true }));

const HOST = { host: '127.0.0.1:8787' };

function relay() {
  const db = openDatabase(':memory:');
  const settings = new SettingsStore(db, {
    storage: 'keychain',
    get: () => null,
    set: () => undefined,
    delete: () => undefined,
  });
  const store = new Store(db);
  const hub = new Hub();
  const app = createApp({
    auth: null,
    store,
    settings,
    hub,
    orchestrator: new Orchestrator(store, hub, settings),
    providers: new ProviderService(settings),
  });
  return { settings, store, app };
}

describe('Settings → Advanced → Tool library → Background jobs', () => {
  it('has them on by default, off where the environment says off, and a choice saved there over both', () => {
    const { settings } = relay();
    // On by default (RELAY_BACKGROUND_JOBS unset); off where it says off (the tests' setup), until saved.
    expect(settings.jobs(true)).toEqual({ on: true, source: 'default' });
    expect(settings.jobsOn(true)).toBe(true);
    expect(settings.jobs()).toEqual({ on: false, source: 'env' });
    expect(settings.jobsOn()).toBe(false);
    // Turned off there, they stay off whatever the environment says; turned on, on.
    settings.setJobs(false);
    expect(settings.jobs(true)).toEqual({ on: false, source: 'saved' });
    settings.setJobs(true);
    expect(settings.jobs(false)).toEqual({ on: true, source: 'saved' });
    expect(settings.jobsOn()).toBe(true);
    // Not part of Labs, whose mode stays where it comes from.
    expect(settings.labs({ runCode: false })).toEqual({ mode: 'off', source: 'default' });
  });

  it('gives and keeps the switch over the HTTP API, saying where it comes from and when this computer cannot run them', async () => {
    const { settings, app } = relay();
    /** What every view says on native Windows besides: background jobs do not run there. */
    const here = process.platform === 'win32' ? { unavailable: expect.any(String) } : {};
    const put = (body: unknown) =>
      app.request('/api/jobs/settings', {
        method: 'PUT',
        headers: { ...HOST, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const view = await app.request('/api/jobs/settings', { headers: HOST });
    expect(view.status).toBe(200);
    expect(await view.json()).toEqual({ on: false, source: 'env', ...here });
    expect((await put({ on: 'yes' })).status).toBe(400);
    expect((await put({})).status).toBe(400);
    const on = await put({ on: true });
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ on: true, source: 'saved', ...here });
    expect(settings.jobsOn()).toBe(true);
    expect(await (await put({ on: false })).json()).toEqual({ on: false, source: 'saved', ...here });
    expect(settings.jobsOn()).toBe(false);
    // Labs says nothing of them any more, and its old route is gone.
    const labs = await (await app.request('/api/labs', { headers: HOST })).json();
    expect(labs).toMatchObject({ mode: 'off', source: 'default' });
    expect(Object.keys(labs).filter((k) => k.startsWith('jobs'))).toEqual([]);
    const old = await app.request('/api/labs/jobs', {
      method: 'PUT',
      headers: { ...HOST, 'content-type': 'application/json' },
      body: JSON.stringify({ on: true }),
    });
    expect(old.status).toBe(404);
    expect(settings.jobsOn()).toBe(false);
  });
});

describe('Stop on a background job’s card', () => {
  it('is refused for a chat or a job it does not know, and for a job that ended', async () => {
    const { store, app } = relay();
    const conv: Conversation = {
      id: 'c1',
      title: 'Jobs',
      createdAt: 1,
      updatedAt: 1,
      agents: [],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 5, cwd: root, permission: 'edit' },
      messages: [],
      agentState: {},
      worktrees: {},
    } as unknown as Conversation;
    store.create(conv);
    const reply: ChatMessage = {
      id: 'm1',
      author: { kind: 'agent', agentId: 'a' },
      createdAt: 1,
      status: 'done',
      parts: [
        {
          type: 'job',
          id: 'job-1',
          name: 'train',
          command: 'python train.py',
          cwd: root,
          outDir: join(root, 'out'),
          logFile: join(root, 'output.log'),
          sandboxed: true,
          status: 'succeeded',
          startedAt: 1,
          endedAt: 2,
          timeoutMin: 60,
          wake: true,
        },
      ],
    };
    conv.messages.push(reply);
    store.saveMessage(conv.id, reply, true);
    const stop = (convId: string, jobId: string) =>
      app.request(`/api/conversations/${convId}/jobs/${jobId}/stop`, {
        method: 'POST',
        headers: { ...HOST, 'content-type': 'application/json' },
        body: '{}',
      });
    expect((await stop('nope', 'job-1')).status).toBe(404);
    expect((await stop('c1', 'job-2')).status).toBe(404);
    expect((await stop('c1', 'job-1')).status).toBe(409);
  });
});
