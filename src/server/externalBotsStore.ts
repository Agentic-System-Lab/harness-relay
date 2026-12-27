import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  EXTERNAL_BOT_LIMITS,
  externalBotOAuthExchangeAllowed,
  externalBotRequestAllowed,
  inferExternalBotPreset,
  normalizeExternalBotWebhookUrl,
  validExternalBotRedirectUri,
} from '../shared/externalBots';
import {
  EXTERNAL_BOT_PRESETS,
  type ExternalBotClientView,
  type ExternalBotConsentView,
  type ExternalBotCreatedToken,
  type ExternalBotMaxPermission,
  type ExternalBotPreset,
  type ExternalBotScope,
} from '../shared/types';
import { nul, prepareCached, transaction, type Database } from './db';
import type { SecretStore } from './secrets';

/*
 * External bots storage (`external_bot_clients`, `external_bot_tokens`, `external_bot_oauth_codes`,
 * `external_bot_oauth_pending`, schema 104).
 *
 * Security invariants:
 * - Bearer tokens and OAuth authorization codes are stored ONLY as SHA-256 hex digests; raw values
 *   are returned once at creation/mint time and never retrievable afterwards.
 * - Outbound webhook HMAC signing secrets live in `SecretStore` (OS keyring or encrypted SQLite),
 *   never as plaintext in `external_bot_clients`.
 * - OAuth authorization codes are single-use (atomically marked used inside a transaction) and require
 *   exact PKCE S256 verification and exact `redirect_uri` match.
 */

interface ClientRow {
  id: string;
  name: string;
  preset: string;
  redirect_uris_json: string;
  scope: string;
  webhook_url: string | null;
  webhook_secret_key: string | null;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

interface TokenRow {
  id: string;
  client_id: string;
  token_hash: string;
  scope: string;
  created_at: number;
  expires_at: number | null;
  last_used_at: number | null;
  revoked_at: number | null;
  client_name: string;
  client_preset: string;
  client_revoked_at: number | null;
}

interface OAuthCodeRow {
  code_hash: string;
  client_id: string;
  redirect_uri: string;
  scope: string;
  code_challenge: string;
  created_at: number;
  expires_at: number;
  used_at: number | null;
}

interface PendingConsentRow {
  request_id: string;
  client_id: string;
  redirect_uri: string;
  scope: string;
  state: string | null;
  code_challenge: string;
  created_at: number;
  expires_at: number;
}

export interface VerifiedBotToken {
  tokenId: string;
  clientId: string;
  clientName: string;
  preset: ExternalBotPreset;
  scope: ExternalBotScope;
}

/** SHA-256 digest for 256-bit random Bearer tokens and authorization codes (not user passwords). */
const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');

/** RFC 7636 §4.2 PKCE S256 challenge derivation: `BASE64URL(SHA256(code_verifier))`. */
const pkceS256 = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function parsePreset(raw: string | null | undefined): ExternalBotPreset {
  return raw && (EXTERNAL_BOT_PRESETS as readonly string[]).includes(raw) ? (raw as ExternalBotPreset) : 'custom';
}

function parseScope(raw: string | null | undefined): ExternalBotScope {
  return raw === 'write' ? 'write' : 'read';
}

function parseRedirectUris(json: string): string[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((u): u is string => typeof u === 'string') : [];
  } catch {
    return [];
  }
}

const TOUCH_INTERVAL_MS = 60_000;
const PKCE_S256_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

export class ExternalBotsStore {
  private readonly dcrTimestamps: number[] = [];
  private readonly authTimestamps: number[] = [];

  constructor(
    private readonly db: Database,
    private readonly secrets?: SecretStore,
    private readonly now: () => number = Date.now,
  ) {}

  private checkRateWindow(bucket: number[], limit: number, windowMs: number): boolean {
    const cutoff = this.now() - windowMs;
    while (bucket.length > 0 && bucket[0]! <= cutoff) bucket.shift();
    if (bucket.length >= limit) return false;
    bucket.push(this.now());
    return true;
  }

