import { existsSync, statSync } from 'node:fs';
import { mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, posix, win32 } from 'node:path';
import { cuaKeepPrevious, cuaOutdatedGate, cuaRollbackOffered, cuaUsabilityGate, isCuaUsable } from '../../shared/installLifecycle';
import { InstallError, type InstallJob } from '../cliInstall';
import { findOnPath, isProgram } from '../executable';
import { t } from '../i18n';
import {
  installPortableArchive,
  portableInstallEnv,
  publishPortableDirectory,
  systemArchiveTool,
  type ArchiveHost,
  type PortableBuild,
} from '../portableInstall';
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
 * (`cuaOutdated()`). The copy an update replaced is kept beside it (`clis/cua.previous`), for Settings to roll back
 * to when the new one gives trouble (`previousCua()`, `rollbackCua()`).
 */

export { CUA_MIN_VERSION, CUA_VERSION } from './release';

/** The version `cua --version` printed ("cua 0.34.10"). */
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

/** Where Settings keeps the copy its last update replaced, to roll back to: `clis/cua.previous`. */
export const cuaPreviousFolder = (folder = cuaFolder()) => folder + '.previous';

/** Beside it, a mark that what it holds is not a copy to roll back to (it could not be taken away). */
const staleMark = (folder: string) => cuaPreviousFolder(folder) + '.stale';

const cuaExe = (folder: string) => join(folder, process.platform === 'win32' ? 'cua.exe' : 'cua');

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
  const ownVersion = hasProgram(own) ? versionOf(own, probe) : undefined;
  const local = env.LOCALAPPDATA ?? env.LocalAppData;
  const extra = platform === 'win32' ? (local ? [win32.join(local, 'Programs', 'cua', 'bin')] : []) : [posix.join(home, '.local', 'bin')];
  const theirs = ownVersion ? undefined : findOnPath('cua', { ...env, PATHEXT: '.EXE' }, platform, extra, hasProgram);
  const userPath = theirs && theirs !== own ? theirs : undefined;
  const userVersion = userPath ? versionOf(userPath, probe) : undefined;
  const usability = cuaUsabilityGate(
    Boolean(ownVersion),
    Boolean(ownVersion && atLeast(ownVersion, CUA_MIN_VERSION)),
    Boolean(userPath),
    Boolean(userVersion && atLeast(userVersion, CUA_MIN_VERSION)),
  );
  if (usability === 'own_usable') return { bin: own, version: ownVersion!, own: true };
  if (usability === 'own_too_old') return { tooOld: true, bin: own, version: ownVersion!, own: true };
  if (usability === 'user_usable') return { bin: userPath!, version: userVersion!, own: false };
  if (usability === 'user_too_old') return { tooOld: true, bin: userPath!, ...(userVersion ? { version: userVersion } : {}) };
  return undefined;
}

/** The version of the `cua` in `folder` (undefined: none there, or it does not say). */
function versionIn(folder: string, probe = probeVersion): string | undefined {
  const exe = cuaExe(folder);
  return isProgram(exe) ? versionOf(exe, probe) : undefined;
}

/**
 * The copy Settings can roll back to: the one its last update replaced (`clis/cua.previous`), when it runs, is new
 * enough for the computer tools and is another version than Harness Relay's own copy; undefined when there is none.
 */
export function previousCua(folder = cuaFolder(), probe = probeVersion): { version: string } | undefined {
  const stale = existsSync(staleMark(folder));
  const version = stale ? undefined : versionIn(cuaPreviousFolder(folder), probe);
  const current = stale ? undefined : versionIn(folder, probe);
  const eligible = cuaRollbackOffered(
    true,
    true,
    stale,
    Boolean(version && atLeast(version, CUA_MIN_VERSION)),
    Boolean(version && version !== current),
  );
  return eligible && version ? { version } : undefined;
}

/** The `cua` to start, when there is one new enough. */
export function usableCua(): FoundCua | undefined {
  const found = findCua();
  if (!found) return undefined;
  const usability = found.tooOld ? (found.own ? 'own_too_old' : 'user_too_old') : found.own ? 'own_usable' : 'user_usable';
  return isCuaUsable(usability) ? (found as FoundCua) : undefined;
}

export function cuaAvailable(): boolean {
  return Boolean(usableCua());
}

/**
 * Whether Harness Relay's own `cua` is older than the version Settings installs (`CUA_VERSION`): installed by
 * an older Harness Relay, it stays as it was until Settings' Update installs this one over it. The user's own
 * is theirs to update: never. `found` is what `findCua()` found (undefined: none), never looked for again here.
 */
