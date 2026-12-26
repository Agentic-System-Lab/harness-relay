import {
  WAKE_REASONS,
  type DurableRunOrigin,
  type TaskCardStatus,
  type WakeReason,
} from './types';

/*
 * Zero-model cross-conversation coordination (RFC-002: B5, B6, B2).
 * Pure, deterministic functions shared by the server and verified against `bend/projects.bend`.
 */

/** Why Harness Relay is asking to wake a project thread. */
export type WakeCause =
  | { kind: 'task-message' }
  | { kind: 'reply-reminder'; seq: number }
  | { kind: 'busy-end' }
  | { kind: 'restart' }
  | { kind: 'approved' }
  | { kind: 'retry'; attempt: number };

/** Payload stored in a `task_wake` durable timer row (no message content: only reasons & counts). */
export interface TaskWakeTimerPayload {
  reasons: WakeReason[];
  firstAt: number;
  causes: number;
  attempt?: number;
}

/** Pure timing decision for `requestTaskWake()`: when to run, never whether (gates live in `wakeThread()`). */
export type TaskWakeDecision =
  | { do: 'now' }
  | { do: 'batch'; wakeAt: number }
  | { do: 'defer'; wakeAt: number; why: 'rate' | 'retry' };

/** Backoff schedule for transient `startInBackground()` launch failures (30 s, 2 min, 10 min). */
export const TASK_WAKE_RETRY_DELAYS = [30_000, 120_000, 600_000] as const;

/** Map a `WakeCause` to its canonical `WakeReason` token. */
export function reasonForCause(c: WakeCause): WakeReason {
  switch (c.kind) {
    case 'task-message':
      return 'task-message';
    case 'reply-reminder':
      return 'reply-reminder';
    case 'busy-end':
      return 'busy-end';
    case 'restart':
      return 'restart';
    case 'approved':
      return 'approved';
    case 'retry':
      return 'resume';
  }
}

/** Canonical ordered deduplicated `WakeReason[]` from one or more `WakeCause`s. */
export function reasonsForCauses(causes: readonly WakeCause[]): WakeReason[] {
  const set = new Set<WakeReason>(causes.map(reasonForCause));
  return WAKE_REASONS.filter((w) => set.has(w));
}

/** Merge a new wake cause into an existing `task_wake` timer payload. */
export function mergeWakePayload(prev: unknown, cause: WakeCause, now: number): TaskWakeTimerPayload {
  const p =
    prev && typeof prev === 'object' && !Array.isArray(prev) ? (prev as Partial<TaskWakeTimerPayload>) : undefined;
  const set = new Set<WakeReason>(Array.isArray(p?.reasons) ? p.reasons.filter((r): r is WakeReason => (WAKE_REASONS as readonly string[]).includes(r)) : []);
  set.add(reasonForCause(cause));
  const attempt = cause.kind === 'retry' ? cause.attempt : p?.attempt;
  return {
    reasons: WAKE_REASONS.filter((w) => set.has(w)),
    firstAt: typeof p?.firstAt === 'number' ? Math.min(p.firstAt, now) : now,
    causes: (typeof p?.causes === 'number' ? p.causes : 0) + 1,
    ...(attempt !== undefined ? { attempt } : {}),
  };
}

/**
 * Pure timing decision for a thread wake (`decide_task_wake` in `bend/projects.bend`):
 * - User actions (`byUser` or `approved`) always run immediately (`now`).
 * - Transient start retries defer by `TASK_WAKE_RETRY_DELAYS[attempt - 1]`.
 * - Rate limit checks `recentStarts` inside the rolling window; when full, defers until the oldest slot frees.
 * - Coalescing waits at most `batchMs` from the earliest pending wake (fixed window: never extends `pendingAt`).
 * - Never drops a wake.
 */
export function decideTaskWake(i: {
  now: number;
  cause: WakeCause;
  byUser: boolean;
  batchMs: number;
  windowMs: number;
  perWindow: number;
  recentStarts: readonly number[];
  pendingAt?: number;
}): TaskWakeDecision {
  if (i.byUser || i.cause.kind === 'approved') return { do: 'now' };
  if (i.cause.kind === 'retry') {
    const idx = Math.max(0, Math.min(TASK_WAKE_RETRY_DELAYS.length - 1, i.cause.attempt - 1));
    return { do: 'defer', wakeAt: i.now + TASK_WAKE_RETRY_DELAYS[idx]!, why: 'retry' };
  }
  const free =
    i.perWindow > 0 && i.recentStarts.length >= i.perWindow
      ? i.recentStarts[i.recentStarts.length - i.perWindow]! + i.windowMs
      : i.now;
  const coalesce = i.batchMs > 0 && (i.cause.kind === 'task-message' || i.cause.kind === 'reply-reminder');
  const batchTarget = coalesce ? Math.min(i.pendingAt ?? Infinity, i.now + i.batchMs) : i.now;
  const want = Math.max(free, batchTarget);
  if (want <= i.now) return { do: 'now' };
  return free > i.now ? { do: 'defer', wakeAt: want, why: 'rate' } : { do: 'batch', wakeAt: want };
}

/**
 * Canonical ordered `WakeReason[]` for a turn prompt's `<wake>` header (empty for user-initiated turns).
 * Contains only enum tokens — never free text.
 */
