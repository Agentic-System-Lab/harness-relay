import { existsSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import type { InstallJob } from '../cliInstall';
import { findOnPath, isProgram } from '../executable';
import { t } from '../i18n';
import { installPortableArchive, portableInstallEnv, systemArchiveTool, type ArchiveHost, type PortableBuild } from '../portableInstall';
import { runProcess, runSync } from '../process';
import { cliFolder } from '../protect';
import { CUA_MIN_VERSION, CUA_SIZES, CUA_SUMS, CUA_TARGETS, CUA_VERSION, type CuaTarget } from './release';

/*
 * Cua's command-line tool (`cua`, https://github.com/trycua/cua), which starts the computers the computer
 * tools drive (`session.ts`): installed from Settings → Common apps → Computer on its own, into a folder
 * of Harness Relay's (`clis/cua`), from the maker's release at the version below, its checksum checked;
 * or the one the user installed themselves, when it is new enough. Never updated by itself: a newer Cua
 * comes with a Harness Relay that moved `CUA_VERSION` forward (`release.ts`; the CLI versions workflow opens an
 * issue when Cua releases one, `scripts/cli-check/cua.ts`), and Settings then offers to update its own copy
 * (`cuaOutdated()`).
 */

export { CUA_MIN_VERSION, CUA_VERSION } from './release';

/** The version `cua --version` printed ("cua 0.31.2"). */
export function parseCuaVersion(stdout: string): string | undefined {
  return /^cua (\d+\.\d+\.\d+)/m.exec(stdout)?.[1];
}

/** Whether version `a` is at least `b` (both `x.y.z`). */
export function atLeast(a: string, b: string): boolean {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return true;
}

/** The maker's archive for this system, or undefined where it publishes none. */
export function cuaBuild(platform: NodeJS.Platform = process.platform, arch: string = process.arch): PortableBuild | undefined {
  const systems: Partial<Record<NodeJS.Platform, string>> = { darwin: 'darwin', linux: 'linux', win32: 'windows' };
  const architectures: Record<string, string> = { x64: 'x64', arm64: 'arm64' };
  const system = systems[platform];
  const cpu = architectures[arch];
  if (!system || !cpu) return undefined;
  const target = system + '-' + cpu;
  if (!(CUA_TARGETS as readonly string[]).includes(target)) return undefined;
  const sha256 = CUA_SUMS[target as CuaTarget];
  const file = 'cua-cli-' + CUA_VERSION + '-' + target + (platform === 'win32' ? '.zip' : '.tar.gz');
  // The archive holds `cua` and the helpers it finds beside itself (its microVM monitor, the
  // cua-spacesd it puts into images that have none), at its top.
  return {
    url: 'https://github.com/trycua/cua/releases/download/cua-sdk-v' + CUA_VERSION + '/' + file,
    sha256,
    exe: platform === 'win32' ? 'cua.exe' : 'cua',
    size: CUA_SIZES[target as CuaTarget],
  };
}

/** Where Settings installs it. */
export const cuaFolder = () => join(cliFolder(), 'cua');

/** What `cua --version` said of each program, by path and modification time (asked once each). */
const versions = new Map<string, string | undefined>();

function versionOf(bin: string, probe: (bin: string) => string | undefined): string | undefined {
  let key = bin;
  try {
    key += ':' + statSync(bin).mtimeMs;
  } catch {
    // Asked by its path alone.
  }
  if (!versions.has(key)) versions.set(key, probe(bin));
  return versions.get(key);
}

function probeVersion(bin: string): string | undefined {
  const r = runSync(bin, ['--version'], { timeoutMs: 10_000, env: portableInstallEnv() });
  return r.status === 0 ? parseCuaVersion(r.stdout) : undefined;
}

export interface FoundCua {
  bin: string;
  version: string;
  /** Harness Relay installed it (Settings), rather than the user. */
  own: boolean;
}

/**
 * The `cua` the computer tools start: the one Settings installed, else the user's own (on the PATH, or
 * where Cua's installer puts it), either when it is at least `CUA_MIN_VERSION`; undefined when there is
 * neither. An older one is `tooOld`: the user's (Settings offers its own instead), or Harness Relay's own
 * (`own`: installed by an older Harness Relay, which Settings offers to update).
 */
export function findCua(
  o: {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    home?: string;
    folder?: string;
    hasProgram?: (path: string) => boolean;
    probe?: (bin: string) => string | undefined;
  } = {},
): (FoundCua & { tooOld?: false }) | { tooOld: true; bin: string; version?: string; own?: true } | undefined {
  const env = o.env ?? process.env;
  const platform = o.platform ?? process.platform;
  const home = o.home ?? homedir();
  const hasProgram = o.hasProgram ?? isProgram;
  const probe = o.probe ?? probeVersion;
  const path = platform === 'win32' ? win32 : posix;
  const exe = platform === 'win32' ? 'cua.exe' : 'cua';
  const own = path.join(o.folder ?? cuaFolder(), exe);
  if (hasProgram(own)) {
    const version = versionOf(own, probe);
    if (version)
      return atLeast(version, CUA_MIN_VERSION) ? { bin: own, version, own: true } : { tooOld: true, bin: own, version, own: true };
  }
  // Cua's installer: ~/.local/bin on macOS and Linux, %LOCALAPPDATA%\Programs\cua\bin on Windows.
  const local = env.LOCALAPPDATA ?? env.LocalAppData;
  const extra = platform === 'win32' ? (local ? [win32.join(local, 'Programs', 'cua', 'bin')] : []) : [posix.join(home, '.local', 'bin')];
  const theirs = findOnPath('cua', { ...env, PATHEXT: '.EXE' }, platform, extra, hasProgram);
  if (!theirs || theirs === own) return undefined;
  const version = versionOf(theirs, probe);
  if (version && atLeast(version, CUA_MIN_VERSION)) return { bin: theirs, version, own: false };
  return { tooOld: true, bin: theirs, ...(version ? { version } : {}) };
}

/** The `cua` to start, when there is one new enough. */
export function usableCua(): FoundCua | undefined {
  const found = findCua();
  return found && !found.tooOld ? found : undefined;
}

export function cuaAvailable(): boolean {
  return Boolean(usableCua());
}

/**
 * Whether Harness Relay's own `cua` is older than the version Settings installs (`CUA_VERSION`): installed by
 * an older Harness Relay, it stays as it was until Settings' Update installs this one over it. The user's own
 * is theirs to update: never.
 */
export function cuaOutdated(found: ReturnType<typeof findCua> = findCua()): boolean {
  return Boolean(found?.own && found.version && !atLeast(found.version, CUA_VERSION));
}

export function canInstallCua(platform = process.platform, arch: string = process.arch, tool = systemArchiveTool): boolean {
  return Boolean(cuaBuild(platform, arch) && tool('curl') && tool('tar'));
}

interface CuaInstallHost extends ArchiveHost {
  build?: PortableBuild;
  folder?: string;
  probe?: (exe: string) => Promise<boolean>;
}

/**
 * Removes `cua` as Settings' Remove Cua ends: Harness Relay's own copy (`clis/cua`), never the user's own,
 * whose path is given back to say it stays.
 */
export async function uninstallCua(folder = cuaFolder(), found = findCua): Promise<{ removed: true } | { kept: string } | undefined> {
  const exe = join(folder, process.platform === 'win32' ? 'cua.exe' : 'cua');
  let removed = false;
  if (existsSync(exe)) {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 });
    removed = true;
  }
  versions.clear();
  const theirs = found();
  if (theirs) return { kept: theirs.bin };
  return removed ? { removed: true } : undefined;
}

