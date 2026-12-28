// Sharing a conversation: the page the web app made of it goes up to GitHub as a secret gist, created
// with the user's own GitHub CLI (`gh`), and is read on Harness Relay's website (`site/share/`, which
// reads the gist's raw file: SHARE_VIEWER_URL), where its link (SHARE_LINK_URL) leads. The files its
// replies link to can go along, of any kind (text, PDF, slides, images…), in a second secret gist that
// git pushes them into, the page's links pointing at them there.

import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileName } from '../shared/media';
import { isProjectTaskFile, projectShareUploadMode } from '../shared/projectShare';
import { megabytesOver, replaceFileLinks, shareLinkUrl, shareSize } from '../shared/share';
import {
  GH_MIN_VERSION,
  GH_MISSING,
  GH_SIGNED_OUT,
  GIT_MISSING,
  SHARE_FILE_LINKS_MAX,
  SHARE_FILE_MAX_BYTES,
  SHARE_FILES_MAX_BYTES,
  SHARE_MAX_BYTES,
  SHARE_PROJECT_TASKS_MAX,
  type CliLoginView,
  type Conversation,
  type ProjectShareFileRef,
  type ProjectSharePageInput,
  type ShareFileInfo,
  type ShareFileRef,
  type ShareLink,
} from '../shared/types';
import { HttpError } from './errors';
import { gitCommand } from './gitProcess';
import { t } from './i18n';
import { CliLogin } from './login';
import { downloadProblem, mediaRoots, resolveDownload } from './media';
import { DATA_DIR } from './settings';
import { applyToolTelemetryEnv, GH_TELEMETRY_ENV } from './telemetry';
import { CommandNotFoundError, runProcess, tail, type SpawnOptions, type SpawnResult } from './process';
import { findGithubCli, parseGhVersion } from './githubInstall';

export { parseGhVersion } from './githubInstall';

/**
 * The page's file in its gist, which the viewer reads (`SHARE_FILE` in site/assets/share.js; as
 * gistpreview.github.io, where shares made before it are read, shows a gist's `index.html` first); no
 * file that goes along may take this name either.
 */
export const SHARE_FILE = 'index.html';

const GIST_URL = /https:\/\/gist\.github\.com\/(?:([A-Za-z0-9-]+)\/)?([0-9a-f]{20,})\b/;

/** `gh gist create` for a page on stdin: a secret gist (the default) with one HTML file. */
export function gistArgs(description: string): string[] {
  return ['gist', 'create', '--filename', SHARE_FILE, '--desc', description, '-'];
}

/** The gist's description: the conversation's title, and where it came from. */
export function gistDescription(title: string): string {
  const name = title.replace(/\s+/g, ' ').trim();
  return name ? `${name} · Harness Relay` : 'Harness Relay';
}

/**
 * The links for the gist `gh gist create` printed. Only github.com gists: the viewer reads them from
 * gist.githubusercontent.com, so one on a GitHub Enterprise host could not be shown. The share link
 * (`shareLinkUrl()`, which leads to the viewer) names the gist's owner, which gh prints in its address
 * (`https://gist.github.com/<owner>/<id>`); for an address without one, the id alone, whose owner the
 * viewer asks GitHub's API for.
 */
export function parseGistUrl(stdout: string): ShareLink | undefined {
  const m = GIST_URL.exec(stdout);
  if (!m) return undefined;
  const [gistUrl, owner, id] = [m[0], m[1], m[2]!];
  return { id, url: shareLinkUrl(owner, id), gistUrl };
}

/** A gist's id as `gh` takes it (hex only: nothing else can reach its command line). */
export function validGistId(id: string): boolean {
  return /^[0-9a-f]{20,}$/.test(id);
}

/** `gh gist delete`, without asking. */
export function deleteGistArgs(id: string): string[] {
  return ['gist', 'delete', id, '--yes'];
}

/** gh says it is not signed in to GitHub. */
export function signedOut(stderr: string): boolean {
  return /gh auth login|not logged in|authentication required|HTTP 401/i.test(stderr);
}

/**
 * gh does not know a flag or command it was given: a gh older than GH_MIN_VERSION (one before 2.66.0
 * answers `gist delete --yes` with "unknown flag: --yes" and its usage).
 */
export function ghTooOld(stderr: string): boolean {
  return /unknown (shorthand )?flag|unknown command/i.test(stderr);
}

/** What went wrong, in words for the user, when `gh` failed (to create a gist, or with `failed`, to delete one). */
export function gistError(r: Pick<SpawnResult, 'stderr' | 'timedOut'>, failed: (detail: string) => string = t().shareFailed): string {
  if (r.timedOut) return failed(t().timedOut);
  if (signedOut(r.stderr)) return t().shareSignedOut;
  const detail = r.stderr.trim().split('\n').filter(Boolean).pop() ?? '';
  return failed(detail || t().shareNoDetail);
}

/**
 * `code`: GH_MISSING or GH_SIGNED_OUT, for the UI to say what to do. `leftover`: a gist that holds
 * the files but not the page, and could not be deleted either (to be listed, so it can be removed).
 */
export class ShareError extends Error {
  constructor(
    message: string,
    public code?: typeof GH_MISSING | typeof GH_SIGNED_OUT | typeof GIT_MISSING,
    public leftover?: ShareLink,
  ) {
    super(message);
  }
}

/** The error for a `gh` that failed: not signed in (with its code), or anything else. */
function failure(r: SpawnResult, failed?: (detail: string) => string): ShareError {
  return !r.timedOut && signedOut(r.stderr) ? new ShareError(t().shareSignedOut, GH_SIGNED_OUT) : new ShareError(gistError(r, failed));
}

/**
 * The installed gh shared by sign-in, gist uploads, repository tools and watches.
 */
export function ghBin(
  env: NodeJS.ProcessEnv = process.env,
  platform: string = process.platform,
  isFile?: (path: string) => boolean,
): string {
  return findGithubCli(env, platform, isFile) ?? 'gh';
}

/**
 * gh's environment: the server's, but in a GitHub codespace (`CODESPACES=true`) without the token
 * Codespaces gives every program there (`GITHUB_TOKEN`). gh would take it before the sign-in
 * `gh auth login` keeps, and GitHub refuses it a gist ("Resource not accessible by integration": it
 * covers the codespace's repository alone). A `GH_TOKEN`, the user's own, stays.
 */
export function ghEnv(env: NodeJS.ProcessEnv = process.env, platform = process.platform): NodeJS.ProcessEnv {
  const out = { ...env };
  if (platform === 'win32') {
    // Windows passes these names case-insensitively. Normalize them before the plain object is inspected or passed to gh.
    for (const key of Object.keys(out).sort()) {
      const upper = key.toUpperCase();
      if (upper !== key && ['GH_TOKEN', 'GITHUB_TOKEN', 'CODESPACES'].includes(upper)) {
        out[upper] ??= out[key];
        delete out[key];
      }
    }
  }
  if (out.CODESPACES === 'true') delete out.GITHUB_TOKEN;
  return applyToolTelemetryEnv(out, GH_TELEMETRY_ENV, undefined, platform);
}

