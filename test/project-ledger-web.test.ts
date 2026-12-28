import { describe, expect, it } from 'vitest';
import type { ProjectLedgerEntry } from '../src/shared/types';
import {
  DEFAULT_LEDGER_SEARCH,
  INITIAL_LEDGER_PANEL_STATE,
  hasActiveLedgerFilters,
  ledgerCategoryCounts,
  ledgerEmptyKind,
  ledgerPanelReducer,
  matchesLedgerCategory,
  matchesLedgerQuery,
  shownLedgerEntries,
} from '../src/web/projectLedger';

function entry(over: Partial<ProjectLedgerEntry> & Pick<ProjectLedgerEntry, 'id' | 'category' | 'text'>): ProjectLedgerEntry {
  return {
    groupId: 'g1',
    state: 'active',
    author: { kind: 'user' },
    createdAt: 1000,
    updatedAt: 1000,
    ...over,
  };
}

describe('projectLedger UI pure logic (src/web/projectLedger.ts)', () => {
  it('keeps Add-entry draft and Search/filter controls strictly isolated across all actions', () => {
    let st = INITIAL_LEDGER_PANEL_STATE;

    // Editing Add-entry draft does not touch Search/filter
    st = ledgerPanelReducer(st, { type: 'set-add-text', text: 'Keep API backward compatible' });
    st = ledgerPanelReducer(st, { type: 'set-add-category', category: 'decision' });
    expect(st.add).toEqual({ text: 'Keep API backward compatible', category: 'decision' });
    expect(st.search).toEqual(DEFAULT_LEDGER_SEARCH);

    // Editing Search/filter does not touch Add-entry draft
    st = ledgerPanelReducer(st, { type: 'set-search-query', query: 'oauth' });
    st = ledgerPanelReducer(st, { type: 'set-search-category', category: 'open_question' });
    expect(st.add).toEqual({ text: 'Keep API backward compatible', category: 'decision' });
    expect(st.search).toEqual({ query: 'oauth', category: 'open_question' });

    // Clearing add after submit clears only add.text while preserving add.category and search filters
    st = ledgerPanelReducer(st, { type: 'clear-add-after-submit' });
    expect(st.add).toEqual({ text: '', category: 'decision' });
    expect(st.search).toEqual({ query: 'oauth', category: 'open_question' });

    // Re-populating add draft and resetting search clears only search
    st = ledgerPanelReducer(st, { type: 'set-add-text', text: 'Draft kept' });
    st = ledgerPanelReducer(st, { type: 'reset-search' });
    expect(st.add).toEqual({ text: 'Draft kept', category: 'decision' });
    expect(st.search).toEqual(DEFAULT_LEDGER_SEARCH);

    // reset-all clears both add draft (including category) and search filters (used on project switch)
    st = ledgerPanelReducer(st, { type: 'set-search-query', query: 'wal' });
    st = ledgerPanelReducer(st, { type: 'set-search-category', category: 'correction' });
    st = ledgerPanelReducer(st, { type: 'reset-all' });
    expect(st).toEqual(INITIAL_LEDGER_PANEL_STATE);
  });

  it('counts categories accurately and filters by category and bilingual search tokens', () => {
    const entries: ProjectLedgerEntry[] = [
      entry({ id: 'pl_1', category: 'constraint', text: 'Never bind outside 127.0.0.1', state: 'active' }),
      entry({
        id: 'pl_2',
        category: 'decision',
        text: 'Use SQLite WAL mode',
        state: 'pending',
        author: { kind: 'agent', name: 'Codex', provider: 'codex' },
      }),
      entry({ id: 'pl_3', category: 'open_question', text: 'Should retry cap at 60s?', state: 'active' }),
      entry({ id: 'pl_4', category: 'correction', text: 'Token TTL is 15 minutes, not 60', state: 'active' }),
      entry({ id: 'pl_5', category: 'constraint', text: 'Keep schema migrations append-only', state: 'active' }),
      entry({
        id: 'pl_6',
        category: 'decision',
        text: 'Lead decision on API versioning',
        state: 'active',
        author: { kind: 'lead', provider: 'claude' },
      }),
    ];

    expect(ledgerCategoryCounts(entries)).toEqual({
      all: 6,
      constraint: 2,
      decision: 2,
      open_question: 1,
      correction: 1,
    });

    // Category filters
    expect(shownLedgerEntries(entries, { category: 'all' }).map((e) => e.id)).toEqual(['pl_1', 'pl_2', 'pl_3', 'pl_4', 'pl_5', 'pl_6']);
    expect(shownLedgerEntries(entries, { category: 'constraint' }).map((e) => e.id)).toEqual(['pl_1', 'pl_5']);
    expect(shownLedgerEntries(entries, { category: 'decision' }).map((e) => e.id)).toEqual(['pl_2', 'pl_6']);
    expect(shownLedgerEntries(entries, { category: 'open_question' }).map((e) => e.id)).toEqual(['pl_3']);
    expect(shownLedgerEntries(entries, { category: 'correction' }).map((e) => e.id)).toEqual(['pl_4']);

    // Multi-word text + ID + agent/lead author name & provider search
    expect(shownLedgerEntries(entries, 'sqlite wal').map((e) => e.id)).toEqual(['pl_2']);
    expect(shownLedgerEntries(entries, 'pl_4').map((e) => e.id)).toEqual(['pl_4']);
    expect(shownLedgerEntries(entries, 'codex').map((e) => e.id)).toEqual(['pl_2']);
    expect(shownLedgerEntries(entries, 'lead').map((e) => e.id)).toEqual(['pl_6']);
    expect(shownLedgerEntries(entries, '首席').map((e) => e.id)).toEqual(['pl_6']);
    expect(shownLedgerEntries(entries, 'claude').map((e) => e.id)).toEqual(['pl_6']);

    // Bilingual category & state tokens (EN + zh-TW)
    expect(shownLedgerEntries(entries, '約束').map((e) => e.id)).toEqual(['pl_1', 'pl_5']);
    expect(shownLedgerEntries(entries, '待答').map((e) => e.id)).toEqual(['pl_3']);
    expect(shownLedgerEntries(entries, '糾正').map((e) => e.id)).toEqual(['pl_4']);
    expect(shownLedgerEntries(entries, '待確認').map((e) => e.id)).toEqual(['pl_2']);
    expect(shownLedgerEntries(entries, 'pending').map((e) => e.id)).toEqual(['pl_2']);
    expect(shownLedgerEntries(entries, 'cons').map((e) => e.id)).toEqual(['pl_1', 'pl_5']);

    // Combined category + query filter
    expect(shownLedgerEntries(entries, { category: 'constraint', query: 'schema' }).map((e) => e.id)).toEqual(['pl_5']);
    expect(shownLedgerEntries(entries, { category: 'decision', query: 'schema' })).toEqual([]);

    // Avoid inner-substring false positives on synthetic metadata tokens ("ion" must not match "decision"/"correction")
    expect(matchesLedgerQuery(entries[1]!, 'ion')).toBe(false);
    expect(matchesLedgerQuery(entries[3]!, 'ion')).toBe(false);
    expect(matchesLedgerQuery(entries[0]!, 'rain')).toBe(false);

    // matchesLedgerCategory direct checks
    expect(matchesLedgerCategory(entries[0]!, 'all')).toBe(true);
    expect(matchesLedgerCategory(entries[0]!, 'constraint')).toBe(true);
    expect(matchesLedgerCategory(entries[0]!, 'decision')).toBe(false);
  });

  it('distinguishes empty state vs no-match state based on active filters', () => {
    expect(hasActiveLedgerFilters({})).toBe(false);
    expect(hasActiveLedgerFilters({ query: '   ', category: 'all' })).toBe(false);
    expect(ledgerEmptyKind({ query: '   ', category: 'all' })).toBe('empty');

    expect(hasActiveLedgerFilters({ query: 'wal', category: 'all' })).toBe(true);
    expect(ledgerEmptyKind({ query: 'wal', category: 'all' })).toBe('no-match');

    expect(hasActiveLedgerFilters({ query: '', category: 'decision' })).toBe(true);
    expect(ledgerEmptyKind({ query: '', category: 'decision' })).toBe('no-match');
  });
});
