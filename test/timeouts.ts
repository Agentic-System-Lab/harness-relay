/**
 * How much longer tests wait on this system. Windows starts processes and runs git several times
 * slower than macOS and Linux (and an antivirus scans each file a test writes): there, every test's
 * time limit and every `vi.waitFor` is this many times longer (`vitest.config.ts`, `test/setup.ts`).
 */
export const SLOWER = process.platform === 'win32' ? 6 : 1;

/** `ms`, as long as it takes on this system. */
export const slow = (ms: number): number => ms * SLOWER;

/**
 * How much longer a CI runner may take, at times, than the same runner does at others. GitHub's runners
 * slow down in bursts: in a release run of 2026-12-12 (Ubuntu), the test files of its first minute and
 * a half took two to five times as long as in CI's run of the same commit on the same image, a test that
 * only reads and writes SQLite over 8 s, and six tests went past their limits; the rest of the run took
 * as long as in CI. A CI runner is one with `CI` set to anything but `0` or `false` (GitHub sets `true`).
 */
const ON_CI = ['', '0', 'false'].includes((process.env.CI ?? '').toLowerCase()) ? 1 : 3;

/**
 * `ms`, as long as a test may take before it is stuck: `slow(ms)`, and on a CI runner at least three
 * times as long. For every time limit Vitest holds a test or a hook to: its own (`vitest.config.ts`), a
 * file's (`test/orchestrator-harness.ts`), a suite's (its `timeout`) and a test's or a hook's own (its
 * last argument, or its `timeout`), but one worked out from the limits of what the test runs, which
 * end a hang already; and for a `vi.waitFor` given no time (`test/setup.ts`). On a CI runner
 * these then catch a run that hangs, and no longer one that only waits too long: a time that tells a
 * right path from a wrong one (a wait that must end before a timer it should not wait for, an elapsed
 * time) is checked inside the test, with `slow(ms)`, or with `stuck()` only for the room it leaves
 * beyond what it checks.
 * The larger of the two factors, not both: Windows' six times is already more than a CI runner's three.
 */
export const stuck = (ms: number): number => ms * Math.max(SLOWER, ON_CI);
