import {
  DEFAULT_LIMITS,
  SERVER_LIMIT_KEYS,
  SERVER_LIMIT_SPECS,
  type LimitsSettingsPatch,
  type LimitsSettingsView,
  type ServerLimitKey,
  type ServerLimits,
} from '../shared/types';

export type LimitGroupId = 'team' | 'projects' | 'recovery' | 'automations' | 'jobs';

/** The element id of a group of Runtime limits: a folded row, opened by Settings' search (`openAnchor()`). */
export const limitGroupAnchor = (group: LimitGroupId) => `settings-limits-${group}`;

/** Runtime limits grouped as Settings → Advanced → Runtime limits presents them. */
export const LIMIT_GROUPS: readonly { id: LimitGroupId; keys: readonly ServerLimitKey[] }[] = [
  {
    id: 'team',
    keys: ['maxTeamAgents', 'maxAutoTeamAgents', 'turnTimeoutMinutes', 'checkAutoFixes', 'maxAccounts', 'globalMaxConcurrentRuns'],
  },
  {
    id: 'projects',
    keys: ['projectPlanMaxThreads', 'projectAdjustmentLimit', 'projectTaskWakes', 'projectMaxDependsOn', 'projectMaxCards'],
  },
  {
    id: 'recovery',
    keys: ['turnRetries', 'modelSwitches', 'restartResumes', 'turnHeartbeatMinutes', 'freshHistoryMaxChars'],
  },
  {
    id: 'automations',
    keys: [
      'eventRetries',
      'eventRetryMinutes',
      'pauseReminderHours',
      'autonomousBudgetUsd',
      'autonomousBudgetTokens',
      'expectReplyReminderHours',
      'expectReplyTimeoutHours',
      'taskWakeBatchSeconds',
      'taskWakeWindowMinutes',
      'taskWakesPerWindow',
    ],
  },
  {
    id: 'jobs',
    keys: ['jobsPerChat', 'jobsRunning', 'jobMaxHours', 'jobWakesInARow'],
  },
];

export type LimitsDraft = Record<ServerLimitKey, string>;

export type LimitCrossError =
  | { kind: 'jobsPerChatExceedsRunning'; perChat: number; running: number }
  | { kind: 'autoTeamExceedsTeam'; autoMax: number; teamMax: number };

export interface LimitsEvaluation {
  /** Keys whose text is not a whole number in their allowed range. */
  fieldErrors: Partial<Record<ServerLimitKey, true>>;
  /** Cross-field conflict on the resulting effective limits, if any. */
  crossError?: LimitCrossError;
  /** Changed keys to send to `PUT /api/settings/limits` (empty when nothing changed or invalid). */
  patch: LimitsSettingsPatch;
  /** Whether any field differs from `view.effective`. */
  changed: boolean;
  /** Whether the draft is valid and ready to save. */
  valid: boolean;
  /** Effective values if this draft were saved. */
  nextEffective: ServerLimits;
}

/** The value a key falls back to when no Settings override is saved: startup env, else built-in default. */
export function inheritedLimit(view: LimitsSettingsView, key: ServerLimitKey): number {
  return view.env[key] ?? DEFAULT_LIMITS[key];
}

/** Initial text draft from a `LimitsSettingsView`. */
export function limitsDraftFrom(view: LimitsSettingsView): LimitsDraft {
  const out = {} as LimitsDraft;
  for (const key of SERVER_LIMIT_KEYS) out[key] = String(view.effective[key]);
  return out;
}

/** Parses one field's text as a whole number in `[min, max]`, or returns undefined when invalid. */
export function parseLimitText(key: ServerLimitKey, raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const n = Number(trimmed);
  const spec = SERVER_LIMIT_SPECS[key];
  return Number.isSafeInteger(n) && n >= spec.min && n <= spec.max ? n : undefined;
}

/** Validates a draft against `view`, computes the minimal save patch and any field/cross errors. */
export function evaluateLimitsDraft(view: LimitsSettingsView, draft: LimitsDraft): LimitsEvaluation {
  const fieldErrors: Partial<Record<ServerLimitKey, true>> = {};
  const nextEffective: ServerLimits = { ...view.effective };
  const patch: LimitsSettingsPatch = {};
  let changed = false;

  for (const key of SERVER_LIMIT_KEYS) {
    const raw = draft[key] ?? '';
    const parsed = parseLimitText(key, raw);
    if (parsed === undefined) {
      fieldErrors[key] = true;
      changed = changed || raw.trim() !== String(view.effective[key]);
      continue;
    }
    nextEffective[key] = parsed;
    if (parsed !== view.effective[key]) {
      changed = true;
      patch[key] = parsed;
    }
  }

  let crossError: LimitCrossError | undefined;
  if (!fieldErrors.jobsPerChat && !fieldErrors.jobsRunning && nextEffective.jobsPerChat > nextEffective.jobsRunning) {
    crossError = { kind: 'jobsPerChatExceedsRunning', perChat: nextEffective.jobsPerChat, running: nextEffective.jobsRunning };
  } else if (
    !fieldErrors.maxAutoTeamAgents &&
    !fieldErrors.maxTeamAgents &&
    (view.saved.maxAutoTeamAgents !== undefined || patch.maxAutoTeamAgents !== undefined) &&
    nextEffective.maxAutoTeamAgents > nextEffective.maxTeamAgents
  ) {
    crossError = { kind: 'autoTeamExceedsTeam', autoMax: nextEffective.maxAutoTeamAgents, teamMax: nextEffective.maxTeamAgents };
  }

  const valid = Object.keys(fieldErrors).length === 0 && !crossError;
  return { fieldErrors, crossError, patch: valid ? patch : {}, changed, valid, nextEffective };
}

/** Whether any limit currently has a saved override in Settings. */
export function hasSavedLimits(view: LimitsSettingsView | undefined): boolean {
  return Boolean(view && Object.keys(view.saved).length > 0);
}

/** Patch that clears every saved override back to its startup env or built-in default. */
export function resetAllLimitsPatch(view: LimitsSettingsView): LimitsSettingsPatch {
  const patch: LimitsSettingsPatch = {};
  for (const key of SERVER_LIMIT_KEYS) {
    if (view.saved[key] !== undefined) patch[key] = null;
  }
  return patch;
}

/**
 * Merges server values from a completed reset into `currentDraft` without clobbering any field
 * the user edited after the reset started (`keyEditSeq[k] > resetStartSeq`).
 */
export function mergeLimitsAfterReset(
  updated: LimitsSettingsView,
  currentDraft: LimitsDraft,
  keyEditSeq: Partial<Record<ServerLimitKey, number>>,
  resetStartSeq: number,
  onlyKey?: ServerLimitKey,
): LimitsDraft {
  const next: LimitsDraft = { ...currentDraft };
  const keys = onlyKey ? [onlyKey] : SERVER_LIMIT_KEYS;
  for (const key of keys) {
    if ((keyEditSeq[key] ?? 0) <= resetStartSeq) {
      next[key] = String(updated.effective[key]);
    }
  }
  return next;
}
