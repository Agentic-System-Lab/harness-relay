import Base

# Formal model of private projects (docs/architecture.md, "Private projects"; src/server/privacy/,
# src/shared/privacy.ts), mode M1: a private project's chats stay on this computer.
# - Channels (`channelOpen`): every way Harness Relay itself hands a chat's words to a model, a service, another
#   chat or another computer is closed for a private chat; all are open for any other.
# - The one gate (`assertDestination`): the lead member's runs and the models the server asks itself never reach a
#   private chat; a member's turn does only while this Harness Relay is ready, below full access and without
#   Approve for me, as an open agent on a model connection on this computer (`member_allowed`).
# - Readiness (`privacyReadiness`): no model key in the server's environment, not reached from elsewhere, not shared
#   over Tailscale, not on Windows.
# - A project's privacy (`privacyChange`): set only as it becomes a project with no chat yet, never cleared.
# - Moves (`privateMoveAllowed`): a private chat never leaves its project, and a chat that said something never
#   comes into one.

# The channels, by kind (`CHANNELS` in src/server/privacy/channels.ts).
type Channel is Data:
  # The lead member's runs: titles and sorting, teams, review, Approve for me, skills, drafts, project plans.
  ChLead{}
  # The models the server asks itself: the decision model, RLM's sub-model, voice in the cloud.
  ChServerModel{}
  # What reads across chats: memory, suggestions, AgentsView, a notification's words.
  ChCrossChat{}
  # Tools and services: the gateway, MCP servers, the computer, previews, commands, automations, sharing.
  ChTool{}
  # A chat leaving its project: a branch, a move.
  ChLeave{}

def channel_open(private: Bool, ch: Channel) -> Bool:
  match ch:
    case ChLead{}:
      Bool.not(private)
    case ChServerModel{}:
      Bool.not(private)
    case ChCrossChat{}:
      Bool.not(private)
    case ChTool{}:
      Bool.not(private)
    case ChLeave{}:
      Bool.not(private)

# A chat's permission level (`PermissionLevel`).
type Level is Data:
  LvReadOnly{}
  LvEdit{}
  # Approve for me: the lead member reads each request with the user's messages.
  LvAuto{}
  LvFull{}

# The levels a private chat may have (`privateLevelAllowed`, `PRIVATE_LEVELS`).
def level_allowed(l: Level) -> Bool:
  match l:
    case LvReadOnly{}:
      True{}
    case LvEdit{}:
      True{}
    case LvAuto{}:
      False{}
    case LvFull{}:
      False{}

# A member's CLI: an open agent, which runs in Harness Relay's own sandbox kept to its model's host, or another.
type Cli is Data:
  CliOpen{}
  CliOther{}

def is_open(c: Cli) -> Bool:
  match c:
    case CliOpen{}:
      True{}
    case CliOther{}:
      False{}

# Where a member's model is: none, a provider's API, a connection that is gone, one elsewhere, one on this computer.
type ModelPlace is Data:
  ModelNone{}
  ModelApi{}
  ModelUnknown{}
  ModelRemote{}
  ModelLocal{}

def is_local(m: ModelPlace) -> Bool:
  match m:
    case ModelNone{}:
      False{}
    case ModelApi{}:
      False{}
    case ModelUnknown{}:
      False{}
    case ModelRemote{}:
      False{}
    case ModelLocal{}:
      True{}

# Whether this Harness Relay is ready for private turns (`privacyReadiness().ready`).
def ready(env_keys: Bool, remote: Bool, tailscale: Bool, windows: Bool) -> Bool:
  Bool.not(Bool.or(env_keys, Bool.or(remote, Bool.or(tailscale, windows))))

# Whether a member's turn passes the gate (`assertDestination`, kind 'member').
def member_allowed(private: Bool, is_ready: Bool, c: Cli, m: ModelPlace, l: Level) -> Bool:
  match private:
    case False{}:
      True{}
    case True{}:
      Bool.and(is_ready, Bool.and(level_allowed(l), Bool.and(is_open(c), is_local(m))))

# Whether a run of the lead member's, or a model the server asks itself, passes the gate for a chat
# (`assertDestination`, kinds 'lead' and 'model').
def server_run_allowed(private: Bool, ch: Channel) -> Bool:
  channel_open(private, ch)

