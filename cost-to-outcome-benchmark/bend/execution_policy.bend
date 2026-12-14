import Base

# Formal model of Cost-to-Outcome Benchmark execution, start-check, approval policy,
# and infra classification invariants.
# Mirrors:
#   - src/runner/approvalPolicy.ts (Spec v1.1 §1.5, §8.4)
#   - src/runner/startCheck.ts (Spec v1.1 §4.2, §14 Ruling 1)
#   - src/runner/infraClassifier.ts (Spec v1.1 §4.2.1)

# --- 1. approval_policy v1 & human_required determination ---

type OptBool is Data:
  OptNone{}
  OptSome{val: Bool}

def determine_human_required(
  has_id_and_status: Bool,
  pre_review: Bool,
  pre_status_pending: Bool,
  pre_auto: Bool,
  creation_verified: Bool
) -> OptBool:
  match has_id_and_status pre_review pre_status_pending pre_auto creation_verified:
    case False{} _ _ _ _:
      OptNone{}
    case True{} True{} _ _ _:
      OptSome{False{}}
    case True{} False{} True{} _ _:
      OptSome{True{}}
    case True{} False{} False{} True{} True{}:
      OptSome{False{}}
    case True{} False{} False{} _ _:
      OptNone{}

type ApprovalKind is Data:
  KindEdit{}
  KindShell{}
  KindCapability{}
  KindUnclassified{}

type ApprovalOutcome is Data:
  ApprovalApprove{}
  ApprovalDeny{unclassified: Bool}

def approval_is_allowed(o: ApprovalOutcome) -> Bool:
  match o:
    case ApprovalApprove{}:
      True{}
    case ApprovalDeny{_}:
      False{}

# approval_policy v1 decision table (`evaluateApprovalPolicy()`).
# Note: api_body strictly carries `{ allow }` and NEVER sets `always: true`.
def evaluate_approval_policy(
  outside_sandbox: Bool,
  outside_network: Bool,
  kind: ApprovalKind,
  declared_cap: Bool,
  inside_workspace: Bool
) -> ApprovalOutcome:
  match outside_sandbox outside_network:
    case True{} _:
      ApprovalDeny{False{}}
    case False{} True{}:
      ApprovalDeny{False{}}
    case False{} False{}:
      match kind declared_cap inside_workspace:
        case KindEdit{} True{} True{}:
          ApprovalApprove{}
        case KindEdit{} _ _:
          ApprovalDeny{False{}}
        case KindShell{} True{} _:
          ApprovalApprove{}
        case KindShell{} False{} _:
          ApprovalDeny{False{}}
        case KindCapability{} True{} _:
          ApprovalApprove{}
        case KindCapability{} False{} _:
          ApprovalDeny{False{}}
        case KindUnclassified{} _ _:
          ApprovalDeny{True{}}

# --- 2. Ruling 1: Two-stage start verification & post-send crosscheck ---

type WorkspaceStart is Data:
  WsFreshSnapshot{}
  WsReusedWorktree{}
  WsUnknown{}

type SessionStart is Data:
  SessNew{}
  SessResumed{}
  SessUnknown{}

def classify_workspace_start(
  has_evidence: Bool,
  path_reused: Bool,
  head_matches: Bool,
  status_clean: Bool,
  tree_matches: Bool,
  parent_matches: Bool
) -> WorkspaceStart:
  match has_evidence path_reused head_matches status_clean tree_matches parent_matches:
    case False{} _ _ _ _ _:
      WsUnknown{}
    case True{} False{} True{} True{} True{} True{}:
      WsFreshSnapshot{}
    case True{} _ _ _ _ _:
      WsReusedWorktree{}

def classify_session_start(
  has_evidence: Bool,
  cli_session_passed: Bool,
  agent_sessions_empty: Bool,
  open_state_fresh: Bool,
  home_clean: Bool
) -> SessionStart:
  match has_evidence cli_session_passed agent_sessions_empty open_state_fresh home_clean:
    case False{} _ _ _ _:
      SessUnknown{}
    case True{} False{} True{} True{} True{}:
      SessNew{}
    case True{} _ _ _ _:
      SessResumed{}

