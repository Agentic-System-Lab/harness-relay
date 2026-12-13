import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import { describe, expect, it } from 'vitest';
import { mathFromMarkdown, mathSyntax } from '../src/shared/math';
import { straysIn, takeBlocks } from '../src/shared/task';
import { stuck } from './timeouts';

/*
 * The server's reading of task tags (`src/shared/task.ts`) against the chat's own (`Markdown.tsx`), on replies made at
 * random from a fixed seed: lists, quotes and footnotes, fences at every indent (tabs too), indented code, HTML,
 * comments, code spans, math, links, images, URLs, tables and `$`. Its two promises, both ways:
 *
 * - No project block goes unsaid: each opening task tag left in a reply's text that the chat shows other than as code
 *   (as text, raw HTML, math or an image's text) is a stray, reported where it is.
 * - No example is applied: each block taken is one the chat shows as text where it was (put back alone in the text
 *   without the blocks, its opening tags are text or raw HTML), never in code, math, an image or a definition.
 *
 * And no block is refused where it is plainly one: after lists as agents write them (nested, with fences in their items,
 * in a quote too), each block on lines of its own after a blank line at the top level that the chat shows as text is
 * taken. A reply that breaks any is shrunk to the shortest that still does, and that is what fails.
 */

/** Replies of many lines, nested as agents nest them; and short ones of the lines most often misread. */
const REPLIES = 3000;
const SHORT = 6000;
/** Replies of lists as agents write them, with blocks after them. */
const LISTED = 1500;
const SEED = 20261213;

/** A seeded random number generator (mulberry32): the same replies on every run and system. */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tags as agents write them, each with its own number, so that it can be told apart from the others. */
const TAGS = [
  (n: number) => `<task-message to="x${n}">hi</task-message>`,
  (n: number) => `<task-card id="c_${n}" status="doing">c</task-card>`,
  (n: number) => `<task-purpose>p${n}</task-purpose>`,
  (n: number) => `<task-message to="x${n}">`,
  (n: number) => `<task-card id="c_${n}"/>`,
  (n: number) => `<task-card status="todo">c${n}</task-card>`,
  (n: number) => `<task-message to="x${n}" "`,
  (n: number) => `<task-share>s${n}</task-share>`,
  (n: number) => `<task-card status="todo">a \`b${n}</task-card>`,
  (n: number) => `<task-message to="x${n}">$y</task-message>`,
];
/** How a tag sits in its line: as it is, or in a code span, a link, an image, math, emphasis, HTML or a comment. */
const WRAPS: Array<(t: string) => string> = [
  (t) => t,
  (t) => t,
  (t) => t,
  (t) => '`' + t + '`',
  (t) => '`` ' + t + ' ``',
  (t) => `[${t}](u)`,
  (t) => `![${t}](u)`,
  (t) => `$${t}$`,
  (t) => `\\(${t}\\)`,
  (t) => `**${t}**`,
  (t) => `<b>${t}</b>`,
  (t) => `<!-- ${t} -->`,
  (t) => `~~${t}~~`,
];
const WORDS = [
  '$$',
  '\\[',
  '\\]',
  '\\(',
  '\\)',
  '$x$',
  '$5',
  '1$',
  '<!-- c -->',
  '![a](b)',
  '[a](b)',
  '[a](b',
  "[a](b '",
  '[a](b (',
  '<https://x>',
  '\\`',
  'word',
  'run',
  '`',
  '``',
  '`x`',
  '$',
  '*',
  '_',
  '|',
  '<!--',
  '-->',
  '<b>',
  '<kbd>',
  '\\',
  '[',
  ']',
  '(',
  ')',
  '#',
  ':',
  'http://a.b',
  'www.a.b',
  '~',
  '&lt;',
];
/** Lines of their own: HTML blocks and their closers, math, headings, thematic breaks, tables, footnotes, definitions. */
const LINES = [
  '<!--',
  '-->',
  '<div>',
  '</div>',
  '<?',
  '?>',
  '<pre>',
  '</pre>',
  '$$',
  '\\[',
  '\\]',
  '# h',
  '---',
  '===',
  '***',
  '| a | b |',
  '| - | - |',
  '<!-- x -->',
  '<kbd>k</kbd> x',
  '[^1]: note',
  '[a]: http://x "t"',
];
const MARKERS = ['- ', '* ', '1. ', '10. ', '-   ', '1)  ', '[^1]: ', '> '];
const FENCES = ['```', '````', '~~~', '```sh', '```math'];

