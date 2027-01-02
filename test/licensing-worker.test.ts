import { createHmac, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { handleRequest, type D1Database, type D1Statement, type Env } from '../licensing/worker';
import { verifyLicenseToken } from '../src/server/licensing';

/** In-memory `node:sqlite` implementation of Cloudflare D1 for offline worker tests. */
function makeMemoryD1(): D1Database {
  const db = new DatabaseSync(':memory:');
  const schema = readFileSync(new URL('../licensing/schema.sql', import.meta.url), 'utf8');
  db.exec(schema);

  const stmt = (query: string, params: unknown[] = []): D1Statement => ({
    bind: (...values: unknown[]) => stmt(query, values),
    first: async <T>() => {
      const row = db.prepare(query).get(...(params as never[])) as T | undefined;
      return row ?? null;
    },
    all: async <T>() => {
      const results = db.prepare(query).all(...(params as never[])) as T[];
      return { results };
    },
    run: async () => {
      const res = db.prepare(query).run(...(params as never[]));
      return { success: true, meta: { changes: Number(res.changes ?? 0) } };
    },
  });
  return { prepare: (q) => stmt(q) };
}

function paddleSig(rawBody: string, secret: string, tsSec: number): string {
  const h1 = createHmac('sha256', secret).update(`${tsSec}:${rawBody}`).digest('hex');
  return `ts=${tsSec};h1=${h1}`;
}

function setupWorker() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicSpki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const privatePkcs8 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const env: Env = {
    DB: makeMemoryD1(),
    PADDLE_WEBHOOK_SECRET: 'pdl_ntfset_test_secret_12345',
    PADDLE_API_KEY: 'pdl_sdbx_apikey_test',
    PADDLE_API_BASE_URL: 'https://sandbox-api.paddle.com',
    LICENSE_SIGNING_PRIVATE_KEY_PKCS8: privatePkcs8,
    PADDLE_PRICE_PRO_MONTHLY: 'pri_monthly_9',
    PADDLE_PRICE_PRO_PERPETUAL: 'pri_perpetual_79',
    PADDLE_PRICE_UPDATES_EXTEND: 'pri_extend_1y',
    ALLOWED_ORIGIN: 'https://harnessrelay.app',
  };
  return { env, publicSpki };
}

