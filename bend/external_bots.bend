import Base

# Formal model of External Bot Remote MCP, OAuth 2.1, and Outbound Webhook security invariants.
# Mirrors `src/shared/externalBots.ts`, `src/server/externalMcp.ts`, and `src/server/externalBotWebhooks.ts`.

type BotScope is Data:
  ScopeRead{}
  ScopeWrite{}

type BotToolKind is Data:
  ToolRead{}
  ToolWrite{}
  ToolForbidden{}

type BotPerm is Data:
  PermReadOnly{}
  PermEdit{}
  PermAuto{}
  PermFullAccess{}

# Configurable ceiling for external bots (`read-only` < `edit` < `auto` < `full`).
# Default is CapAuto{} ("Approve for me": sandboxed edits + lead-member pre-review);
# CapFull{} requires explicit user confirmation in Settings.
type BotPermCap is Data:
  CapReadOnly{}
  CapEdit{}
  CapAuto{}
  CapFull{}

def cap_to_perm(cap: BotPermCap) -> BotPerm:
  match cap:
    case CapReadOnly{}:
      PermReadOnly{}
    case CapEdit{}:
      PermEdit{}
    case CapAuto{}:
      PermAuto{}
    case CapFull{}:
      PermFullAccess{}

def bot_perm_le(a: BotPerm, b: BotPerm) -> Bool:
  match a b:
    case PermReadOnly{} _:
      True{}
    case PermEdit{} PermReadOnly{}:
      False{}
    case PermEdit{} _:
      True{}
    case PermAuto{} PermReadOnly{}:
      False{}
    case PermAuto{} PermEdit{}:
      False{}
    case PermAuto{} _:
      True{}
    case PermFullAccess{} PermFullAccess{}:
      True{}
    case PermFullAccess{} _:
      False{}

def bot_perm_min(a: BotPerm, b: BotPerm) -> BotPerm:
  match a b:
    case PermReadOnly{} _:
      PermReadOnly{}
    case _ PermReadOnly{}:
      PermReadOnly{}
    case PermEdit{} _:
      PermEdit{}
    case _ PermEdit{}:
      PermEdit{}
    case PermAuto{} _:
      PermAuto{}
    case _ PermAuto{}:
      PermAuto{}
    case PermFullAccess{} PermFullAccess{}:
      PermFullAccess{}

type BotRunDecision is Data:
  BotRunAdmit{}
  BotRunQueue{}
  BotRunRefused{}

type BotConvAction is Data:
  BotActRead{}
  BotActWrite{}
  BotActStop{}

# External MCP request authentication and scope gate (`externalBotRequestAllowed`).
# Fails closed when the feature is off, token is missing/invalid, revoked, expired, or lacks scope.
def request_allowed(
  enabled: Bool,
  token_valid: Bool,
  token_revoked: Bool,
  token_expired: Bool,
  scope_ok: Bool
) -> Bool:
  Bool.and(
    enabled,
    Bool.and(
      token_valid,
      Bool.and(
        Bool.not(token_revoked),
        Bool.and(Bool.not(token_expired), scope_ok)
      )
    )
  )

# External MCP tool allowlist (`externalBotToolAllowed`).
# Forbidden actions (approvals, outbox sends, secrets, fixed/interactive commands, settings) are ALWAYS denied.
def tool_allowed(tool: BotToolKind, scope: BotScope) -> Bool:
  match tool scope:
    case ToolRead{} _:
      True{}
    case ToolWrite{} ScopeWrite{}:
      True{}
    case ToolWrite{} ScopeRead{}:
      False{}
    case ToolForbidden{} _:
      False{}

# Permission clamping for external bot tasks (`clampExternalBotPermission`).
# Never exceeds the configured ceiling `cap` (`PermReadOnly < PermEdit < PermAuto < PermFullAccess`).
def clamp_permission(requested: BotPerm, cap: BotPermCap) -> BotPerm:
  bot_perm_min(requested, cap_to_perm(cap))

def perm_is_full_access(p: BotPerm) -> Bool:
  match p:
    case PermFullAccess{}:
      True{}
    case _:
      False{}

