import {
  AlertTracker,
  NEEDS_KINDS,
  adjustmentSnippet,
  alertDetail,
  alertTag,
  alertUrl,
  authAlertTag,
  authAlertUrl,
  commandOnlyAlertKind,
  needsOf,
  projectAdjustmentTag,
  projectAdjustmentUrl,
  projectBriefTag,
  projectBriefUrl,
  quietHoursDefers,
  wanted,
  workspaceAskTag,
  workspaceAskUrl,
} from '../shared/notify';
import {
  providerLabel,
  type AlertKind,
  type AlertPayload,
  type Conversation,
  type ConversationSummary,
  type Provider,
  type Suggestion,
} from '../shared/types';
import type { ProposedProjectAdjustments } from './adjustmentReviews';
import { CONFIG } from './config';
import { t, withLang } from './i18n';
import { pushTopic, type PushService, type PushSubscriptionRecord } from './push';

/** A completed or failed background project brief synthesis, for push notifications. */
export interface ProjectBriefAlertEvent {
  groupId: string;
  groupName: string;
  conversationId: string;
  version: string;
  kind: 'brief' | 'briefError';
  detail?: string;
}

/** A project task member sent `<task-message to="user">…</task-message>`, for push/inbox notifications. */
export interface TaskUserMessageAlertEvent {
  groupId: string;
  groupName: string;
  convId: string;
  convTitle: string;
  agent: string;
  text: string;
}

/** A completed or failed background global Ask-the-Lead run, for push notifications. */
export interface WorkspaceAskAlertEvent {
  notificationId: string;
  messageId: string;
  kind: 'workspaceAsk' | 'workspaceAskError';
  agent?: string;
  detail?: string;
}

/*
 * Push notifications when agents finish or need the user (`push.ts` sends them). The watcher checks
 * the conversations' states now and then, as the sidebar does, while some browser has subscribed and
 * something may have changed, and tells each subscribed browser what changed (`AlertTracker`, the rule
 * the page follows too).
 *
 * A browser with a Harness Relay page in front (the page's polls say it is visible) is told by that
 * page, with its sound, so it gets no push then: one would show the same news twice, and Safari takes
 * a subscription away whose pushes show nothing. Its alerts are held instead: a poll after them, from a
 * page that was in front before them, says it had them, and they are dropped; that page going to the
 * background (`seen(…, false)`), or no poll within `PRESENT_MS`, sends them after all. Each page (tab,
 * home-screen app) counts on its own, so one tab going to the background leaves another in front.
 */

/** How often the conversations' states are checked while some browser has subscribed. */
export const CHECK_MS = 1500;

/**
 * How long a page that said it was visible counts as in front: it asks for the conversations every
 * 3 seconds while it is, so two of its polls missed means it is not (frozen in the background, say).
 */
export const PRESENT_MS = 7000;

/**
 * How long a push service keeps a notification for a browser that is offline, in seconds: a need at least
 * a day, and as long as a turn may wait for an approval when that is longer (`RELAY_TURN_TIMEOUT_MIN`, up
 * to 7 days); a reply six hours.
 */
export function pushTtlS(needs: boolean, turnTimeoutMs = CONFIG.turnTimeoutMs): number {
  return needs ? Math.max(24 * 60 * 60, Math.ceil(turnTimeoutMs / 1000)) : 6 * 60 * 60;
}

