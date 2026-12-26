import { randomUUID } from 'node:crypto';
import { constants, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { cp, lstat, mkdir, open, unlink } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { cutName, isWindowsDevice, pathClash } from '../shared/fileNames';
import type { ChatMessage, MessagePart } from '../shared/types';
import { ATTACHMENT_LIMITS, FOLDER_MIME_TYPE, isFolderAttachment, isInlineImage } from '../shared/types';
import { fileKey, withheldFileKeys } from './db';
import { HttpError } from './errors';
import { GENERATED_MEDIA_FILE_RE, GENERATED_MEDIA_SINGLE_RE } from './generatedMedia';
import { t } from './i18n';
import { projectAskAttachmentsRoot, workspaceAskAttachmentsRoot } from './protect';
import { DATA_DIR } from './settings';

/** A file the user attached, as the browser sends it, or a folder (`files` in place of `data`). */
export interface AttachmentUpload {
  name?: unknown;
  mimeType?: unknown;
  /** Base64 contents. */
  data?: unknown;
  /** A folder's files: each one's path in it (with `/`) and its base64 contents (`data`). */
  files?: unknown;
}

export type AttachmentPart = Extract<MessagePart, { type: 'attachment' }>;

/**
 * Files of one conversation: data/attachments/<conversation>/<attachment id>/<file name>, and a
 * folder's as data/attachments/<conversation>/<attachment id>/<folder name>/<its paths>.
 */
export function attachmentsDir(convId: string): string {
  return join(DATA_DIR, 'attachments', convId);
}

/**
 * Isolated root for a conversation's private side follow-up attachments: kept outside `attachmentsDir(convId)`
 * so main-chat turns and teammates can never list or read files uploaded in a private side follow-up.
 */
export function sideAttachmentsRoot(convId: string): string {
  return join(DATA_DIR, 'attachments', `${convId}.side`);
}

/** Attachments directory for one private side follow-up thread. */
export function sideAttachmentsDir(convId: string, threadId: string): string {
  return join(sideAttachmentsRoot(convId), threadId);
}

export function sideAttachmentPath(convId: string, threadId: string, a: Pick<AttachmentPart, 'id' | 'name'>): string {
  return join(sideAttachmentsDir(convId, threadId), a.id, safeFileName(a.name));
}

/**
 * Isolated attachments folder for global Ask-the-Lead user uploads (`DATA_DIR/attachments/workspace-ask`).
 * Denied in `protectedReads()` for every run except Ask-the-Lead runs with user uploads.
 */
export function workspaceAskAttachmentsDir(): string {
  return workspaceAskAttachmentsRoot(DATA_DIR);
}

export function workspaceAskAttachmentPath(a: Pick<AttachmentPart, 'id' | 'name'>): string {
  return join(workspaceAskAttachmentsDir(), a.id, safeFileName(a.name));
}

/**
 * Per-project isolated attachments folder for Ask-the-Project user uploads (`DATA_DIR/attachments/project-ask/<groupId>`).
 * The root `projectAskAttachmentsRoot()` is unconditionally denied in `protectedReads()` for every run;
 * authorized Ask-the-Project runs only read per-run staged copies inside an isolated binary-tree slot.
 */
export function projectAskProjectAttachmentsDir(groupId: string): string {
  return join(projectAskAttachmentsRoot(DATA_DIR), groupId);
}

/** Per-thread isolated attachments folder for one Ask-the-Project thread (`DATA_DIR/attachments/project-ask/<groupId>/<askId>`). */
export function projectAskAttachmentsDir(groupId: string, askId: string): string {
  return join(projectAskProjectAttachmentsDir(groupId), askId);
}

export function projectAskAttachmentPath(groupId: string, askId: string, a: Pick<AttachmentPart, 'id' | 'name'>): string {
  return join(projectAskAttachmentsDir(groupId, askId), a.id, safeFileName(a.name));
}

/** A file name that is safe to put on disk (no directories, no control characters). */
export function safeFileName(name: string): string {
  const clean = basename(name.replace(/\\/g, '/'))
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120);
  return clean || 'file';
}

