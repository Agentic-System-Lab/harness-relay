// Long-term memory as Settings and a reply's card show it: pure, so it can be tested without a DOM.

import { providerLabel, type MemoryKind, type MemoryNote, type MemoryPartNote, type MemoryState, type MemoryView } from '../shared/types';
import type { Messages } from './locales/zh-TW';

/** Filter value for the search/browse section's scope picker (strictly separate from the Add-a-note form). */
export type MemoryScopeFilter = 'all' | 'everywhere' | `folder:${string}` | `group:${string}`;

/** Filter value for the search/browse section's kind picker (strictly separate from the Add-a-note form). */
export type MemoryKindFilter = 'all' | 'none' | MemoryKind;

/** Search and filter criteria for browsing saved long-term memory notes. */
export interface MemorySearchFilter {
  query: string;
  scope: MemoryScopeFilter;
  kind: MemoryKindFilter;
}

/** Draft state for adding a new long-term memory note (top panel). */
export interface MemoryAddDraft {
  text: string;
  cwd: string;
  kind: MemoryKind | '';
}

/** Combined isolated state for the Long-term memory panel: top Add-a-note draft vs. bottom Search/browse filters. */
export interface MemoryPanelState {
  add: MemoryAddDraft;
  search: MemorySearchFilter;
}

export type MemoryPanelAction =
  | { type: 'set-add-text'; text: string }
  | { type: 'set-add-cwd'; cwd: string }
  | { type: 'set-add-kind'; kind: MemoryKind | '' }
  | { type: 'clear-add-after-submit' }
  | { type: 'set-search-query'; query: string }
  | { type: 'set-search-scope'; scope: MemoryScopeFilter }
  | { type: 'set-search-kind'; kind: MemoryKindFilter }
  | { type: 'reset-search' };

export const DEFAULT_MEMORY_SEARCH: MemorySearchFilter = {
  query: '',
  scope: 'all',
  kind: 'all',
};

export const INITIAL_MEMORY_PANEL_STATE: MemoryPanelState = {
  add: { text: '', cwd: '', kind: '' },
  search: DEFAULT_MEMORY_SEARCH,
};

/**
 * Pure state transitions for the Long-term memory panel (`memory_ui_reduce` in `bend/features.bend`).
 * Enforces strict separation between the Add-a-note form and the Search/browse filters so changing
 * one never mutates the other.
 */
export function memoryPanelReducer(state: MemoryPanelState, action: MemoryPanelAction): MemoryPanelState {
  switch (action.type) {
    case 'set-add-text':
      return { ...state, add: { ...state.add, text: action.text } };
    case 'set-add-cwd':
      return { ...state, add: { ...state.add, cwd: action.cwd } };
    case 'set-add-kind':
      return { ...state, add: { ...state.add, kind: action.kind } };
    case 'clear-add-after-submit':
      return { ...state, add: { ...state.add, text: '', kind: '' } };
    case 'set-search-query':
      return { ...state, search: { ...state.search, query: action.query } };
    case 'set-search-scope':
      return { ...state, search: { ...state.search, scope: action.scope } };
    case 'set-search-kind':
      return { ...state, search: { ...state.search, kind: action.kind } };
    case 'reset-search':
      return { ...state, search: DEFAULT_MEMORY_SEARCH };
  }
}

/** Bilingual searchable tokens for each memory kind so text search works in both EN and zh-TW. */
const KIND_SEARCH_TOKENS: Record<MemoryKind, readonly string[]> = {
  fact: ['fact', '事實'],
  preference: ['preference', '偏好'],
  decision: ['decision', '決策'],
  temporary: ['temporary', '暫時'],
};

const KIND_NONE_SEARCH_TOKENS: readonly string[] = ['unspecified', '未指定'];

const HAS_ASCII_ALNUM = /[a-z0-9]/;

/**
 * Whether a single lowercase query word matches a synthetic metadata token (scope/kind label) without
 * causing inner-substring false positives (e.g. "spec" matching "unspecified" or "old" matching "folder").
 * - Exact token match always passes.
 * - ASCII/Latin tokens also allow prefix match once the word has at least 4 characters ("pref" -> "preference").
 * - Non-ASCII (CJK) tokens allow prefix match once the word has at least 2 characters ("所有" -> "所有對話").
 */