describe('Cloudflare Licensing Worker (Paddle Billing)', () => {
  it('rejects invalid or stale Paddle-Signature headers and deduplicates events', async () => {
    const { env } = setupWorker();
    const now = Date.UTC(2026, 11, 31, 12, 0, 0);
    const body = JSON.stringify({
      event_id: 'evt_1',
      event_type: 'transaction.completed',
      occurred_at: new Date(now).toISOString(),
      data: {},
    });

    const bad = await handleRequest(
      new Request('https://license.harnessrelay.app/webhooks/paddle', {
        method: 'POST',
        headers: { 'Paddle-Signature': `ts=${Math.floor(now / 1000)};h1=${'0'.repeat(64)}` },
        body,
      }),
      env,
      { now: () => now },
    );
    expect(bad.status).toBe(401);

    const staleTs = Math.floor((now - 10 * 60_000) / 1000);
    const stale = await handleRequest(
      new Request('https://license.harnessrelay.app/webhooks/paddle', {
        method: 'POST',
        headers: { 'Paddle-Signature': paddleSig(body, env.PADDLE_WEBHOOK_SECRET, staleTs) },
        body,
      }),
      env,
      { now: () => now },
    );
    expect(stale.status).toBe(401);

    const goodTs = Math.floor(now / 1000);
    const ok1 = await handleRequest(
      new Request('https://license.harnessrelay.app/webhooks/paddle', {
        method: 'POST',
        headers: { 'Paddle-Signature': paddleSig(body, env.PADDLE_WEBHOOK_SECRET, goodTs) },
        body,
      }),
      env,
      { now: () => now },
    );
    expect(ok1.status).toBe(200);

    const dup = await handleRequest(
      new Request('https://license.harnessrelay.app/webhooks/paddle', {
        method: 'POST',
        headers: { 'Paddle-Signature': paddleSig(body, env.PADDLE_WEBHOOK_SECRET, goodTs) },
        body,
      }),
      env,
      { now: () => now },
    );
    expect(await dup.json()).toEqual({ ok: true, duplicate: true });
  });

  it('provisions Pro Perpetual ($79.99), claims key once, enforces 3 devices, and extends updates +1 year', async () => {
    const { env, publicSpki } = setupWorker();
    const now = Date.UTC(2026, 11, 31, 12, 0, 0);
    const ts = Math.floor(now / 1000);

    const webhookBody = JSON.stringify({
      event_id: 'evt_perp_1',
      event_type: 'transaction.completed',
      occurred_at: '2026-12-31T12:00:00Z',
      data: {
        id: 'txn_perp_1',
        customer_id: 'ctm_1',
        customer: { email: 'buyer@example.com' },
        items: [{ price: { id: env.PADDLE_PRICE_PRO_PERPETUAL } }],
      },
    });
    const whRes = await handleRequest(
      new Request('https://license.harnessrelay.app/webhooks/paddle', {
        method: 'POST',
        headers: { 'Paddle-Signature': paddleSig(webhookBody, env.PADDLE_WEBHOOK_SECRET, ts) },
        body: webhookBody,
      }),
      env,
      { now: () => now },
    );
    expect(whRes.status).toBe(200);

    // Wrong email cannot claim.
    const wrongClaim = await handleRequest(
      new Request('https://license.harnessrelay.app/v1/checkout/claim', {
        method: 'POST',
        body: JSON.stringify({ transactionId: 'txn_perp_1', email: 'other@example.com' }),
      }),
      env,
      { now: () => now },
    );
    expect(wrongClaim.status).toBe(403);

    // Matching email claims once.
    const claimRes = await handleRequest(
      new Request('https://license.harnessrelay.app/v1/checkout/claim', {
        method: 'POST',
        headers: { Origin: 'https://harnessrelay.app' },
        body: JSON.stringify({ transactionId: 'txn_perp_1', email: 'buyer@example.com' }),
      }),
      env,
      { now: () => now },
    );
    expect(claimRes.status).toBe(200);
    expect(claimRes.headers.get('Access-Control-Allow-Origin')).toBe('https://harnessrelay.app');
    const claimed = (await claimRes.json()) as { licenseKey: string; plan: string; updatesUntil: string };
    expect(claimed.licenseKey).toMatch(/^HRPRO-/);
    expect(claimed.plan).toBe('pro_perpetual');
    expect(claimed.updatesUntil).toBe('2027-12-31');

    // Second claim is refused (one-time reveal).
    const secondClaim = await handleRequest(
      new Request('https://license.harnessrelay.app/v1/checkout/claim', {
        method: 'POST',
        body: JSON.stringify({ transactionId: 'txn_perp_1', email: 'buyer@example.com' }),
      }),
      env,
      { now: () => now },
    );
    expect(secondClaim.status).toBe(409);

    // Activate 3 devices; 4th is rejected until one is deactivated.
    for (const dev of ['dev-1', 'dev-2', 'dev-3']) {
      const act = await handleRequest(
        new Request('https://license.harnessrelay.app/v1/licenses/activate', {
          method: 'POST',
          body: JSON.stringify({ licenseKey: claimed.licenseKey, deviceId: dev, deviceName: dev, platform: 'darwin arm64' }),
        }),
        env,
        { now: () => now },
      );
      expect(act.status).toBe(200);
      const body = (await act.json()) as { token: string };
      const verified = verifyLicenseToken(body.token, publicSpki);
      expect(verified.valid).toBe(true);
      expect(verified.payload?.updatesUntil).toBe('2027-12-31');
    }

    const fourth = await handleRequest(
      new Request('https://license.harnessrelay.app/v1/licenses/activate', {
        method: 'POST',
        body: JSON.stringify({ licenseKey: claimed.licenseKey, deviceId: 'dev-4', deviceName: 'Laptop 4', platform: 'win32' }),
      }),
      env,
      { now: () => now },
    );
    expect(fourth.status).toBe(409);

    // Deactivate dev-1 and activate dev-4.
    const deact = await handleRequest(
      new Request('https://license.harnessrelay.app/v1/licenses/deactivate', {
        method: 'POST',
        body: JSON.stringify({ licenseKey: claimed.licenseKey, deviceId: 'dev-2', targetDeviceId: 'dev-1' }),
      }),
      env,
      { now: () => now },
    );
    expect(deact.status).toBe(200);

    const fourthOk = await handleRequest(
      new Request('https://license.harnessrelay.app/v1/licenses/activate', {
        method: 'POST',
        body: JSON.stringify({ licenseKey: claimed.licenseKey, deviceId: 'dev-4', deviceName: 'Laptop 4', platform: 'win32' }),
      }),
      env,
      { now: () => now },
    );
    expect(fourthOk.status).toBe(200);

    // Purchase 1-year updates extension -> extends updatesUntil from 2027-12-31 to 2028-12-31.
    const extBody = JSON.stringify({
      event_id: 'evt_ext_1',
      event_type: 'transaction.completed',
      occurred_at: '2027-11-15T00:00:00Z',
      data: {
        id: 'txn_ext_1',
        customer_id: 'ctm_1',
        items: [{ price: { id: env.PADDLE_PRICE_UPDATES_EXTEND } }],
      },
    });
    const extNow = Date.UTC(2027, 10, 15);
    const extRes = await handleRequest(
      new Request('https://license.harnessrelay.app/webhooks/paddle', {
        method: 'POST',
        headers: { 'Paddle-Signature': paddleSig(extBody, env.PADDLE_WEBHOOK_SECRET, Math.floor(extNow / 1000)) },
        body: extBody,
      }),
      env,
      { now: () => extNow },
    );
    expect(extRes.status).toBe(200);

    const refreshed = await handleRequest(
      new Request('https://license.harnessrelay.app/v1/licenses/refresh', {
        method: 'POST',
        body: JSON.stringify({ licenseKey: claimed.licenseKey, deviceId: 'dev-4' }),
      }),
      env,
      { now: () => extNow },
    );
    expect(refreshed.status).toBe(200);
    const refreshedBody = (await refreshed.json()) as { token: string };
    expect(verifyLicenseToken(refreshedBody.token, publicSpki).payload?.updatesUntil).toBe('2028-12-31');
  });

  it('handles Pro Monthly lifecycle, Customer Portal, and refund revocation', async () => {
    const { env, publicSpki } = setupWorker();
    const now = Date.UTC(2026, 11, 1, 0, 0, 0);

    const subTx = JSON.stringify({
      event_id: 'evt_sub_tx',
      event_type: 'transaction.completed',
      occurred_at: '2026-12-01T00:00:00Z',
      data: {
        id: 'txn_sub_1',
        customer_id: 'ctm_sub',
        subscription_id: 'sub_1',
        customer: { email: 'sub@example.com' },
        billing_period: { ends_at: '2027-01-01T00:00:00Z' },
        items: [{ price: { id: env.PADDLE_PRICE_PRO_MONTHLY } }],
      },
    });
    await handleRequest(
      new Request('https://license.harnessrelay.app/webhooks/paddle', {
        method: 'POST',
        headers: { 'Paddle-Signature': paddleSig(subTx, env.PADDLE_WEBHOOK_SECRET, Math.floor(now / 1000)) },
        body: subTx,
      }),
      env,
      { now: () => now },
    );

    const claim = await handleRequest(
      new Request('https://license.harnessrelay.app/v1/checkout/claim', {
        method: 'POST',
        body: JSON.stringify({ transactionId: 'txn_sub_1', email: 'sub@example.com' }),
      }),
      env,
      { now: () => now },
    );
    const { licenseKey } = (await claim.json()) as { licenseKey: string };

    // Activate & verify 14-day lease.
    const act = await handleRequest(
      new Request('https://license.harnessrelay.app/v1/licenses/activate', {
        method: 'POST',
        body: JSON.stringify({ licenseKey, deviceId: 'dev-sub', deviceName: 'Mac', platform: 'darwin' }),
      }),
      env,
      { now: () => now },
    );
    expect(act.status).toBe(200);
    const actPayload = verifyLicenseToken(((await act.json()) as { token: string }).token, publicSpki).payload!;
    expect(actPayload.plan).toBe('pro_monthly');
    expect(actPayload.expiresAt).toBe(now + 14 * 24 * 60 * 60 * 1000);

    // Billing portal returns Paddle Customer Portal URL.
    const portal = await handleRequest(
      new Request('https://license.harnessrelay.app/v1/billing/portal', {
        method: 'POST',
        body: JSON.stringify({ licenseKey }),
      }),
      env,
      {
        now: () => now,
        fetcher: async () =>
          new Response(JSON.stringify({ data: { urls: { general: { overview: 'https://customer-portal.paddle.com/cpl_123' } } } }), {
            status: 200,
          }),
      },
    );
    expect(portal.status).toBe(200);
    expect(await portal.json()).toEqual({ url: 'https://customer-portal.paddle.com/cpl_123' });

    // Approved refund revokes license immediately.
    const refundBody = JSON.stringify({
      event_id: 'evt_refund_1',
      event_type: 'adjustment.updated',
      occurred_at: '2026-12-05T00:00:00Z',
      data: { action: 'refund', status: 'approved', transaction_id: 'txn_sub_1', subscription_id: 'sub_1' },
    });
    const refundTime = Date.UTC(2026, 11, 5);
    await handleRequest(
      new Request('https://license.harnessrelay.app/webhooks/paddle', {
        method: 'POST',
        headers: { 'Paddle-Signature': paddleSig(refundBody, env.PADDLE_WEBHOOK_SECRET, Math.floor(refundTime / 1000)) },
        body: refundBody,
      }),
      env,
      { now: () => refundTime },
    );

    const refAfterRefund = await handleRequest(
      new Request('https://license.harnessrelay.app/v1/licenses/refresh', {
        method: 'POST',
        body: JSON.stringify({ licenseKey, deviceId: 'dev-sub' }),
      }),
      env,
      { now: () => refundTime },
    );
    expect(refAfterRefund.status).toBe(403);
    expect(((await refAfterRefund.json()) as { code: string }).code).toBe('LICENSE_REVOKED');

    // A stale/retried monthly transaction.completed must NEVER reactivate a revoked license.
    const lateRenewal = JSON.stringify({
      event_id: 'evt_sub_late_tx',
      event_type: 'transaction.completed',
      occurred_at: '2026-12-06T00:00:00Z',
      data: {
        id: 'txn_sub_2',
        customer_id: 'ctm_sub',
        subscription_id: 'sub_1',
        billing_period: { ends_at: '2027-02-01T00:00:00Z' },
        items: [{ price: { id: env.PADDLE_PRICE_PRO_MONTHLY } }],
      },
    });
    const lateTime = Date.UTC(2026, 11, 6);
    await handleRequest(
      new Request('https://license.harnessrelay.app/webhooks/paddle', {
        method: 'POST',
        headers: { 'Paddle-Signature': paddleSig(lateRenewal, env.PADDLE_WEBHOOK_SECRET, Math.floor(lateTime / 1000)) },
        body: lateRenewal,
      }),
      env,
      { now: () => lateTime },
    );
    const stillRevoked = await handleRequest(
      new Request('https://license.harnessrelay.app/v1/licenses/refresh', {
        method: 'POST',
        body: JSON.stringify({ licenseKey, deviceId: 'dev-sub' }),
      }),
      env,
      { now: () => lateTime },
    );
    expect(stillRevoked.status).toBe(403);
    expect(((await stillRevoked.json()) as { code: string }).code).toBe('LICENSE_REVOKED');
  });

  it('covers subscription states, partial adjustments, claim expiry/purge, CORS origin rejection, email hook resilience, and expired-perpetual extension', async () => {
    const { env, publicSpki } = setupWorker();
    env.EMAIL_WEBHOOK_URL = 'https://mailer.example.com/send';
    env.EMAIL_WEBHOOK_SECRET = 'mail_secret';
    const emailCalls: string[] = [];
    const now = Date.UTC(2026, 0, 1, 0, 0, 0);

    // 1. Disallowed CORS origin does not receive Access-Control-Allow-Origin.
    const badOrigin = await handleRequest(
      new Request('https://license.harnessrelay.app/v1/checkout/claim', {
        method: 'POST',
        headers: { Origin: 'https://evil.example' },
        body: JSON.stringify({ transactionId: 'txn_missing', email: 'a@b.com' }),
      }),
      env,
      { now: () => now },
    );
    expect(badOrigin.status).toBe(202);
    expect(badOrigin.headers.get('Access-Control-Allow-Origin')).toBeNull();

    // 2. Provision Pro Monthly while EMAIL_WEBHOOK_URL fails — webhook must still succeed (200).
    const subTx = JSON.stringify({
      event_id: 'evt_m_life',
      event_type: 'transaction.completed',
      occurred_at: '2026-01-01T00:00:00Z',
      data: {
        id: 'txn_m_life',
        customer_id: 'ctm_life',
        subscription_id: 'sub_life',
        customer: { email: 'life@example.com' },
        billing_period: { ends_at: '2026-02-01T00:00:00Z' },
        items: [{ price: { id: env.PADDLE_PRICE_PRO_MONTHLY } }],
      },
    });
    const whOk = await handleRequest(
      new Request('https://license.harnessrelay.app/webhooks/paddle', {
        method: 'POST',
        headers: { 'Paddle-Signature': paddleSig(subTx, env.PADDLE_WEBHOOK_SECRET, Math.floor(now / 1000)) },
        body: subTx,
      }),
      env,
      {
        now: () => now,
        fetcher: async (u) => {
          emailCalls.push(String(u));
          throw new Error('SMTP down');
        },
      },
    );
    expect(whOk.status).toBe(200);
    expect(emailCalls).toEqual(['https://mailer.example.com/send']);

    // Claim key and verify partial refund does NOT revoke license.
    const claimed = (await (
      await handleRequest(
        new Request('https://license.harnessrelay.app/v1/checkout/claim', {
          method: 'POST',
          body: JSON.stringify({ transactionId: 'txn_m_life', email: 'life@example.com' }),
        }),
        env,
        { now: () => now },
      )
    ).json()) as { licenseKey: string };

    await handleRequest(
      new Request('https://license.harnessrelay.app/v1/licenses/activate', {
        method: 'POST',
        body: JSON.stringify({ licenseKey: claimed.licenseKey, deviceId: 'dev-life' }),
      }),
      env,
      { now: () => now },
    );

    const partialAdj = JSON.stringify({
      event_id: 'evt_partial_adj',
      event_type: 'adjustment.updated',
      occurred_at: '2026-01-02T00:00:00Z',
      data: { action: 'refund', type: 'partial', status: 'approved', transaction_id: 'txn_m_life', subscription_id: 'sub_life' },
    });
    const t2 = Date.UTC(2026, 0, 2);
    await handleRequest(
      new Request('https://license.harnessrelay.app/webhooks/paddle', {
        method: 'POST',
        headers: { 'Paddle-Signature': paddleSig(partialAdj, env.PADDLE_WEBHOOK_SECRET, Math.floor(t2 / 1000)) },
        body: partialAdj,
      }),
      env,
      { now: () => t2 },
    );
    expect(
      (
        await handleRequest(
          new Request('https://license.harnessrelay.app/v1/licenses/refresh', {
            method: 'POST',
            body: JSON.stringify({ licenseKey: claimed.licenseKey, deviceId: 'dev-life' }),
          }),
          env,
          { now: () => t2 },
        )
      ).status,
    ).toBe(200);

    // 3. subscription.updated with scheduled cancel keeps access through period_end_at, then expires after period_end_at.
    const cancelSched = JSON.stringify({
      event_id: 'evt_sub_sched_cancel',
      event_type: 'subscription.updated',
      occurred_at: '2026-01-10T00:00:00Z',
      data: {
        id: 'sub_life',
        status: 'active',
        scheduled_change: { action: 'cancel' },
        current_billing_period: { ends_at: '2026-02-01T00:00:00Z' },
      },
    });
    const t10 = Date.UTC(2026, 0, 10);
    await handleRequest(
      new Request('https://license.harnessrelay.app/webhooks/paddle', {
        method: 'POST',
        headers: { 'Paddle-Signature': paddleSig(cancelSched, env.PADDLE_WEBHOOK_SECRET, Math.floor(t10 / 1000)) },
        body: cancelSched,
      }),
      env,
      { now: () => t10 },
    );
    const refBeforeEnd = await handleRequest(
      new Request('https://license.harnessrelay.app/v1/licenses/refresh', {
        method: 'POST',
        body: JSON.stringify({ licenseKey: claimed.licenseKey, deviceId: 'dev-life' }),
      }),
      env,
      { now: () => t10 },
    );
    expect(refBeforeEnd.status).toBe(200);
    expect(verifyLicenseToken(((await refBeforeEnd.json()) as { token: string }).token, publicSpki).payload?.cancelAtPeriodEnd).toBe(true);

    // subscription.canceled + past period_end_at => LICENSE_EXPIRED (403).
    const canceled = JSON.stringify({
      event_id: 'evt_sub_canceled',
      event_type: 'subscription.canceled',
      occurred_at: '2026-02-02T00:00:00Z',
      data: { id: 'sub_life', status: 'canceled', current_billing_period: { ends_at: '2026-02-01T00:00:00Z' } },
    });
    const tAfter = Date.UTC(2026, 1, 2);
    await handleRequest(
      new Request('https://license.harnessrelay.app/webhooks/paddle', {
        method: 'POST',
        headers: { 'Paddle-Signature': paddleSig(canceled, env.PADDLE_WEBHOOK_SECRET, Math.floor(tAfter / 1000)) },
        body: canceled,
      }),
      env,
      { now: () => tAfter },
    );
    const refExpired = await handleRequest(
      new Request('https://license.harnessrelay.app/v1/licenses/refresh', {
        method: 'POST',
        body: JSON.stringify({ licenseKey: claimed.licenseKey, deviceId: 'dev-life' }),
      }),
      env,
      { now: () => tAfter },
    );
    expect(refExpired.status).toBe(403);
    expect(((await refExpired.json()) as { code: string }).code).toBe('LICENSE_EXPIRED');

    // 4. Unclaimed checkout_claims expires (410) and purges plaintext license_key from D1.
    const perpTx = JSON.stringify({
      event_id: 'evt_unclaimed',
      event_type: 'transaction.completed',
      occurred_at: '2026-01-01T00:00:00Z',
      data: {
        id: 'txn_unclaimed',
        customer_id: 'ctm_u',
        customer: { email: 'u@example.com' },
        items: [{ price: { id: env.PADDLE_PRICE_PRO_PERPETUAL } }],
      },
    });
    await handleRequest(
      new Request('https://license.harnessrelay.app/webhooks/paddle', {
        method: 'POST',
        headers: { 'Paddle-Signature': paddleSig(perpTx, env.PADDLE_WEBHOOK_SECRET, Math.floor(now / 1000)) },
        body: perpTx,
      }),
      env,
      { now: () => now },
    );
    const expiredAt = now + 31 * 60_000;
    const expiredClaim = await handleRequest(
      new Request('https://license.harnessrelay.app/v1/checkout/claim', {
        method: 'POST',
        body: JSON.stringify({ transactionId: 'txn_unclaimed', email: 'u@example.com' }),
      }),
      env,
      { now: () => expiredAt },
    );
    expect(expiredClaim.status).toBe(410);
    const purgedRow = await env.DB.prepare('SELECT license_key FROM checkout_claims WHERE transaction_id = ?')
      .bind('txn_unclaimed')
      .first<{ license_key: string | null }>();
    expect(purgedRow?.license_key).toBeNull();

    // 5. Extending an already-expired Pro Perpetual license via custom_data.license_key starts +1 year from occurred_at.
    const perpKeyRow = await env.DB.prepare('SELECT id, updates_until FROM licenses WHERE paddle_transaction_id = ?')
      .bind('txn_unclaimed')
      .first<{ id: string; updates_until: string }>();
    expect(perpKeyRow?.updates_until).toBe('2027-01-01');
    const lateExtTime = Date.UTC(2028, 5, 15);
    const lateExt = JSON.stringify({
      event_id: 'evt_late_ext',
      event_type: 'transaction.completed',
      occurred_at: '2028-06-15T00:00:00Z',
      data: {
        id: 'txn_late_ext',
        customer_id: 'ctm_u',
        items: [{ price: { id: env.PADDLE_PRICE_UPDATES_EXTEND } }],
      },
    });
    await handleRequest(
      new Request('https://license.harnessrelay.app/webhooks/paddle', {
        method: 'POST',
        headers: { 'Paddle-Signature': paddleSig(lateExt, env.PADDLE_WEBHOOK_SECRET, Math.floor(lateExtTime / 1000)) },
        body: lateExt,
      }),
      env,
      { now: () => lateExtTime },
    );
    const updatedPerp = await env.DB.prepare('SELECT updates_until FROM licenses WHERE id = ?')
      .bind(perpKeyRow!.id)
      .first<{ updates_until: string }>();
    expect(updatedPerp?.updates_until).toBe('2029-06-15');
  });

  it('falls back to Paddle Customers API when transaction.completed omits inline customer.email', async () => {
    const { env } = setupWorker();
    env.EMAIL_WEBHOOK_URL = 'https://mailer.example.com/send';
    const now = Date.UTC(2026, 11, 31, 12, 0, 0);
    const ts = Math.floor(now / 1000);
    const fetched: { url: string; method?: string; auth?: string | null; body?: string }[] = [];

    const txWithoutEmail = JSON.stringify({
      event_id: 'evt_no_inline_email',
      event_type: 'transaction.completed',
      occurred_at: '2026-12-31T12:00:00Z',
      data: {
        id: 'txn_no_inline_email',
        customer_id: 'ctm_lookup_1',
        items: [{ price: { id: env.PADDLE_PRICE_PRO_PERPETUAL } }],
      },
    });

    const whRes = await handleRequest(
      new Request('https://license.harnessrelay.app/webhooks/paddle', {
        method: 'POST',
        headers: { 'Paddle-Signature': paddleSig(txWithoutEmail, env.PADDLE_WEBHOOK_SECRET, ts) },
        body: txWithoutEmail,
      }),
      env,
      {
        now: () => now,
        fetcher: async (url, init) => {
          const headers = new Headers(init.headers);
          fetched.push({
            url,
            method: init.method,
            auth: headers.get('Authorization'),
            body: typeof init.body === 'string' ? init.body : undefined,
          });
          if (url === 'https://sandbox-api.paddle.com/customers/ctm_lookup_1') {
            return new Response(JSON.stringify({ data: { id: 'ctm_lookup_1', email: 'Alice@Example.COM' } }), { status: 200 });
          }
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
      },
    );
    expect(whRes.status).toBe(200);
    expect(fetched.map((f) => `${f.method} ${f.url}`)).toEqual([
      'GET https://sandbox-api.paddle.com/customers/ctm_lookup_1',
      'POST https://mailer.example.com/send',
    ]);
    expect(fetched[0]?.auth).toBe('Bearer pdl_sdbx_apikey_test');

    // Checkout claim succeeds with the resolved (lowercased) customer email.
    const claimRes = await handleRequest(
      new Request('https://license.harnessrelay.app/v1/checkout/claim', {
        method: 'POST',
        body: JSON.stringify({ transactionId: 'txn_no_inline_email', email: 'alice@example.com' }),
      }),
      env,
      { now: () => now },
    );
    expect(claimRes.status).toBe(200);
    const claimed = (await claimRes.json()) as { licenseKey: string; plan: string };
    expect(claimed.licenseKey).toMatch(/^HRPRO-/);
    expect(claimed.plan).toBe('pro_perpetual');
    expect(JSON.parse(fetched[1]!.body!)).toMatchObject({
      email: 'alice@example.com',
      licenseKey: claimed.licenseKey,
      plan: 'pro_perpetual',
    });

    // If Customers API fails, webhook still provisions the license gracefully without crashing.
    const txLookupFail = JSON.stringify({
      event_id: 'evt_lookup_fail',
      event_type: 'transaction.completed',
      occurred_at: '2026-12-31T12:01:00Z',
      data: {
        id: 'txn_lookup_fail',
        customer_id: 'ctm_lookup_fail',
        subscription_id: 'sub_lookup_fail',
        items: [{ price: { id: env.PADDLE_PRICE_PRO_MONTHLY } }],
      },
    });
    const failRes = await handleRequest(
      new Request('https://license.harnessrelay.app/webhooks/paddle', {
        method: 'POST',
        headers: { 'Paddle-Signature': paddleSig(txLookupFail, env.PADDLE_WEBHOOK_SECRET, ts) },
        body: txLookupFail,
      }),
      env,
      {
        now: () => now,
        fetcher: async () => new Response('upstream error', { status: 503 }),
      },
    );
    expect(failRes.status).toBe(200);
    const row = await env.DB.prepare('SELECT plan, email_hash FROM licenses WHERE paddle_transaction_id = ?')
      .bind('txn_lookup_fail')
      .first<{ plan: string; email_hash: string | null }>();
    expect(row).toEqual({ plan: 'pro_monthly', email_hash: null });
  });
});
