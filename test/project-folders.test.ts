/**
 * Project folders (`src/server/projectFolders.ts`, docs/architecture.md, "Project folders"), on real temporary git
 * repositories: a folder made a project's root (a repository's own top folder), the project's snapshot, the files a
 * chat moving in brings into its team's worktree (what git does not ignore; never links, `.git`, or `.env` in a
 * folder that is no repository), the root's files whose names say they hold secrets, and secret file names.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withLang } from '../src/server/i18n';
import { copyChatFiles, projectHead, projectRoot, secretFile, secretFilesIn } from '../src/server/projectFolders';
import { createWorktree, setRepoStore, settleWorkspace } from '../src/server/workspace';

let dir: string;
let root: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-pf-')));
  root = join(dir, 'game');
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'README.md'), 'minesweeper\n');
  writeFileSync(join(root, 'src', 'board.ts'), 'export const size = 9;\n');
  setRepoStore(join(dir, 'repos'));
});

afterEach(async () => {
  await settleWorkspace();
  setRepoStore();
  rmSync(dir, { recursive: true, force: true });
});

describe('a project’s folder', () => {
  it('is made a repository of its own, and is refused inside another repository', async () => {
    expect(await projectRoot(root)).toBe(root);
    expect(existsSync(join(root, '.git'))).toBe(true);
    expect(readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8')).not.toContain('chats/');
    // Its own top folder again: fine.
    expect(await projectRoot(root)).toBe(root);
    await expect(withLang('en', () => projectRoot(join(root, 'src')))).rejects.toMatchObject({ status: 400 });
  });

  it('is snapshotted as a run’s team worktree is made from, the same tree while nothing changes', async () => {
    await projectRoot(root);
    const head = await projectHead(root);
    expect((await projectHead(root)).tree).toBe(head.tree);
    // A worktree made from it holds the project as it is, and nothing written there reaches the project.
    const wt = join(dir, 'wt', 'game');
    await createWorktree(root, wt, 'relay/c1/@team', head.commit);
    expect(readFileSync(join(wt, 'src', 'board.ts'), 'utf8')).toBe('export const size = 9;\n');
    writeFileSync(join(wt, 'rules.md'), 'Click a square.\n');
    expect(existsSync(join(root, 'rules.md'))).toBe(false);
    expect((await projectHead(root)).tree).toBe(head.tree);
    writeFileSync(join(root, 'NOTES.md'), 'x\n');
    expect((await projectHead(root)).tree).not.toBe(head.tree);
  });

  it('copies what git does not ignore from a chat’s old folder, never .git, links or ignored files, and leaves the old folder as it was', async () => {
    const old = join(dir, 'old');
    mkdirSync(join(old, 'lib'), { recursive: true });
    git(dir, 'init', '-q', old);
    writeFileSync(join(old, '.gitignore'), '.env\nnode_modules/\n');
    writeFileSync(join(old, 'lib', 'util.ts'), 'export {};\n');
    writeFileSync(join(old, '.env'), 'API_TOKEN=top-secret-Token1\n');
    mkdirSync(join(old, 'node_modules', 'x'), { recursive: true });
    writeFileSync(join(old, 'node_modules', 'x', 'index.js'), '');
    try {
      symlinkSync(join(dir, 'game', 'README.md'), join(old, 'link.md'));
    } catch {
      // No links here (Windows without the right).
    }
    const into = join(dir, 'new');
    mkdirSync(into);
    expect(await copyChatFiles(old, into)).toBe(2);
    expect(readFileSync(join(into, 'lib', 'util.ts'), 'utf8')).toBe('export {};\n');
    expect(existsSync(join(into, '.gitignore'))).toBe(true);
    for (const left of ['.env', 'node_modules', 'link.md', '.git']) expect(existsSync(join(into, left))).toBe(false);
    expect(existsSync(join(old, '.env'))).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('never copies through a link in the new folder, nor from a link in the old one', async () => {
    const outside = join(dir, 'outside');
    mkdirSync(outside);
    const into = join(dir, 'into-links');
    mkdirSync(into);
    // The new folder holds a link where the old folder has a folder of files (a link the project holds).
    symlinkSync(outside, join(into, 'docs'));
    const old = join(dir, 'old-links');
    mkdirSync(join(old, 'docs'), { recursive: true });
    writeFileSync(join(old, 'docs', 'x.md'), 'x\n');
    writeFileSync(join(old, 'keep.md'), 'k\n');
    await copyChatFiles(old, into);
    expect(existsSync(join(outside, 'x.md'))).toBe(false);
    expect(readFileSync(join(into, 'keep.md'), 'utf8')).toBe('k\n');
  });

  it('copies a folder that is no repository without .git, package folders and .env files', async () => {
    const old = join(dir, 'plain');
    mkdirSync(join(old, 'node_modules'), { recursive: true });
    writeFileSync(join(old, 'notes.md'), 'x\n');
    writeFileSync(join(old, '.env.local'), 'SECRET=1\n');
    writeFileSync(join(old, '.env.example'), 'SECRET=\n');
    writeFileSync(join(old, 'node_modules', 'a.js'), '');
    const into = join(dir, 'into');
    mkdirSync(into);
    expect(await copyChatFiles(old, into)).toBe(2);
    expect(existsSync(join(into, 'notes.md'))).toBe(true);
    expect(existsSync(join(into, '.env.example'))).toBe(true);
    expect(existsSync(join(into, '.env.local'))).toBe(false);
    expect(existsSync(join(into, 'node_modules'))).toBe(false);
  });

  it('finds the root’s files whose names say they hold secrets, not in .git or package folders', () => {
    writeFileSync(join(root, '.env'), 'X=1\n');
    writeFileSync(join(root, '.env.example'), 'X=\n');
    writeFileSync(join(root, 'src', 'tokenizer.ts'), '');
    writeFileSync(join(root, 'src', 'server.pem'), '');
    mkdirSync(join(root, '.git'), { recursive: true });
    writeFileSync(join(root, '.git', 'credentials'), '');
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    writeFileSync(join(root, 'node_modules', 'credentials.json'), '');
    expect(secretFilesIn(root).sort()).toEqual([join(root, '.env'), join(root, 'src', 'server.pem')].sort());
  });
});

describe('names', () => {
  it('knows a secret file by its name, narrower than every dotfile', () => {
    for (const n of ['.env', '.env.local', 'id_rsa', 'server.key', '.npmrc', 'credentials.json', 'my-secrets.yaml', 'api_key.txt']) {
      expect(secretFile(n)).toBe(true);
    }
    for (const n of ['.env.example', '.gitignore', '.github', 'tokenizer.ts', 'README.md']) expect(secretFile(n)).toBe(false);
  });
});
