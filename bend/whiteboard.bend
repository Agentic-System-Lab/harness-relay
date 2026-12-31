import Base

# Formal model of Harness Relay's Hierarchical Workflow Whiteboard (Blueprint Canvas):
# - Dual visual encoding (hollow outline = planned, solid fill = done, partial = in_progress, blocked = blocked)
# - Blueprint lock (resetting agreed design cleanly to hollow planned nodes)
# - Acyclic, depth-bounded hierarchical page tree & archive exclusion
# - Child-page progress rollup suggesting parent solidification
# - Revision diff classification (solidified, reopened, added, removed, changed, unchanged)
# - Anchored comment dispatch & resolution state machine
# - Project task-review gate for automatically solidifying linked nodes
# - Scope resolution (project chats share the project whiteboard; standalone chats keep their own)
#
# Mirrors `src/shared/whiteboard.ts` and `src/server/whiteboard.ts`.

type NodeStatus is Data:
  StatusPlanned{}
  StatusInProgress{}
  StatusDone{}
  StatusBlocked{}

type FillStyle is Data:
  FillHollow{}
  FillPartial{}
  FillSolid{}
  FillBlocked{}

type DiffKind is Data:
  DiffUnchanged{}
  DiffAdded{}
  DiffRemoved{}
  DiffSolidified{}
  DiffReopened{}
  DiffChanged{}

type CommentState is Data:
  CommentOpen{}
  CommentResolved{}

type TaskReviewMode is Data:
  ReviewAuto{}
  ReviewManual{}

type BoardScope is Data:
  ScopeProject{}
  ScopeConversation{}

# Maps each node status to its visual fill style.
# Planned nodes are ALWAYS hollow (outline-only transparent); done nodes are ALWAYS solid filled.
def node_fill_style(status: NodeStatus) -> FillStyle:
  match status:
    case StatusPlanned{}:
      FillHollow{}
    case StatusInProgress{}:
      FillPartial{}
    case StatusDone{}:
      FillSolid{}
    case StatusBlocked{}:
      FillBlocked{}

# Locking a blueprint with `reset_to_planned = True` resets every node to `StatusPlanned` (hollow).
def blueprint_lock_status(reset_to_planned: Bool, current: NodeStatus) -> NodeStatus:
  match reset_to_planned:
    case True{}:
      StatusPlanned{}
    case False{}:
      current

# Reparenting a whiteboard page is allowed iff it is not its own parent, not moved under a descendant,
# and does not exceed the maximum hierarchy nesting depth.
def page_reparent_allowed(is_self: Bool, is_descendant: Bool, exceeds_max_depth: Bool) -> Bool:
  match is_self is_descendant exceeds_max_depth:
    case False{} False{} False{}:
      True{}
    case _ _ _:
      False{}

# Archived pages are excluded from the active page tree and active progress totals.
def page_in_active_tree(archived: Bool) -> Bool:
  match archived:
    case True{}:
      False{}
    case False{}:
      True{}

# A parent node/group with a child page is suggested to turn solid iff the child page has at least one node,
# all child nodes are done, and the parent node itself is not already done.
def rollup_suggests_solid(has_children: Bool, all_children_done: Bool, parent_status: NodeStatus) -> Bool:
  match has_children all_children_done parent_status:
    case True{} True{} StatusDone{}:
      False{}
    case True{} True{} _:
      True{}
    case _ _ _:
      False{}

# Revision diff classification for one node between `from` and `to` snapshots.
def classify_node_diff(
  in_from: Bool,
  in_to: Bool,
  from_status: NodeStatus,
  to_status: NodeStatus,
  content_changed: Bool
) -> DiffKind:
  match in_from in_to:
    case False{} False{}:
      DiffUnchanged{}
    case False{} True{}:
      DiffAdded{}
    case True{} False{}:
      DiffRemoved{}
    case True{} True{}:
      match from_status to_status:
        case StatusDone{} StatusDone{}:
          match content_changed:
            case True{}:
              DiffChanged{}
            case False{}:
              DiffUnchanged{}
        case StatusDone{} _:
          DiffReopened{}
        case _ StatusDone{}:
          DiffSolidified{}
        case StatusPlanned{} StatusPlanned{}:
          match content_changed:
            case True{}:
              DiffChanged{}
            case False{}:
              DiffUnchanged{}
        case StatusInProgress{} StatusInProgress{}:
          match content_changed:
            case True{}:
              DiffChanged{}
            case False{}:
              DiffUnchanged{}
        case StatusBlocked{} StatusBlocked{}:
          match content_changed:
            case True{}:
              DiffChanged{}
            case False{}:
              DiffUnchanged{}
        case _ _:
          DiffChanged{}

# Only open comments may be batched and sent to agents for whiteboard revision.
def comment_dispatch_allowed(state: CommentState) -> Bool:
  match state:
    case CommentOpen{}:
      True{}
    case CommentResolved{}:
      False{}

# Automatic solidification of whiteboard nodes linked to a completed project task:
# - In `ReviewAuto` mode: non-done linked nodes solidify automatically on task completion.
# - In `ReviewManual` mode: linked nodes NEVER auto-solidify until the user approves the task (`user_approved = True`).
# - Already-done nodes are idempotent (`False`, no duplicate update).
def linked_node_auto_solidifies(review: TaskReviewMode, user_approved: Bool, current: NodeStatus) -> Bool:
  match review user_approved current:
    case _ _ StatusDone{}:
      False{}
    case ReviewAuto{} _ _:
      True{}
    case ReviewManual{} True{} _:
      True{}
    case ReviewManual{} False{} _:
      False{}

# Effective whiteboard scope for a conversation:
# Conversations belonging to a project share the project-level whiteboard; standalone chats own theirs.
def effective_whiteboard_scope(in_project: Bool) -> BoardScope:
  match in_project:
    case True{}:
      ScopeProject{}
    case False{}:
      ScopeConversation{}
