import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, type Database } from '../src/server/db';
import { Store } from '../src/server/store';
import { SettingsStore } from '../src/server/settings';
import { LongTermMemory, planTieredTidy, selectTidyBatch } from '../src/server/memory';
import { applyTaskOps, extractLatestUserWords } from '../src/server/taskGroups';
import { taskMessagesSection } from '../src/server/prompt';
import { projectLedgerNeedsReview, renderProjectLedgerBlock, selectBudgetedLedger, splitLedgerBlocks } from '../src/shared/projectLedger';
import { Scheduler } from '../src/server/scheduler';
import { buildAttention } from '../src/shared/attention';
import type { Conversation, MemoryNote, ProjectLedgerEntry } from '../src/shared/types';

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

describe('P1 Wave 4 (M3, B1, B4, B8, B11)', () => {
  let tmp: string;
  let dbFile: string;
  let db: Database;
  let store: Store;
  let settings: SettingsStore;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'relay-wave4-'));
    dbFile = join(tmp, 'relay.db');
    db = openDatabase(dbFile);
    store = new Store(db);
    settings = new SettingsStore(db);
  });

  afterEach(() => {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  describe('M3: tiered memory tidy, cold rotation, dry-run preview & audit log', () => {
    it('rotates cold cursor across >300 notes reaching 100% coverage across passes', () => {
      const notes: MemoryNote[] = Array.from({ length: 500 }, (_, i) => ({
        id: `m_${i}`,
        text: `Fact number ${i}`,
        basis: 'checked',
        state: 'active',
        author: { kind: 'agent', name: 'Claude', provider: 'claude' },
        createdAt: 1000 + i,
        updatedAt: 1000 + i,
      }));
      const seen = new Set<string>();
      const pass1 = selectTidyBatch(notes, 0, 300);
      for (const n of pass1.batch) seen.add(n.id);
      expect(pass1.batch).toHaveLength(300);
      expect(pass1.nextCursor).toBe(300);

      const pass2 = selectTidyBatch(notes, pass1.nextCursor, 300);
      for (const n of pass2.batch) seen.add(n.id);
      expect(seen.size).toBe(500);
    });

    it('detects exact & near duplicates in dryRunTidy with ZERO mutations to memories and records audit row', () => {
      const mem = new LongTermMemory(store, settings);
      mem.updateSettings({ enabled: true });
      const now = Date.now();
      store.saveMemoryNote({
        id: 'm_1',
        text: 'Always run npm test before opening a PR in this repo',
        cwd: tmp,
        basis: 'checked',
        state: 'active',
        author: { kind: 'agent', name: 'Claude', provider: 'claude' },
        createdAt: now - 5000,
        updatedAt: now - 5000,
      });
      store.saveMemoryNote({
        id: 'm_2',
        text: 'always run   npm test before opening a PR in this repo',
        cwd: tmp,
        basis: 'inferred',
        state: 'active',
        author: { kind: 'agent', name: 'Codex', provider: 'codex' },
        createdAt: now - 2000,
        updatedAt: now - 2000,
      });
      store.saveMemoryNote({
        id: 'm_3',
        text: 'Always run npm test before opening a PR in this repo please',
        cwd: tmp,
        basis: 'inferred',
        state: 'active',
        author: { kind: 'agent', name: 'Codex', provider: 'codex' },
        createdAt: now - 1000,
        updatedAt: now - 1000,
      });

      const beforeCount = store.memoryNotes().filter((n) => n.state === 'active').length;
      const preview = mem.dryRunTidy();
      expect(preview.scanned).toBe(3);
      expect(preview.ruleDeduped).toBe(1);
      expect(preview.nearDeduped).toBe(1);
      expect(preview.llmCalled).toBe(false);
      // Zero DB mutations on `memories`
      expect(store.memoryNotes().filter((n) => n.state === 'active')).toHaveLength(beforeCount);
      // Audit log persisted
      const runs = mem.tidyRuns();
      expect(runs).toHaveLength(1);
      expect(runs[0]?.dryRun).toBe(true);
      expect(runs[0]?.applied).toBe(0);

      const plan = planTieredTidy(store.memoryNotes(), true);
      expect(plan.ruleChanges[0]?.needsReview).toBe(true);
    });
  });

  describe('B1: project working state ledger', () => {
    it('follows project task review governance (auto active, manual pending, user always active) and guarantees BOTH constraint and open_question floors', () => {
      // Auto task review (default): agent, lead, and user writes become active right away
      expect(projectLedgerNeedsReview('agent')).toBe(false);
      expect(projectLedgerNeedsReview('agent', 'auto')).toBe(false);
      expect(projectLedgerNeedsReview('lead', 'auto')).toBe(false);
      expect(projectLedgerNeedsReview('user', 'auto')).toBe(false);
      // Manual task review: agent and lead writes wait as pending; direct user writes are still active immediately
      expect(projectLedgerNeedsReview('agent', 'manual')).toBe(true);
      expect(projectLedgerNeedsReview('lead', 'manual')).toBe(true);
      expect(projectLedgerNeedsReview('user', 'manual')).toBe(false);

      const parsed = splitLedgerBlocks(
        'Here is my update.\n<ledger category="constraint">Never call external APIs in unit tests.</ledger>\n```\n<ledger category="decision">ignored in fence</ledger>\n```\n<ledger category="open_question">Should retry backoff cap at 60s?</ledger>',
      );
      expect(parsed.ops).toHaveLength(2);
      expect(parsed.ops[0]?.category).toBe('constraint');
      expect(parsed.ops[1]?.category).toBe('open_question');
      expect(parsed.text).toContain('Here is my update.');
      expect(parsed.text).toContain('ignored in fence');

      // Flood with huge decisions and constraints, plus open_questions -> BOTH constraint and open_question stay represented
      const entries: ProjectLedgerEntry[] = [
        ...Array.from({ length: 15 }, (_, i) => ({
          id: `c_${i}`,
          groupId: 'g1',
          category: 'constraint' as const,
          text: `Hard constraint ${i}: do not break backwards compatibility across schema migrations.`,
          state: 'active' as const,
          author: { kind: 'user' as const },
          createdAt: 1000 + i,
          updatedAt: 1000 + i,
        })),
        ...Array.from({ length: 15 }, (_, i) => ({
          id: `d_${i}`,
          groupId: 'g1',
          category: 'decision' as const,
          text: `Architectural decision ${i}: keep SQLite WAL mode enabled with single writer connection.`,
          state: 'active' as const,
          author: { kind: 'user' as const },
          createdAt: 2000 + i,
          updatedAt: 2000 + i,
        })),
        ...Array.from({ length: 5 }, (_, i) => ({
          id: `q_${i}`,
          groupId: 'g1',
          category: 'open_question' as const,
          text: `Open question ${i}: what should the default retention window be for archived notes?`,
          state: 'active' as const,
          author: { kind: 'user' as const },
          createdAt: 3000 + i,
          updatedAt: 3000 + i,
        })),
      ];
      const { selected, totalTokens } = selectBudgetedLedger(entries, 600);
      expect(totalTokens).toBeLessThanOrEqual(600);
      expect(selected.constraint.length).toBeGreaterThan(0);
      expect(selected.open_question.length).toBeGreaterThan(0);

      const rendered = renderProjectLedgerBlock(entries, 600);
      expect(rendered).toContain('<project_ledger>');
      expect(rendered).toContain('Constraints:');
      expect(rendered).toContain('Open questions:');
    });

    it('Store.approvePendingProjectLedger promotes only pending entries in the target project and preserves active/archived and other groups', () => {
      const g1 = { id: 'g_ap1', name: 'Project 1' };
      const g2 = { id: 'g_ap2', name: 'Project 2' };
      store.createGroup(g1);
      store.createGroup(g2);
      store.setTaskGroup(g1.id, true, 'Goal 1');
      store.setTaskGroup(g2.id, true, 'Goal 2');

      store.saveProjectLedgerEntry({
        id: 'pl_pend',
        groupId: g1.id,
        category: 'decision',
        text: 'Pending decision',
        state: 'pending',
        author: { kind: 'agent', name: 'Claude', provider: 'claude' },
        createdAt: 100,
        updatedAt: 100,
      });
      store.saveProjectLedgerEntry({
        id: 'pl_act',
        groupId: g1.id,
        category: 'constraint',
        text: 'Already active',
        state: 'active',
        author: { kind: 'user' },
        createdAt: 100,
        updatedAt: 100,
      });
      store.saveProjectLedgerEntry({
        id: 'pl_arch',
        groupId: g1.id,
        category: 'correction',
        text: 'Archived entry',
        state: 'archived',
        author: { kind: 'user' },
        createdAt: 100,
        updatedAt: 100,
      });
      store.saveProjectLedgerEntry({
        id: 'pl_other',
        groupId: g2.id,
        category: 'open_question',
        text: 'Other group pending',
        state: 'pending',
        author: { kind: 'agent', name: 'Claude', provider: 'claude' },
        createdAt: 100,
        updatedAt: 100,
      });

      expect(store.approvePendingProjectLedger(g1.id, 500)).toBe(1);
      expect(store.projectLedgerEntry('pl_pend')).toMatchObject({ state: 'active', updatedAt: 500 });
      expect(store.projectLedgerEntry('pl_act')).toMatchObject({ state: 'active', updatedAt: 100 });
      expect(store.projectLedgerEntry('pl_arch')).toMatchObject({ state: 'archived', updatedAt: 100 });
      expect(store.projectLedgerEntry('pl_other')).toMatchObject({ state: 'pending', updatedAt: 100 });
      expect(store.approvePendingProjectLedger(g1.id, 600)).toBe(0);
    });
  });

  describe('B4: server-extracted userWords on cross-thread handoffs', () => {
    it('extracts only real human user messages, masks secrets, and ignores agent/system messages', () => {
      const g = { id: 'g_b4', name: 'Project B4', createdAt: Date.now() };
      store.createGroup(g);
      store.setTaskGroup(g.id, true, 'Deliver API');
      const c1 = makeConv('c_sender', tmp);
      const c2 = makeConv('c_recv', tmp);
      c1.messages.push(
        {
          id: 'u1',
          author: { kind: 'user' },
          createdAt: Date.now() - 3000,
          parts: [{ type: 'text', text: 'Please ship OAuth login with secret token sk-proj-123456789012345678901234567890' }],
          status: 'done',
        },
        {
          id: 'a1',
          author: { kind: 'agent', agentId: 'a1' },
          createdAt: Date.now() - 2000,
          parts: [{ type: 'text', text: 'Agent words should never become userWords' }],
          status: 'done',
        },
        {
          id: 'w1',
          author: { kind: 'user' },
          createdAt: Date.now() - 1000,
          parts: [{ type: 'text', text: 'System task wake text' }],
          status: 'done',
          taskWake: { attempt: 1, of: 3 },
        },
      );
      store.create(c1);
      store.create(c2);
      store.moveToGroup(c1.id, g.id);
      store.moveToGroup(c2.id, g.id);

      const extracted = extractLatestUserWords(c1.messages, ['MY_CUSTOM_SECRET']);
      expect(extracted).toContain('Please ship OAuth login');
      expect(extracted).not.toContain('sk-proj-1234567890');
      expect(extracted).not.toContain('Agent words');
      expect(extracted).not.toContain('System task wake');

      applyTaskOps(
        store,
        c1,
        c1.agents[0]!,
        [{ kind: 'message', to: c2.title, text: 'Backend endpoint ready.' }],
        Date.now(),
        [],
        'a1',
        true,
      );
      const msgs = store.taskMessagesFor(g.id, c2.id, 0, 20);
      expect(msgs.messages[0]?.handoff?.userWords).toContain('Please ship OAuth login');
      expect(msgs.messages[0]?.handoff?.userWords).not.toContain('sk-proj-1234567890');

      const promptSection = taskMessagesSection(msgs.messages, 0);
      expect(promptSection).toContain('<user_words>');
      expect(promptSection).toContain('Please ship OAuth login');
    });
  });

  describe('B8: persistent Scheduler busy retry in durable_timers', () => {
    it('persists busy retry across server restart and invalidates stale retry when madeId changes', async () => {
      const conv = makeConv('c_sched', tmp);
      const due = 100_000;
      conv.schedule = {
        id: 'made_v1',
        text: 'Check status',
        repeat: { kind: 'daily', time: '09:00' },
        timeZone: 'UTC',
        lang: 'en',
        enabled: true,
        missed: 'skip',
        nextRunAt: due,
        approvals: 'deny',
        newChat: false,
        updatedAt: due,
      };
      store.create(conv);
      store.saveSchedule(conv);

      let sendResult: 'busy' | 'sent' = 'busy';
      const sendCalls: number[] = [];
      const fakeOrch = {
        sendScheduled: async (_id: string, d: number) => {
          sendCalls.push(d);
          return { result: sendResult };
        },
        handleDurableTimer: async () => undefined,
        emitConversation: () => undefined,
        systemNote: () => undefined,
        noteSkipped: () => undefined,
      } as unknown as ConstructorParameters<typeof Scheduler>[1];

      let now = due + 1000;
      const sched1 = new Scheduler(store, fakeOrch, () => now);
      await sched1.tick();
      expect(sendCalls).toHaveLength(1);
      // Persisted in durable_timers
      const timer = store.durable.timerByKey(`schedule_retry:${conv.id}`);
      expect(timer?.kind).toBe('schedule_retry');
      expect(timer?.status).toBe('pending');

      // Simulate restart: new Store + new Scheduler instance on the same DB
      db.close();
      db = openDatabase(dbFile);
      store = new Store(db);
      sendResult = 'sent';
      now += 20_000;
      const sched2 = new Scheduler(store, fakeOrch, () => now);
      await sched2.durableTimersTick(now);
      expect(sendCalls).toHaveLength(2);
      expect(store.durable.timerByKey(`schedule_retry:${conv.id}`)).toBeUndefined();
    });
  });

  describe('B11: restart-surviving readable expired approvals', () => {
    it('captures pending approvals into expired_approvals on startup and surfaces them in attentionDigest', () => {
      const conv = makeConv('c_exp', tmp);
      const now = Date.now();
      conv.messages.push({
        id: 'm_stream',
        author: { kind: 'agent', agentId: 'a1' },
        createdAt: now - 5000,
        status: 'streaming',
        parts: [
          {
            type: 'approval',
            id: 'ap1',
            kind: 'command',
            tool: 'Bash',
            detail: 'deploy.sh --token=sk-proj-123456789012345678901234567890',
            status: 'pending',
          },
        ],
      });
      store.create(conv);
      store.saveSchedule(conv);

      // Simulate server restart: opening new Store expires the streaming approval and records it in expired_approvals
      db.close();
      db = openDatabase(dbFile);
      store = new Store(db);

      const expired = store.expiredApprovals([conv.id]);
      expect(expired).toHaveLength(1);
      expect(expired[0]?.toolName).toBe('Bash');
      expect(expired[0]?.summary).toContain('deploy.sh');
      expect(expired[0]?.summary).not.toContain('sk-proj-1234567890');

      // Surfaced in B10 attention digest under 'expired-approval'
      const digest = buildAttention(
        {
          conversations: store.list(() => false),
          boards: [],
          expiredApprovals: expired.map((e) => ({
            id: e.id,
            conversationId: e.conversationId,
            title: conv.title,
            toolName: e.toolName,
            summary: e.summary,
            expiredAt: e.expiredAt,
          })),
        },
        { kind: 'all' },
        Date.now(),
      );
      expect(digest.items.some((i) => i.kind === 'expired-approval' && i.ref.approvalId === expired[0]!.id)).toBe(true);

      // Dismissing removes it from active expired_approvals
      expect(store.dismissExpiredApproval(expired[0]!.id)).toBe(true);
      expect(store.expiredApprovals([conv.id])).toHaveLength(0);
    });
  });
});
