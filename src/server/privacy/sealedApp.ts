/*
 * Dedicated sealed listener HTTP app (SPLIT §5.4, §5.6, §8.3, §10 — Core PR C4/C6).
 *
 * Serves ONLY closed sealed-domain routes under `/api/sealed/*`:
 * - Attaches strict security headers (`SEALED_CSP`, `X-Content-Type-Options: nosniff`,
 *   `Referrer-Policy: no-referrer`, `Cache-Control: no-store`) to every response.
 * - Rejects any reverse-proxy or Tailscale forwarding headers with HTTP 403.
 * - Keeps read/status and minimal ledger listing available in every entitlement/runtime state.
 * - Fails closed on `/api/sealed/cloud-check` whenever `local-first.cloud-bridge` is not ready,
 *   running `checkBaseline()` and `CloudInputChecker.check()` through `evaluateCloudSend()`.
 * - Gates `/api/sealed/approvals` and `/api/sealed/approvals/verify` on both
 *   `local-first.sealed-runtime` and `local-first.export` via `sealedOperationAllowed()`.
 * - Unconditionally refuses every forbidden cross-domain operation with HTTP 409 `PrivacyRefusal`.
 *
 * INVARIANT (SPLIT §6.1): This module NEVER imports `../extensions/server`.
 */
import { timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { HttpError } from '../errors';
import { parseLicenseEnvelope, type CheckVerdict, type CloudInputChecker, type CommercialModuleRegistry } from '../extensions/contracts';
import { MAX_APPROVAL_TTL_MS, issueApproval, verifyApproval, type DigestApproval } from './approval';
import { checkBaseline, evaluateCloudSend } from './baseline';
import type { CapabilitiesService } from './capabilities';
import { PrivacyRefusal } from './channels';
import { MIN_READER_VERSION } from './domains';
import type { PrivacyLedger } from './ledger';
import { SEALED_CSP, SEALED_FORBIDDEN_OPERATIONS, hasForwardedHeaders, sealedOperationAllowed } from './sealedListener';

/** Maximum JSON request body size accepted on the sealed listener (256 KiB). */
export const SEALED_MAX_BODY_BYTES = 256 * 1024;
/** Maximum UTF-8 byte length accepted for cloud-check and M3 approval payloads (64 KiB). */
export const SEALED_CLOUD_CHECK_MAX_BYTES = 65_536;
/** Hard cap on simultaneously active in-memory single-use M3 approvals to bound memory use. */
export const SEALED_MAX_ACTIVE_APPROVALS = 1024;

export interface SealedAppDeps {
  readonly capabilities: CapabilitiesService;
  readonly ledger: PrivacyLedger;
  /** Optional frozen module registry used to resolve `providers().cloudInput` when `cloudInput` is omitted. */
  readonly registry?: CommercialModuleRegistry;
  /** Optional explicit `CloudInputChecker` override (takes precedence over `registry.providers().cloudInput`). */
  readonly cloudInput?: CloudInputChecker;
  /** Optional auth check executed on every request after host/origin/content-type/forwarded-header checks. */
  readonly authCheck?: (c: Context) => Response | undefined | Promise<Response | undefined>;
  /** Optional clock override (defaults to `Date.now`). */
  readonly now?: () => number;
  /** Optional handler invoked for `POST /api/sealed/chats` when `local-first.sealed-runtime` is ready. */
  readonly onCreateChat?: (body: Record<string, unknown>) => unknown | Promise<unknown>;
  /** Optional handler invoked for `POST /api/sealed/chats/:id/send` when `local-first.sealed-runtime` is ready. */
  readonly onSend?: (chatId: string, body: Record<string, unknown>) => unknown | Promise<unknown>;
  /** Optional auth routes (`GET /api/auth`, `POST /api/auth/login`) for browser sign-in on the dedicated sealed listener (`login` in `SEALED_READ_OPERATIONS`). */
  readonly authRoutes?: {
    readonly status: (c: Context) => Response | Promise<Response>;
    readonly login: (c: Context) => Response | Promise<Response>;
  };
  /** Optional read-only license metadata provider for `GET /api/sealed/license` (never exposes private keys). */
  readonly getLicenseInfo?: () =>
    | { readonly installationKeyHash: string | null; readonly status: string }
    | Promise<{ readonly installationKeyHash: string | null; readonly status: string }>;
  /** Optional offline license import handler for `POST /api/sealed/license` (validated as `RELAY-LICENSE-1` first). */
  readonly onImportLicense?: (envelope: string) => { readonly status: string } | Promise<{ readonly status: string }>;
  /** Optional loopback main-listener port (for UI navigation back to the main app; never a remote URL). */
  readonly mainPort?: () => number | null;
}

const SEALED_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': SEALED_CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

const LOOPBACK_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(?::(\d+))?$/i;

function isLoopbackHostHeader(host: string): boolean {
  const m = LOOPBACK_HOST_RE.exec(host);
  if (!m) return false;
  if (m[2] !== undefined) {
    const port = Number(m[2]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return true;
}

function equalConstantTime(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function applySealedHeaders(res: Response): Response {
  for (const [name, value] of Object.entries(SEALED_SECURITY_HEADERS)) {
    res.headers.set(name, value);
  }
  return res;
}

async function readJsonObject(c: Context, maxBytes: number = SEALED_MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const contentLength = c.req.header('content-length');
  if (contentLength !== undefined) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new HttpError(413, `Request body exceeds maximum size of ${maxBytes} bytes`);
    }
  }

  let rawText: string;
  try {
    const stream = c.req.raw.body;
    if (stream) {
      const reader = stream.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new HttpError(413, `Request body exceeds maximum size of ${maxBytes} bytes`);
          }
          chunks.push(value);
        }
      }
      rawText = Buffer.concat(chunks).toString('utf8');
    } else {
      rawText = await c.req.text();
      if (Buffer.byteLength(rawText, 'utf8') > maxBytes) {
        throw new HttpError(413, `Request body exceeds maximum size of ${maxBytes} bytes`);
      }
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'Request body must be valid JSON');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'Request body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function isDigestApprovalShape(value: unknown): value is DigestApproval {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.id === 'string' &&
    typeof r.digest === 'string' &&
    typeof r.destination === 'string' &&
    typeof r.mode === 'string' &&
    typeof r.issuedAt === 'number' &&
    Number.isFinite(r.issuedAt) &&
    typeof r.expiresAt === 'number' &&
    Number.isFinite(r.expiresAt)
  );
}

