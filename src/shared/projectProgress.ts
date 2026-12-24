import type {
  ProjectAdjustmentPlan,
  ProjectPlan,
  ProjectProgressPhase,
  ProjectProgressSummary,
  ProjectProgressThreadInput,
  TaskCard,
  TaskCardStatus,
  TaskProgressBucket,
} from './types';

/*
 * Hierarchical project progress model (mirrors `bend/projects.bend`).
 *
 * Execution tasks (excluding requirements-clarification `discovery` chats) are the primary unit of project
 * progress because they represent the planned scope up front, whereas board cards are created dynamically
 * while tasks run. Cards assigned to an unfinished task contribute bounded sub-progress (`done / (total + 1)`),
 * and 100% completion is permitted ONLY when at least one execution task exists, every execution task is
 * complete, no unassigned card remains unfinished, and no project plan or adjustment apply is pending.
 */

/**
 * Whether a single project thread counts as complete for project progress (`task_progress_done` in
 * `bend/projects.bend`): must be a non-discovery execution task that is neither held nor stalled, is
 * finished (`Orchestrator.taskFinished`), and has no unfinished assigned cards (`todo` / `doing` / `blocked`).
 */
export function taskProgressDone(o: {
  isDiscovery: boolean;
  held: boolean;
  stalled: boolean;
  finished: boolean;
  hasUnfinishedCards: boolean;
}): boolean {
  return !o.isDiscovery && !o.held && !o.stalled && o.finished && !o.hasUnfinishedCards;
}

/**
 * Partitions an execution task into one of four mutually-exclusive progress buckets
 * (`classify_task_progress` in `bend/projects.bend`):
 * `done` > `attention` (user decision / review / stalled / error / blocked card) > `active` > `pending`.
 */
export function classifyTaskProgress(isDone: boolean, needsAttention: boolean, isActive: boolean): TaskProgressBucket {
  if (isDone) return 'done';
  if (needsAttention) return 'attention';
  if (isActive) return 'active';
  return 'pending';
}

/**
 * Whether a project is permitted to report 100% completion (`project_progress_allows_complete` in
 * `bend/projects.bend`): requires at least one execution task, every execution task done, zero incomplete
 * unassigned cards, and no pending project plan (`planning` / `proposed` / `starting`) or applying adjustment.
 */
export function projectAllowsComplete(o: {
  hasExecTasks: boolean;
  allExecDone: boolean;
  hasIncompleteUnassigned: boolean;
  planPending: boolean;
}): boolean {
  return o.hasExecTasks && o.allExecDone && !o.hasIncompleteUnassigned && !o.planPending;
}

/**
 * High-level project progress phase (`project_progress_phase` in `bend/projects.bend`):
 * only `'active'` displays a percentage and segmented bar; pre-execution phases never show a percentage.
 */
export function projectProgressPhase(o: {
  hasExecTasks: boolean;
  planWorking: boolean;
  planProposed: boolean;
  hasDiscovery: boolean;
}): ProjectProgressPhase {
  if (o.hasExecTasks) return 'active';
  if (o.planWorking) return 'planning';
  if (o.planProposed) return 'plan-review';
  if (o.hasDiscovery) return 'clarifying';
  return 'no-tasks';
}

/**
 * Fractional completion credit in `[0, 1]` contributed by one execution task:
 * - `'done'`: `1`
 * - `'pending'`: `0`
 * - `'active'` or `'attention'`: bounded by `assignedDone / (assignedTotal + 1)` when cards exist (strictly `< 1`,
 *   reserving the final step for task completion/review), or `0` when no cards exist yet.
 */
export function taskCompletedCredit(bucket: TaskProgressBucket, assignedDone: number, assignedTotal: number): number {
  if (bucket === 'done') return 1;
  if (bucket === 'pending' || assignedTotal <= 0) return 0;
  const clampedDone = Math.max(0, Math.min(assignedDone, assignedTotal));
  return clampedDone / (assignedTotal + 1);
}

/**
 * Computes hierarchical project progress from execution tasks, board cards, and active plan/adjustment states.
 */
