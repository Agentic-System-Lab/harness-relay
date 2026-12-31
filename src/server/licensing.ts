/**
 * Server-side commercial licensing manager (`docs/proposals/paddle-licensing.md`).
 *
 * - Stores raw license keys and signed `hr1` Ed25519 tokens strictly in `SecretStore` (OS keyring or
 *   AES-256-GCM encrypted `secrets` table), never in plain SQLite columns and never returned to the client.
 * - Verifies `hr1` Ed25519 signatures locally with Node's `node:crypto` (works offline forever for
 *   Pro Perpetual builds where `buildDate <= updatesUntil`, and for up to 14 days offline on Pro Monthly).
 * - Exposes a single quota enforcement gate (`assertQuota`, `effectiveMaxTeamAgents`) shared by every
 *   HTTP route and Orchestrator path.
 */
import { createPublicKey, randomUUID, verify, type KeyObject } from 'node:crypto';
import { hostname, platform } from 'node:os';
import {
  FREE_QUOTAS,
  LICENSE_DEFAULTS,
  LICENSE_QUOTA_EXCEEDED,
  checkQuota,
  evaluateLicense,
  limitsForTier,
  maskLicenseKey,
  normalizeLicenseKey,
  parseLicensePayload,
  splitLicenseToken,
  versionBuildDate,
  type EvaluatedLicense,
  type QuotaAction,
} from '../shared/licensing';
import type { Lang, LicenseDeviceView, LicensePayload, LicenseUsageView, LicenseView } from '../shared/types';
import type { Database } from './db';
import { HttpError } from './errors';
import { t } from './i18n';
import type { SecretStore } from './secrets';

/**
 * Default SPKI Ed25519 public key (base64 DER) corresponding to the production Licensing Worker's
 * `LICENSE_SIGNING_PRIVATE_KEY_PKCS8`. Overridable via `RELAY_LICENSE_PUBLIC_KEY` (e.g. for staging or tests).
 */
export const DEFAULT_LICENSE_PUBLIC_KEY_SPKI = 'MCowBQYDK2VwAyEAY3P2tN9Y7s8mQ4fK2xW6vR1bL5hC8jD0zE3nA7uV9pQ=';

const SECRET_LICENSE_KEY = 'license:key';
const SECRET_LICENSE_TOKEN = 'license:token';
const SETTING_DEVICE_ID = 'license_device_id';
const SETTING_DEVICES = 'license_devices_json';
const SETTING_LAST_REFRESH = 'license_last_refreshed_at';
const SETTING_REVOKED = 'license_revoked';
const SETTING_EXPIRED = 'license_expired';

function decodeBase64Url(input: string): Buffer {
  const pad = (4 - (input.length % 4)) % 4;
  return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(pad), 'base64');
}

function parsePublicKey(spkiBase64: string): KeyObject | undefined {
  const clean = spkiBase64.replace(/\s+/g, '');
  if (!clean) return undefined;
  try {
    return createPublicKey({ key: Buffer.from(clean, 'base64'), format: 'der', type: 'spki' });
  } catch {
    return undefined;
  }
}

/**
 * Verifies an `hr1.<payloadB64u>.<sigB64u>` Ed25519 entitlement token offline.
 * Returns `{ valid: false }` on malformed tokens, invalid signatures, or structural payload errors.
 */
export function verifyLicenseToken(token: string, publicKeySpkiBase64: string): { valid: boolean; payload?: LicensePayload } {
  const parts = splitLicenseToken(token);
  if (!parts) return { valid: false };
  const pubKey = parsePublicKey(publicKeySpkiBase64);
  if (!pubKey) return { valid: false };
  try {
    const payloadRaw = JSON.parse(decodeBase64Url(parts.payloadB64u).toString('utf8')) as unknown;
    const payload = parseLicensePayload(payloadRaw);
    if (!payload) return { valid: false };
    const sig = decodeBase64Url(parts.sigB64u);
    const ok = verify(null, Buffer.from(parts.signingInput, 'utf8'), pubKey, sig);
    return ok ? { valid: true, payload } : { valid: false, payload };
  } catch {
    return { valid: false };
  }
}

export type LicenseFetcher = (url: string, init: RequestInit) => Promise<Response>;

