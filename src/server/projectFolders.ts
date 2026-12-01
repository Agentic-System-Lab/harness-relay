import { randomBytes } from 'node:crypto';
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
import { join, relative, sep } from 'node:path';
import { HttpError } from './errors';
import { t } from './i18n';
import type { FileChange } from '../shared/types';
import { redactKeyFormats } from './redact';
import { createWorktree, DEFAULT_EXCLUDES, diffText, ensureRepo, snapshot, unignoredFiles } from './workspace';

/*
 * Project folders (docs/architecture.md, "Project folders"): a project's folder, its root, is a git repository;
 * each chat of the project works in a folder of its own in it, `chats/<name>`, a checkout of the project
 * as it was (`createWorktree()`, from Harness Relay's snapshot of the root without `chats/`), whose files
 * Harness Relay records on the chat's branch in its own repository of the root (`projectBranch()`). The
 * other chats' folders, and files of the root whose names say they hold secrets, are kept from each run.
 */

/** The folder of a project's root its chats' folders are in. */
export const CHATS_DIR = 'chats';

export const chatsDir = (root: string): string => join(root, CHATS_DIR);

/** A chat's branch in Harness Relay's repository of its project's root, where its folder's files are recorded. */
export const projectBranch = (convId: string): string => `relay-project/${convId}`;

/** How much a chat moving into a project brings from its old folder at most. */
export const PROJECT_COPY_LIMITS = { files: 20_000, bytes: 512 * 1024 * 1024 } as const;

/**
 * A chat's folder name: its title as letters and digits (any script) joined by `-`, cut to 40, and a short
 * random part, so that it is recognized in an editor and never the same as another's (`chat` for a title
 * with neither).
 */
export function chatFolderName(title: string, random = randomBytes(3).toString('hex').slice(0, 4)): string {
  const slug = [
    ...title
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, ''),
  ]
    .slice(0, 40)
    .join('');
  return `${slug.replace(/-+$/, '') || 'chat'}-${random}`;
}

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
 * A folder made a project's root: a git repository's own top folder (one made here, with `chats/` left out of
 * git), never a folder inside another repository, which would take that repository's other files in.
 * Returns its real path.
 */
export async function projectRoot(dir: string): Promise<string> {
  const { root } = await ensureRepo(dir, [`${CHATS_DIR}/`]);
  const real = realpathSync(dir);
  if (root !== real) throw new HttpError(400, t().projectRootInRepo(root));
  return root;
}

/** The project as it is now: Harness Relay's snapshot of its root, its chats' folders left out. */
export function projectHead(root: string): Promise<{ commit: string; tree: string }> {
  return snapshot(root, [chatsDir(root)]);
}

/**
 * A new folder for a chat in the project, `chats/<name>`, a checkout of the project as it is now, its files
 * recorded on the chat's branch (`projectBranch()`). Returns where, and the snapshot it was made from.
 */
export async function makeChatFolder(root: string, title: string, convId: string): Promise<{ path: string; base: string }> {
  const chats = chatsDir(root);
  if (existsSync(chats) && !lstatSync(chats).isDirectory()) throw new HttpError(409, t().projectChatsNotFolder(chats));
  mkdirSync(chats, { recursive: true });
  let path = join(chats, chatFolderName(title));
  for (let i = 0; existsSync(path) && i < 8; i++) path = join(chats, chatFolderName(title));
  if (existsSync(path)) throw new HttpError(409, t().projectChatsNotFolder(path));
  const head = await projectHead(root);
  await createWorktree(root, path, projectBranch(convId), head.commit);
  return { path, base: head.commit };
}

const SKIPPED_DIRS = new Set(DEFAULT_EXCLUDES.filter((e) => e.endsWith('/')).map((e) => e.slice(0, -1)));

/** `path` is `dir` or inside it. */
const within = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/**
 * The files of a chat's old folder, copied into its new one when it moves into a project: what git does not
 * ignore there (tracked, or untracked and not ignored), or, in a folder that is no repository, everything but
 * `.git`, the folders of packages and builds Harness Relay leaves out of repositories, and `.env` files.
 * Never through a link, nor from inside `skip` (the new folder, the project's chats). The old folder is not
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
    if (++count > PROJECT_COPY_LIMITS.files || (bytes += st.size) > PROJECT_COPY_LIMITS.bytes) {
      throw new HttpError(413, t().projectCopyTooBig(PROJECT_COPY_LIMITS.files));
    }
    copyOne(src, to, parts, st.mode & 0o777);
  }
  return count;
}

/**
 * One file copied without following a link on either side: the source opened as it is (`O_NOFOLLOW`: a link
 * put there since it was listed is refused), and the destination's folders made one by one inside `to`, each
 * checked to be a folder and no link (a link the project holds would lead the copy elsewhere), the file made new.
 */
