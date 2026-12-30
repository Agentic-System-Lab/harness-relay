import Base

# Formal model of open-source coding agent dry-run model connection tests
# (`src/shared/openDryRun.ts`, `src/server/openDryRun.ts`, `src/server/app.ts`,
# `src/web/components/SettingsPage.tsx`):
# 1. Pre-flight admission gate (`open_dry_run_gate`): only implemented open-source agents may run,
#    with single-flight concurrency per provider (HTTP 409 while busy).
# 2. Least-privilege execution policy (`open_dry_run_policy`): always read-only (OS sandboxed,
#    fail-closed), isolated empty working directory, ephemeral state folder, no MCP servers, no
#    native extensions/skills/hooks, no permission approvals, and saved binary path only.
# 3. Outcome classification (`open_dry_run_outcome` / `is_dry_run_ok`): success (`DryRunOk`) is
#    strictly impossible without a model, configured backend, sandbox passing, non-cancellation,
#    non-timeout, CLI success, and a non-empty model reply.
# 4. Settings button enablement (`open_dry_run_button_enabled`): requires installed, new-enough
#    CLI, configured backend, and idle dry-run state; paused members remain testable before resuming.

type DryRunGate is Data:
  GateAllowed{}
  GateNotOpen{}
  GateNotImplemented{}
  GateBusy{}

def open_dry_run_gate(is_open: Bool, implemented: Bool, busy: Bool) -> DryRunGate:
  match is_open implemented busy:
    case False{} _ _:
      GateNotOpen{}
    case True{} False{} _:
      GateNotImplemented{}
    case True{} True{} True{}:
      GateBusy{}
    case True{} True{} False{}:
      GateAllowed{}

def gate_is_allowed(g: DryRunGate) -> Bool:
  match g:
    case GateAllowed{}:
      True{}
    case _:
      False{}

type DryRunPerm is Data:
  DryRunReadOnly{}
  DryRunEdit{}
  DryRunFull{}

type DryRunPolicy is Data:
  DryRunPolicy{
    permission: DryRunPerm,
    isolated_cwd: Bool,
    ephemeral_state: Bool,
    allow_mcp: Bool,
    allow_native: Bool,
    allow_approvals: Bool,
    use_saved_bin_only: Bool
  }

def open_dry_run_policy() -> DryRunPolicy:
  DryRunPolicy{
    DryRunReadOnly{},
    True{},
    True{},
    False{},
    False{},
    False{},
    True{}
  }

def policy_is_safe(p: DryRunPolicy) -> Bool:
  match p:
    case DryRunPolicy{DryRunReadOnly{}, True{}, True{}, False{}, False{}, False{}, True{}}:
      True{}
    case _:
      False{}

type DryRunOutcome is Data:
  DryRunOk{}
  DryRunMissingModel{}
  DryRunMissingBackend{}
  DryRunSandboxRefused{}
  DryRunCancelled{}
  DryRunTimeout{}
  DryRunCliError{}
  DryRunEmptyReply{}

def outcome_after_sandbox(cancelled: Bool, timed_out: Bool, cli_ok: Bool, has_reply: Bool) -> DryRunOutcome:
  match cancelled timed_out cli_ok has_reply:
    case True{} _ _ _:
      DryRunCancelled{}
    case False{} True{} _ _:
      DryRunTimeout{}
    case False{} False{} False{} _:
      DryRunCliError{}
    case False{} False{} True{} False{}:
      DryRunEmptyReply{}
    case False{} False{} True{} True{}:
      DryRunOk{}

def open_dry_run_outcome(
  has_model: Bool,
  has_backend: Bool,
  sandbox_ok: Bool,
  cancelled: Bool,
  timed_out: Bool,
  cli_ok: Bool,
  has_reply: Bool
) -> DryRunOutcome:
  match has_model has_backend sandbox_ok:
    case False{} _ _:
      DryRunMissingModel{}
    case True{} False{} _:
      DryRunMissingBackend{}
    case True{} True{} False{}:
      DryRunSandboxRefused{}
    case True{} True{} True{}:
      outcome_after_sandbox(cancelled, timed_out, cli_ok, has_reply)

def is_dry_run_ok(o: DryRunOutcome) -> Bool:
  match o:
    case DryRunOk{}:
      True{}
    case _:
      False{}

# Settings -> Members button enablement (pausing a member never blocks testing its model connection).
def open_dry_run_button_enabled(installed: Bool, too_old: Bool, has_backend: Bool, running: Bool) -> Bool:
  Bool.and(installed, Bool.and(Bool.not(too_old), Bool.and(has_backend, Bool.not(running))))
