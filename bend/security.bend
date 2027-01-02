import Base

# Formal model of Harness Relay HTTP auth/CSRF, Push, Secrets & Fixed Commands, and Path Containment.
# Mirrors src/server/app.ts, src/server/auth.ts, src/server/push.ts, src/server/fixedCommands.ts,
# src/server/media.ts, src/server/files.ts.

type HttpMethod is Data:
  MethodGet{}
  MethodWrite{}

type RouteKind is Data:
  RouteApi{}
  RouteBrowserLoad{}
  RouteWebhook{}
  RouteOAuthCallback{}

type AuthCreds is Data:
  AuthCreds{
    host_allowed: Bool,
    origin_ok: Bool,
    is_json: Bool,
    has_valid_cookie: Bool,
    has_valid_key: Bool,
    has_valid_hook_token: Bool,
    has_valid_oauth_state: Bool
  }

def method_json_ok(m: HttpMethod, is_json: Bool) -> Bool:
  match m is_json:
    case MethodGet{} _:
      True{}
    case MethodWrite{} True{}:
      True{}
    case MethodWrite{} False{}:
      False{}

def route_auth_ok(route: RouteKind, m: HttpMethod, c: AuthCreds) -> Bool:
  match route m c:
    case RouteApi{} _ AuthCreds{_, _, _, True{}, True{}, _, _}:
      True{}
    case RouteBrowserLoad{} MethodGet{} AuthCreds{_, _, _, True{}, _, _, _}:
      True{}
    case RouteWebhook{} MethodWrite{} AuthCreds{_, _, _, _, _, True{}, _}:
      True{}
    # POST /api/oauth/callback: JSON POST sent by the browser's /oauth/callback page with code + state.
    case RouteOAuthCallback{} MethodWrite{} AuthCreds{_, _, _, _, _, _, True{}}:
      True{}
    case _ _ _:
      False{}

# Authenticated server, protected API routes and the listed exceptions. MethodGet includes HEAD.
# origin_ok means the Origin header is absent or its host is allowed.
# HTTP security gate: Host allowlist, Origin check, JSON on writes, and route-specific auth.
def http_request_allowed(route: RouteKind, +m: HttpMethod, c: AuthCreds) -> Bool:
  match c:
    case AuthCreds{True{}, True{}, +is_json, ck, ky, ht, os}:
      Bool.and(
        method_json_ok(m, is_json),
        route_auth_ok(route, m, AuthCreds{True{}, True{}, is_json, ck, ky, ht, os})
      )
    case _:
      False{}

# Push notification dispatch gate (`src/server/push.ts`).
def push_allowed(
  is_https: Bool,
  host_in_allowlist: Bool,
  has_url_creds_or_nondefault_port: Bool,
  session_unexpired: Bool,
  session_owned: Bool
) -> Bool:
  Bool.and(is_https,
    Bool.and(host_in_allowlist,
      Bool.and(Bool.not(has_url_creds_or_nondefault_port),
        Bool.and(session_unexpired, session_owned))))

# Fixed command execution gate (`src/server/fixedCommands.ts`).
type FixedCmdOutcome is Data:
  FixedAllowed{}
  FixedRefusedPlatform{}
  FixedRefusedBusy{}
  FixedRefusedPinChanged{}
  FixedRefusedPublishConfirm{}
  FixedRefusedMissingSecret{}

def fixed_after_secrets(
  is_try_it: Bool,
  publishes: Bool,
  user_confirmed: Bool,
  all_secrets_present: Bool
) -> FixedCmdOutcome:
  match is_try_it publishes user_confirmed all_secrets_present:
    case _ _ _ False{}:
      FixedRefusedMissingSecret{}
    case True{} True{} False{} True{}:
      FixedRefusedPublishConfirm{}
    case _ _ _ True{}:
      FixedAllowed{}

def fixed_command_gate(
  is_native_windows: Bool,
  folder_busy: Bool,
  pin_matches: Bool,
  is_try_it: Bool,
  publishes: Bool,
  user_confirmed: Bool,
  all_secrets_present: Bool
) -> FixedCmdOutcome:
  match is_native_windows folder_busy pin_matches:
    case True{} _ _:
      FixedRefusedPlatform{}
    case False{} True{} _:
      FixedRefusedBusy{}
    case False{} False{} False{}:
      FixedRefusedPinChanged{}
    case False{} False{} True{}:
      fixed_after_secrets(is_try_it, publishes, user_confirmed, all_secrets_present)

# File / media / download path containment (`src/server/media.ts`, `src/server/files.ts`).
def path_allowed_in_root(
  has_nul: Bool,
  inside_real_root: Bool,
  in_dot_git: Bool,
  is_withheld_file: Bool,
  is_regular_file: Bool
) -> Bool:
  Bool.and(Bool.not(has_nul),
    Bool.and(inside_real_root,
      Bool.and(Bool.not(in_dot_git),
        Bool.and(Bool.not(is_withheld_file), is_regular_file))))

# What of the server's environment an agent CLI account's runs get (`SettingsStore.env()`, `src/server/agentEnv.ts`).
# A variable is a sign-in of the CLI's own (`CREDENTIAL_ENV`, `ACCOUNT_DROPPED_ENV`, and for Claude Code every switch
# to a model provider: `claudeProviderSwitch()`, each `CLAUDE_CODE_USE_*` but a tool's or a transport's, so a newer
# version's too), another key of its own that signs no one in (`OWN_KEY_VARS`: a model provider's of the user's, the
# keys Codex's `config.toml` names), another model provider's key (`MODEL_KEY_VARS`, withheld unless the user passes
# it on to this CLI: `withheldEnv()`), or anything else.
type AccountVar is Data:
  OwnSignIn{}
  OwnModelKey{}
  OtherCliKey{passed: Bool}
  PlainVar{}

# Only the default account runs on the server's own sign-ins: any other account gets none of them, only its own key
# and home, whatever the user passed on.
def account_env_keeps(is_default: Bool, v: AccountVar) -> Bool:
  match v:
    case OwnSignIn{}:
      is_default
    case OwnModelKey{}:
      True{}
    case OtherCliKey{+passed}:
      passed
    case PlainVar{}:
      True{}

# A Claude Code switch to one of its other model providers, as a turn's process sees it.
type ProviderSwitch is Data:
  SwitchOn{}
  SwitchOff{}
  SwitchAbsent{}

def switch_is_on(s: ProviderSwitch) -> Bool:
  match s:
    case SwitchOn{}:
      True{}
    case _:
      False{}

