import Base

# Formal model of Harness Relay's durable runs (docs/proposals/durable-runs.md).
# Mirrors src/shared/durable.ts, one function each:
#   - a run's record: `is_terminal_status`, `can_transition_status`, `can_advance_phase`
#   - what a restart does with a run it cut off, whatever started it: `recovery_step`
#   - a run not over when another of its conversation starts: `replaced_run_status`
#   - durable timers: `timer_is_due`, a claim left at a stop: `released_timer_status`
#   - a member's turn put off until its plan's usage limit resets, and taken again: `may_put_off_for_usage_reset`,
#     `make_up_step`
#   - an automation waiting for the user, reminded once: `pause_reminder_sends`
#   - the turn's inactivity watchdog: `heartbeat_expired`
#   - a signal whose run failed: `signal_disposition`; the signal of a run that ends: `signal_fails_with_run`
#   - a fresh session's history cut down: `should_continue_as_new`
#   - a provider's hard per-prompt byte cap: `should_compact_for_byte_limit`, `prompt_byte_action`,
#     `prompt_preserves_tail`, `prompt_fits_provider_cap`

# --- A run's record ----------------------------------------------------------

type RunStatus is Data:
  StatusRunning{}
  StatusWaitingUser{}
  StatusCompleted{}
  StatusFailed{}
  StatusAborted{}

def is_terminal_status(s: RunStatus) -> Bool:
  match s:
    case StatusRunning{}:
      False{}
    case StatusWaitingUser{}:
      False{}
    case StatusCompleted{}:
      True{}
    case StatusFailed{}:
      True{}
    case StatusAborted{}:
      True{}

def can_transition_status(from: RunStatus, to: RunStatus) -> Bool:
  match from to:
    case StatusCompleted{} _:
      False{}
    case StatusFailed{} _:
      False{}
    case StatusAborted{} _:
      False{}
    case StatusRunning{} _:
      True{}
    case StatusWaitingUser{} StatusRunning{}:
      True{}
    case StatusWaitingUser{} StatusWaitingUser{}:
      True{}
    case StatusWaitingUser{} StatusCompleted{}:
      True{}
    case StatusWaitingUser{} StatusFailed{}:
      False{}
    case StatusWaitingUser{} StatusAborted{}:
      True{}

type Phase is Data:
  PhasePlanning{}
  PhaseTurns{}
  PhaseChecks{}
  PhaseAutoFix{}
  PhaseLeadReview{}
  PhaseDone{}

def is_planning(p: Phase) -> Bool:
  match p:
    case PhasePlanning{}:
      True{}
    case PhaseTurns{}:
      False{}
    case PhaseChecks{}:
      False{}
    case PhaseAutoFix{}:
      False{}
    case PhaseLeadReview{}:
      False{}
    case PhaseDone{}:
      False{}

# Nothing after `done`; the team is designed only first (no phase goes back to `planning`).
def can_advance_phase(from: Phase, to: Phase) -> Bool:
  match from:
    case PhasePlanning{}:
      True{}
    case PhaseTurns{}:
      Bool.not(is_planning(to))
    case PhaseChecks{}:
      Bool.not(is_planning(to))
    case PhaseAutoFix{}:
      Bool.not(is_planning(to))
    case PhaseLeadReview{}:
      Bool.not(is_planning(to))
    case PhaseDone{}:
      False{}

# --- What a restart does with a run it cut off --------------------------------

type PendingNext is Data:
  NextNone{}
  NextAnswer{}
  NextAutoFix{}
  NextDrainQueue{}
  NextResumePlanning{}
  NextResumeChecks{}
  NextResumeLeadReview{}

type RecoveryStep is Data:
  StepSettle{}
  StepWaitUser{}
  StepStopped{}
  StepRetryTracked{}
  StepResumeSession{}
  StepResumeFresh{}
  StepHandBack{}
  StepAnswer{}
  StepAutoFix{}
  StepDrainQueue{}
  StepResumePlanning{}
  StepResumeChecks{}
  StepResumeLeadReview{}

# Turns left: carried on below the limit (in the members' sessions after a shutdown, fresh ones after a crash),
# else handed back with a note.
def resume_by_limit(under: Bool, clean: Bool) -> RecoveryStep:
  match under:
    case False{}:
      StepHandBack{}
    case True{}:
      match clean:
        case True{}:
          StepResumeSession{}
        case False{}:
          StepResumeFresh{}

# No turns left: the step the run's end was about to take (or the phase cut off), below the limit; past it, that step
# handed back with a note (never settled unseen); with no step, nothing.
def next_by_limit(under: Bool, next: PendingNext) -> RecoveryStep:
  match under:
    case False{}:
      match next:
        case NextNone{}:
          StepSettle{}
        case NextAnswer{}:
          StepHandBack{}
        case NextAutoFix{}:
          StepHandBack{}
        case NextDrainQueue{}:
          StepHandBack{}
        case NextResumePlanning{}:
          StepHandBack{}
        case NextResumeChecks{}:
          StepHandBack{}
        case NextResumeLeadReview{}:
          StepHandBack{}
    case True{}:
      match next:
        case NextNone{}:
          StepSettle{}
        case NextAnswer{}:
          StepAnswer{}
        case NextAutoFix{}:
          StepAutoFix{}
        case NextDrainQueue{}:
          StepDrainQueue{}
        case NextResumePlanning{}:
          StepResumePlanning{}
        case NextResumeChecks{}:
          StepResumeChecks{}
        case NextResumeLeadReview{}:
          StepResumeLeadReview{}

