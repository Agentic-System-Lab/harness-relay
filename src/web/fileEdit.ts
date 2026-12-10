// The Files panel's editing and uploading, without the DOM: what can be edited, what a text box holds,
// and what a pick or drop of files and folders sends (paths relative to the browsed folder, with `/`).

import { fileNameProblem } from '../shared/fileNames';
import { FILE_EDIT_LIMITS, type FileEntry, type FileListing, type FilePreview, type FileNameProblem } from '../shared/types';
import type { DroppedEntry } from './attachments';

/** Whether the panel offers to edit this file: a root it may write in, and a whole text file the server gave a version. */
export function canEdit(listing: Pick<FileListing, 'writable'> | null, preview: FilePreview | null): boolean {
  return Boolean(listing?.writable && preview?.kind === 'text' && preview.version);
}

/**
 * Text as a browser's text box holds it: every line break as LF (it gives CRLF and CR so). The server
 * puts a file's CRLF back when it saves (`keepTextFormat` in src/server/fileEdit.ts).
 */
export function editorText(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/** Whether what the text box holds differs from the file as it was loaded. */
export function isDirty(original: string, edited: string): boolean {
  return editorText(original) !== editorText(edited);
}

/** Ctrl+S, or ⌘S on a Mac: save while editing (not the browser's Save Page). */
export function isSaveKey(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }): boolean {
  return e.key.toLowerCase() === 's' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
}

/**
 * Whether a name is git's own folder (`.git` in any letter case, without trailing dots/spaces or
 * Unicode format characters — matching `fileNameProblem()` and server `isGit()`).
 */
export const isGitSegment = (name: string): boolean =>
  name
    .replace(/\p{Cf}/gu, '')
    .toLowerCase()
    .replace(/[. ]+$/, '') === '.git';

/**
 * A file or empty folder picked or dropped, as the plan needs it.
 * - `name`: the file's own name (or the empty folder's leaf name when `emptyFolder` is true).
 * - `subdir`: relative subfolder path inside the target folder (with `/`, e.g. `site/css`), for folder uploads.
 * - `emptyFolder`: an empty folder to create (from drag-and-drop).
 */
export interface PickedFile {
  name: string;
  subdir?: string;
  size: number;
  emptyFolder?: boolean;
}

/** Display path relative to the target folder (`subdir/name` or `name`). */
export function uploadPath(item: Pick<PickedFile, 'name' | 'subdir'>): string {
  return item.subdir ? `${item.subdir}/${item.name}` : item.name;
}

/** Why a picked file or folder is not sent. */
export type UploadRefusal =
  | { name: string; why: 'name'; problem: FileNameProblem }
  | { name: string; why: 'size' }
  | { name: string; why: 'tooMany' }
  | { name: string; why: 'tooDeep' }
  | { name: string; why: 'duplicate' }
  | { name: string; why: 'isFolder' }
  | { name: string; why: 'isFile'; conflict: string };

/** One planned file upload or empty-folder creation. */
export interface PlannedUpload {
  index: number;
  name: string;
  subdir?: string;
  path: string;
  replace: boolean;
  emptyFolder?: boolean;
}

/** A path as a case-insensitive / Unicode-normalizing file system compares it. */
const pathKey = (path: string) => path.normalize('NFC').toLowerCase();

/**
 * What uploading `files` (loose files, files inside folders, or empty folders) into a folder whose
 * entries are `entries` does: the items to send (by their place in `files`), each with `replace` when a
 * loose file of that name is listed there already (`replaces`: their names, for the user to agree to
 * first), and those refused, with why: a name no system takes, nested too deep, too large, the same
 * path (or file/folder clash) twice, a folder or file of that name there, or past the most one pick or
 * drop takes. The server checks each again (nested files inside existing folders, another letter case,
 * or a file that appeared since).
 */
