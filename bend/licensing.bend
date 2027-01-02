import Base

# Formal model of Harness Relay's Paddle Billing commercial licensing, Free/Pro quota enforcement,
# graceful downgrade, and Pro Perpetual desktop update eligibility (`src/shared/licensing.ts`,
# `src/server/licensing.ts`, `desktop/src/update.ts`).
#
# Invariants modeled & proved in `LAWS.bend` / `PROOF.bend`:
# 1. Fail-closed verification: absent token, invalid Ed25519 signature, device mismatch, or revoked
#    status ALWAYS evaluate to `TierFree{}`.
# 2. Pro Perpetual offline permanence: a valid non-revoked `PlanProPerpetual{}` token with
#    `build_le_updates_until = True{}` ALWAYS yields `TierPro{}` (`StatusActive{}`) regardless of wall clock.
# 3. Graceful downgrade on newer builds: a `PlanProPerpetual{}` token on a build newer than
#    `updatesUntil` (`build_le_updates_until = False{}`) degrades to `TierFree{}` (`StatusUpdatesExpired{}`).
# 4. Pro Monthly 14-day offline grace period: within lease (`now_le_expires = True{}`) stays `TierPro{}`
#    (`StatusGrace{}` when past `periodEndAt`), and degrades to `TierFree{}` (`StatusExpired{}`) past lease.
# 5. Single quota decision (`check_quota`): Pro always passes; unenforced always passes; in Free,
#    editing existing items (`is_new = False{}`) or editing/shrinking existing teams (`within_existing = True{}`)
#    is NEVER blocked (graceful degradation), while creating new projects/automations/meetings at cap
#    or growing teams past cap is ALWAYS refused.
# 6. Desktop updater guard (`desktop_update_covered`): a Pro Perpetual user with `updatesUntil` is
#    NEVER offered an automatic upgrade to a release past `updatesUntil`.

type LicPlan is Data:
  PlanFree{}
  PlanProMonthly{}
  PlanProPerpetual{}

type LicTier is Data:
  TierFree{}
  TierPro{}

type LicStatus is Data:
  StatusFree{}
  StatusActive{}
  StatusGrace{}
  StatusExpired{}
  StatusUpdatesExpired{}
  StatusRevoked{}
  StatusInvalid{}

type QuotaKind is Data:
  QuotaProject{}
  QuotaMembers{}
  QuotaAutomation{}
  QuotaMeeting{}

def is_pro_tier(t: LicTier) -> Bool:
  match t:
    case TierPro{}:
      True{}
    case TierFree{}:
      False{}

# Evaluates the effective tier for a stored license token (`evaluateLicense` in `src/shared/licensing.ts`).
def evaluate_license_tier(
  has_token: Bool,
  sig_valid: Bool,
  device_match: Bool,
  revoked: Bool,
  plan: LicPlan,
  now_le_expires: Bool,
  build_le_updates_until: Bool
) -> LicTier:
  match has_token sig_valid device_match revoked plan:
    case False{} _ _ _ _:
      TierFree{}
    case True{} False{} _ _ _:
      TierFree{}
    case True{} True{} False{} _ _:
      TierFree{}
    case True{} True{} True{} True{} _:
      TierFree{}
    case True{} True{} True{} False{} PlanFree{}:
      TierFree{}
    case True{} True{} True{} False{} PlanProMonthly{}:
      match now_le_expires:
        case True{}:
          TierPro{}
        case False{}:
          TierFree{}
    case True{} True{} True{} False{} PlanProPerpetual{}:
      match build_le_updates_until:
        case True{}:
          TierPro{}
        case False{}:
          TierFree{}

# Evaluates the detailed UI/API status (`evaluateLicense` in `src/shared/licensing.ts`).
def evaluate_license_status(
  has_token: Bool,
  sig_valid: Bool,
  device_match: Bool,
  revoked: Bool,
  plan: LicPlan,
  now_le_expires: Bool,
  now_gt_period_end: Bool,
  build_le_updates_until: Bool
) -> LicStatus:
  match has_token sig_valid device_match revoked plan:
    case False{} _ _ _ _:
      StatusFree{}
    case True{} False{} _ _ _:
      StatusInvalid{}
    case True{} True{} False{} _ _:
      StatusInvalid{}
    case True{} True{} True{} True{} _:
      StatusRevoked{}
    case True{} True{} True{} False{} PlanFree{}:
      StatusFree{}
    case True{} True{} True{} False{} PlanProMonthly{}:
      match now_le_expires now_gt_period_end:
        case True{} True{}:
          StatusGrace{}
        case True{} False{}:
          StatusActive{}
        case False{} _:
          StatusExpired{}
    case True{} True{} True{} False{} PlanProPerpetual{}:
      match build_le_updates_until:
        case True{}:
          StatusActive{}
        case False{}:
          StatusUpdatesExpired{}

# Single quota decision rule (`checkQuota` in `src/shared/licensing.ts`).
# `below_free_cap`: for projects/automations/meetings, `currentCount < FREE_CAP`; for members, `requestedCount <= 3`.
# `within_existing`: for members, `existingCount !== undefined && requestedCount <= existingCount`.
def check_quota(
  tier: LicTier,
  enforced: Bool,
  kind: QuotaKind,
  is_new: Bool,
  below_free_cap: Bool,
  within_existing: Bool
) -> Bool:
  match tier enforced:
    case TierPro{} _:
      True{}
    case TierFree{} False{}:
      True{}
    case TierFree{} True{}:
      match kind:
        case QuotaMembers{}:
          Bool.or(below_free_cap, within_existing)
        case QuotaProject{}:
          Bool.or(Bool.not(is_new), below_free_cap)
        case QuotaAutomation{}:
          Bool.or(Bool.not(is_new), below_free_cap)
        case QuotaMeeting{}:
          Bool.or(Bool.not(is_new), below_free_cap)

# Desktop updater eligibility guard (`isReleaseCoveredByLicense` in `src/shared/licensing.ts`, `desktop/src/update.ts`).
def desktop_update_covered(
  has_updates_until: Bool,
  release_le_updates_until: Bool
) -> Bool:
  match has_updates_until:
    case False{}:
      True{}
    case True{}:
      release_le_updates_until