/**
 * `gh auth login` as the share dialog runs it: GitHub's device sign-in for github.com. Without a
 * terminal gh prints its one-time code and the link to enter it at, opens no browser, and waits until
 * the code is approved; it keeps the sign-in as it does from a terminal (in the system's credential
 * store, else in a file in its folder).
 */
export const GH_LOGIN_ARGS = ['auth', 'login', '--web', '--hostname', 'github.com'];

/** The variables gh takes a token from before any sign-in it keeps, in its order. */
export function ghTokenVariable(env: NodeJS.ProcessEnv) {
  const own = ghEnv(env);
  return (['GH_TOKEN', 'GITHUB_TOKEN'] as const).find((key) => own[key]);
}

/**
 * Signs gh in for sharing from the share dialog, with gh's own device sign-in (`CliLogin`): the code
 * and the link go to the dialog, so no terminal is needed (a phone, a codespace, a server). In gh's
 * environment for sharing (`ghEnv`): in a GitHub codespace without its own token, with which
 * `gh auth login` would not keep a sign-in. A token still there (`GH_TOKEN`, or `GITHUB_TOKEN`
 * elsewhere) is what gh signs in with, and `gh auth login` refuses to keep another: refused before
 * it starts, saying which. One at a time: a new one cancels the one before.
 */
export class GhLogin {
  private session: CliLogin | undefined;

  /** `open` starts gh's sign-in (the tests give their own). */
  constructor(
    private readonly open: (bin: string, args: string[], env: NodeJS.ProcessEnv) => CliLogin = (bin, args, env) =>
      new CliLogin(bin, args, env, undefined, () => {}),
  ) {}

  start(env: NodeJS.ProcessEnv = process.env): CliLoginView {
    const own = ghEnv(env);
    const token = ghTokenVariable(env);
    if (token) throw new HttpError(409, t().ghLoginTokenSet(token));
    this.session?.cancel();
    try {
      this.session = this.open(ghBin(own), GH_LOGIN_ARGS, own);
    } catch (err) {
      // No gh (in WSL, one only Windows has is none): said as sharing says it, for the dialog to offer installing it.
      if (err instanceof CommandNotFoundError) throw new HttpError(400, t().shareNoGh(GH_MIN_VERSION), GH_MISSING);
      throw err;
    }
    return this.session.view();
  }

  view(): CliLoginView | null {
    return this.session?.view() ?? null;
  }

  cancel(): void {
    this.session?.cancel();
  }
}

/** Runs gh, saying how to install it when it is missing. */
async function gh(
  run: (o: SpawnOptions) => Promise<SpawnResult>,
  args: string[],
  stdin?: string,
  timeoutMs = 60_000,
): Promise<SpawnResult> {
  try {
    return await run({ bin: ghBin(), args, env: ghEnv(), stdin, timeoutMs });
  } catch (err) {
    if (err instanceof CommandNotFoundError) throw new ShareError(t().shareNoGh(GH_MIN_VERSION), GH_MISSING);
    throw err;
  }
}

/** The installed gh's version, if it says. */
async function ghVersion(run: (o: SpawnOptions) => Promise<SpawnResult>): Promise<string | undefined> {
  try {
    const r = await run({ bin: ghBin(), args: ['--version'], env: ghEnv(), timeoutMs: 10_000 });
    return r.code === 0 ? parseGhVersion(r.stdout) : undefined;
  } catch {
    return undefined;
  }
}

/** The error for a gh that failed, saying which gh is needed when this one is too old. */
async function ghFailure(
  run: (o: SpawnOptions) => Promise<SpawnResult>,
  r: SpawnResult,
  failed?: (detail: string) => string,
): Promise<ShareError> {
  if (!r.timedOut && ghTooOld(r.stderr)) return new ShareError(t().ghTooOld(GH_MIN_VERSION, await ghVersion(run)));
  return failure(r, failed);
}

/** A file that goes along with the page, into the files gist: its name there, and what it holds. */
export interface GistUpload {
  name: string;
  data: Buffer;
}

/** How long git may take to push the files (up to SHARE_FILES_MAX_BYTES of them). */
const PUSH_TIMEOUT_MS = 600_000;

/**
 * What `gh api` prints of the gist it created: its id, its page on GitHub and each file's raw URL,
 * and none of the files' content (GitHub sends it all back).
 */
export const CREATED_JQ = '{id: .id, html_url: .html_url, files: [.files[] | {filename: .filename, raw_url: .raw_url}]}';

/** `gh api` creating a secret gist from the JSON body on stdin. */
export function createGistArgs(): string[] {
  return ['api', 'gists', '--method', 'POST', '--input', '-', '--jq', CREATED_JQ];
}

/**
 * The file a files gist is created with, as GitHub makes no gist without one. The commit git pushes
 * into it then holds the shared files alone: this one goes. No shared file takes its name
 * (gistFileNames), so a listing that still shows it alone is one GitHub has not updated yet.
 */
export const FILES_PLACEHOLDER = 'harness-relay.txt';

/** The body that creates the files gist: secret, holding only the placeholder (the files are pushed after). */
export function createGistBody(description: string): string {
  return JSON.stringify({
    description,
    public: false,
    files: { [FILES_PLACEHOLDER]: { content: 'Files shared with a Harness Relay page.\n' } },
  });
}

/** `gh api` reading the gist back as CREATED_JQ prints it: each file's raw URL, once git has pushed them. */
export function gistFilesArgs(id: string): string[] {
  if (!validGistId(id)) throw new Error(`not a gist id: ${id}`);
  return ['api', `gists/${id}`, '--jq', CREATED_JQ];
}

/** A token that marks one share's files gist, so it can be found again when gh could not say it made it. */
export function shareToken(): string {
  return `relay-${randomBytes(8).toString('hex')}`;
}

const TOKEN = /^relay-[0-9a-f]{16}$/;

/** The files gist's description: the page's, that it holds the files, and the share's token. */
export function filesGistDescription(description: string, token: string): string {
  return `${description} · files · ${token}`;
}

/** `gh api` listing the user's latest gists whose description holds `token`: "<id> <html_url>" a line. */
export function findGistArgs(token: string): string[] {
  if (!TOKEN.test(token)) throw new Error(`not a share token: ${token}`);
  return ['api', 'gists?per_page=100', '--jq', `.[] | select((.description // "") | contains("${token}")) | "\\(.id) \\(.html_url)"`];
}

/** The gists findGistArgs printed: their ids (hex only) and addresses. */
export function parseFoundGists(stdout: string): { id: string; url: string }[] {
  return stdout
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter(([id]) => id && validGistId(id))
    .map(([id, url]) => ({ id: id!, url: url ?? '' }));
}

/** Where GitHub serves a gist file as it is (as plain text or a download, never as a page that runs). */
const RAW_HOST = 'https://gist.githubusercontent.com/';