def recovery_after(turns_left: Bool, next: PendingNext, clean: Bool, under: Bool) -> RecoveryStep:
  match turns_left:
    case True{}:
      resume_by_limit(under, clean)
    case False{}:
      next_by_limit(under, next)

# Mirrors recoveryStep(): taken meanwhile, waiting for the user, a tracking schedule's run, then the rest by the
# restart limit (`resumes < limit`).
def recovery_step(
  busy: Bool,
  waiting_user: Bool,
  tracked: Bool,
  turns_left: Bool,
  next: PendingNext,
  clean: Bool,
  resumes: Nat,
  limit: Nat
) -> RecoveryStep:
  match busy:
    case True{}:
      StepSettle{}
    case False{}:
      match waiting_user:
        case True{}:
          StepWaitUser{}
        case False{}:
          match tracked:
            case True{}:
              StepRetryTracked{}
            case False{}:
              recovery_after(turns_left, next, clean, Nat.is_lt(resumes, limit))

# Mirrors recoveryStep(), with the user's Stop (`stopped`: it holds the chat, so Harness Relay stopped before the run
# they stopped wound down): after a chat taken meanwhile and a question to the user, a run they stopped is over as one
# they stopped is, before anything that would carry it on; else as `recovery_step()` says.
def recovery_of(
  busy: Bool,
  waiting_user: Bool,
  stopped: Bool,
  tracked: Bool,
  turns_left: Bool,
  next: PendingNext,
  clean: Bool,
  resumes: Nat,
  limit: Nat
) -> RecoveryStep:
  match busy:
    case True{}:
      StepSettle{}
    case False{}:
      match waiting_user:
        case True{}:
          StepWaitUser{}
        case False{}:
          match stopped:
            case True{}:
              StepStopped{}
            case False{}:
              recovery_step(False{}, False{}, tracked, turns_left, next, clean, resumes, limit)

# Whether anything of the run goes on after a restart by itself: its turns, the step its end was about to take,
# a cut-off phase resumed, or a retry of its schedule's time.
def goes_on_after_restart(step: RecoveryStep) -> Bool:
  match step:
    case StepRetryTracked{}:
      True{}
    case StepResumeSession{}:
      True{}
    case StepResumeFresh{}:
      True{}
    case StepAnswer{}:
      True{}
    case StepAutoFix{}:
      True{}
    case StepDrainQueue{}:
      True{}
    case StepResumePlanning{}:
      True{}
    case StepResumeChecks{}:
      True{}
    case StepResumeLeadReview{}:
      True{}
    case _:
      False{}

# The step the run's end was about to take (or phase cut off), that a restart takes below the limit (`PendingStep`).
type Pending is Data:
  PendingAnswer{}
  PendingAutoFix{}
  PendingDrainQueue{}
  PendingResumePlanning{}
  PendingResumeChecks{}
  PendingResumeLeadReview{}

def next_of(p: Pending) -> PendingNext:
  match p:
    case PendingAnswer{}:
      NextAnswer{}
    case PendingAutoFix{}:
      NextAutoFix{}
    case PendingDrainQueue{}:
      NextDrainQueue{}
    case PendingResumePlanning{}:
      NextResumePlanning{}
    case PendingResumeChecks{}:
      NextResumeChecks{}
    case PendingResumeLeadReview{}:
      NextResumeLeadReview{}

# Whether a restart takes a step or cut-off phase (`answer`, `auto_fix`, `drain_queue`, `resume_planning`, `resume_checks`, `resume_lead_review`).
def takes_step(step: RecoveryStep) -> Bool:
  match step:
    case StepAnswer{}:
      True{}
    case StepAutoFix{}:
      True{}
    case StepDrainQueue{}:
      True{}
    case StepResumePlanning{}:
      True{}
    case StepResumeChecks{}:
      True{}
    case StepResumeLeadReview{}:
      True{}
    case _:
      False{}

# Mirrors resumesAfterStep(): a restart that takes the step counts as one more the run carried on (`takeRecoveryStep()`).
def resumes_after_step(resumes: Nat) -> Nat:
  1n+resumes

# One more restart that took the step, and those after it; none once one does not (it hands the step back).
def count_if_taken(taken: Bool, after: Nat) -> Nat:
  match taken:
    case True{}:
      1n+after
    case False{}:
      0n

# Restarts in a row on a run whose end keeps its step (each start of it cut off again, a crash each time), from `resumes`:
# how many take the step before one does not (handed back), within `fuel` restarts.
def restarts_taking_step(fuel: Nat, +next: PendingNext, +resumes: Nat, +limit: Nat) -> Nat:
  match fuel:
    case 0n:
      0n
    case 1n+f:
      count_if_taken(
        takes_step(recovery_step(False{}, False{}, False{}, False{}, next, False{}, resumes, limit)),
        restarts_taking_step(f, next, resumes_after_step(resumes), limit)
      )

