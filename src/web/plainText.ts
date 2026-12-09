// A message's Markdown as plain words, and text cut to a length as a reader counts it: what a shared page's
// description and the chat's focus reading (its digest's lines) show of a reply.

/** The characters of `text` as a reader counts them (graphemes: an emoji with its modifiers is one), or its code points where the browser cannot tell. */
export function graphemes(text: string): string[] {
  return typeof Intl.Segmenter === 'function'
    ? Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), (s) => s.segment)
    : Array.from(text);
}

/** `text` cut to `max` characters as a reader counts them (never half of one), ending in … when cut. */
export function clip(text: string, max: number): string {
  const chars = graphemes(text);
  return chars.length <= max
    ? text
    : `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`;
}

/** Where Chinese and Japanese run on: their characters, punctuation and full-width forms. */
const CJK = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u;
const CJK_MARK = /[\u3000-\u303f\uff01-\uff60]/u;

/** Two lines joined: with a space, but where Chinese runs on (two of its characters, or by one of its marks). */
function joinLines(a: string, b: string): string {
  const last = a.slice(-1);
  const first = b.charAt(0);
  const runsOn = CJK_MARK.test(last) || CJK_MARK.test(first) || (CJK.test(last) && CJK.test(first));
  return runsOn ? a + b : `${a} ${b}`;
}

/** How much of a message is read for its first words: far more than a description keeps, whatever its size. */
const PLAIN_READ = 4000;

/**
 * A message's Markdown as words on one line, for a description: no fences, headings, quotes or list marks; links and
 * images as their words; code spans as written, without their marks; emphasis without its marks (`__` and
 * `_` only around words, as Markdown reads them). Lines join with a space, but where Chinese runs on.
 */
export function plainLine(markdown: string): string {
  const spans: string[] = [];
  const text = markdown
    .slice(0, PLAIN_READ)
    .replace(/\0/g, '')
    .replace(/^ {0,3}(?:`{3,}|~{3,}).*$/gm, '')
    .replace(/^ {0,3}(?:#{1,6}[ \t]+|>[ \t]?)+/gm, '')
    .replace(/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/gm, '')
    // Code spans first, kept out of what follows as they are.
    // A span closes at the next run of as many backticks, and may hold shorter runs.
    .replace(/(?<!`)(`+)(?!`)([^\n]+?)(?<!`)\1(?!`)/g, (_, _marks, code: string) => `\0${spans.push(code.trim()) - 1}\0`)
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, '$1')
    .replace(/(?<![\p{L}\p{N}_])__(?=\S)([^\n]*?\S)__(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/(?<![\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])/g, '$1')
    .replace(/(?<![\p{L}\p{N}_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/`+/g, '')
    .replace(/\0(\d+)\0/g, (_, n: string) => spans[Number(n)]!);
  return text
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .reduce((all, line) => (all ? joinLines(all, line) : line), '');
}
