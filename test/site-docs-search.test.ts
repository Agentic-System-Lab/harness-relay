import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  closedAround,
  highlight,
  indexPage,
  pageToMarkdown,
  resultsLabel,
  searchDocs,
  sectionHref,
  settlePages,
  STATE_WORDS,
  stateWords,
} from '../site/assets/docs.js';
import { DOC_PAGES } from './site-pages';

// Search and "copy page" for the docs (site/assets/docs.js). The pages stay hand-written HTML: search indexes
// that HTML, and copy turns the same HTML into Markdown. The browser wiring is checked by opening the site.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const catalog = DOC_PAGES.map((page) => {
  const indexed = indexPage(read(page.file));
  return { ...page, href: page.url, title: indexed.title, sections: indexed.sections };
});
const inLang = (lang: 'en' | 'zh-TW') => catalog.filter((page) => page.lang === lang);

describe('search over the docs', () => {
  it('indexes each page from its HTML: the title, the lead and every section', () => {
    for (const page of catalog) {
      expect(page.title.length, page.file).toBeGreaterThan(0);
      expect(page.sections.length, page.file).toBeGreaterThan(1);
      expect(page.sections[0].id, page.file).toBe('');
      expect(page.sections.filter((section) => section.id).length, page.file).toBeGreaterThan(0);
    }
    const overview = catalog.find((page) => page.file === 'site/docs/index.html')!;
    expect(overview.title).toBe('Start with one thing');
    expect(overview.sections.find((section) => section.id === 'words')?.text).toContain('Folder');
    const details = overview.sections.find((section) => section.heading === 'Technical details');
    expect(details?.text).toContain('Architecture');
    expect(searchDocs(inLang('en'), 'Architecture')).toEqual([
      expect.objectContaining({ title: 'Start with one thing', heading: 'Technical details', id: '' }),
    ]);
  });

  it('matches every word, keeps one section per page, and ranks a heading above an earlier mention', () => {
    expect(searchDocs(inLang('en'), '   ')).toEqual([]);
    expect(searchDocs(inLang('en'), 'zzzz-not-in-the-docs')).toEqual([]);
    expect(searchDocs(inLang('en'), 'working zzzz-not-a-term')).toEqual([]);

    const directory = searchDocs(inLang('en'), 'folder');
    expect(directory.find((hit) => hit.title === 'Start with one thing')?.id).toBe('how-it-works');
    expect(new Set(directory.map((hit) => hit.href)).size).toBe(directory.length);
    expect(directory.length).toBeLessThanOrEqual(8);
    for (const hit of directory) expect(hit.snippet.toLowerCase()).toContain('folder');

    const sandboxes = searchDocs(inLang('en'), 'SANDBOX');
    expect(sandboxes.some((hit) => hit.id === 'sandboxes' && hit.heading === 'What the sandboxes do')).toBe(true);

    const files = searchDocs(inLang('zh-TW'), '資料夾');
    expect(files.find((hit) => hit.heading === '檔案與資料夾')?.id).toBe('files');
    expect(files[0].snippet).toContain('資料夾');

    const few = searchDocs(inLang('en'), 'the', 3);
    expect(few).toHaveLength(3);
    expect(new Set(few.map((hit) => hit.href)).size).toBe(3);
  });

  it.each([
    ['en', 'follow-up question', 'follow-up'],
    ['en', 'Question usage', 'question-usage'],
    ['zh-TW', '追問', 'follow-up'],
    ['zh-TW', '問題用量明細', 'question-usage'],
  ] as const)('finds the first-chat instructions in %s for %s', (lang, query, id) => {
    const [hit] = searchDocs(inLang(lang), query);
    expect(hit?.href).toBe(catalog.find((page) => page.lang === lang && page.path === 'docs/first-chat/')?.url);
    expect(hit?.id).toBe(id);
  });

  it.each([
    ['en', 'not been sent'],
    ['zh-TW', '寄出'],
  ] as const)('leads %s readers who search for %s to the mail card: the first chat, then the outbox', (lang, query) => {
    // design/design-language.md, 7.5, the second walk-through: the summary is there, but the mail has not been sent.
    const hits = searchDocs(inLang(lang), query);
    const at = (path: string, id: string) =>
      hits.findIndex((hit) => hit.href === catalog.find((page) => page.lang === lang && page.path === path)?.url && hit.id === id);
    expect(at('docs/permissions/', 'not-sent'), query).toBeGreaterThanOrEqual(0);
    if (lang === 'zh-TW') expect(at('docs/first-chat/', 'step-decide'), query).toBe(0);
  });

  it('ranks a title above a heading, a heading above a subheading, and a phrase above split words', () => {
    const section = (id: string, heading: string, text: string, subheadings: string[] = []) => ({ id, heading, subheadings, text });
    const pages = [
      { href: 'body/', title: 'Body page', sections: [section('a', 'Other', 'alpha in the body')] },
      { href: 'sub/', title: 'Sub page', sections: [section('b', 'Other', 'nothing here', ['alpha'])] },
      { href: 'head/', title: 'Head page', sections: [section('c', 'alpha here', 'alpha here')] },
      { href: 'title/', title: 'alpha', sections: [section('d', 'Other', 'alpha')] },
    ];
    expect(searchDocs(pages, 'alpha').map((hit) => hit.href)).toEqual(['title/', 'head/', 'sub/', 'body/']);

    const phrase = [
      { href: 'split/', title: 'P', sections: [section('', '', 'working then later directory')] },
      { href: 'together/', title: 'P', sections: [section('', '', 'working directory together')] },
    ];
    expect(searchDocs(phrase, 'working directory')[0]?.href).toBe('together/');

    const many = Array.from({ length: 9 }, (_, index) => ({
      href: `${index}/`,
      title: `Page ${index}`,
      sections: [section('s', '', 'needle')],
    }));
    expect(searchDocs(many, 'needle')).toHaveLength(8);
    expect(searchDocs(many, 'needle', 9)).toHaveLength(9);

    const long = `${'word '.repeat(80)}needle ${'word '.repeat(80)}`;
    const [hit] = searchDocs([{ href: 'p/', title: 'T', sections: [section('s', '', long)] }], 'needle');
    expect(hit?.snippet.startsWith('…')).toBe(true);
    expect(hit?.snippet.endsWith('…')).toBe(true);
    expect(hit?.snippet).toContain('needle');
    expect(hit?.snippet.length).toBeLessThan(200);
  });

  it('treats a failed fetch as a failure, and keeps a partial index only for this search', () => {
    const here = { href: 'a/', title: 'A', sections: [] };
    const other = { href: 'b/', title: 'B', sections: [] };
    expect(
      settlePages(
        [
          { ok: false, href: 'a/' },
          { ok: false, href: 'b/' },
        ],
        here,
      ),
    ).toEqual({ pages: [], complete: false });
    expect(
      settlePages(
        [
          { ok: false, href: 'a/' },
          { ok: true, href: 'b/', page: other },
        ],
        here,
      ),
    ).toEqual({ pages: [here, other], complete: false });
    expect(
      settlePages(
        [
          { ok: true, href: 'a/', page: here },
          { ok: false, href: 'b/' },
        ],
        here,
      ),
    ).toEqual({ pages: [here], complete: false });
    expect(
      settlePages(
        [
          { ok: true, href: 'a/', page: here },
          { ok: true, href: 'b/', page: other },
        ],
        here,
      ),
    ).toEqual({ pages: [here, other], complete: true });
    expect(resultsLabel(1, { one: '1 matching page', many: '{n} matching pages' })).toBe('1 matching page');
    expect(resultsLabel(2, { one: '1 matching page', many: '{n} matching pages' })).toBe('2 matching pages');
    expect(resultsLabel(1, { many: '找到 {n} 頁' })).toBe('找到 1 頁');
  });

  it('points a result at the page, or at its section, and escapes the snippet before marking it', () => {
    expect(sectionHref('install/', '')).toBe('install/');
    expect(sectionHref('install/', 'first-time')).toBe('install/#first-time');
    expect(highlight('a <b> c', [[2, 5]])).toBe('a <mark>&lt;b&gt;</mark> c');
    expect(
      highlight('hello', [
        [0, 2],
        [1, 4],
      ]),
    ).toBe('<mark>hell</mark>o');
    expect(highlight('a & b', [])).toBe('a &amp; b');
  });
});

