import Base
import ./permissions.bend as P

# Formal model of Lead Review, Long-Term Memory, Suggestions to Explore,
# Notifications/Inbox, and App Previews/Publishing.
# Mirrors src/server/reviewer.ts, src/server/memory.ts, src/server/suggestions.ts,
# src/shared/notify.ts, src/server/inbox.ts, src/server/publish/.

# Lead review toggle: a lead team design NEVER changes `leadReview`; only the user switches it.
def apply_design_lead_review(current_setting: Bool, lead_proposed: Bool) -> Bool:
  current_setting

# Whether lead review runs at the end of a team run (`reviewsNow()`).
def can_run_lead_review(
  lead_review_on: Bool,
  has_new_non_pass_reply: Bool,
  was_stopped: Bool,
  is_paused: Bool,
  has_queued_run: Bool,
  is_design_run: Bool
) -> Bool:
  Bool.and(lead_review_on,
    Bool.and(has_new_non_pass_reply,
      Bool.and(Bool.not(was_stopped),
        Bool.and(Bool.not(is_paused),
          Bool.and(Bool.not(has_queued_run), Bool.not(is_design_run))))))

# Long-term memory write/delete guard (`src/server/memory.ts`).
type MemoryAction is Data:
  MemEdit{}
  MemDelete{}

def can_agent_touch_memory(
  action: MemoryAction,
  authored_by_user: Bool,
  pinned_by_user: Bool
) -> Bool:
  match action:
    case MemDelete{}:
      False{}
    case MemEdit{}:
      Bool.and(Bool.not(authored_by_user), Bool.not(pinned_by_user))

# Long-term memory review governance (`memoryNeedsReview()` in src/shared/memory.ts,
# `LongTermMemory.applyOps()`, `LongTermMemory.add()`, `applyTidy()`):
# - User writes in Settings take effect immediately (`MemActorUser{}` -> `False{}`).
# - Agent or lead-tidy writes to global `everywhere` scope ALWAYS enter `pending`, even when `review` is off.
# - Folder-scoped writes follow `review` (or wait when correcting a user's own note).
type MemoryScopeKind is Data:
  ScopeProject{}
  ScopeEverywhere{}

type MemoryActor is Data:
  MemActorUser{}
  MemActorAgent{}
  MemActorLead{}

def memory_needs_review(
  actor: MemoryActor,
  scope: MemoryScopeKind,
  review_on: Bool,
  replaces_user_note: Bool
) -> Bool:
  match actor:
    case MemActorUser{}:
      False{}
    case _:
      match scope:
        case ScopeEverywhere{}:
          True{}
        case ScopeProject{}:
          Bool.or(review_on, replaces_user_note)

# Exploration chat permissions (`Orchestrator.startExploration()`).
# Without a safe editable folder, auto-exploration ALWAYS falls back to ReadOnly + Deny.
def exploration_settings(has_folder: Bool, edit_allowed: Bool) -> P.PermSettings:
  match has_folder edit_allowed:
    case True{} True{}:
      P.PermSettings{P.Edit{}, P.Auto{}}
    case _ _:
      P.PermSettings{P.ReadOnly{}, P.Deny{}}

# Notification after comparing needs and reply IDs (alertFor in src/shared/notify.ts).
# new_need is the unsuppressed need after the branch and run-start checks.

type RunEndKind is Data:
  EndNone{}
  EndDone{}
  EndError{}
  EndStopped{}

type AlertKind is Data:
  AlertNone{}
  AlertNeed{}
  AlertDone{}
  AlertError{}

def alert_transition(
  is_initial_snapshot: Bool,
  has_new_need: Bool,
  has_new_reply: Bool,
  run_end: RunEndKind
) -> AlertKind:
  match is_initial_snapshot has_new_need has_new_reply run_end:
    case _ True{} _ _:
      AlertNeed{}
    case False{} False{} True{} EndDone{}:
      AlertDone{}
    case False{} False{} True{} EndError{}:
      AlertError{}
    case _ _ _ _:
      AlertNone{}

# Whether a conversation's latest reply is new since the alerts' last look, its has_new_reply above
# (`AlertTracker` on the server's complete lists, src/shared/notify.ts): its reply changed since that look;
# or the conversation was made since then (`madeSince()`, `newConversationNews()`), so the reply it has came
# since then too, its run over or still ending at the look that first saw it; but not a branch's, whose
# replies were copied.
def reply_is_new(made_since: Bool, is_branch: Bool, has_reply: Bool, reply_changed: Bool) -> Bool:
  match made_since is_branch has_reply:
    case _ _ False{}:
      False{}
    case True{} False{} True{}:
      True{}
    case _ _ _:
      reply_changed

# Harness Relay handing a chat back to the user at one of its limits (`handBackNote()` in
# src/shared/handBack.ts): the relay's handoffs ran out, jobs or a project's other tasks woke the team too
# often in a row, or the team checks' automatic fixes ran out. A note the user settled another way (checks
# skipped, or passing when checked again) is an ordinary note again.
# A chat's messages, newest first: Relay's note that hands the chat back, another note of Relay's
# (the lead agent's review, a stop, a skipped time), or anything else (a message of the user's, an
# automation's, a job's or a project's; an agent reply).
type ChatEntry is Data:
  EntryHandBack{}
  EntryNote{}
  EntryMessage{}

# The chat waits for the user: the hand-back note came after every message and reply. Relay's other
# notes leave it waiting; whatever continues the chat ends it.
def handed_back(msgs_rev: List<&2, ChatEntry>) -> Bool:
  match msgs_rev:
    case Nil{}:
      False{}
    case Con{EntryHandBack{}, _}:
      True{}
    case Con{EntryNote{}, rest}:
      handed_back(rest)
    case Con{EntryMessage{}, _}:
      False{}

# What a chat needs from the user now, the most urgent first (`needsOf()` in src/shared/notify.ts):
# an approval and a team to confirm whatever else; a question, a goal held up and a hand-back
# only while no run goes on.
type NeedKind is Data:
  NeedNone{}
  NeedApproval{}
  NeedConfirm{}
  NeedAnswer{}
  NeedBlocked{}
  NeedHandoff{}
  NeedHandBack{}

def needs_of(
  waiting: Bool,
  confirm: Bool,
  running: Bool,
  asking: Bool,
  blocked: Bool,
  handoff: Bool,
  handed_back: Bool
) -> NeedKind:
  match waiting confirm:
    case True{} _:
      NeedApproval{}
    case False{} True{}:
      NeedConfirm{}
    case False{} False{}:
      match running:
        case True{}:
          NeedNone{}
        case False{}:
          match asking blocked handoff handed_back:
            case True{} _ _ _:
              NeedAnswer{}
            case False{} True{} _ _:
              NeedBlocked{}
            case False{} False{} True{} _:
              NeedHandoff{}
            case False{} False{} False{} True{}:
              NeedHandBack{}
            case False{} False{} False{} False{}:
              NeedNone{}

# App publishing gate (`src/server/publish/`).
def can_publish_app(
  user_confirmed_public: Bool,
  same_browser_session: Bool,
  snapshot_unchanged: Bool
) -> Bool:
  Bool.and(user_confirmed_public, Bool.and(same_browser_session, snapshot_unchanged))

# Meeting notes (`src/server/meetings.ts`): single active recording per server, lease/silence
# expiry, segment append guard, and conversation-scoped agent transcript reads.
type MeetingState is Data:
  MeetPrep{}
  MeetRecording{}
  MeetPaused{}
  MeetEnded{}

type MeetingStartOutcome is Data:
  MeetStarted{}
  MeetConflict{}

def meeting_start_gate(other_recording: Bool) -> MeetingStartOutcome:
  match other_recording:
    case True{}:
      MeetConflict{}
    case False{}:
      MeetStarted{}

def meeting_lease_tick(
  state: MeetingState,
  lease_expired: Bool,
  silent_expired: Bool
) -> MeetingState:
  match state lease_expired silent_expired:
    case MeetRecording{} True{} _:
      MeetPaused{}
    case MeetRecording{} False{} True{}:
      MeetEnded{}
    case _ _ _:
      state

def can_agent_read_meeting(same_conversation: Bool, has_meeting: Bool) -> Bool:
  Bool.and(same_conversation, has_meeting)

def can_append_meeting_audio(state: MeetingState, within_segment_limit: Bool) -> Bool:
  match state within_segment_limit:
    case MeetRecording{} True{}:
      True{}
    case MeetPaused{} True{}:
      True{}
    case _ _:
      False{}

# End & summarize (`src/shared/meeting.ts`): optional custom instructions are included only when
# provided as a non-blank string, and never alter the first-line summary request marker or the
# team auto-format consistency rule.
type SummaryTemplate is Data:
  SumAuto{}
  SumOnepage{}
  SumDecisions{}
  SumClient{}

type SummaryRunner is Data:
  SumTeam{}
  SumLead{}

type SummaryPromptShape is Data:
  SumPrompt{keeps_opening: Bool, includes_team_format_note: Bool, includes_instructions: Bool}

def meeting_summary_includes_instructions(is_string: Bool, non_blank: Bool) -> Bool:
  Bool.and(is_string, non_blank)

def meeting_summary_team_format_note(template: SummaryTemplate, runner: SummaryRunner) -> Bool:
  match template runner:
    case SumAuto{} SumTeam{}:
      True{}
    case _ _:
      False{}

def meeting_summary_prompt_shape(
  template: SummaryTemplate,
  runner: SummaryRunner,
  instr_is_string: Bool,
  instr_non_blank: Bool
) -> SummaryPromptShape:
  SumPrompt{
    True{},
    meeting_summary_team_format_note(template, runner),
    meeting_summary_includes_instructions(instr_is_string, instr_non_blank)
  }

def meeting_summary_keeps_opening(shape: SummaryPromptShape) -> Bool:
  match shape:
    case SumPrompt{keeps, _, _}:
      keeps

# Transcript file upload validation (`src/shared/meeting.ts`): accepts only supported text
# transcript types within the byte limit, non-binary, and with at least one parsed segment.
type TranscriptUploadOutcome is Data:
  UploadOk{}
  UploadUnsupportedType{}
  UploadTooLarge{}
  UploadBinary{}
  UploadEmpty{}

def transcript_upload_gate(
  type_ok: Bool,
  within_size_limit: Bool,
  is_binary: Bool,
  has_segments: Bool
) -> TranscriptUploadOutcome:
  match type_ok within_size_limit is_binary has_segments:
    case False{} _ _ _:
      UploadUnsupportedType{}
    case True{} False{} _ _:
      UploadTooLarge{}
    case True{} True{} True{} _:
      UploadBinary{}
    case True{} True{} False{} False{}:
      UploadEmpty{}
    case True{} True{} False{} True{}:
      UploadOk{}

# Voice input (`src/server/voice.ts`): local vs. cloud readiness and OpenAI-compatible API routing.
type VoiceMode is Data:
  VoiceLocal{}
  VoiceCloud{}

def voice_is_ready(
  mode: VoiceMode,
  local_engine_ok: Bool,
  local_model_ok: Bool,
  cloud_backend_ok: Bool,
  cloud_model_ok: Bool
) -> Bool:
  match mode:
    case VoiceLocal{}:
      Bool.and(local_engine_ok, local_model_ok)
    case VoiceCloud{}:
      Bool.and(cloud_backend_ok, cloud_model_ok)

type CloudApiSetting is Data:
  ApiAuto{}
  ApiTranscriptions{}
  ApiChatAudio{}

