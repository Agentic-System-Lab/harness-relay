import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clampedScrollTarget, findScrollContainer, parseScrollEdge, scrollDeltaOnAxis, scrollInContainer } from '../src/web/scroll';

const WEB_DIR = join(import.meta.dirname, '..', 'src', 'web');

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

describe('parseScrollEdge', () => {
  it('parses px values, percentages, auto/none and invalid strings', () => {
    expect(parseScrollEdge('16px')).toBe(16);
    expect(parseScrollEdge('12.5px')).toBe(12.5);
    expect(parseScrollEdge('-8px')).toBe(-8);
    expect(parseScrollEdge('-8px', 0, false)).toBe(0);
    expect(parseScrollEdge('10%', 600)).toBe(60);
    expect(parseScrollEdge('auto', 600)).toBe(0);
    expect(parseScrollEdge('none', 600)).toBe(0);
    expect(parseScrollEdge('', 600)).toBe(0);
  });
});

describe('scrollDeltaOnAxis', () => {
  it('aligns start, end and center directly against the view', () => {
    expect(scrollDeltaOnAxis(480, 500, 100, 700, 'start')).toBe(380);
    expect(scrollDeltaOnAxis(480, 500, 100, 700, 'end')).toBe(-200);
    expect(scrollDeltaOnAxis(480, 500, 100, 700, 'center')).toBe(90);
  });

  it('moves minimally for nearest and stays still when already visible or spanning the view', () => {
    // Already inside [100, 700]
    expect(scrollDeltaOnAxis(150, 250, 100, 700, 'nearest')).toBe(0);
    // Already spanning [100, 700]
    expect(scrollDeltaOnAxis(50, 800, 100, 700, 'nearest')).toBe(0);
    // Above the view
    expect(scrollDeltaOnAxis(40, 120, 100, 700, 'nearest')).toBe(-60);
    // Below the view and fits inside it
    expect(scrollDeltaOnAxis(650, 760, 100, 700, 'nearest')).toBe(60);
    // Below the view and taller than the view: aligns its start edge so its beginning shows
    expect(scrollDeltaOnAxis(500, 1400, 100, 700, 'nearest')).toBe(400);
  });
});

describe('clampedScrollTarget', () => {
  it('clamps to [0, maxScroll] and handles zero/negative overflow', () => {
    expect(clampedScrollTarget(200, -500, 1000)).toBe(0);
    expect(clampedScrollTarget(800, 500, 1000)).toBe(1000);
    expect(clampedScrollTarget(200, 150, 1000)).toBe(350);
    expect(clampedScrollTarget(0, 300, 0)).toBe(0);
    expect(clampedScrollTarget(0, 300, -20)).toBe(0);
  });
});

interface FakeEl {
  parentElement: FakeEl | null;
  classList: { contains: (cls: string) => boolean };
  scrollTop: number;
  scrollLeft: number;
  scrollHeight: number;
  clientHeight: number;
  scrollWidth: number;
  clientWidth: number;
  clientTop: number;
  clientLeft: number;
  rect: { top: number; bottom: number; left: number; right: number };
  style: Partial<CSSStyleDeclaration>;
  scrollTo: ReturnType<typeof vi.fn>;
}

function makeEl(
  opts: Partial<Omit<FakeEl, 'classList' | 'rect' | 'style' | 'scrollTo'>> & {
    classes?: string[];
    rect?: Partial<FakeEl['rect']>;
    style?: Partial<CSSStyleDeclaration>;
  } = {},
): FakeEl {
  const classes = new Set(opts.classes ?? []);
  return {
    parentElement: opts.parentElement ?? null,
    classList: { contains: (cls) => classes.has(cls) },
    scrollTop: opts.scrollTop ?? 0,
    scrollLeft: opts.scrollLeft ?? 0,
    scrollHeight: opts.scrollHeight ?? 0,
    clientHeight: opts.clientHeight ?? 0,
    scrollWidth: opts.scrollWidth ?? 0,
    clientWidth: opts.clientWidth ?? 0,
    clientTop: opts.clientTop ?? 0,
    clientLeft: opts.clientLeft ?? 0,
    rect: { top: 0, bottom: 0, left: 0, right: 0, ...opts.rect },
    style: {
      overflowX: 'visible',
      overflowY: 'visible',
      position: 'static',
      scrollMarginTop: '0px',
      scrollMarginBottom: '0px',
      scrollMarginLeft: '0px',
      scrollMarginRight: '0px',
      scrollPaddingTop: 'auto',
      scrollPaddingBottom: 'auto',
      scrollPaddingLeft: 'auto',
      scrollPaddingRight: 'auto',
      ...opts.style,
    },
    scrollTo: vi.fn(),
  };
}

