import { describe, expect, it, vi } from 'vitest';
import { AppDependencies } from '../src/server/appDependencies';
import type { InstallJob } from '../src/server/cliInstall';

describe('common app prerequisites', () => {
  it('never installs on inspection, deduplicates clicks and verifies the result before offering sign-in', async () => {
    let ready = false;
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const install = vi.fn(async () => {
      await done;
      ready = true;
    });
    const github = { available: () => ready, plan: () => ({ install }) };
    const deps = new AppDependencies({
      github,
      browser: { available: () => false, plan: () => ({ command: 'install chromium' }) },
      cua: { available: () => false, plan: () => ({}) },
    });
    expect(deps.view('github')).toMatchObject({ available: false, canInstall: true });
    expect(deps.view('browser')).toMatchObject({ available: false, canInstall: false, command: 'install chromium' });
    expect(() => deps.install('browser')).toThrow();
    expect(install).not.toHaveBeenCalled();
    expect(deps.install('github').job?.state).toBe('running');
    expect(deps.install('github').job?.state).toBe('running');
    expect(deps.running()).toBe(1);
    finish();
    await vi.waitFor(() => expect(deps.view('github')).toMatchObject({ available: true, job: { state: 'success' } }));
    expect(deps.install('github').available).toBe(true);
    expect(install).toHaveBeenCalledTimes(1);
  });

  it('runs what follows an install only once it succeeded (Cua: its desktop image), never after a failure', async () => {
    let ready = false;
    let attempt = 0;
    const cua = {
      available: () => ready,
      plan: () => ({
        install: async () => {
          if (++attempt >= 2) ready = true;
        },
      }),
    };
    const off = { available: () => false, plan: () => ({}) };
    const deps = new AppDependencies({ github: off, browser: off, cua });
    const next = vi.fn();
    deps.onInstalled('cua', next);
    deps.install('cua');
    await vi.waitFor(() => expect(deps.view('cua').job?.state).toBe('failed'));
    expect(next).not.toHaveBeenCalled();
    deps.install('cua');
    await vi.waitFor(() => expect(deps.view('cua').available).toBe(true));
    expect(next).toHaveBeenCalledTimes(1);
    // Its own failure leaves the install as it is.
    ready = false;
    deps.onInstalled('cua', () => {
      throw new Error('Cua is being removed');
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    deps.install('cua');
    await vi.waitFor(() => expect(deps.view('cua').job?.state).toBe('success'));
    expect(next).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it('updates an outdated copy of its own: its guard refuses, then holds the program from before the install until after it', async () => {
    let installed = 'old';
    let fails = false;
    const order: string[] = [];
    let refuse: string | undefined = 'Cua is being removed';
    const cua = {
      available: () => true,
      outdated: () => installed === 'old',
      plan: () => ({
        install: async () => {
          order.push('install');
          if (fails) throw new Error('download failed');
          installed = 'new';
        },
      }),
    };
    const off = { available: () => false, plan: () => ({}) };
    const deps = new AppDependencies({ github: off, browser: off, cua });
    deps.guard('cua', {
      refuse: () => refuse,
      begin: async () => {
        order.push('begin');
      },
      end: (succeeded) => order.push(succeeded ? 'end' : 'end-failed'),
    });
    deps.onInstalled('cua', () => order.push('next'));
    // Usable, but older than the version installed now: offered as an update.
    expect(deps.view('cua')).toMatchObject({ available: true, outdated: true, canInstall: true });
    expect(() => deps.install('cua')).toThrow('Cua is being removed');
    expect(order).toEqual([]);
    refuse = undefined;
    deps.install('cua');
    // Held from the start: nothing may start the program before the guard's `begin` waited.
    expect(order).toEqual(['begin']);
    expect(deps.view('cua').job?.state).toBe('running');
    await vi.waitFor(() => expect(deps.view('cua').job?.state).toBe('success'));
    // Let go before what follows (the desktop image's download, which the guard would refuse).
    expect(order).toEqual(['begin', 'install', 'end', 'next']);
    expect(deps.view('cua')).toMatchObject({ available: true, canInstall: false });
    expect(deps.view('cua').outdated).toBeUndefined();
    deps.install('cua');
    expect(order).toHaveLength(4);
    // A failed update lets the program go too, still outdated (the copy there stays): offered again.
    installed = 'old';
    fails = true;
    order.length = 0;
    deps.install('cua');
    await vi.waitFor(() => expect(deps.view('cua').job?.state).toBe('failed'));
    expect(order).toEqual(['begin', 'install', 'end-failed']);
    expect(deps.view('cua')).toMatchObject({ available: true, outdated: true, canInstall: true });
    // An install that leaves it outdated did not update it.
    fails = false;
    order.length = 0;
    cua.plan = () => ({ install: async () => undefined });
    deps.install('cua');
    await vi.waitFor(() => expect(deps.view('cua').job?.state).toBe('failed'));
    expect(order).toEqual(['begin', 'end-failed']);
    // A first install (no copy of its own there) is not an update: no guard, nothing refused.
    installed = 'none';
    refuse = 'Cua is being removed';
    order.length = 0;
    let present = false;
    cua.available = () => present;
    cua.plan = () => ({
      install: async () => {
        present = true;
      },
    });
    deps.install('cua');
    await vi.waitFor(() => expect(deps.view('cua').job?.state).toBe('success'));
    expect(order).toEqual(['next']);
  });

  it('retries failed installations and cancels in-flight work at shutdown', async () => {
    let attempt = 0;
    const dep = {
      available: () => false,
      plan: () => ({
        install: async (job: InstallJob) => {
          if (++attempt === 1) return;
          await new Promise<void>((resolve) => job.abort.signal.addEventListener('abort', () => resolve(), { once: true }));
        },
      }),
    };
    const deps = new AppDependencies({ github: dep, browser: dep, cua: dep });
    deps.install('browser');
    await vi.waitFor(() => expect(deps.view('browser').job?.state).toBe('failed'));
    expect(deps.view('browser').canInstall).toBe(true);
    expect(deps.install('browser').job?.state).toBe('running');
    await deps.shutdown();
    expect(deps.view('browser').job?.state).toBe('cancelled');
    expect(deps.running()).toBe(0);
    expect(() => deps.install('github')).toThrow();
  });
});

it('reserves one host Docker install for simultaneous requests and checks engine readiness independently', async () => {
  let present = false;
  let ready = false;
  let finish!: () => void;
  const install = vi.fn(async () => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    present = true;
  });
  const dep = { available: () => present, plan: () => ({ install }) };
  const docker = {
    ...dep,
    probe: vi.fn(async () => ({ state: ready ? ('ready' as const) : present ? ('unavailable' as const) : ('missing' as const) })),
  };
  const deps = new AppDependencies({ github: dep, browser: dep, cua: dep }, docker);
  expect(await deps.dockerView()).toMatchObject({ state: 'missing', canInstall: true, available: false });
  expect(install).not.toHaveBeenCalled();
  const clicks = await Promise.all([deps.installDocker(), deps.installDocker()]);
  for (const click of clicks) expect(click).toMatchObject({ canInstall: false, job: { state: 'running' } });
  expect(deps.running()).toBe(1);
  finish();
  await vi.waitFor(async () =>
    expect(await deps.dockerView()).toMatchObject({
      state: 'unavailable',
      available: false,
      canInstall: false,
      job: { state: 'success' },
    }),
  );
  await deps.installDocker();
  ready = true;
  expect(await deps.installDocker()).toMatchObject({ state: 'ready', available: true, canInstall: false });
  expect(install).toHaveBeenCalledOnce();
  await deps.shutdown();
  await expect(deps.installDocker()).rejects.toThrow();
});
