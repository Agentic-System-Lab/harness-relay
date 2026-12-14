import Base
import ./execution_policy.bend as Exec
import ./cost_attribution.bend as Cost
import ./isolation_release.bend as Rel
import ./routing_frontier.bend as Route

# ============================================================================
# Cost-to-Outcome Benchmark Formal Laws (Bend 2)
# Verified mechanically by `bend bend/PROOF.bend` and `bend bend/PROOF.bend --verdict`.
# ============================================================================

# --- 1. Execution Policy: approval_policy v1, Ruling 1 Start Check, Infra Classifier ---

law approval_outside_sandbox_always_denied:
  for net: Bool
  for k: Exec.ApprovalKind
  for cap: Bool
  for inside: Bool
  {Exec.approval_is_allowed(Exec.evaluate_approval_policy(True{}, net, k, cap, inside)) == False{} : Bool}

law approval_outside_network_always_denied:
  for sb: Bool
  for k: Exec.ApprovalKind
  for cap: Bool
  for inside: Bool
  {Exec.approval_is_allowed(Exec.evaluate_approval_policy(sb, True{}, k, cap, inside)) == False{} : Bool}

law approval_unclassified_always_denied:
  for sb: Bool
  for net: Bool
  for cap: Bool
  for inside: Bool
  {Exec.approval_is_allowed(Exec.evaluate_approval_policy(sb, net, Exec.KindUnclassified{}, cap, inside)) == False{} : Bool}

law approval_edit_outside_workspace_denied:
  for sb: Bool
  for net: Bool
  for cap: Bool
  {Exec.approval_is_allowed(Exec.evaluate_approval_policy(sb, net, Exec.KindEdit{}, cap, False{})) == False{} : Bool}

law human_required_missing_evidence_is_none:
  for pr: Bool
  for pend: Bool
  for pa: Bool
  for cv: Bool
  {Exec.determine_human_required(False{}, pr, pend, pa, cv) == Exec.OptNone{} : Exec.OptBool}

law human_required_lead_reviewed_is_false:
  for pend: Bool
  for pa: Bool
  for cv: Bool
  {Exec.determine_human_required(True{}, True{}, pend, pa, cv) == Exec.OptSome{False{}} : Exec.OptBool}

law human_required_pending_without_review_is_true:
  for pa: Bool
  for cv: Bool
  {Exec.determine_human_required(True{}, False{}, True{}, pa, cv) == Exec.OptSome{True{}} : Exec.OptBool}

law presend_requires_shared_worktree_mode:
  for ws: Exec.WorkspaceStart
  for sess: Exec.SessionStart
  {Exec.pre_send_can_dispatch(False{}, ws, sess) == False{} : Bool}

law presend_rejects_reused_worktree:
  for m: Bool
  for sess: Exec.SessionStart
  {Exec.pre_send_can_dispatch(m, Exec.WsReusedWorktree{}, sess) == False{} : Bool}

law presend_rejects_resumed_session:
  for m: Bool
  for ws: Exec.WorkspaceStart
  {Exec.pre_send_can_dispatch(m, ws, Exec.SessResumed{}) == False{} : Bool}

law postsend_no_changes_never_triggers_audit:
  {Exec.post_send_requires_batch_audit(Exec.CrossNoChanges{}, Exec.ChainNotApplicable{}) == False{} : Bool}

law postsend_mismatch_always_triggers_audit:
  for ch: Exec.ChainCheck
  {Exec.post_send_requires_batch_audit(Exec.CrossMismatch{}, ch) == True{} : Bool}

law postsend_chain_break_always_triggers_audit:
  for b: Exec.BaseCrosscheck
  {Exec.post_send_requires_batch_audit(b, Exec.ChainBreak{}) == True{} : Bool}

law infra_class_a_always_infra_error:
  for he: Bool
  for hrz: Bool
  for qt: Bool
  for ro: Bool
  for inc: Bool
  for http: Exec.HttpStatusKind
  for pc429: Bool
  for cp: Bool
  {Exec.classify_execution_error(True{}, he, hrz, qt, ro, inc, http, pc429, cp) == Exec.VerdictEvalInfraA{} : Exec.InfraVerdict}

law infra_row0_quota_header_never_infra_error:
  for qt: Bool
  for ro: Bool
  for inc: Bool
  for http: Exec.HttpStatusKind
  for pc429: Bool
  for cp: Bool
  {Exec.is_infra_error(Exec.classify_execution_error(False{}, True{}, True{}, qt, ro, inc, http, pc429, cp)) == False{} : Bool}

law infra_row0_quota_text_never_infra_error:
  for hrz: Bool
  for ro: Bool
  for inc: Bool
  for http: Exec.HttpStatusKind
  for pc429: Bool
  for cp: Bool
  {Exec.is_infra_error(Exec.classify_execution_error(False{}, True{}, hrz, True{}, ro, inc, http, pc429, cp)) == False{} : Bool}