type CloudApiResolved is Data:
  ResolvedTranscriptions{}
  ResolvedChatAudio{}

def resolve_cloud_api(
  setting: CloudApiSetting,
  is_multimodal_host: Bool,
  is_multimodal_model: Bool
) -> CloudApiResolved:
  match setting is_multimodal_host is_multimodal_model:
    case ApiTranscriptions{} _ _:
      ResolvedTranscriptions{}
    case ApiChatAudio{} _ _:
      ResolvedChatAudio{}
    case ApiAuto{} True{} _:
      ResolvedChatAudio{}
    case ApiAuto{} False{} True{}:
      ResolvedChatAudio{}
    case ApiAuto{} False{} False{}:
      ResolvedTranscriptions{}

type VoicePlatform is Data:
  VoiceMac{}
  VoiceOtherOs{}

type VoiceEngineInstaller is Data:
  VoiceInstDownload{}
  VoiceInstHomebrew{}
  VoiceInstNone{}

def voice_engine_installer(
  plat: VoicePlatform,
  has_prebuilt: Bool,
  has_homebrew: Bool
) -> VoiceEngineInstaller:
  match plat has_prebuilt has_homebrew:
    case VoiceMac{} True{} _:
      VoiceInstDownload{}
    case VoiceMac{} False{} True{}:
      VoiceInstHomebrew{}
    case VoiceMac{} False{} False{}:
      VoiceInstNone{}
    case VoiceOtherOs{} True{} _:
      VoiceInstDownload{}
    case VoiceOtherOs{} False{} _:
      VoiceInstNone{}

# Labs — CodeAct / RLM tool mode (`src/server/runCode.ts`, `src/server/llmQuery.ts`, `src/server/validate.ts`).
type LabToolMode is Data:
  LabOff{}
  LabCodeAct{}
  LabRlm{}

type RlmSourceKind is Data:
  RlmConnection{}
  RlmToollessCli{}
  RlmOtherCli{}

def can_run_lab_tools(
  mode: LabToolMode,
  native_windows: Bool,
  sandbox_ok: Bool,
  has_tools: Bool
) -> Bool:
  match mode:
    case LabOff{}:
      False{}
    case LabCodeAct{}:
      Bool.and(Bool.not(native_windows), Bool.and(sandbox_ok, has_tools))
    case LabRlm{}:
      Bool.and(Bool.not(native_windows), Bool.and(sandbox_ok, has_tools))

# `run_code` ALWAYS executes inside Harness Relay's OS sandbox, regardless of chat permission.
def run_code_uses_sandbox(perm: P.Permission) -> Bool:
  match perm:
    case P.ReadOnly{}:
      True{}
    case P.Edit{}:
      True{}
    case P.Full{}:
      True{}

# RLM sub-model source: only a configured model connection or a toolless-capable CLI (Claude/Copilot/Muse).
def can_use_rlm_source(source: RlmSourceKind, configured: Bool) -> Bool:
  match source:
    case RlmConnection{}:
      configured
    case RlmToollessCli{}:
      configured
    case RlmOtherCli{}:
      False{}

# Labs — System 1 Decision model (`src/server/decisionModel.ts`, `src/server/decisionSetup.ts`).
type DecisionBackend is Data:
  DecOff{}
  DecSystemOne{}

type DecisionPreset is Data:
  PresetWinnowE4b{}
  PresetLayaAuto{}

# Fail-closed gate precondition: every guard must hold or Harness Relay escalates to the lead agent.
def can_use_decision_gate(
  backend: DecisionBackend,
  gate_on: Bool,
  has_url: Bool,
  own_relay_port: Bool,
  answer_ok: Bool,
  abstained: Bool,
  conf_meets_min: Bool
) -> Bool:
  match backend:
    case DecOff{}:
      False{}
    case DecSystemOne{}:
      Bool.and(gate_on,
        Bool.and(has_url,
          Bool.and(Bool.not(own_relay_port),
            Bool.and(answer_ok,
              Bool.and(Bool.not(abstained), conf_meets_min)))))

def decision_can_auto_approve(
  gate_ok: Bool,
  outside_sandbox: Bool,
  action_approve: Bool,
  safe_ok: Bool
) -> Bool:
  Bool.and(gate_ok,
    Bool.and(Bool.not(outside_sandbox),
      Bool.and(action_approve, safe_ok)))

def decision_can_skip_lead_review(
  gate_ok: Bool,
  has_changed_files: Bool,
  has_failed_checks: Bool,
  model_says_skip: Bool
) -> Bool:
  Bool.and(gate_ok,
    Bool.and(Bool.not(has_changed_files),
      Bool.and(Bool.not(has_failed_checks), model_says_skip)))

def decision_can_stop_round(
  gate_ok: Bool,
  is_round_one: Bool,
  model_converged: Bool
) -> Bool:
  Bool.and(gate_ok, Bool.and(Bool.not(is_round_one), model_converged))

def recommended_decision_preset(has_gpu: Bool) -> DecisionPreset:
  match has_gpu:
    case True{}:
      PresetWinnowE4b{}
    case False{}:
      PresetLayaAuto{}

# Lead member agent config (`src/shared/types.ts` resolveLeadNative, `src/server/settings.ts`
# runNative vs leadRunNative): a lead-only override applies ONLY to lead runs, never to regular
# team members; when absent, lead runs inherit the account's native setup; security-isolated lead
# runs (suggestions, untrusted project-folder drafts) ALWAYS force every native part off; and
# read-only / below-full-access subagent & workflow restrictions ALWAYS hold even when customized.
type RunRole is Data:
  RoleMember{}
  RoleLead{}

type NativeSource is Data:
  SourceAccount{}
  SourceLeadCustom{}
  SourceForcedAllOff{}

def resolve_native_source(
  role: RunRole,
  has_lead_custom: Bool,
  forced_all_off: Bool
) -> NativeSource:
  match role has_lead_custom forced_all_off:
    case RoleMember{} _ _:
      SourceAccount{}
    case RoleLead{} _ True{}:
      SourceForcedAllOff{}
    case RoleLead{} True{} False{}:
      SourceLeadCustom{}
    case RoleLead{} False{} False{}:
      SourceAccount{}

def run_allows_native_subagents(
  source: NativeSource,
  perm: P.Permission,
  full_access_only: Bool,
  requested_on: Bool
) -> Bool:
  match source:
    case SourceForcedAllOff{}:
      False{}
    case _:
      match perm full_access_only:
        case P.ReadOnly{} True{}:
          False{}
        case P.Edit{} True{}:
          False{}
        case _ _:
          requested_on

# Which config a lead run uses also depends on what the run does (`LeadRunKind` in src/shared/types.ts,
# `SettingsStore.leadRunNative()`): the runs that read beyond the chat they answer in (the user's other sessions and
# chats, a project board's chats, a project folder's files) leave everything out (`leadRunForcedAllOff()`), and only
# a built-in skill's turn in a chat may turn anything on (`leadRunMayTurnOn()`); background runs never do.
type LeadRun is Data:
  LeadDesign{}
  LeadReview{}
  LeadApprove{}
  LeadName{}
  LeadTidy{}
  LeadDraft{}
  LeadDataDraft{}
  LeadProjectDraft{}
  LeadSuggest{}
  LeadDistill{}
  LeadDoctor{}

def lead_run_forced_all_off(run: LeadRun) -> Bool:
  match run:
    case LeadDataDraft{}:
      True{}
    case LeadProjectDraft{}:
      True{}
    case LeadSuggest{}:
      True{}
    case LeadDistill{}:
      True{}
    case _:
      False{}

def lead_run_may_turn_on(run: LeadRun) -> Bool:
  match run:
    case LeadDoctor{}:
      True{}
    case _:
      False{}

# Workflows (`nativeOn`, `runNativeOn()`): never in a forced-off run nor one that may turn nothing on, never below
# full access for a CLI whose subagents are full access only (`SUBAGENTS_FULL_ACCESS_ONLY`), else as asked.
def run_allows_native_workflows(
  source: NativeSource,
  may_turn_on: Bool,
  perm: P.Permission,
  full_access_only: Bool,
  requested_on: Bool
) -> Bool:
  match source:
    case SourceForcedAllOff{}:
      False{}
    case _:
      match may_turn_on:
        case False{}:
          False{}
        case True{}:
          match perm full_access_only:
            case P.ReadOnly{} True{}:
              False{}
            case P.Edit{} True{}:
              False{}
            case _ _:
              requested_on

# Ultracode only with workflows (`nativeOnFor()`).
def run_allows_ultracode(workflows_on: Bool, requested_on: Bool) -> Bool:
  match workflows_on:
    case False{}:
      False{}
    case True{}:
      requested_on

# What a Copilot's version, as Harness Relay reads it, says of a member's credit limit (`--max-ai-credits`).
type CreditLimitCli is Data:
  CliVersionUnread{}
  CliBeforeCreditLimit{}
  CliKeepsCreditLimit{}

# A Copilot turn with a member's credit limit starts only on a Copilot that keeps it (1.0.119 or later:
# `COPILOT_CREDIT_LIMIT_FROM` in src/server/agents/copilot.ts), or one whose version it cannot read, as `tooOld()`
# lets that through; an older one would run past the limit without a word. On the user's own endpoint a turn has no
# credit limit to keep.
def copilot_turn_starts(on_endpoint: Bool, has_limit: Bool, cli: CreditLimitCli) -> Bool:
  match on_endpoint has_limit:
    case True{} _:
      True{}
    case False{} False{}:
      True{}
    case False{} True{}:
      match cli:
        case CliBeforeCreditLimit{}:
          False{}
        case _:
          True{}

# --- Isolated Side Follow-ups (`src/shared/sideFollowUp.ts`) ----------------

# Side follow-up turns ALWAYS run read-only with approvals denied, regardless of the
# conversation's or member's permission: private side Q&A never mutates files, prompts
# approvals, takes folder locks, or leaks into the main conversation.
def side_follow_up_settings(conv_perm: P.Permission, member_perm: P.Permission) -> P.PermSettings:
  P.PermSettings{P.ReadOnly{}, P.Deny{}}

def settings_requires_sandbox(s: P.PermSettings) -> Bool:
  match s:
    case P.PermSettings{perm, _}:
      P.sandbox_required(perm, False{})

def side_follow_up_requires_sandbox(conv_perm: P.Permission, member_perm: P.Permission) -> Bool:
  settings_requires_sandbox(side_follow_up_settings(conv_perm, member_perm))

# Side follow-up messages NEVER enter the main conversation history visible to teammates,
# lead review, or future main-chat turns.
def side_follow_up_visible_in_main(is_side_follow_up: Bool) -> Bool:
  Bool.not(is_side_follow_up)

# Single gate deciding whether a side follow-up question may start (`sideFollowUpMayStart()`).
def side_follow_up_may_start(
  conv_deleted: Bool,
  budget_exceeded: Bool,
  thread_busy: Bool,
  reply_exists: Bool,
  is_agent_reply: Bool,
  is_done: Bool,
  is_passed: Bool,
  has_reply_text: Bool,
  after_cutoff: Bool,
  member_present: Bool,
  has_question: Bool,
  is_selection: Bool,
  has_valid_quote: Bool
) -> Bool:
  match conv_deleted:
    case True{}:
      False{}
    case False{}:
      match budget_exceeded:
        case True{}:
          False{}
        case False{}:
          match thread_busy:
            case True{}:
              False{}
            case False{}:
              match reply_exists:
                case False{}:
                  False{}
                case True{}:
                  match is_agent_reply:
                    case False{}:
                      False{}
                    case True{}:
                      match is_done:
                        case False{}:
                          False{}
                        case True{}:
                          match is_passed:
                            case True{}:
                              False{}
                            case False{}:
                              match has_reply_text:
                                case False{}:
                                  False{}
                                case True{}:
                                  match after_cutoff:
                                    case False{}:
                                      False{}
                                    case True{}:
                                      match member_present:
                                        case False{}:
                                          False{}
                                        case True{}:
                                          match has_question:
                                            case False{}:
                                              False{}
                                            case True{}:
                                              match is_selection:
                                                case False{}:
                                                  True{}
                                                case True{}:
                                                  has_valid_quote

