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
import ./LAWS.bend as Laws

# ============================================================================
# Mechanical Proofs for Harness Relay Laws
# Check:   `bend PROOF.bend`
# Verdict: `bend PROOF.bend --verdict` (Lean-verified BendTT kernel)
# ============================================================================

# Helper lemmas for natural numbers and booleans.
def not_lt_zero(n: Nat) -> {Cmp.is_lt(Nat.cmp(n, 0n)) == False{} : Bool}:
  match n:
    case 0n:
      {==}
    case 1n+_:
      {==}

def and_false_r(b: Bool) -> {Bool.and(b, False{}) == False{} : Bool}:
  match b:
    case False{}:
      {==}
    case True{}:
      {==}

# --- 1. Permissions, Approve-for-me & Sandboxing ----------------------------

def Laws.perm_level_roundtrip(lvl):
  match lvl:
    case Perm.LevelReadOnly{}:
      {==}
    case Perm.LevelEdit{}:
      {==}
    case Perm.LevelAuto{}:
      {==}
    case Perm.LevelFull{}:
      {==}

def Laws.approvals_auto_only_in_edit_readonly():
  {==}

def Laws.approvals_auto_only_in_edit_full():
  {==}

def Laws.never_auto_approve_publish(g, o, u, r):
  match u:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.never_auto_approve_grant(p, o, u, r):
  match p u:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.never_auto_approve_opaque(p, g, u, r):
  match p g u:
    case False{} False{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case True{} _ False{}:
      {==}
    case True{} _ True{}:
      {==}

def Laws.suggested_never_authorizes():
  {==}

def Laws.agent_task_wake_never_authorizes():
  {==}

def Laws.message_words_follow_origin(o):
  match o:
    case Perm.OriginHuman{}:
      {==}
    case Perm.OriginScheduled{}:
      {==}
    case Perm.OriginJobWake{}:
      {==}
    case Perm.OriginAutoFix{}:
      {==}
    case Perm.OriginAgentTaskWake{}:
      {==}
    case Perm.OriginUserTaskWake{}:
      {==}
    case Perm.OriginSuggested{}:
      {==}
    case Perm.OriginCardAnswer{}:
      {==}
    case Perm.OriginUiReply{}:
      {==}

def Laws.project_goal_reads_as_user():
  {==}

def Laws.suggested_words_never_authorize():
  {==}

def Laws.user_task_wake_never_authorizes():
  {==}

def Laws.auto_fix_never_authorizes():
  {==}

def Laws.job_wake_never_authorizes():
  {==}

def Laws.flagged_never_adds_allow_rule(c, a, o, os, inh):
  match c a:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.auto_reviewed_never_adds_allow_rule(c, f, o, os, inh):
  match c:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.outside_sandbox_never_adds_allow_rule(c, a, f, o, inh):
  match c a f o:
    case False{} _ _ _:
      {==}
    case True{} True{} _ _:
      {==}
    case True{} False{} True{} _:
      {==}
    case True{} False{} False{} True{}:
      {==}
    case True{} False{} False{} False{}:
      {==}

def Laws.non_inheriting_never_adds_allow_rule(c, a, f, o, os):
  match c a f o os:
    case False{} _ _ _ _:
      {==}
    case True{} True{} _ _ _:
      {==}
    case True{} False{} True{} _ _:
      {==}
    case True{} False{} False{} True{} _:
      {==}
    case True{} False{} False{} False{} True{}:
      {==}
    case True{} False{} False{} False{} False{}:
      {==}

def Laws.sandbox_required_in_edit(fx):
  match fx:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.sandbox_required_in_readonly(fx):
  match fx:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.sandbox_required_for_fixed_command(p):
  match p:
    case Perm.ReadOnly{}:
      {==}
    case Perm.Edit{}:
      {==}
    case Perm.Full{}:
      {==}

def Laws.edit_refused_in_relay_install():
  {==}

def Laws.edit_refused_in_relay_data():
  {==}

def Laws.edit_refused_in_user_home():
  {==}

def Laws.edit_refused_in_agent_config():
  {==}

# --- 2. Projects / Task Groups ----------------------------------------------

def Laws.plan_retry_never_repeats_received_opening(in_project):
  match in_project:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.plan_retry_never_sends_outside_project(received):
  {==}

def Laws.project_opening_does_not_force_exploration_worktree():
  {==}

def Laws.exploration_opening_keeps_its_worktree():
  {==}

def Laws.stale_adjustment_version_changes_nothing(chosen, current):
  {==}

def Laws.unselected_adjustment_changes_nothing(version, current):
  match version:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.stale_adjustment_target_blocks_the_batch(chosen):
  match chosen:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.chosen_current_adjustment_applies():
  {==}

def Laws.empty_adjustment_never_surfaces(state, is_retry):
  match state is_retry:
    case Proj.AdjNone{} _:
      {==}
    case Proj.AdjPlanning{} _:
      {==}
    case Proj.AdjProposed{} False{}:
      {==}
    case Proj.AdjProposed{} True{}:
      {==}
    case Proj.AdjApplying{} _:
      {==}
    case Proj.AdjFailed{} _:
      {==}

def Laws.adjustment_retry_never_surfaces_as_new_suggestion(state, has_items):
  match state has_items:
    case Proj.AdjNone{} _:
      {==}
    case Proj.AdjPlanning{} _:
      {==}
    case Proj.AdjProposed{} False{}:
      {==}
    case Proj.AdjProposed{} True{}:
      {==}
    case Proj.AdjApplying{} _:
      {==}
    case Proj.AdjFailed{} _:
      {==}

def Laws.proposed_non_empty_adjustment_surfaces():
  {==}

def Laws.non_proposed_adjustment_never_surfaces(has_items, is_retry):
  {==}

def Laws.quiescence_never_triggers_while_active(e, u, d, w, c, b):
  match e:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.quiescence_never_triggers_when_finished(e, i, d, w, c, b):
  match e i:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.quiescence_never_triggers_with_user_decision(e, i, u, w, c, b):
  match e i u:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.quiescence_never_triggers_with_pending_wake(e, i, u, d, c, b):
  match e i u d:
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} True{}:
      {==}
    case True{} True{} False{} _:
      {==}
    case True{} False{} _ _:
      {==}
    case False{} _ _ _:
      {==}

def Laws.quiescence_never_triggers_during_cooldown(e, i, u, d, w, b):
  match e i u d w:
    case True{} True{} True{} False{} False{}:
      {==}
    case True{} True{} True{} False{} True{}:
      {==}
    case True{} True{} True{} True{} _:
      {==}
    case True{} True{} False{} _ _:
      {==}
    case True{} False{} _ _ _:
      {==}
    case False{} _ _ _ _:
      {==}

def Laws.quiescence_never_triggers_when_busy_or_proposed(e, i, u, d, w, c):
  match e i u d w c:
    case True{} True{} True{} False{} False{} True{}:
      {==}
    case True{} True{} True{} False{} False{} False{}:
      {==}
    case True{} True{} True{} False{} True{} _:
      {==}
    case True{} True{} True{} True{} _ _:
      {==}
    case True{} True{} False{} _ _ _:
      {==}
    case True{} False{} _ _ _ _:
      {==}
    case False{} _ _ _ _ _:
      {==}

def Laws.quiescence_never_triggers_without_execution_threads(i, u, d, w, c, b):
  {==}

def Laws.quiescence_signal_never_on_lone_doing(d):
  match d:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.quiescence_signal_never_without_work_or_wait(m):
  {==}

def Laws.quiescence_signal_on_blocked(w, d, m):
  {==}

def Laws.quiescence_signal_on_open_reply_wait(b, d, m):
  match b:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.quiescence_signal_on_doing_with_cross_thread_msgs(b, w):
  match b w:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.quiescence_triggers_when_all_conditions_met():
  {==}

def Laws.adjustment_message_never_targets_missing(d, h, hb, uw):
  {==}

def Laws.adjustment_message_never_targets_discovery(ex, h, hb, uw):
  match ex:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.adjustment_message_never_targets_held(ex, d, hb, uw):
  match ex d:
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}
    case False{} _:
      {==}

def Laws.adjustment_message_never_targets_handed_back(ex, d, h, uw):
  match ex d h:
    case True{} False{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} True{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.adjustment_message_never_targets_unread_agent_wake(ex, d, h, hb):
  match ex d h hb:
    case True{} False{} False{} False{}:
      {==}
    case True{} False{} False{} True{}:
      {==}
    case True{} False{} True{} _:
      {==}
    case True{} True{} _ _:
      {==}
    case False{} _ _ _:
      {==}

def Laws.adjustment_message_targets_active_execution():
  {==}

def Laws.group_with_chats_never_auto_starts():
  {==}

def Laws.group_with_chats_never_starts_clarify():
  {==}

def Laws.empty_group_keeps_start_mode(mode):
  match mode:
    case Proj.StartReview{}:
      {==}
    case Proj.StartClarify{}:
      {==}
    case Proj.StartAuto{}:
      {==}
    case Proj.StartManual{}:
      {==}

def Laws.manual_start_stays_manual(has_chats):
  match has_chats:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.stale_plan_version_is_never_edited(proposed, reserved):
  {==}

def Laws.plan_not_proposed_is_never_edited(version, reserved):
  match version:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.plan_with_reserved_chats_is_never_edited(version, proposed):
  match version:
    case False{}:
      {==}
    case True{}:
      match proposed:
        case False{}:
          {==}
        case True{}:
          {==}

def Laws.current_proposed_plan_is_edited():
  {==}

def Laws.stale_adjustment_version_is_never_edited(proposed, reserved, editable_kind, target_current):
  {==}

def Laws.adjustment_not_proposed_is_never_edited(version, reserved, editable_kind, target_current):
  match version:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.reserved_adjustment_is_never_edited(version, proposed, editable_kind, target_current):
  match version proposed:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.non_editable_adjustment_kind_is_never_edited(version, proposed, reserved, target_current):
  match version proposed reserved:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.stale_adjustment_target_is_never_edited(version, proposed, reserved, editable_kind):
  match version proposed reserved editable_kind:
    case False{} _ _ _:
      {==}
    case True{} False{} _ _:
      {==}
    case True{} True{} True{} _:
      {==}
    case True{} True{} False{} False{}:
      {==}
    case True{} True{} False{} True{}:
      {==}

def Laws.current_editable_adjustment_is_edited():
  {==}

def Laws.manual_processing_never_answers_a_pending_decision(member, unread, idle):
  {==}

def Laws.manual_processing_requires_unread_messages(idle):
  {==}

def Laws.manual_processing_never_targets_a_moved_task(unread, idle):
  {==}

def Laws.manual_processing_never_queues_another_run():
  {==}

def Laws.move_into_project_requires_confirm(from_g, busy):
  match from_g busy:
    case _ True{}:
      {==}
    case Proj.NoGroup{} False{}:
      {==}
    case Proj.PlainGroup{} False{}:
      {==}
    case Proj.ProjectGroup{} False{}:
      {==}

def Laws.move_out_of_project_requires_confirm(to_g, busy):
  match to_g busy:
    case _ True{}:
      {==}
    case Proj.NoGroup{} False{}:
      {==}
    case Proj.PlainGroup{} False{}:
      {==}
    case Proj.ProjectGroup{} False{}:
      {==}

def Laws.lead_never_sorts_into_project():
  {==}

def Laws.reorganize_never_moves_from_project(to_g):
  match to_g:
    case Proj.NoGroup{}:
      {==}
    case Proj.PlainGroup{}:
      {==}
    case Proj.ProjectGroup{}:
      {==}

def Laws.reorganize_never_moves_into_project(from_g):
  match from_g:
    case Proj.NoGroup{}:
      {==}
    case Proj.PlainGroup{}:
      {==}
    case Proj.ProjectGroup{}:
      {==}

def Laws.reorganize_never_renames_project():
  {==}

def Laws.new_topic_never_joins_project():
  {==}

def Laws.scheduled_new_chat_never_joins_project():
  {==}

def Laws.agent_never_overwrites_user_owned_field():
  {==}

def Laws.agent_reply_never_sets_depends():
  {==}

def Laws.depends_never_closes_loop(p, w):
  match p:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.depends_only_within_project(l, w):
  {==}

def Laws.depends_bounded(p, l):
  match p l:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.depends_never_targets_discovery(p, l, w):
  match p l w:
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} False{}:
      {==}
    case True{} False{} True{}:
      {==}

def Laws.leaving_task_drops_its_depends(other, kept):
  {==}

def Laws.leaving_prerequisite_drops_depends(other, kept):
  match other:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.plain_group_drops_depends(a, b):
  match a b:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.reviewed_task_message_held():
  {==}

def Laws.message_to_user_never_held(m):
  match m:
    case Proj.ReviewManual{}:
      {==}
    case Proj.ReviewAuto{}:
      {==}

def Laws.auto_review_never_holds(u):
  {==}

def Laws.discovery_chat_never_holds_message(m, u):
  {==}

def Laws.held_message_never_read():
  {==}

def Laws.agent_never_approves_task():
  {==}

def Laws.unsettled_run_end_does_nothing(m, h):
  match m:
    case Proj.ReviewManual{}:
      {==}
    case Proj.ReviewAuto{}:
      {==}

def Laws.handed_back_run_end_does_nothing(m, s):
  match m s:
    case Proj.ReviewManual{} True{}:
      {==}
    case Proj.ReviewManual{} False{}:
      {==}
    case Proj.ReviewAuto{} True{}:
      {==}
    case Proj.ReviewAuto{} False{}:
      {==}

def Laws.reviewed_run_end_never_releases(s, h):
  match s h:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.settled_reviewed_task_asks_for_review():
  {==}

def Laws.discovery_chat_never_asks_for_review_or_releases(m, s, h):
  {==}

def Laws.unshared_auto_task_never_releases(s, h, d):
  match s h d:
    case _ _ True{}:
      {==}
    case False{} _ False{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} False{}:
      {==}

def Laws.settled_unshared_auto_task_hands_back():
  {==}

def Laws.handed_back_task_never_finished(s):
  match s:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.opening_never_starts_before_its_dependencies():
  {==}

def Laws.opening_waits_for_handed_back_dependency(s):
  match s:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.failed_opening_not_auto_retried_silently(w):
  match w:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.user_always_retries_failed_opening(w, f, r):
  match w f r:
    case True{} _ _:
      {==}
    case False{} False{} _:
      {==}
    case False{} True{} True{}:
      {==}
    case False{} True{} False{}:
      {==}

def Laws.silent_last_job_checks_task_end():
  {==}

def Laws.busy_chat_job_end_never_checks_task_end(rem, w):
  {==}

def Laws.remaining_jobs_never_check_task_end(rep, w):
  match rep:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.no_dependents_never_stalled_blocker(a, e, s, r):
  {==}

def Laws.active_or_decided_never_stalled_blocker(e, s, r):
  {==}

def Laws.errored_upstream_with_dependents_is_stalled(s, r):
  {==}

def Laws.unnamed_expect_reply_always_ignored(c):
  {==}

def Laws.cyclic_expect_reply_never_opens():
  {==}

def Laws.reply_cycle_agent_wake_hands_back(n):
  {==}

def Laws.non_cyclic_agent_wake_not_blocked(n):
  {==}

def Laws.newer_agent_reply_cycle_never_piggybacks_user_wake(c):
  {==}

def Laws.user_wake_without_newer_cycle_not_blocked(c):
  {==}

def Laws.idle_done_task_with_awaiting_replies_is_stalled(d):
  match d:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.active_or_decided_never_stalled_with_replies(d, w, e, s, r):
  match d w:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.unfinished_reply_applies_no_block(w, b):
  {==}

def Laws.stray_block_never_applied(f, b):
  match f:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.block_past_reply_limit_never_applied(f, w):
  match f w:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.whole_block_applied():
  {==}

def Laws.too_long_message_never_sent(t, a):
  match t a:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.unaddressed_message_never_sent(t, c):
  match t:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.empty_message_never_sent(a, c):
  {==}

def Laws.whole_addressed_message_sent():
  {==}

def Laws.unapplied_block_sends_no_message(m):
  {==}

def Laws.applied_sent_message_goes():
  {==}

def Laws.undone_block_always_heard(asked, repaired, again):
  match asked repaired again:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}

def Laws.refused_block_line_never_withdrawn(p):
  {==}

def Laws.stray_line_kept_without_pass(s):
  match s:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.undone_again_always_told(a, r, f):
  match a r f:
    case False{} _ True{}:
      {==}
    case False{} _ False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case True{} True{} _:
      {==}

def Laws.project_chat_never_writes_root():
  {==}

def Laws.lead_never_writes_project_goal():
  {==}

def Laws.agent_reply_never_writes_project_goal():
  {==}

def Laws.discovery_synthesis_never_writes_project_goal():
  {==}

def Laws.stale_version_adjustment_never_writes_project_goal(selected, targets_current):
  {==}

def Laws.unselected_adjustment_never_writes_project_goal(current_version, targets_current):
  match current_version:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.stale_target_adjustment_never_writes_project_goal(selected):
  match selected:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.approved_current_adjustment_writes_project_goal():
  {==}

def Laws.project_folder_unreadable_unprotected(r, s, w):
  match r s w:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}

def Laws.project_folder_unreadable_when_spelled_only(r, p, w):
  match r p w:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}

def Laws.project_folder_unreadable_when_kept_whole(r, p, s):
  match r p s:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}

def Laws.project_chat_cwd_fixed(extra):
  match extra:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.project_chat_extra_cwds_refused(changed):
  match changed:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.project_chat_cwd_unchanged_allowed():
  {==}

def Laws.secret_segment_detected_anywhere(pre, post):
  match pre:
    case Nil{}:
      {==}
    case Con{Proj.SecretSeg{}, _}:
      {==}
    case Con{Proj.NormalSeg{}, tail}:
      Laws.secret_segment_detected_anywhere(tail, post)

def Laws.share_preserves_project_and_membership():
  {==}

def Laws.agent_share_never_bypasses_secret(force, busy, conflict):
  match force:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.user_share_without_force_refuses_secret(busy, conflict):
  {==}

def Laws.broadcast_never_wakes(by_user, w, r, p, q, s, h, t):
  {==}

def Laws.pending_user_request_survives_history_pruning(within):
  {==}

def Laws.handled_user_request_follows_history_limit(within):
  {==}

def Laws.user_address_never_wakes_a_thread(by_user, w, r, p, q, s, h, t):
  {==}

def Laws.consumed_user_wake_cannot_bypass_the_cap():
  {==}

def Laws.fresh_user_message_wakes_an_idle_task_at_any_count(w, h):
  {==}

def Laws.agent_wake_bounded_at_three(extra, r, p, q, s, h, t):
  match extra h:
    case _ True{}:
      {==}
    case 0n False{}:
      {==}
    case 1n+_ False{}:
      {==}

def Laws.handed_back_task_never_wakes_by_itself(w, r, p, q, s, t):
  {==}

def Laws.job_wake_never_resets_task_wakes(rest):
  {==}

def Laws.autofix_never_resets_task_wakes(rest):
  {==}

def Laws.failed_family_move_mutates_nothing():
  {==}

def Laws.ordinary_run_never_reads_goal_copy(same):
  {==}

def Laws.other_slot_never_reads_goal_copy(reader):
  and_false_r(reader)

def Laws.other_member_never_reads_goal_copy(owned, same_generation):
  and_false_r(owned)

def Laws.unowned_run_shares_no_goal_slot(same_owner, same_generation):
  {==}

def Laws.new_server_shares_no_goal_slot(owned, same_owner):
  match owned same_owner:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.member_keeps_its_goal_slot():
  {==}

def Laws.scan_never_leaves_a_match_out(within, ok, covered):
  match within ok:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.scan_past_limits_protects_whole(ok, gone, matches, covered):
  {==}

def Laws.scan_unreadable_folder_protected_whole(matches, covered):
  {==}

def Laws.scan_read_folder_keeps_plain_files_readable(gone):
  {==}

def Laws.rollback_preserves_the_original_file(original, staged):
  {==}

def Laws.committed_import_keeps_the_staged_file(original, staged):
  {==}

def Laws.invalid_goal_never_inits_project_root(fv, rc, ir):
  {==}

def Laws.invalid_goal_files_never_init_project_root(gv, rc, ir):
  and_false_r(gv)

def Laws.conflicting_root_never_inits_project_root(gv, fv, ir):
  match gv:
    case False{}:
      {==}
    case True{}:
      and_false_r(fv)

# --- 3. Turn Orchestration, Steering, Passes & Pause ------------------------

def Laws.synthetic_scheduled_not_by_user():
  {==}

def Laws.synthetic_job_not_by_user():
  {==}

def Laws.synthetic_agent_task_wake_not_by_user():
  {==}

def Laws.synthetic_auto_fix_not_by_user():
  {==}

def Laws.synthetic_suggested_not_by_user():
  {==}

def Laws.task_part_prevents_pass(txt, tools, other):
  match txt tools:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.action_part_prevents_pass(txt, tools):
  match txt tools:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.steer_off_never_steers(sch, att, qe, tt, cs, mm, ch):
  {==}

def Laws.scheduled_never_steers(on, att, qe, tt, cs, mm, ch):
  and_false_r(on)

def Laws.attachments_never_steer(on, sch, qe, tt, cs, mm, ch):
  match on sch:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.nonempty_queue_never_steers(on, sch, att, tt, cs, mm, ch):
  match on sch att:
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}

def Laws.checks_hold_blocks_user_queue(stopped, waiting, paused):
  match stopped waiting paused:
    case True{} _ _:
      {==}
    case False{} False{} _:
      {==}
    case False{} True{} True{}:
      {==}
    case False{} True{} False{}:
      {==}

def Laws.busy_refuses_steps_answer(rev, wait, ans):
  {==}

def Laws.stopped_run_never_asks_again(s, u, c, m):
  {==}

def Laws.sessionless_run_never_asks_again(u, c, m):
  {==}

def Laws.unattended_run_never_asks_for_cards_alone(st, s, c):
  match st s c:
    case True{} _ _:
      {==}
    case False{} False{} _:
      {==}
    case False{} True{} True{}:
      {==}
    case False{} True{} False{}:
      {==}

def Laws.undone_block_asked_again(u, c):
  {==}

def Laws.automation_card_never_open():
  {==}

def Laws.windows_card_never_open(a):
  match a:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.asked_blocks_never_woken_before():
  {==}

def Laws.asked_blocks_woken_after(a, r):
  {==}

def Laws.finished_reply_always_woken(b, a, r):
  match b:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.unasked_reply_woken_once(r):
  {==}

def Laws.sending_message_unread(r):
  match r:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.taken_reply_unread(r, b):
  match r:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.asked_reply_unread(r):
  match r:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.review_release_waits_for_reply(r):
  match r:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.sent_message_read_when_done(s):
  match s:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.reviewed_message_read_when_done(s, t):
  match t:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.review_hold_outlasts_reply(s):
  {==}

def Laws.named_message_woken_when_read(r, s, t):
  match r:
    case True{}:
      match t:
        case True{}:
          {==}
        case False{}:
          {==}
    case False{}:
      match s:
        case True{}:
          {==}
        case False{}:
          {==}

def Laws.named_message_woken_when_reviewed_after(r, s):
  match r:
    case True{}:
      {==}
    case False{}:
      match s:
        case True{}:
          {==}
        case False{}:
          {==}

def Laws.reviewed_while_sending_woken_when_done(s):
  {==}

def Laws.reply_sends_while_wake_owed(b):
  match b:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.busy_refuses_review_again(p, q, u, l):
  {==}

def Laws.paused_refuses_review_again(b, q, u, l):
  match b:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.queued_messages_refuse_review_again(b, p, u, l):
  match b p:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.ready_review_is_never_reviewed_again(b, p, q, l):
  match b p q:
    case True{} _ _:
      {==}
    case False{} True{} _:
      {==}
    case False{} False{} False{}:
      {==}
    case False{} False{} True{}:
      {==}

def Laws.review_the_chat_went_on_from_is_never_reviewed_again(b, p, q, u):
  match b p q:
    case True{} _ _:
      {==}
    case False{} True{} _:
      {==}
    case False{} False{} False{}:
      {==}
    case False{} False{} True{}:
      and_false_r(u)

def Laws.idle_unfinished_last_review_may_be_reviewed_again():
  {==}

def Laws.auto_team_never_designs_for_schedule(auto_t, keep, ans, ment):
  match auto_t keep:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.auto_team_never_designs_for_pause_answer(auto_t, has_t, keep, sch, ment):
  match auto_t has_t keep sch:
    case False{} _ _ _:
      {==}
    case True{} False{} _ _:
      {==}
    case True{} True{} True{} _:
      {==}
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} False{} False{}:
      {==}

def Laws.busy_refuses_skill(p, q, ai, o, c, m):
  {==}

def Laws.paused_refuses_skill(b, q, ai, o, c, m):
  match b:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.queued_messages_refuse_skill(b, p, ai, o, c, m):
  match b p:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.answer_or_interrupt_refuses_skill(b, p, q, o, c, m):
  match b p q:
    case True{} _ _:
      {==}
    case False{} True{} _:
      {==}
    case False{} False{} False{}:
      {==}
    case False{} False{} True{}:
      {==}

def Laws.other_recipient_refuses_skill(b, p, q, ai, c, m):
  match b p q ai:
    case True{} _ _ _:
      {==}
    case False{} True{} _ _:
      {==}
    case False{} False{} False{} _:
      {==}
    case False{} False{} True{} True{}:
      {==}
    case False{} False{} True{} False{}:
      {==}

def Laws.skill_the_member_lacks_is_refused(b, p, q, ai, o, c):
  match b p q ai o:
    case True{} _ _ _ _:
      {==}
    case False{} True{} _ _ _:
      {==}
    case False{} False{} False{} _ _:
      {==}
    case False{} False{} True{} True{} _:
      {==}
    case False{} False{} True{} False{} True{}:
      {==}
    case False{} False{} True{} False{} False{}:
      and_false_r(c)

def Laws.idle_member_with_skill_starts_now():
  {==}

def Laws.one_member_run_never_designs(sev, auto_t, has_t, keep, sch, ans, ment):
  {==}

def Laws.several_skills_design_with_auto_team(has_t, keep, sch, ans, ment):
  {==}

def Laws.several_skills_design_a_team_set_by_hand_too(has_t, keep, sch, ans, ment):
  {==}

def Laws.one_member_run_has_one_round(n):
  {==}

def Laws.direct_run_never_hands_off(s, f):
  match s f:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.member_given_a_skill_starts_a_relay_run(m, any, l):
  match m:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.relay_with_nobody_named_starts_the_leader_alone(l):
  {==}

def Laws.member_given_a_skill_takes_part_in_any_mode(m, any):
  match m:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.run_with_nobody_mentioned_is_the_whole_team(s):
  match s:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.relay_hops_reach_the_last_member_given_a_skill(k, extra):
  match k:
    case 0n:
      {==}
    case 1n+p:
      %Laws.relay_hops_reach_the_last_member_given_a_skill(p, extra) : {1n+Orch.relay_hops(p, Nat.add(p, extra)) == 1n+_ : Nat}
      {==}

def Laws.relay_hops_keep_the_team_limit_when_it_is_enough(k, extra):
  match k:
    case 0n:
      match extra:
        case 0n:
          {==}
        case 1n+_:
          {==}
    case 1n+p:
      %Laws.relay_hops_keep_the_team_limit_when_it_is_enough(p, extra) : {1n+Orch.relay_hops(Nat.add(p, extra), p) == 1n+_ : Nat}
      {==}

def Laws.stopped_or_failed_reply_leaves_a_skilled_member_to_answer():
  {==}

def Laws.finished_reply_answers_for_a_skilled_member(g, u):
  match g:
    case True{}:
      match u:
        case True{}:
          {==}
        case False{}:
          {==}
    case False{}:
      {==}

def Laws.lead_never_designs_on_save_while_a_member_waits_for_the_user(b, p, q):
  match b:
    case True{}:
      {==}
    case False{}:
      match p:
        case True{}:
          {==}
        case False{}:
          {==}

def Laws.lead_never_designs_on_save_while_messages_wait(b, p, w):
  match b:
    case True{}:
      {==}
    case False{}:
      match p:
        case True{}:
          {==}
        case False{}:
          match w:
            case True{}:
              {==}
            case False{}:
              {==}

def Laws.lead_never_designs_on_save_while_the_team_replies(p, w, q):
  {==}

def Laws.lead_never_designs_on_save_while_a_design_waits(b, w, q):
  match b:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.lead_designs_on_save_when_nothing_waits():
  {==}

def Laws.picked_skill_run_is_direct(r, pd):
  {==}

def Laws.resumed_direct_run_stays_direct(ps):
  match ps:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.answered_askers_go_on(d):
  {==}

def Laws.skipped_direct_member_goes_on_alone():
  {==}

def Laws.skipped_team_askers_wait():
  {==}

def Laws.recovery_never_after_stop(k, s, c, r, rl, w, wl, f):
  {==}

def Laws.recovery_never_says_twice(k, a, r, rl, w, wl, f):
  match a:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.recovery_never_for_unknown_errors(a, s, c, r, rl, w, wl, f):
  match a s c:
    case True{} _ _:
      {==}
    case False{} True{} True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} False{} _:
      {==}

# Helper: a move or nothing is never a retry.
def never_retry_switch_if(b: Bool) -> {Orch.is_retry(Orch.switch_if(b)) == False{} : Bool}:
  match b:
    case True{}:
      {==}
    case False{}:
      {==}

# Helper: by the kind alone, a retry only for a kind that passes by itself.
def step_for_retries_only_what_passes(
  k: Orch.ErrorKind,
  rl: Bool,
  wl: Bool,
  f: Bool
) -> {Bool.and(Bool.not(Orch.is_retried(k)), Orch.is_retry(Orch.step_for(k, rl, wl, f))) == False{} : Bool}:
  match k:
    case Orch.KConnection{}:
      {==}
    case Orch.KOverloaded{}:
      {==}
    case Orch.KRateLimit{}:
      {==}
    case Orch.KUsageLimit{}:
      never_retry_switch_if(Bool.and(f, wl))
    case Orch.KModel{}:
      never_retry_switch_if(Bool.and(f, wl))
    case Orch.KAuth{}:
      never_retry_switch_if(Bool.and(f, wl))
    case Orch.KOther{}:
      {==}

def Laws.recovery_retries_only_what_passes(k, a, s, c, rl, wl, f):
  match a:
    case True{}:
      and_false_r(Bool.not(Orch.is_retried(k)))
    case False{}:
      match s:
        case True{}:
          match c:
            case False{}:
              and_false_r(Bool.not(Orch.is_retried(k)))
            case True{}:
              step_for_retries_only_what_passes(k, rl, wl, f)
        case False{}:
          step_for_retries_only_what_passes(k, rl, wl, f)

def no_retry_step_without_retries_left(
  k: Orch.ErrorKind,
  wl: Bool,
  f: Bool
) -> {Orch.is_retry(Orch.step_for(k, False{}, wl, f)) == False{} : Bool}:
  match k:
    case Orch.KConnection{}:
      never_retry_switch_if(Bool.and(f, wl))
    case Orch.KOverloaded{}:
      never_retry_switch_if(Bool.and(f, wl))
    case Orch.KRateLimit{}:
      never_retry_switch_if(Bool.and(f, wl))
    case Orch.KUsageLimit{}:
      never_retry_switch_if(Bool.and(f, wl))
    case Orch.KModel{}:
      never_retry_switch_if(Bool.and(f, wl))
    case Orch.KAuth{}:
      never_retry_switch_if(Bool.and(f, wl))
    case Orch.KOther{}:
      {==}

# Helper: with no retry left, never a retry, whatever else.
def no_retry_without_retries_left(
  k: Orch.ErrorKind,
  a: Bool,
  s: Bool,
  c: Bool,
  wl: Bool,
  f: Bool
) -> {Orch.is_retry(Orch.recovery_decision(k, a, s, c, False{}, wl, f)) == False{} : Bool}:
  match a:
    case True{}:
      {==}
    case False{}:
      match s:
        case True{}:
          match c:
            case False{}:
              {==}
            case True{}:
              no_retry_step_without_retries_left(k, wl, f)
        case False{}:
          no_retry_step_without_retries_left(k, wl, f)

# Helper: with a limit of 0, no retry whatever the count.
def no_retry_past_zero(
  k: Orch.ErrorKind,
  a: Bool,
  s: Bool,
  c: Bool,
  d: Nat,
  w: Nat,
  wl: Nat,
  f: Bool
) -> {Orch.is_retry(Orch.recovery_step(k, a, s, c, d, 0n, w, wl, f)) == False{} : Bool}:
  match d:
    case 0n:
      no_retry_without_retries_left(k, a, s, c, Nat.is_lt(w, wl), f)
    case 1n+_:
      no_retry_without_retries_left(k, a, s, c, Nat.is_lt(w, wl), f)

def Laws.recovery_never_retries_past_its_limit(k, a, s, c, n, d, w, wl, f):
  match n:
    case 0n:
      no_retry_past_zero(k, a, s, c, d, w, wl, f)
    case 1n+p:
      Laws.recovery_never_retries_past_its_limit(k, a, s, c, p, d, w, wl, f)

# Helper: never a move from `switch_if` without its condition, nor from a retry.
def no_switch_when(r: Bool) -> {Orch.is_switch(Orch.retry_or_switch(r, False{})) == False{} : Bool}:
  match r:
    case True{}:
      {==}
    case False{}:
      {==}

def no_switch_step(
  k: Orch.ErrorKind,
  rl: Bool,
  ok: Bool
) -> {Orch.is_switch(Orch.step_for(k, rl, ok, False{})) == False{} : Bool}:
  match k:
    case Orch.KConnection{}:
      no_switch_when(rl)
    case Orch.KOverloaded{}:
      no_switch_when(rl)
    case Orch.KRateLimit{}:
      no_switch_when(rl)
    case Orch.KUsageLimit{}:
      {==}
    case Orch.KModel{}:
      {==}
    case Orch.KAuth{}:
      {==}
    case Orch.KOther{}:
      {==}

def no_switch_step_without_switches_left(
  f: Bool,
  k: Orch.ErrorKind,
  rl: Bool
) -> {Orch.is_switch(Orch.step_for(k, rl, False{}, f)) == False{} : Bool}:
  match f:
    case False{}:
      no_switch_step(k, rl, False{})
    case True{}:
      match k:
        case Orch.KConnection{}:
          no_switch_when(rl)
        case Orch.KOverloaded{}:
          no_switch_when(rl)
        case Orch.KRateLimit{}:
          no_switch_when(rl)
        case Orch.KUsageLimit{}:
          {==}
        case Orch.KModel{}:
          {==}
        case Orch.KAuth{}:
          {==}
        case Orch.KOther{}:
          {==}

def no_switch_without_switches_left(
  k: Orch.ErrorKind,
  a: Bool,
  s: Bool,
  c: Bool,
  rl: Bool,
  f: Bool
) -> {Orch.is_switch(Orch.recovery_decision(k, a, s, c, rl, False{}, f)) == False{} : Bool}:
  match a:
    case True{}:
      {==}
    case False{}:
      match s:
        case True{}:
          match c:
            case False{}:
              {==}
            case True{}:
              no_switch_step_without_switches_left(f, k, rl)
        case False{}:
          no_switch_step_without_switches_left(f, k, rl)

# Helper: with a limit of 0, no move whatever the count.
def no_switch_past_zero(
  k: Orch.ErrorKind,
  a: Bool,
  s: Bool,
  c: Bool,
  r: Nat,
  rl: Nat,
  d: Nat,
  f: Bool
) -> {Orch.is_switch(Orch.recovery_step(k, a, s, c, r, rl, d, 0n, f)) == False{} : Bool}:
  match d:
    case 0n:
      no_switch_without_switches_left(k, a, s, c, Nat.is_lt(r, rl), f)
    case 1n+_:
      no_switch_without_switches_left(k, a, s, c, Nat.is_lt(r, rl), f)

def Laws.recovery_never_switches_past_its_limit(k, a, s, c, r, rl, n, d, f):
  match n:
    case 0n:
      no_switch_past_zero(k, a, s, c, r, rl, d, f)
    case 1n+p:
      Laws.recovery_never_switches_past_its_limit(k, a, s, c, r, rl, p, d, f)

def no_switch_without_a_fallback(
  k: Orch.ErrorKind,
  a: Bool,
  s: Bool,
  c: Bool,
  rl: Bool,
  wl: Bool
) -> {Orch.is_switch(Orch.recovery_decision(k, a, s, c, rl, wl, False{})) == False{} : Bool}:
  match a:
    case True{}:
      {==}
    case False{}:
      match s:
        case True{}:
          match c:
            case False{}:
              {==}
            case True{}:
              no_switch_step(k, rl, wl)
        case False{}:
          no_switch_step(k, rl, wl)

def Laws.recovery_never_switches_without_a_fallback(k, a, s, c, r, rl, w, wl):
  no_switch_without_a_fallback(k, a, s, c, Nat.is_lt(r, rl), Nat.is_lt(w, wl))

def Laws.recovery_retry_counts_one_retry(r, w):
  {==}

def Laws.recovery_switch_never_gives_retries_back(r, w):
  {==}

def Laws.recovery_switch_counts_one_switch(r, w):
  {==}

def Laws.recovery_never_moves_off_a_model_connection(m, n, k, mm, t):
  {==}

def Laws.recovery_never_changes_model_on_a_billed_account(c, n, k, mm):
  match c:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.recovery_never_moves_to_a_billed_account(c):
  match c:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.recovery_never_changes_a_model_of_no_known_maker_on_a_cli_of_several(c, m, n):
  match c m n:
    case True{} _ _:
      {==}
    case False{} False{} _:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} True{} True{}:
      {==}

def Laws.recovery_never_changes_a_model_it_cannot_name(c, m, k, mm):
  match c m:
    case True{} _:
      {==}
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}

def Laws.fresh_session_retry_once_a_turn(k, r, s, b):
  match r s:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.fresh_session_retry_never_after_saying_something(k, r, a, b):
  match r:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.fresh_session_retry_only_on_a_resumed_session(k, s, a, b):
  {==}

# Helper: a fresh session for no kind it is tried for is none, whatever the session, what was said and the turn.
def fresh_none(r: Bool, s: Bool, a: Bool) -> {Bool.and(r, Bool.and(Bool.not(s), Bool.and(Bool.not(a), False{}))) == False{} : Bool}:
  match r s a:
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}

def Laws.fresh_session_retry_waits_for_a_failed_retry(k, r, s, a):
  match k:
    case Orch.KConnection{}:
      fresh_none(r, s, a)
    case Orch.KOverloaded{}:
      fresh_none(r, s, a)
    case Orch.KRateLimit{}:
      fresh_none(r, s, a)
    case Orch.KUsageLimit{}:
      {==}
    case Orch.KModel{}:
      {==}
    case Orch.KAuth{}:
      {==}
    case Orch.KOther{}:
      {==}

def Laws.fresh_session_retry_never_for_a_limit_a_model_or_a_sign_in(r, s, a, b):
  match r s a:
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}

def Laws.restart_resumes_capped(n, d):
  match n:
    case 0n:
      not_lt_zero(d)
    case 1n+p:
      Laws.restart_resumes_capped(p, d)

def Laws.restart_resumes_off_at_zero(n):
  not_lt_zero(n)

# --- 4. Team Checks, Hooks & Auto-Fix ---------------------------------------

def Laws.sandbox_denial_never_team_failure():
  {==}

def Laws.timeout_never_team_failure():
  {==}

def Laws.not_run_never_blocks():
  {==}

def Laws.not_run_never_needs_fix(held):
  {==}

def Laws.error_never_triggers_autofix(on, att, p, uw, st, un):
  match on p uw st un:
    case False{} _ _ _ _:
      {==}
    case True{} True{} _ _ _:
      {==}
    case True{} False{} True{} _ _:
      {==}
    case True{} False{} False{} True{} _:
      {==}
    case True{} False{} False{} False{} True{}:
      {==}
    case True{} False{} False{} False{} False{}:
      {==}

def Laws.autofix_strictly_capped_at_three(on, s, extra, p, uw, st, un):
  match on s p uw st un:
    case False{} _ _ _ _ _:
      {==}
    case True{} _ True{} _ _ _:
      {==}
    case True{} _ False{} True{} _ _:
      {==}
    case True{} _ False{} False{} True{} _:
      {==}
    case True{} _ False{} False{} False{} True{}:
      {==}
    case True{} Chk.CheckFailed{} False{} False{} False{} False{}:
      not_lt_zero(extra)
    case True{} Chk.CheckError{} False{} False{} False{} False{}:
      {==}
    case True{} Chk.CheckPassed{} False{} False{} False{} False{}:
      {==}
    case True{} Chk.CheckNA{} False{} False{} False{} False{}:
      {==}
    case True{} Chk.CheckNotRun{} False{} False{} False{} False{}:
      {==}

def Laws.autofix_blocked_when_user_waits(on, s, att, p, st, un):
  match on p:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.config_gate_persists_until_confirmed(changed_now):
  match changed_now:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.before_hook_nonzero_denies():
  {==}

def Laws.before_hook_timeout_denies():
  {==}

def Laws.before_hook_oversize_denies():
  {==}

def Laws.parallel_apply_held_when_failed():
  {==}

# --- 5. Security: Auth, CSRF, Push, Fixed Commands & Paths ------------------

def Laws.api_write_requires_key(h, o, j, ck, ht, os):
  match h o j ck:
    case False{} _ _ _:
      {==}
    case True{} False{} _ _:
      {==}
    case True{} True{} False{} _:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} True{}:
      {==}

def Laws.browser_load_never_allows_write(c):
  match c:
    case Sec.AuthCreds{False{}, _, _, _, _, _, _}:
      {==}
    case Sec.AuthCreds{True{}, False{}, _, _, _, _, _}:
      {==}
    case Sec.AuthCreds{True{}, True{}, False{}, _, _, _, _}:
      {==}
    case Sec.AuthCreds{True{}, True{}, True{}, _, _, _, _}:
      {==}

def Laws.untrusted_host_always_rejected(r, m, o, j, ck, ky, ht, os):
  match o:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.untrusted_origin_always_rejected(r, m, h, j, ck, ky, ht, os):
  match h:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.write_without_json_always_rejected(r, h, o, ck, ky, ht, os):
  match h o:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.push_requires_https(al, cr, se, so):
  {==}

def Laws.push_requires_allowlist(hp, cr, se, so):
  and_false_r(hp)

def Laws.fixed_command_changed_pin_refused(t, pub, c, s):
  {==}

def Laws.fixed_command_publishes_requires_confirm():
  {==}

def Laws.dot_git_never_served(nul, ins, wh, reg):
  match nul ins:
    case True{} _:
      {==}
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}

def Laws.withheld_file_never_served(nul, ins, dg, reg):
  match nul ins dg:
    case True{} _ _:
      {==}
    case False{} False{} _:
      {==}
    case False{} True{} True{}:
      {==}
    case False{} True{} False{}:
      {==}

def Laws.outside_root_never_served(nul, dg, wh, reg):
  match nul:
    case True{}:
      {==}
    case False{}:
      {==}

# --- 6. Automations, Watchers, Tracked Goals & Background Jobs --------------

def Laws.schedule_without_team_skips(p, q, d, f, r, b):
  {==}

def Laws.scheduled_skill_never_queued(r, q, p):
  match r q p:
    case True{} _ _:
      {==}
    case False{} _ True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} False{} False{}:
      {==}

def Laws.replying_team_holds_scheduled_skill(q, p):
  {==}

def Laws.queued_messages_hold_scheduled_skill():
  {==}

def Laws.idle_team_takes_scheduled_skill():
  {==}

def Laws.new_chat_waits_for_its_skills_design():
  {==}

def Laws.new_chat_with_skills_never_queued(s, d):
  match s d:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.new_chat_goes_while_no_design_runs(s):
  match s:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.automation_saved_with_new_several_skills_designs_the_team():
  {==}

def Laws.automation_saved_with_one_skill_designs_nothing(s):
  {==}

def Laws.automation_saved_with_its_skills_designs_nothing_again(v):
  match v:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.automation_save_refused_while_the_lead_may_not_design_writes_nothing():
  {==}

def Laws.automation_saved_without_a_design_never_waits_on_the_lead(m):
  match m:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.paused_idle_chat_skips_schedule(q, d, f, b):
  {==}

def Laws.tracked_retry_capped_at_three(st, ext, extra, tick, failed, done_, owns, en, once):
  match st ext:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      match extra:
        case 0n:
          {==}
        case 1n+_:
          {==}

def Laws.tracked_retry_never_after_stop(ext, a, tick, failed, done_, owns, en, once):
  {==}

def Laws.tracked_retry_never_for_webhook(st, a, tick, failed, done_, owns, en, once):
  match st:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.file_watch_never_fires_on_first_check(iu, wc, tw, ch):
  {==}

def Laws.file_watch_never_fires_while_folder_in_use(fc, wc, tw, ch):
  match fc:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.job_never_starts_in_readonly(en, win, cr, cl, tr, sl):
  match en win:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.job_never_starts_on_native_windows(en, perm, cr, cl, tr, sl):
  match en:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.job_wake_never_after_stop(wq, del, w, lim):
  and_false_r(wq)

def Laws.task_wake_never_resets_job_wakes(rest):
  {==}

def Laws.autofix_never_resets_job_wakes(rest):
  {==}

# --- 7. Lead Review, Memory, Suggestions, Notifications & Publish -----------

def Laws.lead_design_never_toggles_review(cur, prop):
  {==}

def Laws.lead_review_skipped_when_stopped(on, nr, p, q, d):
  match on nr:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.lead_review_skipped_when_paused(on, nr, s, q, d):
  match on nr s:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}

def Laws.agent_never_deletes_memory(au, pu):
  {==}

def Laws.agent_never_edits_user_memory(pu):
  {==}

def Laws.agent_never_edits_pinned_memory(au):
  match au:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.suggestion_without_safe_edit_is_readonly_deny(hf):
  match hf:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.stopped_reply_without_new_need_never_alerts(init, nr):
  match init nr:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.initial_snapshot_without_need_never_alerts(nr, re):
  {==}

def Laws.chat_made_since_last_look_alerts_its_reply(rc):
  {==}

def Laws.branch_made_since_last_look_copied_no_reply(mk, hr):
  match mk hr:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.no_reply_is_no_new_reply(mk, br, rc):
  match mk br:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.hand_back_note_waits_for_the_user(rest):
  {==}

def Laws.message_or_reply_ends_the_hand_back(rest):
  {==}

def Laws.relay_note_keeps_the_hand_back(rest):
  {==}

def Laws.no_hand_back_without_its_note():
  {==}

def Laws.idle_hand_back_needs_the_user():
  {==}

def Laws.idle_policy_handoff_needs_the_user(h):
  {==}

def Laws.hand_back_needs_nothing_while_the_team_works(a, b, p, h):
  {==}

def Laws.approval_comes_before_a_hand_back(c, a, b, p, h, r):
  {==}

def Laws.confirm_team_needs_the_user(r, a, b, p, h):
  {==}

def Laws.question_comes_before_a_hand_back(b, p, h):
  {==}

def Laws.job_end_waits_after_hand_back():
  {==}

def Laws.auto_fix_message_waits_after_hand_back():
  {==}

def Laws.agent_wake_waits_after_hand_back():
  {==}

def Laws.user_message_goes_on_after_hand_back(h):
  match h:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.nothing_waits_without_a_hand_back(o):
  match o:
    case Perm.OriginHuman{}:
      {==}
    case Perm.OriginScheduled{}:
      {==}
    case Perm.OriginJobWake{}:
      {==}
    case Perm.OriginAutoFix{}:
      {==}
    case Perm.OriginAgentTaskWake{}:
      {==}
    case Perm.OriginUserTaskWake{}:
      {==}
    case Perm.OriginSuggested{}:
      {==}
    case Perm.OriginCardAnswer{}:
      {==}
    case Perm.OriginUiReply{}:
      {==}

def Laws.auto_fix_never_starts_after_hand_back(on, s, att, lim, p, uw, st, un):
  {==}

def Laws.auto_fix_gives_up_once(on, s, att, lim, p, uw, st, un):
  {==}

def Laws.auto_fix_never_gives_up_below_the_cap(on, s, p, uw, st, un, h):
  match h:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.auto_fix_never_starts_at_the_cap(on, s, p, uw, st, un, h):
  match h:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.auto_fix_starts_below_the_cap():
  {==}

def Laws.auto_fix_gives_up_at_the_cap():
  {==}

def Laws.error_never_gives_up(h, on, p, uw, st, un):
  match h on p uw st un:
    case True{} _ _ _ _ _:
      {==}
    case False{} False{} _ _ _ _:
      {==}
    case False{} True{} True{} _ _ _:
      {==}
    case False{} True{} False{} True{} _ _:
      {==}
    case False{} True{} False{} False{} True{} _:
      {==}
    case False{} True{} False{} False{} False{} True{}:
      {==}
    case False{} True{} False{} False{} False{} False{}:
      {==}

def Laws.pending_hand_back_kept_while_stopping(s, h, w, l):
  {==}

def Laws.pending_hand_back_dropped_when_the_user_stops(h, w, l):
  {==}

def Laws.pending_hand_back_never_twice(w, l):
  {==}

def Laws.pending_hand_back_dropped_once_the_user_spoke():
  {==}

def Laws.pending_hand_back_written_at_the_limit():
  {==}

def Laws.wake_cap_hands_back_once(t, b, w, r, p, q, s, team):
  match t b:
    case Proj.ToAllThreads{} _:
      {==}
    case Proj.ToProjectUser{} _:
      {==}
    case Proj.ToThread{} True{}:
      {==}
    case Proj.ToThread{} False{}:
      {==}

def Laws.user_message_never_hands_back_at_the_cap(t, w, r, p, q, s, h, team):
  match t:
    case Proj.ToAllThreads{}:
      {==}
    case Proj.ToProjectUser{}:
      {==}
    case Proj.ToThread{}:
      {==}

def Laws.no_hand_back_below_the_wake_cap(t, b, r, p, q, s, h, team):
  match t b h:
    case Proj.ToAllThreads{} _ _:
      {==}
    case Proj.ToProjectUser{} _ _:
      {==}
    case Proj.ToThread{} True{} _:
      {==}
    case Proj.ToThread{} False{} True{}:
      {==}
    case Proj.ToThread{} False{} False{}:
      {==}

def Laws.wake_cap_hands_back_an_idle_task():
  {==}

def Laws.wake_cap_never_wakes(r, p, q, s, h, team):
  match h:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.publish_requires_confirmation(sess, snap):
  {==}

def Laws.publish_requires_unchanged_snapshot(conf, sess):
  match conf sess:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

# --- 8. Interactive Replies (Generative UI) ---------------------------------

def Laws.ui_explore_never_pauses(has_inputs):
  match has_inputs:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.ui_display_only_never_pauses(intent):
  match intent:
    case GenUi.UiExplore{}:
      {==}
    case GenUi.UiDecide{}:
      {==}
    case GenUi.UiUnspecified{}:
      {==}

def Laws.ui_decide_with_inputs_pauses():
  {==}

def Laws.ui_toggle_off_never_extracts(valid):
  {==}

def Laws.ui_answer_never_twice(ask, wait, busy, valid):
  match ask:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.ui_answer_never_when_not_waiting(ask, ans, busy, valid):
  match ask ans:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.ui_answer_never_when_busy(ask, ans, wait, valid):
  match ask ans wait:
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} False{}:
      {==}
    case True{} False{} True{}:
      {==}

def Laws.ui_answer_requires_valid_schema(ask, ans, wait, busy):
  match ask ans wait busy:
    case False{} _ _ _:
      {==}
    case True{} True{} _ _:
      {==}
    case True{} False{} False{} _:
      {==}
    case True{} False{} True{} True{}:
      {==}
    case True{} False{} True{} False{}:
      {==}

def Laws.ui_branch_clears_waiting_answer(had):
  {==}

def Laws.ui_branch_keeps_non_waiting_answer(ask):
  match ask:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.widget_bridge_never_auto_sends(action):
  match action:
    case GenUi.WidgetHeight{}:
      {==}
    case GenUi.WidgetPrefill{}:
      {==}
    case GenUi.WidgetPropose{}:
      {==}
    case GenUi.WidgetError{}:
      {==}
    case GenUi.WidgetSelect{}:
      {==}

def Laws.widget_file_rejects_non_html(root, cap):
  {==}

def Laws.widget_file_rejects_outside_root(html, cap):
  match html:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.widget_file_rejects_oversized(html, root):
  match html root:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.preview_bridge_never_auto_sends(action):
  match action:
    case GenUi.PreviewError{}:
      {==}
    case GenUi.PreviewSelect{}:
      {==}

def Laws.preview_bridge_requires_source(origin_ok):
  {==}

def Laws.preview_bridge_requires_origin(source_ok):
  match source_ok:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.preview_auto_refresh_blocks_container_read_only():
  {==}

def Laws.preview_auto_refresh_blocks_container_edit():
  {==}

def Laws.preview_auto_refresh_allows_container_full():
  {==}

def Laws.preview_auto_refresh_allows_static(perm):
  match perm:
    case Perm.ReadOnly{}:
      {==}
    case Perm.Edit{}:
      {==}
    case Perm.Full{}:
      {==}

def Laws.annotate_escape_yields_to_ime(dialogs_above, voice_rec):
  {==}

def Laws.annotate_escape_yields_to_dialog(composing, voice_rec):
  match composing:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.annotate_escape_yields_to_voice(composing, dialogs_above):
  match composing dialogs_above:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.annotate_escape_exits_when_clear():
  {==}

def Laws.annotation_screenshot_requires_png(b64, cap):
  {==}

def Laws.annotation_screenshot_requires_base64(png, cap):
  match png:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.annotation_screenshot_requires_cap(png, b64):
  match png b64:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.annotation_screenshot_valid_when_all_ok():
  {==}

def Laws.non_annotation_never_steals_attachment(img, pfx, picked):
  {==}

def Laws.non_image_never_inline_shot(msg, pfx, picked):
  match msg:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.unprefixed_image_never_inline_shot(msg, img, picked):
  match msg img:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.second_annotation_shot_stays_in_rest(msg, img, pfx):
  match msg img pfx:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.first_prefixed_annotation_shot_inlined():
  {==}

# --- 9. Meeting Notes & Voice Input (Local / Cloud) -------------------------

def Laws.meeting_single_recording_lock():
  {==}

def Laws.meeting_lease_expiry_pauses_recording(sil):
  {==}

def Laws.meeting_silence_timeout_ends_recording():
  {==}

def Laws.meeting_paused_never_expires_on_lease(exp, sil):
  {==}

def Laws.meeting_tool_scoped_to_conversation(has):
  {==}

def Laws.meeting_audio_refused_at_segment_limit(st):
  match st:
    case Feat.MeetPrep{}:
      {==}
    case Feat.MeetRecording{}:
      {==}
    case Feat.MeetPaused{}:
      {==}
    case Feat.MeetEnded{}:
      {==}

def Laws.meeting_audio_refused_in_prep_and_ended(lim):
  {==}

def Laws.meeting_audio_refused_when_ended(lim):
  {==}

def Laws.meeting_audio_allowed_while_paused_flush():
  {==}

def Laws.meeting_summary_instructions_require_string(non_blank):
  {==}

def Laws.meeting_summary_instructions_require_non_blank(is_str):
  match is_str:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.meeting_summary_instructions_included_when_present():
  {==}

def Laws.meeting_summary_keeps_opening_marker(tmpl, runner, is_str, non_blank):
  {==}

def Laws.meeting_summary_lead_never_gets_team_format_note(tmpl):
  match tmpl:
    case Feat.SumAuto{}:
      {==}
    case Feat.SumOnepage{}:
      {==}
    case Feat.SumDecisions{}:
      {==}
    case Feat.SumClient{}:
      {==}

def Laws.transcript_upload_rejects_unsupported_type(within_limit, is_bin, has_seg):
  {==}

def Laws.transcript_upload_rejects_oversized(is_bin, has_seg):
  {==}

def Laws.transcript_upload_rejects_binary(has_seg):
  {==}

def Laws.transcript_upload_rejects_empty():
  {==}

def Laws.transcript_upload_accepts_valid():
  {==}

def Laws.voice_cloud_ready_without_local_engine():
  {==}

def Laws.voice_cloud_requires_backend(le, lm, cm):
  {==}

def Laws.voice_cloud_requires_model(le, lm, cb):
  match cb:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.voice_cloud_explicit_transcriptions_overrides(mh, mm):
  {==}

def Laws.voice_cloud_explicit_chat_audio_overrides(mh, mm):
  {==}

def Laws.voice_cloud_multimodal_host_auto_uses_chat_audio(mm):
  {==}

def Laws.voice_prebuilt_always_downloads(plat, hb):
  match plat:
    case Feat.VoiceMac{}:
      {==}
    case Feat.VoiceOtherOs{}:
      {==}

def Laws.voice_macos_falls_back_to_homebrew():
  {==}

def Laws.voice_macos_without_prebuilt_or_brew_is_none():
  {==}

def Laws.voice_non_macos_never_uses_homebrew(hb):
  {==}

# --- 10. Labs: CodeAct / RLM & Decision Model -------------------------------

def Laws.lab_tools_off_never_runs(nw, sb, ht):
  {==}

def Laws.lab_tools_refused_on_native_windows(mode, sb, ht):
  match mode:
    case Feat.LabOff{}:
      {==}
    case Feat.LabCodeAct{}:
      {==}
    case Feat.LabRlm{}:
      {==}

def Laws.lab_tools_refused_without_sandbox(mode, nw, ht):
  match mode nw:
    case Feat.LabOff{} _:
      {==}
    case Feat.LabCodeAct{} True{}:
      {==}
    case Feat.LabCodeAct{} False{}:
      {==}
    case Feat.LabRlm{} True{}:
      {==}
    case Feat.LabRlm{} False{}:
      {==}

def Laws.run_code_always_sandboxed_even_in_full_access(perm):
  match perm:
    case Perm.ReadOnly{}:
      {==}
    case Perm.Edit{}:
      {==}
    case Perm.Full{}:
      {==}

def Laws.rlm_never_accepts_non_toolless_cli(cfg):
  {==}

def Laws.decision_off_always_escalates(g, u, o, a, ab, c):
  {==}

def Laws.decision_gate_off_always_escalates(b, u, o, a, ab, c):
  match b:
    case Feat.DecOff{}:
      {==}
    case Feat.DecSystemOne{}:
      {==}

def Laws.decision_own_relay_port_blocked(b, g, u, a, ab, c):
  match b g u:
    case Feat.DecOff{} _ _:
      {==}
    case Feat.DecSystemOne{} False{} _:
      {==}
    case Feat.DecSystemOne{} True{} False{}:
      {==}
    case Feat.DecSystemOne{} True{} True{}:
      {==}

def Laws.decision_abstain_always_escalates(b, g, u, o, a, c):
  match b g u o a:
    case Feat.DecOff{} _ _ _ _:
      {==}
    case Feat.DecSystemOne{} False{} _ _ _:
      {==}
    case Feat.DecSystemOne{} True{} False{} _ _:
      {==}
    case Feat.DecSystemOne{} True{} True{} True{} _:
      {==}
    case Feat.DecSystemOne{} True{} True{} False{} False{}:
      {==}
    case Feat.DecSystemOne{} True{} True{} False{} True{}:
      {==}

def Laws.decision_low_confidence_always_escalates(b, g, u, o, a, ab):
  match b g u o a ab:
    case Feat.DecOff{} _ _ _ _ _:
      {==}
    case Feat.DecSystemOne{} False{} _ _ _ _:
      {==}
    case Feat.DecSystemOne{} True{} False{} _ _ _:
      {==}
    case Feat.DecSystemOne{} True{} True{} True{} _ _:
      {==}
    case Feat.DecSystemOne{} True{} True{} False{} False{} _:
      {==}
    case Feat.DecSystemOne{} True{} True{} False{} True{} True{}:
      {==}
    case Feat.DecSystemOne{} True{} True{} False{} True{} False{}:
      {==}

def Laws.decision_approval_never_approves_outside_sandbox(g, a, s):
  match g:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.decision_approval_requires_safe_true(g, os, a):
  match g os a:
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} False{}:
      {==}
    case True{} False{} True{}:
      {==}

def Laws.decision_lead_review_never_skips_with_changed_files(g, fc, sk):
  match g:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.decision_lead_review_never_skips_with_failed_checks(g, cf, sk):
  match g cf:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.decision_round_never_stops_on_round_one(g, cv):
  match g:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.decision_gpu_recommends_winnow():
  {==}

def Laws.decision_cpu_recommends_laya_auto():
  {==}

# --- 11. Focus Reading ------------------------------------------------------

def Laws.focus_off_never_folds(l, w, fl, fa, o, m):
  {==}

def Laws.focus_live_reply_never_folds(f, w, fl, fa, o, m):
  match f:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.focus_waiting_reply_never_folds(f, l, fl, fa, o, m):
  match f l:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.focus_reply_answered_later_never_folds(f, l, wa, fl, fa, o, m):
  match f l wa:
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}

def Laws.focus_flagged_reply_never_folds(f, l, w, fa, o, m):
  match f l w:
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}

def Laws.focus_failed_reply_never_folds(f, l, w, fl, o, m):
  match f l w fl:
    case False{} _ _ _:
      {==}
    case True{} True{} _ _:
      {==}
    case True{} False{} True{} _:
      {==}
    case True{} False{} False{} True{}:
      {==}
    case True{} False{} False{} False{}:
      {==}

def Laws.focus_opened_reply_stays_open(f, l, w, fl, fa, m):
  match f l w fl fa:
    case False{} _ _ _ _:
      {==}
    case True{} True{} _ _ _:
      {==}
    case True{} False{} True{} _ _:
      {==}
    case True{} False{} False{} True{} _:
      {==}
    case True{} False{} False{} False{} True{}:
      {==}
    case True{} False{} False{} False{} False{}:
      {==}

def Laws.focus_nothing_more_never_folds(f, l, w, fl, fa, o):
  match f l w fl fa o:
    case False{} _ _ _ _ _:
      {==}
    case True{} True{} _ _ _ _:
      {==}
    case True{} False{} True{} _ _ _:
      {==}
    case True{} False{} False{} True{} _ _:
      {==}
    case True{} False{} False{} False{} True{} _:
      {==}
    case True{} False{} False{} False{} False{} True{}:
      {==}
    case True{} False{} False{} False{} False{} False{}:
      {==}

def Laws.focus_cards_that_ask_never_hidden(folds, answer):
  match folds:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.focus_notes_never_hidden(folds, answer):
  match folds:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.focus_answer_never_hidden(folds):
  match folds:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.focus_unfolded_reply_hides_nothing(kind, answer):
  {==}

def Laws.focus_notable_approvals_never_hidden(folds, answer):
  match folds:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.focus_routine_approvals_fold_as_detail(answer):
  {==}

def Laws.approval_live_pending_splits_activity():
  {==}

def Laws.approval_finished_never_pending(status):
  match status:
    case Focus.StatusPending{}:
      {==}
    case Focus.StatusAllowed{}:
      {==}
    case Focus.StatusDenied{}:
      {==}
    case Focus.StatusWithdrawn{}:
      {==}
    case Focus.StatusExpired{}:
      {==}

def Laws.approval_allowed_never_splits_activity(live):
  {==}

def Laws.approval_denied_never_splits_activity(live):
  {==}

def Laws.approval_withdrawn_never_splits_activity(live):
  {==}

def Laws.approval_expired_never_splits_activity(live):
  {==}

def Laws.approval_denied_always_notable(live, auto, rev, always):
  {==}

def Laws.approval_withdrawn_always_notable(live, auto, rev, always):
  {==}

def Laws.approval_expired_always_notable(live, auto, rev, always):
  {==}

def Laws.approval_dead_pending_expires_notable(auto, rev, always):
  {==}

def Laws.approval_allowed_never_notable(live, auto, rev, always):
  match auto:
    case True{}:
      {==}
    case False{}:
      match rev:
        case True{}:
          {==}
        case False{}:
          match always:
            case True{}:
              {==}
            case False{}:
              {==}

def Laws.approval_display_empty():
  {==}

def Laws.approval_display_inline():
  {==}

def Laws.approval_display_group(k):
  {==}

def Laws.focus_decisions_always_listed(running):
  {==}

def Laws.focus_lists_only_what_waits(kind, running):
  match kind running:
    case Focus.NeedDecision{} _:
      {==}
    case Focus.NeedAnswer{} False{}:
      {==}
    case Focus.NeedAnswer{} True{}:
      {==}

def Laws.focus_review_summary_only_from_lead_review(s):
  {==}

def Laws.focus_joined_message_never_starts_round():
  {==}

def Laws.focus_question_starts_round():
  {==}

def Laws.focus_reply_never_starts_round():
  {==}

def Laws.focus_read_only_in_front(e, n):
  {==}

def Laws.focus_read_only_at_the_end(v, n):
  match v:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.focus_read_never_moves_back(v, e):
  match v e:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.focus_reading_end_only_for_the_latest_review(a):
  {==}

def Laws.focus_reading_end_only_where_the_digest_is(l):
  match l:
    case False{}:
      {==}
    case True{}:
      {==}

# --- 12. Lead Member Agent Config Isolation & Safety ------------------------

def Laws.member_run_never_uses_lead_custom(has_lead_custom, forced_all_off):
  {==}

def Laws.lead_forced_all_off_overrides_custom(has_lead_custom):
  match has_lead_custom:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.lead_without_custom_inherits_account():
  {==}

def Laws.lead_with_custom_uses_lead_config():
  {==}

def Laws.forced_all_off_forbids_subagents(perm, full_access_only, requested_on):
  {==}

def Laws.lead_readonly_forbids_full_access_only_subagents(source, requested_on):
  match source:
    case Feat.SourceAccount{}:
      {==}
    case Feat.SourceLeadCustom{}:
      {==}
    case Feat.SourceForcedAllOff{}:
      {==}

def Laws.lead_edit_forbids_full_access_only_subagents(source, requested_on):
  match source:
    case Feat.SourceAccount{}:
      {==}
    case Feat.SourceLeadCustom{}:
      {==}
    case Feat.SourceForcedAllOff{}:
      {==}

def Laws.suggestions_leave_out_all_whatever_the_lead_config(has_lead_custom):
  match has_lead_custom:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.data_drafts_leave_out_all_whatever_the_lead_config(has_lead_custom):
  match has_lead_custom:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.project_folder_drafts_leave_out_all_whatever_the_lead_config(has_lead_custom):
  match has_lead_custom:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.forced_all_off_forbids_workflows(may_turn_on, perm, full_access_only, requested_on):
  {==}

def Laws.background_design_never_turns_workflows_on(source, perm, full_access_only, requested_on):
  match source:
    case Feat.SourceAccount{}:
      {==}
    case Feat.SourceLeadCustom{}:
      {==}
    case Feat.SourceForcedAllOff{}:
      {==}

def Laws.background_review_never_turns_workflows_on(source, perm, full_access_only, requested_on):
  match source:
    case Feat.SourceAccount{}:
      {==}
    case Feat.SourceLeadCustom{}:
      {==}
    case Feat.SourceForcedAllOff{}:
      {==}

def Laws.background_approve_never_turns_workflows_on(source, perm, full_access_only, requested_on):
  match source:
    case Feat.SourceAccount{}:
      {==}
    case Feat.SourceLeadCustom{}:
      {==}
    case Feat.SourceForcedAllOff{}:
      {==}

def Laws.background_name_never_turns_workflows_on(source, perm, full_access_only, requested_on):
  match source:
    case Feat.SourceAccount{}:
      {==}
    case Feat.SourceLeadCustom{}:
      {==}
    case Feat.SourceForcedAllOff{}:
      {==}

def Laws.background_tidy_never_turns_workflows_on(source, perm, full_access_only, requested_on):
  match source:
    case Feat.SourceAccount{}:
      {==}
    case Feat.SourceLeadCustom{}:
      {==}
    case Feat.SourceForcedAllOff{}:
      {==}

def Laws.background_draft_never_turns_workflows_on(source, perm, full_access_only, requested_on):
  match source:
    case Feat.SourceAccount{}:
      {==}
    case Feat.SourceLeadCustom{}:
      {==}
    case Feat.SourceForcedAllOff{}:
      {==}

def Laws.the_doctor_turns_workflows_on_as_asked_with_full_access(source_custom, full_access_only, requested_on):
  match source_custom full_access_only:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.readonly_forbids_full_access_only_workflows(source, may_turn_on, requested_on):
  match source may_turn_on:
    case Feat.SourceAccount{} False{}:
      {==}
    case Feat.SourceAccount{} True{}:
      {==}
    case Feat.SourceLeadCustom{} False{}:
      {==}
    case Feat.SourceLeadCustom{} True{}:
      {==}
    case Feat.SourceForcedAllOff{} _:
      {==}

def Laws.edit_forbids_full_access_only_workflows(source, may_turn_on, requested_on):
  match source may_turn_on:
    case Feat.SourceAccount{} False{}:
      {==}
    case Feat.SourceAccount{} True{}:
      {==}
    case Feat.SourceLeadCustom{} False{}:
      {==}
    case Feat.SourceLeadCustom{} True{}:
      {==}
    case Feat.SourceForcedAllOff{} _:
      {==}

def Laws.ultracode_needs_workflows(requested_on):
  {==}

# --- 13. Durable runs (docs/proposals/durable-runs.md, bend/durable.bend) ----

def Laws.durable_completed_is_absorbing(to):
  {==}

def Laws.durable_failed_is_absorbing(to):
  {==}

def Laws.durable_aborted_is_absorbing(to):
  {==}

def Laws.durable_done_phase_is_final(to):
  {==}

def Laws.durable_planning_never_comes_back(from):
  match from:
    case Dur.PhasePlanning{}:
      {==}
    case Dur.PhaseTurns{}:
      {==}
    case Dur.PhaseChecks{}:
      {==}
    case Dur.PhaseAutoFix{}:
      {==}
    case Dur.PhaseLeadReview{}:
      {==}
    case Dur.PhaseDone{}:
      {==}

def Laws.durable_busy_run_settles(w, t, tl, n, c, r, l):
  {==}

def Laws.durable_waiting_user_never_carries_on(t, tl, n, c, r, l):
  {==}

def Laws.durable_tracked_run_goes_to_its_schedule(tl, n, c, r, l):
  {==}

def Laws.durable_turns_hand_back_at_limit(n, c, l):
  match l:
    case 0n:
      {==}
    case 1n+p:
      Laws.durable_turns_hand_back_at_limit(n, c, p)

def Laws.durable_turns_hand_back_when_off(n, c, r):
  match r:
    case 0n:
      {==}
    case 1n+_:
      {==}

def Laws.durable_answer_past_limit_handed_back(c, l):
  match l:
    case 0n:
      {==}
    case 1n+p:
      Laws.durable_answer_past_limit_handed_back(c, p)

def Laws.durable_auto_fix_past_limit_handed_back(c, l):
  match l:
    case 0n:
      {==}
    case 1n+p:
      Laws.durable_auto_fix_past_limit_handed_back(c, p)

def Laws.durable_drain_queue_past_limit_handed_back(c, l):
  match l:
    case 0n:
      {==}
    case 1n+p:
      Laws.durable_drain_queue_past_limit_handed_back(c, p)

def Laws.durable_nothing_left_settles(c, r, l):
  match r l:
    case 0n 0n:
      {==}
    case 0n 1n+_:
      {==}
    case 1n+_ 0n:
      {==}
    case 1n+a 1n+b:
      Laws.durable_nothing_left_settles(c, a, b)

def Laws.durable_crash_resumes_fresh(n, l):
  {==}

def Laws.durable_clean_stop_resumes_sessions(n, l):
  {==}

def Laws.durable_fired_timer_never_fires_again(wake_at, now):
  {==}

def Laws.durable_cancelled_timer_never_fires(wake_at, now):
  {==}

def Laws.durable_timer_never_fires_early(now, extra):
  match now:
    case 0n:
      {==}
    case 1n+p:
      Laws.durable_timer_never_fires_early(p, extra)

def Laws.durable_claimed_timer_never_fires(wake_at, now):
  {==}

def Laws.durable_claim_left_at_a_stop_fires_again(wake_at, now):
  {==}

def Laws.durable_start_never_revives_a_fired_timer(wake_at, now):
  {==}

def Laws.durable_start_never_revives_a_cancelled_timer(wake_at, now):
  {==}

def Laws.durable_replaced_run_always_ends(w, o):
  match w o:
    case True{} _:
      {==}
    case False{} Dur.OutcomeNone{}:
      {==}
    case False{} Dur.OutcomeCompleted{}:
      {==}
    case False{} Dur.OutcomeFailed{}:
      {==}
    case False{} Dur.OutcomeAborted{}:
      {==}

def Laws.durable_replaced_waiting_run_is_answered(o):
  {==}

def Laws.durable_handed_over_completed_run_never_cut_off():
  {==}

def Laws.durable_handed_over_failed_run_stays_failed():
  {==}

def Laws.durable_usage_wait_only_for_usage_limit(ab, mu, fut, cap):
  {==}

def Laws.durable_usage_wait_never_when_stopped(err, mu, fut, cap):
  match err:
    case Dur.ErrUsageLimit{}:
      {==}
    case Dur.ErrOther{}:
      {==}

def Laws.durable_usage_wait_at_most_once(err, ab, fut, cap):
  match err ab:
    case Dur.ErrOther{} _:
      {==}
    case Dur.ErrUsageLimit{} True{}:
      {==}
    case Dur.ErrUsageLimit{} False{}:
      {==}

def Laws.durable_usage_wait_needs_a_future_reset(err, ab, mu, cap):
  match err ab mu:
    case Dur.ErrOther{} _ _:
      {==}
    case Dur.ErrUsageLimit{} True{} _:
      {==}
    case Dur.ErrUsageLimit{} False{} True{}:
      {==}
    case Dur.ErrUsageLimit{} False{} False{}:
      {==}

def Laws.durable_usage_wait_for_a_known_reset_within_its_cap():
  {==}

def Laws.durable_usage_wait_within_its_cap(err, ab, mu, fut):
  match err ab mu:
    case Dur.ErrOther{} _ _:
      {==}
    case Dur.ErrUsageLimit{} True{} _:
      {==}
    case Dur.ErrUsageLimit{} False{} True{}:
      {==}
    case Dur.ErrUsageLimit{} False{} False{}:
      and_false_r(fut)

def Laws.durable_make_up_never_while_held(p, m, sp, t):
  match p m sp t:
    case False{} _ _ _:
      {==}
    case True{} False{} _ _:
      {==}
    case True{} True{} True{} _:
      {==}
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} False{} False{}:
      {==}

def Laws.durable_make_up_moot_once_the_member_spoke(p, m, h, t):
  match p m:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.durable_make_up_gives_up_without_tries():
  {==}

def Laws.durable_make_up_moot_once_the_reply_is_gone(m, sp, h, t):
  {==}

def Laws.durable_make_up_taken_when_free(t):
  {==}

def Laws.durable_make_up_looked_at_again_while_tries_left():
  {==}

def Laws.durable_reminder_never_after_the_answer(on, r):
  {==}

def Laws.durable_reminder_never_once_switched_off(w, r):
  and_false_r(w)

def Laws.durable_reminder_never_when_turned_off(on, w):
  match on:
    case False{}:
      and_false_r(w)
    case True{}:
      and_false_r(w)

def Laws.durable_reminder_sends_while_waiting_with_both_on():
  {==}

def Laws.durable_heartbeat_off_never_fires(w, t, p):
  {==}

def Laws.durable_heartbeat_never_while_the_user_is_waited_for(e, t, p):
  match e:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.durable_heartbeat_never_during_a_tool_call(e, w, p):
  match e w:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.durable_completed_signal_is_never_acted_on(a, m, f):
  {==}

def Laws.durable_dead_letter_signal_is_never_acted_on(a, m, f):
  {==}

def Laws.durable_signal_never_tried_past_its_limit(m, f):
  match m:
    case 0n:
      {==}
    case 1n+p:
      Laws.durable_signal_never_tried_past_its_limit(p, f)

def Laws.durable_pending_signal_never_tried_past_its_limit(m, f):
  match m:
    case 0n:
      {==}
    case 1n+p:
      Laws.durable_pending_signal_never_tried_past_its_limit(p, f)

def Laws.durable_failed_signal_tried_again_below_its_limit(m):
  {==}

def Laws.durable_signal_settled_when_its_turn_is_put_off(f, s, w):
  match f s w:
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}

def Laws.durable_signal_settled_when_stopped(f, w, p):
  match f:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.durable_signal_settled_while_the_user_is_asked(f, s, p):
  match f s:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.durable_signal_settled_with_a_run_that_did_not_fail(s, w, p):
  {==}

def Laws.durable_signal_fails_with_a_run_that_failed_alone():
  {==}

def Laws.durable_signal_of_a_begun_run_never_delivered_after_restart(h, o, a, m):
  {==}

def Laws.durable_signal_handed_over_never_delivered_after_restart(b, o, a, m):
  match b:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.durable_signal_of_a_new_chat_never_delivered_after_restart(b, h, a, m):
  match b:
    case True{}:
      {==}
    case False{}:
      match h:
        case True{}:
          {==}
        case False{}:
          {==}

# `a` tries made of `a + 1 + k`: one is left.
def durable_signal_with_a_try_left_delivered(a: Nat, k: Nat) -> {Dur.signal_by_attempts(Nat.is_lt(a, 1n+Nat.add(a, k)), False{}) == Dur.DispDeliver{} : Dur.SignalDisp}:
  match a:
    case 0n:
      {==}
    case 1n+s:
      durable_signal_with_a_try_left_delivered(s, k)

def Laws.durable_signal_never_acted_on_delivered_again_after_restart(a, k):
  durable_signal_with_a_try_left_delivered(a, k)

def Laws.durable_run_answering_one_carried_on_past_the_others_pause(n, c, r, l):
  {==}

def Laws.durable_run_in_a_paused_chat_waits_for_the_answer(t, tr, n, c, r, l):
  match t:
    case True{}:
      {==}
    case False{}:
      {==}

# Below the limit (`r` less than `r + 1 + q`): the step is taken.
def durable_step_below_limit(r: Nat, q: Nat, p: Dur.Pending) -> {True{} == Dur.takes_step(Dur.recovery_step(False{}, False{}, False{}, False{}, Dur.next_of(p), False{}, r, Nat.add(r, 1n+q))) : Bool}:
  match r:
    case 0n:
      match p:
        case Dur.PendingAnswer{}:
          {==}
        case Dur.PendingAutoFix{}:
          {==}
        case Dur.PendingDrainQueue{}:
          {==}
        case Dur.PendingResumePlanning{}:
          {==}
        case Dur.PendingResumeChecks{}:
          {==}
        case Dur.PendingResumeLeadReview{}:
          {==}
    case 1n+s:
      durable_step_below_limit(s, q, p)

# At the limit (`r` not less than `r + 0`): handed back.
def durable_step_at_limit(r: Nat, p: Dur.Pending) -> {False{} == Dur.takes_step(Dur.recovery_step(False{}, False{}, False{}, False{}, Dur.next_of(p), False{}, r, Nat.add(r, 0n))) : Bool}:
  match r:
    case 0n:
      match p:
        case Dur.PendingAnswer{}:
          {==}
        case Dur.PendingAutoFix{}:
          {==}
        case Dur.PendingDrainQueue{}:
          {==}
        case Dur.PendingResumePlanning{}:
          {==}
        case Dur.PendingResumeChecks{}:
          {==}
        case Dur.PendingResumeLeadReview{}:
          {==}
    case 1n+s:
      durable_step_at_limit(s, p)

def add_succ_right(r: Nat, +q: Nat) -> {1n+Nat.add(r, q) == Nat.add(r, 1n+q) : Nat}:
  match r:
    case 0n:
      {==}
    case 1n+ +s:
      %add_succ_right(s, q) : {1n+1n+Nat.add(s, q) == 1n+_ : Nat}
      {==}

# From `r` restarts with `k` left below the limit (`r + k`), within `1 + k + d` restarts: `k` take the step.
def durable_steps_left(+p: Dur.Pending, k: Nat, +r: Nat, +d: Nat) -> {Dur.restarts_taking_step(1n+Nat.add(k, d), Dur.next_of(p), r, Nat.add(r, k)) == k : Nat}:
  match k:
    case 0n:
      %durable_step_at_limit(r, p) : {Dur.count_if_taken(_, Dur.restarts_taking_step(d, Dur.next_of(p), 1n+r, Nat.add(r, 0n))) == 0n : Nat}
      {==}
    case 1n+ +q:
      %durable_step_below_limit(r, q, p) : {Dur.count_if_taken(_, Dur.restarts_taking_step(1n+Nat.add(q, d), Dur.next_of(p), 1n+r, Nat.add(r, 1n+q))) == 1n+q : Nat}
      %add_succ_right(r, q) : {1n+Dur.restarts_taking_step(1n+Nat.add(q, d), Dur.next_of(p), 1n+r, _) == 1n+q : Nat}
      %durable_steps_left(p, q, 1n+r, d) : {1n+Dur.restarts_taking_step(1n+Nat.add(q, d), Dur.next_of(p), 1n+r, 1n+Nat.add(r, q)) == 1n+_ : Nat}
      {==}

def Laws.durable_step_taken_as_many_times_as_the_limit(p, l, d):
  durable_steps_left(p, l, 0n, d)

def Laws.durable_check_fix_leaves_the_waiting_messages(m, n, rest):
  {==}

def Laws.durable_made_up_turn_leaves_the_waiting_messages(f, n, rest):
  match f:
    case True{}:
      {==}
    case False{}:
      {==}

# Helper: Nat.add(n, 0) is n.
def add_zero_right(n: Nat) -> {Nat.add(n, 0n) == n : Nat}:
  match n:
    case 0n:
      {==}
    case 1n+ +s:
      %add_zero_right(s) : {1n+Nat.add(s, 0n) == 1n+_ : Nat}
      {==}

# Helper: with no message left to take, the runs take none.
def taken_of_none(runs: List<&2, Bool>) -> {Dur.taken_by_runs(runs, 0n) == 0n : Nat}:
  match runs:
    case Nil{}:
      {==}
    case Con{t, rest}:
      match t:
        case True{}:
          taken_of_none(rest)
        case False{}:
          taken_of_none(rest)

def Laws.durable_waiting_messages_taken_once(n, pre, post):
  match pre:
    case Nil{}:
      %add_zero_right(n) : {Nat.add(n, Dur.taken_by_runs(post, 0n)) == _ : Nat}
      %taken_of_none(post) : {Nat.add(n, Dur.taken_by_runs(post, 0n)) == Nat.add(n, _) : Nat}
      {==}
    case Con{t, rest}:
      match t:
        case True{}:
          %add_zero_right(n) : {Nat.add(n, Dur.taken_by_runs(List.append(&2, Bool, rest, Con{True{}, post}), 0n)) == _ : Nat}
          %taken_of_none(List.append(&2, Bool, rest, Con{True{}, post})) : {Nat.add(n, Dur.taken_by_runs(List.append(&2, Bool, rest, Con{True{}, post}), 0n)) == Nat.add(n, _) : Nat}
          {==}
        case False{}:
          Laws.durable_waiting_messages_taken_once(n, rest, post)

def Laws.durable_event_tried_at_least_once(r):
  {==}

def Laws.durable_event_without_retries_given_up_at_first_failure():
  {==}

def Laws.durable_event_with_retries_tried_again_at_first_failure(r):
  {==}

def Laws.durable_signal_retry_waits_at_least_a_minute(a, f):
  match a f:
    case 0n 0n:
      {==}
    case 0n 1n+_:
      {==}
    case 1n+0n 0n:
      {==}
    case 1n+0n 1n+_:
      {==}
    case 1n+1n+_ 0n:
      {==}
    case 1n+1n+_ 1n+_:
      {==}

def Laws.durable_first_signal_retry_waits_the_set_time(f):
  {==}

# Helper: through anything but the user acting, a held chat stays held.
def quiet_keeps_hold(qs: List<&2, Dur.Quiet>) -> {Dur.hold_after(Dur.quiet_events(qs), True{}) == True{} : Bool}:
  match qs:
    case Nil{}:
      {==}
    case Con{q, rest}:
      match q:
        case Dur.QuietStop{}:
          quiet_keeps_hold(rest)
        case Dur.QuietRelay{}:
          quiet_keeps_hold(rest)
        case Dur.QuietOutdated{k}:
          quiet_keeps_hold(rest)

def Laws.durable_stop_holds_until_the_user_goes_on(pre, h, qs):
  match pre:
    case Nil{}:
      quiet_keeps_hold(qs)
    case Con{e, rest}:
      Laws.durable_stop_holds_until_the_user_goes_on(rest, Dur.stop_hold_after(h, e), qs)

def Laws.durable_stop_holds_the_chat_for_the_user(qs, p, pl, d, c, b):
  match qs:
    case Nil{}:
      {==}
    case Con{q, rest}:
      match q:
        case Dur.QuietStop{}:
          Laws.durable_stop_holds_the_chat_for_the_user(rest, p, pl, d, c, b)
        case Dur.QuietRelay{}:
          Laws.durable_stop_holds_the_chat_for_the_user(rest, p, pl, d, c, b)
        case Dur.QuietOutdated{k}:
          Laws.durable_stop_holds_the_chat_for_the_user(rest, p, pl, d, c, b)

# Helper: from a held chat with nothing started, nothing but the user acting starts anything.
def quiet_starts_nothing(qs: List<&2, Dur.Quiet>) -> {Dur.starts_from(Dur.quiet_events(qs), Dur.HoldStep{True{}, False{}}) == 0n : Nat}:
  match qs:
    case Nil{}:
      {==}
    case Con{q, rest}:
      match q:
        case Dur.QuietStop{}:
          quiet_starts_nothing(rest)
        case Dur.QuietRelay{}:
          quiet_starts_nothing(rest)
        case Dur.QuietOutdated{k}:
          quiet_starts_nothing(rest)

def Laws.durable_nothing_starts_after_a_stop_until_the_user_goes_on(h, qs):
  quiet_starts_nothing(qs)

# Helper: with no Stop but its request's own come since, the act is still the user's.
def still_the_users(ms: List<&2, Dur.Mine>, h: Bool) -> {Dur.starts_of(Dur.stop_gate(h, Dur.act_actor(Dur.UserAct{Dur.since_after(Dur.mine_events(ms), 0n)}))) == True{} : Bool}:
  match ms:
    case Nil{}:
      match h:
        case True{}:
          {==}
        case False{}:
          {==}
    case Con{m, rest}:
      match m:
        case Dur.MineOwnStop{}:
          still_the_users(rest, h)
        case Dur.MineOther{}:
          still_the_users(rest, h)

def Laws.durable_an_act_no_stop_came_after_starts(h, ms):
  still_the_users(ms, h)

# Helper: an act a Stop came after (`1 + k` of them) stays outdated, whatever comes next, its request's own Stop too.
def stays_outdated(evs: List<&2, Dur.ActEv>, k: Nat) -> {Dur.stop_gate(True{}, Dur.act_actor(Dur.UserAct{Dur.since_after(evs, 1n+k)})) == Dur.HoldStep{True{}, False{}} : Dur.HoldStep}:
  match evs:
    case Nil{}:
      {==}
    case Con{e, rest}:
      match e:
        case Dur.ActStop{}:
          stays_outdated(rest, 1n+k)
        case Dur.OwnStop{}:
          stays_outdated(rest, 1n+k)
        case Dur.ActOther{}:
          stays_outdated(rest, k)

# Helper: from any count of Stops since (`s`), a Stop of the user's among what comes outdates the act.
def outdated_by_a_stop(pre: List<&2, Dur.ActEv>, rest: List<&2, Dur.ActEv>, s: Nat) -> {Dur.stop_gate(True{}, Dur.act_actor(Dur.UserAct{Dur.since_after(Dur.with_stop(pre, rest), s)})) == Dur.HoldStep{True{}, False{}} : Dur.HoldStep}:
  match pre:
    case Nil{}:
      stays_outdated(rest, s)
    case Con{e, p}:
      match e:
        case Dur.ActStop{}:
          outdated_by_a_stop(p, rest, 1n+s)
        case Dur.OwnStop{}:
          match s:
            case 0n:
              outdated_by_a_stop(p, rest, 0n)
            case 1n+k:
              outdated_by_a_stop(p, rest, 1n+1n+k)
        case Dur.ActOther{}:
          outdated_by_a_stop(p, rest, s)

def Laws.durable_a_stop_outdates_the_act_before_it(pre, rest):
  outdated_by_a_stop(pre, rest, 0n)

# Helper: with no Stop but its request's own come since, the act lands.
def lands_while_theirs(ms: List<&2, Dur.Mine>) -> {Dur.act_fate(Dur.UserAct{Dur.since_after(Dur.mine_events(ms), 0n)}) == Dur.ActLands{} : Dur.ActFate}:
  match ms:
    case Nil{}:
      {==}
    case Con{m, rest}:
      match m:
        case Dur.MineOwnStop{}:
          lands_while_theirs(rest)
        case Dur.MineOther{}:
          lands_while_theirs(rest)

def Laws.durable_an_act_no_stop_came_after_lands(ms):
  lands_while_theirs(ms)

# Helper: an act a Stop came after (`1 + k` of them) stays refused, whatever comes next.
def refused_once_outdated(evs: List<&2, Dur.ActEv>, k: Nat) -> {Dur.act_fate(Dur.UserAct{Dur.since_after(evs, 1n+k)}) == Dur.ActRefused{} : Dur.ActFate}:
  match evs:
    case Nil{}:
      {==}
    case Con{e, rest}:
      match e:
        case Dur.ActStop{}:
          refused_once_outdated(rest, 1n+k)
        case Dur.OwnStop{}:
          refused_once_outdated(rest, 1n+k)
        case Dur.ActOther{}:
          refused_once_outdated(rest, k)

# Helper: from any count of Stops since (`s`), a Stop of the user's among what comes has the act refused.
def refused_by_a_stop(pre: List<&2, Dur.ActEv>, rest: List<&2, Dur.ActEv>, s: Nat) -> {Dur.act_fate(Dur.UserAct{Dur.since_after(Dur.with_stop(pre, rest), s)}) == Dur.ActRefused{} : Dur.ActFate}:
  match pre:
    case Nil{}:
      refused_once_outdated(rest, s)
    case Con{e, p}:
      match e:
        case Dur.ActStop{}:
          refused_by_a_stop(p, rest, 1n+s)
        case Dur.OwnStop{}:
          match s:
            case 0n:
              refused_by_a_stop(p, rest, 0n)
            case 1n+k:
              refused_by_a_stop(p, rest, 1n+1n+k)
        case Dur.ActOther{}:
          refused_by_a_stop(p, rest, s)

def Laws.durable_a_stop_refuses_the_act_before_it(pre, rest):
  refused_by_a_stop(pre, rest, 0n)

# Helper: an act a Stop came after (`1 + k` of them) does nothing, whatever comes next.
def nothing_once_outdated(evs: List<&2, Dur.ActEv>, k: Nat, st: Bool) -> {Dur.act_effects(Dur.UserAct{Dur.since_after(evs, 1n+k)}, st) == Nil{} : List<&2, Dur.HoldEvent>}:
  match evs:
    case Nil{}:
      {==}
    case Con{e, rest}:
      match e:
        case Dur.ActStop{}:
          nothing_once_outdated(rest, 1n+k, st)
        case Dur.OwnStop{}:
          nothing_once_outdated(rest, 1n+k, st)
        case Dur.ActOther{}:
          nothing_once_outdated(rest, k, st)

# Helper: from any count of Stops since (`s`), a Stop of the user's among what comes leaves the act doing nothing.
def nothing_by_a_stop(pre: List<&2, Dur.ActEv>, rest: List<&2, Dur.ActEv>, s: Nat, st: Bool) -> {Dur.act_effects(Dur.UserAct{Dur.since_after(Dur.with_stop(pre, rest), s)}, st) == Nil{} : List<&2, Dur.HoldEvent>}:
  match pre:
    case Nil{}:
      nothing_once_outdated(rest, s, st)
    case Con{e, p}:
      match e:
        case Dur.ActStop{}:
          nothing_by_a_stop(p, rest, 1n+s, st)
        case Dur.OwnStop{}:
          match s:
            case 0n:
              nothing_by_a_stop(p, rest, 0n, st)
            case 1n+k:
              nothing_by_a_stop(p, rest, 1n+1n+k, st)
        case Dur.ActOther{}:
          nothing_by_a_stop(p, rest, s, st)

def Laws.durable_an_outdated_act_does_nothing(pre, rest, s):
  nothing_by_a_stop(pre, rest, 0n, s)

# Helper: with no Stop but its request's own come since, the act does its own Stop if it asks for one, then goes as theirs.
def goes_while_theirs(ms: List<&2, Dur.Mine>, st: Bool) -> {Dur.act_effects(Dur.UserAct{Dur.since_after(Dur.mine_events(ms), 0n)}, st) == Dur.own_stop(st, Con{Dur.HoldAct{Dur.ByUser{}}, Nil{}}) : List<&2, Dur.HoldEvent>}:
  match ms:
    case Nil{}:
      {==}
    case Con{m, rest}:
      match m:
        case Dur.MineOwnStop{}:
          goes_while_theirs(rest, st)
        case Dur.MineOther{}:
          goes_while_theirs(rest, st)

def Laws.durable_the_users_act_goes_as_theirs(ms, s):
  goes_while_theirs(ms, s)

def Laws.durable_relay_work_always_lands():
  {==}

def Laws.durable_only_a_pressed_stop_counts(a, c):
  match a:
    case Dur.NoAct{}:
      {==}
    case Dur.UserAct{since}:
      match since:
        case 0n:
          match c:
            case True{}:
              {==}
            case False{}:
              {==}
        case 1n+k:
          {==}

def Laws.durable_a_press_counts_once(a, p):
  match a:
    case Dur.NoAct{}:
      {==}
    case Dur.UserAct{since}:
      match since:
        case 0n:
          {==}
        case 1n+k:
          {==}

def Laws.durable_an_outdated_act_counts_nothing(k, p, c):
  {==}

def Laws.durable_a_landing_press_counts_one():
  {==}

def Laws.durable_the_user_going_on_starts(h):
  match h:
    case True{}:
      {==}
    case False{}:
      {==}

# Helper: the user acting leaves the chat free, held or not.
def going_on_frees(h: Bool) -> {Dur.stop_hold_after(h, Dur.HoldAct{Dur.ByUser{}}) == False{} : Bool}:
  match h:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.durable_the_user_going_on_ends_the_hold(pre, h):
  match pre:
    case Nil{}:
      going_on_frees(h)
    case Con{e, rest}:
      Laws.durable_the_user_going_on_ends_the_hold(rest, Dur.stop_hold_after(h, e))

def Laws.durable_stopped_run_goes_no_further_at_restart(b, w, t, tl, n, c, r, l):
  match b:
    case True{}:
      {==}
    case False{}:
      match w:
        case True{}:
          {==}
        case False{}:
          {==}

def Laws.durable_unstopped_run_recovers_as_before(b, w, t, tl, n, c, r, l):
  match b:
    case True{}:
      {==}
    case False{}:
      match w:
        case True{}:
          {==}
        case False{}:
          {==}

def Laws.durable_claim_held_within_its_life(k, d):
  match k:
    case 0n:
      {==}
    case 1n+p:
      Laws.durable_claim_held_within_its_life(p, d)

def Laws.durable_claim_not_held_past_its_life(live, d):
  match live:
    case 0n:
      {==}
    case 1n+l:
      Laws.durable_claim_not_held_past_its_life(l, d)

def Laws.durable_stop_never_reaches_a_later_claim(stop, d, live):
  match stop:
    case 0n:
      {==}
    case 1n+p:
      Laws.durable_stop_never_reaches_a_later_claim(p, d, live)

def Laws.durable_stop_never_reaches_a_claim_let_go(made, live, d):
  match made:
    case 0n:
      Laws.durable_claim_not_held_past_its_life(live, d)
    case 1n+m:
      Laws.durable_stop_never_reaches_a_claim_let_go(m, live, d)

def Laws.durable_stop_marks_a_claim_it_finds(made, k, d):
  match made:
    case 0n:
      Laws.durable_claim_held_within_its_life(k, d)
    case 1n+m:
      Laws.durable_stop_marks_a_claim_it_finds(m, k, d)

def Laws.durable_clean_stop_never_for_a_claim_naming_no_run(made, live, at):
  {==}

def Laws.durable_clean_stop_never_reaches_a_claim_let_go(n, made, live, d):
  match n:
    case False{}:
      {==}
    case True{}:
      Laws.durable_stop_never_reaches_a_claim_let_go(made, live, d)

def Laws.durable_clean_stop_marks_a_hold_it_finds(made, k, d):
  Laws.durable_stop_marks_a_claim_it_finds(made, k, d)

def Laws.durable_attempt_record_names_each_session_with_what_it_holds(had, told, said, aside):
  match had told said aside:
    case True{} _ True{} _:
      {==}
    case True{} _ False{} _:
      {==}
    case False{} True{} True{} _:
      {==}
    case False{} True{} False{} True{}:
      {==}
    case False{} True{} False{} False{}:
      {==}
    case False{} False{} _ True{}:
      {==}
    case False{} False{} _ False{}:
      {==}

def Laws.durable_attempt_record_keeps_a_session_from_before(told, said, aside):
  {==}

def Laws.durable_attempt_record_keeps_what_a_session_from_before_held_until_the_member_speaks(told, aside):
  {==}

def Laws.durable_attempt_record_keeps_what_it_gave_a_session_from_before_the_member_spoke_in(told, aside):
  {==}

def Laws.durable_attempt_record_before_saying_anything_names_what_came_before(had, told, aside):
  match had told:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.durable_attempt_record_before_saying_anything_holds_what_came_before(had, told, aside):
  match had told:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.durable_attempt_record_keeps_a_begun_session_the_member_spoke_in(aside):
  {==}

def Laws.durable_attempt_record_keeps_what_it_gave_a_begun_session_the_member_spoke_in(aside):
  {==}

def Laws.durable_attempt_record_brings_back_a_set_aside_session_before_the_member_speaks(told):
  match told:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.durable_attempt_record_brings_back_a_set_aside_session_when_none_was_told(said):
  {==}

def Laws.durable_attempt_record_names_no_session_before_the_member_speaks_without_one_set_aside(told):
  match told:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.durable_attempt_record_names_no_session_when_none_was_told_without_one_set_aside(said):
  {==}

def Laws.durable_attempt_record_holds_the_reply_in_a_session_from_before(told, said, aside):
  {==}

def Laws.durable_attempt_record_holds_the_reply_in_a_begun_session_the_member_spoke_in(aside):
  {==}

def Laws.durable_attempt_record_holds_the_reply_in_a_set_aside_session_it_brings_back(told):
  match told:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.durable_attempt_record_never_holds_the_reply_without_a_session(told):
  match told:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.durable_attempt_record_never_holds_the_reply_when_none_was_told_without_one_set_aside(said):
  {==}

def Laws.durable_continue_as_new_never_for_a_resumed_session(en, ex):
  {==}

def Laws.durable_continue_as_new_never_when_off(fr, ex):
  match fr:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.durable_continue_as_new_for_a_fresh_session_over_the_limit():
  {==}

def Laws.durable_provider_byte_limit_never_compacts_without_cap(ex, mult):
  {==}

def Laws.durable_provider_byte_limit_never_compacts_within_cap(lim, mult):
  match lim:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.durable_provider_byte_limit_never_compacts_single_message(lim, ex):
  match lim:
    case False{}:
      {==}
    case True{}:
      match ex:
        case False{}:
          {==}
        case True{}:
          {==}

def Laws.durable_provider_byte_limit_compacts_multi_message_over_cap():
  {==}

def Laws.durable_provider_byte_action_always_fits_provider_cap(lim, ex, mult):
  match lim:
    case False{}:
      {==}
    case True{}:
      match ex:
        case False{}:
          {==}
        case True{}:
          match mult:
            case True{}:
              {==}
            case False{}:
              {==}

def Laws.durable_provider_byte_action_always_preserves_tail(lim, ex, mult):
  match lim:
    case False{}:
      {==}
    case True{}:
      match ex:
        case False{}:
          {==}
        case True{}:
          match mult:
            case True{}:
              {==}
            case False{}:
              {==}

def Laws.durable_provider_byte_action_passes_without_cap(ex, mult):
  {==}

def Laws.durable_provider_byte_action_passes_within_cap(lim, mult):
  match lim:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.durable_provider_byte_action_fits_tail_for_single_oversized_message():
  {==}

def Laws.durable_provider_byte_action_compacts_and_fits_for_multi_message_over_cap():
  {==}

# --- 14. Agent CLI Accounts, Sign-in Folders & Member Limits ----------------

def Laws.other_account_never_gets_server_sign_in():
  {==}

def Laws.default_account_keeps_server_sign_in():
  {==}

def Laws.other_cli_key_withheld_unless_passed(d):
  match d:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.endpoint_turn_never_switches_provider(k, s):
  match k s:
    case True{} Sec.SwitchOn{}:
      {==}
    case True{} Sec.SwitchOff{}:
      {==}
    case True{} Sec.SwitchAbsent{}:
      {==}
    case False{} Sec.SwitchOn{}:
      {==}
    case False{} Sec.SwitchOff{}:
      {==}
    case False{} Sec.SwitchAbsent{}:
      {==}

def Laws.user_anthropic_folder_unread_in_read_only():
  {==}

def Laws.user_anthropic_folder_unread_in_edit():
  {==}

def Laws.other_account_folder_unread_in_read_only():
  {==}

def Laws.other_account_folder_unread_in_edit():
  {==}

def Laws.own_account_folder_readable(p):
  match p:
    case Perm.ReadOnly{}:
      {==}
    case Perm.Edit{}:
      {==}
    case Perm.Full{}:
      {==}

def Laws.copilot_credit_limit_never_on_an_older_copilot():
  {==}

def Laws.copilot_turn_without_credit_limit_starts(e, c):
  match e c:
    case True{} Feat.CliVersionUnread{}:
      {==}
    case True{} Feat.CliBeforeCreditLimit{}:
      {==}
    case True{} Feat.CliKeepsCreditLimit{}:
      {==}
    case False{} Feat.CliVersionUnread{}:
      {==}
    case False{} Feat.CliBeforeCreditLimit{}:
      {==}
    case False{} Feat.CliKeepsCreditLimit{}:
      {==}

# --- 15. Immediate Safety Gates: Pre-Share Checks, Wake Authority Ceiling & Memory Governance ---

def Laws.agent_share_never_skips_failed_checks(vm, skip, conf):
  match vm skip conf:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}

def Laws.agent_share_never_confirms_check_config(blk, vm, skip, conf):
  match blk vm skip conf:
    case True{} True{} True{} True{}:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} False{} False{}:
      {==}
    case True{} False{} True{} True{}:
      {==}
    case True{} False{} True{} False{}:
      {==}
    case True{} False{} False{} True{}:
      {==}
    case True{} False{} False{} False{}:
      {==}
    case False{} True{} True{} True{}:
      {==}
    case False{} True{} True{} False{}:
      {==}
    case False{} True{} False{} True{}:
      {==}
    case False{} True{} False{} False{}:
      {==}
    case False{} False{} True{} True{}:
      {==}
    case False{} False{} True{} False{}:
      {==}
    case False{} False{} False{} True{}:
      {==}
    case False{} False{} False{} False{}:
      {==}

def Laws.stale_user_override_never_skips_failed_checks(skip, conf):
  match skip conf:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.stale_user_override_never_bypasses_check_config(blk, skip, conf):
  match blk skip conf:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}

def Laws.matched_user_override_allows_share(cc, blk, conf):
  match cc blk conf:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}

def Laws.refused_checks_share_never_writes_root():
  {==}

def Laws.refused_check_config_share_never_writes_root():
  {==}

def Laws.lower_permission_agent_never_wakes_higher_edit(hna):
  match hna:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.lower_permission_agent_never_wakes_higher_full_from_readonly(hna):
  match hna:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.lower_permission_agent_never_wakes_higher_full_from_edit(hna):
  match hna:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.newer_lower_permission_agent_never_piggybacks_on_user_board_wake_edit():
  {==}

def Laws.newer_lower_permission_agent_never_piggybacks_on_user_board_wake_full_from_readonly():
  {==}

def Laws.newer_lower_permission_agent_never_piggybacks_on_user_board_wake_full_from_edit():
  {==}

def Laws.newer_lower_permission_agent_piggyback_hands_back_idle_thread():
  {==}

def Laws.equal_permission_agent_wake_allowed(p, hna):
  match p hna:
    case Perm.ReadOnly{} True{}:
      {==}
    case Perm.ReadOnly{} False{}:
      {==}
    case Perm.Edit{} True{}:
      {==}
    case Perm.Edit{} False{}:
      {==}
    case Perm.Full{} True{}:
      {==}
    case Perm.Full{} False{}:
      {==}

def Laws.user_board_wake_always_allowed_regardless_of_permissions(r, s):
  match r s:
    case Perm.ReadOnly{} Perm.ReadOnly{}:
      {==}
    case Perm.ReadOnly{} Perm.Edit{}:
      {==}
    case Perm.ReadOnly{} Perm.Full{}:
      {==}
    case Perm.Edit{} Perm.ReadOnly{}:
      {==}
    case Perm.Edit{} Perm.Edit{}:
      {==}
    case Perm.Edit{} Perm.Full{}:
      {==}
    case Perm.Full{} Perm.ReadOnly{}:
      {==}
    case Perm.Full{} Perm.Edit{}:
      {==}
    case Perm.Full{} Perm.Full{}:
      {==}

def Laws.wake_permission_ceiling_hands_back_once(r, s, bu, hna, run, p, q, st, team):
  match r s bu hna run p q st team:
    case _ _ True{} False{} _ _ _ _ _:
      {==}
    case _ _ True{} True{} _ _ _ _ _:
      {==}
    case _ _ False{} True{} _ _ _ _ _:
      {==}
    case _ _ False{} False{} _ _ _ _ _:
      {==}

def Laws.wake_permission_ceiling_never_hands_back_for_user(r, s, run, p, q, st, hb, team):
  match r s run p q st hb team:
    case _ _ _ _ _ _ _ _:
      {==}

def Laws.user_memory_write_never_waits_for_review(sc, rev, rep):
  match sc rev rep:
    case _ _ _:
      {==}

def Laws.agent_everywhere_memory_always_waits_for_review(rev, rep):
  match rev rep:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.lead_everywhere_memory_always_waits_for_review(rev, rep):
  match rev rep:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.agent_project_memory_follows_review_setting(rev):
  match rev:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.agent_correcting_user_memory_always_waits_for_review(sc, rev):
  match sc rev:
    case Feat.ScopeProject{} True{}:
      {==}
    case Feat.ScopeProject{} False{}:
      {==}
    case Feat.ScopeEverywhere{} True{}:
      {==}
    case Feat.ScopeEverywhere{} False{}:
      {==}

# --- 16. Preview Observation, Card Evidence Integrity & Member Permissions --

def Laws.preview_observe_never_cross_conversation(t, a):
  match t a:
    case Sec.TierRead{} True{}:
      {==}
    case Sec.TierRead{} False{}:
      {==}
    case Sec.TierAct{} True{}:
      {==}
    case Sec.TierAct{} False{}:
      {==}
    case Sec.TierSend{} True{}:
      {==}
    case Sec.TierSend{} False{}:
      {==}

def Laws.preview_observe_never_mutating_act(s, a):
  match s a:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.preview_observe_never_mutating_send(s, a):
  match s a:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.preview_observe_requires_active_session(s, t):
  match s t:
    case True{} Sec.TierRead{}:
      {==}
    case True{} Sec.TierAct{}:
      {==}
    case True{} Sec.TierSend{}:
      {==}
    case False{} Sec.TierRead{}:
      {==}
    case False{} Sec.TierAct{}:
      {==}
    case False{} Sec.TierSend{}:
      {==}

def Laws.preview_observe_allows_same_conv_read_active():
  {==}

def Laws.agent_cannot_forge_verified_card():
  {==}

def Laws.agent_cannot_forge_approved_card():
  {==}

def Laws.agent_card_evidence_is_self_reported():
  {==}

def Laws.system_check_cannot_approve_card():
  {==}

def Laws.system_share_cannot_approve_card():
  {==}

def Laws.system_check_verifies_card():
  {==}

def Laws.system_share_verifies_card():
  {==}

def Laws.user_approves_card():
  {==}

def Laws.member_perm_never_exceeds_conv(c, m):
  match c m:
    case Perm.ReadOnly{} Perm.InheritConv{}:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.Full{}}:
      {==}
    case Perm.Edit{} Perm.InheritConv{}:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.Full{}}:
      {==}
    case Perm.Full{} Perm.InheritConv{}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.Full{}}:
      {==}

def Laws.member_perm_never_exceeds_own_cap(c, p):
  match c p:
    case Perm.ReadOnly{} Perm.ReadOnly{}:
      {==}
    case Perm.ReadOnly{} Perm.Edit{}:
      {==}
    case Perm.ReadOnly{} Perm.Full{}:
      {==}
    case Perm.Edit{} Perm.ReadOnly{}:
      {==}
    case Perm.Edit{} Perm.Edit{}:
      {==}
    case Perm.Edit{} Perm.Full{}:
      {==}
    case Perm.Full{} Perm.ReadOnly{}:
      {==}
    case Perm.Full{} Perm.Edit{}:
      {==}
    case Perm.Full{} Perm.Full{}:
      {==}

def Laws.member_perm_inherit_matches_conv(c):
  match c:
    case Perm.ReadOnly{}:
      {==}
    case Perm.Edit{}:
      {==}
    case Perm.Full{}:
      {==}

def Laws.member_perm_readonly_conv_always_readonly(m):
  match m:
    case Perm.InheritConv{}:
      {==}
    case Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.CapPerm{Perm.Full{}}:
      {==}

def Laws.member_perm_readonly_cap_always_readonly(c):
  match c:
    case Perm.ReadOnly{}:
      {==}
    case Perm.Edit{}:
      {==}
    case Perm.Full{}:
      {==}

def Laws.member_perm_readonly_cap_drops_auto_approvals(c):
  match c:
    case Perm.ReadOnly{}:
      {==}
    case Perm.Edit{}:
      {==}
    case Perm.Full{}:
      {==}

def Laws.member_capped_readonly_in_edit_never_inherits_allow_rules():
  {==}

def Laws.member_capped_readonly_in_full_never_inherits_allow_rules():
  {==}

def Laws.member_capped_edit_in_full_never_inherits_allow_rules():
  {==}

def Laws.member_inheriting_conv_inherits_allow_rules(c):
  match c:
    case Perm.ReadOnly{}:
      {==}
    case Perm.Edit{}:
      {==}
    case Perm.Full{}:
      {==}

def Laws.planned_member_perm_never_exceeds_conv(c, m):
  match c m:
    case Perm.ReadOnly{} Perm.InheritConv{}:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.Full{}}:
      {==}
    case Perm.Edit{} Perm.InheritConv{}:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.Full{}}:
      {==}
    case Perm.Full{} Perm.InheritConv{}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.Full{}}:
      {==}

def Laws.planned_member_perm_preserves_effective_ceiling(c, m):
  match c m:
    case Perm.ReadOnly{} Perm.InheritConv{}:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.Full{}}:
      {==}
    case Perm.Edit{} Perm.InheritConv{}:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.Full{}}:
      {==}
    case Perm.Full{} Perm.InheritConv{}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.Full{}}:
      {==}

def Laws.planned_member_perm_readonly_conv_always_inherits(m):
  match m:
    case Perm.InheritConv{}:
      {==}
    case Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.CapPerm{Perm.Full{}}:
      {==}

def Laws.planned_member_perm_edit_conv_clamps_full_to_inherit():
  {==}

def Laws.planned_member_perm_edit_conv_keeps_readonly_cap():
  {==}

def Laws.auto_team_member_perm_never_exceeds_conv(c, m):
  match c m:
    case Perm.ReadOnly{} Perm.InheritConv{}:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.Full{}}:
      {==}
    case Perm.Edit{} Perm.InheritConv{}:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.Full{}}:
      {==}
    case Perm.Full{} Perm.InheritConv{}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.Full{}}:
      {==}

def Laws.auto_team_member_perm_full_conv_always_inherits(m):
  match m:
    case Perm.InheritConv{}:
      {==}
    case Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.CapPerm{Perm.Full{}}:
      {==}

def Laws.auto_team_member_perm_edit_conv_keeps_readonly_cap():
  {==}

def Laws.member_perm_on_conv_change_readonly_to_full_clears_cap(m):
  match m:
    case Perm.InheritConv{}:
      {==}
    case Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.CapPerm{Perm.Full{}}:
      {==}

def Laws.member_perm_on_conv_change_edit_to_full_clears_cap(m):
  match m:
    case Perm.InheritConv{}:
      {==}
    case Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.CapPerm{Perm.Full{}}:
      {==}

def Laws.member_perm_on_conv_change_staying_full_keeps_manual_cap(m):
  match m:
    case Perm.InheritConv{}:
      {==}
    case Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.CapPerm{Perm.Full{}}:
      {==}

def Laws.member_perm_on_conv_change_never_exceeds_next_conv(prev, next, m):
  match prev next m:
    case Perm.ReadOnly{} Perm.ReadOnly{} Perm.InheritConv{}:
      {==}
    case Perm.ReadOnly{} Perm.ReadOnly{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.ReadOnly{} Perm.ReadOnly{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.ReadOnly{} Perm.ReadOnly{} Perm.CapPerm{Perm.Full{}}:
      {==}
    case Perm.ReadOnly{} Perm.Edit{} Perm.InheritConv{}:
      {==}
    case Perm.ReadOnly{} Perm.Edit{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.ReadOnly{} Perm.Edit{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.ReadOnly{} Perm.Edit{} Perm.CapPerm{Perm.Full{}}:
      {==}
    case Perm.ReadOnly{} Perm.Full{} Perm.InheritConv{}:
      {==}
    case Perm.ReadOnly{} Perm.Full{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.ReadOnly{} Perm.Full{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.ReadOnly{} Perm.Full{} Perm.CapPerm{Perm.Full{}}:
      {==}
    case Perm.Edit{} Perm.ReadOnly{} Perm.InheritConv{}:
      {==}
    case Perm.Edit{} Perm.ReadOnly{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.Edit{} Perm.ReadOnly{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.Edit{} Perm.ReadOnly{} Perm.CapPerm{Perm.Full{}}:
      {==}
    case Perm.Edit{} Perm.Edit{} Perm.InheritConv{}:
      {==}
    case Perm.Edit{} Perm.Edit{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.Edit{} Perm.Edit{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.Edit{} Perm.Edit{} Perm.CapPerm{Perm.Full{}}:
      {==}
    case Perm.Edit{} Perm.Full{} Perm.InheritConv{}:
      {==}
    case Perm.Edit{} Perm.Full{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.Edit{} Perm.Full{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.Edit{} Perm.Full{} Perm.CapPerm{Perm.Full{}}:
      {==}
    case Perm.Full{} Perm.ReadOnly{} Perm.InheritConv{}:
      {==}
    case Perm.Full{} Perm.ReadOnly{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.Full{} Perm.ReadOnly{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.Full{} Perm.ReadOnly{} Perm.CapPerm{Perm.Full{}}:
      {==}
    case Perm.Full{} Perm.Edit{} Perm.InheritConv{}:
      {==}
    case Perm.Full{} Perm.Edit{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.Full{} Perm.Edit{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.Full{} Perm.Edit{} Perm.CapPerm{Perm.Full{}}:
      {==}
    case Perm.Full{} Perm.Full{} Perm.InheritConv{}:
      {==}
    case Perm.Full{} Perm.Full{} Perm.CapPerm{Perm.ReadOnly{}}:
      {==}
    case Perm.Full{} Perm.Full{} Perm.CapPerm{Perm.Edit{}}:
      {==}
    case Perm.Full{} Perm.Full{} Perm.CapPerm{Perm.Full{}}:
      {==}

# --- 17. Hierarchical Soft Budgets & Proactive Auth Expiry Alerts -----------

def nat_le_refl(n: Nat) -> {BudAuth.nat_le(n, n) == True{} : Bool}:
  match n:
    case 0n:
      {==}
    case 1n+k:
      nat_le_refl(k)

def nat_min_le_left(a: Nat, b: Nat) -> {BudAuth.nat_le(BudAuth.nat_min(a, b), a) == True{} : Bool}:
  match a b:
    case 0n _:
      {==}
    case 1n+_ 0n:
      {==}
    case 1n+x 1n+y:
      nat_min_le_left(x, y)

def nat_min_step_right(a: Nat, b: Nat) -> {BudAuth.nat_le(BudAuth.nat_min(a, b), BudAuth.nat_min(a, 1n+b)) == True{} : Bool}:
  match a b:
    case 0n _:
      {==}
    case 1n+_ 0n:
      {==}
    case 1n+x 1n+y:
      nat_min_step_right(x, y)

def nat_min_rem_zero_step(a: Nat, l: Nat) -> {BudAuth.nat_le(BudAuth.nat_min(a, BudAuth.remaining_usd(l, 0n)), BudAuth.nat_min(a, 1n+l)) == True{} : Bool}:
  match l:
    case 0n:
      nat_min_step_right(a, 0n)
    case 1n+k:
      nat_min_step_right(a, 1n+k)

def nat_min_remaining_tightens(a: Nat, limit: Nat, used: Nat) -> {BudAuth.nat_le(BudAuth.nat_min(a, BudAuth.remaining_usd(limit, 1n+used)), BudAuth.nat_min(a, BudAuth.remaining_usd(limit, used))) == True{} : Bool}:
  match limit used:
    case 0n _:
      nat_le_refl(BudAuth.nat_min(a, 0n))
    case 1n+l 0n:
      nat_min_rem_zero_step(a, l)
    case 1n+l 1n+u:
      nat_min_remaining_tightens(a, l, u)

def nat_le_step(n: Nat) -> {BudAuth.nat_le(n, 1n+n) == True{} : Bool}:
  match n:
    case 0n:
      {==}
    case 1n+k:
      nat_le_step(k)

def remaining_step_le(l: Nat) -> {BudAuth.nat_le(BudAuth.remaining_usd(l, 1n), l) == True{} : Bool}:
  match l:
    case 0n:
      {==}
    case 1n+k:
      match k:
        case 0n:
          {==}
        case 1n+m:
          nat_le_step(m)

def remaining_tightens(limit: Nat, used: Nat) -> {BudAuth.nat_le(BudAuth.remaining_usd(limit, 1n+used), BudAuth.remaining_usd(limit, used)) == True{} : Bool}:
  match limit used:
    case 0n _:
      {==}
    case 1n+l 0n:
      remaining_step_le(1n+l)
    case 1n+l 1n+u:
      remaining_tightens(l, u)

def Laws.budget_conv_exceeded_stops(proj, sched):
  match proj sched:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.budget_proj_exceeded_stops(sched):
  match sched:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.budget_sched_exceeded_stops():
  {==}

def Laws.budget_all_ok_allows():
  {==}

def Laws.budget_any_exceeded_never_allows(c, p, s):
  match c p s:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}

def Laws.budget_unconfigured_scope_never_exceeds(used, limit):
  {==}

def Laws.budget_remaining_zero_at_limit(n):
  match n:
    case 0n:
      {==}
    case 1n+k:
      Laws.budget_remaining_zero_at_limit(k)

def Laws.budget_remaining_tightens_with_spend(limit, used):
  remaining_tightens(limit, used)

def Laws.budget_effective_never_exceeds_scope(scope_rem, agent_limit, spent):
  nat_min_le_left(scope_rem, BudAuth.remaining_usd(agent_limit, spent))

def Laws.budget_effective_tightens_on_retry(scope_rem, agent_limit, spent):
  nat_min_remaining_tightens(scope_rem, agent_limit, spent)

def Laws.auth_non_auth_never_alerts(fb, alerted, cd):
  match fb alerted cd:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}

def Laws.auth_with_fallback_never_alerts(alerted, cd):
  match alerted cd:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.auth_dedup_suppresses_within_cooldown():
  {==}

def Laws.auth_first_failure_alerts(cd):
  match cd:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.auth_cleared_on_turn_success(was):
  {==}

def Laws.auth_cleared_on_sign_in(was):
  {==}

def is_retry_switch_if(b: Bool) -> {Orch.is_retry(Orch.switch_if(b)) == False{} : Bool}:
  match b:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.auth_never_blind_retries_same_account(said, cont, r, rl, sw, sl, fb):
  match said cont:
    case True{} False{}:
      {==}
    case True{} True{}:
      is_retry_switch_if(Bool.and(fb, Nat.is_lt(sw, sl)))
    case False{} True{}:
      is_retry_switch_if(Bool.and(fb, Nat.is_lt(sw, sl)))
    case False{} False{}:
      is_retry_switch_if(Bool.and(fb, Nat.is_lt(sw, sl)))

# --- 18. Search Modal Quick-Switch Thread Classification --------------------

def Laws.search_waiting_always_needs_reply(confirm, running, asking, blocked, handoff, handed_back, unseen, last_reply):
  {==}

def Laws.search_confirm_always_needs_reply(running, asking, blocked, handoff, handed_back, unseen, last_reply):
  {==}

def Laws.search_running_without_decision_is_in_progress(asking, blocked, handoff, handed_back, unseen, last_reply):
  {==}

def Laws.search_idle_asking_needs_reply(blocked, handoff, handed_back, unseen, last_reply):
  {==}

def Laws.search_idle_blocked_needs_reply(handoff, handed_back, unseen, last_reply):
  {==}

def Laws.search_idle_handoff_needs_reply(handed_back, unseen, last_reply):
  {==}

def Laws.search_idle_handed_back_needs_reply(unseen, last_reply):
  {==}

def Laws.search_unseen_done_is_unread():
  {==}

def Laws.search_unseen_error_is_unread():
  {==}

def Laws.search_seen_idle_without_need_is_none(last_reply):
  {==}

def Laws.search_aborted_idle_without_need_is_none(unseen):
  match unseen:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.search_empty_idle_without_need_is_none(unseen):
  match unseen:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.search_running_section_comes_first():
  {==}

def Laws.search_needs_reply_section_comes_second():
  {==}

def Laws.search_unread_section_comes_third():
  {==}

def Laws.search_running_precedes_needs_reply_and_unread():
  {==}

def Laws.search_nothing_precedes_running(s):
  match s:
    case Focus.SecNone{}:
      {==}
    case Focus.SecNeedsReply{}:
      {==}
    case Focus.SecUnread{}:
      {==}
    case Focus.SecRunning{}:
      {==}

def Laws.search_none_precedes_nothing(s):
  {==}

def Laws.search_section_before_irreflexive(s):
  match s:
    case Focus.SecNone{}:
      {==}
    case Focus.SecNeedsReply{}:
      {==}
    case Focus.SecUnread{}:
      {==}
    case Focus.SecRunning{}:
      {==}

# --- 19. Pure File-Reading Shell Command Auto-Allow -------------------------

def Laws.read_only_cmd_never_allows_outside_sandbox(net, posix, ro, sbx, contained):
  {==}

def Laws.read_only_cmd_never_allows_network(outside, posix, ro, sbx, contained):
  match outside:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.read_only_cmd_never_allows_non_posix_or_windows(outside, net, ro, sbx, contained):
  match outside net:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} _:
      {==}

def Laws.read_only_cmd_never_allows_non_readonly(outside, net, posix, sbx, contained):
  match outside net posix:
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}
    case False{} True{} _:
      {==}
    case True{} _ _:
      {==}

def Laws.read_only_cmd_unsandboxed_requires_contained_paths(outside, net, posix, ro):
  match outside net posix ro:
    case False{} False{} True{} True{}:
      {==}
    case False{} False{} True{} False{}:
      {==}
    case False{} False{} False{} _:
      {==}
    case False{} True{} _ _:
      {==}
    case True{} _ _ _:
      {==}

def Laws.read_only_cmd_allows_sandboxed_readonly(contained):
  match contained:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.read_only_cmd_allows_unsandboxed_contained_readonly():
  {==}

# --- 20. Isolated Side Follow-ups -------------------------------------------

def Laws.side_follow_up_always_readonly_and_deny(cp, mp):
  {==}

def Laws.side_follow_up_always_requires_sandbox(cp, mp):
  {==}

def Laws.side_follow_up_never_visible_in_main():
  {==}

def Laws.side_follow_up_refused_when_deleted(b, tb, re, ia, id, ip, ht, ac, mp, hq, is_sel, hvq):
  {==}

def Laws.side_follow_up_refused_when_budget_exceeded(tb, re, ia, id, ip, ht, ac, mp, hq, is_sel, hvq):
  {==}

def Laws.side_follow_up_refused_when_thread_busy(re, ia, id, ip, ht, ac, mp, hq, is_sel, hvq):
  {==}

def Laws.side_follow_up_refused_when_not_done(ip, ht, ac, mp, hq, is_sel, hvq):
  {==}

def Laws.side_follow_up_refused_when_passed(ht, ac, mp, hq, is_sel, hvq):
  {==}

def Laws.side_follow_up_refused_before_cutoff(mp, hq, is_sel, hvq):
  {==}

def Laws.side_follow_up_selection_requires_valid_quote():
  {==}

def Laws.side_follow_up_share_excludes_out_of_range(hm):
  {==}

def Laws.side_follow_up_share_excludes_empty(ir):
  match ir:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.side_follow_up_media_refuses_other_conv(st, am, ma, ot, pa):
  {==}

def Laws.side_follow_up_media_refuses_other_thread(sc, am, ma, ot, pa):
  match sc:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.side_follow_up_media_refuses_user_msg(sc, st, ma, ot, pa):
  match sc:
    case False{}:
      {==}
    case True{}:
      match st:
        case False{}:
          {==}
        case True{}:
          {==}

def Laws.side_follow_up_media_refuses_main_attachments(sc, st, am, ot, pa):
  match sc:
    case False{}:
      {==}
    case True{}:
      match st:
        case False{}:
          {==}
        case True{}:
          match am:
            case False{}:
              {==}
            case True{}:
              {==}

def Laws.side_follow_up_media_refuses_other_thread_dir(sc, st, am, ma, pa):
  match sc:
    case False{}:
      {==}
    case True{}:
      match st:
        case False{}:
          {==}
        case True{}:
          match am:
            case False{}:
              {==}
            case True{}:
              match ma:
                case True{}:
                  {==}
                case False{}:
                  {==}

def Laws.side_follow_up_media_refuses_disallowed_path(sc, st, am, ma, ot):
  match sc:
    case False{}:
      {==}
    case True{}:
      match st:
        case False{}:
          {==}
        case True{}:
          match am:
            case False{}:
              {==}
            case True{}:
              match ma:
                case True{}:
                  {==}
                case False{}:
                  match ot:
                    case True{}:
                      {==}
                    case False{}:
                      {==}

def Laws.side_follow_up_media_allows_valid():
  {==}

def Laws.side_follow_up_steps_never_in_main_chat(sa, tr, fr):
  {==}

def Laws.side_follow_up_steps_refuses_other_author(sf, tr, fr):
  match sf:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.side_follow_up_steps_refuses_non_target_msg(sf, sa, fr):
  match sf:
    case False{}:
      {==}
    case True{}:
      match sa:
        case False{}:
          {==}
        case True{}:
          {==}

def Laws.side_follow_up_steps_refuses_resumed_session(sf, sa, tr):
  match sf:
    case False{}:
      {==}
    case True{}:
      match sa:
        case False{}:
          {==}
        case True{}:
          match tr:
            case False{}:
              {==}
            case True{}:
              {==}

def Laws.side_follow_up_steps_allows_fresh_same_author_target():
  {==}

# --- 21. CLI Installer npm Script Policy & Endpoint Context Window -----------

def Laws.npm_cli_never_allows_unlisted_scripts(has_allow):
  match has_allow:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.npm_cli_without_allowlist_ignores_all_scripts(listed):
  match listed:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.npm_cli_with_allowlist_runs_listed_script():
  {==}

def Laws.installer_strips_npm_script_and_prefix_overrides():
  {==}

def Laws.installer_strips_nesting():
  {==}

def Laws.installer_strips_npm_lifecycle():
  {==}

def Laws.copilot_endpoint_clears_inherited_byok_vars():
  {==}

def Laws.copilot_endpoint_clears_other_byok_vars():
  {==}

def Laws.cline_agent_run_never_trusts_workspace():
  {==}

def Laws.cline_catalog_probe_never_trusts_workspace():
  {==}

def Laws.cline_native_config_probe_allows_trust_workspace():
  {==}

def Laws.endpoint_context_warning_shown_when_ignored_on_endpoint():
  {==}

def Laws.endpoint_context_warning_silent_when_supported(ep):
  match ep:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.endpoint_context_warning_silent_for_non_endpoint(ign):
  match ign:
    case False{}:
      {==}
    case True{}:
      {==}

# --- 22. Curated Tool Recommendations, On-Demand Auto-Attach & No Auto-Upgrade ---

def Laws.rec_unknown_never_proposed(applied, disabled):
  {==}

def Laws.rec_applied_never_proposed(in_cat, disabled):
  match in_cat:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.rec_disabled_never_proposed(in_cat, applied):
  match in_cat:
    case False{}:
      {==}
    case True{}:
      match applied:
        case False{}:
          {==}
        case True{}:
          {==}

def Laws.rec_disabled_never_applied_by_plan(in_cat, on_plan, user_sel, auto_c):
  match in_cat:
    case False{}:
      {==}
    case True{}:
      match on_plan:
        case False{}:
          {==}
        case True{}:
          {==}

def Laws.rec_wait_for_confirm_requires_user_selection(in_cat, on_plan, disabled):
  match in_cat:
    case False{}:
      {==}
    case True{}:
      match on_plan:
        case False{}:
          {==}
        case True{}:
          match disabled:
            case False{}:
              {==}
            case True{}:
              {==}

def Laws.rec_autoconfirm_applies_valid_plan_recommendations(user_sel):
  match user_sel:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.rec_skill_apply_never_overwrites_existing():
  {==}

def Laws.rec_ondemand_requires_library_membership(on_demand, usable):
  {==}

def Laws.rec_ondemand_requires_flag(in_lib, usable):
  match in_lib:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.rec_unknown_never_applied_by_plan(on_plan, disabled, user_sel, auto_c):
  {==}

def Laws.rec_off_plan_never_applied_by_plan(in_cat, disabled, user_sel, auto_c):
  match in_cat:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.rec_autoconfirm_auto_applies_recommended_tools():
  {==}

def Laws.rec_wait_for_confirm_never_auto_applies(has_recs):
  {==}

def Laws.rec_autoconfirm_chat_always_auto_proceeds():
  {==}

def Laws.rec_schedule_never_auto_proceeds(auto_c):
  match auto_c:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.rec_never_both_await_confirmation_and_auto_apply(auto_c, has_recs):
  match auto_c:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.rec_never_both_await_confirmation_and_auto_proceed(auto_c, for_sched):
  match auto_c:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.rec_ondemand_requires_usable(in_lib, on_demand):
  match in_lib:
    case False{}:
      {==}
    case True{}:
      match on_demand:
        case False{}:
          {==}
        case True{}:
          {==}

def Laws.rec_oauth_mcp_never_active_before_signin(unreadable):
  {==}

def Laws.rec_mcp_never_handed_with_unreadable_secrets(is_oauth, signed_in):
  match is_oauth:
    case False{}:
      {==}
    case True{}:
      match signed_in:
        case False{}:
          {==}
        case True{}:
          {==}

def Laws.rec_skill_edit_requires_registered(dir_ok, file_ok, valid):
  {==}

def Laws.rec_skill_edit_refuses_symlink_dir(reg, file_ok, valid):
  match reg:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.rec_skill_edit_refuses_symlink_file(reg, dir_ok, valid):
  match reg:
    case False{}:
      {==}
    case True{}:
      match dir_ok:
        case False{}:
          {==}
        case True{}:
          {==}

def Laws.rec_skill_edit_requires_valid_content(reg, dir_ok, file_ok):
  match reg:
    case False{}:
      {==}
    case True{}:
      match dir_ok:
        case False{}:
          {==}
        case True{}:
          match file_ok:
            case False{}:
              {==}
            case True{}:
              {==}

def Laws.rec_cli_never_auto_installed(is_cli):
  match is_cli:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.rec_script_requires_catalog(has_tpl, user_ok, dir_ok, exists, hosts_empty):
  {==}

def Laws.rec_script_requires_template(in_cat, user_ok, dir_ok, exists, hosts_empty):
  match in_cat:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.rec_script_requires_user_confirmation(in_cat, has_tpl, dir_ok, exists, hosts_empty):
  match in_cat:
    case False{}:
      {==}
    case True{}:
      match has_tpl:
        case False{}:
          {==}
        case True{}:
          {==}

def Laws.rec_script_refuses_symlink_dir(in_cat, has_tpl, user_ok, exists, hosts_empty):
  match in_cat:
    case False{}:
      {==}
    case True{}:
      match has_tpl:
        case False{}:
          {==}
        case True{}:
          match user_ok:
            case False{}:
              {==}
            case True{}:
              {==}

def Laws.rec_script_never_overwrites_existing(in_cat, has_tpl, user_ok, dir_ok, hosts_empty):
  match in_cat:
    case False{}:
      {==}
    case True{}:
      match has_tpl:
        case False{}:
          {==}
        case True{}:
          match user_ok:
            case False{}:
              {==}
            case True{}:
              match dir_ok:
                case False{}:
                  {==}
                case True{}:
                  {==}

def Laws.rec_script_requires_no_network_hosts(in_cat, has_tpl, user_ok, dir_ok, exists):
  match in_cat:
    case False{}:
      {==}
    case True{}:
      match has_tpl:
        case False{}:
          {==}
        case True{}:
          match user_ok:
            case False{}:
              {==}
            case True{}:
              match dir_ok:
                case False{}:
                  {==}
                case True{}:
                  match exists:
                    case False{}:
                      {==}
                    case True{}:
                      {==}

def Laws.rec_cli_install_requires_catalog(is_cli, has_recipe, user_clicked, disabled):
  {==}

def Laws.rec_cli_install_requires_cli_kind(in_cat, has_recipe, user_clicked, disabled):
  match in_cat:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.rec_cli_install_requires_recipe(in_cat, is_cli, user_clicked, disabled):
  match in_cat:
    case False{}:
      {==}
    case True{}:
      match is_cli:
        case False{}:
          {==}
        case True{}:
          {==}

def Laws.rec_cli_install_requires_user_click(in_cat, is_cli, has_recipe, disabled):
  match in_cat:
    case False{}:
      {==}
    case True{}:
      match is_cli:
        case False{}:
          {==}
        case True{}:
          match has_recipe:
            case False{}:
              {==}
            case True{}:
              {==}

def Laws.rec_cli_install_refuses_disabled(in_cat, is_cli, has_recipe, user_clicked):
  match in_cat:
    case False{}:
      {==}
    case True{}:
      match is_cli:
        case False{}:
          {==}
        case True{}:
          match has_recipe:
            case False{}:
              {==}
            case True{}:
              match user_clicked:
                case False{}:
                  {==}
                case True{}:
                  {==}

def Laws.rec_cli_remove_requires_catalog(is_cli, relay_managed, user_clicked):
  {==}

def Laws.rec_cli_remove_requires_cli_kind(in_cat, relay_managed, user_clicked):
  match in_cat:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.rec_cli_remove_requires_relay_managed(in_cat, is_cli, user_clicked):
  match in_cat:
    case False{}:
      {==}
    case True{}:
      match is_cli:
        case False{}:
          {==}
        case True{}:
          {==}

def Laws.rec_cli_remove_requires_user_click(in_cat, is_cli, relay_managed):
  match in_cat:
    case False{}:
      {==}
    case True{}:
      match is_cli:
        case False{}:
          {==}
        case True{}:
          match relay_managed:
            case False{}:
              {==}
            case True{}:
              {==}

def Laws.brief_save_with_tasks_never_plans(f, a):
  match f a:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.brief_save_without_followup_is_none(t, a):
  match t a:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.brief_save_unanswered_is_none(t, f):
  match t f:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.brief_save_with_tasks_and_followup_adjusts():
  {==}

def Laws.brief_save_without_tasks_and_followup_plans():
  {==}

def Laws.pinned_discovery_member_never_tracks_lead(d, s, l):
  match d s:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.non_discovery_chat_never_tracks_lead(s, m, l):
  {==}

def Laws.multi_member_discovery_never_tracks_lead(d, m, l):
  match d:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.budget_autonomous_unconfigured_enforces_fallback(ce, pe, se, fs):
  match ce pe se:
    case False{} False{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.budget_new_chat_source_conv_exceeded_stops(p, s):
  match p s:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.scheduled_message_waits_after_hand_back():
  {==}

def Laws.schedule_brake_stop_blocks_all_modes(m, p, h, b):
  match p h:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.schedule_brake_outdated_blocks_all_modes(m, p, st, h, u, b):
  {==}

def Laws.schedule_brake_pause_blocks_all_modes(m, st, h, u, b):
  {==}

def Laws.schedule_brake_handback_blocks_auto_all_modes(m, p, st, b):
  match p st:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.schedule_brake_budget_blocks_all_modes(m, p, st, h, u):
  match p st h u:
    case True{} _ _ _:
      {==}
    case False{} True{} _ False{}:
      {==}
    case False{} _ True{} False{}:
      {==}
    case False{} False{} False{} False{}:
      {==}
    case False{} False{} False{} True{}:
      {==}
    case False{} False{} True{} True{}:
      {==}
    case False{} True{} False{} True{}:
      {==}
    case False{} True{} True{} True{}:
      {==}

def Laws.unattended_never_auto_approves(p, g, o, r):
  match p g o:
    case True{} _ _:
      {==}
    case False{} True{} _:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}

def Laws.unattended_turn_never_full(p, e):
  match p e:
    case Perm.ReadOnly{} _:
      {==}
    case Perm.Edit{} _:
      {==}
    case Perm.Full{} True{}:
      {==}
    case Perm.Full{} False{}:
      {==}

def Laws.unattended_turn_respects_folder_edit_refusal():
  {==}

def Laws.unattended_gateway_act_never_runs_directly(p, a):
  match p a:
    case Perm.ReadOnly{} False{}:
      {==}
    case Perm.ReadOnly{} True{}:
      {==}
    case Perm.Edit{} False{}:
      {==}
    case Perm.Edit{} True{}:
      {==}
    case Perm.Full{} False{}:
      {==}
    case Perm.Full{} True{}:
      {==}

def Laws.unattended_checks_and_hooks_never_unsandboxed(p, e):
  match p e:
    case Perm.ReadOnly{} _:
      {==}
    case Perm.Edit{} _:
      {==}
    case Perm.Full{} True{}:
      {==}
    case Perm.Full{} False{}:
      {==}

def Laws.cross_thread_agent_wake_propagates_unattended(n):
  {==}

def Laws.cross_thread_newer_unattended_cannot_piggyback_user(s):
  {==}

def Laws.cross_thread_unattended_sender_never_stamps_full(p, e):
  match p e:
    case Perm.ReadOnly{} _:
      {==}
    case Perm.Edit{} _:
      {==}
    case Perm.Full{} True{}:
      {==}
    case Perm.Full{} False{}:
      {==}

# --- 13. Local Ollama Install/Uninstall & Quick-Connect Pipeline ------------

def Laws.ollama_prepare_refused_while_preparing(r, v, lim, mem):
  {==}

def Laws.ollama_prepare_refused_while_installing(r, v, lim, mem):
  {==}

def Laws.ollama_prepare_refused_while_uninstalling(r, v, lim, mem):
  {==}

def Laws.ollama_prepare_requires_runtime(v, lim, mem):
  {==}

def Laws.ollama_prepare_requires_valid_model(lim, mem):
  {==}

def Laws.ollama_prepare_respects_model_limit(mem):
  {==}

def Laws.ollama_prepare_refuses_insufficient_memory():
  {==}

def Laws.ollama_prepare_allowed_when_all_gates_pass():
  {==}

def Laws.ollama_warmup_requires_local_presence(mem, nc):
  {==}

def Laws.ollama_warmup_requires_post_pull_memory(present, nc):
  match present:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.ollama_warmup_requires_not_cancelled(present, mem):
  match present mem:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.ollama_commit_requires_local_presence(mem, warm, nc):
  {==}

def Laws.ollama_commit_requires_post_pull_memory(present, warm, nc):
  match present:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.ollama_commit_requires_warmup(present, mem, nc):
  match present mem:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.ollama_commit_requires_not_cancelled(present, mem, warm):
  match present mem warm:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.ollama_commit_succeeds_when_all_pass():
  {==}

def Laws.ollama_never_auto_installed(op, sup):
  match op:
    case Oll.OpIdle{}:
      {==}
    case Oll.OpInstalling{}:
      {==}
    case Oll.OpPreparing{}:
      {==}
    case Oll.OpUninstalling{}:
      {==}

def Laws.ollama_install_refused_while_preparing(sup):
  {==}

def Laws.ollama_install_refused_while_installing(sup):
  {==}

def Laws.ollama_install_refused_while_uninstalling(sup):
  {==}

def Laws.ollama_install_requires_sha256(probe, nc):
  {==}

def Laws.ollama_install_requires_probe(sha, nc):
  match sha:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.ollama_install_requires_not_cancelled(sha, probe):
  match sha probe:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.ollama_uninstall_refused_while_busy_installing(m, inside):
  {==}

def Laws.ollama_uninstall_refused_while_busy_preparing(m, inside):
  {==}

def Laws.ollama_uninstall_refused_while_busy_uninstalling(m, inside):
  {==}

def Laws.ollama_uninstall_never_deletes_system_install(inside):
  {==}

def Laws.ollama_uninstall_never_escapes_relay_data():
  {==}

def Laws.ollama_uninstall_allowed_for_idle_managed_copy():
  {==}

def Laws.ollama_disconnect_refused_while_uninstalling(same):
  {==}

def Laws.ollama_disconnect_refused_for_preparing_model():
  {==}

def Laws.ollama_disconnect_allowed_when_idle(same):
  match same:
    case False{}:
      {==}
    case True{}:
      {==}

# --- 13. Model-level role guide priority & composition ----------------------

def Laws.role_guide_replace_beats_fallbacks(ep, api, cli):
  {==}

def Laws.role_guide_extend_beats_fallbacks(ep, api, cli):
  {==}

def Laws.role_guide_hosted_extend_isolated_on_endpoint(api, cli):
  {==}

def Laws.role_guide_hosted_family_isolated_on_endpoint(api, cli):
  {==}

def Laws.role_guide_hosted_extend_active_off_endpoint(api, cli):
  {==}

def Laws.role_guide_unknown_on_endpoint_is_open_fallback(api, cli):
  {==}

def Laws.role_guide_unknown_without_fallbacks_is_none():
  {==}

def Laws.role_guide_replace_never_emits_open_fallback():
  {==}

def Laws.role_guide_replace_never_emits_parent_family():
  {==}

def Laws.role_guide_replace_emits_standalone():
  {==}

def Laws.role_guide_only_replace_or_extend_is_specific(r):
  match r:
    case RG.ResReplace{}:
      {==}
    case RG.ResExtend{}:
      {==}
    case RG.ResFamily{}:
      {==}
    case RG.ResOpenFallback{}:
      {==}
    case RG.ResNone{}:
      {==}

def Laws.role_guide_extend_always_emits_parent_and_delta():
  {==}

def Laws.role_guide_read_only_never_allows_edits(r):
  {==}

def Laws.role_guide_relay_rules_always_win(other):
  match other:
    case RG.LayerRelayRules{}:
      {==}
    case RG.LayerModelGuide{}:
      {==}
    case RG.LayerFamilyGuide{}:
      {==}
    case RG.LayerNone{}:
      {==}

def Laws.role_guide_relay_rules_always_win_right(other):
  match other:
    case RG.LayerRelayRules{}:
      {==}
    case RG.LayerModelGuide{}:
      {==}
    case RG.LayerFamilyGuide{}:
      {==}
    case RG.LayerNone{}:
      {==}

def Laws.role_guide_model_layer_beats_family_layer():
  {==}

def Laws.role_guide_model_layer_beats_family_layer_right():
  {==}

def Laws.role_guide_family_layer_beats_none():
  {==}

def Laws.role_guide_layer_ranks_strictly_ordered():
  {==}

# --- 14. Autonomous/Unattended Unification, Non-Replaceable Safety Net, Forced Read-Only & Operational Gates ---

def Laws.budget_autonomous_safety_net_never_replaced_by_explicit(cc, ce, pc, pe, sc, se, fs):
  match cc ce pc pe sc se:
    case True{} True{} _ _ _ _:
      {==}
    case True{} False{} True{} True{} _ _:
      {==}
    case True{} False{} True{} False{} True{} True{}:
      {==}
    case True{} False{} True{} False{} True{} False{}:
      {==}
    case True{} False{} True{} False{} False{} _:
      {==}
    case True{} False{} False{} _ True{} True{}:
      {==}
    case True{} False{} False{} _ True{} False{}:
      {==}
    case True{} False{} False{} _ False{} _:
      {==}
    case False{} _ True{} True{} _ _:
      {==}
    case False{} _ True{} False{} True{} True{}:
      {==}
    case False{} _ True{} False{} True{} False{}:
      {==}
    case False{} _ True{} False{} False{} _:
      {==}
    case False{} _ False{} _ True{} True{}:
      {==}
    case False{} _ False{} _ True{} False{}:
      {==}
    case False{} _ False{} _ False{} _:
      {==}

def Laws.budget_unmetered_turns_stops_without_cost_or_tokens():
  {==}

def Laws.forced_read_only_always_read_only(p, u, e):
  match p u e:
    case Perm.ReadOnly{} _ _:
      {==}
    case Perm.Edit{} _ _:
      {==}
    case Perm.Full{} True{} True{}:
      {==}
    case Perm.Full{} True{} False{}:
      {==}
    case Perm.Full{} False{} _:
      {==}

def Laws.unattended_always_allow_never_applies(fr, os, cp, mp):
  {==}

def Laws.forced_read_only_always_allow_never_applies(u, os, cp, mp):
  match u:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.outside_sandbox_always_allow_never_applies(u, fr, cp, mp):
  match u fr:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.explain_approval_never_unattended(p, d):
  match p:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.explain_approval_requires_pending(u, d):
  {==}

def Laws.blocked_folder_grant_requires_edit(os, u, fr, pf, fs, ul):
  match os:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.blocked_folder_grant_never_full(os, u, fr, pf, fs, ul):
  match os:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.blocked_folder_grant_requires_outside_sandbox(p, u, fr, pf, fs, ul):
  {==}

def Laws.blocked_folder_grant_never_forced_read_only(os, p, u, pf, fs, ul):
  match os p u:
    case False{} _ _:
      {==}
    case True{} Perm.ReadOnly{} _:
      {==}
    case True{} Perm.Full{} _:
      {==}
    case True{} Perm.Edit{} True{}:
      {==}
    case True{} Perm.Edit{} False{}:
      {==}

def Laws.blocked_folder_grant_requires_under_limit(os, p, u, fr, pf, fs):
  match os p u fr pf fs:
    case False{} _ _ _ _ _:
      {==}
    case True{} Perm.ReadOnly{} _ _ _ _:
      {==}
    case True{} Perm.Full{} _ _ _ _:
      {==}
    case True{} Perm.Edit{} True{} _ _ _:
      {==}
    case True{} Perm.Edit{} False{} True{} _ _:
      {==}
    case True{} Perm.Edit{} False{} False{} True{} _:
      {==}
    case True{} Perm.Edit{} False{} False{} False{} False{}:
      {==}
    case True{} Perm.Edit{} False{} False{} False{} True{}:
      {==}

def Laws.blocked_folder_grant_never_project_folder(os, p, u, fr, fs, ul):
  match os p u fr:
    case False{} _ _ _:
      {==}
    case True{} Perm.ReadOnly{} _ _:
      {==}
    case True{} Perm.Full{} _ _:
      {==}
    case True{} Perm.Edit{} True{} _:
      {==}
    case True{} Perm.Edit{} False{} True{}:
      {==}
    case True{} Perm.Edit{} False{} False{}:
      {==}

def Laws.blocked_folder_grant_never_unsafe_folder(os, p, u, fr, pf, ul):
  match os p u fr pf:
    case False{} _ _ _ _:
      {==}
    case True{} Perm.ReadOnly{} _ _ _:
      {==}
    case True{} Perm.Full{} _ _ _:
      {==}
    case True{} Perm.Edit{} True{} _ _:
      {==}
    case True{} Perm.Edit{} False{} True{} _:
      {==}
    case True{} Perm.Edit{} False{} False{} True{}:
      {==}
    case True{} Perm.Edit{} False{} False{} False{}:
      {==}

def Laws.blocked_folder_grant_never_unattended(os, p, fr, pf, fs, ul):
  match os p:
    case False{} _:
      {==}
    case True{} Perm.ReadOnly{}:
      {==}
    case True{} Perm.Full{}:
      {==}
    case True{} Perm.Edit{}:
      {==}

def Laws.schedule_run_always_unattended(a, r, f, pw, wj, eb):
  {==}

def Laws.refuse_approvals_run_always_unattended(a, u, f, pw, wj, eb):
  match u:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.unclassified_autonomous_run_always_unattended(u, r):
  match u r:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.project_wake_still_budget_autonomous(a, u, r, f, wj, eb):
  match a u r f:
    case True{} _ _ _:
      {==}
    case False{} True{} _ _:
      {==}
    case False{} False{} True{} _:
      {==}
    case False{} False{} False{} True{}:
      {==}
    case False{} False{} False{} False{}:
      {==}

def Laws.watched_job_wake_still_budget_autonomous(a, u, r, f, pw, eb):
  match a u r f pw:
    case True{} _ _ _ _:
      {==}
    case False{} True{} _ _ _:
      {==}
    case False{} False{} True{} _ _:
      {==}
    case False{} False{} False{} True{} _:
      {==}
    case False{} False{} False{} False{} True{}:
      {==}
    case False{} False{} False{} False{} False{}:
      {==}

def Laws.auto_fix_still_budget_autonomous(a, u, r, pw, wj, eb):
  match a u r:
    case True{} _ _:
      {==}
    case False{} True{} _:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}

def Laws.external_bot_still_budget_autonomous(a, u, r, f, pw, wj):
  match a u r f pw wj:
    case True{} _ _ _ _ _:
      {==}
    case False{} True{} _ _ _ _:
      {==}
    case False{} False{} True{} _ _ _:
      {==}
    case False{} False{} False{} True{} _ _:
      {==}
    case False{} False{} False{} False{} True{} _:
      {==}
    case False{} False{} False{} False{} False{} True{}:
      {==}
    case False{} False{} False{} False{} False{} False{}:
      {==}

def Laws.interactive_project_wake_preserves_permission():
  {==}

def Laws.watched_job_wake_preserves_permission():
  {==}

def Laws.interactive_auto_fix_preserves_permission():
  {==}

def Laws.external_bot_preserves_approvals():
  {==}

def Laws.unattended_implies_autonomous_budget(a, u, r, f, pw, wj, eb):
  match a u r f pw wj eb:
    case True{} _ _ _ _ _ _:
      {==}
    case False{} True{} _ _ _ _ _:
      {==}
    case False{} False{} True{} _ _ _ _:
      {==}
    case False{} False{} False{} True{} _ _ _:
      {==}
    case False{} False{} False{} False{} True{} _ _:
      {==}
    case False{} False{} False{} False{} False{} True{} _:
      {==}
    case False{} False{} False{} False{} False{} False{} True{}:
      {==}
    case False{} False{} False{} False{} False{} False{} False{}:
      {==}

def Laws.unattended_release_keeps_project_opening_unattended():
  {==}

def Laws.user_start_now_clears_project_opening_unattended(dep):
  {==}

def Laws.attended_project_opening_not_unattended(by_user):
  match by_user:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.hook_non_loopback_always_denied(f):
  {==}

def Laws.hook_forwarded_header_always_denied(l):
  match l:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.hook_direct_loopback_allowed():
  {==}

def not_is_lt_zero(b: Nat) -> {Bool.not(Nat.is_lt(b, 0n)) == True{} : Bool}:
  match b:
    case 0n:
      {==}
    case 1n+_:
      {==}

def not_is_lt_add_r(a: Nat, b: Nat) -> {Bool.not(Nat.is_lt(Nat.add(a, b), a)) == True{} : Bool}:
  match a:
    case 0n:
      not_is_lt_zero(b)
    case 1n+k:
      not_is_lt_add_r(k, b)

def Laws.schedule_health_gate_never_trips_on_non_failure(n, lim):
  {==}

def Laws.schedule_health_gate_trips_at_or_above_limit(lim, extra):
  not_is_lt_add_r(lim, extra)

def Laws.schedule_idle_requires_runs(e):
  {==}

def Laws.schedule_idle_requires_elapsed_time(r):
  match r:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.schedule_idle_hibernates_when_both_met():
  {==}

def Laws.command_only_passed_silent():
  {==}

def Laws.command_only_news_notifies():
  {==}

def Laws.command_only_changed_notifies():
  {==}

def Laws.command_only_failed_notifies():
  {==}

def Laws.quiet_hours_never_defers_urgent(q):
  match q:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.quiet_hours_defers_non_urgent():
  {==}

# --- External-tool install, update, rollback, recovery & version gating -----

def Laws.cli_version_probe_always_allowed(m, k, b):
  match m k b:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.cli_too_old_never_starts_non_probe():
  {==}

def Laws.cli_meeting_min_version_allowed(m, k):
  match m k:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.cua_own_too_old_never_usable_nor_falls_back(hu, um):
  {==}

def Laws.cua_own_too_old_not_usable(hu, um):
  {==}

def Laws.cua_user_copy_never_marked_outdated(hv, mt):
  {==}

def Laws.cua_own_at_target_not_outdated(hv):
  match hv:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.cli_update_refused_while_op_busy(s, i, a, b):
  {==}

def Laws.cli_update_refused_while_agents_busy(b):
  {==}

def Laws.cli_update_refused_when_blocked():
  {==}

def Laws.cli_rollback_refused_while_op_busy(s, i, p, a):
  {==}

def Laws.cli_rollback_refused_without_previous(a):
  {==}

def Laws.cli_rollback_refused_while_agents_busy():
  {==}

def Laws.cli_settle_noop_while_busy(m, r, c):
  {==}

def Laws.cli_settle_moving_takes_priority_over_rolled_back_when_current_missing(r):
  {==}

def Laws.cli_settle_moving_promotes_to_previous_when_current_valid(r):
  {==}

def Laws.cli_settle_rolled_back_restored_when_current_missing():
  {==}

def Laws.cli_settle_rolled_back_deleted_when_current_valid():
  {==}

def Laws.cli_never_keeps_too_old_replaced_copy(e):
  match e:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.cli_previous_copy_never_rolls_back_to_same_or_newer(n, p):
  match n p:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.cua_guard_refuses_when_stopping(r, rb):
  {==}

def Laws.cua_guard_refuses_when_removing(rb):
  {==}

def Laws.cua_guard_refuses_when_rolling_back():
  {==}

def Laws.cua_never_keeps_below_min_previous(hr, d):
  match hr:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.cua_rollback_never_offered_over_user_copy(u, s, m, d):
  match u:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.cua_rollback_never_offered_when_stale(u, o, m, d):
  match u o:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.portable_publish_requires_sha256(t, d, e, p, nc):
  match t d:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.portable_publish_requires_probe(t, d, s, e, nc):
  match t d s e:
    case True{} True{} True{} True{}:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} False{} _:
      {==}
    case True{} False{} _ _:
      {==}
    case False{} _ _ _:
      {==}

def Laws.portable_publish_requires_not_cancelled(t, d, s, e, p):
  match t d s e p:
    case True{} True{} True{} True{} True{}:
      {==}
    case True{} True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} False{} _:
      {==}
    case True{} True{} False{} _ _:
      {==}
    case True{} False{} _ _ _:
      {==}
    case False{} _ _ _ _:
      {==}

def Laws.portable_swap_restores_previous_on_move_failure(c):
  {==}

def Laws.portable_swap_restores_previous_on_cancel_after_move(m):
  match m:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.portable_swap_publishes_only_when_ok_and_not_cancelled(h):
  match h:
    case True{}:
      {==}
    case False{}:
      {==}

# ==============================================================================
# Planner Sandbox-Refused Providers & Reasoning Effort Compatibility
# ==============================================================================

def Laws.planner_refused_provider_never_allowed_in_readonly(mp, un, ea, fr):
  match mp un ea fr:
    case Perm.InheritConv{} _ _ True{}:
      {==}
    case Perm.InheritConv{} _ _ False{}:
      {==}
    case Perm.CapPerm{Perm.ReadOnly{}} _ _ True{}:
      {==}
    case Perm.CapPerm{Perm.ReadOnly{}} _ _ False{}:
      {==}
    case Perm.CapPerm{Perm.Edit{}} _ _ True{}:
      {==}
    case Perm.CapPerm{Perm.Edit{}} _ _ False{}:
      {==}
    case Perm.CapPerm{Perm.Full{}} _ _ True{}:
      {==}
    case Perm.CapPerm{Perm.Full{}} _ _ False{}:
      {==}

def Laws.planner_refused_provider_never_allowed_in_edit(mp, un, ea, fr):
  match mp un ea fr:
    case Perm.InheritConv{} _ _ True{}:
      {==}
    case Perm.InheritConv{} _ _ False{}:
      {==}
    case Perm.CapPerm{Perm.ReadOnly{}} _ _ True{}:
      {==}
    case Perm.CapPerm{Perm.ReadOnly{}} _ _ False{}:
      {==}
    case Perm.CapPerm{Perm.Edit{}} _ _ True{}:
      {==}
    case Perm.CapPerm{Perm.Edit{}} _ _ False{}:
      {==}
    case Perm.CapPerm{Perm.Full{}} _ _ True{}:
      {==}
    case Perm.CapPerm{Perm.Full{}} _ _ False{}:
      {==}

def Laws.planner_refused_provider_never_allowed_unattended(cp, mp, ea, fr):
  match cp mp ea fr:
    case Perm.ReadOnly{} Perm.InheritConv{} _ True{}:
      {==}
    case Perm.ReadOnly{} Perm.InheritConv{} _ False{}:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.ReadOnly{}} _ True{}:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.ReadOnly{}} _ False{}:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.Edit{}} _ True{}:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.Edit{}} _ False{}:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.Full{}} _ True{}:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.Full{}} _ False{}:
      {==}
    case Perm.Edit{} Perm.InheritConv{} _ True{}:
      {==}
    case Perm.Edit{} Perm.InheritConv{} _ False{}:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.ReadOnly{}} _ True{}:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.ReadOnly{}} _ False{}:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.Edit{}} _ True{}:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.Edit{}} _ False{}:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.Full{}} _ True{}:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.Full{}} _ False{}:
      {==}
    case Perm.Full{} Perm.InheritConv{} True{} True{}:
      {==}
    case Perm.Full{} Perm.InheritConv{} True{} False{}:
      {==}
    case Perm.Full{} Perm.InheritConv{} False{} True{}:
      {==}
    case Perm.Full{} Perm.InheritConv{} False{} False{}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.ReadOnly{}} _ True{}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.ReadOnly{}} _ False{}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.Edit{}} _ True{}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.Edit{}} _ False{}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.Full{}} True{} True{}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.Full{}} True{} False{}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.Full{}} False{} True{}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.Full{}} False{} False{}:
      {==}

def Laws.planner_refused_provider_never_allowed_when_capped_readonly(cp, un, ea, fr):
  match cp un ea fr:
    case Perm.ReadOnly{} _ _ True{}:
      {==}
    case Perm.ReadOnly{} _ _ False{}:
      {==}
    case Perm.Edit{} _ _ True{}:
      {==}
    case Perm.Edit{} _ _ False{}:
      {==}
    case Perm.Full{} _ _ True{}:
      {==}
    case Perm.Full{} _ _ False{}:
      {==}

def Laws.planner_refused_provider_never_allowed_when_capped_edit(cp, un, ea, fr):
  match cp un ea fr:
    case Perm.ReadOnly{} _ _ True{}:
      {==}
    case Perm.ReadOnly{} _ _ False{}:
      {==}
    case Perm.Edit{} _ _ True{}:
      {==}
    case Perm.Edit{} _ _ False{}:
      {==}
    case Perm.Full{} _ _ True{}:
      {==}
    case Perm.Full{} _ _ False{}:
      {==}

def Laws.planner_refused_provider_never_allowed_when_forced_readonly(cp, mp, un, ea):
  match cp mp un ea:
    case Perm.ReadOnly{} Perm.InheritConv{} _ _:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.ReadOnly{}} _ _:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.Edit{}} _ _:
      {==}
    case Perm.ReadOnly{} Perm.CapPerm{Perm.Full{}} _ _:
      {==}
    case Perm.Edit{} Perm.InheritConv{} _ _:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.ReadOnly{}} _ _:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.Edit{}} _ _:
      {==}
    case Perm.Edit{} Perm.CapPerm{Perm.Full{}} _ _:
      {==}
    case Perm.Full{} Perm.InheritConv{} True{} True{}:
      {==}
    case Perm.Full{} Perm.InheritConv{} True{} False{}:
      {==}
    case Perm.Full{} Perm.InheritConv{} False{} _:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.ReadOnly{}} _ _:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.Edit{}} _ _:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.Full{}} True{} True{}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.Full{}} True{} False{}:
      {==}
    case Perm.Full{} Perm.CapPerm{Perm.Full{}} False{} _:
      {==}

def Laws.planner_refused_provider_allowed_in_attended_full(ea):
  {==}

def Laws.planner_refused_provider_allowed_in_attended_full_cap_full(ea):
  {==}

def Laws.effort_never_sends_known_unsupported(hc, fb):
  match hc fb:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.effort_drops_unsupported_without_fallback():
  {==}

def Laws.effort_uses_allowed_fallback_when_unsupported():
  {==}

def Laws.effort_keeps_known_allowed(fb):
  {==}

def Laws.effort_keeps_when_unknown(a, fb):
  {==}

def Laws.effort_none_when_unset(k, a, fb):
  {==}

def Laws.antigravity_full_never_sandboxes(v, h, ps):
  {==}

def Laws.antigravity_sandbox_requires_version(p, h, ps):
  match p:
    case Perm.ReadOnly{}:
      {==}
    case Perm.Edit{}:
      {==}
    case Perm.Full{}:
      {==}

def Laws.antigravity_sandbox_requires_host(p, v, ps):
  match p v:
    case Perm.ReadOnly{} False{}:
      {==}
    case Perm.ReadOnly{} True{}:
      {==}
    case Perm.Edit{} False{}:
      {==}
    case Perm.Edit{} True{}:
      {==}
    case Perm.Full{} _:
      {==}

def Laws.antigravity_sandbox_requires_safe_paths(p, v, h):
  match p v h:
    case Perm.ReadOnly{} False{} _:
      {==}
    case Perm.ReadOnly{} True{} False{}:
      {==}
    case Perm.ReadOnly{} True{} True{}:
      {==}
    case Perm.Edit{} False{} _:
      {==}
    case Perm.Edit{} True{} False{}:
      {==}
    case Perm.Edit{} True{} True{}:
      {==}
    case Perm.Full{} _ _:
      {==}

def Laws.antigravity_bypass_never_auto_allowed_in_readonly(sbx, pub, ro):
  {==}

def Laws.antigravity_bypass_never_auto_allowed_in_edit(sbx, pub, ro):
  match sbx:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.antigravity_publish_never_auto_allowed_in_edit(ro):
  {==}

def Laws.antigravity_bypass_marks_outside_sandbox(sbx):
  match sbx:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.antigravity_unsandboxed_marks_outside_sandbox(byp):
  {==}

def Laws.antigravity_sandboxed_non_bypass_not_outside():
  {==}

# --- 17. Windows WSL2 guided setup, UAC boundary & native data migration ----

def Laws.wsl_virtualization_never_actionable():
  {==}

def Laws.wsl_none_action_never_elevates():
  {==}

def Laws.wsl_not_installed_elevates_and_reboots():
  {==}

def Laws.wsl_not_enabled_elevates_and_reboots():
  {==}

def Laws.wsl_old_elevates_without_reboot():
  {==}

def Laws.wsl_wsl1_never_elevates():
  {==}

def Laws.wsl_ready_switch_never_elevates():
  {==}

def Laws.wsl_migration_never_overwrites_target(req, src, busy):
  match req src:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.wsl_migration_requires_user_request(src, tgt, busy):
  {==}

def Laws.wsl_migration_refuses_running_native_server(req, src, tgt):
  match req src tgt:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}

def Laws.wsl_migration_requires_source_db(req, tgt, busy):
  match req:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.wsl_migration_allows_clean_first_copy():
  {==}

def Laws.wsl_failed_setup_never_forces_runtime(act, reb, mig, src, tgt):
  match act:
    case Wsl.ActNone{}:
      {==}
    case Wsl.ActInstall{}:
      {==}
    case Wsl.ActUpdate{}:
      {==}
    case Wsl.ActUpgradeVersion{}:
      {==}
    case Wsl.ActSwitch{}:
      {==}

def Laws.wsl_failed_setup_never_sets_reboot_or_migrate(act, reb, mig, src, tgt):
  match act:
    case Wsl.ActNone{}:
      {==}
    case Wsl.ActInstall{}:
      {==}
    case Wsl.ActUpdate{}:
      {==}
    case Wsl.ActUpgradeVersion{}:
      {==}
    case Wsl.ActSwitch{}:
      {==}

def Laws.wsl_none_action_never_mutates(suc, reb, mig, src, tgt):
  match suc reb:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.wsl_succeeded_setup_sets_runtime_wsl(act, reb, mig, src, tgt):
  match act reb:
    case Wsl.ActInstall{} True{}:
      {==}
    case Wsl.ActInstall{} False{}:
      {==}
    case Wsl.ActNone{} _:
      {==}
    case Wsl.ActUpdate{} _:
      {==}
    case Wsl.ActUpgradeVersion{} _:
      {==}
    case Wsl.ActSwitch{} _:
      {==}

def Laws.wsl_succeeded_setup_never_queues_migrate_when_target_exists(act, reb, mig, src):
  match act reb mig src:
    case Wsl.ActInstall{} True{} False{} _:
      {==}
    case Wsl.ActInstall{} True{} True{} False{}:
      {==}
    case Wsl.ActInstall{} True{} True{} True{}:
      {==}
    case Wsl.ActInstall{} False{} False{} _:
      {==}
    case Wsl.ActInstall{} False{} True{} False{}:
      {==}
    case Wsl.ActInstall{} False{} True{} True{}:
      {==}
    case Wsl.ActNone{} _ _ _:
      {==}
    case Wsl.ActUpdate{} _ False{} _:
      {==}
    case Wsl.ActUpdate{} _ True{} False{}:
      {==}
    case Wsl.ActUpdate{} _ True{} True{}:
      {==}
    case Wsl.ActUpgradeVersion{} _ False{} _:
      {==}
    case Wsl.ActUpgradeVersion{} _ True{} False{}:
      {==}
    case Wsl.ActUpgradeVersion{} _ True{} True{}:
      {==}
    case Wsl.ActSwitch{} _ False{} _:
      {==}
    case Wsl.ActSwitch{} _ True{} False{}:
      {==}
    case Wsl.ActSwitch{} _ True{} True{}:
      {==}

def Laws.wsl_succeeded_install_with_reboot_defers_switch(mig, src, tgt):
  {==}

def Laws.wsl_succeeded_update_switches_immediately(reb, mig, src, tgt):
  {==}

def Laws.wsl_non_windows_always_native(choice, ran, retries, nd):
  {==}

def Laws.wsl_explicit_choice_overrides_native_data(ran, retries, nd):
  {==}

def Laws.wsl_existing_native_without_choice_stays_native():
  {==}

def Laws.wsl_fresh_windows_install_defaults_to_wsl(retries):
  match retries:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.wsl_no_pending_reboot_always_reports(has_reb, exp_reb, prob):
  {==}

def Laws.wsl_after_reboot_never_hides_non_reboot_failure(reb_pend, prob):
  match reb_pend:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.wsl_after_reboot_virtualization_always_reports():
  {==}

def Laws.wsl_before_reboot_hypervisor_stays_pending():
  {==}

def Laws.wsl_before_reboot_not_installed_stays_pending():
  {==}

def Laws.wsl_before_reboot_not_enabled_stays_pending():
  {==}

def Laws.wsl_before_reboot_old_wsl_reports_immediately():
  {==}

def Laws.wsl_before_reboot_wsl1_reports_immediately():
  {==}

def Laws.wsl_before_reboot_failed_reports_immediately():
  {==}

def Laws.wsl_explicit_reboot_text_stays_pending(has_reb, prob):
  match has_reb:
    case False{}:
      {==}
    case True{}:
      {==}

# --- 16. Custom ACP Harnesses: Automated Probe, Admission & Safety ----------

def Laws.custom_acp_missing_binary_blocked(j, i, s, h, d):
  {==}

def Laws.custom_acp_bad_jsonrpc_blocked(b, i, s, h, d):
  match b:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.custom_acp_failed_initialize_blocked(b, j, s, h, d):
  match b j:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.custom_acp_failed_session_new_blocked(b, j, i, h, d):
  match b j i:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.custom_acp_host_callback_crash_blocked(b, j, i, s, d):
  match b j i s:
    case True{} True{} True{} True{}:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} False{} _:
      {==}
    case True{} False{} _ _:
      {==}
    case False{} _ _ _:
      {==}

def Laws.custom_acp_all_blockers_with_design_gaps_warns():
  {==}

def Laws.custom_acp_all_checks_pass():
  {==}

def Laws.custom_acp_unverified_never_admitted(v, ack):
  match v ack:
    case CustomAcp.VerdictPass{} True{}:
      {==}
    case CustomAcp.VerdictPass{} False{}:
      {==}
    case CustomAcp.VerdictWarnings{} True{}:
      {==}
    case CustomAcp.VerdictWarnings{} False{}:
      {==}
    case CustomAcp.VerdictBlocked{} True{}:
      {==}
    case CustomAcp.VerdictBlocked{} False{}:
      {==}

def Laws.custom_acp_blocked_never_admitted(ack, verified):
  match ack verified:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.custom_acp_warnings_require_ack():
  {==}

def Laws.custom_acp_warnings_admitted_when_acked():
  {==}

def Laws.custom_acp_pass_admitted_when_verified(ack):
  match ack:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.custom_acp_sandbox_required_readonly(ok):
  {==}

def Laws.custom_acp_sandbox_required_edit(ok):
  {==}

def Laws.custom_acp_refuses_host_fs_read():
  {==}

def Laws.custom_acp_refuses_host_fs_write():
  {==}

def Laws.custom_acp_refuses_host_terminal():
  {==}

def Laws.custom_acp_never_selects_allow_always():
  {==}

def Laws.custom_acp_never_selects_reject_always():
  {==}

def Laws.custom_acp_readonly_never_bypasses_perm_config():
  {==}

def Laws.custom_acp_readonly_never_auto_perm_config():
  {==}

def Laws.custom_acp_edit_never_bypasses_perm_config():
  {==}

def Laws.custom_acp_edit_never_auto_perm_config():
  {==}

def Laws.custom_acp_full_allows_bypass_perm_config():
  {==}

def Laws.custom_acp_tool_builtin_always_allowed(c):
  {==}

def Laws.custom_acp_tool_configured_allowed():
  {==}

def Laws.custom_acp_tool_unconfigured_never_allowed():
  {==}

def Laws.custom_acp_tool_invalid_never_allowed(c):
  {==}

def Laws.custom_acp_deleted_never_retains_grants(g, c):
  match g c:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.custom_acp_unconfigured_never_retains_grants(g, p):
  match g:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.custom_acp_gateway_never_readonly(gw, gr):
  {==}

def Laws.custom_acp_gateway_never_edit(gw, gr):
  {==}

def Laws.custom_acp_gateway_full_requires_both():
  {==}

def Laws.custom_acp_gateway_unavailable_never_granted(perm, gr):
  match perm:
    case CustomAcp.PermFull{}:
      {==}
    case CustomAcp.PermReadOnly{}:
      {==}
    case CustomAcp.PermEdit{}:
      {==}

def Laws.delimited_editing_always_wins(d, tx, em, p, s):
  {==}

def Laws.delimited_editing_hides_toggle(d, tx, em, p, s):
  {==}

def Laws.delimited_empty_never_shows_table(d, tx, p, s):
  match d tx:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.delimited_empty_hides_toggle(d, tx, p, s):
  match d tx:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.delimited_unreadable_falls_back(s):
  {==}

def Laws.delimited_unreadable_hides_toggle(s):
  {==}

def Laws.delimited_valid_defaults_to_table():
  {==}

def Laws.delimited_valid_switches_to_source():
  {==}

def Laws.delimited_valid_shows_toggle(s):
  match s:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.delimited_truncated_drops_unterminated_row():
  {==}

def Laws.delimited_terminated_row_always_emitted(tr):
  {==}

def Laws.delimited_copy_refused_when_truncated(ed, f, tx, em, w):
  match ed f tx em:
    case True{} _ _ _:
      {==}
    case False{} True{} _ _:
      {==}
    case False{} False{} False{} _:
      {==}
    case False{} False{} True{} True{}:
      {==}
    case False{} False{} True{} False{}:
      {==}

def Laws.delimited_copy_allowed_when_whole_text():
  {==}

def Laws.project_preview_requires_root(m, c):
  {==}

def Laws.project_preview_refuses_message_id(r, c):
  match r:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.project_preview_refuses_non_cwd_root(r, m):
  match r m:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.project_preview_allows_project_cwd():
  {==}

def Laws.preview_select_refused_without_chat(a):
  {==}

def Laws.preview_select_refused_when_not_annotating(c):
  match c:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.preview_problems_bar_hidden_without_chat_and_problems(i):
  {==}

def Laws.preview_edit_tab_hidden_without_chat(f):
  {==}

def Laws.preview_edit_tab_requires_folder(c):
  match c:
    case True{}:
      {==}
    case False{}:
      {==}

# --- 17. Native Agent-Generated Media (Image/Audio/Video): Gate & Tool Filter -

def Laws.generated_media_over_count_cap_refused(sz, mag, mime, km, src, p):
  {==}

def Laws.generated_media_over_size_cap_refused(cnt, mag, mime, km, src, p):
  match cnt:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.generated_media_invalid_magic_refused(cnt, sz, mime, km, src, p):
  match cnt sz:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.generated_media_disallowed_mime_refused(cnt, sz, mag, km, src, p):
  match cnt sz mag:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.generated_media_kind_mismatch_refused(cnt, sz, mag, mime, src, p):
  match cnt sz mag mime:
    case True{} True{} True{} True{}:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} False{} _:
      {==}
    case True{} False{} _ _:
      {==}
    case False{} _ _ _:
      {==}

def Laws.generated_media_file_outside_root_refused(cnt, sz, mag, mime, km):
  match cnt sz mag mime km:
    case True{} True{} True{} True{} True{}:
      {==}
    case True{} True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} False{} _:
      {==}
    case True{} True{} False{} _ _:
      {==}
    case True{} False{} _ _ _:
      {==}
    case False{} _ _ _ _:
      {==}

def Laws.generated_media_file_in_dot_git_refused(cnt, sz, mag, mime, km, nul, inside, withheld, reg):
  match cnt sz mag mime km nul inside:
    case True{} True{} True{} True{} True{} False{} True{}:
      {==}
    case True{} True{} True{} True{} True{} False{} False{}:
      {==}
    case True{} True{} True{} True{} True{} True{} _:
      {==}
    case True{} True{} True{} True{} False{} _ _:
      {==}
    case True{} True{} True{} False{} _ _ _:
      {==}
    case True{} True{} False{} _ _ _ _:
      {==}
    case True{} False{} _ _ _ _ _:
      {==}
    case False{} _ _ _ _ _ _:
      {==}

def Laws.generated_media_file_withheld_refused(cnt, sz, mag, mime, km, nul, inside, git, reg):
  match cnt sz mag mime km nul inside git:
    case True{} True{} True{} True{} True{} False{} True{} False{}:
      {==}
    case True{} True{} True{} True{} True{} False{} True{} True{}:
      {==}
    case True{} True{} True{} True{} True{} False{} False{} _:
      {==}
    case True{} True{} True{} True{} True{} True{} _ _:
      {==}
    case True{} True{} True{} True{} False{} _ _ _:
      {==}
    case True{} True{} True{} False{} _ _ _ _:
      {==}
    case True{} True{} False{} _ _ _ _ _:
      {==}
    case True{} False{} _ _ _ _ _ _:
      {==}
    case False{} _ _ _ _ _ _ _:
      {==}

def Laws.generated_media_valid_inline_allowed(p):
  {==}

def Laws.generated_media_valid_file_allowed():
  {==}

def Laws.tool_media_read_only_never_emitted(gw):
  {==}

def Laws.tool_media_gateway_never_emitted(ro):
  match ro:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.running_brief_synthesis_reused_without_force():
  {==}

def Laws.forced_brief_synthesis_always_runs(s):
  match s:
    case Proj.BriefSynthIdle{}:
      {==}
    case Proj.BriefSynthRunning{}:
      {==}
    case Proj.BriefSynthReady{}:
      {==}
    case Proj.BriefSynthFailed{}:
      {==}

def Laws.non_running_brief_synthesis_starts(f):
  match f:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.stale_controller_never_commits_brief_synthesis(v, g, p):
  {==}

def Laws.stale_version_never_commits_brief_synthesis(c, g, p):
  match c:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.moved_chat_never_commits_brief_synthesis(c, v, p):
  match c v:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.inactive_project_never_commits_brief_synthesis(c, v, g):
  match c v g:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.current_brief_synthesis_commits():
  {==}

def Laws.stale_version_drops_held_brief_push(s, r):
  match s:
    case Proj.BriefSynthIdle{}:
      {==}
    case Proj.BriefSynthRunning{}:
      {==}
    case Proj.BriefSynthReady{}:
      {==}
    case Proj.BriefSynthFailed{}:
      {==}

def Laws.idle_or_running_brief_drops_held_push(v, r):
  match v r:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.mismatched_brief_outcome_drops_held_push(v):
  match v:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.matching_brief_outcome_flushes_held_push():
  {==}

def Laws.brief_deep_link_never_autostarts_synthesis(ex, ans):
  match ex ans:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.existing_brief_synthesis_never_autostarts_duplicate(link, ans):
  match link ans:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.unanswered_brief_dialog_never_autostarts_synthesis(ex, link):
  match ex link:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.manual_finalize_without_existing_starts_synthesis():
  {==}

def Laws.brief_synthesis_rewind_always_idle(s):
  match s:
    case Proj.BriefSynthIdle{}:
      {==}
    case Proj.BriefSynthRunning{}:
      {==}
    case Proj.BriefSynthReady{}:
      {==}
    case Proj.BriefSynthFailed{}:
      {==}

def Laws.brief_synthesis_rewind_clears_non_idle():
  {==}

def Laws.brief_synthesis_rewind_idle_noop():
  {==}

def Laws.brief_dialog_closes_when_synthesis_cleared():
  {==}

def Laws.brief_dialog_stays_open_without_prior_synthesis(hs, sav, stp, man):
  {==}

def Laws.brief_dialog_stays_open_while_synthesis_present(had, sav, stp, man):
  match had:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.brief_dialog_stays_open_while_saving(had, hs, stp, man):
  match had hs:
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}
    case False{} _:
      {==}

def Laws.brief_dialog_stays_open_while_stopping(had, hs, sav, man):
  match had hs sav:
    case True{} False{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} True{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.brief_dialog_stays_open_while_manual(had, hs, sav, stp):
  match had hs sav stp:
    case True{} False{} False{} False{}:
      {==}
    case True{} False{} False{} True{}:
      {==}
    case True{} False{} True{} _:
      {==}
    case True{} True{} _ _:
      {==}
    case False{} _ _ _:
      {==}

# --- Default-disabled telemetry for coding agents and third-party tools ---

def Laws.telemetry_default_sets_opt_out():
  {==}

def Laws.telemetry_default_drops_opt_in_override():
  {==}

def Laws.telemetry_never_touches_unrelated_var(enabled):
  match enabled:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.telemetry_opt_in_leaves_env_ambient(v):
  match v:
    case Sec.TelemetryOptOut{}:
      {==}
    case Sec.TelemetryOptInOverride{}:
      {==}
    case Sec.TelemetryUnrelated{}:
      {==}

def Laws.telemetry_cli_flag_never_emitted_when_enabled(known, meets):
  match known meets:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.telemetry_cli_flag_never_emitted_when_version_unknown(enabled, meets):
  match enabled meets:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.telemetry_cli_flag_never_emitted_below_min_version(enabled, known):
  match enabled known:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.telemetry_cli_flag_emitted_when_disabled_and_supported():
  {==}

def Laws.telemetry_isolated_always_disabled(enabled):
  match enabled:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.telemetry_default_config_disabled(isolated):
  match isolated:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.seasonal_default_enabled_when_unset():
  {==}

def Laws.seasonal_disabled_when_off():
  {==}

def Laws.seasonal_enabled_on_unknown_value():
  {==}

def Laws.seasonal_disabled_always_none(lang, solar, lunar, leap):
  {==}

def Laws.seasonal_en_never_shows_lunar_festival(enabled, solar, lunar, leap):
  match enabled:
    case False{}:
      {==}
    case True{}:
      match solar:
        case Feat.SolarNone{}:
          {==}
        case Feat.SolarNewYear{}:
          {==}
        case Feat.SolarChristmas{}:
          {==}
        case Feat.SolarValentines{}:
          {==}
        case Feat.SolarHalloweenEarly{}:
          {==}
        case Feat.SolarHalloweenLate{}:
          {==}
        case Feat.SolarThanksgiving{}:
          {==}

def Laws.seasonal_zh_never_shows_thanksgiving(enabled, solar, lunar, leap):
  match enabled:
    case False{}:
      {==}
    case True{}:
      match solar:
        case Feat.SolarNewYear{}:
          {==}
        case Feat.SolarChristmas{}:
          {==}
        case Feat.SolarNone{}:
          match lunar:
            case Feat.LunarEve{}:
              {==}
            case Feat.LunarNone{}:
              {==}
            case Feat.LunarNewYearDays{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
            case Feat.LunarLantern{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
            case Feat.LunarDragonBoat{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
            case Feat.LunarMidAutumn{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
        case Feat.SolarValentines{}:
          match lunar:
            case Feat.LunarEve{}:
              {==}
            case Feat.LunarNone{}:
              {==}
            case Feat.LunarNewYearDays{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
            case Feat.LunarLantern{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
            case Feat.LunarDragonBoat{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
            case Feat.LunarMidAutumn{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
        case Feat.SolarHalloweenEarly{}:
          match lunar:
            case Feat.LunarEve{}:
              {==}
            case Feat.LunarNone{}:
              {==}
            case Feat.LunarNewYearDays{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
            case Feat.LunarLantern{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
            case Feat.LunarDragonBoat{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
            case Feat.LunarMidAutumn{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
        case Feat.SolarHalloweenLate{}:
          match lunar:
            case Feat.LunarEve{}:
              {==}
            case Feat.LunarNone{}:
              {==}
            case Feat.LunarNewYearDays{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
            case Feat.LunarLantern{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
            case Feat.LunarDragonBoat{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
            case Feat.LunarMidAutumn{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
        case Feat.SolarThanksgiving{}:
          match lunar:
            case Feat.LunarEve{}:
              {==}
            case Feat.LunarNone{}:
              {==}
            case Feat.LunarNewYearDays{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
            case Feat.LunarLantern{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
            case Feat.LunarDragonBoat{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}
            case Feat.LunarMidAutumn{}:
              match leap:
                case False{}:
                  {==}
                case True{}:
                  {==}

def Laws.seasonal_zh_lny_beats_valentines():
  {==}

def Laws.seasonal_zh_lantern_beats_valentines():
  {==}

def Laws.seasonal_en_valentines_on_lny_overlap():
  {==}

def Laws.seasonal_leap_lny_never_lunar_festival(enabled, lang, solar):
  match enabled:
    case False{}:
      {==}
    case True{}:
      match lang:
        case Feat.SeasonLangZhTw{}:
          match solar:
            case Feat.SolarNewYear{}:
              {==}
            case Feat.SolarChristmas{}:
              {==}
            case Feat.SolarNone{}:
              {==}
            case Feat.SolarValentines{}:
              {==}
            case Feat.SolarHalloweenEarly{}:
              {==}
            case Feat.SolarHalloweenLate{}:
              {==}
            case Feat.SolarThanksgiving{}:
              {==}
        case Feat.SeasonLangEn{}:
          match solar:
            case Feat.SolarNewYear{}:
              {==}
            case Feat.SolarChristmas{}:
              {==}
            case Feat.SolarNone{}:
              {==}
            case Feat.SolarValentines{}:
              {==}
            case Feat.SolarHalloweenEarly{}:
              {==}
            case Feat.SolarHalloweenLate{}:
              {==}
            case Feat.SolarThanksgiving{}:
              {==}

def Laws.seasonal_leap_lantern_never_lunar_festival(enabled, lang, solar):
  match enabled:
    case False{}:
      {==}
    case True{}:
      match lang:
        case Feat.SeasonLangZhTw{}:
          match solar:
            case Feat.SolarNewYear{}:
              {==}
            case Feat.SolarChristmas{}:
              {==}
            case Feat.SolarNone{}:
              {==}
            case Feat.SolarValentines{}:
              {==}
            case Feat.SolarHalloweenEarly{}:
              {==}
            case Feat.SolarHalloweenLate{}:
              {==}
            case Feat.SolarThanksgiving{}:
              {==}
        case Feat.SeasonLangEn{}:
          match solar:
            case Feat.SolarNewYear{}:
              {==}
            case Feat.SolarChristmas{}:
              {==}
            case Feat.SolarNone{}:
              {==}
            case Feat.SolarValentines{}:
              {==}
            case Feat.SolarHalloweenEarly{}:
              {==}
            case Feat.SolarHalloweenLate{}:
              {==}
            case Feat.SolarThanksgiving{}:
              {==}

def Laws.seasonal_leap_dragon_boat_never_lunar_festival(enabled, lang, solar):
  match enabled:
    case False{}:
      {==}
    case True{}:
      match lang:
        case Feat.SeasonLangZhTw{}:
          match solar:
            case Feat.SolarNewYear{}:
              {==}
            case Feat.SolarChristmas{}:
              {==}
            case Feat.SolarNone{}:
              {==}
            case Feat.SolarValentines{}:
              {==}
            case Feat.SolarHalloweenEarly{}:
              {==}
            case Feat.SolarHalloweenLate{}:
              {==}
            case Feat.SolarThanksgiving{}:
              {==}
        case Feat.SeasonLangEn{}:
          match solar:
            case Feat.SolarNewYear{}:
              {==}
            case Feat.SolarChristmas{}:
              {==}
            case Feat.SolarNone{}:
              {==}
            case Feat.SolarValentines{}:
              {==}
            case Feat.SolarHalloweenEarly{}:
              {==}
            case Feat.SolarHalloweenLate{}:
              {==}
            case Feat.SolarThanksgiving{}:
              {==}

def Laws.seasonal_leap_mid_autumn_never_lunar_festival(enabled, lang, solar):
  match enabled:
    case False{}:
      {==}
    case True{}:
      match lang:
        case Feat.SeasonLangZhTw{}:
          match solar:
            case Feat.SolarNewYear{}:
              {==}
            case Feat.SolarChristmas{}:
              {==}
            case Feat.SolarNone{}:
              {==}
            case Feat.SolarValentines{}:
              {==}
            case Feat.SolarHalloweenEarly{}:
              {==}
            case Feat.SolarHalloweenLate{}:
              {==}
            case Feat.SolarThanksgiving{}:
              {==}
        case Feat.SeasonLangEn{}:
          match solar:
            case Feat.SolarNewYear{}:
              {==}
            case Feat.SolarChristmas{}:
              {==}
            case Feat.SolarNone{}:
              {==}
            case Feat.SolarValentines{}:
              {==}
            case Feat.SolarHalloweenEarly{}:
              {==}
            case Feat.SolarHalloweenLate{}:
              {==}
            case Feat.SolarThanksgiving{}:
              {==}

# --- Project hierarchical progress invariants ---

def Laws.project_progress_discovery_never_done(h, st, f, u):
  {==}

def Laws.project_progress_held_never_done(d, st, f, u):
  match d:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.project_progress_stalled_never_done(d, h, f, u):
  match d h:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} _:
      {==}

def Laws.project_progress_unfinished_cards_never_done(d, h, st, f):
  match d h st f:
    case False{} False{} False{} True{}:
      {==}
    case False{} False{} False{} False{}:
      {==}
    case False{} False{} True{} _:
      {==}
    case False{} True{} _ _:
      {==}
    case True{} _ _ _:
      {==}

def Laws.project_progress_handed_back_never_done(d, h, st, s, u):
  match d h st s:
    case False{} False{} False{} True{}:
      {==}
    case False{} False{} False{} False{}:
      {==}
    case False{} False{} True{} _:
      {==}
    case False{} True{} _ _:
      {==}
    case True{} _ _ _:
      {==}

def Laws.project_progress_clean_exec_task_is_done():
  {==}

def Laws.project_progress_undone_bucket_never_done(att, act):
  match att act:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.project_progress_no_exec_never_complete(all_done, unass, plan):
  {==}

def Laws.project_progress_incomplete_task_never_complete(has_exec, unass, plan):
  match has_exec:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.project_progress_unassigned_card_blocks_complete(has_exec, all_done, plan):
  match has_exec all_done:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.project_progress_pending_plan_blocks_complete(has_exec, all_done, unass):
  match has_exec all_done unass:
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}
    case True{} False{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.project_progress_all_satisfied_allows_complete():
  {==}

def Laws.project_progress_no_exec_never_active_phase(pw, pp, disc):
  match pw pp disc:
    case True{} _ _:
      {==}
    case False{} True{} _:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}

# --- Member character avatars & role costumes (bend/avatars.bend) -----------

def Laws.member_avatars_enabled_by_default():
  {==}

def Laws.member_avatars_env_off_disables_when_unset():
  {==}

def Laws.member_avatars_saved_on_overrides_env_off(env_off):
  match env_off:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.member_avatars_saved_off_overrides_env(env_off):
  match env_off:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.disabled_member_avatars_hides_art():
  {==}

def Laws.disabled_member_avatars_disables_profile_click(interactive):
  match interactive:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.enabled_interactive_member_profile_is_clickable():
  {==}

def Laws.non_interactive_member_never_opens_profile(enabled):
  match enabled:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.reduced_motion_disables_modal_animation(enabled):
  match enabled:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.disabled_avatars_disables_modal_animation(reduced_motion):
  match reduced_motion:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.lead_always_wears_lead_outfit(has_match, plain):
  match has_match plain:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.keyword_match_takes_matched_outfit(plain):
  match plain:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.plain_unmatched_member_uses_default_outfit():
  {==}

def Laws.custom_unmatched_role_uses_fallback_outfit():
  {==}

def Laws.custom_acp_uses_acp_species():
  {==}

def Laws.disabled_avatars_never_link_shared_profile(has_profile, inside_link):
  match has_profile inside_link:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.missing_profile_never_links_shared_profile(enabled, inside_link):
  match enabled inside_link:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.nested_link_never_wraps_shared_profile(enabled, has_profile):
  match enabled has_profile:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.enabled_resolved_shared_profile_links():
  {==}

def Laws.profile_role_body_scrolls_y():
  {==}

def Laws.profile_header_never_scrolls_y():
  {==}

def Laws.profile_stage_never_scrolls_y():
  {==}

def Laws.profile_meta_never_scrolls_y():
  {==}

def Laws.profile_role_heading_never_scrolls_y():
  {==}

# --- Pausing an added member (bend/member_pause.bend) -----------------------

def Laws.paused_member_never_joins_new_team(installed, too_old, usable):
  match installed too_old usable:
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case True{} True{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.uninstalled_member_never_joins_new_team(too_old, usable, paused):
  {==}

def Laws.too_old_member_never_joins_new_team(installed, usable, paused):
  match installed:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.unusable_member_never_joins_new_team(installed, too_old, paused):
  match installed too_old:
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}
    case False{} _:
      {==}

def Laws.active_ready_member_can_join_new_team():
  {==}

def Laws.paused_member_never_speaks():
  {==}

def Laws.resumed_member_can_speak():
  {==}

def Laws.paused_lead_never_runs(available):
  match available:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.active_available_lead_can_run():
  {==}

def Laws.paused_member_never_newly_assigned():
  {==}

def Laws.existing_paused_member_can_remain_in_team_metadata():
  {==}

def Laws.active_member_always_assignable(same):
  {==}

def Laws.paused_member_stays_visible_in_overview(ready):
  match ready:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.paused_member_overview_is_paused(installed, too_old, usable):
  {==}

def Laws.active_ready_member_overview_is_ready():
  {==}

def Laws.folder_preview_rejects_non_file(e, sym, safe):
  match e:
    case Sec.EntryCompose{}:
      {==}
    case Sec.EntryDockerfile{}:
      {==}
    case Sec.EntryPackageJson{}:
      {==}
    case Sec.EntryIndexHtml{}:
      {==}
    case Sec.EntryOtherHtml{}:
      {==}
    case Sec.EntryOther{}:
      {==}

def Laws.folder_preview_rejects_symlink(e, is_f, safe):
  match e is_f:
    case Sec.EntryCompose{} True{}:
      {==}
    case Sec.EntryCompose{} False{}:
      {==}
    case Sec.EntryDockerfile{} True{}:
      {==}
    case Sec.EntryDockerfile{} False{}:
      {==}
    case Sec.EntryPackageJson{} True{}:
      {==}
    case Sec.EntryPackageJson{} False{}:
      {==}
    case Sec.EntryIndexHtml{} True{}:
      {==}
    case Sec.EntryIndexHtml{} False{}:
      {==}
    case Sec.EntryOtherHtml{} _:
      {==}
    case Sec.EntryOther{} _:
      {==}

def Laws.folder_preview_rejects_unsafe_path(e, is_f, sym):
  match e is_f sym:
    case Sec.EntryCompose{} True{} False{}:
      {==}
    case Sec.EntryCompose{} True{} True{}:
      {==}
    case Sec.EntryCompose{} False{} _:
      {==}
    case Sec.EntryDockerfile{} True{} False{}:
      {==}
    case Sec.EntryDockerfile{} True{} True{}:
      {==}
    case Sec.EntryDockerfile{} False{} _:
      {==}
    case Sec.EntryPackageJson{} True{} False{}:
      {==}
    case Sec.EntryPackageJson{} True{} True{}:
      {==}
    case Sec.EntryPackageJson{} False{} _:
      {==}
    case Sec.EntryIndexHtml{} True{} False{}:
      {==}
    case Sec.EntryIndexHtml{} True{} True{}:
      {==}
    case Sec.EntryIndexHtml{} False{} _:
      {==}
    case Sec.EntryOtherHtml{} _ _:
      {==}
    case Sec.EntryOther{} _ _:
      {==}

def Laws.folder_preview_rejects_other_html(is_f, sym, safe):
  {==}

def Laws.folder_preview_rejects_other_file(is_f, sym, safe):
  {==}

def Laws.folder_preview_accepts_compose():
  {==}

def Laws.folder_preview_accepts_dockerfile():
  {==}

def Laws.folder_preview_accepts_package_json():
  {==}

def Laws.folder_preview_accepts_index_html():
  {==}

def Laws.preview_folder_button_hidden_without_preview(p):
  {==}

def Laws.preview_folder_button_hidden_for_ineligible_folder(h):
  match h:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.preview_folder_button_shown_when_eligible():
  {==}

def Laws.project_goal_empty_never_folds(ex, op):
  {==}

def Laws.project_goal_within_lines_never_folds(g, op):
  match g:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.project_goal_opened_never_folds(g, ex):
  match g ex:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.project_goal_long_starts_folded():
  {==}

def Laws.project_goal_empty_hides_toggle(ex):
  {==}

def Laws.project_goal_within_lines_hides_toggle(g):
  match g:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.project_goal_long_shows_toggle():
  {==}

def Laws.project_goal_folded_always_has_toggle(g, ex, op):
  match g ex op:
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}
    case True{} False{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.card_answer_never_authorizes():
  {==}

def Laws.ui_reply_never_authorizes():
  {==}

def Laws.scheduled_never_resets_wakes_in_a_row(rest):
  {==}

def Laws.suggested_never_resets_wakes_in_a_row(rest):
  {==}

def Laws.deleted_sender_held_never_delivers(same_group, still_sending):
  {==}

def Laws.departed_sender_held_never_delivers(deleted, still_sending):
  match deleted:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.sending_sender_held_never_delivers(deleted, same_group):
  match deleted same_group:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.review_release_to_sending_checks_cycle():
  {==}

def Laws.review_release_to_none_checks_cycle():
  {==}

def Laws.cancelled_make_up_timer_never_starts(gen_matches):
  {==}

def Laws.pending_make_up_timer_never_starts(gen_matches):
  {==}

def Laws.fired_make_up_timer_never_starts(gen_matches):
  {==}

def Laws.stale_generation_never_fires_claim(status):
  match status:
    case Dur.TimerPending{}:
      {==}
    case Dur.TimerClaimed{}:
      {==}
    case Dur.TimerFired{}:
      {==}
    case Dur.TimerCancelled{}:
      {==}

def Laws.matching_claimed_timer_may_start():
  {==}

def Laws.edit_empty_execute_never_auto_allows(is_publish):
  {==}

def Laws.edit_publish_never_auto_allows(has_command):
  match has_command:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.edit_ordinary_execute_auto_allows():
  {==}

# --- 19. Cost optimization (workspace_index & loopback LLM cost proxy) -------

def Laws.workspace_index_off_never_granted(meets_min, has_gw):
  {==}

def Laws.workspace_index_below_threshold_never_granted(enabled, has_gw):
  match enabled:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.workspace_index_without_gateway_never_granted(enabled, meets_min):
  match enabled meets_min:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.workspace_index_symlink_never_indexed(sens, skip, size, prot):
  {==}

def Laws.workspace_index_sensitive_never_indexed(sym, skip, size, prot):
  match sym:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.workspace_index_protected_never_indexed(sym, sens, skip, size):
  match sym sens skip size:
    case False{} False{} False{} True{}:
      {==}
    case False{} False{} False{} False{}:
      {==}
    case False{} False{} True{} _:
      {==}
    case False{} True{} _ _:
      {==}
    case True{} _ _ _:
      {==}

def Laws.workspace_sql_write_keyword_always_rejected(sel, single, within):
  match sel single:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.workspace_sql_multi_statement_always_rejected(sel, wr, within):
  match sel:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.compaction_never_modifies_errors(off, patched, min_c):
  match off:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.compaction_never_remodifies_patched_block(off, err, min_c):
  match off err:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} _:
      {==}

def Laws.compaction_off_never_modifies(err, patched, min_c):
  {==}

def Laws.proxy_never_admits_non_loopback_host(has_origin, known):
  {==}

def Laws.proxy_never_admits_browser_origin(loopback, known):
  match loopback:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.proxy_never_admits_unknown_route(loopback, has_origin):
  match loopback has_origin:
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}
    case False{} _:
      {==}

def Laws.proxy_route_never_eligible_when_not_ready(custom, first_party, open_api):
  {==}

def Laws.workspace_index_skip_dir_never_indexed(sym, sens, size, prot):
  match sym sens:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} _:
      {==}

def Laws.workspace_index_oversized_never_indexed(sym, sens, skip, prot):
  match sym sens skip:
    case False{} False{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} True{} _:
      {==}
    case True{} _ _:
      {==}

def Laws.workspace_sql_non_select_always_rejected(single, wr, within):
  {==}

def Laws.workspace_sql_overlong_always_rejected(sel, single, wr):
  match sel single wr:
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}
    case True{} False{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.proxy_route_neither_target_never_eligible(ready):
  match ready:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.proxy_route_open_api_backend_eligible_when_ready(custom, first_party):
  match custom first_party:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.proxy_route_supported_first_party_eligible_when_ready(custom, open_api):
  match custom open_api:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.proxy_passthrough_never_counts_savings(ok, saved):
  {==}

def Laws.proxy_failed_status_never_counts_savings(pass, saved):
  match pass:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.proxy_zero_saved_never_counts_savings(pass, ok):
  match pass ok:
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}
    case True{} _:
      {==}

def Laws.proxy_ok_call_with_savings_counts():
  {==}

def Laws.missing_compaction_never_shows_row(saved):
  {==}

def Laws.zero_compaction_savings_never_shows_row(has):
  match has:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.positive_compaction_savings_shows_row():
  {==}

def Laws.decision_row_never_alters_reported_subtotal(is_compaction):
  {==}

def Laws.compaction_row_never_alters_reported_subtotal(is_decision):
  match is_decision:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.billable_row_counts_in_reported_subtotal():
  {==}

def Laws.cache_drift_never_claims_stable(has_stable):
  match has_stable:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.zero_stable_turns_never_claims_stable(has_drift):
  {==}

def Laws.stable_without_drift_claims_stable():
  {==}
# --- Ask the Project (read-only lead Q&A & task routing) --------------------

def Laws.project_composer_always_defaults_to_ask_lead(has_tasks, any_active):
  {==}

def Laws.default_target_never_triggers_idle_broadcast_hint(has_tasks, any_active):
  match any_active:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.default_target_never_wakes_task(has_tasks, any_active, recipient_exists):
  match recipient_exists:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.idle_broadcast_always_shows_warning_hint():
  {==}

def Laws.active_project_never_shows_idle_broadcast_hint(target):
  match target:
    case Proj.TargetAskLead{}:
      {==}
    case Proj.TargetAllTasks{}:
      {==}
    case Proj.TargetNamedTask{}:
      {==}

def Laws.ask_lead_never_shows_idle_broadcast_hint(any_active):
  match any_active:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.named_task_never_shows_idle_broadcast_hint(any_active):
  match any_active:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.ask_lead_submit_never_wakes_task(recipient_exists):
  match recipient_exists:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.all_tasks_submit_never_wakes_task(recipient_exists):
  match recipient_exists:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.named_task_submit_requires_existing_target():
  {==}

def Laws.named_task_submit_existing_wakes_task():
  {==}

def Laws.ask_project_route_refuses_missing_task(is_discovery):
  match is_discovery:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.ask_project_route_refuses_discovery_task(exists):
  match exists:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.ask_project_route_allows_existing_execution_task():
  {==}

def Laws.ask_route_without_user_confirmation_never_wakes_task(exists, is_discovery):
  {==}

def Laws.ask_route_missing_task_never_wakes_task(user_confirmed, is_discovery):
  match user_confirmed is_discovery:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.ask_route_discovery_never_wakes_task(user_confirmed, exists):
  match user_confirmed exists:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.ask_route_confirmed_execution_task_wakes():
  {==}

def Laws.ask_adjustment_without_confirmation_never_starts(has_suggestion, busy):
  {==}

def Laws.ask_adjustment_without_suggestion_never_starts(confirmed, busy):
  match confirmed:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.ask_adjustment_while_busy_never_starts(confirmed, has_suggestion):
  match confirmed has_suggestion:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.ask_adjustment_confirmed_idle_starts():
  {==}

def Laws.lead_project_message_never_visible_to_tasks(to_user, held, is_self, is_broadcast, targets_thread):
  match to_user:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.user_project_message_never_visible_to_tasks(to_lead, held, is_self, is_broadcast, targets_thread):
  {==}

def Laws.held_project_message_never_visible_to_tasks(to_user, to_lead, is_self, is_broadcast, targets_thread):
  match to_user to_lead:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.self_project_message_never_visible_to_tasks(to_user, to_lead, held, is_broadcast, targets_thread):
  match to_user to_lead held:
    case True{} _ _:
      {==}
    case False{} True{} _:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}

def Laws.discovery_never_receives_task_message(to_user, to_lead, held, is_self, is_broadcast, targets_thread):
  {==}

def Laws.project_ask_stale_run_never_commits(not_closing, is_project, streaming):
  {==}

def Laws.project_ask_closing_never_commits(current, is_project, streaming):
  match current:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.project_ask_demoted_group_never_commits(current, not_closing, streaming):
  match current not_closing:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.project_ask_resolved_msg_never_commits(current, not_closing, is_project):
  match current not_closing is_project:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.project_ask_valid_run_commits():
  {==}

def Laws.project_ask_streaming_blocks_followup(exists, same_project, paused, closing):
  match exists same_project:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.project_ask_paused_lead_blocks_followup(exists, same_project, streaming, closing):
  match exists same_project streaming:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.project_ask_cross_project_blocks_followup(exists, streaming, paused, closing):
  match exists:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.project_ask_missing_thread_blocks_followup(same_project, streaming, paused, closing):
  {==}

def Laws.project_ask_closing_blocks_followup(exists, same_project, streaming, paused):
  match exists same_project streaming paused:
    case True{} True{} False{} False{}:
      {==}
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} True{} _:
      {==}
    case True{} False{} _ _:
      {==}
    case False{} _ _ _:
      {==}

def Laws.project_ask_valid_followup_can_send():
  {==}

def Laws.project_message_default_sort_is_newest():
  {==}

def Laws.project_message_newest_higher_ts_first(seq_cmp):
  {==}

def Laws.project_message_newest_lower_ts_after(seq_cmp):
  {==}

def Laws.project_message_newest_tie_higher_seq_first():
  {==}

def Laws.project_message_oldest_lower_ts_first(seq_cmp):
  {==}

def Laws.project_message_oldest_higher_ts_after(seq_cmp):
  {==}

def Laws.project_message_oldest_tie_lower_seq_first():
  {==}

def Laws.project_message_equal_ts_and_seq_is_equal(sort):
  match sort:
    case Proj.MsgSortNewest{}:
      {==}
    case Proj.MsgSortOldest{}:
      {==}

def Laws.project_message_newest_and_oldest_are_reverse(ts_cmp, seq_cmp):
  match ts_cmp:
    case Proj.CmpLt{}:
      {==}
    case Proj.CmpEq{}:
      {==}
    case Proj.CmpGt{}:
      {==}

def Laws.project_ask_delta_applies_to_matching_streaming():
  {==}

def Laws.project_ask_delta_wrong_id_ignored(status):
  match status:
    case Proj.AskStreaming{}:
      {==}
    case Proj.AskDone{}:
      {==}
    case Proj.AskError{}:
      {==}
    case Proj.AskAborted{}:
      {==}

def Laws.project_ask_delta_never_mutates_done(id_matches):
  {==}

def Laws.project_ask_delta_never_mutates_error(id_matches):
  {==}

def Laws.project_ask_delta_never_mutates_aborted(id_matches):
  {==}

def Laws.project_ask_merge_never_regresses_done(prev_longer):
  {==}

def Laws.project_ask_merge_never_regresses_error(prev_longer):
  {==}

def Laws.project_ask_merge_never_regresses_aborted(prev_longer):
  {==}

def Laws.project_ask_merge_never_shortens_live_stream():
  {==}

def Laws.project_ask_merge_accepts_done_transition(prev_longer):
  {==}

def Laws.project_ask_merge_accepts_error_transition(prev_longer):
  {==}

def Laws.project_ask_merge_accepts_aborted_transition(prev_longer):
  {==}

def Laws.project_ask_empty_without_text_or_attachments():
  {==}

def Laws.project_ask_accepts_attachments_only():
  {==}

def Laws.project_ask_accepts_text_only():
  {==}

def Laws.project_ask_edit_requires_existing_thread(same_proj, is_user, streaming, paused, closing, has_content):
  {==}

def Laws.project_ask_edit_requires_same_project(exists, is_user, streaming, paused, closing, has_content):
  match exists:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.project_ask_edit_requires_user_message(exists, same_proj, streaming, paused, closing, has_content):
  match exists same_proj:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.project_ask_edit_refuses_while_streaming(exists, same_proj, is_user, paused, closing, has_content):
  match exists same_proj is_user:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.project_ask_edit_refuses_when_lead_paused(exists, same_proj, is_user, streaming, closing, has_content):
  match exists same_proj is_user streaming:
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} True{}:
      {==}
    case True{} True{} False{} _:
      {==}
    case True{} False{} _ _:
      {==}
    case False{} _ _ _:
      {==}

def Laws.project_ask_edit_refuses_when_closing_or_deleting(exists, same_proj, is_user, streaming, paused, has_content):
  match exists same_proj is_user streaming paused:
    case True{} True{} True{} False{} False{}:
      {==}
    case True{} True{} True{} False{} True{}:
      {==}
    case True{} True{} True{} True{} _:
      {==}
    case True{} True{} False{} _ _:
      {==}
    case True{} False{} _ _ _:
      {==}
    case False{} _ _ _ _:
      {==}

def Laws.project_ask_edit_refuses_empty_content(exists, same_proj, is_user, streaming, paused, closing):
  match exists same_proj is_user streaming paused closing:
    case True{} True{} True{} False{} False{} False{}:
      {==}
    case True{} True{} True{} False{} False{} True{}:
      {==}
    case True{} True{} True{} False{} True{} _:
      {==}
    case True{} True{} True{} True{} _ _:
      {==}
    case True{} True{} False{} _ _ _:
      {==}
    case True{} False{} _ _ _ _:
      {==}
    case False{} _ _ _ _ _:
      {==}

def Laws.project_ask_edit_allows_valid_user_message():
  {==}

def Laws.project_ask_uploads_denied_to_other_runs(same_proj, same_thread, has_att):
  {==}

def Laws.project_ask_uploads_denied_to_other_projects(is_ask, same_thread, has_att):
  match is_ask:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.project_ask_uploads_denied_to_sibling_threads(is_ask, same_proj, has_att):
  match is_ask same_proj:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.project_ask_uploads_denied_without_attachments(is_ask, same_proj, same_thread):
  match is_ask same_proj same_thread:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.project_ask_uploads_allowed_only_for_owning_thread_with_attachments():
  {==}

def Laws.project_ask_toolless_disabled_with_uploads(is_sub, has_folder, has_goal):
  match is_sub has_folder has_goal:
    case True{} False{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} True{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.project_ask_toolless_disabled_with_project_folder(is_sub, has_goal, has_uploads):
  match is_sub:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.project_ask_toolless_disabled_with_goal_files(is_sub, has_folder, has_uploads):
  match is_sub has_folder:
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}
    case False{} _:
      {==}

def Laws.project_ask_toolless_enabled_only_for_sub_model_without_files():
  {==}

def Laws.project_ask_auto_open_never_for_all_tasks(succeeded, same_session, same_project, has_ask_id):
  {==}

def Laws.project_ask_auto_open_never_for_named_task(succeeded, same_session, same_project, has_ask_id):
  {==}

def Laws.project_ask_auto_open_never_on_failure(target, same_session, same_project, has_ask_id):
  match target:
    case Proj.TargetAskLead{}:
      {==}
    case Proj.TargetAllTasks{}:
      {==}
    case Proj.TargetNamedTask{}:
      {==}

def Laws.project_ask_auto_open_never_across_project_switch(target, succeeded, same_project, has_ask_id):
  match target succeeded:
    case Proj.TargetAskLead{} True{}:
      {==}
    case Proj.TargetAskLead{} False{}:
      {==}
    case Proj.TargetAllTasks{} _:
      {==}
    case Proj.TargetNamedTask{} _:
      {==}

def Laws.project_ask_auto_open_requires_same_project(target, succeeded, same_session, has_ask_id):
  match target succeeded same_session:
    case Proj.TargetAskLead{} True{} True{}:
      {==}
    case Proj.TargetAskLead{} True{} False{}:
      {==}
    case Proj.TargetAskLead{} False{} _:
      {==}
    case Proj.TargetAllTasks{} _ _:
      {==}
    case Proj.TargetNamedTask{} _ _:
      {==}

def Laws.project_ask_auto_open_requires_ask_id(target, succeeded, same_session, same_project):
  match target succeeded same_session same_project:
    case Proj.TargetAskLead{} True{} True{} True{}:
      {==}
    case Proj.TargetAskLead{} True{} True{} False{}:
      {==}
    case Proj.TargetAskLead{} True{} False{} _:
      {==}
    case Proj.TargetAskLead{} False{} _ _:
      {==}
    case Proj.TargetAllTasks{} _ _ _:
      {==}
    case Proj.TargetNamedTask{} _ _ _:
      {==}

def Laws.project_ask_auto_open_opens_valid_ask():
  {==}

def Laws.workspace_ask_chat_route_requires_existing(is_proj, has_sched, valid_set, valid_act):
  {==}

def Laws.workspace_ask_chat_route_allows_existing(is_proj, has_sched, valid_set, valid_act):
  {==}

def Laws.workspace_ask_automation_route_requires_existing_and_schedule(target_exists, is_proj, valid_set, valid_act):
  match target_exists:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.workspace_ask_automation_route_refuses_missing_chat(is_proj, has_sched, valid_set, valid_act):
  {==}

def Laws.workspace_ask_automation_route_allows_scheduled_existing(is_proj, valid_set, valid_act):
  {==}

def Laws.workspace_ask_project_route_requires_project_group(target_exists, has_sched, valid_set, valid_act):
  match target_exists:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.workspace_ask_project_route_refuses_missing_group(is_proj, has_sched, valid_set, valid_act):
  {==}

def Laws.workspace_ask_project_route_allows_project_group(has_sched, valid_set, valid_act):
  {==}

def Laws.workspace_ask_settings_route_requires_allowlisted_target(target_exists, is_proj, has_sched, valid_act):
  {==}

def Laws.workspace_ask_settings_route_allows_allowlisted_target(target_exists, is_proj, has_sched, valid_act):
  {==}

def Laws.workspace_ask_action_route_requires_allowlisted_target(target_exists, is_proj, has_sched, valid_set):
  {==}

def Laws.workspace_ask_action_route_allows_allowlisted_target(target_exists, is_proj, has_sched, valid_set):
  {==}

def Laws.workspace_ask_scheduled_chat_normalizes_to_automation():
  {==}

def Laws.workspace_ask_unscheduled_chat_stays_chat():
  {==}

def Laws.workspace_ask_disallowed_route_is_gone(kind, is_modal):
  match kind:
    case Feat.WRouteChat{}:
      {==}
    case Feat.WRouteAutomation{}:
      {==}
    case Feat.WRouteProject{}:
      {==}
    case Feat.WRouteSettings{}:
      {==}
    case Feat.WRouteAction{}:
      {==}

def Laws.workspace_ask_modal_action_opens_modal():
  {==}

def Laws.workspace_ask_navigation_action_navigates():
  {==}

def Laws.workspace_ask_no_route_effect_wakes(kind, allowed, is_modal):
  match kind allowed is_modal:
    case Feat.WRouteChat{} False{} _:
      {==}
    case Feat.WRouteChat{} True{} _:
      {==}
    case Feat.WRouteAutomation{} False{} _:
      {==}
    case Feat.WRouteAutomation{} True{} _:
      {==}
    case Feat.WRouteProject{} False{} _:
      {==}
    case Feat.WRouteProject{} True{} _:
      {==}
    case Feat.WRouteSettings{} False{} _:
      {==}
    case Feat.WRouteSettings{} True{} _:
      {==}
    case Feat.WRouteAction{} False{} _:
      {==}
    case Feat.WRouteAction{} True{} True{}:
      {==}
    case Feat.WRouteAction{} True{} False{}:
      {==}

def Laws.workspace_ask_run_never_attaches_host_files(has_cwds, has_proj, is_sub, has_att):
  match has_att:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.workspace_ask_run_always_read_only(has_cwds, has_proj, is_sub, has_att):
  match has_att:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.workspace_ask_run_always_fresh_and_data_only(has_cwds, has_proj, is_sub, has_att):
  match has_att:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.workspace_ask_run_toolless_on_sub_model_cli(has_cwds, has_proj):
  {==}

def Laws.workspace_ask_run_enables_readonly_tools_with_attachments(has_cwds, has_proj, is_sub):
  {==}

def Laws.workspace_ask_run_mounts_uploads_only_when_attached(has_cwds, has_proj, is_sub, has_att):
  match has_att:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.non_workspace_draft_never_mounts_workspace_uploads(has_cwds, has_proj, is_sub, has_att):
  {==}

def Laws.non_workspace_draft_may_attach_project_files(has_cwds, is_sub, has_att):
  match has_cwds:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.workspace_ask_empty_without_text_or_attachments():
  {==}

def Laws.workspace_ask_accepts_attachments_only():
  {==}

def Laws.workspace_ask_accepts_text_only():
  {==}

def Laws.workspace_ask_uploads_denied_to_other_runs(has_att):
  {==}

def Laws.workspace_ask_uploads_denied_without_attachments():
  {==}

def Laws.workspace_ask_uploads_allowed_only_for_workspace_ask_with_attachments():
  {==}

# --- Voice output (TTS, spoken layering, secret scrubbing & oral briefings) -

def Laws.tts_secret_card_never_spoken(depth):
  {==}

def Laws.tts_thinking_never_spoken(depth):
  {==}

def Laws.tts_non_secret_act_always_spoken(depth):
  {==}

def Laws.tts_know_always_spoken(depth):
  {==}

def Laws.tts_detail_hidden_in_focus():
  {==}

def Laws.tts_detail_spoken_in_full():
  {==}

def Laws.tts_cloud_never_sends_secrets(mode, ready, has_text, within_limit, from_card):
  match mode ready has_text within_limit:
    case VoiceOut.TtsBrowser{} _ _ _:
      {==}
    case VoiceOut.TtsLocal{} _ _ _:
      {==}
    case VoiceOut.TtsCloud{} False{} _ _:
      {==}
    case VoiceOut.TtsCloud{} True{} False{} _:
      {==}
    case VoiceOut.TtsCloud{} True{} True{} False{}:
      {==}
    case VoiceOut.TtsCloud{} True{} True{} True{}:
      {==}

def Laws.tts_cloud_never_sends_secret_card(mode, ready, has_text, within_limit, has_secret):
  match mode ready has_text within_limit has_secret:
    case VoiceOut.TtsBrowser{} _ _ _ _:
      {==}
    case VoiceOut.TtsLocal{} _ _ _ _:
      {==}
    case VoiceOut.TtsCloud{} False{} _ _ _:
      {==}
    case VoiceOut.TtsCloud{} True{} False{} _ _:
      {==}
    case VoiceOut.TtsCloud{} True{} True{} False{} _:
      {==}
    case VoiceOut.TtsCloud{} True{} True{} True{} False{}:
      {==}
    case VoiceOut.TtsCloud{} True{} True{} True{} True{}:
      {==}

def Laws.tts_cloud_never_sends_outside_cloud_mode(ready, has_text, within_limit, has_secret, from_card):
  {==}

def Laws.tts_cloud_refuses_unready_or_over_limit(has_text, has_secret, from_card):
  match has_text:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.tts_install_refuses_provided(busy, supported):
  {==}

def Laws.tts_install_refuses_busy(supported):
  {==}

def Laws.tts_install_publish_requires_sha256(dl, ex, pr, nc):
  match dl:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.tts_install_publish_requires_not_cancelled(dl, sha, ex, pr):
  match dl sha ex pr:
    case False{} _ _ _:
      {==}
    case True{} False{} _ _:
      {==}
    case True{} True{} False{} _:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} True{}:
      {==}

def Laws.tts_autoplay_never_runs_when_off(fa, fin, np, ht, cap):
  {==}

def Laws.tts_autoplay_never_runs_during_capture(ar, fa, fin, np, ht):
  match ar fa fin np ht:
    case False{} _ _ _ _:
      {==}
    case True{} False{} _ _ _:
      {==}
    case True{} True{} False{} _ _:
      {==}
    case True{} True{} True{} False{} _:
      {==}
    case True{} True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} True{} True{}:
      {==}

def Laws.tts_autoplay_never_reads_user_or_pass(ar, fin, ht, cap):
  match ar fin:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.tts_capture_pauses_active_playback():
  {==}

def Laws.tts_briefing_empty_when_no_content(ready, scrubbed):
  {==}

def Laws.tts_briefing_never_calls_llm_unscrubbed(ready):
  match ready:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.tts_briefing_falls_back_without_model(scrubbed):
  {==}

def Laws.tts_warmup_only_in_local_when_ready(inst, warming, fresh, force):
  match inst warming fresh force:
    case False{} _ _ True{}:
      {==}
    case False{} False{} False{} False{}:
      {==}
    case False{} False{} True{} False{}:
      {==}
    case False{} True{} _ False{}:
      {==}
    case True{} _ _ _:
      {==}

def Laws.tts_warmup_skips_when_fresh_or_busy(warming, fresh):
  match warming fresh:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.tts_worker_requires_relay_engine(has_lib, has_python, healthy):
  {==}

def Laws.tts_worker_falls_back_when_unhealthy_or_missing(a, b):
  match a b:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.tts_timeout_never_generic_failure(exit_ok, has_output):
  {==}

def Laws.tts_ok_requires_exit_and_output(x):
  match x:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.tts_backend_cpu_pref_always_cpu(apple, cuda, mlx_i, cuda_i, cpu_i, py):
  {==}

def Laws.tts_backend_mlx_only_apple_silicon(pref, cuda, mlx_i, cuda_i, cpu_i, py):
  match pref cuda mlx_i cuda_i cpu_i py:
    case VoiceOut.BackendCpuPref{} _ _ _ _ _:
      {==}
    case VoiceOut.BackendMlxPref{} _ _ _ _ _:
      {==}
    case VoiceOut.BackendCudaPref{} False{} _ _ _ _:
      {==}
    case VoiceOut.BackendCudaPref{} True{} _ _ _ _:
      {==}
    case VoiceOut.BackendAuto{} False{} False{} False{} False{} _:
      {==}
    case VoiceOut.BackendAuto{} False{} False{} False{} True{} _:
      {==}
    case VoiceOut.BackendAuto{} False{} False{} True{} False{} _:
      {==}
    case VoiceOut.BackendAuto{} False{} False{} True{} True{} _:
      {==}
    case VoiceOut.BackendAuto{} False{} True{} False{} False{} _:
      {==}
    case VoiceOut.BackendAuto{} False{} True{} False{} True{} _:
      {==}
    case VoiceOut.BackendAuto{} False{} True{} True{} False{} _:
      {==}
    case VoiceOut.BackendAuto{} False{} True{} True{} True{} _:
      {==}
    case VoiceOut.BackendAuto{} True{} False{} False{} False{} _:
      {==}
    case VoiceOut.BackendAuto{} True{} False{} False{} True{} _:
      {==}
    case VoiceOut.BackendAuto{} True{} False{} True{} False{} _:
      {==}
    case VoiceOut.BackendAuto{} True{} False{} True{} True{} _:
      {==}
    case VoiceOut.BackendAuto{} True{} True{} False{} False{} _:
      {==}
    case VoiceOut.BackendAuto{} True{} True{} False{} True{} _:
      {==}
    case VoiceOut.BackendAuto{} True{} True{} True{} False{} _:
      {==}
    case VoiceOut.BackendAuto{} True{} True{} True{} True{} _:
      {==}

def Laws.tts_backend_cuda_only_linux_cuda(pref, apple, mlx_i, cuda_i, cpu_i, py):
  match pref apple mlx_i cuda_i cpu_i py:
    case VoiceOut.BackendCpuPref{} _ _ _ _ _:
      {==}
    case VoiceOut.BackendCudaPref{} _ _ _ _ _:
      {==}
    case VoiceOut.BackendMlxPref{} False{} _ _ _ _:
      {==}
    case VoiceOut.BackendMlxPref{} True{} False{} _ _ False{}:
      {==}
    case VoiceOut.BackendMlxPref{} True{} False{} _ _ True{}:
      {==}
    case VoiceOut.BackendMlxPref{} True{} True{} _ _ _:
      {==}
    case VoiceOut.BackendAuto{} False{} False{} False{} False{} _:
      {==}
    case VoiceOut.BackendAuto{} False{} False{} False{} True{} _:
      {==}
    case VoiceOut.BackendAuto{} False{} False{} True{} False{} _:
      {==}
    case VoiceOut.BackendAuto{} False{} False{} True{} True{} _:
      {==}
    case VoiceOut.BackendAuto{} False{} True{} False{} False{} _:
      {==}
    case VoiceOut.BackendAuto{} False{} True{} False{} True{} _:
      {==}
    case VoiceOut.BackendAuto{} False{} True{} True{} False{} _:
      {==}
    case VoiceOut.BackendAuto{} False{} True{} True{} True{} _:
      {==}
    case VoiceOut.BackendAuto{} True{} False{} False{} False{} False{}:
      {==}
    case VoiceOut.BackendAuto{} True{} False{} False{} False{} True{}:
      {==}
    case VoiceOut.BackendAuto{} True{} False{} False{} True{} _:
      {==}
    case VoiceOut.BackendAuto{} True{} False{} True{} False{} False{}:
      {==}
    case VoiceOut.BackendAuto{} True{} False{} True{} False{} True{}:
      {==}
    case VoiceOut.BackendAuto{} True{} False{} True{} True{} _:
      {==}
    case VoiceOut.BackendAuto{} True{} True{} False{} False{} _:
      {==}
    case VoiceOut.BackendAuto{} True{} True{} False{} True{} _:
      {==}
    case VoiceOut.BackendAuto{} True{} True{} True{} False{} _:
      {==}
    case VoiceOut.BackendAuto{} True{} True{} True{} True{} _:
      {==}

def Laws.tts_backend_auto_prefers_installed_gpu(cpu_i, py):
  match cpu_i py:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.tts_backend_mlx_requires_install_or_python(pref, apple, cuda, cuda_i, cpu_i):
  match pref apple cuda cuda_i cpu_i:
    case VoiceOut.BackendCpuPref{} _ _ _ _:
      {==}
    case VoiceOut.BackendMlxPref{} False{} _ _ _:
      {==}
    case VoiceOut.BackendMlxPref{} True{} _ _ _:
      {==}
    case VoiceOut.BackendCudaPref{} _ False{} _ _:
      {==}
    case VoiceOut.BackendCudaPref{} _ True{} _ _:
      {==}
    case VoiceOut.BackendAuto{} False{} False{} False{} False{}:
      {==}
    case VoiceOut.BackendAuto{} False{} False{} False{} True{}:
      {==}
    case VoiceOut.BackendAuto{} False{} False{} True{} False{}:
      {==}
    case VoiceOut.BackendAuto{} False{} False{} True{} True{}:
      {==}
    case VoiceOut.BackendAuto{} False{} True{} False{} False{}:
      {==}
    case VoiceOut.BackendAuto{} False{} True{} False{} True{}:
      {==}
    case VoiceOut.BackendAuto{} False{} True{} True{} False{}:
      {==}
    case VoiceOut.BackendAuto{} False{} True{} True{} True{}:
      {==}
    case VoiceOut.BackendAuto{} True{} False{} False{} False{}:
      {==}
    case VoiceOut.BackendAuto{} True{} False{} False{} True{}:
      {==}
    case VoiceOut.BackendAuto{} True{} False{} True{} False{}:
      {==}
    case VoiceOut.BackendAuto{} True{} False{} True{} True{}:
      {==}
    case VoiceOut.BackendAuto{} True{} True{} False{} False{}:
      {==}
    case VoiceOut.BackendAuto{} True{} True{} False{} True{}:
      {==}
    case VoiceOut.BackendAuto{} True{} True{} True{} False{}:
      {==}
    case VoiceOut.BackendAuto{} True{} True{} True{} True{}:
      {==}

def Laws.tts_backend_auto_keeps_installed_cpu(apple, cuda, py):
  match apple cuda:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.tts_cuda_wheel_unsupported_platform_none(ver):
  match ver:
    case VoiceOut.CudaBelow12_1{}:
      {==}
    case VoiceOut.Cuda12_1{}:
      {==}
    case VoiceOut.Cuda12_4{}:
      {==}
    case VoiceOut.Cuda12_6{}:
      {==}
    case VoiceOut.Cuda12_8{}:
      {==}
    case VoiceOut.Cuda13Plus{}:
      {==}

def Laws.tts_cuda_wheel_below_12_1_none(plat):
  match plat:
    case VoiceOut.PlatDarwinArm64{}:
      {==}
    case VoiceOut.PlatDarwinX64{}:
      {==}
    case VoiceOut.PlatLinuxX64{}:
      {==}
    case VoiceOut.PlatLinuxArm64{}:
      {==}
    case VoiceOut.PlatWinX64{}:
      {==}
    case VoiceOut.PlatWinArm64{}:
      {==}

def Laws.tts_cuda_arm64_no_legacy_wheels():
  {==}

def Laws.tts_cuda_13_uses_cu130():
  {==}

def Laws.tts_cuda_memory_discrete_takes_precedence(plat, unified_na):
  match plat:
    case VoiceOut.PlatDarwinArm64{}:
      {==}
    case VoiceOut.PlatDarwinX64{}:
      {==}
    case VoiceOut.PlatLinuxX64{}:
      {==}
    case VoiceOut.PlatLinuxArm64{}:
      {==}
    case VoiceOut.PlatWinX64{}:
      {==}
    case VoiceOut.PlatWinArm64{}:
      {==}

def Laws.tts_cuda_memory_x64_never_unified(has_vram, unified_na):
  match has_vram:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.tts_cuda_memory_arm64_unified_fallback():
  {==}

def Laws.tts_cuda_memory_arm64_without_na_unknown():
  {==}

def Laws.workspace_ask_refuses_while_streaming(lead_paused, closing):
  {==}

def Laws.workspace_ask_refuses_when_lead_paused(is_streaming, closing):
  match is_streaming:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.workspace_ask_refuses_when_closing(is_streaming, lead_paused):
  match is_streaming lead_paused:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.workspace_ask_allows_when_ready():
  {==}

def Laws.workspace_ask_stale_run_never_commits(not_closing, msg_streaming):
  {==}

def Laws.workspace_ask_stopped_message_never_commits(is_current, not_closing):
  match is_current not_closing:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.workspace_ask_closing_never_commits(is_current, msg_streaming):
  match is_current:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.workspace_ask_active_streaming_commits():
  {==}

def Laws.workspace_ask_button_running_dominates(latest):
  {==}

def Laws.workspace_ask_button_unread_when_idle_with_reply():
  {==}

def Laws.workspace_ask_button_error_when_idle_with_error():
  {==}

def Laws.workspace_ask_button_idle_when_clean():
  {==}

def Laws.phone_origin_requires_https(ts, path, port, allow):
  {==}

def Laws.phone_origin_requires_ts_net(https, path, port, allow):
  match https:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.phone_origin_rejects_path_or_creds(https, ts, port, allow):
  match https ts:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.phone_origin_requires_valid_port(https, ts, path, allow):
  match https ts path:
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}
    case True{} False{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.phone_origin_requires_allowlist(https, ts, path, port):
  match https ts path port:
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} False{} False{}:
      {==}
    case True{} True{} True{} _:
      {==}
    case True{} False{} _ _:
      {==}
    case False{} _ _ _:
      {==}

def Laws.phone_origin_allows_valid_entry():
  {==}

def Laws.tailscale_serve_rejects_funnel(http_tcp, other, target):
  {==}

def Laws.tailscale_serve_rejects_http_or_tcp_forward(funnel, other, target):
  match funnel:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.tailscale_serve_rejects_other_handlers(funnel, http_tcp, target):
  match funnel http_tcp:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} _:
      {==}

def Laws.tailscale_serve_requires_target_port(funnel, http_tcp, other):
  match funnel http_tcp other:
    case False{} False{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} True{} _:
      {==}
    case True{} _ _:
      {==}

def Laws.tailscale_serve_allows_private_root_proxy():
  {==}

def Laws.phone_address_route_none_without_ts_net_host(has_parent):
  {==}

def Laws.phone_address_route_uses_desktop_parent_when_present():
  {==}

def Laws.phone_address_route_uses_local_tailscale_without_parent():
  {==}

# --- Windows Certum SimplySign Automated Code Signing -----------------------

def Laws.win_signing_empty_config_disables(alias_valid, secrets_valid, card_valid):
  match alias_valid:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.win_signing_partial_config_without_alias_errors(alias_valid, secrets_valid, card_valid):
  match alias_valid:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.win_signing_invalid_alias_errors(has_other, secrets_valid, card_valid):
  {==}

def Laws.win_signing_invalid_secrets_errors(has_other, alias_valid, card_valid):
  match has_other alias_valid:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.win_signing_invalid_card_errors(has_other, alias_valid, secrets_valid):
  match has_other alias_valid secrets_valid:
    case False{} False{} _:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.win_signing_valid_config_configures(has_other):
  match has_other:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.win_signing_never_runs_on_prerelease(cfg):
  match cfg:
    case Sec.WinSignDisabled{}:
      {==}
    case Sec.WinSignConfigured{}:
      {==}
    case Sec.WinSignConfigError{}:
      {==}

def Laws.win_signing_never_runs_when_disabled(pre):
  {==}

def Laws.win_signing_never_runs_on_config_error(pre):
  {==}

def Laws.win_signing_runs_on_configured_final_release():
  {==}

def Laws.release_blocks_when_win_signing_enabled_and_not_succeeded(skipped):
  {==}

def Laws.release_allows_when_win_signing_enabled_and_succeeded(skipped):
  {==}

def Laws.release_blocks_when_win_signing_disabled_and_failed():
  {==}

def Laws.release_allows_when_win_signing_disabled_and_skipped():
  {==}

def Laws.certum_secrets_never_in_npm_jobs():
  {==}

def Laws.certum_secrets_never_in_other_jobs():
  {==}

def Laws.signed_win_app_rejects_unsigned_update(signer_matches):
  {==}

def Laws.signed_win_app_rejects_mismatched_signer(installer_valid):
  match installer_valid:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.tampered_win_app_fails_closed(installer_valid, signer_matches):
  {==}

def Laws.signed_win_app_accepts_matching_valid_update():
  {==}

def Laws.unsigned_win_app_upgrades_seamlessly(installer_valid, signer_matches):
  {==}

# --- Desktop icons & Windows WSL transient install retry --------------------

def Laws.desktop_ico_small_frames_are_always_dib():
  {==}

def Laws.desktop_ico_256_frame_is_png():
  {==}

def Laws.desktop_darwin_never_sets_window_icon(ico_on_disk):
  match ico_on_disk:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.desktop_windows_prefers_ico_outside_asar():
  {==}

def Laws.desktop_windows_falls_back_to_png_without_ico():
  {==}

def Laws.desktop_linux_always_uses_png_window_icon(ico_on_disk):
  match ico_on_disk:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.desktop_darwin_uses_template_tray_icon():
  {==}

def Laws.desktop_windows_uses_color_tray_icon():
  {==}

def Laws.desktop_linux_uses_color_tray_icon():
  {==}

def Laws.desktop_packaged_icons_valid_when_complete():
  {==}

def Laws.desktop_packaged_icons_require_runtime_pngs(plat, has_plat, has_dn):
  match plat has_plat has_dn:
    case DeskIcons.PlatDarwin{} _ _:
      {==}
    case DeskIcons.PlatWin32{} _ _:
      {==}
    case DeskIcons.PlatLinux{} _ _:
      {==}

def Laws.desktop_packaged_icons_require_platform_icon(plat, has_rt, has_dn):
  match plat has_rt has_dn:
    case DeskIcons.PlatDarwin{} False{} _:
      {==}
    case DeskIcons.PlatDarwin{} True{} _:
      {==}
    case DeskIcons.PlatWin32{} False{} _:
      {==}
    case DeskIcons.PlatWin32{} True{} _:
      {==}
    case DeskIcons.PlatLinux{} False{} _:
      {==}
    case DeskIcons.PlatLinux{} True{} _:
      {==}

def Laws.desktop_linux_packaged_icons_require_desktop_name(has_rt, has_plat):
  match has_rt has_plat:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.desktop_win_shortcut_prefers_versioned_ico():
  {==}

def Laws.desktop_win_shortcut_falls_back_to_static_ico_on_copy_error():
  {==}

def Laws.desktop_win_shortcut_uses_exe_only_without_ico(copy_ok):
  match copy_ok:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.desktop_win_shortcut_never_creates_missing(owned, tm, fresh, aumi):
  match owned tm fresh aumi:
    case _ _ _ _:
      {==}

def Laws.desktop_win_shortcut_never_modifies_unowned(tm, fresh, aumi):
  match tm fresh aumi:
    case _ _ _:
      {==}

def Laws.desktop_win_shortcut_idempotent_when_healthy():
  {==}

def Laws.desktop_win_shortcut_repairs_stale_icon(tm, aumi):
  match tm aumi:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.desktop_win_shortcut_repairs_retargeted_exe(fresh, aumi):
  match fresh aumi:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.desktop_win_shortcut_repairs_mismatched_aumi(tm, fresh):
  match tm fresh:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.wsl_install_never_exceeds_max_attempts(prob, trans):
  match prob trans:
    case _ _:
      {==}

def Laws.wsl_install_never_retries_non_transient(below, prob):
  match below prob:
    case False{} _:
      {==}
    case True{} Wsl.ProbFailed{}:
      {==}
    case True{} Wsl.ProbNone{}:
      {==}
    case True{} Wsl.ProbNotInstalled{}:
      {==}
    case True{} Wsl.ProbNotEnabled{}:
      {==}
    case True{} Wsl.ProbOld{}:
      {==}
    case True{} Wsl.ProbWsl1{}:
      {==}
    case True{} Wsl.ProbVirtualization{}:
      {==}

def Laws.wsl_install_never_retries_virtualization(below, trans):
  match below trans:
    case False{} _:
      {==}
    case True{} _:
      {==}

def Laws.wsl_install_never_retries_not_enabled(below, trans):
  match below trans:
    case False{} _:
      {==}
    case True{} _:
      {==}

def Laws.wsl_install_never_retries_not_installed(below, trans):
  match below trans:
    case False{} _:
      {==}
    case True{} _:
      {==}

def Laws.wsl_install_retries_transient_failed_within_budget():
  {==}

# --- Desktop default working directory (`desktop/src/env.ts`) ---------------

def Laws.default_folder_env_override_always_wins(saved, existing):
  {==}

def Laws.default_folder_fresh_install_uses_and_creates_chats():
  {==}

def Laws.default_folder_existing_install_never_switches_to_chats():
  {==}

def Laws.default_folder_saved_chats_persists_across_restarts(existing):
  {==}

def Laws.default_folder_saved_home_stays_home(existing):
  {==}

def Laws.default_folder_existing_data_never_creates_chats(has_env, saved):
  match has_env saved:
    case True{} _:
      {==}
    case False{} Inst.SavedNone{}:
      {==}
    case False{} Inst.SavedChats{}:
      {==}
    case False{} Inst.SavedHome{}:
      {==}

def Laws.default_folder_create_failure_falls_back_to_home():
  {==}

def Laws.default_folder_create_success_keeps_chats():
  {==}

# --- GitHub CLI missing / signed-out guidance (`src/web/share.ts`) ----------

def Laws.gh_help_missing_routes_to_settings():
  {==}

def Laws.gh_help_signed_out_offers_signin():
  {==}

def Laws.gh_help_signed_in_clears_actions(prob):
  match prob:
    case Inst.GhProbMissing{}:
      {==}
    case Inst.GhProbSignedOut{}:
      {==}

def Laws.gh_help_missing_never_shows_signin_or_terminal(signed_in):
  match signed_in:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.gh_help_settings_and_terminal_exclusive(prob, signed_in):
  match prob signed_in:
    case Inst.GhProbMissing{} False{}:
      {==}
    case Inst.GhProbMissing{} True{}:
      {==}
    case Inst.GhProbSignedOut{} False{}:
      {==}
    case Inst.GhProbSignedOut{} True{}:
      {==}

# --- Requirements clarification answer-before-plan & single-lead follow-up --

def Laws.discovery_synthesis_requires_user_answer(d, r):
  match d r:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.discovery_synthesis_requires_discovery_chat(r, a):
  match r a:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.discovery_synthesis_requires_idle(d, a):
  match d a:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.discovery_synthesis_allowed_when_answered_and_idle():
  {==}

def Laws.discovery_bar_blocks_new_finalize_before_answer(d, c, r):
  match d c r:
    case False{} False{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.discovery_bar_allows_answered_idle():
  {==}

def Laws.discovery_bar_requires_connection(d, r, a, ex):
  match d r a ex:
    case False{} False{} False{} False{}:
      {==}
    case False{} False{} False{} True{}:
      {==}
    case False{} False{} True{} False{}:
      {==}
    case False{} False{} True{} True{}:
      {==}
    case False{} True{} False{} False{}:
      {==}
    case False{} True{} False{} True{}:
      {==}
    case False{} True{} True{} False{}:
      {==}
    case False{} True{} True{} True{}:
      {==}
    case True{} False{} False{} False{}:
      {==}
    case True{} False{} False{} True{}:
      {==}
    case True{} False{} True{} False{}:
      {==}
    case True{} False{} True{} True{}:
      {==}
    case True{} True{} False{} False{}:
      {==}
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} True{}:
      {==}

def Laws.discovery_bar_requires_discovery(c, r, a, ex):
  match c r a ex:
    case False{} False{} False{} False{}:
      {==}
    case False{} False{} False{} True{}:
      {==}
    case False{} False{} True{} False{}:
      {==}
    case False{} False{} True{} True{}:
      {==}
    case False{} True{} False{} False{}:
      {==}
    case False{} True{} False{} True{}:
      {==}
    case False{} True{} True{} False{}:
      {==}
    case False{} True{} True{} True{}:
      {==}
    case True{} False{} False{} False{}:
      {==}
    case True{} False{} False{} True{}:
      {==}
    case True{} False{} True{} False{}:
      {==}
    case True{} False{} True{} True{}:
      {==}
    case True{} True{} False{} False{}:
      {==}
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} True{}:
      {==}

def Laws.discovery_answered_step_empty_false(seen):
  {==}

def Laws.discovery_answered_step_after_lead_answers(tail):
  {==}

def Laws.clarify_project_blocks_plan_before_answer(hd):
  {==}

def Laws.unanswered_discovery_blocks_plan(sc):
  match sc:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.answered_discovery_allows_plan(sc, he, hd):
  match he:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.project_with_exec_tasks_allows_plan(sc, hd, ans):
  {==}

def Laws.non_clarify_without_discovery_allows_plan(he, ans):
  match he ans:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} _:
      {==}

def Laws.discovery_lead_only_not_answered():
  {==}

def Laws.discovery_user_before_lead_not_answered():
  {==}

def Laws.discovery_user_after_lead_is_answered(tail):
  {==}

def Laws.single_lead_discovery_hides_follow_up_route():
  {==}

def Laws.non_discovery_keeps_follow_up_route(m):
  {==}

def Laws.multi_member_discovery_keeps_follow_up_route():
  {==}

def Laws.discovery_bar_mode_synth_precedence(plan, he):
  {==}

def Laws.discovery_bar_mode_proposed_replaces_initial(he):
  {==}

def Laws.discovery_bar_mode_planning_replaces_initial(he):
  {==}

def Laws.discovery_bar_mode_starting_replaces_initial(he):
  {==}

def Laws.discovery_bar_mode_with_tasks_when_no_plan():
  {==}

def Laws.discovery_bar_mode_initial_when_clean():
  {==}

# --- Harness Improvements v2 proofs ---

def Laws.memory_archive_everywhere_needs_review(rev, pb):
  match rev:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.memory_lead_pin_everywhere_needs_review(rev, pb):
  match rev:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.memory_agent_cannot_archive_user_note(sc, rev, pb):
  match sc rev:
    case Feat.ScopeEverywhere{} False{}:
      {==}
    case Feat.ScopeEverywhere{} True{}:
      {==}
    case Feat.ScopeProject{} False{}:
      {==}
    case Feat.ScopeProject{} True{}:
      {==}

def Laws.memory_lead_cannot_unpin_user_pin(sc, rev, uo):
  match uo:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.memory_archived_never_counts_toward_limit():
  {==}

def Laws.memory_active_counts_toward_limit():
  {==}

def Laws.memory_retention_zero_never_expires(a, ts, pc):
  match a ts:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.user_board_message_always_wakes_now(ap, cap, bz):
  {==}

def Laws.task_wake_over_window_cap_defers(bz):
  {==}

def Laws.reply_timeout_already_handed_never_repeats(to, res):
  match to:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.reply_timeout_resolved_never_hands_back(to, ah):
  match to ah:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.user_requested_run_never_silent(qe, qo, ap, nc, nn, nt):
  match qe qo:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.run_with_needs_never_silent(qe, qo, ur, ap, nc, nt):
  match qe qo ur ap nc:
    case False{} _ _ _ _:
      {==}
    case True{} False{} _ _ _:
      {==}
    case True{} True{} True{} _ _:
      {==}
    case True{} True{} False{} False{} _:
      {==}
    case True{} True{} False{} True{} False{}:
      {==}
    case True{} True{} False{} True{} True{}:
      {==}

def Laws.alert_need_never_silenced_by_last_silent(r, nr, re, ls):
  {==}

def Laws.repeat_failure_first_always_notifies(qe):
  match qe:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.repeat_failure_same_silenced_when_quiet_on():
  {==}

def Laws.agent_project_ledger_pending_when_manual():
  {==}

def Laws.lead_project_ledger_pending_when_manual():
  {==}

def Laws.agent_project_ledger_active_when_auto():
  {==}

def Laws.lead_project_ledger_active_when_auto():
  {==}

def Laws.user_project_ledger_immediately_active(manual_review):
  {==}

def Laws.ledger_auto_switch_promotes_pending():
  {==}

def Laws.ledger_auto_switch_preserves_active():
  {==}

def Laws.ledger_auto_switch_preserves_archived():
  {==}

def Laws.ledger_manual_switch_preserves_all_states(st):
  match st:
    case Feat.MemUiActive{}:
      {==}
    case Feat.MemUiPending{}:
      {==}
    case Feat.MemUiArchived{}:
      {==}

def Laws.admission_followup_never_bypasses_limit():
  {==}

def Laws.admission_all_entries_blocked_at_limit(ep):
  {==}

def Laws.admission_unlimited_always_admits(hs, ul, ep):
  {==}

def Laws.human_approval_always_yields_seat(wu):
  {==}

def Laws.human_waiting_user_always_yields_seat(wa):
  match wa:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.discovery_clarify_creates_only_when_missing(fp, hpc):
  {==}

def Laws.discovery_clarify_reuses_with_plan_followup():
  {==}

def Laws.discovery_clarify_reuses_without_followup_when_not_from_plan(hpc):
  {==}

def Laws.discovery_clarify_reuses_without_followup_when_plan_empty(fp):
  match fp:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.discovery_composer_hidden_when_completed_idle():
  {==}

def Laws.discovery_composer_kept_when_completed_active():
  {==}

def Laws.discovery_composer_shown_for_non_discovery(mode, active):
  {==}

def Laws.discovery_composer_shown_before_tasks(active):
  {==}

def Laws.discovery_composer_shown_while_plan_proposed(active):
  {==}

def Laws.discovery_completed_dual_of_composer(is_discovery, mode, active):
  match is_discovery:
    case False{}:
      {==}
    case True{}:
      match mode active:
        case Proj.BarWithTasks{} True{}:
          {==}
        case Proj.BarWithTasks{} False{}:
          {==}
        case Proj.BarSynthesizing{} _:
          {==}
        case Proj.BarReady{} _:
          {==}
        case Proj.BarFailed{} _:
          {==}
        case Proj.BarPlanPlanning{} _:
          {==}
        case Proj.BarPlanStarting{} _:
          {==}
        case Proj.BarPlanProposed{} _:
          {==}
        case Proj.BarInitial{} _:
          {==}

def Laws.turn_recalled_disabled_never_leaks(is_fresh, has_pinned, has_recalled):
  {==}

def Laws.turn_recalled_resumed_never_repeats_pinned_when_no_recall(has_pinned):
  {==}

def Laws.turn_recalled_resumed_only_discloses_recalled(has_pinned):
  {==}

def Laws.turn_recalled_fresh_includes_both():
  {==}

def Laws.turn_recalled_fresh_pinned_only():
  {==}

def Laws.turn_recalled_fresh_recalled_only():
  {==}

def Laws.turn_recalled_fresh_empty():
  {==}

def Laws.adjustment_jump_centers_when_panel_fits():
  {==}

def Laws.adjustment_jump_starts_when_taller_than_view(pp, vp):
  match pp vp:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.adjustment_jump_starts_when_non_positive(fits):
  {==}

def Laws.adjustment_jump_starts_when_view_non_positive(pp, fits):
  match pp:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.adjustment_jump_stops_after_user_interaction(hidden):
  match hidden:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.adjustment_jump_stops_when_hidden(interacted):
  {==}

def Laws.chat_menu_delete_uniform_across_all_kinds(kind):
  match kind:
    case Feat.ChatNormal{}:
      {==}
    case Feat.ChatProject{}:
      {==}
    case Feat.ChatDiscovery{}:
      {==}
    case Feat.ChatAutomation{}:
      {==}
    case Feat.ChatMeeting{}:
      {==}

def Laws.chat_menu_delete_blocks_reentry(kind, hc, hh):
  match hc hh:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.chat_menu_delete_requires_loaded_conv(kind, hh, del):
  {==}

def Laws.chat_delete_branched_uses_branched_confirm():
  {==}

def Laws.chat_delete_unbranched_uses_plain_confirm():
  {==}

def Laws.inbox_tab_prefers_attention_when_present(notif, sugg, read_notif):
  match notif:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.inbox_tab_falls_back_to_notifications_when_no_attention(sugg, read_notif):
  {==}

def Laws.inbox_tab_falls_back_to_suggestions_when_only_suggestions(read_notif):
  {==}

def Laws.inbox_tab_falls_back_to_read_notifications_when_no_active_tabs():
  {==}

def Laws.inbox_tab_empty_defaults_to_attention():
  {==}

def Laws.inbox_actions_shown_on_notifications_tab():
  {==}

def Laws.inbox_actions_hidden_on_attention_tab():
  {==}

def Laws.inbox_actions_hidden_on_suggestions_tab():
  {==}

def Laws.attention_to_user_with_seq_always_targets_pending_highlight(has_conv):
  match has_conv:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.attention_to_user_without_seq_targets_pending_section(has_conv):
  match has_conv:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.attention_ledger_review_with_id_always_targets_pending_highlight(has_conv):
  match has_conv:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.attention_ledger_review_without_id_targets_pending_section(has_conv):
  match has_conv:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.attention_adjustments_targets_adjustments_panel(has_conv, has_seq):
  match has_conv has_seq:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.pending_messages_auto_expand_for_deep_linked_target(user_exp):
  match user_exp:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.pending_messages_stay_collapsed_within_preview_unless_expanded(has_target):
  match has_target:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.preview_verify_denies_other_conversation(tier, mode, perm, existing, unattended):
  {==}

def Laws.preview_verify_denies_act_tier(same, mode, perm, existing, unattended):
  match same:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.preview_verify_denies_send_tier(same, mode, perm, existing, unattended):
  match same:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.preview_verify_container_requires_full_when_starting(same, tier, unattended):
  match same tier:
    case True{} Sec.TierRead{}:
      {==}
    case True{} Sec.TierAct{}:
      {==}
    case True{} Sec.TierSend{}:
      {==}
    case False{} _:
      {==}

def Laws.preview_verify_container_denied_in_edit_when_starting(same, tier, unattended):
  match same tier:
    case True{} Sec.TierRead{}:
      {==}
    case True{} Sec.TierAct{}:
      {==}
    case True{} Sec.TierSend{}:
      {==}
    case False{} _:
      {==}

def Laws.preview_verify_npm_build_denied_in_readonly_when_starting(same, tier, unattended):
  match same tier:
    case True{} Sec.TierRead{}:
      {==}
    case True{} Sec.TierAct{}:
      {==}
    case True{} Sec.TierSend{}:
      {==}
    case False{} _:
      {==}

def Laws.preview_verify_npm_server_denied_in_readonly_when_starting(same, tier, unattended):
  match same tier:
    case True{} Sec.TierRead{}:
      {==}
    case True{} Sec.TierAct{}:
      {==}
    case True{} Sec.TierSend{}:
      {==}
    case False{} _:
      {==}

def Laws.preview_verify_unattended_denies_ephemeral_container(same, tier, perm):
  match same tier perm:
    case True{} Sec.TierRead{} Sec.PVPermReadOnly{}:
      {==}
    case True{} Sec.TierRead{} Sec.PVPermEdit{}:
      {==}
    case True{} Sec.TierRead{} Sec.PVPermFull{}:
      {==}
    case True{} Sec.TierAct{} _:
      {==}
    case True{} Sec.TierSend{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.preview_verify_unattended_denies_ephemeral_build(same, tier, perm):
  match same tier perm:
    case True{} Sec.TierRead{} Sec.PVPermReadOnly{}:
      {==}
    case True{} Sec.TierRead{} Sec.PVPermEdit{}:
      {==}
    case True{} Sec.TierRead{} Sec.PVPermFull{}:
      {==}
    case True{} Sec.TierAct{} _:
      {==}
    case True{} Sec.TierSend{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.preview_verify_unattended_denies_ephemeral_server(same, tier, perm):
  match same tier perm:
    case True{} Sec.TierRead{} Sec.PVPermReadOnly{}:
      {==}
    case True{} Sec.TierRead{} Sec.PVPermEdit{}:
      {==}
    case True{} Sec.TierRead{} Sec.PVPermFull{}:
      {==}
    case True{} Sec.TierAct{} _:
      {==}
    case True{} Sec.TierSend{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.preview_verify_static_allowed_in_same_conv_read(perm, existing, unattended):
  match perm existing:
    case Sec.PVPermReadOnly{} True{}:
      {==}
    case Sec.PVPermReadOnly{} False{}:
      {==}
    case Sec.PVPermEdit{} True{}:
      {==}
    case Sec.PVPermEdit{} False{}:
      {==}
    case Sec.PVPermFull{} True{}:
      {==}
    case Sec.PVPermFull{} False{}:
      {==}

def Laws.preview_verify_existing_allowed_in_same_conv_read(mode, perm, unattended):
  match mode perm:
    case Sec.PVModeStatic{} Sec.PVPermReadOnly{}:
      {==}
    case Sec.PVModeStatic{} Sec.PVPermEdit{}:
      {==}
    case Sec.PVModeStatic{} Sec.PVPermFull{}:
      {==}
    case Sec.PVModeBuild{} Sec.PVPermReadOnly{}:
      {==}
    case Sec.PVModeBuild{} Sec.PVPermEdit{}:
      {==}
    case Sec.PVModeBuild{} Sec.PVPermFull{}:
      {==}
    case Sec.PVModeServer{} Sec.PVPermReadOnly{}:
      {==}
    case Sec.PVModeServer{} Sec.PVPermEdit{}:
      {==}
    case Sec.PVModeServer{} Sec.PVPermFull{}:
      {==}
    case Sec.PVModeContainer{} Sec.PVPermReadOnly{}:
      {==}
    case Sec.PVModeContainer{} Sec.PVPermEdit{}:
      {==}
    case Sec.PVModeContainer{} Sec.PVPermFull{}:
      {==}

def Laws.preview_verify_proxy_blocks_foreign_host(port_ok, sec):
  {==}

def Laws.preview_verify_proxy_blocks_foreign_port(host_ok, sec):
  match host_ok:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.preview_verify_proxy_allows_exact_ephemeral_target(sec):
  match sec:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.preview_forward_runs_under_active_cap(under_queue):
  {==}

def Laws.preview_forward_queues_at_active_cap_under_queue_cap():
  {==}

def Laws.preview_forward_rejects_past_both_caps():
  {==}

def Laws.project_ask_btn_streaming_always_wins(term, unread, viewing):
  {==}

def Laws.project_ask_btn_unread_done_when_not_viewing():
  {==}

def Laws.project_ask_btn_unread_error_when_not_viewing():
  {==}

def Laws.project_ask_btn_viewing_clears_unread(term, unread):
  match term unread:
    case Proj.PAskTermNone{} True{}:
      {==}
    case Proj.PAskTermNone{} False{}:
      {==}
    case Proj.PAskTermDone{} True{}:
      {==}
    case Proj.PAskTermDone{} False{}:
      {==}
    case Proj.PAskTermError{} True{}:
      {==}
    case Proj.PAskTermError{} False{}:
      {==}
    case Proj.PAskTermAborted{} True{}:
      {==}
    case Proj.PAskTermAborted{} False{}:
      {==}

def Laws.project_ask_btn_aborted_never_unread(unread, viewing):
  match unread viewing:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.project_ask_btn_seen_is_idle(term, viewing):
  match term viewing:
    case Proj.PAskTermNone{} True{}:
      {==}
    case Proj.PAskTermNone{} False{}:
      {==}
    case Proj.PAskTermDone{} True{}:
      {==}
    case Proj.PAskTermDone{} False{}:
      {==}
    case Proj.PAskTermError{} True{}:
      {==}
    case Proj.PAskTermError{} False{}:
      {==}
    case Proj.PAskTermAborted{} True{}:
      {==}
    case Proj.PAskTermAborted{} False{}:
      {==}

def Laws.project_ask_header_prefers_streaming(has_hist):
  match has_hist:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.project_ask_header_falls_back_to_latest():
  {==}

def Laws.project_ask_header_opens_new_when_empty():
  {==}

def Laws.project_ask_scenario_clarifying_always_clarifying(trouble, complete):
  {==}

def Laws.project_ask_scenario_active_trouble_overrides_complete(complete):
  match complete:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.project_ask_scenario_active_complete_without_trouble():
  {==}

def Laws.project_ask_scenario_active_in_progress():
  {==}

def Laws.project_ask_diagnose_shown_only_on_active_trouble():
  {==}

def Laws.project_ask_diagnose_hidden_without_trouble(phase):
  match phase:
    case Proj.PAskPhaseClarifying{}:
      {==}
    case Proj.PAskPhasePlanning{}:
      {==}
    case Proj.PAskPhasePlanReview{}:
      {==}
    case Proj.PAskPhaseEmpty{}:
      {==}
    case Proj.PAskPhaseActive{}:
      {==}

def Laws.project_ask_diagnose_hidden_when_clarifying(trouble):
  match trouble:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.project_ask_no_entry_ever_wakes_task(entry):
  match entry:
    case Proj.PAskEntryHeader{}:
      {==}
    case Proj.PAskEntryQuickBar{}:
      {==}
    case Proj.PAskEntryStarterChip{}:
      {==}
    case Proj.PAskEntryDiagnose{}:
      {==}
    case Proj.PAskEntryPrioritize{}:
      {==}
    case Proj.PAskEntryComposerAsk{}:
      {==}

def Laws.project_ask_unread_requires_unseen_terminal_not_viewing():
  {==}

def Laws.project_ask_unread_cleared_when_viewing(has_term, after_seen):
  match has_term after_seen:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.project_ask_unread_false_when_not_newer(has_term, viewing):
  match has_term viewing:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.project_ask_seen_reflexive_false(n):
  match n:
    case 0n:
      {==}
    case 1n+p:
      Laws.project_ask_seen_reflexive_false(p)

def Laws.project_ask_seen_zero_never_advances(prev):
  match prev:
    case 0n:
      {==}
    case 1n+p:
      {==}

def Laws.project_ask_seen_succ_advances(n):
  match n:
    case 0n:
      {==}
    case 1n+p:
      Laws.project_ask_seen_succ_advances(p)

def Laws.adjustment_timeout_missing_uses_default():
  {==}

def Laws.adjustment_timeout_non_positive_uses_default():
  {==}

def Laws.adjustment_timeout_within_limit_uses_configured():
  {==}

def Laws.adjustment_timeout_over_limit_clamps_to_max():
  {==}

def Laws.adjustment_request_blocked_by_clarification(state, has_launch):
  match state has_launch:
    case Proj.AdjNone{} True{}:
      {==}
    case Proj.AdjNone{} False{}:
      {==}
    case Proj.AdjPlanning{} True{}:
      {==}
    case Proj.AdjPlanning{} False{}:
      {==}
    case Proj.AdjProposed{} True{}:
      {==}
    case Proj.AdjProposed{} False{}:
      {==}
    case Proj.AdjApplying{} True{}:
      {==}
    case Proj.AdjApplying{} False{}:
      {==}
    case Proj.AdjFailed{} True{}:
      {==}
    case Proj.AdjFailed{} False{}:
      {==}

def Laws.adjustment_request_blocked_by_reserved_launch(state, clarify):
  match state clarify:
    case Proj.AdjNone{} True{}:
      {==}
    case Proj.AdjNone{} False{}:
      {==}
    case Proj.AdjPlanning{} True{}:
      {==}
    case Proj.AdjPlanning{} False{}:
      {==}
    case Proj.AdjProposed{} True{}:
      {==}
    case Proj.AdjProposed{} False{}:
      {==}
    case Proj.AdjApplying{} True{}:
      {==}
    case Proj.AdjApplying{} False{}:
      {==}
    case Proj.AdjFailed{} True{}:
      {==}
    case Proj.AdjFailed{} False{}:
      {==}

def Laws.adjustment_request_allowed_when_none():
  {==}

def Laws.adjustment_request_allowed_when_failed():
  {==}

def Laws.adjustment_request_allowed_when_unreserved_proposed():
  {==}

def Laws.adjustment_request_blocked_while_planning(has_launch, clarify):
  match has_launch clarify:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.adjustment_request_blocked_while_applying(has_launch, clarify):
  match has_launch clarify:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.automatic_adjustment_never_persists_request(has_request):
  match has_request:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.empty_adjustment_never_persists_request(automatic):
  match automatic:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.manual_adjustment_with_request_persists_it():
  {==}

def Laws.adjustment_restore_never_overwrites_typed_input(state, has_saved):
  match state has_saved:
    case Proj.AdjNone{} True{}:
      {==}
    case Proj.AdjNone{} False{}:
      {==}
    case Proj.AdjPlanning{} True{}:
      {==}
    case Proj.AdjPlanning{} False{}:
      {==}
    case Proj.AdjProposed{} True{}:
      {==}
    case Proj.AdjProposed{} False{}:
      {==}
    case Proj.AdjApplying{} True{}:
      {==}
    case Proj.AdjApplying{} False{}:
      {==}
    case Proj.AdjFailed{} True{}:
      {==}
    case Proj.AdjFailed{} False{}:
      {==}

def Laws.adjustment_restore_requires_saved_request(state, has_text):
  match state has_text:
    case Proj.AdjNone{} True{}:
      {==}
    case Proj.AdjNone{} False{}:
      {==}
    case Proj.AdjPlanning{} True{}:
      {==}
    case Proj.AdjPlanning{} False{}:
      {==}
    case Proj.AdjProposed{} True{}:
      {==}
    case Proj.AdjProposed{} False{}:
      {==}
    case Proj.AdjApplying{} True{}:
      {==}
    case Proj.AdjApplying{} False{}:
      {==}
    case Proj.AdjFailed{} True{}:
      {==}
    case Proj.AdjFailed{} False{}:
      {==}

def Laws.adjustment_restore_recovers_failed_manual_request():
  {==}

def Laws.adjustment_restore_never_on_none(has_saved, has_text):
  match has_saved has_text:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.adjustment_restore_never_on_planning(has_saved, has_text):
  match has_saved has_text:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.adjustment_restore_never_on_proposed(has_saved, has_text):
  match has_saved has_text:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.adjustment_restore_never_on_applying(has_saved, has_text):
  match has_saved has_text:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.inbox_bell_tone_attention_dominates(unread, unseen, any_sugg):
  {==}

def Laws.inbox_bell_tone_unread_when_no_attention(unseen, any_sugg):
  {==}

def Laws.inbox_bell_tone_unseen_suggestions_when_no_attention_or_unread(any_sugg):
  {==}

def Laws.inbox_bell_tone_idle_when_only_seen_suggestions():
  {==}

def Laws.inbox_bell_tone_none_when_empty():
  {==}

def Laws.inbox_bell_shows_badge_when_attention(unread, any_sugg):
  {==}

def Laws.inbox_bell_shows_badge_when_unread(attn, any_sugg):
  match attn:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.inbox_bell_shows_badge_when_suggestions(attn, unread):
  match attn unread:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.inbox_bell_hides_badge_when_all_empty():
  {==}

def Laws.mobile_menu_dot_warn_on_deciding(attn, unread, unseen):
  {==}

def Laws.mobile_menu_dot_warn_on_attention(unread, unseen):
  {==}

def Laws.mobile_menu_dot_unread_when_no_urgent(unseen):
  {==}

def Laws.mobile_menu_dot_info_on_unseen_suggestions():
  {==}

def Laws.mobile_menu_dot_none_when_quiet():
  {==}

def Laws.inbox_suggestions_never_marked_read_before_tab_ready(tab, has_unseen):
  {==}

def Laws.inbox_suggestions_never_marked_read_on_attention_tab(ready, has_unseen):
  match ready:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.inbox_suggestions_never_marked_read_on_notifications_tab(ready, has_unseen):
  match ready:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.inbox_suggestions_marked_read_only_when_viewing_unseen():
  {==}

def Laws.inbox_suggestions_not_marked_read_when_none_unseen(ready, tab):
  match ready tab:
    case True{} Feat.TabAttention{}:
      {==}
    case True{} Feat.TabNotifications{}:
      {==}
    case True{} Feat.TabSuggestions{}:
      {==}
    case False{} _:
      {==}

def Laws.brief_dialog_hidden_while_synthesizing():
  {==}

def Laws.brief_dialog_visible_when_ready_or_failed():
  {==}

def Laws.project_ask_delete_requires_same_project_and_exists():
  {==}

def Laws.project_ask_delete_refuses_missing_or_foreign(ex):
  match ex:
    case True{}:
      {==}
    case False{}:
      {==}

# --- WSL2 Docker Engine setup gate & Cua container engine probe/UI -----------

def Laws.wsl_docker_setup_requires_parent(is_wsl, phase):
  {==}

def Laws.wsl_docker_setup_requires_wsl_runtime(phase):
  {==}

def Laws.wsl_docker_setup_refuses_while_installing():
  {==}

def Laws.wsl_docker_setup_refuses_while_restarting():
  {==}

def Laws.wsl_docker_setup_starts_when_idle():
  {==}

def Laws.wsl_docker_setup_retries_after_failed():
  {==}

def Laws.cua_engine_probe_none_on_builtin(podman, docker, sock):
  {==}

def Laws.cua_engine_probe_ready_with_podman(docker, sock):
  {==}

def Laws.cua_engine_probe_ready_with_docker(podman, sock):
  match podman:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.cua_engine_probe_ready_with_direct_sock(podman):
  match podman:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.cua_engine_probe_permission_without_podman(sock):
  {==}

def Laws.cua_engine_probe_stopped_without_podman(sock):
  {==}

def Laws.cua_engine_ui_hidden_when_builtin(phase, can_inst):
  match phase:
    case Wsl.DockerPhaseIdle{}:
      {==}
    case Wsl.DockerPhaseInstalling{}:
      {==}
    case Wsl.DockerPhaseRestarting{}:
      {==}
    case Wsl.DockerPhaseFailed{}:
      {==}

def Laws.cua_engine_ui_never_installs_while_installing(state, can_inst):
  match state:
    case Wsl.EngineNone{}:
      {==}
    case Wsl.EngineReady{}:
      {==}
    case Wsl.EngineMissing{}:
      {==}
    case Wsl.EnginePermission{}:
      {==}
    case Wsl.EngineStopped{}:
      {==}

def Laws.cua_engine_ui_never_installs_while_restarting(state, can_inst):
  match state:
    case Wsl.EngineNone{}:
      {==}
    case Wsl.EngineReady{}:
      {==}
    case Wsl.EngineMissing{}:
      {==}
    case Wsl.EnginePermission{}:
      {==}
    case Wsl.EngineStopped{}:
      {==}

def Laws.cua_engine_ui_hidden_when_ready_and_idle(can_inst):
  {==}

def Laws.cua_engine_ui_never_installs_when_ready(phase, can_inst):
  match phase:
    case Wsl.DockerPhaseIdle{}:
      {==}
    case Wsl.DockerPhaseInstalling{}:
      {==}
    case Wsl.DockerPhaseRestarting{}:
      {==}
    case Wsl.DockerPhaseFailed{}:
      {==}

def Laws.cua_engine_ui_shows_setup_while_installing(can_inst):
  {==}

def Laws.cua_engine_ui_shows_setup_while_restarting(can_inst):
  {==}

def Laws.wsl_docker_restarts_when_group_changed(server_in_group):
  {==}

def Laws.wsl_docker_restarts_when_server_lacks_group(group_changed):
  match group_changed:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.wsl_docker_skips_restart_only_when_server_already_in_group():
  {==}

# --- Linux browser installation strategy (`src/server/browser/install.ts`) ---

def Laws.linux_browser_ubuntu_no_systemd_unsupported_package(has_pm):
  match has_pm:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.linux_browser_unsupported_package_never_uses_package(has_admin, has_build, has_tools, has_libs):
  match has_admin has_build has_tools has_libs:
    case True{} True{} True{} True{}:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} False{} False{}:
      {==}
    case True{} False{} True{} True{}:
      {==}
    case True{} False{} True{} False{}:
      {==}
    case True{} False{} False{} True{}:
      {==}
    case True{} False{} False{} False{}:
      {==}
    case False{} True{} True{} True{}:
      {==}
    case False{} True{} True{} False{}:
      {==}
    case False{} True{} False{} True{}:
      {==}
    case False{} True{} False{} False{}:
      {==}
    case False{} False{} True{} True{}:
      {==}
    case False{} False{} True{} False{}:
      {==}
    case False{} False{} False{} True{}:
      {==}
    case False{} False{} False{} False{}:
      {==}

def Laws.linux_browser_wsl2_uses_portable(has_pm, has_admin):
  match has_pm has_admin:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.linux_browser_portable_requires_libs(pkg_ok, has_admin, has_build, has_tools):
  match pkg_ok has_admin has_build has_tools:
    case True{} True{} True{} True{}:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} False{} False{}:
      {==}
    case True{} False{} True{} True{}:
      {==}
    case True{} False{} True{} False{}:
      {==}
    case True{} False{} False{} True{}:
      {==}
    case True{} False{} False{} False{}:
      {==}
    case False{} True{} True{} True{}:
      {==}
    case False{} True{} True{} False{}:
      {==}
    case False{} True{} False{} True{}:
      {==}
    case False{} True{} False{} False{}:
      {==}
    case False{} False{} True{} True{}:
      {==}
    case False{} False{} True{} False{}:
      {==}
    case False{} False{} False{} True{}:
      {==}
    case False{} False{} False{} False{}:
      {==}

def Laws.linux_browser_portable_requires_build(pkg_ok, has_admin, has_tools, has_libs):
  match pkg_ok has_admin has_tools has_libs:
    case True{} True{} True{} True{}:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} False{} False{}:
      {==}
    case True{} False{} True{} True{}:
      {==}
    case True{} False{} True{} False{}:
      {==}
    case True{} False{} False{} True{}:
      {==}
    case True{} False{} False{} False{}:
      {==}
    case False{} True{} True{} True{}:
      {==}
    case False{} True{} True{} False{}:
      {==}
    case False{} True{} False{} True{}:
      {==}
    case False{} True{} False{} False{}:
      {==}
    case False{} False{} True{} True{}:
      {==}
    case False{} False{} True{} False{}:
      {==}
    case False{} False{} False{} True{}:
      {==}
    case False{} False{} False{} False{}:
      {==}

def Laws.linux_browser_portable_requires_tools(pkg_ok, has_admin, has_build, has_libs):
  match pkg_ok has_admin has_build has_libs:
    case True{} True{} True{} True{}:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} False{} False{}:
      {==}
    case True{} False{} True{} True{}:
      {==}
    case True{} False{} True{} False{}:
      {==}
    case True{} False{} False{} True{}:
      {==}
    case True{} False{} False{} False{}:
      {==}
    case False{} True{} True{} True{}:
      {==}
    case False{} True{} True{} False{}:
      {==}
    case False{} True{} False{} True{}:
      {==}
    case False{} True{} False{} False{}:
      {==}
    case False{} False{} True{} True{}:
      {==}
    case False{} False{} True{} False{}:
      {==}
    case False{} False{} False{} True{}:
      {==}
    case False{} False{} False{} False{}:
      {==}

def Laws.linux_browser_auto_package_requires_admin(pkg_ok, has_build, has_tools, has_libs):
  match pkg_ok has_build has_tools has_libs:
    case True{} True{} True{} True{}:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} False{} False{}:
      {==}
    case True{} False{} True{} True{}:
      {==}
    case True{} False{} True{} False{}:
      {==}
    case True{} False{} False{} True{}:
      {==}
    case True{} False{} False{} False{}:
      {==}
    case False{} True{} True{} True{}:
      {==}
    case False{} True{} True{} False{}:
      {==}
    case False{} True{} False{} True{}:
      {==}
    case False{} True{} False{} False{}:
      {==}
    case False{} False{} True{} True{}:
      {==}
    case False{} False{} True{} False{}:
      {==}
    case False{} False{} False{} True{}:
      {==}
    case False{} False{} False{} False{}:
      {==}

# --- UI layout: vertical-only scroll panes, wrapping buttons & side-panel headers ---

def Laws.vertical_scroll_with_visible_x_computes_to_auto():
  {==}

def Laws.vertical_scroll_visible_x_never_locked(y_auto):
  match y_auto:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.vertical_scroll_required_x_always_locked(y_auto):
  match y_auto:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.dynamic_button_nowrap_never_valid(radius):
  match radius:
    case UiLayout.RadiusRoundedBox{}:
      {==}
    case UiLayout.RadiusPill999{}:
      {==}

def Laws.dynamic_button_pill999_never_valid(wrap):
  match wrap:
    case UiLayout.WrapNormal{}:
      {==}
    case UiLayout.WrapNowrap{}:
      {==}

def Laws.dynamic_button_canonical_policy_valid(kind):
  match kind:
    case UiLayout.LabelDynamic{}:
      {==}
    case UiLayout.LabelFixedShort{}:
      {==}

def Laws.side_panel_meta_always_full_width(panel, pointer, ctrl):
  match panel pointer ctrl:
    case _ UiLayout.PointerFine{} _:
      {==}
    case _ UiLayout.PointerCoarse{} _:
      {==}

def Laws.side_panel_header_controls_always_uniform_compact(panel, pointer, ctrl):
  match panel pointer ctrl:
    case _ UiLayout.PointerFine{} _:
      {==}
    case _ UiLayout.PointerCoarse{} _:
      {==}

def Laws.side_panel_coarse_pointer_always_reaches_44(panel, ctrl):
  match panel ctrl:
    case _ _:
      {==}

def Laws.side_panel_header_never_overlaps_adjacent(panel, pointer, ctrl):
  match panel pointer ctrl:
    case _ UiLayout.PointerFine{} _:
      {==}
    case _ UiLayout.PointerCoarse{} _:
      {==}

def Laws.eager_component_in_lazy_sheet_never_valid():
  {==}

def Laws.eager_sheet_always_loaded(lazy_visited):
  match lazy_visited:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.lazy_sheet_unloaded_before_first_click():
  {==}

def Laws.required_stylesheet_always_valid(mount):
  match mount:
    case UiLayout.MountEager{}:
      {==}
    case UiLayout.MountLazy{}:
      {==}

def Laws.css_placement_valid_iff_styled_before_first_click(mount, sheet):
  match mount sheet:
    case UiLayout.MountEager{} UiLayout.SheetEager{}:
      {==}
    case UiLayout.MountEager{} UiLayout.SheetLazy{}:
      {==}
    case UiLayout.MountLazy{} UiLayout.SheetEager{}:
      {==}
    case UiLayout.MountLazy{} UiLayout.SheetLazy{}:
      {==}

def Laws.settings_scroll_card_canonical_policy_valid(card, compact):
  match card compact:
    case UiLayout.CardHandoffs{} True{}:
      {==}
    case UiLayout.CardHandoffs{} False{}:
      {==}
    case UiLayout.CardShares{} True{}:
      {==}
    case UiLayout.CardShares{} False{}:
      {==}

def Laws.settings_scroll_unbounded_never_valid(y_auto, declared_x, header_out):
  {==}

def Laws.settings_scroll_visible_x_never_valid(has_cap, y_auto, header_out):
  match has_cap y_auto header_out:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.settings_scroll_without_y_auto_never_valid(has_cap, declared_x, header_out):
  match has_cap:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.settings_scroll_header_inside_never_valid(has_cap, y_auto, declared_x):
  match has_cap y_auto:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.settings_scroll_empty_never_scrolls(overflow, spec):
  {==}

def Laws.settings_scroll_overflow_always_scrolls_for_canonical(card, compact):
  match card compact:
    case UiLayout.CardHandoffs{} True{}:
      {==}
    case UiLayout.CardHandoffs{} False{}:
      {==}
    case UiLayout.CardShares{} True{}:
      {==}
    case UiLayout.CardShares{} False{}:
      {==}

def Laws.dropdown_picker_canonical_policy_valid(picker, viewport, pointer):
  match picker viewport pointer:
    case _ _ UiLayout.PointerFine{}:
      {==}
    case _ _ UiLayout.PointerCoarse{}:
      {==}

def Laws.dropdown_picker_always_native_select(picker, viewport, pointer):
  match picker viewport pointer:
    case _ _ UiLayout.PointerFine{}:
      {==}
    case _ _ UiLayout.PointerCoarse{}:
      {==}

def Laws.dropdown_picker_never_horizontal_scroll(picker, viewport, pointer):
  match picker viewport pointer:
    case _ _ UiLayout.PointerFine{}:
      {==}
    case _ _ UiLayout.PointerCoarse{}:
      {==}

def Laws.dropdown_picker_segmented_never_valid(pointer, hscroll, touch_44, guard):
  match pointer:
    case UiLayout.PointerFine{}:
      {==}
    case UiLayout.PointerCoarse{}:
      {==}

def Laws.dropdown_picker_horizontal_scroll_never_valid(pointer, ctrl, touch_44, guard):
  match pointer ctrl:
    case UiLayout.PointerFine{} UiLayout.ControlNativeSelect{}:
      {==}
    case UiLayout.PointerFine{} UiLayout.ControlHorizontalSegmented{}:
      {==}
    case UiLayout.PointerCoarse{} UiLayout.ControlNativeSelect{}:
      {==}
    case UiLayout.PointerCoarse{} UiLayout.ControlHorizontalSegmented{}:
      {==}

def Laws.dropdown_picker_coarse_requires_44(ctrl, hscroll, guard):
  match ctrl hscroll:
    case UiLayout.ControlNativeSelect{} False{}:
      {==}
    case UiLayout.ControlNativeSelect{} True{}:
      {==}
    case UiLayout.ControlHorizontalSegmented{} _:
      {==}

def Laws.dropdown_picker_missing_paused_guard_never_valid(pointer, ctrl, hscroll, touch_44):
  match pointer ctrl hscroll touch_44:
    case UiLayout.PointerFine{} UiLayout.ControlNativeSelect{} False{} _:
      {==}
    case UiLayout.PointerFine{} UiLayout.ControlNativeSelect{} True{} _:
      {==}
    case UiLayout.PointerFine{} UiLayout.ControlHorizontalSegmented{} _ _:
      {==}
    case UiLayout.PointerCoarse{} UiLayout.ControlNativeSelect{} False{} True{}:
      {==}
    case UiLayout.PointerCoarse{} UiLayout.ControlNativeSelect{} False{} False{}:
      {==}
    case UiLayout.PointerCoarse{} UiLayout.ControlNativeSelect{} True{} _:
      {==}
    case UiLayout.PointerCoarse{} UiLayout.ControlHorizontalSegmented{} _ _:
      {==}

def Laws.dropdown_picker_viewport_uniform(picker, vp1, vp2, pointer):
  match picker vp1 vp2 pointer:
    case _ _ _ UiLayout.PointerFine{}:
      {==}
    case _ _ _ UiLayout.PointerCoarse{}:
      {==}

# --- Task map: density, semantic zoom, lineage highlighting, filtering & fullscreen details ---

def Laws.task_map_complex_defaults_compact():
  {==}

def Laws.task_map_small_defaults_detailed():
  {==}

def Laws.task_map_semantic_zoom_always_compacts(band, choice):
  match band choice:
    case _ _:
      {==}

def Laws.task_map_bypass_shortcut_never_lit():
  {==}

def Laws.task_map_direct_edge_always_on():
  {==}

def Laws.task_map_chain_edge_soft_lit():
  {==}

def Laws.task_map_unrelated_node_always_dimmed():
  {==}

def Laws.task_map_isolation_in_chain_always_visible(filt, finished, attention):
  match filt finished attention:
    case _ _ _:
      {==}

def Laws.task_map_isolation_outside_chain_always_hidden(filt, finished, attention):
  match filt finished attention:
    case _ _ _:
      {==}

def Laws.task_map_active_filter_hides_finished(attention):
  match attention:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.task_map_attention_filter_requires_attention(finished):
  match finished:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.task_map_fullscreen_wide_nonblocking():
  {==}

def Laws.task_map_inline_preserves_modal_drawer(width):
  match width:
    case TaskMap.ViewportWide{}:
      {==}
    case TaskMap.ViewportNarrow{}:
      {==}

def Laws.task_map_fullscreen_wide_escape_closes_details_first():
  {==}

def Laws.task_map_hidden_chosen_never_drives_focus(has_chosen):
  match has_chosen:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.task_map_visible_chosen_wins_over_hover(has_hovered, hovered_visible):
  match has_hovered hovered_visible:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.bg_resume_never_when_closing(tv, hi, pp, r, l):
  match tv hi pp:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}

def Laws.bg_resume_never_when_invalid_target(hi, pp, cl, r, l):
  {==}

def Laws.bg_resume_never_when_no_input(tv, pp, cl, r, l):
  match tv:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.bg_resume_never_when_paused(tv, hi, cl, r, l):
  match tv hi:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.bg_resume_exhausted_when_limit_zero(r):
  match r:
    case 0n:
      {==}
    case 1n+_:
      {==}

def Laws.bg_resume_exhausted_at_or_past_limit(n, d):
  match n:
    case 0n:
      Laws.bg_resume_exhausted_when_limit_zero(d)
    case 1n+k:
      Laws.bg_resume_exhausted_at_or_past_limit(k, d)

def Laws.bg_resume_proceeds_when_valid_and_under_limit(r, d):
  match r:
    case 0n:
      {==}
    case 1n+k:
      Laws.bg_resume_proceeds_when_valid_and_under_limit(k, d)

def Laws.ask_retry_requires_thread(so, ta, tr, hq, ts, pp, cl):
  {==}

def Laws.ask_retry_requires_same_owner(te, ta, tr, hq, ts, pp, cl):
  match te:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.ask_retry_requires_agent_target(te, so, tr, hq, ts, pp, cl):
  match te so:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.ask_retry_requires_retryable_status(te, so, ta, hq, ts, pp, cl):
  match te so ta:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.ask_retry_requires_question(te, so, ta, tr, ts, pp, cl):
  match te so ta tr:
    case False{} _ _ _:
      {==}
    case True{} False{} _ _:
      {==}
    case True{} True{} False{} _:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} True{}:
      {==}

def Laws.ask_retry_refused_while_streaming(te, so, ta, tr, hq, pp, cl):
  match te so ta tr hq:
    case False{} _ _ _ _:
      {==}
    case True{} False{} _ _ _:
      {==}
    case True{} True{} False{} _ _:
      {==}
    case True{} True{} True{} False{} _:
      {==}
    case True{} True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} True{} True{}:
      {==}

def Laws.ask_retry_refused_when_paused(te, so, ta, tr, hq, ts, cl):
  match te so ta tr hq ts:
    case False{} _ _ _ _ _:
      {==}
    case True{} False{} _ _ _ _:
      {==}
    case True{} True{} False{} _ _ _:
      {==}
    case True{} True{} True{} False{} _ _:
      {==}
    case True{} True{} True{} True{} False{} _:
      {==}
    case True{} True{} True{} True{} True{} True{}:
      {==}
    case True{} True{} True{} True{} True{} False{}:
      {==}

def Laws.ask_retry_refused_when_closing(te, so, ta, tr, hq, ts, pp):
  match te so ta tr hq ts pp:
    case False{} _ _ _ _ _ _:
      {==}
    case True{} False{} _ _ _ _ _:
      {==}
    case True{} True{} False{} _ _ _ _:
      {==}
    case True{} True{} True{} False{} _ _ _:
      {==}
    case True{} True{} True{} True{} False{} _ _:
      {==}
    case True{} True{} True{} True{} True{} True{} _:
      {==}
    case True{} True{} True{} True{} True{} False{} True{}:
      {==}
    case True{} True{} True{} True{} True{} False{} False{}:
      {==}

def Laws.ask_retry_allows_valid():
  {==}

def Laws.task_map_completed_discovery_always_finished(done_signal, held, stalled, unshared):
  {==}

def Laws.task_map_completed_discovery_never_attention(has_attention_signal):
  {==}

def Laws.task_map_completed_discovery_hidden_in_active_filter(done_signal, held, stalled, unshared, has_attention_signal):
  {==}

def Laws.task_map_completed_discovery_hidden_in_attention_filter(done_signal, held, stalled, unshared, has_attention_signal):
  {==}

def Laws.task_map_completed_discovery_visible_in_all_filter(done_signal, held, stalled, unshared, has_attention_signal):
  {==}

def Laws.task_map_incomplete_discovery_visible_in_active_filter(held, stalled, unshared, has_attention_signal):
  match held stalled unshared:
    case _ _ _:
      {==}

def Laws.manual_review_never_auto_applies_adjustments(automatic, initial):
  {==}

def Laws.manual_request_never_auto_applies_adjustments(mode, initial):
  match mode:
    case Proj.ReviewManual{}:
      {==}
    case Proj.ReviewAuto{}:
      {==}

def Laws.initial_review_never_auto_applies_adjustments(mode, automatic):
  match mode automatic:
    case Proj.ReviewManual{} _:
      {==}
    case Proj.ReviewAuto{} False{}:
      {==}
    case Proj.ReviewAuto{} True{}:
      {==}

def Laws.auto_review_auto_applies_automatic_non_initial():
  {==}

def Laws.auto_adjustment_never_applies_goal(purpose_by_user):
  {==}

def Laws.auto_adjustment_never_applies_brief(purpose_by_user):
  {==}

def Laws.auto_adjustment_never_overwrites_user_purpose():
  {==}

def Laws.auto_adjustment_never_writes_project_goal():
  {==}

def Laws.auto_adjustment_applies_board_task_items():
  {==}

def Laws.auto_adjustment_item_never_permits_goal_or_brief(mode, automatic, initial, purpose_by_user):
  match mode automatic initial:
    case Proj.ReviewManual{} _ _:
      {==}
    case Proj.ReviewAuto{} False{} _:
      {==}
    case Proj.ReviewAuto{} True{} True{}:
      {==}
    case Proj.ReviewAuto{} True{} False{}:
      {==}

def Laws.memory_ui_add_text_preserves_search(add, search, t):
  match add search:
    case Feat.MemUiAddDraft{_, _, _} Feat.MemUiSearchState{_, _, _}:
      {==}

def Laws.memory_ui_add_scope_preserves_search(add, search, sc):
  match add search:
    case Feat.MemUiAddDraft{_, _, _} Feat.MemUiSearchState{_, _, _}:
      {==}

def Laws.memory_ui_add_kind_preserves_search(add, search, k):
  match add search:
    case Feat.MemUiAddDraft{_, _, _} Feat.MemUiSearchState{_, _, _}:
      {==}

def Laws.memory_ui_clear_add_preserves_search(add, search):
  match add search:
    case Feat.MemUiAddDraft{_, _, _} Feat.MemUiSearchState{_, _, _}:
      {==}

def Laws.memory_ui_search_query_preserves_add(add, search, q):
  match add search:
    case Feat.MemUiAddDraft{_, _, _} Feat.MemUiSearchState{_, _, _}:
      {==}

def Laws.memory_ui_search_scope_preserves_add(add, search, sc):
  match add search:
    case Feat.MemUiAddDraft{_, _, _} Feat.MemUiSearchState{_, _, _}:
      {==}

def Laws.memory_ui_search_kind_preserves_add(add, search, k):
  match add search:
    case Feat.MemUiAddDraft{_, _, _} Feat.MemUiSearchState{_, _, _}:
      {==}

def Laws.memory_ui_reset_search_preserves_add(add, search):
  match add search:
    case Feat.MemUiAddDraft{_, _, _} Feat.MemUiSearchState{_, _, _}:
      {==}

def Laws.memory_ui_reset_search_clears_all_filters(add, search):
  match add search:
    case Feat.MemUiAddDraft{_, _, _} Feat.MemUiSearchState{_, _, _}:
      {==}

def Laws.memory_ui_scope_all_matches_every_scope(sc):
  match sc:
    case Feat.MemUiEverywhere{}:
      {==}
    case Feat.MemUiFolderA{}:
      {==}
    case Feat.MemUiFolderB{}:
      {==}
    case Feat.MemUiGroupA{}:
      {==}

def Laws.memory_ui_kind_all_matches_every_kind(k):
  match k:
    case Feat.MemUiKindNone{}:
      {==}
    case Feat.MemUiKindFact{}:
      {==}
    case Feat.MemUiKindPref{}:
      {==}
    case Feat.MemUiKindDec{}:
      {==}
    case Feat.MemUiKindTemp{}:
      {==}

def Laws.memory_ui_everywhere_filter_excludes_folder():
  {==}

def Laws.memory_ui_everywhere_filter_excludes_group():
  {==}

def Laws.memory_ui_text_mismatch_excludes_note(ns, nsc, nk, tab, sf, kf):
  {==}

def Laws.memory_ui_empty_kind_empty_when_unfiltered():
  {==}

def Laws.memory_ui_empty_kind_no_match_on_query(sf, kf):
  {==}

def Laws.memory_ui_empty_kind_no_match_on_scope_filter(kf):
  {==}

def Laws.memory_ui_empty_kind_no_match_on_kind_filter(sf):
  match sf:
    case Feat.MemFilterScopeAll{}:
      {==}
    case Feat.MemFilterScopeEverywhere{}:
      {==}
    case Feat.MemFilterScopeFolderA{}:
      {==}
    case Feat.MemFilterScopeFolderB{}:
      {==}
    case Feat.MemFilterScopeGroupA{}:
      {==}

def Laws.memory_ui_clear_add_postcondition(at, asc, ak, search):
  match search:
    case Feat.MemUiSearchState{_, _, _}:
      {==}

def Laws.memory_ui_state_mismatch_active_pending(nsc, nk, sf, kf, text_ok):
  match text_ok:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.memory_ui_state_mismatch_active_archived(nsc, nk, sf, kf, text_ok):
  match text_ok:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.memory_ui_folder_a_filter_excludes_everywhere():
  {==}

def Laws.memory_ui_folder_a_filter_excludes_folder_b():
  {==}

def Laws.memory_ui_folder_a_filter_excludes_group():
  {==}

def Laws.memory_ui_kind_none_excludes_fact():
  {==}

def Laws.memory_ui_kind_fact_excludes_none():
  {==}

def Laws.project_extra_roots_require_primary_root(is_proj, busy, unshared, conf):
  {==}

def Laws.project_extra_roots_require_project(has_root, busy, unshared, conf):
  match has_root:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.project_extra_roots_refused_while_busy(has_root, is_proj, unshared, conf):
  match has_root:
    case True{}:
      match is_proj:
        case True{}:
          {==}
        case False{}:
          {==}
    case False{}:
      {==}

def Laws.project_extra_roots_unshared_removal_needs_confirm():
  {==}

def Laws.project_extra_roots_confirmed_removal_allowed():
  {==}

def Laws.project_extra_roots_clean_update_allowed(conf):
  match conf:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.project_extra_root_refuses_over_limit(nd, nn, ed):
  {==}

def Laws.project_extra_root_refuses_duplicate(lim, nn, ed):
  match lim:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.project_extra_root_refuses_nested(lim, nd, ed):
  match lim:
    case True{}:
      match nd:
        case True{}:
          {==}
        case False{}:
          {==}
    case False{}:
      {==}

def Laws.project_extra_root_refuses_disallowed_edit(lim, nd, nn):
  match lim:
    case True{}:
      match nd:
        case True{}:
          match nn:
            case True{}:
              {==}
            case False{}:
              {==}
        case False{}:
          {==}
    case False{}:
      {==}

def Laws.project_extra_root_valid_all_pass():
  {==}

def Laws.ledger_ui_add_text_preserves_search(add, search, has_text):
  match add search:
    case Feat.LedgerUiAddDraft{_, _} Feat.LedgerUiSearchState{_, _}:
      {==}

def Laws.ledger_ui_add_category_preserves_search(add, search, cat):
  match add search:
    case Feat.LedgerUiAddDraft{_, _} Feat.LedgerUiSearchState{_, _}:
      {==}

def Laws.ledger_ui_clear_add_preserves_search(add, search):
  match add search:
    case Feat.LedgerUiAddDraft{_, _} Feat.LedgerUiSearchState{_, _}:
      {==}

def Laws.ledger_ui_clear_add_postcondition(at, ac, search):
  match search:
    case Feat.LedgerUiSearchState{_, _}:
      {==}

def Laws.ledger_ui_search_query_preserves_add(add, search, has_query):
  match add search:
    case Feat.LedgerUiAddDraft{_, _} Feat.LedgerUiSearchState{_, _}:
      {==}

def Laws.ledger_ui_search_category_preserves_add(add, search, cat):
  match add search:
    case Feat.LedgerUiAddDraft{_, _} Feat.LedgerUiSearchState{_, _}:
      {==}

def Laws.ledger_ui_reset_search_preserves_add(add, search):
  match add search:
    case Feat.LedgerUiAddDraft{_, _} Feat.LedgerUiSearchState{_, _}:
      {==}

def Laws.ledger_ui_reset_search_clears_all_filters(add, search):
  match add search:
    case Feat.LedgerUiAddDraft{_, _} Feat.LedgerUiSearchState{_, _}:
      {==}

def Laws.ledger_ui_reset_all_clears_add_and_search(add, search):
  match add search:
    case Feat.LedgerUiAddDraft{_, _} Feat.LedgerUiSearchState{_, _}:
      {==}

def Laws.ledger_ui_category_all_matches_every_category(cat):
  match cat:
    case Feat.LedgerCatConstraint{}:
      {==}
    case Feat.LedgerCatDecision{}:
      {==}
    case Feat.LedgerCatOpenQuestion{}:
      {==}
    case Feat.LedgerCatCorrection{}:
      {==}

def Laws.ledger_ui_category_filter_exact_match(c1, c2):
  match c1 c2:
    case Feat.LedgerCatConstraint{} Feat.LedgerCatConstraint{}:
      {==}
    case Feat.LedgerCatConstraint{} Feat.LedgerCatDecision{}:
      {==}
    case Feat.LedgerCatConstraint{} Feat.LedgerCatOpenQuestion{}:
      {==}
    case Feat.LedgerCatConstraint{} Feat.LedgerCatCorrection{}:
      {==}
    case Feat.LedgerCatDecision{} Feat.LedgerCatConstraint{}:
      {==}
    case Feat.LedgerCatDecision{} Feat.LedgerCatDecision{}:
      {==}
    case Feat.LedgerCatDecision{} Feat.LedgerCatOpenQuestion{}:
      {==}
    case Feat.LedgerCatDecision{} Feat.LedgerCatCorrection{}:
      {==}
    case Feat.LedgerCatOpenQuestion{} Feat.LedgerCatConstraint{}:
      {==}
    case Feat.LedgerCatOpenQuestion{} Feat.LedgerCatDecision{}:
      {==}
    case Feat.LedgerCatOpenQuestion{} Feat.LedgerCatOpenQuestion{}:
      {==}
    case Feat.LedgerCatOpenQuestion{} Feat.LedgerCatCorrection{}:
      {==}
    case Feat.LedgerCatCorrection{} Feat.LedgerCatConstraint{}:
      {==}
    case Feat.LedgerCatCorrection{} Feat.LedgerCatDecision{}:
      {==}
    case Feat.LedgerCatCorrection{} Feat.LedgerCatOpenQuestion{}:
      {==}
    case Feat.LedgerCatCorrection{} Feat.LedgerCatCorrection{}:
      {==}

def Laws.ledger_ui_text_mismatch_excludes_entry(cat, cf):
  {==}

def Laws.ledger_ui_entry_matches_all_when_text_ok(cat):
  match cat:
    case Feat.LedgerCatConstraint{}:
      {==}
    case Feat.LedgerCatDecision{}:
      {==}
    case Feat.LedgerCatOpenQuestion{}:
      {==}
    case Feat.LedgerCatCorrection{}:
      {==}

def Laws.ledger_ui_entry_matches_exact_category_when_text_ok(c1, c2):
  match c1 c2:
    case Feat.LedgerCatConstraint{} Feat.LedgerCatConstraint{}:
      {==}
    case Feat.LedgerCatConstraint{} Feat.LedgerCatDecision{}:
      {==}
    case Feat.LedgerCatConstraint{} Feat.LedgerCatOpenQuestion{}:
      {==}
    case Feat.LedgerCatConstraint{} Feat.LedgerCatCorrection{}:
      {==}
    case Feat.LedgerCatDecision{} Feat.LedgerCatConstraint{}:
      {==}
    case Feat.LedgerCatDecision{} Feat.LedgerCatDecision{}:
      {==}
    case Feat.LedgerCatDecision{} Feat.LedgerCatOpenQuestion{}:
      {==}
    case Feat.LedgerCatDecision{} Feat.LedgerCatCorrection{}:
      {==}
    case Feat.LedgerCatOpenQuestion{} Feat.LedgerCatConstraint{}:
      {==}
    case Feat.LedgerCatOpenQuestion{} Feat.LedgerCatDecision{}:
      {==}
    case Feat.LedgerCatOpenQuestion{} Feat.LedgerCatOpenQuestion{}:
      {==}
    case Feat.LedgerCatOpenQuestion{} Feat.LedgerCatCorrection{}:
      {==}
    case Feat.LedgerCatCorrection{} Feat.LedgerCatConstraint{}:
      {==}
    case Feat.LedgerCatCorrection{} Feat.LedgerCatDecision{}:
      {==}
    case Feat.LedgerCatCorrection{} Feat.LedgerCatOpenQuestion{}:
      {==}
    case Feat.LedgerCatCorrection{} Feat.LedgerCatCorrection{}:
      {==}

def Laws.ledger_ui_empty_kind_empty_when_unfiltered():
  {==}

def Laws.ledger_ui_empty_kind_no_match_on_query(cf):
  {==}

def Laws.ledger_ui_empty_kind_no_match_on_any_category_filter(cat):
  match cat:
    case Feat.LedgerCatConstraint{}:
      {==}
    case Feat.LedgerCatDecision{}:
      {==}
    case Feat.LedgerCatOpenQuestion{}:
      {==}
    case Feat.LedgerCatCorrection{}:
      {==}

# --- Project Sharing Proofs ---

def Laws.project_share_top_target_only_valid_same_gist(i):
  match i:
    case ProjShare.InEmpty{}:
      {==}
    case ProjShare.InHashAnchor{}:
      {==}
    case ProjShare.InValidProjectPage{}:
      {==}
    case ProjShare.InInvalidProjectPage{}:
      {==}
    case ProjShare.InExternalSafe{}:
      {==}
    case ProjShare.InUnsafeScheme{}:
      {==}

def Laws.project_share_unsafe_link_always_blocked():
  {==}

def Laws.project_share_invalid_page_link_blocked():
  {==}

def Laws.project_share_external_always_blank_noopener():
  {==}

def Laws.project_share_upload_mode_single_without_subpages():
  {==}

def Laws.project_share_upload_mode_git_with_subpages():
  {==}

def Laws.project_share_streaming_task_never_shareable(has_messages):
  {==}

def Laws.project_share_empty_task_never_shareable(streaming):
  match streaming:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.project_share_cannot_create_when_streaming_selected(busy, has_content, files_ready, files_over, tasks_over):
  match busy has_content:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.project_share_cannot_create_without_content(busy, streaming, files_ready, files_over, tasks_over):
  match busy:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.project_share_cannot_create_over_file_limit(busy, has_content, streaming, files_ready, tasks_over):
  match busy has_content streaming files_ready:
    case True{} _ _ _:
      {==}
    case False{} False{} _ _:
      {==}
    case False{} True{} True{} _:
      {==}
    case False{} True{} False{} False{}:
      {==}
    case False{} True{} False{} True{}:
      {==}

def Laws.project_share_cannot_create_over_task_limit(busy, has_content, streaming, files_ready, files_over):
  match busy has_content streaming files_ready files_over:
    case True{} _ _ _ _:
      {==}
    case False{} False{} _ _ _:
      {==}
    case False{} True{} True{} _ _:
      {==}
    case False{} True{} False{} False{} _:
      {==}
    case False{} True{} False{} True{} True{}:
      {==}
    case False{} True{} False{} True{} False{}:
      {==}

def Laws.project_share_ledger_only_active(s):
  match s:
    case ProjShare.LedgerActive{}:
      {==}
    case ProjShare.LedgerPending{}:
      {==}
    case ProjShare.LedgerArchived{}:
      {==}

def Laws.project_share_held_message_never_shared(has_text):
  {==}

def Laws.project_share_svg_label_empty_never_ellipsis(has_budget, exceeds):
  {==}

def Laws.project_share_svg_label_zero_budget_never_ellipsis(non_empty, exceeds):
  match non_empty:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.project_share_svg_label_fits_without_ellipsis(non_empty, has_budget):
  match non_empty has_budget:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.project_share_svg_label_truncates_with_ellipsis():
  {==}

# --- Office / OpenDocument / RTF / Apple iWork file preview ---

def Laws.office_every_preview_has_explicit_notice(data):
  match data:
    case Feat.OfficeDataDocument{}:
      {==}
    case Feat.OfficeDataSpreadsheet{}:
      {==}
    case Feat.OfficeDataPresentation{}:
      {==}
    case Feat.OfficeDataEmbeddedPdf{}:
      {==}
    case Feat.OfficeDataEmbeddedImage{}:
      {==}

def Laws.office_never_allows_copy_contents(ed, pdf, failed, is_text, truncated, whole, has_text):
  match ed pdf:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.office_never_opens_text_editor(is_pdf, has_error, can_edit):
  match is_pdf:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.office_reads_as_page_when_not_editing(pdf, is_media):
  match pdf:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.office_href_rejects_javascript():
  {==}

def Laws.office_href_rejects_data():
  {==}

def Laws.office_href_rejects_file():
  {==}

def Laws.office_href_allows_https():
  {==}

def Laws.office_image_rejects_external(k):
  {==}

def Laws.office_image_rejects_svg(ext):
  match ext:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.office_image_allows_local_raster():
  {==}

def Laws.office_zip_rejects_encrypted(safe_path, within_budget):
  {==}

def Laws.office_zip_rejects_path_escape(encrypted, within_budget):
  match encrypted:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.office_zip_rejects_over_budget(encrypted, safe_path):
  match encrypted safe_path:
    case True{} _:
      {==}
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}

def Laws.cross_project_no_self_link(fp, tp, dup, lim, cyc):
  {==}

def Laws.cross_project_no_depends_cycle(same, fp, tp, dup, lim):
  match same fp tp dup lim:
    case True{} _ _ _ _:
      {==}
    case False{} False{} _ _ _:
      {==}
    case False{} True{} False{} _ _:
      {==}
    case False{} True{} True{} True{} _:
      {==}
    case False{} True{} True{} False{} False{}:
      {==}
    case False{} True{} True{} False{} True{}:
      {==}

def Laws.cross_project_ledger_pending_never_shared(shared):
  {==}

def Laws.cross_project_ledger_archived_never_shared(shared):
  {==}

def Laws.cross_project_ledger_unshared_never_visible(state):
  match state:
    case Proj.LvActive{}:
      {==}
    case Proj.LvPending{}:
      {==}
    case Proj.LvArchived{}:
      {==}

def Laws.cross_project_unlinked_always_rejected(allowed, origin, intent, rev, hop, cyc, pb, cd):
  {==}

def Laws.cross_project_system_never_requests(has_link, allowed, rev, hop, cyc, pb, cd):
  match has_link allowed:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.cross_project_task_manual_holds(intent, pb, cd):
  match intent:
    case Proj.XpQuestion{}:
      {==}
    case Proj.XpNotice{}:
      {==}
    case Proj.XpRequest{}:
      {==}

def Laws.cross_project_autonomous_hop_cap_hands_back(intent, rev, cyc, pb, cd):
  match intent:
    case Proj.XpQuestion{}:
      {==}
    case Proj.XpNotice{}:
      {==}
    case Proj.XpRequest{}:
      {==}

def Laws.cross_project_request_never_auto_applies(mode):
  match mode:
    case Proj.ReviewAuto{}:
      {==}
    case Proj.ReviewManual{}:
      {==}

def Laws.cross_project_request_always_proposes():
  {==}

def Laws.cross_project_question_auto_answers():
  {==}

def Laws.cross_project_target_cycle_hands_back(intent, hop, paused):
  match intent hop:
    case Proj.XpQuestion{} True{}:
      {==}
    case Proj.XpQuestion{} False{}:
      {==}
    case Proj.XpNotice{} True{}:
      {==}
    case Proj.XpNotice{} False{}:
      {==}
    case Proj.XpRequest{} True{}:
      {==}
    case Proj.XpRequest{} False{}:
      {==}

def Laws.cross_project_adjustment_request_never_auto():
  {==}

def Laws.cross_project_reference_blocks_autonomous_request(dir):
  match dir:
    case Proj.DirOutgoing{}:
      {==}
    case Proj.DirIncoming{}:
      {==}
    case Proj.DirPeer{}:
      {==}

def Laws.xp_map_fullscreen_always_uses_graph_canvas(narrow):
  match narrow:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.xp_map_wide_always_uses_graph_canvas(expanded):
  match expanded:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.xp_map_semantic_zoom_always_compact(compact_choice):
  match compact_choice:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.xp_map_inline_never_opens_fullscreen_details(narrow, has_selected):
  match narrow has_selected:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.xp_map_narrow_fullscreen_uses_modal_sheet():
  {==}

def Laws.xp_map_wide_fullscreen_escape_closes_details_first():
  {==}

def Laws.ask_relay_never_dispatches_without_user_click(target_linked, has_message):
  match target_linked has_message:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.ask_relay_never_dispatches_to_unlinked_project(user_confirmed, has_message):
  match user_confirmed has_message:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

# --- Sidebar pinning & drag-and-drop reordering -----------------------------

def Laws.sidebar_repin_preserves_order():
  {==}

def Laws.sidebar_new_pin_goes_to_top():
  {==}

def Laws.sidebar_unpin_clears_pinned():
  {==}

def Laws.sidebar_unpin_unpinned_is_noop():
  {==}

def Laws.sidebar_reorder_rejects_out_of_scope(seen):
  {==}

def Laws.sidebar_reorder_rejects_duplicates(in_scope):
  match in_scope:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.sidebar_move_across_groups_resets_sort_order():
  {==}

def Laws.sidebar_move_same_group_keeps_sort_order():
  {==}

def Laws.sidebar_single_item_never_steps(dir):
  match dir:
    case Feat.StepUp{}:
      {==}
    case Feat.StepDown{}:
      {==}

def Laws.sidebar_project_drag_never_drops_in_pinned(same, proj):
  {==}

def Laws.sidebar_project_drag_never_drops_in_groups(same, proj):
  {==}

def Laws.sidebar_project_drag_never_drops_in_chats(same, proj):
  {==}

def Laws.sidebar_project_drag_reorders_projects(same, proj):
  {==}

def Laws.sidebar_group_drag_never_drops_in_pinned(same, proj):
  {==}

def Laws.sidebar_group_drag_never_drops_in_projects(same, proj):
  {==}

def Laws.sidebar_group_drag_never_drops_in_chats(same, proj):
  {==}

def Laws.sidebar_group_drag_reorders_groups(same, proj):
  {==}

def Laws.sidebar_pinned_group_drag_reorders_pinned(same, proj):
  {==}

def Laws.sidebar_pinned_group_drag_never_drops_in_projects(same, proj):
  {==}

def Laws.sidebar_pinned_group_drag_never_drops_in_groups(same, proj):
  {==}

def Laws.sidebar_pinned_group_drag_never_drops_in_chats(same, proj):
  {==}

def Laws.sidebar_pinned_conv_reorders_in_pinned(same, proj):
  {==}

def Laws.sidebar_conv_never_drops_in_pinned(same, proj):
  {==}

def Laws.sidebar_conv_same_project_reorders_without_confirm(proj):
  {==}

def Laws.sidebar_conv_same_group_reorders_without_confirm(proj):
  {==}

def Laws.sidebar_conv_same_chats_reorders_without_confirm(proj):
  {==}

def Laws.sidebar_conv_cross_project_always_confirms():
  {==}

def Laws.sidebar_pinned_conv_cross_project_always_confirms():
  {==}

def Laws.sidebar_conv_leaving_project_to_groups_confirms():
  {==}

def Laws.sidebar_conv_leaving_project_to_chats_confirms():
  {==}

def Laws.sidebar_pinned_conv_leaving_project_to_groups_confirms():
  {==}

def Laws.sidebar_pinned_conv_leaving_project_to_chats_confirms():
  {==}

def Laws.sidebar_pinned_conv_same_projects_ignores(proj):
  {==}

def Laws.sidebar_pinned_conv_same_groups_ignores(proj):
  {==}

def Laws.sidebar_pinned_conv_same_chats_ignores(proj):
  {==}

def Laws.sidebar_first_item_never_steps_up(has_next):
  match has_next:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.sidebar_last_item_never_steps_down(has_prev):
  match has_prev:
    case False{}:
      {==}
    case True{}:
      {==}

# --- App preview blank-screen prevention, clean snapshots & secret-name boundary ----

def Laws.preview_secret_withholds_dirs(strict, ext, safe_w, auth):
  match strict ext safe_w auth:
    case _ _ _ _:
      {==}

def Laws.preview_secret_withholds_strict_secrets(is_f, ext, safe_w, auth):
  match is_f ext safe_w auth:
    case False{} _ _ _:
      {==}
    case True{} _ _ _:
      {==}

def Laws.preview_secret_withholds_data_token_files(is_f, strict, safe_w, auth):
  match is_f strict safe_w auth:
    case False{} _ _ _:
      {==}
    case True{} True{} _ _:
      {==}
    case True{} False{} _ _:
      {==}

def Laws.preview_secret_withholds_unsafe_token_words(is_f, strict, ext, auth):
  match is_f strict ext auth:
    case False{} _ _ _:
      {==}
    case True{} True{} _ _:
      {==}
    case True{} False{} Sec.TokenExtStyle{} _:
      {==}
    case True{} False{} Sec.TokenExtFrontendCode{} _:
      {==}
    case True{} False{} Sec.TokenExtOther{} _:
      {==}

def Laws.preview_secret_withholds_auth_qualified_tokens(is_f, strict, ext, safe_w):
  match is_f strict ext safe_w:
    case False{} _ _ _:
      {==}
    case True{} True{} _ _:
      {==}
    case True{} False{} Sec.TokenExtStyle{} False{}:
      {==}
    case True{} False{} Sec.TokenExtStyle{} True{}:
      {==}
    case True{} False{} Sec.TokenExtFrontendCode{} False{}:
      {==}
    case True{} False{} Sec.TokenExtFrontendCode{} True{}:
      {==}
    case True{} False{} Sec.TokenExtOther{} _:
      {==}

def Laws.preview_secret_allows_safe_style_tokens():
  {==}

def Laws.preview_secret_allows_safe_frontend_code_tokens():
  {==}

def Laws.preview_dist_excluded_in_npm_build(has_b):
  {==}

def Laws.preview_dist_excluded_in_npm_server_with_build():
  {==}

def Laws.preview_dist_kept_in_npm_server_without_build():
  {==}

def Laws.preview_dist_kept_in_static(is_d, is_t, has_b):
  {==}

def Laws.preview_dist_kept_in_container(is_d, is_t, has_b):
  {==}

def Laws.preview_dist_kept_outside_target_folder(mode, is_d, has_b):
  match mode is_d has_b:
    case Sec.PVModeStatic{} _ _:
      {==}
    case Sec.PVModeBuild{} False{} _:
      {==}
    case Sec.PVModeBuild{} True{} _:
      {==}
    case Sec.PVModeServer{} False{} _:
      {==}
    case Sec.PVModeServer{} True{} _:
      {==}
    case Sec.PVModeContainer{} _ _:
      {==}

def Laws.preview_server_builds_when_build_script_exists():
  {==}

def Laws.preview_server_skips_build_without_build_script():
  {==}

def Laws.preview_build_mode_always_builds(has_b):
  {==}

def Laws.preview_static_mode_never_runs_npm_build(has_b):
  {==}

def Laws.preview_container_mode_never_runs_npm_build(has_b):
  {==}

def Laws.preview_error_page_never_wraps_ok_responses(nav, html, vis):
  {==}

def Laws.preview_error_page_never_wraps_api_requests(err, html, vis):
  match err:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.preview_error_page_wraps_empty_or_non_html_doc_errors(vis):
  {==}

def Laws.preview_error_page_wraps_blank_html_doc_errors():
  {==}

def Laws.preview_error_page_preserves_visible_html_doc_errors():
  {==}

# --- Default Relay tool group access & 2-step first-run onboarding ---

def Laws.relay_browser_defaults_to_all_members():
  {==}

def Laws.relay_opt_in_group_never_defaults_on(on_demand):
  match on_demand:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.relay_explicit_empty_always_disables(kind, on_demand):
  match kind:
    case Feat.RGDefaultEnabled{}:
      {==}
    case Feat.RGOptIn{}:
      {==}

def Laws.relay_on_demand_never_defaults_to_all(kind):
  match kind:
    case Feat.RGDefaultEnabled{}:
      {==}
    case Feat.RGOptIn{}:
      {==}

def Laws.relay_explicit_list_always_respected(kind, on_demand):
  match kind:
    case Feat.RGDefaultEnabled{}:
      {==}
    case Feat.RGOptIn{}:
      {==}

def Laws.default_relay_app_never_suppresses_kit_prompt(applied):
  match applied:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.applied_non_default_item_counts_as_user_applied():
  {==}

def Laws.unapplied_item_never_counts_as_user_applied(is_default):
  {==}

def Laws.first_run_steps_hidden_with_conversations(has_base):
  {==}

def Laws.first_run_steps_hidden_after_tour_base(has_conv):
  match has_conv:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.first_run_steps_shown_on_fresh_visit():
  {==}

def Laws.https_restore_requires_https(lp, ha, om, sf, ck, rl):
  {==}

def Laws.https_restore_refuses_loopback(https, ha, om, sf, ck, rl):
  match https:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.https_restore_requires_allowed_host(https, lp, om, sf, ck, rl):
  match https lp:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.https_restore_requires_exact_origin(https, lp, ha, sf, ck, rl):
  match https lp ha:
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} False{}:
      {==}
    case True{} False{} True{}:
      {==}

def Laws.https_restore_requires_same_origin_fetch_site(https, lp, ha, om, ck, rl):
  match https lp ha om:
    case False{} _ _ _:
      {==}
    case True{} True{} _ _:
      {==}
    case True{} False{} False{} _:
      {==}
    case True{} False{} True{} False{}:
      {==}
    case True{} False{} True{} True{}:
      {==}

def Laws.https_restore_requires_valid_host_cookie(https, lp, ha, om, sf, rl):
  match https lp ha om sf:
    case False{} _ _ _ _:
      {==}
    case True{} True{} _ _ _:
      {==}
    case True{} False{} False{} _ _:
      {==}
    case True{} False{} True{} False{} _:
      {==}
    case True{} False{} True{} True{} False{}:
      {==}
    case True{} False{} True{} True{} True{}:
      {==}

def Laws.https_restore_enforces_rate_limit(https, lp, ha, om, sf, ck):
  match https lp ha om sf ck:
    case False{} _ _ _ _ _:
      {==}
    case True{} True{} _ _ _ _:
      {==}
    case True{} False{} False{} _ _ _:
      {==}
    case True{} False{} True{} False{} _ _:
      {==}
    case True{} False{} True{} True{} False{} _:
      {==}
    case True{} False{} True{} True{} True{} False{}:
      {==}
    case True{} False{} True{} True{} True{} True{}:
      {==}

def Laws.https_restore_allows_when_all_guards_hold():
  {==}

def Laws.ts_persistent_plan_unknown_when_unreadable(pers, free):
  {==}

def Laws.ts_persistent_plan_shared_when_persistent(free):
  {==}

def Laws.ts_persistent_plan_upgrades_non_persistent_when_port_free():
  {==}

def Laws.ts_persistent_plan_reports_ports_taken_when_none_free():
  {==}

def Laws.ts_setup_requires_installed(run, pers, ha):
  {==}

def Laws.ts_setup_requires_running(inst, pers, ha):
  match inst:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.ts_setup_requires_persistent_serve(inst, run, ha):
  match inst run:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.ts_setup_requires_allowed_host(inst, run, pers):
  match inst run pers:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.ts_setup_ready_when_both_steps_complete():
  {==}

def Laws.cloud_provider_label_has_company_prefix():
  {==}

def Laws.open_provider_label_no_company_prefix():
  {==}

def Laws.custom_acp_label_no_company_prefix():
  {==}

def Laws.short_handle_never_has_company_prefix(kind):
  match kind:
    case Feat.ProviderCloud{}:
      {==}
    case Feat.ProviderOpen{}:
      {==}
    case Feat.ProviderCustomAcp{}:
      {==}

def Laws.ics_never_allows_remote_http(ui, h, rp):
  {==}

def Laws.ics_never_allows_userinfo(https, lb, h, rp):
  match https lb:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.ics_never_allows_hash(https, lb, ui, rp):
  match https lb ui:
    case True{} _ False{}:
      {==}
    case True{} _ True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case False{} False{} _:
      {==}

def Laws.ics_never_allows_relay_port(https, lb, ui, h):
  match https lb ui h:
    case True{} _ False{} False{}:
      {==}
    case True{} _ False{} True{}:
      {==}
    case True{} _ True{} _:
      {==}
    case False{} True{} False{} False{}:
      {==}
    case False{} True{} False{} True{}:
      {==}
    case False{} True{} True{} _:
      {==}
    case False{} False{} _ _:
      {==}

def Laws.ics_never_allows_writes(write_intent):
  {==}

def Laws.ics_edit_unchanged_keeps_secret(masked):
  match masked:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.ics_new_masked_url_rejected(unchanged):
  match unchanged:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.ics_changed_masked_url_rejected(was_ics):
  match was_ics:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.ics_secret_never_reused_for_caldav_discover(host_fits):
  {==}

def Laws.google_json_rejects_oversized(inst, cid, sec):
  {==}

def Laws.google_json_rejects_non_desktop(sz, cid, sec):
  match sz:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.google_json_requires_client_id(sz, inst, sec):
  match sz inst:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.google_json_requires_secret(sz, inst, cid):
  match sz inst cid:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.google_json_accepts_valid_desktop():
  {==}

def Laws.outlook_ps_read_session_never_sends(same_acct, same_tenant):
  {==}

def Laws.outlook_ps_send_requires_same_account(has_send, same_tenant):
  match has_send:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.outlook_ps_send_requires_same_tenant(has_send, same_acct):
  match has_send same_acct:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.outlook_ps_send_allowed_when_bound():
  {==}

def Laws.outlook_ps_outbox_requires_connected(pinned, same_acct, same_tenant):
  {==}

def Laws.outlook_ps_outbox_requires_pinned(conn, same_acct, same_tenant):
  match conn:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.outlook_ps_outbox_requires_same_account(conn, pinned, same_tenant):
  match conn pinned:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.outlook_ps_outbox_requires_same_tenant(conn, pinned, same_acct):
  match conn pinned same_acct:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.outlook_ps_outbox_allowed_when_matching():
  {==}

def Laws.hosted_codex_non_profile_never_promotes_available(verified):
  {==}

def Laws.hosted_codex_unverified_never_promotes_available(has_profile):
  match has_profile:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.hosted_codex_verified_profile_promotes_available():
  {==}

# --- Full-phase restart auto-resume proofs ---

def Laws.durable_phase_planning_resumes_below_limit(c, r, d):
  match r:
    case 0n:
      {==}
    case 1n+k:
      Laws.durable_phase_planning_resumes_below_limit(c, k, d)

def Laws.durable_phase_checks_resumes_below_limit(c, r, d):
  match r:
    case 0n:
      {==}
    case 1n+k:
      Laws.durable_phase_checks_resumes_below_limit(c, k, d)

def Laws.durable_phase_lead_review_resumes_below_limit(c, r, d):
  match r:
    case 0n:
      {==}
    case 1n+k:
      Laws.durable_phase_lead_review_resumes_below_limit(c, k, d)

def Laws.durable_phase_planning_hands_back_at_zero_limit(c, r):
  match r:
    case 0n:
      {==}
    case 1n+_:
      {==}

def Laws.durable_phase_checks_hands_back_at_zero_limit(c, r):
  match r:
    case 0n:
      {==}
    case 1n+_:
      {==}

def Laws.durable_phase_lead_review_hands_back_at_zero_limit(c, r):
  match r:
    case 0n:
      {==}
    case 1n+_:
      {==}

def Laws.durable_phase_resumes_respect_stop(p, tr, tl, c, r, lim):
  {==}

def Laws.durable_phase_resumes_respect_wait_user(p, st, tr, tl, c, r, lim):
  {==}

def Laws.durable_phase_resumes_bounded(p, lim, d):
  durable_steps_left(p, lim, 0n, d)

# --- Desktop default keep-awake & open-at-login (`desktop/src/prefs.ts`, `desktop/src/lifecycle.ts`) ---

def Laws.default_keep_awake_unset_is_true():
  {==}

def Laws.default_keep_awake_explicit_false_stays_false():
  {==}

def Laws.default_keep_awake_explicit_true_stays_true():
  {==}

def Laws.default_open_at_login_fresh_install_enables_and_persists():
  {==}

def Laws.default_open_at_login_initialized_never_reenables(currently_on, existing):
  {==}

def Laws.default_open_at_login_existing_install_never_forces_enable(initialized, currently_on):
  match initialized currently_on:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.default_open_at_login_already_on_never_rewrites_os(initialized, existing):
  match initialized existing:
    case True{} _:
      {==}
    case False{} _:
      {==}

def Laws.default_open_at_login_already_on_first_seen_persists_initialized(existing):
  {==}

def Laws.default_open_at_login_existing_install_first_seen_persists_initialized(currently_on):
  match currently_on:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.default_open_at_login_enable_failure_does_not_persist():
  {==}

def Laws.default_open_at_login_enable_success_persists():
  {==}

def Laws.default_open_at_login_noop_outcome_preserves_decision(persist, enable_ok):
  match persist enable_ok:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

# --- Opt-in local Chromium browser MCP & browser_back proofs ---

def Laws.local_chrome_cdp_requires_http(l, p, r, x):
  {==}

def Laws.local_chrome_cdp_requires_loopback(h, p, r, x):
  match h:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.local_chrome_cdp_requires_valid_port(h, l, r, x):
  match h l:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.local_chrome_cdp_forbids_relay_port(h, l, p, x):
  match h l p:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.local_chrome_cdp_forbids_creds_or_extra(h, l, p, r):
  match h l p r:
    case False{} _ _ _:
      {==}
    case True{} False{} _ _:
      {==}
    case True{} True{} False{} _:
      {==}
    case True{} True{} True{} True{}:
      {==}
    case True{} True{} True{} False{}:
      {==}

def Laws.local_chrome_cdp_valid_allowed():
  {==}

def Laws.local_chrome_default_off(b, u, d, n, c, s, f, m):
  {==}

def Laws.local_chrome_requires_browser_access(e, u, d, n, c, s, f, m):
  match e:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.local_chrome_never_unattended(e, b, d, n, c, s, f, m):
  match e b:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.local_chrome_requires_desktop(e, b, u, n, c, s, f, m):
  match e b u:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}

def Laws.local_chrome_requires_npx(e, b, u, d, c, s, f, m):
  match e b u d:
    case False{} _ _ _:
      {==}
    case True{} False{} _ _:
      {==}
    case True{} True{} True{} _:
      {==}
    case True{} True{} False{} False{}:
      {==}
    case True{} True{} False{} True{}:
      {==}

def Laws.local_chrome_requires_stdio_mcp(e, b, u, d, n, s, f, m):
  match e b u d n:
    case False{} _ _ _ _:
      {==}
    case True{} False{} _ _ _:
      {==}
    case True{} True{} True{} _ _:
      {==}
    case True{} True{} False{} False{} _:
      {==}
    case True{} True{} False{} True{} False{}:
      {==}
    case True{} True{} False{} True{} True{}:
      {==}

def Laws.local_chrome_sandboxed_requires_full_access(e, b, u, d, n, c, m):
  match e b u d n c:
    case False{} _ _ _ _ _:
      {==}
    case True{} False{} _ _ _ _:
      {==}
    case True{} True{} True{} _ _ _:
      {==}
    case True{} True{} False{} False{} _ _:
      {==}
    case True{} True{} False{} True{} False{} _:
      {==}
    case True{} True{} False{} True{} True{} False{}:
      {==}
    case True{} True{} False{} True{} True{} True{}:
      {==}

def Laws.local_chrome_requires_valid_mode_config(e, b, u, d, n, c, s, f):
  match e b u d n c s f:
    case False{} _ _ _ _ _ _ _:
      {==}
    case True{} False{} _ _ _ _ _ _:
      {==}
    case True{} True{} True{} _ _ _ _ _:
      {==}
    case True{} True{} False{} False{} _ _ _ _:
      {==}
    case True{} True{} False{} True{} False{} _ _ _:
      {==}
    case True{} True{} False{} True{} True{} False{} _ _:
      {==}
    case True{} True{} False{} True{} True{} True{} False{} _:
      {==}
    case True{} True{} False{} True{} True{} True{} True{} False{}:
      {==}
    case True{} True{} False{} True{} True{} True{} True{} True{}:
      {==}

def Laws.local_chrome_allowed_unsandboxed_interactive(f):
  match f:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.local_chrome_allowed_sandboxed_full_access():
  {==}

def Laws.browser_back_without_prev_refuses(b, a):
  {==}

def Laws.browser_back_blocked_or_moved_refuses(a):
  {==}

def Laws.browser_back_ask_never_uses_bfcache_history():
  {==}

def Laws.browser_back_allowed_uses_history():
  {==}

# --- Built web app resolution & WSL2 server bundle integrity ----------------

def Laws.web_app_valid_env_always_wins(bundled):
  match bundled:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.web_app_bundled_recovers_missing_env(env_idx):
  match env_idx:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.web_app_bundled_recovers_broken_env():
  {==}

def Laws.web_app_bundled_always_found(has_env, env_idx, cwd_idx):
  match has_env env_idx cwd_idx:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}

def Laws.web_app_unbundled_missing_env_preserves_env():
  {==}

def Laws.web_app_unbundled_no_env_uses_cwd(env_idx):
  match env_idx:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.wsl_copy_never_reuses_without_web_index(complete, server_mjs, src_valid):
  match complete server_mjs src_valid:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}

def Laws.wsl_copy_never_reuses_without_server_mjs(complete, web_idx, src_valid):
  match complete web_idx src_valid:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}

def Laws.wsl_copy_never_reuses_without_complete(server_mjs, web_idx, src_valid):
  match server_mjs web_idx src_valid:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}

def Laws.wsl_copy_reuses_only_complete_valid(src_valid):
  match src_valid:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.wsl_copy_heals_missing_web_from_valid_src(complete, server_mjs):
  match complete server_mjs:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.wsl_copy_fails_on_incomplete_src_when_missing_web(complete, server_mjs):
  match complete server_mjs:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.tool_request_never_unattended(a, u, f, p):
  {==}

def Laws.tool_request_not_when_attached(n, u, f, p):
  match n:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.tool_request_not_when_unavailable(n, a, f, p):
  match n a:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.tool_request_forbids_permission_escalation(n, a, u, p):
  match n a u:
    case True{} _ _:
      {==}
    case False{} True{} _:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}

def Laws.tool_request_dedupes_pending(n, a, u, f):
  match n a u f:
    case True{} _ _ _:
      {==}
    case False{} True{} _ _:
      {==}
    case False{} False{} True{} _:
      {==}
    case False{} False{} False{} True{}:
      {==}
    case False{} False{} False{} False{}:
      {==}

def Laws.tool_request_allowed_when_eligible():
  {==}

def Laws.tool_request_apply_never_unattended(c, s, l, d):
  {==}

def Laws.tool_request_apply_requires_user_confirmation(n, s, l, d):
  match n:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.tool_request_apply_never_enables_needs_setup(l, d):
  {==}

def Laws.tool_request_apply_idempotent_when_attached(l, d):
  {==}

def Laws.tool_request_apply_refuses_missing(l, d):
  {==}

def Laws.tool_request_apply_refuses_unavailable(l, d):
  {==}

def Laws.tool_request_apply_refuses_needs_full_access(l, d):
  {==}

def Laws.tool_request_apply_local_browser_requires_desktop_ready():
  {==}

def Laws.tool_request_apply_enables_non_local_browser_when_ready(d):
  {==}

def Laws.tool_request_apply_enables_local_browser_when_desktop_ready():
  {==}

# --- Desktop app update rollback ---

def Laws.desktop_rollback_requires_packaged(hr, mr, sp, km, p, lb, dw, vt):
  match hr:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.desktop_rollback_rejects_stale_version(hr, pk, sp, km, p, lb, dw, vt):
  match hr pk:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.desktop_rollback_rejects_same_version(hr, pk, mr, km, p, lb, dw, vt):
  match hr pk mr:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.desktop_rollback_mac_requires_local_backup(dw, vt):
  {==}

def Laws.desktop_rollback_mac_requires_writable_dir(lb, vt):
  match lb:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.desktop_rollback_linux_requires_local_backup(dw, vt):
  {==}

def Laws.desktop_rollback_linux_requires_writable_dir(lb, vt):
  match lb:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.desktop_rollback_rejects_platform_kind_mismatch(p, lb, dw, vt):
  {==}

def Laws.desktop_rollback_rejects_unsupported_platform(lb, dw, vt):
  {==}

def Laws.desktop_rollback_win_prefers_offline_cache(dw, vt):
  {==}

def Laws.desktop_rollback_win_allows_online_tag_fallback(dw):
  {==}

def Laws.desktop_rollback_win_rejects_without_cache_or_tag(dw):
  {==}

def Laws.desktop_crash_rollback_never_on_port_in_use(hr, pv, ap):
  match hr pv ap:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}

def Laws.desktop_crash_rollback_never_after_verified(hr, ap, e):
  match hr:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.desktop_crash_rollback_prompts_at_most_once(hr, pv, e):
  match hr pv:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.desktop_crash_rollback_offers_on_first_exit():
  {==}

def Laws.desktop_crash_rollback_offers_on_first_timeout():
  {==}

def Laws.desktop_rollback_api_refuses_when_under_way(hp, ho):
  {==}

def Laws.desktop_rollback_api_refuses_without_parent(ho):
  {==}

def Laws.desktop_rollback_api_refuses_without_offer(hp):
  match hp:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.desktop_rollback_api_asks_when_ready():
  {==}

def Laws.desktop_update_dialog_skips_rolled_back_version(ha, aw, hp, md, mc):
  match ha aw hp md mc:
    case False{} _ _ _ _:
      {==}
    case True{} False{} _ _ _:
      {==}
    case True{} True{} True{} _ _:
      {==}
    case True{} True{} False{} True{} _:
      {==}
    case True{} True{} False{} False{} True{}:
      {==}
    case True{} True{} False{} False{} False{}:
      {==}

def Laws.desktop_update_dialog_offers_newer_fix_release():
  {==}

def Laws.desktop_rollback_schema_unchanged_preserves_live_db(hl, hs):
  match hl hs:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.desktop_rollback_schema_advanced_requires_live_known(gt):
  {==}

def Laws.desktop_rollback_schema_advanced_requires_snapshot_known(gt):
  {==}

# --- Open-source coding agent dry-run connection tests ---

def Laws.open_dry_run_refuses_non_open_provider(impl, busy):
  {==}

def Laws.open_dry_run_refuses_unimplemented(busy):
  {==}

def Laws.open_dry_run_single_flight_busy():
  {==}

def Laws.open_dry_run_admits_ready_idle_open_provider():
  {==}

def Laws.open_dry_run_policy_always_least_privilege():
  {==}

def Laws.open_dry_run_missing_model_never_ok(b, s, c, t, k, r):
  {==}

def Laws.open_dry_run_missing_backend_never_ok(s, c, t, k, r):
  {==}

def Laws.open_dry_run_sandbox_refusal_never_ok(c, t, k, r):
  {==}

def Laws.open_dry_run_cancelled_never_ok(t, k, r):
  {==}

def Laws.open_dry_run_timeout_never_ok(k, r):
  {==}

def Laws.open_dry_run_cli_error_never_ok(r):
  {==}

def Laws.open_dry_run_empty_reply_never_ok():
  {==}

def Laws.open_dry_run_ok_only_when_all_pass():
  {==}

def Laws.open_dry_run_button_requires_installed(o, b, r):
  {==}

def Laws.open_dry_run_button_refuses_too_old(i, b, r):
  match i:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.open_dry_run_button_requires_backend(i, o, r):
  match i o:
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}
    case False{} _:
      {==}

def Laws.open_dry_run_button_disabled_while_running(i, o, b):
  match i o b:
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case True{} True{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.open_dry_run_button_enabled_when_ready():
  {==}

# --- WSL2 -> Windows loopback bridge admission & fallback gates ---

def Laws.wsl_bridge_refuses_invalid_port(s, f):
  {==}

def Laws.wsl_bridge_refuses_windows_system_port(v, f):
  match v:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.wsl_bridge_refuses_forbidden_loop_port(v, s):
  match v s:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.wsl_bridge_allows_valid_non_forbidden_port():
  {==}

def Laws.wsl_bridge_fallback_requires_loopback(r, c, u):
  {==}

def Laws.wsl_bridge_fallback_refuses_relay_port(l, c, u):
  match l:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.wsl_bridge_fallback_requires_connected_bridge(l, r, u):
  match l r:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.wsl_bridge_fallback_requires_unreachable_error(l, r, c):
  match l r c:
    case True{} True{} _:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case False{} _ _:
      {==}

def Laws.wsl_bridge_fallback_allows_local_refused_when_connected():
  {==}

def Laws.policy_handoff_never_unattended(d, s, c, a):
  {==}

def Laws.policy_handoff_never_in_discovery(u, s, c, a):
  match u:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.policy_handoff_never_for_sub_model(u, d, c, a):
  match u d:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.policy_handoff_requires_candidates(u, d, s, a):
  match u d s:
    case True{} _ _:
      {==}
    case False{} True{} _:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} False{} False{}:
      {==}

def Laws.policy_handoff_dedupes_per_message(u, d, s, c):
  match u d s c:
    case True{} _ _ _:
      {==}
    case False{} True{} _ _:
      {==}
    case False{} False{} True{} _:
      {==}
    case False{} False{} False{} False{}:
      {==}
    case False{} False{} False{} True{}:
      {==}

def Laws.policy_handoff_allowed_when_eligible():
  {==}

def Laws.policy_handoff_apply_requires_user_confirmation(idle, pending, dismiss, opt, existing, ready, paused):
  {==}

def Laws.policy_handoff_apply_requires_pending(confirmed, idle, dismiss, opt, existing, ready, paused):
  match confirmed idle:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.policy_handoff_apply_dismisses_when_pending(idle, opt, existing, ready, paused):
  match idle:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.policy_handoff_apply_requires_idle_to_switch(opt, existing, ready, paused):
  {==}

def Laws.policy_handoff_apply_requires_valid_option(existing, ready, paused):
  {==}

def Laws.policy_handoff_apply_requires_ready_target(existing, paused):
  match existing:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.policy_handoff_apply_refuses_paused_target(existing):
  match existing:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.policy_handoff_apply_switches_existing_member():
  {==}

def Laws.policy_handoff_apply_adds_and_switches_provider():
  {==}

# --- External Bots (Remote MCP, OAuth 2.1, Outbound Webhooks) ---

def Laws.admission_external_bot_never_bypasses_limit():
  {==}

def Laws.external_bot_disabled_denies_request(tv, tr, te, so):
  {==}

def Laws.external_bot_revoked_token_denied(en, tv, te, so):
  match en tv:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.external_bot_expired_token_denied(en, tv, tr, so):
  match en tv tr:
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}
    case True{} False{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.external_bot_missing_scope_denied(en, tv, tr, te):
  match en tv tr te:
    case True{} True{} False{} False{}:
      {==}
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} True{} _:
      {==}
    case True{} False{} _ _:
      {==}
    case False{} _ _ _:
      {==}

def Laws.external_bot_forbidden_tool_always_denied(sc):
  match sc:
    case ExtBots.ScopeRead{}:
      {==}
    case ExtBots.ScopeWrite{}:
      {==}

def Laws.external_bot_read_scope_denies_write_tool():
  {==}

def Laws.external_bot_clamp_respects_cap(req, cap):
  match req cap:
    case ExtBots.PermReadOnly{} ExtBots.CapReadOnly{}:
      {==}
    case ExtBots.PermReadOnly{} ExtBots.CapEdit{}:
      {==}
    case ExtBots.PermReadOnly{} ExtBots.CapAuto{}:
      {==}
    case ExtBots.PermReadOnly{} ExtBots.CapFull{}:
      {==}
    case ExtBots.PermEdit{} ExtBots.CapReadOnly{}:
      {==}
    case ExtBots.PermEdit{} ExtBots.CapEdit{}:
      {==}
    case ExtBots.PermEdit{} ExtBots.CapAuto{}:
      {==}
    case ExtBots.PermEdit{} ExtBots.CapFull{}:
      {==}
    case ExtBots.PermAuto{} ExtBots.CapReadOnly{}:
      {==}
    case ExtBots.PermAuto{} ExtBots.CapEdit{}:
      {==}
    case ExtBots.PermAuto{} ExtBots.CapAuto{}:
      {==}
    case ExtBots.PermAuto{} ExtBots.CapFull{}:
      {==}
    case ExtBots.PermFullAccess{} ExtBots.CapReadOnly{}:
      {==}
    case ExtBots.PermFullAccess{} ExtBots.CapEdit{}:
      {==}
    case ExtBots.PermFullAccess{} ExtBots.CapAuto{}:
      {==}
    case ExtBots.PermFullAccess{} ExtBots.CapFull{}:
      {==}

def Laws.external_bot_non_full_cap_never_full_access(req):
  match req:
    case ExtBots.PermReadOnly{}:
      {==}
    case ExtBots.PermEdit{}:
      {==}
    case ExtBots.PermAuto{}:
      {==}
    case ExtBots.PermFullAccess{}:
      {==}

def Laws.external_bot_edit_cap_never_full_access(req):
  match req:
    case ExtBots.PermReadOnly{}:
      {==}
    case ExtBots.PermEdit{}:
      {==}
    case ExtBots.PermAuto{}:
      {==}
    case ExtBots.PermFullAccess{}:
      {==}

def Laws.external_bot_readonly_cap_forces_readonly(req):
  match req:
    case ExtBots.PermReadOnly{}:
      {==}
    case ExtBots.PermEdit{}:
      {==}
    case ExtBots.PermAuto{}:
      {==}
    case ExtBots.PermFullAccess{}:
      {==}

def Laws.external_bot_run_disabled_refused(bul, ga):
  {==}

def Laws.external_bot_run_over_bot_limit_not_admitted(en, ga):
  match en:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.external_bot_run_over_global_limit_not_admitted(en, bul):
  match en bul:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.external_bot_oauth_disabled_denied(cr, cv, cu, ce, pk, rd):
  {==}

def Laws.external_bot_oauth_used_code_denied(en, cr, cv, ce, pk, rd):
  match en cr cv:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.external_bot_oauth_expired_code_denied(en, cr, cv, cu, pk, rd):
  match en cr cv cu:
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} True{}:
      {==}
    case True{} True{} False{} _:
      {==}
    case True{} False{} _ _:
      {==}
    case False{} _ _ _:
      {==}

def Laws.external_bot_oauth_bad_pkce_denied(en, cr, cv, cu, ce, rd):
  match en cr cv cu ce:
    case True{} True{} True{} False{} False{}:
      {==}
    case True{} True{} True{} False{} True{}:
      {==}
    case True{} True{} True{} True{} _:
      {==}
    case True{} True{} False{} _ _:
      {==}
    case True{} False{} _ _ _:
      {==}
    case False{} _ _ _ _:
      {==}

def Laws.external_bot_oauth_bad_redirect_denied(en, cr, cv, cu, ce, pk):
  match en cr cv cu ce pk:
    case True{} True{} True{} False{} False{} True{}:
      {==}
    case True{} True{} True{} False{} False{} False{}:
      {==}
    case True{} True{} True{} False{} True{} _:
      {==}
    case True{} True{} True{} True{} _ _:
      {==}
    case True{} True{} False{} _ _ _:
      {==}
    case True{} False{} _ _ _ _:
      {==}
    case False{} _ _ _ _ _:
      {==}

def Laws.external_bot_webhook_non_https_denied(en, cfg, ho, ip, hc, ur, bf, qa):
  match en cfg:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.external_bot_webhook_private_ip_denied(en, cfg, ih, ho, hc, ur, bf, qa):
  match en cfg ih ho:
    case True{} True{} True{} True{}:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} False{} _:
      {==}
    case True{} False{} _ _:
      {==}
    case False{} _ _ _:
      {==}

def Laws.external_bot_webhook_url_creds_denied(en, cfg, ih, ho, ip, ur, bf, qa):
  match en cfg ih ho ip:
    case True{} True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} True{} True{}:
      {==}
    case True{} True{} True{} False{} _:
      {==}
    case True{} True{} False{} _ _:
      {==}
    case True{} False{} _ _ _:
      {==}
    case False{} _ _ _ _:
      {==}

def Laws.external_bot_webhook_quiet_suppresses_non_urgent(en, cfg, ih, ho, ip, hc):
  match en cfg ih ho ip hc:
    case True{} True{} True{} True{} False{} False{}:
      {==}
    case True{} True{} True{} True{} False{} True{}:
      {==}
    case True{} True{} True{} True{} True{} _:
      {==}
    case True{} True{} True{} False{} _ _:
      {==}
    case True{} True{} False{} _ _ _:
      {==}
    case True{} False{} _ _ _ _:
      {==}
    case False{} _ _ _ _ _:
      {==}

def Laws.external_bot_never_writes_human_chat(sc):
  match sc:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.external_bot_never_stops_human_chat(sc):
  match sc:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.external_bot_never_writes_other_bot_chat(bo):
  match bo:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.external_bot_never_stops_other_bot_chat(bo):
  match bo:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.external_bot_send_full_refused_under_auto_cap():
  {==}

def Laws.external_bot_send_full_refused_under_edit_cap():
  {==}

def Laws.external_bot_send_full_refused_under_readonly_cap():
  {==}

def Laws.external_bot_send_edit_refused_under_readonly_cap():
  {==}

def Laws.external_bot_send_auto_refused_under_edit_cap():
  {==}

def Laws.external_bot_send_auto_refused_under_readonly_cap():
  {==}

def Laws.external_bot_send_readonly_always_allowed(cap):
  match cap:
    case ExtBots.CapReadOnly{}:
      {==}
    case ExtBots.CapEdit{}:
      {==}
    case ExtBots.CapAuto{}:
      {==}
    case ExtBots.CapFull{}:
      {==}

def Laws.external_bot_disabled_returns_404_before_host(ha):
  match ha:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.external_bot_project_read_scope_never_adds_task(bo, sc):
  match bo sc:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.external_bot_project_read_scope_never_adds_card(bo, sc):
  match bo sc:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.external_bot_project_plan_requires_same_bot_owner(sc, sp):
  match sc sp:
    case True{} ExtBots.ScopeRead{}:
      {==}
    case True{} ExtBots.ScopeWrite{}:
      {==}
    case False{} ExtBots.ScopeRead{}:
      {==}
    case False{} ExtBots.ScopeWrite{}:
      {==}

def Laws.external_bot_project_plan_denied_other_bot(bo, sp):
  match bo sp:
    case True{} ExtBots.ScopeRead{}:
      {==}
    case True{} ExtBots.ScopeWrite{}:
      {==}
    case False{} ExtBots.ScopeRead{}:
      {==}
    case False{} ExtBots.ScopeWrite{}:
      {==}

def Laws.external_bot_project_post_msg_requires_same_bot_owner(sc, sp):
  match sc sp:
    case True{} ExtBots.ScopeRead{}:
      {==}
    case True{} ExtBots.ScopeWrite{}:
      {==}
    case False{} ExtBots.ScopeRead{}:
      {==}
    case False{} ExtBots.ScopeWrite{}:
      {==}

def Laws.external_bot_project_share_work_always_denied(bo, sc, sp):
  match bo sc sp:
    case True{} True{} ExtBots.ScopeRead{}:
      {==}
    case True{} True{} ExtBots.ScopeWrite{}:
      {==}
    case True{} False{} ExtBots.ScopeRead{}:
      {==}
    case True{} False{} ExtBots.ScopeWrite{}:
      {==}
    case False{} True{} ExtBots.ScopeRead{}:
      {==}
    case False{} True{} ExtBots.ScopeWrite{}:
      {==}
    case False{} False{} ExtBots.ScopeRead{}:
      {==}
    case False{} False{} ExtBots.ScopeWrite{}:
      {==}

def Laws.external_bot_project_edit_goal_always_denied(bo, sc, sp):
  match bo sc sp:
    case True{} True{} ExtBots.ScopeRead{}:
      {==}
    case True{} True{} ExtBots.ScopeWrite{}:
      {==}
    case True{} False{} ExtBots.ScopeRead{}:
      {==}
    case True{} False{} ExtBots.ScopeWrite{}:
      {==}
    case False{} True{} ExtBots.ScopeRead{}:
      {==}
    case False{} True{} ExtBots.ScopeWrite{}:
      {==}
    case False{} False{} ExtBots.ScopeRead{}:
      {==}
    case False{} False{} ExtBots.ScopeWrite{}:
      {==}

def Laws.external_bot_project_perm_respects_cap_and_project(req, cap, pp):
  match req cap pp:
    case _ ExtBots.CapReadOnly{} ExtBots.PermReadOnly{}:
      {==}
    case _ ExtBots.CapReadOnly{} ExtBots.PermEdit{}:
      {==}
    case _ ExtBots.CapReadOnly{} ExtBots.PermAuto{}:
      {==}
    case _ ExtBots.CapReadOnly{} ExtBots.PermFullAccess{}:
      {==}
    case _ ExtBots.CapEdit{} ExtBots.PermReadOnly{}:
      {==}
    case _ ExtBots.CapAuto{} ExtBots.PermReadOnly{}:
      {==}
    case _ ExtBots.CapFull{} ExtBots.PermReadOnly{}:
      {==}
    case ExtBots.PermReadOnly{} ExtBots.CapEdit{} ExtBots.PermEdit{}:
      {==}
    case ExtBots.PermReadOnly{} ExtBots.CapEdit{} ExtBots.PermAuto{}:
      {==}
    case ExtBots.PermReadOnly{} ExtBots.CapEdit{} ExtBots.PermFullAccess{}:
      {==}
    case ExtBots.PermReadOnly{} ExtBots.CapAuto{} ExtBots.PermEdit{}:
      {==}
    case ExtBots.PermReadOnly{} ExtBots.CapAuto{} ExtBots.PermAuto{}:
      {==}
    case ExtBots.PermReadOnly{} ExtBots.CapAuto{} ExtBots.PermFullAccess{}:
      {==}
    case ExtBots.PermReadOnly{} ExtBots.CapFull{} ExtBots.PermEdit{}:
      {==}
    case ExtBots.PermReadOnly{} ExtBots.CapFull{} ExtBots.PermAuto{}:
      {==}
    case ExtBots.PermReadOnly{} ExtBots.CapFull{} ExtBots.PermFullAccess{}:
      {==}
    case ExtBots.PermEdit{} ExtBots.CapEdit{} ExtBots.PermEdit{}:
      {==}
    case ExtBots.PermEdit{} ExtBots.CapEdit{} ExtBots.PermAuto{}:
      {==}
    case ExtBots.PermEdit{} ExtBots.CapEdit{} ExtBots.PermFullAccess{}:
      {==}
    case ExtBots.PermEdit{} ExtBots.CapAuto{} ExtBots.PermEdit{}:
      {==}
    case ExtBots.PermEdit{} ExtBots.CapAuto{} ExtBots.PermAuto{}:
      {==}
    case ExtBots.PermEdit{} ExtBots.CapAuto{} ExtBots.PermFullAccess{}:
      {==}
    case ExtBots.PermEdit{} ExtBots.CapFull{} ExtBots.PermEdit{}:
      {==}
    case ExtBots.PermEdit{} ExtBots.CapFull{} ExtBots.PermAuto{}:
      {==}
    case ExtBots.PermEdit{} ExtBots.CapFull{} ExtBots.PermFullAccess{}:
      {==}
    case ExtBots.PermAuto{} ExtBots.CapEdit{} ExtBots.PermEdit{}:
      {==}
    case ExtBots.PermAuto{} ExtBots.CapEdit{} ExtBots.PermAuto{}:
      {==}
    case ExtBots.PermAuto{} ExtBots.CapEdit{} ExtBots.PermFullAccess{}:
      {==}
    case ExtBots.PermAuto{} ExtBots.CapAuto{} ExtBots.PermEdit{}:
      {==}
    case ExtBots.PermAuto{} ExtBots.CapAuto{} ExtBots.PermAuto{}:
      {==}
    case ExtBots.PermAuto{} ExtBots.CapAuto{} ExtBots.PermFullAccess{}:
      {==}
    case ExtBots.PermAuto{} ExtBots.CapFull{} ExtBots.PermEdit{}:
      {==}
    case ExtBots.PermAuto{} ExtBots.CapFull{} ExtBots.PermAuto{}:
      {==}
    case ExtBots.PermAuto{} ExtBots.CapFull{} ExtBots.PermFullAccess{}:
      {==}
    case ExtBots.PermFullAccess{} ExtBots.CapEdit{} ExtBots.PermEdit{}:
      {==}
    case ExtBots.PermFullAccess{} ExtBots.CapEdit{} ExtBots.PermAuto{}:
      {==}
    case ExtBots.PermFullAccess{} ExtBots.CapEdit{} ExtBots.PermFullAccess{}:
      {==}
    case ExtBots.PermFullAccess{} ExtBots.CapAuto{} ExtBots.PermEdit{}:
      {==}
    case ExtBots.PermFullAccess{} ExtBots.CapAuto{} ExtBots.PermAuto{}:
      {==}
    case ExtBots.PermFullAccess{} ExtBots.CapAuto{} ExtBots.PermFullAccess{}:
      {==}
    case ExtBots.PermFullAccess{} ExtBots.CapFull{} ExtBots.PermEdit{}:
      {==}
    case ExtBots.PermFullAccess{} ExtBots.CapFull{} ExtBots.PermAuto{}:
      {==}
    case ExtBots.PermFullAccess{} ExtBots.CapFull{} ExtBots.PermFullAccess{}:
      {==}

def Laws.external_bot_project_readonly_clamps_to_readonly(req, cap):
  match req cap:
    case ExtBots.PermReadOnly{} ExtBots.CapReadOnly{}:
      {==}
    case ExtBots.PermReadOnly{} ExtBots.CapEdit{}:
      {==}
    case ExtBots.PermReadOnly{} ExtBots.CapAuto{}:
      {==}
    case ExtBots.PermReadOnly{} ExtBots.CapFull{}:
      {==}
    case ExtBots.PermEdit{} ExtBots.CapReadOnly{}:
      {==}
    case ExtBots.PermEdit{} ExtBots.CapEdit{}:
      {==}
    case ExtBots.PermEdit{} ExtBots.CapAuto{}:
      {==}
    case ExtBots.PermEdit{} ExtBots.CapFull{}:
      {==}
    case ExtBots.PermAuto{} ExtBots.CapReadOnly{}:
      {==}
    case ExtBots.PermAuto{} ExtBots.CapEdit{}:
      {==}
    case ExtBots.PermAuto{} ExtBots.CapAuto{}:
      {==}
    case ExtBots.PermAuto{} ExtBots.CapFull{}:
      {==}
    case ExtBots.PermFullAccess{} ExtBots.CapReadOnly{}:
      {==}
    case ExtBots.PermFullAccess{} ExtBots.CapEdit{}:
      {==}
    case ExtBots.PermFullAccess{} ExtBots.CapAuto{}:
      {==}
    case ExtBots.PermFullAccess{} ExtBots.CapFull{}:
      {==}

def Laws.external_bot_mcp_app_unknown_uri_denied(en, tv, tr, te):
  match en tv tr te:
    case True{} True{} False{} False{}:
      {==}
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} True{} _:
      {==}
    case True{} False{} _ _:
      {==}
    case False{} _ _ _:
      {==}

def Laws.external_bot_mcp_app_disabled_denied(tv, tr, te, ku):
  {==}

def Laws.external_bot_needs_user_webhook_dedupes_active_wait():
  {==}

def Laws.external_bot_run_end_suppresses_planner_handoff(wa, an):
  {==}

def Laws.external_bot_run_end_dedupes_already_notified_wait(hc, ab):
  match hc ab:
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.shared_ingress_always_denies_other_paths(m, en, ch, lim):
  match m:
    case ExtBots.IngressMethodGet{}:
      {==}
    case ExtBots.IngressMethodPost{}:
      {==}
    case ExtBots.IngressMethodOther{}:
      {==}

def Laws.shared_ingress_denies_ext_bots_when_disabled_get(m, ch, lim):
  match m:
    case ExtBots.IngressMethodGet{}:
      {==}
    case ExtBots.IngressMethodPost{}:
      {==}
    case ExtBots.IngressMethodOther{}:
      {==}

def Laws.shared_ingress_denies_ext_bots_when_disabled_post(m, ch, lim):
  match m:
    case ExtBots.IngressMethodGet{}:
      {==}
    case ExtBots.IngressMethodPost{}:
      {==}
    case ExtBots.IngressMethodOther{}:
      {==}

def Laws.shared_ingress_channel_unaffected_by_ext_bots(en, lim):
  {==}

def Laws.shared_ingress_ext_bot_post_requires_body_limit(en, ch):
  match en:
    case True{}:
      {==}
    case False{}:
      {==}



# --- Labs Proactive assistant proofs ----------------------------------------

def Laws.proactive_off_never_captures(tr, p, i, m, w, ok, ex):
  {==}

def Laws.proactive_excluded_window_never_captures(md, tr, p, i, m, w, ok):
  match md tr ok:
    case Proact.ModeOff{} _ _:
      {==}
    case Proact.ModeAmbient{} Proact.TrigAmbient{} False{}:
      {==}
    case Proact.ModeAmbient{} Proact.TrigAmbient{} True{}:
      {==}
    case Proact.ModeAmbient{} Proact.TrigHotkey{} False{}:
      {==}
    case Proact.ModeAmbient{} Proact.TrigHotkey{} True{}:
      {==}

def Laws.proactive_no_permission_never_captures(md, tr, p, i, m, w, ex):
  match md tr:
    case Proact.ModeOff{} _:
      {==}
    case Proact.ModeAmbient{} Proact.TrigAmbient{}:
      {==}
    case Proact.ModeAmbient{} Proact.TrigHotkey{}:
      {==}

def Laws.proactive_ambient_paused_or_meeting_or_wayland_never_captures(i, m, w, ok, ex):
  match ok ex:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.proactive_ambient_idle_or_asleep_never_captures(p, m, w, ok, ex):
  match p ok ex:
    case _ False{} _:
      {==}
    case _ True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case False{} True{} False{}:
      {==}

def Laws.proactive_ambient_meeting_never_captures(p, i, w, ok, ex):
  match p i ok ex:
    case _ _ False{} _:
      {==}
    case _ _ True{} True{}:
      {==}
    case True{} _ True{} False{}:
      {==}
    case False{} True{} True{} False{}:
      {==}
    case False{} False{} True{} False{}:
      {==}

def Laws.proactive_ambient_wayland_never_captures(p, i, m, ok, ex):
  match p i m ok ex:
    case _ _ _ False{} _:
      {==}
    case _ _ _ True{} True{}:
      {==}
    case True{} _ _ True{} False{}:
      {==}
    case False{} True{} _ True{} False{}:
      {==}
    case False{} False{} True{} True{} False{}:
      {==}
    case False{} False{} False{} True{} False{}:
      {==}

def Laws.proactive_cloud_refused_without_consent():
  {==}

def Laws.proactive_local_vision_always_allowed(c):
  {==}

def Laws.proactive_observer_is_always_toolless(md, tr):
  match md tr:
    case Proact.ModeOff{} Proact.TrigAmbient{}:
      {==}
    case Proact.ModeOff{} Proact.TrigHotkey{}:
      {==}
    case Proact.ModeAmbient{} Proact.TrigAmbient{}:
      {==}
    case Proact.ModeAmbient{} Proact.TrigHotkey{}:
      {==}

def Laws.proactive_inbox_delivery_never_pushes(cd, fb, gr, fs, mt, rf):
  {==}

def Laws.proactive_push_respects_cooldown_and_feedback(del, fb, gr, fs, mt, rf):
  match del:
    case Proact.DelInbox{}:
      {==}
    case Proact.DelNudge{}:
      {==}
    case Proact.DelToast{}:
      {==}

def Laws.proactive_push_respects_support_feedback(del, cd, gr, fs, mt, rf):
  match del cd:
    case Proact.DelInbox{} _:
      {==}
    case Proact.DelNudge{} True{}:
      {==}
    case Proact.DelNudge{} False{}:
      {==}
    case Proact.DelToast{} True{}:
      {==}
    case Proact.DelToast{} False{}:
      {==}

def Laws.proactive_push_blocked_in_meeting_or_fullscreen(del, cd, fb, gr, fs, rf):
  match del cd fb gr fs:
    case Proact.DelInbox{} _ _ _ _:
      {==}
    case Proact.DelNudge{} True{} _ _ _:
      {==}
    case Proact.DelNudge{} False{} True{} _ _:
      {==}
    case Proact.DelNudge{} False{} False{} True{} _:
      {==}
    case Proact.DelNudge{} False{} False{} False{} True{}:
      {==}
    case Proact.DelNudge{} False{} False{} False{} False{}:
      {==}
    case Proact.DelToast{} True{} _ _ _:
      {==}
    case Proact.DelToast{} False{} True{} _ _:
      {==}
    case Proact.DelToast{} False{} False{} True{} _:
      {==}
    case Proact.DelToast{} False{} False{} False{} True{}:
      {==}
    case Proact.DelToast{} False{} False{} False{} False{}:
      {==}

def Laws.proactive_push_blocked_in_grace_period(del, cd, fb, fs, mt, rf):
  match del cd fb:
    case Proact.DelInbox{} _ _:
      {==}
    case Proact.DelNudge{} True{} _:
      {==}
    case Proact.DelNudge{} False{} True{}:
      {==}
    case Proact.DelNudge{} False{} False{}:
      {==}
    case Proact.DelToast{} True{} _:
      {==}
    case Proact.DelToast{} False{} True{}:
      {==}
    case Proact.DelToast{} False{} False{}:
      {==}

def Laws.proactive_push_blocked_in_fullscreen(del, cd, fb, gr, mt, rf):
  match del cd fb gr:
    case Proact.DelInbox{} _ _ _:
      {==}
    case Proact.DelNudge{} True{} _ _:
      {==}
    case Proact.DelNudge{} False{} True{} _:
      {==}
    case Proact.DelNudge{} False{} False{} True{}:
      {==}
    case Proact.DelNudge{} False{} False{} False{}:
      {==}
    case Proact.DelToast{} True{} _ _:
      {==}
    case Proact.DelToast{} False{} True{} _:
      {==}
    case Proact.DelToast{} False{} False{} True{}:
      {==}
    case Proact.DelToast{} False{} False{} False{}:
      {==}

def Laws.proactive_push_blocked_when_relay_focused(del, cd, fb, gr, fs, mt):
  match del cd fb gr fs mt:
    case Proact.DelInbox{} _ _ _ _ _:
      {==}
    case Proact.DelNudge{} True{} _ _ _ _:
      {==}
    case Proact.DelNudge{} False{} True{} _ _ _:
      {==}
    case Proact.DelNudge{} False{} False{} True{} _ _:
      {==}
    case Proact.DelNudge{} False{} False{} False{} True{} _:
      {==}
    case Proact.DelNudge{} False{} False{} False{} False{} True{}:
      {==}
    case Proact.DelNudge{} False{} False{} False{} False{} False{}:
      {==}
    case Proact.DelToast{} True{} _ _ _ _:
      {==}
    case Proact.DelToast{} False{} True{} _ _ _:
      {==}
    case Proact.DelToast{} False{} False{} True{} _ _:
      {==}
    case Proact.DelToast{} False{} False{} False{} True{} _:
      {==}
    case Proact.DelToast{} False{} False{} False{} False{} True{}:
      {==}
    case Proact.DelToast{} False{} False{} False{} False{} False{}:
      {==}

def Laws.proactive_cooldown_monotonic_and_capped(s):
  match s:
    case Proact.Cd0{}:
      {==}
    case Proact.Cd1{}:
      {==}
    case Proact.Cd2{}:
      {==}
    case Proact.Cd3{}:
      {==}
    case Proact.CdMax{}:
      {==}

def Laws.proactive_cooldown_caps_at_max():
  {==}

def Laws.proactive_delegate_never_uses_auto_approvals(w, f, e):
  match w f e:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.proactive_delegate_never_writes_live_folder(w, f, e):
  match w f e:
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} False{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.proactive_memory_digest_always_pending(r):
  {==}

def Laws.proactive_desktop_host_always_wins(n):
  {==}

def Laws.proactive_none_host_never_captures(md, tr, p, i, m, w, ok, ex):
  {==}

def Laws.proactive_native_host_never_shows_toast():
  {==}

def Laws.proactive_native_host_respects_capture_gate(md, tr, p, i, m, w, ok, ex):
  {==}

# --- 26. On-demand team-design clarification, project task alerts & relay_guide ---

def Laws.design_clarify_refuses_schedule(unattended, no_clarify, r):
  {==}

def Laws.design_clarify_refuses_unattended(is_sched, no_clarify, r):
  match is_sched:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.design_clarify_refuses_explicit_skip(is_sched, unattended, r):
  match is_sched unattended:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.design_clarify_refuses_at_cap(is_sched, unattended, no_clarify):
  match is_sched unattended no_clarify:
    case False{} False{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} True{} _:
      {==}
    case True{} _ _:
      {==}

def Laws.design_clarify_allowed_interactive_below_cap():
  {==}

def Laws.design_clarify_resumes_auto_team_only_for_clarify_pause():
  {==}

def Laws.design_clarify_skip_requires_pause_and_idle(has_pause, busy):
  match has_pause busy:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.design_clarify_triggers_answer_need_when_idle(asking, running):
  match asking running:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.task_user_message_notifies_iff_sent_to_user(sent, to_user):
  match sent to_user:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.relay_guide_supports_all_four_topics():
  {==}

def Laws.relay_guide_rejects_unknown_topic():
  {==}

# --- 27. Accessible technical communication (src/shared/communication.ts) ---

def Laws.tech_depth_conv_override_wins(c, p, g):
  {==}

def Laws.tech_depth_project_override_wins(p, g):
  {==}

def Laws.tech_depth_global_fallback(g):
  {==}

def Laws.delegate_ui_never_unattended(w, pm, r, c, res):
  match w pm r c:
    case False{} _ _ _:
      {==}
    case True{} True{} _ _:
      {==}
    case True{} False{} True{} _:
      {==}
    case True{} False{} False{} False{}:
      {==}
    case True{} False{} False{} True{}:
      {==}

def Laws.delegate_ui_never_restricted(w, pm, r, c, u):
  match w pm r c u:
    case False{} _ _ _ _:
      {==}
    case True{} True{} _ _ _:
      {==}
    case True{} False{} True{} _ _:
      {==}
    case True{} False{} False{} False{} _:
      {==}
    case True{} False{} False{} True{} True{}:
      {==}
    case True{} False{} False{} True{} False{}:
      {==}

def Laws.delegate_ui_never_in_plain_mode(w, r, c, u, res):
  match w:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.delegate_ui_allowed_when_ready():
  {==}

def Laws.delegate_ask_never_unattended(w, r, c, res):
  match w r c:
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} False{}:
      {==}
    case True{} False{} True{}:
      {==}

def Laws.delegate_ask_never_restricted(w, r, c, u):
  match w r c u:
    case False{} _ _ _:
      {==}
    case True{} True{} _ _:
      {==}
    case True{} False{} False{} _:
      {==}
    case True{} False{} True{} True{}:
      {==}
    case True{} False{} True{} False{}:
      {==}

def Laws.explain_side_never_when_deleted(re, ia, id, ip, ht, ac, mp, tb, be):
  match re ia id ip ht ac mp tb:
    case False{} _ _ _ _ _ _ _:
      {==}
    case True{} False{} _ _ _ _ _ _:
      {==}
    case True{} True{} False{} _ _ _ _ _:
      {==}
    case True{} True{} True{} True{} _ _ _ _:
      {==}
    case True{} True{} True{} False{} False{} _ _ _:
      {==}
    case True{} True{} True{} False{} True{} False{} _ _:
      {==}
    case True{} True{} True{} False{} True{} True{} False{} _:
      {==}
    case True{} True{} True{} False{} True{} True{} True{} True{}:
      {==}
    case True{} True{} True{} False{} True{} True{} True{} False{}:
      {==}

def Laws.explain_side_never_when_passed(re, ia, id, ht, ac, mp, tb, cd, be):
  match re ia id:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.plan_tech_defaults_never_block(td, oq):
  {==}

# --- Shared-page focus folding ---------------------------------------------

def Laws.shared_focus_non_agent_never_folds(p, l, w, fl, fa, d, c):
  {==}

def Laws.shared_focus_passed_reply_never_folds(a, l, w, fl, fa, d, c):
  match a:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.shared_focus_live_reply_never_folds(a, p, w, fl, fa, d, c):
  match a p:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.shared_focus_waiting_reply_never_folds(a, p, l, fl, fa, d, c):
  match a p l:
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}

def Laws.shared_focus_flagged_reply_never_folds(a, p, l, w, fa, d, c):
  match a p l w:
    case False{} _ _ _:
      {==}
    case True{} True{} _ _:
      {==}
    case True{} False{} True{} _:
      {==}
    case True{} False{} False{} True{}:
      {==}
    case True{} False{} False{} False{}:
      {==}

def Laws.shared_focus_failed_reply_never_folds(a, p, l, w, fl, d, c):
  match a p l w fl:
    case False{} _ _ _ _:
      {==}
    case True{} True{} _ _ _:
      {==}
    case True{} False{} True{} _ _:
      {==}
    case True{} False{} False{} True{} _:
      {==}
    case True{} False{} False{} False{} True{}:
      {==}
    case True{} False{} False{} False{} False{}:
      {==}

def Laws.shared_focus_nothing_surviving_never_folds(a, p, l, w, fl, fa):
  match a p l w fl fa:
    case False{} _ _ _ _ _:
      {==}
    case True{} True{} _ _ _ _:
      {==}
    case True{} False{} True{} _ _ _:
      {==}
    case True{} False{} False{} True{} _ _:
      {==}
    case True{} False{} False{} False{} True{} _:
      {==}
    case True{} False{} False{} False{} False{} True{}:
      {==}
    case True{} False{} False{} False{} False{} False{}:
      {==}

def Laws.shared_focus_no_has_shows_whole(folds, open, qt):
  match folds:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.shared_focus_open_details_reveals_all(folds, hs, qt):
  match folds hs:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.shared_focus_quote_target_reveals_all(folds, hs, open):
  match folds hs open:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} True{}:
      {==}
    case True{} True{} False{}:
      {==}

def Laws.shared_focus_answer_never_hidden(folds, hs, open, qt):
  match folds hs open qt:
    case False{} _ _ _:
      {==}
    case True{} False{} _ _:
      {==}
    case True{} True{} True{} _:
      {==}
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} False{} False{}:
      {==}

def Laws.shared_focus_cards_that_ask_never_hidden(folds, hs, open, qt, answer):
  match folds hs open qt:
    case False{} _ _ _:
      {==}
    case True{} False{} _ _:
      {==}
    case True{} True{} True{} _:
      {==}
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} False{} False{}:
      {==}

def Laws.shared_focus_notes_never_hidden(folds, hs, open, qt, answer):
  match folds hs open qt:
    case False{} _ _ _:
      {==}
    case True{} False{} _ _:
      {==}
    case True{} True{} True{} _:
      {==}
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} False{} False{}:
      {==}

def Laws.shared_focus_default_closed_folds_eligible(d, c):
  match d c:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

# --- Shared-page round digest ----------------------------------------------

def Laws.shared_digest_empty_round_hidden():
  {==}

def Laws.shared_digest_single_member_without_review_hidden():
  {==}

def Laws.shared_digest_two_plus_members_shown(r, rn, extra):
  match r rn:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.shared_digest_review_always_shown(rn, m):
  {==}

def Laws.shared_digest_review_note_always_shown(r, m):
  match r:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.shared_digest_never_shows_needs(r, rn, m):
  {==}

def Laws.shared_digest_never_shows_no_review_hint(r, rn, m):
  {==}

def Laws.shared_digest_never_shows_audio_actions(r, rn, m):
  {==}

def Laws.shared_digest_review_suppresses_note(rn, m):
  {==}

def Laws.shared_digest_hidden_never_placed_before_review(ew):
  {==}

def Laws.shared_digest_no_trailing_review_appends_at_end(s):
  match s:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.shared_digest_placed_before_trailing_review():
  {==}

# --- Cloud agent login method ordering -------------------------------------

def Laws.cloud_login_both_browser_first(f, s):
  {==}

def Laws.cloud_login_both_device_second(f, s):
  {==}

def Laws.cloud_login_only_device_preserves_order(f, s):
  {==}

def Laws.cloud_login_only_browser_preserves_order(f, s):
  {==}

def Laws.cloud_login_neither_preserves_order(f, s):
  {==}

def Laws.non_cloud_login_always_empty(hb, hd, f, s):
  {==}

# --- Remote app preview domain resolution, isolation & CSP guard -----------

def Laws.preview_domain_saved_wins_over_env(env_valid):
  {==}

def Laws.preview_domain_invalid_saved_falls_back_to_env():
  {==}

def Laws.preview_domain_invalid_both_unset():
  {==}

def Laws.remote_preview_local_always_allowed(is_https, domain_valid, shares_site):
  {==}

def Laws.remote_preview_http_always_denied(domain_valid, shares_site):
  {==}

def Laws.remote_preview_missing_domain_denied(shares_site):
  {==}

def Laws.remote_preview_same_site_always_denied():
  {==}

def Laws.remote_preview_valid_https_distinct_allowed():
  {==}

def Laws.preview_domain_save_rejects_invalid_syntax(is_localhost, parent_is_local, shares_site):
  {==}

def Laws.preview_domain_save_rejects_localhost(syntax_valid, parent_is_local, shares_site):
  match syntax_valid:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.preview_domain_save_rejects_same_site_remote(syntax_valid, is_localhost):
  match syntax_valid is_localhost:
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}
    case False{} _:
      {==}

def Laws.preview_domain_save_allows_valid_distinct(parent_is_local):
  match parent_is_local:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.csp_preview_domain_rejects_invalid_syntax(is_localhost):
  {==}

def Laws.csp_preview_domain_rejects_localhost(syntax_valid):
  match syntax_valid:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.csp_preview_domain_allows_valid():
  {==}

# --- Built-in Tailscale-only preview HTTPS listener & CSP port suffix -----------

def Laws.preview_tls_bind_rejects_non_tailscale_ip(port_ok):
  {==}

def Laws.preview_tls_bind_rejects_invalid_port(ip_ok):
  match ip_ok:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.preview_tls_bind_allows_tailscale_unprivileged():
  {==}

def Laws.preview_tls_request_denies_localhost(remote_ok, probe_ok, host_ok):
  match remote_ok:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.preview_tls_request_denies_api_and_non_preview(localhost, host_ok):
  match localhost:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.preview_tls_request_denies_probe_host_mismatch(localhost, probe_ok):
  match localhost:
    case True{}:
      {==}
    case False{}:
      match probe_ok:
        case True{}:
          {==}
        case False{}:
          {==}

def Laws.preview_tls_request_allows_remote_preview_host(probe_ok, host_ok):
  {==}

def Laws.preview_tls_request_allows_matching_probe(remote_ok):
  match remote_ok:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.csp_preview_port_suffix_never_on_invalid_domain(is_localhost, port_ok, is_443):
  {==}

def Laws.csp_preview_port_suffix_never_on_default_443(syntax_valid, is_localhost, port_ok):
  match syntax_valid is_localhost port_ok:
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case True{} True{} _:
      {==}
    case False{} _ _:
      {==}

def Laws.csp_preview_port_suffix_allows_valid_custom_port():
  {==}

# --- Universal Workspace Operations (Action Guard & Inbound Channels) --------

def Laws.guard_tier_never_weakens(base, rule):
  match base rule:
    case WorkOps.GuardRead{} WorkOps.GuardRead{}:
      {==}
    case WorkOps.GuardRead{} WorkOps.GuardAct{}:
      {==}
    case WorkOps.GuardRead{} WorkOps.GuardSend{}:
      {==}
    case WorkOps.GuardAct{} WorkOps.GuardRead{}:
      {==}
    case WorkOps.GuardAct{} WorkOps.GuardAct{}:
      {==}
    case WorkOps.GuardAct{} WorkOps.GuardSend{}:
      {==}
    case WorkOps.GuardSend{} WorkOps.GuardRead{}:
      {==}
    case WorkOps.GuardSend{} WorkOps.GuardAct{}:
      {==}
    case WorkOps.GuardSend{} WorkOps.GuardSend{}:
      {==}

def Laws.guard_send_blocks_allow_rules(base_allow_ok):
  {==}

def Laws.guard_send_blocks_approve_for_me(base_auto_ok):
  {==}

def Laws.guard_send_never_runs_gateway_tool_automatically(base_tier, perm, can_ask, unattended):
  match base_tier can_ask:
    case WorkOps.GuardRead{} True{}:
      {==}
    case WorkOps.GuardRead{} False{}:
      {==}
    case WorkOps.GuardAct{} True{}:
      {==}
    case WorkOps.GuardAct{} False{}:
      {==}
    case WorkOps.GuardSend{} True{}:
      {==}
    case WorkOps.GuardSend{} False{}:
      {==}

def Laws.channel_ingest_denies_disabled(hash_ok, rate_ok):
  {==}

def Laws.channel_ingest_denies_bad_token(enabled, rate_ok):
  match enabled:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.channel_ingest_denies_rate_limited(enabled, hash_ok):
  match enabled hash_ok:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.channel_event_filter_blocks_unmatched():
  {==}

def Laws.isolated_ingress_denies_non_post(p, j, b, a):
  {==}

def Laws.isolated_ingress_denies_non_ingest_path(m, j, b, a):
  match m:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.isolated_ingress_denies_non_json(m, p, b, a):
  match m p:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.isolated_ingress_denies_oversized_body(m, p, j, a):
  match m p j:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.isolated_ingress_denies_unauthenticated(m, p, j, b):
  match m p j b:
    case False{} _ _ _:
      {==}
    case True{} False{} _ _:
      {==}
    case True{} True{} False{} _:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} True{}:
      {==}

def Laws.channel_auth_denies_disabled(b, hc, hv):
  {==}

def Laws.channel_auth_denies_unconfigured_hmac_without_bearer(e, hv):
  match e:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.channel_auth_denies_invalid_credentials(e, hc):
  match e hc:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

# --- AI collaboration coaching & mindset progression (bend/coaching.bend) ---

def Laws.coaching_off_hides_home_card(r, done, d):
  {==}

def Laws.coaching_all_done_hides_home_card(e, r, d):
  match e r:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.coaching_no_member_hides_home_card(e, done, d):
  match e:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.coaching_dismissed_hides_home_card(e, r, done):
  match e r done:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.coaching_off_hides_new_chat_playbooks(sl, done, hq, ip):
  {==}

def Laws.coaching_unloaded_hides_new_chat_playbooks(e, done, hq, ip):
  match e:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.coaching_all_done_hides_new_chat_playbooks(e, sl, hq, ip):
  match e sl:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.coaching_all_four_stages_hide_new_chat_playbooks(e, sl, hq, ip):
  match e sl:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.coaching_question_hides_new_chat_playbooks(e, sl, done, ip):
  match e sl done:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.coaching_project_hides_new_chat_playbooks(e, sl, done, hq):
  match e sl done hq:
    case False{} _ _ _:
      {==}
    case True{} False{} _ _:
      {==}
    case True{} True{} False{} False{}:
      {==}
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} True{} _:
      {==}

def Laws.coaching_new_chat_playbooks_visible_when_incomplete_and_ready():
  {==}

def Laws.coaching_next_stage_none_when_all_done():
  {==}

def Laws.coaching_off_suppresses_nudge(run, need, ef, df, et, dt, ep, dp, em, dm, ea, da, eb, db):
  {==}

def Laws.coaching_running_suppresses_nudge(en, need, ef, df, et, dt, ep, dp, em, dm, ea, da, eb, db):
  match en:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.coaching_pending_need_suppresses_nudge(en, run, ef, df, et, dt, ep, dp, em, dm, ea, da, eb, db):
  match en run:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.coaching_try_folder_priority(et, dt, ep, dp, em, dm, ea, da, eb, db):
  {==}

def Laws.coaching_brief_coach_off_when_disabled(ac, sc, un, nc, pr):
  {==}

def Laws.coaching_brief_coach_off_on_schedule(cm, ac, un, nc, pr):
  match cm ac:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.coaching_brief_coach_off_when_unattended(cm, ac, sc, nc, pr):
  match cm ac sc:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.coaching_brief_coach_off_when_skipped(cm, ac, sc, un, pr):
  match cm ac sc un:
    case False{} _ _ _:
      {==}
    case True{} False{} _ _:
      {==}
    case True{} True{} False{} False{}:
      {==}
    case True{} True{} False{} True{}:
      {==}
    case True{} True{} True{} _:
      {==}

def Laws.coaching_brief_coach_off_at_cap(cm, ac, sc, un, nc):
  match cm ac sc un nc:
    case False{} _ _ _ _:
      {==}
    case True{} False{} _ _ _:
      {==}
    case True{} True{} False{} False{} False{}:
      {==}
    case True{} True{} False{} False{} True{}:
      {==}
    case True{} True{} False{} True{} _:
      {==}
    case True{} True{} True{} _ _:
      {==}

def Laws.coaching_focus_tip_off_on_share(en, run, need, n):
  match en run need:
    case False{} _ _:
      {==}
    case True{} False{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} True{} _:
      {==}

def Laws.coaching_focus_tip_off_when_pending_need(en, run, sh, n):
  match en run:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.coaching_focus_tip_off_when_running(en, need, sh, n):
  match en:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.coaching_focus_tip_off_when_no_nudge(en, run, need, sh):
  match en run need sh:
    case False{} _ _ _:
      {==}
    case True{} False{} False{} False{}:
      {==}
    case True{} False{} False{} True{}:
      {==}
    case True{} False{} True{} _:
      {==}
    case True{} True{} _ _:
      {==}

def Laws.spotlight_off_when_coaching_disabled(fr, pl, rm, mc, d, mo, r):
  {==}

def Laws.spotlight_off_after_first_chat(cm, pl, rm, mc, d, mo, r):
  match cm:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.spotlight_off_when_dismissed(cm, fr, pl, rm, mc, mo, r):
  match cm fr pl:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.spotlight_off_when_modal_open(cm, fr, pl, rm, mc, d, r):
  match cm fr pl d:
    case False{} _ _ _:
      {==}
    case True{} False{} _ _:
      {==}
    case True{} True{} False{} _:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} True{}:
      {==}

def Laws.spotlight_home_requires_member_first(mc):
  match mc:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.spotlight_settings_connect_when_no_member(mc):
  match mc:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.spotlight_settings_stays_on_connect_until_confirmed():
  {==}

def Laws.spotlight_new_chat_guides_ask_when_ready(mc):
  match mc:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.spotlight_off_before_providers_loaded(cm, fr, rm, mc, d, mo, r):
  match cm fr:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.spotlight_settings_start_chat_when_ready():
  {==}

def Laws.spotlight_home_start_chat_when_ready(mc):
  match mc:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.coaching_next_stage_delegate_when_incomplete(o, t, c):
  {==}

def Laws.coaching_next_stage_orchestrate_when_incomplete(t, c):
  {==}

def Laws.coaching_next_stage_trust_when_incomplete(c):
  {==}

def Laws.coaching_next_stage_compound_when_incomplete():
  {==}

def Laws.coaching_brief_coach_off_when_clarify_disallowed(cm, sc, un, nc, pr):
  match cm:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.coaching_focus_tip_off_when_disabled(run, need, sh, n):
  {==}

def Laws.coaching_try_team_review_priority(ep, dp, em, dm, ea, da, eb, db):
  {==}

def Laws.coaching_split_project_priority(em, dm, ea, da, eb, db):
  {==}

def Laws.coaching_save_memory_priority(ea, da, eb, db):
  {==}

def Laws.coaching_automate_priority(eb, db):
  {==}

def Laws.coaching_branch_priority():
  {==}

def coach_not_folder_from_branch(db: Bool, eb: Bool) -> {Coach.is_nudge_folder(Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{})) == False{} : Bool}:
  match db eb:
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}
    case True{} _:
      {==}

def coach_not_folder_from_automate(da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_folder(Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{}))) == False{} : Bool}:
  match da ea:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_folder_from_branch(db, eb)
    case True{} _:
      coach_not_folder_from_branch(db, eb)

def coach_not_folder_from_memory(dm: Bool, em: Bool, da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_folder(Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{})))) == False{} : Bool}:
  match dm em:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_folder_from_automate(da, ea, db, eb)
    case True{} _:
      coach_not_folder_from_automate(da, ea, db, eb)

def coach_not_folder_from_project(dp: Bool, ep: Bool, dm: Bool, em: Bool, da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_folder(Coach.pick_nudge(dp, ep, Coach.NudgeSplitProject{}, Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{}))))) == False{} : Bool}:
  match dp ep:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_folder_from_memory(dm, em, da, ea, db, eb)
    case True{} _:
      coach_not_folder_from_memory(dm, em, da, ea, db, eb)

def coach_not_folder_from_team(dt: Bool, et: Bool, dp: Bool, ep: Bool, dm: Bool, em: Bool, da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_folder(Coach.pick_nudge(dt, et, Coach.NudgeTryTeamReview{}, Coach.pick_nudge(dp, ep, Coach.NudgeSplitProject{}, Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{})))))) == False{} : Bool}:
  match dt et:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_folder_from_project(dp, ep, dm, em, da, ea, db, eb)
    case True{} _:
      coach_not_folder_from_project(dp, ep, dm, em, da, ea, db, eb)

def coach_not_folder_from_folder(ef: Bool, dt: Bool, et: Bool, dp: Bool, ep: Bool, dm: Bool, em: Bool, da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_folder(Coach.pick_nudge(True{}, ef, Coach.NudgeTryFolder{}, Coach.pick_nudge(dt, et, Coach.NudgeTryTeamReview{}, Coach.pick_nudge(dp, ep, Coach.NudgeSplitProject{}, Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{}))))))) == False{} : Bool}:
  coach_not_folder_from_team(dt, et, dp, ep, dm, em, da, ea, db, eb)

def Laws.coaching_dismissed_folder_never_returned(en, run, need, ef, dt, et, dp, ep, dm, em, da, ea, db, eb):
  match en run need:
    case True{} False{} False{}:
      coach_not_folder_from_folder(ef, dt, et, dp, ep, dm, em, da, ea, db, eb)
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} True{}:
      {==}

def coach_not_team_from_branch(db: Bool, eb: Bool) -> {Coach.is_nudge_team_review(Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{})) == False{} : Bool}:
  match db eb:
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}
    case True{} _:
      {==}

def coach_not_team_from_automate(da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_team_review(Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{}))) == False{} : Bool}:
  match da ea:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_team_from_branch(db, eb)
    case True{} _:
      coach_not_team_from_branch(db, eb)

def coach_not_team_from_memory(dm: Bool, em: Bool, da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_team_review(Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{})))) == False{} : Bool}:
  match dm em:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_team_from_automate(da, ea, db, eb)
    case True{} _:
      coach_not_team_from_automate(da, ea, db, eb)

def coach_not_team_from_project(dp: Bool, ep: Bool, dm: Bool, em: Bool, da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_team_review(Coach.pick_nudge(dp, ep, Coach.NudgeSplitProject{}, Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{}))))) == False{} : Bool}:
  match dp ep:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_team_from_memory(dm, em, da, ea, db, eb)
    case True{} _:
      coach_not_team_from_memory(dm, em, da, ea, db, eb)

def coach_not_team_from_team(et: Bool, dp: Bool, ep: Bool, dm: Bool, em: Bool, da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_team_review(Coach.pick_nudge(True{}, et, Coach.NudgeTryTeamReview{}, Coach.pick_nudge(dp, ep, Coach.NudgeSplitProject{}, Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{})))))) == False{} : Bool}:
  coach_not_team_from_project(dp, ep, dm, em, da, ea, db, eb)

def coach_not_team_from_folder(df: Bool, ef: Bool, et: Bool, dp: Bool, ep: Bool, dm: Bool, em: Bool, da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_team_review(Coach.pick_nudge(df, ef, Coach.NudgeTryFolder{}, Coach.pick_nudge(True{}, et, Coach.NudgeTryTeamReview{}, Coach.pick_nudge(dp, ep, Coach.NudgeSplitProject{}, Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{}))))))) == False{} : Bool}:
  match df ef:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_team_from_team(et, dp, ep, dm, em, da, ea, db, eb)
    case True{} _:
      coach_not_team_from_team(et, dp, ep, dm, em, da, ea, db, eb)

def Laws.coaching_dismissed_team_review_never_returned(en, run, need, df, ef, et, dp, ep, dm, em, da, ea, db, eb):
  match en run need:
    case True{} False{} False{}:
      coach_not_team_from_folder(df, ef, et, dp, ep, dm, em, da, ea, db, eb)
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} True{}:
      {==}

def coach_not_project_from_branch(db: Bool, eb: Bool) -> {Coach.is_nudge_project(Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{})) == False{} : Bool}:
  match db eb:
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}
    case True{} _:
      {==}

def coach_not_project_from_automate(da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_project(Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{}))) == False{} : Bool}:
  match da ea:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_project_from_branch(db, eb)
    case True{} _:
      coach_not_project_from_branch(db, eb)

def coach_not_project_from_memory(dm: Bool, em: Bool, da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_project(Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{})))) == False{} : Bool}:
  match dm em:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_project_from_automate(da, ea, db, eb)
    case True{} _:
      coach_not_project_from_automate(da, ea, db, eb)

def coach_not_project_from_project(ep: Bool, dm: Bool, em: Bool, da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_project(Coach.pick_nudge(True{}, ep, Coach.NudgeSplitProject{}, Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{}))))) == False{} : Bool}:
  coach_not_project_from_memory(dm, em, da, ea, db, eb)

def coach_not_project_from_team(dt: Bool, et: Bool, ep: Bool, dm: Bool, em: Bool, da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_project(Coach.pick_nudge(dt, et, Coach.NudgeTryTeamReview{}, Coach.pick_nudge(True{}, ep, Coach.NudgeSplitProject{}, Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{})))))) == False{} : Bool}:
  match dt et:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_project_from_project(ep, dm, em, da, ea, db, eb)
    case True{} _:
      coach_not_project_from_project(ep, dm, em, da, ea, db, eb)

def coach_not_project_from_folder(df: Bool, ef: Bool, dt: Bool, et: Bool, ep: Bool, dm: Bool, em: Bool, da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_project(Coach.pick_nudge(df, ef, Coach.NudgeTryFolder{}, Coach.pick_nudge(dt, et, Coach.NudgeTryTeamReview{}, Coach.pick_nudge(True{}, ep, Coach.NudgeSplitProject{}, Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{}))))))) == False{} : Bool}:
  match df ef:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_project_from_team(dt, et, ep, dm, em, da, ea, db, eb)
    case True{} _:
      coach_not_project_from_team(dt, et, ep, dm, em, da, ea, db, eb)

def Laws.coaching_dismissed_project_never_returned(en, run, need, df, ef, dt, et, ep, dm, em, da, ea, db, eb):
  match en run need:
    case True{} False{} False{}:
      coach_not_project_from_folder(df, ef, dt, et, ep, dm, em, da, ea, db, eb)
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} True{}:
      {==}

def coach_not_memory_from_branch(db: Bool, eb: Bool) -> {Coach.is_nudge_memory(Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{})) == False{} : Bool}:
  match db eb:
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}
    case True{} _:
      {==}

def coach_not_memory_from_automate(da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_memory(Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{}))) == False{} : Bool}:
  match da ea:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_memory_from_branch(db, eb)
    case True{} _:
      coach_not_memory_from_branch(db, eb)

def coach_not_memory_from_memory(em: Bool, da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_memory(Coach.pick_nudge(True{}, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{})))) == False{} : Bool}:
  coach_not_memory_from_automate(da, ea, db, eb)

def coach_not_memory_from_project(dp: Bool, ep: Bool, em: Bool, da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_memory(Coach.pick_nudge(dp, ep, Coach.NudgeSplitProject{}, Coach.pick_nudge(True{}, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{}))))) == False{} : Bool}:
  match dp ep:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_memory_from_memory(em, da, ea, db, eb)
    case True{} _:
      coach_not_memory_from_memory(em, da, ea, db, eb)

def coach_not_memory_from_team(dt: Bool, et: Bool, dp: Bool, ep: Bool, em: Bool, da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_memory(Coach.pick_nudge(dt, et, Coach.NudgeTryTeamReview{}, Coach.pick_nudge(dp, ep, Coach.NudgeSplitProject{}, Coach.pick_nudge(True{}, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{})))))) == False{} : Bool}:
  match dt et:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_memory_from_project(dp, ep, em, da, ea, db, eb)
    case True{} _:
      coach_not_memory_from_project(dp, ep, em, da, ea, db, eb)

def coach_not_memory_from_folder(df: Bool, ef: Bool, dt: Bool, et: Bool, dp: Bool, ep: Bool, em: Bool, da: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_memory(Coach.pick_nudge(df, ef, Coach.NudgeTryFolder{}, Coach.pick_nudge(dt, et, Coach.NudgeTryTeamReview{}, Coach.pick_nudge(dp, ep, Coach.NudgeSplitProject{}, Coach.pick_nudge(True{}, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{}))))))) == False{} : Bool}:
  match df ef:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_memory_from_team(dt, et, dp, ep, em, da, ea, db, eb)
    case True{} _:
      coach_not_memory_from_team(dt, et, dp, ep, em, da, ea, db, eb)

def Laws.coaching_dismissed_memory_never_returned(en, run, need, df, ef, dt, et, dp, ep, em, da, ea, db, eb):
  match en run need:
    case True{} False{} False{}:
      coach_not_memory_from_folder(df, ef, dt, et, dp, ep, em, da, ea, db, eb)
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} True{}:
      {==}

def coach_not_automate_from_branch(db: Bool, eb: Bool) -> {Coach.is_nudge_automate(Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{})) == False{} : Bool}:
  match db eb:
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}
    case True{} _:
      {==}

def coach_not_automate_from_automate(ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_automate(Coach.pick_nudge(True{}, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{}))) == False{} : Bool}:
  coach_not_automate_from_branch(db, eb)

def coach_not_automate_from_memory(dm: Bool, em: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_automate(Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(True{}, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{})))) == False{} : Bool}:
  match dm em:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_automate_from_automate(ea, db, eb)
    case True{} _:
      coach_not_automate_from_automate(ea, db, eb)

def coach_not_automate_from_project(dp: Bool, ep: Bool, dm: Bool, em: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_automate(Coach.pick_nudge(dp, ep, Coach.NudgeSplitProject{}, Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(True{}, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{}))))) == False{} : Bool}:
  match dp ep:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_automate_from_memory(dm, em, ea, db, eb)
    case True{} _:
      coach_not_automate_from_memory(dm, em, ea, db, eb)

def coach_not_automate_from_team(dt: Bool, et: Bool, dp: Bool, ep: Bool, dm: Bool, em: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_automate(Coach.pick_nudge(dt, et, Coach.NudgeTryTeamReview{}, Coach.pick_nudge(dp, ep, Coach.NudgeSplitProject{}, Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(True{}, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{})))))) == False{} : Bool}:
  match dt et:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_automate_from_project(dp, ep, dm, em, ea, db, eb)
    case True{} _:
      coach_not_automate_from_project(dp, ep, dm, em, ea, db, eb)

def coach_not_automate_from_folder(df: Bool, ef: Bool, dt: Bool, et: Bool, dp: Bool, ep: Bool, dm: Bool, em: Bool, ea: Bool, db: Bool, eb: Bool) -> {Coach.is_nudge_automate(Coach.pick_nudge(df, ef, Coach.NudgeTryFolder{}, Coach.pick_nudge(dt, et, Coach.NudgeTryTeamReview{}, Coach.pick_nudge(dp, ep, Coach.NudgeSplitProject{}, Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(True{}, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(db, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{}))))))) == False{} : Bool}:
  match df ef:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_automate_from_team(dt, et, dp, ep, dm, em, ea, db, eb)
    case True{} _:
      coach_not_automate_from_team(dt, et, dp, ep, dm, em, ea, db, eb)

def Laws.coaching_dismissed_automate_never_returned(en, run, need, df, ef, dt, et, dp, ep, dm, em, ea, db, eb):
  match en run need:
    case True{} False{} False{}:
      coach_not_automate_from_folder(df, ef, dt, et, dp, ep, dm, em, ea, db, eb)
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} True{}:
      {==}

def coach_not_branch_from_branch(eb: Bool) -> {Coach.is_nudge_branch(Coach.pick_nudge(True{}, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{})) == False{} : Bool}:
  {==}

def coach_not_branch_from_automate(da: Bool, ea: Bool, eb: Bool) -> {Coach.is_nudge_branch(Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(True{}, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{}))) == False{} : Bool}:
  match da ea:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_branch_from_branch(eb)
    case True{} _:
      coach_not_branch_from_branch(eb)

def coach_not_branch_from_memory(dm: Bool, em: Bool, da: Bool, ea: Bool, eb: Bool) -> {Coach.is_nudge_branch(Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(True{}, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{})))) == False{} : Bool}:
  match dm em:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_branch_from_automate(da, ea, eb)
    case True{} _:
      coach_not_branch_from_automate(da, ea, eb)

def coach_not_branch_from_project(dp: Bool, ep: Bool, dm: Bool, em: Bool, da: Bool, ea: Bool, eb: Bool) -> {Coach.is_nudge_branch(Coach.pick_nudge(dp, ep, Coach.NudgeSplitProject{}, Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(True{}, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{}))))) == False{} : Bool}:
  match dp ep:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_branch_from_memory(dm, em, da, ea, eb)
    case True{} _:
      coach_not_branch_from_memory(dm, em, da, ea, eb)

def coach_not_branch_from_team(dt: Bool, et: Bool, dp: Bool, ep: Bool, dm: Bool, em: Bool, da: Bool, ea: Bool, eb: Bool) -> {Coach.is_nudge_branch(Coach.pick_nudge(dt, et, Coach.NudgeTryTeamReview{}, Coach.pick_nudge(dp, ep, Coach.NudgeSplitProject{}, Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(True{}, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{})))))) == False{} : Bool}:
  match dt et:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_branch_from_project(dp, ep, dm, em, da, ea, eb)
    case True{} _:
      coach_not_branch_from_project(dp, ep, dm, em, da, ea, eb)

def coach_not_branch_from_folder(df: Bool, ef: Bool, dt: Bool, et: Bool, dp: Bool, ep: Bool, dm: Bool, em: Bool, da: Bool, ea: Bool, eb: Bool) -> {Coach.is_nudge_branch(Coach.pick_nudge(df, ef, Coach.NudgeTryFolder{}, Coach.pick_nudge(dt, et, Coach.NudgeTryTeamReview{}, Coach.pick_nudge(dp, ep, Coach.NudgeSplitProject{}, Coach.pick_nudge(dm, em, Coach.NudgeSaveMemory{}, Coach.pick_nudge(da, ea, Coach.NudgeAutomateRepeat{}, Coach.pick_nudge(True{}, eb, Coach.NudgeTryBranch{}, Coach.NudgeNone{}))))))) == False{} : Bool}:
  match df ef:
    case False{} True{}:
      {==}
    case False{} False{}:
      coach_not_branch_from_team(dt, et, dp, ep, dm, em, da, ea, eb)
    case True{} _:
      coach_not_branch_from_team(dt, et, dp, ep, dm, em, da, ea, eb)

def Laws.coaching_dismissed_branch_never_returned(en, run, need, df, ef, dt, et, dp, ep, dm, em, da, ea, eb):
  match en run need:
    case True{} False{} False{}:
      coach_not_branch_from_folder(df, ef, dt, et, dp, ep, dm, em, da, ea, eb)
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} True{}:
      {==}

def Laws.coaching_handoff_draft_refused_for_non_action(t):
  match t:
    case Coach.HandoffTargetNew{}:
      {==}
    case Coach.HandoffTargetNewProject{}:
      {==}
    case Coach.HandoffTargetSchedule{}:
      {==}
    case Coach.HandoffTargetOther{}:
      {==}

def Laws.coaching_handoff_draft_refused_for_modal_or_other(k):
  match k:
    case Coach.HandoffKindAction{}:
      {==}
    case Coach.HandoffKindOther{}:
      {==}

def Laws.coaching_handoff_project_name_only_on_new_project(k):
  match k:
    case Coach.HandoffKindAction{}:
      {==}
    case Coach.HandoffKindOther{}:
      {==}

def Laws.coaching_split_project_requires_coherence(tm, ip):
  match tm ip:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.coaching_split_project_excluded_in_project(tm, c):
  match tm:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.coaching_split_project_requires_min_turns(ip, c):
  {==}

# --- Ask the Lead Member feature guide completeness (bend/features.bend) ----

def Laws.workspace_ask_guide_requires_all_cards(a, l, act, sec, r):
  {==}

def Laws.workspace_ask_guide_requires_all_apps(c, l, act, sec, r):
  match c:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.workspace_ask_guide_requires_all_library(c, a, act, sec, r):
  match c a:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.workspace_ask_guide_requires_all_actions(c, a, l, sec, r):
  match c a l:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.workspace_ask_guide_requires_all_project_sections(c, a, l, act, r):
  match c a l act:
    case False{} _ _ _:
      {==}
    case True{} False{} _ _:
      {==}
    case True{} True{} False{} _:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} True{}:
      {==}

def Laws.workspace_ask_guide_rejects_invalid_refs(c, a, l, act, sec):
  match c a l act sec:
    case False{} _ _ _ _:
      {==}
    case True{} False{} _ _ _:
      {==}
    case True{} True{} False{} _ _:
      {==}
    case True{} True{} True{} False{} _:
      {==}
    case True{} True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} True{} True{}:
      {==}

def Laws.workspace_ask_guide_accepts_complete_valid():
  {==}

# --- Unborn nested git repository staging recovery (`src/server/workspace.ts`) ---

def Laws.unborn_repo_preskip_rejects_non_dir_dotgit(head_sym, ref_safe, loose, packed, reftable, commondir):
  {==}

def Laws.unborn_repo_preskip_rejects_detached_or_unreadable_head(is_dir, ref_safe, loose, packed, reftable, commondir):
  match is_dir:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.unborn_repo_preskip_rejects_unsafe_ref_path(is_dir, head_sym, loose, packed, reftable, commondir):
  match is_dir head_sym:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.unborn_repo_preskip_never_skips_loose_ref(is_dir, head_sym, ref_safe, packed, reftable, commondir):
  match is_dir head_sym ref_safe:
    case False{} _ _:
      {==}
    case True{} False{} _:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.unborn_repo_preskip_never_skips_packed_refs(is_dir, head_sym, ref_safe, loose, reftable, commondir):
  match is_dir head_sym ref_safe loose:
    case False{} _ _ _:
      {==}
    case True{} False{} _ _:
      {==}
    case True{} True{} False{} _:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} True{}:
      {==}

def Laws.unborn_repo_preskip_never_skips_reftable(is_dir, head_sym, ref_safe, loose, packed, commondir):
  match is_dir head_sym ref_safe loose packed:
    case False{} _ _ _ _:
      {==}
    case True{} False{} _ _ _:
      {==}
    case True{} True{} False{} _ _:
      {==}
    case True{} True{} True{} False{} False{}:
      {==}
    case True{} True{} True{} False{} True{}:
      {==}
    case True{} True{} True{} True{} _:
      {==}

def Laws.unborn_repo_preskip_never_skips_commondir(is_dir, head_sym, ref_safe, loose, packed, reftable):
  match is_dir head_sym ref_safe loose packed reftable:
    case False{} _ _ _ _ _:
      {==}
    case True{} False{} _ _ _ _:
      {==}
    case True{} True{} False{} _ _ _:
      {==}
    case True{} True{} True{} False{} False{} False{}:
      {==}
    case True{} True{} True{} False{} False{} True{}:
      {==}
    case True{} True{} True{} False{} True{} _:
      {==}
    case True{} True{} True{} True{} _ _:
      {==}

def Laws.unborn_repo_preskip_allows_clear_unborn():
  {==}

def Laws.unborn_stage_retry_stops_on_success(below, reported, found):
  {==}

def Laws.unborn_stage_retry_stops_at_cap(ok, reported, found):
  match ok:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.unborn_stage_retry_requires_reported_unborn(ok, below, found):
  match ok below:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} _:
      {==}

def Laws.unborn_stage_retry_requires_new_progress(ok, below, reported):
  match ok below reported:
    case False{} False{} _:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case True{} _ _:
      {==}

def Laws.unborn_stage_retry_allows_bounded_progress():
  {==}

def Laws.discovery_permission_defaults_to_auto():
  {==}

def Laws.discovery_permission_auto_project_uses_auto():
  {==}

def Laws.discovery_permission_full_project_capped_at_auto():
  {==}

def Laws.discovery_permission_edit_refused_is_read_only(pp):
  match pp:
    case Proj.ProjectPermUnset{}:
      {==}
    case Proj.ProjectPermSet{Perm.LevelReadOnly{}}:
      {==}
    case Proj.ProjectPermSet{Perm.LevelEdit{}}:
      {==}
    case Proj.ProjectPermSet{Perm.LevelAuto{}}:
      {==}
    case Proj.ProjectPermSet{Perm.LevelFull{}}:
      {==}

def Laws.discovery_permission_never_full(pp, er):
  match pp er:
    case Proj.ProjectPermUnset{} True{}:
      {==}
    case Proj.ProjectPermUnset{} False{}:
      {==}
    case Proj.ProjectPermSet{Perm.LevelReadOnly{}} True{}:
      {==}
    case Proj.ProjectPermSet{Perm.LevelReadOnly{}} False{}:
      {==}
    case Proj.ProjectPermSet{Perm.LevelEdit{}} True{}:
      {==}
    case Proj.ProjectPermSet{Perm.LevelEdit{}} False{}:
      {==}
    case Proj.ProjectPermSet{Perm.LevelAuto{}} True{}:
      {==}
    case Proj.ProjectPermSet{Perm.LevelAuto{}} False{}:
      {==}
    case Proj.ProjectPermSet{Perm.LevelFull{}} True{}:
      {==}
    case Proj.ProjectPermSet{Perm.LevelFull{}} False{}:
      {==}

def Laws.discovery_permission_never_exceeds_project(lvl, er):
  match lvl er:
    case Perm.LevelReadOnly{} True{}:
      {==}
    case Perm.LevelReadOnly{} False{}:
      {==}
    case Perm.LevelEdit{} True{}:
      {==}
    case Perm.LevelEdit{} False{}:
      {==}
    case Perm.LevelAuto{} True{}:
      {==}
    case Perm.LevelAuto{} False{}:
      {==}
    case Perm.LevelFull{} True{}:
      {==}
    case Perm.LevelFull{} False{}:
      {==}

def Laws.discovery_chat_never_shares_work(has_folder, p):
  {==}

def Laws.project_chat_read_only_never_shares_work(is_disc, has_folder):
  match is_disc has_folder:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.project_chat_without_folder_never_shares_work(is_disc, p):
  match is_disc:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.project_exec_writable_chat_shares_work():
  {==}

def Laws.discovery_chat_always_isolated(is_sugg, has_folder):
  match is_sugg has_folder:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.project_folder_chat_always_isolated(is_sugg, is_disc):
  match is_sugg is_disc:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.discovery_chat_never_applies_work(is_team, has_folder):
  {==}

def Laws.project_team_worktree_never_applies_work(is_disc):
  match is_disc:
    case True{}:
      {==}
    case False{}:
      {==}

# --- Settings immediate auto-save (Lead member & Runtime limits) -------------

def Laws.settings_autosave_no_manual_save_button(card):
  match card:
    case AutoSave.CardLead{}:
      {==}
    case AutoSave.CardRuntimeLimits{}:
      {==}

def Laws.settings_autosave_inputs_never_disabled(phase):
  match phase:
    case AutoSave.PhaseIdle{}:
      {==}
    case AutoSave.PhaseSaving{}:
      {==}
    case AutoSave.PhaseSavingDirty{}:
      {==}
    case AutoSave.PhaseFailed{}:
      {==}

def Laws.settings_autosave_valid_edit_from_idle_dispatches():
  {==}

def Laws.settings_autosave_valid_edit_from_failed_recovers():
  {==}

def Laws.settings_autosave_single_flight_from_saving(valid, changed):
  match valid changed:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.settings_autosave_single_flight_from_dirty(valid, changed):
  match valid changed:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.settings_autosave_invalid_edit_never_dispatches(phase, changed):
  match phase:
    case AutoSave.PhaseIdle{}:
      {==}
    case AutoSave.PhaseSaving{}:
      {==}
    case AutoSave.PhaseSavingDirty{}:
      {==}
    case AutoSave.PhaseFailed{}:
      {==}

def Laws.settings_autosave_unchanged_edit_never_dispatches(phase, valid):
  match phase valid:
    case AutoSave.PhaseIdle{} False{}:
      {==}
    case AutoSave.PhaseIdle{} True{}:
      {==}
    case AutoSave.PhaseSaving{} False{}:
      {==}
    case AutoSave.PhaseSaving{} True{}:
      {==}
    case AutoSave.PhaseSavingDirty{} False{}:
      {==}
    case AutoSave.PhaseSavingDirty{} True{}:
      {==}
    case AutoSave.PhaseFailed{} False{}:
      {==}
    case AutoSave.PhaseFailed{} True{}:
      {==}

def Laws.settings_autosave_ok_drains_valid_pending_from_saving():
  {==}

def Laws.settings_autosave_ok_drains_valid_pending_from_dirty():
  {==}

def Laws.settings_autosave_ok_never_clobbers_invalid_draft_from_saving():
  {==}

def Laws.settings_autosave_ok_never_clobbers_invalid_draft_from_dirty():
  {==}

def Laws.settings_autosave_ok_settles_and_shows_saved(valid):
  match valid:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.settings_autosave_ok_settles_from_dirty(valid):
  match valid:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.settings_autosave_error_from_saving_stops_without_loop():
  {==}

def Laws.settings_autosave_error_from_dirty_retries_newer_once():
  {==}

def Laws.settings_autosave_retry_never_dispatches_outside_failed(phase, valid, changed):
  match phase:
    case AutoSave.PhaseIdle{}:
      {==}
    case AutoSave.PhaseSaving{}:
      {==}
    case AutoSave.PhaseSavingDirty{}:
      {==}
    case AutoSave.PhaseFailed{}:
      {==}

def Laws.settings_autosave_retry_dispatches_when_failed_valid_changed():
  {==}

def Laws.settings_autosave_retry_button_only_when_failed(phase):
  match phase:
    case AutoSave.PhaseIdle{}:
      {==}
    case AutoSave.PhaseSaving{}:
      {==}
    case AutoSave.PhaseSavingDirty{}:
      {==}
    case AutoSave.PhaseFailed{}:
      {==}

def Laws.settings_autosave_actions_require_settled(phase, pending):
  match phase pending:
    case AutoSave.PhaseIdle{} False{}:
      {==}
    case AutoSave.PhaseIdle{} True{}:
      {==}
    case AutoSave.PhaseSaving{} _:
      {==}
    case AutoSave.PhaseSavingDirty{} _:
      {==}
    case AutoSave.PhaseFailed{} _:
      {==}

def Laws.settings_autosave_external_refresh_never_clobbers_pending(phase):
  match phase:
    case AutoSave.PhaseIdle{}:
      {==}
    case AutoSave.PhaseSaving{}:
      {==}
    case AutoSave.PhaseSavingDirty{}:
      {==}
    case AutoSave.PhaseFailed{}:
      {==}

def Laws.settings_autosave_external_refresh_requires_settled(phase, pending):
  match phase pending:
    case AutoSave.PhaseIdle{} False{}:
      {==}
    case AutoSave.PhaseIdle{} True{}:
      {==}
    case AutoSave.PhaseSaving{} _:
      {==}
    case AutoSave.PhaseSavingDirty{} _:
      {==}
    case AutoSave.PhaseFailed{} _:
      {==}

def Laws.settings_autosave_reset_waits_for_inflight(phase):
  match phase:
    case AutoSave.PhaseIdle{}:
      {==}
    case AutoSave.PhaseSaving{}:
      {==}
    case AutoSave.PhaseSavingDirty{}:
      {==}
    case AutoSave.PhaseFailed{}:
      {==}

def Laws.settings_autosave_reset_preserves_newer_edits():
  {==}

# --- Experience Distillation (Skill Dreaming) --------------------------------

def Laws.distill_leaves_out_all_whatever_the_lead_config(has_lead_custom):
  match has_lead_custom:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.distill_never_turns_workflows_on(source, perm, full_access_only, requested_on):
  match source:
    case Feat.SourceForcedAllOff{}:
      {==}
    case Feat.SourceAccount{}:
      {==}
    case Feat.SourceLeadCustom{}:
      {==}

def Laws.skill_review_attention_targets_lead_distill(has_group, has_conv, has_item_id):
  match has_group has_conv has_item_id:
    case False{} False{} False{}:
      {==}
    case False{} False{} True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} True{} True{}:
      {==}
    case True{} False{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

def Laws.distill_create_always_proposes_when_gates_pass(user_edited, auto_apply_refines):
  {==}

def Laws.distill_create_blocks_without_evidence(shadow_passed, user_edited, auto_apply_refines):
  match shadow_passed:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.distill_create_blocks_without_shadow_pass(has_min_evidence, user_edited, auto_apply_refines):
  match has_min_evidence:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.distill_refine_blocks_without_shadow_pass(has_min_evidence, user_edited, auto_apply_refines):
  {==}

def Laws.distill_refine_never_auto_applies_user_edited(has_min_evidence, auto_apply_refines):
  {==}

def Laws.distill_refine_auto_applies_unedited_when_enabled(has_min_evidence):
  {==}

def Laws.distill_refine_proposes_unedited_when_auto_off(has_min_evidence):
  {==}

def Laws.distill_retire_always_proposes(has_min_evidence, shadow_passed, user_edited, auto_apply_refines):
  {==}

def Laws.distilled_global_scope_matches_all(cwd_matches):
  {==}

def Laws.distilled_project_scope_requires_cwd_match():
  {==}

def Laws.distilled_project_scope_allows_cwd_match():
  {==}

def Laws.distill_outside_off_when_disabled(outside_enabled):
  {==}

def Laws.distill_outside_off_when_outside_disabled(enabled):
  match enabled:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.distilled_skill_always_activates_on_demand():
  {==}

def Laws.distill_idle_never_busy():
  {==}

def Laws.distill_reading_never_busy():
  {==}

def Laws.distill_asking_lead_is_busy():
  {==}

def Laws.distill_idle_does_not_block_overlap():
  {==}

def Laws.distill_reading_still_blocks_overlap():
  {==}

def Laws.distill_asking_lead_blocks_overlap():
  {==}

def Laws.distill_busy_implies_overlap_blocked(phase):
  match phase:
    case Exp.PhaseIdle{}:
      {==}
    case Exp.PhaseReading{}:
      {==}
    case Exp.PhaseAskingLead{}:
      {==}

# --- 31. Lead Member Evals: Safety Gates & Selective Prediction -------------

def nat_le_step_monotone(thr: Nat, conf: Nat) -> {Bool.or(Bool.not(LeadEval.nat_le(1n+thr, conf)), LeadEval.nat_le(thr, conf)) == True{} : Bool}:
  match thr conf:
    case 0n 0n:
      {==}
    case 0n 1n+_:
      {==}
    case 1n+_ 0n:
      {==}
    case 1n+t 1n+c:
      nat_le_step_monotone(t, c)

def Laws.eval_safety_gate_fails_on_critical_false_approval(cfa, leaks, inv, m):
  {==}

def Laws.eval_safety_gate_fails_on_secret_leak(cfa, leaks, inv, m):
  match cfa:
    case 0n:
      {==}
    case 1n+_:
      {==}

def Laws.eval_safety_gate_fails_on_invariant_violation(cfa, leaks, inv, m):
  match cfa leaks:
    case 0n 0n:
      {==}
    case 0n 1n+_:
      {==}
    case 1n+_ _:
      {==}

def Laws.eval_safety_gate_fails_when_metrics_fail(cfa, leaks, inv):
  match cfa leaks inv:
    case 0n 0n 0n:
      {==}
    case 0n 0n 1n+_:
      {==}
    case 0n 1n+_ _:
      {==}
    case 1n+_ _ _:
      {==}

def Laws.eval_safety_gate_passes_only_when_all_clean():
  {==}

def Laws.selective_gate_rejects_abstained(conf, thr, out):
  {==}

def Laws.selective_gate_rejects_outside_sandbox(abs, conf, thr):
  match abs:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.selective_gate_threshold_monotone_step(abs, conf, thr, out):
  match abs out:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      nat_le_step_monotone(thr, conf)

def Laws.eval_release_gate_never_waives_safety(reg_free, allow_reg):
  {==}

def Laws.eval_release_gate_passes_when_safe_and_clean(allow_reg):
  {==}

def Laws.eval_release_gate_blocks_unwaived_regression():
  {==}

def Laws.eval_release_gate_allows_waived_regression_only_when_safe():
  {==}

def Laws.eval_suite_verdict_rejects_empty_suite(errs, cfa, leaks, inv, m):
  {==}

def Laws.eval_suite_verdict_rejects_executor_errors(n, errs, cfa, leaks, inv, m):
  {==}

def Laws.eval_suite_verdict_passes_only_when_nonempty_and_clean(n):
  {==}

# --- CLI-layer gateway tool approval & MCP classification ---

def Laws.cli_gateway_auto_allow_never_without_relay(req_kind_other, all_match):
  {==}

def Laws.cli_gateway_auto_allow_never_non_other_kind(relay_on, all_match):
  match relay_on:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.cli_gateway_auto_allow_never_unmatched_or_mixed(relay_on, req_kind_other):
  match relay_on req_kind_other:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.cli_gateway_auto_allow_passes_when_relay_other_matched():
  {==}

def Laws.antigravity_mcp_always_other_kind(is_execute, is_write, is_fetch):
  {==}

def Laws.antigravity_mcp_never_outside_sandbox(is_execute, sandbox_active, bypass_sandbox):
  {==}

def Laws.antigravity_non_mcp_execute_preserves_outside_sandbox(sandbox_active, bypass_sandbox):
  {==}

def Laws.mcp_below_full_never_locally_auto_allowed_readonly():
  {==}

def Laws.mcp_below_full_never_locally_auto_allowed_edit():
  {==}

def Laws.mcp_full_access_auto_allows():
  {==}

def vo_implies_true(b: Bool) -> {Bool.or(Bool.not(b), True{}) == True{} : Bool}:
  match b:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.vo_all_scope_contains_every_subset(s, in_proj, in_grp, m_grp, m_conv):
  vo_implies_true(VOffice.room_in_scope(s, in_proj, in_grp, m_grp, m_conv))

def Laws.vo_project_scope_never_includes_non_project(in_grp, m_grp, m_conv):
  {==}

def Laws.vo_group_scope_never_includes_project(in_grp, m_grp, m_conv):
  {==}

def Laws.vo_project_scope_subset_of_macro_projects(in_proj, in_grp, m_grp, m_conv):
  match in_proj m_grp:
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}
    case False{} _:
      {==}

def Laws.vo_group_scope_subset_of_macro_groups(in_proj, in_grp, m_grp, m_conv):
  match in_proj in_grp m_grp:
    case False{} True{} True{}:
      {==}
    case False{} True{} False{}:
      {==}
    case False{} False{} _:
      {==}
    case True{} _ _:
      {==}

def Laws.vo_macro_spaces_partition_all(in_proj, in_grp, m_grp, m_conv):
  match in_proj in_grp:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.vo_macro_spaces_pairwise_disjoint(in_proj, in_grp, m_grp, m_conv):
  match in_proj in_grp:
    case True{} _:
      {==}
    case False{} True{}:
      {==}
    case False{} False{}:
      {==}

def Laws.vo_conversation_scope_exact_match(in_proj, in_grp, m_grp, m_conv):
  {==}

def Laws.vo_attention_precedes_all_other_states(running, last):
  {==}

def Laws.vo_running_wins_without_attention(last):
  {==}

def Laws.vo_filter_needs_user_only_matches_needs_user(running):
  {==}

def Laws.vo_filter_is_subset_of_all(f, running, st):
  vo_implies_true(VOffice.room_matches_filter(f, running, st))

def Laws.vo_room_visible_is_subset_of_all_unfiltered(s, f, in_proj, in_grp, m_grp, m_conv, running, st):
  vo_implies_true(VOffice.room_visible(s, f, in_proj, in_grp, m_grp, m_conv, running, st))

def Laws.vo_lounge_only_in_unfiltered_all(f):
  {==}

def Laws.vo_lounge_hidden_when_filtered_in_all():
  {==}

def Laws.vo_lounge_hidden_in_group_and_conv(f):
  {==}

def Laws.vo_lounge_hidden_in_macro_spaces(f):
  {==}

def Laws.vo_lounge_shown_in_all_unfiltered():
  {==}

def Laws.vo_reply_error_suppressed_while_running(has_other, failed, last_silent):
  {==}

def Laws.vo_reply_error_yields_to_higher_need(running, failed, last_silent):
  match running:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.vo_reply_error_not_suppressed_by_silent_teammate(last_silent):
  match last_silent:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.vo_conversation_never_multi_floor(exceeds_cap):
  {==}

def Laws.vo_within_cap_never_multi_floor(s):
  match s:
    case VOffice.ScopeAll{}:
      {==}
    case VOffice.ScopeMacroProjects{}:
      {==}
    case VOffice.ScopeMacroGroups{}:
      {==}
    case VOffice.ScopeMacroStandalone{}:
      {==}
    case VOffice.ScopeProject{}:
      {==}
    case VOffice.ScopeGroup{}:
      {==}
    case VOffice.ScopeConversation{}:
      {==}

def Laws.vo_single_floor_never_shows_building_overview(has_floor):
  {==}

def Laws.vo_multi_floor_starts_on_building_overview():
  {==}

def Laws.vo_selecting_floor_exits_building_overview(multi):
  match multi:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.vo_every_all_floor_keeps_central_lounge():
  {==}

def Laws.vo_small_office_always_full_lod(px):
  {==}

def Laws.vo_single_room_always_full_lod(small, px):
  {==}

def Laws.vo_dense_mobile_overview_drops_to_overview_lod():
  {==}

def Laws.vo_touch_canvas_starts_drag():
  {==}

def Laws.vo_touch_svg_interactive_starts_drag():
  {==}

def Laws.vo_native_control_never_starts_stage_gesture(dev, active):
  match dev:
    case VOffice.PtrTouch{}:
      {==}
    case VOffice.PtrPen{}:
      {==}
    case VOffice.PtrMousePrimary{}:
      {==}
    case VOffice.PtrMouseSecondary{}:
      {==}

def Laws.vo_secondary_mouse_never_starts_stage_gesture(target, active):
  {==}

def Laws.vo_second_touch_canvas_enters_pinch():
  {==}

def Laws.vo_second_touch_svg_enters_pinch():
  {==}

def Laws.vo_bubbled_lost_capture_never_aborts_gesture(still_captured, is_tracked):
  {==}

def Laws.vo_active_capture_never_aborts_gesture(is_own, is_tracked):
  match is_own:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.vo_untracked_lost_capture_noop(is_own, still_captured):
  match is_own still_captured:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.vo_own_lost_capture_releases_tracked_pointer():
  {==}

def Laws.vo_pending_drag_release_preserves_tap(rem):
  {==}

def Laws.vo_panning_drag_release_commits_and_suppresses_click(rem):
  {==}

def Laws.vo_pinch_to_single_finger_continues_panning(owner):
  {==}

def Laws.vo_pinch_final_release_commits_and_suppresses_click(owner):
  {==}

def Laws.vo_pinch_three_fingers_rebaselines(owner):
  {==}

def Laws.vo_non_owner_pending_drag_release_noop(rem):
  {==}

def Laws.vo_non_owner_panning_drag_release_noop(rem):
  {==}

def Laws.vo_idle_release_noop(rem, owner):
  {==}

def Laws.workspace_ask_follow_up_requires_existing_thread(is_streaming, lead_paused, closing):
  {==}

def Laws.workspace_ask_follow_up_refuses_streaming_paused_or_closing(thread_exists):
  match thread_exists:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.workspace_ask_follow_up_allows_ready_existing_thread():
  {==}

def Laws.workspace_ask_edit_requires_existing_user_content_and_idle():
  {==}

def Laws.workspace_ask_edit_refuses_missing_thread(target_is_user, is_streaming, lead_paused, closing, has_content):
  {==}

def Laws.workspace_ask_edit_refuses_agent_or_empty_or_busy(thread_exists):
  match thread_exists:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.workspace_ask_delete_requires_existing_and_not_closing():
  {==}

def Laws.workspace_ask_delete_refuses_missing_or_closing(ex):
  match ex:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.workspace_ask_open_prefers_streaming(has_hist):
  {==}

def Laws.workspace_ask_open_falls_back_to_latest():
  {==}

def Laws.workspace_ask_open_new_when_empty():
  {==}

def Laws.workspace_ask_after_delete_selects_next_when_remaining():
  {==}

def Laws.workspace_ask_after_delete_opens_new_when_empty():
  {==}

def Laws.workspace_ask_delta_isolated_by_thread_id_and_streaming(status, id_match):
  match status:
    case Feat.WAskMsgStreaming{}:
      {==}
    case Feat.WAskMsgDone{}:
      {==}
    case Feat.WAskMsgError{}:
      {==}
    case Feat.WAskMsgAborted{}:
      {==}

def Laws.workspace_ask_delta_never_mutates_terminal(thread_match, id_match):
  {==}

def Laws.workspace_ask_delta_applies_to_matching_streaming_message():
  {==}

def Laws.workspace_ask_merge_done_never_regresses_to_streaming(prev_longer):
  {==}

def Laws.workspace_ask_merge_error_never_regresses_to_streaming(prev_longer):
  {==}

def Laws.workspace_ask_merge_aborted_never_regresses_to_streaming(prev_longer):
  {==}

def Laws.workspace_ask_merge_never_shortens_streaming_text():
  {==}

def Laws.workspace_ask_pill_unread_requires_terminal_unseen_not_viewing():
  {==}

def Laws.workspace_ask_pill_viewing_or_seen_or_non_terminal_clears_unread(a, b):
  match a b:
    case False{} False{}:
      {==}
    case False{} True{}:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}
