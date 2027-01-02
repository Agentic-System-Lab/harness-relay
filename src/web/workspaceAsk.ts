import type { ConversationGroup, ConversationSummary, WorkspaceAskListItem, WorkspaceAskRoute, WorkspaceAskThread } from '../shared/types';
import {
  isValidWorkspaceActionTarget,
  isValidWorkspaceProjectSection,
  isValidWorkspaceSettingsTarget,
  workspaceAskAfterDelete,
  workspaceAskMergeMessage,
  workspaceAskOpenTarget,
  workspaceAskPillUnread,
  workspaceAskRouteEffect,
} from '../shared/workspaceAsk';
import { hashFor, itemHref, settingsHref, type SettingsItem, type SettingsSection } from './route';

export interface ResolvedWorkspaceRoute {
  href?: string;
  action?: 'inbox' | 'tour';
  settingsSection?: SettingsSection;
  settingsItem?: SettingsItem;
  gone: boolean;
}

/** Browser-local map of `{ [threadId]: lastSeenUpdatedAt }` so per-thread unread dots survive reloads. */
export const WORKSPACE_ASK_SEEN_KEY = 'relay:workspace-ask-seen';
const MAX_STORED_SEEN_THREADS = 200;

/** Parses stored JSON seen timestamps safely, ignoring corrupt or non-positive entries. */
export function parseWorkspaceAskSeen(raw: string | null): Record<string, number> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** Monotonically advances the stored seen timestamp for one thread and trims oldest entries when over cap. */
export function markWorkspaceAskSeenValue(
  current: Readonly<Record<string, number>>,
  threadId: string,
  updatedAt: number,
): Record<string, number> {
  if (!threadId || !Number.isFinite(updatedAt) || updatedAt <= 0) return { ...current };
  const prev = current[threadId] ?? 0;
  if (updatedAt <= prev) return { ...current };
  const next: Record<string, number> = { ...current, [threadId]: updatedAt };
  const entries = Object.entries(next);
  if (entries.length > MAX_STORED_SEEN_THREADS) {
    entries.sort((a, b) => b[1] - a[1]);
    return Object.fromEntries(entries.slice(0, MAX_STORED_SEEN_THREADS));
  }
  return next;
}

export function readWorkspaceAskSeen(): Record<string, number> {
  try {
    return parseWorkspaceAskSeen(localStorage.getItem(WORKSPACE_ASK_SEEN_KEY));
  } catch {
    return {};
  }
}

export function writeWorkspaceAskSeen(threadId: string, updatedAt: number): Record<string, number> {
  try {
    const current = parseWorkspaceAskSeen(localStorage.getItem(WORKSPACE_ASK_SEEN_KEY));
    const next = markWorkspaceAskSeenValue(current, threadId, updatedAt);
    localStorage.setItem(WORKSPACE_ASK_SEEN_KEY, JSON.stringify(next));
    return next;
  } catch {
    return {};
  }
}

/** Picks which thread ID to open initially when opening `LeadAskPanel` (`null` means blank new-question mode). */
export function pickWorkspaceAskOpenId(threads: readonly WorkspaceAskListItem[]): string | null {
  const streaming = threads.find((th) => th.status === 'streaming');
  const target = workspaceAskOpenTarget(Boolean(streaming), threads.length > 0);
  if (target === 'streaming') return streaming?.id ?? null;
  if (target === 'latest') return threads[0]?.id ?? null;
  return null;
}

/** Picks the next thread ID to view after deleting `deletedId` (`null` returns to blank new-question mode). */
export function pickWorkspaceAskAfterDelete(threads: readonly WorkspaceAskListItem[], deletedId: string): string | null {
  const remaining = threads.filter((th) => th.id !== deletedId);
  return workspaceAskAfterDelete(remaining.length > 0) === 'next' ? (remaining[0]?.id ?? null) : null;
}

/** Whether a pill in the global Ask-the-Lead history bar should display an unread status dot. */
export function isWorkspaceAskPillUnread(
  item: Pick<WorkspaceAskListItem, 'id' | 'status' | 'updatedAt'>,
  seenByThread: Readonly<Record<string, number>>,
  openThreadId: string | null,
  baselineAt = 0,
): boolean {
  const hasTerminal = item.status === 'done' || item.status === 'error';
  const seenAt = seenByThread[item.id] ?? baselineAt;
  return workspaceAskPillUnread(hasTerminal, item.updatedAt > seenAt, openThreadId === item.id);
}

/**
 * Monotonically merges an HTTP/SSE `WorkspaceAskThread` snapshot into the current client state so a
 * slower HTTP response (from `POST /api/workspace/ask` or a `syncSignal` refresh) can never
 * overwrite newer live SSE text deltas or regress a completed/stopped/errored message back to
 * `'streaming'`.
 */
export function mergeWorkspaceAskThread(prev: WorkspaceAskThread | null | undefined, next: WorkspaceAskThread): WorkspaceAskThread {
  if (!prev) return next;
  // Switching to a different persisted thread always adopts the new thread snapshot cleanly.
  if (prev.id && next.id && prev.id !== next.id) return next;
  // Explicit clear on the server (empty thread with no messages) always wins.
  if (next.messages.length === 0) return next;
  // Ignore stale snapshots from before our latest known update (even if they hold more messages
  // from before an edit truncated later turns).
  if (next.updatedAt < prev.updatedAt) return prev;
  const prevById = new Map(prev.messages.map((m) => [m.id, m]));
  const merged = next.messages.map((m) => {
    const old = prevById.get(m.id);
    if (!old) return m;
    const choice = workspaceAskMergeMessage(old.status, m.status, old.text.length > m.text.length);
    if (choice === 'keep-prev') return old;
    if (choice === 'take-next-keep-prev-text') return { ...m, text: old.text };
    return m;
  });
  return {
    ...next,
    updatedAt: Math.max(prev.updatedAt, next.updatedAt),
    messages: merged,
  };
}

