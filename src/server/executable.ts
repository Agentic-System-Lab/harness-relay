import { createHash } from 'node:crypto';
import { accessSync, constants, createReadStream, readFileSync, statSync } from 'node:fs';
import { release as osRelease } from 'node:os';
import { posix, win32 } from 'node:path';

/** Where Homebrew puts its commands when the server PATH does not include them. */
export const BREW_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin'];

/**
 * The Windows drives a Linux in WSL mounts (drvfs: `9p` with `aname=drvfs` in WSL2, `drvfs` in WSL1),
 * from the text of `/proc/mounts`: their mount points (`/mnt/c`), unescaped (`\040` is a space).
 */
export function windowsDriveMounts(mounts: string): string[] {
  const out: string[] = [];
  for (const line of mounts.split('\n')) {
    const [, dir, type, options = ''] = line.split(' ');
    if (!dir || !type) continue;
    if (type === 'drvfs' || (type === '9p' && /(^|[,;])aname=drvfs([,;]|$)/.test(options))) {
      out.push(dir.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8))));
    }
  }
  return out;
}

let drives: string[] | undefined;

/** The Windows drives this Linux mounts when it runs in WSL, read once; none elsewhere. */
export function wslDrives(): string[] {
  if (drives) return drives;
  drives = [];
  if (process.platform === 'linux') {
    try {
      drives = windowsDriveMounts(readFileSync('/proc/mounts', 'utf8'));
    } catch {
      // No /proc/mounts: not WSL, or nothing to tell.
    }
  }
  return drives;
}

/** Whether `dir` is one of the Windows drives WSL mounts (`wslDrives()`) or inside one. */
export const onWindowsDrive = (dir: string, mounts: readonly string[] = wslDrives()): boolean =>
  mounts.some((d) => dir === d || dir.startsWith(d.endsWith('/') ? d : `${d}/`));

/** Whether this process runs in Linux under Windows Subsystem for Linux (WSL). */
export function isWsl(
  platform: NodeJS.Platform = process.platform,
  kernel: string = osRelease(),
  env: NodeJS.ProcessEnv = process.env,
  mounts?: readonly string[],
): boolean {
  if (platform !== 'linux') return false;
  if (/microsoft|wsl/i.test(kernel)) return true;
  if (env.WSL_DISTRO_NAME?.trim() || env.WSL_INTEROP?.trim()) return true;
  return (mounts ?? wslDrives()).length > 0;
}

/**
 * The folders of a PATH that programs are looked for in on macOS and Linux. In WSL, not those on the
 * Windows drives, which WSL appends to the PATH (`appendWindowsPath`, on by default): each look there
 * goes over 9P to Windows and takes about a millisecond (with the 75 folders of a GitHub runner's PATH,
 * a second for twelve programs that are not there, while the server answers nothing else), and what it
 * finds there is Windows' own (npm's shims for Windows, whose packages do not run in Linux). Programs
 * there still run for agents, whose PATH stays whole; Harness Relay itself starts Linux's.
 */
export function searchDirs(path: string, mounts: readonly string[] = wslDrives()): string[] {
  const dirs = path.split(':').filter(Boolean);
  return mounts.length ? dirs.filter((d) => !onWindowsDrive(d, mounts)) : dirs;
}

/**
 * `name` on PATH (with PATHEXT on Windows), then in `extra` directories. On Linux in WSL, not in the
 * PATH's folders on Windows drives (`searchDirs`).
 */
export function findOnPath(
  name: string,
  env: NodeJS.ProcessEnv,
  platform: string,
  extra: string[] = [],
  isFile: (p: string) => boolean = fileExists,
  mounts: readonly string[] = platform === 'linux' ? wslDrives() : [],
): string | undefined {
  // `platform`'s own separators, whichever system this runs on.
  const { delimiter, join: joinPath } = platform === 'win32' ? win32 : posix;
  const path = env.PATH ?? env.Path ?? '';
  const dirs = [...(platform === 'win32' ? path.split(delimiter) : searchDirs(path, mounts)), ...extra].filter(Boolean);
  const exts = platform === 'win32' ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean) : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const file = joinPath(dir, name + ext);
      if (isFile(file)) return file;
    }
  }
  return undefined;
}

export function fileExists(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

export function isProgram(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** A file's SHA-256 checksum, in hex. */
export async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
