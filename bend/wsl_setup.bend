import Base

# Formal model of Windows desktop WSL2 guided install/update, UAC elevation boundary,
# auto-apply state transitions across reboot, and native Windows → WSL2 data migration safety.
# Mirrors:
#   - `desktop/src/wsl.ts` (`wslActionFor`, `migrationGate`, `afterWslSetupCommand`, `serverRuntime`, `rebootFailureOutcome`)
#   - `desktop/src/wslMigrate.ts` (`migrateNativeDataToWsl`)

# --- 1. Guided action & UAC elevation boundary ------------------------------

type WslProblemKind is Data:
  ProbNone{}
  ProbNotInstalled{}
  ProbNotEnabled{}
  ProbOld{}
  ProbWsl1{}
  ProbVirtualization{}
  ProbFailed{}

type WslActionKind is Data:
  ActNone{}
  ActInstall{}
  ActUpdate{}
  ActUpgradeVersion{}
  ActSwitch{}

def wsl_action_for(prob: WslProblemKind) -> WslActionKind:
  match prob:
    case ProbVirtualization{}:
      ActNone{}
    case ProbNotInstalled{}:
      ActInstall{}
    case ProbNotEnabled{}:
      ActInstall{}
    case ProbOld{}:
      ActUpdate{}
    case ProbWsl1{}:
      ActUpgradeVersion{}
    case ProbFailed{}:
      ActSwitch{}
    case ProbNone{}:
      ActSwitch{}

def wsl_action_needs_admin(act: WslActionKind) -> Bool:
  match act:
    case ActInstall{}:
      True{}
    case ActUpdate{}:
      True{}
    case _:
      False{}

def wsl_action_needs_reboot(act: WslActionKind) -> Bool:
  match act:
    case ActInstall{}:
      True{}
    case _:
      False{}

# --- 2. Native Windows → WSL2 data migration safety gate --------------------

type MigrationGate is Data:
  MigAllow{}
  MigSkipNotRequested{}
  MigSkipNoSource{}
  MigRefuseTargetExists{}
  MigRefuseSourceBusy{}

# Single safety gate: NEVER overwrites an existing WSL2 relay.db, NEVER migrates while native
# server is still running, and ONLY migrates when the user explicitly opted in and source exists.
def wsl_migration_gate(
  requested: Bool,
  source_has_db: Bool,
  target_has_db: Bool,
  native_server_running: Bool
) -> MigrationGate:
  match requested source_has_db target_has_db native_server_running:
    case False{} _ _ _:
      MigSkipNotRequested{}
    case True{} False{} _ _:
      MigSkipNoSource{}
    case True{} True{} True{} _:
      MigRefuseTargetExists{}
    case True{} True{} False{} True{}:
      MigRefuseSourceBusy{}
    case True{} True{} False{} False{}:
      MigAllow{}

def is_migration_allowed(g: MigrationGate) -> Bool:
  match g:
    case MigAllow{}:
      True{}
    case _:
      False{}

# --- 3. Post-command auto-apply state transition ----------------------------

type WslTransition is Data:
  WslTrans{
    set_runtime_wsl: Bool,
    reboot_pending: Bool,
    migrate_pending: Bool,
    switch_now: Bool
  }

def is_runnable_action(act: WslActionKind) -> Bool:
  match act:
    case ActNone{}:
      False{}
    case _:
      True{}

def wsl_post_install_transition(
  act: WslActionKind,
  succeeded: Bool,
  needs_reboot: Bool,
  migrate_requested: Bool,
  source_has_db: Bool,
  target_has_db: Bool
) -> WslTransition:
  match act succeeded needs_reboot:
    case ActNone{} _ _:
      WslTrans{False{}, False{}, False{}, False{}}
    case _ False{} _:
      WslTrans{False{}, False{}, False{}, False{}}
    case ActInstall{} True{} True{}:
      WslTrans{
        True{},
        True{},
        Bool.and(migrate_requested, Bool.and(source_has_db, Bool.not(target_has_db))),
        False{}
      }
    case _ True{} _:
      WslTrans{
        True{},
        False{},
        Bool.and(migrate_requested, Bool.and(source_has_db, Bool.not(target_has_db))),
        True{}
      }

def trans_set_runtime_wsl(t: WslTransition) -> Bool:
  match t:
    case WslTrans{r, _, _, _}:
      r

def trans_reboot_pending(t: WslTransition) -> Bool:
  match t:
    case WslTrans{_, b, _, _}:
      b

def trans_migrate_pending(t: WslTransition) -> Bool:
  match t:
    case WslTrans{_, _, m, _}:
      m

def trans_switch_now(t: WslTransition) -> Bool:
  match t:
    case WslTrans{_, _, _, s}:
      s

# --- 4. Server runtime resolution (`serverRuntime`) -------------------------

type RuntimeChoice is Data:
  ChoiceNone{}
  ChoiceWsl{}
  ChoiceNative{}

type ResolvedRuntime is Data:
  RunWsl{}
  RunNative{}

def wsl_server_runtime(
  is_windows: Bool,
  choice: RuntimeChoice,
  wsl_ran: Bool,
  retries_left: Bool,
  native_data: Bool
) -> ResolvedRuntime:
  match is_windows choice wsl_ran retries_left native_data:
    case False{} _ _ _ _:
      RunNative{}
    case True{} ChoiceWsl{} _ _ _:
      RunWsl{}
    case True{} ChoiceNative{} _ _ _:
      RunNative{}
    case True{} ChoiceNone{} True{} _ _:
      RunWsl{}
    case True{} ChoiceNone{} False{} True{} _:
      RunWsl{}
    case True{} ChoiceNone{} False{} False{} True{}:
      RunNative{}
    case True{} ChoiceNone{} False{} False{} False{}:
      RunWsl{}

# --- 5. Post-install reboot failure handling (`rebootFailureOutcome`) -------

type RebootFailureOutcome is Data:
  KeepRebootRequired{}
  ClearAndReport{}

def wsl_reboot_failure_outcome(
  reboot_pending: Bool,
  has_rebooted: Bool,
  explicit_reboot_required: Bool,
  prob: WslProblemKind
) -> RebootFailureOutcome:
  match reboot_pending has_rebooted explicit_reboot_required prob:
    case False{} _ _ _:
      ClearAndReport{}
    case True{} _ True{} _:
      KeepRebootRequired{}
    case True{} True{} False{} _:
      ClearAndReport{}
    case True{} False{} False{} ProbNotInstalled{}:
      KeepRebootRequired{}
    case True{} False{} False{} ProbNotEnabled{}:
      KeepRebootRequired{}
    case True{} False{} False{} ProbVirtualization{}:
      KeepRebootRequired{}
    case True{} False{} False{} _:
      ClearAndReport{}

# --- 6. Transient WSL distro install retry gate (`shouldRetryWslInstall`) ---

# Retries `wsl --install ... --web-download` ONLY when attempts remain, the failure is a generic
# `ProbFailed` (never permanent environment errors like missing virtualization or disabled features),
# and the error is classified as transient (e.g. HTTP 503 Service Unavailable).
def wsl_should_retry_install(
  attempt_below_max: Bool,
  prob: WslProblemKind,
  is_transient: Bool
) -> Bool:
  match attempt_below_max prob is_transient:
    case True{} ProbFailed{} True{}:
      True{}
    case _ _ _:
      False{}