# A Claude Code turn on the user's own endpoint (`claudeEndpointEnv()`, `claudeEndpointProcessEnv()`): a switch Claude
# Code 2.1.346 has (`CLAUDE_PROVIDER_SWITCHES`, `known`) is set to 0, any other taken out of its environment, whatever
# the shell had, so the turn reaches the endpoint and never another provider.
def endpoint_turn_switch(known: Bool, shell: ProviderSwitch) -> ProviderSwitch:
  match known:
    case True{}:
      SwitchOff{}
    case False{}:
      SwitchAbsent{}

# Read-only agent preview observation (`preview_observe`, src/server/appPreviews.ts & src/server/previewObserve.ts).
# Strictly read-only (tier `TierRead`) and strictly scoped to the turn's own active conversation (`same_conversation`).
type GatewayTier is Data:
  TierRead{}
  TierAct{}
  TierSend{}

def preview_observe_allowed(same_conversation: Bool, tier: GatewayTier, session_active: Bool) -> Bool:
  match same_conversation tier session_active:
    case True{} TierRead{} True{}:
      True{}
    case _ _ _:
      False{}

# npm CLI installer script policy (`src/server/cliInstall.ts`: `npmInstallArgs()` and `installerEnv()`).
# Only recipes with an explicit `allowScripts` list run install scripts, and only for their listed package(s);
# recipes without `allowScripts` always pass `--ignore-scripts`. Inherited npm script/prefix overrides are stripped.
type NpmScriptPolicy is Data:
  NpmIgnoreAll{}
  NpmAllowListed{}
  NpmAllowAll{}

def npm_install_script_policy(has_allow_scripts: Bool) -> NpmScriptPolicy:
  match has_allow_scripts:
    case True{}:
      NpmAllowListed{}
    case False{}:
      NpmIgnoreAll{}

def npm_script_runs_for(policy: NpmScriptPolicy, is_allowlisted: Bool) -> Bool:
  match policy is_allowlisted:
    case NpmIgnoreAll{} _:
      False{}
    case NpmAllowListed{} True{}:
      True{}
    case NpmAllowListed{} False{}:
      False{}
    case NpmAllowAll{} _:
      True{}

type InstallerEnvVar is Data:
  InstallerNesting{}
  InstallerNpmLifecycle{}
  InstallerNpmScriptOrPrefixOverride{}
  InstallerPlainVar{}

def installer_env_keeps(v: InstallerEnvVar) -> Bool:
  match v:
    case InstallerPlainVar{}:
      True{}
    case _:
      False{}

# Copilot BYOK provider variable isolation on endpoint turns (`copilotEnv()`, `src/server/agents/copilot.ts`).
type CopilotByokVar is Data:
  CopilotByokSetByRun{}
  CopilotByokOther{}
  CopilotNonByok{}

def copilot_endpoint_keeps_inherited(v: CopilotByokVar) -> Bool:
  match v:
    case CopilotNonByok{}:
      True{}
    case _:
      False{}

# Model picker warning when a CLI runs on a custom endpoint whose context window it ignores
# (`showsEndpointContextWarning()`, `src/web/backends.ts`, `ENDPOINT_CONTEXT_IGNORED`, `src/shared/types.ts`).
def endpoint_context_warning_shown(cli_ignores_context: Bool, model_is_endpoint: Bool) -> Bool:
  Bool.and(cli_ignores_context, model_is_endpoint)

# Local-only webhook peer gate (`isLoopbackWebhookRequest()` in src/server/app.ts):
# `POST /api/hooks/:id` rejects any request from a non-loopback peer OR carrying proxy forwarding headers.
def hook_peer_allowed(is_loopback: Bool, has_forwarded: Bool) -> Bool:
  Bool.and(is_loopback, Bool.not(has_forwarded))

# Cline 3.0.77 workspace-trust boundary (`CLINE_TRUST_WORKSPACE` in `src/server/agents/cline.ts`):
# cleared (`''` via `CLINE_EMPTY_ENV`) on agent runs (`prepareCline`) and catalog probes (`clineProbeEnv`),
# and set (`'1'`) only for the read-only native config listing probe (`clineNative`).
type ClineExecKind is Data:
  ClineAgentRun{}
  ClineCatalogProbe{}
  ClineNativeConfigProbe{}

def cline_trust_workspace_allowed(k: ClineExecKind) -> Bool:
  match k:
    case ClineNativeConfigProbe{}:
      True{}
    case _:
      False{}

# Project-board app preview gate (`projectPreviewRequestAllowed()` in src/server/previewTarget.ts):
# `/api/groups/:id/preview*` serves ONLY from the project's own root folder(s) (`root` absent, `'cwd'`, or `'cwd:N'`
# for a valid extra project folder index), never a chat reply (`messageId`) or an agent worktree, and only when the
# project has a folder.
def project_preview_allowed(has_root: Bool, has_message_id: Bool, root_is_cwd: Bool) -> Bool:
  match has_root:
    case False{}:
      False{}
    case True{}:
      match has_message_id:
        case True{}:
          False{}
        case False{}:
          root_is_cwd

# Whether `AppPreview` accepts `relay-preview-select` postMessages (`previewAcceptsSelectMessage()`):
# never without a chat (`has_chat == False` on a project board) and never unless annotation mode is active.
def preview_accepts_select_message(has_chat: Bool, annotating: Bool) -> Bool:
  Bool.and(has_chat, annotating)

# Whether `AppPreview` mounts `.app-preview-problems` (`previewShowsProblemsBar()`):
# on a project board (`has_chat == False`), only when there are concrete runtime errors (`has_problems`),
# never an empty container for start failure/notice with no feedback button.
def preview_shows_problems_bar(has_chat: Bool, has_problems: Bool, has_issues: Bool) -> Bool:
  match has_problems:
    case True{}:
      True{}
    case False{}:
      Bool.and(has_chat, has_issues)

# Whether `AppPreview` offers the Edit tab (`previewShowsEditTab()`):
# never on a read-only project board (`has_chat == False`) and never without a resolved folder.
def preview_shows_edit_tab(has_chat: Bool, has_folder: Bool) -> Bool:
  Bool.and(has_chat, has_folder)

# Eligible folder-preview entry kinds (`FOLDER_PREVIEW_ENTRIES` in `src/shared/types.ts`,
# `hasPreviewableFolderEntry()` in `src/server/previewTarget.ts`, `hasFolderPreviewEntry()` in `src/web/appPreview.ts`).
type FolderPreviewEntry is Data:
  EntryCompose{}
  EntryDockerfile{}
  EntryPackageJson{}
  EntryIndexHtml{}
  EntryOtherHtml{}
  EntryOther{}

