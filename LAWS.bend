import Base
import ./bend/permissions.bend as Perm
import ./bend/projects.bend as Proj
import ./bend/orchestrator.bend as Orch
import ./bend/checks.bend as Chk
import ./bend/security.bend as Sec
import ./bend/automations.bend as Auto
import ./bend/features.bend as Feat
import ./bend/generative_ui.bend as GenUi
import ./bend/focus.bend as Focus
import ./bend/context_workspace.bend as CtxWs

# ============================================================================
# Harness Relay Formal Laws (Bend 2)
# Verified mechanically by `bend PROOF.bend` and `bend PROOF.bend --verdict`.
# ============================================================================

# --- 1. Permissions, Approve-for-me & Sandboxing ----------------------------

law perm_level_roundtrip:
  for lvl: Perm.PermissionLevel
  {Perm.permission_level(Perm.level_settings(lvl)) == lvl : Perm.PermissionLevel}

law approvals_auto_only_in_edit_readonly:
  {Perm.approvals_of(Perm.ReadOnly{}, Perm.Auto{}) == Perm.Ask{} : Perm.ApprovalPolicy}

law approvals_auto_only_in_edit_full:
  {Perm.approvals_of(Perm.Full{}, Perm.Auto{}) == Perm.Ask{} : Perm.ApprovalPolicy}

law never_auto_approve_publish:
  for g: Bool
  for o: Bool
  for u: Bool
  for r: Bool
  {Perm.is_auto_approved(Perm.approval_review_gate(Perm.ApprovalReq{True{}, g, o, u, r})) == False{} : Bool}

law never_auto_approve_grant:
  for p: Bool
  for o: Bool
  for u: Bool
  for r: Bool
  {Perm.is_auto_approved(Perm.approval_review_gate(Perm.ApprovalReq{p, True{}, o, u, r})) == False{} : Bool}

law never_auto_approve_opaque:
  for p: Bool
  for g: Bool
  for u: Bool
  for r: Bool
  {Perm.is_auto_approved(Perm.approval_review_gate(Perm.ApprovalReq{p, g, True{}, u, r})) == False{} : Bool}

law suggested_never_authorizes:
  {Perm.is_user_message_for_approval(Perm.OriginSuggested{}) == False{} : Bool}

law agent_task_wake_never_authorizes:
  {Perm.is_user_message_for_approval(Perm.OriginAgentTaskWake{}) == False{} : Bool}

law user_task_wake_never_authorizes:
  {Perm.is_user_message_for_approval(Perm.OriginUserTaskWake{}) == False{} : Bool}

law auto_fix_never_authorizes:
  {Perm.is_user_message_for_approval(Perm.OriginAutoFix{}) == False{} : Bool}

law job_wake_never_authorizes:
  {Perm.is_user_message_for_approval(Perm.OriginJobWake{}) == False{} : Bool}

law message_words_follow_origin:
  for o: Perm.MessageOrigin
  {Perm.is_user_words_for_approval(Perm.WordsMessage{o}) == Perm.is_user_message_for_approval(o) : Bool}

law project_goal_reads_as_user:
  {Perm.is_user_words_for_approval(Perm.WordsProjectGoal{}) == True{} : Bool}

law suggested_words_never_authorize:
  {Perm.is_user_words_for_approval(Perm.WordsMessage{Perm.OriginSuggested{}}) == False{} : Bool}

law flagged_never_adds_allow_rule:
  for c: Bool
  for a: Bool
  for o: Bool
  {Perm.may_add_allow_rule(c, a, True{}, o) == False{} : Bool}

law auto_reviewed_never_adds_allow_rule:
  for c: Bool
  for f: Bool
  for o: Bool
  {Perm.may_add_allow_rule(c, True{}, f, o) == False{} : Bool}

law sandbox_required_in_edit:
  for fx: Bool
  {Perm.sandbox_required(Perm.Edit{}, fx) == True{} : Bool}

law sandbox_required_in_readonly:
  for fx: Bool
  {Perm.sandbox_required(Perm.ReadOnly{}, fx) == True{} : Bool}

law sandbox_required_for_fixed_command:
  for p: Perm.Permission
  {Perm.sandbox_required(p, True{}) == True{} : Bool}

law edit_refused_in_relay_install:
  {Perm.edit_allowed_in_folder(Perm.Edit{}, Perm.RelayInstall{}) == False{} : Bool}

law edit_refused_in_relay_data:
  {Perm.edit_allowed_in_folder(Perm.Edit{}, Perm.RelayData{}) == False{} : Bool}

law edit_refused_in_user_home:
  {Perm.edit_allowed_in_folder(Perm.Edit{}, Perm.UserHome{}) == False{} : Bool}

law edit_refused_in_agent_config:
  {Perm.edit_allowed_in_folder(Perm.Edit{}, Perm.AgentConfig{}) == False{} : Bool}

# --- 2. Projects / Task Groups ----------------------------------------------

law plan_retry_never_repeats_received_opening:
  for in_project: Bool
  {Proj.needs_plan_opening(in_project, True{}) == False{} : Bool}

law plan_retry_never_sends_outside_project:
  for received: Bool
  {Proj.needs_plan_opening(False{}, received) == False{} : Bool}

law project_opening_does_not_force_exploration_worktree:
  {Proj.forces_exploration_worktree(Proj.ProjectOpening{}) == False{} : Bool}

law exploration_opening_keeps_its_worktree:
  {Proj.forces_exploration_worktree(Proj.ExplorationOpening{}) == True{} : Bool}

law stale_adjustment_version_changes_nothing:
  for chosen: Bool
  for current: Bool
  {Proj.applies_adjustment(False{}, chosen, current) == False{} : Bool}

law unselected_adjustment_changes_nothing:
  for version: Bool
  for current: Bool
  {Proj.applies_adjustment(version, False{}, current) == False{} : Bool}

law stale_adjustment_target_blocks_the_batch:
  for chosen: Bool
  {Proj.applies_adjustment(True{}, chosen, False{}) == False{} : Bool}

law chosen_current_adjustment_applies:
  {Proj.applies_adjustment(True{}, True{}, True{}) == True{} : Bool}

law empty_adjustment_never_surfaces:
  for state: Proj.AdjustmentState
  for is_retry: Bool
  {Proj.surfaces_adjustment(state, False{}, is_retry) == False{} : Bool}

law adjustment_retry_never_surfaces_as_new_suggestion:
  for state: Proj.AdjustmentState
  for has_items: Bool
  {Proj.surfaces_adjustment(state, has_items, True{}) == False{} : Bool}

law proposed_non_empty_adjustment_surfaces:
  {Proj.surfaces_adjustment(Proj.AdjProposed{}, True{}, False{}) == True{} : Bool}

law non_proposed_adjustment_never_surfaces:
  for has_items: Bool
  for is_retry: Bool
  {Bool.or(
    Bool.or(Proj.surfaces_adjustment(Proj.AdjNone{}, has_items, is_retry), Proj.surfaces_adjustment(Proj.AdjPlanning{}, has_items, is_retry)),
    Bool.or(Proj.surfaces_adjustment(Proj.AdjApplying{}, has_items, is_retry), Proj.surfaces_adjustment(Proj.AdjFailed{}, has_items, is_retry))
  ) == False{} : Bool}

law group_with_chats_never_auto_starts:
  {Proj.effective_project_start(Proj.StartAuto{}, True{}) == Proj.StartReview{} : Proj.ProjectStartMode}

law empty_group_keeps_start_mode:
  for mode: Proj.ProjectStartMode
  {Proj.effective_project_start(mode, False{}) == mode : Proj.ProjectStartMode}

law manual_start_stays_manual:
  for has_chats: Bool
  {Proj.effective_project_start(Proj.StartManual{}, has_chats) == Proj.StartManual{} : Proj.ProjectStartMode}

law stale_plan_version_is_never_edited:
  for proposed: Bool
  for reserved: Bool
  {Proj.edits_plan(False{}, proposed, reserved) == False{} : Bool}

law plan_not_proposed_is_never_edited:
  for version: Bool
  for reserved: Bool
  {Proj.edits_plan(version, False{}, reserved) == False{} : Bool}

law plan_with_reserved_chats_is_never_edited:
  for version: Bool
  for proposed: Bool
  {Proj.edits_plan(version, proposed, True{}) == False{} : Bool}

law current_proposed_plan_is_edited:
  {Proj.edits_plan(True{}, True{}, False{}) == True{} : Bool}

law manual_processing_never_answers_a_pending_decision:
  for member: Bool
  for unread: Bool
  for idle: Bool
  {Proj.can_process_pending(True{}, member, unread, idle) == False{} : Bool}

law manual_processing_requires_unread_messages:
  for idle: Bool
  {Proj.can_process_pending(False{}, True{}, False{}, idle) == False{} : Bool}

law manual_processing_never_targets_a_moved_task:
  for unread: Bool
  for idle: Bool
  {Proj.can_process_pending(False{}, False{}, unread, idle) == False{} : Bool}

law manual_processing_never_queues_another_run:
  {Proj.can_process_pending(False{}, True{}, True{}, False{}) == False{} : Bool}

law move_into_project_requires_confirm:
  for from_g: Proj.GroupKind
  for busy: Bool
  {Proj.can_move_group(from_g, Proj.ProjectGroup{}, False{}, False{}, busy) == False{} : Bool}

law move_out_of_project_requires_confirm:
  for to_g: Proj.GroupKind
  for busy: Bool
  {Proj.can_move_group(Proj.ProjectGroup{}, to_g, False{}, False{}, busy) == False{} : Bool}

law lead_never_sorts_into_project:
  {Proj.can_auto_sort(Proj.ProjectGroup{}) == False{} : Bool}

law reorganize_never_moves_from_project:
  for to_g: Proj.GroupKind
  {Proj.can_reorganize_move(Proj.ProjectGroup{}, to_g) == False{} : Bool}

law reorganize_never_moves_into_project:
  for from_g: Proj.GroupKind
  {Proj.can_reorganize_move(from_g, Proj.ProjectGroup{}) == False{} : Bool}

law reorganize_never_renames_project:
  {Proj.can_reorganize_rename(Proj.ProjectGroup{}) == False{} : Bool}

law new_topic_never_joins_project:
  {Proj.place_branch_group(True{}, Proj.ProjectGroup{}) == Proj.NoGroup{} : Proj.GroupKind}

law scheduled_new_chat_never_joins_project:
  {Proj.place_scheduled_chat_group(Proj.ProjectGroup{}) == Proj.NoGroup{} : Proj.GroupKind}

law agent_never_overwrites_user_owned_field:
  {Proj.write_owned_field(Proj.OwnerUser{}, Proj.ActorAgent{}) == Proj.KeptUser{} : Proj.WriteOutcome}

law agent_reply_never_sets_depends:
  {Proj.may_set_depends(Proj.DependsByAgentReply{}) == False{} : Bool}

law depends_never_closes_loop:
  for p: Bool
  for w: Bool
  {Proj.depends_accepted(p, True{}, w) == False{} : Bool}

law depends_only_within_project:
  for l: Bool
  for w: Bool
  {Proj.depends_accepted(False{}, l, w) == False{} : Bool}

law depends_bounded:
  for p: Bool
  for l: Bool
  {Proj.depends_accepted(p, l, False{}) == False{} : Bool}

law leaving_task_drops_its_depends:
  for other: Bool
  for kept: Bool
  {Proj.depends_survives(True{}, other, kept) == False{} : Bool}

law leaving_prerequisite_drops_depends:
  for other: Bool
  for kept: Bool
  {Proj.depends_survives(other, True{}, kept) == False{} : Bool}

law plain_group_drops_depends:
  for a: Bool
  for b: Bool
  {Proj.depends_survives(a, b, False{}) == False{} : Bool}

# A project's task review: in a project the user reviews, what a task tells the other tasks is held, never read
# nor waking a task, until the user (never an agent) approves its work; a message to the user is never held, and a
# project that goes on by itself holds nothing.
law reviewed_task_message_held:
  {Proj.holds_task_message(Proj.ReviewManual{}, False{}) == True{} : Bool}

law message_to_user_never_held:
  for m: Proj.TaskReviewMode
  {Proj.holds_task_message(m, True{}) == False{} : Bool}

law auto_review_never_holds:
  for u: Bool
  {Proj.holds_task_message(Proj.ReviewAuto{}, u) == False{} : Bool}

law held_message_never_read:
  {Proj.task_message_readable(True{}) == False{} : Bool}

law agent_never_approves_task:
  {Proj.may_approve_task(Proj.ActorAgent{}) == False{} : Bool}

# A run's end never hands back nor starts anything for a task not settled, never asks twice, and in a project the
# user reviews never starts the tasks waiting for it: only the user's approval does.
law unsettled_run_end_does_nothing:
  for m: Proj.TaskReviewMode
  for h: Bool
  {Proj.run_end_step(m, False{}, h) == Proj.StepNone{} : Proj.RunEndStep}

law handed_back_run_end_does_nothing:
  for m: Proj.TaskReviewMode
  for s: Bool
  {Proj.run_end_step(m, s, True{}) == Proj.StepNone{} : Proj.RunEndStep}

