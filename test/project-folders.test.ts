/**
 * Project folders (`src/server/projectFolders.ts`, docs/architecture.md, "Project folders"), on real temporary git
 * repositories: a folder made a project's root (a repository's own top folder), the project's snapshot, the files a
 * chat moving in brings into its team's worktree (what git does not ignore; never links, `.git`, or `.env` in a
 * folder that is no repository), the root's files whose names say they hold secrets, and secret file names.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withLang } from '../src/server/i18n';
import {
  canChangeProjectCwd,
  canUpdateProjectExtraRoots,
  copyChatFiles,
  hasProjectRootFiles,
  projectExtraRootValid,
  projectFolderNesting,
  projectHead,
  projectReadDirs,
  projectRoot,
  projectRootDenials,
  projectRootLabels,
  secretFile,
  secretFilesIn,
  secretScan,
  secretScanPaths,
  type SecretScan,
} from '../src/server/projectFolders';
import { coverAll, coverPaths, coveredBy, protectedPathsMax, setTreeScanLimits, unseen } from '../src/server/treeScan';
import { createWorktree, setRepoStore, settleWorkspace } from '../src/server/workspace';
import { stuck } from './timeouts';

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
    expect(await projectHead(root)).toEqual(head);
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

  it('keeps protected files at every depth and past project history out of the team’s checkout and Git objects', async () => {
    await projectRoot(root);
    const nested = join(root, 'one', 'two', 'three', 'four', 'credentials');
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(nested, 'settings.json'), 'private fixture');
    writeFileSync(join(root, '.env'), 'CURRENT=fixture');
    writeFileSync(join(root, 'retired.txt'), 'past fixture');
    git(root, 'add', '-f', '.env', 'retired.txt');
    git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'history');
    const oldObject = git(root, 'rev-parse', 'HEAD:retired.txt');
    const currentObject = git(root, 'rev-parse', 'HEAD:.env');
    rmSync(join(root, 'retired.txt'));
    writeFileSync(join(root, '.env.example'), 'CURRENT=');

    const head = await projectHead(root);
    const wt = join(dir, 'team');
    await createWorktree(root, wt, 'relay/team', head.commit, true);
    expect(git(wt, 'rev-list', '--count', 'HEAD')).toBe('1');
    expect(git(wt, 'show', '-s', '--format=%ct', 'HEAD')).toBe('0');
    expect(git(wt, 'status', '--porcelain')).toBe('');
    expect(existsSync(join(wt, '.git', 'objects', 'info', 'alternates'))).toBe(false);
    const objects = git(wt, 'cat-file', '--batch-check=%(objectname)', '--batch-all-objects').split('\n');
    expect(objects).not.toContain(oldObject);
    expect(objects).not.toContain(currentObject);
    expect(existsSync(join(wt, 'one'))).toBe(false);
    expect(existsSync(join(wt, '.env'))).toBe(false);
    expect(readFileSync(join(wt, '.env.example'), 'utf8')).toBe('CURRENT=');
  });

  it('copies what git does not ignore from a chat’s old folder, never .git, links or ignored files, and leaves the old folder as it was', async () => {
    const old = join(dir, 'old');
    mkdirSync(join(old, 'lib'), { recursive: true });
    git(dir, 'init', '-q', old);
    writeFileSync(join(old, '.gitignore'), '.env\nnode_modules/\n');
    writeFileSync(join(old, 'credentials.json'), 'fixture');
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
    for (const left of ['.env', 'credentials.json', 'node_modules', 'link.md', '.git']) expect(existsSync(join(into, left))).toBe(false);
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

  it('names a repository’s .git deeper in the root, never going into it, and passes the root’s own', () => {
    mkdirSync(join(root, '.git'), { recursive: true });
    // A repository cloned inside the project, its remote's address holding a token; a submodule's link file.
    mkdirSync(join(root, 'vendor', 'lib', '.git'), { recursive: true });
    writeFileSync(join(root, 'vendor', 'lib', '.git', 'config'), '[remote "origin"]\n\turl = https://x:token@example.com/r\n');
    writeFileSync(join(root, 'vendor', 'lib', '.git', 'secrets.txt'), '');
    mkdirSync(join(root, 'mods', 'ui'), { recursive: true });
    writeFileSync(join(root, 'mods', 'ui', '.git'), 'gitdir: ../../.git/modules/ui\n');
    expect(secretFilesIn(root).sort()).toEqual([join(root, 'mods', 'ui', '.git'), join(root, 'vendor', 'lib', '.git')].sort());
  });

  it(
    'finds them at any depth and past any number of entries, none a rule would read as a pattern, and in one walk for callers at once',
    async () => {
      // Deeper than the four folders, and past the 5,000 entries, it once stopped at.
      const deep = join(root, ...Array.from({ length: 10 }, (_, i) => `d${i}`));
      mkdirSync(deep, { recursive: true });
      writeFileSync(join(deep, '.env'), 'X=1\n');
      mkdirSync(join(root, 'a-logs'));
      for (let i = 0; i < 6000; i++) writeFileSync(join(root, 'a-logs', `${i}.log`), '');
      mkdirSync(join(root, 'z-server'));
      writeFileSync(join(root, 'z-server', '.env'), 'X=2\n');
      // A folder a rule would read as a pattern (a Next.js route): its nearest folder that is not.
      mkdirSync(join(root, 'src', 'pages', '[projectId]'), { recursive: true });
      writeFileSync(join(root, 'src', 'pages', '[projectId]', 'api-keys.tsx'), '');
      const [scan, again] = await Promise.all([secretScan(root), secretScan(root)]);
      expect(again).toBe(scan);
      expect(scan.unread).toEqual([]);
      expect(scan.unreadable).toEqual([]);
      expect(covered(scan).sort()).toEqual([join(deep, '.env'), join(root, 'z-server', '.env'), join(root, 'src', 'pages')].sort());
      expect(scan.envFiles.sort()).toEqual([join(deep, '.env'), join(root, 'z-server', '.env')].sort());
      expect(secretFilesIn(root).sort()).toEqual(covered(scan).sort());
      // Past the walk's limits (here once the root is read), what it did not read is protected whole: none left out.
      setTreeScanLimits({ entries: 3 });
      try {
        const cut = await secretScan(root);
        expect(cut.unread.length).toBeGreaterThan(0);
        for (const path of [
          join(deep, '.env'),
          join(root, 'z-server', '.env'),
          join(root, 'src', 'pages', '[projectId]', 'api-keys.tsx'),
        ]) {
          expect(coveredBy(covered(cut), path)).toBe(true);
        }
      } finally {
        setTreeScanLimits();
      }
    },
    stuck(60_000),
  );

  it('protects an old chat’s checkout’s package folders whole, which its snapshots could hold', async () => {
    mkdirSync(join(root, 'node_modules', 'x'), { recursive: true });
    writeFileSync(join(root, 'node_modules', 'x', 'index.js'), '');
    writeFileSync(join(root, '.env'), 'X=1\n');
    expect(covered(await secretScan(root, true)).sort()).toEqual([join(root, '.env'), join(root, 'node_modules')].sort());
    expect(covered(await secretScan(root))).toEqual([join(root, '.env')]);
  });

  it('protects a folder named for secrets whole, and still finds the .env files in it, whose values are blanked', async () => {
    mkdirSync(join(root, 'secrets', 'db'), { recursive: true });
    writeFileSync(join(root, 'secrets', 'db', '.env'), 'X=1\n');
    mkdirSync(join(root, 'credentials-service'));
    writeFileSync(join(root, 'credentials-service', '.env.local'), 'X=2\n');
    writeFileSync(join(root, 'credentials-service', '.env.example'), 'X=\n');
    const scan = await secretScan(root);
    expect(covered(scan).sort()).toEqual([join(root, 'credentials-service'), join(root, 'secrets')].sort());
    expect(scan.envFiles.sort()).toEqual([join(root, 'credentials-service', '.env.local'), join(root, 'secrets', 'db', '.env')].sort());
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'tells the user nothing of a folder named for secrets it could not open: it is kept whole for its name, as always',
    async () => {
      mkdirSync(join(root, 'secrets'));
      mkdirSync(join(root, 'locked'));
      chmodSync(join(root, 'secrets'), 0o000);
      chmodSync(join(root, 'locked'), 0o000);
      try {
        const scan = await secretScan(root);
        expect(scan.unreadable.sort()).toEqual([join(root, 'locked'), join(root, 'secrets')].sort());
        const cover = await coverAll([{ root, paths: secretScanPaths(scan) }], protectedPathsMax().secrets);
        expect(cover.paths.sort()).toEqual([join(root, 'locked'), join(root, 'secrets')].sort());
        // Only the folder it could not look through is news.
        expect(unseen([scan], cover)).toEqual({ paths: [join(root, 'locked')], large: false, unreadable: true, folded: false });
      } finally {
        chmodSync(join(root, 'secrets'), 0o700);
        chmodSync(join(root, 'locked'), 0o700);
      }
    },
  );

  it('spells a folder one way for the walks it shares, whatever way it was given', async () => {
    writeFileSync(join(root, '.env'), 'X=1\n');
    const [a, b] = await Promise.all([secretScan(root), secretScan(join(root, 'x', '..') + sep)]);
    expect(b).toBe(a);
  });
});

/** What a run is kept from for a folder's scan (`coverPaths()` of it, as `projectDenials()` covers it). */
function covered(scan: SecretScan): string[] {
  return coverPaths(root, secretScanPaths(scan), protectedPathsMax().secrets).paths;
}

