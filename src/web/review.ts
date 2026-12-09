import type { ReviewHighlight, ReviewKind } from '../shared/types';
import { findQuote, texText } from '../shared/review';

/*
 * The lead agent's review marks the words it quotes in the replies they come from, with the CSS Custom
 * Highlight API (`::highlight(review-<kind>)` in styles.css): ranges over the reply's rendered text, so
 * nothing in the reply's own DOM changes. A browser without that API shows the review card alone.
 */

/** The ranges marked for each kind, across the chat's replies; and `focus`, the words just jumped to. */
const highlights = new Map<ReviewKind | 'focus', Highlight>();

function highlightFor(kind: ReviewKind | 'focus'): Highlight | undefined {
  if (typeof CSS === 'undefined' || !('highlights' in CSS) || typeof Highlight === 'undefined') return undefined;
  let h = highlights.get(kind);
  if (!h) {
    h = new Highlight();
    // The words jumped to show over their kind's colour.
    if (kind === 'focus') h.priority = 1;
    highlights.set(kind, h);
    CSS.highlights.set(`review-${kind}`, h);
  }
  return h;
}

/** The elements that are blocks of a reply's text: words in two of them are apart, with no space between their nodes. */
const BLOCKS = 'p, li, td, th, tr, h1, h2, h3, h4, h5, h6, pre, blockquote, dt, dd, div';

/**
 * The classes of a formula of a reply (MathTex): typeset (`math`), or shown as its source, inline
 * (`math-source`, a `code` of its own) or displayed (both).
 */
export const MATH_CLASSES = ['math', 'math-source'] as const;
const MATH = MATH_CLASSES.map((c) => `.${c}`).join(', ');

/** A formula's TeX, as the reply wrote it: KaTeX keeps it beside the formula (MathML's annotation). */
const texOf = (math: Element): string =>
  texText((math.querySelector('annotation') ?? math.querySelector('code') ?? math).textContent ?? '');

/**
 * The pieces of one piece of rendered reply text, in order: its text nodes, and each formula as one,
 * read as its TeX (the reply's Markdown has that, not the typeset glyphs: `src/shared/review.ts`);
 * their texts; and which of them start a new block.
 */
function textNodes(el: Element): { nodes: (Text | Element)[]; texts: string[]; breaks: boolean[] } {
  const nodes: (Text | Element)[] = [];
  const texts: string[] = [];
  const breaks: boolean[] = [];
  let block: Element | null = null;
  const walker = (el.ownerDocument ?? document).createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const math = n.parentElement?.closest(MATH) ?? null;
    if (math && math === nodes[nodes.length - 1]) continue;
    const node = math ?? (n as Text);
    const own = (math ?? n).parentElement?.closest(BLOCKS) ?? null;
    breaks.push(nodes.length > 0 && own !== block);
    block = own;
    nodes.push(node);
    texts.push(math ? texOf(math) : (n as Text).data);
  }
  return { nodes, texts, breaks };
}

/**
 * What finds quotes in the reply rendered in `root` (its `.markdown` pieces, each on its own: a quote
 * does not run from one into the next): the range of a quote's words in the first piece that has them,
 * a formula it starts or ends in taken whole. Read once, for the text as it is now: a reply that
 * re-renders needs a new one.
 */
export function quoteFinder(root: Element): (quote: string) => Range | undefined {
  const blocks = [...root.querySelectorAll('.markdown')].map(textNodes);
  return (quote) => {
    for (const { nodes, texts, breaks } of blocks) {
      const span = findQuote(texts, quote, breaks);
      if (!span) continue;
      const range = (root.ownerDocument ?? document).createRange();
      const start = nodes[span.start.part]!;
      const end = nodes[span.end.part]!;
      if (start.nodeType === Node.TEXT_NODE) range.setStart(start, span.start.offset);
      else range.setStartBefore(start);
      if (end.nodeType === Node.TEXT_NODE) range.setEnd(end, span.end.offset);
      else range.setEndAfter(end);
      return range;
    }
    return undefined;
  };
}

/** The formula (MathTex's) a node of a reply is in, if any: marked whole on a shared page (`wrapQuote`). */
export const formulaOf = (node: Node): Element | null => node.parentElement?.closest(MATH) ?? null;

/**
 * Mark the words each highlight quotes in the reply rendered in `root` (see quoteFinder). Returns what
 * takes the marks off again.
 */