law reviewed_run_end_never_releases:
  for s: Bool
  for h: Bool
  {Proj.releases_dependents(Proj.run_end_step(Proj.ReviewManual{}, s, h)) == False{} : Bool}

law settled_reviewed_task_asks_for_review:
  {Proj.run_end_step(Proj.ReviewManual{}, True{}, False{}) == Proj.StepReview{} : Proj.RunEndStep}

# A task handed back (waiting for the user's review among others) is never finished, so a task that depends on it
# never starts by itself: only the user's Start now does.
law handed_back_task_never_finished:
  for s: Bool
  {Proj.task_finished(s, True{}) == False{} : Bool}

law opening_never_starts_before_its_dependencies:
  {Proj.opening_starts(True{}, False{}) == False{} : Bool}

law opening_waits_for_handed_back_dependency:
  for s: Bool
  {Proj.opening_starts(Bool.not(Proj.task_finished(s, True{})), False{}) == False{} : Bool}

law project_chat_never_writes_root:
  {Proj.project_writes_in_root(True{}) == False{} : Bool}

law lead_never_writes_project_goal:
  {Proj.may_write_project_goal(Proj.GoalByLead{}) == False{} : Bool}

law agent_reply_never_writes_project_goal:
  {Proj.may_write_project_goal(Proj.GoalByAgentReply{}) == False{} : Bool}

law project_folder_unreadable_unprotected:
  for r: Bool
  for s: Bool
  for w: Bool
  {Proj.project_folder_readable(r, False{}, s, w) == False{} : Bool}

law project_folder_unreadable_when_spelled_only:
  for r: Bool
  for p: Bool
  for w: Bool
  {Proj.project_folder_readable(r, p, True{}, w) == False{} : Bool}

law project_folder_unreadable_when_kept_whole:
  for r: Bool
  for p: Bool
  for s: Bool
  {Proj.project_folder_readable(r, p, s, True{}) == False{} : Bool}

law project_chat_cwd_fixed:
  for extra: Bool
  {Proj.can_change_project_cwd(True{}, True{}, extra) == False{} : Bool}

law project_chat_extra_cwds_refused:
  for changed: Bool
  {Proj.can_change_project_cwd(True{}, changed, True{}) == False{} : Bool}

law secret_segment_detected_anywhere:
  for pre: List<&2, Proj.PathSeg>
  for post: List<&2, Proj.PathSeg>
  {Proj.path_has_secret_segment(List.append(&2, Proj.PathSeg, pre, Con{Proj.SecretSeg{}, post})) == True{} : Bool}

law share_preserves_project_and_membership:
  {Proj.share_allows_lifecycle(True{}, True{}) == False{} : Bool}

law agent_share_never_bypasses_secret:
  for force: Bool
  for busy: Bool
  for conflict: Bool
  {Proj.share_work_decision(True{}, True{}, True{}, False{}, force, busy, conflict) == Proj.ShareRefusedSecret{} : Proj.ShareResult}

law user_share_without_force_refuses_secret:
  for busy: Bool
  for conflict: Bool
  {Proj.share_work_decision(True{}, True{}, True{}, True{}, False{}, busy, conflict) == Proj.ShareRefusedSecret{} : Proj.ShareResult}

law broadcast_never_wakes:
  for by_user: Bool
  for w: Nat
  for r: Bool
  for p: Bool
  for q: Bool
  for s: Bool
  for h: Bool
  for t: Bool
  {Proj.can_wake_thread(Proj.ToAllThreads{}, by_user, w, r, p, q, s, h, t) == False{} : Bool}

law pending_user_request_survives_history_pruning:
  for within: Bool
  {Proj.keep_message(Proj.PendingRequest{}, within) == True{} : Bool}

law handled_user_request_follows_history_limit:
  for within: Bool
  {Proj.keep_message(Proj.HistoryEntry{}, within) == within : Bool}

law user_address_never_wakes_a_thread:
  for by_user: Bool
  for w: Nat
  for r: Bool
  for p: Bool
  for q: Bool
  for s: Bool
  for h: Bool
  for t: Bool
  {Proj.can_wake_thread(Proj.ToProjectUser{}, by_user, w, r, p, q, s, h, t) == False{} : Bool}

law consumed_user_wake_cannot_bypass_the_cap:
  {Proj.fresh_user_wake(True{}, True{}) == False{} : Bool}

# Also a task Relay handed back to the user at one of its limits (`h`): the user's own request is their say.
law fresh_user_message_wakes_an_idle_task_at_any_count:
  for w: Nat
  for h: Bool
  {Proj.can_wake_thread(Proj.ToThread{}, Proj.fresh_user_wake(True{}, False{}), w, False{}, False{}, False{}, False{}, h, True{}) == True{} : Bool}

law agent_wake_bounded_at_three:
  for extra: Nat
  for r: Bool
  for p: Bool
  for q: Bool
  for s: Bool
  for h: Bool
  for t: Bool
  {Proj.can_wake_thread(Proj.ToThread{}, False{}, 3n+extra, r, p, q, s, h, t) == False{} : Bool}

# A task Relay handed back to the user at one of its limits waits for them: Relay's own wake never
# starts it, whatever the count, so no autonomous trigger undoes a hand-back.
law handed_back_task_never_wakes_by_itself:
  for w: Nat
  for r: Bool
  for p: Bool
  for q: Bool
  for s: Bool
  for t: Bool
  {Proj.can_wake_thread(Proj.ToThread{}, False{}, w, r, p, q, s, True{}, t) == False{} : Bool}

law job_wake_never_resets_task_wakes:
  for rest: List<&2, Proj.WakeMsg>
  {Proj.wakes_in_a_row(Con{Proj.MsgJobWake{}, rest}) == Proj.wakes_in_a_row(rest) : Nat}

law autofix_never_resets_task_wakes:
  for rest: List<&2, Proj.WakeMsg>
  {Proj.wakes_in_a_row(Con{Proj.MsgAutoFix{}, rest}) == Proj.wakes_in_a_row(rest) : Nat}

law failed_family_move_mutates_nothing:
  {Proj.family_move_outcome(False{}) == Proj.MoveAbortedNoMutation{} : Proj.FamilyMoveOutcome}

law ordinary_run_never_reads_goal_copy:
  for same: Bool
  {Proj.may_read_goal_copy(False{}, same) == False{} : Bool}

law other_slot_never_reads_goal_copy:
  for reader: Bool
  {Proj.may_read_goal_copy(reader, False{}) == False{} : Bool}

law scan_never_leaves_a_match_out:
  for within: Bool
  for ok: Bool
  for covered: Bool
  {Proj.scan_protects(Proj.folder_reach(within, ok, False{}), True{}, covered) == True{} : Bool}

law scan_past_limits_protects_whole:
  for ok: Bool
  for gone: Bool
  for matches: Bool
  for covered: Bool
  {Proj.scan_protects(Proj.folder_reach(False{}, ok, gone), matches, covered) == True{} : Bool}

law scan_unreadable_folder_protected_whole:
  for matches: Bool
  for covered: Bool
  {Proj.scan_protects(Proj.folder_reach(True{}, False{}, False{}), matches, covered) == True{} : Bool}

law scan_read_folder_keeps_plain_files_readable:
  for gone: Bool
  {Proj.scan_protects(Proj.folder_reach(True{}, True{}, gone), False{}, False{}) == False{} : Bool}

law rollback_preserves_the_original_file:
  for original: Proj.ImportFile
  for staged: Proj.ImportFile
  {Proj.finish_import(original, staged, False{}) == original : Proj.ImportFile}

law committed_import_keeps_the_staged_file:
  for original: Proj.ImportFile
  for staged: Proj.ImportFile
  {Proj.finish_import(original, staged, True{}) == staged : Proj.ImportFile}

law invalid_goal_never_inits_project_root:
  for fv: Bool
  for rc: Bool
  for ir: Bool
  {Proj.may_init_project_root(False{}, fv, rc, ir) == False{} : Bool}

law invalid_goal_files_never_init_project_root:
  for gv: Bool
  for rc: Bool
  for ir: Bool
  {Proj.may_init_project_root(gv, False{}, rc, ir) == False{} : Bool}

law conflicting_root_never_inits_project_root:
  for gv: Bool
  for fv: Bool
  for ir: Bool
  {Proj.may_init_project_root(gv, fv, True{}, ir) == False{} : Bool}

# --- 3. Turn Orchestration, Steering, Passes & Pause ------------------------

law synthetic_scheduled_not_by_user:
  {Orch.is_by_user(Perm.OriginScheduled{}) == False{} : Bool}

law synthetic_job_not_by_user:
  {Orch.is_by_user(Perm.OriginJobWake{}) == False{} : Bool}

law synthetic_agent_task_wake_not_by_user:
  {Orch.is_by_user(Perm.OriginAgentTaskWake{}) == False{} : Bool}

law synthetic_auto_fix_not_by_user:
  {Orch.is_by_user(Perm.OriginAutoFix{}) == False{} : Bool}

law synthetic_suggested_not_by_user:
  {Orch.is_by_user(Perm.OriginSuggested{}) == False{} : Bool}

law task_part_prevents_pass:
  for txt: Bool
  for tools: Bool
  for other: Bool
  {Orch.is_reply_passed(Orch.ReplyParts{txt, False{}, tools, True{}, other}) == False{} : Bool}

law action_part_prevents_pass:
  for txt: Bool
  for tools: Bool
  {Orch.is_reply_passed(Orch.ReplyParts{txt, False{}, tools, False{}, True{}}) == False{} : Bool}

law steer_off_never_steers:
  for sch: Bool
  for att: Bool
  for qe: Bool
  for tt: Bool
  for cs: Bool
  for mm: Bool
  for ch: Bool
  {Orch.can_steer(False{}, sch, att, qe, tt, cs, mm, ch) == False{} : Bool}

law scheduled_never_steers:
  for on: Bool
  for att: Bool
  for qe: Bool
  for tt: Bool
  for cs: Bool
  for mm: Bool
  for ch: Bool
  {Orch.can_steer(on, True{}, att, qe, tt, cs, mm, ch) == False{} : Bool}

law attachments_never_steer:
  for on: Bool
  for sch: Bool
  for qe: Bool
  for tt: Bool
  for cs: Bool
  for mm: Bool
  for ch: Bool
  {Orch.can_steer(on, sch, True{}, qe, tt, cs, mm, ch) == False{} : Bool}

law nonempty_queue_never_steers:
  for on: Bool
  for sch: Bool
  for att: Bool
  for tt: Bool
  for cs: Bool
  for mm: Bool
  for ch: Bool
  {Orch.can_steer(on, sch, att, False{}, tt, cs, mm, ch) == False{} : Bool}

law checks_hold_blocks_user_queue:
  for stopped: Bool
  for waiting: Bool
  for paused: Bool
  {Orch.can_start_queued(stopped, waiting, paused, True{}, False{}) == False{} : Bool}

law busy_refuses_steps_answer:
  for rev: Bool
  for wait: Bool
  for ans: Bool
  {Orch.can_answer_steps_card(True{}, rev, wait, ans) == False{} : Bool}

law busy_refuses_review_again:
  for p: Bool
  for q: Bool
  for u: Bool
  for l: Bool
  {Orch.review_again_allowed(True{}, p, q, u, l) == False{} : Bool}

law paused_refuses_review_again:
  for b: Bool
  for q: Bool
  for u: Bool
  for l: Bool
  {Orch.review_again_allowed(b, True{}, q, u, l) == False{} : Bool}

law queued_messages_refuse_review_again:
  for b: Bool
  for p: Bool
  for u: Bool
  for l: Bool
  {Orch.review_again_allowed(b, p, False{}, u, l) == False{} : Bool}

law ready_review_is_never_reviewed_again:
  for b: Bool
  for p: Bool
  for q: Bool
  for l: Bool
  {Orch.review_again_allowed(b, p, q, False{}, l) == False{} : Bool}

law review_the_chat_went_on_from_is_never_reviewed_again:
  for b: Bool
  for p: Bool
  for q: Bool
  for u: Bool
  {Orch.review_again_allowed(b, p, q, u, False{}) == False{} : Bool}

law idle_unfinished_last_review_may_be_reviewed_again:
  {Orch.review_again_allowed(False{}, False{}, True{}, True{}, True{}) == True{} : Bool}

law auto_team_never_designs_for_schedule:
  for auto_t: Bool
  for keep: Bool
  for ans: Bool
  for ment: Bool
  {Orch.should_design_team(auto_t, True{}, keep, True{}, ans, ment) == False{} : Bool}

law auto_team_never_designs_for_pause_answer:
  for auto_t: Bool
  for has_t: Bool
  for keep: Bool
  for sch: Bool
  for ment: Bool
  {Orch.should_design_team(auto_t, has_t, keep, sch, True{}, ment) == False{} : Bool}

law busy_refuses_skill:
  for p: Bool
  for q: Bool
  for ai: Bool
  for o: Bool
  for c: Bool
  for m: Bool
  {Orch.skill_starts_now(True{}, p, q, ai, o, c, m) == False{} : Bool}

