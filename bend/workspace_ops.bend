import Base

# Formal model of Harness Relay's universal workspace operations primitives:
# - Action Guard monotone tightening (`src/shared/workspaceOps.ts`)
# - Action Guard precedence over `allowRules`, "Approve for me", and full-permission Gateway tools
#   (`src/server/orchestrator.ts`, `src/server/gateway.ts`)
# - Inbound Channel authentication, rate-limit, and event-filter gating
#   (`src/server/workspaceOps.ts`, `src/server/workspaceOpsRoutes.ts`)

type GuardTier is Data:
  GuardRead{}
  GuardAct{}
  GuardSend{}

type GwPerm is Data:
  GwPermReadOnly{}
  GwPermEdit{}
  GwPermFull{}

type GwOutcome is Data:
  GwRun{}
  GwAsk{}
  GwRefuse{}
  GwOutbox{}

def tier_rank(t: GuardTier) -> Nat:
  match t:
    case GuardRead{}:
      0n
    case GuardAct{}:
      1n
    case GuardSend{}:
      2n

# Applying a matching enabled guard rule can ONLY raise or preserve the tier, never weaken it.
def tighten_tier(base: GuardTier, rule: GuardTier) -> GuardTier:
  match base rule:
    case GuardSend{} _:
      GuardSend{}
    case _ GuardSend{}:
      GuardSend{}
    case GuardAct{} _:
      GuardAct{}
    case _ GuardAct{}:
      GuardAct{}
    case GuardRead{} GuardRead{}:
      GuardRead{}

def tier_gte(a: GuardTier, b: GuardTier) -> Bool:
  match a b:
    case GuardSend{} _:
      True{}
    case GuardAct{} GuardSend{}:
      False{}
    case GuardAct{} _:
      True{}
    case GuardRead{} GuardRead{}:
      True{}
    case GuardRead{} _:
      False{}

# Saved conversation "Always allow" rules NEVER bypass an active send-tier Action Guard.
def allow_rule_may_bypass(send_guard_matched: Bool, base_allow_ok: Bool) -> Bool:
  match send_guard_matched:
    case True{}:
      False{}
    case False{}:
      base_allow_ok

# "Approve for me" NEVER auto-approves when a send-tier Action Guard matches.
def approve_for_me_may_auto(send_guard_matched: Bool, base_auto_ok: Bool) -> Bool:
  match send_guard_matched:
    case True{}:
      False{}
    case False{}:
      base_auto_ok

# Gateway tool execution decision for a non-send tool given its effective tier after Action Guard.
def gateway_non_send_effective(
  effective_tier: GuardTier,
  perm: GwPerm,
  can_ask: Bool,
  unattended: Bool
) -> GwOutcome:
  match effective_tier:
    case GuardSend{}:
      match can_ask:
        case True{}:
          GwAsk{}
        case False{}:
          GwRefuse{}
    case GuardRead{}:
      GwRun{}
    case GuardAct{}:
      match perm can_ask unattended:
        case GwPermFull{} _ False{}:
          GwRun{}
        case _ True{} _:
          GwAsk{}
        case _ False{} _:
          GwRefuse{}

# Gateway tool execution decision with Action Guard applied.
# A non-send tool tightened to GuardSend ALWAYS forces human confirmation (`GwAsk` if `can_ask`, else `GwRefuse`),
# even under `GwPermFull{}`.
def gateway_guarded_decision(
  base_tier: GuardTier,
  rule_matched: Bool,
  rule_tier: GuardTier,
  perm: GwPerm,
  can_ask: Bool,
  unattended: Bool
) -> GwOutcome:
  match base_tier:
    case GuardSend{}:
      GwOutbox{}
    case _:
      match rule_matched:
        case True{}:
          gateway_non_send_effective(tighten_tier(base_tier, rule_tier), perm, can_ask, unattended)
        case False{}:
          gateway_non_send_effective(base_tier, perm, can_ask, unattended)

def is_gw_run(o: GwOutcome) -> Bool:
  match o:
    case GwRun{}:
      True{}
    case _:
      False{}

# Inbound Channel ingestion gate: requires enabled channel, constant-time token hash match, and rate limit OK.
def channel_ingest_allowed(enabled: Bool, token_hash_match: Bool, within_rate_limit: Bool) -> Bool:
  Bool.and(enabled, Bool.and(token_hash_match, within_rate_limit))

# Inbound Channel event filter: empty filter accepts all events; non-empty filter accepts only listed types.
def channel_event_accepted(has_filter: Bool, event_matches: Bool) -> Bool:
  match has_filter:
    case False{}:
      True{}
    case True{}:
      event_matches

# Dedicated isolated public channel ingress admission gate (`src/server/channelTunnel.ts`).
# NEVER exposes non-POST methods, non-ingest paths, non-JSON bodies, oversized payloads, or unauthenticated callers.
def isolated_ingress_allowed(
  is_post: Bool,
  is_ingest_path: Bool,
  is_json: Bool,
  body_within_limit: Bool,
  auth_ok: Bool
) -> Bool:
  Bool.and(is_post,
    Bool.and(is_ingest_path,
      Bool.and(is_json,
        Bool.and(body_within_limit, auth_ok))))

# Combined channel credential gate: channel must be enabled AND either Bearer token matches
# OR an HMAC signing secret is configured AND validates the raw bytes.
def channel_auth_accepted(
  enabled: Bool,
  bearer_match: Bool,
  hmac_configured: Bool,
  hmac_valid: Bool
) -> Bool:
  Bool.and(enabled, Bool.or(bearer_match, Bool.and(hmac_configured, hmac_valid)))
