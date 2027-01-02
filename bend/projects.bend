import Base
import ./permissions.bend as P

# Formal model of Harness Relay Projects / Task Groups (`claude/awesome-fermi-s0qm50`).
# Mirrors src/server/taskGroups.ts, src/server/projectFolders.ts, src/server/grouping.ts,
# src/server/store.ts, and src/server/orchestrator.ts project operations.

type GroupKind is Data:
  NoGroup{}
  PlainGroup{}
  ProjectGroup{}

def is_project(g: GroupKind) -> Bool:
  match g:
    case ProjectGroup{}:
      True{}
    case PlainGroup{}:
      False{}
    case NoGroup{}:
      False{}

# Once a project task leaves its project, its lead-written opening alone must
# not force the separate workspace used for an exploration.
type OpeningSource is Data:
  OrdinaryOpening{}
  ProjectOpening{}
  ExplorationOpening{}
  ProactiveOpening{}

def forces_exploration_worktree(source: OpeningSource) -> Bool:
  match source:
    case OrdinaryOpening{}:
      False{}
    case ProjectOpening{}:
      False{}
    case ExplorationOpening{}:
      True{}
    case ProactiveOpening{}:
      True{}

# Whether moving a conversation family from `from_g` to `to_g` crosses a project boundary.
# Mirrors `changesTask()` in src/server/taskGroups.ts.
def changes_task(from_g: GroupKind, to_g: GroupKind, same_id: Bool) -> Bool:
  match from_g to_g same_id:
    case _ _ True{}:
      False{}
    case ProjectGroup{} _ False{}:
      True{}
    case _ ProjectGroup{} False{}:
      True{}
    case _ _ False{}:
      False{}

# Server gate for `PUT /api/conversations/:id/group`.
def can_move_group(from_g: GroupKind, to_g: GroupKind, same_id: Bool, confirm_task: Bool, family_running_into_root: Bool) -> Bool:
  match confirm_task family_running_into_root:
    case _ True{}:
      False{}
    case True{} False{}:
      True{}
    case False{} False{}:
      Bool.not(changes_task(from_g, to_g, same_id))

# Lead auto-sorter (`AutoGrouper` + `Store.sortIntoGroup`) NEVER places a chat into a project.
def can_auto_sort(target: GroupKind) -> Bool:
  match target:
    case ProjectGroup{}:
      False{}
    case PlainGroup{}:
      True{}
    case NoGroup{}:
      True{}

# Reorganize (`checkReorganize` + `decideOrganize`) NEVER moves into/out of a project
# AND NEVER renames a project.
def can_reorganize_move(from_g: GroupKind, to_g: GroupKind) -> Bool:
  match from_g to_g:
    case ProjectGroup{} _:
      False{}
    case _ ProjectGroup{}:
      False{}
    case _ _:
      True{}

def can_reorganize_rename(target: GroupKind) -> Bool:
  match target:
    case ProjectGroup{}:
      False{}
    case PlainGroup{}:
      True{}
    case NoGroup{}:
      False{}

# The batch owns its initial chat ids; a retry only delivers a missing opening in the same project.
def needs_plan_opening(in_project: Bool, received: Bool) -> Bool:
  Bool.and(in_project, Bool.not(received))

# A proposed adjustment changes its target only when chosen by the user in the
# current proposal and all selected targets still match the reviewed snapshot.
def applies_adjustment(current_version: Bool, selected: Bool, targets_current: Bool) -> Bool:
  match current_version selected:
    case False{} _:
      False{}
    case True{} False{}:
      False{}
    case True{} True{}:
      targets_current

# Whether an ongoing project's adjustment plan surfaces in For me to handle and notifies
# (`suggestedAdjustments()` in src/shared/notify.ts): only when proposed, non-empty, and
# not a retry of already-accepted openings (`retryIds`).
type AdjustmentState is Data:
  AdjNone{}
  AdjPlanning{}
  AdjProposed{}
  AdjApplying{}
  AdjFailed{}

def surfaces_adjustment(state: AdjustmentState, has_items: Bool, is_retry: Bool) -> Bool:
  match state has_items is_retry:
    case AdjProposed{} True{} False{}:
      True{}
    case _ _ _:
      False{}

# Mirrors `quiescenceHasSignal()` in src/server/projectAdjustments.ts:
# a quiet project produces a stall/coordination signal ONLY when a blocked card exists, an open
# unanswered `expect-reply` wait exists, or execution threads have exchanged named cross-thread
# messages while a `doing` card remains. A lone idle `doing` card with no block, reply wait, or
# cross-thread exchange never produces a signal, and cross-thread history alone without unfinished
# work or reply waits never produces a signal.
def quiescence_has_signal(
  has_blocked: Bool,
  has_open_reply_wait: Bool,
  has_doing: Bool,
  has_cross_thread_msgs: Bool
) -> Bool:
  match has_blocked has_open_reply_wait has_doing has_cross_thread_msgs:
    case True{} _ _ _:
      True{}
    case False{} True{} _ _:
      True{}
    case False{} False{} True{} True{}:
      True{}
    case False{} False{} _ _:
      False{}

# Mirrors `shouldTriggerQuiescenceReview()` in src/server/projectAdjustments.ts:
# an automatic read-only lead review triggers at full project quiescence only when there are execution
# threads, all of them are idle, a concrete stall/coordination signal remains (`quiescence_has_signal`),
# no user decision/hand-back/stop or pending wake is waiting, cooldown elapsed, and no plan or
# adjustment review is already active or proposed.
def quiescence_triggers_review(
  has_exec: Bool,
  all_idle: Bool,
  has_signal: Bool,
  has_user_decision: Bool,
  has_pending_wake: Bool,
  cooldown_elapsed: Bool,
  busy_or_proposed: Bool
) -> Bool:
  match has_exec all_idle has_signal has_user_decision has_pending_wake cooldown_elapsed busy_or_proposed:
    case True{} True{} True{} False{} False{} True{} False{}:
      True{}
    case _ _ _ _ _ _ _:
      False{}

# Mirrors `canTargetAdjustmentMessage()` in src/server/projectAdjustments.ts:
# a `kind: 'message'` adjustment may target only an existing, non-discovery, non-held execution thread
# that is not handed back and has no unread incoming agent named messages (preventing stale applies
# from clearing a hand-back or letting blocked/tainted unread agent messages piggyback on a user wake).
def adjustment_message_target_allowed(
  exists: Bool,
  is_discovery: Bool,
  is_held: Bool,
  is_handed_back: Bool,
  has_unread_agent_wake: Bool
) -> Bool:
  match exists is_discovery is_held is_handed_back has_unread_agent_wake:
    case True{} False{} False{} False{} False{}:
      True{}
    case _ _ _ _ _:
      False{}

# Project start mode when creating a new project or converting a sidebar group into a project
# (`normalizeProjectStart()` in src/web/taskGroups.ts). Converting a group that already holds
# conversations NEVER auto-starts or opens a fresh blank clarification chat without reviewing
# existing chats: `StartAuto` and `StartClarify` fall back to `StartReview`, while `StartReview`
# and `StartManual` stay as chosen.
type ProjectStartMode is Data:
  StartReview{}
  StartClarify{}
  StartAuto{}
  StartManual{}

def effective_project_start(chosen: ProjectStartMode, has_existing_chats: Bool) -> ProjectStartMode:
  match chosen has_existing_chats:
    case StartAuto{} True{}:
      StartReview{}
    case StartClarify{} True{}:
      StartReview{}
    case mode _:
      mode

# The user changes a chat of the lead member's plan by hand only on the version the
# page shows, while the plan is proposed and none of its chats is reserved (a start
# under way or one to retry has made them): never a newer plan, never chats that exist.
def edits_plan(current_version: Bool, proposed: Bool, reserved: Bool) -> Bool:
  match current_version proposed:
    case False{} _:
      False{}
    case True{} False{}:
      False{}
    case True{} True{}:
      Bool.not(reserved)

# The user edits a proposed project adjustment by hand only on the version the page shows,
# while the adjustment plan is proposed, none of its items is reserved (applying/retrying),
# the item's kind is editable (`add`/`purpose`/`message`/`goal`/`brief`, never `reopen`), and its
# target still matches the reviewed board snapshot (so editing can never launder a stale proposal).
def edits_adjustment(
  current_version: Bool,
  proposed: Bool,
  reserved: Bool,
  editable_kind: Bool,
  target_current: Bool
) -> Bool:
  match current_version proposed reserved editable_kind:
    case True{} True{} False{} True{}:
      target_current
    case _ _ _ _:
      False{}

# The manual board action can start an idle task for unread project messages.
# A stale row cannot submit a generic reply to an outstanding user decision.
def can_process_pending(needs_user: Bool, in_project: Bool, unread: Bool, idle: Bool) -> Bool:
  match needs_user in_project unread:
    case True{} _ _:
      False{}
    case False{} False{} _:
      False{}
    case False{} True{} False{}:
      False{}
    case False{} True{} True{}:
      idle

# Group placement for a new branch vs a new topic (`Store.placeBranch`).
# A new topic NEVER joins a project by itself; an ordinary branch stays in its family's group.
def place_branch_group(is_topic: Bool, source_group: GroupKind) -> GroupKind:
  match is_topic source_group:
    case True{} ProjectGroup{}:
      NoGroup{}
    case True{} g:
      g
    case False{} g:
      g

# Group placement for a new chat opened by a schedule (`Orchestrator.sendInNewChat`).
# Unattended automation chats NEVER join a project by themselves.
def place_scheduled_chat_group(source_group: GroupKind) -> GroupKind:
  match source_group:
    case ProjectGroup{}:
      NoGroup{}
    case PlainGroup{}:
      PlainGroup{}
    case NoGroup{}:
      NoGroup{}

# Ownership of task purpose and task card notes (`user` vs `agent`).
type Owner is Data:
  OwnerNone{}
  OwnerAgent{}
  OwnerUser{}

type Actor is Data:
  ActorUser{}
  ActorAgent{}

type WriteOutcome is Data:
  Written{}
  KeptUser{}

# Mirrors `Store.setTaskPurpose()` and `notesKept()` in src/server/store.ts:
# An agent NEVER overwrites user-written purpose or user-written card notes.
def write_owned_field(current: Owner, actor: Actor) -> WriteOutcome:
  match current actor:
    case OwnerUser{} ActorAgent{}:
      KeptUser{}
    case _ _:
      Written{}

# Project folder isolation: a chat working in a project's folder NEVER writes directly
# to the project root, and its working directory is fixed.
def project_writes_in_root(in_project_folder: Bool) -> Bool:
  Bool.not(in_project_folder)

# Who writes a project's goal (and its lossless brief `project-brief.md`): the user directly (New project, Make it a
# project, the board's goal, and saving from the discovery brief dialog: `PUT /api/groups/:id/task`), OR an explicit
# user-approved project adjustment apply (`POST /api/groups/:id/task/adjustments/apply` with `current_version`,
# `selected`, and `targets_current` all true: `applies_adjustment`).
# The lead member's plan and reviews (proposals alone), an agent's reply, and discovery synthesis
# (`POST .../task/clarify/synthesize`, which returns a read-only draft for user confirmation) NEVER do (`applyTaskOps()`
# has no goal op, and nothing else writes `task_goal` or `project-brief.md`), so the Approve-for-me reviewer may read
# the goal as the user's words (`Perm.is_user_words_for_approval`).
type GoalWriter is Data:
  GoalByUser{}
  GoalByAdjustmentApply{current_version: Bool, selected: Bool, targets_current: Bool}
  GoalByAutoAdjustment{}
  GoalByLead{}
  GoalByAgentReply{}
  GoalByDiscoverySynthesis{}

def may_write_project_goal(writer: GoalWriter) -> Bool:
  match writer:
    case GoalByUser{}:
      True{}
    case GoalByAdjustmentApply{current_version, selected, targets_current}:
      applies_adjustment(current_version, selected, targets_current)
    case GoalByAutoAdjustment{}:
      False{}
    case GoalByLead{}:
      False{}
    case GoalByAgentReply{}:
      False{}
    case GoalByDiscoverySynthesis{}:
      False{}

# A project chat's member may read the project's folder below full access without asking (`projectReadDirs()`) only
# once its run is told what to keep from it (`is_protected`: its secret files, git folders, the other chats' worktrees,
# whose deny rules win), never where those rules hold only as spelled (`spelled_only`: in WSL, a folder on a Windows
# drive, where `.ENV` is the `.env` a rule names), and never while they keep the folder itself whole. It never writes
# there (`project_writes_in_root`).
def project_folder_readable(has_root: Bool, is_protected: Bool, spelled_only: Bool, kept_whole: Bool) -> Bool:
  match has_root is_protected spelled_only kept_whole:
    case True{} True{} False{} False{}:
      True{}
    case _ _ _ _:
      False{}

# A chat working in its project's folders (`in_project_folder = True{}`) may save other settings while keeping
# its folder list unchanged, but NEVER change `cwd` or add/remove/reorder `extraCwds` via per-chat settings
# (`canChangeProjectCwd()` in src/server/projectFolders.ts).
def can_change_project_cwd(in_project_folder: Bool, cwd_changed: Bool, extra_cwds_changed: Bool) -> Bool:
  match in_project_folder cwd_changed extra_cwds_changed:
    case True{} True{} _:
      False{}
    case True{} _ True{}:
      False{}
    case _ _ _:
      True{}

# Updating a project's extra folders (`canUpdateProjectExtraRoots()` in src/server/projectFolders.ts):
# requires an active project with a primary folder, no busy/running/sharing project threads, and explicit user
# confirmation whenever removing an extra folder would discard unshared worktree changes.
def can_update_project_extra_roots(
  has_root: Bool,
  is_project: Bool,
  any_thread_busy: Bool,
  any_unshared_removed: Bool,
  user_confirmed_remove: Bool
) -> Bool:
  match has_root is_project any_thread_busy:
    case True{} True{} False{}:
      match any_unshared_removed user_confirmed_remove:
        case True{} False{}:
          False{}
        case _ _:
          True{}
    case _ _ _:
      False{}

