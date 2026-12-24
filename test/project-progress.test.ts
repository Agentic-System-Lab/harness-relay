/*
 * Hierarchical project progress (src/shared/projectProgress.ts, src/web/taskGroups.ts):
 * execution tasks as the primary denominator, bounded card sub-progress for unfinished tasks,
 * strict no-false-100% invariants, pre-execution phases, and live board+sidebar fusion.
 */
import { describe, expect, it } from 'vitest';
import {
  classifyTaskProgress,
  computeProjectProgress,
  projectAllowsComplete,
  projectProgressPhase,
  taskCompletedCredit,
  taskProgressDone,
} from '../src/shared/projectProgress';
import type { ConversationSummary, ProjectProgressThreadInput, TaskBoard, TaskCard } from '../src/shared/types';
import { projectProgress } from '../src/web/taskGroups';

const thread = (id: string, over: Partial<ProjectProgressThreadInput> = {}): ProjectProgressThreadInput => ({
  id,
  isDiscovery: false,
  held: false,
  openingError: false,
  stalled: false,
  running: false,
  hasQueuedMessages: false,
  hasDecision: false,
  ...over,
});

const card = (id: string, status: TaskCard['status'], threadId?: string): Pick<TaskCard, 'status' | 'threadId'> => ({
  status,
  ...(threadId ? { threadId } : {}),
});

describe('hierarchical project progress primitives', () => {
  it('counts a task as done only when it is a clean, settled, non-held, non-stalled execution task with all cards done', () => {
    expect(taskProgressDone({ isDiscovery: false, held: false, stalled: false, finished: true, hasUnfinishedCards: false })).toBe(true);
    expect(taskProgressDone({ isDiscovery: true, held: false, stalled: false, finished: true, hasUnfinishedCards: false })).toBe(false);
    expect(taskProgressDone({ isDiscovery: false, held: true, stalled: false, finished: true, hasUnfinishedCards: false })).toBe(false);
    expect(taskProgressDone({ isDiscovery: false, held: false, stalled: true, finished: true, hasUnfinishedCards: false })).toBe(false);
    expect(taskProgressDone({ isDiscovery: false, held: false, stalled: false, finished: false, hasUnfinishedCards: false })).toBe(false);
    expect(taskProgressDone({ isDiscovery: false, held: false, stalled: false, finished: true, hasUnfinishedCards: true })).toBe(false);
  });

  it('classifies execution tasks in strict priority order: done > attention > active > pending', () => {
    expect(classifyTaskProgress(true, true, true)).toBe('done');
    expect(classifyTaskProgress(false, true, true)).toBe('attention');
    expect(classifyTaskProgress(false, true, false)).toBe('attention');
    expect(classifyTaskProgress(false, false, true)).toBe('active');
    expect(classifyTaskProgress(false, false, false)).toBe('pending');
  });

  it('bounds unfinished task card credit strictly below 1', () => {
    expect(taskCompletedCredit('done', 0, 0)).toBe(1);
    expect(taskCompletedCredit('pending', 3, 3)).toBe(0);
    expect(taskCompletedCredit('active', 0, 0)).toBe(0);
    expect(taskCompletedCredit('active', 1, 1)).toBe(0.5);
    expect(taskCompletedCredit('attention', 2, 2)).toBeCloseTo(2 / 3, 6);
    expect(taskCompletedCredit('active', 9, 9)).toBeCloseTo(0.9, 6);
    expect(taskCompletedCredit('active', 3, 4)).toBeCloseTo(0.6, 6);
    // Out-of-range inputs are clamped cleanly.
    expect(taskCompletedCredit('active', 5, 2)).toBeCloseTo(2 / 3, 6);
    expect(taskCompletedCredit('active', -1, 2)).toBe(0);
  });

  it('determines pre-execution phases without showing active execution progress', () => {
    expect(projectProgressPhase({ hasExecTasks: true, planWorking: true, planProposed: true, hasDiscovery: true })).toBe('active');
    expect(projectProgressPhase({ hasExecTasks: false, planWorking: true, planProposed: false, hasDiscovery: true })).toBe('planning');
    expect(projectProgressPhase({ hasExecTasks: false, planWorking: false, planProposed: true, hasDiscovery: true })).toBe('plan-review');
    expect(projectProgressPhase({ hasExecTasks: false, planWorking: false, planProposed: false, hasDiscovery: true })).toBe('clarifying');
    expect(projectProgressPhase({ hasExecTasks: false, planWorking: false, planProposed: false, hasDiscovery: false })).toBe('no-tasks');
  });
});