# Whether a directory entry qualifies the folder for "Preview this folder":
# ONLY a safe, non-symlink regular file matching `index.html`, `package.json`, `Dockerfile`, or a compose file.
# Other HTML files (e.g. `about.html`) are previewed per-file, never as a folder; directories, symlinks,
# and unsafe/private paths never qualify.
def folder_entry_qualifies(
  entry: FolderPreviewEntry,
  is_file: Bool,
  is_symlink: Bool,
  path_safe: Bool
) -> Bool:
  match entry is_file is_symlink path_safe:
    case EntryCompose{} True{} False{} True{}:
      True{}
    case EntryDockerfile{} True{} False{} True{}:
      True{}
    case EntryPackageJson{} True{} False{} True{}:
      True{}
    case EntryIndexHtml{} True{} False{} True{}:
      True{}
    case _ _ _ _:
      False{}

# Whether Files shows the "Preview this folder" button (`previewShowsFolderButton()` in `src/web/appPreview.ts`):
# ONLY when preview is available AND the folder holds an eligible preview entry.
def preview_shows_folder_button(has_preview: Bool, folder_previewable: Bool) -> Bool:
  Bool.and(has_preview, folder_previewable)

# Agent-generated media admission gate (`generatedMediaAllowed()` in `src/server/generatedMedia.ts`),
# covering raster images, audio, and video.
# Inline media requires count cap, per-kind size cap, valid magic bytes, allowed MIME (never SVG/HTML/
# HEIC/remote URLs), and declared-vs-sniffed kind match. File-backed media (`savedPath`) additionally
# requires `path_allowed_in_root` within an explicitly allowlisted root for that turn.
type GeneratedMediaSource is Data:
  MediaInline{}
  MediaFile{}

def generated_media_allowed(
  within_count_cap: Bool,
  within_size_cap: Bool,
  valid_media_magic: Bool,
  declared_mime_allowed: Bool,
  kind_matches_declared: Bool,
  src: GeneratedMediaSource,
  path_allowed_in_root: Bool
) -> Bool:
  match within_count_cap within_size_cap valid_media_magic declared_mime_allowed kind_matches_declared src path_allowed_in_root:
    case True{} True{} True{} True{} True{} MediaInline{} _:
      True{}
    case True{} True{} True{} True{} True{} MediaFile{} True{}:
      True{}
    case _ _ _ _ _ _ _:
      False{}

# Tool-returned media emission filter (`shouldEmitToolMedia()` in `src/server/agents/media.ts`):
# Never auto-embed media returned by read-only inspection tools or Harness Relay's own gateway tools.
def tool_media_emit_allowed(is_read_only_tool: Bool, is_gateway_tool: Bool) -> Bool:
  Bool.and(Bool.not(is_read_only_tool), Bool.not(is_gateway_tool))

# Default-disabled telemetry policy (`src/server/telemetry.ts`, `src/server/config.ts`):
# By default (`telemetry_enabled == False`, i.e. `RELAY_TELEMETRY` unset or `off`), Harness Relay
# enforces telemetry opt-out environment variables (`TelemetrySetDisabled`), drops ambient opt-in
# override variables (`TelemetryDropVar`), and leaves all unrelated variables untouched.
# Setting `RELAY_TELEMETRY=on` (`telemetry_enabled == True`) leaves ambient variables untouched.
type TelemetryVarKind is Data:
  TelemetryOptOut{}
  TelemetryOptInOverride{}
  TelemetryUnrelated{}

type TelemetryEnvAction is Data:
  TelemetrySetDisabled{}
  TelemetryDropVar{}
  TelemetryLeaveAmbient{}

def telemetry_env_outcome(telemetry_enabled: Bool, v: TelemetryVarKind) -> TelemetryEnvAction:
  match telemetry_enabled v:
    case True{} _:
      TelemetryLeaveAmbient{}
    case False{} TelemetryOptOut{}:
      TelemetrySetDisabled{}
    case False{} TelemetryOptInOverride{}:
      TelemetryDropVar{}
    case False{} TelemetryUnrelated{}:
      TelemetryLeaveAmbient{}

# Version-gated CLI telemetry flag emission (`cliTelemetryFlagAllowed()`, `copilotTelemetryFlagAllowed()`,
# `antigravityTelemetryFlagAllowed()` in `src/server/telemetry.ts`):
# Emitted ONLY when telemetry is disabled AND the CLI version is known AND meets the verified minimum,
# so older or unknown CLI builds never fail on an unrecognized flag.
def telemetry_cli_flag_emitted(telemetry_enabled: Bool, version_known: Bool, version_meets_min: Bool) -> Bool:
  match telemetry_enabled version_known version_meets_min:
    case False{} True{} True{}:
      True{}
    case _ _ _:
      False{}

# Per-adapter config telemetry opt-out (`antigravityRunSettings`, `museRunSettings`, `codexConfig`,
# `clineGlobalSettings`, `piSettings`, `opencodeRunConfig`, `launchArgs`):
# Open-agent sandbox-isolated adapters (`always_isolated == True`) always keep telemetry off so
# sandbox isolation never regresses; sign-in adapters & tools disable it by default (`telemetry_enabled == False`).
def telemetry_config_disabled(telemetry_enabled: Bool, always_isolated: Bool) -> Bool:
  match always_isolated:
    case True{}:
      True{}
    case False{}:
      Bool.not(telemetry_enabled)

# Tailscale pairing origin validation (`allowedPhoneOrigin()` in `src/server/app.ts`):
# `POST /api/auth/codes` emits `phoneUrl` ONLY when the URL is an `https://<name>.ts.net[:port]`
# origin (no path, query, fragment or credentials, valid port 1..65535 when present) whose hostname
# is in `RELAY_ALLOWED_HOSTS` (matched case-insensitively).
def phone_origin_allowed(
  is_https: Bool,
  is_ts_net: Bool,
  has_path_or_creds: Bool,
  port_valid: Bool,
  host_in_allowlist: Bool
) -> Bool:
  Bool.and(is_https,
    Bool.and(is_ts_net,
      Bool.and(Bool.not(has_path_or_creds),
        Bool.and(port_valid, host_in_allowlist))))

