/**
 * Harness Relay Licensing & Paddle Billing Cloudflare Worker (`license.harnessrelay.app`).
 *
 * Zero external dependencies — uses standard Web Crypto API (`crypto.subtle`) and minimal D1 interfaces
 * so the exact same module runs on Cloudflare Workers and in Node 24 Vitest tests (`test/licensing-worker.test.ts`).
 */
import {
  LICENSE_DEFAULTS,
  LICENSE_TOKEN_PREFIX,
  addOneYearIsoDate,
  isoDateFromEpoch,
  maskEmail,
  maskLicenseKey,
  normalizeLicenseKey,
} from '../src/shared/licensing.ts';
import type { LicensePayload, LicensePlan } from '../src/shared/types.ts';

/** Minimal Cloudflare D1 subset used by the worker (also implemented in Vitest with `node:sqlite`). */
export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}

export interface D1Database {
  prepare(query: string): D1Statement;
}

export interface Env {
  DB: D1Database;
  /** Paddle Billing webhook signing secret (`pdl_ntfset_...`). */
  PADDLE_WEBHOOK_SECRET: string;
  /** Paddle Billing API key (`pdl_live_apikey_...` or `pdl_sdbx_apikey_...`) for Customer Portal sessions. */
  PADDLE_API_KEY?: string;
  /** Paddle Billing API base URL (`https://api.paddle.com` or `https://sandbox-api.paddle.com`). */
  PADDLE_API_BASE_URL?: string;
  /** Base64-encoded PKCS#8 Ed25519 private key used to sign `hr1` entitlement tokens. */
  LICENSE_SIGNING_PRIVATE_KEY_PKCS8: string;
  /** Paddle Price ID for Pro Monthly (`pri_...`). */
  PADDLE_PRICE_PRO_MONTHLY: string;
  /** Paddle Price ID for Pro Perpetual (`pri_...`). */
  PADDLE_PRICE_PRO_PERPETUAL: string;
  /** Optional Paddle Price ID for a 1-year Perpetual updates extension (`pri_...`). */
  PADDLE_PRICE_UPDATES_EXTEND?: string;
  /** Allowed browser Origin for `/v1/checkout/claim` (e.g. `https://harnessrelay.app`). */
  ALLOWED_ORIGIN?: string;
  /** Optional webhook URL to forward newly minted keys to an email provider (e.g. Resend/Postmark bridge). */
  EMAIL_WEBHOOK_URL?: string;
  EMAIL_WEBHOOK_SECRET?: string;
}

export interface WorkerDeps {
  now?: () => number;
  fetcher?: (url: string, init: RequestInit) => Promise<Response>;
  randomBytes?: (length: number) => Uint8Array;
}

interface LicenseRow {
  id: string;
  license_key_hash: string;
  key_hint: string;
  plan: Exclude<LicensePlan, 'free'>;
  status: 'active' | 'canceled' | 'past_due' | 'revoked';
  paddle_customer_id: string | null;
  paddle_subscription_id: string | null;
  paddle_transaction_id: string | null;
  email_hash: string | null;
  email_hint: string | null;
  period_end_at: number | null;
  cancel_at_period_end: number;
  updates_until: string | null;
  max_devices: number;
  created_at: number;
  updated_at: number;
}

interface ActivationRow {
  license_id: string;
  device_id: string;
  device_name: string;
  platform: string;
  activated_at: number;
  last_seen_at: number;
  revoked_at: number | null;
}

const KEY_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const WEBHOOK_MAX_SKEW_MS = 5 * 60_000;
const CHECKOUT_CLAIM_TTL_MS = 30 * 60_000;
const MAX_BODY_BYTES = 256 * 1024;
const enc = new TextEncoder();

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function toHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += bytes[i]!.toString(16).padStart(2, '0');
  return hex;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(value));
  return toHex(new Uint8Array(digest));
}

function defaultRandomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  crypto.getRandomValues(out);
  return out;
}

/** Generates a human-readable high-entropy license key (`HRPRO-XXXX-XXXX-XXXX-XXXX`, 80 bits). */
export function generateLicenseKey(randomBytes: (n: number) => Uint8Array = defaultRandomBytes): string {
  const bytes = randomBytes(16);
  const groups: string[] = [];
  for (let g = 0; g < 4; g++) {
    let part = '';
    for (let i = 0; i < 4; i++) {
      part += KEY_ALPHABET[bytes[g * 4 + i]! % KEY_ALPHABET.length];
    }
    groups.push(part);
  }
  return `HRPRO-${groups.join('-')}`;
}

/**
 * Verifies Paddle Billing's `Paddle-Signature: ts=<unix>;h1=<hex>` header against raw request bytes
 * using HMAC-SHA256 in constant time with a +/-5-minute replay window.
 */