/**
 * Installs `cua` into Harness Relay's folder (even beside the user's own: Settings asked for it), or over an
 * older copy of its own (Settings' Update): that one stays in place until the new one ran
 * (`publishPortableDirectory()`), and comes back if the swap fails.
 */
export async function installCua(
  job: InstallJob,
  { build = cuaBuild(), folder = cuaFolder(), probe, ...host }: CuaInstallHost = {},
): Promise<void> {
  const signal = job.abort.signal;
  signal.throwIfAborted();
  if (!build) throw new Error(t().appInstallManual);
  const env = portableInstallEnv();
  const version = async (exe: string) => {
    try {
      const result = await runProcess({ bin: exe, args: ['--version'], signal, env, timeoutMs: 30_000, maxCapture: 1024 });
      return result.code === 0 && parseCuaVersion(result.stdout) === CUA_VERSION;
    } catch {
      signal.throwIfAborted();
      return false;
    }
  };
  job.append('Cua ' + CUA_VERSION + '\n');
  await installPortableArchive(
    build,
    folder,
    signal,
    env,
    probe ?? version,
    (step) => new Error({ tools: t().appInstallManual, download: t().cuaArchiveDownload, run: t().cuaArchiveRun }[step]),
    { progress: (done, total) => job.progress(done, total), ...host },
  );
  versions.clear();
}