# Extra project folder admission (`projectExtraRootValid()` in src/server/projectFolders.ts):
# accepted only when within MAX_CWDS, not a duplicate, not nested with another project folder, and allowed for edit.
def project_extra_root_valid(
  within_limit: Bool,
  not_duplicate: Bool,
  not_nested: Bool,
  edit_allowed: Bool
) -> Bool:
  match within_limit not_duplicate not_nested edit_allowed:
    case True{} True{} True{} True{}:
      True{}
    case _ _ _ _:
      False{}

# Secret path segment detection across ALL segments of a relative path
# (catches both secret filenames like `.env` and files inside secret directories like `secrets/app.json`).
type PathSeg is Data:
  NormalSeg{}
  SecretSeg{}

def path_has_secret_segment(segs: List<&2, PathSeg>) -> Bool:
  match segs:
    case Nil{}:
      False{}
    case Con{SecretSeg{}, _}:
      True{}
    case Con{NormalSeg{}, rest}:
      path_has_secret_segment(rest)

# Sharing a chat's worktree back into the project root (`Orchestrator.shareWork()`).
# From queueing through recording the result, the project and the chat's membership must survive.
# `affects_share`: removes its project or moves a family containing its chat.
def share_allows_lifecycle(pending: Bool, affects_share: Bool) -> Bool:
  match pending affects_share:
    case True{} True{}:
      False{}
    case _ _:
      True{}

type ShareResult is Data:
  ShareShared{}
  ShareSkippedNothing{}
  ShareSkippedNoFolder{}
  ShareRefusedSecret{}
  ShareRefusedChecks{}
  ShareRefusedCheckConfig{}
  ShareRefusedBusy{}
  ShareRefusedConflict{}

# Whether a share decision writes to the project root (`applyPatch()` in `Orchestrator.shareInProject()`).
def share_writes_project_root(r: ShareResult) -> Bool:
  match r:
    case ShareShared{}:
      True{}
    case _:
      False{}

# Pre-share team check gate (`sharePreCheckDecision()` in src/shared/checks.ts, `Orchestrator.shareInProject()`):
# evaluates checks on a candidate merged copy BEFORE writing to the project root, bound to `<rootTree>:<tip>`.
# An agent (`by_user = False{}`) NEVER skips checks or confirms check-config changes; a stale user override
# (`version_matches = False{}`) NEVER bypasses failed checks or config drift on changed files.
def share_precheck_after(
  config_changed: Bool,
  checks_blocking: Bool,
  by_user: Bool,
  version_matches: Bool,
  user_confirm: Bool
) -> ShareResult:
  match config_changed checks_blocking by_user version_matches user_confirm:
    case True{} True{} True{} True{} True{}:
      ShareRefusedChecks{}
    case True{} False{} True{} True{} True{}:
      ShareShared{}
    case True{} _ _ _ _:
      ShareRefusedCheckConfig{}
    case False{} True{} _ _ _:
      ShareRefusedChecks{}
    case False{} False{} _ _ _:
      ShareShared{}

def share_precheck_result(
  has_checks: Bool,
  config_changed: Bool,
  checks_blocking: Bool,
  by_user: Bool,
  version_matches: Bool,
  user_skip: Bool,
  user_confirm: Bool
) -> ShareResult:
  match has_checks:
    case False{}:
      ShareShared{}
    case True{}:
      match by_user version_matches user_skip:
        case True{} True{} True{}:
          ShareShared{}
        case True{} True{} False{}:
          share_precheck_after(config_changed, checks_blocking, True{}, True{}, user_confirm)
        case True{} False{} _:
          share_precheck_after(config_changed, checks_blocking, True{}, False{}, user_confirm)
        case False{} _ _:
          share_precheck_after(config_changed, checks_blocking, False{}, False{}, user_confirm)

def share_after_secret(has_conflict: Bool, root_busy: Bool) -> ShareResult:
  match has_conflict root_busy:
    case _ True{}:
      ShareRefusedBusy{}
    case True{} False{}:
      ShareRefusedConflict{}
    case False{} False{}:
      ShareShared{}

# An agent share (`by_user = False{}`) NEVER passes `force`: detected secrets ALWAYS refuse.
def share_work_decision(
  in_project_folder: Bool,
  has_changes: Bool,
  has_secret: Bool,
  by_user: Bool,
  user_force: Bool,
  root_busy: Bool,
  has_conflict: Bool
) -> ShareResult:
  match in_project_folder has_changes has_secret by_user user_force:
    case False{} _ _ _ _:
      ShareSkippedNoFolder{}
    case True{} False{} _ _ _:
      ShareSkippedNothing{}
    case True{} True{} True{} False{} _:
      ShareRefusedSecret{}
    case True{} True{} True{} True{} False{}:
      ShareRefusedSecret{}
    case True{} True{} True{} True{} True{}:
      share_after_secret(has_conflict, root_busy)
    case True{} True{} False{} _ _:
      share_after_secret(has_conflict, root_busy)

# How a project message waits (`task_messages.held`: `HELD_REVIEW`, `HELD_SENDING` in src/server/store.ts): not at all
# (`HoldNone`: every task it is for reads it), for the user's review of its sender's work (`HoldReview`), or for the
# reply that sends it to be done (`HoldSending`), so that no task reads part of what a reply sends.
type MessageHold is Data:
  HoldNone{}
  HoldReview{}
  HoldSending{}

# Mirrors `Store.addTaskMessage()`: held for the user's review when its task's review holds its messages (`review`), else
# while its reply sends (`sending`: `reply_sending` in bend/orchestrator.bend).
def hold_on_send(review: Bool, sending: Bool) -> MessageHold:
  match review:
    case True{}:
      HoldReview{}
    case False{}:
      match sending:
        case True{}:
          HoldSending{}
        case False{}:
          HoldNone{}

# Mirrors `Store.releaseTaskMessages()` (`sendOut()`): what the user's review held goes out (the task approved, or the
# project no longer asking for reviews); to wait for its reply instead while that still sends (`sending`).
def hold_on_review_release(hold: MessageHold, sending: Bool) -> MessageHold:
  match hold:
    case HoldReview{}:
      match sending:
        case True{}:
          HoldSending{}
        case False{}:
          HoldNone{}
    case HoldNone{}:
      HoldNone{}
    case HoldSending{}:
      HoldSending{}

# Mirrors `Store.releaseSending()`: the reply done, the last of its chat's that sends (members of a parallel run reply at
# once; or, every reply's, a new server start: a stop ends every reply), what waited for them goes out together; what
# waits for the user's review still does.
def hold_on_done(hold: MessageHold) -> MessageHold:
  match hold:
    case HoldSending{}:
      HoldNone{}
    case HoldNone{}:
      HoldNone{}
    case HoldReview{}:
      HoldReview{}

# Mirrors every read of the project's messages for a task (`held IS NULL`): its turns (`taskMessagesFor()`), its wakes
# (`pendingTaskWake()`, `pendingTaskWakeThreads()`) and what waits for it (`taskWaiting()`): only a message that waits
# for nothing. (The board shows them all to the user.)
def task_reads(hold: MessageHold) -> Bool:
  match hold:
    case HoldNone{}:
      True{}
    case HoldReview{}:
      False{}
    case HoldSending{}:
      False{}

# Mirrors `Store.sendOut()`'s chats and who wakes them (`Orchestrator.doneSending()`, `goOn()`, `wakePending()`): the
# chat a message names (`named`) is woken at the step it comes to be read (`before` to `after`), whatever let it go (its
# review, its reply done, a new start), not only when the reply that lets it go sent something by name itself.
def release_wakes(named: Bool, before: MessageHold, after: MessageHold) -> Bool:
  Bool.and(named, Bool.and(Bool.not(task_reads(before)), task_reads(after)))

# Mirrors `Store.sendOut()` (M3 MC-4): a held project message delivers ONLY when its sender
# has not been deleted, is still a member of the message's project, and is not still sending.
def send_out_delivers(sender_deleted: Bool, sender_same_group: Bool, still_sending: Bool) -> Bool:
  match sender_deleted sender_same_group still_sending:
    case False{} True{} False{}:
      True{}
    case _ _ _:
      False{}

# Mirrors `Store.sendOut()` (M3 MC-2): every open `expect-reply` edge undergoes cycle detection
# regardless of whether the release lands in `HoldNone` or `HoldSending` (e.g. `HELD_REVIEW -> HELD_SENDING`).
def send_out_checks_cycle(expect_reply: Bool, resolved: Bool, hold_after: MessageHold) -> Bool:
  match expect_reply resolved:
    case True{} False{}:
      True{}
    case _ _:
      False{}

# Inter-chat wake-up bounds (`Orchestrator.wakeThread()` + `wakesInARow()`).
# Synthetic non-user messages (JobWake, AutoFix, Scheduled/Webhook, Suggested) MUST be skipped
# when counting consecutive agent task wakes so they can never reset the cap.
type WakeMsg is Data:
  MsgHuman{}
  MsgUserTaskWake{}
  MsgAgentTaskWake{}
  MsgJobWake{}
  MsgAutoFix{}
  MsgScheduled{}
  MsgSuggested{}
  MsgAgentOrSystem{}

# Messages ordered newest-first (tail-to-head scan, matching `wakesInARow`).
def wakes_in_a_row(msgs_rev: List<&2, WakeMsg>) -> Nat:
  match msgs_rev:
    case Nil{}:
      0n
    case Con{MsgAgentTaskWake{}, rest}:
      1n+wakes_in_a_row(rest)
    case Con{MsgJobWake{}, rest}:
      wakes_in_a_row(rest)
    case Con{MsgAutoFix{}, rest}:
      wakes_in_a_row(rest)
    case Con{MsgScheduled{}, rest}:
      wakes_in_a_row(rest)
    case Con{MsgSuggested{}, rest}:
      wakes_in_a_row(rest)
    case Con{MsgAgentOrSystem{}, rest}:
      wakes_in_a_row(rest)
    case Con{MsgHuman{}, _}:
      0n
    case Con{MsgUserTaskWake{}, _}:
      0n

# Two-phase family move into a project with a folder (`Orchestrator.moveFamilyToProject()`):
# DB group/task metadata and settings are committed ONLY if every moving chat prepared cleanly.
type FamilyMoveOutcome is Data:
  MoveCommitted{}
  MoveAbortedNoMutation{}

def family_move_outcome(all_prepared_ok: Bool) -> FamilyMoveOutcome:
  match all_prepared_ok:
    case True{}:
      MoveCommitted{}
    case False{}:
      MoveAbortedNoMutation{}

# A prepared import keeps the destination's original until every member of the family can move.
# File contents are represented by natural numbers. An absent original must be removed on rollback.
type ImportFile is Data:
  MissingFile{}
  PresentFile{contents: Nat}

def finish_import(original: ImportFile, staged: ImportFile, commit: Bool) -> ImportFile:
  match commit:
    case True{}:
      staged
    case False{}:
      original

# `PUT /api/groups/:id/task` side-effect gate: mkdirSync / git init NEVER execute
# if the goal, including its optional attachments, is invalid, or the root is unavailable.
def may_init_project_root(goal_valid: Bool, files_valid: Bool, root_conflict: Bool, inside_other_repo: Bool) -> Bool:
  Bool.and(goal_valid,
    Bool.and(files_valid,
      Bool.and(Bool.not(root_conflict), Bool.not(inside_other_repo))))

type MessageTarget is Data:
  ToThread{}
  ToAllThreads{}
  ToProjectUser{}

# A pending user request is kept outside the bounded history until it is handled.
# Mirrors Store.trimTaskHistory (history_order IS NOT NULL) and handleTaskMessage.
type MessageHistory is Data:
  PendingRequest{}
  HistoryEntry{}

def keep_message(state: MessageHistory, within_limit: Bool) -> Bool:
  match state:
    case PendingRequest{}:
      True{}
    case HistoryEntry{}:
      within_limit

# Only a message addressed to a specific chat may wake it.
# A pending human request waives the cap once (Store.pendingTaskWake and the opening-message receipt).
def fresh_user_wake(sent_by_user: Bool, already_started: Bool) -> Bool:
  Bool.and(sent_by_user, Bool.not(already_started))

# by_user is the result of fresh_user_wake for the newest unread named request.
# is_paused includes an outstanding user decision or a blocked tracked goal.
# handed_back: Relay stopped the team at one of its limits and handed the chat back to the user
# (`handedBack()`): only the user's own request starts it then, never Relay's own wake.
# Agent wakes are capped at 3 in a row (`wakes < 3n`).
def can_wake_thread(
  target: MessageTarget,
  by_user: Bool,
  wakes: Nat,
  is_running: Bool,
  is_paused: Bool,
  has_queue: Bool,
  stopped_last: Bool,
  handed_back: Bool,
  has_team: Bool
) -> Bool:
  match target:
    case ToAllThreads{}:
      False{}
    case ToProjectUser{}:
      False{}
    case ToThread{}:
      match by_user:
        case True{}:
          Bool.and(Bool.not(is_running), Bool.and(Bool.not(is_paused), Bool.and(Bool.not(has_queue), Bool.and(Bool.not(stopped_last), has_team))))
        case False{}:
          Bool.and(Bool.not(handed_back), Bool.and(Nat.is_lt(wakes, 3n), Bool.and(Bool.not(is_running), Bool.and(Bool.not(is_paused), Bool.and(Bool.not(has_queue), Bool.and(Bool.not(stopped_last), has_team))))))


