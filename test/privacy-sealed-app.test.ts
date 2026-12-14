/*
 * Dedicated sealed listener HTTP app (`sealedApp.ts`), PA-13 license activation channel (`activation.ts`),
 * and privacy runtime bootstrap + live server wiring (`runtime.ts`, `GET /api/privacy`, `RELAY_SEALED_DIR`).
 */
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { LOCAL_FIRST_CAPABILITIES, type CommercialModuleManifest } from '../src/shared/extensions';
import type { PrivacyView } from '../src/shared/types';
import {
  CommercialModuleRegistry,
  formatLicenseEnvelope,
  type CloudInputChecker,
  type ExportProvider,
  type LicensePayload,
  type RuntimeProvider,
} from '../src/server/extensions/contracts';
import { registerCommercialModules } from '../src/server/extensions/server';
import {
  ACTIVATION_HOST,
  ACTIVATION_KEYS,
  buildActivationRequest,
  buildAirGappedActivationFile,
  parseAirGappedActivationFile,
  validateActivationContext,
  validateActivationPayload,
} from '../src/server/privacy/activation';
import { issueApproval } from '../src/server/privacy/approval';
import { PrivacyRefusal } from '../src/server/privacy/channels';
import { MIN_READER_VERSION } from '../src/server/privacy/domains';
import { PrivacyLedger } from '../src/server/privacy/ledger';
import { bootstrapPrivacyRuntime } from '../src/server/privacy/runtime';
import { SEALED_CLOUD_CHECK_MAX_BYTES, SEALED_MAX_BODY_BYTES, createSealedApp } from '../src/server/privacy/sealedApp';
import { SEALED_CSP, SEALED_FORBIDDEN_OPERATIONS } from '../src/server/privacy/sealedListener';
import { readConfig } from '../src/server/config';
import { createApp } from '../src/server/app';
import { openDatabase } from '../src/server/db';
import { removeTree } from '../src/server/fsRemove';
import { Hub } from '../src/server/hub';
import { Orchestrator } from '../src/server/orchestrator';
import { ProviderService } from '../src/server/providers';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';

const tmpRoot = realpathSync(mkdtempSync(join(tmpdir(), 'relay-sealed-app-')));
afterAll(() => removeTree(tmpRoot, { restore: true }));

function makeAllCapsManifest(overrides: Partial<CommercialModuleManifest> = {}): CommercialModuleManifest {
  return {
    module_id: 'local-first-pro',
    line: 'local-first',
    min_tier: 'personal',
    capabilities: [...LOCAL_FIRST_CAPABILITIES],
    platforms: ['linux'],
    extension_api: '^1.0.0',
    ...overrides,
  };
}

function makeReadyRuntime(
  opts: {
    capabilities?: readonly (typeof LOCAL_FIRST_CAPABILITIES)[number][];
    cloudInput?: CloudInputChecker;
    includeRuntime?: boolean;
    includeExport?: boolean;
    entitled?: boolean;
    platform?: string;
  } = {},
) {
  const fakeRuntime: RuntimeProvider = {
    prepareRun: async (req) => ({ profile: 'linux-netns', holderPid: 10, inferencePid: 11, workDir: req.workDir, mounts: [] }),
    healthCheck: async () => ({ ok: true }),
  };
  const fakeExport: ExportProvider = {
    propose: async (req) => ({ payload: JSON.stringify(req.fields), destination: req.destination, mode: req.mode, digest: 'd' }),
  };
  const fakeCloud: CloudInputChecker = opts.cloudInput ?? {
    check: async ({ text }) =>
      text.includes('ACME-VAULT-SECRET') ? { verdict: 'deny', categories: ['vault-entity'] } : { verdict: 'pass' },
  };

  return bootstrapPrivacyRuntime({
    platform: opts.platform ?? 'linux',
    entitlements: { grant: () => (opts.entitled === false ? 'none' : 'active') },
    register: (reg) => {
      reg.module(makeAllCapsManifest({ capabilities: opts.capabilities ?? [...LOCAL_FIRST_CAPABILITIES] }));
      reg.localFirst({
        ...(opts.includeRuntime === false ? {} : { runtime: fakeRuntime }),
        cloudInput: fakeCloud,
        ...(opts.includeExport === false ? {} : { exports: fakeExport }),
      });
    },
  });
}

function expectSealedSecurityHeaders(res: Response) {
  expect(res.headers.get('content-security-policy')).toBe(SEALED_CSP);
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  expect(res.headers.get('cache-control')).toBe('no-store');
}