describe('the project’s folder to read', () => {
  it('is read only once its run is told what to keep from it, and never while that keeps it whole', () => {
    const root = join(tmpdir(), 'relay-read', 'game');
    const others = join(tmpdir(), 'relay-read-data', 'worktrees', 'c2');
    // Its secret files and git folder kept from the run (their deny rules win): the folder itself is read.
    expect(projectReadDirs(root, [others, join(root, '.env'), join(root, '.git')])).toEqual([root]);
    expect(projectReadDirs(join(root, '.'), [])).toEqual([root]);
    // Nothing told to keep (full access, or Windows), or no folder: none.
    expect(projectReadDirs(root, undefined)).toEqual([]);
    expect(projectReadDirs(undefined, [others])).toEqual([]);
    // The folder kept whole, or a folder above it: never also given to read.
    expect(projectReadDirs(root, [others, root])).toEqual([]);
    expect(projectReadDirs(root, [join(root, '..')])).toEqual([]);
    expect(projectReadDirs(root, [`${root}${sep}`])).toEqual([]);
    // A sibling whose name starts the same holds nothing of it.
    expect(projectReadDirs(root, [`${root}-old`])).toEqual([root]);
    if (process.platform === 'darwin' || process.platform === 'win32') {
      // Where names fold case, the folder kept whole under another case is the same folder.
      expect(projectReadDirs(root, [root.toUpperCase()])).toEqual([]);
    }
  });

  it.skipIf(process.platform === 'win32')(
    'is never read without asking on a Windows drive in WSL, whose rules hold only as spelled',
    () => {
      const denied = ['/mnt/c/Users/me/game/.env'];
      expect(projectReadDirs('/mnt/c/Users/me/game', denied, ['/mnt/c', '/mnt/d'])).toEqual([]);
      expect(projectReadDirs('/mnt/d', [], ['/mnt/c', '/mnt/d'])).toEqual([]);
      // Linux's own folders, and a folder whose name only starts like a drive, are read.
      expect(projectReadDirs('/home/me/game', ['/home/me/game/.env'], ['/mnt/c'])).toEqual(['/home/me/game']);
      expect(projectReadDirs('/mnt/cache/game', [], ['/mnt/c'])).toEqual(['/mnt/cache/game']);
    },
  );
});

