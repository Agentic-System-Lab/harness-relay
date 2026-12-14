import Base

# Formal model of `bench-l0/1` -> `routing-profile/1` v1.2 compilation rules.
# Mirrors:
#   - src/routing/profileCompiler.ts (Lead Team Routing Design v1.2 §1.2–1.3.5)
#   - src/release/releaseBuilder.ts (`toL0Cost` projection)

# --- 1. L0 Cost Status Precedence (`toL0Cost`) ---

type L0CostStatus is Data:
  L0Rated{}
  L0Allocated{}
  L0Bounded{}
  L0Missing{}
  L0Conflict{}
  L0CapacityUnverified{}

def project_l0_cost_status(
  has_conflict: Bool,
  capacity_unverified: Bool,
  has_missing_or_null: Bool,
  has_bounded_with_upper: Bool,
  has_allocated: Bool
) -> L0CostStatus:
  match has_conflict capacity_unverified:
    case True{} _:
      L0Conflict{}
    case False{} True{}:
      L0CapacityUnverified{}
    case False{} False{}:
      match has_missing_or_null has_bounded_with_upper has_allocated:
        case True{} True{} _:
          L0Bounded{}
        case True{} False{} _:
          L0Missing{}
        case False{} _ True{}:
          L0Allocated{}
        case False{} _ False{}:
          L0Rated{}

def is_monetary_usable(s: L0CostStatus, budget_eligible: Bool) -> Bool:
  match s budget_eligible:
    case L0Rated{} True{}:
      True{}
    case L0Allocated{} True{}:
      True{}
    case _ _:
      False{}

# --- 2. Drift Status (Spec Appendix A 4-value enum) ---

type DriftStatus is Data:
  DriftSupportedRepro{}
  DriftDetected{}
  DriftInconclusive{}
  DriftUnverified{}

# --- 3. Cell Position Classification (`computeCellPos`: NA -> NC -> EX -> FC -> DM -> FP -> UN) ---

type RoutingPos is Data:
  PosNA{}
  PosNC{}
  PosEX{}
  PosFC{}
  PosDM{}
  PosFP{}
  PosUN{}

def compute_cell_pos_usable(
  monetary_usable: Bool,
  drift: DriftStatus,
  analysis_invalid: Bool,
  confirmed_frontier: Bool,
  supported_dominated: Bool,
  point_frontier: Bool
) -> RoutingPos:
  match monetary_usable:
    case False{}:
      PosNC{}
    case True{}:
      match drift analysis_invalid:
        case DriftDetected{} _:
          PosEX{}
        case _ True{}:
          PosEX{}
        case _ False{}:
          match confirmed_frontier supported_dominated point_frontier:
            case True{} _ _:
              PosFC{}
            case False{} True{} _:
              PosDM{}
            case False{} False{} True{}:
              PosFP{}
            case False{} False{} False{}:
              PosUN{}

def compute_cell_pos(
  has_p: Bool,
  ref_status: L0CostStatus,
  budget_eligible: Bool,
  drift: DriftStatus,
  analysis_invalid: Bool,
  confirmed_frontier: Bool,
  supported_dominated: Bool,
  point_frontier: Bool
) -> RoutingPos:
  match has_p:
    case False{}:
      PosNA{}
    case True{}:
      compute_cell_pos_usable(
        is_monetary_usable(ref_status, budget_eligible),
        drift,
        analysis_invalid,
        confirmed_frontier,
        supported_dominated,
        point_frontier
      )

# --- 4. Trust Tier Classification (`computeCellTrust`: T0 -> T3 -> T1 -> T2) ---

type TrustTier is Data:
  TierT0{}
  TierT1{}
  TierT2{}
  TierT3{}

def compute_cell_trust(
  drift: DriftStatus,
  analysis_invalid: Bool,
  viol_ge_5pct: Bool,
  past_due: Bool,
  any_unpinned: Bool,
  suite_amended: Bool,
  cross_batch: Bool,
  header_confirmatory: Bool,
  any_provisional: Bool
) -> TrustTier:
  match drift analysis_invalid viol_ge_5pct:
    case DriftDetected{} _ _:
      TierT0{}
    case _ True{} _:
      TierT0{}
    case _ _ True{}:
      TierT0{}
    case DriftInconclusive{} False{} False{}:
      TierT3{}
    case _ False{} False{}:
      match past_due any_unpinned suite_amended cross_batch:
        case True{} _ _ _:
          TierT3{}
        case _ True{} _ _:
          TierT3{}
        case _ _ True{} _:
          TierT3{}
        case _ _ _ True{}:
          TierT3{}
        case False{} False{} False{} False{}:
          match header_confirmatory any_provisional:
            case True{} False{}:
              TierT1{}
            case _ _:
              TierT2{}

# --- 5. v1.2 §1.3.5 L0 Flag Mapping (unknown/provisional flags never invalidate cell) ---

type RawL0FlagKind is Data:
  FlagKnownStandard{}
  FlagKnownProvisionalReason{}
  FlagUnrecognized{}

type MappedFlagEffect is Data:
  EffectKeepDirect{}
  EffectAddProvisionalKnown{}
  EffectAddProvisionalUnknownWarn{}

def map_l0_flag_kind(k: RawL0FlagKind) -> MappedFlagEffect:
  match k:
    case FlagKnownStandard{}:
      EffectKeepDirect{}
    case FlagKnownProvisionalReason{}:
      EffectAddProvisionalKnown{}
    case FlagUnrecognized{}:
      EffectAddProvisionalUnknownWarn{}

def flag_effect_sets_provisional(e: MappedFlagEffect) -> Bool:
  match e:
    case EffectKeepDirect{}:
      False{}
    case EffectAddProvisionalKnown{}:
      True{}
    case EffectAddProvisionalUnknownWarn{}:
      True{}
