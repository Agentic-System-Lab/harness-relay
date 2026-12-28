import { describe, expect, it } from 'vitest';
import {
  codeLanguage,
  copyPlace,
  copyableText,
  crumbs,
  fileTouches,
  filterEntries,
  isMarkdown,
  joinPath,
  lineCount,
  parentPath,
  previewReadsAsPage,
  touchInside,
  zipChoice,
} from '../src/web/files';
import { TEAM_WORKTREE, type ChatMessage, type FileEntry, type FilePreview, type MessageChanges } from '../src/shared/types';

describe('file browser paths', () => {
  it('builds the breadcrumb from the root down', () => {
    expect(crumbs('')).toEqual([{ name: '', path: '' }]);
    expect(crumbs('src/web/')).toEqual([
      { name: '', path: '' },
      { name: 'src', path: 'src' },
      { name: 'web', path: 'src/web' },
    ]);
  });

  it('goes up and down a level', () => {
    expect(parentPath('src/web')).toBe('src');
    expect(parentPath('src')).toBe('');
    expect(parentPath('')).toBe('');
    expect(joinPath('', 'a.ts')).toBe('a.ts');
    expect(joinPath('src', 'a.ts')).toBe('src/a.ts');
  });
});

describe('file browser listing and preview', () => {
  const entries: FileEntry[] = [
    { name: 'Docs', kind: 'dir', size: 0, mtime: 0 },
    { name: 'readme.md', kind: 'file', size: 1, mtime: 0 },
    { name: 'app.ts', kind: 'file', size: 1, mtime: 0 },
  ];

  it('filters by name, ignoring case', () => {
    expect(filterEntries(entries, ' d').map((e) => e.name)).toEqual(['Docs', 'readme.md']);
    expect(filterEntries(entries, '')).toBe(entries);
  });

  it('recognises Markdown and guesses the code language', () => {
    expect(isMarkdown('docs/README.md')).toBe(true);
    expect(isMarkdown('notes.markdown')).toBe(true);
    expect(isMarkdown('md.ts')).toBe(false);
    expect(codeLanguage('src/App.tsx')).toBe('typescript');
    expect(codeLanguage('main.py')).toBe('python');
    expect(codeLanguage('Dockerfile')).toBe('dockerfile');
    expect(codeLanguage('styles.css')).toBe('css');
    expect(codeLanguage('LICENSE')).toBeUndefined();
  });

  it('counts lines with or without a final line break', () => {
    expect(lineCount('')).toBe(0);
    expect(lineCount('a')).toBe(1);
    expect(lineCount('a\n')).toBe(1);
    expect(lineCount('a\nb')).toBe(2);
  });

  it('reads text, a notebook, a PDF and what cannot be shown as one page in one column, but not an editor or media', () => {
    const reading = { editing: false, pdf: false };
    // Text (Markdown, code, a notebook), a file shown as unshowable, and one still loading: the pane scrolls.
    expect(previewReadsAsPage('text', reading)).toBe(true);
    expect(previewReadsAsPage('binary', reading)).toBe(true);
    expect(previewReadsAsPage(undefined, reading)).toBe(true);
    // A PDF or an Office file (including plain-text RTF), whatever the server took it for.
    expect(previewReadsAsPage('binary', { editing: false, pdf: true })).toBe(true);
    expect(previewReadsAsPage('text', { editing: false, pdf: true })).toBe(true);
    expect(previewReadsAsPage('binary', { editing: false, pdf: false, office: true })).toBe(true);
    expect(previewReadsAsPage('text', { editing: false, pdf: false, office: true })).toBe(true);
    // An image, a video or audio fits the panel; the editor's text box fills it.
    for (const kind of ['image', 'video', 'audio'] as const) expect(previewReadsAsPage(kind, reading)).toBe(false);
    expect(previewReadsAsPage('text', { editing: true, pdf: false })).toBe(false);
  });
});

