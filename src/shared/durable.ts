/**
 * The rules of Harness Relay's durable runs (docs/proposals/durable-runs.md): what a run's record may become, what a
 * restart does with a run it cut off, when a timer fires, when a turn's CLI counts as hung, what becomes of a signal
 * whose run failed, and when a fresh session's history is cut down. Pure functions only, so that each is the same in
 * every caller: `bend/durable.bend` mirrors them, `LAWS.bend` states and `PROOF.bend` proves their laws, and
 * `test/bend-verify.test.ts` checks the two agree.
 */
import type { DurableRunPhase, DurableRunStatus, DurableSignalStatus, DurableTimerStatus, RunErrorKind } from './types';

export const DURABLE_LIMITS = {
  /** The run log's entries kept for each conversation (`run_events`), the newest. */
  maxEventsPerConversation: 500,
  /** The runs that are over kept for each conversation (`durable_runs`), the newest. */
  maxEndedRunsPerConversation: 50,
  /** How long a fired or cancelled timer, and a signal that is settled, are kept. */
  keptMs: 30 * 24 * 60 * 60_000,
  /** The longest a run sleeps for a plan's usage limit to reset (a weekly limit). */
  maxUsageSleepMs: 7 * 24 * 60 * 60_000,
  /** After the reset, so that the provider's window has surely turned. */
  usageResetBufferMs: 60_000,
  /** An automation's run that waits for the user: reminded once after this long. */
  pauseReminderMs: 4 * 60 * 60_000,
  /** The tries of an event trigger's or a webhook's signal whose run failed, the first included. */
  signalMaxAttempts: 3,
  /** The waits before a signal's second and third tries. */
  signalRetryDelaysMs: [2 * 60_000, 10 * 60_000] as readonly number[],
  /** A job's end waiting in a held conversation's queue: looked at again this often, so many times. */
  queueRetryMs: 30_000,
  queueRetries: 60,
  /** A fresh session's history cut down: at least so many of the newest messages go as they are. */
  continueAsNewKeepRecent: 8,
} as const;

/** A run that is over: its record never changes again. */
export function isTerminalRunStatus(status: DurableRunStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'aborted';
}

/**
 * Whether a run's record may go from `from` to `to`. A run over stays over. A run taking turns may wait for the user,
 * sleep, or end; one waiting for the user goes on (the answer) or ends (another run replaced it, or a restart found
 * nothing to carry on); one asleep wakes, or ends without waking.
 */
export function canTransitionRunStatus(from: DurableRunStatus, to: DurableRunStatus): boolean {
  if (isTerminalRunStatus(from)) return false;
  if (from === to) return true;
  switch (from) {
    case 'running':
      return true;
    case 'waiting_user':
      return to === 'running' || to === 'completed' || to === 'aborted';
    case 'sleeping':
      return to === 'running' || to === 'failed' || to === 'aborted';
    default:
      return false;
  }
}

/** Whether a run's phase may go from `from` to `to`: nothing after `done`, and the team is designed only first. */
export function canAdvancePhase(from: DurableRunPhase, to: DurableRunPhase): boolean {
  if (from === 'done') return false;
  if (from === to) return true;
  return to !== 'planning';
}

/**
 * What a restart does with a run it cut off (`Orchestrator.resumeInterrupted()`), whatever started it:
 * - `settle`: nothing to carry on, or the conversation was taken for something else meanwhile: the run is over;
 * - `wait_user`: a member asked the user: the answer carries it on, never Harness Relay by itself;
 * - `retry_tracked`: a tracking schedule's run: its schedule tries it again, its own tries counted (`retryTracked()`);
 * - `resume_session` / `resume_fresh`: the team's turns carry on, the members cut off in their sessions after a
 *   shutdown, in fresh ones after a crash (one of their CLIs may still be running);
 * - `hand_back`: turns were left, but it carried on `limit` times in a row already: a note says to Continue;
 * - `answer`, `auto_fix`, `drain_queue`: the step its end was about to take (the team just designed answers, a team
 *   checks fix starts, the messages that waited go), while restarts are left, as for turns.
 */
export type RecoveryStep =
  'settle' | 'wait_user' | 'retry_tracked' | 'resume_session' | 'resume_fresh' | 'hand_back' | 'answer' | 'auto_fix' | 'drain_queue';

/** The step a run's end was about to take when Harness Relay stopped. */
export type PendingStep = 'answer' | 'auto_fix' | 'drain_queue';

