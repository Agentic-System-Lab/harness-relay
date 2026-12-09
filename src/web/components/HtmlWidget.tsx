import { useEffect, useMemo, useRef, useState } from 'react';
import '../generativeUi.css';
import type { HtmlWidgetPart } from '../../shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import { useDarkTheme } from '../theme';
import { parseWidgetBridgeMessage, prepareWidgetHtml, type WidgetThemeTokens } from '../widget';
import { CopyButton } from './CopyButton';
import { DialogClose } from './DialogShell';
import { PanelDivider } from './PanelDivider';
import { useDialog } from './useDialog';

function readThemeTokens(dark: boolean): WidgetThemeTokens {
  const cs = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  return {
    theme: dark ? 'dark' : 'light',
    bg: v('--bg', dark ? '#212121' : '#ffffff'),
    surface: v('--surface', dark ? '#2b2b2d' : '#f4f4f5'),
    border: v('--border', dark ? '#3a3a3d' : '#e4e4e7'),
    text: v('--text', dark ? '#ececec' : '#18181b'),
    muted: v('--muted', dark ? '#a1a1aa' : '#71717a'),
    primary: v('--primary', dark ? '#ececec' : '#18181b'),
    primaryContrast: v('--primary-contrast', dark ? '#18181b' : '#ffffff'),
    info: v('--info', dark ? '#60a5fa' : '#2563eb'),
    ok: v('--ok', dark ? '#4ade80' : '#16a34a'),
    warn: v('--warn', dark ? '#fbbf24' : '#d97706'),
    danger: v('--danger', dark ? '#f87171' : '#dc2626'),
    font: v('--font', 'ui-sans-serif, sans-serif'),
    mono: v('--mono', 'ui-monospace, monospace'),
  };
}

export interface ExpandedWidget {
  title: string;
  html: string;
}

/**
 * Sandboxed HTML interactive canvas (`relay-html` or file-backed `.html`): runs in an opaque-origin
 * `<iframe sandbox="allow-scripts" srcdoc>` with an immutable zero-network CSP and live theme sync.
 */