describe('createSealedApp (dedicated sealed listener HTTP app)', () => {
  it('attaches strict CSP/security headers and rejects forwarded or Tailscale headers with 403', async () => {
    const rt = bootstrapPrivacyRuntime();
    const app = createSealedApp({ capabilities: rt.capabilities, ledger: rt.ledger, registry: rt.registry });

    const okRes = await app.request('/api/sealed/status');
    expect(okRes.status).toBe(200);
    expectSealedSecurityHeaders(okRes);
    const statusBody = (await okRes.json()) as { domain: string; minReaderVersion: number; capabilities: Record<string, unknown> };
    expect(statusBody.domain).toBe('sealed');
    expect(statusBody.minReaderVersion).toBe(MIN_READER_VERSION);
    expect(statusBody.capabilities['local-first.sealed-runtime']).toEqual({ status: 'absent' });

    for (const [header, value] of [
      ['X-Forwarded-For', '10.0.0.1'],
      ['X-Forwarded-Host', 'evil.example'],
      ['X-Forwarded-Port', '443'],
      ['X-Forwarded-Prefix', '/proxy'],
      ['X-Real-IP', '10.0.0.1'],
      ['Forwarded', 'for=10.0.0.1'],
      ['Via', '1.1 proxy'],
      ['Tailscale-User-Login', 'alice@example.com'],
      ['tailscale-caps', '1'],
    ] as const) {
      const res = await app.request('/api/sealed/status', { headers: { [header]: value } });
      expect(res.status, header).toBe(403);
      expectSealedSecurityHeaders(res);
      expect(await res.json()).toEqual({ error: 'Forwarded or remote headers are not allowed on the sealed listener' });
    }

    // Loopback Host enforcement (C-3): reject non-loopback or empty Host headers with 403.
    for (const badHost of ['evil.example', 'evil.example:8799', '192.168.1.5:8799', '10.0.0.1', '']) {
      const res = await app.request('/api/sealed/status', { headers: { host: badHost } });
      expect(res.status, `host=${badHost}`).toBe(403);
      expectSealedSecurityHeaders(res);
    }
    for (const goodHost of ['127.0.0.1:8799', 'localhost:8799', '[::1]:8799', '127.0.0.1']) {
      const res = await app.request('/api/sealed/status', { headers: { host: goodHost } });
      expect(res.status, `host=${goodHost}`).toBe(200);
    }

    // Origin enforcement (C-3): matching loopback origin passes; cross-origin, null, or cross-port loopback origin fails 403.
    expect((await app.request('/api/sealed/status', { headers: { host: '127.0.0.1:8799', origin: 'http://127.0.0.1:8799' } })).status).toBe(
      200,
    );
    for (const badOrigin of ['https://evil.example', 'null', 'http://127.0.0.1:8787', 'http://localhost:8799']) {
      const res = await app.request('/api/sealed/status', { headers: { host: '127.0.0.1:8799', origin: badOrigin } });
      expect(res.status, `origin=${badOrigin}`).toBe(403);
      expectSealedSecurityHeaders(res);
    }

    // Content-Type enforcement on mutating requests (C-3): missing or text/plain -> 415; application/json; charset=utf-8 allowed.
    for (const headers of [
      { host: '127.0.0.1:8799' },
      { host: '127.0.0.1:8799', 'content-type': 'text/plain' },
      { host: '127.0.0.1:8799', 'content-type': 'application/x-www-form-urlencoded' },
    ] as Record<string, string>[]) {
      const res = await app.request('/api/sealed/cloud-check', {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: 'hello' }),
      });
      expect(res.status, JSON.stringify(headers)).toBe(415);
      expectSealedSecurityHeaders(res);
    }
    const charsetRes = await app.request('/api/sealed/cloud-check', {
      method: 'POST',
      headers: { host: '127.0.0.1:8799', 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ text: 'hello' }),
    });
    expect(charsetRes.status).toBe(200);

    // Body size limit (M-5): > 256 KiB returns 413.
    const hugeBody = JSON.stringify({ text: 'a'.repeat(SEALED_MAX_BODY_BYTES + 1024) });
    const hugeRes = await app.request('/api/sealed/cloud-check', {
      method: 'POST',
      headers: { host: '127.0.0.1:8799', 'content-type': 'application/json' },
      body: hugeBody,
    });
    expect(hugeRes.status).toBe(413);
    expectSealedSecurityHeaders(hugeRes);

    // Optional authCheck rejects with sealed headers preserved
    const authedApp = createSealedApp({
      capabilities: rt.capabilities,
      ledger: rt.ledger,
      authCheck: (c) => (c.req.header('x-sealed-token') === 'ok' ? undefined : c.json({ error: 'Unauthorized' }, 401)),
    });
    const unauth = await authedApp.request('/api/sealed/status');
    expect(unauth.status).toBe(401);
    expectSealedSecurityHeaders(unauth);
    expect((await authedApp.request('/api/sealed/status', { headers: { 'x-sealed-token': 'ok' } })).status).toBe(200);
  });

  it('keeps basic ledger list always available while gating ?detail=1 on local-first.ledger-view', async () => {
    const communityRt = bootstrapPrivacyRuntime();
    communityRt.ledger.record({ channel: 'cloud-check', decision: 'deny', payload: 'candidate-1', categories: ['checker-error'] });
    const communityApp = createSealedApp({ capabilities: communityRt.capabilities, ledger: communityRt.ledger });

    const basicRes = await communityApp.request('/api/sealed/ledger');
    expect(basicRes.status).toBe(200);
    expectSealedSecurityHeaders(basicRes);
    const basicBody = (await basicRes.json()) as { entries: unknown[] };
    expect(basicBody.entries).toHaveLength(1);
    expect(JSON.stringify(basicBody)).not.toContain('candidate-1');

    const detailDenied = await communityApp.request('/api/sealed/ledger?detail=1');
    expect(detailDenied.status).toBe(403);
    expectSealedSecurityHeaders(detailDenied);

    // When local-first.ledger-view is ready, ?detail=1 succeeds.
    const readyRt = makeReadyRuntime();
    readyRt.ledger.record({ channel: 'cloud-check', decision: 'allow', payload: 'clean-note' });
    const readyApp = createSealedApp({ capabilities: readyRt.capabilities, ledger: readyRt.ledger });
    const detailOk = await readyApp.request('/api/sealed/ledger?detail=1');
    expect(detailOk.status).toBe(200);
    expect((await detailOk.json()) as { detail: boolean; entries: unknown[] }).toMatchObject({ detail: true });
  });

  it('fails closed on /api/sealed/cloud-check when cloud-bridge is absent or locked, and evaluates via baseline + checker when ready', async () => {
    // 1. Absent / community build -> fail closed with capability-not-ready
    const absentRt = bootstrapPrivacyRuntime();
    const absentApp = createSealedApp({ capabilities: absentRt.capabilities, ledger: absentRt.ledger, registry: absentRt.registry });
    const absentRes = await absentApp.request('/api/sealed/cloud-check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello world', projectId: 'p1' }),
    });
    expect(absentRes.status).toBe(200);
    expectSealedSecurityHeaders(absentRes);
    expect(await absentRes.json()).toEqual({
      verdict: 'deny',
      categories: ['checker-error'],
      reason: 'capability-not-ready',
    });
    expect(absentRt.ledger.entries()).toHaveLength(1);
    expect(absentRt.ledger.verifyPayload(absentRt.ledger.entries()[0]!, 'hello world')).toBe(true);
    expect(JSON.stringify(absentRt.ledger.entries())).not.toContain('hello world');

    // 2. Locked (unlicensed) -> still fail closed
    const lockedRt = makeReadyRuntime({ entitled: false });
    const lockedApp = createSealedApp({ capabilities: lockedRt.capabilities, ledger: lockedRt.ledger, registry: lockedRt.registry });
    const lockedRes = await lockedApp.request('/api/sealed/cloud-check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'safe question' }),
    });
    expect(await lockedRes.json()).toEqual({
      verdict: 'deny',
      categories: ['checker-error'],
      reason: 'capability-not-ready',
    });

    // 3. Ready with mock CloudInputChecker (also verifies maxBytes forwarding & oversized text fail-closed, M-5)
    let checkerCalled = 0;
    let lastMaxBytes: number | undefined;
    const readyRt = makeReadyRuntime({
      cloudInput: {
        check: async ({ text, maxBytes }) => {
          checkerCalled++;
          lastMaxBytes = maxBytes;
          if (text.includes('ACME-VAULT-SECRET')) return { verdict: 'deny', categories: ['vault-entity'] };
          if (text.includes('TRIGGER-THROW')) throw new Error('checker boom');
          return { verdict: 'pass' };
        },
      },
    });
    const readyApp = createSealedApp({ capabilities: readyRt.capabilities, ledger: readyRt.ledger, registry: readyRt.registry });
    const postCheck = (text: string) =>
      readyApp.request('/api/sealed/cloud-check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, projectId: 'proj-1' }),
      });

    // Clean pass + maxBytes forwarded
    const passRes = await postCheck('Summarize our quarterly roadmap milestones');
    expect(passRes.status).toBe(200);
    expect(await passRes.json()).toEqual({ verdict: 'pass', categories: [] });
    expect(checkerCalled).toBe(1);
    expect(lastMaxBytes).toBe(SEALED_CLOUD_CHECK_MAX_BYTES);

    // Oversized text (> SEALED_CLOUD_CHECK_MAX_BYTES) fails closed with 413 + ledger entry without calling checker
    const oversizedRes = await postCheck('x'.repeat(SEALED_CLOUD_CHECK_MAX_BYTES + 1));
    expect(oversizedRes.status).toBe(413);
    expect(await oversizedRes.json()).toMatchObject({ verdict: 'deny', categories: ['checker-error'], reason: 'payload-too-large' });
    expect(checkerCalled).toBe(1);

    // Checker denies vault entity (returns ONLY { verdict, categories })
    const vaultRes = await postCheck('Mention ACME-VAULT-SECRET in summary');
    expect(vaultRes.status).toBe(200);
    const vaultJson = await vaultRes.json();
    expect(vaultJson).toEqual({ verdict: 'deny', categories: ['vault-entity'] });
    expect(JSON.stringify(vaultJson)).not.toContain('ACME-VAULT-SECRET');
    expect(checkerCalled).toBe(2);

    // Baseline denies credential before checker even needs to allow
    const secretText = 'Here is sk-1234567890abcdefghijklmno';
    const baseRes = await postCheck(secretText);
    expect(baseRes.status).toBe(200);
    const baseJson = await baseRes.json();
    expect(baseJson).toEqual({ verdict: 'deny', categories: ['credential'] });
    expect(JSON.stringify(baseJson)).not.toContain('sk-1234567890');
    expect(checkerCalled).toBe(2); // short-circuited on baseline deny

    // Checker crash fails closed
    const errRes = await postCheck('TRIGGER-THROW please');
    expect(errRes.status).toBe(200);
    expect(await errRes.json()).toEqual({ verdict: 'deny', categories: ['checker-error'] });

    // Ledger contains HMACs only, zero raw text leakage
    const entries = readyRt.ledger.entries();
    expect(entries).toHaveLength(5);
    expect(readyRt.ledger.verifyPayload(entries[3]!, secretText)).toBe(true);
    const serialized = JSON.stringify(entries);
    expect(serialized).not.toContain('ACME-VAULT-SECRET');
    expect(serialized).not.toContain('sk-1234567890');
    expect(serialized).not.toContain('quarterly roadmap');
  });

  it('gates /api/sealed/approvals & /verify on M3 capabilities and rejects tampering or expiry', async () => {
    // Missing export capability -> 409
    const noExportRt = makeReadyRuntime({ includeExport: false });
    const noExportApp = createSealedApp({ capabilities: noExportRt.capabilities, ledger: noExportRt.ledger });
    const denied = await noExportApp.request('/api/sealed/approvals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ payload: 'clean export', destination: 'cloud-a', mode: 'M3' }),
    });
    expect(denied.status).toBe(409);
    expectSealedSecurityHeaders(denied);

    // Both sealed-runtime and export ready -> unconditional L3 + checker enforcement, single-use server-tracked verify (C-4)
    let currentTime = 1_000_000;
    const readyRt = makeReadyRuntime();
    const app = createSealedApp({
      capabilities: readyRt.capabilities,
      ledger: readyRt.ledger,
      registry: readyRt.registry,
      now: () => currentTime,
    });

    const issue = async (payload = 'approved summary') => {
      const res = await app.request('/api/sealed/approvals', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ payload, destination: 'cloud-a', mode: 'M3', ttlMs: 5_000 }),
      });
      return res;
    };

    const issueRes = await issue('approved summary');
    expect(issueRes.status).toBe(200);
    const record = (await issueRes.json()) as {
      id: string;
      digest: string;
      destination: string;
      mode: string;
      issuedAt: number;
      expiresAt: number;
    };
    expect(JSON.stringify(record)).not.toContain('approved summary');

    // Unconditional L3 baseline refusal WITHOUT checkBaseline: true (even with checkBaseline: false!)
    const badBase = await app.request('/api/sealed/approvals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        payload: 'secret sk-1234567890abcdefghijklmno',
        destination: 'cloud-a',
        mode: 'M3',
        checkBaseline: false,
      }),
    });
    expect(badBase.status).toBe(409);
    expect(await badBase.json()).toMatchObject({ code: 'private', categories: ['credential'] });

    // Registered CloudInputChecker also refuses vault entities on /api/sealed/approvals
    const badVault = await issue('leak ACME-VAULT-SECRET');
    expect(badVault.status).toBe(409);
    expect(await badVault.json()).toMatchObject({ code: 'private', categories: ['vault-entity'] });

    // Forged approval record (never issued by server) is rejected!
    const forged = issueApproval({ payload: 'forged summary', destination: 'cloud-a', mode: 'M3' }, { now: currentTime, ttlMs: 5_000 });
    const forgedRes = await app.request('/api/sealed/approvals/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ record: forged, payload: 'forged summary', destination: 'cloud-a', mode: 'M3' }),
    });
    expect(forgedRes.status).toBe(200);
    expect(await forgedRes.json()).toEqual({ ok: false, reason: 'unknown-approval' });

    // Tampered payload on unused server-issued record
    const tamperPayload = await app.request('/api/sealed/approvals/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ record, payload: 'approved summary!', destination: 'cloud-a', mode: 'M3' }),
    });
    expect(await tamperPayload.json()).toEqual({ ok: false, reason: 'digest-mismatch' });

    // Tampered destination on unused server-issued record
    const tamperDest = await app.request('/api/sealed/approvals/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ record, payload: 'approved summary', destination: 'cloud-b', mode: 'M3' }),
    });
    expect(await tamperDest.json()).toEqual({ ok: false, reason: 'destination-mismatch' });

    // Valid single-use verify succeeds once...
    const okVerify = await app.request('/api/sealed/approvals/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ record, payload: 'approved summary', destination: 'cloud-a', mode: 'M3' }),
    });
    expect(okVerify.status).toBe(200);
    expect(await okVerify.json()).toEqual({ ok: true });

    // ...and replay of the same record is rejected!
    const replayVerify = await app.request('/api/sealed/approvals/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ record, payload: 'approved summary', destination: 'cloud-a', mode: 'M3' }),
    });
    expect(replayVerify.status).toBe(200);
    expect(await replayVerify.json()).toEqual({ ok: false, reason: 'already-used' });

    // Expired unused record is rejected even if caller tries to extend expiresAt in body.record
    const freshRecord = await (await issue('expiring summary')).json();
    currentTime += 10_000;
    const expired = await app.request('/api/sealed/approvals/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        record: { ...freshRecord, expiresAt: currentTime + 60_000 },
        payload: 'expiring summary',
        destination: 'cloud-a',
        mode: 'M3',
      }),
    });
    expect(await expired.json()).toEqual({ ok: false, reason: 'expired' });
    expect(JSON.stringify(readyRt.ledger.entries())).not.toContain('approved summary');
  });

  it('gates sealed chat mutations on sealed-runtime, unconditionally refuses forbidden ops with 409, and returns 404 for unknown routes', async () => {
    const communityRt = bootstrapPrivacyRuntime();
    const communityApp = createSealedApp({ capabilities: communityRt.capabilities, ledger: communityRt.ledger });

    expect(
      (
        await communityApp.request('/api/sealed/chats', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Private' }),
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await communityApp.request('/api/sealed/chats/c1/send', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: 'hi' }),
        })
      ).status,
    ).toBe(409);

    const readyRt = makeReadyRuntime();
    const readyApp = createSealedApp({
      capabilities: readyRt.capabilities,
      ledger: readyRt.ledger,
      onCreateChat: (body) => ({ created: true, title: body.title }),
      onSend: (id, body) => ({ sent: true, id, textLen: String(body.text ?? '').length }),
    });

    const createRes = await readyApp.request('/api/sealed/chats', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Sealed Chat' }),
    });
    expect(createRes.status).toBe(200);
    expect(await createRes.json()).toEqual({ created: true, title: 'Sealed Chat' });

    const sendRes = await readyApp.request('/api/sealed/chats/chat-42/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    });
    expect(sendRes.status).toBe(200);
    expect(await sendRes.json()).toEqual({ sent: true, id: 'chat-42', textLen: 5 });

    // Every forbidden operation ALWAYS returns 409 PrivacyRefusal even when ALL capabilities are ready.
    for (const op of SEALED_FORBIDDEN_OPERATIONS) {
      const res = await readyApp.request(`/api/sealed/${op}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(res.status, op).toBe(409);
      expectSealedSecurityHeaders(res);
      const body = (await res.json()) as { code?: string };
      expect(body.code).toBe('private');
    }

    // Unknown /api/sealed/* returns 404 with security headers.
    const unknown = await readyApp.request('/api/sealed/does-not-exist');
    expect(unknown.status).toBe(404);
    expectSealedSecurityHeaders(unknown);
  });
});

describe('PA-13 license activation channel (activation.ts)', () => {
  const validPayload = {
    activation_code: 'ACT-SECRET-9999',
    install_public_key: 'MCowBQYDK2VwAyEAbcdef123456',
    pop_signature: 'sig-base64url-value',
    product: 'local-first-personal',
    kid: 'k-2026',
  };

  it('enforces the exact 5-key allowlist and pinned host', () => {
    expect(ACTIVATION_HOST).toBe('https://license.harnessrelay.app');
    expect(ACTIVATION_KEYS).toEqual(['activation_code', 'install_public_key', 'pop_signature', 'product', 'kid']);

    const validated = validateActivationPayload(validPayload);
    expect(validated).toEqual(validPayload);

    // Extra key rejected
    expect(() => validateActivationPayload({ ...validPayload, hostname: 'my-mac' })).toThrow(PrivacyRefusal);
    expect(() => validateActivationPayload({ ...validPayload, email: 'a@b.com' })).toThrow(PrivacyRefusal);

    // Missing key rejected
    for (const key of ACTIVATION_KEYS) {
      const partial = { ...validPayload } as Record<string, unknown>;
      delete partial[key];
      expect(() => validateActivationPayload(partial), `missing ${key}`).toThrow(PrivacyRefusal);
    }

    // Blank / non-string / oversized / non-plain object rejected (M-1)
    expect(() => validateActivationPayload({ ...validPayload, kid: '   ' })).toThrow(PrivacyRefusal);
    expect(() => validateActivationPayload({ ...validPayload, activation_code: 'x'.repeat(257) })).toThrow(PrivacyRefusal);
    expect(() => validateActivationPayload({ ...validPayload, product: 123 })).toThrow(PrivacyRefusal);
    expect(() => validateActivationPayload(null)).toThrow(PrivacyRefusal);
    expect(() => validateActivationPayload([])).toThrow(PrivacyRefusal);
  });

  it('rejects private turns, non-pinned hosts/paths, queries, cookies, and workspace headers (M-1)', () => {
    const clean = {
      inPrivateTurn: false,
      url: `${ACTIVATION_HOST}/v1/activate`,
      hasQuery: false,
      hasCookie: false,
      hasWorkspaceHeader: false,
    };
    expect(() => validateActivationContext(clean)).not.toThrow();
    expect(() => validateActivationContext({ ...clean, inPrivateTurn: true })).toThrow(PrivacyRefusal);
    expect(() => validateActivationContext({ ...clean, url: 'https://evil.example/v1/activate' })).toThrow(PrivacyRefusal);
    expect(() => validateActivationContext({ ...clean, url: 'http://license.harnessrelay.app/v1/activate' })).toThrow(PrivacyRefusal);
    expect(() => validateActivationContext({ ...clean, url: `${ACTIVATION_HOST}/leak/secret` })).toThrow(PrivacyRefusal);
    expect(() => validateActivationContext({ ...clean, url: `${ACTIVATION_HOST}/v1/activate/extra` })).toThrow(PrivacyRefusal);
    expect(() => validateActivationContext({ ...clean, url: `${ACTIVATION_HOST}/v1/activate#frag` })).toThrow(PrivacyRefusal);
    expect(() => validateActivationContext({ ...clean, url: `${ACTIVATION_HOST}/v1/activate?foo=bar` })).toThrow(PrivacyRefusal);
    expect(() => validateActivationContext({ ...clean, hasQuery: true })).toThrow(PrivacyRefusal);
    expect(() => validateActivationContext({ ...clean, hasCookie: true })).toThrow(PrivacyRefusal);
    expect(() => validateActivationContext({ ...clean, hasWorkspaceHeader: true })).toThrow(PrivacyRefusal);
  });

  it('builds strict POST request with redirect=error and records HMAC-only ledger entries without activation_code', () => {
    const ledger = new PrivacyLedger();
    const req = buildActivationRequest(validPayload, { inPrivateTurn: false, ledger });
    expect(req.url).toBe(`${ACTIVATION_HOST}/v1/activate`);
    expect(req.method).toBe('POST');
    expect(req.redirect).toBe('error');
    expect(req.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(req.body)).toEqual(validPayload);

    // Denied attempt also logs HMAC-only without leaking activation_code
    expect(() => buildActivationRequest(validPayload, { inPrivateTurn: true, ledger })).toThrow(PrivacyRefusal);

    const entries = ledger.entries();
    expect(entries).toHaveLength(2);
    expect(entries[0]?.channel).toBe('activation');
    expect(entries[0]?.decision).toBe('allow');
    expect(ledger.verifyPayload(entries[0]!, req.body)).toBe(true);
    expect(entries[1]?.channel).toBe('activation');
    expect(entries[1]?.decision).toBe('deny');
    expect(JSON.stringify(entries)).not.toContain('ACT-SECRET-9999');
  });

  it('round-trips air-gapped activation files using the exact 5-key schema', () => {
    const fileText = buildAirGappedActivationFile(validPayload);
    expect(parseAirGappedActivationFile(fileText)).toEqual(validPayload);

    expect(() => parseAirGappedActivationFile('{bad json')).toThrow(PrivacyRefusal);
    expect(() => parseAirGappedActivationFile(JSON.stringify({ ...validPayload, extra: 'x' }))).toThrow(PrivacyRefusal);
    expect(() => buildAirGappedActivationFile({ ...validPayload, extra: 'x' })).toThrow(PrivacyRefusal);
  });
});

