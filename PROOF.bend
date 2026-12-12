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

def Laws.flagged_never_adds_allow_rule(c, a, o):
  match c a:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.auto_reviewed_never_adds_allow_rule(c, f, o):
  match c:
    case False{}:
      {==}
    case True{}:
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

def Laws.group_with_chats_never_auto_starts():
  {==}

def Laws.empty_group_keeps_start_mode(mode):
  match mode:
    case Proj.StartReview{}:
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

def Laws.project_chat_never_writes_root():
  {==}

def Laws.lead_never_writes_project_goal():
  {==}

def Laws.agent_reply_never_writes_project_goal():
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

def Laws.hand_back_needs_nothing_while_the_team_works(a, b, h):
  {==}

def Laws.approval_comes_before_a_hand_back(c, r, a, b, h):
  {==}

def Laws.question_comes_before_a_hand_back(b, h):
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

# --- Context workspace proofs -----------------------------------------------

def Laws.context_run_granted_only_while_on(p, w, k):
  {==}

def Laws.context_run_never_granted_in_read_only(on, w, k):
  match on:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.context_run_never_granted_on_native_windows(on, p, k):
  match on:
    case False{}:
      {==}
    case True{}:
      match p:
        case Perm.ReadOnly{}:
          {==}
        case Perm.Edit{}:
          {==}
        case Perm.Full{}:
          {==}

def Laws.context_run_never_granted_where_the_sandbox_said_no(on, p, w):
  match on:
    case False{}:
      {==}
    case True{}:
      match p:
        case Perm.ReadOnly{}:
          {==}
        case Perm.Edit{}:
          match w:
            case False{}:
              {==}
            case True{}:
              {==}
        case Perm.Full{}:
          match w:
            case False{}:
              {==}
            case True{}:
              {==}

def Laws.context_run_refused_in_read_only(w, s):
  {==}

def Laws.context_run_refused_on_native_windows(p, s):
  match p:
    case Perm.ReadOnly{}:
      {==}
    case Perm.Edit{}:
      match s:
        case False{}:
          {==}
        case True{}:
          {==}
    case Perm.Full{}:
      match s:
        case False{}:
          {==}
        case True{}:
          {==}

def Laws.context_run_refused_without_the_sandbox(p, w):
  match p:
    case Perm.ReadOnly{}:
      {==}
    case Perm.Edit{}:
      match w:
        case False{}:
          {==}
        case True{}:
          {==}
    case Perm.Full{}:
      match w:
        case False{}:
          {==}
        case True{}:
          {==}

def Laws.context_run_granted_runs_where_the_sandbox_does(on, p, k):
  match on:
    case False{}:
      {==}
    case True{}:
      match p:
        case Perm.ReadOnly{}:
          {==}
        case Perm.Edit{}:
          match k:
            case False{}:
              {==}
            case True{}:
              {==}
        case Perm.Full{}:
          match k:
            case False{}:
              {==}
            case True{}:
              {==}

def Laws.context_sandbox_read_only_at_every_permission(p):
  match p:
    case Perm.ReadOnly{}:
      {==}
    case Perm.Edit{}:
      {==}
    case Perm.Full{}:
      {==}

def Laws.context_sandbox_required_at_every_permission(p):
  match p:
    case Perm.ReadOnly{}:
      {==}
    case Perm.Edit{}:
      {==}
    case Perm.Full{}:
      {==}

def Laws.context_sandbox_reaches_no_host(p):
  match p:
    case Perm.ReadOnly{}:
      {==}
    case Perm.Edit{}:
      {==}
    case Perm.Full{}:
      {==}

def Laws.context_sandbox_writes_no_working_directory(p):
  match p:
    case Perm.ReadOnly{}:
      {==}
    case Perm.Edit{}:
      {==}
    case Perm.Full{}:
      {==}

def Laws.context_index_reads_in_the_sandbox_below_full_access(p):
  match p:
    case Perm.ReadOnly{}:
      {==}
    case Perm.Edit{}:
      {==}
    case Perm.Full{}:
      {==}

