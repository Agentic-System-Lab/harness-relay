/**
 * Pure lifecycle decision gates for external-tool installation, update, rollback, startup recovery,
 * minimum-version gating, and atomic portable-archive publishing.
 *
 * Formally modeled in `bend/install_lifecycle.bend`, proved in `LAWS.bend` / `PROOF.bend`, and
 * exhaustively cross-checked in `test/bend-verify.test.ts`.
 */

export type CliStartOutcome = 'allowed' | 'refused_too_old';

export function cliStartGate(
  hasMinVersion: boolean,
  versionKnown: boolean,
  versionBelowMin: boolean,
  isVersionProbe: boolean,
): CliStartOutcome {
  if (isVersionProbe) return 'allowed';
  if (hasMinVersion && versionKnown && versionBelowMin) return 'refused_too_old';
  return 'allowed';
}

export type CuaUsability = 'own_usable' | 'own_too_old' | 'user_usable' | 'user_too_old' | 'missing';

export function cuaUsabilityGate(hasOwn: boolean, ownMeetsMin: boolean, hasUser: boolean, userMeetsMin: boolean): CuaUsability {
  if (hasOwn) return ownMeetsMin ? 'own_usable' : 'own_too_old';
  if (hasUser) return userMeetsMin ? 'user_usable' : 'user_too_old';
  return 'missing';
}

export function isCuaUsable(u: CuaUsability): boolean {
  return u === 'own_usable' || u === 'user_usable';
}

export function cuaOutdatedGate(isOwn: boolean, hasVersion: boolean, meetsTarget: boolean): boolean {
  return isOwn && hasVersion && !meetsTarget;
}

export type CliUpdateOutcome = 'start' | 'refused_busy' | 'settled' | 'refused_not_installed' | 'refused_agents_busy' | 'refused_blocked';

export function cliUpdateGate(
  opBusy: boolean,
  settledPutBack: boolean,
  isInstalled: boolean,
  agentsBusy: boolean,
  blocked: boolean,
): CliUpdateOutcome {
  if (opBusy) return 'refused_busy';
  if (settledPutBack) return 'settled';
  if (!isInstalled) return 'refused_not_installed';
  if (agentsBusy) return 'refused_agents_busy';
  if (blocked) return 'refused_blocked';
  return 'start';
}

export type CliRollbackOutcome =
  'start' | 'refused_busy' | 'settled' | 'refused_not_installed' | 'refused_no_previous' | 'refused_agents_busy';

export function cliRollbackGate(
  opBusy: boolean,
  settledPutBack: boolean,
  isInstalled: boolean,
  hasPrevious: boolean,
  agentsBusy: boolean,
): CliRollbackOutcome {
  if (opBusy) return 'refused_busy';
  if (settledPutBack) return 'settled';
  if (!isInstalled) return 'refused_not_installed';
  if (!hasPrevious) return 'refused_no_previous';
  if (agentsBusy) return 'refused_agents_busy';
  return 'start';
}

export type SettleAction = 'noop' | 'promote_moving' | 'restore_moving' | 'delete_rolled_back' | 'restore_rolled_back';

export function cliSettleStep(opBusy: boolean, hasMoving: boolean, hasRolledBack: boolean, hasValidCurrent: boolean): SettleAction {
  if (opBusy) return 'noop';
  if (hasMoving) return hasValidCurrent ? 'promote_moving' : 'restore_moving';
  if (hasRolledBack) return hasValidCurrent ? 'delete_rolled_back' : 'restore_rolled_back';
  return 'noop';
}

export function cliKeepReplaced(hasEarlier: boolean, earlierTooOld: boolean): boolean {
  return hasEarlier && !earlierTooOld;
}

export function cliPreviousCopyValid(
  hasNote: boolean,
  programExists: boolean,
  bothVersionsKnown: boolean,
  prevBeforeCurrent: boolean,
): boolean {
  if (!hasNote || !programExists) return false;
  return !bothVersionsKnown || prevBeforeCurrent;
}

export type CuaGuardOutcome = 'allow' | 'refuse_stopping' | 'refuse_removing' | 'refuse_rolling_back';

export function cuaGuardGate(stopping: boolean, removing: boolean, rollingBack: boolean): CuaGuardOutcome {
  if (stopping) return 'refuse_stopping';
  if (removing) return 'refuse_removing';
  if (rollingBack) return 'refuse_rolling_back';
  return 'allow';
}

export function cuaKeepPrevious(hasReplaced: boolean, replacedMeetsMin: boolean, replacedDiffersTarget: boolean): boolean {
  return hasReplaced && replacedMeetsMin && replacedDiffersTarget;
}

export function cuaRollbackOffered(
  usable: boolean,
  isOwn: boolean,
  staleMarked: boolean,
  prevMeetsMin: boolean,
  prevDiffersCurrent: boolean,
): boolean {
  return usable && isOwn && !staleMarked && prevMeetsMin && prevDiffersCurrent;
}

export function portableMayPublish(
  hasTools: boolean,
  downloadOk: boolean,
  sha256Ok: boolean,
  extractOk: boolean,
  probeOk: boolean,
  notCancelled: boolean,
): boolean {
  return hasTools && downloadOk && sha256Ok && extractOk && probeOk && notCancelled;
}

export type PortableSwapOutcome = 'published' | 'restored_previous' | 'clean_abort';

export function portableSwapOutcome(hadPrevious: boolean, moveNewOk: boolean, cancelledAfterMove: boolean): PortableSwapOutcome {
  if (moveNewOk && !cancelledAfterMove) return 'published';
  return hadPrevious ? 'restored_previous' : 'clean_abort';
}

export type LinuxBrowserInstallMode = 'package' | 'portable' | 'manual_package' | 'none';

/**
 * Chooses how Harness Relay installs a browser on Linux (`src/server/browser/install.ts`):
 * - Ubuntu's `chromium-browser` package is a Snap wrapper that fails without systemd (such as in
 *   Harness Relay's WSL2 distribution or containers), so package installs/commands are never offered
 *   on Ubuntu without systemd.
 * - When a working system package manager and admin rights are available, prefer the OS package
 *   (kept up to date by the distro).
 * - Otherwise, when a pinned Chrome for Testing build (`x64`/`arm64`), archive tools (`curl` +
 *   `unzip`), and Chromium's runtime shared libraries are present, install rootlessly into Harness
 *   Relay's managed folder.
 * - Otherwise fall back to the manual package command if supported, or none.
 *
 * Formally modeled in `bend/install_lifecycle.bend` (`linux_browser_install_mode`).
 */
export function linuxBrowserInstallMode(
  hasPackageManager: boolean,
  hasAdmin: boolean,
  isUbuntu: boolean,
  hasSystemd: boolean,
  hasPortableBuild: boolean,
  hasPortableTools: boolean,
  hasChromiumLibs: boolean,
): LinuxBrowserInstallMode {
  const packageSupported = hasPackageManager && (!isUbuntu || hasSystemd);
  if (packageSupported && hasAdmin) return 'package';
  if (hasPortableBuild && hasPortableTools && hasChromiumLibs) return 'portable';
  if (packageSupported) return 'manual_package';
  return 'none';
}
