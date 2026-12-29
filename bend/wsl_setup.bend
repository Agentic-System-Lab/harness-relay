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

# --- 7. WSL2 Docker Engine setup gate & Cua container engine probe/UI --------

type WslDockerPhaseKind is Data:
  DockerPhaseIdle{}
  DockerPhaseInstalling{}
  DockerPhaseRestarting{}
  DockerPhaseFailed{}

type WslDockerSetupOutcomeKind is Data:
  DockerSetupStarted{}
  DockerSetupUnavailable{}
  DockerSetupNotWsl{}
  DockerSetupBusy{}

# Mirrors `DesktopWsl.setupDocker()` (`src/server/desktopWsl.ts`):
# - Requires a connected Windows desktop parent with known status (`has_parent`).
# - Only runs when currently running in WSL2 (`is_wsl_runtime`).
# - Refuses concurrent triggers while `installing` or `restarting` (`DockerSetupBusy`).
# - Allows starting when `idle` or retrying after `failed`.
def wsl_docker_setup_gate(
  has_parent: Bool,
  is_wsl_runtime: Bool,
  phase: WslDockerPhaseKind
) -> WslDockerSetupOutcomeKind:
  match has_parent is_wsl_runtime phase:
    case False{} _ _:
      DockerSetupUnavailable{}
    case True{} False{} _:
      DockerSetupNotWsl{}
    case True{} True{} DockerPhaseInstalling{}:
      DockerSetupBusy{}
    case True{} True{} DockerPhaseRestarting{}:
      DockerSetupBusy{}
    case True{} True{} DockerPhaseIdle{}:
      DockerSetupStarted{}
    case True{} True{} DockerPhaseFailed{}:
      DockerSetupStarted{}

type DockerProbeKind is Data:
  DockerProbeReady{}
  DockerProbeMissing{}
  DockerProbePermission{}
  DockerProbeStopped{}

type CuaEngineStateKind is Data:
  EngineNone{}
  EngineReady{}
  EngineMissing{}
  EnginePermission{}
  EngineStopped{}

# Mirrors `probeComputerEngine()` (`src/server/computer/cua.ts`):
# - Builtin runtime (macOS, native Windows) NEVER reports a Linux container engine (`EngineNone`).
# - Podman socket ready or Docker ready ALWAYS yields `EngineReady`.
# - Direct `/var/run/docker.sock` access when `docker` CLI is missing still yields `EngineReady`.
# - Otherwise preserves `EnginePermission`, `EngineStopped`, or `EngineMissing`.
def cua_engine_probe_state(
  is_builtin: Bool,
  podman_ready: Bool,
  docker_probe: DockerProbeKind,
  direct_sock_ready: Bool
) -> CuaEngineStateKind:
  match is_builtin podman_ready docker_probe direct_sock_ready:
    case True{} _ _ _:
      EngineNone{}
    case False{} True{} _ _:
      EngineReady{}
    case False{} False{} DockerProbeReady{} _:
      EngineReady{}
    case False{} False{} DockerProbeMissing{} True{}:
      EngineReady{}
    case False{} False{} DockerProbeMissing{} False{}:
      EngineMissing{}
    case False{} False{} DockerProbePermission{} _:
      EnginePermission{}
    case False{} False{} DockerProbeStopped{} _:
      EngineStopped{}

type CuaEngineUiView is Data:
  CuaEngineUi{
    show_setup: Bool,
    setting_up: Bool,
    can_install: Bool
  }

# Mirrors `computerEngineState()` (`src/web/computer.ts`):
# - Without `engine` (`EngineNone`, i.e. builtin VM or direct computer), setup UI is never shown.
# - While installing or restarting, `setting_up` and `show_setup` are True and `can_install` is ALWAYS False.
# - When ready and idle, setup UI hides (`show_setup = False`, `can_install = False`).
def cua_engine_ui_state(
  state: CuaEngineStateKind,
  phase: WslDockerPhaseKind,
  can_install_flag: Bool
) -> CuaEngineUiView:
  match state phase:
    case EngineNone{} _:
      CuaEngineUi{False{}, False{}, False{}}
    case EngineReady{} DockerPhaseIdle{}:
      CuaEngineUi{False{}, False{}, False{}}
    case EngineReady{} DockerPhaseInstalling{}:
      CuaEngineUi{True{}, True{}, False{}}
    case EngineReady{} DockerPhaseRestarting{}:
      CuaEngineUi{True{}, True{}, False{}}
    case EngineReady{} DockerPhaseFailed{}:
      CuaEngineUi{True{}, False{}, False{}}
    case _ DockerPhaseInstalling{}:
      CuaEngineUi{True{}, True{}, False{}}
    case _ DockerPhaseRestarting{}:
      CuaEngineUi{True{}, True{}, False{}}
    case _ DockerPhaseIdle{}:
      CuaEngineUi{True{}, False{}, can_install_flag}
    case _ DockerPhaseFailed{}:
      CuaEngineUi{True{}, False{}, can_install_flag}