# Relay's own wakes ran out (`TASK_LIMITS.wakes` in a row without the user): the wake that would have started
# the chat but for the cap hands it back to the user instead (`wakeThread()`, a note of `handBack: 'task-wakes'`),
# once: not when it is handed back already, and never for the user's own message from the board.
def wake_cap_hands_back(
  target: MessageTarget,
  by_user: Bool,
  wakes: Nat,
  is_running: Bool,
  is_paused: Bool,
  has_queue: Bool,
  stopped_last: Bool,
  handed_back: Bool,
  has_team: Bool
) -> Bool:
  match target:
    case ToAllThreads{}:
      False{}
    case ToProjectUser{}:
      False{}
    case ToThread{}:
      match by_user:
        case True{}:
          False{}
        case False{}:
          Bool.and(Bool.not(handed_back), Bool.and(Bool.not(Nat.is_lt(wakes, 3n)), Bool.and(Bool.not(is_running), Bool.and(Bool.not(is_paused), Bool.and(Bool.not(has_queue), Bool.and(Bool.not(stopped_last), has_team))))))

# Cross-thread wake authority ceiling (`wakePermissionCeiling()` in src/server/taskGroups.ts,
# `Orchestrator.wakeThread()`): an agent-originated wake (`by_user = False{}`) is allowed only when the
# receiver's file permission is NOT strictly higher than the lowest unread named agent sender's permission
# (`ReadOnly < Edit < Full`). A user-originated board message (`by_user = True{}`) authorizes messages at
# or before it (`has_newer_agent = False{}`), but NEVER authorizes unread named agent messages sent AFTER
# the user's board message (`has_newer_agent = True{}`): a newer lower-permission agent message cannot
# piggyback on an earlier user send.
def wake_permission_allowed(receiver: P.Permission, lowest_sender: P.Permission, by_user: Bool, has_newer_agent: Bool) -> Bool:
  match by_user has_newer_agent:
    case True{} False{}:
      True{}
    case _ _:
      Bool.not(P.permission_above(receiver, lowest_sender))

# When an idle, ready project thread receives an unauthorized named wake that exceeds the sender's
# permission ceiling (either an agent-only wake, or a newer lower-permission agent message arriving after
# an unreceipted user board message), Harness Relay hands the chat back to the user (`handBack: 'task-permission'`)
# once, never auto-waking it; never for a user board message with no newer agent message, nor when already handed back.
def wake_permission_hands_back(
  receiver: P.Permission,
  lowest_sender: P.Permission,
  by_user: Bool,
  has_newer_agent: Bool,
  is_running: Bool,
  is_paused: Bool,
  has_queue: Bool,
  stopped_last: Bool,
  handed_back: Bool,
  has_team: Bool
) -> Bool:
  match by_user has_newer_agent:
    case True{} False{}:
      False{}
    case _ _:
      Bool.and(Bool.not(handed_back),
        Bool.and(P.permission_above(receiver, lowest_sender),
          Bool.and(Bool.not(is_running),
            Bool.and(Bool.not(is_paused),
              Bool.and(Bool.not(has_queue),
                Bool.and(Bool.not(stopped_last), has_team))))))

# Explicit reply-expectation contract (`expectReplyOutcome()` in src/server/taskGroups.ts,
# `applyTaskOps()`): `expect-reply="yes"` applies only to a named-thread message; when adding
# the wait edge would close a direct or transitive wait-for cycle (`closes_wait_loop`), the
# message is delivered without opening a cyclic wait edge and flagged `ExpectReplyCycle`.
type ExpectReplyOutcome is Data:
  ExpectReplyIgnored{}
  ExpectReplyCycle{}
  ExpectReplyOpen{}

def expect_reply_outcome(to_named_thread: Bool, closes_wait_loop: Bool) -> ExpectReplyOutcome:
  match to_named_thread:
    case False{}:
      ExpectReplyIgnored{}
    case True{}:
      match closes_wait_loop:
        case True{}:
          ExpectReplyCycle{}
        case False{}:
          ExpectReplyOpen{}

# Cross-thread reply-wait cycle gate (`wakeReplyCycleBlocked()` in src/server/taskGroups.ts,
# `Orchestrator.wakeThread()`): an agent-originated wake (`by_user = False{}`) hands the chat
# back (`handBack: 'task-reply-cycle'`) whenever any unread named message carries `replyCycle`,
# and a newer agent `replyCycle` message arriving after an unreceipted user board message
# (`has_newer_agent_cycle = True{}`) cannot piggyback on `by_user = True{}`.
def wake_reply_cycle_hands_back(by_user: Bool, has_reply_cycle: Bool, has_newer_agent_cycle: Bool) -> Bool:
  match by_user:
    case True{}:
      has_newer_agent_cycle
    case False{}:
      has_reply_cycle

# The protected parent hides every goal copy from ordinary sandbox profiles. A reader's
# sibling boundaries instead grant the uniquely numbered node that holds that run's files.
def may_read_goal_copy(has_reader_slot: Bool, same_slot: Bool) -> Bool:
  Bool.and(has_reader_slot, same_slot)

# Which runs share a slot (`ProjectInputReaders.next(owner)`): the same read, or two runs of one owner (the same member
# of the same conversation) while one server runs, so that what a member's runs are denied stays the same from turn
# to turn (Grok and Muse Code resume a session only under the sandbox it was made with). A run with no owner (a
# lead's draft) has one of its own, and each server's are new.
def shares_goal_slot(same_read: Bool, owned: Bool, same_owner: Bool, same_generation: Bool) -> Bool:
  match same_read:
    case True{}:
      True{}
    case False{}:
      Bool.and(owned, Bool.and(same_owner, same_generation))

# What a project's tasks depend on (`task_dependencies`, `TaskThread.dependsOn`, src/shared/taskDepends.ts).
type DependsWriter is Data:
  DependsByUser{}
  DependsByPlan{}
  DependsByAgentReply{}

# Who sets them: the user (New task's picker, a row's editor: `PUT /api/conversations/:id/task-depends`)
# and the lead member's plan or review once the user starts or applies it (`Store.insertPlannedChats()`).
# A member's reply NEVER does: `applyTaskOps()` has no dependency op.
def may_set_depends(writer: DependsWriter) -> Bool:
  match writer:
    case DependsByAgentReply{}:
      False{}
    case _:
      True{}

# Mirrors `dependsProblem()`: only tasks of the same project, at most `TASK_LIMITS.dependsOn`,
# never a loop, and never targeting a requirements-clarification (`discovery`) chat.
def depends_accepted(in_project: Bool, closes_loop: Bool, within_limit: Bool) -> Bool:
  Bool.and(in_project, Bool.and(Bool.not(closes_loop), within_limit))

def depends_accepted_target(in_project: Bool, closes_loop: Bool, within_limit: Bool, target_is_discovery: Bool) -> Bool:
  Bool.and(depends_accepted(in_project, closes_loop, within_limit), Bool.not(target_is_discovery))

# Mirrors `Store.relocate()` and `Store.setTaskGroup(false)`: a dependency survives only while
# both of its tasks stay in the project, and the project stays one.
def depends_survives(dependent_left: Bool, prerequisite_left: Bool, project_kept: Bool) -> Bool:
  Bool.and(Bool.not(dependent_left), Bool.and(Bool.not(prerequisite_left), project_kept))

# A project's task review (`TaskReview`, `conversation_groups.task_review`): the user reviews each task once it is
# done for now (`ReviewManual`), or the project goes on by itself (`ReviewAuto`, as a project made before the choice).
type TaskReviewMode is Data:
  ReviewManual{}
  ReviewAuto{}

# Mirrors `holdsTaskMessage()` in src/server/taskGroups.ts: in a project the user reviews, a task's message to another
# task or to every task is held until the user approves its sender's work; never one to the user, which is theirs.
def holds_task_message(mode: TaskReviewMode, to_user: Bool) -> Bool:
  match mode:
    case ReviewManual{}:
      Bool.not(to_user)
    case ReviewAuto{}:
      False{}

# A discovery (requirements clarification) chat never enters task-review, so a project message
# it emits is never held waiting for task approval (`holdsTaskMessage(..., discovery = true)`).
def task_holds_message(mode: TaskReviewMode, to_user: Bool, discovery: Bool) -> Bool:
  match discovery:
    case True{}:
      False{}
    case False{}:
      holds_task_message(mode, to_user)

# A held message is read by no task and wakes none (`held IS NULL` in `Store.taskMessagesFor()`, `taskWaiting()`,
# `pendingTaskWake()`) until `Store.releaseTaskMessages()` sends it out.
def task_message_readable(held: Bool) -> Bool:
  Bool.not(held)

# Who sends what a task held on (`Store.releaseTaskMessages()`) and starts what waited for it: the user only, approving
# its work (`POST /api/conversations/:id/task-review`) or switching the project to going on by itself. A member's
# reply never does: `applyTaskOps()` has no approval, and no Relay-made message approves anything.
def may_approve_task(actor: Actor) -> Bool:
  match actor:
    case ActorUser{}:
      True{}
    case ActorAgent{}:
      False{}

# What a project task's run ending does (`runEndStep()`, `Orchestrator.taskRunEnded()`): nothing unless it is settled
# and not handed back already; else a hand-back for the user's review where they review the tasks, or the tasks
# that wait for it may start. Decided again when a hand-back of Relay's is settled with no run after it (the team
# checks skipped, `settleHandBack()`): a task is never finished without the user's review where they review them.
type RunEndStep is Data:
  StepNone{}
  StepReview{}
  StepRelease{}
  StepUnshared{}

def run_end_step(mode: TaskReviewMode, settled: Bool, handed_back: Bool) -> RunEndStep:
  match mode:
    case ReviewManual{}:
      match settled:
        case False{}:
          StepNone{}
        case True{}:
          match handed_back:
            case True{}:
              StepNone{}
            case False{}:
              StepReview{}
    case ReviewAuto{}:
      match settled:
        case False{}:
          StepNone{}
        case True{}:
          match handed_back:
            case True{}:
              StepNone{}
            case False{}:
              StepRelease{}

# A requirements-clarification (discovery) chat is a 1-on-1 Q&A with the lead member, never an
# execution task waiting for approval or holding dependent tasks (`runEndStep(..., discovery = true)`).
def task_run_end_step(mode: TaskReviewMode, settled: Bool, handed_back: Bool, discovery: Bool) -> RunEndStep:
  match discovery:
    case True{}:
      StepNone{}
    case False{}:
      run_end_step(mode, settled, handed_back)

# Share gate (`runEndStep(..., discovery, unsharedBlocksAuto)`): in auto mode, a settled task with
# unshared worktree changes and waiting downstream dependents hands back (`StepUnshared{}`) rather
# than releasing downstream tasks onto stale project files.
def task_run_end_step_unshared(
  mode: TaskReviewMode,
  settled: Bool,
  handed_back: Bool,
  discovery: Bool,
  unshared_blocks_auto: Bool
) -> RunEndStep:
  match mode settled handed_back discovery unshared_blocks_auto:
    case _ _ _ True{} _:
      StepNone{}
    case _ False{} _ False{} _:
      StepNone{}
    case _ True{} True{} False{} _:
      StepNone{}
    case ReviewManual{} True{} False{} False{} _:
      StepReview{}
    case ReviewAuto{} True{} False{} False{} True{}:
      StepUnshared{}
    case ReviewAuto{} True{} False{} False{} False{}:
      StepRelease{}

def releases_dependents(step: RunEndStep) -> Bool:
  match step:
    case StepRelease{}:
      True{}
    case _:
      False{}

# Mirrors `taskDone()`: a task counts as finished for the tasks that depend on it once settled and not handed back
# (in a project the user reviews, until they approve it).
def task_finished(settled: Bool, handed_back: Bool) -> Bool:
  Bool.and(settled, Bool.not(handed_back))

# What becomes of a project block a reply wrote (`blockApplied()`, `applyTaskOps()` in src/server/taskGroups.ts): applied
# only when its reply finished (`finished`: not failed, not stopped), it was taken as a block (`well_formed`: on lines of
# its own, closed, nothing after its closing tag, no code fence or other task tag in it, where the chat certainly shows it
# as text; one that is not is still found, `splitTask()`'s strays, never left unsaid) and it comes within the blocks a reply may hold (`within_blocks`,
# `TASK_LIMITS.blocksPerReply`, shares aside). Otherwise it is not applied, its line on the reply's card saying why.
type BlockFate is Data:
  Applied{}
  Unapplied{}

def block_fate(finished: Bool, well_formed: Bool, within_blocks: Bool) -> BlockFate:
  match finished:
    case False{}:
      Unapplied{}
    case True{}:
      match well_formed:
        case False{}:
          Unapplied{}
        case True{}:
          match within_blocks:
            case False{}:
              Unapplied{}
            case True{}:
              Applied{}

# What becomes of a project message whose block is applied (`messageSent()`): sent whole when it has text, names a task
# of the project other than its own (or every task, or the user) and is within the characters a message holds
# (`TASK_LIMITS.messageChars`); refused whole otherwise, its line on the reply's card saying why. Never cut.
type MessageFate is Data:
  MessageSent{}
  MessageRefused{}

def message_fate(has_text: Bool, addressed: Bool, within_chars: Bool) -> MessageFate:
  match has_text:
    case False{}:
      MessageRefused{}
    case True{}:
      match addressed:
        case False{}:
          MessageRefused{}
        case True{}:
          match within_chars:
            case False{}:
              MessageRefused{}
            case True{}:
              MessageSent{}

# Whether a message goes out (stored for its reader, held or not): its block applied and the message sent; a block not
# applied sends nothing whatever it says.
def message_goes(block: BlockFate, message: MessageFate) -> Bool:
  match block:
    case Unapplied{}:
      False{}
    case Applied{}:
      match message:
        case MessageRefused{}:
          False{}
        case MessageSent{}:
          True{}