function matchesMetadataToken(token: string, word: string): boolean {
  if (token === word) return true;
  if (HAS_ASCII_ALNUM.test(word)) return word.length >= 4 && token.startsWith(word);
  return word.length >= 2 && token.startsWith(word);
}

/** Canonical scope key of a note, matching how Settings displays it (folder > group > everywhere). */
export function noteScopeKey(note: Pick<MemoryNote, 'cwd' | 'groupId'>): Exclude<MemoryScopeFilter, 'all'> {
  if (note.cwd) return `folder:${note.cwd}`;
  if (note.groupId) return `group:${note.groupId}`;
  return 'everywhere';
}

/** Whether a note matches the selected scope filter (`memory_ui_matches_scope` in `bend/features.bend`). */
export function matchesScopeFilter(note: Pick<MemoryNote, 'cwd' | 'groupId'>, scope: MemoryScopeFilter): boolean {
  if (scope === 'all') return true;
  return noteScopeKey(note) === scope;
}

/** Whether a note matches the selected kind filter (`memory_ui_matches_kind` in `bend/features.bend`). */
export function matchesKindFilter(note: Pick<MemoryNote, 'kind'>, kind: MemoryKindFilter): boolean {
  if (kind === 'all') return true;
  if (kind === 'none') return !note.kind;
  return note.kind === kind;
}

/** Whether any search query, scope filter, or kind filter is active (`memory_ui_has_active_filter` in `bend/features.bend`). */
export function hasActiveSearchFilters(filter: Partial<MemorySearchFilter>): boolean {
  return (
    Boolean(filter.query?.trim()) ||
    (filter.scope !== undefined && filter.scope !== 'all') ||
    (filter.kind !== undefined && filter.kind !== 'all')
  );
}

/** Which empty message to show when `shownNotes()` returns no notes (`memory_ui_empty_kind` in `bend/features.bend`). */
export function memoryEmptyKind(filter: Partial<MemorySearchFilter>): 'no-match' | 'empty' {
  return hasActiveSearchFilters(filter) ? 'no-match' : 'empty';
}

/** Synthetic bilingual scope and kind label tokens for a note (matched by exact/prefix rules). */
export function noteMetadataTokens(note: Pick<MemoryNote, 'cwd' | 'groupId' | 'kind'>): string[] {
  const tokens: string[] = [];
  if (note.cwd) tokens.push('folder', '資料夾');
  else if (note.groupId) tokens.push('project', 'group', '專案群組');
  else tokens.push('everywhere', 'every', 'conversation', '所有對話');
  if (note.kind) tokens.push(...KIND_SEARCH_TOKENS[note.kind]);
  else tokens.push(...KIND_NONE_SEARCH_TOKENS);
  return tokens;
}

/**
 * Whether a note matches every space-separated word of `query` (case-insensitive): each word may match
 * either as a substring of the note's own fields (`text`, `id`, `cwd`, `groupId`) or via exact/prefix
 * match against its bilingual scope/kind metadata tokens.
 */
export function matchesMemoryQuery(note: Pick<MemoryNote, 'text' | 'id' | 'cwd' | 'groupId' | 'kind'>, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const contentHay = `${note.text}\n${note.cwd ?? ''}\n${note.groupId ?? ''}\n${note.id}`.toLowerCase();
  const metaTokens = noteMetadataTokens(note);
  return words.every((w) => contentHay.includes(w) || metaTokens.some((tok) => matchesMetadataToken(tok, w)));
}

/** How many notes are in each state. */
export function memoryCounts(notes: readonly MemoryNote[]): Record<MemoryState, number> {
  const out: Record<MemoryState, number> = { active: 0, pending: 0, archived: 0 };
  for (const n of notes) out[n.state]++;
  return out;
}

/**
 * Whether Settings → Members → Lead member → Long-term memory shows more than its explanation and its switch: while
 * it is on (the default), or while notes are kept (to look through, change or delete with it off). Turned off with
 * none, it is only its switch, to turn on again.
 */
export function memoryManaged(view: Pick<MemoryView, 'settings' | 'notes'>): boolean {
  return view.settings.enabled || view.notes.length > 0;
}

