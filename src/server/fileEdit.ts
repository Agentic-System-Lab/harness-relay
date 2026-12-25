import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type BigIntStats,
} from 'node:fs';
import { lstat, open, readdir, rmdir, unlink } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileNameProblem, hasLoneSurrogate } from '../shared/fileNames';
import {
  FILE_CHANGED,
  FILE_EDIT_LIMITS,
  FILE_EXISTS,
  type FileDeleted,
  type FileFolderCreated,
  type FileRoot,
  type FileWritten,
} from '../shared/types';
import { fileKey, withheldFileKeys } from './db';
import { HttpError } from './errors';
import { askedPath, editableText, fileVersion, hiddenNatively, isGit } from './files';
import { t } from './i18n';
import {
  agentFolderMatch,
  appBrowserDirs,
  browserDataDirs,
  cliFolder,
  codespaceSecretDirs,
  isOutsideRel,
  realPath,
  relayDatabaseFiles,
  relayFolderOverlap,
  voiceFolder,
  type AgentFolderOptions,
} from './protect';
import { DATA_DIR } from './settings';

/*
 * Changing files from the Files panel: a text file edited and saved, a new file, a file uploaded into a
 * folder, a file or a folder deleted. Only in a conversation's working directories (never an agent's worktree), and only in one
 * where agents could work in edit mode (`rootReadOnly`); only what browsing shows (no `.git`, nothing
 * the server withholds), never through a link, never into what Harness Relay protects. A write replaces
 * the file at once (a temporary file beside it, renamed over it), keeping its permission bits; the
 * route refuses it while a run may be writing in that folder (`Orchestrator.writingIn()`), so that each
 * turn's changes stay its own. Everything here is synchronous: nothing else in the server runs between
 * that check and the write.
 */

const notFound = () => new HttpError(404, t().fileNotFound);

/**
 * Why the Files panel may not change files in `root`, or undefined when it may: an agent's worktree
 * (parallel mode's, or the team's own: what the user applies, not edits), or a working directory where
 * edit mode is refused (it holds Harness Relay, its data or voice input's folder, the home folder, or
 * what decides how the agents run: `relayFolderOverlap`, `agentFolderMatch`).
 */
export function rootReadOnly(root: FileRoot, agents: AgentFolderOptions): string | undefined {
  if (root.agentId) return t().filesEdit.worktreeReadOnly;
  if (relayFolderOverlap(root.path)) return t().filesEdit.relayFolder;
  const match = agentFolderMatch(root.path, agents);
  if (match) return match.former ? t().filesEdit.formerAgentFolder(match.folder) : t().filesEdit.agentFolder(match.folder);
  return undefined;
}

/**
 * What no write from the Files panel may reach, wherever a working directory is: Harness Relay's data
 * folder (its database, temporary folder and browsers' profiles), the secrets' key wherever it is, voice
 * input's folder and the CLIs it installed, the browsers' own folders and, in a codespace, its token files.
 */
function protectedTargets(): string[] {
  return [
    DATA_DIR,
    ...relayDatabaseFiles(),
    voiceFolder(),
    cliFolder(),
    ...browserDataDirs(),
    ...appBrowserDirs(),
    ...codespaceSecretDirs(),
  ].map(realPath);
}

/** Whether `path` (a real path) is one of `dirs` or inside one (case-insensitive on macOS and Windows). */
function insideAny(path: string, dirs: string[]): boolean {
  const fold = process.platform === 'darwin' || process.platform === 'win32';
  const target = fold ? path.toLowerCase() : path;
  return dirs.some((dir) => {
    const rel = relative(fold ? dir.toLowerCase() : dir, target);
    return rel === '' || !isOutsideRel(rel);
  });
}

/** The real path of a root to write in; 404 when it is gone. */
function realRootOf(root: string): string {
  try {
    return realpathSync(root);
  } catch {
    throw new HttpError(404, t().fileRootNotFound);
  }
}

/** A folder inside the root, opened for writing: its parts from the root, real path and identity. */
interface Folder {
  parts: string[];
  path: string;
  key: string;
}

/**
 * The folder `parts` name inside `realRoot`, each part a real folder: none a link (403), none `.git`
 * nor missing (404, as browsing has it), and on Windows none with a `:` (a drive or a file's alternate
 * stream) nor a short name for `.git`.
 */