# Mirrors `stillUndone()`: whether the project blocks of a reply that were not sent or applied are told to their writer
# at its next turn (a note of the reply's, `forAgent`). Once it was asked again in the same reply (`asks_again` in
# bend/orchestrator.bend) and that run finished (`repaired`), the first ones were named to it then, and those it wrote in
# that run and were not done either (`again`) are told; otherwise the reply's own ones (`first`) are, a reply that did
# not finish among them, and those the run that asked wrote before it failed (`again`).
def still_undone(asked: Bool, repaired: Bool, first: Bool, again: Bool) -> Bool:
  match asked:
    case False{}:
      Bool.or(first, again)
    case True{}:
      match repaired:
        case False{}:
          Bool.or(first, again)
        case True{}:
          again

# Mirrors `withdrawnOnPass()`: whether the line of a reply's card saying a block was not done stays once its writer, asked
# again for it, answered [PASS] alone (`passed_alone`). Only the line of a tag not taken as a block (`not_taken`: a stray,
# which the answer says was only mentioned) goes; a block refused or not applied for another reason keeps its line.
def undone_line_kept(not_taken: Bool, passed_alone: Bool) -> Bool:
  match not_taken:
    case False{}:
      True{}
    case True{}:
      Bool.not(passed_alone)

# Mirrors `openingGoes()`: a lead-planned chat's first message goes out once no task it depends on is unfinished, or
# when the user starts it now.
def opening_starts(waits_for_depends: Bool, by_user: Bool) -> Bool:
  Bool.or(by_user, Bool.not(waits_for_depends))

# Mirrors `openingAutoGoes()`: a held opening that already failed automatic delivery is not silently
# retried on background release ticks unless `retry_failed` (startup) or `by_user` (explicit retry/start).
def opening_auto_starts(waits_for_depends: Bool, has_failed_error: Bool, retry_failed: Bool, by_user: Bool) -> Bool:
  match waits_for_depends has_failed_error retry_failed by_user:
    case _ _ _ True{}:
      True{}
    case True{} _ _ False{}:
      False{}
    case False{} False{} _ False{}:
      True{}
    case False{} True{} True{} False{}:
      True{}
    case False{} True{} False{} False{}:
      False{}

# Mirrors `jobEndChecksTask()`: a silent or stopped background job finishing re-checks `taskRunEnded()`
# when no run is active, no remaining jobs are running for this chat, and the job end did not wake the team.
def job_end_checks_task(replying: Bool, has_remaining_jobs: Bool, woke: Bool) -> Bool:
  Bool.and(Bool.not(replying), Bool.and(Bool.not(has_remaining_jobs), Bool.not(woke)))

# Mirrors `taskStallReason()`: classifies an idle upstream task that blocks downstream held tasks without
# already surfacing via an existing user decision or hand-back.
type StallKind is Data:
  StallNone{}
  StallError{}
  StallStopped{}
  StallNotStarted{}
  StallAwaitingReply{}

def task_stalled_blocker(
  has_dependents: Bool,
  active_or_decided: Bool,
  last_error: Bool,
  stopped: Bool,
  has_agent_reply: Bool
) -> StallKind:
  match has_dependents active_or_decided:
    case False{} _:
      StallNone{}
    case True{} True{}:
      StallNone{}
    case True{} False{}:
      match last_error:
        case True{}:
          StallError{}
        case False{}:
          match stopped:
            case True{}:
              StallStopped{}
            case False{}:
              match has_agent_reply:
                case False{}:
                  StallNotStarted{}
                case True{}:
                  StallNone{}

# Mirrors `taskStallReason()` with `hasAwaitingReplies`: an idle task with unanswered `expect-reply`
# senders (or downstream held dependents) surfaces its stall reason unless active/decided; when it
# finished cleanly without replying, it surfaces `StallAwaitingReply`.
def task_stalled_with_replies(
  has_dependents: Bool,
  has_awaiting_replies: Bool,
  active_or_decided: Bool,
  last_error: Bool,
  stopped: Bool,
  has_agent_reply: Bool
) -> StallKind:
  match has_dependents has_awaiting_replies active_or_decided:
    case False{} False{} _:
      StallNone{}
    case _ _ True{}:
      StallNone{}
    case True{} False{} False{}:
      match last_error:
        case True{}:
          StallError{}
        case False{}:
          match stopped:
            case True{}:
              StallStopped{}
            case False{}:
              match has_agent_reply:
                case False{}:
                  StallNotStarted{}
                case True{}:
                  StallNone{}
    case _ True{} False{}:
      match last_error:
        case True{}:
          StallError{}
        case False{}:
          match stopped:
            case True{}:
              StallStopped{}
            case False{}:
              match has_agent_reply:
                case False{}:
                  StallNotStarted{}
                case True{}:
                  StallAwaitingReply{}

# Walks whose result protects something (src/server/treeScan.ts: a project's secret files, `secretScan()`;
# the team's protected paths as names, `scanGuard()`; the `.env` files `knownSecrets()` reads).
# What a walk knows of a folder, as `Walk.mayRead()`, `Walk.begin()` and `Walk.failed()` decide it.
type ScanReach is Data:
  ReadFolder{}
  UnreadFolder{}
  GoneFolder{}

# Past its limits (entries, time, a folder holding more entries than it reads, every read the server may have
# stuck) every folder left is unread; a folder it could not read is unread, but one that went while it walked
# (ENOENT, ENOTDIR), which holds nothing to protect.
def folder_reach(within_limits: Bool, read_ok: Bool, gone: Bool) -> ScanReach:
  match within_limits read_ok gone:
    case False{} _ _:
      UnreadFolder{}
    case True{} True{} _:
      ReadFolder{}
    case True{} False{} True{}:
      GoneFolder{}
    case True{} False{} False{}:
      UnreadFolder{}

# Whether an entry is protected: in a folder read, when its name matches (`named`) or when the covering
# took a folder holding it whole (`covered`: a path a rule would read as a pattern, for a CLI whose rules are not
# given it as a name, or more than a run's sandbox is told in paths, nodes or bytes, `PROTECTED_PATHS`), which the
# turn tells the user of (`unseen()`); in a folder not read,
# always, the folder being protected whole. Nothing else is: no plain file of a folder read is kept from a
# run unless the user is told the folder holding it is.
def scan_protects(reach: ScanReach, matches: Bool, covered: Bool) -> Bool:
  match reach:
    case ReadFolder{}:
      Bool.or(matches, covered)
    case UnreadFolder{}:
      True{}
    case GoneFolder{}:
      False{}

# Task card completion evidence & trust classification (`TaskCard.evidence`, src/shared/types.ts,
# src/server/taskGroups.ts, src/server/store.ts). Agents can ONLY produce `EvSelfReported`,
# system checks/shares produce `EvVerified`, and only user actions produce `EvApproved`.
type EvidenceKind is Data:
  EvSelfReported{}
  EvVerified{}
  EvApproved{}

type EvidenceActor is Data:
  EvActorAgent{}
  EvActorSystemCheck{}
  EvActorSystemShare{}
  EvActorUser{}

def card_evidence_kind_for(actor: EvidenceActor) -> EvidenceKind:
  match actor:
    case EvActorAgent{}:
      EvSelfReported{}
    case EvActorSystemCheck{}:
      EvVerified{}
    case EvActorSystemShare{}:
      EvVerified{}
    case EvActorUser{}:
      EvApproved{}

def evidence_kind_eq(a: EvidenceKind, b: EvidenceKind) -> Bool:
  match a b:
    case EvSelfReported{} EvSelfReported{}:
      True{}
    case EvVerified{} EvVerified{}:
      True{}
    case EvApproved{} EvApproved{}:
      True{}
    case _ _:
      False{}

def may_set_card_evidence(actor: EvidenceActor, requested: EvidenceKind) -> Bool:
  evidence_kind_eq(requested, card_evidence_kind_for(actor))

# Post-save follow-up action when saving a clarified project goal & brief from `ProjectBriefDialog`
# (`briefSaveAction()` in src/web/briefFormat.ts): when the user has not answered the lead member's
# questions yet (`user_answered_lead == False{}`) or follow-up is unchecked, saving NEVER triggers
# initial planning or adjustment review (`BriefSaveNone{}`). When execution tasks already exist,
# saving NEVER triggers a fresh initial task plan (`BriefSavePlan{}`).
type BriefSaveAction is Data:
  BriefSaveNone{}
  BriefSavePlan{}
  BriefSaveAdjust{}

def brief_save_action(has_execution_tasks: Bool, run_follow_up: Bool, user_answered_lead: Bool) -> BriefSaveAction:
  match has_execution_tasks run_follow_up user_answered_lead:
    case _ False{} _:
      BriefSaveNone{}
    case _ _ False{}:
      BriefSaveNone{}
    case False{} True{} True{}:
      BriefSavePlan{}
    case True{} True{} True{}:
      BriefSaveAdjust{}

def is_brief_save_plan(action: BriefSaveAction) -> Bool:
  match action:
    case BriefSavePlan{}:
      True{}
    case BriefSaveNone{}:
      False{}
    case BriefSaveAdjust{}:
      False{}

# Whether a conversation's member automatically tracks global `settings.lead` changes
# (`tracksDiscoveryLead()` in src/server/projectDiscovery.ts): only a sole default lead member
# in a discovery chat tracks `settings.lead`; a user-customized/pinned member (`LeadFollowPinned{}`),
# any multi-member team, or any non-discovery chat is NEVER overwritten.
type LeadFollowMode is Data:
  LeadFollowOn{}
  LeadFollowPinned{}
  LeadFollowLegacy{}

def discovery_lead_tracks(is_discovery: Bool, sole_member: Bool, mode: LeadFollowMode, legacy_name: Bool) -> Bool:
  match is_discovery sole_member mode:
    case False{} _ _:
      False{}
    case True{} False{} _:
      False{}
    case True{} True{} LeadFollowOn{}:
      True{}
    case True{} True{} LeadFollowPinned{}:
      False{}
    case True{} True{} LeadFollowLegacy{}:
      legacy_name

# Whether a cross-thread project wake propagates unattended provenance (`pendingTaskWake()` + `wakeThread()`):
# an agent-originated wake from an unattended sender always stays unattended, and a newer unattended agent
# message sent after an unreceipted user board message cannot piggyback into an interactive wake.
def wake_propagates_unattended(by_user: Bool, sender_unattended: Bool, newer_agent_unattended: Bool) -> Bool:
  match by_user:
    case False{}:
      sender_unattended
    case True{}:
      newer_agent_unattended

# Permission stamped onto `task_messages.from_permission` by `applyTaskOps()` / `shareWork()`:
# uses the sender turn's clamped effective permission, never unclamped `Full{}` in an unattended run.
def wake_stamped_permission(member_perm: P.Permission, sender_unattended: Bool, edit_allowed: Bool) -> P.Permission:
  P.unattended_turn_permission(member_perm, sender_unattended, edit_allowed)

# Whether opening a user-approved project plan/adjustment chat (`openPlannedChat()`) runs unattended
# (`projectOpeningUnattended()` in src/shared/types.ts): FALSE whenever started directly by the user
# (`by_user == True{}`, e.g. Start now) or when no upstream dependency ran unattended; TRUE whenever
# released automatically (`by_user == False{}`) with durable unattended taint from any upstream dependency
# (`any_dep_unattended == True{}`), including multi-dependency fan-in and startup retries.
def project_opening_unattended(by_user: Bool, any_dep_unattended: Bool) -> Bool:
  match by_user:
    case True{}:
      False{}
    case False{}:
      any_dep_unattended

# Background project requirements-brief synthesis state machine (`src/server/projectDiscovery.ts`,
# `src/shared/notify.ts`, `src/server/orchestrator.ts`, `src/server/alerts.ts`, `ProjectBriefDialog.tsx`).
type BriefSynthState is Data:
  BriefSynthIdle{}
  BriefSynthRunning{}
  BriefSynthReady{}
  BriefSynthFailed{}

type BriefStartAction is Data:
  BriefStartReuse{}
  BriefStartRun{}

def is_brief_start_run(a: BriefStartAction) -> Bool:
  match a:
    case BriefStartRun{}:
      True{}
    case BriefStartReuse{}:
      False{}

# Mirrors `briefSynthesisStartAction()` in `src/server/projectDiscovery.ts`:
# Without `force`, an already-running synthesis is reused (no duplicate LLM run).
# With `force == True{}` (Retry / Summarize again) or any non-running state, a fresh run starts.
def brief_synthesis_start_action(current: BriefSynthState, force: Bool) -> BriefStartAction:
  match current force:
    case BriefSynthRunning{} False{}:
      BriefStartReuse{}
    case BriefSynthRunning{} True{}:
      BriefStartRun{}
    case BriefSynthIdle{} _:
      BriefStartRun{}
    case BriefSynthReady{} _:
      BriefStartRun{}
    case BriefSynthFailed{} _:
      BriefStartRun{}

# Mirrors `briefSynthesisCommitAllowed()` in `src/server/projectDiscovery.ts`:
# A background synthesis callback commits & notifies ONLY when its controller is still active,
# the stored version still matches, the chat still belongs to the project, and the project is active.
def brief_synthesis_commit_allowed(ctrl_ok: Bool, ver_ok: Bool, group_ok: Bool, proj_active: Bool) -> Bool:
  match ctrl_ok ver_ok group_ok proj_active:
    case True{} True{} True{} True{}:
      True{}
    case _ _ _ _:
      False{}

# Mirrors `briefHeldPushValid()` in `src/shared/notify.ts`:
# A held foreground push flushes ONLY when the stored version still matches and the stored state
# matches the held notification kind (`target_ready == True{}` -> `BriefSynthReady{}`,
# `target_ready == False{}` -> `BriefSynthFailed{}`).
def brief_synthesis_held_push_valid(current: BriefSynthState, ver_ok: Bool, target_ready: Bool) -> Bool:
  match current ver_ok target_ready:
    case BriefSynthReady{} True{} True{}:
      True{}
    case BriefSynthFailed{} True{} False{}:
      True{}
    case _ _ _:
      False{}