# A side follow-up thread is included on a shared page only when its anchored reply is in
# the shared range (`upTo`) and the thread has at least one message (`sideFollowUpShareIncluded()`).
def side_follow_up_share_included(reply_in_range: Bool, has_messages: Bool) -> Bool:
  Bool.and(reply_in_range, has_messages)

# A side follow-up's `/media` endpoint serves a file ONLY when conversation and thread match,
# the message is an agent reply in that thread, the file does NOT come from main-chat attachments
# or another side thread's folder, and the path passes media containment (`sideFollowUpMediaAllowed()`).
def side_follow_up_media_allowed(
  same_conv: Bool,
  same_thread: Bool,
  is_agent_msg: Bool,
  is_main_attachments: Bool,
  is_other_thread_dir: Bool,
  path_allowed: Bool
) -> Bool:
  match same_conv:
    case False{}:
      False{}
    case True{}:
      match same_thread:
        case False{}:
          False{}
        case True{}:
          match is_agent_msg:
            case False{}:
              False{}
            case True{}:
              match is_main_attachments:
                case True{}:
                  False{}
                case False{}:
                  match is_other_thread_dir:
                    case True{}:
                      False{}
                    case False{}:
                      path_allowed

# Carrying over a target reply's private thinking/tool steps (`<target_reply_steps>`) is allowed
# ONLY for a fresh private side follow-up directed to the exact same author of the target reply
# (`sideFollowUpStepsAllowed()`): never in main chat, never to teammates, never for earlier
# `<chat_context>` messages, and never duplicated on resumed turns.
def side_follow_up_steps_allowed(
  is_side_follow_up: Bool,
  same_author: Bool,
  is_target_reply: Bool,
  is_fresh_session: Bool
) -> Bool:
  match is_side_follow_up:
    case False{}:
      False{}
    case True{}:
      match same_author:
        case False{}:
          False{}
        case True{}:
          match is_target_reply:
            case False{}:
              False{}
            case True{}:
              is_fresh_session

# --- Curated Tool Recommendations & On-Demand Auto-Attach (`src/shared/recommendedTools.ts`) ---

# Lead agent may propose a catalog item only when it is in the static catalog, not yet applied,
# and not disabled by the user (`canProposeRecommendation()`).
def rec_can_propose(in_catalog: Bool, applied: Bool, disabled: Bool) -> Bool:
  match in_catalog:
    case False{}:
      False{}
    case True{}:
      match applied:
        case True{}:
          False{}
        case False{}:
          Bool.not(disabled)

# Applying a recommended catalog item from a team plan requires that it is in the static catalog,
# listed on the plan, and not disabled by the user; when waiting for confirmation (`auto_confirm == False`),
# it ALSO requires explicit user selection, while `auto_confirm == True` applies all valid suggested items
# automatically (`canApplyPlanRecommendation()`).
def rec_can_apply_on_plan(
  in_catalog: Bool,
  on_plan: Bool,
  disabled: Bool,
  user_selected: Bool,
  auto_confirm: Bool
) -> Bool:
  match in_catalog:
    case False{}:
      False{}
    case True{}:
      match on_plan:
        case False{}:
          False{}
        case True{}:
          match disabled:
            case True{}:
              False{}
            case False{}:
              Bool.or(user_selected, auto_confirm)

# When autoConfirm is enabled and the lead agent proposes catalog tools, all valid suggested items
# are applied on demand automatically without pausing or notifying the user
# (`shouldAutoApplyPlanRecommendations()`).
def rec_should_auto_apply_on_plan(auto_confirm: Bool, has_recs: Bool) -> Bool:
  Bool.and(auto_confirm, has_recs)

# When autoConfirm is off, the plan waits for explicit user confirmation (auto-expanding the team
# design card with selectable recommended tools and surfacing notifications / "For me to handle")
# (`shouldAwaitPlanConfirmation()`).
def rec_should_await_confirmation(auto_confirm: Bool) -> Bool:
  Bool.not(auto_confirm)

# A ready plan immediately starts answering without waiting for a user click whenever autoConfirm
# is enabled and it is not a schedule-only design (`canAutoProceedPlan()`).
def rec_can_auto_proceed_plan(auto_confirm: Bool, for_schedule: Bool) -> Bool:
  Bool.and(auto_confirm, Bool.not(for_schedule))

# Materializing a bundled recommended skill NEVER overwrites an existing SKILL.md on disk
# (no auto-upgrade; user customizations are preserved: `mayOverwriteExistingSkill()`).
def rec_may_overwrite_skill(file_exists: Bool) -> Bool:
  Bool.not(file_exists)

# Lead agent may attach an on-demand tool to a planned member only when it is in the user's
# tool library, marked on-demand, and currently usable (`canAttachOnDemandTool()`).
def rec_can_attach_on_demand(in_library: Bool, on_demand: Bool, usable: Bool) -> Bool:
  match in_library:
    case False{}:
      False{}
    case True{}:
      match on_demand:
        case False{}:
          False{}
        case True{}:
          usable

# Official OAuth catalog MCP servers are NEVER handed to an agent turn before OAuth sign-in
# succeeds, and no server with unreadable secrets is ever handed out (`canHandCatalogMcpToAgent()`).
def rec_can_hand_catalog_mcp(is_oauth_app: Bool, signed_in: Bool, unreadable_secrets: Bool) -> Bool:
  match is_oauth_app:
    case False{}:
      Bool.not(unreadable_secrets)
    case True{}:
      match signed_in:
        case False{}:
          False{}
        case True{}:
          Bool.not(unreadable_secrets)

# Inline SKILL.md editing/resetting is permitted ONLY for a path registered in the Tool Library,
# where both the skill directory and SKILL.md are real non-symlink entries and the content is valid
# (`canEditLibrarySkill()`).
def rec_can_edit_library_skill(registered: Bool, dir_is_real_dir: Bool, file_is_real_file: Bool, valid_content: Bool) -> Bool:
  match registered:
    case False{}:
      False{}
    case True{}:
      match dir_is_real_dir:
        case False{}:
          False{}
        case True{}:
          match file_is_real_file:
            case False{}:
              False{}
            case True{}:
              valid_content

# Recommended official CLIs are detected read-only via findOnPath() and NEVER auto-installed or
# auto-upgraded (`canAutoInstallCli()`).
def rec_can_auto_install_cli(is_cli: Bool) -> Bool:
  match is_cli:
    case False{}:
      False{}
    case True{}:
      False{}

# Bundled offline script templates paired with skills may be materialized and pinned as a Fixed
# Command ONLY when in the static catalog, paired with a template, explicitly requested by the user,
# targeting a real non-symlink directory, never overwriting an existing file, and requesting zero
# network hosts (`canMaterializeCommandTemplate()`).
def rec_can_materialize_script(
  in_cat: Bool,
  has_tpl: Bool,
  user_ok: Bool,
  dir_ok: Bool,
  exists: Bool,
  hosts_empty: Bool
) -> Bool:
  match in_cat:
    case False{}:
      False{}
    case True{}:
      match has_tpl:
        case False{}:
          False{}
        case True{}:
          match user_ok:
            case False{}:
              False{}
            case True{}:
              match dir_ok:
                case False{}:
                  False{}
                case True{}:
                  match exists:
                    case True{}:
                      False{}
                    case False{}:
                      hosts_empty

# Explicit user-triggered one-click install of a verified recommended official CLI into Harness
# Relay's private clis/ folder (`canInstallRecommendedCli()`).
def rec_can_install_cli(
  in_cat: Bool,
  is_cli: Bool,
  has_recipe: Bool,
  user_clicked: Bool,
  disabled: Bool
) -> Bool:
  match in_cat:
    case False{}:
      False{}
    case True{}:
      match is_cli:
        case False{}:
          False{}
        case True{}:
          match has_recipe:
            case False{}:
              False{}
            case True{}:
              match user_clicked:
                case False{}:
                  False{}
                case True{}:
                  match disabled:
                    case True{}:
                      False{}
                    case False{}:
                      True{}

# Explicit user-triggered removal of a recommended official CLI (`canRemoveRecommendedCli()`):
# ONLY removes a copy installed inside Harness Relay's private clis/ folder, never a system CLI.
def rec_can_remove_cli(
  in_cat: Bool,
  is_cli: Bool,
  relay_managed: Bool,
  user_clicked: Bool
) -> Bool:
  match in_cat:
    case False{}:
      False{}
    case True{}:
      match is_cli:
        case False{}:
          False{}
        case True{}:
          match relay_managed:
            case False{}:
              False{}
            case True{}:
              user_clicked

# --- Delimited (CSV / TSV) file preview state machine (`src/web/delimited.ts`, `src/web/files.ts`) ---

type DelimitedView is Data:
  ViewTable{}
  ViewSource{}
  ViewUnreadable{}
  ViewEditor{}
  ViewOther{}

# Which view the Files panel shows for a file (`delimitedViewMode()`).
def delimited_view_mode(
  editing: Bool,
  is_delimited: Bool,
  is_text: Bool,
  is_empty: Bool,
  parsed: Bool,
  show_source: Bool
) -> DelimitedView:
  match editing:
    case True{}:
      ViewEditor{}
    case False{}:
      match is_delimited:
        case False{}:
          ViewOther{}
        case True{}:
          match is_text:
            case False{}:
              ViewOther{}
            case True{}:
              match is_empty:
                case True{}:
                  ViewOther{}
                case False{}:
                  match parsed:
                    case False{}:
                      ViewUnreadable{}
                    case True{}:
                      match show_source:
                        case True{}:
                          ViewSource{}
                        case False{}:
                          ViewTable{}

def view_has_toggle(v: DelimitedView) -> Bool:
  match v:
    case ViewTable{}:
      True{}
    case ViewSource{}:
      True{}
    case _:
      False{}

# Whether the Preview / Source toggle appears for a CSV/TSV file (`delimitedShowsSourceToggle()`).
def delimited_shows_source_toggle(
  editing: Bool,
  is_delimited: Bool,
  is_text: Bool,
  is_empty: Bool,
  parsed: Bool,
  show_source: Bool
) -> Bool:
  view_has_toggle(delimited_view_mode(editing, is_delimited, is_text, is_empty, parsed, show_source))

# Whether an EOF record may be emitted (`delimitedRecordEmitted()`): a truncated preview (> 512 KB)
# never emits an unterminated trailing row cut mid-field.
def delimited_record_emitted(terminated: Bool, truncated: Bool) -> Bool:
  match terminated:
    case True{}:
      True{}
    case False{}:
      Bool.not(truncated)

