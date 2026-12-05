import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import { describe, expect, it } from 'vitest';
import { mathFromMarkdown, mathSyntax } from '../src/shared/math';
import { renderTex } from '../src/web/katexRender';
import { slow } from './timeouts';

interface Node {
  type: string;
  value?: string;
  children?: Node[];
  data?: { hProperties?: { className?: string[] } };
}

/** Markdown read as the chat reads it, shown compactly: `[i:…]` inline math, `[d:…]` displayed, `{block:…}`. */
function read(text: string): string {
  const tree = fromMarkdown(text, { extensions: [gfm(), mathSyntax()], mdastExtensions: [gfmFromMarkdown(), ...mathFromMarkdown()] });
  const show = (n: Node): string => {
    if (n.type === 'inlineMath') return `[${n.data?.hProperties?.className?.includes('math-display') ? 'd' : 'i'}:${n.value}]`;
    if (n.type === 'math') return `{block:${n.value}}`;
    if (n.type === 'text') return n.value ?? '';
    if (n.type === 'inlineCode') return `\`${n.value}\``;
    if (n.type === 'code') return `<code:${n.value}>`;
    const inner = (n.children ?? []).map(show).join('');
    return n.type === 'paragraph' ? inner : `<${n.type}>${inner}</${n.type}>`;
  };
  return ((tree as Node).children ?? []).map(show).join(' | ');
}

describe('math in a paragraph', () => {
  it('reads $…$ as inline math and $$…$$ as displayed math', () => {
    expect(read('where $r$ is the rate and $n$ the periods')).toBe('where [i:r] is the rate and [i:n] the periods');
    expect(read('$$A = P\\left(1+\\frac{r}{n}\\right)^{nt}$$')).toBe('[d:A = P\\left(1+\\frac{r}{n}\\right)^{nt}]');
    expect(read('其中$r$是利率，$$x^2$$後面')).toBe('其中[i:r]是利率，[d:x^2]後面');
    expect(read('a $x$-axis, the $n$th term')).toBe('a [i:x]-axis, the [i:n]th term');
  });

  it('leaves money alone: a dollar sign opens math only before a non-space, and the next one must close it', () => {
    for (const text of [
      'costs $5 and $10 today',
      'I have $5, you have $5.',
      'Price: $5-$10, or US$5 and US$10',
      '$1$2 and $1 $2',
      'from $ 5 to 6 $',
      'a lone $ sign',
      'between $5 and $6.',
    ])
      expect(read(text), text).toBe(text);
    // Money before math in the same sentence: the money stays, the math is math.
    expect(read('costs $5 and the variable $x$ is free')).toBe('costs $5 and the variable [i:x] is free');
    // `$x $` ends in a space, so it is not closed there.
    expect(read('$ x $ and $x $')).toBe('$ x $ and $x $');
  });

  it('leaves money written after its number alone: a dollar sign right after a digit opens nothing', () => {
    for (const text of ['價格是100$，優惠後80$。', 'from 100$ to 200$', '5$ or 6$', '１００$x$ in full-width digits', '100$-200$'])
      expect(read(text), text).toBe(text);
    // A letter or a CJK character before it is no number.
    expect(read('其中$r$是利率，x$y$')).toBe('其中[i:r]是利率，x[i:y]');
  });

  it('reads \\(…\\) as inline math and \\[…\\] as displayed math, across lines of the paragraph', () => {
    expect(read('\\(a+b\\) inline and\n\\[c\\]\ndisplayed')).toBe('[i:a+b] inline and\n[d:c]\ndisplayed');
    expect(read('see\n  \\[ a = b\n  \\cdot c \\].\nhere')).toBe('see\n[d:a = b\n  \\cdot c].\nhere');
    // Empty ones are no formula: their brackets are escaped characters, as before.
    expect(read('\\(\\) and \\( \\) and $$ $$')).toBe('() and ( ) and $$ $$');
    // An escaped backslash is no opening.
    expect(read('\\\\(not math\\\\)')).toBe('\\(not math\\)');
  });

  it('reads \\[…\\] as math only from the start of a line to its end: elsewhere they are escaped brackets', () => {
    for (const [text, shown] of [
      ['array\\[0\\] is the first', 'array[0] is the first'],
      ['Press \\[Enter\\] then go', 'Press [Enter] then go'],
      ['\\[x\\] at the start, not the end', '[x] at the start, not the end'],
      ['at the end, not the start \\[x\\]', 'at the end, not the start [x]'],
      // The first `\\]` decides: with more after it on its line, the `\\[` was an escaped bracket too,
      // not one formula running to the last `\\]` (which KaTeX could not typeset).
      ['\\[Ctrl\\] + \\[C\\]', '[Ctrl] + [C]'],
      ['\\[x = 1\\] or \\[x = 2\\].', '[x = 1] or [x = 2].'],
      ['\\[ f\\[0\\] + 1 \\],', '[ f[0] + 1 ],'],
      ['\\[a \\] b\n\\[c\\]', '[a ] b\n[d:c]'],
    ])
      expect(read(text), text).toBe(shown);
    // Punctuation may follow it on its line, in any script; and `\\left[`, `\\right]` are part of it.
    expect(read('\\[a\\]。')).toBe('[d:a]。');
    expect(read('\\[ \\left[ x \\right] \\],')).toBe('[d:\\left[ x \\right]],');
  });

  it('keeps a backslash and the character after it together inside math', () => {
    expect(read('$\\$5$ and $a\\\\$')).toBe('[i:\\$5] and [i:a\\\\]');
    // `\\)` is a line break and a parenthesis, so the formula goes on to the next `\)`.
    expect(read('\\(a \\\\) b\\) c')).toBe('[i:a \\\\) b] c');
    // An escaped dollar sign outside math is a dollar sign.
    expect(read('escaped \\$5 and \\$6')).toBe('escaped $5 and $6');
  });

  it('is never read in code, and is math in tables, emphasis and link text', () => {
    expect(read('`$x$` and `\\(y\\)`')).toBe('`$x$` and `\\(y\\)`');
    expect(read('```\n$x$ \\(y\\)\n```')).toBe('<code:$x$ \\(y\\)>');
    expect(read('    $$\n    x\n    $$')).toBe('<code:$$\nx\n$$>');
    expect(read('| a | b |\n|---|---|\n| $x^2$ | $5 and $6 |')).toBe(
      '<table><tableRow><tableCell>a</tableCell><tableCell>b</tableCell></tableRow><tableRow><tableCell>[i:x^2]</tableCell><tableCell>$5 and $6</tableCell></tableRow></table>',
    );
    expect(read('**$x$** and [link $y$](https://example.com/$z$)')).toBe('<strong>[i:x]</strong> and <link>link [i:y]</link>');
  });

  it('never spans a blank line', () => {
    expect(read('$$a\n\nb$$')).toBe('$$a | b$$');
    expect(read('\\(a\n\nb\\)')).toBe('(a | b)');
  });
});

