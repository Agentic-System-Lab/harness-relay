import Base

# Formal model of Harness Relay Team Checks, Hooks, Auto-fix, and Parallel Apply Gates.
# Mirrors src/server/checks.ts, src/server/checkCommands.ts, src/shared/checks.ts, src/server/hooks.ts.

type CheckStatus is Data:
  CheckPassed{}
  CheckFailed{}
  CheckError{}
  CheckNA{}
  CheckNotRun{}

# Whether a check status holds the queue / blocks applying a parallel result (`blocking()`).
def is_blocking(s: CheckStatus) -> Bool:
  match s:
    case CheckFailed{}:
      True{}
    case CheckError{}:
      True{}
    case CheckPassed{}:
      False{}
    case CheckNA{}:
      False{}
    case CheckNotRun{}:
      False{}

# A blocking result needs attention unless it only waits for configuration review.
def needs_fix(s: CheckStatus, config_held: Bool) -> Bool:
  Bool.and(is_blocking(s), Bool.not(config_held))

# Classification of a check command execution (`runCheckCommand()` + `sandboxDenial()`).
type CommandExecResult is Data:
  CmdExitZero{}
  CmdExitNonZero{}
  CmdExit127{}
  CmdTimedOut{}
  CmdSandboxDenied{}
  CmdStopped{}
  CmdPlatformUnsupported{}

def classify_command_check(r: CommandExecResult) -> CheckStatus:
  match r:
    case CmdExitZero{}:
      CheckPassed{}
    case CmdExitNonZero{}:
      CheckFailed{}
    case CmdExit127{}:
      CheckError{}
    case CmdTimedOut{}:
      CheckError{}
    case CmdSandboxDenied{}:
      CheckError{}
    case CmdStopped{}:
      CheckNotRun{}
    case CmdPlatformUnsupported{}:
      CheckNotRun{}

def is_check_failed(s: CheckStatus) -> Bool:
  match s:
    case CheckFailed{}:
      True{}
    case _:
      False{}

# Config-change confirmation gate (`heldGate()`): once a run touches check/test config,
# check commands do NOT run unconfirmed (including in subsequent runs) until confirmed or skipped.
def commands_may_run_with_gate(
  config_changed_now: Bool,
  prev_gate_held: Bool,
  user_confirmed: Bool,
  prev_skipped: Bool
) -> Bool:
  match config_changed_now prev_gate_held user_confirmed prev_skipped:
    case _ _ True{} _:
      True{}
    case True{} _ False{} _:
      False{}
    case False{} True{} False{} False{}:
      False{}
    case False{} _ False{} _:
      True{}

# Team checks auto-fix eligibility (`Orchestrator.finishChecks()` + `startAutoFix()`).
# Capped at CHECK_LIMITS.autoFixes (3), only for genuine team failures,
# and never when user waits in queue, paused, stopped, or unattended.
def auto_fix_for_status(nf: Bool, attempts: Nat) -> Bool:
  match nf:
    case True{}:
      Nat.is_lt(attempts, 3n)
    case False{}:
      False{}

def can_auto_fix(
  auto_fix_on: Bool,
  status: CheckStatus,
  attempts: Nat,
  is_paused: Bool,
  user_waits: Bool,
  was_stopped: Bool,
  unattended: Bool
) -> Bool:
  Bool.and(auto_fix_on,
    Bool.and(Bool.not(is_paused),
      Bool.and(Bool.not(user_waits),
        Bool.and(Bool.not(was_stopped),
          Bool.and(Bool.not(unattended), auto_fix_for_status(is_check_failed(status), attempts))))))

# The end of a run with team checks to fix (`autoFixStep()` in src/shared/checks.ts), at the live limit
# (`checkAutoFixes`, 1 to 20): sent back to the team by itself while below it and `can_auto_fix` holds (its own cap
# set aside), never once Harness Relay has handed the chat back to the user (`handedBack()`).
def auto_fix_starts(
  auto_fix_on: Bool,
  status: CheckStatus,
  attempts: Nat,
  limit: Nat,
  is_paused: Bool,
  user_waits: Bool,
  was_stopped: Bool,
  unattended: Bool,
  handed_back: Bool
) -> Bool:
  Bool.and(Bool.not(handed_back),
    Bool.and(Nat.is_lt(attempts, limit), can_auto_fix(auto_fix_on, status, 0n, is_paused, user_waits, was_stopped, unattended)))

# The fixes ran out: what would be sent back but for the limit hands the chat back to the user instead, once
# (not when it is handed back already), with a note of `handBack: 'checks'`.
def auto_fix_gives_up(
  auto_fix_on: Bool,
  status: CheckStatus,
  attempts: Nat,
  limit: Nat,
  is_paused: Bool,
  user_waits: Bool,
  was_stopped: Bool,
  unattended: Bool,
  handed_back: Bool
) -> Bool:
  Bool.and(Bool.not(handed_back),
    Bool.and(Bool.not(Nat.is_lt(attempts, limit)), can_auto_fix(auto_fix_on, status, 0n, is_paused, user_waits, was_stopped, unattended)))

# Before-hook evaluation (`TurnHooks` in src/server/hooks.ts): strictly fail-closed.
type HookExec is Data:
  HookExitZero{}
  HookExitNonZero{}
  HookTimedOut{}
  HookFailedToRun{}
  HookOversizeCall{}
  HookStopped{}

type HookDecision is Data:
  HookAllow{}
  HookDeny{}

def before_hook_decision(h: HookExec) -> HookDecision:
  match h:
    case HookExitZero{}:
      HookAllow{}
    case HookExitNonZero{}:
      HookDeny{}
    case HookTimedOut{}:
      HookDeny{}
    case HookFailedToRun{}:
      HookDeny{}
    case HookOversizeCall{}:
      HookDeny{}
    case HookStopped{}:
      HookDeny{}

# Applying a parallel worktree result (`checkBeforeApply()`).
def can_apply_parallel(status: CheckStatus, skipped: Bool, user_force: Bool) -> Bool:
  match skipped user_force:
    case _ True{}:
      True{}
    case True{} False{}:
      True{}
    case False{} False{}:
      Bool.not(is_blocking(status))
