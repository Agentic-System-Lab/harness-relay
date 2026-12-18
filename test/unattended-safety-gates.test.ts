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
import { calls, conversation, fake, finish, orchestrator, project, runners, settings, store, withLang } from './orchestrator-harness';
import { DEFAULT_AUTONOMOUS_BUDGET, checkBudgetHierarchy, checkBudgetScope, emptyBudgetUsage } from '../src/shared/budget';
import { handBackReason, handedBack, relayMade } from '../src/shared/handBack';
import {
  effectiveTurnPermission,
  type ChatMessage,
  type Conversation,
  type ConversationSchedule,
  type HandBackReason,
  type Permission,
} from '../src/shared/types';
import { ToolGateway, gatewayDecision, type GatewayContext, type GatewayTool } from '../src/server/gateway';
import { takePin } from '../src/server/fixedCommands';

function makeConv(over: Partial<Conversation['settings']> = {}, agents?: Conversation['agents']): Conversation {
  const c = conversation({ mode: 'roundtable', permission: 'edit', rounds: 1, ...over });
  if (agents) c.agents = agents;
  else c.agents = [{ id: 'a1', name: 'Alice', provider: 'claude', role: '' }];
  store.saveMeta(c);
  return c;
}

function addAgentReply(
  conv: Conversation,
  usage: { costUsd?: number; inputTokens?: number; outputTokens?: number; scheduleId?: string },
): ChatMessage {
  const msg: ChatMessage = {
    id: randomUUID(),
    author: { kind: 'agent', agentId: conv.agents[0]?.id ?? 'a1' },
    agentName: conv.agents[0]?.name ?? 'Alice',
    provider: 'claude',
    createdAt: Date.now(),
    status: 'done',
    parts: [{ type: 'text', text: 'done' }],
    meta: {
      ...(usage.costUsd !== undefined ? { costUsd: usage.costUsd } : {}),
      ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
      ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
    },
    ...(usage.scheduleId ? { scheduleId: usage.scheduleId } : {}),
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

    // Explicit higher limit overrides fallback cleanly
    expect(
      checkBudgetHierarchy([{ scope: 'schedule', limit: { maxCostUsd: 20 }, usage: overUsd }], {
        autonomous: true,
        fallbackScope: 'schedule',
        fallbackUsage: overUsd,
      }),
    ).toBeUndefined();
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
    const jReply = addAgentReply(jConv, { costUsd: DEFAULT_AUTONOMOUS_BUDGET.maxCostUsd });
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
    addAgentReply(rConv, { costUsd: DEFAULT_AUTONOMOUS_BUDGET.maxCostUsd });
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
    const fReply = addAgentReply(fConv, { inputTokens: DEFAULT_AUTONOMOUS_BUDGET.maxTokens, outputTokens: 0 });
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
});