# What becomes of a group's privacy when it is asked to change (`privacyChange`).
type PrivacyOutcome is Data:
  PrivacyRefused{}
  PrivacyKept{private: Bool}

# A project made private now: refused when it was a project already or holds a chat (`busy`).
def made_private(busy: Bool) -> PrivacyOutcome:
  match busy:
    case True{}:
      PrivacyRefused{}
    case False{}:
      PrivacyKept{True{}}

def privacy_change(was_private: Bool, was_project: Bool, has_chats: Bool, on: Bool, make_private: Bool) -> PrivacyOutcome:
  match was_private on:
    case True{} False{}:
      PrivacyRefused{}
    case False{} False{}:
      match make_private:
        case True{}:
          PrivacyRefused{}
        case False{}:
          PrivacyKept{False{}}
    case wp True{}:
      match make_private:
        case True{}:
          made_private(Bool.or(was_project, has_chats))
        case False{}:
          PrivacyKept{wp}

# Whether a group is private after a change: a refused one stays as it was (`was`).
def private_after(was: Bool, o: PrivacyOutcome) -> Bool:
  match o:
    case PrivacyRefused{}:
      was
    case PrivacyKept{p}:
      p

# Whether a chat may move between groups (`privateMoveAllowed`).
def move_allowed(same: Bool, from_private: Bool, to_private: Bool, said: Bool) -> Bool:
  match same from_private:
    case True{} _:
      True{}
    case False{} True{}:
      False{}
    case False{} False{}:
      Bool.not(Bool.and(to_private, said))

# --- Open-core commercial capabilities (`src/server/privacy/capabilities.ts`, SPLIT §6.2, I1/I7) ---

type Grant is Data:
  GrantActive{}
  GrantNone{}
  GrantExpired{}
  GrantInvalid{}
  GrantNotInPlan{}

type Health is Data:
  HealthOk{}
  HealthAttestation{}
  HealthRuntimeDown{}

type CapState is Data:
  CapAbsent{}
  CapLockedNoLicense{}
  CapLockedExpired{}
  CapLockedInvalid{}
  CapLockedNotInPlan{}
  CapUnhealthyPlatform{}
  CapUnhealthyAttestation{}
  CapUnhealthyRuntimeDown{}
  CapUnhealthyVersion{}
  CapUnhealthyIntegrity{}
  CapReady{}

def capability_health_state(health: Health) -> CapState:
  match health:
    case HealthOk{}:
      CapReady{}
    case HealthAttestation{}:
      CapUnhealthyAttestation{}
    case HealthRuntimeDown{}:
      CapUnhealthyRuntimeDown{}

def capability_platform_state(platform_listed: Bool, platform_gate: Bool, health: Health) -> CapState:
  match platform_listed platform_gate:
    case False{} _:
      CapUnhealthyPlatform{}
    case True{} False{}:
      CapUnhealthyPlatform{}
    case True{} True{}:
      capability_health_state(health)

def capability_grant_state(g: Grant, platform_listed: Bool, platform_gate: Bool, health: Health) -> CapState:
  match g:
    case GrantNone{}:
      CapLockedNoLicense{}
    case GrantExpired{}:
      CapLockedExpired{}
    case GrantInvalid{}:
      CapLockedInvalid{}
    case GrantNotInPlan{}:
      CapLockedNotInPlan{}
    case GrantActive{}:
      capability_platform_state(platform_listed, platform_gate, health)

def capability_integrity_state(integrity_ok: Bool, g: Grant, platform_listed: Bool, platform_gate: Bool, health: Health) -> CapState:
  match integrity_ok:
    case False{}:
      CapUnhealthyIntegrity{}
    case True{}:
      capability_grant_state(g, platform_listed, platform_gate, health)

def capability_state(registered: Bool, api_ok: Bool, integrity_ok: Bool, g: Grant, platform_listed: Bool, platform_gate: Bool, health: Health) -> CapState:
  match registered api_ok:
    case False{} _:
      CapAbsent{}
    case True{} False{}:
      CapUnhealthyVersion{}
    case True{} True{}:
      capability_integrity_state(integrity_ok, g, platform_listed, platform_gate, health)

