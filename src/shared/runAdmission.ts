/*
 * Global run concurrency admission gate & human-wait seat yielding (P2 B12):
 * - Single pure decision gate covering ALL run entry points (`RUN_ENTRY_POINTS`).
 * - Deliberately rejects Bunny's `follow-up` bypass (N16): follow-ups enter the exact same gate.
 * - When a run waits for human input (`waitingApproval` or `waitingUser`), it yields its seat
 *   immediately so other conversations can make progress; on resume, it reacquires in FIFO order.
 */

export const RUN_ENTRY_POINTS = [
  'user',
  'schedule',
  'event',
  'webhook',
  'task-wake',
  'job-wake',
  'follow-up',
  'resume',
  'external-bot',
] as const;

export type RunEntryPoint = (typeof RUN_ENTRY_POINTS)[number];

export interface AdmissionInput {
  /** Global max concurrent active runs (`0` = unlimited). */
  limit: number;
  /** Number of currently held seats across all conversations. */
  activeSeats: number;
  /** Entry point requesting a seat (all entry points obey the exact same limit — no bypass). */
  entryPoint: RunEntryPoint;
  /** True if this conversation already holds an active seat (re-entrant). */
  hasSeat: boolean;
}

/** Pure admission decision (mirrored in `bend/orchestrator.bend`). */
export function admitRun(input: AdmissionInput): 'admit' | 'queue' {
  if (input.limit <= 0) return 'admit';
  if (input.hasSeat) return 'admit';
  return input.activeSeats < input.limit ? 'admit' : 'queue';
}

/** Pure seat-yield predicate (mirrored in `bend/orchestrator.bend`): waiting on humans releases the seat. */
export function shouldYieldSeat(state: { waitingApproval: boolean; waitingUser: boolean }): boolean {
  return state.waitingApproval || state.waitingUser;
}

interface Waiter {
  convId: string;
  entryPoint: RunEntryPoint;
  resolve: () => void;
  reject: (err: Error) => void;
  cleanup?: () => void;
}

/**
 * In-process FIFO concurrency admission gate with human-wait seat yielding.
 * Safe for `limit === 0` (unlimited): zero queueing overhead when disabled.
 */
export class RunAdmissionGate {
  private readonly seats = new Set<string>();
  private readonly queue: Waiter[] = [];
  private currentLimit = 0;

  /** Number of conversations currently holding an execution seat. */
  get activeCount(): number {
    return this.seats.size;
  }

  /** Number of conversations currently waiting in FIFO order for a seat. */
  get queuedCount(): number {
    return this.queue.length;
  }

  hasSeat(convId: string): boolean {
    return this.seats.has(convId);
  }

  /** Acquire a global execution seat for `convId` from `entryPoint` (all entry points obey `limit`). */
  acquire(convId: string, entryPoint: RunEntryPoint, limit: number, signal?: AbortSignal): Promise<void> {
    this.currentLimit = limit;
    if (signal?.aborted) return Promise.reject(new Error('aborted'));
    const decision = admitRun({
      limit,
      activeSeats: this.seats.size,
      entryPoint,
      hasSeat: this.seats.has(convId),
    });
    if (decision === 'admit') {
      this.seats.add(convId);
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = { convId, entryPoint, resolve, reject };
      if (signal) {
        const onAbort = () => {
          const idx = this.queue.indexOf(waiter);
          if (idx >= 0) this.queue.splice(idx, 1);
          reject(new Error('aborted'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        waiter.cleanup = () => signal.removeEventListener('abort', onAbort);
      }
      this.queue.push(waiter);
    });
  }

  /** Immediately yield the seat while waiting for human approval or `waiting_user`. */
  yieldSeat(convId: string, limit?: number): boolean {
    if (limit !== undefined) this.currentLimit = limit;
    const had = this.seats.delete(convId);
    if (had) this.drain();
    return had;
  }

  /** Reacquire a seat in FIFO order when resuming from human wait. */
  reacquire(convId: string, entryPoint: RunEntryPoint, limit: number, signal?: AbortSignal): Promise<void> {
    return this.acquire(convId, entryPoint, limit, signal);
  }

  /** Updates the live concurrency limit and immediately wakes queued waiters when capacity increases. */
  updateLimit(limit: number): void {
    this.currentLimit = limit;
    this.drain();
  }

  /** Release a seat at run end (also removes and rejects any pending queue entries for `convId`). */
  release(convId: string, limit?: number): void {
    if (limit !== undefined) this.currentLimit = limit;
    this.seats.delete(convId);
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (this.queue[i]!.convId === convId) {
        const w = this.queue.splice(i, 1)[0]!;
        w.cleanup?.();
        w.reject(new Error('released'));
      }
    }
    this.drain();
  }

  private drain(): void {
    while (this.queue.length > 0) {
      const next = this.queue[0]!;
      const decision = admitRun({
        limit: this.currentLimit,
        activeSeats: this.seats.size,
        entryPoint: next.entryPoint,
        hasSeat: this.seats.has(next.convId),
      });
      if (decision !== 'admit') break;
      this.queue.shift();
      next.cleanup?.();
      this.seats.add(next.convId);
      next.resolve();
    }
  }
}