# What a restart that ends a run does with the signal still delivered to it (`signalAtRestart()`): tried again when no
# turn of the run began, it handed nothing over (nothing acted on it yet) and the run is in the signal's own chat (where
# it goes again); else settled with the run: one that acted on it, or one in a chat its automation opened for that time,
# where sending it again would open another.
def signal_retried_at_restart(began: Bool, handed_over: Bool, own_chat: Bool) -> Bool:
  match began:
    case True{}:
      False{}
    case False{}:
      Bool.and(Bool.not(handed_over), own_chat)

# Mirrors takesWaitingMessages(): a run that answers a message of its own (a fix of the team checks, a member's turn
# taken again after a usage limit reset) takes neither the queue nor what the user sends while it runs.
def takes_waiting_messages(fix_checks: Bool, made_up: Bool) -> Bool:
  match fix_checks:
    case True{}:
      False{}
    case False{}:
      Bool.not(made_up)

# Of the `n` messages that wait, those a run takes (all, or none) and those it leaves to the run after it.
def all_if(takes: Bool, n: Nat) -> Nat:
  match takes:
    case True{}:
      n
    case False{}:
      0n

def none_if(takes: Bool, n: Nat) -> Nat:
  match takes:
    case True{}:
      0n
    case False{}:
      n

# The `n` messages that wait, through runs one after another (`deliverBefore()`), each of which takes them all or
# leaves them all to the runs after it (`takes`, as `takes_waiting_messages()` says for that run): how many they take in all.
def taken_by_runs(runs: List<&2, Bool>, +n: Nat) -> Nat:
  match runs:
    case Nil{}:
      0n
    case Con{+takes, rest}:
      Nat.add(all_if(takes, n), taken_by_runs(rest, none_if(takes, n)))

# Mirrors waitsAtRestart(): a run a restart cut off waits for the user when the chat waits for an answer, unless it was
# answering one of several members that wait (a steps card) and has turns left, which it carries on, the chat waiting
# for the others meanwhile.
def waits_at_restart(chat_paused: Bool, answers_one: Bool, turns_left: Bool) -> Bool:
  match chat_paused:
    case False{}:
      False{}
    case True{}:
      Bool.not(Bool.and(answers_one, turns_left))

# --- Durable timers and a usage limit's sleep ---------------------------------

# `TimerClaimed`: taken to act on, until what it starts holds its work (the run's record) or its handler is done.
type TimerStatus is Data:
  TimerPending{}
  TimerClaimed{}
  TimerFired{}
  TimerCancelled{}

def timer_is_due(status: TimerStatus, wake_at: Nat, now: Nat) -> Bool:
  match status:
    case TimerPending{}:
      Bool.not(Nat.is_lt(now, wake_at))
    case TimerClaimed{}:
      False{}
    case TimerFired{}:
      False{}
    case TimerCancelled{}:
      False{}

# At Harness Relay's start: a claim nothing took over is pending again; any other timer stays as it is.
def released_timer_status(status: TimerStatus) -> TimerStatus:
  match status:
    case TimerPending{}:
      TimerPending{}
    case TimerClaimed{}:
      TimerPending{}
    case TimerFired{}:
      TimerFired{}
    case TimerCancelled{}:
      TimerCancelled{}

# --- A run replaced by the next run of its conversation -----------------------

# What a run that was over handed to the run its end starts (`DurableCheckpoint.outcome`), none when it handed nothing.
type Outcome is Data:
  OutcomeNone{}
  OutcomeCompleted{}
  OutcomeFailed{}
  OutcomeAborted{}

# A run not over when another run of its conversation starts: one waiting for the user was answered or replaced; one
# that handed over ends as it ended; any other was cut off.
def replaced_run_status(waiting_user: Bool, outcome: Outcome) -> RunStatus:
  match waiting_user outcome:
    case True{} _:
      StatusCompleted{}
    case False{} OutcomeNone{}:
      StatusAborted{}
    case False{} OutcomeCompleted{}:
      StatusCompleted{}
    case False{} OutcomeFailed{}:
      StatusFailed{}
    case False{} OutcomeAborted{}:
      StatusAborted{}

type ErrorClass is Data:
  ErrUsageLimit{}
  ErrOther{}

# `made_up`: the turn that failed was itself taken again after a reset (a run of origin `usage_reset`).
def may_put_off_for_usage_reset(err: ErrorClass, aborted: Bool, made_up: Bool, has_future_reset: Bool, within_max_wait: Bool) -> Bool:
  match err aborted made_up:
    case ErrOther{} _ _:
      False{}
    case ErrUsageLimit{} True{} _:
      False{}
    case ErrUsageLimit{} False{} True{}:
      False{}
    case ErrUsageLimit{} False{} False{}:
      Bool.and(has_future_reset, within_max_wait)

type MakeUpStep is Data:
  MakeUpTake{}
  MakeUpLater{}
  MakeUpGiveUp{}
  MakeUpMoot{}

