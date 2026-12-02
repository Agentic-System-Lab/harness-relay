import Base
import ./bend/permissions.bend as Perm
import ./bend/orchestrator.bend as Orch
import ./bend/checks.bend as Chk
import ./bend/security.bend as Sec
import ./bend/automations.bend as Auto
import ./bend/features.bend as Feat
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

# --- 2. Turn Orchestration, Steering, Passes & Pause ------------------------

def Laws.synthetic_scheduled_not_by_user():
  {==}

def Laws.synthetic_job_not_by_user():
  {==}

def Laws.synthetic_auto_fix_not_by_user():
  {==}

def Laws.synthetic_suggested_not_by_user():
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

def Laws.auto_team_never_designs_for_schedule(auto_t, keep, ans, ment):
  match auto_t keep:
    case False{} _:
      {==}
    case True{} True{}:
      {==}
    case True{} False{}:
      {==}

def Laws.auto_team_never_designs_for_pause_answer(auto_t, keep, sch, ment):
  match auto_t keep sch:
    case False{} _ _:
      {==}
    case True{} True{} _:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} False{} False{}:
      {==}

# --- 3. Team Checks, Hooks & Auto-Fix ---------------------------------------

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

# --- 4. Security: Auth, CSRF, Push, Fixed Commands & Paths ------------------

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

# --- 5. Automations, Watchers, Tracked Goals & Background Jobs --------------

def Laws.schedule_without_team_skips(p, q, d, f, r, b):
  {==}

def Laws.paused_idle_chat_skips_schedule(q, d, f, b):
  {==}

def Laws.tracked_retry_capped_at_three(s, f, st, d, en, q, wh, extra):
  match s f st d en q wh:
    case False{} _ _ _ _ _ _:
      {==}
    case True{} False{} _ _ _ _ _:
      {==}
    case True{} True{} True{} _ _ _ _:
      {==}
    case True{} True{} False{} True{} _ _ _:
      {==}
    case True{} True{} False{} False{} False{} _ _:
      {==}
    case True{} True{} False{} False{} True{} True{} _:
      {==}
    case True{} True{} False{} False{} True{} False{} True{}:
      {==}
    case True{} True{} False{} False{} True{} False{} False{}:
      not_lt_zero(extra)

def Laws.tracked_retry_never_after_stop(s, f, d, en, q, wh, a):
  match s f:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Laws.tracked_retry_never_for_webhook(s, f, st, d, en, q, a):
  match s f st d en q:
    case False{} _ _ _ _ _:
      {==}
    case True{} False{} _ _ _ _:
      {==}
    case True{} True{} True{} _ _ _:
      {==}
    case True{} True{} False{} True{} _ _:
      {==}
    case True{} True{} False{} False{} False{} _:
      {==}
    case True{} True{} False{} False{} True{} True{}:
      {==}
    case True{} True{} False{} False{} True{} False{}:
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

def Laws.autofix_never_resets_job_wakes(rest):
  {==}

# --- 6. Lead Review, Memory, Suggestions, Notifications & Publish -----------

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
