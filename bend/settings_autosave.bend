import Base

# Formal model of Harness Relay's immediate auto-save state machine for Settings cards
# (`LeadCard`, `LongTermMemorySection`, `SuggestionsSection`, `LimitsCard`):
#   - No manual Save button is rendered on Lead member or Runtime limits settings cards.
#   - Any valid change from idle or failed dispatches immediately (single-flight serialized).
#   - Invalid or unchanged edits never dispatch a save request and never mark dirty.
#   - Editing controls are never disabled while a save is in flight (zero focus/keystroke loss).
#   - Incoming responses never overwrite newer local edits made while a save was in flight.
#   - Failed saves from `PhaseSaving` stop in `PhaseFailed` (no infinite loop) with an explicit Retry.
#   - Actions relying on saved state (Tidy up now, Look now) run only once settled with no pending changes.
# Mirrors:
#   - `src/web/autoSave.ts` (`autoSaveStep`, `autoSaveInFlight`, `autoSaveSettled`,
#     `autoSaveCanActOnSaved`, `cardShowsManualSaveButton`, `autoSaveDisablesInputs`,
#     `autoSaveShowsRetry`)

type AutoSavePhase is Data:
  PhaseIdle{}
  PhaseSaving{}
  PhaseSavingDirty{}
  PhaseFailed{}

type AutoSaveEvent is Data:
  EvEdit{valid: Bool, changed: Bool}
  EvResponseOk{still_changed: Bool, valid: Bool}
  EvResponseErr{still_changed: Bool, valid: Bool}
  EvRetry{valid: Bool, changed: Bool}

type AutoSaveStep is Data:
  Step{
    phase: AutoSavePhase,
    dispatch: Bool,
    show_saved: Bool,
    clear_error: Bool,
    show_error: Bool,
    sync_draft: Bool
  }

type SettingsCardKind is Data:
  CardLead{}
  CardRuntimeLimits{}

def in_flight(phase: AutoSavePhase) -> Bool:
  match phase:
    case PhaseIdle{}:
      False{}
    case PhaseSaving{}:
      True{}
    case PhaseSavingDirty{}:
      True{}
    case PhaseFailed{}:
      False{}

def is_settled(phase: AutoSavePhase) -> Bool:
  match phase:
    case PhaseIdle{}:
      True{}
    case PhaseSaving{}:
      False{}
    case PhaseSavingDirty{}:
      False{}
    case PhaseFailed{}:
      False{}

def can_act_on_saved(phase: AutoSavePhase, has_pending_change: Bool) -> Bool:
  match phase has_pending_change:
    case PhaseIdle{} False{}:
      True{}
    case _ _:
      False{}

def shows_manual_save_button(card: SettingsCardKind) -> Bool:
  match card:
    case CardLead{}:
      False{}
    case CardRuntimeLimits{}:
      False{}

def disables_inputs_while_saving(phase: AutoSavePhase) -> Bool:
  match phase:
    case PhaseIdle{}:
      False{}
    case PhaseSaving{}:
      False{}
    case PhaseSavingDirty{}:
      False{}
    case PhaseFailed{}:
      False{}

def can_sync_external_refresh(phase: AutoSavePhase, has_pending_change: Bool) -> Bool:
  match phase has_pending_change:
    case PhaseIdle{} False{}:
      True{}
    case _ _:
      False{}

def reset_can_start(phase: AutoSavePhase) -> Bool:
  Bool.not(in_flight(phase))

def reset_keeps_field_edit(edited_after_reset_start: Bool) -> Bool:
  edited_after_reset_start

def shows_retry_button(phase: AutoSavePhase) -> Bool:
  match phase:
    case PhaseIdle{}:
      False{}
    case PhaseSaving{}:
      False{}
    case PhaseSavingDirty{}:
      False{}
    case PhaseFailed{}:
      True{}

def step_phase(s: AutoSaveStep) -> AutoSavePhase:
  match s:
    case Step{p, _, _, _, _, _}:
      p

def step_dispatch(s: AutoSaveStep) -> Bool:
  match s:
    case Step{_, d, _, _, _, _}:
      d

def step_show_saved(s: AutoSaveStep) -> Bool:
  match s:
    case Step{_, _, ss, _, _, _}:
      ss

def step_clear_error(s: AutoSaveStep) -> Bool:
  match s:
    case Step{_, _, _, ce, _, _}:
      ce

