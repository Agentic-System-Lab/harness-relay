import Base
import ./permissions.bend as P

# Formal model of Harness Relay turn orchestration, scheduling, steering, passes,
# pause/steps, and auto-team design.
# Mirrors src/server/orchestrator.ts, src/shared/ask.ts, src/shared/steps.ts, src/shared/family.ts.

# Whether a message with author.kind === 'user' actually came from the human user
# Mirrors byUser() in orchestrator.ts, including whether the user or an agent woke a project chat.
def is_by_user(origin: P.MessageOrigin) -> Bool:
  match origin:
    case P.OriginHuman{}:
      True{}
    case P.OriginUserTaskWake{}:
      True{}
    case P.OriginCardAnswer{}:
      True{}
    case P.OriginUiReply{}:
      True{}
    case P.OriginScheduled{}:
      False{}
    case P.OriginJobWake{}:
      False{}
    case P.OriginAutoFix{}:
      False{}
    case P.OriginAgentTaskWake{}:
      False{}
    case P.OriginSuggested{}:
      False{}

# What may start the team while Harness Relay has handed the chat back to the user at one of its limits
# (`handedBack()` in src/shared/handBack.ts): ONLY the user's own messages (`OriginHuman`, `OriginUserTaskWake`),
# NEVER an automation (`OriginScheduled`) or anything Relay sends by itself (`relayMade()`: a scheduled message,
# a job's end, an automatic team-check fix, an agent's project wake, a lead-written exploration prompt).
# Mirrors the gates in `scheduleBrake()`, `jobEnded()`, `startQueued()`, `startAutoFix()` and `wakeThread()`.
def goes_on_after_hand_back(origin: P.MessageOrigin) -> Bool:
  match origin:
    case P.OriginHuman{}:
      True{}
    case P.OriginUserTaskWake{}:
      True{}
    case P.OriginCardAnswer{}:
      True{}
    case P.OriginUiReply{}:
      True{}
    case P.OriginScheduled{}:
      False{}
    case P.OriginJobWake{}:
      False{}
    case P.OriginAutoFix{}:
      False{}
    case P.OriginAgentTaskWake{}:
      False{}
    case P.OriginSuggested{}:
      False{}

def may_start_while(origin: P.MessageOrigin, handed_back: Bool) -> Bool:
  Bool.or(Bool.not(handed_back), goes_on_after_hand_back(origin))

# A job's end refused at the jobs' wakes in a row while the team worked (`JobPart.handBackPending`), at the end of
# that run (`pendingJobHandBack()` in src/shared/handBack.ts): kept while Harness Relay stops, for the run it carries
# on after the restart; dropped when the user stopped the run, spoke since (the wakes in a row start again with their
# message) or the chat is handed back already; else the chat is handed back now.
type PendingStep is Data:
  PendingWrite{}
  PendingKeep{}
  PendingDrop{}

def pending_below_limit(below: Bool) -> PendingStep:
  match below:
    case True{}:
      PendingDrop{}
    case False{}:
      PendingWrite{}

def pending_job_hand_back(closing: Bool, stopped: Bool, handed_back: Bool, wakes: Nat, limit: Nat) -> PendingStep:
  match closing:
    case True{}:
      PendingKeep{}
    case False{}:
      match stopped:
        case True{}:
          PendingDrop{}
        case False{}:
          match handed_back:
            case True{}:
              PendingDrop{}
            case False{}:
              pending_below_limit(Nat.is_lt(wakes, limit))

# Reply pass detection: a reply with meaningful structured parts (task, steps, progress,
# outbox, memory, secrets, command, or tool calls) counts unless the text explicitly passes.
type ReplyParts is Data:
  ReplyParts{
    has_text: Bool,
    is_pass_literal: Bool,
    has_tools: Bool,
    has_task_part: Bool,
    has_other_action_part: Bool
  }

def is_reply_passed(r: ReplyParts) -> Bool:
  match r:
    case ReplyParts{_, True{}, _, _, _}:
      True{}
    case ReplyParts{True{}, False{}, _, _, _}:
      False{}
    case ReplyParts{False{}, False{}, True{}, _, _}:
      False{}
    case ReplyParts{False{}, False{}, False{}, True{}, _}:
      False{}
    case ReplyParts{False{}, False{}, False{}, False{}, True{}}:
      False{}
    case ReplyParts{False{}, False{}, False{}, False{}, False{}}:
      True{}

