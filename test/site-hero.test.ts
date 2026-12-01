import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The landing page's hero (site/DESIGN-GUIDELINES.md, "Page structure", row 2; design language 7.1): who the
// page is for, the headline, the sentence that defines Harness Relay, the ask box, the downloads, and last an
// arrow down to the use cases that bobs only when motion is allowed. Measured in Chromium and WebKit from
// 320px to 1440px when it was made; these keep what the measuring found.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const css = read('site/assets/site.css');
const PAGES = [
  { file: 'site/index.html', cue: 'Scroll down to the use cases' },
  { file: 'site/zh-TW/index.html', cue: '往下看使用情境' },
];

/** The hero's markup, from its section's start to the next section. */
const hero = (html: string) => html.slice(html.indexOf('<section class="hero"'), html.indexOf('<section class="section" id="use-cases"'));

/** A rule's declarations at the top level of site.css, found as text. */
const rule = (selector: string) => {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
};

describe("the landing page's hero", () => {
  it('says who the page is for, then the headline, the sentence, the ask box, the downloads and the arrow, in that order', () => {
    for (const { file } of PAGES) {
      const html = hero(read(file));
      const order = [
        'class="hero-for"',
        '<h1 id="hero-title"',
        'class="lead hero-story"',
        '<form class="ask"',
        'data-downloads',
        'class="cta-row"',
        'class="scroll-cue"',
      ].map((part) => html.indexOf(part));
      for (const at of order) expect(at, file).toBeGreaterThan(0);
      expect(
        [...order].sort((a, b) => a - b),
        file,
      ).toEqual(order);
      // The line above the headline is the only one (the guidelines avoid labels above headings).
      expect(read(file).match(/class="hero-for"/g), file).toHaveLength(1);
    }
  });

  it('ends on an arrow down to the use cases, the section right after it, named for screen readers in the page’s language', () => {
    for (const { file, cue } of PAGES) {
      const page = read(file);
      const link = hero(page).match(
        /<a class="scroll-cue" href="([^"]+)" aria-label="([^"]+)"><svg aria-hidden="true"><use href="#([^"]+)" \/><\/svg><\/a>/,
      );
      expect(link, file).not.toBeNull();
      const [, href, label, icon] = link!;
      expect(href, file).toBe('#use-cases');
      expect(label, file).toBe(cue);
      expect(page, file).toContain(`<symbol id="${icon}"`);
      // The next section is the one it points at.
      expect(page.indexOf('<section class="section" id="use-cases"'), file).toBe(
        page.indexOf('</section>', page.indexOf('<section class="hero"')) + '</section>\n\n      '.length,
      );
    }
  });

  it('gives the arrow a 44px target and moves it only when motion is allowed', () => {
    const cue = rule('.scroll-cue');
    expect(cue).toContain('width: 44px;');
    expect(cue).toContain('height: 44px;');
    // Its animation is set in one place, inside the no-preference block: with reduced motion it stays still.
    const uses = [...css.matchAll(/animation: scroll-cue /g)].map((m) => m.index!);
    // Three bobs, then it rests (motion that stops, WCAG 2.2.2).
    expect(css).toContain('animation: scroll-cue 2.4s ease-in-out 3;');
    expect(uses).toHaveLength(1);
    const block = css.lastIndexOf('@media (prefers-reduced-motion: no-preference) {', uses[0]);
    expect(block).toBeGreaterThan(0);
    expect(css.slice(block, uses[0])).not.toMatch(/\n\}/);
    expect(css).toContain('@keyframes scroll-cue {');
  });

  it('keeps each clause of the Chinese sentence whole with phrases, never with keep-all, which WebKit does not break after 、 or ，', () => {
    const story = hero(read('site/zh-TW/index.html')).match(/<p class="lead hero-story">([\s\S]*?)<\/p>/)![1];
    const phrases = [...story.matchAll(/<span class="phrase">([^<]*)<\/span>/g)].map((m) => m[1]);
    expect(phrases.length).toBeGreaterThan(5);
    // Nothing outside the phrases but the space between Chinese and Latin text.
    for (const between of story.split(/<span class="phrase">[^<]*<\/span>/)) expect(between.trim()).toBe('');
    // Each phrase ends where Chinese may break: at its punctuation, or before Latin text.
    for (const phrase of phrases.slice(0, -1)) expect(phrase, phrase).toMatch(/([、，。：]|[一-鿿])$/);
    expect(phrases.at(-1)).toMatch(/。$/);
    expect(css).not.toMatch(/hero-story[^}]*word-break: keep-all/);
  });
});

