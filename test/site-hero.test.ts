import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SITE } from './site-pages';

// The landing page's hero (site/DESIGN-GUIDELINES.md, "Page structure", row 2; design language 7.1): who the
// page is for, the headline, the sentence that defines Harness Relay, the ask box, and the downloads.
// Measured in Chromium and WebKit from 320px to 1440px when it was made; these keep what the measuring found.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const css = read('site/assets/site.css');
const PAGES = [{ file: 'site/index.html' }, { file: 'site/zh-TW/index.html' }];

/** The hero's markup, from its section's start to the next section. */
const hero = (html: string) => html.slice(html.indexOf('<section class="hero"'), html.indexOf('<section class="section" id="use-cases"'));

/** A rule's declarations at the top level of site.css, found as text. */
const rule = (selector: string) => {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
};

describe("the landing page's hero", () => {
  it('says who the page is for, then the headline, the sentence, the ask box and the downloads, in that order', () => {
    for (const { file } of PAGES) {
      const html = hero(read(file));
      const order = [
        'class="hero-for"',
        '<h1 id="hero-title"',
        'class="lead hero-story"',
        '<form class="ask"',
        'data-downloads',
        'class="cta-row"',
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

  it('peeks Claude Code, Grok (top-left) and Codex, Antigravity (top-right) in four distinct role outfits above the ask box in both languages', () => {
    const expected = [
      { group: 'hero-peek-left', cls: 'hero-peek-claude', species: 'claude', outfit: 'lead' },
      { group: 'hero-peek-left', cls: 'hero-peek-grok', species: 'grok', outfit: 'researcher' },
      { group: 'hero-peek-right', cls: 'hero-peek-codex', species: 'codex', outfit: 'builder' },
      { group: 'hero-peek-right', cls: 'hero-peek-antigravity', species: 'antigravity', outfit: 'designer' },
    ] as const;
    // Four distinct species and four distinct non-default outfits.
    expect(new Set(expected.map((e) => e.species)).size).toBe(4);
    expect(new Set(expected.map((e) => e.outfit)).size).toBe(4);
    for (const { species, outfit } of expected) {
      expect(existsSync(new URL(`../site/assets/avatars/${species}/${outfit}.webp`, import.meta.url))).toBe(true);
    }

    for (const { file } of PAGES) {
      const prefix = file === 'site/index.html' ? '' : '../';
      const html = hero(read(file));
      const stageMatch = html.match(/<div class="hero-ask-stage">([\s\S]*?)<form class="ask" data-ask>/);
      expect(stageMatch, file).not.toBeNull();
      const stage = stageMatch![1]!;
      expect(stage, file).toContain('<div class="hero-peek" aria-hidden="true">');
      const leftBlock = stage.match(/<div class="hero-peek-group hero-peek-left">([\s\S]*?)<\/div>/)?.[1] ?? '';
      const rightBlock = stage.match(/<div class="hero-peek-group hero-peek-right">([\s\S]*?)<\/div>/)?.[1] ?? '';
      expect(leftBlock.match(/<img\b/g), `${file} left count`).toHaveLength(2);
      expect(rightBlock.match(/<img\b/g), `${file} right count`).toHaveLength(2);

      for (const item of expected) {
        const block = item.group === 'hero-peek-left' ? leftBlock : rightBlock;
        const src = `${prefix}assets/avatars/${item.species}/${item.outfit}.webp`;
        expect(block, `${file} ${item.species}`).toContain(`class="hero-peek-item ${item.cls}"`);
        expect(block, `${file} ${item.species}`).toContain(
          `src="${src}" alt="" width="92" height="92" decoding="async" fetchpriority="low"`,
        );
      }
    }

    // Docs static ask mockups do not include hero peeking motion.
    for (const doc of ['site/docs/first-chat/index.html', 'site/zh-TW/docs/first-chat/index.html']) {
      expect(read(doc), doc).not.toContain('hero-peek');
    }
  });

  it('animates the hero peeking characters with compositor-only CSS behind prefers-reduced-motion and reserves layout space at every breakpoint', () => {
    const stageRule = rule('.hero-ask-stage');
    expect(stageRule).toContain('isolation: isolate;');
    expect(stageRule).toContain('padding-top: var(--hero-peek-space);');

    const peekRule = rule('.hero-peek');
    expect(peekRule).toContain('pointer-events: none;');
    expect(peekRule).toContain('contain: layout style;');
    expect(peekRule).toContain('z-index: 0;');

    const askRule = rule('.hero .ask');
    expect(askRule).toContain('z-index: 1;');

    // Animations are gated inside prefers-reduced-motion: no-preference and stop after finite cycles (WCAG 2.2.2).
    const motionStart = css.indexOf('@media (prefers-reduced-motion: no-preference) {', css.indexOf('.hero-preview-note'));
    expect(motionStart).toBeGreaterThan(-1);
    const motionBlock = css.slice(motionStart, css.indexOf('\n@keyframes hero-peek-play-l', motionStart));
    expect(motionBlock).toContain('hero-peek-play-l');
    expect(motionBlock).toContain('hero-peek-play-r');
    expect(motionBlock).toContain('hero-peek-hop');
    expect(motionBlock).not.toContain('infinite');
    // Submit hop animates .hero-peek rather than replacing animation-name on .hero-peek-img (which would restart the entrance).
    expect(motionBlock).toContain('.hero-ask-stage:has(.ask.is-sending) .hero-peek {');
    expect(motionBlock).not.toContain('.hero-ask-stage:has(.ask.is-sending) .hero-peek-img');
    // Hover lift is gated behind @media (hover: hover) so touch devices do not stick in a lifted state after tapping.
    expect(motionBlock).toContain('@media (hover: hover)');
    expect(motionBlock).toContain('.hero-ask-stage:hover .hero-peek-group');
    expect(motionBlock).toContain('.hero-ask-stage:focus-within .hero-peek-group');

    // Keyframes animate only GPU-composited properties (transform and opacity) without CSS variables
    // (var() inside @keyframes or multiple simultaneous transform animations forces Blink off the compositor).
    for (const name of ['hero-peek-play-l', 'hero-peek-play-r', 'hero-peek-hop']) {
      const start = css.indexOf(`@keyframes ${name} {`);
      expect(start, name).toBeGreaterThan(-1);
      const body = css.slice(start, css.indexOf('\n}\n', start));
      expect(body, `${name} avoids var() for GPU compositing`).not.toContain('var(');
      const props = [...body.matchAll(/^\s+([a-z-]+):/gm)].map((m) => m[1]);
      expect(props.length, name).toBeGreaterThan(0);
      for (const prop of props) expect(['transform', 'opacity'], `${name}:${prop}`).toContain(prop);
    }

    // Mobile (<=640px) and narrow-phone (<=380px) overrides scale down the sprites cleanly.
    const mobileBlock = css.slice(
      css.indexOf('@media (max-width: 640px) {'),
      css.indexOf('\n}\n', css.indexOf('@media (max-width: 640px) {')),
    );
    expect(mobileBlock).toContain('.hero-ask-stage');
    expect(mobileBlock).toContain('--hero-peek-size: 66px;');
    const narrowBlock = css.slice(
      css.indexOf('@media (max-width: 380px) {'),
      css.indexOf('\n}\n', css.indexOf('@media (max-width: 380px) {')),
    );
    expect(narrowBlock).toContain('.hero-ask-stage');
    expect(narrowBlock).toContain('--hero-peek-size: 54px;');
  });
});

describe('extended peeking characters across the website', () => {
  const heroCast = [
    { species: 'claude', outfit: 'lead' },
    { species: 'grok', outfit: 'researcher' },
    { species: 'codex', outfit: 'builder' },
    { species: 'antigravity', outfit: 'designer' },
  ] as const;

  const landingPlacements: readonly {
    sectionId: string;
    wrapper: string;
    side: 'section-peek-left' | 'section-peek-right';
    size: number;
    chars: readonly { cls: string; species: string; outfit: string }[];
  }[] = [
    {
      sectionId: 'kits',
      wrapper: 'section-peek-stage section-peek-kits',
      side: 'section-peek-left',
      size: 84,
      chars: [
        { cls: 'section-peek-a', species: 'copilot', outfit: 'architect' },
        { cls: 'section-peek-b', species: 'muse', outfit: 'writer' },
      ],
    },
    {
      sectionId: 'agents',
      wrapper: 'section-peek-stage section-peek-backends',
      side: 'section-peek-right',
      size: 84,
      chars: [
        { cls: 'section-peek-a', species: 'cline', outfit: 'builder' },
        { cls: 'section-peek-b', species: 'acp', outfit: 'default' },
      ],
    },
    {
      sectionId: 'teams',
      wrapper: 'section-peek-stage section-peek-teams',
      side: 'section-peek-right',
      size: 84,
      chars: [
        { cls: 'section-peek-a', species: 'goose', outfit: 'reviewer' },
        { cls: 'section-peek-b', species: 'pi', outfit: 'designer' },
      ],
    },
    {
      sectionId: 'start',
      wrapper: 'section-peek-horizon',
      side: 'section-peek-left',
      size: 88,
      chars: [
        { cls: 'section-peek-a', species: 'opencode', outfit: 'security' },
        { cls: 'section-peek-b', species: 'openhands', outfit: 'researcher' },
      ],
    },
  ];

  const useCaseCtaChars = [
    { cls: 'section-peek-a', species: 'acp', outfit: 'lead' },
    { cls: 'section-peek-b', species: 'muse', outfit: 'designer' },
  ] as const;

  it('showcases all 12 member species and all 9 outfits across the landing page in both languages, plus two fresh outfits on the use-cases CTA', () => {
    const extendedChars = landingPlacements.flatMap((p) => p.chars);
    const allLanding = [...heroCast, ...extendedChars];

    // All 12 member species appear exactly once as peeking characters on the landing page.
    expect(new Set(allLanding.map((c) => c.species)).size).toBe(12);
    // All 8 newly placed landing characters wear 8 completely distinct outfits, and all 9 catalog outfits appear on the page.
    expect(new Set(extendedChars.map((c) => c.outfit)).size).toBe(8);
    expect(new Set(allLanding.map((c) => c.outfit)).size).toBe(9);
    // Use-cases CTA pairs two distinct species/outfits not already paired on the landing page.
    const landingPairs = new Set(allLanding.map((c) => `${c.species}/${c.outfit}`));
    expect(new Set(useCaseCtaChars.map((c) => c.species)).size).toBe(2);
    expect(new Set(useCaseCtaChars.map((c) => c.outfit)).size).toBe(2);
    for (const c of useCaseCtaChars) {
      expect(landingPairs.has(`${c.species}/${c.outfit}`), `${c.species}/${c.outfit}`).toBe(false);
    }

    for (const { species, outfit } of [...extendedChars, ...useCaseCtaChars]) {
      expect(existsSync(new URL(`../site/assets/avatars/${species}/${outfit}.webp`, import.meta.url)), `${species}/${outfit}.webp`).toBe(
        true,
      );
    }

    // Verify landing pages (EN and zh-TW).
    for (const { file } of PAGES) {
      const prefix = file === 'site/index.html' ? '' : '../';
      const html = read(file);
      expect(html.match(/class="section-peek-img"/g), `${file} total section peeks`).toHaveLength(8);
      for (const p of landingPlacements) {
        const secStart = html.indexOf(`id="${p.sectionId}"`);
        expect(secStart, `${file} #${p.sectionId}`).toBeGreaterThan(-1);
        const secEnd = html.indexOf('</section>', secStart);
        const sectionHtml = html.slice(secStart, secEnd);
        expect(sectionHtml, `${file} #${p.sectionId} wrapper`).toContain(`class="${p.wrapper}"`);
        expect(sectionHtml, `${file} #${p.sectionId} side`).toContain(`class="section-peek-group ${p.side}"`);
        expect(sectionHtml, `${file} #${p.sectionId} aria-hidden`).toContain('aria-hidden="true"');
        for (const c of p.chars) {
          const src = `${prefix}assets/avatars/${c.species}/${c.outfit}.webp`;
          expect(sectionHtml, `${file} #${p.sectionId} ${c.species}`).toContain(`class="section-peek-item ${c.cls}"`);
          expect(sectionHtml, `${file} #${p.sectionId} ${c.species} img`).toContain(
            `src="${src}" alt="" width="${p.size}" height="${p.size}" loading="lazy" decoding="async" fetchpriority="low"`,
          );
        }
      }
    }

    // Verify use-cases pages (EN and zh-TW).
    for (const { file, prefix } of [
      { file: 'site/use-cases/index.html', prefix: '../' },
      { file: 'site/zh-TW/use-cases/index.html', prefix: '../../' },
    ]) {
      const html = read(file);
      const ctaMatch = html.match(/<section class="section start uc-cta"[\s\S]*?<\/section>/);
      expect(ctaMatch, file).not.toBeNull();
      const cta = ctaMatch![0];
      expect(cta, file).toContain('<div class="section-peek-horizon" aria-hidden="true">');
      expect(cta, file).toContain('class="section-peek-group section-peek-left"');
      expect(cta.match(/class="section-peek-img"/g), file).toHaveLength(2);
      for (const c of useCaseCtaChars) {
        const src = `${prefix}assets/avatars/${c.species}/${c.outfit}.webp`;
        expect(cta, `${file} ${c.species}`).toContain(`class="section-peek-item ${c.cls}"`);
        expect(cta, `${file} ${c.species} img`).toContain(
          `src="${src}" alt="" width="88" height="88" loading="lazy" decoding="async" fetchpriority="low"`,
        );
      }
    }

    // Docs pages and the share viewer stay still and do not include section peeking characters.
    for (const untouched of [
      'site/docs/index.html',
      'site/zh-TW/docs/index.html',
      'site/docs/first-chat/index.html',
      'site/zh-TW/docs/first-chat/index.html',
      'site/docs/agents/index.html',
      'site/docs/teams/index.html',
      'site/docs/tools/index.html',
      'site/share/index.html',
    ]) {
      expect(read(untouched), untouched).not.toContain('section-peek');
    }
  });

  it('reserves layout space, clips cleanly, uses zero offscreen idle animations, and gates motion behind prefers-reduced-motion and hover:hover', () => {
    const stageRule = rule('.section-peek-stage');
    expect(stageRule).toContain('isolation: isolate;');
    expect(stageRule).toContain('padding-top: var(--section-peek-space);');

    const peekRule = rule('.section-peek');
    expect(peekRule).toContain('pointer-events: none;');
    expect(peekRule).toContain('contain: layout style;');
    expect(peekRule).toContain('z-index: 0;');

    const horizonRule = rule('.section-peek-horizon');
    expect(horizonRule).toContain('overflow: hidden;');
    expect(horizonRule).toContain('pointer-events: none;');
    expect(horizonRule).toContain('contain: layout style;');

    const sectionBlockStart = css.indexOf('.section-peek-stage {');
    expect(sectionBlockStart).toBeGreaterThan(-1);
    const sectionCss = css.slice(sectionBlockStart, css.indexOf('/* Agents:', sectionBlockStart));

    // Motion is strictly inside prefers-reduced-motion: no-preference, with hover guarded by hover:hover and zero infinite/idle loops.
    const motionStart = sectionCss.indexOf('@media (prefers-reduced-motion: no-preference) {');
    expect(motionStart).toBeGreaterThan(-1);
    const motionBlock = sectionCss.slice(motionStart, sectionCss.indexOf('@media (max-width: 640px) {', motionStart));
    expect(motionBlock).toContain('.section-peek-stage:focus-within .section-peek-group');
    expect(motionBlock).toContain('.section.start:focus-within .section-peek-group');
    expect(motionBlock).toContain('@media (hover: hover)');
    expect(motionBlock).toContain('.section-peek-stage:hover .section-peek-group');
    expect(motionBlock).toContain('.section.start:hover .section-peek-group');
    expect(motionBlock).toContain('.section-peek-kits:has(.kit-panel.is-active.is-applied) .section-peek');
    expect(motionBlock).toContain('hero-peek-hop 0.45s var(--ease) 1');
    expect(motionBlock).not.toContain('infinite');
    expect(motionBlock).not.toContain('.section-peek-img');

    // Mobile (<=640px) and narrow-phone (<=380px) overrides scale down both card and horizon peeks cleanly.
    expect(sectionCss).toContain('@media (max-width: 640px) {');
    expect(sectionCss).toContain('--section-peek-size: 64px;');
    expect(sectionCss).toContain('--section-peek-size: 66px;');
    expect(sectionCss).toContain('@media (max-width: 380px) {');
    expect(sectionCss).toContain('--section-peek-size: 54px;');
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
    // Its buttons are 44px to tap on a touch screen (top-right Hide extends its reach via ::after).
    const coarse = css.slice(css.indexOf('@media (pointer: coarse) {', css.indexOf('.app-mock-plan-line {')));
    const coarseBlock = coarse.slice(0, coarse.indexOf('\n}\n'));
    expect(coarseBlock).toMatch(/\.app-mock-plan-toggle \{\n {4}min-height: 44px;/);
    expect(coarseBlock).toContain('.app-mock-plan-head .app-mock-plan-toggle::after');
    expect(coarseBlock).toContain('height: 44px;');
    // Expanded card keeps Hide/收合 pinned to the top-right corner on every width.
    expect(rule('.app-mock-plan-card')).toContain('container-name: mock-plan-card;');
    expect(rule('.app-mock-plan-head')).toContain('display: grid;');
    expect(rule('.app-mock-plan-head .app-mock-plan-toggle')).toContain('grid-row: 1;');
    expect(rule('.app-mock-plan-head .app-mock-plan-toggle')).toContain('justify-self: end;');
    expect(css).toContain('@container mock-plan-card (max-width: 520px)');
  });

  it('keeps the preview inside its box on a phone: every grid in it shrinks to the box', () => {
    for (const selector of ['.app-mock', '.app-mock-thread', '.app-mock-dock', '.app-mock-plan', '.app-mock-plan-card'])
      expect(rule(selector), selector).toContain('grid-template-columns: minmax(0, 1fr);');
    expect(css).toMatch(/\.app-mock-replies,\n\.app-mock-reply \{\n {2}display: grid;\n {2}grid-template-columns: minmax\(0, 1fr\);/);
  });
});

describe("the landing pages' links", () => {
  it('lead only to what is there: their sections, the site’s pages and sections, and the repository’s files', () => {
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
  it('scrolls Explore’s list inside itself on short screens, drops header stars at 980px, and stacks FAQ at 920px', () => {
    const block = (start: string) => css.slice(css.indexOf(start), css.indexOf('\n}\n', css.indexOf(start)));
    expect(block('@media (max-width: 980px) {')).toContain('.site-header .header-tools .stars {\n    display: none;');
    // On a short screen (a phone turned sideways) Explore's list scrolls inside itself.
    expect(rule('.explore nav')).toContain('max-height: calc(100dvh - 72px);');
    expect(rule('.explore nav')).toContain('overflow-y: auto;');
    // The common questions stack under their heading where the two columns no longer fit.
    expect(block('@media (max-width: 920px) {')).toContain('.faq-grid,');
  });
});
