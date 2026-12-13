import {
  Component,
  Fragment,
  createContext,
  memo,
  useContext,
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import type { Root } from 'hast';
import { toJsxRuntime, type Components as JsxComponents, type Jsx } from 'hast-util-to-jsx-runtime';
import { urlAttributes } from 'html-url-attributes';
import { flushSync } from 'react-dom';
import { jsx, jsxs } from 'react/jsx-runtime';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { visit } from 'unist-util-visit';
import { remarkMath } from '../../shared/math';
import { fileName, isPlayable } from '../../shared/media';
import { findMentions } from '../../shared/mentions';
import { checkDownload, checkLater, fileClicks, type DownloadState } from '../download';
import { filePreviewTarget } from '../appPreview';
import { useT } from '../i18n';
import { attachmentImage } from '../notebook';
import { markdownGate, type MarkdownOptions } from '../markdownGate';
import { rehypePlugins, remarkRelay, textOf, type HtmlNode } from '../markdownPlugins';
import { DownloadIcon } from './icons';
import { LocalMedia, MediaPlayer } from './LocalMedia';
import { MathTex } from './MathTex';
import { MermaidBlock } from './Mermaid';

export { findMentions };
export { rehypeCellLabels, remarkRelay } from '../markdownPlugins';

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

/** What draws each kind of element of a message (react-markdown's `components`), for both ways a text is read. */
export function makeComponents(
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
  mentions = NO_NAMES,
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
  const names = mentions.join('\u0000');
  const options = useMemo<MarkdownOptions>(
    () => ({ mentions, media: Boolean(mediaBase), files: Boolean(downloadBase), notebook: Boolean(attachments), breaks }),
    // The names as text: a caller may pass a new list of the same names on every render.
    [names, mediaBase, downloadBase, attachments, breaks],
  );
  const shown = useShownText(text, options);
  if (shown.as === 'plain') return <PlainText text={text} note />;
  if (shown.as === 'waiting') return <PlainText text={text} waiting />;
  return (
    <ShownOrPlain text={shown.text} options={options}>
      <div className="markdown">
        <UiFallbackActions.Provider value={actions}>
          {shown.as === 'tree' ? (
            <DrawnTree tree={shown.tree} components={components} />
          ) : (
            <ReactMarkdown
              remarkPlugins={[remarkGfm, remarkMath, [remarkRelay, options]]}
              rehypePlugins={rehypePlugins}
              components={components}
            >
              {shown.text}
            </ReactMarkdown>
          )}
        </UiFallbackActions.Provider>
      </div>
    </ShownOrPlain>
  );
});

const NO_NAMES: string[] = [];

/**
 * The tree a worker read a long text into (`markdownGate.ts`) as React elements: react-markdown's own last step (its
 * `post()`, react-markdown 10), with the options the chat gives it (HTML kept as text, URLs made safe by its
 * `defaultUrlTransform`, every element allowed). Linear in the tree's size; changes the tree as react-markdown does,
 * the same each time, so a tree kept is drawn again as it was. `test/markdown.test.ts` holds it to what react-markdown
 * draws of the same text.
 */
export function drawTree(tree: Root, components: Components): ReactElement {
  visit(tree, (node, index, parent) => {
    if (node.type === 'raw' && parent && typeof index === 'number') {
      parent.children[index] = { type: 'text', value: node.value };
      return index;
    }
    if (node.type === 'element') {
      for (const key in urlAttributes) {
        if (Object.hasOwn(urlAttributes, key) && Object.hasOwn(node.properties, key)) {
          const test = urlAttributes[key];
          if (test === null || test!.includes(node.tagName)) {
            node.properties[key] = defaultUrlTransform(String(node.properties[key] || ''));
          }
        }
      }
    }
    return undefined;
  });
  return toJsxRuntime(tree, {
    Fragment,
    components: components as Partial<JsxComponents>,
    ignoreInvalidStyle: true,
    jsx: jsx as Jsx,
    jsxs: jsxs as Jsx,
    passKeys: true,
    passNode: true,
  });
}

/** `drawTree()` once for each tree and set of components. */
const DrawnTree = memo(function DrawnTree({ tree, components }: { tree: Root; components: Components }) {
  return useMemo(() => drawTree(tree, components), [tree, components]);
});

type Shown = { as: 'direct'; text: string } | { as: 'tree'; text: string; tree: Root } | { as: 'plain' } | { as: 'waiting' };

