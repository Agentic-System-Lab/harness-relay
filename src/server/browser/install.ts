import { existsSync, readFileSync, statSync } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { linuxBrowserInstallMode, portableMayPublish } from '../../shared/installLifecycle';
import { InstallError, type CliInstallHost, type InstallJob } from '../cliInstall';
import { isProgram, sha256Of } from '../executable';
import { wingetInstall } from '../gitInstall';
import { t } from '../i18n';
import { installMacApp, publishMacApp } from '../macAppInstall';
import { portableInstallEnv, publishPortableDirectory, systemArchiveTool } from '../portableInstall';
import { runProcess, runShellScript } from '../process';
import { managedBrowserFolder } from '../protect';
import { linuxPackageCommand, type LinuxPackages } from '../sandboxSetup';
import { BROWSER, browserArch, type BrowserBuild } from './release';

const CHROME_DMG = 'https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg';
const GOOGLE_SIGNATURE =
  '=anchor apple generic and identifier "com.google.Chrome" and certificate leaf[subject.OU] = "EQHXZ8M8AV"' +
  ' and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists';

/**
 * Runtime shared libraries required by Chrome for Testing / Chromium on Linux (matching Playwright's
 * Ubuntu 24.04 Chromium dependency set and `desktop/src/wsl.ts`'s `WSL_BROWSER_PACKAGES`).
 */
export const CHROMIUM_LINUX_LIBS: readonly string[] = [
  'libasound.so.2',
  'libatk-1.0.so.0',
  'libatk-bridge-2.0.so.0',
  'libatspi.so.0',
  'libcairo.so.2',
  'libcups.so.2',
  'libdbus-1.so.3',
  'libdrm.so.2',
  'libgbm.so.1',
  'libglib-2.0.so.0',
  'libnspr4.so',
  'libnss3.so',
  'libpango-1.0.so.0',
  'libX11.so.6',
  'libxcb.so.1',
  'libXcomposite.so.1',
  'libXdamage.so.1',
  'libXext.so.6',
  'libXfixes.so.3',
  'libxkbcommon.so.0',
  'libXrandr.so.2',
];

function linuxLibDirs(arch: string): string[] {
  const triplet = arch === 'arm64' ? 'aarch64-linux-gnu' : 'x86_64-linux-gnu';
  return [`/usr/lib/${triplet}`, `/lib/${triplet}`, '/usr/lib64', '/lib64', '/usr/lib', '/lib'];
}

function defaultIsFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Whether every runtime shared library Chromium loads on Linux is present in the system library directories. */
export function hasChromiumLinuxLibs(arch: string = process.arch, isFile: (path: string) => boolean = defaultIsFile): boolean {
  const dirs = linuxLibDirs(arch);
  return CHROMIUM_LINUX_LIBS.every((lib) => dirs.some((dir) => isFile(posix.join(dir, lib))));
}

interface BrowserInstallHost extends Pick<CliInstallHost, 'platform' | 'env' | 'home' | 'run' | 'runScript'> {
  arch: string;
  temp: string;
  hasProgram: typeof isProgram;
  hasAlias?: (file: string) => boolean;
  osRelease: () => string;
  publish: typeof publishMacApp;
  hasSystemd: () => boolean;
  hasChromiumLibs: () => boolean;
  archiveTool: typeof systemArchiveTool;
  managedDir: string;
  portableBuild?: BrowserBuild;
  probePortable?: (exe: string, signal: AbortSignal) => Promise<{ ok: boolean; detail?: string }>;
  sha256?: typeof sha256Of;
}

export function readOsRelease(): string {
  for (const path of ['/etc/os-release', '/usr/lib/os-release']) {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      // The second path is used on distributions without a local override.
    }
  }
  return '';
}