# A turn put off until a usage limit reset, at its time (`makeUpStep()`).
def make_up_step(pending: Bool, member: Bool, spoke_since: Bool, held: Bool, tries_left: Bool) -> MakeUpStep:
  match pending:
    case False{}:
      MakeUpMoot{}
    case True{}:
      match member:
        case False{}:
          MakeUpMoot{}
        case True{}:
          match spoke_since:
            case True{}:
              MakeUpMoot{}
            case False{}:
              match held:
                case False{}:
                  MakeUpTake{}
                case True{}:
                  match tries_left:
                    case True{}:
                      MakeUpLater{}
                    case False{}:
                      MakeUpGiveUp{}

def make_up_takes(s: MakeUpStep) -> Bool:
  match s:
    case MakeUpTake{}:
      True{}
    case MakeUpLater{}:
      False{}
    case MakeUpGiveUp{}:
      False{}
    case MakeUpMoot{}:
      False{}

# Mirrors `makeUpTimerStillClaimed()` & `claimMatchesGeneration()` in src/shared/durable.ts
# (M2 MC-2 / M2 MC-1): a claimed timer still authorizes starting/firing ONLY when its durable
# status is still `TimerClaimed` AND its generation still matches the captured claim token.
def make_up_timer_still_claimed(status: TimerStatus, gen_matches: Bool) -> Bool:
  match status:
    case TimerClaimed{}:
      gen_matches
    case TimerPending{}:
      False{}
    case TimerFired{}:
      False{}
    case TimerCancelled{}:
      False{}

# --- An automation waiting for the user, reminded ------------------------------

def pause_reminder_sends(waiting_user: Bool, automation_on: Bool, reminder_on: Bool) -> Bool:
  Bool.and(waiting_user, Bool.and(automation_on, reminder_on))

# --- The turn's inactivity watchdog -------------------------------------------

def heartbeat_expired(enabled: Bool, waiting_user: Bool, tools_running: Bool, past_limit: Bool) -> Bool:
  match enabled:
    case False{}:
      False{}
    case True{}:
      match waiting_user:
        case True{}:
          False{}
        case False{}:
          match tools_running:
            case True{}:
              False{}
            case False{}:
              past_limit

# --- A signal whose run failed ------------------------------------------------

type SignalStatus is Data:
  SigPending{}
  SigDelivered{}
  SigCompleted{}
  SigDeadLetter{}

type SignalDisp is Data:
  DispDeliver{}
  DispRetry{}
  DispDeadLetter{}
  DispIgnore{}

def signal_by_attempts(left: Bool, failed: Bool) -> SignalDisp:
  match left:
    case False{}:
      DispDeadLetter{}
    case True{}:
      match failed:
        case True{}:
          DispRetry{}
        case False{}:
          DispDeliver{}

def signal_disposition(status: SignalStatus, attempts: Nat, max_attempts: Nat, failed: Bool) -> SignalDisp:
  match status:
    case SigCompleted{}:
      DispIgnore{}
    case SigDeadLetter{}:
      DispIgnore{}
    case SigPending{}:
      signal_by_attempts(Nat.is_lt(attempts, max_attempts), failed)
    case SigDelivered{}:
      signal_by_attempts(Nat.is_lt(attempts, max_attempts), failed)

def status_if_retried(retried: Bool) -> SignalStatus:
  match retried:
    case True{}:
      SigPending{}
    case False{}:
      SigCompleted{}

# A signal's status once a restart ended the run it was delivered to (`signalAtRestart()`, `failSignal()` or
# `completeSignal()`): pending for another try, or settled.
def signal_after_restart(began: Bool, handed_over: Bool, own_chat: Bool) -> SignalStatus:
  status_if_retried(signal_retried_at_restart(began, handed_over, own_chat))

# The tries an automation's event or webhook call gets (`eventSignalAttempts()`): the first, and `retries` more.
def event_signal_attempts(retries: Nat) -> Nat:
  1n+retries

# A wait of at least one (minute): the user's first wait as `signalRetryDelayMs()` takes it.
def at_least_one(n: Nat) -> Nat:
  match n:
    case 0n:
      1n
    case 1n+p:
      1n+p

def times_five(n: Nat) -> Nat:
  match n:
    case 0n:
      0n
    case 1n+p:
      5n+times_five(p)

# The wait, in minutes, before a signal's next try after its `attempt`th failed (`signalRetryDelayMs()`): the first
# wait (at least a minute) after the first, five times as long after each later one.
def signal_retry_wait(attempt: Nat, first: Nat) -> Nat:
  match attempt:
    case 0n:
      at_least_one(first)
    case 1n+a:
      match a:
        case 0n:
          at_least_one(first)
        case 1n+_:
          times_five(at_least_one(first))

# The signal that started a run, as the run ends (`signalFailsWithRun()`): failed with it only when the run failed by
# itself and nothing else carries its work on (the user's answer, a turn put off until a usage limit resets).
def signal_fails_with_run(failed: Bool, stopped: Bool, waiting_user: Bool, put_off: Bool) -> Bool:
  match failed:
    case False{}:
      False{}
    case True{}:
      match stopped:
        case True{}:
          False{}
        case False{}:
          match waiting_user:
            case True{}:
              False{}
            case False{}:
              Bool.not(put_off)

# --- The user's Stop and what holds the chat for the user ---------------------------

