import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type {
  ActionGuardRule,
  ActionGuardTier,
  InboundChannel,
  InboundChannelKind,
  OpsAuditCategory,
  OpsAuditEntry,
} from '../shared/types';
import { INBOUND_CHANNEL_KINDS } from '../shared/types';
import { channelAuthAccepted, evaluateActionGuard } from '../shared/workspaceOps';
import { verifyChannelHmac, type ChannelAuthHeaders } from './channelTunnel';
import { nul, transaction, type Database } from './db';
import { HttpError } from './errors';
import type { SecretStore } from './secrets';
import type { Store } from './store';

interface GuardRuleRow {
  id: string;
  tool_pattern: string;
  label: string;
  reason: string;
  tier: ActionGuardTier;
  enabled: number;
  created_at: number;
  updated_at: number;
}

interface ChannelRow {
  id: string;
  kind: InboundChannelKind;
  name: string;
  secret_hash: string;
  event_filter: string;
  prompt_template: string;
  target_conversation_id: string | null;
  target_group_id: string | null;
  enabled: number;
  event_count: number;
  last_event_at: number | null;
  created_at: number;
  updated_at: number;
}

interface AuditRow {
  id: string;
  category: OpsAuditCategory;
  action: string;
  summary: string;
  actor: string;
  conversation_id: string | null;
  created_at: number;
}

const VALID_TIERS = new Set<ActionGuardTier>(['read', 'act', 'send']);
const VALID_CHANNEL_KINDS = new Set<InboundChannelKind>(INBOUND_CHANNEL_KINDS);
const SIGNING_SECRET_PREFIX = 'channel-signing-secret:';

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