export interface LicenseServiceOptions {
  db?: Database;
  secrets?: SecretStore;
  /** Licensing worker base URL (default `RELAY_LICENSE_API_URL` or `https://license.harnessrelay.app`). */
  apiUrl?: string;
  /** Base64 SPKI Ed25519 public key (default `RELAY_LICENSE_PUBLIC_KEY` or `DEFAULT_LICENSE_PUBLIC_KEY_SPKI`). */
  publicKeySpki?: string;
  /** Current running build version (`YYYY-MM-DD...`, e.g. from `bundledVersion()`). */
  buildVersion?: () => string | undefined;
  /** Explicit `YYYY-MM-DD` build date override (used in tests or `RELAY_BUILD_DATE`). */
  buildDate?: string;
  /** Whether Free tier quota limits are enforced (`true` in production server, `false` in legacy unit tests). */
  enforce?: boolean;
  fetcher?: LicenseFetcher;
  now?: () => number;
  deviceName?: string;
  devicePlatform?: string;
  onChange?: (state: { updatesUntil?: string }) => void;
}

export class LicenseService {
  private readonly apiUrl: string;
  private readonly publicKeySpki: string;
  private readonly enforce: boolean;
  private readonly fetcher: LicenseFetcher;
  private readonly now: () => number;
  private readonly deviceName: string;
  private readonly devicePlatform: string;
  private readonly onChange?: (state: { updatesUntil?: string }) => void;
  private readonly buildVersionFn?: () => string | undefined;
  private readonly fixedBuildDate?: string;
  private memorySecrets = new Map<string, string>();
  private memorySettings = new Map<string, string>();
  private refreshTimer?: NodeJS.Timeout;

  constructor(private readonly opts: LicenseServiceOptions = {}) {
    this.apiUrl = (opts.apiUrl ?? process.env.RELAY_LICENSE_API_URL ?? LICENSE_DEFAULTS.defaultApiUrl).replace(/\/+$/, '');
    this.publicKeySpki = (opts.publicKeySpki ?? process.env.RELAY_LICENSE_PUBLIC_KEY ?? DEFAULT_LICENSE_PUBLIC_KEY_SPKI).trim();
    this.enforce = opts.enforce ?? false;
    this.fetcher = opts.fetcher ?? ((url, init) => fetch(url, init));
    this.now = opts.now ?? (() => Date.now());
    this.deviceName = (opts.deviceName ?? hostname() ?? 'Desktop').slice(0, 120);
    this.devicePlatform = opts.devicePlatform ?? `${platform()} ${process.arch}`;
    this.onChange = opts.onChange;
    this.buildVersionFn = opts.buildVersion;
    this.fixedBuildDate = opts.buildDate ?? process.env.RELAY_BUILD_DATE?.trim() ?? undefined;
  }

  /** Convenience factory for tests that do not test licensing gates. */
  static unrestricted(): LicenseService {
    return new LicenseService({ enforce: false });
  }

  private getSetting(key: string): string | undefined {
    if (!this.opts.db) return this.memorySettings.get(key);
    const row = this.opts.db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value;
  }