export function HtmlWidgetCard({
  part,
  convId,
  messageId,
  onPrefill,
  onExpand,
  onPreviewFile,
}: {
  part: HtmlWidgetPart;
  convId: string;
  messageId: string;
  onPrefill?: (text: string) => void;
  onExpand?: (widget: ExpandedWidget) => void;
  onPreviewFile?: (path: string) => void;
}) {
  const t = useT();
  const g = t.generativeUi;
  const dark = useDarkTheme();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const channelId = useMemo(() => `w_${messageId}_${part.id}_${Math.random().toString(36).slice(2, 8)}`, [messageId, part.id]);
  const [loadedHtml, setLoadedHtml] = useState<string | undefined>(part.html);
  const [loadError, setLoadError] = useState('');
  const [height, setHeight] = useState(280);
  const [showCode, setShowCode] = useState(false);
  const [proposed, setProposed] = useState<string | null>(null);

  useEffect(() => {
    setLoadError('');
    if (part.html) {
      setLoadedHtml(part.html);
      return;
    }
    if (!part.file) return;
    let live = true;
    api
      .widgetFile(convId, messageId, part.file)
      .then((res) => live && setLoadedHtml(res.html))
      .catch((e: Error) => live && setLoadError(e.message));
    return () => {
      live = false;
    };
  }, [convId, messageId, part.html, part.file]);

  const initialTokens = useMemo(() => readThemeTokens(dark), []);
  const srcdoc = useMemo(
    () => (loadedHtml ? prepareWidgetHtml(loadedHtml, channelId, initialTokens) : undefined),
    [loadedHtml, channelId, initialTokens],
  );

  // Sync light/dark theme changes live into the sandboxed iframe.
  useEffect(() => {
    const win = frameRef.current?.contentWindow;
    if (!win) return;
    win.postMessage({ type: 'relay-widget-theme', channel: channelId, tokens: readThemeTokens(dark) }, '*');
  }, [dark, channelId, srcdoc]);

  // Listen to height, prefill, and proposeAnswer messages only from this exact sandboxed iframe + channelId.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== 'null' || e.source !== frameRef.current?.contentWindow) return;
      const msg = parseWidgetBridgeMessage(e.data, channelId);
      if (!msg) return;
      if (msg.type === 'relay-widget-height') setHeight(Math.min(560, Math.max(140, msg.height)));
      else if (msg.type === 'relay-widget-prefill') onPrefill?.(msg.text);
      else if (msg.type === 'relay-widget-propose') setProposed(msg.summary);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [channelId, onPrefill]);

  const title = part.title ?? g.canvasTitle;

  return (
    <section className="ui-card ui-widget-card" aria-label={title}>
      <header className="ui-card-head">
        <div className="ui-card-titles">
          <h3 className="ui-card-title">{title}</h3>
          {part.summary && <p className="ui-card-sub">{part.summary}</p>}
        </div>
        <div className="ui-card-tools">
          {loadedHtml && (
            <>
              <button type="button" className="ghost small-button" onClick={() => setShowCode((s) => !s)}>
                {showCode ? g.interactiveView : g.viewCode}
              </button>
              <CopyButton text={() => loadedHtml} className="ghost small-button" />
              {onExpand && (
                <button type="button" className="ghost small-button" onClick={() => onExpand({ title, html: loadedHtml })}>
                  {g.expandPanel}
                </button>
              )}
            </>
          )}
          {part.file && onPreviewFile && (
            <button type="button" className="ghost small-button" onClick={() => onPreviewFile(part.file!)}>
              {t.appPreview.open}
            </button>
          )}
        </div>
      </header>

      {loadError ? (
        <p className="error-line">{loadError}</p>
      ) : showCode && loadedHtml ? (
        <pre className="ui-plain-pre">{loadedHtml}</pre>
      ) : srcdoc ? (
        <iframe
          ref={frameRef}
          className="ui-widget-frame"
          style={{ height }}
          sandbox="allow-scripts"
          title={title}
          srcDoc={srcdoc}
          onLoad={() =>
            frameRef.current?.contentWindow?.postMessage(
              { type: 'relay-widget-theme', channel: channelId, tokens: readThemeTokens(dark) },
              '*',
            )
          }
        />
      ) : (
        <div className="ui-skel-row" style={{ height: 180 }} />
      )}

      {proposed && (
        <div className="ui-widget-propose">
          <span>
            <strong>{g.proposedFollowUp}</strong> {proposed}
          </span>
          <div className="ui-card-tools">
            <button
              type="button"
              className="primary small-button"
              onClick={() => {
                onPrefill?.(proposed);
                setProposed(null);
              }}
            >
              {g.fillComposer}
            </button>
            <button type="button" className="ghost small-button" onClick={() => setProposed(null)}>
              {t.common.cancel}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Side-panel view for an expanded `relay-html` canvas: an `.app-preview` panel in the app preview's place,
 * with its width (`--preview-w`) and divider; on a narrow screen it covers the chat, as a dialog, as the
 * other panels there do.
 */
export function HtmlWidgetPanel({
  widget,
  onPrefill,
  onResize,
  onClose,
}: {
  widget: ExpandedWidget;
  onPrefill?: (text: string) => void;
  onResize?: (width: number | undefined, final: boolean) => void;
  onClose: () => void;
}) {
  const t = useT();
  const g = t.generativeUi;
  const dark = useDarkTheme();
  const panelRef = useRef<HTMLElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const channelId = useMemo(() => `wp_${Math.random().toString(36).slice(2, 10)}`, [widget.html]);
  const initialTokens = useMemo(() => readThemeTokens(dark), []);
  const srcdoc = useMemo(() => prepareWidgetHtml(widget.html, channelId, initialTokens), [widget.html, channelId, initialTokens]);
  const [proposed, setProposed] = useState<string | null>(null);
  // On a narrow screen the panel covers the chat, as a dialog.
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width: 1100px)').matches);
  useEffect(() => {
    const media = matchMedia('(max-width: 1100px)');
    const changed = () => setNarrow(media.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  useDialog(panelRef, onClose, narrow);

  useEffect(() => {
    setProposed(null);
  }, [widget.html]);

  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage({ type: 'relay-widget-theme', channel: channelId, tokens: readThemeTokens(dark) }, '*');
  }, [dark, channelId, srcdoc]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== 'null' || e.source !== frameRef.current?.contentWindow) return;
      const msg = parseWidgetBridgeMessage(e.data, channelId);
      if (!msg) return;
      if (msg.type === 'relay-widget-prefill') onPrefill?.(msg.text);
      else if (msg.type === 'relay-widget-propose') setProposed(msg.summary);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [channelId, onPrefill]);

  return (
    <>
      {!narrow && onResize && (
        <PanelDivider panel={panelRef} onResize={onResize} label={t.appPreview.resize} title={t.appPreview.resizeTitle} />
      )}
      <aside
        ref={panelRef}
        className="app-preview ui-widget-panel"
        role={narrow ? 'dialog' : 'region'}
        aria-modal={narrow || undefined}
        aria-label={widget.title}
        tabIndex={-1}
      >
        <header className="ui-widget-panel-head">
          <strong className="ellipsis">{widget.title}</strong>
          <DialogClose onClick={onClose} />
        </header>
        <div className="ui-widget-panel-body">
          {srcdoc && (
            <iframe
              ref={frameRef}
              className="ui-widget-frame"
              sandbox="allow-scripts"
              title={widget.title}
              srcDoc={srcdoc}
              onLoad={() =>
                frameRef.current?.contentWindow?.postMessage(
                  { type: 'relay-widget-theme', channel: channelId, tokens: readThemeTokens(dark) },
                  '*',
                )
              }
            />
          )}
        </div>
        {proposed && (
          <div className="ui-widget-propose">
            <span>
              <strong>{g.proposedFollowUp}</strong> {proposed}
            </span>
            <div className="ui-card-tools">
              <button
                type="button"
                className="primary small-button"
                onClick={() => {
                  onPrefill?.(proposed);
                  setProposed(null);
                }}
              >
                {g.fillComposer}
              </button>
              <button type="button" className="ghost small-button" onClick={() => setProposed(null)}>
                {t.common.cancel}
              </button>
            </div>
          </div>
        )}
      </aside>
    </>
  );
}
