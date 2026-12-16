/**
 * Scoped scrolling inside a pane's own scroll container.
 *
 * Raw `Element.scrollIntoView()` walks every ancestor scroll container up to the viewport — including
 * `overflow: hidden` shells like `.app` and `document.scrollingElement`. When a target cannot reach its
 * requested alignment inside its own pane (e.g. "Read from there" when the divider is near the bottom of
 * `.messages`), `scrollIntoView()` keeps scrolling outer containers and pushes the sidebar, header and
 * composer off-screen.
 *
 * Everything in `src/web/` scrolls through `scrollInContainer()` instead, which only scrolls real
 * `overflow: auto | scroll` containers and never crosses `.app` or a `position: fixed` layer to the page.
 */

export type ScrollAlign = 'start' | 'center' | 'end' | 'nearest';

export interface ScrollInContainerOptions {
  /** Vertical alignment inside the target's vertical scroll container (default `'nearest'`). */
  block?: ScrollAlign;
  /** Horizontal alignment inside the target's horizontal scroll container (omitted: do not scroll sideways). */
  inline?: ScrollAlign;
  /** Scroll motion (default `'auto'`). */
  behavior?: ScrollBehavior;
  /** Explicit scroll container; when omitted, the nearest scrollable ancestor within `.app` (or the page outside `.app`). */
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
  if (align === 'start') return targetStart - viewStart;
  if (align === 'end') return targetEnd - viewEnd;
  if (align === 'center') return (targetStart + targetEnd) / 2 - (viewStart + viewEnd) / 2;
  // 'nearest': do not move if the target already fits inside the view or already spans the whole view.
  if ((targetStart >= viewStart && targetEnd <= viewEnd) || (targetStart < viewStart && targetEnd > viewEnd)) return 0;
  if (targetStart < viewStart) return targetStart - viewStart;
  const viewSize = viewEnd - viewStart;
  const targetSize = targetEnd - targetStart;
  // An element taller/wider than the view aligns its start edge so its beginning stays visible.
  if (targetSize > viewSize) return targetStart - viewStart;
  return targetEnd - viewEnd;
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

/**
 * The nearest ancestor of `el` that scrolls along `axis` (`'y'` or `'x'`).
 * Never returns an `overflow: hidden` / `overflow: clip` element, and never walks past `.app` or a
 * `position: fixed` layer to the document root (so app-shell views cannot scroll the outer page).
 * Outside `.app` (for instance on a standalone or shared page), falls back to the document scroller.
 */
export function findScrollContainer(el: Element, axis: 'x' | 'y' = 'y'): Element | null {
  let confined = false;
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const style = getComputedStyle(p);
    const overflow = axis === 'y' ? style.overflowY : style.overflowX;
    const canScroll = axis === 'y' ? p.scrollHeight > p.clientHeight || p.scrollTop > 0 : p.scrollWidth > p.clientWidth || p.scrollLeft > 0;
    if (isScrollableOverflow(overflow) && canScroll) return p;
    if (p.classList.contains('app') || style.position === 'fixed') {
      confined = true;
      break;
    }
  }
  if (confined) return null;
  const doc = document.scrollingElement ?? document.documentElement;
  if (!doc) return null;
  const canScrollDoc =
    axis === 'y' ? doc.scrollHeight > window.innerHeight || window.scrollY > 0 : doc.scrollWidth > window.innerWidth || window.scrollX > 0;
  return canScrollDoc ? doc : null;
}

function computeNextOffset(target: Element, container: Element, axis: 'x' | 'y', align: ScrollAlign): { current: number; next: number } {
  const targetRect = target.getBoundingClientRect();
  const targetStyle = getComputedStyle(target);
  const containerStyle = getComputedStyle(container);
  const doc = isDocumentScroller(container);
  const containerRect = doc ? null : container.getBoundingClientRect();

  if (axis === 'y') {
    const viewHeight = doc ? window.innerHeight : container.clientHeight;
    const baseTop = containerRect ? containerRect.top + container.clientTop : 0;
    const viewTop = baseTop + parseScrollEdge(containerStyle.scrollPaddingTop, viewHeight, false);
    const viewBottom = baseTop + viewHeight - parseScrollEdge(containerStyle.scrollPaddingBottom, viewHeight, false);
    const targetTop = targetRect.top - parseScrollEdge(targetStyle.scrollMarginTop);
    const targetBottom = targetRect.bottom + parseScrollEdge(targetStyle.scrollMarginBottom);
    const current = doc ? window.scrollY : container.scrollTop;
    const maxScroll = container.scrollHeight - viewHeight;
    const delta = scrollDeltaOnAxis(targetTop, targetBottom, viewTop, viewBottom, align);
    return { current, next: clampedScrollTarget(current, delta, maxScroll) };
  }

  const viewWidth = doc ? window.innerWidth : container.clientWidth;
  const baseLeft = containerRect ? containerRect.left + container.clientLeft : 0;
  const viewLeft = baseLeft + parseScrollEdge(containerStyle.scrollPaddingLeft, viewWidth, false);
  const viewRight = baseLeft + viewWidth - parseScrollEdge(containerStyle.scrollPaddingRight, viewWidth, false);
  const targetLeft = targetRect.left - parseScrollEdge(targetStyle.scrollMarginLeft);
  const targetRight = targetRect.right + parseScrollEdge(targetStyle.scrollMarginRight);
  const current = doc ? window.scrollX : container.scrollLeft;
  const maxScroll = container.scrollWidth - viewWidth;
  const delta = scrollDeltaOnAxis(targetLeft, targetRight, viewLeft, viewRight, align);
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

  const yContainer = options.container !== undefined ? options.container : findScrollContainer(target, 'y');
  const xContainer = inline ? (options.container !== undefined ? options.container : findScrollContainer(target, 'x')) : null;

  const yMove = yContainer ? computeNextOffset(target, yContainer, 'y', block) : undefined;
  const xMove = xContainer && inline ? computeNextOffset(target, xContainer, 'x', inline) : undefined;
  const moveY = yMove !== undefined && Math.abs(yMove.next - yMove.current) > 0.5;
  const moveX = xMove !== undefined && Math.abs(xMove.next - xMove.current) > 0.5;

  if (yContainer && xContainer && yContainer === xContainer) {
    if (moveY || moveX) {
      applyScroll(yContainer, {
        ...(moveY ? { top: yMove.next } : {}),
        ...(moveX ? { left: xMove.next } : {}),
        behavior,
      });
    }
    return;
  }

  if (yContainer && moveY) applyScroll(yContainer, { top: yMove.next, behavior });
  if (xContainer && moveX) applyScroll(xContainer, { left: xMove.next, behavior });
}