describe("a docs page's states", () => {
  it("say the design's sentences in the page's language (design/design-language.md, 9.3)", () => {
    expect(Object.keys(STATE_WORDS)).toEqual(['en', 'zh-TW']);
    expect(Object.keys(STATE_WORDS['zh-TW'])).toEqual(Object.keys(STATE_WORDS.en));
    expect(STATE_WORDS['zh-TW']).toEqual({
      retry: '重試',
      images: '圖片還沒載入。下面的步驟可以先做。',
      reloadImages: '重新載入圖片',
      offline: '這頁的文字還在。圖片等網路恢復再顯示。',
      appOnly: '這一步要在 App 裡按。這一頁只說明按哪一顆。',
    });
    for (const value of Object.values(STATE_WORDS.en)) expect(value.trim()).not.toBe('');
    expect(stateWords('zh-Hant-TW')).toBe(STATE_WORDS['zh-TW']);
    expect(stateWords('en')).toBe(STATE_WORDS.en);
    expect(stateWords(undefined)).toBe(STATE_WORDS.en);
  });

  it('point a search hit in a subsection at it, named by its heading, and index the Advanced fold', () => {
    const html = `<header class="doc-head"><h1>T</h1><p class="lead">Lead</p></header><div class="doc-body">
      <section id="s" aria-labelledby="s-title"><h2 id="s-title">Step</h2><p>intro</p><h3 id="sub">Sub part</h3><p>needle</p></section>
      <details class="doc-advanced"><summary>Advanced</summary><section id="keys" aria-labelledby="keys-title"><h2 id="keys-title">Keys</h2><p>haystack</p></section></details>
    </div>`;
    const page = { href: 'p/', ...indexPage(html) };
    expect(page.sections.map((section) => [section.id, section.heading, section.subheadings])).toEqual([
      ['', '', []],
      ['s', 'Step', []],
      ['sub', 'Step', ['Sub part']],
      ['keys', 'Keys', []],
    ]);
    expect(searchDocs([page], 'needle')).toEqual([expect.objectContaining({ id: 'sub', heading: 'Sub part' })]);
    expect(searchDocs([page], 'haystack')).toEqual([expect.objectContaining({ id: 'keys', heading: 'Keys' })]);
    expect(pageToMarkdown(html, 'https://example.com/p/')).toBe(
      '# T\n\nhttps://example.com/p/\n\nLead\n\n## Step\n\nintro\n\n### Sub part\n\nneedle\n\n## Advanced\n\n### Keys\n\nhaystack\n',
    );
  });

  it('open the closed folds around a link’s target, the outermost last', () => {
    // A stand-in for the DOM: each element its parent, and whether it is a closed disclosure.
    type El = { id?: string; closed?: boolean; parentElement: El | null; closest(selector: string): El | null };
    const el = (parent: El | null, o: { id?: string; closed?: boolean } = {}): El => {
      const self: El = {
        ...o,
        parentElement: parent,
        closest: (selector) => {
          expect(selector).toBe('details:not([open])');
          for (let at: El | null = self; at; at = at.parentElement) if (at.closed) return at;
          return null;
        },
      };
      return self;
    };
    const outer = el(null, { closed: true });
    const inner = el(outer, { closed: true });
    const target = el(el(inner), { id: 'keys' });
    const open = el(null, { id: 'step' });
    const doc = { getElementById: (id: string) => ({ keys: target, step: open })[id] ?? null };
    expect(closedAround(doc, 'keys')).toEqual([inner, outer]);
    expect(closedAround(doc, 'step')).toEqual([]);
    expect(closedAround(doc, 'none')).toEqual([]);
    expect(closedAround(doc, '')).toEqual([]);
  });
});

