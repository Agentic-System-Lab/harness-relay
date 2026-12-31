import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { signLicensePayload } from '../licensing/worker';
import { createApp } from '../src/server/app';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { LicenseService } from '../src/server/licensing';
import { Orchestrator } from '../src/server/orchestrator';
import { ProviderService } from '../src/server/providers';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import { LICENSE_QUOTA_EXCEEDED } from '../src/shared/licensing';
import type { LicensePayload, LicenseView } from '../src/shared/types';

function makeAgent(i: number) {
  return { id: `a-${i}`, name: `Agent${i}`, provider: 'claude' as const, role: 'Helper' };
}

function makeHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'relay-lic-gates-'));
  const db = openDatabase(join(dir, 'relay.db'));
  const store = new Store(db);
  const settings = new SettingsStore(db);
  const hub = new Hub();
  const orchestrator = new Orchestrator(store, hub, settings);
  const providers = new ProviderService(settings);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicSpki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const privatePkcs8 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');

  const now = Date.UTC(2026, 11, 31, 12, 0, 0);
  const licensing = new LicenseService({
    db,
    publicKeySpki: publicSpki,
    buildDate: '2026-12-31',
    enforce: true,
    now: () => now,
    fetcher: async (url, init) => {
      const body = JSON.parse(String(init.body ?? '{}')) as Record<string, string>;
      if (url.endsWith('/v1/licenses/activate')) {
        const payload: LicensePayload = {
          v: 1,
          licenseId: 'lic-pro',
          keyHint: 'HRPRO-••••-PRO1',
          plan: 'pro_perpetual',
          deviceId: body.deviceId,
          maxDevices: 3,
          issuedAt: now,
          updatesUntil: '2027-12-31',
        };
        const token = await signLicensePayload(payload, privatePkcs8);
        return new Response(
          JSON.stringify({
            token,
            devices: [
              { deviceId: body.deviceId, deviceName: 'Test Mac', platform: 'darwin', activatedAt: now, lastSeenAt: now, current: true },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/v1/licenses/deactivate')) {
        return new Response(JSON.stringify({ ok: true, devices: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 });
    },
  });
  orchestrator.setTeamMemberCap((n) => licensing.effectiveMaxTeamAgents(n));

  const app = createApp({ auth: null, store, settings, hub, orchestrator, providers, licensing });

  const req = (method: string, path: string, json?: unknown) =>
    app.request(path, {
      method,
      headers: { Host: '127.0.0.1:8787', ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
    });

  return {
    dir,
    db,
    store,
    licensing,
    req,
    cleanup: async () => {
      orchestrator.stopAll();
      await orchestrator.settled(2000);
      licensing.stop();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

let active: ReturnType<typeof makeHarness> | undefined;
afterEach(async () => {
  await active?.cleanup();
  active = undefined;
});

describe('Free/Pro quota enforcement across all entry points', () => {
  it('enforces 1 project, 3 members, 3 automations, and 3 meeting notes in Free, then unlocks on Pro activation', async () => {
    active = makeHarness();
    const { req, dir } = active;

    // --- 1. Projects (max 1 in Free) ---
    const g1 = (await (await req('POST', '/api/groups', { name: 'Alpha' })).json()) as { id: string };
    const g2 = (await (await req('POST', '/api/groups', { name: 'Beta' })).json()) as { id: string };

    expect((await req('PUT', `/api/groups/${g1.id}/task`, { task: true, goal: 'Ship v1' })).status).toBe(200);
    // Updating existing project stays allowed.
    expect((await req('PUT', `/api/groups/${g1.id}/task`, { task: true, goal: 'Ship v1 updated' })).status).toBe(200);
    // Creating 2nd project is blocked (402 LICENSE_QUOTA_EXCEEDED) and leaves group 2 untouched.
    const proj2Res = await req('PUT', `/api/groups/${g2.id}/task`, { task: true, goal: 'Second project' });
    expect(proj2Res.status).toBe(402);
    expect(((await proj2Res.json()) as { code: string }).code).toBe(LICENSE_QUOTA_EXCEEDED);
    expect(active.store.countProjects()).toBe(1);

    // --- 2. Team members (max 3 in Free) ---
    const cOk = await req('POST', '/api/conversations', {
      title: 'Three members',
      agents: [makeAgent(1), makeAgent(2), makeAgent(3)],
      settings: { cwd: dir },
    });
    expect(cOk.status).toBe(200);
    const conv1 = (await cOk.json()) as { id: string };

    const cBlocked = await req('POST', '/api/conversations', {
      title: 'Four members',
      agents: [makeAgent(1), makeAgent(2), makeAgent(3), makeAgent(4)],
      settings: { cwd: dir },
    });
    expect(cBlocked.status).toBe(402);
    expect(((await cBlocked.json()) as { code: string }).code).toBe(LICENSE_QUOTA_EXCEEDED);

    // Growing existing 3-member conversation to 4 is blocked.
    const patchBlocked = await req('PATCH', `/api/conversations/${conv1.id}`, {
      agents: [makeAgent(1), makeAgent(2), makeAgent(3), makeAgent(4)],
    });
    expect(patchBlocked.status).toBe(402);

    // Preset with 4 members is blocked in Free.
    const presetBlocked = await req('POST', '/api/presets', {
      name: 'Big team',
      agents: [makeAgent(1), makeAgent(2), makeAgent(3), makeAgent(4)],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only' },
    });
    expect(presetBlocked.status).toBe(402);

    // --- 3. Automations (max 3 in Free) ---
    const baseSchedule = {
      text: 'Daily check',
      enabled: false,
      repeat: { kind: 'daily', time: '09:00' },
      timeZone: 'UTC',
      missed: 'skip',
      newChat: false,
    };
    for (let i = 1; i <= 3; i++) {
      const sRes = await req('POST', '/api/schedules', {
        title: `Auto ${i}`,
        settings: { cwd: dir },
        schedule: baseSchedule,
      });
      expect(sRes.status).toBe(200);
    }
    expect(active.store.countSchedules()).toBe(3);

    // 4th via POST /api/schedules is blocked and creates no stray conversation.
    const s4 = await req('POST', '/api/schedules', {
      title: 'Auto 4',
      settings: { cwd: dir },
      schedule: baseSchedule,
    });
    expect(s4.status).toBe(402);
    expect(active.store.countSchedules()).toBe(3);

    // 4th via PUT /api/conversations/:id/schedule on conv1 (which has no schedule) is blocked.
    const s4Put = await req('PUT', `/api/conversations/${conv1.id}/schedule`, baseSchedule);
    expect(s4Put.status).toBe(402);
    expect(active.store.countSchedules()).toBe(3);

    // --- 4. Meeting notes (max 3 in Free) ---
    const convIds = [conv1.id];
    for (let i = 2; i <= 4; i++) {
      const r = await req('POST', '/api/conversations', {
        title: `Chat ${i}`,
        agents: [makeAgent(1)],
        settings: { cwd: dir },
      });
      convIds.push(((await r.json()) as { id: string }).id);
    }

    for (let i = 0; i < 3; i++) {
      const m = await req('POST', `/api/conversations/${convIds[i]}/meeting`, { title: `Meeting ${i + 1}` });
      expect(m.status).toBe(200);
    }
    // Updating an existing meeting note stays allowed.
    expect((await req('POST', `/api/conversations/${convIds[0]}/meeting`, { title: 'Meeting 1 edited' })).status).toBe(200);

    // 4th meeting note is blocked on both POST /meeting and POST /meeting/start.
    expect((await req('POST', `/api/conversations/${convIds[3]}/meeting`, { title: 'Meeting 4' })).status).toBe(402);
    expect((await req('POST', `/api/conversations/${convIds[3]}/meeting/start`, { title: 'Meeting 4' })).status).toBe(402);

    // --- 5. Activate Pro Perpetual -> lifts all caps & never leaks raw key ---
    const rawKey = 'HRPRO-AAAA-BBBB-CCCC-PRO1';
    const actRes = await req('POST', '/api/license/activate', { licenseKey: rawKey });
    expect(actRes.status).toBe(200);
    const licView = (await actRes.json()) as LicenseView;
    expect(licView.tier).toBe('pro');
    expect(licView.plan).toBe('pro_perpetual');
    expect(licView.keyHint).toBe('HRPRO-••••-PRO1');
    expect(JSON.stringify(licView)).not.toContain(rawKey);

    // Now 2nd project, 4 members, 4th automation, and 4th meeting note all succeed!
    expect((await req('PUT', `/api/groups/${g2.id}/task`, { task: true, goal: 'Second project' })).status).toBe(200);
    const c4 = await req('POST', '/api/conversations', {
      title: 'Four members Pro',
      agents: [makeAgent(1), makeAgent(2), makeAgent(3), makeAgent(4)],
      settings: { cwd: dir },
    });
    expect(c4.status).toBe(200);
    const proConv = (await c4.json()) as { id: string };
    expect((await req('POST', '/api/schedules', { title: 'Auto 4', settings: { cwd: dir }, schedule: baseSchedule })).status).toBe(200);
    expect((await req('POST', `/api/conversations/${convIds[3]}/meeting`, { title: 'Meeting 4' })).status).toBe(200);

    // --- 6. Deactivate -> graceful degradation preserves existing data & allows shrinking 4-member team ---
    const deactRes = await req('POST', '/api/license/deactivate', {});
    expect(deactRes.status).toBe(200);
    expect(((await deactRes.json()) as LicenseView).tier).toBe('free');

    // Can still read 2nd project and edit/shrink pre-existing 4-member team, but cannot grow to 5.
    expect((await req('GET', `/api/groups/${g2.id}/task`)).status).toBe(200);
    expect(
      (
        await req('PATCH', `/api/conversations/${proConv.id}`, {
          agents: [makeAgent(1), makeAgent(2), makeAgent(3), { ...makeAgent(4), role: 'Updated role' }],
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req('PATCH', `/api/conversations/${proConv.id}`, {
          agents: [makeAgent(1), makeAgent(2), makeAgent(3), makeAgent(4), makeAgent(5)],
        })
      ).status,
    ).toBe(402);
  });
});
