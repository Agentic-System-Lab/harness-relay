import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { transformSync } from 'esbuild';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clampedScrollTarget,
  findScrollContainer,
  findScrollContainers,
  parseScrollEdge,
  prefersReducedMotion,
  scrollDeltaOnAxis,
  scrollInContainer,
} from '../src/web/scroll';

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

  it('moves minimally for nearest and stays still when already visible or covering the view', () => {
    // Already inside [100, 700]
    expect(scrollDeltaOnAxis(150, 250, 100, 700, 'nearest')).toBe(0);
    // Already spanning [100, 700] (strictly and flush at one edge)
    expect(scrollDeltaOnAxis(50, 800, 100, 700, 'nearest')).toBe(0);
    expect(scrollDeltaOnAxis(50, 700, 100, 700, 'nearest')).toBe(0);
    expect(scrollDeltaOnAxis(100, 800, 100, 700, 'nearest')).toBe(0);
    // Above the view
    expect(scrollDeltaOnAxis(40, 120, 100, 700, 'nearest')).toBe(-60);
    // Below the view and fits inside it
    expect(scrollDeltaOnAxis(650, 760, 100, 700, 'nearest')).toBe(60);
    // Below the view and taller than the view: aligns its start edge so its beginning shows
    expect(scrollDeltaOnAxis(500, 1400, 100, 700, 'nearest')).toBe(400);
  });

  it('collapses an inverted view interval (scroll-padding larger than scrollport) to its midpoint', () => {
    // viewStart=500, viewEnd=300 -> midpoint=400
    expect(scrollDeltaOnAxis(450, 470, 500, 300, 'start')).toBe(50);
    expect(scrollDeltaOnAxis(450, 470, 500, 300, 'nearest')).toBe(50);
    expect(scrollDeltaOnAxis(350, 450, 500, 300, 'nearest')).toBe(0);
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

describe('prefersReducedMotion', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns false without window/matchMedia and reflects the media query when present', () => {
    expect(prefersReducedMotion()).toBe(false);
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    expect(prefersReducedMotion()).toBe(true);
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    expect(prefersReducedMotion()).toBe(false);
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

describe('findScrollContainers & scrollInContainer', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('ignores null/undefined targets and explicit container: null without walking ancestors', () => {
    const html = makeEl({ scrollHeight: 2400, clientHeight: 900 });
    const body = makeEl({ parentElement: html, scrollHeight: 2400, clientHeight: 900 });
    const scroller = makeEl({
      parentElement: body,
      scrollHeight: 1500,
      clientHeight: 500,
      rect: { top: 0, bottom: 500 },
      style: { overflowY: 'auto' },
    });
    const item = makeEl({ parentElement: scroller, rect: { top: 900, bottom: 940 } });
    const { winScrollTo, attachRect } = installFakeDom(html, body);
    attachRect(scroller);
    attachRect(item);

    scrollInContainer(null, { block: 'start' });
    scrollInContainer(undefined, { block: 'start' });
    scrollInContainer(item as unknown as Element, { block: 'start', container: null });
    expect(scroller.scrollTo).not.toHaveBeenCalled();
    expect(winScrollTo).not.toHaveBeenCalled();
  });

  it('never crosses .app to scroll the document, even when body/html overflows', () => {
    const html = makeEl({ scrollHeight: 2400, clientHeight: 900, style: { overflowY: 'auto' } });
    const body = makeEl({ parentElement: html, scrollHeight: 2400, clientHeight: 900 });
    const app = makeEl({ parentElement: body, classes: ['app'], scrollHeight: 1600, clientHeight: 900, style: { overflowY: 'hidden' } });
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
    expect(findScrollContainers(divider as unknown as Element, 'y')).toEqual([]);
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

  it('scrolls nested vertical containers (e.g. .task-column-cards inside .task-page) and accounts for inner shift', () => {
    const html = makeEl({ scrollHeight: 2400, clientHeight: 900 });
    const body = makeEl({ parentElement: html, scrollHeight: 2400, clientHeight: 900 });
    const app = makeEl({ parentElement: body, classes: ['app'], style: { overflowY: 'clip' } });
    const taskPage = makeEl({
      parentElement: app,
      scrollTop: 0,
      scrollHeight: 2000,
      clientHeight: 800,
      rect: { top: 0, bottom: 800, left: 0, right: 1000 },
      style: { overflowY: 'auto', scrollPaddingTop: '24px' },
    });
    const columns = makeEl({
      parentElement: taskPage,
      scrollLeft: 0,
      scrollHeight: 350,
      clientHeight: 350,
      scrollWidth: 1600,
      clientWidth: 900,
      rect: { top: 1050, bottom: 1400, left: 50, right: 950 },
      style: { overflowX: 'auto', overflowY: 'auto' },
    });
    const columnCards = makeEl({
      parentElement: columns,
      scrollTop: 0,
      scrollHeight: 700,
      clientHeight: 300,
      rect: { top: 1100, bottom: 1400, left: 1000, right: 1240 },
      style: { overflowY: 'auto' },
    });
    const card = makeEl({
      parentElement: columnCards,
      rect: { top: 1500, bottom: 1600, left: 1010, right: 1230 },
      style: { scrollMarginTop: '16px', scrollMarginBottom: '16px', scrollMarginRight: '16px' },
    });
    const { winScrollTo, attachRect } = installFakeDom(html, body);
    attachRect(app);
    attachRect(taskPage);
    attachRect(columns);
    attachRect(columnCards);
    attachRect(card);

    expect(findScrollContainers(card as unknown as Element, 'y')).toEqual([columnCards, taskPage]);
    scrollInContainer(card as unknown as Element, { block: 'center', inline: 'nearest', behavior: 'smooth' });
    // Inner .task-column-cards: view [1100, 1400] center 1250; card [1484, 1616] center 1550 -> delta +300 -> scrollTop 300
    expect(columnCards.scrollTo).toHaveBeenCalledWith({ top: 300, behavior: 'smooth' });
    // Outer .task-page: view [24, 800] center 412; post-inner-scroll card center 1550 - 300 = 1250 -> delta +838 -> scrollTop 838
    expect(taskPage.scrollTo).toHaveBeenCalledWith({ top: 838, behavior: 'smooth' });
    // Horizontal .task-columns: view [50, 950]; card right + margin = 1246 -> delta +296 -> scrollLeft 296
    expect(columns.scrollTo).toHaveBeenCalledWith({ left: 296, behavior: 'smooth' });
    expect(winScrollTo).not.toHaveBeenCalled();
  });

  it('merges vertical and horizontal scroll on a shared container into one scrollTo call and respects borders', () => {
    const html = makeEl({ scrollHeight: 900, clientHeight: 900 });
    const body = makeEl({ parentElement: html, scrollHeight: 900, clientHeight: 900 });
    const app = makeEl({ parentElement: body, classes: ['app'], style: { overflowY: 'clip' } });
    const box = makeEl({
      parentElement: app,
      scrollTop: 50,
      scrollLeft: 20,
      scrollHeight: 1200,
      clientHeight: 400,
      scrollWidth: 1200,
      clientWidth: 400,
      clientTop: 2,
      clientLeft: 3,
      rect: { top: 100, bottom: 504, left: 100, right: 506 },
      style: { overflowX: 'auto', overflowY: 'auto' },
    });
    const item = makeEl({ parentElement: box, rect: { top: 600, bottom: 640, left: 600, right: 650 } });
    const { attachRect } = installFakeDom(html, body);
    attachRect(app);
    attachRect(box);
    attachRect(item);

    scrollInContainer(item as unknown as Element, { block: 'start', inline: 'start', behavior: 'smooth' });
    // viewTop = 100 + 2 = 102 -> deltaY = 498 -> 548; viewLeft = 100 + 3 = 103 -> deltaX = 497 -> 517
    expect(box.scrollTo).toHaveBeenCalledTimes(1);
    expect(box.scrollTo).toHaveBeenCalledWith({ top: 548, left: 517, behavior: 'smooth' });
  });

  it('scrolls only an explicit container option and skips sub-0.5px no-op deltas', () => {
    const html = makeEl({ scrollHeight: 900, clientHeight: 900 });
    const body = makeEl({ parentElement: html, scrollHeight: 900, clientHeight: 900 });
    const app = makeEl({ parentElement: body, classes: ['app'], style: { overflowY: 'clip' } });
    const outer = makeEl({
      parentElement: app,
      scrollTop: 0,
      scrollHeight: 2000,
      clientHeight: 800,
      rect: { top: 0, bottom: 800 },
      style: { overflowY: 'auto' },
    });
    const menu = makeEl({
      parentElement: outer,
      scrollTop: 100,
      scrollHeight: 500,
      clientHeight: 200,
      rect: { top: 300, bottom: 500 },
      style: { overflowY: 'auto' },
    });
    const item = makeEl({ parentElement: menu, rect: { top: 300.3, bottom: 330 } });
    const { attachRect } = installFakeDom(html, body);
    attachRect(app);
    attachRect(outer);
    attachRect(menu);
    attachRect(item);

    // 0.3px delta is within 0.5px tolerance -> no-op
    scrollInContainer(item as unknown as Element, { block: 'start', container: menu as unknown as Element });
    expect(menu.scrollTo).not.toHaveBeenCalled();
    expect(outer.scrollTo).not.toHaveBeenCalled();

    item.rect.top = 560;
    item.rect.bottom = 590;
    scrollInContainer(item as unknown as Element, { block: 'nearest', container: menu as unknown as Element });
    expect(menu.scrollTo).toHaveBeenCalledWith({ top: 190, behavior: 'auto' });
    expect(outer.scrollTo).not.toHaveBeenCalled();
  });

  it('recognizes a container whose scrollTop > 0 even after content shrinks to fit', () => {
    const html = makeEl({ scrollHeight: 900, clientHeight: 900 });
    const body = makeEl({ parentElement: html, scrollHeight: 900, clientHeight: 900 });
    const app = makeEl({ parentElement: body, classes: ['app'], style: { overflowY: 'clip' } });
    const pane = makeEl({
      parentElement: app,
      scrollTop: 40,
      scrollHeight: 600,
      clientHeight: 600,
      rect: { top: 0, bottom: 600 },
      style: { overflowY: 'auto' },
    });
    const el = makeEl({ parentElement: pane, rect: { top: -20, bottom: 10 } });
    const { attachRect } = installFakeDom(html, body);
    attachRect(app);
    attachRect(pane);
    attachRect(el);

    expect(findScrollContainer(el as unknown as Element, 'y')).toBe(pane);
    scrollInContainer(el as unknown as Element, { block: 'start' });
    expect(pane.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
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

  it('falls back to document scrolling outside .app and prefers clientHeight over innerHeight for classic scrollbars', () => {
    // Classic horizontal scrollbar reduces documentElement.clientHeight below window.innerHeight (885 vs 900)
    const html = makeEl({ scrollHeight: 2400, clientHeight: 885 });
    const body = makeEl({ parentElement: html, scrollHeight: 2400, clientHeight: 885 });
    const shareRoot = makeEl({ parentElement: body, classes: ['share-page'] });
    const msg = makeEl({ parentElement: shareRoot, rect: { top: 2000, bottom: 2100 } });
    const { winScrollTo, attachRect } = installFakeDom(html, body, { innerHeight: 900, scrollY: 100 });
    attachRect(shareRoot);
    attachRect(msg);

    expect(findScrollContainer(msg as unknown as Element, 'y')).toBe(html);
    scrollInContainer(msg as unknown as Element, { block: 'start' });
    // maxScroll = 2400 - 885 = 1515 (not 2400 - 900 = 1500)
    expect(winScrollTo).toHaveBeenCalledWith({ top: 1515, behavior: 'auto' });
  });
});

describe('app scroll containment invariants', () => {
  it('never calls raw Element.scrollIntoView() in src/web/', () => {
    const offenders: string[] = [];
    for (const file of walkFiles(WEB_DIR)) {
      if (!file.endsWith('.ts') && !file.endsWith('.tsx')) continue;
      const source = readFileSync(file, 'utf8');
      const { code } = transformSync(source, {
        loader: file.endsWith('.tsx') ? 'tsx' : 'ts',
        legalComments: 'none',
        jsx: 'preserve',
      });
      if (/(?:\.\s*|\?\.\s*|\[['"`])scrollIntoView\b/.test(code)) offenders.push(relative(WEB_DIR, file));
    }
    expect(offenders).toEqual([]);
  });

  it('clips the app shell, root document and inner flex-column shells rather than making them scroll containers', () => {
    const styles = readFileSync(join(WEB_DIR, 'styles.css'), 'utf8');
    const dialogs = readFileSync(join(WEB_DIR, 'dialogs.css'), 'utf8');
    const meetings = readFileSync(join(WEB_DIR, 'meetings.css'), 'utf8');
    expect(styles).toMatch(/\.app\s*\{[^}]*overflow:\s*clip;/);
    expect(styles).not.toMatch(/\.app\s*\{[^}]*overflow:\s*hidden;/);
    expect(styles).toContain('html:has(> body > #root > .app)');
    expect(styles).toContain('body:has(> #root > .app)');
    expect(styles).toMatch(/\.side-follow-up-panel\s*\{[^}]*overflow:\s*clip;/);
    expect(styles).toMatch(/\.first-task\s*\{[^}]*overflow:\s*clip;/);
    expect(styles).toMatch(/\.tour-card\s*\{[^}]*overflow:\s*clip;/);
    expect(meetings).toMatch(/\.meeting-panel\s*\{[^}]*overflow:\s*clip;/);
    expect(dialogs).toMatch(/\.modal-scrim\s*>\s*\.modal\.relay-dialog\s*\{[^}]*overflow:\s*clip;/);
    expect(dialogs).toMatch(/\.search-dialog\s+\.relay-dialog-body\s*\{[^}]*overflow:\s*clip;/);
    expect(dialogs).toMatch(/\.app-preview-edit\s*\{[^}]*overflow:\s*clip;/);
  });
});