def cua_ui_show_setup(v: CuaEngineUiView) -> Bool:
  match v:
    case CuaEngineUi{s, _, _}:
      s

def cua_ui_setting_up(v: CuaEngineUiView) -> Bool:
  match v:
    case CuaEngineUi{_, u, _}:
      u

def cua_ui_can_install(v: CuaEngineUiView) -> Bool:
  match v:
    case CuaEngineUi{_, _, c}:
      c

# Mirrors `wslDockerNeedsRestart()` (`desktop/src/wsl.ts`):
# Restarts the WSL server whenever `relay` was just added to `/etc/group`'s `docker` group OR the
# currently running WSL server process does not yet carry the `docker` supplementary group (e.g.
# retry after an earlier failed daemon start or manual `usermod`).
def wsl_docker_needs_restart(group_changed: Bool, server_in_docker_group: Bool) -> Bool:
  match group_changed server_in_docker_group:
    case False{} True{}:
      False{}
    case _ _:
      True{}

# --- 8. WSL2 server bundle copy integrity (`COPY_SCRIPT`, `wslServerCopyAction`) ---

type WslCopyAction is Data:
  WslCopyReuse{}
  WslCopyInstall{}
  WslCopyFailIncomplete{}

# Mirrors `wslServerCopyAction()` and `COPY_SCRIPT` in `desktop/src/wsl.ts`:
# - Reuses a cached WSL2 server directory ONLY when `.complete`, `server.mjs`, AND `web/index.html`
#   all exist.
# - Otherwise re-copies from the Windows source if valid (`WslCopyInstall`), or fails closed
#   (`WslCopyFailIncomplete`) without marking an incomplete bundle `.complete`.
def wsl_server_copy_action(
  has_complete: Bool,
  has_server_mjs: Bool,
  has_web_index: Bool,
  src_valid: Bool
) -> WslCopyAction:
  match has_complete has_server_mjs has_web_index src_valid:
    case True{} True{} True{} _:
      WslCopyReuse{}
    case _ _ _ True{}:
      WslCopyInstall{}
    case _ _ _ False{}:
      WslCopyFailIncomplete{}

def is_wsl_copy_reuse(a: WslCopyAction) -> Bool:
  match a:
    case WslCopyReuse{}:
      True{}
    case _:
      False{}

# --- 9. WSL2 -> Windows loopback bridge admission & fallback gates -----------

# Mirrors `wslBridgePortAllowed()` (`src/shared/wslBridge.ts`):
# Admits a Windows loopback dial target ONLY when the port is a valid TCP port (1..65535),
# NOT a blocked Windows system service port (135/139/445/3389/5985/5986), and NOT in the
# forbidden loop-prevention set (Relay server port, bridge tunnel port, active forwarder ports).
def wsl_bridge_port_allowed(
  valid_port: Bool,
  is_system_port: Bool,
  is_forbidden_port: Bool
) -> Bool:
  match valid_port is_system_port is_forbidden_port:
    case True{} False{} False{}:
      True{}
    case _ _ _:
      False{}

# Mirrors `wslBridgeFallbackAllowed()` (`src/shared/wslBridge.ts`):
# Falls back from a failed local WSL2 loopback dial to the Windows host bridge ONLY when the
# target host is strictly loopback, the port is not one of Harness Relay's own ports, the
# authenticated Windows bridge is connected, and the local error is local-unreachable
# (ECONNREFUSED / EHOSTUNREACH / ENETUNREACH / EADDRNOTAVAIL).
def wsl_bridge_fallback_allowed(
  is_loopback: Bool,
  is_relay_port: Bool,
  bridge_connected: Bool,
  is_unreachable_err: Bool
) -> Bool:
  match is_loopback is_relay_port bridge_connected is_unreachable_err:
    case True{} False{} True{} True{}:
      True{}
    case _ _ _ _:
      False{}
