/**
 * Harness Relay's durable runs (docs/proposals/durable-runs.md): the one record of what a run has to carry on, and
 * of everything that wakes one later, in the database.
 *
 * - **Runs** (`durable_runs`): one row for each run, whatever started it, from its start to its end: where its
 *   turns stand (`DurableCheckpoint.resume`), the tracking schedule's run it is while the schedule counts on it
 *   (`tracking`), the step its end was about to take, and whether Harness Relay stopped on its own. A restart reads
 *   these rows alone (`Orchestrator.resumeInterrupted()`, by `recoveryStep()`).
 * - **Timers** (`durable_timers`): every wake that is not an automation's own time (those are `schedules.next_run_at`):
 *   a member's turn put off until its plan's usage limit resets, a model a turn gave up on, a reminder, a signal tried
 *   again, a held queue looked at again. `Scheduler.tick()` fires them, each once.
 * - **Signals** (`durable_signals`): what an event trigger found, a webhook's call, a job's end, recorded before its
 *   run starts, then settled by the run's end: tried again (a timer) when every reply failed, while tries are left.
 *   A signal is `delivered` only while the run it was delivered to is not over: every way a run ends here settles it
 *   (`settleRunSignals()`), and what it carries is cleared once it is settled.
 * - **The run log** (`run_events`): what happened to each run, kept short, for the user and for debugging.
 *
 * The rules each decision follows are in `src/shared/durable.ts`.
 */
import { randomUUID } from 'node:crypto';
import { WAKE_REASONS } from '../shared/types';
import type {
  DurableCheckpoint,
  DurableConversationView,
  DurableRunOrigin,
  DurableRunPhase,
  DurableRunRecord,
  DurableRunStatus,
  DurableSignalKind,
  DurableSignalRecord,
  DurableSignalStatus,
  DurableTimerKind,
  DurableTimerRecord,
  DurableTimerStatus,
  RunErrorKind,
  RunEventKind,
  RunEventRecord,
  TrackedRun,
  WakeReason,
} from '../shared/types';
import {
  DURABLE_LIMITS,
  canAdvancePhase,
  canTransitionRunStatus,
  isTerminalRunStatus,
  replacedRunStatus,
  resumesAfterStep,
  signalDisposition,
  signalRetryDelayMs,
  type SignalDisposition,
} from '../shared/durable';
import { nul, transaction, type Database } from './db';

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

interface RunRow {
  id: string;
  conversation_id: string;
  status: string;
  phase: string;
  origin: string;
  wake_reasons?: string | null;
  checkpoint: string | null;
  resumes: number;
  clean: number;
  started_at: number;
  updated_at: number;
  ended_at: number | null;
}

interface TimerRow {
  id: string;
  kind: string;
  conversation_id: string | null;
  run_id: string | null;
  dedupe_key: string | null;
  wake_at: number;
  status: string;
  generation: number;
  payload: string;
  created_at: number;
  updated_at: number;
}

/** A timer claim token: either a bare timer id (legacy/tests) or `{ id, generation }` for ABA-safe firing. */
export type TimerClaimToken = string | { id: string; generation: number };

interface SignalRow {
  id: string;
  conversation_id: string;
  kind: string;
  idempotency_key: string | null;
  payload: string;
  status: string;
  attempts: number;
  max_attempts: number;
  run_id: string | null;
  created_at: number;
  updated_at: number;
}

interface EventRow {
  seq: number;
  run_id: string | null;
  conversation_id: string;
  kind: string;
  detail: string | null;
  created_at: number;
}

function toRun(r: RunRow): DurableRunRecord {
  const rawReasons = r.wake_reasons ? parseJson<unknown>(r.wake_reasons, undefined) : undefined;
  const wakeReasons = Array.isArray(rawReasons)
    ? rawReasons.filter((x): x is WakeReason => typeof x === 'string' && (WAKE_REASONS as readonly string[]).includes(x))
    : undefined;
  return {
    id: r.id,
    conversationId: r.conversation_id,
    status: r.status as DurableRunStatus,
    phase: r.phase as DurableRunPhase,
    origin: r.origin as DurableRunOrigin,
    ...(wakeReasons?.length ? { wakeReasons } : {}),
    checkpoint: parseJson<DurableCheckpoint>(r.checkpoint, { at: r.updated_at }),
    resumes: r.resumes,
    clean: Boolean(r.clean),
    startedAt: r.started_at,
    updatedAt: r.updated_at,
    ...(r.ended_at !== null ? { endedAt: r.ended_at } : {}),
  };
}

