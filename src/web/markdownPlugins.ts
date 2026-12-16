import type { Root } from 'hast';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified, type PluggableList, type Processor } from 'unified';
import { endBareUrls } from '../shared/links';
import { remarkMath } from '../shared/math';
import { localFilePath, localMediaPath } from '../shared/media';
import { findMentions } from '../shared/mentions';
import type { MarkdownOptions } from './markdownGate';

/*
 * What the chat's Markdown does to a text before drawing it (react-markdown's steps and the chat's plugins,
 * `components/Markdown.tsx`), in a module of its own: the worker that reads a long text (`markdownCheck.worker.ts`,
 * `markdownGate.ts`) runs the same, and the page draws the tree it sends back.
 */

/** The few fields of a Markdown syntax tree (mdast) node used here. */
interface MdNode {
  type: string;
  value?: string;
  url?: string;
  alt?: string | null;
  title?: string | null;
  identifier?: string;
  label?: string | null;
  referenceType?: string;
  children?: MdNode[];
  data?: { hName?: string; hProperties?: Record<string, unknown> };
}

const MENTION = { hName: 'span', hProperties: { className: ['mention'] } };

function splitMentions(node: MdNode, names: string[]): MdNode[] {
  const text = node.value ?? '';
  const found = findMentions(text, names);
  if (!found.length) return [node];
  const out: MdNode[] = [];
  let last = 0;
  for (const { start, end } of found) {
    if (start > last) out.push({ type: 'text', value: text.slice(last, start) });
    out.push({ type: 'text', value: text.slice(start, end), data: MENTION });
    last = end;
  }
  if (last < text.length) out.push({ type: 'text', value: text.slice(last) });
  return out;
}

/** An image as a link to it (or just its text inside another link: links do not nest). */
function imageAsLink(img: MdNode, inLink: boolean, opts: RelayOptions): MdNode {
  const text: MdNode = { type: 'text', value: img.alt || img.url || img.label || '' };
  if (inLink) return text;
  const data = { hProperties: { className: ['image-link'] } };
  const link: MdNode =
    img.type === 'image'
      ? { type: 'link', url: img.url, title: img.title, children: [text], data }
      : { type: 'linkReference', identifier: img.identifier, label: img.label, referenceType: img.referenceType, children: [text], data };
  markFile(link, opts);
  return link;
}

/** The file on this computer a link points to (by its URL, or its definition's), when there is one. */
function linkedFile(link: MdNode, opts: RelayOptions): string | undefined {
  if (!opts.files) return undefined;
  const url = link.type === 'link' ? link.url : link.type === 'linkReference' ? opts.definitions.get(link.identifier ?? '') : undefined;
  return url === undefined ? undefined : localFilePath(url);
}

/** Mark a link to a file on this computer, to be downloaded through the server (see `remarkRelay`). */
function markFile(link: MdNode, opts: RelayOptions): void {
  const file = linkedFile(link, opts);
  if (file) link.data = { ...link.data, hProperties: { ...link.data?.hProperties, dataFile: file } };
}

/** The URL of each link definition (`[id]: url`), by its identifier. */
function definitions(node: MdNode, out = new Map<string, string>()): Map<string, string> {
  if (node.type === 'definition' && node.identifier && !out.has(node.identifier)) out.set(node.identifier, node.url ?? '');
  for (const child of node.children ?? []) definitions(child, out);
  return out;
}

/** A text node with each line break in it turned into a break node (`<br>`). */
function splitLines(node: MdNode): MdNode[] {
  const lines = (node.value ?? '').split(/\r?\n/);
  if (lines.length === 1) return [node];
  return lines.flatMap((line, i) => [...(i ? [{ type: 'break' }] : []), ...(line ? [{ type: 'text', value: line }] : [])]);
}

interface RelayOptions {
  names: string[];
  media: boolean;
  files: boolean;
  breaks: boolean;
  notebook: boolean;
  definitions: Map<string, string>;
}

function transform(node: MdNode, inLink: boolean, opts: RelayOptions): void {
  if (!node.children) return;
  const link = inLink || node.type === 'link' || node.type === 'linkReference';
  node.children = node.children.flatMap((child) => {
    // A file on this computer is shown (by path, through the server); anything else is a link.
    const url =
      child.type === 'image' ? child.url : child.type === 'imageReference' ? opts.definitions.get(child.identifier ?? '') : undefined;
    if (opts.notebook && url?.startsWith('attachment:')) {
      return [
        {
          type: 'image',
          url,
          alt: child.alt,
          title: child.title,
          data: { hProperties: { dataAttachment: url.slice('attachment:'.length) } },
        },
      ];
    }
    const local = opts.media && !link && url !== undefined ? localMediaPath(url) : undefined;
    if (local) return [{ type: 'image', url, alt: child.alt, title: child.title, data: { hProperties: { dataMedia: local } } }];
    if (child.type === 'image' || child.type === 'imageReference') return [imageAsLink(child, link, opts)];
    if (child.type === 'link' || child.type === 'linkReference') markFile(child, opts);
    // Code (inline, fenced, indented) is its own node type, so only prose text gets here.
    if (child.type === 'text') {
      const lines = opts.breaks ? splitLines(child) : [child];
      return link ? lines : lines.flatMap((n) => (n.type === 'text' ? splitMentions(n, opts.names) : [n]));
    }
    transform(child, link, opts);
    return [child];
  });
}

