import {
  NATIVE_OFF_SUPPORT,
  NATIVE_ON_SUPPORT,
  isBuiltinProvider,
  leadNativeFor,
  nativeItemsFor,
  nativeOffFor,
  nativeOnFor,
  type LeadAgentSettings,
  type LeadNativeConfig,
  type LeadRunKind,
  type Provider,
  type ProviderAccountView,
  type SettingsUpdate,
} from '../shared/types';
import { nativeOffTotal } from './native';

/**
 * Settings → Members → Lead member: one Save, at the card's bottom right, for everything in it. The lead
 * agent's choice, naming new chats, and the switches of long-term memory and suggestions to explore are drafts
 * until then; each part's draft holds only what differs from what is saved.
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
 * What the card's Save sends for the lead member: its own agent config, or `null` when it has none (unticked),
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
