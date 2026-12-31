import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
import { openEncryptedStore } from '../src/server/secrets';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import { LICENSE_QUOTA_EXCEEDED } from '../src/shared/licensing';
import type { LicensePayload, LicenseView } from '../src/shared/types';

function makeAgent(i: number) {
  return { id: `a-${i}`, name: `Agent${i}`, provider: 'claude' as const, role: 'Helper' };
}

function makeHarness(opts?: { fetcher?: (url: string, init: RequestInit) => Promise<Response>; now?: () => number }) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-lic-gates-'));
  const db = openDatabase(join(dir, 'relay.db'));
  const keyFile = join(dir, 'secrets.key');
  const rawMasterKey = randomBytes(32);
  writeFileSync(keyFile, rawMasterKey.toString('base64'));
  const secrets = openEncryptedStore(db, rawMasterKey, keyFile);
  const store = new Store(db);
  const settings = new SettingsStore(db);
  const hub = new Hub();
  const orchestrator = new Orchestrator(store, hub, settings);
  const providers = new ProviderService(settings);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicSpki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const privatePkcs8 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');

  const defaultNow = Date.UTC(2026, 11, 31, 12, 0, 0);
  const nowFn = opts?.now ?? (() => defaultNow);
  const defaultFetcher = async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body ?? '{}')) as Record<string, string>;
    if (url.endsWith('/v1/licenses/activate') || url.endsWith('/v1/licenses/refresh')) {
      const payload: LicensePayload = {
        v: 1,
        licenseId: 'lic-pro',
        keyHint: 'HRPRO-••••-PRO1',
        plan: 'pro_perpetual',
        deviceId: body.deviceId,
        maxDevices: 3,
        issuedAt: nowFn(),
        updatesUntil: '2027-12-31',
      };
      const token = await signLicensePayload(payload, privatePkcs8);
      return new Response(
        JSON.stringify({
          token,
          devices: [
            {
              deviceId: body.deviceId,
              deviceName: 'Test Mac',
              platform: 'darwin',
              activatedAt: nowFn(),
              lastSeenAt: nowFn(),
              current: true,
            },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.endsWith('/v1/licenses/deactivate')) {
      return new Response(JSON.stringify({ ok: true, devices: [] }), { status: 200 });
    }
    if (url.endsWith('/v1/billing/portal')) {
      return new Response(JSON.stringify({ url: 'https://customer-portal.paddle.com/cpl_test' }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 });
  };

  const licensing = new LicenseService({
    db,
    secrets,
    publicKeySpki: publicSpki,
    buildDate: '2026-12-31',
    enforce: true,
    now: nowFn,
    fetcher: opts?.fetcher ?? defaultFetcher,
  });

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
    orchestrator,
    licensing,
    privatePkcs8,
    publicSpki,
    app,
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

    // 4th meeting note is blocked on POST /meeting, POST /meeting/start, AND POST /meeting/import.
    expect((await req('POST', `/api/conversations/${convIds[3]}/meeting`, { title: 'Meeting 4' })).status).toBe(402);
    expect((await req('POST', `/api/conversations/${convIds[3]}/meeting/start`, { title: 'Meeting 4' })).status).toBe(402);
    expect((await req('POST', `/api/conversations/${convIds[3]}/meeting/import`, { text: 'Alice: Hello team' })).status).toBe(402);

    // Discarding an older meeting frees a Free quota slot immediately.
    expect((await req('DELETE', `/api/conversations/${convIds[2]}/meeting`, {})).status).toBe(200);
    expect((await req('POST', `/api/conversations/${convIds[3]}/meeting/import`, { text: 'Alice: Hello team' })).status).toBe(200);
    // Now at 3/3 again: trying to re-use the discarded row via PATCH is blocked until a slot is free or Pro is active.
    expect((await req('PATCH', `/api/conversations/${convIds[2]}/meeting`, { notes: 'sneak back in' })).status).toBe(402);

    // --- 5. Activate Pro Perpetual -> lifts all caps & stores raw key strictly in SecretStore (never app_settings) ---
    const rawKey = 'HRPRO-AAAA-BBBB-CCCC-PRO1';
    const actRes = await req('POST', '/api/license/activate', { licenseKey: rawKey });
    expect(actRes.status).toBe(200);
    const licView = (await actRes.json()) as LicenseView;
    expect(licView.tier).toBe('pro');
    expect(licView.plan).toBe('pro_perpetual');
    expect(licView.keyHint).toBe('HRPRO-••••-PRO1');
    expect(licView.canRefresh).toBe(true);
    expect(JSON.stringify(licView)).not.toContain(rawKey);
    // Verify raw key & token never land in plain app_settings table.
    const settingRows = active.db.prepare('SELECT key, value FROM app_settings').all() as { key: string; value: string }[];
    for (const row of settingRows) {
      expect(row.value).not.toContain(rawKey);
      expect(row.value).not.toContain('hr1.');
    }

    // Refresh & billing portal endpoints work with active key.
    expect((await req('POST', '/api/license/refresh', {})).status).toBe(200);
    const portalRes = await req('POST', '/api/license/portal', {});
    expect(portalRes.status).toBe(200);
    expect(await portalRes.json()).toEqual({ url: 'https://customer-portal.paddle.com/cpl_test' });

    // Malformed JSON to /api/license/deactivate returns 400 and does NOT wipe local license.
    const badDeact = await active.app.request('/api/license/deactivate', {
      method: 'POST',
      headers: { Host: '127.0.0.1:8787', 'Content-Type': 'application/json' },
      body: '{not-valid-json',
    });
    expect(badDeact.status).toBe(400);
    expect(((await (await req('GET', '/api/license')).json()) as LicenseView).tier).toBe('pro');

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
    expect((await req('POST', `/api/conversations/${convIds[2]}/meeting`, { title: 'Meeting 4' })).status).toBe(200);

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

  it('supports offline hr1. token paste (canRefresh=false), 3-device remote deactivation before activation, and refresh revocation/expiry handling', async () => {
    const now = Date.UTC(2026, 11, 31, 12, 0, 0);
    let mode: 'limit' | 'monthly_ok' | 'expired' | 'not_activated' = 'limit';
    let removedDevices: string[] = [];
    let signKey = '';

    active = makeHarness({
      now: () => now,
      fetcher: async (url, init) => {
        const b = JSON.parse(String(init.body ?? '{}')) as Record<string, string>;
        if (url.endsWith('/v1/licenses/activate')) {
          if (mode === 'limit') {
            return new Response(
              JSON.stringify({
                code: 'DEVICE_LIMIT_REACHED',
                maxDevices: 3,
                devices: [
                  { deviceId: 'old-1', deviceName: 'Old Mac 1', platform: 'darwin', activatedAt: now, lastSeenAt: now, current: false },
                  { deviceId: 'old-2', deviceName: 'Old Mac 2', platform: 'darwin', activatedAt: now, lastSeenAt: now, current: false },
                  { deviceId: 'old-3', deviceName: 'Old Mac 3', platform: 'darwin', activatedAt: now, lastSeenAt: now, current: false },
                ],
              }),
              { status: 409 },
            );
          }
          const token = await signLicensePayload(
            {
              v: 1,
              licenseId: 'lic-m',
              keyHint: 'HRPRO-••••-M123',
              plan: 'pro_monthly',
              deviceId: b.deviceId,
              maxDevices: 3,
              issuedAt: now,
              expiresAt: now + 14 * 24 * 60 * 60 * 1000,
              periodEndAt: now + 30 * 24 * 60 * 60 * 1000,
            },
            signKey,
          );
          return new Response(JSON.stringify({ token, devices: [] }), { status: 200 });
        }
        if (url.endsWith('/v1/licenses/deactivate')) {
          if (b.licenseKey && b.targetDeviceId) {
            removedDevices.push(b.targetDeviceId);
            mode = 'monthly_ok';
            return new Response(
              JSON.stringify({
                ok: true,
                devices: [
                  { deviceId: 'old-2', deviceName: 'Old Mac 2', platform: 'darwin', activatedAt: now, lastSeenAt: now, current: false },
                  { deviceId: 'old-3', deviceName: 'Old Mac 3', platform: 'darwin', activatedAt: now, lastSeenAt: now, current: false },
                ],
              }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify({ error: 'missing key' }), { status: 400 });
        }
        if (url.endsWith('/v1/licenses/refresh')) {
          if (mode === 'expired') return new Response(JSON.stringify({ code: 'LICENSE_EXPIRED' }), { status: 403 });
          if (mode === 'not_activated') return new Response(JSON.stringify({ code: 'DEVICE_NOT_ACTIVATED' }), { status: 403 });
          return new Response(JSON.stringify({ error: 'unexpected' }), { status: 500 });
        }
        return new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 });
      },
    });
    signKey = active.privatePkcs8;
    const { req, licensing } = active;

    // 1. Air-gapped offline hr1. token paste works without network and hides online refresh (`canRefresh: false`).
    const offlineToken = await signLicensePayload(
      {
        v: 1,
        licenseId: 'lic-airgap',
        keyHint: 'HRPRO-••••-AIR1',
        plan: 'pro_perpetual',
        deviceId: licensing.deviceId(),
        maxDevices: 3,
        issuedAt: now,
        updatesUntil: '2027-12-31',
      },
      active.privatePkcs8,
    );
    const offlineRes = await req('POST', '/api/license/activate', { licenseKey: offlineToken });
    expect(offlineRes.status).toBe(200);
    const offlineView = (await offlineRes.json()) as LicenseView;
    expect(offlineView.tier).toBe('pro');
    expect(offlineView.canRefresh).toBe(false);
    expect(offlineView.canManageBilling).toBe(false);
    await req('POST', '/api/license/deactivate', {});

    // 2. 409 DEVICE_LIMIT_REACHED -> 4th device frees old-1 using licenseKey fallback, then activates cleanly.
    const rawKey = 'HRPRO-1111-2222-3333-M123';
    const limitRes = await req('POST', '/api/license/activate', { licenseKey: rawKey });
    expect(limitRes.status).toBe(409);
    const afterLimit = (await (await req('GET', '/api/license')).json()) as LicenseView;
    expect(afterLimit.devices).toHaveLength(3);

    // Without key, remote deactivation refuses with 400 (never silently succeeds).
    expect((await req('POST', '/api/license/deactivate', { deviceId: 'old-1' })).status).toBe(400);

    // With licenseKey fallback, remote deactivation succeeds and updates device list.
    const freeSlotRes = await req('POST', '/api/license/deactivate', { deviceId: 'old-1', licenseKey: rawKey });
    expect(freeSlotRes.status).toBe(200);
    expect(removedDevices).toEqual(['old-1']);
    expect(((await freeSlotRes.json()) as LicenseView).devices).toHaveLength(2);

    // Now activation succeeds on this 4th device.
    const actOk = await req('POST', '/api/license/activate', { licenseKey: rawKey });
    expect(actOk.status).toBe(200);
    expect(((await actOk.json()) as LicenseView).plan).toBe('pro_monthly');

    // 3. Server-confirmed LICENSE_EXPIRED immediately ends local grace while keeping billing portal access.
    mode = 'expired';
    expect((await req('POST', '/api/license/refresh', {})).status).toBe(403);
    const expiredView = (await (await req('GET', '/api/license')).json()) as LicenseView;
    expect(expiredView.tier).toBe('free');
    expect(expiredView.status).toBe('expired');
    expect(expiredView.canManageBilling).toBe(true);

    // 4. Server-confirmed DEVICE_NOT_ACTIVATED returns cleanly to Free (NOT falsely marked 'revoked').
    mode = 'not_activated';
    expect((await req('POST', '/api/license/refresh', {})).status).toBe(403);
    const deactView = (await (await req('GET', '/api/license')).json()) as LicenseView;
    expect(deactView.tier).toBe('free');
    expect(deactView.status).toBe('free');
    expect(deactView.canRefresh).toBe(false);
  });

  it('enforces Free team-member cap on savePlanAsPreset, confirm-plan, and independent topic branches', async () => {
    active = makeHarness();
    const { req, store, orchestrator, dir } = active;

    // Seed a 4-member conversation & pending Auto Team plan (e.g. created while Pro, now downgraded to Free).
    const convId = 'conv-downgraded';
    store.create({
      id: convId,
      title: 'Legacy Pro Team',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      agents: [makeAgent(1), makeAgent(2), makeAgent(3), makeAgent(4)],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: dir },
      messages: [
        {
          id: 'msg-user',
          author: { kind: 'user' },
          parts: [{ type: 'text', text: 'Hello team' }],
          status: 'done',
          createdAt: Date.now(),
        },
        {
          id: 'msg-agent',
          author: { kind: 'agent', agentId: 'a-1', name: 'Agent1', provider: 'claude' },
          parts: [{ type: 'text', text: 'Ready to help' }],
          status: 'done',
          createdAt: Date.now(),
        },
        {
          id: 'msg-plan',
          author: { kind: 'system' },
          parts: [{ type: 'text', text: 'Proposed 4-member team' }],
          status: 'done',
          createdAt: Date.now(),
          plan: {
            status: 'ready',
            source: 'custom',
            lead: { provider: 'claude' },
            name: 'Big Squad',
            description: 'Four members',
            awaitingConfirmation: true,
            agents: [makeAgent(1), makeAgent(2), makeAgent(3), makeAgent(4)],
            settings: { mode: 'roundtable', rounds: 1, maxHops: 4 },
          },
        },
      ],
      agentState: {},
      worktrees: {},
    });

    // Saving a 4-member plan as a preset is blocked in Free (402).
    const savePlanRes = await req('POST', `/api/conversations/${convId}/messages/msg-plan/save-plan`, { name: 'Big Squad' });
    expect(savePlanRes.status).toBe(402);

    // Confirming a pending 4-member plan after downgrade is blocked in Free (402).
    const confirmRes = await req('POST', `/api/conversations/${convId}/messages/msg-plan/confirm-plan`, { answer: 'confirm' });
    expect(confirmRes.status).toBe(402);

    // Branching as a new independent topic chat with 4 members is blocked in Free (402).
    const topicBranchRes = await req('POST', `/api/conversations/${convId}/messages/msg-agent/branch?kind=topic`, {});
    expect(topicBranchRes.status).toBe(402);

    // Effective team cap from Orchestrator respects Free ceiling.
    expect(orchestrator.drafts).toBeDefined();
    expect(active.licensing.effectiveMaxTeamAgents(8)).toBe(3);
  });
});
