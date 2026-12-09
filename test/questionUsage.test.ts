import { describe, expect, it } from 'vitest';
import type { ChatMessage, DecisionUsage } from '../src/shared/types';
import { formatDecisionPercent, questionUsage, reportedSubtotal, usageRows } from '../src/web/questionUsage';

const user = (id: string): ChatMessage => ({ id, author: { kind: 'user' }, status: 'done', parts: [], createdAt: 0 });
const reply = (id: string, question?: string): ChatMessage => ({
  ...user(id),
  author: { kind: 'agent', agentId: 'a' },
  usageQuestionId: question,
  agentName: 'Sam',
  meta: { round: 2, inputTokens: 0 },
});
const plan: ChatMessage = {
  ...user('plan'),
  author: { kind: 'system' },
  plan: { status: 'ready', lead: { provider: 'claude' } },
  meta: { costUsd: 0.125 },
};

describe('question usage', () => {
  it('keeps a clarification with its original question and a queued follow-up run with its own', () => {
    const a = reply('a', 'q'),
      b = reply('b', 'q'),
      c = reply('c', 'queued');
    const groups = questionUsage([
      user('q'),
      a,
      user('clarify'),
      b,
      { ...user('queued'), queued: true },
      c,
      { ...c, id: 'still-running', status: 'streaming' },
    ]);
    expect([...groups]).toEqual([
      ['q', [a, b]],
      ['queued', [c]],
    ]);
  });

  it('retains the combined figures of older plans and isolates schedule setup', () => {
    const setup = { ...plan, id: 'setup', plan: { ...plan.plan!, forSchedule: true } };
    const groups = questionUsage([user('q'), plan, reply('a'), setup]);
    const rows = usageRows(groups.get('q')!);
    expect(rows).toEqual([
      { kind: 'combined', costUsd: 0.125 },
      { kind: 'member', name: 'Sam', round: 2, inputTokens: 0 },
    ]);
    expect(reportedSubtotal(rows, 'costUsd')).toBe(0.125);
    expect(reportedSubtotal(rows, 'inputTokens')).toBe(0);
    expect(reportedSubtotal(rows, 'outputTokens')).toBeUndefined();
    expect(groups.get('setup')).toEqual([setup]);
  });

  it('gives a skipped review no row of its own, as it ran nothing, but for what a stopped Review anyway spent', () => {
    const skip: DecisionUsage = { kind: 'decision', gate: 'leadReview', probability: 0.96, threshold: 0.85, passed: true, outcome: 'skip' };
    const review = (status: 'skipped' | 'ready', meta?: ChatMessage['meta']): ChatMessage => ({
      ...user(`review-${status}`),
      author: { kind: 'system' },
      usageQuestionId: 'q',
      review: { status, lead: { provider: 'claude' } },
      ...(meta ? { meta } : {}),
    });
    expect(usageRows([{ ...reply('a', 'q'), decisions: [skip] }, review('skipped')])).toEqual([
      { kind: 'member', name: 'Sam', round: 2, inputTokens: 0 },
      skip,
    ]);
    expect(usageRows([review('ready', { costUsd: 0.01 })])).toEqual([{ kind: 'review', costUsd: 0.01 }]);
    // Nothing the card would show: still no row.
    expect(usageRows([review('skipped', { durationMs: 0, inputTokens: 0 })])).toEqual([]);
    // Review anyway ran on it and was stopped: what it spent is the card's row.
    expect(usageRows([review('skipped', { durationMs: 900, costUsd: 0.02 })])).toEqual([
      { kind: 'review', durationMs: 900, costUsd: 0.02 },
    ]);
  });

  it('uses only the split planning stages for a new plan and retains unreported checks', () => {
    const stages = [
      { kind: 'planning', inputTokens: 12 },
      { kind: 'modelCheck', provider: 'claude' },
    ] as const;
    const rows = usageRows([{ ...plan, meta: { inputTokens: 12 }, plan: { ...plan.plan!, usage: [...stages] } }]);
    expect(rows).toEqual(stages);
    expect(reportedSubtotal(rows, 'inputTokens')).toBe(12);
  });

  it('includes decision model stages in chronological order without altering token or cost subtotals', () => {
    const firstDec: DecisionUsage = { kind: 'decision', gate: 'firstQuestion', probability: 0.72, threshold: 0.85, passed: false };
    const reviewDec: DecisionUsage = {
      kind: 'decision',
      gate: 'leadReview',
      probability: 0.96,
      threshold: 0.85,
      passed: true,
      outcome: 'skip',
    };
    const q: ChatMessage = { ...user('q'), decisions: [firstDec] };
    const p: ChatMessage = { ...plan, usageQuestionId: 'q', plan: { ...plan.plan!, usage: [{ kind: 'planning', inputTokens: 100 }] } };
    const r: ChatMessage = {
      ...reply('r', 'q'),
      meta: { round: 1, inputTokens: 200, outputTokens: 50, costUsd: 0.01 },
      decisions: [reviewDec],
    };
    const groups = questionUsage([q, p, r]);
    expect(groups.get('q')).toEqual([q, p, r]);
    const rows = usageRows(groups.get('q')!);
    expect(rows).toEqual([
      firstDec,
      { kind: 'planning', inputTokens: 100 },
      { kind: 'member', name: 'Sam', round: 1, inputTokens: 200, outputTokens: 50, costUsd: 0.01 },
      reviewDec,
    ]);
    expect(reportedSubtotal(rows, 'inputTokens')).toBe(300);
    expect(reportedSubtotal(rows, 'outputTokens')).toBe(50);
    expect(reportedSubtotal(rows, 'costUsd')).toBe(0.01);
  });

  it('formats decision percentages cleanly and never rounds a missed probability up to the threshold', () => {
    expect(formatDecisionPercent(0.85)).toBe('85%');
    expect(formatDecisionPercent(0.72, 0.85)).toBe('72%');
    expect(formatDecisionPercent(0.846, 0.85)).toBe('84.6%');
    expect(formatDecisionPercent(0.8499, 0.85)).toBe('84.9%');
    expect(formatDecisionPercent(0.9234)).toBe('92.3%');
    expect(formatDecisionPercent(0)).toBe('0%');
    expect(formatDecisionPercent(1)).toBe('100%');
    expect(formatDecisionPercent(-0.2)).toBe('0%');
    expect(formatDecisionPercent(1.5)).toBe('100%');
    expect(formatDecisionPercent(Number.NaN)).toBe('0%');
    // Abstained answer with probability >= threshold stays uncapped (never coerced down to 84.9%).
    expect(formatDecisionPercent(0.9, 0.85)).toBe('90%');
  });

  it('handles empty plan usage, queued user decisions, and streaming agent decisions accurately', () => {
    const dec: DecisionUsage = { kind: 'decision', gate: 'keepTeam', probability: 0.93, threshold: 0.85, passed: true, outcome: 'keep' };
    const emptyPlan: ChatMessage = { ...plan, id: 'p-empty', usageQuestionId: 'q1', plan: { ...plan.plan!, usage: [] } };
    const emptyPlanWithDec: ChatMessage = {
      ...plan,
      id: 'p-dec',
      usageQuestionId: 'q2',
      plan: { ...plan.plan!, usage: [] },
      decisions: [dec],
    };
    const queuedUserWithDec: ChatMessage = { ...user('q-queued'), queued: true, decisions: [dec] };
    const streamingAgentWithDec: ChatMessage = { ...reply('a-stream', 'q1'), status: 'streaming', decisions: [dec] };

    const groups = questionUsage([user('q1'), emptyPlan, streamingAgentWithDec, user('q2'), emptyPlanWithDec, queuedUserWithDec]);
    expect(groups.has('q1')).toBe(false);
    expect(groups.get('q2')).toEqual([emptyPlanWithDec]);
    expect(usageRows(groups.get('q2')!)).toEqual([dec]);
    expect(groups.get('q-queued')).toEqual([queuedUserWithDec]);
    expect(usageRows(groups.get('q-queued')!)).toEqual([dec]);
  });
});