describe("a file's Copy contents", () => {
  const reading = { editing: false, pdf: false, failed: false };
  const file = (preview: Partial<FilePreview>): FilePreview => ({ path: 'a', size: 1, mtime: 0, kind: 'text', whole: true, ...preview });

  it('copies a text file the server read whole and without loss, as it came', () => {
    // Code, Markdown or a notebook (their source, also while shown rendered), CRLF line breaks kept.
    expect(copyableText(file({ text: 'export const a = 1;\n' }), reading)).toBe('export const a = 1;\n');
    expect(copyableText(file({ text: '# Plan\r\n\r\n- one\r\n' }), reading)).toBe('# Plan\r\n\r\n- one\r\n');
    // One the Files panel cannot edit (no version: reached through a link) is still whole.
    expect(copyableText(file({ text: '中文', version: undefined }), reading)).toBe('中文');
    expect(copyableText(file({ text: ' ' }), reading)).toBe(' ');
  });

  it('offers none for what has no text, an empty, truncated or lossy file, a PDF, an Office file, a failed reload, or while editing', () => {
    expect(copyableText(null, reading)).toBeUndefined(); // still loading
    expect(copyableText(undefined, reading)).toBeUndefined();
    for (const kind of ['image', 'video', 'audio', 'binary'] as const) expect(copyableText(file({ kind }), reading)).toBeUndefined();
    expect(copyableText(file({ text: '' }), reading)).toBeUndefined();
    expect(copyableText(file({}), reading)).toBeUndefined();
    // Only its beginning came: a part would pass for the whole.
    expect(copyableText(file({ text: 'the beginning', truncated: true, whole: undefined }), reading)).toBeUndefined();
    expect(copyableText(file({ text: 'the beginning', truncated: true }), reading)).toBeUndefined();
    // Not valid UTF-8 (Latin-1's é shown as U+FFFD), or a NUL past what told it from binary: not the file.
    expect(copyableText(file({ text: 'caf\uFFFD', whole: undefined }), reading)).toBeUndefined();
    expect(copyableText(file({ text: 'a\u0000b', whole: undefined }), reading)).toBeUndefined();
    // A small PDF or RTF/Office file the server read as text is rendered, not copied as raw source.
    expect(copyableText(file({ text: '%PDF-1.7' }), { ...reading, pdf: true })).toBeUndefined();
    expect(copyableText(file({ text: '{\\rtf1 hello}' }), { ...reading, office: true })).toBeUndefined();
    // A reload that failed (the file gone, say): what is held is no longer what the file holds.
    expect(copyableText(file({ text: 'soon gone\n' }), { ...reading, failed: true })).toBeUndefined();
    // Its text box is there to select.
    expect(copyableText(file({ text: 'typed', version: 'v1' }), { ...reading, editing: true })).toBeUndefined();
  });

  it('goes named where that fits on one line, an icon where only that does, else under ⋯', () => {
    const widths = { label: 420, icon: 330 };
    expect(copyPlace(600, widths)).toBe('label');
    expect(copyPlace(420, widths)).toBe('label');
    // To the fraction of a pixel, as a zoomed page's widths are: a fraction short does not fit, or the row wraps.
    expect(copyPlace(419.75, widths)).toBe('icon');
    expect(copyPlace(330, widths)).toBe('icon');
    expect(copyPlace(329.98, widths)).toBe('menu');
    expect(copyPlace(518.7, { label: 518.703, icon: 470 })).toBe('icon');
    // Where the label is hidden anyway (a phone), both are the same width.
    expect(copyPlace(300, { label: 296, icon: 296 })).toBe('label');
    expect(copyPlace(290, { label: 296, icon: 296 })).toBe('menu');
  });
});

describe('downloading a folder as a ZIP file', () => {
  it('takes all of it, offers what git does not ignore when that is too much, or says it is too large', () => {
    expect(zipChoice({ all: { files: 3, bytes: 10 } })).toBe('all');
    expect(zipChoice({ all: { files: 0, bytes: 0 } })).toBe('all'); // an empty folder
    expect(zipChoice({ all: null, unignored: { files: 12, bytes: 400 } })).toBe('unignored');
    expect(zipChoice({ all: null, unignored: { files: 0, bytes: 0 } })).toBe('tooBig'); // all of it ignored
    expect(zipChoice({ all: null, unignored: null })).toBe('tooBig');
    expect(zipChoice({ all: null })).toBe('tooBig');
  });
});