law paused_refuses_skill:
  for b: Bool
  for q: Bool
  for ai: Bool
  for o: Bool
  for c: Bool
  for m: Bool
  {Orch.skill_starts_now(b, True{}, q, ai, o, c, m) == False{} : Bool}

law queued_messages_refuse_skill:
  for b: Bool
  for p: Bool
  for ai: Bool
  for o: Bool
  for c: Bool
  for m: Bool
  {Orch.skill_starts_now(b, p, False{}, ai, o, c, m) == False{} : Bool}

law answer_or_interrupt_refuses_skill:
  for b: Bool
  for p: Bool
  for q: Bool
  for o: Bool
  for c: Bool
  for m: Bool
  {Orch.skill_starts_now(b, p, q, True{}, o, c, m) == False{} : Bool}

law other_recipient_refuses_skill:
  for b: Bool
  for p: Bool
  for q: Bool
  for ai: Bool
  for c: Bool
  for m: Bool
  {Orch.skill_starts_now(b, p, q, ai, True{}, c, m) == False{} : Bool}

law skill_the_member_lacks_is_refused:
  for b: Bool
  for p: Bool
  for q: Bool
  for ai: Bool
  for o: Bool
  for c: Bool
  {Orch.skill_starts_now(b, p, q, ai, o, c, False{}) == False{} : Bool}

law idle_member_with_skill_starts_now:
  {Orch.skill_starts_now(False{}, False{}, True{}, False{}, False{}, True{}, True{}) == True{} : Bool}

law one_member_run_never_designs:
  for sev: Bool
  for auto_t: Bool
  for has_t: Bool
  for keep: Bool
  for sch: Bool
  for ans: Bool
  for ment: Bool
  {Orch.run_designs(True{}, sev, auto_t, has_t, keep, sch, ans, ment) == False{} : Bool}

law several_skills_design_with_auto_team:
  for has_t: Bool
  for keep: Bool
  for sch: Bool
  for ans: Bool
  for ment: Bool
  {Orch.run_designs(False{}, True{}, True{}, has_t, keep, sch, ans, ment) == True{} : Bool}

law several_skills_design_a_team_set_by_hand_too:
  for has_t: Bool
  for keep: Bool
  for sch: Bool
  for ans: Bool
  for ment: Bool
  {Orch.run_designs(False{}, True{}, False{}, has_t, keep, sch, ans, ment) == True{} : Bool}

law one_member_run_has_one_round:
  for n: Nat
  {Orch.run_rounds(True{}, n) == 1n : Nat}

law direct_run_never_hands_off:
  for s: Bool
  for f: Bool
  {Orch.relay_hands_off(s, f, True{}) == False{} : Bool}

law member_given_a_skill_starts_a_relay_run:
  for m: Bool
  for any: Bool
  for l: Bool
  {Orch.relay_member_starts(m, True{}, any, l) == True{} : Bool}

law relay_with_nobody_named_starts_the_leader_alone:
  for l: Bool
  {Orch.relay_member_starts(False{}, False{}, False{}, l) == l : Bool}

law member_given_a_skill_takes_part_in_any_mode:
  for m: Bool
  for any: Bool
  {Orch.run_takes_part(m, True{}, any) == True{} : Bool}

law run_with_nobody_mentioned_is_the_whole_team:
  for s: Bool
  {Orch.run_takes_part(False{}, s, False{}) == True{} : Bool}

law relay_hops_reach_the_last_member_given_a_skill:
  for k: Nat
  for extra: Nat
  {Orch.relay_hops(k, Nat.add(k, extra)) == Nat.add(k, extra) : Nat}

law relay_hops_keep_the_team_limit_when_it_is_enough:
  for k: Nat
  for extra: Nat
  {Orch.relay_hops(Nat.add(k, extra), k) == Nat.add(k, extra) : Nat}

law stopped_or_failed_reply_leaves_a_skilled_member_to_answer:
  {Orch.skilled_still_to_answer(True{}, False{}, False{}) == True{} : Bool}

law finished_reply_answers_for_a_skilled_member:
  for g: Bool
  for u: Bool
  {Orch.skilled_still_to_answer(g, u, True{}) == False{} : Bool}

law lead_never_designs_on_save_while_a_member_waits_for_the_user:
  for b: Bool
  for p: Bool
  for q: Bool
  {Orch.lead_may_design_on_save(b, p, True{}, q) == False{} : Bool}

law lead_never_designs_on_save_while_messages_wait:
  for b: Bool
  for p: Bool
  for w: Bool
  {Orch.lead_may_design_on_save(b, p, w, True{}) == False{} : Bool}

law lead_never_designs_on_save_while_the_team_replies:
  for p: Bool
  for w: Bool
  for q: Bool
  {Orch.lead_may_design_on_save(True{}, p, w, q) == False{} : Bool}

law lead_never_designs_on_save_while_a_design_waits:
  for b: Bool
  for w: Bool
  for q: Bool
  {Orch.lead_may_design_on_save(b, True{}, w, q) == False{} : Bool}

law lead_designs_on_save_when_nothing_waits:
  {Orch.lead_may_design_on_save(False{}, False{}, False{}, False{}) == True{} : Bool}

law picked_skill_run_is_direct:
  for r: Bool
  for pd: Bool
  {Orch.run_direct(True{}, r, pd) == True{} : Bool}

law resumed_direct_run_stays_direct:
  for ps: Bool
  {Orch.run_direct(ps, True{}, True{}) == True{} : Bool}

law answered_askers_go_on:
  for d: Bool
  {Orch.askers_go_on(False{}, d) == True{} : Bool}

law skipped_direct_member_goes_on_alone:
  {Orch.askers_go_on(True{}, True{}) == True{} : Bool}

law skipped_team_askers_wait:
  {Orch.askers_go_on(True{}, False{}) == False{} : Bool}

# A failed turn (`recoveryStep()`, `Orchestrator.turn()`): never tried again once the run was stopped, nor where
# what the member said would be said twice, nor for an error of no known kind; a retry only for a kind that passes
# by itself and while retries are left (never with as many as its limit or more), a move only while moves are left,
# and a move never gives the retries back; a fresh session once a turn: every turn ends after at most
# 2 + turnRetries + modelSwitches attempts.
law recovery_never_after_stop:
  for k: Orch.ErrorKind
  for s: Bool
  for c: Bool
  for r: Nat
  for rl: Nat
  for w: Nat
  for wl: Nat
  for f: Bool
  {Orch.recovery_step(k, True{}, s, c, r, rl, w, wl, f) == Orch.StepFail{} : Orch.RecoveryStep}

law recovery_never_says_twice:
  for k: Orch.ErrorKind
  for a: Bool
  for r: Nat
  for rl: Nat
  for w: Nat
  for wl: Nat
  for f: Bool
  {Orch.recovery_step(k, a, True{}, False{}, r, rl, w, wl, f) == Orch.StepFail{} : Orch.RecoveryStep}

law recovery_never_for_unknown_errors:
  for a: Bool
  for s: Bool
  for c: Bool
  for r: Nat
  for rl: Nat
  for w: Nat
  for wl: Nat
  for f: Bool
  {Orch.recovery_step(Orch.KOther{}, a, s, c, r, rl, w, wl, f) == Orch.StepFail{} : Orch.RecoveryStep}

law recovery_retries_only_what_passes:
  for k: Orch.ErrorKind
  for a: Bool
  for s: Bool
  for c: Bool
  for rl: Bool
  for wl: Bool
  for f: Bool
  {Bool.and(Bool.not(Orch.is_retried(k)), Orch.is_retry(Orch.recovery_decision(k, a, s, c, rl, wl, f))) == False{} : Bool}

law recovery_never_retries_past_its_limit:
  for k: Orch.ErrorKind
  for a: Bool
  for s: Bool
  for c: Bool
  for n: Nat
  for d: Nat
  for w: Nat
  for wl: Nat
  for f: Bool
  {Orch.is_retry(Orch.recovery_step(k, a, s, c, Orch.past_limit(n, d), n, w, wl, f)) == False{} : Bool}

law recovery_never_switches_past_its_limit:
  for k: Orch.ErrorKind
  for a: Bool
  for s: Bool
  for c: Bool
  for r: Nat
  for rl: Nat
  for n: Nat
  for d: Nat
  for f: Bool
  {Orch.is_switch(Orch.recovery_step(k, a, s, c, r, rl, Orch.past_limit(n, d), n, f)) == False{} : Bool}

law recovery_never_switches_without_a_fallback:
  for k: Orch.ErrorKind
  for a: Bool
  for s: Bool
  for c: Bool
  for r: Nat
  for rl: Nat
  for w: Nat
  for wl: Nat
  {Orch.is_switch(Orch.recovery_step(k, a, s, c, r, rl, w, wl, False{})) == False{} : Bool}

law recovery_retry_counts_one_retry:
  for r: Nat
  for w: Nat
  {Orch.tries_after(Orch.StepRetry{}, r, w) == Orch.Tries{1n+r, w} : Orch.Tries}

law recovery_switch_never_gives_retries_back:
  for r: Nat
  for w: Nat
  {Orch.retries_of(Orch.tries_after(Orch.StepSwitch{}, r, w)) == r : Nat}

law recovery_switch_counts_one_switch:
  for r: Nat
  for w: Nat
  {Orch.switches_of(Orch.tries_after(Orch.StepSwitch{}, r, w)) == 1n+w : Nat}

# A failing turn never moves off one of the user's model connections, never changes model on an account billed by
# use, never moves onto such an account, and never changes a model of no known maker on a CLI of several makers.
law recovery_never_moves_off_a_model_connection:
  for m: Bool
  for n: Bool
  for k: Bool
  for mm: Bool
  for t: Bool
  {Bool.or(Orch.moves_models(True{}, m, n, k, mm), Orch.moves_to_account(True{}, t)) == False{} : Bool}

law recovery_never_changes_model_on_a_billed_account:
  for c: Bool
  for n: Bool
  for k: Bool
  for mm: Bool
  {Orch.moves_models(c, False{}, n, k, mm) == False{} : Bool}

law recovery_never_moves_to_a_billed_account:
  for c: Bool
  {Orch.moves_to_account(c, False{}) == False{} : Bool}

law recovery_never_changes_a_model_of_no_known_maker_on_a_cli_of_several:
  for c: Bool
  for m: Bool
  for n: Bool
  {Orch.moves_models(c, m, n, False{}, True{}) == False{} : Bool}

law recovery_never_changes_a_model_it_cannot_name:
  for c: Bool
  for m: Bool
  for k: Bool
  for mm: Bool
  {Orch.moves_models(c, m, False{}, k, mm) == False{} : Bool}

law fresh_session_retry_once_a_turn:
  for k: Orch.ErrorKind
  for r: Bool
  for s: Bool
  for b: Bool
  {Orch.fresh_session_retry(k, r, s, True{}, b) == False{} : Bool}

law fresh_session_retry_never_after_saying_something:
  for k: Orch.ErrorKind
  for r: Bool
  for a: Bool
  for b: Bool
  {Orch.fresh_session_retry(k, r, True{}, a, b) == False{} : Bool}

law fresh_session_retry_only_on_a_resumed_session:
  for k: Orch.ErrorKind
  for s: Bool
  for a: Bool
  for b: Bool
  {Orch.fresh_session_retry(k, False{}, s, a, b) == False{} : Bool}

# A kind retried gets a fresh session only once a retry of it failed in the session too, as that retry.
law fresh_session_retry_waits_for_a_failed_retry:
  for k: Orch.ErrorKind
  for r: Bool
  for s: Bool
  for a: Bool
  {Bool.and(Orch.is_retried(k), Orch.fresh_session_retry(k, r, s, a, False{})) == False{} : Bool}

# A plan's limit, a model or a sign-in: another session does not help.
law fresh_session_retry_never_for_a_limit_a_model_or_a_sign_in:
  for r: Bool
  for s: Bool
  for a: Bool
  for b: Bool
  {Bool.or(Orch.fresh_session_retry(Orch.KUsageLimit{}, r, s, a, b), Bool.or(Orch.fresh_session_retry(Orch.KModel{}, r, s, a, b), Orch.fresh_session_retry(Orch.KAuth{}, r, s, a, b))) == False{} : Bool}

# A run Harness Relay stopping cut off (`resumeInterrupted()`): carried on by itself only while it carried on fewer
# times in a row than `restartResumes`, and never with it at 0.
law restart_resumes_capped:
  for n: Nat
  for d: Nat
  {Orch.resumes_after_restart(Orch.past_limit(n, d), n) == False{} : Bool}

law restart_resumes_off_at_zero:
  for n: Nat
  {Orch.resumes_after_restart(n, 0n) == False{} : Bool}

# --- 4. Team Checks, Hooks & Auto-Fix ---------------------------------------

law sandbox_denial_never_team_failure:
  {Chk.is_check_failed(Chk.classify_command_check(Chk.CmdSandboxDenied{})) == False{} : Bool}

law timeout_never_team_failure:
  {Chk.is_check_failed(Chk.classify_command_check(Chk.CmdTimedOut{})) == False{} : Bool}

