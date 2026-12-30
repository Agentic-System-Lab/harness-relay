import Base

# Formal model of Harness Relay's external-tool install, update, rollback, recovery,
# minimum-version gating, and atomic portable-archive publishing.
# Mirrors:
#   - `src/shared/installLifecycle.ts`
#   - `src/shared/cliVersions.ts` (`tooOldFor`)
#   - `src/server/cliInstall.ts` (`update`, `rollBack`, `settle`, `keepReplaced`, `previousCopy`)
#   - `src/server/computer/install.ts` (`findCua`, `cuaOutdated`, `previousCua`, `installCua`, `rollbackCua`)
#   - `src/server/computer/session.ts` (`installGuard`, `rollbackTo`)
#   - `src/server/portableInstall.ts` (`installPortableArchive`, `publishPortableDirectory`)

# --- 1. Minimum-version gating ----------------------------------------------

type CliStartOutcome is Data:
  StartAllowed{}
  StartRefusedTooOld{}

# A CLI older than `MIN_VERSIONS` is never started with subcommands or prompts; only `--version` probes run.
def cli_start_gate(
  has_min_version: Bool,
  version_known: Bool,
  version_below_min: Bool,
  is_version_probe: Bool
) -> CliStartOutcome:
  match has_min_version version_known version_below_min is_version_probe:
    case True{} True{} True{} False{}:
      StartRefusedTooOld{}
    case _ _ _ _:
      StartAllowed{}

type CuaUsability is Data:
  CuaOwnUsable{}
  CuaOwnTooOld{}
  CuaUserUsable{}
  CuaUserTooOld{}
  CuaMissing{}

# Harness Relay's own copy (when present with a readable version) takes precedence over the user's copy:
# if own copy reports a version below `CUA_MIN_VERSION`, it returns `CuaOwnTooOld` rather than silently
# using it or switching to user's copy.
def cua_usability_gate(
  has_own: Bool,
  own_meets_min: Bool,
  has_user: Bool,
  user_meets_min: Bool
) -> CuaUsability:
  match has_own own_meets_min has_user user_meets_min:
    case True{} True{} _ _:
      CuaOwnUsable{}
    case True{} False{} _ _:
      CuaOwnTooOld{}
    case False{} _ True{} True{}:
      CuaUserUsable{}
    case False{} _ True{} False{}:
      CuaUserTooOld{}
    case False{} _ False{} _:
      CuaMissing{}

def is_cua_usable(u: CuaUsability) -> Bool:
  match u:
    case CuaOwnUsable{}:
      True{}
    case CuaUserUsable{}:
      True{}
    case _:
      False{}

# Only Harness Relay's own copy with a known version strictly below `CUA_VERSION` is offered an update.
# A user-installed Cua is never marked outdated by Harness Relay.
def cua_outdated_gate(is_own: Bool, has_version: Bool, meets_target: Bool) -> Bool:
  match is_own has_version meets_target:
    case True{} True{} False{}:
      True{}
    case _ _ _:
      False{}

# --- 2. CLI Installer update, rollback & startup recovery -------------------

type CliUpdateOutcome is Data:
  CliUpdateStart{}
  CliUpdateRefusedBusy{}
  CliUpdateSettled{}
  CliUpdateRefusedNotInstalled{}
  CliUpdateRefusedAgentsBusy{}
  CliUpdateRefusedBlocked{}

def cli_update_gate(
  op_busy: Bool,
  settled_put_back: Bool,
  is_installed: Bool,
  agents_busy: Bool,
  blocked: Bool
) -> CliUpdateOutcome:
  match op_busy settled_put_back is_installed agents_busy blocked:
    case True{} _ _ _ _:
      CliUpdateRefusedBusy{}
    case False{} True{} _ _ _:
      CliUpdateSettled{}
    case False{} False{} False{} _ _:
      CliUpdateRefusedNotInstalled{}
    case False{} False{} True{} True{} _:
      CliUpdateRefusedAgentsBusy{}
    case False{} False{} True{} False{} True{}:
      CliUpdateRefusedBlocked{}
    case False{} False{} True{} False{} False{}:
      CliUpdateStart{}

type CliRollbackOutcome is Data:
  CliRollbackStart{}
  CliRollbackRefusedBusy{}
  CliRollbackSettled{}
  CliRollbackRefusedNotInstalled{}
  CliRollbackRefusedNoPrevious{}
  CliRollbackRefusedAgentsBusy{}

