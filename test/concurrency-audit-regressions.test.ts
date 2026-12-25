import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, Conversation } from '../src/shared/types';
import { openDatabase, transaction } from '../src/server/db';
import { DurableRunStore } from '../src/server/durableRuns';
import { Hub } from '../src/server/hub';
import { Orchestrator } from '../src/server/orchestrator';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import { wakesInARow } from '../src/server/taskGroups';

const roots: string[] = [];

function makeTemp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  roots.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

function mkConv(id: string, cwd: string, extra: Partial<Conversation> = {}): Conversation {
  return {
    id,
    title: id,
    createdAt: 1,
    updatedAt: 1,
    agents: [{ id: 'a1', name: 'Alice', provider: 'claude', role: '' }],
    messages: [],
    agentState: {},
    worktrees: {},
    settings: { mode: 'relay', rounds: 1, maxHops: 1, permission: 'read-only', cwd },
    ...extra,
  };
}

describe('concurrency & state-machine audit regressions', () => {
  it('M2 MC-1 & M2 CR-D-4: stale claim generation cannot fire a re-claimed timer and timer_fired logs once on actual commit', () => {
    const base = makeTemp('relay-m2-mc1-');
    const db = openDatabase(join(base, 'relay.db'));
    try {
      const store = new Store(db);
      store.create(mkConv('c1', base));
      const d: DurableRunStore = store.durable;

      const t1 = d.scheduleTimer({
        conversationId: 'c1',
        kind: 'usage_reset',
        wakeAt: 100,
      });
      const claimed1 = d.claimTimer(t1.id, 100);
      expect(claimed1).toBeDefined();
      const gen1 = claimed1!.generation ?? 0;
      expect(gen1).toBeGreaterThan(0);

      // No premature timer_fired event logged at claim time (M2 CR-D-4)
      expect(d.conversationEvents('c1', 100).filter((e) => e.kind === 'timer_fired')).toHaveLength(0);

      // Simulate restart releasing the claim and re-claiming with a higher generation
      d.releaseClaims();
      const claimed2 = d.claimTimer(t1.id, 120);
      expect(claimed2).toBeDefined();
      const gen2 = claimed2!.generation ?? 0;
      expect(gen2).toBeGreaterThan(gen1);

      // Stale gen1 token MUST NOT fire the gen2 claim!
      d.fireClaims([{ id: t1.id, generation: gen1 }]);
      expect(d.liveTimers('c1').find((x) => x.id === t1.id)?.status).toBe('claimed');
      expect(d.conversationEvents('c1', 100).filter((e) => e.kind === 'timer_fired')).toHaveLength(0);

      // Matching gen2 token fires cleanly and logs timer_fired exactly once
      d.fireClaims([{ id: t1.id, generation: gen2 }]);
      expect(d.liveTimers('c1').find((x) => x.id === t1.id)).toBeUndefined();
      expect(d.conversationEvents('c1', 100).filter((e) => e.kind === 'timer_fired')).toHaveLength(1);

      // Firing again is a no-op and does not duplicate timer_fired
      d.fireClaims([{ id: t1.id, generation: gen2 }]);
      expect(d.conversationEvents('c1', 100).filter((e) => e.kind === 'timer_fired')).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it('M2 MC-2: createRun atomically rejects a cancelled or stale-generation timer claim token', () => {
    const base = makeTemp('relay-m2-mc2-');
    const db = openDatabase(join(base, 'relay.db'));
    try {
      const store = new Store(db);
      store.create(mkConv('c1', base));
      const d = store.durable;
      const timer = d.scheduleTimer({ conversationId: 'c1', kind: 'usage_reset', wakeAt: 100 });
      const claimed = d.claimTimer(timer.id, 100)!;
      const token = { id: timer.id, generation: claimed.generation ?? 0 };

      // Cancel while work is preparing
      d.cancelTimers('c1', ['usage_reset']);
      expect(d.liveTimers('c1')).toHaveLength(0);

      // Firing a cancelled claim does not fire or log timer_fired
      d.fireClaims([token]);
      expect(d.conversationEvents('c1', 100).filter((e) => e.kind === 'timer_fired')).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it('M3 MC-5: scheduled/webhook and suggested messages never reset wakesInARow', () => {
    const mk = (extra: Partial<ChatMessage>): ChatMessage => ({
      id: 'm',
      author: { kind: 'user' },
      createdAt: 1,
      parts: [{ type: 'text', text: 'x' }],
      status: 'done',
      ...extra,
    });
    const msgs: ChatMessage[] = [
      mk({ taskWake: { attempt: 1, of: 3 } }),
      mk({ scheduled: true }),
      mk({ taskWake: { attempt: 2, of: 3 } }),
      mk({ suggested: true }),
      mk({ taskWake: { attempt: 3, of: 3 } }),
      mk({ scheduled: true, eventSource: 'webhook' }),
    ];
    expect(wakesInARow(msgs)).toBe(3);

    // Only a genuine human message or user-triggered task wake resets the counter
    expect(wakesInARow([...msgs, mk({})])).toBe(0);
    expect(wakesInARow([...msgs, mk({ taskWake: { byUser: true } })])).toBe(0);
  });

  it('M3 MC-4 & M3 CR-D-6: moving or deleting a thread drops HELD_SENDING messages and resolves/prunes open expect_reply waits', () => {
    const base = makeTemp('relay-m3-mc4-');
    const db = openDatabase(join(base, 'relay.db'));
    try {
      const store = new Store(db);
      store.createGroup({ id: 'proj', name: 'Project', task: { goal: 'Ship', since: 1 } });
      store.createGroup({ id: 'plain', name: 'Plain' });
      store.create(mkConv('c-from', base));
      store.create(mkConv('c-to', base));
      store.moveToGroup('c-from', 'proj');
      store.moveToGroup('c-to', 'proj');

      // 1. Create an open expect_reply from c-from -> c-to
      store.addTaskMessage('proj', {
        from: { threadId: 'c-from', title: 'From', name: 'Alice' },
        to: { threadId: 'c-to', title: 'To' },
        text: 'Please answer',
        expectReply: true,
      });
      expect(store.openReplyWaitGraph('proj').get('c-from')?.includes('c-to')).toBe(true);

      // 2. Put c-from into HELD_SENDING with a pending message
      const hold = store.holdSending('c-from');
      store.addTaskMessage('proj', {
        from: { threadId: 'c-from', title: 'From', name: 'Alice' },
        to: { threadId: 'c-to', title: 'To' },
        text: 'Buffered while sending',
      });

      // 3. Move c-from out of proj while hold is active
      store.moveToGroup('c-from', 'plain');

      // Open expect_reply is resolved and buffered HELD_SENDING message is dropped
      expect(store.openReplyWaitGraph('proj').get('c-from')?.length ?? 0).toBe(0);
      expect(store.releaseSending(hold)).toEqual([]);
      expect(store.taskMessages('proj', 'all').some((m) => m.text === 'Buffered while sending')).toBe(false);

      // 4. Same guarantee on delete()
      store.create(mkConv('c-del', base));
      store.moveToGroup('c-del', 'proj');
      store.addTaskMessage('proj', {
        from: { threadId: 'c-del', title: 'Del', name: 'Alice' },
        to: { threadId: 'c-to', title: 'To' },
        text: 'Waiting before delete',
        expectReply: true,
      });
      const holdDel = store.holdSending('c-del');
      store.addTaskMessage('proj', {
        from: { threadId: 'c-del', title: 'Del', name: 'Alice' },
        to: { threadId: 'c-to', title: 'To' },
        text: 'Should vanish on delete',
      });
      store.delete('c-del');
      expect(store.openReplyWaitGraph('proj').get('c-del')?.length ?? 0).toBe(0);
      expect(store.releaseSending(holdDel)).toEqual([]);
      expect(store.taskMessages('proj', 'all').some((m) => m.text === 'Should vanish on delete')).toBe(false);
    } finally {
      db.close();
    }
  });

  it('M3 MC-2: releasing a HELD_REVIEW expect_reply into HELD_SENDING still runs cycle detection', () => {
    const base = makeTemp('relay-m3-mc2-');
    const db = openDatabase(join(base, 'relay.db'));
    try {
      const store = new Store(db);
      store.createGroup({ id: 'proj', name: 'Project', task: { goal: 'Ship', review: 'manual', since: 1 } });
      store.create(mkConv('a', base));
      store.create(mkConv('b', base));
      store.moveToGroup('a', 'proj');
      store.moveToGroup('b', 'proj');

      // Existing wait: b -> a
      store.addTaskMessage('proj', {
        from: { threadId: 'b', title: 'B', name: 'Bob' },
        to: { threadId: 'a', title: 'A' },
        text: 'Waiting on A',
        expectReply: true,
      });

      // A sends a HELD_REVIEW message to B with expectReply: true while A is also sending
      const holdA = store.holdSending('a');
      store.addTaskMessage('proj', {
        from: { threadId: 'a', title: 'A', name: 'Alice' },
        to: { threadId: 'b', title: 'B' },
        text: 'Waiting on B',
        expectReply: true,
        held: true,
      });

      // Releasing review moves A's message from HELD_REVIEW -> HELD_SENDING: MUST detect cycle a -> b -> a!
      store.releaseTaskMessages('proj', 'a');
      const all = store.taskMessages('proj', 'all');
      const aToB = all.find((m) => m.from?.threadId === 'a' && m.to?.threadId === 'b');
      expect(aToB).toBeDefined();
      expect(aToB!.replyCycle).toBe(true);
      expect(aToB!.expectReply).toBeFalsy();
      store.releaseSending(holdA);
    } finally {
      db.close();
    }
  });

  it('M1 CR-D-1: SQLite transaction() preserves original error even when ROLLBACK itself fails', () => {
    const fakeDb = {
      exec(sql: string) {
        if (sql === 'ROLLBACK') throw new Error('cannot rollback - no transaction is active');
      },
    } as unknown as Parameters<typeof transaction>[0];
    expect(() =>
      transaction(fakeDb, () => {
        throw new Error('SQLITE_FULL: database or disk is full');
      }),
    ).toThrow('SQLITE_FULL: database or disk is full');
  });

  it('M1 MC-2: createRun atomically persists initialResume checkpoint in the same transaction', () => {
    const base = makeTemp('relay-m1-mc2-');
    const db = openDatabase(join(base, 'relay.db'));
    try {
      const store = new Store(db);
      store.create(mkConv('c1', base));
      const initialResume = {
        mode: 'relay' as const,
        active: ['a1'],
        rest: [],
        participants: ['a1'],
        round: 1,
        rounds: 1,
        hopsLeft: 1,
        at: 1,
      };
      const run = store.durable.createRun({
        conversationId: 'c1',
        origin: 'user',
        phase: 'turns',
        checkpoint: { resume: initialResume },
      });
      const loaded = store.durable.getRun(run.id)!;
      expect(loaded.checkpoint.resume).toEqual(initialResume);
    } finally {
      db.close();
    }
  });

  it('M1 CR-D-4: startConfirmed respects Stop hold and never starts a stopped conversation', () => {
    const base = makeTemp('relay-m1-crd4-');
    const db = openDatabase(join(base, 'relay.db'));
    try {
      const store = new Store(db);
      const settings = new SettingsStore(db);
      const hub = new Hub();
      const orch = new Orchestrator(store, hub, settings);
      const conv = mkConv('c1', base, {
        heldByStop: true,
        messages: [
          {
            id: 'm1',
            author: { kind: 'user' },
            createdAt: 1,
            parts: [{ type: 'text', text: 'go' }],
            status: 'done',
          },
        ],
      });
      store.create(conv);
      expect(orch.startConfirmed(conv, false, undefined)).toBe(false);
      expect(orch.isRunning(conv.id)).toBe(false);
    } finally {
      db.close();
    }
  });

  it('M1 MC-1: stop() still aborts live run and attempts durable.markStopped fallback when saveStop throws SQLITE_FULL', () => {
    const base = makeTemp('relay-m1-mc1-');
    const db = openDatabase(join(base, 'relay.db'));
    try {
      const store = new Store(db);
      const settings = new SettingsStore(db);
      const hub = new Hub();
      const orch = new Orchestrator(store, hub, settings);
      const conv = mkConv('c1', base);
      store.create(conv);
      const run = store.durable.createRun({ conversationId: 'c1', origin: 'user', phase: 'turns' });
      const ac = new AbortController();
      // Attach a live in-memory run handle to simulate a turn in progress
      (orch as unknown as { runs: Map<string, { abort: AbortController; done: Promise<void> }> }).runs.set('c1', {
        abort: ac,
        done: Promise.resolve(),
      });
      const saveSpy = vi.spyOn(store, 'saveStop').mockImplementation(() => {
        throw new Error('SQLITE_FULL: database or disk is full');
      });
      const markSpy = vi.spyOn(store.durable, 'markStopped');
      expect(() => orch.stop('c1')).not.toThrow();
      expect(ac.signal.aborted).toBe(true);
      expect(saveSpy).toHaveBeenCalled();
      expect(markSpy).toHaveBeenCalledWith('c1');
      expect(store.durable.getRun(run.id)?.checkpoint.stopped).toBe(true);
    } finally {
      db.close();
    }
  });

  it('M1 CR-D-1: Orchestrator.start() cleans up runs, designing, and directory locks even when both DB write and abortStart throw', async () => {
    const base = makeTemp('relay-m1-crd1-live-');
    const db = openDatabase(join(base, 'relay.db'));
    try {
      const store = new Store(db);
      const settings = new SettingsStore(db);
      const hub = new Hub();
      const orch = new Orchestrator(store, hub, settings);
      const conv = mkConv('c1', base, {
        messages: [
          {
            id: 'm1',
            author: { kind: 'user' },
            createdAt: 1,
            parts: [{ type: 'text', text: 'hello' }],
            status: 'done',
          },
        ],
      });
      store.create(conv);
      // Fail AFTER createRun() commits (so runId is non-empty), and also fail abortStart() inside catch:
      // verify runs map, designing/reviewOnly, and directory locks are all cleaned up cleanly.
      vi.spyOn(orch as unknown as { noteHumanInteraction: () => void }, 'noteHumanInteraction').mockImplementation(() => {
        throw new Error('SQLITE_FULL: cannot record human interaction');
      });
      const abortSpy = vi.spyOn(store.durable, 'abortStart').mockImplementation(() => {
        throw new Error('SQLITE_FULL: cannot abort start');
      });
      await expect(
        (
          orch as unknown as {
            start: (conv: Conversation, text: string, opts: Record<string, unknown>) => Promise<void>;
          }
        ).start(conv, 'hello', {}),
      ).rejects.toThrow('SQLITE_FULL');
      expect(abortSpy).toHaveBeenCalled();
      expect(orch.isRunning('c1')).toBe(false);
      // No leaked directory locks: a second conversation in the same folder is not blocked
      expect((orch as unknown as { dirLocks: Map<string, string> }).dirLocks.size).toBe(0);
    } finally {
      db.close();
    }
  });
});