/** A reply: lines placed against the content column of the list item last opened, as agents' replies nest them. */
function reply(rnd: () => number): string {
  const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!;
  // An indent, now and then a tab in place of its first four columns.
  const sp = (n: number) => (rnd() < 0.05 && n >= 4 ? '\t' + ' '.repeat(n - 4) : ' '.repeat(n));
  let tags = 0;
  const tag = () => pick(TAGS)(++tags);
  const text = () => {
    let s = pick(['Then', 'See', 'a', 'Note:', 'x']);
    for (let i = Math.floor(rnd() * 4); i > 0; i--) s += ' ' + pick(WORDS);
    if (rnd() < 0.5) s += ' ' + pick(WRAPS)(tag());
    for (let i = Math.floor(rnd() * 3); i > 0; i--) s += ' ' + pick(WORDS);
    return s;
  };
  const out: string[] = [];
  let col = 0;
  const quote = rnd() < 0.2 ? pick(['> ', '>', '> > ']) : '';
  for (let i = 3 + Math.floor(rnd() * 10); i > 0; i--) {
    const r = rnd();
    const ind = Math.max(0, col + pick([0, 0, 0, 1, 2, 3, 4, 5, -1, -2]));
    if (r < 0.15) {
      const marker = pick(MARKERS);
      const at = Math.max(0, pick([0, 0, col, col + 2]));
      out.push(sp(at) + marker + text());
      col = at + marker.length;
    } else if (r < 0.3) {
      const fence = pick(FENCES);
      out.push(sp(ind) + fence);
      for (let j = 1 + Math.floor(rnd() * 3); j > 0; j--)
        out.push(sp(Math.max(0, ind + pick([0, 0, 1, -1, -2]))) + (rnd() < 0.5 ? tag() : text()));
      if (rnd() < 0.85) out.push(sp(Math.max(0, ind + pick([0, 0, 1, 2, 3, 4, -1, -2]))) + fence.slice(0, 3) + (rnd() < 0.2 ? '`' : ''));
    } else if (r < 0.42) {
      out.push(sp(col + 4 + pick([0, 0, 1, 2])) + (rnd() < 0.3 ? pick(['- ', '1. ', '> ']) : '') + text());
    } else if (r < 0.5) {
      out.push('');
    } else if (r < 0.55) {
      out.push(sp(ind) + pick(LINES));
    } else if (r < 0.62) {
      out.push(sp(ind) + tag());
    } else if (r < 0.65) {
      out.push(sp(ind) + tag() + pick([' ', '', '  ']) + tag());
    } else {
      out.push(sp(ind) + text());
    }
    if (rnd() < 0.08) col = 0;
  }
  return out.map((l) => (!quote ? l : l ? quote + l : quote.trimEnd())).join('\n');
}

const CONTAINERS = ['> ', '>', '- ', '1. ', '[^1]: ', '>\t', ' > '];
const INDENTS = ['', '', '', ' ', '  ', '   ', '    ', '\t', ' \t'];
const BODIES = [
  '```',
  '```',
  '````',
  '~~~',
  '```math',
  '```sh',
  '<div>',
  '<pre>',
  '</pre>',
  '<!--',
  '-->',
  '<kbd>k</kbd> x',
  '<b title="`">',
  '<http://a`b>',
  '$$',
  '\\[',
  '\\]',
  '# h',
  'a',
  'x `y',
  'z` w',
  '$x',
  'y$',
  '![`a',
  '](u)',
  'http://a`b',
  '[a](b)',
  '`',
];

/**
 * A short reply of the lines most often misread (fences, HTML, math, spans that may run over a line, tabs), under
 * containers stacked at random and a quote round the whole now and then: the shape every reply that broke the promise
 * shrank to.
 */
function short(rnd: () => number): string {
  const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!;
  let tags = 0;
  const tag = () => {
    let t = pick(TAGS)(++tags);
    for (let k = Math.floor(rnd() * 3); k > 0; k--) t = pick(WRAPS)(t);
    return t;
  };
  const quote = rnd() < 0.25 ? pick(['> ', '> > ', '>']) : '';
  const lines: string[] = [];
  for (let i = 2 + Math.floor(rnd() * 5); i > 0; i--) {
    const r = rnd();
    if (r < 0.15) {
      lines.push(quote.trimEnd());
      continue;
    }
    let prefix = quote;
    for (let k = rnd() < 0.5 ? 0 : 1 + Math.floor(rnd() * 2); k > 0; k--) prefix += pick(CONTAINERS);
    const body = r < 0.35 ? tag() : r < 0.4 ? tag() + ' ' + tag() : r < 0.5 ? pick(BODIES) + ' ' + tag() : pick(BODIES);
    lines.push(prefix + pick(INDENTS) + body);
  }
  if (!tags) lines.push(quote + tag());
  return lines.join('\n');
}

interface MdNode {
  type: string;
  lang?: string | null;
  children?: MdNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}
