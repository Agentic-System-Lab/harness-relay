import { describe, expect, it } from 'vitest';
import type { CliInstallView, ProviderStatus } from '../src/shared/types';
import {
  FOLLOW_MS,
  FOLLOW_TRIES,
  anyInstalling,
  assistantReadiness,
  cliBack,
  cliInstallShown,
  cliUpdate,
  followInstalls,
  installsEnded,
  logTail,
  statusBeforeInstall,
  withView,
} from '../src/web/clis';

const status = (o: Partial<ProviderStatus> = {}): ProviderStatus => ({
  provider: 'codex',
  installed: false,
  bin: 'codex',
  auth: { loggedIn: null },
  usingStoredApiKey: false,
  accounts: [],
  checkedAt: 100,
  ...o,
});

const view = (o: Partial<CliInstallView> = {}): CliInstallView => ({
  provider: 'codex',
  method: 'npm',
  command: 'npm install -g @openai/codex',
  dir: '/data/clis/codex',
  ...o,
});

const job = (state: 'running' | 'success' | 'failed' | 'cancelled') => ({ state, startedAt: 1, log: '' });
const ours = { bin: '/data/clis/codex/bin/codex', at: 200, inUse: true };

describe('cliInstallShown', () => {
  it('shows nothing until the status and the install are in, nor for a CLI installed some other way', () => {
    expect(cliInstallShown(undefined, view())).toEqual({ kind: 'none' });
    expect(cliInstallShown(status(), undefined)).toEqual({ kind: 'none' });
    expect(cliInstallShown(status({ installed: true }), view())).toEqual({ kind: 'none' });
  });

  it('offers to install a CLI that is not found, again after a failed or cancelled install', () => {
    expect(cliInstallShown(status(), view())).toEqual({ kind: 'offer', retry: false });
    expect(cliInstallShown(status(), view({ job: job('failed') }))).toEqual({ kind: 'offer', retry: true });
    expect(cliInstallShown(status(), view({ job: job('cancelled') }))).toEqual({ kind: 'offer', retry: true });
  });

  it('says why it cannot be installed here', () => {
    expect(cliInstallShown(status(), view({ blocked: 'npm' }))).toEqual({ kind: 'blocked', block: 'npm' });
  });

  it('shows an install under way, whatever the status says', () => {
    expect(cliInstallShown(status(), view({ job: job('running') }))).toEqual({ kind: 'running' });
    expect(cliInstallShown(status({ installed: true }), view({ job: job('running') }))).toEqual({ kind: 'running' });
  });

  it('offers to remove what Harness Relay installed, and says when another program is in use', () => {
    expect(cliInstallShown(status({ installed: true, checkedAt: 300 }), view({ installed: ours, job: job('success') }))).toEqual({
      kind: 'ours',
      inUse: true,
    });
    expect(cliInstallShown(status({ installed: true }), view({ installed: { ...ours, inUse: false } }))).toEqual({
      kind: 'ours',
      inUse: false,
    });
    // Also when the path set instead is not found: it can still be removed.
    expect(cliInstallShown(status(), view({ installed: { ...ours, inUse: false } }))).toEqual({
      kind: 'ours',
      inUse: false,
    });
  });

  it("offers a current copy for a CLI too old to run: installed beside the user's own, or updated when it is ours", () => {
    const old = status({ tooOld: '0.100.0', version: '0.27.0', checkedAt: 300 });
    // The user's own copy (Homebrew's, npm's…): another one in Harness Relay's folder, the user's left as it is.
    expect(cliInstallShown(old, view())).toEqual({ kind: 'offer', retry: false });
    // The one Harness Relay installed and runs: Update installs it anew (to the version checked, when known).
    expect(cliInstallShown(old, view({ installed: ours }))).toEqual({
      kind: 'ours',
      inUse: true,
      update: { tooOld: true, from: '0.27.0' },
    });
    expect(cliInstallShown(old, view({ installed: ours, installs: '0.167.0' }))).toEqual({
      kind: 'ours',
      inUse: true,
      update: { tooOld: true, to: '0.167.0', from: '0.27.0' },
    });
    // Ours, but another program is in use (that one is too old): not ours to update.
    expect(cliInstallShown(old, view({ installed: { ...ours, inUse: false } }))).toEqual({ kind: 'ours', inUse: false });
  });

  it('says how an update of its own copy ended when that copy stayed', () => {
    const updated = (state: 'failed' | 'cancelled' | 'success') => ({ ...job(state), update: true, error: 'npm failed' });
    const installed = status({ installed: true, version: '0.150.0', checkedAt: 300 });
    const v = (state: 'failed' | 'cancelled' | 'success') => view({ installed: ours, installs: '0.167.0', job: updated(state) });
    expect(cliInstallShown(installed, v('failed'))).toEqual({
      kind: 'ours',
      inUse: true,
      update: { tooOld: false, to: '0.167.0', from: '0.150.0' },
      failed: updated('failed'),
    });
    expect(cliInstallShown(installed, v('cancelled'))).toMatchObject({ failed: { state: 'cancelled' } });
    expect(cliInstallShown(installed, v('success'))).not.toHaveProperty('failed');
    // A first install's job is not an update's.
    expect(cliInstallShown(installed, view({ installed: ours, job: job('failed') }))).not.toHaveProperty('failed');
  });
});

