import Base

# Formal model of Harness Relay upstream RB3/RB4 turn telemetry and benchmark routing-profile
# activation, live freshness trust recomputation, and guarded replacement safety gates.
# Mirrors:
#   - src/shared/turnTelemetry.ts (RB3/RB4 / CI-5)
#   - src/shared/routingProfile.ts (Lead Team Routing Design v1.2 §3.3–3.5)

# --- 1. RB4 / CI-5: Turn-level usageComplete monotonicity ---

type AttemptOutcome is Data:
  AttOk{}
  AttError{}
  AttAborted{}

type OptBool is Data:
  OptNone{}
  OptTrue{}
  OptFalse{}

# Whether a single attempt's usage is complete (`mergeTurnUsageComplete()`):
# - `AttOk`: complete unless explicitly `OptFalse` (omitted `OptNone` defaults to complete)
# - `AttError` / `AttAborted`: complete ONLY when explicitly `OptTrue` (`OptNone` and `OptFalse` are incomplete)
def attempt_is_complete(outcome: AttemptOutcome, reported_complete: OptBool) -> Bool:
  match outcome reported_complete:
    case AttOk{} OptNone{}:
      True{}
    case AttOk{} OptTrue{}:
      True{}
    case AttOk{} OptFalse{}:
      False{}
    case AttError{} OptTrue{}:
      True{}
    case AttError{} OptNone{}:
      False{}
    case AttError{} OptFalse{}:
      False{}
    case AttAborted{} OptTrue{}:
      True{}
    case AttAborted{} OptNone{}:
      False{}
    case AttAborted{} OptFalse{}:
      False{}

# Fold step combining earlier attempts' completeness with a new attempt.
def combine_turn_complete(prev_all_complete: Bool, outcome: AttemptOutcome, reported_complete: OptBool) -> Bool:
  match prev_all_complete:
    case False{}:
      False{}
    case True{}:
      attempt_is_complete(outcome, reported_complete)

# --- 2. Benchmark Routing Mode Activation (E6 fail-closed) ---

type RoutingMode is Data:
  ModeOff{}
  ModeAdvisory{}
  ModeGuarded{}
  ModeAuto{}

def effective_routing_mode(
  requested: RoutingMode,
  has_profile: Bool,
  expired: Bool,
  digest_fits: Bool
) -> RoutingMode:
  match requested:
    case ModeOff{}:
      ModeOff{}
    case ModeAdvisory{}:
      match has_profile expired digest_fits:
        case True{} False{} True{}:
          ModeAdvisory{}
        case _ _ _:
          ModeOff{}
    case ModeGuarded{}:
      match has_profile expired digest_fits:
        case True{} False{} True{}:
          ModeGuarded{}
        case _ _ _:
          ModeOff{}
    case ModeAuto{}:
      match has_profile expired digest_fits:
        case True{} False{} True{}:
          ModeAuto{}
        case _ _ _:
          ModeOff{}

# --- 3. Live Cell Freshness & Trust Recomputation (`recomputeCellTrust`) ---

type TrustTier is Data:
  TierT0{}
  TierT1{}
  TierT2{}
  TierT3{}
  TierT4{}

def is_high_trust(tr: TrustTier) -> Bool:
  match tr:
    case TierT1{}:
      True{}
    case _:
      False{}

def recompute_cell_trust(
  base_trust: TrustTier,
  drift_detected: Bool,
  analysis_invalid: Bool,
  past_due: Bool,
  drift_inconclusive: Bool,
  has_weak_flag: Bool,
  header_confirmatory: Bool,
  has_provisional: Bool
) -> TrustTier:
  match base_trust:
    case TierT4{}:
      TierT4{}
    case TierT0{}:
      TierT0{}
    case TierT3{}:
      match drift_detected analysis_invalid:
        case True{} _:
          TierT0{}
        case False{} True{}:
          TierT0{}
        case False{} False{}:
          TierT3{}
    case TierT2{}:
      match drift_detected analysis_invalid:
        case True{} _:
          TierT0{}
        case False{} True{}:
          TierT0{}
        case False{} False{}:
          match past_due drift_inconclusive has_weak_flag:
            case True{} _ _:
              TierT3{}
            case False{} True{} _:
              TierT3{}
            case False{} False{} True{}:
              TierT3{}
            case False{} False{} False{}:
              TierT2{}
    case TierT1{}:
      match drift_detected analysis_invalid:
        case True{} _:
          TierT0{}
        case False{} True{}:
          TierT0{}
        case False{} False{}:
          match past_due drift_inconclusive has_weak_flag:
            case True{} _ _:
              TierT3{}
            case False{} True{} _:
              TierT3{}
            case False{} False{} True{}:
              TierT3{}
            case False{} False{} False{}:
              match header_confirmatory has_provisional:
                case True{} False{}:
                  TierT1{}
                case _ _:
                  TierT2{}

# --- 4. Guarded Mode Replacement Gate (`mayGuardedReplace`) ---

type GuardReplaceAction is Data:
  GuardNone{}
  GuardT0{}
  GuardDM{}

def may_guarded_replace(
  mode: RoutingMode,
  is_private_endpoint: Bool,
  is_t0: Bool,
  is_dm_t1: Bool,
  replacement_available: Bool,
  preserves_perm_cap: Bool
) -> GuardReplaceAction:
  match mode:
    case ModeOff{}:
      GuardNone{}
    case ModeAdvisory{}:
      GuardNone{}
    case ModeAuto{}:
      GuardNone{}
    case ModeGuarded{}:
      match is_private_endpoint:
        case True{}:
          GuardNone{}
        case False{}:
          match is_t0 is_dm_t1 replacement_available preserves_perm_cap:
            case True{} _ True{} True{}:
              GuardT0{}
            case False{} True{} True{} True{}:
              GuardDM{}
            case _ _ _ _:
              GuardNone{}
