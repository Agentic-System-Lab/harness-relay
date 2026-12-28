/**
 * The browser tools' Chromium in the Docker image (`chromium` in RELAY_PACKAGES, the Dockerfile's last
 * stage; docs/docker.md): Chrome for Testing as Playwright publishes it for Linux, on x64 and arm64, at the
 * version this checkout's Playwright runs the end-to-end tests on (test/docker.test.ts compares `BROWSER`
 * with Playwright's browsers.json), rather than Wolfi's chromium package, which comes months after
 * Chromium's releases. Its archive is checked against the digest kept here, unpacked into the folder
 * given, root's and read-only for every other user, and its program linked where the browser tools look
 * on Linux (/usr/bin/chromium, `src/server/browser/find.ts`), which is on agents' PATH too. With it, as
 * Wolfi's packages, the libraries it loads and the fonts it draws pages with: Liberation, as wide as
 * Arial, Times and Courier, WenQuanYi Zen Hei for Chinese, Japanese and Korean and Noto Color Emoji, as
 * Playwright's own `install-deps` gives it, and DejaVu, which Debian's chromium came with, for the
 * system's own font (`system-ui`) and the scripts Liberation lacks.
 *
 * A new Playwright comes with a new Chromium: `node --import tsx scripts/docker/browser.ts --pin` prints
 * `BROWSER` for the version the installed Playwright runs, its digests and sizes included, to paste
 * into `src/server/browser/release.ts`.
 *
 * Usage, in the image's build (as root, on Wolfi):
 *   node --import tsx scripts/docker/browser.ts <folder> <link>
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BROWSER, browserArch, browserUrls, type BrowserArch, type BrowserBuild } from '../../src/server/browser/release';
import { sha256Of } from '../../src/server/executable';
import { runProcess } from '../../src/server/process';

export { BROWSER, browserArch, browserUrls, type BrowserArch, type BrowserBuild };

/**
 * Wolfi's packages it needs: the libraries its program and its helpers load (`ldd`, each one's owner),
 * fontconfig, and the fonts.
 */
export const BROWSER_PACKAGES: readonly string[] = [
  'alsa-lib',
  'at-spi2-core',
  'cairo',
  'cups-libs',
  'dbus-libs',
  'glib',
  'libatk-1.0',
  'libatk-bridge-2.0',
  'libexpat1',
  'libnspr',
  'libnss',
  'libudev',
  'libx11',
  'libxcb',
  'libxcomposite',
  'libxdamage',
  'libxext',
  'libxfixes',
  'libxkbcommon',
  'libxrandr',
  'mesa-gbm',
  'pango',
  'fontconfig',
  'font-liberation',
  'font-wqy-zenhei',
  'font-noto-emoji',
  'ttf-dejavu',
];

async function run(bin: string, args: string[], timeoutMs: number): Promise<string> {
  const r = await runProcess({ bin, args, env: process.env, timeoutMs });
  if (r.code !== 0 || r.timedOut)
    throw new Error(
      `${bin} ${args.join(' ')}: ${(r.stderr || r.stdout).trim().slice(-600) || (r.timedOut ? 'timed out' : `exit ${r.code}`)}`,
    );
  return r.stdout;
}

/** Chromium into `folder` (its program `folder/chrome`), linked at `link`, with what it needs. */
export async function installBrowser(folder: string, link: string, processor: string = process.arch): Promise<void> {
  const arch = browserArch(processor);
  if (!arch) throw new Error(`No Chromium for this processor (${processor}): x64 and arm64 only.`);
  if (existsSync(link) && !lstatSync(link).isSymbolicLink())
    throw new Error(`${link} is there already, and not a link: another Chromium (Wolfi's chromium package?)`);
  const build = BROWSER.builds[arch];
  await run('apk', ['add', '--no-cache', ...BROWSER_PACKAGES], 15 * 60_000);
  mkdirSync(dirname(folder), { recursive: true });
  // Beside the folder, so that the unpacked folder is moved there on the same file system.
  const scratch = mkdtempSync(`${folder}-install-`);
  try {
    const archive = join(scratch, 'chromium.zip');
    await run(
      'curl',
      ['-q', '--fail', '--silent', '--show-error', '--location', '--proto', '=https', '--proto-redir', '=https', '--retry', '3'].concat([
        '--output',
        archive,
        build.url,
      ]),
      20 * 60_000,
    );
    const digest = await sha256Of(archive);
    if (digest !== build.sha256) throw new Error(`${build.url}: its SHA-256 is ${digest}, not ${build.sha256}`);
    const unpacked = join(scratch, 'unpacked');
    await run('unzip', ['-q', archive, '-d', unpacked], 10 * 60_000);
    // One folder at the top (chrome-linux64, chrome-linux-arm64): it becomes `folder`.
    const top = readdirSync(unpacked);
    if (top.length !== 1) throw new Error(`${build.url}: ${top.length} folders at the top of the archive, not one`);
    rmSync(folder, { recursive: true, force: true });
    renameSync(join(unpacked, top[0]!), folder);
    await run('chown', ['-R', 'root:root', folder], 60_000);
    await run('chmod', ['-R', 'go-w,a+rX', folder], 60_000);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  rmSync(link, { force: true });
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(join(folder, 'chrome'), link);
  const said = (await run(link, ['--version'], 60_000)).trim();
  if (!said.endsWith(` ${BROWSER.version}`)) throw new Error(`${link} --version: ${said}`);
  console.log(`${said}: ${link} → ${join(folder, 'chrome')}`);
}

/** The archive's SHA-256 and size, as it is downloaded. */
async function digestOf(url: string): Promise<{ sha256: string; size: number }> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`${url}: ${res.status}`);
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
    hash.update(chunk);
    size += chunk.length;
  }
  return { sha256: hash.digest('hex'), size };
}

/** `BROWSER` for the Chromium the installed Playwright runs, to paste into `src/server/browser/release.ts`. */
async function pin(): Promise<string> {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const browsers = JSON.parse(readFileSync(join(root, 'node_modules', 'playwright-core', 'browsers.json'), 'utf8')) as {
    browsers: { name: string; browserVersion: string }[];
  };
  const version = browsers.browsers.find((b) => b.name === 'chromium')!.browserVersion;
  const urls = browserUrls(version);
  const builds: Record<string, BrowserBuild> = {};
  for (const arch of ['x64', 'arm64'] as const) builds[arch] = { url: urls[arch], ...(await digestOf(urls[arch])) };
  return `export const BROWSER: { version: string; builds: Record<BrowserArch, BrowserBuild> } = ${JSON.stringify({ version, builds }, null, 2)};`;
}

async function main(argv: string[]): Promise<number> {
  try {
    if (argv.length === 1 && argv[0] === '--pin') {
      console.log(await pin());
      return 0;
    }
    const [folder, link, ...rest] = argv;
    if (!folder || !link || rest.length || ![folder, link].every(isAbsolute)) {
      console.error('Usage: node --import tsx scripts/docker/browser.ts <folder> <link> (absolute paths), or --pin');
      return 2;
    }
    await installBrowser(folder, link);
    return 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