law not_run_never_blocks:
  {Chk.is_blocking(Chk.CheckNotRun{}) == False{} : Bool}

law not_run_never_needs_fix:
  for held: Bool
  {Chk.needs_fix(Chk.CheckNotRun{}, held) == False{} : Bool}

law error_never_triggers_autofix:
  for on: Bool
  for att: Nat
  for p: Bool
  for uw: Bool
  for st: Bool
  for un: Bool
  {Chk.can_auto_fix(on, Chk.CheckError{}, att, p, uw, st, un) == False{} : Bool}

law autofix_strictly_capped_at_three:
  for on: Bool
  for s: Chk.CheckStatus
  for extra: Nat
  for p: Bool
  for uw: Bool
  for st: Bool
  for un: Bool
  {Chk.can_auto_fix(on, s, 3n+extra, p, uw, st, un) == False{} : Bool}

law autofix_blocked_when_user_waits:
  for on: Bool
  for s: Chk.CheckStatus
  for att: Nat
  for p: Bool
  for st: Bool
  for un: Bool
  {Chk.can_auto_fix(on, s, att, p, True{}, st, un) == False{} : Bool}

law config_gate_persists_until_confirmed:
  for changed_now: Bool
  {Chk.commands_may_run_with_gate(changed_now, True{}, False{}, False{}) == False{} : Bool}

law before_hook_nonzero_denies:
  {Chk.before_hook_decision(Chk.HookExitNonZero{}) == Chk.HookDeny{} : Chk.HookDecision}

law before_hook_timeout_denies:
  {Chk.before_hook_decision(Chk.HookTimedOut{}) == Chk.HookDeny{} : Chk.HookDecision}

law before_hook_oversize_denies:
  {Chk.before_hook_decision(Chk.HookOversizeCall{}) == Chk.HookDeny{} : Chk.HookDecision}

law parallel_apply_held_when_failed:
  {Chk.can_apply_parallel(Chk.CheckFailed{}, False{}, False{}) == False{} : Bool}

# --- 5. Security: Auth, CSRF, Push, Fixed Commands & Paths ------------------

law api_write_requires_key:
  for h: Bool
  for o: Bool
  for j: Bool
  for ck: Bool
  for ht: Bool
  for os: Bool
  {Sec.http_request_allowed(Sec.RouteApi{}, Sec.MethodWrite{}, Sec.AuthCreds{h, o, j, ck, False{}, ht, os}) == False{} : Bool}

law browser_load_never_allows_write:
  for c: Sec.AuthCreds
  {Sec.http_request_allowed(Sec.RouteBrowserLoad{}, Sec.MethodWrite{}, c) == False{} : Bool}

law untrusted_host_always_rejected:
  for r: Sec.RouteKind
  for m: Sec.HttpMethod
  for o: Bool
  for j: Bool
  for ck: Bool
  for ky: Bool
  for ht: Bool
  for os: Bool
  {Sec.http_request_allowed(r, m, Sec.AuthCreds{False{}, o, j, ck, ky, ht, os}) == False{} : Bool}

law untrusted_origin_always_rejected:
  for r: Sec.RouteKind
  for m: Sec.HttpMethod
  for h: Bool
  for j: Bool
  for ck: Bool
  for ky: Bool
  for ht: Bool
  for os: Bool
  {Sec.http_request_allowed(r, m, Sec.AuthCreds{h, False{}, j, ck, ky, ht, os}) == False{} : Bool}

law write_without_json_always_rejected:
  for r: Sec.RouteKind
  for h: Bool
  for o: Bool
  for ck: Bool
  for ky: Bool
  for ht: Bool
  for os: Bool
  {Sec.http_request_allowed(r, Sec.MethodWrite{}, Sec.AuthCreds{h, o, False{}, ck, ky, ht, os}) == False{} : Bool}

law push_requires_https:
  for al: Bool
  for cr: Bool
  for se: Bool
  for so: Bool
  {Sec.push_allowed(False{}, al, cr, se, so) == False{} : Bool}

law push_requires_allowlist:
  for hp: Bool
  for cr: Bool
  for se: Bool
  for so: Bool
  {Sec.push_allowed(hp, False{}, cr, se, so) == False{} : Bool}

law fixed_command_changed_pin_refused:
  for t: Bool
  for pub: Bool
  for c: Bool
  for s: Bool
  {Sec.fixed_command_gate(False{}, False{}, False{}, t, pub, c, s) == Sec.FixedRefusedPinChanged{} : Sec.FixedCmdOutcome}

law fixed_command_publishes_requires_confirm:
  {Sec.fixed_command_gate(False{}, False{}, True{}, True{}, True{}, False{}, True{}) == Sec.FixedRefusedPublishConfirm{} : Sec.FixedCmdOutcome}

law dot_git_never_served:
  for nul: Bool
  for ins: Bool
  for wh: Bool
  for reg: Bool
  {Sec.path_allowed_in_root(nul, ins, True{}, wh, reg) == False{} : Bool}

law withheld_file_never_served:
  for nul: Bool
  for ins: Bool
  for dg: Bool
  for reg: Bool
  {Sec.path_allowed_in_root(nul, ins, dg, True{}, reg) == False{} : Bool}

law outside_root_never_served:
  for nul: Bool
  for dg: Bool
  for wh: Bool
  for reg: Bool
  {Sec.path_allowed_in_root(nul, False{}, dg, wh, reg) == False{} : Bool}

# --- 6. Automations, Watchers, Tracked Goals & Background Jobs --------------

law schedule_without_team_skips:
  for p: Bool
  for q: Bool
  for d: Bool
  for f: Bool
  for r: Bool
  for b: Bool
  {Auto.schedule_send_decision(Auto.NoConfirmedTeam{}, p, q, d, f, r, b) == Auto.SchedSkipped{} : Auto.ScheduleOutcome}

law scheduled_skill_never_queued:
  for r: Bool
  for q: Bool
  for p: Bool
  {Auto.is_queued(Auto.scheduled_skill_send(r, q, p)) == False{} : Bool}

law replying_team_holds_scheduled_skill:
  for q: Bool
  for p: Bool
  {Auto.scheduled_skill_send(True{}, q, p) == Auto.SchedBusy{} : Auto.ScheduleOutcome}

law queued_messages_hold_scheduled_skill:
  {Auto.scheduled_skill_send(False{}, True{}, False{}) == Auto.SchedBusy{} : Auto.ScheduleOutcome}

law idle_team_takes_scheduled_skill:
  {Auto.scheduled_skill_send(False{}, False{}, False{}) == Auto.SchedSent{} : Auto.ScheduleOutcome}

law new_chat_waits_for_its_skills_design:
  {Auto.new_chat_skill_send(True{}, True{}) == Auto.SchedBusy{} : Auto.ScheduleOutcome}

law new_chat_with_skills_never_queued:
  for s: Bool
  for d: Bool
  {Auto.is_queued(Auto.new_chat_skill_send(s, d)) == False{} : Bool}

law new_chat_goes_while_no_design_runs:
  for s: Bool
  {Auto.new_chat_skill_send(s, False{}) == Auto.SchedSent{} : Auto.ScheduleOutcome}

law automation_saved_with_new_several_skills_designs_the_team:
  {Auto.schedule_save_designs(True{}, True{}) == True{} : Bool}

law automation_saved_with_one_skill_designs_nothing:
  for s: Bool
  {Auto.schedule_save_designs(False{}, s) == False{} : Bool}

law automation_saved_with_its_skills_designs_nothing_again:
  for v: Bool
  {Auto.schedule_save_designs(v, False{}) == False{} : Bool}

law automation_save_refused_while_the_lead_may_not_design_writes_nothing:
  {Auto.schedule_save(True{}, False{}) == Auto.ScheduleSaveRefused{} : Auto.ScheduleSave}

law automation_saved_without_a_design_never_waits_on_the_lead:
  for m: Bool
  {Auto.schedule_save(False{}, m) == Auto.ScheduleSaved{} : Auto.ScheduleSave}

law paused_idle_chat_skips_schedule:
  for q: Bool
  for d: Bool
  for f: Bool
  for b: Bool
  {Auto.schedule_send_decision(Auto.TeamReady{}, False{}, True{}, q, d, f, b) == Auto.SchedSkipped{} : Auto.ScheduleOutcome}

law tracked_retry_capped_at_three:
  for st: Bool
  for ext: Bool
  for extra: Nat
  for tick: Bool
  for failed: Bool
  for done_: Bool
  for owns: Bool
  for en: Bool
  for once: Bool
  {Auto.can_retry_tracked(st, ext, 3n+extra, tick, failed, done_, owns, en, once) == False{} : Bool}

law tracked_retry_never_after_stop:
  for ext: Bool
  for a: Nat
  for tick: Bool
  for failed: Bool
  for done_: Bool
  for owns: Bool
  for en: Bool
  for once: Bool
  {Auto.can_retry_tracked(True{}, ext, a, tick, failed, done_, owns, en, once) == False{} : Bool}

law tracked_retry_never_for_webhook:
  for st: Bool
  for a: Nat
  for tick: Bool
  for failed: Bool
  for done_: Bool
  for owns: Bool
  for en: Bool
  for once: Bool
  {Auto.can_retry_tracked(st, True{}, a, tick, failed, done_, owns, en, once) == False{} : Bool}

law file_watch_never_fires_on_first_check:
  for iu: Bool
  for wc: Bool
  for tw: Bool
  for ch: Bool
  {Auto.file_watch_action(True{}, iu, wc, tw, ch) == Auto.WatchRecordOnly{} : Auto.WatchAction}

law file_watch_never_fires_while_folder_in_use:
  for fc: Bool
  for wc: Bool
  for tw: Bool
  for ch: Bool
  {Auto.file_watch_action(fc, True{}, wc, tw, ch) == Auto.WatchRecordOnly{} : Auto.WatchAction}

law job_never_starts_in_readonly:
  for en: Bool
  for win: Bool
  for cr: Nat
  for cl: Nat
  for tr: Nat
  for sl: Nat
  {Auto.can_start_job(en, win, Perm.ReadOnly{}, cr, cl, tr, sl) == False{} : Bool}

law job_never_starts_on_native_windows:
  for en: Bool
  for perm: Perm.Permission
  for cr: Nat
  for cl: Nat
  for tr: Nat
  for sl: Nat
  {Auto.can_start_job(en, True{}, perm, cr, cl, tr, sl) == False{} : Bool}

law job_wake_never_after_stop:
  for wq: Bool
  for del: Bool
  for w: Nat
  for lim: Nat
  {Auto.can_wake_after_job(wq, True{}, del, w, lim) == False{} : Bool}

law task_wake_never_resets_job_wakes:
  for rest: List<&2, Proj.WakeMsg>
  {Auto.job_wakes_in_a_row(Con{Proj.MsgAgentTaskWake{}, rest}) == Auto.job_wakes_in_a_row(rest) : Nat}

law autofix_never_resets_job_wakes:
  for rest: List<&2, Proj.WakeMsg>
  {Auto.job_wakes_in_a_row(Con{Proj.MsgAutoFix{}, rest}) == Auto.job_wakes_in_a_row(rest) : Nat}

# --- 7. Lead Review, Memory, Suggestions, Notifications & Publish -----------

law lead_design_never_toggles_review:
  for cur: Bool
  for prop: Bool
  {Feat.apply_design_lead_review(cur, prop) == cur : Bool}

law lead_review_skipped_when_stopped:
  for on: Bool
  for nr: Bool
  for p: Bool
  for q: Bool
  for d: Bool
  {Feat.can_run_lead_review(on, nr, True{}, p, q, d) == False{} : Bool}

law lead_review_skipped_when_paused:
  for on: Bool
  for nr: Bool
  for s: Bool
  for q: Bool
  for d: Bool
  {Feat.can_run_lead_review(on, nr, s, True{}, q, d) == False{} : Bool}

law agent_never_deletes_memory:
  for au: Bool
  for pu: Bool
  {Feat.can_agent_touch_memory(Feat.MemDelete{}, au, pu) == False{} : Bool}

law agent_never_edits_user_memory:
  for pu: Bool
  {Feat.can_agent_touch_memory(Feat.MemEdit{}, True{}, pu) == False{} : Bool}

law agent_never_edits_pinned_memory:
  for au: Bool
  {Feat.can_agent_touch_memory(Feat.MemEdit{}, au, True{}) == False{} : Bool}

law suggestion_without_safe_edit_is_readonly_deny:
  for hf: Bool
  {Feat.exploration_settings(hf, False{}) == Perm.PermSettings{Perm.ReadOnly{}, Perm.Deny{}} : Perm.PermSettings}

law stopped_reply_without_new_need_never_alerts:
  for init: Bool
  for nr: Bool
  {Feat.alert_transition(init, False{}, nr, Feat.EndStopped{}) == Feat.AlertNone{} : Feat.AlertKind}

law initial_snapshot_without_need_never_alerts:
  for nr: Bool
  for re: Feat.RunEndKind
  {Feat.alert_transition(True{}, False{}, nr, re) == Feat.AlertNone{} : Feat.AlertKind}