law infra_received_output_never_class_b_infra:
  for hrz: Bool
  for qt: Bool
  for inc: Bool
  for http: Exec.HttpStatusKind
  for pc429: Bool
  for cp: Bool
  {Exec.is_infra_error(Exec.classify_execution_error(False{}, True{}, hrz, qt, True{}, inc, http, pc429, cp)) == False{} : Bool}

law infra_429_without_incident_never_infra_error:
  for hrz: Bool
  for qt: Bool
  for ro: Bool
  for pc429: Bool
  for cp: Bool
  {Exec.is_infra_error(Exec.classify_execution_error(False{}, True{}, hrz, qt, ro, False{}, Exec.Http429{}, pc429, cp)) == False{} : Bool}

# --- 2. Cost Attribution: Ruling 4, Budget Guard, Price Case, RB3/RB4/CI-5 ---

law track_p_always_posthoc:
  {Cost.guard_mode_for_track(Cost.TrackP{}) == Cost.GuardPostHoc{} : Cost.GuardMode}

law track_h_supports_hard_guard:
  {Cost.guard_mode_for_track(Cost.TrackH{}) == Cost.GuardHard{} : Cost.GuardMode}

law budget_guard_uncalibrated_is_unknown:
  for conf: Bool
  for hl: Bool
  for lgt: Bool
  for hh: Bool
  for hle: Bool
  {Cost.evaluate_budget_guard(False{}, conf, hl, lgt, hh, hle) == Cost.GuardUnknown{} : Cost.GuardVerdict}

law budget_guard_conflict_is_unknown:
  for cal: Bool
  for hl: Bool
  for lgt: Bool
  for hh: Bool
  for hle: Bool
  {Cost.evaluate_budget_guard(cal, True{}, hl, lgt, hh, hle) == Cost.GuardUnknown{} : Cost.GuardVerdict}

law price_case_conflict_dominates:
  for acct: Cost.AccountClass
  for api_s: Cost.CostStatus
  for has_v: Bool
  for sub_ok: Bool
  {Cost.price_case_cost_status(True{}, acct, api_s, has_v, sub_ok) == Cost.StatusConflict{} : Cost.CostStatus}

law unverified_subscription_never_allocated:
  for api_s: Cost.CostStatus
  for has_v: Bool
  {Cost.price_case_cost_status(False{}, Cost.AcctSubscription{}, api_s, has_v, False{}) == Cost.StatusMissing{} : Cost.CostStatus}

law local_requires_verified_rated_cost:
  for api_s: Cost.CostStatus
  {Cost.price_case_cost_status(False{}, Cost.AcctLocal{}, api_s, False{}, False{}) == Cost.StatusMissing{} : Cost.CostStatus}

law rb4_incomplete_without_gateway_never_complete:
  for any_u: Bool
  for all_e: Bool
  for fb: Bool
  {Cost.completeness_is_complete(Cost.evaluate_rb4_completeness(True{}, False{}, any_u, all_e, fb)) == False{} : Bool}

law rb4_gateway_full_coverage_overrides_incomplete:
  for any_u: Bool
  for all_e: Bool
  for fb: Bool
  {Cost.evaluate_rb4_completeness(True{}, True{}, any_u, all_e, fb) == Cost.CompComplete{} : Cost.CompletenessStatus}

law ci5_total_spend_ge_prior:
  for prior: Nat
  for term: Nat
  {Cost.nat_le(prior, Cost.total_attempt_spend(prior, term)) == True{} : Bool}

law ci5_total_spend_ge_terminal:
  for prior: Nat
  for term: Nat
  {Cost.nat_le(term, Cost.total_attempt_spend(prior, term)) == True{} : Bool}

# --- 3. Release Invariants (I2, I3, I5, I6, I7, I8, I11, I12, I13, I14) & Pareto ---

law i5_only_frontier_in_scopes_anchor:
  {Rel.scope_task_set_allowed(Rel.TsAnchor{}) == False{} : Bool}

law i5_only_frontier_in_scopes_smoke:
  {Rel.scope_task_set_allowed(Rel.TsSmoke{}) == False{} : Bool}

law i5_only_frontier_in_scopes_dev:
  {Rel.scope_task_set_allowed(Rel.TsDev{}) == False{} : Bool}

law i5_only_frontier_in_scopes_meta:
  {Rel.scope_task_set_allowed(Rel.TsMeta{}) == False{} : Bool}

law i6_tracks_never_mix_in_family:
  {Rel.family_tracks_isolated(True{}, True{}) == False{} : Bool}

law i2_confirmed_requires_non_provisional:
  for pf: Bool
  for sn: Bool
  for pw: Bool
  for fq: Bool
  {Rel.confirmed_frontier_valid(True{}, pf, sn, True{}, pw, fq) == False{} : Bool}

