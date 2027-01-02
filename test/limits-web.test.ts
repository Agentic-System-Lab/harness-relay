import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_LIMITS, type ServerLimits } from '../src/shared/types';
import { limitsStore } from '../src/web/limits';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("the server's limits in the UI", () => {
  it('gives the defaults until the server answers, then its limits, telling listeners only of a change', async () => {
    const answers: Array<ServerLimits | Error> = [
      { ...DEFAULT_LIMITS, maxAccounts: 3, maxTeamAgents: 12, turnTimeoutMinutes: 90 },
      { ...DEFAULT_LIMITS, maxAccounts: 3, maxTeamAgents: 12, turnTimeoutMinutes: 90 },
      new Error('signed out'),
      { ...DEFAULT_LIMITS, maxAccounts: 3, maxTeamAgents: 16, turnTimeoutMinutes: 90 },
      // Only a background job's limit changed (`RELAY_JOB_MAX_HOURS`): that is a change too.
      { ...DEFAULT_LIMITS, maxAccounts: 3, maxTeamAgents: 16, turnTimeoutMinutes: 90, jobMaxHours: 72 },
    ];
    const load = vi.fn(async () => {
      const next = answers.shift()!;
      if (next instanceof Error) throw next;
      return next;
    });
    const store = limitsStore(load);
    expect(store.get()).toEqual(DEFAULT_LIMITS);
    expect(load).not.toHaveBeenCalled(); // asked only once something listens

    const heard = vi.fn();
    const off = store.subscribe(heard);
    await settle();
    expect(store.get()).toEqual({ ...DEFAULT_LIMITS, maxAccounts: 3, maxTeamAgents: 12, turnTimeoutMinutes: 90 });
    expect(heard).toHaveBeenCalledTimes(1);

    // The same again: nothing to hear, and the same object (useSyncExternalStore's snapshot).
    const snapshot = store.get();
    store.refresh();
    await settle();
    expect(store.get()).toBe(snapshot);
    expect(heard).toHaveBeenCalledTimes(1);

    // A failure keeps what it had; the next ask tries again and finds the server restarted with more.
    store.refresh();
    await settle();
    expect(store.get()).toBe(snapshot);
    store.refresh();
    await settle();
    expect(store.get().maxTeamAgents).toBe(16);
    expect(heard).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenCalledTimes(4);
    store.refresh();
    await settle();
    expect(store.get().jobMaxHours).toBe(72);
    expect(heard).toHaveBeenCalledTimes(3);
    off();
  });

  it('asks again on a page event only while a component listens (none does on the sign-in page)', async () => {
    const load = vi.fn(async () => ({ ...DEFAULT_LIMITS, maxAccounts: 5 }));
    const store = limitsStore(load);
    store.refreshIfListened();
    expect(load).not.toHaveBeenCalled();
    const off = store.subscribe(() => {});
    await settle();
    store.refreshIfListened();
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    off();
    store.refreshIfListened();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('asks again for each new listener, but once at a time', async () => {
    let answer!: (l: ServerLimits) => void;
    const load = vi.fn(() => new Promise<ServerLimits>((r) => (answer = r)));
    const store = limitsStore(load);
    const offA = store.subscribe(() => {});
    const offB = store.subscribe(() => {});
    store.refresh();
    expect(load).toHaveBeenCalledTimes(1);
    answer({ ...DEFAULT_LIMITS, maxAccounts: 4 });
    await settle();
    expect(store.get().maxAccounts).toBe(4);
    // A component opened later (after a restart, say) asks again.
    const offC = store.subscribe(() => {});
    expect(load).toHaveBeenCalledTimes(2);
    for (const off of [offA, offB, offC]) off();
  });

  it("gives a schedule's hint the turn timeout in whole days, else hours, else minutes", () => {
    const wait = (m: number) => en.schedule.approvalsHint.ask(m).match(/up to (.+) per turn/)?.[1];
    expect([10080, DEFAULT_LIMITS.turnTimeoutMinutes, 120, 60, 90, 1].map(wait)).toEqual([
      '7 days',
      '1 day',
      '2 hours',
      '1 hour',
      '90 minutes',
      '1 minute',
    ]);
    const zh = (m: number) => zhTW.schedule.approvalsHint.ask(m).match(/每一回合最多 (.+)）/)?.[1];
    expect([10080, DEFAULT_LIMITS.turnTimeoutMinutes, 120, 90].map(zh)).toEqual(['7 天', '1 天', '2 小時', '90 分鐘']);
  });

  it("gives the tool library's background jobs the limits the server's environment sets, in both languages", () => {
    const of = (l: ServerLimits) => ({ perChat: l.jobsPerChat, running: l.jobsRunning, hours: l.jobMaxHours, wakes: l.jobWakesInARow });
    expect(en.tools.jobs.costs(of(DEFAULT_LIMITS)).join('\n')).toContain(
      'at most 2 at once per chat and 4 on this computer; each runs 24 hours at most',
    );
    expect(en.tools.jobs.costs(of(DEFAULT_LIMITS)).join('\n')).toContain('after 10 in a row without a message from you');
    const set = { ...DEFAULT_LIMITS, jobsPerChat: 1, jobsRunning: 8, jobMaxHours: 1, jobWakesInARow: 3 };
    const english = en.tools.jobs.costs(of(set)).join('\n');
    expect(english).toContain('at most 1 at once per chat and 8 on this computer; each runs 1 hour at most');
    expect(english).toContain('after 3 in a row without a message from you');
    const chinese = zhTW.tools.jobs.costs(of(set)).join('\n');
    expect(chinese).toContain('每個對話最多同時 1 個，整台電腦最多 8 個；每個最多跑 1 小時');
    expect(chinese).toContain('連續 3 次沒有你的訊息就不再叫醒');
  });

  it('merges reset responses without clobbering fields edited while the reset was in flight', async () => {
    const { limitsDraftFrom, mergeLimitsAfterReset } = await import('../src/web/runtimeLimits');
    const updated = {
      effective: { ...DEFAULT_LIMITS, maxTeamAgents: 6, checkAutoFixes: 3 },
      saved: {},
      env: {},
      sources: Object.fromEntries(Object.keys(DEFAULT_LIMITS).map((k) => [k, 'default' as const])) as Record<
        keyof ServerLimits,
        'default' | 'env' | 'saved'
      >,
    };
    const draftDuringReset = {
      ...limitsDraftFrom(updated),
      maxTeamAgents: '9', // edited AFTER reset started (seq 5 > 3)
      checkAutoFixes: '7', // edited BEFORE reset started (seq 2 <= 3)
    };
    const keySeq = { maxTeamAgents: 5, checkAutoFixes: 2 };

    // resetAll resets checkAutoFixes (seq 2 <= 3) back to server value 3, while keeping maxTeamAgents = '9' (seq 5 > 3).
    const afterResetAll = mergeLimitsAfterReset(updated, draftDuringReset, keySeq, 3);
    expect(afterResetAll.maxTeamAgents).toBe('9');
    expect(afterResetAll.checkAutoFixes).toBe('3');

    // resetOne('maxTeamAgents') does NOT clobber maxTeamAgents when it was edited mid-reset (seq 5 > 3).
    const afterResetOneEdited = mergeLimitsAfterReset(updated, draftDuringReset, keySeq, 3, 'maxTeamAgents');
    expect(afterResetOneEdited.maxTeamAgents).toBe('9');
    expect(afterResetOneEdited.checkAutoFixes).toBe('7');

    // resetOne('checkAutoFixes') resets checkAutoFixes (seq 2 <= 3) and leaves maxTeamAgents untouched.
    const afterResetOneUnedited = mergeLimitsAfterReset(updated, draftDuringReset, keySeq, 3, 'checkAutoFixes');
    expect(afterResetOneUnedited.checkAutoFixes).toBe('3');
    expect(afterResetOneUnedited.maxTeamAgents).toBe('9');
  });
});
