import { describe, expect, it } from 'vitest';
import { codeLinesHtml, hastToHtml } from '../src/web/highlight';

/** Every tag in `html`, each of which must be a highlight.js span's start, a line's, or an end of one. */
const strayTags = (html: string) =>
  [...html.matchAll(/<[^>]*>/g)]
    .map((m) => m[0])
    .filter((tag) => !/^<span class="hljs-[a-z_-]+">$|^<span class="code-line" data-n="\d+">$|^<\/span>$/.test(tag));

const ENTITIES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#13;': '\r', '&amp;': '&' };

/** The text the page shows for `html`: the text between its tags, each escape read once. */
const textOf = (html: string) =>
  [...html.matchAll(/<[^>]*>|[^<]+/g)]
    .map((m) => m[0])
    .filter((part) => !part.startsWith('<'))
    .join('')
    .split(/(&(?:lt|gt|quot|#39|#13|amp);)/)
    .map((part) => ENTITIES[part] ?? part)
    .join('');

/** Each line's HTML, without its own span. */
const lines = (html: string) =>
  [...html.matchAll(/<span class="code-line" data-n="(\d+)">(.*?)<\/span>(?=\n|$)/gs)].map((m) => [Number(m[1]), m[2]]);

describe("the file browser's highlighting", () => {
  it('highlights a language replies know too, as spans with highlight.js classes, a line to a numbered span', () => {
    expect(codeLinesHtml('const a = 1;', 'typescript')).toEqual({
      html: '<span class="code-line" data-n="1"><span class="hljs-keyword">const</span> a = <span class="hljs-number">1</span>;</span>',
      highlighted: true,
    });
    // By an alias too.
    expect(codeLinesHtml('x = 1', 'py').highlighted).toBe(true);
  });

  it('shows the text plain, still in numbered lines, for a language it does not have or none', () => {
    expect(codeLinesHtml('a\nb', 'not-a-language')).toEqual({
      html: '<span class="code-line" data-n="1">a</span>\n<span class="code-line" data-n="2">b</span>',
      highlighted: false,
    });
    expect(codeLinesHtml('a & b').html).toBe('<span class="code-line" data-n="1">a &amp; b</span>');
  });

  it('closes a span across lines at each line’s end and opens it again on the next, the text the file’s own', () => {
    const text = 'a = 1\n/* one\n\ntwo */\nb = 2\n';
    const { html } = codeLinesHtml(text, 'javascript');
    expect(textOf(html)).toBe(text);
    expect(lines(html)).toEqual([
      [1, 'a = <span class="hljs-number">1</span>'],
      [2, '<span class="hljs-comment">/* one</span>'],
      [3, '<span class="hljs-comment"></span>'],
      [4, '<span class="hljs-comment">two */</span>'],
      [5, 'b = <span class="hljs-number">2</span>'],
    ]);
    // A last newline starts no line (as lineCount() counts them); one in the middle is an empty line.
    expect(codeLinesHtml('a\n').html).toBe('<span class="code-line" data-n="1">a</span>\n');
    expect(codeLinesHtml('a\n\nb').html).toBe(
      '<span class="code-line" data-n="1">a</span>\n<span class="code-line" data-n="2"></span>\n<span class="code-line" data-n="3">b</span>',
    );
    expect(codeLinesHtml('\n').html).toBe('<span class="code-line" data-n="1"></span>\n');
  });

  it('takes a Windows line end for one line end, and keeps a carriage return elsewhere in its line', () => {
    expect(codeLinesHtml('a\r\nb\r\n').html).toBe(
      '<span class="code-line" data-n="1">a</span>\n<span class="code-line" data-n="2">b</span>\n',
    );
    expect(codeLinesHtml('x = 1\r\ny = 2', 'python').html.split('\n')).toHaveLength(2);
    // A character reference: the page's HTML parser would read a carriage return itself as a line end.
    expect(codeLinesHtml('a\rb').html).toBe('<span class="code-line" data-n="1">a&#13;b</span>');
  });

  it('escapes the text, so a file cannot put markup in the page', () => {
    expect(codeLinesHtml('<img src=x onerror="alert(1)"> & \'q\'', 'xml').html).toBe(
      '<span class="code-line" data-n="1"><span class="hljs-tag">&lt;<span class="hljs-name">img</span> <span class="hljs-attr">src</span>=<span class="hljs-string">x</span> ' +
        '<span class="hljs-attr">onerror</span>=<span class="hljs-string">&quot;alert(1)&quot;</span>&gt;</span> &amp; &#39;q&#39;</span>',
    );
    // Whatever the file holds, no tag but the highlighter's own spans and the lines'.
    for (const [text, language] of [
      ['<script>alert(1)</script>', 'xml'],
      ['"><svg onload=alert(1)>\n</span><b>', 'javascript'],
      ['<<script>script>x', 'html'],
      ['</span><img src=x>\n"', undefined],
    ]) {
      expect(strayTags(codeLinesHtml(text!, language).html)).toEqual([]);
      expect(textOf(codeLinesHtml(text!, language).html)).toBe(text);
    }
  });

  it('keeps only spans and their classes from a tree, and the text of anything else', () => {
    expect(
      hastToHtml({
        type: 'root',
        children: [
          {
            type: 'element',
            tagName: 'span',
            properties: { className: ['hljs-string', 'x"y'] },
            children: [{ type: 'text', value: 'a<b' }],
          },
          { type: 'element', tagName: 'script', properties: { src: 'x' }, children: [{ type: 'text', value: 'c' }] },
          { type: 'comment', value: 'gone' },
        ],
      }),
    ).toBe('<span class="hljs-string x&quot;y">a&lt;b</span>c');
  });
});
