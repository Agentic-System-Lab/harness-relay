import Base

# Formal model of pausing an added member (`src/shared/memberPause.ts`, `SettingsStore.isProviderPaused`,
# `ProviderService`, `plannerContext`, `Orchestrator`, `app.ts`):
# - New team dispatch (`member_can_join_new_team`): a paused member is never dispatched into a new team,
#   auto-team plan, template fit, or first-lead adoption, even while installed and signed in.
# - Existing team discussion (`member_can_speak`, `lead_can_run`): a paused member (or paused lead)
#   never takes a turn in discussions, handoffs, retries, side follow-ups, make-up turns, or lead runs.
# - Team assignment (`member_can_be_assigned`): newly adding or switching a member onto a paused
#   provider is refused; keeping an existing team member on its current paused provider while editing
#   unrelated team settings is allowed (it remains paused from speaking).
# - Overview visibility (`member_stays_in_overview`, `member_overview_state`): a paused member remains
#   visible in Settings -> Members -> Available members with a paused state so the user can resume it
#   without signing out or removing it.

type MemberOverviewState is Data:
  OverviewReady{}
  OverviewPaused{}
  OverviewNotReady{}

# Whether a member may be dispatched into a new team or adopted as first lead.
def member_can_join_new_team(installed: Bool, too_old: Bool, usable: Bool, paused: Bool) -> Bool:
  Bool.and(installed, Bool.and(Bool.not(too_old), Bool.and(usable, Bool.not(paused))))

# Whether a member may take a turn in an existing team discussion.
def member_can_speak(paused: Bool) -> Bool:
  Bool.not(paused)

# Whether the configured lead member may run a lead operation.
def lead_can_run(available: Bool, paused: Bool) -> Bool:
  Bool.and(available, Bool.not(paused))

# Whether a team edit/creation may assign an agent to this provider.
def member_can_be_assigned(paused: Bool, already_on_same_provider: Bool) -> Bool:
  Bool.or(Bool.not(paused), already_on_same_provider)

# Whether a member remains listed in Settings -> Members -> Available members.
def member_stays_in_overview(ready: Bool, paused: Bool) -> Bool:
  Bool.or(ready, paused)

def active_overview_state(installed: Bool, too_old: Bool, usable: Bool) -> MemberOverviewState:
  match installed too_old usable:
    case True{} False{} True{}:
      OverviewReady{}
    case _ _ _:
      OverviewNotReady{}

# Status bucket shown in Settings -> Members -> Available members.
def member_overview_state(installed: Bool, too_old: Bool, usable: Bool, paused: Bool) -> MemberOverviewState:
  match paused:
    case True{}:
      OverviewPaused{}
    case False{}:
      active_overview_state(installed, too_old, usable)