describe('a displayed block', () => {
  it('is a $$ or \\[ line, the lines of its formula as they are, and a closing line', () => {
    expect(read('$$\na &= b \\\\\nc &= d\n$$')).toBe('{block:a &= b \\\\\nc &= d}');
    expect(read('\\[\nx = 1\n  + 2\n\\]')).toBe('{block:x = 1\n  + 2}');
    expect(read('text\n$$\nx\n$$\nafter')).toBe('text | {block:x} | after');
    // A fence is `$$`: `$$$` is none, and a closing `$$$` closes nothing.
    expect(read('$$$\na\n$$$')).toBe('$$$\na\n$$$');
    expect(read('$$\na\n$$$\n$$')).toBe('{block:a\n$$$}');
  });

  it('leaves what follows a blank line as it would be without it, closed or not', () => {
    // Never closed before its blank line: the lists and quotes after it are lists and quotes.
    expect(read('Formula:\n\n\\[\nx = \\frac{a}{b} \\]\n\nSteps:\n\n1. one\n2. two\n\n> note')).toBe(
      'Formula: | [d:x = \\frac{a}{b}] | Steps: | <list><listItem>one</listItem><listItem>two</listItem></list> | <blockquote>note</blockquote>',
    );
    expect(read('$$\nx = 1\n$$.\n\n- a\n- b')).toBe('[d:x = 1]. | <list><listItem>a</listItem><listItem>b</listItem></list>');
    expect(read('$$\na\n\nb\n$$\n\n> c')).toBe('$$\na | b\n$$ | <blockquote>c</blockquote>');
    // In a list item too, and the next item is one.
    expect(read('- a\n  $$\n  x\n\n- b')).toBe('<list><listItem>a\n$$\nx</listItem><listItem>b</listItem></list>');
  });

  it('works in quotes and lists', () => {
    expect(read('> $$\n> x^2\n> $$')).toBe('<blockquote>{block:x^2}</blockquote>');
    expect(read('- item\n\n  \\[\n  y\n  \\]')).toBe('<list><listItem>item{block:y}</listItem></list>');
  });

  it('has nothing after its opening fence: `$$ x` begins math in a paragraph, which ends where it closes', () => {
    expect(read('$$ \\begin{aligned}\na &= b\n\\end{aligned} $$')).toBe('[d:\\begin{aligned}\na &= b\n\\end{aligned}]');
  });

  it('is no block until it is closed, so a reply streaming in never turns the rest of it into math', () => {
    expect(read('$$\nunclosed\n\nnext paragraph')).toBe('$$\nunclosed | next paragraph');
    // Nor does it split the paragraph it would have interrupted.
    expect(read('text\n$$\nunclosed\nmore')).toBe('text\n$$\nunclosed\nmore');
    expect(read('\\[\nx = 1')).toBe('[\nx = 1');
    // Nor past the end of its quote.
    expect(read('> $$\n> x\n\n$$')).toBe('<blockquote>$$\nx</blockquote> | $$');
  });
});

