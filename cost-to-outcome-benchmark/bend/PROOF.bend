import Base
import ./execution_policy.bend as Exec
import ./cost_attribution.bend as Cost
import ./isolation_release.bend as Rel
import ./routing_frontier.bend as Route
import ./LAWS.bend as Laws

# ============================================================================
# Mechanical Proofs for Cost-to-Outcome Benchmark Laws
# Check:   `bend bend/PROOF.bend`
# Verdict: `bend bend/PROOF.bend --verdict`
# ============================================================================

# --- Helper lemmas ---

def nat_le_add_r(a: Nat, b: Nat) -> {Cost.nat_le(a, Cost.nat_add(a, b)) == True{} : Bool}:
  match a:
    case 0n:
      {==}
    case 1n+k:
      nat_le_add_r(k, b)

def nat_add_succ_r_sym(a: Nat, +m: Nat) -> {1n+Cost.nat_add(a, m) == Cost.nat_add(a, 1n+m) : Nat}:
  match a:
    case 0n:
      {==}
    case 1n+ +k:
      %nat_add_succ_r_sym(k, m) : {1n+(1n+Cost.nat_add(k, m)) == 1n+_ : Nat}
      {==}

def nat_le_add_l(+a: Nat, b: Nat) -> {Cost.nat_le(b, Cost.nat_add(a, b)) == True{} : Bool}:
  match b:
    case 0n:
      {==}
    case 1n+ +m:
      %nat_add_succ_r_sym(a, m) : {Cost.nat_le(1n+m, _) == True{} : Bool}
      nat_le_add_l(a, m)

def nat_ord_refl_sym(n: Nat) -> {Rel.OrdEq{} == Rel.nat_ord(n, n) : Rel.Ord}:
  match n:
    case 0n:
      {==}
    case 1n+k:
      nat_ord_refl_sym(k)

# --- 1. Execution Policy Proofs ---

def Laws.approval_outside_sandbox_always_denied(net, k, cap, inside):
  {==}

def Laws.approval_outside_network_always_denied(sb, k, cap, inside):
  match sb:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.approval_unclassified_always_denied(sb, net, cap, inside):
  match sb net:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} _:
      {==}

def Laws.approval_edit_outside_workspace_denied(sb, net, cap):
  match sb net cap:
    case False{} False{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} True{} _:
      {==}
    case True{} _ _:
      {==}

def Laws.human_required_missing_evidence_is_none(pr, pend, pa, cv):
  {==}

def Laws.human_required_lead_reviewed_is_false(pend, pa, cv):
  {==}

def Laws.human_required_pending_without_review_is_true(pa, cv):
  {==}

def Laws.presend_requires_shared_worktree_mode(ws, sess):
  match ws sess:
    case Exec.WsFreshSnapshot{} Exec.SessNew{}:
      {==}
    case Exec.WsFreshSnapshot{} Exec.SessResumed{}:
      {==}
    case Exec.WsFreshSnapshot{} Exec.SessUnknown{}:
      {==}
    case Exec.WsReusedWorktree{} _:
      {==}
    case Exec.WsUnknown{} _:
      {==}

def Laws.presend_rejects_reused_worktree(m, sess):
  match m:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.presend_rejects_resumed_session(m, ws):
  match m ws:
    case False{} _:
      {==}
    case True{} Exec.WsFreshSnapshot{}:
      {==}
    case True{} Exec.WsReusedWorktree{}:
      {==}
    case True{} Exec.WsUnknown{}:
      {==}

def Laws.postsend_no_changes_never_triggers_audit():
  {==}

def Laws.postsend_mismatch_always_triggers_audit(ch):
  match ch:
    case Exec.ChainOk{}:
      {==}
    case Exec.ChainBreak{}:
      {==}
    case Exec.ChainNotApplicable{}:
      {==}

def Laws.postsend_chain_break_always_triggers_audit(b):
  match b:
    case Exec.CrossMatch{}:
      {==}
    case Exec.CrossMismatch{}:
      {==}
    case Exec.CrossNoChanges{}:
      {==}

def Laws.infra_class_a_always_infra_error(he, hrz, qt, ro, inc, http, pc429, cp):
  {==}

def Laws.infra_row0_quota_header_never_infra_error(qt, ro, inc, http, pc429, cp):
  {==}

def Laws.infra_row0_quota_text_never_infra_error(hrz, ro, inc, http, pc429, cp):
  match hrz:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.infra_received_output_never_class_b_infra(hrz, qt, inc, http, pc429, cp):
  match hrz qt:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      match inc http pc429:
        case True{} Exec.Http429{} True{}:
          {==}
        case True{} Exec.Http429{} False{}:
          {==}
        case False{} Exec.Http429{} _:
          {==}
        case _ Exec.HttpOther{} _:
          {==}
        case _ Exec.Http5xx{} _:
          {==}

def Laws.infra_429_without_incident_never_infra_error(hrz, qt, ro, pc429, cp):
  match hrz qt:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      match ro:
        case False{}:
          {==}
        case True{}:
          {==}

# --- 2. Cost Attribution Proofs ---

def Laws.track_p_always_posthoc():
  {==}

def Laws.track_h_supports_hard_guard():
  {==}

