import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  calls,
  conversation,
  db,
  fake,
  finish,
  orchestrator,
  project,
  runners,
  settings,
  store,
  AgentRunError,
  Orchestrator,
  Hub,
  withLang,
} from './orchestrator-harness';
import {
  addBudgetUsage,
  budgetStatuses,
  checkBudgetHierarchy,
  checkBudgetScope,
  effectiveClaudeBudgetUsd,
  emptyBudgetUsage,
  remainingBudgetUsd,
} from '../src/shared/budget';
import { AUTH_ALERT_COOLDOWN_MS, AuthAlertTracker, authAlertDecision, authStateAfterEvent } from '../src/shared/authAlert';
import { BUDGET_EXCEEDED, type ChatMessage, type Conversation, type ConversationSchedule, type ServerEvent } from '../src/shared/types';
import { handBackReason } from '../src/shared/handBack';
import { splitHandoffs } from '../src/shared/handoffs';
import { splitSteps } from '../src/shared/steps';
import { buildBriefing, handoffGuide, handoffSection, previewGuide, previewSection, relayGuide } from '../src/server/prompt';
import { buildPlannerPrompt, buildRevisePrompt } from '../src/server/planner';
import { guideTool } from '../src/server/gateway';
import { classifyRunError } from '../src/server/turnRecovery';
import { claudeOtherAccountSession } from '../src/server/agents/claude';
import { Inbox } from '../src/server/inbox';
import { AlertWatcher, authAccountDisplay, authExpiredPayload } from '../src/server/alerts';
import { inboxHref, readPayloadFor } from '../src/web/inbox';
import { budgetToDraft, formatBudgetBadge, parseBudgetDraft } from '../src/web/budget';
import { createApp } from '../src/server/app';
import { ProviderService } from '../src/server/providers';
import { PushService } from '../src/server/push';
import { CliLogin } from '../src/server/login';

function makeConv(
  agentsList: Conversation['agents'] = [{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }],
  over: Partial<Conversation['settings']> = {},
): Conversation {
  const c = conversation({ permission: 'read-only', ...over });
  c.agents = agentsList;
  store.saveMeta(c);
  return c;
}

function makeGroup(name: string) {
  const g = { id: randomUUID(), name };
  store.createGroup(g);
  return g;
}

