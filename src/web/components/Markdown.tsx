import { createContext, memo, useContext, useEffect, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import ReactMarkdown, { type Components, type Options } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import { endBareUrls } from '../../shared/links';
import { remarkMath } from '../../shared/math';
import { fileName, isPlayable, localFilePath, localMediaPath } from '../../shared/media';
import { findMentions } from '../../shared/mentions';
import { checkDownload, checkLater, fileClicks, type DownloadState } from '../download';
import { filePreviewTarget } from '../appPreview';
import { useT } from '../i18n';
import { attachmentImage } from '../notebook';
import { DownloadIcon } from './icons';
import { LocalMedia, MediaPlayer } from './LocalMedia';
import { MathTex } from './MathTex';
import { MermaidBlock } from './Mermaid';

export { findMentions };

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

const rehypePlugins: Options['rehypePlugins'] = [
  [rehypeHighlight, { detect: false, ignoreMissing: true, plainText: ['mermaid', 'math', 'relay-ui', 'relay-html'] }],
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
interface HtmlNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: { className?: unknown; dataMedia?: unknown; dataFile?: unknown; dataAttachment?: unknown; dataLabel?: unknown };
  children?: HtmlNode[];
}

const textOf = (node: HtmlNode): string => (node.type === 'text' ? (node.value ?? '') : (node.children ?? []).map(textOf).join(''));

/** The source of a ```mermaid code block, given its <pre>. */
export function mermaidSource(pre: HtmlNode | undefined): string | undefined {
  const code = pre?.children?.find((c) => c.type === 'element');
  const classes = code?.tagName === 'code' ? code.properties?.className : undefined;
  return code && Array.isArray(classes) && classes.includes('language-mermaid') ? textOf(code) : undefined;
}

/**
 * The formula of a <code> of math (`src/shared/math.ts`), and whether it is displayed: one in a <pre>
 * (a block, or a ```math code block, as on GitHub) always is.
 */
export function mathSource(code: HtmlNode | undefined, inPre = false): { tex: string; display: boolean } | undefined {
  const classes = code?.tagName === 'code' ? code.properties?.className : undefined;
  if (!code || !Array.isArray(classes) || !classes.includes('language-math')) return undefined;
  return { tex: textOf(code).trim(), display: inPre || classes.includes('math-display') };
}

/** A paragraph that is one displayed formula and nothing else (`$$…$$` on a line of its own), given its <p>. */
export function displayMathOnly(p: HtmlNode | undefined): boolean {
  const parts = (p?.children ?? []).filter((c) => !(c.type === 'text' && !c.value?.trim()));
  return parts.length === 1 && mathSource(parts[0])?.display === true;
}

/** An unparsed ```relay-ui or ```relay-html code block left in Markdown text, given its <pre>. */
export function generativeUiFallbackSource(pre: HtmlNode | undefined): { kind: 'relay-ui' | 'relay-html'; code: string } | undefined {
  const code = pre?.children?.find((c) => c.type === 'element');
  const classes = code?.tagName === 'code' ? code.properties?.className : undefined;
  if (!code || !Array.isArray(classes)) return undefined;
  if (classes.includes('language-relay-ui')) return { kind: 'relay-ui', code: textOf(code) };
  if (classes.includes('language-relay-html')) return { kind: 'relay-html', code: textOf(code) };
  return undefined;
}

/**
 * What a card or canvas that could not be shown offers: asking to fix it, retrying the reply. Given by context,
 * not to the reply's components, as these change with every turn (Retry only while no one works): a change
 * of the components would mount every link and image of the reply anew, closing the players opened from them.
 */
const UiFallbackActions = createContext<{
  onFixUi?: (kind: 'relay-ui' | 'relay-html') => void;
  onRetryUi?: () => void;
}>({});

function GenerativeUiFallback({ kind, code }: { kind: 'relay-ui' | 'relay-html'; code: string }) {
  const { onFixUi, onRetryUi } = useContext(UiFallbackActions);
  const t = useT();
  const g = t.generativeUi;
  const [showRaw, setShowRaw] = useState(false);
  return (
    <section className="ui-card ui-card-display" role="note">
      <header className="ui-card-head">
        <div className="ui-card-titles">
          <h3 className="ui-card-title">{kind === 'relay-html' ? g.fallbackCanvasTitle : g.fallbackCardTitle}</h3>
          <p className="ui-card-sub">{g.fallbackHint}</p>
        </div>
        <div className="ui-card-tools">
          {onFixUi && (
            <button type="button" className="ghost small-button" onClick={() => onFixUi(kind)}>
              {g.askToFix}
            </button>
          )}
          {onRetryUi && (
            <button type="button" className="ghost small-button" onClick={onRetryUi}>
              {g.retryReply}
            </button>
          )}
          <button type="button" className="ghost small-button" onClick={() => setShowRaw((v) => !v)}>
            {showRaw ? g.hideRaw : g.showRaw}
          </button>
        </div>
      </header>
      {showRaw && <pre className="ui-plain-pre">{code}</pre>}
    </section>
  );
}

/** East Asian wide characters (CJK, kana, Hangul, full-width forms, emoji): about 1em each. */
const WIDE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6\p{Emoji_Presentation}]/u;

