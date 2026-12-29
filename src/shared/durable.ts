/**
 * The rules of Harness Relay's durable runs (docs/proposals/durable-runs.md): what a run's record may become, what a
 * restart does with a run it cut off, when a timer fires, when a turn's CLI counts as hung, what becomes of a signal
 * whose run failed, and when a fresh session's history is cut down. Pure functions only, so that each is the same in
 * every caller: `bend/durable.bend` mirrors them, `LAWS.bend` states and `PROOF.bend` proves their laws, and
 * `test/bend-verify.test.ts` checks the two agree.
 */
import type {
  AgentSessionState,
  DurableDesign,
  DurableRunPhase,
  DurableRunStatus,
  DurableSignalStatus,
  DurableTimerStatus,
  RunErrorKind,
  ServerLimits,
} from './types';

/**
 * Guaranteed resilience floor when a conversation enables `ConversationSettings.autoResume` in Team
 * settings: raises its consecutive restart auto-resume limit (while staying strictly bounded against
 * crash loops) and ensures transient retries and model/account fallback stay active even if global
 * runtime limits are lowered or 0.
 */
export const TEAM_AUTO_RESUME_LIMITS = {
  restartResumes: 10,
  turnRetries: 2,
  modelSwitches: 2,
} as const;

export const DURABLE_LIMITS = {
  /** The run log's entries kept for each conversation (`run_events`), the newest. */
  maxEventsPerConversation: 500,
  /** The runs that are over kept for each conversation (`durable_runs`), the newest. */
  maxEndedRunsPerConversation: 50,
  /** How long a fired or cancelled timer, a model's cooldown over, and a signal that is settled, are kept. */
  keptMs: 30 * 24 * 60 * 60_000,
  /** How often the tables are kept short while the server runs (`DurableRunStore.prune()`), besides at each start. */
  pruneEveryMs: 60 * 60_000,
  /** A signal recorded but neither sent nor waiting for a retry this long: what recorded it failed; it is given up. */
  orphanSignalMs: 60 * 60_000,
  /** The longest a member's turn is put off for its plan's usage limit to reset (a weekly limit). */
  maxUsageWaitMs: 7 * 24 * 60 * 60_000,
  /** After the reset, so that the provider's window has surely turned. */
  usageResetBufferMs: 60_000,
  /**
   * A signal's later retries wait this many times as long as its first (`ServerLimits.eventRetryMinutes`). How many
   * times it is sent again, and when an automation waiting for the user reminds them, are runtime limits too
   * (`eventRetries`, `pauseReminderHours`), changed in Settings.
   */
  signalRetryGrowth: 5,
  /**
   * A wake that finds its conversation held (a job's end waiting in its queue, a member's turn taken again after a
   * usage limit): looked at again this often, so many times.
   */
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
 * or end; one waiting for the user goes on (the answer) or ends (another run replaced it, or a restart found nothing
 * to carry on).
 */
export function canTransitionRunStatus(from: DurableRunStatus, to: DurableRunStatus): boolean {
  if (isTerminalRunStatus(from)) return false;
  if (from === to) return true;
  switch (from) {
    case 'running':
      return true;
    case 'waiting_user':
      return to === 'running' || to === 'completed' || to === 'aborted';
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
 * - `stopped`: the user stopped this run (`DurableCheckpoint.stopped`): it is over as a run they stopped is, nothing of
 *   it carried on or taken (no turn, no step its end was about to take, no retry of its schedule's time); what waits
 *   then goes as the user's Stop says (`stopGate()`: held while it holds, else as anywhere the chat comes free);
 * - `retry_tracked`: a tracking schedule's run: its schedule tries it again, its own tries counted (`retryTracked()`);
 * - `resume_session` / `resume_fresh`: the team's turns carry on, the members cut off in their sessions after a
 *   shutdown, in fresh ones after a crash (one of their CLIs may still be running);
 * - `hand_back`: turns were left, or the phase/step it was in, but it carried on `limit` times in a row
 *   already (each step a restart takes counts, `DurableRunStore.takeRecoveryStep()` / `carryOn()`): a note says so,
 *   and what waits waits for the user;
 * - `answer`, `auto_fix`, `drain_queue`: the step its end was about to take (the team just designed answers, a team
 *   checks fix starts, the messages that waited go), while restarts are left, as for turns;
 * - `resume_planning`, `resume_checks`, `resume_lead_review`: an interrupted team design (message, automation, skills,
 *   or confirmed-team check), team checks run, or lead review, carried on automatically while restarts are left.
 */
export type RecoveryStep =
  | 'settle'
  | 'wait_user'
  | 'stopped'
  | 'retry_tracked'
  | 'resume_session'
  | 'resume_fresh'
  | 'hand_back'
  | 'answer'
  | 'auto_fix'
  | 'drain_queue'
  | 'resume_planning'
  | 'resume_checks'
  | 'resume_lead_review';

/** The step or non-turn phase a run was about to take / was executing when Harness Relay stopped. */
export type PendingStep = 'answer' | 'auto_fix' | 'drain_queue' | 'resume_planning' | 'resume_checks' | 'resume_lead_review';

export interface RecoveryInput {
  /** The conversation is running, or reserved by a request, or a command holds its folder. */
  busy: boolean;
  /** A member asked the user (`Conversation.pause`). */
  waitingUser: boolean;
  /**
   * The user stopped this run, as its own record says (`DurableCheckpoint.stopped`): Harness Relay stopped (or crashed)
   * before it wound down, so its record was left `running`.
   */
  stopped: boolean;
  /** A tracking schedule's run that the schedule still counts on (`DurableCheckpoint.tracking.retries`). */
  tracked: boolean;
  /** Turns left to take, in the mode the conversation is still in (`restartSchedule()`). */
  turnsLeft: boolean;
  /** The step its end was about to take, or the resumable phase it was interrupted in, when no turns are left. */
  next?: PendingStep;
  /** `stoppedCleanly()` ran: no CLI of the run is left running. */
  clean: boolean;
  /** Times in a row this run already carried on after a restart. */
  resumes: number;
  /** Effective consecutive restart limit (`effectiveRestartLimit(ServerLimits.restartResumes, conv.settings.autoResume)`). */
  limit: number;
}

/**
 * Effective consecutive restart auto-resume limit for a conversation (`effective_restart_limit` in `bend/durable.bend`):
 * follows the global `ServerLimits.restartResumes` by default, and when the team has `autoResume` enabled in Team
 * settings, raises it to at least `TEAM_AUTO_RESUME_LIMITS.restartResumes` (always finite and bounded).
 */
export function effectiveRestartLimit(globalLimit: number, teamAutoResume?: boolean): number {
  const base = Math.max(0, Math.floor(globalLimit));
  return teamAutoResume ? Math.max(base, TEAM_AUTO_RESUME_LIMITS.restartResumes) : base;
}

/**
 * Effective transient-failure retry & model-switch limits for a conversation: follows the global runtime limits by
 * default, and when the team has `autoResume` enabled, ensures at least `TEAM_AUTO_RESUME_LIMITS` retries and switches.
 */
export function effectiveRetryLimits(
  limits: Pick<ServerLimits, 'turnRetries' | 'modelSwitches'>,
  teamAutoResume?: boolean,
): { turnRetries: number; modelSwitches: number } {
  const turnRetries = Math.max(0, Math.floor(limits.turnRetries));
  const modelSwitches = Math.max(0, Math.floor(limits.modelSwitches));
  if (!teamAutoResume) return { turnRetries, modelSwitches };
  return {
    turnRetries: Math.max(turnRetries, TEAM_AUTO_RESUME_LIMITS.turnRetries),
    modelSwitches: Math.max(modelSwitches, TEAM_AUTO_RESUME_LIMITS.modelSwitches),
  };
}

/** Whether a run cut off when Harness Relay stopped carries on by itself: while restarts are left. */
export function resumesAfterRestart(resumes: number, limit: number): boolean {
  return resumes < limit;
}

/**
 * The restarts a run carried on, once one more did (`DurableRunStore.carryOn()` for its turns/phases, `takeRecoveryStep()`
 * for the step its end was about to take): `recoveryStep()` bounds them by the limit, so a start that never gets past it
 * (a crash each time) ends there, handed back.
 */
export function resumesAfterStep(resumes: number): number {
  return resumes + 1;
}

export function recoveryStep(i: RecoveryInput): RecoveryStep {
  if (i.busy) return 'settle';
  if (i.waitingUser) return 'wait_user';
  if (i.stopped) return 'stopped';
  if (i.tracked) return 'retry_tracked';
  const under = resumesAfterRestart(i.resumes, i.limit);
  if (i.turnsLeft) return !under ? 'hand_back' : i.clean ? 'resume_session' : 'resume_fresh';
  if (i.next) return under ? i.next : 'hand_back';
  return 'settle';
}

/**
 * Whether a run a restart cut off waits for the user (`recoveryStep()`'s `waitingUser`): the chat waits for an answer,
 * unless the run was answering one of several members that wait (`RunResume.answersOne`) and has turns left, which it
 * carries on, the chat waiting for the others meanwhile as it did before the stop.
 */
export function waitsAtRestart(i: { chatPaused: boolean; answersOne: boolean; turnsLeft: boolean }): boolean {
  return i.chatPaused && !(i.answersOne && i.turnsLeft);
}

/**
 * What a restart that ends a run (`settle`) does with the signal that started it, still delivered to it: tried again
 * (`retry`) when no turn of the run began (`DurableCheckpoint.began`), it handed nothing over, and the run is in the
 * signal's own chat, since nothing acted on it yet (a stop while its team was designed) and it would go there again;
 * else settled with the run (`settle`): one that acted on it, or one in a chat its automation opened for that time (a
 * new chat each time), where sending it again would open another and leave this one unanswered (its note says what to
 * press).
 */
export function signalAtRestart(i: { began: boolean; handedOver: boolean; ownChat: boolean }): 'retry' | 'settle' {
  return !i.began && !i.handedOver && i.ownChat ? 'retry' : 'settle';
}

/**
 * Whether a run takes the messages that wait for the team (the queue, before each turn: `deliverBefore()`) and those the
 * user sends while it runs (steered into its turns: `steerTargets()`): never one that answers a message of its own, a
 * fix of the team checks (`fixChecks`) or a member's turn taken again after a usage limit reset (`madeUp`), whose
 * reply would otherwise answer what was meant for the whole team; what waits goes to the team once it ends.
 */
export function takesWaitingMessages(run: { fixChecks: boolean; madeUp: boolean }): boolean {
  return !run.fixChecks && !run.madeUp;
}

/** What a run that designs (phase `planning`) designs (`DurableCheckpoint.design`), from what started it. */
export function designOf(i: { checkPlan: boolean; designSchedule: boolean; skillsDesign: boolean }): DurableDesign {
  if (i.checkPlan) return 'team_check';
  if (i.designSchedule) return i.skillsDesign ? 'skills' : 'automation';
  return 'message';
}

/**
 * What a run a restart cut off was doing in a phase that does not carry on by itself, for its note to say what to press
 * (`cutOffAtRestart()`): in `planning`, what it designed (`DurableCheckpoint.design`; a record from before it was kept
 * designed the team for a message); else the team checks, or the lead's review. A design for an automation's skills in a
 * chat with no team (`hasTeam`: members, or skills its lead member runs alone, as the automation's settings count them)
 * is the automation's design: its settings offer the same button for it.
 */
export function cutOffKind(
  phase: 'planning' | 'checks' | 'lead_review',
  design: DurableDesign | undefined,
  hasTeam: boolean,
): DurableDesign | 'checks' | 'lead_review' {
  if (phase !== 'planning') return phase;
  return design === 'skills' && !hasTeam ? 'automation' : (design ?? 'message');
}

/**
 * Whether a claimed usage-limit make-up timer is still eligible to authorize a new run after async
 * setup (`Orchestrator.start()`). Mirrors `make_up_timer_still_claimed` in `bend/durable.bend`.
 */
export function makeUpTimerStillClaimed(status: DurableTimerStatus): boolean {
  return status === 'claimed';
}

/**
 * Whether a timer claim token's generation still matches the live timer row before firing it.
 * Mirrors `claim_matches_generation` in `bend/durable.bend`.
 */
export function claimMatchesGeneration(status: DurableTimerStatus, expectedGen: number, actualGen: number): boolean {
  return status === 'claimed' && expectedGen === actualGen;
}

/** Whether a timer fires at `now`: once, never before its time, never once claimed, fired or cancelled. */
export function timerIsDue(status: DurableTimerStatus, wakeAt: number, now: number): boolean {
  return status === 'pending' && wakeAt <= now;
}

/**
 * A timer at Harness Relay's start (`DurableRunStore.releaseClaims()`): one claimed when it stopped, which nothing
 * took over (no run's record holds its work, its handler never finished), is pending again, to fire once more; any
 * other stays as it is.
 */
export function releasedTimerStatus(status: DurableTimerStatus): DurableTimerStatus {
  return status === 'claimed' ? 'pending' : status;
}

/**
 * What a run not over becomes when another run of its conversation starts (`createRun()`, `carryOn()`): one waiting
 * for the user was answered or replaced (`completed`); one that handed over to the run starting ends as it ended
 * (`DurableCheckpoint.outcome`), never taken for cut off; any other was cut off (`aborted`).
 */
export function replacedRunStatus(status: 'running' | 'waiting_user', outcome?: 'completed' | 'failed' | 'aborted'): DurableRunStatus {
  if (status === 'waiting_user') return 'completed';
  return outcome ?? 'aborted';
}

export interface UsageResetWaitInput {
  kind: RunErrorKind;
  /** The user's Stop, or Harness Relay stopping. */
  aborted: boolean;
  /** The turn that failed is itself one taken again after a usage limit reset (a run of origin `usage_reset`). */
  madeUp: boolean;
  /** When the account's exhausted usage window resets (epoch ms), as its CLI reported it. */
  resetsAt?: number;
  now: number;
  maxWaitMs?: number;
  bufferMs?: number;
}

/**
 * When a member whose turn ran out of retries and models on a plan's usage limit takes it again by itself: just after
 * the limit resets. None (the turn failed, as any other) for another kind of error, a stopped run, an unknown or past
 * reset, one too far off, or a turn that was itself taken again after a reset: so a turn is put off once at most, and
 * a plan that keeps running out never wakes a member over and over.
 */
export function usageResetWakeAt(i: UsageResetWaitInput): number | undefined {
  if (i.aborted || i.madeUp || i.kind !== 'usage-limit') return undefined;
  if (i.resetsAt === undefined || !Number.isFinite(i.resetsAt)) return undefined;
  const delta = i.resetsAt - i.now;
  if (delta <= 0 || delta > (i.maxWaitMs ?? DURABLE_LIMITS.maxUsageWaitMs)) return undefined;
  return i.resetsAt + (i.bufferMs ?? DURABLE_LIMITS.usageResetBufferMs);
}

export interface MakeUpTurnInput {
  /**
   * The failed reply is still in the chat. (That it still waits is its timer's own: the user's Cancel, or a turn its
   * member took meanwhile, cancelled the timer, which then never fires.)
   */
  pending: boolean;
  /** Its member is still on the team. */
  member: boolean;
  /** Its member replied since (the user asked again, or another run gave it a turn): nothing to take again. */
  spokeSince: boolean;
  /** A run goes, something holds the conversation, a team waits for confirmation, or a member waits for the user. */
  held: boolean;
  /** Times it was already looked at again for a held conversation. */
  tries: number;
  maxTries: number;
}

/** What a member's turn put off until a usage limit reset does when its timer fires. */
export type MakeUpStep = 'take' | 'later' | 'give_up' | 'moot';

/**
 * A turn put off until a usage limit reset, at its time: taken (`take`) when it still stands and the conversation is
 * free; moot (`moot`, dropped without a word: the user's own doing, or the member's) when the reply is gone or no
 * longer marked, the member left or spoke since; else looked at again later (`later`) while tries are left, then
 * given up with a note (`give_up`).
 */
export function makeUpStep(i: MakeUpTurnInput): MakeUpStep {
  if (!i.pending || !i.member || i.spokeSince) return 'moot';
  if (!i.held) return 'take';
  return i.tries < i.maxTries ? 'later' : 'give_up';
}

/**
 * Whether an automation's run that waits for the user reminds them, once, when its reminder comes due: only while it
 * still waits, the automation is still on (an answer, or switching it off, ends the wait) and the reminder is on
 * (`ServerLimits.pauseReminderHours` above 0, read as it comes due: turning it off holds back one already set), and
 * then as a notification too, where the user's notification settings want what it needs.
 */
export function pauseReminderSends(i: { waitingUser: boolean; automationOn: boolean; reminderOn: boolean }): boolean {
  return i.waitingUser && i.automationOn && i.reminderOn;
}

/** The tries an automation's event or webhook call gets, the first included: one, and `eventRetries` more. */
export function eventSignalAttempts(eventRetries: number): number {
  return 1 + Math.max(0, Math.floor(eventRetries));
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

export interface SignalRunEndInput {
  /** The run threw, or every reply in it failed. */
  failed: boolean;
  /** The user's Stop. */
  stopped: boolean;
  /** A member asked the user: the answer carries the run on. */
  waitingUser: boolean;
  /** A turn of it that failed on a usage limit was put off until the limit resets: its `usage_reset` timer owns it. */
  turnPutOff: boolean;
}

/**
 * Whether the signal that started a run fails with it as the run ends (tried again, or given up: `signalDisposition()`):
 * only when the run failed by itself and nothing else carries its work on (the user's answer, a turn put off until a
 * usage limit resets), so that one failure has one owner; else it is settled with the run.
 */
export function signalFailsWithRun(i: SignalRunEndInput): boolean {
  return i.failed && !i.stopped && !i.waitingUser && !i.turnPutOff;
}

/**
 * Who a run's start, or a message put in the queue, comes from, for the user's Stop (`Conversation.heldByStop`), told by
 * where it comes from (`stopActorOf()`):
 * - `user`: the user acting, as it reaches the server, with no Stop of theirs since: their message, a click that starts
 *   a run (Retry, Fix, Skip, a team confirmed, Start now, Read), Run once now;
 * - `relay`: everything else, which the Stop holds back as the chat waiting for the user's answer does: the messages
 *   that wait, an automation's time, event or webhook call, the step a restart takes, a retry, a turn put off until a
 *   usage limit reset, a job's end, a project's wake or planned first message, a fix the team checks start, the team a
 *   design made answering. An act of the user's that a Stop of theirs came after while it was on its way is no longer
 *   theirs either: it is refused (`Orchestrator.refuseOutdated()`), but for a card's answer, which is decided already
 *   and waits as Harness Relay's.
 */
export type StopActor = 'relay' | 'user';

/**
 * Who acts (`StopActor`): the user, by an act of theirs (`actStops`: how many times they had pressed the chat's Stop
 * when it reached the server) that no Stop came after (as many now, `stopsNow`); Harness Relay for anything else, that
 * act included once a Stop came after it, which outdates it: what they did before pressing Stop is called off (refused
 * where it lands, `Orchestrator.refuseOutdated()`).
 */
export function stopActorOf(actStops: number | undefined, stopsNow: number): StopActor {
  return actStops !== undefined && actStops === stopsNow ? 'user' : 'relay';
}

/**
 * The user's Stop, one decision wherever a run would start (`Orchestrator.start()`), a message joins the queue
 * (`enqueue()`) or an automation's message goes (`trySendScheduled()`): while it holds the chat, only the user acting
 * starts anything (`starts`), and that ends the hold (`held`); everything else waits for them.
 */
export function stopGate(held: boolean, by: StopActor): { starts: boolean; held: boolean } {
  const goesOn = by === 'user';
  return { starts: !held || goesOn, held: held && !goesOn };
}

/** What changes the user's Stop hold: their Stop (`stop`), or a start or a message put in the queue by a `StopActor`. */
export type StopHoldEvent = 'stop' | StopActor;

/** The Stop hold after `event`: set by the user's Stop, ended only as `stopGate()` says. */
export function stopHoldAfter(held: boolean, event: StopHoldEvent): boolean {
  return event === 'stop' || stopGate(held, event).held;
}

/** What holds a chat for the user (`Orchestrator.userHolds()`). */
export interface UserHolds {
  /** The user pressed Stop and has not gone on since (`Conversation.heldByStop`, `stopHoldAfter()`). */
  stopped: boolean;
  /** An agent asked the user something (`Conversation.pause`). */
  pause: boolean;
  /** A team design waits for the user to confirm it. */
  plan: boolean;
  /** The latest team design failed. */
  designFailed: boolean;
  /** Team checks did not pass: the user decides (Send, Skip or Fix). */
  checks: boolean;
  /** Harness Relay handed the chat back at one of its limits. */
  handedBack: boolean;
}

/**
 * Whether the chat is held for the user (any of `UserHolds`): wherever it comes free, Harness Relay starts nothing there
 * by itself (the messages that wait, a job's end, a turn put off until a usage limit reset), and what it would start
 * waits for them.
 */
export function heldForUser(h: UserHolds): boolean {
  return h.stopped || h.pause || h.plan || h.designFailed || h.checks || h.handedBack;
}

/**
 * The wait before a signal's next try, after its `attempt`th (1-based) failed: `firstMs` after the first
 * (`ServerLimits.eventRetryMinutes`), `signalRetryGrowth` times as long after each later one.
 */
export function signalRetryDelayMs(attempt: number, firstMs: number): number {
  const first = Math.max(60_000, firstMs);
  return attempt <= 1 ? first : first * DURABLE_LIMITS.signalRetryGrowth;
}

/** What a member's session record names (`attemptSession()`, `bend/durable.bend`'s `attempt_record_session`). */
export type SessionRecordKind = 'none' | 'before' | 'begun' | 'aside';

/**
 * What a member's session record holds (`bend/durable.bend`'s `attempt_record_session` and `attempt_record_seen`): the
 * one decision of it, for a turn's running attempt (what a failure or a crash of it now would leave, saved whenever it
 * changes) and between its attempts. `before`, the session as the attempt found it (between attempts, the record as it
 * is); `sessionId`, the one its CLI tells now; `given`, what the attempt gave it; `steered`, the messages the user sent
 * into it that its CLI took; `said`, the member said or did something in this attempt; `aside`, the session a fresh
 * retry of the turn set aside, in the account the turn is in now; `own`, the reply the turn writes.
 *
 * - `before`: a session from before the attempt, under the id its CLI tells now, with what it held then (the attempt's
 *   messages offered again), or, once the member spoke in this attempt, with what it was given and steered into.
 * - `begun`: one the attempt began, once the member spoke there, with exactly what it was given and steered into; never
 *   with what came before, which it does not hold (resumed, it would be sent the whole chat again).
 * - `aside`: no session the member spoke in otherwise: the one a fresh retry set aside comes back, as it was.
 * - `none`: no session; the record holds what it held as the attempt began, and the next attempt or turn begins another.
 * - Every session the record names (all but `none`) holds the turn's own reply (`own`), a failed one too: the member's
 *   session is never sent it as news, while a fresh one reads it.
 *
 * So until the member says something, the record is what it was as the attempt began: a crash leaves it as it was.
 */
export function attemptSession(i: {
  before: Pick<AgentSessionState, 'sessionId' | 'seen'>;
  sessionId: string | undefined;
  given: readonly string[];
  steered: readonly string[];
  said: boolean;
  own?: string;
  aside?: Pick<AgentSessionState, 'sessionId' | 'seen'>;
}): Pick<AgentSessionState, 'sessionId' | 'seen'> & { kind: SessionRecordKind } {
  const spoke = () => [...i.given, ...i.steered.filter((id) => !i.given.includes(id))];
  const withOwn = (seen: readonly string[]) => (i.own && !seen.includes(i.own) ? [...seen, i.own] : [...seen]);
  if (i.before.sessionId)
    return { kind: 'before', sessionId: i.sessionId ?? i.before.sessionId, seen: withOwn(i.said ? spoke() : i.before.seen) };
  if (i.sessionId && i.said) return { kind: 'begun', sessionId: i.sessionId, seen: withOwn(spoke()) };
  if (i.aside?.sessionId) return { kind: 'aside', sessionId: i.aside.sessionId, seen: withOwn(i.aside.seen) };
  return { kind: 'none', seen: [...i.before.seen] };
}

/** Whether a fresh session's history is cut down: only a fresh one, only past the limit, never with the limit off. */
export function shouldContinueAsNew(fresh: boolean, rawChars: number, maxChars: number): boolean {
  return fresh && maxChars > 0 && rawChars > maxChars;
}

/**
 * How a turn prompt handles a provider's hard byte limit (`bend/durable.bend`'s `prompt_byte_action`):
 * - `pass`: the provider has no hard byte cap, or the prompt already fits within it;
 * - `compact_and_fit`: multiple messages exceed the provider's byte cap, so the orchestrator compacts older messages
 *   into `<carry_over_snapshot>` first (fresh or resumed, even with `freshHistoryMaxChars === 0`) and the adapter's
 *   tail-preserving fitter guards the final payload;
 * - `fit_tail`: a single oversized message (or non-chat prompt) exceeds the provider's byte cap, so the adapter's
 *   tail-preserving fitter omits earliest bytes while keeping the newest tail and turn cue intact.
 */
export type PromptByteAction = 'pass' | 'compact_and_fit' | 'fit_tail';

/** Whether the orchestrator compacts older `delta` messages by bytes for a provider's hard prompt byte limit. */
export function shouldCompactForProviderByteLimit(hasLimit: boolean, exceedsLimit: boolean, multipleMessages: boolean): boolean {
  return hasLimit && exceedsLimit && multipleMessages;
}

/** What Harness Relay does when a prompt meets a provider's hard byte cap (`bend/durable.bend`'s `prompt_byte_action`). */
export function promptByteAction(hasLimit: boolean, exceedsLimit: boolean, multipleMessages: boolean): PromptByteAction {
  if (!hasLimit || !exceedsLimit) return 'pass';
  return multipleMessages ? 'compact_and_fit' : 'fit_tail';
}

/** Whether a prompt sent to a provider with a hard byte cap is guaranteed not to be silently tail-truncated or rejected. */
export function promptFitsProviderCap(hasLimit: boolean, exceedsLimit: boolean, multipleMessages: boolean): boolean {
  const action = promptByteAction(hasLimit, exceedsLimit, multipleMessages);
  return !(hasLimit && exceedsLimit && action === 'pass');
}

/** What a restart does with an interrupted read-only background run (Ask the Lead, Ask the Project, Side Follow-Up, brief synthesis, or read-only project planning). */
export type BackgroundResumeStep = 'resume' | 'exhausted' | 'unavailable';

export interface BackgroundResumeInput {
  /** Target record (thread/group/conversation) still exists and is eligible to answer. */
  targetValid: boolean;
  /** Underlying user question, attachments, or discovery transcript is still present. */
  hasInput: boolean;
  /** Assigned provider/member is currently paused or unavailable. */
  providerPaused: boolean;
  /** Server is shutting down. */
  closing: boolean;
  /** Restarts in a row this message/run has already auto-resumed. */
  resumes: number;
  /** `ServerLimits.restartResumes` (0: never auto-resume). */
  limit: number;
}

/**
 * Pure restart-recovery gate for read-only background Q&A and synthesis runs
 * (`background_resume_step` in `bend/durable.bend`):
 * - `'unavailable'` when shutting down, the target no longer exists, no input remains, or the provider is paused;
 * - `'resume'` when valid and `resumes < limit` (`resumesAfterRestart`);
 * - `'exhausted'` once `resumes >= limit` (including `limit === 0`), so repeated crashes never loop forever.
 */
export function backgroundResumeStep(i: BackgroundResumeInput): BackgroundResumeStep {
  if (i.closing || !i.targetValid || !i.hasInput || i.providerPaused) return 'unavailable';
  return resumesAfterRestart(i.resumes, i.limit) ? 'resume' : 'exhausted';
}

export interface AskRetryInput {
  /** Target thread exists. */
  threadExists: boolean;
  /** Thread belongs to the requested project/conversation (always true for global workspace Ask-the-Lead). */
  sameOwner: boolean;
  /** Target message is an agent reply inside that thread. */
  targetIsAgent: boolean;
  /** Target agent reply is in a retryable terminal failure/stopped state (`'error'` or `'aborted'`). */
  targetRetryable: boolean;
  /** Preceding user question still has text or attachments to answer. */
  hasQuestion: boolean;
  /** Another answer is currently streaming in the same thread. */
  threadStreaming: boolean;
  /** Lead member / target member provider is paused or unavailable. */
  providerPaused: boolean;
  /** Server is shutting down or the owning project/conversation is being deleted. */
  closingOrDeleting: boolean;
}

/**
 * Pure manual retry gate shared by Sidebar Ask-the-Lead, Project Ask-the-Lead, and Private Side Follow-Up
 * (`ask_retry_allowed` in `bend/durable.bend`).
 */
export function askRetryAllowed(i: AskRetryInput): boolean {
  return (
    i.threadExists &&
    i.sameOwner &&
    i.targetIsAgent &&
    i.targetRetryable &&
    i.hasQuestion &&
    !i.threadStreaming &&
    !i.providerPaused &&
    !i.closingOrDeleting
  );
}