function addAgentReply(
  conv: Conversation,
  usage: { costUsd?: number; inputTokens?: number; outputTokens?: number; scheduleId?: string },
): ChatMessage {
  const msg: ChatMessage = {
    id: randomUUID(),
    author: { kind: 'agent' as const, agentId: conv.agents[0]?.id ?? 'a1' },
    agentName: conv.agents[0]?.name ?? 'Builder',
    provider: 'claude' as const,
    createdAt: Date.now(),
    status: 'done' as const,
    parts: [{ type: 'text' as const, text: 'done' }],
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

function sampleSchedule(over: Partial<ConversationSchedule> = {}): ConversationSchedule {
  return {
    text: 'Check nightly status',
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

describe('Item 1: Hierarchical Soft Budget Limits', () => {
  it('evaluates scopes, hierarchy precedence, coverage gaps, and remaining USD retry tightening purely', () => {
    let u = emptyBudgetUsage();
    u = addBudgetUsage(u, { costUsd: 0.1, inputTokens: 1000, outputTokens: 500, countReply: true });
    u = addBudgetUsage(u, { costUsd: 0.2, inputTokens: 2000, outputTokens: 1000, countReply: true });
    u = addBudgetUsage(u, { inputTokens: 500, outputTokens: 500, countReply: true }); // unreported USD cost
    expect(u).toEqual({
      costUsd: 0.3,
      totalTokens: 5500,
      costReportedReplies: 2,
      costUnreportedReplies: 1,
      unmeteredReplies: 0,
    });

    // IEEE 754 safe exact threshold check (0.1 + 0.2 === 0.3)
    expect(checkBudgetScope('conversation', { maxCostUsd: 0.3 }, u)).toEqual({
      scope: 'conversation',
      metric: 'costUsd',
      used: 0.3,
      limit: 0.3,
    });
    expect(checkBudgetScope('conversation', { maxCostUsd: 0.31, maxTokens: 5000 }, u)).toEqual({
      scope: 'conversation',
      metric: 'tokens',
      used: 5500,
      limit: 5000,
    });

    // Hierarchy precedence: Conversation -> Project -> Schedule
    const hitConv = checkBudgetHierarchy([
      { scope: 'conversation', limit: { maxCostUsd: 0.2 }, usage: u },
      { scope: 'project', limit: { maxCostUsd: 0.2 }, usage: u },
      { scope: 'schedule', limit: { maxCostUsd: 0.2 }, usage: u },
    ]);
    expect(hitConv?.scope).toBe('conversation');

    const hitProj = checkBudgetHierarchy([
      { scope: 'conversation', limit: { maxCostUsd: 10 }, usage: u },
      { scope: 'project', limit: { maxCostUsd: 0.25 }, usage: u },
      { scope: 'schedule', limit: { maxCostUsd: 0.25 }, usage: u },
    ]);
    expect(hitProj?.scope).toBe('project');

    const hitSched = checkBudgetHierarchy([
      { scope: 'conversation', limit: { maxCostUsd: 10 }, usage: u },
      { scope: 'project', limit: { maxCostUsd: 10 }, usage: u },
      { scope: 'schedule', limit: { maxTokens: 5000 }, usage: u },
    ]);
    expect(hitSched?.scope).toBe('schedule');

    // Remaining USD never negative and tightens monotonically across retries
    const entries = [
      { limit: { maxCostUsd: 2.0 }, usage: { ...emptyBudgetUsage(), costUsd: 0.5 } },
      { limit: { maxCostUsd: 1.5 }, usage: { ...emptyBudgetUsage(), costUsd: 0.2 } },
    ];
    expect(remainingBudgetUsd(entries, 1.0, 0)).toBe(1.0);
    expect(remainingBudgetUsd(entries, 1.0, 0.4)).toBe(0.6);
    expect(remainingBudgetUsd(entries, 1.0, 0.9)).toBe(0.1);
    expect(remainingBudgetUsd(entries, 1.0, 1.2)).toBe(0);
    expect(effectiveClaudeBudgetUsd(entries, 1.0, 0.4)).toBe(0.6);
    expect(effectiveClaudeBudgetUsd(entries, 1.0, 1.0)).toBe(0);
    expect(effectiveClaudeBudgetUsd([], undefined, 0)).toBeUndefined();

    // Budget statuses & web helpers
    const statuses = budgetStatuses([{ scope: 'conversation', limit: { maxCostUsd: 1, maxTokens: 10_000 }, usage: u }]);
    expect(statuses).toHaveLength(1);
    expect(formatBudgetBadge(statuses[0]!)).toBe('$0.30/$1.00 · 6k/10k tok');
    expect(parseBudgetDraft(budgetToDraft({ maxCostUsd: 2.5, maxTokens: 50_000 }))).toEqual({
      value: { maxCostUsd: 2.5, maxTokens: 50_000 },
    });
    expect(parseBudgetDraft({ maxCostUsd: '-1', maxTokens: '' })).toEqual({ error: 'costUsd' });
    expect(parseBudgetDraft({ maxCostUsd: '', maxTokens: '500' })).toEqual({ error: 'tokens' });
  });

  it('aggregates usage across conversations, multi-thread projects, and in-chat/newChat schedules in SQLite', () => {
    const group = makeGroup('Project Alpha');
    store.setTaskGroup(group.id, true, 'Ship budget feature', Date.now(), { budget: { maxCostUsd: 1.0 } });

    const c1 = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], { permission: 'read-only' });
    const c2 = makeConv([{ id: 'a2', name: 'Reviewer', provider: 'claude', role: '' }], { permission: 'read-only' });
    store.moveToGroup(c1.id, group.id);
    store.moveToGroup(c2.id, group.id);

    addAgentReply(c1, { costUsd: 0.4, inputTokens: 1000, outputTokens: 200 });
    addAgentReply(c2, { costUsd: 0.35, inputTokens: 800, outputTokens: 400 });
    addAgentReply(c2, { inputTokens: 300, outputTokens: 100 }); // unreported USD

    const projUsage = store.projectUsage(group.id);
    expect(projUsage).toEqual({
      costUsd: 0.75,
      totalTokens: 2800,
      costReportedReplies: 2,
      costUnreportedReplies: 1,
      unmeteredReplies: 0,
    });

    // Schedule usage across both in-chat and newChat conversations via schedule_id
    c1.schedule = sampleSchedule({ budget: { maxCostUsd: 0.5 }, newChat: true });
    store.saveSchedule(c1);
    const schedId = c1.schedule.id!;
    expect(schedId).toBeTruthy();
    addAgentReply(c1, { costUsd: 0.2, inputTokens: 500, outputTokens: 100, scheduleId: schedId });
    addAgentReply(c2, { costUsd: 0.35, inputTokens: 700, outputTokens: 200, scheduleId: schedId });

    const schedUsage = store.scheduleUsage(schedId);
    expect(schedUsage).toEqual({
      costUsd: 0.55,
      totalTokens: 1500,
      costReportedReplies: 2,
      costUnreportedReplies: 0,
      unmeteredReplies: 0,
    });
  });

  describe('table-driven gate over every start / retry / schedule / wake / resume entry point', () => {
    const cases: {
      name: string;
      scope: 'conversation' | 'project' | 'schedule';
      run: () => Promise<{ convId: string; extraCheck?: () => void }>;
    }[] = [
      {
        name: 'send() blocked by conversation USD budget',
        scope: 'conversation',
        run: async () => {
          const conv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], { permission: 'read-only' });
          conv.budget = { maxCostUsd: 0.5 };
          store.saveMeta(conv);
          addAgentReply(conv, { costUsd: 0.5 });
          const msgsBefore = conv.messages.length;
          await expect(orchestrator.send(conv.id, 'hello')).rejects.toMatchObject({ status: 409, code: BUDGET_EXCEEDED });
          // Hand-back note added once; no user message posted
          expect(conv.messages.length).toBe(msgsBefore + 1);
          expect(conv.messages.some((m) => m.author.kind === 'user')).toBe(false);
          // Second call produces zero extra side effects (no duplicate hand-back note)
          await expect(orchestrator.send(conv.id, 'again')).rejects.toMatchObject({ status: 409, code: BUDGET_EXCEEDED });
          expect(conv.messages.length).toBe(msgsBefore + 1);
          return { convId: conv.id };
        },
      },
      {
        name: 'send() blocked by project token budget summed across threads',
        scope: 'project',
        run: async () => {
          const group = makeGroup('Budget Proj');
          store.setTaskGroup(group.id, true, 'Goal', Date.now(), { budget: { maxTokens: 2000 } });
          const c1 = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], { permission: 'read-only' });
          const c2 = makeConv([{ id: 'a2', name: 'Tester', provider: 'claude', role: '' }], { permission: 'read-only' });
          store.moveToGroup(c1.id, group.id);
          store.moveToGroup(c2.id, group.id);
          addAgentReply(c1, { inputTokens: 1200, outputTokens: 900 });
          await expect(orchestrator.send(c2.id, 'start')).rejects.toMatchObject({ status: 409, code: BUDGET_EXCEEDED });
          return { convId: c2.id };
        },
      },
      {
        name: 'retry() blocked when budget exceeded',
        scope: 'conversation',
        run: async () => {
          const conv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], { permission: 'read-only' });
          const userMsg = {
            id: randomUUID(),
            author: { kind: 'user' as const },
            createdAt: Date.now(),
            status: 'done' as const,
            parts: [{ type: 'text' as const, text: 'hi' }],
          };
          conv.messages.push(userMsg);
          store.saveMessage(conv.id, userMsg, true);
          const reply = addAgentReply(conv, { costUsd: 1.0 });
          conv.budget = { maxCostUsd: 0.5 };
          store.saveMeta(conv);
          await expect(orchestrator.retry(conv.id, reply.id)).rejects.toMatchObject({ status: 409, code: BUDGET_EXCEEDED });
          return { convId: conv.id };
        },
      },
      {
        name: 'sendScheduled() in-chat blocked by schedule USD budget',
        scope: 'schedule',
        run: async () => {
          const conv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], { permission: 'read-only' });
          conv.schedule = sampleSchedule({ budget: { maxCostUsd: 0.25 }, newChat: false });
          store.saveSchedule(conv);
          addAgentReply(conv, { costUsd: 0.3, scheduleId: conv.schedule.id! });
          const res = await orchestrator.sendScheduled(conv.id);
          expect(res.result).toBe('skipped');
          if (res.result === 'skipped') expect(res.reason).toMatch(/budget|預算/i);
          return { convId: conv.id };
        },
      },
      {
        name: 'sendScheduled() newChat blocked without creating a new conversation',
        scope: 'schedule',
        run: async () => {
          const conv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], { permission: 'read-only' });
          conv.schedule = sampleSchedule({ budget: { maxCostUsd: 0.5 }, newChat: true });
          store.saveSchedule(conv);
          addAgentReply(conv, { costUsd: 0.5, scheduleId: conv.schedule.id! });
          const countBefore = store.list(() => false).length;
          const res = await orchestrator.sendScheduled(conv.id);
          expect(res.result).toBe('skipped');
          expect('chatId' in res ? res.chatId : undefined).toBeUndefined();
          expect(store.list(() => false).length).toBe(countBefore);
          return { convId: conv.id };
        },
      },
      {
        name: 'wakeThread() blocked by project budget without posting a wake message',
        scope: 'project',
        run: async () => {
          const group = makeGroup('Wake Proj');
          store.setTaskGroup(group.id, true, 'Goal', Date.now(), { budget: { maxCostUsd: 0.1 } });
          const c1 = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], { permission: 'read-only' });
          const c2 = makeConv([{ id: 'a2', name: 'Reviewer', provider: 'claude', role: '' }], { permission: 'read-only' });
          store.moveToGroup(c1.id, group.id);
          store.moveToGroup(c2.id, group.id);
          addAgentReply(c1, { costUsd: 0.2 });
          store.addTaskMessage(group.id, {
            from: { threadId: c1.id, title: c1.title, name: 'Builder' },
            to: { threadId: c2.id, title: c2.title },
            text: 'Please review',
          });
          const woke = orchestrator.wakeThread(c2.id);
          expect(woke).toBe(false);
          expect(c2.messages.some((m) => m.taskWake)).toBe(false);
          return { convId: c2.id };
        },
      },
      {
        name: 'resumeInterrupted() blocked by conversation budget without starting any turn or posting duplicate Run failed note',
        scope: 'conversation',
        run: async () => {
          const conv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], {
            mode: 'roundtable',
            permission: 'read-only',
          });
          conv.budget = { maxCostUsd: 0.2 };
          store.saveMeta(conv);
          addAgentReply(conv, { costUsd: 0.25 });
          // Plant an interrupted durable run with a resume checkpoint so resumeInterrupted() tries to carry it on
          const rec = store.durable.createRun({
            conversationId: conv.id,
            origin: 'user',
            checkpoint: {
              resume: {
                mode: 'roundtable',
                active: ['a1'],
                rest: [],
                participants: ['a1'],
                round: 1,
                rounds: 1,
                hopsLeft: 1,
                lang: 'en',
                at: Date.now() + 10,
              },
            },
          });
          await orchestrator.resumeInterrupted();
          expect(store.durable.getRun(rec.id)?.status).toBe('aborted');
          const sysNotes = conv.messages.filter((m) => m.author.kind === 'system');
          expect(sysNotes).toHaveLength(1);
          expect(sysNotes[0]!.parts[0]!.type === 'text' ? sysNotes[0]!.parts[0]!.text : '').not.toMatch(/Run failed/i);
          return { convId: conv.id };
        },
      },
      {
        name: 'resend() blocked by conversation budget without truncating history',
        scope: 'conversation',
        run: async () => {
          const conv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], { permission: 'read-only' });
          const userMsg = {
            id: randomUUID(),
            author: { kind: 'user' as const },
            createdAt: Date.now(),
            status: 'done' as const,
            parts: [{ type: 'text' as const, text: 'original prompt' }],
          };
          conv.messages.push(userMsg);
          store.saveMessage(conv.id, userMsg, true);
          const reply = addAgentReply(conv, { costUsd: 0.5 });
          conv.budget = { maxCostUsd: 0.4 };
          store.saveMeta(conv);
          await expect(orchestrator.resend(conv.id, userMsg.id, 'edited prompt')).rejects.toMatchObject({
            status: 409,
            code: BUDGET_EXCEEDED,
          });
          expect(conv.messages.some((m) => m.id === userMsg.id)).toBe(true);
          expect(conv.messages.some((m) => m.id === reply.id)).toBe(true);
          return { convId: conv.id };
        },
      },
      {
        name: 'answerSteps() blocked by conversation budget and rolls back card answer cleanly',
        scope: 'conversation',
        run: async () => {
          const conv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], { permission: 'read-only' });
          const msg: ChatMessage = {
            id: randomUUID(),
            author: { kind: 'agent', agentId: 'a1' },
            agentName: 'Builder',
            provider: 'claude',
            createdAt: Date.now(),
            status: 'done',
            asked: true,
            parts: [{ type: 'steps', items: [{ text: 'Confirm deploy', done: false }] }],
            meta: { costUsd: 0.5 },
          };
          conv.messages.push(msg);
          store.saveMessage(conv.id, msg, true);
          conv.pause = { mode: 'roundtable', askers: ['a1'], rest: [], participants: ['a1'], round: 1, rounds: 1 };
          conv.budget = { maxCostUsd: 0.5 };
          store.saveMeta(conv);
          await expect(orchestrator.answerSteps(conv.id, msg.id, { done: [0] })).rejects.toMatchObject({
            status: 409,
            code: BUDGET_EXCEEDED,
          });
          const stepsPart = msg.parts[0]!;
          expect(stepsPart.type === 'steps' ? stepsPart.answer : 'bad').toBeUndefined();
          return { convId: conv.id };
        },
      },
      {
        name: 'answerUi() blocked by conversation budget and rolls back UI card answer cleanly',
        scope: 'conversation',
        run: async () => {
          const conv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], { permission: 'read-only' });
          const partId = randomUUID();
          const msg: ChatMessage = {
            id: randomUUID(),
            author: { kind: 'agent', agentId: 'a1' },
            agentName: 'Builder',
            provider: 'claude',
            createdAt: Date.now(),
            status: 'done',
            asked: true,
            parts: [
              {
                type: 'ui',
                id: partId,
                asks: true,
                spec: {
                  title: 'Pick one',
                  intent: 'decide',
                  components: [
                    {
                      type: 'choice',
                      id: 'pick',
                      label: 'Pick',
                      options: [{ value: 'a', label: 'A' }],
                      required: true,
                    },
                  ],
                },
              },
            ],
            meta: { costUsd: 0.6 },
          };
          conv.messages.push(msg);
          store.saveMessage(conv.id, msg, true);
          conv.pause = { mode: 'roundtable', askers: ['a1'], rest: [], participants: ['a1'], round: 1, rounds: 1 };
          conv.budget = { maxCostUsd: 0.5 };
          store.saveMeta(conv);
          await expect(orchestrator.answerUi(conv.id, msg.id, partId, { pick: 'a' })).rejects.toMatchObject({
            status: 409,
            code: BUDGET_EXCEEDED,
          });
          const uiPart = msg.parts[0]!;
          expect(uiPart.type === 'ui' ? uiPart.answer : 'bad').toBeUndefined();
          return { convId: conv.id };
        },
      },
      {
        name: 'makeUpTurn() via usage_reset timer blocked by conversation budget without starting a turn',
        scope: 'conversation',
        run: async () => {
          const conv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], { permission: 'read-only' });
          const userMsg = {
            id: randomUUID(),
            author: { kind: 'user' as const },
            createdAt: Date.now(),
            status: 'done' as const,
            parts: [{ type: 'text' as const, text: 'retry after reset' }],
          };
          conv.messages.push(userMsg);
          store.saveMessage(conv.id, userMsg, true);
          const failedReply = addAgentReply(conv, { costUsd: 0.5 });
          conv.budget = { maxCostUsd: 0.5 };
          store.saveMeta(conv);
          const timer = store.durable.scheduleTimer({
            dedupeKey: `usage-reset:${conv.id}:a1`,
            kind: 'usage_reset',
            conversationId: conv.id,
            wakeAt: Date.now() - 1000,
            payload: {
              agentId: 'a1',
              messageId: failedReply.id,
              questionId: userMsg.id,
              refuseApprovals: false,
              account: '',
              lang: 'en',
            },
          });
          const claimed = store.durable.claimTimer(timer.id);
          expect(claimed).toBeDefined();
          await orchestrator.handleDurableTimer(claimed!);
          return { convId: conv.id };
        },
      },
      {
        name: 'startAutoFix() blocked by conversation budget without posting duplicate Run failed note',
        scope: 'conversation',
        run: async () => {
          const conv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], { permission: 'read-only' });
          const reply = addAgentReply(conv, { costUsd: 0.5 });
          reply.checks = {
            status: 'failed',
            when: 'run',
            checkedAt: Date.now(),
            outcomes: [{ rule: 'command', command: 'npm test', status: 'failed' }],
          };
          store.saveMessage(conv.id, reply, true);
          conv.budget = { maxCostUsd: 0.5 };
          store.saveMeta(conv);
          const started = (
            orchestrator as unknown as {
              startAutoFix: (c: Conversation, next: { messageId: string; agentId: string; attempt: number }) => boolean;
            }
          ).startAutoFix(conv, { messageId: reply.id, agentId: 'a1', attempt: 1 });
          expect(started).toBe(false);
          await orchestrator.settled(5_000);
          const sysNotes = conv.messages.filter((m) => m.author.kind === 'system');
          expect(sysNotes).toHaveLength(1);
          expect(sysNotes[0]!.parts[0]!.type === 'text' ? sysNotes[0]!.parts[0]!.text : '').not.toMatch(/Run failed/i);
          return { convId: conv.id };
        },
      },
      {
        name: 'jobEnded() blocked by conversation budget without starting a wake run',
        scope: 'conversation',
        run: async () => {
          const conv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], { permission: 'read-only' });
          const reply = addAgentReply(conv, { costUsd: 0.5 });
          const part = {
            type: 'job' as const,
            id: 'job-1',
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
          reply.parts.push(part);
          store.saveMessage(conv.id, reply, true);
          conv.budget = { maxCostUsd: 0.5 };
          store.saveMeta(conv);
          (orchestrator as unknown as { jobEnded: (job: unknown) => void }).jobEnded({
            id: 'job-1',
            convId: conv.id,
            messageId: reply.id,
            agentId: 'a1',
            agentName: 'Builder',
            part,
            unattended: false,
          });
          await orchestrator.settled(5_000);
          return { convId: conv.id };
        },
      },
      {
        name: 'queued scheduled message blocked by schedule budget in start() before draining queue or creating durable_runs',
        scope: 'schedule',
        run: async () => {
          const conv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], { permission: 'read-only' });
          conv.schedule = sampleSchedule({ budget: { maxCostUsd: 0.3 }, newChat: false });
          store.saveSchedule(conv);
          addAgentReply(conv, { costUsd: 0.35, scheduleId: conv.schedule.id! });
          conv.queue = [
            {
              id: randomUUID(),
              author: { kind: 'user' },
              createdAt: Date.now(),
              status: 'done',
              scheduled: true,
              parts: [{ type: 'text', text: 'queued scheduled tick' }],
            },
          ];
          store.saveMeta(conv);
          const runsBefore = store.durable.listRuns(conv.id).length;
          (orchestrator as unknown as { startQueued: (c: Conversation) => boolean }).startQueued(conv);
          await orchestrator.settled(5_000);
          expect(conv.queue).toHaveLength(1);
          expect(store.durable.listRuns(conv.id).length).toBe(runsBefore);
          const sysNotes = conv.messages.filter((m) => m.author.kind === 'system');
          expect(sysNotes).toHaveLength(1);
          expect(sysNotes[0]!.parts[0]!.type === 'text' ? sysNotes[0]!.parts[0]!.text : '').not.toMatch(/Run failed/i);
          return { convId: conv.id };
        },
      },
    ];

    for (const tc of cases) {
      it(tc.name, async () => {
        calls.length = 0;
        const { convId, extraCheck } = await withLang('en', () => tc.run());
        expect(calls).toHaveLength(0);
        const conv = store.get(convId)!;
        expect(handBackReason(conv.messages)).toBe('budget');
        extraCheck?.();
      });
    }
  });

  it('stops mid-run before the next speaker when turn 1 crosses the budget, and tightens Claude --max-budget-usd on retry', async () => {
    settings.setLimits({ turnRetries: 2, modelSwitches: 0 });
    const conv = makeConv(
      [
        { id: 'a1', name: 'First', provider: 'claude', role: '', limits: { usd: 2.0 } },
        { id: 'a2', name: 'Second', provider: 'claude', role: '' },
      ],
      { mode: 'roundtable', rounds: 1, permission: 'read-only' },
    );
    conv.budget = { maxCostUsd: 0.5 };
    store.saveMeta(conv);

    // Intercept real runner options to inspect `limits.usd` tightening across a retry!
    const origRun = runners.claude.run;
    const seenMaxBudgets: (number | undefined)[] = [];
    let attemptNum = 0;
    runners.claude.run = async (opts) => {
      seenMaxBudgets.push(opts.limits?.usd);
      attemptNum++;
      if (attemptNum === 1) {
        // Transient connection error after spending $0.20
        throw new AgentRunError('ECONNRESET', false, { costUsd: 0.2, inputTokens: 100, outputTokens: 50 }, 'connection');
      }
      // Second attempt succeeds and spends $0.35 (total $0.55 >= $0.50 cap!)
      opts.onEvent({ type: 'text', text: 'First done' });
      return { sessionId: 's1', costUsd: 0.35, inputTokens: 200, outputTokens: 100 };
    };
    try {
      orchestrator.retryWaitMs = () => 1;
      await withLang('en', () => orchestrator.send(conv.id, 'Go'));
      await orchestrator.settled(5_000);
    } finally {
      runners.claude.run = origRun;
    }

    // Attempt 1 received min(agent $2.00, conv remaining $0.50) = $0.50
    // Retry attempt 2 subtracted the $0.20 spent on attempt 1 -> $0.30!
    expect(seenMaxBudgets).toEqual([0.5, 0.3]);
    // Second speaker NEVER ran because First pushed cumulative spend to $0.55 >= $0.50
    const agentReplies = conv.messages.filter((m) => m.author.kind === 'agent');
    expect(agentReplies).toHaveLength(1);
    expect(agentReplies[0]!.agentName).toBe('First');
    expect(handBackReason(conv.messages)).toBe('budget');
  });

  it('skips post-reply repair attempt (askedAgain) when turn 1 crosses soft budget, and emits live budgetStatuses updates', async () => {
    const hub = new Hub();
    const events: ServerEvent[] = [];
    const customOrch = new Orchestrator(store, hub, settings, {
      context: async () => ({ available: ['claude'], catalog: [], presets: store.listPresets() }),
    });
    const group = makeGroup('Repair Budget Proj');
    store.setTaskGroup(group.id, true, 'Test repair gate', Date.now());
    const conv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], {
      mode: 'roundtable',
      rounds: 1,
      permission: 'read-only',
    });
    conv.budget = { maxCostUsd: 0.5 };
    store.saveMeta(conv);
    store.moveToGroup(conv.id, group.id);
    const unsub = hub.subscribe(conv.id, (ev) => events.push(ev));

    const origRun = runners.claude.run;
    let runCount = 0;
    runners.claude.run = async (opts) => {
      runCount++;
      // Emit a cross-platform undone project block (target thread does not exist) -> triggers askedAgain repair on all OSes!
      opts.onEvent({
        type: 'text',
        text: 'Handing off.\n\n<task-message to="NonexistentThread">Please follow up.</task-message>',
      });
      // Spend $0.55 >= $0.50 cap on the first attempt
      return { sessionId: 's-repair', costUsd: 0.55, inputTokens: 300, outputTokens: 150 };
    };
    try {
      await withLang('en', () => customOrch.send(conv.id, 'Send update to peer'));
      await customOrch.settled(5_000);
    } finally {
      runners.claude.run = origRun;
      unsub();
    }

    // Repair attempt was skipped because turn 1 already exceeded the $0.50 budget!
    expect(runCount).toBe(1);
    expect(handBackReason(conv.messages)).toBe('budget');
    // undoneNotice() still finalized cleanly by attaching the undone-block notice on the reply
    const reply = conv.messages.find((m) => m.author.kind === 'agent')!;
    expect(reply.parts.some((p) => p.type === 'notice')).toBe(true);
    // Live `conversation` SSE event carried updated budgetStatuses!
    const convEvents = events.filter((e): e is Extract<ServerEvent, { type: 'conversation' }> => e.type === 'conversation');
    expect(convEvents.some((e) => (e.budgetStatuses?.[0]?.usage.costUsd ?? 0) >= 0.55)).toBe(true);
  });

  it('stops mid-run in relay mode before next hop, in parallel mode before round 2, and skips lead review when budget exceeded', async () => {
    // 1) Relay mode: First @mentions Second, but turn 1 crosses budget -> Second never runs
    const relayConv = makeConv(
      [
        { id: 'a1', name: 'First', provider: 'claude', role: '' },
        { id: 'a2', name: 'Second', provider: 'claude', role: '' },
      ],
      { mode: 'relay', maxHops: 4, permission: 'read-only', leadReview: true },
    );
    relayConv.budget = { maxCostUsd: 0.2 };
    store.saveMeta(relayConv);

    const origRun = runners.claude.run;
    let relayCalls = 0;
    runners.claude.run = async (opts) => {
      relayCalls++;
      opts.onEvent({ type: 'text', text: '@Second please continue' });
      return { sessionId: `s-r-${relayCalls}`, costUsd: 0.25, inputTokens: 100, outputTokens: 50 };
    };
    try {
      await withLang('en', () => orchestrator.send(relayConv.id, 'Start relay'));
      await orchestrator.settled(5_000);
    } finally {
      runners.claude.run = origRun;
    }
    // Neither @Second nor lead review ran!
    expect(relayCalls).toBe(1);
    expect(handBackReason(relayConv.messages)).toBe('budget');
    expect(relayConv.messages.some((m) => m.review)).toBe(false);

    // 2) Parallel mode: rounds=2, round 1 pushes spend over cap -> round 2 never runs
    const parConv = makeConv(
      [
        { id: 'a1', name: 'First', provider: 'claude', role: '' },
        { id: 'a2', name: 'Second', provider: 'claude', role: '' },
      ],
      { mode: 'parallel', rounds: 2, permission: 'read-only' },
    );
    parConv.budget = { maxCostUsd: 0.3 };
    store.saveMeta(parConv);
    let parCalls = 0;
    runners.claude.run = async (opts) => {
      parCalls++;
      opts.onEvent({ type: 'text', text: 'Round 1 reply' });
      return { sessionId: `s-p-${parCalls}`, costUsd: 0.2, inputTokens: 100, outputTokens: 50 };
    };
    try {
      await withLang('en', () => orchestrator.send(parConv.id, 'Parallel 2 rounds'));
      await orchestrator.settled(5_000);
    } finally {
      runners.claude.run = origRun;
    }
    expect(parCalls).toBe(2); // Round 1 only (2 agents); round 2 skipped!
    expect(handBackReason(parConv.messages)).toBe('budget');
  });

  it('clears budget hand-backs on schedule delete, project disable, moving out of a project, and raising a newChat schedule budget', async () => {
    const providers = new ProviderService(settings);
    const push = new PushService(db);
    const app = createApp({ auth: null, store, orchestrator, providers, settings, hub: new Hub(), push });
    const req = (method: string, path: string, body?: unknown) =>
      app.request(path, {
        method,
        headers: { Host: '127.0.0.1:8789', Origin: 'http://127.0.0.1:8789', 'Content-Type': 'application/json', 'X-Relay-Lang': 'en' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });

    // 1) Schedule delete clears budget hand-back
    const sConv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }]);
    sConv.schedule = sampleSchedule({ budget: { maxCostUsd: 0.1 }, newChat: false });
    store.saveSchedule(sConv);
    addAgentReply(sConv, { costUsd: 0.2, scheduleId: sConv.schedule.id! });
    await withLang('en', () => orchestrator.sendScheduled(sConv.id));
    expect(handBackReason(sConv.messages)).toBe('budget');
    expect((await req('DELETE', `/api/conversations/${sConv.id}/schedule`)).status).toBe(200);
    expect(handBackReason(sConv.messages)).toBeUndefined();

    // 2) Raising a newChat: true schedule's budget clears budget hand-back on the spawned chat too!
    const schedOwner = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }]);
    schedOwner.schedule = sampleSchedule({ budget: { maxCostUsd: 0.1 }, newChat: true });
    store.saveSchedule(schedOwner);
    const spawned = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }]);
    schedOwner.schedule.lastChatId = spawned.id;
    store.saveSchedule(schedOwner);
    addAgentReply(spawned, { costUsd: 0.2, scheduleId: schedOwner.schedule.id! });
    // Budget status resolves schedule cap on spawned chat
    expect(orchestrator.budgetStatusesFor(spawned).some((st) => st.scope === 'schedule' && st.exceeded)).toBe(true);
    // Simulate spawned chat handed back for schedule budget
    (orchestrator as unknown as { handleBudgetExceeded: (c: Conversation, h: unknown) => void }).handleBudgetExceeded(spawned, {
      scope: 'schedule',
      metric: 'costUsd',
      used: 0.2,
      limit: 0.1,
    });
    expect(handBackReason(spawned.messages)).toBe('budget');
    const raiseSched = await req('PUT', `/api/conversations/${schedOwner.id}/schedule`, {
      ...sampleSchedule({ budget: { maxCostUsd: 5.0 }, newChat: true }),
    });
    expect(raiseSched.status).toBe(200);
    expect(handBackReason(spawned.messages)).toBeUndefined();

    // 3) Disabling a project (task: false) clears budget hand-back on its threads
    const gDisable = makeGroup('Disable Proj');
    store.setTaskGroup(gDisable.id, true, 'Goal', Date.now(), { budget: { maxCostUsd: 0.1 } });
    const pChat = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }]);
    store.moveToGroup(pChat.id, gDisable.id);
    addAgentReply(pChat, { costUsd: 0.2 });
    await expect(withLang('en', () => orchestrator.send(pChat.id, 'go'))).rejects.toMatchObject({ code: BUDGET_EXCEEDED });
    expect(handBackReason(pChat.messages)).toBe('budget');
    expect((await req('PUT', `/api/groups/${gDisable.id}/task`, { task: false })).status).toBe(200);
    expect(handBackReason(pChat.messages)).toBeUndefined();

    // 4) Moving a chat out of a project clears budget hand-back on both the moved chat and remaining thread now under budget
    const gMove = makeGroup('Move Proj');
    store.setTaskGroup(gMove.id, true, 'Goal', Date.now(), { budget: { maxCostUsd: 0.25 } });
    const heavy = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }]);
    const light = makeConv([{ id: 'a2', name: 'Tester', provider: 'claude', role: '' }]);
    store.moveToGroup(heavy.id, gMove.id);
    store.moveToGroup(light.id, gMove.id);
    addAgentReply(heavy, { costUsd: 0.2 });
    addAgentReply(light, { costUsd: 0.1 });
    await expect(withLang('en', () => orchestrator.send(heavy.id, 'go'))).rejects.toMatchObject({ code: BUDGET_EXCEEDED });
    await expect(withLang('en', () => orchestrator.send(light.id, 'go'))).rejects.toMatchObject({ code: BUDGET_EXCEEDED });
    expect(handBackReason(heavy.messages)).toBe('budget');
    expect(handBackReason(light.messages)).toBe('budget');
    const moveRes = await req('PUT', `/api/conversations/${heavy.id}/group`, { groupId: null, confirmTask: true });
    expect(moveRes.status).toBe(200);
    expect(handBackReason(heavy.messages)).toBeUndefined();
    expect(handBackReason(light.messages)).toBeUndefined();
  });

  it('exposes budget CRUD and usage status over HTTP API and clears budget hand-back when raised', async () => {
    const providers = new ProviderService(settings);
    const push = new PushService(db);
    const app = createApp({ auth: null, store, orchestrator, providers, settings, hub: new Hub(), push });
    const req = (method: string, path: string, body?: unknown) =>
      app.request(path, {
        method,
        headers: { Host: '127.0.0.1:8789', Origin: 'http://127.0.0.1:8789', 'Content-Type': 'application/json', 'X-Relay-Lang': 'en' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });

    // Create conversation with budget
    const createRes = await req('POST', '/api/conversations', {
      title: 'Budget API Test',
      agents: [{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: project },
      budget: { maxCostUsd: 0.5, maxTokens: 10_000 },
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as Conversation;
    expect(created.budget).toEqual({ maxCostUsd: 0.5, maxTokens: 10_000 });

    // Exceed budget
    const live = store.get(created.id)!;
    addAgentReply(live, { costUsd: 0.6, inputTokens: 1000, outputTokens: 500 });
    await expect(orchestrator.send(created.id, 'blocked')).rejects.toMatchObject({ status: 409, code: BUDGET_EXCEEDED });
    expect(handBackReason(live.messages)).toBe('budget');

    // GET /api/conversations/:id/budget shows exceeded status
    const budgetRes = await req('GET', `/api/conversations/${created.id}/budget`);
    expect(budgetRes.status).toBe(200);
    const budgetBody = (await budgetRes.json()) as { statuses: { exceeded?: { scope: string; metric: string } }[] };
    expect(budgetBody.statuses[0]?.exceeded).toMatchObject({ scope: 'conversation', metric: 'costUsd' });

    // Raise budget via PATCH -> clears budget hand-back!
    const patchRes = await req('PATCH', `/api/conversations/${created.id}`, { budget: { maxCostUsd: 5.0 } });
    expect(patchRes.status).toBe(200);
    expect(handBackReason(live.messages)).toBeUndefined();

    // Invalid budget rejected with 400
    const badRes = await req('PATCH', `/api/conversations/${created.id}`, { budget: { maxCostUsd: -5 } });
    expect(badRes.status).toBe(400);

    // Project budget via PUT /api/groups/:id/task
    const group = makeGroup('API Proj');
    const taskRes = await req('PUT', `/api/groups/${group.id}/task`, {
      task: true,
      goal: 'Ship API budget',
      budget: { maxCostUsd: 12.5, maxTokens: 200_000 },
    });
    expect(taskRes.status).toBe(200);
    expect(store.getGroup(group.id)?.task?.budget).toEqual({ maxCostUsd: 12.5, maxTokens: 200_000 });
  });

  it('includes read-only soft budgets and member limits in buildPlannerPrompt() and buildRevisePrompt(), and omits them when unset', () => {
    const baseSettings = {
      mode: 'roundtable' as const,
      rounds: 1,
      maxHops: 4,
      permission: 'read-only' as const,
      cwd: project,
    };
    const ctx = { available: ['claude' as const], catalog: [], presets: [] };
    const plainAgent = { id: 'a1', name: 'Builder', provider: 'claude' as const, role: 'Build things' };

    // Omitted completely when neither budgets nor member limits are configured
    const planPlain = buildPlannerPrompt('Build a CLI', baseSettings, ctx, {
      current: { agents: [plainAgent], settings: baseSettings },
    });
    const planNoBudgetsArg = buildPlannerPrompt('Build a CLI', baseSettings, ctx, {
      current: { agents: [plainAgent], settings: baseSettings },
      budgets: [],
    });
    expect(planPlain).toBe(planNoBudgetsArg);
    expect(planPlain).not.toContain('Active soft budget limits');
    expect(planPlain).not.toContain('Existing member per-turn/session limits');

    const revisePlain = buildRevisePrompt('Add a reviewer', { agents: [plainAgent], settings: baseSettings }, baseSettings, ctx, {
      budgets: [],
    });
    expect(revisePlain).not.toContain('Active soft budget limits');
    expect(revisePlain).not.toContain('Existing member per-turn/session limits');

    // Includes all three scopes with accurate remaining USD/tokens, coverage note, read-only rule, and staffing guidance
    const statuses = budgetStatuses([
      {
        scope: 'conversation',
        limit: { maxCostUsd: 2.5, maxTokens: 50_000 },
        usage: { costUsd: 0.75, totalTokens: 12_000, costReportedReplies: 2, costUnreportedReplies: 1 },
      },
      {
        scope: 'project',
        limit: { maxCostUsd: 10 },
        usage: { costUsd: 4.25, totalTokens: 0, costReportedReplies: 5, costUnreportedReplies: 0 },
      },
      {
        scope: 'schedule',
        limit: { maxTokens: 100_000 },
        usage: { costUsd: 0, totalTokens: 80_000, costReportedReplies: 0, costUnreportedReplies: 0 },
      },
    ]);
    const limitedAgents = [
      { ...plainAgent, limits: { usd: 1.25 } },
      { id: 'a2', name: 'Helper', provider: 'goose' as const, role: 'Check', limits: { steps: 12 } },
    ];

    const planWithBudget = buildPlannerPrompt('Build a CLI', baseSettings, ctx, {
      current: { agents: limitedAgents, settings: baseSettings },
      budgets: statuses,
    });
    expect(planWithBudget).toContain('Active soft budget limits (set by the user; read-only — you cannot change them):');
    expect(planWithBudget).toContain(
      '- Conversation: USD $0.75 spent / $2.50 limit ($1.75 remaining; 1 earlier reply did not report USD); tokens 12,000 spent / 50,000 limit (38,000 remaining)',
    );
    expect(planWithBudget).toContain('- Project: USD $4.25 spent / $10.00 limit ($5.75 remaining)');
    expect(planWithBudget).toContain('- Schedule: tokens 80,000 spent / 100,000 limit (20,000 remaining)');
    expect(planWithBudget).toContain('Existing member per-turn/session limits (set by the user; read-only — kept if the member stays):');
    expect(planWithBudget).toContain('- @Builder (claude): $1.25/turn');
    expect(planWithBudget).toContain('- @Helper (goose): 12 steps/turn');
    expect(planWithBudget).toContain('prefer a leaner team');

    const reviseWithBudget = buildRevisePrompt('Trim the team', { agents: limitedAgents, settings: baseSettings }, baseSettings, ctx, {
      budgets: statuses,
    });
    expect(reviseWithBudget).toContain('Active soft budget limits (set by the user; read-only — you cannot change them):');
    expect(reviseWithBudget).toContain('- Conversation: USD $0.75 spent / $2.50 limit ($1.75 remaining');
    expect(reviseWithBudget).toContain('- Project: USD $4.25 spent / $10.00 limit ($5.75 remaining)');
    expect(reviseWithBudget).toContain('- Schedule: tokens 80,000 spent / 100,000 limit (20,000 remaining)');
    expect(reviseWithBudget).toContain('- @Builder (claude): $1.25/turn');
    expect(reviseWithBudget).toContain('- @Helper (goose): 12 steps/turn');
  });

  it('passes live budgetStatusesFor(conv) into the lead prompt during designTeam() and reviseTeam()', async () => {
    const group = makeGroup('Lead Budget Project');
    store.setTaskGroup(group.id, true, 'Keep costs predictable', Date.now(), { budget: { maxCostUsd: 8.0 } });
    const conv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: 'Build', limits: { usd: 1.5 } }], {
      mode: 'roundtable',
      rounds: 1,
      permission: 'read-only',
      autoTeam: true,
      autoConfirm: false,
    });
    conv.budget = { maxCostUsd: 2.0, maxTokens: 40_000 };
    store.saveMeta(conv);
    store.moveToGroup(conv.id, group.id);
    addAgentReply(conv, { costUsd: 0.4, inputTokens: 6_000, outputTokens: 4_000 });

    fake.leadReply = JSON.stringify({ choice: 'keep', reason: 'Lean team fits the remaining budget.' });
    await orchestrator.send(conv.id, 'Plan the next step');
    await finish(conv.id);

    const leadCall = calls.find((c) => c.name === 'lead');
    expect(leadCall).toBeDefined();
    expect(leadCall!.prompt).toContain('Active soft budget limits (set by the user; read-only — you cannot change them):');
    expect(leadCall!.prompt).toContain(
      '- Conversation: USD $0.40 spent / $2.00 limit ($1.60 remaining); tokens 10,000 spent / 40,000 limit (30,000 remaining)',
    );
    expect(leadCall!.prompt).toContain('- Project: USD $0.40 spent / $8.00 limit ($7.60 remaining)');
    expect(leadCall!.prompt).toContain('- @Builder (claude): $1.50/turn');

    // reviseTeam() also passes live budget statuses into the lead prompt
    const before = calls.length;
    fake.reviseReply = JSON.stringify({
      mode: 'roundtable',
      rounds: 1,
      maxHops: 4,
      agents: [{ name: 'Builder', provider: 'claude' }],
      reason: 'Kept a single-member team for the remaining budget.',
    });
    await orchestrator.reviseTeam(conv.id, {
      request: 'Keep it lean',
      agents: conv.agents,
      settings: conv.settings,
    });
    const reviseCall = calls.slice(before).find((c) => c.name === 'reviser');
    expect(reviseCall).toBeDefined();
    expect(reviseCall!.prompt).toContain(
      '- Conversation: USD $0.40 spent / $2.00 limit ($1.60 remaining); tokens 10,000 spent / 40,000 limit (30,000 remaining)',
    );
    expect(reviseCall!.prompt).toContain('- Project: USD $0.40 spent / $8.00 limit ($7.60 remaining)');
    expect(reviseCall!.prompt).toContain('- @Builder (claude): $1.50/turn');
  });
});

