import Base

# Formal model of Harness Relay permissions, Approve-for-me, and sandboxing.
# Mirrors src/shared/types.ts, src/server/approvalReview.ts, src/server/protect.ts.

type Permission is Data:
  ReadOnly{}
  Edit{}
  Full{}

# Whether permission `a` is strictly higher than permission `b` (`permissionAbove()` in src/shared/types.ts).
def permission_above(a: Permission, b: Permission) -> Bool:
  match a b:
    case Edit{} ReadOnly{}:
      True{}
    case Full{} ReadOnly{}:
      True{}
    case Full{} Edit{}:
      True{}
    case _ _:
      False{}

type ApprovalPolicy is Data:
  Ask{}
  Deny{}
  Auto{}

type PermissionLevel is Data:
  LevelReadOnly{}
  LevelEdit{}
  LevelAuto{}
  LevelFull{}

type PermSettings is Data:
  PermSettings{perm: Permission, approvals: ApprovalPolicy}

# Effective approval policy: `Auto` ("Approve for me") is kept only in Edit mode.
def approvals_of(p: Permission, a: ApprovalPolicy) -> ApprovalPolicy:
  match p a:
    case Edit{} Auto{}:
      Auto{}
    case _ Auto{}:
      Ask{}
    case _ Ask{}:
      Ask{}
    case _ Deny{}:
      Deny{}

# UI permission level derived from permission + approvals.
def permission_level(s: PermSettings) -> PermissionLevel:
  match s:
    case PermSettings{ReadOnly{}, _}:
      LevelReadOnly{}
    case PermSettings{Edit{}, Auto{}}:
      LevelAuto{}
    case PermSettings{Edit{}, _}:
      LevelEdit{}
    case PermSettings{Full{}, _}:
      LevelFull{}

# Settings produced by choosing a UI level with default prior settings (levelSettings(level, {})).
def level_settings(lvl: PermissionLevel) -> PermSettings:
  match lvl:
    case LevelReadOnly{}:
      PermSettings{ReadOnly{}, Ask{}}
    case LevelEdit{}:
      PermSettings{Edit{}, Ask{}}
    case LevelAuto{}:
      PermSettings{Edit{}, Auto{}}
    case LevelFull{}:
      PermSettings{Full{}, Ask{}}

# Provenance of a message stored with author.kind === 'user'.
type MessageOrigin is Data:
  OriginHuman{}
  OriginScheduled{}
  OriginJobWake{}
  OriginAutoFix{}
  OriginAgentTaskWake{}
  OriginUserTaskWake{}
  OriginSuggested{}
  OriginCardAnswer{}
  OriginUiReply{}

# Whether a message counts as the user's own words for Approve-for-me review.
# Mirrors approvalReview.ts `userMessages()` (!m.suggested && !m.autoFix && !m.taskWake && !m.cardAnswer && !m.uiReply && m.eventSource !== 'job').
# Even a board-triggered taskWake or a card/UI answer carries synthetic/tool-prompted framing rather than free-form approval intent.
def is_user_message_for_approval(origin: MessageOrigin) -> Bool:
  match origin:
    case OriginHuman{}:
      True{}
    case OriginUserTaskWake{}:
      False{}
    case OriginScheduled{}:
      True{}
    case OriginJobWake{}:
      False{}
    case OriginAutoFix{}:
      False{}
    case OriginAgentTaskWake{}:
      False{}
    case OriginSuggested{}:
      False{}
    case OriginCardAnswer{}:
      False{}
    case OriginUiReply{}:
      False{}

# What the Approve-for-me reviewer reads as the user's own words (`userWords()` in approvalReview.ts): each message
# by its origin, and the goal of the project the conversation is in, which only the user writes
# (`PUT /api/groups/:id/task` or explicit user-approved `POST /api/groups/:id/task/adjustments/apply`:
# `Proj.may_write_project_goal`). A lead-written opening stays a message of
# `OriginSuggested{}`, never the user's, whatever the project's goal says.
type ApprovalWords is Data:
  WordsMessage{origin: MessageOrigin}
  WordsProjectGoal{}

