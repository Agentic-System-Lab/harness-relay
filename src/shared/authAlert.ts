import type { Provider, RunErrorKind } from './types';

/*
 * Proactive auth / sign-in expiry alert rules and per-(provider, account) deduplication.
 * Pure logic shared across the orchestrator, provider status overlay, and Bend 2 verification
 * (`bend/budget_auth.bend`, `test/bend-verify.test.ts`).
 */

/** Minimum interval between duplicate sign-in expiry alerts for the same provider+account (6 hours). */
export const AUTH_ALERT_COOLDOWN_MS = 6 * 60 * 60_000;

/** Outcome of deciding whether to send an inbox/push alert on a turn failure. */
export type AuthAlertAction = 'none' | 'alert' | 'suppress';

/**
 * Whether a failed turn should emit a proactive sign-in expiry alert:
 * - Only for classified `'auth'` failures;
 * - Never when another usable account on the same CLI can take over (`hasFallback`);
 * - Deduplicated per `(provider, account)` while within `AUTH_ALERT_COOLDOWN_MS` (`suppress`).
 */
export function authAlertDecision(input: {
  kind: RunErrorKind;
  hasFallback: boolean;
  alreadyAlerted: boolean;
  withinCooldown: boolean;
}): AuthAlertAction {
  if (input.kind !== 'auth') return 'none';
  if (input.hasFallback) return 'none';
  if (input.alreadyAlerted && input.withinCooldown) return 'suppress';
  return 'alert';
}

export type AuthStateEvent = 'auth_failed' | 'turn_succeeded' | 'signed_in';

/**
 * Whether an account's runtime expired-auth flag is set after an event:
 * - Set on an unrecovered `'auth'` failure;
 * - Cleared immediately once the account succeeds a turn or signs in again.
 */
export function authStateAfterEvent(wasExpired: boolean, event: AuthStateEvent): boolean {
  switch (event) {
    case 'auth_failed':
      return true;
    case 'turn_succeeded':
    case 'signed_in':
      return false;
    default:
      return wasExpired;
  }
}

export interface AuthExpiryRecord {
  provider: Provider;
  account: string;
  firstExpiredAt: number;
  lastAlertedAt?: number;
  detail?: string;
}

/** Canonical map key for a `(provider, account)` slot. */
export function authSlotKey(provider: Provider, account = ''): string {
  return `${provider}\0${account}`;
}

/**
 * Tracks runtime-observed auth expirations and deduplicated alert timestamps per `(provider, account)`.
 * Pure in-memory state with injectable clock and cooldown for deterministic testing.
 */
export class AuthAlertTracker {
  private readonly records = new Map<string, AuthExpiryRecord>();

  constructor(
    private readonly cooldownMs = AUTH_ALERT_COOLDOWN_MS,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Record an unrecovered `'auth'` failure for `(provider, account)` when no usable fallback account
   * remains. Returns whether a new inbox/push alert should be emitted (`action === 'alert'`).
   */
  recordFailure(
    provider: Provider,
    account = '',
    detail?: string,
    hasFallback = false,
  ): { action: AuthAlertAction; record?: AuthExpiryRecord } {
    const key = authSlotKey(provider, account);
    const ts = this.now();
    const existing = this.records.get(key);
    const alreadyAlerted = existing?.lastAlertedAt !== undefined;
    const withinCooldown = alreadyAlerted && ts - existing!.lastAlertedAt! < this.cooldownMs;
    const action = authAlertDecision({ kind: 'auth', hasFallback, alreadyAlerted, withinCooldown });
    const next: AuthExpiryRecord = {
      provider,
      account,
      firstExpiredAt: existing?.firstExpiredAt ?? ts,
      lastAlertedAt: action === 'alert' ? ts : existing?.lastAlertedAt,
      ...(detail ? { detail } : existing?.detail ? { detail: existing.detail } : {}),
    };
    if (authStateAfterEvent(Boolean(existing), 'auth_failed')) this.records.set(key, next);
    return { action, record: next };
  }

  /** Clear expired and alerted state once the account succeeds a turn or signs in again. */
  clear(provider: Provider, account = '', event: 'turn_succeeded' | 'signed_in' = 'turn_succeeded'): boolean {
    const key = authSlotKey(provider, account);
    const had = this.records.has(key);
    if (!authStateAfterEvent(had, event)) this.records.delete(key);
    return had;
  }

  /** Current runtime expiry record for `(provider, account)`, if any. */
  get(provider: Provider, account = ''): AuthExpiryRecord | undefined {
    return this.records.get(authSlotKey(provider, account));
  }

  /** All currently expired `(provider, account)` entries. */
  all(): AuthExpiryRecord[] {
    return [...this.records.values()];
  }
}
