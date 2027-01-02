import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cardUrl } from '../scripts/social-cards';
import { DOC_PAGES, EVAL_VIEWER_FILES, markupText, PAGE_FILES, SITE, SITE_PAGES, VIEWER_FILE, type SitePage } from './site-pages';

// The docs (site/docs/ and site/zh-TW/docs/; site/DESIGN-GUIDELINES.md, "The docs"): a page per task for people who
// use Harness Relay, written by hand like the rest of the site. This keeps what the pages share the same on each of
// them (the head, the icons, the header, the docs' menu, the footer), each page in step with the other language's
// (the same sections, in the same order, listed in its contents), and every link going somewhere that is there: the
// site's pages and their sections, the pictures, and the repository's files on GitHub with their headings.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const exists = (path: string) => existsSync(new URL(`../${path}`, import.meta.url));
const REPO = 'https://github.com/Agentic-System-Lab/harness-relay';
const BLOB = `${REPO}/blob/main/`;
/** Columns in a search result: a Chinese character takes two. */
const columns = (s: string) => [...s].reduce((n, c) => n + (/[\u2E80-\u9FFF\u3000-\u303F\uFF00-\uFFEF]/.test(c) ? 2 : 1), 0);
/** HTML as text: tags dropped, the entities the pages use read (`markupText`), white space as one space. */
const text = (html: string) => markupText(html).replace(/\s+/g, ' ').trim();
/** The part of `html` from `start` to the first `end` after it, both included. */
const slice = (html: string, start: string, end: string) => {
  const at = html.indexOf(start);
  expect(at, start).toBeGreaterThanOrEqual(0);
  return html.slice(at, html.indexOf(end, at) + end.length);
};
/** Each link in `html`: its words and where it points, made absolute against the page's address. */
const links = (html: string, base: string) =>
  [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map((m) => ({
    tag: m[1],
    words: text(m[2]),
    href: new URL(m[1].match(/\shref="([^"]*)"/)![1], base).href,
  }));
const ids = (html: string) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));

const PAGE = (file: string) => SITE_PAGES.find((p) => p.file === file)!;
/** The page at the same place in the other language. */
const counterpart = (page: SitePage) => SITE_PAGES.find((p) => p.path === page.path && p.lang !== page.lang)!;
const inLang = (page: SitePage, lang: SitePage['lang']) => (page.lang === lang ? page : counterpart(page));
const EVAL_PAGES: SitePage[] = [
  { file: 'site/eval/index.html', url: `${SITE}eval/`, lang: 'en', path: 'eval/' },
  { file: 'site/zh-TW/eval/index.html', url: `${SITE}zh-TW/eval/`, lang: 'zh-TW', path: 'eval/' },
];
/** The site's page at `url` (its hash left out), if it is one. */
const pageAt = (url: string) => [...SITE_PAGES, ...EVAL_PAGES].find((p) => p.url === url.split('#')[0]);
const overview = (lang: SitePage['lang']) => DOC_PAGES.find((p) => p.lang === lang && p.path === 'docs/')!;

/**
 * A Markdown file's heading anchors as GitHub makes them (github-slugger): the heading's text in lower case, all but
 * letters, marks, digits, `_`, `-` and spaces dropped, each space a `-`, and `-1`, `-2`… after a heading's later times;
 * and the anchors its HTML names itself.
 */
function anchors(markdown: string): Set<string> {
  const seen = new Map<string, number>();
  const out = new Set<string>([...markdown.matchAll(/<a (?:id|name)="([^"]+)"/g)].map((m) => m[1]));
  let fenced = false;
  for (const line of markdown.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const heading = fenced ? null : /^#{1,6}\s+(.*?)\s*$/.exec(line);
    if (!heading) continue;
    const words = heading[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*]/g, '');
    const slug = words
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
      .replace(/ /g, '-');
    const times = seen.get(slug) ?? 0;
    seen.set(slug, times + 1);
    out.add(times ? `${slug}-${times}` : slug);
  }
  return out;
}

/** Every contents link and its enclosing disclosure labels, including the useful fallback without JavaScript. */
function contentsItems(toc: string) {
  const branches: string[] = [];
  const items: { id: string; label: string; branches: string[] }[] = [];
  for (const match of toc.matchAll(
    /<summary>([^<]+)<\/summary>|<\/details>|<a href="#([^"]+)"(?: aria-label="([^"]+)")?>([\s\S]*?)<\/a>/g,
  )) {
    if (match[1]) branches.push(text(match[1]));
    else if (match[2]) items.push({ id: match[2], label: text(match[3] || match[4]), branches: [...branches] });
    else branches.pop();
  }
  expect(branches).toHaveLength(0);
  return items;
}