def cli_rollback_gate(
  op_busy: Bool,
  settled_put_back: Bool,
  is_installed: Bool,
  has_previous: Bool,
  agents_busy: Bool
) -> CliRollbackOutcome:
  match op_busy settled_put_back is_installed has_previous agents_busy:
    case True{} _ _ _ _:
      CliRollbackRefusedBusy{}
    case False{} True{} _ _ _:
      CliRollbackSettled{}
    case False{} False{} False{} _ _:
      CliRollbackRefusedNotInstalled{}
    case False{} False{} True{} False{} _:
      CliRollbackRefusedNoPrevious{}
    case False{} False{} True{} True{} True{}:
      CliRollbackRefusedAgentsBusy{}
    case False{} False{} True{} True{} False{}:
      CliRollbackStart{}

type SettleAction is Data:
  SettleNoop{}
  SettlePromoteMoving{}
  SettleRestoreMoving{}
  SettleDeleteRolledBack{}
  SettleRestoreRolledBack{}

# Startup / pre-operation recovery (`settle()` in `src/server/cliInstall.ts`):
# Never mutates while an install/removal/rollback is running (`op_busy`).
# Priority: `MOVING` (interrupted update) ALWAYS settles before `ROLLED_BACK` (interrupted rollback),
# so a leftover newer copy in `ROLLED_BACK` never replaces a copy moved aside during an update.
def cli_settle_step(
  op_busy: Bool,
  has_moving: Bool,
  has_rolled_back: Bool,
  has_valid_current: Bool
) -> SettleAction:
  match op_busy has_moving has_rolled_back has_valid_current:
    case True{} _ _ _:
      SettleNoop{}
    case False{} True{} _ True{}:
      SettlePromoteMoving{}
    case False{} True{} _ False{}:
      SettleRestoreMoving{}
    case False{} False{} True{} True{}:
      SettleDeleteRolledBack{}
    case False{} False{} True{} False{}:
      SettleRestoreRolledBack{}
    case False{} False{} False{} _:
      SettleNoop{}

# Once an update succeeds, keep the replaced copy in `PREVIOUS` only when an earlier note exists
# and it is not too old to run (`keepReplaced()`).
def cli_keep_replaced(has_earlier: Bool, earlier_too_old: Bool) -> Bool:
  match has_earlier earlier_too_old:
    case True{} False{}:
      True{}
    case _ _:
      False{}

# A kept previous CLI copy is eligible for rollback only when it has a valid note, its program exists,
# and whenever both versions are known, the kept copy is strictly older than current (`previousCopy()`).
def cli_previous_copy_valid(
  has_note: Bool,
  program_exists: Bool,
  both_versions_known: Bool,
  prev_before_current: Bool
) -> Bool:
  match has_note program_exists both_versions_known prev_before_current:
    case True{} True{} False{} _:
      True{}
    case True{} True{} True{} True{}:
      True{}
    case _ _ _ _:
      False{}

# --- 3. Cua InstallGuard, backup & rollback ---------------------------------

type CuaGuardOutcome is Data:
  CuaGuardAllow{}
  CuaGuardRefuseStopping{}
  CuaGuardRefuseRemoving{}
  CuaGuardRefuseRollingBack{}

def cua_guard_gate(stopping: Bool, removing: Bool, rolling_back: Bool) -> CuaGuardOutcome:
  match stopping removing rolling_back:
    case True{} _ _:
      CuaGuardRefuseStopping{}
    case False{} True{} _:
      CuaGuardRefuseRemoving{}
    case False{} False{} True{}:
      CuaGuardRefuseRollingBack{}
    case False{} False{} False{}:
      CuaGuardAllow{}

def cua_keep_previous(
  has_replaced: Bool,
  replaced_meets_min: Bool,
  replaced_differs_target: Bool
) -> Bool:
  match has_replaced replaced_meets_min replaced_differs_target:
    case True{} True{} True{}:
      True{}
    case _ _ _:
      False{}