# Tailscale Serve entry admission (`servedUrl()` in `src/server/tailscale.ts`):
# Covers both background (`--bg`) and `Foreground` Serve layers. Rejects public Funnel, HTTP/TCP
# forwarding listeners, multi-handler configs (paths other than `/`), and proxies to another port.
def tailscale_serve_entry_allowed(
  is_funnel: Bool,
  is_http_or_tcp_forward: Bool,
  has_other_handlers: Bool,
  proxies_target_port: Bool
) -> Bool:
  Bool.and(Bool.not(is_funnel),
    Bool.and(Bool.not(is_http_or_tcp_forward),
      Bool.and(Bool.not(has_other_handlers), proxies_target_port)))

# Tailscale Serve phone-address lookup route (`phoneAddressRoute()` / `resolvePhoneAddress()` in `src/server/tailscale.ts`):
# Without a `.ts.net` host in `RELAY_ALLOWED_HOSTS`, never queries Tailscale or the desktop parent.
# With a desktop parent (including Windows WSL2 over stdio, where Tailscale runs on Windows), asks
# the desktop parent; otherwise (`npm start`), runs local `tailscale`.
type PhoneAddressRoute is Data:
  PhoneRouteNone{}
  PhoneRouteDesktopParent{}
  PhoneRouteLocalTailscale{}

def phone_address_route(has_ts_net_allowed: Bool, has_desktop_parent: Bool) -> PhoneAddressRoute:
  match has_ts_net_allowed has_desktop_parent:
    case False{} _:
      PhoneRouteNone{}
    case True{} True{}:
      PhoneRouteDesktopParent{}
    case True{} False{}:
      PhoneRouteLocalTailscale{}

# Windows Certum SimplySign automated code signing gate (`scripts/sign-win.ts`, `.github/workflows/release.yml`).
# Fail-closed configuration validation:
# - Without `CERTUM_CERT_ALIAS` and no other Certum settings: cleanly disabled (`WinSignDisabled`).
# - Without `CERTUM_CERT_ALIAS` when any other Certum setting/secret is present: refused (`WinSignConfigError`).
# - With `CERTUM_CERT_ALIAS`, any invalid alias, missing/invalid secret, or invalid card: refused (`WinSignConfigError`).
# - Only when all fields are valid: configured (`WinSignConfigured`).
type WinSignConfigOutcome is Data:
  WinSignDisabled{}
  WinSignConfigured{}
  WinSignConfigError{}

def win_signing_config_outcome(
  has_alias: Bool,
  alias_valid: Bool,
  has_any_other: Bool,
  secrets_valid: Bool,
  card_valid: Bool
) -> WinSignConfigOutcome:
  match has_alias alias_valid has_any_other secrets_valid card_valid:
    case False{} _ False{} _ _:
      WinSignDisabled{}
    case False{} _ True{} _ _:
      WinSignConfigError{}
    case True{} True{} _ True{} True{}:
      WinSignConfigured{}
    case True{} _ _ _ _:
      WinSignConfigError{}

# Release-candidate exclusion gate (`shouldRunWinSigning()` in `scripts/sign-win.ts`, `win_signing` job):
# Windows signing runs ONLY for final releases (`is_prerelease == False`) with valid configuration;
# release candidates (`is_prerelease == True`) are NEVER signed on Windows.
def win_signing_runs(config: WinSignConfigOutcome, is_prerelease: Bool) -> Bool:
  match config is_prerelease:
    case WinSignConfigured{} False{}:
      True{}
    case _ _:
      False{}

# Release publishing gate for Windows signing (`release` job `if:` condition in `.github/workflows/release.yml`):
# When Windows signing is enabled, `sign_win` MUST succeed (never skipped or failed);
# when disabled, `sign_win` must be skipped or succeeded (never failed).
def release_win_signing_ok(win_signing_enabled: Bool, sign_win_succeeded: Bool, sign_win_skipped: Bool) -> Bool:
  match win_signing_enabled sign_win_succeeded sign_win_skipped:
    case True{} True{} _:
      True{}
    case True{} False{} _:
      False{}
    case False{} True{} _:
      True{}
    case False{} False{} True{}:
      True{}
    case False{} False{} False{}:
      False{}

# Certum secret isolation across Release workflow jobs:
# Certum credentials may ONLY enter the shell-only `win_signing` config check and the no-npm signing jobs
# (`sign_win_app`, `sign_win`); NEVER any job that installs/runs npm packages (`build`, `pack_win`, `check`, `e2e`)
# or unrelated release jobs (`tokens`, `version`, `signing`, `sign_mac`, `release`, `attest`, `docker`).
type ReleaseJobKind is Data:
  JobWinSigningCheck{}
  JobSignWinApp{}
  JobSignWinInstaller{}
  JobRunsNpm{}
  JobOther{}

def certum_secrets_allowed_in_job(job: ReleaseJobKind) -> Bool:
  match job:
    case JobWinSigningCheck{}:
      True{}
    case JobSignWinApp{}:
      True{}
    case JobSignWinInstaller{}:
      True{}
    case JobRunsNpm{}:
      False{}
    case JobOther{}:
      False{}

# Windows auto-update Authenticode continuity gate (`verifyWindowsInstaller()` in `desktop/src/update.ts`):
# - Unsigned running app (`WinCurNotSigned`, e.g. pre-signing install, RC, dev build): upgrades seamlessly.
# - Validly signed running app (`WinCurValid`): downloaded installer MUST be valid AND match the publisher CN.
# - Tampered / invalidly signed running app (`WinCurInvalid`): fails closed.
type WinCurrentSig is Data:
  WinCurNotSigned{}
  WinCurValid{}
  WinCurInvalid{}

def win_update_allowed(current: WinCurrentSig, installer_valid: Bool, signer_matches: Bool) -> Bool:
  match current installer_valid signer_matches:
    case WinCurNotSigned{} _ _:
      True{}
    case WinCurValid{} True{} True{}:
      True{}
    case _ _ _:
      False{}

# End-to-end real-preview verification (`preview_verify`, src/server/previewVerify.ts).
# Strictly conversation-isolated and read-only (`TierRead`).
# Verifying an existing session or static preview is allowed at any permission (including unattended);
# starting an ephemeral npm (`build`/`server`) preview requires interactive (`unattended = False`) edit or full;
# starting an ephemeral container (`Dockerfile`/`compose`) preview requires interactive (`unattended = False`) full.
type PreviewVerifyMode is Data:
  PVModeStatic{}
  PVModeBuild{}
  PVModeServer{}
  PVModeContainer{}

type PreviewVerifyPerm is Data:
  PVPermReadOnly{}
  PVPermEdit{}
  PVPermFull{}