# Who a run's start, or a message put in the queue, comes from (`StopActor`), told by where it comes from: the user acting
# with no Stop of theirs since (their message, a click that starts a run, Run once now), or anything else (an act of
# theirs a Stop came after while it was on its way, what waits, an automation's time, event or webhook call, a restart, a
# retry, a turn put off, a job's end, a project's wake, a fix, a designed team answering).
type StopActor is Data:
  ByRelay{}
  ByUser{}

# What a start or a message put in the queue does under the Stop (`stopGate()`): the hold after it, and whether it
# starts (a message put in the queue starts nothing itself: its run does).
type HoldStep is Data:
  HoldStep{held: Bool, starts: Bool}

# Mirrors stopGate(): a chat the Stop does not hold starts anything and stays free; a held one starts only what the
# user does, which ends the hold; everything else waits, the hold on, as for an answer the chat waits for.
def stop_gate(held: Bool, by: StopActor) -> HoldStep:
  match held:
    case False{}:
      HoldStep{False{}, True{}}
    case True{}:
      match by:
        case ByRelay{}:
          HoldStep{True{}, False{}}
        case ByUser{}:
          HoldStep{False{}, True{}}

def held_of(s: HoldStep) -> Bool:
  match s:
    case HoldStep{h, _}:
      h

def starts_of(s: HoldStep) -> Bool:
  match s:
    case HoldStep{_, st}:
      st

# What changes the Stop's hold (`StopHoldEvent`): the user's Stop (any that stops something in the chat), or a start or
# a message put in the queue, by whoever.
type HoldEvent is Data:
  HoldStop{}
  HoldAct{by: StopActor}

# One event under the Stop: the Stop holds the chat and starts nothing; an act as `stop_gate()` says.
def hold_step(held: Bool, e: HoldEvent) -> HoldStep:
  match e:
    case HoldStop{}:
      HoldStep{True{}, False{}}
    case HoldAct{by}:
      stop_gate(held, by)

# Mirrors stopHoldAfter().
def stop_hold_after(held: Bool, e: HoldEvent) -> Bool:
  held_of(hold_step(held, e))

# An act as it reaches the chat (`Act`, `stopActorOf()`): anything but the user's (`NoAct`), or the user's with how many
# Stops of theirs came after it while it was on its way (`since`: the chat's Stops now, less those it found).
type ActIn is Data:
  NoAct{}
  UserAct{since: Nat}

# Mirrors stopActorOf(): the user, by an act no Stop came after; Harness Relay for anything else, an act of the user's a
# Stop outdated included (which is refused, `act_fate()`).
def act_actor(a: ActIn) -> StopActor:
  match a:
    case NoAct{}:
      ByRelay{}
    case UserAct{since}:
      match since:
        case 0n:
          ByUser{}
        case 1n+k:
          ByRelay{}

# What comes to the chat while an act of the user's is on its way, from its request reaching the server (`actsFrom()`)
# to the act reaching the chat: a Stop the user pressed in the chat (`ActStop`, `countStop()`: the chat's Stop, or Stop
# and ask this instead of another request), its request's own Stop (`OwnStop`: Stop and ask this instead), or anything
# else (`ActOther`: a card's Stop, meant for its command, and a message that stops the lead member's review, which
# nobody pressed, included).
type ActEv is Data:
  ActStop{}
  OwnStop{}
  ActOther{}

# Mirrors the act's count of Stops against the chat's (`Act.stops`, `stops`, `stopHold()`): how many Stops came after the
# act once `evs` came (`since` before them). Every Stop counts, but its request's own while none came before it, which
# carries the act along.
def since_after(evs: List<&2, ActEv>, since: Nat) -> Nat:
  match evs:
    case Nil{}:
      since
    case Con{e, rest}:
      match e:
        case ActStop{}:
          since_after(rest, 1n+since)
        case OwnStop{}:
          match since:
            case 0n:
              since_after(rest, 0n)
            case 1n+k:
              since_after(rest, 1n+1n+k)
        case ActOther{}:
          since_after(rest, since)

# Who an act of the user's is once `evs` came since its request reached the server (`actorOf()` of `userAct()`).
def act_after(evs: List<&2, ActEv>) -> StopActor:
  act_actor(UserAct{since_after(evs, 0n)})

# What becomes of an act as it reaches the chat (`refuseOutdated()`: as the act is taken, `userAct()`, and wherever it
# lands after a wait, `send()`, `enqueue()`, `start()`): it lands (`ActLands`), and goes or waits as `stop_gate()` says;
# or, an act of the user's a Stop of theirs came after while it was on its way, held or not, it is refused (`ActRefused`:
# 409 `STOP_HELD`, nothing of it done, for the user to do again).
type ActFate is Data:
  ActLands{}
  ActRefused{}

# Mirrors refuseOutdated() (`outdated()`): Harness Relay's always lands, and so does the user's act no Stop came after.
def act_fate(a: ActIn) -> ActFate:
  match a:
    case NoAct{}:
      ActLands{}
    case UserAct{since}:
      match since:
        case 0n:
          ActLands{}
        case 1n+k:
          ActRefused{}