# A chat made and answered since the alerts' last look tells of its reply once its run is over, whether or
# not the reply changed since the look that first saw it (its run still ending then: its team checks, say).
law chat_made_since_last_look_alerts_its_reply:
  for rc: Bool
  {Feat.alert_transition(False{}, False{}, Feat.reply_is_new(True{}, False{}, True{}, rc), Feat.EndDone{}) == Feat.AlertDone{} : Feat.AlertKind}

# A branch's replies were copied: one being new is no reply of its own.
law branch_made_since_last_look_copied_no_reply:
  for mk: Bool
  for hr: Bool
  {Feat.reply_is_new(mk, True{}, hr, False{}) == False{} : Bool}

# A conversation with no reply has no new reply, made since the last look or not, whatever else changed.
law no_reply_is_no_new_reply:
  for mk: Bool
  for br: Bool
  for rc: Bool
  {Feat.reply_is_new(mk, br, False{}, rc) == False{} : Bool}

# A chat Relay handed back at one of its limits waits for the user until a message or a reply comes;
# Relay's other notes (a review, a stop) leave it waiting.
law hand_back_note_waits_for_the_user:
  for rest: List<&2, Feat.ChatEntry>
  {Feat.handed_back(Con{Feat.EntryHandBack{}, rest}) == True{} : Bool}

law message_or_reply_ends_the_hand_back:
  for rest: List<&2, Feat.ChatEntry>
  {Feat.handed_back(Con{Feat.EntryMessage{}, rest}) == False{} : Bool}

law relay_note_keeps_the_hand_back:
  for rest: List<&2, Feat.ChatEntry>
  {Feat.handed_back(Con{Feat.EntryNote{}, rest}) == Feat.handed_back(rest) : Bool}

law no_hand_back_without_its_note:
  {Feat.handed_back(Nil{}) == False{} : Bool}

# The hand-back needs the user once no run goes on, and never hides an approval or a team to confirm.
law idle_hand_back_needs_the_user:
  {Feat.needs_of(False{}, False{}, False{}, False{}, False{}, True{}) == Feat.NeedHandBack{} : Feat.NeedKind}

law hand_back_needs_nothing_while_the_team_works:
  for a: Bool
  for b: Bool
  for h: Bool
  {Feat.needs_of(False{}, False{}, True{}, a, b, h) == Feat.NeedNone{} : Feat.NeedKind}

law approval_comes_before_a_hand_back:
  for c: Bool
  for a: Bool
  for b: Bool
  for h: Bool
  for r: Bool
  {Feat.needs_of(True{}, c, r, a, b, h) == Feat.NeedApproval{} : Feat.NeedKind}

law question_comes_before_a_hand_back:
  for b: Bool
  for h: Bool
  {Feat.needs_of(False{}, False{}, False{}, True{}, b, h) == Feat.NeedAnswer{} : Feat.NeedKind}

# While Harness Relay has handed the chat back to the user, nothing it sends by itself starts the team: a job's
# end, an automatic team-check fix, a project's wake by another task's member. The user's own message does.
law job_end_waits_after_hand_back:
  {Orch.may_start_while(Perm.OriginJobWake{}, True{}) == False{} : Bool}

law auto_fix_message_waits_after_hand_back:
  {Orch.may_start_while(Perm.OriginAutoFix{}, True{}) == False{} : Bool}

law agent_wake_waits_after_hand_back:
  {Orch.may_start_while(Perm.OriginAgentTaskWake{}, True{}) == False{} : Bool}

law user_message_goes_on_after_hand_back:
  for h: Bool
  {Orch.may_start_while(Perm.OriginHuman{}, h) == True{} : Bool}

law nothing_waits_without_a_hand_back:
  for o: Perm.MessageOrigin
  {Orch.may_start_while(o, False{}) == True{} : Bool}

# The team checks are never sent back by themselves once the chat is handed back, and their fixes running out
# hands it back once, only at the cap.
law auto_fix_never_starts_after_hand_back:
  for on: Bool
  for s: Chk.CheckStatus
  for att: Nat
  for lim: Nat
  for p: Bool
  for uw: Bool
  for st: Bool
  for un: Bool
  {Chk.auto_fix_starts(on, s, att, lim, p, uw, st, un, True{}) == False{} : Bool}

law auto_fix_gives_up_once:
  for on: Bool
  for s: Chk.CheckStatus
  for att: Nat
  for lim: Nat
  for p: Bool
  for uw: Bool
  for st: Bool
  for un: Bool
  {Chk.auto_fix_gives_up(on, s, att, lim, p, uw, st, un, True{}) == False{} : Bool}

law auto_fix_never_gives_up_below_the_cap:
  for on: Bool
  for s: Chk.CheckStatus
  for p: Bool
  for uw: Bool
  for st: Bool
  for un: Bool
  for h: Bool
  {Chk.auto_fix_gives_up(on, s, 2n, 3n, p, uw, st, un, h) == False{} : Bool}

law auto_fix_never_starts_at_the_cap:
  for on: Bool
  for s: Chk.CheckStatus
  for p: Bool
  for uw: Bool
  for st: Bool
  for un: Bool
  for h: Bool
  {Chk.auto_fix_starts(on, s, 20n, 20n, p, uw, st, un, h) == False{} : Bool}

law auto_fix_starts_below_the_cap:
  {Chk.auto_fix_starts(True{}, Chk.CheckFailed{}, 0n, 1n, False{}, False{}, False{}, False{}, False{}) == True{} : Bool}

law auto_fix_gives_up_at_the_cap:
  {Chk.auto_fix_gives_up(True{}, Chk.CheckFailed{}, 3n, 3n, False{}, False{}, False{}, False{}, False{}) == True{} : Bool}

law error_never_gives_up:
  for h: Bool
  for on: Bool
  for p: Bool
  for uw: Bool
  for st: Bool
  for un: Bool
  {Chk.auto_fix_gives_up(on, Chk.CheckError{}, 3n, 3n, p, uw, st, un, h) == False{} : Bool}

# A job's end refused while the team worked hands the chat back at the run's end only when the user neither stopped
# the run nor spoke since, once; Harness Relay stopping keeps it for the run carried on after the restart.
law pending_hand_back_kept_while_stopping:
  for s: Bool
  for h: Bool
  for w: Nat
  for l: Nat
  {Orch.pending_job_hand_back(True{}, s, h, w, l) == Orch.PendingKeep{} : Orch.PendingStep}

law pending_hand_back_dropped_when_the_user_stops:
  for h: Bool
  for w: Nat
  for l: Nat
  {Orch.pending_job_hand_back(False{}, True{}, h, w, l) == Orch.PendingDrop{} : Orch.PendingStep}

law pending_hand_back_never_twice:
  for w: Nat
  for l: Nat
  {Orch.pending_job_hand_back(False{}, False{}, True{}, w, l) == Orch.PendingDrop{} : Orch.PendingStep}

law pending_hand_back_dropped_once_the_user_spoke:
  {Orch.pending_job_hand_back(False{}, False{}, False{}, 0n, 10n) == Orch.PendingDrop{} : Orch.PendingStep}

law pending_hand_back_written_at_the_limit:
  {Orch.pending_job_hand_back(False{}, False{}, False{}, 10n, 10n) == Orch.PendingWrite{} : Orch.PendingStep}

# A project's wakes running out hand the chat back once, only at the cap, never for the user's own message.
law wake_cap_hands_back_once:
  for t: Proj.MessageTarget
  for b: Bool
  for w: Nat
  for r: Bool
  for p: Bool
  for q: Bool
  for s: Bool
  for team: Bool
  {Proj.wake_cap_hands_back(t, b, w, r, p, q, s, True{}, team) == False{} : Bool}

law user_message_never_hands_back_at_the_cap:
  for t: Proj.MessageTarget
  for w: Nat
  for r: Bool
  for p: Bool
  for q: Bool
  for s: Bool
  for h: Bool
  for team: Bool
  {Proj.wake_cap_hands_back(t, True{}, w, r, p, q, s, h, team) == False{} : Bool}

law no_hand_back_below_the_wake_cap:
  for t: Proj.MessageTarget
  for b: Bool
  for r: Bool
  for p: Bool
  for q: Bool
  for s: Bool
  for h: Bool
  for team: Bool
  {Proj.wake_cap_hands_back(t, b, 2n, r, p, q, s, h, team) == False{} : Bool}

law wake_cap_hands_back_an_idle_task:
  {Proj.wake_cap_hands_back(Proj.ToThread{}, False{}, 3n, False{}, False{}, False{}, False{}, False{}, True{}) == True{} : Bool}

law wake_cap_never_wakes:
  for r: Bool
  for p: Bool
  for q: Bool
  for s: Bool
  for h: Bool
  for team: Bool
  {Proj.can_wake_thread(Proj.ToThread{}, False{}, 3n, r, p, q, s, h, team) == False{} : Bool}

law publish_requires_confirmation:
  for sess: Bool
  for snap: Bool
  {Feat.can_publish_app(False{}, sess, snap) == False{} : Bool}

law publish_requires_unchanged_snapshot:
  for conf: Bool
  for sess: Bool
  {Feat.can_publish_app(conf, sess, False{}) == False{} : Bool}

# --- 8. Interactive Replies (Generative UI) ---------------------------------

law ui_explore_never_pauses:
  for has_inputs: Bool
  {GenUi.ui_block_asks(GenUi.UiExplore{}, has_inputs) == False{} : Bool}

law ui_display_only_never_pauses:
  for intent: GenUi.UiIntent
  {GenUi.ui_block_asks(intent, False{}) == False{} : Bool}

law ui_decide_with_inputs_pauses:
  {GenUi.ui_block_asks(GenUi.UiDecide{}, True{}) == True{} : Bool}

law ui_toggle_off_never_extracts:
  for valid: Bool
  {GenUi.can_extract_generative_ui(False{}, valid) == False{} : Bool}

law ui_answer_never_twice:
  for ask: Bool
  for wait: Bool
  for busy: Bool
  for valid: Bool
  {GenUi.can_submit_ui_answer(ask, True{}, wait, busy, valid) == False{} : Bool}

law ui_answer_never_when_not_waiting:
  for ask: Bool
  for ans: Bool
  for busy: Bool
  for valid: Bool
  {GenUi.can_submit_ui_answer(ask, ans, False{}, busy, valid) == False{} : Bool}

law ui_answer_never_when_busy:
  for ask: Bool
  for ans: Bool
  for wait: Bool
  for valid: Bool
  {GenUi.can_submit_ui_answer(ask, ans, wait, True{}, valid) == False{} : Bool}

law ui_answer_requires_valid_schema:
  for ask: Bool
  for ans: Bool
  for wait: Bool
  for busy: Bool
  {GenUi.can_submit_ui_answer(ask, ans, wait, busy, False{}) == False{} : Bool}

law ui_branch_clears_waiting_answer:
  for had: Bool
  {GenUi.branch_keeps_ui_answer(True{}, True{}, had) == False{} : Bool}

law ui_branch_keeps_non_waiting_answer:
  for ask: Bool
  {GenUi.branch_keeps_ui_answer(ask, False{}, True{}) == True{} : Bool}

law widget_bridge_never_auto_sends:
  for action: GenUi.WidgetAction
  {GenUi.widget_bridge_auto_sends(action) == False{} : Bool}

law widget_file_rejects_non_html:
  for root: Bool
  for cap: Bool
  {GenUi.can_serve_widget_file(False{}, root, cap) == False{} : Bool}

law widget_file_rejects_outside_root:
  for html: Bool
  for cap: Bool
  {GenUi.can_serve_widget_file(html, False{}, cap) == False{} : Bool}

law widget_file_rejects_oversized:
  for html: Bool
  for root: Bool
  {GenUi.can_serve_widget_file(html, root, False{}) == False{} : Bool}

# --- 9. Meeting Notes & Voice Input (Local / Cloud) -------------------------

law meeting_single_recording_lock:
  {Feat.meeting_start_gate(True{}) == Feat.MeetConflict{} : Feat.MeetingStartOutcome}

law meeting_lease_expiry_pauses_recording:
  for sil: Bool
  {Feat.meeting_lease_tick(Feat.MeetRecording{}, True{}, sil) == Feat.MeetPaused{} : Feat.MeetingState}

law meeting_silence_timeout_ends_recording:
  {Feat.meeting_lease_tick(Feat.MeetRecording{}, False{}, True{}) == Feat.MeetEnded{} : Feat.MeetingState}

law meeting_paused_never_expires_on_lease:
  for exp: Bool
  for sil: Bool
  {Feat.meeting_lease_tick(Feat.MeetPaused{}, exp, sil) == Feat.MeetPaused{} : Feat.MeetingState}

law meeting_tool_scoped_to_conversation:
  for has: Bool
  {Feat.can_agent_read_meeting(False{}, has) == False{} : Bool}

law meeting_audio_refused_at_segment_limit:
  for st: Feat.MeetingState
  {Feat.can_append_meeting_audio(st, False{}) == False{} : Bool}

law meeting_audio_refused_in_prep_and_ended:
  for lim: Bool
  {Feat.can_append_meeting_audio(Feat.MeetPrep{}, lim) == False{} : Bool}