describe('Item 2: Briefing Compression & On-Demand relay_guide Tool', () => {
  it('compresses handoff and preview sections dramatically while staying stable and syntax-complete without gateway', async () => {
    const conv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], { permission: 'read-only' });
    const fullHandoffLen = handoffGuide('darwin').length;
    const compactHandoffLen = handoffSection('darwin').length;
    const fullPreviewLen = previewGuide().length;
    const compactPreviewLen = previewSection().length;

    // Dramatic reduction (> 5,500 chars saved per turn!)
    expect(fullHandoffLen + fullPreviewLen - (compactHandoffLen + compactPreviewLen)).toBeGreaterThan(5_000);
    expect(compactHandoffLen).toBeLessThan(1_500);
    expect(compactPreviewLen).toBeLessThan(800);

    // Prefix stability across turns in the same conversation, and retained in read-only mode
    const b1 = buildBriefing(conv, conv.agents[0]!);
    const b2 = buildBriefing(conv, conv.agents[0]!);
    expect(b1).toBe(b2);
    expect(b1).toContain('<secret name="NAME"');
    expect(b1).toContain('<command name="slug"');
    expect(b1).toContain('<command-run name="slug">');
    expect(b1).toContain('<interactive reason="why">');
    expect(b1).toContain('<steps>');
    expect(b1).toContain('[Preview app](api/Dockerfile)');
    expect(b1).toContain('relay_guide');

    // Verify handoff parsers still parse blocks written following the compact hints
    const parsedHandoffs = splitHandoffs(
      'Need key.\n<secret name="API_KEY" label="API Key" url="https://example.com">for calls</secret>\n',
    );
    expect(parsedHandoffs.blocks).toHaveLength(1);
    const parsedSteps = splitSteps('Do this:\n<steps>\n1. Open portal\n</steps>');
    expect(parsedSteps.steps).toEqual(['Open portal']);

    // On-demand gateway tool `relay_guide` returns full detailed guides and handles unknown topics
    const tool = guideTool('darwin');
    expect(tool.name).toBe('relay_guide');
    expect(tool.tier).toBe('read');
    const runTool = tool.run!;
    const ctx = {} as Parameters<typeof runTool>[1];
    const hRes = await runTool({ topic: 'handoffs' }, ctx);
    expect(hRes.isError).toBeFalsy();
    expect(hRes.text).toBe(relayGuide('handoffs', 'darwin'));
    const pRes = await runTool({ topic: 'preview' }, ctx);
    expect(pRes.isError).toBeFalsy();
    expect(pRes.text).toBe(relayGuide('preview', 'darwin'));
    const sRes = await runTool({ topic: 'schedule' }, ctx);
    expect(sRes.isError).toBeFalsy();
    expect(sRes.text).toBe(relayGuide('schedule', 'darwin'));
    const gRes = await runTool({ topic: 'generative-ui' }, ctx);
    expect(gRes.isError).toBeFalsy();
    expect(gRes.text).toBe(relayGuide('generative-ui', 'darwin'));
    const badRes = await runTool({ topic: 'unknown' }, ctx);
    expect(badRes.isError).toBe(true);
  });
});