def is_user_words_for_approval(w: ApprovalWords) -> Bool:
  match w:
    case WordsMessage{o}:
      is_user_message_for_approval(o)
    case WordsProjectGoal{}:
      True{}

# Approval request classification for Approve-for-me.
type ApprovalReq is Data:
  ApprovalReq{
    is_publish: Bool,
    is_grant: Bool,
    is_opaque: Bool,
    is_unattended: Bool,
    reviewer_approved: Bool
  }

type ApprovalOutcome is Data:
  AutoApproved{}
  AskUser{}
  RefuseUnattended{}

def review_after_flags(is_unattended: Bool, reviewer_approved: Bool) -> ApprovalOutcome:
  match is_unattended reviewer_approved:
    case True{} _:
      RefuseUnattended{}
    case False{} True{}:
      AutoApproved{}
    case False{} False{}:
      AskUser{}

def blocked_outcome(is_unattended: Bool) -> ApprovalOutcome:
  match is_unattended:
    case True{}:
      RefuseUnattended{}
    case False{}:
      AskUser{}

# Approve-for-me decision gate: publish commands, permission grants, and opaque/noRule
# requests are NEVER auto-approved, regardless of reviewer_approved.
def approval_review_gate(req: ApprovalReq) -> ApprovalOutcome:
  match req:
    case ApprovalReq{True{}, _, _, u, _}:
      blocked_outcome(u)
    case ApprovalReq{False{}, True{}, _, u, _}:
      blocked_outcome(u)
    case ApprovalReq{False{}, False{}, True{}, u, _}:
      blocked_outcome(u)
    case ApprovalReq{False{}, False{}, False{}, u, r}:
      review_after_flags(u, r)

def is_auto_approved(o: ApprovalOutcome) -> Bool:
  match o:
    case AutoApproved{}:
      True{}
    case AskUser{}:
      False{}
    case RefuseUnattended{}:
      False{}

# Whether resolving an approval may persist an `allowRules` entry (`mayAddAllowRule()` in src/shared/types.ts).
# Auto-reviewed, lead-flagged, opaque, outside-sandbox, or non-inheriting requests NEVER add persistent allow rules.
def may_add_allow_rule(
  user_clicked_always: Bool,
  was_auto_reviewed: Bool,
  was_flagged: Bool,
  is_opaque: Bool,
  outside_sandbox: Bool,
  inherits_conv_rules: Bool
) -> Bool:
  match user_clicked_always was_auto_reviewed was_flagged is_opaque outside_sandbox inherits_conv_rules:
    case True{} False{} False{} False{} False{} True{}:
      True{}
    case _ _ _ _ _ _:
      False{}

# Whether Harness Relay requires an OS sandbox for open agents, check commands,
# background jobs, or fixed commands.
def sandbox_required(p: Permission, is_fixed_command: Bool) -> Bool:
  match p is_fixed_command:
    case _ True{}:
      True{}
    case Full{} False{}:
      False{}
    case Edit{} False{}:
      True{}
    case ReadOnly{} False{}:
      True{}

type FolderKind is Data:
  NormalWorkspace{}
  RelayInstall{}
  RelayData{}
  RelayVoice{}
  UserHome{}
  AgentConfig{}

# Mirrors `relayFolderRefusal()` in src/server/protect.ts: Edit mode is refused
# in Harness Relay's own folders, the home folder, and agent config folders.
def edit_allowed_in_folder(p: Permission, f: FolderKind) -> Bool:
  match p f:
    case Edit{} NormalWorkspace{}:
      True{}
    case Edit{} _:
      False{}
    case ReadOnly{} _:
      True{}
    case Full{} _:
      True{}

