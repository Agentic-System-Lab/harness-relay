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
# (`handedBack()` in src/shared/handBack.ts): the user's own messages and their automation's, never what
# Relay sends by itself (`relayMade()`: a job's end, an automatic team-check fix, an agent's project wake, a
# lead-written exploration prompt). Mirrors the gates in `jobEnded()`, `startQueued()`, `startAutoFix()` and
# `wakeThread()`.
def goes_on_after_hand_back(origin: P.MessageOrigin) -> Bool:
  match origin:
    case P.OriginHuman{}:
      True{}
    case P.OriginUserTaskWake{}:
      True{}
    case P.OriginScheduled{}:
      True{}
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
