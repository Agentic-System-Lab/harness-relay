/**
 * Pure serialized auto-save state machine shared by immediate-save Settings cards
 * (`LeadCard`, `LongTermMemorySection`, `SuggestionsSection`, `LimitsCard`).
 *
 * Guarantees (formally proved in `bend/settings_autosave.bend` and `LAWS.bend`):
 * - Single-flight serialization: at most one save request is in flight per channel.
 * - Immediate persistence: any valid change from idle or failed dispatches immediately.
 * - Validation safety: invalid or unchanged edits never dispatch a save request.
 * - Latest-wins / no stale clobber: responses never overwrite newer local edits made while saving.
 * - Bounded failure: errors from `saving` transition to `failed` (with explicit Retry) without looping.
 * - Zero focus loss: inputs are never disabled while a save is in flight.
 */

export type AutoSavePhase = 'idle' | 'saving' | 'saving-dirty' | 'failed';

export type AutoSaveEvent =
  | { kind: 'edit'; valid: boolean; changed: boolean }
  | { kind: 'response-ok'; stillChanged: boolean; valid: boolean }
  | { kind: 'response-err'; stillChanged: boolean; valid: boolean }
  | { kind: 'retry'; valid: boolean; changed: boolean };

export interface AutoSaveStep {
  phase: AutoSavePhase;
  /** Whether the caller must dispatch one save request now. */
  dispatch: boolean;
  /** Whether all edits have settled cleanly and "Saved" feedback should show. */
  showSaved: boolean;
  /** Whether the caller should clear any displayed save error. */
  clearError: boolean;
  /** Whether the caller should show the error from a failed save. */
  showError: boolean;
  /**
   * Whether an incoming server snapshot (from `response-ok`) may replace local draft fields.
   * True only when the channel settles cleanly to `'idle'` with no newer local changes.
   */
  syncDraftFromServer: boolean;
}

export type ImmediateSaveCard = 'lead' | 'limits';

export function autoSaveInFlight(phase: AutoSavePhase): boolean {
  return phase === 'saving' || phase === 'saving-dirty';
}

export function autoSaveSettled(phase: AutoSavePhase): boolean {
  return phase === 'idle';
}

/** Whether immediate actions that rely on persisted settings (e.g. Tidy up now, Look now) may run. */
export function autoSaveCanActOnSaved(phase: AutoSavePhase, hasPendingChange: boolean): boolean {
  return phase === 'idle' && !hasPendingChange;
}

/** Lead member and Runtime limits cards save immediately and render no manual Save button. */
export function cardShowsManualSaveButton(_card: ImmediateSaveCard): boolean {
  return false;
}

/** Editing controls stay interactive while saving so typing and keyboard focus are never dropped. */
export function autoSaveDisablesInputs(_phase: AutoSavePhase): boolean {
  return false;
}

/** Whether an external server refresh (poll, note action, SSE) may overwrite local draft state. */
export function autoSaveCanSyncExternalRefresh(phase: AutoSavePhase, hasPendingChange: boolean): boolean {
  return phase === 'idle' && !hasPendingChange;
}

/** Single-flight reset guard: a reset may start only once no auto-save request is in flight. */
export function autoSaveCanStartReset(phase: AutoSavePhase): boolean {
  return !autoSaveInFlight(phase);
}

/** Whether a completed reset must preserve a field value edited after the reset started. */
export function autoSaveResetKeepsEdit(editedAfterResetStart: boolean): boolean {
  return editedAfterResetStart;
}

/** Retry is offered only when the last save attempt failed. */
export function autoSaveShowsRetry(phase: AutoSavePhase): boolean {
  return phase === 'failed';
}

export function autoSaveStep(phase: AutoSavePhase, event: AutoSaveEvent): AutoSaveStep {
  switch (event.kind) {
    case 'edit': {
      const canSave = event.valid && event.changed;
      if (phase === 'idle' || phase === 'failed') {
        return {
          phase: canSave ? 'saving' : 'idle',
          dispatch: canSave,
          showSaved: false,
          clearError: true,
          showError: false,
          syncDraftFromServer: false,
        };
      }
      // Single-flight: while saving or saving-dirty, coalesce newer valid changes without concurrent dispatch.
      return {
        phase: canSave ? 'saving-dirty' : 'saving',
        dispatch: false,
        showSaved: false,
        clearError: true,
        showError: false,
        syncDraftFromServer: false,
      };
    }

    case 'response-ok': {
      if (phase !== 'saving' && phase !== 'saving-dirty') {
        return {
          phase,
          dispatch: false,
          showSaved: false,
          clearError: false,
          showError: false,
          syncDraftFromServer: false,
        };
      }
      if (event.stillChanged && event.valid) {
        return {
          phase: 'saving',
          dispatch: true,
          showSaved: false,
          clearError: true,
          showError: false,
          syncDraftFromServer: false,
        };
      }
      if (event.stillChanged && !event.valid) {
        return {
          phase: 'idle',
          dispatch: false,
          showSaved: false,
          clearError: true,
          showError: false,
          syncDraftFromServer: false,
        };
      }
      return {
        phase: 'idle',
        dispatch: false,
        showSaved: true,
        clearError: true,
        showError: false,
        syncDraftFromServer: true,
      };
    }

    case 'response-err': {
      if (phase === 'saving') {
        if (event.stillChanged && event.valid) {
          return {
            phase: 'failed',
            dispatch: false,
            showSaved: false,
            clearError: false,
            showError: true,
            syncDraftFromServer: false,
          };
        }
        return {
          phase: 'idle',
          dispatch: false,
          showSaved: false,
          clearError: true,
          showError: false,
          syncDraftFromServer: false,
        };
      }
      if (phase === 'saving-dirty') {
        if (event.stillChanged && event.valid) {
          return {
            phase: 'saving',
            dispatch: true,
            showSaved: false,
            clearError: true,
            showError: false,
            syncDraftFromServer: false,
          };
        }
        return {
          phase: 'idle',
          dispatch: false,
          showSaved: false,
          clearError: true,
          showError: false,
          syncDraftFromServer: false,
        };
      }
      return {
        phase,
        dispatch: false,
        showSaved: false,
        clearError: false,
        showError: false,
        syncDraftFromServer: false,
      };
    }

    case 'retry': {
      if (phase !== 'failed') {
        return {
          phase,
          dispatch: false,
          showSaved: false,
          clearError: false,
          showError: false,
          syncDraftFromServer: false,
        };
      }
      const canSave = event.valid && event.changed;
      return {
        phase: canSave ? 'saving' : 'idle',
        dispatch: canSave,
        showSaved: false,
        clearError: true,
        showError: false,
        syncDraftFromServer: false,
      };
    }
  }
}