def Laws.context_index_server_opens_no_file_below_full_access(p, w, ok):
  match p:
    case Perm.ReadOnly{}:
      match w:
        case True{}:
          match ok:
            case True{}:
              {==}
            case False{}:
              {==}
        case False{}:
          match ok:
            case True{}:
              {==}
            case False{}:
              {==}
    case Perm.Edit{}:
      match w:
        case True{}:
          match ok:
            case True{}:
              {==}
            case False{}:
              {==}
        case False{}:
          match ok:
            case True{}:
              {==}
            case False{}:
              {==}
    case Perm.Full{}:
      match w:
        case True{}:
          match ok:
            case True{}:
              {==}
            case False{}:
              {==}
        case False{}:
          match ok:
            case True{}:
              {==}
            case False{}:
              {==}

def Laws.context_index_reads_a_file_below_full_access_only_in_the_sandbox(p, w, ok):
  match p:
    case Perm.ReadOnly{}:
      match w:
        case True{}:
          match ok:
            case True{}:
              {==}
            case False{}:
              {==}
        case False{}:
          match ok:
            case True{}:
              {==}
            case False{}:
              {==}
    case Perm.Edit{}:
      match w:
        case True{}:
          match ok:
            case True{}:
              {==}
            case False{}:
              {==}
        case False{}:
          match ok:
            case True{}:
              {==}
            case False{}:
              {==}
    case Perm.Full{}:
      match w:
        case True{}:
          match ok:
            case True{}:
              {==}
            case False{}:
              {==}
        case False{}:
          match ok:
            case True{}:
              {==}
            case False{}:
              {==}
def ctx_project_file_kept(r: Proj.ScanReach, m: Bool, c: Bool) -> {Bool.or(Bool.not(Proj.scan_protects(r, m, c)), Bool.not(CtxWs.place_reads(CtxWs.place_of_walk(Proj.scan_protects(r, m, c)), False{}))) == True{} : Bool}:
  match r:
    case Proj.ReadFolder{}:
      match m:
        case True{}:
          {==}
        case False{}:
          match c:
            case True{}:
              {==}
            case False{}:
              {==}
    case Proj.UnreadFolder{}:
      {==}
    case Proj.GoneFolder{}:
      {==}

def ctx_kept_below_full(x: CtxWs.CtxPath) -> {Bool.or(Bool.not(CtxWs.kept_below_full(x)), CtxWs.context_keeps(x)) == True{} : Bool}:
  match x:
    case CtxWs.RelayOwnPath{}:
      {==}
    case CtxWs.RunFolderPath{}:
      {==}
    case CtxWs.OtherWorktreePath{}:
      {==}
    case CtxWs.ProjectGitPath{}:
      {==}
    case CtxWs.ProjectFilePath{r, m, c}:
      ctx_project_file_kept(r, m, c)
    case CtxWs.OwnPath{}:
      {==}

def Laws.context_keeps_what_a_member_run_keeps(q, x):
  match q:
    case Perm.ReadOnly{}:
      ctx_kept_below_full(x)
    case Perm.Edit{}:
      ctx_kept_below_full(x)
    case Perm.Full{}:
      {==}

def Laws.context_keeps_a_secret_file_found(within, ok, c):
  match within:
    case False{}:
      {==}
    case True{}:
      match ok:
        case True{}:
          {==}
        case False{}:
          {==}

def Laws.context_keeps_an_unread_folder_whole(m, c):
  {==}

def Laws.context_reads_its_own_folders():
  {==}

# A path the place keeps is refused before the file is opened, whatever else holds.
def ctx_kept_index_unopened(n: Bool, i: Bool, g: Bool, r: Bool, w: Bool, l: Bool, s: Bool, b: Bool) -> {CtxWs.is_unopened(CtxWs.context_index_outcome(n, i, g, True{}, r, w, l, s, b)) == True{} : Bool}:
  match n:
    case True{}:
      {==}
    case False{}:
      match i:
        case False{}:
          {==}
        case True{}:
          match g:
            case True{}:
              {==}
            case False{}:
              {==}

