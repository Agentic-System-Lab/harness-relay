import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/server/db';
import { LongTermMemory } from '../src/server/memory';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import {
  NEUTRAL_WEIGHTS,
  RANK_WEIGHTS,
  ftsToken,
  fuseRanked,
  memoryTerms,
  quoteFts,
  rankNotes,
  recallFor,
  scoreNote,
} from '../src/shared/memory';
import { MEMORY_LIMITS, type ChatMessage, type Conversation, type MemoryNote } from '../src/shared/types';

function mkNote(partial: Partial<MemoryNote> & { id: string; text: string }): MemoryNote {
  return {
    basis: 'inferred',
    state: 'active',
    author: { kind: 'agent', name: 'Alice', provider: 'claude' },
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...partial,
  };
}

function mkConv(id: string, cwd = '/repo'): Conversation {
  return {
    id,
    title: 'Test',
    createdAt: 1,
    updatedAt: 1,
    settings: { cwd, mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', approvals: 'deny', autoTeam: false },
    agents: [],
    messages: [],
    agentState: {},
    worktrees: {},
  };
}

describe('RFC-001 M1a: FTS5 lexical index, multi-signal ranking, and neutral parity', () => {
  it('handles adversarial FTS inputs safely via hex token encoding (U9)', () => {
    const nasty = ['"quoted"', 'AND OR NOT', 'NEAR(a,b)', 'foo* -bar:baz', 'hello\0world', '中文詞彙', 'café naïve'];
    const terms = nasty.flatMap((s) => memoryTerms(s));
    const match = quoteFts(terms);
    expect(match.length).toBeGreaterThan(0);
    for (const t of terms) {
      const hex = ftsToken(t);
      expect(/^[0-9a-f]+$/.test(hex)).toBe(true);
      expect(Buffer.from(hex, 'hex').toString('utf8')).toBe(t);
    }
    const db = openDatabase(':memory:');
    const store = new Store(db);
    store.saveMemoryNote(mkNote({ id: 'm_1', text: '中文詞彙 café durable_timers' }));
    expect(() => store.recallCandidates(match, ['/repo'], 'c_other', [], 100)).not.toThrow();
    db.close();
  });

  it('produces bit-for-bit identical BM25 scores when rankNotes() receives full-corpus stats on candidate subset (U11)', () => {
    const corpus = Array.from({ length: 40 }, (_, i) =>
      mkNote({
        id: `m_${i}`,
        text: i % 5 === 0 ? `sqlite fts5 index recall latency note ${i}` : `unrelated topic alpha beta gamma ${i}`,
        updatedAt: 1_700_000_000_000 + i * 1000,
      }),
    );
    const query = 'sqlite fts5 recall';
    const full = rankNotes(corpus, query);
    const subset = corpus.filter((n) => n.text.includes('sqlite'));
    const totalTerms = corpus.reduce((s, n) => s + Math.max(1, memoryTerms(n.text).length), 0);
    const withStats = rankNotes(subset, query, undefined, { n: corpus.length, avgdl: totalTerms / corpus.length });
    expect(withStats.map((r) => [r.note.id, r.score])).toEqual(full.map((r) => [r.note.id, r.score]));
  });

  it('ranks notes identically to legacy recallFor() under NEUTRAL_WEIGHTS with tie groups (R1)', () => {
    const db = openDatabase(':memory:');
    const store = new Store(db);
    const memory = new LongTermMemory(store, new SettingsStore(db));
    memory.updateSettings({ enabled: true, legacyRanking: true });

    const baseTime = 1_700_000_000_000;
    const notes: MemoryNote[] = [
      // Intentional tie group with identical text & updatedAt
      mkNote({ id: 'm_tie1', text: 'durable timers prevent aba races', cwd: '/repo', updatedAt: baseTime }),
      mkNote({ id: 'm_tie2', text: 'durable timers prevent aba races', cwd: '/repo', updatedAt: baseTime }),
      mkNote({ id: 'm_global', text: 'durable timers prevent aba races', updatedAt: baseTime }),
      mkNote({ id: 'm_cjk', text: '繁體中文長期記憶檢索與預算限制測試', cwd: '/repo', updatedAt: baseTime + 5000 }),
      mkNote({ id: 'm_diacritic', text: 'café résumé durable timers', cwd: '/repo', updatedAt: baseTime + 2000 }),
      mkNote({ id: 'm_other_cwd', text: 'durable timers prevent aba races', cwd: '/other', updatedAt: baseTime + 9000 }),
      mkNote({ id: 'm_pending', text: 'durable timers prevent aba races', state: 'pending', updatedAt: baseTime + 9000 }),
      mkNote({ id: 'm_archived', text: 'durable timers prevent aba races', state: 'archived', updatedAt: baseTime + 9000 }),
    ];
    for (const n of notes) store.saveMemoryNote(n);

    const conv = mkConv('c_now', '/repo');
    const delta: ChatMessage[] = [
      {
        id: 'u1',
        author: { kind: 'user' },
        status: 'done',
        createdAt: baseTime + 10_000,
        parts: [{ type: 'text', text: 'check durable timers and 繁體中文長期記憶檢索' }],
      },
    ];
    const newIds = memory.recall(conv, delta, new Set()).map((n) => n.id);
    const legacyIds = recallFor(
      store.memoryNotes(),
      ['/repo'],
      'check durable timers and 繁體中文長期記憶檢索',
      (n) => n.conversationId === conv.id,
    ).map((n) => n.id);
    expect(newIds).toEqual(legacyIds);
    expect(newIds).not.toContain('m_other_cwd');
    expect(newIds).not.toContain('m_pending');
    expect(newIds).not.toContain('m_archived');
    db.close();
  });

  it('enforces scoreNote() monotonicity across basis, updatedAt, and usedAt without changing relevance (U7)', () => {
    const now = 1_700_000_000_000;
    const base = { bm25User: 3.0, bm25Mate: 0, inCwd: true, updatedAt: now };
    const u = scoreNote({ ...base, basis: 'user' }, RANK_WEIGHTS, now);
    const c = scoreNote({ ...base, basis: 'checked' }, RANK_WEIGHTS, now);
    const i = scoreNote({ ...base, basis: 'inferred' }, RANK_WEIGHTS, now);
    expect(u.relevance).toBe(c.relevance);
    expect(c.relevance).toBe(i.relevance);
    expect(u.score).toBeGreaterThan(c.score);
    expect(c.score).toBeGreaterThan(i.score);

    const fresh = scoreNote({ ...base, basis: 'checked', updatedAt: now }, RANK_WEIGHTS, now);
    const stale = scoreNote({ ...base, basis: 'checked', updatedAt: now - 180 * 86_400_000 }, RANK_WEIGHTS, now);
    expect(fresh.score).toBeGreaterThan(stale.score);

    const usedNow = scoreNote({ ...base, basis: 'checked', usedAt: now }, RANK_WEIGHTS, now);
    const neverUsed = scoreNote({ ...base, basis: 'checked' }, RANK_WEIGHTS, now);
    expect(usedNow.score).toBeGreaterThan(neverUsed.score);
  });

  it('recalls from teammate text parts only (ignoring tool/task/outbox parts) and caps teammate-only slots at 2 (U8, U10)', () => {
    const db = openDatabase(':memory:');
    const store = new Store(db);
    const memory = new LongTermMemory(store, new SettingsStore(db));
    memory.updateSettings({ enabled: true, legacyRanking: false });

    const t0 = 1_700_000_000_000;
    store.saveMemoryNote(mkNote({ id: 'm_mate1', text: 'quasar_protocol uses frame headers', cwd: '/repo', updatedAt: t0 + 1 }));
    store.saveMemoryNote(mkNote({ id: 'm_mate2', text: 'nebula_codec handles binary streaming', cwd: '/repo', updatedAt: t0 + 2 }));
    store.saveMemoryNote(mkNote({ id: 'm_mate3', text: 'pulsar_scheduler runs on ticks', cwd: '/repo', updatedAt: t0 + 3 }));
    store.saveMemoryNote(mkNote({ id: 'm_tool_only', text: 'secret_tool_keyword_xyz never in text', cwd: '/repo', updatedAt: t0 + 4 }));

    const conv = mkConv('c_team', '/repo');
    const delta: ChatMessage[] = [
      { id: 'u1', author: { kind: 'user' }, status: 'done', createdAt: t0 + 5, parts: [{ type: 'text', text: 'please proceed' }] },
      {
        id: 'a1',
        author: { kind: 'agent', agentId: 'a1' },
        status: 'done',
        createdAt: t0 + 6,
        parts: [
          {
            type: 'text',
            text: 'We should check quasar_protocol frame headers, nebula_codec binary streaming, and pulsar_scheduler ticks carefully.',
          },
          {
            type: 'tool',
            id: 't1',
            name: 'bash',
            detail: 'secret_tool_keyword_xyz never text',
            output: 'secret_tool_keyword_xyz never text',
            status: 'done',
          },
        ],
      },
    ];
    const recalled = memory.recall(conv, delta, new Set(), t0 + 10);
    expect(recalled.length).toBeLessThanOrEqual(MEMORY_LIMITS.teammateSlots);
    expect(recalled.length).toBe(2);
    expect(recalled.map((n) => n.id)).not.toContain('m_tool_only');
    db.close();
  });

  it('falls back to scan mode when FTS5 probe returns false (R2)', () => {
    const db = openDatabase(':memory:');
    const store = new Store(db);
    expect(store.ensureMemoryIndex({ probe: () => false })).toBe('scan');
    expect(store.memoryIndexMode()).toBe('scan');
    const memory = new LongTermMemory(store, new SettingsStore(db));
    memory.updateSettings({ enabled: true });
    store.saveMemoryNote(mkNote({ id: 'm_scan', text: 'fallback scan mode works reliably', cwd: '/repo' }));
    const recalled = memory.recall(
      mkConv('c_scan', '/repo'),
      [{ id: 'u1', author: { kind: 'user' }, status: 'done', createdAt: 10, parts: [{ type: 'text', text: 'fallback scan mode' }] }],
      new Set(),
    );
    expect(recalled.map((n) => n.id)).toEqual(['m_scan']);
    db.close();
  });

  it('allows writing new notes when 1000 archived notes exist, and purges expired archives (M2)', () => {
    const db = openDatabase(':memory:');
    const store = new Store(db);
    const memory = new LongTermMemory(store, new SettingsStore(db));
    memory.updateSettings({ enabled: true, archiveRetentionDays: 30 });

    const oldTime = 1_700_000_000_000;
    store.memoryWrites(() => {
      for (let i = 0; i < MEMORY_LIMITS.maxNotes; i++) {
        store.saveMemoryNote(
          mkNote({ id: `m_arch_${i}`, text: `archived ${i}`, state: 'archived', updatedAt: oldTime, archivedAt: oldTime }),
        );
      }
    });
    expect(store.memoryCount()).toBe(0);
    const added = memory.add({ text: 'brand new active note', cwd: '/repo' });
    expect(added.state).toBe('active');
    expect(store.memoryCount()).toBe(1);

    // 29 days later: nothing purged yet
    expect(memory.purgeExpiredArchives(oldTime + 29 * 86_400_000)).toBe(0);
    // 31 days later: all 1000 expired archives purged; active note untouched
    expect(memory.purgeExpiredArchives(oldTime + 31 * 86_400_000)).toBe(MEMORY_LIMITS.maxNotes);
    expect(store.memoryNotes().map((n) => n.id)).toEqual([added.id]);
    expect(memory.view().purgedSinceView).toBe(MEMORY_LIMITS.maxNotes);
    // Counter resets after view
    expect(memory.view().purgedSinceView).toBeUndefined();
    db.close();
  });

  it('fuses multiple ranked lists deterministically via RRF (fuseRanked)', () => {
    const single = fuseRanked([
      {
        source: 'lexical',
        items: [
          { id: 'a', score: 5 },
          { id: 'b', score: 2 },
        ],
      },
    ]);
    expect(single).toEqual([
      { id: 'a', score: 5 },
      { id: 'b', score: 2 },
    ]);

    const multi = fuseRanked([
      {
        source: 'lexical',
        items: [
          { id: 'a', score: 5 },
          { id: 'b', score: 2 },
        ],
      },
      {
        source: 'vector',
        items: [
          { id: 'b', score: 0.95 },
          { id: 'c', score: 0.9 },
        ],
      },
    ]);
    expect(multi[0]!.id).toBe('b');
    expect(multi.map((x) => x.id)).toContain('a');
    expect(multi.map((x) => x.id)).toContain('c');
  });

  it('handles archive/pin proposals accept & reject, clears proposal on user edit, and guards restore capacity', () => {
    const db = openDatabase(':memory:');
    const store = new Store(db);
    const memory = new LongTermMemory(store, new SettingsStore(db));
    memory.updateSettings({ enabled: true });

    const n1 = mkNote({
      id: 'm_prop1',
      text: 'global rule one',
      proposal: { op: 'archive', by: { kind: 'agent', name: 'Alice', provider: 'claude' }, reason: 'stale', at: 100 },
    });
    const n2 = mkNote({
      id: 'm_prop2',
      text: 'global rule two',
      proposal: { op: 'pin', by: { kind: 'lead', provider: 'claude' }, at: 200 },
    });
    const n3 = mkNote({
      id: 'm_prop3',
      text: 'global rule three',
      proposal: { op: 'archive', by: { kind: 'lead', provider: 'claude' }, at: 300 },
    });
    store.saveMemoryNote(n1);
    store.saveMemoryNote(n2);
    store.saveMemoryNote(n3);

    expect(memory.view().proposals).toEqual(['m_prop1', 'm_prop2', 'm_prop3']);

    // Accept archive proposal
    const archived = memory.edit('m_prop1', { proposal: 'accept' });
    expect(archived.state).toBe('archived');
    expect(archived.proposal).toBeUndefined();
    expect(archived.archivedAt).toBeDefined();

    // Accept pin proposal
    const pinned = memory.edit('m_prop2', { proposal: 'accept' });
    expect(pinned.pinned).toBe('lead');
    expect(pinned.proposal).toBeUndefined();

    // User text edit invalidates outstanding proposal
    const edited = memory.edit('m_prop3', { text: 'global rule three revised' });
    expect(edited.proposal).toBeUndefined();
    expect(edited.author).toEqual({ kind: 'user' });

    // Restore fails with 409 when active capacity is full
    store.memoryWrites(() => {
      for (let i = 0; i < MEMORY_LIMITS.maxNotes - 2; i++) {
        store.saveMemoryNote(mkNote({ id: `m_fill_${i}`, text: `fill ${i}` }));
      }
    });
    expect(store.memoryCount()).toBe(MEMORY_LIMITS.maxNotes);
    expect(() => memory.edit('m_prop1', { state: 'active' })).toThrow();
    db.close();
  });
});
