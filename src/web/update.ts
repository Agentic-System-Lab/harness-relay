// The desktop app's updates in the chat: Settings' Version card, and the dialog that offers a new
// version once. Pure, so it can be tested without a DOM.

import type { UpdateStatus } from '../shared/types';
import type { Messages } from './i18n';

/** The version this browser was offered and dismissed (Later, or Update), so it is not offered again. */
export const DISMISSED_KEY = 'relay:updateDismissed';

/** The version this browser dismissed, if any (storage may be unavailable: then none). */
export function readDismissed(): string | null {
  try {
    return localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
}

export function writeDismissed(version: string): void {
  try {
    localStorage.setItem(DISMISSED_KEY, version);
  } catch {
    /* offered again next time */
  }
}

/**
 * Whether this page is in the desktop app's own window (Electron), where the app's dialogs show: not
 * another browser signed in to it, such as a phone's.
 */
export function isAppWindow(userAgent: string): boolean {
  return /\bElectron\//.test(userAgent);
}

/**
 * Whether to offer the newer version with a dialog: in the app's own window, once per version (not one
 * this browser dismissed with Later, nor one closed otherwise while the page is open: `closed`), and
 * not while an update is under way.
 */
export function shouldOffer(status: UpdateStatus | undefined, dismissed: string | null, appWindow: boolean, closed?: string): boolean {
  const version = status?.available?.version;
  return !!version && appWindow && !status.progress && version !== dismissed && version !== closed && version !== status.rolledBackFrom;
}

/**
 * Whether the dialog offering a new version shows: it opens only while no other dialog (nor the tour)
 * is open, the user is not typing, and nothing holds dialogs back (`held`: a voice recording), so it
 * never takes keys meant for something else; once it shows it stays while the version is on offer.
 */
export function offerShows(
  showing: boolean,
  o: { offerable: boolean; tourOpen: boolean; dialogsOpen: number; typing: boolean; held?: boolean },
): boolean {
  return showing ? o.offerable : o.offerable && !o.tourOpen && o.dialogsOpen === 0 && !o.typing && !o.held;
}

/** How long after a key typed into a text field the user still counts as typing. */
export const TYPING_PAUSE_MS = 5000;

/** Whether a key went to something the user types into (a text field, a text area, an editable element). */
export function typesText(target: { tagName?: string; isContentEditable?: boolean; type?: string } | null): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName?.toLowerCase();
  if (tag === 'textarea') return true;
  return (
    tag === 'input' &&
    !['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'range', 'color', 'image'].includes((target.type ?? 'text').toLowerCase())
  );
}

/** How soon to ask the server again after an Update (the app's own dialog may start one any time now). */
export const AFTER_UPDATE_MS = 60_000;

/**
 * How soon to ask the server again: often while a check, a download or an install goes on, or for a
 * while after Update was pressed (until `fastUntil`); else now and then (also while an update waits for
 * the conversations, which can take as long as they reply).
 */
export function pollDelay(status: UpdateStatus | undefined, now = 0, fastUntil = 0): number {
  const p = status?.progress;
  const moving =
    status?.checking ||
    p?.kind === 'downloading' ||
    p?.kind === 'installing' ||
    (p?.kind === 'rolling-back' && (p.phase === 'downloading' || p.phase === 'restoring'));
  return moving || now < fastUntil ? 2000 : 60_000;
}

/**
 * What Settings' Version card says of updates, and whether it is good news, news, or trouble. A check
 * GitHub refused for its rate limit says when the app checks again, or that it will shortly once that
 * time passed (`now`) and the app has not said more yet.
 */
export function updateLine(
  s: UpdateStatus,
  t: Messages,
  lang: string,
  now = Date.now(),
): { text: string; tone: 'ok' | 'news' | 'muted' | 'warn' } {
  const v = t.settings.version;
  const p = s.progress;
  if (p?.kind === 'rolling-back') {
    const text =
      p.phase === 'downloading' ? v.rollbackDownloading(p.percent ?? 0) : p.phase === 'waiting' ? v.rollbackWaiting : v.rollbackRestoring;
    return { text, tone: 'news' };
  }
  if (!s.updates) return { text: v.noUpdates, tone: 'muted' };
  if (p)
    return { text: p.kind === 'downloading' ? v.downloading(p.percent) : p.kind === 'waiting' ? v.waiting : v.installing, tone: 'news' };
  if (s.checking) return { text: v.checking, tone: 'muted' };
  if (s.available) return { text: v.available(s.available.version), tone: 'news' };
  if (s.updateBlockedByLicense) {
    return {
      text: v.updateBlockedByLicense(s.updateBlockedByLicense.version, s.updateBlockedByLicense.updatesUntil),
      tone: 'warn',
    };
  }
  // Refused for GitHub's limit: nothing for the user to do, the app asks again by itself, at a time it says.
  if (s.checkFailed && s.limitedUntil !== undefined) {
    // The time on one line: "10:07 AM" not broken before "AM" (WebKit's space there is a plain one).
    const at =
      s.limitedUntil > now ? new Date(s.limitedUntil).toLocaleTimeString(lang, { timeStyle: 'short' }).replace(/\s/g, '\u00a0') : undefined;
    return { text: v.checkLimited(at), tone: 'muted' };
  }
  if (s.checkFailed) return { text: v.checkFailed, tone: 'warn' };
  if (s.checkedAt === undefined) return { text: v.notChecked, tone: 'muted' };
  const at = new Date(s.checkedAt).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
  return { text: v.upToDate(at), tone: 'ok' };
}

/** Whether the server now runs another version (`now`) than the one this page was loaded from (`loaded`). */
export function versionChanged(loaded: string | undefined, now: string | undefined): boolean {
  return Boolean(loaded && now && loaded !== now);
}

/**
 * Reloads the page once the server runs another version than the one it was loaded from (it was
 * updated while the page was open): this page's code may not read what the new version sends. The
 * first answer is the version the page came from; the server is asked now and then and whenever the
 * window comes back. It runs outside React, so a page whose rendering failed on the new data still
 * reloads. Returns what stops it.
 */
export function watchVersion(
  ask: () => Promise<UpdateStatus>,
  reload: () => void,
  o: { every?: number; on?: (event: 'focus', listener: () => void) => () => void } = {},
): () => void {
  let loaded: string | undefined;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let off: (() => void) | undefined;
  const stop = () => {
    stopped = true;
    clearInterval(timer);
    off?.();
  };
  const check = async () => {
    if (stopped) return;
    try {
      const now = (await ask()).current;
      if (stopped) return;
      if (versionChanged(loaded, now)) {
        stop();
        reload();
      } else loaded ??= now;
    } catch {
      /* the server is not answering (restarting, say): asked again later */
    }
  };
  timer = setInterval(() => void check(), o.every ?? 60_000);
  off = o.on?.('focus', () => void check());
  void check();
  return stop;
}