# Steering eligibility (`Orchestrator.steerOrQueue()`).
# Requires: steering enabled, non-scheduled, no attachments, empty queue,
# mentions match active speaker(s), currently in a team turn, CLI supports steering,
# and team checks are not holding.
def can_steer(
  steer_on: Bool,
  is_scheduled: Bool,
  has_attachments: Bool,
  queue_empty: Bool,
  in_team_turn: Bool,
  cli_supports_steer: Bool,
  mentions_match: Bool,
  checks_hold: Bool
) -> Bool:
  Bool.and(steer_on,
    Bool.and(Bool.not(is_scheduled),
      Bool.and(Bool.not(has_attachments),
        Bool.and(queue_empty,
          Bool.and(in_team_turn,
            Bool.and(cli_supports_steer,
              Bool.and(mentions_match, Bool.not(checks_hold))))))))

# After the lifecycle and team-design checks, queue start eligibility (`Orchestrator.startQueued()`).
def can_start_queued(
  was_stopped: Bool,
  has_waiting_queue: Bool,
  is_paused: Bool,
  checks_blocking: Bool,
  has_scheduled_queued: Bool
) -> Bool:
  Bool.and(Bool.not(was_stopped),
    Bool.and(has_waiting_queue,
      Bool.and(Bool.not(is_paused),
        Bool.or(Bool.not(checks_blocking), has_scheduled_queued))))

# Queue capacity check (max 20 queued messages).
def can_enqueue(queue_len: Nat) -> Bool:
  Nat.is_lt(queue_len, 20n)

# Answering a `<steps>` card (`Orchestrator.answerSteps()`).
# Refused (409) whenever the conversation is busy, reviewing, not waiting on this card,
# or the card was already answered.
def can_answer_steps_card(
  is_busy: Bool,
  is_reviewing: Bool,
  is_waiting_on_card: Bool,
  already_answered: Bool
) -> Bool:
  Bool.and(Bool.not(is_busy),
    Bool.and(Bool.not(is_reviewing),
      Bool.and(is_waiting_on_card, Bool.not(already_answered))))

# Whether a finished reply's member is asked once more, in the same reply (`asksAgain()` in src/server/handoffGaps.ts,
# `Orchestrator.turn()`): never once its run was stopped, nor without the session it resumes; for a project block
# Harness Relay did not send or apply (`undone`, `applyTaskOps()`) in any run, and for the cards the reply left out
# (`card_gaps`, `handoffGaps()`) only where someone may answer them (not an unattended run, an automation's that asks
# nothing). The run that asks is the reply's last: what it leaves is said, never asked again (`still_undone` in
# bend/projects.bend).
def asks_again(stopped: Bool, has_session: Bool, unattended: Bool, card_gaps: Bool, undone: Bool) -> Bool:
  match stopped:
    case True{}:
      False{}
    case False{}:
      match has_session:
        case False{}:
          False{}
        case True{}:
          match undone:
            case True{}:
              True{}
            case False{}:
              Bool.and(card_gaps, Bool.not(unattended))

# What keeps a hand-off card (a fixed command proposed, a command for the user to run) from being acted on from its card
# (`handoffCardBlock()` in src/server/handoffGaps.ts, `Orchestrator.takeHandoffs()`): native Windows, where Harness
# Relay's own sandbox does not run; an automation's run, which nobody watched. Each run of the reply (its own, and the one
# asking it again for what it left out) takes its cards with the reply's run's `from_automation`, so that no run of an
# automation's opens one (checked in test/bend-verify.test.ts against the orchestrator's calls).
type CardBlock is Data:
  CardOpen{}
  CardBlockedWindows{}
  CardBlockedAutomation{}

def handoff_card_block(native_windows: Bool, from_automation: Bool) -> CardBlock:
  match native_windows from_automation:
    case True{} _:
      CardBlockedWindows{}
    case False{} True{}:
      CardBlockedAutomation{}
    case False{} False{}:
      CardOpen{}

# Mirrors `wakesBefore()` in src/server/handoffGaps.ts: the chats a finished reply's project messages name are woken before
# the run that asks it again only when none of its project blocks is asked for again (`asks_blocks`: `asks_again` on its
# blocks alone), so that none starts on part of what it was sent.
def wakes_before(asks_blocks: Bool) -> Bool:
  Bool.not(asks_blocks)

