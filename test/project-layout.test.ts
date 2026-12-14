import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/*
 * The developer guide's Project layout names every file of src/ (AGENTS.md says so, and agents read it as the
 * map), in both languages. A file added without its line fails here, with the files to add.
 */

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

/** The kinds of files the layout names one by one; `src/web/public/` it names as a folder. */
const NAMED = ['.ts', '.tsx', '.css', '.js', '.html'];

/** Every file of src/ the layout should name, as `src/server/agents/claude.ts`. */
function srcFiles(dir = 'src'): string[] {
  return readdirSync(new URL(`../${dir}/`, import.meta.url), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return path === 'src/web/public' ? [] : srcFiles(path);
    return NAMED.some((ext) => entry.name.endsWith(ext)) ? [path] : [];
  });
}

/** The layout's lines: the fenced block under its heading. */
function layout(doc: string, heading: string): string[] {
  const lines = doc.split(/\r?\n/);
  const start = lines.indexOf(heading);
  const open = lines.findIndex((line, i) => i > start && line.startsWith('```'));
  const close = lines.findIndex((line, i) => i > open && line.startsWith('```'));
  expect(start, `no "${heading}" in the developer guide`).toBeGreaterThan(-1);
  return lines.slice(open + 1, close);
}

const indent = (line: string) => line.length - line.trimStart().length;

/** A folder's entry (`components/`, `agents/`…): its line and the lines below it indented further. */
function entry(lines: string[], folder: string): string {
  const out: string[] = [];
  lines.forEach((line, i) => {
    const first = line.trimStart().split(/\s/)[0];
    if (first !== folder) return;
    out.push(line);
    for (let j = i + 1; j < lines.length && indent(lines[j]!) > indent(line); j++) out.push(lines[j]!);
  });
  return out.join('\n');
}

/** Whether `text` has `word` with no letter, digit or underscore right before or after it. */
function hasWord(text: string, word: string): boolean {
  const part = (c: string | undefined) => c !== undefined && /\w/.test(c);
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    if (!part(text[at - 1]) && !part(text[at + word.length])) return true;
  }
  return false;
}

/** The files of src/ the layout does not name. */
function unnamed(lines: string[], files: readonly string[]): string[] {
  const text = lines.join('\n');
  const components = entry(lines, 'components/');
  return files.filter((path) => {
    const parts = path.split('/');
    const name = parts[parts.length - 1]!;
    // A component by its name, in the components entry itself (a word elsewhere may be another thing's).
    if (path.startsWith('src/web/components/')) return !hasWord(components, name.slice(0, name.lastIndexOf('.')));
    // A file of a folder (agents/, publish/, locales/…), where names repeat (index.ts): in that folder's entry, or as folder/name.
    if (parts.length > 3) {
      const folder = `${parts[2]}/`;
      return !entry(lines, folder).includes(name) && !text.includes(folder + name);
    }
    return !text.includes(name);
  });
}

describe("the developer guide's Project layout", () => {
  const files = srcFiles();

  it('finds the files and the entries it checks', () => {
    expect(files.length).toBeGreaterThan(400);
    expect(files).toContain('src/server/agents/claude.ts');
    expect(files).toContain('src/web/index.html');
    expect(files.some((f) => f.startsWith('src/web/public/'))).toBe(false);
    expect(hasWord('TaskMap (its map)', 'TaskMap')).toBe(true);
    expect(hasWord('TaskMapper', 'TaskMap')).toBe(false);
    expect(hasWord('CSS Custom Highlight API', 'Highlight')).toBe(true);
    const lines = [
      '    agents/',
      '      index.ts             runners',
      '    index.ts               wiring',
      '    browser/install.ts     x',
    ];
    expect(entry(lines, 'agents/')).toBe('    agents/\n      index.ts             runners');
    expect(unnamed(lines, ['src/server/agents/index.ts', 'src/server/browser/install.ts', 'src/server/oauth/index.ts'])).toEqual([
      'src/server/oauth/index.ts',
    ]);
  });

  for (const [doc, heading] of [
    ['docs/developer-guide.md', '## Project layout'],
    ['docs/developer-guide.zh-TW.md', '## 專案結構'],
  ] as const) {
    it(`names every file of src/ (${doc})`, () => {
      const missing = unnamed(layout(read(doc), heading), files);
      expect(missing, `Add a line for each to the Project layout of ${doc} (and its other language)`).toEqual([]);
    });
  }
});