/** The list Settings opens on: the notes waiting for the user when there are any, else those in use. */
export function firstFilter(counts: Record<MemoryState, number>): MemoryState {
  return counts.pending ? 'pending' : 'active';
}

/**
 * The notes of one state matching the search criteria (scope filter, kind filter, and every word of `query`
 * matched case-insensitively across text, scope, kind, and id), in the order given.
 */
export function shownNotes(
  notes: readonly MemoryNote[],
  state: MemoryState,
  queryOrFilter: string | Partial<MemorySearchFilter>,
): MemoryNote[] {
  const filter: MemorySearchFilter =
    typeof queryOrFilter === 'string'
      ? { query: queryOrFilter, scope: 'all', kind: 'all' }
      : {
          query: queryOrFilter.query ?? '',
          scope: queryOrFilter.scope ?? 'all',
          kind: queryOrFilter.kind ?? 'all',
        };
  return notes.filter((n) => {
    if (n.state !== state) return false;
    if (!matchesScopeFilter(n, filter.scope)) return false;
    if (!matchesKindFilter(n, filter.kind)) return false;
    return matchesMemoryQuery(n, filter.query);
  });
}

/** A folder's last name ("/work/app" → "app"), for a short label; the whole path goes in its title. */
export function folderName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** The folders a note can be made to hold in: those notes hold in and those given (the working directories), each once, sorted. */
export function folderOptions(notes: readonly MemoryNote[], folders: readonly string[]): string[] {
  return [...new Set([...folders, ...notes.flatMap((n) => (n.cwd ? [n.cwd] : []))])].sort((a, b) => a.localeCompare(b));
}

/** Distinct project-group ids referenced by notes (without a folder `cwd`), each once, sorted. */
export function groupOptions(notes: readonly MemoryNote[]): string[] {
  return [...new Set(notes.flatMap((n) => (!n.cwd && n.groupId ? [n.groupId] : [])))].sort((a, b) => a.localeCompare(b));
}

/** Who wrote a note, or last changed it. */
export function authorText(t: Messages, n: Pick<MemoryNote, 'author'>): string {
  const a = n.author;
  if (a.kind === 'user') return t.longTerm.you;
  if (a.kind === 'lead') return t.longTerm.lead;
  return t.longTerm.agent(a.name, providerLabel(a.provider));
}

/** The note that took this one's place (a correction the user kept, or a merge), if one did. */
export function replacedBy(notes: readonly MemoryNote[], id: string): string | undefined {
  return notes.find((n) => n.state !== 'archived' && n.replaces?.includes(id))?.id;
}

/**
 * What Settings says of tidying: that the lead agent is at it, or how the last tidying went (with its
 * summary), then how many notes changed since; '' when there is nothing to say.
 */
export function tidyStatus(
  t: Messages,
  view: Pick<MemoryView, 'tidying' | 'lastTidy' | 'changedSinceTidy'>,
  when: (ms: number) => string,
): string {
  const m = t.longTerm;
  if (view.tidying) return m.tidying;
  const last = view.lastTidy;
  const parts = last?.error
    ? [m.lastTidyFailed(when(last.at), last.error)]
    : last
      ? [m.lastTidy(when(last.at), last.changes), ...(last.summary ? [last.summary] : [])]
      : [];
  if (view.changedSinceTidy > 0) parts.push(m.changedSince(view.changedSinceTidy));
  return parts.join(' · ');
}

/**
 * What a reply's card shows of one of its notes: whether it says where the note stands (not for one the
 * reply set aside: that entry says what the reply did, and the card of the reply that saved the note
 * follows it), and which buttons it has.
 */
export function cardEntry(n: MemoryPartNote): { status: boolean; action: 'keep' | 'archive' | 'restore' | 'none' } {
  if (n.status === 'skipped') return { status: true, action: 'none' };
  if (n.op === 'forgotten' || !n.id) return { status: false, action: 'none' };
  if (n.status === 'pending') return { status: true, action: 'keep' };
  if (n.status === 'active') return { status: true, action: 'archive' };
  if (n.status === 'archived') return { status: true, action: 'restore' };
  return { status: true, action: 'none' };
}
