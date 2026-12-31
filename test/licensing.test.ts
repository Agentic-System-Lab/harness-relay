import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { chatUpdate } from '../desktop/src/update';
import { signLicensePayload } from '../licensing/worker';
import { verifyLicenseToken } from '../src/server/licensing';
import {
  FREE_QUOTAS,
  LICENSE_QUOTA_EXCEEDED,
  addOneYearIsoDate,
  checkQuota,
  evaluateLicense,
  isReleaseCoveredByLicense,
  maskEmail,
  maskLicenseKey,
  versionBuildDate,
} from '../src/shared/licensing';
import type { LicensePayload } from '../src/shared/types';

function makeKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicSpki: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    privatePkcs8: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  };
}

describe('shared licensing rules', () => {
  it('extracts build dates and computes +1 year dates including leap day clamping', () => {
    expect(versionBuildDate('2026-12-31')).toBe('2026-12-31');
    expect(versionBuildDate('2026-12-31.2-rc.1')).toBe('2026-12-31');
    expect(versionBuildDate('2026-12-31-dev (abc1234)')).toBe('2026-12-31');
    expect(versionBuildDate('source (abc1234)')).toBeUndefined();

    expect(addOneYearIsoDate(Date.UTC(2026, 11, 31))).toBe('2027-12-31');
    expect(addOneYearIsoDate(Date.UTC(2024, 1, 29))).toBe('2025-02-28');
  });

  it('masks keys and emails without revealing secrets', () => {
    expect(maskLicenseKey('hrpro-abcd-efgh-ijkl-mnop')).toBe('HRPRO-••••-MNOP');
    expect(maskEmail('Alice@Example.com')).toBe('a***@example.com');
  });

  it('evaluates Pro Perpetual offline forever on covered builds and degrades gracefully on newer builds', () => {
    const payload: LicensePayload = {
      v: 1,
      licenseId: 'lic-1',
      keyHint: 'HRPRO-••••-ABCD',
      plan: 'pro_perpetual',
      deviceId: 'dev-1',
      maxDevices: 3,
      issuedAt: Date.UTC(2026, 11, 31),
      updatesUntil: '2027-12-31',
    };

    // Years later (2035), running a 2027-12-31 build is still Pro forever offline.
    const covered = evaluateLicense(payload, {
      signatureValid: true,
      expectedDeviceId: 'dev-1',
      now: Date.UTC(2035, 5, 1),
      buildDate: '2027-12-31',
    });
    expect(covered).toEqual({ tier: 'pro', plan: 'pro_perpetual', status: 'active', updatesUntil: '2027-12-31' });

    // Upgrading to a build after updatesUntil degrades to Free (`updates_expired`).
    const expiredBuild = evaluateLicense(payload, {
      signatureValid: true,
      expectedDeviceId: 'dev-1',
      now: Date.UTC(2028, 0, 15),
      buildDate: '2028-01-15',
    });
    expect(expiredBuild).toEqual({ tier: 'free', plan: 'pro_perpetual', status: 'updates_expired', updatesUntil: '2027-12-31' });
  });

  it('evaluates Pro Monthly active, 14-day grace period, expired, and device mismatch', () => {
    const issued = Date.UTC(2026, 11, 1);
    const periodEnd = Date.UTC(2026, 11, 10);
    const leaseEnd = Date.UTC(2026, 11, 15);
    const payload: LicensePayload = {
      v: 1,
      licenseId: 'lic-m',
      keyHint: 'HRPRO-••••-WXYZ',
      plan: 'pro_monthly',
      deviceId: 'dev-1',
      maxDevices: 3,
      issuedAt: issued,
      periodEndAt: periodEnd,
      expiresAt: leaseEnd,
    };

    expect(evaluateLicense(payload, { signatureValid: true, expectedDeviceId: 'dev-1', now: Date.UTC(2026, 11, 5) })).toMatchObject({
      tier: 'pro',
      status: 'active',
    });
    expect(evaluateLicense(payload, { signatureValid: true, expectedDeviceId: 'dev-1', now: Date.UTC(2026, 11, 12) })).toMatchObject({
      tier: 'pro',
      status: 'grace',
    });
    expect(evaluateLicense(payload, { signatureValid: true, expectedDeviceId: 'dev-1', now: Date.UTC(2026, 11, 16) })).toMatchObject({
      tier: 'free',
      status: 'expired',
    });
    expect(evaluateLicense(payload, { signatureValid: true, expectedDeviceId: 'dev-other', now: Date.UTC(2026, 11, 5) })).toMatchObject({
      tier: 'free',
      status: 'invalid',
    });
  });

  it('verifies Ed25519 signed tokens and rejects tampered payloads or wrong keys', async () => {
    const kp1 = makeKeypair();
    const kp2 = makeKeypair();
    const payload: LicensePayload = {
      v: 1,
      licenseId: 'lic-ed',
      keyHint: 'HRPRO-••••-9999',
      plan: 'pro_perpetual',
      deviceId: 'dev-ed',
      maxDevices: 3,
      issuedAt: Date.UTC(2026, 11, 31),
      updatesUntil: '2027-12-31',
    };

    const token = await signLicensePayload(payload, kp1.privatePkcs8);
    expect(verifyLicenseToken(token, kp1.publicSpki)).toEqual({ valid: true, payload });
    expect(verifyLicenseToken(token, kp2.publicSpki).valid).toBe(false);

    // Tamper payload (extend updatesUntil to 2099) while keeping signature.
    const [, , sig] = token.split('.');
    const forgedPayload = Buffer.from(JSON.stringify({ ...payload, updatesUntil: '2099-12-31' })).toString('base64url');
    expect(verifyLicenseToken(`hr1.${forgedPayload}.${sig}`, kp1.publicSpki).valid).toBe(false);
  });

  it('enforces Free quotas (1 project, 3 members, 3 automations, 3 meeting notes) with graceful degradation', () => {
    expect(FREE_QUOTAS).toEqual({ maxProjects: 1, maxMembers: 3, maxAutomations: 3, maxMeetingNotes: 3 });

    expect(checkQuota('free', { resource: 'projects', currentCount: 0, isNew: true })).toEqual({ allowed: true });
    expect(checkQuota('free', { resource: 'projects', currentCount: 1, isNew: true })).toMatchObject({
      allowed: false,
      code: LICENSE_QUOTA_EXCEEDED,
      limit: 1,
    });
    expect(checkQuota('free', { resource: 'projects', currentCount: 2, isNew: false })).toEqual({ allowed: true });

    expect(checkQuota('free', { resource: 'members', requestedCount: 3 })).toEqual({ allowed: true });
    expect(checkQuota('free', { resource: 'members', requestedCount: 4 })).toMatchObject({
      allowed: false,
      code: LICENSE_QUOTA_EXCEEDED,
      limit: 3,
    });
    // Graceful edit/shrink of a pre-existing 5-member team is allowed, growing to 6 is blocked.
    expect(checkQuota('free', { resource: 'members', requestedCount: 4, existingCount: 5 })).toEqual({ allowed: true });
    expect(checkQuota('free', { resource: 'members', requestedCount: 6, existingCount: 5 }).allowed).toBe(false);

    expect(checkQuota('free', { resource: 'automations', currentCount: 2, isNew: true })).toEqual({ allowed: true });
    expect(checkQuota('free', { resource: 'automations', currentCount: 3, isNew: true }).allowed).toBe(false);
    expect(checkQuota('free', { resource: 'automations', currentCount: 5, isNew: false })).toEqual({ allowed: true });

    expect(checkQuota('free', { resource: 'meeting_notes', currentCount: 2, isNew: true })).toEqual({ allowed: true });
    expect(checkQuota('free', { resource: 'meeting_notes', currentCount: 3, isNew: true }).allowed).toBe(false);
    expect(checkQuota('free', { resource: 'meeting_notes', currentCount: 4, isNew: false })).toEqual({ allowed: true });

    // Pro allows everything.
    expect(checkQuota('pro', { resource: 'projects', currentCount: 99, isNew: true })).toEqual({ allowed: true });
    expect(checkQuota('pro', { resource: 'members', requestedCount: 8 })).toEqual({ allowed: true });
  });

  it('guards desktop updates against Pro Perpetual updatesUntil cutoff', () => {
    expect(isReleaseCoveredByLicense('2027-12-31', '2027-12-31')).toBe(true);
    expect(isReleaseCoveredByLicense('2028-01-01', '2027-12-31')).toBe(false);
    expect(isReleaseCoveredByLicense('2028-01-01', undefined)).toBe(true);

    const release = {
      version: '2028-01-10',
      semver: '2028.110.0',
      candidate: false,
      page: 'https://github.com/Agentic-System-Lab/harness-relay/releases/tag/2028-01-10',
      assets: {},
      installer: { name: 'Harness-Relay-2028-01-10-mac-arm64.dmg', url: 'https://example.com/a.dmg', sha256: 'a'.repeat(64) },
    };

    const blocked = chatUpdate({
      updates: true,
      current: '2027-12-30',
      update: release,
      updatesUntil: '2027-12-31',
      checking: false,
      checkFailed: false,
    });
    expect(blocked.available).toBeUndefined();
    expect(blocked.updateBlockedByLicense).toMatchObject({ version: '2028-01-10', updatesUntil: '2027-12-31' });

    const covered = chatUpdate({
      updates: true,
      current: '2027-12-30',
      update: release,
      updatesUntil: '2028-12-31',
      checking: false,
      checkFailed: false,
    });
    expect(covered.available?.version).toBe('2028-01-10');
    expect(covered.updateBlockedByLicense).toBeUndefined();
  });
});