def ctx_project_file_unopened(rr: Proj.ScanReach, m: Bool, c: Bool, n: Bool, i: Bool, g: Bool, r: Bool, w: Bool, l: Bool, s: Bool, b: Bool) -> {Bool.or(Bool.not(Proj.scan_protects(rr, m, c)), CtxWs.is_unopened(CtxWs.context_index_outcome(n, i, g, Bool.not(CtxWs.place_reads(CtxWs.place_of_walk(Proj.scan_protects(rr, m, c)), False{})), r, w, l, s, b))) == True{} : Bool}:
  match rr:
    case Proj.ReadFolder{}:
      match m:
        case True{}:
          ctx_kept_index_unopened(n, i, g, r, w, l, s, b)
        case False{}:
          match c:
            case True{}:
              ctx_kept_index_unopened(n, i, g, r, w, l, s, b)
            case False{}:
              {==}
    case Proj.UnreadFolder{}:
      ctx_kept_index_unopened(n, i, g, r, w, l, s, b)
    case Proj.GoneFolder{}:
      {==}

def ctx_index_below_full(x: CtxWs.CtxPath, n: Bool, i: Bool, g: Bool, r: Bool, w: Bool, l: Bool, s: Bool, b: Bool) -> {Bool.or(Bool.not(CtxWs.kept_below_full(x)), CtxWs.is_unopened(CtxWs.context_index_outcome(n, i, g, CtxWs.context_keeps(x), r, w, l, s, b))) == True{} : Bool}:
  match x:
    case CtxWs.RelayOwnPath{}:
      ctx_kept_index_unopened(n, i, g, r, w, l, s, b)
    case CtxWs.RunFolderPath{}:
      ctx_kept_index_unopened(n, i, g, r, w, l, s, b)
    case CtxWs.OtherWorktreePath{}:
      ctx_kept_index_unopened(n, i, g, r, w, l, s, b)
    case CtxWs.ProjectGitPath{}:
      ctx_kept_index_unopened(n, i, g, r, w, l, s, b)
    case CtxWs.ProjectFilePath{rr, m, c}:
      ctx_project_file_unopened(rr, m, c, n, i, g, r, w, l, s, b)
    case CtxWs.OwnPath{}:
      {==}

def Laws.context_index_never_opens_what_a_member_run_keeps(q, x, n, i, g, r, w, l, s, b):
  match q:
    case Perm.ReadOnly{}:
      ctx_index_below_full(x, n, i, g, r, w, l, s, b)
    case Perm.Edit{}:
      ctx_index_below_full(x, n, i, g, r, w, l, s, b)
    case Perm.Full{}:
      {==}

# Below full access, what a question about a host answers is the only way in.
def ctx_asked_only_if_allowed(a: CtxWs.HostAsk, al: Bool, l: Bool, u: Bool) -> {Bool.or(Bool.not(CtxWs.asked_by(a, CtxWs.HostVerdict{al, l, u})), Bool.or(False{}, Bool.or(al, Bool.or(l, u)))) == True{} : Bool}:
  match a:
    case CtxWs.AskNobody{}:
      {==}
    case CtxWs.AskAttended{}:
      match al:
        case True{}:
          {==}
        case False{}:
          match l:
            case True{}:
              {==}
            case False{}:
              match u:
                case True{}:
                  {==}
                case False{}:
                  {==}
    case CtxWs.AskUnattended{}:
      match al:
        case True{}:
          {==}
        case False{}:
          match l:
            case True{}:
              {==}
            case False{}:
              {==}

def Laws.context_fetch_reaches_a_host_only_at_full_access_or_allowed(p, a, al, l, u):
  match p:
    case Perm.ReadOnly{}:
      ctx_asked_only_if_allowed(a, al, l, u)
    case Perm.Edit{}:
      ctx_asked_only_if_allowed(a, al, l, u)
    case Perm.Full{}:
      {==}

