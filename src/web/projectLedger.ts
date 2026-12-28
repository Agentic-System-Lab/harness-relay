// Project working state ledger UI state, search, and category filtering: pure, so it can be tested without a DOM.

import type { LedgerCategory, ProjectLedgerEntry } from '../shared/types';

/** Filter value for the project ledger's category filter (strictly separate from the Add-entry category). */
export type LedgerCategoryFilter = 'all' | LedgerCategory;

/** Search and category filter criteria for browsing project working state ledger entries. */
export interface LedgerSearchFilter {
  query: string;
  category: LedgerCategoryFilter;
}

/** Draft state for adding a new project working state ledger entry. */
export interface LedgerAddDraft {
  text: string;
  category: LedgerCategory;
}

/** Combined isolated state for the Project working state ledger card: Add-entry draft vs. Search/filter controls. */
export interface LedgerPanelState {
  add: LedgerAddDraft;
  search: LedgerSearchFilter;
}

export type LedgerPanelAction =
  | { type: 'set-add-text'; text: string }
  | { type: 'set-add-category'; category: LedgerCategory }
  | { type: 'clear-add-after-submit' }
  | { type: 'set-search-query'; query: string }
  | { type: 'set-search-category'; category: LedgerCategoryFilter }
  | { type: 'reset-search' }
  | { type: 'reset-all' };

export const DEFAULT_LEDGER_SEARCH: LedgerSearchFilter = {
  query: '',
  category: 'all',
};

export const INITIAL_LEDGER_PANEL_STATE: LedgerPanelState = {
  add: { text: '', category: 'constraint' },
  search: DEFAULT_LEDGER_SEARCH,
};

/**
 * Pure state transitions for the Project working state ledger card (`ledger_ui_reduce` in `bend/features.bend`).
 * Enforces strict separation between the Add-entry form and the Search/filter controls so changing one never
 * mutates the other.
 */
export function ledgerPanelReducer(state: LedgerPanelState, action: LedgerPanelAction): LedgerPanelState {
  switch (action.type) {
    case 'set-add-text':
      return { ...state, add: { ...state.add, text: action.text } };
    case 'set-add-category':
      return { ...state, add: { ...state.add, category: action.category } };
    case 'clear-add-after-submit':
      return { ...state, add: { ...state.add, text: '' } };
    case 'set-search-query':
      return { ...state, search: { ...state.search, query: action.query } };
    case 'set-search-category':
      return { ...state, search: { ...state.search, category: action.category } };
    case 'reset-search':
      return { ...state, search: DEFAULT_LEDGER_SEARCH };
    case 'reset-all':
      return INITIAL_LEDGER_PANEL_STATE;
  }
}

/** Bilingual searchable tokens for each ledger category so text search works in both EN and zh-TW. */
const CATEGORY_SEARCH_TOKENS: Record<LedgerCategory, readonly string[]> = {
  constraint: ['constraint', 'constraints', '約束'],
  decision: ['decision', 'decisions', '決策'],
  open_question: ['open_question', 'open', 'question', 'questions', '待答', '待答問題'],
  correction: ['correction', 'corrections', '糾正'],
};

const STATE_SEARCH_TOKENS: Record<ProjectLedgerEntry['state'], readonly string[]> = {
  active: ['active', '使用中', '已啟用'],
  pending: ['pending', '待確認'],
  archived: ['archived', '已擱置'],
};

const HAS_ASCII_ALNUM = /[a-z0-9]/;

/**
 * Whether a single lowercase query word matches a synthetic metadata token (category/state label) without
 * causing inner-substring false positives (e.g. "ion" matching "decision").
 * - Exact token match always passes.
 * - ASCII/Latin tokens allow prefix match once the word has at least 4 characters ("cons" -> "constraint").
 * - Non-ASCII (CJK) tokens allow prefix match once the word has at least 2 characters ("待答" -> "待答問題").
 */