function openFolder(realRoot: string, parts: string[]): Folder {
  let at = realRoot;
  for (const part of parts) {
    if (part === '..' || isGit(part) || (process.platform === 'win32' && part.includes(':'))) throw notFound();
    at = join(at, part);
    let st: BigIntStats;
    try {
      st = lstatSync(at, { bigint: true });
    } catch {
      throw notFound();
    }
    if (st.isSymbolicLink()) throw new HttpError(403, t().filesEdit.link);
    if (!st.isDirectory()) throw notFound();
  }
  if (hiddenNatively(realRoot, at)) throw notFound();
  return { parts, path: at, key: fileKey(lstatSync(at, { bigint: true })) };
}

/** A file to write in a folder: where it goes, and what is there now (a regular file, or nothing). */
interface Target {
  folder: Folder;
  name: string;
  full: string;
  /** The path relative to the root, with `/`. */
  rel: string;
  existing?: BigIntStats;
}

/**
 * The file `name` in `folder`, checked: not a link (403), not a folder or anything else but a file
 * (409 / 404), not a file the server withholds (404), nothing Harness Relay protects (403), not
 * read-only (403).
 */
function targetIn(realRoot: string, folder: Folder, name: string): Target {
  if (isGit(name) || (process.platform === 'win32' && name.includes(':'))) throw notFound();
  const full = join(folder.path, name);
  const rel = [...folder.parts, name].join('/');
  if (insideAny(realPath(full), protectedTargets())) throw new HttpError(403, t().filesEdit.protectedPath);
  let existing: BigIntStats | undefined;
  try {
    existing = lstatSync(full, { bigint: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw notFound();
  }
  if (existing) {
    if (existing.isSymbolicLink()) throw new HttpError(403, t().filesEdit.link);
    if (existing.isDirectory()) throw new HttpError(409, t().filesEdit.isFolder(name));
    if (!existing.isFile() || withheldFileKeys().has(fileKey(existing)) || hiddenNatively(realRoot, full)) throw notFound();
    if (!(Number(existing.mode) & 0o200)) throw new HttpError(403, t().filesEdit.readOnlyFile(name));
  }
  return { folder, name, full, rel, ...(existing ? { existing } : {}) };
}

/** The folder and the name a path inside the root names: '' and `..` name no file. */
function splitPath(rel: unknown): { parts: string[]; name: string } {
  if (typeof rel !== 'string' || rel.includes('\0')) throw new HttpError(400, t().invalidField('path'));
  const clean = askedPath(rel);
  if (/^[A-Za-z]:/.test(clean)) throw notFound();
  const parts = clean.split('/').filter(Boolean);
  const name = parts.pop();
  if (!name || name === '..') throw notFound();
  return { parts, name };
}

/** What a name's problem is called, for the user. */
function nameRefusal(name: string): HttpError | undefined {
  const problem = fileNameProblem(name);
  return problem ? new HttpError(400, t().filesEdit.badName(name, problem)) : undefined;
}

/**
 * The bytes of a regular file as they are now, read without following a link, when it is no more than
 * an editable text file may be; null when it is larger, or no longer the file `st` describes.
 */
function readCurrent(full: string, st: BigIntStats): Buffer | null {
  if (Number(st.size) > FILE_EDIT_LIMITS.maxEditBytes) return null;
  let fd: number;
  try {
    fd = openSync(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch {
    return null; // gone, or a link now
  }
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || fileKey(opened) !== fileKey(st) || Number(opened.size) > FILE_EDIT_LIMITS.maxEditBytes) return null;
    const buf = Buffer.alloc(Number(opened.size));
    let read = 0;
    while (read < buf.length) {
      const n = readSync(fd, buf, read, buf.length - read, read);
      if (n === 0) return null;
      read += n;
    }
    return buf;
  } finally {
    closeSync(fd);
  }
}

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

/**
 * The bytes to save for `text` over a file that holds `current`: its line breaks kept (CRLF, when most
 * of them are and the text has none, as a browser's text box gives every line break as LF) and its
 * byte order mark (which the preview leaves out of its text).
 */
export function keepTextFormat(current: Buffer, text: string): Buffer {
  const old = current.toString('utf8');
  const crlf = old.match(/\r\n/g)?.length ?? 0;
  const lf = old.match(/(?<!\r)\n/g)?.length ?? 0;
  const out = crlf > 0 && crlf >= lf && !text.includes('\r') ? text.replace(/\n/g, '\r\n') : text;
  const bytes = Buffer.from(out, 'utf8');
  return current.subarray(0, 3).equals(BOM) && !out.startsWith('\uFEFF') ? Buffer.concat([BOM, bytes]) : bytes;
}

/**
 * Writes `bytes` as `target`'s file at once: into a temporary file beside it, made new (never an
 * existing file or a link), with the file's permission bits (a new file's as the system makes them),
 * then renamed over it, which replaces a name and never writes through one (a hard link elsewhere keeps
 * the old contents). Refused (409) when the folder moved or became a link meanwhile.
 */
function writeAtomically(realRoot: string, target: Target, bytes: Uint8Array): FileWritten {
  const { folder, existing } = target;
  const tmp = join(folder.path, `.relay-${randomBytes(6).toString('hex')}.tmp`);
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  let fd: number | undefined;
  try {
    fd = openSync(tmp, flags, existing ? 0o600 : 0o666);
    writeFileSync(fd, bytes);
    if (existing) fchmodSync(fd, Number(existing.mode) & 0o777);
    fsyncSync(fd);
    const written = fileKey(fstatSync(fd, { bigint: true }));
    closeSync(fd);
    fd = undefined;
    // Nothing moved meanwhile: the folder is the one checked, reached through no link, and the
    // temporary file the one written.
    const again = openFolder(realRoot, folder.parts);
    if (again.key !== folder.key || fileKey(lstatSync(tmp, { bigint: true })) !== written) throw new HttpError(409, t().filesEdit.moved);
    renameSync(tmp, target.full);
  } catch (err) {
    if (fd !== undefined) closeSync(fd);
    try {
      unlinkSync(tmp);
    } catch {
      /* not made, or renamed already */
    }
    if (err instanceof HttpError) throw err;
    // EBUSY or EPERM on Windows: another program has the file open and does not share it.
    throw new HttpError(409, t().filesEdit.cannotWrite(target.name, (err as NodeJS.ErrnoException).code ?? (err as Error).message));
  }
  const st = lstatSync(target.full, { bigint: true });
  return { path: target.rel, size: Number(st.size), mtime: Number(st.mtimeMs), version: fileVersion(bytes) };
}

/**
 * Saves `text` as the file `rel` names in `root`: over the file as it was loaded (`version`, from its
 * preview; 409 `FILE_CHANGED` when it is not the same any more, or gone), or as a new file (`version`
 * null; 409 `FILE_EXISTS` when one is there), keeping its line breaks and byte order mark. Text only: no
 * NUL, no lone surrogate, at most `FILE_EDIT_LIMITS.maxEditBytes` (413).
 */
export function saveText(root: string, rel: unknown, text: unknown, version: unknown): FileWritten {
  if (typeof text !== 'string') throw new HttpError(400, t().invalidField('text'));
  if (version !== null && typeof version !== 'string') throw new HttpError(400, t().invalidField('version'));
  if (text.includes('\0') || hasLoneSurrogate(text)) throw new HttpError(400, t().filesEdit.notText);
  const tooLarge = () => new HttpError(413, t().filesEdit.textTooLarge(FILE_EDIT_LIMITS.maxEditBytes / 1024));
  if (Buffer.byteLength(text, 'utf8') > FILE_EDIT_LIMITS.maxEditBytes) throw tooLarge();
  const { parts, name } = splitPath(rel);
  const bad = version === null && nameRefusal(name);
  if (bad) throw bad;
  const realRoot = realRootOf(root);
  const folder = openFolder(realRoot, parts);
  const target = targetIn(realRoot, folder, name);
  let bytes: Buffer;
  if (version === null) {
    if (target.existing) throw new HttpError(409, t().filesEdit.exists(name), FILE_EXISTS, [target.rel]);
    bytes = Buffer.from(text, 'utf8');
  } else {
    const current = target.existing ? readCurrent(target.full, target.existing) : null;
    if (!current || !editableText(current) || fileVersion(current) !== version) {
      throw new HttpError(409, target.existing ? t().filesEdit.changed(name) : t().filesEdit.gone(name), FILE_CHANGED);
    }
    bytes = keepTextFormat(current, text);
  }
  if (bytes.length > FILE_EDIT_LIMITS.maxEditBytes) throw tooLarge();
  return writeAtomically(realRoot, target, bytes);
}

/**
 * Splits a relative subfolder path inside `dir` (separated with `/`): absent or empty is `[]` (unless
 * `required`). Refuses `\`, leading/trailing/empty segments, more than `maxUploadDepth` levels, or any
 * segment `fileNameProblem` refuses (400).
 */
function parseSubdir(subdir: unknown, field: 'subdir' | 'path', required: boolean): string[] {
  if (subdir === undefined || subdir === '') {
    if (required) throw new HttpError(400, t().invalidField(field));
    return [];
  }
  if (
    typeof subdir !== 'string' ||
    subdir.includes('\0') ||
    subdir.includes('\\') ||
    subdir.startsWith('/') ||
    subdir.endsWith('/') ||
    subdir.includes('//')
  ) {
    throw new HttpError(400, t().invalidField(field));
  }
  const parts = subdir.split('/');
  if (parts.length > FILE_EDIT_LIMITS.maxUploadDepth) {
    throw new HttpError(400, t().filesEdit.tooDeep(FILE_EDIT_LIMITS.maxUploadDepth));
  }
  for (const part of parts) {
    const bad = nameRefusal(part);
    if (bad) throw bad;
    if (process.platform === 'win32' && part.includes(':')) throw notFound();
  }
  return parts;
}

/**
 * Ensures the subfolders `subParts` exist under `base` inside `realRoot`, checking every existing part
 * and every protected path before creating anything: never through a link (403), never over a file
 * (409, or 404 for a withheld file), never into a protected target (403). Missing folders are created
 * one level at a time and re-checked.
 */
function ensureSubfolders(realRoot: string, base: Folder, subParts: string[], finalFile?: string): { folder: Folder; created: boolean } {
  if (!subParts.length) return { folder: base, created: false };
  const guarded = protectedTargets();
  const locked = withheldFileKeys();
  let at = base.path;
  let firstMissing = subParts.length;
  for (let i = 0; i < subParts.length; i++) {
    const part = subParts[i]!;
    at = join(at, part);
    if (insideAny(realPath(at), guarded)) throw new HttpError(403, t().filesEdit.protectedPath);
    if (firstMissing === subParts.length) {
      let st: BigIntStats;
      try {
        st = lstatSync(at, { bigint: true });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          firstMissing = i;
          continue;
        }
        throw notFound();
      }
      if (st.isSymbolicLink()) throw new HttpError(403, t().filesEdit.link);
      if (!st.isDirectory()) {
        if (locked.has(fileKey(st)) || hiddenNatively(realRoot, at)) throw notFound();
        throw new HttpError(409, t().filesEdit.isFile(part));
      }
      if (hiddenNatively(realRoot, at)) throw notFound();
    }
  }
  if (finalFile !== undefined && insideAny(realPath(join(at, finalFile)), guarded)) {
    throw new HttpError(403, t().filesEdit.protectedPath);
  }
  if (firstMissing < subParts.length) {
    let cur = join(base.path, ...subParts.slice(0, firstMissing));
    for (let i = firstMissing; i < subParts.length; i++) {
      const part = subParts[i]!;
      cur = join(cur, part);
      try {
        mkdirSync(cur);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== 'EEXIST') {
          throw new HttpError(409, t().filesEdit.cannotWrite(part, code ?? (err as Error).message));
        }
      }
      const st = lstatSync(cur, { bigint: true });
      if (st.isSymbolicLink()) throw new HttpError(403, t().filesEdit.link);
      if (!st.isDirectory()) {
        if (locked.has(fileKey(st)) || hiddenNatively(realRoot, cur)) throw notFound();
        throw new HttpError(409, t().filesEdit.isFile(part));
      }
      if (hiddenNatively(realRoot, cur)) throw notFound();
      if (insideAny(realPath(cur), guarded)) throw new HttpError(403, t().filesEdit.protectedPath);
    }
  }
  return { folder: openFolder(realRoot, [...base.parts, ...subParts]), created: firstMissing < subParts.length };
}

