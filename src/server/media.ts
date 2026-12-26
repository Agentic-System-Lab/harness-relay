import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  TEAM_WORKTREE,
  cwdsOf,
  type AgentWorktree,
  type ChatMessage,
  type Conversation,
  type SideFollowUpMessage,
  type SideFollowUpThread,
} from '../shared/types';
import { mediaType } from '../shared/media';
import { sideFollowUpMediaAllowed } from '../shared/sideFollowUp';
import { attachmentsDir, sideAttachmentsDir, sideAttachmentsRoot } from './attachments';
import { fileKey, withheldFileKeys } from './db';
import { hiddenNatively, isGit, isProtectedRootLink, isSafeConfiguredRoot } from './files';
import { DATA_DIR } from './settings';
import { safeWorktreeDir } from './workspace';

export { mediaType };

function inside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Whether `realFile` lies inside `dir` when `dir` exists on disk (returns false if `dir` does not exist). */
function insideExistingDir(realFile: string, dir: string): boolean {
  try {
    return inside(realFile, realpathSync(dir));
  } catch {
    return false;
  }
}

/**
 * The worktrees a reply's agent worked in. For an isolated turn, those holding the turn's branches
 * (one for each repository it changed): the conversation's own (the agent's, or the team's, which
 * every member works in), or for a reply copied into a branch,
 * those of the conversation it was written in (`lookup` finds a conversation; any its copied messages
 * came from, and further up for a branch of a branch), while they are there. Not the branch's own
 * worktrees for that agent, which hold other work. Otherwise the agent's worktrees.
 */
export function replyWorktrees(
  conv: Conversation,
  msg: ChatMessage,
  lookup: (id: string) => Conversation | undefined = () => undefined,
): AgentWorktree[] {
  if (msg.author.kind !== 'agent') return [];
  const own = conv.worktrees[msg.author.agentId] ?? [];
  const sets = (msg.changes ?? []).filter((c) => c.isolated && c.branch);
  if (!sets.length) return own;
  // A turn in the team's own worktrees: theirs hold its branch.
  const mine = [...own, ...(conv.worktrees[TEAM_WORKTREE] ?? [])];
  const sources = (c: Conversation) => (c.branch ? [c.branch, ...(c.branch.earlier ?? [])].map((p) => p.fromId) : []);
  const found: AgentWorktree[] = [];
  for (const changes of sets) {
    const holds = (w: AgentWorktree) => w.root === changes.root && w.branch === changes.branch;
    let wt = mine.find(holds);
    const seen = new Set([conv.id]);
    const original = conv.branch?.worktreeSources?.[changes.branch!];
    const queue = wt ? [] : original ? [original] : sources(conv);
    for (let i = 0; i < queue.length && !wt; i++) {
      const from = !seen.has(queue[i]!) ? lookup(queue[i]!) : undefined;
      seen.add(queue[i]!);
      if (!from) continue;
      wt = Object.values(from.worktrees).flat().find(holds);
      if (!wt) queue.push(...sources(from));
    }
    if (wt) found.push(wt);
  }
  return found;
}

/**
 * The directories a message's images, videos and audio may come from, in the order a relative path is
 * tried: where its agent worked (its own worktrees for an isolated turn, see `replyWorktrees`, else
 * the working directories), then the others, then the conversation's attachments. Each working
 * directory is taken inside every worktree of its repository.
 */
export function mediaRoots(conv: Conversation, msg: ChatMessage, lookup?: (id: string) => Conversation | undefined): string[] {
  const allCwds = cwdsOf(conv.settings);
  const cwds = allCwds.filter((p) => isSafeConfiguredRoot(p, allCwds));
  const own: string[] = [];
  for (const wt of replyWorktrees(conv, msg, lookup)) {
    for (const cwd of cwds) {
      try {
        // A working directory in another repository is not inside this worktree.
        if (sameRepo(wt.root, cwd)) {
          const dir = safeWorktreeDir(wt.root, cwd, wt.path);
          if (dir) own.push(dir);
        }
      } catch {
        /* not there */
      }
    }
  }
  const isolated = Boolean(msg.changes?.some((c) => c.isolated));
  const roots = own.length && isolated ? [...own, ...cwds] : [...cwds, ...own];
  return [...new Set(roots), attachmentsDir(conv.id)];
}

