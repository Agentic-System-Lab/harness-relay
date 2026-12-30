// The file browser's pure logic (paths are relative to the browsed folder and use `/`).

import {
  TEAM_WORKTREE,
  type AgentConfig,
  type ChatMessage,
  type Conversation,
  type FileEntry,
  type FilePreview,
  type FilePreviewKind,
  type Provider,
  type ZipCheck,
} from '../shared/types';

/** The breadcrumb for a folder: the root ('') first, then each folder down to `path`. */
export function crumbs(path: string): { name: string; path: string }[] {
  const parts = path.split('/').filter(Boolean);
  return [{ name: '', path: '' }, ...parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join('/') }))];
}

export function parentPath(path: string): string {
  const parts = path.split('/').filter(Boolean);
  return parts.slice(0, -1).join('/');
}

export function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

/** Entries whose name contains `query` (case-insensitive), in the same order. */
export function filterEntries(entries: FileEntry[], query: string): FileEntry[] {
  const q = query.trim().toLowerCase();
  return q ? entries.filter((e) => e.name.toLowerCase().includes(q)) : entries;
}

export function isMarkdown(name: string): boolean {
  return /\.(md|markdown|mdx)$/i.test(name);
}

const NAMED: Record<string, string> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  gemfile: 'ruby',
  rakefile: 'ruby',
  '.gitignore': 'bash',
  '.env': 'bash',
};

const BY_EXT: Record<string, string> = {
  cjs: 'javascript',
  mjs: 'javascript',
  jsx: 'javascript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  htm: 'xml',
  html: 'xml',
  svg: 'xml',
  vue: 'xml',
  zsh: 'bash',
  sh: 'bash',
  yml: 'yaml',
  toml: 'ini',
  jsonc: 'json',
  ipynb: 'json',
  lock: 'json',
  h: 'c',
  hpp: 'cpp',
  cc: 'cpp',
  kt: 'kotlin',
  rs: 'rust',
  py: 'python',
  rb: 'ruby',
  ps1: 'powershell',
};

/** The highlight.js language to try for a file name (its extension when no better guess), or undefined. */
export function codeLanguage(name: string): string | undefined {
  const base = name.split('/').pop()!.toLowerCase();
  if (NAMED[base]) return NAMED[base];
  const ext = /\.([a-z0-9]+)$/.exec(base)?.[1];
  if (!ext) return undefined;
  return BY_EXT[ext] ?? ext;
}

/** The number of lines in a text, counting a last line without a line break. */
export function lineCount(text: string): number {
  if (!text) return 0;
  const breaks = text.match(/\n/g)?.length ?? 0;
  return text.endsWith('\n') ? breaks : breaks + 1;
}

/**
 * Whether a file's preview reads as one page where the Files panel has one column (a phone, a tablet
 * standing up): its name, actions and notes scroll away with what it holds, which then has the whole
 * panel under the panel's head. Not while it is edited (its text box fills the panel), nor for an
 * image, a video or audio, which fit the panel. A PDF reads as a page, whatever the server took it for.
 */
export function previewReadsAsPage(
  kind: FilePreviewKind | undefined,
  { editing, pdf, office = false }: { editing: boolean; pdf: boolean; office?: boolean },
): boolean {
  if (editing) return false;
  return pdf || office || (kind !== 'image' && kind !== 'video' && kind !== 'audio');
}

/**
 * What a file's Copy contents puts on the clipboard, or undefined where it offers none: the text of a text
 * file the server read whole and without loss (`FilePreview.whole`: valid UTF-8 without NUL, a UTF-8 byte
 * order mark left out), as it came: Markdown's and a notebook's source, also while they are shown
 * rendered, its line breaks as the file has them. None for an image, a video, audio or what cannot be
 * shown (no text to copy); an empty file (nothing to copy); one over the preview's limit (only its
 * beginning came: a part would pass for the whole, and Download has it all); text that is not valid
 * UTF-8 or holds a NUL (shown with U+FFFD for what could not be read, or cut where it is pasted: not the
 * file); a PDF or an Office file (drawn/parsed, whatever the server took it for); after the file failed
 * to load again (what is held is no longer what the file holds); nor while it is edited (its text box is
 * there to select, and what it copied would not be what was typed).
 */
export function copyableText(
  preview: FilePreview | null | undefined,
  { editing, pdf, office = false, failed }: { editing: boolean; pdf: boolean; office?: boolean; failed: boolean },
): string | undefined {
  if (editing || pdf || office || failed || preview?.kind !== 'text' || preview.truncated || !preview.whole || !preview.text)
    return undefined;
  return preview.text;
}

/**
 * Whether the Files panel allows opening the text editor for a file (`bend/features.bend`: `office_editable`).
 * PDFs, Office/RTF files, and failed reloads never open in the plain-text editor.
 */