# Mirrors `wakesAfter()`: they are woken once the asking is done when its blocks were asked for again, whatever became of
# that run (what the reply sent goes all the same), and when it asked for cards alone (`asked`) and that run finished
# (`repaired`), for what it sent then.
def wakes_after(asks_blocks: Bool, asked: Bool, repaired: Bool) -> Bool:
  Bool.or(asks_blocks, Bool.and(asked, repaired))

# Where a reply's turn stands with its project blocks (`Orchestrator.turn()`): its blocks just taken (`ReplyTaken`), the
# run that asks it again (`ReplyAsking`), or its wake settled (`ReplySettled`: woken, or owed no more however its turn ended).
type ReplyStage is Data:
  ReplyTaken{}
  ReplyAsking{}
  ReplySettled{}

# Mirrors `Store.holdSending()` / `Orchestrator.doneSending()`: a reply sends from when its blocks are taken until its wake
# is settled, so through the run that asks it again only when its blocks are asked for again (`asks_blocks`): its wake
# owed then (`wakes_before` false) and its messages still to come. Asked for cards alone, its wake went before that run.
# What it sends meanwhile waits for it (`hold_on_send` in bend/projects.bend).
def reply_sending(asks_blocks: Bool, stage: ReplyStage) -> Bool:
  match stage:
    case ReplyTaken{}:
      True{}
    case ReplyAsking{}:
      asks_blocks
    case ReplySettled{}:
      False{}

# Reviewing a lead review's replies again from its card (`mayReviewAgain()` in src/shared/review.ts,
# `Orchestrator.reviewAgain()`): the user's click, never Relay's own. Only for a review that failed or was
# skipped (`unfinished`) and ends the chat (`last`), while the team does not work, waits for no answer of the
# user's and has no message queued: never a review-only run beside or ahead of a run of the team's own.
def review_again_allowed(
  busy: Bool,
  paused: Bool,
  queue_empty: Bool,
  unfinished: Bool,
  last: Bool
) -> Bool:
  match busy:
    case True{}:
      False{}
    case False{}:
      match paused:
        case True{}:
          False{}
        case False{}:
          match queue_empty:
            case False{}:
              False{}
            case True{}:
              Bool.and(unfinished, last)

# Auto-team design trigger (`Orchestrator.designs()`).
# Designs when auto_team is on AND either there is no team yet, or it's a fresh human
# question (not a retry, schedule, queued follow-up, confirmation, pause answer, or @mention).
def should_design_team(
  auto_team: Bool,
  has_team: Bool,
  keep_team: Bool,
  is_scheduled: Bool,
  answers_pause: Bool,
  has_mentions: Bool
) -> Bool:
  match auto_team:
    case False{}:
      False{}
    case True{}:
      match has_team:
        case False{}:
          Bool.not(answers_pause)
        case True{}:
          Bool.and(Bool.not(keep_team),
            Bool.and(Bool.not(is_scheduled),
              Bool.and(Bool.not(answers_pause), Bool.not(has_mentions))))

# A skill the user picked with `/` (`skillMayStart()` in orchestrator.ts, `Orchestrator.send()`): for one
# member, now. Refused (409) while the team works (or is set up, its design waits, the lead agent reviews),
# waits for the user's answer or has messages in the queue, so it is never queued nor steered; refused as
# an answer to a card or a "stop and ask this instead", with another recipient (a follow-up, `only`,
# `soleMember`, a lead-written opening, an interactive reply's answer), without text or files, and for a
# member that does not have the skill now.
def skill_starts_now(
  busy: Bool,
  paused: Bool,
  queue_empty: Bool,
  answers_or_interrupts: Bool,
  other_recipient: Bool,
  has_content: Bool,
  member_has_skill: Bool
) -> Bool:
  match busy:
    case True{}:
      False{}
    case False{}:
      match paused:
        case True{}:
          False{}
        case False{}:
          match queue_empty:
            case False{}:
              False{}
            case True{}:
              match answers_or_interrupts:
                case True{}:
                  False{}
                case False{}:
                  match other_recipient:
                    case True{}:
                      False{}
                    case False{}:
                      Bool.and(has_content, member_has_skill)

