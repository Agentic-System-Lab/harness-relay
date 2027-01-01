import Base

# Formal model of the 2.5D Isometric Virtual Office (`src/shared/virtualOffice.ts`, `GET /api/office`):
# - Hierarchical subset containment (`room_in_scope`): every room visible in any Project, Group,
#   or Conversation scope is strictly contained in the Unified HQ (`ScopeAll`) space; Project
#   scopes never leak non-project rooms; Group scopes never leak project rooms; Conversation
#   scopes contain only the matching conversation room.
# - Filter monotonicity (`room_visible_after_filter`): status filtering (`FilterWorking`,
#   `FilterNeedsUser`) never introduces a room outside `FilterAll`, and `FilterNeedsUser` matches
#   only rooms in `StateNeedsUser`.
# - Room state urgency precedence (`room_state_of`): pending user attention always wins over
#   running/error/done/idle, and running always wins over error/done/idle when no attention pends.
# - Break Lounge scope rule (`lounge_shown`): shown only in Unified HQ (`ScopeAll`) with `FilterAll`.

type OfficeScopeKind is Data:
  ScopeAll{}
  ScopeMacroProjects{}
  ScopeMacroGroups{}
  ScopeMacroStandalone{}
  ScopeProject{}
  ScopeGroup{}
  ScopeConversation{}

type OfficeFilterKind is Data:
  FilterAll{}
  FilterWorking{}
  FilterNeedsUser{}

type OfficeRoomState is Data:
  StateNeedsUser{}
  StateWorking{}
  StateError{}
  StateDone{}
  StateIdle{}

type LastStatusKind is Data:
  LastNone{}
  LastDone{}
  LastError{}

# Room state urgency resolution (`computeRoomState` in `src/shared/virtualOffice.ts`).
def non_attention_room_state(running: Bool, last_status: LastStatusKind) -> OfficeRoomState:
  match running:
    case True{}:
      StateWorking{}
    case False{}:
      match last_status:
        case LastError{}:
          StateError{}
        case LastDone{}:
          StateDone{}
        case LastNone{}:
          StateIdle{}

def room_state_of(has_attention: Bool, running: Bool, last_status: LastStatusKind) -> OfficeRoomState:
  match has_attention:
    case True{}:
      StateNeedsUser{}
    case False{}:
      non_attention_room_state(running, last_status)

# Whether a room belongs to the selected scope (`sliceOfficeWorld` in `src/shared/virtualOffice.ts`).
# - `in_project`: the room's group is a project (`group.task != undefined`)
# - `in_group`: the room's group is a valid plain group (`group.task == undefined`)
# - `matches_group`: the room's `groupId` equals the target scope's `groupId`
# - `matches_conv`: the room's `id` equals the target scope's `convId`
def room_in_scope(
  scope: OfficeScopeKind,
  in_project: Bool,
  in_group: Bool,
  matches_group: Bool,
  matches_conv: Bool,
) -> Bool:
  match scope:
    case ScopeAll{}:
      True{}
    case ScopeMacroProjects{}:
      in_project
    case ScopeMacroGroups{}:
      Bool.and(Bool.not(in_project), in_group)
    case ScopeMacroStandalone{}:
      Bool.and(Bool.not(in_project), Bool.not(in_group))
    case ScopeProject{}:
      Bool.and(in_project, matches_group)
    case ScopeGroup{}:
      Bool.and(Bool.and(Bool.not(in_project), in_group), matches_group)
    case ScopeConversation{}:
      matches_conv

def room_matches_filter(filter: OfficeFilterKind, running: Bool, state: OfficeRoomState) -> Bool:
  match filter:
    case FilterAll{}:
      True{}
    case FilterWorking{}:
      match state:
        case StateWorking{}:
          True{}
        case StateNeedsUser{}:
          running
        case StateError{}:
          running
        case StateDone{}:
          running
        case StateIdle{}:
          running
    case FilterNeedsUser{}:
      match state:
        case StateNeedsUser{}:
          True{}
        case StateWorking{}:
          False{}
        case StateError{}:
          False{}
        case StateDone{}:
          False{}
        case StateIdle{}:
          False{}

# Whether a room is visible after applying both scope and filter (`sliceOfficeWorld`).
def room_visible(
  scope: OfficeScopeKind,
  filter: OfficeFilterKind,
  in_project: Bool,
  in_group: Bool,
  matches_group: Bool,
  matches_conv: Bool,
  running: Bool,
  state: OfficeRoomState,
) -> Bool:
  match scope:
    case ScopeConversation{}:
      matches_conv
    case ScopeAll{}:
      room_matches_filter(filter, running, state)
    case ScopeMacroProjects{}:
      Bool.and(in_project, room_matches_filter(filter, running, state))
    case ScopeMacroGroups{}:
      Bool.and(Bool.and(Bool.not(in_project), in_group), room_matches_filter(filter, running, state))
    case ScopeMacroStandalone{}:
      Bool.and(Bool.and(Bool.not(in_project), Bool.not(in_group)), room_matches_filter(filter, running, state))
    case ScopeProject{}:
      Bool.and(Bool.and(in_project, matches_group), room_matches_filter(filter, running, state))
    case ScopeGroup{}:
      Bool.and(Bool.and(Bool.and(Bool.not(in_project), in_group), matches_group), room_matches_filter(filter, running, state))

# Whether the campus Break Lounge is displayed (`showLounge` in `sliceOfficeWorld`).
def lounge_shown(scope: OfficeScopeKind, filter: OfficeFilterKind) -> Bool:
  match scope:
    case ScopeAll{}:
      match filter:
        case FilterAll{}:
          True{}
        case FilterWorking{}:
          False{}
        case FilterNeedsUser{}:
          False{}
    case ScopeMacroProjects{}:
      False{}
    case ScopeMacroGroups{}:
      False{}
    case ScopeMacroStandalone{}:
      False{}
    case ScopeProject{}:
      False{}
    case ScopeGroup{}:
      False{}
    case ScopeConversation{}:
      False{}

# Whether an unresolved failed reply in the current round surfaces as `needs-user` (`reply-error`)
# across both Notification Inbox (`buildAttention`) and Virtual Office (`Orchestrator.virtualOffice` / `buildLiveConversationRoom`).
# `last_silent` (whether the single latest agent message was silent) must NOT suppress a current-round failed reply
# from another agent in the same round.
def reply_error_needs_user(
  running: Bool,
  has_other_need: Bool,
  round_has_failed_reply: Bool,
  last_silent: Bool,
) -> Bool:
  Bool.and(Bool.not(running), Bool.and(Bool.not(has_other_need), round_has_failed_reply))