def preview_verify_allowed(
  same_conversation: Bool,
  tier: GatewayTier,
  mode: PreviewVerifyMode,
  perm: PreviewVerifyPerm,
  uses_existing: Bool,
  unattended: Bool
) -> Bool:
  match same_conversation tier mode perm uses_existing unattended:
    case True{} TierRead{} _ _ True{} _:
      True{}
    case True{} TierRead{} PVModeStatic{} _ False{} _:
      True{}
    case True{} TierRead{} PVModeBuild{} PVPermEdit{} False{} False{}:
      True{}
    case True{} TierRead{} PVModeBuild{} PVPermFull{} False{} False{}:
      True{}
    case True{} TierRead{} PVModeServer{} PVPermEdit{} False{} False{}:
      True{}
    case True{} TierRead{} PVModeServer{} PVPermFull{} False{} False{}:
      True{}
    case True{} TierRead{} PVModeContainer{} PVPermFull{} False{} False{}:
      True{}
    case _ _ _ _ _ _:
      False{}

# Ephemeral verification Chromium proxy allowlist (`previewVerifyProxyAllowed()`, src/server/previewVerify.ts).
# Only connections to the single ephemeral preview host and loopback port are permitted (covering
# plain HTTP and same-target CONNECT tunnels Chromium uses for `ws://` WebSockets to that loopback port).
def preview_verify_proxy_allowed(host_matches: Bool, port_matches: Bool, is_secure: Bool) -> Bool:
  match host_matches port_matches is_secure:
    case True{} True{} _:
      True{}
    case _ _ _:
      False{}

# Bounded concurrency queue for `previewForwarder()` (src/server/previewRuntime.ts).
# Keeps active `docker exec` processes capped while queuing HTTP/2 bursts up to the queue cap,
# rejecting with 429 once both active and queue slots are full.
type PreviewForwardDecision is Data:
  ForwardRun{}
  ForwardQueue{}
  ForwardReject{}

def preview_forward_decision(under_active_cap: Bool, under_queue_cap: Bool) -> PreviewForwardDecision:
  match under_active_cap under_queue_cap:
    case True{} _:
      ForwardRun{}
    case False{} True{}:
      ForwardQueue{}
    case False{} False{}:
      ForwardReject{}

# Preview snapshot secret-name filter (`isPreviewSecretName()`, src/server/previewFiles.ts).
# Returns True when a file/directory entry is ALLOWED into a preview snapshot (not withheld as secret):
# - Non-secret names are always allowed.
# - Directories, strict secrets (dotfiles, keys/certs, SSH keys, secret/credential/password/api-key/private-key),
#   and non-frontend/non-style extensions (e.g. token.json, api-token.txt, tokens.py) are always withheld.
# - Any file containing an auth/secret qualifier OR a non-safe token word (concatenated like `authtoken.ts`,
#   or singular `token` in code like `privateToken.ts`/`token1.ts`/`token.ts`) is always withheld (fail-closed).
# - Only stylesheets (`tokens.css`) and frontend JS/TS/Vue/Svelte/Astro modules whose token-matching words
#   are exact safe forms (`tokens`, `tokenizer`, `tokenize`, ...) with no auth qualifier are allowed.
type PreviewTokenExtKind is Data:
  TokenExtStyle{}
  TokenExtFrontendCode{}
  TokenExtOther{}

def preview_secret_file_allowed(
  looks_secret: Bool,
  is_file: Bool,
  strict_secret: Bool,
  ext_kind: PreviewTokenExtKind,
  all_token_words_safe: Bool,
  has_auth_qualifier: Bool
) -> Bool:
  match looks_secret is_file strict_secret ext_kind all_token_words_safe has_auth_qualifier:
    case False{} _ _ _ _ _:
      True{}
    case True{} True{} False{} TokenExtStyle{} True{} False{}:
      True{}
    case True{} True{} False{} TokenExtFrontendCode{} True{} False{}:
      True{}
    case _ _ _ _ _ _:
      False{}

# Exclusion of host-generated `dist/` folders from npm preview snapshots (`isExcludedNpmBuildDir()`, src/server/previewFiles.ts).
# Only excludes `dist/` in the target project folder when that mode will rebuild it (`build` mode always;
# `server` mode only when the target `package.json` declares a `build` script), preventing stale host artifacts
# from masking broken builds in `preview_verify` without breaking no-build servers or sibling workspace packages.
def preview_excludes_dist_dir(
  mode: PreviewVerifyMode,
  is_dist_name: Bool,
  is_target_folder: Bool,
  has_build_script: Bool
) -> Bool:
  match mode is_dist_name is_target_folder has_build_script:
    case PVModeBuild{} True{} True{} _:
      True{}
    case PVModeServer{} True{} True{} True{}:
      True{}
    case _ _ _ _:
      False{}

# Whether the npm preview runtime runs `npm run build` before serving (`startPreviewRuntime()`, src/server/previewRuntime.ts).
# `build` mode always builds; `server` mode builds whenever `package.json` defines a `build` script.
def preview_server_runs_build(mode: PreviewVerifyMode, has_build_script: Bool) -> Bool:
  match mode has_build_script:
    case PVModeBuild{} _:
      True{}
    case PVModeServer{} True{}:
      True{}
    case _ _:
      False{}

# Diagnostic error-page fallback for failed document navigations (`shouldRenderPreviewErrorPage()`, src/server/appPreviews.ts).
# Prevents silent blank iframes on empty/non-HTML 4xx/5xx document responses while never altering API responses or healthy pages.
def preview_error_page_needed(
  is_error_status: Bool,
  is_doc_nav: Bool,
  is_html: Bool,
  has_visible_body: Bool
) -> Bool:
  match is_error_status is_doc_nav is_html has_visible_body:
    case True{} True{} False{} _:
      True{}
    case True{} True{} True{} False{}:
      True{}
    case _ _ _ _:
      False{}

# HTTPS Home Screen session restore gate (`httpsSessionRestoreAllowed()`, src/server/app.ts).
# Only restores a missing `X-Relay-Key` from an inherited `__Host-relay_session` cookie on HTTPS
# non-loopback allowed hosts with an exact same-origin `Origin`, acceptable `Sec-Fetch-Site`,
# a valid session cookie, and within the per-source-session rate limit.
def https_session_restore_allowed(
  is_https: Bool,
  is_loopback: Bool,
  host_allowed: Bool,
  origin_exact_match: Bool,
  sec_fetch_site_ok: Bool,
  has_valid_host_cookie: Bool,
  within_rate_limit: Bool
) -> Bool:
  match is_https is_loopback host_allowed origin_exact_match sec_fetch_site_ok has_valid_host_cookie within_rate_limit:
    case True{} False{} True{} True{} True{} True{} True{}:
      True{}
    case _ _ _ _ _ _ _:
      False{}