/**
 * Writes an uploaded file (`data`, base64) into the folder `dir` names in `root` (and optional relative
 * `subdir` inside `dir`, created as needed for folder uploads), as `name`: a name any system takes
 * (`fileNameProblem`, 400), at most `FILE_EDIT_LIMITS.maxUploadBytes` (413). A file of that name is
 * replaced only with `replace`, which the user agreed to (409 `FILE_EXISTS` otherwise).
 */
export function uploadFile(root: string, dir: unknown, name: unknown, data: unknown, replace: boolean, subdir?: unknown): FileWritten {
  if (typeof name !== 'string') throw new HttpError(400, t().invalidField('name'));
  if (typeof data !== 'string') throw new HttpError(400, t().invalidField('data'));
  if (typeof dir !== 'string' || dir.includes('\0')) throw new HttpError(400, t().invalidField('dir'));
  const subParts = parseSubdir(subdir, 'subdir', false);
  const bad = nameRefusal(name);
  if (bad) throw bad;
  const max = FILE_EDIT_LIMITS.maxUploadBytes;
  const tooLarge = () => new HttpError(413, t().filesEdit.uploadTooLarge(name, max / 1024 / 1024));
  // Base64 takes 4 characters for 3 bytes: the length tells before anything is decoded.
  if (data.length > Math.ceil(max / 3) * 4 + 4) throw tooLarge();
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > max) throw tooLarge();
  const clean = askedPath(dir);
  if (/^[A-Za-z]:/.test(clean)) throw notFound();
  const realRoot = realRootOf(root);
  const base = openFolder(realRoot, clean.split('/').filter(Boolean));
  const { folder } = ensureSubfolders(realRoot, base, subParts, name);
  const target = targetIn(realRoot, folder, name);
  if (target.existing && !replace) throw new HttpError(409, t().filesEdit.exists(name), FILE_EXISTS, [target.rel]);
  return writeAtomically(realRoot, target, bytes);
}