describe('computeProjectProgress', () => {
  it('never reports 100% when one card is done but other tasks have not generated cards yet', () => {
    const res = computeProjectProgress({
      threads: [
        thread('t1', { finished: true, lastStatus: 'done' }),
        thread('t2', { running: true }),
        thread('t3', { held: true }),
        thread('t4', { held: true }),
      ],
      cards: [card('c1', 'done', 't1')],
    });
    expect(res.phase).toBe('active');
    expect(res.percent).toBe(25);
    expect(res.tasks).toEqual({ done: 1, active: 1, attention: 0, pending: 2, total: 4 });
    expect(res.cards.counts).toEqual({ todo: 0, doing: 0, blocked: 0, done: 1 });
    expect(res.tasksWithoutCards).toBe(3);
    expect(res.segments).toEqual({ done: 25, active: 25, attention: 0, pending: 50 });
  });

  it('never reports 100% when a single task marked its card done but is still running or awaiting review', () => {
    const running = computeProjectProgress({
      threads: [thread('t1', { running: true, finished: false })],
      cards: [card('c1', 'done', 't1')],
    });
    expect(running.percent).toBe(50);
    expect(running.tasks).toEqual({ done: 0, active: 1, attention: 0, pending: 0, total: 1 });
    expect(running.segments.done).toBeCloseTo(50, 6);
    expect(running.segments.active).toBeCloseTo(50, 6);

    const awaitingReview = computeProjectProgress({
      threads: [thread('t1', { hasDecision: true, finished: false, lastStatus: 'done' })],
      cards: [card('c1', 'done', 't1')],
    });
    expect(awaitingReview.percent).toBe(50);
    expect(awaitingReview.tasks).toEqual({ done: 0, active: 0, attention: 1, pending: 0, total: 1 });
    expect(awaitingReview.segments.done).toBeCloseTo(50, 6);
    expect(awaitingReview.segments.attention).toBeCloseTo(50, 6);

    const approved = computeProjectProgress({
      threads: [thread('t1', { finished: true, lastStatus: 'done' })],
      cards: [card('c1', 'done', 't1')],
    });
    expect(approved.percent).toBe(100);
    expect(approved.tasks).toEqual({ done: 1, active: 0, attention: 0, pending: 0, total: 1 });
    expect(approved.segments).toEqual({ done: 100, active: 0, attention: 0, pending: 0 });
  });

  it('gives smooth bounded sub-progress for large tasks with multiple cards and reaches 100% only when finished', () => {
    const cards = [card('c1', 'done', 't1'), card('c2', 'done', 't1'), card('c3', 'done', 't1'), card('c4', 'doing', 't1')];
    const inProgress = computeProjectProgress({
      threads: [thread('t1', { running: true, finished: false })],
      cards,
    });
    expect(inProgress.percent).toBe(60); // 3 / (4 + 1)
    expect(inProgress.tasksWithoutCards).toBe(0);

    // Even if server finished the turn, an unfinished assigned card prevents task completion.
    const unfinishedCard = computeProjectProgress({
      threads: [thread('t1', { finished: true, lastStatus: 'done' })],
      cards,
    });
    expect(unfinishedCard.percent).toBe(60);
    expect(unfinishedCard.tasks.done).toBe(0);
    expect(unfinishedCard.tasks.active).toBe(1);
  });

  it('reaches 100% cleanly for finished tasks that never created cards', () => {
    const half = computeProjectProgress({
      threads: [thread('t1', { finished: true, lastStatus: 'done' }), thread('t2', { running: true, finished: false })],
      cards: [],
    });
    expect(half.percent).toBe(50);
    expect(half.tasks).toEqual({ done: 1, active: 1, attention: 0, pending: 0, total: 2 });
    expect(half.tasksWithoutCards).toBe(1);

    const allDone = computeProjectProgress({
      threads: [thread('t1', { finished: true, lastStatus: 'done' }), thread('t2', { finished: true, lastStatus: 'done' })],
      cards: [],
    });
    expect(allDone.percent).toBe(100);
    expect(allDone.tasks).toEqual({ done: 2, active: 0, attention: 0, pending: 0, total: 2 });
    expect(allDone.tasksWithoutCards).toBe(0);
  });

  it('excludes discovery chats and shows pre-execution phases without a percentage even when cards exist', () => {
    const clarifying = computeProjectProgress({
      threads: [thread('d1', { isDiscovery: true, finished: true, lastStatus: 'done' })],
      cards: [card('c1', 'done')],
    });
    expect(clarifying.phase).toBe('clarifying');
    expect(clarifying.percent).toBeUndefined();
    expect(clarifying.tasks.total).toBe(0);
    expect(clarifying.cards.total).toBe(1);

    const planReview = computeProjectProgress({
      threads: [thread('d1', { isDiscovery: true })],
      cards: [card('c1', 'done')],
      planState: 'proposed',
    });
    expect(planReview.phase).toBe('plan-review');
    expect(planReview.percent).toBeUndefined();

    const planning = computeProjectProgress({
      threads: [],
      cards: [],
      planState: 'planning',
    });
    expect(planning.phase).toBe('planning');
    expect(planning.percent).toBeUndefined();

    const empty = computeProjectProgress({ threads: [], cards: [] });
    expect(empty.phase).toBe('no-tasks');
    expect(empty.percent).toBeUndefined();
  });

  it('prevents 100% when unassigned cards (or cards on discovery/removed threads) remain unfinished', () => {
    const withUnassignedTodo = computeProjectProgress({
      threads: [thread('t1', { finished: true, lastStatus: 'done' }), thread('d1', { isDiscovery: true })],
      cards: [card('c1', 'done', 't1'), card('c2', 'todo'), card('c3', 'blocked', 'd1')],
    });
    expect(withUnassignedTodo.percent).toBe(50);
    expect(withUnassignedTodo.cards.unassigned).toBe(2);
    expect(withUnassignedTodo.cards.unassignedIncomplete).toBe(2);

    const withUnassignedDone = computeProjectProgress({
      threads: [thread('t1', { finished: true, lastStatus: 'done' })],
      cards: [card('c1', 'done', 't1'), card('c2', 'done')],
    });
    expect(withUnassignedDone.percent).toBe(100);
    expect(withUnassignedDone.cards.unassignedIncomplete).toBe(0);
  });

  it('caps progress below 100% while a plan is planning/proposed/starting or an adjustment is applying', () => {
    for (const planState of ['planning', 'proposed', 'starting'] as const) {
      const res = computeProjectProgress({
        threads: [thread('t1', { finished: true, lastStatus: 'done' })],
        cards: [card('c1', 'done', 't1')],
        planState,
      });
      expect(res.planPending).toBe(true);
      expect(res.percent).toBe(99);
      expect(res.segments.done).toBe(99);
      expect(res.segments.pending).toBe(1);
    }

    const applyingAdj = computeProjectProgress({
      threads: [thread('t1', { finished: true, lastStatus: 'done' })],
      cards: [],
      adjustmentState: 'applying',
    });
    expect(applyingAdj.planPending).toBe(true);
    expect(applyingAdj.percent).toBe(99);

    // Optional proposed adjustments do not block completion when all tasks are done.
    const proposedAdj = computeProjectProgress({
      threads: [thread('t1', { finished: true, lastStatus: 'done' })],
      cards: [],
      adjustmentState: 'proposed',
    });
    expect(proposedAdj.planPending).toBe(false);
    expect(proposedAdj.percent).toBe(100);
  });

  it('marks held opening failures, stalled tasks, errored turns, and tasks with blocked cards as attention', () => {
    const res = computeProjectProgress({
      threads: [
        thread('t-failed-open', { held: true, openingError: true }),
        thread('t-stalled', { stalled: true, finished: false }),
        thread('t-error', { lastStatus: 'error', finished: false }),
        thread('t-blocked-card', { finished: true, lastStatus: 'done' }),
      ],
      cards: [card('c1', 'blocked', 't-blocked-card')],
    });
    expect(res.tasks).toEqual({ done: 0, active: 0, attention: 4, pending: 0, total: 4 });
    expect(res.percent).toBe(0);
    expect(res.segments.attention).toBeCloseTo(100, 6);
  });

  it('satisfies strict 100% iff projectAllowsComplete and segment-sum = 100 invariants across combinations', () => {
    for (const hasExec of [false, true]) {
      for (const allDone of [false, true]) {
        for (const hasUnassigned of [false, true]) {
          for (const planPending of [false, true]) {
            const threads = hasExec
              ? [thread('t1', { finished: allDone, lastStatus: allDone ? 'done' : undefined, running: !allDone })]
              : [];
            const cards = hasUnassigned ? [card('u1', 'todo')] : [];
            const res = computeProjectProgress({
              threads,
              cards,
              ...(planPending ? { planState: 'proposed' as const } : {}),
            });
            const allowed = projectAllowsComplete({
              hasExecTasks: hasExec,
              allExecDone: allDone,
              hasIncompleteUnassigned: hasUnassigned,
              planPending,
            });
            expect(res.percent === 100).toBe(allowed);
            if (res.phase === 'active') {
              expect(res.percent).toBeGreaterThanOrEqual(0);
              expect(res.percent).toBeLessThanOrEqual(100);
              const segSum = res.segments.done + res.segments.active + res.segments.attention + res.segments.pending;
              expect(segSum).toBeCloseTo(100, 6);
            } else {
              expect(res.percent).toBeUndefined();
            }
          }
        }
      }
    }
  });
});