function copyOne(src: string, to: string, parts: readonly string[], mode: number): void {
  let dir = to;
  for (const part of parts.slice(0, -1)) {
    dir = join(dir, part);
    if (!existsSync(dir)) mkdirSync(dir);
    if (!lstatSync(dir).isDirectory()) return;
  }
  const dest = join(dir, parts[parts.length - 1]!);
  if (existsSync(dest) && !lstatSync(dest).isFile()) return;
  const nofollow = constants.O_NOFOLLOW ?? 0;
  const from = openSync(src, constants.O_RDONLY | nofollow | (constants.O_NONBLOCK ?? 0));
  try {
    if (!fstatSync(from).isFile()) return;
    const into = openSync(dest, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | nofollow, mode);
    try {
      const buf = Buffer.alloc(1024 * 1024);
      for (let n = readSync(from, buf); n > 0; n = readSync(from, buf)) writeSync(into, buf, 0, n);
    } finally {
      closeSync(into);
    }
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
        if (e.name === '.git' || SKIPPED_DIRS.has(e.name)) continue;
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
 * chats' runs may not read: not in `chats/`, `.git` or the folders of packages and builds, to a few levels.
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
      if (!e.isDirectory() || depth >= SECRET_WALK.depth || e.name === '.git' || SKIPPED_DIRS.has(e.name)) continue;
      if (dir === root && e.name === CHATS_DIR) continue;
      go(path, depth + 1);
    }
  };
  go(root, 1);
  return out;
}

/** A path's place under a folder, with `/` (for the Files panel's start), or undefined when it is not inside. */
export function placeIn(root: string, path: string): string | undefined {
  const rel = relative(root, path);
  if (!rel || rel.startsWith('..') || rel.includes(`..${sep}`)) return undefined;
  return rel.split(sep).join('/');
}

/**
 * What in a chat's change looks like it holds a secret, a line for each file (for the user, in their
 * language): a file added or changed whose name says so (`secretFile()`), or an added line holding a key in its
 * maker's format, a private key or a bearer token (`redactKeyFormats()`), or one of `known` (the values the chat
 * knows are secret). The diff is read as git cuts it (`diffText()`): what lies past its end is not looked at.
 */
export async function secretsInChange(
  root: string,
  base: string,
  head: string,
  changed: readonly FileChange[],
  known: readonly string[],
): Promise<string[]> {
  const found = new Map<string, string>();
  for (const f of changed) {
    if (f.status !== 'D' && secretFile(f.path.split('/').pop() ?? '')) found.set(f.path, t().projectSecretName(f.path));
  }
  const values = known.filter((v) => v.length > 0);
  let file = '';
  for (const line of (await diffText(root, base, head)).split('\n')) {
    if (line.startsWith('+++ ')) {
      file = line.startsWith('+++ b/') ? line.slice(6) : '';
      continue;
    }
    if (!file || !line.startsWith('+') || found.has(file)) continue;
    const added = line.slice(1);
    if (redactKeyFormats(added).hidden > 0 || values.some((v) => added.includes(v))) found.set(file, t().projectSecretLine(file));
  }
  return [...found.values()];
}

/** What a chat's turn is told when the project's changes were brought into its folder. */
export function projectBroughtNote(files: readonly string[]): string {
  const shown = files.slice(0, 20).join(', ') + (files.length > 20 ? ` and ${files.length - 20} more` : '');
  return `The project's folder changed since this chat's folder was last brought up to date (another chat shared its work, or the user changed it): its changes were brought into your folder: ${shown}.`;
}

/** What a chat's turn is told when the project's changes could not be brought into its folder. */
export function projectConflictNote(reason: string): string {
  return `The project's folder changed since this chat's folder was last brought up to date, but its changes could not be brought into your folder, which changed the same lines (git: ${reason.replace(/\s+/g, ' ').slice(0, 300)}). Read the project's version in its folder, bring what you need into your files, and share again with <task-share>.`;
}