law meeting_audio_refused_when_ended:
  for lim: Bool
  {Feat.can_append_meeting_audio(Feat.MeetEnded{}, lim) == False{} : Bool}

law meeting_audio_allowed_while_paused_flush:
  {Feat.can_append_meeting_audio(Feat.MeetPaused{}, True{}) == True{} : Bool}

law voice_cloud_ready_without_local_engine:
  {Feat.voice_is_ready(Feat.VoiceCloud{}, False{}, False{}, True{}, True{}) == True{} : Bool}

law voice_cloud_requires_backend:
  for le: Bool
  for lm: Bool
  for cm: Bool
  {Feat.voice_is_ready(Feat.VoiceCloud{}, le, lm, False{}, cm) == False{} : Bool}

law voice_cloud_requires_model:
  for le: Bool
  for lm: Bool
  for cb: Bool
  {Feat.voice_is_ready(Feat.VoiceCloud{}, le, lm, cb, False{}) == False{} : Bool}

law voice_cloud_explicit_transcriptions_overrides:
  for mh: Bool
  for mm: Bool
  {Feat.resolve_cloud_api(Feat.ApiTranscriptions{}, mh, mm) == Feat.ResolvedTranscriptions{} : Feat.CloudApiResolved}

law voice_cloud_explicit_chat_audio_overrides:
  for mh: Bool
  for mm: Bool
  {Feat.resolve_cloud_api(Feat.ApiChatAudio{}, mh, mm) == Feat.ResolvedChatAudio{} : Feat.CloudApiResolved}

law voice_cloud_multimodal_host_auto_uses_chat_audio:
  for mm: Bool
  {Feat.resolve_cloud_api(Feat.ApiAuto{}, True{}, mm) == Feat.ResolvedChatAudio{} : Feat.CloudApiResolved}

# --- 10. Labs: CodeAct / RLM & Decision Model -------------------------------

law lab_tools_off_never_runs:
  for nw: Bool
  for sb: Bool
  for ht: Bool
  {Feat.can_run_lab_tools(Feat.LabOff{}, nw, sb, ht) == False{} : Bool}

law lab_tools_refused_on_native_windows:
  for mode: Feat.LabToolMode
  for sb: Bool
  for ht: Bool
  {Feat.can_run_lab_tools(mode, True{}, sb, ht) == False{} : Bool}

law lab_tools_refused_without_sandbox:
  for mode: Feat.LabToolMode
  for nw: Bool
  for ht: Bool
  {Feat.can_run_lab_tools(mode, nw, False{}, ht) == False{} : Bool}

law run_code_always_sandboxed_even_in_full_access:
  for perm: Perm.Permission
  {Feat.run_code_uses_sandbox(perm) == True{} : Bool}

law rlm_never_accepts_non_toolless_cli:
  for cfg: Bool
  {Feat.can_use_rlm_source(Feat.RlmOtherCli{}, cfg) == False{} : Bool}

law decision_off_always_escalates:
  for g: Bool
  for u: Bool
  for o: Bool
  for a: Bool
  for ab: Bool
  for c: Bool
  {Feat.can_use_decision_gate(Feat.DecOff{}, g, u, o, a, ab, c) == False{} : Bool}

law decision_gate_off_always_escalates:
  for b: Feat.DecisionBackend
  for u: Bool
  for o: Bool
  for a: Bool
  for ab: Bool
  for c: Bool
  {Feat.can_use_decision_gate(b, False{}, u, o, a, ab, c) == False{} : Bool}

law decision_own_relay_port_blocked:
  for b: Feat.DecisionBackend
  for g: Bool
  for u: Bool
  for a: Bool
  for ab: Bool
  for c: Bool
  {Feat.can_use_decision_gate(b, g, u, True{}, a, ab, c) == False{} : Bool}

law decision_abstain_always_escalates:
  for b: Feat.DecisionBackend
  for g: Bool
  for u: Bool
  for o: Bool
  for a: Bool
  for c: Bool
  {Feat.can_use_decision_gate(b, g, u, o, a, True{}, c) == False{} : Bool}

law decision_low_confidence_always_escalates:
  for b: Feat.DecisionBackend
  for g: Bool
  for u: Bool
  for o: Bool
  for a: Bool
  for ab: Bool
  {Feat.can_use_decision_gate(b, g, u, o, a, ab, False{}) == False{} : Bool}

law decision_approval_never_approves_outside_sandbox:
  for g: Bool
  for a: Bool
  for s: Bool
  {Feat.decision_can_auto_approve(g, True{}, a, s) == False{} : Bool}

law decision_approval_requires_safe_true:
  for g: Bool
  for os: Bool
  for a: Bool
  {Feat.decision_can_auto_approve(g, os, a, False{}) == False{} : Bool}

law decision_lead_review_never_skips_with_changed_files:
  for g: Bool
  for fc: Bool
  for sk: Bool
  {Feat.decision_can_skip_lead_review(g, True{}, fc, sk) == False{} : Bool}

law decision_lead_review_never_skips_with_failed_checks:
  for g: Bool
  for cf: Bool
  for sk: Bool
  {Feat.decision_can_skip_lead_review(g, cf, True{}, sk) == False{} : Bool}

law decision_round_never_stops_on_round_one:
  for g: Bool
  for cv: Bool
  {Feat.decision_can_stop_round(g, True{}, cv) == False{} : Bool}

law decision_gpu_recommends_winnow:
  {Feat.recommended_decision_preset(True{}) == Feat.PresetWinnowE4b{} : Feat.DecisionPreset}

law decision_cpu_recommends_laya_auto:
  {Feat.recommended_decision_preset(False{}) == Feat.PresetLayaAuto{} : Feat.DecisionPreset}

# --- 11. Focus Reading ------------------------------------------------------

law focus_off_never_folds:
  for l: Bool
  for w: Bool
  for fl: Bool
  for fa: Bool
  for o: Bool
  for m: Bool
  {Focus.replies_fold(False{}, l, w, fl, fa, o, m) == False{} : Bool}

law focus_live_reply_never_folds:
  for f: Bool
  for w: Bool
  for fl: Bool
  for fa: Bool
  for o: Bool
  for m: Bool
  {Focus.replies_fold(f, True{}, w, fl, fa, o, m) == False{} : Bool}

law focus_waiting_reply_never_folds:
  for f: Bool
  for l: Bool
  for fl: Bool
  for fa: Bool
  for o: Bool
  for m: Bool
  {Focus.replies_fold(f, l, True{}, fl, fa, o, m) == False{} : Bool}

law focus_reply_answered_later_never_folds:
  for f: Bool
  for l: Bool
  for wa: Bool
  for fl: Bool
  for fa: Bool
  for o: Bool
  for m: Bool
  {Focus.replies_fold(f, l, Focus.waits_on_user(wa, True{}), fl, fa, o, m) == False{} : Bool}

law focus_flagged_reply_never_folds:
  for f: Bool
  for l: Bool
  for w: Bool
  for fa: Bool
  for o: Bool
  for m: Bool
  {Focus.replies_fold(f, l, w, True{}, fa, o, m) == False{} : Bool}

law focus_failed_reply_never_folds:
  for f: Bool
  for l: Bool
  for w: Bool
  for fl: Bool
  for o: Bool
  for m: Bool
  {Focus.replies_fold(f, l, w, fl, True{}, o, m) == False{} : Bool}

law focus_opened_reply_stays_open:
  for f: Bool
  for l: Bool
  for w: Bool
  for fl: Bool
  for fa: Bool
  for m: Bool
  {Focus.replies_fold(f, l, w, fl, fa, True{}, m) == False{} : Bool}

law focus_nothing_more_never_folds:
  for f: Bool
  for l: Bool
  for w: Bool
  for fl: Bool
  for fa: Bool
  for o: Bool
  {Focus.replies_fold(f, l, w, fl, fa, o, False{}) == False{} : Bool}

law focus_cards_that_ask_never_hidden:
  for folds: Bool
  for answer: Bool
  {Focus.segment_hidden(folds, Focus.SegAsk{}, answer) == False{} : Bool}

law focus_notes_never_hidden:
  for folds: Bool
  for answer: Bool
  {Focus.segment_hidden(folds, Focus.SegNote{}, answer) == False{} : Bool}

law focus_answer_never_hidden:
  for folds: Bool
  {Focus.segment_hidden(folds, Focus.SegText{}, True{}) == False{} : Bool}

law focus_unfolded_reply_hides_nothing:
  for kind: Focus.SegKind
  for answer: Bool
  {Focus.segment_hidden(False{}, kind, answer) == False{} : Bool}

law focus_decisions_always_listed:
  for running: Bool
  {Focus.needs_listed(Focus.NeedDecision{}, running, True{}) == True{} : Bool}

law focus_lists_only_what_waits:
  for kind: Focus.NeedKind
  for running: Bool
  {Focus.needs_listed(kind, running, False{}) == False{} : Bool}

law focus_review_summary_only_from_lead_review:
  for s: Bool
  {Focus.digest_has_review_summary(False{}, s) == False{} : Bool}

law focus_joined_message_never_starts_round:
  {Focus.starts_round(Focus.MsgJoined{}) == False{} : Bool}

law focus_question_starts_round:
  {Focus.starts_round(Focus.MsgAsked{}) == True{} : Bool}

law focus_reply_never_starts_round:
  {Focus.starts_round(Focus.MsgReply{}) == False{} : Bool}

law focus_read_only_in_front:
  for e: Bool
  for n: Bool
  {Focus.records_read(False{}, e, n) == False{} : Bool}

law focus_read_only_at_the_end:
  for v: Bool
  for n: Bool
  {Focus.records_read(v, False{}, n) == False{} : Bool}

law focus_read_never_moves_back:
  for v: Bool
  for e: Bool
  {Focus.records_read(v, e, False{}) == False{} : Bool}

law focus_reading_end_only_for_the_latest_review:
  for a: Bool
  {Focus.at_reading_end(False{}, False{}, a) == False{} : Bool}

law focus_reading_end_only_where_the_digest_is:
  for l: Bool
  {Focus.at_reading_end(False{}, l, False{}) == False{} : Bool}

# --- Context workspace (`bend/context_workspace.bend`) ----------------------

# `context_run` is granted only with the tool library's row on, in a chat that may edit files, where Harness Relay's
# sandbox runs or was not asked yet.
law context_run_granted_only_while_on:
  for p: Perm.Permission
  for w: Bool
  for k: Bool
  {CtxWs.context_run_granted(False{}, p, w, k) == False{} : Bool}

law context_run_never_granted_in_read_only:
  for on: Bool
  for w: Bool
  for k: Bool
  {CtxWs.context_run_granted(on, Perm.ReadOnly{}, w, k) == False{} : Bool}

law context_run_never_granted_on_native_windows:
  for on: Bool
  for p: Perm.Permission
  for k: Bool
  {CtxWs.context_run_granted(on, p, True{}, k) == False{} : Bool}

law context_run_never_granted_where_the_sandbox_said_no:
  for on: Bool
  for p: Perm.Permission
  for w: Bool
  {CtxWs.context_run_granted(on, p, w, True{}) == False{} : Bool}

# Called in a read-only chat anyway, it refuses.
law context_run_refused_in_read_only:
  for w: Bool
  for s: Bool
  {CtxWs.context_run_outcome(Perm.ReadOnly{}, w, s) == CtxWs.CtxRunRefused{} : CtxWs.CtxRunOutcome}

# It never runs outside the sandbox: refused on native Windows and where the sandbox cannot start, at every permission.
law context_run_refused_on_native_windows:
  for p: Perm.Permission
  for s: Bool
  {CtxWs.context_run_outcome(p, True{}, s) == CtxWs.CtxRunRefused{} : CtxWs.CtxRunOutcome}

law context_run_refused_without_the_sandbox:
  for p: Perm.Permission
  for w: Bool
  {CtxWs.context_run_outcome(p, w, False{}) == CtxWs.CtxRunRefused{} : CtxWs.CtxRunOutcome}

# What a turn is granted runs, where the sandbox does: the grant and the call agree on the permission.
law context_run_granted_runs_where_the_sandbox_does:
  for on: Bool
  for p: Perm.Permission
  for k: Bool
  {Bool.and(CtxWs.context_run_granted(on, p, False{}, k), CtxWs.run_is_refused(CtxWs.context_run_outcome(p, False{}, True{}))) == False{} : Bool}

# The sandbox is read-only, needed (where an ordinary run at full access has none), reaches no host and writes nothing
# of the working directories, whatever the chat's permission.
law context_sandbox_read_only_at_every_permission:
  for p: Perm.Permission
  {CtxWs.context_sandbox_perm(p) == Perm.ReadOnly{} : Perm.Permission}

law context_sandbox_required_at_every_permission:
  for p: Perm.Permission
  {Perm.sandbox_required(CtxWs.context_sandbox_perm(p), False{}) == True{} : Bool}

law context_sandbox_reaches_no_host:
  for p: Perm.Permission
  {CtxWs.context_sandbox_hosts(p) == False{} : Bool}

law context_sandbox_writes_no_working_directory:
  for p: Perm.Permission
  {CtxWs.context_sandbox_writes_cwd(p) == False{} : Bool}

