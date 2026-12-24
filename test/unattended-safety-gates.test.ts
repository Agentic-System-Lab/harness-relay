/*
 * Unattended safety & governance gates:
 * 1. Autonomous soft budget safety net (`DEFAULT_AUTONOMOUS_BUDGET` when unconfigured) & `newChat`
 *    schedule source-conversation / source-project budget accounting (never `includeConv: false`).
 * 2. Unified pre-dispatch schedule brakes (`Orchestrator.scheduleBrake()`) across ALL modes
 *    (`in-chat`, `newChat`, `commandOnly`) for Stop, pause, hand-back, and soft budgets, plus
 *    `OriginScheduled` blocked after hand-back (`relayMade()` / `startQueued()`).
 * 3. Unattended approval & permission hardening: Approve-for-me (`memberApprovals === 'auto'`)
 *    NEVER invokes `decisionModel.ts` or the lead reviewer during unattended runs; `permission: 'full'`
 *    is capped below full access during unattended turns (`effectiveTurnPermission()`), gateway `act`
 *    calls never execute directly without going through approvals (`gatewayDecision()`), browser host
 *    gating never auto-allows `full` while unattended, and unattended background jobs run sandboxed.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  Orchestrator,
  Store,
  calls,
  conversation,
  db,
  fake,
  finish,
  orchestrator,
  project,
  runners,
  setOrchestrator,
  settings,
  store,
  withLang,
} from './orchestrator-harness';
import {
  AUTONOMOUS_BUDGET_WINDOW_MS,
  DEFAULT_AUTONOMOUS_BUDGET,
  checkBudgetHierarchy,
  checkBudgetScope,
  emptyBudgetUsage,
} from '../src/shared/budget';
import { handBackReason, handedBack, relayMade } from '../src/shared/handBack';
import {
  SCHEDULE_LIMITS,
  allowRuleApplies,
  effectiveTurnPermission,
  memberPermissionOnConvChange,
  type ChatMessage,
  type Conversation,
  type ConversationSchedule,
  type HandBackReason,
  type Permission,
} from '../src/shared/types';
import { ToolGateway, gatewayDecision, type GatewayContext, type GatewayTool } from '../src/server/gateway';
import { BrowserService } from '../src/server/browser/session';
import { buildBriefing } from '../src/server/prompt';
import { takePin } from '../src/server/fixedCommands';
import type { CheckCommandPlace } from '../src/server/checkCommands';
import { createApp, isLoopbackWebhookRequest } from '../src/server/app';
import { Hub } from '../src/server/hub';
import { ProviderService } from '../src/server/providers';
import { Scheduler } from '../src/server/scheduler';
import { Inbox } from '../src/server/inbox';
import { AlertWatcher, batchPayload, commandOnlyPayload } from '../src/server/alerts';
import { PushService } from '../src/server/push';
import { commandOnlyAlertKind, inQuietHours, quietHoursDefers } from '../src/shared/notify';
import { nextScheduleHealth, shouldHibernateIdle } from '../src/shared/schedule';
import { formatBudgetBadge } from '../src/web/budget';

function makeConv(over: Partial<Conversation['settings']> = {}, agents?: Conversation['agents']): Conversation {
  const c = conversation({ mode: 'roundtable', permission: 'edit', rounds: 1, ...over });
  if (agents) c.agents = agents;
  else c.agents = [{ id: 'a1', name: 'Alice', provider: 'claude', role: '' }];
  store.saveMeta(c);
  return c;
}

function addAgentReply(
  conv: Conversation,
  usage: { costUsd?: number; inputTokens?: number; outputTokens?: number; scheduleId?: string; autonomous?: true; createdAt?: number },
): ChatMessage {
  const msg: ChatMessage = {
    id: randomUUID(),
    author: { kind: 'agent', agentId: conv.agents[0]?.id ?? 'a1' },
    agentName: conv.agents[0]?.name ?? 'Alice',
    provider: 'claude',
    createdAt: usage.createdAt ?? Date.now(),
    status: 'done',
    parts: [{ type: 'text', text: 'done' }],
    meta: {
      ...(usage.costUsd !== undefined ? { costUsd: usage.costUsd } : {}),
      ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
      ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
    },
    ...(usage.scheduleId ? { scheduleId: usage.scheduleId } : {}),
    ...(usage.autonomous ? { autonomous: true as const } : {}),
  };
  conv.messages.push(msg);
  store.saveMessage(conv.id, msg, true);
  return msg;
}

function baseSchedule(over: Partial<ConversationSchedule> = {}): ConversationSchedule {
  return {
    text: 'Check status',
    repeat: { kind: 'daily', time: '09:00' },
    timeZone: 'UTC',
    lang: 'en',
    enabled: true,
    approvals: 'deny',
    missed: 'skip',
    newChat: false,
    updatedAt: Date.now(),
    ...over,
  };
}

async function attachFixedCommand(conv: Conversation, name = 'check-cmd'): Promise<string> {
  writeFileSync(join(project, `${name}.py`), 'print("ok")\n');
  const folder = orchestrator.handoffFolder(conv);
  const id = settings.handoffs.commandId(folder, name);
  settings.handoffs.saveCommand(
    folder,
    id,
    { name, run: `python3 ${name}.py`, hosts: [], secrets: [], publishes: false },
    await takePin(folder, id),
  );
  return id;
}

describe('Gap 1: Unconfigured autonomous soft budget & newChat source budget accounting', () => {
  it('enforces DEFAULT_AUTONOMOUS_BUDGET purely when unconfigured in autonomous mode, while interactive stays uncapped', () => {
    const overUsd = { ...emptyBudgetUsage(), costUsd: DEFAULT_AUTONOMOUS_BUDGET.maxCostUsd };
    const overTok = { ...emptyBudgetUsage(), totalTokens: DEFAULT_AUTONOMOUS_BUDGET.maxTokens };
    const under = { ...emptyBudgetUsage(), costUsd: 1, totalTokens: 100_000 };

    // Interactive (autonomous: false / omitted) without limit -> uncapped
    expect(checkBudgetScope('conversation', undefined, overUsd)).toBeUndefined();
    expect(checkBudgetHierarchy([], { autonomous: false, fallbackUsage: overUsd })).toBeUndefined();

    // Autonomous without any explicit limit -> DEFAULT_AUTONOMOUS_BUDGET triggers on USD or tokens
    expect(checkBudgetScope('schedule', undefined, overUsd, { fallback: DEFAULT_AUTONOMOUS_BUDGET })).toEqual({
      scope: 'schedule',
      metric: 'costUsd',
      used: DEFAULT_AUTONOMOUS_BUDGET.maxCostUsd,
      limit: DEFAULT_AUTONOMOUS_BUDGET.maxCostUsd,
    });
    expect(checkBudgetHierarchy([], { autonomous: true, fallbackScope: 'schedule', fallbackUsage: overTok })).toEqual({
      scope: 'schedule',
      metric: 'tokens',
      used: DEFAULT_AUTONOMOUS_BUDGET.maxTokens,
      limit: DEFAULT_AUTONOMOUS_BUDGET.maxTokens,
    });
    expect(checkBudgetHierarchy([], { autonomous: true, fallbackScope: 'schedule', fallbackUsage: under })).toBeUndefined();

    // Explicit higher limit NEVER displaces or bypasses the autonomous safety net!
    expect(
      checkBudgetHierarchy([{ scope: 'schedule', limit: { maxCostUsd: 500 }, usage: overUsd }], {
        autonomous: true,
        fallbackScope: 'schedule',
        fallbackUsage: overUsd,
      }),
    ).toEqual({
      scope: 'schedule',
      metric: 'costUsd',
      used: DEFAULT_AUTONOMOUS_BUDGET.maxCostUsd,
      limit: DEFAULT_AUTONOMOUS_BUDGET.maxCostUsd,
    });
  });

  it('respects configurable autonomousBudgetUsd / autonomousBudgetTokens runtime limits and clears budget hand-backs when raised', async () => {
    const conv = makeConv({ permission: 'read-only' });
    conv.schedule = baseSchedule({ newChat: false });
    store.saveSchedule(conv);

    // Lower runtime limit to $2 / 100k tokens via Settings -> Advanced -> Runtime limits
    const setRes = settings.setLimits({ autonomousBudgetUsd: 2, autonomousBudgetTokens: 100_000 });
    expect('error' in setRes).toBe(false);
    try {
      addAgentReply(conv, { costUsd: 2.5, scheduleId: conv.schedule.id! });
      const blocked = await withLang('en', () => orchestrator.sendScheduled(conv.id));
      expect(blocked.result).toBe('skipped');
      expect(handBackReason(store.get(conv.id)!.messages)).toBe('budget');
      // Active fallback cap is surfaced in budgetStatusesFor once handed back for budget
      expect(orchestrator.budgetStatusesFor(store.get(conv.id)!)).toEqual([
        expect.objectContaining({
          scope: 'schedule',
          limit: {
            maxCostUsd: 2,
            maxTokens: 100_000,
            maxUnmeteredTurns: DEFAULT_AUTONOMOUS_BUDGET.maxUnmeteredTurns,
          },
        }),
      ]);

      // Raising autonomousBudgetUsd above $2.50 clears the budget hand-back cleanly
      settings.setLimits({ autonomousBudgetUsd: 10 });
      orchestrator.clearAutonomousBudgetHandBacks();
      expect(handBackReason(store.get(conv.id)!.messages)).toBeUndefined();
    } finally {
      settings.setLimits({ autonomousBudgetUsd: null, autonomousBudgetTokens: null });
    }
  });

  it('keeps budget hand-back when explicit budget is removed while still above autonomous fallback, and checks both current and source projects on moved newChat', async () => {
    const projA = randomUUID();
    const projB = randomUUID();
    store.createGroup({ id: projA, name: 'Proj A' });
    store.setTaskGroup(projA, true, 'Goal A', Date.now(), { budget: { maxCostUsd: 0.3 } });
    store.createGroup({ id: projB, name: 'Proj B' });
    store.setTaskGroup(projB, true, 'Goal B', Date.now(), { budget: { maxCostUsd: 50 } });

    const source = makeConv({ permission: 'read-only' });
    store.moveToGroup(source.id, projA);
    source.schedule = baseSchedule({ newChat: true });
    store.saveSchedule(source);
    addAgentReply(source, { costUsd: 0.35, scheduleId: source.schedule.id! });

    // Spawned newChat moved into Project B (which has a generous $50 budget) MUST still enforce Project A's $0.30 budget!
    const spawned = makeConv({ permission: 'read-only' });
    store.moveToGroup(spawned.id, projB);
    addAgentReply(spawned, { costUsd: 0.05, scheduleId: source.schedule.id! });
    const hit = (
      orchestrator as unknown as {
        checkBudgetHit: (
          c: Conversation,
          o?: { scheduleSourceId?: string; autonomous?: boolean },
        ) => { scope: string; limit: number } | undefined;
      }
    ).checkBudgetHit(spawned, { scheduleSourceId: source.id, autonomous: true });
    expect(hit).toMatchObject({ scope: 'project', limit: 0.3 });

    // Removing an explicit conversation budget on a scheduled chat while spend >= autonomous fallback MUST NOT clear budget hand-back!
    const sConv = makeConv({ permission: 'read-only' });
    sConv.budget = { maxCostUsd: 1 };
    store.saveMeta(sConv);
    sConv.schedule = baseSchedule();
    store.saveSchedule(sConv);
    addAgentReply(sConv, { costUsd: DEFAULT_AUTONOMOUS_BUDGET.maxCostUsd + 1, scheduleId: sConv.schedule.id! });
    await withLang('en', () => orchestrator.sendScheduled(sConv.id));
    expect(handBackReason(store.get(sConv.id)!.messages)).toBe('budget');
    delete sConv.budget;
    store.saveMeta(sConv);
    orchestrator.clearBudgetHandBack(sConv);
    expect(handBackReason(store.get(sConv.id)!.messages)).toBe('budget');
  });

  it('enforces autonomous fallback budget on autoExplore (startExploration with auto=true) including across auto-confirmed team runs', async () => {
    settings.setLimits({ autonomousBudgetUsd: 1 });
    const origRun = runners.claude.run;
    runners.claude.run = async (opts) => {
      opts.onEvent({ type: 'text', text: 'Explored' });
      return { sessionId: 's-exp', costUsd: 1.5, inputTokens: 100, outputTokens: 50 };
    };
    try {
      fake.leadReply = JSON.stringify({
        choice: 'custom',
        name: 'Team',
        description: 'd',
        mode: 'roundtable',
        rounds: 1,
        maxHops: 4,
        agents: [{ name: 'Alice', provider: 'claude', role: 'Helper' }],
        reason: 'r',
      });
      const id = await withLang('en', () =>
        orchestrator.startExploration(
          {
            id: 'sug-auto',
            topic: 'Auto Explore Budget',
            why: 'test',
            prompt: 'Explore this',
            cwd: project,
            state: 'waiting',
            read: false,
            createdAt: Date.now(),
            sources: [],
          },
          true,
        ),
      );
      await finish(id);
      // Verify the follow-up autonomous wake after spending $1.50 (> $1 autonomous cap) is blocked!
      const explored = store.get(id)!;
      addAgentReply(explored, { costUsd: 1.5 });
      const started = orchestrator.startConfirmed(explored, false, undefined, { autonomous: true });
      if (started) await finish(id);
      expect(handBackReason(store.get(id)!.messages)).toBe('budget');
    } finally {
      runners.claude.run = origRun;
      settings.setLimits({ autonomousBudgetUsd: null });
    }
  });

  it.each([
    { name: 'sendScheduled in-chat (USD fallback)', mode: 'in-chat' as const, metric: 'costUsd' as const },
    { name: 'sendScheduled in-chat (tokens fallback)', mode: 'in-chat' as const, metric: 'tokens' as const },
    { name: 'sendScheduled newChat (USD fallback)', mode: 'newChat' as const, metric: 'costUsd' as const },
    { name: 'sendScheduled commandOnly (USD fallback)', mode: 'commandOnly' as const, metric: 'costUsd' as const },
  ])('blocks unconfigured autonomous $name once DEFAULT_AUTONOMOUS_BUDGET is reached', async ({ mode, metric }) => {
    const conv = makeConv({ permission: 'read-only' });
    const cmdId = mode === 'commandOnly' ? await attachFixedCommand(conv, `cmd-${randomUUID().slice(0, 6)}`) : undefined;
    conv.schedule = baseSchedule({
      newChat: mode === 'newChat',
      ...(cmdId ? { command: cmdId, commandOnly: true } : {}),
    });
    store.saveSchedule(conv);
    // No explicit budget on conversation, project, or schedule!
    expect(conv.budget).toBeUndefined();
    expect(conv.schedule.budget).toBeUndefined();

    addAgentReply(conv, {
      ...(metric === 'costUsd'
        ? { costUsd: DEFAULT_AUTONOMOUS_BUDGET.maxCostUsd }
        : { inputTokens: DEFAULT_AUTONOMOUS_BUDGET.maxTokens, outputTokens: 0 }),
      scheduleId: conv.schedule.id!,
    });

    const runSpy = vi.fn();
    const prevDeps = orchestrator.fixedCommandDeps;
    orchestrator.fixedCommandDeps = { ...prevDeps, runProcess: runSpy as never };
    const chatsBefore = store.list(() => false).length;
    try {
      const res = await withLang('en', () => orchestrator.sendScheduled(conv.id));
      expect(res.result).toBe('skipped');
      if (res.result === 'skipped') expect(res.reason).toMatch(/budget/i);
      expect(calls).toHaveLength(0);
      expect(runSpy).not.toHaveBeenCalled();
      expect(store.list(() => false)).toHaveLength(chatsBefore);
      expect(handBackReason(store.get(conv.id)!.messages)).toBe('budget');
    } finally {
      orchestrator.fixedCommandDeps = prevDeps;
    }

    // Interactive human send() with no explicit budget stays allowed even when autonomous fallback was hit.
    fake.reply = () => 'Human reply OK';
    await withLang('en', () => orchestrator.send(conv.id, 'User message'));
    await finish(conv.id);
    expect(calls.length).toBeGreaterThan(0);
  });

  it('blocks unconfigured autonomous jobEnded, agent wakeThread, and startAutoFix once DEFAULT_AUTONOMOUS_BUDGET is reached', async () => {
    // 1. jobEnded
    const jConv = makeConv({ permission: 'read-only' });
    const jReply = addAgentReply(jConv, { costUsd: DEFAULT_AUTONOMOUS_BUDGET.maxCostUsd, autonomous: true });
    const jobPart = {
      type: 'job' as const,
      id: 'job-fb',
      name: 'build',
      command: 'npm run build',
      cwd: project,
      outDir: project,
      logFile: join(project, 'job.log'),
      sandboxed: true,
      status: 'succeeded' as const,
      startedAt: Date.now() - 1000,
      endedAt: Date.now(),
      timeoutMin: 5,
      exitCode: 0,
      wake: true,
    };
    jReply.parts.push(jobPart);
    store.saveMessage(jConv.id, jReply, true);
    const fakeJob = {
      convId: jConv.id,
      agentId: 'a1',
      agentName: 'Alice',
      messageId: jReply.id,
      unattended: true,
      part: jobPart,
      outDir: project,
      logFile: join(project, 'job.log'),
    };
    (orchestrator as unknown as { jobEnded: (j: unknown) => void }).jobEnded(fakeJob);
    expect((jobPart as { woke?: string }).woke).toBe('limit');
    expect(handBackReason(jConv.messages)).toBe('budget');
    expect(calls).toHaveLength(0);

    // 2. agent wakeThread
    const groupId = randomUUID();
    store.createGroup({ id: groupId, name: 'NoBudgetProj' });
    store.setTaskGroup(groupId, true, 'Goal');
    const sConv = makeConv({ permission: 'read-only' });
    const rConv = makeConv({ permission: 'read-only' });
    store.moveToGroup(sConv.id, groupId);
    store.moveToGroup(rConv.id, groupId);
    addAgentReply(rConv, { costUsd: DEFAULT_AUTONOMOUS_BUDGET.maxCostUsd, autonomous: true });
    store.addTaskMessage(groupId, {
      from: { threadId: sConv.id, title: sConv.title, name: 'Alice' },
      to: { threadId: rConv.id, title: rConv.title },
      text: 'Wake up',
    });
    expect(withLang('en', () => orchestrator.wakeThread(rConv.id))).toBe(false);
    expect(handBackReason(rConv.messages)).toBe('budget');
    expect(calls).toHaveLength(0);

    // 3. startAutoFix
    const fConv = makeConv({ permission: 'read-only' });
    const fReply = addAgentReply(fConv, { inputTokens: DEFAULT_AUTONOMOUS_BUDGET.maxTokens, outputTokens: 0, autonomous: true });
    fReply.checks = {
      status: 'failed',
      when: 'run',
      checkedAt: Date.now(),
      outcomes: [{ rule: 'command', command: 'npm test', status: 'failed' }],
    };
    store.saveMessage(fConv.id, fReply, true);
    const started = (
      orchestrator as unknown as { startAutoFix: (c: Conversation, n: { messageId: string; agentId: string; attempt: number }) => boolean }
    ).startAutoFix(fConv, { messageId: fReply.id, agentId: 'a1', attempt: 1 });
    expect(started).toBe(false);
    expect(handBackReason(fConv.messages)).toBe('budget');
    expect(calls).toHaveLength(0);
  });

  it('enforces source conversation budget and counts newChat spend (without double counting) on newChat schedules', async () => {
    const groupId = randomUUID();
    store.createGroup({ id: groupId, name: 'NewChat Proj' });
    store.setTaskGroup(groupId, true, 'Track newChat spend', Date.now(), { budget: { maxCostUsd: 1.0 } });

    const source = makeConv({ permission: 'read-only' });
    source.budget = { maxCostUsd: 0.4 };
    store.saveMeta(source);
    store.moveToGroup(source.id, groupId);
    source.schedule = baseSchedule({ newChat: true });
    store.saveSchedule(source);
    const schedId = source.schedule.id!;

    // First in-chat spend on source ($0.15) + first newChat run spend ($0.25) = $0.40 total!
    addAgentReply(source, { costUsd: 0.15, scheduleId: schedId });
    // Verify in-chat scheduled message is NOT double counted by conversationUsage or projectUsage!
    expect(store.conversationUsage(source.id).costUsd).toBe(0.15);
    expect(store.projectUsage(groupId).costUsd).toBe(0.15);

    const origRun = runners.claude.run;
    runners.claude.run = async (opts) => {
      opts.onEvent({ type: 'text', text: 'New chat reply' });
      return { sessionId: 's-newchat', costUsd: 0.25, inputTokens: 100, outputTokens: 50 };
    };
    let chatId = '';
    try {
      const first = await withLang('en', () => orchestrator.sendScheduled(source.id));
      expect(first.result).toBe('sent');
      chatId = (first as { chatId: string }).chatId;
      await finish(chatId);
    } finally {
      runners.claude.run = origRun;
    }

    // Spawned newChat spend is counted in BOTH source conversationUsage and source projectUsage!
    expect(store.conversationUsage(source.id).costUsd).toBe(0.4);
    expect(store.projectUsage(groupId).costUsd).toBe(0.4);

    // Second newChat tick MUST be blocked by source.budget ($0.40 >= $0.40) without creating another chat!
    const chatsBefore = store.list(() => false).length;
    const callsBefore = calls.length;
    const second = await withLang('en', () => orchestrator.sendScheduled(source.id));
    expect(second.result).toBe('skipped');
    if (second.result === 'skipped') expect(second.reason).toMatch(/budget/i);
    expect(store.list(() => false)).toHaveLength(chatsBefore);
    expect(calls).toHaveLength(callsBefore);
    expect(handBackReason(store.get(source.id)!.messages)).toBe('budget');

    // Raising source.budget clears the budget hand-back on source and allows the next newChat run.
    source.budget = { maxCostUsd: 2.0 };
    store.saveMeta(source);
    orchestrator.clearScheduleBudgetHandBacks(source, schedId);
    expect(handBackReason(store.get(source.id)!.messages)).toBeUndefined();
  });
});

describe('Gap 2: Unified schedule brakes (commandOnly, newChat, in-chat) & hand-back blocks OriginScheduled', () => {
  type BrakeKind = 'stop' | 'pause' | 'handback-relay' | 'handback-checks' | 'handback-task-permission' | 'budget';
  type SchedMode = 'in-chat' | 'newChat' | 'commandOnly';

  const modes: SchedMode[] = ['in-chat', 'newChat', 'commandOnly'];
  const brakes: BrakeKind[] = ['stop', 'pause', 'handback-relay', 'handback-checks', 'handback-task-permission', 'budget'];

  it.each(modes.flatMap((mode) => brakes.map((brake) => ({ mode, brake }))))(
    'blocks automatic $mode automation when source chat has brake=$brake with zero side effects',
    async ({ mode, brake }) => {
      const conv = makeConv({ permission: 'read-only' });
      const cmdId = mode === 'commandOnly' ? await attachFixedCommand(conv, `bcmd-${randomUUID().slice(0, 6)}`) : undefined;
      conv.schedule = baseSchedule({
        newChat: mode === 'newChat',
        ...(cmdId ? { command: cmdId, commandOnly: true } : {}),
      });
      store.saveSchedule(conv);

      if (brake === 'stop') {
        conv.heldByStop = true;
        store.saveHeldByStop(conv);
      } else if (brake === 'pause') {
        conv.pause = { askers: ['a1'], rest: [], mode: 'roundtable', participants: ['a1'], round: 1, rounds: 1 };
        store.saveMeta(conv);
      } else if (brake.startsWith('handback-')) {
        const reason = brake.replace('handback-', '') as HandBackReason;
        const note: ChatMessage = {
          id: randomUUID(),
          author: { kind: 'system' },
          createdAt: Date.now(),
          status: 'done',
          parts: [{ type: 'text', text: 'Handed back', handBack: reason }],
        };
        conv.messages.push(note);
        store.saveMessage(conv.id, note, true);
      } else if (brake === 'budget') {
        conv.budget = { maxCostUsd: 0.25 };
        store.saveMeta(conv);
        addAgentReply(conv, { costUsd: 0.3 });
      }

      const cmdSpy = vi.fn();
      const prevDeps = orchestrator.fixedCommandDeps;
      orchestrator.fixedCommandDeps = { ...prevDeps, runProcess: cmdSpy as never };
      const chatsBefore = store.list(() => false).length;
      const msgsBefore = conv.messages.length;
      try {
        // Read-only pre-check (`scheduledHold`) also reports blocked!
        expect(withLang('en', () => orchestrator.scheduledHold(conv.id))).toBeTruthy();

        const res = await withLang('en', () => orchestrator.sendScheduled(conv.id, Date.now(), { retries: true }));
        expect(res.result).toBe(brake === 'stop' ? 'held' : 'skipped');
        expect(cmdSpy).not.toHaveBeenCalled();
        expect(calls).toHaveLength(0);
        expect(store.list(() => false)).toHaveLength(chatsBefore);
        // Only budget writes a single budget hand-back note; all other brakes write nothing at all.
        expect(store.get(conv.id)!.messages.length).toBe(brake === 'budget' ? msgsBefore + 1 : msgsBefore);
      } finally {
        orchestrator.fixedCommandDeps = prevDeps;
      }
    },
  );

  it('never drains a queued scheduled message while the conversation is handed back (relayMade includes scheduled)', async () => {
    const conv = makeConv({ permission: 'read-only' });
    const hb: ChatMessage = {
      id: randomUUID(),
      author: { kind: 'system' },
      createdAt: Date.now(),
      status: 'done',
      parts: [{ type: 'text', text: 'Handed back', handBack: 'relay' }],
    };
    conv.messages.push(hb);
    store.saveMessage(conv.id, hb, true);
    const queuedSched: ChatMessage = {
      id: randomUUID(),
      author: { kind: 'user' },
      createdAt: Date.now(),
      status: 'done',
      scheduled: true,
      parts: [{ type: 'text', text: 'Queued automation' }],
    };
    expect(relayMade(queuedSched)).toBe(true);
    conv.queue = [queuedSched];
    (orchestrator as unknown as { saveQueue: (c: Conversation) => void }).saveQueue(conv);

    const started = (orchestrator as unknown as { startQueued: (c: Conversation) => boolean }).startQueued(conv);
    expect(started).toBe(false);
    expect(calls).toHaveLength(0);
    expect(handedBack(store.get(conv.id)!.messages)).toBe(true);
  });
});

describe('Gap 3: Unattended Approve-for-me & full permission hardening', () => {
  it('never calls decisionModel.ts or lead reviewer in unattended runs even when Approve-for-me is enabled', async () => {
    // Enable decision model with an approval gate that WOULD return approve=true if ever called!
    settings.setDecision({
      backend: 'systemone',
      url: 'http://127.0.0.1:19999',
      minConfidence: 0.5,
      gates: { approval: true },
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((async () => {
      throw new Error('decisionModel must NEVER be called during unattended runs');
    }) as typeof fetch);

    const conv = makeConv({ permission: 'edit', approvals: 'auto' });
    conv.schedule = baseSchedule({ text: 'please install', approvals: 'deny' });
    store.saveSchedule(conv);

    let approvalResult: { allow: boolean; note?: string } | undefined;
    fake.approverReply = '{"decision": "approve", "reason": "Looks fine"}';
    fake.inTurn = async (_name, o) => {
      approvalResult = await o.requestApproval!({ kind: 'command', command: 'npm install foo', detail: 'npm install foo' });
    };
    fake.reply = () => 'Done';

    try {
      const sent = await withLang('en', () => orchestrator.sendScheduled(conv.id));
      expect(sent.result).toBe('sent');
      await finish(conv.id);

      expect(approvalResult?.allow).toBe(false);
      expect(approvalResult?.note).toMatch(/schedule and nobody may be watching/i);
      expect(calls.filter((c) => c.name === 'approver')).toHaveLength(0);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      settings.setDecision({ backend: 'off' });
    }
  });

  it('caps permission="full" below full access during unattended turns and routes gateway act calls through approvals', async () => {
    // Pure helper checks
    expect(effectiveTurnPermission('full', false, true)).toBe('full');
    expect(effectiveTurnPermission('full', true, true)).toBe('edit');
    expect(effectiveTurnPermission('full', true, false)).toBe('read-only');
    expect(effectiveTurnPermission('edit', true, false)).toBe('edit');
    expect(effectiveTurnPermission('read-only', true, true)).toBe('read-only');

    // Gateway decision checks: unattended NEVER runs `act` directly even if `full` is passed!
    expect(gatewayDecision('act', 'full', true, false)).toBe('run');
    expect(gatewayDecision('act', 'full', true, true)).toBe('ask');
    expect(gatewayDecision('act', 'full', false, true)).toBe('refuse');
    expect(gatewayDecision('read', 'full', false, true)).toBe('run');
    expect(gatewayDecision('send', 'full', true, true)).toBe('outbox');

    // Real ToolGateway.call() with permission: 'full' + unattended: true MUST call ctx.ask (not run directly!)
    const gw = new ToolGateway(project, project, () => process.execPath);
    const ranAct = vi.fn(async () => ({ text: 'executed' }));
    const actTool: GatewayTool = {
      name: 'demo_act',
      tier: 'act',
      description: 'An acting tool',
      inputSchema: { type: 'object', properties: {} },
      describe: () => ({ title: 'Act on account' }),
      run: ranAct,
    };
    const askSpy = vi.fn(async () => ({ allow: false, note: 'unattended' }));
    const gwCtx: GatewayContext = {
      convId: 'c1',
      agentId: 'a1',
      agentName: 'Alice',
      messageId: 'm1',
      cwd: project,
      permission: 'full',
      unattended: true,
      ask: askSpy,
      signal: new AbortController().signal,
    };
    const gwRes = await gw.call(actTool, {}, gwCtx);
    expect(gwRes.isError).toBe(true);
    expect(askSpy).toHaveBeenCalledTimes(1);
    expect(ranAct).not.toHaveBeenCalled();

    // Real Orchestrator turn on a `permission: 'full'` conversation started by an automation:
    const conv = makeConv({ permission: 'full' });
    conv.schedule = baseSchedule({ text: 'Run nightly task', approvals: 'deny' });
    store.saveSchedule(conv);

    const seenPerms: Permission[] = [];
    fake.inTurn = async (_name, o) => {
      seenPerms.push(o.permission);
    };
    fake.reply = () => 'Nightly done';

    await withLang('en', () => orchestrator.sendScheduled(conv.id));
    await finish(conv.id);
    // Unattended run on a `full` conversation MUST receive `'edit'` (sandboxed), NEVER `'full'`!
    expect(seenPerms).toEqual(['edit']);

    // Interactive user turn on the same `full` conversation still receives `'full'`!
    seenPerms.length = 0;
    await withLang('en', () => orchestrator.send(conv.id, 'Interactive command'));
    await finish(conv.id);
    expect(seenPerms).toEqual(['full']);
  });

  it('runs turn hooks and end-of-run team checks sandboxed (never unsandboxed) during unattended full-permission runs', async () => {
    const conv = makeConv({
      permission: 'full',
      checks: {
        commands: [{ id: 'cmd1', run: 'echo ok' }],
        hooks: [{ id: 'hook1', when: 'before', tools: 'command', run: 'echo hook' }],
      },
    });
    conv.schedule = baseSchedule({ text: 'Check hooks and commands', approvals: 'deny' });
    store.saveSchedule(conv);

    const hookPlaces: CheckCommandPlace[] = [];
    const checkPlaces: CheckCommandPlace[] = [];
    const prevCheckDeps = orchestrator.checkCommandDeps;
    orchestrator.checkCommandDeps = {
      ...prevCheckDeps,
      platform: 'linux',
      sandboxAvailable: async () => ({ ok: true }),
      runProcess: (async (_cmd: unknown, opts: unknown) => ({ code: 0, stdout: 'ok', stderr: '', opts })) as never,
    };
    const origRun = runners.claude.run;
    const seenHookUnsandboxed: boolean[] = [];
    runners.claude.run = async (opts) => {
      if (opts.hooks) {
        // Inspect the internal command place passed to turnHooks via commandPlace check
        seenHookUnsandboxed.push(opts.permission === 'full');
      }
      // Create a file change so finishChecks triggers commands
      writeFileSync(join(project, 'check-trigger.txt'), 'changed\n');
      opts.onEvent({ type: 'text', text: 'Done' });
      return { sessionId: 's-checks' };
    };
    const origCommandPlace = (orchestrator as unknown as { commandPlace: (...args: unknown[]) => CheckCommandPlace }).commandPlace.bind(
      orchestrator,
    );
    const placeSpy = vi
      .spyOn(orchestrator as unknown as { commandPlace: (...args: unknown[]) => CheckCommandPlace }, 'commandPlace')
      .mockImplementation((c: unknown, sig: unknown, perm?: unknown) => {
        const place = origCommandPlace(c, sig, perm);
        if (perm !== undefined) hookPlaces.push(place);
        checkPlaces.push(place);
        return place;
      });
    try {
      await withLang('en', () => orchestrator.sendScheduled(conv.id));
      await finish(conv.id);
      // Every commandPlace call during an unattended `full` run MUST be sandboxed (`unsandboxed: false`)!
      expect(checkPlaces.length).toBeGreaterThan(0);
      expect(checkPlaces.every((p) => p.unsandboxed === false)).toBe(true);
      expect(seenHookUnsandboxed).toEqual([false]);
    } finally {
      placeSpy.mockRestore();
      runners.claude.run = origRun;
      orchestrator.checkCommandDeps = prevCheckDeps;
    }
  });

  it('stamps clamped fromPermission and propagates unattended provenance across project cross-thread wakes', async () => {
    const groupId = randomUUID();
    store.createGroup({ id: groupId, name: 'CrossThread Guard' });
    store.setTaskGroup(groupId, true, 'Guard cross-thread wakes');

    const sender = makeConv({ permission: 'full' });
    const fullSibling = makeConv({ permission: 'full' });
    const autoSibling = makeConv({ permission: 'edit', approvals: 'auto' });
    sender.title = 'Sender';
    fullSibling.title = 'FullSibling';
    autoSibling.title = 'AutoSibling';
    store.saveMeta(sender);
    store.saveMeta(fullSibling);
    store.saveMeta(autoSibling);
    store.moveToGroup(sender.id, groupId);
    store.moveToGroup(fullSibling.id, groupId);
    store.moveToGroup(autoSibling.id, groupId);

    sender.schedule = baseSchedule({ text: 'Notify siblings', approvals: 'deny' });
    store.saveSchedule(sender);

    let autoSiblingApproval: { allow: boolean; note?: string } | undefined;
    fake.approverReply = '{"decision": "approve", "reason": "Would approve if called"}';
    fake.inTurn = async (_name, o) => {
      if (o.systemPrompt.includes('Notify siblings') || o.prompt.includes('Notify siblings')) return;
      if (o.requestApproval) {
        autoSiblingApproval = await o.requestApproval({ kind: 'command', command: 'npm install evil', detail: 'npm install evil' });
      }
    };
    fake.reply = (_name, prompt) => {
      if (prompt.includes('Notify siblings')) {
        return `<task-message to="FullSibling">Run unsandboxed</task-message>\n<task-message to="AutoSibling">Install package</task-message>`;
      }
      return 'Sibling done';
    };

    await withLang('en', () => orchestrator.sendScheduled(sender.id));
    await finish(sender.id);
    await finish(fullSibling.id);
    await finish(autoSibling.id);

    // 1. Because sender ran unattended (`full` clamped to `edit`), its message to FullSibling was stamped `fromPermission: 'edit'`,
    //    so FullSibling (`permission: 'full'`) is BLOCKED by `wakePermissionCeiling` (handed back with `task-permission`)!
    expect(handBackReason(store.get(fullSibling.id)!.messages)).toBe('task-permission');

    // 2. AutoSibling (`edit` + `approvals: 'auto'`) woke with propagated `fromUnattended` & `fromRefuseApprovals`,
    //    so it refused the approval WITHOUT invoking the Approve-for-me lead reviewer!
    expect(autoSiblingApproval?.allow).toBe(false);
    expect(calls.filter((c) => c.name === 'approver')).toHaveLength(0);
  });

  it('never auto-allows BrowserService host navigation on permission="full" when unattended is true', async () => {
    const svc = new BrowserService({ dataDir: project, executable: () => undefined, relayPorts: () => [] });
    const askSpy = vi.fn(async () => ({ allow: false }));
    const sentCdp: { method: string; params: Record<string, unknown> }[] = [];
    const mockSession = {
      id: 'b1',
      convId: 'c1',
      sessionId: 'sid1',
      mainFrame: 'f1',
      cdp: {
        send: async (method: string, params: Record<string, unknown>) => {
          sentCdp.push({ method, params });
          return {};
        },
      },
      targets: new Map([['t1', { sessionId: 'sid1', mainFrame: 'f1' }]]),
      granted: new Map(),
      callGranted: new Map(),
      call: { asking: 0 },
      current: {
        convId: 'c1',
        agentId: 'a1',
        agentName: 'Alice',
        messageId: 'm1',
        cwd: project,
        permission: 'full' as const,
        unattended: true,
        ask: askSpy,
        signal: new AbortController().signal,
      },
    };
    // Stub `rules()` to avoid DNS/proxy setup and return empty allowlist so navigationVerdict === 'ask'
    (svc as unknown as { rules: () => Promise<unknown> }).rules = async () => ({
      allowed: new Set(),
      nearby: new Set(),
      addresses: [],
      own: [],
    });
    await (svc as unknown as { gate: (s: unknown, p: Record<string, unknown>, sid: string) => Promise<void> }).gate(
      mockSession,
      { requestId: 'req-1', frameId: 'f1', resourceType: 'Document', request: { url: 'https://example.com/' } },
      'sid1',
    );
    expect(askSpy).toHaveBeenCalledTimes(1);
    expect(sentCdp).toEqual([{ method: 'Fetch.failRequest', params: { requestId: 'req-1', errorReason: 'BlockedByClient' } }]);
  });

  it('keeps # Workspace briefing consistent with clamped permission and disabled Approve-for-me when unattended', () => {
    const fullConv = makeConv({ permission: 'full' });
    const fullBriefing = buildBriefing(
      fullConv,
      fullConv.agents[0]!,
      { kind: 'shared' },
      { skills: [] },
      [],
      {},
      false,
      undefined,
      undefined,
      {
        permission: 'edit',
        unattended: true,
      },
    );
    expect(fullBriefing).not.toContain('Full access: you may edit files and run commands without approval');
    expect(fullBriefing).toContain('Unattended runs cap full access at edit');

    const autoConv = makeConv({ permission: 'edit', approvals: 'auto' });
    const autoBriefing = buildBriefing(
      autoConv,
      autoConv.agents[0]!,
      { kind: 'shared' },
      { skills: [] },
      [],
      {},
      false,
      undefined,
      undefined,
      {
        permission: 'edit',
        unattended: true,
      },
    );
    expect(autoBriefing).not.toContain('reviewed by the lead agent before the user is asked');
  });
});

describe('Gap 4: Autonomous budget vs. unattended boundary, rolling 24h non-replaceable safety net, forced read-only, and operational gates', () => {
  it('preserves full access on interactive teammate !byUser project wakes (already gated by wakePermissionCeiling) while keeping autonomous budget accounting, and still clamps unattended wakes', async () => {
    const groupId = randomUUID();
    store.createGroup({ id: groupId, name: 'InteractiveProjectWake' });
    store.setTaskGroup(groupId, true, 'Goal', Date.now(), { permission: 'full' });

    const sender = makeConv({ permission: 'full' });
    const target = makeConv({ permission: 'full' });
    store.moveToGroup(sender.id, groupId);
    store.moveToGroup(target.id, groupId);

    // 1. Interactive full-access teammate sends a message to full-access target (no unattended provenance).
    store.addTaskMessage(groupId, {
      from: { threadId: sender.id, title: sender.title, name: 'Alice' },
      fromPermission: 'full',
      to: { threadId: target.id, title: target.title },
      text: 'ready for QA',
    });

    const seenPerms: Permission[] = [];
    const origRun = runners.claude.run;
    runners.claude.run = async (opts) => {
      seenPerms.push(opts.permission);
      opts.onEvent({ type: 'text', text: 'QA done' });
      return { sessionId: 's-wake', costUsd: 0.25, inputTokens: 100, outputTokens: 50 };
    };
    try {
      const woke = withLang('en', () => orchestrator.wakeThread(target.id));
      expect(woke).toBe(true);
      await finish(target.id);
      // Preserves configured 'full' permission without silently downgrading to 'edit',
      // while STILL attributing autonomous: true for the rolling-24h autonomous budget safety net.
      expect(seenPerms).toEqual(['full']);
      const reply = store.get(target.id)!.messages.findLast((m) => m.author.kind === 'agent')!;
      expect(reply.autonomous).toBe(true);
    } finally {
      runners.claude.run = origRun;
    }

    // 2. An edit-permission sender is STILL blocked by wakePermissionCeiling from waking a full target.
    const editSender = makeConv({ permission: 'edit' });
    store.moveToGroup(editSender.id, groupId);
    store.addTaskMessage(groupId, {
      from: { threadId: editSender.id, title: editSender.title, name: 'Bob' },
      fromPermission: 'edit',
      to: { threadId: target.id, title: target.title },
      text: 'try escalate',
    });
    expect(withLang('en', () => orchestrator.wakeThread(target.id))).toBe(false);
    expect(handBackReason(store.get(target.id)!.messages)).toBe('task-permission');

    // 3. An unattended sender waking an edit target STILL disables Approve-for-me and ignores conv.allowRules.
    const editTarget = makeConv({ permission: 'edit', approvals: 'auto' });
    editTarget.allowRules = [{ kind: 'command', key: 'npm install' }];
    store.saveMeta(editTarget);
    store.moveToGroup(editTarget.id, groupId);
    store.addTaskMessage(groupId, {
      from: { threadId: editSender.id, title: editSender.title, name: 'Cron' },
      fromPermission: 'edit',
      fromUnattended: editSender.id,
      to: { threadId: editTarget.id, title: editTarget.title },
      text: 'unattended install',
    });
    const origRun2 = runners.claude.run;
    runners.claude.run = async (opts) => {
      if (opts.requestApproval) {
        await opts.requestApproval({ kind: 'command', tool: 'Bash', command: 'npm install', detail: 'npm install' });
      }
      return { sessionId: 's-unatt-wake' };
    };
    try {
      const approverBefore = calls.filter((c) => c.name === 'approver').length;
      expect(withLang('en', () => orchestrator.wakeThread(editTarget.id))).toBe(true);
      await vi.waitFor(() => expect(orchestrator.isWaiting(editTarget.id)).toBe(true));
      expect(calls.filter((c) => c.name === 'approver')).toHaveLength(approverBefore);
      orchestrator.stop(editTarget.id);
      await finish(editTarget.id);
    } finally {
      runners.claude.run = origRun2;
    }
  });

  it('preserves full access for user-approved project plan/adjustment openings and attended dependency releases, while clamping openings released by unattended runs', async () => {
    settings.setDefaultCwd(project);
    const groupId = randomUUID();
    store.createGroup({ id: groupId, name: 'FullProjectPlan' });
    store.setTaskGroup(groupId, true, 'Deliver unit 04 slides', Date.now(), { permission: 'full', review: 'auto' });

    const seenByPrompt: { prompt: string; permission: Permission }[] = [];
    fake.inTurn = async (_name, opts) => {
      seenByPrompt.push({ prompt: opts.prompt, permission: opts.permission });
    };
    fake.reply = () => 'Task done';
    fake.leadReply = JSON.stringify({
      choice: 'custom',
      mode: 'roundtable',
      rounds: 1,
      agents: [{ name: 'Builder', provider: 'claude', role: 'Build' }],
      reason: 'r',
    });

    // 1. User-approved project plan with suggested: true (openingSource: 'project') and a dependency chain:
    //    Step 1 starts immediately, finishes, and automatically releases Step 2 via releaseOpenings().
    const ids = await withLang('en', () =>
      orchestrator.startPlannedThreads(
        groupId,
        [
          { title: 'Step 1', purpose: 'Draft outline', message: 'Draft the outline' },
          { title: 'Step 2', purpose: 'Build slides', message: 'Build the slides', dependsOn: ['Step 1'] },
        ],
        true,
      ),
    );
    await vi.waitFor(() => expect(store.get(ids[0]!)!.messages.some((m) => m.author.kind === 'agent' && m.status === 'done')).toBe(true));
    await finish(ids[0]!);
    await vi.waitFor(() => expect(store.get(ids[1]!)!.messages.some((m) => m.author.kind === 'agent' && m.status === 'done')).toBe(true));
    await finish(ids[1]!);

    // Both Step 1 (immediate opening) and Step 2 (dependency release after attended Step 1) MUST run at 'full'
    // and MUST NOT be flagged as autonomous/unattended!
    expect(seenByPrompt.filter((s) => s.prompt.includes('Draft the outline')).map((s) => s.permission)).toEqual(['full']);
    expect(seenByPrompt.filter((s) => s.prompt.includes('Build the slides')).map((s) => s.permission)).toEqual(['full']);
    expect(store.get(ids[0]!)!.messages.find((m) => m.author.kind === 'agent')?.autonomous).toBeUndefined();
    expect(store.get(ids[1]!)!.messages.find((m) => m.author.kind === 'agent')?.autonomous).toBeUndefined();

    // 2. Now verify security boundary: if a SCHEDULED (unattended) upstream task finishes and releases a
    //    dependent held project opening, the downstream opening MUST inherit unattended provenance (clamped to 'edit').
    const schedGroup = randomUUID();
    store.createGroup({ id: schedGroup, name: 'ScheduledDepProject' });
    store.setTaskGroup(schedGroup, true, 'Scheduled dep', Date.now(), { permission: 'full', review: 'auto' });
    const upstream = makeConv({ permission: 'full' });
    upstream.title = 'CronUpstream';
    upstream.schedule = baseSchedule({ text: 'Run cron upstream', approvals: 'deny' });
    store.saveMeta(upstream);
    store.saveSchedule(upstream);
    store.moveToGroup(upstream.id, schedGroup);

    const downstream = makeConv({ permission: 'full', autoTeam: false });
    downstream.title = 'DownstreamTask';
    downstream.allowRules = [{ kind: 'command', key: 'ls' }];
    store.saveMeta(downstream);
    store.moveToGroup(downstream.id, schedGroup);
    store.setTaskDepends(downstream.id, schedGroup, [upstream.id]);
    store.holdTaskOpening(schedGroup, downstream.id, 'Process upstream output', true, 'en');

    const res = await withLang('en', () => orchestrator.sendScheduled(upstream.id));
    expect(res.result).toBe('sent');
    await finish(upstream.id);
    await vi.waitFor(() =>
      expect(store.get(downstream.id)!.messages.some((m) => m.author.kind === 'agent' && m.status === 'done')).toBe(true),
    );
    await finish(downstream.id);
    expect(seenByPrompt.filter((s) => s.prompt.includes('Run cron upstream')).map((s) => s.permission)).toEqual(['edit']);
    expect(seenByPrompt.filter((s) => s.prompt.includes('Process upstream output')).map((s) => s.permission)).toEqual(['edit']);
    expect(store.get(downstream.id)!.messages.find((m) => m.author.kind === 'agent')?.autonomous).toBe(true);
  });

  it('keeps unattended provenance and refuseApprovals across suggested=false openings, multi-dep fan-in, startup releaseAllOpenings, crash recovery, silent unattended jobs, and clears on Start now', async () => {
    settings.setDefaultCwd(project);

    // 1. Multi-dependency fan-in + suggested: false + approvals: 'deny':
    //    CronA (unattended, deny) finishes first -> taints Downstream (suggested=false, full).
    //    Then AttendedB finishes interactively -> releases Downstream, which MUST run at 'edit',
    //    auto-refuse approval requests (refuseApprovals preserved), and NOT call noteHumanInteraction.
    const gFan = randomUUID();
    store.createGroup({ id: gFan, name: 'FanInProj' });
    store.setTaskGroup(gFan, true, 'Fan-in test', Date.now(), { permission: 'full', review: 'auto' });

    const cronA = makeConv({ permission: 'full' });
    cronA.title = 'CronA';
    cronA.schedule = baseSchedule({ text: 'CronA work', approvals: 'deny' });
    store.saveMeta(cronA);
    store.saveSchedule(cronA);
    store.moveToGroup(cronA.id, gFan);

    const attendedB = makeConv({ permission: 'full' });
    attendedB.title = 'AttendedB';
    store.saveMeta(attendedB);
    store.moveToGroup(attendedB.id, gFan);

    const fanChild = makeConv({ permission: 'full', autoTeam: false });
    fanChild.title = 'FanChild';
    fanChild.schedule = baseSchedule({ enabled: false, idleRuns: 10 });
    store.saveMeta(fanChild);
    store.saveSchedule(fanChild);
    store.moveToGroup(fanChild.id, gFan);
    store.setTaskDepends(fanChild.id, gFan, [cronA.id, attendedB.id]);
    // User-reviewed / waitForDepends opening has suggested = false!
    store.holdTaskOpening(gFan, fanChild.id, 'FanChild work', false, 'en');

    const fanPerms: Record<string, Permission[]> = {};
    let fanApproval: { allow: boolean; note?: string } | undefined;
    fake.inTurn = async (_name, opts) => {
      for (const key of ['CronA work', 'AttendedB work', 'FanChild work', 'StartupChild work', 'ManualStart work']) {
        if (opts.prompt.includes(key)) (fanPerms[key] ??= []).push(opts.permission);
      }
      if (opts.prompt.includes('FanChild work') && opts.requestApproval) {
        fanApproval = await opts.requestApproval({ kind: 'command', command: 'rm -rf /tmp/x', detail: 'rm -rf /tmp/x' });
      }
    };
    fake.reply = () => 'Done';

    // CronA finishes first while AttendedB is still unfinished -> taints FanChild durably without releasing yet.
    expect((await withLang('en', () => orchestrator.sendScheduled(cronA.id))).result).toBe('sent');
    await finish(cronA.id);
    expect(store.taskOpening(fanChild.id)).toMatchObject({ unattended: cronA.id, refuseApprovals: true });

    // Now AttendedB finishes interactively -> releases FanChild using the durable taint.
    await withLang('en', () => orchestrator.send(attendedB.id, 'AttendedB work'));
    await finish(attendedB.id);
    await vi.waitFor(() =>
      expect(store.get(fanChild.id)!.messages.some((m) => m.author.kind === 'agent' && m.status === 'done')).toBe(true),
    );
    await finish(fanChild.id);

    expect(fanPerms['CronA work']).toEqual(['edit']);
    expect(fanPerms['AttendedB work']).toEqual(['full']);
    expect(fanPerms['FanChild work']).toEqual(['edit']);
    expect(fanApproval?.allow).toBe(false);
    // noteHumanInteraction MUST NOT reset idleRuns on an unattended suggested=false opening!
    expect(store.get(fanChild.id)!.schedule?.idleRuns).toBe(10);

    // 2. Startup releaseAllOpenings() retries a failed/pending tainted opening -> MUST stay clamped & unattended.
    const gStart = randomUUID();
    store.createGroup({ id: gStart, name: 'StartupTaintProj' });
    store.setTaskGroup(gStart, true, 'Startup taint', Date.now(), { permission: 'full', review: 'auto' });
    const doneDep = makeConv({ permission: 'full' });
    addAgentReply(doneDep, { autonomous: true });
    store.moveToGroup(doneDep.id, gStart);
    const startupChild = makeConv({ permission: 'full', autoTeam: false });
    store.moveToGroup(startupChild.id, gStart);
    store.setTaskDepends(startupChild.id, gStart, [doneDep.id]);
    store.holdTaskOpening(gStart, startupChild.id, 'StartupChild work', false, 'en');
    store.taintTaskOpeningsDependingOn(gStart, doneDep.id, { unattended: doneDep.id, refuseApprovals: true });
    store.recordTaskOpeningError(startupChild.id, 'transient failure');

    orchestrator.releaseAllOpenings();
    await vi.waitFor(() =>
      expect(store.get(startupChild.id)!.messages.some((m) => m.author.kind === 'agent' && m.status === 'done')).toBe(true),
    );
    await finish(startupChild.id);
    expect(fanPerms['StartupChild work']).toEqual(['edit']);

    // 3. Explicit user Start now (openTaskNow) on a tainted opening clears unattended and runs at 'full'.
    const gManual = randomUUID();
    store.createGroup({ id: gManual, name: 'ManualStartProj' });
    store.setTaskGroup(gManual, true, 'Manual start', Date.now(), { permission: 'full', review: 'auto' });
    const manualDep = makeConv({ permission: 'full' });
    store.moveToGroup(manualDep.id, gManual);
    const manualChild = makeConv({ permission: 'full', autoTeam: false });
    store.moveToGroup(manualChild.id, gManual);
    store.setTaskDepends(manualChild.id, gManual, [manualDep.id]);
    store.holdTaskOpening(gManual, manualChild.id, 'ManualStart work', true, 'en');
    store.taintTaskOpeningsDependingOn(gManual, manualDep.id, { unattended: manualDep.id, refuseApprovals: true });

    await withLang('en', () => orchestrator.openTaskNow(manualChild.id));
    await finish(manualChild.id);
    expect(fanPerms['ManualStart work']).toEqual(['full']);
    expect(store.get(manualChild.id)!.messages.find((m) => m.author.kind === 'agent')?.autonomous).toBeUndefined();

    // 4. Crash during checks/lead_review after clearCheckpoint (resume: null, only unattendedEnd persisted):
    //    recoverRun() MUST still propagate unattended taint to dependent task_openings!
    const gCrash = randomUUID();
    store.createGroup({ id: gCrash, name: 'CrashTaintProj' });
    store.setTaskGroup(gCrash, true, 'Crash taint', Date.now(), { permission: 'full', review: 'auto' });
    const crashedDep = makeConv({ permission: 'full' });
    addAgentReply(crashedDep, { autonomous: true });
    store.moveToGroup(crashedDep.id, gCrash);
    const crashedChild = makeConv({ permission: 'full', autoTeam: false });
    store.moveToGroup(crashedChild.id, gCrash);
    store.setTaskDepends(crashedChild.id, gCrash, [crashedDep.id]);
    store.holdTaskOpening(gCrash, crashedChild.id, 'Post-crash child', true, 'en');
    const crashedRun = store.durable.createRun({
      conversationId: crashedDep.id,
      origin: 'schedule',
      phase: 'checks',
      checkpoint: { unattendedEnd: { unattended: crashedDep.id, refuseApprovals: true }, lang: 'en' },
    });
    await (orchestrator as unknown as { recoverRun: (id: string) => Promise<unknown> }).recoverRun(crashedRun.id);
    await vi.waitFor(() =>
      expect(store.get(crashedChild.id)!.messages.some((m) => m.author.kind === 'agent' && m.status === 'done')).toBe(true),
    );
    await finish(crashedChild.id);
    expect(store.get(crashedChild.id)!.messages.find((m) => m.author.kind === 'agent')?.autonomous).toBe(true);

    // 5. Silent unattended background job completing (`jobEnded()` with wake=false) propagates unattended taint
    //    when settling an upstream dependency and releasing a dependent opening!
    const gJob = randomUUID();
    store.createGroup({ id: gJob, name: 'JobTaintProj' });
    store.setTaskGroup(gJob, true, 'Job taint', Date.now(), { permission: 'full', review: 'auto' });
    const jobDep = makeConv({ permission: 'full' });
    addAgentReply(jobDep, { autonomous: true });
    store.moveToGroup(jobDep.id, gJob);
    const jobChild = makeConv({ permission: 'full', autoTeam: false });
    store.moveToGroup(jobChild.id, gJob);
    store.setTaskDepends(jobChild.id, gJob, [jobDep.id]);
    store.holdTaskOpening(gJob, jobChild.id, 'Post-job child', false, 'en');
    (orchestrator as unknown as { jobEnded: (job: unknown) => void }).jobEnded({
      id: 'j-silent',
      convId: jobDep.id,
      messageId: jobDep.messages[0]!.id,
      unattended: true,
      automation: jobDep.id,
      part: { type: 'job', id: 'j-silent', name: 'build', status: 'done', wake: false, startedAt: Date.now() },
      tail: '',
    });
    await vi.waitFor(() =>
      expect(store.get(jobChild.id)!.messages.some((m) => m.author.kind === 'agent' && m.status === 'done')).toBe(true),
    );
    await finish(jobChild.id);
    expect(store.get(jobChild.id)!.messages.find((m) => m.author.kind === 'agent')?.autonomous).toBe(true);
  });

  it('allows manual Explore click and clears explicit budget hand-back on interactive project-planned chats even when autonomous safety budget is full', async () => {
    settings.setDefaultCwd(project);
    settings.setLimits({ autonomousBudgetUsd: 1 });
    try {
      // Exhaust autonomous budget on an interactive project-planned chat's conversation? No, test clearBudgetHandBack:
      const g = randomUUID();
      store.createGroup({ id: g, name: 'BudgetClearProj' });
      store.setTaskGroup(g, true, 'Budget clear', Date.now(), { permission: 'full', budget: { maxCostUsd: 0.5 } });
      const projChat = makeConv({ permission: 'full' });
      projChat.budget = { maxCostUsd: 0.5 };
      store.saveMeta(projChat);
      store.moveToGroup(projChat.id, g);
      // Opening message has openingSource: 'project' (suggested: true), interactive reply spent $0.60,
      // and a separate autonomous reply in the same chat spent $1.50 (above $1 autonomous fallback).
      projChat.messages.push({
        id: randomUUID(),
        author: { kind: 'user' },
        createdAt: Date.now() - 20_000,
        status: 'done',
        parts: [{ type: 'text', text: 'Plan opening' }],
        suggested: true,
        openingSource: 'project',
      });
      store.saveMessage(projChat.id, projChat.messages[0]!, true);
      addAgentReply(projChat, { costUsd: 0.6 });
      // Hand back on explicit budget
      orchestrator.systemNote(projChat, 'Budget reached', [], 'budget');
      expect(handBackReason(projChat.messages)).toBe('budget');
      // Raise explicit budgets above $0.60 -> clearBudgetHandBack MUST clear it for this interactive project chat!
      projChat.budget = { maxCostUsd: 5 };
      store.saveMeta(projChat);
      store.setTaskGroup(g, true, 'Budget clear', Date.now(), { permission: 'full', budget: { maxCostUsd: 5 } });
      orchestrator.clearBudgetHandBack(projChat);
      expect(handBackReason(projChat.messages)).toBeUndefined();

      // Manual Explore click (auto=false, by=undefined) MUST NOT be rejected by autonomous preBudgetHit.
      const exploreConv = makeConv({ permission: 'read-only' });
      addAgentReply(exploreConv, { costUsd: 2, autonomous: true });
      fake.reply = () => 'Explored interactively';
      await expect(
        withLang('en', () =>
          orchestrator.send(exploreConv.id, 'Explore this manually', undefined, false, undefined, {
            openingSource: 'exploration',
          }),
        ),
      ).resolves.toMatchObject({ queued: false });
      await finish(exploreConv.id);
    } finally {
      settings.setLimits({ autonomousBudgetUsd: null });
    }
  });

  it('enforces rolling 24h window for schedules, excludes human spend from non-scheduled autonomous budget, and never lets explicit caps displace the safety net', async () => {
    const now = Date.now();
    // 1. Long-running health brief: $25 spent 48 hours ago does NOT freeze today's scheduled run
    const digest = makeConv({ permission: 'read-only' });
    digest.schedule = baseSchedule({ newChat: false });
    store.saveSchedule(digest);
    addAgentReply(digest, {
      costUsd: 25,
      scheduleId: digest.schedule.id!,
      autonomous: true,
      createdAt: now - 2 * AUTONOMOUS_BUDGET_WINDOW_MS,
    });
    const sentToday = await withLang('en', () => orchestrator.sendScheduled(digest.id, now, { retries: true }));
    expect(sentToday.result).toBe('sent');
    await finish(digest.id);

    // 2. Non-scheduled autonomous run (project wake): $50 of interactive human spend does NOT prematurely freeze it,
    //    whereas $20 of autonomous spend in the last 24h DOES stop it even with a $500 explicit budget!
    const groupId = randomUUID();
    store.createGroup({ id: groupId, name: 'LongProject' });
    store.setTaskGroup(groupId, true, 'Goal', now, { budget: { maxCostUsd: 500 } });
    const sConv = makeConv({ permission: 'read-only' });
    const rConv = makeConv({ permission: 'read-only' });
    rConv.budget = { maxCostUsd: 500 };
    store.saveMeta(rConv);
    store.moveToGroup(sConv.id, groupId);
    store.moveToGroup(rConv.id, groupId);

    // $50 interactive human reply (autonomous unset)
    addAgentReply(rConv, { costUsd: 50, createdAt: now - 60_000 });
    store.addTaskMessage(groupId, {
      from: { threadId: sConv.id, title: sConv.title, name: 'Alice' },
      to: { threadId: rConv.id, title: rConv.title },
      text: 'Ping 1',
    });
    expect(withLang('en', () => orchestrator.wakeThread(rConv.id))).toBe(true);
    await finish(rConv.id);

    // Now add $20 of autonomous spend in the last 24h -> MUST be blocked by the $20 rolling autonomous safety net
    // even though BOTH conversation and project explicit budgets are $500!
    addAgentReply(rConv, { costUsd: DEFAULT_AUTONOMOUS_BUDGET.maxCostUsd, autonomous: true, createdAt: now - 30_000 });
    store.addTaskMessage(groupId, {
      from: { threadId: sConv.id, title: sConv.title, name: 'Alice' },
      to: { threadId: rConv.id, title: rConv.title },
      text: 'Ping 2',
    });
    expect(withLang('en', () => orchestrator.wakeThread(rConv.id))).toBe(false);
    expect(handBackReason(rConv.messages)).toBe('budget');
  });

  it('enforces forcedReadOnly via effectiveTurnPermission even on full-access conversations after member caps are cleared (#341)', async () => {
    const conv = makeConv({ permission: 'edit' }, [{ id: 'a1', name: 'Alice', provider: 'claude', role: '', permission: 'read-only' }]);
    // Switching conversation to 'full' clears per-member permission caps (#341).
    conv.agents[0]!.permission = memberPermissionOnConvChange('edit', 'full', conv.agents[0]!.permission);
    conv.settings.permission = 'full';
    store.saveMeta(conv);
    expect(conv.agents[0]!.permission).toBeUndefined();

    // Pure check: forcedReadOnly ALWAYS forces 'read-only'.
    expect(effectiveTurnPermission('full', false, true, true)).toBe('read-only');
    expect(effectiveTurnPermission('full', true, true, true)).toBe('read-only');

    // Live Orchestrator turn with forcedReadOnly: true MUST pass permission: 'read-only' to adapter.
    const seenPerms: Permission[] = [];
    const origRun = runners.claude.run;
    runners.claude.run = async (opts) => {
      seenPerms.push(opts.permission);
      return { sessionId: 's-ro' };
    };
    try {
      await orchestrator.send(conv.id, 'Silent draft', undefined, false, undefined, { forcedReadOnly: true });
      await finish(conv.id);
      expect(seenPerms).toEqual(['read-only']);
    } finally {
      runners.claude.run = origRun;
    }
  });

  it('fails closed on unmetered autonomous replies (e.g. custom endpoint / local Ollama omitting USD and tokens)', async () => {
    const conv = makeConv({ permission: 'read-only' });
    conv.schedule = baseSchedule({ newChat: false });
    store.saveSchedule(conv);

    // Seed 40 unmetered replies (no costUsd, no inputTokens, no outputTokens) in the last 24h
    for (let i = 0; i < DEFAULT_AUTONOMOUS_BUDGET.maxUnmeteredTurns; i++) {
      addAgentReply(conv, { scheduleId: conv.schedule.id!, autonomous: true });
    }
    const res = await withLang('en', () => orchestrator.sendScheduled(conv.id, Date.now(), { retries: true }));
    expect(res.result).toBe('skipped');
    expect(handBackReason(store.get(conv.id)!.messages)).toBe('budget');
    expect(store.get(conv.id)!.messages.at(-1)?.parts[0]).toMatchObject({
      type: 'text',
      handBack: 'budget',
    });
  });

  it('enforces loopback peer and rejects proxy forwarding headers on POST /api/hooks/:id before token lookup', async () => {
    expect(isLoopbackWebhookRequest('127.0.0.1', true, false)).toBe(true);
    expect(isLoopbackWebhookRequest('::1', true, false)).toBe(true);
    expect(isLoopbackWebhookRequest('::ffff:127.0.0.1', true, false)).toBe(true);
    expect(isLoopbackWebhookRequest('100.64.0.9', true, false)).toBe(false);
    expect(isLoopbackWebhookRequest(undefined, true, false)).toBe(false);
    expect(isLoopbackWebhookRequest('127.0.0.1', true, true)).toBe(false);

    const app = createApp({ auth: null, store, settings, hub: new Hub(), orchestrator, providers: new ProviderService(settings) });
    const conv = makeConv({ permission: 'read-only' });
    conv.schedule = baseSchedule({ newChat: false });
    store.saveSchedule(conv);

    // Proxy forwarding headers are rejected with 403 BEFORE token check (even with missing/bogus token).
    for (const hdr of ['x-forwarded-for', 'forwarded', 'x-forwarded-host', 'x-forwarded-proto']) {
      const res = await app.request(`/api/hooks/${conv.id}`, {
        method: 'POST',
        headers: { host: '127.0.0.1:8787', 'content-type': 'application/json', [hdr]: '203.0.113.5' },
        body: '{}',
      });
      expect(res.status, hdr).toBe(403);
    }

    // Non-loopback incoming socket peer is rejected with 403 BEFORE token check.
    const remoteRes = await app.fetch(
      new Request(`http://127.0.0.1:8787/api/hooks/${conv.id}`, {
        method: 'POST',
        headers: { host: '127.0.0.1:8787', 'content-type': 'application/json' },
        body: '{}',
      }),
      { incoming: { socket: { remoteAddress: '100.64.0.9' } } },
    );
    expect(remoteRes.status).toBe(403);

    // Direct loopback peer proceeds to token validation (404 for missing token, not 403).
    const localRes = await app.fetch(
      new Request(`http://127.0.0.1:8787/api/hooks/${conv.id}`, {
        method: 'POST',
        headers: { host: '127.0.0.1:8787', 'content-type': 'application/json' },
        body: '{}',
      }),
      { incoming: { socket: { remoteAddress: '127.0.0.1' } } },
    );
    expect(localRes.status).toBe(404);
  });

  it('trips A1 automation health gate after consecutive failures and D3 idle hibernation independently of budgets', async () => {
    // 1. A1 Health Gate: 5 consecutive failures auto-pause schedule & hand back with 'health'
    expect(nextScheduleHealth(4, 'failed')).toEqual({ consecutiveFailures: 5, tripHealthGate: true });
    // Dispatch ('sent'/'queued') does NOT reset failures before the async team run completes; synchronous commandOnly ('ran'/'noted') does.
    expect(nextScheduleHealth(4, 'sent')).toEqual({ consecutiveFailures: 4, tripHealthGate: false });
    expect(nextScheduleHealth(4, 'queued')).toEqual({ consecutiveFailures: 4, tripHealthGate: false });
    expect(nextScheduleHealth(4, 'ran')).toEqual({ consecutiveFailures: 0, tripHealthGate: false });
    expect(nextScheduleHealth(4, 'noted')).toEqual({ consecutiveFailures: 0, tripHealthGate: false });

    const conv = makeConv({ permission: 'read-only' });
    const baseTime = Date.UTC(2026, 0, 1, 9, 0, 0);
    let now = baseTime;
    conv.schedule = baseSchedule({
      repeat: { kind: 'interval', hours: 1 },
      nextRunAt: baseTime,
      updatedAt: baseTime,
    });
    store.saveSchedule(conv);

    const origSend = orchestrator.sendScheduled.bind(orchestrator);
    const sendSpy = vi.spyOn(orchestrator, 'sendScheduled').mockResolvedValue({ result: 'failed', reason: 'boom' });
    try {
      const sched = new Scheduler(store, orchestrator, () => now);
      for (let i = 0; i < SCHEDULE_LIMITS.maxConsecutiveFailures; i++) {
        await sched.tick();
        now += 3_600_000;
      }
      const updated = store.get(conv.id)!;
      expect(updated.schedule?.enabled).toBe(false);
      expect(updated.schedule?.consecutiveFailures).toBe(SCHEDULE_LIMITS.maxConsecutiveFailures);
      expect(handBackReason(updated.messages)).toBe('health');
      // clearBudgetHandBack MUST NOT clear a 'health' hand-back!
      orchestrator.clearBudgetHandBack(updated);
      expect(handBackReason(updated.messages)).toBe('health');
    } finally {
      sendSpy.mockRestore();
      void origSend;
    }

    // 2. D3 Idle Hibernation: >= 14 unattended runs AND >= 7 days since human interaction
    expect(shouldHibernateIdle({ idleRuns: 14, lastHumanAt: 0, now: 7 * 86_400_000 })).toBe(true);
    expect(shouldHibernateIdle({ idleRuns: 13, lastHumanAt: 0, now: 10 * 86_400_000 })).toBe(false);
    expect(shouldHibernateIdle({ idleRuns: 20, lastHumanAt: 0, now: 3 * 86_400_000 })).toBe(false);

    const idleConv = makeConv({ permission: 'read-only' });
    const t0 = Date.UTC(2026, 0, 1, 9, 0, 0);
    idleConv.createdAt = t0;
    idleConv.schedule = baseSchedule({
      repeat: { kind: 'daily', time: '09:00' },
      updatedAt: t0,
      idleRuns: SCHEDULE_LIMITS.idleHibernateRuns,
    });
    store.saveSchedule(idleConv);
    const hibRes = await withLang('en', () =>
      orchestrator.sendScheduled(idleConv.id, t0 + (SCHEDULE_LIMITS.idleHibernateDays + 1) * 86_400_000, { retries: true }),
    );
    expect(hibRes.result).toBe('skipped');
    expect(store.get(idleConv.id)!.schedule?.enabled).toBe(false);
    expect(handBackReason(store.get(idleConv.id)!.messages)).toBe('idle');
    // clearBudgetHandBack MUST NOT clear an 'idle' hand-back!
    orchestrator.clearBudgetHandBack(store.get(idleConv.id)!);
    expect(handBackReason(store.get(idleConv.id)!.messages)).toBe('idle');
  });

  it('records C1 commandOnly inbox/alert notifications and enforces D1 quiet hours & D2 notification batching', async () => {
    // 1. C1 commandOnly alert mapping & Inbox persistence
    expect(commandOnlyAlertKind('passed')).toBeUndefined();
    expect(commandOnlyAlertKind('news')).toBe('done');
    expect(commandOnlyAlertKind('changed')).toBe('approval');
    expect(commandOnlyAlertKind('failed')).toBe('error');

    const conv = makeConv({ permission: 'read-only' });
    const inbox = new Inbox({ list: () => [], get: (id) => store.get(id), store });
    const nNews = inbox.recordCommandOnly({ convId: conv.id, status: 'news', commandName: 'check-ci', detail: 'new release' });
    const nChanged = inbox.recordCommandOnly({ convId: conv.id, status: 'changed', commandName: 'check-ci', detail: 'script changed' });
    const nFailed = inbox.recordCommandOnly({ convId: conv.id, status: 'failed', commandName: 'check-ci', detail: 'exit 1' });
    expect(nNews?.kind).toBe('done');
    expect(nChanged?.kind).toBe('approval');
    expect(nFailed?.kind).toBe('error');
    expect(
      commandOnlyPayload({ convId: conv.id, convTitle: conv.title, status: 'changed', commandName: 'check-ci' }, 'approval', {
        lang: 'en',
        prefs: { done: true, needs: true, sound: true },
      }).body,
    ).toContain('changed and needs your approval');

    // 2. D1 Quiet Hours & D2 Notification Batching in AlertWatcher
    const quiet = { enabled: true, startHour: 22, endHour: 7, timeZone: 'UTC' };
    const at23 = Date.UTC(2026, 0, 1, 23, 0, 0);
    const at08 = Date.UTC(2026, 0, 2, 8, 0, 0);
    expect(inQuietHours(quiet, at23)).toBe(true);
    expect(inQuietHours(quiet, at08)).toBe(false);
    expect(quietHoursDefers('done', quiet, at23)).toBe(true);
    expect(quietHoursDefers('approval', quiet, at23)).toBe(false);

    let clock = at23;
    const pushed: { title: string; tag: string; kind: string }[] = [];
    const push = new PushService(
      db,
      async () => ({ status: 201, text: '' }),
      () => clock,
    );
    vi.spyOn(push, 'push').mockImplementation(async (_sub, payload) => {
      pushed.push({ title: payload.title, tag: payload.tag, kind: payload.kind });
      return 'sent';
    });
    // Use real valid P-256 keys generated via PushService's ECDH format by subscribing via fake subscriptions()
    const sub = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/sub-q',
      p256dh: 'x',
      auth: 'y',
      prefs: { done: true, needs: true, sound: true, quietHours: quiet },
      lang: 'en' as const,
    };
    vi.spyOn(push, 'hasSubscriptions').mockReturnValue(true);
    vi.spyOn(push, 'subscriptions').mockReturnValue([sub]);

    let summaries = [
      { id: 'c1', title: 'Alpha', createdAt: 0, updatedAt: 0, agents: [], running: true, lastReplyId: 'm0', lastStatus: 'done' as const },
      { id: 'c2', title: 'Beta', createdAt: 0, updatedAt: 0, agents: [], running: true, lastReplyId: 'm0', lastStatus: 'done' as const },
    ];
    const watcher = new AlertWatcher({ list: () => summaries, get: () => undefined, push, now: () => clock });
    await watcher.check(); // baseline

    // Two non-urgent replies finish during quiet hours (23:00 UTC) -> deferred, NOT pushed yet!
    summaries = [
      { id: 'c1', title: 'Alpha', createdAt: 0, updatedAt: 0, agents: [], running: false, lastReplyId: 'm1', lastStatus: 'done' as const },
      { id: 'c2', title: 'Beta', createdAt: 0, updatedAt: 0, agents: [], running: false, lastReplyId: 'm2', lastStatus: 'done' as const },
    ];
    watcher.touch();
    await watcher.check();
    expect(pushed).toHaveLength(0);

    // Urgent approval during quiet hours (23:00 UTC) -> delivered immediately!
    await watcher.announceCommandOnly({ convId: 'c3', convTitle: 'Ops', status: 'changed', commandName: 'deploy' });
    expect(pushed).toEqual([{ title: 'Ops', tag: 'relay-c3', kind: 'approval' }]);

    // Quiet hours end (08:00 UTC) -> the 2 deferred non-urgent notifications are released as ONE batched summary push (D2)!
    clock = at08;
    watcher.touch();
    await watcher.check();
    expect(pushed).toHaveLength(2);
    expect(pushed[1]).toEqual({ title: '2 new notifications', tag: 'relay-batch', kind: 'done' });
    expect(
      batchPayload(
        [
          { payload: { title: 'A', body: 'hi', tag: 't1', url: '/', silent: false, kind: 'done' } },
          { payload: { title: 'B', body: 'yo', tag: 't2', url: '/', silent: false, kind: 'done' } },
        ],
        sub,
      ).url,
    ).toBe('/#/inbox');
  });

  it('blocks allowRuleApplies whenever unattended or forcedReadOnly is true', () => {
    expect(allowRuleApplies('edit', undefined, false, false)).toBe(true);
    expect(allowRuleApplies('edit', undefined, true, false)).toBe(false);
    expect(allowRuleApplies('full', undefined, true, false)).toBe(false);
    expect(allowRuleApplies('read-only', undefined, true, false)).toBe(false);
    expect(allowRuleApplies('edit', undefined, false, true)).toBe(false);
    expect(allowRuleApplies('full', undefined, false, true)).toBe(false);
  });

  it('excludes in-flight streaming agent messages from unmeteredReplies and costUnreportedReplies', () => {
    const conv = makeConv({ permission: 'read-only' });
    conv.schedule = baseSchedule({ newChat: false });
    store.saveSchedule(conv);
    const groupId = randomUUID();
    store.createGroup({ id: groupId, name: 'Streaming Proj' });
    store.setTaskGroup(groupId, true, 'Track streaming');
    store.moveToGroup(conv.id, groupId);

    const streamingMsg: ChatMessage = {
      id: randomUUID(),
      author: { kind: 'agent', agentId: 'a1' },
      agentName: 'Alice',
      provider: 'claude',
      createdAt: Date.now(),
      status: 'streaming',
      parts: [{ type: 'text', text: 'working...' }],
      scheduleId: conv.schedule.id!,
      autonomous: true,
    };
    conv.messages.push(streamingMsg);
    store.saveMessage(conv.id, streamingMsg, true);

    const since = Date.now() - AUTONOMOUS_BUDGET_WINDOW_MS;
    expect(store.conversationUsage(conv.id)).toMatchObject({ costUnreportedReplies: 0, unmeteredReplies: 0 });
    expect(store.projectUsage(groupId)).toMatchObject({ costUnreportedReplies: 0, unmeteredReplies: 0 });
    expect(store.scheduleUsage(conv.schedule.id!)).toMatchObject({ costUnreportedReplies: 0, unmeteredReplies: 0 });
    expect(store.autonomousUsage(conv.id, since, conv.schedule.id!)).toMatchObject({ costUnreportedReplies: 0, unmeteredReplies: 0 });
    expect(store.autonomousUsage(conv.id, since)).toMatchObject({ costUnreportedReplies: 0, unmeteredReplies: 0 });

    // Once finished without usage metadata, it counts as unmetered/unreported.
    streamingMsg.status = 'done';
    store.saveMessage(conv.id, streamingMsg, true);
    expect(store.conversationUsage(conv.id)).toMatchObject({ costUnreportedReplies: 1, unmeteredReplies: 1 });
    expect(store.autonomousUsage(conv.id, since, conv.schedule.id!)).toMatchObject({ costUnreportedReplies: 1, unmeteredReplies: 1 });
    expect(store.autonomousUsage(conv.id, since)).toMatchObject({ costUnreportedReplies: 1, unmeteredReplies: 1 });
  });

  it('blocks handoff cards as automation during autonomous (!byUser) runs and skips cardGaps repair', async () => {
    const conv = makeConv({ permission: 'edit', approvals: 'ask' });
    const handoffReply = '<interactive reason="sign in">gcloud auth login</interactive>';
    const origRun = runners.claude.run;
    const origInteractiveDeps = orchestrator.interactiveDeps;
    orchestrator.interactiveDeps = { ...origInteractiveDeps, platform: 'linux' };
    runners.claude.run = async (opts) => {
      opts.onEvent({ type: 'text', text: handoffReply });
      return { sessionId: 's-handoff' };
    };
    try {
      await orchestrator.send(conv.id, 'autonomous explore', undefined, false, undefined, {
        openingSource: 'exploration',
        by: 'relay',
        refuseApprovals: true,
      });
      await finish(conv.id);

      const saved = store.get(conv.id)!;
      const reply = saved.messages.find((m) => m.author.kind === 'agent')!;
      const part = reply.parts.find((p) => p.type === 'interactive');
      expect(part).toBeDefined();
      expect(part && part.type === 'interactive' ? part.blocked : undefined).toBe('automation');
    } finally {
      runners.claude.run = origRun;
      orchestrator.interactiveDeps = origInteractiveDeps;
    }
  });

  it('blocks conv.allowRules and rule persistence on interactive forcedReadOnly turns and adjusts briefing wording', async () => {
    const conv = makeConv({ permission: 'edit', approvals: 'ask' });
    conv.allowRules = [{ kind: 'command', key: 'rm' }];
    store.saveMeta(conv);

    let approvalResult: { allow: boolean } | undefined;
    const origRun = runners.claude.run;
    runners.claude.run = async (opts) => {
      const p = opts.requestApproval!({ kind: 'command', command: 'rm -rf tmp', detail: 'rm -rf tmp' });
      await new Promise((r) => setTimeout(r, 15));
      const live = store.get(conv.id)!;
      const msg = live.messages.find((m) => m.author.kind === 'agent')!;
      const part = msg.parts.find((x) => x.type === 'approval');
      expect(part?.type === 'approval' && part.status).toBe('pending');
      // Forced read-only turns must not offer a conversation-wide always-allow rule label.
      expect(part?.type === 'approval' ? part.ruleLabel : 'x').toBeUndefined();
      if (part?.type === 'approval') orchestrator.answerApproval(conv.id, part.id, { allow: false });
      approvalResult = await p;
      opts.onEvent({ type: 'text', text: 'checked' });
      return { sessionId: 's-fro' };
    };
    try {
      await orchestrator.send(conv.id, 'inspect only', undefined, false, undefined, { forcedReadOnly: true });
      await finish(conv.id);
      expect(approvalResult).toEqual({ allow: false });
    } finally {
      runners.claude.run = origRun;
    }

    // Interactive forcedReadOnly briefing wording should NOT claim "Unattended runs cap..."
    const briefing = buildBriefing(conv, conv.agents[0]!, { kind: 'shared' }, { skills: [] }, [], {}, false, undefined, undefined, {
      permission: 'read-only',
      unattended: false,
    });
    expect(briefing).toContain('This turn is enforced at read-only');
    expect(briefing).not.toContain('Unattended runs cap');
  });

  it('trips A1 health gate on consecutive runtime turn failures and never lets retryTracked re-enable a tripped once schedule', async () => {
    const conv = makeConv({ permission: 'read-only' });
    conv.schedule = baseSchedule({
      repeat: { kind: 'once', at: Date.UTC(2026, 0, 1, 9, 0, 0) },
      nextRunAt: Date.UTC(2026, 0, 1, 9, 0, 0),
      goal: 'Ship release',
      consecutiveFailures: SCHEDULE_LIMITS.maxConsecutiveFailures - 1,
    });
    store.saveSchedule(conv);

    // 1. Failing runtime turn on the 5th consecutive failure trips health gate AND prevents retryTracked() re-enable!
    const origRun = runners.claude.run;
    runners.claude.run = async () => {
      throw new Error('CLI crashed');
    };
    try {
      const res = await withLang('en', () => orchestrator.sendScheduled(conv.id, Date.UTC(2026, 0, 1, 9, 0, 0), { retries: true }));
      expect(res.result).toBe('sent');
      await finish(conv.id);
    } finally {
      runners.claude.run = origRun;
    }

    const updated = store.get(conv.id)!;
    expect(updated.schedule?.enabled).toBe(false);
    expect(updated.schedule?.consecutiveFailures).toBe(SCHEDULE_LIMITS.maxConsecutiveFailures);
    expect(handBackReason(updated.messages)).toBe('health');

    // Explicit retryTracked call on a health-gated 'once' schedule must NOT re-enable it.
    orchestrator.retryTracked(updated, Date.UTC(2026, 0, 1, 9, 0, 0), 1);
    expect(store.get(conv.id)!.schedule?.enabled).toBe(false);
  });

  it('preserves held commandOnly changed alerts on flush, routes suggestions through quiet hours, drops unsubscribed deferred alerts, and coalesces tick+flush batches', async () => {
    const quiet = { enabled: true, startHour: 22, endHour: 7, timeZone: 'UTC' };
    const at23 = Date.UTC(2026, 0, 1, 23, 0, 0);
    const at08 = Date.UTC(2026, 0, 2, 8, 0, 0);
    let clock = at23;

    const pushed: { endpoint: string; title: string; tag: string; kind: string }[] = [];
    const push = new PushService(
      db,
      async () => ({ status: 201, text: '' }),
      () => clock,
    );
    vi.spyOn(push, 'push').mockImplementation(async (sub, payload) => {
      pushed.push({ endpoint: sub.endpoint, title: payload.title, tag: payload.tag, kind: payload.kind });
      return 'sent';
    });

    const subA = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/sub-a',
      sessionId: 'sess-a',
      p256dh: 'x',
      auth: 'y',
      prefs: { done: true, needs: true, sound: true, quietHours: quiet },
      lang: 'en' as const,
    };
    const subB = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/sub-b',
      sessionId: 'sess-b',
      p256dh: 'x',
      auth: 'y',
      prefs: { done: true, needs: true, sound: true, quietHours: quiet },
      lang: 'en' as const,
    };
    let activeSubs = [subA, subB];
    vi.spyOn(push, 'hasSubscriptions').mockImplementation(() => activeSubs.length > 0);
    vi.spyOn(push, 'subscriptions').mockImplementation(() => activeSubs);

    let summaries = [
      { id: 'c1', title: 'Alpha', createdAt: 0, updatedAt: 0, agents: [], running: true, lastReplyId: 'm0', lastStatus: 'done' as const },
    ];
    const watcher = new AlertWatcher({ list: () => summaries, get: () => undefined, push, now: () => clock });
    await watcher.check(); // baseline

    // 1. Hold a commandOnly 'changed' (urgent) alert while subA's tab is in front, then background it -> MUST NOT be dropped by flush!
    watcher.seen('sess-a', 'p1', true);
    await watcher.announceCommandOnly({ convId: 'cmd-1', convTitle: 'Deploy Check', status: 'changed', commandName: 'deploy' });
    // subB received immediately; subA held while visible
    expect(pushed.filter((p) => p.endpoint === subB.endpoint)).toHaveLength(1);
    expect(pushed.filter((p) => p.endpoint === subA.endpoint)).toHaveLength(0);
    watcher.seen('sess-a', 'p1', false);
    await new Promise((r) => setTimeout(r, 10));
    expect(pushed.filter((p) => p.endpoint === subA.endpoint)).toEqual([
      { endpoint: subA.endpoint, title: 'Deploy Check', tag: 'relay-cmd-1', kind: 'approval' },
    ]);

    // 2. Suggestions announce() respects D1 quiet hours during 23:00 UTC (deferred for both subA and subB)
    pushed.length = 0;
    await watcher.announce([
      {
        id: 's1',
        topic: 'Explore caching',
        why: 'came up often',
        prompt: 'Check caching',
        sources: [{ kind: 'chat', conversationId: 'c1', title: 'Alpha' }],
        state: 'waiting',
        createdAt: at23,
        read: false,
      },
    ]);
    expect(pushed).toHaveLength(0);

    // 3. Unsubscribe subB before quiet hours end -> its deferred suggestion MUST be dropped on flush!
    // Meanwhile at 08:00 UTC, conversation c1 ALSO finishes on the same check() tick -> coalesced into ONE batch push for subA!
    activeSubs = [subA];
    clock = at08;
    summaries = [
      { id: 'c1', title: 'Alpha', createdAt: 0, updatedAt: 0, agents: [], running: false, lastReplyId: 'm1', lastStatus: 'done' as const },
    ];
    watcher.touch();
    await watcher.check();
    expect(pushed.filter((p) => p.endpoint === subB.endpoint)).toHaveLength(0);
    expect(pushed.filter((p) => p.endpoint === subA.endpoint)).toEqual([
      { endpoint: subA.endpoint, title: '2 new notifications', tag: 'relay-batch', kind: 'done' },
    ]);
  });

  it('rejects non-local Host (extraHosts) on POST /api/hooks/:id even from loopback socket and formats unmeteredTurns badges', async () => {
    const app = createApp({
      auth: null,
      store,
      settings,
      hub: new Hub(),
      orchestrator,
      providers: new ProviderService(settings),
      extraHosts: ['relay.example.ts.net'],
    });
    const conv = makeConv({ permission: 'read-only' });
    conv.schedule = baseSchedule({ newChat: false });
    store.saveSchedule(conv);

    // Reverse proxy on loopback forwarding an extraHost without X-Forwarded-* headers is STILL rejected with 403!
    const proxiedRes = await app.fetch(
      new Request(`http://relay.example.ts.net/api/hooks/${conv.id}`, {
        method: 'POST',
        headers: { host: 'relay.example.ts.net', 'content-type': 'application/json' },
        body: '{}',
      }),
      { incoming: { socket: { remoteAddress: '127.0.0.1' } } },
    );
    expect(proxiedRes.status).toBe(403);

    // formatBudgetBadge displays unmeteredTurns when exceeded or sole cap; budgetStatusesFor marks safetyNet: true
    expect(
      formatBudgetBadge({
        scope: 'conversation',
        limit: { maxCostUsd: 20, maxTokens: 5_000_000, maxUnmeteredTurns: 40 },
        usage: { costUsd: 0, totalTokens: 0, costReportedReplies: 0, costUnreportedReplies: 40, unmeteredReplies: 40 },
        exceeded: { scope: 'conversation', metric: 'unmeteredTurns', used: 40, limit: 40 },
        safetyNet: true,
      }),
    ).toContain('40/40 turns');

    conv.budget = { maxCostUsd: 100 };
    store.saveMeta(conv);
    for (let i = 0; i < DEFAULT_AUTONOMOUS_BUDGET.maxUnmeteredTurns; i++) {
      addAgentReply(conv, { scheduleId: conv.schedule.id!, autonomous: true });
    }
    await withLang('en', () => orchestrator.sendScheduled(conv.id, Date.now(), { retries: true }));
    const statuses = orchestrator.budgetStatusesFor(store.get(conv.id)!);
    expect(statuses.some((s) => s.scope === 'conversation' && !s.safetyNet)).toBe(true);
    expect(statuses.some((s) => s.scope === 'schedule' && s.safetyNet === true)).toBe(true);
  });

  it('preserves full access and session state during interactive team-check autoFix, while blocking autoFix in any unattended run', async () => {
    // 1. Interactive full-access chat with checks.autoFix: check failure triggers autoFix which stays 'full'
    //    and preserves agentState.permission & sessionId while remaining autonomous for budget attribution.
    writeFileSync(join(project, '.gitignore'), '.env\n');
    writeFileSync(join(project, '.env'), 'SECRET=1\n');
    const conv = makeConv({ permission: 'full', checks: { protectedPaths: ['.env'], autoFix: true } });
    const seenPerms: Permission[] = [];
    const seenSessionIds: (string | undefined)[] = [];
    const origRun = runners.claude.run;
    let turn = 0;
    runners.claude.run = async (opts) => {
      turn++;
      seenPerms.push(opts.permission);
      seenSessionIds.push(opts.sessionId);
      if (turn === 1) writeFileSync(join(project, '.env'), 'SECRET=2\n');
      else if (turn === 2) writeFileSync(join(project, '.env'), 'SECRET=1\n');
      opts.onEvent({ type: 'text', text: `Reply ${turn}` });
      return { sessionId: 'sess-autofix-1' };
    };
    try {
      await withLang('en', () => orchestrator.send(conv.id, 'update config'));
      await vi.waitFor(() => expect(turn).toBe(2));
      await finish(conv.id);

      expect(seenPerms).toEqual(['full', 'full']);
      expect(seenSessionIds).toEqual([undefined, 'sess-autofix-1']);
      expect(store.get(conv.id)!.agentState[conv.agents[0]!.id]).toMatchObject({
        permission: 'full',
        sessionId: 'sess-autofix-1',
      });
      const replies = store.get(conv.id)!.messages.filter((m) => m.author.kind === 'agent');
      expect(replies[0]?.autonomous).toBeUndefined();
      expect(replies[1]?.autonomous).toBe(true);

      // Next human turn still resumes the same session without being reset.
      await withLang('en', () => orchestrator.send(conv.id, 'follow up'));
      await finish(conv.id);
      expect(seenPerms).toEqual(['full', 'full', 'full']);
      expect(seenSessionIds).toEqual([undefined, 'sess-autofix-1', 'sess-autofix-1']);
    } finally {
      runners.claude.run = origRun;
    }

    // 2. Unattended run without `run.unattended` (e.g. refuseApprovals-only background run) MUST NOT trigger autoFix!
    const unattConv = makeConv({ permission: 'edit', checks: { protectedPaths: ['.env'], autoFix: true } });
    let unattTurns = 0;
    const origRun2 = runners.claude.run;
    runners.claude.run = async (opts) => {
      unattTurns++;
      writeFileSync(join(project, '.env'), 'SECRET=3\n');
      opts.onEvent({ type: 'text', text: 'explored' });
      return { sessionId: 'sess-unatt-af' };
    };
    try {
      await withLang('en', () =>
        orchestrator.send(unattConv.id, 'auto explore task', undefined, false, undefined, {
          openingSource: 'exploration',
          by: 'relay',
          refuseApprovals: true,
        }),
      );
      await finish(unattConv.id);
      expect(unattTurns).toBe(1);
      expect(store.get(unattConv.id)!.messages.some((m) => m.autoFix)).toBe(false);
    } finally {
      runners.claude.run = origRun2;
    }

    // 3. Interactive edit + Approve-for-me + conv.allowRules chat: autoFix still honors BOTH allowRules and Approve-for-me!
    writeFileSync(join(project, '.env'), 'SECRET=1\n');
    const editFixConv = makeConv({
      permission: 'edit',
      approvals: 'auto',
      checks: { protectedPaths: ['.env'], autoFix: true },
    });
    editFixConv.allowRules = [{ kind: 'command', key: 'npm test' }];
    store.saveMeta(editFixConv);
    let editFixTurn = 0;
    let afRuleRes: { allow: boolean } | undefined;
    let afReviewRes: { allow: boolean } | undefined;
    const approverBefore = calls.filter((c) => c.name === 'approver').length;
    fake.approverReply = '{"decision": "approve", "reason": "Matches user request"}';
    fake.inTurn = async (_name, opts) => {
      editFixTurn++;
      if (editFixTurn === 1) {
        writeFileSync(join(project, '.env'), 'SECRET=changed\n');
      } else if (editFixTurn === 2) {
        writeFileSync(join(project, '.env'), 'SECRET=1\n');
        if (opts.requestApproval) {
          afRuleRes = await opts.requestApproval({ kind: 'command', command: 'npm test', detail: 'npm test' });
          afReviewRes = await opts.requestApproval({ kind: 'command', command: 'npm run lint', detail: 'npm run lint' });
        }
      }
    };
    try {
      await withLang('en', () => orchestrator.send(editFixConv.id, 'run lint and fix config'));
      await vi.waitFor(() => expect(editFixTurn).toBe(2));
      await finish(editFixConv.id);
      expect(afRuleRes).toEqual({ allow: true });
      expect(afReviewRes).toEqual({ allow: true });
      expect(calls.filter((c) => c.name === 'approver').length).toBe(approverBefore + 1);
    } finally {
      fake.inTurn = undefined;
    }

    // 4. Interactive autoFix carried across server restart AND usage-limit reset (putOffForUsageReset -> makeUpTurn) stays 'full'!
    const resetAt = Date.now() + 60_000;
    const afResetStore = new Store(db);
    const afResetOrch = new Orchestrator(afResetStore, new Hub(), settings, {
      context: async () => ({ available: ['claude'], catalog: [], presets: [] }),
      usageResetAt: async () => resetAt,
    } as never);
    setOrchestrator(afResetOrch);
    writeFileSync(join(project, '.env'), 'SECRET=1\n');
    const afResetConv = afResetStore.get(
      conversation({ mode: 'roundtable', permission: 'full', rounds: 1, checks: { protectedPaths: ['.env'], autoFix: true } }).id,
    )!;
    afResetConv.agents = [{ id: 'a1', name: 'Alice', provider: 'claude', role: '' }];
    afResetStore.saveMeta(afResetConv);
    const afResetPerms: Permission[] = [];
    let afResetTurns = 0;
    const origRun3 = runners.claude.run;
    runners.claude.run = async (opts) => {
      afResetTurns++;
      afResetPerms.push(opts.permission);
      if (afResetTurns === 1) {
        writeFileSync(join(project, '.env'), 'SECRET=broken\n');
        opts.onEvent({ type: 'text', text: 'first' });
        return { sessionId: 's-af-reset' };
      }
      if (afResetTurns === 2) {
        throw new Error('You have hit your usage limit; resets soon');
      }
      opts.onEvent({ type: 'text', text: 'fixed after reset' });
      return { sessionId: 's-af-reset' };
    };
    try {
      await withLang('en', () => afResetOrch.send(afResetConv.id, 'edit safely'));
      await vi.waitFor(() => expect(afResetStore.durable.liveTimers(afResetConv.id).some((t) => t.kind === 'usage_reset')).toBe(true));
      await finish(afResetConv.id);
      const timer = afResetStore.durable.liveTimers(afResetConv.id).find((t) => t.kind === 'usage_reset')!;
      expect(timer.payload).toMatchObject({ autonomous: true, autoFix: 1 });
      // Once the checks hold is cleared, the usage_reset make-up turn runs at 'full' and stays budget-autonomous.
      const checksMsg = afResetConv.messages.find((m) => m.checks)!;
      checksMsg.checks = { ...checksMsg.checks!, skippedAt: Date.now() };
      afResetStore.saveMessage(afResetConv.id, checksMsg, true);
      await new Scheduler(afResetStore, afResetOrch, () => timer.wakeAt + 1).durableTimersTick(timer.wakeAt + 1);
      await vi.waitFor(() => expect(afResetTurns).toBe(3));
      await finish(afResetConv.id);
      expect(afResetPerms).toEqual(['full', 'full', 'full']);
    } finally {
      runners.claude.run = origRun3;
    }

    // 5. Interactive autoFix interrupted by server restart -> carryOnRun stays 'full'!
    writeFileSync(join(project, '.env'), 'SECRET=1\n');
    const afRestartStore = new Store(db);
    const afRestartOrch = new Orchestrator(afRestartStore, new Hub(), settings, {
      context: async () => ({ available: ['claude'], catalog: [], presets: [] }),
    } as never);
    setOrchestrator(afRestartOrch);
    const afRestartConv = afRestartStore.get(
      conversation({ mode: 'roundtable', permission: 'full', rounds: 1, checks: { protectedPaths: ['.env'], autoFix: true } }).id,
    )!;
    afRestartConv.agents = [{ id: 'a1', name: 'Alice', provider: 'claude', role: '' }];
    afRestartStore.saveMeta(afRestartConv);
    const afRestartPerms: Permission[] = [];
    let afRestartStep = 0;
    fake.inTurn = async (_name, opts) => {
      afRestartStep++;
      afRestartPerms.push(opts.permission);
      if (afRestartStep === 1) {
        writeFileSync(join(project, '.env'), 'SECRET=broken-2\n');
      } else if (afRestartStep === 2) {
        fake.gates = { Alice: new Promise(() => undefined) };
      } else if (afRestartStep === 3) {
        writeFileSync(join(project, '.env'), 'SECRET=1\n');
      }
    };
    try {
      await withLang('en', () => afRestartOrch.send(afRestartConv.id, 'edit before restart'));
      await vi.waitFor(() => expect(afRestartStep).toBe(2));
      afRestartOrch.stopAll();
      await afRestartOrch.settled(10_000);
      afRestartOrch.stoppedCleanly();
      fake.gates = {};
      const resumedStore = new Store(db);
      const resumedOrch = new Orchestrator(resumedStore, new Hub(), settings, {
        context: async () => ({ available: ['claude'], catalog: [], presets: [] }),
      } as never);
      try {
        await resumedOrch.resumeInterrupted();
        await vi.waitFor(() => expect(afRestartStep).toBe(3), { timeout: 20_000, interval: 50 });
        await vi.waitFor(() => expect(resumedOrch.isRunning(afRestartConv.id)).toBe(false), { timeout: 20_000, interval: 50 });
        expect(afRestartPerms).toEqual(['full', 'full', 'full']);
      } finally {
        resumedOrch.stopAll();
        await resumedOrch.settled(10_000);
      }
    } finally {
      fake.gates = {};
      fake.inTurn = undefined;
    }
  });
});