def step_show_error(s: AutoSaveStep) -> Bool:
  match s:
    case Step{_, _, _, _, se, _}:
      se

def step_sync_draft(s: AutoSaveStep) -> Bool:
  match s:
    case Step{_, _, _, _, _, sd}:
      sd

def edit_from_rest(valid: Bool, changed: Bool) -> AutoSaveStep:
  match valid changed:
    case True{} True{}:
      Step{PhaseSaving{}, True{}, False{}, True{}, False{}, False{}}
    case _ _:
      Step{PhaseIdle{}, False{}, False{}, True{}, False{}, False{}}

def edit_from_inflight(valid: Bool, changed: Bool) -> AutoSaveStep:
  match valid changed:
    case True{} True{}:
      Step{PhaseSavingDirty{}, False{}, False{}, True{}, False{}, False{}}
    case _ _:
      Step{PhaseSaving{}, False{}, False{}, True{}, False{}, False{}}

def ok_from_inflight(still_changed: Bool, valid: Bool) -> AutoSaveStep:
  match still_changed valid:
    case True{} True{}:
      Step{PhaseSaving{}, True{}, False{}, True{}, False{}, False{}}
    case True{} False{}:
      Step{PhaseIdle{}, False{}, False{}, True{}, False{}, False{}}
    case False{} _:
      Step{PhaseIdle{}, False{}, True{}, True{}, False{}, True{}}

def err_from_saving(still_changed: Bool, valid: Bool) -> AutoSaveStep:
  match still_changed valid:
    case True{} True{}:
      Step{PhaseFailed{}, False{}, False{}, False{}, True{}, False{}}
    case _ _:
      Step{PhaseIdle{}, False{}, False{}, True{}, False{}, False{}}

def err_from_dirty(still_changed: Bool, valid: Bool) -> AutoSaveStep:
  match still_changed valid:
    case True{} True{}:
      Step{PhaseSaving{}, True{}, False{}, True{}, False{}, False{}}
    case _ _:
      Step{PhaseIdle{}, False{}, False{}, True{}, False{}, False{}}

def auto_save_step(phase: AutoSavePhase, ev: AutoSaveEvent) -> AutoSaveStep:
  match phase ev:
    case PhaseIdle{} EvEdit{valid, changed}:
      edit_from_rest(valid, changed)
    case PhaseFailed{} EvEdit{valid, changed}:
      edit_from_rest(valid, changed)
    case PhaseSaving{} EvEdit{valid, changed}:
      edit_from_inflight(valid, changed)
    case PhaseSavingDirty{} EvEdit{valid, changed}:
      edit_from_inflight(valid, changed)
    case PhaseSaving{} EvResponseOk{still_changed, valid}:
      ok_from_inflight(still_changed, valid)
    case PhaseSavingDirty{} EvResponseOk{still_changed, valid}:
      ok_from_inflight(still_changed, valid)
    case PhaseIdle{} EvResponseOk{_, _}:
      Step{PhaseIdle{}, False{}, False{}, False{}, False{}, False{}}
    case PhaseFailed{} EvResponseOk{_, _}:
      Step{PhaseFailed{}, False{}, False{}, False{}, False{}, False{}}
    case PhaseSaving{} EvResponseErr{still_changed, valid}:
      err_from_saving(still_changed, valid)
    case PhaseSavingDirty{} EvResponseErr{still_changed, valid}:
      err_from_dirty(still_changed, valid)
    case PhaseIdle{} EvResponseErr{_, _}:
      Step{PhaseIdle{}, False{}, False{}, False{}, False{}, False{}}
    case PhaseFailed{} EvResponseErr{_, _}:
      Step{PhaseFailed{}, False{}, False{}, False{}, False{}, False{}}
    case PhaseFailed{} EvRetry{valid, changed}:
      edit_from_rest(valid, changed)
    case PhaseIdle{} EvRetry{_, _}:
      Step{PhaseIdle{}, False{}, False{}, False{}, False{}, False{}}
    case PhaseSaving{} EvRetry{_, _}:
      Step{PhaseSaving{}, False{}, False{}, False{}, False{}, False{}}
    case PhaseSavingDirty{} EvRetry{_, _}:
      Step{PhaseSavingDirty{}, False{}, False{}, False{}, False{}, False{}}