/** Builds a `WorkspaceAskListItem` summary from a loaded thread snapshot, or `null` if unsaved/empty. */
export function summaryFromWorkspaceAskThread(th: WorkspaceAskThread): WorkspaceAskListItem | null {
  if (!th.id || th.messages.length === 0) return null;
  const firstUser = th.messages.find((m) => m.role === 'user');
  const question = firstUser?.text.trim() || firstUser?.attachments?.map((a) => a.name).join(', ') || '';
  const turns = th.messages.filter((m) => m.role === 'user').length || 1;
  const lastAgent = [...th.messages].reverse().find((m) => m.role === 'agent');
  return {
    id: th.id,
    question,
    status: lastAgent?.status ?? 'done',
    turns,
    createdAt: th.createdAt ?? th.updatedAt,
    updatedAt: th.updatedAt,
  };
}

/**
 * Monotonically upserts a thread summary into the newest-first history pill list: never regresses an
 * existing newer `updatedAt` or a terminal status (`done`/`error`/`aborted`) back to `streaming` when
 * an initial HTTP POST response resolves after a faster SSE completion event.
 */
export function upsertWorkspaceAskSummary(list: readonly WorkspaceAskListItem[], th: WorkspaceAskThread): WorkspaceAskListItem[] {
  const item = summaryFromWorkspaceAskThread(th);
  if (!item) return [...list];
  const existing = list.find((x) => x.id === item.id);
  const keepExisting =
    existing !== undefined &&
    (existing.updatedAt > item.updatedAt ||
      (existing.updatedAt === item.updatedAt && existing.status !== 'streaming' && item.status === 'streaming'));
  const chosen = keepExisting ? existing : item;
  const next = list.filter((x) => x.id !== item.id);
  next.push(chosen);
  next.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
  return next;
}

/**
 * Returns true when the server's thread list summary is ahead of the currently loaded thread snapshot
 * (e.g. a fast completion arrived over SSE before POST resolved, or a non-latest thread updated during
 * an SSE reconnect).
 */
export function workspaceAskThreadNeedsResync(thread: WorkspaceAskThread | null, listItem: WorkspaceAskListItem | undefined): boolean {
  if (!listItem) return false;
  if (!thread) return true;
  if (listItem.updatedAt > thread.updatedAt) return true;
  if (listItem.status !== 'streaming' && thread.messages.some((m) => m.status === 'streaming')) return true;
  return false;
}

/**
 * Resolves a server-verified `WorkspaceAskRoute` into an in-app navigation href or modal action,
 * checking live client conversations/groups so deleted items never produce broken links.
 * Driven by the Bend-verified `workspaceAskRouteEffect()` state function (strictly read-only UI
 * navigation or modal display; never wakes any chat, automation, or project task).
 */
export function resolveWorkspaceRoute(
  route: WorkspaceAskRoute,
  live: {
    conversations: readonly Pick<ConversationSummary, 'id'>[];
    groups: readonly Pick<ConversationGroup, 'id' | 'task'>[];
  },
): ResolvedWorkspaceRoute {
  if (route.kind === 'chat' || route.kind === 'automation') {
    const exists = live.conversations.some((c) => c.id === route.target);
    if (workspaceAskRouteEffect(route.kind, exists, false) === 'gone') return { gone: true };
    return { href: hashFor({ page: 'chat', id: route.target }), gone: false };
  }
  if (route.kind === 'project') {
    const group = live.groups.find((g) => g.id === route.target && Boolean(g.task));
    if (workspaceAskRouteEffect(route.kind, Boolean(group), false) === 'gone') return { gone: true };
    if (route.section === 'adjustments') {
      return { href: hashFor({ page: 'task', id: group!.id, adjustments: true }), gone: false };
    }
    const section = route.section && isValidWorkspaceProjectSection(route.section) ? route.section : undefined;
    return { href: hashFor({ page: 'task', id: group!.id, ...(section ? { section } : {}) }), gone: false };
  }
  if (route.kind === 'settings') {
    const valid = isValidWorkspaceSettingsTarget(route.target);
    if (workspaceAskRouteEffect(route.kind, valid, false) === 'gone') return { gone: true };
    const slash = route.target.indexOf('/');
    if (slash > 0) {
      const item = route.target.slice(slash + 1) as SettingsItem;
      return { href: itemHref(item), settingsItem: item, gone: false };
    }
    const section = route.target as SettingsSection;
    return { href: settingsHref(section), settingsSection: section, gone: false };
  }
  if (route.kind === 'action') {
    const valid = isValidWorkspaceActionTarget(route.target);
    const isModal = route.target === 'inbox' || route.target === 'tour';
    const effect = workspaceAskRouteEffect(route.kind, valid, isModal);
    if (effect === 'gone') return { gone: true };
    if (effect === 'open-modal') {
      return { action: route.target as 'inbox' | 'tour', gone: false };
    }
    if (route.target === 'new') return { href: hashFor({ page: 'new' }), gone: false };
    if (route.target === 'schedule') return { href: hashFor({ page: 'schedule' }), gone: false };
    if (route.target === 'new-project') return { href: hashFor({ page: 'newProject' }), gone: false };
  }
  return { gone: true };
}
