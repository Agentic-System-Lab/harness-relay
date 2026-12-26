import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CLIP_SUFFIX,
  archiveExpired,
  countsTowardLimit,
  estimateTokens,
  fitSection,
  memoryChangeReview,
  memoryNeedsReview,
  within,
  type MemoryChangeOp,
} from '../src/shared/memory';
import { MEMORY_LIMITS, type MemoryNote } from '../src/shared/types';
import { memoryLine, renderBudgetedMemoryLines } from '../src/server/prompt';

function makeNote(partial: Partial<MemoryNote> & { id: string; text: string }): MemoryNote {
  return {
    basis: 'checked',
    state: 'active',
    author: { kind: 'agent', name: 'Alice', provider: 'claude' },
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...partial,
  };
}

describe('RFC-001 M2: memoryChangeReview() truth table & lifecycle helpers', () => {
  const actors = ['user', 'agent', 'lead'] as const;
  const ops: MemoryChangeOp[] = ['write', 'correct', 'archive', 'pin', 'unpin'];
  const scopes = [undefined, '/repo'] as const;
  const bools = [false, true] as const;
  const pinnedBys = [undefined, 'user', 'lead'] as const;

  it('satisfies every cell of the unified governance truth table', () => {
    for (const actor of actors) {
      for (const op of ops) {
        for (const cwd of scopes) {
          for (const review of bools) {
            for (const usersOwn of bools) {
              for (const pinnedBy of pinnedBys) {
                const verdict = memoryChangeReview({ actor, op, cwd, review, usersOwn, pinnedBy });
                if (actor === 'user') {
                  expect(verdict).toBe('apply');
                } else if (usersOwn) {
                  expect(verdict).toBe(op === 'correct' ? 'review' : 'refuse');
                } else if (op === 'unpin') {
                  expect(verdict).toBe(actor === 'lead' && pinnedBy === 'lead' ? 'apply' : 'refuse');
                } else if (!cwd) {
                  expect(verdict).toBe('review');
                } else {
                  expect(verdict).toBe(review ? 'review' : 'apply');
                }
              }
            }
          }
        }
      }
    }
  });

  it('keeps memoryNeedsReview() 100% compatible with legacy contract', () => {
    for (const actor of actors) {
      for (const cwd of scopes) {
        for (const review of bools) {
          for (const replacesUserNote of bools) {
            const expected = actor === 'user' ? false : !cwd ? true : review || replacesUserNote;
            expect(memoryNeedsReview({ actor, cwd, review, replacesUserNote })).toBe(expected);
          }
        }
      }
    }
  });

  it('counts only active and pending notes toward limit and expires archived notes at exact boundary', () => {
    expect(countsTowardLimit({ state: 'active' })).toBe(true);
    expect(countsTowardLimit({ state: 'pending' })).toBe(true);
    expect(countsTowardLimit({ state: 'archived' })).toBe(false);

    const day = 86_400_000;
    const t0 = 1_700_000_000_000;
    expect(archiveExpired({ state: 'archived', archivedAt: t0 }, t0 + 30 * day - 1, 30)).toBe(false);
    expect(archiveExpired({ state: 'archived', archivedAt: t0 }, t0 + 30 * day, 30)).toBe(true);
    expect(archiveExpired({ state: 'archived', archivedAt: t0 }, t0 + 100 * day, 0)).toBe(false);
    expect(archiveExpired({ state: 'active', archivedAt: t0 }, t0 + 100 * day, 30)).toBe(false);
  });
});

