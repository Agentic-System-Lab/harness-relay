// Runs before each test file (`setupFiles` in vitest.config.ts).
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, vi } from 'vitest';
import { pathWithoutClis } from './pathWithoutClis';
import { slow, stuck } from './timeouts';

// The developer's own Harness Relay variables, such as a team limit or a voice folder set in a shell
// profile for the desktop app, must not change what the tests see (`src/server/config.ts` reads them
// as it loads, and the test file's modules load after this). A test that needs one sets it itself.
for (const k of Object.keys(process.env)) if (k.startsWith('RELAY_')) delete process.env[k];

// No agent CLI of this machine's: the tests find none, as on CI, where none is installed (a test that runs
// one gives it a stand-in). The PATH's folders that hold one are copies without it (test/pathWithoutClis.ts):
// otherwise a run of a CLI the machine has starts the real one, which waits on its model, or uses it.
// Links ask for Developer Mode on Windows: there the tests see what is installed.
if (process.platform !== 'win32' && process.env.PATH) process.env.PATH = pathWithoutClis(process.env.PATH);

// The lead agent does not name new conversations unless a test turns it on (`SettingsStore.setChatTitles`):
// a lead run for every first message would change what most tests' fake runners are asked. Long-term memory
// and suggestions to explore, on by default too, are off as well unless a test turns them on
// (`updateSettings({ enabled: true })`): one changes every briefing, the other may start a lead run after a turn.
// Background jobs, on by default, are off unless a test turns them on (`setJobs(true)`): they give every member
// of a chat that may edit files Harness Relay's tools and a line in each turn prompt.
process.env.RELAY_CHAT_TITLES = 'off';
process.env.RELAY_LONG_TERM_MEMORY = 'off';
process.env.RELAY_SUGGESTIONS = 'off';
process.env.RELAY_BACKGROUND_JOBS = 'off';
process.env.RELAY_WORKSPACE_INDEX = 'off';
process.env.RELAY_COST_PROXY = 'off';
// Cross-thread wake coalescing defaults to 3 s in production (RFC-002); tests expect immediate wakes unless
// they explicitly configure `taskWakeBatchSeconds` (`test/task-wake-rfc002.test.ts`).
process.env.RELAY_TASK_WAKE_BATCH_SECONDS = '0';

/*
 * Windows' temporary folder may be named by its short 8.3 name (`C:\Users\RUNNER~1\…` for a user
 * name longer than eight letters, as on GitHub's runners), which `realpathSync` keeps and git and the
 * system's own real path spell out. The tests' folders are named as the folder dialog, or a typed
 * path, would name them: spelled out (`os.tmpdir()` reads TEMP).
 */
if (process.platform === 'win32') process.env.TEMP = process.env.TMP = realpathSync.native(tmpdir());

// A data folder of the test file's own, not the checkout's `data/` (where the server run from it keeps its
// database, and a test's accounts would leave their folders): a test that needs another sets RELAY_DATA_DIR itself.
const dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'relay-test-data-')));
process.env.RELAY_DATA_DIR = dataDir;
// Plain `rmSync`: no server module loads here, before the test file's (they read the environment as they load).
afterAll(() => {
  try {
    // One retry a second later, for a file still held (Node then waits two seconds more before it gives up: three in
    // all, only when the folder cannot go).
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 1, retryDelay: 1000 });
  } catch (err) {
    // A file git or the antivirus still holds on Windows: the folder is a temporary one, and no test fails for it.
    // Elsewhere a folder that cannot go is a test's own leftover (a mode it did not give back), and fails the file.
    const message = `could not remove the test data folder ${dataDir}: ${(err as Error).message}`;
    if (process.platform === 'win32') console.warn(`[setup] ${message}`);
    else throw new Error(`${message} (a test's leftover, such as a folder whose mode it did not give back?)`);
  }
});

/**
 * How long `vi.waitFor` waits when a test does not say: Vitest's own 1 s is too short for what runs
 * git on a busy machine (a run winding down records its changes with several git commands), which
 * all the test files running at once make it. A wait ends as soon as what it waits for is there.
 */
const WAIT_MS = 5_000;

// On a slower system (Windows) every wait is as many times longer as a test (`slow`), and on a CI runner
// one given no time too (`stuck`): a time a test gives may be what it checks.
const waitFor = vi.waitFor.bind(vi);
vi.waitFor = ((callback, options) => {
  const o = typeof options === 'number' ? { timeout: options } : (options ?? {});
  return waitFor(callback, { ...o, timeout: o.timeout === undefined ? stuck(WAIT_MS) : slow(o.timeout) });
}) as typeof vi.waitFor;
