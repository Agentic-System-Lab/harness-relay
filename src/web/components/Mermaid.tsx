import { useEffect, useState } from 'react';
import { downloadArtifactFile } from '../artifacts';
import { useT } from '../i18n';
import { useDarkTheme } from '../theme';
import { artifactFilename } from '../widget';
import { CopyButton } from './CopyButton';

type MermaidApi = (typeof import('mermaid'))['default'];

// Mermaid is large, so it is loaded the first time a diagram is shown.
let loading: Promise<MermaidApi> | undefined;
const loadMermaid = () => (loading ??= import('mermaid').then((m) => m.default));

/** Wait this long after the source last changed: a streaming diagram is drawn once it stops growing. */
const SETTLE_MS = 300;

let seq = 0;

/** Bounded LRU cache of rendered Mermaid SVGs so remounts and panel switches avoid re-parsing/re-rendering. */
const MAX_MERMAID_CACHE = 32;
const mermaidCache = new Map<string, { src: string; svg: string; width: number } | null>();
let lastMermaidInitKey = '';
let mermaidQueue: Promise<unknown> = Promise.resolve();

/**
 * The diagram as an <img> of its SVG. Agent output is untrusted, and an SVG shown as an image runs
 * no scripts and loads nothing from the network, whatever the diagram source says.
 */
export async function renderMermaidSvg(code: string, dark: boolean): Promise<{ src: string; svg: string; width: number } | undefined> {
  const fontFamily = getComputedStyle(document.documentElement).getPropertyValue('--font').trim() || '';
  const cacheKey = `${dark ? '1' : '0'}\u0000${fontFamily}\u0000${code}`;
  const cached = mermaidCache.get(cacheKey);
  if (cached !== undefined) {
    mermaidCache.delete(cacheKey);
    mermaidCache.set(cacheKey, cached);
    return cached ?? undefined;
  }
  const run = async (): Promise<{ src: string; svg: string; width: number } | undefined> => {
    const again = mermaidCache.get(cacheKey);
    if (again !== undefined) return again ?? undefined;
    const mermaid = await loadMermaid();
    const initKey = `${dark ? '1' : '0'}\u0000${fontFamily}`;
    if (lastMermaidInitKey !== initKey) {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        suppressErrorRendering: true,
        theme: dark ? 'dark' : 'default',
        fontFamily: fontFamily || undefined,
        // Forbid external-resource tags during Mermaid's live-DOM measurement pass so untrusted diagram
        // source cannot trigger outbound image/media/script fetches even before SVG serialization.
        dompurifyConfig: {
          FORBID_TAGS: ['img', 'image', 'iframe', 'video', 'audio', 'object', 'embed', 'link', 'source', 'script'],
        },
      });
      lastMermaidInitKey = initKey;
    }
    if (!(await mermaid.parse(code, { suppressErrors: true }))) {
      keepMermaidCache(cacheKey, null);
      return undefined;
    }
    const { svg } = await mermaid.render(`mermaid-${++seq}`, code);
    // Mermaid serialises as HTML; an SVG image must be well-formed XML. Give it its own size, too.
    const el = new DOMParser().parseFromString(svg, 'text/html').querySelector('svg');
    const box = el?.viewBox.baseVal;
    if (!el || !box?.width || !box.height) {
      keepMermaidCache(cacheKey, null);
      return undefined;
    }
    el.setAttribute('width', String(Math.ceil(box.width)));
    el.setAttribute('height', String(Math.ceil(box.height)));
    el.style.removeProperty('max-width');
    const xml = new XMLSerializer().serializeToString(el);
    const result = { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`, svg: xml, width: Math.ceil(box.width) };
    keepMermaidCache(cacheKey, result);
    return result;
  };
  const task = mermaidQueue.then(run, run);
  mermaidQueue = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}

function keepMermaidCache(key: string, value: { src: string; svg: string; width: number } | null): void {
  mermaidCache.delete(key);
  mermaidCache.set(key, value);
  while (mermaidCache.size > MAX_MERMAID_CACHE) {
    const oldest = mermaidCache.keys().next().value;
    if (oldest === undefined) break;
    mermaidCache.delete(oldest);
  }
}

type Drawn = { code: string; src: string; svg: string; width: number } | { code: string; failed: true };

/** A ```mermaid code block, drawn as a diagram (its source a click away). */
export function MermaidBlock({ code, onExpand }: { code: string; onExpand?: () => void }) {
  const t = useT();
  const g = t.generativeUi;
  // The page's theme: the system's, or the one chosen in Settings (theme.ts).
  const dark = useDarkTheme();
  const [drawn, setDrawn] = useState<Drawn>();
  const [source, setSource] = useState(false);
  const [actualSize, setActualSize] = useState(false);

  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      renderMermaidSvg(code, dark)
        .then((d) => live && setDrawn(d ? { code, ...d } : { code, failed: true }))
        .catch(() => live && setDrawn({ code, failed: true }));
    }, SETTLE_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [code, dark]);

  // Until the first drawing is ready (or when it cannot be drawn), the source is shown as before.
  const diagram = drawn && 'src' in drawn ? drawn : undefined;
  const failed = drawn && 'failed' in drawn && drawn.code === code;
  if (!diagram || failed) {
    return (
      <div className="mermaid-block">
        <pre>
          <code className="language-mermaid">{code}</code>
        </pre>
        {failed && <p className="mermaid-note">{t.message.diagramFailed}</p>}
      </div>
    );
  }

  return (
    <div className="mermaid-block">
      <div className="mermaid-bar">
        <button type="button" className="mermaid-action" onClick={() => setSource((s) => !s)} aria-pressed={source}>
          {source ? t.message.diagram : t.message.diagramSource}
        </button>
        <CopyButton text={() => code} className="mermaid-action" />
        <button
          type="button"
          className="mermaid-action"
          onClick={() => downloadArtifactFile(artifactFilename(t.message.diagram, 'svg'), diagram.svg, 'image/svg+xml;charset=utf-8')}
        >
          {g.download}
        </button>
        {onExpand && (
          <button type="button" className="mermaid-action" onClick={onExpand}>
            {g.expandPanel}
          </button>
        )}
      </div>
      {source ? (
        <pre>
          <code className="language-mermaid">{code}</code>
        </pre>
      ) : (
        <div className={`mermaid-view ${actualSize ? 'actual' : ''}`}>
          <button
            type="button"
            className="mermaid-zoom"
            title={actualSize ? t.message.diagramFit : t.message.diagramActual}
            aria-pressed={actualSize}
            onClick={() => setActualSize((a) => !a)}
          >
            <img src={diagram.src} width={diagram.width} alt={t.message.diagram} />
          </button>
        </div>
      )}
    </div>
  );
}
