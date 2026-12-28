import Base

# Formal model of user-connected custom ACP-compatible harnesses:
# 1. Automated ACP compatibility & design/safety verdict classification
# 2. Server-verified admission gate (blockers always refuse; warnings warn and admit with acknowledgement)
# 3. Fail-closed runtime OS sandbox requirement below Full access
# 4. Refusal of host fs/* and terminal/* client RPC callbacks
# 5. Strict once-only ACP permission options (never allow_always / reject_always)
# 6. Safe ACP permission config option selection below Full access (never auto / bypass)
#
# Mirrors:
#   - `src/shared/customAcp.ts` (`evaluateCustomAcpVerdict`, `canAdmitCustomAcp`,
#     `customAcpSandboxRequired`, `customAcpClientRequestAllowed`, `customAcpPermissionOptionSafe`,
#     `customAcpPermissionConfigSafe`)
#   - `src/server/app.ts` (`POST /api/custom-acp`, `PUT /api/custom-acp/:id`)
#   - `src/server/agents/customAcp.ts` (`runCustomAcpTurn`, `answerCustomAcpPermission`,
#     `pickCustomAcpPermissionConfig`)

# --- 1. Automated probe verdict classification ------------------------------

type AcpVerdict is Data:
  VerdictPass{}
  VerdictWarnings{}
  VerdictBlocked{}

def evaluate_custom_acp_verdict(
  binary_found: Bool,
  jsonrpc_stdio_ok: Bool,
  initialize_ok: Bool,
  session_new_ok: Bool,
  no_host_crash: Bool,
  all_design_ok: Bool
) -> AcpVerdict:
  match binary_found jsonrpc_stdio_ok initialize_ok session_new_ok no_host_crash all_design_ok:
    case True{} True{} True{} True{} True{} True{}:
      VerdictPass{}
    case True{} True{} True{} True{} True{} False{}:
      VerdictWarnings{}
    case _ _ _ _ _ _:
      VerdictBlocked{}

# --- 2. Server-verified admission gate --------------------------------------

type AdmissionOutcome is Data:
  Admitted{}
  BlockedIncompatible{}
  BlockedUnverified{}
  BlockedUnacknowledgedWarnings{}

def custom_acp_admission(
  verdict: AcpVerdict,
  acknowledged_warnings: Bool,
  server_verified: Bool
) -> AdmissionOutcome:
  match verdict acknowledged_warnings server_verified:
    case _ _ False{}:
      BlockedUnverified{}
    case VerdictBlocked{} _ True{}:
      BlockedIncompatible{}
    case VerdictWarnings{} False{} True{}:
      BlockedUnacknowledgedWarnings{}
    case VerdictWarnings{} True{} True{}:
      Admitted{}
    case VerdictPass{} _ True{}:
      Admitted{}

def is_admitted(outcome: AdmissionOutcome) -> Bool:
  match outcome:
    case Admitted{}:
      True{}
    case _:
      False{}

# --- 3. Runtime OS sandbox enforcement below Full access --------------------

type CustomPermission is Data:
  PermReadOnly{}
  PermEdit{}
  PermFull{}

# Even if a custom ACP harness emitted a `safety-sandbox` warning during onboarding,
# Harness Relay NEVER disables the OS sandbox below Full access (fail-closed).
def custom_acp_sandbox_required(perm: CustomPermission, probe_sandbox_ok: Bool) -> Bool:
  match perm probe_sandbox_ok:
    case PermFull{} _:
      False{}
    case PermReadOnly{} _:
      True{}
    case PermEdit{} _:
      True{}

# --- 4. Host client RPC refusal (fs/*, terminal/*) --------------------------

type ClientRequestKind is Data:
  ReqPermission{}
  ReqFsRead{}
  ReqFsWrite{}
  ReqTerminal{}
  ReqOther{}

def custom_acp_host_request_allowed(req: ClientRequestKind) -> Bool:
  match req:
    case ReqPermission{}:
      True{}
    case _:
      False{}

# --- 5. Permission option safety (once-only, never persistent *_always) -----

