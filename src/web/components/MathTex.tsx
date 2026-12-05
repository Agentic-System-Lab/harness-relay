import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useT } from '../i18n';

type Render = (tex: string, display: boolean) => string | undefined;

// KaTeX is large, so it is loaded the first time a reply has math: its typesetting, its stylesheet and
// fonts, and copying a formula as its source (KaTeX's copy-tex: `$…$` in the copied text). Loaded once
// for the page; when it cannot be (a page left open across an update), formulas show their source, as
// a Mermaid diagram does, and the page does not reload for them (`loadPart` in chunks.ts).
let render: Render | undefined;
let unloadable = false;
let loading: Promise<Render> | undefined;
export const loadMath = (): Promise<Render> =>
  (loading ??= Promise.all([import('../katexRender'), import('katex/dist/katex.min.css'), import('katex/contrib/copy-tex')]).then(
    ([m]) => (render = m.renderTex),
    (err: unknown) => {
      unloadable = true;
      throw err;
    },
  ));

// One observer for every inline formula on the page, each told when it or the block it is in changes size.
let observer: ResizeObserver | undefined;
const watchers = new Map<Element, Set<() => void>>();

function watch(elements: Element[], check: () => void): () => void {
  observer ??= new ResizeObserver((entries) => {
    const due = new Set<() => void>();
    for (const entry of entries) for (const c of watchers.get(entry.target) ?? []) due.add(c);
    for (const c of due) c();
  });
  for (const el of elements) {
    let set = watchers.get(el);
    if (!set) {
      watchers.set(el, (set = new Set()));
      observer.observe(el);
    }
    set.add(check);
  }
  return () => {
    for (const el of elements) {
      const set = watchers.get(el);
      set?.delete(check);
      if (set?.size === 0) {
        watchers.delete(el);
        observer?.unobserve(el);
      }
    }
  };
}

/**
 * Whether an inline formula has a part wider than the block it is in. KaTeX breaks an inline formula
 * only after a relation or an operator at its top level, so a part wider than the reply (a long fraction,
 * a `\left( … \right)`) would push the chat sideways on a phone: such a formula goes on a line of its own
 * and scrolls in its own box instead, as a displayed one does. Measured again when the block or the
 * formula changes size (a phone turned, the sidebar opened, KaTeX's fonts loaded); a formula that fits
 * is left as it is. In a table, whose cells grow to fit and which scrolls sideways itself, none is.
 */
function useTooWide(ref: RefObject<HTMLSpanElement | null>, html: string | undefined, display: boolean): boolean {
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    const block = el?.parentElement?.closest('p, li, td, th, blockquote, .markdown');
    if (!el || !block || display || html === undefined || typeof ResizeObserver === 'undefined') return;
    const parts = [...el.querySelectorAll('.katex-html > .katex-base')];
    const check = () => {
      const room = block.getBoundingClientRect().width;
      setWide(parts.some((part) => part.getBoundingClientRect().width > room + 0.5));
    };
    check();
    return watch([block, ...parts], check);
  }, [ref, html, display]);
  return wide;
}

/**
 * A formula of a reply (`tex`, LaTeX), typeset by KaTeX: displayed on a line of its own, or inline.
 * Until KaTeX has loaded, or when it cannot typeset the formula (or cannot be loaded), its source is
 * shown, as code.
 */
export function MathTex({ tex, display }: { tex: string; display: boolean }) {
  const t = useT();
  // Drawn again once KaTeX has loaded, or could not be.
  const [, setSettled] = useState(false);
  useEffect(() => {
    if (render || unloadable) return;
    let live = true;
    const settled = () => live && setSettled(true);
    loadMath().then(settled, settled);
    return () => {
      live = false;
    };
  }, []);

  // KaTeX's HTML of an untrusted formula: escaped text, and no link, image, style or script (KATEX_OPTIONS).
  const html = render?.(tex, display);
  const ref = useRef<HTMLSpanElement>(null);
  const wide = useTooWide(ref, html, display);
  if (html !== undefined) {
    const className = display ? 'math math-display' : wide ? 'math math-inline math-wide' : 'math math-inline';
    return <span ref={ref} className={className} dangerouslySetInnerHTML={{ __html: html }} />;
  }
  const failed = render !== undefined || unloadable;
  if (!display) {
    return (
      <code className="math-source" title={failed ? t.message.mathFailed : undefined}>
        {tex}
      </code>
    );
  }
  return (
    <span className="math math-display math-source">
      <code>{tex}</code>
      {failed && <span className="math-note">{t.message.mathFailed}</span>}
    </span>
  );
}
