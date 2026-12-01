import { describe, expect, it } from 'vitest';
import type { MessageChanges } from '../src/shared/types';
import { extensionOf, locateFile, locateResult, previewLines, resultFiles, withoutComments, worktreesKey } from '../src/web/results';

const set = (root: string, files: [string, 'A' | 'M' | 'D'][]): MessageChanges => ({
  root,
  base: 'a',
  head: 'b',
  isolated: false,
  files: files.map(([path, status]) => ({ path, status, added: 1, deleted: 0 })),
});

describe("a reply's results", () => {
  it('are the documents its turn added or changed, not code, nor what it deleted, each once', () => {
    const files = resultFiles([
      set('/work/app', [
        ['src/index.ts', 'M'],
        ['docs/Weekly report.md', 'A'],
        ['quotes/報價比較.pdf', 'A'],
        ['old.docx', 'D'],
        ['data/q3.CSV', 'M'],
        ['chart.png', 'A'],
        ['README', 'M'],
      ]),
      set('/work/app', [['docs/Weekly report.md', 'M']]),
    ]);
    expect(files.map((f) => [f.path, f.kind, f.lines])).toEqual([
      ['/work/app/docs/Weekly report.md', 'text', true],
      ['/work/app/quotes/報價比較.pdf', 'document', false],
      ['/work/app/data/q3.CSV', 'sheet', true],
      ['/work/app/chart.png', 'image', false],
    ]);
    expect(files[1]!.name).toBe('報價比較.pdf');
    expect(resultFiles(undefined)).toEqual([]);
  });

  it("join a Windows repository's root with its own separator", () => {
    expect(resultFiles([set('C:\\Users\\me\\work\\', [['notes/summary.md', 'A']])])[0]!.path).toBe(
      'C:\\Users\\me\\work\\notes\\summary.md',
    );
  });

  it("take a file's extension, never a dotfile's name", () => {
    expect(extensionOf('a.tar.GZ')).toBe('gz');
    expect(extensionOf('.env')).toBe('');
    expect(extensionOf('Makefile')).toBe('');
  });
});

describe('where the Files panel finds a result', () => {
  const roots = [
    { id: 'cwd', path: '/work/app' },
    { id: 'agent-1', path: '/data/worktrees/agent-1' },
    { id: 'cwd:1', path: '/work/app/packages/site' },
  ];

  it('is the deepest root holding it, and the path in it with /', () => {
    expect(locateFile(roots, '/work/app/docs/a.md')).toEqual({ root: 'cwd', path: 'docs/a.md' });
    expect(locateFile(roots, '/work/app/packages/site/b.md')).toEqual({ root: 'cwd:1', path: 'b.md' });
    expect(locateFile(roots, '/data/worktrees/agent-1/c.pdf')).toEqual({ root: 'agent-1', path: 'c.pdf' });
  });

  it('is nowhere for a path outside every root, or a root itself, or a sibling sharing its start', () => {
    expect(locateFile(roots, '/elsewhere/a.md')).toBeUndefined();
    expect(locateFile(roots, '/work/app')).toBeUndefined();
    expect(locateFile(roots, '/work/apple/a.md')).toBeUndefined();
  });

  it("ignores a Windows drive's case and its separators", () => {
    expect(locateFile([{ id: 'cwd', path: 'C:\\Work\\App' }], 'c:\\Work\\App\\Notes\\a.md')).toEqual({ root: 'cwd', path: 'Notes/a.md' });
  });
});

