/**
 * Scoped scrolling inside a pane's own scroll container(s).
 *
 * Raw `Element.scrollIntoView()` walks every ancestor scroll container up to the viewport — including
 * `overflow: hidden` shells like `.app` and `document.scrollingElement`. When a target cannot reach its
 * requested alignment inside its own pane (e.g. "Read from there" when the divider is near the bottom of
 * `.messages`), `scrollIntoView()` keeps scrolling outer containers and pushes the sidebar, header and
 * composer off-screen.
 *
 * Everything in `src/web/` scrolls through `scrollInContainer()` instead, which only scrolls real
 * `overflow: auto | scroll | overlay` containers and never crosses `.app` or a `position: fixed` layer
 * to the page.
 */

export type ScrollAlign = 'start' | 'center' | 'end' | 'nearest';

export interface ScrollInContainerOptions {
  /** Vertical alignment inside the target's vertical scroll container(s) (default `'nearest'`). */
  block?: ScrollAlign;
  /** Horizontal alignment inside the target's horizontal scroll container(s) (omitted: do not scroll sideways). */
  inline?: ScrollAlign;
  /** Scroll motion (default `'auto'`). */
  behavior?: ScrollBehavior;
  /**
   * Explicit scroll container. When omitted (`undefined`), all scrollable ancestors within `.app` (or up to
   * the page outside `.app`) are scrolled from innermost to outermost. Pass `null` (e.g. an unmounted React
   * ref) to skip scrolling rather than walking ancestors.
   */
  container?: Element | null;
}

/** Whether the user asked for reduced motion. */
export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Parse a computed `scroll-margin-*` or `scroll-padding-*` length into pixels.
 * Computed `scroll-margin-*` resolves lengths (including `vh`/`rem`) to `px`; `scroll-padding-*` may be
 * `'auto'` or a percentage of the container's size on that axis.
 */
export function parseScrollEdge(value: string, containerSize = 0, allowNegative = true): number {
  if (!value || value === 'auto' || value === 'none') return 0;
  let px: number;
  if (value.endsWith('%')) {
    const pct = Number.parseFloat(value);
    px = Number.isFinite(pct) ? (pct / 100) * containerSize : 0;
  } else {
    const parsed = Number.parseFloat(value);
    px = Number.isFinite(parsed) ? parsed : 0;
  }
  return allowNegative ? px : Math.max(0, px);
}

/**
 * How far a scroll container must move along one axis to align `[targetStart, targetEnd]` (already
 * expanded by `scroll-margin`) inside `[viewStart, viewEnd]` (already inset by `scroll-padding`).
 */
export function scrollDeltaOnAxis(targetStart: number, targetEnd: number, viewStart: number, viewEnd: number, align: ScrollAlign): number {
  // Collapse an inverted interval (e.g. scroll-padding larger than the scrollport) to its midpoint.
  const vStart = viewStart <= viewEnd ? viewStart : (viewStart + viewEnd) / 2;
  const vEnd = viewStart <= viewEnd ? viewEnd : vStart;
  if (align === 'start') return targetStart - vStart;
  if (align === 'end') return targetEnd - vEnd;
  if (align === 'center') return (targetStart + targetEnd) / 2 - (vStart + vEnd) / 2;
  // 'nearest': do not move if the target already fits inside the view or already covers the whole view.
  if ((targetStart >= vStart && targetEnd <= vEnd) || (targetStart <= vStart && targetEnd >= vEnd)) return 0;
  if (targetStart < vStart) return targetStart - vStart;
  const viewSize = vEnd - vStart;
  const targetSize = targetEnd - targetStart;
  // An element taller/wider than the view aligns its start edge so its beginning stays visible.
  if (targetSize > viewSize) return targetStart - vStart;
  return targetEnd - vEnd;
}

/** Clamp a container's next scroll offset to `[0, maxScroll]`. */
export function clampedScrollTarget(current: number, delta: number, maxScroll: number): number {
  const limit = Math.max(0, maxScroll);
  return Math.max(0, Math.min(limit, current + delta));
}

function isScrollableOverflow(overflow: string): boolean {
  return overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay';
}

function isDocumentScroller(el: Element): boolean {
  return el === document.scrollingElement || el === document.documentElement || el === document.body;
}

function docViewSize(doc: Element, axis: 'x' | 'y'): number {
  if (axis === 'y') return doc.clientHeight || window.innerHeight;
  return doc.clientWidth || window.innerWidth;
}

/**
 * All ancestors of `el` that can scroll along `axis` (`'y'` or `'x'`), ordered innermost to outermost.
 * Never returns an `overflow: hidden` / `overflow: clip` element, and never walks past `.app` or a
 * `position: fixed` layer to the document root (so app-shell views cannot scroll the outer page).
 * Outside `.app` (for instance on a standalone or shared page), includes the document scroller last.
 */