def Laws.budget_guard_uncalibrated_is_unknown(conf, hl, lgt, hh, hle):
  {==}

def Laws.budget_guard_conflict_is_unknown(cal, hl, lgt, hh, hle):
  match cal:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.price_case_conflict_dominates(acct, api_s, has_v, sub_ok):
  {==}

def Laws.unverified_subscription_never_allocated(api_s, has_v):
  {==}

def Laws.local_requires_verified_rated_cost(api_s):
  match api_s:
    case Cost.StatusRated{}:
      {==}
    case Cost.StatusAllocated{}:
      {==}
    case Cost.StatusBounded{}:
      {==}
    case Cost.StatusMissing{}:
      {==}
    case Cost.StatusConflict{}:
      {==}

def Laws.rb4_incomplete_without_gateway_never_complete(any_u, all_e, fb):
  match any_u:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.rb4_gateway_full_coverage_overrides_incomplete(any_u, all_e, fb):
  {==}

def Laws.ci5_total_spend_ge_prior(prior, term):
  nat_le_add_r(prior, term)

def Laws.ci5_total_spend_ge_terminal(prior, term):
  nat_le_add_l(prior, term)

# --- 3. Release Invariants & Pareto Proofs ---

def Laws.i5_only_frontier_in_scopes_anchor():
  {==}

def Laws.i5_only_frontier_in_scopes_smoke():
  {==}

def Laws.i5_only_frontier_in_scopes_dev():
  {==}

def Laws.i5_only_frontier_in_scopes_meta():
  {==}

def Laws.i6_tracks_never_mix_in_family():
  {==}

def Laws.i2_confirmed_requires_non_provisional(pf, sn, pw, fq):
  match pf sn:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.i2_confirmed_requires_verified_power(pf, sn, prov, fq):
  match pf sn prov:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.i3_analysis_invalid_forbids_point_frontier(cf, pg, cg):
  {==}

def Laws.i3_analysis_invalid_forbids_confirmed_frontier(pf, pg, cg):
  match pf:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.i3_analysis_invalid_forbids_frontier_groups(pf, cf, cg):
  match pf cf:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} _:
      {==}

def Laws.i7_estimate_forbids_bad_slot(all_p, z, r, neg):
  match all_p:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.i8_negative_cost_always_rejected(all_p, bad, z, r):
  match all_p bad z r:
    case False{} _ _ _:
      {==}
    case True{} True{} _ _:
      {==}
    case True{} False{} False{} False{}:
      {==}
    case True{} False{} False{} True{}:
      {==}
    case True{} False{} True{} False{}:
      {==}
    case True{} False{} True{} True{}:
      {==}

def Laws.i8_zero_cost_requires_rated(all_p, bad, neg):
  match all_p bad neg:
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}

def Laws.i11_v0_pilot_must_be_provisional():
  {==}

def Laws.i12_no_mutual_dominance_support():
  {==}

def Laws.i13_forbidden_key_always_rejected(priv):
  match priv:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.pareto_irreflexive(c, p):
  %nat_ord_refl_sym(c) : {Rel.dominates_from_ord(_, Rel.nat_ord(p, p)) == False{} : Bool}
  %nat_ord_refl_sym(p) : {Rel.dominates_from_ord(Rel.OrdEq{}, _) == False{} : Bool}
  {==}

# --- 4. Routing Profile v1.2 Proofs ---

def Laws.l0_cost_conflict_beats_all(cu, ms, bd, al):
  {==}

def Laws.l0_capacity_unverified_not_monetary_usable(be):
  match be:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.routing_missing_p_always_na(rs, be, dr, ai, cf, dm, pf):
  {==}

def Laws.routing_capacity_unverified_always_nc(be, dr, ai, cf, dm, pf):
  match be:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.routing_drift_detected_always_t0(ai, v5, pd, up, sa, cb, hc, pr):
  match ai v5:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.routing_analysis_invalid_always_t0(dr, v5, pd, up, sa, cb, hc, pr):
  match dr v5:
    case Route.DriftSupportedRepro{} False{}:
      {==}
    case Route.DriftSupportedRepro{} True{}:
      {==}
    case Route.DriftDetected{} False{}:
      {==}
    case Route.DriftDetected{} True{}:
      {==}
    case Route.DriftInconclusive{} False{}:
      {==}
    case Route.DriftInconclusive{} True{}:
      {==}
    case Route.DriftUnverified{} False{}:
      {==}
    case Route.DriftUnverified{} True{}:
      {==}

def Laws.routing_high_integrity_violation_always_t0(dr, ai, pd, up, sa, cb, hc, pr):
  match dr ai:
    case Route.DriftDetected{} False{}:
      {==}
    case Route.DriftDetected{} True{}:
      {==}
    case Route.DriftSupportedRepro{} False{}:
      {==}
    case Route.DriftSupportedRepro{} True{}:
      {==}
    case Route.DriftInconclusive{} False{}:
      {==}
    case Route.DriftInconclusive{} True{}:
      {==}
    case Route.DriftUnverified{} False{}:
      {==}
    case Route.DriftUnverified{} True{}:
      {==}

def Laws.routing_unknown_flag_maps_to_provisional():
  {==}
