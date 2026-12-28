/**
 * Pinned Chrome for Testing builds for Linux (`x64` and `arm64`), as Playwright publishes them for
 * the Chromium version this checkout's Playwright runs the end-to-end tests on (`test/docker.test.ts`
 * checks `BROWSER` against `playwright-core/browsers.json`).
 *
 * Shared by:
 * - the Docker image's browser install (`scripts/docker/browser.ts`)
 * - Harness Relay's rootless Linux browser install (`src/server/browser/install.ts`), used in WSL2
 *   and on Linux hosts where the system package manager cannot install a working Chromium.
 *
 * A new Playwright comes with a new Chromium: `node --import tsx scripts/docker/browser.ts --pin`
 * prints `BROWSER` for the version the installed Playwright runs, its digests and sizes included, to
 * paste below.
 */

export type BrowserArch = 'x64' | 'arm64';

export interface BrowserBuild {
  url: string;
  sha256: string;
  /** The archive's size in bytes. */
  size: number;
}

/** Chrome for Testing for Linux, as Playwright 1.65 runs it. */
export const BROWSER: { version: string; builds: Record<BrowserArch, BrowserBuild> } = {
  version: '158.0.8127.18',
  builds: {
    x64: {
      url: 'https://cdn.playwright.dev/builds/cft/158.0.8127.18/linux64/chrome-linux64.zip',
      sha256: 'c6cb06e1574ac2f6c5c38e31551157fbcaa67e6366c89974084553c5a5772592',
      size: 207460506,
    },
    arm64: {
      url: 'https://cdn.playwright.dev/builds/cft/158.0.8127.18/linux-arm64/chrome-linux-arm64.zip',
      sha256: 'bca07f65a24f7cab8758c18f41b8561a40a2a1e98aa01f01e471399179bb6c61',
      size: 205182092,
    },
  },
};

/** Where Playwright publishes Chrome for Testing for Linux, for a version (its registry's `cftUrl()`). */
export function browserUrls(version: string): Record<BrowserArch, string> {
  const base = `https://cdn.playwright.dev/builds/cft/${encodeURIComponent(version)}`;
  return { x64: `${base}/linux64/chrome-linux64.zip`, arm64: `${base}/linux-arm64/chrome-linux-arm64.zip` };
}

/** The processor for which a pinned Linux Chromium build exists; undefined for any other. */
export function browserArch(arch: string = process.arch): BrowserArch | undefined {
  return arch === 'x64' || arch === 'arm64' ? arch : undefined;
}
