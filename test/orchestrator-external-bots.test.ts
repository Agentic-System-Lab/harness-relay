/*
 * Real Orchestrator runtime integration tests for External Bots:
 * - Approve for me (`approvals: 'auto'`) pre-reviewing routine commands on `externalBot: true` runs
 *   without emitting `task.needs_user`, while keeping autonomous budget attribution (`msg.autonomous`).
 * - Human-granted sandboxed `conv.allowRules` applying on subsequent `externalBot: true` turns.
 * - Parallel-mode approval-wait webhook coalescing (one `task.needs_user` while multiple teammates wait;
 *   never resetting `notifiedApprovalWait` while another teammate is still pending).
 * - Live `maxPermission` ceiling downgrades clamping queued/in-flight bot runs (`full` -> `read-only`,
 *   `auto` -> `edit`/`read-only` disabling Approve-for-me and honoring `approvals: 'deny'`).
 * - Queued follow-up `send(..., { externalBot: true })` preserving bot & autonomous provenance.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONFIG } from '../src/server/config';
import { agentMessages, calls, conversation, fake, finish, orchestrator, settings, store } from './orchestrator-harness';

type BotEv = {
  clientId: string;
  conversationId: string;
  title: string;
  status: 'done' | 'needs_user' | 'error' | 'budget_exceeded';
  summary: string;
  urgent: boolean;
};

const botConv = (overrides: Parameters<typeof conversation>[0] = {}) => {
  const conv = conversation(overrides);
  conv.botSource = { clientId: 'bot-1', name: 'Claude Duet', preset: 'claude-duet' };
  store.saveMeta(conv);
  return conv;
};

describe('Orchestrator external-bot runtime behavior', () => {
  it('runs Approve-for-me lead review on externalBot turns without emitting needs_user and keeps autonomous attribution', async () => {
    settings.setExternalBotsSettings({ enabled: true, maxPermission: 'auto', approvals: 'ask' });
    const conv = botConv({ mode: 'roundtable', rounds: 1, permission: 'edit', approvals: 'auto' });
    const events: BotEv[] = [];
    const off = orchestrator.onExternalBotEvent((ev) => events.push(ev));

    let asked = false;
    fake.inTurn = async (name, o) => {
      if (name === 'Alice' && !asked && o.requestApproval) {
        asked = true;
        const ans = await o.requestApproval({ kind: 'command', tool: 'Bash', command: 'git status', detail: 'git status' });
        expect(ans.allow).toBe(true);
      }
    };

    try {
      await orchestrator.send(conv.id, 'Inspect git status', undefined, false, undefined, { externalBot: true });
      await finish(conv.id);

      // Lead reviewer ran Approve-for-me and approved without notifying external bot of needs_user.
      expect(calls.some((c) => c.name === 'approver')).toBe(true);
      expect(events.filter((e) => e.status === 'needs_user')).toHaveLength(0);
      expect(events.filter((e) => e.status === 'done')).toHaveLength(1);
      // Replies remain marked autonomous for the rolling-24h budget safety net.
      const replies = agentMessages(conv);
      expect(replies.length).toBeGreaterThan(0);
      expect(replies.every((m) => m.autonomous === true)).toBe(true);
    } finally {
      off();
    }
  });

  it('applies human-granted sandboxed conv.allowRules on externalBot turns', async () => {
    settings.setExternalBotsSettings({ enabled: true, maxPermission: 'edit', approvals: 'ask' });
    const conv = botConv({ mode: 'roundtable', rounds: 1, permission: 'edit' });
    conv.allowRules = [{ kind: 'command', key: 'git status' }];
    store.saveMeta(conv);

    const events: BotEv[] = [];
    const off = orchestrator.onExternalBotEvent((ev) => events.push(ev));

    let allowed = false;
    fake.inTurn = async (name, o) => {
      if (name === 'Alice' && o.requestApproval) {
        const ans = await o.requestApproval({ kind: 'command', tool: 'Bash', command: 'git status', detail: 'git status' });
        allowed = ans.allow;
      }
    };

    try {
      await orchestrator.send(conv.id, 'Check status again', undefined, false, undefined, { externalBot: true });
      await finish(conv.id);

      expect(allowed).toBe(true);
      expect(events.filter((e) => e.status === 'needs_user')).toHaveLength(0);
      expect(events.filter((e) => e.status === 'done')).toHaveLength(1);
    } finally {
      off();
    }
  });

  it('coalesces parallel-mode approval waits into a single needs_user event until all teammates are answered', async () => {
    settings.setExternalBotsSettings({ enabled: true, maxPermission: 'edit', approvals: 'ask' });
    const conv = botConv({ mode: 'parallel', rounds: 1, permission: 'edit' });
    const events: BotEv[] = [];
    const off = orchestrator.onExternalBotEvent((ev) => events.push(ev));

    let resolveBothWaiting!: () => void;
    const bothWaiting = new Promise<void>((r) => {
      resolveBothWaiting = r;
    });
    let pendingCount = 0;

    let aSecondAsked = false;
    fake.inTurn = async (name, o) => {
      if (!o.requestApproval) return;
      if (name === 'Alice') {
        const p1 = o.requestApproval({ kind: 'command', tool: 'Bash', command: 'npm install left-pad', detail: 'npm install left-pad' });
        pendingCount++;
        if (pendingCount === 2) resolveBothWaiting();
        await p1;
        // Request a second approval from Alice while Bob is still waiting — must NOT emit another needs_user.
        aSecondAsked = true;
        await o.requestApproval({ kind: 'command', tool: 'Bash', command: 'rm -rf tmp', detail: 'rm -rf tmp' });
      } else if (name === 'Bob') {
        const pB = o.requestApproval({ kind: 'command', tool: 'Bash', command: 'git push', detail: 'git push' });
        pendingCount++;
        if (pendingCount === 2) resolveBothWaiting();
        await pB;
      }
    };

    try {
      await orchestrator.send(conv.id, 'Run parallel tasks', undefined, false, undefined, { externalBot: true });
      await bothWaiting;
      // Give synchronous microtasks a tick to flush approval registrations.
      await new Promise((r) => setTimeout(r, 30));

      // Both Alice and Bob are waiting simultaneously, yet only ONE needs_user webhook fired.
      expect(events.filter((e) => e.status === 'needs_user')).toHaveLength(1);

      const pendingApprovals = () =>
        conv.messages.flatMap((m) =>
          m.parts
            .filter((p) => p.type === 'approval' && p.status === 'pending')
            .map((p) => ({ agent: m.agentName, id: (p as { id: string }).id })),
        );

      // Answer Alice's first approval while Bob is STILL pending -> Alice immediately asks a second approval.
      const aFirst = pendingApprovals().find((p) => p.agent === 'Alice')!;
      expect(aFirst).toBeDefined();
      orchestrator.answerApproval(conv.id, aFirst.id, { allow: true });

      // Wait until Alice's second approval is registered while Bob is still waiting.
      for (let i = 0; i < 40 && !(aSecondAsked && pendingApprovals().some((p) => p.agent === 'Alice')); i++) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(pendingApprovals().some((p) => p.agent === 'Alice')).toBe(true);
      expect(pendingApprovals().some((p) => p.agent === 'Bob')).toBe(true);
      // Still ONLY ONE needs_user webhook because Bob never stopped waiting!
      expect(events.filter((e) => e.status === 'needs_user')).toHaveLength(1);

      // Answer remaining approvals so the run completes cleanly.
      for (const p of pendingApprovals()) orchestrator.answerApproval(conv.id, p.id, { allow: true });
      await finish(conv.id);

      expect(events.filter((e) => e.status === 'done')).toHaveLength(1);
    } finally {
      off();
    }
  });

  it('re-clamps live maxPermission downgrades (including approvals=deny) and preserves externalBot across queued follow-ups', async () => {
    settings.setExternalBotsSettings({ enabled: true, maxPermission: 'auto', approvals: 'ask' });
    const conv = botConv({ mode: 'roundtable', rounds: 1, permission: 'edit', approvals: 'auto' });
    // Single-member team so the queued follow-up is drained by `startQueued()` as a separate Run 2.
    conv.agents = [conv.agents[0]!];
    store.saveMeta(conv);

    let releaseFirstTurn!: () => void;
    const firstTurnGate = new Promise<void>((r) => {
      releaseFirstTurn = r;
    });
    let firstStarted!: () => void;
    const firstTurnStarted = new Promise<void>((r) => {
      firstStarted = r;
    });

    const observed: { round: number; permission?: string; hasAsk: boolean }[] = [];
    let turnNum = 0;
    fake.inTurn = async (name, o) => {
      if (name !== 'Alice') return;
      turnNum++;
      observed.push({ round: turnNum, permission: o.permission, hasAsk: Boolean(o.requestApproval) });
      if (turnNum === 1) {
        firstStarted();
        await firstTurnGate;
      }
    };

    // Start Run 1 under maxPermission = 'auto'.
    await orchestrator.send(conv.id, 'First bot prompt', undefined, false, undefined, { externalBot: true });
    await firstTurnStarted;

    // Queue a second bot follow-up while Run 1 is active, then downgrade maxPermission -> 'read-only' + approvals -> 'deny'.
    const queuedRes = await orchestrator.send(conv.id, 'Queued bot follow-up', undefined, false, undefined, { externalBot: true });
    expect(queuedRes.queued).toBe(true);
    expect(conv.queue?.[0]?.externalBot).toBe(true);

    settings.setExternalBotsSettings({ enabled: true, maxPermission: 'read-only', approvals: 'deny' });

    releaseFirstTurn();
    await finish(conv.id);
    // Wait for Run 2 (drained from queue) to finish as well.
    for (let i = 0; i < 40 && (orchestrator.isRunning(conv.id) || (conv.queue?.length ?? 0) > 0); i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    await finish(conv.id);

    // Run 1 ran at 'edit' with ask (Approve for me); Run 2 drained from queue with preserved externalBot
    // provenance and was live-clamped to 'read-only' with approvals:'deny' (no requestApproval).
    expect(observed.length).toBeGreaterThanOrEqual(2);
    expect(observed[0]).toEqual({ round: 1, permission: 'edit', hasAsk: true });
    expect(observed[1]).toEqual({ round: 2, permission: 'read-only', hasAsk: false });

    // Every reply across both runs stayed attributed as autonomous.
    const replies = agentMessages(conv);
    expect(replies.length).toBeGreaterThanOrEqual(2);
    expect(replies.every((m) => m.autonomous === true)).toBe(true);
  });

  it('degrades a live maxPermission downgrade from full to edit/auto on a protected folder to read-only', async () => {
    const observed: { permission?: string; hasAsk: boolean }[] = [];
    // Use an isolated temp folder registered as `CONFIG.voiceDir` so `relayFolderRefusal()` refuses
    // `'edit'` without touching the repository or user home directory.
    const protectedDir = mkdtempSync(join(tmpdir(), 'relay-bot-protected-'));
    const prevVoiceDir = CONFIG.voiceDir;
    CONFIG.voiceDir = protectedDir;
    try {
      settings.setExternalBotsSettings({ enabled: true, maxPermission: 'full', approvals: 'ask' });
      const conv = botConv({
        mode: 'roundtable',
        rounds: 1,
        permission: 'full',
        cwd: protectedDir,
      });
      conv.agents = [conv.agents[0]!];
      store.saveMeta(conv);
      fake.inTurn = async (name, o) => {
        if (name !== 'Alice') return;
        observed.push({ permission: o.permission, hasAsk: Boolean(o.requestApproval) });
      };

      // Lower the live ceiling from 'full' to 'auto' (which maps to permission:'edit') before the turn runs.
      settings.setExternalBotsSettings({ enabled: true, maxPermission: 'auto', approvals: 'ask' });
      await orchestrator.send(conv.id, 'check files', undefined, false, undefined, { externalBot: true });
      await finish(conv.id);

      // Must degrade to 'read-only' instead of running at 'edit' inside a protected folder.
      expect(observed).toEqual([{ permission: 'read-only', hasAsk: true }]);
    } finally {
      CONFIG.voiceDir = prevVoiceDir;
      rmSync(protectedDir, { recursive: true, force: true });
    }
  });

  it('preserves externalBot provenance across usage_reset make-up turns (live ceiling clamp + allowRules without flipping unattended)', async () => {
    settings.setExternalBotsSettings({ enabled: true, maxPermission: 'edit', approvals: 'ask' });
    const conv = botConv({ mode: 'roundtable', rounds: 1, permission: 'edit' });
    conv.agents = [conv.agents[0]!];
    conv.allowRules = [{ kind: 'command', key: 'git status' }];
    store.saveMeta(conv);

    // Seed a failed agent message that was put off for a usage_reset during an externalBot run.
    const userMsgId = 'u-usage-reset-1';
    const failMsgId = 'a-usage-reset-1';
    conv.messages.push(
      {
        id: userMsgId,
        author: { kind: 'user' },
        parts: [{ type: 'text', text: 'Run git status' }],
        createdAt: Date.now() - 2000,
        status: 'done',
        externalBot: true,
      },
      {
        id: failMsgId,
        author: { kind: 'agent', agentId: conv.agents[0]!.id },
        agentName: conv.agents[0]!.name,
        provider: conv.agents[0]!.provider,
        parts: [],
        createdAt: Date.now() - 1000,
        status: 'error',
        error: 'usage limit',
        usageQuestionId: userMsgId,
        autonomous: true,
      },
    );
    store.flush(conv.id);

    // 1. Resume with allowRules still active (proves externalBot stayed true so isUnattendedRun() did NOT flip to true).
    let allowRuleWorked = false;
    let observedPerm: string | undefined;
    fake.inTurn = async (name, o) => {
      if (name !== 'Alice') return;
      observedPerm = o.permission;
      if (o.requestApproval) {
        const ans = await o.requestApproval({ kind: 'command', tool: 'Bash', command: 'git status', detail: 'git status' });
        allowRuleWorked = ans.allow;
      }
    };

    const timer1 = store.durable.scheduleTimer({
      kind: 'usage_reset',
      conversationId: conv.id,
      dedupeKey: `usage_reset:${conv.id}:${conv.agents[0]!.id}:1`,
      wakeAt: Date.now() - 100,
      payload: {
        agentId: conv.agents[0]!.id,
        messageId: failMsgId,
        runId: 'prev-run-1',
        at: Date.now() - 100,
        lang: 'en',
        provider: conv.agents[0]!.provider,
        account: 'default',
        autonomous: true,
        externalBot: true,
      },
    });
    const claimed1 = store.durable.claimTimer(timer1.id, Date.now(), timer1.wakeAt);
    expect(claimed1).toBeDefined();
    await orchestrator.handleDurableTimer(claimed1!);
    await finish(conv.id);

    expect(observedPerm).toBe('edit');
    expect(allowRuleWorked).toBe(true);

    // 2. Now lower maxPermission -> 'read-only' and approvals -> 'deny'; a second usage_reset turn must live-clamp!
    const failMsgId2 = 'a-usage-reset-2';
    conv.messages.push({
      id: failMsgId2,
      author: { kind: 'agent', agentId: conv.agents[0]!.id },
      agentName: conv.agents[0]!.name,
      provider: conv.agents[0]!.provider,
      parts: [],
      createdAt: Date.now() - 500,
      status: 'error',
      error: 'usage limit',
      usageQuestionId: userMsgId,
      autonomous: true,
    });
    store.flush(conv.id);

    settings.setExternalBotsSettings({ enabled: true, maxPermission: 'read-only', approvals: 'deny' });
    let observed2: { permission?: string; hasAsk: boolean } | undefined;
    fake.inTurn = async (name, o) => {
      if (name !== 'Alice') return;
      observed2 = { permission: o.permission, hasAsk: Boolean(o.requestApproval) };
    };

    const timer2 = store.durable.scheduleTimer({
      kind: 'usage_reset',
      conversationId: conv.id,
      dedupeKey: `usage_reset:${conv.id}:${conv.agents[0]!.id}:2`,
      wakeAt: Date.now() - 50,
      payload: {
        agentId: conv.agents[0]!.id,
        messageId: failMsgId2,
        runId: 'prev-run-2',
        at: Date.now() - 50,
        lang: 'en',
        provider: conv.agents[0]!.provider,
        account: 'default',
        autonomous: true,
        externalBot: true,
      },
    });
    const claimed2 = store.durable.claimTimer(timer2.id, Date.now(), timer2.wakeAt);
    expect(claimed2).toBeDefined();
    await orchestrator.handleDurableTimer(claimed2!);
    await finish(conv.id);

    expect(observed2).toEqual({ permission: 'read-only', hasAsk: false });
  });

  it('preserves externalBot provenance in durable planning/checks/review checkpoints across restart recovery', async () => {
    settings.setExternalBotsSettings({ enabled: true, maxPermission: 'read-only', approvals: 'deny' });
    const conv = botConv({ mode: 'roundtable', rounds: 1, permission: 'edit', approvals: 'auto', autoTeam: true, autoConfirm: true });
    conv.messages.push({
      id: 'u-plan-restart-1',
      author: { kind: 'user' },
      parts: [{ type: 'text', text: 'Plan and inspect repo' }],
      createdAt: Date.now() - 1000,
      status: 'done',
      externalBot: true,
    });
    store.flush(conv.id);

    // Simulate a server crash during the `planning` phase of an externalBot run.
    store.durable.createRun({
      conversationId: conv.id,
      origin: 'user',
      phase: 'planning',
      checkpoint: {
        design: 'message',
        userRequested: true,
        planContext: { autonomous: true, externalBot: true },
        lang: 'en',
      },
    });

    const observed: { permission?: string; hasAsk: boolean }[] = [];
    fake.inTurn = async (name, o) => {
      if (name === 'Alice' || name === 'Bob') {
        observed.push({ permission: o.permission, hasAsk: Boolean(o.requestApproval) });
      }
    };

    await orchestrator.resumeInterrupted();
    await finish(conv.id);
    // Allow any chained auto-team answerNext run to complete.
    for (let i = 0; i < 40 && orchestrator.isRunning(conv.id); i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    await finish(conv.id);

    // Resumed planning -> turns must stay clamped to the live external-bot ceiling (`read-only`, `approvals: 'deny'`).
    expect(observed.length).toBeGreaterThan(0);
    expect(observed.every((o) => o.permission === 'read-only' && o.hasAsk === false)).toBe(true);
  });
});