/**
 * Installs Harness Relay's pinned Chrome for Testing build for Linux into `folder` (`browser-runtime`),
 * verifying its SHA-256 digest before unpacking, probing `chrome --version`, and swapping atomically
 * via `publishPortableDirectory()`. Runs without administrator rights (used in WSL2 and on Linux hosts
 * where the system package manager cannot install a working Chromium).
 */
export async function installPortableLinuxBrowser(
  job: InstallJob,
  host: Pick<BrowserInstallHost, 'env' | 'run' | 'archiveTool' | 'managedDir' | 'probePortable' | 'sha256'>,
  build: BrowserBuild,
): Promise<void> {
  const signal = job.abort.signal;
  signal.throwIfAborted();
  const curl = host.archiveTool('curl');
  const unzip = host.archiveTool('unzip');
  if (!curl || !unzip) throw new InstallError(() => t().appInstallManual);
  const env = portableInstallEnv(host.env);
  const folder = host.managedDir;
  job.append(`Chromium ${BROWSER.version}\n`);
  await mkdir(dirname(folder), { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(`${folder}-install-`);
  const archive = join(temp, 'chromium.zip');
  const unpacked = join(temp, 'unpacked');
  const downloaded = () => {
    try {
      job.progress(statSync(archive).size, build.size);
    } catch {
      // Not created yet.
    }
  };
  const watch = setInterval(downloaded, 500);
  watch.unref?.();
  try {
    const dl = await host
      .run({
        bin: curl,
        args: [
          '-q',
          '--fail',
          '--silent',
          '--show-error',
          '--location',
          '--proto',
          '=https',
          '--proto-redir',
          '=https',
          '--retry',
          '2',
          '--max-filesize',
          String(build.size),
          '--output',
          archive,
          '--',
          build.url,
        ],
        cwd: dirname(folder),
        env,
        signal,
        timeoutMs: 20 * 60_000,
        maxCapture: 1024,
      })
      .finally(() => {
        clearInterval(watch);
        downloaded();
      });
    signal.throwIfAborted();
    const downloadOk = dl.code === 0 && !dl.timedOut && !dl.aborted;
    if (!downloadOk && dl.stderr.trim()) job.append(`${dl.stderr.trim()}\n`);
    const digest = downloadOk ? await (host.sha256 ?? sha256Of)(archive) : '';
    signal.throwIfAborted();
    const sha256Ok = downloadOk && digest === build.sha256;
    if (downloadOk && !sha256Ok) job.append(`SHA-256 mismatch: expected ${build.sha256}, got ${digest}\n`);
    if (!sha256Ok) throw new InstallError(() => t().browserArchiveDownload);

    await mkdir(unpacked, { mode: 0o700 });
    const ext = await host.run({
      bin: unzip,
      args: ['-q', archive, '-d', unpacked],
      cwd: dirname(folder),
      env,
      signal,
      timeoutMs: 10 * 60_000,
      maxCapture: 1024,
    });
    signal.throwIfAborted();
    const extractOk = ext.code === 0 && !ext.timedOut && !ext.aborted;
    if (!extractOk) {
      if (ext.stderr.trim()) job.append(`${ext.stderr.trim()}\n`);
      throw new InstallError(() => t().browserArchiveRun);
    }
    const top = await readdir(unpacked);
    if (top.length !== 1) {
      job.append(`Unexpected archive layout: ${top.length} top-level entries\n`);
      throw new InstallError(() => t().browserArchiveRun);
    }
    const staged = join(unpacked, top[0]!);
    const stagedStat = await lstat(staged);
    if (!stagedStat.isDirectory() || stagedStat.isSymbolicLink()) {
      job.append('Unexpected archive layout: top-level entry is not a directory\n');
      throw new InstallError(() => t().browserArchiveRun);
    }
    const exe = join(staged, 'chrome');
    const exeStat = await lstat(exe).catch(() => undefined);
    if (!exeStat || !exeStat.isFile() || exeStat.isSymbolicLink()) {
      job.append('Archive does not contain chrome executable\n');
      throw new InstallError(() => t().browserArchiveRun);
    }
    await chmod(exe, 0o755);
    signal.throwIfAborted();

    const probeResult = host.probePortable
      ? await host.probePortable(exe, signal)
      : await (async () => {
          const r = await host.run({
            bin: exe,
            args: ['--version'],
            cwd: staged,
            env,
            signal,
            timeoutMs: 30_000,
            maxCapture: 1024,
          });
          const out = r.stdout.trim();
          const ok = r.code === 0 && !r.timedOut && !r.aborted && out.endsWith(` ${BROWSER.version}`);
          return { ok, detail: (r.stderr || r.stdout).trim() };
        })();
    signal.throwIfAborted();
    if (!probeResult.ok && probeResult.detail) job.append(`${probeResult.detail}\n`);
    if (!portableMayPublish(true, downloadOk, sha256Ok, extractOk, probeResult.ok, !signal.aborted)) {
      throw new InstallError(() => t().browserArchiveRun);
    }
    // Move staged into temp/runtime so publishPortableDirectory's backup path sits beside temp, not inside unpacked.
    const ready = join(temp, 'runtime');
    await rename(staged, ready);
    await publishPortableDirectory(ready, folder, signal);
  } finally {
    clearInterval(watch);
    await rm(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}

export function browserInstallPlan(
  linux: Pick<LinuxPackages, 'packageManager' | 'adminWay' | 'install'>,
  overrides: Partial<BrowserInstallHost> = {},
): { install?: (job: InstallJob) => Promise<unknown>; command?: string } {
  const arch = overrides.arch ?? process.arch;
  const host: BrowserInstallHost = {
    platform: process.platform,
    arch,
    env: process.env,
    home: homedir(),
    temp: tmpdir(),
    run: runProcess,
    runScript: runShellScript,
    hasProgram: isProgram,
    osRelease: readOsRelease,
    publish: publishMacApp,
    hasSystemd: () => existsSync('/run/systemd/system'),
    hasChromiumLibs: () => hasChromiumLinuxLibs(arch),
    archiveTool: systemArchiveTool,
    managedDir: managedBrowserFolder(),
    ...overrides,
  };
  if (host.platform === 'darwin')
    return {
      install: (job) =>
        installMacApp(host, job, {
          name: 'Google Chrome',
          apps: join(host.home, 'Applications'),
          url: CHROME_DMG,
          signature: GOOGLE_SIGNATURE,
        }),
    };
  if (host.platform === 'win32') {
    const install = wingetInstall('Google.Chrome', host);
    return install ? { install } : {};
  }
  if (host.platform !== 'linux') return {};
  const pm = linux.packageManager();
  const ubuntu = pm === 'apt' && /^ID=(?:ubuntu|"ubuntu"|'ubuntu')\s*$/m.test(host.osRelease());
  const systemd = ubuntu ? host.hasSystemd() : true;
  const hasAdmin = Boolean(pm && (!ubuntu || systemd) && linux.adminWay());
  const build = host.portableBuild ?? (browserArch(host.arch) ? BROWSER.builds[browserArch(host.arch)!] : undefined);
  const hasTools = Boolean(host.archiveTool('curl') && host.archiveTool('unzip'));
  const hasLibs = !hasAdmin && build && hasTools ? host.hasChromiumLibs() : false;
  const mode = linuxBrowserInstallMode(Boolean(pm), hasAdmin, ubuntu, systemd, Boolean(build), hasTools, hasLibs);
  if (mode === 'package') {
    const packages = [ubuntu ? 'chromium-browser' : 'chromium'];
    return { install: (job) => linux.install(job, packages) };
  }
  if (mode === 'portable' && build) {
    return { install: (job) => installPortableLinuxBrowser(job, host, build) };
  }
  if (mode === 'manual_package' && pm) {
    const packages = [ubuntu ? 'chromium-browser' : 'chromium'];
    return { command: linuxPackageCommand(pm, packages) };
  }
  return {};
}