/**
 * Ensures the relative folder `path` exists inside `dir` in `root`, creating any missing parents one at
 * a time (for empty folders in a folder upload). Refuses symlinks (403), existing files of that name
 * (409), protected targets (403), `.git` or invalid names (400), and missing `dir` (404).
 */
export function createFolder(root: string, dir: unknown, path: unknown): FileFolderCreated {
  if (typeof dir !== 'string' || dir.includes('\0')) throw new HttpError(400, t().invalidField('dir'));
  const subParts = parseSubdir(path, 'path', true);
  const clean = askedPath(dir);
  if (/^[A-Za-z]:/.test(clean)) throw notFound();
  const realRoot = realRootOf(root);
  const base = openFolder(realRoot, clean.split('/').filter(Boolean));
  const { folder, created } = ensureSubfolders(realRoot, base, subParts);
  return { path: folder.parts.join('/'), created };
}

/**
 * The name `name` (whose `lstat` is `st`) is listed under in `folder`: itself when the folder lists it
 * so, else the one it lists for that file or folder (on a file system that ignores letter case or
 * Unicode form, and on Windows by its short name, `GIT~1`), found by its device and inode; undefined
 * when none is.
 */
function listedName(folder: string, name: string, st: BigIntStats): string | undefined {
  const names = readdirSync(folder);
  if (names.includes(name)) return name;
  const key = fileKey(st);
  return names.find((n) => {
    try {
      return fileKey(lstatSync(join(folder, n), { bigint: true })) === key;
    } catch {
      return false;
    }
  });
}