/** Each docs page, read once. */
const docs = DOC_PAGES.map((page) => {
  const html = read(page.file);
  const head = html.split('</head>')[0];
  const body = html.slice(html.indexOf('<body>'));
  const meta = (attr: string, name: string) => {
    const m = head.match(new RegExp(`<meta\\s+${attr}="${name}"\\s+content="([^"]*)"\\s*/>`));
    expect(m, `${page.file} ${name}`).not.toBeNull();
    return m![1];
  };
  return {
    ...page,
    html,
    head,
    body,
    meta,
    title: text(head.match(/<title>([^<]*)<\/title>/)![1]),
    menu: slice(body, '<nav class="doc-nav"', '</nav>'),
    toc: slice(body, '<nav class="doc-toc"', '</nav>'),
    article: slice(body, '<div class="doc-body">', '\n      </div>\n    </main>'),
  };
});
const doc = (page: SitePage) => docs.find((d) => d.file === page.file)!;

describe('the docs', () => {
  it('are pages of the site: every index.html under site/ is listed (but the viewer of shared conversations), the docs among them, in both languages', () => {
    const onDisk = (readdirSync(new URL('../site/', import.meta.url), { recursive: true }) as string[])
      .map((f) => f.split(sep).join('/'))
      .filter((f) => f === 'index.html' || f.endsWith('/index.html'))
      .map((f) => `site/${f}`)
      .sort();
    expect(onDisk).toEqual([...PAGE_FILES, VIEWER_FILE, ...EVAL_VIEWER_FILES].sort());
    expect(DOC_PAGES.filter((p) => p.lang === 'en').length).toBeGreaterThan(1);
    for (const page of DOC_PAGES) expect(exists(counterpart(page).file), page.file).toBe(true);
  });

  it('say what they are in their head: the address, the languages, the title and description, and the same in JSON-LD', () => {
    const titles = new Set<string>();
    const descriptions = new Set<string>();
    for (const page of docs) {
      const [en, zh] = [inLang(page, 'en'), inLang(page, 'zh-TW')];
      expect(page.html.startsWith(`<!doctype html>\n<html lang="${page.lang === 'en' ? 'en' : 'zh-Hant-TW'}">\n`), page.file).toBe(true);
      expect(page.head, page.file).toContain(`<link rel="canonical" href="${page.url}" />`);
      expect(
        [...page.head.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)" \/>/g)].map((m) => `${m[1]} ${m[2]}`),
        page.file,
      ).toEqual([`en ${en.url}`, `zh-TW ${zh.url}`, `x-default ${en.url}`]);
      expect(page.meta('property', 'og:url'), page.file).toBe(page.url);
      expect(text(page.meta('property', 'og:title')), page.file).toBe(page.title);
      expect(page.meta('property', 'og:image'), page.file).toBe(cardUrl(page.lang));
      // The title names the docs; the description starts with them and fits in a search result.
      const name = page.lang === 'en' ? 'Harness Relay docs' : 'Harness Relay 文件';
      if (page.path === 'docs/') expect(page.title.startsWith(`${name}${page.lang === 'en' ? ': ' : '：'}`), page.title).toBe(true);
      else expect(page.title.endsWith(` · ${name}`), page.title).toBe(true);
      const description = text(page.meta('name', 'description'));
      expect(description.startsWith(name), description).toBe(true);
      expect(columns(description), description).toBeLessThanOrEqual(160);
      expect(columns(description), description).toBeGreaterThanOrEqual(50);
      titles.add(page.title);
      descriptions.add(description);
      // JSON-LD: the page, part of the site, about the app (both defined on the home page).
      const scripts = [...page.head.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
      expect(scripts, page.file).toHaveLength(1);
      expect(JSON.parse(scripts[0][1]), page.file).toEqual({
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        '@id': `${page.url}#webpage`,
        url: page.url,
        name: page.title,
        description,
        inLanguage: page.lang,
        isPartOf: { '@id': `${SITE}#website` },
        about: { '@id': `${SITE}#app` },
      });
    }
    expect(titles.size).toBe(docs.length);
    expect(descriptions.size).toBe(docs.length);
    expect(read('site/index.html')).toContain(`"@id": "${SITE}#website"`);
    expect(read('site/index.html')).toContain(`"@id": "${SITE}#app"`);
  });

  it("load the site's stylesheet and scripts, and send a visitor who chose the other language to its page", () => {
    for (const page of docs) {
      const up = '../'.repeat(page.file.split('/').length - 2);
      expect(page.head, page.file).toContain(`<link rel="stylesheet" href="${up}assets/site.css" />`);
      expect(page.head, page.file).toContain(`<script src="${up}assets/site.js" defer></script>`);
      expect(page.head, page.file).toContain(`<script type="module" src="${up}assets/theme.js"></script>`);
      expect(page.head, page.file).toContain(`<script type="module" src="${up}assets/docs.js"></script>`);
      // downloads.js only where there are download links.
      expect(page.head.includes('assets/downloads.js'), page.file).toBe(page.body.includes('data-downloads'));
      const target = page.head.match(/location\.replace\('([^']+)' \+ location\.hash\)/)?.[1];
      expect(target, page.file).toBeDefined();
      expect(new URL(target!, page.url).href, page.file).toBe(counterpart(page).url);
    }
  });

  it('share their icons, and keep to them', () => {
    const icons = (html: string) => html.match(/<svg width="0" height="0"[\s\S]*?<\/svg>/)![0];
    const first = icons(docs[0].html);
    for (const page of docs) {
      expect(icons(page.html), page.file).toBe(first);
      const defined = new Set([...first.matchAll(/<symbol id="([^"]+)"/g)].map((m) => m[1]));
      for (const m of page.body.matchAll(/<use href="#([^"]+)"/g)) expect(defined, `${page.file} #${m[1]}`).toContain(m[1]);
    }
  });

  it("have the site's header and footer, which lead to the docs and blog from every page of the site", () => {
    const words = {
      en: ['Use cases', 'Members', 'Teams', 'Features', 'Safety', 'FAQ', 'Quick start', 'Docs', 'Evals', 'Pricing', 'Blog'],
      'zh-TW': ['使用情境', '成員', '團隊', '功能', '安全', '常見問題', '快速開始', '教學文件', '評測', '價格方案', '部落格'],
    };
    const docsWord = { en: 'Docs', 'zh-TW': '文件' };
    const BLOG_URL = 'https://harnessrelay.substack.com/';
    for (const page of SITE_PAGES) {
      const html = read(page.file);
      const home = inLang(SITE_PAGES[0], page.lang).url;
      // Every viewport width uses the native Explore / 探索 disclosure beside the language switch (no inline .site-nav).
      expect(html, page.file).not.toContain('<nav class="site-nav"');
      const menu = slice(html, '<details class="explore">', '</details>');
      const menuName = page.lang === 'en' ? 'Explore' : '探索';
      expect(menu, page.file).toContain(`<summary>${menuName}</summary>`);
      expect(menu, page.file).toContain(`<nav aria-label="${menuName}">`);
      const destinations = links(menu, page.url);
      expect(
        destinations.map((l) => l.words),
        page.file,
      ).toEqual(words[page.lang]);
      // The home page links its scenario kits + use cases area (#kits, right above #use-cases); the other pages, the use-cases page.
      expect(destinations.map((l) => (l.href.startsWith(home) ? l.href.slice(home.length) : l.href))).toEqual([
        page.path === '' ? '#kits' : 'use-cases/',
        '#agents',
        '#teams',
        '#more',
        '#safety',
        '#faq',
        '#start',
        'docs/',
        'eval/',
        'pricing/',
        BLOG_URL,
      ]);
      // Only Use cases (on /use-cases/), Docs (page on /docs/, true on subpages), and Pricing (page on /pricing/) carry aria-current.
      const docsCurrent = page.path === 'docs/' ? 'page' : page.path.startsWith('docs/') ? 'true' : undefined;
      expect(
        destinations.map((l) => l.tag.match(/aria-current="([^"]+)"/)?.[1]),
        page.file,
      ).toEqual([
        page.path === 'use-cases/' ? 'page' : undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        docsCurrent,
        undefined,
        page.path === 'pricing/' ? 'page' : undefined,
        undefined,
      ]);
      // The language switch: each language's page at the same place, this one current.
      const lang = links(slice(html, '<nav class="lang"', '</nav>'), page.url);
      expect(
        lang.map((l) => [l.words, l.href, /aria-current="page"/.test(l.tag)]),
        page.file,
      ).toEqual([
        ['EN', inLang(page, 'en').url, page.lang === 'en'],
        ['中文', inLang(page, 'zh-TW').url, page.lang === 'zh-TW'],
      ]);
      // Explore sits directly to the left of the language switch inside .header-tools.
      const tools = slice(html, '<div class="header-tools">', '</div>');
      expect(tools.indexOf('<details class="explore">'), page.file).toBeGreaterThan(-1);
      expect(tools.indexOf('<details class="explore">'), page.file).toBeLessThan(tools.indexOf('<nav class="lang"'));
      // The footer: the mark to the home page, then the docs.
      const footer = links(slice(html, '<footer class="site-footer">', '</footer>'), page.url);
      expect(footer[0].href, page.file).toBe(home);
      expect([footer[1].words, footer[1].href], page.file).toEqual([docsWord[page.lang], overview(page.lang).url]);
    }
  });

  it('show Explore beside the language switch at every viewport width', () => {
    const css = read('site/assets/site.css');
    const block = (start: string) => css.slice(css.indexOf(start), css.indexOf('\n}\n', css.indexOf(start)));
    expect(block('\n.explore {')).toContain('display: block;');
    expect(css).not.toContain('.site-nav');
    const narrow = block('@media (max-width: 980px) {');
    expect(narrow).toContain('.site-header .header-tools .stars {\n    display: none;');
  });

  it('offer search and a button that copies the page, in the page’s language, and only once JavaScript runs', () => {
    const words = {
      en: {
        search: 'Search the docs',
        placeholder: 'Search',
        empty: 'No matching pages. Try another word, or look in Get started on the left.',
        pending: 'Searching…',
        failed: "Search isn't available right now. The pages on the left still open.",
        results: '{n} matching pages',
        resultsOne: '1 matching page',
        copy: 'Copy page',
        copied: 'Copied',
        copyFailed: 'Could not copy',
      },
      'zh-TW': {
        search: '搜尋文件',
        placeholder: '搜尋文件',
        empty: '沒有符合的頁面。換個詞，或從左邊「開始使用」找。',
        pending: '搜尋中…',
        failed: '目前無法搜尋。左邊的目錄仍可開。',
        results: '找到 {n} 頁',
        copy: '複製本頁',
        copied: '已複製',
        copyFailed: '無法複製',
      },
    };
    for (const page of docs) {
      const own = words[page.lang];
      const other = words[page.lang === 'en' ? 'zh-TW' : 'en'];
      expect(page.menu, page.file).toMatch(/<nav class="doc-nav"[^>]*>\s*<form class="doc-search"/);
      expect(page.menu, page.file).toContain(`data-empty="${own.empty}"`);
      expect(page.menu, page.file).toContain(`data-pending="${own.pending}"`);
      expect(page.menu, page.file).toContain(`data-failed="${own.failed}"`);
      expect(page.menu, page.file).toContain(`data-results="${own.results}"`);
      if (page.lang === 'en') expect(page.menu, page.file).toContain(`data-results-one="${words.en.resultsOne}"`);
      else expect(page.menu, page.file).not.toContain('data-results-one');
      expect(page.menu, page.file).toContain(`>${own.search}</label>`);
      expect(page.menu, page.file).toContain(`placeholder="${own.placeholder}"`);
      expect(page.menu, page.file).not.toContain(other.search);
      const head = slice(page.body, '<header class="doc-head">', '</header>');
      expect(head, page.file).toContain(`data-copied="${own.copied}"`);
      expect(head, page.file).toContain(`data-failed="${own.copyFailed}"`);
      expect(head, page.file).toContain(`<span>${own.copy}</span>`);
      expect(head, page.file).not.toContain(`<span>${other.copy}</span>`);
      expect(head, page.file).toContain('<use href="#i-copy" />');
      expect(page.menu, page.file).toContain('<use href="#i-search" />');
    }
    const css = read('site/assets/site.css');
    expect(css).toContain('.doc-search,\n.doc-actions {\n  display: none;\n}');
    expect(css).toMatch(/\.js \.doc-search \{[^}]*display: block;/s);
    expect(css).toMatch(/\.js \.doc-actions \{[^}]*display: block;/s);
    // The focus ring is the design language's: 2px of info blue (the field's border and an inset line).
    expect(css).toMatch(
      /\.doc-search-field:focus-within \{[^}]*border-color: var\(--info\);[^}]*box-shadow: inset 0 0 0 1px var\(--info\)/s,
    );
    expect(css).not.toMatch(/\.doc-search-field:focus-within \{[^}]*outline-offset/s);
    // On a narrow screen the search field and the docs' button share one row. The field stays the narrower
    // one until it is opened, then it fills the row, and a jumped-to heading clears the search and contents rows.
    const compact = '(max-width: 1180px), (hover: none) and (pointer: coarse)';
    const compactCss = css.slice(css.indexOf('@media ' + compact));
    expect(compactCss).toMatch(/\.js \.doc-search \{[^}]*max-width: 42%;/);
    // Sticky docs rows derive their top offset from the same --header-height token as .header-row,
    // including the 60px phone header at 640px and below, so no gap opens between the bars.
    expect(css).toMatch(/:root \{[^}]*--header-height: 64px;/s);
    expect(css).toMatch(/\.header-row \{[^}]*height: var\(--header-height\);/s);
    expect(css).toMatch(/@media \(max-width: 640px\) \{\s*:root \{\s*--header-height: 60px;/);
    expect(compactCss).toMatch(/\.js \.doc-nav \{[^}]*top: var\(--header-height\);/s);
    expect(compactCss).toMatch(/--doc-search-bottom: calc\(var\(--header-height\) \+ 62px\);/);
    expect(read('site/assets/site.js')).toContain("window.matchMedia('" + compact + "')");
    expect(css).toMatch(/\.js \.doc-search:focus-within,\s*\.js \.doc-search\.is-wide \{[^}]*max-width: 100%;/s);
    expect(css).toMatch(
      /\.js \.doc-search:focus-within ~ \.doc-nav-toggle,\s*\.js \.doc-search\.is-wide ~ \.doc-nav-toggle \{[^}]*display: none;/s,
    );
    expect(css).toContain('scroll-margin-top: calc(var(--doc-search-bottom) + var(--doc-contents-height) + 8px)');
    expect(css).toContain('.doc-toc > ol[hidden]');
    const behavior = read('site/assets/site.js');
    expect(read('site/assets/docs.js')).toContain("form.classList.add('is-wide')");
    expect(behavior).toContain('scrollPaddingTop');
    expect(behavior).not.toContain('getBoundingClientRect().top < 120');
  });

  it("list every page of the docs in their menu, in order, the same on each page, this page's current", () => {
    for (const page of docs) {
      const menu = links(slice(page.menu, '<div class="doc-nav-list"', '</div>'), page.url);
      const pages = menu.filter((l) => pageAt(l.href)?.path.startsWith('docs/'));
      expect(
        pages.map((l) => l.href),
        page.file,
      ).toEqual(DOC_PAGES.filter((p) => p.lang === page.lang).map((p) => p.url));
      expect(
        pages.map((l) => l.words),
        page.file,
      ).toEqual(
        links(slice(doc(overview(page.lang)).menu, '<div class="doc-nav-list"', '</div>'), overview(page.lang).url)
          .slice(0, pages.length)
          .map((l) => l.words),
      );
      expect(
        pages.filter((l) => /aria-current="page"/.test(l.tag)).map((l) => l.href),
        page.file,
      ).toEqual([page.url]);
      // On a narrow screen, the button shows this page's name.
      const own = pages.find((l) => l.href === page.url)!.words;
      expect(text(page.menu.match(/<button class="doc-nav-toggle"[\s\S]*?<b>([\s\S]*?)<\/b>/)![1]), page.file).toBe(own);
      expect(page.menu, page.file).toContain('aria-controls="doc-pages"');
      expect(page.menu, page.file).toContain('<div class="doc-nav-list" id="doc-pages">');
      // Under them, the technical docs on GitHub: the README's list of them.
      expect(menu.at(-1)!.href, page.file).toBe(
        page.lang === 'en' ? `${REPO}#documentation` : `${BLOB}README.zh-TW.md#${encodeURIComponent('文件')}`,
      );
    }
  });

  it('have one h1, then sections each headed by an h2, the same ones in both languages, listed in the contents', () => {
    for (const page of docs) {
      expect(page.html.match(/<h1\b/g), page.file).toHaveLength(1);
      expect(slice(page.body, '<header class="doc-head">', '</header>'), page.file).toMatch(/<h1>[^<]/);
      const sections = [...page.article.matchAll(/<section id="([^"]+)" aria-labelledby="([^"]+)">\s*<h2 id="([^"]+)">([\s\S]*?)<\/h2>/g)];
      expect(sections.length, page.file).toBeGreaterThanOrEqual(2);
      expect(page.article.match(/<section\b/g), page.file).toHaveLength(sections.length);
      for (const [, id, labelledby, h2] of sections)
        expect([labelledby, h2], `${page.file} #${id}`).toEqual([`${id}-title`, `${id}-title`]);
      const headings = [...page.article.matchAll(/<h([23]) id="([^"]+)">([\s\S]*?)<\/h[23]>/g)];
      expect(page.toc, page.file).toContain(`<p class="doc-toc-title">${page.lang === 'en' ? 'On this page' : '本頁內容'}</p>`);
      const contents = contentsItems(page.toc);
      expect(
        contents.map((item) => item.id),
        page.file,
      ).toEqual(headings.map((m) => (m[1] === '2' ? m[2].replace(/-title$/, '') : m[2])));
      expect(page.article.match(/<h3\b/g)?.length ?? 0).toBe(headings.filter((m) => m[1] === '3').length);
      let parent = '';
      for (const [i, heading] of headings.entries()) {
        const label = text(heading[3]);
        expect(contents[i]!.label, page.file).toContain(label);
        if (heading[1] === '2') parent = label;
        else expect(contents[i]!.branches.at(-1), page.file).toBe(parent);
      }
      // Headings in order: none deeper than an h3, and an h3 only inside a section.
      expect(page.article, page.file).not.toMatch(/<h[4-6]\b/);
      expect(page.article.slice(0, page.article.indexOf('<section')), page.file).not.toMatch(/<h3\b/);
    }
    for (const page of docs.filter((p) => p.lang === 'en')) {
      const destinationIds = (d: (typeof docs)[number]) => contentsItems(d.toc).map((item) => item.id);
      expect(destinationIds(doc(counterpart(page))), page.path).toEqual(destinationIds(page));
    }
  });

  it("follow the design's order: the opening, the numbered steps, If something goes wrong, the next page's link, then the Advanced fold", () => {
    // design/design-language.md, 8.7 and 9.1.
    const words = {
      en: {
        lead: 'By the end of this page, ',
        trouble: 'If something goes wrong',
        next: 'Next → ',
        back: 'Back to your first chat →',
        fold: 'Advanced',
      },
      'zh-TW': { lead: '讀完你就能', trouble: '遇到問題', next: '下一步 → ', back: '回到第一次對話 →', fold: '進階' },
    };
    for (const page of docs) {
      const w = words[page.lang];
      // The opening sentence: the first paragraph under the h1, a result in plain words.
      const lead = text(slice(page.body, '<p class="lead">', '</p>'));
      expect(lead.startsWith(w.lead), `${page.file}: ${lead}`).toBe(true);
      expect(lead, page.file).not.toMatch(/\b(API|OAuth|CLI|token|endpoint|MCP|sandbox|Tailscale|git|npm)\b|金鑰|端點|沙箱/i);
      // One sentence when something goes wrong, under its own unnumbered h2.
      const trouble = slice(page.article, '<section id="trouble" aria-labelledby="trouble-title">', '</section>');
      expect(trouble, page.file).toContain(`<h2 id="trouble-title">${w.trouble}</h2>`);
      expect(trouble.match(/<p\b/g), page.file).toHaveLength(1);
      // Then a text link (not a button) to the next page, or back to the first chat from the last.
      const after = page.article.slice(page.article.indexOf(trouble) + trouble.length);
      const next = /^\s*<p class="doc-next"><a href="([^"]+)">([^<]+)<\/a><\/p>/.exec(after);
      expect(next, page.file).not.toBeNull();
      const order = DOC_PAGES.filter((p) => p.lang === page.lang);
      const at = order.findIndex((p) => p.url === page.url);
      const last = at === order.length - 1;
      expect(new URL(next![1], page.url).href, page.file).toBe(
        last ? order.find((p) => p.path === 'docs/first-chat/')!.url : order[at + 1]!.url,
      );
      if (last) expect(text(next![2]), page.file).toBe(w.back);
      else expect(text(next![2]).startsWith(w.next), page.file).toBe(true);
      // The steps are every section before it (numbered by the stylesheet); the fold, when there is one,
      // follows the link and holds the rest, before the pager.
      const fold = page.article.indexOf('<details class="doc-advanced">');
      const rest = after.slice(0, fold >= 0 ? after.indexOf('<details class="doc-advanced">') : after.indexOf('<nav class="doc-pager"'));
      expect(rest, page.file).not.toContain('<section');
      if (fold >= 0) {
        expect(fold, page.file).toBeGreaterThan(page.article.indexOf('<p class="doc-next">'));
        expect(fold, page.file).toBeLessThan(page.article.indexOf('<nav class="doc-pager"'));
        expect(page.article.slice(fold), page.file).toMatch(new RegExp(`^<details class="doc-advanced">\\s*<summary>${w.fold}</summary>`));
        const inFold = page.article.slice(fold, page.article.indexOf('</details>\n\n        <nav class="doc-pager"'));
        expect(inFold.match(/<section\b/g)?.length ?? 0, page.file).toBeGreaterThan(0);
        expect(page.article.slice(fold).indexOf('<section id="trouble"'), page.file).toBe(-1);
      }
      // At most two callouts a page (8.7), each a tip, a caution or a danger.
      const notes = [...page.article.matchAll(/<div class="(doc-note[^"]*)"/g)].map((m) => m[1]);
      expect(notes.length, page.file).toBeLessThanOrEqual(2);
      for (const note of notes) expect(['doc-note', 'doc-note is-warn', 'doc-note is-danger'], page.file).toContain(note);
    }
    const css = read('site/assets/site.css');
    expect(css).toContain('.doc-body > section:not(#trouble) > h2::before {\n  content: counter(doc-step);');
  });

  it('end on the pages before and after, never on a dead end', () => {
    for (const page of docs) {
      expect(page.article, page.file).not.toContain('class="doc-more"');
      const pager = page.article.slice(page.article.indexOf('<nav class="doc-pager"'));
      expect(page.article.indexOf('<nav class="doc-pager"'), page.file).toBeGreaterThan(0);
      const order = DOC_PAGES.filter((p) => p.lang === page.lang);
      const at = order.findIndex((p) => p.url === page.url);
      const label = (p: SitePage) => links(page.menu, page.url).find((l) => l.href === p.url)!.words;
      const want = [
        ...(at > 0 ? [['prev', page.lang === 'en' ? 'Previous' : '上一頁', order[at - 1]] as const] : []),
        ...(at < order.length - 1 ? [['next', page.lang === 'en' ? 'Next' : '下一頁', order[at + 1]] as const] : []),
      ];
      const got = [...pager.matchAll(/<a href="([^"]+)" rel="(prev|next)"><span>([^<]+)<\/span><b>([^<]+)<\/b><\/a>/g)];
      expect(pager.match(/<a\b/g), page.file).toHaveLength(want.length);
      expect(
        got.map((m) => [m[2], m[3], new URL(m[1], page.url).href, text(m[4])]),
        page.file,
      ).toEqual(want.map(([rel, word, p]) => [rel, word, p.url, label(p)]));
    }
  });

  it('places the tools guides, settings and screenshots in the order of Settings: the apps, then the Advanced fold', () => {
    // The steps: the apps in Settings → Tools' order, then the outbox and one member's tools.
    const steps = [
      'recommended-kits',
      'common-apps',
      'accounts',
      'mail',
      'calendar',
      'microsoft-teams',
      'slack',
      'google-drive',
      'notion',
      'heptabase',
      'obsidian',
      'github',
      'browser-mail-calendar',
      'computer',
      'outbox',
      'per-member',
    ];
    // At the end, in the page's Advanced fold: the sign-in settings at the bottom of Settings → Tools, and what
    // Settings → Advanced holds (the tool library with background jobs, then Labs and its two parts; long-term memory and
    // suggestions to explore are the lead member's, on the agents page).
    const advanced = [
      'oauth-settings',
      'google-oauth-setup',
      'microsoft-oauth-setup',
      'library',
      'mcp-servers',
      'skills',
      'memory',
      'background-jobs',
      'interactive-replies',
      'token-cost-optimization',
      'action-guard',
      'hooks',
      'default-team-checks',
      'own-setup',
      'labs',
      'labs-tools',
      'labs-decision',
      'labs-proactive',
      'voice-setup',
      'runtime-limits',
    ];
    const order = [...steps, 'trouble', ...advanced];
    const pages = docs.filter((d) => d.path === 'docs/tools/');
    expect(pages.map((page) => page.lang).sort()).toEqual(['en', 'zh-TW']);
    for (const page of pages) {
      const contents = contentsItems(page.toc);
      const sections = [...page.article.matchAll(/<section id="([^"]+)"/g)].map((m) => m[1]);
      expect(
        contents.filter((item) => sections.includes(item.id)).map((item) => item.id),
        page.file,
      ).toEqual(order);
      expect(sections, page.file).toEqual(order);
      const fold = slice(page.article, '<details class="doc-advanced">', '\n        </details>\n');
      expect(
        [...fold.matchAll(/<section id="([^"]+)"/g)].map((m) => m[1]),
        page.file,
      ).toEqual(advanced);
      const zh = page.lang === 'zh-TW';
      const parents = (id: string) => contents.find((item) => item.id === id)!.branches;
      const common = zh ? '常用 App' : 'Common apps';
      const more = zh ? '進階' : 'Advanced';
      const oauth = zh ? '登入設定（OAuth 2.0）' : 'Sign-in settings (OAuth 2.0)';
      for (const id of ['oauth-settings', 'oauth-accounts', 'google-oauth-setup', 'microsoft-oauth-setup'])
        expect(parents(id), id).toEqual([more, oauth]);
      for (const [group, members] of [
        [zh ? '郵件與行事曆' : 'Mail and calendar', ['accounts', 'mail', 'calendar']],
        [zh ? '團隊通訊' : 'Team messaging', ['microsoft-teams', 'slack']],
        [zh ? '文件與筆記' : 'Documents and notes', ['google-drive', 'notion', 'heptabase', 'obsidian']],
        [zh ? '開發與瀏覽' : 'Development and browsing', ['github']],
      ] as const) {
        for (const member of members) expect(parents(member)).toEqual([common, group]);
      }
      // The browser's overview and taking it over, in a branch of their own, as the MCP servers' are.
      for (const id of ['browser-mail-calendar', 'browser-hand-over'])
        expect(parents(id)).toEqual([common, zh ? '開發與瀏覽' : 'Development and browsing', zh ? '瀏覽器' : 'Browser']);
      // The computer's overview and taking control of it, in a branch of their own beside the browser's.
      for (const id of ['computer', 'computer-control'])
        expect(parents(id)).toEqual([common, zh ? '開發與瀏覽' : 'Development and browsing', zh ? '電腦（Cua）' : 'Computer (Cua)']);
      for (const id of ['outbox', 'per-member']) expect(parents(id)[0]).toBe(zh ? '延伸主題' : 'Related topics');
      expect(parents('trouble')).toEqual([]);
      for (const id of ['library', 'mcp-servers', 'skills', 'memory', 'background-jobs', 'hooks', 'default-team-checks'])
        expect(parents(id).slice(0, 2)).toEqual([more, zh ? '工具庫' : 'Tool library']);
      for (const id of ['own-setup', 'labs', 'labs-tools', 'labs-decision', 'voice-setup', 'runtime-limits'])
        expect(parents(id)[0]).toBe(more);
      for (const [section, assets] of Object.entries({
        'oauth-settings': ['tools-oauth-accounts'],
        'google-oauth-setup': ['google-cloud-client-details', 'tools-oauth-settings'],
        'microsoft-oauth-setup': ['microsoft-entra-desktop-platform', 'tools-oauth-microsoft'],
        mail: ['tools-mail-services', 'tools-gmail-setup', 'tools-mail-connected', 'tools-outbox'],
        calendar: ['tools-calendar-services', 'tools-icloud-setup', 'tools-calendar-connected'],
        'microsoft-teams': ['tools-teams-setup'],
        slack: ['tools-hosted-slack', 'tools-slack-preview'],
        'google-drive': ['tools-drive-add-account', 'tools-drive-editing', 'tools-docs-preview'],
        obsidian: ['tools-obsidian-settings', 'tools-obsidian-preview'],
        'browser-mail-calendar': ['tools-browser'],
        labs: ['tools-labs-desktop', 'tools-labs-phone'],
        'background-jobs': ['tools-jobs-desktop', 'tools-jobs-phone', 'tools-jobs-card'],
      })) {
        const body = slice(page.article, '<section id="' + section + '"', '</section>');
        for (const asset of assets) expect(body, page.file + '#' + section).toContain('/' + asset);
      }
      expect(slice(page.article, '<section id="oauth-settings"', '</section>')).toContain('id="oauth-accounts"');
    }
  });

  it('keeps the docs home introduction focused and links to Tools in both languages', () => {
    for (const lang of ['en', 'zh-TW'] as const) {
      const home = doc(overview(lang));
      const header = slice(home.body, '<header class="doc-head">', '</header>');
      expect(header).not.toContain('class="doc-note"');
      expect(links(home.article, home.url).map((link) => link.href)).toContain(new URL('tools/', home.url).href);
    }
  });

  it('preserves the aspect ratio of linked screenshots', () => {
    // The global max-width shrinks both linked and standalone images. Their HTML height
    // is the natural height and must give way to automatic sizing at narrower widths.
    expect(read('site/assets/site.css')).toMatch(/\.doc-body img\s*\{[^}]*height:\s*auto;/);
  });

  it('link only to what is there: their pages and sections, the pictures, and the files and headings on GitHub', () => {
    for (const page of docs) {
      const here = ids(page.html);
      for (const m of page.body.matchAll(/\s(href|src)="([^"]+)"/g)) {
        const [, kind, value] = m;
        const where = `${page.file}: ${value}`;
        if (value.startsWith('#')) {
          expect(here, where).toContain(decodeURIComponent(value.slice(1)));
          continue;
        }
        const url = new URL(value, page.url);
        const hash = decodeURIComponent(url.hash.slice(1));
        if (url.href.startsWith(SITE)) {
          const path = decodeURIComponent(url.pathname).slice(new URL(SITE).pathname.length);
          if (path === '' || path.endsWith('/')) {
            const target = pageAt(url.href);
            expect(target, where).toBeDefined();
            if (hash) expect(ids(read(target!.file)), where).toContain(hash);
            // A page in the other language only through the language switch.
            if (target!.lang !== page.lang) expect(page.body.slice(0, m.index).lastIndexOf('<nav class="lang"'), where).toBeGreaterThan(-1);
          } else {
            // Pages copies the walkthrough MP4s from docs/media into the published media folder.
            const file = /^media\/demo-(en|zh-TW)\.mp4$/.test(path) ? `docs/${path}` : `site/${path}`;
            expect(exists(file), where).toBe(true);
          }
          if (kind === 'src' && path.endsWith('.webp'))
            expect(exists(`site/${path}.json`), `${where}: its origin, in a .webp.json beside it`).toBe(true);
        } else if (url.href === REPO) {
          // The GitHub buttons: the repository itself.
        } else if (url.href.startsWith(BLOB) || url.href.split('#')[0] === REPO) {
          const file = url.href.startsWith(BLOB) ? decodeURIComponent(url.pathname).slice(new URL(BLOB).pathname.length) : 'README.md';
          expect(exists(file), where).toBe(true);
          if (hash) expect(anchors(read(file)), where).toContain(hash);
          // Each language's docs: the Chinese page links the Chinese copy where there is one.
          if (file.endsWith('.md')) {
            const zhCopy = file.replace(/(\.zh-TW)?\.md$/, '.zh-TW.md');
            if (page.lang === 'en') expect(file.endsWith('.zh-TW.md'), where).toBe(false);
            else if (exists(zhCopy)) expect(file, where).toBe(zhCopy);
          }
        } else if (url.href.startsWith(`${REPO}/`)) {
          expect([`${REPO}/releases`, `${REPO}/releases/latest`], where).toContain(url.href);
        } else {
          expect(url.protocol, where).toBe('https:');
        }
      }
      // Each picture says what it shows, and its size.
      for (const img of page.body.matchAll(/<img\b([^>]*)>/g)) {
        expect(img[1], page.file).toMatch(/\salt="[^"]{12,}"/);
        expect(img[1], page.file).toMatch(/\swidth="\d+"/);
        expect(img[1], page.file).toMatch(/\sheight="\d+"/);
      }
    }
  });

  it('find the headings GitHub makes anchors of, as GitHub does', () => {
    const guide = anchors(read('docs/user-guide.md'));
    expect(guide).toContain('2-sign-in-to-each-agent--settings--sign-in');
    expect(guide).toContain('agent-sessions-the-clis-own-folder-and-agentsview');
    expect(guide).toContain('api-keys-optional');
    expect(anchors(read('README.zh-TW.md'))).toContain('文件');
    expect(anchors('# A\n## A\n```\n# not a heading\n```\n## A')).toEqual(new Set(['a', 'a-1', 'a-2']));
  });
});

// PAGE is kept for the pages a failure names.
void PAGE;