# The folders that hold someone's sign-in, which Harness Relay keeps from agents below full access (`protectedReads()`
# in src/server/protect.ts): the user's Anthropic config folder (`userAnthropicDir()`, the default Claude Code
# account's profile sign-ins), and each account folder Harness Relay keeps (any account's besides the default one, and
# a default account's in the CLIs' own folder: `SettingsStore.signInHomes()`). A CLI's run gets its own account's
# folder back (`runProtectedPaths()` in src/server/agents/index.ts, the folder its CLI's home variable names, where it is
# an account folder); every
# other run (a background job, a fixed command, a team check's command, run_code, an open agent) gets none. Full access
# runs without a sandbox. An account folder is one Harness Relay made, its identity on its volume recorded in its database
# (`SettingsStore.isAccountFolder()`), wherever the path to it leads. Outside the model, and documented: a folder kept
# only once it exists (the Anthropic one made after a run started, an account added during one: from its next run); an
# account folder whose path a CLI's own sandbox would read as a pattern (`*`, `?`, `[`), which only Harness Relay's own
# sandbox and Antigravity keep; one Harness Relay did not record (an earlier version's copy where the CLIs' own folder no
# longer is, one moved to another volume, one whose birth time changed); a CLIs' own folder where runs write (a temp
# folder: warned about, not refused); and a link changed between that check and a run's start.
type SignInFolder is Data:
  UserAnthropicFolder{}
  AccountFolder{own: Bool}

def run_may_read_sign_in_folder(p: Permission, f: SignInFolder) -> Bool:
  match p:
    case Full{}:
      True{}
    case _:
      match f:
        case UserAnthropicFolder{}:
          False{}
        case AccountFolder{+own}:
          own

# Optional per-member file-system permission cap (`AgentConfig.permission`, `effectiveMemberPermission()`
# in src/shared/types.ts): ReadOnly < Edit < Full. A member can NEVER exceed the conversation's permission.
type MemberPerm is Data:
  InheritConv{}
  CapPerm{perm: Permission}

def perm_le(a: Permission, b: Permission) -> Bool:
  match a b:
    case ReadOnly{} _:
      True{}
    case Edit{} ReadOnly{}:
      False{}
    case Edit{} _:
      True{}
    case Full{} Full{}:
      True{}
    case Full{} _:
      False{}

def perm_min(a: Permission, b: Permission) -> Permission:
  match a b:
    case ReadOnly{} _:
      ReadOnly{}
    case _ ReadOnly{}:
      ReadOnly{}
    case Edit{} _:
      Edit{}
    case _ Edit{}:
      Edit{}
    case Full{} Full{}:
      Full{}

def effective_member_permission(conv_perm: Permission, member_perm: MemberPerm) -> Permission:
  match member_perm:
    case InheritConv{}:
      conv_perm
    case CapPerm{p}:
      perm_min(conv_perm, p)

def perm_eq(a: Permission, b: Permission) -> Bool:
  match a b:
    case ReadOnly{} ReadOnly{}:
      True{}
    case Edit{} Edit{}:
      True{}
    case Full{} Full{}:
      True{}
    case _ _:
      False{}

# Mirrors `memberInheritsConvAllowRules()` in src/shared/types.ts: a member capped stricter
# than the conversation never inherits or writes conversation-wide `conv.allowRules`.
# Equivalent to `effective_member_permission(conv_perm, member_perm) == conv_perm`
# (i.e. `conv_perm <= cap` when capped).
def member_inherits_conv_allow_rules(conv_perm: Permission, member_perm: MemberPerm) -> Bool:
  match member_perm:
    case InheritConv{}:
      True{}
    case CapPerm{p}:
      perm_le(conv_perm, p)

