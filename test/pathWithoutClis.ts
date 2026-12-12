/*
 * The tests find no agent CLI of the machine they run on (test/setup.ts), as on CI, where none is
 * installed: a test that runs a CLI gives it a stand-in of its own. Otherwise a run of a CLI the machine
 * has starts the real one: a member's turn meant to fail at once waits on it (an orchestrator test hung on
 * Codex's app-server for its whole time limit), or a real Claude Code turn goes to the model on the
 * user's own account.
 */
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The agent CLIs' programs, by the names Harness Relay starts them by (`DEFAULT_BIN` in src/server/settings.ts). */
export const AGENT_PROGRAMS: readonly string[] = [
  'claude',
  'codex',
  'grok',
  'cursor-agent',
  'agy',
  'copilot',
  'muse',
  'opencode',
  'goose',
  'cline',
  'openhands',
  'pi',
];

/**
 * Where the folders' copies are kept: this checkout's own, which only its owner writes (never a shared
 * /tmp, where another user could make a copy first, with programs of theirs in it) and no cleaner of
 * temporary files empties.
 */
const CACHE = fileURLToPath(new URL('../node_modules/.cache/relay-test-path', import.meta.url));

/**
 * `path` (a PATH) with each folder that holds an agent CLI's program in place of a folder of links to
 * everything else that folder holds: its other programs (git, node, Homebrew's) are found and run from
 * there, and the CLIs are not, as on a machine without them. A program that tells its own place from
 * where its file is (Homebrew's `brew --prefix`) sees the copy's folder. A folder's copy is made once in
 * `cache` for what it holds, and kept for the next test file and the next run, while it still holds
 * those links. Links ask for Developer Mode on Windows: macOS and Linux only.
 */
export function pathWithoutClis(path: string, cache = CACHE): string {
  const done = new Map<string, string>();
  return path
    .split(delimiter)
    .map((dir) => done.get(dir) ?? done.set(dir, withoutClis(dir, cache)).get(dir)!)
    .join(delimiter);
}

/** Whether `name` is an agent CLI's program, in any letter case (macOS's disks ignore it). */
const isAgentProgram = (name: string) => AGENT_PROGRAMS.includes(name.toLowerCase());

function withoutClis(dir: string, cache: string): string {
  if (!isAbsolute(dir)) return dir; // empty (the current folder) or relative: as it is
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return dir; // not there, or not a folder
  }
  const others = names.filter((name) => !isAgentProgram(name)).sort();
  if (others.length === names.length) return dir;
  const key = createHash('sha256')
    .update(`${dir}\0${names.sort().join('\0')}`)
    .digest('hex')
    .slice(0, 16);
  const copy = join(cache, key);
  if (holds(copy, others)) return copy;
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  // Made under another name, then renamed in one step: test files start side by side, and one may be
  // making the same copy.
  const making = mkdtempSync(`${copy}-`);
  try {
    for (const name of others) symlinkSync(join(dir, name), join(making, name));
    // One that lost some of its links (or is not a folder): made again.
    if (!holds(copy, others)) rmSync(copy, { recursive: true, force: true });
    renameSync(making, copy);
  } catch (err) {
    rmSync(making, { recursive: true, force: true });
    // Another test file put the same copy there first.
    if (!holds(copy, others)) throw err;
  }
  return copy;
}

/** Whether `copy` is a folder that holds exactly these links. */
function holds(copy: string, names: readonly string[]): boolean {
  try {
    if (!lstatSync(copy).isDirectory()) return false;
    const there = readdirSync(copy).sort();
    return there.length === names.length && there.every((name, i) => name === names[i]);
  } catch {
    return false;
  }
}
