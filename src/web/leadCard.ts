/**
 * Settings → Members → Lead member: one Save, at the card's bottom right, for everything in it. The lead
 * agent's choice, naming new chats, and the switches of long-term memory and suggestions to explore are drafts
 * until then; each part's draft holds only what differs from what is saved.
 */

/** A part's draft after the user changed `patch`: a change back to the saved value leaves the draft. */
export function draftWith<T extends object>(saved: T, draft: Partial<T>, patch: Partial<T>): Partial<T> {
  const next: Partial<T> = { ...draft, ...patch };
  for (const key of Object.keys(patch) as (keyof T)[]) if (next[key] === saved[key]) delete next[key];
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