# Whether Copy contents is offered (`copyableText()` in src/web/files.ts): allowed for a whole,
# non-empty UTF-8 CSV/TSV even when rendered as a table, and never when truncated, editing, or failed.
def delimited_copy_allowed(
  editing: Bool,
  failed: Bool,
  is_text: Bool,
  is_empty: Bool,
  truncated: Bool,
  whole: Bool
) -> Bool:
  match editing:
    case True{}:
      False{}
    case False{}:
      match failed:
        case True{}:
          False{}
        case False{}:
          match is_text:
            case False{}:
              False{}
            case True{}:
              match is_empty:
                case True{}:
                  False{}
                case False{}:
                  match truncated:
                    case True{}:
                      False{}
                    case False{}:
                      whole

# Seasonal appearance themes (`src/web/seasonal.ts`, `site/assets/seasonal.js`):
# preference parsing (default ON), language scoping, leap-month exclusion, and overlap precedence.
type SeasonalLang is Data:
  SeasonLangZhTw{}
  SeasonLangEn{}

type SeasonalStorageVal is Data:
  SeasonValUnset{}
  SeasonValOn{}
  SeasonValOff{}
  SeasonValOther{}

type SolarWindow is Data:
  SolarNone{}
  SolarNewYear{}
  SolarChristmas{}
  SolarValentines{}
  SolarHalloweenEarly{}
  SolarHalloweenLate{}
  SolarThanksgiving{}

type LunarWindow is Data:
  LunarNone{}
  LunarEve{}
  LunarNewYearDays{}
  LunarLantern{}
  LunarDragonBoat{}
  LunarMidAutumn{}

type SeasonalTheme is Data:
  SeasonNone{}
  SeasonNewYear{}
  SeasonLunarNewYear{}
  SeasonValentines{}
  SeasonLantern{}
  SeasonDragonBoat{}
  SeasonMidAutumn{}
  SeasonHalloween{}
  SeasonThanksgiving{}
  SeasonChristmas{}

def parse_seasonal_enabled(raw: SeasonalStorageVal) -> Bool:
  match raw:
    case SeasonValOff{}:
      False{}
    case _:
      True{}

def is_lunar_festival(t: SeasonalTheme) -> Bool:
  match t:
    case SeasonLunarNewYear{}:
      True{}
    case SeasonLantern{}:
      True{}
    case SeasonDragonBoat{}:
      True{}
    case SeasonMidAutumn{}:
      True{}
    case _:
      False{}

def is_thanksgiving_theme(t: SeasonalTheme) -> Bool:
  match t:
    case SeasonThanksgiving{}:
      True{}
    case _:
      False{}

def resolve_zh_solar_fallback(solar: SolarWindow) -> SeasonalTheme:
  match solar:
    case SolarValentines{}:
      SeasonValentines{}
    case SolarHalloweenLate{}:
      SeasonHalloween{}
    case _:
      SeasonNone{}

def resolve_zh_lunar(lunar: LunarWindow, lunar_leap: Bool, solar: SolarWindow) -> SeasonalTheme:
  match lunar:
    case LunarEve{}:
      SeasonLunarNewYear{}
    case LunarNewYearDays{}:
      match lunar_leap:
        case False{}:
          SeasonLunarNewYear{}
        case True{}:
          resolve_zh_solar_fallback(solar)
    case LunarLantern{}:
      match lunar_leap:
        case False{}:
          SeasonLantern{}
        case True{}:
          resolve_zh_solar_fallback(solar)
    case LunarDragonBoat{}:
      match lunar_leap:
        case False{}:
          SeasonDragonBoat{}
        case True{}:
          resolve_zh_solar_fallback(solar)
    case LunarMidAutumn{}:
      match lunar_leap:
        case False{}:
          SeasonMidAutumn{}
        case True{}:
          resolve_zh_solar_fallback(solar)
    case LunarNone{}:
      resolve_zh_solar_fallback(solar)

def resolve_seasonal(
  enabled: Bool,
  lang: SeasonalLang,
  solar: SolarWindow,
  lunar: LunarWindow,
  lunar_leap: Bool
) -> SeasonalTheme:
  match enabled:
    case False{}:
      SeasonNone{}
    case True{}:
      match lang:
        case SeasonLangZhTw{}:
          match solar:
            case SolarNewYear{}:
              SeasonNewYear{}
            case SolarChristmas{}:
              SeasonChristmas{}
            case SolarValentines{}:
              resolve_zh_lunar(lunar, lunar_leap, SolarValentines{})
            case SolarHalloweenEarly{}:
              resolve_zh_lunar(lunar, lunar_leap, SolarHalloweenEarly{})
            case SolarHalloweenLate{}:
              resolve_zh_lunar(lunar, lunar_leap, SolarHalloweenLate{})
            case SolarThanksgiving{}:
              resolve_zh_lunar(lunar, lunar_leap, SolarThanksgiving{})
            case SolarNone{}:
              resolve_zh_lunar(lunar, lunar_leap, SolarNone{})
        case SeasonLangEn{}:
          match solar:
            case SolarNewYear{}:
              SeasonNewYear{}
            case SolarChristmas{}:
              SeasonChristmas{}
            case SolarThanksgiving{}:
              SeasonThanksgiving{}
            case SolarHalloweenEarly{}:
              SeasonHalloween{}
            case SolarHalloweenLate{}:
              SeasonHalloween{}
            case SolarValentines{}:
              SeasonValentines{}
            case SolarNone{}:
              SeasonNone{}

# Global Ask the Lead Member (`POST /api/workspace/ask`, `src/shared/workspaceAsk.ts`, `src/server/workspaceAsk.ts`):
# Strictly read-only, toolless/data-only workspace Q&A and verified internal routing across conversations,
# automations, projects, settings, and built-in actions.
type WorkspaceRouteKind is Data:
  WRouteChat{}
  WRouteAutomation{}
  WRouteProject{}
  WRouteSettings{}
  WRouteAction{}

type WorkspaceRouteEffect is Data:
  WEffectGone{}
  WEffectNavigate{}
  WEffectOpenModal{}

type WorkspaceAskRunPolicy is Data:
  WAskRunPolicy{
    perm: P.Permission,
    attaches_host_files: Bool,
    attaches_user_uploads: Bool,
    fresh_state: Bool,
    data_only: Bool,
    toolless: Bool
  }

type WorkspaceAskLatestUnread is Data:
  WAskUnreadNone{}
  WAskUnreadReply{}
  WAskUnreadError{}

type WorkspaceAskButtonState is Data:
  WAskBtnIdle{}
  WAskBtnRunning{}
  WAskBtnUnread{}
  WAskBtnError{}

# Mirrors `canRouteWorkspaceAsk()` in `src/shared/workspaceAsk.ts`:
# every suggested route MUST pass live server existence / allowlist checks; hallucinated IDs,
# unscheduled chats tagged as automations, non-project groups tagged as projects, and unknown
# settings/action targets are ALWAYS rejected.
def workspace_ask_route_allowed(
  kind: WorkspaceRouteKind,
  target_exists: Bool,
  is_project: Bool,
  has_schedule: Bool,
  valid_settings: Bool,
  valid_action: Bool
) -> Bool:
  match kind:
    case WRouteChat{}:
      target_exists
    case WRouteAutomation{}:
      Bool.and(target_exists, has_schedule)
    case WRouteProject{}:
      Bool.and(target_exists, is_project)
    case WRouteSettings{}:
      valid_settings
    case WRouteAction{}:
      valid_action

# Mirrors `normalizeWorkspaceRouteKind()` in `src/shared/workspaceAsk.ts`:
# scheduled conversations returned as `chat` are promoted to `automation` so UI classification stays accurate.
def normalize_workspace_route_kind(kind: WorkspaceRouteKind, has_schedule: Bool) -> WorkspaceRouteKind:
  match kind:
    case WRouteChat{}:
      match has_schedule:
        case True{}:
          WRouteAutomation{}
        case False{}:
          WRouteChat{}
    case WRouteAutomation{}:
      WRouteAutomation{}
    case WRouteProject{}:
      WRouteProject{}
    case WRouteSettings{}:
      WRouteSettings{}
    case WRouteAction{}:
      WRouteAction{}

# Mirrors `workspaceAskRouteEffect()` in `src/shared/workspaceAsk.ts`:
# resolves a route kind, live availability/allowlist check, and modal-action flag into the UI effect.
def workspace_ask_route_effect(
  kind: WorkspaceRouteKind,
  allowed: Bool,
  is_modal_action: Bool
) -> WorkspaceRouteEffect:
  match kind:
    case WRouteAction{}:
      match allowed:
        case False{}:
          WEffectGone{}
        case True{}:
          match is_modal_action:
            case True{}:
              WEffectOpenModal{}
            case False{}:
              WEffectNavigate{}
    case WRouteChat{}:
      match allowed:
        case False{}:
          WEffectGone{}
        case True{}:
          WEffectNavigate{}
    case WRouteAutomation{}:
      match allowed:
        case False{}:
          WEffectGone{}
        case True{}:
          WEffectNavigate{}
    case WRouteProject{}:
      match allowed:
        case False{}:
          WEffectGone{}
        case True{}:
          WEffectNavigate{}
    case WRouteSettings{}:
      match allowed:
        case False{}:
          WEffectGone{}
        case True{}:
          WEffectNavigate{}

# Mirrors `workspaceRouteEffectWakes()` in `src/shared/workspaceAsk.ts`:
# every UI effect of a workspace route is strictly read-only navigation or modal display and never wakes any chat/task.
def workspace_route_effect_wakes(effect: WorkspaceRouteEffect) -> Bool:
  match effect:
    case WEffectGone{}:
      False{}
    case WEffectNavigate{}:
      False{}
    case WEffectOpenModal{}:
      False{}

# Mirrors `workspaceAskRunPolicy()` in `src/shared/workspaceAsk.ts`:
# models the draft-runner isolation policy executed by `LeadDrafts.workspaceAsk()`.
# For workspace Q&A (`is_workspace_ask == True`), host cwds and project groups are always stripped,
# permission is always read-only, fresh_state and data_only are always true, isolated user uploads are
# mounted read-only iff `has_attachments` is true, and toolless is enabled on sub-model CLIs only when
# there are no attached files/folders to inspect.
def workspace_ask_run_policy(
  is_workspace_ask: Bool,
  has_cwds: Bool,
  has_project: Bool,
  is_sub_model_cli: Bool,
  has_attachments: Bool
) -> WorkspaceAskRunPolicy:
  match is_workspace_ask:
    case True{}:
      match has_attachments:
        case True{}:
          WAskRunPolicy{P.ReadOnly{}, False{}, True{}, True{}, True{}, False{}}
        case False{}:
          WAskRunPolicy{P.ReadOnly{}, False{}, False{}, True{}, True{}, is_sub_model_cli}
    case False{}:
      WAskRunPolicy{P.ReadOnly{}, Bool.or(has_cwds, has_project), False{}, True{}, False{}, False{}}

def workspace_ask_policy_perm(p: WorkspaceAskRunPolicy) -> P.Permission:
  match p:
    case WAskRunPolicy{perm, attaches_host_files, attaches_user_uploads, fresh_state, data_only, toolless}:
      perm

def workspace_ask_policy_attaches_files(p: WorkspaceAskRunPolicy) -> Bool:
  match p:
    case WAskRunPolicy{perm, attaches_host_files, attaches_user_uploads, fresh_state, data_only, toolless}:
      attaches_host_files

def workspace_ask_policy_attaches_uploads(p: WorkspaceAskRunPolicy) -> Bool:
  match p:
    case WAskRunPolicy{perm, attaches_host_files, attaches_user_uploads, fresh_state, data_only, toolless}:
      attaches_user_uploads

