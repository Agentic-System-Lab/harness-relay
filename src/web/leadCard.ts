import {
  LEAD_RUN_KINDS,
  NATIVE_OFF_SUPPORT,
  NATIVE_ON_SUPPORT,
  isBuiltinProvider,
  leadNativeFor,
  nativeItemsFor,
  nativeOffFor,
  nativeOnFor,
  sameLeadNative,
  type ExperienceSettings,
  type LeadAgentSettings,
  type LeadNativeConfig,
  type LeadRunKind,
  type MemoryEmbeddingSettings,
  type MemorySettings,
  type Provider,
  type ProviderAccountView,
  type SettingsUpdate,
  type SuggestionSettings,
  type TechDepth,
} from '../shared/types';
import { nativeOffTotal } from './native';

/**
 * Settings → Members → Lead member: every change saves immediately without a Save button.
 * Pure helpers here compute minimal patches and sanitize drafts while keeping each CLI's choices.
 */

/** A part's draft after the user changed `patch`: a change back to the saved value leaves the draft. */
export function draftWith<T extends object>(saved: T, draft: Partial<T>, patch: Partial<T>): Partial<T> {
  const next: Partial<T> = { ...draft, ...patch };
  for (const key of Object.keys(patch) as (keyof T)[]) {
    const a = next[key];
    const b = saved[key];
    if (
      a === b ||
      (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null && JSON.stringify(a) === JSON.stringify(b))
    ) {
      delete next[key];
    }
  }
  return next;
}

/** Whether a part's draft changes anything. */
export function changes(draft: object): boolean {
  return Object.keys(draft).length > 0;
}

/**
 * Whether Settings → Members shows the Lead member card: once at least one member is ready (or a link
 * or search result leads straight to `#/settings/lead`), and kept shown while Settings stays open so
 * signing out a member never hides the card from under the reader. On a fresh installation with no
 * ready members yet, hiding it keeps the focus on adding a first member.
 */
export function leadCardShown(readyCount: number, section: string | undefined, shownBefore: boolean): boolean {
  return shownBefore || readyCount > 0 || section === 'lead';
}

/**
 * Initial lead-only native config when the user enables custom agent config for the lead member:
 * seeded from the chosen account's current settings (sanitized for `provider`), so tweaking one
 * item keeps the rest as it was.
 */
export function initialLeadNative(
  provider: Provider,
  account?: Pick<ProviderAccountView, 'nativeOff' | 'nativeItems' | 'nativeOn'>,
): LeadNativeConfig {
  return {
    nativeOff: nativeOffFor(provider, account?.nativeOff ?? []),
    nativeItems: nativeItemsFor(provider, account?.nativeItems ?? {}),
    nativeOn: nativeOnFor(provider, account?.nativeOn ?? []),
  };
}

/**
 * Toggles lead-only custom agent config on/off in `LeadCard`'s draft: turning it off clears the
 * override (back to inheriting the account's settings); turning it back on restores `saved` when
 * one was saved for this provider, else seeds from the account.
 */
export function toggleLeadNative(
  provider: Provider,
  current: LeadNativeConfig | undefined,
  on: boolean,
  account?: Pick<ProviderAccountView, 'nativeOff' | 'nativeItems' | 'nativeOn'>,
  saved?: LeadNativeConfig,
): LeadNativeConfig | undefined {
  if (!on) return undefined;
  if (current) return current;
  return saved ? leadNativeFor(provider, saved) : initialLeadNative(provider, account);
}

/** Counts how many native parts/items a config leaves out (including subagents) and features it turns on. */
export function leadNativeCounts(cfg: Pick<LeadNativeConfig, 'nativeOff' | 'nativeItems' | 'nativeOn'> | undefined): {
  offCount: number;
  onCount: number;
} {
  if (!cfg) return { offCount: 0, onCount: 0 };
  const offCount = nativeOffTotal(cfg.nativeOff, cfg.nativeItems) + (cfg.nativeOff.includes('subagents') ? 1 : 0);
  return { offCount, onCount: cfg.nativeOn.length };
}