def capability_ready(s: CapState) -> Bool:
  match s:
    case CapReady{}:
      True{}
    case CapAbsent{}:
      False{}
    case CapLockedNoLicense{}:
      False{}
    case CapLockedExpired{}:
      False{}
    case CapLockedInvalid{}:
      False{}
    case CapLockedNotInPlan{}:
      False{}
    case CapUnhealthyPlatform{}:
      False{}
    case CapUnhealthyAttestation{}:
      False{}
    case CapUnhealthyRuntimeDown{}:
      False{}
    case CapUnhealthyVersion{}:
      False{}
    case CapUnhealthyIntegrity{}:
      False{}

type CapHostPlatform is Data:
  HostLinux{}
  HostDarwin{}
  HostWin32{}
  HostUnknown{}

type LocalFirstCap is Data:
  CapPrivateWorkspace{}
  CapSealedRuntime{}
  CapCloudBridge{}
  CapExport{}
  CapLedgerView{}

def private_workspace_allowed(s: CapState) -> Bool:
  capability_ready(s)

def default_platform_gate(p: CapHostPlatform, c: LocalFirstCap) -> Bool:
  match p c:
    case HostLinux{} _:
      True{}
    case HostDarwin{} CapSealedRuntime{}:
      False{}
    case HostDarwin{} _:
      True{}
    case HostWin32{} CapSealedRuntime{}:
      False{}
    case HostWin32{} _:
      True{}
    case HostUnknown{} _:
      False{}

# --- Cloud input check gate (`src/server/privacy/baseline.ts`, SPLIT §5.6) ---

type CheckerVerdict is Data:
  CheckerPass{}
  CheckerDeny{}
  CheckerError{}

def checker_is_pass(v: CheckerVerdict) -> Bool:
  match v:
    case CheckerPass{}:
      True{}
    case CheckerDeny{}:
      False{}
    case CheckerError{}:
      False{}

def cloud_check_verdict(cap_ready: Bool, baseline_pass: Bool, checker: CheckerVerdict) -> Bool:
  Bool.and(cap_ready, Bool.and(baseline_pass, checker_is_pass(checker)))

# --- Digest-bound approval (`src/server/privacy/approval.ts`, SPLIT §8.3) ---

def approval_valid(digest_ok: Bool, dest_ok: Bool, mode_ok: Bool, expired: Bool) -> Bool:
  Bool.and(Bool.not(expired), Bool.and(dest_ok, Bool.and(mode_ok, digest_ok)))

# --- Dual storage domain separation (`src/server/privacy/domains.ts`, SPLIT §5.4) ---

def stores_dir_allowed(is_prod: Bool, uses_stores_dir: Bool, allow_test_stores: Bool) -> Bool:
  match uses_stores_dir:
    case False{}:
      True{}
    case True{}:
      Bool.and(Bool.not(is_prod), allow_test_stores)

def domain_separation_ok(overlaps: Bool, is_prod: Bool, uses_stores_dir: Bool, allow_test_stores: Bool, reader_ok: Bool) -> Bool:
  Bool.and(Bool.not(overlaps), Bool.and(stores_dir_allowed(is_prod, uses_stores_dir, allow_test_stores), reader_ok))

# --- Dedicated sealed listener bind & closed operation allowlist (`src/server/privacy/sealedListener.ts`, SPLIT §5.4, §8.3) ---

def sealed_bind_valid(is_loopback: Bool, same_as_main_port: Bool, has_forwarded: Bool) -> Bool:
  Bool.and(is_loopback, Bool.and(Bool.not(same_as_main_port), Bool.not(has_forwarded)))

type SealedOpKind is Data:
  SealedOpRead{}
  SealedOpMutate{}
  SealedOpM3Approve{}
  SealedOpForbidden{}

def sealed_op_for_kind(op_kind: SealedOpKind, runtime_ready: Bool, export_ready: Bool) -> Bool:
  match op_kind:
    case SealedOpRead{}:
      True{}
    case SealedOpMutate{}:
      runtime_ready
    case SealedOpM3Approve{}:
      Bool.and(runtime_ready, export_ready)
    case SealedOpForbidden{}:
      False{}

def sealed_operation_allowed(op_kind: SealedOpKind, on_sealed_listener: Bool, runtime_ready: Bool, export_ready: Bool) -> Bool:
  match on_sealed_listener:
    case False{}:
      False{}
    case True{}:
      sealed_op_for_kind(op_kind, runtime_ready, export_ready)

