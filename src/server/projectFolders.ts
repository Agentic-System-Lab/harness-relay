import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeSync,
  type Dirent,
} from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { onWindowsDrive, wslDrives } from './executable';
import { HttpError } from './errors';
import { t } from './i18n';
import type { FileChange } from '../shared/types';
import { redactKeyFormats } from './redact';
import { costOf, coverAll, coverPaths, protectedPathsMax, scanTree, scanTreeSync, type ScanJudge, type TreeScan } from './treeScan';
import { foldCase } from './validate';
import { DEFAULT_EXCLUDES, addedLinesIn, ensureRepo, filteredSnapshot, projectGitPaths, snapshot, unignoredFiles } from './workspace';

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
export async function projectHead(root: string, exclude: string[] = []): Promise<{ commit: string; tree: string }> {
  const raw = await snapshot(root, exclude);
  return filteredSnapshot(root, raw.commit, privateProjectPath);
}

const privateProjectPath = (path: string): boolean => path.split('/').some(secretFile);

/** Server-only comparison baseline. Keep private paths a chat already had in its baseline or explicitly
 * shared, so synchronizing ordinary files cannot remove or overwrite local edits. Never checked out. */
export async function projectRebaseHead(root: string, exclude: string[], previous: string): Promise<{ commit: string; tree: string }> {
  const raw = await snapshot(root, exclude);
  return filteredSnapshot(root, raw.commit, privateProjectPath, previous);
}

const SKIPPED_DIRS = new Set(DEFAULT_EXCLUDES.filter((e) => e.endsWith('/')).map((e) => e.slice(0, -1)));

/** `path` is `dir` or inside it. */
const within = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/**
 * Short display labels for a project's folders: basename when unique, disambiguated with parent segments
 * when two folders share a basename (falling back to the full path).
 */
export function projectRootLabels(roots: readonly string[]): Map<string, string> {
  const labels = new Map<string, string>();
  if (roots.length <= 1) {
    for (const r of roots) labels.set(r, basename(r) || r);
    return labels;
  }
  const parts = roots.map((r) => ({
    root: r,
    segs: resolve(r)
      .split(/[\\/]+/)
      .filter(Boolean),
  }));
  for (const item of parts) {
    let depth = 1;
    let label = item.segs.slice(-depth).join('/') || item.root;
    while (
      depth < item.segs.length &&
      parts.some((other) => other.root !== item.root && (other.segs.slice(-depth).join('/') || other.root) === label)
    ) {
      depth++;
      label = item.segs.slice(-depth).join('/') || item.root;
    }
    labels.set(item.root, label);
  }
  return labels;
}

/**
 * Returns the first overlapping pair `[a, b]` when any two folders in `dirs` are equal or one lies inside
 * the other (resolving symlinks when present and folding case on macOS/Windows), or `undefined` when disjoint.
 */
export function projectFolderNesting(dirs: readonly string[]): [string, string] | undefined {
  const norm = dirs.map((d) => {
    try {
      return foldCase(realpathSync(d));
    } catch {
      return foldCase(resolve(d));
    }
  });
  for (let i = 0; i < norm.length; i++) {
    for (let j = i + 1; j < norm.length; j++) {
      if (within(norm[i]!, norm[j]!) || within(norm[j]!, norm[i]!)) return [dirs[i]!, dirs[j]!];
    }
  }
  return undefined;
}

/**
 * Whether `PATCH /api/conversations/:id` may save `nextCwds` on a chat (`can_change_project_cwd` in `bend/projects.bend`):
 * a chat working in its project's folders may keep the exact same folder list while editing other settings,
 * but may never change `cwd` or add/remove/reorder `extraCwds` on its own.
 */
export function canChangeProjectCwd(inProjectFolder: boolean, currentCwds: readonly string[], nextCwds: readonly string[]): boolean {
  if (!inProjectFolder) return true;
  if (currentCwds[0] !== nextCwds[0]) return false;
  if (currentCwds.length !== nextCwds.length) return false;
  return currentCwds.slice(1).every((d, i) => d === nextCwds[i + 1]);
}

/**
 * Whether `PUT /api/groups/:id/task` may update a project's `extraRoots` (`can_update_project_extra_roots` in `bend/projects.bend`):
 * requires an active project with a primary folder, no busy/running/sharing project threads, and explicit user
 * confirmation whenever removing an extra folder would discard unshared worktree changes.
 */