describe('cliUpdate', () => {
  const ourCodex = (o: Partial<CliInstallView> = {}) => view({ installed: ours, installs: '0.167.0', ...o });
  const found = (version: string | undefined, o: Partial<ProviderStatus> = {}) =>
    status({ installed: true, version, checkedAt: 300, ...o });

  it('offers the version checked for its own copy installed by an earlier Harness Relay, which was checked with an older one', () => {
    expect(cliUpdate(found('0.150.0'), ourCodex())).toEqual({ tooOld: false, to: '0.167.0', from: '0.150.0' });
    expect(cliUpdate(found('0.150.0', { provider: 'claude' }), ourCodex())).toBeDefined();
    // A suffix (`-alpha.1`, Cursor's `-043ef28`) is not compared: this is the version checked.
    expect(cliUpdate(found('0.167.0-alpha.1'), ourCodex())).toBeUndefined();
  });

  it('offers nothing for the version checked or a newer one (a CLI that updated itself), nor where the version an install puts in is not known', () => {
    expect(cliUpdate(found('0.167.0'), ourCodex())).toBeUndefined();
    expect(cliUpdate(found('0.170.1'), ourCodex())).toBeUndefined();
    expect(cliUpdate(found(undefined), ourCodex())).toBeUndefined();
    // Grok, Cursor, Antigravity, Muse Code: their makers' newest (their installers take no version).
    expect(cliUpdate(found('1.0.10', { provider: 'grok' }), ourCodex({ installs: undefined }))).toBeUndefined();
  });

  it("never offers one for the user's own copy, another program in use, one that cannot be installed here, or under way", () => {
    expect(cliUpdate(found('0.150.0'), view({ installs: '0.167.0' }))).toBeUndefined();
    expect(cliUpdate(found('0.150.0'), ourCodex({ installed: { ...ours, inUse: false } }))).toBeUndefined();
    expect(cliUpdate(found('0.150.0'), ourCodex({ blocked: 'npm' }))).toBeUndefined();
    expect(cliUpdate(found('0.150.0'), ourCodex({ job: job('running') }))).toBeUndefined();
    expect(cliUpdate(undefined, ourCodex())).toBeUndefined();
    expect(cliUpdate(found('0.150.0'), undefined)).toBeUndefined();
  });

  it('offers nothing when the copy kept to go back to is that version already: the user went back from it', () => {
    const wentBack = (version: string) => ourCodex({ installed: { ...ours, previous: { version, at: 100 } } });
    expect(cliUpdate(found('0.150.0'), wentBack('0.167.0'))).toBeUndefined();
    expect(cliUpdate(found('0.150.0'), wentBack('0.170.0'))).toBeUndefined();
    // One kept that is older than the version checked now: the update is offered again.
    expect(cliUpdate(found('0.150.0'), wentBack('0.160.0'))).toEqual({ tooOld: false, to: '0.167.0', from: '0.150.0' });
    // Too old to run, whatever is kept.
    expect(cliUpdate(found('0.27.0', { tooOld: '0.133.0' }), wentBack('0.167.0'))).toMatchObject({ tooOld: true });
  });

  it('waits for a status checked since the copy was installed or updated', () => {
    // Checked at 150, installed (or updated) at 200: what it said is of the copy before.
    expect(cliUpdate(found('0.150.0', { checkedAt: 150 }), ourCodex())).toBeUndefined();
    expect(cliUpdate(found('0.150.0', { checkedAt: 200 }), ourCodex())).toBeDefined();
    expect(cliUpdate(status({ tooOld: '0.133.0', version: '0.27.0', checkedAt: 150 }), ourCodex())).toBeUndefined();
  });
});

