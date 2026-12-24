import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  applySeasonalPage,
  pageLang,
  resolveSeasonalTheme as siteResolveSeasonalTheme,
  SEASONAL_THEMES as SITE_SEASONAL_THEMES,
  wire,
} from '../site/assets/seasonal.js';
import { resolveSeasonalTheme as appResolveSeasonalTheme, SEASONAL_THEMES as APP_SEASONAL_THEMES } from '../src/web/seasonal';
import { PAGE_FILES, SITE_PAGES } from './site-pages';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

interface FakeNode {
  tag: string;
  className: string;
  attrs: Map<string, string>;
  children: FakeNode[];
  style: {
    left: string;
    width: string;
    height: string;
    setProperty(k: string, v: string): void;
    props: Map<string, string>;
  };
  readonly firstChild: FakeNode | null;
  getAttribute(k: string): string | null;
  setAttribute(k: string, v: string): void;
  removeAttribute(k: string): void;
  appendChild(child: FakeNode): FakeNode;
  insertBefore(child: FakeNode, ref: FakeNode | null): FakeNode;
  remove(): void;
  querySelector(selector: string): FakeNode | null;
}

/** Minimal fake DOM node to verify site/assets/seasonal.js wiring without jsdom. */
function makeFakeNode(tag: string): FakeNode {
  const attrs = new Map<string, string>();
  const children: FakeNode[] = [];
  const styleProps = new Map<string, string>();
  let parent: FakeNode | null = null;
  const node: FakeNode = {
    tag,
    className: '',
    attrs,
    children,
    style: {
      left: '',
      width: '',
      height: '',
      setProperty: (k: string, v: string) => void styleProps.set(k, v),
      props: styleProps,
    },
    get firstChild() {
      return children[0] ?? null;
    },
    getAttribute: (k: string) => attrs.get(k) ?? null,
    setAttribute: (k: string, v: string) => void attrs.set(k, v),
    removeAttribute: (k: string) => void attrs.delete(k),
    appendChild(child: FakeNode) {
      children.push(child);
      (child as FakeNode & { _setParent?(p: FakeNode | null): void })._setParent?.(node);
      return child;
    },
    insertBefore(child: FakeNode, ref: FakeNode | null) {
      const idx = ref ? children.indexOf(ref) : -1;
      if (idx >= 0) children.splice(idx, 0, child);
      else children.unshift(child);
      (child as FakeNode & { _setParent?(p: FakeNode | null): void })._setParent?.(node);
      return child;
    },
    remove() {
      if (!parent) return;
      const idx = parent.children.indexOf(node);
      if (idx >= 0) parent.children.splice(idx, 1);
      parent = null;
    },
    querySelector(selector: string) {
      const cls = selector.startsWith('.') ? selector.slice(1) : '';
      return children.find((c) => c.className.split(/\s+/).includes(cls) || c.attrs.get('class') === cls) ?? null;
    },
  };
  (node as FakeNode & { _setParent?(p: FakeNode | null): void })._setParent = (p) => {
    parent = p;
  };
  return node;
}

function fakeLandingDoc(lang: string) {
  const html = makeFakeNode('html');
  html.setAttribute('lang', lang);
  const hero = makeFakeNode('section');
  hero.appendChild(makeFakeNode('div')); // .hero-stack
  const brand = makeFakeNode('a');
  const doc = {
    documentElement: html,
    createElement: (tag: string) => makeFakeNode(tag),
    createElementNS: (_ns: string, tag: string) => makeFakeNode(tag),
    querySelector: (selector: string) => {
      if (selector === 'section.hero') return hero;
      if (selector === '.site-header .brand') return brand;
      return null;
    },
  };
  return { doc, html, hero, brand };
}