# Mirrors `briefDialogShouldAutoStart()` in `src/shared/notify.ts`:
# Opening `ProjectBriefDialog` auto-starts a fresh synthesis ONLY when no stored synthesis exists,
# it was opened by explicit user click (never from a stale notification deep-link `#/c/<id>/brief`),
# AND the user has already answered the lead member's clarifying questions (`user_answered_lead`).
def brief_synthesis_deep_link_autostarts(has_existing: Bool, opened_from_link: Bool, user_answered_lead: Bool) -> Bool:
  match has_existing opened_from_link user_answered_lead:
    case False{} False{} True{}:
      True{}
    case _ _ _:
      False{}

# Mirrors `briefDialogVisible()` in `src/shared/notify.ts`:
# Brief synthesis always runs directly in the background without blocking the user in a modal, so
# `ProjectBriefDialog` is NEVER visible while `BriefSynthRunning{}` is active.
def brief_dialog_visible(state: BriefSynthState) -> Bool:
  match state:
    case BriefSynthRunning{}:
      False{}
    case BriefSynthIdle{}:
      True{}
    case BriefSynthReady{}:
      True{}
    case BriefSynthFailed{}:
      True{}

# Mirrors `briefSynthesisClearedOnRewind()` in `src/server/projectDiscovery.ts` and
# `Orchestrator.truncateFrom()` (`resend` / `retry`):
# Rewinding a conversation (`resend` or `retry`) ALWAYS clears any active or stored
# brief synthesis (running, ready, or failed) back to idle (`BriefSynthIdle{}`).
def brief_synthesis_should_clear_on_rewind(current: BriefSynthState) -> Bool:
  match current:
    case BriefSynthIdle{}:
      False{}
    case BriefSynthRunning{}:
      True{}
    case BriefSynthReady{}:
      True{}
    case BriefSynthFailed{}:
      True{}

def brief_synthesis_on_rewind(current: BriefSynthState) -> BriefSynthState:
  match current:
    case BriefSynthIdle{}:
      BriefSynthIdle{}
    case BriefSynthRunning{}:
      BriefSynthIdle{}
    case BriefSynthReady{}:
      BriefSynthIdle{}
    case BriefSynthFailed{}:
      BriefSynthIdle{}

# Mirrors `briefDialogShouldCloseOnClear()` in `src/shared/notify.ts`:
# An open `ProjectBriefDialog` auto-closes when its live synthesis transitions to absent
# (`had_synth == True{}` and `has_synth == False{}`) unless the user is actively saving,
# discarding, or editing manually.
def brief_dialog_should_close_on_clear(
  had_synth: Bool,
  has_synth: Bool,
  saving: Bool,
  stopping: Bool,
  manual: Bool
) -> Bool:
  match had_synth has_synth saving stopping manual:
    case True{} False{} False{} False{} False{}:
      True{}
    case _ _ _ _ _:
      False{}

# Requirements clarification answer-before-plan invariants (`src/shared/projectDiscovery.ts`,
# `Orchestrator.startProjectBriefSynthesis()`, `Orchestrator.planProject()`,
# `Orchestrator.startPlannedThreads()`, `ChatView.tsx`, `ProjectBriefDialog.tsx`,
# `TaskBoard.tsx`, `TaskDialogs.tsx`, `followUpSources()`).
type DiscoveryMsgKind is Data:
  DiscLeadDone{}
  DiscLeadOther{}
  DiscUserAnswer{}
  DiscRelayOrEmpty{}
  DiscSystem{}

# Mirrors `hasUserAnsweredDiscoveryLead()` in `src/shared/projectDiscovery.ts`:
# True ONLY when a genuine human user answer (`DiscUserAnswer{}`) appears strictly AFTER
# a completed lead member reply (`DiscLeadDone{}`).
def discovery_answered_step(msgs: List<&2, DiscoveryMsgKind>, seen_lead: Bool) -> Bool:
  match msgs:
    case Nil{}:
      False{}
    case Con{DiscLeadDone{}, rest}:
      discovery_answered_step(rest, True{})
    case Con{DiscLeadOther{}, rest}:
      discovery_answered_step(rest, seen_lead)
    case Con{DiscUserAnswer{}, rest}:
      match seen_lead:
        case True{}:
          True{}
        case False{}:
          discovery_answered_step(rest, False{})
    case Con{DiscRelayOrEmpty{}, rest}:
      discovery_answered_step(rest, seen_lead)
    case Con{DiscSystem{}, rest}:
      discovery_answered_step(rest, seen_lead)

def discovery_user_answered_lead(msgs: List<&2, DiscoveryMsgKind>) -> Bool:
  discovery_answered_step(msgs, False{})

# Mirrors `discoveryCanStartSynthesis()` in `src/shared/projectDiscovery.ts`.
def discovery_can_start_synthesis(is_discovery: Bool, running: Bool, user_answered_lead: Bool) -> Bool:
  match is_discovery running user_answered_lead:
    case True{} False{} True{}:
      True{}
    case _ _ _:
      False{}

# Mirrors `discoveryBarActionAllowed()` in `src/shared/projectDiscovery.ts`.
def discovery_bar_action_allowed(
  is_discovery: Bool,
  connected: Bool,
  running: Bool,
  user_answered_lead: Bool,
  has_existing_synthesis: Bool
) -> Bool:
  match is_discovery connected running user_answered_lead has_existing_synthesis:
    case True{} True{} _ _ True{}:
      True{}
    case True{} True{} False{} True{} False{}:
      True{}
    case _ _ _ _ _:
      False{}

# Mirrors `projectClarificationBlocksPlan()` in `src/shared/projectDiscovery.ts`.
def project_clarification_blocks_plan(
  start_clarify: Bool,
  has_exec_tasks: Bool,
  has_discovery: Bool,
  any_discovery_answered: Bool
) -> Bool:
  match has_exec_tasks any_discovery_answered:
    case True{} _:
      False{}
    case False{} True{}:
      False{}
    case False{} False{}:
      Bool.or(start_clarify, has_discovery)

# Mirrors `discoveryShowsFollowUpRoute()` in `src/shared/projectDiscovery.ts` and `followUpSources()`.
# A single-lead requirements-clarification chat has no team to switch to, so the follow-up route bar is omitted.
def discovery_shows_follow_up_route(is_discovery: Bool, multi_member: Bool) -> Bool:
  match is_discovery multi_member:
    case True{} False{}:
      False{}
    case _ _:
      True{}

# Hierarchical project progress model (`src/shared/projectProgress.ts`, `Orchestrator.taskBoard()`,
# `Orchestrator.projectTaskProgress()`, `ProjectProgress` in `TaskBoard.tsx`, `SidebarGroups.tsx`).
#
# Execution tasks (excluding discovery chats) are the primary unit of project progress. Cards created
# dynamically during execution contribute bounded sub-progress for unfinished tasks, and 100% completion
# is permitted ONLY when at least one execution task exists, every execution task is complete, no
# unassigned card remains unfinished, and no project plan or adjustment apply is pending.

# Mirrors `taskProgressDone()` in `src/shared/projectProgress.ts`:
# An execution task counts as complete for project progress ONLY when it is not a discovery chat,
# not held waiting on dependencies/opening, not stalled, finished (`task_finished` on the server),
# and has no unfinished assigned cards (`todo` / `doing` / `blocked`).
def task_progress_done(
  is_discovery: Bool,
  held: Bool,
  stalled: Bool,
  finished: Bool,
  has_unfinished_cards: Bool
) -> Bool:
  match is_discovery held stalled finished has_unfinished_cards:
    case False{} False{} False{} True{} False{}:
      True{}
    case _ _ _ _ _:
      False{}

type TaskProgressBucket is Data:
  TaskBucketDone{}
  TaskBucketAttention{}
  TaskBucketActive{}
  TaskBucketPending{}

# Mirrors `classifyTaskProgress()` in `src/shared/projectProgress.ts`:
# Partitions every execution task into mutually-exclusive display buckets:
# done > attention (decision/review/stalled/error/blocked card) > active (running/started/doing or done card) > pending.
def classify_task_progress(is_done: Bool, needs_attention: Bool, is_active: Bool) -> TaskProgressBucket:
  match is_done needs_attention is_active:
    case True{} _ _:
      TaskBucketDone{}
    case False{} True{} _:
      TaskBucketAttention{}
    case False{} False{} True{}:
      TaskBucketActive{}
    case False{} False{} False{}:
      TaskBucketPending{}

def is_task_bucket_done(b: TaskProgressBucket) -> Bool:
  match b:
    case TaskBucketDone{}:
      True{}
    case TaskBucketAttention{}:
      False{}
    case TaskBucketActive{}:
      False{}
    case TaskBucketPending{}:
      False{}

# Mirrors `projectAllowsComplete()` in `src/shared/projectProgress.ts`:
# A project may report 100% completion ONLY when it has execution tasks, every execution task is done,
# no unassigned card is unfinished, and no plan (`planning`/`proposed`/`starting`) or adjustment apply is pending.
def project_progress_allows_complete(
  has_exec_tasks: Bool,
  all_exec_done: Bool,
  has_incomplete_unassigned: Bool,
  plan_pending: Bool
) -> Bool:
  match has_exec_tasks all_exec_done has_incomplete_unassigned plan_pending:
    case True{} True{} False{} False{}:
      True{}
    case _ _ _ _:
      False{}

type ProjectProgressPhase is Data:
  PhaseActive{}
  PhasePlanning{}
  PhasePlanReview{}
  PhaseClarifying{}
  PhaseNoTasks{}

# Mirrors `projectProgressPhase()` in `src/shared/projectProgress.ts`:
# Determines whether the progress bar shows active execution progress (`PhaseActive`) or a pre-execution
# phase label without a percentage (`PhasePlanning`, `PhasePlanReview`, `PhaseClarifying`, `PhaseNoTasks`).
def project_progress_phase(
  has_exec_tasks: Bool,
  plan_working: Bool,
  plan_proposed: Bool,
  has_discovery: Bool
) -> ProjectProgressPhase:
  match has_exec_tasks plan_working plan_proposed has_discovery:
    case True{} _ _ _:
      PhaseActive{}
    case False{} True{} _ _:
      PhasePlanning{}
    case False{} False{} True{} _:
      PhasePlanReview{}
    case False{} False{} False{} True{}:
      PhaseClarifying{}
    case False{} False{} False{} False{}:
      PhaseNoTasks{}

def is_progress_phase_active(p: ProjectProgressPhase) -> Bool:
  match p:
    case PhaseActive{}:
      True{}
    case PhasePlanning{}:
      False{}
    case PhasePlanReview{}:
      False{}
    case PhaseClarifying{}:
      False{}
    case PhaseNoTasks{}:
      False{}

# Collapsible project goal on the project home page (`projectGoalFolds()` and `projectGoalShowsToggle()` in
# `src/web/taskGroups.ts`): folds past 5 lines behind "Show full goal", like folded member replies in chat.
def project_goal_folds(has_goal: Bool, exceeds_lines: Bool, opened: Bool) -> Bool:
  match has_goal exceeds_lines opened:
    case True{} True{} False{}:
      True{}
    case _ _ _:
      False{}

def project_goal_shows_toggle(has_goal: Bool, exceeds_lines: Bool) -> Bool:
  Bool.and(has_goal, exceeds_lines)

# Ask the Project (read-only lead member Q&A & task routing, `src/shared/projectAsk.ts`):
# The project message composer ALWAYS defaults to read-only Q&A with the lead member so questions on
# the project page appear in Project Messages and never silently broadcast or wake execution tasks.
type MessageRecipientKind is Data:
  TargetAskLead{}
  TargetAllTasks{}
  TargetNamedTask{}

def default_message_target(has_tasks: Bool, any_task_active: Bool) -> MessageRecipientKind:
  TargetAskLead{}

def composer_broadcast_idle_hint(target: MessageRecipientKind, any_task_active: Bool) -> Bool:
  match target any_task_active:
    case TargetAllTasks{} False{}:
      True{}
    case _ _:
      False{}

# Submitting the composer may wake a task ONLY when targeting a specific existing task:
# asking the lead member (`TargetAskLead`) and broadcasting to all tasks (`TargetAllTasks`) NEVER wake any task.
def composer_submit_wakes_task(target: MessageRecipientKind, recipient_exists: Bool) -> Bool:
  match target recipient_exists:
    case TargetNamedTask{} True{}:
      True{}
    case _ _:
      False{}

# Auto-opening the lead member's answer panel after submitting the project page's message composer
# (`projectAskAutoOpensPanel` in `src/shared/projectAsk.ts`):
# opens the answer progress panel directly ONLY when submitting an Ask-the-Project question
# (`TargetAskLead`) that succeeded while still on the same project visit with a matching project
# and non-empty ask thread id. Messages to tasks, failed submits, stale/switched-project responses,
# and missing thread ids NEVER open the panel.
def project_ask_auto_opens_panel(
  target: MessageRecipientKind,
  succeeded: Bool,
  same_session: Bool,
  same_project: Bool,
  has_ask_id: Bool
) -> Bool:
  match target succeeded same_session same_project has_ask_id:
    case TargetAskLead{} True{} True{} True{} True{}:
      True{}
    case _ _ _ _ _:
      False{}

# Only an existing, non-discovery execution task in the same project may be suggested as a route target.
def ask_route_target_allowed(exists: Bool, is_discovery: Bool) -> Bool:
  match exists is_discovery:
    case True{} False{}:
      True{}
    case _ _:
      False{}

