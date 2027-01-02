import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/server/db';
import { llmTarget } from '../src/server/llmQuery';
import { LongTermMemory } from '../src/server/memory';
import { DIGEST_MIN_EVENTS, digestProactiveFeedback, parsePreferenceDigest } from '../src/server/proactiveMemory';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe('proactiveMemory implicit feedback → pending LongTermMemory digest', () => {
  it('parses preference JSON safely and enforces pending review on every proposed note', async () => {
    expect(parsePreferenceDigest('{"preferences": ["Prefer silent inbox in IDE windows", "short"]}')).toEqual([
      'Prefer silent inbox in IDE windows',
    ]);

    const dir = mkdtempSync(join(tmpdir(), 'relay-proact-mem-'));
    tmpDirs.push(dir);
    const db = openDatabase(join(dir, 'relay.db'));
    const settings = new SettingsStore(db);
    const store = new Store(db);
    const memory = new LongTermMemory(store, settings);

    const target = llmTarget(
      { apis: {}, endpoints: [{ id: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', models: ['qwen3:4b'] }] },
      'ollama/qwen3:4b',
    );

    // Below minimum events -> no LLM call and zero notes proposed.
    const small = await digestProactiveFeedback({
      rows: [
        {
          id: 'f1',
          createdAt: 1,
          appCategory: 'ide',
          kind: 'delegate',
          primaryDimension: 'execution',
          eventType: 'quick_dismiss',
        },
      ],
      buckets: [],
      target,
      memory,
      signal: new AbortController().signal,
      lang: 'en',
    });
    expect(small.proposed).toBe(0);

    // At threshold -> proposes notes that ALWAYS enter `pending` (even with review off).
    const rows = Array.from({ length: DIGEST_MIN_EVENTS }, (_, i) => ({
      id: `f_${i}`,
      createdAt: 1000 + i,
      appCategory: 'ide',
      kind: 'delegate' as const,
      primaryDimension: 'execution',
      eventType: 'quick_dismiss' as const,
      dwellMs: 800,
    }));

    const res = await digestProactiveFeedback({
      rows,
      buckets: [{ bucketKey: 'ide|delegate|execution', sampleCount: 15, emaScore: -0.8, contextWeight: 0.5, updatedAt: 2000 }],
      target,
      memory,
      signal: new AbortController().signal,
      lang: 'en',
      llmDeps: {
        send: async () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      preferences: [
                        'Avoid proactive popups in IDE windows unless repeated compiler errors persist.',
                        'Prefer ready-to-paste drafts in email clients.',
                      ],
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        net: { lookup: async () => ['127.0.0.1'] },
        relayPorts: () => [8787],
        own: () => ['127.0.0.1'],
      },
    });
    expect(res.proposed).toBe(2);
    expect(res.digestedIds).toHaveLength(DIGEST_MIN_EVENTS);
    const notes = store.memoryNotes();
    expect(notes).toHaveLength(2);
    expect(notes.every((n) => n.state === 'pending' && n.cwd === undefined)).toBe(true);

    // Re-proposing identical text deduplicates.
    expect(memory.proposePendingPreference('Prefer ready-to-paste drafts in email clients.')).toBeUndefined();
    db.close();
  });
});
