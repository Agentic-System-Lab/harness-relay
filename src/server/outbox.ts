import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { OutboxItem, OutboxPreview, OutboxStatus } from '../shared/types';
import { nul, type Database } from './db';
import { HttpError } from './errors';
import type { GatewayTool } from './gateway';
import { t } from './i18n';

/*
 * The outbox: what agents asked Harness Relay's tools to send to other people (a `send` call: a mail,
 * an invitation). Nothing in it goes out until the user confirms it on its card; the server then sends
 * it with the credentials it holds (`GatewayTool.send`). Items are kept in the database (`outbox`), so
 * one put there by a run nobody watched waits for the user, also across a restart, and each is sent
 * at most once: an equal call while one waits returns that one, and only a waiting item can be sent.
 */

interface OutboxRow {
  id: string;
  conversation_id: string;
  message_id: string;
  agent_id: string;
  agent_name: string;
  tool: string;
  args: string;
  title: string;
  preview: string;
  status: OutboxStatus;
  result: string | null;
  created_at: number;
  decided_at: number | null;
}

export function matchesPreparedDocument(args: Record<string, unknown>, preview: NonNullable<OutboxPreview['document']>): boolean {
  if ('document' in args) return isDeepStrictEqual(args.document, preview);
  // Pending drafts from the first desktop build kept a SHA-256 content fingerprint.
  return typeof args.digest === 'string' && createHash('sha256').update(JSON.stringify(preview)).digest('hex') === args.digest;
}

function toItem(r: OutboxRow): OutboxItem {
  let preview: OutboxPreview = { fields: [] };
  try {
    const p = JSON.parse(r.preview) as OutboxPreview;
    if (p && Array.isArray(p.fields)) preview = p;
  } catch {
    /* shown without its fields */
  }
  return {
    id: r.id,
    convId: r.conversation_id,
    messageId: r.message_id,
    agentId: r.agent_id,
    agentName: r.agent_name,
    tool: r.tool,
    title: r.title,
    preview,
    status: r.status,
    ...(r.result !== null ? { result: r.result } : {}),
    createdAt: r.created_at,
    ...(r.decided_at !== null ? { decidedAt: r.decided_at } : {}),
  };
}

/** The completed action in the conversation, including local saves and external sends. */
export function outboxAnswerText({ preview, status, title, result = '' }: OutboxItem): string {
  if (preview.toolRequest) {
    if (status === 'sent') return result || t().capability.enabledNote(preview.toolRequest.name);
    if (status === 'discarded') return t().capability.dismissedNote(preview.toolRequest.name);
    return t().capability.failedNote(preview.toolRequest.name, result);
  }
  if (preview.document) {
    if (status === 'sent') return result;
    if (status === 'discarded') return t().docsDiscarded(preview.document.title);
    return t().docsFailed(preview.document.title, result);
  }
  const note = preview.note;
  if (status === 'sent') return note ? t().obsidianSaved(note.path) : t().outboxSentNote(title, result);
  if (status === 'discarded') return note ? t().obsidianDiscarded(note.path) : t().outboxDiscardedNote(title);
  return note ? t().obsidianFailed(note.path, result) : t().outboxFailedNote(title, result);
}

export class Outbox {
  /** Waiting items by conversation, for the sidebar's "needs you" without a query per conversation. */
  private readonly pending = new Map<string, number>();
  /** Items a stop of the server cut off while they were being sent: their cards are brought up to date at startup. */
  readonly interrupted: OutboxItem[];

  constructor(
    private db: Database,
    private now: () => number = Date.now,
  ) {
    // The server stopped during these operations. Report the uncertainty without applying them again.
    const cut = this.db.prepare("SELECT * FROM outbox WHERE status = 'sending'").all() as unknown as OutboxRow[];
    this.interrupted = cut
      .map(toItem)
      .map((item) =>
        this.finish(
          item.id,
          'failed',
          item.preview.toolRequest
            ? t().capability.interrupted
            : item.preview.document
              ? item.result || t().docsUnknown(item.preview.document.title)
              : item.preview.note
                ? t().obsidianInterrupted
                : t().outboxInterrupted,
        ),
      );
    for (const r of this.db
      .prepare("SELECT conversation_id, COUNT(*) AS n FROM outbox WHERE status = 'pending' GROUP BY conversation_id")
      .all() as {
      conversation_id: string;
      n: number;
    }[]) {
      this.pending.set(r.conversation_id, r.n);
    }
  }

  /** How many items wait for the user in a conversation. */
  waiting(convId: string): number {
    return this.pending.get(convId) ?? 0;
  }