export function canUpdateProjectExtraRoots(o: {
  hasRoot: boolean;
  isProject: boolean;
  anyThreadBusy: boolean;
  anyUnsharedRemoved: boolean;
  userConfirmedRemove: boolean;
}): boolean {
  return o.hasRoot && o.isProject && !o.anyThreadBusy && (!o.anyUnsharedRemoved || o.userConfirmedRemove);
}

/**
 * Whether a candidate extra project folder satisfies all admission invariants (`project_extra_root_valid` in `bend/projects.bend`):
 * within `MAX_CWDS`, not a duplicate, not nested with another project folder, and allowed for edit access.
 */
export function projectExtraRootValid(o: {
  withinLimit: boolean;
  notDuplicate: boolean;
  notNested: boolean;
  editAllowed: boolean;
}): boolean {
  return o.withinLimit && o.notDuplicate && o.notNested && o.editAllowed;
}

/**
 * The files of a chat's old folder, copied into its new one when it moves into a project: what git does not
 * ignore there (tracked, or untracked and not ignored), or, in a folder that is no repository, everything but
 * `.git` and the folders of packages and builds Harness Relay leaves out. Private names are skipped in either kind of folder.
 * Never through a link, nor from inside `skip` (the worktree, the project's folder). The old folder is not
 * changed. Returns how many files were copied; a folder holding more than `PROJECT_COPY_LIMITS` is refused.
 */
export async function copyChatFiles(from: string, to: string, skip: readonly string[] = []): Promise<number> {
  const copy = await importChatFiles(from, to, skip);
  copy.commit();
  return copy.count;
}

export interface ChatFileImport {
  count: number;
  commit(): void;
  rollback(): void;
}

/** The move owns this overlay until its entire family is prepared. Rename originals out of the way so
 * rollback restores existing work, modes and hard links without copying an entire destination checkout. */
export async function importChatFiles(from: string, to: string, skip: readonly string[] = []): Promise<ChatFileImport> {
  if (!lstatSync(to).isDirectory()) throw new Error(t().noTeamWorktree);
  const scratch = mkdtempSync(join(dirname(to), '.relay-import-'));
  const undo: (() => void)[] = [];
  const commit = () => rmSync(scratch, { recursive: true, force: true });
  const rollback = () => {
    const failures: unknown[] = [];
    for (const action of undo.reverse()) {
      try {
        action();
      } catch (err) {
        failures.push(err);
      }
    }
    if (failures.length) throw new AggregateError(failures, `Could not restore the worktree at ${to}; backups are in ${scratch}`);
    commit();
  };
  try {
    const source = realpathSync(from);
    const left = [...skip, scratch].map((d) => (existsSync(d) ? realpathSync(d) : d));
    const listed = await unignoredFiles(source);
    if (listed === 'too-many') throw new HttpError(413, t().projectCopyTooBig(PROJECT_COPY_LIMITS.files));
    const files = listed ?? walk(source, left);
    let count = 0;
    let bytes = 0;
    for (const rel of files) {
      const parts = rel.split('/');
      if (parts.some((p) => p === '..' || p === '' || p.toLowerCase() === '.git' || secretFile(p))) continue;
      const src = join(source, ...parts);
      if (left.some((d) => within(src, d))) continue;
      let st;
      try {
        st = lstatSync(src);
        if (realpathSync(dirname(src)) !== dirname(src)) continue;
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      if (count + 1 > PROJECT_COPY_LIMITS.files || bytes + st.size > PROJECT_COPY_LIMITS.bytes) {
        throw new HttpError(413, t().projectCopyTooBig(PROJECT_COPY_LIMITS.files));
      }
      if (copyOne(src, to, parts, st.mode & 0o777, scratch, undo)) {
        count++;
        bytes += st.size;
      }
    }

    return { count, commit, rollback };
  } catch (err) {
    rollback();
    throw err;
  }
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
function copyOne(src: string, to: string, parts: readonly string[], mode: number, scratch: string, undo: (() => void)[]): boolean {
  let dir = to;
  for (const part of parts.slice(0, -1)) {
    dir = join(dir, part);
    const st = lstatOrUndefined(dir);
    if (!st) {
      mkdirSync(dir);
      const created = dir;
      undo.push(() => rmdirSync(created));
    } else if (!st.isDirectory()) return false;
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
    if (destSt) {
      const backup = join(scratch, String(undo.length));
      renameSync(dest, backup);
      undo.push(() => renameSync(backup, dest));
    }
    const into = openSync(dest, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | nofollow, mode);
    undo.push(() => unlinkSync(dest));
    try {
      const buf = Buffer.alloc(1024 * 1024);
      for (let n = readSync(from, buf); n > 0; n = readSync(from, buf)) {
        for (let written = 0; written < n;) written += writeSync(into, buf, written, n - written);
      }
      if (destSt) fchmodSync(into, destSt.mode & 0o777);
    } finally {
      closeSync(into);
    }
    return true;
  } finally {
    closeSync(from);
  }
}

/** A folder that is no repository, as `copyChatFiles()` takes it (relative paths with `/`). */
function walk(root: string, skip: readonly string[]): string[] {
  const out: string[] = [];
  const go = (dir: string, rel: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (secretFile(e.name) || skip.some((d) => within(join(dir, e.name), d))) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (e.name.toLowerCase() === '.git' || SKIPPED_DIRS.has(e.name)) continue;
        go(join(dir, e.name), r);
      } else if (e.isFile()) {
        if (out.length >= PROJECT_COPY_LIMITS.files) throw new HttpError(413, t().projectCopyTooBig(PROJECT_COPY_LIMITS.files));
        out.push(r);
      }
    }
  };
  go(root, '');
  return out;
}

