import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { Orchestrator } from '../src/server/orchestrator';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import { ATTENTION_KINDS, ATTENTION_MAX_ITEMS, ATTENTION_PRIORITY, buildAttention, type AttentionSources } from '../src/shared/attention';
import {
  AlertTracker,
  NEEDS_KINDS,
  QUIET_ORIGINS,
  QUIET_PARTS,
  alertFor,
  failureKey,
  newConversationNews,
  normalizeFailure,
  quietOutcome,
  repeatFailureStep,
  seenAfter,
  type AlertState,
  type RunOutcomeFacts,
} from '../src/shared/notify';
import type { ConversationSummary, DurableRunOrigin, MessagePart, TaskBoard } from '../src/shared/types';

function quietFacts(over: Partial<RunOutcomeFacts> = {}): RunOutcomeFacts {
  return {
    origin: 'schedule',
    byUser: false,
    stoppedByUser: false,
    replies: [{ status: 'done', textPassed: true, quietParts: true, changedFiles: 0 }],
    checksFailed: false,
    leadReviewWritten: false,
    refusedApprovals: 0,
    quietRunsOff: false,
    ...over,
  };
}

describe('RFC-003 B7-1: quietOutcome() truth table & fail-closed red lines (U1, U1b, U1c)', () => {
  it('returns true only when every silence condition holds for a whitelisted origin', () => {
    for (const origin of QUIET_ORIGINS) {
      expect(quietOutcome(quietFacts({ origin }))).toBe(true);
    }
    const loudOrigins: DurableRunOrigin[] = ['user', 'manual_schedule', 'auto_fix', 'usage_reset'];
    for (const origin of loudOrigins) {
      expect(quietOutcome(quietFacts({ origin }))).toBe(false);
    }
  });

  it('never silences user-requested, stopped, new-need, checks-failed, lead-reviewed, or refused-approval runs', () => {
    expect(quietOutcome(quietFacts({ byUser: true }))).toBe(false);
    expect(quietOutcome(quietFacts({ stoppedByUser: true }))).toBe(false);
    expect(quietOutcome(quietFacts({ needNow: 'approval', needAtStart: undefined }))).toBe(false);
    expect(quietOutcome(quietFacts({ needNow: 'handback', needAtStart: 'answer' }))).toBe(false);
    // Same pre-existing need carried across run does NOT block silence if nothing else happened
    expect(quietOutcome(quietFacts({ needNow: 'answer', needAtStart: 'answer' }))).toBe(true);
    expect(quietOutcome(quietFacts({ checksFailed: true }))).toBe(false);
    expect(quietOutcome(quietFacts({ leadReviewWritten: true }))).toBe(false);
    expect(quietOutcome(quietFacts({ refusedApprovals: 1 }))).toBe(false);
    expect(quietOutcome(quietFacts({ quietRunsOff: true }))).toBe(false);
    expect(quietOutcome(quietFacts({ replies: [] }))).toBe(false);
  });

  it('rejects any reply with non-whitelisted parts even if text is [PASS] and changedFiles is 0 (U1b)', () => {
    const nonQuietTypes: MessagePart['type'][] = ['tool', 'approval', 'memory', 'task', 'outbox', 'command', 'schedule', 'steps', 'job'];
    for (const t of nonQuietTypes) {
      expect(QUIET_PARTS.includes(t)).toBe(false);
      expect(quietOutcome(quietFacts({ replies: [{ status: 'done', textPassed: true, quietParts: false, changedFiles: 0 }] }))).toBe(false);
    }
    expect(quietOutcome(quietFacts({ replies: [{ status: 'done', textPassed: true, quietParts: true, changedFiles: 1 }] }))).toBe(false);
    expect(quietOutcome(quietFacts({ replies: [{ status: 'error', textPassed: true, quietParts: true, changedFiles: 0 }] }))).toBe(false);
  });

  it('never hides NEEDS_KINDS behind lastSilent and preserves lastSilent across AlertTracker round-trips (U2)', () => {
    const before: AlertState = { running: true, lastReplyId: 'm1', lastStatus: 'done' };
    const seen = seenAfter(undefined, before);
    const quietDone: AlertState = { running: false, lastReplyId: 'm2', lastStatus: 'done', lastSilent: 'quiet-pass' };
    expect(alertFor(seen, quietDone)).toBeUndefined();
    expect(newConversationNews(quietDone)).toBeUndefined();

    // Every conversation-level need MUST still alert even if lastSilent is set!
    expect(alertFor(seen, { ...quietDone, waiting: true })).toBe('approval');
    expect(alertFor(seen, { ...quietDone, confirmTeam: true })).toBe('confirm');
    expect(alertFor(seen, { ...quietDone, asking: true })).toBe('answer');
    expect(alertFor(seen, { ...quietDone, blocked: true })).toBe('blocked');
    expect(alertFor(seen, { ...quietDone, handedBack: true })).toBe('handback');
    expect(NEEDS_KINDS).toContain('approval');

    // AlertTracker round-trip preserves lastSilent on Seen.state
    const afterSeen = seenAfter(seen, quietDone);
    expect(afterSeen.state.lastSilent).toBe('quiet-pass');

    const tracker = new AlertTracker(true);
    const baseSummary: ConversationSummary = {
      id: 'c1',
      title: 'Cron',
      createdAt: 1,
      updatedAt: 1,
      agents: [],
      running: false,
      lastReplyId: 'm1',
      lastStatus: 'done',
    };
    expect(tracker.next([baseSummary])).toEqual([]);
    // Quiet pass on new reply produces 0 alerts
    expect(tracker.next([{ ...baseSummary, lastReplyId: 'm2', lastStatus: 'done', lastSilent: 'quiet-pass' }])).toEqual([]);
    // Loud reply afterward alerts normally
    expect(tracker.next([{ ...baseSummary, lastReplyId: 'm3', lastStatus: 'done' }]).map((a) => a.kind)).toEqual(['done']);
  });
});