type Shown = 'text' | 'html' | 'code' | 'math' | 'image' | 'hidden';

/**
 * Lists as agents write them: nested items, fences in them (indented as the item's text or a little more, a tab, a blank
 * line inside), in a quote now and then; then a blank line, a heading or a line of text now and then, and blocks at the
 * top level on lines of their own. The reply, and where each block's opening tag is.
 */
function listed(rnd: () => number): { src: string; blocks: number[] } {
  const pick = <T>(of: readonly T[]) => of[Math.floor(rnd() * of.length)]!;
  const lines: string[] = [];
  const item = (depth: number, indent: string) => {
    const marker = pick(['- ', '* ', '1. ', '2. ', '10. ', '-   ']);
    lines.push(`${indent}${marker}${pick(['Build', 'Run the build:', 'Changed:', 'Step `one`', 'Tests pass.'])}`);
    // Its text's column, or a tab for one at the top level (four columns, past its marker).
    const inner = !indent && rnd() < 0.2 ? '\t' : indent + ' '.repeat(marker.length);
    for (let n = Math.floor(rnd() * 3); n > 0; n--) {
      const r = rnd();
      if (r < 0.45) {
        const at = inner + ' '.repeat(pick([0, 0, 0, 1, 2]));
        const fence = pick(['```', '```sh', '```ts', '~~~', '````']);
        lines.push(at + fence, `${at}npm run build`);
        if (rnd() < 0.3) lines.push('', `${at}npm test`);
        lines.push(at + fence.replace(/[a-z]+$/, ''));
      } else if (r < 0.7 && depth < 3) item(depth + 1, inner);
      else lines.push(`${inner}Then see [the guide](https://example.com) and \`src/app.ts\`.`);
      if (rnd() < 0.15) lines.push('');
    }
  };
  for (let n = 1 + Math.floor(rnd() * 3); n > 0; n--) item(0, '');
  const list = rnd() < 0.25 ? lines.map((l) => (l ? `> ${l}` : '>')) : lines;
  let src = `${list.join('\n')}\n\n${pick(['', '', '## Messages\n\n', 'All done.\n\n'])}`;
  const blocks: number[] = [];
  for (let n = 1 + Math.floor(rnd() * 3); n > 0; n--) {
    blocks.push(src.length);
    src += pick([
      `<task-message to="x${n}">The API is ready at \`/api/users\`.</task-message>`,
      `<task-card id="c_${n}" status="done">API</task-card>`,
      `<task-purpose>p${n}</task-purpose>`,
      `<task-share>s${n}</task-share>`,
    ]);
    if (n > 1) src += pick(['\n', '\n\n']);
  }
  return { src, blocks };
}

/**
 * How the chat shows each place of `text`: as `Markdown.tsx` reads it (react-markdown with remark-gfm and the math
 * syntax, `src/shared/math.ts`; its own plugin, `remarkRelay()`, changes links and mentions, never what is code). A
 * ```math code block is shown as a formula; a definition is not shown.
 */
function shownAs(text: string): (at: number) => Shown {
  const tree = fromMarkdown(text, {
    extensions: [gfm(), mathSyntax()],
    mdastExtensions: [gfmFromMarkdown(), ...mathFromMarkdown()],
  }) as MdNode;
  return (at) => {
    for (let node: MdNode = tree; ;) {
      const kids = node.children ?? [];
      const child = kids.find((c) => c.position && c.position.start.offset! <= at && at < c.position.end.offset!);
      if (!child) {
        // GFM's literal autolinks (`www.`, `http://`) split a text node into text and links that carry no position: a
        // place between the positioned children around such a child is in it, shown as text.
        let after = 0;
        while (after < kids.length && !(kids[after]!.position && kids[after]!.position!.start.offset! > at)) after++;
        let before = after - 1;
        while (before >= 0 && !kids[before]!.position) before--;
        return kids.slice(before + 1, after).some((c) => !c.position) ? 'text' : 'hidden';
      }
      switch (child.type) {
        case 'text':
          return 'text';
        case 'html':
          return 'html';
        case 'code':
          return child.lang === 'math' ? 'math' : 'code';
        case 'inlineCode':
          return 'code';
        case 'math':
        case 'inlineMath':
          return 'math';
        case 'image':
        case 'imageReference':
          return 'image';
        case 'definition':
          return 'hidden';
      }
      node = child;
    }
  };
}

/** An opening task tag, as `splitTask()` finds strays. */
const TAG = /<task-(?:message|card|purpose|share)(?=[\s/>]|$)/gi;

/** How the chat showed the tags of the replies checked: those left in the text, and those of the blocks taken. */
interface Seen {
  left: Record<Shown, number>;
  taken: number;
}

