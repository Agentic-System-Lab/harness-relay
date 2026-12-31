import Base
import ./chat_clarify.bend as ChatClarify

# Formal model of Harness Relay's AI collaboration coaching & mindset progression
# (`src/shared/coaching.ts`):
#
# Invariants proved in LAWS.bend / PROOF.bend:
# 1. When coaching mode is off (`enabled == False`), Home coaching card, Focus coaching tip,
#    Brief Coach, and workflow nudges are ALL strictly off / None.
# 2. Shared pages (`is_share == True`) NEVER display coaching tips.
# 3. Focus coaching nudges NEVER appear while a team is running (`running == True`) or while any
#    item needs the user's decision/answer (`has_pending_need == True`), preserving the single-
#    attention-point design rule.
# 4. Lead Brief Coach is strictly subordinate to `design_clarify_allowed`: it NEVER activates on
#    scheduled runs, unattended runs, explicit skip, or at/above `MAX_DESIGN_CLARIFY_ROUNDS`.
# 5. The Home 4-stage milestone card automatically hides once all 4 stages are completed, when no
#    member is ready, or when dismissed; and `next_stage` is `StageNone` iff all 4 stages are done.
# 6. Workflow nudges follow strict deterministic priority (`try-folder` > `split-project` >
#    `save-memory` > `automate-repeat` > `try-branch`), never returning a dismissed nudge kind.

type StageId is Data:
  StageNone{}
  StageDelegate{}
  StageOrchestrate{}
  StageTrust{}
  StageCompound{}

type NudgeKind is Data:
  NudgeNone{}
  NudgeTryFolder{}
  NudgeSplitProject{}
  NudgeSaveMemory{}
  NudgeAutomateRepeat{}
  NudgeTryBranch{}

def evaluate_stage_delegate(has_attachments: Bool, has_file_changes: Bool, has_editable_chat: Bool) -> Bool:
  Bool.or(has_attachments, Bool.or(has_file_changes, has_editable_chat))

def evaluate_stage_orchestrate(has_multi_member: Bool, has_reviewed: Bool) -> Bool:
  Bool.or(has_multi_member, has_reviewed)

def evaluate_stage_trust(has_editable_chat: Bool, has_branched: Bool, has_side_followup: Bool) -> Bool:
  Bool.or(has_editable_chat, Bool.or(has_branched, has_side_followup))

def evaluate_stage_compound(has_memory: Bool, has_template: Bool, has_schedule: Bool, has_project: Bool) -> Bool:
  Bool.or(has_memory, Bool.or(has_template, Bool.or(has_schedule, has_project)))

def next_stage(delegate: Bool, orchestrate: Bool, trust: Bool, compound: Bool) -> StageId:
  match delegate orchestrate trust compound:
    case False{} _ _ _:
      StageDelegate{}
    case True{} False{} _ _:
      StageOrchestrate{}
    case True{} True{} False{} _:
      StageTrust{}
    case True{} True{} True{} False{}:
      StageCompound{}
    case True{} True{} True{} True{}:
      StageNone{}

def all_stages_done(delegate: Bool, orchestrate: Bool, trust: Bool, compound: Bool) -> Bool:
  Bool.and(delegate, Bool.and(orchestrate, Bool.and(trust, compound)))

def coaching_home_card_visible(enabled: Bool, has_ready_member: Bool, all_done: Bool, dismissed: Bool) -> Bool:
  match enabled has_ready_member all_done dismissed:
    case True{} True{} False{} False{}:
      True{}
    case _ _ _ _:
      False{}

def select_branch_nudge(dismissed_branch: Bool, elig_branch: Bool) -> NudgeKind:
  match dismissed_branch elig_branch:
    case False{} True{}:
      NudgeTryBranch{}
    case False{} False{}:
      NudgeNone{}
    case True{} _:
      NudgeNone{}

def select_automate_nudge(
  dismissed_automate: Bool,
  elig_automate: Bool,
  elig_branch: Bool,
  dismissed_branch: Bool
) -> NudgeKind:
  match dismissed_automate elig_automate:
    case False{} True{}:
      NudgeAutomateRepeat{}
    case False{} False{}:
      select_branch_nudge(dismissed_branch, elig_branch)
    case True{} _:
      select_branch_nudge(dismissed_branch, elig_branch)

def select_memory_nudge(
  dismissed_memory: Bool,
  elig_memory: Bool,
  elig_automate: Bool,
  dismissed_automate: Bool,
  elig_branch: Bool,
  dismissed_branch: Bool
) -> NudgeKind:
  match dismissed_memory elig_memory:
    case False{} True{}:
      NudgeSaveMemory{}
    case False{} False{}:
      select_automate_nudge(dismissed_automate, elig_automate, elig_branch, dismissed_branch)
    case True{} _:
      select_automate_nudge(dismissed_automate, elig_automate, elig_branch, dismissed_branch)

def select_project_nudge(
  dismissed_project: Bool,
  elig_project: Bool,
  elig_memory: Bool,
  dismissed_memory: Bool,
  elig_automate: Bool,
  dismissed_automate: Bool,
  elig_branch: Bool,
  dismissed_branch: Bool
) -> NudgeKind:
  match dismissed_project elig_project:
    case False{} True{}:
      NudgeSplitProject{}
    case False{} False{}:
      select_memory_nudge(dismissed_memory, elig_memory, elig_automate, dismissed_automate, elig_branch, dismissed_branch)
    case True{} _:
      select_memory_nudge(dismissed_memory, elig_memory, elig_automate, dismissed_automate, elig_branch, dismissed_branch)