law i2_confirmed_requires_verified_power:
  for pf: Bool
  for sn: Bool
  for prov: Bool
  for fq: Bool
  {Rel.confirmed_frontier_valid(True{}, pf, sn, prov, False{}, fq) == False{} : Bool}

law i3_analysis_invalid_forbids_point_frontier:
  for cf: Bool
  for pg: Bool
  for cg: Bool
  {Rel.analysis_invalid_valid(True{}, True{}, cf, pg, cg) == False{} : Bool}

law i3_analysis_invalid_forbids_confirmed_frontier:
  for pf: Bool
  for pg: Bool
  for cg: Bool
  {Rel.analysis_invalid_valid(True{}, pf, True{}, pg, cg) == False{} : Bool}

law i3_analysis_invalid_forbids_frontier_groups:
  for pf: Bool
  for cf: Bool
  for cg: Bool
  {Rel.analysis_invalid_valid(True{}, pf, cf, True{}, cg) == False{} : Bool}

law i7_estimate_forbids_bad_slot:
  for all_p: Bool
  for z: Bool
  for r: Bool
  for neg: Bool
  {Rel.cost_estimate_valid(True{}, all_p, True{}, z, r, neg) == False{} : Bool}

law i8_negative_cost_always_rejected:
  for all_p: Bool
  for bad: Bool
  for z: Bool
  for r: Bool
  {Rel.cost_estimate_valid(True{}, all_p, bad, z, r, True{}) == False{} : Bool}

law i8_zero_cost_requires_rated:
  for all_p: Bool
  for bad: Bool
  for neg: Bool
  {Rel.cost_estimate_valid(True{}, all_p, bad, True{}, False{}, neg) == False{} : Bool}

law i11_v0_pilot_must_be_provisional:
  {Rel.v0_pilot_valid(True{}, False{}) == False{} : Bool}

law i12_no_mutual_dominance_support:
  {Rel.pair_contrast_valid(Rel.VerdictSupports{}, Rel.VerdictSupports{}) == False{} : Bool}

law i13_forbidden_key_always_rejected:
  for priv: Bool
  {Rel.privacy_release_valid(priv, True{}) == False{} : Bool}

law pareto_irreflexive:
  for c: Nat
  for p: Nat
  {Rel.strictly_dominates(c, p, c, p) == False{} : Bool}

# --- 4. Routing Profile v1.2 Compilation (pos, trust, L0 cost status, flags) ---

law l0_cost_conflict_beats_all:
  for cu: Bool
  for ms: Bool
  for bd: Bool
  for al: Bool
  {Route.project_l0_cost_status(True{}, cu, ms, bd, al) == Route.L0Conflict{} : Route.L0CostStatus}

law l0_capacity_unverified_not_monetary_usable:
  for be: Bool
  {Route.is_monetary_usable(Route.L0CapacityUnverified{}, be) == False{} : Bool}

law routing_missing_p_always_na:
  for rs: Route.L0CostStatus
  for be: Bool
  for dr: Route.DriftStatus
  for ai: Bool
  for cf: Bool
  for dm: Bool
  for pf: Bool
  {Route.compute_cell_pos(False{}, rs, be, dr, ai, cf, dm, pf) == Route.PosNA{} : Route.RoutingPos}

law routing_capacity_unverified_always_nc:
  for be: Bool
  for dr: Route.DriftStatus
  for ai: Bool
  for cf: Bool
  for dm: Bool
  for pf: Bool
  {Route.compute_cell_pos(True{}, Route.L0CapacityUnverified{}, be, dr, ai, cf, dm, pf) == Route.PosNC{} : Route.RoutingPos}

law routing_drift_detected_always_t0:
  for ai: Bool
  for v5: Bool
  for pd: Bool
  for up: Bool
  for sa: Bool
  for cb: Bool
  for hc: Bool
  for pr: Bool
  {Route.compute_cell_trust(Route.DriftDetected{}, ai, v5, pd, up, sa, cb, hc, pr) == Route.TierT0{} : Route.TrustTier}

law routing_analysis_invalid_always_t0:
  for dr: Route.DriftStatus
  for v5: Bool
  for pd: Bool
  for up: Bool
  for sa: Bool
  for cb: Bool
  for hc: Bool
  for pr: Bool
  {Route.compute_cell_trust(dr, True{}, v5, pd, up, sa, cb, hc, pr) == Route.TierT0{} : Route.TrustTier}

law routing_high_integrity_violation_always_t0:
  for dr: Route.DriftStatus
  for ai: Bool
  for pd: Bool
  for up: Bool
  for sa: Bool
  for cb: Bool
  for hc: Bool
  for pr: Bool
  {Route.compute_cell_trust(dr, ai, True{}, pd, up, sa, cb, hc, pr) == Route.TierT0{} : Route.TrustTier}

law routing_unknown_flag_maps_to_provisional:
  {Route.flag_effect_sets_provisional(Route.map_l0_flag_kind(Route.FlagUnrecognized{})) == True{} : Bool}
