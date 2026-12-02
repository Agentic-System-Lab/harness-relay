import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  writeSync,
  type Dirent,
} from 'node:fs';
import { join, sep } from 'node:path';
import { HttpError } from './errors';
import { t } from './i18n';
import type { FileChange } from '../shared/types';
import { redactKeyFormats } from './redact';
import { foldCase } from './validate';
import { DEFAULT_EXCLUDES, addedLinesIn, ensureRepo, snapshot, unignoredFiles } from './workspace';

/*
 * Project folders (docs/architecture.md, "Project folders"): a project's folder, its root, is a git repository and
 * the working directory of each of its chats, whose team never writes in it: it works in its own worktree of it
 * (the orchestrator's team worktree, `TEAM_WORKTREE`, in Harness Relay's data folder), made from Harness Relay's
 * snapshot of the root, and shares what it changed back into the root, checked first. The other chats'
 * worktrees, and files of the root whose names say they hold secrets, are kept from each run.
 */

/** How much a chat moving into a project brings from its old folder at most. */
export const PROJECT_COPY_LIMITS = { files: 20_000, bytes: 512 * 1024 * 1024 } as const;

/** `.env` files of the folder's own (`.env`, `.env.local`…), not a template of one. */
const ENV_NAME = /^\.env(\..+)?$/i;
const ENV_TEMPLATE = /\.(example|sample|template|dist|defaults?|test)$/i;
/** Keys and certificates, the SSH keys, the files of credentials tools keep, and names that say so. */
const SECRET_FILE = [
  /\.(pem|key|p12|pfx|jks|keystore|gpg|ovpn|kdbx)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /^\.(npmrc|netrc|pypirc|pgpass|git-credentials|htpasswd)$/i,
  /secrets?|credentials?|passw(or)?d|private[-_]?key|api[-_]?key/i,
];

/**
 * A file whose name says it holds secrets: a `.env` of the folder's own, a key or certificate, an SSH key, a
 * credentials file, or a name with secret, credential, password, private key or API key in it. Narrower
 * than `looksSecret()` (every dotfile), since the project's other files stay readable.
 */
export function secretFile(name: string): boolean {
  if (ENV_NAME.test(name)) return !ENV_TEMPLATE.test(name);
  return SECRET_FILE.some((re) => re.test(name));
}

/**
 * A folder made a project's root: a git repository's own top folder (one made here if it is none), never a
 * folder inside another repository, which would take that repository's other files in. Returns its real path.
 */
export async function projectRoot(dir: string): Promise<string> {
  const { root } = await ensureRepo(dir);
  const real = realpathSync(dir);
  if (foldCase(root) !== foldCase(real)) throw new HttpError(400, t().projectRootInRepo(root));
  return root;
}

/**
 * The project as it is now: Harness Relay's snapshot of its root, with what its runs' snapshots leave out
 * (`exclude`), so that it is the snapshot a chat's team worktree is made from.
 */
export function projectHead(root: string, exclude: string[] = []): Promise<{ commit: string; tree: string }> {
  return snapshot(root, exclude);
}

const SKIPPED_DIRS = new Set(DEFAULT_EXCLUDES.filter((e) => e.endsWith('/')).map((e) => e.slice(0, -1)));

/** `path` is `dir` or inside it. */
const within = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/**
 * The files of a chat's old folder, copied into its new one when it moves into a project: what git does not
 * ignore there (tracked, or untracked and not ignored), or, in a folder that is no repository, everything but
 * `.git`, the folders of packages and builds Harness Relay leaves out of repositories, and `.env` files.
 * Never through a link, nor from inside `skip` (the worktree, the project's folder). The old folder is not
 * changed. Returns how many files were copied; a folder holding more than `PROJECT_COPY_LIMITS` is refused.
 */
