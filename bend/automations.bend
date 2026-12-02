import Base
import ./permissions.bend as P
import ./projects.bend as Pr

# Formal model of Harness Relay Schedules, Event Watchers, Tracked Goals, and Background Jobs.
# Mirrors src/server/scheduler.ts, src/server/watch.ts, src/server/jobs.ts, src/server/orchestrator.ts.

type ScheduleOutcome is Data:
  SchedSent{}
  SchedQueued{}
  SchedBusy{}
  SchedSkipped{}

# Schedule dispatch admission (`Orchestrator.sendScheduled()`).
def schedule_send_decision(
  has_confirmed_team: Bool,
  is_paused: Bool,
  designing_unconfirmed: Bool,
  has_queued_scheduled: Bool,
  queue_full: Bool,
  is_running: Bool
) -> ScheduleOutcome:
  match has_confirmed_team:
    case False{}:
      SchedSkipped{}
    case True{}:
      match is_paused:
        case True{}:
          SchedSkipped{}
        case False{}:
          match designing_unconfirmed:
            case True{}:
              SchedBusy{}
            case False{}:
              match has_queued_scheduled:
                case True{}:
                  SchedSkipped{}
                case False{}:
                  match queue_full:
                    case True{}:
                      SchedSkipped{}
                    case False{}:
                      match is_running:
                        case True{}:
                          SchedQueued{}
                        case False{}:
                          SchedSent{}

# Tracked goal retry eligibility (`Orchestrator.trackedRunEnded()` + `retryTracked()`).
# Capped at 3 retries (`attempts < 3n`); never retries if stopped, goal done,
# schedule switched off, queued, run-now, or webhook.
def can_retry_tracked(
  is_scheduled_tick: Bool,
  all_replies_failed: Bool,
  was_stopped: Bool,
  goal_done: Bool,
  schedule_enabled: Bool,
  was_queued: Bool,
  is_webhook: Bool,
  attempts: Nat
) -> Bool:
  Bool.and(is_scheduled_tick,
    Bool.and(all_replies_failed,
      Bool.and(Bool.not(was_stopped),
        Bool.and(Bool.not(goal_done),
          Bool.and(schedule_enabled,
            Bool.and(Bool.not(was_queued),
              Bool.and(Bool.not(is_webhook), Nat.is_lt(attempts, 3n))))))))

# File-watcher decision (`checkFiles()` in src/server/watch.ts).
type WatchAction is Data:
  WatchRecordOnly{}
  WatchFire{}

def file_watch_action(
  is_first_check: Bool,
  folder_in_use: Bool,
  writes_changed: Bool,
  team_wrote: Bool,
  has_settled_external_change: Bool
) -> WatchAction:
  match is_first_check:
    case True{}:
      WatchRecordOnly{}
    case False{}:
      match folder_in_use:
        case True{}:
          WatchRecordOnly{}
        case False{}:
          match writes_changed:
            case True{}:
              WatchRecordOnly{}
            case False{}:
              match team_wrote:
                case True{}:
                  WatchRecordOnly{}
                case False{}:
                  match has_settled_external_change:
                    case False{}:
                      WatchRecordOnly{}
                    case True{}:
                      WatchFire{}

# Background job admission (`JobManager` in src/server/jobs.ts + `Orchestrator`).
def can_start_job(
  jobs_enabled: Bool,
  is_native_windows: Bool,
  perm: P.Permission,
  chat_running: Nat,
  chat_limit: Nat,
  total_running: Nat,
  server_limit: Nat
) -> Bool:
  match jobs_enabled:
    case False{}:
      False{}
    case True{}:
      match is_native_windows:
        case True{}:
          False{}
        case False{}:
          match perm:
            case P.ReadOnly{}:
              False{}
            case P.Edit{}:
              Bool.and(Nat.is_lt(chat_running, chat_limit), Nat.is_lt(total_running, server_limit))
            case P.Full{}:
              Bool.and(Nat.is_lt(chat_running, chat_limit), Nat.is_lt(total_running, server_limit))

# Consecutive job wakes counter (`jobWakesInARow()` in src/server/jobs.ts).
# Must skip BOTH `AutoFix` AND `AgentTaskWake` so project wakes and job wakes
# can NEVER reset each other into an unbounded autonomous loop!
def job_wakes_in_a_row(msgs_rev: List<&2, Pr.WakeMsg>) -> Nat:
  match msgs_rev:
    case Nil{}:
      0n
    case Con{Pr.MsgJobWake{}, rest}:
      1n+job_wakes_in_a_row(rest)
    case Con{Pr.MsgAutoFix{}, rest}:
      job_wakes_in_a_row(rest)
    case Con{Pr.MsgAgentTaskWake{}, rest}:
      job_wakes_in_a_row(rest)
    case Con{Pr.MsgAgentOrSystem{}, rest}:
      job_wakes_in_a_row(rest)
    case Con{Pr.MsgHuman{}, _}:
      0n
    case Con{Pr.MsgUserTaskWake{}, _}:
      0n

# Whether a completed background job may wake its member.
def can_wake_after_job(
  wake_requested: Bool,
  was_stopped: Bool,
  chat_deleting: Bool,
  wakes_so_far: Nat,
  wake_limit: Nat
) -> Bool:
  Bool.and(wake_requested,
    Bool.and(Bool.not(was_stopped),
      Bool.and(Bool.not(chat_deleting), Nat.is_lt(wakes_so_far, wake_limit))))