# An act's own Stop, before it, when it asks for one (`stops`).
def own_stop(stops: Bool, rest: List<&2, HoldEvent>) -> List<&2, HoldEvent>:
  match stops:
    case True{}:
      Con{HoldStop{}, rest}
    case False{}:
      rest

# What an act does to the Stop's hold as it reaches the chat (`send()`), asked to stop the team first or not (`stops`:
# Stop and ask this instead, `interrupt()`, or what is sent while the lead member reviews, `stopReview()`): one refused (`act_fate()`)
# does nothing, no Stop of its own included; else its own Stop, if it stops the team, then the act as the gate takes
# it. Harness Relay's never stops anything (only the user's message asks to, and its own opening is refused while the
# lead member reviews).
def act_effects(a: ActIn, stops: Bool) -> List<&2, HoldEvent>:
  match a:
    case NoAct{}:
      Con{HoldAct{ByRelay{}}, Nil{}}
    case UserAct{since}:
      match since:
        case 0n:
          own_stop(stops, Con{HoldAct{ByUser{}}, Nil{}})
        case 1n+k:
          Nil{}

# `pre`, then a Stop of the user's, then `rest`: what came with a Stop somewhere in it.
def with_stop(pre: List<&2, ActEv>, rest: List<&2, ActEv>) -> List<&2, ActEv>:
  match pre:
    case Nil{}:
      Con{ActStop{}, rest}
    case Con{e, p}:
      Con{e, with_stop(p, rest)}

# What came with no Stop of the user's but their request's own.
type Mine is Data:
  MineOwnStop{}
  MineOther{}

def mine_events(ms: List<&2, Mine>) -> List<&2, ActEv>:
  match ms:
    case Nil{}:
      Nil{}
    case Con{m, rest}:
      match m:
        case MineOwnStop{}:
          Con{OwnStop{}, mine_events(rest)}
        case MineOther{}:
          Con{ActOther{}, mine_events(rest)}

# The hold after events one after the other.
def hold_after(evs: List<&2, HoldEvent>, held: Bool) -> Bool:
  match evs:
    case Nil{}:
      held
    case Con{e, rest}:
      hold_after(rest, stop_hold_after(held, e))

def count_if(b: Bool) -> Nat:
  match b:
    case True{}:
      1n
    case False{}:
      0n

# What a request adds to the chat's count of the user's Stops (`countStop()` in `send()`), decided by what they pressed,
# never by what goes: `pressed`, a Stop sent with it (`interrupt`: Stop and ask this instead, the tray's Stop and send
# now; the browser sends none while the lead member reviews, `sendsStop()`), and `counted`, an earlier attempt of the
# same request counted it already (it failed and was sent again). One for a press that lands, the first time; none for
# an act refused (it does nothing), a later attempt (one press counts once), nor what nobody pressed (what stops the
# lead member's review, Harness Relay's own).
def act_count(a: ActIn, pressed: Bool, counted: Bool) -> Nat:
  match a:
    case NoAct{}:
      0n
    case UserAct{since}:
      match since:
        case 0n:
          match counted:
            case True{}:
              0n
            case False{}:
              count_if(pressed)
        case 1n+k:
          0n

# How many starts there are along events one after the other, from the step just taken (its hold, and whether it started).
def starts_from(evs: List<&2, HoldEvent>, s: HoldStep) -> Nat:
  match evs:
    case Nil{}:
      count_if(starts_of(s))
    case Con{e, rest}:
      match s:
        case HoldStep{h, st}:
          Nat.add(count_if(st), starts_from(rest, hold_step(h, e)))

# How many of the events start something, from a chat held or not.
def starts_along(evs: List<&2, HoldEvent>, held: Bool) -> Nat:
  starts_from(evs, HoldStep{held, False{}})

# What goes on while the user does nothing new: every start but theirs (an automation's included), Stops, and acts of
# theirs that a Stop came after while they were on their way (`QuietOutdated`: `1 + k` Stops after it; refused while the
# chat is held, `act_fate()`, but a card's answer, whose card stays decided, which lands as Harness Relay's).
type Quiet is Data:
  QuietStop{}
  QuietRelay{}
  QuietOutdated{k: Nat}

def quiet_event(q: Quiet) -> HoldEvent:
  match q:
    case QuietStop{}:
      HoldStop{}
    case QuietRelay{}:
      HoldAct{ByRelay{}}
    case QuietOutdated{k}:
      HoldAct{act_actor(UserAct{1n+k})}

def quiet_events(qs: List<&2, Quiet>) -> List<&2, HoldEvent>:
  match qs:
    case Nil{}:
      Nil{}
    case Con{q, rest}:
      Con{quiet_event(q), quiet_events(rest)}

# Mirrors heldForUser(): any one hold (the Stop's, an agent's question, a design to confirm or one that failed, checks that
# did not pass, a hand-back) holds the chat for the user, and Harness Relay starts nothing there by itself.
def held_for_user(stopped: Bool, paused: Bool, plan: Bool, design_failed: Bool, checks: Bool, handed_back: Bool) -> Bool:
  Bool.or(stopped, Bool.or(paused, Bool.or(plan, Bool.or(design_failed, Bool.or(checks, handed_back)))))