export function uploadPlan(
  files: PickedFile[],
  entries: FileEntry[],
  limits = FILE_EDIT_LIMITS,
): { send: PlannedUpload[]; replaces: string[]; refused: UploadRefusal[] } {
  const send: PlannedUpload[] = [];
  const refused: UploadRefusal[] = [];
  const seenFiles = new Set<string>();
  const seenDirs = new Set<string>();
  files.forEach((f, index) => {
    const subParts = f.subdir ? f.subdir.split('/').filter(Boolean) : [];
    const path = uploadPath(f);
    const problem = [...subParts, f.name].map(fileNameProblem).find((p) => p !== undefined);
    const depth = f.emptyFolder ? subParts.length + 1 : subParts.length;
    const top = subParts[0] ?? f.name;
    const listed = entries.find((e) => e.name === top);
    const key = pathKey(path);
    const dirKeys = subParts.map((_, i) => pathKey(subParts.slice(0, i + 1).join('/')));
    const clash = seenFiles.has(key) || seenDirs.has(key) || dirKeys.some((d) => seenFiles.has(d));

    if (problem) {
      refused.push({ name: path, why: 'name', problem });
      return;
    }
    if (depth > limits.maxUploadDepth) {
      refused.push({ name: path, why: 'tooDeep' });
    } else if (!f.emptyFolder && f.size > limits.maxUploadBytes) {
      refused.push({ name: path, why: 'size' });
    } else if (clash) {
      refused.push({ name: path, why: 'duplicate' });
    } else if (!subParts.length && !f.emptyFolder && listed?.kind === 'dir') {
      refused.push({ name: path, why: 'isFolder' });
    } else if ((subParts.length > 0 || f.emptyFolder) && listed?.kind === 'file') {
      refused.push({ name: path, why: 'isFile', conflict: top });
    } else if (send.length >= limits.maxUploadFiles) {
      refused.push({ name: path, why: 'tooMany' });
    } else {
      const replace = !subParts.length && !f.emptyFolder && listed?.kind === 'file';
      send.push({
        index,
        name: f.name,
        ...(subParts.length ? { subdir: subParts.join('/') } : {}),
        path,
        replace,
        ...(f.emptyFolder ? { emptyFolder: true } : {}),
      });
      if (f.emptyFolder) seenDirs.add(key);
      else seenFiles.add(key);
      for (const d of dirKeys) seenDirs.add(d);
    }
  });
  return { send, replaces: send.filter((s) => s.replace).map((s) => s.path), refused };
}

/**
 * Turns files from `<input webkitdirectory>` into upload items. Files inside a `.git` subfolder of a
 * picked folder are skipped (the Files panel never writes `.git`), recorded in `skippedGit`. When a
 * browser provides files without `webkitRelativePath`, they are kept as loose files.
 */
export function pickedFromFolderUpload(files: Iterable<File>): {
  picked: PickedFile[];
  files: (File | null)[];
  skippedGit: boolean;
} {
  const picked: PickedFile[] = [];
  const out: (File | null)[] = [];
  let skippedGit = false;
  for (const file of files) {
    const parts = (file.webkitRelativePath || '').split('/').filter(Boolean);
    if (parts.length > 1) {
      const subdirParts = parts.slice(0, -1);
      const name = parts[parts.length - 1]!;
      // Leave out `.git` inside the picked folder; if the picked root itself is `.git`, let uploadPlan refuse it by name.
      if (!isGitSegment(subdirParts[0]!) && (subdirParts.slice(1).some(isGitSegment) || isGitSegment(name))) {
        skippedGit = true;
        continue;
      }
      picked.push({ name, subdir: subdirParts.join('/'), size: file.size });
    } else {
      picked.push({ name: file.name, size: file.size });
    }
    out.push(file);
  }
  return { picked, files: out, skippedGit };
}

/** One item captured synchronously from a drop event's `DataTransfer`. */
export interface DroppedUploadItem {
  entry: DroppedEntry | null;
  file: File | null;
}

/**
 * Reads dropped files and folders (recursively via `FileSystemEntry`), skipping `.git` subfolders inside
 * dropped folders and preserving empty folders as `emptyFolder` entries. Stops walking once more than
 * `limits.maxUploadFiles` items have been collected so large folders never hang the browser.
 */
