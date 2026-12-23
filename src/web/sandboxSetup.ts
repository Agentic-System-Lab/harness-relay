import type { SandboxSetupView, SandboxUser } from '../shared/types';

/*
 * What the page shows of the agents' sandboxes' setup (`src/server/sandboxSetup.ts`): Settings →
 * Sandboxes (`components/SandboxSetup.tsx`), and the dialog New chat opens while something is missing
 * (`components/SandboxSetupDialog.tsx`), once in this browser: Not now leaves it to Settings.
 */

/** Where this browser keeps that its user answered the dialog (Not now, or an install started). */
export const ASKED_KEY = 'relay:sandbox-setup-asked';

export function readAsked(): boolean {
  try {
    return localStorage.getItem(ASKED_KEY) !== null;
  } catch {
    return false;
  }
}

export function writeAsked(): void {
  try {
    localStorage.setItem(ASKED_KEY, '1');
  } catch {
    /* asked again next time */
  }
}

/** Whether a Windows desktop WSL2 setup/switch/migration is currently running. */
export const wslRunning = (view: SandboxSetupView | undefined): boolean => {
  const phase = view?.wsl?.phase;
  return phase === 'elevating' || phase === 'preparing' || phase === 'migrating';
};

/** Whether the Windows desktop app can run a guided WSL2 action right now (install, update, upgrade-version, switch). */
export const wslActionable = (view: SandboxSetupView | undefined): boolean =>
  Boolean(view?.wsl && view.wsl.runtime === 'native' && view.wsl.action && !wslRunning(view) && view.wsl.phase !== 'reboot-required');

/** Whether Settings should offer a manual "check & apply WSL2 now" retry while waiting for a Windows reboot. */
export const wslCanRetryReboot = (view: SandboxSetupView | undefined): boolean =>
  Boolean(view?.wsl && view.wsl.runtime === 'native' && view.wsl.phase === 'reboot-required');

/** Whether the user can opt to copy native Windows data into WSL2 on first switch. */
export const wslCanMigrate = (view: SandboxSetupView | undefined): boolean =>
  Boolean(view?.wsl && view.wsl.runtime === 'native' && view.wsl.hasNativeData && !view.wsl.hasWslData && view.wsl.action);

/** Whether New chat opens the dialog: something is missing (or Windows desktop WSL2 can be enabled), nothing runs, and this browser was not asked yet. */
export function askOnNewChat(view: SandboxSetupView | undefined, asked: boolean): boolean {
  if (!view || asked || setupRunning(view)) return false;
  return Boolean(view.needs.length || wslActionable(view));
}

/** Whether Install does anything here: some need is not blocked, and no install runs. */
export function canInstall(view: SandboxSetupView | undefined): boolean {
  return Boolean(view && view.job?.state !== 'running' && view.needs.some((n) => !n.blocked));
}

/** Whether the setup is under way (the view is asked again every second while it is). */
export const setupRunning = (view: SandboxSetupView | undefined) => view?.job?.state === 'running' || wslRunning(view);

/** The needs Harness Relay cannot install here, with what to run by hand. */
export const byHand = (view: SandboxSetupView | undefined) => (view?.needs ?? []).filter((n) => n.blocked && n.command);

/** Who a need is for, in words: the CLIs' names, and the open agents' as `open` says. */
export function usersText(
  users: readonly SandboxUser[],
  name: (u: Exclude<SandboxUser, 'open'>) => string,
  open: string,
  sep = ', ',
): string {
  return users.map((u) => (u === 'open' ? open : name(u))).join(sep);
}
