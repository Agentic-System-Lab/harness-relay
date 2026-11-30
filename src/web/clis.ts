import { tooOldFor, versionBefore } from '../shared/cliVersions';
import {
  isOpenProvider,
  type CliInstallJobView,
  type AccountStatus,
  type CliInstallBlock,
  type CliInstallView,
  type Provider,
  type ProviderStatus,
} from '../shared/types';

/**
 * What a CLI's card in Settings shows about installing it from there (`components/CliInstall.tsx`):
 * - `none`: nothing (its status is not in yet, or it is installed some other way);
 * - `offer`: an Install button, as the CLI is not found (`retry`: after an install that failed or was
 *   cancelled, whose words and output are shown with it);
 * - `blocked`: why it cannot be installed here (a program its install needs, or this system);
 * - `running`: its install under way, with Cancel and the installer's output so far;
 * - `running`: its install (or update, `job.update`) under way, with Cancel and the installer's output so far;
 * - `ours`: Harness Relay installed it, with Remove (`inUse`: the CLI's executable path is that program;
 *   `update`: the update offered, `cliUpdate`; `back`: the copy an update replaced, kept to go back to,
 *   `cliBack`; `failed`: an update that failed or was cancelled since, which left this copy in place,
 *   with how it ended).
 *
 * A CLI that is too old is not `installed` (nothing runs on it): an Install button is offered, which
 * installs a current one in Harness Relay's own folder and leaves the user's own copy as it is.
 */
export type CliInstallShown =
  | { kind: 'none' }
  | { kind: 'offer'; retry: boolean }
  | { kind: 'blocked'; block: CliInstallBlock }
  | { kind: 'running' }
  | { kind: 'ours'; inUse: boolean; update?: CliUpdate; back?: CliBack; failed?: CliInstallJobView };

export function cliInstallShown(status: ProviderStatus | undefined, view: CliInstallView | undefined): CliInstallShown {
  if (!status || !view) return { kind: 'none' };
  if (view.job?.state === 'running') return { kind: 'running' };
  if (view.installed) {
    const update = cliUpdate(status, view);
    const back = cliBack(view);
    const job = view.job;
    const failed = job?.update && (job.state === 'failed' || job.state === 'cancelled') ? job : undefined;
    return {
      kind: 'ours',
      inUse: view.installed.inUse,
      ...(update ? { update } : {}),
      ...(back ? { back } : {}),
      ...(failed ? { failed } : {}),
    };
  }
  if (status.installed) return { kind: 'none' };
  if (view.blocked) return { kind: 'blocked', block: view.blocked };
  const ended = view.job?.state;
  return { kind: 'offer', retry: ended === 'failed' || ended === 'cancelled' };
}

/**
 * The update Settings offers for the copy Harness Relay installed of a CLI (never for the user's own):
 * while it is the program in use, it can be installed here now (not `blocked`), and its status was
 * checked since it was installed, either
 * - too old to run (`tooOld`): Update installs a current one (`to`, when an install puts in a known
 *   version: `CliInstallView.installs`);
 * - or older than the version an install puts in now (`to`, the one this Harness Relay was checked
 *   with): installed by an earlier Harness Relay, which was checked with an older one.
 * `from`: the version it says it is. Undefined when there is none to offer, nor when the copy kept to
 * go back to is that version already (the user went back from it): Go back switches to it.
 */
export interface CliUpdate {
  tooOld: boolean;
  to?: string;
  from?: string;
}

export function cliUpdate(status: ProviderStatus | undefined, view: CliInstallView | undefined): CliUpdate | undefined {
  const ours = view?.installed;
  if (!status || !view || !ours?.inUse || view.blocked || view.job?.state === 'running') return undefined;
  // What it said before it was installed (or updated): not of this copy.
  if ((status.checkedAt ?? 0) < ours.at) return undefined;
  const to = view.installs;
  const from = status.version;
  if (status.tooOld) return { tooOld: true, ...(to ? { to } : {}), ...(from ? { from } : {}) };
  if (!status.installed || !to || !from || versionBefore(from, to) !== true) return undefined;
  const kept = ours.previous?.version;
  if (kept && versionBefore(kept, to) === false) return undefined;
  return { tooOld: false, to, from };
}

/**
 * The copy an update replaced, kept beside Harness Relay's own to go back to (`installed.previous`),
 * which Settings offers to switch to: while the copy in use is Harness Relay's and nothing is under way,
 * unless it is too old to run. `version`: its version, when its install recorded one.
 */
