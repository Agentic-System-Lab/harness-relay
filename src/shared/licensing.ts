/**
 * Pure licensing, entitlement evaluation, Free/Pro quota checks, and Perpetual update-eligibility rules.
 * Shared across the server (`src/server/licensing.ts`), client UI (`src/web/`), desktop updater
 * (`desktop/src/update.ts`), and Cloudflare Licensing Worker (`licensing/worker.ts`).
 */
import type { LicenseLimitsView, LicensePayload, LicensePlan, LicenseStatus, LicenseTier, QuotaResource } from './types';

/** Free tier resource caps (`docs/proposals/paddle-licensing.md`). */
export const FREE_QUOTAS = {
  maxProjects: 1,
  maxMembers: 3,
  maxAutomations: 3,
  maxMeetingNotes: 3,
} as const;

/** Default operational constants for Paddle Billing & Licensing. */
export const LICENSE_DEFAULTS = {
  maxDevices: 3,
  /** Offline grace period for Pro Monthly leases (14 days). */
  monthlyLeaseDays: 14,
  monthlyLeaseMs: 14 * 24 * 60 * 60 * 1000,
  /** Background lease refresh interval for active Pro Monthly licenses (24 hours). */
  refreshIntervalMs: 24 * 60 * 60 * 1000,
  defaultApiUrl: 'https://license.harnessrelay.app',
  pricingUrl: 'https://harnessrelay.app/pricing/',
  pricingUrlZhTw: 'https://harnessrelay.app/zh-TW/pricing/',
} as const;

export const LICENSE_QUOTA_EXCEEDED = 'LICENSE_QUOTA_EXCEEDED';

/** Token prefix for signed Ed25519 entitlement tokens (`hr1.<payloadB64u>.<sigB64u>`). */
export const LICENSE_TOKEN_PREFIX = 'hr1.';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VERSION_DATE_RE = /^(\d{4}-\d{2}-\d{2})(?:[.-]|$)/;

/** Extracts the `YYYY-MM-DD` release/build date from a Harness Relay version string (e.g. `2026-12-31.1-rc`, `2026-12-31-dev`). */
export function versionBuildDate(version: string | undefined): string | undefined {
  if (!version) return undefined;
  const m = VERSION_DATE_RE.exec(version.trim());
  return m ? m[1] : undefined;
}

/** Whether `date` is a valid `YYYY-MM-DD` calendar date. */
export function isIsoDate(date: string | undefined): date is string {
  if (!date || !ISO_DATE_RE.test(date)) return false;
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m! - 1 && dt.getUTCDate() === d;
}