export function computeProjectProgress(input: {
  threads: readonly ProjectProgressThreadInput[];
  cards: readonly Pick<TaskCard, 'status' | 'threadId'>[];
  planState?: ProjectPlan['state'];
  adjustmentState?: ProjectAdjustmentPlan['state'];
}): ProjectProgressSummary {
  const execThreads: ProjectProgressThreadInput[] = [];
  let hasDiscovery = false;
  for (const th of input.threads) {
    if (th.isDiscovery) hasDiscovery = true;
    else execThreads.push(th);
  }

  const cardCounts: Record<TaskCardStatus, number> = { todo: 0, doing: 0, blocked: 0, done: 0 };
  const execIds = new Set(execThreads.map((th) => th.id));
  const cardsByExec = new Map<string, Pick<TaskCard, 'status' | 'threadId'>[]>();
  const unassignedCards: Pick<TaskCard, 'status' | 'threadId'>[] = [];
  for (const card of input.cards) {
    cardCounts[card.status]++;
    if (card.threadId && execIds.has(card.threadId)) {
      let list = cardsByExec.get(card.threadId);
      if (!list) cardsByExec.set(card.threadId, (list = []));
      list.push(card);
    } else {
      unassignedCards.push(card);
    }
  }

  const planWorking = input.planState === 'planning' || input.planState === 'starting';
  const planProposed = input.planState === 'proposed';
  const planPending = planWorking || planProposed || input.adjustmentState === 'applying';
  const phase = projectProgressPhase({
    hasExecTasks: execThreads.length > 0,
    planWorking,
    planProposed,
    hasDiscovery,
  });

  const taskCounts = { done: 0, active: 0, attention: 0, pending: 0, total: execThreads.length };
  let doneWeight = 0;
  let activeWeight = 0;
  let attentionWeight = 0;
  let pendingWeight = 0;
  let tasksWithoutCards = 0;

  for (const th of execThreads) {
    const assigned = cardsByExec.get(th.id) ?? [];
    let assignedDone = 0;
    let hasBlockedCard = false;
    let hasDoingOrDoneCard = false;
    for (const c of assigned) {
      if (c.status === 'done') {
        assignedDone++;
        hasDoingOrDoneCard = true;
      } else if (c.status === 'doing') {
        hasDoingOrDoneCard = true;
      } else if (c.status === 'blocked') {
        hasBlockedCard = true;
      }
    }
    const hasUnfinishedCards = assignedDone < assigned.length;
    const clientSettled = !th.running && !th.hasQueuedMessages && !th.hasDecision && th.lastStatus === 'done';
    const effectiveFinished =
      (th.finished ?? clientSettled) &&
      !th.running &&
      !th.hasQueuedMessages &&
      !th.hasDecision &&
      (th.lastStatus === undefined || th.lastStatus === 'done');
    const isDone = taskProgressDone({
      isDiscovery: false,
      held: th.held,
      stalled: th.stalled,
      finished: effectiveFinished,
      hasUnfinishedCards,
    });
    const needsAttention = th.hasDecision || th.stalled || (th.held && th.openingError) || th.lastStatus === 'error' || hasBlockedCard;
    const isActive = th.running || th.hasQueuedMessages || (!th.held && th.lastStatus !== undefined) || hasDoingOrDoneCard;
    const bucket = classifyTaskProgress(isDone, needsAttention, isActive);
    taskCounts[bucket]++;
    if (assigned.length === 0 && bucket !== 'done') tasksWithoutCards++;

    const credit = taskCompletedCredit(bucket, assignedDone, assigned.length);
    if (bucket === 'done') {
      doneWeight += 1;
    } else if (bucket === 'active') {
      doneWeight += credit;
      activeWeight += 1 - credit;
    } else if (bucket === 'attention') {
      doneWeight += credit;
      attentionWeight += 1 - credit;
    } else {
      pendingWeight += 1;
    }
  }

  let unassignedDone = 0;
  let unassignedDoing = 0;
  let unassignedBlocked = 0;
  let unassignedTodo = 0;
  for (const c of unassignedCards) {
    if (c.status === 'done') unassignedDone++;
    else if (c.status === 'doing') unassignedDoing++;
    else if (c.status === 'blocked') unassignedBlocked++;
    else unassignedTodo++;
  }
  const unassignedIncomplete = unassignedCards.length - unassignedDone;
  const hasIncompleteUnassigned = unassignedIncomplete > 0;

  let percent: number | undefined;
  let segments: Record<TaskProgressBucket, number> = { done: 0, active: 0, attention: 0, pending: 0 };

  if (execThreads.length > 0) {
    if (hasIncompleteUnassigned) {
      const uTotal = unassignedCards.length;
      doneWeight += unassignedDone / uTotal;
      attentionWeight += unassignedBlocked / uTotal;
      activeWeight += unassignedDoing / uTotal;
      pendingWeight += unassignedTodo / uTotal;
    }
    const totalWeight = execThreads.length + (hasIncompleteUnassigned ? 1 : 0);
    const allowsComplete = projectAllowsComplete({
      hasExecTasks: true,
      allExecDone: taskCounts.done === execThreads.length,
      hasIncompleteUnassigned,
      planPending,
    });
    if (allowsComplete) {
      percent = 100;
      segments = { done: 100, active: 0, attention: 0, pending: 0 };
    } else {
      percent = Math.min(99, Math.floor((doneWeight / totalWeight) * 100));
      if (planPending && taskCounts.done === execThreads.length && !hasIncompleteUnassigned) {
        segments = { done: 99, active: 0, attention: 0, pending: 1 };
      } else {
        segments = {
          done: (doneWeight / totalWeight) * 100,
          active: (activeWeight / totalWeight) * 100,
          attention: (attentionWeight / totalWeight) * 100,
          pending: (pendingWeight / totalWeight) * 100,
        };
      }
    }
  }

  return {
    phase,
    ...(percent !== undefined ? { percent } : {}),
    tasks: taskCounts,
    cards: {
      counts: cardCounts,
      total: input.cards.length,
      unassigned: unassignedCards.length,
      unassignedIncomplete,
    },
    segments,
    tasksWithoutCards,
    planPending,
  };
}