  private setSetting(key: string, value: string): void {
    if (!this.opts.db) {
      this.memorySettings.set(key, value);
      return;
    }
    this.opts.db
      .prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  private deleteSetting(key: string): void {
    if (!this.opts.db) {
      this.memorySettings.delete(key);
      return;
    }
    this.opts.db.prepare('DELETE FROM app_settings WHERE key = ?').run(key);
  }

  private getSecret(name: string): string | null {
    if (!this.opts.secrets) return this.memorySecrets.get(name) ?? null;
    try {
      return this.opts.secrets.get(name);
    } catch {
      return null;
    }
  }

  private setSecret(name: string, value: string): void {
    if (!this.opts.secrets) {
      this.memorySecrets.set(name, value);
      return;
    }
    this.opts.secrets.set(name, value);
  }

  private deleteSecret(name: string): void {
    if (!this.opts.secrets) {
      this.memorySecrets.delete(name);
      return;
    }
    try {
      this.opts.secrets.delete(name);
    } catch {
      // Already absent.
    }
  }

  /** Stable device UUID persisted across restarts (created lazily on first read). */
  deviceId(): string {
    const existing = this.getSetting(SETTING_DEVICE_ID);
    if (existing && existing.trim()) return existing.trim();
    const id = randomUUID();
    this.setSetting(SETTING_DEVICE_ID, id);
    return id;
  }

  /** Current running build date (`YYYY-MM-DD`), if known. */
  buildDate(): string | undefined {
    if (this.fixedBuildDate) return this.fixedBuildDate;
    return versionBuildDate(this.buildVersionFn?.());
  }

  private storedDevices(): LicenseDeviceView[] {
    const raw = this.getSetting(SETTING_DEVICES);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      const myId = this.deviceId();
      return parsed
        .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
        .map((d) => ({
          deviceId: String(d.deviceId ?? ''),
          deviceName: String(d.deviceName ?? 'Desktop'),
          platform: String(d.platform ?? 'unknown'),
          activatedAt: Number(d.activatedAt ?? 0),
          lastSeenAt: Number(d.lastSeenAt ?? 0),
          current: String(d.deviceId ?? '') === myId,
        }))
        .filter((d) => Boolean(d.deviceId));
    } catch {
      return [];
    }
  }

  /** Evaluates the currently stored Ed25519 entitlement token offline. */
  evaluate(): { evaluated: EvaluatedLicense; payload?: LicensePayload; hasKey: boolean } {
    const rawToken = this.getSecret(SECRET_LICENSE_TOKEN);
    const hasKey = Boolean(this.getSecret(SECRET_LICENSE_KEY));
    const revoked = this.getSetting(SETTING_REVOKED) === '1';
    const serverExpired = this.getSetting(SETTING_EXPIRED) === '1';
    if (!rawToken) {
      return {
        evaluated: { tier: 'free', plan: 'free', status: revoked ? 'revoked' : serverExpired ? 'expired' : 'free' },
        hasKey,
      };
    }
    const verified = verifyLicenseToken(rawToken, this.publicKeySpki);
    if (serverExpired && !revoked && verified.valid && verified.payload?.plan === 'pro_monthly') {
      return {
        evaluated: { tier: 'free', plan: 'pro_monthly', status: 'expired' },
        payload: verified.payload,
        hasKey,
      };
    }
    const evaluated = evaluateLicense(verified.payload, {
      signatureValid: verified.valid,
      expectedDeviceId: this.deviceId(),
      now: this.now(),
      buildDate: this.buildDate(),
      revoked,
    });
    return { evaluated, payload: verified.valid ? verified.payload : undefined, hasKey };
  }

  /** Returns the active Pro Perpetual `updatesUntil` date (`YYYY-MM-DD`) for the desktop updater, or undefined. */
  updatesUntil(): string | undefined {
    const { evaluated, payload } = this.evaluate();
    if (payload?.plan === 'pro_perpetual' && evaluated.status !== 'revoked' && evaluated.status !== 'invalid') {
      return evaluated.updatesUntil ?? payload.updatesUntil;
    }
    return undefined;
  }

  /** Returns the effective max team members allowed for this license tier. */
  effectiveMaxTeamAgents(configuredMax: number): number {
    if (!this.enforce) return configuredMax;
    const { evaluated } = this.evaluate();
    return evaluated.tier === 'pro' ? configuredMax : Math.min(configuredMax, FREE_QUOTAS.maxMembers);
  }

  /** Single server-side quota enforcement gate. Throws HTTP 402 (`LICENSE_QUOTA_EXCEEDED`) when blocked. */
  assertQuota(action: QuotaAction): void {
    if (!this.enforce) return;
    const { evaluated } = this.evaluate();
    const decision = checkQuota(evaluated.tier, action, true);
    if (decision.allowed) return;
    const msg =
      decision.resource === 'projects'
        ? t().license.quotaProjects(decision.limit)
        : decision.resource === 'members'
          ? t().license.quotaMembers(decision.limit)
          : decision.resource === 'automations'
            ? t().license.quotaAutomations(decision.limit)
            : t().license.quotaMeetingNotes(decision.limit);
    throw new HttpError(402, msg, LICENSE_QUOTA_EXCEEDED);
  }