# Settings offers Cua rollback only over Harness Relay's own usable copy, with a valid, non-stale
# previous copy meeting `CUA_MIN_VERSION` and differing from the installed version.
def cua_rollback_offered(
  usable: Bool,
  is_own: Bool,
  stale_marked: Bool,
  prev_meets_min: Bool,
  prev_differs_current: Bool
) -> Bool:
  match usable is_own stale_marked prev_meets_min prev_differs_current:
    case True{} True{} False{} True{} True{}:
      True{}
    case _ _ _ _ _:
      False{}

# --- 4. Atomic portable archive publish & swap ------------------------------

# `installPortableArchive()` publishes only when archive tools exist, download succeeded, pinned SHA-256
# matched, extraction succeeded, binary probe passed, and the install was not cancelled.
def portable_may_publish(
  has_tools: Bool,
  download_ok: Bool,
  sha256_ok: Bool,
  extract_ok: Bool,
  probe_ok: Bool,
  not_cancelled: Bool
) -> Bool:
  match has_tools download_ok sha256_ok extract_ok probe_ok not_cancelled:
    case True{} True{} True{} True{} True{} True{}:
      True{}
    case _ _ _ _ _ _:
      False{}

type PortableSwapOutcome is Data:
  SwapPublished{}
  SwapRestoredPrevious{}
  SwapCleanAbort{}

# `publishPortableDirectory()` guarantees that a failed or cancelled swap never leaves an existing
# installation missing: the previous copy is restored before throwing.
def portable_swap_outcome(
  had_previous: Bool,
  move_new_ok: Bool,
  cancelled_after_move: Bool
) -> PortableSwapOutcome:
  match had_previous move_new_ok cancelled_after_move:
    case _ True{} False{}:
      SwapPublished{}
    case True{} _ _:
      SwapRestoredPrevious{}
    case False{} _ _:
      SwapCleanAbort{}

# --- 5. Desktop default working directory resolution (`desktop/src/env.ts`) --

type DefaultFolderSaved is Data:
  SavedNone{}
  SavedChats{}
  SavedHome{}

type DefaultFolderSource is Data:
  SourceEnv{}
  SourceChats{}
  SourceHome{}

type DefaultFolderPersist is Data:
  PersistNone{}
  PersistChats{}
  PersistHome{}

type DefaultFolderDecision is Data:
  DefaultFolderDec{
    source: DefaultFolderSource,
    create_chats_dir: Bool,
    persist: DefaultFolderPersist
  }

# Mirrors `resolveDefaultFolder()` in `desktop/src/env.ts`.
# Explicit `RELAY_DEFAULT_CWD` always wins; saved desktop preference is preserved without recreating
# directories; existing installs keep home; fresh installs create and persist `~/harnessrelay/chats`.
def desktop_default_folder(
  has_env_override: Bool,
  saved: DefaultFolderSaved,
  has_existing_data: Bool
) -> DefaultFolderDecision:
  match has_env_override saved has_existing_data:
    case True{} _ _:
      DefaultFolderDec{SourceEnv{}, False{}, PersistNone{}}
    case False{} SavedChats{} _:
      DefaultFolderDec{SourceChats{}, False{}, PersistNone{}}
    case False{} SavedHome{} _:
      DefaultFolderDec{SourceHome{}, False{}, PersistNone{}}
    case False{} SavedNone{} True{}:
      DefaultFolderDec{SourceHome{}, False{}, PersistHome{}}
    case False{} SavedNone{} False{}:
      DefaultFolderDec{SourceChats{}, True{}, PersistChats{}}

# Mirrors `finalizeDefaultFolder()` in `desktop/src/env.ts`.
# If creating `~/harnessrelay/chats` fails (symlink, file in the way, permission denied),
# fall back to `SourceHome` and never persist `PersistChats`.
def desktop_default_folder_outcome(
  dec: DefaultFolderDecision,
  create_ok: Bool
) -> DefaultFolderDecision:
  match dec create_ok:
    case DefaultFolderDec{SourceChats{}, True{}, PersistChats{}} False{}:
      DefaultFolderDec{SourceHome{}, False{}, PersistNone{}}
    case d _:
      d

def df_source(d: DefaultFolderDecision) -> DefaultFolderSource:
  match d:
    case DefaultFolderDec{s, _, _}:
      s

def df_create_chats(d: DefaultFolderDecision) -> Bool:
  match d:
    case DefaultFolderDec{_, c, _}:
      c

def df_persist(d: DefaultFolderDecision) -> DefaultFolderPersist:
  match d:
    case DefaultFolderDec{_, _, p}:
      p

