// What a reply made (the design language's result card, section 4): the documents a member's turn added
// or changed, as cards under its reply. Pure, for the tests: which files count, where the Files panel finds
// each one, and the lines a card previews.
import type { Conversation, FileRoot, MessageChanges } from '../shared/types';

/** The kinds of file a result card is for: what a person opens, not code. */
export type ResultKind = 'document' | 'sheet' | 'slides' | 'text' | 'image';

const KINDS: Record<string, ResultKind> = {
  pdf: 'document',
  doc: 'document',
  docx: 'document',
  odt: 'document',
  rtf: 'document',
  pages: 'document',
  xls: 'sheet',
  xlsx: 'sheet',
  ods: 'sheet',
  numbers: 'sheet',
  csv: 'sheet',
  tsv: 'sheet',
  ppt: 'slides',
  pptx: 'slides',
  odp: 'slides',
  key: 'slides',
  md: 'text',
  markdown: 'text',
  txt: 'text',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
};

/** The extensions whose opening a card shows as lines of text. */
const TEXT_PREVIEW = new Set(['md', 'markdown', 'txt', 'csv', 'tsv']);

/** At most this many cards under one reply; the rest are counted, and found in the Files panel. */
export const RESULT_LIMIT = 4;

export interface ResultFile {
  /** Absolute, with the separator of its repository's root: in the working directory (for a worktree's, once applied). */
  path: string;
  /**
   * Whose worktrees the turn wrote it in (`Conversation.worktrees`' key: an agent's id, or the team's own),
   * when its changes are there and not in the working directory yet (`MessageChanges.isolated`).
   */
  worktree?: string;
  name: string;
  /** Lower case, without the dot. */
  ext: string;
  kind: ResultKind;
  /** Its opening, as lines of text, makes its preview. */
  lines: boolean;
}

/** A file's extension, lower case without the dot ('' for none, or a dotfile's own name). */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/**
 * The results of one reply: each document-like file its turn added or changed (not one it deleted),
 * in the order of its changes, each once. `owner`: whose worktrees its isolated changes are in (`resultOwner()`).
 */
export function resultFiles(changes: readonly MessageChanges[] | undefined, owner?: string): ResultFile[] {
  const seen = new Set<string>();
  const out: ResultFile[] = [];
  for (const set of changes ?? []) {
    const sep = set.root.includes('\\') && !set.root.includes('/') ? '\\' : '/';
    for (const f of set.files) {
      if (f.status === 'D') continue;
      const name = f.path.split('/').pop() ?? f.path;
      const ext = extensionOf(name);
      const kind = KINDS[ext];
      if (!kind) continue;
      const path = set.root.replace(/[\\/]+$/, '') + sep + f.path.split('/').join(sep);
      if (seen.has(path)) continue;
      seen.add(path);
      out.push({ path, name, ext, kind, lines: TEXT_PREVIEW.has(ext), ...(set.isolated && owner ? { worktree: owner } : {}) });
    }
  }
  return out;
}

/** A path compared as the file system would: one separator, and a Windows drive's case ignored. */
function comparable(path: string): string {
  const slashes = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^[A-Za-z]:\//.test(slashes) ? slashes.toLowerCase() : slashes;
}

/**
 * Where the Files panel finds an absolute path: the root (`FileRoot.id`) holding it, the deepest when one
 * root is inside another, and the path in it, with `/`. Undefined when no root holds it.
 */
export function locateFile(roots: readonly { id: string; path: string }[], absolute: string): { root: string; path: string } | undefined {
  const target = comparable(absolute);
  let best: { root: string; path: string; depth: number } | undefined;
  for (const r of roots) {
    const base = comparable(r.path);
    if (!target.startsWith(base + '/')) continue;
    if (best && base.length <= best.depth) continue;
    // The path in the root as the file system spells it (comparable() may have lowered a drive's case).
    const rest = absolute.replace(/\\/g, '/').slice(base.length + 1);
    best = { root: r.id, path: rest, depth: base.length };
  }
  return best && { root: best.root, path: best.path };
}

/**
 * Where the Files panel finds a result: in the working directory holding it, or, for one its turn wrote in
 * a worktree, in that working directory's place in the worktree while the worktree is there (applying the
 * result brings the file into the working directory, and the worktree goes).
 */
export function locateResult(
  roots: readonly FileRoot[],
  file: Pick<ResultFile, 'path' | 'worktree'>,
): { root: string; path: string } | undefined {
  const dirs = roots.filter((r) => !r.agentId);
  const place = locateFile(dirs, file.path);
  if (!place || !file.worktree) return place;
  const dir = dirs.find((r) => r.id === place.root);
  const worktree = roots.find((r) => r.agentId === file.worktree && (r.cwd ?? 0) === (dir?.cwd ?? 0));
  return worktree ? { root: worktree.id, path: place.path } : place;
}

/** A conversation's worktrees as one string, which changes only when one comes or goes: result cards look again then. */
export function worktreesKey(worktrees: Conversation['worktrees'] | undefined): string {
  return Object.entries(worktrees ?? {})
    .flatMap(([owner, list]) => list.map((w) => `${owner}\t${w.path}`))
    .sort()
    .join('\n');
}

/** One line of Markdown as it reads: without its heading, list, quote and emphasis marks. */
function plainMarkdown(line: string): string {
  return line
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/^\s*>\s?/, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|\*|_|`)(\S(?:.*?\S)?)\1/g, '$2')
    .trim();
}

/**
 * Markdown without its HTML comments: each from `<!--` to the next `-->`, or to the end when it never
 * closes (as Markdown hides it). Again until none is left, since taking one out can join the halves of
 * another (`<<!-- a -->!-- b -->`).
 */
export function withoutComments(text: string): string {
  let rest = text;
  while (rest.includes('<!--')) {
    let out = '';
    let at = 0;
    for (;;) {
      const open = rest.indexOf('<!--', at);
      if (open < 0) {
        out += rest.slice(at);
        break;
      }
      out += rest.slice(at, open);
      const close = rest.indexOf('-->', open + 4);
      if (close < 0) break;
      at = close + 3;
    }
    rest = out;
  }
  return rest;
}

/**
 * The lines a card previews of a file's opening: at most `max` lines with words in them. Markdown reads
 * as text (no front matter, comments, rules or table borders); a CSV or TSV row is its cells, " · "
 * between them.
 */
export function previewLines(text: string, ext: string, max = 3): string[] {
  let lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (ext === 'md' || ext === 'markdown') {
    if (lines[0]?.trim() === '---') {
      const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
      if (end > 0) lines = lines.slice(end + 1);
    }
    lines = withoutComments(lines.join('\n'))
      .split('\n')
      .filter((l) => !/^\s*(?:[-*_]\s*){3,}$/.test(l) && !/^\s*\|?\s*:?-{3,}/.test(l) && !/^\s*```/.test(l))
      .map((l) =>
        /^\s*\|.*\|\s*$/.test(l)
          ? l
              .replace(/^\s*\||\|\s*$/g, '')
              .split('|')
              .map((c) => c.trim())
              .filter(Boolean)
              .join(' · ')
          : plainMarkdown(l),
      );
  } else if (ext === 'csv' || ext === 'tsv') {
    const sep = ext === 'tsv' ? '\t' : ',';
    lines = lines.map((l) =>
      l
        .split(sep)
        .map((c) => c.trim().replace(/^"(.*)"$/, '$1'))
        .filter(Boolean)
        .join(' · '),
    );
  } else lines = lines.map((l) => l.trim());
  return lines.filter((l) => l.trim()).slice(0, max);
}