/**
 * Agent output is untrusted. Images become links: loading them would let a prompt-injected agent call
 * any URL. With `media`, images, videos and audio that are files on this computer are kept, to be shown
 * from this app's server. With `files`, links to other files on this computer (a PDF, slides…) are marked
 * to be downloaded from this app's server; a browser opens no file: link from a web page, and none
 * on another device. And @mentions of the team (and `@user`) are highlighted in prose, not in code or link text.
 * With `breaks`, every line break in prose is kept (Markdown joins the lines of a paragraph). A bare URL
 * ends where `endBareUrls` ends it, so Chinese text written right after one is not part of the link.
 */
export function remarkRelay({
  mentions,
  media = false,
  files = false,
  notebook = false,
  breaks = false,
}: {
  mentions: string[];
  media?: boolean;
  files?: boolean;
  notebook?: boolean;
  breaks?: boolean;
}) {
  const names = mentions.length ? [...mentions, 'user'] : [];
  return (tree: MdNode) => {
    endBareUrls(tree);
    transform(tree, false, {
      names,
      media,
      files,
      breaks,
      notebook,
      definitions: media || files || notebook ? definitions(tree) : new Map(),
    });
  };
}

export const rehypePlugins: PluggableList = [
  [rehypeHighlight, { detect: false, ignoreMissing: true, plainText: ['mermaid', 'math', 'svg', 'relay-ui', 'relay-html'] }],
  rehypeCellLabels,
];

/**
 * Each body cell of a table named by its column's header (`data-label`): where a table is too wide for the file
 * browser, its rows go one under another, each cell under its column's name (`useStackedTables()`).
 */
export function rehypeCellLabels() {
  return (tree: HtmlNode) => labelCells(tree);
}

function labelCells(node: HtmlNode): void {
  if (node.tagName !== 'table') return node.children?.forEach(labelCells);
  const rows = (section: string) =>
    (node.children ?? []).filter((c) => c.tagName === section).flatMap((c) => (c.children ?? []).filter((r) => r.tagName === 'tr'));
  const cells = (row: HtmlNode) => (row.children ?? []).filter((c) => c.tagName === 'th' || c.tagName === 'td');
  const head = rows('thead')[0];
  const names = head ? cells(head).map((c) => textOf(c).trim()) : [];
  for (const row of rows('tbody'))
    cells(row).forEach((cell, i) => {
      if (names[i]) cell.properties = { ...cell.properties, dataLabel: names[i] };
    });
}

/** The few fields of an HTML syntax tree (hast) node used here. */
export interface HtmlNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: {
    className?: unknown;
    dataMedia?: unknown;
    dataFile?: unknown;
    dataAttachment?: unknown;
    dataLabel?: unknown;
    dataThreadId?: unknown;
  };
  children?: HtmlNode[];
}

export const textOf = (node: HtmlNode): string => (node.type === 'text' ? (node.value ?? '') : (node.children ?? []).map(textOf).join(''));

/** The processors made for each set of options, the latest few (a chat's members' names are among them). */
const processors = new Map<string, Processor>();
const PROCESSORS = 8;

/**
 * `text` read as react-markdown reads it for the chat, up to drawing it: its own steps (remark-parse; GFM, math and
 * `remarkRelay` with `options`; remark-rehype with HTML kept; `rehypePlugins`), the HTML syntax tree (hast) they
 * make. Throws where the parser fails (out of stack).
 */
export function readMarkdown(text: string, options: MarkdownOptions): Root {
  const key = JSON.stringify([options.mentions, options.media, options.files, options.notebook, options.breaks]);
  let processor = processors.get(key);
  if (!processor) {
    processor = unified()
      .use(remarkParse)
      .use(remarkGfm)
      .use(remarkMath)
      .use(remarkRelay, { ...options, mentions: [...options.mentions] })
      .use(remarkRehype, { allowDangerousHtml: true })
      .use(rehypePlugins) as unknown as Processor;
    processors.set(key, processor);
    if (processors.size > PROCESSORS) processors.delete(processors.keys().next().value!);
  }
  return processor.runSync(processor.parse(text), text) as unknown as Root;
}

/**
 * `tree` without the places in the text its nodes came from (`position`), which nothing draws: half the size to send
 * from the worker and to keep. Walked without recursion, however deep.
 */
export function forTransfer(tree: Root): Root {
  const stack: { position?: unknown; children?: unknown[] }[] = [tree];
  for (let node = stack.pop(); node; node = stack.pop()) {
    delete node.position;
    for (const child of (node.children ?? []) as typeof stack) stack.push(child);
  }
  return tree;
}
