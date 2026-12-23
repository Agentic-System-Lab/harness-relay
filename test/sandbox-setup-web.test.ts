import { describe, expect, it } from 'vitest';
import type { DesktopWslStatus, SandboxSetupView, ServerToDesktop } from '../src/shared/types';
import { DesktopWsl } from '../src/server/desktopWsl';
import {
  askOnNewChat,
  byHand,
  canInstall,
  readAsked,
  setupRunning,
  usersText,
  writeAsked,
  wslActionable,
  wslCanMigrate,
  wslCanRetryReboot,
  wslRunning,
} from '../src/web/sandboxSetup';

const packages = {
  kind: 'packages' as const,
  items: ['bubblewrap', 'socat'],
  for: ['claude' as const, 'open' as const],
  command: 'sudo apt-get install -y bubblewrap socat',
};
const job = (state: 'running' | 'success' | 'failed' | 'cancelled') => ({ state, startedAt: 1, log: '' });

describe('the sandboxes’ setup on the page', () => {
  it('opens the dialog on New chat while something is missing, no install runs, and this browser was not asked', () => {
    const view: SandboxSetupView = { platform: 'linux', needs: [packages], admin: 'sudo' };
    expect(askOnNewChat(view, false)).toBe(true);
    expect(askOnNewChat(view, true)).toBe(false);
    expect(askOnNewChat({ platform: 'linux', needs: [] }, false)).toBe(false);
    expect(askOnNewChat(undefined, false)).toBe(false);
    expect(askOnNewChat({ ...view, job: job('running') }, false)).toBe(false);
    // Missing, but nothing of it can be installed here: still asked, with what to run by hand.
    expect(askOnNewChat({ platform: 'linux', needs: [{ ...packages, blocked: 'admin' }] }, false)).toBe(true);
  });

  it('offers Install only for what can be installed here, and says what to run by hand for the rest', () => {
    const node = { kind: 'node' as const, items: ['26.15.0'], for: ['open' as const], command: 'curl …' };
    const blocked = { ...packages, blocked: 'admin' as const };
    expect(canInstall({ platform: 'linux', needs: [packages] })).toBe(true);
    expect(canInstall({ platform: 'linux', needs: [blocked] })).toBe(false);
    expect(canInstall({ platform: 'linux', needs: [node, blocked] })).toBe(true);
    expect(canInstall({ platform: 'linux', needs: [packages], job: job('running') })).toBe(false);
    expect(canInstall({ platform: 'linux', needs: [] })).toBe(false);
    expect(byHand({ platform: 'linux', needs: [node, blocked] })).toEqual([blocked]);
    // A need with no command (no build of Node.js for this computer) has nothing to copy.
    expect(byHand({ platform: 'linux', needs: [{ ...node, command: '', blocked: 'node' }] })).toEqual([]);
    expect(setupRunning({ platform: 'linux', needs: [], job: job('running') })).toBe(true);
    expect(setupRunning({ platform: 'linux', needs: [], job: job('failed') })).toBe(false);
  });

  it('handles Windows desktop WSL2 guided setup states and data copy eligibility', () => {
    const baseWsl: DesktopWslStatus = {
      runtime: 'native',
      problem: 'not-installed',
      action: 'install',
      needsAdmin: true,
      needsReboot: true,
      command: 'wsl --install --no-distribution',
      phase: 'idle',
      hasNativeData: true,
      hasWslData: false,
      nativeWorktrees: 0,
    };
    const view: SandboxSetupView = { platform: 'win32', needs: [], wsl: baseWsl };
    expect(wslActionable(view)).toBe(true);
    expect(wslCanMigrate(view)).toBe(true);
    expect(wslRunning(view)).toBe(false);
    expect(setupRunning(view)).toBe(false);
    expect(askOnNewChat(view, false)).toBe(true);
    expect(askOnNewChat(view, true)).toBe(false);

    // While elevating / preparing / migrating, setupRunning polls and New chat does not re-open.
    for (const phase of ['elevating', 'preparing', 'migrating'] as const) {
      const busy = { ...view, wsl: { ...baseWsl, phase } };
      expect(wslRunning(busy)).toBe(true);
      expect(setupRunning(busy)).toBe(true);
      expect(wslActionable(busy)).toBe(false);
      expect(askOnNewChat(busy, false)).toBe(false);
    }

    // Waiting for reboot: New chat does not nag (`wslActionable` false), while Settings offers manual check/retry (`wslCanRetryReboot` true).
    const rebootView = { ...view, wsl: { ...baseWsl, phase: 'reboot-required' as const, autoApplyPending: true } };
    expect(wslActionable(rebootView)).toBe(false);
    expect(askOnNewChat(rebootView, false)).toBe(false);
    expect(wslCanRetryReboot(rebootView)).toBe(true);
    expect(wslCanRetryReboot(view)).toBe(false);
    expect(wslCanRetryReboot({ ...view, wsl: { ...baseWsl, runtime: 'wsl', phase: 'reboot-required' } })).toBe(false);
    expect(wslActionable({ ...view, wsl: { ...baseWsl, runtime: 'wsl', action: undefined } })).toBe(false);
    expect(wslActionable({ ...view, wsl: { ...baseWsl, problem: 'virtualization', action: undefined } })).toBe(false);

    // Never offers data migration if WSL2 already has data or native has none.
    expect(wslCanMigrate({ ...view, wsl: { ...baseWsl, hasWslData: true } })).toBe(false);
    expect(wslCanMigrate({ ...view, wsl: { ...baseWsl, hasNativeData: false } })).toBe(false);
  });

  it('DesktopWsl forwards guided setup requests to parent and guards invalid states', () => {
    const sent: ServerToDesktop[] = [];
    let push!: (wsl: DesktopWslStatus) => void;
    const coord = new DesktopWsl({
      send: (m) => sent.push(m),
      onWsl: (fn) => (push = fn),
    });

    expect(coord.status()).toBeUndefined();
    expect(coord.setup(true)).toBe('unavailable');

    const ready: DesktopWslStatus = {
      runtime: 'native',
      problem: 'old',
      action: 'update',
      needsAdmin: true,
      needsReboot: false,
      phase: 'idle',
      hasNativeData: true,
      hasWslData: false,
      nativeWorktrees: 0,
    };
    push(ready);
    expect(coord.status()).toEqual(ready);
    expect(coord.setup(true)).toBe('started');
    expect(coord.status()?.phase).toBe('elevating');
    expect(coord.status()?.migratePending).toBe(true);
    expect(coord.setup(true)).toBe('busy');
    expect(sent).toEqual([{ type: 'wsl-setup', migrateData: true }]);

    push({ ...ready, problem: undefined, action: 'switch', needsAdmin: false, phase: 'idle' });
    expect(coord.setup(false)).toBe('started');
    expect(coord.status()?.phase).toBe('preparing');

    // Retrying from reboot-required is allowed even when `action` is absent (e.g. virtualization seen before reboot),
    // transitions optimistically to `preparing`, clears `autoApplyPending`, and preserves queued `migratePending`.
    push({
      ...ready,
      problem: 'virtualization',
      action: undefined,
      phase: 'reboot-required',
      autoApplyPending: true,
      migratePending: true,
    });
    expect(coord.setup(false)).toBe('started');
    expect(coord.status()?.phase).toBe('preparing');
    expect(coord.status()?.autoApplyPending).toBeUndefined();
    expect(coord.status()?.migratePending).toBe(true);
    expect(sent.at(-1)).toEqual({ type: 'wsl-setup', migrateData: true });

    push({ ...ready, phase: 'reboot-required', autoApplyPending: true, migratePending: undefined });
    expect(coord.setup(false)).toBe('started');
    expect(coord.status()?.phase).toBe('preparing');
    expect(coord.status()?.migratePending).toBeUndefined();
    expect(sent.at(-1)).toEqual({ type: 'wsl-setup', migrateData: false });

    // Retrying from reboot-required when WSL2 already has data never queues migration.
    push({ ...ready, hasWslData: true, phase: 'reboot-required', autoApplyPending: true, migratePending: true });
    expect(coord.setup(true)).toBe('started');
    expect(coord.status()?.phase).toBe('preparing');
    expect(coord.status()?.migratePending).toBeUndefined();
    expect(sent.at(-1)).toEqual({ type: 'wsl-setup', migrateData: false });

    // Outside reboot-required, setup(false) strips any stale migratePending flag.
    push({ ...ready, phase: 'idle', migratePending: true });
    expect(coord.setup(false)).toBe('started');
    expect(coord.status()?.phase).toBe('elevating');
    expect(coord.status()?.migratePending).toBeUndefined();
    expect(sent.at(-1)).toEqual({ type: 'wsl-setup', migrateData: false });

    push({ ...ready, phase: 'elevating' });
    expect(coord.setup(false)).toBe('busy');

    push({ ...ready, runtime: 'wsl', action: undefined });
    expect(coord.setup(false)).toBe('already-wsl');

    push({ ...ready, problem: 'virtualization', action: undefined });
    expect(coord.setup(false)).toBe('no-action');
  });

  it('names whose sandboxes need it', () => {
    expect(usersText(['claude', 'copilot', 'open'], (p) => p.toUpperCase(), 'the open-source agents')).toBe(
      'CLAUDE, COPILOT, the open-source agents',
    );
    // Chinese lists with 、.
    expect(usersText(['claude', 'open'], (p) => p, '開源 agent', '、')).toBe('claude、開源 agent');
  });

  it('asks again where the browser keeps nothing (no storage here)', () => {
    expect(() => writeAsked()).not.toThrow();
    expect(readAsked()).toBe(false);
  });
});