  private webhookSecretSlot(clientId: string): string {
    return `external-bot-webhook-${clientId}`;
  }

  private tokenCountFor(clientId: string): number {
    const row = prepareCached(
      this.db,
      'SELECT COUNT(*) AS n FROM external_bot_tokens WHERE client_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)',
    ).get(clientId, this.now()) as { n: number } | undefined;
    return row?.n ?? 0;
  }

  private toView(r: ClientRow): ExternalBotClientView {
    return {
      id: r.id,
      name: r.name,
      preset: parsePreset(r.preset),
      scope: parseScope(r.scope),
      redirectUris: parseRedirectUris(r.redirect_uris_json),
      ...(r.webhook_url ? { webhookUrl: r.webhook_url } : {}),
      hasWebhookSecret: Boolean(r.webhook_secret_key && this.getWebhookSecret(r.id)),
      tokenCount: this.tokenCountFor(r.id),
      createdAt: r.created_at,
      ...(r.last_used_at !== null ? { lastUsedAt: r.last_used_at } : {}),
      ...(r.revoked_at !== null ? { revokedAt: r.revoked_at } : {}),
    };
  }

  /** Lists active (non-revoked) approved bot clients (personal tokens + OAuth clients that completed sign-in). */
  listClients(): ExternalBotClientView[] {
    this.pruneExpiredOAuth();
    const rows = this.db
      .prepare(
        `SELECT c.* FROM external_bot_clients c
         WHERE c.revoked_at IS NULL
           AND (c.id NOT LIKE 'oauth_%' OR EXISTS (SELECT 1 FROM external_bot_tokens t WHERE t.client_id = c.id))
         ORDER BY COALESCE(c.last_used_at, c.created_at) DESC, c.created_at DESC`,
      )
      .all() as unknown as ClientRow[];
    return rows.map((r) => this.toView(r));
  }

  getClient(id: string): ExternalBotClientView | undefined {
    const row = prepareCached(this.db, 'SELECT * FROM external_bot_clients WHERE id = ? AND revoked_at IS NULL').get(id) as
      ClientRow | undefined;
    return row ? this.toView(row) : undefined;
  }