export function findScrollContainers(el: Element, axis: 'x' | 'y' = 'y'): Element[] {
  const found: Element[] = [];
  let confined = false;
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const style = getComputedStyle(p);
    const overflow = axis === 'y' ? style.overflowY : style.overflowX;
    const canScroll = axis === 'y' ? p.scrollHeight > p.clientHeight || p.scrollTop > 0 : p.scrollWidth > p.clientWidth || p.scrollLeft > 0;
    if (isScrollableOverflow(overflow) && canScroll) found.push(p);
    if (p.classList.contains('app') || style.position === 'fixed') {
      confined = true;
      break;
    }
  }
  if (!confined) {
    const doc = document.scrollingElement ?? document.documentElement;
    if (doc) {
      const viewSize = docViewSize(doc, axis);
      const canScrollDoc =
        axis === 'y' ? doc.scrollHeight > viewSize || window.scrollY > 0 : doc.scrollWidth > viewSize || window.scrollX > 0;
      if (canScrollDoc) found.push(doc);
    }
  }
  return found;
}

/** The nearest ancestor of `el` that scrolls along `axis` (`'y'` or `'x'`), or `null` if none inside `.app`. */
export function findScrollContainer(el: Element, axis: 'x' | 'y' = 'y'): Element | null {
  return findScrollContainers(el, axis)[0] ?? null;
}

function computeNextOffset(
  targetStart: number,
  targetEnd: number,
  container: Element,
  axis: 'x' | 'y',
  align: ScrollAlign,
): { current: number; next: number } {
  const containerStyle = getComputedStyle(container);
  const doc = isDocumentScroller(container);
  const containerRect = doc ? null : container.getBoundingClientRect();

  if (axis === 'y') {
    const viewHeight = doc ? docViewSize(container, 'y') : container.clientHeight;
    const baseTop = containerRect ? containerRect.top + container.clientTop : 0;
    const viewTop = baseTop + parseScrollEdge(containerStyle.scrollPaddingTop, viewHeight, false);
    const viewBottom = baseTop + viewHeight - parseScrollEdge(containerStyle.scrollPaddingBottom, viewHeight, false);
    const current = doc ? window.scrollY : container.scrollTop;
    const maxScroll = container.scrollHeight - viewHeight;
    const delta = scrollDeltaOnAxis(targetStart, targetEnd, viewTop, viewBottom, align);
    return { current, next: clampedScrollTarget(current, delta, maxScroll) };
  }

  const viewWidth = doc ? docViewSize(container, 'x') : container.clientWidth;
  const baseLeft = containerRect ? containerRect.left + container.clientLeft : 0;
  const viewLeft = baseLeft + parseScrollEdge(containerStyle.scrollPaddingLeft, viewWidth, false);
  const viewRight = baseLeft + viewWidth - parseScrollEdge(containerStyle.scrollPaddingRight, viewWidth, false);
  const current = doc ? window.scrollX : container.scrollLeft;
  const maxScroll = container.scrollWidth - viewWidth;
  const delta = scrollDeltaOnAxis(targetStart, targetEnd, viewLeft, viewRight, align);
  return { current, next: clampedScrollTarget(current, delta, maxScroll) };
}

function applyScroll(container: Element, opts: { top?: number; left?: number; behavior: ScrollBehavior }): void {
  if (isDocumentScroller(container)) window.scrollTo(opts);
  else container.scrollTo(opts);
}

/**
 * Scroll `target` into view inside its own scroll container(s) only, leaving `.app` and `window`
 * untouched. Safe to pass `null` / `undefined` when an element is not mounted.
 */
export function scrollInContainer(target: Element | null | undefined, options: ScrollInContainerOptions = {}): void {
  if (!target) return;
  const block = options.block ?? 'nearest';
  const inline = options.inline;
  const behavior = options.behavior ?? 'auto';

  const yContainers = options.container !== undefined ? (options.container ? [options.container] : []) : findScrollContainers(target, 'y');
  const xContainers = inline
    ? options.container !== undefined
      ? options.container
        ? [options.container]
        : []
      : findScrollContainers(target, 'x')
    : [];

  if (yContainers.length === 0 && xContainers.length === 0) return;

  const targetRect = target.getBoundingClientRect();
  const targetStyle = getComputedStyle(target);
  const moves = new Map<Element, { top?: number; left?: number }>();

  // Walk innermost → outermost, subtracting each inner container's applied scroll shift from the target's
  // coordinates so outer containers align the post-scroll visual position (even with smooth scrolling).
  let shiftY = 0;
  const baseTop = targetRect.top - parseScrollEdge(targetStyle.scrollMarginTop);
  const baseBottom = targetRect.bottom + parseScrollEdge(targetStyle.scrollMarginBottom);
  for (const container of yContainers) {
    const { current, next } = computeNextOffset(baseTop - shiftY, baseBottom - shiftY, container, 'y', block);
    if (Math.abs(next - current) > 0.5) {
      const existing = moves.get(container) ?? {};
      existing.top = next;
      moves.set(container, existing);
      shiftY += next - current;
    }
  }

  if (inline) {
    let shiftX = 0;
    const baseLeft = targetRect.left - parseScrollEdge(targetStyle.scrollMarginLeft);
    const baseRight = targetRect.right + parseScrollEdge(targetStyle.scrollMarginRight);
    for (const container of xContainers) {
      const { current, next } = computeNextOffset(baseLeft - shiftX, baseRight - shiftX, container, 'x', inline);
      if (Math.abs(next - current) > 0.5) {
        const existing = moves.get(container) ?? {};
        existing.left = next;
        moves.set(container, existing);
        shiftX += next - current;
      }
    }
  }

  for (const [container, move] of moves) {
    applyScroll(container, { ...move, behavior });
  }
}