/**
 * The directories a private side follow-up reply's images, videos and audio may come from:
 * strictly the conversation's working directories (side follow-ups are always read-only) plus THIS
 * side thread's own isolated folder (`sideAttachmentsDir(conv.id, thread.id)`) — never the main
 * conversation's attachments folder and never another side follow-up thread's folder.
 */
export function sideFollowUpMediaRoots(conv: Conversation, thread: Pick<SideFollowUpThread, 'id'>): string[] {
  const allCwds = cwdsOf(conv.settings);
  return [...new Set(allCwds.filter((p) => isSafeConfiguredRoot(p, allCwds))), sideAttachmentsDir(conv.id, thread.id)];
}

/**
 * Resolves a media reference for a private side follow-up agent reply and enforces the Bend-verified
 * `sideFollowUpMediaAllowed()` isolation gate against the real resolved path: even when `conv.settings.cwd`
 * is an ancestor of `DATA_DIR` (e.g. running read-only on `$HOME` or the repo root), files inside
 * main `attachmentsDir(conv.id)`, sibling side threads (`sideAttachmentsRoot(conv.id)`), or other
 * conversations' attachment folders (`DATA_DIR/attachments/*`) are always refused.
 */
export function resolveSideFollowUpMedia(
  conv: Conversation,
  thread: Pick<SideFollowUpThread, 'id' | 'conversationId'> | undefined,
  sideMsg: Pick<SideFollowUpMessage, 'threadId' | 'role'> | undefined,
  ref: string,
): string | undefined {
  const sameThread = Boolean(thread && sideMsg && sideMsg.threadId === thread.id);
  const isAgentMsg = sideMsg?.role === 'agent';
  const file =
    sameThread && isAgentMsg && thread && thread.conversationId === conv.id
      ? resolveMedia(ref, sideFollowUpMediaRoots(conv, thread))
      : undefined;
  const ownSideDir = thread ? sideAttachmentsDir(conv.id, thread.id) : undefined;
  const inOwnSideDir = Boolean(file && ownSideDir && insideExistingDir(file, ownSideDir));
  const isMainAttachments = Boolean(file && insideExistingDir(file, attachmentsDir(conv.id)));
  const isOtherThreadDir = Boolean(file && insideExistingDir(file, sideAttachmentsRoot(conv.id)) && !inOwnSideDir);
  const inOtherConvAttachments = Boolean(
    file && insideExistingDir(file, join(DATA_DIR, 'attachments')) && !inOwnSideDir && !isMainAttachments && !isOtherThreadDir,
  );
  const sameConv = Boolean(thread && thread.conversationId === conv.id && !inOtherConvAttachments);
  return sideFollowUpMediaAllowed({
    sameConv,
    sameThread,
    isAgentMsg,
    isMainAttachments,
    isOtherThreadDir,
    pathAllowed: Boolean(file),
  }) && file
    ? file
    : undefined;
}