  /** Counts approved clients (personal tokens + OAuth clients with issued tokens); unapproved DCR cannot exhaust this quota. */
  activeClientCount(): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM external_bot_clients c
         WHERE c.revoked_at IS NULL
           AND (c.id NOT LIKE 'oauth_%' OR EXISTS (SELECT 1 FROM external_bot_tokens t WHERE t.client_id = c.id))`,
      )
      .get() as { n: number };
    return row.n;
  }

  private unapprovedDcrCount(): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM external_bot_clients c
         WHERE c.revoked_at IS NULL
           AND c.id LIKE 'oauth_%'
           AND NOT EXISTS (SELECT 1 FROM external_bot_tokens t WHERE t.client_id = c.id)`,
      )
      .get() as { n: number };
    return row.n;
  }

  /** Reads the webhook HMAC signing secret from `SecretStore` (never from SQLite plaintext). */
  getWebhookSecret(clientId: string): string | undefined {
    const row = prepareCached(this.db, 'SELECT webhook_secret_key FROM external_bot_clients WHERE id = ? AND revoked_at IS NULL').get(
      clientId,
    ) as { webhook_secret_key: string | null } | undefined;
    if (!row?.webhook_secret_key || !this.secrets) return undefined;
    try {
      return this.secrets.get(row.webhook_secret_key) || undefined;
    } catch {
      return undefined;
    }
  }

  /** Creates a named external bot client with a one-time personal Bearer token (and optional HTTPS webhook). */
  createClientWithToken(input: {
    name: string;
    preset?: ExternalBotPreset;
    scope: ExternalBotScope;
    webhookUrl?: string;
  }): ExternalBotCreatedToken {
    this.pruneExpiredOAuth();
    const cleanName = input.name.trim().slice(0, EXTERNAL_BOT_LIMITS.maxClientName);
    if (!cleanName) throw new Error('Bot name is required');
    if (this.activeClientCount() >= EXTERNAL_BOT_LIMITS.maxClients) {
      throw new Error(`Maximum of ${EXTERNAL_BOT_LIMITS.maxClients} connected external bots reached`);
    }
    const webhookCheck = normalizeExternalBotWebhookUrl(input.webhookUrl);
    if (webhookCheck.error) throw new Error(`Invalid webhook URL (${webhookCheck.error})`);

    const now = this.now();
    const clientId = `bot_${randomBytes(10).toString('base64url')}`;
    const preset: ExternalBotPreset = input.preset ?? inferExternalBotPreset(cleanName);
    const scope: ExternalBotScope = input.scope === 'write' ? 'write' : 'read';
    const rawToken = `hrb_${randomBytes(32).toString('base64url')}`;
    const tokenId = randomBytes(12).toString('base64url');

    let webhookSecret: string | undefined;
    let webhookSecretKey: string | null = null;
    if (webhookCheck.value) {
      webhookSecret = `whsec_${randomBytes(24).toString('base64url')}`;
      if (this.secrets) {
        webhookSecretKey = this.webhookSecretSlot(clientId);
        this.secrets.set(webhookSecretKey, webhookSecret);
      }
    }

    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO external_bot_clients (id, name, preset, redirect_uris_json, scope, webhook_url, webhook_secret_key, created_at)
           VALUES (?, ?, ?, '[]', ?, ?, ?, ?)`,
        )
        .run(clientId, cleanName, preset, scope, nul(webhookCheck.value), webhookSecretKey, now);
      this.db
        .prepare(
          `INSERT INTO external_bot_tokens (id, client_id, token_hash, scope, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, NULL)`,
        )
        .run(tokenId, clientId, sha256Hex(rawToken), scope, now);
    });

    return {
      client: this.getClient(clientId)!,
      token: rawToken,
      ...(webhookSecret && webhookSecretKey ? { webhookSecret } : {}),
    };
  }

  /** OAuth 2.1 Dynamic Client Registration (RFC 7591). Rate-limited and isolated from the approved client quota. */
  registerOAuthClient(input: { clientName: string; redirectUris: string[]; scope?: ExternalBotScope }): { client: ExternalBotClientView } {
    this.pruneExpiredOAuth();
    if (!this.checkRateWindow(this.dcrTimestamps, EXTERNAL_BOT_LIMITS.maxDcrPerWindow, EXTERNAL_BOT_LIMITS.dcrWindowMs)) {
      throw new Error('rate_limit_exceeded');
    }
    const cleanName = input.clientName.trim().slice(0, EXTERNAL_BOT_LIMITS.maxClientName);
    if (!cleanName) throw new Error('client_name is required');
    const uniqueUris = [...new Set(input.redirectUris.map((u) => u.trim()).filter(Boolean))];
    if (!uniqueUris.length || uniqueUris.length > EXTERNAL_BOT_LIMITS.maxRedirectUris) {
      throw new Error('At least one valid redirect_uri is required');
    }
    for (const uri of uniqueUris) {
      if (!validExternalBotRedirectUri(uri)) throw new Error(`Invalid redirect_uri: ${uri}`);
    }
    if (this.activeClientCount() >= EXTERNAL_BOT_LIMITS.maxClients) {
      throw new Error(`Maximum of ${EXTERNAL_BOT_LIMITS.maxClients} connected external bots reached`);
    }
    if (this.unapprovedDcrCount() >= EXTERNAL_BOT_LIMITS.maxUnapprovedDcrClients) {
      throw new Error('rate_limit_exceeded');
    }
    const now = this.now();
    const clientId = `oauth_${randomBytes(12).toString('base64url')}`;
    const preset = inferExternalBotPreset(cleanName, uniqueUris, { fromDcr: true });
    const scope: ExternalBotScope = input.scope === 'write' ? 'write' : 'read';
    this.db
      .prepare(
        `INSERT INTO external_bot_clients (id, name, preset, redirect_uris_json, scope, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(clientId, cleanName, preset, JSON.stringify(uniqueUris), scope, now);
    return { client: this.getClient(clientId)! };
  }

  /** Updates a client's name, scope, or outbound webhook URL. Returns a newly minted webhook secret if rotated/created. */
  updateClient(
    clientId: string,
    patch: { name?: string; scope?: ExternalBotScope; webhookUrl?: string | null; rotateWebhookSecret?: boolean },
  ): { client: ExternalBotClientView; webhookSecret?: string } | undefined {
    const row = prepareCached(this.db, 'SELECT * FROM external_bot_clients WHERE id = ? AND revoked_at IS NULL').get(clientId) as
      ClientRow | undefined;
    if (!row) return undefined;

    const name = patch.name !== undefined ? patch.name.trim().slice(0, EXTERNAL_BOT_LIMITS.maxClientName) : row.name;
    if (!name) throw new Error('Bot name is required');
    const scope: ExternalBotScope = patch.scope !== undefined ? (patch.scope === 'write' ? 'write' : 'read') : parseScope(row.scope);

    let webhookUrl = row.webhook_url;
    let webhookSecretKey = row.webhook_secret_key;
    let newWebhookSecret: string | undefined;

    if (patch.webhookUrl !== undefined) {
      if (!patch.webhookUrl) {
        webhookUrl = null;
        if (webhookSecretKey && this.secrets) {
          try {
            this.secrets.delete(webhookSecretKey);
          } catch {
            /* best effort */
          }
        }
        webhookSecretKey = null;
      } else {
        const checked = normalizeExternalBotWebhookUrl(patch.webhookUrl);
        if (checked.error || !checked.value) throw new Error(`Invalid webhook URL (${checked.error ?? 'invalid'})`);
        webhookUrl = checked.value;
        if (!webhookSecretKey && this.secrets) {
          newWebhookSecret = `whsec_${randomBytes(24).toString('base64url')}`;
          webhookSecretKey = this.webhookSecretSlot(clientId);
          this.secrets.set(webhookSecretKey, newWebhookSecret);
        }
      }
    }

    if (patch.rotateWebhookSecret && webhookUrl && this.secrets) {
      newWebhookSecret = `whsec_${randomBytes(24).toString('base64url')}`;
      webhookSecretKey = this.webhookSecretSlot(clientId);
      this.secrets.set(webhookSecretKey, newWebhookSecret);
    }

    transaction(this.db, () => {
      this.db
        .prepare('UPDATE external_bot_clients SET name = ?, scope = ?, webhook_url = ?, webhook_secret_key = ? WHERE id = ?')
        .run(name, scope, webhookUrl, webhookSecretKey, clientId);
      if (patch.scope !== undefined) {
        // Keep active tokens aligned with the client's updated scope.
        this.db.prepare('UPDATE external_bot_tokens SET scope = ? WHERE client_id = ? AND revoked_at IS NULL').run(scope, clientId);
        // Narrowing to read-only also narrows unredeemed OAuth codes and pending consent requests.
        if (scope === 'read') {
          this.db.prepare("UPDATE external_bot_oauth_codes SET scope = 'read' WHERE client_id = ? AND used_at IS NULL").run(clientId);
          this.db.prepare("UPDATE external_bot_oauth_pending SET scope = 'read' WHERE client_id = ?").run(clientId);
        }
      }
    });

    return {
      client: this.getClient(clientId)!,
      ...(newWebhookSecret ? { webhookSecret: newWebhookSecret } : {}),
    };
  }

  /** Immediately revokes a bot client, all its tokens, pending consent requests, and webhook secret. */
  revokeClient(clientId: string): boolean {
    const row = prepareCached(this.db, 'SELECT webhook_secret_key FROM external_bot_clients WHERE id = ? AND revoked_at IS NULL').get(
      clientId,
    ) as { webhook_secret_key: string | null } | undefined;
    if (!row) return false;
    const now = this.now();
    transaction(this.db, () => {
      this.db
        .prepare('UPDATE external_bot_clients SET revoked_at = ?, webhook_url = NULL, webhook_secret_key = NULL WHERE id = ?')
        .run(now, clientId);
      this.db.prepare('UPDATE external_bot_tokens SET revoked_at = ? WHERE client_id = ? AND revoked_at IS NULL').run(now, clientId);
      this.db.prepare('DELETE FROM external_bot_oauth_pending WHERE client_id = ?').run(clientId);
      this.db.prepare('UPDATE external_bot_oauth_codes SET used_at = ? WHERE client_id = ? AND used_at IS NULL').run(now, clientId);
    });
    if (row.webhook_secret_key && this.secrets) {
      try {
        this.secrets.delete(row.webhook_secret_key);
      } catch {
        /* best effort */
      }
    }
    return true;
  }

  /** Verifies a raw Bearer token in constant time through `externalBotRequestAllowed`. */
  verifyBearerToken(
    rawToken: string | undefined,
    enabled: boolean,
    requiredScope: ExternalBotScope = 'read',
  ): VerifiedBotToken | undefined {
    if (!rawToken || !rawToken.trim()) return undefined;
    const givenHash = sha256Hex(rawToken.trim());
    const row = prepareCached(
      this.db,
      `SELECT t.*, c.name AS client_name, c.preset AS client_preset, c.revoked_at AS client_revoked_at
       FROM external_bot_tokens t
       JOIN external_bot_clients c ON c.id = t.client_id
       WHERE t.token_hash = ?`,
    ).get(givenHash) as TokenRow | undefined;

    const now = this.now();
    const tokenValid = Boolean(row && safeEqual(givenHash, row.token_hash));
    const tokenRevoked = Boolean(row && (row.revoked_at !== null || row.client_revoked_at !== null));
    const tokenExpired = Boolean(row && row.expires_at !== null && now >= row.expires_at);
    const tokenScope = parseScope(row?.scope);
    const scopeOk = requiredScope === 'read' || tokenScope === 'write';

    if (
      !externalBotRequestAllowed({
        enabled,
        tokenValid,
        tokenRevoked,
        tokenExpired,
        scopeOk,
      }) ||
      !row
    ) {
      return undefined;
    }

    if (row.last_used_at === null || now - row.last_used_at > TOUCH_INTERVAL_MS) {
      prepareCached(this.db, 'UPDATE external_bot_tokens SET last_used_at = ? WHERE id = ?').run(now, row.id);
      prepareCached(this.db, 'UPDATE external_bot_clients SET last_used_at = ? WHERE id = ?').run(now, row.client_id);
    }

    return {
      tokenId: row.id,
      clientId: row.client_id,
      clientName: row.client_name,
      preset: parsePreset(row.client_preset),
      scope: tokenScope,
    };
  }

  /** Creates a short-lived pending OAuth 2.1 consent request after validating client, redirect_uri, and PKCE S256 format. */
  createPendingConsent(input: {
    clientId: string;
    redirectUri: string;
    scope: ExternalBotScope;
    state?: string;
    codeChallenge: string;
  }): { requestId: string; expiresAt: number } | undefined {
    this.pruneExpiredOAuth();
    if (!this.checkRateWindow(this.authTimestamps, EXTERNAL_BOT_LIMITS.maxAuthorizePerWindow, EXTERNAL_BOT_LIMITS.dcrWindowMs)) {
      throw new Error('rate_limit_exceeded');
    }
    const pendingCount = (this.db.prepare('SELECT COUNT(*) AS n FROM external_bot_oauth_pending').get() as { n: number }).n;
    if (pendingCount >= EXTERNAL_BOT_LIMITS.maxPendingOAuth) {
      throw new Error('rate_limit_exceeded');
    }
    const client = this.getClient(input.clientId);
    if (!client) return undefined;
    if (!client.redirectUris.includes(input.redirectUri) || !validExternalBotRedirectUri(input.redirectUri)) return undefined;
    if (!input.codeChallenge || !PKCE_S256_CHALLENGE_RE.test(input.codeChallenge)) return undefined;

    const now = this.now();
    const requestId = randomBytes(18).toString('base64url');
    const expiresAt = now + EXTERNAL_BOT_LIMITS.consentTtlMs;
    this.db
      .prepare(
        `INSERT INTO external_bot_oauth_pending (request_id, client_id, redirect_uri, scope, state, code_challenge, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(requestId, client.id, input.redirectUri, input.scope, nul(input.state), input.codeChallenge, now, expiresAt);
    return { requestId, expiresAt };
  }

  /** Loads an unexpired pending OAuth 2.1 consent view for the signed-in browser UI. */
  getPendingConsent(requestId: string, maxPermission: ExternalBotMaxPermission): ExternalBotConsentView | undefined {
    this.pruneExpiredOAuth();
    const row = prepareCached(this.db, 'SELECT * FROM external_bot_oauth_pending WHERE request_id = ?').get(requestId) as
      PendingConsentRow | undefined;
    if (!row || this.now() >= row.expires_at) return undefined;
    const client = this.getClient(row.client_id);
    if (!client) return undefined;
    let redirectOrigin = row.redirect_uri;
    try {
      redirectOrigin = new URL(row.redirect_uri).origin;
    } catch {
      /* keep raw */
    }
    return {
      requestId: row.request_id,
      clientId: client.id,
      clientName: client.name,
      preset: client.preset,
      scope: parseScope(row.scope),
      redirectOrigin,
      maxPermission,
      expiresAt: row.expires_at,
    };
  }

  /**
   * Consumes a pending OAuth 2.1 consent request after the signed-in user clicks Allow or Deny.
   * On Allow, mints a single-use authorization code and returns the redirect URL back to the bot.
   */
  decidePendingConsent(
    requestId: string,
    decision: { approve: boolean; grantedScope?: ExternalBotScope },
  ): { redirectUrl: string } | undefined {
    const now = this.now();
    return transaction(this.db, () => {
      const row = this.db.prepare('SELECT * FROM external_bot_oauth_pending WHERE request_id = ?').get(requestId) as
        PendingConsentRow | undefined;
      if (!row || now >= row.expires_at) return undefined;
      const deleted = this.db.prepare('DELETE FROM external_bot_oauth_pending WHERE request_id = ?').run(requestId).changes;
      if (!deleted) return undefined;
      const client = this.getClient(row.client_id);
      if (!client) return undefined;

      const target = new URL(row.redirect_uri);
      if (!decision.approve) {
        target.searchParams.set('error', 'access_denied');
        if (row.state) target.searchParams.set('state', row.state);
        return { redirectUrl: target.toString() };
      }

      const scope: ExternalBotScope = decision.grantedScope === 'write' ? 'write' : 'read';
      const rawCode = `hrc_${randomBytes(32).toString('base64url')}`;
      this.db
        .prepare(
          `INSERT INTO external_bot_oauth_codes (code_hash, client_id, redirect_uri, scope, code_challenge, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(sha256Hex(rawCode), row.client_id, row.redirect_uri, scope, row.code_challenge, now, now + EXTERNAL_BOT_LIMITS.authCodeTtlMs);
      // Persist the granted scope on the client record so Settings reflects it accurately.
      this.db.prepare('UPDATE external_bot_clients SET scope = ? WHERE id = ?').run(scope, row.client_id);

      target.searchParams.set('code', rawCode);
      if (row.state) target.searchParams.set('state', row.state);
      return { redirectUrl: target.toString() };
    });
  }

  /**
   * Exchanges an OAuth 2.1 authorization code + PKCE `code_verifier` for a Bearer access token.
   * Enforces every condition of `externalBotOAuthExchangeAllowed` atomically inside a transaction.
   */
  exchangeOAuthCode(input: {
    enabled: boolean;
    clientId: string;
    code: string;
    redirectUri: string;
    codeVerifier: string;
  }): { accessToken: string; expiresIn: number; scope: ExternalBotScope } | undefined {
    const now = this.now();
    return transaction(this.db, () => {
      const client = this.getClient(input.clientId);
      const codeHash = input.code ? sha256Hex(input.code) : '';
      const row = codeHash
        ? (this.db.prepare('SELECT * FROM external_bot_oauth_codes WHERE code_hash = ?').get(codeHash) as OAuthCodeRow | undefined)
        : undefined;

      const clientRegistered = Boolean(client);
      const codeValid = Boolean(row && row.client_id === input.clientId && safeEqual(codeHash, row.code_hash));
      const codeUsed = Boolean(row && row.used_at !== null);
      const codeExpired = Boolean(row && now >= row.expires_at);
      const verifierValid = Boolean(input.codeVerifier && PKCE_VERIFIER_RE.test(input.codeVerifier));
      const pkceOk = Boolean(row && verifierValid && safeEqual(pkceS256(input.codeVerifier), row.code_challenge));
      const redirectOk = Boolean(row && row.redirect_uri === input.redirectUri);

      if (
        !externalBotOAuthExchangeAllowed({
          enabled: input.enabled,
          clientRegistered,
          codeValid,
          codeUsed,
          codeExpired,
          pkceOk,
          redirectOk,
        }) ||
        !row ||
        !client
      ) {
        return undefined;
      }

      const marked = this.db
        .prepare('UPDATE external_bot_oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL')
        .run(now, row.code_hash).changes;
      if (!marked) return undefined;

      // Never exceed the client's current configured scope if downgraded while the auth code was in flight.
      const scope: ExternalBotScope = client.scope === 'read' ? 'read' : parseScope(row.scope);
      const rawToken = `hrb_${randomBytes(32).toString('base64url')}`;
      const tokenId = randomBytes(12).toString('base64url');
      const expiresAt = now + EXTERNAL_BOT_LIMITS.oauthTokenTtlMs;
      this.db
        .prepare(
          `INSERT INTO external_bot_tokens (id, client_id, token_hash, scope, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(tokenId, row.client_id, sha256Hex(rawToken), scope, now, expiresAt);
      this.db.prepare('UPDATE external_bot_clients SET last_used_at = ? WHERE id = ?').run(now, row.client_id);

      return {
        accessToken: rawToken,
        expiresIn: Math.floor(EXTERNAL_BOT_LIMITS.oauthTokenTtlMs / 1000),
        scope,
      };
    });
  }

  /** Removes expired consent requests, old authorization codes, and stale unapproved DCR registrations. */
  pruneExpiredOAuth(): void {
    const now = this.now();
    this.db.prepare('DELETE FROM external_bot_oauth_pending WHERE expires_at <= ?').run(now);
    this.db.prepare('DELETE FROM external_bot_oauth_codes WHERE expires_at <= ?').run(now - 60_000);
    const staleBefore = now - EXTERNAL_BOT_LIMITS.unapprovedDcrTtlMs;
    this.db
      .prepare(
        `DELETE FROM external_bot_clients
         WHERE id LIKE 'oauth_%'
           AND revoked_at IS NULL
           AND created_at <= ?
           AND NOT EXISTS (SELECT 1 FROM external_bot_tokens t WHERE t.client_id = external_bot_clients.id)
           AND NOT EXISTS (SELECT 1 FROM external_bot_oauth_pending p WHERE p.client_id = external_bot_clients.id)`,
      )
      .run(staleBefore);
  }
}