def pre_send_can_dispatch(
  shared_worktree_mode: Bool,
  ws: WorkspaceStart,
  sess: SessionStart
) -> Bool:
  match shared_worktree_mode ws sess:
    case True{} WsFreshSnapshot{} SessNew{}:
      True{}
    case _ _ _:
      False{}

type BaseCrosscheck is Data:
  CrossMatch{}
  CrossMismatch{}
  CrossNoChanges{}

type ChainCheck is Data:
  ChainOk{}
  ChainBreak{}
  ChainNotApplicable{}

def post_send_base_check(has_changes: Bool, first_base_matches: Bool) -> BaseCrosscheck:
  match has_changes first_base_matches:
    case False{} _:
      CrossNoChanges{}
    case True{} True{}:
      CrossMatch{}
    case True{} False{}:
      CrossMismatch{}

def post_send_chain_check(has_at_least_two: Bool, chain_continuous: Bool) -> ChainCheck:
  match has_at_least_two chain_continuous:
    case False{} _:
      ChainNotApplicable{}
    case True{} True{}:
      ChainOk{}
    case True{} False{}:
      ChainBreak{}

def post_send_requires_batch_audit(base: BaseCrosscheck, chain: ChainCheck) -> Bool:
  match base chain:
    case CrossMismatch{} _:
      True{}
    case _ ChainBreak{}:
      True{}
    case _ _:
      False{}

# --- 3. Spec §4.2.1 fixed-order Infra Classifier ---

type HttpStatusKind is Data:
  HttpOther{}
  Http429{}
  Http5xx{}

type InfraVerdict is Data:
  VerdictEvalInfraA{}
  VerdictValidNoError{}
  VerdictRow0RateLimited{}
  VerdictProviderIncidentBa{}
  VerdictProviderCrossPoolBb{}
  VerdictProductFailure{}

def is_infra_error(v: InfraVerdict) -> Bool:
  match v:
    case VerdictEvalInfraA{}:
      True{}
    case VerdictProviderIncidentBa{}:
      True{}
    case VerdictProviderCrossPoolBb{}:
      True{}
    case VerdictValidNoError{}:
      False{}
    case VerdictRow0RateLimited{}:
      False{}
    case VerdictProductFailure{}:
      False{}

# Row 0 quota/rate-limit check (`isAccountQuotaOrRateLimit()`).
def is_row0_account_quota(
  header_remaining_zero: Bool,
  quota_text_match: Bool,
  http: HttpStatusKind,
  has_incident: Bool,
  explicit_provider_cap_429: Bool
) -> Bool:
  match header_remaining_zero quota_text_match:
    case True{} _:
      True{}
    case False{} True{}:
      True{}
    case False{} False{}:
      match http has_incident explicit_provider_cap_429:
        case Http429{} True{} True{}:
          False{}
        case Http429{} _ _:
          True{}
        case HttpOther{} _ _:
          False{}
        case Http5xx{} _ _:
          False{}

# Fixed-order decision table (`classifyExecutionError()`).
def classify_execution_error(
  has_class_a: Bool,
  had_error: Bool,
  header_remaining_zero: Bool,
  quota_text_match: Bool,
  received_output: Bool,
  has_incident: Bool,
  http: HttpStatusKind,
  explicit_provider_cap_429: Bool,
  cross_pool_5xx_ok: Bool
) -> InfraVerdict:
  match has_class_a had_error header_remaining_zero quota_text_match:
    case True{} _ _ _:
      VerdictEvalInfraA{}
    case False{} False{} _ _:
      VerdictValidNoError{}
    case False{} True{} True{} _:
      VerdictRow0RateLimited{}
    case False{} True{} False{} True{}:
      VerdictRow0RateLimited{}
    case False{} True{} False{} False{}:
      match received_output has_incident http explicit_provider_cap_429 cross_pool_5xx_ok:
        case _ False{} Http429{} _ _:
          VerdictRow0RateLimited{}
        case _ True{} Http429{} False{} _:
          VerdictRow0RateLimited{}
        case True{} _ _ _ _:
          VerdictProductFailure{}
        case False{} True{} Http5xx{} _ _:
          VerdictProviderIncidentBa{}
        case False{} True{} Http429{} True{} _:
          VerdictProviderIncidentBa{}
        case False{} False{} Http5xx{} _ True{}:
          VerdictProviderCrossPoolBb{}
        case False{} _ _ _ _:
          VerdictProductFailure{}