/**
 * Whether the lead member's Agent config row has anything to choose for `provider`: something its runs can
 * leave out or turn on. Cursor and Antigravity have neither (`NATIVE_OFF_SUPPORT`, `NATIVE_ON_SUPPORT`): the
 * row says so instead of offering a switch that changes nothing.
 */
export function leadConfigurable(provider: Provider): boolean {
  return isBuiltinProvider(provider) && (NATIVE_OFF_SUPPORT[provider].length > 0 || NATIVE_ON_SUPPORT[provider].length > 0);
}

/**
 * What the lead card sends for the lead member: its own agent config, or `null` when it has none (unticked),
 * which clears the saved one; left out, the server would keep it (`PUT /api/settings`).
 */
export function leadUpdate(lead: LeadAgentSettings): NonNullable<SettingsUpdate['lead']> {
  return { ...lead, native: lead.native ?? null };
}

/** Each CLI's own agent config draft in the card, kept while the user tries another CLI. */
export type KeptLeadNative = Record<string, LeadNativeConfig | undefined>;

/**
 * The lead member's own agent config once the card switches from one CLI to another: the draft it had for `to`
 * earlier in this card, else none (a config is one CLI's); `current`, the draft for `from`, kept for coming back.
 */
export function switchLeadNative(
  kept: KeptLeadNative,
  from: Provider,
  current: LeadNativeConfig | undefined,
  to: Provider,
): { kept: KeptLeadNative; native: LeadNativeConfig | undefined } {
  const next: KeptLeadNative = { ...kept, [from]: current };
  return { kept: next, native: next[to] };
}

/** Next per-task routing entry when the user selects a member (or clears it to inherit the default lead). */
export function routingWithProvider(current: LeadAgentSettings | null | undefined, provider: Provider | ''): LeadAgentSettings | null {
  if (!provider) return null;
  if (current?.provider === provider) return current;
  return { provider };
}

/** Next per-task routing entry when the user picks or enters a model for the selected member. */
export function routingWithModel(current: LeadAgentSettings | null | undefined, model: string): LeadAgentSettings | null {
  if (!current?.provider) return null;
  const trimmed = model.trim();
  return {
    provider: current.provider,
    ...(current.account ? { account: current.account } : {}),
    ...(trimmed ? { model: trimmed } : {}),
    ...(current.effort ? { effort: current.effort } : {}),
  };
}

function sameRoutingEntry(a: LeadAgentSettings | null | undefined, b: LeadAgentSettings | null | undefined): boolean {
  const pa = a?.provider ?? '';
  const pb = b?.provider ?? '';
  if (!pa && !pb) return true;
  return (
    pa === pb &&
    (a?.model ?? '') === (b?.model ?? '') &&
    (a?.account ?? '') === (b?.account ?? '') &&
    (a?.effort ?? '') === (b?.effort ?? '')
  );
}

/** Updates `draft[kind]` to `next`, removing the draft entry when it matches what is already saved. */
export function routingDraftWith(
  saved: Partial<Record<LeadRunKind, LeadAgentSettings>> | undefined,
  draft: Partial<Record<LeadRunKind, LeadAgentSettings | null>>,
  kind: LeadRunKind,
  next: LeadAgentSettings | null,
): Partial<Record<LeadRunKind, LeadAgentSettings | null>> {
  const out = { ...draft };
  if (sameRoutingEntry(next, saved?.[kind])) delete out[kind];
  else out[kind] = next;
  return out;
}

/** Local snapshot of the `PUT /api/settings` fields edited inside `LeadCard`. */
export interface LeadCardSettingsSnapshot {
  lead: LeadAgentSettings;
  leadByKind: Partial<Record<LeadRunKind, LeadAgentSettings>>;
  chatTitles: boolean;
  focusReading: boolean;
  techDepth: TechDepth;
  coachingMode: boolean;
}

export function sameLeadSettings(a: LeadAgentSettings, b: LeadAgentSettings): boolean {
  return (
    a.provider === b.provider &&
    (a.model ?? '') === (b.model ?? '') &&
    (a.effort ?? '') === (b.effort ?? '') &&
    (a.account ?? '') === (b.account ?? '') &&
    sameLeadNative(a.native, b.native)
  );
}