# Whether a run designs the team first (`Orchestrator.designs()` and `start()`): never for a run that is one
# member's (a picked skill's `only`, a directed follow-up, a chat's team of one); always for a message the user
# sent with several skills (`StartOptions.skillsDesign`: the lead member arranges the team and gives each to a
# member, with auto team or a team set by hand, whatever team there is, @mentions included); otherwise as
# `should_design_team`.
def run_designs(
  one_member: Bool,
  several_skills: Bool,
  auto_team: Bool,
  has_team: Bool,
  keep_team: Bool,
  is_scheduled: Bool,
  answers_pause: Bool,
  has_mentions: Bool
) -> Bool:
  match one_member:
    case True{}:
      False{}
    case False{}:
      match several_skills:
        case True{}:
          True{}
        case False{}:
          should_design_team(auto_team, has_team, keep_team, is_scheduled, answers_pause, has_mentions)

# How many rounds a run has (`Orchestrator.schedule()`): one for a run that is one member's, else the
# conversation's rounds.
def run_rounds(one_member: Bool, rounds: Nat) -> Nat:
  match one_member:
    case True{}:
      1n
    case False{}:
      rounds

# Whether a relay reply's @mentions hand the floor on (`relayHandsOff()`): only from a reply that spoke, and
# never in a directed run (a follow-up's, or a picked skill's).
def relay_hands_off(spoke: Bool, follow_up: Bool, direct: Bool) -> Bool:
  Bool.and(spoke, Bool.and(Bool.not(follow_up), Bool.not(direct)))

# Whether a member starts a relay run (`relayStarters()`, `Orchestrator.schedule()`): one the message @mentions, or
# one its several skills are for that has not answered it yet (`skilledToStart()`), as an @mentioned one does; else,
# when nobody is named either way, the leader alone. A member given a skill always gets a turn: the run has
# handoffs enough (`relay_hops`), and outside relay mode it takes part beside the members the message @mentions
# (`run_takes_part`).
def relay_member_starts(mentioned: Bool, skilled: Bool, anyone_named: Bool, leader: Bool) -> Bool:
  match mentioned:
    case True{}:
      True{}
    case False{}:
      match skilled:
        case True{}:
          True{}
        case False{}:
          match anyone_named:
            case True{}:
              False{}
            case False{}:
              leader

# Whether a member takes part in a run outside relay mode (`Orchestrator.schedule()`'s `participants`): when the
# message @mentions somebody, one it @mentions or one its several skills are for that has not answered it yet (never
# left out for an @mention); when it @mentions nobody, the whole team, each member with its skills.
def run_takes_part(mentioned: Bool, skilled: Bool, anyone_mentioned: Bool) -> Bool:
  relay_member_starts(mentioned, skilled, anyone_mentioned, True{})

# A relay run's handoffs (`relayHops()`, `Orchestrator.schedule()`'s `hopsLeft`): the team's `max_hops`, or, when
# the last of its starters given one of the question's skills starts at turn `last_skilled` (counted from 1; 0 when
# none is), that many: each member given a skill gets its turn however few the team's handoffs are.
def relay_hops(max_hops: Nat, last_skilled: Nat) -> Nat:
  match max_hops:
    case 0n:
      last_skilled
    case 1n+m:
      match last_skilled:
        case 0n:
          1n+m
        case 1n+k:
          1n+relay_hops(m, k)

# Whether a member given one of a question's several skills is still to answer it (`skilledToStart()`): given one
# the lead member did not leave unused, and no finished reply of its to that question; a reply stopped or failed is
# no answer, so Continue starts it again.
def skilled_still_to_answer(given: Bool, unused: Bool, finished_reply: Bool) -> Bool:
  Bool.and(given, Bool.and(Bool.not(unused), Bool.not(finished_reply)))

# Whether saving an automation may start the lead member's design for its several skills now
# (`Orchestrator.checkSkillsDesign()`): not while the team replies, a design waits for confirmation, a member
# waits for the user's answer, or messages wait in the queue. Refused, the save is too, before anything is written.
def lead_may_design_on_save(busy: Bool, plan_waits: Bool, paused: Bool, queued: Bool) -> Bool:
  Bool.not(Bool.or(busy, Bool.or(plan_waits, Bool.or(paused, queued))))

# Whether a run is direct (`Run.direct`): a picked skill's, or the run that resumes one after the member asked
# the user (`RunPause.direct`), so its answer stays that member's alone.
def run_direct(picked_skill: Bool, resumed: Bool, paused_direct: Bool) -> Bool:
  Bool.or(picked_skill, Bool.and(resumed, paused_direct))