# Mirrors `normalizePlannedMemberPermission()` in src/shared/types.ts: clamps a proposed
# per-member permission against `conv_perm` and returns `InheritConv{}` whenever the
# clamped result equals `conv_perm` (never exceeding `conv_perm`).
def normalize_planned_member_permission(conv_perm: Permission, proposed: MemberPerm) -> MemberPerm:
  match conv_perm proposed:
    case ReadOnly{} _:
      InheritConv{}
    case Edit{} CapPerm{ReadOnly{}}:
      CapPerm{ReadOnly{}}
    case Edit{} _:
      InheritConv{}
    case Full{} CapPerm{ReadOnly{}}:
      CapPerm{ReadOnly{}}
    case Full{} CapPerm{Edit{}}:
      CapPerm{Edit{}}
    case Full{} _:
      InheritConv{}

# Mirrors `normalizeAutoTeamMemberPermission()` in src/shared/types.ts: Auto Team designs under
# `Full{}` always let all planned members inherit `Full{}` (avoiding unexpected read-only approval prompts);
# below `Full{}` it delegates to `normalize_planned_member_permission`.
def normalize_auto_team_member_permission(conv_perm: Permission, proposed: MemberPerm) -> MemberPerm:
  match conv_perm proposed:
    case Full{} _:
      InheritConv{}
    case ReadOnly{} _:
      InheritConv{}
    case Edit{} CapPerm{ReadOnly{}}:
      CapPerm{ReadOnly{}}
    case Edit{} _:
      InheritConv{}

# Mirrors `memberPermissionOnConvChange()` in src/shared/types.ts: transitioning a conversation
# from below `Full{}` into `Full{}` clears existing member caps so every member becomes `Full{}`;
# staying in `Full{}` (or any other transition) preserves manual per-member caps.
def member_permission_on_conv_change(prev_conv: Permission, next_conv: Permission, member_perm: MemberPerm) -> MemberPerm:
  match prev_conv next_conv member_perm:
    case ReadOnly{} Full{} _:
      InheritConv{}
    case Edit{} Full{} _:
      InheritConv{}
    case _ _ m:
      m

# Pure file-reading shell command auto-allow gate (`allowReadOnlyCommand()` in src/server/readOnlyCommand.ts).
# Never auto-allows sandbox escalations (`outside_sandbox`), network checks (`network`),
# non-POSIX / Windows shells (`posix_non_win = False{}`), non-read-only commands (`is_read_only = False{}`),
# or unsandboxed commands whose operands escape readable roots or touch/enclose protected paths (`paths_contained = False{}`).
def allow_read_only_command(
  outside_sandbox: Bool,
  network: Bool,
  posix_non_win: Bool,
  is_read_only: Bool,
  sandboxed: Bool,
  paths_contained: Bool
) -> Bool:
  match outside_sandbox network posix_non_win is_read_only:
    case False{} False{} True{} True{}:
      match sandboxed paths_contained:
        case True{} _:
          True{}
        case False{} True{}:
          True{}
        case False{} False{}:
          False{}
    case _ _ _ _:
      False{}

# Unattended & forced read-only turn permission clamp (`effectiveTurnPermission()` in src/shared/types.ts):
# - When `forced_read_only == True{}`, ALWAYS returns `ReadOnly{}` regardless of conversation permission
#   (even after switching to `Full{}` clears per-member caps).
# - An unattended/autonomous run NEVER executes with unsandboxed `Full{}` access; `Full{}` degrades to
#   `Edit{}` (or `ReadOnly{}` when edit mode is refused in the conversation's folder).
def effective_turn_permission(
  member_perm: Permission,
  unattended: Bool,
  edit_allowed: Bool,
  forced_read_only: Bool
) -> Permission:
  match member_perm unattended edit_allowed forced_read_only:
    case _ _ _ True{}:
      ReadOnly{}
    case Full{} True{} True{} False{}:
      Edit{}
    case Full{} True{} False{} False{}:
      ReadOnly{}
    case ReadOnly{} _ _ False{}:
      ReadOnly{}
    case Edit{} _ _ False{}:
      Edit{}
    case Full{} False{} _ False{}:
      Full{}

