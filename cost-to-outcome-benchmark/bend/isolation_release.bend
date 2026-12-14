import Base

# Formal model of Release Builder Invariants (I2, I3, I5, I6, I7, I8, I11, I12, I13, I14)
# and Exact Pareto Frontier Dominance (Spec v1.1 §10.2).
# Mirrors:
#   - src/release/releaseBuilder.ts (Blueprint v1.1 §3.6–3.7)
#   - src/stats/frontier.ts (Spec v1.1 §10.2–10.4)

# --- 1. I5: Task-Set Isolation ---

type TaskSet is Data:
  TsFrontier{}
  TsAnchor{}
  TsSmoke{}
  TsDev{}
  TsMeta{}

# Only private `frontier` tasks may enter official `scopes[]` (Blueprint §3.6 I5).
def scope_task_set_allowed(ts: TaskSet) -> Bool:
  match ts:
    case TsFrontier{}:
      True{}
    case TsAnchor{}:
      False{}
    case TsSmoke{}:
      False{}
    case TsDev{}:
      False{}
    case TsMeta{}:
      False{}

# `anchors[]` must strictly carry task_set='anchor' and frontier_fields='not_applicable'.
def anchor_record_allowed(ts: TaskSet, frontier_not_applicable: Bool) -> Bool:
  match ts frontier_not_applicable:
    case TsAnchor{} True{}:
      True{}
    case _ _:
      False{}

# --- 2. I6: Track P vs Track H Isolation ---

type ReleaseTrack is Data:
  RelTrackP{}
  RelTrackH{}

def tracks_equal(a: ReleaseTrack, b: ReleaseTrack) -> Bool:
  match a b:
    case RelTrackP{} RelTrackP{}:
      True{}
    case RelTrackH{} RelTrackH{}:
      True{}
    case _ _:
      False{}

# Track P and Track H must never share a `comparison_family_id`.
def family_tracks_isolated(has_p: Bool, has_h: Bool) -> Bool:
  match has_p has_h:
    case True{} True{}:
      False{}
    case _ _:
      True{}

# --- 3. I2: Confirmed Frontier Admission Gate ---

def confirmed_frontier_valid(
  confirmed_frontier: Bool,
  point_frontier: Bool,
  is_supported_nondominated: Bool,
  provisional: Bool,
  power_verified: Bool,
  all_freqs_pass: Bool
) -> Bool:
  match confirmed_frontier:
    case False{}:
      True{}
    case True{}:
      match point_frontier is_supported_nondominated provisional power_verified all_freqs_pass:
        case True{} True{} False{} True{} True{}:
          True{}
        case _ _ _ _ _:
          False{}

# --- 4. I3 & I14: analysis_invalid Empties All Frontier Claims ---

def analysis_invalid_valid(
  is_analysis_invalid: Bool,
  point_frontier: Bool,
  confirmed_frontier: Bool,
  has_point_groups: Bool,
  has_confirmed_groups: Bool
) -> Bool:
  match is_analysis_invalid:
    case False{}:
      True{}
    case True{}:
      match point_frontier confirmed_frontier has_point_groups has_confirmed_groups:
        case False{} False{} False{} False{}:
          True{}
        case _ _ _ _:
          False{}

# --- 5. I7 & I8: Cost Estimate Completeness & Non-Negative / Verified-Zero ---

def cost_estimate_valid(
  has_estimate: Bool,
  all_slots_priced: Bool,
  has_bad_slot: Bool,
  is_zero: Bool,
  is_rated: Bool,
  is_negative: Bool
) -> Bool:
  match has_estimate:
    case False{}:
      True{}
    case True{}:
      match all_slots_priced has_bad_slot is_zero is_rated is_negative:
        case False{} _ _ _ _:
          False{}
        case True{} True{} _ _ _:
          False{}
        case True{} False{} _ _ True{}:
          False{}
        case True{} False{} True{} False{} False{}:
          False{}
        case True{} False{} _ _ False{}:
          True{}

# --- 6. I11: v0 Pilot Provisional Gate ---

def v0_pilot_valid(is_v0_pilot: Bool, provisional: Bool) -> Bool:
  match is_v0_pilot provisional:
    case True{} False{}:
      False{}
    case _ _:
      True{}

# --- 7. I12: PairContrast Non-Contradiction ---

type SupportVerdict is Data:
  VerdictSupports{}
  VerdictInconclusive{}
  VerdictNoSupport{}

def pair_contrast_valid(a_dom_b: SupportVerdict, b_dom_a: SupportVerdict) -> Bool:
  match a_dom_b b_dom_a:
    case VerdictSupports{} VerdictSupports{}:
      False{}
    case _ _:
      True{}

# --- 8. I13: Privacy Whitelist Gate (C8) ---

def privacy_release_valid(contains_private_content: Bool, has_forbidden_key: Bool) -> Bool:
  match contains_private_content has_forbidden_key:
    case False{} False{}:
      True{}
    case _ _:
      False{}

# --- 9. Exact Pareto Strict Dominance (Spec v1.1 §10.2) ---

type Ord is Data:
  OrdLt{}
  OrdEq{}
  OrdGt{}

def nat_ord(a: Nat, b: Nat) -> Ord:
  match a b:
    case 0n 0n:
      OrdEq{}
    case 0n 1n+_:
      OrdLt{}
    case 1n+_ 0n:
      OrdGt{}
    case 1n+x 1n+y:
      nat_ord(x, y)

# Spec §10.2: C_a <= C_b && p_a >= p_b && (C_a < C_b || p_a > p_b).
def dominates_from_ord(cost_ord: Ord, p_ord: Ord) -> Bool:
  match cost_ord p_ord:
    case OrdLt{} OrdGt{}:
      True{}
    case OrdLt{} OrdEq{}:
      True{}
    case OrdEq{} OrdGt{}:
      True{}
    case _ _:
      False{}

def strictly_dominates(ca: Nat, pa: Nat, cb: Nat, pb: Nat) -> Bool:
  dominates_from_ord(nat_ord(ca, cb), nat_ord(pa, pb))
