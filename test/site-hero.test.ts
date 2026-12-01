import { readFileSync } from 'node:fs';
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
    expect(story.replace(/<span class="phrase">[^<]*<\/span>/g, '').trim()).toBe('');
    // Each phrase ends where Chinese may break: at its punctuation, or before Latin text.
    for (const phrase of phrases.slice(0, -1)) expect(phrase, phrase).toMatch(/([、，。：]|[一-鿿])$/);
    expect(phrases.at(-1)).toMatch(/。$/);
    expect(css).not.toMatch(/hero-story[^}]*word-break: keep-all/);
  });
});
