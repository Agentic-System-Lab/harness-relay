// The Windows desktop app's WSL2 status and guided setup, as the chat shows them (Settings →
// Advanced → Sandboxes and New chat's dialog). The desktop app owns WSL2 detection, UAC elevation,
// native data migration and restarting the server (desktop/src/main.ts, wsl.ts, wslMigrate.ts); the
// server keeps what the app last reported and forwards the user's click to it. Run any other way
// (`npm start`, macOS, Linux), this returns undefined so the UI shows nothing Windows-desktop-only.

import type { DesktopWslStatus } from '../shared/types';
import type { DesktopParent } from './parent';

export type WslSetupRequestOutcome = 'started' | 'unavailable' | 'already-wsl' | 'busy' | 'no-action';
export type WslDockerSetupOutcome = 'started' | 'unavailable' | 'not-wsl' | 'busy';

export class DesktopWsl {
  private last: DesktopWslStatus | undefined;

  constructor(private parent?: Pick<DesktopParent, 'send' | 'onWsl'>) {
    parent?.onWsl((wsl) => {
      this.last = wsl;
    });
  }

  /** Latest WSL2 status reported by the Windows desktop app, or undefined elsewhere. */
  status(): DesktopWslStatus | undefined {
    return this.last;
  }

  /**
   * Asks the Windows desktop app to run its guided WSL2 setup/switch (elevating if needed, and
   * optionally copying native Windows data on first switch).
   */
  setup(migrateData: boolean): WslSetupRequestOutcome {
    if (!this.parent || !this.last) return 'unavailable';
    if (this.last.runtime === 'wsl') return 'already-wsl';
    if (this.last.phase === 'elevating' || this.last.phase === 'preparing' || this.last.phase === 'migrating') {
      return 'busy';
    }
    const retryingReboot = this.last.phase === 'reboot-required';
    if (!retryingReboot && !this.last.action) return 'no-action';
    const nextPhase = retryingReboot || this.last.action === 'switch' ? 'preparing' : 'elevating';
    const queueMigrate =
      (Boolean(migrateData) || (retryingReboot && Boolean(this.last.migratePending))) && this.last.hasNativeData && !this.last.hasWslData;
    const { error: _prevErr, autoApplyPending: _prevAuto, migratePending: _prevMig, ...rest } = this.last;
    this.last = {
      ...rest,
      phase: nextPhase,
      ...(queueMigrate ? { migratePending: true } : {}),
    };
    this.parent.send({ type: 'wsl-setup', migrateData: queueMigrate });
    return 'started';
  }

  /**
   * Asks the Windows desktop app to install and start Docker Engine inside its `HarnessRelay` WSL2
   * distribution (only when currently running in WSL2). `serverInDockerGroup` tells the desktop app
   * whether the currently running WSL server process already carries the `docker` group.
   */
  setupDocker(serverInDockerGroup = false): WslDockerSetupOutcome {
    if (!this.parent || !this.last) return 'unavailable';
    if (this.last.runtime !== 'wsl') return 'not-wsl';
    if (this.last.dockerPhase === 'installing' || this.last.dockerPhase === 'restarting') return 'busy';
    const { dockerError: _prevErr, ...rest } = this.last;
    this.last = { ...rest, dockerPhase: 'installing' };
    this.parent.send({ type: 'wsl-docker-setup', serverInDockerGroup });
    return 'started';
  }
}