function toGuardRule(r: GuardRuleRow): ActionGuardRule {
  return {
    id: r.id,
    toolPattern: r.tool_pattern,
    label: r.label,
    reason: r.reason,
    tier: r.tier,
    enabled: Boolean(r.enabled),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function toAudit(r: AuditRow): OpsAuditEntry {
  return {
    id: r.id,
    category: r.category,
    action: r.action,
    summary: r.summary,
    actor: r.actor,
    ...(r.conversation_id ? { conversationId: r.conversation_id } : {}),
    createdAt: r.created_at,
  };
}

/**
 * Manages the universal cross-domain workspace primitives stored in SQLite:
 * 1. Action Guard rules (tighten high-risk tool calls so "Approve for me", "Always allow", and
 *    full-access Gateway tools never bypass explicit confirmation).
 * 2. Inbound Channels (authenticated external webhooks verified via Bearer SHA-256 or platform HMAC).
 * 3. Ops Audit Log (traceable record of outbox decisions, guard edits, and channel events).
 */
export class WorkspaceOpsService {
  constructor(
    private readonly db: Database,
    private readonly store: Store,
    private readonly secrets?: SecretStore,
    private readonly now: () => number = Date.now,
  ) {
    // Ensure tables exist even on a local dev DB that was previously at schema 112 from an earlier prototype.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS action_guard_rules (
        id           TEXT PRIMARY KEY,
        tool_pattern TEXT NOT NULL,
        label        TEXT NOT NULL,
        reason       TEXT NOT NULL,
        tier         TEXT NOT NULL DEFAULT 'send',
        enabled      INTEGER NOT NULL DEFAULT 1,
        created_at   INTEGER NOT NULL,
        updated_at   INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS action_guard_rules_enabled ON action_guard_rules(enabled, updated_at);
      CREATE TABLE IF NOT EXISTS inbound_channels (
        id                     TEXT PRIMARY KEY,
        kind                   TEXT NOT NULL,
        name                   TEXT NOT NULL,
        secret_hash            TEXT NOT NULL,
        event_filter           TEXT NOT NULL DEFAULT '',
        prompt_template        TEXT NOT NULL DEFAULT '',
        target_conversation_id TEXT,
        target_group_id        TEXT,
        enabled                INTEGER NOT NULL DEFAULT 1,
        event_count            INTEGER NOT NULL DEFAULT 0,
        last_event_at          INTEGER,
        created_at             INTEGER NOT NULL,
        updated_at             INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS inbound_channels_enabled ON inbound_channels(enabled, updated_at);
      CREATE TABLE IF NOT EXISTS ops_audit_log (
        id              TEXT PRIMARY KEY,
        category        TEXT NOT NULL,
        action          TEXT NOT NULL,
        summary         TEXT NOT NULL,
        actor           TEXT NOT NULL,
        conversation_id TEXT,
        created_at      INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS ops_audit_log_created ON ops_audit_log(created_at DESC);
    `);
  }

  private signingSecretKey(id: string): string {
    return `${SIGNING_SECRET_PREFIX}${id}`;
  }

  private readSigningSecret(id: string): string | null {
    if (!this.secrets) return null;
    try {
      return this.secrets.get(this.signingSecretKey(id));
    } catch {
      return null;
    }
  }

  private toChannel(r: ChannelRow): InboundChannel {
    const hasSigningSecret = Boolean(this.readSigningSecret(r.id));
    return {
      id: r.id,
      kind: r.kind,
      name: r.name,
      eventFilter: r.event_filter,
      promptTemplate: r.prompt_template,
      ...(r.target_conversation_id ? { targetConversationId: r.target_conversation_id } : {}),
      ...(r.target_group_id ? { targetGroupId: r.target_group_id } : {}),
      ...(hasSigningSecret ? { hasSigningSecret: true } : {}),
      enabled: Boolean(r.enabled),
      eventCount: r.event_count,
      ...(r.last_event_at !== null ? { lastEventAt: r.last_event_at } : {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  // ---------------------------------------------------------------------------
  // Action Guard rules
  // ---------------------------------------------------------------------------

  listGuardRules(): ActionGuardRule[] {
    return (this.db.prepare('SELECT * FROM action_guard_rules ORDER BY created_at DESC').all() as unknown as GuardRuleRow[]).map(
      toGuardRule,
    );
  }

  evaluateGuard(toolName: string, baseTier: ActionGuardTier = 'read'): { tier: ActionGuardTier; matchedRule?: ActionGuardRule } {
    return evaluateActionGuard(toolName, baseTier, this.listGuardRules());
  }

  createGuardRule(input: {
    toolPattern: string;
    label: string;
    reason?: string;
    tier?: ActionGuardTier;
    enabled?: boolean;
  }): ActionGuardRule {
    const toolPattern = String(input.toolPattern ?? '')
      .trim()
      .slice(0, 120);
    if (!toolPattern) throw new HttpError(400, 'Tool pattern is required.');
    const tier: ActionGuardTier = input.tier && VALID_TIERS.has(input.tier) ? input.tier : 'send';
    const label =
      String(input.label ?? '')
        .trim()
        .slice(0, 100) || toolPattern;
    const reason = String(input.reason ?? '')
      .trim()
      .slice(0, 300);
    const enabled = input.enabled !== false;
    const ts = this.now();
    const id = randomUUID();
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO action_guard_rules (id, tool_pattern, label, reason, tier, enabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, toolPattern, label, reason, tier, enabled ? 1 : 0, ts, ts);
      this.insertAudit('guard', 'rule.create', `Added Action Guard "${label}" (${toolPattern} -> ${tier})`, 'user', undefined, ts);
    });
    return toGuardRule(this.db.prepare('SELECT * FROM action_guard_rules WHERE id = ?').get(id) as unknown as GuardRuleRow);
  }

  updateGuardRule(
    id: string,
    patch: Partial<Pick<ActionGuardRule, 'toolPattern' | 'label' | 'reason' | 'tier' | 'enabled'>>,
  ): ActionGuardRule {
    const cur = this.db.prepare('SELECT * FROM action_guard_rules WHERE id = ?').get(id) as GuardRuleRow | undefined;
    if (!cur) throw new HttpError(404, 'Action guard rule not found.');
    const toolPattern = patch.toolPattern !== undefined ? String(patch.toolPattern).trim().slice(0, 120) : cur.tool_pattern;
    if (!toolPattern) throw new HttpError(400, 'Tool pattern is required.');
    const label = patch.label !== undefined ? String(patch.label).trim().slice(0, 100) || toolPattern : cur.label;
    const reason = patch.reason !== undefined ? String(patch.reason).trim().slice(0, 300) : cur.reason;
    const tier = patch.tier !== undefined && VALID_TIERS.has(patch.tier) ? patch.tier : cur.tier;
    const enabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : cur.enabled;
    const ts = this.now();
    transaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE action_guard_rules
           SET tool_pattern = ?, label = ?, reason = ?, tier = ?, enabled = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(toolPattern, label, reason, tier, enabled, ts, id);
      this.insertAudit(
        'guard',
        'rule.update',
        `Updated Action Guard "${label}" (${enabled ? 'enabled' : 'disabled'})`,
        'user',
        undefined,
        ts,
      );
    });
    return toGuardRule(this.db.prepare('SELECT * FROM action_guard_rules WHERE id = ?').get(id) as unknown as GuardRuleRow);
  }

  deleteGuardRule(id: string): void {
    const cur = this.db.prepare('SELECT * FROM action_guard_rules WHERE id = ?').get(id) as GuardRuleRow | undefined;
    if (!cur) throw new HttpError(404, 'Action guard rule not found.');
    const ts = this.now();
    transaction(this.db, () => {
      this.db.prepare('DELETE FROM action_guard_rules WHERE id = ?').run(id);
      this.insertAudit('guard', 'rule.delete', `Removed Action Guard "${cur.label}" (${cur.tool_pattern})`, 'user', undefined, ts);
    });
  }

  // ---------------------------------------------------------------------------
  // Inbound Channels (External Webhooks)
  // ---------------------------------------------------------------------------

  listChannels(): InboundChannel[] {
    return (this.db.prepare('SELECT * FROM inbound_channels ORDER BY created_at DESC').all() as unknown as ChannelRow[]).map((r) =>
      this.toChannel(r),
    );
  }

  getChannel(id: string): InboundChannel | undefined {
    const row = this.db.prepare('SELECT * FROM inbound_channels WHERE id = ?').get(id) as ChannelRow | undefined;
    return row ? this.toChannel(row) : undefined;
  }

  createChannel(input: {
    kind: InboundChannelKind;
    name: string;
    eventFilter?: string;
    promptTemplate?: string;
    targetConversationId?: string;
    targetGroupId?: string;
    signingSecret?: string;
    enabled?: boolean;
  }): { channel: InboundChannel; token: string } {
    const kind = VALID_CHANNEL_KINDS.has(input.kind) ? input.kind : 'webhook';
    const name = String(input.name ?? '')
      .trim()
      .slice(0, 80);
    if (!name) throw new HttpError(400, 'Channel name is required.');
    const eventFilter = String(input.eventFilter ?? '')
      .trim()
      .slice(0, 200);
    const promptTemplate = String(input.promptTemplate ?? '')
      .trim()
      .slice(0, 2000);
    const targetConversationId = input.targetConversationId?.trim() || undefined;
    const targetGroupId = input.targetGroupId?.trim() || undefined;
    if (targetConversationId && !this.store.get(targetConversationId)) {
      throw new HttpError(400, 'Target conversation not found.');
    }
    const signingSecret = input.signingSecret?.trim() || '';
    const id = randomUUID();
    const token = `hrc_${randomBytes(24).toString('base64url')}`;
    const secretHash = sha256Hex(token);
    const ts = this.now();
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO inbound_channels
             (id, kind, name, secret_hash, event_filter, prompt_template, target_conversation_id, target_group_id, enabled, event_count, last_event_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
        )
        .run(
          id,
          kind,
          name,
          secretHash,
          eventFilter,
          promptTemplate,
          nul(targetConversationId),
          nul(targetGroupId),
          input.enabled === false ? 0 : 1,
          ts,
          ts,
        );
      this.insertAudit('channel', 'channel.create', `Created inbound channel "${name}" (${kind})`, 'user', undefined, ts);
    });
    if (signingSecret && this.secrets) {
      this.secrets.set(this.signingSecretKey(id), signingSecret.slice(0, 512));
    }
    return {
      channel: this.toChannel(this.db.prepare('SELECT * FROM inbound_channels WHERE id = ?').get(id) as unknown as ChannelRow),
      token,
    };
  }

  updateChannel(
    id: string,
    patch: Partial<
      Pick<InboundChannel, 'name' | 'eventFilter' | 'promptTemplate' | 'targetConversationId' | 'targetGroupId' | 'enabled'>
    > & {
      signingSecret?: string | null;
    },
  ): InboundChannel {
    const cur = this.db.prepare('SELECT * FROM inbound_channels WHERE id = ?').get(id) as ChannelRow | undefined;
    if (!cur) throw new HttpError(404, 'Inbound channel not found.');
    const name = patch.name !== undefined ? String(patch.name).trim().slice(0, 80) : cur.name;
    if (!name) throw new HttpError(400, 'Channel name is required.');
    const eventFilter = patch.eventFilter !== undefined ? String(patch.eventFilter).trim().slice(0, 200) : cur.event_filter;
    const promptTemplate = patch.promptTemplate !== undefined ? String(patch.promptTemplate).trim().slice(0, 2000) : cur.prompt_template;
    const targetConversationId =
      patch.targetConversationId !== undefined ? patch.targetConversationId.trim() || null : cur.target_conversation_id;
    if (targetConversationId && !this.store.get(targetConversationId)) {
      throw new HttpError(400, 'Target conversation not found.');
    }
    const targetGroupId = patch.targetGroupId !== undefined ? patch.targetGroupId.trim() || null : cur.target_group_id;
    const enabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : cur.enabled;
    const ts = this.now();
    transaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE inbound_channels
           SET name = ?, event_filter = ?, prompt_template = ?, target_conversation_id = ?, target_group_id = ?, enabled = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(name, eventFilter, promptTemplate, targetConversationId, targetGroupId, enabled, ts, id);
      this.insertAudit('channel', 'channel.update', `Updated inbound channel "${name}"`, 'user', undefined, ts);
    });
    if (patch.signingSecret !== undefined && this.secrets) {
      const trimmed = typeof patch.signingSecret === 'string' ? patch.signingSecret.trim() : '';
      if (trimmed) this.secrets.set(this.signingSecretKey(id), trimmed.slice(0, 512));
      else this.secrets.delete(this.signingSecretKey(id));
    }
    return this.toChannel(this.db.prepare('SELECT * FROM inbound_channels WHERE id = ?').get(id) as unknown as ChannelRow);
  }

  deleteChannel(id: string): void {
    const cur = this.db.prepare('SELECT * FROM inbound_channels WHERE id = ?').get(id) as ChannelRow | undefined;
    if (!cur) throw new HttpError(404, 'Inbound channel not found.');
    const ts = this.now();
    transaction(this.db, () => {
      this.db.prepare('DELETE FROM inbound_channels WHERE id = ?').run(id);
      this.insertAudit('channel', 'channel.delete', `Deleted inbound channel "${cur.name}"`, 'user', undefined, ts);
    });
    try {
      this.secrets?.delete(this.signingSecretKey(id));
    } catch {
      /* ignore keyring delete failure */
    }
  }

  /** Constant-time SHA-256 verification of an incoming channel Bearer token. */
  verifyChannelToken(id: string, bearerToken: string): InboundChannel | undefined {
    const row = this.db.prepare('SELECT * FROM inbound_channels WHERE id = ?').get(id) as ChannelRow | undefined;
    if (!row || !row.enabled || !bearerToken) return undefined;
    const expected = Buffer.from(row.secret_hash, 'hex');
    const actual = Buffer.from(sha256Hex(bearerToken), 'hex');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return undefined;
    return this.toChannel(row);
  }

  /**
   * Verifies an incoming channel request using either:
   * - Bearer token (`Authorization: Bearer <token>` or `X-Relay-Token: <token>`, constant-time SHA-256)
   * - Platform HMAC signature (`Stripe-Signature`, `X-Hub-Signature-256`, `X-Line-Signature`, constant-time)
   */
  verifyChannelRequest(id: string, rawBody: Buffer, headers: ChannelAuthHeaders): InboundChannel | undefined {
    const row = this.db.prepare('SELECT * FROM inbound_channels WHERE id = ?').get(id) as ChannelRow | undefined;
    if (!row) return undefined;
    const authHeader = headers.authorization ?? '';
    const bearerMatchRe = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    const token = bearerMatchRe?.[1]?.trim() || headers.relayToken?.trim() || '';

    let bearerMatch = false;
    if (token) {
      const expected = Buffer.from(row.secret_hash, 'hex');
      const actual = Buffer.from(sha256Hex(token), 'hex');
      bearerMatch = expected.length === actual.length && timingSafeEqual(expected, actual);
    }

    const signingSecret = this.readSigningSecret(id);
    const hmacConfigured = Boolean(signingSecret);
    const hmacValid = hmacConfigured
      ? verifyChannelHmac(row.kind, signingSecret!, rawBody, {
          stripeSignature: headers.stripeSignature,
          githubSignature: headers.githubSignature,
          lineSignature: headers.lineSignature,
        })
      : false;

    const ok = channelAuthAccepted({
      enabled: Boolean(row.enabled),
      bearerMatch,
      hmacConfigured,
      hmacValid,
    });
    return ok ? this.toChannel(row) : undefined;
  }

  hasChannel(id: string): boolean {
    const row = this.db.prepare('SELECT 1 FROM inbound_channels WHERE id = ?').get(id);
    return Boolean(row);
  }

  /** Records a received channel event and increments counters atomically. */
  noteChannelEvent(id: string, eventType: string, conversationId?: string): void {
    const ts = this.now();
    const cur = this.db.prepare('SELECT name FROM inbound_channels WHERE id = ?').get(id) as { name: string } | undefined;
    transaction(this.db, () => {
      this.db
        .prepare('UPDATE inbound_channels SET event_count = event_count + 1, last_event_at = ?, updated_at = ? WHERE id = ?')
        .run(ts, ts, id);
      this.insertAudit(
        'channel',
        'channel.ingest',
        `Received "${eventType.slice(0, 80) || 'event'}" on channel "${cur?.name ?? id}"`,
        'channel',
        conversationId,
        ts,
      );
    });
  }

  // ---------------------------------------------------------------------------
  // Ops Audit Log
  // ---------------------------------------------------------------------------

  listAudit(limit = 60, category?: OpsAuditCategory): OpsAuditEntry[] {
    const capped = Math.max(1, Math.min(200, Math.floor(Number.isFinite(limit) ? limit : 60)));
    if (category) {
      return (
        this.db
          .prepare('SELECT * FROM ops_audit_log WHERE category = ? ORDER BY created_at DESC LIMIT ?')
          .all(category, capped) as unknown as AuditRow[]
      ).map(toAudit);
    }
    return (this.db.prepare('SELECT * FROM ops_audit_log ORDER BY created_at DESC LIMIT ?').all(capped) as unknown as AuditRow[]).map(
      toAudit,
    );
  }

  recordAudit(category: OpsAuditCategory, action: string, summary: string, actor = 'user', conversationId?: string): OpsAuditEntry {
    const ts = this.now();
    return this.insertAudit(category, action, summary, actor, conversationId, ts);
  }

  private insertAudit(
    category: OpsAuditCategory,
    action: string,
    summary: string,
    actor: string,
    conversationId: string | undefined,
    ts: number,
  ): OpsAuditEntry {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO ops_audit_log (id, category, action, summary, actor, conversation_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, category, action.slice(0, 80), summary.slice(0, 500), actor.slice(0, 80), nul(conversationId), ts);
    return { id, category, action, summary, actor, ...(conversationId ? { conversationId } : {}), createdAt: ts };
  }
}