export async function copyChatFiles(from: string, to: string, skip: readonly string[] = []): Promise<number> {
  const source = realpathSync(from);
  const left = skip.map((d) => (existsSync(d) ? realpathSync(d) : d));
  const listed = await unignoredFiles(source);
  if (listed === 'too-many') throw new HttpError(413, t().projectCopyTooBig(PROJECT_COPY_LIMITS.files));
  const files = listed ?? walk(source);
  let count = 0;
  let bytes = 0;
  for (const rel of files) {
    const parts = rel.split('/');
    if (parts.some((p) => p === '..' || p === '' || p.toLowerCase() === '.git')) continue;
    const src = join(source, ...parts);
    if (left.some((d) => within(src, d))) continue;
    let st;
    try {
      st = lstatSync(src);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    if (count + 1 > PROJECT_COPY_LIMITS.files || bytes + st.size > PROJECT_COPY_LIMITS.bytes) {
      throw new HttpError(413, t().projectCopyTooBig(PROJECT_COPY_LIMITS.files));
    }
    if (copyOne(src, to, parts, st.mode & 0o777)) {
      count++;
      bytes += st.size;
    }
  }
  return count;
}

function lstatOrUndefined(path: string) {
  try {
    return lstatSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

/**
 * One file copied without following a link on either side: the source opened as it is (`O_NOFOLLOW`: a link
 * put there since it was listed is refused), and the destination's folders made one by one inside `to`, each
 * checked via `lstat` to be a folder and no link (including dangling symlinks), the file made new.
 * Returns whether a destination file was written.
 */
function copyOne(src: string, to: string, parts: readonly string[], mode: number): boolean {
  let dir = to;
  for (const part of parts.slice(0, -1)) {
    dir = join(dir, part);
    const st = lstatOrUndefined(dir);
    if (!st) mkdirSync(dir);
    else if (!st.isDirectory()) return false;
    if (!lstatSync(dir).isDirectory()) return false;
  }
  const dest = join(dir, parts[parts.length - 1]!);
  const destSt = lstatOrUndefined(dest);
  if (destSt && !destSt.isFile()) return false;
  const nofollow = constants.O_NOFOLLOW ?? 0;
  let from: number;
  try {
    from = openSync(src, constants.O_RDONLY | nofollow | (constants.O_NONBLOCK ?? 0));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ELOOP') return false;
    throw err;
  }
  try {
    if (!fstatSync(from).isFile()) return false;
    let into: number;
    try {
      into = openSync(dest, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | nofollow, mode);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ELOOP') return false;
      throw err;
    }
    try {
      const buf = Buffer.alloc(1024 * 1024);
      for (let n = readSync(from, buf); n > 0; n = readSync(from, buf)) writeSync(into, buf, 0, n);
    } finally {
      closeSync(into);
    }
    return true;
  } finally {
    closeSync(from);
  }
}

/** A folder that is no repository, as `copyChatFiles()` takes it (relative paths with `/`). */
function walk(root: string, limit = PROJECT_COPY_LIMITS.files + 1): string[] {
  const out: string[] = [];
  const go = (dir: string, rel: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= limit) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (e.name.toLowerCase() === '.git' || SKIPPED_DIRS.has(e.name)) continue;
        go(join(dir, e.name), r);
      } else if (e.isFile() && !(ENV_NAME.test(e.name) && !ENV_TEMPLATE.test(e.name))) out.push(r);
    }
  };
  go(root, '');
  return out;
}

/** How deep, and how many entries of, a project's root is looked through for files whose names say they hold secrets. */
const SECRET_WALK = { depth: 4, entries: 5000 } as const;

/**
 * The files (and folders) of a project's root whose names say they hold secrets (`secretFile()`), which its
 * chats' runs may not read: not in `.git` or the folders of packages and builds, to a few levels.
 */
export function secretFilesIn(root: string): string[] {
  const out: string[] = [];
  let seen = 0;
  const go = (dir: string, depth: number) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (++seen > SECRET_WALK.entries) return;
      const path = join(dir, e.name);
      if (secretFile(e.name)) {
        out.push(path);
        continue;
      }
      if (!e.isDirectory() || depth >= SECRET_WALK.depth || e.name.toLowerCase() === '.git' || SKIPPED_DIRS.has(e.name)) continue;
      go(path, depth + 1);
    }
  };
  go(root, 1);
  return out;
}

/**
 * What in a chat's change looks like it holds a secret, a line for each file (for the user, in their
 * language): a file added or changed whose path has any segment saying so (`secretFile()`, matching both
 * filenames and secret directories like `secrets/` or `credentials/`), or an added line holding a key in its
 * maker's format, a private key or a bearer token (`redactKeyFormats()`), or one of `known` (the values the chat
 * knows are secret). Each changed file is scanned on its own with `--text -U0` (`addedLinesIn()`), so neither
 * another file's size, binary NUL bytes, git C-quoting nor `+++ ` lines inside a hunk can hide a secret.
 */
const SECRET_SCAN_CONCURRENCY = 8;

export async function secretsInChange(
  root: string,
  base: string,
  head: string,
  changed: readonly FileChange[],
  known: readonly string[],
): Promise<string[]> {
  const found = new Map<string, string>();
  const toScan: FileChange[] = [];
  for (const f of changed) {
    if (f.status === 'D') continue;
    if (f.path.split('/').some(secretFile)) found.set(f.path, t().projectSecretName(f.path));
    else toScan.push(f);
  }
  const values = known.filter((v) => v.length > 0);
  let next = 0;
  const worker = async () => {
    while (next < toScan.length) {
      const f = toScan[next++]!;
      const { lines, truncated } = await addedLinesIn(root, base, head, f.path);
      // Fail-closed if a single file's diff exceeds git capture cap (256 MB) so uninspected lines cannot slip through.
      if (truncated || lines.some((added) => redactKeyFormats(added).hidden > 0 || values.some((v) => added.includes(v)))) {
        found.set(f.path, t().projectSecretLine(f.path));
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SECRET_SCAN_CONCURRENCY, toScan.length) }, worker));
  return changed.flatMap((f) => {
    const note = found.get(f.path);
    return note ? [note] : [];
  });
}

/** What a chat's turn is told when the project's changes were brought into its team's worktree. */
export function projectBroughtNote(files: readonly string[]): string {
  const shown = files.slice(0, 20).join(', ') + (files.length > 20 ? ` and ${files.length - 20} more` : '');
  return `The project's folder changed since your team's worktree was last brought up to date (another chat shared its work, or the user changed it): its changes were brought into your worktree: ${shown}.`;
}

/** What a chat's turn is told when the project's changes could not be brought into its team's worktree. */
export function projectConflictNote(reason: string): string {
  return `The project's folder changed since your team's worktree was last brought up to date, but its changes could not be brought into your worktree, which changed the same lines (git: ${reason.replace(/\s+/g, ' ').slice(0, 300)}). Read the project's version in its folder, bring what you need into your files, and share again with <task-share>.`;
}
