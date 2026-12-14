/*
 * Changing files from the Files panel (src/server/fileEdit.ts): saving a text file over the version it
 * was loaded at, a new file, an upload, deleting a file or a folder; what each refuses (links, `.git`, what the server withholds or
 * protects, a changed file, names no system takes, too much); and the preview's version
 * (src/server/files.ts). Real temporary folders.
 */
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { fileNameProblem, hasLoneSurrogate } from '../src/shared/fileNames';
import { withLang } from '../src/server/i18n';
import { FILE_CHANGED, FILE_EDIT_LIMITS, FILE_EXISTS, FILE_LIMITS } from '../src/shared/types';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-file-edit-')));
// Harness Relay's data folder inside one of the folders below, to see that no write reaches it.
const holder = join(root, 'holder');
process.env.RELAY_DATA_DIR = join(holder, 'data');

const { createFolder, deletePath, keepTextFormat, rootReadOnly, saveText, uploadFile } = await import('../src/server/fileEdit');
const { fileVersion, previewFile } = await import('../src/server/files');
const { withholdFile } = await import('../src/server/db');
const { HttpError } = await import('../src/server/errors');

afterAll(() => rmSync(root, { recursive: true, force: true }));

let project: string;
let n = 0;
beforeEach(() => {
  project = join(root, `project-${++n}`);
  mkdirSync(join(project, 'notes'), { recursive: true });
  writeFileSync(join(project, 'queue.csv'), 'date,text\n2026-11-23,Hello\n');
});

/** The HTTP status and code `fn` is refused with. */
function refusal(fn: () => unknown): { status: number; code?: string } {
  try {
    fn();
  } catch (err) {
    if (err instanceof HttpError) return { status: err.status, ...(err.code ? { code: err.code } : {}) };
    throw err;
  }
  throw new Error('not refused');
}

const versionOf = (path: string) => fileVersion(readFileSync(path));
const base64 = (text: string) => Buffer.from(text).toString('base64');
/** What a folder holds besides what a test made: a temporary file left behind would show here. */
const leftovers = (dir: string) => readdirSync(dir).filter((name) => name.startsWith('.relay-'));