describe('statusBeforeInstall', () => {
  it('takes a "not installed" checked before the install for one still being checked', () => {
    expect(statusBeforeInstall(status({ checkedAt: 150 }), view({ installed: ours }))).toBe(true);
    // Checked since, and still not found: it is not found.
    expect(statusBeforeInstall(status({ checkedAt: 250 }), view({ installed: ours }))).toBe(false);
    expect(statusBeforeInstall(status({ checkedAt: 150, installed: true }), view({ installed: ours }))).toBe(false);
    // Another program in use: its status is its own.
    expect(statusBeforeInstall(status({ checkedAt: 150 }), view({ installed: { ...ours, inUse: false } }))).toBe(false);
    expect(statusBeforeInstall(status({ checkedAt: 150 }), view())).toBe(false);
    expect(statusBeforeInstall(undefined, view({ installed: ours }))).toBe(false);
  });
});

describe('assistantReadiness', () => {
  it('keeps checking, blocked installations and work in progress distinct from a missing CLI', () => {
    expect(assistantReadiness(undefined, undefined).kind).toBe('checking');
    expect(assistantReadiness(status(), view({ installed: ours })).kind).toBe('checking');
    expect(assistantReadiness(status(), view({ blocked: 'npm' })).kind).toBe('requirements');
    expect(assistantReadiness(status(), view({ job: job('running') })).kind).toBe('installing');
    expect(assistantReadiness(status(), view()).kind).toBe('install');
    expect(assistantReadiness(status({ checkedAt: 300 }), view({ installed: ours })).kind).toBe('executable');
    // Found, but too old to run: it needs an update, not an install.
    expect(assistantReadiness(status({ tooOld: '0.100.0', version: '0.27.0' }), view()).kind).toBe('update');
    expect(assistantReadiness(status({ tooOld: '0.100.0', checkedAt: 300 }), view({ installed: ours })).kind).toBe('update');
  });

  it('finds a confirmed sign-in or key on any account and keeps an unknown sign-in distinct', () => {
    const first = { id: '', label: '', auth: { loggedIn: false }, usingStoredApiKey: false };
    const work = { ...first, id: 'work', label: 'Work', usingStoredApiKey: true };
    const installed = status({ installed: true, auth: first.auth, accounts: [first] });
    expect(assistantReadiness(installed, undefined).kind).toBe('signIn');
    expect(assistantReadiness({ ...installed, accounts: [first, work] }, undefined)).toEqual({ kind: 'ready', account: work });
    expect(assistantReadiness({ ...installed, accounts: [{ ...first, auth: { loggedIn: true } }] }, undefined)).toEqual({ kind: 'ready' });
    expect(assistantReadiness({ ...installed, accounts: [{ ...first, auth: { loggedIn: null } }] }, undefined).kind).toBe('unknown');
  });

  it('sends an installed open agent with no backend to model backends', () => {
    const open = status({ provider: 'pi', installed: true, auth: { loggedIn: false } });
    expect(assistantReadiness(open, undefined).kind).toBe('backend');
    expect(assistantReadiness({ ...open, auth: { loggedIn: true } }, undefined).kind).toBe('ready');
    expect(assistantReadiness({ ...open, installed: false }, undefined).kind).toBe('install');
  });
});