# --- 5. GitHub CLI missing / signed-out guidance (`src/web/share.ts`, `GhHelp.tsx`) ---

type GhProblemKind is Data:
  GhProbMissing{}
  GhProbSignedOut{}

type GhHelpMode is Data:
  GhHelpSignedIn{}
  GhHelpInstallSettings{}
  GhHelpSignIn{}

type GhHelpDecision is Data:
  GhHelpDec{
    mode: GhHelpMode,
    routes_to_github_settings: Bool,
    shows_inline_signin: Bool,
    shows_terminal_login: Bool
  }

# Mirrors `ghHelpView()` in `src/web/share.ts`.
# Missing `gh` ALWAYS directs the user to Settings -> Tools -> Common apps -> GitHub
# (`itemHref('github')`) instead of terminal install/login commands; signed-out `gh` offers
# inline sign-in plus the terminal fallback; once signed in, all remediation actions clear.
def gh_help_decision(problem: GhProblemKind, signed_in: Bool) -> GhHelpDecision:
  match problem signed_in:
    case _ True{}:
      GhHelpDec{GhHelpSignedIn{}, False{}, False{}, False{}}
    case GhProbMissing{} False{}:
      GhHelpDec{GhHelpInstallSettings{}, True{}, False{}, False{}}
    case GhProbSignedOut{} False{}:
      GhHelpDec{GhHelpSignIn{}, False{}, True{}, True{}}

def gh_help_mode(d: GhHelpDecision) -> GhHelpMode:
  match d:
    case GhHelpDec{m, _, _, _}:
      m

def gh_help_routes_to_settings(d: GhHelpDecision) -> Bool:
  match d:
    case GhHelpDec{_, r, _, _}:
      r

def gh_help_shows_signin(d: GhHelpDecision) -> Bool:
  match d:
    case GhHelpDec{_, _, s, _}:
      s

def gh_help_shows_terminal(d: GhHelpDecision) -> Bool:
  match d:
    case GhHelpDec{_, _, _, t}:
      t

def gh_help_shows_signin_or_terminal(d: GhHelpDecision) -> Bool:
  match d:
    case GhHelpDec{_, _, s, t}:
      Bool.or(s, t)

def gh_help_settings_and_terminal_both(d: GhHelpDecision) -> Bool:
  match d:
    case GhHelpDec{_, r, _, t}:
      Bool.and(r, t)

# --- 6. Linux browser installation strategy (`src/server/browser/install.ts`) ---

type LinuxBrowserInstallMode is Data:
  BrowserModePackage{}
  BrowserModePortable{}
  BrowserModeManualPackage{}
  BrowserModeNone{}

def linux_browser_package_supported(
  has_pm: Bool,
  is_ubuntu: Bool,
  has_systemd: Bool
) -> Bool:
  match has_pm is_ubuntu has_systemd:
    case False{} _ _:
      False{}
    case True{} True{} False{}:
      False{}
    case True{} _ _:
      True{}

def linux_browser_mode_from_support(
  pkg_supported: Bool,
  has_admin: Bool,
  has_build: Bool,
  has_tools: Bool,
  has_libs: Bool
) -> LinuxBrowserInstallMode:
  match pkg_supported has_admin has_build has_tools has_libs:
    case True{} True{} _ _ _:
      BrowserModePackage{}
    case _ _ True{} True{} True{}:
      BrowserModePortable{}
    case True{} False{} _ _ _:
      BrowserModeManualPackage{}
    case False{} _ _ _ _:
      BrowserModeNone{}

# Mirrors `linuxBrowserInstallMode()` in `src/shared/installLifecycle.ts`.
def linux_browser_install_mode(
  has_pm: Bool,
  has_admin: Bool,
  is_ubuntu: Bool,
  has_systemd: Bool,
  has_build: Bool,
  has_tools: Bool,
  has_libs: Bool
) -> LinuxBrowserInstallMode:
  linux_browser_mode_from_support(
    linux_browser_package_supported(has_pm, is_ubuntu, has_systemd),
    has_admin,
    has_build,
    has_tools,
    has_libs
  )

def browser_mode_uses_package(m: LinuxBrowserInstallMode) -> Bool:
  match m:
    case BrowserModePackage{}:
      True{}
    case BrowserModeManualPackage{}:
      True{}
    case _:
      False{}