describe('RFC-001 M5: token-aware memory budget & grapheme-safe clipping', () => {
  it('calibrates estimateTokens() within [0.9x, 2.0x] of offline BPE and SentencePiece fixtures', () => {
    const fixture = JSON.parse(
      readFileSync(join(process.cwd(), 'test/fixtures/memory-token-calibration.json'), 'utf8'),
    ) as { samples: { name: string; text: string; bpeTokens: number; spTokens: number }[] };
    for (const s of fixture.samples) {
      const est = estimateTokens(s.text);
      expect(est, `${s.name} vs BPE`).toBeGreaterThanOrEqual(Math.floor(s.bpeTokens * 0.9));
      expect(est, `${s.name} vs BPE upper`).toBeLessThanOrEqual(Math.ceil(s.bpeTokens * 2.0));
      expect(est, `${s.name} vs SP`).toBeGreaterThanOrEqual(Math.floor(s.spTokens * 0.9));
      expect(est, `${s.name} vs SP upper`).toBeLessThanOrEqual(Math.ceil(s.spTokens * 2.0));
    }
  });

  it('keeps rendered English, Traditional Chinese, and mixed sections within both token and char budgets', () => {
    const wrapper = '<memory_notes>\n\n</memory_notes>';
    const corpora = [
      Array.from({ length: 20 }, (_, i) =>
        makeNote({ id: `en_${i}`, text: `English note ${i}: `.repeat(20), pinned: 'lead' }),
      ),
      Array.from({ length: 20 }, (_, i) =>
        makeNote({ id: `zh_${i}`, text: `繁體中文重要記憶內容第${i}筆，包含系統架構原則與限制。`.repeat(15), pinned: 'lead' }),
      ),
      Array.from({ length: 20 }, (_, i) =>
        makeNote({ id: `mx_${i}`, text: `Mixed 中英混排 note #${i} with durable_timers and SQLite FTS5. `.repeat(8), pinned: 'lead' }),
      ),
    ];
    for (const notes of corpora) {
      const res = fitSection(notes, {
        maxTokens: MEMORY_LIMITS.pinnedTokens,
        maxChars: MEMORY_LIMITS.pinnedChars,
        overheadTokens: estimateTokens(wrapper),
        render: (n, clip) => memoryLine(n, clip),
        clippable: (n) => n.pinned === 'user',
      });
      const rendered = `<memory_notes>\n${res.notes.map((e) => memoryLine(e.note, e.clipText)).join('\n')}\n</memory_notes>`;
      expect(estimateTokens(rendered)).toBeLessThanOrEqual(MEMORY_LIMITS.pinnedTokens);
      expect(res.chars).toBeLessThanOrEqual(MEMORY_LIMITS.pinnedChars);
    }
  });

  it('clips a rank-0 high-score long note on grapheme boundaries without splitting surrogate pairs, at most once', () => {
    const emojiRun = '🚀✨🧪👨‍👩‍👧‍👦中文記憶內容'.repeat(70);
    const notes = [
      makeNote({ id: 'm_top', text: emojiRun }),
      makeNote({ id: 'm_second', text: emojiRun }),
    ];
    const res = fitSection(notes, {
      maxTokens: 350,
      maxChars: MEMORY_LIMITS.recallChars,
      maxNotes: MEMORY_LIMITS.recallNotes,
      overheadTokens: 40,
      render: (n, clip) => memoryLine(n, clip),
      clippable: (_n, rank) => rank === 0,
    });
    expect(res.notes.length).toBe(1);
    expect(res.notes[0]!.clipped).toBe(true);
    expect(res.notes[0]!.clipText!.endsWith(CLIP_SUFFIX)).toBe(true);
    // No broken lone UTF-16 surrogates.
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(res.notes[0]!.clipText!)).toBe(false);
    expect(res.tokens).toBeLessThanOrEqual(350);
  });

  it('matches within() identically when maxTokens is Infinity (U6b)', () => {
    const notes = [
      makeNote({ id: 'm_1', text: 'a'.repeat(1200) }),
      makeNote({ id: 'm_2', text: 'b'.repeat(900) }),
      makeNote({ id: 'm_3', text: 'c'.repeat(500) }),
      makeNote({ id: 'm_4', text: 'd'.repeat(200) }),
    ];
    const expected = within(notes, 2000, 6).map((n) => n.id);
    const actual = fitSection(notes, {
      maxTokens: Infinity,
      maxChars: 2000,
      maxNotes: 6,
      overheadTokens: 0,
      render: (n, clip) => memoryLine(n, clip),
      clippable: () => false,
    }).notes.map((e) => e.note.id);
    expect(actual).toEqual(expected);
  });

  it('falls back cleanly to character cap when estimator throws', () => {
    const notes = [makeNote({ id: 'm_1', text: 'short note' })];
    const { included } = renderBudgetedMemoryLines(notes, {
      maxTokens: 500,
      maxChars: 1000,
      wrapper: '<recalled_memory></recalled_memory>',
      clippable: () => {
        throw new Error('boom');
      },
    });
    expect(included.map((n) => n.id)).toEqual(['m_1']);
  });
});