/**
 * The name an attached file or folder is kept under (`AttachmentPart.name`): `safeFileName`'s, without
 * the dots and whitespace (of any kind) it starts or ends with, at most 255 bytes in UTF-8 (`cutName`,
 * its extension kept), never a Windows device name, and one `safeFileName` leaves as it is, so that what
 * `attachmentPath` puts on disk is this very name (`safeFileName` itself stays as it was: names kept
 * before stay where they are). A round only takes characters away (or puts `_` before a device name,
 * once), so it settles in a few.
 */
function uploadName(name: string): string {
  const step = (n: string) => {
    const safe = safeFileName(n).replace(/^[\s.]+|[\s.]+$/gu, '') || 'file';
    return cutName(isWindowsDevice(safe) ? `_${safe}` : safe);
  };
  let current = step(name);
  for (let next = step(current); next !== current; next = step(current)) current = next;
  return current;
}

/**
 * One name on a path inside an attached folder, safe to put on disk on any system: no separator,
 * control or reserved character, nothing a Windows name cannot end with (dots, spaces), so never `.`
 * or `..`; no Windows device name; at most 255 bytes in UTF-8 (`cutName`, its extension kept). A
 * leading dot stays (`.gitignore`), unlike an attached file's own name. Made safe again, it stays as it is.
 */