# External bot concurrency admission (`externalBotRunAdmission`).
# Enforces opt-in gate, dedicated bot concurrency ceiling, AND global RunAdmissionGate.
def run_admission(enabled: Bool, bot_under_limit: Bool, global_admit: Bool) -> BotRunDecision:
  match enabled bot_under_limit global_admit:
    case False{} _ _:
      BotRunRefused{}
    case True{} False{} _:
      BotRunQueue{}
    case True{} True{} False{}:
      BotRunQueue{}
    case True{} True{} True{}:
      BotRunAdmit{}

def run_is_admitted(d: BotRunDecision) -> Bool:
  match d:
    case BotRunAdmit{}:
      True{}
    case _:
      False{}

# OAuth 2.1 authorization_code token exchange gate (`externalBotOAuthExchangeAllowed`).
# Requires feature enabled, registered client, valid unused unexpired code, PKCE S256 match, exact redirect_uri match.
def oauth_exchange_allowed(
  enabled: Bool,
  client_registered: Bool,
  code_valid: Bool,
  code_used: Bool,
  code_expired: Bool,
  pkce_ok: Bool,
  redirect_ok: Bool
) -> Bool:
  Bool.and(
    enabled,
    Bool.and(
      client_registered,
      Bool.and(
        code_valid,
        Bool.and(
          Bool.not(code_used),
          Bool.and(
            Bool.not(code_expired),
            Bool.and(pkce_ok, redirect_ok)
          )
        )
      )
    )
  )

# Outbound webhook dispatch gate (`externalBotWebhookAllowed`).
# Refuses when disabled, unconfigured, non-HTTPS, invalid host, private/local IP, or URL credentials.
# Suppresses non-urgent pushes when a browser tab is in front and quiet mode is enabled.
def webhook_quiet_suppressed(urgent: Bool, browser_in_front: Bool, quiet_when_active: Bool) -> Bool:
  Bool.and(Bool.not(urgent), Bool.and(browser_in_front, quiet_when_active))

def webhook_allowed(
  enabled: Bool,
  configured: Bool,
  is_https: Bool,
  host_ok: Bool,
  is_private: Bool,
  has_creds: Bool,
  urgent: Bool,
  browser_in_front: Bool,
  quiet_when_active: Bool
) -> Bool:
  Bool.and(
    enabled,
    Bool.and(
      configured,
      Bool.and(
        is_https,
        Bool.and(
          host_ok,
          Bool.and(
            Bool.not(is_private),
            Bool.and(
              Bool.not(has_creds),
              Bool.not(webhook_quiet_suppressed(urgent, browser_in_front, quiet_when_active))
            )
          )
        )
      )
    )
  )

# Conversation ownership gate (`externalBotConvActionAllowed`).
# External bots may only send messages to or stop conversations created by that same bot client,
# protecting human-initiated and other bots' chats from disruption or hijacking.
def conv_action_allowed(is_bot_owned: Bool, same_client: Bool, action: BotConvAction) -> Bool:
  match is_bot_owned same_client action:
    case _ _ BotActRead{}:
      True{}
    case True{} True{} BotActWrite{}:
      True{}
    case True{} True{} BotActStop{}:
      True{}
    case _ _ _:
      False{}

# Follow-up send permission gate (`externalBotSendPermissionAllowed`).
# Re-validates an existing bot conversation's permission level against the current cap:
# denied whenever the conversation exceeds the current configured ceiling.
def send_permission_allowed(conv_perm: BotPerm, cap: BotPermCap) -> Bool:
  bot_perm_le(conv_perm, cap_to_perm(cap))

# External route gate (`externalBotRouteGate`).
# Default-OFF fails closed with 404 BEFORE Host allowlist checks so no 403 vs 404 oracle leaks.
type BotRouteGate is Data:
  RouteAllow{}
  RouteNotFound{}
  RouteForbiddenHost{}

def route_gate(enabled: Bool, host_allowed: Bool) -> BotRouteGate:
  match enabled host_allowed:
    case False{} _:
      RouteNotFound{}
    case True{} False{}:
      RouteForbiddenHost{}
    case True{} True{}:
      RouteAllow{}

# External bot Project action gate (`externalBotProjectActionAllowed`).
# Read actions work on any project. Write actions that add bot-attributed work (new bot task, new bot card,
# read-only Ask-the-Project Q&A) require ScopeWrite. Mutating project planning or posting board messages is
# restricted to projects created by that same bot client. Sharing worktree changes to a project folder and
# mutating/deleting a project's goal/settings are ALWAYS forbidden for external bots.
type BotProjectAction is Data:
  ProjActRead{}
  ProjActAddTask{}
  ProjActAddCard{}
  ProjActAskLead{}
  ProjActPlanReview{}
  ProjActPostMessage{}
  ProjActShareWork{}
  ProjActEditGoal{}

