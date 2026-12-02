import { closeSync, constants, fstatSync, openSync, readSync, readdirSync, type Dirent } from 'node:fs';
import { join } from 'node:path';
import { secretsInEnv, secretsInEnvFile } from './redact';

/*
 * The values a project's thread knows are secret, which what its agents write for the other threads is
 * checked against (`redactValues()`, `taskGroups.ts`): exact values, so a password made up for a test is
 * never blanked, but one in the chat's `.env` files, in what its CLI's run is given, or among the folder's
 * secrets the user saved is.
 */

/** A `.env` file of the folder's own: `.env`, `.env.local`, `.env.production`…, not a template of one (case-insensitive). */
export const ENV_FILE = /^\.env(\..+)?$/i;
const TEMPLATE = /\.(example|sample|template|dist|defaults?|test)$/i;
/** How many `.env` files are read at most, how much of each, and which folders are never looked in. */
export const ENV_FILE_LIMITS = { files: 40, bytes: 64 * 1024 };
const SKIPPED_DIRS = new Set(['node_modules', 'vendor', 'dist', 'build', 'target']);

/**
 * A file an agent may have put there, read without trusting it: no link followed, nothing that blocks
 * (a named pipe), only a regular file, and only its start.
 */
function readSmall(path: string): string {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    if (!fstatSync(fd).isFile()) return '';
    const buf = Buffer.alloc(ENV_FILE_LIMITS.bytes);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function entries(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

const envFile = (d: Dirent) => d.isFile() && ENV_FILE.test(d.name) && !TEMPLATE.test(d.name);

/**
 * The `.env` files of each folder and of the folders right inside it (a monorepo's packages), never
 * through a link, nor in a hidden folder or one of packages and builds: at most `ENV_FILE_LIMITS.files`.
 */
export function envFilesIn(folders: readonly string[]): string[] {
  const found: string[] = [];
  for (const folder of folders) {
    const top = entries(folder);
    for (const d of top) if (envFile(d)) found.push(join(folder, d.name));
    for (const d of top) {
      if (!d.isDirectory() || d.name.startsWith('.') || SKIPPED_DIRS.has(d.name)) continue;
      for (const e of entries(join(folder, d.name))) if (envFile(e)) found.push(join(folder, d.name, e.name));
    }
  }
  return found.slice(0, ENV_FILE_LIMITS.files);
}

/** The secret values a thread knows of: in its folders' `.env` files, its run's environment, and the folder's saved secrets. */
export function knownSecrets(o: {
  folders: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  saved: readonly string[];
}): string[] {
  const fromFiles = envFilesIn(o.folders).flatMap((file) => secretsInEnvFile(readSmall(file)));
  return [...new Set([...fromFiles, ...secretsInEnv(o.env), ...o.saved.filter((v) => v.trim().length >= 6)])];
}