# A follow-up route from Ask the Project wakes a task ONLY when the user explicitly confirms
# AND the target is an existing, non-discovery execution task in the same project.
def ask_route_wakes_task(user_confirmed: Bool, exists: Bool, is_discovery: Bool) -> Bool:
  Bool.and(user_confirmed, ask_route_target_allowed(exists, is_discovery))

# A suggested Project Adjustment review from Ask the Project starts ONLY when the user explicitly confirms,
# the lead reply included a valid adjustment suggestion, and no adjustment review/apply/retry is active.
def ask_adjustment_starts_review(
  user_confirmed: Bool,
  has_suggestion: Bool,
  adjustment_busy_or_retry: Bool
) -> Bool:
  match user_confirmed has_suggestion adjustment_busy_or_retry:
    case True{} True{} False{}:
      True{}
    case _ _ _:
      False{}

# Whether a `task_messages` row is visible to (delivered to or counted as waiting for) a project task thread:
# user-addressed (`to_user`), lead-addressed (`to_lead`), held, and self-sent messages are NEVER delivered to tasks.
def task_message_visible_to_thread(
  to_user: Bool,
  to_lead: Bool,
  held: Bool,
  is_self: Bool,
  is_broadcast: Bool,
  targets_thread: Bool
) -> Bool:
  match to_user to_lead held is_self:
    case False{} False{} False{} False{}:
      Bool.or(is_broadcast, targets_thread)
    case _ _ _ _:
      False{}

# Requirements-clarification (`discovery`) chats are not execution tasks and NEVER receive project messages
# (`taskMessagesFor`, `taskWaiting`, `pendingTaskWake`, `pendingTaskWakeThreads`).
# Mirrors `taskMessageVisibleToRecipient()` in `src/shared/projectAsk.ts`.
def task_message_visible_to_recipient(
  recipient_is_discovery: Bool,
  to_user: Bool,
  to_lead: Bool,
  held: Bool,
  is_self: Bool,
  is_broadcast: Bool,
  targets_thread: Bool
) -> Bool:
  match recipient_is_discovery:
    case True{}:
      False{}
    case False{}:
      task_message_visible_to_thread(to_user, to_lead, held, is_self, is_broadcast, targets_thread)

# A background Ask-the-Project run may commit its answer/error to SQLite ONLY when it is still the active
# run for its thread, the server/project is not shutting down or deleting, the group is still a project,
# and the target agent message is still in `streaming` state.
def project_ask_commit_allowed(
  is_current_run: Bool,
  not_closing_or_deleting: Bool,
  group_is_project: Bool,
  msg_still_streaming: Bool
) -> Bool:
  match is_current_run not_closing_or_deleting group_is_project msg_still_streaming:
    case True{} True{} True{} True{}:
      True{}
    case _ _ _ _:
      False{}

# A follow-up turn on an existing Ask-the-Project thread may start ONLY when the thread exists in the
# same project, no answer is currently streaming in that thread, the lead member is not paused, and
# neither the server nor the project is shutting down/deleting.
def project_ask_can_send(
  thread_exists: Bool,
  same_project: Bool,
  is_streaming: Bool,
  lead_paused: Bool,
  closing_or_deleting: Bool
) -> Bool:
  match thread_exists same_project is_streaming lead_paused closing_or_deleting:
    case True{} True{} False{} False{} False{}:
      True{}
    case _ _ _ _ _:
      False{}

# Project Messages time sorting (`defaultProjectMessageSort`, `projectMessageTimeOrder` in `src/shared/projectAsk.ts`):
# defaults to newest first (`MsgSortNewest`), and supports switching to oldest first (`MsgSortOldest`).
type MsgSort is Data:
  MsgSortNewest{}
  MsgSortOldest{}

def default_message_sort() -> MsgSort:
  MsgSortNewest{}

type MsgCmp is Data:
  CmpLt{}
  CmpEq{}
  CmpGt{}

def flip_cmp(c: MsgCmp) -> MsgCmp:
  match c:
    case CmpLt{}:
      CmpGt{}
    case CmpEq{}:
      CmpEq{}
    case CmpGt{}:
      CmpLt{}

def project_message_time_order(sort: MsgSort, ts_cmp: MsgCmp, seq_cmp: MsgCmp) -> MsgCmp:
  match sort ts_cmp:
    case MsgSortNewest{} CmpEq{}:
      flip_cmp(seq_cmp)
    case MsgSortNewest{} other:
      flip_cmp(other)
    case MsgSortOldest{} CmpEq{}:
      seq_cmp
    case MsgSortOldest{} other:
      other

# Ask-the-Project live SSE streaming invariants (`projectAskApplyDelta`, `projectAskMergeMessage` in `src/shared/projectAsk.ts`):
type AskMsgStatus is Data:
  AskStreaming{}
  AskDone{}
  AskError{}
  AskAborted{}

type AskMergeChoice is Data:
  MergeKeepPrev{}
  MergeTakeNext{}
  MergeTakeNextKeepPrevText{}

# A live SSE text delta may update a message ONLY when it is still `streaming` and its id matches.
def project_ask_apply_delta(status: AskMsgStatus, id_matches: Bool) -> Bool:
  match status id_matches:
    case AskStreaming{} True{}:
      True{}
    case _ _:
      False{}

# Monotonic snapshot merge for Ask-the-Project messages:
# - Never regress a terminal message (`done` / `error` / `aborted`) back to `streaming`.
# - Never shorten live streamed text when both snapshots are `streaming`.
def project_ask_merge_message(
  prev: AskMsgStatus,
  next: AskMsgStatus,
  prev_longer: Bool
) -> AskMergeChoice:
  match prev next prev_longer:
    case AskDone{} AskStreaming{} _:
      MergeKeepPrev{}
    case AskError{} AskStreaming{} _:
      MergeKeepPrev{}
    case AskAborted{} AskStreaming{} _:
      MergeKeepPrev{}
    case AskStreaming{} AskStreaming{} True{}:
      MergeTakeNextKeepPrevText{}
    case _ _ _:
      MergeTakeNext{}

# Ask-the-Project upload & edit-and-resend invariants (`projectAskHasContent`, `projectAskCanEdit`,
# `projectAskUploadsAllowed`, `projectAskToolless` in `src/shared/projectAsk.ts`):

# An Ask-the-Project question (initial, follow-up, or edited) is non-empty iff it has text or attachments.
def project_ask_has_content(has_text: Bool, has_attachments: Bool) -> Bool:
  Bool.or(has_text, has_attachments)

# Editing and re-asking a prior user question in an Ask-the-Project thread requires: the thread exists in
# the same project, the target message is a user message in that thread, no answer is streaming, the lead
# member is not paused, the server/project is not closing or deleting, and the resulting message has content.
def project_ask_can_edit(
  thread_exists: Bool,
  same_project: Bool,
  target_is_user: Bool,
  is_streaming: Bool,
  lead_paused: Bool,
  closing_or_deleting: Bool,
  has_content: Bool
) -> Bool:
  match thread_exists same_project target_is_user is_streaming lead_paused closing_or_deleting has_content:
    case True{} True{} True{} False{} False{} False{} True{}:
      True{}
    case _ _ _ _ _ _ _:
      False{}

# Per-thread upload isolation: ONLY an Ask-the-Project run for the exact owning project and ask thread that
# actually has uploaded attachments may mount a staged read-only copy of those attachments. Every other run
# (chats, execution tasks, global Ask-the-Lead, other projects, sibling ask threads, or attachment-free asks)
# is strictly denied.
def project_ask_uploads_allowed(
  is_project_ask: Bool,
  same_project: Bool,
  same_thread: Bool,
  has_attachments: Bool
) -> Bool:
  match is_project_ask same_project same_thread has_attachments:
    case True{} True{} True{} True{}:
      True{}
    case _ _ _ _:
      False{}

# Toolless mode on sub-model CLIs is allowed ONLY when there is no project folder, no goal attachments,
# and no user-uploaded ask attachments to inspect.
def project_ask_toolless(
  is_sub_model: Bool,
  has_project_folder: Bool,
  has_goal_files: Bool,
  has_uploads: Bool
) -> Bool:
  match is_sub_model has_project_folder has_goal_files has_uploads:
    case True{} False{} False{} False{}:
      True{}
    case _ _ _ _:
      False{}

# Discovery bar display mode (`discoveryBarMode` in `src/shared/projectDiscovery.ts`):
# Active brief synthesis takes precedence; otherwise a pending initial plan (`planning`, `starting`,
# `proposed`) replaces the initial "Finalize goal & plan tasks" CTA so users are never misled into
# clicking it again after already finalizing.
type DiscoverySynthOpt is Data:
  DiscSynthNone{}
  DiscSynthRunning{}
  DiscSynthReady{}
  DiscSynthFailed{}

type DiscoveryPlanOpt is Data:
  DiscPlanNone{}
  DiscPlanPlanning{}
  DiscPlanStarting{}
  DiscPlanProposed{}
  DiscPlanFailed{}

type DiscoveryBarMode is Data:
  BarSynthesizing{}
  BarReady{}
  BarFailed{}
  BarPlanPlanning{}
  BarPlanStarting{}
  BarPlanProposed{}
  BarWithTasks{}
  BarInitial{}

def discovery_bar_mode(
  synth: DiscoverySynthOpt,
  plan: DiscoveryPlanOpt,
  has_exec_tasks: Bool
) -> DiscoveryBarMode:
  match synth:
    case DiscSynthRunning{}:
      BarSynthesizing{}
    case DiscSynthReady{}:
      BarReady{}
    case DiscSynthFailed{}:
      BarFailed{}
    case DiscSynthNone{}:
      match plan:
        case DiscPlanPlanning{}:
          BarPlanPlanning{}
        case DiscPlanStarting{}:
          BarPlanStarting{}
        case DiscPlanProposed{}:
          BarPlanProposed{}
        case _:
          match has_exec_tasks:
            case True{}:
              BarWithTasks{}
            case False{}:
              BarInitial{}

# --- RFC-002 (B5, B6) cross-thread wake coalescing, rate-limiting & reply-timeout models ---

type WakeDecisionKind is Data:
  WakeNow{}
  WakeDelay{}

# Mirrors `decideTaskWake()` in `src/shared/taskWake.ts`:
# - User board messages (`by_user`) always bypass batching & rate limit (`WakeNow`).
# - Otherwise rate-limit exhaustion (`under_window_cap == False`) defers (`WakeDelay`).
# - Within cap: non-zero batch window defers normal task-messages to coalesce, while immediate/reminder/retry runs now.
def decide_task_wake_kind(
  by_user: Bool,
  approved: Bool,
  under_window_cap: Bool,
  batch_zero: Bool
) -> WakeDecisionKind:
  match by_user approved:
    case True{} _:
      WakeNow{}
    case False{} True{}:
      WakeNow{}
    case False{} False{}:
      match under_window_cap batch_zero:
        case False{} _:
          WakeDelay{}
        case True{} True{}:
          WakeNow{}
        case True{} False{}:
          WakeDelay{}

# Mirrors `replyTimeoutStep()` one-shot hand-back guarantee (RFC-002 B5):
# A timed-out `expect-reply` hands back the sender AT MOST ONCE and never if already resolved.
def reply_timeout_hands_back_once(timed_out: Bool, already_handed: Bool, resolved: Bool) -> Bool:
  Bool.and(timed_out, Bool.and(Bool.not(already_handed), Bool.not(resolved)))

# Single discovery-chat reuse invariant (`discoveryClarifyAction` in `src/shared/projectDiscovery.ts`):
# A project that already has a discovery chat NEVER creates a second discovery chat when re-clarifying
# from a proposed PlanCard or re-invoking clarify; it reuses the existing chat (posting a plan follow-up
# only when pivoting from a plan that carries direction, assumptions, or open questions).
type DiscoveryClarifyAction is Data:
  ClarifyCreateNew{}
  ClarifyReuseOnly{}
  ClarifyReuseFollowUp{}

def discovery_clarify_action(
  has_existing: Bool,
  from_plan: Bool,
  has_plan_context: Bool
) -> DiscoveryClarifyAction:
  match has_existing from_plan has_plan_context:
    case False{} _ _:
      ClarifyCreateNew{}
    case True{} True{} True{}:
      ClarifyReuseFollowUp{}
    case True{} _ _:
      ClarifyReuseOnly{}

# Composer visibility for completed discovery chats (`discoveryShowsComposer` in `src/shared/projectDiscovery.ts`):
# Once a project requirements-clarification (`discovery`) chat reaches `BarWithTasks` (execution tasks exist)
# and has no active turn or held workspace (`active == False`), the chat composer and re-run controls are omitted.
# Non-discovery chats, non-completed discovery modes, and active turns keep the composer visible.
def discovery_shows_composer(
  is_discovery: Bool,
  mode: DiscoveryBarMode,
  active: Bool
) -> Bool:
  match is_discovery:
    case False{}:
      True{}
    case True{}:
      match mode:
        case BarWithTasks{}:
          active
        case _:
          True{}

# Mirrors `discoveryIsCompleted()` in `src/shared/projectDiscovery.ts`:
# A requirements-clarification (`discovery`) chat is a completed read-only record (matching ChatView's
# "Requirements clarified" banner) iff it is a discovery chat in `BarWithTasks` mode (execution tasks exist,
# no active brief synthesis or pending initial plan) and has no active run, queued message, or pending decision.
def discovery_is_completed(
  is_discovery: Bool,
  mode: DiscoveryBarMode,
  active: Bool
) -> Bool:
  match is_discovery:
    case False{}:
      False{}
    case True{}:
      match mode:
        case BarWithTasks{}:
          Bool.not(active)
        case _:
          False{}

# Mirrors `adjustmentJumpAlign()` in `src/web/taskGroups.ts`:
# Jumping to `#<id>-adjustments` centers the panel in the visible scrollport whenever its height is
# positive and fits within the positive scrollport height, falling back to `JumpStart` only when
# the panel is taller than the scrollport (or dimensions are non-positive) so its heading stays visible.
type AdjustmentJumpAlign is Data:
  JumpCenter{}
  JumpStart{}