describe('where the Files panel finds a result a turn wrote in a worktree', () => {
  const isolated = (root: string, files: [string, 'A' | 'M' | 'D'][]): MessageChanges => ({
    ...set(root, files),
    isolated: true,
    branch: 'relay/a955ebd5/@team',
  });
  const roots = [
    { id: 'cwd', path: '/work/app' },
    { id: 'cwd:1', path: '/work/app/packages/site', cwd: 1 },
    { id: '@team', path: '/data/worktrees/c/@team-1/app', agentId: '@team' },
    { id: '@team:1', path: '/data/worktrees/c/@team-1/app/packages/site', agentId: '@team', cwd: 1 },
  ];

  it("names whose worktrees an isolated change is in, and nobody's for one in the working directory", () => {
    expect(resultFiles([isolated('/work/app', [['docs/spec.md', 'A']])], '@team')[0]).toMatchObject({
      path: '/work/app/docs/spec.md',
      worktree: '@team',
    });
    expect(resultFiles([set('/work/app', [['docs/spec.md', 'A']])], '@team')[0]!.worktree).toBeUndefined();
  });

  it('is in the worktree while it is there, at the working directory’s place in it', () => {
    expect(locateResult(roots, { path: '/work/app/docs/spec.md', worktree: '@team' })).toEqual({ root: '@team', path: 'docs/spec.md' });
    expect(locateResult(roots, { path: '/work/app/packages/site/b.md', worktree: '@team' })).toEqual({ root: '@team:1', path: 'b.md' });
  });

  it('is in the working directory once the worktree is gone (its result applied), or for a change made there', () => {
    const applied = roots.filter((r) => !('agentId' in r));
    expect(locateResult(applied, { path: '/work/app/docs/spec.md', worktree: '@team' })).toEqual({ root: 'cwd', path: 'docs/spec.md' });
    expect(locateResult(roots, { path: '/work/app/docs/spec.md' })).toEqual({ root: 'cwd', path: 'docs/spec.md' });
  });

  it('is in no one else’s worktree', () => {
    const others = [
      { id: 'cwd', path: '/work/app' },
      { id: 'agent-1', path: '/data/worktrees/c/agent-1/app', agentId: 'agent-1' },
    ];
    expect(locateResult(others, { path: '/work/app/docs/spec.md', worktree: '@team' })).toEqual({ root: 'cwd', path: 'docs/spec.md' });
  });

  it('keys the worktrees so that the key changes only when one comes or goes', () => {
    const wt = (path: string) => ({ root: '/work/app', path, branch: 'relay/a955ebd5/@team', base: 'a', needsReset: false });
    expect(worktreesKey(undefined)).toBe('');
    expect(worktreesKey({ '@team': [wt('/data/1')], b: [wt('/data/2')] })).toBe(
      worktreesKey({ b: [wt('/data/2')], '@team': [wt('/data/1')] }),
    );
    expect(worktreesKey({ '@team': [wt('/data/1')] })).not.toBe(worktreesKey({ '@team': [wt('/data/3')] }));
  });
});

describe('the lines a result card previews', () => {
  it('reads Markdown as text: no front matter, comments, marks, rules or code fences', () => {
    const md = [
      '---',
      'title: Weekly',
      '---',
      '<!-- draft -->',
      '# **Weekly** report',
      '',
      '---',
      '- [x] Shipped the [new sign-in](https://example.com)',
      '> Waiting on `legal`',
      '```',
      '1. Fourth line',
    ].join('\n');
    expect(previewLines(md, 'md')).toEqual(['Weekly report', 'Shipped the new sign-in', 'Waiting on legal']);
  });

  it('shows a table row of Markdown, or a CSV or TSV row, as its cells', () => {
    expect(previewLines('| Vendor | Price |\n| --- | --- |\n| A | 120 |', 'md')).toEqual(['Vendor · Price', 'A · 120']);
    expect(previewLines('vendor,"price",weeks\r\nA,120,6\n\nB,140,2\nC,150,1', 'csv')).toEqual([
      'vendor · price · weeks',
      'A · 120 · 6',
      'B · 140 · 2',
    ]);
    expect(previewLines('a\tb\n1\t2', 'tsv')).toEqual(['a · b', '1 · 2']);
  });

  it('leaves no HTML comment in Markdown, one that taking another out makes, nor an unclosed one', () => {
    expect(withoutComments('a<!-- x -->b<!--y-->c')).toBe('abc');
    expect(withoutComments('<<!-- a -->!-- b -->text')).toBe('text');
    expect(withoutComments('<!<!---->-- hidden -->shown')).toBe('shown');
    expect(withoutComments('Intro\n<!-- never closed\nhidden')).toBe('Intro\n');
    expect(previewLines('<<!-- a -->!-- b -->\n# Title', 'md')).toEqual(['Title']);
  });

  it('takes at most three lines with words, trimmed', () => {
    expect(previewLines('\n  one  \n\ntwo\nthree\nfour', 'txt')).toEqual(['one', 'two', 'three']);
    expect(previewLines('', 'txt')).toEqual([]);
  });
});