  /** Builds the client-safe `LicenseView` for `GET /api/license`. Never exposes raw keys or tokens. */
  view(usage: LicenseUsageView, lang: Lang): LicenseView {
    const { evaluated, payload, hasKey } = this.evaluate();
    const lastRefreshRaw = this.getSetting(SETTING_LAST_REFRESH);
    const lastRefreshedAt = lastRefreshRaw ? Number(lastRefreshRaw) : undefined;
    const storedKey = this.getSecret(SECRET_LICENSE_KEY);
    const keyHint = payload?.keyHint ?? (storedKey ? maskLicenseKey(storedKey) : undefined);
    const pricingUrl = lang === 'zh-TW' ? LICENSE_DEFAULTS.pricingUrlZhTw : LICENSE_DEFAULTS.pricingUrl;
    return {
      tier: evaluated.tier,
      plan: evaluated.plan,
      status: evaluated.status,
      enforced: this.enforce,
      ...(keyHint ? { keyHint } : {}),
      ...(payload?.emailHint ? { emailHint: payload.emailHint } : {}),
      deviceId: this.deviceId(),
      maxDevices: payload?.maxDevices ?? LICENSE_DEFAULTS.maxDevices,
      devices: this.storedDevices(),
      ...(payload?.issuedAt ? { issuedAt: payload.issuedAt } : {}),
      ...(payload?.expiresAt ? { expiresAt: payload.expiresAt } : {}),
      ...(payload?.periodEndAt ? { periodEndAt: payload.periodEndAt } : {}),
      ...(payload?.cancelAtPeriodEnd ? { cancelAtPeriodEnd: true } : {}),
      ...(evaluated.updatesUntil ? { updatesUntil: evaluated.updatesUntil } : {}),
      ...(this.buildDate() ? { buildDate: this.buildDate() } : {}),
      ...(lastRefreshedAt && Number.isFinite(lastRefreshedAt) ? { lastRefreshedAt } : {}),
      limits: limitsForTier(evaluated.tier, this.enforce),
      usage,
      canRefresh: hasKey,
      canManageBilling: hasKey && evaluated.plan === 'pro_monthly',
      pricingUrl,
    };
  }

  /** Starts periodic 24-hour background lease refreshes for active Pro Monthly licenses. */
  start(): void {
    if (this.refreshTimer) return;
    this.onChange?.({ updatesUntil: this.updatesUntil() });
    this.refreshTimer = setInterval(() => {
      const { evaluated, hasKey } = this.evaluate();
      if (!hasKey) return;
      if (evaluated.plan === 'pro_monthly' || evaluated.status === 'updates_expired') {
        void this.refresh({ silent: true });
      }
    }, LICENSE_DEFAULTS.refreshIntervalMs);
    this.refreshTimer.unref();
  }