describe('names', () => {
  it('knows a secret file by its name, narrower than every dotfile', () => {
    for (const n of ['.env', '.env.local', 'id_rsa', 'server.key', '.npmrc', 'credentials.json', 'my-secrets.yaml', 'api_key.txt']) {
      expect(secretFile(n)).toBe(true);
    }
    for (const n of ['.env.example', '.gitignore', '.github', 'tokenizer.ts', 'README.md']) expect(secretFile(n)).toBe(false);
  });

  it('detects whether a project root holds any non-.git, non-secret entry worth reading', () => {
    const base = mkdtempSync(join(tmpdir(), 'relay-root-files-'));
    try {
      expect(hasProjectRootFiles(join(base, 'missing'))).toBe(false);
      const empty = join(base, 'empty');
      mkdirSync(empty);
      expect(hasProjectRootFiles(empty)).toBe(false);
      mkdirSync(join(empty, '.git'));
      writeFileSync(join(empty, '.env'), 'SECRET=1\n');
      writeFileSync(join(empty, 'server.pem'), 'key\n');
      mkdirSync(join(empty, 'secrets'));
      expect(hasProjectRootFiles(empty)).toBe(false);
      // An example env template or regular source file counts as readable content.
      writeFileSync(join(empty, '.env.example'), 'SECRET=\n');
      expect(hasProjectRootFiles(empty)).toBe(true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('multi-folder project helpers', () => {
  it('labels multiple project folders by unique basename and disambiguates colliding basenames', () => {
    const unique = projectRootLabels(['/work/frontend', '/work/backend']);
    expect(unique.get('/work/frontend')).toBe('frontend');
    expect(unique.get('/work/backend')).toBe('backend');

    const colliding = projectRootLabels(['/work/apps/web', '/work/packages/web', '/work/api']);
    expect(colliding.get('/work/apps/web')).toBe('apps/web');
    expect(colliding.get('/work/packages/web')).toBe('packages/web');
    expect(colliding.get('/work/api')).toBe('api');
  });

  it('detects overlapping or nested folders (including non-existent paths through symlinked ancestors) while allowing disjoint sibling folders', () => {
    const a = join(dir, 'repo-a');
    const b = join(dir, 'repo-b');
    const sub = join(a, 'nested');
    mkdirSync(sub, { recursive: true });
    mkdirSync(b, { recursive: true });
    expect(projectFolderNesting([a, b])).toBeUndefined();
    expect(projectFolderNesting([a, sub])).toEqual([a, sub]);
    expect(projectFolderNesting([sub, a])).toEqual([sub, a]);
    expect(projectFolderNesting([a, a])).toEqual([a, a]);
    if (process.platform !== 'win32') {
      const link = join(dir, 'link-to-dir');
      symlinkSync(dir, link);
      const missingParent = join(link, 'new-parent');
      const missingChild = join(dir, 'new-parent', 'sub');
      expect(projectFolderNesting([missingParent, missingChild])).toEqual([missingParent, missingChild]);
    }
  });

  it('evaluates projectReadDirs and projectRootDenials across multiple roots independently under one shared budget', async () => {
    const extra = join(dir, 'backend');
    mkdirSync(extra, { recursive: true });
    writeFileSync(join(root, '.env'), 'A=1\n');
    writeFileSync(join(extra, '.env'), 'B=2\n');
    await projectRoot(root);
    await projectRoot(extra);
    const denials = await projectRootDenials([root, extra], true);
    expect(denials).toContain(join(root, '.env'));
    expect(denials).toContain(join(extra, '.env'));
    expect(projectReadDirs([root, extra], denials)).toEqual([root, extra]);
    // Keeping one folder whole still allows reading the other unprotected folder.
    expect(projectReadDirs([root, extra], [...denials, extra])).toEqual([root]);
  });

  it('enforces canChangeProjectCwd, canUpdateProjectExtraRoots, and projectExtraRootValid', () => {
    expect(canChangeProjectCwd(true, ['/a', '/b'], ['/a', '/b'])).toBe(true);
    expect(canChangeProjectCwd(true, ['/a', '/b'], ['/b', '/a'])).toBe(false);
    expect(canChangeProjectCwd(true, ['/a', '/b'], ['/a'])).toBe(false);
    expect(canChangeProjectCwd(true, ['/a', '/b'], ['/a', '/b', '/c'])).toBe(false);
    expect(canChangeProjectCwd(true, ['/a', '/b'], ['/x', '/b'])).toBe(false);
    expect(canChangeProjectCwd(false, ['/a'], ['/b', '/c'])).toBe(true);

    expect(
      canUpdateProjectExtraRoots({
        hasRoot: true,
        isProject: true,
        anyThreadBusy: false,
        anyUnsharedRemoved: false,
        userConfirmedRemove: false,
      }),
    ).toBe(true);
    expect(
      canUpdateProjectExtraRoots({
        hasRoot: true,
        isProject: true,
        anyThreadBusy: true,
        anyUnsharedRemoved: false,
        userConfirmedRemove: true,
      }),
    ).toBe(false);
    expect(
      canUpdateProjectExtraRoots({
        hasRoot: true,
        isProject: true,
        anyThreadBusy: false,
        anyUnsharedRemoved: true,
        userConfirmedRemove: false,
      }),
    ).toBe(false);
    expect(
      canUpdateProjectExtraRoots({
        hasRoot: true,
        isProject: true,
        anyThreadBusy: false,
        anyUnsharedRemoved: true,
        userConfirmedRemove: true,
      }),
    ).toBe(true);

    expect(projectExtraRootValid({ withinLimit: true, notDuplicate: true, notNested: true, editAllowed: true })).toBe(true);
    expect(projectExtraRootValid({ withinLimit: false, notDuplicate: true, notNested: true, editAllowed: true })).toBe(false);
    expect(projectExtraRootValid({ withinLimit: true, notDuplicate: false, notNested: true, editAllowed: true })).toBe(false);
    expect(projectExtraRootValid({ withinLimit: true, notDuplicate: true, notNested: false, editAllowed: true })).toBe(false);
    expect(projectExtraRootValid({ withinLimit: true, notDuplicate: true, notNested: true, editAllowed: false })).toBe(false);
  });
});
