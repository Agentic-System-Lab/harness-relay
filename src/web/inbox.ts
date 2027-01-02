// The notification inbox in the page: the bell beside the sidebar's collapse button (and beside the
// expand button, on its right, while the sidebar is collapsed), its unread count, and the dialog it opens
// (components/InboxDialog.tsx). The server keeps the notifications (src/server/inbox.ts); this module
// holds the page's pure decisions, tested in test/inbox-web.test.ts.

import type { AttentionItem } from '../shared/attention';
import { NEEDS_KINDS } from '../shared/notify';
import type {
  ActiveBriefSynthesis,
  AlertKind,
  InboxItem,
  InboxProjectAdjustment,
  InboxProjectBrief,
  InboxReadRequest,
  InboxSummary,
  InboxWorkspaceAsk,
} from '../shared/types';
import { LEAD_ASK_HASH } from './alerts';
import type { Messages } from './i18n';
import { hashFor, type Route } from './route';

/** Before the first summary comes: nothing unread. */
export const EMPTY_INBOX: InboxSummary = { unread: 0, unreadIn: [] };

/** The most the bell's badge counts; above it, "99+". */
export const BADGE_MAX = 99;

/** Per-tab breakdown behind the notification bell, matching the three tabs of InboxDialog. */
export interface InboxCounts {
  /** Tab 1 (Needs attention): unresolved items awaiting the user's action. */
  attention: number;
  /** Tab 2 (Notifications): unread notifications. */
  notifications: number;
  /** Tab 3 (Suggestions): active suggestions currently in the inbox. */
  suggestions: number;
  /** Subset of `suggestions` not yet viewed on the Suggestions tab. */
  unseenSuggestions: number;
  /** Exact sum of the three tabs (`attention + notifications + suggestions`). */
  total: number;
}

/** Visual priority tier of the bell badge (highest-priority non-zero category wins). */
export type InboxBellTone = 'none' | 'attention' | 'unread' | 'suggestions' | 'idle';

/** Mobile menu-button dot tone: urgent attention (amber), unread notifications (red), unseen suggestions (info), or none. */
export type MobileMenuDotTone = 'none' | 'warn' | 'unread' | 'info';

