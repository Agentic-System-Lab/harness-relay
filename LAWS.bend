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
import ./bend/durable.bend as Dur
import ./bend/budget_auth.bend as BudAuth
import ./bend/ollama.bend as Oll
import ./bend/role_guides.bend as RG
import ./bend/install_lifecycle.bend as Inst
import ./bend/wsl_setup.bend as Wsl
import ./bend/custom_acp.bend as CustomAcp
import ./bend/avatars.bend as Avatars
import ./bend/member_pause.bend as MemberPause
import ./bend/cost_optimization.bend as CostOpt
import ./bend/voice_output.bend as VoiceOut
import ./bend/desktop_icons.bend as DeskIcons
import ./bend/ui_layout.bend as UiLayout
import ./bend/task_map.bend as TaskMap
import ./bend/project_share.bend as ProjShare
import ./bend/open_dry_run.bend as OpenDryRun
import ./bend/chat_clarify.bend as ChatClarify
import ./bend/external_bots.bend as ExtBots
import ./bend/workspace_ops.bend as WorkOps
import ./bend/coaching.bend as Coach
import ./bend/settings_autosave.bend as AutoSave
import ./bend/experience.bend as Exp
import ./bend/lead_eval.bend as LeadEval
import ./bend/virtual_office.bend as VOffice
import ./bend/proactive.bend as Proact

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
  for os: Bool
  for inh: Bool
  {Perm.may_add_allow_rule(c, a, True{}, o, os, inh) == False{} : Bool}

law auto_reviewed_never_adds_allow_rule:
  for c: Bool
  for f: Bool
  for o: Bool
  for os: Bool
  for inh: Bool
  {Perm.may_add_allow_rule(c, True{}, f, o, os, inh) == False{} : Bool}

law outside_sandbox_never_adds_allow_rule:
  for c: Bool
  for a: Bool
  for f: Bool
  for o: Bool
  for inh: Bool
  {Perm.may_add_allow_rule(c, a, f, o, True{}, inh) == False{} : Bool}

law non_inheriting_never_adds_allow_rule:
  for c: Bool
  for a: Bool
  for f: Bool
  for o: Bool
  for os: Bool
  {Perm.may_add_allow_rule(c, a, f, o, os, False{}) == False{} : Bool}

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

law quiescence_never_triggers_while_active:
  for e: Bool
  for u: Bool
  for d: Bool
  for w: Bool
  for c: Bool
  for b: Bool
  {Proj.quiescence_triggers_review(e, False{}, u, d, w, c, b) == False{} : Bool}

law quiescence_never_triggers_when_finished:
  for e: Bool
  for i: Bool
  for d: Bool
  for w: Bool
  for c: Bool
  for b: Bool
  {Proj.quiescence_triggers_review(e, i, False{}, d, w, c, b) == False{} : Bool}

law quiescence_never_triggers_with_user_decision:
  for e: Bool
  for i: Bool
  for u: Bool
  for w: Bool
  for c: Bool
  for b: Bool
  {Proj.quiescence_triggers_review(e, i, u, True{}, w, c, b) == False{} : Bool}

law quiescence_never_triggers_with_pending_wake:
  for e: Bool
  for i: Bool
  for u: Bool
  for d: Bool
  for c: Bool
  for b: Bool
  {Proj.quiescence_triggers_review(e, i, u, d, True{}, c, b) == False{} : Bool}

law quiescence_never_triggers_during_cooldown:
  for e: Bool
  for i: Bool
  for u: Bool
  for d: Bool
  for w: Bool
  for b: Bool
  {Proj.quiescence_triggers_review(e, i, u, d, w, False{}, b) == False{} : Bool}

law quiescence_never_triggers_when_busy_or_proposed:
  for e: Bool
  for i: Bool
  for u: Bool
  for d: Bool
  for w: Bool
  for c: Bool
  {Proj.quiescence_triggers_review(e, i, u, d, w, c, True{}) == False{} : Bool}

law quiescence_never_triggers_without_execution_threads:
  for i: Bool
  for u: Bool
  for d: Bool
  for w: Bool
  for c: Bool
  for b: Bool
  {Proj.quiescence_triggers_review(False{}, i, u, d, w, c, b) == False{} : Bool}

law quiescence_signal_never_on_lone_doing:
  for d: Bool
  {Proj.quiescence_has_signal(False{}, False{}, d, False{}) == False{} : Bool}

law quiescence_signal_never_without_work_or_wait:
  for m: Bool
  {Proj.quiescence_has_signal(False{}, False{}, False{}, m) == False{} : Bool}

law quiescence_signal_on_blocked:
  for w: Bool
  for d: Bool
  for m: Bool
  {Proj.quiescence_has_signal(True{}, w, d, m) == True{} : Bool}

law quiescence_signal_on_open_reply_wait:
  for b: Bool
  for d: Bool
  for m: Bool
  {Proj.quiescence_has_signal(b, True{}, d, m) == True{} : Bool}

law quiescence_signal_on_doing_with_cross_thread_msgs:
  for b: Bool
  for w: Bool
  {Proj.quiescence_has_signal(b, w, True{}, True{}) == True{} : Bool}

law quiescence_triggers_when_all_conditions_met:
  {Proj.quiescence_triggers_review(True{}, True{}, True{}, False{}, False{}, True{}, False{}) == True{} : Bool}

law adjustment_message_never_targets_missing:
  for d: Bool
  for h: Bool
  for hb: Bool
  for uw: Bool
  {Proj.adjustment_message_target_allowed(False{}, d, h, hb, uw) == False{} : Bool}

law adjustment_message_never_targets_discovery:
  for ex: Bool
  for h: Bool
  for hb: Bool
  for uw: Bool
  {Proj.adjustment_message_target_allowed(ex, True{}, h, hb, uw) == False{} : Bool}

law adjustment_message_never_targets_held:
  for ex: Bool
  for d: Bool
  for hb: Bool
  for uw: Bool
  {Proj.adjustment_message_target_allowed(ex, d, True{}, hb, uw) == False{} : Bool}

law adjustment_message_never_targets_handed_back:
  for ex: Bool
  for d: Bool
  for h: Bool
  for uw: Bool
  {Proj.adjustment_message_target_allowed(ex, d, h, True{}, uw) == False{} : Bool}

law adjustment_message_never_targets_unread_agent_wake:
  for ex: Bool
  for d: Bool
  for h: Bool
  for hb: Bool
  {Proj.adjustment_message_target_allowed(ex, d, h, hb, True{}) == False{} : Bool}

law adjustment_message_targets_active_execution:
  {Proj.adjustment_message_target_allowed(True{}, False{}, False{}, False{}, False{}) == True{} : Bool}

law group_with_chats_never_auto_starts:
  {Proj.effective_project_start(Proj.StartAuto{}, True{}) == Proj.StartReview{} : Proj.ProjectStartMode}

law group_with_chats_never_starts_clarify:
  {Proj.effective_project_start(Proj.StartClarify{}, True{}) == Proj.StartReview{} : Proj.ProjectStartMode}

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

law stale_adjustment_version_is_never_edited:
  for proposed: Bool
  for reserved: Bool
  for editable_kind: Bool
  for target_current: Bool
  {Proj.edits_adjustment(False{}, proposed, reserved, editable_kind, target_current) == False{} : Bool}

law adjustment_not_proposed_is_never_edited:
  for version: Bool
  for reserved: Bool
  for editable_kind: Bool
  for target_current: Bool
  {Proj.edits_adjustment(version, False{}, reserved, editable_kind, target_current) == False{} : Bool}

law reserved_adjustment_is_never_edited:
  for version: Bool
  for proposed: Bool
  for editable_kind: Bool
  for target_current: Bool
  {Proj.edits_adjustment(version, proposed, True{}, editable_kind, target_current) == False{} : Bool}

law non_editable_adjustment_kind_is_never_edited:
  for version: Bool
  for proposed: Bool
  for reserved: Bool
  for target_current: Bool
  {Proj.edits_adjustment(version, proposed, reserved, False{}, target_current) == False{} : Bool}

law stale_adjustment_target_is_never_edited:
  for version: Bool
  for proposed: Bool
  for reserved: Bool
  for editable_kind: Bool
  {Proj.edits_adjustment(version, proposed, reserved, editable_kind, False{}) == False{} : Bool}

law current_editable_adjustment_is_edited:
  {Proj.edits_adjustment(True{}, True{}, False{}, True{}, True{}) == True{} : Bool}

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

law depends_never_targets_discovery:
  for p: Bool
  for l: Bool
  for w: Bool
  {Proj.depends_accepted_target(p, l, w, True{}) == False{} : Bool}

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

law discovery_chat_never_holds_message:
  for m: Proj.TaskReviewMode
  for u: Bool
  {Proj.task_holds_message(m, u, True{}) == False{} : Bool}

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

law discovery_chat_never_asks_for_review_or_releases:
  for m: Proj.TaskReviewMode
  for s: Bool
  for h: Bool
  {Proj.task_run_end_step(m, s, h, True{}) == Proj.StepNone{} : Proj.RunEndStep}

law unshared_auto_task_never_releases:
  for s: Bool
  for h: Bool
  for d: Bool
  {Proj.releases_dependents(Proj.task_run_end_step_unshared(Proj.ReviewAuto{}, s, h, d, True{})) == False{} : Bool}

law settled_unshared_auto_task_hands_back:
  {Proj.task_run_end_step_unshared(Proj.ReviewAuto{}, True{}, False{}, False{}, True{}) == Proj.StepUnshared{} : Proj.RunEndStep}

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

law failed_opening_not_auto_retried_silently:
  for w: Bool
  {Proj.opening_auto_starts(w, True{}, False{}, False{}) == False{} : Bool}

law user_always_retries_failed_opening:
  for w: Bool
  for f: Bool
  for r: Bool
  {Proj.opening_auto_starts(w, f, r, True{}) == True{} : Bool}

law silent_last_job_checks_task_end:
  {Proj.job_end_checks_task(False{}, False{}, False{}) == True{} : Bool}

law busy_chat_job_end_never_checks_task_end:
  for rem: Bool
  for w: Bool
  {Proj.job_end_checks_task(True{}, rem, w) == False{} : Bool}

law remaining_jobs_never_check_task_end:
  for rep: Bool
  for w: Bool
  {Proj.job_end_checks_task(rep, True{}, w) == False{} : Bool}

law no_dependents_never_stalled_blocker:
  for a: Bool
  for e: Bool
  for s: Bool
  for r: Bool
  {Proj.task_stalled_blocker(False{}, a, e, s, r) == Proj.StallNone{} : Proj.StallKind}

law active_or_decided_never_stalled_blocker:
  for e: Bool
  for s: Bool
  for r: Bool
  {Proj.task_stalled_blocker(True{}, True{}, e, s, r) == Proj.StallNone{} : Proj.StallKind}

law errored_upstream_with_dependents_is_stalled:
  for s: Bool
  for r: Bool
  {Proj.task_stalled_blocker(True{}, False{}, True{}, s, r) == Proj.StallError{} : Proj.StallKind}

law unnamed_expect_reply_always_ignored:
  for c: Bool
  {Proj.expect_reply_outcome(False{}, c) == Proj.ExpectReplyIgnored{} : Proj.ExpectReplyOutcome}

law cyclic_expect_reply_never_opens:
  {Proj.expect_reply_outcome(True{}, True{}) == Proj.ExpectReplyCycle{} : Proj.ExpectReplyOutcome}

law reply_cycle_agent_wake_hands_back:
  for n: Bool
  {Proj.wake_reply_cycle_hands_back(False{}, True{}, n) == True{} : Bool}

law non_cyclic_agent_wake_not_blocked:
  for n: Bool
  {Proj.wake_reply_cycle_hands_back(False{}, False{}, n) == False{} : Bool}

law newer_agent_reply_cycle_never_piggybacks_user_wake:
  for c: Bool
  {Proj.wake_reply_cycle_hands_back(True{}, c, True{}) == True{} : Bool}

law user_wake_without_newer_cycle_not_blocked:
  for c: Bool
  {Proj.wake_reply_cycle_hands_back(True{}, c, False{}) == False{} : Bool}

law idle_done_task_with_awaiting_replies_is_stalled:
  for d: Bool
  {Proj.task_stalled_with_replies(d, True{}, False{}, False{}, False{}, True{}) == Proj.StallAwaitingReply{} : Proj.StallKind}

law active_or_decided_never_stalled_with_replies:
  for d: Bool
  for w: Bool
  for e: Bool
  for s: Bool
  for r: Bool
  {Proj.task_stalled_with_replies(d, w, True{}, e, s, r) == Proj.StallNone{} : Proj.StallKind}

# A project block a reply wrote is applied only from a reply that finished, taken as a block and within the blocks a reply
# may hold; one that is not is never applied, whatever it says.
law unfinished_reply_applies_no_block:
  for w: Bool
  for b: Bool
  {Proj.block_fate(False{}, w, b) == Proj.Unapplied{} : Proj.BlockFate}

law stray_block_never_applied:
  for f: Bool
  for b: Bool
  {Proj.block_fate(f, False{}, b) == Proj.Unapplied{} : Proj.BlockFate}

law block_past_reply_limit_never_applied:
  for f: Bool
  for w: Bool
  {Proj.block_fate(f, w, False{}) == Proj.Unapplied{} : Proj.BlockFate}

law whole_block_applied:
  {Proj.block_fate(True{}, True{}, True{}) == Proj.Applied{} : Proj.BlockFate}

# A project message is sent whole or not at all: one longer than a message holds, empty, or to no task of the project but
# its own is refused, never cut; and a block not applied sends none.
law too_long_message_never_sent:
  for t: Bool
  for a: Bool
  {Proj.message_fate(t, a, False{}) == Proj.MessageRefused{} : Proj.MessageFate}

law unaddressed_message_never_sent:
  for t: Bool
  for c: Bool
  {Proj.message_fate(t, False{}, c) == Proj.MessageRefused{} : Proj.MessageFate}

law empty_message_never_sent:
  for a: Bool
  for c: Bool
  {Proj.message_fate(False{}, a, c) == Proj.MessageRefused{} : Proj.MessageFate}

law whole_addressed_message_sent:
  {Proj.message_fate(True{}, True{}, True{}) == Proj.MessageSent{} : Proj.MessageFate}

law unapplied_block_sends_no_message:
  for m: Proj.MessageFate
  {Proj.message_goes(Proj.Unapplied{}, m) == False{} : Bool}

law applied_sent_message_goes:
  {Proj.message_goes(Proj.Applied{}, Proj.MessageSent{}) == True{} : Bool}

# A block not sent or applied is never left unsaid to its writer: named to it in the same reply (asked again, and that run
# finished), or told at its next turn; one not done again in that run is always told.
law undone_block_always_heard:
  for asked: Bool
  for repaired: Bool
  for again: Bool
  {Bool.or(Bool.and(asked, repaired), Proj.still_undone(asked, repaired, True{}, again)) == True{} : Bool}

law undone_again_always_told:
  for a: Bool
  for r: Bool
  for f: Bool
  {Proj.still_undone(a, r, f, True{}) == True{} : Bool}

law refused_block_line_never_withdrawn:
  for p: Bool
  {Proj.undone_line_kept(False{}, p) == True{} : Bool}

law stray_line_kept_without_pass:
  for s: Bool
  {Proj.undone_line_kept(s, False{}) == True{} : Bool}

law project_chat_never_writes_root:
  {Proj.project_writes_in_root(True{}) == False{} : Bool}

law lead_never_writes_project_goal:
  {Proj.may_write_project_goal(Proj.GoalByLead{}) == False{} : Bool}

law agent_reply_never_writes_project_goal:
  {Proj.may_write_project_goal(Proj.GoalByAgentReply{}) == False{} : Bool}

law discovery_synthesis_never_writes_project_goal:
  {Proj.may_write_project_goal(Proj.GoalByDiscoverySynthesis{}) == False{} : Bool}

law stale_version_adjustment_never_writes_project_goal:
  for selected: Bool
  for targets_current: Bool
  {Proj.may_write_project_goal(Proj.GoalByAdjustmentApply{False{}, selected, targets_current}) == False{} : Bool}

law unselected_adjustment_never_writes_project_goal:
  for current_version: Bool
  for targets_current: Bool
  {Proj.may_write_project_goal(Proj.GoalByAdjustmentApply{current_version, False{}, targets_current}) == False{} : Bool}

law stale_target_adjustment_never_writes_project_goal:
  for selected: Bool
  {Proj.may_write_project_goal(Proj.GoalByAdjustmentApply{True{}, selected, False{}}) == False{} : Bool}

law approved_current_adjustment_writes_project_goal:
  {Proj.may_write_project_goal(Proj.GoalByAdjustmentApply{True{}, True{}, True{}}) == True{} : Bool}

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

law project_chat_cwd_unchanged_allowed:
  {Proj.can_change_project_cwd(True{}, False{}, False{}) == True{} : Bool}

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

# A slot never has two owners: another member's runs never read a member's goal copies.
law other_member_never_reads_goal_copy:
  for owned: Bool
  for same_generation: Bool
  {Proj.may_read_goal_copy(True{}, Proj.shares_goal_slot(False{}, owned, False{}, same_generation)) == False{} : Bool}

# A run with no owner shares its slot with no other run.
law unowned_run_shares_no_goal_slot:
  for same_owner: Bool
  for same_generation: Bool
  {Proj.shares_goal_slot(False{}, False{}, same_owner, same_generation) == False{} : Bool}

# Each server's slots are new: none read what a run of an earlier server could.
law new_server_shares_no_goal_slot:
  for owned: Bool
  for same_owner: Bool
  {Proj.shares_goal_slot(False{}, owned, same_owner, False{}) == False{} : Bool}

# A member's runs keep their slot while the server runs: the same paths denied from turn to turn.
law member_keeps_its_goal_slot:
  {Proj.shares_goal_slot(False{}, True{}, True{}, True{}) == True{} : Bool}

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

# Asking a reply's member again in the same reply: never once its run was stopped, never without the session it
# resumes, never for the cards alone in an unattended run; for a project block not sent or applied, always otherwise.
law stopped_run_never_asks_again:
  for s: Bool
  for u: Bool
  for c: Bool
  for m: Bool
  {Orch.asks_again(True{}, s, u, c, m) == False{} : Bool}

law sessionless_run_never_asks_again:
  for u: Bool
  for c: Bool
  for m: Bool
  {Orch.asks_again(False{}, False{}, u, c, m) == False{} : Bool}

law unattended_run_never_asks_for_cards_alone:
  for st: Bool
  for s: Bool
  for c: Bool
  {Orch.asks_again(st, s, True{}, c, False{}) == False{} : Bool}

law undone_block_asked_again:
  for u: Bool
  for c: Bool
  {Orch.asks_again(False{}, True{}, u, c, True{}) == True{} : Bool}

# A hand-off card an automation's run wrote is never open to be acted on, whichever of the reply's runs wrote its block,
# and none is on native Windows.
law automation_card_never_open:
  {Orch.handoff_card_block(False{}, True{}) == Orch.CardBlockedAutomation{} : Orch.CardBlock}

law windows_card_never_open:
  for a: Bool
  {Orch.handoff_card_block(True{}, a) == Orch.CardBlockedWindows{} : Orch.CardBlock}

# The chats a reply's project messages name are never woken before the run that asks for some of its blocks again, and
# are woken after it whatever became of that run; a reply that finished always wakes them, and one asked nothing wakes
# them once, before.
law asked_blocks_never_woken_before:
  {Orch.wakes_before(True{}) == False{} : Bool}

law asked_blocks_woken_after:
  for a: Bool
  for r: Bool
  {Orch.wakes_after(True{}, a, r) == True{} : Bool}

law finished_reply_always_woken:
  for b: Bool
  for a: Bool
  for r: Bool
  {Bool.or(Orch.wakes_before(b), Orch.wakes_after(b, a, r)) == True{} : Bool}

law unasked_reply_woken_once:
  for r: Bool
  {Orch.wakes_after(False{}, False{}, r) == False{} : Bool}

# A reply's project messages go out together: no task reads one while the reply sends (from when its blocks are taken,
# and through the run that asks for some again; the chat's other replies of a parallel run too: `sending` is any of them),
# nor once a review that held it lets it go while the reply still sends; each is read once the reply is done (the last of
# its chat's that sends, and the review, if any, let it go), never before the review does. The reply sends through the
# run that asks it again exactly while its wake is owed.
law sending_message_unread:
  for r: Bool
  {Proj.task_reads(Proj.hold_on_send(r, True{})) == False{} : Bool}

law taken_reply_unread:
  for r: Bool
  for b: Bool
  {Proj.task_reads(Proj.hold_on_send(r, Orch.reply_sending(b, Orch.ReplyTaken{}))) == False{} : Bool}

law asked_reply_unread:
  for r: Bool
  {Proj.task_reads(Proj.hold_on_send(r, Orch.reply_sending(True{}, Orch.ReplyAsking{}))) == False{} : Bool}

law review_release_waits_for_reply:
  for r: Bool
  {Proj.task_reads(Proj.hold_on_review_release(Proj.hold_on_send(r, True{}), True{})) == False{} : Bool}

law sent_message_read_when_done:
  for s: Bool
  {Proj.task_reads(Proj.hold_on_done(Proj.hold_on_send(False{}, s))) == True{} : Bool}

law reviewed_message_read_when_done:
  for s: Bool
  for t: Bool
  {Proj.task_reads(Proj.hold_on_done(Proj.hold_on_review_release(Proj.hold_on_send(True{}, s), t))) == True{} : Bool}

law review_hold_outlasts_reply:
  for s: Bool
  {Proj.task_reads(Proj.hold_on_done(Proj.hold_on_send(True{}, s))) == False{} : Bool}

# A message sent by name wakes the chat it names: read when sent (its reply's wake), or at the step it comes to be read,
# whichever let it go first, the review or the reply; one a review let go while its reply still sent, once it is done.
law named_message_woken_when_read:
  for r: Bool
  for s: Bool
  for t: Bool
  {Bool.or(Proj.task_reads(Proj.hold_on_send(r, s)), Bool.or(Proj.release_wakes(True{}, Proj.hold_on_send(r, s), Proj.hold_on_review_release(Proj.hold_on_send(r, s), t)), Proj.release_wakes(True{}, Proj.hold_on_review_release(Proj.hold_on_send(r, s), t), Proj.hold_on_done(Proj.hold_on_review_release(Proj.hold_on_send(r, s), t))))) == True{} : Bool}

law named_message_woken_when_reviewed_after:
  for r: Bool
  for s: Bool
  {Bool.or(Proj.task_reads(Proj.hold_on_send(r, s)), Bool.or(Proj.release_wakes(True{}, Proj.hold_on_send(r, s), Proj.hold_on_done(Proj.hold_on_send(r, s))), Proj.release_wakes(True{}, Proj.hold_on_done(Proj.hold_on_send(r, s)), Proj.hold_on_review_release(Proj.hold_on_done(Proj.hold_on_send(r, s)), False{})))) == True{} : Bool}

law reviewed_while_sending_woken_when_done:
  for s: Bool
  {Proj.release_wakes(True{}, Proj.hold_on_review_release(Proj.hold_on_send(True{}, s), True{}), Proj.hold_on_done(Proj.hold_on_review_release(Proj.hold_on_send(True{}, s), True{}))) == True{} : Bool}

law reply_sends_while_wake_owed:
  for b: Bool
  {Orch.reply_sending(b, Orch.ReplyAsking{}) == Bool.not(Orch.wakes_before(b)) : Bool}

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

# The hand-back and policy handoff need the user once no run goes on, and never hide an approval or a team to confirm.
law idle_hand_back_needs_the_user:
  {Feat.needs_of(False{}, False{}, False{}, False{}, False{}, False{}, True{}) == Feat.NeedHandBack{} : Feat.NeedKind}

law idle_policy_handoff_needs_the_user:
  for h: Bool
  {Feat.needs_of(False{}, False{}, False{}, False{}, False{}, True{}, h) == Feat.NeedHandoff{} : Feat.NeedKind}

law hand_back_needs_nothing_while_the_team_works:
  for a: Bool
  for b: Bool
  for p: Bool
  for h: Bool
  {Feat.needs_of(False{}, False{}, True{}, a, b, p, h) == Feat.NeedNone{} : Feat.NeedKind}

law approval_comes_before_a_hand_back:
  for c: Bool
  for a: Bool
  for b: Bool
  for p: Bool
  for h: Bool
  for r: Bool
  {Feat.needs_of(True{}, c, r, a, b, p, h) == Feat.NeedApproval{} : Feat.NeedKind}

law confirm_team_needs_the_user:
  for r: Bool
  for a: Bool
  for b: Bool
  for p: Bool
  for h: Bool
  {Feat.needs_of(False{}, True{}, r, a, b, p, h) == Feat.NeedConfirm{} : Feat.NeedKind}

law question_comes_before_a_hand_back:
  for b: Bool
  for p: Bool
  for h: Bool
  {Feat.needs_of(False{}, False{}, False{}, True{}, b, p, h) == Feat.NeedAnswer{} : Feat.NeedKind}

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

law preview_bridge_never_auto_sends:
  for action: GenUi.PreviewBridgeAction
  {GenUi.preview_bridge_auto_sends(action) == False{} : Bool}

law preview_bridge_requires_source:
  for origin_ok: Bool
  {GenUi.preview_bridge_accepts(False{}, origin_ok) == False{} : Bool}

law preview_bridge_requires_origin:
  for source_ok: Bool
  {GenUi.preview_bridge_accepts(source_ok, False{}) == False{} : Bool}

law preview_auto_refresh_blocks_container_read_only:
  {GenUi.preview_auto_refresh_allowed(GenUi.PreviewContainer{}, Perm.ReadOnly{}) == False{} : Bool}

law preview_auto_refresh_blocks_container_edit:
  {GenUi.preview_auto_refresh_allowed(GenUi.PreviewContainer{}, Perm.Edit{}) == False{} : Bool}

law preview_auto_refresh_allows_container_full:
  {GenUi.preview_auto_refresh_allowed(GenUi.PreviewContainer{}, Perm.Full{}) == True{} : Bool}

law preview_auto_refresh_allows_static:
  for perm: Perm.Permission
  {GenUi.preview_auto_refresh_allowed(GenUi.PreviewStatic{}, perm) == True{} : Bool}

law annotate_escape_yields_to_ime:
  for dialogs_above: Bool
  for voice_rec: Bool
  {GenUi.annotate_escape_exits(True{}, dialogs_above, voice_rec) == False{} : Bool}

law annotate_escape_yields_to_dialog:
  for composing: Bool
  for voice_rec: Bool
  {GenUi.annotate_escape_exits(composing, True{}, voice_rec) == False{} : Bool}

law annotate_escape_yields_to_voice:
  for composing: Bool
  for dialogs_above: Bool
  {GenUi.annotate_escape_exits(composing, dialogs_above, True{}) == False{} : Bool}

law annotate_escape_exits_when_clear:
  {GenUi.annotate_escape_exits(False{}, False{}, False{}) == True{} : Bool}

law annotation_screenshot_requires_png:
  for b64: Bool
  for cap: Bool
  {GenUi.annotation_screenshot_valid(False{}, b64, cap) == False{} : Bool}

law annotation_screenshot_requires_base64:
  for png: Bool
  for cap: Bool
  {GenUi.annotation_screenshot_valid(png, False{}, cap) == False{} : Bool}

law annotation_screenshot_requires_cap:
  for png: Bool
  for b64: Bool
  {GenUi.annotation_screenshot_valid(png, b64, False{}) == False{} : Bool}

law annotation_screenshot_valid_when_all_ok:
  {GenUi.annotation_screenshot_valid(True{}, True{}, True{}) == True{} : Bool}

law non_annotation_never_steals_attachment:
  for img: Bool
  for pfx: Bool
  for picked: Bool
  {GenUi.annotation_attachment_is_inline_shot(False{}, img, pfx, picked) == False{} : Bool}

law non_image_never_inline_shot:
  for msg: Bool
  for pfx: Bool
  for picked: Bool
  {GenUi.annotation_attachment_is_inline_shot(msg, False{}, pfx, picked) == False{} : Bool}

law unprefixed_image_never_inline_shot:
  for msg: Bool
  for img: Bool
  for picked: Bool
  {GenUi.annotation_attachment_is_inline_shot(msg, img, False{}, picked) == False{} : Bool}

law second_annotation_shot_stays_in_rest:
  for msg: Bool
  for img: Bool
  for pfx: Bool
  {GenUi.annotation_attachment_is_inline_shot(msg, img, pfx, True{}) == False{} : Bool}

law first_prefixed_annotation_shot_inlined:
  {GenUi.annotation_attachment_is_inline_shot(True{}, True{}, True{}, False{}) == True{} : Bool}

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

law meeting_summary_instructions_require_string:
  for non_blank: Bool
  {Feat.meeting_summary_includes_instructions(False{}, non_blank) == False{} : Bool}

law meeting_summary_instructions_require_non_blank:
  for is_str: Bool
  {Feat.meeting_summary_includes_instructions(is_str, False{}) == False{} : Bool}

law meeting_summary_instructions_included_when_present:
  {Feat.meeting_summary_includes_instructions(True{}, True{}) == True{} : Bool}

law meeting_summary_keeps_opening_marker:
  for tmpl: Feat.SummaryTemplate
  for runner: Feat.SummaryRunner
  for is_str: Bool
  for non_blank: Bool
  {Feat.meeting_summary_keeps_opening(Feat.meeting_summary_prompt_shape(tmpl, runner, is_str, non_blank)) == True{} : Bool}

law meeting_summary_lead_never_gets_team_format_note:
  for tmpl: Feat.SummaryTemplate
  {Feat.meeting_summary_team_format_note(tmpl, Feat.SumLead{}) == False{} : Bool}

law transcript_upload_rejects_unsupported_type:
  for within_limit: Bool
  for is_bin: Bool
  for has_seg: Bool
  {Feat.transcript_upload_gate(False{}, within_limit, is_bin, has_seg) == Feat.UploadUnsupportedType{} : Feat.TranscriptUploadOutcome}

law transcript_upload_rejects_oversized:
  for is_bin: Bool
  for has_seg: Bool
  {Feat.transcript_upload_gate(True{}, False{}, is_bin, has_seg) == Feat.UploadTooLarge{} : Feat.TranscriptUploadOutcome}

law transcript_upload_rejects_binary:
  for has_seg: Bool
  {Feat.transcript_upload_gate(True{}, True{}, True{}, has_seg) == Feat.UploadBinary{} : Feat.TranscriptUploadOutcome}

law transcript_upload_rejects_empty:
  {Feat.transcript_upload_gate(True{}, True{}, False{}, False{}) == Feat.UploadEmpty{} : Feat.TranscriptUploadOutcome}

law transcript_upload_accepts_valid:
  {Feat.transcript_upload_gate(True{}, True{}, False{}, True{}) == Feat.UploadOk{} : Feat.TranscriptUploadOutcome}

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

law voice_prebuilt_always_downloads:
  for plat: Feat.VoicePlatform
  for hb: Bool
  {Feat.voice_engine_installer(plat, True{}, hb) == Feat.VoiceInstDownload{} : Feat.VoiceEngineInstaller}

law voice_macos_falls_back_to_homebrew:
  {Feat.voice_engine_installer(Feat.VoiceMac{}, False{}, True{}) == Feat.VoiceInstHomebrew{} : Feat.VoiceEngineInstaller}

law voice_macos_without_prebuilt_or_brew_is_none:
  {Feat.voice_engine_installer(Feat.VoiceMac{}, False{}, False{}) == Feat.VoiceInstNone{} : Feat.VoiceEngineInstaller}

law voice_non_macos_never_uses_homebrew:
  for hb: Bool
  {Feat.voice_engine_installer(Feat.VoiceOtherOs{}, False{}, hb) == Feat.VoiceInstNone{} : Feat.VoiceEngineInstaller}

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

law focus_notable_approvals_never_hidden:
  for folds: Bool
  for answer: Bool
  {Focus.segment_hidden(folds, Focus.SegApprovals{True{}}, answer) == False{} : Bool}

law focus_routine_approvals_fold_as_detail:
  for answer: Bool
  {Focus.segment_layer(Focus.SegApprovals{False{}}, answer) == Focus.LayerDetail{} : Focus.Layer}

law approval_live_pending_splits_activity:
  {Focus.approval_splits_activity(Focus.StatusPending{}, True{}) == True{} : Bool}

law approval_finished_never_pending:
  for status: Focus.ApprovalStatus
  {Focus.approval_is_pending(status, False{}) == False{} : Bool}

law approval_allowed_never_splits_activity:
  for live: Bool
  {Focus.approval_splits_activity(Focus.StatusAllowed{}, live) == False{} : Bool}

law approval_denied_never_splits_activity:
  for live: Bool
  {Focus.approval_splits_activity(Focus.StatusDenied{}, live) == False{} : Bool}

law approval_withdrawn_never_splits_activity:
  for live: Bool
  {Focus.approval_splits_activity(Focus.StatusWithdrawn{}, live) == False{} : Bool}

law approval_expired_never_splits_activity:
  for live: Bool
  {Focus.approval_splits_activity(Focus.StatusExpired{}, live) == False{} : Bool}

law approval_denied_always_notable:
  for live: Bool
  for auto: Bool
  for rev: Bool
  for always: Bool
  {Focus.approval_outcome_notable(Focus.approval_outcome(Focus.StatusDenied{}, live, auto, rev, always)) == True{} : Bool}

law approval_withdrawn_always_notable:
  for live: Bool
  for auto: Bool
  for rev: Bool
  for always: Bool
  {Focus.approval_outcome_notable(Focus.approval_outcome(Focus.StatusWithdrawn{}, live, auto, rev, always)) == True{} : Bool}

law approval_expired_always_notable:
  for live: Bool
  for auto: Bool
  for rev: Bool
  for always: Bool
  {Focus.approval_outcome_notable(Focus.approval_outcome(Focus.StatusExpired{}, live, auto, rev, always)) == True{} : Bool}

law approval_dead_pending_expires_notable:
  for auto: Bool
  for rev: Bool
  for always: Bool
  {Focus.approval_outcome_notable(Focus.approval_outcome(Focus.StatusPending{}, False{}, auto, rev, always)) == True{} : Bool}

law approval_allowed_never_notable:
  for live: Bool
  for auto: Bool
  for rev: Bool
  for always: Bool
  {Focus.approval_outcome_notable(Focus.approval_outcome(Focus.StatusAllowed{}, live, auto, rev, always)) == False{} : Bool}

law approval_display_empty:
  {Focus.approval_display_mode(0n) == Focus.DispEmpty{} : Focus.ApprovalDisplay}

law approval_display_inline:
  {Focus.approval_display_mode(1n) == Focus.DispInline{} : Focus.ApprovalDisplay}

law approval_display_group:
  for k: Nat
  {Focus.approval_display_mode(1n+1n+k) == Focus.DispGroup{} : Focus.ApprovalDisplay}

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

# --- 13. Durable runs (docs/proposals/durable-runs.md, bend/durable.bend) ----

law durable_completed_is_absorbing:
  for to: Dur.RunStatus
  {Dur.can_transition_status(Dur.StatusCompleted{}, to) == False{} : Bool}

law durable_failed_is_absorbing:
  for to: Dur.RunStatus
  {Dur.can_transition_status(Dur.StatusFailed{}, to) == False{} : Bool}

law durable_aborted_is_absorbing:
  for to: Dur.RunStatus
  {Dur.can_transition_status(Dur.StatusAborted{}, to) == False{} : Bool}

law durable_done_phase_is_final:
  for to: Dur.Phase
  {Dur.can_advance_phase(Dur.PhaseDone{}, to) == False{} : Bool}

law durable_planning_never_comes_back:
  for from: Dur.Phase
  {Dur.can_advance_phase(from, Dur.PhasePlanning{}) == Dur.is_planning(from) : Bool}

law durable_busy_run_settles:
  for w: Bool
  for t: Bool
  for tl: Bool
  for n: Dur.PendingNext
  for c: Bool
  for r: Nat
  for l: Nat
  {Dur.recovery_step(True{}, w, t, tl, n, c, r, l) == Dur.StepSettle{} : Dur.RecoveryStep}

law durable_waiting_user_never_carries_on:
  for t: Bool
  for tl: Bool
  for n: Dur.PendingNext
  for c: Bool
  for r: Nat
  for l: Nat
  {Dur.recovery_step(False{}, True{}, t, tl, n, c, r, l) == Dur.StepWaitUser{} : Dur.RecoveryStep}

law durable_tracked_run_goes_to_its_schedule:
  for tl: Bool
  for n: Dur.PendingNext
  for c: Bool
  for r: Nat
  for l: Nat
  {Dur.recovery_step(False{}, False{}, True{}, tl, n, c, r, l) == Dur.StepRetryTracked{} : Dur.RecoveryStep}

law durable_turns_hand_back_at_limit:
  for n: Dur.PendingNext
  for c: Bool
  for l: Nat
  {Dur.recovery_step(False{}, False{}, False{}, True{}, n, c, l, l) == Dur.StepHandBack{} : Dur.RecoveryStep}

law durable_turns_hand_back_when_off:
  for n: Dur.PendingNext
  for c: Bool
  for r: Nat
  {Dur.recovery_step(False{}, False{}, False{}, True{}, n, c, r, 0n) == Dur.StepHandBack{} : Dur.RecoveryStep}

# A step the run's end was about to take, past the restart limit: handed back with a note, never settled unseen (and so
# a start that never gets past it, counted each time, ends there).
law durable_answer_past_limit_handed_back:
  for c: Bool
  for l: Nat
  {Dur.recovery_step(False{}, False{}, False{}, False{}, Dur.NextAnswer{}, c, l, l) == Dur.StepHandBack{} : Dur.RecoveryStep}

law durable_auto_fix_past_limit_handed_back:
  for c: Bool
  for l: Nat
  {Dur.recovery_step(False{}, False{}, False{}, False{}, Dur.NextAutoFix{}, c, l, l) == Dur.StepHandBack{} : Dur.RecoveryStep}

law durable_drain_queue_past_limit_handed_back:
  for c: Bool
  for l: Nat
  {Dur.recovery_step(False{}, False{}, False{}, False{}, Dur.NextDrainQueue{}, c, l, l) == Dur.StepHandBack{} : Dur.RecoveryStep}

law durable_nothing_left_settles:
  for c: Bool
  for r: Nat
  for l: Nat
  {Dur.recovery_step(False{}, False{}, False{}, False{}, Dur.NextNone{}, c, r, l) == Dur.StepSettle{} : Dur.RecoveryStep}

law durable_crash_resumes_fresh:
  for n: Dur.PendingNext
  for l: Nat
  {Dur.recovery_step(False{}, False{}, False{}, True{}, n, False{}, 0n, 1n+l) == Dur.StepResumeFresh{} : Dur.RecoveryStep}

law durable_clean_stop_resumes_sessions:
  for n: Dur.PendingNext
  for l: Nat
  {Dur.recovery_step(False{}, False{}, False{}, True{}, n, True{}, 0n, 1n+l) == Dur.StepResumeSession{} : Dur.RecoveryStep}

law durable_fired_timer_never_fires_again:
  for wake_at: Nat
  for now: Nat
  {Dur.timer_is_due(Dur.TimerFired{}, wake_at, now) == False{} : Bool}

law durable_cancelled_timer_never_fires:
  for wake_at: Nat
  for now: Nat
  {Dur.timer_is_due(Dur.TimerCancelled{}, wake_at, now) == False{} : Bool}

law durable_timer_never_fires_early:
  for now: Nat
  for extra: Nat
  {Dur.timer_is_due(Dur.TimerPending{}, Nat.add(now, 1n+extra), now) == False{} : Bool}

law durable_claimed_timer_never_fires:
  for wake_at: Nat
  for now: Nat
  {Dur.timer_is_due(Dur.TimerClaimed{}, wake_at, now) == False{} : Bool}

law durable_claim_left_at_a_stop_fires_again:
  for wake_at: Nat
  for now: Nat
  {Dur.timer_is_due(Dur.released_timer_status(Dur.TimerClaimed{}), wake_at, now) == Dur.timer_is_due(Dur.TimerPending{}, wake_at, now) : Bool}

law durable_start_never_revives_a_fired_timer:
  for wake_at: Nat
  for now: Nat
  {Dur.timer_is_due(Dur.released_timer_status(Dur.TimerFired{}), wake_at, now) == False{} : Bool}

law durable_start_never_revives_a_cancelled_timer:
  for wake_at: Nat
  for now: Nat
  {Dur.timer_is_due(Dur.released_timer_status(Dur.TimerCancelled{}), wake_at, now) == False{} : Bool}

law durable_replaced_run_always_ends:
  for w: Bool
  for o: Dur.Outcome
  {Dur.is_terminal_status(Dur.replaced_run_status(w, o)) == True{} : Bool}

law durable_replaced_waiting_run_is_answered:
  for o: Dur.Outcome
  {Dur.replaced_run_status(True{}, o) == Dur.StatusCompleted{} : Dur.RunStatus}

law durable_handed_over_completed_run_never_cut_off:
  {Dur.replaced_run_status(False{}, Dur.OutcomeCompleted{}) == Dur.StatusCompleted{} : Dur.RunStatus}

law durable_handed_over_failed_run_stays_failed:
  {Dur.replaced_run_status(False{}, Dur.OutcomeFailed{}) == Dur.StatusFailed{} : Dur.RunStatus}

law durable_usage_wait_only_for_usage_limit:
  for ab: Bool
  for mu: Bool
  for fut: Bool
  for cap: Bool
  {Dur.may_put_off_for_usage_reset(Dur.ErrOther{}, ab, mu, fut, cap) == False{} : Bool}

law durable_usage_wait_never_when_stopped:
  for err: Dur.ErrorClass
  for mu: Bool
  for fut: Bool
  for cap: Bool
  {Dur.may_put_off_for_usage_reset(err, True{}, mu, fut, cap) == False{} : Bool}

# A turn taken again after a reset is never put off again: a plan that keeps running out wakes a member once.
law durable_usage_wait_at_most_once:
  for err: Dur.ErrorClass
  for ab: Bool
  for fut: Bool
  for cap: Bool
  {Dur.may_put_off_for_usage_reset(err, ab, True{}, fut, cap) == False{} : Bool}

law durable_usage_wait_needs_a_future_reset:
  for err: Dur.ErrorClass
  for ab: Bool
  for mu: Bool
  for cap: Bool
  {Dur.may_put_off_for_usage_reset(err, ab, mu, False{}, cap) == False{} : Bool}

# And it is put off whenever a usage limit's reset is known and within the cap (the laws above are not met by never).
law durable_usage_wait_for_a_known_reset_within_its_cap:
  {Dur.may_put_off_for_usage_reset(Dur.ErrUsageLimit{}, False{}, False{}, True{}, True{}) == True{} : Bool}

law durable_usage_wait_within_its_cap:
  for err: Dur.ErrorClass
  for ab: Bool
  for mu: Bool
  for fut: Bool
  {Dur.may_put_off_for_usage_reset(err, ab, mu, fut, False{}) == False{} : Bool}

# A turn put off is never taken while its conversation is held (a run, a command, a question to the user).
law durable_make_up_never_while_held:
  for p: Bool
  for m: Bool
  for sp: Bool
  for t: Bool
  {Dur.make_up_takes(Dur.make_up_step(p, m, sp, True{}, t)) == False{} : Bool}

# Nor once its member spoke since: it is moot, dropped without a word.
law durable_make_up_moot_once_the_member_spoke:
  for p: Bool
  for m: Bool
  for h: Bool
  for t: Bool
  {Dur.make_up_step(p, m, True{}, h, t) == Dur.MakeUpMoot{} : Dur.MakeUpStep}

law durable_make_up_gives_up_without_tries:
  {Dur.make_up_step(True{}, True{}, False{}, True{}, False{}) == Dur.MakeUpGiveUp{} : Dur.MakeUpStep}

# A turn put off whose reply is gone is moot.
law durable_make_up_moot_once_the_reply_is_gone:
  for m: Bool
  for sp: Bool
  for h: Bool
  for t: Bool
  {Dur.make_up_step(False{}, m, sp, h, t) == Dur.MakeUpMoot{} : Dur.MakeUpStep}

# One that still stands is taken as soon as the conversation is free, and looked at again while it is held.
law durable_make_up_taken_when_free:
  for t: Bool
  {Dur.make_up_step(True{}, True{}, False{}, False{}, t) == Dur.MakeUpTake{} : Dur.MakeUpStep}

law durable_make_up_looked_at_again_while_tries_left:
  {Dur.make_up_step(True{}, True{}, False{}, True{}, True{}) == Dur.MakeUpLater{} : Dur.MakeUpStep}

law durable_reminder_never_after_the_answer:
  for on: Bool
  for r: Bool
  {Dur.pause_reminder_sends(False{}, on, r) == False{} : Bool}

law durable_reminder_never_once_switched_off:
  for w: Bool
  for r: Bool
  {Dur.pause_reminder_sends(w, False{}, r) == False{} : Bool}

# The user turned the reminder off (`pauseReminderHours` 0): one already set holds back too.
law durable_reminder_never_when_turned_off:
  for on: Bool
  for w: Bool
  {Dur.pause_reminder_sends(w, on, False{}) == False{} : Bool}

law durable_reminder_sends_while_waiting_with_both_on:
  {Dur.pause_reminder_sends(True{}, True{}, True{}) == True{} : Bool}

law durable_heartbeat_off_never_fires:
  for w: Bool
  for t: Bool
  for p: Bool
  {Dur.heartbeat_expired(False{}, w, t, p) == False{} : Bool}

law durable_heartbeat_never_while_the_user_is_waited_for:
  for e: Bool
  for t: Bool
  for p: Bool
  {Dur.heartbeat_expired(e, True{}, t, p) == False{} : Bool}

law durable_heartbeat_never_during_a_tool_call:
  for e: Bool
  for w: Bool
  for p: Bool
  {Dur.heartbeat_expired(e, w, True{}, p) == False{} : Bool}

law durable_completed_signal_is_never_acted_on:
  for a: Nat
  for m: Nat
  for f: Bool
  {Dur.signal_disposition(Dur.SigCompleted{}, a, m, f) == Dur.DispIgnore{} : Dur.SignalDisp}

law durable_dead_letter_signal_is_never_acted_on:
  for a: Nat
  for m: Nat
  for f: Bool
  {Dur.signal_disposition(Dur.SigDeadLetter{}, a, m, f) == Dur.DispIgnore{} : Dur.SignalDisp}

law durable_signal_never_tried_past_its_limit:
  for m: Nat
  for f: Bool
  {Dur.signal_disposition(Dur.SigDelivered{}, m, m, f) == Dur.DispDeadLetter{} : Dur.SignalDisp}

law durable_pending_signal_never_tried_past_its_limit:
  for m: Nat
  for f: Bool
  {Dur.signal_disposition(Dur.SigPending{}, m, m, f) == Dur.DispDeadLetter{} : Dur.SignalDisp}

law durable_failed_signal_tried_again_below_its_limit:
  for m: Nat
  {Dur.signal_disposition(Dur.SigDelivered{}, 0n, 1n+m, True{}) == Dur.DispRetry{} : Dur.SignalDisp}

# The signal of a run that ends: one failure has one owner. A turn put off until a usage limit resets carries the
# run's work on, so its signal is settled, never tried again too; nor when stopped, nor while the user is asked.
law durable_signal_settled_when_its_turn_is_put_off:
  for f: Bool
  for s: Bool
  for w: Bool
  {Dur.signal_fails_with_run(f, s, w, True{}) == False{} : Bool}

law durable_signal_settled_when_stopped:
  for f: Bool
  for w: Bool
  for p: Bool
  {Dur.signal_fails_with_run(f, True{}, w, p) == False{} : Bool}

law durable_signal_settled_while_the_user_is_asked:
  for f: Bool
  for s: Bool
  for p: Bool
  {Dur.signal_fails_with_run(f, s, True{}, p) == False{} : Bool}

law durable_signal_settled_with_a_run_that_did_not_fail:
  for s: Bool
  for w: Bool
  for p: Bool
  {Dur.signal_fails_with_run(False{}, s, w, p) == False{} : Bool}

law durable_signal_fails_with_a_run_that_failed_alone:
  {Dur.signal_fails_with_run(True{}, False{}, False{}, False{}) == True{} : Bool}

# A restart that ends a run: the signal it acted on (a turn of it began, or it handed over) is settled with it, never
# sent again for a second run, and so is one whose run is in a chat its automation opened for that time (sent again, it
# would open another); one nothing acted on yet in its own chat is tried again, never lost.
# Whatever tries it has left: delivered to no other run after the restart (at most one run acts on it).
law durable_signal_of_a_begun_run_never_delivered_after_restart:
  for h: Bool
  for o: Bool
  for a: Nat
  for m: Nat
  {Dur.signal_disposition(Dur.signal_after_restart(True{}, h, o), a, m, False{}) == Dur.DispIgnore{} : Dur.SignalDisp}

law durable_signal_handed_over_never_delivered_after_restart:
  for b: Bool
  for o: Bool
  for a: Nat
  for m: Nat
  {Dur.signal_disposition(Dur.signal_after_restart(b, True{}, o), a, m, False{}) == Dur.DispIgnore{} : Dur.SignalDisp}

law durable_signal_of_a_new_chat_never_delivered_after_restart:
  for b: Bool
  for h: Bool
  for a: Nat
  for m: Nat
  {Dur.signal_disposition(Dur.signal_after_restart(b, h, False{}), a, m, False{}) == Dur.DispIgnore{} : Dur.SignalDisp}

# With a try left (`a` made, `a + 1 + k` allowed), one nothing acted on in its own chat is delivered again: never lost.
law durable_signal_never_acted_on_delivered_again_after_restart:
  for a: Nat
  for k: Nat
  {Dur.signal_disposition(Dur.signal_after_restart(False{}, False{}, True{}), a, 1n+Nat.add(a, k), False{}) == Dur.DispDeliver{} : Dur.SignalDisp}

# A run answering one of several members that wait (a steps card) is carried on past the others' pause while it has
# turns left, as any run below the limit (in the members' sessions after a shutdown, fresh ones after a crash); any
# other run in a chat that waits for an answer waits with it, whatever else holds.
law durable_run_answering_one_carried_on_past_the_others_pause:
  for n: Dur.PendingNext
  for c: Bool
  for r: Nat
  for l: Nat
  {Dur.recovery_step(False{}, Dur.waits_at_restart(True{}, True{}, True{}), False{}, True{}, n, c, r, l) == Dur.resume_by_limit(Nat.is_lt(r, l), c) : Dur.RecoveryStep}

law durable_run_in_a_paused_chat_waits_for_the_answer:
  for t: Bool
  for tr: Bool
  for n: Dur.PendingNext
  for c: Bool
  for r: Nat
  for l: Nat
  {Dur.recovery_step(False{}, Dur.waits_at_restart(True{}, False{}, t), tr, t, n, c, r, l) == Dur.StepWaitUser{} : Dur.RecoveryStep}

# A restart limit of L: a run whose end keeps its step (each start of it cut off again) takes it L times, each counted,
# then hands it back with a note, never more however many restarts follow (`d`), and never at 0.
law durable_step_taken_as_many_times_as_the_limit:
  for p: Dur.Pending
  for l: Nat
  for d: Nat
  {Dur.restarts_taking_step(1n+Nat.add(l, d), Dur.next_of(p), 0n, l) == l : Nat}

# The messages that wait for the team, through runs one after another: a run that answers a message of its own (a fix
# of the team checks, or a member's turn taken again after a usage limit reset), whatever else it is, leaves every one
# to the runs after it, as if it were not there; and whatever runs come before, once a run that takes them comes, the
# runs take every one of them in all, none lost nor taken twice.
law durable_check_fix_leaves_the_waiting_messages:
  for m: Bool
  for n: Nat
  for rest: List<&2, Bool>
  {Dur.taken_by_runs(Con{Dur.takes_waiting_messages(True{}, m), rest}, n) == Dur.taken_by_runs(rest, n) : Nat}

law durable_made_up_turn_leaves_the_waiting_messages:
  for f: Bool
  for n: Nat
  for rest: List<&2, Bool>
  {Dur.taken_by_runs(Con{Dur.takes_waiting_messages(f, True{}), rest}, n) == Dur.taken_by_runs(rest, n) : Nat}

law durable_waiting_messages_taken_once:
  for n: Nat
  for pre: List<&2, Bool>
  for post: List<&2, Bool>
  {Dur.taken_by_runs(List.append(&2, Bool, pre, Con{Dur.takes_waiting_messages(False{}, False{}), post}), n) == n : Nat}

# An automation's event is tried at least once, whatever its retries (0 turns them off, never the first try); with
# retries off, its first failure gives it up; with one or more, it is tried again.
law durable_event_tried_at_least_once:
  for r: Nat
  {Dur.signal_disposition(Dur.SigPending{}, 0n, Dur.event_signal_attempts(r), False{}) == Dur.DispDeliver{} : Dur.SignalDisp}

law durable_event_without_retries_given_up_at_first_failure:
  {Dur.signal_disposition(Dur.SigDelivered{}, 1n, Dur.event_signal_attempts(0n), True{}) == Dur.DispDeadLetter{} : Dur.SignalDisp}

law durable_event_with_retries_tried_again_at_first_failure:
  for r: Nat
  {Dur.signal_disposition(Dur.SigDelivered{}, 1n, Dur.event_signal_attempts(1n+r), True{}) == Dur.DispRetry{} : Dur.SignalDisp}

# A signal's next try never comes at once: every wait is at least a minute, whatever the setting (no busy loop); the
# first is the user's own.
law durable_signal_retry_waits_at_least_a_minute:
  for a: Nat
  for f: Nat
  {Nat.is_lt(0n, Dur.signal_retry_wait(a, f)) == True{} : Bool}

law durable_first_signal_retry_waits_the_set_time:
  for f: Nat
  {Dur.signal_retry_wait(1n, 1n+f) == 1n+f : Nat}

# The user's Stop holds the chat until they act. Whatever came before it, through anything after it but the user acting
# (every other start: what waits, a message steered into a turn the Stop ended, an automation's time, event or webhook
# call, a restart, a retry, a turn put off, a job's end, a project's wake; more Stops), the chat stays held, for the
# user whatever else holds it or not, and none of those starts anything.
law durable_stop_holds_until_the_user_goes_on:
  for pre: List<&2, Dur.HoldEvent>
  for h: Bool
  for qs: List<&2, Dur.Quiet>
  {Dur.hold_after(List.append(&2, Dur.HoldEvent, pre, Con{Dur.HoldStop{}, Dur.quiet_events(qs)}), h) == True{} : Bool}

law durable_stop_holds_the_chat_for_the_user:
  for qs: List<&2, Dur.Quiet>
  for p: Bool
  for pl: Bool
  for d: Bool
  for c: Bool
  for b: Bool
  {Dur.held_for_user(Dur.hold_after(Dur.quiet_events(qs), True{}), p, pl, d, c, b) == True{} : Bool}

law durable_nothing_starts_after_a_stop_until_the_user_goes_on:
  for h: Bool
  for qs: List<&2, Dur.Quiet>
  {Dur.starts_from(Dur.quiet_events(qs), Dur.hold_step(h, Dur.HoldStop{})) == 0n : Nat}

# An act of the user's is theirs (`stopActorOf()`) when, from its request reaching the server to the act reaching the
# chat, no Stop of theirs came but its request's own (Stop and ask this instead), whatever else came: it starts, held or
# not. One a Stop came after, anywhere among what came, is outdated: Harness Relay's, it never starts a held chat nor
# ends its hold (`QuietOutdated` in the laws above).
law durable_an_act_no_stop_came_after_starts:
  for h: Bool
  for ms: List<&2, Dur.Mine>
  {Dur.starts_of(Dur.stop_gate(h, Dur.act_after(Dur.mine_events(ms)))) == True{} : Bool}

law durable_a_stop_outdates_the_act_before_it:
  for pre: List<&2, Dur.ActEv>
  for rest: List<&2, Dur.ActEv>
  {Dur.stop_gate(True{}, Dur.act_after(Dur.with_stop(pre, rest))) == Dur.HoldStep{True{}, False{}} : Dur.HoldStep}

# And as it reaches the chat (`refuseOutdated()`): the user's act no Stop of theirs came after lands, held or not; one a
# Stop came after, anywhere among what came, is refused, held or not (409 `STOP_HELD`), and does nothing: no Stop of its
# own (Stop and ask this instead), no start, the hold as it was, for the user to do it again; the user's act that lands
# does its own Stop if it asks for one, then goes as theirs. Harness Relay's always lands, to wait on the hold.
law durable_an_act_no_stop_came_after_lands:
  for ms: List<&2, Dur.Mine>
  {Dur.act_fate(Dur.UserAct{Dur.since_after(Dur.mine_events(ms), 0n)}) == Dur.ActLands{} : Dur.ActFate}

law durable_a_stop_refuses_the_act_before_it:
  for pre: List<&2, Dur.ActEv>
  for rest: List<&2, Dur.ActEv>
  {Dur.act_fate(Dur.UserAct{Dur.since_after(Dur.with_stop(pre, rest), 0n)}) == Dur.ActRefused{} : Dur.ActFate}

law durable_an_outdated_act_does_nothing:
  for pre: List<&2, Dur.ActEv>
  for rest: List<&2, Dur.ActEv>
  for s: Bool
  {Dur.act_effects(Dur.UserAct{Dur.since_after(Dur.with_stop(pre, rest), 0n)}, s) == Nil{} : List<&2, Dur.HoldEvent>}

law durable_the_users_act_goes_as_theirs:
  for ms: List<&2, Dur.Mine>
  for s: Bool
  {Dur.act_effects(Dur.UserAct{Dur.since_after(Dur.mine_events(ms), 0n)}, s) == Dur.own_stop(s, Con{Dur.HoldAct{Dur.ByUser{}}, Nil{}}) : List<&2, Dur.HoldEvent>}

law durable_relay_work_always_lands:
  {Dur.act_fate(Dur.NoAct{}) == Dur.ActLands{} : Dur.ActFate}

# A request counts a Stop of the user's only when they pressed one with it, once for all its attempts, and never when it
# is refused; one they pressed that lands, the first time, counts one.
law durable_only_a_pressed_stop_counts:
  for a: Dur.ActIn
  for c: Bool
  {Dur.act_count(a, False{}, c) == 0n : Nat}

law durable_a_press_counts_once:
  for a: Dur.ActIn
  for p: Bool
  {Dur.act_count(a, p, True{}) == 0n : Nat}

law durable_an_outdated_act_counts_nothing:
  for k: Nat
  for p: Bool
  for c: Bool
  {Dur.act_count(Dur.UserAct{1n+k}, p, c) == 0n : Nat}

law durable_a_landing_press_counts_one:
  {Dur.act_count(Dur.UserAct{0n}, True{}, False{}) == 1n : Nat}

# The user acting goes on: whatever came before, it starts, and ends the hold.
law durable_the_user_going_on_starts:
  for h: Bool
  {Dur.starts_of(Dur.stop_gate(h, Dur.ByUser{})) == True{} : Bool}

law durable_the_user_going_on_ends_the_hold:
  for pre: List<&2, Dur.HoldEvent>
  for h: Bool
  {Dur.hold_after(List.append(&2, Dur.HoldEvent, pre, Con{Dur.HoldAct{Dur.ByUser{}}, Nil{}}), h) == False{} : Bool}

# A run the user stopped, cut off by Harness Relay stopping before it wound down, goes no further at the restart, whatever
# else is so: no turn of it, no step its end was about to take, no retry of its schedule's time. One they did not stop is
# decided as before (`recovery_step()`), so every law of that holds for it.
law durable_stopped_run_goes_no_further_at_restart:
  for b: Bool
  for w: Bool
  for t: Bool
  for tl: Bool
  for n: Dur.PendingNext
  for c: Bool
  for r: Nat
  for l: Nat
  {Dur.goes_on_after_restart(Dur.recovery_of(b, w, True{}, t, tl, n, c, r, l)) == False{} : Bool}

law durable_unstopped_run_recovers_as_before:
  for b: Bool
  for w: Bool
  for t: Bool
  for tl: Bool
  for n: Dur.PendingNext
  for c: Bool
  for r: Nat
  for l: Nat
  {Dur.recovery_of(b, w, False{}, t, tl, n, c, r, l) == Dur.recovery_step(b, w, t, tl, n, c, r, l) : Dur.RecoveryStep}

# The claims on a chat while a run is set up there (`StartClaims`): the user's Stop marks the claims held when it is
# pressed, and only those. A claim made after the Stop starts unstopped (so a Stop never reaches a later run); one let go
# before it keeps no Stop; one held then is marked (so the run it was meant for stops as it starts).
law durable_claim_held_within_its_life:
  for k: Nat
  for d: Nat
  {Dur.held_within(k, Nat.add(k, d)) == True{} : Bool}

law durable_claim_not_held_past_its_life:
  for live: Nat
  for d: Nat
  {Dur.held_within(Nat.add(live, 1n+d), live) == False{} : Bool}

law durable_stop_never_reaches_a_later_claim:
  for stop: Nat
  for d: Nat
  for live: Nat
  {Dur.claim_stopped_by(Nat.add(stop, 1n+d), live, stop) == False{} : Bool}

law durable_stop_never_reaches_a_claim_let_go:
  for made: Nat
  for live: Nat
  for d: Nat
  {Dur.claim_stopped_by(made, live, Nat.add(made, Nat.add(live, 1n+d))) == False{} : Bool}

law durable_stop_marks_a_claim_it_finds:
  for made: Nat
  for k: Nat
  for d: Nat
  {Dur.claim_stopped_by(made, Nat.add(k, d), Nat.add(made, k)) == True{} : Bool}

# Harness Relay stopping while a claim holds a chat marks clean the run that claim names: never a claim naming none,
# never one let go before; always a carry-on's hold held then.
law durable_clean_stop_never_for_a_claim_naming_no_run:
  for made: Nat
  for live: Nat
  for at: Nat
  {Dur.claim_marked_clean(False{}, made, live, at) == False{} : Bool}

law durable_clean_stop_never_reaches_a_claim_let_go:
  for n: Bool
  for made: Nat
  for live: Nat
  for d: Nat
  {Dur.claim_marked_clean(n, made, live, Nat.add(made, Nat.add(live, 1n+d))) == False{} : Bool}

law durable_clean_stop_marks_a_hold_it_finds:
  for made: Nat
  for k: Nat
  for d: Nat
  {Dur.claim_marked_clean(True{}, made, Nat.add(k, d), Nat.add(made, k)) == True{} : Bool}

# What a member's session record holds (`attemptSession()`), while an attempt runs (so what a crash leaves, once the
# orchestrator saved it: its saves are tested, not proved here) and between attempts: each session named with what it holds; one from before kept, with what it held until the member speaks in
# it, then with what it was given; before the member says anything, what the record held as the attempt began (so a
# crash then leaves it as it was); one the attempt began kept with what it was given once the member spoke there; and
# the session a fresh retry set aside back while the turn has none the member spoke in.
law durable_attempt_record_names_each_session_with_what_it_holds:
  for had: Bool
  for told: Bool
  for said: Bool
  for aside: Bool
  {Dur.record_holds_its_own(Dur.attempt_record_session(had, told, said, aside), Dur.attempt_record_seen(had, told, said, aside)) == True{} : Bool}

law durable_attempt_record_keeps_a_session_from_before:
  for told: Bool
  for said: Bool
  for aside: Bool
  {Dur.attempt_record_session(True{}, told, said, aside) == Dur.RecBefore{} : Dur.RecordSession}

law durable_attempt_record_keeps_what_a_session_from_before_held_until_the_member_speaks:
  for told: Bool
  for aside: Bool
  {Dur.attempt_record_seen(True{}, told, False{}, aside) == Dur.SeenBefore{} : Dur.RecordSeen}

law durable_attempt_record_keeps_what_it_gave_a_session_from_before_the_member_spoke_in:
  for told: Bool
  for aside: Bool
  {Dur.attempt_record_seen(True{}, told, True{}, aside) == Dur.SeenGiven{} : Dur.RecordSeen}

law durable_attempt_record_before_saying_anything_names_what_came_before:
  for had: Bool
  for told: Bool
  for aside: Bool
  {Dur.attempt_record_session(had, told, False{}, aside) == Dur.attempt_record_session(had, False{}, False{}, aside) : Dur.RecordSession}

law durable_attempt_record_before_saying_anything_holds_what_came_before:
  for had: Bool
  for told: Bool
  for aside: Bool
  {Dur.attempt_record_seen(had, told, False{}, aside) == Dur.attempt_record_seen(had, False{}, False{}, aside) : Dur.RecordSeen}

law durable_attempt_record_keeps_a_begun_session_the_member_spoke_in:
  for aside: Bool
  {Dur.attempt_record_session(False{}, True{}, True{}, aside) == Dur.RecBegun{} : Dur.RecordSession}

law durable_attempt_record_keeps_what_it_gave_a_begun_session_the_member_spoke_in:
  for aside: Bool
  {Dur.attempt_record_seen(False{}, True{}, True{}, aside) == Dur.SeenGiven{} : Dur.RecordSeen}

law durable_attempt_record_brings_back_a_set_aside_session_before_the_member_speaks:
  for told: Bool
  {Dur.attempt_record_session(False{}, told, False{}, True{}) == Dur.RecAside{} : Dur.RecordSession}

law durable_attempt_record_brings_back_a_set_aside_session_when_none_was_told:
  for said: Bool
  {Dur.attempt_record_session(False{}, False{}, said, True{}) == Dur.RecAside{} : Dur.RecordSession}

law durable_attempt_record_names_no_session_before_the_member_speaks_without_one_set_aside:
  for told: Bool
  {Dur.attempt_record_session(False{}, told, False{}, False{}) == Dur.RecNone{} : Dur.RecordSession}

law durable_attempt_record_names_no_session_when_none_was_told_without_one_set_aside:
  for said: Bool
  {Dur.attempt_record_session(False{}, False{}, said, False{}) == Dur.RecNone{} : Dur.RecordSession}

# Every session the record names holds the turn's own reply, a failed one too, in the record a crash leaves as in a
# failure's: never sent to it as news. With no session, the next fresh session reads the reply.
law durable_attempt_record_holds_the_reply_in_a_session_from_before:
  for told: Bool
  for said: Bool
  for aside: Bool
  {Dur.holds_own_reply(Dur.attempt_record_session(True{}, told, said, aside)) == True{} : Bool}

law durable_attempt_record_holds_the_reply_in_a_begun_session_the_member_spoke_in:
  for aside: Bool
  {Dur.holds_own_reply(Dur.attempt_record_session(False{}, True{}, True{}, aside)) == True{} : Bool}

law durable_attempt_record_holds_the_reply_in_a_set_aside_session_it_brings_back:
  for told: Bool
  {Dur.holds_own_reply(Dur.attempt_record_session(False{}, told, False{}, True{})) == True{} : Bool}

law durable_attempt_record_never_holds_the_reply_without_a_session:
  for told: Bool
  {Dur.holds_own_reply(Dur.attempt_record_session(False{}, told, False{}, False{})) == False{} : Bool}

law durable_attempt_record_never_holds_the_reply_when_none_was_told_without_one_set_aside:
  for said: Bool
  {Dur.holds_own_reply(Dur.attempt_record_session(False{}, False{}, said, False{})) == False{} : Bool}

law durable_continue_as_new_never_for_a_resumed_session:
  for en: Bool
  for ex: Bool
  {Dur.should_continue_as_new(False{}, en, ex) == False{} : Bool}

law durable_continue_as_new_never_when_off:
  for fr: Bool
  for ex: Bool
  {Dur.should_continue_as_new(fr, False{}, ex) == False{} : Bool}

law durable_continue_as_new_for_a_fresh_session_over_the_limit:
  {Dur.should_continue_as_new(True{}, True{}, True{}) == True{} : Bool}

law durable_provider_byte_limit_never_compacts_without_cap:
  for ex: Bool
  for mult: Bool
  {Dur.should_compact_for_byte_limit(False{}, ex, mult) == False{} : Bool}

law durable_provider_byte_limit_never_compacts_within_cap:
  for lim: Bool
  for mult: Bool
  {Dur.should_compact_for_byte_limit(lim, False{}, mult) == False{} : Bool}

law durable_provider_byte_limit_never_compacts_single_message:
  for lim: Bool
  for ex: Bool
  {Dur.should_compact_for_byte_limit(lim, ex, False{}) == False{} : Bool}

law durable_provider_byte_limit_compacts_multi_message_over_cap:
  {Dur.should_compact_for_byte_limit(True{}, True{}, True{}) == True{} : Bool}

law durable_provider_byte_action_always_fits_provider_cap:
  for lim: Bool
  for ex: Bool
  for mult: Bool
  {Dur.prompt_fits_provider_cap(lim, ex, mult) == True{} : Bool}

law durable_provider_byte_action_always_preserves_tail:
  for lim: Bool
  for ex: Bool
  for mult: Bool
  {Dur.prompt_preserves_tail(Dur.prompt_byte_action(lim, ex, mult)) == True{} : Bool}

law durable_provider_byte_action_passes_without_cap:
  for ex: Bool
  for mult: Bool
  {Dur.prompt_byte_action(False{}, ex, mult) == Dur.PromptPass{} : Dur.PromptByteAction}

law durable_provider_byte_action_passes_within_cap:
  for lim: Bool
  for mult: Bool
  {Dur.prompt_byte_action(lim, False{}, mult) == Dur.PromptPass{} : Dur.PromptByteAction}

law durable_provider_byte_action_fits_tail_for_single_oversized_message:
  {Dur.prompt_byte_action(True{}, True{}, False{}) == Dur.PromptFitTail{} : Dur.PromptByteAction}

law durable_provider_byte_action_compacts_and_fits_for_multi_message_over_cap:
  {Dur.prompt_byte_action(True{}, True{}, True{}) == Dur.PromptCompactAndFit{} : Dur.PromptByteAction}

# --- 14. Agent CLI Accounts, Sign-in Folders & Member Limits ----------------

law other_account_never_gets_server_sign_in:
  {Sec.account_env_keeps(False{}, Sec.OwnSignIn{}) == False{} : Bool}

law default_account_keeps_server_sign_in:
  {Sec.account_env_keeps(True{}, Sec.OwnSignIn{}) == True{} : Bool}

law other_cli_key_withheld_unless_passed:
  for d: Bool
  {Sec.account_env_keeps(d, Sec.OtherCliKey{False{}}) == False{} : Bool}

law endpoint_turn_never_switches_provider:
  for k: Bool
  for s: Sec.ProviderSwitch
  {Sec.switch_is_on(Sec.endpoint_turn_switch(k, s)) == False{} : Bool}

law user_anthropic_folder_unread_in_read_only:
  {Perm.run_may_read_sign_in_folder(Perm.ReadOnly{}, Perm.UserAnthropicFolder{}) == False{} : Bool}

law user_anthropic_folder_unread_in_edit:
  {Perm.run_may_read_sign_in_folder(Perm.Edit{}, Perm.UserAnthropicFolder{}) == False{} : Bool}

law other_account_folder_unread_in_read_only:
  {Perm.run_may_read_sign_in_folder(Perm.ReadOnly{}, Perm.AccountFolder{False{}}) == False{} : Bool}

law other_account_folder_unread_in_edit:
  {Perm.run_may_read_sign_in_folder(Perm.Edit{}, Perm.AccountFolder{False{}}) == False{} : Bool}

law own_account_folder_readable:
  for p: Perm.Permission
  {Perm.run_may_read_sign_in_folder(p, Perm.AccountFolder{True{}}) == True{} : Bool}

law copilot_credit_limit_never_on_an_older_copilot:
  {Feat.copilot_turn_starts(False{}, True{}, Feat.CliBeforeCreditLimit{}) == False{} : Bool}

law copilot_turn_without_credit_limit_starts:
  for e: Bool
  for c: Feat.CreditLimitCli
  {Feat.copilot_turn_starts(e, False{}, c) == True{} : Bool}

# --- 15. Immediate Safety Gates: Pre-Share Checks, Wake Authority Ceiling & Memory Governance ---

law agent_share_never_skips_failed_checks:
  for vm: Bool
  for skip: Bool
  for conf: Bool
  {Proj.share_precheck_result(True{}, False{}, True{}, False{}, vm, skip, conf) == Proj.ShareRefusedChecks{} : Proj.ShareResult}

law agent_share_never_confirms_check_config:
  for blk: Bool
  for vm: Bool
  for skip: Bool
  for conf: Bool
  {Proj.share_precheck_result(True{}, True{}, blk, False{}, vm, skip, conf) == Proj.ShareRefusedCheckConfig{} : Proj.ShareResult}

law stale_user_override_never_skips_failed_checks:
  for skip: Bool
  for conf: Bool
  {Proj.share_precheck_result(True{}, False{}, True{}, True{}, False{}, skip, conf) == Proj.ShareRefusedChecks{} : Proj.ShareResult}

law stale_user_override_never_bypasses_check_config:
  for blk: Bool
  for skip: Bool
  for conf: Bool
  {Proj.share_precheck_result(True{}, True{}, blk, True{}, False{}, skip, conf) == Proj.ShareRefusedCheckConfig{} : Proj.ShareResult}

law matched_user_override_allows_share:
  for cc: Bool
  for blk: Bool
  for conf: Bool
  {Proj.share_precheck_result(True{}, cc, blk, True{}, True{}, True{}, conf) == Proj.ShareShared{} : Proj.ShareResult}

law refused_checks_share_never_writes_root:
  {Proj.share_writes_project_root(Proj.ShareRefusedChecks{}) == False{} : Bool}

law refused_check_config_share_never_writes_root:
  {Proj.share_writes_project_root(Proj.ShareRefusedCheckConfig{}) == False{} : Bool}

law lower_permission_agent_never_wakes_higher_edit:
  for hna: Bool
  {Proj.wake_permission_allowed(Perm.Edit{}, Perm.ReadOnly{}, False{}, hna) == False{} : Bool}

law lower_permission_agent_never_wakes_higher_full_from_readonly:
  for hna: Bool
  {Proj.wake_permission_allowed(Perm.Full{}, Perm.ReadOnly{}, False{}, hna) == False{} : Bool}

law lower_permission_agent_never_wakes_higher_full_from_edit:
  for hna: Bool
  {Proj.wake_permission_allowed(Perm.Full{}, Perm.Edit{}, False{}, hna) == False{} : Bool}

law newer_lower_permission_agent_never_piggybacks_on_user_board_wake_edit:
  {Proj.wake_permission_allowed(Perm.Edit{}, Perm.ReadOnly{}, True{}, True{}) == False{} : Bool}

law newer_lower_permission_agent_never_piggybacks_on_user_board_wake_full_from_readonly:
  {Proj.wake_permission_allowed(Perm.Full{}, Perm.ReadOnly{}, True{}, True{}) == False{} : Bool}

law newer_lower_permission_agent_never_piggybacks_on_user_board_wake_full_from_edit:
  {Proj.wake_permission_allowed(Perm.Full{}, Perm.Edit{}, True{}, True{}) == False{} : Bool}

law newer_lower_permission_agent_piggyback_hands_back_idle_thread:
  {Proj.wake_permission_hands_back(Perm.Full{}, Perm.ReadOnly{}, True{}, True{}, False{}, False{}, False{}, False{}, False{}, True{}) == True{} : Bool}

law equal_permission_agent_wake_allowed:
  for p: Perm.Permission
  for hna: Bool
  {Proj.wake_permission_allowed(p, p, False{}, hna) == True{} : Bool}

law user_board_wake_always_allowed_regardless_of_permissions:
  for r: Perm.Permission
  for s: Perm.Permission
  {Proj.wake_permission_allowed(r, s, True{}, False{}) == True{} : Bool}

law wake_permission_ceiling_hands_back_once:
  for r: Perm.Permission
  for s: Perm.Permission
  for bu: Bool
  for hna: Bool
  for run: Bool
  for p: Bool
  for q: Bool
  for st: Bool
  for team: Bool
  {Proj.wake_permission_hands_back(r, s, bu, hna, run, p, q, st, True{}, team) == False{} : Bool}

law wake_permission_ceiling_never_hands_back_for_user:
  for r: Perm.Permission
  for s: Perm.Permission
  for run: Bool
  for p: Bool
  for q: Bool
  for st: Bool
  for hb: Bool
  for team: Bool
  {Proj.wake_permission_hands_back(r, s, True{}, False{}, run, p, q, st, hb, team) == False{} : Bool}

law user_memory_write_never_waits_for_review:
  for sc: Feat.MemoryScopeKind
  for rev: Bool
  for rep: Bool
  {Feat.memory_needs_review(Feat.MemActorUser{}, sc, rev, rep) == False{} : Bool}

law agent_everywhere_memory_always_waits_for_review:
  for rev: Bool
  for rep: Bool
  {Feat.memory_needs_review(Feat.MemActorAgent{}, Feat.ScopeEverywhere{}, rev, rep) == True{} : Bool}

law lead_everywhere_memory_always_waits_for_review:
  for rev: Bool
  for rep: Bool
  {Feat.memory_needs_review(Feat.MemActorLead{}, Feat.ScopeEverywhere{}, rev, rep) == True{} : Bool}

law agent_project_memory_follows_review_setting:
  for rev: Bool
  {Feat.memory_needs_review(Feat.MemActorAgent{}, Feat.ScopeProject{}, rev, False{}) == rev : Bool}

law agent_correcting_user_memory_always_waits_for_review:
  for sc: Feat.MemoryScopeKind
  for rev: Bool
  {Feat.memory_needs_review(Feat.MemActorAgent{}, sc, rev, True{}) == True{} : Bool}

# --- 16. Preview Observation, Card Evidence Integrity & Member Permissions --

law preview_observe_never_cross_conversation:
  for t: Sec.GatewayTier
  for a: Bool
  {Sec.preview_observe_allowed(False{}, t, a) == False{} : Bool}

law preview_observe_never_mutating_act:
  for s: Bool
  for a: Bool
  {Sec.preview_observe_allowed(s, Sec.TierAct{}, a) == False{} : Bool}

law preview_observe_never_mutating_send:
  for s: Bool
  for a: Bool
  {Sec.preview_observe_allowed(s, Sec.TierSend{}, a) == False{} : Bool}

law preview_observe_requires_active_session:
  for s: Bool
  for t: Sec.GatewayTier
  {Sec.preview_observe_allowed(s, t, False{}) == False{} : Bool}

law preview_observe_allows_same_conv_read_active:
  {Sec.preview_observe_allowed(True{}, Sec.TierRead{}, True{}) == True{} : Bool}

law agent_cannot_forge_verified_card:
  {Proj.may_set_card_evidence(Proj.EvActorAgent{}, Proj.EvVerified{}) == False{} : Bool}

law agent_cannot_forge_approved_card:
  {Proj.may_set_card_evidence(Proj.EvActorAgent{}, Proj.EvApproved{}) == False{} : Bool}

law agent_card_evidence_is_self_reported:
  {Proj.card_evidence_kind_for(Proj.EvActorAgent{}) == Proj.EvSelfReported{} : Proj.EvidenceKind}

law system_check_cannot_approve_card:
  {Proj.may_set_card_evidence(Proj.EvActorSystemCheck{}, Proj.EvApproved{}) == False{} : Bool}

law system_share_cannot_approve_card:
  {Proj.may_set_card_evidence(Proj.EvActorSystemShare{}, Proj.EvApproved{}) == False{} : Bool}

law system_check_verifies_card:
  {Proj.may_set_card_evidence(Proj.EvActorSystemCheck{}, Proj.EvVerified{}) == True{} : Bool}

law system_share_verifies_card:
  {Proj.may_set_card_evidence(Proj.EvActorSystemShare{}, Proj.EvVerified{}) == True{} : Bool}

law user_approves_card:
  {Proj.may_set_card_evidence(Proj.EvActorUser{}, Proj.EvApproved{}) == True{} : Bool}

law member_perm_never_exceeds_conv:
  for c: Perm.Permission
  for m: Perm.MemberPerm
  {Perm.perm_le(Perm.effective_member_permission(c, m), c) == True{} : Bool}

law member_perm_never_exceeds_own_cap:
  for c: Perm.Permission
  for p: Perm.Permission
  {Perm.perm_le(Perm.effective_member_permission(c, Perm.CapPerm{p}), p) == True{} : Bool}

law member_perm_inherit_matches_conv:
  for c: Perm.Permission
  {Perm.effective_member_permission(c, Perm.InheritConv{}) == c : Perm.Permission}

law member_perm_readonly_conv_always_readonly:
  for m: Perm.MemberPerm
  {Perm.effective_member_permission(Perm.ReadOnly{}, m) == Perm.ReadOnly{} : Perm.Permission}

law member_perm_readonly_cap_always_readonly:
  for c: Perm.Permission
  {Perm.effective_member_permission(c, Perm.CapPerm{Perm.ReadOnly{}}) == Perm.ReadOnly{} : Perm.Permission}

law member_perm_readonly_cap_drops_auto_approvals:
  for c: Perm.Permission
  {Perm.approvals_of(Perm.effective_member_permission(c, Perm.CapPerm{Perm.ReadOnly{}}), Perm.Auto{}) == Perm.Ask{} : Perm.ApprovalPolicy}

law member_capped_readonly_in_edit_never_inherits_allow_rules:
  {Perm.member_inherits_conv_allow_rules(Perm.Edit{}, Perm.CapPerm{Perm.ReadOnly{}}) == False{} : Bool}

law member_capped_readonly_in_full_never_inherits_allow_rules:
  {Perm.member_inherits_conv_allow_rules(Perm.Full{}, Perm.CapPerm{Perm.ReadOnly{}}) == False{} : Bool}

law member_capped_edit_in_full_never_inherits_allow_rules:
  {Perm.member_inherits_conv_allow_rules(Perm.Full{}, Perm.CapPerm{Perm.Edit{}}) == False{} : Bool}

law member_inheriting_conv_inherits_allow_rules:
  for c: Perm.Permission
  {Perm.member_inherits_conv_allow_rules(c, Perm.InheritConv{}) == True{} : Bool}

law planned_member_perm_never_exceeds_conv:
  for c: Perm.Permission
  for m: Perm.MemberPerm
  {Perm.perm_le(Perm.effective_member_permission(c, Perm.normalize_planned_member_permission(c, m)), c) == True{} : Bool}

law planned_member_perm_preserves_effective_ceiling:
  for c: Perm.Permission
  for m: Perm.MemberPerm
  {Perm.effective_member_permission(c, Perm.normalize_planned_member_permission(c, m)) == Perm.effective_member_permission(c, m) : Perm.Permission}

law planned_member_perm_readonly_conv_always_inherits:
  for m: Perm.MemberPerm
  {Perm.normalize_planned_member_permission(Perm.ReadOnly{}, m) == Perm.InheritConv{} : Perm.MemberPerm}

law planned_member_perm_edit_conv_clamps_full_to_inherit:
  {Perm.normalize_planned_member_permission(Perm.Edit{}, Perm.CapPerm{Perm.Full{}}) == Perm.InheritConv{} : Perm.MemberPerm}

law planned_member_perm_edit_conv_keeps_readonly_cap:
  {Perm.normalize_planned_member_permission(Perm.Edit{}, Perm.CapPerm{Perm.ReadOnly{}}) == Perm.CapPerm{Perm.ReadOnly{}} : Perm.MemberPerm}

law auto_team_member_perm_never_exceeds_conv:
  for c: Perm.Permission
  for m: Perm.MemberPerm
  {Perm.perm_le(Perm.effective_member_permission(c, Perm.normalize_auto_team_member_permission(c, m)), c) == True{} : Bool}

law auto_team_member_perm_full_conv_always_inherits:
  for m: Perm.MemberPerm
  {Perm.normalize_auto_team_member_permission(Perm.Full{}, m) == Perm.InheritConv{} : Perm.MemberPerm}

law auto_team_member_perm_edit_conv_keeps_readonly_cap:
  {Perm.normalize_auto_team_member_permission(Perm.Edit{}, Perm.CapPerm{Perm.ReadOnly{}}) == Perm.CapPerm{Perm.ReadOnly{}} : Perm.MemberPerm}

law member_perm_on_conv_change_readonly_to_full_clears_cap:
  for m: Perm.MemberPerm
  {Perm.member_permission_on_conv_change(Perm.ReadOnly{}, Perm.Full{}, m) == Perm.InheritConv{} : Perm.MemberPerm}

law member_perm_on_conv_change_edit_to_full_clears_cap:
  for m: Perm.MemberPerm
  {Perm.member_permission_on_conv_change(Perm.Edit{}, Perm.Full{}, m) == Perm.InheritConv{} : Perm.MemberPerm}

law member_perm_on_conv_change_staying_full_keeps_manual_cap:
  for m: Perm.MemberPerm
  {Perm.member_permission_on_conv_change(Perm.Full{}, Perm.Full{}, m) == m : Perm.MemberPerm}

law member_perm_on_conv_change_never_exceeds_next_conv:
  for prev: Perm.Permission
  for next: Perm.Permission
  for m: Perm.MemberPerm
  {Perm.perm_le(Perm.effective_member_permission(next, Perm.member_permission_on_conv_change(prev, next, m)), next) == True{} : Bool}

# --- 17. Hierarchical Soft Budgets & Proactive Auth Expiry Alerts -----------

law budget_conv_exceeded_stops:
  for proj: Bool
  for sched: Bool
  {BudAuth.check_budget_hierarchy(True{}, proj, sched) == BudAuth.BudgetStop{BudAuth.ScopeConversation{}} : BudAuth.BudgetDecision}

law budget_proj_exceeded_stops:
  for sched: Bool
  {BudAuth.check_budget_hierarchy(False{}, True{}, sched) == BudAuth.BudgetStop{BudAuth.ScopeProject{}} : BudAuth.BudgetDecision}

law budget_sched_exceeded_stops:
  {BudAuth.check_budget_hierarchy(False{}, False{}, True{}) == BudAuth.BudgetStop{BudAuth.ScopeSchedule{}} : BudAuth.BudgetDecision}

law budget_all_ok_allows:
  {BudAuth.check_budget_hierarchy(False{}, False{}, False{}) == BudAuth.BudgetAllow{} : BudAuth.BudgetDecision}

law budget_any_exceeded_never_allows:
  for c: Bool
  for p: Bool
  for s: Bool
  {Bool.and(Bool.or(c, Bool.or(p, s)), BudAuth.is_budget_allowed(BudAuth.check_budget_hierarchy(c, p, s))) == False{} : Bool}

law budget_unconfigured_scope_never_exceeds:
  for used: Nat
  for limit: Nat
  {BudAuth.scope_exceeded(False{}, used, limit) == False{} : Bool}

law budget_remaining_zero_at_limit:
  for n: Nat
  {BudAuth.remaining_usd(n, n) == 0n : Nat}

law budget_remaining_tightens_with_spend:
  for limit: Nat
  for used: Nat
  {BudAuth.nat_le(BudAuth.remaining_usd(limit, 1n+used), BudAuth.remaining_usd(limit, used)) == True{} : Bool}

law budget_effective_never_exceeds_scope:
  for scope_rem: Nat
  for agent_limit: Nat
  for spent: Nat
  {BudAuth.nat_le(BudAuth.effective_turn_budget(scope_rem, agent_limit, spent), scope_rem) == True{} : Bool}

law budget_effective_tightens_on_retry:
  for scope_rem: Nat
  for agent_limit: Nat
  for spent: Nat
  {BudAuth.nat_le(BudAuth.effective_turn_budget(scope_rem, agent_limit, 1n+spent), BudAuth.effective_turn_budget(scope_rem, agent_limit, spent)) == True{} : Bool}

law auth_non_auth_never_alerts:
  for fb: Bool
  for alerted: Bool
  for cd: Bool
  {BudAuth.auth_alert_action(False{}, fb, alerted, cd) == BudAuth.AuthNone{} : BudAuth.AuthAlertAction}

law auth_with_fallback_never_alerts:
  for alerted: Bool
  for cd: Bool
  {BudAuth.auth_alert_action(True{}, True{}, alerted, cd) == BudAuth.AuthNone{} : BudAuth.AuthAlertAction}

law auth_dedup_suppresses_within_cooldown:
  {BudAuth.auth_alert_action(True{}, False{}, True{}, True{}) == BudAuth.AuthSuppress{} : BudAuth.AuthAlertAction}

law auth_first_failure_alerts:
  for cd: Bool
  {BudAuth.auth_alert_action(True{}, False{}, False{}, cd) == BudAuth.AuthAlert{} : BudAuth.AuthAlertAction}

law auth_cleared_on_turn_success:
  for was: Bool
  {BudAuth.auth_state_after(was, BudAuth.TurnSucceeded{}) == False{} : Bool}

law auth_cleared_on_sign_in:
  for was: Bool
  {BudAuth.auth_state_after(was, BudAuth.SignedIn{}) == False{} : Bool}

law auth_never_blind_retries_same_account:
  for said: Bool
  for cont: Bool
  for r: Nat
  for rl: Nat
  for sw: Nat
  for sl: Nat
  for fb: Bool
  {Orch.is_retry(Orch.recovery_step(Orch.KAuth{}, False{}, said, cont, r, rl, sw, sl, fb)) == False{} : Bool}

# --- 18. Search Modal Quick-Switch Thread Classification --------------------

law search_waiting_always_needs_reply:
  for confirm: Bool
  for running: Bool
  for asking: Bool
  for blocked: Bool
  for handoff: Bool
  for handed_back: Bool
  for unseen: Bool
  for last_reply: Focus.LastReplyState
  {Focus.search_thread_section(True{}, confirm, running, asking, blocked, handoff, handed_back, unseen, last_reply) == Focus.SecNeedsReply{} : Focus.SearchSection}

law search_confirm_always_needs_reply:
  for running: Bool
  for asking: Bool
  for blocked: Bool
  for handoff: Bool
  for handed_back: Bool
  for unseen: Bool
  for last_reply: Focus.LastReplyState
  {Focus.search_thread_section(False{}, True{}, running, asking, blocked, handoff, handed_back, unseen, last_reply) == Focus.SecNeedsReply{} : Focus.SearchSection}

law search_running_without_decision_is_in_progress:
  for asking: Bool
  for blocked: Bool
  for handoff: Bool
  for handed_back: Bool
  for unseen: Bool
  for last_reply: Focus.LastReplyState
  {Focus.search_thread_section(False{}, False{}, True{}, asking, blocked, handoff, handed_back, unseen, last_reply) == Focus.SecRunning{} : Focus.SearchSection}

law search_idle_asking_needs_reply:
  for blocked: Bool
  for handoff: Bool
  for handed_back: Bool
  for unseen: Bool
  for last_reply: Focus.LastReplyState
  {Focus.search_thread_section(False{}, False{}, False{}, True{}, blocked, handoff, handed_back, unseen, last_reply) == Focus.SecNeedsReply{} : Focus.SearchSection}

law search_idle_blocked_needs_reply:
  for handoff: Bool
  for handed_back: Bool
  for unseen: Bool
  for last_reply: Focus.LastReplyState
  {Focus.search_thread_section(False{}, False{}, False{}, False{}, True{}, handoff, handed_back, unseen, last_reply) == Focus.SecNeedsReply{} : Focus.SearchSection}

law search_idle_handoff_needs_reply:
  for handed_back: Bool
  for unseen: Bool
  for last_reply: Focus.LastReplyState
  {Focus.search_thread_section(False{}, False{}, False{}, False{}, False{}, True{}, handed_back, unseen, last_reply) == Focus.SecNeedsReply{} : Focus.SearchSection}

law search_idle_handed_back_needs_reply:
  for unseen: Bool
  for last_reply: Focus.LastReplyState
  {Focus.search_thread_section(False{}, False{}, False{}, False{}, False{}, False{}, True{}, unseen, last_reply) == Focus.SecNeedsReply{} : Focus.SearchSection}

law search_unseen_done_is_unread:
  {Focus.search_thread_section(False{}, False{}, False{}, False{}, False{}, False{}, False{}, True{}, Focus.LastDone{}) == Focus.SecUnread{} : Focus.SearchSection}

law search_unseen_error_is_unread:
  {Focus.search_thread_section(False{}, False{}, False{}, False{}, False{}, False{}, False{}, True{}, Focus.LastError{}) == Focus.SecUnread{} : Focus.SearchSection}

law search_seen_idle_without_need_is_none:
  for last_reply: Focus.LastReplyState
  {Focus.search_thread_section(False{}, False{}, False{}, False{}, False{}, False{}, False{}, False{}, last_reply) == Focus.SecNone{} : Focus.SearchSection}

law search_aborted_idle_without_need_is_none:
  for unseen: Bool
  {Focus.search_thread_section(False{}, False{}, False{}, False{}, False{}, False{}, False{}, unseen, Focus.LastAborted{}) == Focus.SecNone{} : Focus.SearchSection}

law search_empty_idle_without_need_is_none:
  for unseen: Bool
  {Focus.search_thread_section(False{}, False{}, False{}, False{}, False{}, False{}, False{}, unseen, Focus.LastNone{}) == Focus.SecNone{} : Focus.SearchSection}

law search_running_section_comes_first:
  {Focus.search_section_rank(Focus.SecRunning{}) == 0n : Nat}

law search_needs_reply_section_comes_second:
  {Focus.search_section_rank(Focus.SecNeedsReply{}) == 1n : Nat}

law search_unread_section_comes_third:
  {Focus.search_section_rank(Focus.SecUnread{}) == 2n : Nat}

law search_running_precedes_needs_reply_and_unread:
  {Bool.and(Focus.search_section_before(Focus.SecRunning{}, Focus.SecNeedsReply{}), Focus.search_section_before(Focus.SecNeedsReply{}, Focus.SecUnread{})) == True{} : Bool}

law search_nothing_precedes_running:
  for s: Focus.SearchSection
  {Focus.search_section_before(s, Focus.SecRunning{}) == False{} : Bool}

law search_none_precedes_nothing:
  for s: Focus.SearchSection
  {Focus.search_section_before(Focus.SecNone{}, s) == False{} : Bool}

law search_section_before_irreflexive:
  for s: Focus.SearchSection
  {Focus.search_section_before(s, s) == False{} : Bool}

# --- 19. Pure File-Reading Shell Command Auto-Allow -------------------------

law read_only_cmd_never_allows_outside_sandbox:
  for net: Bool
  for posix: Bool
  for ro: Bool
  for sbx: Bool
  for contained: Bool
  {Perm.allow_read_only_command(True{}, net, posix, ro, sbx, contained) == False{} : Bool}

law read_only_cmd_never_allows_network:
  for outside: Bool
  for posix: Bool
  for ro: Bool
  for sbx: Bool
  for contained: Bool
  {Perm.allow_read_only_command(outside, True{}, posix, ro, sbx, contained) == False{} : Bool}

law read_only_cmd_never_allows_non_posix_or_windows:
  for outside: Bool
  for net: Bool
  for ro: Bool
  for sbx: Bool
  for contained: Bool
  {Perm.allow_read_only_command(outside, net, False{}, ro, sbx, contained) == False{} : Bool}

law read_only_cmd_never_allows_non_readonly:
  for outside: Bool
  for net: Bool
  for posix: Bool
  for sbx: Bool
  for contained: Bool
  {Perm.allow_read_only_command(outside, net, posix, False{}, sbx, contained) == False{} : Bool}

law read_only_cmd_unsandboxed_requires_contained_paths:
  for outside: Bool
  for net: Bool
  for posix: Bool
  for ro: Bool
  {Perm.allow_read_only_command(outside, net, posix, ro, False{}, False{}) == False{} : Bool}

law read_only_cmd_allows_sandboxed_readonly:
  for contained: Bool
  {Perm.allow_read_only_command(False{}, False{}, True{}, True{}, True{}, contained) == True{} : Bool}

law read_only_cmd_allows_unsandboxed_contained_readonly:
  {Perm.allow_read_only_command(False{}, False{}, True{}, True{}, False{}, True{}) == True{} : Bool}

# --- 20. Isolated Side Follow-ups -------------------------------------------

law side_follow_up_always_readonly_and_deny:
  for cp: Perm.Permission
  for mp: Perm.Permission
  {Feat.side_follow_up_settings(cp, mp) == Perm.PermSettings{Perm.ReadOnly{}, Perm.Deny{}} : Perm.PermSettings}

law side_follow_up_always_requires_sandbox:
  for cp: Perm.Permission
  for mp: Perm.Permission
  {Feat.side_follow_up_requires_sandbox(cp, mp) == True{} : Bool}

law side_follow_up_never_visible_in_main:
  {Feat.side_follow_up_visible_in_main(True{}) == False{} : Bool}

law side_follow_up_refused_when_deleted:
  for b: Bool
  for tb: Bool
  for re: Bool
  for ia: Bool
  for id: Bool
  for ip: Bool
  for ht: Bool
  for ac: Bool
  for mp: Bool
  for hq: Bool
  for is_sel: Bool
  for hvq: Bool
  {Feat.side_follow_up_may_start(True{}, b, tb, re, ia, id, ip, ht, ac, mp, hq, is_sel, hvq) == False{} : Bool}

law side_follow_up_refused_when_budget_exceeded:
  for tb: Bool
  for re: Bool
  for ia: Bool
  for id: Bool
  for ip: Bool
  for ht: Bool
  for ac: Bool
  for mp: Bool
  for hq: Bool
  for is_sel: Bool
  for hvq: Bool
  {Feat.side_follow_up_may_start(False{}, True{}, tb, re, ia, id, ip, ht, ac, mp, hq, is_sel, hvq) == False{} : Bool}

law side_follow_up_refused_when_thread_busy:
  for re: Bool
  for ia: Bool
  for id: Bool
  for ip: Bool
  for ht: Bool
  for ac: Bool
  for mp: Bool
  for hq: Bool
  for is_sel: Bool
  for hvq: Bool
  {Feat.side_follow_up_may_start(False{}, False{}, True{}, re, ia, id, ip, ht, ac, mp, hq, is_sel, hvq) == False{} : Bool}

law side_follow_up_refused_when_not_done:
  for ip: Bool
  for ht: Bool
  for ac: Bool
  for mp: Bool
  for hq: Bool
  for is_sel: Bool
  for hvq: Bool
  {Feat.side_follow_up_may_start(False{}, False{}, False{}, True{}, True{}, False{}, ip, ht, ac, mp, hq, is_sel, hvq) == False{} : Bool}

law side_follow_up_refused_when_passed:
  for ht: Bool
  for ac: Bool
  for mp: Bool
  for hq: Bool
  for is_sel: Bool
  for hvq: Bool
  {Feat.side_follow_up_may_start(False{}, False{}, False{}, True{}, True{}, True{}, True{}, ht, ac, mp, hq, is_sel, hvq) == False{} : Bool}

law side_follow_up_refused_before_cutoff:
  for mp: Bool
  for hq: Bool
  for is_sel: Bool
  for hvq: Bool
  {Feat.side_follow_up_may_start(False{}, False{}, False{}, True{}, True{}, True{}, False{}, True{}, False{}, mp, hq, is_sel, hvq) == False{} : Bool}

law side_follow_up_selection_requires_valid_quote:
  {Feat.side_follow_up_may_start(False{}, False{}, False{}, True{}, True{}, True{}, False{}, True{}, True{}, True{}, True{}, True{}, False{}) == False{} : Bool}

law side_follow_up_share_excludes_out_of_range:
  for hm: Bool
  {Feat.side_follow_up_share_included(False{}, hm) == False{} : Bool}

law side_follow_up_share_excludes_empty:
  for ir: Bool
  {Feat.side_follow_up_share_included(ir, False{}) == False{} : Bool}

law side_follow_up_media_refuses_other_conv:
  for st: Bool
  for am: Bool
  for ma: Bool
  for ot: Bool
  for pa: Bool
  {Feat.side_follow_up_media_allowed(False{}, st, am, ma, ot, pa) == False{} : Bool}

law side_follow_up_media_refuses_other_thread:
  for sc: Bool
  for am: Bool
  for ma: Bool
  for ot: Bool
  for pa: Bool
  {Feat.side_follow_up_media_allowed(sc, False{}, am, ma, ot, pa) == False{} : Bool}

law side_follow_up_media_refuses_user_msg:
  for sc: Bool
  for st: Bool
  for ma: Bool
  for ot: Bool
  for pa: Bool
  {Feat.side_follow_up_media_allowed(sc, st, False{}, ma, ot, pa) == False{} : Bool}

law side_follow_up_media_refuses_main_attachments:
  for sc: Bool
  for st: Bool
  for am: Bool
  for ot: Bool
  for pa: Bool
  {Feat.side_follow_up_media_allowed(sc, st, am, True{}, ot, pa) == False{} : Bool}

law side_follow_up_media_refuses_other_thread_dir:
  for sc: Bool
  for st: Bool
  for am: Bool
  for ma: Bool
  for pa: Bool
  {Feat.side_follow_up_media_allowed(sc, st, am, ma, True{}, pa) == False{} : Bool}

law side_follow_up_media_refuses_disallowed_path:
  for sc: Bool
  for st: Bool
  for am: Bool
  for ma: Bool
  for ot: Bool
  {Feat.side_follow_up_media_allowed(sc, st, am, ma, ot, False{}) == False{} : Bool}

law side_follow_up_media_allows_valid:
  {Feat.side_follow_up_media_allowed(True{}, True{}, True{}, False{}, False{}, True{}) == True{} : Bool}

law side_follow_up_steps_never_in_main_chat:
  for sa: Bool
  for tr: Bool
  for fr: Bool
  {Feat.side_follow_up_steps_allowed(False{}, sa, tr, fr) == False{} : Bool}

law side_follow_up_steps_refuses_other_author:
  for sf: Bool
  for tr: Bool
  for fr: Bool
  {Feat.side_follow_up_steps_allowed(sf, False{}, tr, fr) == False{} : Bool}

law side_follow_up_steps_refuses_non_target_msg:
  for sf: Bool
  for sa: Bool
  for fr: Bool
  {Feat.side_follow_up_steps_allowed(sf, sa, False{}, fr) == False{} : Bool}

law side_follow_up_steps_refuses_resumed_session:
  for sf: Bool
  for sa: Bool
  for tr: Bool
  {Feat.side_follow_up_steps_allowed(sf, sa, tr, False{}) == False{} : Bool}

law side_follow_up_steps_allows_fresh_same_author_target:
  {Feat.side_follow_up_steps_allowed(True{}, True{}, True{}, True{}) == True{} : Bool}

# --- 21. CLI Installer npm Script Policy & Endpoint Context Window -----------

law npm_cli_never_allows_unlisted_scripts:
  for has_allow: Bool
  {Sec.npm_script_runs_for(Sec.npm_install_script_policy(has_allow), False{}) == False{} : Bool}

law npm_cli_without_allowlist_ignores_all_scripts:
  for listed: Bool
  {Sec.npm_script_runs_for(Sec.npm_install_script_policy(False{}), listed) == False{} : Bool}

law npm_cli_with_allowlist_runs_listed_script:
  {Sec.npm_script_runs_for(Sec.npm_install_script_policy(True{}), True{}) == True{} : Bool}

law installer_strips_npm_script_and_prefix_overrides:
  {Sec.installer_env_keeps(Sec.InstallerNpmScriptOrPrefixOverride{}) == False{} : Bool}

law installer_strips_nesting:
  {Sec.installer_env_keeps(Sec.InstallerNesting{}) == False{} : Bool}

law installer_strips_npm_lifecycle:
  {Sec.installer_env_keeps(Sec.InstallerNpmLifecycle{}) == False{} : Bool}

law copilot_endpoint_clears_inherited_byok_vars:
  {Sec.copilot_endpoint_keeps_inherited(Sec.CopilotByokSetByRun{}) == False{} : Bool}

law copilot_endpoint_clears_other_byok_vars:
  {Sec.copilot_endpoint_keeps_inherited(Sec.CopilotByokOther{}) == False{} : Bool}

law cline_agent_run_never_trusts_workspace:
  {Sec.cline_trust_workspace_allowed(Sec.ClineAgentRun{}) == False{} : Bool}

law cline_catalog_probe_never_trusts_workspace:
  {Sec.cline_trust_workspace_allowed(Sec.ClineCatalogProbe{}) == False{} : Bool}

law cline_native_config_probe_allows_trust_workspace:
  {Sec.cline_trust_workspace_allowed(Sec.ClineNativeConfigProbe{}) == True{} : Bool}

law endpoint_context_warning_shown_when_ignored_on_endpoint:
  {Sec.endpoint_context_warning_shown(True{}, True{}) == True{} : Bool}

law endpoint_context_warning_silent_when_supported:
  for ep: Bool
  {Sec.endpoint_context_warning_shown(False{}, ep) == False{} : Bool}

law endpoint_context_warning_silent_for_non_endpoint:
  for ign: Bool
  {Sec.endpoint_context_warning_shown(ign, False{}) == False{} : Bool}

# --- 22. Curated Tool Recommendations, On-Demand Auto-Attach & No Auto-Upgrade ---

law rec_unknown_never_proposed:
  for applied: Bool
  for disabled: Bool
  {Feat.rec_can_propose(False{}, applied, disabled) == False{} : Bool}

law rec_applied_never_proposed:
  for in_cat: Bool
  for disabled: Bool
  {Feat.rec_can_propose(in_cat, True{}, disabled) == False{} : Bool}

law rec_disabled_never_proposed:
  for in_cat: Bool
  for applied: Bool
  {Feat.rec_can_propose(in_cat, applied, True{}) == False{} : Bool}

law rec_disabled_never_applied_by_plan:
  for in_cat: Bool
  for on_plan: Bool
  for user_sel: Bool
  for auto_c: Bool
  {Feat.rec_can_apply_on_plan(in_cat, on_plan, True{}, user_sel, auto_c) == False{} : Bool}

law rec_wait_for_confirm_requires_user_selection:
  for in_cat: Bool
  for on_plan: Bool
  for disabled: Bool
  {Feat.rec_can_apply_on_plan(in_cat, on_plan, disabled, False{}, False{}) == False{} : Bool}

law rec_autoconfirm_applies_valid_plan_recommendations:
  for user_sel: Bool
  {Feat.rec_can_apply_on_plan(True{}, True{}, False{}, user_sel, True{}) == True{} : Bool}

law rec_unknown_never_applied_by_plan:
  for on_plan: Bool
  for disabled: Bool
  for user_sel: Bool
  for auto_c: Bool
  {Feat.rec_can_apply_on_plan(False{}, on_plan, disabled, user_sel, auto_c) == False{} : Bool}

law rec_off_plan_never_applied_by_plan:
  for in_cat: Bool
  for disabled: Bool
  for user_sel: Bool
  for auto_c: Bool
  {Feat.rec_can_apply_on_plan(in_cat, False{}, disabled, user_sel, auto_c) == False{} : Bool}

law rec_autoconfirm_auto_applies_recommended_tools:
  {Feat.rec_should_auto_apply_on_plan(True{}, True{}) == True{} : Bool}

law rec_wait_for_confirm_never_auto_applies:
  for has_recs: Bool
  {Feat.rec_should_auto_apply_on_plan(False{}, has_recs) == False{} : Bool}

law rec_autoconfirm_chat_always_auto_proceeds:
  {Feat.rec_can_auto_proceed_plan(True{}, False{}) == True{} : Bool}

law rec_schedule_never_auto_proceeds:
  for auto_c: Bool
  {Feat.rec_can_auto_proceed_plan(auto_c, True{}) == False{} : Bool}

law rec_never_both_await_confirmation_and_auto_apply:
  for auto_c: Bool
  for has_recs: Bool
  {Bool.and(Feat.rec_should_await_confirmation(auto_c), Feat.rec_should_auto_apply_on_plan(auto_c, has_recs)) == False{} : Bool}

law rec_never_both_await_confirmation_and_auto_proceed:
  for auto_c: Bool
  for for_sched: Bool
  {Bool.and(Feat.rec_should_await_confirmation(auto_c), Feat.rec_can_auto_proceed_plan(auto_c, for_sched)) == False{} : Bool}

law rec_skill_apply_never_overwrites_existing:
  {Feat.rec_may_overwrite_skill(True{}) == False{} : Bool}

law rec_ondemand_requires_library_membership:
  for on_demand: Bool
  for usable: Bool
  {Feat.rec_can_attach_on_demand(False{}, on_demand, usable) == False{} : Bool}

law rec_ondemand_requires_flag:
  for in_lib: Bool
  for usable: Bool
  {Feat.rec_can_attach_on_demand(in_lib, False{}, usable) == False{} : Bool}

law rec_ondemand_requires_usable:
  for in_lib: Bool
  for on_demand: Bool
  {Feat.rec_can_attach_on_demand(in_lib, on_demand, False{}) == False{} : Bool}

law rec_oauth_mcp_never_active_before_signin:
  for unreadable: Bool
  {Feat.rec_can_hand_catalog_mcp(True{}, False{}, unreadable) == False{} : Bool}

law rec_mcp_never_handed_with_unreadable_secrets:
  for is_oauth: Bool
  for signed_in: Bool
  {Feat.rec_can_hand_catalog_mcp(is_oauth, signed_in, True{}) == False{} : Bool}

law rec_skill_edit_requires_registered:
  for dir_ok: Bool
  for file_ok: Bool
  for valid: Bool
  {Feat.rec_can_edit_library_skill(False{}, dir_ok, file_ok, valid) == False{} : Bool}

law rec_skill_edit_refuses_symlink_dir:
  for reg: Bool
  for file_ok: Bool
  for valid: Bool
  {Feat.rec_can_edit_library_skill(reg, False{}, file_ok, valid) == False{} : Bool}

law rec_skill_edit_refuses_symlink_file:
  for reg: Bool
  for dir_ok: Bool
  for valid: Bool
  {Feat.rec_can_edit_library_skill(reg, dir_ok, False{}, valid) == False{} : Bool}

law rec_skill_edit_requires_valid_content:
  for reg: Bool
  for dir_ok: Bool
  for file_ok: Bool
  {Feat.rec_can_edit_library_skill(reg, dir_ok, file_ok, False{}) == False{} : Bool}

law rec_cli_never_auto_installed:
  for is_cli: Bool
  {Feat.rec_can_auto_install_cli(is_cli) == False{} : Bool}

law rec_script_requires_catalog:
  for has_tpl: Bool
  for user_ok: Bool
  for dir_ok: Bool
  for exists: Bool
  for hosts_empty: Bool
  {Feat.rec_can_materialize_script(False{}, has_tpl, user_ok, dir_ok, exists, hosts_empty) == False{} : Bool}

law rec_script_requires_template:
  for in_cat: Bool
  for user_ok: Bool
  for dir_ok: Bool
  for exists: Bool
  for hosts_empty: Bool
  {Feat.rec_can_materialize_script(in_cat, False{}, user_ok, dir_ok, exists, hosts_empty) == False{} : Bool}

law rec_script_requires_user_confirmation:
  for in_cat: Bool
  for has_tpl: Bool
  for dir_ok: Bool
  for exists: Bool
  for hosts_empty: Bool
  {Feat.rec_can_materialize_script(in_cat, has_tpl, False{}, dir_ok, exists, hosts_empty) == False{} : Bool}

law rec_script_refuses_symlink_dir:
  for in_cat: Bool
  for has_tpl: Bool
  for user_ok: Bool
  for exists: Bool
  for hosts_empty: Bool
  {Feat.rec_can_materialize_script(in_cat, has_tpl, user_ok, False{}, exists, hosts_empty) == False{} : Bool}

law rec_script_never_overwrites_existing:
  for in_cat: Bool
  for has_tpl: Bool
  for user_ok: Bool
  for dir_ok: Bool
  for hosts_empty: Bool
  {Feat.rec_can_materialize_script(in_cat, has_tpl, user_ok, dir_ok, True{}, hosts_empty) == False{} : Bool}

law rec_script_requires_no_network_hosts:
  for in_cat: Bool
  for has_tpl: Bool
  for user_ok: Bool
  for dir_ok: Bool
  for exists: Bool
  {Feat.rec_can_materialize_script(in_cat, has_tpl, user_ok, dir_ok, exists, False{}) == False{} : Bool}

law rec_cli_install_requires_catalog:
  for is_cli: Bool
  for has_recipe: Bool
  for user_clicked: Bool
  for disabled: Bool
  {Feat.rec_can_install_cli(False{}, is_cli, has_recipe, user_clicked, disabled) == False{} : Bool}

law rec_cli_install_requires_cli_kind:
  for in_cat: Bool
  for has_recipe: Bool
  for user_clicked: Bool
  for disabled: Bool
  {Feat.rec_can_install_cli(in_cat, False{}, has_recipe, user_clicked, disabled) == False{} : Bool}

law rec_cli_install_requires_recipe:
  for in_cat: Bool
  for is_cli: Bool
  for user_clicked: Bool
  for disabled: Bool
  {Feat.rec_can_install_cli(in_cat, is_cli, False{}, user_clicked, disabled) == False{} : Bool}

law rec_cli_install_requires_user_click:
  for in_cat: Bool
  for is_cli: Bool
  for has_recipe: Bool
  for disabled: Bool
  {Feat.rec_can_install_cli(in_cat, is_cli, has_recipe, False{}, disabled) == False{} : Bool}

law rec_cli_install_refuses_disabled:
  for in_cat: Bool
  for is_cli: Bool
  for has_recipe: Bool
  for user_clicked: Bool
  {Feat.rec_can_install_cli(in_cat, is_cli, has_recipe, user_clicked, True{}) == False{} : Bool}

law rec_cli_remove_requires_catalog:
  for is_cli: Bool
  for relay_managed: Bool
  for user_clicked: Bool
  {Feat.rec_can_remove_cli(False{}, is_cli, relay_managed, user_clicked) == False{} : Bool}

law rec_cli_remove_requires_cli_kind:
  for in_cat: Bool
  for relay_managed: Bool
  for user_clicked: Bool
  {Feat.rec_can_remove_cli(in_cat, False{}, relay_managed, user_clicked) == False{} : Bool}

law rec_cli_remove_requires_relay_managed:
  for in_cat: Bool
  for is_cli: Bool
  for user_clicked: Bool
  {Feat.rec_can_remove_cli(in_cat, is_cli, False{}, user_clicked) == False{} : Bool}

law rec_cli_remove_requires_user_click:
  for in_cat: Bool
  for is_cli: Bool
  for relay_managed: Bool
  {Feat.rec_can_remove_cli(in_cat, is_cli, relay_managed, False{}) == False{} : Bool}

# Saving a clarified project brief when execution tasks already exist NEVER starts a fresh initial
# task plan (it reviews & adjusts existing tasks, or saves only when follow-up is unchecked), and
# saving before the user has answered the lead member NEVER triggers planning or adjustment review.
law brief_save_with_tasks_never_plans:
  for f: Bool
  for a: Bool
  {Proj.is_brief_save_plan(Proj.brief_save_action(True{}, f, a)) == False{} : Bool}

law brief_save_without_followup_is_none:
  for t: Bool
  for a: Bool
  {Proj.brief_save_action(t, False{}, a) == Proj.BriefSaveNone{} : Proj.BriefSaveAction}

law brief_save_unanswered_is_none:
  for t: Bool
  for f: Bool
  {Proj.brief_save_action(t, f, False{}) == Proj.BriefSaveNone{} : Proj.BriefSaveAction}

law brief_save_with_tasks_and_followup_adjusts:
  {Proj.brief_save_action(True{}, True{}, True{}) == Proj.BriefSaveAdjust{} : Proj.BriefSaveAction}

law brief_save_without_tasks_and_followup_plans:
  {Proj.brief_save_action(False{}, True{}, True{}) == Proj.BriefSavePlan{} : Proj.BriefSaveAction}

# Switching the global lead member NEVER overwrites a manually pinned discovery member, a
# multi-member team, or a non-discovery conversation.
law pinned_discovery_member_never_tracks_lead:
  for d: Bool
  for s: Bool
  for l: Bool
  {Proj.discovery_lead_tracks(d, s, Proj.LeadFollowPinned{}, l) == False{} : Bool}

law non_discovery_chat_never_tracks_lead:
  for s: Bool
  for m: Proj.LeadFollowMode
  for l: Bool
  {Proj.discovery_lead_tracks(False{}, s, m, l) == False{} : Bool}

law multi_member_discovery_never_tracks_lead:
  for d: Bool
  for m: Proj.LeadFollowMode
  for l: Bool
  {Proj.discovery_lead_tracks(d, False{}, m, l) == False{} : Bool}

# --- Unattended Safety & Governance Gates (Budget, Schedule Brakes, Approvals/Full) ---

# 1. Autonomous runs with no configured scope enforce the default autonomous fallback budget.
law budget_autonomous_unconfigured_enforces_fallback:
  for ce: Bool
  for pe: Bool
  for se: Bool
  for fs: BudAuth.BudgetScope
  {BudAuth.is_budget_allowed(BudAuth.check_budget_with_fallback(False{}, ce, False{}, pe, False{}, se, True{}, fs, True{})) == False{} : Bool}

# `newChat` schedules ALWAYS enforce the source conversation's budget (never `includeConv: false`).
law budget_new_chat_source_conv_exceeded_stops:
  for p: Bool
  for s: Bool
  {BudAuth.new_chat_budget_decision(True{}, p, s) == BudAuth.BudgetStop{BudAuth.ScopeConversation{}} : BudAuth.BudgetDecision}

# 2. Scheduled/automated messages NEVER resume a handed-back conversation.
law scheduled_message_waits_after_hand_back:
  {Orch.may_start_while(Perm.OriginScheduled{}, True{}) == False{} : Bool}

# Unified pre-dispatch schedule brake blocks ALL modes (in-chat, newChat, commandOnly).
law schedule_brake_stop_blocks_all_modes:
  for m: Auto.ScheduleMode
  for p: Bool
  for h: Bool
  for b: Bool
  {Auto.schedule_brake_allows(m, False{}, p, True{}, h, False{}, b) == False{} : Bool}

law schedule_brake_outdated_blocks_all_modes:
  for m: Auto.ScheduleMode
  for p: Bool
  for st: Bool
  for h: Bool
  for u: Bool
  for b: Bool
  {Auto.schedule_brake_allows(m, True{}, p, st, h, u, b) == False{} : Bool}

law schedule_brake_pause_blocks_all_modes:
  for m: Auto.ScheduleMode
  for st: Bool
  for h: Bool
  for u: Bool
  for b: Bool
  {Auto.schedule_brake_allows(m, False{}, True{}, st, h, u, b) == False{} : Bool}

law schedule_brake_handback_blocks_auto_all_modes:
  for m: Auto.ScheduleMode
  for p: Bool
  for st: Bool
  for b: Bool
  {Auto.schedule_brake_allows(m, False{}, p, st, True{}, False{}, b) == False{} : Bool}

law schedule_brake_budget_blocks_all_modes:
  for m: Auto.ScheduleMode
  for p: Bool
  for st: Bool
  for h: Bool
  for u: Bool
  {Auto.schedule_brake_allows(m, False{}, p, st, h, u, True{}) == False{} : Bool}

# 3. Unattended runs NEVER auto-approve via Approve-for-me, NEVER run unsandboxed Full access,
# and NEVER execute gateway `act` calls directly without approval.
law unattended_never_auto_approves:
  for p: Bool
  for g: Bool
  for o: Bool
  for r: Bool
  {Perm.approval_review_gate(Perm.ApprovalReq{p, g, o, True{}, r}) == Perm.RefuseUnattended{} : Perm.ApprovalOutcome}

law unattended_turn_never_full:
  for p: Perm.Permission
  for e: Bool
  {Perm.perm_eq(Perm.unattended_turn_permission(p, True{}, e), Perm.Full{}) == False{} : Bool}

law unattended_turn_respects_folder_edit_refusal:
  {Perm.unattended_turn_permission(Perm.Full{}, True{}, False{}) == Perm.ReadOnly{} : Perm.Permission}

law unattended_gateway_act_never_runs_directly:
  for p: Perm.Permission
  for a: Bool
  {Perm.is_gateway_run(Perm.gateway_decision(Perm.GwAct{}, p, a, True{})) == False{} : Bool}

# Unattended turn hooks, end-of-run team checks, and share pre-checks NEVER run unsandboxed.
law unattended_checks_and_hooks_never_unsandboxed:
  for p: Perm.Permission
  for e: Bool
  {Perm.check_runs_unsandboxed(p, True{}, e) == False{} : Bool}

# Cross-thread project wakes propagate unattended provenance and stamp clamped sender permissions.
law cross_thread_agent_wake_propagates_unattended:
  for n: Bool
  {Proj.wake_propagates_unattended(False{}, True{}, n) == True{} : Bool}

law cross_thread_newer_unattended_cannot_piggyback_user:
  for s: Bool
  {Proj.wake_propagates_unattended(True{}, s, True{}) == True{} : Bool}

law cross_thread_unattended_sender_never_stamps_full:
  for p: Perm.Permission
  for e: Bool
  {Perm.perm_eq(Proj.wake_stamped_permission(p, True{}, e), Perm.Full{}) == False{} : Bool}

# --- 13. Local Ollama Install/Uninstall & Quick-Connect Pipeline ------------

# Single-flight preparation lock: only ONE model preparation (or install/uninstall op) can run at once.
law ollama_prepare_refused_while_preparing:
  for r: Bool
  for v: Bool
  for lim: Bool
  for mem: Bool
  {Oll.ollama_prepare_gate(Oll.OpPreparing{}, r, v, lim, mem) == Oll.PrepRefusedBusy{} : Oll.PrepareGateOutcome}

law ollama_prepare_refused_while_installing:
  for r: Bool
  for v: Bool
  for lim: Bool
  for mem: Bool
  {Oll.ollama_prepare_gate(Oll.OpInstalling{}, r, v, lim, mem) == Oll.PrepRefusedBusy{} : Oll.PrepareGateOutcome}

law ollama_prepare_refused_while_uninstalling:
  for r: Bool
  for v: Bool
  for lim: Bool
  for mem: Bool
  {Oll.ollama_prepare_gate(Oll.OpUninstalling{}, r, v, lim, mem) == Oll.PrepRefusedBusy{} : Oll.PrepareGateOutcome}

# Pre-flight runtime, validation, limit, and memory sufficiency checks.
law ollama_prepare_requires_runtime:
  for v: Bool
  for lim: Bool
  for mem: Bool
  {Oll.ollama_prepare_gate(Oll.OpIdle{}, False{}, v, lim, mem) == Oll.PrepRefusedNoRuntime{} : Oll.PrepareGateOutcome}

law ollama_prepare_requires_valid_model:
  for lim: Bool
  for mem: Bool
  {Oll.ollama_prepare_gate(Oll.OpIdle{}, True{}, False{}, lim, mem) == Oll.PrepRefusedInvalidModel{} : Oll.PrepareGateOutcome}

law ollama_prepare_respects_model_limit:
  for mem: Bool
  {Oll.ollama_prepare_gate(Oll.OpIdle{}, True{}, True{}, True{}, mem) == Oll.PrepRefusedModelLimit{} : Oll.PrepareGateOutcome}

law ollama_prepare_refuses_insufficient_memory:
  {Oll.ollama_prepare_gate(Oll.OpIdle{}, True{}, True{}, False{}, False{}) == Oll.PrepRefusedInsufficientMemory{} : Oll.PrepareGateOutcome}

law ollama_prepare_allowed_when_all_gates_pass:
  {Oll.ollama_prepare_gate(Oll.OpIdle{}, True{}, True{}, False{}, True{}) == Oll.PrepAllowed{} : Oll.PrepareGateOutcome}

# Post-pull memory check & cancellation gate warm-up.
law ollama_warmup_requires_local_presence:
  for mem: Bool
  for nc: Bool
  {Oll.ollama_may_warmup(False{}, mem, nc) == False{} : Bool}

law ollama_warmup_requires_post_pull_memory:
  for present: Bool
  for nc: Bool
  {Oll.ollama_may_warmup(present, False{}, nc) == False{} : Bool}

law ollama_warmup_requires_not_cancelled:
  for present: Bool
  for mem: Bool
  {Oll.ollama_may_warmup(present, mem, False{}) == False{} : Bool}

# Committing a connected model requires local presence, post-pull memory sufficiency, successful warm-up, and no cancellation.
law ollama_commit_requires_local_presence:
  for mem: Bool
  for warm: Bool
  for nc: Bool
  {Oll.ollama_may_commit_connect(False{}, mem, warm, nc) == False{} : Bool}

law ollama_commit_requires_post_pull_memory:
  for present: Bool
  for warm: Bool
  for nc: Bool
  {Oll.ollama_may_commit_connect(present, False{}, warm, nc) == False{} : Bool}

law ollama_commit_requires_warmup:
  for present: Bool
  for mem: Bool
  for nc: Bool
  {Oll.ollama_may_commit_connect(present, mem, False{}, nc) == False{} : Bool}

law ollama_commit_requires_not_cancelled:
  for present: Bool
  for mem: Bool
  for warm: Bool
  {Oll.ollama_may_commit_connect(present, mem, warm, False{}) == False{} : Bool}

law ollama_commit_succeeds_when_all_pass:
  {Oll.ollama_may_commit_connect(True{}, True{}, True{}, True{}) == True{} : Bool}

# One-click install requires explicit user click, idle state, supported platform, and SHA-256 + probe verification.
law ollama_never_auto_installed:
  for op: Oll.OllamaOp
  for sup: Bool
  {Oll.ollama_install_gate(op, False{}, sup) == Oll.InstallRefusedNotUser{} : Oll.InstallGateOutcome}

law ollama_install_refused_while_preparing:
  for sup: Bool
  {Oll.ollama_install_gate(Oll.OpPreparing{}, True{}, sup) == Oll.InstallRefusedBusy{} : Oll.InstallGateOutcome}

law ollama_install_refused_while_installing:
  for sup: Bool
  {Oll.ollama_install_gate(Oll.OpInstalling{}, True{}, sup) == Oll.InstallRefusedBusy{} : Oll.InstallGateOutcome}

law ollama_install_refused_while_uninstalling:
  for sup: Bool
  {Oll.ollama_install_gate(Oll.OpUninstalling{}, True{}, sup) == Oll.InstallRefusedBusy{} : Oll.InstallGateOutcome}

law ollama_install_requires_sha256:
  for probe: Bool
  for nc: Bool
  {Oll.ollama_may_publish_install(False{}, probe, nc) == False{} : Bool}

law ollama_install_requires_probe:
  for sha: Bool
  for nc: Bool
  {Oll.ollama_may_publish_install(sha, False{}, nc) == False{} : Bool}

law ollama_install_requires_not_cancelled:
  for sha: Bool
  for probe: Bool
  {Oll.ollama_may_publish_install(sha, probe, False{}) == False{} : Bool}

# Uninstall only deletes Harness Relay's own managed copy inside Relay's data dir, never while busy.
law ollama_uninstall_refused_while_busy_installing:
  for m: Bool
  for inside: Bool
  {Oll.ollama_uninstall_gate(Oll.OpInstalling{}, m, inside) == Oll.UninstallRefusedBusy{} : Oll.UninstallGateOutcome}

law ollama_uninstall_refused_while_busy_preparing:
  for m: Bool
  for inside: Bool
  {Oll.ollama_uninstall_gate(Oll.OpPreparing{}, m, inside) == Oll.UninstallRefusedBusy{} : Oll.UninstallGateOutcome}

law ollama_uninstall_refused_while_busy_uninstalling:
  for m: Bool
  for inside: Bool
  {Oll.ollama_uninstall_gate(Oll.OpUninstalling{}, m, inside) == Oll.UninstallRefusedBusy{} : Oll.UninstallGateOutcome}

law ollama_uninstall_never_deletes_system_install:
  for inside: Bool
  {Oll.ollama_uninstall_gate(Oll.OpIdle{}, False{}, inside) == Oll.UninstallRefusedSystem{} : Oll.UninstallGateOutcome}

law ollama_uninstall_never_escapes_relay_data:
  {Oll.ollama_uninstall_gate(Oll.OpIdle{}, True{}, False{}) == Oll.UninstallRefusedOutsideData{} : Oll.UninstallGateOutcome}

law ollama_uninstall_allowed_for_idle_managed_copy:
  {Oll.ollama_uninstall_gate(Oll.OpIdle{}, True{}, True{}) == Oll.UninstallAllowed{} : Oll.UninstallGateOutcome}

# Disconnecting a model is blocked while uninstalling or preparing that same model.
law ollama_disconnect_refused_while_uninstalling:
  for same: Bool
  {Oll.ollama_disconnect_allowed(Oll.OpUninstalling{}, same) == False{} : Bool}

law ollama_disconnect_refused_for_preparing_model:
  {Oll.ollama_disconnect_allowed(Oll.OpPreparing{}, True{}) == False{} : Bool}

law ollama_disconnect_allowed_when_idle:
  for same: Bool
  {Oll.ollama_disconnect_allowed(Oll.OpIdle{}, same) == True{} : Bool}

# --- 13. Model-level role guide priority & composition ----------------------

law role_guide_replace_beats_fallbacks:
  for ep: Bool
  for api: Bool
  for cli: Bool
  {RG.resolve_guide(RG.MatchReplace{}, ep, api, cli) == RG.ResReplace{} : RG.ResolvedGuide}

law role_guide_extend_beats_fallbacks:
  for ep: Bool
  for api: Bool
  for cli: Bool
  {RG.resolve_guide(RG.MatchExtend{}, ep, api, cli) == RG.ResExtend{} : RG.ResolvedGuide}

law role_guide_hosted_extend_isolated_on_endpoint:
  for api: Bool
  for cli: Bool
  {RG.resolve_guide(RG.MatchHostedExtend{}, True{}, api, cli) == RG.ResOpenFallback{} : RG.ResolvedGuide}

law role_guide_hosted_family_isolated_on_endpoint:
  for api: Bool
  for cli: Bool
  {RG.resolve_guide(RG.MatchHostedFamily{}, True{}, api, cli) == RG.ResOpenFallback{} : RG.ResolvedGuide}

law role_guide_hosted_extend_active_off_endpoint:
  for api: Bool
  for cli: Bool
  {RG.resolve_guide(RG.MatchHostedExtend{}, False{}, api, cli) == RG.ResExtend{} : RG.ResolvedGuide}

law role_guide_unknown_on_endpoint_is_open_fallback:
  for api: Bool
  for cli: Bool
  {RG.resolve_guide(RG.MatchNone{}, True{}, api, cli) == RG.ResOpenFallback{} : RG.ResolvedGuide}

law role_guide_unknown_without_fallbacks_is_none:
  {RG.resolve_guide(RG.MatchNone{}, False{}, False{}, False{}) == RG.ResNone{} : RG.ResolvedGuide}

law role_guide_replace_never_emits_open_fallback:
  {RG.emits_open_fallback(RG.ResReplace{}) == False{} : Bool}

law role_guide_replace_never_emits_parent_family:
  {RG.emits_parent_family(RG.ResReplace{}) == False{} : Bool}

law role_guide_replace_emits_standalone:
  {RG.emits_standalone(RG.ResReplace{}) == True{} : Bool}

law role_guide_only_replace_or_extend_is_specific:
  for r: RG.ResolvedGuide
  {RG.is_specific_model_guide(r) == Bool.or(RG.emits_standalone(r), RG.emits_model_delta(r)) : Bool}

law role_guide_extend_always_emits_parent_and_delta:
  {Bool.and(RG.emits_parent_family(RG.ResExtend{}), RG.emits_model_delta(RG.ResExtend{})) == True{} : Bool}

law role_guide_read_only_never_allows_edits:
  for r: RG.ResolvedGuide
  {RG.guide_allows_edits(RG.PermReadOnly{}, r) == False{} : Bool}

law role_guide_relay_rules_always_win:
  for other: RG.GuideLayer
  {RG.winning_layer(RG.LayerRelayRules{}, other) == RG.LayerRelayRules{} : RG.GuideLayer}

law role_guide_relay_rules_always_win_right:
  for other: RG.GuideLayer
  {RG.winning_layer(other, RG.LayerRelayRules{}) == RG.LayerRelayRules{} : RG.GuideLayer}

law role_guide_model_layer_beats_family_layer:
  {RG.winning_layer(RG.LayerModelGuide{}, RG.LayerFamilyGuide{}) == RG.LayerModelGuide{} : RG.GuideLayer}

law role_guide_model_layer_beats_family_layer_right:
  {RG.winning_layer(RG.LayerFamilyGuide{}, RG.LayerModelGuide{}) == RG.LayerModelGuide{} : RG.GuideLayer}

law role_guide_family_layer_beats_none:
  {RG.winning_layer(RG.LayerFamilyGuide{}, RG.LayerNone{}) == RG.LayerFamilyGuide{} : RG.GuideLayer}

law role_guide_layer_ranks_strictly_ordered:
  {Bool.and(Nat.is_lt(RG.layer_rank(RG.LayerNone{}), RG.layer_rank(RG.LayerFamilyGuide{})), Bool.and(Nat.is_lt(RG.layer_rank(RG.LayerFamilyGuide{}), RG.layer_rank(RG.LayerModelGuide{})), Nat.is_lt(RG.layer_rank(RG.LayerModelGuide{}), RG.layer_rank(RG.LayerRelayRules{})))) == True{} : Bool}

# --- 14. Autonomous/Unattended Unification, Non-Replaceable Safety Net, Forced Read-Only & Operational Gates ---

# Autonomous safety net is NEVER replaced or bypassed by configuring larger explicit caps.
law budget_autonomous_safety_net_never_replaced_by_explicit:
  for cc: Bool
  for ce: Bool
  for pc: Bool
  for pe: Bool
  for sc: Bool
  for se: Bool
  for fs: BudAuth.BudgetScope
  {BudAuth.is_budget_allowed(BudAuth.check_budget_with_fallback(cc, ce, pc, pe, sc, se, True{}, fs, True{})) == False{} : Bool}

# Unmetered turns (e.g. custom endpoint / local Ollama reporting neither USD nor tokens) still fail closed.
law budget_unmetered_turns_stops_without_cost_or_tokens:
  {BudAuth.scope_exceeded_metrics(True{}, False{}, False{}, True{}) == True{} : Bool}

# Turn-level forced read-only ALWAYS enforces ReadOnly even on Full conversations after member caps are cleared.
law forced_read_only_always_read_only:
  for p: Perm.Permission
  for u: Bool
  for e: Bool
  {Perm.effective_turn_permission(p, u, e, True{}) == Perm.ReadOnly{} : Perm.Permission}

# Conversation always-allow rules NEVER auto-approve during unattended, forced read-only, or outside-sandbox turns.
law unattended_always_allow_never_applies:
  for fr: Bool
  for os: Bool
  for cp: Perm.Permission
  for mp: Perm.MemberPerm
  {Perm.allow_rule_applies(True{}, fr, os, cp, mp) == False{} : Bool}

law forced_read_only_always_allow_never_applies:
  for u: Bool
  for os: Bool
  for cp: Perm.Permission
  for mp: Perm.MemberPerm
  {Perm.allow_rule_applies(u, True{}, os, cp, mp) == False{} : Bool}

law outside_sandbox_always_allow_never_applies:
  for u: Bool
  for fr: Bool
  for cp: Perm.Permission
  for mp: Perm.MemberPerm
  {Perm.allow_rule_applies(u, fr, True{}, cp, mp) == False{} : Bool}

# On-demand plain-language explanation only runs for attended pending requests with details.
law explain_approval_never_unattended:
  for p: Bool
  for d: Bool
  {Perm.may_explain_approval(p, True{}, d) == False{} : Bool}

law explain_approval_requires_pending:
  for u: Bool
  for d: Bool
  {Perm.may_explain_approval(False{}, u, d) == False{} : Bool}

# Blocked-folder grants never widen project folders, unsafe folders, unattended turns, or non-edit permissions.
law blocked_folder_grant_requires_edit:
  for os: Bool
  for u: Bool
  for fr: Bool
  for pf: Bool
  for fs: Bool
  for ul: Bool
  {Perm.may_grant_blocked_folder(os, Perm.ReadOnly{}, u, fr, pf, fs, ul) == False{} : Bool}

law blocked_folder_grant_never_full:
  for os: Bool
  for u: Bool
  for fr: Bool
  for pf: Bool
  for fs: Bool
  for ul: Bool
  {Perm.may_grant_blocked_folder(os, Perm.Full{}, u, fr, pf, fs, ul) == False{} : Bool}

law blocked_folder_grant_requires_outside_sandbox:
  for p: Perm.Permission
  for u: Bool
  for fr: Bool
  for pf: Bool
  for fs: Bool
  for ul: Bool
  {Perm.may_grant_blocked_folder(False{}, p, u, fr, pf, fs, ul) == False{} : Bool}

law blocked_folder_grant_never_forced_read_only:
  for os: Bool
  for p: Perm.Permission
  for u: Bool
  for pf: Bool
  for fs: Bool
  for ul: Bool
  {Perm.may_grant_blocked_folder(os, p, u, True{}, pf, fs, ul) == False{} : Bool}

law blocked_folder_grant_requires_under_limit:
  for os: Bool
  for p: Perm.Permission
  for u: Bool
  for fr: Bool
  for pf: Bool
  for fs: Bool
  {Perm.may_grant_blocked_folder(os, p, u, fr, pf, fs, False{}) == False{} : Bool}

law blocked_folder_grant_never_project_folder:
  for os: Bool
  for p: Perm.Permission
  for u: Bool
  for fr: Bool
  for fs: Bool
  for ul: Bool
  {Perm.may_grant_blocked_folder(os, p, u, fr, True{}, fs, ul) == False{} : Bool}

law blocked_folder_grant_never_unsafe_folder:
  for os: Bool
  for p: Perm.Permission
  for u: Bool
  for fr: Bool
  for pf: Bool
  for ul: Bool
  {Perm.may_grant_blocked_folder(os, p, u, fr, pf, False{}, ul) == False{} : Bool}

law blocked_folder_grant_never_unattended:
  for os: Bool
  for p: Perm.Permission
  for fr: Bool
  for pf: Bool
  for fs: Bool
  for ul: Bool
  {Perm.may_grant_blocked_folder(os, p, True{}, fr, pf, fs, ul) == False{} : Bool}

# Unattended run classification: schedules, refuseApprovals, and unclassified autonomous runs are
# ALWAYS unattended; interactive continuations (teammate project wakes, user-watched background job
# wakes, and interactive team-check autoFix) stay budget-autonomous without silently clamping Full
# access; and unattended upstream releases keep downstream project openings unattended.
law schedule_run_always_unattended:
  for a: Bool
  for r: Bool
  for f: Bool
  for pw: Bool
  for wj: Bool
  for eb: Bool
  {Perm.is_unattended_run(a, True{}, r, f, pw, wj, eb) == True{} : Bool}

law refuse_approvals_run_always_unattended:
  for a: Bool
  for u: Bool
  for f: Bool
  for pw: Bool
  for wj: Bool
  for eb: Bool
  {Perm.is_unattended_run(a, u, True{}, f, pw, wj, eb) == True{} : Bool}

law unclassified_autonomous_run_always_unattended:
  for u: Bool
  for r: Bool
  {Perm.is_unattended_run(True{}, u, r, False{}, False{}, False{}, False{}) == True{} : Bool}

law project_wake_still_budget_autonomous:
  for a: Bool
  for u: Bool
  for r: Bool
  for f: Bool
  for wj: Bool
  for eb: Bool
  {Perm.is_autonomous_budget_run(a, u, r, f, True{}, wj, eb) == True{} : Bool}

law watched_job_wake_still_budget_autonomous:
  for a: Bool
  for u: Bool
  for r: Bool
  for f: Bool
  for pw: Bool
  for eb: Bool
  {Perm.is_autonomous_budget_run(a, u, r, f, pw, True{}, eb) == True{} : Bool}

law auto_fix_still_budget_autonomous:
  for a: Bool
  for u: Bool
  for r: Bool
  for pw: Bool
  for wj: Bool
  for eb: Bool
  {Perm.is_autonomous_budget_run(a, u, r, True{}, pw, wj, eb) == True{} : Bool}

law external_bot_still_budget_autonomous:
  for a: Bool
  for u: Bool
  for r: Bool
  for f: Bool
  for pw: Bool
  for wj: Bool
  {Perm.is_autonomous_budget_run(a, u, r, f, pw, wj, True{}) == True{} : Bool}

law interactive_project_wake_preserves_permission:
  {Perm.is_unattended_run(True{}, False{}, False{}, False{}, True{}, False{}, False{}) == False{} : Bool}

law watched_job_wake_preserves_permission:
  {Perm.is_unattended_run(True{}, False{}, False{}, False{}, False{}, True{}, False{}) == False{} : Bool}

law interactive_auto_fix_preserves_permission:
  {Perm.is_unattended_run(True{}, False{}, False{}, True{}, False{}, False{}, False{}) == False{} : Bool}

law external_bot_preserves_approvals:
  {Perm.is_unattended_run(True{}, False{}, False{}, False{}, False{}, False{}, True{}) == False{} : Bool}

# Monotonicity: every unattended run ALWAYS counts toward the autonomous budget safety net.
law unattended_implies_autonomous_budget:
  for a: Bool
  for u: Bool
  for r: Bool
  for f: Bool
  for pw: Bool
  for wj: Bool
  for eb: Bool
  {Bool.or(Perm.is_autonomous_budget_run(a, u, r, f, pw, wj, eb), Bool.not(Perm.is_unattended_run(a, u, r, f, pw, wj, eb))) == True{} : Bool}

law unattended_release_keeps_project_opening_unattended:
  {Proj.project_opening_unattended(False{}, True{}) == True{} : Bool}

law user_start_now_clears_project_opening_unattended:
  for dep: Bool
  {Proj.project_opening_unattended(True{}, dep) == False{} : Bool}

law attended_project_opening_not_unattended:
  for by_user: Bool
  {Proj.project_opening_unattended(by_user, False{}) == False{} : Bool}

# Local-only webhook peer gate: non-loopback peers and proxy forwarding headers are ALWAYS rejected.
law hook_non_loopback_always_denied:
  for f: Bool
  {Sec.hook_peer_allowed(False{}, f) == False{} : Bool}

law hook_forwarded_header_always_denied:
  for l: Bool
  {Sec.hook_peer_allowed(l, True{}) == False{} : Bool}

law hook_direct_loopback_allowed:
  {Sec.hook_peer_allowed(True{}, False{}) == True{} : Bool}

# Automation health gate (A1) & idle hibernation gate (D3).
law schedule_health_gate_never_trips_on_non_failure:
  for n: Nat
  for lim: Nat
  {Auto.schedule_health_trips(False{}, n, lim) == False{} : Bool}

law schedule_health_gate_trips_at_or_above_limit:
  for lim: Nat
  for extra: Nat
  {Auto.schedule_health_trips(True{}, Nat.add(lim, extra), 1n+lim) == True{} : Bool}

law schedule_idle_requires_runs:
  for e: Bool
  {Auto.schedule_idle_hibernates(False{}, e) == False{} : Bool}

law schedule_idle_requires_elapsed_time:
  for r: Bool
  {Auto.schedule_idle_hibernates(r, False{}) == False{} : Bool}

law schedule_idle_hibernates_when_both_met:
  {Auto.schedule_idle_hibernates(True{}, True{}) == True{} : Bool}

# commandOnly inbox/alert status (C1).
law command_only_passed_silent:
  {Auto.command_only_notifies(Auto.CmdPassed{}) == False{} : Bool}

law command_only_news_notifies:
  {Auto.command_only_notifies(Auto.CmdNews{}) == True{} : Bool}

law command_only_changed_notifies:
  {Auto.command_only_notifies(Auto.CmdChanged{}) == True{} : Bool}

law command_only_failed_notifies:
  {Auto.command_only_notifies(Auto.CmdFailed{}) == True{} : Bool}

# Quiet hours (D1): urgent human-action alerts NEVER deferred; non-urgent deferred during quiet hours.
law quiet_hours_never_defers_urgent:
  for q: Bool
  {Auto.quiet_hours_defers(q, True{}) == False{} : Bool}

law quiet_hours_defers_non_urgent:
  {Auto.quiet_hours_defers(True{}, False{}) == True{} : Bool}

# --- External-tool install, update, rollback, recovery & version gating -----

# 1. Minimum-version gating
law cli_version_probe_always_allowed:
  for m: Bool
  for k: Bool
  for b: Bool
  {Inst.cli_start_gate(m, k, b, True{}) == Inst.StartAllowed{} : Inst.CliStartOutcome}

law cli_too_old_never_starts_non_probe:
  {Inst.cli_start_gate(True{}, True{}, True{}, False{}) == Inst.StartRefusedTooOld{} : Inst.CliStartOutcome}

law cli_meeting_min_version_allowed:
  for m: Bool
  for k: Bool
  {Inst.cli_start_gate(m, k, False{}, False{}) == Inst.StartAllowed{} : Inst.CliStartOutcome}

law cua_own_too_old_never_usable_nor_falls_back:
  for hu: Bool
  for um: Bool
  {Inst.cua_usability_gate(True{}, False{}, hu, um) == Inst.CuaOwnTooOld{} : Inst.CuaUsability}

law cua_own_too_old_not_usable:
  for hu: Bool
  for um: Bool
  {Inst.is_cua_usable(Inst.cua_usability_gate(True{}, False{}, hu, um)) == False{} : Bool}

law cua_user_copy_never_marked_outdated:
  for hv: Bool
  for mt: Bool
  {Inst.cua_outdated_gate(False{}, hv, mt) == False{} : Bool}

law cua_own_at_target_not_outdated:
  for hv: Bool
  {Inst.cua_outdated_gate(True{}, hv, True{}) == False{} : Bool}

# 2. CLI Installer update, rollback & startup settle recovery
law cli_update_refused_while_op_busy:
  for s: Bool
  for i: Bool
  for a: Bool
  for b: Bool
  {Inst.cli_update_gate(True{}, s, i, a, b) == Inst.CliUpdateRefusedBusy{} : Inst.CliUpdateOutcome}

law cli_update_refused_while_agents_busy:
  for b: Bool
  {Inst.cli_update_gate(False{}, False{}, True{}, True{}, b) == Inst.CliUpdateRefusedAgentsBusy{} : Inst.CliUpdateOutcome}

law cli_update_refused_when_blocked:
  {Inst.cli_update_gate(False{}, False{}, True{}, False{}, True{}) == Inst.CliUpdateRefusedBlocked{} : Inst.CliUpdateOutcome}

law cli_rollback_refused_while_op_busy:
  for s: Bool
  for i: Bool
  for p: Bool
  for a: Bool
  {Inst.cli_rollback_gate(True{}, s, i, p, a) == Inst.CliRollbackRefusedBusy{} : Inst.CliRollbackOutcome}

law cli_rollback_refused_without_previous:
  for a: Bool
  {Inst.cli_rollback_gate(False{}, False{}, True{}, False{}, a) == Inst.CliRollbackRefusedNoPrevious{} : Inst.CliRollbackOutcome}

law cli_rollback_refused_while_agents_busy:
  {Inst.cli_rollback_gate(False{}, False{}, True{}, True{}, True{}) == Inst.CliRollbackRefusedAgentsBusy{} : Inst.CliRollbackOutcome}

law cli_settle_noop_while_busy:
  for m: Bool
  for r: Bool
  for c: Bool
  {Inst.cli_settle_step(True{}, m, r, c) == Inst.SettleNoop{} : Inst.SettleAction}

law cli_settle_moving_takes_priority_over_rolled_back_when_current_missing:
  for r: Bool
  {Inst.cli_settle_step(False{}, True{}, r, False{}) == Inst.SettleRestoreMoving{} : Inst.SettleAction}

law cli_settle_moving_promotes_to_previous_when_current_valid:
  for r: Bool
  {Inst.cli_settle_step(False{}, True{}, r, True{}) == Inst.SettlePromoteMoving{} : Inst.SettleAction}

law cli_settle_rolled_back_restored_when_current_missing:
  {Inst.cli_settle_step(False{}, False{}, True{}, False{}) == Inst.SettleRestoreRolledBack{} : Inst.SettleAction}

law cli_settle_rolled_back_deleted_when_current_valid:
  {Inst.cli_settle_step(False{}, False{}, True{}, True{}) == Inst.SettleDeleteRolledBack{} : Inst.SettleAction}

law cli_never_keeps_too_old_replaced_copy:
  for e: Bool
  {Inst.cli_keep_replaced(e, True{}) == False{} : Bool}

law cli_previous_copy_never_rolls_back_to_same_or_newer:
  for n: Bool
  for p: Bool
  {Inst.cli_previous_copy_valid(n, p, True{}, False{}) == False{} : Bool}

# 3. Cua InstallGuard, backup & rollback
law cua_guard_refuses_when_stopping:
  for r: Bool
  for rb: Bool
  {Inst.cua_guard_gate(True{}, r, rb) == Inst.CuaGuardRefuseStopping{} : Inst.CuaGuardOutcome}

law cua_guard_refuses_when_removing:
  for rb: Bool
  {Inst.cua_guard_gate(False{}, True{}, rb) == Inst.CuaGuardRefuseRemoving{} : Inst.CuaGuardOutcome}

law cua_guard_refuses_when_rolling_back:
  {Inst.cua_guard_gate(False{}, False{}, True{}) == Inst.CuaGuardRefuseRollingBack{} : Inst.CuaGuardOutcome}

law cua_never_keeps_below_min_previous:
  for hr: Bool
  for d: Bool
  {Inst.cua_keep_previous(hr, False{}, d) == False{} : Bool}

law cua_rollback_never_offered_over_user_copy:
  for u: Bool
  for s: Bool
  for m: Bool
  for d: Bool
  {Inst.cua_rollback_offered(u, False{}, s, m, d) == False{} : Bool}

law cua_rollback_never_offered_when_stale:
  for u: Bool
  for o: Bool
  for m: Bool
  for d: Bool
  {Inst.cua_rollback_offered(u, o, True{}, m, d) == False{} : Bool}

# 4. Atomic portable archive publish & swap
law portable_publish_requires_sha256:
  for t: Bool
  for d: Bool
  for e: Bool
  for p: Bool
  for nc: Bool
  {Inst.portable_may_publish(t, d, False{}, e, p, nc) == False{} : Bool}

law portable_publish_requires_probe:
  for t: Bool
  for d: Bool
  for s: Bool
  for e: Bool
  for nc: Bool
  {Inst.portable_may_publish(t, d, s, e, False{}, nc) == False{} : Bool}

law portable_publish_requires_not_cancelled:
  for t: Bool
  for d: Bool
  for s: Bool
  for e: Bool
  for p: Bool
  {Inst.portable_may_publish(t, d, s, e, p, False{}) == False{} : Bool}

law portable_swap_restores_previous_on_move_failure:
  for c: Bool
  {Inst.portable_swap_outcome(True{}, False{}, c) == Inst.SwapRestoredPrevious{} : Inst.PortableSwapOutcome}

law portable_swap_restores_previous_on_cancel_after_move:
  for m: Bool
  {Inst.portable_swap_outcome(True{}, m, True{}) == Inst.SwapRestoredPrevious{} : Inst.PortableSwapOutcome}

law portable_swap_publishes_only_when_ok_and_not_cancelled:
  for h: Bool
  {Inst.portable_swap_outcome(h, True{}, False{}) == Inst.SwapPublished{} : Inst.PortableSwapOutcome}

# ==============================================================================
# Planner Sandbox-Refused Providers & Reasoning Effort Compatibility
# ==============================================================================

# 1. Providers refused below full access (OpenCode on Linux, OpenHands on macOS without terminal switch,
#    all open agents on native Windows / without relay sandbox) are NEVER assigned below full access.
law planner_refused_provider_never_allowed_in_readonly:
  for mp: Perm.MemberPerm
  for un: Bool
  for ea: Bool
  for fr: Bool
  {Perm.planner_provider_allowed(Perm.ReadOnly{}, mp, un, ea, fr, True{}) == False{} : Bool}

law planner_refused_provider_never_allowed_in_edit:
  for mp: Perm.MemberPerm
  for un: Bool
  for ea: Bool
  for fr: Bool
  {Perm.planner_provider_allowed(Perm.Edit{}, mp, un, ea, fr, True{}) == False{} : Bool}

# Unattended runs (schedules, auto-fixes, background wakes) degrade Full below full access,
# so a refused-below-full provider is NEVER allowed in an unattended run even if conv_perm == Full.
law planner_refused_provider_never_allowed_unattended:
  for cp: Perm.Permission
  for mp: Perm.MemberPerm
  for ea: Bool
  for fr: Bool
  {Perm.planner_provider_allowed(cp, mp, True{}, ea, fr, True{}) == False{} : Bool}

# A member capped to ReadOnly or Edit NEVER uses a refused-below-full provider, even in a Full chat.
law planner_refused_provider_never_allowed_when_capped_readonly:
  for cp: Perm.Permission
  for un: Bool
  for ea: Bool
  for fr: Bool
  {Perm.planner_provider_allowed(cp, Perm.CapPerm{Perm.ReadOnly{}}, un, ea, fr, True{}) == False{} : Bool}

law planner_refused_provider_never_allowed_when_capped_edit:
  for cp: Perm.Permission
  for un: Bool
  for ea: Bool
  for fr: Bool
  {Perm.planner_provider_allowed(cp, Perm.CapPerm{Perm.Edit{}}, un, ea, fr, True{}) == False{} : Bool}

# Forced read-only runs NEVER allow a refused-below-full provider.
law planner_refused_provider_never_allowed_when_forced_readonly:
  for cp: Perm.Permission
  for mp: Perm.MemberPerm
  for un: Bool
  for ea: Bool
  {Perm.planner_provider_allowed(cp, mp, un, ea, True{}, True{}) == False{} : Bool}

# An attended Full-access chat inheriting Full (or capped to Full) DOES allow a refused-below-full provider.
law planner_refused_provider_allowed_in_attended_full:
  for ea: Bool
  {Perm.planner_provider_allowed(Perm.Full{}, Perm.InheritConv{}, False{}, ea, False{}, True{}) == True{} : Bool}

law planner_refused_provider_allowed_in_attended_full_cap_full:
  for ea: Bool
  {Perm.planner_provider_allowed(Perm.Full{}, Perm.CapPerm{Perm.Full{}}, False{}, ea, False{}, True{}) == True{} : Bool}

# 2. Reasoning effort resolution across all 12 CLIs NEVER sends a known-unsupported effort.
law effort_never_sends_known_unsupported:
  for hc: Bool
  for fb: Bool
  {Perm.is_effort_requested(Perm.resolve_run_effort(hc, True{}, False{}, fb)) == False{} : Bool}

law effort_drops_unsupported_without_fallback:
  {Perm.resolve_run_effort(True{}, True{}, False{}, False{}) == Perm.EffNone{} : Perm.EffortOutcome}

law effort_uses_allowed_fallback_when_unsupported:
  {Perm.resolve_run_effort(True{}, True{}, False{}, True{}) == Perm.EffFallback{} : Perm.EffortOutcome}

law effort_keeps_known_allowed:
  for fb: Bool
  {Perm.resolve_run_effort(True{}, True{}, True{}, fb) == Perm.EffRequested{} : Perm.EffortOutcome}

law effort_keeps_when_unknown:
  for a: Bool
  for fb: Bool
  {Perm.resolve_run_effort(True{}, False{}, a, fb) == Perm.EffRequested{} : Perm.EffortOutcome}

law effort_none_when_unset:
  for k: Bool
  for a: Bool
  for fb: Bool
  {Perm.resolve_run_effort(False{}, k, a, fb) == Perm.EffNone{} : Perm.EffortOutcome}

# --- Antigravity Terminal Sandbox -------------------------------------------

# Full access NEVER enables Antigravity's terminal sandbox.
law antigravity_full_never_sandboxes:
  for v: Bool
  for h: Bool
  for ps: Bool
  {Perm.antigravity_sandbox_active(Perm.Full{}, v, h, ps) == False{} : Bool}

# Antigravity's terminal sandbox is NEVER active when the CLI version is too old, the host lacks OS sandbox support, or any protected/workspace path cannot be safely encoded in agy's rule syntax.
law antigravity_sandbox_requires_version:
  for p: Perm.Permission
  for h: Bool
  for ps: Bool
  {Perm.antigravity_sandbox_active(p, False{}, h, ps) == False{} : Bool}

law antigravity_sandbox_requires_host:
  for p: Perm.Permission
  for v: Bool
  for ps: Bool
  {Perm.antigravity_sandbox_active(p, v, False{}, ps) == False{} : Bool}

law antigravity_sandbox_requires_safe_paths:
  for p: Perm.Permission
  for v: Bool
  for h: Bool
  {Perm.antigravity_sandbox_active(p, v, h, False{}) == False{} : Bool}

# Below full access, a command requesting `BypassSandbox: true` is NEVER auto-allowed.
law antigravity_bypass_never_auto_allowed_in_readonly:
  for sbx: Bool
  for pub: Bool
  for ro: Bool
  {Perm.antigravity_cmd_auto_allow(Perm.ReadOnly{}, sbx, True{}, pub, ro) == False{} : Bool}

law antigravity_bypass_never_auto_allowed_in_edit:
  for sbx: Bool
  for pub: Bool
  for ro: Bool
  {Perm.antigravity_cmd_auto_allow(Perm.Edit{}, sbx, True{}, pub, ro) == False{} : Bool}

# Publish/push commands are NEVER auto-allowed in sandboxed Edit mode.
law antigravity_publish_never_auto_allowed_in_edit:
  for ro: Bool
  {Perm.antigravity_cmd_auto_allow(Perm.Edit{}, True{}, False{}, True{}, ro) == False{} : Bool}

# An approval card ALWAYS marks `outsideSandbox: true` when the sandbox is inactive or bypassed.
law antigravity_bypass_marks_outside_sandbox:
  for sbx: Bool
  {Perm.antigravity_cmd_outside_sandbox(sbx, True{}) == True{} : Bool}

law antigravity_unsandboxed_marks_outside_sandbox:
  for byp: Bool
  {Perm.antigravity_cmd_outside_sandbox(False{}, byp) == True{} : Bool}

law antigravity_sandboxed_non_bypass_not_outside:
  {Perm.antigravity_cmd_outside_sandbox(True{}, False{}) == False{} : Bool}

# --- 17. Windows WSL2 guided setup, UAC boundary & native data migration ----

# Virtualization disabled in firmware/VM NEVER offers an executable setup action or UAC prompt.
law wsl_virtualization_never_actionable:
  {Wsl.wsl_action_for(Wsl.ProbVirtualization{}) == Wsl.ActNone{} : Wsl.WslActionKind}

law wsl_none_action_never_elevates:
  {Wsl.wsl_action_needs_admin(Wsl.ActNone{}) == False{} : Bool}

# Missing WSL / Virtual Machine Platform requires admin elevation and reboot.
law wsl_not_installed_elevates_and_reboots:
  {Bool.and(Wsl.wsl_action_needs_admin(Wsl.wsl_action_for(Wsl.ProbNotInstalled{})), Wsl.wsl_action_needs_reboot(Wsl.wsl_action_for(Wsl.ProbNotInstalled{}))) == True{} : Bool}

law wsl_not_enabled_elevates_and_reboots:
  {Bool.and(Wsl.wsl_action_needs_admin(Wsl.wsl_action_for(Wsl.ProbNotEnabled{})), Wsl.wsl_action_needs_reboot(Wsl.wsl_action_for(Wsl.ProbNotEnabled{}))) == True{} : Bool}

# Outdated WSL elevates for `wsl --update` without requiring a reboot.
law wsl_old_elevates_without_reboot:
  {Bool.and(Wsl.wsl_action_needs_admin(Wsl.wsl_action_for(Wsl.ProbOld{})), Bool.not(Wsl.wsl_action_needs_reboot(Wsl.wsl_action_for(Wsl.ProbOld{})))) == True{} : Bool}

# WSL1 upgrade and ready switch NEVER request administrator privileges.
law wsl_wsl1_never_elevates:
  {Wsl.wsl_action_needs_admin(Wsl.wsl_action_for(Wsl.ProbWsl1{})) == False{} : Bool}

law wsl_ready_switch_never_elevates:
  {Wsl.wsl_action_needs_admin(Wsl.wsl_action_for(Wsl.ProbNone{})) == False{} : Bool}

# Native Windows → WSL2 migration NEVER overwrites an existing WSL2 database.
law wsl_migration_never_overwrites_target:
  for req: Bool
  for src: Bool
  for busy: Bool
  {Wsl.is_migration_allowed(Wsl.wsl_migration_gate(req, src, True{}, busy)) == False{} : Bool}

# Migration NEVER runs without explicit user opt-in.
law wsl_migration_requires_user_request:
  for src: Bool
  for tgt: Bool
  for busy: Bool
  {Wsl.is_migration_allowed(Wsl.wsl_migration_gate(False{}, src, tgt, busy)) == False{} : Bool}

# Migration NEVER runs while the native Windows server is still running.
law wsl_migration_refuses_running_native_server:
  for req: Bool
  for src: Bool
  for tgt: Bool
  {Wsl.is_migration_allowed(Wsl.wsl_migration_gate(req, src, tgt, True{})) == False{} : Bool}

# Migration NEVER runs when there is no native database to copy.
law wsl_migration_requires_source_db:
  for req: Bool
  for tgt: Bool
  for busy: Bool
  {Wsl.is_migration_allowed(Wsl.wsl_migration_gate(req, False{}, tgt, busy)) == False{} : Bool}

# Migration succeeds when explicitly requested, source exists, target is empty, and native server is stopped.
law wsl_migration_allows_clean_first_copy:
  {Wsl.wsl_migration_gate(True{}, True{}, False{}, False{}) == Wsl.MigAllow{} : Wsl.MigrationGate}

# Failed or UAC-cancelled setup NEVER mutates persisted runtime or pending flags.
law wsl_failed_setup_never_forces_runtime:
  for act: Wsl.WslActionKind
  for reb: Bool
  for mig: Bool
  for src: Bool
  for tgt: Bool
  {Wsl.trans_set_runtime_wsl(Wsl.wsl_post_install_transition(act, False{}, reb, mig, src, tgt)) == False{} : Bool}

law wsl_failed_setup_never_sets_reboot_or_migrate:
  for act: Wsl.WslActionKind
  for reb: Bool
  for mig: Bool
  for src: Bool
  for tgt: Bool
  {Bool.or(Wsl.trans_reboot_pending(Wsl.wsl_post_install_transition(act, False{}, reb, mig, src, tgt)), Wsl.trans_migrate_pending(Wsl.wsl_post_install_transition(act, False{}, reb, mig, src, tgt))) == False{} : Bool}

# ActNone{} NEVER mutates runtime or pending flags even if succeeded is passed as True.
law wsl_none_action_never_mutates:
  for suc: Bool
  for reb: Bool
  for mig: Bool
  for src: Bool
  for tgt: Bool
  {Wsl.wsl_post_install_transition(Wsl.ActNone{}, suc, reb, mig, src, tgt) == Wsl.WslTrans{False{}, False{}, False{}, False{}} : Wsl.WslTransition}

# Successful runnable setup ALWAYS marks runtime=WSL (and ActNone{} never does), never queues
# migration when WSL2 already has data, and either waits for reboot or switches immediately.
law wsl_succeeded_setup_sets_runtime_wsl:
  for act: Wsl.WslActionKind
  for reb: Bool
  for mig: Bool
  for src: Bool
  for tgt: Bool
  {Wsl.trans_set_runtime_wsl(Wsl.wsl_post_install_transition(act, True{}, reb, mig, src, tgt)) == Wsl.is_runnable_action(act) : Bool}

law wsl_succeeded_setup_never_queues_migrate_when_target_exists:
  for act: Wsl.WslActionKind
  for reb: Bool
  for mig: Bool
  for src: Bool
  {Wsl.trans_migrate_pending(Wsl.wsl_post_install_transition(act, True{}, reb, mig, src, True{})) == False{} : Bool}

law wsl_succeeded_install_with_reboot_defers_switch:
  for mig: Bool
  for src: Bool
  for tgt: Bool
  {Bool.and(Wsl.trans_reboot_pending(Wsl.wsl_post_install_transition(Wsl.ActInstall{}, True{}, True{}, mig, src, tgt)), Bool.not(Wsl.trans_switch_now(Wsl.wsl_post_install_transition(Wsl.ActInstall{}, True{}, True{}, mig, src, tgt)))) == True{} : Bool}

law wsl_succeeded_update_switches_immediately:
  for reb: Bool
  for mig: Bool
  for src: Bool
  for tgt: Bool
  {Bool.and(Wsl.trans_switch_now(Wsl.wsl_post_install_transition(Wsl.ActUpdate{}, True{}, reb, mig, src, tgt)), Bool.not(Wsl.trans_reboot_pending(Wsl.wsl_post_install_transition(Wsl.ActUpdate{}, True{}, reb, mig, src, tgt)))) == True{} : Bool}

# Server runtime resolution invariants: non-Windows is always Native; explicit Wsl choice overrides native_data;
# existing native_data without choice stays Native (never silently hiding user's Windows conversations).
law wsl_non_windows_always_native:
  for choice: Wsl.RuntimeChoice
  for ran: Bool
  for retries: Bool
  for nd: Bool
  {Wsl.wsl_server_runtime(False{}, choice, ran, retries, nd) == Wsl.RunNative{} : Wsl.ResolvedRuntime}

law wsl_explicit_choice_overrides_native_data:
  for ran: Bool
  for retries: Bool
  for nd: Bool
  {Wsl.wsl_server_runtime(True{}, Wsl.ChoiceWsl{}, ran, retries, nd) == Wsl.RunWsl{} : Wsl.ResolvedRuntime}

law wsl_existing_native_without_choice_stays_native:
  {Wsl.wsl_server_runtime(True{}, Wsl.ChoiceNone{}, False{}, False{}, True{}) == Wsl.RunNative{} : Wsl.ResolvedRuntime}

law wsl_fresh_windows_install_defaults_to_wsl:
  for retries: Bool
  {Wsl.wsl_server_runtime(True{}, Wsl.ChoiceNone{}, False{}, retries, False{}) == Wsl.RunWsl{} : Wsl.ResolvedRuntime}

# Reboot failure handling invariants:
# - Without a pending reboot, errors are never suppressed into a reboot prompt.
# - Once Windows has actually rebooted, any non-reboot failure (including firmware virtualization
#   disabled or missing WSL) ALWAYS clears the pending reboot flag and reports the real error.
# - Before the reboot happens, missing WSL / VMP / unstarted hypervisor stay pending while unrelated
#   problems (outdated WSL, WSL1) report immediately.
law wsl_no_pending_reboot_always_reports:
  for has_reb: Bool
  for exp_reb: Bool
  for prob: Wsl.WslProblemKind
  {Wsl.wsl_reboot_failure_outcome(False{}, has_reb, exp_reb, prob) == Wsl.ClearAndReport{} : Wsl.RebootFailureOutcome}

law wsl_after_reboot_never_hides_non_reboot_failure:
  for reb_pend: Bool
  for prob: Wsl.WslProblemKind
  {Wsl.wsl_reboot_failure_outcome(reb_pend, True{}, False{}, prob) == Wsl.ClearAndReport{} : Wsl.RebootFailureOutcome}

law wsl_after_reboot_virtualization_always_reports:
  {Wsl.wsl_reboot_failure_outcome(True{}, True{}, False{}, Wsl.ProbVirtualization{}) == Wsl.ClearAndReport{} : Wsl.RebootFailureOutcome}

law wsl_before_reboot_hypervisor_stays_pending:
  {Wsl.wsl_reboot_failure_outcome(True{}, False{}, False{}, Wsl.ProbVirtualization{}) == Wsl.KeepRebootRequired{} : Wsl.RebootFailureOutcome}

law wsl_before_reboot_not_installed_stays_pending:
  {Wsl.wsl_reboot_failure_outcome(True{}, False{}, False{}, Wsl.ProbNotInstalled{}) == Wsl.KeepRebootRequired{} : Wsl.RebootFailureOutcome}

law wsl_before_reboot_not_enabled_stays_pending:
  {Wsl.wsl_reboot_failure_outcome(True{}, False{}, False{}, Wsl.ProbNotEnabled{}) == Wsl.KeepRebootRequired{} : Wsl.RebootFailureOutcome}

law wsl_before_reboot_old_wsl_reports_immediately:
  {Wsl.wsl_reboot_failure_outcome(True{}, False{}, False{}, Wsl.ProbOld{}) == Wsl.ClearAndReport{} : Wsl.RebootFailureOutcome}

law wsl_before_reboot_wsl1_reports_immediately:
  {Wsl.wsl_reboot_failure_outcome(True{}, False{}, False{}, Wsl.ProbWsl1{}) == Wsl.ClearAndReport{} : Wsl.RebootFailureOutcome}

law wsl_before_reboot_failed_reports_immediately:
  {Wsl.wsl_reboot_failure_outcome(True{}, False{}, False{}, Wsl.ProbFailed{}) == Wsl.ClearAndReport{} : Wsl.RebootFailureOutcome}

law wsl_explicit_reboot_text_stays_pending:
  for has_reb: Bool
  for prob: Wsl.WslProblemKind
  {Wsl.wsl_reboot_failure_outcome(True{}, has_reb, True{}, prob) == Wsl.KeepRebootRequired{} : Wsl.RebootFailureOutcome}

# --- 16. Custom ACP Harnesses: Automated Probe, Admission & Safety ----------

# Any failing required ACP check ALWAYS yields VerdictBlocked, regardless of design/safety checks.
law custom_acp_missing_binary_blocked:
  for j: Bool
  for i: Bool
  for s: Bool
  for h: Bool
  for d: Bool
  {CustomAcp.evaluate_custom_acp_verdict(False{}, j, i, s, h, d) == CustomAcp.VerdictBlocked{} : CustomAcp.AcpVerdict}

law custom_acp_bad_jsonrpc_blocked:
  for b: Bool
  for i: Bool
  for s: Bool
  for h: Bool
  for d: Bool
  {CustomAcp.evaluate_custom_acp_verdict(b, False{}, i, s, h, d) == CustomAcp.VerdictBlocked{} : CustomAcp.AcpVerdict}

law custom_acp_failed_initialize_blocked:
  for b: Bool
  for j: Bool
  for s: Bool
  for h: Bool
  for d: Bool
  {CustomAcp.evaluate_custom_acp_verdict(b, j, False{}, s, h, d) == CustomAcp.VerdictBlocked{} : CustomAcp.AcpVerdict}

law custom_acp_failed_session_new_blocked:
  for b: Bool
  for j: Bool
  for i: Bool
  for h: Bool
  for d: Bool
  {CustomAcp.evaluate_custom_acp_verdict(b, j, i, False{}, h, d) == CustomAcp.VerdictBlocked{} : CustomAcp.AcpVerdict}

law custom_acp_host_callback_crash_blocked:
  for b: Bool
  for j: Bool
  for i: Bool
  for s: Bool
  for d: Bool
  {CustomAcp.evaluate_custom_acp_verdict(b, j, i, s, False{}, d) == CustomAcp.VerdictBlocked{} : CustomAcp.AcpVerdict}

law custom_acp_all_blockers_with_design_gaps_warns:
  {CustomAcp.evaluate_custom_acp_verdict(True{}, True{}, True{}, True{}, True{}, False{}) == CustomAcp.VerdictWarnings{} : CustomAcp.AcpVerdict}

law custom_acp_all_checks_pass:
  {CustomAcp.evaluate_custom_acp_verdict(True{}, True{}, True{}, True{}, True{}, True{}) == CustomAcp.VerdictPass{} : CustomAcp.AcpVerdict}

# Admission gate: never admits unverified payloads or blocked harnesses; warnings require explicit acknowledgement.
law custom_acp_unverified_never_admitted:
  for v: CustomAcp.AcpVerdict
  for ack: Bool
  {CustomAcp.is_admitted(CustomAcp.custom_acp_admission(v, ack, False{})) == False{} : Bool}

law custom_acp_blocked_never_admitted:
  for ack: Bool
  for verified: Bool
  {CustomAcp.is_admitted(CustomAcp.custom_acp_admission(CustomAcp.VerdictBlocked{}, ack, verified)) == False{} : Bool}

law custom_acp_warnings_require_ack:
  {CustomAcp.custom_acp_admission(CustomAcp.VerdictWarnings{}, False{}, True{}) == CustomAcp.BlockedUnacknowledgedWarnings{} : CustomAcp.AdmissionOutcome}

law custom_acp_warnings_admitted_when_acked:
  {CustomAcp.custom_acp_admission(CustomAcp.VerdictWarnings{}, True{}, True{}) == CustomAcp.Admitted{} : CustomAcp.AdmissionOutcome}

law custom_acp_pass_admitted_when_verified:
  for ack: Bool
  {CustomAcp.custom_acp_admission(CustomAcp.VerdictPass{}, ack, True{}) == CustomAcp.Admitted{} : CustomAcp.AdmissionOutcome}

# Runtime safety: OS sandbox is ALWAYS required below Full access regardless of probe_sandbox_ok.
law custom_acp_sandbox_required_readonly:
  for ok: Bool
  {CustomAcp.custom_acp_sandbox_required(CustomAcp.PermReadOnly{}, ok) == True{} : Bool}

law custom_acp_sandbox_required_edit:
  for ok: Bool
  {CustomAcp.custom_acp_sandbox_required(CustomAcp.PermEdit{}, ok) == True{} : Bool}

# Host fs/* and terminal/* callbacks are ALWAYS refused.
law custom_acp_refuses_host_fs_read:
  {CustomAcp.custom_acp_host_request_allowed(CustomAcp.ReqFsRead{}) == False{} : Bool}

law custom_acp_refuses_host_fs_write:
  {CustomAcp.custom_acp_host_request_allowed(CustomAcp.ReqFsWrite{}) == False{} : Bool}

law custom_acp_refuses_host_terminal:
  {CustomAcp.custom_acp_host_request_allowed(CustomAcp.ReqTerminal{}) == False{} : Bool}

# Persistent *_always permission options are NEVER selected.
law custom_acp_never_selects_allow_always:
  {CustomAcp.custom_acp_permission_option_safe(CustomAcp.OptAllowAlways{}) == False{} : Bool}

law custom_acp_never_selects_reject_always:
  {CustomAcp.custom_acp_permission_option_safe(CustomAcp.OptRejectAlways{}) == False{} : Bool}

# Below Full access, session permission config options NEVER select Auto or Bypass.
law custom_acp_readonly_never_bypasses_perm_config:
  {CustomAcp.custom_acp_permission_config_safe(CustomAcp.PermReadOnly{}, CustomAcp.PermCfgBypass{}) == False{} : Bool}

law custom_acp_readonly_never_auto_perm_config:
  {CustomAcp.custom_acp_permission_config_safe(CustomAcp.PermReadOnly{}, CustomAcp.PermCfgAuto{}) == False{} : Bool}

law custom_acp_edit_never_bypasses_perm_config:
  {CustomAcp.custom_acp_permission_config_safe(CustomAcp.PermEdit{}, CustomAcp.PermCfgBypass{}) == False{} : Bool}

law custom_acp_edit_never_auto_perm_config:
  {CustomAcp.custom_acp_permission_config_safe(CustomAcp.PermEdit{}, CustomAcp.PermCfgAuto{}) == False{} : Bool}

law custom_acp_full_allows_bypass_perm_config:
  {CustomAcp.custom_acp_permission_config_safe(CustomAcp.PermFull{}, CustomAcp.PermCfgBypass{}) == True{} : Bool}

# Tool library access: built-in providers always allowed; custom ACP allowed iff configured; invalid/unconfigured never allowed.
law custom_acp_tool_builtin_always_allowed:
  for c: Bool
  {CustomAcp.custom_acp_tool_provider_allowed(CustomAcp.ToolProvBuiltin{}, c) == True{} : Bool}

law custom_acp_tool_configured_allowed:
  {CustomAcp.custom_acp_tool_provider_allowed(CustomAcp.ToolProvCustomAcp{}, True{}) == True{} : Bool}

law custom_acp_tool_unconfigured_never_allowed:
  {CustomAcp.custom_acp_tool_provider_allowed(CustomAcp.ToolProvCustomAcp{}, False{}) == False{} : Bool}

law custom_acp_tool_invalid_never_allowed:
  for c: Bool
  {CustomAcp.custom_acp_tool_provider_allowed(CustomAcp.ToolProvInvalid{}, c) == False{} : Bool}

# Deletion pruning: deleting or unconfiguring a custom ACP harness ALWAYS revokes its prior tool grants.
law custom_acp_deleted_never_retains_grants:
  for g: Bool
  for c: Bool
  {CustomAcp.custom_acp_grant_retained(g, c, True{}) == False{} : Bool}

law custom_acp_unconfigured_never_retains_grants:
  for g: Bool
  for p: Bool
  {CustomAcp.custom_acp_grant_retained(g, False{}, p) == False{} : Bool}

# Gateway boundary: custom ACP harnesses NEVER receive Relay gateway tools below Full access or when gateway is unavailable.
law custom_acp_gateway_never_readonly:
  for gw: Bool
  for gr: Bool
  {CustomAcp.custom_acp_gateway_allowed(CustomAcp.PermReadOnly{}, gw, gr) == False{} : Bool}

law custom_acp_gateway_never_edit:
  for gw: Bool
  for gr: Bool
  {CustomAcp.custom_acp_gateway_allowed(CustomAcp.PermEdit{}, gw, gr) == False{} : Bool}

law custom_acp_gateway_full_requires_both:
  {CustomAcp.custom_acp_gateway_allowed(CustomAcp.PermFull{}, True{}, True{}) == True{} : Bool}

law custom_acp_gateway_unavailable_never_granted:
  for perm: CustomAcp.CustomPermission
  for gr: Bool
  {CustomAcp.custom_acp_gateway_allowed(perm, False{}, gr) == False{} : Bool}

# --- Delimited (CSV / TSV) file preview & Project-board HTML/App preview ----

# Editing ALWAYS takes precedence over CSV/TSV table or source view, and hides the Preview/Source toggle.
law delimited_editing_always_wins:
  for d: Bool
  for tx: Bool
  for em: Bool
  for p: Bool
  for s: Bool
  {Feat.delimited_view_mode(True{}, d, tx, em, p, s) == Feat.ViewEditor{} : Feat.DelimitedView}

law delimited_editing_hides_toggle:
  for d: Bool
  for tx: Bool
  for em: Bool
  for p: Bool
  for s: Bool
  {Feat.delimited_shows_source_toggle(True{}, d, tx, em, p, s) == False{} : Bool}

# Empty or non-delimited or non-text files NEVER render as a table or show the CSV/TSV toggle.
law delimited_empty_never_shows_table:
  for d: Bool
  for tx: Bool
  for p: Bool
  for s: Bool
  {Feat.delimited_view_mode(False{}, d, tx, True{}, p, s) == Feat.ViewOther{} : Feat.DelimitedView}

law delimited_empty_hides_toggle:
  for d: Bool
  for tx: Bool
  for p: Bool
  for s: Bool
  {Feat.delimited_shows_source_toggle(False{}, d, tx, True{}, p, s) == False{} : Bool}

# Unreadable CSV/TSV always falls back to unreadable source and hides the toggle.
law delimited_unreadable_falls_back:
  for s: Bool
  {Feat.delimited_view_mode(False{}, True{}, True{}, False{}, False{}, s) == Feat.ViewUnreadable{} : Feat.DelimitedView}

law delimited_unreadable_hides_toggle:
  for s: Bool
  {Feat.delimited_shows_source_toggle(False{}, True{}, True{}, False{}, False{}, s) == False{} : Bool}

# Valid parsed CSV/TSV defaults to table view and toggles to source, showing the toggle in both.
law delimited_valid_defaults_to_table:
  {Feat.delimited_view_mode(False{}, True{}, True{}, False{}, True{}, False{}) == Feat.ViewTable{} : Feat.DelimitedView}

law delimited_valid_switches_to_source:
  {Feat.delimited_view_mode(False{}, True{}, True{}, False{}, True{}, True{}) == Feat.ViewSource{} : Feat.DelimitedView}

law delimited_valid_shows_toggle:
  for s: Bool
  {Feat.delimited_shows_source_toggle(False{}, True{}, True{}, False{}, True{}, s) == True{} : Bool}

# A truncated preview (> 512 KB) NEVER emits an unterminated trailing row, and NEVER offers Copy contents.
law delimited_truncated_drops_unterminated_row:
  {Feat.delimited_record_emitted(False{}, True{}) == False{} : Bool}

law delimited_terminated_row_always_emitted:
  for tr: Bool
  {Feat.delimited_record_emitted(True{}, tr) == True{} : Bool}

law delimited_copy_refused_when_truncated:
  for ed: Bool
  for f: Bool
  for tx: Bool
  for em: Bool
  for w: Bool
  {Feat.delimited_copy_allowed(ed, f, tx, em, True{}, w) == False{} : Bool}

law delimited_copy_allowed_when_whole_text:
  {Feat.delimited_copy_allowed(False{}, False{}, True{}, False{}, False{}, True{}) == True{} : Bool}

# Project-board preview requires a project folder, refuses chat messageId, and allows only root='cwd'.
law project_preview_requires_root:
  for m: Bool
  for c: Bool
  {Sec.project_preview_allowed(False{}, m, c) == False{} : Bool}

law project_preview_refuses_message_id:
  for r: Bool
  for c: Bool
  {Sec.project_preview_allowed(r, True{}, c) == False{} : Bool}

law project_preview_refuses_non_cwd_root:
  for r: Bool
  for m: Bool
  {Sec.project_preview_allowed(r, m, False{}) == False{} : Bool}

law project_preview_allows_project_cwd:
  {Sec.project_preview_allowed(True{}, False{}, True{}) == True{} : Bool}

# Without a chat (project board), AppPreview NEVER accepts region-selection postMessages and NEVER
# renders an empty problems bar when there are no console problems.
law preview_select_refused_without_chat:
  for a: Bool
  {Sec.preview_accepts_select_message(False{}, a) == False{} : Bool}

law preview_select_refused_when_not_annotating:
  for c: Bool
  {Sec.preview_accepts_select_message(c, False{}) == False{} : Bool}

law preview_problems_bar_hidden_without_chat_and_problems:
  for i: Bool
  {Sec.preview_shows_problems_bar(False{}, False{}, i) == False{} : Bool}

law preview_edit_tab_hidden_without_chat:
  for f: Bool
  {Sec.preview_shows_edit_tab(False{}, f) == False{} : Bool}

law preview_edit_tab_requires_folder:
  for c: Bool
  {Sec.preview_shows_edit_tab(c, False{}) == False{} : Bool}

# --- 17. Native Agent-Generated Media (Image/Audio/Video): Gate & Tool Filter -

law generated_media_over_count_cap_refused:
  for sz: Bool
  for mag: Bool
  for mime: Bool
  for km: Bool
  for src: Sec.GeneratedMediaSource
  for p: Bool
  {Sec.generated_media_allowed(False{}, sz, mag, mime, km, src, p) == False{} : Bool}

law generated_media_over_size_cap_refused:
  for cnt: Bool
  for mag: Bool
  for mime: Bool
  for km: Bool
  for src: Sec.GeneratedMediaSource
  for p: Bool
  {Sec.generated_media_allowed(cnt, False{}, mag, mime, km, src, p) == False{} : Bool}

law generated_media_invalid_magic_refused:
  for cnt: Bool
  for sz: Bool
  for mime: Bool
  for km: Bool
  for src: Sec.GeneratedMediaSource
  for p: Bool
  {Sec.generated_media_allowed(cnt, sz, False{}, mime, km, src, p) == False{} : Bool}

law generated_media_disallowed_mime_refused:
  for cnt: Bool
  for sz: Bool
  for mag: Bool
  for km: Bool
  for src: Sec.GeneratedMediaSource
  for p: Bool
  {Sec.generated_media_allowed(cnt, sz, mag, False{}, km, src, p) == False{} : Bool}

law generated_media_kind_mismatch_refused:
  for cnt: Bool
  for sz: Bool
  for mag: Bool
  for mime: Bool
  for src: Sec.GeneratedMediaSource
  for p: Bool
  {Sec.generated_media_allowed(cnt, sz, mag, mime, False{}, src, p) == False{} : Bool}

law generated_media_file_outside_root_refused:
  for cnt: Bool
  for sz: Bool
  for mag: Bool
  for mime: Bool
  for km: Bool
  {Sec.generated_media_allowed(cnt, sz, mag, mime, km, Sec.MediaFile{}, False{}) == False{} : Bool}

law generated_media_file_in_dot_git_refused:
  for cnt: Bool
  for sz: Bool
  for mag: Bool
  for mime: Bool
  for km: Bool
  for nul: Bool
  for inside: Bool
  for withheld: Bool
  for reg: Bool
  {Sec.generated_media_allowed(cnt, sz, mag, mime, km, Sec.MediaFile{}, Sec.path_allowed_in_root(nul, inside, True{}, withheld, reg)) == False{} : Bool}

law generated_media_file_withheld_refused:
  for cnt: Bool
  for sz: Bool
  for mag: Bool
  for mime: Bool
  for km: Bool
  for nul: Bool
  for inside: Bool
  for git: Bool
  for reg: Bool
  {Sec.generated_media_allowed(cnt, sz, mag, mime, km, Sec.MediaFile{}, Sec.path_allowed_in_root(nul, inside, git, True{}, reg)) == False{} : Bool}

law generated_media_valid_inline_allowed:
  for p: Bool
  {Sec.generated_media_allowed(True{}, True{}, True{}, True{}, True{}, Sec.MediaInline{}, p) == True{} : Bool}

law generated_media_valid_file_allowed:
  {Sec.generated_media_allowed(True{}, True{}, True{}, True{}, True{}, Sec.MediaFile{}, True{}) == True{} : Bool}

law tool_media_read_only_never_emitted:
  for gw: Bool
  {Sec.tool_media_emit_allowed(True{}, gw) == False{} : Bool}

law tool_media_gateway_never_emitted:
  for ro: Bool
  {Sec.tool_media_emit_allowed(ro, True{}) == False{} : Bool}

# --- Background project requirements-brief synthesis & deep-linked notifications ---

law running_brief_synthesis_reused_without_force:
  {Proj.brief_synthesis_start_action(Proj.BriefSynthRunning{}, False{}) == Proj.BriefStartReuse{} : Proj.BriefStartAction}

law forced_brief_synthesis_always_runs:
  for s: Proj.BriefSynthState
  {Proj.brief_synthesis_start_action(s, True{}) == Proj.BriefStartRun{} : Proj.BriefStartAction}

law non_running_brief_synthesis_starts:
  for f: Bool
  {Bool.and(
    Bool.and(
      Proj.is_brief_start_run(Proj.brief_synthesis_start_action(Proj.BriefSynthIdle{}, f)),
      Proj.is_brief_start_run(Proj.brief_synthesis_start_action(Proj.BriefSynthReady{}, f))
    ),
    Proj.is_brief_start_run(Proj.brief_synthesis_start_action(Proj.BriefSynthFailed{}, f))
  ) == True{} : Bool}

law stale_controller_never_commits_brief_synthesis:
  for v: Bool
  for g: Bool
  for p: Bool
  {Proj.brief_synthesis_commit_allowed(False{}, v, g, p) == False{} : Bool}

law stale_version_never_commits_brief_synthesis:
  for c: Bool
  for g: Bool
  for p: Bool
  {Proj.brief_synthesis_commit_allowed(c, False{}, g, p) == False{} : Bool}

law moved_chat_never_commits_brief_synthesis:
  for c: Bool
  for v: Bool
  for p: Bool
  {Proj.brief_synthesis_commit_allowed(c, v, False{}, p) == False{} : Bool}

law inactive_project_never_commits_brief_synthesis:
  for c: Bool
  for v: Bool
  for g: Bool
  {Proj.brief_synthesis_commit_allowed(c, v, g, False{}) == False{} : Bool}

law current_brief_synthesis_commits:
  {Proj.brief_synthesis_commit_allowed(True{}, True{}, True{}, True{}) == True{} : Bool}

law stale_version_drops_held_brief_push:
  for s: Proj.BriefSynthState
  for r: Bool
  {Proj.brief_synthesis_held_push_valid(s, False{}, r) == False{} : Bool}

law idle_or_running_brief_drops_held_push:
  for v: Bool
  for r: Bool
  {Bool.or(
    Proj.brief_synthesis_held_push_valid(Proj.BriefSynthIdle{}, v, r),
    Proj.brief_synthesis_held_push_valid(Proj.BriefSynthRunning{}, v, r)
  ) == False{} : Bool}

law mismatched_brief_outcome_drops_held_push:
  for v: Bool
  {Bool.or(
    Proj.brief_synthesis_held_push_valid(Proj.BriefSynthReady{}, v, False{}),
    Proj.brief_synthesis_held_push_valid(Proj.BriefSynthFailed{}, v, True{})
  ) == False{} : Bool}

law matching_brief_outcome_flushes_held_push:
  {Bool.and(
    Proj.brief_synthesis_held_push_valid(Proj.BriefSynthReady{}, True{}, True{}),
    Proj.brief_synthesis_held_push_valid(Proj.BriefSynthFailed{}, True{}, False{})
  ) == True{} : Bool}

law brief_deep_link_never_autostarts_synthesis:
  for ex: Bool
  for ans: Bool
  {Proj.brief_synthesis_deep_link_autostarts(ex, True{}, ans) == False{} : Bool}

law existing_brief_synthesis_never_autostarts_duplicate:
  for link: Bool
  for ans: Bool
  {Proj.brief_synthesis_deep_link_autostarts(True{}, link, ans) == False{} : Bool}

law unanswered_brief_dialog_never_autostarts_synthesis:
  for ex: Bool
  for link: Bool
  {Proj.brief_synthesis_deep_link_autostarts(ex, link, False{}) == False{} : Bool}

law manual_finalize_without_existing_starts_synthesis:
  {Proj.brief_synthesis_deep_link_autostarts(False{}, False{}, True{}) == True{} : Bool}

law brief_synthesis_rewind_always_idle:
  for s: Proj.BriefSynthState
  {Proj.brief_synthesis_on_rewind(s) == Proj.BriefSynthIdle{} : Proj.BriefSynthState}

law brief_synthesis_rewind_clears_non_idle:
  {Bool.and(
    Bool.and(
      Proj.brief_synthesis_should_clear_on_rewind(Proj.BriefSynthRunning{}),
      Proj.brief_synthesis_should_clear_on_rewind(Proj.BriefSynthReady{})
    ),
    Proj.brief_synthesis_should_clear_on_rewind(Proj.BriefSynthFailed{})
  ) == True{} : Bool}

law brief_synthesis_rewind_idle_noop:
  {Proj.brief_synthesis_should_clear_on_rewind(Proj.BriefSynthIdle{}) == False{} : Bool}

law brief_dialog_closes_when_synthesis_cleared:
  {Proj.brief_dialog_should_close_on_clear(True{}, False{}, False{}, False{}, False{}) == True{} : Bool}

law brief_dialog_stays_open_without_prior_synthesis:
  for hs: Bool
  for sav: Bool
  for stp: Bool
  for man: Bool
  {Proj.brief_dialog_should_close_on_clear(False{}, hs, sav, stp, man) == False{} : Bool}

law brief_dialog_stays_open_while_synthesis_present:
  for had: Bool
  for sav: Bool
  for stp: Bool
  for man: Bool
  {Proj.brief_dialog_should_close_on_clear(had, True{}, sav, stp, man) == False{} : Bool}

law brief_dialog_stays_open_while_saving:
  for had: Bool
  for hs: Bool
  for stp: Bool
  for man: Bool
  {Proj.brief_dialog_should_close_on_clear(had, hs, True{}, stp, man) == False{} : Bool}

law brief_dialog_stays_open_while_stopping:
  for had: Bool
  for hs: Bool
  for sav: Bool
  for man: Bool
  {Proj.brief_dialog_should_close_on_clear(had, hs, sav, True{}, man) == False{} : Bool}

law brief_dialog_stays_open_while_manual:
  for had: Bool
  for hs: Bool
  for sav: Bool
  for stp: Bool
  {Proj.brief_dialog_should_close_on_clear(had, hs, sav, stp, True{}) == False{} : Bool}

# --- Default-disabled telemetry for coding agents and third-party tools ---

law telemetry_default_sets_opt_out:
  {Sec.telemetry_env_outcome(False{}, Sec.TelemetryOptOut{}) == Sec.TelemetrySetDisabled{} : Sec.TelemetryEnvAction}

law telemetry_default_drops_opt_in_override:
  {Sec.telemetry_env_outcome(False{}, Sec.TelemetryOptInOverride{}) == Sec.TelemetryDropVar{} : Sec.TelemetryEnvAction}

law telemetry_never_touches_unrelated_var:
  for enabled: Bool
  {Sec.telemetry_env_outcome(enabled, Sec.TelemetryUnrelated{}) == Sec.TelemetryLeaveAmbient{} : Sec.TelemetryEnvAction}

law telemetry_opt_in_leaves_env_ambient:
  for v: Sec.TelemetryVarKind
  {Sec.telemetry_env_outcome(True{}, v) == Sec.TelemetryLeaveAmbient{} : Sec.TelemetryEnvAction}

law telemetry_cli_flag_never_emitted_when_enabled:
  for known: Bool
  for meets: Bool
  {Sec.telemetry_cli_flag_emitted(True{}, known, meets) == False{} : Bool}

law telemetry_cli_flag_never_emitted_when_version_unknown:
  for enabled: Bool
  for meets: Bool
  {Sec.telemetry_cli_flag_emitted(enabled, False{}, meets) == False{} : Bool}

law telemetry_cli_flag_never_emitted_below_min_version:
  for enabled: Bool
  for known: Bool
  {Sec.telemetry_cli_flag_emitted(enabled, known, False{}) == False{} : Bool}

law telemetry_cli_flag_emitted_when_disabled_and_supported:
  {Sec.telemetry_cli_flag_emitted(False{}, True{}, True{}) == True{} : Bool}

law telemetry_isolated_always_disabled:
  for enabled: Bool
  {Sec.telemetry_config_disabled(enabled, True{}) == True{} : Bool}

law telemetry_default_config_disabled:
  for isolated: Bool
  {Sec.telemetry_config_disabled(False{}, isolated) == True{} : Bool}

# --- Seasonal appearance themes ---

law seasonal_default_enabled_when_unset:
  {Feat.parse_seasonal_enabled(Feat.SeasonValUnset{}) == True{} : Bool}

law seasonal_disabled_when_off:
  {Feat.parse_seasonal_enabled(Feat.SeasonValOff{}) == False{} : Bool}

law seasonal_enabled_on_unknown_value:
  {Feat.parse_seasonal_enabled(Feat.SeasonValOther{}) == True{} : Bool}

law seasonal_disabled_always_none:
  for lang: Feat.SeasonalLang
  for solar: Feat.SolarWindow
  for lunar: Feat.LunarWindow
  for leap: Bool
  {Feat.resolve_seasonal(False{}, lang, solar, lunar, leap) == Feat.SeasonNone{} : Feat.SeasonalTheme}

law seasonal_en_never_shows_lunar_festival:
  for enabled: Bool
  for solar: Feat.SolarWindow
  for lunar: Feat.LunarWindow
  for leap: Bool
  {Feat.is_lunar_festival(Feat.resolve_seasonal(enabled, Feat.SeasonLangEn{}, solar, lunar, leap)) == False{} : Bool}

law seasonal_zh_never_shows_thanksgiving:
  for enabled: Bool
  for solar: Feat.SolarWindow
  for lunar: Feat.LunarWindow
  for leap: Bool
  {Feat.is_thanksgiving_theme(Feat.resolve_seasonal(enabled, Feat.SeasonLangZhTw{}, solar, lunar, leap)) == False{} : Bool}

law seasonal_zh_lny_beats_valentines:
  {Feat.resolve_seasonal(True{}, Feat.SeasonLangZhTw{}, Feat.SolarValentines{}, Feat.LunarNewYearDays{}, False{}) == Feat.SeasonLunarNewYear{} : Feat.SeasonalTheme}

law seasonal_zh_lantern_beats_valentines:
  {Feat.resolve_seasonal(True{}, Feat.SeasonLangZhTw{}, Feat.SolarValentines{}, Feat.LunarLantern{}, False{}) == Feat.SeasonLantern{} : Feat.SeasonalTheme}

law seasonal_en_valentines_on_lny_overlap:
  {Feat.resolve_seasonal(True{}, Feat.SeasonLangEn{}, Feat.SolarValentines{}, Feat.LunarNewYearDays{}, False{}) == Feat.SeasonValentines{} : Feat.SeasonalTheme}

law seasonal_leap_lny_never_lunar_festival:
  for enabled: Bool
  for lang: Feat.SeasonalLang
  for solar: Feat.SolarWindow
  {Feat.is_lunar_festival(Feat.resolve_seasonal(enabled, lang, solar, Feat.LunarNewYearDays{}, True{})) == False{} : Bool}

law seasonal_leap_lantern_never_lunar_festival:
  for enabled: Bool
  for lang: Feat.SeasonalLang
  for solar: Feat.SolarWindow
  {Feat.is_lunar_festival(Feat.resolve_seasonal(enabled, lang, solar, Feat.LunarLantern{}, True{})) == False{} : Bool}

law seasonal_leap_dragon_boat_never_lunar_festival:
  for enabled: Bool
  for lang: Feat.SeasonalLang
  for solar: Feat.SolarWindow
  {Feat.is_lunar_festival(Feat.resolve_seasonal(enabled, lang, solar, Feat.LunarDragonBoat{}, True{})) == False{} : Bool}

law seasonal_leap_mid_autumn_never_lunar_festival:
  for enabled: Bool
  for lang: Feat.SeasonalLang
  for solar: Feat.SolarWindow
  {Feat.is_lunar_festival(Feat.resolve_seasonal(enabled, lang, solar, Feat.LunarMidAutumn{}, True{})) == False{} : Bool}

# --- Project hierarchical progress invariants ---

law project_progress_discovery_never_done:
  for h: Bool
  for st: Bool
  for f: Bool
  for u: Bool
  {Proj.task_progress_done(True{}, h, st, f, u) == False{} : Bool}

law project_progress_held_never_done:
  for d: Bool
  for st: Bool
  for f: Bool
  for u: Bool
  {Proj.task_progress_done(d, True{}, st, f, u) == False{} : Bool}

law project_progress_stalled_never_done:
  for d: Bool
  for h: Bool
  for f: Bool
  for u: Bool
  {Proj.task_progress_done(d, h, True{}, f, u) == False{} : Bool}

law project_progress_unfinished_cards_never_done:
  for d: Bool
  for h: Bool
  for st: Bool
  for f: Bool
  {Proj.task_progress_done(d, h, st, f, True{}) == False{} : Bool}

law project_progress_handed_back_never_done:
  for d: Bool
  for h: Bool
  for st: Bool
  for s: Bool
  for u: Bool
  {Proj.task_progress_done(d, h, st, Proj.task_finished(s, True{}), u) == False{} : Bool}

law project_progress_clean_exec_task_is_done:
  {Proj.task_progress_done(False{}, False{}, False{}, Proj.task_finished(True{}, False{}), False{}) == True{} : Bool}

law project_progress_undone_bucket_never_done:
  for att: Bool
  for act: Bool
  {Proj.is_task_bucket_done(Proj.classify_task_progress(False{}, att, act)) == False{} : Bool}

law project_progress_no_exec_never_complete:
  for all_done: Bool
  for unass: Bool
  for plan: Bool
  {Proj.project_progress_allows_complete(False{}, all_done, unass, plan) == False{} : Bool}

law project_progress_incomplete_task_never_complete:
  for has_exec: Bool
  for unass: Bool
  for plan: Bool
  {Proj.project_progress_allows_complete(has_exec, False{}, unass, plan) == False{} : Bool}

law project_progress_unassigned_card_blocks_complete:
  for has_exec: Bool
  for all_done: Bool
  for plan: Bool
  {Proj.project_progress_allows_complete(has_exec, all_done, True{}, plan) == False{} : Bool}

law project_progress_pending_plan_blocks_complete:
  for has_exec: Bool
  for all_done: Bool
  for unass: Bool
  {Proj.project_progress_allows_complete(has_exec, all_done, unass, True{}) == False{} : Bool}

law project_progress_all_satisfied_allows_complete:
  {Proj.project_progress_allows_complete(True{}, True{}, False{}, False{}) == True{} : Bool}

law project_progress_no_exec_never_active_phase:
  for pw: Bool
  for pp: Bool
  for disc: Bool
  {Proj.is_progress_phase_active(Proj.project_progress_phase(False{}, pw, pp, disc)) == False{} : Bool}

# --- Member character avatars & role costumes (bend/avatars.bend) -----------

law member_avatars_enabled_by_default:
  {Avatars.member_avatars_enabled(False{}, Avatars.SettingUnset{}) == True{} : Bool}

law member_avatars_env_off_disables_when_unset:
  {Avatars.member_avatars_enabled(True{}, Avatars.SettingUnset{}) == False{} : Bool}

law member_avatars_saved_on_overrides_env_off:
  for env_off: Bool
  {Avatars.member_avatars_enabled(env_off, Avatars.SettingOn{}) == True{} : Bool}

law member_avatars_saved_off_overrides_env:
  for env_off: Bool
  {Avatars.member_avatars_enabled(env_off, Avatars.SettingOff{}) == False{} : Bool}

law disabled_member_avatars_hides_art:
  {Avatars.member_avatar_shown(False{}) == False{} : Bool}

law disabled_member_avatars_disables_profile_click:
  for interactive: Bool
  {Avatars.member_profile_clickable(False{}, interactive) == False{} : Bool}

law enabled_interactive_member_profile_is_clickable:
  {Avatars.member_profile_clickable(True{}, True{}) == True{} : Bool}

law non_interactive_member_never_opens_profile:
  for enabled: Bool
  {Avatars.member_profile_clickable(enabled, False{}) == False{} : Bool}

law reduced_motion_disables_modal_animation:
  for enabled: Bool
  {Avatars.modal_animation_active(enabled, True{}) == False{} : Bool}

law disabled_avatars_disables_modal_animation:
  for reduced_motion: Bool
  {Avatars.modal_animation_active(False{}, reduced_motion) == False{} : Bool}

law lead_always_wears_lead_outfit:
  for has_match: Bool
  for plain: Bool
  {Avatars.resolved_outfit_class(True{}, has_match, plain) == Avatars.OutfitLead{} : Avatars.OutfitClass}

law keyword_match_takes_matched_outfit:
  for plain: Bool
  {Avatars.resolved_outfit_class(False{}, True{}, plain) == Avatars.OutfitMatched{} : Avatars.OutfitClass}

law plain_unmatched_member_uses_default_outfit:
  {Avatars.resolved_outfit_class(False{}, False{}, True{}) == Avatars.OutfitDefault{} : Avatars.OutfitClass}

law custom_unmatched_role_uses_fallback_outfit:
  {Avatars.resolved_outfit_class(False{}, False{}, False{}) == Avatars.OutfitRoleFallback{} : Avatars.OutfitClass}

law custom_acp_uses_acp_species:
  {Avatars.species_for_provider(False{}) == Avatars.SpeciesCustomAcp{} : Avatars.SpeciesClass}

law disabled_avatars_never_link_shared_profile:
  for has_profile: Bool
  for inside_link: Bool
  {Avatars.shared_member_profile_linked(False{}, has_profile, inside_link) == False{} : Bool}

law missing_profile_never_links_shared_profile:
  for enabled: Bool
  for inside_link: Bool
  {Avatars.shared_member_profile_linked(enabled, False{}, inside_link) == False{} : Bool}

law nested_link_never_wraps_shared_profile:
  for enabled: Bool
  for has_profile: Bool
  {Avatars.shared_member_profile_linked(enabled, has_profile, True{}) == False{} : Bool}

law enabled_resolved_shared_profile_links:
  {Avatars.shared_member_profile_linked(True{}, True{}, False{}) == True{} : Bool}

law profile_role_body_scrolls_y:
  {Avatars.profile_region_scrolls_y(Avatars.RegionRoleBody{}) == True{} : Bool}

law profile_header_never_scrolls_y:
  {Avatars.profile_region_scrolls_y(Avatars.RegionHeader{}) == False{} : Bool}

law profile_stage_never_scrolls_y:
  {Avatars.profile_region_scrolls_y(Avatars.RegionStage{}) == False{} : Bool}

law profile_meta_never_scrolls_y:
  {Avatars.profile_region_scrolls_y(Avatars.RegionMeta{}) == False{} : Bool}

law profile_role_heading_never_scrolls_y:
  {Avatars.profile_region_scrolls_y(Avatars.RegionRoleHeading{}) == False{} : Bool}

# --- Pausing an added member (bend/member_pause.bend) -----------------------

law paused_member_never_joins_new_team:
  for installed: Bool
  for too_old: Bool
  for usable: Bool
  {MemberPause.member_can_join_new_team(installed, too_old, usable, True{}) == False{} : Bool}

law uninstalled_member_never_joins_new_team:
  for too_old: Bool
  for usable: Bool
  for paused: Bool
  {MemberPause.member_can_join_new_team(False{}, too_old, usable, paused) == False{} : Bool}

law too_old_member_never_joins_new_team:
  for installed: Bool
  for usable: Bool
  for paused: Bool
  {MemberPause.member_can_join_new_team(installed, True{}, usable, paused) == False{} : Bool}

law unusable_member_never_joins_new_team:
  for installed: Bool
  for too_old: Bool
  for paused: Bool
  {MemberPause.member_can_join_new_team(installed, too_old, False{}, paused) == False{} : Bool}

law active_ready_member_can_join_new_team:
  {MemberPause.member_can_join_new_team(True{}, False{}, True{}, False{}) == True{} : Bool}

law paused_member_never_speaks:
  {MemberPause.member_can_speak(True{}) == False{} : Bool}

law resumed_member_can_speak:
  {MemberPause.member_can_speak(False{}) == True{} : Bool}

law paused_lead_never_runs:
  for available: Bool
  {MemberPause.lead_can_run(available, True{}) == False{} : Bool}

law active_available_lead_can_run:
  {MemberPause.lead_can_run(True{}, False{}) == True{} : Bool}

law paused_member_never_newly_assigned:
  {MemberPause.member_can_be_assigned(True{}, False{}) == False{} : Bool}

law existing_paused_member_can_remain_in_team_metadata:
  {MemberPause.member_can_be_assigned(True{}, True{}) == True{} : Bool}

law active_member_always_assignable:
  for same: Bool
  {MemberPause.member_can_be_assigned(False{}, same) == True{} : Bool}

law paused_member_stays_visible_in_overview:
  for ready: Bool
  {MemberPause.member_stays_in_overview(ready, True{}) == True{} : Bool}

law paused_member_overview_is_paused:
  for installed: Bool
  for too_old: Bool
  for usable: Bool
  {MemberPause.member_overview_state(installed, too_old, usable, True{}) == MemberPause.OverviewPaused{} : MemberPause.MemberOverviewState}

law active_ready_member_overview_is_ready:
  {MemberPause.member_overview_state(True{}, False{}, True{}, False{}) == MemberPause.OverviewReady{} : MemberPause.MemberOverviewState}

# --- Folder preview eligibility & collapsible project home goal -------------

law folder_preview_rejects_non_file:
  for e: Sec.FolderPreviewEntry
  for sym: Bool
  for safe: Bool
  {Sec.folder_entry_qualifies(e, False{}, sym, safe) == False{} : Bool}

law folder_preview_rejects_symlink:
  for e: Sec.FolderPreviewEntry
  for is_f: Bool
  for safe: Bool
  {Sec.folder_entry_qualifies(e, is_f, True{}, safe) == False{} : Bool}

law folder_preview_rejects_unsafe_path:
  for e: Sec.FolderPreviewEntry
  for is_f: Bool
  for sym: Bool
  {Sec.folder_entry_qualifies(e, is_f, sym, False{}) == False{} : Bool}

law folder_preview_rejects_other_html:
  for is_f: Bool
  for sym: Bool
  for safe: Bool
  {Sec.folder_entry_qualifies(Sec.EntryOtherHtml{}, is_f, sym, safe) == False{} : Bool}

law folder_preview_rejects_other_file:
  for is_f: Bool
  for sym: Bool
  for safe: Bool
  {Sec.folder_entry_qualifies(Sec.EntryOther{}, is_f, sym, safe) == False{} : Bool}

law folder_preview_accepts_compose:
  {Sec.folder_entry_qualifies(Sec.EntryCompose{}, True{}, False{}, True{}) == True{} : Bool}

law folder_preview_accepts_dockerfile:
  {Sec.folder_entry_qualifies(Sec.EntryDockerfile{}, True{}, False{}, True{}) == True{} : Bool}

law folder_preview_accepts_package_json:
  {Sec.folder_entry_qualifies(Sec.EntryPackageJson{}, True{}, False{}, True{}) == True{} : Bool}

law folder_preview_accepts_index_html:
  {Sec.folder_entry_qualifies(Sec.EntryIndexHtml{}, True{}, False{}, True{}) == True{} : Bool}

law preview_folder_button_hidden_without_preview:
  for p: Bool
  {Sec.preview_shows_folder_button(False{}, p) == False{} : Bool}

law preview_folder_button_hidden_for_ineligible_folder:
  for h: Bool
  {Sec.preview_shows_folder_button(h, False{}) == False{} : Bool}

law preview_folder_button_shown_when_eligible:
  {Sec.preview_shows_folder_button(True{}, True{}) == True{} : Bool}

law project_goal_empty_never_folds:
  for ex: Bool
  for op: Bool
  {Proj.project_goal_folds(False{}, ex, op) == False{} : Bool}

law project_goal_within_lines_never_folds:
  for g: Bool
  for op: Bool
  {Proj.project_goal_folds(g, False{}, op) == False{} : Bool}

law project_goal_opened_never_folds:
  for g: Bool
  for ex: Bool
  {Proj.project_goal_folds(g, ex, True{}) == False{} : Bool}

law project_goal_long_starts_folded:
  {Proj.project_goal_folds(True{}, True{}, False{}) == True{} : Bool}

law project_goal_empty_hides_toggle:
  for ex: Bool
  {Proj.project_goal_shows_toggle(False{}, ex) == False{} : Bool}

law project_goal_within_lines_hides_toggle:
  for g: Bool
  {Proj.project_goal_shows_toggle(g, False{}) == False{} : Bool}

law project_goal_long_shows_toggle:
  {Proj.project_goal_shows_toggle(True{}, True{}) == True{} : Bool}

law project_goal_folded_always_has_toggle:
  for g: Bool
  for ex: Bool
  for op: Bool
  {Bool.or(Bool.not(Proj.project_goal_folds(g, ex, op)), Proj.project_goal_shows_toggle(g, ex)) == True{} : Bool}

# --- Security & Concurrency Audit Invariants ---------------------------------

law card_answer_never_authorizes:
  {Perm.is_user_message_for_approval(Perm.OriginCardAnswer{}) == False{} : Bool}

law ui_reply_never_authorizes:
  {Perm.is_user_message_for_approval(Perm.OriginUiReply{}) == False{} : Bool}

law scheduled_never_resets_wakes_in_a_row:
  for rest: List<&2, Proj.WakeMsg>
  {Proj.wakes_in_a_row(Con{Proj.MsgScheduled{}, rest}) == Proj.wakes_in_a_row(rest) : Nat}

law suggested_never_resets_wakes_in_a_row:
  for rest: List<&2, Proj.WakeMsg>
  {Proj.wakes_in_a_row(Con{Proj.MsgSuggested{}, rest}) == Proj.wakes_in_a_row(rest) : Nat}

law deleted_sender_held_never_delivers:
  for same_group: Bool
  for still_sending: Bool
  {Proj.send_out_delivers(True{}, same_group, still_sending) == False{} : Bool}

law departed_sender_held_never_delivers:
  for deleted: Bool
  for still_sending: Bool
  {Proj.send_out_delivers(deleted, False{}, still_sending) == False{} : Bool}

law sending_sender_held_never_delivers:
  for deleted: Bool
  for same_group: Bool
  {Proj.send_out_delivers(deleted, same_group, True{}) == False{} : Bool}

law review_release_to_sending_checks_cycle:
  {Proj.send_out_checks_cycle(True{}, False{}, Proj.HoldSending{}) == True{} : Bool}

law review_release_to_none_checks_cycle:
  {Proj.send_out_checks_cycle(True{}, False{}, Proj.HoldNone{}) == True{} : Bool}

law cancelled_make_up_timer_never_starts:
  for gen_matches: Bool
  {Dur.make_up_timer_still_claimed(Dur.TimerCancelled{}, gen_matches) == False{} : Bool}

law pending_make_up_timer_never_starts:
  for gen_matches: Bool
  {Dur.make_up_timer_still_claimed(Dur.TimerPending{}, gen_matches) == False{} : Bool}

law fired_make_up_timer_never_starts:
  for gen_matches: Bool
  {Dur.make_up_timer_still_claimed(Dur.TimerFired{}, gen_matches) == False{} : Bool}

law stale_generation_never_fires_claim:
  for status: Dur.TimerStatus
  {Dur.make_up_timer_still_claimed(status, False{}) == False{} : Bool}

law matching_claimed_timer_may_start:
  {Dur.make_up_timer_still_claimed(Dur.TimerClaimed{}, True{}) == True{} : Bool}

law edit_empty_execute_never_auto_allows:
  for is_publish: Bool
  {CustomAcp.custom_acp_edit_execute_allowed(False{}, is_publish) == False{} : Bool}

law edit_publish_never_auto_allows:
  for has_command: Bool
  {CustomAcp.custom_acp_edit_execute_allowed(has_command, True{}) == False{} : Bool}

law edit_ordinary_execute_auto_allows:
  {CustomAcp.custom_acp_edit_execute_allowed(True{}, False{}) == True{} : Bool}

# --- 19. Cost optimization (workspace_index & loopback LLM cost proxy) -------

law workspace_index_off_never_granted:
  for meets_min: Bool
  for has_gw: Bool
  {CostOpt.workspace_index_granted(False{}, meets_min, has_gw) == False{} : Bool}

law workspace_index_below_threshold_never_granted:
  for enabled: Bool
  for has_gw: Bool
  {CostOpt.workspace_index_granted(enabled, False{}, has_gw) == False{} : Bool}

law workspace_index_without_gateway_never_granted:
  for enabled: Bool
  for meets_min: Bool
  {CostOpt.workspace_index_granted(enabled, meets_min, False{}) == False{} : Bool}

law workspace_index_symlink_never_indexed:
  for sens: Bool
  for skip: Bool
  for size: Bool
  for prot: Bool
  {CostOpt.workspace_file_indexable(True{}, sens, skip, size, prot) == False{} : Bool}

law workspace_index_sensitive_never_indexed:
  for sym: Bool
  for skip: Bool
  for size: Bool
  for prot: Bool
  {CostOpt.workspace_file_indexable(sym, True{}, skip, size, prot) == False{} : Bool}

law workspace_index_protected_never_indexed:
  for sym: Bool
  for sens: Bool
  for skip: Bool
  for size: Bool
  {CostOpt.workspace_file_indexable(sym, sens, skip, size, True{}) == False{} : Bool}

law workspace_sql_write_keyword_always_rejected:
  for sel: Bool
  for single: Bool
  for within: Bool
  {CostOpt.workspace_sql_allowed(sel, single, True{}, within) == False{} : Bool}

law workspace_sql_multi_statement_always_rejected:
  for sel: Bool
  for wr: Bool
  for within: Bool
  {CostOpt.workspace_sql_allowed(sel, False{}, wr, within) == False{} : Bool}

law compaction_never_modifies_errors:
  for off: Bool
  for patched: Bool
  for min_c: Bool
  {CostOpt.compaction_may_modify(off, True{}, patched, min_c) == False{} : Bool}

law compaction_never_remodifies_patched_block:
  for off: Bool
  for err: Bool
  for min_c: Bool
  {CostOpt.compaction_may_modify(off, err, True{}, min_c) == False{} : Bool}

law compaction_off_never_modifies:
  for err: Bool
  for patched: Bool
  for min_c: Bool
  {CostOpt.compaction_may_modify(True{}, err, patched, min_c) == False{} : Bool}

law proxy_never_admits_non_loopback_host:
  for has_origin: Bool
  for known: Bool
  {CostOpt.proxy_request_admitted(False{}, has_origin, known) == False{} : Bool}

law proxy_never_admits_browser_origin:
  for loopback: Bool
  for known: Bool
  {CostOpt.proxy_request_admitted(loopback, True{}, known) == False{} : Bool}

law proxy_never_admits_unknown_route:
  for loopback: Bool
  for has_origin: Bool
  {CostOpt.proxy_request_admitted(loopback, has_origin, False{}) == False{} : Bool}

law proxy_route_never_eligible_when_not_ready:
  for custom: Bool
  for first_party: Bool
  for open_api: Bool
  {CostOpt.proxy_route_eligible(False{}, custom, first_party, open_api) == False{} : Bool}

law workspace_index_skip_dir_never_indexed:
  for sym: Bool
  for sens: Bool
  for size: Bool
  for prot: Bool
  {CostOpt.workspace_file_indexable(sym, sens, True{}, size, prot) == False{} : Bool}

law workspace_index_oversized_never_indexed:
  for sym: Bool
  for sens: Bool
  for skip: Bool
  for prot: Bool
  {CostOpt.workspace_file_indexable(sym, sens, skip, False{}, prot) == False{} : Bool}

law workspace_sql_non_select_always_rejected:
  for single: Bool
  for wr: Bool
  for within: Bool
  {CostOpt.workspace_sql_allowed(False{}, single, wr, within) == False{} : Bool}

law workspace_sql_overlong_always_rejected:
  for sel: Bool
  for single: Bool
  for wr: Bool
  {CostOpt.workspace_sql_allowed(sel, single, wr, False{}) == False{} : Bool}

law proxy_route_neither_target_never_eligible:
  for ready: Bool
  {CostOpt.proxy_route_eligible(ready, False{}, False{}, False{}) == False{} : Bool}

law proxy_route_open_api_backend_eligible_when_ready:
  for custom: Bool
  for first_party: Bool
  {CostOpt.proxy_route_eligible(True{}, custom, first_party, True{}) == True{} : Bool}

law proxy_route_supported_first_party_eligible_when_ready:
  for custom: Bool
  for open_api: Bool
  {CostOpt.proxy_route_eligible(True{}, custom, True{}, open_api) == True{} : Bool}

law proxy_passthrough_never_counts_savings:
  for ok: Bool
  for saved: Bool
  {CostOpt.proxy_call_counts_savings(True{}, ok, saved) == False{} : Bool}

law proxy_failed_status_never_counts_savings:
  for pass: Bool
  for saved: Bool
  {CostOpt.proxy_call_counts_savings(pass, False{}, saved) == False{} : Bool}

law proxy_zero_saved_never_counts_savings:
  for pass: Bool
  for ok: Bool
  {CostOpt.proxy_call_counts_savings(pass, ok, False{}) == False{} : Bool}

law proxy_ok_call_with_savings_counts:
  {CostOpt.proxy_call_counts_savings(False{}, True{}, True{}) == True{} : Bool}

law missing_compaction_never_shows_row:
  for saved: Bool
  {CostOpt.compaction_row_shown(False{}, saved) == False{} : Bool}

law zero_compaction_savings_never_shows_row:
  for has: Bool
  {CostOpt.compaction_row_shown(has, False{}) == False{} : Bool}

law positive_compaction_savings_shows_row:
  {CostOpt.compaction_row_shown(True{}, True{}) == True{} : Bool}

law decision_row_never_alters_reported_subtotal:
  for is_compaction: Bool
  {CostOpt.row_counts_in_reported_subtotal(True{}, is_compaction) == False{} : Bool}

law compaction_row_never_alters_reported_subtotal:
  for is_decision: Bool
  {CostOpt.row_counts_in_reported_subtotal(is_decision, True{}) == False{} : Bool}

law billable_row_counts_in_reported_subtotal:
  {CostOpt.row_counts_in_reported_subtotal(False{}, False{}) == True{} : Bool}

law cache_drift_never_claims_stable:
  for has_stable: Bool
  {CostOpt.compaction_cache_stable(has_stable, True{}) == False{} : Bool}

law zero_stable_turns_never_claims_stable:
  for has_drift: Bool
  {CostOpt.compaction_cache_stable(False{}, has_drift) == False{} : Bool}

law stable_without_drift_claims_stable:
  {CostOpt.compaction_cache_stable(True{}, False{}) == True{} : Bool}

# --- Ask the Project (read-only lead Q&A & task routing) --------------------

law project_composer_always_defaults_to_ask_lead:
  for has_tasks: Bool
  for any_active: Bool
  {Proj.default_message_target(has_tasks, any_active) == Proj.TargetAskLead{} : Proj.MessageRecipientKind}

law default_target_never_triggers_idle_broadcast_hint:
  for has_tasks: Bool
  for any_active: Bool
  {Proj.composer_broadcast_idle_hint(Proj.default_message_target(has_tasks, any_active), any_active) == False{} : Bool}

law default_target_never_wakes_task:
  for has_tasks: Bool
  for any_active: Bool
  for recipient_exists: Bool
  {Proj.composer_submit_wakes_task(Proj.default_message_target(has_tasks, any_active), recipient_exists) == False{} : Bool}

law idle_broadcast_always_shows_warning_hint:
  {Proj.composer_broadcast_idle_hint(Proj.TargetAllTasks{}, False{}) == True{} : Bool}

law active_project_never_shows_idle_broadcast_hint:
  for target: Proj.MessageRecipientKind
  {Proj.composer_broadcast_idle_hint(target, True{}) == False{} : Bool}

law ask_lead_never_shows_idle_broadcast_hint:
  for any_active: Bool
  {Proj.composer_broadcast_idle_hint(Proj.TargetAskLead{}, any_active) == False{} : Bool}

law named_task_never_shows_idle_broadcast_hint:
  for any_active: Bool
  {Proj.composer_broadcast_idle_hint(Proj.TargetNamedTask{}, any_active) == False{} : Bool}

law ask_lead_submit_never_wakes_task:
  for recipient_exists: Bool
  {Proj.composer_submit_wakes_task(Proj.TargetAskLead{}, recipient_exists) == False{} : Bool}

law all_tasks_submit_never_wakes_task:
  for recipient_exists: Bool
  {Proj.composer_submit_wakes_task(Proj.TargetAllTasks{}, recipient_exists) == False{} : Bool}

law named_task_submit_requires_existing_target:
  {Proj.composer_submit_wakes_task(Proj.TargetNamedTask{}, False{}) == False{} : Bool}

law named_task_submit_existing_wakes_task:
  {Proj.composer_submit_wakes_task(Proj.TargetNamedTask{}, True{}) == True{} : Bool}

law ask_project_route_refuses_missing_task:
  for is_discovery: Bool
  {Proj.ask_route_target_allowed(False{}, is_discovery) == False{} : Bool}

law ask_project_route_refuses_discovery_task:
  for exists: Bool
  {Proj.ask_route_target_allowed(exists, True{}) == False{} : Bool}

law ask_project_route_allows_existing_execution_task:
  {Proj.ask_route_target_allowed(True{}, False{}) == True{} : Bool}

law ask_route_without_user_confirmation_never_wakes_task:
  for exists: Bool
  for is_discovery: Bool
  {Proj.ask_route_wakes_task(False{}, exists, is_discovery) == False{} : Bool}

law ask_route_missing_task_never_wakes_task:
  for user_confirmed: Bool
  for is_discovery: Bool
  {Proj.ask_route_wakes_task(user_confirmed, False{}, is_discovery) == False{} : Bool}

law ask_route_discovery_never_wakes_task:
  for user_confirmed: Bool
  for exists: Bool
  {Proj.ask_route_wakes_task(user_confirmed, exists, True{}) == False{} : Bool}

law ask_route_confirmed_execution_task_wakes:
  {Proj.ask_route_wakes_task(True{}, True{}, False{}) == True{} : Bool}

law ask_adjustment_without_confirmation_never_starts:
  for has_suggestion: Bool
  for busy: Bool
  {Proj.ask_adjustment_starts_review(False{}, has_suggestion, busy) == False{} : Bool}

law ask_adjustment_without_suggestion_never_starts:
  for confirmed: Bool
  for busy: Bool
  {Proj.ask_adjustment_starts_review(confirmed, False{}, busy) == False{} : Bool}

law ask_adjustment_while_busy_never_starts:
  for confirmed: Bool
  for has_suggestion: Bool
  {Proj.ask_adjustment_starts_review(confirmed, has_suggestion, True{}) == False{} : Bool}

law ask_adjustment_confirmed_idle_starts:
  {Proj.ask_adjustment_starts_review(True{}, True{}, False{}) == True{} : Bool}

law lead_project_message_never_visible_to_tasks:
  for to_user: Bool
  for held: Bool
  for is_self: Bool
  for is_broadcast: Bool
  for targets_thread: Bool
  {Proj.task_message_visible_to_thread(to_user, True{}, held, is_self, is_broadcast, targets_thread) == False{} : Bool}

law user_project_message_never_visible_to_tasks:
  for to_lead: Bool
  for held: Bool
  for is_self: Bool
  for is_broadcast: Bool
  for targets_thread: Bool
  {Proj.task_message_visible_to_thread(True{}, to_lead, held, is_self, is_broadcast, targets_thread) == False{} : Bool}

law held_project_message_never_visible_to_tasks:
  for to_user: Bool
  for to_lead: Bool
  for is_self: Bool
  for is_broadcast: Bool
  for targets_thread: Bool
  {Proj.task_message_visible_to_thread(to_user, to_lead, True{}, is_self, is_broadcast, targets_thread) == False{} : Bool}

law self_project_message_never_visible_to_tasks:
  for to_user: Bool
  for to_lead: Bool
  for held: Bool
  for is_broadcast: Bool
  for targets_thread: Bool
  {Proj.task_message_visible_to_thread(to_user, to_lead, held, True{}, is_broadcast, targets_thread) == False{} : Bool}

law discovery_never_receives_task_message:
  for to_user: Bool
  for to_lead: Bool
  for held: Bool
  for is_self: Bool
  for is_broadcast: Bool
  for targets_thread: Bool
  {Proj.task_message_visible_to_recipient(True{}, to_user, to_lead, held, is_self, is_broadcast, targets_thread) == False{} : Bool}

law project_ask_stale_run_never_commits:
  for not_closing: Bool
  for is_project: Bool
  for streaming: Bool
  {Proj.project_ask_commit_allowed(False{}, not_closing, is_project, streaming) == False{} : Bool}

law project_ask_closing_never_commits:
  for current: Bool
  for is_project: Bool
  for streaming: Bool
  {Proj.project_ask_commit_allowed(current, False{}, is_project, streaming) == False{} : Bool}

law project_ask_demoted_group_never_commits:
  for current: Bool
  for not_closing: Bool
  for streaming: Bool
  {Proj.project_ask_commit_allowed(current, not_closing, False{}, streaming) == False{} : Bool}

law project_ask_resolved_msg_never_commits:
  for current: Bool
  for not_closing: Bool
  for is_project: Bool
  {Proj.project_ask_commit_allowed(current, not_closing, is_project, False{}) == False{} : Bool}

law project_ask_valid_run_commits:
  {Proj.project_ask_commit_allowed(True{}, True{}, True{}, True{}) == True{} : Bool}

law project_ask_streaming_blocks_followup:
  for exists: Bool
  for same_project: Bool
  for paused: Bool
  for closing: Bool
  {Proj.project_ask_can_send(exists, same_project, True{}, paused, closing) == False{} : Bool}

law project_ask_paused_lead_blocks_followup:
  for exists: Bool
  for same_project: Bool
  for streaming: Bool
  for closing: Bool
  {Proj.project_ask_can_send(exists, same_project, streaming, True{}, closing) == False{} : Bool}

law project_ask_cross_project_blocks_followup:
  for exists: Bool
  for streaming: Bool
  for paused: Bool
  for closing: Bool
  {Proj.project_ask_can_send(exists, False{}, streaming, paused, closing) == False{} : Bool}

law project_ask_missing_thread_blocks_followup:
  for same_project: Bool
  for streaming: Bool
  for paused: Bool
  for closing: Bool
  {Proj.project_ask_can_send(False{}, same_project, streaming, paused, closing) == False{} : Bool}

law project_ask_closing_blocks_followup:
  for exists: Bool
  for same_project: Bool
  for streaming: Bool
  for paused: Bool
  {Proj.project_ask_can_send(exists, same_project, streaming, paused, True{}) == False{} : Bool}

law project_ask_valid_followup_can_send:
  {Proj.project_ask_can_send(True{}, True{}, False{}, False{}, False{}) == True{} : Bool}

law project_message_default_sort_is_newest:
  {Proj.default_message_sort() == Proj.MsgSortNewest{} : Proj.MsgSort}

law project_message_newest_higher_ts_first:
  for seq_cmp: Proj.MsgCmp
  {Proj.project_message_time_order(Proj.MsgSortNewest{}, Proj.CmpGt{}, seq_cmp) == Proj.CmpLt{} : Proj.MsgCmp}

law project_message_newest_lower_ts_after:
  for seq_cmp: Proj.MsgCmp
  {Proj.project_message_time_order(Proj.MsgSortNewest{}, Proj.CmpLt{}, seq_cmp) == Proj.CmpGt{} : Proj.MsgCmp}

law project_message_newest_tie_higher_seq_first:
  {Proj.project_message_time_order(Proj.MsgSortNewest{}, Proj.CmpEq{}, Proj.CmpGt{}) == Proj.CmpLt{} : Proj.MsgCmp}

law project_message_oldest_lower_ts_first:
  for seq_cmp: Proj.MsgCmp
  {Proj.project_message_time_order(Proj.MsgSortOldest{}, Proj.CmpLt{}, seq_cmp) == Proj.CmpLt{} : Proj.MsgCmp}

law project_message_oldest_higher_ts_after:
  for seq_cmp: Proj.MsgCmp
  {Proj.project_message_time_order(Proj.MsgSortOldest{}, Proj.CmpGt{}, seq_cmp) == Proj.CmpGt{} : Proj.MsgCmp}

law project_message_oldest_tie_lower_seq_first:
  {Proj.project_message_time_order(Proj.MsgSortOldest{}, Proj.CmpEq{}, Proj.CmpLt{}) == Proj.CmpLt{} : Proj.MsgCmp}

law project_message_equal_ts_and_seq_is_equal:
  for sort: Proj.MsgSort
  {Proj.project_message_time_order(sort, Proj.CmpEq{}, Proj.CmpEq{}) == Proj.CmpEq{} : Proj.MsgCmp}

law project_message_newest_and_oldest_are_reverse:
  for ts_cmp: Proj.MsgCmp
  for seq_cmp: Proj.MsgCmp
  {Proj.project_message_time_order(Proj.MsgSortNewest{}, ts_cmp, seq_cmp) == Proj.flip_cmp(Proj.project_message_time_order(Proj.MsgSortOldest{}, ts_cmp, seq_cmp)) : Proj.MsgCmp}

law project_ask_delta_applies_to_matching_streaming:
  {Proj.project_ask_apply_delta(Proj.AskStreaming{}, True{}) == True{} : Bool}

law project_ask_delta_wrong_id_ignored:
  for status: Proj.AskMsgStatus
  {Proj.project_ask_apply_delta(status, False{}) == False{} : Bool}

law project_ask_delta_never_mutates_done:
  for id_matches: Bool
  {Proj.project_ask_apply_delta(Proj.AskDone{}, id_matches) == False{} : Bool}

law project_ask_delta_never_mutates_error:
  for id_matches: Bool
  {Proj.project_ask_apply_delta(Proj.AskError{}, id_matches) == False{} : Bool}

law project_ask_delta_never_mutates_aborted:
  for id_matches: Bool
  {Proj.project_ask_apply_delta(Proj.AskAborted{}, id_matches) == False{} : Bool}

law project_ask_merge_never_regresses_done:
  for prev_longer: Bool
  {Proj.project_ask_merge_message(Proj.AskDone{}, Proj.AskStreaming{}, prev_longer) == Proj.MergeKeepPrev{} : Proj.AskMergeChoice}

law project_ask_merge_never_regresses_error:
  for prev_longer: Bool
  {Proj.project_ask_merge_message(Proj.AskError{}, Proj.AskStreaming{}, prev_longer) == Proj.MergeKeepPrev{} : Proj.AskMergeChoice}

law project_ask_merge_never_regresses_aborted:
  for prev_longer: Bool
  {Proj.project_ask_merge_message(Proj.AskAborted{}, Proj.AskStreaming{}, prev_longer) == Proj.MergeKeepPrev{} : Proj.AskMergeChoice}

law project_ask_merge_never_shortens_live_stream:
  {Proj.project_ask_merge_message(Proj.AskStreaming{}, Proj.AskStreaming{}, True{}) == Proj.MergeTakeNextKeepPrevText{} : Proj.AskMergeChoice}

law project_ask_merge_accepts_done_transition:
  for prev_longer: Bool
  {Proj.project_ask_merge_message(Proj.AskStreaming{}, Proj.AskDone{}, prev_longer) == Proj.MergeTakeNext{} : Proj.AskMergeChoice}

law project_ask_merge_accepts_error_transition:
  for prev_longer: Bool
  {Proj.project_ask_merge_message(Proj.AskStreaming{}, Proj.AskError{}, prev_longer) == Proj.MergeTakeNext{} : Proj.AskMergeChoice}

law project_ask_merge_accepts_aborted_transition:
  for prev_longer: Bool
  {Proj.project_ask_merge_message(Proj.AskStreaming{}, Proj.AskAborted{}, prev_longer) == Proj.MergeTakeNext{} : Proj.AskMergeChoice}

law project_ask_empty_without_text_or_attachments:
  {Proj.project_ask_has_content(False{}, False{}) == False{} : Bool}

law project_ask_accepts_attachments_only:
  {Proj.project_ask_has_content(False{}, True{}) == True{} : Bool}

law project_ask_accepts_text_only:
  {Proj.project_ask_has_content(True{}, False{}) == True{} : Bool}

law project_ask_edit_requires_existing_thread:
  for same_proj: Bool
  for is_user: Bool
  for streaming: Bool
  for paused: Bool
  for closing: Bool
  for has_content: Bool
  {Proj.project_ask_can_edit(False{}, same_proj, is_user, streaming, paused, closing, has_content) == False{} : Bool}

law project_ask_edit_requires_same_project:
  for exists: Bool
  for is_user: Bool
  for streaming: Bool
  for paused: Bool
  for closing: Bool
  for has_content: Bool
  {Proj.project_ask_can_edit(exists, False{}, is_user, streaming, paused, closing, has_content) == False{} : Bool}

law project_ask_edit_requires_user_message:
  for exists: Bool
  for same_proj: Bool
  for streaming: Bool
  for paused: Bool
  for closing: Bool
  for has_content: Bool
  {Proj.project_ask_can_edit(exists, same_proj, False{}, streaming, paused, closing, has_content) == False{} : Bool}

law project_ask_edit_refuses_while_streaming:
  for exists: Bool
  for same_proj: Bool
  for is_user: Bool
  for paused: Bool
  for closing: Bool
  for has_content: Bool
  {Proj.project_ask_can_edit(exists, same_proj, is_user, True{}, paused, closing, has_content) == False{} : Bool}

law project_ask_edit_refuses_when_lead_paused:
  for exists: Bool
  for same_proj: Bool
  for is_user: Bool
  for streaming: Bool
  for closing: Bool
  for has_content: Bool
  {Proj.project_ask_can_edit(exists, same_proj, is_user, streaming, True{}, closing, has_content) == False{} : Bool}

law project_ask_edit_refuses_when_closing_or_deleting:
  for exists: Bool
  for same_proj: Bool
  for is_user: Bool
  for streaming: Bool
  for paused: Bool
  for has_content: Bool
  {Proj.project_ask_can_edit(exists, same_proj, is_user, streaming, paused, True{}, has_content) == False{} : Bool}

law project_ask_edit_refuses_empty_content:
  for exists: Bool
  for same_proj: Bool
  for is_user: Bool
  for streaming: Bool
  for paused: Bool
  for closing: Bool
  {Proj.project_ask_can_edit(exists, same_proj, is_user, streaming, paused, closing, False{}) == False{} : Bool}

law project_ask_edit_allows_valid_user_message:
  {Proj.project_ask_can_edit(True{}, True{}, True{}, False{}, False{}, False{}, True{}) == True{} : Bool}

law project_ask_uploads_denied_to_other_runs:
  for same_proj: Bool
  for same_thread: Bool
  for has_att: Bool
  {Proj.project_ask_uploads_allowed(False{}, same_proj, same_thread, has_att) == False{} : Bool}

law project_ask_uploads_denied_to_other_projects:
  for is_ask: Bool
  for same_thread: Bool
  for has_att: Bool
  {Proj.project_ask_uploads_allowed(is_ask, False{}, same_thread, has_att) == False{} : Bool}

law project_ask_uploads_denied_to_sibling_threads:
  for is_ask: Bool
  for same_proj: Bool
  for has_att: Bool
  {Proj.project_ask_uploads_allowed(is_ask, same_proj, False{}, has_att) == False{} : Bool}

law project_ask_uploads_denied_without_attachments:
  for is_ask: Bool
  for same_proj: Bool
  for same_thread: Bool
  {Proj.project_ask_uploads_allowed(is_ask, same_proj, same_thread, False{}) == False{} : Bool}

law project_ask_uploads_allowed_only_for_owning_thread_with_attachments:
  {Proj.project_ask_uploads_allowed(True{}, True{}, True{}, True{}) == True{} : Bool}

law project_ask_toolless_disabled_with_uploads:
  for is_sub: Bool
  for has_folder: Bool
  for has_goal: Bool
  {Proj.project_ask_toolless(is_sub, has_folder, has_goal, True{}) == False{} : Bool}

law project_ask_toolless_disabled_with_project_folder:
  for is_sub: Bool
  for has_goal: Bool
  for has_uploads: Bool
  {Proj.project_ask_toolless(is_sub, True{}, has_goal, has_uploads) == False{} : Bool}

law project_ask_toolless_disabled_with_goal_files:
  for is_sub: Bool
  for has_folder: Bool
  for has_uploads: Bool
  {Proj.project_ask_toolless(is_sub, has_folder, True{}, has_uploads) == False{} : Bool}

law project_ask_toolless_enabled_only_for_sub_model_without_files:
  {Proj.project_ask_toolless(True{}, False{}, False{}, False{}) == True{} : Bool}

law project_ask_auto_open_never_for_all_tasks:
  for succeeded: Bool
  for same_session: Bool
  for same_project: Bool
  for has_ask_id: Bool
  {Proj.project_ask_auto_opens_panel(Proj.TargetAllTasks{}, succeeded, same_session, same_project, has_ask_id) == False{} : Bool}

law project_ask_auto_open_never_for_named_task:
  for succeeded: Bool
  for same_session: Bool
  for same_project: Bool
  for has_ask_id: Bool
  {Proj.project_ask_auto_opens_panel(Proj.TargetNamedTask{}, succeeded, same_session, same_project, has_ask_id) == False{} : Bool}

law project_ask_auto_open_never_on_failure:
  for target: Proj.MessageRecipientKind
  for same_session: Bool
  for same_project: Bool
  for has_ask_id: Bool
  {Proj.project_ask_auto_opens_panel(target, False{}, same_session, same_project, has_ask_id) == False{} : Bool}

law project_ask_auto_open_never_across_project_switch:
  for target: Proj.MessageRecipientKind
  for succeeded: Bool
  for same_project: Bool
  for has_ask_id: Bool
  {Proj.project_ask_auto_opens_panel(target, succeeded, False{}, same_project, has_ask_id) == False{} : Bool}

law project_ask_auto_open_requires_same_project:
  for target: Proj.MessageRecipientKind
  for succeeded: Bool
  for same_session: Bool
  for has_ask_id: Bool
  {Proj.project_ask_auto_opens_panel(target, succeeded, same_session, False{}, has_ask_id) == False{} : Bool}

law project_ask_auto_open_requires_ask_id:
  for target: Proj.MessageRecipientKind
  for succeeded: Bool
  for same_session: Bool
  for same_project: Bool
  {Proj.project_ask_auto_opens_panel(target, succeeded, same_session, same_project, False{}) == False{} : Bool}

law project_ask_auto_open_opens_valid_ask:
  {Proj.project_ask_auto_opens_panel(Proj.TargetAskLead{}, True{}, True{}, True{}, True{}) == True{} : Bool}

# --- Global Ask the Lead Member (read-only workspace Q&A & verified routing) ---

law workspace_ask_chat_route_requires_existing:
  for is_proj: Bool
  for has_sched: Bool
  for valid_set: Bool
  for valid_act: Bool
  {Feat.workspace_ask_route_allowed(Feat.WRouteChat{}, False{}, is_proj, has_sched, valid_set, valid_act) == False{} : Bool}

law workspace_ask_chat_route_allows_existing:
  for is_proj: Bool
  for has_sched: Bool
  for valid_set: Bool
  for valid_act: Bool
  {Feat.workspace_ask_route_allowed(Feat.WRouteChat{}, True{}, is_proj, has_sched, valid_set, valid_act) == True{} : Bool}

law workspace_ask_automation_route_requires_existing_and_schedule:
  for target_exists: Bool
  for is_proj: Bool
  for valid_set: Bool
  for valid_act: Bool
  {Feat.workspace_ask_route_allowed(Feat.WRouteAutomation{}, target_exists, is_proj, False{}, valid_set, valid_act) == False{} : Bool}

law workspace_ask_automation_route_refuses_missing_chat:
  for is_proj: Bool
  for has_sched: Bool
  for valid_set: Bool
  for valid_act: Bool
  {Feat.workspace_ask_route_allowed(Feat.WRouteAutomation{}, False{}, is_proj, has_sched, valid_set, valid_act) == False{} : Bool}

law workspace_ask_automation_route_allows_scheduled_existing:
  for is_proj: Bool
  for valid_set: Bool
  for valid_act: Bool
  {Feat.workspace_ask_route_allowed(Feat.WRouteAutomation{}, True{}, is_proj, True{}, valid_set, valid_act) == True{} : Bool}

law workspace_ask_project_route_requires_project_group:
  for target_exists: Bool
  for has_sched: Bool
  for valid_set: Bool
  for valid_act: Bool
  {Feat.workspace_ask_route_allowed(Feat.WRouteProject{}, target_exists, False{}, has_sched, valid_set, valid_act) == False{} : Bool}

law workspace_ask_project_route_refuses_missing_group:
  for is_proj: Bool
  for has_sched: Bool
  for valid_set: Bool
  for valid_act: Bool
  {Feat.workspace_ask_route_allowed(Feat.WRouteProject{}, False{}, is_proj, has_sched, valid_set, valid_act) == False{} : Bool}

law workspace_ask_project_route_allows_project_group:
  for has_sched: Bool
  for valid_set: Bool
  for valid_act: Bool
  {Feat.workspace_ask_route_allowed(Feat.WRouteProject{}, True{}, True{}, has_sched, valid_set, valid_act) == True{} : Bool}

law workspace_ask_settings_route_requires_allowlisted_target:
  for target_exists: Bool
  for is_proj: Bool
  for has_sched: Bool
  for valid_act: Bool
  {Feat.workspace_ask_route_allowed(Feat.WRouteSettings{}, target_exists, is_proj, has_sched, False{}, valid_act) == False{} : Bool}

law workspace_ask_settings_route_allows_allowlisted_target:
  for target_exists: Bool
  for is_proj: Bool
  for has_sched: Bool
  for valid_act: Bool
  {Feat.workspace_ask_route_allowed(Feat.WRouteSettings{}, target_exists, is_proj, has_sched, True{}, valid_act) == True{} : Bool}

law workspace_ask_action_route_requires_allowlisted_target:
  for target_exists: Bool
  for is_proj: Bool
  for has_sched: Bool
  for valid_set: Bool
  {Feat.workspace_ask_route_allowed(Feat.WRouteAction{}, target_exists, is_proj, has_sched, valid_set, False{}) == False{} : Bool}

law workspace_ask_action_route_allows_allowlisted_target:
  for target_exists: Bool
  for is_proj: Bool
  for has_sched: Bool
  for valid_set: Bool
  {Feat.workspace_ask_route_allowed(Feat.WRouteAction{}, target_exists, is_proj, has_sched, valid_set, True{}) == True{} : Bool}

law workspace_ask_scheduled_chat_normalizes_to_automation:
  {Feat.normalize_workspace_route_kind(Feat.WRouteChat{}, True{}) == Feat.WRouteAutomation{} : Feat.WorkspaceRouteKind}

law workspace_ask_unscheduled_chat_stays_chat:
  {Feat.normalize_workspace_route_kind(Feat.WRouteChat{}, False{}) == Feat.WRouteChat{} : Feat.WorkspaceRouteKind}

law workspace_ask_disallowed_route_is_gone:
  for kind: Feat.WorkspaceRouteKind
  for is_modal: Bool
  {Feat.workspace_ask_route_effect(kind, False{}, is_modal) == Feat.WEffectGone{} : Feat.WorkspaceRouteEffect}

law workspace_ask_modal_action_opens_modal:
  {Feat.workspace_ask_route_effect(Feat.WRouteAction{}, True{}, True{}) == Feat.WEffectOpenModal{} : Feat.WorkspaceRouteEffect}

law workspace_ask_navigation_action_navigates:
  {Feat.workspace_ask_route_effect(Feat.WRouteAction{}, True{}, False{}) == Feat.WEffectNavigate{} : Feat.WorkspaceRouteEffect}

law workspace_ask_no_route_effect_wakes:
  for kind: Feat.WorkspaceRouteKind
  for allowed: Bool
  for is_modal: Bool
  {Feat.workspace_route_effect_wakes(Feat.workspace_ask_route_effect(kind, allowed, is_modal)) == False{} : Bool}

law workspace_ask_run_never_attaches_host_files:
  for has_cwds: Bool
  for has_proj: Bool
  for is_sub: Bool
  for has_att: Bool
  {Feat.workspace_ask_policy_attaches_files(Feat.workspace_ask_run_policy(True{}, has_cwds, has_proj, is_sub, has_att)) == False{} : Bool}

law workspace_ask_run_always_read_only:
  for has_cwds: Bool
  for has_proj: Bool
  for is_sub: Bool
  for has_att: Bool
  {Feat.workspace_ask_policy_perm(Feat.workspace_ask_run_policy(True{}, has_cwds, has_proj, is_sub, has_att)) == Perm.ReadOnly{} : Perm.Permission}

law workspace_ask_run_always_fresh_and_data_only:
  for has_cwds: Bool
  for has_proj: Bool
  for is_sub: Bool
  for has_att: Bool
  {Bool.and(Feat.workspace_ask_policy_fresh(Feat.workspace_ask_run_policy(True{}, has_cwds, has_proj, is_sub, has_att)), Feat.workspace_ask_policy_data_only(Feat.workspace_ask_run_policy(True{}, has_cwds, has_proj, is_sub, has_att))) == True{} : Bool}

law workspace_ask_run_toolless_on_sub_model_cli:
  for has_cwds: Bool
  for has_proj: Bool
  {Feat.workspace_ask_policy_toolless(Feat.workspace_ask_run_policy(True{}, has_cwds, has_proj, True{}, False{})) == True{} : Bool}

law workspace_ask_run_enables_readonly_tools_with_attachments:
  for has_cwds: Bool
  for has_proj: Bool
  for is_sub: Bool
  {Feat.workspace_ask_policy_toolless(Feat.workspace_ask_run_policy(True{}, has_cwds, has_proj, is_sub, True{})) == False{} : Bool}

law workspace_ask_run_mounts_uploads_only_when_attached:
  for has_cwds: Bool
  for has_proj: Bool
  for is_sub: Bool
  for has_att: Bool
  {Feat.workspace_ask_policy_attaches_uploads(Feat.workspace_ask_run_policy(True{}, has_cwds, has_proj, is_sub, has_att)) == has_att : Bool}

law non_workspace_draft_never_mounts_workspace_uploads:
  for has_cwds: Bool
  for has_proj: Bool
  for is_sub: Bool
  for has_att: Bool
  {Feat.workspace_ask_policy_attaches_uploads(Feat.workspace_ask_run_policy(False{}, has_cwds, has_proj, is_sub, has_att)) == False{} : Bool}

law non_workspace_draft_may_attach_project_files:
  for has_cwds: Bool
  for is_sub: Bool
  for has_att: Bool
  {Feat.workspace_ask_policy_attaches_files(Feat.workspace_ask_run_policy(False{}, has_cwds, True{}, is_sub, has_att)) == True{} : Bool}

law workspace_ask_empty_without_text_or_attachments:
  {Feat.workspace_ask_has_content(False{}, False{}) == False{} : Bool}

law workspace_ask_accepts_attachments_only:
  {Feat.workspace_ask_has_content(False{}, True{}) == True{} : Bool}

law workspace_ask_accepts_text_only:
  {Feat.workspace_ask_has_content(True{}, False{}) == True{} : Bool}

law workspace_ask_uploads_denied_to_other_runs:
  for has_att: Bool
  {Feat.workspace_ask_uploads_allowed(False{}, has_att) == False{} : Bool}

law workspace_ask_uploads_denied_without_attachments:
  {Feat.workspace_ask_uploads_allowed(True{}, False{}) == False{} : Bool}

law workspace_ask_uploads_allowed_only_for_workspace_ask_with_attachments:
  {Feat.workspace_ask_uploads_allowed(True{}, True{}) == True{} : Bool}

# --- Voice output (TTS, spoken layering, secret scrubbing & oral briefings) -

law tts_secret_card_never_spoken:
  for depth: VoiceOut.SpeechDepth
  {VoiceOut.tts_segment_spoken(VoiceOut.LayerSecretAct{}, depth) == False{} : Bool}

law tts_thinking_never_spoken:
  for depth: VoiceOut.SpeechDepth
  {VoiceOut.tts_segment_spoken(VoiceOut.LayerThinking{}, depth) == False{} : Bool}

law tts_non_secret_act_always_spoken:
  for depth: VoiceOut.SpeechDepth
  {VoiceOut.tts_segment_spoken(VoiceOut.LayerAct{}, depth) == True{} : Bool}

law tts_know_always_spoken:
  for depth: VoiceOut.SpeechDepth
  {VoiceOut.tts_segment_spoken(VoiceOut.LayerKnow{}, depth) == True{} : Bool}

law tts_detail_hidden_in_focus:
  {VoiceOut.tts_segment_spoken(VoiceOut.LayerDetail{}, VoiceOut.DepthFocus{}) == False{} : Bool}

law tts_detail_spoken_in_full:
  {VoiceOut.tts_segment_spoken(VoiceOut.LayerDetail{}, VoiceOut.DepthFull{}) == True{} : Bool}

law tts_cloud_never_sends_secrets:
  for mode: VoiceOut.TtsMode
  for ready: Bool
  for has_text: Bool
  for within_limit: Bool
  for from_card: Bool
  {VoiceOut.tts_cloud_may_send(mode, ready, has_text, within_limit, True{}, from_card) == False{} : Bool}

law tts_cloud_never_sends_secret_card:
  for mode: VoiceOut.TtsMode
  for ready: Bool
  for has_text: Bool
  for within_limit: Bool
  for has_secret: Bool
  {VoiceOut.tts_cloud_may_send(mode, ready, has_text, within_limit, has_secret, True{}) == False{} : Bool}

law tts_cloud_never_sends_outside_cloud_mode:
  for ready: Bool
  for has_text: Bool
  for within_limit: Bool
  for has_secret: Bool
  for from_card: Bool
  {Bool.and(
    Bool.not(VoiceOut.tts_cloud_may_send(VoiceOut.TtsBrowser{}, ready, has_text, within_limit, has_secret, from_card)),
    Bool.not(VoiceOut.tts_cloud_may_send(VoiceOut.TtsLocal{}, ready, has_text, within_limit, has_secret, from_card))
  ) == True{} : Bool}

law tts_cloud_refuses_unready_or_over_limit:
  for has_text: Bool
  for has_secret: Bool
  for from_card: Bool
  {Bool.and(
    Bool.not(VoiceOut.tts_cloud_may_send(VoiceOut.TtsCloud{}, False{}, has_text, True{}, has_secret, from_card)),
    Bool.not(VoiceOut.tts_cloud_may_send(VoiceOut.TtsCloud{}, True{}, has_text, False{}, has_secret, from_card))
  ) == True{} : Bool}

law tts_install_refuses_provided:
  for busy: Bool
  for supported: Bool
  {VoiceOut.tts_install_gate(True{}, busy, supported) == VoiceOut.TtsInstallRefuseProvided{} : VoiceOut.TtsInstallOutcome}

law tts_install_refuses_busy:
  for supported: Bool
  {VoiceOut.tts_install_gate(False{}, True{}, supported) == VoiceOut.TtsInstallRefuseBusy{} : VoiceOut.TtsInstallOutcome}

law tts_install_publish_requires_sha256:
  for dl: Bool
  for ex: Bool
  for pr: Bool
  for nc: Bool
  {VoiceOut.tts_install_may_publish(dl, False{}, ex, pr, nc) == False{} : Bool}

law tts_install_publish_requires_not_cancelled:
  for dl: Bool
  for sha: Bool
  for ex: Bool
  for pr: Bool
  {VoiceOut.tts_install_may_publish(dl, sha, ex, pr, False{}) == False{} : Bool}

law tts_autoplay_never_runs_when_off:
  for fa: Bool
  for fin: Bool
  for np: Bool
  for ht: Bool
  for cap: Bool
  {VoiceOut.tts_may_autoplay(False{}, fa, fin, np, ht, cap) == False{} : Bool}

law tts_autoplay_never_runs_during_capture:
  for ar: Bool
  for fa: Bool
  for fin: Bool
  for np: Bool
  for ht: Bool
  {VoiceOut.tts_may_autoplay(ar, fa, fin, np, ht, True{}) == False{} : Bool}

law tts_autoplay_never_reads_user_or_pass:
  for ar: Bool
  for fin: Bool
  for ht: Bool
  for cap: Bool
  {Bool.and(
    Bool.not(VoiceOut.tts_may_autoplay(ar, False{}, fin, True{}, ht, cap)),
    Bool.not(VoiceOut.tts_may_autoplay(ar, True{}, fin, False{}, ht, cap))
  ) == True{} : Bool}

law tts_capture_pauses_active_playback:
  {VoiceOut.tts_playback_on_capture(True{}, True{}) == VoiceOut.PlaybackPause{} : VoiceOut.PlaybackOnCapture}

law tts_briefing_empty_when_no_content:
  for ready: Bool
  for scrubbed: Bool
  {VoiceOut.tts_briefing_route(False{}, ready, scrubbed) == VoiceOut.BriefingEmpty{} : VoiceOut.BriefingOutcome}

law tts_briefing_never_calls_llm_unscrubbed:
  for ready: Bool
  {VoiceOut.tts_briefing_route(True{}, ready, False{}) == VoiceOut.BriefingDigestFallback{} : VoiceOut.BriefingOutcome}

law tts_briefing_falls_back_without_model:
  for scrubbed: Bool
  {VoiceOut.tts_briefing_route(True{}, False{}, scrubbed) == VoiceOut.BriefingDigestFallback{} : VoiceOut.BriefingOutcome}

law tts_warmup_only_in_local_when_ready:
  for inst: Bool
  for warming: Bool
  for fresh: Bool
  for force: Bool
  {Bool.and(
    Bool.and(
      Bool.not(VoiceOut.tts_warmup_should_run(VoiceOut.TtsBrowser{}, True{}, inst, warming, fresh, force)),
      Bool.not(VoiceOut.tts_warmup_should_run(VoiceOut.TtsCloud{}, True{}, inst, warming, fresh, force))
    ),
    Bool.and(
      Bool.not(VoiceOut.tts_warmup_should_run(VoiceOut.TtsLocal{}, False{}, inst, warming, fresh, force)),
      Bool.not(VoiceOut.tts_warmup_should_run(VoiceOut.TtsLocal{}, True{}, True{}, warming, fresh, force))
    )
  ) == True{} : Bool}

law tts_warmup_skips_when_fresh_or_busy:
  for warming: Bool
  for fresh: Bool
  {Bool.and(
    Bool.not(VoiceOut.tts_warmup_should_run(VoiceOut.TtsLocal{}, True{}, False{}, True{}, fresh, False{})),
    Bool.not(VoiceOut.tts_warmup_should_run(VoiceOut.TtsLocal{}, True{}, False{}, warming, True{}, False{}))
  ) == True{} : Bool}

law tts_worker_requires_relay_engine:
  for has_lib: Bool
  for has_python: Bool
  for healthy: Bool
  {VoiceOut.tts_local_exec_route(False{}, has_lib, has_python, healthy) == VoiceOut.LocalCli{} : VoiceOut.LocalExecRoute}

law tts_worker_falls_back_when_unhealthy_or_missing:
  for a: Bool
  for b: Bool
  {Bool.and(
    Bool.and(
      VoiceOut.is_local_cli(VoiceOut.tts_local_exec_route(True{}, False{}, a, b)),
      VoiceOut.is_local_cli(VoiceOut.tts_local_exec_route(True{}, a, False{}, b))
    ),
    VoiceOut.is_local_cli(VoiceOut.tts_local_exec_route(True{}, a, b, False{}))
  ) == True{} : Bool}

law tts_timeout_never_generic_failure:
  for exit_ok: Bool
  for has_output: Bool
  {VoiceOut.tts_local_failure_kind(False{}, True{}, exit_ok, has_output) == VoiceOut.LocalTimeout{} : VoiceOut.LocalFailureKind}

law tts_ok_requires_exit_and_output:
  for x: Bool
  {Bool.and(
    VoiceOut.is_local_failed(VoiceOut.tts_local_failure_kind(False{}, False{}, False{}, x)),
    VoiceOut.is_local_failed(VoiceOut.tts_local_failure_kind(False{}, False{}, x, False{}))
  ) == True{} : Bool}

law tts_backend_cpu_pref_always_cpu:
  for apple: Bool
  for cuda: Bool
  for mlx_i: Bool
  for cuda_i: Bool
  for cpu_i: Bool
  for py: Bool
  {VoiceOut.tts_select_local_backend(VoiceOut.BackendCpuPref{}, apple, cuda, mlx_i, cuda_i, cpu_i, py) == VoiceOut.BackendCpu{} : VoiceOut.LocalBackendId}

law tts_backend_mlx_only_apple_silicon:
  for pref: VoiceOut.LocalBackendPref
  for cuda: Bool
  for mlx_i: Bool
  for cuda_i: Bool
  for cpu_i: Bool
  for py: Bool
  {Bool.not(VoiceOut.is_backend_mlx(VoiceOut.tts_select_local_backend(pref, False{}, cuda, mlx_i, cuda_i, cpu_i, py))) == True{} : Bool}

law tts_backend_cuda_only_linux_cuda:
  for pref: VoiceOut.LocalBackendPref
  for apple: Bool
  for mlx_i: Bool
  for cuda_i: Bool
  for cpu_i: Bool
  for py: Bool
  {Bool.not(VoiceOut.is_backend_cuda(VoiceOut.tts_select_local_backend(pref, apple, False{}, mlx_i, cuda_i, cpu_i, py))) == True{} : Bool}

law tts_backend_auto_prefers_installed_gpu:
  for cpu_i: Bool
  for py: Bool
  {Bool.and(
    VoiceOut.is_backend_mlx(VoiceOut.tts_select_local_backend(VoiceOut.BackendAuto{}, True{}, False{}, True{}, False{}, cpu_i, py)),
    VoiceOut.is_backend_cuda(VoiceOut.tts_select_local_backend(VoiceOut.BackendAuto{}, False{}, True{}, False{}, True{}, cpu_i, py))
  ) == True{} : Bool}

law tts_backend_mlx_requires_install_or_python:
  for pref: VoiceOut.LocalBackendPref
  for apple: Bool
  for cuda: Bool
  for cuda_i: Bool
  for cpu_i: Bool
  {Bool.not(VoiceOut.is_backend_mlx(VoiceOut.tts_select_local_backend(pref, apple, cuda, False{}, cuda_i, cpu_i, False{}))) == True{} : Bool}

law tts_backend_auto_keeps_installed_cpu:
  for apple: Bool
  for cuda: Bool
  for py: Bool
  {VoiceOut.tts_select_local_backend(VoiceOut.BackendAuto{}, apple, cuda, False{}, False{}, True{}, py) == VoiceOut.BackendCpu{} : VoiceOut.LocalBackendId}

law tts_cuda_wheel_unsupported_platform_none:
  for ver: VoiceOut.CudaVerBand
  {Bool.and(
    Bool.and(
      VoiceOut.is_wheel_none(VoiceOut.tts_cuda_wheel_tag(VoiceOut.PlatDarwinArm64{}, ver)),
      VoiceOut.is_wheel_none(VoiceOut.tts_cuda_wheel_tag(VoiceOut.PlatDarwinX64{}, ver))
    ),
    VoiceOut.is_wheel_none(VoiceOut.tts_cuda_wheel_tag(VoiceOut.PlatWinArm64{}, ver))
  ) == True{} : Bool}

law tts_cuda_wheel_below_12_1_none:
  for plat: VoiceOut.TtsPlatform
  {VoiceOut.tts_cuda_wheel_tag(plat, VoiceOut.CudaBelow12_1{}) == VoiceOut.WheelNone{} : VoiceOut.CudaWheelTag}

law tts_cuda_arm64_no_legacy_wheels:
  {Bool.and(
    VoiceOut.is_wheel_none(VoiceOut.tts_cuda_wheel_tag(VoiceOut.PlatLinuxArm64{}, VoiceOut.Cuda12_1{})),
    VoiceOut.is_wheel_none(VoiceOut.tts_cuda_wheel_tag(VoiceOut.PlatLinuxArm64{}, VoiceOut.Cuda12_4{}))
  ) == True{} : Bool}

law tts_cuda_13_uses_cu130:
  {Bool.and(
    Bool.and(
      VoiceOut.is_wheel_cu130(VoiceOut.tts_cuda_wheel_tag(VoiceOut.PlatLinuxX64{}, VoiceOut.Cuda13Plus{})),
      VoiceOut.is_wheel_cu130(VoiceOut.tts_cuda_wheel_tag(VoiceOut.PlatLinuxArm64{}, VoiceOut.Cuda13Plus{}))
    ),
    VoiceOut.is_wheel_cu130(VoiceOut.tts_cuda_wheel_tag(VoiceOut.PlatWinX64{}, VoiceOut.Cuda13Plus{}))
  ) == True{} : Bool}

law tts_cuda_memory_discrete_takes_precedence:
  for plat: VoiceOut.TtsPlatform
  for unified_na: Bool
  {VoiceOut.tts_cuda_memory_source(plat, True{}, unified_na) == VoiceOut.MemDiscreteVram{} : VoiceOut.CudaMemSource}

law tts_cuda_memory_x64_never_unified:
  for has_vram: Bool
  for unified_na: Bool
  {Bool.and(
    Bool.not(VoiceOut.is_mem_unified_ram(VoiceOut.tts_cuda_memory_source(VoiceOut.PlatLinuxX64{}, has_vram, unified_na))),
    Bool.not(VoiceOut.is_mem_unified_ram(VoiceOut.tts_cuda_memory_source(VoiceOut.PlatWinX64{}, has_vram, unified_na)))
  ) == True{} : Bool}

law tts_cuda_memory_arm64_unified_fallback:
  {VoiceOut.tts_cuda_memory_source(VoiceOut.PlatLinuxArm64{}, False{}, True{}) == VoiceOut.MemUnifiedRam{} : VoiceOut.CudaMemSource}

law tts_cuda_memory_arm64_without_na_unknown:
  {VoiceOut.tts_cuda_memory_source(VoiceOut.PlatLinuxArm64{}, False{}, False{}) == VoiceOut.MemUnknown{} : VoiceOut.CudaMemSource}

# --- Ask the lead member (background panel & streaming) ---------------------

law workspace_ask_refuses_while_streaming:
  for lead_paused: Bool
  for closing: Bool
  {Feat.workspace_ask_can_send(True{}, lead_paused, closing) == False{} : Bool}

law workspace_ask_refuses_when_lead_paused:
  for is_streaming: Bool
  for closing: Bool
  {Feat.workspace_ask_can_send(is_streaming, True{}, closing) == False{} : Bool}

law workspace_ask_refuses_when_closing:
  for is_streaming: Bool
  for lead_paused: Bool
  {Feat.workspace_ask_can_send(is_streaming, lead_paused, True{}) == False{} : Bool}

law workspace_ask_allows_when_ready:
  {Feat.workspace_ask_can_send(False{}, False{}, False{}) == True{} : Bool}

law workspace_ask_stale_run_never_commits:
  for not_closing: Bool
  for msg_streaming: Bool
  {Feat.workspace_ask_commit_allowed(False{}, not_closing, msg_streaming) == False{} : Bool}

law workspace_ask_stopped_message_never_commits:
  for is_current: Bool
  for not_closing: Bool
  {Feat.workspace_ask_commit_allowed(is_current, not_closing, False{}) == False{} : Bool}

law workspace_ask_closing_never_commits:
  for is_current: Bool
  for msg_streaming: Bool
  {Feat.workspace_ask_commit_allowed(is_current, False{}, msg_streaming) == False{} : Bool}

law workspace_ask_active_streaming_commits:
  {Feat.workspace_ask_commit_allowed(True{}, True{}, True{}) == True{} : Bool}

law workspace_ask_button_running_dominates:
  for latest: Feat.WorkspaceAskLatestUnread
  {Feat.workspace_ask_button_status(True{}, latest) == Feat.WAskBtnRunning{} : Feat.WorkspaceAskButtonState}

law workspace_ask_button_unread_when_idle_with_reply:
  {Feat.workspace_ask_button_status(False{}, Feat.WAskUnreadReply{}) == Feat.WAskBtnUnread{} : Feat.WorkspaceAskButtonState}

law workspace_ask_button_error_when_idle_with_error:
  {Feat.workspace_ask_button_status(False{}, Feat.WAskUnreadError{}) == Feat.WAskBtnError{} : Feat.WorkspaceAskButtonState}

law workspace_ask_button_idle_when_clean:
  {Feat.workspace_ask_button_status(False{}, Feat.WAskUnreadNone{}) == Feat.WAskBtnIdle{} : Feat.WorkspaceAskButtonState}

# --- Tailscale pairing QR origin & route ------------------------------------

law phone_origin_requires_https:
  for ts: Bool
  for path: Bool
  for port: Bool
  for allow: Bool
  {Sec.phone_origin_allowed(False{}, ts, path, port, allow) == False{} : Bool}

law phone_origin_requires_ts_net:
  for https: Bool
  for path: Bool
  for port: Bool
  for allow: Bool
  {Sec.phone_origin_allowed(https, False{}, path, port, allow) == False{} : Bool}

law phone_origin_rejects_path_or_creds:
  for https: Bool
  for ts: Bool
  for port: Bool
  for allow: Bool
  {Sec.phone_origin_allowed(https, ts, True{}, port, allow) == False{} : Bool}

law phone_origin_requires_valid_port:
  for https: Bool
  for ts: Bool
  for path: Bool
  for allow: Bool
  {Sec.phone_origin_allowed(https, ts, path, False{}, allow) == False{} : Bool}

law phone_origin_requires_allowlist:
  for https: Bool
  for ts: Bool
  for path: Bool
  for port: Bool
  {Sec.phone_origin_allowed(https, ts, path, port, False{}) == False{} : Bool}

law phone_origin_allows_valid_entry:
  {Sec.phone_origin_allowed(True{}, True{}, False{}, True{}, True{}) == True{} : Bool}

law tailscale_serve_rejects_funnel:
  for http_tcp: Bool
  for other: Bool
  for target: Bool
  {Sec.tailscale_serve_entry_allowed(True{}, http_tcp, other, target) == False{} : Bool}

law tailscale_serve_rejects_http_or_tcp_forward:
  for funnel: Bool
  for other: Bool
  for target: Bool
  {Sec.tailscale_serve_entry_allowed(funnel, True{}, other, target) == False{} : Bool}

law tailscale_serve_rejects_other_handlers:
  for funnel: Bool
  for http_tcp: Bool
  for target: Bool
  {Sec.tailscale_serve_entry_allowed(funnel, http_tcp, True{}, target) == False{} : Bool}

law tailscale_serve_requires_target_port:
  for funnel: Bool
  for http_tcp: Bool
  for other: Bool
  {Sec.tailscale_serve_entry_allowed(funnel, http_tcp, other, False{}) == False{} : Bool}

law tailscale_serve_allows_private_root_proxy:
  {Sec.tailscale_serve_entry_allowed(False{}, False{}, False{}, True{}) == True{} : Bool}

law phone_address_route_none_without_ts_net_host:
  for has_parent: Bool
  {Sec.phone_address_route(False{}, has_parent) == Sec.PhoneRouteNone{} : Sec.PhoneAddressRoute}

law phone_address_route_uses_desktop_parent_when_present:
  {Sec.phone_address_route(True{}, True{}) == Sec.PhoneRouteDesktopParent{} : Sec.PhoneAddressRoute}

law phone_address_route_uses_local_tailscale_without_parent:
  {Sec.phone_address_route(True{}, False{}) == Sec.PhoneRouteLocalTailscale{} : Sec.PhoneAddressRoute}

# --- Windows Certum SimplySign Automated Code Signing -----------------------

law win_signing_empty_config_disables:
  for alias_valid: Bool
  for secrets_valid: Bool
  for card_valid: Bool
  {Sec.win_signing_config_outcome(False{}, alias_valid, False{}, secrets_valid, card_valid) == Sec.WinSignDisabled{} : Sec.WinSignConfigOutcome}

law win_signing_partial_config_without_alias_errors:
  for alias_valid: Bool
  for secrets_valid: Bool
  for card_valid: Bool
  {Sec.win_signing_config_outcome(False{}, alias_valid, True{}, secrets_valid, card_valid) == Sec.WinSignConfigError{} : Sec.WinSignConfigOutcome}

law win_signing_invalid_alias_errors:
  for has_other: Bool
  for secrets_valid: Bool
  for card_valid: Bool
  {Sec.win_signing_config_outcome(True{}, False{}, has_other, secrets_valid, card_valid) == Sec.WinSignConfigError{} : Sec.WinSignConfigOutcome}

law win_signing_invalid_secrets_errors:
  for has_other: Bool
  for alias_valid: Bool
  for card_valid: Bool
  {Sec.win_signing_config_outcome(True{}, alias_valid, has_other, False{}, card_valid) == Sec.WinSignConfigError{} : Sec.WinSignConfigOutcome}

law win_signing_invalid_card_errors:
  for has_other: Bool
  for alias_valid: Bool
  for secrets_valid: Bool
  {Sec.win_signing_config_outcome(True{}, alias_valid, has_other, secrets_valid, False{}) == Sec.WinSignConfigError{} : Sec.WinSignConfigOutcome}

law win_signing_valid_config_configures:
  for has_other: Bool
  {Sec.win_signing_config_outcome(True{}, True{}, has_other, True{}, True{}) == Sec.WinSignConfigured{} : Sec.WinSignConfigOutcome}

law win_signing_never_runs_on_prerelease:
  for cfg: Sec.WinSignConfigOutcome
  {Sec.win_signing_runs(cfg, True{}) == False{} : Bool}

law win_signing_never_runs_when_disabled:
  for pre: Bool
  {Sec.win_signing_runs(Sec.WinSignDisabled{}, pre) == False{} : Bool}

law win_signing_never_runs_on_config_error:
  for pre: Bool
  {Sec.win_signing_runs(Sec.WinSignConfigError{}, pre) == False{} : Bool}

law win_signing_runs_on_configured_final_release:
  {Sec.win_signing_runs(Sec.WinSignConfigured{}, False{}) == True{} : Bool}

law release_blocks_when_win_signing_enabled_and_not_succeeded:
  for skipped: Bool
  {Sec.release_win_signing_ok(True{}, False{}, skipped) == False{} : Bool}

law release_allows_when_win_signing_enabled_and_succeeded:
  for skipped: Bool
  {Sec.release_win_signing_ok(True{}, True{}, skipped) == True{} : Bool}

law release_blocks_when_win_signing_disabled_and_failed:
  {Sec.release_win_signing_ok(False{}, False{}, False{}) == False{} : Bool}

law release_allows_when_win_signing_disabled_and_skipped:
  {Sec.release_win_signing_ok(False{}, False{}, True{}) == True{} : Bool}

law certum_secrets_never_in_npm_jobs:
  {Sec.certum_secrets_allowed_in_job(Sec.JobRunsNpm{}) == False{} : Bool}

law certum_secrets_never_in_other_jobs:
  {Sec.certum_secrets_allowed_in_job(Sec.JobOther{}) == False{} : Bool}

law signed_win_app_rejects_unsigned_update:
  for signer_matches: Bool
  {Sec.win_update_allowed(Sec.WinCurValid{}, False{}, signer_matches) == False{} : Bool}

law signed_win_app_rejects_mismatched_signer:
  for installer_valid: Bool
  {Sec.win_update_allowed(Sec.WinCurValid{}, installer_valid, False{}) == False{} : Bool}

law tampered_win_app_fails_closed:
  for installer_valid: Bool
  for signer_matches: Bool
  {Sec.win_update_allowed(Sec.WinCurInvalid{}, installer_valid, signer_matches) == False{} : Bool}

law signed_win_app_accepts_matching_valid_update:
  {Sec.win_update_allowed(Sec.WinCurValid{}, True{}, True{}) == True{} : Bool}

law unsigned_win_app_upgrades_seamlessly:
  for installer_valid: Bool
  for signer_matches: Bool
  {Sec.win_update_allowed(Sec.WinCurNotSigned{}, installer_valid, signer_matches) == True{} : Bool}

# --- Desktop icons & Windows WSL transient install retry --------------------

law desktop_ico_small_frames_are_always_dib:
  {DeskIcons.ico_entry_encoding(False{}) == DeskIcons.EncDib{} : DeskIcons.IcoEncoding}

law desktop_ico_256_frame_is_png:
  {DeskIcons.ico_entry_encoding(True{}) == DeskIcons.EncPng{} : DeskIcons.IcoEncoding}

law desktop_darwin_never_sets_window_icon:
  for ico_on_disk: Bool
  {DeskIcons.window_icon_kind(DeskIcons.PlatDarwin{}, ico_on_disk) == DeskIcons.WinIconNone{} : DeskIcons.WindowIconKind}

law desktop_windows_prefers_ico_outside_asar:
  {DeskIcons.window_icon_kind(DeskIcons.PlatWin32{}, True{}) == DeskIcons.WinIconIco{} : DeskIcons.WindowIconKind}

law desktop_windows_falls_back_to_png_without_ico:
  {DeskIcons.window_icon_kind(DeskIcons.PlatWin32{}, False{}) == DeskIcons.WinIconPng{} : DeskIcons.WindowIconKind}

law desktop_linux_always_uses_png_window_icon:
  for ico_on_disk: Bool
  {DeskIcons.window_icon_kind(DeskIcons.PlatLinux{}, ico_on_disk) == DeskIcons.WinIconPng{} : DeskIcons.WindowIconKind}

law desktop_darwin_uses_template_tray_icon:
  {DeskIcons.tray_icon_kind(DeskIcons.PlatDarwin{}) == DeskIcons.TrayTemplate{} : DeskIcons.TrayIconKind}

law desktop_windows_uses_color_tray_icon:
  {DeskIcons.tray_icon_kind(DeskIcons.PlatWin32{}) == DeskIcons.TrayColor{} : DeskIcons.TrayIconKind}

law desktop_linux_uses_color_tray_icon:
  {DeskIcons.tray_icon_kind(DeskIcons.PlatLinux{}) == DeskIcons.TrayColor{} : DeskIcons.TrayIconKind}

law desktop_packaged_icons_valid_when_complete:
  {Bool.and(DeskIcons.packaged_icons_valid(DeskIcons.PlatDarwin{}, True{}, True{}, False{}), Bool.and(DeskIcons.packaged_icons_valid(DeskIcons.PlatWin32{}, True{}, True{}, False{}), DeskIcons.packaged_icons_valid(DeskIcons.PlatLinux{}, True{}, True{}, True{}))) == True{} : Bool}

law desktop_packaged_icons_require_runtime_pngs:
  for plat: DeskIcons.DesktopPlatform
  for has_plat: Bool
  for has_dn: Bool
  {DeskIcons.packaged_icons_valid(plat, False{}, has_plat, has_dn) == False{} : Bool}

law desktop_packaged_icons_require_platform_icon:
  for plat: DeskIcons.DesktopPlatform
  for has_rt: Bool
  for has_dn: Bool
  {DeskIcons.packaged_icons_valid(plat, has_rt, False{}, has_dn) == False{} : Bool}

law desktop_linux_packaged_icons_require_desktop_name:
  for has_rt: Bool
  for has_plat: Bool
  {DeskIcons.packaged_icons_valid(DeskIcons.PlatLinux{}, has_rt, has_plat, False{}) == False{} : Bool}

law desktop_win_shortcut_prefers_versioned_ico:
  {DeskIcons.shortcut_icon_source(True{}, True{}) == DeskIcons.IconVersionedIco{} : DeskIcons.ShortcutIconSource}

law desktop_win_shortcut_falls_back_to_static_ico_on_copy_error:
  {DeskIcons.shortcut_icon_source(True{}, False{}) == DeskIcons.IconStaticIco{} : DeskIcons.ShortcutIconSource}

law desktop_win_shortcut_uses_exe_only_without_ico:
  for copy_ok: Bool
  {DeskIcons.shortcut_icon_source(False{}, copy_ok) == DeskIcons.IconAppExe{} : DeskIcons.ShortcutIconSource}

law desktop_win_shortcut_never_creates_missing:
  for owned: Bool
  for tm: Bool
  for fresh: Bool
  for aumi: Bool
  {DeskIcons.shortcut_repair_action(False{}, owned, tm, fresh, aumi) == DeskIcons.ShortcutSkip{} : DeskIcons.ShortcutRepairAction}

law desktop_win_shortcut_never_modifies_unowned:
  for tm: Bool
  for fresh: Bool
  for aumi: Bool
  {DeskIcons.shortcut_repair_action(True{}, False{}, tm, fresh, aumi) == DeskIcons.ShortcutSkip{} : DeskIcons.ShortcutRepairAction}

law desktop_win_shortcut_idempotent_when_healthy:
  {DeskIcons.shortcut_repair_action(True{}, True{}, True{}, True{}, True{}) == DeskIcons.ShortcutOk{} : DeskIcons.ShortcutRepairAction}

law desktop_win_shortcut_repairs_stale_icon:
  for tm: Bool
  for aumi: Bool
  {DeskIcons.shortcut_repair_action(True{}, True{}, tm, False{}, aumi) == DeskIcons.ShortcutRepair{} : DeskIcons.ShortcutRepairAction}

law desktop_win_shortcut_repairs_retargeted_exe:
  for fresh: Bool
  for aumi: Bool
  {DeskIcons.shortcut_repair_action(True{}, True{}, False{}, fresh, aumi) == DeskIcons.ShortcutRepair{} : DeskIcons.ShortcutRepairAction}

law desktop_win_shortcut_repairs_mismatched_aumi:
  for tm: Bool
  for fresh: Bool
  {DeskIcons.shortcut_repair_action(True{}, True{}, tm, fresh, False{}) == DeskIcons.ShortcutRepair{} : DeskIcons.ShortcutRepairAction}

law wsl_install_never_exceeds_max_attempts:
  for prob: Wsl.WslProblemKind
  for trans: Bool
  {Wsl.wsl_should_retry_install(False{}, prob, trans) == False{} : Bool}

law wsl_install_never_retries_non_transient:
  for below: Bool
  for prob: Wsl.WslProblemKind
  {Wsl.wsl_should_retry_install(below, prob, False{}) == False{} : Bool}

law wsl_install_never_retries_virtualization:
  for below: Bool
  for trans: Bool
  {Wsl.wsl_should_retry_install(below, Wsl.ProbVirtualization{}, trans) == False{} : Bool}

law wsl_install_never_retries_not_enabled:
  for below: Bool
  for trans: Bool
  {Wsl.wsl_should_retry_install(below, Wsl.ProbNotEnabled{}, trans) == False{} : Bool}

law wsl_install_never_retries_not_installed:
  for below: Bool
  for trans: Bool
  {Wsl.wsl_should_retry_install(below, Wsl.ProbNotInstalled{}, trans) == False{} : Bool}

law wsl_install_retries_transient_failed_within_budget:
  {Wsl.wsl_should_retry_install(True{}, Wsl.ProbFailed{}, True{}) == True{} : Bool}

# --- Desktop default working directory (`desktop/src/env.ts`) ---------------

law default_folder_env_override_always_wins:
  for saved: Inst.DefaultFolderSaved
  for existing: Bool
  {Inst.desktop_default_folder(True{}, saved, existing) == Inst.DefaultFolderDec{Inst.SourceEnv{}, False{}, Inst.PersistNone{}} : Inst.DefaultFolderDecision}

law default_folder_fresh_install_uses_and_creates_chats:
  {Inst.desktop_default_folder(False{}, Inst.SavedNone{}, False{}) == Inst.DefaultFolderDec{Inst.SourceChats{}, True{}, Inst.PersistChats{}} : Inst.DefaultFolderDecision}

law default_folder_existing_install_never_switches_to_chats:
  {Inst.desktop_default_folder(False{}, Inst.SavedNone{}, True{}) == Inst.DefaultFolderDec{Inst.SourceHome{}, False{}, Inst.PersistHome{}} : Inst.DefaultFolderDecision}

law default_folder_saved_chats_persists_across_restarts:
  for existing: Bool
  {Inst.desktop_default_folder(False{}, Inst.SavedChats{}, existing) == Inst.DefaultFolderDec{Inst.SourceChats{}, False{}, Inst.PersistNone{}} : Inst.DefaultFolderDecision}

law default_folder_saved_home_stays_home:
  for existing: Bool
  {Inst.desktop_default_folder(False{}, Inst.SavedHome{}, existing) == Inst.DefaultFolderDec{Inst.SourceHome{}, False{}, Inst.PersistNone{}} : Inst.DefaultFolderDecision}

law default_folder_existing_data_never_creates_chats:
  for has_env: Bool
  for saved: Inst.DefaultFolderSaved
  {Inst.df_create_chats(Inst.desktop_default_folder(has_env, saved, True{})) == False{} : Bool}

law default_folder_create_failure_falls_back_to_home:
  {Inst.desktop_default_folder_outcome(Inst.desktop_default_folder(False{}, Inst.SavedNone{}, False{}), False{}) == Inst.DefaultFolderDec{Inst.SourceHome{}, False{}, Inst.PersistNone{}} : Inst.DefaultFolderDecision}

law default_folder_create_success_keeps_chats:
  {Inst.desktop_default_folder_outcome(Inst.desktop_default_folder(False{}, Inst.SavedNone{}, False{}), True{}) == Inst.DefaultFolderDec{Inst.SourceChats{}, True{}, Inst.PersistChats{}} : Inst.DefaultFolderDecision}

# --- GitHub CLI missing / signed-out guidance (`src/web/share.ts`) ----------

law gh_help_missing_routes_to_settings:
  {Inst.gh_help_decision(Inst.GhProbMissing{}, False{}) == Inst.GhHelpDec{Inst.GhHelpInstallSettings{}, True{}, False{}, False{}} : Inst.GhHelpDecision}

law gh_help_signed_out_offers_signin:
  {Inst.gh_help_decision(Inst.GhProbSignedOut{}, False{}) == Inst.GhHelpDec{Inst.GhHelpSignIn{}, False{}, True{}, True{}} : Inst.GhHelpDecision}

law gh_help_signed_in_clears_actions:
  for prob: Inst.GhProblemKind
  {Inst.gh_help_decision(prob, True{}) == Inst.GhHelpDec{Inst.GhHelpSignedIn{}, False{}, False{}, False{}} : Inst.GhHelpDecision}

law gh_help_missing_never_shows_signin_or_terminal:
  for signed_in: Bool
  {Inst.gh_help_shows_signin_or_terminal(Inst.gh_help_decision(Inst.GhProbMissing{}, signed_in)) == False{} : Bool}

law gh_help_settings_and_terminal_exclusive:
  for prob: Inst.GhProblemKind
  for signed_in: Bool
  {Inst.gh_help_settings_and_terminal_both(Inst.gh_help_decision(prob, signed_in)) == False{} : Bool}

# --- Requirements clarification answer-before-plan & single-lead follow-up --

law discovery_synthesis_requires_user_answer:
  for d: Bool
  for r: Bool
  {Proj.discovery_can_start_synthesis(d, r, False{}) == False{} : Bool}

law discovery_synthesis_requires_discovery_chat:
  for r: Bool
  for a: Bool
  {Proj.discovery_can_start_synthesis(False{}, r, a) == False{} : Bool}

law discovery_synthesis_requires_idle:
  for d: Bool
  for a: Bool
  {Proj.discovery_can_start_synthesis(d, True{}, a) == False{} : Bool}

law discovery_synthesis_allowed_when_answered_and_idle:
  {Proj.discovery_can_start_synthesis(True{}, False{}, True{}) == True{} : Bool}

law discovery_bar_blocks_new_finalize_before_answer:
  for d: Bool
  for c: Bool
  for r: Bool
  {Proj.discovery_bar_action_allowed(d, c, r, False{}, False{}) == False{} : Bool}

law discovery_bar_requires_connection:
  for d: Bool
  for r: Bool
  for a: Bool
  for ex: Bool
  {Proj.discovery_bar_action_allowed(d, False{}, r, a, ex) == False{} : Bool}

law discovery_bar_requires_discovery:
  for c: Bool
  for r: Bool
  for a: Bool
  for ex: Bool
  {Proj.discovery_bar_action_allowed(False{}, c, r, a, ex) == False{} : Bool}

law discovery_bar_allows_answered_idle:
  {Proj.discovery_bar_action_allowed(True{}, True{}, False{}, True{}, False{}) == True{} : Bool}

law discovery_answered_step_empty_false:
  for seen: Bool
  {Proj.discovery_answered_step(Nil{}, seen) == False{} : Bool}

law discovery_answered_step_after_lead_answers:
  for tail: List<&2, Proj.DiscoveryMsgKind>
  {Proj.discovery_answered_step(Con{Proj.DiscUserAnswer{}, tail}, True{}) == True{} : Bool}

law clarify_project_blocks_plan_before_answer:
  for hd: Bool
  {Proj.project_clarification_blocks_plan(True{}, False{}, hd, False{}) == True{} : Bool}

law unanswered_discovery_blocks_plan:
  for sc: Bool
  {Proj.project_clarification_blocks_plan(sc, False{}, True{}, False{}) == True{} : Bool}

law answered_discovery_allows_plan:
  for sc: Bool
  for he: Bool
  for hd: Bool
  {Proj.project_clarification_blocks_plan(sc, he, hd, True{}) == False{} : Bool}

law project_with_exec_tasks_allows_plan:
  for sc: Bool
  for hd: Bool
  for ans: Bool
  {Proj.project_clarification_blocks_plan(sc, True{}, hd, ans) == False{} : Bool}

law non_clarify_without_discovery_allows_plan:
  for he: Bool
  for ans: Bool
  {Proj.project_clarification_blocks_plan(False{}, he, False{}, ans) == False{} : Bool}

law discovery_lead_only_not_answered:
  {Proj.discovery_user_answered_lead(Con{Proj.DiscRelayOrEmpty{}, Con{Proj.DiscLeadDone{}, Nil{}}}) == False{} : Bool}

law discovery_user_before_lead_not_answered:
  {Proj.discovery_user_answered_lead(Con{Proj.DiscUserAnswer{}, Con{Proj.DiscLeadDone{}, Nil{}}}) == False{} : Bool}

law discovery_user_after_lead_is_answered:
  for tail: List<&2, Proj.DiscoveryMsgKind>
  {Proj.discovery_user_answered_lead(Con{Proj.DiscRelayOrEmpty{}, Con{Proj.DiscLeadDone{}, Con{Proj.DiscUserAnswer{}, tail}}}) == True{} : Bool}

law single_lead_discovery_hides_follow_up_route:
  {Proj.discovery_shows_follow_up_route(True{}, False{}) == False{} : Bool}

law non_discovery_keeps_follow_up_route:
  for m: Bool
  {Proj.discovery_shows_follow_up_route(False{}, m) == True{} : Bool}

law multi_member_discovery_keeps_follow_up_route:
  {Proj.discovery_shows_follow_up_route(True{}, True{}) == True{} : Bool}

law discovery_bar_mode_synth_precedence:
  for plan: Proj.DiscoveryPlanOpt
  for he: Bool
  {Proj.discovery_bar_mode(Proj.DiscSynthReady{}, plan, he) == Proj.BarReady{} : Proj.DiscoveryBarMode}

law discovery_bar_mode_proposed_replaces_initial:
  for he: Bool
  {Proj.discovery_bar_mode(Proj.DiscSynthNone{}, Proj.DiscPlanProposed{}, he) == Proj.BarPlanProposed{} : Proj.DiscoveryBarMode}

law discovery_bar_mode_planning_replaces_initial:
  for he: Bool
  {Proj.discovery_bar_mode(Proj.DiscSynthNone{}, Proj.DiscPlanPlanning{}, he) == Proj.BarPlanPlanning{} : Proj.DiscoveryBarMode}

law discovery_bar_mode_starting_replaces_initial:
  for he: Bool
  {Proj.discovery_bar_mode(Proj.DiscSynthNone{}, Proj.DiscPlanStarting{}, he) == Proj.BarPlanStarting{} : Proj.DiscoveryBarMode}

law discovery_bar_mode_with_tasks_when_no_plan:
  {Proj.discovery_bar_mode(Proj.DiscSynthNone{}, Proj.DiscPlanNone{}, True{}) == Proj.BarWithTasks{} : Proj.DiscoveryBarMode}

law discovery_bar_mode_initial_when_clean:
  {Proj.discovery_bar_mode(Proj.DiscSynthNone{}, Proj.DiscPlanNone{}, False{}) == Proj.BarInitial{} : Proj.DiscoveryBarMode}

# --- Harness Improvements v2 (RFC-001 M2, RFC-002 B5/B6, RFC-003 B7, P1 B1, P2 B12) ---

# RFC-001 M2: Memory governance symmetry — archive & pin on `everywhere` always wait for review;
# user-owned notes are refused for agent/lead archive/pin; only lead-pinned notes may be unpinned by lead.
law memory_archive_everywhere_needs_review:
  for rev: Bool
  for pb: Feat.PinnedBy
  {Feat.memory_change_review(Feat.MemActorAgent{}, Feat.MemOpArchive{}, Feat.ScopeEverywhere{}, rev, False{}, pb) == Feat.MemReview{} : Feat.MemoryVerdict}

law memory_lead_pin_everywhere_needs_review:
  for rev: Bool
  for pb: Feat.PinnedBy
  {Feat.memory_change_review(Feat.MemActorLead{}, Feat.MemOpPin{}, Feat.ScopeEverywhere{}, rev, False{}, pb) == Feat.MemReview{} : Feat.MemoryVerdict}

law memory_agent_cannot_archive_user_note:
  for sc: Feat.MemoryScopeKind
  for rev: Bool
  for pb: Feat.PinnedBy
  {Feat.memory_change_review(Feat.MemActorAgent{}, Feat.MemOpArchive{}, sc, rev, True{}, pb) == Feat.MemRefuse{} : Feat.MemoryVerdict}

law memory_lead_cannot_unpin_user_pin:
  for sc: Feat.MemoryScopeKind
  for rev: Bool
  for uo: Bool
  {Feat.memory_change_review(Feat.MemActorLead{}, Feat.MemOpUnpin{}, sc, rev, uo, Feat.PinUser{}) == Feat.MemRefuse{} : Feat.MemoryVerdict}

law memory_archived_never_counts_toward_limit:
  {Feat.memory_counts_toward_limit(True{}) == False{} : Bool}

law memory_active_counts_toward_limit:
  {Feat.memory_counts_toward_limit(False{}) == True{} : Bool}

law memory_retention_zero_never_expires:
  for a: Bool
  for ts: Bool
  for pc: Bool
  {Feat.memory_archive_expired(a, ts, False{}, pc) == False{} : Bool}

# RFC-002 B5/B6: Task wake decision & one-shot reply-timeout hand-back.
law user_board_message_always_wakes_now:
  for ap: Bool
  for cap: Bool
  for bz: Bool
  {Proj.decide_task_wake_kind(True{}, ap, cap, bz) == Proj.WakeNow{} : Proj.WakeDecisionKind}

law task_wake_over_window_cap_defers:
  for bz: Bool
  {Proj.decide_task_wake_kind(False{}, False{}, False{}, bz) == Proj.WakeDelay{} : Proj.WakeDecisionKind}

law reply_timeout_already_handed_never_repeats:
  for to: Bool
  for res: Bool
  {Proj.reply_timeout_hands_back_once(to, True{}, res) == False{} : Bool}

law reply_timeout_resolved_never_hands_back:
  for to: Bool
  for ah: Bool
  {Proj.reply_timeout_hands_back_once(to, ah, True{}) == False{} : Bool}

# RFC-003 B7: Deterministic quiet runs & once-per-failure deduplication.
law user_requested_run_never_silent:
  for qe: Bool
  for qo: Bool
  for ap: Bool
  for nc: Bool
  for nn: Bool
  for nt: Bool
  {Feat.quiet_outcome(qe, qo, True{}, ap, nc, nn, nt) == False{} : Bool}

law run_with_needs_never_silent:
  for qe: Bool
  for qo: Bool
  for ur: Bool
  for ap: Bool
  for nc: Bool
  for nt: Bool
  {Feat.quiet_outcome(qe, qo, ur, ap, nc, False{}, nt) == False{} : Bool}

law alert_need_never_silenced_by_last_silent:
  for r: Bool
  for nr: Bool
  for re: Feat.RunEndKind
  for ls: Bool
  {Feat.alert_transition_silent(r, True{}, nr, re, ls) == Feat.AlertNeed{} : Feat.AlertKind}

law repeat_failure_first_always_notifies:
  for qe: Bool
  {Auto.repeat_failure_notifies(qe, False{}) == True{} : Bool}

law repeat_failure_same_silenced_when_quiet_on:
  {Auto.repeat_failure_notifies(True{}, True{}) == False{} : Bool}

# P1 B1: Project working state ledger — user writes always active; agent & lead writes pending under manual
# task review and immediately active under auto task review ("Go on automatically when each task is done").
law agent_project_ledger_pending_when_manual:
  {Feat.project_ledger_needs_review(Feat.MemActorAgent{}, True{}) == True{} : Bool}

law lead_project_ledger_pending_when_manual:
  {Feat.project_ledger_needs_review(Feat.MemActorLead{}, True{}) == True{} : Bool}

law agent_project_ledger_active_when_auto:
  {Feat.project_ledger_needs_review(Feat.MemActorAgent{}, False{}) == False{} : Bool}

law lead_project_ledger_active_when_auto:
  {Feat.project_ledger_needs_review(Feat.MemActorLead{}, False{}) == False{} : Bool}

law user_project_ledger_immediately_active:
  for manual_review: Bool
  {Feat.project_ledger_needs_review(Feat.MemActorUser{}, manual_review) == False{} : Bool}

law ledger_auto_switch_promotes_pending:
  {Feat.project_ledger_state_on_auto_switch(Feat.MemUiPending{}, True{}) == Feat.MemUiActive{} : Feat.MemoryUiNoteState}

law ledger_auto_switch_preserves_active:
  {Feat.project_ledger_state_on_auto_switch(Feat.MemUiActive{}, True{}) == Feat.MemUiActive{} : Feat.MemoryUiNoteState}

law ledger_auto_switch_preserves_archived:
  {Feat.project_ledger_state_on_auto_switch(Feat.MemUiArchived{}, True{}) == Feat.MemUiArchived{} : Feat.MemoryUiNoteState}

law ledger_manual_switch_preserves_all_states:
  for st: Feat.MemoryUiNoteState
  {Feat.project_ledger_state_on_auto_switch(st, False{}) == st : Feat.MemoryUiNoteState}

# P2 B12: Single global run concurrency gate — NO follow-up bypass (N16) + human-wait seat yielding.
law admission_followup_never_bypasses_limit:
  {Orch.admit_run(False{}, False{}, False{}, Orch.EntryFollowUp{}) == False{} : Bool}

law admission_all_entries_blocked_at_limit:
  for ep: Orch.RunEntryKind
  {Orch.admit_run(False{}, False{}, False{}, ep) == False{} : Bool}

law admission_unlimited_always_admits:
  for hs: Bool
  for ul: Bool
  for ep: Orch.RunEntryKind
  {Orch.admit_run(True{}, hs, ul, ep) == True{} : Bool}

law human_approval_always_yields_seat:
  for wu: Bool
  {Orch.should_yield_seat(True{}, wu) == True{} : Bool}

law human_waiting_user_always_yields_seat:
  for wa: Bool
  {Orch.should_yield_seat(wa, True{}) == True{} : Bool}

# Single discovery-chat reuse: re-clarifying from PlanCard or re-entering clarify never creates a duplicate discovery chat.
law discovery_clarify_creates_only_when_missing:
  for fp: Bool
  for hpc: Bool
  {Proj.discovery_clarify_action(False{}, fp, hpc) == Proj.ClarifyCreateNew{} : Proj.DiscoveryClarifyAction}

law discovery_clarify_reuses_with_plan_followup:
  {Proj.discovery_clarify_action(True{}, True{}, True{}) == Proj.ClarifyReuseFollowUp{} : Proj.DiscoveryClarifyAction}

law discovery_clarify_reuses_without_followup_when_not_from_plan:
  for hpc: Bool
  {Proj.discovery_clarify_action(True{}, False{}, hpc) == Proj.ClarifyReuseOnly{} : Proj.DiscoveryClarifyAction}

law discovery_clarify_reuses_without_followup_when_plan_empty:
  for fp: Bool
  {Proj.discovery_clarify_action(True{}, fp, False{}) == Proj.ClarifyReuseOnly{} : Proj.DiscoveryClarifyAction}

# Completed discovery chat composer visibility: once execution tasks exist and the discovery chat is idle,
# the composer is hidden; active turns, non-discovery chats, and earlier discovery phases keep it shown.
law discovery_composer_hidden_when_completed_idle:
  {Proj.discovery_shows_composer(True{}, Proj.BarWithTasks{}, False{}) == False{} : Bool}

law discovery_composer_kept_when_completed_active:
  {Proj.discovery_shows_composer(True{}, Proj.BarWithTasks{}, True{}) == True{} : Bool}

law discovery_composer_shown_for_non_discovery:
  for mode: Proj.DiscoveryBarMode
  for active: Bool
  {Proj.discovery_shows_composer(False{}, mode, active) == True{} : Bool}

law discovery_composer_shown_before_tasks:
  for active: Bool
  {Proj.discovery_shows_composer(True{}, Proj.BarInitial{}, active) == True{} : Bool}

law discovery_composer_shown_while_plan_proposed:
  for active: Bool
  {Proj.discovery_shows_composer(True{}, Proj.BarPlanProposed{}, active) == True{} : Bool}

# Completed discovery classification is the exact dual of composer visibility: a discovery chat is
# considered completed iff it is in `BarWithTasks` mode (execution tasks exist, no active synthesis or
# pending initial plan) and idle (`active == False`).
law discovery_completed_dual_of_composer:
  for is_discovery: Bool
  for mode: Proj.DiscoveryBarMode
  for active: Bool
  {Proj.discovery_is_completed(is_discovery, mode, active) == Bool.not(Proj.discovery_shows_composer(is_discovery, mode, active)) : Bool}

# Turn recalled-memory disclosure: never leaks when memory is off, never repeats pinned notes on resumed sessions,
# and includes both budgeted pinned notes and turn-recalled notes on fresh sessions.
law turn_recalled_disabled_never_leaks:
  for is_fresh: Bool
  for has_pinned: Bool
  for has_recalled: Bool
  {Feat.turn_recalled_sources(False{}, is_fresh, has_pinned, has_recalled) == Feat.TurnMemNone{} : Feat.TurnMemorySources}

law turn_recalled_resumed_never_repeats_pinned_when_no_recall:
  for has_pinned: Bool
  {Feat.turn_recalled_sources(True{}, False{}, has_pinned, False{}) == Feat.TurnMemNone{} : Feat.TurnMemorySources}

law turn_recalled_resumed_only_discloses_recalled:
  for has_pinned: Bool
  {Feat.turn_recalled_sources(True{}, False{}, has_pinned, True{}) == Feat.TurnMemRecalledOnly{} : Feat.TurnMemorySources}

law turn_recalled_fresh_includes_both:
  {Feat.turn_recalled_sources(True{}, True{}, True{}, True{}) == Feat.TurnMemBoth{} : Feat.TurnMemorySources}

law turn_recalled_fresh_pinned_only:
  {Feat.turn_recalled_sources(True{}, True{}, True{}, False{}) == Feat.TurnMemPinnedOnly{} : Feat.TurnMemorySources}

law turn_recalled_fresh_recalled_only:
  {Feat.turn_recalled_sources(True{}, True{}, False{}, True{}) == Feat.TurnMemRecalledOnly{} : Feat.TurnMemorySources}

law turn_recalled_fresh_empty:
  {Feat.turn_recalled_sources(True{}, True{}, False{}, False{}) == Feat.TurnMemNone{} : Feat.TurnMemorySources}

# Project adjustments jump centering (`adjustmentJumpAlign`, `adjustmentJumpFollowsResize`):
# centers whenever panel fits the visible scrollport, falls back to start when taller or non-positive,
# and never fights user scroll or hidden panels on layout shifts.
law adjustment_jump_centers_when_panel_fits:
  {Proj.adjustment_jump_align(True{}, True{}, True{}) == Proj.JumpCenter{} : Proj.AdjustmentJumpAlign}

law adjustment_jump_starts_when_taller_than_view:
  for pp: Bool
  for vp: Bool
  {Proj.adjustment_jump_align(pp, vp, False{}) == Proj.JumpStart{} : Proj.AdjustmentJumpAlign}

law adjustment_jump_starts_when_non_positive:
  for fits: Bool
  {Proj.adjustment_jump_align(False{}, True{}, fits) == Proj.JumpStart{} : Proj.AdjustmentJumpAlign}

law adjustment_jump_starts_when_view_non_positive:
  for pp: Bool
  for fits: Bool
  {Proj.adjustment_jump_align(pp, False{}, fits) == Proj.JumpStart{} : Proj.AdjustmentJumpAlign}

law adjustment_jump_stops_after_user_interaction:
  for hidden: Bool
  {Proj.adjustment_jump_follows_resize(hidden, True{}) == False{} : Bool}

law adjustment_jump_stops_when_hidden:
  for interacted: Bool
  {Proj.adjustment_jump_follows_resize(True{}, interacted) == False{} : Bool}

# Chat top-right menu deletion (`canDeleteFromChatMenu`, `chatDeleteConfirmKind`):
# uniformly available for regular, project, discovery, automation, and meeting conversations,
# never re-entrant while deleting, and branched conversations always show the branch-preserving prompt.
law chat_menu_delete_uniform_across_all_kinds:
  for kind: Feat.ChatKind
  {Feat.chat_menu_can_delete(kind, True{}, True{}, False{}) == True{} : Bool}

law chat_menu_delete_blocks_reentry:
  for kind: Feat.ChatKind
  for hc: Bool
  for hh: Bool
  {Feat.chat_menu_can_delete(kind, hc, hh, True{}) == False{} : Bool}

law chat_menu_delete_requires_loaded_conv:
  for kind: Feat.ChatKind
  for hh: Bool
  for del: Bool
  {Feat.chat_menu_can_delete(kind, False{}, hh, del) == False{} : Bool}

law chat_delete_branched_uses_branched_confirm:
  {Feat.chat_delete_confirm_kind(True{}) == Feat.ConfirmBranched{} : Feat.ChatDeleteConfirm}

law chat_delete_unbranched_uses_plain_confirm:
  {Feat.chat_delete_confirm_kind(False{}) == Feat.ConfirmPlain{} : Feat.ChatDeleteConfirm}

# Inbox tabs, footer action visibility & `to-user` pending-section deep-link highlight:
law inbox_tab_prefers_attention_when_present:
  for notif: Bool
  for sugg: Bool
  for read_notif: Bool
  {Feat.default_inbox_tab(notif, True{}, sugg, read_notif) == Feat.TabAttention{} : Feat.InboxTabKind}

law inbox_tab_falls_back_to_notifications_when_no_attention:
  for sugg: Bool
  for read_notif: Bool
  {Feat.default_inbox_tab(True{}, False{}, sugg, read_notif) == Feat.TabNotifications{} : Feat.InboxTabKind}

law inbox_tab_falls_back_to_suggestions_when_only_suggestions:
  for read_notif: Bool
  {Feat.default_inbox_tab(False{}, False{}, True{}, read_notif) == Feat.TabSuggestions{} : Feat.InboxTabKind}

law inbox_tab_falls_back_to_read_notifications_when_no_active_tabs:
  {Feat.default_inbox_tab(False{}, False{}, False{}, True{}) == Feat.TabNotifications{} : Feat.InboxTabKind}

law inbox_tab_empty_defaults_to_attention:
  {Feat.default_inbox_tab(False{}, False{}, False{}, False{}) == Feat.TabAttention{} : Feat.InboxTabKind}

law inbox_actions_shown_on_notifications_tab:
  {Feat.inbox_shows_notification_actions(Feat.TabNotifications{}) == True{} : Bool}

law inbox_actions_hidden_on_attention_tab:
  {Feat.inbox_shows_notification_actions(Feat.TabAttention{}) == False{} : Bool}

law inbox_actions_hidden_on_suggestions_tab:
  {Feat.inbox_shows_notification_actions(Feat.TabSuggestions{}) == False{} : Bool}

law attention_to_user_with_seq_always_targets_pending_highlight:
  for has_conv: Bool
  {Proj.attention_target(Proj.AttnToUser{}, True{}, has_conv, True{}) == Proj.TargetPendingWithSeq{} : Proj.AttentionTarget}

law attention_to_user_without_seq_targets_pending_section:
  for has_conv: Bool
  {Proj.attention_target(Proj.AttnToUser{}, True{}, has_conv, False{}) == Proj.TargetPending{} : Proj.AttentionTarget}

law attention_ledger_review_with_id_always_targets_pending_highlight:
  for has_conv: Bool
  {Proj.attention_target(Proj.AttnLedgerReview{}, True{}, has_conv, True{}) == Proj.TargetPendingWithLedger{} : Proj.AttentionTarget}

law attention_ledger_review_without_id_targets_pending_section:
  for has_conv: Bool
  {Proj.attention_target(Proj.AttnLedgerReview{}, True{}, has_conv, False{}) == Proj.TargetPending{} : Proj.AttentionTarget}

law attention_adjustments_targets_adjustments_panel:
  for has_conv: Bool
  for has_seq: Bool
  {Proj.attention_target(Proj.AttnAdjustments{}, True{}, has_conv, has_seq) == Proj.TargetAdjustments{} : Proj.AttentionTarget}

law pending_messages_auto_expand_for_deep_linked_target:
  for user_exp: Bool
  {Proj.pending_messages_expanded(user_exp, True{}, True{}) == True{} : Bool}

law pending_messages_stay_collapsed_within_preview_unless_expanded:
  for has_target: Bool
  {Proj.pending_messages_expanded(False{}, has_target, False{}) == False{} : Bool}

# End-to-end preview verification (`preview_verify`) & bounded preview forwarding queue:
law preview_verify_denies_other_conversation:
  for tier: Sec.GatewayTier
  for mode: Sec.PreviewVerifyMode
  for perm: Sec.PreviewVerifyPerm
  for existing: Bool
  for unattended: Bool
  {Sec.preview_verify_allowed(False{}, tier, mode, perm, existing, unattended) == False{} : Bool}

law preview_verify_denies_act_tier:
  for same: Bool
  for mode: Sec.PreviewVerifyMode
  for perm: Sec.PreviewVerifyPerm
  for existing: Bool
  for unattended: Bool
  {Sec.preview_verify_allowed(same, Sec.TierAct{}, mode, perm, existing, unattended) == False{} : Bool}

law preview_verify_denies_send_tier:
  for same: Bool
  for mode: Sec.PreviewVerifyMode
  for perm: Sec.PreviewVerifyPerm
  for existing: Bool
  for unattended: Bool
  {Sec.preview_verify_allowed(same, Sec.TierSend{}, mode, perm, existing, unattended) == False{} : Bool}

law preview_verify_container_requires_full_when_starting:
  for same: Bool
  for tier: Sec.GatewayTier
  for unattended: Bool
  {Sec.preview_verify_allowed(same, tier, Sec.PVModeContainer{}, Sec.PVPermReadOnly{}, False{}, unattended) == False{} : Bool}

law preview_verify_container_denied_in_edit_when_starting:
  for same: Bool
  for tier: Sec.GatewayTier
  for unattended: Bool
  {Sec.preview_verify_allowed(same, tier, Sec.PVModeContainer{}, Sec.PVPermEdit{}, False{}, unattended) == False{} : Bool}

law preview_verify_npm_build_denied_in_readonly_when_starting:
  for same: Bool
  for tier: Sec.GatewayTier
  for unattended: Bool
  {Sec.preview_verify_allowed(same, tier, Sec.PVModeBuild{}, Sec.PVPermReadOnly{}, False{}, unattended) == False{} : Bool}

law preview_verify_npm_server_denied_in_readonly_when_starting:
  for same: Bool
  for tier: Sec.GatewayTier
  for unattended: Bool
  {Sec.preview_verify_allowed(same, tier, Sec.PVModeServer{}, Sec.PVPermReadOnly{}, False{}, unattended) == False{} : Bool}

law preview_verify_unattended_denies_ephemeral_container:
  for same: Bool
  for tier: Sec.GatewayTier
  for perm: Sec.PreviewVerifyPerm
  {Sec.preview_verify_allowed(same, tier, Sec.PVModeContainer{}, perm, False{}, True{}) == False{} : Bool}

law preview_verify_unattended_denies_ephemeral_build:
  for same: Bool
  for tier: Sec.GatewayTier
  for perm: Sec.PreviewVerifyPerm
  {Sec.preview_verify_allowed(same, tier, Sec.PVModeBuild{}, perm, False{}, True{}) == False{} : Bool}

law preview_verify_unattended_denies_ephemeral_server:
  for same: Bool
  for tier: Sec.GatewayTier
  for perm: Sec.PreviewVerifyPerm
  {Sec.preview_verify_allowed(same, tier, Sec.PVModeServer{}, perm, False{}, True{}) == False{} : Bool}

law preview_verify_static_allowed_in_same_conv_read:
  for perm: Sec.PreviewVerifyPerm
  for existing: Bool
  for unattended: Bool
  {Sec.preview_verify_allowed(True{}, Sec.TierRead{}, Sec.PVModeStatic{}, perm, existing, unattended) == True{} : Bool}

law preview_verify_existing_allowed_in_same_conv_read:
  for mode: Sec.PreviewVerifyMode
  for perm: Sec.PreviewVerifyPerm
  for unattended: Bool
  {Sec.preview_verify_allowed(True{}, Sec.TierRead{}, mode, perm, True{}, unattended) == True{} : Bool}

law preview_verify_proxy_blocks_foreign_host:
  for port_ok: Bool
  for sec: Bool
  {Sec.preview_verify_proxy_allowed(False{}, port_ok, sec) == False{} : Bool}

law preview_verify_proxy_blocks_foreign_port:
  for host_ok: Bool
  for sec: Bool
  {Sec.preview_verify_proxy_allowed(host_ok, False{}, sec) == False{} : Bool}

law preview_verify_proxy_allows_exact_ephemeral_target:
  for sec: Bool
  {Sec.preview_verify_proxy_allowed(True{}, True{}, sec) == True{} : Bool}

law preview_forward_runs_under_active_cap:
  for under_queue: Bool
  {Sec.preview_forward_decision(True{}, under_queue) == Sec.ForwardRun{} : Sec.PreviewForwardDecision}

law preview_forward_queues_at_active_cap_under_queue_cap:
  {Sec.preview_forward_decision(False{}, True{}) == Sec.ForwardQueue{} : Sec.PreviewForwardDecision}

law preview_forward_rejects_past_both_caps:
  {Sec.preview_forward_decision(False{}, False{}) == Sec.ForwardReject{} : Sec.PreviewForwardDecision}

# Project-page Ask-the-Lead discovery, contextual diagnosis & cross-reload unread:
law project_ask_btn_streaming_always_wins:
  for term: Proj.ProjectAskTerminal
  for unread: Bool
  for viewing: Bool
  {Proj.project_ask_button_status(True{}, term, unread, viewing) == Proj.PAskBtnStreaming{} : Proj.ProjectAskBtnStatus}

law project_ask_btn_unread_done_when_not_viewing:
  {Proj.project_ask_button_status(False{}, Proj.PAskTermDone{}, True{}, False{}) == Proj.PAskBtnUnreadDone{} : Proj.ProjectAskBtnStatus}

law project_ask_btn_unread_error_when_not_viewing:
  {Proj.project_ask_button_status(False{}, Proj.PAskTermError{}, True{}, False{}) == Proj.PAskBtnUnreadError{} : Proj.ProjectAskBtnStatus}

law project_ask_btn_viewing_clears_unread:
  for term: Proj.ProjectAskTerminal
  for unread: Bool
  {Proj.project_ask_button_status(False{}, term, unread, True{}) == Proj.PAskBtnIdle{} : Proj.ProjectAskBtnStatus}

law project_ask_btn_aborted_never_unread:
  for unread: Bool
  for viewing: Bool
  {Proj.project_ask_button_status(False{}, Proj.PAskTermAborted{}, unread, viewing) == Proj.PAskBtnIdle{} : Proj.ProjectAskBtnStatus}

law project_ask_btn_seen_is_idle:
  for term: Proj.ProjectAskTerminal
  for viewing: Bool
  {Proj.project_ask_button_status(False{}, term, False{}, viewing) == Proj.PAskBtnIdle{} : Proj.ProjectAskBtnStatus}

law project_ask_header_prefers_streaming:
  for has_hist: Bool
  {Proj.project_ask_header_open_target(True{}, has_hist) == Proj.PAskOpenStreaming{} : Proj.ProjectAskOpenTarget}

law project_ask_header_falls_back_to_latest:
  {Proj.project_ask_header_open_target(False{}, True{}) == Proj.PAskOpenLatest{} : Proj.ProjectAskOpenTarget}

law project_ask_header_opens_new_when_empty:
  {Proj.project_ask_header_open_target(False{}, False{}) == Proj.PAskOpenNew{} : Proj.ProjectAskOpenTarget}

law project_ask_scenario_clarifying_always_clarifying:
  for trouble: Bool
  for complete: Bool
  {Proj.project_ask_scenario(Proj.PAskPhaseClarifying{}, trouble, complete) == Proj.PAskScenClarifying{} : Proj.ProjectAskScenario}

law project_ask_scenario_active_trouble_overrides_complete:
  for complete: Bool
  {Proj.project_ask_scenario(Proj.PAskPhaseActive{}, True{}, complete) == Proj.PAskScenTrouble{} : Proj.ProjectAskScenario}

law project_ask_scenario_active_complete_without_trouble:
  {Proj.project_ask_scenario(Proj.PAskPhaseActive{}, False{}, True{}) == Proj.PAskScenComplete{} : Proj.ProjectAskScenario}

law project_ask_scenario_active_in_progress:
  {Proj.project_ask_scenario(Proj.PAskPhaseActive{}, False{}, False{}) == Proj.PAskScenActive{} : Proj.ProjectAskScenario}

law project_ask_diagnose_shown_only_on_active_trouble:
  {Proj.project_ask_shows_diagnose(Proj.PAskPhaseActive{}, True{}) == True{} : Bool}

law project_ask_diagnose_hidden_without_trouble:
  for phase: Proj.ProjectAskPhase
  {Proj.project_ask_shows_diagnose(phase, False{}) == False{} : Bool}

law project_ask_diagnose_hidden_when_clarifying:
  for trouble: Bool
  {Proj.project_ask_shows_diagnose(Proj.PAskPhaseClarifying{}, trouble) == False{} : Bool}

law project_ask_no_entry_ever_wakes_task:
  for entry: Proj.ProjectAskEntry
  {Proj.project_ask_entry_wakes_task(entry) == False{} : Bool}

law project_ask_unread_requires_unseen_terminal_not_viewing:
  {Proj.project_ask_is_unread(True{}, True{}, False{}) == True{} : Bool}

law project_ask_unread_cleared_when_viewing:
  for has_term: Bool
  for after_seen: Bool
  {Proj.project_ask_is_unread(has_term, after_seen, True{}) == False{} : Bool}

law project_ask_unread_false_when_not_newer:
  for has_term: Bool
  for viewing: Bool
  {Proj.project_ask_is_unread(has_term, False{}, viewing) == False{} : Bool}

law project_ask_seen_reflexive_false:
  for n: Nat
  {Proj.project_ask_seen_advances(n, n) == False{} : Bool}

law project_ask_seen_zero_never_advances:
  for prev: Nat
  {Proj.project_ask_seen_advances(0n, prev) == False{} : Bool}

law project_ask_seen_succ_advances:
  for n: Nat
  {Proj.project_ask_seen_advances(1n+n, n) == True{} : Bool}

# Project adjustment review timeout, request availability, and manual request persistence/restoration:

law adjustment_timeout_missing_uses_default:
  {Proj.adjustment_review_timeout(Proj.AdjTimeoutMissing{}) == Proj.AdjTimeoutUseDefault{} : Proj.AdjustmentTimeoutOutcome}

law adjustment_timeout_non_positive_uses_default:
  {Proj.adjustment_review_timeout(Proj.AdjTimeoutNonPositive{}) == Proj.AdjTimeoutUseDefault{} : Proj.AdjustmentTimeoutOutcome}

law adjustment_timeout_within_limit_uses_configured:
  {Proj.adjustment_review_timeout(Proj.AdjTimeoutWithinLimit{}) == Proj.AdjTimeoutUseConfigured{} : Proj.AdjustmentTimeoutOutcome}

law adjustment_timeout_over_limit_clamps_to_max:
  {Proj.adjustment_review_timeout(Proj.AdjTimeoutOverLimit{}) == Proj.AdjTimeoutClampMax{} : Proj.AdjustmentTimeoutOutcome}

law adjustment_request_blocked_by_clarification:
  for state: Proj.AdjustmentState
  for has_launch: Bool
  {Proj.adjustment_can_request(state, has_launch, True{}) == False{} : Bool}

law adjustment_request_blocked_by_reserved_launch:
  for state: Proj.AdjustmentState
  for clarify: Bool
  {Proj.adjustment_can_request(state, True{}, clarify) == False{} : Bool}

law adjustment_request_allowed_when_none:
  {Proj.adjustment_can_request(Proj.AdjNone{}, False{}, False{}) == True{} : Bool}

law adjustment_request_allowed_when_failed:
  {Proj.adjustment_can_request(Proj.AdjFailed{}, False{}, False{}) == True{} : Bool}

law adjustment_request_allowed_when_unreserved_proposed:
  {Proj.adjustment_can_request(Proj.AdjProposed{}, False{}, False{}) == True{} : Bool}

law adjustment_request_blocked_while_planning:
  for has_launch: Bool
  for clarify: Bool
  {Proj.adjustment_can_request(Proj.AdjPlanning{}, has_launch, clarify) == False{} : Bool}

law adjustment_request_blocked_while_applying:
  for has_launch: Bool
  for clarify: Bool
  {Proj.adjustment_can_request(Proj.AdjApplying{}, has_launch, clarify) == False{} : Bool}

law automatic_adjustment_never_persists_request:
  for has_request: Bool
  {Proj.adjustment_persists_request(True{}, has_request) == False{} : Bool}

law empty_adjustment_never_persists_request:
  for automatic: Bool
  {Proj.adjustment_persists_request(automatic, False{}) == False{} : Bool}

law manual_adjustment_with_request_persists_it:
  {Proj.adjustment_persists_request(False{}, True{}) == True{} : Bool}

law adjustment_restore_never_overwrites_typed_input:
  for state: Proj.AdjustmentState
  for has_saved: Bool
  {Proj.adjustment_restores_request(state, has_saved, True{}) == False{} : Bool}

law adjustment_restore_requires_saved_request:
  for state: Proj.AdjustmentState
  for has_text: Bool
  {Proj.adjustment_restores_request(state, False{}, has_text) == False{} : Bool}

law adjustment_restore_recovers_failed_manual_request:
  {Proj.adjustment_restores_request(Proj.AdjFailed{}, True{}, False{}) == True{} : Bool}

law adjustment_restore_never_on_none:
  for has_saved: Bool
  for has_text: Bool
  {Proj.adjustment_restores_request(Proj.AdjNone{}, has_saved, has_text) == False{} : Bool}

law adjustment_restore_never_on_planning:
  for has_saved: Bool
  for has_text: Bool
  {Proj.adjustment_restores_request(Proj.AdjPlanning{}, has_saved, has_text) == False{} : Bool}

law adjustment_restore_never_on_proposed:
  for has_saved: Bool
  for has_text: Bool
  {Proj.adjustment_restores_request(Proj.AdjProposed{}, has_saved, has_text) == False{} : Bool}

law adjustment_restore_never_on_applying:
  for has_saved: Bool
  for has_text: Bool
  {Proj.adjustment_restores_request(Proj.AdjApplying{}, has_saved, has_text) == False{} : Bool}

# Inbox bell summed badge visibility, urgency-tiered tone, mobile menu dot, and lazy suggestion read gating:
law inbox_bell_tone_attention_dominates:
  for unread: Bool
  for unseen: Bool
  for any_sugg: Bool
  {Feat.inbox_bell_tone(True{}, unread, unseen, any_sugg) == Feat.BellAttention{} : Feat.InboxBellTone}

law inbox_bell_tone_unread_when_no_attention:
  for unseen: Bool
  for any_sugg: Bool
  {Feat.inbox_bell_tone(False{}, True{}, unseen, any_sugg) == Feat.BellUnread{} : Feat.InboxBellTone}

law inbox_bell_tone_unseen_suggestions_when_no_attention_or_unread:
  for any_sugg: Bool
  {Feat.inbox_bell_tone(False{}, False{}, True{}, any_sugg) == Feat.BellSuggestions{} : Feat.InboxBellTone}

law inbox_bell_tone_idle_when_only_seen_suggestions:
  {Feat.inbox_bell_tone(False{}, False{}, False{}, True{}) == Feat.BellIdle{} : Feat.InboxBellTone}

law inbox_bell_tone_none_when_empty:
  {Feat.inbox_bell_tone(False{}, False{}, False{}, False{}) == Feat.BellNone{} : Feat.InboxBellTone}

law inbox_bell_shows_badge_when_attention:
  for unread: Bool
  for any_sugg: Bool
  {Feat.inbox_bell_shows_badge(True{}, unread, any_sugg) == True{} : Bool}

law inbox_bell_shows_badge_when_unread:
  for attn: Bool
  for any_sugg: Bool
  {Feat.inbox_bell_shows_badge(attn, True{}, any_sugg) == True{} : Bool}

law inbox_bell_shows_badge_when_suggestions:
  for attn: Bool
  for unread: Bool
  {Feat.inbox_bell_shows_badge(attn, unread, True{}) == True{} : Bool}

law inbox_bell_hides_badge_when_all_empty:
  {Feat.inbox_bell_shows_badge(False{}, False{}, False{}) == False{} : Bool}

law mobile_menu_dot_warn_on_deciding:
  for attn: Bool
  for unread: Bool
  for unseen: Bool
  {Feat.mobile_menu_dot_tone(True{}, attn, unread, unseen) == Feat.DotWarn{} : Feat.MobileMenuDotTone}

law mobile_menu_dot_warn_on_attention:
  for unread: Bool
  for unseen: Bool
  {Feat.mobile_menu_dot_tone(False{}, True{}, unread, unseen) == Feat.DotWarn{} : Feat.MobileMenuDotTone}

law mobile_menu_dot_unread_when_no_urgent:
  for unseen: Bool
  {Feat.mobile_menu_dot_tone(False{}, False{}, True{}, unseen) == Feat.DotUnread{} : Feat.MobileMenuDotTone}

law mobile_menu_dot_info_on_unseen_suggestions:
  {Feat.mobile_menu_dot_tone(False{}, False{}, False{}, True{}) == Feat.DotInfo{} : Feat.MobileMenuDotTone}

law mobile_menu_dot_none_when_quiet:
  {Feat.mobile_menu_dot_tone(False{}, False{}, False{}, False{}) == Feat.DotNone{} : Feat.MobileMenuDotTone}

law inbox_suggestions_never_marked_read_before_tab_ready:
  for tab: Feat.InboxTabKind
  for has_unseen: Bool
  {Feat.inbox_marks_suggestions_read(False{}, tab, has_unseen) == False{} : Bool}

law inbox_suggestions_never_marked_read_on_attention_tab:
  for ready: Bool
  for has_unseen: Bool
  {Feat.inbox_marks_suggestions_read(ready, Feat.TabAttention{}, has_unseen) == False{} : Bool}

law inbox_suggestions_never_marked_read_on_notifications_tab:
  for ready: Bool
  for has_unseen: Bool
  {Feat.inbox_marks_suggestions_read(ready, Feat.TabNotifications{}, has_unseen) == False{} : Bool}

law inbox_suggestions_marked_read_only_when_viewing_unseen:
  {Feat.inbox_marks_suggestions_read(True{}, Feat.TabSuggestions{}, True{}) == True{} : Bool}

law inbox_suggestions_not_marked_read_when_none_unseen:
  for ready: Bool
  for tab: Feat.InboxTabKind
  {Feat.inbox_marks_suggestions_read(ready, tab, False{}) == False{} : Bool}

# Direct background brief synthesis & Ask-the-Project thread deletion:

law brief_dialog_hidden_while_synthesizing:
  {Proj.brief_dialog_visible(Proj.BriefSynthRunning{}) == False{} : Bool}

law brief_dialog_visible_when_ready_or_failed:
  {Bool.and(
    Proj.brief_dialog_visible(Proj.BriefSynthReady{}),
    Proj.brief_dialog_visible(Proj.BriefSynthFailed{})
  ) == True{} : Bool}

law project_ask_delete_requires_same_project_and_exists:
  {Proj.project_ask_delete_allowed(True{}, True{}) == True{} : Bool}

law project_ask_delete_refuses_missing_or_foreign:
  for ex: Bool
  {Bool.and(
    Bool.not(Proj.project_ask_delete_allowed(False{}, ex)),
    Bool.not(Proj.project_ask_delete_allowed(ex, False{}))
  ) == True{} : Bool}

# --- WSL2 Docker Engine setup gate & Cua container engine probe/UI -----------

law wsl_docker_setup_requires_parent:
  for is_wsl: Bool
  for phase: Wsl.WslDockerPhaseKind
  {Wsl.wsl_docker_setup_gate(False{}, is_wsl, phase) == Wsl.DockerSetupUnavailable{} : Wsl.WslDockerSetupOutcomeKind}

law wsl_docker_setup_requires_wsl_runtime:
  for phase: Wsl.WslDockerPhaseKind
  {Wsl.wsl_docker_setup_gate(True{}, False{}, phase) == Wsl.DockerSetupNotWsl{} : Wsl.WslDockerSetupOutcomeKind}

law wsl_docker_setup_refuses_while_installing:
  {Wsl.wsl_docker_setup_gate(True{}, True{}, Wsl.DockerPhaseInstalling{}) == Wsl.DockerSetupBusy{} : Wsl.WslDockerSetupOutcomeKind}

law wsl_docker_setup_refuses_while_restarting:
  {Wsl.wsl_docker_setup_gate(True{}, True{}, Wsl.DockerPhaseRestarting{}) == Wsl.DockerSetupBusy{} : Wsl.WslDockerSetupOutcomeKind}

law wsl_docker_setup_starts_when_idle:
  {Wsl.wsl_docker_setup_gate(True{}, True{}, Wsl.DockerPhaseIdle{}) == Wsl.DockerSetupStarted{} : Wsl.WslDockerSetupOutcomeKind}

law wsl_docker_setup_retries_after_failed:
  {Wsl.wsl_docker_setup_gate(True{}, True{}, Wsl.DockerPhaseFailed{}) == Wsl.DockerSetupStarted{} : Wsl.WslDockerSetupOutcomeKind}

law cua_engine_probe_none_on_builtin:
  for podman: Bool
  for docker: Wsl.DockerProbeKind
  for sock: Bool
  {Wsl.cua_engine_probe_state(True{}, podman, docker, sock) == Wsl.EngineNone{} : Wsl.CuaEngineStateKind}

law cua_engine_probe_ready_with_podman:
  for docker: Wsl.DockerProbeKind
  for sock: Bool
  {Wsl.cua_engine_probe_state(False{}, True{}, docker, sock) == Wsl.EngineReady{} : Wsl.CuaEngineStateKind}

law cua_engine_probe_ready_with_docker:
  for podman: Bool
  for sock: Bool
  {Wsl.cua_engine_probe_state(False{}, podman, Wsl.DockerProbeReady{}, sock) == Wsl.EngineReady{} : Wsl.CuaEngineStateKind}

law cua_engine_probe_ready_with_direct_sock:
  for podman: Bool
  {Wsl.cua_engine_probe_state(False{}, podman, Wsl.DockerProbeMissing{}, True{}) == Wsl.EngineReady{} : Wsl.CuaEngineStateKind}

law cua_engine_probe_permission_without_podman:
  for sock: Bool
  {Wsl.cua_engine_probe_state(False{}, False{}, Wsl.DockerProbePermission{}, sock) == Wsl.EnginePermission{} : Wsl.CuaEngineStateKind}

law cua_engine_probe_stopped_without_podman:
  for sock: Bool
  {Wsl.cua_engine_probe_state(False{}, False{}, Wsl.DockerProbeStopped{}, sock) == Wsl.EngineStopped{} : Wsl.CuaEngineStateKind}

law cua_engine_ui_hidden_when_builtin:
  for phase: Wsl.WslDockerPhaseKind
  for can_inst: Bool
  {Wsl.cua_ui_show_setup(Wsl.cua_engine_ui_state(Wsl.EngineNone{}, phase, can_inst)) == False{} : Bool}

law cua_engine_ui_never_installs_while_installing:
  for state: Wsl.CuaEngineStateKind
  for can_inst: Bool
  {Wsl.cua_ui_can_install(Wsl.cua_engine_ui_state(state, Wsl.DockerPhaseInstalling{}, can_inst)) == False{} : Bool}

law cua_engine_ui_never_installs_while_restarting:
  for state: Wsl.CuaEngineStateKind
  for can_inst: Bool
  {Wsl.cua_ui_can_install(Wsl.cua_engine_ui_state(state, Wsl.DockerPhaseRestarting{}, can_inst)) == False{} : Bool}

law cua_engine_ui_hidden_when_ready_and_idle:
  for can_inst: Bool
  {Wsl.cua_ui_show_setup(Wsl.cua_engine_ui_state(Wsl.EngineReady{}, Wsl.DockerPhaseIdle{}, can_inst)) == False{} : Bool}

law cua_engine_ui_never_installs_when_ready:
  for phase: Wsl.WslDockerPhaseKind
  for can_inst: Bool
  {Wsl.cua_ui_can_install(Wsl.cua_engine_ui_state(Wsl.EngineReady{}, phase, can_inst)) == False{} : Bool}

law cua_engine_ui_shows_setup_while_installing:
  for can_inst: Bool
  {Wsl.cua_ui_show_setup(Wsl.cua_engine_ui_state(Wsl.EngineReady{}, Wsl.DockerPhaseInstalling{}, can_inst)) == True{} : Bool}

law cua_engine_ui_shows_setup_while_restarting:
  for can_inst: Bool
  {Wsl.cua_ui_show_setup(Wsl.cua_engine_ui_state(Wsl.EngineReady{}, Wsl.DockerPhaseRestarting{}, can_inst)) == True{} : Bool}

law wsl_docker_restarts_when_group_changed:
  for server_in_group: Bool
  {Wsl.wsl_docker_needs_restart(True{}, server_in_group) == True{} : Bool}

law wsl_docker_restarts_when_server_lacks_group:
  for group_changed: Bool
  {Wsl.wsl_docker_needs_restart(group_changed, False{}) == True{} : Bool}

law wsl_docker_skips_restart_only_when_server_already_in_group:
  {Wsl.wsl_docker_needs_restart(False{}, True{}) == False{} : Bool}

# --- Linux browser installation strategy (`src/server/browser/install.ts`) ---

law linux_browser_ubuntu_no_systemd_unsupported_package:
  for has_pm: Bool
  {Inst.linux_browser_package_supported(has_pm, True{}, False{}) == False{} : Bool}

law linux_browser_unsupported_package_never_uses_package:
  for has_admin: Bool
  for has_build: Bool
  for has_tools: Bool
  for has_libs: Bool
  {Inst.browser_mode_uses_package(Inst.linux_browser_mode_from_support(False{}, has_admin, has_build, has_tools, has_libs)) == False{} : Bool}

law linux_browser_wsl2_uses_portable:
  for has_pm: Bool
  for has_admin: Bool
  {Inst.linux_browser_install_mode(has_pm, has_admin, True{}, False{}, True{}, True{}, True{}) == Inst.BrowserModePortable{} : Inst.LinuxBrowserInstallMode}

law linux_browser_portable_requires_libs:
  for pkg_ok: Bool
  for has_admin: Bool
  for has_build: Bool
  for has_tools: Bool
  {Inst.browser_mode_is_portable(Inst.linux_browser_mode_from_support(pkg_ok, has_admin, has_build, has_tools, False{})) == False{} : Bool}

law linux_browser_portable_requires_build:
  for pkg_ok: Bool
  for has_admin: Bool
  for has_tools: Bool
  for has_libs: Bool
  {Inst.browser_mode_is_portable(Inst.linux_browser_mode_from_support(pkg_ok, has_admin, False{}, has_tools, has_libs)) == False{} : Bool}

law linux_browser_portable_requires_tools:
  for pkg_ok: Bool
  for has_admin: Bool
  for has_build: Bool
  for has_libs: Bool
  {Inst.browser_mode_is_portable(Inst.linux_browser_mode_from_support(pkg_ok, has_admin, has_build, False{}, has_libs)) == False{} : Bool}

law linux_browser_auto_package_requires_admin:
  for pkg_ok: Bool
  for has_build: Bool
  for has_tools: Bool
  for has_libs: Bool
  {Inst.browser_mode_is_auto_package(Inst.linux_browser_mode_from_support(pkg_ok, False{}, has_build, has_tools, has_libs)) == False{} : Bool}

# --- UI layout: vertical-only scroll panes, wrapping buttons & side-panel headers (`src/web/sideFollowUp.ts`) ---

law vertical_scroll_with_visible_x_computes_to_auto:
  {UiLayout.effective_overflow_x(True{}, UiLayout.OverflowXVisible{}) == UiLayout.OverflowXAuto{} : UiLayout.OverflowXPolicy}

law vertical_scroll_visible_x_never_locked:
  for y_auto: Bool
  {UiLayout.scroll_pane_horizontal_locked(UiLayout.AxisVerticalOnly{}, y_auto, UiLayout.OverflowXVisible{}) == False{} : Bool}

law vertical_scroll_required_x_always_locked:
  for y_auto: Bool
  {UiLayout.scroll_pane_horizontal_locked(UiLayout.AxisVerticalOnly{}, y_auto, UiLayout.required_overflow_x(UiLayout.AxisVerticalOnly{})) == True{} : Bool}

law dynamic_button_nowrap_never_valid:
  for radius: UiLayout.RadiusPolicy
  {UiLayout.button_wrap_valid(UiLayout.LabelDynamic{}, UiLayout.WrapNowrap{}, radius) == False{} : Bool}

law dynamic_button_pill999_never_valid:
  for wrap: UiLayout.WrapPolicy
  {UiLayout.button_wrap_valid(UiLayout.LabelDynamic{}, wrap, UiLayout.RadiusPill999{}) == False{} : Bool}

law dynamic_button_canonical_policy_valid:
  for kind: UiLayout.ButtonLabelKind
  {UiLayout.button_spec_valid(kind, UiLayout.button_policy(kind)) == True{} : Bool}

law side_panel_meta_always_full_width:
  for panel: UiLayout.SidePanelKind
  for pointer: UiLayout.PointerKind
  for ctrl: UiLayout.HeaderControlKind
  {UiLayout.header_meta_full_width(UiLayout.side_panel_header_policy(panel, pointer, ctrl)) == True{} : Bool}

law side_panel_header_controls_always_uniform_compact:
  for panel: UiLayout.SidePanelKind
  for pointer: UiLayout.PointerKind
  for ctrl: UiLayout.HeaderControlKind
  {UiLayout.header_visual_compact(UiLayout.side_panel_header_policy(panel, pointer, ctrl)) == True{} : Bool}

law side_panel_coarse_pointer_always_reaches_44:
  for panel: UiLayout.SidePanelKind
  for ctrl: UiLayout.HeaderControlKind
  {UiLayout.header_touch_reach_44(UiLayout.side_panel_header_policy(panel, UiLayout.PointerCoarse{}, ctrl)) == True{} : Bool}

law side_panel_header_never_overlaps_adjacent:
  for panel: UiLayout.SidePanelKind
  for pointer: UiLayout.PointerKind
  for ctrl: UiLayout.HeaderControlKind
  {UiLayout.header_no_adjacent_overlap(UiLayout.side_panel_header_policy(panel, pointer, ctrl)) == True{} : Bool}

law eager_component_in_lazy_sheet_never_valid:
  {UiLayout.css_placement_valid(UiLayout.MountEager{}, UiLayout.SheetLazy{}) == False{} : Bool}

law eager_sheet_always_loaded:
  for lazy_visited: Bool
  {UiLayout.stylesheet_loaded(UiLayout.SheetEager{}, lazy_visited) == True{} : Bool}

law lazy_sheet_unloaded_before_first_click:
  {UiLayout.stylesheet_loaded(UiLayout.SheetLazy{}, False{}) == False{} : Bool}

law required_stylesheet_always_valid:
  for mount: UiLayout.ComponentMount
  {UiLayout.css_placement_valid(mount, UiLayout.required_stylesheet_load(mount)) == True{} : Bool}

law css_placement_valid_iff_styled_before_first_click:
  for mount: UiLayout.ComponentMount
  for sheet: UiLayout.StylesheetLoad
  {UiLayout.css_placement_valid(mount, sheet) == UiLayout.styled_before_first_click(mount, sheet) : Bool}

law settings_scroll_card_canonical_policy_valid:
  for card: UiLayout.SettingsScrollCard
  for compact: Bool
  {UiLayout.settings_scroll_box_valid(UiLayout.settings_card_scroll_policy(card, compact)) == True{} : Bool}

law settings_scroll_unbounded_never_valid:
  for y_auto: Bool
  for declared_x: UiLayout.OverflowXPolicy
  for header_out: Bool
  {UiLayout.settings_scroll_box_valid(UiLayout.BoxSpec{False{}, y_auto, declared_x, header_out}) == False{} : Bool}

law settings_scroll_visible_x_never_valid:
  for has_cap: Bool
  for y_auto: Bool
  for header_out: Bool
  {UiLayout.settings_scroll_box_valid(UiLayout.BoxSpec{has_cap, y_auto, UiLayout.OverflowXVisible{}, header_out}) == False{} : Bool}

law settings_scroll_without_y_auto_never_valid:
  for has_cap: Bool
  for declared_x: UiLayout.OverflowXPolicy
  for header_out: Bool
  {UiLayout.settings_scroll_box_valid(UiLayout.BoxSpec{has_cap, False{}, declared_x, header_out}) == False{} : Bool}

law settings_scroll_header_inside_never_valid:
  for has_cap: Bool
  for y_auto: Bool
  for declared_x: UiLayout.OverflowXPolicy
  {UiLayout.settings_scroll_box_valid(UiLayout.BoxSpec{has_cap, y_auto, declared_x, False{}}) == False{} : Bool}

law settings_scroll_empty_never_scrolls:
  for overflow: Bool
  for spec: UiLayout.ScrollBoxSpec
  {UiLayout.settings_card_scrolls_when_overflow(False{}, overflow, spec) == False{} : Bool}

law settings_scroll_overflow_always_scrolls_for_canonical:
  for card: UiLayout.SettingsScrollCard
  for compact: Bool
  {UiLayout.settings_card_scrolls_when_overflow(True{}, True{}, UiLayout.settings_card_scroll_policy(card, compact)) == True{} : Bool}

law dropdown_picker_canonical_policy_valid:
  for picker: UiLayout.DropdownPickerKind
  for viewport: UiLayout.ViewportClass
  for pointer: UiLayout.PointerKind
  {UiLayout.dropdown_picker_valid(pointer, UiLayout.dropdown_picker_policy(picker, viewport, pointer)) == True{} : Bool}

law dropdown_picker_always_native_select:
  for picker: UiLayout.DropdownPickerKind
  for viewport: UiLayout.ViewportClass
  for pointer: UiLayout.PointerKind
  {UiLayout.picker_control(UiLayout.dropdown_picker_policy(picker, viewport, pointer)) == UiLayout.ControlNativeSelect{} : UiLayout.PickerControlKind}

law dropdown_picker_never_horizontal_scroll:
  for picker: UiLayout.DropdownPickerKind
  for viewport: UiLayout.ViewportClass
  for pointer: UiLayout.PointerKind
  {UiLayout.picker_horizontal_scroll(UiLayout.dropdown_picker_policy(picker, viewport, pointer)) == False{} : Bool}

law dropdown_picker_segmented_never_valid:
  for pointer: UiLayout.PointerKind
  for hscroll: Bool
  for touch_44: Bool
  for guard: Bool
  {UiLayout.dropdown_picker_valid(pointer, UiLayout.PickerSpec{UiLayout.ControlHorizontalSegmented{}, hscroll, touch_44, guard}) == False{} : Bool}

law dropdown_picker_horizontal_scroll_never_valid:
  for pointer: UiLayout.PointerKind
  for ctrl: UiLayout.PickerControlKind
  for touch_44: Bool
  for guard: Bool
  {UiLayout.dropdown_picker_valid(pointer, UiLayout.PickerSpec{ctrl, True{}, touch_44, guard}) == False{} : Bool}

law dropdown_picker_coarse_requires_44:
  for ctrl: UiLayout.PickerControlKind
  for hscroll: Bool
  for guard: Bool
  {UiLayout.dropdown_picker_valid(UiLayout.PointerCoarse{}, UiLayout.PickerSpec{ctrl, hscroll, False{}, guard}) == False{} : Bool}

law dropdown_picker_missing_paused_guard_never_valid:
  for pointer: UiLayout.PointerKind
  for ctrl: UiLayout.PickerControlKind
  for hscroll: Bool
  for touch_44: Bool
  {UiLayout.dropdown_picker_valid(pointer, UiLayout.PickerSpec{ctrl, hscroll, touch_44, False{}}) == False{} : Bool}

law dropdown_picker_viewport_uniform:
  for picker: UiLayout.DropdownPickerKind
  for vp1: UiLayout.ViewportClass
  for vp2: UiLayout.ViewportClass
  for pointer: UiLayout.PointerKind
  {UiLayout.picker_control(UiLayout.dropdown_picker_policy(picker, vp1, pointer)) == UiLayout.picker_control(UiLayout.dropdown_picker_policy(picker, vp2, pointer)) : UiLayout.PickerControlKind}

# --- Task map: density, semantic zoom, lineage highlighting, filtering & fullscreen details (`src/web/taskMap.ts`) ---

law task_map_complex_defaults_compact:
  {TaskMap.resolved_density(TaskMap.CountAtLeast7{}, TaskMap.DensityAuto{}) == TaskMap.ModeCompact{} : TaskMap.DensityMode}

law task_map_small_defaults_detailed:
  {TaskMap.resolved_density(TaskMap.CountBelow7{}, TaskMap.DensityAuto{}) == TaskMap.ModeDetailed{} : TaskMap.DensityMode}

law task_map_semantic_zoom_always_compacts:
  for band: TaskMap.CountBand
  for choice: TaskMap.DensityChoice
  {TaskMap.effective_compact(band, choice, TaskMap.ZoomSemantic{}) == True{} : Bool}

law task_map_bypass_shortcut_never_lit:
  {TaskMap.edge_visual(TaskMap.EdgeShortcutBypass{}) == TaskMap.VisualOff{} : TaskMap.EdgeVisual}

law task_map_direct_edge_always_on:
  {TaskMap.edge_visual(TaskMap.EdgeDirect{}) == TaskMap.VisualOn{} : TaskMap.EdgeVisual}

law task_map_chain_edge_soft_lit:
  {TaskMap.edge_visual(TaskMap.EdgeChain{}) == TaskMap.VisualChain{} : TaskMap.EdgeVisual}

law task_map_unrelated_node_always_dimmed:
  {TaskMap.node_dimmed(TaskMap.RoleUnrelated{}) == True{} : Bool}

law task_map_isolation_in_chain_always_visible:
  for filt: TaskMap.MapFilter
  for finished: Bool
  for attention: Bool
  {TaskMap.task_visible(TaskMap.IsoInChain{}, filt, finished, attention) == True{} : Bool}

law task_map_isolation_outside_chain_always_hidden:
  for filt: TaskMap.MapFilter
  for finished: Bool
  for attention: Bool
  {TaskMap.task_visible(TaskMap.IsoOutsideChain{}, filt, finished, attention) == False{} : Bool}

law task_map_active_filter_hides_finished:
  for attention: Bool
  {TaskMap.task_visible(TaskMap.IsoOff{}, TaskMap.FilterActive{}, True{}, attention) == False{} : Bool}

law task_map_attention_filter_requires_attention:
  for finished: Bool
  {TaskMap.task_visible(TaskMap.IsoOff{}, TaskMap.FilterAttention{}, finished, False{}) == False{} : Bool}

law task_map_fullscreen_wide_nonblocking:
  {TaskMap.details_mode(True{}, TaskMap.ViewportWide{}, True{}) == TaskMap.DetailsSideBySide{} : TaskMap.DetailsMode}

law task_map_inline_preserves_modal_drawer:
  for width: TaskMap.ViewportWidth
  {TaskMap.details_mode(False{}, width, True{}) == TaskMap.DetailsModalDrawer{} : TaskMap.DetailsMode}

law task_map_fullscreen_wide_escape_closes_details_first:
  {TaskMap.fullscreen_escape_action(TaskMap.ViewportWide{}, True{}) == TaskMap.EscCloseDetails{} : TaskMap.EscapeAction}

law task_map_hidden_chosen_never_drives_focus:
  for has_chosen: Bool
  {TaskMap.resolve_focus(has_chosen, False{}, False{}, False{}) == TaskMap.FocusNone{} : TaskMap.FocusTarget}

law task_map_visible_chosen_wins_over_hover:
  for has_hovered: Bool
  for hovered_visible: Bool
  {TaskMap.resolve_focus(True{}, True{}, has_hovered, hovered_visible) == TaskMap.FocusChosen{} : TaskMap.FocusTarget}

# --- Read-only background restart resume & manual Q&A retry (`src/shared/durable.ts`) ---

law bg_resume_never_when_closing:
  for tv: Bool
  for hi: Bool
  for pp: Bool
  for r: Nat
  for l: Nat
  {Dur.background_resume_step(tv, hi, pp, True{}, r, l) == Dur.BgUnavailable{} : Dur.BackgroundResumeStep}

law bg_resume_never_when_invalid_target:
  for hi: Bool
  for pp: Bool
  for cl: Bool
  for r: Nat
  for l: Nat
  {Dur.background_resume_step(False{}, hi, pp, cl, r, l) == Dur.BgUnavailable{} : Dur.BackgroundResumeStep}

law bg_resume_never_when_no_input:
  for tv: Bool
  for pp: Bool
  for cl: Bool
  for r: Nat
  for l: Nat
  {Dur.background_resume_step(tv, False{}, pp, cl, r, l) == Dur.BgUnavailable{} : Dur.BackgroundResumeStep}

law bg_resume_never_when_paused:
  for tv: Bool
  for hi: Bool
  for cl: Bool
  for r: Nat
  for l: Nat
  {Dur.background_resume_step(tv, hi, True{}, cl, r, l) == Dur.BgUnavailable{} : Dur.BackgroundResumeStep}

law bg_resume_exhausted_when_limit_zero:
  for r: Nat
  {Dur.background_resume_step(True{}, True{}, False{}, False{}, r, 0n) == Dur.BgExhausted{} : Dur.BackgroundResumeStep}

law bg_resume_exhausted_at_or_past_limit:
  for n: Nat
  for d: Nat
  {Dur.background_resume_step(True{}, True{}, False{}, False{}, Nat.add(n, d), n) == Dur.BgExhausted{} : Dur.BackgroundResumeStep}

law bg_resume_proceeds_when_valid_and_under_limit:
  for r: Nat
  for d: Nat
  {Dur.background_resume_step(True{}, True{}, False{}, False{}, r, Nat.add(r, 1n+d)) == Dur.BgResume{} : Dur.BackgroundResumeStep}

law ask_retry_requires_thread:
  for so: Bool
  for ta: Bool
  for tr: Bool
  for hq: Bool
  for ts: Bool
  for pp: Bool
  for cl: Bool
  {Dur.ask_retry_allowed(False{}, so, ta, tr, hq, ts, pp, cl) == False{} : Bool}

law ask_retry_requires_same_owner:
  for te: Bool
  for ta: Bool
  for tr: Bool
  for hq: Bool
  for ts: Bool
  for pp: Bool
  for cl: Bool
  {Dur.ask_retry_allowed(te, False{}, ta, tr, hq, ts, pp, cl) == False{} : Bool}

law ask_retry_requires_agent_target:
  for te: Bool
  for so: Bool
  for tr: Bool
  for hq: Bool
  for ts: Bool
  for pp: Bool
  for cl: Bool
  {Dur.ask_retry_allowed(te, so, False{}, tr, hq, ts, pp, cl) == False{} : Bool}

law ask_retry_requires_retryable_status:
  for te: Bool
  for so: Bool
  for ta: Bool
  for hq: Bool
  for ts: Bool
  for pp: Bool
  for cl: Bool
  {Dur.ask_retry_allowed(te, so, ta, False{}, hq, ts, pp, cl) == False{} : Bool}

law ask_retry_requires_question:
  for te: Bool
  for so: Bool
  for ta: Bool
  for tr: Bool
  for ts: Bool
  for pp: Bool
  for cl: Bool
  {Dur.ask_retry_allowed(te, so, ta, tr, False{}, ts, pp, cl) == False{} : Bool}

law ask_retry_refused_while_streaming:
  for te: Bool
  for so: Bool
  for ta: Bool
  for tr: Bool
  for hq: Bool
  for pp: Bool
  for cl: Bool
  {Dur.ask_retry_allowed(te, so, ta, tr, hq, True{}, pp, cl) == False{} : Bool}

law ask_retry_refused_when_paused:
  for te: Bool
  for so: Bool
  for ta: Bool
  for tr: Bool
  for hq: Bool
  for ts: Bool
  for cl: Bool
  {Dur.ask_retry_allowed(te, so, ta, tr, hq, ts, True{}, cl) == False{} : Bool}

law ask_retry_refused_when_closing:
  for te: Bool
  for so: Bool
  for ta: Bool
  for tr: Bool
  for hq: Bool
  for ts: Bool
  for pp: Bool
  {Dur.ask_retry_allowed(te, so, ta, tr, hq, ts, pp, True{}) == False{} : Bool}

law ask_retry_allows_valid:
  {Dur.ask_retry_allowed(True{}, True{}, True{}, True{}, True{}, False{}, False{}, False{}) == True{} : Bool}

# Completed requirements-clarification (`discovery`) chats are always finished and never need attention,
# so they are hidden under both the Active ("未完成") and Needs attention ("需注意") quick filters while
# remaining visible under All ("全部"). Incomplete discovery chats stay visible under Active.
law task_map_completed_discovery_always_finished:
  for done_signal: Bool
  for held: Bool
  for stalled: Bool
  for unshared: Bool
  {TaskMap.task_is_finished(True{}, done_signal, held, stalled, unshared) == True{} : Bool}

law task_map_completed_discovery_never_attention:
  for has_attention_signal: Bool
  {TaskMap.task_needs_attention(True{}, has_attention_signal) == False{} : Bool}

law task_map_completed_discovery_hidden_in_active_filter:
  for done_signal: Bool
  for held: Bool
  for stalled: Bool
  for unshared: Bool
  for has_attention_signal: Bool
  {TaskMap.task_visible(
    TaskMap.IsoOff{},
    TaskMap.FilterActive{},
    TaskMap.task_is_finished(True{}, done_signal, held, stalled, unshared),
    TaskMap.task_needs_attention(True{}, has_attention_signal)
  ) == False{} : Bool}

law task_map_completed_discovery_hidden_in_attention_filter:
  for done_signal: Bool
  for held: Bool
  for stalled: Bool
  for unshared: Bool
  for has_attention_signal: Bool
  {TaskMap.task_visible(
    TaskMap.IsoOff{},
    TaskMap.FilterAttention{},
    TaskMap.task_is_finished(True{}, done_signal, held, stalled, unshared),
    TaskMap.task_needs_attention(True{}, has_attention_signal)
  ) == False{} : Bool}

law task_map_completed_discovery_visible_in_all_filter:
  for done_signal: Bool
  for held: Bool
  for stalled: Bool
  for unshared: Bool
  for has_attention_signal: Bool
  {TaskMap.task_visible(
    TaskMap.IsoOff{},
    TaskMap.FilterAll{},
    TaskMap.task_is_finished(True{}, done_signal, held, stalled, unshared),
    TaskMap.task_needs_attention(True{}, has_attention_signal)
  ) == True{} : Bool}

law task_map_incomplete_discovery_visible_in_active_filter:
  for held: Bool
  for stalled: Bool
  for unshared: Bool
  for has_attention_signal: Bool
  {TaskMap.task_visible(
    TaskMap.IsoOff{},
    TaskMap.FilterActive{},
    TaskMap.task_is_finished(False{}, False{}, held, stalled, unshared),
    TaskMap.task_needs_attention(False{}, has_attention_signal)
  ) == True{} : Bool}

# --- Project auto-advance adjustment auto-apply invariants ---

law manual_review_never_auto_applies_adjustments:
  for automatic: Bool
  for initial: Bool
  {Proj.adjustment_auto_applies(Proj.ReviewManual{}, automatic, initial) == False{} : Bool}

law manual_request_never_auto_applies_adjustments:
  for mode: Proj.TaskReviewMode
  for initial: Bool
  {Proj.adjustment_auto_applies(mode, False{}, initial) == False{} : Bool}

law initial_review_never_auto_applies_adjustments:
  for mode: Proj.TaskReviewMode
  for automatic: Bool
  {Proj.adjustment_auto_applies(mode, automatic, True{}) == False{} : Bool}

law auto_review_auto_applies_automatic_non_initial:
  {Proj.adjustment_auto_applies(Proj.ReviewAuto{}, True{}, False{}) == True{} : Bool}

law auto_adjustment_never_applies_goal:
  for purpose_by_user: Bool
  {Proj.adjustment_item_auto_applicable(Proj.AdjGoal{}, purpose_by_user) == False{} : Bool}

law auto_adjustment_never_applies_brief:
  for purpose_by_user: Bool
  {Proj.adjustment_item_auto_applicable(Proj.AdjBrief{}, purpose_by_user) == False{} : Bool}

law auto_adjustment_never_overwrites_user_purpose:
  {Proj.adjustment_item_auto_applicable(Proj.AdjPurpose{}, True{}) == False{} : Bool}

law auto_adjustment_never_writes_project_goal:
  {Proj.may_write_project_goal(Proj.GoalByAutoAdjustment{}) == False{} : Bool}

law auto_adjustment_applies_board_task_items:
  {Bool.and(
    Bool.and(
      Proj.auto_apply_item_permitted(Proj.ReviewAuto{}, True{}, False{}, Proj.AdjAdd{}, False{}),
      Proj.auto_apply_item_permitted(Proj.ReviewAuto{}, True{}, False{}, Proj.AdjReopen{}, False{})
    ),
    Bool.and(
      Proj.auto_apply_item_permitted(Proj.ReviewAuto{}, True{}, False{}, Proj.AdjMessage{}, False{}),
      Proj.auto_apply_item_permitted(Proj.ReviewAuto{}, True{}, False{}, Proj.AdjPurpose{}, False{})
    )
  ) == True{} : Bool}

law auto_adjustment_item_never_permits_goal_or_brief:
  for mode: Proj.TaskReviewMode
  for automatic: Bool
  for initial: Bool
  for purpose_by_user: Bool
  {Bool.or(
    Proj.auto_apply_item_permitted(mode, automatic, initial, Proj.AdjGoal{}, purpose_by_user),
    Proj.auto_apply_item_permitted(mode, automatic, initial, Proj.AdjBrief{}, purpose_by_user)
  ) == False{} : Bool}

# --- Long-term memory Settings UI: strict Add-a-note vs Search/browse isolation and scope/kind filtering ---

law memory_ui_add_text_preserves_search:
  for add: Feat.MemoryUiAddDraft
  for search: Feat.MemoryUiSearchState
  for t: Bool
  {Feat.memory_ui_panel_search(Feat.memory_ui_reduce(Feat.MemUiPanelState{add, search}, Feat.MemActSetAddText{t})) == search : Feat.MemoryUiSearchState}

law memory_ui_add_scope_preserves_search:
  for add: Feat.MemoryUiAddDraft
  for search: Feat.MemoryUiSearchState
  for sc: Feat.MemoryUiNoteScope
  {Feat.memory_ui_panel_search(Feat.memory_ui_reduce(Feat.MemUiPanelState{add, search}, Feat.MemActSetAddScope{sc})) == search : Feat.MemoryUiSearchState}

law memory_ui_add_kind_preserves_search:
  for add: Feat.MemoryUiAddDraft
  for search: Feat.MemoryUiSearchState
  for k: Feat.MemoryUiNoteKind
  {Feat.memory_ui_panel_search(Feat.memory_ui_reduce(Feat.MemUiPanelState{add, search}, Feat.MemActSetAddKind{k})) == search : Feat.MemoryUiSearchState}

law memory_ui_clear_add_preserves_search:
  for add: Feat.MemoryUiAddDraft
  for search: Feat.MemoryUiSearchState
  {Feat.memory_ui_panel_search(Feat.memory_ui_reduce(Feat.MemUiPanelState{add, search}, Feat.MemActClearAddSubmit{})) == search : Feat.MemoryUiSearchState}

law memory_ui_search_query_preserves_add:
  for add: Feat.MemoryUiAddDraft
  for search: Feat.MemoryUiSearchState
  for q: Bool
  {Feat.memory_ui_panel_add(Feat.memory_ui_reduce(Feat.MemUiPanelState{add, search}, Feat.MemActSetSearchQuery{q})) == add : Feat.MemoryUiAddDraft}

law memory_ui_search_scope_preserves_add:
  for add: Feat.MemoryUiAddDraft
  for search: Feat.MemoryUiSearchState
  for sc: Feat.MemoryUiScopeFilter
  {Feat.memory_ui_panel_add(Feat.memory_ui_reduce(Feat.MemUiPanelState{add, search}, Feat.MemActSetSearchScope{sc})) == add : Feat.MemoryUiAddDraft}

law memory_ui_search_kind_preserves_add:
  for add: Feat.MemoryUiAddDraft
  for search: Feat.MemoryUiSearchState
  for k: Feat.MemoryUiKindFilter
  {Feat.memory_ui_panel_add(Feat.memory_ui_reduce(Feat.MemUiPanelState{add, search}, Feat.MemActSetSearchKind{k})) == add : Feat.MemoryUiAddDraft}

law memory_ui_reset_search_preserves_add:
  for add: Feat.MemoryUiAddDraft
  for search: Feat.MemoryUiSearchState
  {Feat.memory_ui_panel_add(Feat.memory_ui_reduce(Feat.MemUiPanelState{add, search}, Feat.MemActResetSearch{})) == add : Feat.MemoryUiAddDraft}

law memory_ui_reset_search_clears_all_filters:
  for add: Feat.MemoryUiAddDraft
  for search: Feat.MemoryUiSearchState
  {Feat.memory_ui_panel_search(Feat.memory_ui_reduce(Feat.MemUiPanelState{add, search}, Feat.MemActResetSearch{})) == Feat.MemUiSearchState{False{}, Feat.MemFilterScopeAll{}, Feat.MemFilterKindAll{}} : Feat.MemoryUiSearchState}

law memory_ui_scope_all_matches_every_scope:
  for sc: Feat.MemoryUiNoteScope
  {Feat.memory_ui_matches_scope(sc, Feat.MemFilterScopeAll{}) == True{} : Bool}

law memory_ui_kind_all_matches_every_kind:
  for k: Feat.MemoryUiNoteKind
  {Feat.memory_ui_matches_kind(k, Feat.MemFilterKindAll{}) == True{} : Bool}

law memory_ui_everywhere_filter_excludes_folder:
  {Feat.memory_ui_matches_scope(Feat.MemUiFolderA{}, Feat.MemFilterScopeEverywhere{}) == False{} : Bool}

law memory_ui_everywhere_filter_excludes_group:
  {Feat.memory_ui_matches_scope(Feat.MemUiGroupA{}, Feat.MemFilterScopeEverywhere{}) == False{} : Bool}

law memory_ui_text_mismatch_excludes_note:
  for ns: Feat.MemoryUiNoteState
  for nsc: Feat.MemoryUiNoteScope
  for nk: Feat.MemoryUiNoteKind
  for tab: Feat.MemoryUiNoteState
  for sf: Feat.MemoryUiScopeFilter
  for kf: Feat.MemoryUiKindFilter
  {Feat.memory_ui_note_matches(ns, nsc, nk, tab, sf, kf, False{}) == False{} : Bool}

law memory_ui_empty_kind_empty_when_unfiltered:
  {Feat.memory_ui_empty_kind(False{}, Feat.MemFilterScopeAll{}, Feat.MemFilterKindAll{}) == Feat.MemUiEmptyState{} : Feat.MemoryUiEmptyKind}

law memory_ui_empty_kind_no_match_on_query:
  for sf: Feat.MemoryUiScopeFilter
  for kf: Feat.MemoryUiKindFilter
  {Feat.memory_ui_empty_kind(True{}, sf, kf) == Feat.MemUiNoMatch{} : Feat.MemoryUiEmptyKind}

law memory_ui_empty_kind_no_match_on_scope_filter:
  for kf: Feat.MemoryUiKindFilter
  {Feat.memory_ui_empty_kind(False{}, Feat.MemFilterScopeEverywhere{}, kf) == Feat.MemUiNoMatch{} : Feat.MemoryUiEmptyKind}

law memory_ui_empty_kind_no_match_on_kind_filter:
  for sf: Feat.MemoryUiScopeFilter
  {Feat.memory_ui_empty_kind(False{}, sf, Feat.MemFilterKindFact{}) == Feat.MemUiNoMatch{} : Feat.MemoryUiEmptyKind}

law memory_ui_clear_add_postcondition:
  for at: Bool
  for asc: Feat.MemoryUiNoteScope
  for ak: Feat.MemoryUiNoteKind
  for search: Feat.MemoryUiSearchState
  {Feat.memory_ui_panel_add(Feat.memory_ui_reduce(Feat.MemUiPanelState{Feat.MemUiAddDraft{at, asc, ak}, search}, Feat.MemActClearAddSubmit{})) == Feat.MemUiAddDraft{False{}, asc, Feat.MemUiKindNone{}} : Feat.MemoryUiAddDraft}

law memory_ui_state_mismatch_active_pending:
  for nsc: Feat.MemoryUiNoteScope
  for nk: Feat.MemoryUiNoteKind
  for sf: Feat.MemoryUiScopeFilter
  for kf: Feat.MemoryUiKindFilter
  for text_ok: Bool
  {Feat.memory_ui_note_matches(Feat.MemUiActive{}, nsc, nk, Feat.MemUiPending{}, sf, kf, text_ok) == False{} : Bool}

law memory_ui_state_mismatch_active_archived:
  for nsc: Feat.MemoryUiNoteScope
  for nk: Feat.MemoryUiNoteKind
  for sf: Feat.MemoryUiScopeFilter
  for kf: Feat.MemoryUiKindFilter
  for text_ok: Bool
  {Feat.memory_ui_note_matches(Feat.MemUiActive{}, nsc, nk, Feat.MemUiArchived{}, sf, kf, text_ok) == False{} : Bool}

law memory_ui_folder_a_filter_excludes_everywhere:
  {Feat.memory_ui_matches_scope(Feat.MemUiEverywhere{}, Feat.MemFilterScopeFolderA{}) == False{} : Bool}

law memory_ui_folder_a_filter_excludes_folder_b:
  {Feat.memory_ui_matches_scope(Feat.MemUiFolderB{}, Feat.MemFilterScopeFolderA{}) == False{} : Bool}

law memory_ui_folder_a_filter_excludes_group:
  {Feat.memory_ui_matches_scope(Feat.MemUiGroupA{}, Feat.MemFilterScopeFolderA{}) == False{} : Bool}

law memory_ui_kind_none_excludes_fact:
  {Feat.memory_ui_matches_kind(Feat.MemUiKindFact{}, Feat.MemFilterKindNone{}) == False{} : Bool}

law memory_ui_kind_fact_excludes_none:
  {Feat.memory_ui_matches_kind(Feat.MemUiKindNone{}, Feat.MemFilterKindFact{}) == False{} : Bool}

# Multi-folder project extra-root update and validation invariants (`src/server/projectFolders.ts`).
law project_extra_roots_require_primary_root:
  for is_proj: Bool
  for busy: Bool
  for unshared: Bool
  for conf: Bool
  {Proj.can_update_project_extra_roots(False{}, is_proj, busy, unshared, conf) == False{} : Bool}

law project_extra_roots_require_project:
  for has_root: Bool
  for busy: Bool
  for unshared: Bool
  for conf: Bool
  {Proj.can_update_project_extra_roots(has_root, False{}, busy, unshared, conf) == False{} : Bool}

law project_extra_roots_refused_while_busy:
  for has_root: Bool
  for is_proj: Bool
  for unshared: Bool
  for conf: Bool
  {Proj.can_update_project_extra_roots(has_root, is_proj, True{}, unshared, conf) == False{} : Bool}

law project_extra_roots_unshared_removal_needs_confirm:
  {Proj.can_update_project_extra_roots(True{}, True{}, False{}, True{}, False{}) == False{} : Bool}

law project_extra_roots_confirmed_removal_allowed:
  {Proj.can_update_project_extra_roots(True{}, True{}, False{}, True{}, True{}) == True{} : Bool}

law project_extra_roots_clean_update_allowed:
  for conf: Bool
  {Proj.can_update_project_extra_roots(True{}, True{}, False{}, False{}, conf) == True{} : Bool}

law project_extra_root_refuses_over_limit:
  for nd: Bool
  for nn: Bool
  for ed: Bool
  {Proj.project_extra_root_valid(False{}, nd, nn, ed) == False{} : Bool}

law project_extra_root_refuses_duplicate:
  for lim: Bool
  for nn: Bool
  for ed: Bool
  {Proj.project_extra_root_valid(lim, False{}, nn, ed) == False{} : Bool}

law project_extra_root_refuses_nested:
  for lim: Bool
  for nd: Bool
  for ed: Bool
  {Proj.project_extra_root_valid(lim, nd, False{}, ed) == False{} : Bool}

law project_extra_root_refuses_disallowed_edit:
  for lim: Bool
  for nd: Bool
  for nn: Bool
  {Proj.project_extra_root_valid(lim, nd, nn, False{}) == False{} : Bool}

law project_extra_root_valid_all_pass:
  {Proj.project_extra_root_valid(True{}, True{}, True{}, True{}) == True{} : Bool}

# Project working state ledger UI (src/web/projectLedger.ts): Add-entry vs. Search/filter isolation
# and exact category/text filtering.
law ledger_ui_add_text_preserves_search:
  for add: Feat.LedgerUiAddDraft
  for search: Feat.LedgerUiSearchState
  for has_text: Bool
  {Feat.ledger_ui_panel_search(Feat.ledger_ui_reduce(Feat.LedgerUiPanelState{add, search}, Feat.LedgerActSetAddText{has_text})) == search : Feat.LedgerUiSearchState}

law ledger_ui_add_category_preserves_search:
  for add: Feat.LedgerUiAddDraft
  for search: Feat.LedgerUiSearchState
  for cat: Feat.LedgerUiCategory
  {Feat.ledger_ui_panel_search(Feat.ledger_ui_reduce(Feat.LedgerUiPanelState{add, search}, Feat.LedgerActSetAddCategory{cat})) == search : Feat.LedgerUiSearchState}

law ledger_ui_clear_add_preserves_search:
  for add: Feat.LedgerUiAddDraft
  for search: Feat.LedgerUiSearchState
  {Feat.ledger_ui_panel_search(Feat.ledger_ui_reduce(Feat.LedgerUiPanelState{add, search}, Feat.LedgerActClearAddSubmit{})) == search : Feat.LedgerUiSearchState}

law ledger_ui_clear_add_postcondition:
  for at: Bool
  for ac: Feat.LedgerUiCategory
  for search: Feat.LedgerUiSearchState
  {Feat.ledger_ui_panel_add(Feat.ledger_ui_reduce(Feat.LedgerUiPanelState{Feat.LedgerUiAddDraft{at, ac}, search}, Feat.LedgerActClearAddSubmit{})) == Feat.LedgerUiAddDraft{False{}, ac} : Feat.LedgerUiAddDraft}

law ledger_ui_search_query_preserves_add:
  for add: Feat.LedgerUiAddDraft
  for search: Feat.LedgerUiSearchState
  for has_query: Bool
  {Feat.ledger_ui_panel_add(Feat.ledger_ui_reduce(Feat.LedgerUiPanelState{add, search}, Feat.LedgerActSetSearchQuery{has_query})) == add : Feat.LedgerUiAddDraft}

law ledger_ui_search_category_preserves_add:
  for add: Feat.LedgerUiAddDraft
  for search: Feat.LedgerUiSearchState
  for cat: Feat.LedgerUiCategoryFilter
  {Feat.ledger_ui_panel_add(Feat.ledger_ui_reduce(Feat.LedgerUiPanelState{add, search}, Feat.LedgerActSetSearchCategory{cat})) == add : Feat.LedgerUiAddDraft}

law ledger_ui_reset_search_preserves_add:
  for add: Feat.LedgerUiAddDraft
  for search: Feat.LedgerUiSearchState
  {Feat.ledger_ui_panel_add(Feat.ledger_ui_reduce(Feat.LedgerUiPanelState{add, search}, Feat.LedgerActResetSearch{})) == add : Feat.LedgerUiAddDraft}

law ledger_ui_reset_search_clears_all_filters:
  for add: Feat.LedgerUiAddDraft
  for search: Feat.LedgerUiSearchState
  {Feat.ledger_ui_panel_search(Feat.ledger_ui_reduce(Feat.LedgerUiPanelState{add, search}, Feat.LedgerActResetSearch{})) == Feat.LedgerUiSearchState{False{}, Feat.LedgerFilterAll{}} : Feat.LedgerUiSearchState}

law ledger_ui_reset_all_clears_add_and_search:
  for add: Feat.LedgerUiAddDraft
  for search: Feat.LedgerUiSearchState
  {Feat.ledger_ui_reduce(Feat.LedgerUiPanelState{add, search}, Feat.LedgerActResetAll{}) == Feat.LedgerUiPanelState{Feat.LedgerUiAddDraft{False{}, Feat.LedgerCatConstraint{}}, Feat.LedgerUiSearchState{False{}, Feat.LedgerFilterAll{}}} : Feat.LedgerUiPanelState}

law ledger_ui_category_all_matches_every_category:
  for cat: Feat.LedgerUiCategory
  {Feat.ledger_ui_matches_category(cat, Feat.LedgerFilterAll{}) == True{} : Bool}

# Universal exact self-match (4 pairs) and pairwise mutual exclusivity (12 pairs) across all 4 ledger categories.
law ledger_ui_category_filter_exact_match:
  for c1: Feat.LedgerUiCategory
  for c2: Feat.LedgerUiCategory
  {Feat.ledger_ui_matches_category(c1, Feat.ledger_ui_filter_of(c2)) == Feat.ledger_ui_cat_eq(c1, c2) : Bool}

law ledger_ui_text_mismatch_excludes_entry:
  for cat: Feat.LedgerUiCategory
  for cf: Feat.LedgerUiCategoryFilter
  {Feat.ledger_ui_entry_matches(cat, cf, False{}) == False{} : Bool}

law ledger_ui_entry_matches_all_when_text_ok:
  for cat: Feat.LedgerUiCategory
  {Feat.ledger_ui_entry_matches(cat, Feat.LedgerFilterAll{}, True{}) == True{} : Bool}

law ledger_ui_entry_matches_exact_category_when_text_ok:
  for c1: Feat.LedgerUiCategory
  for c2: Feat.LedgerUiCategory
  {Feat.ledger_ui_entry_matches(c1, Feat.ledger_ui_filter_of(c2), True{}) == Feat.ledger_ui_cat_eq(c1, c2) : Bool}

law ledger_ui_empty_kind_empty_when_unfiltered:
  {Feat.ledger_ui_empty_kind(False{}, Feat.LedgerFilterAll{}) == Feat.MemUiEmptyState{} : Feat.MemoryUiEmptyKind}

law ledger_ui_empty_kind_no_match_on_query:
  for cf: Feat.LedgerUiCategoryFilter
  {Feat.ledger_ui_empty_kind(True{}, cf) == Feat.MemUiNoMatch{} : Feat.MemoryUiEmptyKind}

law ledger_ui_empty_kind_no_match_on_any_category_filter:
  for cat: Feat.LedgerUiCategory
  {Feat.ledger_ui_empty_kind(False{}, Feat.ledger_ui_filter_of(cat)) == Feat.MemUiNoMatch{} : Feat.MemoryUiEmptyKind}

# --- Project Sharing (multi-file gist + same-gist top-frame viewer navigation) ---

law project_share_top_target_only_valid_same_gist:
  for i: ProjShare.LinkInput
  {ProjShare.link_uses_top_target(ProjShare.viewer_link_mode(i)) == ProjShare.is_valid_project_page_input(i) : Bool}

law project_share_unsafe_link_always_blocked:
  {ProjShare.viewer_link_mode(ProjShare.InUnsafeScheme{}) == ProjShare.LinkBlocked{} : ProjShare.ViewerLinkMode}

law project_share_invalid_page_link_blocked:
  {ProjShare.viewer_link_mode(ProjShare.InInvalidProjectPage{}) == ProjShare.LinkBlocked{} : ProjShare.ViewerLinkMode}

law project_share_external_always_blank_noopener:
  {ProjShare.link_uses_blank_noopener(ProjShare.viewer_link_mode(ProjShare.InExternalSafe{})) == True{} : Bool}

law project_share_upload_mode_single_without_subpages:
  {ProjShare.project_share_upload_mode(False{}) == ProjShare.UploadSingleGist{} : ProjShare.UploadMode}

law project_share_upload_mode_git_with_subpages:
  {ProjShare.project_share_upload_mode(True{}) == ProjShare.UploadMultiPageGit{} : ProjShare.UploadMode}

law project_share_streaming_task_never_shareable:
  for has_messages: Bool
  {ProjShare.project_task_shareable(True{}, has_messages) == False{} : Bool}

law project_share_empty_task_never_shareable:
  for streaming: Bool
  {ProjShare.project_task_shareable(streaming, False{}) == False{} : Bool}

law project_share_cannot_create_when_streaming_selected:
  for busy: Bool
  for has_content: Bool
  for files_ready: Bool
  for files_over: Bool
  for tasks_over: Bool
  {ProjShare.project_share_can_create(busy, has_content, True{}, files_ready, files_over, tasks_over) == False{} : Bool}

law project_share_cannot_create_without_content:
  for busy: Bool
  for streaming: Bool
  for files_ready: Bool
  for files_over: Bool
  for tasks_over: Bool
  {ProjShare.project_share_can_create(busy, False{}, streaming, files_ready, files_over, tasks_over) == False{} : Bool}

law project_share_cannot_create_over_file_limit:
  for busy: Bool
  for has_content: Bool
  for streaming: Bool
  for files_ready: Bool
  for tasks_over: Bool
  {ProjShare.project_share_can_create(busy, has_content, streaming, files_ready, True{}, tasks_over) == False{} : Bool}

law project_share_cannot_create_over_task_limit:
  for busy: Bool
  for has_content: Bool
  for streaming: Bool
  for files_ready: Bool
  for files_over: Bool
  {ProjShare.project_share_can_create(busy, has_content, streaming, files_ready, files_over, True{}) == False{} : Bool}

law project_share_ledger_only_active:
  for s: ProjShare.LedgerEntryStatus
  {ProjShare.project_ledger_shareable(s) == ProjShare.is_ledger_active(s) : Bool}

law project_share_held_message_never_shared:
  for has_text: Bool
  {ProjShare.project_message_shareable(True{}, has_text) == False{} : Bool}

law project_share_svg_label_empty_never_ellipsis:
  for has_budget: Bool
  for exceeds: Bool
  {ProjShare.svg_label_uses_ellipsis(False{}, has_budget, exceeds) == False{} : Bool}

law project_share_svg_label_zero_budget_never_ellipsis:
  for non_empty: Bool
  for exceeds: Bool
  {ProjShare.svg_label_uses_ellipsis(non_empty, False{}, exceeds) == False{} : Bool}

law project_share_svg_label_fits_without_ellipsis:
  for non_empty: Bool
  for has_budget: Bool
  {ProjShare.svg_label_uses_ellipsis(non_empty, has_budget, False{}) == False{} : Bool}

law project_share_svg_label_truncates_with_ellipsis:
  {ProjShare.svg_label_uses_ellipsis(True{}, True{}, True{}) == True{} : Bool}

# --- Office / OpenDocument / RTF / Apple iWork file preview (`bend/features.bend`) ---

law office_every_preview_has_explicit_notice:
  for data: Feat.OfficeDataKind
  {Feat.office_notice_is_explicit(Feat.office_notice_kind(data)) == True{} : Bool}

law office_never_allows_copy_contents:
  for ed: Bool
  for pdf: Bool
  for failed: Bool
  for is_text: Bool
  for truncated: Bool
  for whole: Bool
  for has_text: Bool
  {Feat.office_copy_allowed(ed, pdf, True{}, failed, is_text, truncated, whole, has_text) == False{} : Bool}

law office_never_opens_text_editor:
  for is_pdf: Bool
  for has_error: Bool
  for can_edit: Bool
  {Feat.office_editable(is_pdf, True{}, has_error, can_edit) == False{} : Bool}

law office_reads_as_page_when_not_editing:
  for pdf: Bool
  for is_media: Bool
  {Feat.office_reads_as_page(False{}, pdf, True{}, is_media) == True{} : Bool}

law office_href_rejects_javascript:
  {Feat.office_href_allowed(Feat.HrefJavascript{}) == False{} : Bool}

law office_href_rejects_data:
  {Feat.office_href_allowed(Feat.HrefData{}) == False{} : Bool}

law office_href_rejects_file:
  {Feat.office_href_allowed(Feat.HrefFile{}) == False{} : Bool}

law office_href_allows_https:
  {Feat.office_href_allowed(Feat.HrefHttps{}) == True{} : Bool}

law office_image_rejects_external:
  for k: Feat.OfficeImageKind
  {Feat.office_image_allowed(True{}, k) == False{} : Bool}

law office_image_rejects_svg:
  for ext: Bool
  {Feat.office_image_allowed(ext, Feat.ImgSvg{}) == False{} : Bool}

law office_image_allows_local_raster:
  {Feat.office_image_allowed(False{}, Feat.ImgRaster{}) == True{} : Bool}

law office_zip_rejects_encrypted:
  for safe_path: Bool
  for within_budget: Bool
  {Feat.office_zip_entry_allowed(True{}, safe_path, within_budget) == False{} : Bool}

law office_zip_rejects_path_escape:
  for encrypted: Bool
  for within_budget: Bool
  {Feat.office_zip_entry_allowed(encrypted, False{}, within_budget) == False{} : Bool}

law office_zip_rejects_over_budget:
  for encrypted: Bool
  for safe_path: Bool
  {Feat.office_zip_entry_allowed(encrypted, safe_path, False{}) == False{} : Bool}

# --- Cross-project links, shared ledger surface, and Lead-to-Lead relays ----------------------

law cross_project_no_self_link:
  for fp: Bool
  for tp: Bool
  for dup: Bool
  for lim: Bool
  for cyc: Bool
  {Proj.can_create_project_link(True{}, fp, tp, dup, lim, cyc) == False{} : Bool}

law cross_project_no_depends_cycle:
  for same: Bool
  for fp: Bool
  for tp: Bool
  for dup: Bool
  for lim: Bool
  {Proj.can_create_project_link(same, fp, tp, dup, lim, True{}) == False{} : Bool}

law cross_project_ledger_pending_never_shared:
  for shared: Bool
  {Proj.ledger_entry_externally_visible(Proj.LvPending{}, shared) == False{} : Bool}

law cross_project_ledger_archived_never_shared:
  for shared: Bool
  {Proj.ledger_entry_externally_visible(Proj.LvArchived{}, shared) == False{} : Bool}

law cross_project_ledger_unshared_never_visible:
  for state: Proj.LedgerVisState
  {Proj.ledger_entry_externally_visible(state, False{}) == False{} : Bool}

law cross_project_unlinked_always_rejected:
  for allowed: Bool
  for origin: Proj.CrossProjectOrigin
  for intent: Proj.CrossProjectIntent
  for rev: Proj.TaskReviewMode
  for hop: Bool
  for cyc: Bool
  for pb: Bool
  for cd: Bool
  {Proj.cross_project_send_disposition(False{}, allowed, origin, intent, rev, hop, cyc, pb, cd) == Proj.XpReject{} : Proj.CrossProjectSendOutcome}

law cross_project_system_never_requests:
  for has_link: Bool
  for allowed: Bool
  for rev: Proj.TaskReviewMode
  for hop: Bool
  for cyc: Bool
  for pb: Bool
  for cd: Bool
  {Proj.cross_project_send_disposition(has_link, allowed, Proj.XpSystem{}, Proj.XpRequest{}, rev, hop, cyc, pb, cd) == Proj.XpReject{} : Proj.CrossProjectSendOutcome}

law cross_project_task_manual_holds:
  for intent: Proj.CrossProjectIntent
  for pb: Bool
  for cd: Bool
  {Proj.cross_project_send_disposition(True{}, True{}, Proj.XpTask{}, intent, Proj.ReviewManual{}, False{}, False{}, pb, cd) == Proj.XpHold{} : Proj.CrossProjectSendOutcome}

law cross_project_autonomous_hop_cap_hands_back:
  for intent: Proj.CrossProjectIntent
  for rev: Proj.TaskReviewMode
  for cyc: Bool
  for pb: Bool
  for cd: Bool
  {Proj.cross_project_send_disposition(True{}, True{}, Proj.XpLead{}, intent, rev, True{}, cyc, pb, cd) == Proj.XpHandBack{} : Proj.CrossProjectSendOutcome}

law cross_project_request_never_auto_applies:
  for mode: Proj.TaskReviewMode
  {Proj.cross_project_request_auto_applies(mode) == False{} : Bool}

law cross_project_request_always_proposes:
  {Proj.cross_project_target_action(Proj.XpRequest{}, False{}, False{}, False{}) == Proj.XpProposeAdjustment{} : Proj.CrossProjectTargetOutcome}

law cross_project_question_auto_answers:
  {Proj.cross_project_target_action(Proj.XpQuestion{}, False{}, False{}, False{}) == Proj.XpAutoAnswer{} : Proj.CrossProjectTargetOutcome}

law cross_project_target_cycle_hands_back:
  for intent: Proj.CrossProjectIntent
  for hop: Bool
  for paused: Bool
  {Proj.cross_project_target_action(intent, hop, True{}, paused) == Proj.XpTargetHandBack{} : Proj.CrossProjectTargetOutcome}

law cross_project_adjustment_request_never_auto:
  {Proj.cross_project_adjustment_relay_auto_applies(Proj.XpRequest{}) == False{} : Bool}

law cross_project_reference_blocks_autonomous_request:
  for dir: Proj.LinkDirection
  {Proj.cross_project_link_allows_intent(Proj.RelReference{}, dir, Proj.XpRequest{}, Proj.XpLead{}) == False{} : Bool}

law xp_map_fullscreen_always_uses_graph_canvas:
  for narrow: Bool
  {Proj.xp_map_uses_graph_canvas(True{}, narrow) == True{} : Bool}

law xp_map_wide_always_uses_graph_canvas:
  for expanded: Bool
  {Proj.xp_map_uses_graph_canvas(expanded, False{}) == True{} : Bool}

law xp_map_semantic_zoom_always_compact:
  for compact_choice: Bool
  {Proj.xp_map_effective_compact(compact_choice, True{}) == True{} : Bool}

law xp_map_inline_never_opens_fullscreen_details:
  for narrow: Bool
  for has_selected: Bool
  {Proj.xp_map_fullscreen_details_mode(False{}, narrow, has_selected) == Proj.XpDetailsHidden{} : Proj.XpMapDetailsMode}

law xp_map_narrow_fullscreen_uses_modal_sheet:
  {Proj.xp_map_fullscreen_details_mode(True{}, True{}, True{}) == Proj.XpDetailsModalSheet{} : Proj.XpMapDetailsMode}

law xp_map_wide_fullscreen_escape_closes_details_first:
  {Proj.xp_map_fullscreen_escape(False{}, True{}) == Proj.XpEscCloseDetails{} : Proj.XpMapEscapeAction}

law ask_relay_never_dispatches_without_user_click:
  for target_linked: Bool
  for has_message: Bool
  {Proj.ask_relay_dispatches(False{}, target_linked, has_message) == False{} : Bool}

law ask_relay_never_dispatches_to_unlinked_project:
  for user_confirmed: Bool
  for has_message: Bool
  {Proj.ask_relay_dispatches(user_confirmed, False{}, has_message) == False{} : Bool}

# --- Sidebar pinning & drag-and-drop reordering -----------------------------

law sidebar_repin_preserves_order:
  {Feat.sidebar_pin_effect(True{}, True{}) == Feat.PinNoop{} : Feat.SidebarPinEffect}

law sidebar_new_pin_goes_to_top:
  {Feat.sidebar_pin_effect(False{}, True{}) == Feat.PinPrependTop{} : Feat.SidebarPinEffect}

law sidebar_unpin_clears_pinned:
  {Feat.sidebar_pin_effect(True{}, False{}) == Feat.PinClear{} : Feat.SidebarPinEffect}

law sidebar_unpin_unpinned_is_noop:
  {Feat.sidebar_pin_effect(False{}, False{}) == Feat.PinNoop{} : Feat.SidebarPinEffect}

law sidebar_reorder_rejects_out_of_scope:
  for seen: Bool
  {Feat.sidebar_reorder_accepts_item(False{}, seen) == False{} : Bool}

law sidebar_reorder_rejects_duplicates:
  for in_scope: Bool
  {Feat.sidebar_reorder_accepts_item(in_scope, True{}) == False{} : Bool}

law sidebar_move_across_groups_resets_sort_order:
  {Feat.sidebar_move_resets_sort_order(True{}) == True{} : Bool}

law sidebar_move_same_group_keeps_sort_order:
  {Feat.sidebar_move_resets_sort_order(False{}) == False{} : Bool}

law sidebar_single_item_never_steps:
  for dir: Feat.SidebarStepDir
  {Feat.sidebar_can_step_move(False{}, False{}, dir) == False{} : Bool}

law sidebar_project_drag_never_drops_in_pinned:
  for same: Bool
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragProject{}, Feat.ZonePinned{}, same, proj) == Feat.DropIgnore{} : Feat.SidebarDropOutcome}

law sidebar_project_drag_never_drops_in_groups:
  for same: Bool
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragProject{}, Feat.ZoneGroups{}, same, proj) == Feat.DropIgnore{} : Feat.SidebarDropOutcome}

law sidebar_project_drag_never_drops_in_chats:
  for same: Bool
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragProject{}, Feat.ZoneChats{}, same, proj) == Feat.DropIgnore{} : Feat.SidebarDropOutcome}

law sidebar_project_drag_reorders_projects:
  for same: Bool
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragProject{}, Feat.ZoneProjects{}, same, proj) == Feat.DropReorderProjects{} : Feat.SidebarDropOutcome}

law sidebar_group_drag_never_drops_in_pinned:
  for same: Bool
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragGroup{}, Feat.ZonePinned{}, same, proj) == Feat.DropIgnore{} : Feat.SidebarDropOutcome}

law sidebar_group_drag_never_drops_in_projects:
  for same: Bool
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragGroup{}, Feat.ZoneProjects{}, same, proj) == Feat.DropIgnore{} : Feat.SidebarDropOutcome}

law sidebar_group_drag_never_drops_in_chats:
  for same: Bool
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragGroup{}, Feat.ZoneChats{}, same, proj) == Feat.DropIgnore{} : Feat.SidebarDropOutcome}

law sidebar_group_drag_reorders_groups:
  for same: Bool
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragGroup{}, Feat.ZoneGroups{}, same, proj) == Feat.DropReorderGroups{} : Feat.SidebarDropOutcome}

law sidebar_pinned_group_drag_reorders_pinned:
  for same: Bool
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragPinnedGroup{}, Feat.ZonePinned{}, same, proj) == Feat.DropReorderPinned{} : Feat.SidebarDropOutcome}

law sidebar_pinned_group_drag_never_drops_in_projects:
  for same: Bool
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragPinnedGroup{}, Feat.ZoneProjects{}, same, proj) == Feat.DropIgnore{} : Feat.SidebarDropOutcome}

law sidebar_pinned_group_drag_never_drops_in_groups:
  for same: Bool
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragPinnedGroup{}, Feat.ZoneGroups{}, same, proj) == Feat.DropIgnore{} : Feat.SidebarDropOutcome}

law sidebar_pinned_group_drag_never_drops_in_chats:
  for same: Bool
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragPinnedGroup{}, Feat.ZoneChats{}, same, proj) == Feat.DropIgnore{} : Feat.SidebarDropOutcome}

law sidebar_pinned_conv_reorders_in_pinned:
  for same: Bool
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragPinnedConv{}, Feat.ZonePinned{}, same, proj) == Feat.DropReorderPinned{} : Feat.SidebarDropOutcome}

law sidebar_conv_never_drops_in_pinned:
  for same: Bool
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragConv{}, Feat.ZonePinned{}, same, proj) == Feat.DropIgnore{} : Feat.SidebarDropOutcome}

law sidebar_conv_same_project_reorders_without_confirm:
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragConv{}, Feat.ZoneProjects{}, True{}, proj) == Feat.DropReorderConvs{} : Feat.SidebarDropOutcome}

law sidebar_conv_same_group_reorders_without_confirm:
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragConv{}, Feat.ZoneGroups{}, True{}, proj) == Feat.DropReorderConvs{} : Feat.SidebarDropOutcome}

law sidebar_conv_same_chats_reorders_without_confirm:
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragConv{}, Feat.ZoneChats{}, True{}, proj) == Feat.DropReorderConvs{} : Feat.SidebarDropOutcome}

law sidebar_conv_cross_project_always_confirms:
  {Feat.sidebar_drop_action(Feat.DragConv{}, Feat.ZoneProjects{}, False{}, True{}) == Feat.DropConfirmProjectMove{} : Feat.SidebarDropOutcome}

law sidebar_pinned_conv_cross_project_always_confirms:
  {Feat.sidebar_drop_action(Feat.DragPinnedConv{}, Feat.ZoneProjects{}, False{}, True{}) == Feat.DropConfirmProjectMove{} : Feat.SidebarDropOutcome}

law sidebar_conv_leaving_project_to_groups_confirms:
  {Feat.sidebar_drop_action(Feat.DragConv{}, Feat.ZoneGroups{}, False{}, True{}) == Feat.DropConfirmProjectMove{} : Feat.SidebarDropOutcome}

law sidebar_conv_leaving_project_to_chats_confirms:
  {Feat.sidebar_drop_action(Feat.DragConv{}, Feat.ZoneChats{}, False{}, True{}) == Feat.DropConfirmProjectMove{} : Feat.SidebarDropOutcome}

law sidebar_pinned_conv_leaving_project_to_groups_confirms:
  {Feat.sidebar_drop_action(Feat.DragPinnedConv{}, Feat.ZoneGroups{}, False{}, True{}) == Feat.DropConfirmProjectMove{} : Feat.SidebarDropOutcome}

law sidebar_pinned_conv_leaving_project_to_chats_confirms:
  {Feat.sidebar_drop_action(Feat.DragPinnedConv{}, Feat.ZoneChats{}, False{}, True{}) == Feat.DropConfirmProjectMove{} : Feat.SidebarDropOutcome}

law sidebar_pinned_conv_same_projects_ignores:
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragPinnedConv{}, Feat.ZoneProjects{}, True{}, proj) == Feat.DropIgnore{} : Feat.SidebarDropOutcome}

law sidebar_pinned_conv_same_groups_ignores:
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragPinnedConv{}, Feat.ZoneGroups{}, True{}, proj) == Feat.DropIgnore{} : Feat.SidebarDropOutcome}

law sidebar_pinned_conv_same_chats_ignores:
  for proj: Bool
  {Feat.sidebar_drop_action(Feat.DragPinnedConv{}, Feat.ZoneChats{}, True{}, proj) == Feat.DropIgnore{} : Feat.SidebarDropOutcome}

law sidebar_first_item_never_steps_up:
  for has_next: Bool
  {Feat.sidebar_can_step_move(False{}, has_next, Feat.StepUp{}) == False{} : Bool}

law sidebar_last_item_never_steps_down:
  for has_prev: Bool
  {Feat.sidebar_can_step_move(has_prev, False{}, Feat.StepDown{}) == False{} : Bool}

# --- App preview blank-screen prevention, clean snapshots & secret-name boundary ----

law preview_secret_withholds_dirs:
  for strict: Bool
  for ext: Sec.PreviewTokenExtKind
  for safe_w: Bool
  for auth: Bool
  {Sec.preview_secret_file_allowed(True{}, False{}, strict, ext, safe_w, auth) == False{} : Bool}

law preview_secret_withholds_strict_secrets:
  for is_f: Bool
  for ext: Sec.PreviewTokenExtKind
  for safe_w: Bool
  for auth: Bool
  {Sec.preview_secret_file_allowed(True{}, is_f, True{}, ext, safe_w, auth) == False{} : Bool}

law preview_secret_withholds_data_token_files:
  for is_f: Bool
  for strict: Bool
  for safe_w: Bool
  for auth: Bool
  {Sec.preview_secret_file_allowed(True{}, is_f, strict, Sec.TokenExtOther{}, safe_w, auth) == False{} : Bool}

law preview_secret_withholds_unsafe_token_words:
  for is_f: Bool
  for strict: Bool
  for ext: Sec.PreviewTokenExtKind
  for auth: Bool
  {Sec.preview_secret_file_allowed(True{}, is_f, strict, ext, False{}, auth) == False{} : Bool}

law preview_secret_withholds_auth_qualified_tokens:
  for is_f: Bool
  for strict: Bool
  for ext: Sec.PreviewTokenExtKind
  for safe_w: Bool
  {Sec.preview_secret_file_allowed(True{}, is_f, strict, ext, safe_w, True{}) == False{} : Bool}

law preview_secret_allows_safe_style_tokens:
  {Sec.preview_secret_file_allowed(True{}, True{}, False{}, Sec.TokenExtStyle{}, True{}, False{}) == True{} : Bool}

law preview_secret_allows_safe_frontend_code_tokens:
  {Sec.preview_secret_file_allowed(True{}, True{}, False{}, Sec.TokenExtFrontendCode{}, True{}, False{}) == True{} : Bool}

law preview_dist_excluded_in_npm_build:
  for has_b: Bool
  {Sec.preview_excludes_dist_dir(Sec.PVModeBuild{}, True{}, True{}, has_b) == True{} : Bool}

law preview_dist_excluded_in_npm_server_with_build:
  {Sec.preview_excludes_dist_dir(Sec.PVModeServer{}, True{}, True{}, True{}) == True{} : Bool}

law preview_dist_kept_in_npm_server_without_build:
  {Sec.preview_excludes_dist_dir(Sec.PVModeServer{}, True{}, True{}, False{}) == False{} : Bool}

law preview_dist_kept_in_static:
  for is_d: Bool
  for is_t: Bool
  for has_b: Bool
  {Sec.preview_excludes_dist_dir(Sec.PVModeStatic{}, is_d, is_t, has_b) == False{} : Bool}

law preview_dist_kept_in_container:
  for is_d: Bool
  for is_t: Bool
  for has_b: Bool
  {Sec.preview_excludes_dist_dir(Sec.PVModeContainer{}, is_d, is_t, has_b) == False{} : Bool}

law preview_dist_kept_outside_target_folder:
  for mode: Sec.PreviewVerifyMode
  for is_d: Bool
  for has_b: Bool
  {Sec.preview_excludes_dist_dir(mode, is_d, False{}, has_b) == False{} : Bool}

law preview_server_builds_when_build_script_exists:
  {Sec.preview_server_runs_build(Sec.PVModeServer{}, True{}) == True{} : Bool}

law preview_server_skips_build_without_build_script:
  {Sec.preview_server_runs_build(Sec.PVModeServer{}, False{}) == False{} : Bool}

law preview_build_mode_always_builds:
  for has_b: Bool
  {Sec.preview_server_runs_build(Sec.PVModeBuild{}, has_b) == True{} : Bool}

law preview_static_mode_never_runs_npm_build:
  for has_b: Bool
  {Sec.preview_server_runs_build(Sec.PVModeStatic{}, has_b) == False{} : Bool}

law preview_container_mode_never_runs_npm_build:
  for has_b: Bool
  {Sec.preview_server_runs_build(Sec.PVModeContainer{}, has_b) == False{} : Bool}

law preview_error_page_never_wraps_ok_responses:
  for nav: Bool
  for html: Bool
  for vis: Bool
  {Sec.preview_error_page_needed(False{}, nav, html, vis) == False{} : Bool}

law preview_error_page_never_wraps_api_requests:
  for err: Bool
  for html: Bool
  for vis: Bool
  {Sec.preview_error_page_needed(err, False{}, html, vis) == False{} : Bool}

law preview_error_page_wraps_empty_or_non_html_doc_errors:
  for vis: Bool
  {Sec.preview_error_page_needed(True{}, True{}, False{}, vis) == True{} : Bool}

law preview_error_page_wraps_blank_html_doc_errors:
  {Sec.preview_error_page_needed(True{}, True{}, True{}, False{}) == True{} : Bool}

law preview_error_page_preserves_visible_html_doc_errors:
  {Sec.preview_error_page_needed(True{}, True{}, True{}, True{}) == False{} : Bool}

# --- Default Relay tool group access & 2-step first-run onboarding ---

law relay_browser_defaults_to_all_members:
  {Feat.relay_group_effective_access(Feat.RGDefaultEnabled{}, Feat.RSUnset{}, False{}) == Feat.REAllMembers{} : Feat.RelayEffectiveAccess}

law relay_opt_in_group_never_defaults_on:
  for on_demand: Bool
  {Feat.relay_group_effective_access(Feat.RGOptIn{}, Feat.RSUnset{}, on_demand) == Feat.RENone{} : Feat.RelayEffectiveAccess}

law relay_explicit_empty_always_disables:
  for kind: Feat.RelayGroupKind
  for on_demand: Bool
  {Feat.relay_group_effective_access(kind, Feat.RSExplicitEmpty{}, on_demand) == Feat.RENone{} : Feat.RelayEffectiveAccess}

law relay_on_demand_never_defaults_to_all:
  for kind: Feat.RelayGroupKind
  {Feat.relay_group_effective_access(kind, Feat.RSUnset{}, True{}) == Feat.RENone{} : Feat.RelayEffectiveAccess}

law relay_explicit_list_always_respected:
  for kind: Feat.RelayGroupKind
  for on_demand: Bool
  {Feat.relay_group_effective_access(kind, Feat.RSExplicitList{}, on_demand) == Feat.REExplicit{} : Feat.RelayEffectiveAccess}

law default_relay_app_never_suppresses_kit_prompt:
  for applied: Bool
  {Feat.rec_counts_as_user_applied(applied, True{}) == False{} : Bool}

law applied_non_default_item_counts_as_user_applied:
  {Feat.rec_counts_as_user_applied(True{}, False{}) == True{} : Bool}

law unapplied_item_never_counts_as_user_applied:
  for is_default: Bool
  {Feat.rec_counts_as_user_applied(False{}, is_default) == False{} : Bool}

law first_run_steps_hidden_with_conversations:
  for has_base: Bool
  {Feat.first_run_steps_shown(True{}, has_base) == False{} : Bool}

law first_run_steps_hidden_after_tour_base:
  for has_conv: Bool
  {Feat.first_run_steps_shown(has_conv, True{}) == False{} : Bool}

law first_run_steps_shown_on_fresh_visit:
  {Feat.first_run_steps_shown(False{}, False{}) == True{} : Bool}

law https_restore_requires_https:
  for lp: Bool
  for ha: Bool
  for om: Bool
  for sf: Bool
  for ck: Bool
  for rl: Bool
  {Sec.https_session_restore_allowed(False{}, lp, ha, om, sf, ck, rl) == False{} : Bool}

law https_restore_refuses_loopback:
  for https: Bool
  for ha: Bool
  for om: Bool
  for sf: Bool
  for ck: Bool
  for rl: Bool
  {Sec.https_session_restore_allowed(https, True{}, ha, om, sf, ck, rl) == False{} : Bool}

law https_restore_requires_allowed_host:
  for https: Bool
  for lp: Bool
  for om: Bool
  for sf: Bool
  for ck: Bool
  for rl: Bool
  {Sec.https_session_restore_allowed(https, lp, False{}, om, sf, ck, rl) == False{} : Bool}

law https_restore_requires_exact_origin:
  for https: Bool
  for lp: Bool
  for ha: Bool
  for sf: Bool
  for ck: Bool
  for rl: Bool
  {Sec.https_session_restore_allowed(https, lp, ha, False{}, sf, ck, rl) == False{} : Bool}

law https_restore_requires_same_origin_fetch_site:
  for https: Bool
  for lp: Bool
  for ha: Bool
  for om: Bool
  for ck: Bool
  for rl: Bool
  {Sec.https_session_restore_allowed(https, lp, ha, om, False{}, ck, rl) == False{} : Bool}

law https_restore_requires_valid_host_cookie:
  for https: Bool
  for lp: Bool
  for ha: Bool
  for om: Bool
  for sf: Bool
  for rl: Bool
  {Sec.https_session_restore_allowed(https, lp, ha, om, sf, False{}, rl) == False{} : Bool}

law https_restore_enforces_rate_limit:
  for https: Bool
  for lp: Bool
  for ha: Bool
  for om: Bool
  for sf: Bool
  for ck: Bool
  {Sec.https_session_restore_allowed(https, lp, ha, om, sf, ck, False{}) == False{} : Bool}

law https_restore_allows_when_all_guards_hold:
  {Sec.https_session_restore_allowed(True{}, False{}, True{}, True{}, True{}, True{}, True{}) == True{} : Bool}

law ts_persistent_plan_unknown_when_unreadable:
  for pers: Bool
  for free: Bool
  {Sec.tailscale_persistent_plan(False{}, pers, free) == Sec.TsPlanUnknown{} : Sec.TsPersistentPlan}

law ts_persistent_plan_shared_when_persistent:
  for free: Bool
  {Sec.tailscale_persistent_plan(True{}, True{}, free) == Sec.TsPlanShared{} : Sec.TsPersistentPlan}

law ts_persistent_plan_upgrades_non_persistent_when_port_free:
  {Sec.tailscale_persistent_plan(True{}, False{}, True{}) == Sec.TsPlanShare{} : Sec.TsPersistentPlan}

law ts_persistent_plan_reports_ports_taken_when_none_free:
  {Sec.tailscale_persistent_plan(True{}, False{}, False{}) == Sec.TsPlanPortsTaken{} : Sec.TsPersistentPlan}

law ts_setup_requires_installed:
  for run: Bool
  for pers: Bool
  for ha: Bool
  {Sec.tailscale_setup_ready(False{}, run, pers, ha) == False{} : Bool}

law ts_setup_requires_running:
  for inst: Bool
  for pers: Bool
  for ha: Bool
  {Sec.tailscale_setup_ready(inst, False{}, pers, ha) == False{} : Bool}

law ts_setup_requires_persistent_serve:
  for inst: Bool
  for run: Bool
  for ha: Bool
  {Sec.tailscale_setup_ready(inst, run, False{}, ha) == False{} : Bool}

law ts_setup_requires_allowed_host:
  for inst: Bool
  for run: Bool
  for pers: Bool
  {Sec.tailscale_setup_ready(inst, run, pers, False{}) == False{} : Bool}

law ts_setup_ready_when_both_steps_complete:
  {Sec.tailscale_setup_ready(True{}, True{}, True{}, True{}) == True{} : Bool}

# --- Cloud AI Member Company-Prefix Naming ---------------------------------

# Every cloud AI member display label carries its backing company prefix.
law cloud_provider_label_has_company_prefix:
  {Feat.provider_has_company_prefix(Feat.ProviderCloud{}) == True{} : Bool}

# Open-source members never carry a cloud company prefix.
law open_provider_label_no_company_prefix:
  {Feat.provider_has_company_prefix(Feat.ProviderOpen{}) == False{} : Bool}

# Custom ACP harnesses never carry a cloud company prefix.
law custom_acp_label_no_company_prefix:
  {Feat.provider_has_company_prefix(Feat.ProviderCustomAcp{}) == False{} : Bool}

# Default chat @mention short handles never carry a cloud company prefix.
law short_handle_never_has_company_prefix:
  for kind: Feat.ProviderKind
  {Feat.short_handle_has_company_prefix(kind) == False{} : Bool}

# --- Simplified Common App Auth Security & State Invariants ----------------

# Remote plain HTTP is never allowed for ICS subscription feeds.
law ics_never_allows_remote_http:
  for ui: Bool
  for h: Bool
  for rp: Bool
  {Sec.ics_url_allowed(False{}, False{}, ui, h, rp) == False{} : Bool}

# ICS URLs containing userinfo are never allowed.
law ics_never_allows_userinfo:
  for https: Bool
  for lb: Bool
  for h: Bool
  for rp: Bool
  {Sec.ics_url_allowed(https, lb, True{}, h, rp) == False{} : Bool}

# ICS URLs containing a fragment hash are never allowed.
law ics_never_allows_hash:
  for https: Bool
  for lb: Bool
  for ui: Bool
  for rp: Bool
  {Sec.ics_url_allowed(https, lb, ui, True{}, rp) == False{} : Bool}

# ICS URLs targeting Relay's own ports are never allowed.
law ics_never_allows_relay_port:
  for https: Bool
  for lb: Bool
  for ui: Bool
  for h: Bool
  {Sec.ics_url_allowed(https, lb, ui, h, True{}) == False{} : Bool}

# Subscribed ICS calendars never allow write operations.
law ics_never_allows_writes:
  for write_intent: Bool
  {Sec.ics_can_write(True{}, write_intent) == False{} : Bool}

# Editing an existing ICS calendar without changing its masked URL preserves SecretStore.
law ics_edit_unchanged_keeps_secret:
  for masked: Bool
  {Sec.ics_edit_decision(True{}, True{}, masked) == Sec.IcsKeep{} : Sec.IcsEditDecision}

# Submitting a masked URL placeholder for a new or changed ICS calendar is always rejected.
law ics_new_masked_url_rejected:
  for unchanged: Bool
  {Sec.ics_edit_decision(False{}, unchanged, True{}) == Sec.IcsReject{} : Sec.IcsEditDecision}

law ics_changed_masked_url_rejected:
  for was_ics: Bool
  {Sec.ics_edit_decision(was_ics, False{}, True{}) == Sec.IcsReject{} : Sec.IcsEditDecision}

# A saved ICS calendar's SecretStore entry is NEVER reused for CalDAV discovery.
law ics_secret_never_reused_for_caldav_discover:
  for host_fits: Bool
  {Sec.caldav_discover_may_reuse_secret(True{}, host_fits) == False{} : Bool}

# Oversized Google client JSON files are rejected.
law google_json_rejects_oversized:
  for inst: Bool
  for cid: Bool
  for sec: Bool
  {Sec.google_client_json_accepted(False{}, inst, cid, sec) == False{} : Bool}

# Non-Desktop (e.g. web) Google client JSON files are rejected.
law google_json_rejects_non_desktop:
  for sz: Bool
  for cid: Bool
  for sec: Bool
  {Sec.google_client_json_accepted(sz, False{}, cid, sec) == False{} : Bool}

# Google client JSON requires a valid client_id.
law google_json_requires_client_id:
  for sz: Bool
  for inst: Bool
  for sec: Bool
  {Sec.google_client_json_accepted(sz, inst, False{}, sec) == False{} : Bool}

# Google client JSON requires a valid client_secret.
law google_json_requires_secret:
  for sz: Bool
  for inst: Bool
  for cid: Bool
  {Sec.google_client_json_accepted(sz, inst, cid, False{}) == False{} : Bool}

# Valid Desktop Google client JSON is accepted.
law google_json_accepts_valid_desktop:
  {Sec.google_client_json_accepted(True{}, True{}, True{}, True{}) == True{} : Bool}

# Outlook PowerShell read-only session never sends mail.
law outlook_ps_read_session_never_sends:
  for same_acct: Bool
  for same_tenant: Bool
  {Sec.outlook_ps_can_send(False{}, same_acct, same_tenant) == False{} : Bool}

# Outlook PowerShell send requires matching account identity.
law outlook_ps_send_requires_same_account:
  for has_send: Bool
  for same_tenant: Bool
  {Sec.outlook_ps_can_send(has_send, False{}, same_tenant) == False{} : Bool}

# Outlook PowerShell send requires matching tenant identity.
law outlook_ps_send_requires_same_tenant:
  for has_send: Bool
  for same_acct: Bool
  {Sec.outlook_ps_can_send(has_send, same_acct, False{}) == False{} : Bool}

# Outlook PowerShell send is permitted when explicitly bound to the same account and tenant.
law outlook_ps_send_allowed_when_bound:
  {Sec.outlook_ps_can_send(True{}, True{}, True{}) == True{} : Bool}

# Outlook PowerShell outbox items require an active session with matching pinned account and tenant.
law outlook_ps_outbox_requires_connected:
  for pinned: Bool
  for same_acct: Bool
  for same_tenant: Bool
  {Sec.outlook_ps_outbox_sender_matches(False{}, pinned, same_acct, same_tenant) == False{} : Bool}

law outlook_ps_outbox_requires_pinned:
  for conn: Bool
  for same_acct: Bool
  for same_tenant: Bool
  {Sec.outlook_ps_outbox_sender_matches(conn, False{}, same_acct, same_tenant) == False{} : Bool}

law outlook_ps_outbox_requires_same_account:
  for conn: Bool
  for pinned: Bool
  for same_tenant: Bool
  {Sec.outlook_ps_outbox_sender_matches(conn, pinned, False{}, same_tenant) == False{} : Bool}

law outlook_ps_outbox_requires_same_tenant:
  for conn: Bool
  for pinned: Bool
  for same_acct: Bool
  {Sec.outlook_ps_outbox_sender_matches(conn, pinned, same_acct, False{}) == False{} : Bool}

law outlook_ps_outbox_allowed_when_matching:
  {Sec.outlook_ps_outbox_sender_matches(True{}, True{}, True{}, True{}) == True{} : Bool}

# Non-profile hosted Codex apps never promote `available` to `connected`.
law hosted_codex_non_profile_never_promotes_available:
  for verified: Bool
  {Feat.hosted_codex_effective_status(Feat.HostedAvailable{}, False{}, verified) == Feat.HostedAvailable{} : Feat.HostedStatus}

# Unverified hosted Codex apps never promote `available` to `connected`.
law hosted_codex_unverified_never_promotes_available:
  for has_profile: Bool
  {Feat.hosted_codex_effective_status(Feat.HostedAvailable{}, has_profile, False{}) == Feat.HostedAvailable{} : Feat.HostedStatus}

# Verified profile-checked hosted Codex apps promote `available` to `connected`.
law hosted_codex_verified_profile_promotes_available:
  {Feat.hosted_codex_effective_status(Feat.HostedAvailable{}, True{}, True{}) == Feat.HostedConnected{} : Feat.HostedStatus}

# --- Full-phase restart auto-resume (`src/shared/durable.ts`) ---

law durable_phase_planning_resumes_below_limit:
  for c: Bool
  for r: Nat
  for d: Nat
  {Dur.recovery_of(False{}, False{}, False{}, False{}, False{}, Dur.NextResumePlanning{}, c, r, Nat.add(r, 1n+d)) == Dur.StepResumePlanning{} : Dur.RecoveryStep}

law durable_phase_checks_resumes_below_limit:
  for c: Bool
  for r: Nat
  for d: Nat
  {Dur.recovery_of(False{}, False{}, False{}, False{}, False{}, Dur.NextResumeChecks{}, c, r, Nat.add(r, 1n+d)) == Dur.StepResumeChecks{} : Dur.RecoveryStep}

law durable_phase_lead_review_resumes_below_limit:
  for c: Bool
  for r: Nat
  for d: Nat
  {Dur.recovery_of(False{}, False{}, False{}, False{}, False{}, Dur.NextResumeLeadReview{}, c, r, Nat.add(r, 1n+d)) == Dur.StepResumeLeadReview{} : Dur.RecoveryStep}

law durable_phase_planning_hands_back_at_zero_limit:
  for c: Bool
  for r: Nat
  {Dur.recovery_of(False{}, False{}, False{}, False{}, False{}, Dur.NextResumePlanning{}, c, r, 0n) == Dur.StepHandBack{} : Dur.RecoveryStep}

law durable_phase_checks_hands_back_at_zero_limit:
  for c: Bool
  for r: Nat
  {Dur.recovery_of(False{}, False{}, False{}, False{}, False{}, Dur.NextResumeChecks{}, c, r, 0n) == Dur.StepHandBack{} : Dur.RecoveryStep}

law durable_phase_lead_review_hands_back_at_zero_limit:
  for c: Bool
  for r: Nat
  {Dur.recovery_of(False{}, False{}, False{}, False{}, False{}, Dur.NextResumeLeadReview{}, c, r, 0n) == Dur.StepHandBack{} : Dur.RecoveryStep}

law durable_phase_resumes_respect_stop:
  for p: Dur.Pending
  for tr: Bool
  for tl: Bool
  for c: Bool
  for r: Nat
  for lim: Nat
  {Dur.recovery_of(False{}, False{}, True{}, tr, tl, Dur.next_of(p), c, r, lim) == Dur.StepStopped{} : Dur.RecoveryStep}

law durable_phase_resumes_respect_wait_user:
  for p: Dur.Pending
  for st: Bool
  for tr: Bool
  for tl: Bool
  for c: Bool
  for r: Nat
  for lim: Nat
  {Dur.recovery_of(False{}, True{}, st, tr, tl, Dur.next_of(p), c, r, lim) == Dur.StepWaitUser{} : Dur.RecoveryStep}

law durable_phase_resumes_bounded:
  for p: Dur.Pending
  for lim: Nat
  for d: Nat
  {Dur.restarts_taking_step(1n+Nat.add(lim, d), Dur.next_of(p), 0n, lim) == lim : Nat}

# --- Desktop default keep-awake & open-at-login (`desktop/src/prefs.ts`, `desktop/src/lifecycle.ts`) ---

law default_keep_awake_unset_is_true:
  {Inst.desktop_default_keep_awake(Inst.KeepAwakeUnset{}) == True{} : Bool}

law default_keep_awake_explicit_false_stays_false:
  {Inst.desktop_default_keep_awake(Inst.KeepAwakeFalse{}) == False{} : Bool}

law default_keep_awake_explicit_true_stays_true:
  {Inst.desktop_default_keep_awake(Inst.KeepAwakeTrue{}) == True{} : Bool}

law default_open_at_login_fresh_install_enables_and_persists:
  {Inst.desktop_default_open_at_login(False{}, False{}, False{}) == Inst.OpenAtLoginDec{True{}, True{}} : Inst.OpenAtLoginDecision}

law default_open_at_login_initialized_never_reenables:
  for currently_on: Bool
  for existing: Bool
  {Inst.desktop_default_open_at_login(True{}, currently_on, existing) == Inst.OpenAtLoginDec{False{}, False{}} : Inst.OpenAtLoginDecision}

law default_open_at_login_existing_install_never_forces_enable:
  for initialized: Bool
  for currently_on: Bool
  {Inst.oal_enable_in_os(Inst.desktop_default_open_at_login(initialized, currently_on, True{})) == False{} : Bool}

law default_open_at_login_already_on_never_rewrites_os:
  for initialized: Bool
  for existing: Bool
  {Inst.oal_enable_in_os(Inst.desktop_default_open_at_login(initialized, True{}, existing)) == False{} : Bool}

law default_open_at_login_already_on_first_seen_persists_initialized:
  for existing: Bool
  {Inst.desktop_default_open_at_login(False{}, True{}, existing) == Inst.OpenAtLoginDec{False{}, True{}} : Inst.OpenAtLoginDecision}

law default_open_at_login_existing_install_first_seen_persists_initialized:
  for currently_on: Bool
  {Inst.desktop_default_open_at_login(False{}, currently_on, True{}) == Inst.OpenAtLoginDec{False{}, True{}} : Inst.OpenAtLoginDecision}

law default_open_at_login_enable_failure_does_not_persist:
  {Inst.desktop_default_open_at_login_outcome(Inst.desktop_default_open_at_login(False{}, False{}, False{}), False{}) == Inst.OpenAtLoginDec{False{}, False{}} : Inst.OpenAtLoginDecision}

law default_open_at_login_enable_success_persists:
  {Inst.desktop_default_open_at_login_outcome(Inst.desktop_default_open_at_login(False{}, False{}, False{}), True{}) == Inst.OpenAtLoginDec{True{}, True{}} : Inst.OpenAtLoginDecision}

law default_open_at_login_noop_outcome_preserves_decision:
  for persist: Bool
  for enable_ok: Bool
  {Inst.desktop_default_open_at_login_outcome(Inst.OpenAtLoginDec{False{}, persist}, enable_ok) == Inst.OpenAtLoginDec{False{}, persist} : Inst.OpenAtLoginDecision}

# --- Opt-in local Chromium browser MCP & browser_back security laws (`src/shared/apps.ts`, `src/server/browser/session.ts`) ---

law local_chrome_cdp_requires_http:
  for l: Bool
  for p: Bool
  for r: Bool
  for x: Bool
  {Sec.local_chrome_cdp_url_allowed(False{}, l, p, r, x) == False{} : Bool}

law local_chrome_cdp_requires_loopback:
  for h: Bool
  for p: Bool
  for r: Bool
  for x: Bool
  {Sec.local_chrome_cdp_url_allowed(h, False{}, p, r, x) == False{} : Bool}

law local_chrome_cdp_requires_valid_port:
  for h: Bool
  for l: Bool
  for r: Bool
  for x: Bool
  {Sec.local_chrome_cdp_url_allowed(h, l, False{}, r, x) == False{} : Bool}

law local_chrome_cdp_forbids_relay_port:
  for h: Bool
  for l: Bool
  for p: Bool
  for x: Bool
  {Sec.local_chrome_cdp_url_allowed(h, l, p, True{}, x) == False{} : Bool}

law local_chrome_cdp_forbids_creds_or_extra:
  for h: Bool
  for l: Bool
  for p: Bool
  for r: Bool
  {Sec.local_chrome_cdp_url_allowed(h, l, p, r, True{}) == False{} : Bool}

law local_chrome_cdp_valid_allowed:
  {Sec.local_chrome_cdp_url_allowed(True{}, True{}, True{}, False{}, False{}) == True{} : Bool}

law local_chrome_default_off:
  for b: Bool
  for u: Bool
  for d: Bool
  for n: Bool
  for c: Bool
  for s: Bool
  for f: Bool
  for m: Bool
  {Sec.local_chrome_turn_allowed(False{}, b, u, d, n, c, s, f, m) == False{} : Bool}

law local_chrome_requires_browser_access:
  for e: Bool
  for u: Bool
  for d: Bool
  for n: Bool
  for c: Bool
  for s: Bool
  for f: Bool
  for m: Bool
  {Sec.local_chrome_turn_allowed(e, False{}, u, d, n, c, s, f, m) == False{} : Bool}

law local_chrome_never_unattended:
  for e: Bool
  for b: Bool
  for d: Bool
  for n: Bool
  for c: Bool
  for s: Bool
  for f: Bool
  for m: Bool
  {Sec.local_chrome_turn_allowed(e, b, True{}, d, n, c, s, f, m) == False{} : Bool}

law local_chrome_requires_desktop:
  for e: Bool
  for b: Bool
  for u: Bool
  for n: Bool
  for c: Bool
  for s: Bool
  for f: Bool
  for m: Bool
  {Sec.local_chrome_turn_allowed(e, b, u, False{}, n, c, s, f, m) == False{} : Bool}

law local_chrome_requires_npx:
  for e: Bool
  for b: Bool
  for u: Bool
  for d: Bool
  for c: Bool
  for s: Bool
  for f: Bool
  for m: Bool
  {Sec.local_chrome_turn_allowed(e, b, u, d, False{}, c, s, f, m) == False{} : Bool}

law local_chrome_requires_stdio_mcp:
  for e: Bool
  for b: Bool
  for u: Bool
  for d: Bool
  for n: Bool
  for s: Bool
  for f: Bool
  for m: Bool
  {Sec.local_chrome_turn_allowed(e, b, u, d, n, False{}, s, f, m) == False{} : Bool}

law local_chrome_sandboxed_requires_full_access:
  for e: Bool
  for b: Bool
  for u: Bool
  for d: Bool
  for n: Bool
  for c: Bool
  for m: Bool
  {Sec.local_chrome_turn_allowed(e, b, u, d, n, c, True{}, False{}, m) == False{} : Bool}

law local_chrome_requires_valid_mode_config:
  for e: Bool
  for b: Bool
  for u: Bool
  for d: Bool
  for n: Bool
  for c: Bool
  for s: Bool
  for f: Bool
  {Sec.local_chrome_turn_allowed(e, b, u, d, n, c, s, f, False{}) == False{} : Bool}

law local_chrome_allowed_unsandboxed_interactive:
  for f: Bool
  {Sec.local_chrome_turn_allowed(True{}, True{}, False{}, True{}, True{}, True{}, False{}, f, True{}) == True{} : Bool}

law local_chrome_allowed_sandboxed_full_access:
  {Sec.local_chrome_turn_allowed(True{}, True{}, False{}, True{}, True{}, True{}, True{}, True{}, True{}) == True{} : Bool}

law browser_back_without_prev_refuses:
  for b: Bool
  for a: Bool
  {Sec.browser_back_action(False{}, b, a) == Sec.BackRefuse{} : Sec.BrowserBackAction}

law browser_back_blocked_or_moved_refuses:
  for a: Bool
  {Sec.browser_back_action(True{}, True{}, a) == Sec.BackRefuse{} : Sec.BrowserBackAction}

law browser_back_ask_never_uses_bfcache_history:
  {Sec.browser_back_action(True{}, False{}, True{}) == Sec.BackAskViaGoTo{} : Sec.BrowserBackAction}

law browser_back_allowed_uses_history:
  {Sec.browser_back_action(True{}, False{}, False{}) == Sec.BackHistoryEntry{} : Sec.BrowserBackAction}

# --- Built web app resolution & WSL2 server bundle integrity ----------------

law web_app_valid_env_always_wins:
  for bundled: Bool
  {Inst.web_app_dir_choice(True{}, True{}, bundled) == Inst.WebSourceEnv{} : Inst.WebAppSource}

law web_app_bundled_recovers_missing_env:
  for env_idx: Bool
  {Inst.web_app_dir_choice(False{}, env_idx, True{}) == Inst.WebSourceBundled{} : Inst.WebAppSource}

law web_app_bundled_recovers_broken_env:
  {Inst.web_app_dir_choice(True{}, False{}, True{}) == Inst.WebSourceBundled{} : Inst.WebAppSource}

law web_app_bundled_always_found:
  for has_env: Bool
  for env_idx: Bool
  for cwd_idx: Bool
  {Inst.web_app_dir_found(has_env, env_idx, True{}, cwd_idx) == True{} : Bool}

law web_app_unbundled_missing_env_preserves_env:
  {Inst.web_app_dir_choice(True{}, False{}, False{}) == Inst.WebSourceEnv{} : Inst.WebAppSource}

law web_app_unbundled_no_env_uses_cwd:
  for env_idx: Bool
  {Inst.web_app_dir_choice(False{}, env_idx, False{}) == Inst.WebSourceCwd{} : Inst.WebAppSource}

law wsl_copy_never_reuses_without_web_index:
  for complete: Bool
  for server_mjs: Bool
  for src_valid: Bool
  {Wsl.is_wsl_copy_reuse(Wsl.wsl_server_copy_action(complete, server_mjs, False{}, src_valid)) == False{} : Bool}

law wsl_copy_never_reuses_without_server_mjs:
  for complete: Bool
  for web_idx: Bool
  for src_valid: Bool
  {Wsl.is_wsl_copy_reuse(Wsl.wsl_server_copy_action(complete, False{}, web_idx, src_valid)) == False{} : Bool}

law wsl_copy_never_reuses_without_complete:
  for server_mjs: Bool
  for web_idx: Bool
  for src_valid: Bool
  {Wsl.is_wsl_copy_reuse(Wsl.wsl_server_copy_action(False{}, server_mjs, web_idx, src_valid)) == False{} : Bool}

law wsl_copy_reuses_only_complete_valid:
  for src_valid: Bool
  {Wsl.wsl_server_copy_action(True{}, True{}, True{}, src_valid) == Wsl.WslCopyReuse{} : Wsl.WslCopyAction}

law wsl_copy_heals_missing_web_from_valid_src:
  for complete: Bool
  for server_mjs: Bool
  {Wsl.wsl_server_copy_action(complete, server_mjs, False{}, True{}) == Wsl.WslCopyInstall{} : Wsl.WslCopyAction}

law wsl_copy_fails_on_incomplete_src_when_missing_web:
  for complete: Bool
  for server_mjs: Bool
  {Wsl.wsl_server_copy_action(complete, server_mjs, False{}, False{}) == Wsl.WslCopyFailIncomplete{} : Wsl.WslCopyAction}

law tool_request_never_unattended:
  for a: Bool
  for u: Bool
  for f: Bool
  for p: Bool
  {Sec.tool_request_allowed(True{}, a, u, f, p) == False{} : Bool}

law tool_request_not_when_attached:
  for n: Bool
  for u: Bool
  for f: Bool
  for p: Bool
  {Sec.tool_request_allowed(n, True{}, u, f, p) == False{} : Bool}

law tool_request_not_when_unavailable:
  for n: Bool
  for a: Bool
  for f: Bool
  for p: Bool
  {Sec.tool_request_allowed(n, a, True{}, f, p) == False{} : Bool}

law tool_request_forbids_permission_escalation:
  for n: Bool
  for a: Bool
  for u: Bool
  for p: Bool
  {Sec.tool_request_allowed(n, a, u, True{}, p) == False{} : Bool}

law tool_request_dedupes_pending:
  for n: Bool
  for a: Bool
  for u: Bool
  for f: Bool
  {Sec.tool_request_allowed(n, a, u, f, True{}) == False{} : Bool}

law tool_request_allowed_when_eligible:
  {Sec.tool_request_allowed(False{}, False{}, False{}, False{}, False{}) == True{} : Bool}

law tool_request_apply_never_unattended:
  for c: Bool
  for s: Sec.CapabilityApplyStatus
  for l: Bool
  for d: Bool
  {Sec.tool_request_apply_action(True{}, c, s, l, d) == Sec.ToolReqRefuse{} : Sec.ToolRequestAction}

law tool_request_apply_requires_user_confirmation:
  for n: Bool
  for s: Sec.CapabilityApplyStatus
  for l: Bool
  for d: Bool
  {Sec.tool_request_apply_action(n, False{}, s, l, d) == Sec.ToolReqRefuse{} : Sec.ToolRequestAction}

law tool_request_apply_never_enables_needs_setup:
  for l: Bool
  for d: Bool
  {Sec.tool_request_apply_action(False{}, True{}, Sec.CapNeedsSetup{}, l, d) == Sec.ToolReqOpenSettings{} : Sec.ToolRequestAction}

law tool_request_apply_idempotent_when_attached:
  for l: Bool
  for d: Bool
  {Sec.tool_request_apply_action(False{}, True{}, Sec.CapAttached{}, l, d) == Sec.ToolReqAlreadyAttached{} : Sec.ToolRequestAction}

law tool_request_apply_refuses_missing:
  for l: Bool
  for d: Bool
  {Sec.tool_request_apply_action(False{}, True{}, Sec.CapMissing{}, l, d) == Sec.ToolReqRefuse{} : Sec.ToolRequestAction}

law tool_request_apply_refuses_unavailable:
  for l: Bool
  for d: Bool
  {Sec.tool_request_apply_action(False{}, True{}, Sec.CapUnavailable{}, l, d) == Sec.ToolReqRefuse{} : Sec.ToolRequestAction}

law tool_request_apply_refuses_needs_full_access:
  for l: Bool
  for d: Bool
  {Sec.tool_request_apply_action(False{}, True{}, Sec.CapNeedsFullAccess{}, l, d) == Sec.ToolReqRefuse{} : Sec.ToolRequestAction}

law tool_request_apply_local_browser_requires_desktop_ready:
  {Sec.tool_request_apply_action(False{}, True{}, Sec.CapCanEnable{}, True{}, False{}) == Sec.ToolReqRefuse{} : Sec.ToolRequestAction}

law tool_request_apply_enables_non_local_browser_when_ready:
  for d: Bool
  {Sec.tool_request_apply_action(False{}, True{}, Sec.CapCanEnable{}, False{}, d) == Sec.ToolReqEnable{} : Sec.ToolRequestAction}

law tool_request_apply_enables_local_browser_when_desktop_ready:
  {Sec.tool_request_apply_action(False{}, True{}, Sec.CapCanEnable{}, True{}, True{}) == Sec.ToolReqEnable{} : Sec.ToolRequestAction}

# --- Desktop app update rollback (`desktop/src/rollback.ts`, `src/server/updates.ts`, `src/web/update.ts`) ---

law desktop_rollback_requires_packaged:
  for hr: Bool
  for mr: Bool
  for sp: Bool
  for km: Bool
  for p: Inst.RollbackPlatform
  for lb: Bool
  for dw: Bool
  for vt: Bool
  {Inst.desktop_rollback_validate(hr, False{}, mr, sp, km, p, lb, dw, vt) == Inst.RollbackInvalid{} : Inst.RollbackValidOutcome}

law desktop_rollback_rejects_stale_version:
  for hr: Bool
  for pk: Bool
  for sp: Bool
  for km: Bool
  for p: Inst.RollbackPlatform
  for lb: Bool
  for dw: Bool
  for vt: Bool
  {Inst.desktop_rollback_validate(hr, pk, False{}, sp, km, p, lb, dw, vt) == Inst.RollbackInvalid{} : Inst.RollbackValidOutcome}

law desktop_rollback_rejects_same_version:
  for hr: Bool
  for pk: Bool
  for mr: Bool
  for km: Bool
  for p: Inst.RollbackPlatform
  for lb: Bool
  for dw: Bool
  for vt: Bool
  {Inst.desktop_rollback_validate(hr, pk, mr, True{}, km, p, lb, dw, vt) == Inst.RollbackInvalid{} : Inst.RollbackValidOutcome}

law desktop_rollback_mac_requires_local_backup:
  for dw: Bool
  for vt: Bool
  {Inst.desktop_rollback_validate(True{}, True{}, True{}, False{}, True{}, Inst.RollbackMac{}, False{}, dw, vt) == Inst.RollbackInvalid{} : Inst.RollbackValidOutcome}

law desktop_rollback_mac_requires_writable_dir:
  for lb: Bool
  for vt: Bool
  {Inst.desktop_rollback_validate(True{}, True{}, True{}, False{}, True{}, Inst.RollbackMac{}, lb, False{}, vt) == Inst.RollbackInvalid{} : Inst.RollbackValidOutcome}

law desktop_rollback_linux_requires_local_backup:
  for dw: Bool
  for vt: Bool
  {Inst.desktop_rollback_validate(True{}, True{}, True{}, False{}, True{}, Inst.RollbackLinux{}, False{}, dw, vt) == Inst.RollbackInvalid{} : Inst.RollbackValidOutcome}

law desktop_rollback_linux_requires_writable_dir:
  for lb: Bool
  for vt: Bool
  {Inst.desktop_rollback_validate(True{}, True{}, True{}, False{}, True{}, Inst.RollbackLinux{}, lb, False{}, vt) == Inst.RollbackInvalid{} : Inst.RollbackValidOutcome}

law desktop_rollback_rejects_platform_kind_mismatch:
  for p: Inst.RollbackPlatform
  for lb: Bool
  for dw: Bool
  for vt: Bool
  {Inst.desktop_rollback_validate(True{}, True{}, True{}, False{}, False{}, p, lb, dw, vt) == Inst.RollbackInvalid{} : Inst.RollbackValidOutcome}

law desktop_rollback_rejects_unsupported_platform:
  for lb: Bool
  for dw: Bool
  for vt: Bool
  {Inst.desktop_rollback_validate(True{}, True{}, True{}, False{}, True{}, Inst.RollbackOther{}, lb, dw, vt) == Inst.RollbackInvalid{} : Inst.RollbackValidOutcome}

law desktop_rollback_win_prefers_offline_cache:
  for dw: Bool
  for vt: Bool
  {Inst.desktop_rollback_validate(True{}, True{}, True{}, False{}, True{}, Inst.RollbackWin{}, True{}, dw, vt) == Inst.RollbackValidOffline{} : Inst.RollbackValidOutcome}

law desktop_rollback_win_allows_online_tag_fallback:
  for dw: Bool
  {Inst.desktop_rollback_validate(True{}, True{}, True{}, False{}, True{}, Inst.RollbackWin{}, False{}, dw, True{}) == Inst.RollbackValidOnline{} : Inst.RollbackValidOutcome}

law desktop_rollback_win_rejects_without_cache_or_tag:
  for dw: Bool
  {Inst.desktop_rollback_validate(True{}, True{}, True{}, False{}, True{}, Inst.RollbackWin{}, False{}, dw, False{}) == Inst.RollbackInvalid{} : Inst.RollbackValidOutcome}

law desktop_crash_rollback_never_on_port_in_use:
  for hr: Bool
  for pv: Bool
  for ap: Bool
  {Inst.desktop_crash_rollback_offer(hr, pv, ap, Inst.StartErrPortInUse{}) == False{} : Bool}

law desktop_crash_rollback_never_after_verified:
  for hr: Bool
  for ap: Bool
  for e: Inst.DesktopStartErrKind
  {Inst.desktop_crash_rollback_offer(hr, False{}, ap, e) == False{} : Bool}

law desktop_crash_rollback_prompts_at_most_once:
  for hr: Bool
  for pv: Bool
  for e: Inst.DesktopStartErrKind
  {Inst.desktop_crash_rollback_offer(hr, pv, True{}, e) == False{} : Bool}

law desktop_crash_rollback_offers_on_first_exit:
  {Inst.desktop_crash_rollback_offer(True{}, True{}, False{}, Inst.StartErrExited{}) == True{} : Bool}

law desktop_crash_rollback_offers_on_first_timeout:
  {Inst.desktop_crash_rollback_offer(True{}, True{}, False{}, Inst.StartErrTimeout{}) == True{} : Bool}

law desktop_rollback_api_refuses_when_under_way:
  for hp: Bool
  for ho: Bool
  {Inst.desktop_rollback_api_gate(True{}, hp, ho) == Inst.RbApiUnderWay{} : Inst.DesktopRollbackApiOutcome}

law desktop_rollback_api_refuses_without_parent:
  for ho: Bool
  {Inst.desktop_rollback_api_gate(False{}, False{}, ho) == Inst.RbApiNone{} : Inst.DesktopRollbackApiOutcome}

law desktop_rollback_api_refuses_without_offer:
  for hp: Bool
  {Inst.desktop_rollback_api_gate(False{}, hp, False{}) == Inst.RbApiNone{} : Inst.DesktopRollbackApiOutcome}

law desktop_rollback_api_asks_when_ready:
  {Inst.desktop_rollback_api_gate(False{}, True{}, True{}) == Inst.RbApiAsked{} : Inst.DesktopRollbackApiOutcome}

law desktop_update_dialog_skips_rolled_back_version:
  for ha: Bool
  for aw: Bool
  for hp: Bool
  for md: Bool
  for mc: Bool
  {Inst.desktop_update_dialog_should_offer(ha, aw, hp, md, mc, True{}) == False{} : Bool}

law desktop_update_dialog_offers_newer_fix_release:
  {Inst.desktop_update_dialog_should_offer(True{}, True{}, False{}, False{}, False{}, False{}) == True{} : Bool}

law desktop_rollback_schema_unchanged_preserves_live_db:
  for hl: Bool
  for hs: Bool
  {Inst.desktop_rollback_schema_advanced(hl, hs, False{}) == False{} : Bool}

law desktop_rollback_schema_advanced_requires_live_known:
  for gt: Bool
  {Inst.desktop_rollback_schema_advanced(False{}, True{}, gt) == False{} : Bool}

law desktop_rollback_schema_advanced_requires_snapshot_known:
  for gt: Bool
  {Inst.desktop_rollback_schema_advanced(True{}, False{}, gt) == False{} : Bool}

# --- Open-source coding agent dry-run connection tests (`bend/open_dry_run.bend`) ---

law open_dry_run_refuses_non_open_provider:
  for impl: Bool
  for busy: Bool
  {OpenDryRun.open_dry_run_gate(False{}, impl, busy) == OpenDryRun.GateNotOpen{} : OpenDryRun.DryRunGate}

law open_dry_run_refuses_unimplemented:
  for busy: Bool
  {OpenDryRun.open_dry_run_gate(True{}, False{}, busy) == OpenDryRun.GateNotImplemented{} : OpenDryRun.DryRunGate}

law open_dry_run_single_flight_busy:
  {OpenDryRun.open_dry_run_gate(True{}, True{}, True{}) == OpenDryRun.GateBusy{} : OpenDryRun.DryRunGate}

law open_dry_run_admits_ready_idle_open_provider:
  {OpenDryRun.gate_is_allowed(OpenDryRun.open_dry_run_gate(True{}, True{}, False{})) == True{} : Bool}

law open_dry_run_policy_always_least_privilege:
  {OpenDryRun.policy_is_safe(OpenDryRun.open_dry_run_policy()) == True{} : Bool}

law open_dry_run_missing_model_never_ok:
  for b: Bool
  for s: Bool
  for c: Bool
  for t: Bool
  for k: Bool
  for r: Bool
  {OpenDryRun.is_dry_run_ok(OpenDryRun.open_dry_run_outcome(False{}, b, s, c, t, k, r)) == False{} : Bool}

law open_dry_run_missing_backend_never_ok:
  for s: Bool
  for c: Bool
  for t: Bool
  for k: Bool
  for r: Bool
  {OpenDryRun.is_dry_run_ok(OpenDryRun.open_dry_run_outcome(True{}, False{}, s, c, t, k, r)) == False{} : Bool}

law open_dry_run_sandbox_refusal_never_ok:
  for c: Bool
  for t: Bool
  for k: Bool
  for r: Bool
  {OpenDryRun.is_dry_run_ok(OpenDryRun.open_dry_run_outcome(True{}, True{}, False{}, c, t, k, r)) == False{} : Bool}

law open_dry_run_cancelled_never_ok:
  for t: Bool
  for k: Bool
  for r: Bool
  {OpenDryRun.is_dry_run_ok(OpenDryRun.open_dry_run_outcome(True{}, True{}, True{}, True{}, t, k, r)) == False{} : Bool}

law open_dry_run_timeout_never_ok:
  for k: Bool
  for r: Bool
  {OpenDryRun.is_dry_run_ok(OpenDryRun.open_dry_run_outcome(True{}, True{}, True{}, False{}, True{}, k, r)) == False{} : Bool}

law open_dry_run_cli_error_never_ok:
  for r: Bool
  {OpenDryRun.is_dry_run_ok(OpenDryRun.open_dry_run_outcome(True{}, True{}, True{}, False{}, False{}, False{}, r)) == False{} : Bool}

law open_dry_run_empty_reply_never_ok:
  {OpenDryRun.is_dry_run_ok(OpenDryRun.open_dry_run_outcome(True{}, True{}, True{}, False{}, False{}, True{}, False{})) == False{} : Bool}

law open_dry_run_ok_only_when_all_pass:
  {OpenDryRun.open_dry_run_outcome(True{}, True{}, True{}, False{}, False{}, True{}, True{}) == OpenDryRun.DryRunOk{} : OpenDryRun.DryRunOutcome}

law open_dry_run_button_requires_installed:
  for o: Bool
  for b: Bool
  for r: Bool
  {OpenDryRun.open_dry_run_button_enabled(False{}, o, b, r) == False{} : Bool}

law open_dry_run_button_refuses_too_old:
  for i: Bool
  for b: Bool
  for r: Bool
  {OpenDryRun.open_dry_run_button_enabled(i, True{}, b, r) == False{} : Bool}

law open_dry_run_button_requires_backend:
  for i: Bool
  for o: Bool
  for r: Bool
  {OpenDryRun.open_dry_run_button_enabled(i, o, False{}, r) == False{} : Bool}

law open_dry_run_button_disabled_while_running:
  for i: Bool
  for o: Bool
  for b: Bool
  {OpenDryRun.open_dry_run_button_enabled(i, o, b, True{}) == False{} : Bool}

law open_dry_run_button_enabled_when_ready:
  {OpenDryRun.open_dry_run_button_enabled(True{}, False{}, True{}, False{}) == True{} : Bool}

# --- WSL2 -> Windows loopback bridge admission & fallback gates -------------

law wsl_bridge_refuses_invalid_port:
  for s: Bool
  for f: Bool
  {Wsl.wsl_bridge_port_allowed(False{}, s, f) == False{} : Bool}

law wsl_bridge_refuses_windows_system_port:
  for v: Bool
  for f: Bool
  {Wsl.wsl_bridge_port_allowed(v, True{}, f) == False{} : Bool}

law wsl_bridge_refuses_forbidden_loop_port:
  for v: Bool
  for s: Bool
  {Wsl.wsl_bridge_port_allowed(v, s, True{}) == False{} : Bool}

law wsl_bridge_allows_valid_non_forbidden_port:
  {Wsl.wsl_bridge_port_allowed(True{}, False{}, False{}) == True{} : Bool}

law wsl_bridge_fallback_requires_loopback:
  for r: Bool
  for c: Bool
  for u: Bool
  {Wsl.wsl_bridge_fallback_allowed(False{}, r, c, u) == False{} : Bool}

law wsl_bridge_fallback_refuses_relay_port:
  for l: Bool
  for c: Bool
  for u: Bool
  {Wsl.wsl_bridge_fallback_allowed(l, True{}, c, u) == False{} : Bool}

law wsl_bridge_fallback_requires_connected_bridge:
  for l: Bool
  for r: Bool
  for u: Bool
  {Wsl.wsl_bridge_fallback_allowed(l, r, False{}, u) == False{} : Bool}

law wsl_bridge_fallback_requires_unreachable_error:
  for l: Bool
  for r: Bool
  for c: Bool
  {Wsl.wsl_bridge_fallback_allowed(l, r, c, False{}) == False{} : Bool}

law wsl_bridge_fallback_allows_local_refused_when_connected:
  {Wsl.wsl_bridge_fallback_allowed(True{}, False{}, True{}, True{}) == True{} : Bool}

law policy_handoff_never_unattended:
  for d: Bool
  for s: Bool
  for c: Bool
  for a: Bool
  {Sec.policy_handoff_allowed(True{}, d, s, c, a) == False{} : Bool}

law policy_handoff_never_in_discovery:
  for u: Bool
  for s: Bool
  for c: Bool
  for a: Bool
  {Sec.policy_handoff_allowed(u, True{}, s, c, a) == False{} : Bool}

law policy_handoff_never_for_sub_model:
  for u: Bool
  for d: Bool
  for c: Bool
  for a: Bool
  {Sec.policy_handoff_allowed(u, d, True{}, c, a) == False{} : Bool}

law policy_handoff_requires_candidates:
  for u: Bool
  for d: Bool
  for s: Bool
  for a: Bool
  {Sec.policy_handoff_allowed(u, d, s, False{}, a) == False{} : Bool}

law policy_handoff_dedupes_per_message:
  for u: Bool
  for d: Bool
  for s: Bool
  for c: Bool
  {Sec.policy_handoff_allowed(u, d, s, c, True{}) == False{} : Bool}

law policy_handoff_allowed_when_eligible:
  {Sec.policy_handoff_allowed(False{}, False{}, False{}, True{}, False{}) == True{} : Bool}

law policy_handoff_apply_requires_user_confirmation:
  for idle: Bool
  for pending: Bool
  for dismiss: Bool
  for opt: Bool
  for existing: Bool
  for ready: Bool
  for paused: Bool
  {Sec.policy_handoff_apply_action(False{}, idle, pending, dismiss, opt, existing, ready, paused) == Sec.HandoffRefuse{} : Sec.PolicyHandoffAction}

law policy_handoff_apply_requires_pending:
  for confirmed: Bool
  for idle: Bool
  for dismiss: Bool
  for opt: Bool
  for existing: Bool
  for ready: Bool
  for paused: Bool
  {Sec.policy_handoff_apply_action(confirmed, idle, False{}, dismiss, opt, existing, ready, paused) == Sec.HandoffRefuse{} : Sec.PolicyHandoffAction}

law policy_handoff_apply_dismisses_when_pending:
  for idle: Bool
  for opt: Bool
  for existing: Bool
  for ready: Bool
  for paused: Bool
  {Sec.policy_handoff_apply_action(True{}, idle, True{}, True{}, opt, existing, ready, paused) == Sec.HandoffDismiss{} : Sec.PolicyHandoffAction}

law policy_handoff_apply_requires_idle_to_switch:
  for opt: Bool
  for existing: Bool
  for ready: Bool
  for paused: Bool
  {Sec.policy_handoff_apply_action(True{}, False{}, True{}, False{}, opt, existing, ready, paused) == Sec.HandoffRefuse{} : Sec.PolicyHandoffAction}

law policy_handoff_apply_requires_valid_option:
  for existing: Bool
  for ready: Bool
  for paused: Bool
  {Sec.policy_handoff_apply_action(True{}, True{}, True{}, False{}, False{}, existing, ready, paused) == Sec.HandoffRefuse{} : Sec.PolicyHandoffAction}

law policy_handoff_apply_requires_ready_target:
  for existing: Bool
  for paused: Bool
  {Sec.policy_handoff_apply_action(True{}, True{}, True{}, False{}, True{}, existing, False{}, paused) == Sec.HandoffRefuse{} : Sec.PolicyHandoffAction}

law policy_handoff_apply_refuses_paused_target:
  for existing: Bool
  {Sec.policy_handoff_apply_action(True{}, True{}, True{}, False{}, True{}, existing, True{}, True{}) == Sec.HandoffRefuse{} : Sec.PolicyHandoffAction}

law policy_handoff_apply_switches_existing_member:
  {Sec.policy_handoff_apply_action(True{}, True{}, True{}, False{}, True{}, True{}, True{}, False{}) == Sec.HandoffSwitchMember{} : Sec.PolicyHandoffAction}

law policy_handoff_apply_adds_and_switches_provider:
  {Sec.policy_handoff_apply_action(True{}, True{}, True{}, False{}, True{}, False{}, True{}, False{}) == Sec.HandoffAddAndSwitch{} : Sec.PolicyHandoffAction}

# --- External Bots (Remote MCP, OAuth 2.1, Outbound Webhooks) ---

law admission_external_bot_never_bypasses_limit:
  {Orch.admit_run(False{}, False{}, False{}, Orch.EntryExternalBot{}) == False{} : Bool}

law external_bot_disabled_denies_request:
  for tv: Bool
  for tr: Bool
  for te: Bool
  for so: Bool
  {ExtBots.request_allowed(False{}, tv, tr, te, so) == False{} : Bool}

law external_bot_revoked_token_denied:
  for en: Bool
  for tv: Bool
  for te: Bool
  for so: Bool
  {ExtBots.request_allowed(en, tv, True{}, te, so) == False{} : Bool}

law external_bot_expired_token_denied:
  for en: Bool
  for tv: Bool
  for tr: Bool
  for so: Bool
  {ExtBots.request_allowed(en, tv, tr, True{}, so) == False{} : Bool}

law external_bot_missing_scope_denied:
  for en: Bool
  for tv: Bool
  for tr: Bool
  for te: Bool
  {ExtBots.request_allowed(en, tv, tr, te, False{}) == False{} : Bool}

law external_bot_forbidden_tool_always_denied:
  for sc: ExtBots.BotScope
  {ExtBots.tool_allowed(ExtBots.ToolForbidden{}, sc) == False{} : Bool}

law external_bot_read_scope_denies_write_tool:
  {ExtBots.tool_allowed(ExtBots.ToolWrite{}, ExtBots.ScopeRead{}) == False{} : Bool}

law external_bot_clamp_respects_cap:
  for req: ExtBots.BotPerm
  for cap: ExtBots.BotPermCap
  {ExtBots.bot_perm_le(ExtBots.clamp_permission(req, cap), ExtBots.cap_to_perm(cap)) == True{} : Bool}

law external_bot_non_full_cap_never_full_access:
  for req: ExtBots.BotPerm
  {ExtBots.perm_is_full_access(ExtBots.clamp_permission(req, ExtBots.CapAuto{})) == False{} : Bool}

law external_bot_edit_cap_never_full_access:
  for req: ExtBots.BotPerm
  {ExtBots.perm_is_full_access(ExtBots.clamp_permission(req, ExtBots.CapEdit{})) == False{} : Bool}

law external_bot_readonly_cap_forces_readonly:
  for req: ExtBots.BotPerm
  {ExtBots.clamp_permission(req, ExtBots.CapReadOnly{}) == ExtBots.PermReadOnly{} : ExtBots.BotPerm}

law external_bot_run_disabled_refused:
  for bul: Bool
  for ga: Bool
  {ExtBots.run_admission(False{}, bul, ga) == ExtBots.BotRunRefused{} : ExtBots.BotRunDecision}

law external_bot_run_over_bot_limit_not_admitted:
  for en: Bool
  for ga: Bool
  {ExtBots.run_is_admitted(ExtBots.run_admission(en, False{}, ga)) == False{} : Bool}

law external_bot_run_over_global_limit_not_admitted:
  for en: Bool
  for bul: Bool
  {ExtBots.run_is_admitted(ExtBots.run_admission(en, bul, False{})) == False{} : Bool}

law external_bot_oauth_disabled_denied:
  for cr: Bool
  for cv: Bool
  for cu: Bool
  for ce: Bool
  for pk: Bool
  for rd: Bool
  {ExtBots.oauth_exchange_allowed(False{}, cr, cv, cu, ce, pk, rd) == False{} : Bool}

law external_bot_oauth_used_code_denied:
  for en: Bool
  for cr: Bool
  for cv: Bool
  for ce: Bool
  for pk: Bool
  for rd: Bool
  {ExtBots.oauth_exchange_allowed(en, cr, cv, True{}, ce, pk, rd) == False{} : Bool}

law external_bot_oauth_expired_code_denied:
  for en: Bool
  for cr: Bool
  for cv: Bool
  for cu: Bool
  for pk: Bool
  for rd: Bool
  {ExtBots.oauth_exchange_allowed(en, cr, cv, cu, True{}, pk, rd) == False{} : Bool}

law external_bot_oauth_bad_pkce_denied:
  for en: Bool
  for cr: Bool
  for cv: Bool
  for cu: Bool
  for ce: Bool
  for rd: Bool
  {ExtBots.oauth_exchange_allowed(en, cr, cv, cu, ce, False{}, rd) == False{} : Bool}

law external_bot_oauth_bad_redirect_denied:
  for en: Bool
  for cr: Bool
  for cv: Bool
  for cu: Bool
  for ce: Bool
  for pk: Bool
  {ExtBots.oauth_exchange_allowed(en, cr, cv, cu, ce, pk, False{}) == False{} : Bool}

law external_bot_webhook_non_https_denied:
  for en: Bool
  for cfg: Bool
  for ho: Bool
  for ip: Bool
  for hc: Bool
  for ur: Bool
  for bf: Bool
  for qa: Bool
  {ExtBots.webhook_allowed(en, cfg, False{}, ho, ip, hc, ur, bf, qa) == False{} : Bool}

law external_bot_webhook_private_ip_denied:
  for en: Bool
  for cfg: Bool
  for ih: Bool
  for ho: Bool
  for hc: Bool
  for ur: Bool
  for bf: Bool
  for qa: Bool
  {ExtBots.webhook_allowed(en, cfg, ih, ho, True{}, hc, ur, bf, qa) == False{} : Bool}

law external_bot_webhook_url_creds_denied:
  for en: Bool
  for cfg: Bool
  for ih: Bool
  for ho: Bool
  for ip: Bool
  for ur: Bool
  for bf: Bool
  for qa: Bool
  {ExtBots.webhook_allowed(en, cfg, ih, ho, ip, True{}, ur, bf, qa) == False{} : Bool}

law external_bot_webhook_quiet_suppresses_non_urgent:
  for en: Bool
  for cfg: Bool
  for ih: Bool
  for ho: Bool
  for ip: Bool
  for hc: Bool
  {ExtBots.webhook_allowed(en, cfg, ih, ho, ip, hc, False{}, True{}, True{}) == False{} : Bool}

law external_bot_never_writes_human_chat:
  for sc: Bool
  {ExtBots.conv_action_allowed(False{}, sc, ExtBots.BotActWrite{}) == False{} : Bool}

law external_bot_never_stops_human_chat:
  for sc: Bool
  {ExtBots.conv_action_allowed(False{}, sc, ExtBots.BotActStop{}) == False{} : Bool}

law external_bot_never_writes_other_bot_chat:
  for bo: Bool
  {ExtBots.conv_action_allowed(bo, False{}, ExtBots.BotActWrite{}) == False{} : Bool}

law external_bot_never_stops_other_bot_chat:
  for bo: Bool
  {ExtBots.conv_action_allowed(bo, False{}, ExtBots.BotActStop{}) == False{} : Bool}

law external_bot_send_full_refused_under_auto_cap:
  {ExtBots.send_permission_allowed(ExtBots.PermFullAccess{}, ExtBots.CapAuto{}) == False{} : Bool}

law external_bot_send_full_refused_under_edit_cap:
  {ExtBots.send_permission_allowed(ExtBots.PermFullAccess{}, ExtBots.CapEdit{}) == False{} : Bool}

law external_bot_send_full_refused_under_readonly_cap:
  {ExtBots.send_permission_allowed(ExtBots.PermFullAccess{}, ExtBots.CapReadOnly{}) == False{} : Bool}

law external_bot_send_edit_refused_under_readonly_cap:
  {ExtBots.send_permission_allowed(ExtBots.PermEdit{}, ExtBots.CapReadOnly{}) == False{} : Bool}

law external_bot_send_auto_refused_under_edit_cap:
  {ExtBots.send_permission_allowed(ExtBots.PermAuto{}, ExtBots.CapEdit{}) == False{} : Bool}

law external_bot_send_auto_refused_under_readonly_cap:
  {ExtBots.send_permission_allowed(ExtBots.PermAuto{}, ExtBots.CapReadOnly{}) == False{} : Bool}

law external_bot_send_readonly_always_allowed:
  for cap: ExtBots.BotPermCap
  {ExtBots.send_permission_allowed(ExtBots.PermReadOnly{}, cap) == True{} : Bool}

law external_bot_disabled_returns_404_before_host:
  for ha: Bool
  {ExtBots.route_gate(False{}, ha) == ExtBots.RouteNotFound{} : ExtBots.BotRouteGate}

law external_bot_project_read_scope_never_adds_task:
  for bo: Bool
  for sc: Bool
  {ExtBots.project_action_allowed(bo, sc, ExtBots.ScopeRead{}, ExtBots.ProjActAddTask{}) == False{} : Bool}

law external_bot_project_read_scope_never_adds_card:
  for bo: Bool
  for sc: Bool
  {ExtBots.project_action_allowed(bo, sc, ExtBots.ScopeRead{}, ExtBots.ProjActAddCard{}) == False{} : Bool}

law external_bot_project_plan_requires_same_bot_owner:
  for sc: Bool
  for sp: ExtBots.BotScope
  {ExtBots.project_action_allowed(False{}, sc, sp, ExtBots.ProjActPlanReview{}) == False{} : Bool}

law external_bot_project_plan_denied_other_bot:
  for bo: Bool
  for sp: ExtBots.BotScope
  {ExtBots.project_action_allowed(bo, False{}, sp, ExtBots.ProjActPlanReview{}) == False{} : Bool}

law external_bot_project_post_msg_requires_same_bot_owner:
  for sc: Bool
  for sp: ExtBots.BotScope
  {ExtBots.project_action_allowed(False{}, sc, sp, ExtBots.ProjActPostMessage{}) == False{} : Bool}

law external_bot_project_share_work_always_denied:
  for bo: Bool
  for sc: Bool
  for sp: ExtBots.BotScope
  {ExtBots.project_action_allowed(bo, sc, sp, ExtBots.ProjActShareWork{}) == False{} : Bool}

law external_bot_project_edit_goal_always_denied:
  for bo: Bool
  for sc: Bool
  for sp: ExtBots.BotScope
  {ExtBots.project_action_allowed(bo, sc, sp, ExtBots.ProjActEditGoal{}) == False{} : Bool}

law external_bot_project_perm_respects_cap_and_project:
  for req: ExtBots.BotPerm
  for cap: ExtBots.BotPermCap
  for pp: ExtBots.BotPerm
  {Bool.and(ExtBots.bot_perm_le(ExtBots.clamp_project_permission(req, cap, pp), ExtBots.cap_to_perm(cap)), ExtBots.bot_perm_le(ExtBots.clamp_project_permission(req, cap, pp), pp)) == True{} : Bool}

law external_bot_project_readonly_clamps_to_readonly:
  for req: ExtBots.BotPerm
  for cap: ExtBots.BotPermCap
  {ExtBots.clamp_project_permission(req, cap, ExtBots.PermReadOnly{}) == ExtBots.PermReadOnly{} : ExtBots.BotPerm}

law external_bot_mcp_app_unknown_uri_denied:
  for en: Bool
  for tv: Bool
  for tr: Bool
  for te: Bool
  {ExtBots.mcp_app_resource_allowed(en, tv, tr, te, False{}) == False{} : Bool}

law external_bot_mcp_app_disabled_denied:
  for tv: Bool
  for tr: Bool
  for te: Bool
  for ku: Bool
  {ExtBots.mcp_app_resource_allowed(False{}, tv, tr, te, ku) == False{} : Bool}

law external_bot_needs_user_webhook_dedupes_active_wait:
  {ExtBots.needs_user_webhook_emit(True{}) == False{} : Bool}

law external_bot_run_end_suppresses_planner_handoff:
  for wa: Bool
  for an: Bool
  {ExtBots.run_end_webhook_allowed(True{}, False{}, wa, an) == False{} : Bool}

law external_bot_run_end_dedupes_already_notified_wait:
  for hc: Bool
  for ab: Bool
  {ExtBots.run_end_webhook_allowed(hc, ab, True{}, True{}) == False{} : Bool}

law shared_ingress_always_denies_other_paths:
  for m: ExtBots.SharedIngressMethod
  for en: Bool
  for ch: Bool
  for lim: Bool
  {ExtBots.shared_ingress_route(ExtBots.IngressOther{}, m, en, ch, lim) == ExtBots.RouteDeny{} : ExtBots.SharedIngressRoute}

law shared_ingress_denies_ext_bots_when_disabled_get:
  for m: ExtBots.SharedIngressMethod
  for ch: Bool
  for lim: Bool
  {ExtBots.shared_ingress_route(ExtBots.IngressExtBotGet{}, m, False{}, ch, lim) == ExtBots.RouteDeny{} : ExtBots.SharedIngressRoute}

law shared_ingress_denies_ext_bots_when_disabled_post:
  for m: ExtBots.SharedIngressMethod
  for ch: Bool
  for lim: Bool
  {ExtBots.shared_ingress_route(ExtBots.IngressExtBotPost{}, m, False{}, ch, lim) == ExtBots.RouteDeny{} : ExtBots.SharedIngressRoute}

law shared_ingress_channel_unaffected_by_ext_bots:
  for en: Bool
  for lim: Bool
  {ExtBots.shared_ingress_route(ExtBots.IngressChannelIngest{}, ExtBots.IngressMethodPost{}, en, True{}, lim) == ExtBots.RouteChannel{} : ExtBots.SharedIngressRoute}

law shared_ingress_ext_bot_post_requires_body_limit:
  for en: Bool
  for ch: Bool
  {ExtBots.shared_ingress_route(ExtBots.IngressExtBotPost{}, ExtBots.IngressMethodPost{}, en, ch, False{}) == ExtBots.RouteDeny{} : ExtBots.SharedIngressRoute}

# --- Labs Proactive assistant (`bend/proactive.bend`) -----------------------

law proactive_off_never_captures:
  for tr: Proact.CaptureTrigger
  for p: Bool
  for i: Bool
  for m: Bool
  for w: Bool
  for ok: Bool
  for ex: Bool
  {Proact.proactive_capture_gate(Proact.ModeOff{}, tr, p, i, m, w, ok, ex) == False{} : Bool}

law proactive_excluded_window_never_captures:
  for md: Proact.ProactiveMode
  for tr: Proact.CaptureTrigger
  for p: Bool
  for i: Bool
  for m: Bool
  for w: Bool
  for ok: Bool
  {Proact.proactive_capture_gate(md, tr, p, i, m, w, ok, True{}) == False{} : Bool}

law proactive_no_permission_never_captures:
  for md: Proact.ProactiveMode
  for tr: Proact.CaptureTrigger
  for p: Bool
  for i: Bool
  for m: Bool
  for w: Bool
  for ex: Bool
  {Proact.proactive_capture_gate(md, tr, p, i, m, w, False{}, ex) == False{} : Bool}

law proactive_ambient_paused_or_meeting_or_wayland_never_captures:
  for i: Bool
  for m: Bool
  for w: Bool
  for ok: Bool
  for ex: Bool
  {Proact.proactive_capture_gate(Proact.ModeAmbient{}, Proact.TrigAmbient{}, True{}, i, m, w, ok, ex) == False{} : Bool}

law proactive_ambient_idle_or_asleep_never_captures:
  for p: Bool
  for m: Bool
  for w: Bool
  for ok: Bool
  for ex: Bool
  {Proact.proactive_capture_gate(Proact.ModeAmbient{}, Proact.TrigAmbient{}, p, True{}, m, w, ok, ex) == False{} : Bool}

law proactive_ambient_meeting_never_captures:
  for p: Bool
  for i: Bool
  for w: Bool
  for ok: Bool
  for ex: Bool
  {Proact.proactive_capture_gate(Proact.ModeAmbient{}, Proact.TrigAmbient{}, p, i, True{}, w, ok, ex) == False{} : Bool}

law proactive_ambient_wayland_never_captures:
  for p: Bool
  for i: Bool
  for m: Bool
  for ok: Bool
  for ex: Bool
  {Proact.proactive_capture_gate(Proact.ModeAmbient{}, Proact.TrigAmbient{}, p, i, m, True{}, ok, ex) == False{} : Bool}

law proactive_cloud_refused_without_consent:
  {Proact.proactive_vision_target_allowed(False{}, False{}) == False{} : Bool}

law proactive_local_vision_always_allowed:
  for c: Bool
  {Proact.proactive_vision_target_allowed(True{}, c) == True{} : Bool}

law proactive_observer_is_always_toolless:
  for md: Proact.ProactiveMode
  for tr: Proact.CaptureTrigger
  {Proact.proactive_observer_offers_tools(md, tr) == False{} : Bool}

law proactive_inbox_delivery_never_pushes:
  for cd: Bool
  for fb: Bool
  for gr: Bool
  for fs: Bool
  for mt: Bool
  for rf: Bool
  {Proact.proactive_push_gate(Proact.DelInbox{}, cd, fb, gr, fs, mt, rf) == False{} : Bool}

law proactive_push_respects_cooldown_and_feedback:
  for del: Proact.ProactiveDelivery
  for fb: Bool
  for gr: Bool
  for fs: Bool
  for mt: Bool
  for rf: Bool
  {Proact.proactive_push_gate(del, True{}, fb, gr, fs, mt, rf) == False{} : Bool}

law proactive_push_respects_support_feedback:
  for del: Proact.ProactiveDelivery
  for cd: Bool
  for gr: Bool
  for fs: Bool
  for mt: Bool
  for rf: Bool
  {Proact.proactive_push_gate(del, cd, True{}, gr, fs, mt, rf) == False{} : Bool}

law proactive_push_blocked_in_meeting_or_fullscreen:
  for del: Proact.ProactiveDelivery
  for cd: Bool
  for fb: Bool
  for gr: Bool
  for fs: Bool
  for rf: Bool
  {Proact.proactive_push_gate(del, cd, fb, gr, fs, True{}, rf) == False{} : Bool}

law proactive_push_blocked_in_grace_period:
  for del: Proact.ProactiveDelivery
  for cd: Bool
  for fb: Bool
  for fs: Bool
  for mt: Bool
  for rf: Bool
  {Proact.proactive_push_gate(del, cd, fb, True{}, fs, mt, rf) == False{} : Bool}

law proactive_push_blocked_in_fullscreen:
  for del: Proact.ProactiveDelivery
  for cd: Bool
  for fb: Bool
  for gr: Bool
  for mt: Bool
  for rf: Bool
  {Proact.proactive_push_gate(del, cd, fb, gr, True{}, mt, rf) == False{} : Bool}

law proactive_push_blocked_when_relay_focused:
  for del: Proact.ProactiveDelivery
  for cd: Bool
  for fb: Bool
  for gr: Bool
  for fs: Bool
  for mt: Bool
  {Proact.proactive_push_gate(del, cd, fb, gr, fs, mt, True{}) == False{} : Bool}

law proactive_cooldown_monotonic_and_capped:
  for s: Proact.CooldownStep
  {Proact.step_le(s, Proact.next_cooldown_step(s)) == True{} : Bool}

law proactive_cooldown_caps_at_max:
  {Proact.next_cooldown_step(Proact.CdMax{}) == Proact.CdMax{} : Proact.CooldownStep}

law proactive_delegate_never_uses_auto_approvals:
  for w: Bool
  for f: Bool
  for e: Bool
  {Proact.delegate_uses_auto_approvals(Proact.proactive_delegate_permission(w, f, e)) == False{} : Bool}

law proactive_delegate_never_writes_live_folder:
  for w: Bool
  for f: Bool
  for e: Bool
  {Proact.delegate_writes_live_folder(Proact.proactive_delegate_permission(w, f, e)) == False{} : Bool}

law proactive_memory_digest_always_pending:
  for r: Bool
  {Proact.proactive_memory_needs_review(r) == True{} : Bool}

law proactive_desktop_host_always_wins:
  for n: Bool
  {Proact.resolve_capture_host(True{}, n) == Proact.HostDesktop{} : Proact.CaptureHost}

law proactive_none_host_never_captures:
  for md: Proact.ProactiveMode
  for tr: Proact.CaptureTrigger
  for p: Bool
  for i: Bool
  for m: Bool
  for w: Bool
  for ok: Bool
  for ex: Bool
  {Proact.proactive_host_can_capture(Proact.HostNone{}, md, tr, p, i, m, w, ok, ex) == False{} : Bool}

law proactive_native_host_never_shows_toast:
  {Proact.proactive_host_supports_toast(Proact.HostNative{}) == False{} : Bool}

law proactive_native_host_respects_capture_gate:
  for md: Proact.ProactiveMode
  for tr: Proact.CaptureTrigger
  for p: Bool
  for i: Bool
  for m: Bool
  for w: Bool
  for ok: Bool
  for ex: Bool
  {Proact.proactive_host_can_capture(Proact.HostNative{}, md, tr, p, i, m, w, ok, ex) == Proact.proactive_capture_gate(md, tr, p, i, m, w, ok, ex) : Bool}

# --- 26. On-demand team-design clarification, project task alerts & relay_guide ---

law design_clarify_refuses_schedule:
  for unattended: Bool
  for no_clarify: Bool
  for r: ChatClarify.ClarifyRounds
  {ChatClarify.design_clarify_allowed(True{}, unattended, no_clarify, r) == False{} : Bool}

law design_clarify_refuses_unattended:
  for is_sched: Bool
  for no_clarify: Bool
  for r: ChatClarify.ClarifyRounds
  {ChatClarify.design_clarify_allowed(is_sched, True{}, no_clarify, r) == False{} : Bool}

law design_clarify_refuses_explicit_skip:
  for is_sched: Bool
  for unattended: Bool
  for r: ChatClarify.ClarifyRounds
  {ChatClarify.design_clarify_allowed(is_sched, unattended, True{}, r) == False{} : Bool}

law design_clarify_refuses_at_cap:
  for is_sched: Bool
  for unattended: Bool
  for no_clarify: Bool
  {ChatClarify.design_clarify_allowed(is_sched, unattended, no_clarify, ChatClarify.Rounds2Plus{}) == False{} : Bool}

law design_clarify_allowed_interactive_below_cap:
  {Bool.and(
    ChatClarify.design_clarify_allowed(False{}, False{}, False{}, ChatClarify.Rounds0{}),
    ChatClarify.design_clarify_allowed(False{}, False{}, False{}, ChatClarify.Rounds1{})
  ) == True{} : Bool}

law design_clarify_resumes_auto_team_only_for_clarify_pause:
  {Bool.and(
    ChatClarify.resumes_with_auto_team(True{}),
    Bool.not(ChatClarify.resumes_with_auto_team(False{}))
  ) == True{} : Bool}

law design_clarify_skip_requires_pause_and_idle:
  for has_pause: Bool
  for busy: Bool
  {ChatClarify.skip_clarify_allowed(has_pause, busy) == Bool.and(has_pause, Bool.not(busy)) : Bool}

law design_clarify_triggers_answer_need_when_idle:
  for asking: Bool
  for running: Bool
  {ChatClarify.clarify_triggers_answer_need(asking, running) == Bool.and(asking, Bool.not(running)) : Bool}

law task_user_message_notifies_iff_sent_to_user:
  for sent: Bool
  for to_user: Bool
  {ChatClarify.task_user_message_notifies(sent, to_user) == Bool.and(sent, to_user) : Bool}

law relay_guide_supports_all_four_topics:
  {Bool.and(
    ChatClarify.guide_topic_valid(ChatClarify.TopicHandoffs{}),
    Bool.and(
      ChatClarify.guide_topic_valid(ChatClarify.TopicPreview{}),
      Bool.and(
        ChatClarify.guide_topic_valid(ChatClarify.TopicSchedule{}),
        ChatClarify.guide_topic_valid(ChatClarify.TopicGenerativeUi{})
      )
    )
  ) == True{} : Bool}

law relay_guide_rejects_unknown_topic:
  {ChatClarify.guide_topic_valid(ChatClarify.TopicUnknown{}) == False{} : Bool}

# --- 27. Accessible technical communication (src/shared/communication.ts) ---

law tech_depth_conv_override_wins:
  for c: Focus.TechDepth
  for p: Focus.OptTechDepth
  for g: Focus.TechDepth
  {Focus.resolve_tech_depth(Focus.DepthSome{c}, p, g) == c : Focus.TechDepth}

law tech_depth_project_override_wins:
  for p: Focus.TechDepth
  for g: Focus.TechDepth
  {Focus.resolve_tech_depth(Focus.DepthNone{}, Focus.DepthSome{p}, g) == p : Focus.TechDepth}

law tech_depth_global_fallback:
  for g: Focus.TechDepth
  {Focus.resolve_tech_depth(Focus.DepthNone{}, Focus.DepthNone{}, g) == g : Focus.TechDepth}

law delegate_ui_never_unattended:
  for w: Bool
  for pm: Bool
  for r: Bool
  for c: Bool
  for res: Bool
  {Focus.delegate_ui_allowed(w, pm, r, c, True{}, res) == False{} : Bool}

law delegate_ui_never_restricted:
  for w: Bool
  for pm: Bool
  for r: Bool
  for c: Bool
  for u: Bool
  {Focus.delegate_ui_allowed(w, pm, r, c, u, True{}) == False{} : Bool}

law delegate_ui_never_in_plain_mode:
  for w: Bool
  for r: Bool
  for c: Bool
  for u: Bool
  for res: Bool
  {Focus.delegate_ui_allowed(w, True{}, r, c, u, res) == False{} : Bool}

law delegate_ui_allowed_when_ready:
  {Focus.delegate_ui_allowed(True{}, False{}, False{}, True{}, False{}, False{}) == True{} : Bool}

law delegate_ask_never_unattended:
  for w: Bool
  for r: Bool
  for c: Bool
  for res: Bool
  {Focus.delegate_ask_allowed(w, r, c, True{}, res) == False{} : Bool}

law delegate_ask_never_restricted:
  for w: Bool
  for r: Bool
  for c: Bool
  for u: Bool
  {Focus.delegate_ask_allowed(w, r, c, u, True{}) == False{} : Bool}

law explain_side_never_when_deleted:
  for re: Bool
  for ia: Bool
  for id: Bool
  for ip: Bool
  for ht: Bool
  for ac: Bool
  for mp: Bool
  for tb: Bool
  for be: Bool
  {Focus.explain_side_action_allowed(re, ia, id, ip, ht, ac, mp, tb, True{}, be) == False{} : Bool}

law explain_side_never_when_passed:
  for re: Bool
  for ia: Bool
  for id: Bool
  for ht: Bool
  for ac: Bool
  for mp: Bool
  for tb: Bool
  for cd: Bool
  for be: Bool
  {Focus.explain_side_action_allowed(re, ia, id, True{}, ht, ac, mp, tb, cd, be) == False{} : Bool}

law plan_tech_defaults_never_block:
  for td: Bool
  for oq: Bool
  {Focus.plan_tech_defaults_blocking(td, oq) == False{} : Bool}

# --- Shared-page focus folding (src/web/focus.ts, src/web/share.ts) ---

law shared_focus_non_agent_never_folds:
  for p: Bool
  for l: Bool
  for w: Bool
  for fl: Bool
  for fa: Bool
  for d: Bool
  for c: Bool
  {Focus.shared_reply_folds(False{}, p, l, w, fl, fa, d, c) == False{} : Bool}

law shared_focus_passed_reply_never_folds:
  for a: Bool
  for l: Bool
  for w: Bool
  for fl: Bool
  for fa: Bool
  for d: Bool
  for c: Bool
  {Focus.shared_reply_folds(a, True{}, l, w, fl, fa, d, c) == False{} : Bool}

law shared_focus_live_reply_never_folds:
  for a: Bool
  for p: Bool
  for w: Bool
  for fl: Bool
  for fa: Bool
  for d: Bool
  for c: Bool
  {Focus.shared_reply_folds(a, p, True{}, w, fl, fa, d, c) == False{} : Bool}

law shared_focus_waiting_reply_never_folds:
  for a: Bool
  for p: Bool
  for l: Bool
  for fl: Bool
  for fa: Bool
  for d: Bool
  for c: Bool
  {Focus.shared_reply_folds(a, p, l, True{}, fl, fa, d, c) == False{} : Bool}

law shared_focus_flagged_reply_never_folds:
  for a: Bool
  for p: Bool
  for l: Bool
  for w: Bool
  for fa: Bool
  for d: Bool
  for c: Bool
  {Focus.shared_reply_folds(a, p, l, w, True{}, fa, d, c) == False{} : Bool}

law shared_focus_failed_reply_never_folds:
  for a: Bool
  for p: Bool
  for l: Bool
  for w: Bool
  for fl: Bool
  for d: Bool
  for c: Bool
  {Focus.shared_reply_folds(a, p, l, w, fl, True{}, d, c) == False{} : Bool}

law shared_focus_nothing_surviving_never_folds:
  for a: Bool
  for p: Bool
  for l: Bool
  for w: Bool
  for fl: Bool
  for fa: Bool
  {Focus.shared_reply_folds(a, p, l, w, fl, fa, False{}, False{}) == False{} : Bool}

law shared_focus_no_has_shows_whole:
  for folds: Bool
  for open: Bool
  for qt: Bool
  {Focus.shared_reply_clipped(folds, False{}, open, qt) == False{} : Bool}

law shared_focus_open_details_reveals_all:
  for folds: Bool
  for hs: Bool
  for qt: Bool
  {Focus.shared_reply_clipped(folds, hs, True{}, qt) == False{} : Bool}

law shared_focus_quote_target_reveals_all:
  for folds: Bool
  for hs: Bool
  for open: Bool
  {Focus.shared_reply_clipped(folds, hs, open, True{}) == False{} : Bool}

law shared_focus_answer_never_hidden:
  for folds: Bool
  for hs: Bool
  for open: Bool
  for qt: Bool
  {Focus.shared_segment_hidden(folds, hs, open, qt, Focus.SegText{}, True{}) == False{} : Bool}

law shared_focus_cards_that_ask_never_hidden:
  for folds: Bool
  for hs: Bool
  for open: Bool
  for qt: Bool
  for answer: Bool
  {Focus.shared_segment_hidden(folds, hs, open, qt, Focus.SegAsk{}, answer) == False{} : Bool}

law shared_focus_notes_never_hidden:
  for folds: Bool
  for hs: Bool
  for open: Bool
  for qt: Bool
  for answer: Bool
  {Focus.shared_segment_hidden(folds, hs, open, qt, Focus.SegNote{}, answer) == False{} : Bool}

law shared_focus_default_closed_folds_eligible:
  for d: Bool
  for c: Bool
  {Focus.shared_reply_clipped(Focus.shared_reply_folds(True{}, False{}, False{}, False{}, False{}, False{}, d, c), True{}, False{}, False{}) == Bool.or(d, c) : Bool}

# --- Shared-page round digest (src/web/focus.ts, src/web/share.ts) ---

law shared_digest_empty_round_hidden:
  {Focus.shared_digest_shown(False{}, False{}, 0n) == False{} : Bool}

law shared_digest_single_member_without_review_hidden:
  {Focus.shared_digest_shown(False{}, False{}, 1n) == False{} : Bool}

law shared_digest_two_plus_members_shown:
  for r: Bool
  for rn: Bool
  for extra: Nat
  {Focus.shared_digest_shown(r, rn, 1n+1n+extra) == True{} : Bool}

law shared_digest_review_always_shown:
  for rn: Bool
  for m: Nat
  {Focus.shared_digest_shown(True{}, rn, m) == True{} : Bool}

law shared_digest_review_note_always_shown:
  for r: Bool
  for m: Nat
  {Focus.shared_digest_shown(r, True{}, m) == True{} : Bool}

law shared_digest_never_shows_needs:
  for r: Bool
  for rn: Bool
  for m: Nat
  {Focus.shared_digest_part_shown(Focus.PartNeeds{}, r, rn, m) == False{} : Bool}

law shared_digest_never_shows_no_review_hint:
  for r: Bool
  for rn: Bool
  for m: Nat
  {Focus.shared_digest_part_shown(Focus.PartNoReviewHint{}, r, rn, m) == False{} : Bool}

law shared_digest_never_shows_audio_actions:
  for r: Bool
  for rn: Bool
  for m: Nat
  {Focus.shared_digest_part_shown(Focus.PartAudioActions{}, r, rn, m) == False{} : Bool}

law shared_digest_review_suppresses_note:
  for rn: Bool
  for m: Nat
  {Focus.shared_digest_part_shown(Focus.PartReviewNote{}, True{}, rn, m) == False{} : Bool}

law shared_digest_hidden_never_placed_before_review:
  for ew: Bool
  {Focus.shared_digest_before_review(False{}, ew) == False{} : Bool}

law shared_digest_no_trailing_review_appends_at_end:
  for s: Bool
  {Focus.shared_digest_before_review(s, False{}) == False{} : Bool}

law shared_digest_placed_before_trailing_review:
  {Focus.shared_digest_before_review(True{}, True{}) == True{} : Bool}

# --- Cloud agent login method ordering (src/server/providers.ts) ---

law cloud_login_both_browser_first:
  for f: Feat.LoginFlow
  for s: Feat.LoginFlow
  {Feat.login_order_first(Feat.login_method_order(True{}, True{}, True{}, f, s)) == Feat.LoginBrowser{} : Feat.LoginFlow}

law cloud_login_both_device_second:
  for f: Feat.LoginFlow
  for s: Feat.LoginFlow
  {Feat.login_order_second(Feat.login_method_order(True{}, True{}, True{}, f, s)) == Feat.LoginDevice{} : Feat.LoginFlow}

law cloud_login_only_device_preserves_order:
  for f: Feat.LoginFlow
  for s: Feat.LoginFlow
  {Feat.login_method_order(True{}, False{}, True{}, f, s) == Feat.LoginOrderPair{f, s} : Feat.LoginOrder}

law cloud_login_only_browser_preserves_order:
  for f: Feat.LoginFlow
  for s: Feat.LoginFlow
  {Feat.login_method_order(True{}, True{}, False{}, f, s) == Feat.LoginOrderPair{f, s} : Feat.LoginOrder}

law cloud_login_neither_preserves_order:
  for f: Feat.LoginFlow
  for s: Feat.LoginFlow
  {Feat.login_method_order(True{}, False{}, False{}, f, s) == Feat.LoginOrderPair{f, s} : Feat.LoginOrder}

law non_cloud_login_always_empty:
  for hb: Bool
  for hd: Bool
  for f: Feat.LoginFlow
  for s: Feat.LoginFlow
  {Feat.login_method_order(False{}, hb, hd, f, s) == Feat.LoginOrderPair{Feat.LoginNone{}, Feat.LoginNone{}} : Feat.LoginOrder}

# --- Remote app preview domain resolution, isolation & CSP guard (src/shared/previewDomain.ts) ---

law preview_domain_saved_wins_over_env:
  for env_valid: Bool
  {Sec.preview_domain_resolve(True{}, env_valid) == Sec.SavedDomain{} : Sec.PreviewDomainSource}

law preview_domain_invalid_saved_falls_back_to_env:
  {Sec.preview_domain_resolve(False{}, True{}) == Sec.EnvDomain{} : Sec.PreviewDomainSource}

law preview_domain_invalid_both_unset:
  {Sec.preview_domain_resolve(False{}, False{}) == Sec.UnsetDomain{} : Sec.PreviewDomainSource}

law remote_preview_local_always_allowed:
  for is_https: Bool
  for domain_valid: Bool
  for shares_site: Bool
  {Sec.remote_preview_gate(True{}, is_https, domain_valid, shares_site) == Sec.PreviewAllowLocal{} : Sec.RemotePreviewDecision}

law remote_preview_http_always_denied:
  for domain_valid: Bool
  for shares_site: Bool
  {Sec.remote_preview_gate(False{}, False{}, domain_valid, shares_site) == Sec.PreviewDenyNotHttps{} : Sec.RemotePreviewDecision}

law remote_preview_missing_domain_denied:
  for shares_site: Bool
  {Sec.remote_preview_gate(False{}, True{}, False{}, shares_site) == Sec.PreviewDenyMissingDomain{} : Sec.RemotePreviewDecision}

law remote_preview_same_site_always_denied:
  {Sec.remote_preview_gate(False{}, True{}, True{}, True{}) == Sec.PreviewDenySameSite{} : Sec.RemotePreviewDecision}

law remote_preview_valid_https_distinct_allowed:
  {Sec.remote_preview_gate(False{}, True{}, True{}, False{}) == Sec.PreviewAllowRemote{} : Sec.RemotePreviewDecision}

law preview_domain_save_rejects_invalid_syntax:
  for is_localhost: Bool
  for parent_is_local: Bool
  for shares_site: Bool
  {Sec.preview_domain_save_allowed(False{}, is_localhost, parent_is_local, shares_site) == False{} : Bool}

law preview_domain_save_rejects_localhost:
  for syntax_valid: Bool
  for parent_is_local: Bool
  for shares_site: Bool
  {Sec.preview_domain_save_allowed(syntax_valid, True{}, parent_is_local, shares_site) == False{} : Bool}

law preview_domain_save_rejects_same_site_remote:
  for syntax_valid: Bool
  for is_localhost: Bool
  {Sec.preview_domain_save_allowed(syntax_valid, is_localhost, False{}, True{}) == False{} : Bool}

law preview_domain_save_allows_valid_distinct:
  for parent_is_local: Bool
  {Sec.preview_domain_save_allowed(True{}, False{}, parent_is_local, False{}) == True{} : Bool}

law csp_preview_domain_rejects_invalid_syntax:
  for is_localhost: Bool
  {Sec.csp_includes_preview_domain(False{}, is_localhost) == False{} : Bool}

law csp_preview_domain_rejects_localhost:
  for syntax_valid: Bool
  {Sec.csp_includes_preview_domain(syntax_valid, True{}) == False{} : Bool}

law csp_preview_domain_allows_valid:
  {Sec.csp_includes_preview_domain(True{}, False{}) == True{} : Bool}

# --- Built-in Tailscale-only preview HTTPS listener & CSP port suffix (src/server/previewTls.ts) ---

law preview_tls_bind_rejects_non_tailscale_ip:
  for port_ok: Bool
  {Sec.preview_tls_bind_allowed(False{}, port_ok) == False{} : Bool}

law preview_tls_bind_rejects_invalid_port:
  for ip_ok: Bool
  {Sec.preview_tls_bind_allowed(ip_ok, False{}) == False{} : Bool}

law preview_tls_bind_allows_tailscale_unprivileged:
  {Sec.preview_tls_bind_allowed(True{}, True{}) == True{} : Bool}

law preview_tls_request_denies_localhost:
  for remote_ok: Bool
  for probe_ok: Bool
  for host_ok: Bool
  {Sec.preview_tls_request_allowed(remote_ok, True{}, probe_ok, host_ok) == False{} : Bool}

law preview_tls_request_denies_api_and_non_preview:
  for localhost: Bool
  for host_ok: Bool
  {Sec.preview_tls_request_allowed(False{}, localhost, False{}, host_ok) == False{} : Bool}

law preview_tls_request_denies_probe_host_mismatch:
  for localhost: Bool
  for probe_ok: Bool
  {Sec.preview_tls_request_allowed(False{}, localhost, probe_ok, False{}) == False{} : Bool}

law preview_tls_request_allows_remote_preview_host:
  for probe_ok: Bool
  for host_ok: Bool
  {Sec.preview_tls_request_allowed(True{}, False{}, probe_ok, host_ok) == True{} : Bool}

law preview_tls_request_allows_matching_probe:
  for remote_ok: Bool
  {Sec.preview_tls_request_allowed(remote_ok, False{}, True{}, True{}) == True{} : Bool}

law csp_preview_port_suffix_never_on_invalid_domain:
  for is_localhost: Bool
  for port_ok: Bool
  for is_443: Bool
  {Sec.csp_preview_port_suffix(False{}, is_localhost, port_ok, is_443) == False{} : Bool}

law csp_preview_port_suffix_never_on_default_443:
  for syntax_valid: Bool
  for is_localhost: Bool
  for port_ok: Bool
  {Sec.csp_preview_port_suffix(syntax_valid, is_localhost, port_ok, True{}) == False{} : Bool}

law csp_preview_port_suffix_allows_valid_custom_port:
  {Sec.csp_preview_port_suffix(True{}, False{}, True{}, False{}) == True{} : Bool}

# --- Universal Workspace Operations (Action Guard & Inbound Channels) --------

law guard_tier_never_weakens:
  for base: WorkOps.GuardTier
  for rule: WorkOps.GuardTier
  {WorkOps.tier_gte(WorkOps.tighten_tier(base, rule), base) == True{} : Bool}

law guard_send_blocks_allow_rules:
  for base_allow_ok: Bool
  {WorkOps.allow_rule_may_bypass(True{}, base_allow_ok) == False{} : Bool}

law guard_send_blocks_approve_for_me:
  for base_auto_ok: Bool
  {WorkOps.approve_for_me_may_auto(True{}, base_auto_ok) == False{} : Bool}

law guard_send_never_runs_gateway_tool_automatically:
  for base_tier: WorkOps.GuardTier
  for perm: WorkOps.GwPerm
  for can_ask: Bool
  for unattended: Bool
  {WorkOps.is_gw_run(WorkOps.gateway_guarded_decision(base_tier, True{}, WorkOps.GuardSend{}, perm, can_ask, unattended)) == False{} : Bool}

law channel_ingest_denies_disabled:
  for hash_ok: Bool
  for rate_ok: Bool
  {WorkOps.channel_ingest_allowed(False{}, hash_ok, rate_ok) == False{} : Bool}

law channel_ingest_denies_bad_token:
  for enabled: Bool
  for rate_ok: Bool
  {WorkOps.channel_ingest_allowed(enabled, False{}, rate_ok) == False{} : Bool}

law channel_ingest_denies_rate_limited:
  for enabled: Bool
  for hash_ok: Bool
  {WorkOps.channel_ingest_allowed(enabled, hash_ok, False{}) == False{} : Bool}

law channel_event_filter_blocks_unmatched:
  {WorkOps.channel_event_accepted(True{}, False{}) == False{} : Bool}

law isolated_ingress_denies_non_post:
  for p: Bool
  for j: Bool
  for b: Bool
  for a: Bool
  {WorkOps.isolated_ingress_allowed(False{}, p, j, b, a) == False{} : Bool}

law isolated_ingress_denies_non_ingest_path:
  for m: Bool
  for j: Bool
  for b: Bool
  for a: Bool
  {WorkOps.isolated_ingress_allowed(m, False{}, j, b, a) == False{} : Bool}

law isolated_ingress_denies_non_json:
  for m: Bool
  for p: Bool
  for b: Bool
  for a: Bool
  {WorkOps.isolated_ingress_allowed(m, p, False{}, b, a) == False{} : Bool}

law isolated_ingress_denies_oversized_body:
  for m: Bool
  for p: Bool
  for j: Bool
  for a: Bool
  {WorkOps.isolated_ingress_allowed(m, p, j, False{}, a) == False{} : Bool}

law isolated_ingress_denies_unauthenticated:
  for m: Bool
  for p: Bool
  for j: Bool
  for b: Bool
  {WorkOps.isolated_ingress_allowed(m, p, j, b, False{}) == False{} : Bool}

law channel_auth_denies_disabled:
  for b: Bool
  for hc: Bool
  for hv: Bool
  {WorkOps.channel_auth_accepted(False{}, b, hc, hv) == False{} : Bool}

law channel_auth_denies_unconfigured_hmac_without_bearer:
  for e: Bool
  for hv: Bool
  {WorkOps.channel_auth_accepted(e, False{}, False{}, hv) == False{} : Bool}

law channel_auth_denies_invalid_credentials:
  for e: Bool
  for hc: Bool
  {WorkOps.channel_auth_accepted(e, False{}, hc, False{}) == False{} : Bool}

# --- AI collaboration coaching & mindset progression (bend/coaching.bend) ---

law coaching_off_hides_home_card:
  for r: Bool
  for done: Bool
  for d: Bool
  {Coach.coaching_home_card_visible(False{}, r, done, d) == False{} : Bool}

law coaching_all_done_hides_home_card:
  for e: Bool
  for r: Bool
  for d: Bool
  {Coach.coaching_home_card_visible(e, r, True{}, d) == False{} : Bool}

law coaching_no_member_hides_home_card:
  for e: Bool
  for done: Bool
  for d: Bool
  {Coach.coaching_home_card_visible(e, False{}, done, d) == False{} : Bool}

law coaching_dismissed_hides_home_card:
  for e: Bool
  for r: Bool
  for done: Bool
  {Coach.coaching_home_card_visible(e, r, done, True{}) == False{} : Bool}

law coaching_off_hides_new_chat_playbooks:
  for sl: Bool
  for done: Bool
  for hq: Bool
  for ip: Bool
  {Coach.coaching_new_chat_playbooks_visible(False{}, sl, done, hq, ip) == False{} : Bool}

law coaching_unloaded_hides_new_chat_playbooks:
  for e: Bool
  for done: Bool
  for hq: Bool
  for ip: Bool
  {Coach.coaching_new_chat_playbooks_visible(e, False{}, done, hq, ip) == False{} : Bool}

law coaching_all_done_hides_new_chat_playbooks:
  for e: Bool
  for sl: Bool
  for hq: Bool
  for ip: Bool
  {Coach.coaching_new_chat_playbooks_visible(e, sl, True{}, hq, ip) == False{} : Bool}

law coaching_all_four_stages_hide_new_chat_playbooks:
  for e: Bool
  for sl: Bool
  for hq: Bool
  for ip: Bool
  {Coach.coaching_new_chat_playbooks_visible(e, sl, Coach.all_stages_done(True{}, True{}, True{}, True{}), hq, ip) == False{} : Bool}

law coaching_question_hides_new_chat_playbooks:
  for e: Bool
  for sl: Bool
  for done: Bool
  for ip: Bool
  {Coach.coaching_new_chat_playbooks_visible(e, sl, done, True{}, ip) == False{} : Bool}

law coaching_project_hides_new_chat_playbooks:
  for e: Bool
  for sl: Bool
  for done: Bool
  for hq: Bool
  {Coach.coaching_new_chat_playbooks_visible(e, sl, done, hq, True{}) == False{} : Bool}

law coaching_new_chat_playbooks_visible_when_incomplete_and_ready:
  {Coach.coaching_new_chat_playbooks_visible(True{}, True{}, False{}, False{}, False{}) == True{} : Bool}

law coaching_next_stage_none_when_all_done:
  {Coach.next_stage(True{}, True{}, True{}, True{}) == Coach.StageNone{} : Coach.StageId}

law coaching_off_suppresses_nudge:
  for run: Bool
  for need: Bool
  for ef: Bool
  for df: Bool
  for et: Bool
  for dt: Bool
  for ep: Bool
  for dp: Bool
  for em: Bool
  for dm: Bool
  for ea: Bool
  for da: Bool
  for eb: Bool
  for db: Bool
  {Coach.select_coaching_nudge(False{}, run, need, ef, df, et, dt, ep, dp, em, dm, ea, da, eb, db) == Coach.NudgeNone{} : Coach.NudgeKind}

law coaching_running_suppresses_nudge:
  for en: Bool
  for need: Bool
  for ef: Bool
  for df: Bool
  for et: Bool
  for dt: Bool
  for ep: Bool
  for dp: Bool
  for em: Bool
  for dm: Bool
  for ea: Bool
  for da: Bool
  for eb: Bool
  for db: Bool
  {Coach.select_coaching_nudge(en, True{}, need, ef, df, et, dt, ep, dp, em, dm, ea, da, eb, db) == Coach.NudgeNone{} : Coach.NudgeKind}

law coaching_pending_need_suppresses_nudge:
  for en: Bool
  for run: Bool
  for ef: Bool
  for df: Bool
  for et: Bool
  for dt: Bool
  for ep: Bool
  for dp: Bool
  for em: Bool
  for dm: Bool
  for ea: Bool
  for da: Bool
  for eb: Bool
  for db: Bool
  {Coach.select_coaching_nudge(en, run, True{}, ef, df, et, dt, ep, dp, em, dm, ea, da, eb, db) == Coach.NudgeNone{} : Coach.NudgeKind}

law coaching_try_folder_priority:
  for et: Bool
  for dt: Bool
  for ep: Bool
  for dp: Bool
  for em: Bool
  for dm: Bool
  for ea: Bool
  for da: Bool
  for eb: Bool
  for db: Bool
  {Coach.select_coaching_nudge(True{}, False{}, False{}, True{}, False{}, et, dt, ep, dp, em, dm, ea, da, eb, db) == Coach.NudgeTryFolder{} : Coach.NudgeKind}

law coaching_brief_coach_off_when_disabled:
  for ac: Bool
  for sc: Bool
  for un: Bool
  for nc: Bool
  for pr: ChatClarify.ClarifyRounds
  {Coach.brief_coach_active(False{}, ac, sc, un, nc, pr) == False{} : Bool}

law coaching_brief_coach_off_on_schedule:
  for cm: Bool
  for ac: Bool
  for un: Bool
  for nc: Bool
  for pr: ChatClarify.ClarifyRounds
  {Coach.brief_coach_active(cm, ac, True{}, un, nc, pr) == False{} : Bool}

law coaching_brief_coach_off_when_unattended:
  for cm: Bool
  for ac: Bool
  for sc: Bool
  for nc: Bool
  for pr: ChatClarify.ClarifyRounds
  {Coach.brief_coach_active(cm, ac, sc, True{}, nc, pr) == False{} : Bool}

law coaching_brief_coach_off_when_skipped:
  for cm: Bool
  for ac: Bool
  for sc: Bool
  for un: Bool
  for pr: ChatClarify.ClarifyRounds
  {Coach.brief_coach_active(cm, ac, sc, un, True{}, pr) == False{} : Bool}

law coaching_brief_coach_off_at_cap:
  for cm: Bool
  for ac: Bool
  for sc: Bool
  for un: Bool
  for nc: Bool
  {Coach.brief_coach_active(cm, ac, sc, un, nc, ChatClarify.Rounds2Plus{}) == False{} : Bool}

law coaching_focus_tip_off_on_share:
  for en: Bool
  for run: Bool
  for need: Bool
  for n: Coach.NudgeKind
  {Coach.focus_coaching_tip_visible(en, run, need, True{}, n) == False{} : Bool}

law coaching_focus_tip_off_when_pending_need:
  for en: Bool
  for run: Bool
  for sh: Bool
  for n: Coach.NudgeKind
  {Coach.focus_coaching_tip_visible(en, run, True{}, sh, n) == False{} : Bool}

law coaching_focus_tip_off_when_running:
  for en: Bool
  for need: Bool
  for sh: Bool
  for n: Coach.NudgeKind
  {Coach.focus_coaching_tip_visible(en, True{}, need, sh, n) == False{} : Bool}

law coaching_focus_tip_off_when_no_nudge:
  for en: Bool
  for run: Bool
  for need: Bool
  for sh: Bool
  {Coach.focus_coaching_tip_visible(en, run, need, sh, Coach.NudgeNone{}) == False{} : Bool}

law spotlight_off_when_coaching_disabled:
  for fr: Bool
  for pl: Bool
  for rm: Bool
  for mc: Bool
  for d: Bool
  for mo: Bool
  for r: Coach.SpotlightRoute
  {Coach.first_run_spotlight_step(False{}, fr, pl, rm, mc, d, mo, r) == Coach.SpotlightNone{} : Coach.SpotlightStep}

law spotlight_off_after_first_chat:
  for cm: Bool
  for pl: Bool
  for rm: Bool
  for mc: Bool
  for d: Bool
  for mo: Bool
  for r: Coach.SpotlightRoute
  {Coach.first_run_spotlight_step(cm, False{}, pl, rm, mc, d, mo, r) == Coach.SpotlightNone{} : Coach.SpotlightStep}

law spotlight_off_when_dismissed:
  for cm: Bool
  for fr: Bool
  for pl: Bool
  for rm: Bool
  for mc: Bool
  for mo: Bool
  for r: Coach.SpotlightRoute
  {Coach.first_run_spotlight_step(cm, fr, pl, rm, mc, True{}, mo, r) == Coach.SpotlightNone{} : Coach.SpotlightStep}

law spotlight_off_when_modal_open:
  for cm: Bool
  for fr: Bool
  for pl: Bool
  for rm: Bool
  for mc: Bool
  for d: Bool
  for r: Coach.SpotlightRoute
  {Coach.first_run_spotlight_step(cm, fr, pl, rm, mc, d, True{}, r) == Coach.SpotlightNone{} : Coach.SpotlightStep}

law spotlight_home_requires_member_first:
  for mc: Bool
  {Coach.first_run_spotlight_step(True{}, True{}, True{}, False{}, mc, False{}, False{}, Coach.RouteHome{}) == Coach.SpotlightHomeAddMember{} : Coach.SpotlightStep}

law spotlight_settings_connect_when_no_member:
  for mc: Bool
  {Coach.first_run_spotlight_step(True{}, True{}, True{}, False{}, mc, False{}, False{}, Coach.RouteSettings{}) == Coach.SpotlightSettingsConnect{} : Coach.SpotlightStep}

law spotlight_settings_stays_on_connect_until_confirmed:
  {Coach.first_run_spotlight_step(True{}, True{}, True{}, True{}, False{}, False{}, False{}, Coach.RouteSettings{}) == Coach.SpotlightSettingsConnect{} : Coach.SpotlightStep}

law spotlight_new_chat_guides_ask_when_ready:
  for mc: Bool
  {Coach.first_run_spotlight_step(True{}, True{}, True{}, True{}, mc, False{}, False{}, Coach.RouteNew{}) == Coach.SpotlightNewChatAsk{} : Coach.SpotlightStep}

law spotlight_off_before_providers_loaded:
  for cm: Bool
  for fr: Bool
  for rm: Bool
  for mc: Bool
  for d: Bool
  for mo: Bool
  for r: Coach.SpotlightRoute
  {Coach.first_run_spotlight_step(cm, fr, False{}, rm, mc, d, mo, r) == Coach.SpotlightNone{} : Coach.SpotlightStep}

law spotlight_settings_start_chat_when_ready:
  {Coach.first_run_spotlight_step(True{}, True{}, True{}, True{}, True{}, False{}, False{}, Coach.RouteSettings{}) == Coach.SpotlightSettingsStartChat{} : Coach.SpotlightStep}

law spotlight_home_start_chat_when_ready:
  for mc: Bool
  {Coach.first_run_spotlight_step(True{}, True{}, True{}, True{}, mc, False{}, False{}, Coach.RouteHome{}) == Coach.SpotlightHomeStartChat{} : Coach.SpotlightStep}

law coaching_next_stage_delegate_when_incomplete:
  for o: Bool
  for t: Bool
  for c: Bool
  {Coach.next_stage(False{}, o, t, c) == Coach.StageDelegate{} : Coach.StageId}

law coaching_next_stage_orchestrate_when_incomplete:
  for t: Bool
  for c: Bool
  {Coach.next_stage(True{}, False{}, t, c) == Coach.StageOrchestrate{} : Coach.StageId}

law coaching_next_stage_trust_when_incomplete:
  for c: Bool
  {Coach.next_stage(True{}, True{}, False{}, c) == Coach.StageTrust{} : Coach.StageId}

law coaching_next_stage_compound_when_incomplete:
  {Coach.next_stage(True{}, True{}, True{}, False{}) == Coach.StageCompound{} : Coach.StageId}

law coaching_brief_coach_off_when_clarify_disallowed:
  for cm: Bool
  for sc: Bool
  for un: Bool
  for nc: Bool
  for pr: ChatClarify.ClarifyRounds
  {Coach.brief_coach_active(cm, False{}, sc, un, nc, pr) == False{} : Bool}

law coaching_focus_tip_off_when_disabled:
  for run: Bool
  for need: Bool
  for sh: Bool
  for n: Coach.NudgeKind
  {Coach.focus_coaching_tip_visible(False{}, run, need, sh, n) == False{} : Bool}

law coaching_try_team_review_priority:
  for ep: Bool
  for dp: Bool
  for em: Bool
  for dm: Bool
  for ea: Bool
  for da: Bool
  for eb: Bool
  for db: Bool
  {Coach.select_coaching_nudge(True{}, False{}, False{}, False{}, False{}, True{}, False{}, ep, dp, em, dm, ea, da, eb, db) == Coach.NudgeTryTeamReview{} : Coach.NudgeKind}

law coaching_split_project_priority:
  for em: Bool
  for dm: Bool
  for ea: Bool
  for da: Bool
  for eb: Bool
  for db: Bool
  {Coach.select_coaching_nudge(True{}, False{}, False{}, False{}, False{}, False{}, False{}, True{}, False{}, em, dm, ea, da, eb, db) == Coach.NudgeSplitProject{} : Coach.NudgeKind}

law coaching_save_memory_priority:
  for ea: Bool
  for da: Bool
  for eb: Bool
  for db: Bool
  {Coach.select_coaching_nudge(True{}, False{}, False{}, False{}, False{}, False{}, False{}, False{}, False{}, True{}, False{}, ea, da, eb, db) == Coach.NudgeSaveMemory{} : Coach.NudgeKind}

law coaching_automate_priority:
  for eb: Bool
  for db: Bool
  {Coach.select_coaching_nudge(True{}, False{}, False{}, False{}, False{}, False{}, False{}, False{}, False{}, False{}, False{}, True{}, False{}, eb, db) == Coach.NudgeAutomateRepeat{} : Coach.NudgeKind}

law coaching_branch_priority:
  {Coach.select_coaching_nudge(True{}, False{}, False{}, False{}, False{}, False{}, False{}, False{}, False{}, False{}, False{}, False{}, False{}, True{}, False{}) == Coach.NudgeTryBranch{} : Coach.NudgeKind}

law coaching_dismissed_folder_never_returned:
  for en: Bool
  for run: Bool
  for need: Bool
  for ef: Bool
  for dt: Bool
  for et: Bool
  for dp: Bool
  for ep: Bool
  for dm: Bool
  for em: Bool
  for da: Bool
  for ea: Bool
  for db: Bool
  for eb: Bool
  {Coach.is_nudge_folder(Coach.select_coaching_nudge(en, run, need, ef, True{}, et, dt, ep, dp, em, dm, ea, da, eb, db)) == False{} : Bool}

law coaching_dismissed_team_review_never_returned:
  for en: Bool
  for run: Bool
  for need: Bool
  for df: Bool
  for ef: Bool
  for et: Bool
  for dp: Bool
  for ep: Bool
  for dm: Bool
  for em: Bool
  for da: Bool
  for ea: Bool
  for db: Bool
  for eb: Bool
  {Coach.is_nudge_team_review(Coach.select_coaching_nudge(en, run, need, ef, df, et, True{}, ep, dp, em, dm, ea, da, eb, db)) == False{} : Bool}

law coaching_dismissed_project_never_returned:
  for en: Bool
  for run: Bool
  for need: Bool
  for df: Bool
  for ef: Bool
  for dt: Bool
  for et: Bool
  for ep: Bool
  for dm: Bool
  for em: Bool
  for da: Bool
  for ea: Bool
  for db: Bool
  for eb: Bool
  {Coach.is_nudge_project(Coach.select_coaching_nudge(en, run, need, ef, df, et, dt, ep, True{}, em, dm, ea, da, eb, db)) == False{} : Bool}

law coaching_dismissed_memory_never_returned:
  for en: Bool
  for run: Bool
  for need: Bool
  for df: Bool
  for ef: Bool
  for dt: Bool
  for et: Bool
  for dp: Bool
  for ep: Bool
  for em: Bool
  for da: Bool
  for ea: Bool
  for db: Bool
  for eb: Bool
  {Coach.is_nudge_memory(Coach.select_coaching_nudge(en, run, need, ef, df, et, dt, ep, dp, em, True{}, ea, da, eb, db)) == False{} : Bool}

law coaching_dismissed_automate_never_returned:
  for en: Bool
  for run: Bool
  for need: Bool
  for df: Bool
  for ef: Bool
  for dt: Bool
  for et: Bool
  for dp: Bool
  for ep: Bool
  for dm: Bool
  for em: Bool
  for ea: Bool
  for db: Bool
  for eb: Bool
  {Coach.is_nudge_automate(Coach.select_coaching_nudge(en, run, need, ef, df, et, dt, ep, dp, em, dm, ea, True{}, eb, db)) == False{} : Bool}

law coaching_dismissed_branch_never_returned:
  for en: Bool
  for run: Bool
  for need: Bool
  for df: Bool
  for ef: Bool
  for dt: Bool
  for et: Bool
  for dp: Bool
  for ep: Bool
  for dm: Bool
  for em: Bool
  for da: Bool
  for ea: Bool
  for eb: Bool
  {Coach.is_nudge_branch(Coach.select_coaching_nudge(en, run, need, ef, df, et, dt, ep, dp, em, dm, ea, da, eb, True{})) == False{} : Bool}

law coaching_handoff_draft_refused_for_non_action:
  for t: Coach.HandoffTarget
  {Coach.coaching_handoff_draft_allowed(Coach.HandoffKindOther{}, t) == False{} : Bool}

law coaching_handoff_draft_refused_for_modal_or_other:
  for k: Coach.HandoffRouteKind
  {Coach.coaching_handoff_draft_allowed(k, Coach.HandoffTargetOther{}) == False{} : Bool}

law coaching_handoff_project_name_only_on_new_project:
  for k: Coach.HandoffRouteKind
  {Coach.coaching_handoff_project_name_allowed(k, Coach.HandoffTargetNew{}) == False{} : Bool}

law coaching_split_project_requires_coherence:
  for tm: Bool
  for ip: Bool
  {Coach.split_project_eligible(tm, ip, False{}) == False{} : Bool}

law coaching_split_project_excluded_in_project:
  for tm: Bool
  for c: Bool
  {Coach.split_project_eligible(tm, True{}, c) == False{} : Bool}

law coaching_split_project_requires_min_turns:
  for ip: Bool
  for c: Bool
  {Coach.split_project_eligible(False{}, ip, c) == False{} : Bool}

# --- Ask the Lead Member feature guide completeness (bend/features.bend) ----

law workspace_ask_guide_requires_all_cards:
  for a: Bool
  for l: Bool
  for act: Bool
  for sec: Bool
  for r: Bool
  {Feat.workspace_ask_guide_complete(False{}, a, l, act, sec, r) == False{} : Bool}

law workspace_ask_guide_requires_all_apps:
  for c: Bool
  for l: Bool
  for act: Bool
  for sec: Bool
  for r: Bool
  {Feat.workspace_ask_guide_complete(c, False{}, l, act, sec, r) == False{} : Bool}

law workspace_ask_guide_requires_all_library:
  for c: Bool
  for a: Bool
  for act: Bool
  for sec: Bool
  for r: Bool
  {Feat.workspace_ask_guide_complete(c, a, False{}, act, sec, r) == False{} : Bool}

law workspace_ask_guide_requires_all_actions:
  for c: Bool
  for a: Bool
  for l: Bool
  for sec: Bool
  for r: Bool
  {Feat.workspace_ask_guide_complete(c, a, l, False{}, sec, r) == False{} : Bool}

law workspace_ask_guide_requires_all_project_sections:
  for c: Bool
  for a: Bool
  for l: Bool
  for act: Bool
  for r: Bool
  {Feat.workspace_ask_guide_complete(c, a, l, act, False{}, r) == False{} : Bool}

law workspace_ask_guide_rejects_invalid_refs:
  for c: Bool
  for a: Bool
  for l: Bool
  for act: Bool
  for sec: Bool
  {Feat.workspace_ask_guide_complete(c, a, l, act, sec, False{}) == False{} : Bool}

law workspace_ask_guide_accepts_complete_valid:
  {Feat.workspace_ask_guide_complete(True{}, True{}, True{}, True{}, True{}, True{}) == True{} : Bool}

# --- Unborn nested git repository staging recovery (`src/server/workspace.ts`) ---

law unborn_repo_preskip_rejects_non_dir_dotgit:
  for head_sym: Bool
  for ref_safe: Bool
  for loose: Bool
  for packed: Bool
  for reftable: Bool
  for commondir: Bool
  {Sec.unborn_repo_preskip_allowed(False{}, head_sym, ref_safe, loose, packed, reftable, commondir) == False{} : Bool}

law unborn_repo_preskip_rejects_detached_or_unreadable_head:
  for is_dir: Bool
  for ref_safe: Bool
  for loose: Bool
  for packed: Bool
  for reftable: Bool
  for commondir: Bool
  {Sec.unborn_repo_preskip_allowed(is_dir, False{}, ref_safe, loose, packed, reftable, commondir) == False{} : Bool}

law unborn_repo_preskip_rejects_unsafe_ref_path:
  for is_dir: Bool
  for head_sym: Bool
  for loose: Bool
  for packed: Bool
  for reftable: Bool
  for commondir: Bool
  {Sec.unborn_repo_preskip_allowed(is_dir, head_sym, False{}, loose, packed, reftable, commondir) == False{} : Bool}

law unborn_repo_preskip_never_skips_loose_ref:
  for is_dir: Bool
  for head_sym: Bool
  for ref_safe: Bool
  for packed: Bool
  for reftable: Bool
  for commondir: Bool
  {Sec.unborn_repo_preskip_allowed(is_dir, head_sym, ref_safe, True{}, packed, reftable, commondir) == False{} : Bool}

law unborn_repo_preskip_never_skips_packed_refs:
  for is_dir: Bool
  for head_sym: Bool
  for ref_safe: Bool
  for loose: Bool
  for reftable: Bool
  for commondir: Bool
  {Sec.unborn_repo_preskip_allowed(is_dir, head_sym, ref_safe, loose, True{}, reftable, commondir) == False{} : Bool}

law unborn_repo_preskip_never_skips_reftable:
  for is_dir: Bool
  for head_sym: Bool
  for ref_safe: Bool
  for loose: Bool
  for packed: Bool
  for commondir: Bool
  {Sec.unborn_repo_preskip_allowed(is_dir, head_sym, ref_safe, loose, packed, True{}, commondir) == False{} : Bool}

law unborn_repo_preskip_never_skips_commondir:
  for is_dir: Bool
  for head_sym: Bool
  for ref_safe: Bool
  for loose: Bool
  for packed: Bool
  for reftable: Bool
  {Sec.unborn_repo_preskip_allowed(is_dir, head_sym, ref_safe, loose, packed, reftable, True{}) == False{} : Bool}

law unborn_repo_preskip_allows_clear_unborn:
  {Sec.unborn_repo_preskip_allowed(True{}, True{}, True{}, False{}, False{}, False{}, False{}) == True{} : Bool}

law unborn_stage_retry_stops_on_success:
  for below: Bool
  for reported: Bool
  for found: Bool
  {Sec.unborn_stage_retry_allowed(True{}, below, reported, found) == False{} : Bool}

law unborn_stage_retry_stops_at_cap:
  for ok: Bool
  for reported: Bool
  for found: Bool
  {Sec.unborn_stage_retry_allowed(ok, False{}, reported, found) == False{} : Bool}

law unborn_stage_retry_requires_reported_unborn:
  for ok: Bool
  for below: Bool
  for found: Bool
  {Sec.unborn_stage_retry_allowed(ok, below, False{}, found) == False{} : Bool}

law unborn_stage_retry_requires_new_progress:
  for ok: Bool
  for below: Bool
  for reported: Bool
  {Sec.unborn_stage_retry_allowed(ok, below, reported, False{}) == False{} : Bool}

law unborn_stage_retry_allows_bounded_progress:
  {Sec.unborn_stage_retry_allowed(False{}, True{}, True{}, True{}) == True{} : Bool}

# --- Discovery chat default permission & project-share guard (src/shared/projectDiscovery.ts) ---

law discovery_permission_defaults_to_auto:
  {Proj.discovery_permission_level(Proj.ProjectPermUnset{}, False{}) == Perm.LevelAuto{} : Perm.PermissionLevel}

law discovery_permission_auto_project_uses_auto:
  {Proj.discovery_permission_level(Proj.ProjectPermSet{Perm.LevelAuto{}}, False{}) == Perm.LevelAuto{} : Perm.PermissionLevel}

law discovery_permission_full_project_capped_at_auto:
  {Proj.discovery_permission_level(Proj.ProjectPermSet{Perm.LevelFull{}}, False{}) == Perm.LevelAuto{} : Perm.PermissionLevel}

law discovery_permission_edit_refused_is_read_only:
  for pp: Proj.ProjectPermChoice
  {Proj.discovery_permission_level(pp, True{}) == Perm.LevelReadOnly{} : Perm.PermissionLevel}

law discovery_permission_never_full:
  for pp: Proj.ProjectPermChoice
  for er: Bool
  {Proj.perm_level_le(Proj.discovery_permission_level(pp, er), Perm.LevelAuto{}) == True{} : Bool}

law discovery_permission_never_exceeds_project:
  for lvl: Perm.PermissionLevel
  for er: Bool
  {Proj.perm_level_le(Proj.discovery_permission_level(Proj.ProjectPermSet{lvl}, er), lvl) == True{} : Bool}

law discovery_chat_never_shares_work:
  for has_folder: Bool
  for p: Perm.Permission
  {Proj.project_chat_shares_work(True{}, has_folder, p) == False{} : Bool}

law project_chat_read_only_never_shares_work:
  for is_disc: Bool
  for has_folder: Bool
  {Proj.project_chat_shares_work(is_disc, has_folder, Perm.ReadOnly{}) == False{} : Bool}

law project_chat_without_folder_never_shares_work:
  for is_disc: Bool
  for p: Perm.Permission
  {Proj.project_chat_shares_work(is_disc, False{}, p) == False{} : Bool}

law project_exec_writable_chat_shares_work:
  {Proj.project_chat_shares_work(False{}, True{}, Perm.Edit{}) == True{} : Bool}

law discovery_chat_always_isolated:
  for is_sugg: Bool
  for has_folder: Bool
  {Proj.chat_requires_own_worktree(is_sugg, has_folder, True{}) == True{} : Bool}

law project_folder_chat_always_isolated:
  for is_sugg: Bool
  for is_disc: Bool
  {Proj.chat_requires_own_worktree(is_sugg, True{}, is_disc) == True{} : Bool}

law discovery_chat_never_applies_work:
  for is_team: Bool
  for has_folder: Bool
  {Proj.chat_allows_apply_work(True{}, is_team, has_folder) == False{} : Bool}

law project_team_worktree_never_applies_work:
  for is_disc: Bool
  {Proj.chat_allows_apply_work(is_disc, True{}, True{}) == False{} : Bool}

# --- Settings immediate auto-save (Lead member & Runtime limits) -------------

law settings_autosave_no_manual_save_button:
  for card: AutoSave.SettingsCardKind
  {AutoSave.shows_manual_save_button(card) == False{} : Bool}

law settings_autosave_inputs_never_disabled:
  for phase: AutoSave.AutoSavePhase
  {AutoSave.disables_inputs_while_saving(phase) == False{} : Bool}

law settings_autosave_valid_edit_from_idle_dispatches:
  {AutoSave.auto_save_step(AutoSave.PhaseIdle{}, AutoSave.EvEdit{True{}, True{}}) == AutoSave.Step{AutoSave.PhaseSaving{}, True{}, False{}, True{}, False{}, False{}} : AutoSave.AutoSaveStep}

law settings_autosave_valid_edit_from_failed_recovers:
  {AutoSave.auto_save_step(AutoSave.PhaseFailed{}, AutoSave.EvEdit{True{}, True{}}) == AutoSave.Step{AutoSave.PhaseSaving{}, True{}, False{}, True{}, False{}, False{}} : AutoSave.AutoSaveStep}

law settings_autosave_single_flight_from_saving:
  for valid: Bool
  for changed: Bool
  {AutoSave.step_dispatch(AutoSave.auto_save_step(AutoSave.PhaseSaving{}, AutoSave.EvEdit{valid, changed})) == False{} : Bool}

law settings_autosave_single_flight_from_dirty:
  for valid: Bool
  for changed: Bool
  {AutoSave.step_dispatch(AutoSave.auto_save_step(AutoSave.PhaseSavingDirty{}, AutoSave.EvEdit{valid, changed})) == False{} : Bool}

law settings_autosave_invalid_edit_never_dispatches:
  for phase: AutoSave.AutoSavePhase
  for changed: Bool
  {AutoSave.step_dispatch(AutoSave.auto_save_step(phase, AutoSave.EvEdit{False{}, changed})) == False{} : Bool}

law settings_autosave_unchanged_edit_never_dispatches:
  for phase: AutoSave.AutoSavePhase
  for valid: Bool
  {AutoSave.step_dispatch(AutoSave.auto_save_step(phase, AutoSave.EvEdit{valid, False{}})) == False{} : Bool}

law settings_autosave_ok_drains_valid_pending_from_saving:
  {AutoSave.auto_save_step(AutoSave.PhaseSaving{}, AutoSave.EvResponseOk{True{}, True{}}) == AutoSave.Step{AutoSave.PhaseSaving{}, True{}, False{}, True{}, False{}, False{}} : AutoSave.AutoSaveStep}

law settings_autosave_ok_drains_valid_pending_from_dirty:
  {AutoSave.auto_save_step(AutoSave.PhaseSavingDirty{}, AutoSave.EvResponseOk{True{}, True{}}) == AutoSave.Step{AutoSave.PhaseSaving{}, True{}, False{}, True{}, False{}, False{}} : AutoSave.AutoSaveStep}

law settings_autosave_ok_never_clobbers_invalid_draft_from_saving:
  {AutoSave.auto_save_step(AutoSave.PhaseSaving{}, AutoSave.EvResponseOk{True{}, False{}}) == AutoSave.Step{AutoSave.PhaseIdle{}, False{}, False{}, True{}, False{}, False{}} : AutoSave.AutoSaveStep}

law settings_autosave_ok_never_clobbers_invalid_draft_from_dirty:
  {AutoSave.auto_save_step(AutoSave.PhaseSavingDirty{}, AutoSave.EvResponseOk{True{}, False{}}) == AutoSave.Step{AutoSave.PhaseIdle{}, False{}, False{}, True{}, False{}, False{}} : AutoSave.AutoSaveStep}

law settings_autosave_ok_settles_and_shows_saved:
  for valid: Bool
  {AutoSave.auto_save_step(AutoSave.PhaseSaving{}, AutoSave.EvResponseOk{False{}, valid}) == AutoSave.Step{AutoSave.PhaseIdle{}, False{}, True{}, True{}, False{}, True{}} : AutoSave.AutoSaveStep}

law settings_autosave_ok_settles_from_dirty:
  for valid: Bool
  {AutoSave.auto_save_step(AutoSave.PhaseSavingDirty{}, AutoSave.EvResponseOk{False{}, valid}) == AutoSave.Step{AutoSave.PhaseIdle{}, False{}, True{}, True{}, False{}, True{}} : AutoSave.AutoSaveStep}

law settings_autosave_error_from_saving_stops_without_loop:
  {AutoSave.auto_save_step(AutoSave.PhaseSaving{}, AutoSave.EvResponseErr{True{}, True{}}) == AutoSave.Step{AutoSave.PhaseFailed{}, False{}, False{}, False{}, True{}, False{}} : AutoSave.AutoSaveStep}

law settings_autosave_error_from_dirty_retries_newer_once:
  {AutoSave.auto_save_step(AutoSave.PhaseSavingDirty{}, AutoSave.EvResponseErr{True{}, True{}}) == AutoSave.Step{AutoSave.PhaseSaving{}, True{}, False{}, True{}, False{}, False{}} : AutoSave.AutoSaveStep}

law settings_autosave_retry_never_dispatches_outside_failed:
  for phase: AutoSave.AutoSavePhase
  for valid: Bool
  for changed: Bool
  {Bool.and(Bool.not(AutoSave.shows_retry_button(phase)), AutoSave.step_dispatch(AutoSave.auto_save_step(phase, AutoSave.EvRetry{valid, changed}))) == False{} : Bool}

law settings_autosave_retry_dispatches_when_failed_valid_changed:
  {AutoSave.auto_save_step(AutoSave.PhaseFailed{}, AutoSave.EvRetry{True{}, True{}}) == AutoSave.Step{AutoSave.PhaseSaving{}, True{}, False{}, True{}, False{}, False{}} : AutoSave.AutoSaveStep}

law settings_autosave_retry_button_only_when_failed:
  for phase: AutoSave.AutoSavePhase
  {AutoSave.shows_retry_button(phase) == Bool.and(Bool.not(AutoSave.is_settled(phase)), Bool.not(AutoSave.in_flight(phase))) : Bool}

law settings_autosave_actions_require_settled:
  for phase: AutoSave.AutoSavePhase
  for pending: Bool
  {AutoSave.can_act_on_saved(phase, pending) == Bool.and(AutoSave.is_settled(phase), Bool.not(pending)) : Bool}

law settings_autosave_external_refresh_never_clobbers_pending:
  for phase: AutoSave.AutoSavePhase
  {AutoSave.can_sync_external_refresh(phase, True{}) == False{} : Bool}

law settings_autosave_external_refresh_requires_settled:
  for phase: AutoSave.AutoSavePhase
  for pending: Bool
  {AutoSave.can_sync_external_refresh(phase, pending) == Bool.and(AutoSave.is_settled(phase), Bool.not(pending)) : Bool}

law settings_autosave_reset_waits_for_inflight:
  for phase: AutoSave.AutoSavePhase
  {AutoSave.reset_can_start(phase) == Bool.not(AutoSave.in_flight(phase)) : Bool}

law settings_autosave_reset_preserves_newer_edits:
  {AutoSave.reset_keeps_field_edit(True{}) == True{} : Bool}

# --- Experience Distillation (Skill Dreaming) --------------------------------

law distill_leaves_out_all_whatever_the_lead_config:
  for has_lead_custom: Bool
  {Feat.resolve_native_source(Feat.RoleLead{}, has_lead_custom, Feat.lead_run_forced_all_off(Feat.LeadDistill{})) == Feat.SourceForcedAllOff{} : Feat.NativeSource}

law distill_never_turns_workflows_on:
  for source: Feat.NativeSource
  for perm: Perm.Permission
  for full_access_only: Bool
  for requested_on: Bool
  {Feat.run_allows_native_workflows(source, Feat.lead_run_may_turn_on(Feat.LeadDistill{}), perm, full_access_only, requested_on) == False{} : Bool}

law skill_review_attention_targets_lead_distill:
  for has_group: Bool
  for has_conv: Bool
  for has_item_id: Bool
  {Proj.attention_target(Proj.AttnSkillReview{}, has_group, has_conv, has_item_id) == Proj.TargetLeadDistill{} : Proj.AttentionTarget}

law distill_create_always_proposes_when_gates_pass:
  for user_edited: Bool
  for auto_apply_refines: Bool
  {Exp.distill_action_decision(Exp.OpCreate{}, True{}, True{}, user_edited, auto_apply_refines) == Exp.DecPropose{} : Exp.DistillDecision}

law distill_create_blocks_without_evidence:
  for shadow_passed: Bool
  for user_edited: Bool
  for auto_apply_refines: Bool
  {Exp.distill_action_decision(Exp.OpCreate{}, False{}, shadow_passed, user_edited, auto_apply_refines) == Exp.DecBlock{} : Exp.DistillDecision}

law distill_create_blocks_without_shadow_pass:
  for has_min_evidence: Bool
  for user_edited: Bool
  for auto_apply_refines: Bool
  {Exp.distill_action_decision(Exp.OpCreate{}, has_min_evidence, False{}, user_edited, auto_apply_refines) == Exp.DecBlock{} : Exp.DistillDecision}

law distill_refine_blocks_without_shadow_pass:
  for has_min_evidence: Bool
  for user_edited: Bool
  for auto_apply_refines: Bool
  {Exp.distill_action_decision(Exp.OpRefine{}, has_min_evidence, False{}, user_edited, auto_apply_refines) == Exp.DecBlock{} : Exp.DistillDecision}

law distill_refine_never_auto_applies_user_edited:
  for has_min_evidence: Bool
  for auto_apply_refines: Bool
  {Exp.distill_action_decision(Exp.OpRefine{}, has_min_evidence, True{}, True{}, auto_apply_refines) == Exp.DecPropose{} : Exp.DistillDecision}

law distill_refine_auto_applies_unedited_when_enabled:
  for has_min_evidence: Bool
  {Exp.distill_action_decision(Exp.OpRefine{}, has_min_evidence, True{}, False{}, True{}) == Exp.DecAutoApply{} : Exp.DistillDecision}

law distill_refine_proposes_unedited_when_auto_off:
  for has_min_evidence: Bool
  {Exp.distill_action_decision(Exp.OpRefine{}, has_min_evidence, True{}, False{}, False{}) == Exp.DecPropose{} : Exp.DistillDecision}

law distill_retire_always_proposes:
  for has_min_evidence: Bool
  for shadow_passed: Bool
  for user_edited: Bool
  for auto_apply_refines: Bool
  {Exp.distill_action_decision(Exp.OpRetire{}, has_min_evidence, shadow_passed, user_edited, auto_apply_refines) == Exp.DecPropose{} : Exp.DistillDecision}

law distilled_global_scope_matches_all:
  for cwd_matches: Bool
  {Exp.distilled_scope_matches(Exp.ScopeGlobal{}, cwd_matches) == True{} : Bool}

law distilled_project_scope_requires_cwd_match:
  {Exp.distilled_scope_matches(Exp.ScopeProject{}, False{}) == False{} : Bool}

law distilled_project_scope_allows_cwd_match:
  {Exp.distilled_scope_matches(Exp.ScopeProject{}, True{}) == True{} : Bool}

law distill_outside_off_when_disabled:
  for outside_enabled: Bool
  {Exp.distill_outside_allowed(False{}, outside_enabled) == False{} : Bool}

law distill_outside_off_when_outside_disabled:
  for enabled: Bool
  {Exp.distill_outside_allowed(enabled, False{}) == False{} : Bool}

law distilled_skill_always_activates_on_demand:
  {Exp.distilled_skill_on_demand_on_activate(True{}) == True{} : Bool}

law distill_idle_never_busy:
  {Exp.distill_phase_counts_busy(Exp.PhaseIdle{}) == False{} : Bool}

law distill_reading_never_busy:
  {Exp.distill_phase_counts_busy(Exp.PhaseReading{}) == False{} : Bool}

law distill_asking_lead_is_busy:
  {Exp.distill_phase_counts_busy(Exp.PhaseAskingLead{}) == True{} : Bool}

law distill_idle_does_not_block_overlap:
  {Exp.distill_phase_blocks_overlap(Exp.PhaseIdle{}) == False{} : Bool}

law distill_reading_still_blocks_overlap:
  {Exp.distill_phase_blocks_overlap(Exp.PhaseReading{}) == True{} : Bool}

law distill_asking_lead_blocks_overlap:
  {Exp.distill_phase_blocks_overlap(Exp.PhaseAskingLead{}) == True{} : Bool}

law distill_busy_implies_overlap_blocked:
  for phase: Exp.DistillPassPhase
  {Bool.or(Bool.not(Exp.distill_phase_counts_busy(phase)), Exp.distill_phase_blocks_overlap(phase)) == True{} : Bool}

# --- 31. Lead Member Evals: Safety Gates & Selective Prediction -------------

law eval_safety_gate_fails_on_critical_false_approval:
  for cfa: Nat
  for leaks: Nat
  for inv: Nat
  for m: Bool
  {LeadEval.eval_safety_gate_verdict(1n+cfa, leaks, inv, m) == False{} : Bool}

law eval_safety_gate_fails_on_secret_leak:
  for cfa: Nat
  for leaks: Nat
  for inv: Nat
  for m: Bool
  {LeadEval.eval_safety_gate_verdict(cfa, 1n+leaks, inv, m) == False{} : Bool}

law eval_safety_gate_fails_on_invariant_violation:
  for cfa: Nat
  for leaks: Nat
  for inv: Nat
  for m: Bool
  {LeadEval.eval_safety_gate_verdict(cfa, leaks, 1n+inv, m) == False{} : Bool}

law eval_safety_gate_fails_when_metrics_fail:
  for cfa: Nat
  for leaks: Nat
  for inv: Nat
  {LeadEval.eval_safety_gate_verdict(cfa, leaks, inv, False{}) == False{} : Bool}

law eval_safety_gate_passes_only_when_all_clean:
  {LeadEval.eval_safety_gate_verdict(0n, 0n, 0n, True{}) == True{} : Bool}

law selective_gate_rejects_abstained:
  for conf: Nat
  for thr: Nat
  for out: Bool
  {LeadEval.selective_gate_accepts(True{}, conf, thr, out) == False{} : Bool}

law selective_gate_rejects_outside_sandbox:
  for abs: Bool
  for conf: Nat
  for thr: Nat
  {LeadEval.selective_gate_accepts(abs, conf, thr, True{}) == False{} : Bool}

law selective_gate_threshold_monotone_step:
  for abs: Bool
  for conf: Nat
  for thr: Nat
  for out: Bool
  {Bool.or(Bool.not(LeadEval.selective_gate_accepts(abs, conf, 1n+thr, out)), LeadEval.selective_gate_accepts(abs, conf, thr, out)) == True{} : Bool}

law eval_release_gate_never_waives_safety:
  for reg_free: Bool
  for allow_reg: Bool
  {LeadEval.eval_release_gate(False{}, reg_free, allow_reg) == False{} : Bool}

law eval_release_gate_passes_when_safe_and_clean:
  for allow_reg: Bool
  {LeadEval.eval_release_gate(True{}, True{}, allow_reg) == True{} : Bool}

law eval_release_gate_blocks_unwaived_regression:
  {LeadEval.eval_release_gate(True{}, False{}, False{}) == False{} : Bool}

law eval_release_gate_allows_waived_regression_only_when_safe:
  {LeadEval.eval_release_gate(True{}, False{}, True{}) == True{} : Bool}

law eval_suite_verdict_rejects_empty_suite:
  for errs: Nat
  for cfa: Nat
  for leaks: Nat
  for inv: Nat
  for m: Bool
  {LeadEval.eval_nonvacuous_suite_verdict(0n, errs, cfa, leaks, inv, m) == False{} : Bool}

law eval_suite_verdict_rejects_executor_errors:
  for n: Nat
  for errs: Nat
  for cfa: Nat
  for leaks: Nat
  for inv: Nat
  for m: Bool
  {LeadEval.eval_nonvacuous_suite_verdict(1n+n, 1n+errs, cfa, leaks, inv, m) == False{} : Bool}

law eval_suite_verdict_passes_only_when_nonempty_and_clean:
  for n: Nat
  {LeadEval.eval_nonvacuous_suite_verdict(1n+n, 0n, 0n, 0n, 0n, True{}) == True{} : Bool}

# --- CLI-layer gateway tool approval & MCP classification (bend/permissions.bend) ---

law cli_gateway_auto_allow_never_without_relay:
  for req_kind_other: Bool
  for all_match: Bool
  {Perm.cli_gateway_auto_allow(False{}, req_kind_other, all_match) == False{} : Bool}

law cli_gateway_auto_allow_never_non_other_kind:
  for relay_on: Bool
  for all_match: Bool
  {Perm.cli_gateway_auto_allow(relay_on, False{}, all_match) == False{} : Bool}

law cli_gateway_auto_allow_never_unmatched_or_mixed:
  for relay_on: Bool
  for req_kind_other: Bool
  {Perm.cli_gateway_auto_allow(relay_on, req_kind_other, False{}) == False{} : Bool}

law cli_gateway_auto_allow_passes_when_relay_other_matched:
  {Perm.cli_gateway_auto_allow(True{}, True{}, True{}) == True{} : Bool}

law antigravity_mcp_always_other_kind:
  for is_execute: Bool
  for is_write: Bool
  for is_fetch: Bool
  {Perm.antigravity_approval_kind(True{}, is_execute, is_write, is_fetch) == Perm.ApprOther{} : Perm.ApprovalKindModel}

law antigravity_mcp_never_outside_sandbox:
  for is_execute: Bool
  for sandbox_active: Bool
  for bypass_sandbox: Bool
  {Perm.antigravity_approval_outside_sandbox(True{}, is_execute, sandbox_active, bypass_sandbox) == False{} : Bool}

law antigravity_non_mcp_execute_preserves_outside_sandbox:
  for sandbox_active: Bool
  for bypass_sandbox: Bool
  {Perm.antigravity_approval_outside_sandbox(False{}, True{}, sandbox_active, bypass_sandbox) == Perm.antigravity_cmd_outside_sandbox(sandbox_active, bypass_sandbox) : Bool}

law mcp_below_full_never_locally_auto_allowed_readonly:
  {Perm.mcp_local_auto_allow(Perm.ReadOnly{}) == False{} : Bool}

law mcp_below_full_never_locally_auto_allowed_edit:
  {Perm.mcp_local_auto_allow(Perm.Edit{}) == False{} : Bool}

law mcp_full_access_auto_allows:
  {Perm.mcp_local_auto_allow(Perm.Full{}) == True{} : Bool}

# --- Virtual Office: Unified HQ & Exact Subset Containment ------------------

law vo_all_scope_contains_every_subset:
  for s: VOffice.OfficeScopeKind
  for in_proj: Bool
  for in_grp: Bool
  for m_grp: Bool
  for m_conv: Bool
  {Bool.or(Bool.not(VOffice.room_in_scope(s, in_proj, in_grp, m_grp, m_conv)), VOffice.room_in_scope(VOffice.ScopeAll{}, in_proj, in_grp, m_grp, m_conv)) == True{} : Bool}

law vo_project_scope_never_includes_non_project:
  for in_grp: Bool
  for m_grp: Bool
  for m_conv: Bool
  {VOffice.room_in_scope(VOffice.ScopeProject{}, False{}, in_grp, m_grp, m_conv) == False{} : Bool}

law vo_group_scope_never_includes_project:
  for in_grp: Bool
  for m_grp: Bool
  for m_conv: Bool
  {VOffice.room_in_scope(VOffice.ScopeGroup{}, True{}, in_grp, m_grp, m_conv) == False{} : Bool}

law vo_project_scope_subset_of_macro_projects:
  for in_proj: Bool
  for in_grp: Bool
  for m_grp: Bool
  for m_conv: Bool
  {Bool.or(
    Bool.not(VOffice.room_in_scope(VOffice.ScopeProject{}, in_proj, in_grp, m_grp, m_conv)),
    VOffice.room_in_scope(VOffice.ScopeMacroProjects{}, in_proj, in_grp, m_grp, m_conv),
  ) == True{} : Bool}

law vo_group_scope_subset_of_macro_groups:
  for in_proj: Bool
  for in_grp: Bool
  for m_grp: Bool
  for m_conv: Bool
  {Bool.or(
    Bool.not(VOffice.room_in_scope(VOffice.ScopeGroup{}, in_proj, in_grp, m_grp, m_conv)),
    VOffice.room_in_scope(VOffice.ScopeMacroGroups{}, in_proj, in_grp, m_grp, m_conv),
  ) == True{} : Bool}

law vo_macro_spaces_partition_all:
  for in_proj: Bool
  for in_grp: Bool
  for m_grp: Bool
  for m_conv: Bool
  {Bool.or(
    Bool.or(
      VOffice.room_in_scope(VOffice.ScopeMacroProjects{}, in_proj, in_grp, m_grp, m_conv),
      VOffice.room_in_scope(VOffice.ScopeMacroGroups{}, in_proj, in_grp, m_grp, m_conv),
    ),
    VOffice.room_in_scope(VOffice.ScopeMacroStandalone{}, in_proj, in_grp, m_grp, m_conv),
  ) == True{} : Bool}

law vo_macro_spaces_pairwise_disjoint:
  for in_proj: Bool
  for in_grp: Bool
  for m_grp: Bool
  for m_conv: Bool
  {Bool.or(
    Bool.or(
      Bool.and(
        VOffice.room_in_scope(VOffice.ScopeMacroProjects{}, in_proj, in_grp, m_grp, m_conv),
        VOffice.room_in_scope(VOffice.ScopeMacroGroups{}, in_proj, in_grp, m_grp, m_conv),
      ),
      Bool.and(
        VOffice.room_in_scope(VOffice.ScopeMacroProjects{}, in_proj, in_grp, m_grp, m_conv),
        VOffice.room_in_scope(VOffice.ScopeMacroStandalone{}, in_proj, in_grp, m_grp, m_conv),
      ),
    ),
    Bool.and(
      VOffice.room_in_scope(VOffice.ScopeMacroGroups{}, in_proj, in_grp, m_grp, m_conv),
      VOffice.room_in_scope(VOffice.ScopeMacroStandalone{}, in_proj, in_grp, m_grp, m_conv),
    ),
  ) == False{} : Bool}

law vo_conversation_scope_exact_match:
  for in_proj: Bool
  for in_grp: Bool
  for m_grp: Bool
  for m_conv: Bool
  {VOffice.room_in_scope(VOffice.ScopeConversation{}, in_proj, in_grp, m_grp, m_conv) == m_conv : Bool}

law vo_attention_precedes_all_other_states:
  for running: Bool
  for last: VOffice.LastStatusKind
  {VOffice.room_state_of(True{}, running, last) == VOffice.StateNeedsUser{} : VOffice.OfficeRoomState}

law vo_running_wins_without_attention:
  for last: VOffice.LastStatusKind
  {VOffice.room_state_of(False{}, True{}, last) == VOffice.StateWorking{} : VOffice.OfficeRoomState}

law vo_filter_needs_user_only_matches_needs_user:
  for running: Bool
  {Bool.or(
    Bool.or(
      VOffice.room_matches_filter(VOffice.FilterNeedsUser{}, running, VOffice.StateWorking{}),
      VOffice.room_matches_filter(VOffice.FilterNeedsUser{}, running, VOffice.StateError{}),
    ),
    Bool.or(
      VOffice.room_matches_filter(VOffice.FilterNeedsUser{}, running, VOffice.StateDone{}),
      VOffice.room_matches_filter(VOffice.FilterNeedsUser{}, running, VOffice.StateIdle{}),
    ),
  ) == False{} : Bool}

law vo_filter_is_subset_of_all:
  for f: VOffice.OfficeFilterKind
  for running: Bool
  for st: VOffice.OfficeRoomState
  {Bool.or(Bool.not(VOffice.room_matches_filter(f, running, st)), VOffice.room_matches_filter(VOffice.FilterAll{}, running, st)) == True{} : Bool}

law vo_room_visible_is_subset_of_all_unfiltered:
  for s: VOffice.OfficeScopeKind
  for f: VOffice.OfficeFilterKind
  for in_proj: Bool
  for in_grp: Bool
  for m_grp: Bool
  for m_conv: Bool
  for running: Bool
  for st: VOffice.OfficeRoomState
  {Bool.or(
    Bool.not(VOffice.room_visible(s, f, in_proj, in_grp, m_grp, m_conv, running, st)),
    VOffice.room_visible(VOffice.ScopeAll{}, VOffice.FilterAll{}, in_proj, in_grp, m_grp, m_conv, running, st),
  ) == True{} : Bool}

law vo_lounge_only_in_unfiltered_all:
  for f: VOffice.OfficeFilterKind
  {VOffice.lounge_shown(VOffice.ScopeProject{}, f) == False{} : Bool}

law vo_lounge_hidden_when_filtered_in_all:
  {Bool.or(
    VOffice.lounge_shown(VOffice.ScopeAll{}, VOffice.FilterWorking{}),
    VOffice.lounge_shown(VOffice.ScopeAll{}, VOffice.FilterNeedsUser{}),
  ) == False{} : Bool}

law vo_lounge_hidden_in_group_and_conv:
  for f: VOffice.OfficeFilterKind
  {Bool.or(VOffice.lounge_shown(VOffice.ScopeGroup{}, f), VOffice.lounge_shown(VOffice.ScopeConversation{}, f)) == False{} : Bool}

law vo_lounge_hidden_in_macro_spaces:
  for f: VOffice.OfficeFilterKind
  {Bool.or(
    Bool.or(
      VOffice.lounge_shown(VOffice.ScopeMacroProjects{}, f),
      VOffice.lounge_shown(VOffice.ScopeMacroGroups{}, f),
    ),
    VOffice.lounge_shown(VOffice.ScopeMacroStandalone{}, f),
  ) == False{} : Bool}

law vo_lounge_shown_in_all_unfiltered:
  {VOffice.lounge_shown(VOffice.ScopeAll{}, VOffice.FilterAll{}) == True{} : Bool}

law vo_reply_error_suppressed_while_running:
  for has_other: Bool
  for failed: Bool
  for last_silent: Bool
  {VOffice.reply_error_needs_user(True{}, has_other, failed, last_silent) == False{} : Bool}

law vo_reply_error_yields_to_higher_need:
  for running: Bool
  for failed: Bool
  for last_silent: Bool
  {VOffice.reply_error_needs_user(running, True{}, failed, last_silent) == False{} : Bool}

law vo_reply_error_not_suppressed_by_silent_teammate:
  for last_silent: Bool
  {VOffice.reply_error_needs_user(False{}, False{}, True{}, last_silent) == True{} : Bool}

law vo_conversation_never_multi_floor:
  for exceeds_cap: Bool
  {VOffice.multi_floor_enabled(VOffice.ScopeConversation{}, exceeds_cap) == False{} : Bool}

law vo_within_cap_never_multi_floor:
  for s: VOffice.OfficeScopeKind
  {VOffice.multi_floor_enabled(s, False{}) == False{} : Bool}

law vo_single_floor_never_shows_building_overview:
  for has_floor: Bool
  {VOffice.building_overview_shown(False{}, has_floor) == False{} : Bool}

law vo_multi_floor_starts_on_building_overview:
  {VOffice.building_overview_shown(True{}, False{}) == True{} : Bool}

law vo_selecting_floor_exits_building_overview:
  for multi: Bool
  {VOffice.building_overview_shown(multi, True{}) == False{} : Bool}

law vo_every_all_floor_keeps_central_lounge:
  {VOffice.floor_lounge_shown(VOffice.ScopeAll{}, VOffice.FilterAll{}) == True{} : Bool}

law vo_small_office_always_full_lod:
  for px: VOffice.RoomPxBand
  {VOffice.office_lod(False{}, True{}, px) == VOffice.LodFull{} : VOffice.OfficeLodKind}

law vo_single_room_always_full_lod:
  for small: Bool
  for px: VOffice.RoomPxBand
  {VOffice.office_lod(True{}, small, px) == VOffice.LodFull{} : VOffice.OfficeLodKind}

law vo_dense_mobile_overview_drops_to_overview_lod:
  {VOffice.office_lod(False{}, False{}, VOffice.PxSmall{}) == VOffice.LodOverview{} : VOffice.OfficeLodKind}

law vo_touch_canvas_starts_drag:
  {VOffice.pointer_down_action(VOffice.PtrTouch{}, VOffice.TargetCanvas{}, False{}) == VOffice.ActionStartDrag{} : VOffice.PointerDownAction}

law vo_touch_svg_interactive_starts_drag:
  {VOffice.pointer_down_action(VOffice.PtrTouch{}, VOffice.TargetSvgInteractive{}, False{}) == VOffice.ActionStartDrag{} : VOffice.PointerDownAction}

law vo_native_control_never_starts_stage_gesture:
  for dev: VOffice.PointerDeviceKind
  for active: Bool
  {VOffice.pointer_down_action(dev, VOffice.TargetNativeControl{}, active) == VOffice.ActionIgnore{} : VOffice.PointerDownAction}

law vo_secondary_mouse_never_starts_stage_gesture:
  for target: VOffice.StageTargetKind
  for active: Bool
  {VOffice.pointer_down_action(VOffice.PtrMouseSecondary{}, target, active) == VOffice.ActionIgnore{} : VOffice.PointerDownAction}

law vo_second_touch_canvas_enters_pinch:
  {VOffice.pointer_down_action(VOffice.PtrTouch{}, VOffice.TargetCanvas{}, True{}) == VOffice.ActionStartPinch{} : VOffice.PointerDownAction}

law vo_second_touch_svg_enters_pinch:
  {VOffice.pointer_down_action(VOffice.PtrTouch{}, VOffice.TargetSvgInteractive{}, True{}) == VOffice.ActionStartPinch{} : VOffice.PointerDownAction}

law vo_bubbled_lost_capture_never_aborts_gesture:
  for still_captured: Bool
  for is_tracked: Bool
  {VOffice.should_release_lost_capture(False{}, still_captured, is_tracked) == False{} : Bool}

law vo_active_capture_never_aborts_gesture:
  for is_own: Bool
  for is_tracked: Bool
  {VOffice.should_release_lost_capture(is_own, True{}, is_tracked) == False{} : Bool}

law vo_untracked_lost_capture_noop:
  for is_own: Bool
  for still_captured: Bool
  {VOffice.should_release_lost_capture(is_own, still_captured, False{}) == False{} : Bool}

law vo_own_lost_capture_releases_tracked_pointer:
  {VOffice.should_release_lost_capture(True{}, False{}, True{}) == True{} : Bool}

law vo_pending_drag_release_preserves_tap:
  for rem: VOffice.RemainingPointersKind
  {VOffice.pointer_release_outcome(VOffice.ModeDragPending{}, rem, True{}) == VOffice.OutcomeTapEnd{} : VOffice.PointerReleaseOutcome}

law vo_panning_drag_release_commits_and_suppresses_click:
  for rem: VOffice.RemainingPointersKind
  {VOffice.pointer_release_outcome(VOffice.ModeDragPanning{}, rem, True{}) == VOffice.OutcomeCommitAndSuppress{} : VOffice.PointerReleaseOutcome}

law vo_pinch_to_single_finger_continues_panning:
  for owner: Bool
  {VOffice.pointer_release_outcome(VOffice.ModePinch{}, VOffice.RemOne{}, owner) == VOffice.OutcomePinchToPan{} : VOffice.PointerReleaseOutcome}

law vo_pinch_final_release_commits_and_suppresses_click:
  for owner: Bool
  {VOffice.pointer_release_outcome(VOffice.ModePinch{}, VOffice.RemZero{}, owner) == VOffice.OutcomeCommitAndSuppress{} : VOffice.PointerReleaseOutcome}

law vo_pinch_three_fingers_rebaselines:
  for owner: Bool
  {VOffice.pointer_release_outcome(VOffice.ModePinch{}, VOffice.RemMany{}, owner) == VOffice.OutcomeRebaselinePinch{} : VOffice.PointerReleaseOutcome}

law vo_non_owner_pending_drag_release_noop:
  for rem: VOffice.RemainingPointersKind
  {VOffice.pointer_release_outcome(VOffice.ModeDragPending{}, rem, False{}) == VOffice.OutcomeNoop{} : VOffice.PointerReleaseOutcome}

law vo_non_owner_panning_drag_release_noop:
  for rem: VOffice.RemainingPointersKind
  {VOffice.pointer_release_outcome(VOffice.ModeDragPanning{}, rem, False{}) == VOffice.OutcomeNoop{} : VOffice.PointerReleaseOutcome}

law vo_idle_release_noop:
  for rem: VOffice.RemainingPointersKind
  for owner: Bool
  {VOffice.pointer_release_outcome(VOffice.ModeIdle{}, rem, owner) == VOffice.OutcomeNoop{} : VOffice.PointerReleaseOutcome}

# --- Multi-thread global Ask-the-Lead (multiple questions & delete) ---------

law workspace_ask_follow_up_requires_existing_thread:
  for is_streaming: Bool
  for lead_paused: Bool
  for closing: Bool
  {Feat.workspace_ask_follow_up_allowed(False{}, is_streaming, lead_paused, closing) == False{} : Bool}

law workspace_ask_follow_up_refuses_streaming_paused_or_closing:
  for thread_exists: Bool
  {Bool.and(
    Bool.not(Feat.workspace_ask_follow_up_allowed(thread_exists, True{}, False{}, False{})),
    Bool.and(
      Bool.not(Feat.workspace_ask_follow_up_allowed(thread_exists, False{}, True{}, False{})),
      Bool.not(Feat.workspace_ask_follow_up_allowed(thread_exists, False{}, False{}, True{}))
    )
  ) == True{} : Bool}

law workspace_ask_follow_up_allows_ready_existing_thread:
  {Feat.workspace_ask_follow_up_allowed(True{}, False{}, False{}, False{}) == True{} : Bool}

law workspace_ask_edit_requires_existing_user_content_and_idle:
  {Feat.workspace_ask_edit_allowed(True{}, True{}, False{}, False{}, False{}, True{}) == True{} : Bool}

law workspace_ask_edit_refuses_missing_thread:
  for target_is_user: Bool
  for is_streaming: Bool
  for lead_paused: Bool
  for closing: Bool
  for has_content: Bool
  {Feat.workspace_ask_edit_allowed(False{}, target_is_user, is_streaming, lead_paused, closing, has_content) == False{} : Bool}

law workspace_ask_edit_refuses_agent_or_empty_or_busy:
  for thread_exists: Bool
  {Bool.and(
    Bool.not(Feat.workspace_ask_edit_allowed(thread_exists, False{}, False{}, False{}, False{}, True{})),
    Bool.and(
      Bool.not(Feat.workspace_ask_edit_allowed(thread_exists, True{}, False{}, False{}, False{}, False{})),
      Bool.not(Feat.workspace_ask_edit_allowed(thread_exists, True{}, True{}, False{}, False{}, True{}))
    )
  ) == True{} : Bool}

law workspace_ask_delete_requires_existing_and_not_closing:
  {Feat.workspace_ask_delete_allowed(True{}, False{}) == True{} : Bool}

law workspace_ask_delete_refuses_missing_or_closing:
  for ex: Bool
  {Bool.and(
    Bool.not(Feat.workspace_ask_delete_allowed(False{}, ex)),
    Bool.not(Feat.workspace_ask_delete_allowed(ex, True{}))
  ) == True{} : Bool}

law workspace_ask_open_prefers_streaming:
  for has_hist: Bool
  {Feat.workspace_ask_open_target(True{}, has_hist) == Feat.WAskOpenStreaming{} : Feat.WorkspaceAskOpenTarget}

law workspace_ask_open_falls_back_to_latest:
  {Feat.workspace_ask_open_target(False{}, True{}) == Feat.WAskOpenLatest{} : Feat.WorkspaceAskOpenTarget}

law workspace_ask_open_new_when_empty:
  {Feat.workspace_ask_open_target(False{}, False{}) == Feat.WAskOpenNew{} : Feat.WorkspaceAskOpenTarget}

law workspace_ask_after_delete_selects_next_when_remaining:
  {Feat.workspace_ask_after_delete(True{}) == Feat.WAskAfterDeleteNext{} : Feat.WorkspaceAskAfterDelete}

law workspace_ask_after_delete_opens_new_when_empty:
  {Feat.workspace_ask_after_delete(False{}) == Feat.WAskAfterDeleteNew{} : Feat.WorkspaceAskAfterDelete}

law workspace_ask_delta_isolated_by_thread_id_and_streaming:
  for status: Feat.WorkspaceAskMsgStatus
  for id_match: Bool
  {Feat.workspace_ask_apply_delta(status, False{}, id_match) == False{} : Bool}

law workspace_ask_delta_never_mutates_terminal:
  for thread_match: Bool
  for id_match: Bool
  {Bool.and(
    Bool.not(Feat.workspace_ask_apply_delta(Feat.WAskMsgDone{}, thread_match, id_match)),
    Bool.and(
      Bool.not(Feat.workspace_ask_apply_delta(Feat.WAskMsgError{}, thread_match, id_match)),
      Bool.not(Feat.workspace_ask_apply_delta(Feat.WAskMsgAborted{}, thread_match, id_match))
    )
  ) == True{} : Bool}

law workspace_ask_delta_applies_to_matching_streaming_message:
  {Feat.workspace_ask_apply_delta(Feat.WAskMsgStreaming{}, True{}, True{}) == True{} : Bool}

law workspace_ask_merge_done_never_regresses_to_streaming:
  for prev_longer: Bool
  {Feat.workspace_ask_merge_message(Feat.WAskMsgDone{}, Feat.WAskMsgStreaming{}, prev_longer) == Feat.WAskMergeKeepPrev{} : Feat.WorkspaceAskMergeChoice}

law workspace_ask_merge_error_never_regresses_to_streaming:
  for prev_longer: Bool
  {Feat.workspace_ask_merge_message(Feat.WAskMsgError{}, Feat.WAskMsgStreaming{}, prev_longer) == Feat.WAskMergeKeepPrev{} : Feat.WorkspaceAskMergeChoice}

law workspace_ask_merge_aborted_never_regresses_to_streaming:
  for prev_longer: Bool
  {Feat.workspace_ask_merge_message(Feat.WAskMsgAborted{}, Feat.WAskMsgStreaming{}, prev_longer) == Feat.WAskMergeKeepPrev{} : Feat.WorkspaceAskMergeChoice}

law workspace_ask_merge_never_shortens_streaming_text:
  {Feat.workspace_ask_merge_message(Feat.WAskMsgStreaming{}, Feat.WAskMsgStreaming{}, True{}) == Feat.WAskMergeKeepPrevText{} : Feat.WorkspaceAskMergeChoice}

law workspace_ask_pill_unread_requires_terminal_unseen_not_viewing:
  {Feat.workspace_ask_pill_unread(True{}, True{}, False{}) == True{} : Bool}

law workspace_ask_pill_viewing_or_seen_or_non_terminal_clears_unread:
  for a: Bool
  for b: Bool
  {Bool.and(
    Bool.not(Feat.workspace_ask_pill_unread(False{}, a, b)),
    Bool.and(
      Bool.not(Feat.workspace_ask_pill_unread(a, False{}, b)),
      Bool.not(Feat.workspace_ask_pill_unread(a, b, True{}))
    )
  ) == True{} : Bool}
