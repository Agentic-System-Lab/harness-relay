import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { secretScan } from './projectFolders';
import { secretsInEnv, secretsInEnvFile } from './redact';

/*
 * The values a project's thread knows are secret, which what its agents write for the other threads is
 * checked against (`redactValues()`, `taskGroups.ts`): exact values, so a password made up for a test is
 * never blanked, but one in the chat's `.env` files, in what its CLI's run is given, or among the folder's
 * secrets the user saved is.
 */

/**
 * How much of each `.env` file is read: past it, a file is read no further (a `.env` of 1 MB is not one); what
 * it holds there cannot be read by a run below full access either, the file being kept from it by name. `open`:
 * how many are read at once, fewer than libuv's four threads, which the server's other file work needs too.
 */
export const ENV_FILE_LIMITS = { bytes: 1024 * 1024, open: 3 };

/**
 * A file an agent may have put there, read without trusting it nor holding the event loop: no link followed,
 * nothing that blocks (a named pipe), only a regular file, and at most `ENV_FILE_LIMITS.bytes` of it.
 */
async function readSmall(path: string): Promise<string> {
  let file: FileHandle | undefined;
  try {
    file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stat = await file.stat();
    if (!stat.isFile()) return '';
    const buf = Buffer.alloc(Math.min(stat.size, ENV_FILE_LIMITS.bytes));
    let n = 0;
    while (n < buf.length) {
      const { bytesRead } = await file.read(buf, n, buf.length - n, n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    return buf.subarray(0, n).toString('utf8');
  } catch {
    return '';
  } finally {
    await file?.close();
  }
}

/**
 * The `.env` files of each folder at any depth, as its walk for secrets finds them (`secretScan()`): never through
 * a link, nor in `.git` or the folders of packages and builds; every folder read, or kept from the runs whole.
 */
export async function envFilesIn(folders: readonly string[]): Promise<string[]> {
  return (await Promise.all(folders.map((folder) => secretScan(folder)))).flatMap((scan) => scan.envFiles);
}

/** The secret values a thread knows of: in its folders' `.env` files, its run's environment, and the folder's saved secrets. */
export async function knownSecrets(o: {
  folders: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  saved: readonly string[];
}): Promise<string[]> {
  // A few files open at once: past the system's limit on open files, a file would read as empty.
  const paths = await envFilesIn(o.folders);
  const texts: string[] = [];
  let next = 0;
  const reader = async () => {
    for (let i = next++; i < paths.length; i = next++) texts[i] = await readSmall(paths[i]!);
  };
  await Promise.all(Array.from({ length: Math.min(ENV_FILE_LIMITS.open, paths.length) }, reader));
  const fromFiles = texts.flatMap((text) => secretsInEnvFile(text));
  return [...new Set([...fromFiles, ...secretsInEnv(o.env), ...o.saved.filter((v) => v.trim().length >= 6)])];
}