const clampCount = (n: number | undefined): number => (n !== undefined && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

/**
 * Exact per-tab counts and their sum for the notification bell:
 * `total === attention + notifications + suggestions`.
 * Uses `suggestionsCount` when present, falling back to `suggestions.unread` (and always `>= unseenSuggestions`).
 */
export function inboxCounts(
  summary: Pick<InboxSummary, 'unread' | 'attentionCount' | 'suggestions' | 'suggestionsCount' | 'proactive'>,
): InboxCounts {
  const attention = clampCount(summary.attentionCount);
  const notifications = clampCount(summary.unread);
  const proactiveUnread = clampCount(summary.proactive?.unread);
  const unseenSuggestions = clampCount(summary.suggestions?.unread) + proactiveUnread;
  const suggestions = Math.max(clampCount(summary.suggestionsCount), clampCount(summary.suggestions?.unread)) + proactiveUnread;
  return {
    attention,
    notifications,
    suggestions,
    unseenSuggestions,
    total: attention + notifications + suggestions,
  };
}

/**
 * Bell badge visual urgency tier:
 * 1. `attention` (amber) when any Needs-attention item is open
 * 2. `unread` (red) when unread notifications exist
 * 3. `suggestions` (info blue) when unseen suggestions exist
 * 4. `idle` (calm neutral) when only already-seen waiting suggestions remain
 * 5. `none` when all three tabs are empty
 * Mirrors `inbox_bell_tone` in `bend/features.bend`.
 */
export function inboxBellTone(
  counts: Pick<InboxCounts, 'attention' | 'notifications' | 'suggestions' | 'unseenSuggestions'>,
): InboxBellTone {
  if (counts.attention > 0) return 'attention';
  if (counts.notifications > 0) return 'unread';
  if (counts.unseenSuggestions > 0) return 'suggestions';
  if (counts.suggestions > 0) return 'idle';
  return 'none';
}

/**
 * Mobile menu button dot tone: pending decisions or Needs-attention items show amber (`warn`),
 * unread notifications show red (`unread`), unseen suggestions show blue (`info`), and already-seen
 * waiting suggestions stay quiet (`none`) so mobile stays calm.
 * Mirrors `mobile_menu_dot_tone` in `bend/features.bend`.
 */
export function mobileMenuDotTone(
  deciding: number,
  counts: Pick<InboxCounts, 'attention' | 'notifications' | 'unseenSuggestions'>,
): MobileMenuDotTone {
  if (deciding > 0 || counts.attention > 0) return 'warn';
  if (counts.notifications > 0) return 'unread';
  if (counts.unseenSuggestions > 0) return 'info';
  return 'none';
}

/** The bell's badge: none at zero, the count up to `BADGE_MAX`, then `99+`. */
export function badgeText(unread: number): string {
  if (!(unread > 0)) return '';
  return unread > BADGE_MAX ? `${BADGE_MAX}+` : String(Math.floor(unread));
}

const sameStrings = (a: readonly string[] | undefined, b: readonly string[] | undefined) => {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((id, i) => right[i] === id);
};

const sameAdjustments = (a: readonly InboxProjectAdjustment[] | undefined, b: readonly InboxProjectAdjustment[] | undefined) => {
  const left = a ?? [];
  const right = b ?? [];
  return (
    left.length === right.length &&
    left.every((item, i) => {
      const other = right[i];
      return (
        other !== undefined &&
        item.id === other.id &&
        item.groupId === other.groupId &&
        item.title === other.title &&
        item.text === other.text
      );
    })
  );
};

const sameBriefs = (a: readonly InboxProjectBrief[] | undefined, b: readonly InboxProjectBrief[] | undefined) => {
  const left = a ?? [];
  const right = b ?? [];
  return (
    left.length === right.length &&
    left.every((item, i) => {
      const other = right[i];
      return (
        other !== undefined &&
        item.id === other.id &&
        item.conversationId === other.conversationId &&
        item.groupId === other.groupId &&
        item.title === other.title &&
        item.kind === other.kind &&
        item.text === other.text
      );
    })
  );
};

const sameSynthesizing = (a: readonly ActiveBriefSynthesis[] | undefined, b: readonly ActiveBriefSynthesis[] | undefined) => {
  const left = a ?? [];
  const right = b ?? [];
  return (
    left.length === right.length &&
    left.every((item, i) => {
      const other = right[i];
      return (
        other !== undefined &&
        item.version === other.version &&
        item.conversationId === other.conversationId &&
        item.groupId === other.groupId &&
        item.title === other.title
      );
    })
  );
};

const sameWorkspaceAsks = (a: readonly InboxWorkspaceAsk[] | undefined, b: readonly InboxWorkspaceAsk[] | undefined) => {
  const left = a ?? [];
  const right = b ?? [];
  return (
    left.length === right.length &&
    left.every((item, i) => {
      const other = right[i];
      return (
        other !== undefined && item.id === other.id && item.kind === other.kind && item.agent === other.agent && item.text === other.text
      );
    })
  );
};

/** Whether two summaries say the same (a poll that changed nothing keeps the page as it is). */
export function sameSummary(a: InboxSummary, b: InboxSummary): boolean {
  return (
    a.unread === b.unread &&
    (a.attentionCount ?? 0) === (b.attentionCount ?? 0) &&
    (a.suggestionsCount ?? 0) === (b.suggestionsCount ?? 0) &&
    a.newest === b.newest &&
    Boolean(a.workspaceAskRunning) === Boolean(b.workspaceAskRunning) &&
    a.suggestions?.unread === b.suggestions?.unread &&
    a.suggestions?.newest === b.suggestions?.newest &&
    a.proactive?.unread === b.proactive?.unread &&
    a.proactive?.newest === b.proactive?.newest &&
    sameStrings(a.unreadIn, b.unreadIn) &&
    sameStrings(a.unreadProjects, b.unreadProjects) &&
    sameAdjustments(a.projectAdjustments, b.projectAdjustments) &&
    sameBriefs(a.projectBriefs, b.projectBriefs) &&
    sameSynthesizing(a.briefSynthesizing, b.briefSynthesizing) &&
    sameWorkspaceAsks(a.workspaceAsks, b.workspaceAsks)
  );
}

/** A notification target on screen whose unread items should be marked read. */
export type ReadViewTarget = { conversationId: string } | { groupId: string };

/** Unique key for an in-flight read-on-view request so chat and project IDs never collide. */
export const readViewKey = (target: ReadViewTarget): string =>
  'conversationId' in target ? `chat:${target.conversationId}` : `project:${target.groupId}`;

/**
 * The chat or project whose notifications are read now: on screen while it has unread ones and
 * the user can see it (the page in front and its window focused, as the alerts count it). Undefined
 * otherwise, also while a mark for it is still on its way (`marking`).
 */
export function readOnView(
  route: Route,
  summary: InboxSummary,
  page: { visible: boolean; focused: boolean },
  marking?: string,
): ReadViewTarget | undefined {
  if (!page.visible || !page.focused) return undefined;
  if (route.page === 'chat') {
    const target: ReadViewTarget = { conversationId: route.id };
    if (marking === readViewKey(target) || !summary.unreadIn.includes(route.id)) return undefined;
    return target;
  }
  if (route.page === 'task') {
    const target: ReadViewTarget = { groupId: route.id };
    if (marking === readViewKey(target) || !summary.unreadProjects?.includes(route.id)) return undefined;
    return target;
  }
  return undefined;
}

/** Where clicking a notification in the inbox opens: Ask Lead side panel, Settings for auth expiry, its project's adjustments, its brief dialog, or its chat. */
export function inboxHref(item: Pick<InboxItem, 'conversationId' | 'groupId'> & { kind?: AlertKind }): string {
  if (item.kind === 'workspaceAsk' || item.kind === 'workspaceAskError') return LEAD_ASK_HASH;
  if (item.kind === 'auth') return hashFor({ page: 'settings', section: 'members' });
  if ((item.kind === 'brief' || item.kind === 'briefError') && item.conversationId) {
    return hashFor({ page: 'chat', id: item.conversationId, brief: true });
  }
  if (item.groupId) return hashFor({ page: 'task', id: item.groupId, adjustments: true });
  return hashFor({ page: 'chat', id: item.conversationId ?? '' });
}

/** The `POST /api/notifications/read` payload for opening one inbox item. */
export function readPayloadFor(item: Pick<InboxItem, 'id' | 'conversationId' | 'groupId'> & { kind?: AlertKind }): InboxReadRequest {
  if (item.kind === 'workspaceAsk' || item.kind === 'workspaceAskError') return { workspaceAsk: true };
  if (item.kind === 'auth') return { ids: [item.id] };
  if (item.groupId) return { groupId: item.groupId };
  if (item.conversationId) return { conversationId: item.conversationId };
  return { ids: [item.id] };
}

/** What a notification says happened, in the page's language ("Claude finished replying"). */
export function inboxLine(item: Pick<InboxItem, 'kind' | 'agent'>, m: Messages['notifications']): string {
  return m.alert[item.kind](item.agent);
}

/** How a notification is marked: the team needs the user, a reply/synthesis ended with an error, or a reply is done. */
export function inboxTone(kind: AlertKind): 'needs' | 'error' | 'done' {
  if (NEEDS_KINDS.includes(kind)) return 'needs';
  return kind === 'error' || kind === 'briefError' || kind === 'workspaceAskError' ? 'error' : 'done';
}

/** The list with these marked read, as the server will have it (shown before its answer). */
export function markedRead(
  items: InboxItem[],
  which: { ids?: string[]; conversationId?: string; groupId?: string; workspaceAsk?: true; all?: boolean },
): InboxItem[] {
  const hit = (i: InboxItem) =>
    which.all ||
    which.ids?.includes(i.id) ||
    (which.workspaceAsk === true && (i.kind === 'workspaceAsk' || i.kind === 'workspaceAskError')) ||
    (which.conversationId !== undefined && i.conversationId === which.conversationId) ||
    (which.groupId !== undefined && i.groupId === which.groupId);
  return items.map((i) => (!i.read && hit(i) ? { ...i, read: true } : i));
}

/** The notification inbox's top-level category tabs, kept in a single horizontally scrollable row. */
export const INBOX_TABS = ['attention', 'notifications', 'suggestions'] as const;
export type InboxTab = (typeof INBOX_TABS)[number];

/**
 * Initial active tab when the notification inbox opens before the user picks one manually:
 * Needs attention first when present, then unread Notifications, then active Suggestions to explore,
 * then read-only Notifications history, falling back to Needs attention when all three are empty.
 * Mirrors `default_inbox_tab` in `bend/features.bend`.
 */
export function defaultInboxTab(counts: {
  notifications: number;
  attention: number;
  suggestions: number;
  readNotifications?: number;
}): InboxTab {
  if (counts.attention > 0) return 'attention';
  if (counts.notifications > 0) return 'notifications';
  if (counts.suggestions > 0) return 'suggestions';
  if ((counts.readNotifications ?? 0) > 0) return 'notifications';
  return 'attention';
}

/**
 * Whether the inbox footer actions ("Clear all" and "Mark all as read") apply to the active tab:
 * shown ONLY on the Notifications tab, hidden on Needs attention and Suggestions.
 * Mirrors `inbox_shows_notification_actions` in `bend/features.bend`.
 */
export function inboxShowsNotificationActions(tab: InboxTab): boolean {
  return tab === 'notifications';
}

/**
 * Whether opening/viewing the inbox should mark unseen suggestions as seen:
 * ONLY once the initial active tab has settled AND the user is actually viewing the Suggestions tab
 * (never when the dialog opens onto Needs attention or Notifications).
 * Mirrors `inbox_marks_suggestions_read` in `bend/features.bend`.
 */
export function shouldMarkSuggestionsRead(tabReady: boolean, activeTab: InboxTab, unseenCount: number): boolean {
  return tabReady && activeTab === 'suggestions' && unseenCount > 0;
}

/** Keyboard roving-tab navigation across `INBOX_TABS` (`ArrowLeft`, `ArrowRight`, `Home`, `End`). */
export function nextInboxTab(current: InboxTab, key: 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End'): InboxTab {
  if (key === 'Home') return INBOX_TABS[0];
  if (key === 'End') return INBOX_TABS[INBOX_TABS.length - 1]!;
  const idx = INBOX_TABS.indexOf(current);
  const step = key === 'ArrowRight' ? 1 : -1;
  return INBOX_TABS[(idx + step + INBOX_TABS.length) % INBOX_TABS.length]!;
}

/**
 * Where clicking a Needs-attention item in the notification inbox opens:
 * - `to-user`: ALWAYS the project's For me to handle section (`#/task/<groupId>/pending/<seq>`) so the user sees
 *   and handles the highlighted item in place, even when `ref.conversationId` names the source task.
 * - `ledger-review`: ALWAYS the project's For me to handle section (`#/task/<groupId>/pending/ledger/<entryId>`)
 *   so the user sees and approves or removes the highlighted pending ledger entry in place.
 * - `adjustments`: the project's adjustments panel (`#/task/<groupId>/adjustments`).
 * - `brief`: the discovery chat's brief dialog (`#/c/<conversationId>/brief`).
 * - Otherwise its conversation, its project page, or Settings → Lead member.
 * Mirrors `attention_target` in `bend/projects.bend`.
 */
export function attentionHref(item: Pick<AttentionItem, 'kind' | 'ref'>): string {
  if (item.kind === 'to-user' && item.ref.groupId) {
    return hashFor({
      page: 'task',
      id: item.ref.groupId,
      section: 'pending',
      ...(item.ref.taskSeq !== undefined ? { pendingSeq: item.ref.taskSeq } : {}),
    });
  }
  if (item.kind === 'ledger-review' && item.ref.groupId) {
    return hashFor({
      page: 'task',
      id: item.ref.groupId,
      section: 'pending',
      ...(item.ref.ledgerEntryId ? { pendingLedgerId: item.ref.ledgerEntryId } : {}),
    });
  }
  if (item.kind === 'adjustments' && item.ref.groupId) {
    return hashFor({ page: 'task', id: item.ref.groupId, adjustments: true });
  }
  if (item.kind === 'brief' && item.ref.conversationId) {
    return hashFor({ page: 'chat', id: item.ref.conversationId, brief: true });
  }
  if (item.kind === 'skill-review') return '#/settings/lead';
  if (item.ref.conversationId) return hashFor({ page: 'chat', id: item.ref.conversationId });
  if (item.ref.groupId) return hashFor({ page: 'task', id: item.ref.groupId });
  return '#/settings/lead';
}
