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

# Admission to the existing chat's team after command-only and new-chat dispatch are handled.
type TeamState is Data:
  TeamReady{}
  FirstTeamPending{}
  NoConfirmedTeam{}

def schedule_send_decision(
  team: TeamState, replying: Bool, paused: Bool, scheduled_queued: Bool, designing_unconfirmed: Bool,
  queue_full: Bool, otherwise_busy: Bool
) -> ScheduleOutcome:
  match team:
    case FirstTeamPending{}:
      SchedBusy{}
    case NoConfirmedTeam{}:
      SchedSkipped{}
    case TeamReady{}:
      match replying:
        case False{}:
          match paused:
            case True{}:
              SchedSkipped{}
            case False{}:
              match designing_unconfirmed otherwise_busy:
                case False{} False{}:
                  SchedSent{}
                case _ _:
                  SchedBusy{}
        case True{}:
          match scheduled_queued:
            case True{}:
              SchedSkipped{}
            case False{}:
              match designing_unconfirmed:
                case True{}:
                  SchedBusy{}
                case False{}:
                  match queue_full:
                    case True{}:
                      SchedSkipped{}
                    case False{}:
                      SchedQueued{}

# An automation's message with skills (`scheduledSkillSend()` in orchestrator.ts, `deliverScheduled()`): a skill
# is for its member now, so the message is never queued: while the team replies or messages wait in the queue it
# is tried again later (busy); while a member waits for the user's answer it is skipped, as any scheduled message.
def scheduled_skill_send(replying: Bool, queued: Bool, paused: Bool) -> ScheduleOutcome:
  match replying:
    case True{}:
      SchedBusy{}
    case False{}:
      match queued paused:
        case _ True{}:
          SchedSkipped{}
        case True{} False{}:
          SchedBusy{}
        case False{} False{}:
          SchedSent{}

# An automation that opens a new chat each time (`newChatSkillSend()` in orchestrator.ts, `deliverScheduled()`): its
# chat copies the team as it is now, so with several skills it waits while the lead member designs the team for them
# (busy, tried again), whose members they go to; otherwise it always goes, as its own chat's run, queue or pause hold
# nothing up there. Never queued.
def new_chat_skill_send(several: Bool, designing: Bool) -> ScheduleOutcome:
  match several designing:
    case True{} True{}:
      SchedBusy{}
    case _ _:
      SchedSent{}

# Whether saving an automation has the lead member design the team for its skills (`scheduleSkillsDesign()` in
# src/shared/skills.ts, `PUT …/schedule`, `designForSchedule()`): several, as a message's several always are, one of
# them new to it (`adds_skill`; the same set again, or one taken out, keeps its members), whoever set the team. Its
# runs never design (nobody may be there to confirm it): `schedule_send_decision` sends to the team there is.
def schedule_save_designs(several: Bool, adds_skill: Bool) -> Bool:
  match several:
    case True{}:
      adds_skill
    case False{}:
      False{}

# What saving an automation does (`saveSchedule()` in src/server/app.ts): saved; saved, then the lead member's
# design for its skills started; or, when it designs and the lead member may not now (`lead_may_design_on_save` in
# orchestrator.bend), refused before anything is written.
type ScheduleSave is Data:
  ScheduleSaved{}
  ScheduleSavedDesigning{}
  ScheduleSaveRefused{}

def schedule_save(designs: Bool, lead_may_design: Bool) -> ScheduleSave:
  match designs:
    case False{}:
      ScheduleSaved{}
    case True{}:
      match lead_may_design:
        case True{}:
          ScheduleSavedDesigning{}
        case False{}:
          ScheduleSaveRefused{}

# Whether an outcome queued the message.
def is_queued(o: ScheduleOutcome) -> Bool:
  match o:
    case SchedQueued{}:
      True{}
    case _:
      False{}

