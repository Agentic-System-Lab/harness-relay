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
  PermFullAccess{}

# Configurable ceiling for external bots: full access is structurally unrepresentable.
type BotPermCap is Data:
  CapReadOnly{}
  CapEdit{}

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
# External bots can NEVER start or escalate a conversation to full-access.
def clamp_permission(requested: BotPerm, cap: BotPermCap) -> BotPerm:
  match requested cap:
    case _ CapReadOnly{}:
      PermReadOnly{}
    case PermReadOnly{} CapEdit{}:
      PermReadOnly{}
    case PermEdit{} CapEdit{}:
      PermEdit{}
    case PermFullAccess{} CapEdit{}:
      PermEdit{}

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
# Re-validates an existing bot conversation's permission against the current cap:
# full access is NEVER allowed, and edit is denied if the cap was lowered to read-only.
def send_permission_allowed(conv_perm: BotPerm, cap: BotPermCap) -> Bool:
  match conv_perm cap:
    case PermReadOnly{} _:
      True{}
    case PermEdit{} CapEdit{}:
      True{}
    case PermEdit{} CapReadOnly{}:
      False{}
    case PermFullAccess{} _:
      False{}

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
# Respects BOTH the external-bot ceiling AND the project's default permission ceiling, and is
# structurally incapable of returning PermFullAccess.
def clamp_project_permission(requested: BotPerm, cap: BotPermCap, project_perm: BotPerm) -> BotPerm:
  match project_perm:
    case PermReadOnly{}:
      PermReadOnly{}
    case PermEdit{}:
      clamp_permission(requested, cap)
    case PermFullAccess{}:
      clamp_permission(requested, cap)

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