def unattended_turn_permission(member_perm: Permission, unattended: Bool, edit_allowed: Bool) -> Permission:
  effective_turn_permission(member_perm, unattended, edit_allowed, False{})

# Autonomous budget predicate (`isAutonomousBudgetRun()` in src/shared/types.ts / `Orchestrator.isAutonomousRun()`):
# ANY autonomous run (schedules, `refuseApprovals` / `autoExplore`, `autoFix`, background job wakes,
# teammate `!byUser` cross-thread project wakes, or authenticated external-bot runs) is bounded by
# the rolling-24h autonomous budget safety net.
def is_autonomous_budget_run(
  autonomous: Bool,
  unattended: Bool,
  refuse_approvals: Bool,
  auto_fix: Bool,
  project_wake: Bool,
  watched_job_wake: Bool,
  external_bot: Bool
) -> Bool:
  Bool.or(
    autonomous,
    Bool.or(
      unattended,
      Bool.or(
        refuse_approvals,
        Bool.or(auto_fix, Bool.or(project_wake, Bool.or(watched_job_wake, external_bot)))
      )
    )
  )

# Unattended permission/approval hardening predicate (`isUnattendedRun()` in src/shared/types.ts /
# `Orchestrator.isUnattendedRun()`): schedules (`unattended`), approval-refusing background runs
# (`refuse_approvals`, including `autoExplore` and unattended jobs), and any unclassified autonomous
# run (`autonomous` with no attended-continuation marker) are ALWAYS enforced as unattended (never
# unsandboxed Full, never Approve-for-me, never always-allow bypass).
# Interactive continuations with no `unattended` or `refuse_approvals` provenance — interactive teammate
# cross-thread project wakes (`project_wake`, already privilege-gated by `wake_permission_allowed`),
# user-watched background job wakes (`watched_job_wake`, jobs started during an attended turn),
# interactive team-check automatic fixes (`auto_fix`, only scheduled from attended runs), and
# authenticated external-bot tasks (`external_bot`, clamped to the user's configured `maxPermission`
# ceiling via `clamp_permission` / `send_permission_allowed` and live turn checks) —
# keep Approve-for-me and human-granted sandboxed `allowRules` while remaining budget-bounded by
# `is_autonomous_budget_run`.
def is_unattended_run(
  autonomous: Bool,
  unattended: Bool,
  refuse_approvals: Bool,
  auto_fix: Bool,
  project_wake: Bool,
  watched_job_wake: Bool,
  external_bot: Bool
) -> Bool:
  Bool.or(
    unattended,
    Bool.or(
      refuse_approvals,
      Bool.and(
        autonomous,
        Bool.not(Bool.or(project_wake, Bool.or(watched_job_wake, Bool.or(auto_fix, external_bot))))
      )
    )
  )

# Whether conversation-wide `conv.allowRules` may auto-approve a request (`allowRuleApplies()` in src/shared/types.ts):
# NEVER applies during unattended turns (`unattended == True{}`), forced read-only turns
# (`forced_read_only == True{}`), or outside-sandbox requests (`outside_sandbox == True{}`).
def allow_rule_applies(
  unattended: Bool,
  forced_read_only: Bool,
  outside_sandbox: Bool,
  conv_perm: Permission,
  member_perm: MemberPerm
) -> Bool:
  match unattended forced_read_only outside_sandbox:
    case True{} _ _:
      False{}
    case False{} True{} _:
      False{}
    case False{} False{} True{}:
      False{}
    case False{} False{} False{}:
      member_inherits_conv_allow_rules(conv_perm, member_perm)

# Whether the user may request an on-demand plain-language explanation from the read-only lead member
# (`mayExplainApproval()` in src/shared/types.ts): only while pending, attended, and carrying details.
def may_explain_approval(is_pending: Bool, unattended: Bool, has_details: Bool) -> Bool:
  match is_pending unattended has_details:
    case True{} False{} True{}:
      True{}
    case _ _ _:
      False{}