/** Roughly how wide `text` is on one line, in em: wide characters take 1em, the rest about half. */
export function textWidthEm(text: string): number {
  let em = 0;
  for (const ch of text) em += WIDE.test(ch) ? 1 : 0.55;
  return em;
}

/** Keep in step with `min-width` of `.markdown td.wrap` in styles.css. */
const CELL_WRAP_EM = 12;

/**
 * How a table cell is laid out, so that a wide table scrolls sideways instead of squeezing its columns
 * down to a letter per line: a short cell stays on one line ('one-line'); a longer one wraps, but no
 * narrower than CELL_WRAP_EM ('wrap').
 */
export function tableCellClass(text: string): 'one-line' | 'wrap' {
  return textWidthEm(text.trim()) <= CELL_WRAP_EM ? 'one-line' : 'wrap';
}

/**
 * A link to a file on this computer that a reply hands over: downloaded from this app's server. It
 * is checked first, so that a file the server cannot hand over says why instead of failing to
 * download. The link stays: a click checks again (the file may have been made since), and downloads
 * once it is there. `initial` is the state before the first check (for tests rendered on the server).
 * `playSrc`: where the media endpoint serves it, for a video or audio file, which a Play button then
 * plays under the link.
 */
export function FileLink({
  href,
  path,
  className,
  children,
  initial = 'unknown',
  onPreview,
  playSrc,
}: {
  href: string;
  path: string;
  className?: string;
  children: ReactNode;
  initial?: DownloadState;
  onPreview?: (path: string) => void;
  playSrc?: string;
}) {
  const t = useT();
  const [playing, setPlaying] = useState(false);
  const [playFailed, setPlayFailed] = useState(false);
  const player = useRef<HTMLMediaElement>(null);
  const playerId = useId();
  // The state belongs to one URL: another one (a reference definition still streaming in) starts over.
  const [checked, setChecked] = useState<{ href: string; state: DownloadState }>({ href, state: initial });
  const state = checked.href === href ? checked.state : 'unknown';
  // A file found missing closes its player, whose Hide button goes with Play.
  const checkedNow = (s: DownloadState) => {
    setChecked({ href, state: s });
    if (s === 'missing') setPlaying(false);
  };
  // checkedNow changes only with href (its state setters stay the same).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => checkLater(href, checkedNow), [href]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const click = useMemo(() => fileClicks(() => checkDownload(href), checkedNow), [href]);
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!click(state, e.currentTarget)) e.preventDefault();
  };
  const name = fileName(path);
  const togglePlay = () => {
    if (playing) {
      setPlaying(false);
      return;
    }
    setPlayFailed(false);
    flushSync(() => setPlaying(true));
    // Within the click itself, so that a browser that plays sound only on a gesture (Safari) plays it;
    // a refusal leaves the player's own play button.
    player.current?.play().catch(() => undefined);
  };

  return (
    <>
      <a
        href={href}
        className={className ? `${className} file-link` : 'file-link'}
        download={name}
        title={t.message.download(name)}
        onClick={onClick}
      >
        {children}
        <DownloadIcon size={14} />
      </a>
      {onPreview && filePreviewTarget(path) && (
        <button className="link-button reply-preview-button" type="button" onClick={() => onPreview(path)}>
          {t.appPreview.open}
        </button>
      )}
      {playSrc && state !== 'missing' && (
        <button
          className="link-button reply-play-button"
          type="button"
          aria-controls={playing ? playerId : undefined}
          aria-label={playing ? t.message.hidePlayerName(name) : t.message.playName(name)}
          onClick={togglePlay}
        >
          {playing ? t.message.hidePlayer : t.message.play}
        </button>
      )}
      {state === 'missing' && (
        <span className="media-missing file-missing" title={path}>
          {' '}
          {t.message.downloadMissing}
        </span>
      )}
      {playSrc && playing && state !== 'missing' && (
        <span className="reply-player" id={playerId}>
          {playFailed ? (
            <span className="media-missing" title={path}>
              {t.message.mediaCantPlay(path)}
            </span>
          ) : (
            <MediaPlayer ref={player} src={playSrc} path={path} title={name} onError={() => setPlayFailed(true)} />
          )}
        </span>
      )}
    </>
  );
}