# Below full access, where the sandbox runs, `context_index` reads a file's bytes inside it.
law context_index_reads_in_the_sandbox_below_full_access:
  for p: Perm.Permission
  {CtxWs.context_index_reads_in_sandbox(p, False{}, True{}) == Bool.not(CtxWs.is_full(p)) : Bool}

# Below full access, on every system, the server never opens a file `context_index` was given, sandbox or not.
law context_index_server_opens_no_file_below_full_access:
  for p: Perm.Permission
  for w: Bool
  for ok: Bool
  {CtxWs.context_index_server_opens(p, w, ok) == CtxWs.is_full(p) : Bool}

# There, a file is read only inside Harness Relay's sandbox, or not at all.
law context_index_reads_a_file_below_full_access_only_in_the_sandbox:
  for p: Perm.Permission
  for w: Bool
  for ok: Bool
  {Bool.or(Bool.not(CtxWs.context_index_reads_file(p, w, ok)), Bool.or(CtxWs.is_full(p), CtxWs.context_index_reads_in_sandbox(p, w, ok))) == True{} : Bool}

# What a member's own run may not read (at any permission), Context workspace may not read either: `context_run`
# and `context_index` read with the conversation's place, which keeps what the turn keeps below full access.
law context_keeps_what_a_member_run_keeps:
  for q: Perm.Permission
  for x: CtxWs.CtxPath
  {Bool.or(Bool.not(CtxWs.turn_keeps(q, x)), CtxWs.context_keeps(x)) == True{} : Bool}

# A project's secret file the walk found, or one in a folder it could not read, is kept.
law context_keeps_a_secret_file_found:
  for within: Bool
  for ok: Bool
  for c: Bool
  {CtxWs.context_keeps(CtxWs.ProjectFilePath{Proj.folder_reach(within, ok, False{}), True{}, c}) == True{} : Bool}

law context_keeps_an_unread_folder_whole:
  for m: Bool
  for c: Bool
  {CtxWs.context_keeps(CtxWs.ProjectFilePath{Proj.UnreadFolder{}, m, c}) == True{} : Bool}

# It reads the turn's own folders, in a private root (a parallel-mode worktree) too.
law context_reads_its_own_folders:
  {CtxWs.context_keeps(CtxWs.OwnPath{}) == False{} : Bool}

# `context_index` never opens a file the member's own run may not read.
law context_index_never_opens_what_a_member_run_keeps:
  for q: Perm.Permission
  for x: CtxWs.CtxPath
  for n: Bool
  for i: Bool
  for g: Bool
  for r: Bool
  for w: Bool
  for l: Bool
  for s: Bool
  for b: Bool
  {Bool.or(Bool.not(CtxWs.turn_keeps(q, x)), CtxWs.is_unopened(CtxWs.context_index_outcome(n, i, g, CtxWs.context_keeps(x), r, w, l, s, b))) == True{} : Bool}

# `context_fetch` reaches a host only at full access, or once it was allowed: always, by the lead member's review, or
# by the user.
law context_fetch_reaches_a_host_only_at_full_access_or_allowed:
  for p: Perm.Permission
  for a: CtxWs.HostAsk
  for al: Bool
  for l: Bool
  for u: Bool
  {Bool.or(Bool.not(CtxWs.host_allowed(p, a, CtxWs.HostVerdict{al, l, u})), Bool.or(CtxWs.is_full(p), Bool.or(al, Bool.or(l, u)))) == True{} : Bool}

# Below full access, a conversation that asks nobody reaches no host.
law context_fetch_asking_nobody_reaches_nothing_below_full_access:
  for p: Perm.Permission
  for v: CtxWs.HostVerdict
  {Bool.and(Bool.not(CtxWs.is_full(p)), CtxWs.host_allowed(p, CtxWs.AskNobody{}, v)) == False{} : Bool}

# An automation's run reaches, below full access, only a host always allowed or approved by the lead member's review:
# what the user would answer is never asked.
law context_fetch_unattended_reaches_only_what_is_always_allowed:
  for p: Perm.Permission
  for u: Bool
  {CtxWs.host_allowed(p, CtxWs.AskUnattended{}, CtxWs.HostVerdict{False{}, False{}, u}) == CtxWs.is_full(p) : Bool}

# At full access, no question.
law context_fetch_asks_nothing_at_full_access:
  for a: CtxWs.HostAsk
  for v: CtxWs.HostVerdict
  {CtxWs.host_allowed(Perm.Full{}, a, v) == True{} : Bool}

# Nothing is reached when the first host is not allowed, and a redirect's host is reached only when it is the same
# host, or itself allowed (else it is not reached).
law context_fetch_reaches_nothing_past_a_refused_first_host:
  for p: Perm.Permission
  for a: CtxWs.HostAsk
  for v: CtxWs.HostVerdict
  for same: Bool
  {Bool.and(Bool.not(CtxWs.is_full(p)), CtxWs.reaches_any(CtxWs.context_fetch_reach(p, a, CtxWs.HostVerdict{False{}, False{}, False{}}, v, same))) == False{} : Bool}

law context_fetch_redirect_needs_its_own_approval:
  for same: Bool
  for p: Perm.Permission
  for a: CtxWs.HostAsk
  for f: CtxWs.HostVerdict
  for v: CtxWs.HostVerdict
  {Bool.or(same, Bool.or(CtxWs.host_allowed(p, a, v), Bool.not(CtxWs.reaches_second(CtxWs.context_fetch_reach(p, a, f, v, same))))) == True{} : Bool}

# Whatever the permission and the answers: no address nearby, no scheme but http(s), no credentials in the URL.
law context_fetch_never_reaches_a_nearby_address:
  for p: Perm.Permission
  for a: CtxWs.HostAsk
  for v: CtxWs.HostVerdict
  for h: Bool
  for c: Bool
  {CtxWs.context_fetch_hop_sent(p, a, v, h, c, True{}) == False{} : Bool}

law context_fetch_only_http:
  for p: Perm.Permission
  for a: CtxWs.HostAsk
  for v: CtxWs.HostVerdict
  for c: Bool
  for n: Bool
  {CtxWs.context_fetch_hop_sent(p, a, v, False{}, c, n) == False{} : Bool}

law context_fetch_never_sends_url_credentials:
  for p: Perm.Permission
  for a: CtxWs.HostAsk
  for v: CtxWs.HostVerdict
  for h: Bool
  for n: Bool
  {CtxWs.context_fetch_hop_sent(p, a, v, h, True{}, n) == False{} : Bool}

# `context_index` refuses before it opens the file: a withheld file (closing it would drop the server's locks), a NUL in
# the path, a path outside the working directories, in a `.git` folder or kept by the place, anything but a regular
# file, a file of several links, a file over the size limit.
law context_index_never_opens_a_withheld_file:
  for n: Bool
  for i: Bool
  for g: Bool
  for k: Bool
  for r: Bool
  for l: Bool
  for s: Bool
  for b: Bool
  {CtxWs.context_index_outcome(n, i, g, k, r, True{}, l, s, b) == CtxWs.IndexRefusedUnopened{} : CtxWs.CtxIndexOutcome}

law context_index_refuses_a_nul_unopened:
  for i: Bool
  for g: Bool
  for k: Bool
  for r: Bool
  for w: Bool
  for l: Bool
  for s: Bool
  for b: Bool
  {CtxWs.context_index_outcome(True{}, i, g, k, r, w, l, s, b) == CtxWs.IndexRefusedUnopened{} : CtxWs.CtxIndexOutcome}

law context_index_refuses_outside_the_roots_unopened:
  for n: Bool
  for g: Bool
  for k: Bool
  for r: Bool
  for w: Bool
  for l: Bool
  for s: Bool
  for b: Bool
  {CtxWs.context_index_outcome(n, False{}, g, k, r, w, l, s, b) == CtxWs.IndexRefusedUnopened{} : CtxWs.CtxIndexOutcome}

law context_index_refuses_dot_git_unopened:
  for n: Bool
  for i: Bool
  for k: Bool
  for r: Bool
  for w: Bool
  for l: Bool
  for s: Bool
  for b: Bool
  {CtxWs.context_index_outcome(n, i, True{}, k, r, w, l, s, b) == CtxWs.IndexRefusedUnopened{} : CtxWs.CtxIndexOutcome}

law context_index_refuses_a_kept_path_unopened:
  for n: Bool
  for i: Bool
  for g: Bool
  for r: Bool
  for w: Bool
  for l: Bool
  for s: Bool
  for b: Bool
  {CtxWs.context_index_outcome(n, i, g, True{}, r, w, l, s, b) == CtxWs.IndexRefusedUnopened{} : CtxWs.CtxIndexOutcome}

law context_index_refuses_a_non_regular_file_unopened:
  for n: Bool
  for i: Bool
  for g: Bool
  for k: Bool
  for w: Bool
  for l: Bool
  for s: Bool
  for b: Bool
  {CtxWs.context_index_outcome(n, i, g, k, False{}, w, l, s, b) == CtxWs.IndexRefusedUnopened{} : CtxWs.CtxIndexOutcome}

law context_index_refuses_several_links_unopened:
  for n: Bool
  for i: Bool
  for g: Bool
  for k: Bool
  for r: Bool
  for w: Bool
  for s: Bool
  for b: Bool
  {CtxWs.context_index_outcome(n, i, g, k, r, w, True{}, s, b) == CtxWs.IndexRefusedUnopened{} : CtxWs.CtxIndexOutcome}

law context_index_refuses_an_oversize_file_unopened:
  for n: Bool
  for i: Bool
  for g: Bool
  for k: Bool
  for r: Bool
  for w: Bool
  for l: Bool
  for b: Bool
  {CtxWs.context_index_outcome(n, i, g, k, r, w, l, False{}, b) == CtxWs.IndexRefusedUnopened{} : CtxWs.CtxIndexOutcome}

law context_index_refuses_a_binary_file:
  {CtxWs.context_index_outcome(False{}, True{}, False{}, False{}, True{}, False{}, False{}, True{}, True{}) == CtxWs.IndexRefusedOpened{} : CtxWs.CtxIndexOutcome}

# Steering refuses nothing but a command that would print a whole web page, and only one `context_fetch` could read;
# the team's own refusal stays.
law context_steer_refuses_only_page_dumps:
  for cli: CtxWs.CtxHookCli
  for c: Bool
  for a: Bool
  for call: CtxWs.CtxHookCall
  {Bool.and(CtxWs.steer_refuses(cli, c, a, call), Bool.not(CtxWs.page_dump_of(call))) == False{} : Bool}

law context_steer_never_refuses_what_context_fetch_cannot_read:
  for cli: CtxWs.CtxHookCli
  for c: Bool
  for a: Bool
  for call: CtxWs.CtxHookCall
  {Bool.and(CtxWs.steer_refuses(cli, c, a, call), Bool.not(CtxWs.fetchable_of(call))) == False{} : Bool}

# The steering hook looks a page's host up with full access only; below it what it refuses rests on the URL's text
# alone, and with full access a host not found public is let through.
law context_steer_looks_up_only_with_full_access:
  {CtxWs.steer_looks_up(False{}) == False{} : Bool}

law context_steer_below_full_access_reads_the_url_alone:
  for t: Bool
  for p: Bool
  {CtxWs.hook_fetchable(False{}, t, p) == t : Bool}

law context_steer_with_full_access_lets_a_host_not_found_public_through:
  for t: Bool
  {CtxWs.hook_fetchable(True{}, t, False{}) == False{} : Bool}

law context_before_refuses_only_page_dumps_the_team_let_pass:
  for cli: CtxWs.CtxHookCli
  for c: Bool
  for a: Bool
  for call: CtxWs.CtxHookCall
  {Bool.and(CtxWs.context_before_refuses(False{}, cli, c, a, call), Bool.not(CtxWs.page_dump_of(call))) == False{} : Bool}

law context_before_keeps_the_teams_refusal:
  for cli: CtxWs.CtxHookCli
  for c: Bool
  for a: Bool
  for call: CtxWs.CtxHookCall
  {CtxWs.context_before_refuses(True{}, cli, c, a, call) == True{} : Bool}

# A CLI that starts a program per hook steers only where the team's hooks cover commands already.
law context_steer_starts_no_program_more:
  for cli: CtxWs.CtxHookCli
  for a: Bool
  for call: CtxWs.CtxHookCall
  {Bool.and(CtxWs.per_program(cli), CtxWs.steer_refuses(cli, False{}, a, call)) == False{} : Bool}

# Pi's gate asks before a call whenever the team has before hooks of any kind, on commands or not, and never for
# Context workspace alone: Pi steers exactly there.
law context_pis_gate_asks_with_the_teams_before_hooks_of_any_kind:
  for c: Bool
  for a: Bool
  {CtxWs.asked_before(CtxWs.HookPi{}, c, a) == a : Bool}

law context_pi_steers_only_where_its_gate_asks:
  for c: Bool
  for call: CtxWs.CtxHookCall
  {CtxWs.steer_refuses(CtxWs.HookPi{}, c, False{}, call) == False{} : Bool}