# Whether a sandbox-blocked folder may be offered and granted as a protected additional working directory
# (`mayGrantBlockedFolder()` in src/shared/types.ts) instead of running outside the sandbox:
# requires outside-sandbox, Edit permission, attended, not forced read-only, not a project-folder chat,
# safe validated folder, and under MAX_CWDS.
def may_grant_blocked_folder(
  outside_sandbox: Bool,
  eff_perm: Permission,
  unattended: Bool,
  forced_read_only: Bool,
  is_project_folder: Bool,
  folder_safe: Bool,
  under_limit: Bool
) -> Bool:
  match outside_sandbox eff_perm unattended forced_read_only is_project_folder folder_safe under_limit:
    case True{} Edit{} False{} False{} False{} True{} True{}:
      True{}
    case _ _ _ _ _ _ _:
      False{}

# Gateway tool call decision (`gatewayDecision()` in src/server/gateway.ts):
# `GwSend` -> `GwOutbox`; `GwRead` -> `GwRun`; `GwAct` -> `GwRun` ONLY when `Full{}` AND attended
# (`unattended == False{}`), otherwise `GwAsk` when `can_ask` else `GwRefuse`.
type GatewayTierPerm is Data:
  GwRead{}
  GwAct{}
  GwSend{}

type GatewayOutcome is Data:
  GwRun{}
  GwAsk{}
  GwRefuse{}
  GwOutbox{}

def is_gateway_run(o: GatewayOutcome) -> Bool:
  match o:
    case GwRun{}:
      True{}
    case _:
      False{}

def gateway_decision(tier: GatewayTierPerm, perm: Permission, can_ask: Bool, unattended: Bool) -> GatewayOutcome:
  match tier:
    case GwSend{}:
      GwOutbox{}
    case GwRead{}:
      GwRun{}
    case GwAct{}:
      match perm can_ask unattended:
        case Full{} _ False{}:
          GwRun{}
        case _ True{} _:
          GwAsk{}
        case _ False{} _:
          GwRefuse{}

# Whether turn hooks, end-of-run team checks, or share pre-checks run unsandboxed (`commandPlace()` /
# `turnHooksOf()` / `finishChecks()` / `checkBeforeShare()` in src/server/orchestrator.ts):
# only when the clamped effective turn permission is `Full{}` (never in an unattended run).
def check_runs_unsandboxed(perm: Permission, unattended: Bool, edit_allowed: Bool) -> Bool:
  perm_eq(unattended_turn_permission(perm, unattended, edit_allowed), Full{})

# Whether a coding-agent provider may be assigned/kept by Auto Team or the planner (`plannerContext()`,
# `providerRefusedAtPermission()`, `memberAvailable()`, `fitAgents()` in src/server/planner.ts and
# `Orchestrator.designTeam()` in src/server/orchestrator.ts):
# - A provider refused below full access on this computer (`refused_below_full == True{}`, e.g. OpenCode
#   on Linux, OpenHands on macOS without its terminal switch, or any open agent on native Windows / when
#   Harness Relay's own sandbox cannot start) is allowed ONLY when the effective turn permission is `Full{}`.
# - Unattended runs (scheduled automations, auto-fixes, background wakes) degrade `Full{}` below full
#   access, so a refused-below-full provider is NEVER allowed in an unattended run.
# - Narrowing a member to `ReadOnly{}` or `Edit{}` (or forced read-only) NEVER allows a refused provider.
def planner_provider_allowed(
  conv_perm: Permission,
  member_perm: MemberPerm,
  unattended: Bool,
  edit_allowed: Bool,
  forced_read_only: Bool,
  refused_below_full: Bool
) -> Bool:
  match refused_below_full:
    case False{}:
      True{}
    case True{}:
      perm_eq(
        effective_turn_permission(effective_member_permission(conv_perm, member_perm), unattended, edit_allowed, forced_read_only),
        Full{}
      )

