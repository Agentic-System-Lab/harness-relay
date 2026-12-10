// The Files panel's editing and uploading in the page (src/web/fileEdit.ts): when it offers to edit,
// what a text box holds, the save key, and what a pick or drop of files and folders sends.
import { describe, expect, it } from 'vitest';
import type { DroppedEntry } from '../src/web/attachments';
import {
  canEdit,
  editorText,
  isDirty,
  isSaveKey,
  newFileProblem,
  pickedFromFolderUpload,
  readDroppedUploads,
  uploadPlan,
} from '../src/web/fileEdit';
import { FILE_EDIT_LIMITS, type FileEntry, type FilePreview } from '../src/shared/types';

const text = (extra: Partial<FilePreview> = {}): FilePreview => ({
  path: 'a.csv',
  size: 3,
  mtime: 0,
  kind: 'text',
  text: 'a,b',
  version: 'v1',
  ...extra,
});
const entry = (name: string, kind: FileEntry['kind'] = 'file'): FileEntry => ({ name, kind, size: 1, mtime: 0 });

/** A File with `webkitRelativePath` set, as `<input webkitdirectory>` gives it. */
function pickedFile(relPath: string, content = 'x'): File {
  const name = relPath.split('/').pop()!;
  const f = new File([content], name);
  Object.defineProperty(f, 'webkitRelativePath', { value: relPath });
  return f;
}

/** Fake `FileSystemEntry` helpers for testing drag-and-drop traversal without a browser. */
const fileEntry = (name: string, content = 'x'): DroppedEntry => ({
  name,
  isFile: true,
  isDirectory: false,
  file: (ok) => ok(new File([content], name)),
});
const brokenFileEntry = (name: string): DroppedEntry => ({
  name,
  isFile: true,
  isDirectory: false,
  file: (_ok, fail) => fail?.(new Error('unreadable')),
});
const dirEntry = (name: string, children: DroppedEntry[], batchSize = 2): DroppedEntry => ({
  name,
  isFile: false,
  isDirectory: true,
  createReader: () => {
    let at = 0;
    return {
      readEntries: (ok) => {
        const next = children.slice(at, at + batchSize);
        at += next.length;
        ok(next);
      },
    };
  },
});

describe('canEdit', () => {
  it('offers editing for a whole text file in a root that takes writes', () => {
    expect(canEdit({ writable: true }, text())).toBe(true);
    expect(canEdit({ writable: false }, text())).toBe(false);
    expect(canEdit({}, text())).toBe(false);
    expect(canEdit(null, text())).toBe(false);
    expect(canEdit({ writable: true }, text({ version: undefined, truncated: true }))).toBe(false);
    expect(canEdit({ writable: true }, text({ kind: 'binary', text: undefined }))).toBe(false);
    expect(canEdit({ writable: true }, null)).toBe(false);
  });
});