  stop(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = undefined;
    }
  }

  /**
   * Activates a license key online against the Licensing Worker (or installs a signed offline `hr1.` token
   * directly when pasted for air-gapped perpetual installs). Verifies the Ed25519 signature before persisting.
   */
  async activate(input: string, opts?: { deviceName?: string }): Promise<void> {
    const trimmed = input.trim();
    if (!trimmed) throw new HttpError(400, t().license.keyRequired);

    // Direct offline signed token paste (air-gapped perpetual installs).
    if (trimmed.startsWith('hr1.')) {
      const verified = verifyLicenseToken(trimmed, this.publicKeySpki);
      if (!verified.valid || !verified.payload) throw new HttpError(400, t().license.invalidToken);
      if (verified.payload.deviceId !== this.deviceId()) {
        throw new HttpError(400, t().license.wrongDevice);
      }
      this.setSecret(SECRET_LICENSE_TOKEN, trimmed);
      this.deleteSetting(SETTING_REVOKED);
      this.deleteSetting(SETTING_EXPIRED);
      this.setSetting(SETTING_LAST_REFRESH, String(this.now()));
      this.onChange?.({ updatesUntil: this.updatesUntil() });
      return;
    }

    const normalized = normalizeLicenseKey(trimmed);
    const deviceName = opts?.deviceName?.trim().slice(0, 120) || this.deviceName;
    let res: Response;
    try {
      res = await this.fetcher(`${this.apiUrl}/v1/licenses/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          licenseKey: normalized,
          deviceId: this.deviceId(),
          deviceName,
          platform: this.devicePlatform,
        }),
      });
    } catch {
      throw new HttpError(502, t().license.serverUnreachable);
    }

    const data = (await res.json().catch(() => ({}))) as {
      token?: string;
      devices?: LicenseDeviceView[];
      error?: string;
      code?: string;
      maxDevices?: number;
    };

    if (!res.ok) {
      if (data.code === 'DEVICE_LIMIT_REACHED') {
        if (Array.isArray(data.devices)) this.setSetting(SETTING_DEVICES, JSON.stringify(data.devices));
        throw new HttpError(409, t().license.deviceLimitReached(data.maxDevices ?? LICENSE_DEFAULTS.maxDevices), 'DEVICE_LIMIT_REACHED');
      }
      if (data.code === 'LICENSE_NOT_FOUND') throw new HttpError(404, t().license.keyNotFound, 'LICENSE_NOT_FOUND');
      if (data.code === 'LICENSE_REVOKED') throw new HttpError(403, t().license.revoked, 'LICENSE_REVOKED');
      if (data.code === 'LICENSE_EXPIRED') throw new HttpError(403, t().license.expired, 'LICENSE_EXPIRED');
      throw new HttpError(502, data.error || t().license.activateFailed);
    }

    if (typeof data.token !== 'string') throw new HttpError(502, t().license.invalidToken);
    const verified = verifyLicenseToken(data.token, this.publicKeySpki);
    if (!verified.valid || !verified.payload || verified.payload.deviceId !== this.deviceId()) {
      throw new HttpError(502, t().license.invalidToken);
    }

    this.setSecret(SECRET_LICENSE_KEY, normalized);
    this.setSecret(SECRET_LICENSE_TOKEN, data.token);
    this.deleteSetting(SETTING_REVOKED);
    this.deleteSetting(SETTING_EXPIRED);
    this.setSetting(SETTING_LAST_REFRESH, String(this.now()));
    if (Array.isArray(data.devices)) this.setSetting(SETTING_DEVICES, JSON.stringify(data.devices));
    this.onChange?.({ updatesUntil: this.updatesUntil() });
  }

  /** Refreshes the signed entitlement token from the Licensing Worker (keeps offline token on network failure). */
  async refresh(opts?: { silent?: boolean }): Promise<boolean> {
    const key = this.getSecret(SECRET_LICENSE_KEY);
    if (!key) {
      if (opts?.silent) return false;
      throw new HttpError(400, t().license.noActiveLicense);
    }

    let res: Response;
    try {
      res = await this.fetcher(`${this.apiUrl}/v1/licenses/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ licenseKey: key, deviceId: this.deviceId() }),
      });
    } catch {
      if (opts?.silent) return false;
      throw new HttpError(502, t().license.serverUnreachable);
    }

    const data = (await res.json().catch(() => ({}))) as {
      token?: string;
      devices?: LicenseDeviceView[];
      error?: string;
      code?: string;
    };

    if (!res.ok) {
      if (data.code === 'LICENSE_REVOKED') {
        this.setSetting(SETTING_REVOKED, '1');
        this.deleteSetting(SETTING_EXPIRED);
        this.onChange?.({ updatesUntil: this.updatesUntil() });
      } else if (data.code === 'DEVICE_NOT_ACTIVATED') {
        // Remote deactivation returns this device cleanly to Free rather than falsely flagging a refund revocation.
        this.deleteSecret(SECRET_LICENSE_KEY);
        this.deleteSecret(SECRET_LICENSE_TOKEN);
        this.deleteSetting(SETTING_REVOKED);
        this.deleteSetting(SETTING_EXPIRED);
        this.deleteSetting(SETTING_DEVICES);
        this.deleteSetting(SETTING_LAST_REFRESH);
        this.onChange?.({ updatesUntil: this.updatesUntil() });
      } else if (data.code === 'LICENSE_EXPIRED') {
        // Online server explicitly confirmed the monthly subscription ended; end local grace immediately.
        this.setSetting(SETTING_EXPIRED, '1');
        this.onChange?.({ updatesUntil: this.updatesUntil() });
      }
      if (opts?.silent) return false;
      if (data.code === 'LICENSE_REVOKED') throw new HttpError(403, t().license.revoked, 'LICENSE_REVOKED');
      if (data.code === 'LICENSE_EXPIRED') throw new HttpError(403, t().license.expired, 'LICENSE_EXPIRED');
      if (data.code === 'DEVICE_NOT_ACTIVATED') throw new HttpError(403, t().license.deviceDeactivated, 'DEVICE_NOT_ACTIVATED');
      throw new HttpError(502, data.error || t().license.refreshFailed);
    }

    if (typeof data.token !== 'string') {
      if (opts?.silent) return false;
      throw new HttpError(502, t().license.invalidToken);
    }
    const verified = verifyLicenseToken(data.token, this.publicKeySpki);
    if (!verified.valid || !verified.payload || verified.payload.deviceId !== this.deviceId()) {
      if (opts?.silent) return false;
      throw new HttpError(502, t().license.invalidToken);
    }

    this.setSecret(SECRET_LICENSE_TOKEN, data.token);
    this.deleteSetting(SETTING_REVOKED);
    this.deleteSetting(SETTING_EXPIRED);
    this.setSetting(SETTING_LAST_REFRESH, String(this.now()));
    if (Array.isArray(data.devices)) this.setSetting(SETTING_DEVICES, JSON.stringify(data.devices));
    this.onChange?.({ updatesUntil: this.updatesUntil() });
    return true;
  }

  /**
   * Deactivates this device (or another device ID on the same license) to free an activation slot.
   * Accepts an optional `licenseKey` fallback so an unactivated 4th device that hit `DEVICE_LIMIT_REACHED`
   * can release one of its older slots before retrying activation.
   */
  async deactivate(targetDeviceId?: string, opts?: { licenseKey?: string }): Promise<void> {
    const myId = this.deviceId();
    const target = targetDeviceId?.trim() || myId;
    const rawKey = this.getSecret(SECRET_LICENSE_KEY) || (opts?.licenseKey?.trim() ? normalizeLicenseKey(opts.licenseKey) : null);

    if (target !== myId && !rawKey) {
      throw new HttpError(400, t().license.noActiveLicense);
    }

    if (rawKey) {
      try {
        const res = await this.fetcher(`${this.apiUrl}/v1/licenses/deactivate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ licenseKey: rawKey, deviceId: myId, targetDeviceId: target }),
        });
        if (res.ok) {
          const data = (await res.json().catch(() => ({}))) as { devices?: LicenseDeviceView[] };
          if (Array.isArray(data.devices)) this.setSetting(SETTING_DEVICES, JSON.stringify(data.devices));
        } else if (target !== myId) {
          throw new HttpError(502, t().license.deactivateFailed);
        }
      } catch (err) {
        if (err instanceof HttpError) throw err;
        if (target !== myId) throw new HttpError(502, t().license.serverUnreachable);
        // Removing local device still succeeds offline.
      }
    }

    if (target === myId) {
      this.deleteSecret(SECRET_LICENSE_KEY);
      this.deleteSecret(SECRET_LICENSE_TOKEN);
      this.deleteSetting(SETTING_REVOKED);
      this.deleteSetting(SETTING_EXPIRED);
      this.deleteSetting(SETTING_DEVICES);
      this.deleteSetting(SETTING_LAST_REFRESH);
    }
    this.onChange?.({ updatesUntil: this.updatesUntil() });
  }

  /** Requests a short-lived Paddle Customer Portal URL for managing or canceling a Pro Monthly subscription. */
  async billingPortalUrl(): Promise<string> {
    const key = this.getSecret(SECRET_LICENSE_KEY);
    if (!key) throw new HttpError(400, t().license.noActiveLicense);

    let res: Response;
    try {
      res = await this.fetcher(`${this.apiUrl}/v1/billing/portal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ licenseKey: key }),
      });
    } catch {
      throw new HttpError(502, t().license.serverUnreachable);
    }

    const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
    if (!res.ok || typeof data.url !== 'string' || !data.url.startsWith('https://')) {
      throw new HttpError(502, data.error || t().license.portalFailed);
    }
    return data.url;
  }
}