export async function verifyPaddleSignature(
  rawBody: string,
  header: string | null,
  secret: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  if (!header || !secret) return false;
  let tsStr = '';
  const signatures: string[] = [];
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === 'ts') tsStr = v;
    else if (k === 'h1' && /^[0-9a-fA-F]{64}$/.test(v)) signatures.push(v.toLowerCase());
  }
  if (!/^\d{9,12}$/.test(tsStr) || signatures.length === 0) return false;
  const tsMs = Number(tsStr) * 1000;
  if (!Number.isFinite(tsMs) || Math.abs(nowMs - tsMs) > WEBHOOK_MAX_SKEW_MS) return false;

  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`${tsStr}:${rawBody}`)));
  const expected = toHex(mac);
  const expectedBytes = enc.encode(expected);
  return signatures.some((sig) => timingSafeEqualBytes(enc.encode(sig), expectedBytes));
}

/** Signs a `LicensePayload` into an `hr1.<payloadB64u>.<sigB64u>` Ed25519 entitlement token. */
export async function signLicensePayload(payload: LicensePayload, privateKeyPkcs8Base64: string): Promise<string> {
  const keyBytes = base64ToBytes(privateKeyPkcs8Base64);
  const key = await crypto.subtle.importKey('pkcs8', keyBytes as BufferSource, { name: 'Ed25519' }, false, ['sign']);
  const payloadB64u = bytesToBase64Url(enc.encode(JSON.stringify(payload)));
  const signingInput = `${LICENSE_TOKEN_PREFIX}${payloadB64u}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, key, enc.encode(signingInput)));
  return `${signingInput}.${bytesToBase64Url(sig)}`;
}

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(extraHeaders ?? {}),
    },
  });
}

function corsHeaders(req: Request, env: Env): Record<string, string> {
  const origin = req.headers.get('Origin');
  const allowed = env.ALLOWED_ORIGIN?.trim();
  if (!origin || !allowed || origin !== allowed) return {};
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
}

async function readLimitedText(req: Request): Promise<string | undefined> {
  const text = await req.text();
  if (enc.encode(text).byteLength > MAX_BODY_BYTES) return undefined;
  return text;
}

function parseEpochMs(isoOrMs: unknown, fallback: number): number {
  if (typeof isoOrMs === 'number' && Number.isFinite(isoOrMs)) return isoOrMs;
  if (typeof isoOrMs === 'string' && isoOrMs.trim()) {
    const t = Date.parse(isoOrMs);
    if (Number.isFinite(t)) return t;
  }
  return fallback;
}

function extractPriceIds(data: Record<string, unknown>): string[] {
  const items = Array.isArray(data.items) ? data.items : [];
  const out: string[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const price = rec.price && typeof rec.price === 'object' ? (rec.price as Record<string, unknown>) : undefined;
    const id = typeof price?.id === 'string' ? price.id : typeof rec.price_id === 'string' ? rec.price_id : undefined;
    if (id) out.push(id);
  }
  return out;
}

function extractPeriodEnd(data: Record<string, unknown>): number | undefined {
  const period =
    data.current_billing_period && typeof data.current_billing_period === 'object'
      ? (data.current_billing_period as Record<string, unknown>)
      : data.billing_period && typeof data.billing_period === 'object'
        ? (data.billing_period as Record<string, unknown>)
        : undefined;
  if (period && typeof period.ends_at === 'string') {
    const t = Date.parse(period.ends_at);
    if (Number.isFinite(t)) return t;
  }
  return undefined;
}

function extractEmail(data: Record<string, unknown>): string | undefined {
  const customer = data.customer && typeof data.customer === 'object' ? (data.customer as Record<string, unknown>) : undefined;
  const billingDetails =
    data.billing_details && typeof data.billing_details === 'object' ? (data.billing_details as Record<string, unknown>) : undefined;
  const custom = data.custom_data && typeof data.custom_data === 'object' ? (data.custom_data as Record<string, unknown>) : undefined;
  const raw =
    (typeof customer?.email === 'string' && customer.email) ||
    (typeof data.customer_email === 'string' && data.customer_email) ||
    (typeof billingDetails?.email === 'string' && billingDetails.email) ||
    (typeof custom?.email === 'string' && custom.email) ||
    undefined;
  return raw ? raw.trim().toLowerCase() : undefined;
}

/**
 * Resolves the buyer's email for a `transaction.completed` webhook.
 * Standard Paddle Billing transaction webhooks often include only `customer_id` without an inline
 * `customer.email`, so fall back to `GET /customers/{customer_id}` via the Paddle API when configured.
 */
async function resolveCustomerEmail(
  data: Record<string, unknown>,
  customerId: string | null,
  env: Env,
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
): Promise<string | undefined> {
  const inline = extractEmail(data);
  if (inline) return inline;
  if (!customerId || !env.PADDLE_API_KEY) return undefined;
  const base = (env.PADDLE_API_BASE_URL || 'https://api.paddle.com').replace(/\/+$/, '');
  try {
    const res = await fetcher(`${base}/customers/${encodeURIComponent(customerId)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${env.PADDLE_API_KEY}` },
    });
    if (!res.ok) return undefined;
    const parsed = (await res.json()) as { data?: { email?: unknown } };
    const raw = typeof parsed.data?.email === 'string' ? parsed.data.email.trim().toLowerCase() : '';
    return raw || undefined;
  } catch {
    // Do not fail license provisioning if the optional customer lookup is transiently unavailable.
    return undefined;
  }
}

function extractCustomLicenseKey(data: Record<string, unknown>): string | undefined {
  const custom = data.custom_data && typeof data.custom_data === 'object' ? (data.custom_data as Record<string, unknown>) : undefined;
  return typeof custom?.license_key === 'string' && custom.license_key.trim() ? normalizeLicenseKey(custom.license_key) : undefined;
}

function licenseEntitledNow(row: LicenseRow, now: number): { ok: true } | { ok: false; reason: 'revoked' | 'expired' } {
  if (row.status === 'revoked') return { ok: false, reason: 'revoked' };
  if (row.plan === 'pro_perpetual') return { ok: true };
  if (row.status === 'active') return { ok: true };
  // Canceled or past_due monthly subscription stays valid through the paid period end.
  if (row.period_end_at !== null && now <= row.period_end_at) return { ok: true };
  return { ok: false, reason: 'expired' };
}

function buildPayload(row: LicenseRow, deviceId: string, now: number): LicensePayload {
  if (row.plan === 'pro_perpetual') {
    return {
      v: 1,
      licenseId: row.id,
      keyHint: row.key_hint,
      plan: 'pro_perpetual',
      ...(row.email_hint ? { emailHint: row.email_hint } : {}),
      deviceId,
      maxDevices: row.max_devices,
      issuedAt: now,
      updatesUntil: row.updates_until ?? addOneYearIsoDate(row.created_at),
    };
  }
  const leaseEnd = now + LICENSE_DEFAULTS.monthlyLeaseMs;
  const effectiveExpiry =
    row.status === 'canceled' && row.period_end_at !== null ? Math.min(leaseEnd, row.period_end_at + 24 * 60 * 60 * 1000) : leaseEnd;
  return {
    v: 1,
    licenseId: row.id,
    keyHint: row.key_hint,
    plan: 'pro_monthly',
    ...(row.email_hint ? { emailHint: row.email_hint } : {}),
    deviceId,
    maxDevices: row.max_devices,
    issuedAt: now,
    expiresAt: effectiveExpiry,
    ...(row.period_end_at !== null ? { periodEndAt: row.period_end_at } : {}),
    ...(row.cancel_at_period_end ? { cancelAtPeriodEnd: true } : {}),
  };
}

async function listActiveDevices(db: D1Database, licenseId: string, currentDeviceId: string) {
  const { results } = await db
    .prepare(
      `SELECT device_id, device_name, platform, activated_at, last_seen_at
       FROM activations
       WHERE license_id = ? AND revoked_at IS NULL
       ORDER BY activated_at ASC`,
    )
    .bind(licenseId)
    .all<ActivationRow>();
  return results.map((a) => ({
    deviceId: a.device_id,
    deviceName: a.device_name,
    platform: a.platform,
    activatedAt: a.activated_at,
    lastSeenAt: a.last_seen_at,
    current: a.device_id === currentDeviceId,
  }));
}

async function findLicenseByKey(db: D1Database, rawKey: string): Promise<LicenseRow | null> {
  const normalized = normalizeLicenseKey(rawKey);
  if (!normalized || normalized.length > 128) return null;
  const hash = await sha256Hex(normalized);
  return db.prepare('SELECT * FROM licenses WHERE license_key_hash = ?').bind(hash).first<LicenseRow>();
}

async function notifyEmailHook(
  env: Env,
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
  payload: { email: string; licenseKey: string; plan: Exclude<LicensePlan, 'free'>; updatesUntil?: string },
): Promise<void> {
  if (!env.EMAIL_WEBHOOK_URL) return;
  try {
    await fetcher(env.EMAIL_WEBHOOK_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(env.EMAIL_WEBHOOK_SECRET ? { Authorization: `Bearer ${env.EMAIL_WEBHOOK_SECRET}` } : {}),
      },
      body: JSON.stringify(payload),
    });
  } catch {
    // Email delivery failures should not cause Paddle to keep retrying a provisioned transaction.
  }
}

async function handlePaddleWebhook(req: Request, env: Env, deps: Required<WorkerDeps>): Promise<Response> {
  const rawBody = await readLimitedText(req);
  if (rawBody === undefined) return jsonResponse({ error: 'Payload too large' }, 413);

  const now = deps.now();
  const sigOk = await verifyPaddleSignature(rawBody, req.headers.get('Paddle-Signature'), env.PADDLE_WEBHOOK_SECRET, now);
  if (!sigOk) return jsonResponse({ error: 'Invalid Paddle signature' }, 401);

  let event: { event_id?: unknown; event_type?: unknown; occurred_at?: unknown; data?: unknown };
  try {
    event = JSON.parse(rawBody) as typeof event;
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400);
  }

  const eventId = typeof event.event_id === 'string' && event.event_id.trim() ? event.event_id.trim() : undefined;
  const eventType = typeof event.event_type === 'string' && event.event_type.trim() ? event.event_type.trim() : undefined;
  const data = event.data && typeof event.data === 'object' ? (event.data as Record<string, unknown>) : undefined;
  if (!eventId || !eventType || !data) return jsonResponse({ error: 'Malformed Paddle event' }, 400);

  const occurredAt = parseEpochMs(event.occurred_at, now);

  // Opportunistically purge expired unclaimed plaintext keys from checkout_claims.
  await env.DB.prepare('UPDATE checkout_claims SET license_key = NULL WHERE expires_at < ? AND license_key IS NOT NULL').bind(now).run();

  // Upfront atomic idempotency guard: claim event_id before performing mutations so concurrent duplicate
  // webhooks cannot double-provision or double-extend `updates_until`.
  const claimed = await env.DB.prepare(
    'INSERT OR IGNORE INTO paddle_events (event_id, event_type, occurred_at, processed_at) VALUES (?, ?, ?, ?)',
  )
    .bind(eventId, eventType, occurredAt, now)
    .run();
  if ((claimed.meta?.changes ?? 0) === 0) return jsonResponse({ ok: true, duplicate: true });

  try {
    if (eventType === 'transaction.completed') {
      const txId = typeof data.id === 'string' ? data.id : undefined;
      const customerId = typeof data.customer_id === 'string' ? data.customer_id : null;
      const subscriptionId = typeof data.subscription_id === 'string' ? data.subscription_id : null;
      const priceIds = extractPriceIds(data);
      const periodEnd = extractPeriodEnd(data) ?? null;

      if (env.PADDLE_PRICE_UPDATES_EXTEND && priceIds.includes(env.PADDLE_PRICE_UPDATES_EXTEND)) {
        // Extend an existing Pro Perpetual license by +1 year from max(current updates_until, occurredAt).
        const customKey = extractCustomLicenseKey(data);
        let existing: LicenseRow | null = customKey ? await findLicenseByKey(env.DB, customKey) : null;
        if (!existing && customerId) {
          existing = await env.DB.prepare(
            `SELECT * FROM licenses WHERE paddle_customer_id = ? AND plan = 'pro_perpetual' ORDER BY created_at DESC LIMIT 1`,
          )
            .bind(customerId)
            .first<LicenseRow>();
        }
        if (existing && existing.status !== 'revoked') {
          const baseIso =
            existing.updates_until && existing.updates_until > isoDateFromEpoch(occurredAt)
              ? existing.updates_until
              : isoDateFromEpoch(occurredAt);
          const baseEpoch = Date.parse(`${baseIso}T00:00:00Z`);
          const nextUntil = addOneYearIsoDate(Number.isFinite(baseEpoch) ? baseEpoch : occurredAt);
          await env.DB.prepare('UPDATE licenses SET updates_until = ?, updated_at = ? WHERE id = ?')
            .bind(nextUntil, now, existing.id)
            .run();
        }
      } else if (priceIds.includes(env.PADDLE_PRICE_PRO_PERPETUAL)) {
        const existing = txId ? await env.DB.prepare('SELECT id FROM licenses WHERE paddle_transaction_id = ?').bind(txId).first() : null;
        if (!existing) {
          const email = await resolveCustomerEmail(data, customerId, env, deps.fetcher);
          const emailHash = email ? await sha256Hex(email) : null;
          const emailHint = maskEmail(email) ?? null;
          const licenseKey = generateLicenseKey(deps.randomBytes);
          const keyHash = await sha256Hex(licenseKey);
          const keyHint = maskLicenseKey(licenseKey);
          const id = crypto.randomUUID();
          const updatesUntil = addOneYearIsoDate(occurredAt);
          await env.DB.prepare(
            `INSERT INTO licenses (
               id, license_key_hash, key_hint, plan, status, paddle_customer_id, paddle_transaction_id,
               email_hash, email_hint, updates_until, max_devices, created_at, updated_at
             ) VALUES (?, ?, ?, 'pro_perpetual', 'active', ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
            .bind(id, keyHash, keyHint, customerId, txId ?? null, emailHash, emailHint, updatesUntil, LICENSE_DEFAULTS.maxDevices, now, now)
            .run();
          if (txId && emailHash) {
            await env.DB.prepare(
              `INSERT OR REPLACE INTO checkout_claims (transaction_id, email_hash, license_key, license_id, expires_at)
               VALUES (?, ?, ?, ?, ?)`,
            )
              .bind(txId, emailHash, licenseKey, id, now + CHECKOUT_CLAIM_TTL_MS)
              .run();
          }
          if (email) {
            await notifyEmailHook(env, deps.fetcher, { email, licenseKey, plan: 'pro_perpetual', updatesUntil });
          }
        }
      } else if (priceIds.includes(env.PADDLE_PRICE_PRO_MONTHLY)) {
        // Monthly initial payment or renewal: update existing subscription row if present (preserving revoked status), else mint a new key.
        const existing = subscriptionId
          ? await env.DB.prepare('SELECT * FROM licenses WHERE paddle_subscription_id = ?').bind(subscriptionId).first<LicenseRow>()
          : txId
            ? await env.DB.prepare('SELECT * FROM licenses WHERE paddle_transaction_id = ?').bind(txId).first<LicenseRow>()
            : null;
        if (existing) {
          await env.DB.prepare(
            `UPDATE licenses
             SET status = CASE WHEN status = 'revoked' THEN 'revoked' ELSE 'active' END,
                 paddle_customer_id = COALESCE(?, paddle_customer_id),
                 period_end_at = COALESCE(?, period_end_at),
                 cancel_at_period_end = 0,
                 updated_at = ?
             WHERE id = ?`,
          )
            .bind(customerId, periodEnd, now, existing.id)
            .run();
        } else {
          const email = await resolveCustomerEmail(data, customerId, env, deps.fetcher);
          const emailHash = email ? await sha256Hex(email) : null;
          const emailHint = maskEmail(email) ?? null;
          const licenseKey = generateLicenseKey(deps.randomBytes);
          const keyHash = await sha256Hex(licenseKey);
          const keyHint = maskLicenseKey(licenseKey);
          const id = crypto.randomUUID();
          await env.DB.prepare(
            `INSERT INTO licenses (
               id, license_key_hash, key_hint, plan, status, paddle_customer_id, paddle_subscription_id,
               paddle_transaction_id, email_hash, email_hint, period_end_at, max_devices, created_at, updated_at
             ) VALUES (?, ?, ?, 'pro_monthly', 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
            .bind(
              id,
              keyHash,
              keyHint,
              customerId,
              subscriptionId,
              txId ?? null,
              emailHash,
              emailHint,
              periodEnd,
              LICENSE_DEFAULTS.maxDevices,
              now,
              now,
            )
            .run();
          if (txId && emailHash) {
            await env.DB.prepare(
              `INSERT OR REPLACE INTO checkout_claims (transaction_id, email_hash, license_key, license_id, expires_at)
               VALUES (?, ?, ?, ?, ?)`,
            )
              .bind(txId, emailHash, licenseKey, id, now + CHECKOUT_CLAIM_TTL_MS)
              .run();
          }
          if (email) {
            await notifyEmailHook(env, deps.fetcher, { email, licenseKey, plan: 'pro_monthly' });
          }
        }
      }
    } else if (
      eventType === 'subscription.created' ||
      eventType === 'subscription.activated' ||
      eventType === 'subscription.updated' ||
      eventType === 'subscription.canceled' ||
      eventType === 'subscription.past_due' ||
      eventType === 'subscription.paused'
    ) {
      const subId = typeof data.id === 'string' ? data.id : undefined;
      if (subId) {
        const paddleStatus = typeof data.status === 'string' ? data.status : '';
        const scheduledChange =
          data.scheduled_change && typeof data.scheduled_change === 'object'
            ? (data.scheduled_change as Record<string, unknown>)
            : undefined;
        const cancelScheduled =
          scheduledChange?.action === 'cancel' || eventType === 'subscription.canceled' || paddleStatus === 'canceled';
        const mappedStatus: LicenseRow['status'] =
          eventType === 'subscription.canceled' || paddleStatus === 'canceled'
            ? 'canceled'
            : eventType === 'subscription.past_due' ||
                eventType === 'subscription.paused' ||
                paddleStatus === 'past_due' ||
                paddleStatus === 'paused'
              ? 'past_due'
              : 'active';
        const periodEnd = extractPeriodEnd(data) ?? null;
        await env.DB.prepare(
          `UPDATE licenses
           SET status = CASE WHEN status = 'revoked' THEN 'revoked' ELSE ? END,
               period_end_at = COALESCE(?, period_end_at),
               cancel_at_period_end = ?,
               updated_at = ?
           WHERE paddle_subscription_id = ?`,
        )
          .bind(mappedStatus, periodEnd, cancelScheduled ? 1 : 0, now, subId)
          .run();
      }
    } else if (eventType === 'adjustment.created' || eventType === 'adjustment.updated') {
      const action = typeof data.action === 'string' ? data.action : '';
      const status = typeof data.status === 'string' ? data.status : '';
      const adjType = typeof data.type === 'string' ? data.type : 'full';
      const txId = typeof data.transaction_id === 'string' ? data.transaction_id : undefined;
      const subId = typeof data.subscription_id === 'string' ? data.subscription_id : undefined;
      // Only full refunds/chargebacks revoke the license; partial adjustments (e.g. VAT/goodwill credits) keep it active.
      if (adjType !== 'partial' && (action === 'refund' || action === 'chargeback') && (status === 'approved' || status === 'completed')) {
        if (txId) {
          await env.DB.prepare(`UPDATE licenses SET status = 'revoked', updated_at = ? WHERE paddle_transaction_id = ?`)
            .bind(now, txId)
            .run();
        }
        if (subId) {
          await env.DB.prepare(`UPDATE licenses SET status = 'revoked', updated_at = ? WHERE paddle_subscription_id = ?`)
            .bind(now, subId)
            .run();
        }
      }
    }
  } catch (err) {
    // Release the idempotency claim so Paddle can retry transient DB failures cleanly.
    await env.DB.prepare('DELETE FROM paddle_events WHERE event_id = ?')
      .bind(eventId)
      .run()
      .catch(() => {});
    throw err;
  }

  return jsonResponse({ ok: true });
}

async function handleCheckoutClaim(req: Request, env: Env, deps: Required<WorkerDeps>): Promise<Response> {
  const headers = corsHeaders(req, env);
  const raw = await readLimitedText(req);
  if (raw === undefined) return jsonResponse({ error: 'Payload too large' }, 413, headers);
  let body: { transactionId?: unknown; email?: unknown };
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400, headers);
  }
  const txId = typeof body.transactionId === 'string' ? body.transactionId.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!txId || !email) return jsonResponse({ error: 'transactionId and email are required' }, 400, headers);

  const now = deps.now();
  await env.DB.prepare('UPDATE checkout_claims SET license_key = NULL WHERE expires_at < ? AND license_key IS NOT NULL').bind(now).run();
  const row = await env.DB.prepare(
    `SELECT c.transaction_id, c.email_hash, c.license_key, c.expires_at, c.claimed_at, l.plan, l.updates_until
     FROM checkout_claims c
     JOIN licenses l ON l.id = c.license_id
     WHERE c.transaction_id = ?`,
  )
    .bind(txId)
    .first<{
      transaction_id: string;
      email_hash: string;
      license_key: string | null;
      expires_at: number;
      claimed_at: number | null;
      plan: Exclude<LicensePlan, 'free'>;
      updates_until: string | null;
    }>();

  if (!row) return jsonResponse({ status: 'pending' }, 202, headers);
  if (now > row.expires_at) return jsonResponse({ error: 'Claim window expired' }, 410, headers);
  const emailHash = await sha256Hex(email);
  if (!timingSafeEqualBytes(enc.encode(emailHash), enc.encode(row.email_hash))) {
    return jsonResponse({ error: 'Email does not match purchase' }, 403, headers);
  }
  if (!row.license_key) {
    return jsonResponse({ error: 'License key was already claimed; check your email receipt' }, 409, headers);
  }

  // Wipe raw key from claim table once revealed.
  await env.DB.prepare('UPDATE checkout_claims SET license_key = NULL, claimed_at = ? WHERE transaction_id = ?').bind(now, txId).run();

  return jsonResponse(
    {
      licenseKey: row.license_key,
      plan: row.plan,
      ...(row.updates_until ? { updatesUntil: row.updates_until } : {}),
    },
    200,
    headers,
  );
}

async function handleActivate(req: Request, env: Env, deps: Required<WorkerDeps>): Promise<Response> {
  const raw = await readLimitedText(req);
  if (raw === undefined) return jsonResponse({ error: 'Payload too large' }, 413);
  let body: { licenseKey?: unknown; deviceId?: unknown; deviceName?: unknown; platform?: unknown };
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400);
  }
  const licenseKey = typeof body.licenseKey === 'string' ? body.licenseKey : '';
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim().slice(0, 128) : '';
  const deviceName = typeof body.deviceName === 'string' && body.deviceName.trim() ? body.deviceName.trim().slice(0, 120) : 'Desktop';
  const platform = typeof body.platform === 'string' && body.platform.trim() ? body.platform.trim().slice(0, 64) : 'unknown';
  if (!licenseKey || !deviceId) return jsonResponse({ error: 'licenseKey and deviceId are required' }, 400);

  const row = await findLicenseByKey(env.DB, licenseKey);
  if (!row) return jsonResponse({ error: 'Invalid license key', code: 'LICENSE_NOT_FOUND' }, 404);

  const now = deps.now();
  const entitled = licenseEntitledNow(row, now);
  if (!entitled.ok) {
    return jsonResponse(
      {
        error: entitled.reason === 'revoked' ? 'License has been revoked' : 'Subscription has expired',
        code: entitled.reason === 'revoked' ? 'LICENSE_REVOKED' : 'LICENSE_EXPIRED',
      },
      403,
    );
  }

  const existing = await env.DB.prepare('SELECT * FROM activations WHERE license_id = ? AND device_id = ?')
    .bind(row.id, deviceId)
    .first<ActivationRow>();

  if (existing && existing.revoked_at === null) {
    await env.DB.prepare('UPDATE activations SET device_name = ?, platform = ?, last_seen_at = ? WHERE license_id = ? AND device_id = ?')
      .bind(deviceName, platform, now, row.id, deviceId)
      .run();
  } else {
    const devices = await listActiveDevices(env.DB, row.id, deviceId);
    if (devices.length >= row.max_devices) {
      return jsonResponse(
        {
          error: `Device limit reached (${row.max_devices}). Deactivate an existing device first.`,
          code: 'DEVICE_LIMIT_REACHED',
          maxDevices: row.max_devices,
          devices,
        },
        409,
      );
    }
    await env.DB.prepare(
      `INSERT OR REPLACE INTO activations (license_id, device_id, device_name, platform, activated_at, last_seen_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL)`,
    )
      .bind(row.id, deviceId, deviceName, platform, now, now)
      .run();
    // Guard against concurrent activation races exceeding max_devices.
    const postDevices = await listActiveDevices(env.DB, row.id, deviceId);
    if (postDevices.length > row.max_devices) {
      await env.DB.prepare('UPDATE activations SET revoked_at = ? WHERE license_id = ? AND device_id = ?')
        .bind(now, row.id, deviceId)
        .run();
      const remaining = await listActiveDevices(env.DB, row.id, deviceId);
      return jsonResponse(
        {
          error: `Device limit reached (${row.max_devices}). Deactivate an existing device first.`,
          code: 'DEVICE_LIMIT_REACHED',
          maxDevices: row.max_devices,
          devices: remaining,
        },
        409,
      );
    }
  }

  const payload = buildPayload(row, deviceId, now);
  const token = await signLicensePayload(payload, env.LICENSE_SIGNING_PRIVATE_KEY_PKCS8);
  const devices = await listActiveDevices(env.DB, row.id, deviceId);
  return jsonResponse({ token, payload, devices });
}

async function handleRefresh(req: Request, env: Env, deps: Required<WorkerDeps>): Promise<Response> {
  const raw = await readLimitedText(req);
  if (raw === undefined) return jsonResponse({ error: 'Payload too large' }, 413);
  let body: { licenseKey?: unknown; deviceId?: unknown };
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400);
  }
  const licenseKey = typeof body.licenseKey === 'string' ? body.licenseKey : '';
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim().slice(0, 128) : '';
  if (!licenseKey || !deviceId) return jsonResponse({ error: 'licenseKey and deviceId are required' }, 400);

  const row = await findLicenseByKey(env.DB, licenseKey);
  if (!row) return jsonResponse({ error: 'Invalid license key', code: 'LICENSE_NOT_FOUND' }, 404);

  const activation = await env.DB.prepare('SELECT * FROM activations WHERE license_id = ? AND device_id = ? AND revoked_at IS NULL')
    .bind(row.id, deviceId)
    .first<ActivationRow>();
  if (!activation) {
    return jsonResponse({ error: 'Device is not activated for this license', code: 'DEVICE_NOT_ACTIVATED' }, 403);
  }

  const now = deps.now();
  const entitled = licenseEntitledNow(row, now);
  if (!entitled.ok) {
    return jsonResponse(
      {
        error: entitled.reason === 'revoked' ? 'License has been revoked' : 'Subscription has expired',
        code: entitled.reason === 'revoked' ? 'LICENSE_REVOKED' : 'LICENSE_EXPIRED',
      },
      403,
    );
  }

  await env.DB.prepare('UPDATE activations SET last_seen_at = ? WHERE license_id = ? AND device_id = ?').bind(now, row.id, deviceId).run();

  const payload = buildPayload(row, deviceId, now);
  const token = await signLicensePayload(payload, env.LICENSE_SIGNING_PRIVATE_KEY_PKCS8);
  const devices = await listActiveDevices(env.DB, row.id, deviceId);
  return jsonResponse({ token, payload, devices });
}

async function handleDeactivate(req: Request, env: Env, deps: Required<WorkerDeps>): Promise<Response> {
  const raw = await readLimitedText(req);
  if (raw === undefined) return jsonResponse({ error: 'Payload too large' }, 413);
  let body: { licenseKey?: unknown; deviceId?: unknown; targetDeviceId?: unknown };
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400);
  }
  const licenseKey = typeof body.licenseKey === 'string' ? body.licenseKey : '';
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim().slice(0, 128) : '';
  const target =
    typeof body.targetDeviceId === 'string' && body.targetDeviceId.trim() ? body.targetDeviceId.trim().slice(0, 128) : deviceId;
  if (!licenseKey || !target) return jsonResponse({ error: 'licenseKey and deviceId are required' }, 400);

  const row = await findLicenseByKey(env.DB, licenseKey);
  if (!row) return jsonResponse({ error: 'Invalid license key', code: 'LICENSE_NOT_FOUND' }, 404);

  const now = deps.now();
  await env.DB.prepare('UPDATE activations SET revoked_at = ? WHERE license_id = ? AND device_id = ? AND revoked_at IS NULL')
    .bind(now, row.id, target)
    .run();

  const devices = await listActiveDevices(env.DB, row.id, deviceId);
  return jsonResponse({ ok: true, devices });
}

async function handleBillingPortal(req: Request, env: Env, deps: Required<WorkerDeps>): Promise<Response> {
  const raw = await readLimitedText(req);
  if (raw === undefined) return jsonResponse({ error: 'Payload too large' }, 413);
  let body: { licenseKey?: unknown };
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400);
  }
  const licenseKey = typeof body.licenseKey === 'string' ? body.licenseKey : '';
  if (!licenseKey) return jsonResponse({ error: 'licenseKey is required' }, 400);

  const row = await findLicenseByKey(env.DB, licenseKey);
  if (!row || !row.paddle_customer_id) {
    return jsonResponse({ error: 'No Paddle billing profile found for this license' }, 404);
  }
  if (!env.PADDLE_API_KEY) {
    return jsonResponse({ error: 'Billing portal is not configured on the server' }, 503);
  }

  const base = (env.PADDLE_API_BASE_URL || 'https://api.paddle.com').replace(/\/+$/, '');
  const endpoint = `${base}/customers/${encodeURIComponent(row.paddle_customer_id)}/portal-sessions`;
  const res = await deps.fetcher(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.PADDLE_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(row.paddle_subscription_id ? { subscription_ids: [row.paddle_subscription_id] } : {}),
  });

  if (!res.ok) {
    return jsonResponse({ error: 'Could not create Paddle Customer Portal session' }, 502);
  }
  const parsed = (await res.json()) as {
    data?: { urls?: { general?: { overview?: string }; subscriptions?: { cancel_subscription?: string }[] } };
  };
  const url = parsed.data?.urls?.general?.overview;
  if (!url || !url.startsWith('https://')) {
    return jsonResponse({ error: 'Paddle returned no portal URL' }, 502);
  }
  return jsonResponse({ url });
}

/** Main request router, exported directly for Vitest tests. */
export async function handleRequest(req: Request, env: Env, deps: WorkerDeps = {}): Promise<Response> {
  const resolvedDeps: Required<WorkerDeps> = {
    now: deps.now ?? (() => Date.now()),
    fetcher: deps.fetcher ?? ((url, init) => fetch(url, init)),
    randomBytes: deps.randomBytes ?? defaultRandomBytes,
  };
  const url = new URL(req.url);

  if (req.method === 'OPTIONS' && url.pathname === '/v1/checkout/claim') {
    return new Response(null, { status: 204, headers: corsHeaders(req, env) });
  }
  if (req.method === 'GET' && url.pathname === '/health') {
    return jsonResponse({ ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/webhooks/paddle') {
    return handlePaddleWebhook(req, env, resolvedDeps);
  }
  if (req.method === 'POST' && url.pathname === '/v1/checkout/claim') {
    return handleCheckoutClaim(req, env, resolvedDeps);
  }
  if (req.method === 'POST' && url.pathname === '/v1/licenses/activate') {
    return handleActivate(req, env, resolvedDeps);
  }
  if (req.method === 'POST' && url.pathname === '/v1/licenses/refresh') {
    return handleRefresh(req, env, resolvedDeps);
  }
  if (req.method === 'POST' && url.pathname === '/v1/licenses/deactivate') {
    return handleDeactivate(req, env, resolvedDeps);
  }
  if (req.method === 'POST' && url.pathname === '/v1/billing/portal') {
    return handleBillingPortal(req, env, resolvedDeps);
  }

  return jsonResponse({ error: 'Not found' }, 404);
}

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return handleRequest(req, env);
  },
};