type PermissionOptionKind is Data:
  OptAllowOnce{}
  OptRejectOnce{}
  OptAllowAlways{}
  OptRejectAlways{}
  OptUnknown{}

def custom_acp_permission_option_safe(opt: PermissionOptionKind) -> Bool:
  match opt:
    case OptAllowOnce{}:
      True{}
    case OptRejectOnce{}:
      True{}
    case _:
      False{}

# --- 6. Edit-mode execute permission fail-closed (SEC-103) ------------------

# Mirrors `acpPermissionDecision()` in src/server/agents/acpTurn.ts: in Edit mode, an `execute`
# tool call with an empty/missing command or a publish command NEVER auto-allows.
def custom_acp_edit_execute_allowed(has_command: Bool, is_publish: Bool) -> Bool:
  match has_command is_publish:
    case True{} False{}:
      True{}
    case _ _:
      False{}

# --- 7. Session permission config option safety -----------------------------

# Mirrors `customAcpPermissionConfigSafe()` in src/shared/customAcp.ts:
# When an ACP harness exposes a permission config option (e.g. `permissionMode` with
# Ask / Auto / Full access), below Full access Harness Relay ONLY selects Ask/default
# and NEVER selects Auto or Bypass/Full-access; in Full access it ONLY selects Bypass.
type PermConfigKind is Data:
  PermCfgAsk{}
  PermCfgAuto{}
  PermCfgBypass{}
  PermCfgOther{}

def custom_acp_permission_config_safe(perm: CustomPermission, cfg: PermConfigKind) -> Bool:
  match perm cfg:
    case PermFull{} PermCfgBypass{}:
      True{}
    case PermReadOnly{} PermCfgAsk{}:
      True{}
    case PermEdit{} PermCfgAsk{}:
      True{}
    case _ _:
      False{}

# --- 8. Tool library provider admission & deletion pruning ------------------

type ToolProviderKind is Data:
  ToolProvBuiltin{}
  ToolProvCustomAcp{}
  ToolProvInvalid{}

# Mirrors `customAcpToolProviderAllowed()` in src/shared/customAcp.ts,
# `ToolLibrary` in src/server/tools.ts, and `assertKnownProviders` in src/server/app.ts:
# - Built-in providers are always valid tool targets.
# - Custom ACP providers are allowed iff currently configured in CustomAcpStore.
# - Invalid, unconfigured, or deleted custom ACP harnesses are NEVER allowed.
def custom_acp_tool_provider_allowed(kind: ToolProviderKind, configured: Bool) -> Bool:
  match kind configured:
    case ToolProvBuiltin{} _:
      True{}
    case ToolProvCustomAcp{} True{}:
      True{}
    case _ _:
      False{}

# Mirrors `ToolLibrary.pruneProvider()` called on `DELETE /api/custom-acp/:id`:
# once a custom ACP harness is deleted (`pruned == True`) or unconfigured, its prior
# tool grants (MCP servers, skills, Relay tool groups, per-CLI memory) are NEVER retained.
def custom_acp_grant_retained(had_grant: Bool, still_configured: Bool, pruned: Bool) -> Bool:
  match had_grant still_configured pruned:
    case True{} True{} False{}:
      True{}
    case _ _ _:
      False{}

# --- 9. Gateway (Relay tools) boundary for custom ACP harnesses -------------

# Mirrors `customAcpGatewayAllowed()` in src/shared/customAcp.ts and
# `isGatewayFullAccessOnly()` / `isGatewaySandboxedMcp()` in src/server/gateway.ts:
# Custom ACP harnesses always run inside Harness Relay's OS sandbox below Full access
# and are never in GATEWAY_OVER_HTTP, so Relay's own gateway tools are NEVER granted
# in read-only or edit mode.
def custom_acp_gateway_allowed(perm: CustomPermission, gateway_available: Bool, granted_by_tools: Bool) -> Bool:
  match perm gateway_available granted_by_tools:
    case PermFull{} True{} True{}:
      True{}
    case _ _ _:
      False{}