export interface CliBack {
  version?: string;
}

export function cliBack(view: CliInstallView | undefined): CliBack | undefined {
  const kept = view?.installed?.inUse ? view.installed.previous : undefined;
  if (!view || !kept || view.job?.state === 'running') return undefined;
  if (kept.version && tooOldFor(view.provider, kept.version)) return undefined;
  return kept.version ? { version: kept.version } : {};
}

/**
 * Whether the CLI's status was checked before Harness Relay installed it (the check after the install
 * is still under way): the card then says it is being checked, not that the CLI is missing.
 */
export function statusBeforeInstall(status: ProviderStatus | undefined, view: CliInstallView | undefined): boolean {
  return Boolean(status && view?.installed?.inUse && !status.installed && (status.checkedAt ?? 0) < view.installed.at);
}

type AssistantReadiness =
  | { kind: 'ready'; account?: AccountStatus }
  | {
      kind:
        'checking' | 'signIn' | 'install' | 'update' | 'backend' | 'requirements' | 'executable' | 'installing' | 'updating' | 'unknown';
    };

/** The setup step for the Settings overview. Only a confirmed sign-in or key can be advertised as ready. */
export function assistantReadiness(status: ProviderStatus | undefined, install: CliInstallView | undefined): AssistantReadiness {
  if (install?.job?.state === 'running') return { kind: install.job.update ? 'updating' : 'installing' };
  if (!status || statusBeforeInstall(status, install)) return { kind: 'checking' };
  if (status.tooOld) return { kind: 'update' };
  if (!status.installed) {
    if (install?.installed || status.auth.detail) return { kind: 'executable' };
    return { kind: install?.blocked ? 'requirements' : 'install' };
  }
  if (isOpenProvider(status.provider)) {
    if (status.auth.loggedIn === null) return { kind: 'unknown' };
    return { kind: status.auth.loggedIn ? 'ready' : 'backend' };
  }
  const account = status.accounts.find((a) => a.auth.loggedIn || a.usingStoredApiKey);
  if (account) return status.accounts.length > 1 ? { kind: 'ready', account } : { kind: 'ready' };
  return { kind: status.accounts.some((a) => a.auth.loggedIn === null) ? 'unknown' : 'signIn' };
}

/** Whether some CLI's install is under way (the views are asked again every second until none is). */
export function anyInstalling(views: readonly CliInstallView[]): boolean {
  return views.some((v) => v.job?.state === 'running');
}

/** The CLIs whose install was under way in `before` and has ended in `after`: their status and settings changed. */
export function installsEnded(before: readonly CliInstallView[], after: readonly CliInstallView[]): Provider[] {
  return after
    .filter((v) => v.job && v.job.state !== 'running' && before.some((b) => b.provider === v.provider && b.job?.state === 'running'))
    .map((v) => v.provider);
}

/** The last `lines` lines of an installer's output (while it runs, the card shows only these). */
export function logTail(log: string, lines = 12): string {
  const all = log.replace(/\s+$/, '').split('\n');
  return all.slice(-lines).join('\n');
}

/** `views` with `view` in its CLI's place (an answer to an install, a cancel or a removal). */
export function withView(views: readonly CliInstallView[], view: CliInstallView): CliInstallView[] {
  return views.some((v) => v.provider === view.provider) ? views.map((v) => (v.provider === view.provider ? view : v)) : [...views, view];
}

/** How often installs still under way are asked about once Settings is closed. */
export const FOLLOW_MS = 2000;
/** For how long at most: longer than an install may take (20 minutes, and its program's check). */
export const FOLLOW_TRIES = 750;

/**
 * Once Settings is closed with installs under way (`shown`): asks `load` every `FOLLOW_MS` until none
 * is, telling `onEnded` of each CLI whose install ended, so that the sidebar's status follows. An
 * answer that does not come is asked again on the next tick.
 */
export async function followInstalls(
  shown: readonly CliInstallView[],
  load: () => Promise<CliInstallView[]>,
  onEnded: (p: Provider) => void,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<void> {
  let before = shown;
  for (let tries = 0; anyInstalling(before) && tries < FOLLOW_TRIES; tries++) {
    await wait(FOLLOW_MS);
    let after: CliInstallView[];
    try {
      after = await load();
    } catch {
      continue;
    }
    for (const p of installsEnded(before, after)) onEnded(p);
    before = after;
  }
}