export function cuaOutdated(found: ReturnType<typeof findCua>): boolean {
  return cuaOutdatedGate(Boolean(found?.own), Boolean(found?.version), Boolean(found?.version && atLeast(found.version, CUA_VERSION)));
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
 * Removes `cua` as Settings' Remove Cua ends: Harness Relay's own copy (`clis/cua`), the one kept to roll back to
 * (`clis/cua.previous`) and what a rollback stopped half way left beside them (`clis/cua-rollback-…`), never the
 * user's own, whose path is given back to say it stays.
 */
export async function uninstallCua(folder = cuaFolder(), found = findCua): Promise<{ removed: true } | { kept: string } | undefined> {
  let removed = false;
  for (const dir of [folder, cuaPreviousFolder(folder)])
    if (existsSync(cuaExe(dir))) {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
      removed = true;
    }
  await rm(staleMark(folder), { force: true });
  const left = basename(folder) + '-rollback-';
  for (const name of await readdir(dirname(folder)).catch(() => [] as string[]))
    if (name.startsWith(left))
      await rm(join(dirname(folder), name), { recursive: true, force: true, maxRetries: 3 }).catch(() => {
        // What cannot be deleted stays: Remove Cua's own copy is gone all the same.
      });
  versions.clear();
  const theirs = found();
  if (theirs) return { kept: theirs.bin };
  return removed ? { removed: true } : undefined;
}

/**
 * Installs `cua` into Harness Relay's folder (even beside the user's own: Settings asked for it), or over an
 * older copy of its own (Settings' Update): that one stays in place until the new one ran
 * (`publishPortableDirectory()`), and comes back if the swap fails. Once replaced, a copy the computer tools could
 * start is kept beside it (`clis/cua.previous`, over the one kept before), for Settings to roll back to; any other
 * install leaves none kept.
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
  const replaced = versionIn(folder);
  const previous = cuaPreviousFolder(folder);
  const keep = cuaKeepPrevious(Boolean(replaced), Boolean(replaced && atLeast(replaced, CUA_MIN_VERSION)), replaced !== CUA_VERSION)
    ? previous
    : undefined;
  job.append('Cua ' + CUA_VERSION + '\n');
  await installPortableArchive(
    build,
    folder,
    signal,
    env,
    probe ?? version,
    (step) => new Error({ tools: t().appInstallManual, download: t().cuaArchiveDownload, run: t().cuaArchiveRun }[step]),
    { progress: (done, total) => job.progress(done, total), ...host, keep },
  );
  versions.clear();
  // Kept only when the copy there is the one replaced (not what is left of one kept before, its deletion failed).
  if (keep && replaced && versionIn(previous) === replaced) {
    await rm(staleMark(folder), { force: true });
    job.append(t().computer.rollback.kept(replaced, previous) + '\n');
  } else await dropKept(folder);
}

/**
 * Takes away what `clis/cua.previous` holds when it is not the copy to roll back to: deleted, or where that fails
 * (a folder it cannot write), moved aside with what a rollback leaves (`clis/cua-rollback-…`, which Remove Cua
 * clears), so that Settings never offers it. The install it follows stands either way.
 */
async function dropKept(folder: string): Promise<void> {
  const previous = cuaPreviousFolder(folder);
  try {
    await rm(previous, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    try {
      await rename(previous, join(await mkdtemp(folder + '-rollback-'), 'stale'));
    } catch {
      // Left where it is, marked: never offered (Remove Cua tries again).
      await writeFile(staleMark(folder), '').catch(() => undefined);
    }
  }
  versions.clear();
}

/**
 * Settings' Roll back: the copy its last update replaced (`clis/cua.previous`) goes back in place of Harness Relay's
 * own copy, which is deleted (Settings then offers the update again); its version. The swap is
 * `publishPortableDirectory()`'s, so the copy in place comes back when it fails, and the one kept goes back beside it.
 */
export async function rollbackCua(
  job: InstallJob,
  folder = cuaFolder(),
  move: (from: string, to: string) => Promise<void> = rename,
): Promise<string> {
  const signal = job.abort.signal;
  signal.throwIfAborted();
  const previous = cuaPreviousFolder(folder);
  const kept = previousCua(folder);
  if (!kept) throw new InstallError(() => t().computer.rollback.none);
  job.append(t().computer.rollback.start(kept.version) + '\n');
  const temp = await mkdtemp(folder + '-rollback-');
  const staged = join(temp, 'runtime');
  try {
    await move(previous, staged);
    try {
      await publishPortableDirectory(staged, folder, signal, move);
    } catch (err) {
      await move(staged, previous);
      throw err;
    }
  } finally {
    // Never the copy kept, when it could not be put back beside the one in place: it stays where it is.
    if (!existsSync(staged)) await rm(temp, { recursive: true, force: true, maxRetries: 3 });
    versions.clear();
  }
  return kept.version;
}