export interface SecretScan extends TreeScan {
  /** The `.env` files of the folder's own it found, whose values `knownSecrets()` reads: in a folder named for secrets too. */
  envFiles: string[];
}

/**
 * How a folder is walked for secrets: a name that says it holds them is named (a folder whole, still gone into for
 * its `.env` files, whose values are blanked); the folders of packages and builds are passed by, but in an old chat's
 * checkout (`legacy`), whose snapshots could also hold tracked files there, protected whole; every other folder is
 * read, at any depth. The walked folder's own `.git` is passed by (`projectGitPaths()` keeps it, and where it leads,
 * from the runs); a `.git` deeper down (a repository inside it, a submodule's link) is named, never gone into: its
 * `config` can hold a remote's address with a token in it.
 */
function judgeSecrets(root: string, legacy: boolean, envFiles: string[]): ScanJudge {
  return (e, path) => {
    const dir = e.isDirectory();
    if (e.name.toLowerCase() === '.git') return dirname(path) === root ? 'pass' : 'name';
    if (secretFile(e.name)) {
      if (e.isFile() && ENV_NAME.test(e.name)) envFiles.push(path);
      return dir && !SKIPPED_DIRS.has(e.name) ? 'name-enter' : 'name';
    }
    if (!dir) return 'pass';
    if (SKIPPED_DIRS.has(e.name)) return legacy ? 'name' : 'pass';
    return 'enter';
  };
}

/** The walks running now, by folder: the members of a turn, and the values a reply's blocks are checked against, share one. */
const scanning = new Map<string, Promise<SecretScan>>();

/**
 * The files (and folders) of a folder whose names say they hold secrets (`secretFile()`), which a project's chats'
 * runs may not read, at any depth but in `.git` and the folders of packages and builds (`legacy`: an old chat's
 * checkout, see `judgeSecrets()`), and every folder the walk did not read (too many entries, too long, or one it
 * could not read), to be protected whole: as the walk found them, which `coverAll()` turns into a run's paths.
 * Without holding the event loop; one walk of a folder at a time.
 */
export function secretScan(root: string, legacy = false): Promise<SecretScan> {
  const at = resolve(root);
  const key = `${legacy ? 'legacy' : 'root'}\0${at}`;
  const running = scanning.get(key);
  if (running) return running;
  const envFiles: string[] = [];
  const done = scanTree(at, judgeSecrets(at, legacy, envFiles))
    .then((scan) => ({ ...scan, envFiles }))
    .finally(() => scanning.delete(key));
  scanning.set(key, done);
  return done;
}

/** What a scan protects: what it named, and the folders it did not read. */
export function secretScanPaths(scan: TreeScan): string[] {
  return [...scan.named, ...scan.unread, ...scan.unreadable];
}