describe('RFC-003 B7-2: normalizeFailure(), failureKey(), and repeatFailureStep() (U3, U4)', () => {
  it('normalizes numbers, hex ids, and paths into the same failure key while separating distinct errors', () => {
    const k1 = failureKey({
      channel: 'run',
      source: 'sched_1',
      kind: 'reply',
      text: 'Failed at /tmp/run-9a8b7c6d/file.ts line 42 after 1200ms',
    });
    const k2 = failureKey({
      channel: 'run',
      source: 'sched_1',
      kind: 'reply',
      text: 'Failed at /var/log/run-11223344/other.ts line 99 after 5000ms',
    });
    const kDiffKind = failureKey({
      channel: 'run',
      source: 'sched_1',
      kind: 'auth',
      text: 'Failed at /tmp/run-9a8b7c6d/file.ts line 42 after 1200ms',
    });
    expect(k1).toBe(k2);
    expect(k1).toMatch(/^[0-9a-f]{16}$/);
    expect(k1).not.toBe(kDiffKind);
    expect(normalizeFailure('Error 500 at /a/b/c')).toContain('<path>');
  });

  it('alerts on first failure, silences repeats, resets on success, and alerts immediately on key change', () => {
    const s1 = repeatFailureStep(undefined, 'aaaa000011112222', 100);
    expect(s1.alert).toBe(true);
    expect(s1.next).toEqual({ key: 'aaaa000011112222', firstAt: 100, lastAt: 100, count: 1 });

    const s2 = repeatFailureStep(s1.next, 'aaaa000011112222', 200);
    expect(s2.alert).toBe(false);
    expect(s2.next?.count).toBe(2);

    const sDiff = repeatFailureStep(s2.next, 'bbbb000011112222', 300);
    expect(sDiff.alert).toBe(true);
    expect(sDiff.next?.count).toBe(1);

    const sOk = repeatFailureStep(sDiff.next, undefined, 400);
    expect(sOk.alert).toBe(false);
    expect(sOk.next).toBeUndefined();

    const sAgain = repeatFailureStep(sOk.next, 'bbbb000011112222', 500);
    expect(sAgain.alert).toBe(true);
  });
});