function matchesMetadataToken(token: string, word: string): boolean {
  if (token === word) return true;
  if (HAS_ASCII_ALNUM.test(word)) return word.length >= 4 && token.startsWith(word);
  return word.length >= 2 && token.startsWith(word);
}

/** Whether a ledger entry matches the selected category filter (`ledger_ui_matches_category` in `bend/features.bend`). */
export function matchesLedgerCategory(entry: Pick<ProjectLedgerEntry, 'category'>, category: LedgerCategoryFilter): boolean {
  if (category === 'all') return true;
  return entry.category === category;
}

/** Whether any search query or category filter is active (`ledger_ui_has_active_filter` in `bend/features.bend`). */
export function hasActiveLedgerFilters(filter: Partial<LedgerSearchFilter>): boolean {
  return Boolean(filter.query?.trim()) || (filter.category !== undefined && filter.category !== 'all');
}

/** Which empty message to show when `shownLedgerEntries()` returns no entries (`ledger_ui_empty_kind` in `bend/features.bend`). */
export function ledgerEmptyKind(filter: Partial<LedgerSearchFilter>): 'no-match' | 'empty' {
  return hasActiveLedgerFilters(filter) ? 'no-match' : 'empty';
}

/** Synthetic bilingual category, state, and author metadata tokens for a ledger entry. */
export function ledgerMetadataTokens(entry: Pick<ProjectLedgerEntry, 'category' | 'state' | 'author'>): string[] {
  const tokens = [...CATEGORY_SEARCH_TOKENS[entry.category], ...STATE_SEARCH_TOKENS[entry.state]];
  if (entry.author.kind === 'lead') tokens.push('lead', '首席', '首席成員');
  else if (entry.author.kind === 'user') tokens.push('user', 'you', '使用者');
  return tokens;
}

/**
 * Whether a ledger entry matches every space-separated word of `query` (case-insensitive): each word may match
 * either as a substring of the entry's own fields (`text`, `id`, agent name / provider) or via exact/prefix match
 * against its bilingual category/state/author metadata tokens.
 */
export function matchesLedgerQuery(
  entry: Pick<ProjectLedgerEntry, 'text' | 'id' | 'category' | 'state' | 'author'>,
  query: string,
): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const authorHay =
    entry.author.kind === 'agent'
      ? `${entry.author.name}\n${entry.author.provider}`
      : entry.author.kind === 'lead'
        ? entry.author.provider
        : '';
  const contentHay = `${entry.text}\n${entry.id}\n${authorHay}`.toLowerCase();
  const metaTokens = ledgerMetadataTokens(entry);
  return words.every((w) => contentHay.includes(w) || metaTokens.some((tok) => matchesMetadataToken(tok, w)));
}

/** How many ledger entries belong to each category, plus the total (`all`). */
export function ledgerCategoryCounts(entries: readonly Pick<ProjectLedgerEntry, 'category'>[]): Record<LedgerCategoryFilter, number> {
  const counts: Record<LedgerCategoryFilter, number> = {
    all: entries.length,
    constraint: 0,
    decision: 0,
    open_question: 0,
    correction: 0,
  };
  for (const e of entries) counts[e.category]++;
  return counts;
}

/**
 * The ledger entries matching the active category filter and every word of `query`
 * (case-insensitive across text, id, author name, and bilingual category/state labels), in the order given.
 */
export function shownLedgerEntries(
  entries: readonly ProjectLedgerEntry[],
  queryOrFilter: string | Partial<LedgerSearchFilter>,
): ProjectLedgerEntry[] {
  const filter: LedgerSearchFilter =
    typeof queryOrFilter === 'string'
      ? { query: queryOrFilter, category: 'all' }
      : {
          query: queryOrFilter.query ?? '',
          category: queryOrFilter.category ?? 'all',
        };
  return entries.filter((entry) => matchesLedgerCategory(entry, filter.category) && matchesLedgerQuery(entry, filter.query));
}