# Persistent Tailscale Serve setup plan (`persistentSharePlan()`, src/server/tailscale.ts).
# Unlike `sharePlan()`, an ephemeral `Foreground` share is NOT treated as already persistently shared
# so setup upgrades it to `tailscale serve --bg` (surviving computer restarts).
type TsPersistentPlan is Data:
  TsPlanShared{}
  TsPlanShare{}
  TsPlanPortsTaken{}
  TsPlanUnknown{}

def tailscale_persistent_plan(
  status_readable: Bool,
  has_persistent_share: Bool,
  has_free_https_port: Bool
) -> TsPersistentPlan:
  match status_readable has_persistent_share has_free_https_port:
    case False{} _ _:
      TsPlanUnknown{}
    case True{} True{} _:
      TsPlanShared{}
    case True{} False{} True{}:
      TsPlanShare{}
    case True{} False{} False{}:
      TsPlanPortsTaken{}

# Computer 2-step Tailscale readiness (`isTailscaleSetupReady()`, src/server/tailscale.ts).
# Ready only when Step 1 (installed & signed in) AND Step 2 (persistent `--bg` Serve rule
# and `.ts.net` host allowed by the server) are both complete.
def tailscale_setup_ready(
  installed: Bool,
  running: Bool,
  persistent: Bool,
  host_allowed: Bool
) -> Bool:
  match installed running persistent host_allowed:
    case True{} True{} True{} True{}:
      True{}
    case _ _ _ _:
      False{}

# Read-only iCalendar (.ics) subscription URL safety (`checkIcsUrl()`, src/server/connectors/icsFeed.ts).
# Remote feeds must be HTTPS without userinfo or hash, and never target Relay's own ports.
def ics_url_allowed(
  is_https: Bool,
  is_loopback: Bool,
  has_userinfo: Bool,
  has_hash: Bool,
  is_relay_port: Bool
) -> Bool:
  match is_https is_loopback has_userinfo has_hash is_relay_port:
    case True{} _ False{} False{} False{}:
      True{}
    case False{} True{} False{} False{} False{}:
      True{}
    case _ _ _ _ _:
      False{}

# Read-only iCalendar (.ics) write guard (`icsCanWrite()`, src/server/connectors/icsFeed.ts).
# Subscribed .ics calendars NEVER allow write operations (calendar_create / calendar_invite).
def ics_can_write(is_ics: Bool, has_write_intent: Bool) -> Bool:
  match is_ics has_write_intent:
    case True{} _:
      False{}
    case False{} True{}:
      True{}
    case False{} False{}:
      False{}

# ICS calendar edit secret handling (`icsEditDecision()`, ConnectorStore.saveCalendar(), src/server/connectors/icsFeed.ts).
# Editing an existing ICS calendar without changing its masked URL preserves SecretStore (`IcsKeep`);
# submitting a masked placeholder as a new or changed URL is always rejected (`IcsReject`);
# submitting a real (non-masked) new or changed URL updates SecretStore (`IcsUpdate`).
type IcsEditDecision is Data:
  IcsKeep{}
  IcsUpdate{}
  IcsReject{}

def ics_edit_decision(was_ics: Bool, url_unchanged: Bool, url_is_masked: Bool) -> IcsEditDecision:
  match was_ics url_unchanged url_is_masked:
    case True{} True{} _:
      IcsKeep{}
    case _ _ True{}:
      IcsReject{}
    case _ _ False{}:
      IcsUpdate{}

# CalDAV discovery secret isolation (`caldavDiscoverMayReuseSecret()`, POST /api/connectors/calendar/discover).
# A saved ICS calendar stores its private feed URL in SecretStore under `calendar-<id>`:
# CalDAV discovery MUST NEVER reuse that secret as a Basic Auth password.
def caldav_discover_may_reuse_secret(kept_is_ics: Bool, host_fits: Bool) -> Bool:
  match kept_is_ics host_fits:
    case False{} True{}:
      True{}
    case _ _:
      False{}

# Google Cloud Desktop OAuth client_secret.json import validation (`parseGoogleClientJson()`, src/web/oauth.ts).
# Only Desktop (`installed`) JSON within size limit with valid client_id and client_secret is accepted.
def google_client_json_accepted(
  within_size: Bool,
  is_installed: Bool,
  has_valid_client_id: Bool,
  has_valid_secret: Bool
) -> Bool:
  match within_size is_installed has_valid_client_id has_valid_secret:
    case True{} True{} True{} True{}:
      True{}
    case _ _ _ _:
      False{}

# Outlook PowerShell send-permission gate (`outlookPsCanSend()`, src/server/connectors/outlookPs.ts).
# Sending or drafting mail requires a separate explicit send session bound to the exact same account and tenant.
def outlook_ps_can_send(
  has_send_session: Bool,
  same_account: Bool,
  same_tenant: Bool
) -> Bool:
  match has_send_session same_account same_tenant:
    case True{} True{} True{}:
      True{}
    case _ _ _:
      False{}

# Outlook PowerShell outbox sender pinning (`outlookPsOutboxSenderMatches()`, src/server/connectors/outlookPs.ts).
# Queued mail_send and calendar_invite outbox items MUST NEVER fire if the signed-in account or tenant changed.
def outlook_ps_outbox_sender_matches(
  connected: Bool,
  has_pinned: Bool,
  same_account: Bool,
  same_tenant: Bool
) -> Bool:
  match connected has_pinned same_account same_tenant:
    case True{} True{} True{} True{}:
      True{}
    case _ _ _ _:
      False{}

# Loopback CDP URL validation (`localChromeCdpUrlAllowed()`, src/shared/apps.ts).
# Only `http://` on a loopback host with an explicit port outside Harness Relay's own ports,
# and with no credentials, path, query, or fragment.
def local_chrome_cdp_url_allowed(
  is_http: Bool,
  is_loopback_host: Bool,
  has_valid_port: Bool,
  is_relay_port: Bool,
  has_creds_or_extra: Bool
) -> Bool:
  match is_http is_loopback_host has_valid_port is_relay_port has_creds_or_extra:
    case True{} True{} True{} False{} False{}:
      True{}
    case _ _ _ _ _:
      False{}