/**
 * What of `src` breaks a promise: each tag shown but unsaid, and each block taken whose opening tag the chat would not
 * show as text where it was (its lines put back alone; a tag in a block's own text may be code, as an example there).
 */
function broken(src: string, seen?: Seen): string[] {
  const taken = takeBlocks(src);
  const strays = new Set(straysIn(taken.text, taken.unclosed, taken.doubtful).map((s) => s.at));
  const left = shownAs(taken.text);
  const out: string[] = [];
  for (const m of taken.text.matchAll(TAG)) {
    const as = left(m.index);
    if (seen) seen.left[as]++;
    if (as !== 'code' && as !== 'hidden' && !strays.has(m.index))
      out.push(`shown as ${as}, unsaid: ${taken.text.slice(m.index, m.index + 30)}`);
  }
  let run = -1;
  let start = 0;
  let back = left;
  for (const { at, from, to } of taken.ops) {
    // The blocks of a run of lines share where it ends; its lines start the line of its first one's opening tag.
    if (to !== run) {
      run = to;
      start = src.lastIndexOf('\n', from - 1) + 1;
      back = shownAs(taken.text.slice(0, at) + src.slice(start, to) + taken.text.slice(at));
    }
    const as = back(at + from - start);
    if (seen) seen.taken++;
    if (as !== 'text' && as !== 'html') out.push(`shown as ${as}, taken: ${src.slice(from, from + 30)}`);
  }
  return out;
}

/** The shortest reply, made from `src` by leaving out lines, words or characters, that still breaks a promise. */
function shrink(src: string): string {
  let cur = src;
  for (let changed = true; changed;) {
    changed = false;
    for (const by of ['\n', ' ', '']) {
      const parts = by === ' ' ? cur.split(/( +)/) : cur.split(by);
      for (let i = 0; i < parts.length && !changed; i++) {
        if (by === ' ' && /^ *$/.test(parts[i]!)) continue;
        const next = [...parts.slice(0, i), ...parts.slice(i + 1)].join(by === ' ' ? '' : by);
        if (broken(next).length) {
          cur = next;
          changed = true;
        }
      }
      if (changed) break;
    }
  }
  return cur;
}

describe('task tags as the chat shows them', () => {
  /** Checks `count` replies made by `make`, and returns how the chat showed their tags. */
  const check = (make: (rnd: () => number) => string, count: number) => {
    const rnd = random(SEED);
    const seen: Seen = { left: { text: 0, html: 0, code: 0, math: 0, image: 0, hidden: 0 }, taken: 0 };
    for (let i = 0; i < count; i++) {
      const src = make(rnd);
      if (broken(src, seen).length) {
        const small = shrink(src);
        expect.fail(`reply ${i} breaks it: ${JSON.stringify(src)}\nshrunk: ${JSON.stringify(small)}\n${broken(small).join('\n')}`);
      }
    }
    return seen;
  };

  it(
    'reports every tag the chat shows other than as code, and takes only blocks it shows as text, in replies nested as agents nest them',
    () => {
      const seen = check(reply, REPLIES);
      // The replies made reach every way the chat shows a tag, and blocks taken (a generator that stopped would check nothing).
      for (const kind of ['text', 'html', 'code', 'math', 'image'] as const) expect(seen.left[kind], kind).toBeGreaterThan(20);
      expect(seen.taken).toBeGreaterThan(200);
    },
    stuck(30_000),
  );

  it(
    'takes every block after lists as agents write them, nested and with fences, on lines of its own after a blank line',
    () => {
      const rnd = random(SEED);
      let taken = 0;
      for (let i = 0; i < LISTED; i++) {
        const { src, blocks } = listed(rnd);
        const as = shownAs(src);
        const from = new Set(takeBlocks(src).ops.map((op) => op.from));
        if (blocks.some((at) => ['text', 'html'].includes(as(at)) && !from.has(at)))
          expect.fail(`reply ${i} refuses a block: ${JSON.stringify(src)}`);
        if (broken(src).length) expect.fail(`reply ${i} breaks it: ${JSON.stringify(src)}\n${broken(src).join('\n')}`);
        taken += blocks.filter((at) => from.has(at)).length;
      }
      expect(taken).toBeGreaterThan(LISTED);
    },
    stuck(30_000),
  );

  it(
    'reports every tag the chat shows other than as code, and takes only blocks it shows as text, in short replies of the lines most often misread',
    () => {
      const seen = check(short, SHORT);
      for (const kind of ['text', 'html', 'code', 'math', 'image'] as const) expect(seen.left[kind], kind).toBeGreaterThan(20);
      expect(seen.taken).toBeGreaterThan(200);
    },
    stuck(30_000),
  );
});