/**
 * Deletes the file or folder `rel` names in `root`, never the root itself: the name itself, reached
 * through no link (a link is removed as a link, never what it leads to), not `.git` nor anything in it
 * (404, as browsing has it), not a file the server withholds (404), nothing Harness Relay protects nor a
 * folder that holds such a place (403), each compared by the place as the disk spells it. The checks
 * run at once; then `hold()` holds the folder it is in (`Orchestrator.holdForFiles()`: no run starts
 * writing there) while it is removed without blocking the server (`fs.promises.rm`, which removes a
 * link it finds as a link), and lets it go after. A folder that could be deleted only in part (a file
 * another program holds open on Windows) is a 409 that says so.
 */
/**
 * Removes a directory tree bottom-up while verifying at every level that directories are real
 * directories (never symlinks) and keeping their inode identity pinned against `O_DIRECTORY | O_NOFOLLOW`
 * on POSIX (with `lstat` verification on Windows). Symlinks inside the tree are unlinked as links
 * without following them, and partial failures leave the remaining subtree at its original path.
 */
async function removeDirSafe(dir: string, expectedKey: string): Promise<void> {
  const dirFlags = constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0);
  if (process.platform !== 'win32') {
    const fh = await open(dir, dirFlags);
    try {
      const st = await fh.stat({ bigint: true });
      if (!st.isDirectory() || fileKey(st) !== expectedKey) {
        throw Object.assign(new Error('Directory changed during delete'), { code: 'ELOOP' });
      }
    } finally {
      // Close before recursing into subdirectories so deep trees never exhaust process FDs.
      await fh.close().catch(() => {});
    }
  } else {
    const st = await lstat(dir, { bigint: true });
    if (st.isSymbolicLink() || !st.isDirectory() || fileKey(st) !== expectedKey) {
      throw Object.assign(new Error('Directory changed during delete'), { code: 'ELOOP' });
    }
  }
  const verifyDir = async () => {
    const cur = await lstat(dir, { bigint: true });
    if (cur.isSymbolicLink() || !cur.isDirectory() || fileKey(cur) !== expectedKey) {
      throw Object.assign(new Error('Directory changed during delete'), { code: 'ELOOP' });
    }
  };
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const child = join(dir, entry.name);
    const cst = await lstat(child, { bigint: true });
    if (cst.isSymbolicLink() || !cst.isDirectory()) {
      await verifyDir();
      await unlink(child);
    } else {
      await removeDirSafe(child, fileKey(cst));
    }
  }
  await verifyDir();
  for (let attempt = 0; ; attempt++) {
    try {
      await rmdir(dir);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (process.platform === 'win32' && (code === 'EBUSY' || code === 'EPERM') && attempt < 2) {
        await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
        await verifyDir();
        continue;
      }
      throw err;
    }
  }
}