# Opt-in local Chromium browser MCP turn gate (`localChromeTurnAllowed()`, src/shared/apps.ts).
# Strictly opt-in (`enabled`), requires Browser access, interactive desktop GUI session, `npx`,
# a CLI that supports stdio MCP, valid mode configuration (`auto` or validated loopback CDP URL),
# and full access whenever the CLI sandboxes stdio MCP servers. Never attached on unattended runs.
def local_chrome_turn_allowed(
  enabled: Bool,
  has_browser_access: Bool,
  unattended: Bool,
  desktop_available: Bool,
  npx_available: Bool,
  cli_supports_stdio_mcp: Bool,
  sandboxed_mcp: Bool,
  is_full_access: Bool,
  mode_config_ok: Bool
) -> Bool:
  match enabled has_browser_access unattended desktop_available npx_available cli_supports_stdio_mcp sandboxed_mcp is_full_access mode_config_ok:
    case True{} True{} False{} True{} True{} True{} False{} _ True{}:
      True{}
    case True{} True{} False{} True{} True{} True{} True{} True{} True{}:
      True{}
    case _ _ _ _ _ _ _ _ _:
      False{}

# Browser history back gate (`browserBackAction()`, src/server/browser/session.ts).
# Prevents bfcache from restoring a history entry that is missing, blocked/moved/mixed, or needs asking first.
type BrowserBackAction is Data:
  BackRefuse{}
  BackAskViaGoTo{}
  BackHistoryEntry{}

def browser_back_action(
  has_prev_web_entry: Bool,
  is_blocked_or_moved_or_mixed: Bool,
  needs_ask: Bool
) -> BrowserBackAction:
  match has_prev_web_entry is_blocked_or_moved_or_mixed needs_ask:
    case False{} _ _:
      BackRefuse{}
    case True{} True{} _:
      BackRefuse{}
    case True{} False{} True{}:
      BackAskViaGoTo{}
    case True{} False{} False{}:
      BackHistoryEntry{}

# Proactive tool request proposal gate (`toolRequestAllowed()`, src/shared/capabilities.ts).
# Members may only queue an in-chat tool request card when the turn is interactive (not unattended),
# the tool is neither already attached nor unavailable nor gated behind full access (preventing
# permission escalation), and no pending card already exists for the same capability.
def tool_request_allowed(
  is_unattended: Bool,
  is_attached: Bool,
  is_unavailable: Bool,
  is_needs_full_access: Bool,
  already_pending: Bool
) -> Bool:
  match is_unattended is_attached is_unavailable is_needs_full_access already_pending:
    case False{} False{} False{} False{} False{}:
      True{}
    case _ _ _ _ _:
      False{}

# Proactive tool request confirmation gate (`toolRequestApplyAction()`, src/shared/capabilities.ts).
# Re-evaluated on the server when the user answers a tool request card: never enables on unattended
# or unconfirmed calls, never auto-enables `needs-setup` items (guides to Settings instead), settles
# `attached` idempotently, refuses `missing`/`unavailable`/`needs-full-access`, and refuses
# `local_browser` if desktop/npx/mode readiness was lost since the card was proposed.
type CapabilityApplyStatus is Data:
  CapMissing{}
  CapAttached{}
  CapNeedsSetup{}
  CapNeedsFullAccess{}
  CapUnavailable{}
  CapCanEnable{}

type ToolRequestAction is Data:
  ToolReqRefuse{}
  ToolReqOpenSettings{}
  ToolReqAlreadyAttached{}
  ToolReqEnable{}

def tool_request_apply_action(
  is_unattended: Bool,
  is_confirmed_by_user: Bool,
  status: CapabilityApplyStatus,
  is_local_browser: Bool,
  is_desktop_ready: Bool
) -> ToolRequestAction:
  match is_unattended is_confirmed_by_user status is_local_browser is_desktop_ready:
    case True{} _ _ _ _:
      ToolReqRefuse{}
    case False{} False{} _ _ _:
      ToolReqRefuse{}
    case False{} True{} CapNeedsSetup{} _ _:
      ToolReqOpenSettings{}
    case False{} True{} CapAttached{} _ _:
      ToolReqAlreadyAttached{}
    case False{} True{} CapCanEnable{} True{} False{}:
      ToolReqRefuse{}
    case False{} True{} CapCanEnable{} True{} True{}:
      ToolReqEnable{}
    case False{} True{} CapCanEnable{} False{} _:
      ToolReqEnable{}
    case False{} True{} _ _ _:
      ToolReqRefuse{}

# Policy-refusal member handoff card attachment gate (`policyHandoffAllowed()`, src/shared/policyHandoff.ts).
# Only attaches when interactive (not unattended), not a discovery clarification thread, not an
# internal sub-model call, at least one eligible candidate exists, and not already attached.
def policy_handoff_allowed(
  is_unattended: Bool,
  is_discovery: Bool,
  is_sub_model: Bool,
  has_candidates: Bool,
  already_attached: Bool
) -> Bool:
  match is_unattended is_discovery is_sub_model has_candidates already_attached:
    case False{} False{} False{} True{} False{}:
      True{}
    case _ _ _ _ _:
      False{}

# Policy-refusal member handoff confirmation gate (`policyHandoffApplyAction()`, src/shared/policyHandoff.ts).
# Re-evaluated on the server when the user answers a policy-handoff card: requires user confirmation
# and pending status; dismiss succeeds while pending; switching additionally requires an idle chat,
# an option on the card, live target readiness, and an unpaused target.
type PolicyHandoffAction is Data:
  HandoffRefuse{}
  HandoffDismiss{}
  HandoffSwitchMember{}
  HandoffAddAndSwitch{}

def policy_handoff_apply_action(
  is_user_confirmed: Bool,
  is_idle: Bool,
  is_pending: Bool,
  is_dismiss: Bool,
  option_valid: Bool,
  is_existing_member: Bool,
  target_ready: Bool,
  target_paused: Bool
) -> PolicyHandoffAction:
  match is_user_confirmed is_idle is_pending is_dismiss option_valid is_existing_member target_ready target_paused:
    case True{} _ True{} True{} _ _ _ _:
      HandoffDismiss{}
    case True{} True{} True{} False{} True{} True{} True{} False{}:
      HandoffSwitchMember{}
    case True{} True{} True{} False{} True{} False{} True{} False{}:
      HandoffAddAndSwitch{}
    case _ _ _ _ _ _ _ _:
      HandoffRefuse{}

# Remote app preview domain resolution (`resolvePreviewDomain()`, src/shared/previewDomain.ts).
# A valid saved override in Settings → Advanced wins over startup `RELAY_PREVIEW_DOMAIN`;
# invalid stored or env values fail closed.
type PreviewDomainSource is Data:
  SavedDomain{}
  EnvDomain{}
  UnsetDomain{}

