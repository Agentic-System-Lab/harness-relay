import katex, { type KatexOptions } from 'katex';

/**
 * How a formula is typeset. Agent output is untrusted: without `trust`, KaTeX makes no link, image,
 * class, id or style from a formula (`\href`, `\includegraphics`, `\htmlClass`… show as errors), so its
 * HTML loads nothing and runs nothing; `maxSize` and `maxExpand` keep a formula from drawing a huge
 * box over the page or expanding a macro forever. Both HTML (shown) and MathML (read aloud, and shown
 * on a shared page) are made.
 */
export const KATEX_OPTIONS: KatexOptions = {
  output: 'htmlAndMathml',
  throwOnError: true,
  trust: false,
  strict: 'ignore',
  maxSize: 10,
  maxExpand: 1000,
};

/** The formulas typeset last, by display mode and source: a reply drawn again typesets nothing again. */
const cache = new Map<string, string | null>();
const CACHE_MAX = 500;

/**
 * A formula (`tex`, LaTeX) as KaTeX's HTML, displayed on a line of its own or inline; undefined when
 * it cannot be typeset (a mistake, or a formula still streaming in).
 */
export function renderTex(tex: string, display: boolean): string | undefined {
  const key = `${display ? 'D' : 'I'}${tex}`;
  let html = cache.get(key);
  if (html === undefined) {
    try {
      html = katex.renderToString(tex, { ...KATEX_OPTIONS, displayMode: display });
    } catch {
      html = null;
    }
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
    cache.set(key, html);
  }
  return html ?? undefined;
}