export interface RecoveryInput {
  /** The conversation is running, or reserved by a request, or a command holds its folder. */
  busy: boolean;
  /** A member asked the user (`Conversation.pause`). */
  waitingUser: boolean;
  /** A tracking schedule's run that the schedule still counts on (`DurableCheckpoint.tracking.retries`). */
  tracked: boolean;
  /** Turns left to take, in the mode the conversation is still in (`restartSchedule()`). */
  turnsLeft: boolean;
  /** The step its end was about to take, when its turns were over. */
  next?: PendingStep;
  /** `stoppedCleanly()` ran: no CLI of the run is left running. */
  clean: boolean;
  /** Times in a row this run already carried on after a restart. */
  resumes: number;
  /** `ServerLimits.restartResumes` (0: never by itself). */
  limit: number;
}

/** Whether a run cut off when Harness Relay stopped carries on by itself: while restarts are left. */
export function resumesAfterRestart(resumes: number, limit: number): boolean {
  return resumes < limit;
}

export function recoveryStep(i: RecoveryInput): RecoveryStep {
  if (i.busy) return 'settle';
  if (i.waitingUser) return 'wait_user';
  if (i.tracked) return 'retry_tracked';
  const under = resumesAfterRestart(i.resumes, i.limit);
  if (i.turnsLeft) return !under ? 'hand_back' : i.clean ? 'resume_session' : 'resume_fresh';
  if (i.next && under) return i.next;
  return 'settle';
}

/** Whether a timer fires at `now`: once, never before its time, never once cancelled. */
export function timerIsDue(status: DurableTimerStatus, wakeAt: number, now: number): boolean {
  return status === 'pending' && wakeAt <= now;
}

export interface UsageResetSleepInput {
  kind: RunErrorKind;
  /** The user's Stop, or Harness Relay stopping. */
  aborted: boolean;
  /** When the account's exhausted usage window resets (epoch ms), as its CLI reported it. */
  resetsAt?: number;
  now: number;
  maxSleepMs?: number;
  bufferMs?: number;
}

/**
 * When a run whose turn ran out of retries and models on a plan's usage limit wakes: just after the limit resets.
 * None (it fails as before) for another kind of error, a stopped run, an unknown or past reset, or one too far off.
 */
export function usageResetWakeAt(i: UsageResetSleepInput): number | undefined {
  if (i.aborted || i.kind !== 'usage-limit') return undefined;
  if (i.resetsAt === undefined || !Number.isFinite(i.resetsAt)) return undefined;
  const delta = i.resetsAt - i.now;
  if (delta <= 0 || delta > (i.maxSleepMs ?? DURABLE_LIMITS.maxUsageSleepMs)) return undefined;
  return i.resetsAt + (i.bufferMs ?? DURABLE_LIMITS.usageResetBufferMs);
}

export interface HeartbeatCheckInput {
  /** The silence allowed, in ms; 0: never. */
  heartbeatMs: number;
  /** Since the CLI's last event (or the attempt's start). */
  elapsedMs: number;
  /** An approval or a browser hand-over waits for the user. */
  waitingUser: boolean;
  /** The CLI's tool calls under way: a command runs as long as it runs, telling nothing meanwhile. */
  activeTools: number;
}

/**
 * Whether a turn's CLI counts as hung: silent for the whole time allowed while no tool call of its is under way and
 * nobody is waited for. Then the attempt is stopped and tried again, as a lost connection is (`turnRecovery.ts`).
 */
export function heartbeatExpired(i: HeartbeatCheckInput): boolean {
  if (i.heartbeatMs <= 0 || i.waitingUser || i.activeTools > 0) return false;
  return i.elapsedMs >= i.heartbeatMs;
}

/** What becomes of a signal whose run failed, or that is looked at again. */
export type SignalDisposition = 'deliver' | 'retry' | 'dead_letter' | 'ignore';

export interface SignalDispositionInput {
  status: DurableSignalStatus;
  /** Its runs started so far. */
  attempts: number;
  maxAttempts: number;
  /** Deciding after its run failed (else: whether it may be delivered now). */
  failed: boolean;
}

/**
 * A settled signal is never acted on again; one whose run failed is tried again while tries are left, else it is
 * given up (`dead_letter`, with a note); one not settled is delivered while tries are left.
 */
export function signalDisposition(i: SignalDispositionInput): SignalDisposition {
  if (i.status === 'completed' || i.status === 'dead_letter') return 'ignore';
  const left = i.attempts < i.maxAttempts;
  if (i.failed) return left ? 'retry' : 'dead_letter';
  return left ? 'deliver' : 'dead_letter';
}

/** The wait before a signal's next try, after its `attempt`th (1-based) failed. */
export function signalRetryDelayMs(attempt: number): number {
  const delays = DURABLE_LIMITS.signalRetryDelaysMs;
  return delays[Math.min(Math.max(attempt, 1), delays.length) - 1]!;
}

/** Whether a fresh session's history is cut down: only a fresh one, only past the limit, never with the limit off. */
export function shouldContinueAsNew(fresh: boolean, rawChars: number, maxChars: number): boolean {
  return fresh && maxChars > 0 && rawChars > maxChars;
}
