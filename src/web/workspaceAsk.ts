import type {
  ConversationGroup,
  ConversationSummary,
  WorkspaceAskHistoryEntry,
  WorkspaceAskReply,
  WorkspaceAskRoute,
} from '../shared/types';
import { WORKSPACE_ASK_LIMITS } from '../shared/types';
import {
  isValidWorkspaceActionTarget,
  isValidWorkspaceProjectSection,
  isValidWorkspaceSettingsTarget,
  workspaceAskRouteEffect,
} from '../shared/workspaceAsk';
import { hashFor, itemHref, settingsHref, type SettingsItem, type SettingsSection } from './route';

export interface WorkspaceAskEntry extends WorkspaceAskReply {
  id: string;
}

export interface ResolvedWorkspaceRoute {
  href?: string;
  action?: 'inbox' | 'tour';
  settingsSection?: SettingsSection;
  settingsItem?: SettingsItem;
  gone: boolean;
}

/** Converts kept Q&A entries into the bounded history payload sent with follow-up questions. */
export function toWorkspaceAskHistory(entries: readonly WorkspaceAskEntry[]): WorkspaceAskHistoryEntry[] {
  return entries.slice(-WORKSPACE_ASK_LIMITS.maxHistory).map((e) => ({
    question: e.question,
    answer: e.answer,
  }));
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