/** Adds 1 calendar year to a UTC timestamp and returns `YYYY-MM-DD` (handles Feb 29 -> Feb 28). */
export function addOneYearIsoDate(epochMs: number): string {
  const dt = new Date(epochMs);
  const y = dt.getUTCFullYear() + 1;
  const m = dt.getUTCMonth();
  const d = dt.getUTCDate();
  const target = new Date(Date.UTC(y, m, d));
  // Clamp Feb 29 in non-leap year to Feb 28.
  if (target.getUTCMonth() !== m) {
    return `${y}-${String(m + 1).padStart(2, '0')}-28`;
  }
  return `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Formats an epoch timestamp as UTC `YYYY-MM-DD`. */
export function isoDateFromEpoch(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

/** Normalizes user-entered license keys (trims whitespace, uppercases, collapses spaces to hyphens). */
export function normalizeLicenseKey(input: string): string {
  return input
    .trim()
    .toUpperCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-');
}

/** Produces a UI-safe masked hint for a license key (`HRPRO-••••-ABCD`), never exposing the full secret. */
export function maskLicenseKey(key: string): string {
  const norm = normalizeLicenseKey(key);
  if (!norm) return '';
  const parts = norm.split('-').filter(Boolean);
  if (parts.length >= 3) {
    return `${parts[0]}-••••-${parts[parts.length - 1]}`;
  }
  if (norm.length >= 8) return `${norm.slice(0, 4)}••••${norm.slice(-4)}`;
  return '••••';
}

/** Produces a privacy-preserving email hint (`a***@example.com`). */
export function maskEmail(email: string | undefined): string | undefined {
  if (!email) return undefined;
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.indexOf('@');
  if (at <= 0 || at === trimmed.length - 1) return undefined;
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  return `${local[0]}***@${domain}`;
}

/** Splits an `hr1.<payload>.<signature>` token into its raw base64url segments without verifying crypto. */
export function splitLicenseToken(token: string): { payloadB64u: string; sigB64u: string; signingInput: string } | undefined {
  const trimmed = token.trim();
  if (!trimmed.startsWith(LICENSE_TOKEN_PREFIX)) return undefined;
  const rest = trimmed.slice(LICENSE_TOKEN_PREFIX.length);
  const dot = rest.indexOf('.');
  if (dot <= 0 || dot === rest.length - 1 || rest.indexOf('.', dot + 1) !== -1) return undefined;
  const payloadB64u = rest.slice(0, dot);
  const sigB64u = rest.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(payloadB64u) || !/^[A-Za-z0-9_-]+$/.test(sigB64u)) return undefined;
  return { payloadB64u, sigB64u, signingInput: `${LICENSE_TOKEN_PREFIX}${payloadB64u}` };
}

/** Validates structural shape of a decoded `LicensePayload`. */
export function parseLicensePayload(raw: unknown): LicensePayload | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const p = raw as Record<string, unknown>;
  if (p.v !== 1) return undefined;
  if (typeof p.licenseId !== 'string' || !p.licenseId.trim()) return undefined;
  if (typeof p.keyHint !== 'string' || !p.keyHint.trim()) return undefined;
  if (p.plan !== 'pro_monthly' && p.plan !== 'pro_perpetual') return undefined;
  if (typeof p.deviceId !== 'string' || !p.deviceId.trim()) return undefined;
  if (typeof p.maxDevices !== 'number' || !Number.isInteger(p.maxDevices) || p.maxDevices < 1 || p.maxDevices > 100) return undefined;
  if (typeof p.issuedAt !== 'number' || !Number.isFinite(p.issuedAt) || p.issuedAt <= 0) return undefined;
  if (p.expiresAt !== undefined && (typeof p.expiresAt !== 'number' || !Number.isFinite(p.expiresAt))) return undefined;
  if (p.periodEndAt !== undefined && (typeof p.periodEndAt !== 'number' || !Number.isFinite(p.periodEndAt))) return undefined;
  if (p.cancelAtPeriodEnd !== undefined && typeof p.cancelAtPeriodEnd !== 'boolean') return undefined;
  if (p.updatesUntil !== undefined && !isIsoDate(typeof p.updatesUntil === 'string' ? p.updatesUntil : undefined)) return undefined;
  if (p.emailHint !== undefined && typeof p.emailHint !== 'string') return undefined;

  if (p.plan === 'pro_monthly' && p.expiresAt === undefined) return undefined;
  if (p.plan === 'pro_perpetual' && !p.updatesUntil) return undefined;

  return {
    v: 1,
    licenseId: p.licenseId,
    keyHint: p.keyHint,
    plan: p.plan,
    ...(p.emailHint ? { emailHint: p.emailHint } : {}),
    deviceId: p.deviceId,
    maxDevices: p.maxDevices,
    issuedAt: p.issuedAt,
    ...(p.expiresAt !== undefined ? { expiresAt: p.expiresAt } : {}),
    ...(p.periodEndAt !== undefined ? { periodEndAt: p.periodEndAt } : {}),
    ...(p.cancelAtPeriodEnd !== undefined ? { cancelAtPeriodEnd: p.cancelAtPeriodEnd } : {}),
    ...(p.updatesUntil ? { updatesUntil: p.updatesUntil as string } : {}),
  };
}

export interface EvaluatedLicense {
  tier: LicenseTier;
  plan: LicensePlan;
  status: LicenseStatus;
  updatesUntil?: string;
}

/**
 * Pure single-source-of-truth entitlement evaluation.
 * - `pro_monthly`: active while `now <= expiresAt` (includes 14-day offline grace); `grace` when past `periodEndAt` but within `expiresAt`.
 * - `pro_perpetual`: active forever offline whenever `effectiveBuildDate <= updatesUntil`; degrades to Free (`updates_expired`) if running a build newer than `updatesUntil`.
 */
export function evaluateLicense(
  payload: LicensePayload | undefined,
  opts: {
    signatureValid: boolean;
    expectedDeviceId?: string;
    now: number;
    buildDate?: string;
    revoked?: boolean;
  },
): EvaluatedLicense {
  if (!payload) {
    return { tier: 'free', plan: 'free', status: 'free' };
  }
  if (!opts.signatureValid) {
    return { tier: 'free', plan: 'free', status: 'invalid' };
  }
  if (opts.expectedDeviceId && payload.deviceId !== opts.expectedDeviceId) {
    return { tier: 'free', plan: 'free', status: 'invalid' };
  }
  if (opts.revoked) {
    return { tier: 'free', plan: payload.plan, status: 'revoked', ...(payload.updatesUntil ? { updatesUntil: payload.updatesUntil } : {}) };
  }

  if (payload.plan === 'pro_monthly') {
    if (payload.expiresAt === undefined) {
      return { tier: 'free', plan: 'pro_monthly', status: 'invalid' };
    }
    if (opts.now <= payload.expiresAt) {
      const inGrace = payload.periodEndAt !== undefined && opts.now > payload.periodEndAt;
      return { tier: 'pro', plan: 'pro_monthly', status: inGrace ? 'grace' : 'active' };
    }
    return { tier: 'free', plan: 'pro_monthly', status: 'expired' };
  }

  // pro_perpetual: compare build date against updatesUntil (YYYY-MM-DD lexicographical order).
  const updatesUntil = payload.updatesUntil;
  if (!isIsoDate(updatesUntil)) {
    return { tier: 'free', plan: 'pro_perpetual', status: 'invalid' };
  }
  const effectiveBuildDate = isIsoDate(opts.buildDate) ? opts.buildDate : isoDateFromEpoch(opts.now);
  if (effectiveBuildDate <= updatesUntil) {
    return { tier: 'pro', plan: 'pro_perpetual', status: 'active', updatesUntil };
  }
  return { tier: 'free', plan: 'pro_perpetual', status: 'updates_expired', updatesUntil };
}

/** Returns quota limits for UI display (`null` = unlimited). */
export function limitsForTier(tier: LicenseTier, enforced = true): LicenseLimitsView {
  if (!enforced || tier === 'pro') {
    return { maxProjects: null, maxMembers: null, maxAutomations: null, maxMeetingNotes: null };
  }
  return {
    maxProjects: FREE_QUOTAS.maxProjects,
    maxMembers: FREE_QUOTAS.maxMembers,
    maxAutomations: FREE_QUOTAS.maxAutomations,
    maxMeetingNotes: FREE_QUOTAS.maxMeetingNotes,
  };
}

export type QuotaAction =
  | { resource: 'projects'; currentCount: number; isNew: boolean }
  | { resource: 'members'; requestedCount: number; existingCount?: number }
  | { resource: 'automations'; currentCount: number; isNew: boolean }
  | { resource: 'meeting_notes'; currentCount: number; isNew: boolean };

export type QuotaDecision =
  { allowed: true } | { allowed: false; code: typeof LICENSE_QUOTA_EXCEEDED; resource: QuotaResource; limit: number; current: number };

/**
 * Single quota decision function shared across every server route, orchestrator path, and UI guard.
 * Guarantees graceful degradation: existing items can always be edited or shrunk even after downgrading to Free.
 */
export function checkQuota(tier: LicenseTier, action: QuotaAction, enforced = true): QuotaDecision {
  if (!enforced || tier === 'pro') return { allowed: true };

  switch (action.resource) {
    case 'projects': {
      if (!action.isNew || action.currentCount < FREE_QUOTAS.maxProjects) return { allowed: true };
      return {
        allowed: false,
        code: LICENSE_QUOTA_EXCEEDED,
        resource: 'projects',
        limit: FREE_QUOTAS.maxProjects,
        current: action.currentCount,
      };
    }
    case 'members': {
      if (action.requestedCount <= FREE_QUOTAS.maxMembers) return { allowed: true };
      // Graceful degradation: allow editing or shrinking a pre-existing >3-member team without growing it.
      if (action.existingCount !== undefined && action.requestedCount <= action.existingCount) return { allowed: true };
      return {
        allowed: false,
        code: LICENSE_QUOTA_EXCEEDED,
        resource: 'members',
        limit: FREE_QUOTAS.maxMembers,
        current: action.existingCount ?? action.requestedCount,
      };
    }
    case 'automations': {
      if (!action.isNew || action.currentCount < FREE_QUOTAS.maxAutomations) return { allowed: true };
      return {
        allowed: false,
        code: LICENSE_QUOTA_EXCEEDED,
        resource: 'automations',
        limit: FREE_QUOTAS.maxAutomations,
        current: action.currentCount,
      };
    }
    case 'meeting_notes': {
      if (!action.isNew || action.currentCount < FREE_QUOTAS.maxMeetingNotes) return { allowed: true };
      return {
        allowed: false,
        code: LICENSE_QUOTA_EXCEEDED,
        resource: 'meeting_notes',
        limit: FREE_QUOTAS.maxMeetingNotes,
        current: action.currentCount,
      };
    }
  }
}

/**
 * Checks whether a desktop release version (`YYYY-MM-DD...`) is covered by a Pro Perpetual license's
 * `updatesUntil` cutoff (`YYYY-MM-DD`). When `updatesUntil` is undefined (Free or Pro Monthly), every
 * release is eligible.
 */
export function isReleaseCoveredByLicense(releaseVersion: string, updatesUntil: string | undefined): boolean {
  if (!isIsoDate(updatesUntil)) return true;
  const relDate = versionBuildDate(releaseVersion);
  if (!relDate) return true;
  return relDate <= updatesUntil;
}