def adjustment_jump_align(
  panel_positive: Bool,
  view_positive: Bool,
  panel_fits_view: Bool
) -> AdjustmentJumpAlign:
  match panel_positive view_positive panel_fits_view:
    case True{} True{} True{}:
      JumpCenter{}
    case _ _ _:
      JumpStart{}

# Mirrors `adjustmentJumpFollowsResize()` in `src/web/taskGroups.ts`:
# Async layout-shift re-centering stays active only while the panel is visible and before the user interacts.
def adjustment_jump_follows_resize(panel_hidden: Bool, user_interacted: Bool) -> Bool:
  match panel_hidden user_interacted:
    case False{} False{}:
      True{}
    case _ _:
      False{}

# Mirrors `pendingMessagesExpanded()` in `src/web/taskGroups.ts`:
# Pending `to-user` messages expand beyond the preview slice when the user expanded them OR when a
# targeted `pendingSeq` from the notification inbox sits beyond the preview slice.
def pending_messages_expanded(
  user_expanded: Bool,
  has_target: Bool,
  target_beyond_preview: Bool
) -> Bool:
  match user_expanded has_target target_beyond_preview:
    case True{} _ _:
      True{}
    case False{} True{} True{}:
      True{}
    case False{} _ _:
      False{}

# Mirrors `attentionHref()` in `src/web/inbox.ts`:
# Clicking a `to-user` or `ledger-review` item in the notification inbox ALWAYS routes to the project's
# For me to handle section (with its seq or ledger entry id when present), NEVER the source conversation
# even when `has_conv == True`.
type AttentionRouteKind is Data:
  AttnToUser{}
  AttnLedgerReview{}
  AttnAdjustments{}
  AttnBrief{}
  AttnSkillReview{}
  AttnOther{}

type AttentionTarget is Data:
  TargetPendingWithSeq{}
  TargetPendingWithLedger{}
  TargetPending{}
  TargetAdjustments{}
  TargetBrief{}
  TargetLeadDistill{}
  TargetChat{}
  TargetProject{}
  TargetLeadSettings{}

def attention_target(
  kind: AttentionRouteKind,
  has_group: Bool,
  has_conv: Bool,
  has_item_id: Bool
) -> AttentionTarget:
  match kind has_group has_conv has_item_id:
    case AttnToUser{} True{} _ True{}:
      TargetPendingWithSeq{}
    case AttnToUser{} True{} _ False{}:
      TargetPending{}
    case AttnLedgerReview{} True{} _ True{}:
      TargetPendingWithLedger{}
    case AttnLedgerReview{} True{} _ False{}:
      TargetPending{}
    case AttnAdjustments{} True{} _ _:
      TargetAdjustments{}
    case AttnBrief{} _ True{} _:
      TargetBrief{}
    case AttnSkillReview{} _ _ _:
      TargetLeadDistill{}
    case _ _ True{} _:
      TargetChat{}
    case _ True{} False{} _:
      TargetProject{}
    case _ False{} False{} _:
      TargetLeadSettings{}

# --- Project-page Ask-the-Lead discovery, auto-open, contextual diagnosis & cross-reload unread ---
# Mirrors `projectAskButtonStatus`, `projectAskHeaderOpenTarget`, `projectAskAutoOpensPanel`,
# `projectAskScenario`, `projectAskShowsDiagnose`, `projectAskEntryWakesTask`,
# `projectAskIsUnread`, and `projectAskSeenAdvances` in `src/shared/projectAsk.ts`.

type ProjectAskTerminal is Data:
  PAskTermNone{}
  PAskTermDone{}
  PAskTermError{}
  PAskTermAborted{}

type ProjectAskBtnStatus is Data:
  PAskBtnIdle{}
  PAskBtnStreaming{}
  PAskBtnUnreadDone{}
  PAskBtnUnreadError{}

# Header Ask-the-Lead button status:
# - Any live streaming ask takes priority (`PAskBtnStreaming`).
# - Otherwise, an unread terminal answer while the panel is not viewing it surfaces `PAskBtnUnreadDone`
#   (for `done`) or `PAskBtnUnreadError` (for `error`), never for `aborted` or `none`.
def project_ask_button_status(
  has_streaming: Bool,
  latest_terminal: ProjectAskTerminal,
  unread: Bool,
  viewing_latest: Bool
) -> ProjectAskBtnStatus:
  match has_streaming:
    case True{}:
      PAskBtnStreaming{}
    case False{}:
      match latest_terminal unread viewing_latest:
        case PAskTermDone{} True{} False{}:
          PAskBtnUnreadDone{}
        case PAskTermError{} True{} False{}:
          PAskBtnUnreadError{}
        case _ _ _:
          PAskBtnIdle{}

type ProjectAskOpenTarget is Data:
  PAskOpenStreaming{}
  PAskOpenLatest{}
  PAskOpenNew{}

# Clicking the project header "Ask lead" button opens the active streaming thread first, else the most
# recently updated thread, else blank new-question mode when the project has no ask history yet.
def project_ask_header_open_target(has_streaming: Bool, has_history: Bool) -> ProjectAskOpenTarget:
  match has_streaming has_history:
    case True{} _:
      PAskOpenStreaming{}
    case False{} True{}:
      PAskOpenLatest{}
    case False{} False{}:
      PAskOpenNew{}

type ProjectAskPhase is Data:
  PAskPhaseClarifying{}
  PAskPhasePlanning{}
  PAskPhasePlanReview{}
  PAskPhaseEmpty{}
  PAskPhaseActive{}

type ProjectAskScenario is Data:
  PAskScenClarifying{}
  PAskScenPlanning{}
  PAskScenTrouble{}
  PAskScenComplete{}
  PAskScenActive{}

# Context-aware starter chip scenario classifier on the project page.
def project_ask_scenario(
  phase: ProjectAskPhase,
  has_trouble: Bool,
  is_complete: Bool
) -> ProjectAskScenario:
  match phase:
    case PAskPhaseClarifying{}:
      PAskScenClarifying{}
    case PAskPhasePlanning{}:
      PAskScenPlanning{}
    case PAskPhasePlanReview{}:
      PAskScenPlanning{}
    case PAskPhaseEmpty{}:
      PAskScenPlanning{}
    case PAskPhaseActive{}:
      match has_trouble is_complete:
        case True{} _:
          PAskScenTrouble{}
        case False{} True{}:
          PAskScenComplete{}
        case False{} False{}:
          PAskScenActive{}

# Contextual "Ask lead to diagnose blockers" shortcut in Project Progress appears ONLY when the project
# has active execution tasks (`PAskPhaseActive`) AND a concrete blocker/stall/failure signal (`has_trouble`).
def project_ask_shows_diagnose(phase: ProjectAskPhase, has_trouble: Bool) -> Bool:
  match phase has_trouble:
    case PAskPhaseActive{} True{}:
      True{}
    case _ _:
      False{}

type ProjectAskEntry is Data:
  PAskEntryHeader{}
  PAskEntryQuickBar{}
  PAskEntryStarterChip{}
  PAskEntryDiagnose{}
  PAskEntryPrioritize{}
  PAskEntryComposerAsk{}

# Every Ask-the-Project entry point is strictly read-only and NEVER wakes execution tasks.
def project_ask_entry_wakes_task(entry: ProjectAskEntry) -> Bool:
  match entry:
    case PAskEntryHeader{}:
      False{}
    case PAskEntryQuickBar{}:
      False{}
    case PAskEntryStarterChip{}:
      False{}
    case PAskEntryDiagnose{}:
      False{}
    case PAskEntryPrioritize{}:
      False{}
    case PAskEntryComposerAsk{}:
      False{}

# Cross-reload unread state for a project's Ask-the-Lead history: unread iff a terminal ask exists,
# its `updatedAt` is strictly newer than the browser's stored seen timestamp, and the user is not
# currently viewing it in the open side panel.
def project_ask_is_unread(
  has_terminal: Bool,
  updated_after_seen: Bool,
  viewing_now: Bool
) -> Bool:
  match has_terminal updated_after_seen viewing_now:
    case True{} True{} False{}:
      True{}
    case _ _ _:
      False{}

# Strict natural-number ordering for monotonic persisted seen timestamp updates:
# `seen[groupId]` advances iff `next > prev` (never regresses, never advances on equal timestamps).
def project_ask_seen_advances(next: Nat, prev: Nat) -> Bool:
  match next prev:
    case 0n _:
      False{}
    case 1n+next_p 0n:
      True{}
    case 1n+next_p 1n+prev_p:
      project_ask_seen_advances(next_p, prev_p)

# Mirrors `adjustmentReviewTimeoutMs()` in `src/server/projectAdjustments.ts`:
# a project adjustment review follows the configured turn timeout (`turnTimeoutMinutes * 60_000`)
# rather than a short hardcoded cutoff, falls back to the default turn timeout when missing or
# invalid (non-positive / non-finite), and clamps values above Node's 32-bit signed `setTimeout`
# limit (`MAX_ADJUSTMENT_TIMEOUT_MS = 2_147_483_647`) so timers can never overflow into 1 ms.
type AdjustmentTimeoutInput is Data:
  AdjTimeoutMissing{}
  AdjTimeoutNonPositive{}
  AdjTimeoutWithinLimit{}
  AdjTimeoutOverLimit{}

type AdjustmentTimeoutOutcome is Data:
  AdjTimeoutUseDefault{}
  AdjTimeoutUseConfigured{}
  AdjTimeoutClampMax{}

def adjustment_review_timeout(input: AdjustmentTimeoutInput) -> AdjustmentTimeoutOutcome:
  match input:
    case AdjTimeoutMissing{}:
      AdjTimeoutUseDefault{}
    case AdjTimeoutNonPositive{}:
      AdjTimeoutUseDefault{}
    case AdjTimeoutWithinLimit{}:
      AdjTimeoutUseConfigured{}
    case AdjTimeoutOverLimit{}:
      AdjTimeoutClampMax{}

# Mirrors `adjustmentCanRequest()` in `src/web/adjustmentEdit.ts`:
# the user can request, retry, or refine a project adjustment whenever there is no active plan
# (`AdjNone`), a previous review failed (`AdjFailed`), or a proposal is unreserved (`AdjProposed`
# with `has_launch = False`), and NEVER while clarification awaits an answer, while a reserved
# batch has pending/retryable openings (`has_launch = True`), or while a review/apply is active.
def adjustment_can_request(
  state: AdjustmentState,
  has_launch: Bool,
  clarification_pending: Bool
) -> Bool:
  match state has_launch clarification_pending:
    case _ _ True{}:
      False{}
    case _ True{} False{}:
      False{}
    case AdjNone{} False{} False{}:
      True{}
    case AdjFailed{} False{} False{}:
      True{}
    case AdjProposed{} False{} False{}:
      True{}
    case AdjPlanning{} False{} False{}:
      False{}
    case AdjApplying{} False{} False{}:
      False{}

# Mirrors `persistedAdjustmentRequest()` in `src/server/projectAdjustments.ts`:
# only a non-empty user-entered request on a manual review (`automatic = False`) is persisted on
# `ProjectAdjustmentPlan` for reload/retry recovery; automatic background reviews never persist
# their internal prompts.
def adjustment_persists_request(automatic: Bool, has_request: Bool) -> Bool:
  match automatic has_request:
    case False{} True{}:
      True{}
    case _ _:
      False{}

# Mirrors `projectAskDeleteAllowed()` in `src/shared/projectAsk.ts`:
# Deleting a persisted Ask-the-Project thread is permitted ONLY when it exists and belongs to the requested project.
def project_ask_delete_allowed(exists: Bool, same_project: Bool) -> Bool:
  match exists same_project:
    case True{} True{}:
      True{}
    case _ _:
      False{}

# Mirrors `adjustmentRestoredRequest()` in `src/web/adjustmentEdit.ts`:
# restores the persisted manual request into the input box ONLY when the plan is `AdjFailed`,
# carries a saved request, and the user has not already typed text in the current tab.
def adjustment_restores_request(
  state: AdjustmentState,
  has_saved_request: Bool,
  input_has_text: Bool
) -> Bool:
  match state has_saved_request input_has_text:
    case AdjFailed{} True{} False{}:
      True{}
    case _ _ _:
      False{}

# Kinds of proposed project adjustments (`ProjectAdjustment['kind']` in `src/shared/types.ts`).
type AdjustmentKind is Data:
  AdjAdd{}
  AdjReopen{}
  AdjPurpose{}
  AdjMessage{}
  AdjGoal{}
  AdjBrief{}

# Mirrors `shouldAutoApplyAdjustments()` in `src/server/projectAdjustments.ts`:
# automatic background adjustment reviews (`activity`, `quiescent`, `changedGoal`) auto-apply
# eligible task adjustments ONLY when the project runs in `ReviewAuto` mode and the review is
# not an initial group-conversion review (`initial = False`). Manual reviews and `ReviewManual`
# projects always wait for explicit user confirmation.
def adjustment_auto_applies(
  mode: TaskReviewMode,
  automatic: Bool,
  initial: Bool
) -> Bool:
  match mode automatic initial:
    case ReviewAuto{} True{} False{}:
      True{}
    case _ _ _:
      False{}

# Mirrors `canAutoApplyAdjustmentItem()` in `src/server/projectAdjustments.ts`:
# autonomous adjustment auto-apply may apply board/task execution items (`add`, `reopen`, `message`,
# and `purpose` on tasks whose purpose is not user-owned), and NEVER auto-applies `goal`, `brief`,
# or a `purpose` targeting a user-owned purpose (preserving `may_write_project_goal` and
# `write_owned_field`).
def adjustment_item_auto_applicable(
  kind: AdjustmentKind,
  purpose_by_user: Bool
) -> Bool:
  match kind purpose_by_user:
    case AdjGoal{} _:
      False{}
    case AdjBrief{} _:
      False{}
    case AdjPurpose{} True{}:
      False{}
    case _ _:
      True{}

