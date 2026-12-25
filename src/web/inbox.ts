// The notification inbox in the page: the bell beside the sidebar's collapse button (and beside the
// expand button, on its right, while the sidebar is collapsed), its unread count, and the dialog it opens
// (components/InboxDialog.tsx). The server keeps the notifications (src/server/inbox.ts); this module
// holds the page's pure decisions, tested in test/inbox-web.test.ts.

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
    a.newest === b.newest &&
    Boolean(a.workspaceAskRunning) === Boolean(b.workspaceAskRunning) &&
    a.suggestions?.unread === b.suggestions?.unread &&
    a.suggestions?.newest === b.suggestions?.newest &&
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
