import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, type Database } from '../src/server/db';
import { Store } from '../src/server/store';
import { SettingsStore } from '../src/server/settings';
import { LongTermMemory } from '../src/server/memory';
import { clearMemoryPathCache, normalizeMemoryCwds, normalizeMemoryPath } from '../src/server/memoryScope';
import { cosineSimilarity, isLoopbackEmbeddingUrl } from '../src/server/memoryEmbeddings';
import { memorySearchTool } from '../src/server/memoryTools';
import { readConfig } from '../src/server/config';
import { validateLeadByKind, validateMemorySettings } from '../src/server/validate';
import type { Conversation, MemoryNote } from '../src/shared/types';

function makeConv(id: string, cwd: string): Conversation {
  const now = Date.now();
  return {
    id,
    title: id,
    createdAt: now,
    updatedAt: now,
    agents: [{ id: 'a1', name: 'Claude', provider: 'claude', role: 'Engineer' }],
    settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd },
    messages: [],
    agentState: {},
    worktrees: {},
  };
}

describe('P1 Wave 3 (M4, M1b, M7, B3)', () => {
  let tmp: string;
  let db: Database;
  let store: Store;
  let settings: SettingsStore;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'relay-wave3-'));
    db = openDatabase(join(tmp, 'relay.db'));
    store = new Store(db);
    settings = new SettingsStore(db);
    clearMemoryPathCache();
  });

  afterEach(() => {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
    clearMemoryPathCache();
  });

  describe('M4: normalized memory scope & project-group scope', () => {
    it('shares project notes across subdirs, symlinks, and git worktrees while hard-isolating unrelated repos', () => {
      const repoA = join(tmp, 'repo-a');
      const repoB = join(tmp, 'repo-b');
      mkdirSync(repoA, { recursive: true });
      mkdirSync(repoB, { recursive: true });
      execFileSync('git', ['init', '-q'], { cwd: repoA });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoA });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoA });
      writeFileSync(join(repoA, 'README.md'), 'hi\n');
      execFileSync('git', ['add', 'README.md'], { cwd: repoA });
      execFileSync('git', ['commit', '-qm', 'init'], { cwd: repoA });

      const subA = join(repoA, 'packages', 'api');
      mkdirSync(subA, { recursive: true });
      const wtA = join(tmp, 'repo-a-wt');
      execFileSync('git', ['worktree', 'add', '-q', '-b', 'feat', wtA], { cwd: repoA });
      const symA = join(tmp, 'repo-a-link');
      symlinkSync(repoA, symA);

      const normRepoA = normalizeMemoryPath(repoA);
      expect(normalizeMemoryPath(subA)).toBe(normRepoA);
      expect(normalizeMemoryPath(wtA)).toBe(normRepoA);
      expect(normalizeMemoryPath(symA)).toBe(normRepoA);
      expect(normalizeMemoryPath(repoB)).not.toBe(normRepoA);

      const mem = new LongTermMemory(store, settings);
      mem.updateSettings({ enabled: true });
      const note: MemoryNote = {
        id: 'm_repoa',
        text: 'Always run pnpm test before merging repo-a',
        cwd: subA,
        basis: 'checked',
        state: 'active',
        author: { kind: 'user' },
        createdAt: Date.now() - 10_000,
        updatedAt: Date.now() - 10_000,
      };
      store.saveMemoryNote(note);
      const saved = store.memoryNote('m_repoa')!;
      // Expand-contract: original cwd is preserved while normalizedCwd resolves to repo root
      expect(saved.cwd).toBe(subA);
      expect(saved.normalizedCwd).toBe(normRepoA);

      const convWt = makeConv('c_wt', wtA);
      const recalledWt = mem.recall(
        convWt,
        [
          {
            id: 'u1',
            author: { kind: 'user' },
            createdAt: Date.now(),
            parts: [{ type: 'text', text: 'Should I run pnpm test for repo-a?' }],
            status: 'done',
          },
        ],
        new Set(),
      );
      expect(recalledWt.map((n) => n.id)).toContain('m_repoa');

      // Hard isolation: unrelated repo-b must NEVER see repo-a's note
      const convB = makeConv('c_b', repoB);
      const recalledB = mem.recall(
        convB,
        [
          {
            id: 'u2',
            author: { kind: 'user' },
            createdAt: Date.now(),
            parts: [{ type: 'text', text: 'Should I run pnpm test for repo-a?' }],
            status: 'done',
          },
        ],
        new Set(),
      );
      expect(recalledB).toHaveLength(0);
    });

    it('supports group scope shared across threads of the same project group only', () => {
      const dir1 = join(tmp, 'dir1');
      const dir2 = join(tmp, 'dir2');
      const dirOther = join(tmp, 'dir-other');
      mkdirSync(dir1);
      mkdirSync(dir2);
      mkdirSync(dirOther);

      const g1 = { id: 'g1', name: 'Proj One', createdAt: Date.now(), task: { goal: 'Ship v1', root: dir1, since: Date.now() } };
      const g2 = { id: 'g2', name: 'Proj Two', createdAt: Date.now(), task: { goal: 'Ship v2', root: dirOther, since: Date.now() } };
      store.createGroup(g1);
      store.createGroup(g2);
      store.setTaskGroup(g1.id, true, 'Ship v1');
      store.setTaskGroup(g2.id, true, 'Ship v2');
      const c1 = makeConv('c1', dir1);
      const c2 = makeConv('c2', dir2);
      const cOther = makeConv('cOther', dirOther);
      store.create(c1);
      store.create(c2);
      store.create(cOther);
      store.moveToGroup(c1.id, g1.id);
      store.moveToGroup(c2.id, g1.id);
      store.moveToGroup(cOther.id, g2.id);

      const mem = new LongTermMemory(store, settings);
      mem.updateSettings({ enabled: true });
      const applied = mem.apply(
        c1,
        { id: 'm1', author: { kind: 'agent', agentId: 'a1' }, createdAt: Date.now(), parts: [], status: 'done' },
        { name: 'Claude', provider: 'claude' },
        [{ kind: 'remember', scope: 'group', basis: 'checked', text: 'Project One API uses GraphQL federation v2' }],
      );
      expect(applied[0]?.status).toBe('active');
      const saved = store.memoryNote(applied[0]!.id!)!;
      expect(saved.groupId).toBe(g1.id);
      expect(saved.cwd).toBeUndefined();

      const hitsC2 = mem.recall(
        c2,
        [
          {
            id: 'u1',
            author: { kind: 'user' },
            createdAt: Date.now(),
            parts: [{ type: 'text', text: 'How does GraphQL federation work here?' }],
            status: 'done',
          },
        ],
        new Set(),
      );
      expect(hitsC2.map((n) => n.id)).toContain(saved.id);

      const hitsOther = mem.recall(
        cOther,
        [
          {
            id: 'u2',
            author: { kind: 'user' },
            createdAt: Date.now(),
            parts: [{ type: 'text', text: 'How does GraphQL federation work here?' }],
            status: 'done',
          },
        ],
        new Set(),
      );
      expect(hitsOther).toHaveLength(0);
    });
  });

  describe('M1b: optional local-only vector recall & RRF fusion', () => {
    it('enforces loopback-only embedding URLs in config and validation', () => {
      expect(isLoopbackEmbeddingUrl('http://127.0.0.1:11434')).toBe(true);
      expect(isLoopbackEmbeddingUrl('http://localhost:8080/v1')).toBe(true);
      expect(isLoopbackEmbeddingUrl('http://[::1]:11434')).toBe(true);
      expect(isLoopbackEmbeddingUrl('https://api.openai.com/v1')).toBe(false);
      expect(isLoopbackEmbeddingUrl('http://10.0.0.5:11434')).toBe(false);
      expect(isLoopbackEmbeddingUrl('http://user:pass@127.0.0.1:11434')).toBe(false);

      const badCfg = readConfig({ RELAY_MEMORY_EMBEDDING_URL: 'https://example.com' });
      expect(badCfg.problems.some((p) => p.includes('RELAY_MEMORY_EMBEDDING_URL'))).toBe(true);

      expect(() =>
        validateMemorySettings({
          embedding: { enabled: true, provider: 'ollama', baseUrl: 'https://api.openai.com', model: 'text-embedding-3-small' },
        }),
      ).toThrow();
    });

    it('fuses lexical + local vector hits via RRF and gracefully degrades when local server is offline', async () => {
      const dir = join(tmp, 'vec');
      mkdirSync(dir);
      const conv = makeConv('c_vec', dir);
      store.create(conv);

      store.saveMemoryNote({
        id: 'm_sem',
        text: 'Use exponential backoff when retrying upstream RPC calls',
        cwd: dir,
        basis: 'checked',
        state: 'active',
        author: { kind: 'user' },
        createdAt: Date.now() - 5000,
        updatedAt: Date.now() - 5000,
      });

      const fakeVectors: Record<string, number[]> = {
        'network retry policy': [1, 0, 0],
        'Use exponential backoff when retrying upstream RPC calls': [0.95, 0.05, 0],
      };
      const mem = new LongTermMemory(store, settings, {}, async (_url, init) => {
        const body = JSON.parse(String(init.body)) as { prompt?: string };
        const vec = fakeVectors[body.prompt ?? ''] ?? [0, 1, 0];
        return { ok: true, status: 200, json: async () => ({ embedding: vec }) };
      });
      mem.updateSettings({
        enabled: true,
        embedding: { enabled: true, provider: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'nomic-embed-text' },
      });

      // Semantic query with zero lexical overlap still retrieves m_sem via local vector leg
      const hits = await mem.searchOnDemand(conv, 'network retry policy', 5);
      expect(hits.map((h) => h.id)).toContain('m_sem');
      expect(store.memoryEmbeddingsByIds(['m_sem']).get('m_sem')?.model).toBe('nomic-embed-text');

      // Offline embedding endpoint degrades gracefully back to lexical search without throwing
      const offlineMem = new LongTermMemory(store, settings, {}, async () => {
        throw new Error('ECONNREFUSED');
      });
      const lexHits = await offlineMem.searchOnDemand(conv, 'exponential backoff RPC', 5);
      expect(lexHits.map((h) => h.id)).toContain('m_sem');
      expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    });
  });

  describe('M7: memory_search MCP Gateway tool', () => {
    it('returns only active in-scope notes and never leaks pending, archived, or other-repo notes', async () => {
      const dirA = join(tmp, 'tool-a');
      const dirB = join(tmp, 'tool-b');
      mkdirSync(dirA);
      mkdirSync(dirB);
      const convA = makeConv('c_tool_a', dirA);
      store.create(convA);

      const now = Date.now();
      store.saveMemoryNote({
        id: 'm_act',
        text: 'Deploy staging with flyctl deploy',
        cwd: dirA,
        basis: 'checked',
        state: 'active',
        author: { kind: 'user' },
        createdAt: now,
        updatedAt: now,
      });
      store.saveMemoryNote({
        id: 'm_pend',
        text: 'Pending flyctl deploy secret',
        cwd: dirA,
        basis: 'inferred',
        state: 'pending',
        author: { kind: 'user' },
        createdAt: now,
        updatedAt: now,
      });
      store.saveMemoryNote({
        id: 'm_arch',
        text: 'Archived flyctl deploy note',
        cwd: dirA,
        basis: 'inferred',
        state: 'archived',
        author: { kind: 'user' },
        createdAt: now,
        updatedAt: now,
        archivedAt: now,
      });
      store.saveMemoryNote({
        id: 'm_other',
        text: 'Other repo flyctl deploy',
        cwd: dirB,
        basis: 'checked',
        state: 'active',
        author: { kind: 'user' },
        createdAt: now,
        updatedAt: now,
      });

      const mem = new LongTermMemory(store, settings);
      mem.updateSettings({ enabled: true });
      const tool = memorySearchTool(mem, store);
      expect(tool.tier).toBe('read');
      expect(tool.group).toBe('memory');

      const res = await tool.run!(
        { query: 'flyctl deploy', limit: 10 },
        {
          convId: convA.id,
          agentId: 'a1',
          agentName: 'Claude',
          messageId: 'msg1',
          cwd: dirA,
          permission: 'read-only',
          unattended: false,
          signal: new AbortController().signal,
        },
      );
      expect(res.text).toContain('m_act');
      expect(res.text).not.toContain('m_pend');
      expect(res.text).not.toContain('m_arch');
      expect(res.text).not.toContain('m_other');
    });
  });

  describe('B3: per-LeadRunKind model routing (zero hardcoded defaults)', () => {
    it('inherits global lead when unset and applies explicit per-kind overrides across restarts', () => {
      settings.setLead({ provider: 'claude', model: 'claude-sonnet' });
      expect(settings.leadFor('tidy')).toEqual({ provider: 'claude', model: 'claude-sonnet', effort: undefined, account: undefined });
      expect(settings.leadFor('name')).toEqual({ provider: 'claude', model: 'claude-sonnet', effort: undefined, account: undefined });

      const validated = validateLeadByKind({
        tidy: { provider: 'codex', model: 'gpt-5-mini' },
        name: { provider: 'claude', model: 'claude-haiku' },
      });
      settings.setLeadByKind(validated);
      expect(settings.leadFor('tidy').provider).toBe('codex');
      expect(settings.leadFor('tidy').model).toBe('gpt-5-mini');
      expect(settings.leadFor('name').model).toBe('claude-haiku');
      // Unconfigured kind still inherits global lead
      expect(settings.leadFor('review').provider).toBe('claude');
      expect(settings.leadFor('review').model).toBe('claude-sonnet');

      // Persisted across reload
      const reloaded = new SettingsStore(db);
      expect(reloaded.leadFor('tidy').provider).toBe('codex');
      expect(reloaded.view().leadByKind?.tidy?.model).toBe('gpt-5-mini');

      // Clearing an override returns to inheriting global lead
      reloaded.setLeadByKind({ tidy: null });
      expect(reloaded.leadFor('tidy').provider).toBe('claude');
      expect(normalizeMemoryCwds([tmp]).length).toBeGreaterThanOrEqual(1);
    });
  });
});