# Whether the members that asked the user go on when the run resumes (`askersGoOn()`, `takePause`): always
# once answered; skipped (Continue, nothing posted) the others go on without them, but a direct run (a picked
# skill's, `RunPause.direct`) has no others, so its member goes on alone rather than the whole team afresh.
def askers_go_on(skipped: Bool, direct: Bool) -> Bool:
  Bool.or(Bool.not(skipped), direct)

# --- Recovering a failed turn (src/server/turnRecovery.ts, `Orchestrator.turn()`) ---------------------------

# The kind of a failed turn's error (`RunErrorKind`, `classifyRunError()`).
type ErrorKind is Data:
  KConnection{}
  KOverloaded{}
  KRateLimit{}
  KUsageLimit{}
  KModel{}
  KAuth{}
  KOther{}

# What a turn does after a failed attempt (`RecoveryStep`).
type RecoveryStep is Data:
  StepRetry{}
  StepSwitch{}
  StepFail{}

# Whether a retry on the same model may help (`RETRIED_KINDS`): a connection error, an overloaded service, a rate
# limit. A usage limit, a model that is not available or a sign-in never passes by itself.
def is_retried(k: ErrorKind) -> Bool:
  match k:
    case KConnection{}:
      True{}
    case KOverloaded{}:
      True{}
    case KRateLimit{}:
      True{}
    case KUsageLimit{}:
      False{}
    case KModel{}:
      False{}
    case KAuth{}:
      False{}
    case KOther{}:
      False{}

def is_retry(s: RecoveryStep) -> Bool:
  match s:
    case StepRetry{}:
      True{}
    case StepSwitch{}:
      False{}
    case StepFail{}:
      False{}

def is_switch(s: RecoveryStep) -> Bool:
  match s:
    case StepRetry{}:
      False{}
    case StepSwitch{}:
      True{}
    case StepFail{}:
      False{}

def switch_if(b: Bool) -> RecoveryStep:
  match b:
    case True{}:
      StepSwitch{}
    case False{}:
      StepFail{}

def retry_or_switch(retry: Bool, switch: Bool) -> RecoveryStep:
  match retry:
    case True{}:
      StepRetry{}
    case False{}:
      switch_if(switch)

# By the error's kind: a retry while retries are left for a kind that passes, else a move to another model or
# account while moves are left and one is there; never for an error of no known kind (`SWITCHED_KINDS`).
def step_for(k: ErrorKind, retries_left: Bool, switches_left: Bool, has_fallback: Bool) -> RecoveryStep:
  match k:
    case KConnection{}:
      retry_or_switch(retries_left, Bool.and(has_fallback, switches_left))
    case KOverloaded{}:
      retry_or_switch(retries_left, Bool.and(has_fallback, switches_left))
    case KRateLimit{}:
      retry_or_switch(retries_left, Bool.and(has_fallback, switches_left))
    case KUsageLimit{}:
      switch_if(Bool.and(has_fallback, switches_left))
    case KModel{}:
      switch_if(Bool.and(has_fallback, switches_left))
    case KAuth{}:
      switch_if(Bool.and(has_fallback, switches_left))
    case KOther{}:
      StepFail{}

# `recoveryStep()` with its limits compared: never once the run was stopped, never where what the member already
# said would be said twice (it said something and has no session to carry on in), else by the error's kind.
def recovery_decision(
  k: ErrorKind,
  aborted: Bool,
  said: Bool,
  can_continue: Bool,
  retries_left: Bool,
  switches_left: Bool,
  has_fallback: Bool
) -> RecoveryStep:
  match aborted:
    case True{}:
      StepFail{}
    case False{}:
      match said:
        case True{}:
          match can_continue:
            case False{}:
              StepFail{}
            case True{}:
              step_for(k, retries_left, switches_left, has_fallback)
        case False{}:
          step_for(k, retries_left, switches_left, has_fallback)

# `recoveryStep()`: the retries and moves a turn made so far against `turnRetries` and `modelSwitches`.
def recovery_step(
  k: ErrorKind,
  aborted: Bool,
  said: Bool,
  can_continue: Bool,
  retries: Nat,
  retry_limit: Nat,
  switches: Nat,
  switch_limit: Nat,
  has_fallback: Bool
) -> RecoveryStep:
  recovery_decision(k, aborted, said, can_continue, Nat.is_lt(retries, retry_limit), Nat.is_lt(switches, switch_limit), has_fallback)

# A count at or past a limit, as the laws say it: the limit and `over` more (`limit + over`).
def past_limit(limit: Nat, over: Nat) -> Nat:
  match limit:
    case 0n:
      over
    case 1n+p:
      1n+past_limit(p, over)