/** A raw URL GitHub gave, made a well-formed URL (a space it left as it is percent-encoded), when it is on RAW_HOST. */
export function rawUrl(url: string): string | undefined {
  try {
    const href = new URL(url).href;
    return href.startsWith(RAW_HOST) ? href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The gist `gh api` created, from what CREATED_JQ printed: its links (`link`, only for a github.com
 * gist, which the viewer can show), the address GitHub gave for it (`htmlUrl`, whatever the host),
 * and each file's raw URL by name. `id` alone when that is all that can be read of it (so it can
 * still be deleted).
 */
export function parseCreatedGist(stdout: string): { id?: string; link?: ShareLink; htmlUrl?: string; raw: Map<string, string> } {
  const raw = new Map<string, string>();
  let v: { id?: unknown; html_url?: unknown; files?: unknown };
  try {
    v = JSON.parse(stdout) as typeof v;
  } catch {
    return { raw };
  }
  if (!v || typeof v !== 'object') return { raw };
  const id = typeof v.id === 'string' && validGistId(v.id) ? v.id : undefined;
  if (Array.isArray(v.files)) {
    for (const f of v.files as { filename?: unknown; raw_url?: unknown }[]) {
      const url = typeof f?.raw_url === 'string' ? rawUrl(f.raw_url) : undefined;
      if (typeof f?.filename === 'string' && url) raw.set(f.filename, url);
    }
  }
  const htmlUrl = typeof v.html_url === 'string' && /^https:\/\/[^\s"'<>]+$/.test(v.html_url) ? v.html_url : undefined;
  const link = htmlUrl ? parseGistUrl(htmlUrl) : undefined;
  return { id, link: link && link.id === id ? link : undefined, htmlUrl, raw };
}

/** A files gist left on GitHub: listed in Settings by its own address on GitHub (none when GitHub gave none), with no page. */
function leftoverLink(id: string, htmlUrl?: string): ShareLink {
  return { id, url: '', gistUrl: htmlUrl ?? '' };
}

/** A gist's page on GitHub, when GitHub gave no address for it (github.com takes the id alone). */
export function gistPage(id: string, htmlUrl?: string): string {
  return htmlUrl ?? `https://gist.github.com/${id}`;
}

/**
 * What the user is told when a files gist fails: it was deleted again (`undone`), it is still on GitHub
 * (`leftover`, at `url`), or whether it was made cannot be told (`unknown`); and that it is not on
 * github.com (`notGithub`). A share says it of its page's files, a problem report of its screenshots.
 */
export interface FilesGistWords {
  undone: (detail: string) => string;
  leftover: (detail: string, url: string) => string;
  unknown: (detail: string, token: string) => string;
  notGithub: string;
}

/** A shared page's files (in the request's language, so made per call). */
const shareWords = (): FilesGistWords => ({
  undone: t().shareFilesUndone,
  leftover: (detail) => t().shareFilesLeftover(detail),
  unknown: t().shareFilesUnknown,
  notGithub: t().shareNotGithub,
});

/**
 * How long gh may take to put the page up: up to SHARE_MAX_BYTES of it, sent as JSON (a 9.9 MB page of
 * tags alone took 9 seconds on a fast line, and would take minutes on a slow one).
 */
export const PAGE_TIMEOUT_MS = 300_000;

/** Creates the page's gist: one index.html, read from stdin. */
async function createPageGist(html: string, description: string, run: (o: SpawnOptions) => Promise<SpawnResult>): Promise<ShareLink> {
  const r = await gh(run, gistArgs(description), html, PAGE_TIMEOUT_MS);
  const link = r.code === 0 ? parseGistUrl(r.stdout) : undefined;
  if (link) return link;
  throw r.code === 0 ? new ShareError(t().shareFailed(t().shareNoUrl)) : await ghFailure(run, r);
}

/**
 * Deletes a files gist that should not stay, because of `reason`: the error then says so, and, when
 * it could not be deleted, carries it (`leftover`, without gh's code: what the user must be told first
 * is that the files are still on GitHub).
 */
async function dropFilesGist(
  run: (o: SpawnOptions) => Promise<SpawnResult>,
  gist: { id: string; url?: string },
  reason: ShareError,
  words: FilesGistWords,
  onExtraLeftover?: (leftover: ShareLink) => void,
): Promise<never> {
  const d = await gh(run, deleteGistArgs(gist.id)).catch(() => undefined);
  if (d?.code === 0) {
    throw new ShareError(words.undone(reason.message), reason.leftover ? undefined : reason.code, reason.leftover);
  }
  if (reason.leftover && reason.leftover.id !== gist.id) onExtraLeftover?.(reason.leftover);
  throw new ShareError(words.leftover(reason.message, gistPage(gist.id, gist.url)), undefined, leftoverLink(gist.id, gist.url));
}

/**
 * gh could not say whether it made the files gist (it timed out, or printed nothing to go on): looks
 * for it by the share's token among the user's latest gists, and deletes what it finds.
 */
async function dropLostFilesGist(
  run: (o: SpawnOptions) => Promise<SpawnResult>,
  token: string,
  reason: ShareError,
  words: FilesGistWords,
): Promise<never> {
  const r = await gh(run, findGistArgs(token)).catch(() => undefined);
  if (r?.code !== 0) throw new ShareError(words.unknown(reason.message, token));
  const found = parseFoundGists(r.stdout);
  if (!found.length) throw reason; // none was made
  let left: { id: string; url: string } | undefined;
  for (const g of found) {
    const d = await gh(run, deleteGistArgs(g.id)).catch(() => undefined);
    if (d?.code !== 0) left ??= g;
  }
  if (left) {
    throw new ShareError(
      words.leftover(reason.message, gistPage(left.id, left.url || undefined)),
      undefined,
      leftoverLink(left.id, left.url || undefined),
    );
  }
  throw new ShareError(words.undone(reason.message), reason.code);
}

// --- Pushing the files into their gist ---------------------------------------------------

/** Where git reaches a gist on github.com (`id` hex only). */
export function gistGitUrl(id: string): string {
  if (!validGistId(id)) throw new Error(`not a gist id: ${id}`);
  return `https://gist.github.com/${id}.git`;
}

/** `s` as one word for sh, which runs a git credential helper that starts with `!` (on Windows too). */
export function shellWord(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * What every git command of a share runs with: signed in by gh alone (`gh auth git-credential`, the
 * helper `gh auth setup-git` sets up, in place of any the user has), and none of the user's hooks or
 * commit signing.
 */
export function gitConfig(gh: string): string[] {
  return [
    '-c',
    'credential.helper=',
    '-c',
    `credential.helper=!${shellWord(gh)} auth git-credential`,
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'push.gpgSign=false',
  ];
}

/** What tells git which repository to use, from the server's own environment: never inherited. */
const GIT_REPO_ENV = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
];

/**
 * git's environment: gh's (`ghEnv`: it signs git in), without a repository to fall back on, the commit by Harness Relay,
 * never asking for a password (no terminal, no askpass program: when gh cannot sign git in, it fails),
 * and HTTPS the only way to reach a remote, whatever a configuration rewrites its address to (no
 * `ssh` with its command, no `file` or `ext` that run one here).
 */
export function gitEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {
    ...ghEnv(env),
    GIT_AUTHOR_NAME: 'Harness Relay',
    GIT_AUTHOR_EMAIL: 'harness-relay@localhost',
    GIT_COMMITTER_NAME: 'Harness Relay',
    GIT_COMMITTER_EMAIL: 'harness-relay@localhost',
    GIT_TERMINAL_PROMPT: '0',
    // Set but empty: git then tries neither core.askPass nor SSH_ASKPASS.
    GIT_ASKPASS: '',
    GIT_ALLOW_PROTOCOL: 'https',
  };
  for (const k of GIT_REPO_ENV) delete out[k];
  return out;
}

type GistGit = (args: string[], o?: { stdin?: string | Buffer; timeoutMs?: number }) => Promise<string>;

/** Resolve Git once and use the same executable for the preflight and all commands of a share. */
async function gistGit(run: (o: SpawnOptions) => Promise<SpawnResult>): Promise<GistGit> {
  const env = gitEnv();
  const bin = await gitCommand(env);
  return async (args, o = {}) => {
    let r: SpawnResult;
    try {
      r = await run({ bin, args, env, stdin: o.stdin, timeoutMs: o.timeoutMs ?? 60_000 });
    } catch (err) {
      if (err instanceof CommandNotFoundError) throw new ShareError(t().gitMissing, GIT_MISSING);
      throw err;
    }
    if (r.code === 0) return r.stdout.trim();
    throw new ShareError(t().shareFilesFailed(r.timedOut ? t().timedOut : tail(r.stderr, 300) || t().shareNoDetail));
  };
}

/** A git object id (SHA-1, or SHA-256). */
const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** The branch a gist's HEAD names. */
const BRANCH = /^refs\/heads\/[A-Za-z0-9._/-]+$/;

/** What git printed, when it is what it should be (an object id, a branch); otherwise a ShareError. */
function checked(value: string, pattern: RegExp): string {
  if (pattern.test(value)) return value;
  throw new ShareError(t().shareFilesFailed(value || t().shareNoDetail));
}

/**
 * Where the temporary clones of files gists go: in Harness Relay's own data folder, never the system's
 * temporary folder, which a sandboxed agent may write to (Codex's `workspace-write` does): one that
 * changed a clone's configuration while the files go up could have git run a command of its choosing,
 * outside the sandbox.
 */
export function shareTmpRoot(): string {
  return join(DATA_DIR, 'tmp');
}

/** The temporary clone of one share, in `root`. */
const CLONE_PREFIX = 'share-';

/**
 * Removes the temporary clones shares left behind when the server stopped during them (with up to
 * SHARE_FILES_MAX_BYTES of files each): for the server's start, when no share is being made.
 */
export async function clearShareTmp(root: string = shareTmpRoot()): Promise<void> {
  let names: string[];
  try {
    names = await readdir(root);
  } catch {
    return; // none yet
  }
  await Promise.all(names.filter((n) => n.startsWith(CLONE_PREFIX)).map((n) => rm(join(root, n), { recursive: true, force: true })));
}

/** The names no shared file takes in its gist: the page's, and the files gist's placeholder. */
const RESERVED_NAMES = new Set([SHARE_FILE, FILES_PLACEHOLDER].map((n) => n.toLowerCase()));

/** Each name as gistFileNames makes them: clean, never reserved or GitHub's own, and each once. */
function checkNames(files: GistUpload[]): void {
  const seen = new Set<string>();
  for (const { name } of files) {
    const key = name.toLowerCase();
    if (name !== gistFileName(name) || RESERVED_NAMES.has(key) || GITHUB_NAMES.test(name) || seen.has(key)) {
      throw new Error(`not a name for a file in the gist: ${JSON.stringify(name)}`);
    }
    seen.add(key);
  }
}

/** Strict page names for a multi-page project gist: `index.html` plus unique `task-<n>.html` subpages. */
function checkPageNames(pages: GistUpload[]): void {
  const seen = new Set<string>();
  let hasIndex = false;
  for (const { name } of pages) {
    const key = name.toLowerCase();
    if (name === SHARE_FILE) hasIndex = true;
    else if (!isProjectTaskFile(name)) throw new Error(`not a project share page name: ${JSON.stringify(name)}`);
    if (seen.has(key)) throw new Error(`duplicate project share page name: ${JSON.stringify(name)}`);
    seen.add(key);
  }
  if (!hasIndex) throw new Error('project share gist missing index.html');
}

async function pushBlobsToGist(
  id: string,
  entries: GistUpload[],
  commitMessage: string,
  run: (o: SpawnOptions) => Promise<SpawnResult> = runProcess,
  root: string = shareTmpRoot(),
  resolvedGit?: GistGit,
): Promise<void> {
  const git = resolvedGit ?? (await gistGit(run));
  await mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(root, CLONE_PREFIX));
  try {
    const repo = join(dir, 'gist.git');
    const config = gitConfig(ghBin());
    // `--template=`: no hooks or other files from the user's templates.
    await git([...config, 'clone', '--bare', '--quiet', '--template=', gistGitUrl(id), repo], { timeoutMs: 120_000 });
    const at = [...config, '--git-dir', repo];
    const branch = checked(await git([...at, 'symbolic-ref', 'HEAD']), BRANCH);
    let tree = '';
    for (const f of entries) {
      const blob = checked(await git([...at, 'hash-object', '-w', '--no-filters', '--stdin'], { stdin: f.data }), OBJECT_ID);
      // `mktree -z` takes each name as it is (checked names hold no slash, control character or NUL).
      tree += `100644 blob ${blob}\t${f.name}\0`;
    }
    const treeId = checked(await git([...at, 'mktree', '-z'], { stdin: tree }), OBJECT_ID);
    const commit = checked(await git([...at, 'commit-tree', treeId, '-p', 'HEAD', '-m', commitMessage]), OBJECT_ID);
    await git([...at, 'push', '--quiet', '--no-verify', gistGitUrl(id), `${commit}:${branch}`], { timeoutMs: PUSH_TIMEOUT_MS });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Pushes the files into the gist (made with only its placeholder) as one commit that holds them
 * alone. A bare clone in a temporary folder of its own under `root` (see shareTmpRoot: out of the
 * agents' reach, so its configuration is the one git made) takes the files' bytes as they were read,
 * through git's plumbing: nothing is written under their names, so any name a gist can have works,
 * and none of the user's filters touch them. gh signs git in to push, over HTTPS only (gitEnv).
 */
export async function pushToGist(
  id: string,
  files: GistUpload[],
  run: (o: SpawnOptions) => Promise<SpawnResult> = runProcess,
  root: string = shareTmpRoot(),
  resolvedGit?: GistGit,
): Promise<void> {
  checkNames(files);
  return pushBlobsToGist(id, files, 'Files shared with a Harness Relay page', run, root, resolvedGit);
}

/** Pushes a shared project's `index.html` and `task-<n>.html` pages into one secret gist commit. */
export async function pushPagesToGist(
  id: string,
  pages: GistUpload[],
  run: (o: SpawnOptions) => Promise<SpawnResult> = runProcess,
  root: string = shareTmpRoot(),
  resolvedGit?: GistGit,
): Promise<void> {
  checkPageNames(pages);
  return pushBlobsToGist(id, pages, 'Project shared from Harness Relay', run, root, resolvedGit);
}

/** How many times the gist is read back for its files' raw URLs, while GitHub does not list them all yet. */
const READ_BACK_TRIES = 3;

/** Each file's raw URL in the gist git pushed them into (undefined for one GitHub does not list). */
async function pushedUrls(
  run: (o: SpawnOptions) => Promise<SpawnResult>,
  id: string,
  files: GistUpload[],
  wait: (ms: number) => Promise<void>,
): Promise<(string | undefined)[]> {
  for (let tries = 1; ; tries++) {
    const r = await gh(run, gistFilesArgs(id));
    if (r.code !== 0) throw await ghFailure(run, r);
    const raw = parseCreatedGist(r.stdout).raw;
    const urls = files.map((f) => raw.get(f.name));
    if (urls.every(Boolean) || tries >= READ_BACK_TRIES) return urls;
    await wait(tries * 1000);
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** How shareToGist goes about a share with files, and filesToGist about its gist (all optional: tests set them). */
export interface ShareOptions {
  /** Marks the files gist (filesGistDescription); a new one when not given. */
  token?: string;
  /** Waits before the gist is read back again. */
  wait?: (ms: number) => Promise<void>;
  /**
   * Told of the files gist as soon as it is made, before anything goes into it, as it would be left
   * (without a page): so it can be recorded, in case the server stops before the share is done.
   */
  onFilesGist?: (gist: ShareLink) => void;
  /**
   * Told of a secondary orphaned gist when both the files gist and a multi-page stub gist fail to
   * delete on rollback, so Settings can track both unfinished gists instead of dropping one.
   */
  onExtraLeftover?: (gist: ShareLink) => void;
  /** Where the temporary clone goes (pushToGist). */
  tmpRoot?: string;
  /**
   * Whether filesToGist reads back each file's raw URL (the default: a share's page links to them). A
   * report's screenshots need only the gist's page, so GitHub being slow to list them fails nothing.
   */
  readBack?: boolean;
}

/**
 * A secret gist of `files` alone (`run` spawns `gh` and `git`, fakes in tests): `gh api` creates it
 * with a placeholder, described with a token (filesGistDescription), git pushes the files into it (a
 * gist made through GitHub's API holds text only), then `gh api` reads back each file's raw URL (none
 * with `readBack: false`: `urls` is then empty). If
 * the files cannot go up, the gist is deleted again; if that fails too, the error says so (`words`) and
 * carries it (`leftover`). When gh cannot say whether it made the gist, it is looked for by its token.
 */
export async function filesToGist(
  description: string,
  files: GistUpload[],
  run: (o: SpawnOptions) => Promise<SpawnResult> = runProcess,
  o: ShareOptions = {},
  words: FilesGistWords = shareWords(),
): Promise<{ gist: { id: string; url?: string }; urls: string[] }> {
  checkNames(files); // before anything is made
  const git = await gistGit(run);
  await git(['--version'], { timeoutMs: 4000 });
  const token = o.token ?? shareToken();

  const r = await gh(run, createGistArgs(), createGistBody(filesGistDescription(description, token)));
  const created = r.code === 0 ? parseCreatedGist(r.stdout) : undefined;
  if (!created?.id) {
    // GitHub said no: nothing was made.
    if (r.code !== 0 && !r.timedOut) throw await ghFailure(run, r);
    return dropLostFilesGist(run, token, new ShareError(t().shareFailed(r.timedOut ? t().timedOut : t().shareNoUrl)), words);
  }
  const gist = { id: created.id, url: created.htmlUrl };
  let urls: (string | undefined)[];
  try {
    o.onFilesGist?.(leftoverLink(gist.id, gist.url));
    if (!created.link) throw new ShareError(words.notGithub);
    await pushToGist(created.id, files, run, o.tmpRoot, git);
    urls = o.readBack === false ? [] : await pushedUrls(run, created.id, files, o.wait ?? sleep);
  } catch (err) {
    return dropFilesGist(run, gist, err instanceof ShareError ? err : new ShareError((err as Error).message), words);
  }
  if (urls.some((u) => !u)) return dropFilesGist(run, gist, new ShareError(t().shareNoFileUrl), words);
  return { gist, urls: urls as string[] };
}

/**
 * Creates the share: `run` spawns `gh` and `git` (fakes in tests). Without files, one secret gist of
 * the page (index.html). With `files`, whose places the page's placeholder links (src/shared/share.ts)
 * name, two secret gists:
 *
 * 1. the files (filesToGist), with each file's raw URL;
 * 2. the page, as without files, its links pointing at those raw URLs.
 *
 * They are kept apart so that the page's gist holds the page alone, as a share without files does
 * (they came apart for gistpreview.github.io, which shares were read on before the viewer: it reads
 * GitHub's API, which gives a gist's files only so much content in all, about 900 KB in a real test,
 * in name order, so that a large file named before index.html left it a blank page). If the files or
 * the page cannot go up, the files gist is deleted again; if that fails too, the error says so and
 * carries it (`leftover`).
 */
export async function shareToGist(
  html: string,
  description: string,
  run: (o: SpawnOptions) => Promise<SpawnResult> = runProcess,
  files: GistUpload[] = [],
  o: ShareOptions = {},
): Promise<ShareLink> {
  if (!files.length) return createPageGist(html, description, run);
  const words = shareWords();
  const { gist, urls } = await filesToGist(description, files, run, o, words);
  const page = replaceFileLinks(html, (n) => urls[n]);
  const bytes = Buffer.byteLength(page);
  if (bytes > SHARE_MAX_BYTES)
    return dropFilesGist(run, gist, new ShareError(t().shareTooLarge(megabytesOver(bytes), shareSize(SHARE_MAX_BYTES))), words);
  try {
    return { ...(await createPageGist(page, description, run)), filesGist: gist.id };
  } catch (err) {
    return dropFilesGist(run, gist, err instanceof ShareError ? err : new ShareError((err as Error).message), words);
  }
}

/**
 * Creates a multi-page secret gist (`index.html` + `task-<n>.html`):
 * - When all UTF-8 HTML pages fit together inside `SHARE_MAX_BYTES`, uploads them atomically in
 *   one `gh api gists --method POST` call (no git clone/push round-trip needed).
 * - When the combined multi-page project exceeds `SHARE_MAX_BYTES` (while each individual page is
 *   within `SHARE_MAX_BYTES`), creates the gist with an `index.html` stub and pushes all pages in
 *   one hardened git plumbing commit (`pushPagesToGist`).
 */
async function createMultiPageGist(
  pages: GistUpload[],
  description: string,
  run: (o: SpawnOptions) => Promise<SpawnResult>,
  o: ShareOptions = {},
): Promise<ShareLink> {
  checkPageNames(pages);
  const filesObj: Record<string, { content: string }> = {};
  for (const p of pages) filesObj[p.name] = { content: p.data.toString('utf8') };
  const inlineBody = JSON.stringify({ description, public: false, files: filesObj });
  if (Buffer.byteLength(inlineBody) <= SHARE_MAX_BYTES) {
    const r = await gh(run, createGistArgs(), inlineBody, PAGE_TIMEOUT_MS);
    const created = r.code === 0 ? parseCreatedGist(r.stdout) : undefined;
    if (!created?.id) {
      throw r.code !== 0 && !r.timedOut
        ? await ghFailure(run, r)
        : new ShareError(t().shareFailed(r.timedOut ? t().timedOut : t().shareNoUrl));
    }
    if (!created.link) {
      await gh(run, deleteGistArgs(created.id)).catch(() => undefined);
      throw new ShareError(t().shareNotGithub);
    }
    return created.link;
  }

  const git = await gistGit(run);
  await git(['--version'], { timeoutMs: 4000 });
  const stubBody = JSON.stringify({
    description,
    public: false,
    files: { [SHARE_FILE]: { content: '<!-- Harness Relay project share -->\n' } },
  });
  const r = await gh(run, createGistArgs(), stubBody, PAGE_TIMEOUT_MS);
  const created = r.code === 0 ? parseCreatedGist(r.stdout) : undefined;
  if (!created?.id) {
    throw r.code !== 0 && !r.timedOut
      ? await ghFailure(run, r)
      : new ShareError(t().shareFailed(r.timedOut ? t().timedOut : t().shareNoUrl));
  }
  const link = created.link;
  try {
    if (!link) throw new ShareError(t().shareNotGithub);
    await pushPagesToGist(created.id, pages, run, o.tmpRoot, git);
    return link;
  } catch (err) {
    const reason = err instanceof ShareError ? err : new ShareError((err as Error).message);
    const d = await gh(run, deleteGistArgs(created.id)).catch(() => undefined);
    if (d?.code === 0) throw reason;
    throw new ShareError(t().sharePageLeftover(reason.message), undefined, leftoverLink(created.id, created.htmlUrl));
  }
}

/**
 * Shares a project as one secret page gist (`index.html` alone via `gh gist create`, or
 * `[index.html, task-1.html, ...]` pushed via git when task subpages are included), plus an optional
 * second secret gist for linked files (`filesToGist`), whose raw URLs replace `relay-share-file:<n>`
 * across `index.html` and every task subpage.
 */
export async function shareProjectToGist(
  indexHtml: string,
  subpages: ProjectSharePageInput[],
  description: string,
  run: (o: SpawnOptions) => Promise<SpawnResult> = runProcess,
  files: GistUpload[] = [],
  o: ShareOptions = {},
): Promise<ShareLink> {
  const uploadPages = async (index: string, subs: ProjectSharePageInput[]): Promise<ShareLink> => {
    if (projectShareUploadMode(subs.length) === 'single-gist') return createPageGist(index, description, run);
    const entries: GistUpload[] = [
      { name: SHARE_FILE, data: Buffer.from(index, 'utf8') },
      ...subs.map((p) => ({ name: p.file, data: Buffer.from(p.html, 'utf8') })),
    ];
    return createMultiPageGist(entries, description, run, o);
  };
  if (!files.length) return uploadPages(indexHtml, subpages);
  const words = shareWords();
  const { gist, urls } = await filesToGist(description, files, run, o, words);
  const rewrittenIndex = replaceFileLinks(indexHtml, (n) => urls[n]);
  const indexBytes = Buffer.byteLength(rewrittenIndex);
  if (indexBytes > SHARE_MAX_BYTES) {
    return dropFilesGist(run, gist, new ShareError(t().shareTooLarge(megabytesOver(indexBytes), shareSize(SHARE_MAX_BYTES))), words);
  }
  const rewrittenSubs: ProjectSharePageInput[] = [];
  for (const sub of subpages) {
    const html = replaceFileLinks(sub.html, (n) => urls[n]);
    const bytes = Buffer.byteLength(html);
    if (bytes > SHARE_MAX_BYTES) {
      return dropFilesGist(run, gist, new ShareError(t().shareTooLarge(megabytesOver(bytes), shareSize(SHARE_MAX_BYTES))), words);
    }
    rewrittenSubs.push({ file: sub.file, html });
  }
  try {
    return { ...(await uploadPages(rewrittenIndex, rewrittenSubs)), filesGist: gist.id };
  } catch (err) {
    return dropFilesGist(run, gist, err instanceof ShareError ? err : new ShareError((err as Error).message), words, o.onExtraLeftover);
  }
}

// --- The files a shared page links to -------------------------------------------------

/** The longest a file's name in the gist may be, percent-encoded as it is in its raw URL. */
const NAME_MAX = 240;

/** Characters macOS leaves out when it compares names, as git does when it looks for `.git`. */
const IGNORED = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g;

/**
 * A name git keeps for itself, in the spellings git looks for (any case, with characters macOS
 * ignores, or as Windows shortens `.git`, `.gitmodules` and `.gitattributes`): `.git`, and
 * `.gitmodules`, `.gitattributes`… whose content GitHub checks on a push. A commit with one could be
 * refused.
 */
export function gitOwnName(name: string): boolean {
  return /^(\.git|git~\d|gitmod~\d|gi7eba~\d|gitatt~\d|gi7d29~\d)/.test(name.replace(IGNORED, '').toLowerCase());
}

/**
 * `name` without folders (a gist has none), control characters or broken UTF-16, and never one git
 * keeps for itself (it gets a `_` in front), split into its stem and extension.
 */
function cleanName(name: string): [stem: string, ext: string] {
  let n = name
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '_')
    .replace(/[\\/\x00-\x1f\x7f]/g, '_')
    .trim();
  if (!n || /^\.+$/.test(n)) n = 'file';
  if (gitOwnName(n)) n = `_${n}`;
  const dot = n.lastIndexOf('.');
  return dot > 0 && n.length - dot <= 16 ? [n.slice(0, dot), n.slice(dot)] : [n, ''];
}

/** `stem` + `tail` (a suffix and the extension), the stem cut short (with …) so the whole fits in NAME_MAX. */
function fitName(stem: string, tail: string): string {
  if (encodeURIComponent(stem + tail).length <= NAME_MAX) return stem + tail;
  const chars = Array.from(stem);
  while (chars.length > 1 && encodeURIComponent(`${chars.join('')}…${tail}`).length > NAME_MAX) chars.pop();
  return `${chars.join('')}…${tail}`;
}

/** `name` made fit for a gist: no folders (a gist has none), no control characters, not too long. */
export function gistFileName(name: string): string {
  const [stem, ext] = cleanName(name);
  return fitName(stem, ext);
}

/** The names GitHub gives a gist's unnamed files itself (its API asks that no file be named so). */
const GITHUB_NAMES = /^gistfile\d+(\.[^.]*)?$/i;

/**
 * Each file's name in the gist: its own (see gistFileName), made unique ignoring letter case, as
 * `report-2.md` after a `report.md`, and never the page's (`index.html`), the files gist's
 * placeholder's or one of GitHub's own.
 */
export function gistFileNames(names: string[]): string[] {
  const taken = new Set(RESERVED_NAMES);
  return names.map((raw) => {
    const [stem, ext] = cleanName(raw);
    let candidate = fitName(stem, ext);
    // The suffix goes before the extension, the stem cut shorter for it when the name is long.
    for (let i = 2; taken.has(candidate.toLowerCase()) || GITHUB_NAMES.test(candidate); i++) candidate = fitName(stem, `-${i}${ext}`);
    taken.add(candidate.toLowerCase());
    return candidate;
  });
}

/** The file links a request names: at most SHARE_FILE_LINKS_MAX. Undefined when they are not valid. */
export function parseShareFileRefs(v: unknown): ShareFileRef[] | undefined {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > SHARE_FILE_LINKS_MAX) return undefined;
  const refs: ShareFileRef[] = [];
  for (const r of v as { messageId?: unknown; path?: unknown }[]) {
    if (typeof r?.messageId !== 'string' || !r.messageId || r.messageId.length > 200) return undefined;
    if (typeof r.path !== 'string' || !r.path || r.path.length > 4096) return undefined;
    refs.push({ messageId: r.messageId, path: r.path });
  }
  return refs;
}

/** Parses cross-task + goal attachment file refs for a project share request. */
export function parseProjectShareFileRefs(v: unknown): ProjectShareFileRef[] | undefined {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > SHARE_FILE_LINKS_MAX) return undefined;
  const refs: ProjectShareFileRef[] = [];
  for (const raw of v as Record<string, unknown>[]) {
    if (!raw || typeof raw !== 'object') return undefined;
    if (raw.kind === 'reply') {
      if (typeof raw.conversationId !== 'string' || !raw.conversationId || raw.conversationId.length > 200) return undefined;
      if (typeof raw.messageId !== 'string' || !raw.messageId || raw.messageId.length > 200) return undefined;
      if (typeof raw.path !== 'string' || !raw.path || raw.path.length > 4096) return undefined;
      refs.push({ kind: 'reply', conversationId: raw.conversationId, messageId: raw.messageId, path: raw.path });
    } else if (raw.kind === 'goal') {
      if (typeof raw.attachmentId !== 'string' || !raw.attachmentId || raw.attachmentId.length > 200) return undefined;
      if (typeof raw.name !== 'string' || !raw.name || raw.name.length > 400) return undefined;
      refs.push({ kind: 'goal', attachmentId: raw.attachmentId, name: raw.name });
    } else {
      return undefined;
    }
  }
  return refs;
}

/** Parses the task subpages array of a project share request (`task-1.html`..`task-9999.html`, unique, non-empty). */
export function parseProjectSharePages(v: unknown): ProjectSharePageInput[] | undefined {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > SHARE_PROJECT_TASKS_MAX) return undefined;
  const seen = new Set<string>();
  const pages: ProjectSharePageInput[] = [];
  for (const raw of v as { file?: unknown; html?: unknown }[]) {
    if (!raw || typeof raw !== 'object') return undefined;
    if (typeof raw.file !== 'string' || !isProjectTaskFile(raw.file)) return undefined;
    if (typeof raw.html !== 'string' || !raw.html.trim()) return undefined;
    const key = raw.file.toLowerCase();
    if (seen.has(key)) return undefined;
    seen.add(key);
    pages.push({ file: raw.file, html: raw.html });
  }
  return pages;
}

/**
 * Resolves and measures files linked from a shared project (reply file links across its tasks plus
 * regular-file goal attachments). Each reply link is strictly validated against its own task's
 * `mediaRoots` (`resolveDownload`, never `.git`, never outside); each goal attachment is strictly
 * read from `storedGoalFile(attachmentId)` scoped to `groupId`.
 */
export async function findProjectShareFiles(
  refs: ProjectShareFileRef[],
  o: {
    taskConv: (convId: string) => Conversation | undefined;
    lookupConv: (convId: string) => Conversation | undefined;
    storedGoalFile: (attachmentId: string) => { name: string; bytes: Uint8Array; files?: unknown } | undefined;
  },
): Promise<FoundShareFile[]> {
  const found = new Map<string, FoundShareFile>();
  for (const [i, ref] of refs.entries()) {
    if (ref.kind === 'goal') {
      const stored = o.storedGoalFile(ref.attachmentId);
      const isRegular = stored && !stored.files;
      const key = isRegular ? `goal\0${ref.attachmentId}` : `missing\0goal\0${ref.attachmentId}`;
      const known = found.get(key);
      if (known) {
        known.info.refs.push(i);
        continue;
      }
      if (!isRegular) {
        found.set(key, { info: { name: fileName(ref.name), path: ref.name, refs: [i], problem: 'missing' } });
        continue;
      }
      const size = stored.bytes.byteLength;
      const tooLarge = size > SHARE_FILE_MAX_BYTES;
      found.set(key, {
        info: {
          name: fileName(stored.name),
          path: stored.name,
          size,
          refs: [i],
          ...(tooLarge ? { problem: 'too-large' } : {}),
        },
        ...(tooLarge ? {} : { data: Buffer.from(stored.bytes.buffer, stored.bytes.byteOffset, stored.bytes.byteLength) }),
      });
      continue;
    }
    const conv = o.taskConv(ref.conversationId);
    const msg = conv?.messages.find((m) => m.id === ref.messageId);
    const roots = conv && msg ? mediaRoots(conv, msg, o.lookupConv) : [];
    const real = msg ? resolveDownload(ref.path, roots) : undefined;
    const problem = real ? undefined : msg ? downloadProblem(ref.path, roots) : 'missing';
    const key = real ?? `${problem}\0${ref.conversationId}\0${ref.path}`;
    const known = found.get(key);
    if (known) {
      known.info.refs.push(i);
      continue;
    }
    const file: FoundShareFile = {
      info: { name: fileName(ref.path), path: ref.path, refs: [i], ...(problem ? { problem } : {}) },
    };
    if (real) {
      file.real = real;
      await measureShareFile(file);
    }
    found.set(key, file);
  }
  return [...found.values()];
}

/**
 * A file the links point to: what the share dialog is told of it, where it is (`real`, when the
 * reply's download link would serve it) and, once readShareFile read it, what it holds.
 */
export interface FoundShareFile {
  info: ShareFileInfo;
  real?: string;
  data?: Buffer;
}

/**
 * The files `refs` (links of the messages up to and including `upTo`, or of all of them) point to,
 * each once (by real path), in the order first linked: only what the reply's download link would
 * serve (inside the chat's working directory, the agent's worktree or the attachments, never `.git`;
 * see resolveDownload), each measured but not read (readShareFile reads one). A link to a message
 * outside that range, or to none, finds nothing; so does every link when `upTo` names no message.
 * `lookup` finds another conversation: a reply copied into a branch reads from the worktree it was made in.
 */
export async function findShareFiles(
  conv: Conversation,
  refs: ShareFileRef[],
  upTo?: string,
  lookup?: (id: string) => Conversation | undefined,
): Promise<FoundShareFile[]> {
  const end = upTo === undefined ? conv.messages.length - 1 : conv.messages.findIndex((m) => m.id === upTo);
  const range = conv.messages.slice(0, end + 1);
  const found = new Map<string, FoundShareFile>();
  for (const [i, ref] of refs.entries()) {
    const msg = range.find((m) => m.id === ref.messageId);
    const roots = msg ? mediaRoots(conv, msg, lookup) : [];
    const real = msg ? resolveDownload(ref.path, roots) : undefined;
    const problem = real ? undefined : msg ? downloadProblem(ref.path, roots) : 'missing';
    // The same file, also by another path or from another reply, goes in once.
    const key = real ?? `${problem}\0${ref.path}`;
    const known = found.get(key);
    if (known) {
      known.info.refs.push(i);
      continue;
    }
    const file: FoundShareFile = { info: { name: fileName(ref.path), path: ref.path, refs: [i], ...(problem ? { problem } : {}) } };
    if (real) {
      file.real = real;
      await measureShareFile(file);
    }
    found.set(key, file);
  }
  return [...found.values()];
}

/** How much readAtMost reads at a time (memory for the rest is taken only as the file has it). */
const CHUNK = 1 << 20;

/**
 * How a shared file is opened: never through a link put in its place since its real path was found
 * (only the last part of the path is checked), and without waiting for a writer when it was swapped
 * for a named pipe (where the system knows these flags).
 */
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * The first `max` bytes of the file (all of it when it is shorter), however much it holds; only a
 * regular file. `noFollow` false (Windows has no `O_NOFOLLOW`): the path's own entry is checked to
 * be the file opened, not a link to it.
 */
export async function readAtMost(path: string, max: number, noFollow = constants.O_NOFOLLOW !== undefined): Promise<Buffer> {
  const fh = await open(path, noFollow ? READ_FLAGS : READ_FLAGS & ~(constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await fh.stat();
    if (!opened.isFile()) throw new Error(`not a file: ${path}`);
    if (!noFollow) {
      const entry = await lstat(path);
      if (entry.isSymbolicLink() || entry.ino !== opened.ino || entry.dev !== opened.dev) throw new Error(`not a file: ${path}`);
    }
    const chunks: Buffer[] = [];
    let got = 0;
    while (got < max) {
      const buf = Buffer.allocUnsafe(Math.min(CHUNK, max - got));
      const { bytesRead } = await fh.read(buf, 0, buf.length, got);
      if (!bytesRead) break;
      chunks.push(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
      got += bytesRead;
    }
    return Buffer.concat(chunks, got);
  } finally {
    await fh.close();
  }
}

/** A file found for a share measured into `file`: its size, or why it cannot go along (too large, or gone). */
export async function measureShareFile(
  file: FoundShareFile,
  sizeOf: (path: string) => Promise<number> = async (path) => (await stat(path)).size,
): Promise<void> {
  if (!file.real) return;
  try {
    const size = await sizeOf(file.real);
    file.info.size = size;
    if (size > SHARE_FILE_MAX_BYTES) file.info.problem = 'too-large';
  } catch {
    file.info.problem = 'missing';
  }
}

/**
 * Reads a file found for a share, that can go along, into `file` (`data`, and its size as read): never
 * more than `max` + 1 bytes, also when it grew after it was measured. One that grew past `max` is too
 * large then, and nothing of it is kept. One that is no longer a regular file there is `missing`.
 */
export async function readShareFile(file: FoundShareFile, max = SHARE_FILE_MAX_BYTES): Promise<void> {
  if (!file.real || file.info.problem) return;
  try {
    const data = await readAtMost(file.real, max + 1);
    file.info.size = data.length;
    if (data.length > max) file.info.problem = 'too-large';
    else file.data = data;
  } catch {
    file.info.problem = 'missing';
  }
}

/**
 * Reads the files found for a share (readShareFile), in order, until one cannot go along: never more
 * than `total` bytes of them in all, and one more, also when they grew after they were measured. One
 * that does not fit in the room left is left unread, its size the room left and one more, so that
 * they come to more than `total` (refused as too many bytes); one too large on its own is `too-large`.
 */
export async function readShareFiles(found: FoundShareFile[], max = SHARE_FILE_MAX_BYTES, total = SHARE_FILES_MAX_BYTES): Promise<void> {
  let left = total;
  for (const f of found) {
    const room = Math.min(max, left);
    // In-memory project goal attachment (already loaded from SQLite/attachment store, no disk path).
    if (f.data && !f.real) {
      f.info.size = f.data.length;
      if (f.data.length > max) {
        f.info.problem = 'too-large';
        f.data = undefined;
        return;
      }
      if (f.data.length > room) {
        f.info.size = room + 1;
        f.data = undefined;
        return;
      }
      left -= f.data.length;
      continue;
    }
    await readShareFile(f, room);
    if (f.info.problem === 'too-large' && room < max) {
      delete f.info.problem; // it may fit on its own: it is the total that is too large
      return;
    }
    if (f.info.problem) return;
    left -= f.data!.length;
  }
}

/**
 * Deletes the gist; one already gone (deleted on GitHub) counts as deleted. gh says the same "not found
 * or not owned by you" for a gist of another account (gh signed in to another one since), which is
 * still online: so a gist is only taken for gone when GitHub cannot find it either.
 */
export async function unshareGist(id: string, run: (o: SpawnOptions) => Promise<SpawnResult> = runProcess): Promise<void> {
  const r = await gh(run, deleteGistArgs(id));
  if (r.code === 0) return;
  if (!r.timedOut && /\b404\b|not found/i.test(r.stderr)) {
    const check = await gh(run, gistExistsArgs(id));
    if (check.code === 0) throw new ShareError(t().unshareNotOwner);
    if (/\b404\b|not found/i.test(check.stderr)) return;
    throw failure(check, t().unshareFailed);
  }
  throw await ghFailure(run, r, t().unshareFailed);
}

/** Asks GitHub for the gist (a secret gist can be read by anyone with its id), printing nothing. */
export function gistExistsArgs(id: string): string[] {
  return ['api', `gists/${id}`, '--silent'];
}