def select_folder_nudge(
  dismissed_folder: Bool,
  elig_folder: Bool,
  elig_project: Bool,
  dismissed_project: Bool,
  elig_memory: Bool,
  dismissed_memory: Bool,
  elig_automate: Bool,
  dismissed_automate: Bool,
  elig_branch: Bool,
  dismissed_branch: Bool
) -> NudgeKind:
  match dismissed_folder elig_folder:
    case False{} True{}:
      NudgeTryFolder{}
    case False{} False{}:
      select_project_nudge(dismissed_project, elig_project, elig_memory, dismissed_memory, elig_automate, dismissed_automate, elig_branch, dismissed_branch)
    case True{} _:
      select_project_nudge(dismissed_project, elig_project, elig_memory, dismissed_memory, elig_automate, dismissed_automate, elig_branch, dismissed_branch)

def select_coaching_nudge(
  enabled: Bool,
  running: Bool,
  has_pending_need: Bool,
  elig_folder: Bool,
  dismissed_folder: Bool,
  elig_project: Bool,
  dismissed_project: Bool,
  elig_memory: Bool,
  dismissed_memory: Bool,
  elig_automate: Bool,
  dismissed_automate: Bool,
  elig_branch: Bool,
  dismissed_branch: Bool
) -> NudgeKind:
  match enabled running has_pending_need:
    case True{} False{} False{}:
      select_folder_nudge(
        dismissed_folder,
        elig_folder,
        elig_project,
        dismissed_project,
        elig_memory,
        dismissed_memory,
        elig_automate,
        dismissed_automate,
        elig_branch,
        dismissed_branch
      )
    case _ _ _:
      NudgeNone{}

def brief_coach_active(
  coaching_mode: Bool,
  allow_clarify: Bool,
  is_schedule: Bool,
  unattended: Bool,
  no_clarify: Bool,
  prior_rounds: ChatClarify.ClarifyRounds
) -> Bool:
  match coaching_mode allow_clarify:
    case True{} True{}:
      ChatClarify.design_clarify_allowed(is_schedule, unattended, no_clarify, prior_rounds)
    case _ _:
      False{}

def has_nudge(n: NudgeKind) -> Bool:
  match n:
    case NudgeNone{}:
      False{}
    case _:
      True{}

def is_nudge_folder(n: NudgeKind) -> Bool:
  match n:
    case NudgeTryFolder{}:
      True{}
    case _:
      False{}

def is_nudge_project(n: NudgeKind) -> Bool:
  match n:
    case NudgeSplitProject{}:
      True{}
    case _:
      False{}

def is_nudge_memory(n: NudgeKind) -> Bool:
  match n:
    case NudgeSaveMemory{}:
      True{}
    case _:
      False{}

def is_nudge_automate(n: NudgeKind) -> Bool:
  match n:
    case NudgeAutomateRepeat{}:
      True{}
    case _:
      False{}

def is_nudge_branch(n: NudgeKind) -> Bool:
  match n:
    case NudgeTryBranch{}:
      True{}
    case _:
      False{}

def focus_coaching_tip_visible(
  enabled: Bool,
  running: Bool,
  has_pending_need: Bool,
  is_share: Bool,
  nudge: NudgeKind
) -> Bool:
  match enabled running has_pending_need is_share:
    case True{} False{} False{} False{}:
      has_nudge(nudge)
    case _ _ _ _:
      False{}

# Guided first-run spotlight overlay (connecting the first member -> opening & sending the first chat).
type SpotlightRoute is Data:
  RouteHome{}
  RouteSettings{}
  RouteNew{}
  RouteOther{}

type SpotlightStep is Data:
  SpotlightNone{}
  SpotlightHomeAddMember{}
  SpotlightSettingsConnect{}
  SpotlightSettingsStartChat{}
  SpotlightHomeStartChat{}
  SpotlightNewChatAsk{}

def spotlight_step_for_route(has_ready_member: Bool, members_confirmed: Bool, route: SpotlightRoute) -> SpotlightStep:
  match has_ready_member members_confirmed route:
    case False{} _ RouteSettings{}:
      SpotlightSettingsConnect{}
    case False{} _ _:
      SpotlightHomeAddMember{}
    case True{} False{} RouteSettings{}:
      SpotlightSettingsConnect{}
    case True{} False{} RouteNew{}:
      SpotlightNewChatAsk{}
    case True{} False{} _:
      SpotlightHomeStartChat{}
    case True{} True{} RouteNew{}:
      SpotlightNewChatAsk{}
    case True{} True{} RouteSettings{}:
      SpotlightSettingsStartChat{}
    case True{} True{} _:
      SpotlightHomeStartChat{}

def first_run_spotlight_step(
  coaching_mode: Bool,
  first_run: Bool,
  providers_loaded: Bool,
  has_ready_member: Bool,
  members_confirmed: Bool,
  dismissed: Bool,
  modal_open: Bool,
  route: SpotlightRoute
) -> SpotlightStep:
  match coaching_mode first_run providers_loaded:
    case True{} True{} True{}:
      match dismissed modal_open:
        case False{} False{}:
          spotlight_step_for_route(has_ready_member, members_confirmed, route)
        case _ _:
          SpotlightNone{}
    case _ _ _:
      SpotlightNone{}