def Laws.context_fetch_asking_nobody_reaches_nothing_below_full_access(p, v):
  match p:
    case Perm.ReadOnly{}:
      {==}
    case Perm.Edit{}:
      {==}
    case Perm.Full{}:
      {==}

def Laws.context_fetch_unattended_reaches_only_what_is_always_allowed(p, u):
  match p:
    case Perm.ReadOnly{}:
      {==}
    case Perm.Edit{}:
      {==}
    case Perm.Full{}:
      {==}

def Laws.context_fetch_asks_nothing_at_full_access(a, v):
  {==}

def ctx_refused_first_reaches_nothing(p: Perm.Permission, a: CtxWs.HostAsk, v: CtxWs.HostVerdict, same: Bool) -> {CtxWs.reaches_any(CtxWs.reach_of(CtxWs.asked_by(a, CtxWs.HostVerdict{False{}, False{}, False{}}), CtxWs.second_allowed(same, p, a, v))) == False{} : Bool}:
  match a:
    case CtxWs.AskNobody{}:
      {==}
    case CtxWs.AskAttended{}:
      {==}
    case CtxWs.AskUnattended{}:
      {==}

def Laws.context_fetch_reaches_nothing_past_a_refused_first_host(p, a, v, same):
  match p:
    case Perm.ReadOnly{}:
      ctx_refused_first_reaches_nothing(Perm.ReadOnly{}, a, v, same)
    case Perm.Edit{}:
      ctx_refused_first_reaches_nothing(Perm.Edit{}, a, v, same)
    case Perm.Full{}:
      {==}

# The first host's answers, when the second's was no: the redirect's host is not reached.
def ctx_second_refused_attended(f: CtxWs.HostVerdict) -> {Bool.not(CtxWs.reaches_second(CtxWs.reach_of(CtxWs.asked_host_allowed(False{}, f), False{}))) == True{} : Bool}:
  match f:
    case CtxWs.HostVerdict{fal, fl, fu}:
      match fal:
        case True{}:
          {==}
        case False{}:
          match fl:
            case True{}:
              {==}
            case False{}:
              match fu:
                case True{}:
                  {==}
                case False{}:
                  {==}

def ctx_second_refused_unattended(f: CtxWs.HostVerdict) -> {Bool.not(CtxWs.reaches_second(CtxWs.reach_of(CtxWs.asked_host_allowed(True{}, f), False{}))) == True{} : Bool}:
  match f:
    case CtxWs.HostVerdict{fal, fl, fu}:
      match fal:
        case True{}:
          {==}
        case False{}:
          match fl:
            case True{}:
              {==}
            case False{}:
              {==}

def ctx_redirect_asked(a: CtxWs.HostAsk, f: CtxWs.HostVerdict, v: CtxWs.HostVerdict) -> {Bool.or(CtxWs.asked_by(a, v), Bool.not(CtxWs.reaches_second(CtxWs.reach_of(CtxWs.asked_by(a, f), CtxWs.asked_by(a, v))))) == True{} : Bool}:
  match a:
    case CtxWs.AskNobody{}:
      {==}
    case CtxWs.AskAttended{}:
      match v:
        case CtxWs.HostVerdict{al, l, u}:
          match al:
            case True{}:
              {==}
            case False{}:
              match l:
                case True{}:
                  {==}
                case False{}:
                  match u:
                    case True{}:
                      {==}
                    case False{}:
                      ctx_second_refused_attended(f)
    case CtxWs.AskUnattended{}:
      match v:
        case CtxWs.HostVerdict{al, l, u}:
          match al:
            case True{}:
              {==}
            case False{}:
              match l:
                case True{}:
                  {==}
                case False{}:
                  ctx_second_refused_unattended(f)

def Laws.context_fetch_redirect_needs_its_own_approval(same, p, a, f, v):
  match same:
    case True{}:
      {==}
    case False{}:
      match p:
        case Perm.ReadOnly{}:
          ctx_redirect_asked(a, f, v)
        case Perm.Edit{}:
          ctx_redirect_asked(a, f, v)
        case Perm.Full{}:
          {==}