# Combined gate for whether one adjustment item may auto-apply without explicit user confirmation.
def auto_apply_item_permitted(
  mode: TaskReviewMode,
  automatic: Bool,
  initial: Bool,
  kind: AdjustmentKind,
  purpose_by_user: Bool
) -> Bool:
  Bool.and(adjustment_auto_applies(mode, automatic, initial), adjustment_item_auto_applicable(kind, purpose_by_user))

# --- Cross-project links, shared ledger surface, and Lead-to-Lead relays ----------------------

type ProjectLinkRel is Data:
  RelDependsOn{}
  RelPeer{}
  RelReference{}

type LinkDirection is Data:
  DirOutgoing{}
  DirIncoming{}
  DirPeer{}

type CrossProjectIntent is Data:
  XpQuestion{}
  XpNotice{}
  XpRequest{}

type CrossProjectOrigin is Data:
  XpUser{}
  XpLead{}
  XpTask{}
  XpSystem{}

type CrossProjectSendOutcome is Data:
  XpReject{}
  XpHold{}
  XpHandBack{}
  XpSkip{}
  XpSend{}

type CrossProjectTargetOutcome is Data:
  XpAutoAnswer{}
  XpDeliverOnly{}
  XpProposeAdjustment{}
  XpTargetHandBack{}

type LedgerVisState is Data:
  LvActive{}
  LvPending{}
  LvArchived{}

# Mirrors `canCreateProjectLink()` in `src/shared/crossProject.ts`.
def can_create_project_link(
  same_project: Bool,
  from_is_project: Bool,
  to_is_project: Bool,
  already_linked: Bool,
  under_limit: Bool,
  closes_depends_cycle: Bool
) -> Bool:
  match same_project from_is_project to_is_project already_linked under_limit closes_depends_cycle:
    case False{} True{} True{} False{} True{} False{}:
      True{}
    case _ _ _ _ _ _:
      False{}

# Mirrors `ledgerEntryExternallyVisible()` in `src/shared/projectLedger.ts`:
# ONLY `active` entries explicitly marked `shared = True` appear on the external surface.
def ledger_entry_externally_visible(state: LedgerVisState, shared: Bool) -> Bool:
  match state shared:
    case LvActive{} True{}:
      True{}
    case _ _:
      False{}

# Mirrors `crossProjectLinkAllowsIntent()` in `src/shared/crossProject.ts`.
def cross_project_link_allows_intent(
  rel: ProjectLinkRel,
  dir: LinkDirection,
  intent: CrossProjectIntent,
  origin: CrossProjectOrigin
) -> Bool:
  match rel dir intent origin:
    case RelDependsOn{} _ _ _:
      True{}
    case RelPeer{} _ _ _:
      True{}
    case RelReference{} _ _ XpUser{}:
      True{}
    case RelReference{} DirOutgoing{} XpQuestion{} _:
      True{}
    case RelReference{} DirIncoming{} XpQuestion{} _:
      True{}
    case RelReference{} DirIncoming{} XpNotice{} _:
      True{}
    case RelReference{} DirPeer{} XpQuestion{} _:
      True{}
    case RelReference{} _ _ _:
      False{}

# Mirrors `crossProjectPermissionBlocked()` in `src/shared/crossProject.ts`.
def cross_project_permission_blocked(
  intent: CrossProjectIntent,
  from_perm: P.Permission,
  to_perm: P.Permission
) -> Bool:
  match intent:
    case XpRequest{}:
      P.permission_above(to_perm, from_perm)
    case XpQuestion{}:
      False{}
    case XpNotice{}:
      False{}

# Mirrors `crossProjectSendDisposition()` in `src/shared/crossProject.ts`.
def cross_project_send_disposition(
  has_link: Bool,
  intent_allowed: Bool,
  origin: CrossProjectOrigin,
  intent: CrossProjectIntent,
  sender_review: TaskReviewMode,
  hop_exceeded: Bool,
  closes_cycle: Bool,
  permission_blocked: Bool,
  in_cooldown: Bool
) -> CrossProjectSendOutcome:
  match has_link intent_allowed:
    case False{} _:
      XpReject{}
    case True{} False{}:
      XpReject{}
    case True{} True{}:
      match origin:
        case XpSystem{}:
          match intent in_cooldown:
            case XpNotice{} True{}:
              XpSkip{}
            case XpNotice{} False{}:
              XpSend{}
            case _ _:
              XpReject{}
        case XpUser{}:
          XpSend{}
        case XpLead{}:
          match intent hop_exceeded closes_cycle permission_blocked:
            case _ True{} _ _:
              XpHandBack{}
            case _ False{} True{} _:
              XpHandBack{}
            case XpRequest{} False{} False{} True{}:
              XpHold{}
            case _ False{} False{} _:
              XpSend{}
        case XpTask{}:
          match intent sender_review hop_exceeded closes_cycle permission_blocked:
            case _ _ True{} _ _:
              XpHandBack{}
            case _ _ False{} True{} _:
              XpHandBack{}
            case _ ReviewManual{} False{} False{} _:
              XpHold{}
            case XpRequest{} ReviewAuto{} False{} False{} True{}:
              XpHold{}
            case _ ReviewAuto{} False{} False{} _:
              XpSend{}

# Mirrors `crossProjectTargetAction()` in `src/shared/crossProject.ts`.
def cross_project_target_action(
  intent: CrossProjectIntent,
  hop_exceeded: Bool,
  closes_cycle: Bool,
  lead_paused: Bool
) -> CrossProjectTargetOutcome:
  match intent hop_exceeded closes_cycle lead_paused:
    case _ True{} _ _:
      XpTargetHandBack{}
    case _ False{} True{} _:
      XpTargetHandBack{}
    case XpNotice{} False{} False{} _:
      XpDeliverOnly{}
    case XpQuestion{} False{} False{} True{}:
      XpTargetHandBack{}
    case XpQuestion{} False{} False{} False{}:
      XpAutoAnswer{}
    case XpRequest{} False{} False{} True{}:
      XpTargetHandBack{}
    case XpRequest{} False{} False{} False{}:
      XpProposeAdjustment{}

# Mirrors `crossProjectRequestAutoApplies()` in `src/shared/crossProject.ts`:
# Semi-automatic invariant: cross-project `request` NEVER auto-applies on the target project.
def cross_project_request_auto_applies(target_review: TaskReviewMode) -> Bool:
  match target_review:
    case ReviewAuto{}:
      False{}
    case ReviewManual{}:
      False{}

# Mirrors `crossProjectAdjustmentRelayAutoApplies()` in `src/shared/crossProject.ts`:
# Only read-only `question` and informational `notice` may auto-apply in `auto` mode; `request` always waits.
def cross_project_adjustment_relay_auto_applies(intent: CrossProjectIntent) -> Bool:
  match intent:
    case XpRequest{}:
      False{}
    case XpQuestion{}:
      True{}
    case XpNotice{}:
      True{}

# --- Global Cross-Project Map interactive canvas, zoom/density, and fullscreen invariants ------

type XpMapDetailsMode is Data:
  XpDetailsHidden{}
  XpDetailsSideBySide{}
  XpDetailsModalSheet{}

type XpMapEscapeAction is Data:
  XpEscCloseDetails{}
  XpEscCloseFullscreen{}

# Mirrors `xpMapUsesGraphCanvas()` in `src/web/projectsMap.ts`:
# Wide viewports always render the interactive horizontal SVG graph canvas; narrow phones use
# stacked layer cards inline and switch to the zoomable/pannable SVG graph canvas in fullscreen.
def xp_map_uses_graph_canvas(expanded: Bool, narrow: Bool) -> Bool:
  match expanded narrow:
    case True{} _:
      True{}
    case False{} False{}:
      True{}
    case False{} True{}:
      False{}

# Mirrors `xpMapEffectiveCompact()` in `src/web/projectsMap.ts`:
# Semantic zoom (zoomed out <= 68%) always forces compact cards regardless of density toggle.
def xp_map_effective_compact(compact_choice: Bool, semantic_zoom: Bool) -> Bool:
  match semantic_zoom:
    case True{}:
      True{}
    case False{}:
      compact_choice

# Mirrors `xpMapFullscreenDetailsMode()` in `src/web/projectsMap.ts`:
# Inline mode never pops a modal overlay (selection filters the lists below); fullscreen opens a
# non-blocking side-by-side pane on wide viewports and a modal bottom sheet on narrow viewports.
def xp_map_fullscreen_details_mode(expanded: Bool, narrow: Bool, has_selected: Bool) -> XpMapDetailsMode:
  match expanded narrow has_selected:
    case False{} _ _:
      XpDetailsHidden{}
    case True{} _ False{}:
      XpDetailsHidden{}
    case True{} False{} True{}:
      XpDetailsSideBySide{}
    case True{} True{} True{}:
      XpDetailsModalSheet{}

# Mirrors `xpMapFullscreenEscapeAction()` in `src/web/projectsMap.ts`:
# Wide fullscreen with details open closes details first; otherwise Escape closes fullscreen.
def xp_map_fullscreen_escape(narrow: Bool, has_selected: Bool) -> XpMapEscapeAction:
  match narrow has_selected:
    case False{} True{}:
      XpEscCloseDetails{}
    case _ _:
      XpEscCloseFullscreen{}

# Mirrors `askRelayDispatches()` in `src/shared/projectAsk.ts`:
# A suggested cross-project relay inside Ask-the-Project NEVER sends automatically; it dispatches
# only when the user explicitly clicks the action button, the target project is still linked,
# and the message is non-empty.
def ask_relay_dispatches(user_confirmed: Bool, target_linked: Bool, has_message: Bool) -> Bool:
  match user_confirmed target_linked has_message:
    case True{} True{} True{}:
      True{}
    case _ _ _:
      False{}

# Mirrors `discoveryPermissionLevel()` in `src/shared/projectDiscovery.ts`:
# A project requirements-clarification (`discovery`) chat defaults to Approve-for-me (`LevelAuto`:
# Edit + lead-reviewed approvals in an isolated project worktree), falls back to `LevelReadOnly`
# whenever edit mode is refused on the workspace folders (`edit_refused == True`), never exceeds
# the project's configured permission level, and caps `LevelFull` at `LevelAuto`.
type ProjectPermChoice is Data:
  ProjectPermUnset{}
  ProjectPermSet{level: P.PermissionLevel}

def discovery_permission_level(
  project_perm: ProjectPermChoice,
  edit_refused: Bool
) -> P.PermissionLevel:
  match project_perm edit_refused:
    case _ True{}:
      P.LevelReadOnly{}
    case ProjectPermUnset{} False{}:
      P.LevelAuto{}
    case ProjectPermSet{P.LevelReadOnly{}} False{}:
      P.LevelReadOnly{}
    case ProjectPermSet{P.LevelEdit{}} False{}:
      P.LevelEdit{}
    case ProjectPermSet{P.LevelAuto{}} False{}:
      P.LevelAuto{}
    case ProjectPermSet{P.LevelFull{}} False{}:
      P.LevelAuto{}

def perm_level_le(a: P.PermissionLevel, b: P.PermissionLevel) -> Bool:
  match a b:
    case P.LevelReadOnly{} _:
      True{}
    case P.LevelEdit{} P.LevelReadOnly{}:
      False{}
    case P.LevelEdit{} _:
      True{}
    case P.LevelAuto{} P.LevelReadOnly{}:
      False{}
    case P.LevelAuto{} P.LevelEdit{}:
      False{}
    case P.LevelAuto{} _:
      True{}
    case P.LevelFull{} P.LevelFull{}:
      True{}
    case P.LevelFull{} _:
      False{}

# Mirrors `projectChatSharesWork()` in `src/shared/projectDiscovery.ts` and `sharesWithProject()`
# in `src/server/taskGroups.ts`: requirements-clarification (`discovery`) chats NEVER share
# worktree changes into the project folder, even when running with Edit / Approve-for-me permission.
def project_chat_shares_work(
  is_discovery: Bool,
  has_project_folder: Bool,
  effective_perm: P.Permission
) -> Bool:
  match is_discovery has_project_folder effective_perm:
    case False{} True{} P.Edit{}:
      True{}
    case False{} True{} P.Full{}:
      True{}
    case _ _ _:
      False{}

# Mirrors `chatRequiresOwnWorktree()` in `src/shared/projectDiscovery.ts` and `Orchestrator` `ownWorktree`:
# A writable discovery chat ALWAYS runs in its own isolated team worktree (even in a folderless project
# whose `cwd` is `defaultCwd`), never writing directly to the user's working directory.
def chat_requires_own_worktree(
  is_suggestion: Bool,
  has_project_folder: Bool,
  is_discovery: Bool
) -> Bool:
  match is_suggestion has_project_folder is_discovery:
    case True{} _ _:
      True{}
    case _ True{} _:
      True{}
    case _ _ True{}:
      True{}
    case False{} False{} False{}:
      False{}

# Mirrors `chatAllowsApplyWork()` in `src/shared/projectDiscovery.ts` and `Orchestrator.applyAgentWork()`:
# Discovery chats NEVER apply worktree edits directly (neither team nor per-agent worktrees, foldered or
# folderless), and project-folder team worktrees reach the project folder only through `shareWork()`.
def chat_allows_apply_work(
  is_discovery: Bool,
  is_team_worktree: Bool,
  has_project_folder: Bool
) -> Bool:
  match is_discovery is_team_worktree has_project_folder:
    case True{} _ _:
      False{}
    case False{} True{} True{}:
      False{}
    case False{} _ _:
      True{}