# --- Linux runtime attestation (`src/server/privacy/attest.ts`, SPLIT §5.5) ---

def attestation_ok(platform_ok: Bool, proc_readable: Bool, net_lo_only: Bool, mounts_ok: Bool, env_ok: Bool, inodes_match: Bool) -> Bool:
  Bool.and(platform_ok, Bool.and(proc_readable, Bool.and(net_lo_only, Bool.and(mounts_ok, Bool.and(env_ok, inodes_match)))))

# --- PA-13 license activation channel (`src/server/privacy/activation.ts`, SPLIT §6.1, LIC §4.1) ---

def activation_request_valid(in_private_turn: Bool, pinned_host: Bool, exact_five_keys: Bool, has_query: Bool, has_cookie: Bool, has_workspace_header: Bool) -> Bool:
  Bool.and(Bool.not(in_private_turn), Bool.and(pinned_host, Bool.and(exact_five_keys, Bool.and(Bool.not(has_query), Bool.and(Bool.not(has_cookie), Bool.not(has_workspace_header))))))

# --- Offline Ed25519 entitlement grant activity (`src/server/extensions/contracts.ts`, LIC §4.3-4.6) ---

type LicenseTerm is Data:
  TermPerpetual{}
  TermSubscription{}
  TermTrial{}

def perpetual_updates_ok(has_updates_until: Bool, has_build_date: Bool, build_within_updates: Bool) -> Bool:
  match has_updates_until:
    case False{}:
      True{}
    case True{}:
      Bool.and(has_build_date, build_within_updates)

def perpetual_expires_ok(has_expires_at: Bool, before_expiry: Bool) -> Bool:
  match has_expires_at:
    case False{}:
      True{}
    case True{}:
      before_expiry

def entitlement_term_active(
  term: LicenseTerm,
  has_updates_until: Bool,
  has_build_date: Bool,
  build_within_updates: Bool,
  has_expires_at: Bool,
  before_expiry: Bool,
  within_grace: Bool
) -> Bool:
  match term:
    case TermPerpetual{}:
      Bool.and(
        perpetual_updates_ok(has_updates_until, has_build_date, build_within_updates),
        perpetual_expires_ok(has_expires_at, before_expiry)
      )
    case TermSubscription{}:
      Bool.and(has_expires_at, Bool.or(before_expiry, within_grace))
    case TermTrial{}:
      Bool.and(has_expires_at, before_expiry)

def entitlement_grant_active(
  term: LicenseTerm,
  has_updates_until: Bool,
  has_build_date: Bool,
  build_within_updates: Bool,
  has_expires_at: Bool,
  before_expiry: Bool,
  within_grace: Bool,
  grace_config_ok: Bool
) -> Bool:
  Bool.and(
    grace_config_ok,
    entitlement_term_active(term, has_updates_until, has_build_date, build_within_updates, has_expires_at, before_expiry, within_grace)
  )

# --- Instance-wide sealed-domain constraints (`src/server/privacy/domains.ts`, `policy.ts`, `orchestrator.ts`, SPLIT §5.4) ---

def instance_constraints_ok(sealed_domain: Bool, is_full_access: Bool, is_unsandboxed_cli: Bool) -> Bool:
  match sealed_domain:
    case False{}:
      True{}
    case True{}:
      Bool.and(Bool.not(is_full_access), Bool.not(is_unsandboxed_cli))

# --- M3 approval enforcement (`src/server/privacy/sealedApp.ts`, SPLIT §8.3) ---

def m3_approval_allowed(baseline_pass: Bool, runtime_ready: Bool, export_ready: Bool, server_issued_unused: Bool) -> Bool:
  Bool.and(baseline_pass, Bool.and(runtime_ready, Bool.and(export_ready, server_issued_unused)))

# --- Sealed launch specification gate (`src/server/privacy/sealedLaunch.ts`, SPLIT §5.5) ---

def sealed_launch_ok(attestation_ok: Bool, plan_safe: Bool, env_clean: Bool, stdio_allowlisted: Bool) -> Bool:
  Bool.and(attestation_ok, Bool.and(plan_safe, Bool.and(env_clean, stdio_allowlisted)))