interface IssuedApprovalEntry {
  readonly record: DigestApproval;
  used: boolean;
}

/** Creates the dedicated sealed-domain Hono HTTP app (`app.request()`-testable). */
export function createSealedApp(deps: SealedAppDeps): Hono {
  const app = new Hono();
  const now = deps.now ?? Date.now;
  // Server-side registry of issued single-use M3 approvals (forged/unknown or replayed records are rejected).
  const issuedApprovals = new Map<string, IssuedApprovalEntry>();

  const pruneExpiredApprovals = (at: number) => {
    for (const [id, entry] of issuedApprovals) {
      if (entry.record.expiresAt <= at) {
        issuedApprovals.delete(id);
      }
    }
  };

  app.onError((err, c) => {
    const res =
      err instanceof HttpError
        ? c.json({ error: err.message, ...(err.code ? { code: err.code } : {}) }, err.status)
        : c.json({ error: err.message || 'Internal error' }, 500);
    return applySealedHeaders(res);
  });

  app.notFound((c) => applySealedHeaders(c.json({ error: 'Not found' }, 404)));

  // Security headers, loopback Host/Origin checks, JSON Content-Type gate, forwarded-header refusal, and optional auth check.
  app.use('*', async (c, next) => {
    for (const [name, value] of Object.entries(SEALED_SECURITY_HEADERS)) {
      c.header(name, value);
    }
    if (hasForwardedHeaders(c.req.raw.headers)) {
      return applySealedHeaders(c.json({ error: 'Forwarded or remote headers are not allowed on the sealed listener' }, 403));
    }

    const rawHostHeader = c.req.header('host');
    let effectiveHost = '';
    if (rawHostHeader !== undefined) {
      effectiveHost = rawHostHeader.trim();
    } else {
      try {
        effectiveHost = new URL(c.req.url).host;
      } catch {
        effectiveHost = '';
      }
    }
    if (!isLoopbackHostHeader(effectiveHost)) {
      return applySealedHeaders(c.json({ error: 'Forbidden host' }, 403));
    }

    const origin = c.req.header('origin');
    if (origin !== undefined) {
      let originOk = false;
      try {
        const parsedOrigin = new URL(origin);
        if ((parsedOrigin.protocol === 'http:' || parsedOrigin.protocol === 'https:') && isLoopbackHostHeader(parsedOrigin.host)) {
          const expectedHost = new URL(`${parsedOrigin.protocol}//${effectiveHost}`).host.toLowerCase();
          originOk = parsedOrigin.host.toLowerCase() === expectedHost;
        }
      } catch {
        originOk = false;
      }
      if (!originOk) {
        return applySealedHeaders(c.json({ error: 'Forbidden origin' }, 403));
      }
    }

    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      const mediaType = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
      if (mediaType !== 'application/json') {
        return applySealedHeaders(c.json({ error: 'Content-Type must be application/json' }, 415));
      }
    }

    if (deps.authCheck && (c.req.path === '/api/sealed' || c.req.path.startsWith('/api/sealed/'))) {
      const denied = await deps.authCheck(c);
      if (denied) return applySealedHeaders(denied);
    }
    await next();
    applySealedHeaders(c.res);
  });

  // Always-available sealed read operations (SPLIT §8.3).
  if (deps.authRoutes) {
    app.get('/api/auth', (c) => deps.authRoutes!.status(c));
    app.post('/api/auth/login', (c) => deps.authRoutes!.login(c));
  }

  app.get('/api/sealed/status', async (c) => {
    return c.json({
      domain: 'sealed',
      minReaderVersion: MIN_READER_VERSION,
      mainPort: deps.mainPort ? deps.mainPort() : null,
      capabilities: await deps.capabilities.all(),
    });
  });

  app.get('/api/sealed/license', async (c) => {
    const info = deps.getLicenseInfo ? await deps.getLicenseInfo() : { installationKeyHash: null, status: 'none' };
    return c.json({
      installationKeyHash: info.installationKeyHash,
      status: info.status,
      capabilities: await deps.capabilities.all(),
    });
  });

  app.post('/api/sealed/license', async (c) => {
    const body = await readJsonObject(c);
    if (typeof body.envelope !== 'string' || !body.envelope.trim()) {
      throw new HttpError(400, 'Field "envelope" must be a non-empty RELAY-LICENSE-1 string');
    }
    const trimmed = body.envelope.trim();
    const parsed = parseLicenseEnvelope(trimmed);
    if (!parsed) {
      deps.ledger.record({ channel: 'license-import', decision: 'deny', payload: trimmed, categories: ['invalid-envelope'], at: now() });
      throw new HttpError(400, 'Invalid RELAY-LICENSE-1 license envelope format');
    }
    if (!deps.onImportLicense) {
      return c.json({ error: 'Offline license import is not configured on this instance', code: 'license-import-unavailable' }, 501);
    }
    const result = await deps.onImportLicense(trimmed);
    const info = deps.getLicenseInfo ? await deps.getLicenseInfo() : { installationKeyHash: null, status: result.status };
    const active = result.status === 'active';
    deps.ledger.record({
      channel: 'license-import',
      decision: active ? 'allow' : 'deny',
      payload: trimmed,
      categories: active ? [] : [result.status],
      at: now(),
    });
    return c.json(
      {
        installationKeyHash: info.installationKeyHash,
        status: result.status,
        capabilities: await deps.capabilities.all(),
      },
      active ? 200 : 422,
    );
  });

  app.get('/api/sealed/ledger', async (c) => {
    const detailParam = c.req.query('detail');
    const wantsDetail = detailParam === '1' || detailParam === 'true';
    if (wantsDetail) {
      const detailReady = await deps.capabilities.isReady('local-first.ledger-view');
      if (!detailReady) {
        return c.json({ error: 'Detailed ledger view requires local-first.ledger-view capability', code: 'capability-not-ready' }, 403);
      }
      return c.json({ entries: deps.ledger.entries(), detail: true });
    }
    return c.json({ entries: deps.ledger.entries() });
  });

  // Cloud-bound input check (SPLIT §5.6): fail-closed when capability is unavailable or payload exceeds maxBytes.
  app.post('/api/sealed/cloud-check', async (c) => {
    const body = await readJsonObject(c);
    if (typeof body.text !== 'string') {
      throw new HttpError(400, 'Field "text" must be a string');
    }
    const text = body.text;
    const projectId = typeof body.projectId === 'string' ? body.projectId : '';

    if (Buffer.byteLength(text, 'utf8') > SEALED_CLOUD_CHECK_MAX_BYTES) {
      deps.ledger.record({
        channel: 'cloud-check',
        decision: 'deny',
        payload: text,
        categories: ['checker-error'],
        at: now(),
      });
      return c.json(
        {
          error: `Text exceeds maximum cloud-check size of ${SEALED_CLOUD_CHECK_MAX_BYTES} bytes`,
          verdict: 'deny' as const,
          categories: ['checker-error'] as const,
          reason: 'payload-too-large' as const,
        },
        413,
      );
    }

    const baseline = checkBaseline(text);
    const bridgeReady = await deps.capabilities.isReady('local-first.cloud-bridge');

    if (!bridgeReady) {
      deps.ledger.record({
        channel: 'cloud-check',
        decision: 'deny',
        payload: text,
        categories: ['checker-error'],
        at: now(),
      });
      return c.json({
        verdict: 'deny' as const,
        categories: ['checker-error'] as const,
        reason: 'capability-not-ready' as const,
      });
    }

    let checkerVerdict: CheckVerdict | 'error' | undefined;
    if (baseline.verdict === 'pass') {
      const checker = deps.cloudInput ?? deps.registry?.providers().cloudInput;
      if (!checker) {
        checkerVerdict = 'error';
      } else {
        try {
          checkerVerdict = await checker.check({ text, projectId, maxBytes: SEALED_CLOUD_CHECK_MAX_BYTES });
        } catch {
          checkerVerdict = 'error';
        }
      }
    }

    const decision = evaluateCloudSend({
      capabilityReady: bridgeReady,
      baseline,
      checkerVerdict,
    });

    deps.ledger.record({
      channel: 'cloud-check',
      decision: decision.allowed ? 'allow' : 'deny',
      payload: text,
      ...(decision.categories.length ? { categories: decision.categories } : {}),
      at: now(),
    });

    return c.json({
      verdict: decision.allowed ? ('pass' as const) : ('deny' as const),
      categories: decision.categories,
    });
  });

  // Sealed Entity Vault management (SPLIT §5.6, I5): gated behind `local-first.cloud-bridge`.
  // Never returns raw entity strings over HTTP — only masked display labels, IDs, categories, and counts.
  app.get('/api/sealed/vault/:projectId', async (c) => {
    const bridgeReady = await deps.capabilities.isReady('local-first.cloud-bridge');
    const vault = deps.registry?.providers().vault;
    if (!bridgeReady || !vault) {
      return c.json({ error: 'Entity vault requires local-first.cloud-bridge capability', code: 'capability-not-ready' }, 403);
    }
    const projectId = c.req.param('projectId').trim();
    if (!projectId) throw new HttpError(400, 'Project ID must be non-empty');
    return c.json({
      projectId,
      count: vault.count(projectId),
      entries: vault.listMasked(projectId),
    });
  });

  app.post('/api/sealed/vault/:projectId', async (c) => {
    const bridgeReady = await deps.capabilities.isReady('local-first.cloud-bridge');
    const vault = deps.registry?.providers().vault;
    if (!bridgeReady || !vault) {
      return c.json({ error: 'Entity vault requires local-first.cloud-bridge capability', code: 'capability-not-ready' }, 403);
    }
    const projectId = c.req.param('projectId').trim();
    if (!projectId) throw new HttpError(400, 'Project ID must be non-empty');
    const body = await readJsonObject(c);
    if (typeof body.term !== 'string' || !body.term.trim()) {
      throw new HttpError(400, 'Field "term" must be a non-empty string');
    }
    const category = body.category === 'other-l3' ? 'other-l3' : 'vault-entity';
    try {
      const entry = vault.add(projectId, body.term, category);
      deps.ledger.record({ channel: 'vault-add', decision: 'allow', payload: `${projectId}:${entry.id}`, at: now() });
      return c.json({ entry, count: vault.count(projectId) }, 201);
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : 'Invalid vault entity');
    }
  });

  app.delete('/api/sealed/vault/:projectId/:entityId', async (c) => {
    const bridgeReady = await deps.capabilities.isReady('local-first.cloud-bridge');
    const vault = deps.registry?.providers().vault;
    if (!bridgeReady || !vault) {
      return c.json({ error: 'Entity vault requires local-first.cloud-bridge capability', code: 'capability-not-ready' }, 403);
    }
    const projectId = c.req.param('projectId').trim();
    const entityId = c.req.param('entityId').trim();
    if (!projectId || !entityId) throw new HttpError(400, 'Project ID and entity ID must be non-empty');
    const removed = vault.remove(projectId, entityId);
    deps.ledger.record({
      channel: 'vault-remove',
      decision: removed ? 'allow' : 'deny',
      payload: `${projectId}:${entityId}`,
      at: now(),
    });
    return c.json({ removed, count: vault.count(projectId) });
  });

  // M3 controlled export proposal (HYB §2.4): runs native ExportProvider + unconditional L3 baseline check.
  app.post('/api/sealed/export/propose', async (c) => {
    const exportReady = await deps.capabilities.isReady('local-first.export');
    const exportProvider = deps.registry?.providers().exports;
    if (!exportReady || !exportProvider) {
      return c.json({ error: 'M3 export proposal requires local-first.export capability', code: 'capability-not-ready' }, 403);
    }
    const body = await readJsonObject(c);
    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
    const conversationId = typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
    const destination = typeof body.destination === 'string' ? body.destination.trim() : '';
    const mode = typeof body.mode === 'string' ? body.mode.trim() : '';
    if (!projectId || !conversationId || !destination || !mode) {
      throw new HttpError(400, 'Fields "projectId", "conversationId", "destination", and "mode" must be non-empty strings');
    }
    if (!body.fields || typeof body.fields !== 'object' || Array.isArray(body.fields)) {
      throw new HttpError(400, 'Field "fields" must be a JSON object of string values');
    }
    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries(body.fields as Record<string, unknown>)) {
      if (typeof v !== 'string') throw new HttpError(400, `Field "fields.${k}" must be a string`);
      fields[k] = v;
    }
    const rawSize = Buffer.byteLength(JSON.stringify(fields), 'utf8');
    const at = now();
    if (rawSize > SEALED_CLOUD_CHECK_MAX_BYTES) {
      deps.ledger.record({ channel: 'm3-propose', decision: 'deny', payload: JSON.stringify(fields), categories: ['checker-error'], at });
      return c.json(
        {
          error: `Export proposal exceeds maximum size of ${SEALED_CLOUD_CHECK_MAX_BYTES} bytes`,
          code: 'private',
          categories: ['checker-error'],
        },
        413,
      );
    }
    try {
      const proposal = await exportProvider.propose({ projectId, conversationId, destination, mode, fields });
      // Unconditional L3 baseline check on the canonicalized export payload.
      const base = checkBaseline(proposal.payload);
      if (base.verdict !== 'pass') {
        deps.ledger.record({ channel: 'm3-propose', decision: 'deny', payload: proposal.payload, categories: base.categories, at });
        return c.json({ error: 'Baseline privacy check denied export proposal', code: 'private', categories: base.categories }, 409);
      }
      deps.ledger.record({ channel: 'm3-propose', decision: 'allow', payload: proposal.payload, at });
      return c.json(proposal);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Export proposal denied';
      const isVaultDenial = /\b(vault|l3|protected)\b/i.test(msg);
      const category = isVaultDenial ? ('vault-entity' as const) : ('checker-error' as const);
      deps.ledger.record({ channel: 'm3-propose', decision: 'deny', payload: JSON.stringify(fields), categories: [category], at });
      return c.json({ error: msg, code: 'private', categories: [category] }, 409);
    }
  });

  // M3 digest-bound approval issuance & verification (SPLIT §8.3).
  app.post('/api/sealed/approvals', async (c) => {
    const [runtimeReady, exportReady] = await Promise.all([
      deps.capabilities.isReady('local-first.sealed-runtime'),
      deps.capabilities.isReady('local-first.export'),
    ]);
    if (!sealedOperationAllowed('m3-approve', { onSealedListener: true, runtimeReady, exportReady })) {
      throw new PrivacyRefusal(
        'sealed-listener',
        'M3 export approval requires both local-first.sealed-runtime and local-first.export capabilities to be ready',
      );
    }

    const body = await readJsonObject(c);
    if (typeof body.payload !== 'string') throw new HttpError(400, 'Field "payload" must be a string');
    if (typeof body.destination !== 'string' || !body.destination.trim()) {
      throw new HttpError(400, 'Field "destination" must be a non-empty string');
    }
    if (typeof body.mode !== 'string' || !body.mode.trim()) {
      throw new HttpError(400, 'Field "mode" must be a non-empty string');
    }
    if (
      body.ttlMs !== undefined &&
      (typeof body.ttlMs !== 'number' || !Number.isFinite(body.ttlMs) || body.ttlMs <= 0 || body.ttlMs > MAX_APPROVAL_TTL_MS)
    ) {
      throw new HttpError(400, `Field "ttlMs" must be a positive finite number at most ${MAX_APPROVAL_TTL_MS}`);
    }

    const at = now();
    if (Buffer.byteLength(body.payload, 'utf8') > SEALED_CLOUD_CHECK_MAX_BYTES) {
      deps.ledger.record({
        channel: 'm3-approve',
        decision: 'deny',
        payload: body.payload,
        categories: ['checker-error'],
        at,
      });
      return c.json(
        {
          error: `Approval payload exceeds maximum size of ${SEALED_CLOUD_CHECK_MAX_BYTES} bytes`,
          code: 'private',
          categories: ['checker-error'] as const,
        },
        413,
      );
    }

    // Unconditional L3 baseline check — callers can never opt out of baseline privacy enforcement.
    const base = checkBaseline(body.payload);
    if (base.verdict !== 'pass') {
      deps.ledger.record({
        channel: 'm3-approve',
        decision: 'deny',
        payload: body.payload,
        categories: base.categories,
        at,
      });
      return c.json({ error: 'Baseline privacy check denied approval payload', code: 'private', categories: base.categories }, 409);
    }

    // When a CloudInputChecker is registered, run it too and fail closed on deny/error.
    const checker = deps.cloudInput ?? deps.registry?.providers().cloudInput;
    if (checker) {
      const projectId = typeof body.projectId === 'string' ? body.projectId : '';
      let checkerVerdict: CheckVerdict | 'error';
      try {
        checkerVerdict = await checker.check({ text: body.payload, projectId, maxBytes: SEALED_CLOUD_CHECK_MAX_BYTES });
      } catch {
        checkerVerdict = 'error';
      }
      const decision = evaluateCloudSend({ capabilityReady: true, baseline: base, checkerVerdict });
      if (!decision.allowed) {
        deps.ledger.record({
          channel: 'm3-approve',
          decision: 'deny',
          payload: body.payload,
          categories: decision.categories,
          at,
        });
        return c.json({ error: 'Privacy checker denied approval payload', code: 'private', categories: decision.categories }, 409);
      }
    }

    pruneExpiredApprovals(at);
    if (issuedApprovals.size >= SEALED_MAX_ACTIVE_APPROVALS) {
      return c.json({ error: 'Too many pending M3 approvals; retry once existing approvals are used or expire' }, 429);
    }
    const record = issueApproval(
      { payload: body.payload, destination: body.destination, mode: body.mode },
      { ...(body.ttlMs !== undefined ? { ttlMs: body.ttlMs } : {}), now: at },
    );
    issuedApprovals.set(record.id, { record, used: false });
    deps.ledger.record({
      channel: 'm3-approve',
      decision: 'allow',
      payload: body.payload,
      at,
    });
    return c.json(record);
  });

  app.post('/api/sealed/approvals/verify', async (c) => {
    const [runtimeReady, exportReady] = await Promise.all([
      deps.capabilities.isReady('local-first.sealed-runtime'),
      deps.capabilities.isReady('local-first.export'),
    ]);
    if (!sealedOperationAllowed('m3-approve', { onSealedListener: true, runtimeReady, exportReady })) {
      throw new PrivacyRefusal(
        'sealed-listener',
        'M3 export approval verification requires both local-first.sealed-runtime and local-first.export capabilities to be ready',
      );
    }

    const body = await readJsonObject(c);
    if (!isDigestApprovalShape(body.record)) throw new HttpError(400, 'Field "record" must be a valid approval record');
    if (typeof body.payload !== 'string') throw new HttpError(400, 'Field "payload" must be a string');
    if (typeof body.destination !== 'string') throw new HttpError(400, 'Field "destination" must be a string');
    if (typeof body.mode !== 'string') throw new HttpError(400, 'Field "mode" must be a string');

    const at = now();
    const entry = issuedApprovals.get(body.record.id);
    let result: { readonly ok: true } | { readonly ok: false; readonly reason: string };
    if (!entry) {
      result = { ok: false, reason: 'unknown-approval' };
    } else if (entry.used) {
      result = { ok: false, reason: 'already-used' };
    } else {
      const serverCheck = verifyApproval(entry.record, { payload: body.payload, destination: body.destination, mode: body.mode }, at);
      if (!serverCheck.ok) {
        if (serverCheck.reason === 'expired') issuedApprovals.delete(body.record.id);
        result = serverCheck;
      } else if (
        body.record.destination !== entry.record.destination ||
        body.record.mode !== entry.record.mode ||
        body.record.issuedAt !== entry.record.issuedAt ||
        body.record.expiresAt !== entry.record.expiresAt ||
        !equalConstantTime(body.record.digest, entry.record.digest)
      ) {
        result = { ok: false, reason: 'digest-mismatch' };
      } else {
        entry.used = true;
        result = { ok: true };
      }
    }

    deps.ledger.record({
      channel: 'm3-approve-verify',
      decision: result.ok ? 'allow' : 'deny',
      payload: body.payload,
      ...(!result.ok ? { categories: [result.reason] } : {}),
      at,
    });
    return c.json(result);
  });

  // Runtime-gated private workspace mutations (SPLIT §8.3).
  app.post('/api/sealed/chats', async (c) => {
    const [runtimeReady, exportReady] = await Promise.all([
      deps.capabilities.isReady('local-first.sealed-runtime'),
      deps.capabilities.isReady('local-first.export'),
    ]);
    if (!sealedOperationAllowed('create-private-chat', { onSealedListener: true, runtimeReady, exportReady })) {
      throw new PrivacyRefusal('sealed-runtime', 'Creating a sealed chat requires local-first.sealed-runtime to be ready');
    }
    const body = await readJsonObject(c);
    const result = deps.onCreateChat ? await deps.onCreateChat(body) : { ok: true };
    return c.json(result);
  });

  app.post('/api/sealed/chats/:id/send', async (c) => {
    const [runtimeReady, exportReady] = await Promise.all([
      deps.capabilities.isReady('local-first.sealed-runtime'),
      deps.capabilities.isReady('local-first.export'),
    ]);
    if (!sealedOperationAllowed('send', { onSealedListener: true, runtimeReady, exportReady })) {
      throw new PrivacyRefusal('sealed-runtime', 'Sending to a sealed chat requires local-first.sealed-runtime to be ready');
    }
    const body = await readJsonObject(c);
    const id = c.req.param('id');
    const result = deps.onSend ? await deps.onSend(id, body) : { id, ok: true };
    return c.json(result);
  });

  // Unconditionally forbidden cross-domain operations (SPLIT §8.3): ALWAYS 409 PrivacyRefusal.
  for (const forbiddenOp of SEALED_FORBIDDEN_OPERATIONS) {
    const refuseForbidden = () => {
      throw new PrivacyRefusal('sealed-listener', `Operation "${forbiddenOp}" is unconditionally forbidden in the sealed domain`);
    };
    app.all(`/api/sealed/${forbiddenOp}`, refuseForbidden);
    app.all(`/api/sealed/${forbiddenOp}/*`, refuseForbidden);
  }

  // Closed route table: unknown /api/sealed/* and all non-sealed /api/* paths always answer JSON 404
  // (prevents static SPA fallback from ever returning index.html for API routes).
  app.all('/api/sealed/*', (c) => c.json({ error: 'Not found' }, 404));
  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

  return app;
}