def Laws.context_fetch_never_reaches_a_nearby_address(p, a, v, h, c):
  match h:
    case False{}:
      {==}
    case True{}:
      match c:
        case False{}:
          {==}
        case True{}:
          {==}

def Laws.context_fetch_only_http(p, a, v, c, n):
  {==}

def Laws.context_fetch_never_sends_url_credentials(p, a, v, h, n):
  match h:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.context_index_never_opens_a_withheld_file(n, i, g, k, r, l, s, b):
  match n:
    case True{}:
      {==}
    case False{}:
      match i:
        case False{}:
          {==}
        case True{}:
          match g:
            case True{}:
              {==}
            case False{}:
              match k:
                case True{}:
                  {==}
                case False{}:
                  match r:
                    case False{}:
                      {==}
                    case True{}:
                      {==}

def Laws.context_index_refuses_a_nul_unopened(i, g, k, r, w, l, s, b):
  {==}

def Laws.context_index_refuses_outside_the_roots_unopened(n, g, k, r, w, l, s, b):
  match n:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.context_index_refuses_dot_git_unopened(n, i, k, r, w, l, s, b):
  match n:
    case True{}:
      {==}
    case False{}:
      match i:
        case False{}:
          {==}
        case True{}:
          {==}

def Laws.context_index_refuses_a_kept_path_unopened(n, i, g, r, w, l, s, b):
  match n:
    case True{}:
      {==}
    case False{}:
      match i:
        case False{}:
          {==}
        case True{}:
          match g:
            case True{}:
              {==}
            case False{}:
              {==}

def Laws.context_index_refuses_a_non_regular_file_unopened(n, i, g, k, w, l, s, b):
  match n:
    case True{}:
      {==}
    case False{}:
      match i:
        case False{}:
          {==}
        case True{}:
          match g:
            case True{}:
              {==}
            case False{}:
              match k:
                case True{}:
                  {==}
                case False{}:
                  {==}

def Laws.context_index_refuses_several_links_unopened(n, i, g, k, r, w, s, b):
  match n:
    case True{}:
      {==}
    case False{}:
      match i:
        case False{}:
          {==}
        case True{}:
          match g:
            case True{}:
              {==}
            case False{}:
              match k:
                case True{}:
                  {==}
                case False{}:
                  match r:
                    case False{}:
                      {==}
                    case True{}:
                      match w:
                        case True{}:
                          {==}
                        case False{}:
                          {==}

def Laws.context_index_refuses_an_oversize_file_unopened(n, i, g, k, r, w, l, b):
  match n:
    case True{}:
      {==}
    case False{}:
      match i:
        case False{}:
          {==}
        case True{}:
          match g:
            case True{}:
              {==}
            case False{}:
              match k:
                case True{}:
                  {==}
                case False{}:
                  match r:
                    case False{}:
                      {==}
                    case True{}:
                      match w:
                        case True{}:
                          {==}
                        case False{}:
                          match l:
                            case True{}:
                              {==}
                            case False{}:
                              {==}

def Laws.context_index_refuses_a_binary_file():
  {==}

# Steering's target is a page dump that `context_fetch` could read, whether or not the CLI asks (`x`).
def ctx_steer_target_is_a_page_dump(x: Bool, call: CtxWs.CtxHookCall) -> {Bool.and(Bool.and(x, CtxWs.steer_target(call)), Bool.not(CtxWs.page_dump_of(call))) == False{} : Bool}:
  match x:
    case False{}:
      {==}
    case True{}:
      match call:
        case CtxWs.HookCommand{d, f}:
          match d:
            case False{}:
              {==}
            case True{}:
              match f:
                case False{}:
                  {==}
                case True{}:
                  {==}
        case CtxWs.HookOther{}:
          {==}