def workspace_ask_policy_fresh(p: WorkspaceAskRunPolicy) -> Bool:
  match p:
    case WAskRunPolicy{perm, attaches_host_files, attaches_user_uploads, fresh_state, data_only, toolless}:
      fresh_state

def workspace_ask_policy_data_only(p: WorkspaceAskRunPolicy) -> Bool:
  match p:
    case WAskRunPolicy{perm, attaches_host_files, attaches_user_uploads, fresh_state, data_only, toolless}:
      data_only

def workspace_ask_policy_toolless(p: WorkspaceAskRunPolicy) -> Bool:
  match p:
    case WAskRunPolicy{perm, attaches_host_files, attaches_user_uploads, fresh_state, data_only, toolless}:
      toolless

# Mirrors `workspaceAskHasContent()` in `src/shared/workspaceAsk.ts`:
# a workspace-ask send or edit has valid content iff it has text OR attached files/folders.
def workspace_ask_has_content(has_text: Bool, has_attachments: Bool) -> Bool:
  Bool.or(has_text, has_attachments)

# Mirrors `workspaceAskUploadsAllowed()` in `src/shared/workspaceAsk.ts`:
# ONLY a global Ask-the-Lead run with user uploads may read `workspaceAskAttachmentsRoot()`;
# every other run (chats, side follow-ups, other drafts, attachment-free workspace asks) denies it.
def workspace_ask_uploads_allowed(is_workspace_ask: Bool, has_attachments: Bool) -> Bool:
  Bool.and(is_workspace_ask, has_attachments)

# Mirrors `workspaceAskCanSend()` in `src/shared/workspaceAsk.ts`:
# a background global Ask-the-Lead turn may start ONLY when no run is currently streaming,
# the lead member is not paused, and the server is not shutting down.
def workspace_ask_can_send(
  is_streaming: Bool,
  lead_paused: Bool,
  closing: Bool
) -> Bool:
  match is_streaming lead_paused closing:
    case False{} False{} False{}:
      True{}
    case _ _ _:
      False{}

# Mirrors `workspaceAskCommitAllowed()` in `src/shared/workspaceAsk.ts`:
# a background global Ask-the-Lead run may commit its answer/error and notify ONLY when
# it is still the active run, the server is not shutting down, and the target message is still streaming.
def workspace_ask_commit_allowed(
  is_current_run: Bool,
  not_closing: Bool,
  msg_still_streaming: Bool
) -> Bool:
  match is_current_run not_closing msg_still_streaming:
    case True{} True{} True{}:
      True{}
    case _ _ _:
      False{}

# Mirrors `workspaceAskButtonStatus()` in `src/shared/workspaceAsk.ts`:
# running always dominates; otherwise the newest unread notification kind (`workspaceAsks[0]?.kind`)
# determines whether the button shows unread reply, error, or idle.
def workspace_ask_button_status(
  running: Bool,
  latest_unread: WorkspaceAskLatestUnread
) -> WorkspaceAskButtonState:
  match running latest_unread:
    case True{} _:
      WAskBtnRunning{}
    case False{} WAskUnreadError{}:
      WAskBtnError{}
    case False{} WAskUnreadReply{}:
      WAskBtnUnread{}
    case False{} WAskUnreadNone{}:
      WAskBtnIdle{}

# Mirrors `workspaceAskGuideComplete()` in `src/shared/workspaceAsk.ts`:
# the built-in Ask-the-Lead feature guide is complete iff every Settings card, Common app,
# Tool library item, action target, and project section is covered AND every referenced route
# passes server allowlist validation.
def workspace_ask_guide_complete(
  cards_ok: Bool,
  apps_ok: Bool,
  library_ok: Bool,
  actions_ok: Bool,
  sections_ok: Bool,
  refs_valid: Bool
) -> Bool:
  match cards_ok apps_ok library_ok actions_ok sections_ok refs_valid:
    case True{} True{} True{} True{} True{} True{}:
      True{}
    case _ _ _ _ _ _:
      False{}

# Multi-thread global Ask-the-Lead state machine (mirrors `src/shared/workspaceAsk.ts`):
# supports multiple independent persisted Q&A threads, per-thread follow-up/edit/delete,
# opening target priority, post-delete selection, cross-thread delta isolation, monotonic merge,
# and history-pill unread dots.

type WorkspaceAskOpenTarget is Data:
  WAskOpenStreaming{}
  WAskOpenLatest{}
  WAskOpenNew{}

type WorkspaceAskAfterDelete is Data:
  WAskAfterDeleteNext{}
  WAskAfterDeleteNew{}

type WorkspaceAskMsgStatus is Data:
  WAskMsgStreaming{}
  WAskMsgDone{}
  WAskMsgError{}
  WAskMsgAborted{}

type WorkspaceAskMergeChoice is Data:
  WAskMergeKeepPrev{}
  WAskMergeTakeNext{}
  WAskMergeKeepPrevText{}

def workspace_ask_follow_up_allowed(
  thread_exists: Bool,
  is_streaming: Bool,
  lead_paused: Bool,
  closing: Bool
) -> Bool:
  match thread_exists is_streaming lead_paused closing:
    case True{} False{} False{} False{}:
      True{}
    case _ _ _ _:
      False{}

def workspace_ask_edit_allowed(
  thread_exists: Bool,
  target_is_user: Bool,
  is_streaming: Bool,
  lead_paused: Bool,
  closing: Bool,
  has_content: Bool
) -> Bool:
  match thread_exists target_is_user is_streaming lead_paused closing has_content:
    case True{} True{} False{} False{} False{} True{}:
      True{}
    case _ _ _ _ _ _:
      False{}

def workspace_ask_delete_allowed(exists: Bool, closing: Bool) -> Bool:
  match exists closing:
    case True{} False{}:
      True{}
    case _ _:
      False{}

def workspace_ask_open_target(has_streaming: Bool, has_history: Bool) -> WorkspaceAskOpenTarget:
  match has_streaming has_history:
    case True{} _:
      WAskOpenStreaming{}
    case False{} True{}:
      WAskOpenLatest{}
    case False{} False{}:
      WAskOpenNew{}

def workspace_ask_after_delete(has_remaining: Bool) -> WorkspaceAskAfterDelete:
  match has_remaining:
    case True{}:
      WAskAfterDeleteNext{}
    case False{}:
      WAskAfterDeleteNew{}

def workspace_ask_apply_delta(
  status: WorkspaceAskMsgStatus,
  thread_matches: Bool,
  id_matches: Bool
) -> Bool:
  match status thread_matches id_matches:
    case WAskMsgStreaming{} True{} True{}:
      True{}
    case _ _ _:
      False{}

def workspace_ask_merge_message(
  prev_status: WorkspaceAskMsgStatus,
  next_status: WorkspaceAskMsgStatus,
  prev_text_longer: Bool
) -> WorkspaceAskMergeChoice:
  match prev_status next_status prev_text_longer:
    case WAskMsgStreaming{} WAskMsgStreaming{} True{}:
      WAskMergeKeepPrevText{}
    case WAskMsgStreaming{} _ _:
      WAskMergeTakeNext{}
    case _ WAskMsgStreaming{} _:
      WAskMergeKeepPrev{}
    case _ _ _:
      WAskMergeTakeNext{}

def workspace_ask_pill_unread(
  has_terminal: Bool,
  updated_after_seen: Bool,
  viewing_now: Bool
) -> Bool:
  match has_terminal updated_after_seen viewing_now:
    case True{} True{} False{}:
      True{}
    case _ _ _:
      False{}

# --- RFC-001 (M2), RFC-003 (B7), and P1 B1 (Project Ledger) formal models ---

type MemoryOpKind is Data:
  MemOpWrite{}
  MemOpCorrect{}
  MemOpArchive{}
  MemOpPin{}
  MemOpUnpin{}

type MemoryVerdict is Data:
  MemApply{}
  MemReview{}
  MemRefuse{}

type PinnedBy is Data:
  PinNone{}
  PinLead{}
  PinUser{}

# Mirrors `memoryChangeReview()` in `src/shared/memory.ts`:
# Single governance rule table for write, correct, archive, pin, and unpin.
def memory_change_review(
  actor: MemoryActor,
  op: MemoryOpKind,
  scope: MemoryScopeKind,
  review_on: Bool,
  users_own: Bool,
  pinned_by: PinnedBy
) -> MemoryVerdict:
  match actor:
    case MemActorUser{}:
      MemApply{}
    case MemActorAgent{}:
      match op:
        case MemOpUnpin{}:
          MemRefuse{}
        case MemOpCorrect{}:
          match scope review_on users_own:
            case _ _ True{}:
              MemReview{}
            case ScopeEverywhere{} _ False{}:
              MemReview{}
            case ScopeProject{} True{} False{}:
              MemReview{}
            case ScopeProject{} False{} False{}:
              MemApply{}
        case _:
          match scope review_on users_own:
            case _ _ True{}:
              MemRefuse{}
            case ScopeEverywhere{} _ False{}:
              MemReview{}
            case ScopeProject{} True{} False{}:
              MemReview{}
            case ScopeProject{} False{} False{}:
              MemApply{}
    case MemActorLead{}:
      match op:
        case MemOpUnpin{}:
          match users_own pinned_by:
            case False{} PinLead{}:
              MemApply{}
            case _ _:
              MemRefuse{}
        case MemOpCorrect{}:
          match scope review_on users_own:
            case _ _ True{}:
              MemReview{}
            case ScopeEverywhere{} _ False{}:
              MemReview{}
            case ScopeProject{} True{} False{}:
              MemReview{}
            case ScopeProject{} False{} False{}:
              MemApply{}
        case _:
          match scope review_on users_own:
            case _ _ True{}:
              MemRefuse{}
            case ScopeEverywhere{} _ False{}:
              MemReview{}
            case ScopeProject{} True{} False{}:
              MemReview{}
            case ScopeProject{} False{} False{}:
              MemApply{}

# Mirrors `countsTowardLimit()` in `src/shared/memory.ts`: archived notes never occupy capacity.
def memory_counts_toward_limit(is_archived: Bool) -> Bool:
  Bool.not(is_archived)

# Mirrors `archiveExpired()` in `src/shared/memory.ts`: system retention purge condition.
def memory_archive_expired(is_archived: Bool, has_ts: Bool, days_positive: Bool, past_cutoff: Bool) -> Bool:
  Bool.and(is_archived, Bool.and(has_ts, Bool.and(days_positive, past_cutoff)))

# Mirrors `quietOutcome()` in `src/shared/notify.ts` (RFC-003 B7):
# User-requested runs and any run with NEEDS_KINDS, file changes, or to="user" are NEVER silenced.
def quiet_outcome(
  quiet_enabled: Bool,
  quiet_origin: Bool,
  user_requested: Bool,
  all_pass: Bool,
  no_changes: Bool,
  no_needs: Bool,
  no_to_user: Bool
) -> Bool:
  Bool.and(
    quiet_enabled,
    Bool.and(
      quiet_origin,
      Bool.and(
        Bool.not(user_requested),
        Bool.and(all_pass, Bool.and(no_changes, Bool.and(no_needs, no_to_user)))
      )
    )
  )

# Mirrors `alertFor()` with `lastSilent` (RFC-003 B7):
# `new_need == True{}` is checked BEFORE `last_silent` so human-action alerts are NEVER silenced.
def alert_transition_silent(
  running: Bool,
  new_need: Bool,
  new_reply: Bool,
  run_end: RunEndKind,
  last_silent: Bool
) -> AlertKind:
  match new_need:
    case True{}:
      AlertNeed{}
    case False{}:
      match last_silent:
        case True{}:
          AlertNone{}
        case False{}:
          alert_transition(running, False{}, new_reply, run_end)

