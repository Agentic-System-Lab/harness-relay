import Base

# Formal model of Harness Relay's Experience Distillation (Skill Dreaming)
# (`src/shared/experience.ts`):
#
# Invariants proved in LAWS.bend / PROOF.bend:
# 1. Creating a new distilled skill (`OpCreate`) NEVER auto-applies: when both the multi-episode
#    evidence gate and shadow false-trigger gate pass, it ALWAYS returns `DecPropose` (waiting for
#    user confirmation in Notifications -> Needs attention); otherwise it returns `DecBlock`.
# 2. Refining an active distilled skill (`OpRefine`) ALWAYS blocks when the shadow false-trigger
#    gate fails (`shadow_passed == False`).
# 3. Refining a user-edited distilled skill (`user_edited == True`) NEVER auto-applies, even when
#    `auto_apply_refines == True` and `shadow_passed == True`: it ALWAYS returns `DecPropose`.
# 4. Refining an unedited active distilled skill (`user_edited == False`) with `shadow_passed == True`
#    and `auto_apply_refines == True` returns `DecAutoApply` (applied with a version snapshot for
#    one-click rollback); when `auto_apply_refines == False`, it returns `DecPropose`.
# 5. Retiring an active distilled skill (`OpRetire`) ALWAYS returns `DecPropose` (never silently
#    archives a skill without user confirmation).
# 6. Project-scoped distilled skills (`ScopeProject`) match ONLY conversations whose canonical working
#    directory matches (`cwd_matches == True`), preventing cross-project leakage; global skills match
#    every conversation.
# 7. External CLI history (`outsideHistory`) is NEVER read unless both Experience Distillation and the
#    user's `outside` switch are enabled.
# 8. Newly activated distilled skills ALWAYS register as `on-demand` (never `always-on`).
# 9. Dreaming pass busy reporting (`DistillPassPhase`): `Orchestrator.busy()` counts a pass ONLY while
#    the lead agent is actively asked (`PhaseAskingLead`), NEVER while idle (`PhaseIdle`) or while a
#    background pass is only reading chats and outside sessions (`PhaseReading`, which often stops
#    before asking anything). Both `PhaseReading` and `PhaseAskingLead` still block overlapping passes
#    and CLI installs (`distill_phase_blocks_overlap`), so `busy => overlap_blocked` holds always.

type DistillOp is Data:
  OpCreate{}
  OpRefine{}
  OpRetire{}

type DistillDecision is Data:
  DecBlock{}
  DecPropose{}
  DecAutoApply{}

type ExperienceScope is Data:
  ScopeGlobal{}
  ScopeProject{}

def distill_action_decision(
  op: DistillOp,
  has_min_evidence: Bool,
  shadow_passed: Bool,
  user_edited: Bool,
  auto_apply_refines: Bool
) -> DistillDecision:
  match op has_min_evidence shadow_passed user_edited auto_apply_refines:
    case OpCreate{} True{} True{} _ _:
      DecPropose{}
    case OpCreate{} _ _ _ _:
      DecBlock{}
    case OpRefine{} _ False{} _ _:
      DecBlock{}
    case OpRefine{} _ True{} True{} _:
      DecPropose{}
    case OpRefine{} _ True{} False{} True{}:
      DecAutoApply{}
    case OpRefine{} _ True{} False{} False{}:
      DecPropose{}
    case OpRetire{} _ _ _ _:
      DecPropose{}

def distilled_scope_matches(scope: ExperienceScope, cwd_matches: Bool) -> Bool:
  match scope cwd_matches:
    case ScopeGlobal{} _:
      True{}
    case ScopeProject{} True{}:
      True{}
    case ScopeProject{} False{}:
      False{}

def distill_outside_allowed(enabled: Bool, outside_enabled: Bool) -> Bool:
  Bool.and(enabled, outside_enabled)

def distilled_skill_on_demand_on_activate(is_distilled: Bool) -> Bool:
  match is_distilled:
    case True{}:
      True{}
    case False{}:
      False{}

type DistillPassPhase is Data:
  PhaseIdle{}
  PhaseReading{}
  PhaseAskingLead{}

def distill_phase_counts_busy(phase: DistillPassPhase) -> Bool:
  match phase:
    case PhaseIdle{}:
      False{}
    case PhaseReading{}:
      False{}
    case PhaseAskingLead{}:
      True{}

def distill_phase_blocks_overlap(phase: DistillPassPhase) -> Bool:
  match phase:
    case PhaseIdle{}:
      False{}
    case PhaseReading{}:
      True{}
    case PhaseAskingLead{}:
      True{}
