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
          True{}
        case True{}:
          Bool.and(Bool.not(keep_team),
            Bool.and(Bool.not(is_scheduled),
              Bool.and(Bool.not(answers_pause), Bool.not(has_mentions))))