/** Whether a project's folder exists and holds at least one non-`.git`, non-secret entry worth reading. */
export function hasProjectRootFiles(root: string): boolean {
  try {
    return readdirSync(root, { withFileTypes: true }).some((e) => e.name.toLowerCase() !== '.git' && !secretFile(e.name));
  } catch {
    return false;
  }
}

/**
 * What a read-only lead run inspecting a project's folder(s) may not read (below full access on macOS and Linux):
 * every conversation's worktree (`worktreesDir`, when it exists), every project folder's git folders (`projectGitPaths`),
 * and every project folder's secret files (`secretScan()`, covered within one shared `PROTECTED_PATHS.secrets` budget).
 */
export async function projectRootDenials(roots: string | readonly string[], literal: boolean, worktreesDir?: string): Promise<string[]> {
  const list = (typeof roots === 'string' ? [roots] : roots).map((r) => resolve(r));
  if (!list.length) return [];
  const scans = await Promise.all(list.map((r) => secretScan(r)));
  if (worktreesDir && !existsSync(worktreesDir)) {
    try {
      mkdirSync(worktreesDir, { recursive: true, mode: 0o700 });
    } catch {
      /* read-only parent or race; existsSync below checks whether it can be denied */
    }
  }
  const fixed = [
    ...new Set([...(worktreesDir && existsSync(worktreesDir) ? [worktreesDir] : []), ...list.flatMap((r) => projectGitPaths(r))]),
  ];
  const max = protectedPathsMax().secrets;
  const used = costOf(list[0]!, fixed);
  const cover = await coverAll(
    scans.map((scan, i) => ({ root: list[i]!, paths: secretScanPaths(scan), names: literal })),
    {
      paths: Math.max(1, max.paths - used.paths),
      nodes: Math.max(1, max.nodes - used.nodes),
      bytes: Math.max(Buffer.byteLength(list[0]!), max.bytes - used.bytes),
    },
  );
  return [...fixed, ...cover.paths];
}

/**
 * The project's folder(s) as ones a project chat's member may read below full access without asking (`RunOptions.readDirs`:
 * Claude Code's `Read` allow rule, Copilot's read-only paths): never a place to write. Only once the run is told what
 * to keep from them (`denied`, `projectDenials()`: their secret files, their git folders, the other chats' worktrees), whose
 * deny rules win over them, and never while they keep a folder itself whole, which an allow rule would contradict.
 * Without them (full access, which needs none, or Windows, where Claude Code has no sandbox to deny anything) none.
 * Nor in WSL for a folder on a Windows drive (`mounts`), where a sandbox's rules hold only as spelled: `.ENV` there is
 * the `.env` a rule keeps from the run, so the folder stays one the run asks about.
 */
export function projectReadDirs(
  roots: string | readonly string[] | undefined,
  denied: readonly string[] | undefined,
  mounts: readonly string[] = wslDrives(),
): string[] {
  const list = !roots ? [] : typeof roots === 'string' ? [roots] : roots;
  if (!list.length || !denied) return [];
  const allowed: string[] = [];
  for (const root of list) {
    if (!root) continue;
    const folder = resolve(root);
    if (onWindowsDrive(folder, mounts)) continue;
    const key = foldCase(folder);
    const holdsIt = (path: string) => {
      const dir = foldCase(resolve(path));
      return key === dir || key.startsWith(dir.endsWith(sep) ? dir : dir + sep);
    };
    if (!denied.some(holdsIt)) allowed.push(folder);
  }
  return allowed;
}

/**
 * The same walk's protected paths (`coverPaths()`, at most as many as a run is told), holding the event loop while
 * it reads: for scripts and tests, never for a turn.
 */
export function secretFilesIn(root: string, legacy = false): string[] {
  const at = resolve(root);
  return coverPaths(at, secretScanPaths(scanTreeSync(at, judgeSecrets(at, legacy, []))), protectedPathsMax().secrets).paths;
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
export function projectConflictNote(reason: string, folder?: string): string {
  const where = folder ? ` in "${folder}"` : '';
  return `The project's folder changed${where} since your team's worktree was last brought up to date, but its changes could not be brought into your worktree, which changed the same lines (git: ${reason.replace(/\s+/g, ' ').slice(0, 300)}). Read the project's version in its folder, bring what you need into your files, and share again with <task-share>.`;
}