def ctx_steer_target_is_fetchable(x: Bool, call: CtxWs.CtxHookCall) -> {Bool.and(Bool.and(x, CtxWs.steer_target(call)), Bool.not(CtxWs.fetchable_of(call))) == False{} : Bool}:
  match x:
    case False{}:
      {==}
    case True{}:
      match call:
        case CtxWs.HookCommand{d, f}:
          match d:
            case False{}:
              {==}
            case True{}:
              match f:
                case False{}:
                  {==}
                case True{}:
                  {==}
        case CtxWs.HookOther{}:
          {==}

def Laws.context_steer_refuses_only_page_dumps(cli, c, a, call):
  ctx_steer_target_is_a_page_dump(CtxWs.asked_before(cli, c, a), call)

def Laws.context_steer_never_refuses_what_context_fetch_cannot_read(cli, c, a, call):
  ctx_steer_target_is_fetchable(CtxWs.asked_before(cli, c, a), call)

def Laws.context_steer_looks_up_only_with_full_access():
  {==}

def Laws.context_steer_below_full_access_reads_the_url_alone(t, p):
  match t:
    case True{}:
      match p:
        case True{}:
          {==}
        case False{}:
          {==}
    case False{}:
      match p:
        case True{}:
          {==}
        case False{}:
          {==}

def Laws.context_steer_with_full_access_lets_a_host_not_found_public_through(t):
  match t:
    case True{}:
      {==}
    case False{}:
      {==}

def Laws.context_before_refuses_only_page_dumps_the_team_let_pass(cli, c, a, call):
  ctx_steer_target_is_a_page_dump(CtxWs.asked_before(cli, c, a), call)

def Laws.context_before_keeps_the_teams_refusal(cli, c, a, call):
  {==}

def Laws.context_steer_starts_no_program_more(cli, a, call):
  match cli:
    case CtxWs.HookClaude{}:
      {==}
    case CtxWs.HookPi{}:
      {==}
    case CtxWs.HookProgramBoth{}:
      {==}
    case CtxWs.HookProgramReplaces{}:
      {==}
    case CtxWs.HookNone{}:
      {==}

def Laws.context_pis_gate_asks_with_the_teams_before_hooks_of_any_kind(c, a):
  {==}

def Laws.context_pi_steers_only_where_its_gate_asks(c, call):
  {==}

def Laws.context_pi_steers_with_the_teams_before_hooks_on_edits_only():
  {==}

def Laws.context_hooks_add_no_before_kind_to_codex_or_copilot(c, p):
  {==}

def Laws.context_hooks_add_no_before_kind_to_muse(c, p):
  {==}

def Laws.context_hooks_add_an_after_hook_to_codex_or_copilot_only_with_a_program(c):
  match c:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.context_hooks_add_an_after_hook_to_muse_only_with_a_program(c):
  match c:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.context_hooks_add_an_after_hook_to_codex_or_copilot_with_a_program(c):
  match c:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.context_hooks_add_an_after_hook_to_muse_with_a_program(c):
  match c:
    case False{}:
      {==}
    case True{}:
      {==}

def Laws.context_hooks_leave_pis_gate_as_the_team_has_it(c, p):
  {==}

def Laws.context_hooks_never_for_a_cli_without_hooks(w, c, p):
  match w:
    case CtxWs.HookBefore{}:
      {==}
    case CtxWs.HookAfter{}:
      {==}

