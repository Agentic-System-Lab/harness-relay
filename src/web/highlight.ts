// Syntax highlighting of a whole file (the file browser), with the highlighter replies' code blocks
// use (rehype-highlight's lowlight, the same languages), so the page carries one copy of highlight.js.

import type { Root, RootContent } from 'hast';
import { common, createLowlight } from 'lowlight';

const lowlight = createLowlight(common);

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

/**
 * A highlighted tree as HTML. lowlight makes only text and `<span class="hljs-…">` elements: text is
 * escaped, a span keeps its classes alone, and anything else gives its children only.
 */
export function hastToHtml(node: Root | RootContent): string {
  if (node.type === 'text') return escape(node.value);
  if (node.type === 'root') return node.children.map(hastToHtml).join('');
  if (node.type !== 'element') return '';
  const inner = node.children.map(hastToHtml).join('');
  return node.tagName === 'span' ? `${spanTag(node)}${inner}</span>` : inner;
}

/** A highlighted span's start tag: its classes alone. */
function spanTag(node: Extract<RootContent, { type: 'element' }>): string {
  const cls = node.properties?.className;
  const classes = Array.isArray(cls) ? cls.join(' ') : typeof cls === 'string' ? cls : '';
  return classes ? `<span class="${escape(classes)}">` : '<span>';
}

/**
 * A file's text for the file browser (CodeView), a line to a `<span class="code-line" data-n="…">` (its number,
 * which the page draws beside it), with the file's own newlines between them: the page's text is the file's, and
 * a line too long for the panel wraps under its number instead of scrolling sideways (design language 10.3).
 * Highlighted as `language` when the highlighter has it (`highlighted`): a span across lines, as a comment's, is
 * closed at each line's end and opened again on the next. A last newline starts no line of its own (`lineCount()`).
 */
export function codeLinesHtml(text: string, language?: string): { html: string; highlighted: boolean } {
  // A Windows line end is one line end (as the page's HTML parser would read it); a carriage return elsewhere stays
  // in its line, as a character reference, which the parser would otherwise also make a line end.
  text = text.replace(/\r\n/g, '\n');
  const lines = [''];
  const open: string[] = [];
  const add = (value: string) =>
    value.split('\n').forEach((part, i) => {
      if (i > 0) {
        lines[lines.length - 1] += '</span>'.repeat(open.length);
        lines.push(open.join(''));
      }
      lines[lines.length - 1] += escape(part).replace(/\r/g, '&#13;');
    });
  const walk = (node: Root | RootContent): void => {
    if (node.type === 'text') return add(node.value);
    if (node.type === 'root') return node.children.forEach(walk);
    if (node.type !== 'element') return;
    if (node.tagName !== 'span') return node.children.forEach(walk);
    const tag = spanTag(node);
    open.push(tag);
    lines[lines.length - 1] += tag;
    node.children.forEach(walk);
    open.pop();
    lines[lines.length - 1] += '</span>';
  };
  const highlighted = Boolean(language && lowlight.registered(language));
  if (highlighted) walk(lowlight.highlight(language!, text));
  else add(text);
  const last = text.endsWith('\n');
  if (last && lines.length > 1) lines.pop();
  const html = lines.map((line, i) => `<span class="code-line" data-n="${i + 1}">${line}</span>`).join('\n');
  return { html: last ? `${html}\n` : html, highlighted };
}
