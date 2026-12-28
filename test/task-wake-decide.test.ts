import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/server/db';
import { Store } from '../src/server/store';
import {
  TASK_WAKE_RETRY_DELAYS,
  decideTaskWake,
  formatWakeHeader,
  mergeWakePayload,
  taskDelta,
  wakeReasonsOf,
  type TaskBoardView,
} from '../src/shared/taskWake';
import type { DurableRunOrigin } from '../src/shared/types';

describe('RFC-002: decideTaskWake() pure decision table (U1)', () => {
  const now = 1_700_000_000_000;
  const base = { now, batchMs: 3000, windowMs: 600_000, perWindow: 3, recentStarts: [] as number[] };

  it('never batches or rate-limits user actions (byUser or approved)', () => {
    const fullWindow = [now - 5000, now - 3000, now - 1000];
    expect(decideTaskWake({ ...base, cause: { kind: 'task-message' }, byUser: true, recentStarts: fullWindow })).toEqual({ do: 'now' });
    expect(decideTaskWake({ ...base, cause: { kind: 'approved' }, byUser: false, recentStarts: fullWindow })).toEqual({ do: 'now' });
  });

  it('batches task-message and reply-reminder within a fixed window keeping earliest pendingAt', () => {
    const first = decideTaskWake({ ...base, cause: { kind: 'task-message' }, byUser: false });
    expect(first).toEqual({ do: 'batch', wakeAt: now + 3000 });

    // Second message 1s later keeps original earliest wakeAt (no starvation)
    const second = decideTaskWake({
      ...base,
      now: now + 1000,
      cause: { kind: 'task-message' },
      byUser: false,
      pendingAt: now + 3000,
    });
    expect(second).toEqual({ do: 'batch', wakeAt: now + 3000 });

    // busy-end does not coalesce when under rate limit
    expect(decideTaskWake({ ...base, cause: { kind: 'busy-end' }, byUser: false })).toEqual({ do: 'now' });
  });

  it('defers instead of dropping when rolling window is full', () => {
    const starts = [now - 500_000, now - 200_000, now - 10_000];
    const d = decideTaskWake({ ...base, cause: { kind: 'task-message' }, byUser: false, recentStarts: starts });
    expect(d).toEqual({ do: 'defer', wakeAt: starts[0]! + 600_000, why: 'rate' });
  });

  it('applies escalating retry backoff for transient launch retries', () => {
    expect(decideTaskWake({ ...base, cause: { kind: 'retry', attempt: 1 }, byUser: false })).toEqual({
      do: 'defer',
      wakeAt: now + TASK_WAKE_RETRY_DELAYS[0],
      why: 'retry',
    });
    expect(decideTaskWake({ ...base, cause: { kind: 'retry', attempt: 3 }, byUser: false })).toEqual({
      do: 'defer',
      wakeAt: now + TASK_WAKE_RETRY_DELAYS[2],
      why: 'retry',
    });
  });
});