export function wakeReasonsOf(o: {
  origin: DurableRunOrigin;
  causes?: readonly WakeReason[];
  cutOff?: boolean;
}): WakeReason[] {
  const base: Record<DurableRunOrigin, WakeReason[]> = {
    user: [],
    manual_schedule: ['manual-schedule'],
    schedule: ['schedule'],
    event: ['event'],
    webhook: ['webhook'],
    job: ['job-ended'],
    auto_fix: ['auto-fix'],
    usage_reset: ['usage-reset'],
    project_wake: ['task-message'],
  };
  const primary = o.origin === 'project_wake' && o.causes?.length ? o.causes : base[o.origin];
  const r = new Set<WakeReason>([...primary, ...(o.cutOff ? (['resume'] as const) : [])]);
  return WAKE_REASONS.filter((w) => r.has(w));
}

/** Format the single-line English `<wake>` header (`''` when reasons is empty, e.g. user-initiated turn). */
export function formatWakeHeader(reasons: readonly WakeReason[], messageCount = 0): string {
  if (!reasons.length) return '';
  const attrs = [`reasons="${reasons.join(',')}"`];
  if (messageCount > 0) attrs.push(`messages="${messageCount}"`);
  return `<wake ${attrs.join(' ')}/>`;
}

/** Snapshot of a task group's board stored per `(conversation_id, agent_id)` for `<task_delta>` diffs. */
export interface TaskBoardView {
  goalDigest: string;
  cards: Record<string, { status: TaskCardStatus; title: string; thread?: string; v: number }>;
  threads: Record<string, { title: string; stalled?: string; handedBack?: boolean; finished?: boolean; dependsOn?: string[] }>;
  pendingForUser: number;
}

/** One prioritized incremental change row in `<task_delta>`. */
export interface TaskDeltaRow {
  priority: 0 | 1 | 2 | 3;
  key: string;
  text: string;
}

/**
 * Compute an incremental `<task_delta>` between what an agent session was last shown (`prev`) and the
 * current board (`next`). Returns `'full'` when structural context changed (goal/files/plan/dependencies)
 * or more than `maxRows` changes occurred; returns `[]` when nothing changed; otherwise returns rows sorted
 * by priority (0 user-facing → 1 self cards → 2 dependency threads → 3 other cards), then key.
 */
export function taskDelta(prev: TaskBoardView, next: TaskBoardView, self: string, maxRows = 10): TaskDeltaRow[] | 'full' {
  if (prev.goalDigest !== next.goalDigest) return 'full';
  const prevDeps = prev.threads[self]?.dependsOn ?? [];
  const nextDeps = next.threads[self]?.dependsOn ?? [];
  if (prevDeps.length !== nextDeps.length || prevDeps.some((d, i) => d !== nextDeps[i])) return 'full';
  const depSet = new Set(nextDeps);

  const rows: TaskDeltaRow[] = [];

  if (prev.pendingForUser !== next.pendingForUser) {
    rows.push({
      priority: 0,
      key: '0:pending-user',
      text: `pending messages for the user: ${prev.pendingForUser} -> ${next.pendingForUser}`,
    });
  }

  const allThreads = new Set([...Object.keys(prev.threads), ...Object.keys(next.threads)]);
  for (const tid of allThreads) {
    const a = prev.threads[tid];
    const b = next.threads[tid];
    if (!a && b) return 'full';
    if (a && !b) return 'full';
    if (!a || !b) continue;
    const changes: string[] = [];
    if (a.handedBack !== b.handedBack) changes.push(b.handedBack ? 'handed back to user' : 'resumed');
    if (a.stalled !== b.stalled) changes.push(b.stalled ? `stalled (${b.stalled})` : 'unstalled');
    if (a.finished !== b.finished) changes.push(b.finished ? 'finished' : 'active');
    if (changes.length) {
      const priority: 0 | 1 | 2 | 3 = b.handedBack ? 0 : tid === self ? 1 : depSet.has(tid) ? 2 : 3;
      rows.push({ priority, key: `t:${tid}`, text: `thread "${b.title}": ${changes.join(', ')}` });
    }
  }

  const allCards = new Set([...Object.keys(prev.cards), ...Object.keys(next.cards)]);
  for (const cid of allCards) {
    const a = prev.cards[cid];
    const b = next.cards[cid];
    if (!a && b) {
      const priority: 0 | 1 | 2 | 3 = b.thread === self ? 1 : b.thread && depSet.has(b.thread) ? 2 : 3;
      rows.push({ priority, key: `c:${cid}`, text: `card [${cid}] added (${b.status}): ${b.title}` });
    } else if (a && !b) {
      const priority: 0 | 1 | 2 | 3 = a.thread === self ? 1 : 3;
      rows.push({ priority, key: `c:${cid}`, text: `card [${cid}] removed: ${a.title}` });
    } else if (a && b && (a.status !== b.status || a.title !== b.title || a.thread !== b.thread || a.v !== b.v)) {
      const priority: 0 | 1 | 2 | 3 = b.thread === self || a.thread === self ? 1 : b.thread && depSet.has(b.thread) ? 2 : 3;
      const parts: string[] = [];
      if (a.status !== b.status) parts.push(`${a.status} -> ${b.status}`);
      if (a.title !== b.title) parts.push(`renamed to "${b.title}"`);
      if (a.thread !== b.thread) parts.push(b.thread ? 'reassigned' : 'unassigned');
      if (!parts.length) parts.push(`updated (v${b.v})`);
      rows.push({ priority, key: `c:${cid}`, text: `card [${cid}] (${b.title}): ${parts.join(', ')}` });
    }
  }

  if (rows.length > maxRows) return 'full';
  rows.sort((a, b) => a.priority - b.priority || a.key.localeCompare(b.key));
  return rows;
}