/**
 * What a Markdown text is shown as (`markdownGate.ts`): a short one read at once; a long one drawn from the tree a
 * worker read it into; plain text past its limit. While a long one waits for its tree, what this message showed last
 * (a reply streaming in, the tree of the text before), else the text as it is.
 */
function useShownText(text: string, options: MarkdownOptions): Shown {
  const gate = markdownGate();
  const owner = useId();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  // What this message showed last, and the number of the check it came from: a later check's result replaces it.
  const last = useRef<{ text: string; options: MarkdownOptions; shown: 'direct' | Root; check: number } | undefined>(undefined);
  const checks = useRef(0);
  const known = gate ? gate.shown(text, options) : 'direct';
  const keep = (next: { text: string; options: MarkdownOptions; shown: 'direct' | Root; check: number }) => {
    const before = last.current;
    // A tree no longer shown here (the reply has grown since): not kept for long.
    if (gate && before && typeof before.shown === 'object' && before.shown !== next.shown) gate.drop(before.text, before.options);
    last.current = next;
  };
  useEffect(() => {
    if (!gate || known) return;
    const check = ++checks.current;
    void gate.check(text, options, owner).then((v) => {
      if (!v || check < (last.current?.check ?? 0)) return;
      if (v !== 'plain') keep({ text, options, shown: v, check });
      // A text before this one (a reply streaming in) shows while this one waits; plain only once it is this one.
      if (v !== 'plain' || check === checks.current) redraw();
    });
    return () => gate.release(owner);
  }, [gate, text, known, options, owner]);
  if (known === 'plain') return { as: 'plain' };
  if (known) {
    if (last.current?.shown !== known || last.current.text !== text) keep({ text, options, shown: known, check: checks.current });
    return known === 'direct' ? { as: 'direct', text } : { as: 'tree', text, tree: known };
  }
  const shown = last.current;
  if (!shown) return { as: 'waiting' };
  return shown.shown === 'direct' ? { as: 'direct', text: shown.text } : { as: 'tree', text: shown.text, tree: shown.shown };
}

/** A run without spaces longer than this many characters gets places to break the line in it (`breakablePieces()`). */
const LONG_RUN = 100;

/** How many characters of a long run go between two places to break the line. */
const PIECE = 20;

/**
 * `text` in pieces, to be shown with a place to break the line between them (`<wbr>`): every `PIECE` characters of a
 * run without spaces longer than `LONG_RUN`. Chromium lays out a long run in quadratic time (2.6 s for 90 KB on a
 * laptop, 20 ms in pieces); short pieces also fill each line. Ordinary words and links are shorter, and never break
 * in the middle but where a line cannot hold them.
 */
export function breakablePieces(text: string): string[] {
  const pieces: string[] = [];
  let from = 0;
  for (const run of text.matchAll(new RegExp(`\\S{${LONG_RUN + 1},}`, 'g'))) {
    const end = run.index + run[0].length;
    for (let at = run.index + PIECE; at < end; at += PIECE) {
      pieces.push(text.slice(from, at));
      from = at;
    }
  }
  pieces.push(text.slice(from));
  return pieces;
}

/** A text shown as it is, its line breaks kept: one too complex to show as Markdown says so (`note`). */
function PlainText({ text, note = false, waiting = false }: { text: string; note?: boolean; waiting?: boolean }) {
  const t = useT();
  const pieces = useMemo(() => breakablePieces(text), [text]);
  return (
    <div className={`markdown markdown-plain${waiting ? ' markdown-waiting' : ''}`}>
      <p className="markdown-plain-text">
        {pieces.map((piece, i) => (
          <Fragment key={i}>
            {i > 0 && <wbr />}
            {piece}
          </Fragment>
        ))}
      </p>
      {note && <p className="markdown-plain-note">{t.message.markdownPlain}</p>}
    </div>
  );
}

/**
 * Its children, or `text` as plain text once drawing them failed: the parser, or the drawing of a deep tree, runs out
 * of stack on some text, however short (`markdownGate.ts` then keeps it plain, and draws it no more).
 */
class ShownOrPlain extends Component<{ text: string; options: MarkdownOptions; children: ReactNode }, { text: string; failed: boolean }> {
  state = { text: this.props.text, failed: false };

  static getDerivedStateFromProps(props: { text: string }, state: { text: string; failed: boolean }) {
    return props.text === state.text ? null : { text: props.text, failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    markdownGate()?.markPlain(this.props.text, this.props.options);
  }

  render() {
    return this.state.failed ? <PlainText text={this.props.text} note /> : this.props.children;
  }
}
