import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { linkSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, type Database } from '../src/server/db';
import { Store } from '../src/server/store';
import { SettingsStore } from '../src/server/settings';
import { LongTermMemory, applyTidy } from '../src/server/memory';
import { LocalMemoryEmbeddings } from '../src/server/memoryEmbeddings';
import { Hub } from '../src/server/hub';
import { NativeFileWatcher } from '../src/server/watch';
import { readDetachedJobStatus, reconcileDetachedJobs } from '../src/server/jobs';
import { renderProjectLedgerBlock } from '../src/shared/projectLedger';
import { memoryNoteExpired, parseMemoryExpiry, splitMemory } from '../src/shared/memory';
import { admitRun, RUN_ENTRY_POINTS, RunAdmissionGate, shouldYieldSeat } from '../src/shared/runAdmission';
import type { Conversation, DetachedJobRecord, MemoryNote } from '../src/shared/types';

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

describe('P2 Wave 5 (M6, B9, B12, B13)', () => {
  let tmp: string;
  let db: Database;
  let store: Store;
  let settings: SettingsStore;

  beforeEach(() => {
    tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'relay-wave5-')));
    db = openDatabase(join(tmp, 'relay.db'));
    store = new Store(db);
    settings = new SettingsStore(db);
  });

  afterEach(() => {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  describe('M6: <remember> optional kind & expires (system archives, never hard-deletes)', () => {
    it('parses legacy and new kind/expires attributes and archives expired notes into M2 retention', () => {
      const now = 1_700_000_000_000;
      const legacy = splitMemory('<remember scope="project" basis="checked">Legacy syntax still works</remember>');
      expect(legacy.ops).toHaveLength(1);
      expect(legacy.ops[0]?.kind === 'remember' && legacy.ops[0].noteKind).toBeUndefined();

      const withAttrs = splitMemory(
        '<remember scope="project" basis="checked" kind="temporary" expires="7d">Staging cluster on branch feat-x</remember>',
      );
      expect(withAttrs.ops).toHaveLength(1);
      const op = withAttrs.ops[0]!;
      expect(op.kind).toBe('remember');
      if (op.kind === 'remember') {
        expect(op.noteKind).toBe('temporary');
        expect(op.expiresAt).toBeGreaterThan(Date.now());
      }
      expect(parseMemoryExpiry('24h', now)).toBe(now + 24 * 3_600_000);

      const mem = new LongTermMemory(store, settings);
      mem.updateSettings({ enabled: true });
      const created = mem.add({
        text: 'Temporary feature flag enabled until Friday',
        cwd: tmp,
        kind: 'temporary',
        expiresAt: now + 1000,
      });
      expect(created.kind).toBe('temporary');
      expect(created.expiresAt).toBe(now + 1000);
      expect(memoryNoteExpired(created, now)).toBe(false);
      expect(memoryNoteExpired(created, now + 1000)).toBe(true);

      // System archives expired note (NEVER hard-deletes) so user can restore it
      const archived = mem.archiveExpiredNotes(now + 1000);
      expect(archived).toBe(1);
      const after = store.memoryNote(created.id)!;
      expect(after.state).toBe('archived');
      expect(after.archivedAt).toBe(now + 1000);
      // User can restore within M2 retention window
      const restored = mem.edit(created.id, { state: 'active' });
      expect(restored.state).toBe('active');
    });
  });

  describe('B9: native OS file watcher & global SSE hub push', () => {
    it('watches a directory with debounce and degrades cleanly on invalid paths, plus broadcasts global SSE events', async () => {
      const hits: string[] = [];
      const watcher = new NativeFileWatcher((d) => hits.push(d), 30);
      expect(watcher.watchDir(tmp)).toBe(true);
      expect(watcher.watchedCount).toBe(1);
      await new Promise((r) => setTimeout(r, 60));
      writeFileSync(join(tmp, 'hello.txt'), 'world');
      for (let i = 0; i < 60 && !hits.includes(tmp); i++) {
        if (i === 15 || i === 35) writeFileSync(join(tmp, `hello-${i}.txt`), 'world');
        await new Promise((r) => setTimeout(r, 80));
      }
      expect(hits).toContain(tmp);
      // Non-existent path degrades gracefully without throwing
      expect(watcher.watchDir(join(tmp, 'does-not-exist-999'))).toBe(false);
      expect(watcher.isDegraded).toBe(true);
      watcher.close();
      expect(watcher.watchedCount).toBe(0);

      // Hub global SSE push
      const hub = new Hub();
      const events: string[] = [];
      const unsub = hub.subscribeGlobal((e) => events.push(`${e.type}:${e.groupId ?? ''}`));
      hub.emitGlobal({ type: 'board_changed', groupId: 'g1', at: Date.now() });
      hub.emitGlobal({ type: 'attention_changed', groupId: 'g1', at: Date.now() });
      unsub();
      expect(events).toEqual(['board_changed:g1', 'attention_changed:g1']);
    });
  });

  describe('B12: single global concurrency admission gate + human-wait seat yielding', () => {
    it('applies the exact same gate to ALL entry points (including follow-up, no bypass) and yields seats on human wait', async () => {
      // Every entry point obeys the exact same limit — follow-up NEVER bypasses (N16 rejected)
      for (const ep of RUN_ENTRY_POINTS) {
        expect(admitRun({ limit: 2, activeSeats: 2, entryPoint: ep, hasSeat: false })).toBe('queue');
        expect(admitRun({ limit: 2, activeSeats: 1, entryPoint: ep, hasSeat: false })).toBe('admit');
        expect(admitRun({ limit: 0, activeSeats: 99, entryPoint: ep, hasSeat: false })).toBe('admit');
      }
      expect(shouldYieldSeat({ waitingApproval: true, waitingUser: false })).toBe(true);
      expect(shouldYieldSeat({ waitingApproval: false, waitingUser: true })).toBe(true);
      expect(shouldYieldSeat({ waitingApproval: false, waitingUser: false })).toBe(false);

      const gate = new RunAdmissionGate();
      await gate.acquire('c1', 'user', 1);
      expect(gate.activeCount).toBe(1);

      let c2Admitted = false;
      const c2Promise = gate.acquire('c2', 'follow-up', 1).then(() => {
        c2Admitted = true;
      });
      await Promise.resolve();
      expect(c2Admitted).toBe(false);
      expect(gate.queuedCount).toBe(1);

      // c1 waits on human approval -> yields its seat immediately -> c2 admitted!
      expect(gate.yieldSeat('c1', 1)).toBe(true);
      await c2Promise;
      expect(c2Admitted).toBe(true);
      expect(gate.hasSeat('c2')).toBe(true);
      expect(gate.hasSeat('c1')).toBe(false);

      // c1 resumes -> waits in FIFO behind c2 -> once c2 releases, c1 reacquires
      let c1Resumed = false;
      const c1Resume = gate.reacquire('c1', 'resume', 1).then(() => {
        c1Resumed = true;
      });
      await Promise.resolve();
      expect(c1Resumed).toBe(false);
      gate.release('c2', 1);
      await c1Resume;
      expect(c1Resumed).toBe(true);
      gate.release('c1', 1);
      expect(gate.activeCount).toBe(0);
    });
  });

  describe('B13: detached background jobs surviving restart with O_NOFOLLOW & hardlink guards', () => {
    it('persists detached jobs, reconciles finished/alive/dead jobs across restart, and rejects symlinks/hardlinks', () => {
      const conv = makeConv('c_job', tmp);
      store.create(conv);
      const statusOk = join(tmp, 'status-ok.json');
      writeFileSync(statusOk, JSON.stringify({ exitCode: 0, endedAt: 5000 }));
      expect(readDetachedJobStatus(statusOk)).toEqual({ exitCode: 0, endedAt: 5000 });

      // Security: symlink and hardlink status files are rejected
      const symPath = join(tmp, 'status-sym.json');
      symlinkSync(statusOk, symPath);
      expect(readDetachedJobStatus(symPath)).toBeUndefined();
      const hardPath = join(tmp, 'status-hard.json');
      linkSync(statusOk, hardPath);
      expect(readDetachedJobStatus(hardPath)).toBeUndefined();

      const statusSingle = join(tmp, 'status-done.json');
      writeFileSync(statusSingle, JSON.stringify({ exitCode: 0, endedAt: 9999 }));

      const recDone: DetachedJobRecord = {
        id: 'job-done',
        conversationId: conv.id,
        messageId: 'm1',
        agentId: 'a1',
        name: 'Train model',
        pid: 999999,
        statusFile: statusSingle,
        outputFile: join(tmp, 'out.log'),
        cwd: tmp,
        wake: true,
        detached: true,
        startedAt: 1000,
        status: 'running',
      };
      const recAlive: DetachedJobRecord = {
        ...recDone,
        id: 'job-alive',
        pid: process.pid,
        statusFile: join(tmp, 'status-pending.json'),
      };
      store.saveBackgroundJob(recDone);
      store.saveBackgroundJob(recAlive);
      expect(store.runningBackgroundJobs(true)).toHaveLength(2);

      const outcomes: { id: string; status: string }[] = [];
      const { reconciled, stillRunning } = reconcileDetachedJobs(store.runningBackgroundJobs(true), (rec, outcome) => {
        store.updateBackgroundJobStatus(rec.id, outcome.status, outcome.exitCode, outcome.endedAt);
        outcomes.push({ id: rec.id, status: outcome.status });
      });
      expect(reconciled.map((r) => r.id)).toEqual(['job-done']);
      expect(stillRunning.map((r) => r.id)).toEqual(['job-alive']);
      expect(outcomes).toEqual([{ id: 'job-done', status: 'succeeded' }]);
      expect(store.runningBackgroundJobs(true).map((r) => r.id)).toEqual(['job-alive']);
    });
  });

  describe('Independent review security & correctness regression checks', () => {
    it('enforces redirect:error on local embeddings, escapes </project_ledger>, rejects cross-group merges, rejects invalid reply clock pairs, and rejects queued waiters on release', async () => {
      // 1. LocalMemoryEmbeddings passes redirect: 'error'
      let capturedRedirect: RequestRedirect | undefined;
      const emb = new LocalMemoryEmbeddings(store, async (_url, init) => {
        capturedRedirect = init.redirect;
        return { ok: true, status: 200, json: async () => ({ embedding: [0.1, 0.2] }) };
      });
      const vec = await emb.embed(
        { enabled: true, provider: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'nomic-embed-text' },
        'hello',
      );
      expect(vec).toEqual([0.1, 0.2]);
      expect(capturedRedirect).toBe('error');

      // 2. renderProjectLedgerBlock escapes embedded </project_ledger> tags
      const rendered = renderProjectLedgerBlock([
        {
          id: 'l1',
          groupId: 'g1',
          category: 'constraint',
          text: 'Never close </project_ledger> early',
          state: 'active',
          author: { kind: 'user' },
          createdAt: 1,
          updatedAt: 1,
        },
      ]);
      expect(rendered).toContain('&lt;/project_ledger>');
      expect(rendered.match(/<\/project_ledger>/g)).toHaveLength(1);

      // 3. applyTidy refuses merging notes across different project groups (groupId)
      const n1: MemoryNote = {
        id: 'm_g1',
        text: 'Group 1 convention',
        groupId: 'g1',
        basis: 'checked',
        state: 'active',
        author: { kind: 'agent', name: 'A', provider: 'claude' },
        createdAt: 10,
        updatedAt: 10,
      };
      const n2: MemoryNote = {
        id: 'm_g2',
        text: 'Group 2 convention',
        groupId: 'g2',
        basis: 'checked',
        state: 'active',
        author: { kind: 'agent', name: 'B', provider: 'claude' },
        createdAt: 20,
        updatedAt: 20,
      };
      const current = new Map<string, MemoryNote>([
        [n1.id, n1],
        [n2.id, n2],
      ]);
      const merged = applyTidy(
        [{ op: 'merge', ids: [n1.id, n2.id], text: 'Merged across groups' }],
        current,
        new Set([n1.id, n2.id]),
        'claude',
        100,
        false,
      );
      expect(merged.applied).toBe(0);

      // 4. SettingsStore.setLimits rejects expectReplyTimeoutHours <= expectReplyReminderHours
      const badLimits = settings.setLimits({ expectReplyReminderHours: 12, expectReplyTimeoutHours: 6 });
      expect('error' in badLimits).toBe(true);

      // 5. RunAdmissionGate.release() rejects queued waiter promises for that conversation
      const gate = new RunAdmissionGate();
      await gate.acquire('c_hold', 'user', 1);
      const queued = gate.acquire('c_wait', 'follow-up', 1);
      gate.release('c_wait', 1);
      await expect(queued).rejects.toThrow('released');
      gate.release('c_hold', 1);
    });
  });
});