# --- The claims on a chat while a run is set up there ----------------------------

# Whether step `at`, counted from the claim's, is within its `live` steps more.
def held_within(at: Nat, live: Nat) -> Bool:
  match at:
    case 0n:
      True{}
    case 1n+a:
      match live:
        case 0n:
          False{}
        case 1n+l:
          held_within(a, l)

# Whether a claim made at step `made`, held `live` steps more, is held at step `at`.
def claim_held_at(made: Nat, at: Nat, live: Nat) -> Bool:
  match made:
    case 0n:
      held_within(at, live)
    case 1n+m:
      match at:
        case 0n:
          False{}
        case 1n+a:
          claim_held_at(m, a, live)

# A claim (`StartClaims`, one for each start and each carry-on's hold) is made at step `made` and held `live` steps
# more: it is let go after step `made + live`. The user's Stop at step `stop` marks the claims held then
# (`StartClaims.stop()`), and each owner reads its own: a start stops the run it registers, a hold starts nothing as it
# lets go. Whether a Stop marks the claim (`claim_stopped_by`): never one made after it, never one let go before it,
# always one held then, so a Stop reaches the run it was meant for and never a later one.
def claim_stopped_by(made: Nat, live: Nat, stop: Nat) -> Bool:
  claim_held_at(made, stop, live)

# Harness Relay stopping (`stopAll()`) at step `at` marks clean the run a claim held then names (`StartClaims.runIds()`:
# a carry-on's hold names the run it holds the chat for, so that run's members resume their sessions at the next
# start): never a claim that names none, nor one let go before or made after.
def claim_marked_clean(names_run: Bool, made: Nat, live: Nat, at: Nat) -> Bool:
  Bool.and(names_run, claim_held_at(made, at, live))

# --- What a member's session record holds -------------------------------------

# What a member's session record holds (`attemptSession()`), for a turn's running attempt (what a failure or a crash of
# it now would leave) and between its attempts. That the orchestrator saves it whenever it changes is not modelled
# here: test/durable-runs.test.ts and its neighbours check those saves. `had`, the attempt found a session and
# resumes it; `told`, its CLI told an id; `said`, the member said or did something in this attempt; `aside`, a fresh
# retry of the turn set aside a session, in the account the turn is in now. The record names no session, the one from
# before (under the id its CLI tells now), one the attempt began, or the one set aside; it holds what the session held
# as the attempt began, what the attempt gave it (and the user steered into it), or what the set-aside one held.
type RecordSession is Data:
  RecNone{}
  RecBefore{}
  RecBegun{}
  RecAside{}

type RecordSeen is Data:
  SeenBefore{}
  SeenGiven{}
  SeenAside{}

# No session the member spoke in otherwise: the one set aside comes back, as it was; else none.
def without_own_session(aside: Bool) -> RecordSession:
  match aside:
    case True{}:
      RecAside{}
    case False{}:
      RecNone{}

def without_own_seen(aside: Bool) -> RecordSeen:
  match aside:
    case True{}:
      SeenAside{}
    case False{}:
      SeenBefore{}

# A session from before holds what it held as the attempt began, until the member speaks in it: then what it was given.
def seen_from_before(said: Bool) -> RecordSeen:
  match said:
    case True{}:
      SeenGiven{}
    case False{}:
      SeenBefore{}

def begun_session_of(said: Bool, aside: Bool) -> RecordSession:
  match said:
    case True{}:
      RecBegun{}
    case False{}:
      without_own_session(aside)

def begun_seen_of(said: Bool, aside: Bool) -> RecordSeen:
  match said:
    case True{}:
      SeenGiven{}
    case False{}:
      without_own_seen(aside)

def attempt_record_session(had: Bool, told: Bool, said: Bool, aside: Bool) -> RecordSession:
  match had:
    case True{}:
      RecBefore{}
    case False{}:
      match told:
        case True{}:
          begun_session_of(said, aside)
        case False{}:
          without_own_session(aside)

def attempt_record_seen(had: Bool, told: Bool, said: Bool, aside: Bool) -> RecordSeen:
  match had:
    case True{}:
      seen_from_before(said)
    case False{}:
      match told:
        case True{}:
          begun_seen_of(said, aside)
        case False{}:
          without_own_seen(aside)

# The record names each session with what that session holds: one from before with what it held or what it was given,
# one begun with what it was given alone, the one set aside with what it held, none with what the record held. Never a
# session with another's (resumed, a begun one named with what came before would be sent the whole chat again).
def record_holds_its_own(session: RecordSession, seen: RecordSeen) -> Bool:
  match session:
    case RecBefore{}:
      match seen:
        case SeenBefore{}:
          True{}
        case SeenGiven{}:
          True{}
        case SeenAside{}:
          False{}
    case RecBegun{}:
      match seen:
        case SeenGiven{}:
          True{}
        case SeenBefore{}:
          False{}
        case SeenAside{}:
          False{}
    case RecAside{}:
      match seen:
        case SeenAside{}:
          True{}
        case SeenBefore{}:
          False{}
        case SeenGiven{}:
          False{}
    case RecNone{}:
      match seen:
        case SeenBefore{}:
          True{}
        case SeenGiven{}:
          False{}
        case SeenAside{}:
          False{}