function makeComponents(
  mediaBase: string | undefined,
  downloadBase: string | undefined,
  onPreview?: (path: string) => void,
  attachments?: ReadonlyMap<string, string>,
): Components {
  return {
    th: ({ node, ...props }) => <th {...props} className={tableCellClass(node ? textOf(node as HtmlNode) : '')} />,
    td: ({ node, ...props }) => <td {...props} className={tableCellClass(node ? textOf(node as HtmlNode) : '')} />,
    a: ({ node, href, className, children }) => {
      // Marked by remarkRelay (only with a download URL): its href would point into this app, or nowhere.
      const file = (node as HtmlNode | undefined)?.properties?.dataFile;
      return typeof file === 'string' && downloadBase ? (
        <FileLink
          href={`${downloadBase}?path=${encodeURIComponent(file)}`}
          path={file}
          className={className}
          onPreview={onPreview}
          playSrc={mediaBase && isPlayable(file) ? `${mediaBase}?path=${encodeURIComponent(file)}` : undefined}
        >
          {children}
        </FileLink>
      ) : href?.startsWith('#/') ? (
        // A place in this app (`#/settings/…`, as the doctor's steps link to): opened here, not in a new tab.
        <a href={href} className={className}>
          {children}
        </a>
      ) : (
        <a href={href} className={className} target="_blank" rel="noreferrer">
          {children}
        </a>
      );
    },
    // A formula on a line of its own is a block, as one written on lines of its own is.
    p: ({ node, children, ...props }) => (displayMathOnly(node as HtmlNode | undefined) ? <>{children}</> : <p {...props}>{children}</p>),
    code: ({ node, children, ...props }) => {
      const math = mathSource(node as HtmlNode | undefined);
      return math ? <MathTex tex={math.tex} display={math.display} /> : <code {...props}>{children}</code>;
    },
    pre: ({ node, children, ...props }) => {
      const mermaid = mermaidSource(node as HtmlNode | undefined);
      if (mermaid !== undefined) return <MermaidBlock code={mermaid} />;
      const math = mathSource(
        (node as HtmlNode | undefined)?.children?.find((c) => c.type === 'element'),
        true,
      );
      if (math) return <MathTex tex={math.tex} display />;
      const uiFallback = generativeUiFallbackSource(node as HtmlNode | undefined);
      if (uiFallback) return <GenerativeUiFallback kind={uiFallback.kind} code={uiFallback.code} />;
      return <pre {...props}>{children}</pre>;
    },
    // Only local media and the notebook cell's embedded raster images reach here.
    img: ({ node, alt }) => {
      const name = (node as HtmlNode | undefined)?.properties?.dataAttachment;
      if (attachments && typeof name === 'string') {
        const src = attachmentImage(attachments, name);
        return src ? <img src={src} alt={alt ?? ''} loading="lazy" /> : <span>{alt || name}</span>;
      }
      const path = (node as HtmlNode | undefined)?.properties?.dataMedia;
      return typeof path === 'string' && mediaBase ? (
        <LocalMedia src={`${mediaBase}?path=${encodeURIComponent(path)}`} path={path} alt={alt ?? ''} />
      ) : null;
    },
  };
}

/**
 * `mediaBase`: the URL that serves this message's images, videos and audio (`…/media`); without it, every
 * image is a link, and a link to a video or audio file has no Play button. `downloadBase`: the URL that serves the files its links point to (`…/download`);
 * without it, such a link stays as written. `breaks`: show each line break as it was typed (the user's
 * own messages), instead of joining the lines of a paragraph as Markdown does.
 */
export const Markdown = memo(function Markdown({
  text,
  mentions = [],
  mediaBase,
  downloadBase,
  onPreview,
  attachments,
  breaks = false,
  onFixUi,
  onRetryUi,
}: {
  text: string;
  mentions?: string[];
  mediaBase?: string;
  downloadBase?: string;
  onPreview?: (path: string) => void;
  attachments?: ReadonlyMap<string, string>;
  breaks?: boolean;
  onFixUi?: (kind: 'relay-ui' | 'relay-html') => void;
  onRetryUi?: () => void;
}) {
  // The same components for as long as these stay the same: a new one mounts what it renders anew.
  const components = useMemo(
    () => makeComponents(mediaBase, downloadBase, onPreview, attachments),
    [mediaBase, downloadBase, onPreview, attachments],
  );
  const actions = useMemo(() => ({ onFixUi, onRetryUi }), [onFixUi, onRetryUi]);
  return (
    <div className="markdown">
      <UiFallbackActions.Provider value={actions}>
        <ReactMarkdown
          remarkPlugins={[
            remarkGfm,
            remarkMath,
            [remarkRelay, { mentions, media: Boolean(mediaBase), files: Boolean(downloadBase), notebook: Boolean(attachments), breaks }],
          ]}
          rehypePlugins={rehypePlugins}
          components={components}
        >
          {text}
        </ReactMarkdown>
      </UiFallbackActions.Provider>
    </div>
  );
});