  /** An item's arguments as its tool was called with them (never for the client: they may hold more than its preview). */
  argsOf(id: string): Record<string, unknown> | undefined {
    const r = this.db.prepare('SELECT args FROM outbox WHERE id = ?').get(id) as { args: string } | undefined;
    if (!r) return undefined;
    try {
      return JSON.parse(r.args) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  }

  get(id: string): OutboxItem | undefined {
    const r = this.db.prepare('SELECT * FROM outbox WHERE id = ?').get(id) as OutboxRow | undefined;
    return r && toItem(r);
  }

  list(convId: string): OutboxItem[] {
    return (
      this.db.prepare('SELECT * FROM outbox WHERE conversation_id = ? ORDER BY created_at').all(convId) as unknown as OutboxRow[]
    ).map(toItem);
  }

  /** Cross-conversation outbox listing (most recent first) for the Global Outbox inside the Inbox. */
  listAll(options?: { status?: OutboxStatus; limit?: number }): OutboxItem[] {
    const raw = options?.limit;
    const limit = Math.max(1, Math.min(200, Math.floor(typeof raw === 'number' && Number.isFinite(raw) ? raw : 100)));
    if (options?.status) {
      return (
        this.db
          .prepare('SELECT * FROM outbox WHERE status = ? ORDER BY created_at DESC LIMIT ?')
          .all(options.status, limit) as unknown as OutboxRow[]
      ).map(toItem);
    }
    return (this.db.prepare('SELECT * FROM outbox ORDER BY created_at DESC LIMIT ?').all(limit) as unknown as OutboxRow[]).map(toItem);
  }

  /** Total pending outbox items across all conversations. */
  pendingTotal(): number {
    let total = 0;
    for (const count of this.pending.values()) total += count;
    return total;
  }

  /**
   * Put a call in the outbox, unless an equal one (the same tool and arguments, from the same
   * conversation) is still waiting: that one is returned (`existing`), so a run tried again does not
   * ask twice.
   */
  add(
    item: Pick<OutboxItem, 'convId' | 'messageId' | 'agentId' | 'agentName' | 'tool' | 'title' | 'preview'>,
    args: Record<string, unknown>,
  ): { item: OutboxItem; existing: boolean } {
    const same = (
      this.db
        .prepare("SELECT * FROM outbox WHERE conversation_id = ? AND tool = ? AND status = 'pending'")
        .all(item.convId, item.tool) as unknown as OutboxRow[]
    ).find((r) => {
      try {
        const saved = JSON.parse(r.args);
        // Before document drafts stored a snapshot in args, they stored a fingerprint of the preview.
        // Recognize the same pending proposal across an upgrade, including its account and revision.
        if (item.preview.document && saved && !('document' in saved) && typeof saved.digest === 'string') {
          const existing = toItem(r).preview.document;
          if (!existing || !matchesPreparedDocument(saved, existing)) return false;
          delete saved.digest;
          saved.document = existing;
        }
        return isDeepStrictEqual(saved, args);
      } catch {
        return false;
      }
    });
    if (same) return { item: toItem(same), existing: true };
    const full: OutboxItem = { ...item, id: randomUUID(), status: 'pending', createdAt: this.now() };
    this.db
      .prepare(
        `INSERT INTO outbox (id, conversation_id, message_id, agent_id, agent_name, tool, args, title, preview, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .run(
        full.id,
        full.convId,
        full.messageId,
        full.agentId,
        full.agentName,
        full.tool,
        JSON.stringify(args),
        full.title,
        JSON.stringify(full.preview),
        full.createdAt,
      );
    this.pending.set(item.convId, this.waiting(item.convId) + 1);
    return { item: full, existing: false };
  }

  /**
   * The user's answer to a waiting item: `discard` drops it; `send` runs the tool's `send` with the
   * arguments the agent gave, once (the item is `sending` meanwhile, so a second click is refused),
   * and keeps what happened. Returns the item as it ends.
   */
  async answer(
    convId: string,
    id: string,
    action: 'send' | 'discard',
    tool: (name: string) => Pick<GatewayTool, 'send'> | undefined,
  ): Promise<OutboxItem> {
    const row = this.db.prepare('SELECT * FROM outbox WHERE id = ? AND conversation_id = ?').get(id, convId) as OutboxRow | undefined;
    if (!row) throw new HttpError(404, t().outboxNotFound);
    if (row.status !== 'pending') throw new HttpError(409, t().outboxDecided);
    this.pending.set(convId, Math.max(0, this.waiting(convId) - 1));
    if (action === 'discard') return this.finish(id, 'discarded');
    const sender = tool(row.tool)?.send;
    if (!sender) return this.finish(id, 'failed', t().outboxNoTool(row.tool));
    this.db.prepare("UPDATE outbox SET status = 'sending' WHERE id = ?").run(id);
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(row.args) as Record<string, unknown>;
    } catch {
      return this.finish(id, 'failed', t().outboxNoTool(row.tool));
    }
    try {
      const progress = (result: string) => {
        this.db.prepare("UPDATE outbox SET result = ? WHERE id = ? AND status = 'sending'").run(result, id);
      };
      return this.finish(id, 'sent', await sender(args, { ...toItem(row), status: 'sending' }, progress));
    } catch (err) {
      return this.finish(id, 'failed', (err as Error).message);
    }
  }

  private finish(id: string, status: OutboxStatus, result?: string): OutboxItem {
    this.db.prepare('UPDATE outbox SET status = ?, result = ?, decided_at = ? WHERE id = ?').run(status, nul(result), this.now(), id);
    return this.get(id)!;
  }

  /**
   * The replies that asked for these items were taken back (Retry, an edited message): what still
   * waits is discarded, so no item waits without a card, and the reply that comes again asks anew.
   */
  discardFor(convId: string, messageIds: readonly string[]): void {
    if (!messageIds.length) return;
    const ids = new Set(messageIds);
    for (const item of this.list(convId)) {
      if (item.status !== 'pending' || !ids.has(item.messageId)) continue;
      this.finish(
        item.id,
        'discarded',
        item.preview.toolRequest
          ? t().capability.dismissedNote(item.preview.toolRequest.name)
          : item.preview.document
            ? t().docsDiscarded(item.preview.document.title)
            : item.preview.note
              ? t().obsidianDiscarded(item.preview.note.path)
              : t().outboxTakenBack,
      );
      this.pending.set(convId, Math.max(0, this.waiting(convId) - 1));
    }
  }

  /** A conversation was deleted: its items went with it (`ON DELETE CASCADE`). */
  forget(convId: string): void {
    this.pending.delete(convId);
  }
}