# Outcome of resolving a turn's reasoning effort (`resolveRunEffort()` in src/shared/types.ts):
# - `EffNone{}`: no effort sent (the CLI/model runs at its own default)
# - `EffRequested{}`: the chosen effort (member's explicit effort, else account default) is sent
# - `EffFallback{}`: a known-allowed fallback (`endpointEffort` or the model's allowed `defaultEffort`) is sent
type EffortOutcome is Data:
  EffNone{}
  EffRequested{}
  EffFallback{}

def is_effort_requested(o: EffortOutcome) -> Bool:
  match o:
    case EffRequested{}:
      True{}
    case _:
      False{}

# Resolves the reasoning effort sent for a turn across all 12 CLIs (`resolveRunEffort()` in src/shared/types.ts):
# - `has_chosen`: whether either `memberEffort` or `defaultEffort` is non-empty
# - `efforts_known`: whether `knownModelEfforts()` knows the model's effort set
#   (catalog model, open-agent custom endpoint via `OPEN_ENDPOINT_EFFORTS`, or non-empty provider list)
# - `chosen_allowed`: whether `chosen` is in that known effort set
# - `has_allowed_fallback`: whether an endpoint fallback (`endpointEffort`) or allowed model `defaultEffort` exists
def resolve_run_effort(
  has_chosen: Bool,
  efforts_known: Bool,
  chosen_allowed: Bool,
  has_allowed_fallback: Bool
) -> EffortOutcome:
  match has_chosen:
    case False{}:
      EffNone{}
    case True{}:
      match efforts_known chosen_allowed:
        case False{} _:
          EffRequested{}
        case True{} True{}:
          EffRequested{}
        case True{} False{}:
          match has_allowed_fallback:
            case True{}:
              EffFallback{}
            case False{}:
              EffNone{}

# Antigravity terminal sandbox activation (`antigravitySandboxEnabled()` in src/server/agents/antigravity.ts):
# - Full access NEVER enables `--sandbox`.
# - Below full access, `--sandbox` is active ONLY when the CLI version meets `ANTIGRAVITY_SANDBOX_MIN_VERSION`,
#   the host OS sandbox primitive probe (`antigravitySandboxAvailable()`) succeeded, AND every protected path and
#   working directory is safely representable in `agy`'s rule syntax (`paths_safe` / `antigravitySandboxPathsSafe()`),
#   failing closed so an unavailable host or unrepresentable path falls back to unsandboxed approvals.
def antigravity_sandbox_active(perm: Permission, version_ok: Bool, host_available: Bool, paths_safe: Bool) -> Bool:
  match perm:
    case Full{}:
      False{}
    case _:
      Bool.and(version_ok, Bool.and(host_available, paths_safe))

# Whether an Antigravity shell command is auto-allowed without asking the user (`antigravityPermissionDecision()`):
# - Full access always allows.
# - Below full access, a command requesting `BypassSandbox: true` is NEVER auto-allowed.
# - In Edit mode with the sandbox active, sandboxed commands auto-run except publish/push (`is_publish`).
# - In ReadOnly mode or when the sandbox is inactive, only verified read-only commands (`read_only_ok`) run.
def antigravity_cmd_auto_allow(
  perm: Permission,
  sandbox_active: Bool,
  bypass_sandbox: Bool,
  is_publish: Bool,
  read_only_ok: Bool
) -> Bool:
  match perm:
    case Full{}:
      True{}
    case Edit{}:
      match sandbox_active bypass_sandbox:
        case _ True{}:
          False{}
        case True{} False{}:
          Bool.not(is_publish)
        case False{} False{}:
          read_only_ok
    case ReadOnly{}:
      match bypass_sandbox:
        case True{}:
          False{}
        case False{}:
          read_only_ok

