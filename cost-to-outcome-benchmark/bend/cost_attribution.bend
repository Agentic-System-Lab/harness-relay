import Base

# Formal model of Cost-to-Outcome Benchmark cost attribution, budget guard policy,
# and RB3/RB4/CI-5 telemetry completeness invariants.
# Mirrors:
#   - src/cost/costEngine.ts (Spec v1.1 §8.1–8.8, §14 Ruling 4, CI-1..CI-6)
#   - src/suite/telemetryVerify.ts (RB1–RB4 & CI-5)

# --- 1. Ruling 4: Track Guard Mode Policy ---

type Track is Data:
  TrackP{}
  TrackH{}
  TrackT{}

type GuardMode is Data:
  GuardPostHoc{}
  GuardHard{}

# Spec v1.1 §14 Ruling 4: Track P is ALWAYS posthoc; Track H supports verifiable hard cap.
def guard_mode_for_track(t: Track) -> GuardMode:
  match t:
    case TrackP{}:
      GuardPostHoc{}
    case TrackH{}:
      GuardHard{}
    case TrackT{}:
      GuardPostHoc{}

# --- 2. Budget Guard Interval Evaluation (Spec §8.8) ---

type GuardVerdict is Data:
  GuardExceeded{}
  GuardWithin{}
  GuardUnknown{}

# Interval-safe cold-cost budget guard (`computeExecutionCostRecord()`).
# When uncalibrated, conflicted, or [low, high] straddles cap -> GuardUnknown.
def evaluate_budget_guard(
  calibrated: Bool,
  has_conflict: Bool,
  has_low: Bool,
  low_gt_cap: Bool,
  has_high: Bool,
  high_le_cap: Bool
) -> GuardVerdict:
  match calibrated has_conflict:
    case False{} _:
      GuardUnknown{}
    case True{} True{}:
      GuardUnknown{}
    case True{} False{}:
      match has_low low_gt_cap has_high high_le_cap:
        case True{} True{} _ _:
          GuardExceeded{}
        case _ _ True{} True{}:
          GuardWithin{}
        case _ _ _ _:
          GuardUnknown{}

# --- 3. Price Case Cost Status Resolution (Spec §8.1, §8.3) ---

type AccountClass is Data:
  AcctApiKey{}
  AcctCredits{}
  AcctSubscription{}
  AcctLocal{}

type CostStatus is Data:
  StatusRated{}
  StatusAllocated{}
  StatusBounded{}
  StatusMissing{}
  StatusConflict{}

type CapacityStatus is Data:
  CapVerified{}
  CapUnverified{}
  CapNotApplicable{}

# Resolves `cost_ref.status` for a price case (`computeExecutionCostRecord()`).
def price_case_cost_status(
  has_conflict: Bool,
  acct: AccountClass,
  api_status: CostStatus,
  api_has_value: Bool,
  sub_capacity_verified: Bool
) -> CostStatus:
  match has_conflict:
    case True{}:
      StatusConflict{}
    case False{}:
      match acct:
        case AcctApiKey{}:
          api_status
        case AcctCredits{}:
          api_status
        case AcctSubscription{}:
          match sub_capacity_verified:
            case True{}:
              StatusAllocated{}
            case False{}:
              StatusMissing{}
        case AcctLocal{}:
          match api_status api_has_value:
            case StatusRated{} True{}:
              StatusRated{}
            case _ _:
              StatusMissing{}

def price_case_capacity_status(
  has_conflict: Bool,
  acct: AccountClass,
  sub_capacity_verified: Bool
) -> CapacityStatus:
  match has_conflict acct sub_capacity_verified:
    case True{} AcctSubscription{} _:
      CapUnverified{}
    case False{} AcctSubscription{} True{}:
      CapVerified{}
    case False{} AcctSubscription{} False{}:
      CapUnverified{}
    case _ AcctApiKey{} _:
      CapNotApplicable{}
    case _ AcctCredits{} _:
      CapNotApplicable{}
    case _ AcctLocal{} _:
      CapNotApplicable{}

# --- 4. RB4 / CI-5 Telemetry Completeness Status ---

type CompletenessStatus is Data:
  CompComplete{}
  CompPartial{}
  CompUnverifiableIncomplete{}
  CompMissing{}

def completeness_is_complete(s: CompletenessStatus) -> Bool:
  match s:
    case CompComplete{}:
      True{}
    case CompPartial{}:
      False{}
    case CompUnverifiableIncomplete{}:
      False{}
    case CompMissing{}:
      False{}

# Mirrors `extractRelayTelemetry()` RB4 / CI-5 completeness decision tree.
def evaluate_rb4_completeness(
  any_explicit_incomplete: Bool,
  gateway_covers_all: Bool,
  any_usage_present: Bool,
  all_entries_complete: Bool,
  has_fallback_events: Bool
) -> CompletenessStatus:
  match any_explicit_incomplete:
    case True{}:
      match gateway_covers_all any_usage_present:
        case True{} _:
          CompComplete{}
        case False{} True{}:
          CompPartial{}
        case False{} False{}:
          CompUnverifiableIncomplete{}
    case False{}:
      match gateway_covers_all any_usage_present all_entries_complete has_fallback_events:
        case _ True{} True{} _:
          CompComplete{}
        case _ True{} False{} _:
          CompPartial{}
        case True{} False{} _ _:
          CompComplete{}
        case False{} False{} _ True{}:
          CompComplete{}
        case False{} False{} _ False{}:
          CompMissing{}

# --- 5. RB3 / CI-5 Pre-Reset Attempt Spend Monotonicity ---

def nat_add(a: Nat, b: Nat) -> Nat:
  match a:
    case 0n:
      b
    case 1n+k:
      1n+nat_add(k, b)

def nat_le(a: Nat, b: Nat) -> Bool:
  match a b:
    case 0n _:
      True{}
    case 1n+_ 0n:
      False{}
    case 1n+x 1n+y:
      nat_le(x, y)

# Total execution spend across pre-reset failed attempts + terminal attempt.
def total_attempt_spend(prior_attempts_spend: Nat, terminal_spend: Nat) -> Nat:
  nat_add(prior_attempts_spend, terminal_spend)