describe('a docs page as Markdown', () => {
  it('keeps the title, the address and each section, and leaves the chrome out', () => {
    for (const page of DOC_PAGES) {
      const html = read(page.file);
      const markdown = pageToMarkdown(html, page.url);
      expect(markdown.startsWith('# '), page.file).toBe(true);
      expect(markdown, page.file).toContain(`\n\n${page.url}\n\n`);
      for (const section of indexPage(html).sections) {
        if (section.heading) expect(markdown, `${page.file} #${section.id}`).toContain(`## ${section.heading}`);
      }
      // No tag left, outside the code blocks (a heredoc's `<<EOF` is a command's).
      expect(markdown.replace(/^```[^\n]*\n[\s\S]*?^```$/gm, ''), page.file).not.toMatch(/<[a-z]/i);
      expect(markdown, page.file).not.toContain('Copy page');
      expect(markdown, page.file).not.toContain('Search the docs');
      expect(markdown, page.file).not.toContain('複製本頁');
      expect(markdown, page.file).not.toContain('搜尋文件');
    }
  });

  it('turns the overview, the permissions table and a heading written with an entity into Markdown', () => {
    const overview = pageToMarkdown(read('site/docs/index.html'), 'https://harnessrelay.app/docs/');
    // The Advanced fold: its title a section of the page, its sections a level under it.
    expect(overview).toContain('\n## Advanced\n\n### How a question gets answered\n');
    expect(overview).toContain('1. **You ask**');
    expect(overview).toContain(
      "![A chat in Harness Relay: the lead member's Team design card names a team adapted from the template Parallel comparison, says why, and lists the roles of @Claude on Claude Code, @Codex on Codex and @Grok on Grok, waiting to be confirmed.](https://harnessrelay.app/assets/media/poster-en.webp)",
    );
    expect(overview).toContain('[Install](https://harnessrelay.app/docs/install/)');
    expect(overview).toContain('**Folder**');
    expect(overview).toContain('## Technical details');

    const permissions = pageToMarkdown(read('site/docs/permissions/index.html'), 'https://harnessrelay.app/docs/permissions/');
    expect(permissions).toContain('| Level | What members do without asking |');
    expect(permissions).toContain('| --- |');
    expect(permissions).toContain('| Read-only |');
    expect(permissions).toContain('> When file changes are allowed, tests, builds');

    const install = pageToMarkdown(read('site/docs/install/index.html'), 'https://harnessrelay.app/docs/install/');
    expect(install).toContain('**System Settings → Privacy & Security**');
    expect(install).not.toContain('&amp;');
  });

  it('copies commands as a fenced block, their lines kept, without the prompts or the copy button', () => {
    const html = `<header class="doc-head"><h1>Fixture</h1></header><div class="doc-body"><section id="s" aria-labelledby="s-title">
      <h2 id="s-title">Run</h2><div class="cmd">
        <pre id="c"><span class="prompt">$ </span>echo "A=\`x\`" &gt; .env
<span class="prompt">$ </span>docker compose up -d</pre>
        <button class="copy" type="button" data-copy="c" aria-label="Copy commands"><svg><use href="#i-copy" /></svg></button>
      </div><pre>plain  text</pre></section></div>`;
    expect(pageToMarkdown(html, '')).toBe(
      '# Fixture\n\n## Run\n\n```bash\necho "A=`x`" > .env\ndocker compose up -d\n```\n\n```\nplain  text\n```\n',
    );

    const install = pageToMarkdown(read('site/docs/install/index.html'), 'https://harnessrelay.app/docs/install/');
    expect(install).toContain(
      '```bash\ngit clone --branch latest-release https://github.com/Agentic-System-Lab/harness-relay\ncd harness-relay\n',
    );
    expect(install).toContain(
      'cat > .env <<EOF\nRELAY_UID=$(id -u)\nRELAY_GID=$(id -g)\nRELAY_BASE=agenticsystemlab/harness-relay:offline\n',
    );
    expect(install).not.toContain('$ git');
    expect(install).not.toContain('Copy commands');
  });

  it('leaves out the previous and next links', () => {
    const html = `<header class="doc-head"><h1>Fixture</h1><p class="lead">Lead text</p></header>
      <div class="doc-body"><p>Body text</p><nav class="doc-pager"><a href="next/">PAGER_NEXT</a></nav></div>`;
    const markdown = pageToMarkdown(html, 'https://example.com/docs/fixture/');
    expect(markdown).toBe('# Fixture\n\nhttps://example.com/docs/fixture/\n\nLead text\n\nBody text\n');
    expect(markdown).not.toContain('PAGER_NEXT');
  });
});
