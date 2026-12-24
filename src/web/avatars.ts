/*
 * Client-side state for member cartoon character avatars (`SettingsView.memberAvatars`).
 * Mirrors `src/web/focus.ts`: caches the last known value in localStorage (`relay:memberAvatars`) so
 * chats and settings open without visual flicker before `GET /api/settings` responds, and notifies
 * mounted views immediately whenever the user toggles the switch in Settings → Members → Available members.
 */

export const AVATARS_KEY = 'relay:memberAvatars';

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
