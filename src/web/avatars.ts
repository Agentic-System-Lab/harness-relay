/*
 * Client-side state for member cartoon character avatars (`SettingsView.memberAvatars`), plus the
 * shared profile view model used by both the live `MemberProfileModal` and zero-JS shared pages.
 * Mirrors `src/web/focus.ts`: caches the last known value in localStorage (`relay:memberAvatars`) so
 * chats and settings open without visual flicker before `GET /api/settings` responds, and notifies
 * mounted views immediately whenever the user toggles the switch in Settings → Members → Available members.
 */

import { avatarAnimationFor, avatarSpeciesFor, avatarSrc, memberProfileElementId, resolveAvatarOutfit } from '../shared/avatar';
import {
  providerLabel,
  type AvatarAnimation,
  type AvatarOutfit,
  type AvatarSpecies,
  type Provider,
  type ProviderStatus,
} from '../shared/types';
import type { Messages } from './i18n';
import { providerColor } from './util';

export const AVATARS_KEY = 'relay:memberAvatars';

export interface MemberProfileTarget {
  provider: Provider;
  name: string;
  role?: string;
  isLead?: boolean;
  /** Optional model / effort summary shown as a subtle badge in the dialog. */
  modelSummary?: string;
  /** Optional permission cap label (e.g. "Read-only"). */
  permissionLabel?: string;
  /** Optional custom provider statuses for resolving custom ACP harness labels. */
  providers?: readonly ProviderStatus[];
}

/** Resolved display fields for `MemberProfileModal` and its zero-JS shared-page counterpart. */
export interface MemberProfileView {
  /** Deterministic DOM id (`member-profile-<hex>`) shared across triggers for the same member profile. */
  id: string;
  displayName: string;
  provider: Provider;
  species: AvatarSpecies;
  outfit: AvatarOutfit;
  avatarSrc: string;
  animation: AvatarAnimation;
  accent: string;
  cliName: string;
  outfitLabel: string;
  speciesLabel: string;
  modelSummary?: string;
  permissionLabel?: string;
  roleHeading: string;
  roleText: string;
  roleMuted: boolean;
}

/** Canonical string key identifying one member profile snapshot for deduplication. */
export function memberProfileKey(target: MemberProfileTarget): string {
  const cliName = providerLabel(target.provider, target.providers);
  return JSON.stringify([
    target.provider,
    target.name,
    target.role?.trim() ?? '',
    Boolean(target.isLead),
    cliName,
    target.modelSummary ?? '',
    target.permissionLabel ?? '',
  ]);
}

/** Deterministic element id for a `MemberProfileTarget` (`member-profile-<hex>`). */
export function memberProfileIdFor(target: MemberProfileTarget): string {
  return memberProfileElementId(memberProfileKey(target));
}

/** Resolve every label, badge, sprite URL, animation and role body shown in the character profile modal. */
export function resolveMemberProfileView(target: MemberProfileTarget, t: Messages): MemberProfileView {
  const species = avatarSpeciesFor(target.provider);
  const outfit = resolveAvatarOutfit({ name: target.name, role: target.role, isLead: target.isLead });
  const displayName = target.isLead ? target.name : `@${target.name}`;
  const cliName = providerLabel(target.provider, target.providers);
  const trimmedRole = target.role?.trim() ?? '';
  const hasRole = Boolean(trimmedRole || target.isLead);
  const roleText = trimmedRole || (target.isLead ? t.avatars.leadDescription : t.chat.noRole);
  return {
    id: memberProfileIdFor(target),
    displayName,
    provider: target.provider,
    species,
    outfit,
    avatarSrc: avatarSrc(species, outfit),
    animation: avatarAnimationFor(outfit),
    accent: providerColor(target.provider),
    cliName,
    outfitLabel: t.avatars.outfits[outfit],
    speciesLabel: t.avatars.species[species],
    modelSummary: target.modelSummary,
    permissionLabel: target.permissionLabel,
    roleHeading: t.avatars.roleHeading,
    roleText,
    roleMuted: !hasRole,
  };
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;

const listeners = new Set<(on: boolean) => void>();

/** This browser's localStorage when reachable (none outside a browser or in a restricted private window). */
export function avatarStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * Whether member character avatars are enabled as this browser last saw the setting.
 * Defaults to `true` (feature is enabled by default until turned off in Settings or `RELAY_MEMBER_AVATARS=off`).
 */
export function memberAvatarsPref(storage: Store | undefined): boolean {
  try {
    const kept = storage?.getItem(AVATARS_KEY);
    return kept === 'off' ? false : true;
  } catch {
    return true;
  }
}

/** Persist the setting as the server reported (or Settings saved) it, and notify mounted components. */
export function saveMemberAvatarsPref(storage: Store | undefined, on: boolean): void {
  try {
    storage?.setItem(AVATARS_KEY, on ? 'on' : 'off');
  } catch {
    // Storage refused: still update this page's live state.
  }
  for (const fn of listeners) fn(on);
}

/** Subscribe to live toggles of `memberAvatars` within this tab. Returns an unsubscribe callback. */
export function subscribeMemberAvatars(fn: (on: boolean) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
