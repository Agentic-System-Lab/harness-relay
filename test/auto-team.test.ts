import { describe, expect, it } from 'vitest';
import { permissionLevel } from '../src/shared/types';
import { autoTeam, startingLevel, startingPermission } from '../src/web/autoTeam';

describe("New chat's and New automation's team", () => {
  it('starts with Approve for me: Edit, the lead agent reviewing each request before the user is asked', () => {
    const { settings } = autoTeam(['/work/project'], false);
    expect(settings).toMatchObject({ permission: 'edit', approvals: 'auto', autoTeam: true, cwd: '/work/project' });
    expect(permissionLevel(settings)).toBe('auto');
  });

  it('starts read-only where edit mode is refused in its folders (the home folder, say), with no approvals of Edit', () => {
    const { settings } = autoTeam(['/home/someone'], false, undefined, true);
    expect(settings.permission).toBe('read-only');
    expect(settings).not.toHaveProperty('approvals');
    expect(permissionLevel(settings)).toBe('read-only');
  });

  it("asks Common apps' answers for the permission it starts with, before either page opens", () => {
    expect(startingLevel()).toBe('auto');
    expect(startingPermission()).toBe('edit');
    expect(startingLevel(true)).toBe('read-only');
    expect(startingPermission(true)).toBe('read-only');
    expect(startingPermission()).toBe(autoTeam(['/work'], false).settings.permission);
    expect(startingPermission(true)).toBe(autoTeam(['/home/someone'], false, undefined, true).settings.permission);
  });

  it('keeps the rest as it was: every default folder, the last confirmation choice, lead review off', () => {
    const { agents, settings } = autoTeam(['/work/a', '/work/b'], true);
    expect(agents).toEqual([]);
    expect(settings).toMatchObject({ cwd: '/work/a', extraCwds: ['/work/b'], autoConfirm: true, mode: 'roundtable', rounds: 1 });
    expect(settings).not.toHaveProperty('review');
  });
});