describe('following the installs', () => {
  it('asks again while an install runs, and names each one that ended', () => {
    const before = [view({ job: job('running') }), view({ provider: 'pi', job: job('running') }), view({ provider: 'goose' })];
    expect(anyInstalling(before)).toBe(true);
    expect(anyInstalling([view(), view({ provider: 'pi', job: job('failed') })])).toBe(false);
    const after = [
      view({ job: job('success') }),
      view({ provider: 'pi', job: job('running') }),
      view({ provider: 'goose', job: job('failed') }),
    ];
    // Goose's install was never seen running here (another browser started it, say): not named.
    expect(installsEnded(before, after)).toEqual(['codex']);
    expect(installsEnded(after, after)).toEqual([]);
  });

  it('puts one CLI’s answer in its place', () => {
    const list = [view(), view({ provider: 'pi' })];
    const next = withView(list, view({ provider: 'pi', job: job('running') }));
    expect(next.map((v) => [v.provider, v.job?.state])).toEqual([
      ['codex', undefined],
      ['pi', 'running'],
    ]);
    expect(withView([], view()).map((v) => v.provider)).toEqual(['codex']);
  });

  it('follows the installs under way once Settings is closed, until they end', async () => {
    const waits: number[] = [];
    const wait = async (ms: number) => void waits.push(ms);
    const answers: (CliInstallView[] | Error)[] = [
      [view({ job: job('running') }), view({ provider: 'pi', job: job('running') })],
      new Error('offline'),
      [view({ job: job('success') }), view({ provider: 'pi', job: job('running') })],
      [view({ job: job('success') }), view({ provider: 'pi', job: job('cancelled') })],
    ];
    const load = async () => {
      const next = answers.shift()!;
      if (next instanceof Error) throw next;
      return next;
    };
    const ended: string[] = [];
    await followInstalls([view({ job: job('running') }), view({ provider: 'pi', job: job('running') })], load, (p) => ended.push(p), wait);
    expect(ended).toEqual(['codex', 'pi']);
    expect(answers).toEqual([]);
    expect(waits).toEqual([FOLLOW_MS, FOLLOW_MS, FOLLOW_MS, FOLLOW_MS]);

    // Nothing under way: nothing asked.
    let asked = 0;
    await followInstalls(
      [view()],
      async () => (asked++, []),
      () => {},
      wait,
    );
    expect(asked).toBe(0);
    // Never for longer than an install may take.
    await followInstalls(
      [view({ job: job('running') })],
      async () => (asked++, [view({ job: job('running') })]),
      () => {},
      async () => {},
    );
    expect(asked).toBe(FOLLOW_TRIES);
    expect(FOLLOW_MS * FOLLOW_TRIES).toBeGreaterThan(22 * 60_000);
  });

  it('shows the last lines of the installer’s output while it runs', () => {
    const log = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n') + '\n\n';
    expect(logTail(log, 3)).toBe('line 18\nline 19\nline 20');
    expect(logTail('')).toBe('');
  });
});

describe('cliBack', () => {
  const kept = (o: Partial<NonNullable<CliInstallView['installed']>> = {}, v: Partial<CliInstallView> = {}) =>
    view({ installed: { ...ours, previous: { version: '0.160.0', at: 100 }, ...o }, ...v });

  it('offers to switch to the copy an update replaced, kept beside its own', () => {
    expect(cliBack(kept())).toEqual({ version: '0.160.0' });
    // A copy kept whose install recorded no version: offered all the same.
    expect(cliBack(kept({ previous: { at: 100 } }))).toEqual({});
    expect(cliInstallShown(status({ installed: true, version: '0.167.0', checkedAt: 300 }), kept())).toEqual({
      kind: 'ours',
      inUse: true,
      back: { version: '0.160.0' },
    });
  });

  it('offers none without a copy kept, for another program in use, under way, or for one too old to run', () => {
    expect(cliBack(view({ installed: ours }))).toBeUndefined();
    expect(cliBack(kept({ inUse: false }))).toBeUndefined();
    expect(cliBack(kept({}, { job: job('running') }))).toBeUndefined();
    // Codex needs 0.133.0 at least: a copy kept from before that is not one to go back to.
    expect(cliBack(kept({ previous: { version: '0.120.0', at: 100 } }))).toBeUndefined();
    expect(cliBack(undefined)).toBeUndefined();
  });
});