export function deletePath(root: string, rel: unknown, hold: (folder: string) => () => void = () => () => {}): Promise<FileDeleted> {
  const { parts, name } = splitPath(rel);
  if (isGit(name) || (process.platform === 'win32' && name.includes(':'))) throw notFound();
  const realRoot = realRootOf(root);
  const folder = openFolder(realRoot, parts);
  const full = join(folder.path, name);
  let st: BigIntStats;
  try {
    st = lstatSync(full, { bigint: true });
  } catch {
    throw notFound();
  }
  // The name the folder lists it under (a short name `GIT~1` names `.git` too). A link's own place is
  // checked, never where it leads (`hiddenNatively()` would follow it).
  const listed = listedName(folder.path, name, st);
  if (!listed || isGit(listed) || withheldFileKeys().has(fileKey(st)) || (!st.isSymbolicLink() && hiddenNatively(realRoot, full))) {
    throw notFound();
  }
  const kind = st.isDirectory() ? 'dir' : 'file';
  // The place itself as the disk spells it (a link's own, not where it leads) inside a protected one,
  // or one inside it.
  const guarded = protectedTargets();
  const self = st.isSymbolicLink() ? join(realPath(folder.path), listed) : realPath(full);
  if (insideAny(self, guarded) || (kind === 'dir' && guarded.some((p) => insideAny(p, [self])))) {
    throw new HttpError(403, t().filesEdit.protectedDelete);
  }
  // Spelled as runs lock their folders (`realpathSync`, as the root is here), so that a run's lock and this hold meet.
  const release = hold(folder.path);
  const removal = kind === 'dir' ? removeDirSafe(full, fileKey(st)) : unlink(full);
  return removal.then(
    () => {
      release();
      return { path: [...parts, name].join('/'), kind };
    },
    (err: unknown) => {
      release();
      throw new HttpError(409, t().filesEdit.cannotDelete(name, (err as NodeJS.ErrnoException).code ?? (err as Error).message));
    },
  );
}