def project_action_allowed(
  is_bot_owned: Bool,
  same_client: Bool,
  scope: BotScope,
  action: BotProjectAction
) -> Bool:
  match is_bot_owned same_client scope action:
    case _ _ _ ProjActRead{}:
      True{}
    case _ _ ScopeWrite{} ProjActAddTask{}:
      True{}
    case _ _ ScopeWrite{} ProjActAddCard{}:
      True{}
    case _ _ ScopeWrite{} ProjActAskLead{}:
      True{}
    case True{} True{} ScopeWrite{} ProjActPlanReview{}:
      True{}
    case True{} True{} ScopeWrite{} ProjActPostMessage{}:
      True{}
    case _ _ _ _:
      False{}

# Effective permission for a bot task started inside a Project (`clampExternalBotProjectPermission`).
# Respects BOTH the external-bot ceiling AND the project's default permission ceiling.
def clamp_project_permission(requested: BotPerm, cap: BotPermCap, project_perm: BotPerm) -> BotPerm:
  bot_perm_min(requested, bot_perm_min(cap_to_perm(cap), project_perm))

# Per-wait approval webhook coalescing (`externalBotNeedsUserEmitAllowed`).
# Prevents flooding an external bot with duplicate `task.needs_user` pings while a run is already waiting.
def needs_user_webhook_emit(already_notified_in_wait: Bool) -> Bool:
  Bool.not(already_notified_in_wait)

# Run-end webhook emission gate (`externalBotRunEndWebhookAllowed`).
# Suppresses premature `task.done` when an auto-team planner immediately hands off (`has_continuation`),
# and suppresses duplicate `task.needs_user` when the active approval wait already notified the bot.
def run_end_webhook_allowed(
  has_continuation: Bool,
  aborted: Bool,
  waiting_approval: Bool,
  already_notified_in_wait: Bool
) -> Bool:
  match has_continuation aborted:
    case True{} False{}:
      False{}
    case _ _:
      match waiting_approval already_notified_in_wait:
        case True{} True{}:
          False{}
        case _ _:
          True{}

# MCP Apps (`io.modelcontextprotocol/ui`) resource read gate (`externalBotAppResourceAllowed`).
# Requires enabled feature, valid non-revoked non-expired token, AND a known registered ui:// resource URI.
def mcp_app_resource_allowed(
  enabled: Bool,
  token_valid: Bool,
  token_revoked: Bool,
  token_expired: Bool,
  known_uri: Bool
) -> Bool:
  Bool.and(request_allowed(enabled, token_valid, token_revoked, token_expired, True{}), known_uri)

# Shared isolated public HTTPS ingress router (`sharedIngressRoute` in `src/shared/externalBots.ts`,
# executed by `ChannelTunnelService`). Multiplexes Inbound Channels (`POST /api/channels/<id>/ingest`)
# and opt-in External Bots (`/mcp/external*`, `/.well-known/oauth-*`) on one shared tunnel without
# exposing `/` or `/api/*` and without the two features interfering with each other.
type SharedIngressPath is Data:
  IngressChannelIngest{}
  IngressExtBotGet{}
  IngressExtBotPost{}
  IngressOther{}

type SharedIngressMethod is Data:
  IngressMethodGet{}
  IngressMethodPost{}
  IngressMethodOther{}

type SharedIngressRoute is Data:
  RouteChannel{}
  RouteExternalBot{}
  RouteDeny{}

def shared_ingress_route(
  path: SharedIngressPath,
  method: SharedIngressMethod,
  ext_bots_enabled: Bool,
  channel_req_ok: Bool,
  body_within_limit: Bool
) -> SharedIngressRoute:
  match path method ext_bots_enabled channel_req_ok body_within_limit:
    case IngressChannelIngest{} IngressMethodPost{} _ True{} _:
      RouteChannel{}
    case IngressExtBotGet{} IngressMethodGet{} True{} _ _:
      RouteExternalBot{}
    case IngressExtBotPost{} IngressMethodPost{} True{} _ True{}:
      RouteExternalBot{}
    case _ _ _ _ _:
      RouteDeny{}