/** A page's id as it sends it (`?page=`): made up by the page; anything else counts as none. */
export const PAGE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface AlertWatcherDeps {
  /** The conversations as the sidebar gets them. */
  list(): ConversationSummary[];
  /** A conversation, for who replied and what they said. */
  get(id: string): Conversation | undefined;
  push: PushService;
  /**
   * Whether agents are at work (`Orchestrator.busy()`). While none are and no conversation event came
   * (`touch()`), nothing can have changed, and the conversations are not read. Absent: always read.
   */
  busy?: () => boolean;
  now?: () => number;
  /** Live turn timeout in milliseconds (`RELAY_TURN_TIMEOUT_MIN` / Settings); defaults to `CONFIG.turnTimeoutMs`. */
  turnTimeoutMs?: () => number;
  /** Whether a held project adjustment proposal is still waiting for the user (`flush()`). */
  hasAdjustments?: (groupId: string, version: string) => boolean;
  /** Whether a held background project brief synthesis outcome is still current (`flush()`). */
  hasBriefSynthesis?: (convId: string, version: string, kind: 'brief' | 'briefError') => boolean;
  /** Whether a held/deferred global Ask-the-Lead notification is still unread (`flush()`). */
  hasUnreadWorkspaceAsk?: (notificationId: string) => boolean;
  /** Whether a held auth-expiry push is still expired (`flush()`); cleared accounts drop stale pushes. */
  isAuthExpired?: (provider: Provider, account: string) => boolean;
  /** Optional batching window (ms) for coalescing non-urgent push bursts across ticks (0: coalesce within each tick/flush). */
  batchWindowMs?: number;
}

/** The key of a browser's session (none without sign-in). */
const sessionKey = (session: string | undefined) => session ?? '';

interface Held {
  sub: PushSubscriptionRecord;
  payload: AlertPayload;
  kind: AlertKind;
  convId: string;
  /** For `adjustments`: the project and proposal version checked before a held push goes out. */
  groupId?: string;
  version?: string;
  /** For `brief` / `briefError`: the discovery chat checked before a held push goes out. */
  briefConvId?: string;
  /** For `workspaceAsk` / `workspaceAskError`: the notification id checked before a held/deferred push goes out. */
  workspaceAskNotificationId?: string;
  /** For `auth`: the CLI provider and account checked before a held push goes out. */
  provider?: Provider;
  account?: string;
  /** For `commandOnly` schedule alerts (C1): not tied to `needsOf(conv)` state. */
  commandOnly?: true;
  /** For non-blocking `<task-message to="user">` alerts: not tied to `needsOf(conv)` pause state. */
  taskUserMessage?: true;
  at: number;
}

/** A page in front: since when (this time), and its latest poll. */
interface Present {
  since: number;
  at: number;
}

/** The text of a notification about `conv`, in the subscriber's language. */
export function alertPayload(
  conv: Pick<ConversationSummary, 'id' | 'title'>,
  kind: AlertKind,
  full: Conversation | undefined,
  sub: Pick<PushSubscriptionRecord, 'lang' | 'prefs'>,
  reminder = false,
): AlertPayload {
  return withLang(sub.lang, () => {
    const detail = full ? alertDetail(full, kind) : {};
    const said = kind === 'handback' ? t().alert.handback(detail.agent, detail.handBack) : t().alert[kind](detail.agent);
    const line = reminder ? `${t().alert.reminder}\n${said}` : said;
    return {
      title: conv.title.slice(0, 120) || 'Harness Relay',
      body: detail.text ? `${line}\n${detail.text}` : line,
      tag: alertTag(conv.id),
      url: alertUrl(conv.id),
      silent: !sub.prefs.sound,
      kind,
    };
  });
}

export class AlertWatcher {
  /** Every conversation in each list: one made since the last read is news by what it did (`madeSince()`). */
  private tracker = new AlertTracker(true);
  /** Taken from the states anew at the next check: no browser had subscribed. */
  private idle = true;
  /** A conversation event came since the last read. */
  private dirty = true;
  /** Each browser's pages in front, by page id. */
  private present = new Map<string, Map<string, Present>>();
  private held: Held[] = [];
  /** Non-urgent alerts deferred during quiet hours (D1) or buffered in a batch window (D2). */
  private deferred: Held[] = [];
  private timer?: ReturnType<typeof setInterval>;
  private readonly now: () => number;