describe("the landing page's seasonal themes", () => {
  it('matches the app seasonal calendar day by day across 2025–2028 in both languages', () => {
    expect(SITE_SEASONAL_THEMES).toEqual([...APP_SEASONAL_THEMES]);
    expect(pageLang('en')).toBe('en');
    expect(pageLang('zh-TW')).toBe('zh-TW');
    expect(pageLang('zh-Hant')).toBe('zh-TW');
    expect(pageLang('')).toBe('en');

    for (let y = 2025; y <= 2028; y++) {
      const start = new Date(y, 0, 1, 12, 0, 0, 0);
      const end = new Date(y, 11, 31, 12, 0, 0, 0);
      for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
        for (const lang of ['en', 'zh-TW'] as const) {
          expect(siteResolveSeasonalTheme(lang, d), `${lang} ${d.toDateString()}`).toBe(appResolveSeasonalTheme(lang, d));
        }
      }
    }
  });

  it('wires data-seasonal, hero ambient layer, and header brand ornament on holiday dates, and clears on ordinary days', () => {
    const xmas = new Date(2026, 11, 24, 12);
    const enPage = fakeLandingDoc('en');
    expect(wire({ doc: enPage.doc, now: xmas })).toBe('christmas');
    expect(enPage.html.getAttribute('data-seasonal')).toBe('christmas');
    expect(enPage.hero.firstChild?.className).toBe('seasonal-hero-layer');
    expect(enPage.hero.firstChild?.getAttribute('aria-hidden')).toBe('true');
    expect(enPage.brand.children.some((c) => c.getAttribute('class') === 'seasonal-brand-ornament')).toBe(true);

    // Calling applySeasonalPage again with the same theme does not duplicate layers.
    const countBefore = enPage.hero.children.length;
    applySeasonalPage(enPage.doc, 'christmas');
    expect(enPage.hero.children.length).toBe(countBefore);

    // Switching themes replaces the layer and ornament cleanly; clearing removes both.
    applySeasonalPage(enPage.doc, 'new-year');
    expect(enPage.html.getAttribute('data-seasonal')).toBe('new-year');
    expect(enPage.hero.firstChild?.getAttribute('data-seasonal-backdrop')).toBe('new-year');
    expect(enPage.hero.children.length).toBe(countBefore);
    expect(enPage.brand.children.length).toBe(1);
    expect(enPage.brand.children[0]?.getAttribute('data-seasonal-ornament')).toBe('new-year');

    applySeasonalPage(enPage.doc, null);
    expect(enPage.html.getAttribute('data-seasonal')).toBeNull();
    expect(enPage.hero.children.length).toBe(1);
    expect(enPage.brand.children.length).toBe(0);

    // Mid-Autumn activates on zh-TW landing page, not on en landing page.
    const midAutumn = new Date(2026, 8, 25, 12);
    const zhPage = fakeLandingDoc('zh-TW');
    expect(wire({ doc: zhPage.doc, now: midAutumn })).toBe('mid-autumn');
    expect(zhPage.html.getAttribute('data-seasonal')).toBe('mid-autumn');

    const enMidAutumn = fakeLandingDoc('en');
    expect(wire({ doc: enMidAutumn.doc, now: midAutumn })).toBeNull();
    expect(enMidAutumn.html.getAttribute('data-seasonal')).toBeNull();
    expect(enMidAutumn.hero.children.length).toBe(1);
    expect(enMidAutumn.brand.children.length).toBe(0);
  });

  it('loads seasonal assets on the two landing homepages only, keeping docs, use-cases and share pages clean', () => {
    for (const page of SITE_PAGES) {
      const html = read(page.file);
      const isHome = page.path === '';
      const prefix = page.lang === 'zh-TW' ? '../' : '';
      if (isHome) {
        expect(html, page.file).toContain(`<link rel="stylesheet" href="${prefix}assets/seasonal.css" />`);
        expect(html, page.file).toContain(`<script type="module" src="${prefix}assets/seasonal.js"></script>`);
      } else {
        expect(html, page.file).not.toContain('assets/seasonal.css');
        expect(html, page.file).not.toContain('assets/seasonal.js');
      }
    }
    const share = read('site/share/index.html');
    expect(share).not.toContain('assets/seasonal.css');
    expect(share).not.toContain('assets/seasonal.js');
    expect(PAGE_FILES.length).toBeGreaterThan(2);
  });

  it('defines light, system-dark, explicit-dark palettes, overflow clip, and reduced-motion rules in site seasonal.css', () => {
    const css = read('site/assets/seasonal.css');
    for (const id of SITE_SEASONAL_THEMES) {
      expect(css, `${id} light`).toContain(`:root[data-seasonal='${id}'] {`);
      expect(css, `${id} system dark`).toContain(`:root:not([data-theme='light'])[data-seasonal='${id}'] {`);
      expect(css, `${id} explicit dark`).toContain(`:root[data-theme='dark'][data-seasonal='${id}'] {`);
    }
    expect(css).toContain('overflow: clip;');
    expect(css).toContain('pointer-events: none;');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('.seasonal-hero-particles {\n    display: none;');
  });
});
