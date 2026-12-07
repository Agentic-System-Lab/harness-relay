import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices, type PlaywrightWorkerOptions, type Project } from '@playwright/test';

/*
 * End-to-end tests (`npm run test:e2e`): the real server and the built UI in a real browser, with
 * a fake for each of the twelve agent CLIs (`e2e/fake-cli/`), so they run offline, on macOS, Linux
 * and Windows (below full access the open agents' fakes run in Harness Relay's own sandbox, on
 * macOS and Linux). Each test gets a server of its own (`e2e/fixtures.ts`). See the developer
 * guide, "End-to-end tests".
 *
 * E2E_BROWSERS picks the browsers, comma-separated: chromium (the default), firefox and webkit.
 * (A phone's screen and touch are tried in `e2e/specs/mobile.spec.ts`, in each of them.)
 */
const BROWSERS: Record<string, Project['use']> = {
  // Smooth scrolls glide in Chromium as they do on a computer with its animations on: GitHub's Windows
  // runners have them off (SPI_GETCLIENTAREAANIMATION), where Chromium would make each one instant,
  // whatever reduced motion the page is told, and a glide could not be checked there.
  chromium: { ...devices['Desktop Chrome'], launchOptions: { args: ['--enable-smooth-scrolling'] } },
  firefox: { ...devices['Desktop Firefox'] },
  webkit: { ...devices['Desktop Safari'] },
};
const wanted = (process.env.E2E_BROWSERS ?? 'chromium')
  .split(',')
  .map((b) => b.trim())
  .filter(Boolean);
const unknown = wanted.filter((b) => !BROWSERS[b]);
if (unknown.length) throw new Error(`E2E_BROWSERS: unknown ${unknown.join(', ')} (choose from ${Object.keys(BROWSERS).join(', ')})`);

/*
 * On Linux, the browsers draw the UI in the font they take for sans-serif, as on CI's runners, whatever
 * this computer's own fontconfig makes of the other systems' font names in the UI's font list (a container
 * that aliases -apple-system and Segoe UI to Inter, say): `e2e/support/fonts.conf`, the system's
 * configuration without those aliases. The tests that measure where words sit in their line read that
 * font's shapes. A FONTCONFIG_FILE of your own is kept.
 */
const FONTS =
  process.platform === 'linux' && !process.env.FONTCONFIG_FILE && existsSync('/etc/fonts/fonts.conf')
    ? fileURLToPath(new URL('./e2e/support/fonts.conf', import.meta.url))
    : undefined;
/** A browser's launch options with that configuration in its environment (the rest as it is). */
const withFonts = (use: Project['use']): Project['use'] => {
  if (!FONTS) return use;
  const launch = (use as Partial<PlaywrightWorkerOptions> | undefined)?.launchOptions;
  const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
  return { ...use, launchOptions: { ...launch, env: { ...env, FONTCONFIG_FILE: FONTS } } };
};

const ci = Boolean(process.env.CI);
/** Where CI's JSON results go (outside `outputDir`, which each run empties; uploaded with it). */
const E2E_RESULTS = 'test-results/e2e-results.json';

export default defineConfig({
  testDir: './e2e/specs',
  globalSetup: './e2e/global-setup.ts',
  outputDir: './test-results/e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  // Every test starts a server, a browser and agents of its own. On CI, two at a time keep Linux's
  // and macOS's runners busy (a third only made each test slower there), while Windows' tests
  // mostly wait on processes starting: three there took no longer each. Four were only a little
  // faster, and on a slow runner some ran out of time.
  workers: ci ? (process.platform === 'win32' ? 3 : 2) : '50%',
  // On CI, also the results as JSON, whose time scripts/e2e-budget.ts checks after the tests.
  reporter: ci
    ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }], ['github'], ['json', { outputFile: E2E_RESULTS }]]
    : [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    locale: 'en-US',
    timezoneId: 'UTC',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  projects: wanted.map((name) => ({ name, use: withFonts(BROWSERS[name]) })),
});
