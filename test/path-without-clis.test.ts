import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { findOnPath } from '../src/server/executable';
import { DEFAULT_BIN } from '../src/server/settings';
import { AGENT_PROGRAMS, pathWithoutClis } from './pathWithoutClis';

/*
 * The tests find no agent CLI of the machine they run on (test/pathWithoutClis.ts, test/setup.ts): an
 * orchestrator test once hung on the developer's own Codex, which a member's turn started.
 */

const posixIt = process.platform === 'win32' ? it.skip : it;

describe('a PATH without the agent CLIs', () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-path-without-clis-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('leaves out every CLI Harness Relay starts by name', () => {
    expect([...AGENT_PROGRAMS].sort()).toEqual(Object.values(DEFAULT_BIN).sort());
  });

  posixIt('keeps every other program of a folder that holds one, and the folders that hold none as they are', () => {
    const program = (dir: string, name: string) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, name), '#!/bin/sh\nexit 0\n');
      chmodSync(join(dir, name), 0o755);
    };
    const mixed = join(root, 'mixed');
    program(mixed, 'codex');
    program(mixed, 'Claude'); // in any letter case: macOS's disks find it as `claude`
    program(mixed, 'git');
    mkdirSync(join(mixed, 'lib'));
    const plain = join(root, 'plain');
    program(plain, 'node');
    const copies = join(root, 'copies');
    const path = ['', mixed, plain, join(root, 'missing'), 'relative/bin', mixed].join(delimiter);

    const without = pathWithoutClis(path, copies);
    const dirs = without.split(delimiter);
    expect(dirs).toEqual(['', expect.stringContaining(copies), plain, join(root, 'missing'), 'relative/bin', dirs[1]]);
    expect(dirs[1]).not.toBe(mixed);
    expect(readdirSync(dirs[1]!).sort()).toEqual(['git', 'lib']);
    const env = { PATH: without };
    expect(findOnPath('codex', env, process.platform, [], undefined, [])).toBeUndefined();
    expect(findOnPath('claude', env, process.platform, [], undefined, [])).toBeUndefined();
    expect(findOnPath('git', env, process.platform, [], undefined, [])).toBe(join(dirs[1]!, 'git'));
    expect(findOnPath('node', env, process.platform, [], undefined, [])).toBe(join(plain, 'node'));
    // Made once for what the folder holds: the next test file takes the same copy, and a folder that
    // changed gets a copy of its own.
    expect(pathWithoutClis(path, copies)).toBe(without);
    expect(readdirSync(copies)).toHaveLength(1);
    // A copy that lost some of its links (a cleaner of old files, say) is made again.
    rmSync(join(dirs[1]!, 'git'));
    expect(pathWithoutClis(path, copies)).toBe(without);
    expect(readdirSync(dirs[1]!).sort()).toEqual(['git', 'lib']);
    expect(readdirSync(copies)).toHaveLength(1);
    program(mixed, 'npm');
    const changed = pathWithoutClis(path, copies).split(delimiter)[1]!;
    expect(changed).not.toBe(dirs[1]);
    expect(readdirSync(changed).sort()).toEqual(['git', 'lib', 'npm']);
  });

  posixIt('is the PATH the tests run with: none of the CLIs is found', () => {
    for (const name of AGENT_PROGRAMS) expect(findOnPath(name, process.env, process.platform, [], undefined, []), name).toBeUndefined();
  });
});