# Mirrors `projectLedgerNeedsReview()` in `src/shared/projectLedger.ts` (P1 B1):
# Direct user writes are ALWAYS immediately `active`.
# Agent and lead writes wait as `pending` when project task review is `manual` (`manual_review = True`),
# and become immediately `active` when project task review is `auto` (`manual_review = False`).
def project_ledger_needs_review(actor: MemoryActor, manual_review: Bool) -> Bool:
  match actor:
    case MemActorUser{}:
      False{}
    case _:
      manual_review

# Mirrors `turnRecalledSources()` in `src/shared/memory.ts`:
# Which long-term memory sources are disclosed on a member reply.
type TurnMemorySources is Data:
  TurnMemNone{}
  TurnMemPinnedOnly{}
  TurnMemRecalledOnly{}
  TurnMemBoth{}

def turn_recalled_sources(enabled: Bool, is_fresh: Bool, has_pinned: Bool, has_recalled: Bool) -> TurnMemorySources:
  match enabled:
    case False{}:
      TurnMemNone{}
    case True{}:
      match is_fresh:
        case True{}:
          match has_pinned:
            case True{}:
              match has_recalled:
                case True{}:
                  TurnMemBoth{}
                case False{}:
                  TurnMemPinnedOnly{}
            case False{}:
              match has_recalled:
                case True{}:
                  TurnMemRecalledOnly{}
                case False{}:
                  TurnMemNone{}
        case False{}:
          match has_recalled:
            case True{}:
              TurnMemRecalledOnly{}
            case False{}:
              TurnMemNone{}

# Mirrors `canDeleteFromChatMenu()` and `chatDeleteConfirmKind()` in `src/web/chat.ts`:
# Every conversation kind (regular chat, project task, discovery chat, automation chat, and meeting
# notes chat) offers Delete conversation uniformly in the top-right `⋯` menu whenever loaded with a
# delete handler and not already deleting; branched conversations always warn that child branches stay.
type ChatKind is Data:
  ChatNormal{}
  ChatProject{}
  ChatDiscovery{}
  ChatAutomation{}
  ChatMeeting{}

type ChatDeleteConfirm is Data:
  ConfirmPlain{}
  ConfirmBranched{}

def chat_menu_can_delete(
  kind: ChatKind,
  has_conv: Bool,
  has_handler: Bool,
  deleting: Bool
) -> Bool:
  match kind has_conv has_handler deleting:
    case _ True{} True{} False{}:
      True{}
    case _ _ _ _:
      False{}

def chat_delete_confirm_kind(has_branches: Bool) -> ChatDeleteConfirm:
  match has_branches:
    case True{}:
      ConfirmBranched{}
    case False{}:
      ConfirmPlain{}

# Mirrors `defaultInboxTab()` and `inboxShowsNotificationActions()` in `src/web/inbox.ts`:
# Single-row inbox category tabs order Needs attention -> Notifications -> Suggestions, defaulting
# to Needs attention when present, else unread Notifications, else active Suggestions, else
# read-only Notifications history, else Needs attention when all three are empty.
# The bottom Clear-all / Mark-all-as-read footer is shown ONLY on the Notifications tab.
type InboxTabKind is Data:
  TabAttention{}
  TabNotifications{}
  TabSuggestions{}

def default_inbox_tab(has_notif: Bool, has_attn: Bool, has_sugg: Bool, has_read_notif: Bool) -> InboxTabKind:
  match has_notif has_attn has_sugg has_read_notif:
    case _ True{} _ _:
      TabAttention{}
    case True{} False{} _ _:
      TabNotifications{}
    case False{} False{} True{} _:
      TabSuggestions{}
    case False{} False{} False{} True{}:
      TabNotifications{}
    case False{} False{} False{} False{}:
      TabAttention{}

def inbox_shows_notification_actions(tab: InboxTabKind) -> Bool:
  match tab:
    case TabNotifications{}:
      True{}
    case TabAttention{}:
      False{}
    case TabSuggestions{}:
      False{}

# Mirrors `inboxBellTone()`, `inboxCounts()`, `mobileMenuDotTone()`, and `shouldMarkSuggestionsRead()`
# in `src/web/inbox.ts`:
# - The bell badge sums all three tabs (Needs attention + unread Notifications + active Suggestions),
#   showing whenever any of the three is non-zero and hiding only when all three are zero.
# - The bell badge color encodes the highest-priority tier:
#   Needs attention (amber) > unread Notifications (red) > unseen Suggestions (blue) > seen-only Suggestions (idle).
# - Mobile menu dot highlights pending decisions / Needs attention (warn), unread Notifications (unread),
#   or unseen Suggestions (info), staying quiet when only seen waiting Suggestions remain.
# - Unseen Suggestions are marked seen ONLY once the initial tab is ready AND the Suggestions tab is active.
type InboxBellTone is Data:
  BellNone{}
  BellAttention{}
  BellUnread{}
  BellSuggestions{}
  BellIdle{}

def inbox_bell_tone(
  has_attn: Bool,
  has_unread: Bool,
  has_unseen_sugg: Bool,
  has_any_sugg: Bool,
) -> InboxBellTone:
  match has_attn has_unread has_unseen_sugg has_any_sugg:
    case True{} _ _ _:
      BellAttention{}
    case False{} True{} _ _:
      BellUnread{}
    case False{} False{} True{} _:
      BellSuggestions{}
    case False{} False{} False{} True{}:
      BellIdle{}
    case False{} False{} False{} False{}:
      BellNone{}

def inbox_bell_shows_badge(has_attn: Bool, has_unread: Bool, has_any_sugg: Bool) -> Bool:
  match has_attn has_unread has_any_sugg:
    case False{} False{} False{}:
      False{}
    case _ _ _:
      True{}

type MobileMenuDotTone is Data:
  DotNone{}
  DotWarn{}
  DotUnread{}
  DotInfo{}

def mobile_menu_dot_tone(
  has_deciding: Bool,
  has_attn: Bool,
  has_unread: Bool,
  has_unseen_sugg: Bool,
) -> MobileMenuDotTone:
  match has_deciding has_attn has_unread has_unseen_sugg:
    case True{} _ _ _:
      DotWarn{}
    case False{} True{} _ _:
      DotWarn{}
    case False{} False{} True{} _:
      DotUnread{}
    case False{} False{} False{} True{}:
      DotInfo{}
    case False{} False{} False{} False{}:
      DotNone{}

def inbox_marks_suggestions_read(tab_ready: Bool, tab: InboxTabKind, has_unseen: Bool) -> Bool:
  match tab_ready tab has_unseen:
    case True{} TabSuggestions{} True{}:
      True{}
    case _ _ _:
      False{}

# Mirrors `src/web/memory.ts` (`memoryPanelReducer`, `matchesScopeFilter`, `matchesKindFilter`,
# `hasActiveSearchFilters`, `memoryEmptyKind`, `shownNotes`):
# Strict separation between the top Add-a-note form and the bottom Search & browse section, plus
# exact scope/kind/state/text filtering and empty-state selection.
type MemoryUiNoteState is Data:
  MemUiActive{}
  MemUiPending{}
  MemUiArchived{}

type MemoryUiNoteScope is Data:
  MemUiEverywhere{}
  MemUiFolderA{}
  MemUiFolderB{}
  MemUiGroupA{}

type MemoryUiScopeFilter is Data:
  MemFilterScopeAll{}
  MemFilterScopeEverywhere{}
  MemFilterScopeFolderA{}
  MemFilterScopeFolderB{}
  MemFilterScopeGroupA{}

type MemoryUiNoteKind is Data:
  MemUiKindNone{}
  MemUiKindFact{}
  MemUiKindPref{}
  MemUiKindDec{}
  MemUiKindTemp{}

type MemoryUiKindFilter is Data:
  MemFilterKindAll{}
  MemFilterKindNone{}
  MemFilterKindFact{}
  MemFilterKindPref{}
  MemFilterKindDec{}
  MemFilterKindTemp{}

type MemoryUiEmptyKind is Data:
  MemUiEmptyState{}
  MemUiNoMatch{}

type MemoryUiAddDraft is Data:
  MemUiAddDraft{has_text: Bool, scope: MemoryUiNoteScope, kind: MemoryUiNoteKind}

type MemoryUiSearchState is Data:
  MemUiSearchState{has_query: Bool, scope: MemoryUiScopeFilter, kind: MemoryUiKindFilter}

type MemoryUiPanelState is Data:
  MemUiPanelState{add: MemoryUiAddDraft, search: MemoryUiSearchState}

type MemoryUiAction is Data:
  MemActSetAddText{has_text: Bool}
  MemActSetAddScope{scope: MemoryUiNoteScope}
  MemActSetAddKind{kind: MemoryUiNoteKind}
  MemActClearAddSubmit{}
  MemActSetSearchQuery{has_query: Bool}
  MemActSetSearchScope{scope: MemoryUiScopeFilter}
  MemActSetSearchKind{kind: MemoryUiKindFilter}
  MemActResetSearch{}

def memory_ui_panel_add(st: MemoryUiPanelState) -> MemoryUiAddDraft:
  match st:
    case MemUiPanelState{add, _}:
      add

def memory_ui_panel_search(st: MemoryUiPanelState) -> MemoryUiSearchState:
  match st:
    case MemUiPanelState{_, search}:
      search

def memory_ui_reduce(st: MemoryUiPanelState, act: MemoryUiAction) -> MemoryUiPanelState:
  match st:
    case MemUiPanelState{MemUiAddDraft{at, asc, ak}, MemUiSearchState{sq, ssc, sk}}:
      match act:
        case MemActSetAddText{t}:
          MemUiPanelState{MemUiAddDraft{t, asc, ak}, MemUiSearchState{sq, ssc, sk}}
        case MemActSetAddScope{sc}:
          MemUiPanelState{MemUiAddDraft{at, sc, ak}, MemUiSearchState{sq, ssc, sk}}
        case MemActSetAddKind{k}:
          MemUiPanelState{MemUiAddDraft{at, asc, k}, MemUiSearchState{sq, ssc, sk}}
        case MemActClearAddSubmit{}:
          MemUiPanelState{MemUiAddDraft{False{}, asc, MemUiKindNone{}}, MemUiSearchState{sq, ssc, sk}}
        case MemActSetSearchQuery{q}:
          MemUiPanelState{MemUiAddDraft{at, asc, ak}, MemUiSearchState{q, ssc, sk}}
        case MemActSetSearchScope{sc}:
          MemUiPanelState{MemUiAddDraft{at, asc, ak}, MemUiSearchState{sq, sc, sk}}
        case MemActSetSearchKind{k}:
          MemUiPanelState{MemUiAddDraft{at, asc, ak}, MemUiSearchState{sq, ssc, k}}
        case MemActResetSearch{}:
          MemUiPanelState{MemUiAddDraft{at, asc, ak}, MemUiSearchState{False{}, MemFilterScopeAll{}, MemFilterKindAll{}}}

def memory_ui_state_eq(a: MemoryUiNoteState, b: MemoryUiNoteState) -> Bool:
  match a b:
    case MemUiActive{} MemUiActive{}:
      True{}
    case MemUiPending{} MemUiPending{}:
      True{}
    case MemUiArchived{} MemUiArchived{}:
      True{}
    case _ _:
      False{}