def Laws.context_capture_never_replaces_a_context_tools_output(cli, k, p, a, c, o):
  match cli:
    case CtxWs.HookClaude{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case True{}:
              {==}
            case False{}:
              match a:
                case True{}:
                  {==}
                case False{}:
                  match c:
                    case False{}:
                      {==}
                    case True{}:
                      {==}
    case CtxWs.HookPi{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case True{}:
              {==}
            case False{}:
              match a:
                case True{}:
                  {==}
                case False{}:
                  match c:
                    case False{}:
                      {==}
                    case True{}:
                      {==}
    case CtxWs.HookProgramBoth{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case True{}:
              {==}
            case False{}:
              match a:
                case True{}:
                  {==}
                case False{}:
                  match c:
                    case False{}:
                      {==}
                    case True{}:
                      {==}
    case CtxWs.HookProgramReplaces{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case True{}:
              {==}
            case False{}:
              match a:
                case True{}:
                  {==}
                case False{}:
                  match c:
                    case False{}:
                      {==}
                    case True{}:
                      {==}
    case CtxWs.HookNone{}:
      {==}

def Laws.context_capture_never_replaces_a_short_output(cli, k, p, a, c, t):
  match cli:
    case CtxWs.HookClaude{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case True{}:
              {==}
            case False{}:
              match a:
                case True{}:
                  {==}
                case False{}:
                  match c:
                    case False{}:
                      {==}
                    case True{}:
                      match t:
                        case False{}:
                          {==}
                        case True{}:
                          {==}
    case CtxWs.HookPi{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case True{}:
              {==}
            case False{}:
              match a:
                case True{}:
                  {==}
                case False{}:
                  match c:
                    case False{}:
                      {==}
                    case True{}:
                      match t:
                        case False{}:
                          {==}
                        case True{}:
                          {==}
    case CtxWs.HookProgramBoth{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case True{}:
              {==}
            case False{}:
              match a:
                case True{}:
                  {==}
                case False{}:
                  match c:
                    case False{}:
                      {==}
                    case True{}:
                      match t:
                        case False{}:
                          {==}
                        case True{}:
                          {==}
    case CtxWs.HookProgramReplaces{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case True{}:
              {==}
            case False{}:
              match a:
                case True{}:
                  {==}
                case False{}:
                  match c:
                    case False{}:
                      {==}
                    case True{}:
                      match t:
                        case False{}:
                          {==}
                        case True{}:
                          {==}
    case CtxWs.HookNone{}:
      {==}

def Laws.context_capture_only_a_commands_output(cli, k, p, a, t, o):
  match cli:
    case CtxWs.HookClaude{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case True{}:
              {==}
            case False{}:
              match a:
                case False{}:
                  {==}
                case True{}:
                  {==}
    case CtxWs.HookPi{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case True{}:
              {==}
            case False{}:
              match a:
                case False{}:
                  {==}
                case True{}:
                  {==}
    case CtxWs.HookProgramBoth{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case True{}:
              {==}
            case False{}:
              match a:
                case False{}:
                  {==}
                case True{}:
                  {==}
    case CtxWs.HookProgramReplaces{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case True{}:
              {==}
            case False{}:
              match a:
                case False{}:
                  {==}
                case True{}:
                  {==}
    case CtxWs.HookNone{}:
      {==}

def Laws.context_capture_never_for_a_call_that_keeps_its_result(cli, p, a, c, t, o):
  match cli:
    case CtxWs.HookClaude{}:
      {==}
    case CtxWs.HookPi{}:
      {==}
    case CtxWs.HookProgramBoth{}:
      {==}
    case CtxWs.HookProgramReplaces{}:
      {==}
    case CtxWs.HookNone{}:
      {==}

def Laws.context_capture_never_for_files_it_printed(cli, k, a, c, t, o):
  match cli:
    case CtxWs.HookClaude{}:
      match k:
        case False{}:
          {==}
        case True{}:
          {==}
    case CtxWs.HookPi{}:
      match k:
        case False{}:
          {==}
        case True{}:
          {==}
    case CtxWs.HookProgramBoth{}:
      match k:
        case False{}:
          {==}
        case True{}:
          {==}
    case CtxWs.HookProgramReplaces{}:
      match k:
        case False{}:
          {==}
        case True{}:
          {==}
    case CtxWs.HookNone{}:
      {==}

def Laws.context_capture_once_a_command_a_turn(cli, k, p, c, t, o):
  match cli:
    case CtxWs.HookClaude{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case False{}:
              {==}
            case True{}:
              {==}
    case CtxWs.HookPi{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case False{}:
              {==}
            case True{}:
              {==}
    case CtxWs.HookProgramBoth{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case False{}:
              {==}
            case True{}:
              {==}
    case CtxWs.HookProgramReplaces{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case False{}:
              {==}
            case True{}:
              {==}
    case CtxWs.HookNone{}:
      {==}

def Laws.context_nudge_at_most_three_a_turn(cli, k, p, c, t, o, f, n):
  match cli:
    case CtxWs.HookClaude{}:
      {==}
    case CtxWs.HookPi{}:
      {==}
    case CtxWs.HookProgramBoth{}:
      match k:
        case False{}:
          {==}
        case True{}:
          match p:
            case True{}:
              {==}
            case False{}:
              match c:
                case False{}:
                  {==}
                case True{}:
                  match t:
                    case True{}:
                      {==}
                    case False{}:
                      match o:
                        case False{}:
                          {==}
                        case True{}:
                          match f:
                            case True{}:
                              {==}
                            case False{}:
                              match n:
                                case 0n:
                                  {==}
                                case 1n+np:
                                  {==}
    case CtxWs.HookProgramReplaces{}:
      {==}
    case CtxWs.HookNone{}:
      {==}

def Laws.context_nudge_never_for_context_tools(cli, k, p, c, sent, f, o):
  match cli:
    case CtxWs.HookClaude{}:
      {==}
    case CtxWs.HookPi{}:
      {==}
    case CtxWs.HookProgramBoth{}:
      match k:
        case False{}:
          {==}
        case True{}:
          match p:
            case True{}:
              {==}
            case False{}:
              match c:
                case False{}:
                  {==}
                case True{}:
                  {==}
    case CtxWs.HookProgramReplaces{}:
      {==}
    case CtxWs.HookNone{}:
      {==}

def Laws.context_nudge_never_where_the_answer_replaces_the_result(k, p, sent, f, c, t, o):
  {==}

def Laws.context_nudge_never_beside_a_replacement(cli, k, p, a, c, t, o, sent, f):
  match cli:
    case CtxWs.HookClaude{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case True{}:
              {==}
            case False{}:
              match a:
                case True{}:
                  {==}
                case False{}:
                  match c:
                    case False{}:
                      {==}
                    case True{}:
                      match t:
                        case True{}:
                          {==}
                        case False{}:
                          match o:
                            case False{}:
                              {==}
                            case True{}:
                              {==}
    case CtxWs.HookPi{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case True{}:
              {==}
            case False{}:
              match a:
                case True{}:
                  {==}
                case False{}:
                  match c:
                    case False{}:
                      {==}
                    case True{}:
                      match t:
                        case True{}:
                          {==}
                        case False{}:
                          match o:
                            case False{}:
                              {==}
                            case True{}:
                              {==}
    case CtxWs.HookProgramBoth{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case True{}:
              {==}
            case False{}:
              match a:
                case True{}:
                  {==}
                case False{}:
                  match c:
                    case False{}:
                      {==}
                    case True{}:
                      match t:
                        case True{}:
                          {==}
                        case False{}:
                          match o:
                            case False{}:
                              {==}
                            case True{}:
                              {==}
    case CtxWs.HookProgramReplaces{}:
      match k:
        case True{}:
          {==}
        case False{}:
          match p:
            case True{}:
              {==}
            case False{}:
              match a:
                case True{}:
                  {==}
                case False{}:
                  match c:
                    case False{}:
                      {==}
                    case True{}:
                      match t:
                        case True{}:
                          {==}
                        case False{}:
                          match o:
                            case False{}:
                              {==}
                            case True{}:
                              {==}
    case CtxWs.HookNone{}:
      {==}

def Laws.context_hooks_go_only_when_context_workspaces_alone(u, s):
  {==}

def Laws.context_hooks_never_go_for_a_stopped_turn(o, u):
  match o:
    case False{}:
      {==}
    case True{}:
      match u:
        case False{}:
          {==}
        case True{}:
          {==}

def Laws.context_hooks_with_the_teams_never_go(u, s):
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