describe('projectProgress board + live sidebar fusion (src/web/taskGroups.ts)', () => {
  const conv = (id: string, over: Partial<ConversationSummary> = {}): ConversationSummary => ({
    id,
    title: id,
    createdAt: 1,
    updatedAt: 1,
    agents: [],
    running: false,
    ...over,
  });

  it('merges live sidebar state with server board threads so running/newly-added tasks never flash 100%', () => {
    const board: Pick<TaskBoard, 'threads' | 'cards' | 'plan' | 'adjustmentPlan'> = {
      threads: [
        { id: 'd1', title: 'Discovery', role: 'discovery' },
        { id: 't1', title: 'API', finished: true },
        { id: 't2', title: 'UI', held: true, finished: false },
      ],
      cards: [{ id: 'c1', title: 'Done card', status: 'done', threadId: 't1', author: { kind: 'user' }, createdAt: 1, updatedAt: 1 }],
    };
    const threads: ConversationSummary[] = [
      conv('d1', { taskRole: 'discovery', lastStatus: 'done' }),
      // Live SSE says t1 started running again before the board's next 4s poll:
      conv('t1', { running: true, lastStatus: 'done' }),
      conv('t2'),
      // Brand-new thread added in sidebar not yet present in board.threads:
      conv('t3'),
    ];
    const res = projectProgress(board, threads);
    expect(res.phase).toBe('active');
    expect(res.tasks).toEqual({ done: 0, active: 1, attention: 0, pending: 2, total: 3 });
    // t1 has 1/1 done card while running -> 0.5 / 3 = 16%
    expect(res.percent).toBe(16);
    expect(res.tasksWithoutCards).toBe(2);
  });

  it('never flashes 100% when live SSE reports aborted or streaming before the next board poll clears finished', () => {
    const staleBoard: Pick<TaskBoard, 'threads' | 'cards' | 'plan' | 'adjustmentPlan'> = {
      threads: [{ id: 't1', title: 'API', finished: true }],
      cards: [{ id: 'c1', title: 'Done card', status: 'done', threadId: 't1', author: { kind: 'user' }, createdAt: 1, updatedAt: 1 }],
    };

    const aborted = projectProgress(staleBoard, [conv('t1', { running: false, lastStatus: 'aborted' })]);
    expect(aborted.tasks).toEqual({ done: 0, active: 1, attention: 0, pending: 0, total: 1 });
    expect(aborted.percent).toBe(50);

    const streaming = projectProgress(staleBoard, [conv('t1', { running: false, lastStatus: 'streaming' })]);
    expect(streaming.tasks).toEqual({ done: 0, active: 1, attention: 0, pending: 0, total: 1 });
    expect(streaming.percent).toBe(50);
  });
});