function installFakeDom(docEl: FakeEl, body: FakeEl, opts: { innerHeight?: number; innerWidth?: number; scrollY?: number } = {}) {
  const winScrollTo = vi.fn();
  vi.stubGlobal('window', {
    innerHeight: opts.innerHeight ?? 900,
    innerWidth: opts.innerWidth ?? 1400,
    scrollY: opts.scrollY ?? 0,
    scrollX: 0,
    scrollTo: winScrollTo,
  });
  vi.stubGlobal('document', {
    documentElement: docEl,
    body,
    scrollingElement: docEl,
  });
  vi.stubGlobal('getComputedStyle', (el: FakeEl) => el.style);
  const attachRect = (el: FakeEl) => {
    (el as unknown as Element).getBoundingClientRect = () => el.rect as DOMRect;
  };
  attachRect(docEl);
  attachRect(body);
  return { winScrollTo, attachRect };
}

describe('findScrollContainer & scrollInContainer', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('never crosses .app to scroll the document, even when body/html overflows', () => {
    const html = makeEl({ scrollHeight: 2400, clientHeight: 900, style: { overflowY: 'auto' } });
    const body = makeEl({ parentElement: html, scrollHeight: 2400, clientHeight: 900 });
    const app = makeEl({ parentElement: body, classes: ['app'], scrollHeight: 1600, clientHeight: 900, style: { overflowY: 'hidden' } });
    // Non-overflowing .messages pane (short chat)
    const messages = makeEl({
      parentElement: app,
      scrollHeight: 600,
      clientHeight: 600,
      rect: { top: 80, bottom: 680 },
      style: { overflowY: 'auto' },
    });
    const divider = makeEl({
      parentElement: messages,
      rect: { top: 500, bottom: 520 },
      style: { scrollMarginTop: '16px' },
    });
    const { winScrollTo, attachRect } = installFakeDom(html, body);
    attachRect(app);
    attachRect(messages);
    attachRect(divider);

    expect(findScrollContainer(divider as unknown as Element, 'y')).toBeNull();
    scrollInContainer(divider as unknown as Element, { block: 'start' });
    expect(messages.scrollTo).not.toHaveBeenCalled();
    expect(app.scrollTo).not.toHaveBeenCalled();
    expect(winScrollTo).not.toHaveBeenCalled();
  });

  it('clamps Read-from-there scrolling to .messages and leaves .app and window untouched', () => {
    const html = makeEl({ scrollHeight: 2400, clientHeight: 900 });
    const body = makeEl({ parentElement: html, scrollHeight: 2400, clientHeight: 900 });
    const app = makeEl({ parentElement: body, classes: ['app'], scrollHeight: 1400, clientHeight: 900, style: { overflowY: 'hidden' } });
    const messages = makeEl({
      parentElement: app,
      scrollTop: 1200,
      scrollHeight: 1900,
      clientHeight: 600,
      rect: { top: 100, bottom: 700 },
      style: { overflowY: 'auto' },
    });
    // Divider near the bottom of .messages (only 200px below it, so maxScrollTop = 1300)
    const divider = makeEl({
      parentElement: messages,
      rect: { top: 500, bottom: 520 },
      style: { scrollMarginTop: '16px' },
    });
    const { winScrollTo, attachRect } = installFakeDom(html, body);
    attachRect(app);
    attachRect(messages);
    attachRect(divider);

    scrollInContainer(divider as unknown as Element, { block: 'start' });
    // Desired top = 1200 + (500 - 16 - 100) = 1584, clamped to maxScroll = 1900 - 600 = 1300
    expect(messages.scrollTo).toHaveBeenCalledWith({ top: 1300, behavior: 'auto' });
    expect(app.scrollTo).not.toHaveBeenCalled();
    expect(winScrollTo).not.toHaveBeenCalled();
  });

  it('stops at a position: fixed layer so portal dialogs never scroll the page behind them', () => {
    const html = makeEl({ scrollHeight: 2400, clientHeight: 900 });
    const body = makeEl({ parentElement: html, scrollHeight: 2400, clientHeight: 900 });
    const scrim = makeEl({ parentElement: body, style: { position: 'fixed' } });
    const modal = makeEl({ parentElement: scrim, scrollHeight: 400, clientHeight: 400, style: { overflowY: 'auto' } });
    const field = makeEl({ parentElement: modal, rect: { top: 300, bottom: 330 } });
    const { winScrollTo, attachRect } = installFakeDom(html, body);
    attachRect(scrim);
    attachRect(modal);
    attachRect(field);

    expect(findScrollContainer(field as unknown as Element, 'y')).toBeNull();
    scrollInContainer(field as unknown as Element, { block: 'center' });
    expect(winScrollTo).not.toHaveBeenCalled();
  });

  it('scrolls a position: fixed drawer itself when the drawer overflows', () => {
    const html = makeEl({ scrollHeight: 2400, clientHeight: 900 });
    const body = makeEl({ parentElement: html, scrollHeight: 2400, clientHeight: 900 });
    const drawer = makeEl({
      parentElement: body,
      scrollTop: 0,
      scrollHeight: 1500,
      clientHeight: 900,
      rect: { top: 0, bottom: 900 },
      style: { position: 'fixed', overflowY: 'auto' },
    });
    const budgetInput = makeEl({ parentElement: drawer, rect: { top: 1100, bottom: 1140 } });
    const { winScrollTo, attachRect } = installFakeDom(html, body);
    attachRect(drawer);
    attachRect(budgetInput);

    expect(findScrollContainer(budgetInput as unknown as Element, 'y')).toBe(drawer);
    scrollInContainer(budgetInput as unknown as Element, { block: 'center' });
    // Center of [1100, 1140] is 1120; center of [0, 900] is 450; delta = 670, clamped to 600
    expect(drawer.scrollTo).toHaveBeenCalledWith({ top: 600, behavior: 'auto' });
    expect(winScrollTo).not.toHaveBeenCalled();
  });

  it('scrolls separate vertical and horizontal containers independently and respects scroll-padding', () => {
    const html = makeEl({ scrollHeight: 900, clientHeight: 900 });
    const body = makeEl({ parentElement: html, scrollHeight: 900, clientHeight: 900 });
    const app = makeEl({ parentElement: body, classes: ['app'], style: { overflowY: 'clip' } });
    const taskPage = makeEl({
      parentElement: app,
      scrollTop: 100,
      scrollHeight: 2000,
      clientHeight: 800,
      rect: { top: 0, bottom: 800, left: 0, right: 1000 },
      style: { overflowY: 'auto', scrollPaddingTop: '64px' },
    });
    // .task-columns overflows horizontally only
    const columns = makeEl({
      parentElement: taskPage,
      scrollLeft: 0,
      scrollHeight: 500,
      clientHeight: 500,
      scrollWidth: 1600,
      clientWidth: 900,
      rect: { top: 200, bottom: 700, left: 50, right: 950 },
      style: { overflowX: 'auto', overflowY: 'auto' },
    });
    const card = makeEl({
      parentElement: columns,
      rect: { top: 900, bottom: 1000, left: 1000, right: 1200 },
      style: { scrollMarginTop: '16px', scrollMarginRight: '16px' },
    });
    const { attachRect } = installFakeDom(html, body);
    attachRect(app);
    attachRect(taskPage);
    attachRect(columns);
    attachRect(card);

    scrollInContainer(card as unknown as Element, { block: 'center', inline: 'nearest', behavior: 'smooth' });
    // Vertical view is [64, 800], center = 432; target with marginTop 16 is [884, 1000], center = 942; delta = 510 -> 610
    expect(taskPage.scrollTo).toHaveBeenCalledWith({ top: 610, behavior: 'smooth' });
    // Horizontal view is [50, 950]; target right with marginRight 16 is 1216 -> delta = 266 -> 266
    expect(columns.scrollTo).toHaveBeenCalledWith({ left: 266, behavior: 'smooth' });
  });

  it('falls back to document scrolling outside .app (e.g. shared or standalone pages)', () => {
    const html = makeEl({ scrollHeight: 2400, clientHeight: 900 });
    const body = makeEl({ parentElement: html, scrollHeight: 2400, clientHeight: 900 });
    const shareRoot = makeEl({ parentElement: body, classes: ['share-page'] });
    const msg = makeEl({ parentElement: shareRoot, rect: { top: 1200, bottom: 1300 } });
    const { winScrollTo, attachRect } = installFakeDom(html, body, { innerHeight: 900, scrollY: 100 });
    attachRect(shareRoot);
    attachRect(msg);

    expect(findScrollContainer(msg as unknown as Element, 'y')).toBe(html);
    scrollInContainer(msg as unknown as Element, { block: 'start' });
    expect(winScrollTo).toHaveBeenCalledWith({ top: 1300, behavior: 'auto' });
  });
});

function stripComments(source: string): string {
  // Preserve string and template literals while removing // and /* */ comments.
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, (match) =>
    match.startsWith('/') ? '' : match,
  );
}

describe('app scroll containment invariants', () => {
  it('never calls raw Element.scrollIntoView() in src/web/', () => {
    const offenders: string[] = [];
    for (const file of walkFiles(WEB_DIR)) {
      if (!file.endsWith('.ts') && !file.endsWith('.tsx')) continue;
      const code = stripComments(readFileSync(file, 'utf8'));
      if (/\bscrollIntoView\b/.test(code)) offenders.push(relative(WEB_DIR, file));
    }
    expect(offenders).toEqual([]);
  });

  it('clips the app shell and root document rather than making .app a scroll container', () => {
    const css = readFileSync(join(WEB_DIR, 'styles.css'), 'utf8');
    expect(css).toMatch(/\.app\s*\{[^}]*overflow:\s*clip;/);
    expect(css).not.toMatch(/\.app\s*\{[^}]*overflow:\s*hidden;/);
    expect(css).toContain('html:has(> body > #root > .app)');
    expect(css).toContain('body:has(> #root > .app)');
  });
});