def browser_mode_is_portable(m: LinuxBrowserInstallMode) -> Bool:
  match m:
    case BrowserModePortable{}:
      True{}
    case _:
      False{}

def browser_mode_is_auto_package(m: LinuxBrowserInstallMode) -> Bool:
  match m:
    case BrowserModePackage{}:
      True{}
    case _:
      False{}

# --- 7. Desktop default keep-awake & open-at-login (`desktop/src/prefs.ts`, `desktop/src/lifecycle.ts`) ---

type KeepAwakeSaved is Data:
  KeepAwakeUnset{}
  KeepAwakeTrue{}
  KeepAwakeFalse{}

# Mirrors `resolveKeepAwake()` in `desktop/src/prefs.ts`.
# Unset or invalid `keepAwake` defaults to `True{}`; an explicit `False{}` or `True{}` is preserved.
def desktop_default_keep_awake(saved: KeepAwakeSaved) -> Bool:
  match saved:
    case KeepAwakeFalse{}:
      False{}
    case _:
      True{}

type OpenAtLoginDecision is Data:
  OpenAtLoginDec{
    enable_in_os: Bool,
    persist_initialized: Bool
  }

# Mirrors `resolveDefaultOpenAtLogin()` in `desktop/src/lifecycle.ts`.
# Fresh installs (`False{}, False{}, False{}`) enable Open at login in the OS once and persist
# `openAtLoginInitialized: true`. Already-initialized installs never re-enable; already-on OS
# entries and upgraded existing installs settle `openAtLoginInitialized: true` without rewriting OS state.
def desktop_default_open_at_login(
  initialized: Bool,
  currently_on: Bool,
  has_existing_install: Bool
) -> OpenAtLoginDecision:
  match initialized currently_on has_existing_install:
    case True{} _ _:
      OpenAtLoginDec{False{}, False{}}
    case False{} True{} _:
      OpenAtLoginDec{False{}, True{}}
    case False{} False{} True{}:
      OpenAtLoginDec{False{}, True{}}
    case False{} False{} False{}:
      OpenAtLoginDec{True{}, True{}}

# Mirrors `finalizeDefaultOpenAtLogin()` in `desktop/src/lifecycle.ts`.
# If enabling Open at login in the OS fails (`enable_ok == False{}`), do not persist
# `openAtLoginInitialized: true` so a later launch can retry or honor an explicit menu toggle.
def desktop_default_open_at_login_outcome(
  dec: OpenAtLoginDecision,
  enable_ok: Bool
) -> OpenAtLoginDecision:
  match dec enable_ok:
    case OpenAtLoginDec{True{}, _} False{}:
      OpenAtLoginDec{False{}, False{}}
    case d _:
      d

def oal_enable_in_os(d: OpenAtLoginDecision) -> Bool:
  match d:
    case OpenAtLoginDec{e, _}:
      e

def oal_persist_initialized(d: OpenAtLoginDecision) -> Bool:
  match d:
    case OpenAtLoginDec{_, p}:
      p

# --- 8. Built web app directory resolution (`src/server/web.ts`) ------------

type WebAppSource is Data:
  WebSourceEnv{}
  WebSourceBundled{}
  WebSourceCwd{}

# Mirrors `webAppDirChoice()` in `src/server/web.ts`:
# - An explicit `RELAY_WEB_DIR` with `index.html` always wins.
# - Otherwise, a bundled desktop server whose sibling `web/index.html` exists ALWAYS recovers
#   from that sibling `web/` folder (so dropped/corrupted/case-collided `RELAY_WEB_DIR` never
#   causes "Web UI is not built").
# - Otherwise (unbundled source/test runs), keeps explicit `RELAY_WEB_DIR` when set, else `dist/web`.
def web_app_dir_choice(
  has_env: Bool,
  env_has_index: Bool,
  bundled_has_index: Bool
) -> WebAppSource:
  match has_env env_has_index bundled_has_index:
    case True{} True{} _:
      WebSourceEnv{}
    case _ _ True{}:
      WebSourceBundled{}
    case True{} False{} False{}:
      WebSourceEnv{}
    case False{} _ False{}:
      WebSourceCwd{}