describe('the text box', () => {
  it('holds every line break as LF, and tells changes from line breaks alone', () => {
    expect(editorText('a\r\nb\rc\n')).toBe('a\nb\nc\n');
    expect(isDirty('a\r\nb\r\n', 'a\nb\n')).toBe(false);
    expect(isDirty('a\r\nb\r\n', 'a\nb\nc\n')).toBe(true);
    expect(isDirty('', '')).toBe(false);
  });

  it('saves on Ctrl+S or ⌘S only', () => {
    const key = (k: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({
      key: k,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      ...mods,
    });
    expect(isSaveKey(key('s', { ctrlKey: true }))).toBe(true);
    expect(isSaveKey(key('S', { metaKey: true }))).toBe(true);
    expect(isSaveKey(key('s'))).toBe(false);
    expect(isSaveKey(key('s', { ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isSaveKey(key('s', { metaKey: true, altKey: true }))).toBe(false);
    expect(isSaveKey(key('a', { ctrlKey: true }))).toBe(false);
  });
});

describe('uploadPlan', () => {
  it('sends loose files, nested folder files and empty folders, marking loose files that replace existing ones', () => {
    const plan = uploadPlan(
      [
        { name: 'photo.jpg', size: 10 },
        { name: 'queue.csv', size: 10 },
        { name: 'style.css', subdir: 'site/css', size: 20 },
        { name: 'empty', subdir: 'site', size: 0, emptyFolder: true },
        { name: 'index.ts', subdir: 'src', size: 15 },
      ],
      [entry('queue.csv'), entry('src', 'dir')],
    );
    expect(plan.send).toEqual([
      { index: 0, name: 'photo.jpg', path: 'photo.jpg', replace: false },
      { index: 1, name: 'queue.csv', path: 'queue.csv', replace: true },
      { index: 2, name: 'style.css', subdir: 'site/css', path: 'site/css/style.css', replace: false },
      { index: 3, name: 'empty', subdir: 'site', path: 'site/empty', replace: false, emptyFolder: true },
      { index: 4, name: 'index.ts', subdir: 'src', path: 'src/index.ts', replace: false },
    ]);
    expect(plan.replaces).toEqual(['queue.csv']);
    expect(plan.refused).toEqual([]);
  });

  it('refuses bad names, too deep folders, oversized files, duplicates/clashes, file-folder conflicts and past the limit', () => {
    const limits = { ...FILE_EDIT_LIMITS, maxUploadFiles: 2, maxUploadBytes: 100, maxUploadDepth: 2 };
    const plan = uploadPlan(
      [
        { name: 'CON', size: 1 },
        { name: 'a.txt', subdir: 'ok/.git', size: 1 },
        { name: 'deep.txt', subdir: 'a/b/c', size: 1 },
        { name: 'big.mov', size: 101 },
        { name: 'a.txt', size: 1 },
        { name: 'A.txt', size: 1 },
        { name: 'clash.txt', subdir: 'a.txt', size: 1 },
        { name: 'src', size: 1 },
        { name: 'inside.txt', subdir: 'queue.csv/sub', size: 1 },
        { name: 'b.txt', subdir: 'site', size: 1 },
        { name: 'c.txt', size: 1 },
      ],
      [entry('src', 'dir'), entry('queue.csv', 'file')],
      limits,
    );
    expect(plan.send.map((s) => s.path)).toEqual(['a.txt', 'site/b.txt']);
    expect(plan.refused).toEqual([
      { name: 'CON', why: 'name', problem: 'reserved' },
      { name: 'ok/.git/a.txt', why: 'name', problem: 'git' },
      { name: 'a/b/c/deep.txt', why: 'tooDeep' },
      { name: 'big.mov', why: 'size' },
      { name: 'A.txt', why: 'duplicate' },
      { name: 'a.txt/clash.txt', why: 'duplicate' },
      { name: 'src', why: 'isFolder' },
      { name: 'queue.csv/sub/inside.txt', why: 'isFile', conflict: 'queue.csv' },
      { name: 'c.txt', why: 'tooMany' },
    ]);
  });

  it('does not let refused items block later valid paths as duplicates', () => {
    const limits = { ...FILE_EDIT_LIMITS, maxUploadBytes: 10, maxUploadDepth: 2 };
    const plan = uploadPlan(
      [
        { name: 'site', size: 100 },
        { name: 'index.html', subdir: 'site', size: 5 },
        { name: 'x.txt', subdir: 'deep/a/b', size: 5 },
        { name: 'deep', size: 5 },
      ],
      [],
      limits,
    );
    expect(plan.send.map((s) => s.path)).toEqual(['site/index.html', 'deep']);
    expect(plan.refused).toEqual([
      { name: 'site', why: 'size' },
      { name: 'deep/a/b/x.txt', why: 'tooDeep' },
    ]);
  });
});

describe('pickedFromFolderUpload', () => {
  it('keeps relative folder structure, skips nested .git folders, and keeps top-level .git (including format chars) for refusal', () => {
    const res = pickedFromFolderUpload([
      pickedFile('site/index.html', '<h1>Hi</h1>'),
      pickedFile('site/css/style.css', 'body{}'),
      pickedFile('site/.git/HEAD', 'ref: refs/heads/main'),
      pickedFile('site/sub/.GIT./config', '[core]'),
      pickedFile('site/.git\u200c/config', '[core]'),
    ]);
    expect(res.skippedGit).toBe(true);
    expect(res.picked).toEqual([
      { name: 'index.html', subdir: 'site', size: 11 },
      { name: 'style.css', subdir: 'site/css', size: 6 },
    ]);
    expect(res.files).toHaveLength(2);

    for (const rootName of ['.git', '.git\u200c']) {
      const topGit = pickedFromFolderUpload([pickedFile(`${rootName}/HEAD`, 'ref')]);
      expect(topGit.skippedGit).toBe(false);
      expect(topGit.picked).toEqual([{ name: 'HEAD', subdir: rootName, size: 3 }]);
      expect(uploadPlan(topGit.picked, []).refused).toEqual([{ name: `${rootName}/HEAD`, why: 'name', problem: 'git' }]);
    }

    const loose = pickedFromFolderUpload([new File(['hi'], 'loose.txt')]);
    expect(loose.picked).toEqual([{ name: 'loose.txt', size: 2 }]);
  });
});

describe('readDroppedUploads', () => {
  it('reads loose files, nested folders and empty folders across batches while skipping .git inside folders', async () => {
    const tree = dirEntry('site', [
      fileEntry('index.html', '<h1>Hi</h1>'),
      dirEntry('css', [fileEntry('a.css', 'a'), fileEntry('b.css', 'bb'), fileEntry('c.css', 'ccc')], 2),
      dirEntry('empty-sub', []),
      dirEntry('.git', [fileEntry('HEAD', 'ref')]),
      brokenFileEntry('bad-link'),
    ]);
    const loose = new File(['note'], 'note.txt');
    const result = await readDroppedUploads([
      { entry: null, file: loose },
      { entry: tree, file: null },
      { entry: dirEntry('just-empty', []), file: null },
      { entry: dirEntry('.git', [fileEntry('config', 'x')]), file: null },
    ]);
    expect(result.skippedGit).toBe(true);
    expect(result.readErrors).toEqual(['site/bad-link']);
    expect(result.picked).toEqual([
      { name: 'note.txt', size: 4 },
      { name: 'index.html', subdir: 'site', size: 11 },
      { name: 'a.css', subdir: 'site/css', size: 1 },
      { name: 'b.css', subdir: 'site/css', size: 2 },
      { name: 'c.css', subdir: 'site/css', size: 3 },
      { name: 'empty-sub', subdir: 'site', size: 0, emptyFolder: true },
      { name: 'just-empty', size: 0, emptyFolder: true },
      { name: '.git', size: 0, emptyFolder: true },
    ]);
    expect(result.files[0]?.name).toBe('note.txt');
    expect(result.files[5]).toBeNull();
    expect(result.files[6]).toBeNull();
  });

  it('caps traversal at maxUploadFiles + 1, flags truncated even if earlier items are refused, and stops past maxUploadDepth', async () => {
    const many = dirEntry(
      'big',
      Array.from({ length: 10 }, (_, i) => fileEntry(`f${i}.txt`, i === 0 ? 'x'.repeat(200) : 'x')),
    );
    const limits = { ...FILE_EDIT_LIMITS, maxUploadFiles: 3, maxUploadBytes: 100 };
    const limited = await readDroppedUploads([{ entry: many, file: null }], limits);
    expect(limited.picked).toHaveLength(4);
    expect(limited.truncated).toBe(true);
    // First item is oversized, so uploadPlan accepts the other 3 without seeing a 4th valid item; `truncated` still flags tooMany.
    const plan = uploadPlan(limited.picked, [], limits);
    expect(plan.send).toHaveLength(3);
    expect(plan.refused).toEqual([{ name: 'big/f0.txt', why: 'size' }]);

    // Dropping a folder containing only `.git` creates the empty folder and marks `skippedGit`.
    const onlyGit = await readDroppedUploads([{ entry: dirEntry('repo', [dirEntry('.git', [fileEntry('HEAD')])]), file: null }]);
    expect(onlyGit.skippedGit).toBe(true);
    expect(onlyGit.truncated).toBe(false);
    expect(onlyGit.picked).toEqual([{ name: 'repo', size: 0, emptyFolder: true }]);

    // A `.git` file (worktree/submodule pointer) inside a dropped folder is also skipped cleanly, and top-level `.git\u200c` is refused.
    const worktreeDir = await readDroppedUploads([
      { entry: dirEntry('wt', [fileEntry('.git', 'gitdir: ../main'), fileEntry('a.txt', 'a')]), file: null },
      { entry: dirEntry('.git\u200c', [fileEntry('HEAD')]), file: null },
      { entry: dirEntry(' .git', [fileEntry('a.txt', 'ok')]), file: null },
    ]);
    expect(worktreeDir.skippedGit).toBe(true);
    expect(worktreeDir.picked).toEqual([
      { name: 'a.txt', subdir: 'wt', size: 1 },
      { name: '.git\u200c', size: 0, emptyFolder: true },
      { name: 'a.txt', subdir: ' .git', size: 2 },
    ]);
    expect(uploadPlan(worktreeDir.picked, []).refused).toEqual([{ name: '.git\u200c', why: 'name', problem: 'git' }]);

    const deep = dirEntry('a', [dirEntry('b', [dirEntry('c', [fileEntry('x.txt')])])]);
    const deepRes = await readDroppedUploads([{ entry: deep, file: null }], { ...FILE_EDIT_LIMITS, maxUploadDepth: 2 });
    const deepPlan = uploadPlan(deepRes.picked, [], { ...FILE_EDIT_LIMITS, maxUploadDepth: 2 });
    expect(deepPlan.refused).toEqual([{ name: 'a/b/c', why: 'tooDeep' }]);
  });
});

describe('newFileProblem', () => {
  it("says why a new file's name cannot be used here", () => {
    expect(newFileProblem('notes.md', [entry('queue.csv')])).toBeUndefined();
    expect(newFileProblem('queue.csv', [entry('queue.csv')])).toBe('exists');
    expect(newFileProblem('src', [entry('src', 'dir')])).toBe('exists');
    expect(newFileProblem('a/b.md', [])).toBe('separator');
    expect(newFileProblem('', [])).toBe('empty');
  });
});