# Retry admission for a completed tracked run, before comparing its next scheduled time.
# A queued schedule keeps its tracked run identity. A one-time schedule switches off at dispatch.
def can_retry_tracked(
  was_stopped: Bool, is_external_event: Bool, attempts: Nat,
  scheduler_tick: Bool, all_replies_failed: Bool, goal_done: Bool,
  owns_in_flight_run: Bool, enabled: Bool, is_once: Bool
) -> Bool:
  match was_stopped is_external_event:
    case True{} _:
      False{}
    case False{} True{}:
      False{}
    case False{} False{}:
      Bool.and(Nat.is_lt(attempts, 3n),
        Bool.and(scheduler_tick,
          Bool.and(all_replies_failed,
            Bool.and(Bool.not(goal_done),
              Bool.and(owns_in_flight_run, Bool.or(enabled, is_once))))))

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
    case Con{Pr.MsgScheduled{}, _}:
      0n
    case Con{Pr.MsgSuggested{}, _}:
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

# Automation dispatch modes (`Orchestrator.trySendScheduled()`): in-chat, new chat, or fixed command only.
type ScheduleMode is Data:
  ModeInChat{}
  ModeNewChat{}
  ModeCommandOnly{}

# Unified pre-dispatch conversation brake gate (`Orchestrator.scheduleBrake()`): applies equally to
# ALL modes (in-chat, `newChat`, AND `commandOnly`) before any fixed command runs, any new chat opens,
# or any scheduled message is posted.
def schedule_brake_allows(
  mode: ScheduleMode,
  act_outdated: Bool,
  paused: Bool,
  stopped: Bool,
  handed_back: Bool,
  by_user: Bool,
  budget_exceeded: Bool
) -> Bool:
  match act_outdated:
    case True{}:
      False{}
    case False{}:
      match paused:
        case True{}:
          False{}
        case False{}:
          match stopped handed_back by_user:
            case True{} _ False{}:
              False{}
            case _ True{} False{}:
              False{}
            case _ _ _:
              Bool.not(budget_exceeded)

# Automation health gate (A1, `nextScheduleHealth()` in src/shared/schedule.ts):
# Trips the circuit breaker when consecutive failures reach or exceed `limit`.
def schedule_health_trips(is_failed: Bool, prev_failures: Nat, limit: Nat) -> Bool:
  match is_failed:
    case False{}:
      False{}
    case True{}:
      Bool.not(Nat.is_lt(1n+prev_failures, limit))

# Automation idle hibernation gate (D3, `shouldHibernateIdle()` in src/shared/schedule.ts):
# Hibernates ONLY when BOTH consecutive unattended runs reach `max_runs` AND elapsed idle days reach threshold.
def schedule_idle_hibernates(runs_reached: Bool, idle_elapsed: Bool) -> Bool:
  Bool.and(runs_reached, idle_elapsed)

# `commandOnly` inbox/alert status mapping (C1, `commandOnlyAlertKind()` in src/shared/notify.ts):
# `CmdPassed` produces no alert; `CmdNews`, `CmdChanged`, and `CmdFailed` all notify the inbox/alerts.
type CmdOnlyStatus is Data:
  CmdPassed{}
  CmdNews{}
  CmdChanged{}
  CmdFailed{}

def command_only_notifies(s: CmdOnlyStatus) -> Bool:
  match s:
    case CmdPassed{}:
      False{}
    case CmdNews{}:
      True{}
    case CmdChanged{}:
      True{}
    case CmdFailed{}:
      True{}

# Quiet hours push deferral gate (D1, `quietHoursDefers()` in src/shared/notify.ts):
# Urgent human-action alerts (`is_urgent == True{}`) are NEVER deferred by quiet hours;
# non-urgent alerts are deferred while quiet hours are active.
def quiet_hours_defers(in_quiet: Bool, is_urgent: Bool) -> Bool:
  match in_quiet is_urgent:
    case _ True{}:
      False{}
    case True{} False{}:
      True{}
    case False{} False{}:
      False{}

# Mirrors `repeatFailureStep()` in `src/shared/notify.ts` (RFC-003 B7):
# First occurrence of a failure key ALWAYS notifies; identical consecutive failure while `quiet_enabled` is silent.
def repeat_failure_notifies(quiet_enabled: Bool, same_as_prev: Bool) -> Bool:
  match quiet_enabled same_as_prev:
    case True{} True{}:
      False{}
    case _ _:
      True{}