# Whether the resolved web app directory has `index.html`.
def web_app_dir_found(
  has_env: Bool,
  env_has_index: Bool,
  bundled_has_index: Bool,
  cwd_has_index: Bool
) -> Bool:
  match has_env env_has_index bundled_has_index cwd_has_index:
    case True{} True{} _ _:
      True{}
    case _ _ True{} _:
      True{}
    case True{} False{} False{} _:
      False{}
    case False{} _ False{} c:
      c

# --- 9. Desktop app update rollback (`desktop/src/rollback.ts`, `src/server/updates.ts`, `src/web/update.ts`) ---

type RollbackPlatform is Data:
  RollbackMac{}
  RollbackLinux{}
  RollbackWin{}
  RollbackOther{}

type RollbackValidOutcome is Data:
  RollbackInvalid{}
  RollbackValidOffline{}
  RollbackValidOnline{}

# Mirrors `validateRollbackRecord()` in `desktop/src/rollback.ts`.
def desktop_rollback_validate(
  has_record: Bool,
  packaged: Bool,
  matches_running: Bool,
  same_as_previous: Bool,
  kind_matches_platform: Bool,
  platform: RollbackPlatform,
  has_local_backup: Bool,
  dir_writable: Bool,
  has_valid_release_tag: Bool
) -> RollbackValidOutcome:
  match has_record packaged matches_running same_as_previous kind_matches_platform:
    case False{} _ _ _ _:
      RollbackInvalid{}
    case True{} False{} _ _ _:
      RollbackInvalid{}
    case True{} True{} False{} _ _:
      RollbackInvalid{}
    case True{} True{} True{} True{} _:
      RollbackInvalid{}
    case True{} True{} True{} False{} False{}:
      RollbackInvalid{}
    case True{} True{} True{} False{} True{}:
      match platform has_local_backup dir_writable has_valid_release_tag:
        case RollbackMac{} True{} True{} _:
          RollbackValidOffline{}
        case RollbackLinux{} True{} True{} _:
          RollbackValidOffline{}
        case RollbackWin{} True{} _ _:
          RollbackValidOffline{}
        case RollbackWin{} False{} _ True{}:
          RollbackValidOnline{}
        case _ _ _ _:
          RollbackInvalid{}

type DesktopStartErrKind is Data:
  StartErrPortInUse{}
  StartErrExited{}
  StartErrTimeout{}

# Mirrors `shouldOfferCrashRollback()` in `desktop/src/rollback.ts`.
def desktop_crash_rollback_offer(
  has_record: Bool,
  pending_verification: Bool,
  already_prompted: Bool,
  err_kind: DesktopStartErrKind
) -> Bool:
  match has_record pending_verification already_prompted err_kind:
    case True{} True{} False{} StartErrExited{}:
      True{}
    case True{} True{} False{} StartErrTimeout{}:
      True{}
    case _ _ _ _:
      False{}

type DesktopRollbackApiOutcome is Data:
  RbApiUnderWay{}
  RbApiNone{}
  RbApiAsked{}

# Mirrors `Updates.rollback()` in `src/server/updates.ts`.
def desktop_rollback_api_gate(
  transition_in_progress: Bool,
  has_parent: Bool,
  has_rollback_offer: Bool
) -> DesktopRollbackApiOutcome:
  match transition_in_progress has_parent has_rollback_offer:
    case True{} _ _:
      RbApiUnderWay{}
    case False{} True{} True{}:
      RbApiAsked{}
    case False{} _ _:
      RbApiNone{}

# Mirrors `shouldOffer()` in `src/web/update.ts` (including `rolledBackFrom` suppression).
def desktop_update_dialog_should_offer(
  has_available: Bool,
  is_app_window: Bool,
  has_progress: Bool,
  matches_dismissed: Bool,
  matches_closed: Bool,
  matches_rolled_back_from: Bool
) -> Bool:
  match has_available is_app_window has_progress matches_dismissed matches_closed matches_rolled_back_from:
    case True{} True{} False{} False{} False{} False{}:
      True{}
    case _ _ _ _ _ _:
      False{}

# Mirrors `hasSchemaAdvanced()` in `desktop/src/rollback.ts`.
def desktop_rollback_schema_advanced(
  has_live_schema: Bool,
  has_snapshot_schema: Bool,
  live_gt_snapshot: Bool
) -> Bool:
  match has_live_schema has_snapshot_schema live_gt_snapshot:
    case True{} True{} True{}:
      True{}
    case _ _ _:
      False{}