export function markQuotes(root: HTMLElement, marks: readonly ReviewHighlight[]): () => void {
  const added: { h: Highlight; range: Range }[] = [];
  const find = quoteFinder(root);
  for (const mark of marks) {
    if (!mark.quote) continue;
    const h = highlightFor(mark.kind);
    if (!h) break;
    const range = find(mark.quote);
    if (!range) continue;
    h.add(range);
    added.push({ h, range });
  }
  return () => {
    for (const { h, range } of added) h.delete(range);
  };
}

/** Whether to move at once: for those who asked for less motion (the flash is turned off for them by the stylesheet). */
const still = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

/** Focus goes along to what a jump brings into view, for keyboards and screen readers (the scroll places it). */
function focusQuietly(el: HTMLElement): void {
  if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
  el.focus({ preventScroll: true });
}

/** Flash an element for a moment: restarted on each click, the class is put back on the next frame. */
function flash(el: HTMLElement): void {
  el.classList.remove('flash');
  requestAnimationFrame(() => {
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 1600);
  });
}

/** Bring a message into view (a reply, or a review card) and flash it for a moment. */
export function revealMessage(elementId: string): void {
  const el = document.getElementById(elementId);
  if (!el) return;
  el.scrollIntoView({ behavior: still() ? 'auto' : 'smooth', block: 'center' });
  focusQuietly(el);
  flash(el);
}

/** The nearest ancestor of `el` that scrolls up and down (the chat's message list), else the page. */
function scrollerOf(el: Element): Element {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if ((y === 'auto' || y === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return document.scrollingElement ?? document.documentElement;
}

/**
 * How far to scroll for words at `target` (top and height on screen) to stand in the middle of a view
 * at `view`; words taller than most of the view start near its top instead, so their first line shows.
 */
export function scrollToCenter(target: { top: number; height: number }, view: { top: number; height: number }): number {
  if (target.height > view.height * 0.8) return target.top - view.top - 16;
  return target.top + target.height / 2 - (view.top + view.height / 2);
}

/** The words just jumped to: shown over their kind's colour for a moment. */
let focused: { range: Range; timer: ReturnType<typeof setTimeout> } | undefined;

/**
 * Bring the words a review point quotes into view in the reply they come from, and show them for a
 * moment over their kind's colour. A point without words, or whose words the reply no longer has as
 * written, brings the reply into view instead (revealMessage).
 */
export function revealQuote(messageId: string, quote?: string): void {
  const el = document.getElementById(replyElementId(messageId));
  // A reply focus reading folded opens first, at once: the words may be in what it hides.
  if (el && quote) unfoldReply(el);
  const range = el && quote ? quoteFinder(el)(quote) : undefined;
  if (!el || !range) return revealMessage(replyElementId(messageId));
  const scroller = scrollerOf(el);
  const page = scroller === document.scrollingElement || scroller === document.documentElement;
  const box = page ? { top: 0, height: window.innerHeight } : scroller.getBoundingClientRect();
  const rect = range.getBoundingClientRect();
  scroller.scrollBy({ top: scrollToCenter(rect, box), behavior: still() ? 'auto' : 'smooth' });
  focusQuietly(el);
  const h = highlightFor('focus');
  // Without the Highlight API the words cannot be shown apart: the reply flashes as a whole.
  if (!h) return flash(el);
  if (focused) {
    clearTimeout(focused.timer);
    h.delete(focused.range);
  }
  h.add(range);
  const timer = setTimeout(() => {
    h.delete(range);
    if (focused?.range === range) focused = undefined;
  }, 1600);
  focused = { range, timer };
}

/** The event that opens a reply focus reading folded (`src/web/focus.ts`), at once, before a jump looks for words in it. */
export const UNFOLD_EVENT = 'relay:unfold';

/**
 * Open the reply rendered in `el` if focus reading folded it (its element listens for `UNFOLD_EVENT` and
 * renders open before this returns). Returns whether it was folded.
 */
export function unfoldReply(el: Element): boolean {
  if (!el.classList.contains('focus-folded')) return false;
  el.dispatchEvent(new Event(UNFOLD_EVENT));
  return true;
}

/** The element ids a review links: a reply, and a review card. */
export const replyElementId = (messageId: string) => `msg-${messageId}`;
export const reviewElementId = (messageId: string) => `review-${messageId}`;
/** The element ids of a team design card and a team checks card: focus reading's digest links them. */
export const planElementId = (messageId: string) => `plan-${messageId}`;
export const checksElementId = (messageId: string) => `checks-${messageId}`;
/** A shared page's mark around the words a review's point quotes (the `index`-th of review `reviewId`): what its @name links to. */
export const quoteElementId = (reviewId: string, index: number) => `quote-${reviewId}-${index}`;