describe('saving a text file', () => {
  it('saves over the version it was loaded at, and gives the new one', () => {
    const file = join(project, 'queue.csv');
    const loaded = previewFile(project, 'queue.csv');
    expect(loaded.version).toBe(versionOf(file));
    const text = 'date,text\n2026-11-23,Hello\n2026-11-24,Again\n';
    const saved = saveText(project, 'queue.csv', text, loaded.version!);
    expect(readFileSync(file, 'utf8')).toBe(text);
    expect(saved).toMatchObject({ path: 'queue.csv', size: Buffer.byteLength(text), version: versionOf(file) });
    expect(previewFile(project, 'queue.csv').version).toBe(saved.version);
    expect(leftovers(project)).toEqual([]);
  });

  it('refuses a save once the file changed, or is gone, since it was loaded', () => {
    const loaded = previewFile(project, 'queue.csv');
    writeFileSync(join(project, 'queue.csv'), 'date,text\n2026-11-23,Changed by an agent\n');
    expect(refusal(() => saveText(project, 'queue.csv', 'mine', loaded.version!))).toEqual({ status: 409, code: FILE_CHANGED });
    expect(readFileSync(join(project, 'queue.csv'), 'utf8')).toContain('Changed by an agent');
    rmSync(join(project, 'queue.csv'));
    expect(refusal(() => saveText(project, 'queue.csv', 'mine', loaded.version!))).toEqual({ status: 409, code: FILE_CHANGED });
    expect(existsSync(join(project, 'queue.csv'))).toBe(false);
  });

  it('makes a new file, and refuses one where a file is', () => {
    const saved = saveText(project, 'notes/today.md', '# Today\n', null);
    expect(saved.path).toBe('notes/today.md');
    expect(readFileSync(join(project, 'notes', 'today.md'), 'utf8')).toBe('# Today\n');
    expect(refusal(() => saveText(project, 'notes/today.md', 'again', null))).toEqual({ status: 409, code: FILE_EXISTS });
    // Its folder must be there.
    expect(refusal(() => saveText(project, 'missing/today.md', '', null)).status).toBe(404);
  });

  it.skipIf(process.platform === 'win32')("keeps the file's permission bits, and a new file gets the system's", () => {
    const script = join(project, 'post.sh');
    writeFileSync(script, '#!/bin/sh\necho hi\n');
    chmodSync(script, 0o750);
    saveText(project, 'post.sh', '#!/bin/sh\necho bye\n', versionOf(script));
    expect(statSync(script).mode & 0o777).toBe(0o750);
    saveText(project, 'new.txt', 'x', null);
    expect(statSync(join(project, 'new.txt')).mode & 0o111).toBe(0);
  });

  it("keeps the file's CRLF line breaks and byte order mark, which a text box drops", () => {
    const file = join(project, 'windows.csv');
    writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a,b\r\n1,2\r\n')]));
    const loaded = previewFile(project, 'windows.csv');
    expect(loaded.text).toBe('a,b\r\n1,2\r\n');
    saveText(project, 'windows.csv', 'a,b\n1,2\n3,4\n', loaded.version!);
    expect(readFileSync(file)).toEqual(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a,b\r\n1,2\r\n3,4\r\n')]));
  });

  it('replaces the name it saves, never what a hard link elsewhere holds', () => {
    const outside = join(root, `outside-${n}.txt`);
    writeFileSync(outside, 'keep\n');
    linkSync(outside, join(project, 'linked.txt'));
    saveText(project, 'linked.txt', 'mine\n', versionOf(outside));
    expect(readFileSync(join(project, 'linked.txt'), 'utf8')).toBe('mine\n');
    expect(readFileSync(outside, 'utf8')).toBe('keep\n');
  });

  it('saves text only, no larger than an editable file', () => {
    const v = versionOf(join(project, 'queue.csv'));
    expect(refusal(() => saveText(project, 'queue.csv', 'a\0b', v)).status).toBe(400);
    expect(refusal(() => saveText(project, 'queue.csv', 'broken \ud800', v)).status).toBe(400);
    expect(refusal(() => saveText(project, 'queue.csv', 42, v)).status).toBe(400);
    expect(refusal(() => saveText(project, 'queue.csv', 'x', 7)).status).toBe(400);
    expect(refusal(() => saveText(project, 'queue.csv', 'x'.repeat(FILE_EDIT_LIMITS.maxEditBytes + 1), v)).status).toBe(413);
    expect(readFileSync(join(project, 'queue.csv'), 'utf8')).toBe('date,text\n2026-11-23,Hello\n');
  });

  it('writes nothing in .git, outside the folder, in a folder or a file reached through a link', () => {
    mkdirSync(join(project, '.git'));
    writeFileSync(join(project, '.git', 'config'), '[core]\n');
    const outside = join(root, `outside-${n}`);
    mkdirSync(outside);
    writeFileSync(join(outside, 'secret.txt'), 'secret\n');
    symlinkSync(outside, join(project, 'out'), 'dir');
    symlinkSync(join(outside, 'secret.txt'), join(project, 'secret.txt'));
    const v = versionOf(join(outside, 'secret.txt'));
    for (const path of ['.git/config', '.GIT/config', '../outside/secret.txt', '..', '', 'notes/../../x', 'C:/x']) {
      expect(refusal(() => saveText(project, path, 'x', null)).status, path).toBe(404);
      expect(refusal(() => saveText(project, path, 'x', 'v1')).status, path).toBe(404);
    }
    // `.git` is no name for a new file, nor a file to save over.
    expect(refusal(() => saveText(project, '.git', 'x', null)).status).toBe(400);
    expect(refusal(() => saveText(project, '.git', 'x', 'v1')).status).toBe(404);
    expect(refusal(() => saveText(project, 'out/secret.txt', 'x', v)).status).toBe(403);
    expect(refusal(() => saveText(project, 'out/new.txt', 'x', null)).status).toBe(403);
    expect(refusal(() => saveText(project, 'secret.txt', 'x', v)).status).toBe(403);
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('secret\n');
    expect(readdirSync(outside)).toEqual(['secret.txt']);
    expect(readFileSync(join(project, '.git', 'config'), 'utf8')).toBe('[core]\n');
    // Links inside the folder are browsed, but have no version in their preview: the panel offers no
    // editing there, and a save through one is refused.
    writeFileSync(join(project, 'notes', 'a.md'), '# A\n');
    symlinkSync(join(project, 'notes'), join(project, 'inner'), 'dir');
    symlinkSync(join(project, 'queue.csv'), join(project, 'alias.csv'));
    expect(previewFile(project, 'notes/a.md').version).toBeDefined();
    expect(previewFile(project, 'inner/a.md')).toMatchObject({ kind: 'text', text: '# A\n' });
    expect(previewFile(project, 'inner/a.md').version).toBeUndefined();
    expect(previewFile(project, 'alias.csv').version).toBeUndefined();
    expect(refusal(() => saveText(project, 'inner/a.md', 'x', versionOf(join(project, 'notes', 'a.md')))).status).toBe(403);
    expect(refusal(() => saveText(project, 'alias.csv', 'x', versionOf(join(project, 'queue.csv')))).status).toBe(403);
    expect(readFileSync(join(project, 'notes', 'a.md'), 'utf8')).toBe('# A\n');
  });

  it('refuses a folder, a read-only file and a file the server withholds', () => {
    expect(refusal(() => saveText(project, 'notes', 'x', null)).status).toBe(409);
    const locked = join(project, 'secrets.key');
    writeFileSync(locked, 'key');
    withholdFile(locked);
    expect(refusal(() => saveText(project, 'secrets.key', 'x', versionOf(locked))).status).toBe(404);
    expect(refusal(() => uploadFile(project, '', 'secrets.key', base64('x'), true)).status).toBe(404);
    expect(readFileSync(locked, 'utf8')).toBe('key');
    const frozen = join(project, 'frozen.txt');
    writeFileSync(frozen, 'frozen');
    chmodSync(frozen, 0o444);
    expect(refusal(() => saveText(project, 'frozen.txt', 'x', versionOf(frozen))).status).toBe(403);
    chmodSync(frozen, 0o644);
  });

  it('refuses what Harness Relay protects: its data folder, wherever the working directory is', () => {
    mkdirSync(join(holder, 'data', 'tmp'), { recursive: true });
    expect(refusal(() => saveText(holder, 'data/tmp/settings.json', '{}', null)).status).toBe(403);
    expect(refusal(() => uploadFile(holder, 'data', 'relay.db', base64('x'), true)).status).toBe(403);
    expect(readdirSync(join(holder, 'data'))).toEqual(['tmp']);
  });
});

describe('uploading a file', () => {
  it('writes the file into the folder, and replaces one only when asked', () => {
    const written = uploadFile(project, 'notes', 'photo.jpg', Buffer.from([0xff, 0xd8, 0, 1]).toString('base64'), false);
    expect(written).toMatchObject({ path: 'notes/photo.jpg', size: 4 });
    expect(readFileSync(join(project, 'notes', 'photo.jpg'))).toEqual(Buffer.from([0xff, 0xd8, 0, 1]));
    expect(refusal(() => uploadFile(project, 'notes', 'photo.jpg', base64('new'), false))).toEqual({ status: 409, code: FILE_EXISTS });
    expect(readFileSync(join(project, 'notes', 'photo.jpg'))).toEqual(Buffer.from([0xff, 0xd8, 0, 1]));
    uploadFile(project, 'notes', 'photo.jpg', base64('new'), true);
    expect(readFileSync(join(project, 'notes', 'photo.jpg'), 'utf8')).toBe('new');
    expect(leftovers(join(project, 'notes'))).toEqual([]);
  });

  it('refuses names no system takes, and writes nothing', () => {
    for (const name of [
      '',
      ' ',
      'a/b',
      'a\\b',
      '.',
      '..',
      '.git',
      '.GIT.',
      'CON',
      'nul.txt',
      'COM1',
      'what?',
      'a:b',
      'x.',
      'x ',
      'tab\there',
      'é'.repeat(128),
    ]) {
      expect(refusal(() => uploadFile(project, '', name, base64('x'), true)).status, name).toBe(400);
    }
    expect(readdirSync(project).sort()).toEqual(['notes', 'queue.csv']);
  });

  it('refuses a file over the limit before decoding it, and a folder it cannot write in', () => {
    const max = FILE_EDIT_LIMITS.maxUploadBytes;
    FILE_EDIT_LIMITS.maxUploadBytes = 8;
    try {
      expect(refusal(() => uploadFile(project, '', 'big.bin', base64('123456789'), false)).status).toBe(413);
      expect(uploadFile(project, '', 'small.bin', base64('12345678'), false).size).toBe(8);
    } finally {
      FILE_EDIT_LIMITS.maxUploadBytes = max;
    }
    mkdirSync(join(project, '.git'));
    const outside = join(root, `outside-up-${n}`);
    mkdirSync(outside);
    symlinkSync(outside, join(project, 'out'), 'dir');
    expect(refusal(() => uploadFile(project, '.git', 'config', base64('x'), true)).status).toBe(404);
    expect(refusal(() => uploadFile(project, 'out', 'x.txt', base64('x'), true)).status).toBe(403);
    expect(refusal(() => uploadFile(project, 'missing', 'x.txt', base64('x'), true)).status).toBe(404);
    expect(refusal(() => uploadFile(project, '../..', 'x.txt', base64('x'), true)).status).toBe(404);
    expect(refusal(() => uploadFile(project, '', 'notes', base64('x'), true)).status).toBe(409);
    expect(readdirSync(outside)).toEqual([]);
  });

  it('creates missing subfolders when subdir is given, and refuses bad paths, links, files and protected targets without creating folders', () => {
    const written = uploadFile(project, 'notes', 'style.css', base64('body {}\n'), false, 'site/css');
    expect(written).toMatchObject({ path: 'notes/site/css/style.css', size: 8 });
    expect(readFileSync(join(project, 'notes', 'site', 'css', 'style.css'), 'utf8')).toBe('body {}\n');
    expect(leftovers(join(project, 'notes', 'site', 'css'))).toEqual([]);

    // Replacing a nested file requires replace: true.
    expect(refusal(() => uploadFile(project, 'notes', 'style.css', base64('h1 {}\n'), false, 'site/css'))).toEqual({
      status: 409,
      code: FILE_EXISTS,
    });
    expect(uploadFile(project, 'notes', 'style.css', base64('h1 {}\n'), true, 'site/css').size).toBe(6);
    expect(readFileSync(join(project, 'notes', 'site', 'css', 'style.css'), 'utf8')).toBe('h1 {}\n');

    // Invalid subdir formats, reserved names, `.git` (including format chars) and nesting past maxUploadDepth are refused before creating anything.
    for (const bad of [
      '/site',
      'site/',
      'site//css',
      'site\\css',
      '..',
      'site/..',
      'site/.git',
      'site/.GIT.',
      'site/.git\u200c',
      'site/CON',
      'a\0b',
    ]) {
      expect(refusal(() => uploadFile(project, '', 'x.txt', base64('x'), false, bad)).status, bad).toBe(400);
    }
    expect(refusal(() => uploadFile(project, '', 'x.txt', base64('x'), false, 123)).status).toBe(400);
    const deep = Array.from({ length: FILE_EDIT_LIMITS.maxUploadDepth + 1 }, (_, i) => `d${i}`).join('/');
    expect(refusal(() => uploadFile(project, '', 'x.txt', base64('x'), false, deep)).status).toBe(400);
    expect(existsSync(join(project, 'd0'))).toBe(false);

    // An oversized file creates no subfolders.
    const max = FILE_EDIT_LIMITS.maxUploadBytes;
    FILE_EDIT_LIMITS.maxUploadBytes = 4;
    try {
      expect(refusal(() => uploadFile(project, '', 'big.bin', base64('12345'), false, 'never-made/sub')).status).toBe(413);
      expect(existsSync(join(project, 'never-made'))).toBe(false);
    } finally {
      FILE_EDIT_LIMITS.maxUploadBytes = max;
    }

    // Existing file in the way -> 409; withheld file -> 404; symlink -> 403; missing dir -> 404.
    expect(refusal(() => uploadFile(project, '', 'a.txt', base64('x'), false, 'queue.csv/sub')).status).toBe(409);
    const locked = join(project, 'secrets.key');
    writeFileSync(locked, 'key');
    withholdFile(locked);
    expect(refusal(() => uploadFile(project, '', 'a.txt', base64('x'), false, 'secrets.key/sub')).status).toBe(404);
    const outside = join(root, `outside-sub-${n}`);
    mkdirSync(outside);
    symlinkSync(outside, join(project, 'out'), 'dir');
    expect(refusal(() => uploadFile(project, '', 'a.txt', base64('x'), false, 'out/nested')).status).toBe(403);
    expect(readdirSync(outside)).toEqual([]);
    expect(refusal(() => uploadFile(project, 'missing', 'a.txt', base64('x'), false, 'site')).status).toBe(404);

    // Protected target inside subdir creates nothing (including case variants on case-insensitive disks, and when finalFile itself is protected).
    mkdirSync(join(holder, 'data'), { recursive: true });
    expect(refusal(() => uploadFile(holder, '', 'x.txt', base64('x'), false, 'data/new-sub')).status).toBe(403);
    expect(existsSync(join(holder, 'data', 'new-sub'))).toBe(false);
    if (process.platform === 'darwin' || process.platform === 'win32') {
      expect(refusal(() => uploadFile(holder, '', 'x.txt', base64('x'), false, 'DATA/new-sub')).status).toBe(403);
      expect(existsSync(join(holder, 'data', 'new-sub'))).toBe(false);
    }
    // Missing intermediate folder whose final file lands on a protected path (even uncreated, and in another letter case on macOS/Windows) creates no folder at all.
    const uncreatedHolder = join(project, 'nested-holder');
    const prevKeyFile = process.env.RELAY_SECRETS_KEY_FILE;
    process.env.RELAY_SECRETS_KEY_FILE = join(uncreatedHolder, 'secrets.key');
    try {
      expect(refusal(() => uploadFile(project, '', 'secrets.key', base64('x'), false, 'nested-holder')).status).toBe(403);
      if (process.platform === 'darwin' || process.platform === 'win32') {
        expect(refusal(() => uploadFile(project, '', 'SECRETS.KEY', base64('x'), false, 'NESTED-HOLDER')).status).toBe(403);
      }
      expect(existsSync(uncreatedHolder)).toBe(false);
    } finally {
      if (prevKeyFile === undefined) delete process.env.RELAY_SECRETS_KEY_FILE;
      else process.env.RELAY_SECRETS_KEY_FILE = prevKeyFile;
    }
  });
});

describe('creating a folder', () => {
  it('creates nested folders inside dir and is idempotent when the folder already exists', () => {
    expect(createFolder(project, 'notes', 'empty/nested')).toEqual({ path: 'notes/empty/nested', created: true });
    expect(statSync(join(project, 'notes', 'empty', 'nested')).isDirectory()).toBe(true);
    expect(createFolder(project, 'notes', 'empty/nested')).toEqual({ path: 'notes/empty/nested', created: false });
    expect(createFolder(project, '', 'top-empty')).toEqual({ path: 'top-empty', created: true });
    expect(statSync(join(project, 'top-empty')).isDirectory()).toBe(true);
  });

  it('refuses invalid paths, depth past maxUploadDepth, missing dir, existing files, withheld files, symlinks and protected targets', () => {
    for (const bad of ['', '/', 'a/', '/a', 'a//b', 'a\\b', '.git', '.git\u200c', 'a/.git', 'a/CON', '..']) {
      expect(refusal(() => createFolder(project, '', bad)).status, bad).toBe(400);
    }
    const tooDeep = Array.from({ length: FILE_EDIT_LIMITS.maxUploadDepth + 1 }, (_, i) => `d${i}`).join('/');
    expect(refusal(() => createFolder(project, '', tooDeep)).status).toBe(400);
    expect(existsSync(join(project, 'd0'))).toBe(false);
    expect(refusal(() => createFolder(project, 'missing', 'sub')).status).toBe(404);
    expect(refusal(() => createFolder(project, '', 'queue.csv')).status).toBe(409);
    expect(refusal(() => createFolder(project, '', 'queue.csv/sub')).status).toBe(409);
    const locked = join(project, 'secrets.key');
    writeFileSync(locked, 'key');
    withholdFile(locked);
    expect(refusal(() => createFolder(project, '', 'secrets.key')).status).toBe(404);
    const outside = join(root, `outside-dir-${n}`);
    mkdirSync(outside);
    symlinkSync(outside, join(project, 'out'), 'dir');
    expect(refusal(() => createFolder(project, '', 'out/sub')).status).toBe(403);
    expect(readdirSync(outside)).toEqual([]);
    mkdirSync(join(holder, 'data'), { recursive: true });
    expect(refusal(() => createFolder(holder, '', 'data/sub')).status).toBe(403);
    if (process.platform === 'darwin' || process.platform === 'win32') {
      expect(refusal(() => createFolder(holder, '', 'DATA/sub')).status).toBe(403);
    }
    expect(existsSync(join(holder, 'data', 'sub'))).toBe(false);
  });
});

describe('deleting a file or a folder', () => {
  it('deletes a file, and a folder with everything in it', async () => {
    mkdirSync(join(project, 'notes', 'deep', 'er'), { recursive: true });
    writeFileSync(join(project, 'notes', 'deep', 'er', 'a.md'), 'a');
    writeFileSync(join(project, 'notes', '.hidden'), 'h');
    expect(await deletePath(project, 'queue.csv')).toEqual({ path: 'queue.csv', kind: 'file' });
    expect(existsSync(join(project, 'queue.csv'))).toBe(false);
    expect(await deletePath(project, 'notes/deep')).toEqual({ path: 'notes/deep', kind: 'dir' });
    expect(readdirSync(join(project, 'notes'))).toEqual(['.hidden']);
    expect(await deletePath(project, '/notes/')).toEqual({ path: 'notes', kind: 'dir' });
    expect(readdirSync(project)).toEqual([]);
    // Gone already.
    expect(refusal(() => deletePath(project, 'notes')).status).toBe(404);
  });

  it('removes a link as a link, never what it leads to, also in a folder it deletes', async () => {
    const outside = join(root, `outside-del-${n}`);
    mkdirSync(join(outside, 'kept'), { recursive: true });
    writeFileSync(join(outside, 'kept', 'file.txt'), 'kept');
    symlinkSync(join(outside, 'kept'), join(project, 'to-folder'), 'dir');
    symlinkSync(join(outside, 'kept', 'file.txt'), join(project, 'to-file'));
    symlinkSync(join(outside, 'kept'), join(project, 'notes', 'inside'), 'dir');
    expect(await deletePath(project, 'to-folder')).toEqual({ path: 'to-folder', kind: 'file' });
    expect(await deletePath(project, 'to-file')).toEqual({ path: 'to-file', kind: 'file' });
    expect(await deletePath(project, 'notes')).toEqual({ path: 'notes', kind: 'dir' });
    expect(readFileSync(join(outside, 'kept', 'file.txt'), 'utf8')).toBe('kept');
    expect(readdirSync(project)).toEqual(['queue.csv']);
    // Nothing is deleted through a folder that is a link.
    symlinkSync(join(outside, 'kept'), join(project, 'via'), 'dir');
    expect(refusal(() => deletePath(project, 'via/file.txt')).status).toBe(403);
    expect(existsSync(join(outside, 'kept', 'file.txt'))).toBe(true);
  });

  it('never deletes the root, .git or what is in it, outside the folder, or a file the server withholds', async () => {
    mkdirSync(join(project, '.git'));
    writeFileSync(join(project, '.git', 'config'), '[core]\n');
    mkdirSync(join(project, 'sub', '.git'), { recursive: true });
    const outside = join(root, `outside-root-${n}`);
    mkdirSync(outside);
    for (const path of [
      '',
      '/',
      '.',
      '..',
      '.git',
      '.GIT',
      '.git/config',
      'sub/.git',
      '../' + `outside-root-${n}`,
      'notes/../..',
      'C:/x',
    ]) {
      expect(refusal(() => deletePath(project, path)).status, path).toBe(404);
    }
    expect(refusal(() => deletePath(project, 42)).status).toBe(400);
    // On Windows `.git` is also reached by its short name, where the volume makes them.
    if (process.platform === 'win32' && existsSync(join(project, 'GIT~1'))) {
      expect(refusal(() => deletePath(project, 'GIT~1')).status).toBe(404);
      expect(refusal(() => deletePath(project, 'git~1/config')).status).toBe(404);
    }
    expect(existsSync(join(project, '.git', 'config'))).toBe(true);
    expect(existsSync(outside)).toBe(true);
    const locked = join(project, 'secrets.key');
    writeFileSync(locked, 'key');
    withholdFile(locked);
    expect(refusal(() => deletePath(project, 'secrets.key')).status).toBe(404);
    expect(readFileSync(locked, 'utf8')).toBe('key');
    // A folder holding a repository of its own goes with it, as in a file manager.
    expect(await deletePath(project, 'sub')).toEqual({ path: 'sub', kind: 'dir' });
  });

  it('never deletes what Harness Relay protects, nor a folder that holds it, in any letter case', async () => {
    mkdirSync(join(holder, 'data', 'tmp'), { recursive: true });
    writeFileSync(join(holder, 'data', 'tmp', 'x'), 'x');
    symlinkSync(join(holder, 'data', 'tmp', 'x'), join(holder, 'data', 'tmp', 'link'));
    expect(refusal(() => deletePath(holder, 'data/tmp/x')).status).toBe(403);
    expect(refusal(() => deletePath(holder, 'data/tmp/link')).status).toBe(403);
    expect(refusal(() => deletePath(holder, 'data')).status).toBe(403);
    expect(refusal(() => deletePath(root, 'holder')).status).toBe(403);
    // Where the file system ignores letter case (macOS and Windows by default), another spelling names the same place.
    if (existsSync(join(holder, 'DATA'))) {
      for (const path of ['DATA/tmp/x', 'DATA/tmp/link', 'data/TMP/LINK', 'Data']) {
        expect(refusal(() => deletePath(holder, path)).status, path).toBe(403);
      }
    }
    expect(existsSync(join(holder, 'data', 'tmp', 'x'))).toBe(true);
    expect(readdirSync(join(holder, 'data', 'tmp')).sort()).toEqual(['link', 'x']);
  });

  it('holds the folder it deletes in while it removes it, and lets it go after, also when it fails', async () => {
    mkdirSync(join(project, 'notes', 'old'), { recursive: true });
    writeFileSync(join(project, 'notes', 'old', 'a.md'), 'a');
    const held: string[] = [];
    let released = 0;
    const hold = (folder: string) => {
      held.push(folder);
      return () => void released++;
    };
    const removal = deletePath(project, 'notes/old', hold);
    // Held before anything is removed, and through the removal.
    expect(held).toEqual([realpathSync.native(join(project, 'notes'))]);
    expect(released).toBe(0);
    expect(await removal).toEqual({ path: 'notes/old', kind: 'dir' });
    expect(released).toBe(1);
    // Refused by its checks: nothing held.
    expect(refusal(() => deletePath(project, 'missing', hold)).status).toBe(404);
    expect(held).toHaveLength(1);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('says so when a folder could be deleted only in part', async () => {
    mkdirSync(join(project, 'notes', 'locked'), { recursive: true });
    writeFileSync(join(project, 'notes', 'locked', 'a.md'), 'a');
    writeFileSync(join(project, 'notes', 'b.md'), 'b');
    chmodSync(join(project, 'notes', 'locked'), 0o500);
    let released = 0;
    try {
      await expect(deletePath(project, 'notes', () => () => void released++)).rejects.toMatchObject({ status: 409 });
      expect(released).toBe(1);
      expect(readFileSync(join(project, 'notes', 'locked', 'a.md'), 'utf8')).toBe('a');
    } finally {
      chmodSync(join(project, 'notes', 'locked'), 0o700);
    }
  });
});

describe('the roots the Files panel writes in', () => {
  it("is never an agent's worktree, nor a folder where edit mode is refused", () => {
    expect(rootReadOnly({ id: 'cwd', path: project }, { home: join(root, 'home') })).toBeUndefined();
    expect(rootReadOnly({ id: 'a1', path: project, agentId: 'a1' }, {})).toMatch(/worktree/);
    expect(rootReadOnly({ id: 'cwd', path: holder }, {})).toMatch(/Harness Relay/);
    // The home folder, or one that holds a CLI's own folder (regular, non-former message).
    const whyHome = withLang('en', () => rootReadOnly({ id: 'cwd', path: project }, { home: project }));
    expect(whyHome).toContain(project);
    expect(whyHome).toMatch(/decides how the members run/);
    expect(whyHome).not.toContain('Delete');
    const whyAgent = withLang('en', () => rootReadOnly({ id: 'cwd', path: project }, { home: join(root, 'home'), agentHome: project }));
    expect(whyAgent).toMatch(/decides how the members run/);
    expect(whyAgent).not.toContain('Delete');
    // A former CLIs' own folder or an account folder left in it: explains why and that deleting it lifts the refusal.
    const former = join(root, 'former-agents');
    const oldAccount = join(former, 'claude-ab12cd34');
    mkdirSync(oldAccount, { recursive: true });
    const withFormer = { home: join(root, 'home'), formerAgentHomes: [former], signInHomes: [oldAccount] };
    expect(withLang('en', () => rootReadOnly({ id: 'cwd', path: former }, withFormer))).toMatch(/was in before.*Delete/s);
    expect(withLang('en', () => rootReadOnly({ id: 'cwd', path: oldAccount }, withFormer))).toMatch(/was in before.*Delete/s);
    expect(withLang('zh-TW', () => rootReadOnly({ id: 'cwd', path: former }, withFormer))).toMatch(/以前待過.*刪除/s);
    expect(rootReadOnly({ id: 'cwd', path: join(former, 'proj') }, withFormer)).toBeUndefined();
  });
});

describe('keepTextFormat', () => {
  it("puts CRLF back when most of the file's line breaks are, and keeps a byte order mark", () => {
    expect(keepTextFormat(Buffer.from('a\r\nb\r\n'), 'a\nb\nc').toString()).toBe('a\r\nb\r\nc');
    expect(keepTextFormat(Buffer.from('a\nb\r\nc\n'), 'x\ny').toString()).toBe('x\ny');
    expect(keepTextFormat(Buffer.from('a\r\nb'), 'x\r\ny\nz').toString()).toBe('x\r\ny\nz');
    expect(keepTextFormat(Buffer.from('\ufeffa'), 'b')).toEqual(Buffer.from('\ufeffb'));
    expect(keepTextFormat(Buffer.from('\ufeffa'), '\ufeffb')).toEqual(Buffer.from('\ufeffb'));
    expect(keepTextFormat(Buffer.from('a'), 'b')).toEqual(Buffer.from('b'));
  });
});

describe("the preview's version", () => {
  it('is given for whole UTF-8 text only', () => {
    writeFileSync(join(project, 'latin1.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9])); // café in Latin-1
    writeFileSync(join(project, 'late-nul.txt'), Buffer.concat([Buffer.alloc(9000, 0x61), Buffer.from([0])]));
    writeFileSync(join(project, 'long.txt'), 'x'.repeat(FILE_LIMITS.maxPreviewBytes + 1));
    writeFileSync(join(project, 'empty.txt'), '');
    expect(previewFile(project, 'latin1.txt').version).toBeUndefined();
    expect(previewFile(project, 'late-nul.txt').version).toBeUndefined();
    expect(previewFile(project, 'long.txt')).toMatchObject({ truncated: true });
    expect(previewFile(project, 'long.txt').version).toBeUndefined();
    expect(previewFile(project, 'empty.txt').version).toBe(fileVersion(Buffer.alloc(0)));
  });

  it('marks text decoded without loss as whole, also through a link, which has no version', () => {
    writeFileSync(join(project, 'latin1.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9])); // café in Latin-1
    writeFileSync(join(project, 'big5.csv'), Buffer.from([0xa4, 0xa4, 0xa4, 0xe5, 0x0d, 0x0a])); // 中文 in Big5
    writeFileSync(join(project, 'late-nul.txt'), Buffer.concat([Buffer.alloc(9000, 0x61), Buffer.from([0])]));
    writeFileSync(join(project, 'long.txt'), 'x'.repeat(FILE_LIMITS.maxPreviewBytes + 1));
    writeFileSync(join(project, 'crlf.csv'), 'a,中\r\n1,2\r\n');
    writeFileSync(join(project, 'bom.txt'), Buffer.from([0xef, 0xbb, 0xbf, 0x68, 0x69, 0x0a]));
    // Shown with U+FFFD in place of the bytes it could not read, or a NUL that cuts what is pasted: not whole.
    expect(previewFile(project, 'latin1.txt')).toMatchObject({ kind: 'text', text: 'caf\uFFFD' });
    for (const name of ['latin1.txt', 'big5.csv', 'late-nul.txt', 'long.txt'])
      expect(previewFile(project, name).whole, name).toBeUndefined();
    expect(previewFile(project, 'crlf.csv')).toMatchObject({ text: 'a,中\r\n1,2\r\n', whole: true });
    // A UTF-8 byte order mark is not part of the text.
    expect(previewFile(project, 'bom.txt')).toMatchObject({ text: 'hi\n', whole: true });
    symlinkSync(join(project, 'crlf.csv'), join(project, 'alias.csv'));
    expect(previewFile(project, 'alias.csv')).toMatchObject({ whole: true });
    expect(previewFile(project, 'alias.csv').version).toBeUndefined();
  });
});

describe('file names', () => {
  it('takes names every system takes', () => {
    for (const name of ['queue.csv', '.env', 'Report 2026.md', '報告.txt', 'a..b', 'console.log', 'COM10', '...x']) {
      expect(fileNameProblem(name), name).toBeUndefined();
    }
  });

  it('says why a name cannot be one', () => {
    expect(fileNameProblem('  ')).toBe('empty');
    expect(fileNameProblem('a/b')).toBe('separator');
    expect(fileNameProblem('a\\b')).toBe('separator');
    expect(fileNameProblem('..')).toBe('dots');
    expect(fileNameProblem('a\u0007')).toBe('control');
    expect(fileNameProblem('a\udc00')).toBe('control');
    expect(fileNameProblem('.Git')).toBe('git');
    expect(fileNameProblem('.git. ')).toBe('git');
    expect(fileNameProblem('.git\u200c')).toBe('git');
    expect(fileNameProblem('LPT1.log')).toBe('reserved');
    expect(fileNameProblem('a|b')).toBe('reserved');
    expect(fileNameProblem('end.')).toBe('reserved');
    expect(fileNameProblem('x'.repeat(256))).toBe('tooLong');
    expect(fileNameProblem('字'.repeat(85))).toBe(undefined);
    expect(fileNameProblem('字'.repeat(86))).toBe('tooLong');
  });

  it('tells a lone surrogate from a pair', () => {
    expect(hasLoneSurrogate('😀')).toBe(false);
    expect(hasLoneSurrogate('\ud83d')).toBe(true);
    expect(hasLoneSurrogate('a\ude00b')).toBe(true);
  });
});