describe('RFC-003 B10: buildAttention() priority, dedupe, determinism, and latency (U5, U6, U7, R4)', () => {
  const mkConv = (id: string, over: Partial<ConversationSummary> = {}): ConversationSummary => ({
    id,
    title: `Thread ${id}`,
    createdAt: 100,
    updatedAt: 200,
    agents: [],
    running: false,
    ...over,
  });

  it('orders all 18 attention kinds strictly by ATTENTION_PRIORITY and dedupes stalled behind reply-timeout', () => {
    expect(ATTENTION_KINDS.length).toBe(18);
    expect(Object.values(ATTENTION_PRIORITY)).toEqual(Array.from({ length: 18 }, (_, i) => i + 1));

    const board: TaskBoard = {
      groupId: 'g1',
      name: 'Proj',
      goal: 'Ship',
      since: 1,
      updatedAt: 100,
      review: 'auto',
      waiting: {},
      automations: [],
      scheduleProposals: [],
      threads: [
        { id: 'c_timeout', title: 'Timeout Sender', stalled: 'awaiting-reply' },
        { id: 'c_stalled', title: 'Stalled Only', stalled: 'error' },
        { id: 'c_open_err', title: 'Open Err', openingError: 'boom' },
      ],
      cards: [],
      messages: [],
      links: [],
      pendingForUser: [
        {
          id: 'tm1',
          seq: 1,
          toUser: true,
          text: 'Need decision',
          createdAt: 120,
          from: { threadId: 'c_stalled', title: 'Stalled Only', name: 'Alice' },
        },
      ],
    };

    const src: AttentionSources = {
      conversations: [
        mkConv('c_app', { waiting: true, updatedAt: 500 }),
        mkConv('c_ans', { asking: true, updatedAt: 400 }),
        mkConv('c_conf', { confirmTeam: true, updatedAt: 450 }),
        mkConv('c_blk', { blocked: true, updatedAt: 350 }),
        mkConv('c_ph', { policyHandoff: true, updatedAt: 340 }),
        mkConv('c_rev', { handedBack: true, handBackReason: 'task-review', updatedAt: 300 }),
        mkConv('c_timeout', { handedBack: true, handBackReason: 'task-reply-timeout', updatedAt: 250 }),
        mkConv('c_hb', { handedBack: true, handBackReason: 'task-wakes', updatedAt: 260 }),
        mkConv('c_quiet', { lastStatus: 'done', lastSilent: 'quiet-pass', updatedAt: 600 }),
      ],
      boards: [{ groupId: 'g1', groupName: 'Proj', board }],
      replyTimeouts: [{ groupId: 'g1', seq: 9, from: 'c_timeout', to: 'c_other', toTitle: 'Beta', sentAt: 10, timedOutAt: 240 }],
      outbox: [{ id: 'ob1', conversationId: 'c_hb', title: 'Thread c_hb', summary: 'Send email', createdAt: 150 }],
      briefs: [{ id: 'n1', groupId: 'g1', title: 'Proj', detail: 'Brief ready', createdAt: 160 }],
      ledgerPending: [
        {
          id: 'pl_1',
          groupId: 'g1',
          groupName: 'Proj',
          category: 'decision',
          text: 'Deploy on GitHub Pages only',
          createdAt: 140,
          conversationId: 'c_stalled',
        },
      ],
      memoryReview: { count: 3, oldestAt: 90 },
      skillReview: [
        {
          id: 'ds_1',
          name: 'PR checklist',
          detail: 'Run format, typecheck, tests before PR',
          scope: 'global',
          proposalKind: 'new',
          at: 95,
        },
      ],
    };

    const d = buildAttention(src, { kind: 'all' }, 1000);
    expect(d.items.map((x) => x.kind)).toEqual([
      'approval',
      'confirm',
      'answer',
      'to-user',
      'task-review',
      'reply-timeout',
      'handback',
      'blocked',
      'handoff',
      'outbox',
      'ledger-review',
      'memory-review',
      'skill-review',
      'brief',
      'opening-error',
      'stalled',
    ]);
    const ledgerItem = d.items.find((x) => x.kind === 'ledger-review');
    expect(ledgerItem).toMatchObject({
      key: 'ledger-review:g1:pl_1',
      title: 'Proj',
      detail: 'Deploy on GitHub Pages only',
      ref: { groupId: 'g1', ledgerEntryId: 'pl_1', conversationId: 'c_stalled' },
    });
    const skillItem = d.items.find((x) => x.kind === 'skill-review');
    expect(skillItem).toMatchObject({
      key: 'skill-review:ds_1',
      title: 'PR checklist',
      ref: { distilledSkillId: 'ds_1' },
    });
    // c_timeout must NOT appear twice (stalled deduped behind reply-timeout)
    expect(d.items.filter((x) => x.ref.conversationId === 'c_timeout').map((x) => x.kind)).toEqual(['reply-timeout']);
    // Quiet conversation produces zero attention items
    expect(d.items.some((x) => x.ref.conversationId === 'c_quiet')).toBe(false);

    // Determinism across repeated runs
    const d2 = buildAttention(src, { kind: 'all' }, 1000);
    expect(d2).toEqual(d);
  });

  it('caps output at 50 items, records truncated count, and assembles 200 conversations well under 20 ms (R4)', () => {
    const conversations = Array.from({ length: 200 }, (_, i) =>
      mkConv(`c_${i}`, { handedBack: i < 80, handBackReason: 'task-wakes', updatedAt: 1000 + i }),
    );
    const t0 = performance.now();
    const d = buildAttention({ conversations, boards: [] }, { kind: 'all' }, 5000);
    const ms = performance.now() - t0;
    expect(d.items.length).toBe(ATTENTION_MAX_ITEMS);
    expect(d.truncated).toBe(30);
    expect(d.counts.handback).toBe(80);
    expect(ms).toBeLessThan(20);
  });

  it('persists messages.silent and alert_dedupe in SQLite cleanly (R3)', () => {
    const db = openDatabase(':memory:');
    const store = new Store(db);
    store.create({
      id: 'c_s',
      title: 'Sched',
      createdAt: 1,
      updatedAt: 1,
      settings: { cwd: '/repo', mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', approvals: 'deny', autoTeam: false },
      agents: [],
      messages: [
        {
          id: 'm_1',
          author: { kind: 'agent', agentId: 'a1' },
          createdAt: 2,
          status: 'done',
          silent: 'quiet-pass',
          parts: [{ type: 'text', text: '[PASS]' }],
        },
      ],
      agentState: {},
      worktrees: {},
    });
    const list = store.list(() => false);
    expect(list.find((c) => c.id === 'c_s')?.lastSilent).toBe('quiet-pass');

    store.saveAlertDedupe('c_s', 'run', { key: '0123456789abcdef', firstAt: 10, lastAt: 20, count: 2 });
    expect(store.alertDedupe('c_s', 'run')).toEqual({ key: '0123456789abcdef', firstAt: 10, lastAt: 20, count: 2 });
    store.saveAlertDedupe('c_s', 'run', undefined);
    expect(store.alertDedupe('c_s', 'run')).toBeUndefined();
    db.close();
  });

  it('surfaces pending project_ledger entries in Orchestrator.attentionDigest() across global and project scopes and clears once approved', () => {
    const db = openDatabase(':memory:');
    const store = new Store(db);
    const settings = new SettingsStore(db);
    const hub = new Hub();
    const orch = new Orchestrator(store, hub, settings);
    const groupId = 'g_demo';
    store.createGroup({ id: groupId, name: 'Deploy Demo' });
    store.setTaskGroup(groupId, true, 'Ship static site', 50);

    store.saveProjectLedgerEntry({
      id: 'pl_pend',
      groupId,
      category: 'decision',
      text: 'Deploy exclusively on GitHub Pages',
      state: 'pending',
      author: { kind: 'agent', name: 'Claude', provider: 'claude' },
      createdAt: 100,
      updatedAt: 100,
    });
    store.saveProjectLedgerEntry({
      id: 'pl_act',
      groupId,
      category: 'constraint',
      text: 'Already approved constraint',
      state: 'active',
      author: { kind: 'user' },
      createdAt: 90,
      updatedAt: 90,
    });

    const globalDigest = orch.attentionDigest({ kind: 'all' });
    expect(globalDigest.items.filter((i) => i.kind === 'ledger-review')).toEqual([
      expect.objectContaining({
        key: `ledger-review:${groupId}:pl_pend`,
        kind: 'ledger-review',
        title: 'Deploy Demo',
        detail: 'Deploy exclusively on GitHub Pages',
        ref: { groupId, ledgerEntryId: 'pl_pend' },
      }),
    ]);

    const projectDigest = orch.attentionDigest({ kind: 'project', groupId });
    expect(projectDigest.items.map((i) => i.key)).toEqual([`ledger-review:${groupId}:pl_pend`]);

    // Approving transitions state to active and immediately clears it from attentionDigest.
    store.saveProjectLedgerEntry({
      ...store.projectLedgerEntry('pl_pend')!,
      state: 'active',
      updatedAt: 200,
    });
    expect(orch.attentionDigest({ kind: 'all' }).items.filter((i) => i.kind === 'ledger-review')).toHaveLength(0);
    db.close();
  });
});