function safeSegment(name: string): string {
  // Without the whitespace around it (any: `trim()` takes a no-break space too) and the dots and
  // whitespace it ends in, cut: what is left has none of them to lose, so made safe again it is the same.
  const fit = (n: string) =>
    cutName(n.trim())
      .replace(/(?<![\s.])[\s.]+$/u, '')
      .trim() || '_';
  const safe = fit(name.replace(/[\u0000-\u001f\u007f<>:"|?*\\]/g, '_'));
  // Checked once its trailing dots and spaces are gone (`con .` is `con` on Windows).
  return isWindowsDevice(safe) ? fit(`_${safe}`) : safe;
}

/**
 * Whether a name is git's own folder, in any letter case, without the whitespace around it or the dots
 * after it, and without format characters (zero-width ones, a BOM), which an HFS+ volume leaves out of
 * a name.
 */
const isGitName = (name: string) =>
  name
    .replace(/\p{Cf}/gu, '')
    .trim()
    .replace(/(?<![\s.])[\s.]+$/u, '')
    .toLowerCase() === '.git';

/** A path inside an attached folder made safe (`/` between its names, none of them empty), or undefined when it has none. */
export function folderFilePath(path: string): string | undefined {
  const names = path.split('/').filter(Boolean);
  return names.length ? names.map(safeSegment).join('/') : undefined;
}

export function attachmentPath(convId: string, a: Pick<AttachmentPart, 'id' | 'name'>): string {
  return join(attachmentsDir(convId), a.id, safeFileName(a.name));
}

/** A file of an attached folder: its path in it, with `/`. */
export interface FolderFileData {
  path: string;
  bytes: Uint8Array;
}

export interface AttachmentData {
  name: string;
  mimeType: string;
  /** A file's contents (none for a folder). */
  bytes: Uint8Array;
  /** A folder's files. */
  files?: FolderFileData[];
}

/** Validate the whole upload before writing any file. */
export function decodeAttachments(uploads: unknown): AttachmentData[] {
  if (uploads === undefined) return [];
  if (!Array.isArray(uploads)) throw new HttpError(400, t().badAttachment);
  if (uploads.length > ATTACHMENT_LIMITS.maxFiles) throw new HttpError(400, t().tooManyAttachments(ATTACHMENT_LIMITS.maxFiles));
  let total = 0;
  const decode = (data: string, name: string): Uint8Array => {
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length > ATTACHMENT_LIMITS.maxBytes) throw new HttpError(400, t().attachmentTooLarge(name, ATTACHMENT_LIMITS.maxBytes));
    total += bytes.length;
    if (total > ATTACHMENT_LIMITS.maxTotalBytes) throw new HttpError(400, t().attachmentsTooLarge(ATTACHMENT_LIMITS.maxTotalBytes));
    return bytes;
  };
  return uploads.map((u) => {
    if (u?.files !== undefined && typeof u.name === 'string') return decodeFolder(uploadName(u.name), u.files, decode);
    if (typeof u?.data !== 'string' || typeof u.name !== 'string') throw new HttpError(400, t().badAttachment);
    const name = uploadName(u.name);
    const bytes = decode(u.data, name);
    // A file is never taken for a folder.
    const mimeType =
      typeof u.mimeType === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(u.mimeType) && u.mimeType !== FOLDER_MIME_TYPE
        ? u.mimeType
        : 'application/octet-stream';
    return { name, mimeType, bytes };
  });
}

/**
 * An attached folder's files: at least one, at most `maxFolderFiles`, each path made safe and none
 * there twice, as the disk would take them (names that differ in letter case or Unicode form only are
 * one name on macOS and Windows: `pathClash`), nor a file where another's path has a folder. A file in
 * a `.git` folder is left out, as the browser leaves it out and a folder's ZIP file does: an agent's
 * git in the folder must not take a config it was sent.
 */
function decodeFolder(name: string, files: unknown, decode: (data: string, name: string) => Uint8Array): AttachmentData {
  if (!Array.isArray(files) || !files.length) throw new HttpError(400, t().badAttachment);
  if (files.length > ATTACHMENT_LIMITS.maxFolderFiles) {
    throw new HttpError(400, t().folderTooManyFiles(name, ATTACHMENT_LIMITS.maxFolderFiles));
  }
  const out: FolderFileData[] = [];
  for (const f of files as { path?: unknown; data?: unknown }[]) {
    if (typeof f?.path !== 'string' || typeof f.data !== 'string') throw new HttpError(400, t().badAttachment);
    const path = folderFilePath(f.path);
    if (!path) throw new HttpError(400, t().badAttachment);
    // As the disk will name it (made safe again, a path stays as it is).
    if (path.split('/').some(isGitName)) continue;
    out.push({ path, bytes: decode(f.data, `${name}/${path}`) });
  }
  if (!out.length) throw new HttpError(400, t().badAttachment);
  const clash = pathClash(out.map((f) => f.path));
  if (clash) throw new HttpError(400, t().folderSameName(name, clash));
  return { name, mimeType: FOLDER_MIME_TYPE, bytes: new Uint8Array(0), files: out };
}

/**
 * Whether this disk takes every name of the folders in `files` (an automation's, which each run writes
 * out later): their paths written as empty files where a run writes them (`attachmentPath()`), in a
 * folder of the attachments named as long as a conversation's (`check-` and 30 hex digits: a UUID's
 * length), then removed. A name or path it refuses (too long for its file system, two it takes for one)
 * is a 400 now, not at each run.
 */
export function checkFolderNames(files: AttachmentData[]): void {
  const folders = files.filter((f) => f.files);
  if (!folders.length) return;
  const check = `check-${randomUUID().replace(/-/g, '').slice(0, 30)}`;
  try {
    for (const f of folders) {
      const part = { id: randomUUID(), name: f.name };
      mkdirSync(join(attachmentsDir(check), part.id), { recursive: true });
      const empty = f.files!.map((file) => ({ path: file.path, bytes: new Uint8Array(0) }));
      writeFolder(attachmentPath(check, part), f.name, empty);
    }
  } finally {
    rmSync(attachmentsDir(check), { recursive: true, force: true });
  }
}

/** Write a folder's files under `root`, which must not be there yet: folders `0700`, files `0600`. */
function writeFolder(root: string, folder: string, files: FolderFileData[]): void {
  try {
    mkdirSync(root, { mode: 0o700 });
  } catch (err) {
    // The folder's own name, too long for this disk where it goes.
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENAMETOOLONG' || code === 'EINVAL' || code === 'EILSEQ') throw new HttpError(400, t().folderBadName(folder, folder));
    throw err;
  }
  for (const f of files) {
    const path = folderFilePath(f.path);
    if (!path) throw new HttpError(400, t().badAttachment);
    // What is written is checked as written: never a file in a `.git` folder.
    if (path.split('/').some(isGitName)) continue;
    const to = join(root, ...path.split('/'));
    try {
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      writeFileSync(to, f.bytes, { mode: 0o600, flag: 'wx' });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      // Two names this disk takes for one (a letter case or Unicode form the check did not see as one).
      if (code === 'EEXIST' || code === 'ENOTDIR' || code === 'EISDIR') throw new HttpError(400, t().folderSameName(folder, path));
      // A name or path this file system does not take.
      if (code === 'ENAMETOOLONG' || code === 'EINVAL' || code === 'EILSEQ' || code === 'ENOENT') {
        throw new HttpError(400, t().folderBadName(folder, path));
      }
      throw err;
    }
  }
}

/** Give each message its own files, including when several runs use the same automation. */
export function writeAttachments(convId: string, files: Iterable<AttachmentData>): AttachmentPart[] {
  return writeAttachmentsIn(attachmentsDir(convId), files);
}

/** Write each upload in a separate directory, also when names repeat. */
export function writeAttachmentsIn(dir: string, files: Iterable<AttachmentData>): AttachmentPart[] {
  const parts: AttachmentPart[] = [];
  try {
    for (const f of files) {
      const part: AttachmentPart = f.files
        ? {
            type: 'attachment',
            id: randomUUID(),
            name: f.name,
            mimeType: FOLDER_MIME_TYPE,
            size: f.files.reduce((n, file) => n + file.bytes.length, 0),
            files: f.files.length,
          }
        : { type: 'attachment', id: randomUUID(), name: f.name, mimeType: f.mimeType, size: f.bytes.length };
      if (!parts.length) mkdirSync(dir, { recursive: true, mode: 0o700 });
      const parent = join(dir, part.id);
      mkdirSync(parent, { mode: 0o700 });
      parts.push(part);
      const path = join(parent, safeFileName(part.name));
      if (f.files) writeFolder(path, f.name, f.files);
      else writeFileSync(path, f.bytes, { mode: 0o600, flag: 'wx' });
    }
    return parts;
  } catch (err) {
    for (const part of parts) rmSync(join(dir, part.id), { recursive: true, force: true });
    throw err;
  }
}

export function saveAttachments(convId: string, uploads: AttachmentUpload[] | undefined): AttachmentPart[] {
  return writeAttachments(convId, decodeAttachments(uploads));
}

/**
 * Copies a single regular file without following symlinks and without touching withheld server
 * files (`relay.db`, `secrets.key`, `server.lock`). Returns false when `src` is missing, is a link
 * or non-regular file (FIFO, folder), or refers to a withheld file.
 */
async function copyRegularNoFollow(src: string, dst: string): Promise<boolean> {
  let srcFh: Awaited<ReturnType<typeof open>> | undefined;
  let dstFh: Awaited<ReturnType<typeof open>> | undefined;
  let created = false;
  try {
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    try {
      srcFh = await open(src, flags);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ELOOP' || code === 'ENXIO' || code === 'EISDIR') return false;
      throw err;
    }
    const st = await srcFh.stat({ bigint: true });
    if (!st.isFile() || withheldFileKeys().has(fileKey(st))) return false;
    if (!constants.O_NOFOLLOW) {
      const ls = await lstat(src, { bigint: true });
      if (ls.isSymbolicLink() || !ls.isFile() || ls.dev !== st.dev || ls.ino !== st.ino) return false;
    }
    const outFlags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
    dstFh = await open(dst, outFlags, 0o600);
    created = true;
    const buf = Buffer.allocUnsafe(64 * 1024);
    for (;;) {
      const { bytesRead } = await srcFh.read(buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      let off = 0;
      while (off < bytesRead) {
        const { bytesWritten } = await dstFh.write(buf, off, bytesRead - off);
        off += bytesWritten;
      }
    }
    if (process.platform !== 'win32') await dstFh.chmod(0o600);
    return true;
  } catch (err) {
    if (created) await unlink(dst).catch(() => {});
    throw err;
  } finally {
    await dstFh?.close().catch(() => {});
    await srcFh?.close().catch(() => {});
  }
}

/** Whether `dir` exists and is a real directory (not a symbolic link). */
async function isRealDirectory(dir: string): Promise<boolean> {
  try {
    const st = await lstat(dir);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Copy attached files (and folders) of one conversation to another (a branch of it): never follows
 * symlinks (an edit-mode agent may write in `attachmentsDir`), and skips missing or non-regular
 * entries.
 */
export async function copyAttachments(fromConvId: string, toConvId: string, parts: AttachmentPart[]): Promise<void> {
  const fromRoot = attachmentsDir(fromConvId);
  if (!(await isRealDirectory(fromRoot))) return;
  for (const p of parts) {
    const srcPartDir = join(fromRoot, p.id);
    if (!(await isRealDirectory(srcPartDir))) continue;
    await mkdir(join(attachmentsDir(toConvId), p.id), { recursive: true, mode: 0o700 });
    const src = attachmentPath(fromConvId, p);
    const to = attachmentPath(toConvId, p);
    if (isFolderAttachment(p)) {
      if (!(await isRealDirectory(src))) continue;
      try {
        // Its folders and files keep their modes (0700, 0600); a link is copied as a link, never followed.
        await cp(src, to, { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
      continue;
    }
    await copyRegularNoFollow(src, to);
  }
}

/**
 * The files of one conversation's folder its copied replies show by their path or bare name there
 * (the browser's screenshots, `browser-<time>.png`, and persisted agent-generated media,
 * `generated-<16 hex>.<ext>`, which no attachment part names), copied to the branch's folder; any
 * absolute path to the source folder is updated to the branch's folder so the branch shows them as
 * the conversation did, and keeps them if the original conversation is deleted.
 */
export async function copyShownFiles(fromConvId: string, toConvId: string, messages: ChatMessage[]): Promise<void> {
  const fromDir = attachmentsDir(fromConvId);
  const from = fromDir + sep;
  const to = attachmentsDir(toConvId) + sep;
  const texts = messages.flatMap((m) => m.parts.filter((p): p is Extract<MessagePart, { type: 'text' }> => p.type === 'text'));
  const names = new Set<string>();
  for (const p of texts) {
    for (let i = p.text.indexOf(from); i >= 0; i = p.text.indexOf(from, i + from.length)) {
      const name = /^browser-[A-Za-z0-9-]+\.png/.exec(p.text.slice(i + from.length))?.[0];
      if (name) names.add(name);
    }
    for (const m of p.text.matchAll(new RegExp(GENERATED_MEDIA_FILE_RE.source, 'g'))) {
      names.add(m[0]);
    }
  }
  if (names.size && (await isRealDirectory(fromDir))) {
    await mkdir(to, { recursive: true, mode: 0o700 });
    for (const name of names) await copyRegularNoFollow(from + name, to + name);
  }
  for (const p of texts) if (p.text.includes(from)) p.text = p.text.split(from).join(to);
}

/**
 * Removes a path inside `DATA_DIR/attachments` safely: if it is a symbolic link, unlinks the link
 * itself; if it is a directory or file inside an agent-writable attachments folder, atomically
 * renames it out into `DATA_DIR/attachments/.removing-<uuid>` (server-only parent) before calling
 * `rmSync`, closing any concurrent recursive-delete symlink race.
 */
function safeRemoveAttachmentTree(target: string): void {
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(target);
  } catch {
    return;
  }
  if (st.isSymbolicLink()) {
    try {
      unlinkSync(target);
    } catch {
      /* gone */
    }
    return;
  }
  const quarantineRoot = join(DATA_DIR, 'attachments');
  const staged = join(quarantineRoot, `.removing-${randomUUID()}`);
  try {
    mkdirSync(quarantineRoot, { recursive: true, mode: 0o700 });
    renameSync(target, staged);
    rmSync(staged, { recursive: true, force: true });
  } catch {
    // Re-check lstat before any fallback removal so a symlink swapped in cannot be traversed.
    try {
      const cur = lstatSync(target);
      if (cur.isSymbolicLink()) unlinkSync(target);
      else rmSync(target, { recursive: true, force: true });
    } catch {
      /* gone or unremovable */
    }
  }
}

export function removeAttachments(convId: string, parts?: AttachmentPart[]): void {
  const root = attachmentsDir(convId);
  if (!parts) {
    safeRemoveAttachmentTree(root);
    safeRemoveAttachmentTree(sideAttachmentsRoot(convId));
    return;
  }
  if (!isRealDirectory(root)) return;
  for (const p of parts) safeRemoveAttachmentTree(join(root, p.id));
}

export function removeSideAttachments(convId: string, threadId?: string, parts?: AttachmentPart[]): void {
  if (parts) {
    if (!threadId) return;
    const root = sideAttachmentsDir(convId, threadId);
    if (!isRealDirectory(root)) return;
    for (const p of parts) safeRemoveAttachmentTree(join(root, p.id));
    return;
  }
  safeRemoveAttachmentTree(threadId ? sideAttachmentsDir(convId, threadId) : sideAttachmentsRoot(convId));
}

function isRealDirectorySync(dir: string): boolean {
  try {
    const st = lstatSync(dir);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Removes user-uploaded attachments from global Ask-the-Lead. When `parts` is omitted (e.g. Clear),
 * removes all children inside `workspaceAskAttachmentsDir()` while keeping the root directory itself
 * so running sandboxes denying that directory inode keep denying it.
 */
export function removeWorkspaceAskAttachments(parts?: AttachmentPart[]): void {
  const root = workspaceAskAttachmentsDir();
  if (!isRealDirectorySync(root)) return;
  if (parts) {
    for (const p of parts) safeRemoveAttachmentTree(join(root, p.id));
    return;
  }
  try {
    for (const entry of readdirSync(root)) {
      safeRemoveAttachmentTree(join(root, entry));
    }
  } catch {
    /* best effort */
  }
}

/**
 * Removes user-uploaded attachments for Ask-the-Project safely while keeping `projectAskAttachmentsRoot()`
 * itself intact so running sandboxes denying that root inode keep denying it.
 * - With `askId` and `parts`: removes only the listed attachment directories in that thread.
 * - With `askId` only: removes that single thread's attachment directory.
 * - With `groupId` only (project deleted or demoted): removes that project's attachment directory.
 */
export function removeProjectAskAttachments(groupId: string, askId?: string, parts?: AttachmentPart[]): void {
  if (parts) {
    if (!askId) return;
    const root = projectAskAttachmentsDir(groupId, askId);
    if (!isRealDirectorySync(root)) return;
    for (const p of parts) safeRemoveAttachmentTree(join(root, p.id));
    return;
  }
  const target = askId ? projectAskAttachmentsDir(groupId, askId) : projectAskProjectAttachmentsDir(groupId);
  safeRemoveAttachmentTree(target);
}

/**
 * Stages a read-only copy of ONLY the listed Ask-the-Project attachments for `(groupId, askId)` into
 * a per-run isolated slot directory (`targetDir`). Never follows symlinks and skips missing entries.
 */
export async function stageProjectAskAttachments(
  groupId: string,
  askId: string,
  targetDir: string,
  parts: readonly AttachmentPart[],
): Promise<void> {
  const fromRoot = projectAskAttachmentsDir(groupId, askId);
  if (!(await isRealDirectory(fromRoot))) return;
  const seen = new Set<string>();
  for (const p of parts) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    const srcPartDir = join(fromRoot, p.id);
    if (!(await isRealDirectory(srcPartDir))) continue;
    const dstPartDir = join(targetDir, p.id);
    await mkdir(dstPartDir, { recursive: true, mode: 0o700 });
    const src = projectAskAttachmentPath(groupId, askId, p);
    const dst = join(dstPartDir, safeFileName(p.name));
    if (isFolderAttachment(p)) {
      if (!(await isRealDirectory(src))) continue;
      try {
        await cp(src, dst, { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
      continue;
    }
    await copyRegularNoFollow(src, dst);
  }
}

/** Removes specific server-generated media files (`generated-<16 hex>.<ext>`) from one side follow-up thread's folder. */
export function removeSideGeneratedMedia(convId: string, threadId: string, filenames: Iterable<string>): void {
  const dir = sideAttachmentsDir(convId, threadId);
  for (const name of filenames) {
    if (!GENERATED_MEDIA_SINGLE_RE.test(name)) continue;
    try {
      rmSync(join(dir, name), { force: true });
    } catch {
      /* best effort */
    }
  }
}

/** Images an agent can be shown directly (in the formats every CLI accepts). */
export function imageInputs(convId: string, parts: AttachmentPart[]): { path: string; mimeType: string }[] {
  return parts.filter((p) => isInlineImage(p.mimeType)).map((p) => ({ path: attachmentPath(convId, p), mimeType: p.mimeType }));
}

export function sideImageInputs(convId: string, threadId: string, parts: AttachmentPart[]): { path: string; mimeType: string }[] {
  return parts
    .filter((p) => isInlineImage(p.mimeType))
    .map((p) => ({ path: sideAttachmentPath(convId, threadId, p), mimeType: p.mimeType }));
}

export function workspaceAskImageInputs(parts: AttachmentPart[]): { path: string; mimeType: string }[] {
  return parts.filter((p) => isInlineImage(p.mimeType)).map((p) => ({ path: workspaceAskAttachmentPath(p), mimeType: p.mimeType }));
}

export { isInlineImage };