describe('Item 3: Proactive Auth / Sign-In Expiry Detection & User Notification', () => {
  it('classifies OAuth/token/session sign-in expirations while preserving Claude --allow-account-switch fresh-session retry', () => {
    expect(classifyRunError('HTTP 401 Unauthorized')).toBe('auth');
    expect(classifyRunError('OAuth token has expired, please sign in again')).toBe('auth');
    expect(classifyRunError('invalid_grant: failed to refresh access token')).toBe('auth');
    expect(classifyRunError('Session has expired; login required')).toBe('auth');
    expect(classifyRunError('Please sign in to continue')).toBe('auth');
    // Claude --allow-account-switch explicitly passes hint='other' so freshSessionRetry() handles it
    const switchMsg =
      "Nothing was sent: this session can't continue on your current sign-in. To continue on the current sign-in, add --allow-account-switch (same session)";
    expect(claudeOtherAccountSession(switchMsg)).toBe(true);
    expect(classifyRunError(switchMsg, 'other')).toBe('other');
  });

  it('deduplicates auth expiry alerts, surfaces runtime expired state in ProviderService, sends inbox+push linking to Settings, and clears on recovery', async () => {
    let now = 1_000_000;
    const tracker = new AuthAlertTracker(AUTH_ALERT_COOLDOWN_MS, () => now);
    expect(tracker.recordFailure('claude', '', 'Token expired').action).toBe('alert');
    expect(tracker.recordFailure('claude', '', 'Token expired again').action).toBe('suppress');
    // After cooldown expires, alerts again
    now += AUTH_ALERT_COOLDOWN_MS + 1;
    expect(tracker.recordFailure('claude', '', 'Still expired').action).toBe('alert');
    // Recovery clears state so a later expiry alerts immediately
    expect(tracker.clear('claude', '', 'turn_succeeded')).toBe(true);
    expect(tracker.get('claude', '')).toBeUndefined();
    expect(tracker.recordFailure('claude', '', 'Expired later').action).toBe('alert');

    // Pure decision + state checks
    expect(authAlertDecision({ kind: 'auth', hasFallback: true, alreadyAlerted: false, withinCooldown: false })).toBe('none');
    expect(authStateAfterEvent(true, 'signed_in')).toBe(false);

    // End-to-end Orchestrator + Inbox + AlertPayload + ProviderService integration
    const conv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], { permission: 'read-only' });
    const inbox = new Inbox({
      list: () => store.list(() => false),
      get: (id) => store.get(id),
      store,
      now: () => now,
    });
    const providers = new ProviderService(settings);
    const expiredEvents: { provider: string; account: string; detail: string }[] = [];
    const recoveredEvents: { provider: string; account: string }[] = [];
    const customOrch = new Orchestrator(store, new Hub(), settings, {
      context: async () => ({ available: ['claude'], catalog: [], presets: store.listPresets() }),
      accounts: async () => [''],
    });
    customOrch.clock = () => now;
    customOrch.onAuthExpired = (ev) => {
      expiredEvents.push({ provider: ev.provider, account: ev.account, detail: ev.detail });
      providers.markAuthExpired(ev.provider, ev.account, ev.detail);
      inbox.recordAuthExpired(ev.convId, authAccountDisplay(ev.provider, ev.accountLabel), ev.detail);
    };
    customOrch.onAuthRecovered = (ev) => {
      recoveredEvents.push(ev);
      providers.clearAuthExpired(ev.provider, ev.account);
    };

    // Even with turnRetries > 0, classified auth errors do ZERO blind same-account retries!
    settings.setLimits({ turnRetries: 3, modelSwitches: 1 });
    const origRun = runners.claude.run;
    let mode: 'expire1' | 'expire2' | 'ok' | 'expire4' = 'expire1';
    let runCount = 0;
    runners.claude.run = async (opts) => {
      runCount++;
      if (mode === 'expire1' || mode === 'expire2') {
        throw new AgentRunError('OAuth token has expired, please sign in again', false, undefined, 'auth');
      }
      if (mode === 'expire4') {
        throw new AgentRunError('HTTP 401 Unauthorized', false, undefined, 'auth');
      }
      opts.onEvent({ type: 'text', text: 'Back online!' });
      return { sessionId: 's-ok' };
    };

    try {
      // Turn 1 fails with OAuth expired -> NO blind same-account retries, 1 alert emitted
      await withLang('en', () => customOrch.send(conv.id, 'run 1'));
      await customOrch.settled(5_000);
      expect(runCount).toBe(1); // zero blind same-account retries even with turnRetries=3!
      expect(expiredEvents).toHaveLength(1);
      expect(providers.runtimeExpiredInfo('claude', '')?.detail).toContain('OAuth token has expired');

      // Inbox notification recorded with kind='auth', linking to Settings -> Members
      const notifs = store.notifications().filter((n) => n.kind === 'auth');
      expect(notifs).toHaveLength(1);
      expect(inboxHref(notifs[0]!)).toBe('#/settings/members');
      expect(readPayloadFor(notifs[0]!)).toEqual({ ids: [notifs[0]!.id] });

      // Web Push payload links to /#/settings/members
      const payload = authExpiredPayload(
        { convTitle: conv.title, provider: 'claude', account: '', detail: 'OAuth token has expired' },
        { lang: 'en', prefs: { done: true, needs: true, sound: true } },
      );
      expect(payload.kind).toBe('auth');
      expect(payload.url).toBe('/#/settings/members');
      expect(payload.body).toContain('Claude Code');

      // Turn 2 fails again within cooldown -> deduplicated (no second inbox notification!)
      mode = 'expire2';
      await withLang('en', () => customOrch.send(conv.id, 'run 2'));
      await customOrch.settled(5_000);
      expect(runCount).toBe(2); // still zero blind retries!
      expect(expiredEvents).toHaveLength(1);
      expect(store.notifications().filter((n) => n.kind === 'auth')).toHaveLength(1);

      // Turn 3 succeeds -> clears auth-expired state and notifies recovery!
      mode = 'ok';
      await withLang('en', () => customOrch.send(conv.id, 'run 3'));
      await customOrch.settled(5_000);
      expect(recoveredEvents).toEqual([{ provider: 'claude', account: '' }]);
      expect(customOrch.authAlerts.get('claude', '')).toBeUndefined();
      expect(providers.runtimeExpiredInfo('claude', '')).toBeUndefined();

      // Turn 4 fails after recovery -> alerts freshly again!
      mode = 'expire4';
      await withLang('en', () => customOrch.send(conv.id, 'run 4'));
      await customOrch.settled(5_000);
      expect(expiredEvents).toHaveLength(2);
      expect(store.notifications().filter((n) => n.kind === 'auth')).toHaveLength(2);
    } finally {
      runners.claude.run = origRun;
    }
  });

  it('fails over to a second signed-in account on auth expiry without emitting a proactive alert', async () => {
    settings.setLimits({ turnRetries: 0, modelSwitches: 2 });
    const conv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }], { permission: 'read-only' });
    const expiredEvents: unknown[] = [];
    const customOrch = new Orchestrator(store, new Hub(), settings, {
      context: async () => ({ available: ['claude'], catalog: [], presets: store.listPresets() }),
      accounts: async () => ['', 'acct-2'],
    });
    customOrch.onAuthExpired = (ev) => expiredEvents.push(ev);

    const origRun = runners.claude.run;
    let attempt = 0;
    runners.claude.run = async (opts) => {
      attempt++;
      if (attempt === 1) {
        throw new AgentRunError('OAuth token has expired, please sign in again', false, undefined, 'auth');
      }
      opts.onEvent({ type: 'text', text: 'Recovered on backup account' });
      return { sessionId: 's-backup' };
    };
    try {
      await withLang('en', () => customOrch.send(conv.id, 'run failover'));
      await customOrch.settled(5_000);
    } finally {
      runners.claude.run = origRun;
    }

    expect(attempt).toBe(2);
    expect(expiredEvents).toHaveLength(0);
    expect(conv.messages.some((m) => m.author.kind === 'agent' && m.status === 'done')).toBe(true);
  });

  it('clears auth expiry on API-key update, preserves expiry on failed/cancelled login, normalizes account IDs, and drops stale held auth pushes', async () => {
    const providers = new ProviderService(settings);
    const push = new PushService(db);
    const cleared: { provider: string; account: string }[] = [];
    providers.onAuthCleared = (provider, account) => cleared.push({ provider, account });

    const app = createApp({ auth: null, store, orchestrator, providers, settings, hub: new Hub(), push });
    const req = (method: string, path: string, body?: unknown) =>
      app.request(path, {
        method,
        headers: { Host: '127.0.0.1:8789', Origin: 'http://127.0.0.1:8789', 'Content-Type': 'application/json', 'X-Relay-Lang': 'en' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });

    // 1) Provider API-key replacement clears runtime expiry overlay for default account
    providers.markAuthExpired('claude', '', 'Invalid API key');
    expect(providers.runtimeExpiredInfo('claude', '')).toBeDefined();
    const putProv = await req('PUT', '/api/settings/providers/claude', { apiKey: 'sk-ant-new-test-key' });
    expect(putProv.status).toBe(200);
    expect(providers.runtimeExpiredInfo('claude', '')).toBeUndefined();
    expect(cleared).toContainEqual({ provider: 'claude', account: '' });

    // 2) Non-default account API-key replacement clears runtime expiry overlay for that account
    const acctId = settings.addAccount('claude', 'Work');
    providers.markAuthExpired('claude', acctId, '401 Unauthorized');
    expect(providers.runtimeExpiredInfo('claude', acctId)).toBeDefined();
    const putAcct = await req('PUT', `/api/settings/providers/claude/accounts/${acctId}`, { apiKey: 'sk-ant-work-key' });
    expect(putAcct.status).toBe(200);
    expect(providers.runtimeExpiredInfo('claude', acctId)).toBeUndefined();
    expect(cleared).toContainEqual({ provider: 'claude', account: acctId });

    // 3) CliLogin passes LoginState ('failed' / 'cancelled' / 'success') to onDone so only 'success' clears expiry
    const states: string[] = [];
    const waitLogin = (args: string[], cancelImmediately = false) =>
      new Promise<string>((resolve) => {
        const login = new CliLogin(process.execPath, args, process.env, undefined, (state) => {
          states.push(state);
          resolve(state);
        });
        if (cancelImmediately) login.cancel();
      });
    expect(await waitLogin(['-e', 'process.exit(1)'])).toBe('failed');
    expect(await waitLogin(['-e', 'setTimeout(() => {}, 5000)'], true)).toBe('cancelled');
    expect(await waitLogin(['-e', 'process.exit(0)'])).toBe('success');
    expect(states).toEqual(['failed', 'cancelled', 'success']);

    // Verify ProviderService.startLogin preserves expiry on failed/cancelled login and clears on success
    settings.update('claude', { bin: process.execPath });
    providers.markAuthExpired('claude', '', 'Token expired');
    // Cancel an in-flight login -> expiry MUST remain
    const cancelledSession = providers.startLogin('claude', undefined, '');
    expect(cancelledSession.state).toBe('running');
    providers.cancelLogin('claude', '');
    expect(providers.runtimeExpiredInfo('claude', '')).toBeDefined();

    // 4) Account ID normalization in Orchestrator.reportAuthExpired / clearAuthExpired ('default' <-> '')
    const normOrch = new Orchestrator(store, new Hub(), settings);
    const normConv = makeConv([{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }]);
    (
      normOrch as unknown as {
        reportAuthExpired: (c: Conversation, p: 'claude', a: string, d: string) => void;
      }
    ).reportAuthExpired(normConv, 'claude', 'default', 'Token expired');
    expect(normOrch.authAlerts.get('claude', '')).toBeDefined();
    normOrch.clearAuthExpired('claude', '', 'signed_in');
    expect(normOrch.authAlerts.get('claude', '')).toBeUndefined();

    // 5) AlertWatcher.flush() drops stale held auth-expiry push if account recovered before background flush
    let now = 10_000;
    const sentPushes: { tag: string; kind: string }[] = [];
    const fakePush = {
      hasSubscriptions: () => true,
      subscriptions: () => [
        {
          id: 'sub-1',
          sessionId: 'sess-1',
          endpoint: 'https://fcm.googleapis.com/test',
          keys: { p256dh: 'k', auth: 'a' },
          prefs: { done: true, needs: true, sound: true },
          lang: 'en' as const,
          createdAt: now,
        },
      ],
      push: async (_sub: unknown, payload: { tag: string; kind: string }) => {
        sentPushes.push({ tag: payload.tag, kind: payload.kind });
      },
    } as unknown as PushService;
    let expiredClaude = true;
    let expiredCodex = true;
    const watcher = new AlertWatcher({
      list: () => [],
      get: () => undefined,
      push: fakePush,
      now: () => now,
      isAuthExpired: (p) => (p === 'claude' ? expiredClaude : expiredCodex),
    });
    watcher.seen('sess-1', 'tab-1', true);
    await watcher.announceAuthExpired({ convId: 'c1', convTitle: 'Chat 1', provider: 'claude', account: '', detail: '401' });
    await watcher.announceAuthExpired({ convId: 'c2', convTitle: 'Chat 2', provider: 'codex', account: '', detail: '401' });
    expect(sentPushes).toHaveLength(0); // held while tab-1 is in front
    // Claude recovers before browser goes to background; Codex stays expired
    expiredClaude = false;
    watcher.seen('sess-1', 'tab-1', false);
    await (watcher as unknown as { flush: () => Promise<void> }).flush();
    expect(sentPushes).toHaveLength(1);
    expect(sentPushes[0]!.tag).toContain('codex');
  });

  it('inherits per-account defaultLimits from Settings -> Members, validates API updates, and returns budgetStatuses on POST /api/conversations', async () => {
    const providers = new ProviderService(settings);
    const push = new PushService(db);
    const app = createApp({ auth: null, store, orchestrator, providers, settings, hub: new Hub(), push });
    const req = (method: string, path: string, body?: unknown) =>
      app.request(path, {
        method,
        headers: { Host: '127.0.0.1:8789', Origin: 'http://127.0.0.1:8789', 'Content-Type': 'application/json', 'X-Relay-Lang': 'en' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });

    const seenLimits: Array<Record<string, number> | undefined> = [];
    const origRun = runners.claude.run;
    runners.claude.run = async (opts) => {
      seenLimits.push(opts.limits ? { ...opts.limits } : undefined);
      opts.onEvent({ type: 'text', text: 'done' });
      return { sessionId: 's-default-limit', costUsd: 0.25, inputTokens: 100, outputTokens: 50 };
    };
    try {
      // 1) Provider-level route rejects defaultLimits; account-level route validates & saves it
      const badProviderPut = await req('PUT', '/api/settings/providers/claude', { defaultLimits: { usd: 3 } });
      expect(badProviderPut.status).toBe(400);

      const badRange = await req('PUT', '/api/settings/providers/claude/accounts/default', { defaultLimits: { usd: 0 } });
      expect(badRange.status).toBe(400);

      const okPut = await req('PUT', '/api/settings/providers/claude/accounts/default', { defaultLimits: { usd: 3.5 } });
      expect(okPut.status).toBe(200);
      expect(settings.defaultLimits('claude', '')).toEqual({ usd: 3.5 });

      // 2) POST /api/conversations with budget persists it and returns budgetStatuses immediately
      const createdRes = await req('POST', '/api/conversations', {
        agents: [{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: project },
        budget: { maxCostUsd: 10 },
      });
      expect(createdRes.status).toBe(200);
      const created = (await createdRes.json()) as Conversation;
      expect(created.budget).toEqual({ maxCostUsd: 10 });
      expect(created.budgetStatuses).toHaveLength(1);
      expect(created.budgetStatuses![0]!.scope).toBe('conversation');

      // 3) Agent with no per-member limits inherits Settings -> Members default ($3.50, tighter than $10 conv cap)
      await withLang('en', () => orchestrator.send(created.id, 'First task'));
      await orchestrator.settled(5_000);
      expect(seenLimits[0]).toEqual({ usd: 3.5 });

      // 4) Explicit per-member override ($1.25) takes precedence over account default ($3.50)
      const c = store.get(created.id)!;
      c.agents[0]!.limits = { usd: 1.25 };
      store.saveMeta(c);
      await withLang('en', () => orchestrator.send(created.id, 'Second task'));
      await orchestrator.settled(5_000);
      expect(seenLimits[1]).toEqual({ usd: 1.25 });

      // 4b) Retry tightening also enforces account defaultLimits when per-member limits are unset
      settings.setLimits({ turnRetries: 1 });
      c.agents[0]!.limits = undefined;
      store.saveMeta(c);
      let attemptCount = 0;
      runners.claude.run = async (opts) => {
        attemptCount++;
        seenLimits.push(opts.limits ? { ...opts.limits } : undefined);
        if (attemptCount === 1) {
          throw new AgentRunError('ECONNRESET', false, { costUsd: 2.0, inputTokens: 100, outputTokens: 50 }, 'connection');
        }
        opts.onEvent({ type: 'text', text: 'recovered' });
        return { sessionId: 's-retry-default', costUsd: 0.5, inputTokens: 80, outputTokens: 40 };
      };
      await withLang('en', () => orchestrator.send(created.id, 'Third task'));
      await orchestrator.settled(5_000);
      expect(attemptCount).toBe(2);
      expect(seenLimits[2]).toEqual({ usd: 3.5 });
      expect(seenLimits[3]!.usd).toBeCloseTo(1.5, 5);

      // 4c) Planner prompt inherits catalog defaultLimits when agent.limits is unset, and prefers explicit override
      const { buildPlannerPrompt } = await import('../src/server/planner.ts');
      const convSettings = { mode: 'roundtable' as const, rounds: 1, maxHops: 4, permission: 'read-only' as const, cwd: project };
      const baseCtx = {
        available: ['claude' as const],
        catalog: [
          {
            provider: 'claude' as const,
            models: [],
            efforts: [],
            source: 'builtin' as const,
            defaultLimits: { usd: 3.5 },
            accounts: [{ id: '', defaultLimits: { usd: 3.5 } }],
          },
        ],
        presets: [],
      };
      const inheritedPrompt = buildPlannerPrompt('Plan work', convSettings, baseCtx, {
        current: {
          agents: [{ id: 'a1', name: 'Builder', provider: 'claude', role: '' }],
          settings: convSettings,
        },
      });
      expect(inheritedPrompt).toContain('@Builder (claude): $3.50/turn');
      const overriddenPrompt = buildPlannerPrompt('Plan work', convSettings, baseCtx, {
        current: {
          agents: [{ id: 'a1', name: 'Builder', provider: 'claude', role: '', limits: { usd: 1.25 } }],
          settings: convSettings,
        },
      });
      expect(overriddenPrompt).toContain('@Builder (claude): $1.25/turn');
      expect(overriddenPrompt).not.toContain('$3.50/turn');

      // 4d) POST /api/schedules returns budgetStatuses immediately on creation
      const schedRes = await req('POST', '/api/schedules', {
        schedule: {
          text: 'Daily check',
          repeat: { kind: 'daily', time: '09:00' },
          timeZone: 'UTC',
          enabled: true,
          onMissed: 'skip',
          approval: 'deny',
          budget: { maxCostUsd: 8 },
        },
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: project },
      });
      expect(schedRes.status).toBe(200);
      const schedConv = (await schedRes.json()) as Conversation;
      expect(schedConv.schedule?.budget).toEqual({ maxCostUsd: 8 });
      expect(schedConv.budgetStatuses?.some((b) => b.scope === 'schedule' && b.limit.maxCostUsd === 8)).toBe(true);

      // 5) Clearing account default with null removes fallback
      const clearRes = await req('PUT', '/api/settings/providers/claude/accounts/default', { defaultLimits: null });
      expect(clearRes.status).toBe(200);
      expect(settings.defaultLimits('claude', '')).toBeUndefined();
    } finally {
      runners.claude.run = origRun;
    }
  });
});