/** Minimal `PUT /api/settings` payload turning `saved` into `current`, or undefined when identical. */
export function leadSettingsPatch(saved: LeadCardSettingsSnapshot, current: LeadCardSettingsSnapshot): SettingsUpdate | undefined {
  const patch: SettingsUpdate = {};
  let hasAny = false;

  if (!sameLeadSettings(current.lead, saved.lead)) {
    patch.lead = leadUpdate(current.lead);
    hasAny = true;
  }

  const routing: Partial<Record<LeadRunKind, LeadAgentSettings | null>> = {};
  let routingDirty = false;
  for (const kind of LEAD_RUN_KINDS) {
    const cur = current.leadByKind[kind];
    const prev = saved.leadByKind[kind];
    if (!sameRoutingEntry(cur, prev)) {
      routing[kind] = cur ?? null;
      routingDirty = true;
    }
  }
  if (routingDirty) {
    patch.leadByKind = routing;
    hasAny = true;
  }

  if (current.chatTitles !== saved.chatTitles) {
    patch.chatTitles = current.chatTitles;
    hasAny = true;
  }
  if (current.focusReading !== saved.focusReading) {
    patch.focusReading = current.focusReading;
    hasAny = true;
  }
  if (current.techDepth !== saved.techDepth) {
    patch.techDepth = current.techDepth;
    hasAny = true;
  }
  if (current.coachingMode !== saved.coachingMode) {
    patch.coachingMode = current.coachingMode;
    hasAny = true;
  }

  return hasAny ? patch : undefined;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Client-side mirror of loopback URL checks for local memory embeddings. */
export function isValidMemoryEmbeddingUrl(baseUrl: string): boolean {
  const raw = baseUrl.trim();
  if (!raw) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    return LOOPBACK_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Client-side mirror of embedding model name validation (1..160 trimmed chars). */
export function isValidMemoryEmbeddingModel(model: string): boolean {
  const trimmed = model.trim();
  return trimmed.length > 0 && trimmed.length <= 160;
}

/** Client-side mirror of `validateMemorySettings` embedding checks so partial edits never spam HTTP 400. */
export function isValidMemoryEmbedding(embedding: MemoryEmbeddingSettings): boolean {
  if (embedding.provider !== 'ollama' && embedding.provider !== 'openai-local') return false;
  return isValidMemoryEmbeddingUrl(embedding.baseUrl) && isValidMemoryEmbeddingModel(embedding.model);
}

/** Parses raw archive retention days input as a whole number in `[0, 365]`, or undefined when empty/invalid. */
export function parseArchiveRetentionDays(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) && n >= 0 && n <= 365 ? n : undefined;
}

export const DEFAULT_MEMORY_EMBEDDING: MemoryEmbeddingSettings = {
  enabled: false,
  provider: 'ollama',
  baseUrl: 'http://127.0.0.1:11434',
  model: 'nomic-embed-text',
};

function sameMemoryEmbedding(a: MemoryEmbeddingSettings, b: MemoryEmbeddingSettings): boolean {
  return a.enabled === b.enabled && a.provider === b.provider && a.baseUrl === b.baseUrl && a.model === b.model;
}

export interface MemorySettingsPatchEval {
  patch: Partial<MemorySettings>;
  valid: boolean;
  changed: boolean;
  embeddingInvalid: boolean;
  retentionInvalid: boolean;
}

/**
 * Computes the minimal `PUT /api/memory/settings` patch and validation flags for auto-save.
 *
 * Guarantees:
 * - Turning local vector recall off with an invalid half-edited URL/model falls back to the saved valid
 *   embedding (or defaults) with `enabled: false`, and once the server reflects that fallback, re-evaluating
 *   reaches a fixed point (`changed: false`) so auto-save never loops.
 * - An invalid `embedding` or `archiveRetentionDays` draft is omitted from the outgoing patch rather than
 *   silently blocking unrelated valid switches (`enabled`, `review`, `autoTidy`, `legacyRanking`).
 */
export function memorySettingsPatch(
  saved: MemorySettings,
  current: MemorySettings,
  options?: { archiveRetentionRaw?: string },
): MemorySettingsPatchEval {
  const normalizedSaved: MemorySettings = {
    ...saved,
    embedding: { ...DEFAULT_MEMORY_EMBEDDING, ...(saved.embedding ?? {}) },
  };
  const normalizedCurrent: MemorySettings = {
    ...current,
    embedding: { ...DEFAULT_MEMORY_EMBEDDING, ...(current.embedding ?? {}) },
  };

  let retentionInvalid = false;
  let candidateRetention = normalizedCurrent.archiveRetentionDays;
  if (options?.archiveRetentionRaw !== undefined) {
    const parsed = parseArchiveRetentionDays(options.archiveRetentionRaw);
    if (parsed === undefined) {
      retentionInvalid = true;
      candidateRetention = normalizedSaved.archiveRetentionDays;
    } else {
      candidateRetention = parsed;
    }
  } else if (
    candidateRetention !== undefined &&
    (!Number.isInteger(candidateRetention) || candidateRetention < 0 || candidateRetention > 365)
  ) {
    retentionInvalid = true;
    candidateRetention = normalizedSaved.archiveRetentionDays;
  }

  // Normalize trimmed embedding strings for comparison against server-trimmed values.
  const trimmedEmbedding: MemoryEmbeddingSettings = {
    ...normalizedCurrent.embedding!,
    baseUrl: normalizedCurrent.embedding!.baseUrl.trim(),
    model: normalizedCurrent.embedding!.model.trim(),
  };
  const candidate: MemorySettings = {
    ...normalizedCurrent,
    archiveRetentionDays: candidateRetention,
    embedding: trimmedEmbedding,
  };
  const patch = draftWith(normalizedSaved, {}, candidate);

  let embeddingInvalid = false;
  if (patch.embedding !== undefined) {
    if (!patch.embedding.enabled && !isValidMemoryEmbedding(patch.embedding)) {
      // Turning local vector recall off must always succeed even if URL/model was half-edited,
      // and must settle cleanly once the server already holds the same disabled fallback.
      const fallback = isValidMemoryEmbedding(normalizedSaved.embedding!) ? normalizedSaved.embedding! : DEFAULT_MEMORY_EMBEDDING;
      const disabledEmbedding: MemoryEmbeddingSettings = { ...fallback, enabled: false };
      if (sameMemoryEmbedding(disabledEmbedding, normalizedSaved.embedding!)) {
        delete patch.embedding;
      } else {
        patch.embedding = disabledEmbedding;
      }
    } else if (!isValidMemoryEmbedding(patch.embedding)) {
      embeddingInvalid = true;
      delete patch.embedding;
    }
  }

  const hasValidPatch = changes(patch);
  const hasInvalid = retentionInvalid || embeddingInvalid;
  if (hasValidPatch) {
    return { patch, valid: true, changed: true, embeddingInvalid, retentionInvalid };
  }
  if (hasInvalid) {
    return { patch: {}, valid: false, changed: true, embeddingInvalid, retentionInvalid };
  }
  return { patch: {}, valid: true, changed: false, embeddingInvalid: false, retentionInvalid: false };
}

/** Computes the minimal `PUT /api/suggestions/settings` patch between `saved` and `current`. */
export function suggestionSettingsPatch(
  saved: SuggestionSettings,
  current: SuggestionSettings,
): { patch: Partial<SuggestionSettings>; changed: boolean } {
  const patch = draftWith(saved, {}, current);
  return { patch, changed: changes(patch) };
}

/** Computes the minimal `PUT /api/experience/settings` patch between `saved` and `current`. */
export function experienceSettingsPatch(
  saved: ExperienceSettings,
  current: ExperienceSettings,
): { patch: Partial<ExperienceSettings>; changed: boolean } {
  const patch = draftWith(saved, {}, current);
  return { patch, changed: changes(patch) };
}
