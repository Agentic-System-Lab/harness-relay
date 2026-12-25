import type { ConversationGroup, ConversationSummary, WorkspaceAskRoute, WorkspaceAskThread } from '../shared/types';
import {
  isValidWorkspaceActionTarget,
  isValidWorkspaceProjectSection,
  isValidWorkspaceSettingsTarget,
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

/**
 * Monotonically merges an HTTP `WorkspaceAskThread` snapshot into the current client state so a
 * slower HTTP response (from `POST /api/workspace/ask` or a `syncSignal` refresh) can never
 * overwrite newer live SSE text deltas or regress a completed/stopped/errored message back to
 * `'streaming'`.
 */
export function mergeWorkspaceAskThread(prev: WorkspaceAskThread | undefined, next: WorkspaceAskThread): WorkspaceAskThread {
  if (!prev) return next;
  // Explicit clear on the server (empty thread with no messages) always wins.
  if (next.messages.length === 0) return next;
  // Ignore clearly stale snapshots from before our latest known update unless they bring new messages.
  if (next.updatedAt < prev.updatedAt && next.messages.length <= prev.messages.length) return prev;
  const prevById = new Map(prev.messages.map((m) => [m.id, m]));
  const merged = next.messages.map((m) => {
    const old = prevById.get(m.id);
    if (!old) return m;
    // Never regress a terminal message back to streaming.
    if (old.status !== 'streaming' && m.status === 'streaming') return old;
    // Never shorten live streamed text for the same streaming message.
    if (old.status === 'streaming' && m.status === 'streaming' && old.text.length > m.text.length) {
      return { ...m, text: old.text };
    }
    return m;
  });
  return {
    ...next,
    updatedAt: Math.max(prev.updatedAt, next.updatedAt),
    messages: merged,
  };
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