describe("who of the team changed a file, from the replies' own record", () => {
  const agents = [
    { id: 'a1', name: 'Claude', provider: 'claude' as const },
    { id: 'a2', name: 'Codex', provider: 'codex' as const },
  ];
  const change = (root: string, files: [string, 'A' | 'M' | 'D'][], o: Partial<MessageChanges> = {}): MessageChanges => ({
    root,
    base: 'b',
    head: 'h',
    files: files.map(([path, status]) => ({ path, status, added: 1, deleted: 0 })),
    isolated: false,
    ...o,
  });
  const reply = (agentId: string, at: number, changes: MessageChanges[], durationMs?: number): ChatMessage => ({
    id: `m${at}`,
    author: { kind: 'agent', agentId },
    createdAt: at,
    parts: [],
    status: 'done',
    changes,
    ...(durationMs ? { meta: { durationMs } } : {}),
  });

  it('names the member whose turn changed each file last, when that turn ended, and leaves out a file deleted since', () => {
    const messages = [
      reply('a1', 1000, [
        change('/repo', [
          ['notes.md', 'A'],
          ['old.txt', 'A'],
        ]),
      ]),
      { id: 'u', author: { kind: 'user' }, createdAt: 1500, parts: [], status: 'done' } as ChatMessage,
      reply(
        'a2',
        2000,
        [
          change('/repo', [
            ['notes.md', 'M'],
            ['old.txt', 'D'],
            ['src/app.ts', 'A'],
          ]),
        ],
        500,
      ),
    ];
    const touches = fileTouches(messages, agents, { path: '/repo' }, '/repo', {});
    expect(touches.get('notes.md')).toEqual({ name: 'Codex', provider: 'codex', at: 2500 });
    expect(touches.has('old.txt')).toBe(false);
    expect(touches.get('src/app.ts')?.name).toBe('Codex');
    // A folder: the latest change to a file in it.
    expect(touchInside(touches, 'src')).toEqual({ name: 'Codex', provider: 'codex', at: 2500 });
    expect(touchInside(touches, 'docs')).toBeUndefined();
  });

  it("goes by the reply's own name and CLI, also for a member removed since", () => {
    const m = { ...reply('gone', 1000, [change('/repo', [['a.txt', 'M']])]), agentName: 'Grok', provider: 'grok' as const };
    expect(fileTouches([m], agents, { path: '/repo' }, '/repo', {}).get('a.txt')).toEqual({ name: 'Grok', provider: 'grok', at: 1000 });
  });

  it('finds the files of a folder inside the repository, by their path from that folder, and none outside it', () => {
    const messages = [
      reply('a1', 1000, [
        change('/repo', [
          ['web/index.html', 'A'],
          ['api/server.ts', 'A'],
        ]),
      ]),
    ];
    const touches = fileTouches(messages, agents, { path: '/repo/web' }, '/repo/web', {});
    expect([...touches.keys()]).toEqual(['index.html']);
  });

  it("matches Windows' paths whatever their separators and the drive letter's case", () => {
    const messages = [reply('a1', 1000, [change('C:\\Users\\me\\work', [['Docs/Notes/A.md', 'A']])])];
    const touches = fileTouches(messages, agents, { path: 'c:\\users\\me\\work\\docs' }, 'c:\\Users\\me\\WORK\\docs\\', {});
    // As the reply spells it, which is how the folder lists it.
    expect([...touches.keys()]).toEqual(['Notes/A.md']);
    // Elsewhere, letter case counts.
    expect(
      fileTouches(
        messages.map((m) => ({ ...m, changes: [change('/Repo', [['a.md', 'A']])] })),
        agents,
        { path: '/repo' },
        '/repo',
        {},
      ).size,
    ).toBe(0);
  });

  it("keeps a worktree's changes to the worktree, and the working directory's to it", () => {
    const worktrees = {
      a2: [{ root: '/repo', path: '/data/wt/a2', branch: 'relay/c/a2', base: 'b', needsReset: false }],
      [TEAM_WORKTREE]: [{ root: '/repo', path: '/data/wt/team', branch: 'relay/c/team', base: 'b', needsReset: false }],
    };
    const messages = [
      reply('a1', 1000, [change('/repo', [['main.txt', 'M']])]),
      reply('a2', 2000, [change('/repo', [['mine.txt', 'A']], { isolated: true, branch: 'relay/c/a2' })]),
      reply('a1', 3000, [change('/repo', [['team.txt', 'A']], { isolated: true, branch: 'relay/c/team' })]),
    ];
    expect([...fileTouches(messages, agents, { path: '/repo' }, '/repo', worktrees).keys()]).toEqual(['main.txt']);
    expect([...fileTouches(messages, agents, { path: '/data/wt/a2', agentId: 'a2' }, '/private/data/wt/a2', worktrees).keys()]).toEqual([
      'mine.txt',
    ]);
    const team = fileTouches(messages, agents, { path: '/data/wt/team', agentId: TEAM_WORKTREE }, '/data/wt/team', worktrees);
    expect([...team.entries()]).toEqual([['team.txt', { name: 'Claude', provider: 'claude', at: 3000 }]]);
  });
});
