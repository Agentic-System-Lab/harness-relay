/*
 * Long-term memory in the UI: Settings' list (src/web/memory.ts), a reply's card as a segment
 * (src/web/chat.ts), and shared pages leaving the card out (src/web/share.ts).
 */
import { describe, expect, it } from 'vitest';
import { segments, shownSegments } from '../src/web/chat';
import { en } from '../src/web/locales/en';
import {
  authorText,
  cardEntry,
  DEFAULT_MEMORY_SEARCH,
  firstFilter,
  folderName,
  folderOptions,
  groupOptions,
  hasActiveSearchFilters,
  INITIAL_MEMORY_PANEL_STATE,
  matchesKindFilter,
  matchesScopeFilter,
  memoryCounts,
  memoryEmptyKind,
  memoryManaged,
  memoryPanelReducer,
  noteScopeKey,
  replacedBy,
  shownNotes,
  tidyStatus,
} from '../src/web/memory';
import { SHARE_DROP } from '../src/web/share';
import type { MemoryNote } from '../src/shared/types';

const note = (over: Partial<MemoryNote> & { id: string }): MemoryNote => ({
  text: over.id,
  basis: 'inferred',
  state: 'active',
  author: { kind: 'user' },
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

describe('long-term memory in Settings', () => {
  const notes = [
    note({ id: 'm_1', text: 'Uses pnpm', cwd: '/work/app' }),
    note({ id: 'm_2', text: 'Short answers', state: 'pending', replaces: ['m_3'] }),
    note({ id: 'm_3', text: 'Long answers', state: 'archived' }),
  ];

  it('counts the notes by state and opens on those waiting, when there are any', () => {
    expect(memoryCounts(notes)).toEqual({ active: 1, pending: 1, archived: 1 });
    expect(firstFilter(memoryCounts(notes))).toBe('pending');
    expect(firstFilter(memoryCounts([notes[0]!]))).toBe('active');
  });

  it('shows the notes of a state whose text, folder or id has every word searched', () => {
    expect(shownNotes(notes, 'active', '').map((n) => n.id)).toEqual(['m_1']);
    expect(shownNotes(notes, 'active', 'PNPM app').map((n) => n.id)).toEqual(['m_1']);
    expect(shownNotes(notes, 'active', 'npm yarn')).toEqual([]);
    expect(shownNotes(notes, 'archived', 'm_3').map((n) => n.id)).toEqual(['m_3']);
  });

  it('filters notes by scope and kind pickers and lets text search match scope and kind in both languages', () => {
    const rich = [
      note({ id: 'm_01', text: 'Uses pnpm', kind: 'preference' }),
      note({ id: 'm_02', text: 'API runs on port 8787', cwd: '/work/app', kind: 'fact' }),
      note({ id: 'm_03', text: 'Keep migrations idempotent', cwd: '/work/lib' }),
      note({ id: 'm_04', text: 'Ship on Fridays', groupId: 'grp_99', kind: 'decision' }),
      note({ id: 'm_05', text: 'Freeze deploys until Monday', kind: 'temporary' }),
    ];

    expect(noteScopeKey(rich[0]!)).toBe('everywhere');
    expect(noteScopeKey(rich[1]!)).toBe('folder:/work/app');
    expect(noteScopeKey(rich[3]!)).toBe('group:grp_99');
    expect(groupOptions(rich)).toEqual(['grp_99']);

    // Scope filter picker
    expect(shownNotes(rich, 'active', { scope: 'everywhere' }).map((n) => n.id)).toEqual(['m_01', 'm_05']);
    expect(shownNotes(rich, 'active', { scope: 'folder:/work/app' }).map((n) => n.id)).toEqual(['m_02']);
    expect(shownNotes(rich, 'active', { scope: 'group:grp_99' }).map((n) => n.id)).toEqual(['m_04']);
    expect(matchesScopeFilter(rich[0]!, 'all')).toBe(true);

    // Kind filter picker
    expect(shownNotes(rich, 'active', { kind: 'preference' }).map((n) => n.id)).toEqual(['m_01']);
    expect(shownNotes(rich, 'active', { kind: 'none' }).map((n) => n.id)).toEqual(['m_03']);
    expect(shownNotes(rich, 'active', { kind: 'temporary' }).map((n) => n.id)).toEqual(['m_05']);
    expect(matchesKindFilter(rich[2]!, 'all')).toBe(true);

    // Combined scope + kind + text
    expect(shownNotes(rich, 'active', { scope: 'everywhere', kind: 'preference', query: 'pnpm' }).map((n) => n.id)).toEqual(['m_01']);
    expect(shownNotes(rich, 'active', { scope: 'folder:/work/app', kind: 'preference' })).toEqual([]);

    // Text search matching scope and kind labels (EN and zh-TW, exact and meaningful prefixes)
    expect(shownNotes(rich, 'active', '偏好').map((n) => n.id)).toEqual(['m_01']);
    expect(shownNotes(rich, 'active', 'preference pnpm').map((n) => n.id)).toEqual(['m_01']);
    expect(shownNotes(rich, 'active', 'pref').map((n) => n.id)).toEqual(['m_01']);
    expect(shownNotes(rich, 'active', '事實').map((n) => n.id)).toEqual(['m_02']);
    expect(shownNotes(rich, 'active', '未指定').map((n) => n.id)).toEqual(['m_03']);
    expect(shownNotes(rich, 'active', 'unspecified').map((n) => n.id)).toEqual(['m_03']);
    expect(shownNotes(rich, 'active', '所有對話 暫時').map((n) => n.id)).toEqual(['m_05']);
    expect(shownNotes(rich, 'active', '所有 暫時').map((n) => n.id)).toEqual(['m_05']);
    expect(shownNotes(rich, 'active', 'every conversation').map((n) => n.id)).toEqual(['m_01', 'm_05']);
    expect(shownNotes(rich, 'active', '專案群組 決策').map((n) => n.id)).toEqual(['m_04']);
    expect(shownNotes(rich, 'active', '資料夾 lib').map((n) => n.id)).toEqual(['m_03']);
    // Avoid synthetic-label substring false positives across EN & zh-TW.
    for (const noise of ['all', 'spec', 'old', 'ref', 'act', 'here', 'where', 'con', 'pro', '指定']) {
      expect(shownNotes(rich, 'active', noise), `noise query "${noise}"`).toEqual([]);
    }

    // Active-filter detection and empty-state selection
    expect(hasActiveSearchFilters(DEFAULT_MEMORY_SEARCH)).toBe(false);
    expect(memoryEmptyKind(DEFAULT_MEMORY_SEARCH)).toBe('empty');
    expect(hasActiveSearchFilters({ scope: 'everywhere' })).toBe(true);
    expect(memoryEmptyKind({ scope: 'everywhere' })).toBe('no-match');
    expect(hasActiveSearchFilters({ kind: 'fact' })).toBe(true);
    expect(memoryEmptyKind({ kind: 'fact' })).toBe('no-match');
    expect(hasActiveSearchFilters({ query: '  ' })).toBe(false);
  });

  it('keeps the Add-a-note draft strictly isolated from Search filters across all reducer actions', () => {
    let s = INITIAL_MEMORY_PANEL_STATE;
    s = memoryPanelReducer(s, { type: 'set-search-query', query: 'deploy' });
    s = memoryPanelReducer(s, { type: 'set-search-scope', scope: 'folder:/work/app' });
    s = memoryPanelReducer(s, { type: 'set-search-kind', kind: 'decision' });
    const searchBefore = s.search;

    // Changing Add-a-note controls never mutates Search filters.
    s = memoryPanelReducer(s, { type: 'set-add-text', text: 'Use pnpm' });
    s = memoryPanelReducer(s, { type: 'set-add-cwd', cwd: '/work/lib' });
    s = memoryPanelReducer(s, { type: 'set-add-kind', kind: 'preference' });
    expect(s.search).toEqual(searchBefore);

    // Submitting/clearing Add-a-note preserves Search filters and Add cwd.
    const afterSubmit = memoryPanelReducer(s, { type: 'clear-add-after-submit' });
    expect(afterSubmit.add).toEqual({ text: '', cwd: '/work/lib', kind: '' });
    expect(afterSubmit.search).toEqual(searchBefore);

    // Changing or resetting Search filters never mutates Add-a-note draft.
    const addBefore = s.add;
    const s2 = memoryPanelReducer(s, { type: 'set-search-scope', scope: 'everywhere' });
    const s3 = memoryPanelReducer(s2, { type: 'set-search-kind', kind: 'none' });
    const s4 = memoryPanelReducer(s3, { type: 'reset-search' });
    expect(s4.add).toEqual(addBefore);
    expect(s4.search).toEqual(DEFAULT_MEMORY_SEARCH);
  });

  it('shows only its switch while it is off with no notes kept, and everything while it is on or holds notes', () => {
    const settings = { enabled: false, review: false, autoTidy: true };
    expect(memoryManaged({ settings, notes: [] })).toBe(false);
    expect(memoryManaged({ settings: { ...settings, enabled: true }, notes: [] })).toBe(true);
    expect(memoryManaged({ settings, notes: [notes[2]!] })).toBe(true);
  });

  it('names folders and offers each once', () => {
    expect(folderName('/work/app/')).toBe('app');
    expect(folderName('C:\\work\\lib')).toBe('lib');
    expect(folderOptions(notes, ['/work/b', '/work/app'])).toEqual(['/work/app', '/work/b']);
  });

  it('says who wrote a note, and which note replaced one', () => {
    expect(authorText(en, note({ id: 'x', author: { kind: 'agent', name: 'Alice', provider: 'codex' } }))).toBe('@Alice (OpenAI Codex)');
    expect(authorText(en, note({ id: 'x', author: { kind: 'lead', provider: 'claude' } }))).toBe('the lead member');
    expect(authorText(en, note({ id: 'x' }))).toBe('you');
    expect(replacedBy(notes, 'm_3')).toBe('m_2');
    expect(replacedBy(notes, 'm_1')).toBeUndefined();
  });
});

describe('what Settings says of tidying', () => {
  const when = (ms: number) => `t${ms}`;
  it('says the lead agent is tidying, how the last tidying went, and what changed since, without a stray separator', () => {
    expect(tidyStatus(en, { tidying: true, changedSinceTidy: 3 }, when)).toBe('The lead member is tidying the memory…');
    expect(tidyStatus(en, { tidying: false, changedSinceTidy: 0 }, when)).toBe('');
    expect(tidyStatus(en, { tidying: false, changedSinceTidy: 2 }, when)).toBe('2 notes changed since the last tidying');
    expect(tidyStatus(en, { tidying: false, changedSinceTidy: 1, lastTidy: { at: 5, changes: 1, summary: 'Merged two.' } }, when)).toBe(
      'Last tidied t5: 1 change · Merged two. · 1 note changed since the last tidying',
    );
    expect(tidyStatus(en, { tidying: false, changedSinceTidy: 0, lastTidy: { at: 5, changes: 0, error: 'no JSON' } }, when)).toBe(
      'The last tidying failed (t5): no JSON',
    );
  });
});

describe("a reply's memory card", () => {
  it('is a segment of its own, when the reply saved something', () => {
    const part = { type: 'memory' as const, notes: [{ id: 'm_1', text: 'x', op: 'saved' as const, status: 'active' as const }] };
    expect(segments([{ type: 'text', text: 'Done.' }, part])).toEqual([
      { kind: 'text', text: 'Done.', key: 0 },
      { kind: 'memory', part, key: 1 },
    ]);
    expect(segments([{ type: 'memory', notes: [] }])).toEqual([]);
  });

  it('stays shown under a reply that passed', () => {
    const segs = segments([
      { type: 'text', text: '[PASS]' },
      { type: 'memory', notes: [{ id: 'm_1', text: 'x', op: 'saved', status: 'active' }] },
    ]);
    expect(shownSegments(segs, true, false).shown.map((s) => s.kind)).toEqual(['memory']);
  });

  it("offers what fits each note, and no state for one the reply set aside (the saving reply's card follows it)", () => {
    const n = { id: 'm_1', text: 'x', op: 'saved' as const };
    expect(cardEntry({ ...n, status: 'pending' })).toEqual({ status: true, action: 'keep' });
    expect(cardEntry({ ...n, status: 'active' })).toEqual({ status: true, action: 'archive' });
    expect(cardEntry({ ...n, status: 'archived' })).toEqual({ status: true, action: 'restore' });
    expect(cardEntry({ ...n, status: 'deleted' })).toEqual({ status: true, action: 'none' });
    expect(cardEntry({ ...n, op: 'forgotten', status: 'archived' })).toEqual({ status: false, action: 'none' });
    expect(cardEntry({ text: 'x', op: 'saved', status: 'skipped', skipped: 'full' })).toEqual({ status: true, action: 'none' });
  });

  it('stays out of a shared page', () => {
    expect(SHARE_DROP).toContain('.memory-card');
  });
});