describe('RFC-002: coalesceTimer() semantics (U2, U7)', () => {
  it('merges pending payload keeping generation unchanged, and resets non-pending with generation + 1', () => {
    const db = openDatabase(':memory:');
    let t = 1_700_000_000_000;
    const store = new Store(db);
    // Insert a conversation row for FK
    store.create({
      id: 'c_1',
      title: 'T1',
      createdAt: t,
      updatedAt: t,
      settings: { cwd: '/repo', mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', approvals: 'deny', autoTeam: false },
      agents: [],
      messages: [],
      agentState: {},
      worktrees: {},
    });

    const t1 = store.durable.coalesceTimer({
      kind: 'task_wake',
      conversationId: 'c_1',
      dedupeKey: 'task-wake:c_1',
      wakeAt: t + 3000,
      merge: (prev) => mergeWakePayload(prev, { kind: 'task-message' }, t) as unknown as Record<string, unknown>,
    });
    expect(t1.generation).toBe(0);
    expect(t1.wakeAt).toBe(t + 3000);

    // Second pending coalesce keeps generation 0 and merges causes
    const t2 = store.durable.coalesceTimer({
      kind: 'task_wake',
      conversationId: 'c_1',
      dedupeKey: 'task-wake:c_1',
      wakeAt: t + 3000,
      merge: (prev) => mergeWakePayload(prev, { kind: 'reply-reminder', seq: 7 }, t + 1000) as unknown as Record<string, unknown>,
    });
    expect(t2.generation).toBe(0);
    expect((t2.payload as { causes: number; reasons: string[] }).causes).toBe(2);
    expect((t2.payload as { reasons: string[] }).reasons).toEqual(['task-message', 'reply-reminder']);

    // Claim the timer, then re-arm via coalesceTimer (rate-limit deferral U7)
    const claimed = store.durable.claimTimer(t2.id, t + 3500)!;
    expect(claimed.status).toBe('claimed');
    const deferred = store.durable.coalesceTimer({
      kind: 'task_wake',
      conversationId: 'c_1',
      dedupeKey: 'task-wake:c_1',
      wakeAt: t + 60_000,
      merge: (prev) => prev ?? claimed.payload,
    });
    expect(deferred.status).toBe('pending');
    expect(deferred.generation).toBe((claimed.generation ?? 0) + 1);

    // Stale fireClaims with old generation must NOT mark deferred timer as fired
    store.durable.fireClaims([{ id: claimed.id, generation: claimed.generation ?? 0 }]);
    expect(store.durable.timerByKey('task-wake:c_1')?.status).toBe('pending');
    db.close();
  });
});

describe('RFC-002 B2: wakeReasonsOf(), formatWakeHeader(), and taskDelta() (U3, U4)', () => {
  it('produces empty reasons for user origin and fixed canonical order for all system origins', () => {
    expect(wakeReasonsOf({ origin: 'user' })).toEqual([]);
    expect(formatWakeHeader([])).toBe('');

    const systemOrigins: DurableRunOrigin[] = [
      'manual_schedule',
      'schedule',
      'event',
      'webhook',
      'job',
      'auto_fix',
      'usage_reset',
      'project_wake',
    ];
    for (const origin of systemOrigins) {
      const reasons = wakeReasonsOf({ origin });
      expect(reasons.length).toBeGreaterThan(0);
      expect(formatWakeHeader(reasons, 2)).toMatch(/^<wake reasons="[a-z,-]+" messages="2"\/>$/);
    }
    expect(wakeReasonsOf({ origin: 'project_wake', causes: ['reply-reminder', 'task-message'], cutOff: true })).toEqual([
      'task-message',
      'reply-reminder',
      'resume',
    ]);
  });

  it('computes prioritized incremental taskDelta() and falls back to full on structural change or >10 rows', () => {
    const base: TaskBoardView = {
      goalDigest: 'g1',
      cards: {
        c1: { status: 'todo', title: 'API', thread: 't_self', v: 1 },
        c2: { status: 'todo', title: 'Docs', thread: 't_other', v: 1 },
      },
      threads: {
        t_self: { title: 'Backend', dependsOn: ['t_dep'] },
        t_dep: { title: 'Schema' },
        t_other: { title: 'UI' },
      },
      pendingForUser: 0,
    };

    expect(taskDelta(base, base, 't_self')).toEqual([]);

    const changed: TaskBoardView = {
      ...base,
      pendingForUser: 1,
      cards: {
        c1: { status: 'doing', title: 'API', thread: 't_self', v: 2 },
        c2: { status: 'done', title: 'Docs', thread: 't_other', v: 2 },
      },
      threads: {
        ...base.threads,
        t_dep: { title: 'Schema', finished: true },
      },
    };
    const rows = taskDelta(base, changed, 't_self');
    expect(Array.isArray(rows)).toBe(true);
    if (Array.isArray(rows)) {
      // Priority order: 0 (pendingForUser) -> 1 (self card) -> 2 (dep thread) -> 3 (other card)
      expect(rows.map((r) => r.priority)).toEqual([0, 1, 2, 3]);
    }

    // Structural goal change -> 'full'
    expect(taskDelta(base, { ...base, goalDigest: 'g2' }, 't_self')).toBe('full');

    // > 10 card changes -> 'full'
    const manyCards = { ...base.cards };
    for (let i = 0; i < 12; i++) manyCards[`cx_${i}`] = { status: 'todo', title: `Card ${i}`, v: 1 };
    expect(taskDelta(base, { ...base, cards: manyCards }, 't_self', 10)).toBe('full');
  });
});

describe('RFC-002 B5: postReplyReminder() field rules & reverse expectation preservation (U9)', () => {
  it('copies only the 3 permission columns, sets expect_reply=0, and never resolves reverse expectations', () => {
    const db = openDatabase(':memory:');
    const store = new Store(db);
    const now = 1_700_000_000_000;
    const mk = (id: string, title: string) =>
      store.create({
        id,
        title,
        createdAt: now,
        updatedAt: now,
        settings: { cwd: '/repo', mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', approvals: 'ask', autoTeam: false },
        agents: [],
        messages: [],
        agentState: {},
        worktrees: {},
      });
    mk('c_a', 'Alpha');
    mk('c_b', 'Beta');
    store.createGroup({ id: 'g_1', name: 'Proj' });
    store.setTaskGroup('g_1', true, 'Ship');
    store.moveToGroup('c_a', 'g_1');
    store.moveToGroup('c_b', 'g_1');

    // Alpha sends expect-reply to Beta with read-only + unattended provenance
    const orig = store.addTaskMessage('g_1', {
      from: { threadId: 'c_a', title: 'Alpha', name: 'Alice' },
      fromPermission: 'read-only',
      fromUnattended: 'sched_1',
      fromRefuseApprovals: true,
      to: { threadId: 'c_b', title: 'Beta' },
      text: 'Original secret agent text',
      expectReply: true,
    });
    // Also create a reverse expectation row directly to prove reminder never resolves it
    db.prepare(
      `INSERT INTO task_messages (id, group_id, from_conversation_id, from_title, from_name, to_conversation_id, to_title, to_user, text, expect_reply, reply_cycle, reply_resolved_at, created_at, history_order, held)
       VALUES ('tm_rev', ?, 'c_b', 'Beta', 'Bob', 'c_a', 'Alpha', 0, 'reverse wait', 1, 0, NULL, ?, 99, NULL)`,
    ).run('g_1', now + 1);

    const posted = store.postReplyReminder('g_1', orig.seq, 'Harness Relay reminder: "Alpha" is still waiting (#1)', now + 10_000);
    expect(posted).toBeDefined();
    const row = store.taskMessageRow('g_1', posted!.seq)!;
    expect(row.from_permission).toBe('read-only');
    expect(row.from_unattended).toBe('sched_1');
    expect(row.from_refuse_approvals).toBe(1);
    expect(row.expect_reply).toBe(0);
    expect(row.reply_cycle).toBe(0);
    expect(row.held).toBeNull();
    expect(row.reminder_of).toBe(orig.seq);
    expect(row.text).not.toContain('Original secret agent text');

    // Reverse expectation MUST remain unresolved!
    const rev = db.prepare("SELECT reply_resolved_at FROM task_messages WHERE id = 'tm_rev'").get() as { reply_resolved_at: number | null };
    expect(rev.reply_resolved_at).toBeNull();
    db.close();
  });
});