describe('math that never closes', () => {
  it('is read once, however many openings there are', () => {
    // About 50 ms each here; looked for again at every opening, each would take seconds (and grow with the square).
    // Lines of dollar signs, longest first, would each have looked for its own closing.
    const fences = Array.from({ length: 1_000 }, (_, i) => '$'.repeat(1_000 - i)).join('\n');
    // A `\\[` whose first `\\]` has more after it on its line, then many more `\\]`: each would have looked to the line's end.
    const brackets = ['\\[a' + ' \\]'.repeat(8_000) + ' b', '\\[a' + '\\],'.repeat(8_000) + 'b'];
    for (const text of ['\\( '.repeat(8_000), '\\[ '.repeat(8_000), '\\[\n'.repeat(4_000), '$$\nx\n'.repeat(4_000), fences, ...brackets]) {
      const started = performance.now();
      read(text);
      expect(performance.now() - started, JSON.stringify(text.slice(0, 4))).toBeLessThan(slow(1500));
    }
  });

  it('is still found after an opening that was not closed', () => {
    expect(read('\\(a \\(b\n\n\\(c\\)')).toBe('(a (b | [i:c]'); // a new paragraph is a new text
    expect(read('| \\(a | \\(b\\) |\n|---|---|')).toBe(
      '<table><tableRow><tableCell>(a</tableCell><tableCell>[i:b]</tableCell></tableRow></table>',
    );
    // A block left open in a quote ends with it; the next one, after the quote, is found.
    expect(read('> \\[\n> a\n\n\\[\nb\n\\]')).toBe('<blockquote>[\na</blockquote> | {block:b}');
  });
});

describe('typesetting', () => {
  it('makes KaTeX HTML with MathML beside it, inline or displayed', () => {
    const inline = renderTex('\\frac{a}{b}', false)!;
    expect(inline).toContain('class="katex"');
    expect(inline).toContain('<math xmlns="http://www.w3.org/1998/Math/MathML">');
    expect(inline).not.toContain('katex-display');
    expect(renderTex('x^2', true)).toContain('class="katex-display"');
  });

  it('gives nothing for a formula it cannot typeset', () => {
    expect(renderTex('\\frac{a}{', false)).toBeUndefined();
    expect(renderTex('\\notacommand', true)).toBeUndefined();
  });

  it('makes no link, image, class, style or id from an untrusted formula, and keeps sizes small', () => {
    for (const tex of [
      '\\href{https://evil.example}{x}',
      '\\url{https://evil.example}',
      '\\includegraphics{https://evil.example/a.png}',
      '\\htmlClass{evil}{x}',
      '\\htmlId{evil}{x}',
      '\\htmlStyle{position:fixed}{x}',
      '\\htmlData{x=1}{x}',
    ]) {
      const html = renderTex(tex, false) ?? '';
      // Shown as its source in red (escaped, and in MathML's annotation), never as what it asks for.
      expect(html, tex).not.toMatch(/<a\b|<img\b|\shref=|\ssrc=|class="[^"]*evil|id="evil"|style="[^"]*position:fixed|data-x=/);
    }
    // What is drawn, without the formula's source that MathML keeps beside it.
    const huge = renderTex('\\rule{1000em}{1000em}', true)!.replace(/<annotation[^]*?<\/annotation>/, '');
    expect(huge).not.toContain('1000em');
    expect(huge).toContain('height:10em');
    // A macro that expands forever is refused.
    expect(renderTex('\\def\\a{\\a\\a}\\a', false)).toBeUndefined();
  });

  it('escapes the text of a formula', () => {
    const html = renderTex('\\text{<img src=x onerror=alert(1)>}', false)!;
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });
});