def memory_ui_matches_scope(note_scope: MemoryUiNoteScope, filter: MemoryUiScopeFilter) -> Bool:
  match note_scope filter:
    case _ MemFilterScopeAll{}:
      True{}
    case MemUiEverywhere{} MemFilterScopeEverywhere{}:
      True{}
    case MemUiFolderA{} MemFilterScopeFolderA{}:
      True{}
    case MemUiFolderB{} MemFilterScopeFolderB{}:
      True{}
    case MemUiGroupA{} MemFilterScopeGroupA{}:
      True{}
    case _ _:
      False{}

def memory_ui_matches_kind(note_kind: MemoryUiNoteKind, filter: MemoryUiKindFilter) -> Bool:
  match note_kind filter:
    case _ MemFilterKindAll{}:
      True{}
    case MemUiKindNone{} MemFilterKindNone{}:
      True{}
    case MemUiKindFact{} MemFilterKindFact{}:
      True{}
    case MemUiKindPref{} MemFilterKindPref{}:
      True{}
    case MemUiKindDec{} MemFilterKindDec{}:
      True{}
    case MemUiKindTemp{} MemFilterKindTemp{}:
      True{}
    case _ _:
      False{}

def memory_ui_note_matches(
  note_state: MemoryUiNoteState,
  note_scope: MemoryUiNoteScope,
  note_kind: MemoryUiNoteKind,
  tab: MemoryUiNoteState,
  scope_filter: MemoryUiScopeFilter,
  kind_filter: MemoryUiKindFilter,
  text_ok: Bool,
) -> Bool:
  Bool.and(
    text_ok,
    Bool.and(
      memory_ui_state_eq(note_state, tab),
      Bool.and(memory_ui_matches_scope(note_scope, scope_filter), memory_ui_matches_kind(note_kind, kind_filter))
    )
  )

def memory_ui_has_active_filter(
  has_query: Bool,
  scope: MemoryUiScopeFilter,
  kind: MemoryUiKindFilter,
) -> Bool:
  match has_query scope kind:
    case False{} MemFilterScopeAll{} MemFilterKindAll{}:
      False{}
    case _ _ _:
      True{}

def memory_ui_empty_from_active(active: Bool) -> MemoryUiEmptyKind:
  match active:
    case True{}:
      MemUiNoMatch{}
    case False{}:
      MemUiEmptyState{}

def memory_ui_empty_kind(
  has_query: Bool,
  scope: MemoryUiScopeFilter,
  kind: MemoryUiKindFilter,
) -> MemoryUiEmptyKind:
  memory_ui_empty_from_active(memory_ui_has_active_filter(has_query, scope, kind))

# Mirrors `Store.approvePendingProjectLedger()` called by `Orchestrator.taskReviewChanged()`:
# Switching a project to `auto` task review promotes ONLY `pending` ledger entries to `active`,
# leaving `active` entries active and `archived` entries archived. Switching to `manual` changes no state.
def project_ledger_state_on_auto_switch(
  entry_state: MemoryUiNoteState,
  switch_to_auto: Bool,
) -> MemoryUiNoteState:
  match entry_state switch_to_auto:
    case MemUiPending{} True{}:
      MemUiActive{}
    case s _:
      s

# Mirrors `src/web/projectLedger.ts` (`ledgerPanelReducer`, `matchesLedgerCategory`,
# `hasActiveLedgerFilters`, `ledgerEmptyKind`, `shownLedgerEntries`):
# Strict separation between the Add-entry form and the Search & category filter controls, plus
# exact category/text filtering and empty-state selection.
type LedgerUiCategory is Data:
  LedgerCatConstraint{}
  LedgerCatDecision{}
  LedgerCatOpenQuestion{}
  LedgerCatCorrection{}

type LedgerUiCategoryFilter is Data:
  LedgerFilterAll{}
  LedgerFilterConstraint{}
  LedgerFilterDecision{}
  LedgerFilterOpenQuestion{}
  LedgerFilterCorrection{}

type LedgerUiAddDraft is Data:
  LedgerUiAddDraft{has_text: Bool, category: LedgerUiCategory}

type LedgerUiSearchState is Data:
  LedgerUiSearchState{has_query: Bool, category: LedgerUiCategoryFilter}

type LedgerUiPanelState is Data:
  LedgerUiPanelState{add: LedgerUiAddDraft, search: LedgerUiSearchState}

type LedgerUiAction is Data:
  LedgerActSetAddText{has_text: Bool}
  LedgerActSetAddCategory{category: LedgerUiCategory}
  LedgerActClearAddSubmit{}
  LedgerActSetSearchQuery{has_query: Bool}
  LedgerActSetSearchCategory{category: LedgerUiCategoryFilter}
  LedgerActResetSearch{}
  LedgerActResetAll{}

def ledger_ui_panel_add(st: LedgerUiPanelState) -> LedgerUiAddDraft:
  match st:
    case LedgerUiPanelState{add, _}:
      add

def ledger_ui_panel_search(st: LedgerUiPanelState) -> LedgerUiSearchState:
  match st:
    case LedgerUiPanelState{_, search}:
      search

def ledger_ui_reduce(st: LedgerUiPanelState, act: LedgerUiAction) -> LedgerUiPanelState:
  match st:
    case LedgerUiPanelState{LedgerUiAddDraft{at, ac}, LedgerUiSearchState{sq, sc}}:
      match act:
        case LedgerActSetAddText{t}:
          LedgerUiPanelState{LedgerUiAddDraft{t, ac}, LedgerUiSearchState{sq, sc}}
        case LedgerActSetAddCategory{c}:
          LedgerUiPanelState{LedgerUiAddDraft{at, c}, LedgerUiSearchState{sq, sc}}
        case LedgerActClearAddSubmit{}:
          LedgerUiPanelState{LedgerUiAddDraft{False{}, ac}, LedgerUiSearchState{sq, sc}}
        case LedgerActSetSearchQuery{q}:
          LedgerUiPanelState{LedgerUiAddDraft{at, ac}, LedgerUiSearchState{q, sc}}
        case LedgerActSetSearchCategory{c}:
          LedgerUiPanelState{LedgerUiAddDraft{at, ac}, LedgerUiSearchState{sq, c}}
        case LedgerActResetSearch{}:
          LedgerUiPanelState{LedgerUiAddDraft{at, ac}, LedgerUiSearchState{False{}, LedgerFilterAll{}}}
        case LedgerActResetAll{}:
          LedgerUiPanelState{LedgerUiAddDraft{False{}, LedgerCatConstraint{}}, LedgerUiSearchState{False{}, LedgerFilterAll{}}}

def ledger_ui_cat_eq(a: LedgerUiCategory, b: LedgerUiCategory) -> Bool:
  match a b:
    case LedgerCatConstraint{} LedgerCatConstraint{}:
      True{}
    case LedgerCatDecision{} LedgerCatDecision{}:
      True{}
    case LedgerCatOpenQuestion{} LedgerCatOpenQuestion{}:
      True{}
    case LedgerCatCorrection{} LedgerCatCorrection{}:
      True{}
    case _ _:
      False{}

def ledger_ui_filter_of(cat: LedgerUiCategory) -> LedgerUiCategoryFilter:
  match cat:
    case LedgerCatConstraint{}:
      LedgerFilterConstraint{}
    case LedgerCatDecision{}:
      LedgerFilterDecision{}
    case LedgerCatOpenQuestion{}:
      LedgerFilterOpenQuestion{}
    case LedgerCatCorrection{}:
      LedgerFilterCorrection{}

def ledger_ui_matches_category(cat: LedgerUiCategory, filter: LedgerUiCategoryFilter) -> Bool:
  match cat filter:
    case _ LedgerFilterAll{}:
      True{}
    case LedgerCatConstraint{} LedgerFilterConstraint{}:
      True{}
    case LedgerCatDecision{} LedgerFilterDecision{}:
      True{}
    case LedgerCatOpenQuestion{} LedgerFilterOpenQuestion{}:
      True{}
    case LedgerCatCorrection{} LedgerFilterCorrection{}:
      True{}
    case _ _:
      False{}

def ledger_ui_entry_matches(
  cat: LedgerUiCategory,
  cat_filter: LedgerUiCategoryFilter,
  text_ok: Bool,
) -> Bool:
  Bool.and(text_ok, ledger_ui_matches_category(cat, cat_filter))

def ledger_ui_has_active_filter(has_query: Bool, cat_filter: LedgerUiCategoryFilter) -> Bool:
  match has_query cat_filter:
    case False{} LedgerFilterAll{}:
      False{}
    case _ _:
      True{}

def ledger_ui_empty_kind(has_query: Bool, cat_filter: LedgerUiCategoryFilter) -> MemoryUiEmptyKind:
  memory_ui_empty_from_active(ledger_ui_has_active_filter(has_query, cat_filter))

# --- Office / OpenDocument / RTF / Apple iWork file preview (`src/web/officeKind.ts`, `src/web/files.ts`) ---

type OfficeDataKind is Data:
  OfficeDataDocument{}
  OfficeDataSpreadsheet{}
  OfficeDataPresentation{}
  OfficeDataEmbeddedPdf{}
  OfficeDataEmbeddedImage{}

type OfficeNoticeKind is Data:
  OfficeNoticeDocument{}
  OfficeNoticeSpreadsheet{}
  OfficeNoticePresentation{}
  OfficeNoticeIworkPdf{}
  OfficeNoticeIworkImage{}

# Every rendered Office preview maps to an explicit native-Office difference / limitation notice.
def office_notice_kind(data: OfficeDataKind) -> OfficeNoticeKind:
  match data:
    case OfficeDataDocument{}:
      OfficeNoticeDocument{}
    case OfficeDataSpreadsheet{}:
      OfficeNoticeSpreadsheet{}
    case OfficeDataPresentation{}:
      OfficeNoticePresentation{}
    case OfficeDataEmbeddedPdf{}:
      OfficeNoticeIworkPdf{}
    case OfficeDataEmbeddedImage{}:
      OfficeNoticeIworkImage{}

def office_notice_is_explicit(n: OfficeNoticeKind) -> Bool:
  match n:
    case OfficeNoticeDocument{}:
      True{}
    case OfficeNoticeSpreadsheet{}:
      True{}
    case OfficeNoticePresentation{}:
      True{}
    case OfficeNoticeIworkPdf{}:
      True{}
    case OfficeNoticeIworkImage{}:
      True{}

# Whether raw text editing / Copy contents are allowed (`officeAllowsTextActions()`, `copyableText()`).
# Office files (including plain-text RTF) never open in the raw text editor or expose Copy contents.
def office_allows_text_actions(is_office: Bool) -> Bool:
  Bool.not(is_office)

def office_copy_allowed(
  editing: Bool,
  pdf: Bool,
  office: Bool,
  failed: Bool,
  is_text: Bool,
  truncated: Bool,
  whole: Bool,
  has_text: Bool,
) -> Bool:
  match editing:
    case True{}:
      False{}
    case False{}:
      match pdf:
        case True{}:
          False{}
        case False{}:
          match office:
            case True{}:
              False{}
            case False{}:
              match failed:
                case True{}:
                  False{}
                case False{}:
                  match is_text:
                    case False{}:
                      False{}
                    case True{}:
                      match truncated:
                        case True{}:
                          False{}
                        case False{}:
                          Bool.and(whole, has_text)

def office_editable(is_pdf: Bool, is_office: Bool, has_error: Bool, can_edit_preview: Bool) -> Bool:
  match is_pdf:
    case True{}:
      False{}
    case False{}:
      match is_office:
        case True{}:
          False{}
        case False{}:
          match has_error:
            case True{}:
              False{}
            case False{}:
              can_edit_preview