describe("the landing page's team design in its preview", () => {
  // Each scenario (the meeting notes in the page's own markup, the others in templates): the lead member's
  // card first, its members the scenario's (data-members), the one line it folds into naming them.
  const scenarios = (html: string) => {
    const preview = html.slice(html.indexOf('data-ask-preview'), html.indexOf('<div class="download"'));
    const notes = preview.slice(preview.indexOf('data-mock-replies'), preview.indexOf('<div class="app-mock-dock">'));
    const templates = [...preview.matchAll(/<template data-mock="(\w+)"[^>]*data-members="([\w,]+)"[^>]*>([\s\S]*?)<\/template>/g)];
    return [
      { key: 'notes', members: ['claude'], body: notes },
      ...templates.map((m) => ({ key: m[1], members: m[2].split(','), body: m[3] })),
    ];
  };

  it('opens each scenario with the team the lead member designed, open, with Hide and View team, in both languages', () => {
    const words = {
      'site/index.html': { title: 'Team design', hide: 'Hide', view: 'View team', answered: (n: string) => `Answered: ${n}`, sep: ', ' },
      'site/zh-TW/index.html': { title: '團隊設計', hide: '收合', view: '查看團隊', answered: (n: string) => `${n} 已回答`, sep: '、' },
    };
    for (const { file } of PAGES) {
      const w = words[file as keyof typeof words];
      const all = scenarios(read(file));
      expect(
        all.map((s) => s.key),
        file,
      ).toEqual(['notes', 'quotes', 'report', 'own']);
      for (const { key, members, body } of all) {
        const where = `${file} ${key}`;
        // The card before the first reply.
        expect(body.indexOf('data-plan>'), where).toBeGreaterThan(-1);
        expect(body.indexOf('data-plan>'), where).toBeLessThan(body.indexOf('<article class="app-mock-reply'));
        expect(body.match(/data-plan>/g), where).toHaveLength(1);
        expect(body, where).toContain(`<div class="app-mock-plan is-answered" role="group" aria-label="${w.title}" data-plan>`);
        expect(body, where).toContain(
          `<button class="app-mock-plan-toggle" type="button" aria-expanded="true" data-plan-fold>${w.hide}</button>`,
        );
        expect(body, where).toContain(
          `<button class="app-mock-plan-toggle" type="button" aria-expanded="false" data-plan-unfold>${w.view}</button>`,
        );
        // Its members are the ones who answer, in order, and the folded line names them.
        const planned = [...body.matchAll(/<li class="t-(\w+)"><p class="app-mock-plan-member">/g)].map((m) => m[1]);
        expect(planned, where).toEqual(members);
        const answering = [...new Set([...body.matchAll(/<article class="app-mock-reply t-(\w+)" data-by="\1">/g)].map((m) => m[1]))];
        expect(answering, where).toEqual(members);
        const names = members.map((m) => `@${{ claude: 'Claude', codex: 'Codex', grok: 'Grok' }[m]}`).join(w.sep);
        expect(body, where).toContain(`data-plan-line="answered">${w.answered(names)}</span>`);
      }
    }
  });

  it('plays it before the members work, folds and opens it from its buttons, and shows it open without JavaScript', () => {
    const js = read('site/assets/site.js');
    // The members start once the team is designed; the card opens again for each new question.
    expect(js).toContain("design.classList.add('is-planning');");
    expect(js).toContain('statusRow.hidden = Boolean(design);');
    expect(js).toContain("design.classList.remove('is-answered', 'is-folded');");
    expect(js).toContain("design.classList.toggle('is-folded', fold);");
    // Without JavaScript: open, no buttons that would do nothing.
    expect(rule('html:not(.js) .app-mock-plan-toggle')).toContain('display: none;');
    // Open unless folded: the card hides only while planning or folded.
    expect(css).toMatch(/\.app-mock-plan\.is-planning \.app-mock-plan-card,\n\.app-mock-plan\.is-folded \.app-mock-plan-card,/);
    // Its buttons are 44px to tap on a touch screen.
    const coarse = css.slice(css.indexOf('@media (pointer: coarse) {', css.indexOf('.app-mock-plan-line {')));
    expect(coarse.slice(0, coarse.indexOf('\n}\n'))).toMatch(/\.app-mock-plan-toggle \{\n {4}min-height: 44px;/);
  });

  it('keeps the preview inside its box on a phone: every grid in it shrinks to the box', () => {
    for (const selector of ['.app-mock', '.app-mock-thread', '.app-mock-dock', '.app-mock-plan', '.app-mock-plan-card'])
      expect(rule(selector), selector).toContain('grid-template-columns: minmax(0, 1fr);');
    expect(css).toMatch(/\.app-mock-replies,\n\.app-mock-reply \{\n {2}display: grid;\n {2}grid-template-columns: minmax\(0, 1fr\);/);
  });
});

describe("the landing pages' links", () => {
  it('lead only to what is there: their sections, the site’s pages and sections, and the repository’s files', () => {
    const SITE = 'https://agentic-system-lab.github.io/harness-relay/';
    const BLOB = 'https://github.com/Agentic-System-Lab/harness-relay/blob/main/';
    const ids = (html: string) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    for (const { file } of PAGES) {
      const html = read(file);
      const body = html.slice(html.indexOf('<body>'));
      const base = file === 'site/index.html' ? SITE : `${SITE}zh-TW/`;
      let checked = 0;
      for (const m of body.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)) {
        const where = `${file}: ${m[1]}`;
        const url = new URL(m[1], base);
        const hash = decodeURIComponent(url.hash.slice(1));
        if (url.href.startsWith(SITE)) {
          const path = decodeURIComponent(url.pathname).slice(new URL(SITE).pathname.length);
          const target = `site/${path === '' || path.endsWith('/') ? `${path}index.html` : path}`;
          expect(existsSync(new URL(`../${target}`, import.meta.url)), where).toBe(true);
          if (hash) expect(ids(read(target)), where).toContain(hash);
          checked++;
        } else if (url.href.startsWith(BLOB)) {
          expect(
            existsSync(new URL(`../${decodeURIComponent(url.pathname).slice(new URL(BLOB).pathname.length)}`, import.meta.url)),
            where,
          ).toBe(true);
          checked++;
        }
      }
      // The FAQ's own links among them.
      expect(checked, file).toBeGreaterThan(40);
    }
  });
});

describe("the landing pages' header", () => {
  it('keeps English’s eight section links on one line down to 981px: closer from 1160px, no star count from 1040px', () => {
    const block = (start: string) => css.slice(css.indexOf(start), css.indexOf('\n}\n', css.indexOf(start)));
    expect(block('@media (max-width: 1160px) {')).toMatch(/:lang\(en\) \.site-nav \{\n {4}gap: 12px;\n {4}font-size: 13\.5px;/);
    expect(block('@media (max-width: 1040px) {')).toMatch(/:lang\(en\) \.site-header \.header-tools \.stars \{\n {4}display: none;/);
    // On a short screen (a phone turned sideways) Explore's list scrolls inside itself.
    expect(rule('.explore nav')).toContain('max-height: calc(100dvh - 72px);');
    expect(rule('.explore nav')).toContain('overflow-y: auto;');
    // The common questions stack under their heading where the two columns no longer fit.
    expect(block('@media (max-width: 920px) {')).toContain('.faq-grid,');
  });
});