/** `cwd` is in the repository at `root` (it is the root or inside it, links resolved on both). */
function sameRepo(root: string, cwd: string): boolean {
  const rel = relative(realpathSync(root), realpathSync(cwd));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Lexical check for whether `path` inside `root` has a `.git` / hidden-Unicode segment (safe before confirming existence). */
function inGitLexical(path: string, root: string): boolean {
  return relative(root, path).split(sep).some(isGit);
}

/** Whether an existing `real` path inside `root` is in a `.git` folder (matching `files.ts` across NTFS, HFS+ and 8.3 short names). */
function inGit(real: string, root: string): boolean {
  return inGitLexical(real, root) || hiddenNatively(root, real);
}

/**
 * The real path of the file `ref` names, when it lies inside one of `roots` (after following
 * symlinks), outside `.git`, is not one the server withholds (`withheldFileKeys`), and `accept`s it.
 * A relative `ref` is resolved against each root in turn.
 */
function resolveIn(ref: string, roots: string[], accept: (real: string) => boolean): string | undefined {
  if (!ref || ref.includes('\0')) return undefined;
  for (const root of roots) {
    try {
      const realRoot = realpathSync(root);
      if (isProtectedRootLink(root, realRoot)) continue;
      const target = resolve(realRoot, ref);
      // Look nothing up outside the root, not even to follow a link: on Windows, \\host\… would
      // make this computer connect to another one (and offer it the user's credentials).
      if (!inside(target, realRoot) && !inside(target, resolve(root))) continue;
      const real = realpathSync(target);
      if (!inside(real, realRoot) || inGit(real, realRoot) || !accept(real)) continue;
      const st = statSync(real, { bigint: true });
      // Never one the server withholds (its database, the secrets' key file): a reply may name it.
      if (st.isFile() && !withheldFileKeys().has(fileKey(st))) return real;
    } catch {
      /* not there: try the next root */
    }
  }
  return undefined;
}

/**
 * The real path of the image, video or audio file `ref` names, when it is one (by extension, also after
 * following symlinks) and lies inside one of `roots`. A relative `ref` is resolved against each root.
 */
export function resolveMedia(ref: string, roots: string[]): string | undefined {
  return mediaType(ref) ? resolveIn(ref, roots, (real) => Boolean(mediaType(real))) : undefined;
}

/**
 * The real path of the file a reply links to (a PDF, slides, anything), for downloading it: inside
 * one of `roots` after following symlinks, never in `.git`. A relative `ref` is resolved against each root.
 */
export function resolveDownload(ref: string, roots: string[]): string | undefined {
  return resolveIn(ref, roots, () => true);
}

/**
 * Why `resolveDownload` gives no file for `ref`: 'outside' when it names a place outside every root
 * (also by a symlink out of one) or in `.git`; 'missing' when nothing is there or it is a folder. Like
 * resolveDownload, it looks nothing up outside the roots.
 */
export function downloadProblem(ref: string, roots: string[]): 'missing' | 'outside' {
  if (!ref || ref.includes('\0')) return 'missing';
  let within = false;
  for (const root of roots) {
    try {
      const realRoot = realpathSync(root);
      if (isProtectedRootLink(root, realRoot)) continue;
      const target = resolve(realRoot, ref);
      const base = inside(target, realRoot) ? realRoot : inside(target, resolve(root)) ? resolve(root) : undefined;
      if (!base) continue;
      if (inGitLexical(target, base)) return 'outside';
      within = true;
      let real: string;
      try {
        real = realpathSync(target);
      } catch {
        continue; // not in this root
      }
      if (!inside(real, realRoot) || inGit(real, realRoot)) return 'outside';
    } catch {
      /* the root is gone */
    }
  }
  return within ? 'missing' : 'outside';
}

/**
 * A Content-Disposition header for a file `name`: `inline` to show it, `attachment` to save it. The
 * name is percent-encoded as RFC 5987 asks (also ' ( ) *), with a plain-ASCII fallback for old clients.
 */
export function contentDisposition(kind: 'inline' | 'attachment', name: string): string {
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  const ascii = name.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** A byte range from a Range header: null when there is none (or it is not a single byte range), 'invalid' when it cannot be met. */
export function byteRange(header: string | undefined, size: number): { start: number; end: number } | null | 'invalid' {
  const m = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
  if (!m || (!m[1] && !m[2])) return null;
  let start: number;
  let end: number;
  if (m[1]) {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  } else {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  }
  return start > end || start >= size ? 'invalid' : { start, end };
}