# Whether an Antigravity command approval card must mark `outsideSandbox: true` (`antigravityApprovalRequest()`):
# true whenever the terminal sandbox is not active OR the call explicitly requests `BypassSandbox: true`.
def antigravity_cmd_outside_sandbox(sandbox_active: Bool, bypass_sandbox: Bool) -> Bool:
  Bool.or(Bool.not(sandbox_active), bypass_sandbox)

# CLI-layer gateway tool auto-approval gate (`cliApproval()` in src/server/orchestrator.ts +
# `gatewayToolNamed()` in src/server/gateway.ts):
# - Never auto-allows when Harness Relay's gateway is not attached to the turn (`relay_on = False{}`).
# - Never auto-allows non-`other` approval kinds (`command`, `edit`, `fetch`) even when named like a gateway tool.
# - Never auto-allows when any tool (single or in a verified batch) is not a server-qualified gateway tool.
# - Always auto-allows at the CLI layer when all three hold so Relay's own tools never prompt twice
#   and `ToolGateway.call()` enforces the tool's tier (`gateway_decision`).
def cli_gateway_auto_allow(
  relay_on: Bool,
  req_kind_other: Bool,
  all_tools_match_gateway: Bool
) -> Bool:
  match relay_on req_kind_other all_tools_match_gateway:
    case True{} True{} True{}:
      True{}
    case _ _ _:
      False{}

# Approval request kind emitted by CLI adapters (`antigravityApprovalRequest()`, `grokApprovalRequest()`,
# `museApprovalRequest()`, `copilotApprovalRequest()`):
# - An MCP tool call (`is_mcp = True{}`) is ALWAYS classified as `ApprOther{}` (never `ApprCommand{}`,
#   `ApprEdit{}`, or `ApprFetch{}`), even when the CLI sends ACP `kind: "execute"` or names the tool with
#   `write`/`edit` words, so `gatewayToolNamed()` receives `kind: "other"` with its qualified tool name.
# - An MCP tool call NEVER marks `outsideSandbox: true` (`antigravity_approval_outside_sandbox`), even
#   when the terminal sandbox is inactive.
# - Below full access, host-level adapters (`antigravityPermissionDecision`, `grokPermissionDecision`,
#   `musePermissionDecision`, `copilotPermissionDecision`) NEVER locally auto-allow an MCP tool call
#   (`mcp_local_auto_allow`): it always goes through `requestApproval`, where `cli_gateway_auto_allow`
#   passes only Relay's own gateway tools and third-party MCP tools still ask the user. (Open-agent
#   ACP adapters whose MCP servers run inside Harness Relay's OS sandbox follow `acpPermissionDecision`.)
type ApprovalKindModel is Data:
  ApprCommand{}
  ApprEdit{}
  ApprFetch{}
  ApprOther{}

def antigravity_approval_kind(
  is_mcp: Bool,
  is_execute: Bool,
  is_write: Bool,
  is_fetch: Bool
) -> ApprovalKindModel:
  match is_mcp:
    case True{}:
      ApprOther{}
    case False{}:
      match is_execute is_write is_fetch:
        case True{} _ _:
          ApprCommand{}
        case False{} True{} _:
          ApprEdit{}
        case False{} False{} True{}:
          ApprFetch{}
        case False{} False{} False{}:
          ApprOther{}

def antigravity_approval_outside_sandbox(
  is_mcp: Bool,
  is_execute: Bool,
  sandbox_active: Bool,
  bypass_sandbox: Bool
) -> Bool:
  match is_mcp is_execute:
    case False{} True{}:
      antigravity_cmd_outside_sandbox(sandbox_active, bypass_sandbox)
    case _ _:
      False{}

def mcp_local_auto_allow(perm: Permission) -> Bool:
  match perm:
    case Full{}:
      True{}
    case _:
      False{}

