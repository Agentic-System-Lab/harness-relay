// Suggestions to explore as Settings (the lead member's card) and the inbox show them (components/SuggestionsSection.tsx,
// components/SuggestionCard.tsx): pure, so it can be tested without a DOM. The server finds and keeps them
// (src/server/suggestions.ts).

import {
  providerLabel,
  type InboxSummary,
  type OutsideFolder,
  type Suggestion,
  type SuggestionSource,
  type SuggestionState,
  type SuggestionsView,
} from '../shared/types';
import { inboxCounts } from './inbox';
import type { Messages } from './locales/zh-TW';
import { folderName } from './memory';

/** The event the inbox sends when the user answered a suggestion there: Settings, open behind it, reads its list again. */
export const SUGGESTIONS_CHANGED = 'relay:suggestions-changed';

/**
 * The places outside sessions are read from, as Settings shows them: those on this computer, each with its CLI's
 * name, and the names of the CLIs with none here (once each, in the order given).
 */
export function outsidePlaces(folders: readonly OutsideFolder[]): { found: { cli: string; path: string }[]; missing: string[] } {
  const found = folders.filter((f) => f.found).map((f) => ({ cli: providerLabel(f.cli), path: f.path }));
  const here = new Set(folders.filter((f) => f.found).map((f) => f.cli));
  const missing = [...new Set(folders.filter((f) => !here.has(f.cli)).map((f) => providerLabel(f.cli)))];
  return { found, missing };
}

/** How many suggestions are in each state. */
export function suggestionCounts(list: readonly Suggestion[]): Record<SuggestionState, number> {
  const out: Record<SuggestionState, number> = { waiting: 0, explored: 0, declined: 0 };
  for (const s of list) out[s.state]++;
  return out;
}

/** The list Settings opens on: the waiting ones when there are any, else those explored. */
export function firstSuggestionFilter(counts: Record<SuggestionState, number>): SuggestionState {
  if (counts.waiting) return 'waiting';
  return counts.explored || !counts.declined ? 'explored' : 'declined';
}

/** The suggestions of one state, in the order given. */
export function suggestionsIn(list: readonly Suggestion[], state: SuggestionState): Suggestion[] {
  return list.filter((s) => s.state === state);
}

/**
 * Whether Settings shows more than the part's explanation and its switch: while it is on (the default), or while
 * suggestions are kept (to look through or forget with it off).
 */
export function suggestionsManaged(view: Pick<SuggestionsView, 'settings' | 'suggestions'>): boolean {
  return view.settings.enabled || view.suggestions.length > 0;
}

/** Where a suggestion came from, as one short label each: a chat by its title now, an outside session by its CLI and folder. */
export function sourceLabels(t: Messages, sources: readonly SuggestionSource[], chats: Readonly<Record<string, string>> = {}): string[] {
  const m = t.suggestions;
  return sources.map((s) =>
    s.kind === 'chat'
      ? m.sourceChat(chats[s.conversationId] ?? s.title)
      : m.sourceOutside(providerLabel(s.cli), s.project ? folderName(s.project) : ''),
  );
}

/** What a suggestion's state is called: an exploration the user did not ask for says so. */
export function stateLabel(t: Messages, s: Pick<Suggestion, 'state' | 'auto'>): string {
  const m = t.suggestions.state;
  if (s.state === 'explored' && s.auto) return m.auto;
  return m[s.state];
}

/** What a suggestion's card offers: Explore and Not interested while it waits (or its chat is gone); its chat once explored; Forget once answered. */
export function cardActions(
  s: Pick<Suggestion, 'state' | 'conversationId'>,
  chats: Readonly<Record<string, string>>,
): { explore: boolean; decline: boolean; open: boolean; gone: boolean; forget: boolean } {
  const chat = s.conversationId !== undefined && s.conversationId in chats;
  const gone = s.state === 'explored' && s.conversationId !== undefined && !chat;
  return {
    // Explored, its chat since deleted: it may be explored again.
    explore: s.state !== 'explored' || gone,
    decline: s.state !== 'declined',
    open: s.state === 'explored' && chat,
    gone,
    forget: s.state !== 'waiting',
  };
}

/** What Settings says of the passes: that one is under way, how the last went, or that none ran yet. */
export function passStatus(t: Messages, view: Pick<SuggestionsView, 'looking' | 'lastPass'>, when: (ms: number) => string): string {
  const m = t.suggestions;
  if (view.looking) return m.looking;
  const last = view.lastPass;
  if (!last) return m.never;
  if (last.error) return m.lastPassFailed(when(last.at), last.error);
  if (last.quiet) return m.lastPassQuiet(when(last.at));
  return m.lastPass(when(last.at), last.made, last.chats, last.outside);
}

/** The bell's total count: exact sum of Needs attention, unread Notifications, active Suggestions, and waiting proactive items. */
export function inboxCount(
  summary: Pick<InboxSummary, 'unread' | 'attentionCount' | 'suggestions' | 'suggestionsCount' | 'proactive'>,
): number {
  return inboxCounts(summary).total;
}

/** The suggestions the inbox shows that it has not marked seen yet. */
export function unseenIds(list: readonly Pick<Suggestion, 'id' | 'read'>[]): string[] {
  return list.filter((s) => !s.read).map((s) => s.id);
}