# Every session the record names (one from before, one begun the member spoke in, the one set aside) holds the turn's
# own reply, a failed one too, so that it is never sent it as news; with none, the next fresh session reads it.
def holds_own_reply(session: RecordSession) -> Bool:
  match session:
    case RecBefore{}:
      True{}
    case RecBegun{}:
      True{}
    case RecAside{}:
      True{}
    case RecNone{}:
      False{}

# --- A fresh session's history cut down ---------------------------------------

def should_continue_as_new(fresh: Bool, budget_enabled: Bool, exceeds_budget: Bool) -> Bool:
  match fresh:
    case False{}:
      False{}
    case True{}:
      Bool.and(budget_enabled, exceeds_budget)

# --- A provider's hard per-prompt byte limit ----------------------------------

type PromptByteAction is Data:
  PromptPass{}
  PromptCompactAndFit{}
  PromptFitTail{}

def should_compact_for_byte_limit(has_limit: Bool, exceeds_limit: Bool, multiple_messages: Bool) -> Bool:
  match has_limit:
    case False{}:
      False{}
    case True{}:
      match exceeds_limit:
        case False{}:
          False{}
        case True{}:
          multiple_messages

def prompt_byte_action(has_limit: Bool, exceeds_limit: Bool, multiple_messages: Bool) -> PromptByteAction:
  match has_limit:
    case False{}:
      PromptPass{}
    case True{}:
      match exceeds_limit:
        case False{}:
          PromptPass{}
        case True{}:
          match multiple_messages:
            case True{}:
              PromptCompactAndFit{}
            case False{}:
              PromptFitTail{}

def prompt_preserves_tail(action: PromptByteAction) -> Bool:
  match action:
    case PromptPass{}:
      True{}
    case PromptCompactAndFit{}:
      True{}
    case PromptFitTail{}:
      True{}

def action_handles_oversized(action: PromptByteAction) -> Bool:
  match action:
    case PromptPass{}:
      False{}
    case PromptCompactAndFit{}:
      True{}
    case PromptFitTail{}:
      True{}

def prompt_fits_provider_cap(has_limit: Bool, exceeds_limit: Bool, multiple_messages: Bool) -> Bool:
  match has_limit:
    case False{}:
      True{}
    case True{}:
      match exceeds_limit:
        case False{}:
          True{}
        case True{}:
          action_handles_oversized(prompt_byte_action(True{}, True{}, multiple_messages))

# --- Read-only background restart resume & manual Q&A retry -------------------

type BackgroundResumeStep is Data:
  BgResume{}
  BgExhausted{}
  BgUnavailable{}

def bg_step_by_limit(under: Bool) -> BackgroundResumeStep:
  match under:
    case True{}:
      BgResume{}
    case False{}:
      BgExhausted{}

# Mirrors backgroundResumeStep() in src/shared/durable.ts:
# used across Sidebar Ask-the-Lead, Project Ask-the-Lead, Side Follow-Up, and read-only brief/plan synthesis.
def background_resume_step(
  target_valid: Bool,
  has_input: Bool,
  provider_paused: Bool,
  closing: Bool,
  resumes: Nat,
  limit: Nat
) -> BackgroundResumeStep:
  match target_valid:
    case False{}:
      BgUnavailable{}
    case True{}:
      match has_input:
        case False{}:
          BgUnavailable{}
        case True{}:
          match provider_paused:
            case True{}:
              BgUnavailable{}
            case False{}:
              match closing:
                case True{}:
                  BgUnavailable{}
                case False{}:
                  bg_step_by_limit(Nat.is_lt(resumes, limit))

# Mirrors askRetryAllowed() in src/shared/durable.ts:
# shared manual retry gate for Sidebar Ask-the-Lead, Project Ask-the-Lead, and Side Follow-Up.
def ask_retry_allowed(
  thread_exists: Bool,
  same_owner: Bool,
  target_is_agent: Bool,
  target_retryable: Bool,
  has_question: Bool,
  thread_streaming: Bool,
  provider_paused: Bool,
  closing_or_deleting: Bool
) -> Bool:
  Bool.and(
    thread_exists,
    Bool.and(
      same_owner,
      Bool.and(
        target_is_agent,
        Bool.and(
          target_retryable,
          Bool.and(
            has_question,
            Bool.and(
              Bool.not(thread_streaming),
              Bool.and(Bool.not(provider_paused), Bool.not(closing_or_deleting))
            )
          )
        )
      )
    )
  )

# Maximum of two natural numbers.
def nat_max(a: Nat, b: Nat) -> Nat:
  match a b:
    case 0n y:
      y
    case 1n+x 0n:
      1n+x
    case 1n+x 1n+y:
      1n+nat_max(x, y)

# Mirrors effectiveRestartLimit() and effectiveRetryLimits() in src/shared/durable.ts:
# when per-team auto-resume is on, guarantees at least `floor` while never lowering a higher global limit.
def effective_limit(global_limit: Nat, team_auto_resume: Bool, floor: Nat) -> Nat:
  match team_auto_resume:
    case False{}:
      global_limit
    case True{}:
      nat_max(global_limit, floor)