law context_pi_steers_with_the_teams_before_hooks_on_edits_only:
  {CtxWs.steer_refuses(CtxWs.HookPi{}, False{}, True{}, CtxWs.HookCommand{True{}, True{}}) == True{} : Bool}

# A CLI that starts a program per hook is asked about commands before a call exactly as the team's hooks ask (no
# program starts before every command for Context workspace), and after one wherever a hook program can be had: the
# team's, or the gateway's grant. Pi's hooks before a call list the kinds the team's do; Claude Code's are always asked.
law context_hooks_add_no_before_kind_to_codex_or_copilot:
  for c: Bool
  for p: Bool
  {CtxWs.command_kind_asked(CtxWs.HookProgramBoth{}, CtxWs.HookBefore{}, c, p) == c : Bool}

law context_hooks_add_no_before_kind_to_muse:
  for c: Bool
  for p: Bool
  {CtxWs.command_kind_asked(CtxWs.HookProgramReplaces{}, CtxWs.HookBefore{}, c, p) == c : Bool}

law context_hooks_add_an_after_hook_to_codex_or_copilot_only_with_a_program:
  for c: Bool
  {CtxWs.command_kind_asked(CtxWs.HookProgramBoth{}, CtxWs.HookAfter{}, c, False{}) == c : Bool}

law context_hooks_add_an_after_hook_to_muse_only_with_a_program:
  for c: Bool
  {CtxWs.command_kind_asked(CtxWs.HookProgramReplaces{}, CtxWs.HookAfter{}, c, False{}) == c : Bool}

law context_hooks_add_an_after_hook_to_codex_or_copilot_with_a_program:
  for c: Bool
  {CtxWs.command_kind_asked(CtxWs.HookProgramBoth{}, CtxWs.HookAfter{}, c, True{}) == True{} : Bool}

law context_hooks_add_an_after_hook_to_muse_with_a_program:
  for c: Bool
  {CtxWs.command_kind_asked(CtxWs.HookProgramReplaces{}, CtxWs.HookAfter{}, c, True{}) == True{} : Bool}

law context_hooks_leave_pis_gate_as_the_team_has_it:
  for c: Bool
  for p: Bool
  {CtxWs.command_kind_asked(CtxWs.HookPi{}, CtxWs.HookBefore{}, c, p) == c : Bool}

law context_hooks_never_for_a_cli_without_hooks:
  for w: CtxWs.HookWhen
  for c: Bool
  for p: Bool
  {CtxWs.command_kind_asked(CtxWs.HookNone{}, w, c, p) == False{} : Bool}

# Capture replaces only a long shell command's output, of a CLI whose hooks may, never a Context workspace tool's; never
# a result the call keeps (one its CLI set aside itself, one from Codex's code mode), nor files the agent printed, nor a
# command's output a second time in a turn.
law context_capture_never_replaces_a_context_tools_output:
  for cli: CtxWs.CtxHookCli
  for k: Bool
  for p: Bool
  for a: Bool
  for c: Bool
  for o: Bool
  {CtxWs.capture_replaces(cli, k, p, a, c, True{}, o) == False{} : Bool}

law context_capture_never_replaces_a_short_output:
  for cli: CtxWs.CtxHookCli
  for k: Bool
  for p: Bool
  for a: Bool
  for c: Bool
  for t: Bool
  {CtxWs.capture_replaces(cli, k, p, a, c, t, False{}) == False{} : Bool}

law context_capture_only_a_commands_output:
  for cli: CtxWs.CtxHookCli
  for k: Bool
  for p: Bool
  for a: Bool
  for t: Bool
  for o: Bool
  {CtxWs.capture_replaces(cli, k, p, a, False{}, t, o) == False{} : Bool}

law context_capture_never_for_a_call_that_keeps_its_result:
  for cli: CtxWs.CtxHookCli
  for p: Bool
  for a: Bool
  for c: Bool
  for t: Bool
  for o: Bool
  {CtxWs.capture_replaces(cli, True{}, p, a, c, t, o) == False{} : Bool}

law context_capture_never_for_files_it_printed:
  for cli: CtxWs.CtxHookCli
  for k: Bool
  for a: Bool
  for c: Bool
  for t: Bool
  for o: Bool
  {CtxWs.capture_replaces(cli, k, True{}, a, c, t, o) == False{} : Bool}

law context_capture_once_a_command_a_turn:
  for cli: CtxWs.CtxHookCli
  for k: Bool
  for p: Bool
  for c: Bool
  for t: Bool
  for o: Bool
  {CtxWs.capture_replaces(cli, k, p, True{}, c, t, o) == False{} : Bool}

# The note after a long output: at most three a turn, never for Context workspace's own tools, never for a CLI whose
# hook answer replaces the call's result (Muse Code), which would lose the output to it, and never beside a replacement.
law context_nudge_at_most_three_a_turn:
  for cli: CtxWs.CtxHookCli
  for k: Bool
  for p: Bool
  for c: Bool
  for t: Bool
  for o: Bool
  for f: Bool
  for n: Nat
  {CtxWs.nudge_fires(cli, k, p, Nat.add(3n, n), f, c, t, o) == False{} : Bool}

law context_nudge_never_for_context_tools:
  for cli: CtxWs.CtxHookCli
  for k: Bool
  for p: Bool
  for c: Bool
  for sent: Nat
  for f: Bool
  for o: Bool
  {CtxWs.nudge_fires(cli, k, p, sent, f, c, True{}, o) == False{} : Bool}

law context_nudge_never_where_the_answer_replaces_the_result:
  for k: Bool
  for p: Bool
  for sent: Nat
  for f: Bool
  for c: Bool
  for t: Bool
  for o: Bool
  {CtxWs.nudge_fires(CtxWs.HookProgramReplaces{}, k, p, sent, f, c, t, o) == False{} : Bool}

law context_nudge_never_beside_a_replacement:
  for cli: CtxWs.CtxHookCli
  for k: Bool
  for p: Bool
  for a: Bool
  for c: Bool
  for t: Bool
  for o: Bool
  for sent: Nat
  for f: Bool
  {Bool.and(CtxWs.capture_replaces(cli, k, p, a, c, t, o), CtxWs.nudge_fires(cli, k, p, sent, f, c, t, o)) == False{} : Bool}

# A turn runs on without hooks its CLI cannot take only when they were Context workspace's own alone, and never once it
# was stopped: the team's hooks never go.
law context_hooks_go_only_when_context_workspaces_alone:
  for u: Bool
  for s: Bool
  {CtxWs.runs_without_hooks(False{}, u, s) == False{} : Bool}

law context_hooks_never_go_for_a_stopped_turn:
  for o: Bool
  for u: Bool
  {CtxWs.runs_without_hooks(o, u, True{}) == False{} : Bool}

law context_hooks_with_the_teams_never_go:
  for u: Bool
  for s: Bool
  {CtxWs.runs_without_hooks(CtxWs.optional_of(True{}), u, s) == False{} : Bool}

# --- 12. Lead Member Agent Config Isolation & Safety ------------------------

law member_run_never_uses_lead_custom:
  for has_lead_custom: Bool
  for forced_all_off: Bool
  {Feat.resolve_native_source(Feat.RoleMember{}, has_lead_custom, forced_all_off) == Feat.SourceAccount{} : Feat.NativeSource}

law lead_forced_all_off_overrides_custom:
  for has_lead_custom: Bool
  {Feat.resolve_native_source(Feat.RoleLead{}, has_lead_custom, True{}) == Feat.SourceForcedAllOff{} : Feat.NativeSource}

law lead_without_custom_inherits_account:
  {Feat.resolve_native_source(Feat.RoleLead{}, False{}, False{}) == Feat.SourceAccount{} : Feat.NativeSource}

law lead_with_custom_uses_lead_config:
  {Feat.resolve_native_source(Feat.RoleLead{}, True{}, False{}) == Feat.SourceLeadCustom{} : Feat.NativeSource}

law forced_all_off_forbids_subagents:
  for perm: Perm.Permission
  for full_access_only: Bool
  for requested_on: Bool
  {Feat.run_allows_native_subagents(Feat.SourceForcedAllOff{}, perm, full_access_only, requested_on) == False{} : Bool}

law lead_readonly_forbids_full_access_only_subagents:
  for source: Feat.NativeSource
  for requested_on: Bool
  {Feat.run_allows_native_subagents(source, Perm.ReadOnly{}, True{}, requested_on) == False{} : Bool}

law lead_edit_forbids_full_access_only_subagents:
  for source: Feat.NativeSource
  for requested_on: Bool
  {Feat.run_allows_native_subagents(source, Perm.Edit{}, True{}, requested_on) == False{} : Bool}

law suggestions_leave_out_all_whatever_the_lead_config:
  for has_lead_custom: Bool
  {Feat.resolve_native_source(Feat.RoleLead{}, has_lead_custom, Feat.lead_run_forced_all_off(Feat.LeadSuggest{})) == Feat.SourceForcedAllOff{} : Feat.NativeSource}

law data_drafts_leave_out_all_whatever_the_lead_config:
  for has_lead_custom: Bool
  {Feat.resolve_native_source(Feat.RoleLead{}, has_lead_custom, Feat.lead_run_forced_all_off(Feat.LeadDataDraft{})) == Feat.SourceForcedAllOff{} : Feat.NativeSource}

law project_folder_drafts_leave_out_all_whatever_the_lead_config:
  for has_lead_custom: Bool
  {Feat.resolve_native_source(Feat.RoleLead{}, has_lead_custom, Feat.lead_run_forced_all_off(Feat.LeadProjectDraft{})) == Feat.SourceForcedAllOff{} : Feat.NativeSource}

law forced_all_off_forbids_workflows:
  for may_turn_on: Bool
  for perm: Perm.Permission
  for full_access_only: Bool
  for requested_on: Bool
  {Feat.run_allows_native_workflows(Feat.SourceForcedAllOff{}, may_turn_on, perm, full_access_only, requested_on) == False{} : Bool}

law background_design_never_turns_workflows_on:
  for source: Feat.NativeSource
  for perm: Perm.Permission
  for full_access_only: Bool
  for requested_on: Bool
  {Feat.run_allows_native_workflows(source, Feat.lead_run_may_turn_on(Feat.LeadDesign{}), perm, full_access_only, requested_on) == False{} : Bool}

law background_review_never_turns_workflows_on:
  for source: Feat.NativeSource
  for perm: Perm.Permission
  for full_access_only: Bool
  for requested_on: Bool
  {Feat.run_allows_native_workflows(source, Feat.lead_run_may_turn_on(Feat.LeadReview{}), perm, full_access_only, requested_on) == False{} : Bool}

law background_approve_never_turns_workflows_on:
  for source: Feat.NativeSource
  for perm: Perm.Permission
  for full_access_only: Bool
  for requested_on: Bool
  {Feat.run_allows_native_workflows(source, Feat.lead_run_may_turn_on(Feat.LeadApprove{}), perm, full_access_only, requested_on) == False{} : Bool}

law background_name_never_turns_workflows_on:
  for source: Feat.NativeSource
  for perm: Perm.Permission
  for full_access_only: Bool
  for requested_on: Bool
  {Feat.run_allows_native_workflows(source, Feat.lead_run_may_turn_on(Feat.LeadName{}), perm, full_access_only, requested_on) == False{} : Bool}

law background_tidy_never_turns_workflows_on:
  for source: Feat.NativeSource
  for perm: Perm.Permission
  for full_access_only: Bool
  for requested_on: Bool
  {Feat.run_allows_native_workflows(source, Feat.lead_run_may_turn_on(Feat.LeadTidy{}), perm, full_access_only, requested_on) == False{} : Bool}

law background_draft_never_turns_workflows_on:
  for source: Feat.NativeSource
  for perm: Perm.Permission
  for full_access_only: Bool
  for requested_on: Bool
  {Feat.run_allows_native_workflows(source, Feat.lead_run_may_turn_on(Feat.LeadDraft{}), perm, full_access_only, requested_on) == False{} : Bool}

law the_doctor_turns_workflows_on_as_asked_with_full_access:
  for source_custom: Bool
  for full_access_only: Bool
  for requested_on: Bool
  {Feat.run_allows_native_workflows(Feat.resolve_native_source(Feat.RoleLead{}, source_custom, Feat.lead_run_forced_all_off(Feat.LeadDoctor{})), Feat.lead_run_may_turn_on(Feat.LeadDoctor{}), Perm.Full{}, full_access_only, requested_on) == requested_on : Bool}

law readonly_forbids_full_access_only_workflows:
  for source: Feat.NativeSource
  for may_turn_on: Bool
  for requested_on: Bool
  {Feat.run_allows_native_workflows(source, may_turn_on, Perm.ReadOnly{}, True{}, requested_on) == False{} : Bool}

law edit_forbids_full_access_only_workflows:
  for source: Feat.NativeSource
  for may_turn_on: Bool
  for requested_on: Bool
  {Feat.run_allows_native_workflows(source, may_turn_on, Perm.Edit{}, True{}, requested_on) == False{} : Bool}

law ultracode_needs_workflows:
  for requested_on: Bool
  {Feat.run_allows_ultracode(False{}, requested_on) == False{} : Bool}