function toTimer(r: TimerRow): DurableTimerRecord {
  return {
    id: r.id,
    kind: r.kind as DurableTimerKind,
    ...(r.conversation_id !== null ? { conversationId: r.conversation_id } : {}),
    ...(r.run_id !== null ? { runId: r.run_id } : {}),
    ...(r.dedupe_key !== null ? { dedupeKey: r.dedupe_key } : {}),
    wakeAt: r.wake_at,
    status: r.status as DurableTimerStatus,
    generation: r.generation ?? 0,
    payload: parseJson<Record<string, unknown>>(r.payload, {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function toSignal(r: SignalRow): DurableSignalRecord {
  return {
    id: r.id,
    conversationId: r.conversation_id,
    kind: r.kind as DurableSignalKind,
    ...(r.idempotency_key !== null ? { idempotencyKey: r.idempotency_key } : {}),
    payload: parseJson<Record<string, unknown>>(r.payload, {}),
    status: r.status as DurableSignalStatus,
    attempts: r.attempts,
    maxAttempts: r.max_attempts,
    ...(r.run_id !== null ? { runId: r.run_id } : {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function toEvent(r: EventRow): RunEventRecord {
  const detail = parseJson<Record<string, unknown> | undefined>(r.detail, undefined);
  return {
    seq: r.seq,
    ...(r.run_id !== null ? { runId: r.run_id } : {}),
    conversationId: r.conversation_id,
    kind: r.kind as RunEventKind,
    ...(detail ? { detail } : {}),
    createdAt: r.created_at,
  };
}

export interface TimerOptions {
  kind: DurableTimerKind;
  wakeAt: number;
  conversationId?: string;
  runId?: string;
  dedupeKey?: string;
  /**
   * What its handler needs. `tries`, a count above 0, marks the same timer set again by its handler to look again later
   * (a held conversation): set and fired without an entry of its own in the run log, which says when it was first set,
   * when it first fired and what its handler decided in the end (`looksAgain()`).
   */
  payload?: Record<string, unknown>;
}

/** The same timer set again by its handler to look again later (`TimerOptions.payload`'s `tries`). */
function looksAgain(payload: Record<string, unknown>): boolean {
  return (typeof payload.tries === 'number' && payload.tries > 0) || payload.waits === true;
}

/** When a reply says its member takes its turn again: the limit's reset a `usage_reset` timer was set to (`payload.at`). */
export function limitRetryTime(timer: DurableTimerRecord): number {
  return typeof timer.payload.at === 'number' ? timer.payload.at : timer.wakeAt;
}

/** A change to a run's checkpoint: a value sets its key, `null` removes it, a key left out stays as it is. */
export type CheckpointPatch = { [K in Exclude<keyof DurableCheckpoint, 'at'>]?: DurableCheckpoint[K] | null };

function patched(cp: DurableCheckpoint, patch: CheckpointPatch, at: number): DurableCheckpoint {
  const next: Record<string, unknown> = { ...cp };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else if (value !== undefined) next[key] = value;
  }
  return { ...(next as unknown as DurableCheckpoint), at };
}

/**
 * A timer still to act on: waiting for its time (`pending`), or taken to act on now (`claimed`, until what it starts
 * holds its work). Every read and every cancel of the timers still to come goes by it; only the scheduler's claim
 * (`dueTimers()`, `claimTimer()`), the fire of a claim and the start's release name one status alone.
 */
const LIVE = `status IN ('pending', 'claimed')`;

/** The event a run's record logs as it becomes `to`. */
const STATUS_EVENT: Record<DurableRunStatus, RunEventKind> = {
  running: 'run_resumed',
  waiting_user: 'run_paused',
  completed: 'run_completed',
  failed: 'run_failed',
  aborted: 'run_aborted',
};

export class DurableRunStore {
  constructor(
    private readonly db: Database,
    private readonly now: () => number = Date.now,
  ) {}

  // Runs ------------------------------------------------------------------------------------------

  /**
   * A run starts: its record, `running`. Whatever the conversation's runs left unsettled is over now: one waiting for
   * the user was answered or replaced (`completed`), one cut off is replaced (`aborted`), and their timers and
   * signals go with them.
   */
  createRun(opts: {
    conversationId: string;
    origin: DurableRunOrigin;
    wakeReasons?: readonly WakeReason[];
    phase?: DurableRunPhase;
    checkpoint?: Omit<DurableCheckpoint, 'at'>;
    /** Carried over from a record kept before (tests, and what a migration found). */
    resumes?: number;
    clean?: boolean;
    /**
     * The timers whose handler starts this run (`claimTimer()`): fired with its record, never before, so that Harness
     * Relay stopping before the record exists leaves them to fire again (`releaseClaims()`).
     */
    claims?: readonly TimerClaimToken[];
    /** The signal that starts it, delivered to it with its record (`deliverSignal()`), its retry timer taken over. */
    signalId?: string;
    /** Written with its record, in the same transaction (the user's Stop that its start ends: `Orchestrator.start()`). */
    alongside?: () => void;
  }): DurableRunRecord {
    const ts = this.now();
    const wakeReasons = opts.wakeReasons?.length ? [...opts.wakeReasons] : undefined;
    const rec: DurableRunRecord = {
      id: randomUUID(),
      conversationId: opts.conversationId,
      status: 'running',
      phase: opts.phase ?? 'turns',
      origin: opts.origin,
      ...(wakeReasons ? { wakeReasons } : {}),
      checkpoint: { ...opts.checkpoint, at: ts },
      resumes: opts.resumes ?? 0,
      clean: opts.clean ?? false,
      startedAt: ts,
      updatedAt: ts,
    };
    transaction(this.db, () => {
      this.settleOthers(opts.conversationId, ts);
      // What its timers' handler starts is this run now: they are fired with its record, never before.
      for (const token of opts.claims ?? []) this.fireClaimedTimer(token, rec.id, ts);
      this.db
        .prepare(
          `INSERT INTO durable_runs (id, conversation_id, status, phase, origin, wake_reasons, checkpoint, resumes, clean, started_at, updated_at, ended_at)
           VALUES (?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          rec.id,
          rec.conversationId,
          rec.phase,
          rec.origin,
          wakeReasons ? JSON.stringify(wakeReasons) : null,
          JSON.stringify(rec.checkpoint),
          rec.resumes,
          rec.clean ? 1 : 0,
          ts,
          ts,
        );
      this.log(rec.conversationId, rec.id, 'run_started', { origin: rec.origin, phase: rec.phase }, ts);
      if (opts.signalId) this.deliverInner(opts.signalId, rec.id, ts);
      opts.alongside?.();
    });
    return rec;
  }

  /** Timestamps of `project_wake` runs started for `conversationId` at or after `sinceMs`, ascending. */
  recentWakeStarts(conversationId: string, sinceMs: number): number[] {
    const rows = this.db
      .prepare(
        `SELECT started_at FROM durable_runs
         WHERE conversation_id = ? AND origin = 'project_wake' AND started_at >= ?
           AND COALESCE(json_extract(checkpoint, '$.userRequested'), 0) != 1
         ORDER BY started_at ASC`,
      )
      .all(conversationId, sinceMs) as { started_at: number }[];
    return rows.map((r) => Number(r.started_at));
  }

  /**
   * The user's Stop (`Store.saveStop()`, in its transaction): the conversation's run it stops, still going as its record
   * is (one being set up as a restart carries it on too), is marked as one they stopped (`DurableCheckpoint.stopped`), so
   * that a restart carries nothing of it on (`recoveryStep()`). That run alone: one that ended and hands over to the next
   * (`DurableCheckpoint.outcome`) ends as it ended. (A conversation has one unsettled run at most: `createRun()`.)
   */
  markStopped(conversationId: string): void {
    this.db
      .prepare(
        `UPDATE durable_runs SET checkpoint = json_set(checkpoint, '$.stopped', json('true')), updated_at = ?
          WHERE conversation_id = ? AND status = 'running' AND json_extract(checkpoint, '$.outcome') IS NULL`,
      )
      .run(this.now(), conversationId);
  }

  /**
   * A run that could not start after all (`Orchestrator.start()`), a new one or one a restart carries on: its record
   * ends `aborted`, and every signal delivered to it is given back as it was before (pending, that try not counted),
   * for whoever started it to fail as a run that failed does (`signalFailed()`), which counts it. What else it took
   * over stays as a run that failed leaves it: a timer it fired stays fired, as the handler of a start that failed
   * before its record fires it too (a turn taken again that could not start is over, the chat saying why).
   */
  abortStart(runId: string): void {
    const cur = this.getRun(runId);
    if (!cur || isTerminalRunStatus(cur.status)) return;
    const ts = this.now();
    transaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE durable_signals SET status = 'pending', attempts = MAX(0, attempts - 1), run_id = NULL, updated_at = ?
            WHERE status = 'delivered' AND run_id = ?`,
        )
        .run(ts, runId);
      this.moveRun(cur, 'aborted', { detail: { reason: 'start_failed' } }, ts);
    });
  }

  /**
   * A restart takes the step a run's end was about to take (`answer`, `auto_fix`, `drain_queue`): it counts as a
   * restart the run carried on (`resumes`, which `recoveryStep()` bounds by `restartResumes`), and the run hands over
   * as it ended (`DurableCheckpoint.outcome`; `aborted` when it had not ended yet), in one write. False when it is over.
   */
  takeRecoveryStep(runId: string, step: string): boolean {
    const cur = this.getRun(runId);
    if (!cur || cur.status !== 'running') return false;
    const ts = this.now();
    const resumes = resumesAfterStep(cur.resumes);
    const checkpoint = patched(cur.checkpoint, { outcome: cur.checkpoint.outcome ?? 'aborted' }, ts);
    transaction(this.db, () => {
      this.db
        .prepare('UPDATE durable_runs SET resumes = ?, checkpoint = ?, updated_at = ? WHERE id = ?')
        .run(resumes, JSON.stringify(checkpoint), ts, runId);
      this.log(cur.conversationId, runId, 'run_resumed', { from: cur.status, resumes, step }, ts);
    });
    return true;
  }

  /**
   * The conversation's runs not over yet but `keep` end: replaced by a run starting (`createRun()`, `carryOn()`), each
   * as `replacedRunStatus()` says (one that handed over to it, as it ended).
   */
  private settleOthers(conversationId: string, ts: number, keep?: string): void {
    const rows = this.db
      .prepare(`SELECT * FROM durable_runs WHERE conversation_id = ? AND status IN ('running', 'waiting_user')`)
      .all(conversationId) as unknown as RunRow[];
    for (const r of rows) {
      if (r.id === keep) continue;
      const outcome = toRun(r).checkpoint.outcome;
      const to = replacedRunStatus(r.status as 'running' | 'waiting_user', outcome);
      this.db
        .prepare(`UPDATE durable_runs SET status = ?, phase = 'done', updated_at = ?, ended_at = ? WHERE id = ?`)
        .run(to, ts, ts, r.id);
      this.db.prepare(`UPDATE durable_timers SET status = 'cancelled', updated_at = ? WHERE run_id = ? AND ${LIVE}`).run(ts, r.id);
      this.log(conversationId, r.id, STATUS_EVENT[to], { from: r.status, reason: outcome ? 'handed_over' : 'replaced' }, ts);
      this.settleRunSignals(r.id, ts);
    }
  }

  /**
   * The conversation's run that handed over (`DurableCheckpoint.outcome`) ends as it ended, nothing having taken over
   * from it (its end started nothing after all, or what it started could not); whether one did.
   */
  endHandOver(conversationId: string): boolean {
    const rows = this.db
      .prepare(`SELECT * FROM durable_runs WHERE conversation_id = ? AND status = 'running'`)
      .all(conversationId) as unknown as RunRow[];
    let ended = false;
    for (const r of rows) {
      const outcome = toRun(r).checkpoint.outcome;
      if (outcome) ended = this.transition(r.id, outcome, { detail: { reason: 'nothing_took_over' } }) || ended;
    }
    return ended;
  }

  getRun(runId: string): DurableRunRecord | undefined {
    const row = this.db.prepare('SELECT * FROM durable_runs WHERE id = ?').get(runId) as unknown as RunRow | undefined;
    return row ? toRun(row) : undefined;
  }

  /** The conversation's run that is not over (taking turns, or waiting for the user), if any. */
  activeRun(conversationId: string): DurableRunRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM durable_runs WHERE conversation_id = ? AND status IN ('running', 'waiting_user')
          ORDER BY started_at DESC, rowid DESC LIMIT 1`,
      )
      .get(conversationId) as unknown as RunRow | undefined;
    return row ? toRun(row) : undefined;
  }

  listRuns(conversationId: string, limit = 20): DurableRunRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM durable_runs WHERE conversation_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?')
      .all(conversationId, limit) as unknown as RunRow[];
    return rows.map(toRun);
  }

  /** The runs still `running`: those Harness Relay stopping cut off, for the next start to decide on (oldest first). */
  interruptedRuns(): DurableRunRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM durable_runs WHERE status = 'running' ORDER BY updated_at ASC, rowid ASC`)
      .all() as unknown as RunRow[];
    return rows.map(toRun);
  }

  /** A run moves on to another phase (logged); never back to designing, never after it is done. */
  setPhase(runId: string, phase: DurableRunPhase): boolean {
    const cur = this.getRun(runId);
    if (!cur || isTerminalRunStatus(cur.status) || cur.phase === phase || !canAdvancePhase(cur.phase, phase)) return false;
    const ts = this.now();
    transaction(this.db, () => {
      this.db.prepare('UPDATE durable_runs SET phase = ?, updated_at = ? WHERE id = ?').run(phase, ts, runId);
      this.log(cur.conversationId, runId, 'phase_changed', { from: cur.phase, to: phase }, ts);
    });
    return true;
  }

  /** Changes what a run keeps (`CheckpointPatch`); nothing once it is over. */
  patchCheckpoint(runId: string, patch: CheckpointPatch): boolean {
    const cur = this.getRun(runId);
    if (!cur || isTerminalRunStatus(cur.status)) return false;
    const ts = this.now();
    this.db
      .prepare('UPDATE durable_runs SET checkpoint = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(patched(cur.checkpoint, patch, ts)), ts, runId);
    return true;
  }

  /**
   * A run's record becomes `to`, as `canTransitionRunStatus()` allows (logged), its checkpoint changed by `patch`; a
   * run that ends is `done`, its pending timers are cancelled and a signal still delivered to it is settled (one its
   * failure is to try again was taken back first, `failSignal()`). False when the move is not allowed.
   */
  transition(
    runId: string,
    to: DurableRunStatus,
    opts: { phase?: DurableRunPhase; patch?: CheckpointPatch; detail?: Record<string, unknown> } = {},
  ): boolean {
    const cur = this.getRun(runId);
    if (!cur || !canTransitionRunStatus(cur.status, to)) return false;
    if (cur.status === to && !opts.patch && !opts.phase) return true;
    const ts = this.now();
    transaction(this.db, () => this.moveRun(cur, to, opts, ts));
    return true;
  }

  /** `transition()`'s writes, inside a transaction of the caller's. */
  private moveRun(
    cur: DurableRunRecord,
    to: DurableRunStatus,
    opts: { phase?: DurableRunPhase; patch?: CheckpointPatch; detail?: Record<string, unknown> },
    ts: number,
  ): void {
    const runId = cur.id;
    const ends = isTerminalRunStatus(to);
    const phase = ends ? 'done' : (opts.phase ?? cur.phase);
    const cp = opts.patch ? patched(cur.checkpoint, opts.patch, ts) : cur.checkpoint;
    this.db
      .prepare('UPDATE durable_runs SET status = ?, phase = ?, checkpoint = ?, updated_at = ?, ended_at = ? WHERE id = ?')
      .run(to, phase, JSON.stringify(cp), ts, ends ? ts : null, runId);
    if (cur.status !== to) this.log(cur.conversationId, runId, STATUS_EVENT[to], { from: cur.status, ...opts.detail }, ts);
    if (ends) {
      this.db.prepare(`UPDATE durable_timers SET status = 'cancelled', updated_at = ? WHERE run_id = ? AND ${LIVE}`).run(ts, runId);
      this.settleRunSignals(runId, ts);
    }
  }

  /** Shutting down, once every CLI is gone (`killAll()`): these runs' members resume their sessions at the next start. */
  markCleanShutdown(runIds: readonly string[]): void {
    if (!runIds.length) return;
    const ts = this.now();
    transaction(this.db, () => {
      const stmt = this.db.prepare(`UPDATE durable_runs SET clean = 1, updated_at = ? WHERE id = ? AND status = 'running'`);
      for (const id of runIds) stmt.run(ts, id);
    });
  }

  /**
   * A run a restart cut off carries on: `running` again, one more restart counted when `restart`, unmarked clean (a
   * crash from now on leaves it unmarked). Other unsettled runs of the conversation end.
   */
  carryOn(runId: string, opts: { restart: boolean; detail?: Record<string, unknown> }): DurableRunRecord | undefined {
    const cur = this.getRun(runId);
    if (!cur || !canTransitionRunStatus(cur.status, 'running')) return undefined;
    const ts = this.now();
    const resumes = opts.restart ? resumesAfterStep(cur.resumes) : cur.resumes;
    transaction(this.db, () => {
      this.settleOthers(cur.conversationId, ts, runId);
      this.db
        .prepare(`UPDATE durable_runs SET status = 'running', resumes = ?, clean = 0, updated_at = ? WHERE id = ?`)
        .run(resumes, ts, runId);
      this.log(cur.conversationId, runId, 'run_resumed', { from: cur.status, resumes, clean: cur.clean, ...opts.detail }, ts);
    });
    return { ...cur, status: 'running', resumes, clean: false, updatedAt: ts };
  }

  // The goal's run in flight ------------------------------------------------------------------------

  /**
   * The run is the tracking schedule's run in flight (`tracking.sourceId`'s): a restart tries it again, and its
   * failure is tried again. One at a time for each schedule: an earlier one still going is no longer counted on.
   */
  trackRun(runId: string, tracking: TrackedRun): void {
    const ts = this.now();
    transaction(this.db, () => {
      this.releaseTrackingInner(tracking.sourceId, ts, runId);
      const cur = this.getRun(runId);
      if (!cur || isTerminalRunStatus(cur.status)) return;
      this.db
        .prepare('UPDATE durable_runs SET checkpoint = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(patched(cur.checkpoint, { tracking }, ts)), ts, runId);
    });
  }

  /** The schedule no longer counts on its run in flight (switched off, or given another goal): neither retried nor recovered. */
  releaseTracking(sourceId: string): void {
    transaction(this.db, () => this.releaseTrackingInner(sourceId, this.now()));
  }

  private releaseTrackingInner(sourceId: string, ts: number, keep?: string): void {
    const rows = this.db
      .prepare(
        `SELECT * FROM durable_runs WHERE status IN ('running', 'waiting_user')
           AND json_extract(checkpoint, '$.tracking.sourceId') = ? AND json_extract(checkpoint, '$.tracking.retries') = 1`,
      )
      .all(sourceId) as unknown as RunRow[];
    for (const r of rows) {
      if (r.id === keep) continue;
      const cp = toRun(r).checkpoint;
      this.db
        .prepare('UPDATE durable_runs SET checkpoint = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify({ ...cp, tracking: { ...cp.tracking!, retries: false }, at: ts }), ts, r.id);
    }
  }

  /** Whether the schedule still counts on this run as its run in flight. */
  inFlight(runId: string): TrackedRun | undefined {
    const tracking = this.getRun(runId)?.checkpoint.tracking;
    return tracking?.retries ? tracking : undefined;
  }

  // Timers ----------------------------------------------------------------------------------------

  /** Append one event to `run_events` (e.g. `alert_silenced`). */
  logEvent(conversationId: string, runId: string | undefined, kind: RunEventKind, detail?: Record<string, unknown>): void {
    this.log(conversationId, runId, kind, detail, this.now());
  }

  /** Sets a timer; with `dedupeKey`, the one timer of that key, set again (pending, with this time and payload). */
  scheduleTimer(opts: TimerOptions): DurableTimerRecord {
    return transaction(this.db, () => this.setTimer(opts, this.now()));
  }

  /**
   * Coalesce a deduped timer (`coalesce_keeps_earliest_pending` in `bend/projects.bend`):
   * - When a `pending` row already exists for `dedupeKey`: updates `wake_at = opts.wakeAt` and merges its
   *   payload while keeping `generation` unchanged (nothing claimed it).
   * - Otherwise (absent / claimed / fired / cancelled): resets to `pending`, `generation + 1`, and merges
   *   from `undefined` so any stale `fireClaims()` on the prior generation is a no-op.
   */
  coalesceTimer(opts: {
    kind: DurableTimerKind;
    conversationId?: string;
    runId?: string;
    dedupeKey: string;
    wakeAt: number;
    merge: (prev: Record<string, unknown> | undefined) => Record<string, unknown>;
  }): DurableTimerRecord {
    return transaction(this.db, () => {
      const ts = this.now();
      const existing = this.db.prepare('SELECT * FROM durable_timers WHERE dedupe_key = ?').get(opts.dedupeKey) as unknown as
        TimerRow | undefined;
      if (existing && existing.status === 'pending') {
        const prevPayload = parseJson<Record<string, unknown>>(existing.payload, {});
        const nextPayload = opts.merge(prevPayload);
        this.db
          .prepare('UPDATE durable_timers SET wake_at = ?, payload = ?, updated_at = ? WHERE id = ?')
          .run(opts.wakeAt, JSON.stringify(nextPayload), ts, existing.id);
        return {
          ...toTimer(existing),
          wakeAt: opts.wakeAt,
          payload: nextPayload,
          updatedAt: ts,
        };
      }
      const nextPayload = opts.merge(undefined);
      return this.setTimer(
        {
          kind: opts.kind,
          conversationId: opts.conversationId,
          runId: opts.runId,
          dedupeKey: opts.dedupeKey,
          wakeAt: opts.wakeAt,
          payload: nextPayload,
        },
        ts,
      );
    });
  }

  /** Cancel any live (`pending` or `claimed`) timer with `dedupeKey`. */
  cancelTimerByKey(dedupeKey: string): number {
    return Number(
      this.db
        .prepare(`UPDATE durable_timers SET status = 'cancelled', updated_at = ? WHERE dedupe_key = ? AND ${LIVE}`)
        .run(this.now(), dedupeKey).changes,
    );
  }

  private setTimer(opts: TimerOptions, ts: number): DurableTimerRecord {
    const payload = opts.payload ?? {};
    const existing = opts.dedupeKey
      ? (this.db.prepare('SELECT id, created_at, generation FROM durable_timers WHERE dedupe_key = ?').get(opts.dedupeKey) as unknown as
          { id: string; created_at: number; generation: number } | undefined)
      : undefined;
    const id = existing?.id ?? randomUUID();
    const generation = existing ? (existing.generation ?? 0) + 1 : 0;
    if (existing) {
      this.db
        .prepare(
          `UPDATE durable_timers SET kind = ?, conversation_id = ?, run_id = ?, wake_at = ?, status = 'pending', generation = ?, payload = ?, updated_at = ?
            WHERE id = ?`,
        )
        .run(opts.kind, nul(opts.conversationId), nul(opts.runId), opts.wakeAt, generation, JSON.stringify(payload), ts, id);
    } else {
      this.db
        .prepare(
          `INSERT INTO durable_timers (id, kind, conversation_id, run_id, dedupe_key, wake_at, status, generation, payload, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`,
        )
        .run(id, opts.kind, nul(opts.conversationId), nul(opts.runId), nul(opts.dedupeKey), opts.wakeAt, JSON.stringify(payload), ts, ts);
    }
    if (opts.conversationId && opts.kind !== 'model_cooldown' && !looksAgain(payload)) {
      this.log(opts.conversationId, opts.runId, 'timer_scheduled', { timerId: id, kind: opts.kind, wakeAt: opts.wakeAt }, ts);
    }
    return {
      id,
      kind: opts.kind,
      ...(opts.conversationId ? { conversationId: opts.conversationId } : {}),
      ...(opts.runId ? { runId: opts.runId } : {}),
      ...(opts.dedupeKey ? { dedupeKey: opts.dedupeKey } : {}),
      wakeAt: opts.wakeAt,
      status: 'pending',
      generation,
      payload,
      createdAt: existing?.created_at ?? ts,
      updatedAt: ts,
    };
  }

  /** The timers to fire at `now`, the earliest first (a model's cooldown only ends: it wakes nothing). */
  dueTimers(now = this.now()): DurableTimerRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM durable_timers WHERE status = 'pending' AND kind != 'model_cooldown' AND wake_at <= ? ORDER BY wake_at ASC, rowid ASC`,
      )
      .all(now) as unknown as TimerRow[];
    return rows.map(toTimer);
  }

  /**
   * Takes a due timer to act on: once only (`timerIsDue()`), whoever else tries; undefined when it is not due or taken.
   * `claimed` until what it starts holds its work (a run's record: `createRun()`), its handler is done with it
   * (`fireClaims()`) or sets it again (`scheduleTimer()`); a claim Harness Relay stopping left is pending again at the
   * next start (`releaseClaims()`). `dueBy`: taken early, up to that time (a turn put off until a usage limit reset,
   * whose reset came, taken before the next look its timer was set again for).
   */
  /**
   * Transitions one claimed timer to `fired` inside the caller's transaction (matching `generation`
   * when provided for ABA safety) and logs `timer_fired` once on the actual commit.
   */
  private fireClaimedTimer(token: TimerClaimToken, _runId: string | undefined, ts: number): void {
    const id = typeof token === 'string' ? token : token.id;
    const expectedGen = typeof token === 'string' ? undefined : token.generation;
    const res =
      expectedGen === undefined
        ? this.db.prepare(`UPDATE durable_timers SET status = 'fired', updated_at = ? WHERE id = ? AND status = 'claimed'`).run(ts, id)
        : this.db
            .prepare(`UPDATE durable_timers SET status = 'fired', updated_at = ? WHERE id = ? AND status = 'claimed' AND generation = ?`)
            .run(ts, id, expectedGen);
    if (Number(res.changes) !== 1) return;
    const row = this.db.prepare('SELECT * FROM durable_timers WHERE id = ?').get(id) as unknown as TimerRow | undefined;
    if (!row) return;
    const timer = toTimer(row);
    if (timer.conversationId && timer.kind !== 'model_cooldown') {
      this.log(timer.conversationId, timer.runId, 'timer_fired', { timerId: id, kind: timer.kind }, ts);
    }
  }

  claimTimer(timerId: string, now = this.now(), dueBy = now): DurableTimerRecord | undefined {
    let claimed: DurableTimerRecord | undefined;
    transaction(this.db, () => {
      const res = this.db
        .prepare(
          `UPDATE durable_timers SET status = 'claimed', generation = generation + 1, updated_at = ? WHERE id = ? AND status = 'pending' AND wake_at <= ?`,
        )
        .run(now, timerId, Math.max(now, dueBy));
      if (Number(res.changes) !== 1) return;
      const row = this.db.prepare('SELECT * FROM durable_timers WHERE id = ?').get(timerId) as unknown as TimerRow;
      claimed = toTimer(row);
    });
    return claimed;
  }

  /** Claims whose handler is done, nothing having taken them over (no run's record, no new time): fired now. */
  fireClaims(timerIds: readonly TimerClaimToken[]): void {
    if (!timerIds.length) return;
    const ts = this.now();
    transaction(this.db, () => {
      for (const token of timerIds) this.fireClaimedTimer(token, undefined, ts);
    });
  }

  /**
   * At Harness Relay's start, before anything is due: every claim the last run of it left, which nothing took over,
   * pending again (`releasedTimerStatus()`), to fire once more; how many.
   */
  releaseClaims(): number {
    const ts = this.now();
    const res = this.db.prepare(`UPDATE durable_timers SET status = 'pending', updated_at = ? WHERE status = 'claimed'`).run(ts);
    return Number(res.changes);
  }

  /** The timer of this key still to act on (`LIVE`), if any. */
  timerByKey(dedupeKey: string): DurableTimerRecord | undefined {
    const row = this.db.prepare(`SELECT * FROM durable_timers WHERE dedupe_key = ? AND ${LIVE}`).get(dedupeKey) as unknown as
      TimerRow | undefined;
    return row ? toTimer(row) : undefined;
  }

  /** Cancels the timer of this key still to act on (`LIVE`, logged); whether there was one. */
  cancelTimer(dedupeKey: string): boolean {
    const ts = this.now();
    let done = false;
    transaction(this.db, () => {
      const row = this.db.prepare(`SELECT * FROM durable_timers WHERE dedupe_key = ? AND ${LIVE}`).get(dedupeKey) as unknown as
        TimerRow | undefined;
      if (!row) return;
      this.db.prepare(`UPDATE durable_timers SET status = 'cancelled', updated_at = ? WHERE id = ?`).run(ts, row.id);
      if (row.conversation_id)
        this.log(row.conversation_id, row.run_id ?? undefined, 'timer_cancelled', { timerId: row.id, kind: row.kind }, ts);
      done = true;
    });
    return done;
  }

  /** Cancels the conversation's timers still to act on (`LIVE`) of these kinds (all kinds when none are named); how many. */
  cancelTimers(conversationId: string, kinds?: readonly DurableTimerKind[]): number {
    const ts = this.now();
    let n = 0;
    transaction(this.db, () => {
      const rows = this.db
        .prepare(`SELECT * FROM durable_timers WHERE conversation_id = ? AND ${LIVE}`)
        .all(conversationId) as unknown as TimerRow[];
      for (const r of rows) {
        if (kinds?.length && !kinds.includes(r.kind as DurableTimerKind)) continue;
        this.db.prepare(`UPDATE durable_timers SET status = 'cancelled', updated_at = ? WHERE id = ?`).run(ts, r.id);
        this.log(conversationId, r.run_id ?? undefined, 'timer_cancelled', { timerId: r.id, kind: r.kind }, ts);
        n++;
      }
    });
    return n;
  }

  /**
   * The replies whose member takes its turn again once a usage limit resets, and when (`usage_reset`): what a chat's
   * replies say of it is read from these timers alone, never kept with the replies (`Store.load()`).
   */
  limitRetries(conversationId: string): Map<string, number> {
    const out = new Map<string, number>();
    for (const t of this.liveTimers(conversationId)) {
      if (t.kind === 'usage_reset' && typeof t.payload.messageId === 'string') out.set(t.payload.messageId, limitRetryTime(t));
    }
    return out;
  }

  /**
   * Whether the run put off a member's turn until a usage limit resets (a `usage_reset` timer naming it in its payload),
   * whatever became of that timer since: waiting, taken, or cancelled.
   */
  putOffBy(conversationId: string, runId: string): boolean {
    const rows = this.db
      .prepare(`SELECT payload FROM durable_timers WHERE conversation_id = ? AND kind = 'usage_reset'`)
      .all(conversationId) as unknown as { payload: string }[];
    return rows.some((r) => parseJson<{ runId?: unknown }>(r.payload, {}).runId === runId);
  }

  /** The conversation's timers still to act on (`LIVE`: waiting, or claimed now), the earliest first. */
  liveTimers(conversationId: string): DurableTimerRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM durable_timers WHERE conversation_id = ? AND ${LIVE} ORDER BY wake_at ASC, rowid ASC`)
      .all(conversationId) as unknown as TimerRow[];
    return rows.map(toTimer);
  }

  /** A model (on an account) a turn gave up on: later turns pass it over until `until`, across restarts too. */
  setCooldown(key: string, until: number, kind: RunErrorKind): void {
    this.scheduleTimer({ kind: 'model_cooldown', wakeAt: until, dedupeKey: `cooldown:${key}`, payload: { key, kind } });
  }

  /** A model (on an account) is no longer passed over (the usage limit it was passed over for has reset). */
  clearCooldown(key: string): void {
    this.cancelTimer(`cooldown:${key}`);
  }

  /** The cooldown of a model (on an account), while it lasts. */
  cooldown(key: string, now = this.now()): { until: number; kind: RunErrorKind } | undefined {
    const row = this.db
      .prepare(`SELECT * FROM durable_timers WHERE dedupe_key = ? AND kind = 'model_cooldown' AND ${LIVE} AND wake_at > ?`)
      .get(`cooldown:${key}`, now) as unknown as TimerRow | undefined;
    if (!row) return undefined;
    const kind = parseJson<{ kind?: RunErrorKind }>(row.payload, {}).kind ?? 'other';
    return { until: row.wake_at, kind };
  }

  /** The models (on their accounts) still passed over at `now`. */
  cooldownKeys(now = this.now()): string[] {
    const rows = this.db
      .prepare(`SELECT payload FROM durable_timers WHERE kind = 'model_cooldown' AND ${LIVE} AND wake_at > ?`)
      .all(now) as unknown as { payload: string }[];
    return rows.flatMap((r) => {
      const key = parseJson<{ key?: unknown }>(r.payload, {}).key;
      return typeof key === 'string' ? [key] : [];
    });
  }

  // Signals ---------------------------------------------------------------------------------------

  /**
   * Records a signal before it is acted on. With `idempotencyKey`, one signal for that key, ever: the same key again
   * is the same signal (`duplicate`), to be acted on no more.
   */
  recordSignal(opts: {
    conversationId: string;
    kind: DurableSignalKind;
    idempotencyKey?: string;
    payload?: Record<string, unknown>;
    /** Its tries, the first included, kept with it: an automation's from `eventSignalAttempts()`, as it arrives. */
    maxAttempts: number;
  }): { signal: DurableSignalRecord; duplicate: boolean } {
    const ts = this.now();
    let out!: { signal: DurableSignalRecord; duplicate: boolean };
    transaction(this.db, () => {
      if (opts.idempotencyKey) {
        const existing = this.db.prepare('SELECT * FROM durable_signals WHERE idempotency_key = ?').get(opts.idempotencyKey) as unknown as
          SignalRow | undefined;
        if (existing) {
          out = { signal: toSignal(existing), duplicate: true };
          return;
        }
      }
      out = { signal: this.insertSignal(opts, ts), duplicate: false };
    });
    return out;
  }

  private insertSignal(
    opts: {
      conversationId: string;
      kind: DurableSignalKind;
      idempotencyKey?: string;
      payload?: Record<string, unknown>;
      maxAttempts: number;
    },
    ts: number,
  ): DurableSignalRecord {
    const signal: DurableSignalRecord = {
      id: randomUUID(),
      conversationId: opts.conversationId,
      kind: opts.kind,
      ...(opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
      payload: opts.payload ?? {},
      status: 'pending',
      attempts: 0,
      maxAttempts: Math.max(1, Math.floor(opts.maxAttempts)),
      createdAt: ts,
      updatedAt: ts,
    };
    this.db
      .prepare(
        `INSERT INTO durable_signals (id, conversation_id, kind, idempotency_key, payload, status, attempts, max_attempts, run_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, NULL, ?, ?)`,
      )
      .run(
        signal.id,
        signal.conversationId,
        signal.kind,
        nul(opts.idempotencyKey),
        JSON.stringify(signal.payload),
        signal.maxAttempts,
        ts,
        ts,
      );
    this.log(signal.conversationId, undefined, 'signal_received', { signalId: signal.id, kind: signal.kind }, ts);
    return signal;
  }

  getSignal(signalId: string): DurableSignalRecord | undefined {
    const row = this.db.prepare('SELECT * FROM durable_signals WHERE id = ?').get(signalId) as unknown as SignalRow | undefined;
    return row ? toSignal(row) : undefined;
  }

  /**
   * The run `runId` started for the signal (one more try counted), which settles it as it ends; undefined when it may
   * not be delivered (`signalDisposition()`).
   */
  deliverSignal(signalId: string, runId: string): DurableSignalRecord | undefined {
    const ts = this.now();
    return transaction(this.db, () => this.deliverInner(signalId, runId, ts));
  }

  /** `deliverSignal()`'s writes, inside a transaction of the caller's: its retry timer, claimed to send it, is fired. */
  private deliverInner(signalId: string, runId: string, ts: number): DurableSignalRecord | undefined {
    const cur = this.getSignal(signalId);
    if (!cur || cur.status === 'delivered') return cur?.status === 'delivered' ? cur : undefined;
    if (signalDisposition({ status: cur.status, attempts: cur.attempts, maxAttempts: cur.maxAttempts, failed: false }) !== 'deliver') {
      return undefined;
    }
    const attempts = cur.attempts + 1;
    this.db
      .prepare(`UPDATE durable_signals SET status = 'delivered', attempts = ?, run_id = ?, updated_at = ? WHERE id = ?`)
      .run(attempts, runId, ts, signalId);
    const retryRow = this.db
      .prepare(`SELECT id FROM durable_timers WHERE dedupe_key = ? AND status = 'claimed'`)
      .get(`signal-retry:${signalId}`) as { id: string } | undefined;
    if (retryRow) this.fireClaimedTimer(retryRow.id, runId, ts);
    this.log(cur.conversationId, runId, 'signal_delivered', { signalId, kind: cur.kind, attempts }, ts);
    return { ...cur, status: 'delivered', attempts, runId, updatedAt: ts };
  }

  /** The run ended: a signal still delivered to it is settled (`completed`), what it carried cleared. */
  private settleRunSignals(runId: string, ts: number): void {
    const rows = this.db
      .prepare(`SELECT id, conversation_id, kind FROM durable_signals WHERE run_id = ? AND status = 'delivered'`)
      .all(runId) as unknown as Pick<SignalRow, 'id' | 'conversation_id' | 'kind'>[];
    for (const r of rows) {
      this.db.prepare(`UPDATE durable_signals SET status = 'completed', payload = '{}', updated_at = ? WHERE id = ?`).run(ts, r.id);
      this.log(r.conversation_id, runId, 'signal_completed', { signalId: r.id, kind: r.kind }, ts);
    }
  }

  /**
   * The conversation's automation was deleted (`Store.saveSchedule()`, inside its transaction): what its triggers found
   * and its webhook's calls that wait for a retry are settled, their timers cancelled, never sent to an automation made
   * there later. One delivered to a run is the run's to settle; tried again after it, it finds no automation
   * (`eventRefusal()`).
   */
  settleAutomationSignals(conversationId: string): void {
    const ts = this.now();
    const rows = this.db
      .prepare(
        `SELECT id, kind FROM durable_signals WHERE conversation_id = ? AND status = 'pending' AND kind IN ('event_trigger', 'webhook')`,
      )
      .all(conversationId) as unknown as Pick<SignalRow, 'id' | 'kind'>[];
    for (const r of rows) {
      this.db.prepare(`UPDATE durable_signals SET status = 'completed', payload = '{}', updated_at = ? WHERE id = ?`).run(ts, r.id);
      this.db
        .prepare(`UPDATE durable_timers SET status = 'cancelled', updated_at = ? WHERE dedupe_key = ? AND ${LIVE}`)
        .run(ts, `signal-retry:${r.id}`);
      this.log(conversationId, undefined, 'signal_completed', { signalId: r.id, kind: r.kind, reason: 'automation removed' }, ts);
    }
  }

  /** The signal's run ended well, or was stopped (the user saw it), or it is no longer to be acted on: settled. */
  completeSignal(signalId: string, runId?: string): boolean {
    const cur = this.getSignal(signalId);
    if (!cur || cur.status === 'completed' || cur.status === 'dead_letter') return false;
    const ts = this.now();
    transaction(this.db, () => {
      this.db.prepare(`UPDATE durable_signals SET status = 'completed', payload = '{}', updated_at = ? WHERE id = ?`).run(ts, signalId);
      this.db
        .prepare(`UPDATE durable_timers SET status = 'cancelled', updated_at = ? WHERE dedupe_key = ? AND ${LIVE}`)
        .run(ts, `signal-retry:${signalId}`);
      this.log(cur.conversationId, runId, 'signal_completed', { signalId, kind: cur.kind }, ts);
    });
    return true;
  }

  /**
   * A signal's try the user's Stop held back (`Orchestrator.retrySignal()`): not made, so not counted; its timer set
   * again for `wakeAt`, a look again that the run log does not repeat (`looksAgain()`).
   */
  deferSignal(signalId: string, wakeAt: number): void {
    const cur = this.getSignal(signalId);
    if (!cur || cur.status !== 'pending') return;
    this.scheduleTimer({
      kind: 'signal_retry',
      conversationId: cur.conversationId,
      dedupeKey: `signal-retry:${signalId}`,
      wakeAt,
      payload: { signalId, waits: true },
    });
  }

  /**
   * The signal's run failed, or could not start (a try too, counted now when no run took it): tried again after
   * `signalRetryDelayMs()` while tries are left (a `signal_retry` timer), else given up (`dead_letter`, what it carried
   * cleared). What `signalDisposition()` decided, and the timer. Called before the run's record ends, which would
   * settle it otherwise. Either the run that took it failed (`runId`), or no run did, for a `reason` logged with it: the
   * queue was full, the chat held it (busy, or the send skipped it), its run could not start, or a restart ended its run
   * before any turn of it began (`signalAtRestart()`). `retryFirstMs`: the wait before its first retry, as the
   * user's runtime limits have it now (`eventRetryMinutes`).
   */
  failSignal(
    signalId: string,
    opts: ({ runId: string; reason?: never } | { runId?: never; reason: 'queue full' | 'held' | 'not started' | 'restart' }) & {
      retryFirstMs: number;
      ts?: number;
    },
  ): { disposition: SignalDisposition; timer?: DurableTimerRecord } {
    const { runId, reason } = opts;
    const ts = opts.ts ?? this.now();
    const cur = this.getSignal(signalId);
    if (!cur) return { disposition: 'ignore' };
    const attempts = cur.status === 'delivered' ? cur.attempts : cur.attempts + 1;
    const disposition = signalDisposition({ status: cur.status, attempts, maxAttempts: cur.maxAttempts, failed: true });
    if (disposition === 'ignore') return { disposition };
    let timer: DurableTimerRecord | undefined;
    transaction(this.db, () => {
      const dead = disposition === 'dead_letter';
      const status: DurableSignalStatus = dead ? 'dead_letter' : 'pending';
      this.db
        .prepare(
          `UPDATE durable_signals SET status = ?, attempts = ?, payload = CASE WHEN ? THEN '{}' ELSE payload END, updated_at = ? WHERE id = ?`,
        )
        .run(status, attempts, dead ? 1 : 0, ts, signalId);
      this.log(
        cur.conversationId,
        runId,
        'signal_failed',
        { signalId, kind: cur.kind, attempts, disposition, ...(reason ? { reason } : {}) },
        ts,
      );
      if (disposition === 'retry') {
        timer = this.setTimer(
          {
            kind: 'signal_retry',
            conversationId: cur.conversationId,
            dedupeKey: `signal-retry:${signalId}`,
            wakeAt: ts + signalRetryDelayMs(attempts, opts.retryFirstMs),
            payload: { signalId },
          },
          ts,
        );
      }
    });
    return { disposition, ...(timer ? { timer } : {}) };
  }

  listSignals(conversationId: string, limit = 30): DurableSignalRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM durable_signals WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(conversationId, limit) as unknown as SignalRow[];
    return rows.map(toSignal);
  }

  // The run log -----------------------------------------------------------------------------------

  /** Logs what happened to a run (best effort: a log that cannot be written never fails the run). */
  appendEvent(conversationId: string, runId: string | undefined, kind: RunEventKind, detail?: Record<string, unknown>): void {
    try {
      transaction(this.db, () => this.log(conversationId, runId, kind, detail, this.now()));
    } catch (err) {
      console.warn('[durable] could not log a run event:', (err as Error).message);
    }
  }

  private log(
    conversationId: string,
    runId: string | undefined,
    kind: RunEventKind,
    detail: Record<string, unknown> | undefined,
    ts: number,
  ): void {
    // A run pruned meanwhile is not referenced (`run_events.run_id` would refuse it).
    const run = runId && this.db.prepare('SELECT 1 FROM durable_runs WHERE id = ?').get(runId) ? runId : undefined;
    this.db
      .prepare('INSERT INTO run_events (run_id, conversation_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(nul(run), conversationId, kind, nul(detail ? JSON.stringify(detail) : undefined), ts);
    // Kept short: the newest `maxEventsPerConversation` of the conversation.
    const edge = this.db
      .prepare('SELECT seq FROM run_events WHERE conversation_id = ? ORDER BY seq DESC LIMIT 1 OFFSET ?')
      .get(conversationId, DURABLE_LIMITS.maxEventsPerConversation) as { seq: number } | undefined;
    if (edge) this.db.prepare('DELETE FROM run_events WHERE conversation_id = ? AND seq <= ?').run(conversationId, edge.seq);
  }

  /** A run's log, oldest first: its newest `limit` entries, so that a long run's end is always among them. */
  runEvents(runId: string, limit = 200): RunEventRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM run_events WHERE run_id = ? ORDER BY seq DESC LIMIT ?')
      .all(runId, limit) as unknown as EventRow[];
    return rows.reverse().map(toEvent);
  }

  conversationEvents(conversationId: string, limit = 100): RunEventRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM run_events WHERE conversation_id = ? ORDER BY seq DESC LIMIT ?')
      .all(conversationId, limit) as unknown as EventRow[];
    return rows.reverse().map(toEvent);
  }

  conversationView(conversationId: string): DurableConversationView {
    const activeRun = this.activeRun(conversationId);
    return {
      conversationId,
      ...(activeRun ? { activeRun } : {}),
      recentRuns: this.listRuns(conversationId, 20),
      timers: this.liveTimers(conversationId),
      signals: this.listSignals(conversationId, 30).map(({ payload: _, ...view }) => view),
      events: this.conversationEvents(conversationId, 100),
    };
  }

  // Upkeep ----------------------------------------------------------------------------------------

  /**
   * Keeps the tables short (at each start, then every `pruneEveryMs`, `Scheduler`): the newest
   * `maxEndedRunsPerConversation` runs that are over for each conversation (their log entries with them), timers
   * fired or cancelled, models' cooldowns over, and signals settled, for `keptMs`. Settles what no run will: a signal
   * still delivered to a run that is over or gone (its chat deleted, a new chat's), and one recorded but never sent
   * nor waiting for a retry (`orphanSignalMs` old: what recorded it failed before sending it) is given up.
   */
  prune(now = this.now()): void {
    const before = now - DURABLE_LIMITS.keptMs;
    transaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE durable_signals SET status = 'completed', payload = '{}', updated_at = ?
            WHERE status = 'delivered'
              AND (run_id IS NULL OR NOT EXISTS (SELECT 1 FROM durable_runs r WHERE r.id = run_id AND r.status IN ('running', 'waiting_user')))`,
        )
        .run(now);
      this.db
        .prepare(
          `UPDATE durable_signals SET status = 'dead_letter', payload = '{}', updated_at = ?
            WHERE status = 'pending' AND updated_at < ?
              AND NOT EXISTS (SELECT 1 FROM durable_timers t WHERE t.dedupe_key = 'signal-retry:' || durable_signals.id AND t.${LIVE})`,
        )
        .run(now, now - DURABLE_LIMITS.orphanSignalMs);
      this.db.prepare(`DELETE FROM durable_timers WHERE kind = 'model_cooldown' AND ${LIVE} AND wake_at < ?`).run(before);
      this.db
        .prepare(
          `DELETE FROM durable_runs WHERE status IN ('completed', 'failed', 'aborted') AND id IN (
             SELECT id FROM (
               SELECT id, ROW_NUMBER() OVER (PARTITION BY conversation_id ORDER BY started_at DESC, rowid DESC) AS n
                 FROM durable_runs WHERE status IN ('completed', 'failed', 'aborted')
             ) WHERE n > ?
           )`,
        )
        .run(DURABLE_LIMITS.maxEndedRunsPerConversation);
      this.db.prepare(`DELETE FROM durable_timers WHERE status IN ('fired', 'cancelled') AND updated_at < ?`).run(before);
      this.db.prepare(`DELETE FROM durable_signals WHERE status IN ('completed', 'dead_letter') AND updated_at < ?`).run(before);
    });
  }
}

/** What holds a conversation while a run is set up there (`StartClaims`), with the user's Stop meanwhile. */
export interface StartClaim {
  /** The user stopped the chat while it was held. */
  stopped: boolean;
  /** The record of the run it holds the chat for, when there is one already: a carry-on's hold (`holdForCarryOn()`). */
  readonly runId?: string;
}

/**
 * The claims on each conversation while a run is set up there (`bend/durable.bend`'s `claim_stopped_by`): one for each
 * start and each carry-on's hold, from the moment it is decided until its owner lets go. A Stop marks the claims held
 * then, and only those (one made later starts unstopped); each owner reads its own, and its Stop goes with it, so a Stop
 * never reaches a later run. The chat counts as busy while any claim holds it.
 */
export class StartClaims {
  private readonly held = new Map<string, Set<StartClaim>>();
  private readonly waiters = new WeakMap<StartClaim, { done: Promise<void>; release: () => void }>();

  /** A new claim on `convId`, unstopped whatever Stop came before. */
  claim(convId: string, runId?: string): StartClaim {
    const claim: StartClaim = { stopped: false, ...(runId ? { runId } : {}) };
    let release!: () => void;
    const done = new Promise<void>((r) => (release = r));
    this.waiters.set(claim, { done, release });
    let set = this.held.get(convId);
    if (!set) this.held.set(convId, (set = new Set()));
    set.add(claim);
    return claim;
  }

  /** Lets go of a claim, its Stop with it. */
  unclaim(convId: string, claim: StartClaim): void {
    const set = this.held.get(convId);
    if (!set?.delete(claim)) return;
    if (!set.size) this.held.delete(convId);
    this.waiters.get(claim)?.release();
  }

  /**
   * The user's Stop: marks every claim on `convId` held now, and settles once every one of them has been let go
   * (`unclaim()`), so that Stop and ask this instead can wait until the stopped setup has wound down.
   */
  stop(convId: string): Promise<void> {
    const set = this.held.get(convId);
    if (!set?.size) return Promise.resolve();
    const pending: Promise<void>[] = [];
    for (const c of set) {
      c.stopped = true;
      const w = this.waiters.get(c);
      if (w) pending.push(w.done);
    }
    return Promise.all(pending).then(() => undefined);
  }

  /** Whether any claim currently held on `convId` has been marked stopped. */
  isStopped(convId: string): boolean {
    for (const c of this.held.get(convId) ?? []) if (c.stopped) return true;
    return false;
  }

  has(convId: string): boolean {
    return this.held.has(convId);
  }

  keys(): IterableIterator<string> {
    return this.held.keys();
  }

  get size(): number {
    return this.held.size;
  }

  /** The run records the claims hold chats for: Harness Relay stopping meanwhile stops them cleanly. */
  runIds(): string[] {
    return [...this.held.values()].flatMap((set) => [...set].flatMap((c) => (c.runId ? [c.runId] : [])));
  }
}