  constructor(private readonly deps: AlertWatcherDeps) {
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    this.timer ??= setInterval(() => void this.check(), CHECK_MS);
    this.timer.unref?.();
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
   * A browser's page said whether it is in front (`page`: its own id): with each poll of the
   * conversations, and when it goes to the background. In front, what was held for its browser since
   * that page was is dropped: the page had it. Not in front (a tab in the background, the first poll of
   * a page that came back, which starts again from that list), what was held is sent now, unless
   * another page of the browser is still in front: also when the message that the page went away was
   * lost.
   */
  seen(session: string | undefined, page: string | undefined, visible: boolean): void {
    const key = sessionKey(session);
    const id = page && PAGE_ID_RE.test(page) ? page : '';
    const now = this.now();
    const pages = this.pagesOf(key);
    if (visible) {
      const since = pages.get(id)?.since ?? now;
      pages.set(id, { since, at: now });
      this.held = this.held.filter((h) => sessionKey(h.sub.sessionId) !== key || h.at < since);
      return;
    }
    pages.delete(id);
    void this.flush();
  }

  private pagesOf(key: string): Map<string, Present> {
    let pages = this.present.get(key);
    if (!pages) this.present.set(key, (pages = new Map()));
    return pages;
  }

  /** Whether a page of the browser is in front (pages that stopped polling are forgotten). */
  inFront(session: string | undefined): boolean {
    const pages = this.present.get(sessionKey(session));
    if (!pages) return false;
    const now = this.now();
    for (const [id, p] of pages) if (now - p.at >= PRESENT_MS) pages.delete(id);
    return pages.size > 0;
  }

  /** Whether any signed-in browser currently has a Harness Relay page open in front. */
  anyInFront(): boolean {
    const now = this.now();
    for (const pages of this.present.values()) {
      for (const [id, p] of pages) if (now - p.at >= PRESENT_MS) pages.delete(id);
      if (pages.size > 0) return true;
    }
    return false;
  }

  /** Checks the conversations and tells each subscribed browser what changed; returns when it was sent. */
  async check(): Promise<void> {
    if (!this.deps.push.hasSubscriptions()) {
      // Taken again from the states then, once a browser subscribes: nothing before is news.
      this.tracker.reset();
      this.idle = true;
      this.held = [];
      this.deferred = [];
      return;
    }
    const quiet = !this.idle && !this.dirty && this.deps.busy !== undefined && !this.deps.busy();
    const ready: Held[] = [];
    if (!quiet) {
      this.dirty = false;
      this.idle = false;
      const list = this.deps.list();
      const alerts = this.tracker.next(list);
      const subs = alerts.length ? this.deps.push.subscriptions() : [];
      for (const { conv, kind } of alerts) {
        const full = this.deps.get(conv.id);
        for (const sub of subs) {
          if (!wanted(kind, sub.prefs)) continue;
          const held: Held = { sub, payload: alertPayload(conv, kind, full, sub), kind, convId: conv.id, at: this.now() };
          if (this.inFront(sub.sessionId)) this.held.push(held);
          else this.enqueueOrReady(held, ready);
        }
      }
    }
    // Collect due held/deferred items into the same batch so simultaneous alerts coalesce cleanly.
    this.collectFlushDue(ready);
    await this.deliverBatch(ready);
  }

  /**
   * Queue a non-urgent alert when quiet hours (D1) or a batch window (D2) apply, otherwise add to `ready`.
   * Urgent `needs` alerts NEVER wait for quiet hours or a batch window.
   */
  private enqueueOrReady(item: Held, ready: Held[]): void {
    const now = this.now();
    if (!isNeeds(item.kind) && (quietHoursDefers(item.kind, item.sub.prefs.quietHours, now) || (this.deps.batchWindowMs ?? 0) > 0)) {
      const idx = this.deferred.findIndex((d) => d.sub.endpoint === item.sub.endpoint && d.convId === item.convId);
      if (idx >= 0) this.deferred[idx] = item;
      else this.deferred.push(item);
      return;
    }
    ready.push(item);
  }

  /**
   * Deliver ready notifications, coalescing multiple non-urgent (`!isNeeds`) alerts for the same
   * subscriber into a single batched summary notification (D2). Urgent `needs` alerts are always
   * delivered individually.
   */
  private async deliverBatch(items: readonly Held[]): Promise<void> {
    if (!items.length) return;
    const sends: Promise<unknown>[] = [];
    const bySub = new Map<string, Held[]>();
    for (const h of items) {
      if (isNeeds(h.kind)) continue;
      const list = bySub.get(h.sub.endpoint);
      if (list) list.push(h);
      else bySub.set(h.sub.endpoint, [h]);
    }
    const flushedSub = new Set<string>();
    for (const h of items) {
      if (isNeeds(h.kind)) {
        sends.push(this.send(h));
        continue;
      }
      if (flushedSub.has(h.sub.endpoint)) continue;
      flushedSub.add(h.sub.endpoint);
      const group = bySub.get(h.sub.endpoint)!;
      if (group.length === 1) {
        sends.push(this.send(group[0]!));
      } else {
        const first = group[0]!;
        const payload = batchPayload(group, first.sub);
        sends.push(
          this.deps.push.push(first.sub, payload, {
            urgency: 'normal',
            ttl: pushTtlS(false, this.deps.turnTimeoutMs?.()),
            topic: pushTopic('batch'),
          }),
        );
      }
    }
    await Promise.all(sends);
  }

  /**
   * Notify subscribed browsers when a `commandOnly` schedule finishes with news, a changed script pin,
   * or a failure (C1).
   */
  async announceCommandOnly(ev: {
    convId: string;
    convTitle: string;
    status: 'news' | 'changed' | 'failed';
    commandName: string;
    detail?: string;
  }): Promise<void> {
    const kind = commandOnlyAlertKind(ev.status);
    if (!kind || !this.deps.push.hasSubscriptions()) return;
    const ready: Held[] = [];
    for (const sub of this.deps.push.subscriptions()) {
      if (!wanted(kind, sub.prefs)) continue;
      const held: Held = {
        sub,
        payload: commandOnlyPayload(ev, kind, sub),
        kind,
        convId: ev.convId,
        commandOnly: true,
        at: this.now(),
      };
      if (this.inFront(sub.sessionId)) this.held.push(held);
      else this.enqueueOrReady(held, ready);
    }
    await this.deliverBatch(ready);
  }

  /**
   * New suggestions to explore (`src/server/suggestions.ts`): each subscribed browser that wants to hear of
   * replies is told, held as any alert while one of its pages is in front (the page tells it then), and
   * subject to quiet hours (D1) and batching (D2) like any other non-urgent notification.
   */
  async announce(made: readonly Suggestion[]): Promise<void> {
    if (!made.length || !this.deps.push.hasSubscriptions()) return;
    const ready: Held[] = [];
    for (const sub of this.deps.push.subscriptions()) {
      if (!wanted('done', sub.prefs)) continue;
      const held: Held = { sub, payload: suggestionPayload(made, sub), kind: 'done', convId: SUGGESTIONS_TOPIC, at: this.now() };
      if (this.inFront(sub.sessionId)) this.held.push(held);
      else this.enqueueOrReady(held, ready);
    }
    await this.deliverBatch(ready);
  }

  /**
   * New project task adjustment suggestions (`src/server/adjustmentReviews.ts`): each subscribed browser that wants
   * to hear when it is needed is told, held while one of its pages is in front (the page tells it then).
   */
  async announceProjectAdjustments(proposed: ProposedProjectAdjustments): Promise<void> {
    if (!proposed.items.length || !this.deps.push.hasSubscriptions()) return;
    const sends: Promise<unknown>[] = [];
    for (const sub of this.deps.push.subscriptions()) {
      if (!wanted('adjustments', sub.prefs)) continue;
      const held: Held = {
        sub,
        payload: projectAdjustmentPayload(proposed, sub),
        kind: 'adjustments',
        convId: `${PROJECT_ADJUSTMENTS_TOPIC_PREFIX}${proposed.groupId}`,
        groupId: proposed.groupId,
        version: proposed.version,
        at: this.now(),
      };
      if (this.inFront(sub.sessionId)) this.held.push(held);
      else sends.push(this.send(held));
    }
    await Promise.all(sends);
  }

  /**
   * Background project brief synthesis finished or failed (`Orchestrator.startProjectBriefSynthesis`):
   * pushes to subscribed browsers, held while one of their pages is in front and deep-linking straight
   * back to `#/c/<conversationId>/brief`.
   */
  async announceProjectBrief(ev: ProjectBriefAlertEvent): Promise<void> {
    if (!this.deps.push.hasSubscriptions()) return;
    const ready: Held[] = [];
    for (const sub of this.deps.push.subscriptions()) {
      if (!wanted(ev.kind, sub.prefs)) continue;
      const held: Held = {
        sub,
        payload: projectBriefPayload(ev, sub),
        kind: ev.kind,
        convId: `${PROJECT_BRIEF_TOPIC_PREFIX}${ev.conversationId}`,
        briefConvId: ev.conversationId,
        version: ev.version,
        at: this.now(),
      };
      if (this.inFront(sub.sessionId)) this.held.push(held);
      else this.enqueueOrReady(held, ready);
    }
    await this.deliverBatch(ready);
  }

  /**
   * Background global Ask-the-Lead finished or failed (`Orchestrator.startWorkspaceAsk`):
   * pushes to subscribed browsers, held while one of their pages is in front and deep-linking straight
   * to `/#/ask-lead`.
   */
  async announceWorkspaceAsk(ev: WorkspaceAskAlertEvent): Promise<void> {
    if (!this.deps.push.hasSubscriptions()) return;
    const ready: Held[] = [];
    for (const sub of this.deps.push.subscriptions()) {
      if (!wanted(ev.kind, sub.prefs)) continue;
      const held: Held = {
        sub,
        payload: workspaceAskPayload(ev, sub),
        kind: ev.kind,
        convId: WORKSPACE_ASK_TOPIC,
        workspaceAskNotificationId: ev.notificationId,
        at: this.now(),
      };
      if (this.inFront(sub.sessionId)) this.held.push(held);
      else this.enqueueOrReady(held, ready);
    }
    await this.deliverBatch(ready);
  }

  /**
   * A project task member sent `<task-message to="user">…</task-message>`: pushes an urgent `answer`
   * notification to subscribed browsers (never deferred by quiet hours), held while a page is in front.
   */
  async announceTaskUserMessage(ev: TaskUserMessageAlertEvent): Promise<void> {
    if (!this.deps.push.hasSubscriptions()) return;
    const sends: Promise<unknown>[] = [];
    for (const sub of this.deps.push.subscriptions()) {
      if (!wanted('answer', sub.prefs)) continue;
      const payload = withLang(sub.lang, () => {
        const line = t().alert.answer(ev.agent);
        const detail = ev.text.trim().slice(0, 200);
        return {
          title: (ev.convTitle || ev.groupName).slice(0, 120) || 'Harness Relay',
          body: detail ? `${line}\n${detail}` : line,
          tag: alertTag(ev.convId),
          url: alertUrl(ev.convId),
          silent: !sub.prefs.sound,
          kind: 'answer' as const,
        };
      });
      const held: Held = { sub, payload, kind: 'answer', convId: ev.convId, taskUserMessage: true, at: this.now() };
      if (this.inFront(sub.sessionId)) this.held.push(held);
      else sends.push(this.send(held));
    }
    await Promise.all(sends);
  }

  /**
   * A conversation still needs the user a while after it asked (an automation's question, `pause_reminder`): each
   * subscribed browser that wants to hear of what it needs is told again, once, as a reminder. Not a browser with a
   * page in front: that page shows it (the chat's note, the inbox), and the state the page follows did not change.
   */
  async remind(convId: string): Promise<void> {
    if (!this.deps.push.hasSubscriptions()) return;
    const conv = this.deps.list().find((c) => c.id === convId);
    const kind = conv && needsOf(conv);
    if (!conv || !kind) return;
    const full = this.deps.get(convId);
    const sends: Promise<unknown>[] = [];
    for (const sub of this.deps.push.subscriptions()) {
      if (!wanted(kind, sub.prefs) || this.inFront(sub.sessionId)) continue;
      sends.push(this.send({ sub, payload: alertPayload(conv, kind, full, sub, true), kind, convId, at: this.now() }));
    }
    await Promise.all(sends);
  }

  /**
   * Proactive sign-in expiry alert for a CLI provider+account (`AuthAlertTracker` deduplicates upstream):
   * pushes to every subscribed browser wanting needs alerts, linking directly to Settings -> Members.
   */
  async announceAuthExpired(ev: {
    convId: string;
    convTitle: string;
    provider: Provider;
    account: string;
    accountLabel?: string;
    detail?: string;
  }): Promise<void> {
    if (!this.deps.push.hasSubscriptions()) return;
    const sends: Promise<unknown>[] = [];
    for (const sub of this.deps.push.subscriptions()) {
      if (!wanted('auth', sub.prefs)) continue;
      const held: Held = {
        sub,
        payload: authExpiredPayload(ev, sub),
        kind: 'auth',
        convId: `${AUTH_EXPIRED_TOPIC_PREFIX}${ev.provider}${ev.account ? `-${ev.account}` : ''}`,
        provider: ev.provider,
        account: ev.account,
        at: this.now(),
      };
      if (this.inFront(sub.sessionId)) this.held.push(held);
      else sends.push(this.send(held));
    }
    await Promise.all(sends);
  }

  /** Collect held items whose browser left the foreground and deferred items whose quiet/batch window ended. */
  private collectFlushDue(ready: Held[]): void {
    const now = this.now();
    const due = this.held.filter((h) => !this.inFront(h.sub.sessionId));
    if (due.length) this.held = this.held.filter((h) => !due.includes(h));
    if (due.length) {
      // What still matters: a conversation or project that needed the user and no longer does is no news now.
      const states = new Map(this.deps.list().map((c) => [c.id, c]));
      for (const h of due) {
        let valid = true;
        if (h.commandOnly || h.taskUserMessage) {
          valid = true;
        } else if (h.kind === 'adjustments') {
          valid =
            !this.deps.hasAdjustments ||
            (h.groupId !== undefined && h.version !== undefined && this.deps.hasAdjustments(h.groupId, h.version));
        } else if (h.kind === 'brief' || h.kind === 'briefError') {
          valid =
            !this.deps.hasBriefSynthesis ||
            (h.briefConvId !== undefined && h.version !== undefined && this.deps.hasBriefSynthesis(h.briefConvId, h.version, h.kind));
        } else if (h.kind === 'workspaceAsk' || h.kind === 'workspaceAskError') {
          valid =
            !this.deps.hasUnreadWorkspaceAsk ||
            (h.workspaceAskNotificationId !== undefined && this.deps.hasUnreadWorkspaceAsk(h.workspaceAskNotificationId));
        } else if (h.kind === 'auth') {
          valid = !this.deps.isAuthExpired || (h.provider !== undefined && this.deps.isAuthExpired(h.provider, h.account ?? ''));
        } else {
          valid = !isNeeds(h.kind) || needsOf(states.get(h.convId) ?? { running: false }) === h.kind;
        }
        if (valid) this.enqueueOrReady(h, ready);
      }
    }
    if (this.deferred.length) {
      const liveSubs = new Map(this.deps.push.subscriptions().map((s) => [s.endpoint, s]));
      const batchMs = this.deps.batchWindowMs ?? 0;
      const stillDeferred: Held[] = [];
      for (const d of this.deferred) {
        const liveSub = liveSubs.get(d.sub.endpoint);
        if (!liveSub) continue; // unsubscribed while deferred: drop
        if (this.inFront(liveSub.sessionId)) continue; // page came back in front; it already saw the state
        const current: Held = { ...d, sub: liveSub };
        if (
          (current.kind === 'brief' || current.kind === 'briefError') &&
          this.deps.hasBriefSynthesis &&
          (current.briefConvId === undefined ||
            current.version === undefined ||
            !this.deps.hasBriefSynthesis(current.briefConvId, current.version, current.kind))
        ) {
          continue;
        }
        if (
          (current.kind === 'workspaceAsk' || current.kind === 'workspaceAskError') &&
          this.deps.hasUnreadWorkspaceAsk &&
          (current.workspaceAskNotificationId === undefined || !this.deps.hasUnreadWorkspaceAsk(current.workspaceAskNotificationId))
        ) {
          continue;
        }
        const inQuiet = quietHoursDefers(current.kind, liveSub.prefs.quietHours, now);
        const batchReady = batchMs <= 0 || now - current.at >= batchMs;
        if (!inQuiet && batchReady) ready.push(current);
        else stillDeferred.push(current);
      }
      this.deferred = stillDeferred;
    }
  }

  /** Sends what was held for browsers whose pages are no longer in front, plus deferred alerts whose quiet/batch window ended. */
  private async flush(): Promise<void> {
    const ready: Held[] = [];
    this.collectFlushDue(ready);
    await this.deliverBatch(ready);
  }

  private send(h: Held): Promise<unknown> {
    const needs = isNeeds(h.kind);
    return this.deps.push.push(h.sub, h.payload, {
      urgency: needs ? 'high' : 'normal',
      ttl: pushTtlS(needs, this.deps.turnTimeoutMs?.()),
      topic: pushTopic(h.convId),
    });
  }
}

const isNeeds = (kind: AlertKind) => NEEDS_KINDS.includes(kind);

/** The push topic and notification tag of suggestions to explore: a newer notification replaces an older one. */
export const SUGGESTIONS_TOPIC = 'suggestions';

/** Where a notification of suggestions opens: the inbox, where each one waits for the user's answer. */
export const SUGGESTIONS_URL = '/#/inbox';

/** The text of a notification of new suggestions, in the subscriber's language: what they are about. */
export function suggestionPayload(made: readonly Suggestion[], sub: Pick<PushSubscriptionRecord, 'lang' | 'prefs'>): AlertPayload {
  return withLang(sub.lang, () => {
    const explored = made.filter((s) => s.state === 'explored').length;
    return {
      title: explored === made.length ? t().suggestions.pushExplored(made.length) : t().suggestions.pushTitle(made.length),
      body: made
        .map((s) => s.topic)
        .join('\n')
        .slice(0, 400),
      tag: `relay-${SUGGESTIONS_TOPIC}`,
      url: SUGGESTIONS_URL,
      silent: !sub.prefs.sound,
      kind: 'done',
    };
  });
}

/** The push topic prefix for a project's task adjustments: a newer proposal replaces the one before. */
export const PROJECT_ADJUSTMENTS_TOPIC_PREFIX = 'project-adjustments-';

/** The text of a notification of suggested project adjustments, in the subscriber's language. */
export function projectAdjustmentPayload(
  proposed: ProposedProjectAdjustments,
  sub: Pick<PushSubscriptionRecord, 'lang' | 'prefs'>,
): AlertPayload {
  return withLang(sub.lang, () => {
    const line = t().alert.adjustments();
    const detail = adjustmentSnippet(proposed.items);
    return {
      title: proposed.name.slice(0, 120) || 'Harness Relay',
      body: detail ? `${line}\n${detail}` : line,
      tag: projectAdjustmentTag(proposed.groupId),
      url: projectAdjustmentUrl(proposed.groupId),
      silent: !sub.prefs.sound,
      kind: 'adjustments',
    };
  });
}

/** The push topic prefix for a discovery chat's background brief synthesis: a newer outcome replaces the one before. */
export const PROJECT_BRIEF_TOPIC_PREFIX = 'project-brief-';

/** The text of a notification for a completed or failed background brief synthesis, in the subscriber's language. */
export function projectBriefPayload(ev: ProjectBriefAlertEvent, sub: Pick<PushSubscriptionRecord, 'lang' | 'prefs'>): AlertPayload {
  return withLang(sub.lang, () => {
    const line = ev.kind === 'brief' ? t().alert.brief() : t().alert.briefError();
    return {
      title: ev.groupName.slice(0, 120) || 'Harness Relay',
      body: ev.detail ? `${line}\n${ev.detail.slice(0, 200)}` : line,
      tag: projectBriefTag(ev.conversationId),
      url: projectBriefUrl(ev.conversationId),
      silent: !sub.prefs.sound,
      kind: ev.kind,
    };
  });
}

/** The push topic for global Ask-the-Lead background replies: a newer outcome replaces the one before. */
export const WORKSPACE_ASK_TOPIC = 'workspace-ask';

/** The text of a notification for a completed or failed background global Ask-the-Lead run, in the subscriber's language. */
export function workspaceAskPayload(ev: WorkspaceAskAlertEvent, sub: Pick<PushSubscriptionRecord, 'lang' | 'prefs'>): AlertPayload {
  return withLang(sub.lang, () => {
    const line = ev.kind === 'workspaceAsk' ? t().alert.workspaceAsk(ev.agent) : t().alert.workspaceAskError(ev.agent);
    return {
      title: t().alert.workspaceAskTitle,
      body: ev.detail ? `${line}\n${ev.detail.slice(0, 200)}` : line,
      tag: workspaceAskTag(),
      url: workspaceAskUrl(),
      silent: !sub.prefs.sound,
      kind: ev.kind,
    };
  });
}

/** The push topic prefix for a CLI sign-in expiry: a newer alert replaces the one before. */
export const AUTH_EXPIRED_TOPIC_PREFIX = 'auth-expired-';

/** Format the display label for a CLI provider and optional non-default account. */
export function authAccountDisplay(provider: Provider, accountLabel?: string): string {
  const cli = providerLabel(provider);
  return accountLabel ? `${cli} (${accountLabel})` : cli;
}

/** The text of a sign-in expiry push notification, in the subscriber's language, linking to Settings. */
export function authExpiredPayload(
  ev: { convTitle: string; provider: Provider; account: string; accountLabel?: string; detail?: string },
  sub: Pick<PushSubscriptionRecord, 'lang' | 'prefs'>,
): AlertPayload {
  return withLang(sub.lang, () => {
    const label = authAccountDisplay(ev.provider, ev.accountLabel);
    const line = t().alert.auth(label);
    return {
      title: ev.convTitle.slice(0, 120) || 'Harness Relay',
      body: ev.detail ? `${line}\n${ev.detail.slice(0, 200)}` : line,
      tag: authAlertTag(ev.provider, ev.account),
      url: authAlertUrl(),
      silent: !sub.prefs.sound,
      kind: 'auth',
    };
  });
}

/** Coalesced push payload for multiple non-urgent notifications delivered in a single batch (D2). */
export function batchPayload(
  items: readonly { payload: AlertPayload }[],
  sub: Pick<PushSubscriptionRecord, 'lang' | 'prefs'>,
): AlertPayload {
  return withLang(sub.lang, () => ({
    title: t().alert.batchTitle(items.length),
    body: items
      .map((i) => `${i.payload.title}: ${i.payload.body.split('\n')[0] ?? ''}`.trim())
      .join('\n')
      .slice(0, 400),
    tag: 'relay-batch',
    url: '/#/inbox',
    silent: !sub.prefs.sound,
    kind: 'done',
  }));
}

/** Push payload for a `commandOnly` schedule outcome (`news`, `changed`, `failed`) (C1). */
export function commandOnlyPayload(
  ev: { convId: string; convTitle: string; status: 'news' | 'changed' | 'failed'; commandName: string; detail?: string },
  kind: AlertKind,
  sub: Pick<PushSubscriptionRecord, 'lang' | 'prefs'>,
): AlertPayload {
  return withLang(sub.lang, () => {
    const line =
      ev.status === 'news'
        ? t().alert.commandOnlyNews(ev.commandName)
        : ev.status === 'changed'
          ? t().alert.commandOnlyChanged(ev.commandName)
          : t().alert.commandOnlyFailed(ev.commandName);
    return {
      title: ev.convTitle.slice(0, 120) || 'Harness Relay',
      body: ev.detail ? `${line}\n${ev.detail.slice(0, 200)}` : line,
      tag: alertTag(ev.convId),
      url: alertUrl(ev.convId),
      silent: !sub.prefs.sound,
      kind,
    };
  });
}

/** A test notification for one browser (Settings → Notifications → Send a test notification). */
export function testPayload(sub: Pick<PushSubscriptionRecord, 'lang' | 'prefs'>): AlertPayload {
  return withLang(sub.lang, () => ({
    title: t().alert.testTitle,
    body: t().alert.testBody,
    tag: 'relay-test',
    url: '/#/settings/notifications',
    silent: !sub.prefs.sound,
    kind: 'test',
  }));
}
