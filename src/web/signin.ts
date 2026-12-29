import { codeFromHash } from '../shared/auth';

/**
 * Where the sign-in page tells someone to get a sign-in link (components/SignIn.tsx): the terminal
 * the server was started in, or, for a server the desktop app started, the app's menu. The app's own
 * window signs in again from its menu item that opens it; a browser, from the one that opens the chat
 * in the browser.
 */
export type SignInWhere = 'terminal' | 'desktop-window' | 'desktop-browser';

/** Whether the page is in the desktop app's window: Electron names itself in the user agent. */
export function inDesktopWindow(userAgent: string): boolean {
  return /\bElectron\/\d/.test(userAgent);
}

/** `desktopServer`: GET /api/auth said the desktop app started the server. */
export function signInWhere(o: { desktopServer: boolean; userAgent: string }): SignInWhere {
  if (!o.desktopServer) return 'terminal';
  return inDesktopWindow(o.userAgent) ? 'desktop-window' : 'desktop-browser';
}

/** What the page needs to sign in with a link: the API's calls and the address. */
export interface LinkDeps {
  /** GET /api/auth. */
  status(): Promise<{ signedIn: boolean; desktop?: boolean; restore?: boolean }>;
  /** POST /api/auth/login: rejects when the code does not work. */
  signIn(code: string): Promise<void>;
  /** POST /api/auth/restore: restores a missing localStorage key from an inherited HTTPS `__Host-` cookie. */
  restore?(): Promise<void>;
  /** The address's fragment (`location.hash`). */
  hash(): string;
  /** Takes the code out of the address, so it stays in neither the history nor a shared link. */
  dropCode(): void;
}

/**
 * Why a sign-in did not work, as the sign-in page says it (design §11.4, never in words like code
 * expired or session): the link used or out of date (the server refused its code), Harness Relay out of
 * reach (no answer from it), too many wrong tries, or something else (in the server's own words).
 */
export type SignInProblem = 'expired' | 'offline' | 'tooMany' | 'other';

/** A sign-in that did not work: the error's own words, and which problem it is. */
export interface SignInFailure {
  message: string;
  problem: SignInProblem;
}

/**
 * The problem a sign-in's error is: by the status the server answered with (400: the code does not
 * work; 429: too many tries), and none at all (a network error, the time running out) is out of reach.
 */
export function signInFailure(e: unknown): SignInFailure {
  const message = e instanceof Error ? e.message : String(e);
  const status = (e as { status?: unknown } | null)?.status;
  if (typeof status !== 'number') return { message, problem: 'offline' };
  return { message, problem: status === 400 ? 'expired' : status === 429 ? 'tooMany' : 'other' };
}

/**
 * The code in what was pasted into the sign-in page: the code itself, or a whole sign-in link (the code
 * its `#code=…` carries, whatever address it is on).
 */
export function codeFromInput(input: string): string {
  const text = input.trim();
  const at = text.indexOf('#');
  return (at >= 0 && codeFromHash(text.slice(at))?.trim()) || text;
}

/** Signed in or not after a link; `error` says why a link did not sign this browser in. */
export interface LinkResult {
  signedIn: boolean;
  error?: SignInFailure;
}

/** Whether the server knows this browser (GET /api/auth); not when it cannot say. */
export async function askSignedIn(d: LinkDeps): Promise<boolean> {
  return (await d.status().catch(() => ({ signedIn: false }))).signedIn;
}

/**
 * Signs in with the code a sign-in link carries (`#code=…`), and takes it out of the address;
 * undefined when the address has none. The code is used up also in a browser signed in already (its
 * new session replaces the old one), so it does not keep working in the browser's history. A link
 * that no longer works changes nothing for a browser that is signed in: `signedIn` says whether it
 * is, read once the code has failed (a failed code leaves the session as it was); else the server is
 * asked.
 */
export async function signInWithLink(
  d: LinkDeps,
  signedIn: () => boolean | Promise<boolean> = () => askSignedIn(d),
): Promise<LinkResult | undefined> {
  const code = codeFromHash(d.hash());
  if (!code) return undefined;
  d.dropCode();
  try {
    await d.signIn(code);
    return { signedIn: true };
  } catch (e) {
    if (await signedIn()) return { signedIn: true };
    return { signedIn: false, error: signInFailure(e) };
  }
}

/** Where the page starts: signed in or not, and whether the desktop app started the server. */
export interface PageStart extends LinkResult {
  desktop: boolean;
}

/**
 * The page's first check: the server's word, then the link the page opened with, if any (the desktop
 * app always opens it with one), or an automatic HTTPS Home Screen cookie restore when Safari copied
 * the `__Host-` cookie without `localStorage`. The server is asked once, also for a link that does not work.
 */
export async function pageStart(d: LinkDeps): Promise<PageStart> {
  const status = await d.status().catch(() => ({ signedIn: false, desktop: false, restore: false }));
  const desktop = status.desktop === true;
  const link = await signInWithLink(d, () => status.signedIn);
  if (link) return { ...link, desktop };
  if (!status.signedIn && status.restore === true && d.restore) {
    try {
      await d.restore();
      return { signedIn: true, desktop };
    } catch {
      return { signedIn: false, desktop };
    }
  }
  return { signedIn: status.signedIn, desktop };
}

/** Where the page keeps its first check while it runs (a React ref). */
export interface HeldCheck {
  current: Promise<PageStart> | undefined;
}

/** One run of the page's first effect, as `runFirstCheck` started it. */
export interface FirstCheckRun {
  /** Ends the run: nothing is shown after. */
  end(): void;
  /**
   * Another tab signed this browser in, and the server says so. True when the first check is shown
   * already, for the page to show the app now; else the first check's result shows it, as that
   * check's answer is out of date.
   */
  signedInElsewhere(): boolean;
}

/**
 * One run of the page's first effect: shows the first check (`pageStart`) when it is done, unless the
 * run has ended by then. Runs share the check while it runs: React runs the effect twice in
 * development (StrictMode), ending the first run at once, and a check of the second run's own would
 * find the link's code gone from the address and go by a status asked before the first one's sign-in,
 * showing the sign-in page to a browser the link had just signed in. The run that shows the check lets
 * it go, so a run after it checks again rather than shows an old result.
 */
export function runFirstCheck(held: HeldCheck, d: LinkDeps, show: (s: PageStart) => void): FirstCheckRun {
  let live = true;
  let shown = false;
  let elsewhere = false;
  const first = (held.current ??= pageStart(d));
  void first.then((s) => {
    if (!live) return;
    if (held.current === first) held.current = undefined;
    shown = true;
    show(elsewhere ? { signedIn: true, desktop: s.desktop } : s);
  });
  return {
    end: () => {
      live = false;
    },
    signedInElsewhere: () => {
      if (!shown) elsewhere = true;
      return shown;
    },
  };
}