export async function readDroppedUploads(
  items: readonly DroppedUploadItem[],
  limits = FILE_EDIT_LIMITS,
): Promise<{
  picked: PickedFile[];
  files: (File | null)[];
  skippedGit: boolean;
  truncated: boolean;
  readErrors: string[];
}> {
  const picked: PickedFile[] = [];
  const files: (File | null)[] = [];
  const readErrors: string[] = [];
  let skippedGit = false;
  let truncated = false;
  const cap = limits.maxUploadFiles + 1;

  const push = (item: PickedFile, file: File | null) => {
    if (picked.length >= cap) {
      truncated = true;
      return;
    }
    picked.push(item);
    files.push(file);
  };

  const readEntryFile = (entry: DroppedEntry) =>
    new Promise<File>((ok, fail) => {
      if (!entry.file) fail(new Error('unreadable'));
      else entry.file(ok, fail);
    });

  const walkDir = async (dir: DroppedEntry, pathParts: string[]): Promise<void> => {
    if (picked.length >= cap) {
      truncated = true;
      return;
    }
    if (pathParts.length > limits.maxUploadDepth) {
      push(
        {
          name: pathParts[pathParts.length - 1]!,
          ...(pathParts.length > 1 ? { subdir: pathParts.slice(0, -1).join('/') } : {}),
          size: 0,
          emptyFolder: true,
        },
        null,
      );
      return;
    }
    const reader = dir.createReader?.();
    if (!reader) {
      readErrors.push(pathParts.join('/'));
      return;
    }
    const children: DroppedEntry[] = [];
    try {
      for (;;) {
        const batch = await new Promise<DroppedEntry[]>((ok, fail) => reader.readEntries(ok, fail));
        if (!batch.length) break;
        children.push(...batch);
      }
    } catch {
      readErrors.push(pathParts.join('/'));
      return;
    }
    let hasContent = false;
    for (const child of children) {
      if (isGitSegment(child.name)) {
        skippedGit = true;
        continue;
      }
      if (picked.length >= cap) {
        truncated = true;
        hasContent = true;
        break;
      }
      hasContent = true;
      if (child.isDirectory) {
        await walkDir(child, [...pathParts, child.name]);
      } else if (child.isFile) {
        try {
          const f = await readEntryFile(child);
          push({ name: child.name, subdir: pathParts.join('/'), size: f.size }, f);
        } catch {
          readErrors.push([...pathParts, child.name].join('/'));
        }
      }
    }
    if (!hasContent) {
      push(
        {
          name: pathParts[pathParts.length - 1]!,
          ...(pathParts.length > 1 ? { subdir: pathParts.slice(0, -1).join('/') } : {}),
          size: 0,
          emptyFolder: true,
        },
        null,
      );
    }
  };

  for (const item of items) {
    if (picked.length >= cap) {
      truncated = true;
      break;
    }
    if (item.entry?.isDirectory) {
      if (isGitSegment(item.entry.name)) {
        // Let uploadPlan refuse a top-level `.git` folder by name rather than walking into it.
        push({ name: item.entry.name, size: 0, emptyFolder: true }, null);
        continue;
      }
      await walkDir(item.entry, [item.entry.name]);
    } else if (item.file) {
      push({ name: item.file.name, size: item.file.size }, item.file);
    } else if (item.entry?.isFile) {
      try {
        const f = await readEntryFile(item.entry);
        push({ name: f.name, size: f.size }, f);
      } catch {
        readErrors.push(item.entry.name);
      }
    }
  }
  return { picked, files, skippedGit, truncated, readErrors };
}

/** Why a new file's name cannot be used here, as `uploadPlan` would say: a problem with it, or a file or folder of that name. */
export function newFileProblem(name: string, entries: FileEntry[]): FileNameProblem | 'exists' | undefined {
  const problem = fileNameProblem(name);
  if (problem) return problem;
  return entries.some((e) => e.name === name) ? 'exists' : undefined;
}