export function isFileEditable({
  pdf,
  office,
  failed,
  canEditPreview,
}: {
  pdf: boolean;
  office: boolean;
  failed: boolean;
  canEditPreview: boolean;
}): boolean {
  return !pdf && !office && !failed && canEditPreview;
}

/** Where a file's Copy contents goes in its actions (FileBrowser measures the widths). */
export type CopyPlace = 'label' | 'icon' | 'menu';

/**
 * Where Copy contents goes, given the room the file's actions have and their width on one line with it
 * named and with it as an icon: named where that fits, an icon where only that does, else under ⋯, so
 * that the actions stay on one line, whatever the language, the font, the file's other actions, the
 * panel's width (a phone's, a tablet's, a narrow window's) and the page's zoom. Compared as measured, to
 * the fraction of a pixel: no slack, as a fraction too wide already wraps the row.
 */
export function copyPlace(room: number, { label, icon }: { label: number; icon: number }): CopyPlace {
  if (label <= room) return 'label';
  return icon <= room ? 'icon' : 'menu';
}

/**
 * What downloading a folder as a ZIP file does, given what it would hold: all of it; or, when that is
 * too much but what git does not ignore is not (and is something), offer that; or it is too large.
 */
export function zipChoice(check: ZipCheck): 'all' | 'unignored' | 'tooBig' {
  if (check.all) return 'all';
  return check.unignored && check.unignored.files > 0 ? 'unignored' : 'tooBig';
}

/** Who of the team changed a file last, and when: the member's name and CLI as its reply has them. */
export interface FileTouch {
  name: string;
  provider?: Provider;
  /** When that turn ended (ms since the epoch). */
  at: number;
}

/** A path with `/` and no `/` at its end. */
const slashes = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '');

/** Windows' paths (with a drive letter) are the same in any letter case. */
const caseless = (path: string) => /^[A-Za-z]:/.test(path);

/**
 * `path` relative to `base` ('' for `base` itself; both with `/`), as `path` spells it; undefined when it
 * is not inside it. `fold`: compared in any letter case.
 */
function under(base: string, path: string, fold = false): string | undefined {
  const b = fold ? base.toLowerCase() : base;
  const p = fold ? path.toLowerCase() : path;
  if (p === b) return '';
  if (b === '') return path;
  return p.startsWith(`${b}/`) ? path.slice(base.length + 1) : undefined;
}

/**
 * The files the team changed in this conversation, by their path in the folder browsed (relative, with
 * `/`), each with the member whose turn changed it last (design §10.3), from what each reply records of
 * its turn (`ChatMessage.changes`): the client knows it already, the server is asked nothing. A
 * working directory (`root` without `agentId`) has the changes made in it; a worktree, those made in it
 * (`isolated`, on its branch). A file deleted since is left out; one changed outside the team (by the
 * user, say) still names the member who changed it last.
 */
export function fileTouches(
  messages: readonly ChatMessage[],
  agents: readonly Pick<AgentConfig, 'id' | 'name' | 'provider'>[],
  root: { path: string; agentId?: string },
  canonicalRoot: string,
  worktrees: Conversation['worktrees'],
): Map<string, FileTouch> {
  const touches = new Map<string, FileTouch>();
  const fold = caseless(canonicalRoot);
  for (const m of messages) {
    if (m.author.kind !== 'agent' || !m.changes?.length) continue;
    const agentId = m.author.agentId;
    const agent = agents.find((a) => a.id === agentId);
    const touch: FileTouch = {
      name: m.agentName ?? agent?.name ?? agentId,
      provider: m.provider ?? agent?.provider,
      at: m.createdAt + (m.meta?.durationMs ?? 0),
    };
    for (const c of m.changes) {
      // Where the folder browsed is in the repository the turn changed: its path from the repository's top.
      let prefix: string | undefined;
      if (!root.agentId) {
        if (!c.isolated) prefix = under(slashes(c.root), slashes(canonicalRoot), fold);
      } else if (c.isolated) {
        const wt = worktrees[root.agentId]?.find((w) => under(slashes(w.root), slashes(c.root), fold) === '');
        const ours = wt && (c.branch ? c.branch === wt.branch : root.agentId !== TEAM_WORKTREE && agentId === root.agentId);
        if (wt && ours) prefix = under(slashes(wt.path), slashes(root.path), fold);
      }
      if (prefix === undefined) continue;
      for (const f of c.files) {
        const path = under(prefix, f.path, fold);
        if (path === undefined || path === '') continue;
        if (f.status === 'D') touches.delete(path);
        else touches.set(path, touch);
      }
    }
  }
  return touches;
}

/** The latest of the team's changes to the files in folder `dir` (relative to the root), if any. */
export function touchInside(touches: ReadonlyMap<string, FileTouch>, dir: string): FileTouch | undefined {
  let latest: FileTouch | undefined;
  for (const [path, touch] of touches) if (path.startsWith(`${dir}/`) && (!latest || touch.at > latest.at)) latest = touch;
  return latest;
}