def preview_domain_resolve(saved_valid: Bool, env_valid: Bool) -> PreviewDomainSource:
  match saved_valid env_valid:
    case True{} _:
      SavedDomain{}
    case False{} True{}:
      EnvDomain{}
    case False{} False{}:
      UnsetDomain{}

# Remote app preview access & same-site isolation gate (`remotePreviewFailureReason()`,
# src/shared/previewDomain.ts; `previewAddress()`, src/server/previewTarget.ts).
# Local loopback browsers always use `p-….localhost`; remote browsers require HTTPS and a
# valid dedicated preview domain that does not share a site (eTLD+1) with the chat host.
type RemotePreviewDecision is Data:
  PreviewAllowLocal{}
  PreviewAllowRemote{}
  PreviewDenyNotHttps{}
  PreviewDenyMissingDomain{}
  PreviewDenySameSite{}

def remote_preview_gate(
  is_local: Bool,
  is_https: Bool,
  domain_valid: Bool,
  shares_site: Bool
) -> RemotePreviewDecision:
  match is_local is_https domain_valid shares_site:
    case True{} _ _ _:
      PreviewAllowLocal{}
    case False{} False{} _ _:
      PreviewDenyNotHttps{}
    case False{} True{} False{} _:
      PreviewDenyMissingDomain{}
    case False{} True{} True{} True{}:
      PreviewDenySameSite{}
    case False{} True{} True{} False{}:
      PreviewAllowRemote{}

# Remote preview domain save validation (`validatePreviewDomain()`, src/shared/previewDomain.ts;
# `SettingsStore.setPreviewDomain()`, src/server/settings.ts).
# Rejects invalid DNS syntax, `.localhost`, and any domain sharing a site with a remote parent host.
def preview_domain_save_allowed(
  syntax_valid: Bool,
  is_localhost: Bool,
  parent_is_local: Bool,
  shares_site: Bool
) -> Bool:
  match syntax_valid is_localhost parent_is_local shares_site:
    case True{} False{} True{} _:
      True{}
    case True{} False{} False{} False{}:
      True{}
    case _ _ _ _:
      False{}

# CSP `frame-src` remote preview domain guard (`previewFramePolicy()`, src/server/ports.ts).
# Only syntactically valid non-localhost DNS domains may be interpolated into `frame-src`.
def csp_includes_preview_domain(syntax_valid: Bool, is_localhost: Bool) -> Bool:
  match syntax_valid is_localhost:
    case True{} False{}:
      True{}
    case _ _:
      False{}

# Built-in preview-only HTTPS listener bind gate (`previewTlsBindAllowed()`, src/shared/previewDomain.ts;
# `PreviewTlsManager.startListener()`, src/server/previewTls.ts).
# Binds ONLY to a validated private Tailscale CGNAT IPv4 (`100.64.0.0/10`) on an unprivileged port
# (`1024..65535`) — never `0.0.0.0`, never a public IP, and never a privileged port.
def preview_tls_bind_allowed(is_tailscale_ipv4: Bool, port_unprivileged: Bool) -> Bool:
  match is_tailscale_ipv4 port_unprivileged:
    case True{} True{}:
      True{}
    case _ _:
      False{}

# Built-in preview-only HTTPS listener request gate (`previewTlsRequestAllowed()`, src/server/previewTls.ts).
# Always rejects `*.localhost`; serves ONLY active managed remote preview hostnames or a valid active
# one-time health probe whose `Host` matches `expectedHost`; never `/api/*`, `*.localhost`, or chat UI.
def preview_tls_request_allowed(
  is_remote_preview_host: Bool,
  is_localhost_host: Bool,
  is_valid_probe: Bool,
  probe_host_matches: Bool
) -> Bool:
  match is_remote_preview_host is_localhost_host is_valid_probe probe_host_matches:
    case _ True{} _ _:
      False{}
    case True{} False{} _ _:
      True{}
    case False{} False{} True{} True{}:
      True{}
    case False{} False{} _ _:
      False{}

# CSP `frame-src` non-443 HTTPS port suffix guard (`previewFramePolicy()`, src/server/ports.ts).
# Emits `:<port>` only when the preview domain is valid non-localhost and `port` is a valid non-443 port.
def csp_preview_port_suffix(
  syntax_valid: Bool,
  is_localhost: Bool,
  port_unprivileged: Bool,
  is_default_443: Bool
) -> Bool:
  match syntax_valid is_localhost port_unprivileged is_default_443:
    case True{} False{} True{} False{}:
      True{}
    case _ _ _ _:
      False{}

# Unborn nested git repository pre-skip guard (`isClearlyUnbornRepo()`, src/server/workspace.ts).
# Pre-skips a nested folder during `git add` recovery ONLY when `dir` and `.git` are real directories
# (not symlinks or `.git` files), `HEAD` is a regular file with a symbolic `ref:` pointing to a safe
# `refs/...` path (walking intermediate segments without following symlinks), and neither the loose
# ref, `packed-refs`, `reftable`, nor `commondir` exists. Conservative so committed or unusual nested
# repositories are never falsely skipped.
def unborn_repo_preskip_allowed(
  dot_git_is_real_dir: Bool,
  head_is_symbolic_ref: Bool,
  ref_path_safe: Bool,
  has_loose_ref: Bool,
  has_packed_refs: Bool,
  has_reftable: Bool,
  has_commondir: Bool
) -> Bool:
  match dot_git_is_real_dir head_is_symbolic_ref ref_path_safe has_loose_ref has_packed_refs has_reftable has_commondir:
    case True{} True{} True{} False{} False{} False{} False{}:
      True{}
    case _ _ _ _ _ _ _:
      False{}

# Bounded retry gate for excluding unborn nested git repositories during `stageOnce()`
# (`shouldRetryUnbornStage()`, src/server/workspace.ts).
# Retries ONLY when `git add` failed, attempts remain below `MAX_UNBORN_RETRIES`, stderr reported an
# unborn nested repo, and at least one new path was added to the exclude list (strict progress & cap).
def unborn_stage_retry_allowed(
  exit_code_zero: Bool,
  below_max_retries: Bool,
  has_reported_unborn: Bool,
  found_new: Bool
) -> Bool:
  match exit_code_zero below_max_retries has_reported_unborn found_new:
    case False{} True{} True{} True{}:
      True{}
    case _ _ _ _:
      False{}






