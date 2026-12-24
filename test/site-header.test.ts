import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PAGE_FILES } from './site-pages';

// The landing page's header on a narrow screen: the name, the language switch and the buttons each stay on
// one line (measured in Chromium at every width from 320px to 1300px, in both languages), and where the
// name does not fit beside the rest it goes, the logo staying (in the footer's logo link too, by the same rule).

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const css = read('site/assets/site.css');
/** A rule's declarations at the top level of site.css, found as text (not by a pattern made from the selector). */
const rule = (selector: string) => {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
};

describe("the landing page's header", () => {
  it('never breaks 中文, or the switch, onto two lines: the switch is not squeezed by the buttons beside it', () => {
    expect(rule('.lang')).toContain('flex: none;');
    expect(rule('.lang a')).toContain('white-space: nowrap;');
  });

  it('keeps the name on one line, and hides it, not the logo, below the width where it fits beside the rest', () => {
    expect(rule('.brand')).toContain('white-space: nowrap;');
    expect(rule('.brand svg')).toContain('flex: none;');
    // The name, the switch and the buttons need some 481px: at 500px and below, the logo alone.
    expect(css).toMatch(/@media \(max-width: 500px\) \{\n {2}\.brand span \{\n {4}display: none;\n {2}\}/);
    expect(css.match(/\.brand span \{\s*display: none;/g)).toHaveLength(1);
    // Screen readers still hear the name: the rule hides it in every one of the mark's links (the header's and
    // the footer's), so each has a label, one per language, that starts with the name it shows (WCAG's label in name).
    for (const page of PAGE_FILES) {
      const html = read(page);
      const links = [...html.matchAll(/<a\b([^>]*\bclass="(?:[^"]*\s)?brand(?:\s[^"]*)?"[^>]*)>([\s\S]*?)<\/a>/g)].map((m) => ({
        label: m[1].match(/\baria-label="([^"]*)"/)?.[1],
        name: m[2].match(/<span>([^<]+)<\/span>/)?.[1],
        at: m.index,
      }));
      // One in the header, one in the footer.
      expect(links, page).toHaveLength(2);
      expect(links[0].at > html.indexOf('<header') && links[0].at < html.indexOf('</header>'), page).toBe(true);
      expect(links[1].at > html.indexOf('<footer'), page).toBe(true);
      for (const link of links) {
        expect(link.name, page).toBe('Harness Relay');
        expect(link.label, page).toBeDefined();
        expect(link.label!.startsWith(link.name!), `${page}: "${link.label}"`).toBe(true);
      }
      expect(links[1].label, page).toBe(links[0].label);
    }
  });

  it('scrolls no page sideways on a phone, down to a 280px screen (measured in Chromium at every width from 280px)', () => {
    /** The declarations of `selector` inside the `@media (max-width: <width>px)` block that holds it. */
    const inside = (width: number, selector: string) => {
      const blocks = css
        .split(`@media (max-width: ${width}px) {`)
        .slice(1)
        .map((b) => b.slice(0, b.indexOf('\n}\n')));
      const block = blocks.find((b) => b.includes(`\n  ${selector} {`));
      expect(block, `${selector} at ${width}px`).toBeDefined();
      const start = block!.indexOf(`\n  ${selector} {`);
      return block!.slice(start, block!.indexOf('}', start));
    };
    // A long command or package name (@earendil-works/pi-coding-agent) breaks where it must, rather than
    // widen the quick start's list or the backends' excerpt.
    expect(inside(480, ':not(pre) > code')).toContain('white-space: normal;');
    expect(inside(480, ':not(pre) > code')).toContain('overflow-wrap: anywhere;');
    // The approval card's buttons ("Always allow “npx tsx” in this chat") wrap.
    expect(inside(480, '.ui-approval .ui-btn')).toContain('white-space: normal;');
    // So do the changes card's ("Apply to working directory").
    expect(inside(480, '.ui-changes .ui-btn')).toContain('white-space: normal;');
    // The headline takes the display token's phone size (32/42), so that the phrases it keeps whole fit.
    expect(rule('.phrase')).toContain('white-space: nowrap;');
    expect(inside(640, 'h1')).toContain('font-size: 32px;');
    // The header's controls draw closer, and the page's sides narrow.
    expect(inside(360, ':root')).toContain('--gutter: 12px;');
    expect(inside(360, '.header-tools')).toContain('gap: 6px;');
    expect(inside(360, '.lang a')).toContain('padding: 4px 8px;');
    expect(inside(360, '.explore summary')).toContain('height: 32px;');
    expect(inside(360, '.explore summary')).toContain('font-size: 13px;');
    expect(inside(360, '.header-tools .btn.theme-toggle')).toContain('width: 32px;');
    expect(inside(300, '.lang a')).toContain('padding: 4px 6px;');
    expect(inside(300, '.explore summary')).toContain('font-size: 11.5px;');
  });

  it('keeps the Explore disclosure visible at all widths, contained in the viewport, 44px to tap on touch screens, and wired for dismissal', () => {
    expect(rule('.explore')).toContain('display: block;');
    expect(css).not.toContain('.site-nav');
    const nav = rule('.explore nav');
    expect(nav).toContain('position: absolute;');
    expect(nav).toContain('max-width: calc(100vw - 24px);');
    expect(nav).toContain('max-height: calc(100dvh - 72px);');
    expect(nav).toContain('overflow-y: auto;');
    expect(nav).toContain('overscroll-behavior: contain;');
    const coarse = css.slice(css.indexOf('@media (pointer: coarse) {', css.indexOf('\n.explore nav {')));
    expect(coarse.slice(0, coarse.indexOf('\n}\n'))).toMatch(/\.explore nav a \{\n {4}min-height: 44px;/);
    // site.js closes Explore on outside click, link click, Escape (returning focus to summary), and focusout.
    const js = read('site/assets/site.js');
    expect(js).toContain("const explore = document.querySelector('.explore');");
    expect(js).toContain("if (!explore.contains(event.target) || event.target.closest('a')) explore.open = false;");
    expect(js).toContain("if (event.key === 'Escape' && explore.open) {");
    expect(js).toContain("explore.querySelector('summary').focus();");
    expect(js).toContain("explore.addEventListener('focusout'");
  });
});