# The retries and moves a turn made, after a step (`Orchestrator.turn()`'s loop): a retry counts one more retry, a
# move one more move and never gives the retries back, so at most 1 + turnRetries + modelSwitches attempts, and one
# more in a fresh session for an error of no known kind (`fresh_session_retry`).
type Tries is Data:
  Tries{retries: Nat, switches: Nat}

def tries_after(s: RecoveryStep, retries: Nat, switches: Nat) -> Tries:
  match s:
    case StepRetry{}:
      Tries{1n+retries, switches}
    case StepSwitch{}:
      Tries{retries, 1n+switches}
    case StepFail{}:
      Tries{retries, switches}

def retries_of(t: Tries) -> Nat:
  match t:
    case Tries{r, _}:
      r

def switches_of(t: Tries) -> Nat:
  match t:
    case Tries{_, s}:
      s

# For which kinds a fresh session is tried: at once for an error of no known kind (never retried otherwise), and for
# a kind retried once a retry of it in the session failed too (`retried_before`), as that retry; never for a plan's
# limit, a model or a sign-in, which another session does not help.
def fresh_for(k: ErrorKind, retried_before: Bool) -> Bool:
  match k:
    case KConnection{}:
      retried_before
    case KOverloaded{}:
      retried_before
    case KRateLimit{}:
      retried_before
    case KUsageLimit{}:
      False{}
    case KModel{}:
      False{}
    case KAuth{}:
      False{}
    case KOther{}:
      True{}

# Whether a failing turn may move to another model of the account it ran on (`fallbackChoices()`): never from a model
# on one of the user's model connections (each request paid for), only on an account a turn may move to (never one
# billed by use, where another model may cost more), only for a model named (a default not named could be the same
# model), and never from a model of no known maker on a CLI that runs several makers' (`MULTI_MAKER_CLIS`).
def moves_models(on_connection: Bool, movable: Bool, named: Bool, maker_known: Bool, multi_maker: Bool) -> Bool:
  Bool.and(Bool.not(on_connection), Bool.and(movable, Bool.and(named, Bool.or(maker_known, Bool.not(multi_maker)))))

# Whether it may move to another account: never from a model connection, where another account changes nothing, and
# only to one a turn may move to (`movableAccounts()`: never signed out nor billed by use).
def moves_to_account(on_connection: Bool, target_movable: Bool) -> Bool:
  Bool.and(Bool.not(on_connection), target_movable)

# Whether a failed attempt is tried once more in a fresh session (`freshSessionRetry()`): on a resumed session that
# may be what fails, only when the member said nothing yet, once a turn, for the kinds `fresh_for` names.
def fresh_session_retry(k: ErrorKind, resumed: Bool, said: Bool, already: Bool, retried_before: Bool) -> Bool:
  Bool.and(resumed, Bool.and(Bool.not(said), Bool.and(Bool.not(already), fresh_for(k, retried_before))))

# Whether a run a stop of Harness Relay cut off carries on by itself at the next start (`resumesAfterRestart()`):
# while it carried on fewer times in a row than `restartResumes`.
def resumes_after_restart(resumes: Nat, limit: Nat) -> Bool:
  Nat.is_lt(resumes, limit)

# --- P2 B12: Single global run concurrency admission gate & human-wait seat yielding ---

type RunEntryKind is Data:
  EntryUser{}
  EntrySchedule{}
  EntryEvent{}
  EntryWebhook{}
  EntryTaskWake{}
  EntryJobWake{}
  EntryFollowUp{}
  EntryResume{}
  EntryExternalBot{}

# Mirrors `admitRun()` in `src/shared/runAdmission.ts`:
# ALL entry points — including `EntryFollowUp{}` (rejecting N16 bypass) — obey the exact same limit.
def admit_run(limit_zero: Bool, has_seat: Bool, under_limit: Bool, entry: RunEntryKind) -> Bool:
  match limit_zero:
    case True{}:
      True{}
    case False{}:
      match has_seat:
        case True{}:
          True{}
        case False{}:
          under_limit

# Mirrors `shouldYieldSeat()` in `src/shared/runAdmission.ts`:
# Waiting on human approval or `waiting_user` immediately yields the concurrency seat.
def should_yield_seat(waiting_approval: Bool, waiting_user: Bool) -> Bool:
  Bool.or(waiting_approval, waiting_user)