# Whether an Office file reads as one page in single-column layout (`previewReadsAsPage()`).
def office_reads_as_page(editing: Bool, pdf: Bool, office: Bool, is_media: Bool) -> Bool:
  match editing:
    case True{}:
      False{}
    case False{}:
      match pdf:
        case True{}:
          True{}
        case False{}:
          match office:
            case True{}:
              True{}
            case False{}:
              Bool.not(is_media)

# Hyperlink scheme allowlist inside parsed Office content (`safeOfficeHref()`).
type OfficeHrefScheme is Data:
  HrefHttp{}
  HrefHttps{}
  HrefMailto{}
  HrefJavascript{}
  HrefData{}
  HrefFile{}
  HrefOther{}

def office_href_allowed(scheme: OfficeHrefScheme) -> Bool:
  match scheme:
    case HrefHttp{}:
      True{}
    case HrefHttps{}:
      True{}
    case HrefMailto{}:
      True{}
    case _:
      False{}

# Embedded archive image allowlist (`safeOfficeImageMime()`, `ImageLoader`).
type OfficeImageKind is Data:
  ImgRaster{}
  ImgSvg{}
  ImgOther{}

def office_image_allowed(external: Bool, kind: OfficeImageKind) -> Bool:
  match external:
    case True{}:
      False{}
    case False{}:
      match kind:
        case ImgRaster{}:
          True{}
        case _:
          False{}

# ZIP entry safety gate (`ZipArchive.readBytes()`): encrypted, path-escaping, or oversized entries are refused.
def office_zip_entry_allowed(encrypted: Bool, safe_path: Bool, within_budget: Bool) -> Bool:
  match encrypted:
    case True{}:
      False{}
    case False{}:
      Bool.and(safe_path, within_budget)

# --- Sidebar pinning (conversations, groups, projects) & drag-and-drop reordering ---

# Pin toggle effect (`sidebarPinEffect()` in `src/shared/sidebarOrder.ts`):
# re-pinning an already pinned item is a no-op so its pinnedAt & pinPosition stay intact.
type SidebarPinEffect is Data:
  PinNoop{}
  PinPrependTop{}
  PinClear{}

def sidebar_pin_effect(already_pinned: Bool, pin_on: Bool) -> SidebarPinEffect:
  match already_pinned:
    case True{}:
      match pin_on:
        case True{}:
          PinNoop{}
        case False{}:
          PinClear{}
    case False{}:
      match pin_on:
        case True{}:
          PinPrependTop{}
        case False{}:
          PinNoop{}

# Whether a requested id in a reorder payload is accepted into the in-place slot permutation
# (`sidebarReorderAcceptsItem()` in `src/shared/sidebarOrder.ts`).
def sidebar_reorder_accepts_item(in_target_scope: Bool, already_seen: Bool) -> Bool:
  match in_target_scope:
    case False{}:
      False{}
    case True{}:
      Bool.not(already_seen)

# Whether relocating a conversation resets its manual `sort_order` (`sidebarMoveResetsSortOrder()`).
def sidebar_move_resets_sort_order(changed_group: Bool) -> Bool:
  changed_group

# Step direction for accessible touch/keyboard reordering (`sidebarCanStepMove()`).
type SidebarStepDir is Data:
  StepUp{}
  StepDown{}

def sidebar_can_step_move(has_prev: Bool, has_next: Bool, dir: SidebarStepDir) -> Bool:
  match has_prev has_next dir:
    case True{} _ StepUp{}:
      True{}
    case False{} _ StepUp{}:
      False{}
    case _ True{} StepDown{}:
      True{}
    case _ False{} StepDown{}:
      False{}

# Drag-and-drop scope isolation & project boundary gate (`sidebarDropAction()` in `src/shared/sidebarOrder.ts`).
type SidebarDragKind is Data:
  DragPinnedConv{}
  DragPinnedGroup{}
  DragProject{}
  DragGroup{}
  DragConv{}

type SidebarDropZone is Data:
  ZonePinned{}
  ZoneProjects{}
  ZoneGroups{}
  ZoneChats{}

type SidebarDropOutcome is Data:
  DropIgnore{}
  DropReorderPinned{}
  DropReorderProjects{}
  DropReorderGroups{}
  DropReorderConvs{}
  DropMoveGroup{}
  DropConfirmProjectMove{}

def sidebar_drop_action(drag: SidebarDragKind, zone: SidebarDropZone, same_section: Bool, involves_project: Bool) -> SidebarDropOutcome:
  match drag:
    case DragProject{}:
      match zone:
        case ZoneProjects{}:
          DropReorderProjects{}
        case _:
          DropIgnore{}
    case DragGroup{}:
      match zone:
        case ZoneGroups{}:
          DropReorderGroups{}
        case _:
          DropIgnore{}
    case DragPinnedGroup{}:
      match zone:
        case ZonePinned{}:
          DropReorderPinned{}
        case _:
          DropIgnore{}
    case DragPinnedConv{}:
      match zone:
        case ZonePinned{}:
          DropReorderPinned{}
        case _:
          match same_section:
            case True{}:
              DropIgnore{}
            case False{}:
              match involves_project:
                case True{}:
                  DropConfirmProjectMove{}
                case False{}:
                  DropMoveGroup{}
    case DragConv{}:
      match zone:
        case ZonePinned{}:
          DropIgnore{}
        case _:
          match same_section:
            case True{}:
              DropReorderConvs{}
            case False{}:
              match involves_project:
                case True{}:
                  DropConfirmProjectMove{}
                case False{}:
                  DropMoveGroup{}

# Default Relay tool group access (`resolveRelayGroupProviders()` in `src/shared/apps.ts` and `ToolLibrary` in `src/server/tools.ts`).
type RelayGroupKind is Data:
  RGDefaultEnabled{}
  RGOptIn{}

type RelayStoredState is Data:
  RSUnset{}
  RSExplicitEmpty{}
  RSExplicitList{}

type RelayEffectiveAccess is Data:
  RENone{}
  REExplicit{}
  REAllMembers{}

def relay_group_effective_access(
  kind: RelayGroupKind,
  stored: RelayStoredState,
  on_demand: Bool
) -> RelayEffectiveAccess:
  match kind stored on_demand:
    case _ RSExplicitList{} _:
      REExplicit{}
    case _ RSExplicitEmpty{} _:
      RENone{}
    case _ RSUnset{} True{}:
      RENone{}
    case RGDefaultEnabled{} RSUnset{} False{}:
      REAllMembers{}
    case RGOptIn{} RSUnset{} False{}:
      RENone{}

# User-applied recommendation counting (`countsAsUserAppliedRecommendation()` in `src/web/tour.ts`):
# default-enabled built-in apps (`relay:browser`) do not suppress scenario kit discovery on
# New chat / New automation / New project or Recommended scenario kits auto-expand.
def rec_counts_as_user_applied(is_applied_status: Bool, is_default_relay_app: Bool) -> Bool:
  match is_applied_status is_default_relay_app:
    case True{} False{}:
      True{}
    case _ _:
      False{}

# First-run 2-step onboarding guide (`shouldShowFirstRunSteps()` in `src/web/tour.ts`):
# Add a member -> Try a question (without the removed scenario-kits step 2).
def first_run_steps_shown(has_conversations: Bool, has_completed_tour_base: Bool) -> Bool:
  match has_conversations has_completed_tour_base:
    case False{} False{}:
      True{}
    case _ _:
      False{}

# Cloud AI member company-prefix display naming (`src/shared/types.ts`: `CLOUD_PROVIDERS`,
# `PROVIDER_COMPANY`, `PROVIDER_LABEL`, `PROVIDER_SHORT_NAME`, `providerHasCompanyPrefix`,
# `providerShortName`).
# - All six built-in cloud AI members (`claude`, `codex`, `grok`, `antigravity`, `copilot`, `muse`)
#   always prepend their backing company name (`Anthropic`, `OpenAI`, `xAI`, `Google`, `GitHub`,
#   `Meta`) in `PROVIDER_LABEL` / `providerLabel`.
# - Open-source members and custom ACP harnesses never get a cloud company prefix.
# - Default chat `@mention` handles (`providerShortName`) never carry a cloud company prefix.
type ProviderKind is Data:
  ProviderCloud{}
  ProviderOpen{}
  ProviderCustomAcp{}

def provider_has_company_prefix(kind: ProviderKind) -> Bool:
  match kind:
    case ProviderCloud{}:
      True{}
    case ProviderOpen{}:
      False{}
    case ProviderCustomAcp{}:
      False{}

def short_handle_has_company_prefix(kind: ProviderKind) -> Bool:
  match kind:
    case ProviderCloud{}:
      False{}
    case ProviderOpen{}:
      False{}
    case ProviderCustomAcp{}:
      False{}

# Hosted Codex connector status promotion (`hostedCodexEffectiveStatus()`, src/shared/apps.ts).
# Only apps with explicit read-only self-profile verification (Slack) may promote `available` to `connected`.
type HostedStatus is Data:
  HostedConnected{}
  HostedAvailable{}
  HostedNeedsAuth{}
  HostedNotFound{}
  HostedDisabled{}
  HostedUnknown{}

def hosted_codex_effective_status(
  raw: HostedStatus,
  has_profile_verification: Bool,
  profile_verified: Bool
) -> HostedStatus:
  match raw has_profile_verification profile_verified:
    case HostedAvailable{} True{} True{}:
      HostedConnected{}
    case HostedAvailable{} _ _:
      HostedAvailable{}
    case HostedConnected{} _ _:
      HostedConnected{}
    case HostedNeedsAuth{} _ _:
      HostedNeedsAuth{}
    case HostedNotFound{} _ _:
      HostedNotFound{}
    case HostedDisabled{} _ _:
      HostedDisabled{}
    case HostedUnknown{} _ _:
      HostedUnknown{}

# Cloud AI member login method ordering (`orderLoginMethods()`, `loginMethodSpecs()`, and
# `LOGIN_METHODS` in `src/server/providers.ts`):
# - Whenever a cloud agent offers both browser sign-in and device-code sign-in (OpenAI Codex,
#   xAI Grok), browser sign-in is always the first option (index 0, default) and device-code
#   sign-in is always the second option (index 1).
# - Cloud agents that offer only device-code sign-in (GitHub Copilot, Meta Muse Code), only
#   browser sign-in, or neither (Anthropic Claude Code, Google Antigravity) keep their own
#   methods unchanged without inventing options.
# - Open-source agents and custom ACP harnesses expose no sign-in methods.
type LoginFlow is Data:
  LoginNone{}
  LoginBrowser{}
  LoginDevice{}
  LoginOther{}

type LoginOrder is Data:
  LoginOrderPair{
    first: LoginFlow,
    second: LoginFlow
  }

def login_method_order(
  is_cloud: Bool,
  has_browser: Bool,
  has_device: Bool,
  raw_first: LoginFlow,
  raw_second: LoginFlow
) -> LoginOrder:
  match is_cloud has_browser has_device:
    case False{} _ _:
      LoginOrderPair{LoginNone{}, LoginNone{}}
    case True{} True{} True{}:
      LoginOrderPair{LoginBrowser{}, LoginDevice{}}
    case True{} _ _:
      LoginOrderPair{raw_first, raw_second}

def login_order_first(o: LoginOrder) -> LoginFlow:
  match o:
    case LoginOrderPair{f, _}:
      f

def login_order_second(o: LoginOrder) -> LoginFlow:
  match o:
    case LoginOrderPair{_, s}:
      s