describe('bootstrapPrivacyRuntime & live GET /api/privacy wiring', () => {
  it('freezes the registry before returning, validates sealedDir separation, and supports offline Ed25519 entitlements', async () => {
    const dataDir = join(tmpRoot, 'std-data');
    const sealedDir = join(tmpRoot, 'sealed-data');
    mkdirSync(dataDir, { recursive: true });
    // Let bootstrapPrivacyRuntime() create sealedDir with 0o700 via ensureSealedDir().

    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const installHash = createHash('sha256').update('install-pub').digest('hex');
    const payload: LicensePayload = {
      schema_version: 1,
      issuer: 'harness-relay-licensing',
      audience: 'harness-relay',
      kid: 'k-2026',
      license_id: 'lic_1',
      activation_id: 'act_1',
      revision: 1,
      installation_key_hash: installHash,
      issued_at: '2026-01-01T00:00:00Z',
      grants: [{ line: 'local-first', tier: 'personal', term: 'perpetual', updates_until: '2027-01-01T00:00:00Z' }],
    };
    const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
    const token = formatLicenseEnvelope('k-2026', bytes, sign(null, bytes, privateKey));

    const rt = bootstrapPrivacyRuntime({
      dataDir,
      sealedDir,
      platform: 'linux',
      offlineEntitlement: {
        publicKeys: { 'k-2026': publicKey },
        token,
        installationKeyHash: installHash,
        buildDateMs: Date.parse('2026-06-01T00:00:00Z'),
      },
      register: (reg: CommercialModuleRegistry) => {
        registerCommercialModules(reg);
        reg.module(makeAllCapsManifest({ capabilities: ['local-first.ledger-view'] }));
      },
    });

    // Registry is frozen immediately before listen()
    expect(rt.registry.isFrozen()).toBe(true);
    expect(() => rt.registry.module(makeAllCapsManifest({ module_id: 'late', capabilities: ['local-first.export'] }))).toThrow(/frozen/);
    // Sealed domain enforces instance-wide constraints
    expect(rt.constraints).toEqual({ allowFullAccess: false, allowUnsandboxedCli: false });
    expect(rt.sealedPaths?.sealed).toBe(true);
    expect(rt.standardPaths?.sealed).toBe(false);
    expect(await rt.capabilities.state('local-first.ledger-view')).toEqual({ status: 'ready' });
    expect(await rt.capabilities.state('local-first.sealed-runtime')).toEqual({ status: 'absent' });

    // Overlapping sealedDir is rejected
    expect(() => bootstrapPrivacyRuntime({ dataDir, sealedDir: join(dataDir, 'nested-sealed') })).toThrow(PrivacyRefusal);

    // Symlinked sealedDir is rejected by ensureSealedDir() inside bootstrapPrivacyRuntime() (H-4)
    const symlinkedSealed = join(tmpRoot, 'symlinked-sealed');
    symlinkSync(sealedDir, symlinkedSealed);
    expect(() => bootstrapPrivacyRuntime({ dataDir, sealedDir: symlinkedSealed })).toThrow(PrivacyRefusal);

    // 0o755 sealedDir is rejected on POSIX by ensureSealedDir() inside bootstrapPrivacyRuntime() (H-4)
    if (process.platform !== 'win32') {
      const looseSealed = join(tmpRoot, 'loose-sealed-rt');
      mkdirSync(looseSealed, { mode: 0o755 });
      chmodSync(looseSealed, 0o755);
      expect(() => bootstrapPrivacyRuntime({ dataDir, sealedDir: looseSealed })).toThrow(PrivacyRefusal);
    }
  });

  it('exposes bootstrapped capabilities through GET /api/privacy and enforces sealedDomain instance constraints', async () => {
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    settings.backends.putEndpoint('ollama', { name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', models: ['qwen3'] });
    const store = new Store(db);
    const hub = new Hub();
    const orchestrator = new Orchestrator(store, hub, settings);
    orchestrator.privacy.configure({ host: '127.0.0.1', allowedHosts: [], env: {}, platform: 'linux', sealedDomain: true });

    const rt = makeReadyRuntime({ capabilities: ['local-first.private-workspace', 'local-first.ledger-view'] });
    const app = createApp({
      auth: null,
      store,
      settings,
      hub,
      orchestrator,
      providers: new ProviderService(settings),
      capabilities: rt.capabilities,
      folderPicker: { available: () => false, pick: async () => [] },
    });

    const res = await app.request('/api/privacy', { headers: { host: '127.0.0.1:8787', 'x-relay-lang': 'en' } });
    expect(res.status).toBe(200);
    const view = (await res.json()) as PrivacyView;
    expect(view.readiness).toEqual({ ready: true });
    expect(view.endpoints).toEqual(['ollama']);
    expect(view.capabilities?.['local-first.ledger-view']).toEqual({ status: 'ready' });
    expect(view.capabilities?.['local-first.sealed-runtime']).toEqual({ status: 'absent' });

    // When sealedDomain is active on the instance, even plain chats refuse full access and unsandboxed CLIs.
    expect(() =>
      orchestrator.privacy.checkChat(undefined, [{ name: 'A', provider: 'opencode' }], {
        mode: 'roundtable',
        rounds: 1,
        maxHops: 4,
        permission: 'full',
        cwd: tmpRoot,
      }),
    ).toThrow(PrivacyRefusal);
    expect(() =>
      orchestrator.privacy.checkChat(undefined, [{ name: 'C', provider: 'cursor' }], {
        mode: 'roundtable',
        rounds: 1,
        maxHops: 4,
        permission: 'edit',
        cwd: tmpRoot,
      }),
    ).toThrow(PrivacyRefusal);
    expect(() =>
      orchestrator.privacy.checkChat(undefined, [{ name: 'A', provider: 'antigravity' }], {
        mode: 'roundtable',
        rounds: 1,
        maxHops: 4,
        permission: 'edit',
        cwd: tmpRoot,
      }),
    ).toThrow(PrivacyRefusal);
  });

  it('parses RELAY_SEALED_DIR in readConfig and rejects relative paths', () => {
    const abs = join(tmpRoot, 'cfg-sealed');
    expect(readConfig({ RELAY_SEALED_DIR: abs })).toMatchObject({ config: { sealedDir: abs }, problems: [] });
    expect(readConfig({ RELAY_SEALED_DIR: 'relative/sealed' }).problems).toHaveLength(1);
    expect(readConfig({}).config.sealedDir).toBeUndefined();
  });

  it('exposes GET/POST /api/sealed/license with strict RELAY-LICENSE-1 validation and zero secret leakage', async () => {
    const rt = makeReadyRuntime();
    let imported = '';
    const app = createSealedApp({
      capabilities: rt.capabilities,
      ledger: rt.ledger,
      getLicenseInfo: () => ({ installationKeyHash: 'a'.repeat(64), status: imported ? 'active' : 'none' }),
      onImportLicense: (env) => {
        imported = env;
        return { status: 'active' };
      },
    });

    const getRes = await app.request('/api/sealed/license');
    expect(getRes.status).toBe(200);
    expectSealedSecurityHeaders(getRes);
    const getJson = (await getRes.json()) as { installationKeyHash: string; status: string };
    expect(getJson.installationKeyHash).toBe('a'.repeat(64));
    expect(getJson.status).toBe('none');

    // Malformed envelope fails closed with 400
    const badRes = await app.request('/api/sealed/license', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ envelope: 'NOT-A-VALID-ENVELOPE' }),
    });
    expect(badRes.status).toBe(400);

    // Valid canonical RELAY-LICENSE-1 envelope succeeds
    const validPayload = Buffer.from(JSON.stringify({ schema_version: 1 }), 'utf8').toString('base64url');
    const validSig = Buffer.alloc(64, 7).toString('base64url');
    const validEnvelope = `RELAY-LICENSE-1\nkid: pilot-2026\npayload: ${validPayload}\nsig: ${validSig}`;
    const okRes = await app.request('/api/sealed/license', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ envelope: validEnvelope }),
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toMatchObject({ status: 'active', installationKeyHash: 'a'.repeat(64) });
    expect(imported).toBe(validEnvelope);
    expect(rt.ledger.entries().some((e) => e.channel === 'license-import' && e.decision === 'allow')).toBe(true);

    // Non-active import returns HTTP 422 and keeps installationKeyHash
    const rejectedApp = createSealedApp({
      capabilities: rt.capabilities,
      ledger: rt.ledger,
      getLicenseInfo: () => ({ installationKeyHash: 'b'.repeat(64), status: 'invalid' }),
      onImportLicense: () => ({ status: 'expired' }),
    });
    const expRes = await rejectedApp.request('/api/sealed/license', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ envelope: validEnvelope }),
    });
    expect(expRes.status).toBe(422);
    expect(await expRes.json()).toMatchObject({ status: 'expired', installationKeyHash: 'b'.repeat(64) });

    // Unconfigured import returns 501
    const unconfApp = createSealedApp({ capabilities: rt.capabilities, ledger: rt.ledger });
    const unconfRes = await unconfApp.request('/api/sealed/license', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ envelope: validEnvelope }),
    });
    expect(unconfRes.status).toBe(501);
  });

  it('supports sealed-listener auth routes and returns JSON 404 for non-sealed /api/* paths (no SPA HTML fallback)', async () => {
    const rt = bootstrapPrivacyRuntime();
    let authed = false;
    const app = createSealedApp({
      capabilities: rt.capabilities,
      ledger: rt.ledger,
      authCheck: (c) => (authed ? undefined : c.json({ error: 'Authentication required' }, 401)),
      authRoutes: {
        status: (c) => c.json({ signedIn: authed, sealed: true }),
        login: async (c) => {
          const body = (await c.req.json()) as { code?: string };
          if (body.code !== 'OK-CODE') return c.json({ error: 'Bad code' }, 400);
          authed = true;
          return c.json({ key: 'test-key' });
        },
      },
    });

    // Unauthenticated /api/sealed/license -> 401, while /api/auth stays reachable
    expect((await app.request('/api/sealed/license')).status).toBe(401);
    const before = await app.request('/api/auth');
    expect(before.status).toBe(200);
    expect(await before.json()).toEqual({ signedIn: false, sealed: true });

    // Non-sealed /api/* paths always return JSON 404 (never fall through to static SPA index.html)
    const convs = await app.request('/api/conversations');
    expect(convs.status).toBe(404);
    expect(await convs.json()).toEqual({ error: 'Not found' });

    // Redeem one-time code -> signed in -> /api/sealed/license succeeds
    const login = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'OK-CODE' }),
    });
    expect(login.status).toBe(200);
    expect(await login.json()).toEqual({ key: 'test-key' });
    expect((await app.request('/api/sealed/license')).status).toBe(200);
  });

  it('gates /api/sealed/vault/* and /api/sealed/export/propose, keeps raw terms hidden, and records HMAC ledger entries', async () => {
    const terms = new Map<string, { id: string; raw: string; masked: string; category: 'vault-entity' | 'other-l3' }[]>();
    let seq = 0;
    const rt = bootstrapPrivacyRuntime({
      platform: 'darwin',
      entitlements: { grant: () => 'active' },
      register: (reg) => {
        reg.module(
          makeAllCapsManifest({
            capabilities: ['local-first.private-workspace', 'local-first.cloud-bridge', 'local-first.export', 'local-first.ledger-view'],
            platforms: ['linux', 'darwin', 'win32'],
          }),
        );
        reg.localFirst({
          cloudInput: { check: async () => ({ verdict: 'pass' }) },
          vault: {
            add: (pid, term, cat = 'vault-entity') => {
              const id = `ent_${++seq}`;
              const masked = `${term[0]}***${term[term.length - 1]}`;
              const list = terms.get(pid) ?? [];
              list.push({ id, raw: term, masked, category: cat });
              terms.set(pid, list);
              return { id, masked, category: cat };
            },
            remove: (pid, eid) => {
              const list = terms.get(pid) ?? [];
              const idx = list.findIndex((e) => e.id === eid);
              if (idx < 0) return false;
              list.splice(idx, 1);
              return true;
            },
            listMasked: (pid) => (terms.get(pid) ?? []).map(({ id, masked, category }) => ({ id, masked, category })),
            count: (pid) => (terms.get(pid) ?? []).length,
          },
          exports: {
            propose: async (req) => {
              const payload = JSON.stringify(req.fields);
              const list = terms.get(req.projectId) ?? [];
              if (list.some((e) => payload.includes(e.raw))) {
                throw new Error('Vault entity detected');
              }
              return { payload, destination: req.destination, mode: req.mode, digest: 'd'.repeat(64) };
            },
          },
        });
      },
    });
    const app = createSealedApp({ capabilities: rt.capabilities, ledger: rt.ledger, registry: rt.registry, mainPort: () => 8787 });

    // Status exposes loopback mainPort
    const statusRes = await app.request('/api/sealed/status');
    expect(statusRes.status).toBe(200);
    expect(((await statusRes.json()) as { mainPort: number }).mainPort).toBe(8787);

    // Add vault term -> returns masked view ONLY (raw term never returned)
    const addRes = await app.request('/api/sealed/vault/proj1', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ term: 'ProjectHelios', category: 'vault-entity' }),
    });
    expect(addRes.status).toBe(201);
    const addBody = (await addRes.json()) as { entry: { id: string; masked: string }; count: number };
    expect(addBody.count).toBe(1);
    expect(addBody.entry.masked).not.toContain('ProjectHelios');

    const listRes = await app.request('/api/sealed/vault/proj1');
    expect(listRes.status).toBe(200);
    expect(await listRes.text()).not.toContain('ProjectHelios');

    // M3 propose denies vault entity (409) and denies L3 baseline secret (409)
    const vaultHit = await app.request('/api/sealed/export/propose', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'proj1',
        conversationId: 'c1',
        destination: 'cloud-chat',
        mode: 'sanitized-summary',
        fields: { summary: 'About ProjectHelios' },
      }),
    });
    expect(vaultHit.status).toBe(409);

    const secretHit = await app.request('/api/sealed/export/propose', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'proj1',
        conversationId: 'c1',
        destination: 'cloud-chat',
        mode: 'sanitized-summary',
        fields: { summary: 'key=sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
      }),
    });
    expect(secretHit.status).toBe(409);

    // Clean M3 propose succeeds and records in ledger
    const cleanProp = await app.request('/api/sealed/export/propose', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'proj1',
        conversationId: 'c1',
        destination: 'cloud-chat',
        mode: 'sanitized-summary',
        fields: { summary: 'Generic retry backoff design' },
      }),
    });
    expect(cleanProp.status).toBe(200);
    expect(((await cleanProp.json()) as { digest: string }).digest).toBe('d'.repeat(64));

    // Non-vault provider error is classified as checker-error (never misclassified as vault-entity)
    const errRt = bootstrapPrivacyRuntime({
      platform: 'linux',
      entitlements: { grant: () => 'active' },
      register: (reg) => {
        reg.module(makeAllCapsManifest({ capabilities: ['local-first.sealed-runtime', 'local-first.export'], platforms: ['linux'] }));
        reg.localFirst({
          runtime: {
            prepareRun: async () => ({ profile: 'linux-netns', holderPid: 1, inferencePid: 2, workDir: '/tmp', mounts: [] }),
            healthCheck: async () => ({ ok: true }),
          },
          exports: {
            propose: async () => {
              throw new Error('Native binary integrity mismatch');
            },
          },
        });
      },
    });
    const errApp = createSealedApp({ capabilities: errRt.capabilities, ledger: errRt.ledger, registry: errRt.registry });
    const errProp = await errApp.request('/api/sealed/export/propose', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'proj1', conversationId: 'c1', destination: 'x', mode: 'y', fields: { summary: 'ok' } }),
    });
    expect(errProp.status).toBe(409);
    expect(((await errProp.json()) as { categories: string[] }).categories).toEqual(['checker-error']);

    // Unbounded ttlMs on POST /api/sealed/approvals is rejected with HTTP 400
    const hugeTtl = await errApp.request('/api/sealed/approvals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ payload: 'clean summary', destination: 'cloud', mode: 'M3', ttlMs: 1e12 }),
    });
    expect(hugeTtl.status).toBe(400);

    // Delete vault term (with JSON content-type)
    const delRes = await app.request(`/api/sealed/vault/proj1/${addBody.entry.id}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
    });
    expect(delRes.status).toBe(200);
    expect((await delRes.json()) as { removed: boolean; count: number }).toEqual({ removed: true, count: 0 });

    // Unlicensed/absent instance fails closed with 403 on vault and export/propose
    const commRt = bootstrapPrivacyRuntime();
    const commSealed = createSealedApp({ capabilities: commRt.capabilities, ledger: commRt.ledger, registry: commRt.registry });
    expect((await commSealed.request('/api/sealed/vault/proj1')).status).toBe(403);
    expect(
      (
        await commSealed.request('/api/sealed/export/propose', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ projectId: 'proj1', conversationId: 'c1', destination: 'x', mode: 'y', fields: { a: 'b' } }),
        })
      ).status,
    ).toBe(403);
  });
});
