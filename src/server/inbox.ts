import { randomUUID } from 'node:crypto';
import { AlertTracker, alertDetail, commandOnlyAlertKind, needsOf } from '../shared/notify';
import type { Conversation, ConversationSummary, InboxItem } from '../shared/types';
import type { Store } from './store';

/*
 * The notification inbox: what the sidebar's bell lists. Each alert the team gives (a reply done or
 * ended with an error, an approval waiting, a team to confirm, a question for the user, a tracked goal
 * held up: the rule the
 * system notifications and push follow, `AlertTracker` in src/shared/notify.ts) is kept in the
 * database (`notifications`, `Store.addNotification()`), whether or not a browser was open, and shown
 * to every signed-in browser alike. The text of each line is the browser's own (in its language); the
 * server keeps only the kind, the agent and what it said.
 *
 * The recorder reads the conversations' states as the alert watcher does: now and then while agents
 * are at work or a conversation event came (`touch()`), and never otherwise. Its first read is where it
 * starts: nothing before is news.
 */

/** How often the conversations' states are read while something may have changed. */
export const INBOX_CHECK_MS = 1500;

export interface InboxDeps {
  /** The conversations as the sidebar gets them. */
  list(): ConversationSummary[];
  /** A conversation, for who replied and what they said. */
  get(id: string): Conversation | undefined;
  store: Pick<Store, 'addNotification'>;
  /**
   * Whether agents are at work (`Orchestrator.busy()`). While none are and no conversation event came
   * (`touch()`), nothing can have changed, and the conversations are not read. Absent: always read.
   */
  busy?: () => boolean;
  now?: () => number;
  /** Makes a notification's id (random ones; fixed ones in tests). */
  newId?: () => string;
}

export class Inbox {
  /** Every conversation in each list: one made since the last read is news by what it did (`madeSince()`). */
  private tracker = new AlertTracker(true);
  /** Read once: the first read is where it starts. */
  private started = false;
  /** A conversation event came since the last read. */
  private dirty = true;
  private timer?: ReturnType<typeof setInterval>;
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(private readonly deps: InboxDeps) {
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? randomUUID;
  }

  /** Reads the states now (where it starts), then now and then. */
  start(): void {
    if (this.timer) return;
    this.checkSafely();
    this.timer = setInterval(() => this.checkSafely(), INBOX_CHECK_MS);
    this.timer.unref?.();
  }

  /**
   * A check in the background: a failure (the database busy, say) is logged and the next check tries
   * again, rather than taking the server, and every conversation, down with it.
   */
  private checkSafely(): void {
    try {
      this.check();
    } catch (err) {
      console.error('[inbox] could not read the conversations:', err);
    }
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Something happened in a conversation (a hub event): the next check reads the states. */
  touch(): void {
    this.dirty = true;
  }

  /**
   * A conversation still needs the user a while after it asked (an automation's question, `pause_reminder`): a
   * notification of what it needs is kept again, newest in the list, as the reminder the push gives.
   */
  remind(convId: string): InboxItem | undefined {
    const conv = this.deps.list().find((c) => c.id === convId);
    const kind = conv && needsOf(conv);
    if (!kind) return undefined;
    const full = this.deps.get(convId);
    const detail = full ? alertDetail(full, kind) : {};
    return this.deps.store.addNotification({ id: this.newId(), conversationId: convId, kind, ...detail, createdAt: this.now() });
  }

  /**
   * Record a proactive sign-in expiry notification in the inbox, naming the CLI/account and why the run stopped.
   * Deduplication per provider+account is enforced upstream by `AuthAlertTracker`.
   */
  recordAuthExpired(convId: string, label: string, detail?: string): InboxItem | undefined {
    return this.deps.store.addNotification({
      id: this.newId(),
      conversationId: convId,
      kind: 'auth',
      agent: label,
      ...(detail ? { text: detail } : {}),
      createdAt: this.now(),
    });
  }

  /**
   * Record an inbox notification when a project task member sends `<task-message to="user">…</task-message>`:
   * ensures non-blocking user-directed questions during active project tasks also appear in Notifications
   * alongside Needs attention (`to-user`).
   */
  recordTaskUserMessage(ev: { convId: string; agent: string; text: string }): InboxItem | undefined {
    const detail = ev.text.trim().slice(0, 200);
    return this.deps.store.addNotification({
      id: this.newId(),
      conversationId: ev.convId,
      kind: 'answer',
      agent: ev.agent,
      ...(detail ? { text: detail } : {}),
      createdAt: this.now(),
    });
  }

  /**
   * Record an inbox notification for a `commandOnly` schedule outcome (`news`, `changed`, `failed`) (C1):
   * since `commandOnly` runs no agent turn, `AlertTracker` would otherwise never see its status.
   */
  recordCommandOnly(ev: {
    convId: string;
    status: 'news' | 'changed' | 'failed';
    commandName: string;
    detail?: string;
  }): InboxItem | undefined {
    const kind = commandOnlyAlertKind(ev.status);
    if (!kind) return undefined;
    return this.deps.store.addNotification({
      id: this.newId(),
      conversationId: ev.convId,
      kind,
      agent: ev.commandName,
      ...(ev.detail ? { text: ev.detail } : {}),
      createdAt: this.now(),
    });
  }

  /** Reads the conversations' states and keeps a notification for each alert since the last read; returns those kept. */
  check(): InboxItem[] {
    if (this.started && !this.dirty && this.deps.busy !== undefined && !this.deps.busy()) return [];
    this.dirty = false;
    const news = this.tracker.next(this.deps.list());
    // Started once a read went through: a first one that failed (the database busy) is tried again at the next tick.
    this.started = true;
    const kept: InboxItem[] = [];
    for (const { conv, kind } of news) {
      const full = this.deps.get(conv.id);
      const detail = full ? alertDetail(full, kind) : {};
      const item = this.deps.store.addNotification({ id: this.newId(), conversationId: conv.id, kind, ...detail, createdAt: this.now() });
      if (item) kept.push(item);
    }
    return kept;
  }
}
