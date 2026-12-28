import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import '../generativeUi.css';
import type { AgentConfig, HtmlWidgetPart } from '../../shared/types';
import { api, type AttachmentUpload } from '../api';
import {
  ARTIFACT_VIEWPORTS,
  downloadArtifactFile,
  downloadSvgAsPng,
  normalizeSvgSource,
  stepZoom,
  svgDataUrl,
  type ArtifactViewport,
  type ConversationArtifacts,
} from '../artifacts';
import { dialogsHeld, dialogsOpen } from '../dialogs';
import { lineCount } from '../files';
import { useT } from '../i18n';
import { useDarkTheme } from '../theme';
import { providerColor } from '../util';
import { insertTranscript } from '../voice';
import {
  annotateEscapeAction,
  annotationScreenshotUpload,
  artifactAnnotationDraft,
  artifactEditDraft,
  artifactFilename,
  parseAnnotationScreenshot,
  parseWidgetBridgeMessage,
  prepareWidgetHtml,
  recordWidgetError,
  widgetErrorDraft,
  type WidgetErrorItem,
  type WidgetRegionSelection,
  type WidgetThemeTokens,
} from '../widget';
import { CodeView } from './CodeView';
import { CopyButton } from './CopyButton';
import { DialogClose } from './DialogShell';
import { renderMermaidSvg } from './Mermaid';
import { PanelDivider } from './PanelDivider';
import { useDialog } from './useDialog';
import { VoiceButton } from './VoiceInput';

/** Renders a cropped PNG snapshot of an SVG/Mermaid diagram with the user's blue selection highlight. */
async function captureDiagramRegionScreenshot(dataUrl: string, sel: WidgetRegionSelection, bg: string): Promise<string | undefined> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return undefined;
  return new Promise((resolve) => {
    const img = new Image();
    const timer = window.setTimeout(() => resolve(undefined), 1500);
    const finish = (v: string | undefined) => {
      window.clearTimeout(timer);
      resolve(v);
    };
    img.onload = () => {
      try {
        const natW = Math.max(1, img.naturalWidth || sel.viewportWidth || 640);
        const natH = Math.max(1, img.naturalHeight || sel.viewportHeight || 360);
        const rx = (sel.x / 100) * natW;
        const ry = (sel.y / 100) * natH;
        const rw = Math.max(2, (sel.width / 100) * natW);
        const rh = Math.max(2, (sel.height / 100) * natH);
        const pad = Math.max(28, Math.min(72, Math.round(Math.max(rw, rh) * 0.3)));
        let cx = Math.max(0, Math.floor(rx - pad));
        let cy = Math.max(0, Math.floor(ry - pad));
        let cx2 = Math.min(natW, Math.ceil(rx + rw + pad));
        let cy2 = Math.min(natH, Math.ceil(ry + rh + pad));
        const minW = Math.min(natW, 320);
        const minH = Math.min(natH, 160);
        if (cx2 - cx < minW) {
          const mid = (cx + cx2) / 2;
          cx = Math.max(0, Math.floor(mid - minW / 2));
          cx2 = Math.min(natW, cx + minW);
          cx = Math.max(0, cx2 - minW);
        }
        if (cy2 - cy < minH) {
          const mid = (cy + cy2) / 2;
          cy = Math.max(0, Math.floor(mid - minH / 2));
          cy2 = Math.min(natH, cy + minH);
          cy = Math.max(0, cy2 - minH);
        }
        const cw = Math.max(2, cx2 - cx);
        const ch = Math.max(2, cy2 - cy);
        const scale = Math.min(2, 960 / cw, 640 / ch);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(2, Math.round(cw * scale));
        canvas.height = Math.max(2, Math.round(ch * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return finish(undefined);
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, cx, cy, cw, ch, 0, 0, canvas.width, canvas.height);
        const bx = (rx - cx) * scale;
        const by = (ry - cy) * scale;
        const bw = Math.max(2, rw * scale);
        const bh = Math.max(2, rh * scale);
        ctx.fillStyle = 'rgba(37, 99, 235, 0.14)';
        ctx.fillRect(bx, by, bw, bh);
        ctx.lineWidth = Math.max(2, Math.round(2 * scale));
        ctx.strokeStyle = '#2563eb';
        ctx.strokeRect(bx, by, bw, bh);
        finish(parseAnnotationScreenshot(canvas.toDataURL('image/png')));
      } catch {
        finish(undefined);
      }
    };
    img.onerror = () => finish(undefined);
    img.src = dataUrl;
  });
}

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

const editStorageKey = (convId: string) => `relay:artifact-edits:${convId}`;

function loadEdits(convId: string): Record<string, string> {
  try {
    const raw = sessionStorage.getItem(editStorageKey(convId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function saveEdits(convId: string, edits: Record<string, string>): void {
  try {
    if (Object.keys(edits).length === 0) sessionStorage.removeItem(editStorageKey(convId));
    else sessionStorage.setItem(editStorageKey(convId), JSON.stringify(edits));
  } catch {
    /* ignore storage quota / private mode failures */
  }
}

/**
 * Sandboxed HTML interactive canvas (`relay-html` or file-backed `.html`): runs in an opaque-origin
 * `<iframe sandbox="allow-scripts" srcdoc>` with an immutable zero-network CSP, live theme sync,
 * runtime/CSP error capture, reload, syntax-highlighted code view, and download.
 */
export function HtmlWidgetCard({
  part,
  convId,
  messageId,
  agentName,
  versionInfo,
  onPrefill,
  onExpand,
  onPreviewFile,
}: {
  part: HtmlWidgetPart;
  convId: string;
  messageId: string;
  agentName?: string;
  versionInfo?: { version: number; total: number };
  onPrefill?: (text: string) => void;
  onExpand?: () => void;
  onPreviewFile?: (path: string) => void;
}) {
  const t = useT();
  const g = t.generativeUi;
  const dark = useDarkTheme();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [reloadSeq, setReloadSeq] = useState(0);
  const channelId = useMemo(
    () => `w_${messageId}_${part.id}_${reloadSeq}_${Math.random().toString(36).slice(2, 8)}`,
    [messageId, part.id, reloadSeq],
  );
  const [loadedHtml, setLoadedHtml] = useState<string | undefined>(part.html);
  const [loadError, setLoadError] = useState('');
  const [height, setHeight] = useState(280);
  const [showCode, setShowCode] = useState(false);
  const [proposed, setProposed] = useState<string | null>(null);
  const [problems, setProblems] = useState<WidgetErrorItem[]>([]);

  useEffect(() => {
    setLoadError('');
    setProblems([]);
    setProposed(null);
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

  // Listen to height, prefill, proposeAnswer, and bounded error messages only from this exact iframe + channelId.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== 'null' || e.source !== frameRef.current?.contentWindow) return;
      const msg = parseWidgetBridgeMessage(e.data, channelId);
      if (!msg) return;
      if (msg.type === 'relay-widget-height') setHeight(Math.min(560, Math.max(140, msg.height)));
      else if (msg.type === 'relay-widget-prefill') onPrefill?.(msg.text);
      else if (msg.type === 'relay-widget-propose') setProposed(msg.summary);
      else if (msg.type === 'relay-widget-error') setProblems((old) => recordWidgetError(old, { message: msg.message, kind: msg.kind }));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [channelId, onPrefill]);

  const title = part.title ?? g.canvasTitle;
  const reload = () => {
    setProblems([]);
    setProposed(null);
    setReloadSeq((n) => n + 1);
  };

  return (
    <section className="ui-card ui-widget-card" aria-label={title}>
      <header className="ui-card-head">
        <div className="ui-card-titles">
          <div className="ui-widget-title-row">
            <h3 className="ui-card-title">{title}</h3>
            {versionInfo && versionInfo.total > 1 && <span className="ui-status-chip muted">{g.versionShort(versionInfo.version)}</span>}
          </div>
          {part.summary && <p className="ui-card-sub">{part.summary}</p>}
        </div>
        <div className="ui-card-tools">
          {loadedHtml && (
            <>
              <button type="button" className="ghost small-button" onClick={() => setShowCode((s) => !s)}>
                {showCode ? g.interactiveView : g.viewCode}
              </button>
              {!showCode && (
                <button type="button" className="ghost small-button" onClick={reload}>
                  {g.reload}
                </button>
              )}
              <CopyButton text={() => loadedHtml} className="ghost small-button" />
              <button
                type="button"
                className="ghost small-button"
                onClick={() => downloadArtifactFile(artifactFilename(title, 'html'), loadedHtml, 'text/html;charset=utf-8')}
              >
                {g.download}
              </button>
              {onExpand && (
                <button type="button" className="ghost small-button" onClick={onExpand}>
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
        <div className="ui-code-wrap">
          <CodeView text={loadedHtml} language="html" />
        </div>
      ) : srcdoc ? (
        <iframe
          key={reloadSeq}
          ref={frameRef}
          className="ui-widget-frame"
          style={{ height }}
          sandbox="allow-scripts"
          allow="camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; usb 'none'; payment 'none'"
          referrerPolicy="no-referrer"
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

      {problems.length > 0 && (
        <WidgetProblemsBar
          title={title}
          problems={problems}
          agentName={agentName}
          onFix={onPrefill ? () => onPrefill(widgetErrorDraft(g.canvasErrorHeading, title, problems, agentName)) : undefined}
        />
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

function WidgetProblemsBar({
  title,
  problems,
  agentName,
  onFix,
}: {
  title: string;
  problems: readonly WidgetErrorItem[];
  agentName?: string;
  onFix?: () => void;
}) {
  const g = useT().generativeUi;
  const hasCsp = problems.some((p) => p.kind === 'csp');
  return (
    <div className="ui-widget-problems" role="alert" aria-label={`${title} · ${g.canvasErrors(problems.length)}`}>
      <div className="ui-widget-problems-head">
        <strong>{g.canvasErrors(problems.length)}</strong>
        {onFix && (
          <button type="button" className="ghost small-button" onClick={onFix}>
            {agentName ? g.askMemberFix(agentName) : g.askToFix}
          </button>
        )}
      </div>
      {hasCsp && <p className="muted small ui-widget-csp-note">{g.cspOfflineNote}</p>}
      <ul className="ui-widget-problems-list" role="log">
        {problems.map((err) => (
          <li key={err.message}>{err.message}</li>
        ))}
      </ul>
    </div>
  );
}

/** Toggleable Harness Relay `@Member` chips shared by Region Annotation and Manual Edit handoff. */
export function MemberTagPicker({
  agents,
  selected,
  onToggle,
}: {
  agents: readonly AgentConfig[];
  selected: readonly string[];
  onToggle: (name: string) => void;
}) {
  const g = useT().generativeUi;
  if (!agents.length) return null;
  return (
    <div className="ui-member-picker" role="group" aria-label={g.tagMembers}>
      <span className="muted small">{g.tagMembersLabel}</span>
      <div className="ui-member-chips">
        {agents.map((a) => {
          const on = selected.includes(a.name);
          return (
            <button
              key={a.id}
              type="button"
              className={`ui-member-chip ${on ? 'on' : ''}`}
              aria-pressed={on}
              onClick={() => onToggle(a.name)}
            >
              <span className="ui-member-dot" style={{ background: providerColor(a.provider) }} aria-hidden="true" />@{a.name}
            </button>
          );
        })}
      </div>
      {selected.length === 0 && <span className="muted small">{g.wholeTeamHint}</span>}
    </div>
  );
}

/**
 * Unified side-panel view for conversation artifacts (`relay-html`, `svg`, and `mermaid`):
 * an `.app-preview` panel in the app preview's place, with its width (`--preview-w`) and divider;
 * on a narrow screen it covers the chat, as a dialog, as the other panels there do.
 *
 * Provides Preview/Code/Edit modes (live manual editing with reset & team handoff), pinpoint
 * element/region selection with `@Member` tagging, version history (`v1` / `v2` / …), multi-artifact
 * switching, responsive viewport widths (Fit / Tablet / Phone), diagram zoom, reload, copy,
 * download (HTML/SVG/PNG), native fullscreen, and runtime error feedback.
 */
export function HtmlWidgetPanel({
  convId,
  artifacts,
  activeKey,
  agents = [],
  latestReplyId,
  onSelectKey,
  onPrefill,
  onSendMessage,
  onMemberRequested,
  onPreviewFile,
  onResize,
  onClose,
}: {
  convId: string;
  artifacts: ConversationArtifacts;
  activeKey: string;
  agents?: readonly AgentConfig[];
  /** Newest finished agent reply ID: reloads file-backed HTML artifacts when a member finishes editing. */
  latestReplyId?: string;
  onSelectKey: (key: string) => void;
  onPrefill?: (text: string) => void;
  onSendMessage?: (text: string, attachments?: AttachmentUpload[]) => Promise<boolean>;
  /** Called once a region tag or manual edit is sent to members so the side panel follows the next update. */
  onMemberRequested?: (kind: 'html' | 'svg' | 'mermaid', afterKey: string) => void;
  onPreviewFile?: (messageId: string, path: string) => void;
  onResize?: (width: number | undefined, final: boolean) => void;
  onClose: () => void;
}) {
  const t = useT();
  const g = t.generativeUi;
  const dark = useDarkTheme();
  const panelRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const diagramWrapRef = useRef<HTMLDivElement>(null);
  const annotInputRef = useRef<HTMLInputElement>(null);
  const diagramShotSeq = useRef(0);

  const active = artifacts.byKey.get(activeKey) ?? artifacts.groups[artifacts.groups.length - 1]?.latest;
  const group = active ? artifacts.byGroup.get(active.groupKey) : undefined;

  const [view, setView] = useState<'preview' | 'code' | 'edit'>('preview');
  const [viewport, setViewport] = useState<ArtifactViewport>('fit');
  const [zoom, setZoom] = useState(100);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [loadedHtml, setLoadedHtml] = useState<string | undefined>(active?.kind === 'html' ? active.code : undefined);
  const [loadError, setLoadError] = useState('');
  const [proposed, setProposed] = useState<string | null>(null);
  const [problems, setProblems] = useState<WidgetErrorItem[]>([]);
  const [mermaidRendered, setMermaidRendered] = useState<{ code: string; src: string; svg: string; width: number } | null>(null);
  const [mermaidFailed, setMermaidFailed] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  // Local manual edits keyed by artifact version key (persisted per conversation in sessionStorage).
  const [edits, setEdits] = useState<Record<string, string>>(() => loadEdits(convId));
  useEffect(() => {
    setEdits(loadEdits(convId));
  }, [convId]);

  // Pinpoint region/element annotation & @Member tagging state.
  const [annotating, setAnnotating] = useState(false);
  const annotatingRef = useRef(annotating);
  annotatingRef.current = annotating;
  const [selection, setSelection] = useState<WidgetRegionSelection | null>(null);
  const [annotNote, setAnnotNote] = useState('');
  const annotNoteRef = useRef(annotNote);
  annotNoteRef.current = annotNote;
  const [annotVoiceError, setAnnotVoiceError] = useState('');
  const [editNote, setEditNote] = useState('');
  const [taggedMembers, setTaggedMembers] = useState<string[]>([]);
  const [sendingTag, setSendingTag] = useState(false);
  const [diagramDrag, setDiagramDrag] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);

  // On a narrow screen the panel covers the chat, as a dialog.
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width: 1100px)').matches);
  useEffect(() => {
    const media = matchMedia('(max-width: 1100px)');
    const changed = () => setNarrow(media.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  useDialog(panelRef, onClose, narrow);

  // Track native Fullscreen API state on the preview stage.
  useEffect(() => {
    const onFs = () => setFullscreen(Boolean(document.fullscreenElement && document.fullscreenElement === stageRef.current));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Reset per-artifact transient UI state only when switching to another artifact version.
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const prevActiveKeyRef = useRef<string | undefined>(active?.key);
  useEffect(() => {
    const prevKey = prevActiveKeyRef.current;
    prevActiveKeyRef.current = active?.key;
    if (prevKey && active?.key && prevKey !== active.key) {
      setView((cur) => (cur === 'edit' ? 'preview' : cur));
    }
    diagramShotSeq.current++;
    setProposed(null);
    setProblems([]);
    setZoom(100);
    setSelection(null);
    setAnnotNote('');
    setAnnotVoiceError('');
    setEditNote('');
    setDiagramDrag(null);
    if (active?.agentName && agentsRef.current.some((a) => a.name === active.agentName)) {
      setTaggedMembers([active.agentName]);
    } else {
      setTaggedMembers([]);
    }
  }, [active?.key, active?.agentName]);

  // Load file-backed HTML when an artifact uses `part.file` (re-fetches when a new reply finishes so disk edits appear live).
  useEffect(() => {
    setLoadError('');
    if (!active || active.kind !== 'html' || active.code !== undefined) {
      setLoadedHtml(undefined);
      return;
    }
    if (!active.file) {
      setLoadedHtml(undefined);
      return;
    }
    let live = true;
    api
      .widgetFile(convId, active.messageId, active.file)
      .then((res) => live && setLoadedHtml(res.html))
      .catch((e: Error) => live && setLoadError(e.message));
    return () => {
      live = false;
    };
  }, [convId, active?.key, active?.code, active?.file, active?.kind, active?.messageId, latestReplyId]);

  const baseSourceCode = active?.kind === 'html' ? (active.code ?? loadedHtml) : active?.code;
  const editedDraft = active && Object.hasOwn(edits, active.key) ? edits[active.key] : undefined;
  const sourceCode = editedDraft !== undefined ? editedDraft : baseSourceCode;
  const isEdited = editedDraft !== undefined && editedDraft !== baseSourceCode;

  // Render Mermaid diagrams in the side panel with live light/dark sync (including manual edits!).
  useEffect(() => {
    if (!active || active.kind !== 'mermaid' || !sourceCode) {
      setMermaidRendered(null);
      setMermaidFailed(false);
      return;
    }
    let live = true;
    setMermaidFailed(false);
    const delay = isEdited ? 300 : 0;
    const timer = window.setTimeout(() => {
      renderMermaidSvg(sourceCode, dark)
        .then((res) => {
          if (!live) return;
          if (res) setMermaidRendered({ code: sourceCode, ...res });
          else {
            setMermaidRendered(null);
            setMermaidFailed(true);
          }
        })
        .catch(() => {
          if (!live) return;
          setMermaidRendered(null);
          setMermaidFailed(true);
        });
    }, delay);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [active?.key, active?.kind, sourceCode, dark, isEdited]);

  const channelId = useMemo(
    () => `wp_${active?.key ?? 'none'}_${reloadSeq}_${Math.random().toString(36).slice(2, 10)}`,
    [active?.key, reloadSeq],
  );
  const initialTokens = useMemo(() => readThemeTokens(dark), []);
  const srcdoc = useMemo(
    () => (active?.kind === 'html' && sourceCode ? prepareWidgetHtml(sourceCode, channelId, initialTokens) : undefined),
    [active?.kind, sourceCode, channelId, initialTokens],
  );

  const svgNormalized = useMemo(
    () => (active?.kind === 'svg' && sourceCode ? normalizeSvgSource(sourceCode) : undefined),
    [active?.kind, sourceCode],
  );
  const svgUrl = useMemo(() => (svgNormalized ? svgDataUrl(svgNormalized) : undefined), [svgNormalized]);

  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage({ type: 'relay-widget-theme', channel: channelId, tokens: readThemeTokens(dark) }, '*');
  }, [dark, channelId, srcdoc]);

  const resetSelection = (keepAnnotating: boolean) => {
    diagramShotSeq.current++;
    setSelection(null);
    setAnnotNote('');
    setAnnotVoiceError('');
    setDiagramDrag(null);
    if (!keepAnnotating) setAnnotating(false);
    frameRef.current?.contentWindow?.postMessage(
      { type: 'relay-widget-annotate', channel: channelId, active: keepAnnotating, clear: true },
      '*',
    );
  };

  // Sync annotation mode into the sandboxed HTML iframe.
  useEffect(() => {
    const activeInFrame = annotating && view === 'preview' && active?.kind === 'html';
    frameRef.current?.contentWindow?.postMessage(
      { type: 'relay-widget-annotate', channel: channelId, active: activeInFrame, clear: !activeInFrame },
      '*',
    );
  }, [annotating, view, active?.kind, channelId, srcdoc]);

  // Exit annotation mode on Escape key, yielding to IME composition, dialogs opened over the panel, or active voice recording.
  useEffect(() => {
    if (!annotating) return;
    const below = dialogsOpen();
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (
        annotateEscapeAction({
          isComposing: e.isComposing || e.keyCode === 229,
          dialogsAbove: dialogsOpen() > below,
          voiceRecording: dialogsHeld() > 0,
        }) === 'ignore'
      )
        return;
      e.stopPropagation();
      resetSelection(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [annotating, channelId]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== 'null' || e.source !== frameRef.current?.contentWindow) return;
      const msg = parseWidgetBridgeMessage(e.data, channelId);
      if (!msg) return;
      if (msg.type === 'relay-widget-prefill') onPrefill?.(msg.text);
      else if (msg.type === 'relay-widget-propose') setProposed(msg.summary);
      else if (msg.type === 'relay-widget-error') setProblems((old) => recordWidgetError(old, { message: msg.message, kind: msg.kind }));
      else if (msg.type === 'relay-widget-select' && annotatingRef.current) {
        setSelection(msg.selection);
        setAnnotVoiceError('');
        setTimeout(() => annotInputRef.current?.focus(), 0);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [channelId, onPrefill]);

  if (!active || !group) return null;

  const codeLang = active.kind === 'html' ? 'html' : active.kind === 'svg' ? 'xml' : undefined;
  const versionIdx = group.versions.findIndex((v) => v.key === active.key);
  const prevVersion = versionIdx > 0 ? group.versions[versionIdx - 1] : undefined;
  const nextVersion = versionIdx >= 0 && versionIdx < group.versions.length - 1 ? group.versions[versionIdx + 1] : undefined;
  const activeDiagramUrl = active.kind === 'svg' ? svgUrl : active.kind === 'mermaid' ? mermaidRendered?.src : undefined;
  const activeDiagramSvg = active.kind === 'svg' ? svgNormalized : active.kind === 'mermaid' ? mermaidRendered?.svg : undefined;
  const viewportWidth = ARTIFACT_VIEWPORTS.find((vp) => vp.id === viewport)?.width;
  const canFullscreen = typeof document !== 'undefined' && Boolean(document.fullscreenEnabled) && view === 'preview';

  const updateEdit = (nextText: string) => {
    setEdits((prev) => {
      const next = { ...prev };
      if (nextText === baseSourceCode) delete next[active.key];
      else next[active.key] = nextText;
      saveEdits(convId, next);
      return next;
    });
  };

  const resetEdit = () => {
    setEdits((prev) => {
      const next = { ...prev };
      delete next[active.key];
      saveEdits(convId, next);
      return next;
    });
    setProblems([]);
    setEditNote('');
  };

  const toggleMember = (name: string) => {
    setTaggedMembers((prev) => (prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name]));
  };

  const insertAnnotVoice = (spoken: string) => {
    setAnnotVoiceError('');
    const el = annotInputRef.current;
    const current = annotNoteRef.current;
    const start = el ? (el.selectionStart ?? current.length) : current.length;
    const end = el ? (el.selectionEnd ?? start) : start;
    const next = insertTranscript(current, start, end, spoken);
    setAnnotNote(next.text);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(next.caret, next.caret);
    });
  };

  const handleEditorKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const val = el.value;
      const updated = `${val.slice(0, start)}  ${val.slice(end)}`;
      updateEdit(updated);
      requestAnimationFrame(() => {
        el.selectionStart = el.selectionEnd = start + 2;
      });
    }
  };

  // Host-side drag/click region selection for SVG and Mermaid images.
  const diagramPoint = (e: PointerEvent<HTMLDivElement>) => {
    const rect = diagramWrapRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(100, Math.round(((e.clientX - rect.left) / rect.width) * 1000) / 10));
    const y = Math.max(0, Math.min(100, Math.round(((e.clientY - rect.top) / rect.height) * 1000) / 10));
    return { x, y, vw: Math.round(rect.width), vh: Math.round(rect.height) };
  };

  const onDiagramPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!annotating || e.button !== 0) return;
    const pt = diagramPoint(e);
    if (!pt) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDiagramDrag({ x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y });
  };

  const onDiagramPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!diagramDrag) return;
    const pt = diagramPoint(e);
    if (!pt) return;
    setDiagramDrag((d) => (d ? { ...d, x2: pt.x, y2: pt.y } : null));
  };

  const onDiagramPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!diagramDrag) return;
    const pt = diagramPoint(e);
    const drag = diagramDrag;
    setDiagramDrag(null);
    const x2 = pt?.x ?? drag.x2;
    const y2 = pt?.y ?? drag.y2;
    const left = Math.min(drag.x1, x2);
    const top = Math.min(drag.y1, y2);
    const width = Math.max(4, Math.round(Math.abs(x2 - drag.x1) * 10) / 10);
    const height = Math.max(4, Math.round(Math.abs(y2 - drag.y1) * 10) / 10);
    const nextSel: WidgetRegionSelection = {
      mode: 'region',
      x: left,
      y: top,
      width: Math.min(100 - left, width),
      height: Math.min(100 - top, height),
      ...(pt ? { viewportWidth: pt.vw, viewportHeight: pt.vh } : {}),
    };
    setSelection(nextSel);
    setAnnotVoiceError('');
    if (activeDiagramUrl) {
      const seq = ++diagramShotSeq.current;
      const bg = readThemeTokens(dark).bg;
      void captureDiagramRegionScreenshot(activeDiagramUrl, nextSel, bg).then((shot) => {
        if (!shot || diagramShotSeq.current !== seq) return;
        setSelection((cur) => (cur ? { ...cur, screenshot: shot } : cur));
      });
    }
    setTimeout(() => annotInputRef.current?.focus(), 0);
  };

  const buildAnnotationText = () => {
    if (!selection) return '';
    return artifactAnnotationDraft({
      title: active.title,
      version: active.version,
      kind: active.kind,
      ...(active.artifactId ? { artifactId: active.artifactId } : {}),
      selection,
      note: annotNote,
      members: taggedMembers,
      defaultPrompt: g.annotateDefaultPrompt,
    });
  };

  const buildEditText = () => {
    if (!sourceCode) return '';
    return artifactEditDraft({
      title: active.title,
      version: active.version,
      kind: active.kind,
      ...(active.artifactId ? { artifactId: active.artifactId } : {}),
      edited: sourceCode,
      note: editNote,
      members: taggedMembers,
      heading: g.editHandoffHeading,
    });
  };

  const latestConversationKey = () => artifacts.versions[artifacts.versions.length - 1]?.key ?? active.key;

  const submitAnnotation = async () => {
    const draft = buildAnnotationText();
    if (!draft || !onSendMessage || sendingTag) return;
    const shot = annotationScreenshotUpload(selection?.screenshot);
    setSendingTag(true);
    try {
      const ok = await onSendMessage(draft, shot ? [shot] : []);
      if (ok) {
        onMemberRequested?.(active.kind, latestConversationKey());
        resetSelection(false);
        if (narrow) onClose();
      }
    } finally {
      setSendingTag(false);
    }
  };

  const submitEditHandoff = async (sendNow: boolean) => {
    const draft = buildEditText();
    if (!draft) return;
    if (sendNow && onSendMessage) {
      setSendingTag(true);
      try {
        const ok = await onSendMessage(draft);
        if (ok) {
          onMemberRequested?.(active.kind, latestConversationKey());
          setEditNote('');
          if (narrow) onClose();
        }
      } finally {
        setSendingTag(false);
      }
      return;
    }
    onPrefill?.(draft);
    setEditNote('');
    if (narrow) onClose();
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else if (stageRef.current?.requestFullscreen) {
      void stageRef.current.requestFullscreen().catch(() => {});
    }
  };

  const reloadHtml = () => {
    setProblems([]);
    setProposed(null);
    setReloadSeq((n) => n + 1);
  };

  const downloadPrimary = () => {
    if (active.kind === 'html' && sourceCode) {
      downloadArtifactFile(artifactFilename(active.title, 'html'), sourceCode, 'text/html;charset=utf-8');
    } else if (activeDiagramSvg) {
      downloadArtifactFile(artifactFilename(active.title, 'svg'), activeDiagramSvg, 'image/svg+xml;charset=utf-8');
    } else if (sourceCode) {
      downloadArtifactFile(
        artifactFilename(active.title, active.kind === 'mermaid' ? 'mmd' : 'svg'),
        sourceCode,
        'text/plain;charset=utf-8',
      );
    }
  };

  const activeSelectionSummary = selection
    ? selection.mode === 'element'
      ? `${selection.selector || selection.tag || ''}${selection.text ? ` “${selection.text.slice(0, 40)}”` : ''}`
      : g.regionCoords(
          selection.x,
          Math.min(100, Math.round((selection.x + selection.width) * 10) / 10),
          selection.y,
          Math.min(100, Math.round((selection.y + selection.height) * 10) / 10),
        )
    : '';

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
        aria-label={active.title}
        tabIndex={-1}
      >
        <header className="ui-widget-panel-head">
          <div className="ui-widget-panel-title-wrap">
            {artifacts.groups.length > 1 ? (
              <select
                className="ui-artifact-select"
                aria-label={g.artifactSwitcher}
                value={group.groupKey}
                onChange={(e) => {
                  const chosen = artifacts.byGroup.get(e.target.value);
                  if (chosen) onSelectKey(chosen.latest.key);
                }}
              >
                {artifacts.groups.map((grp) => (
                  <option key={grp.groupKey} value={grp.groupKey}>
                    {grp.versions.length > 1 ? `${grp.title} (${g.versionShort(grp.latest.version)})` : grp.title}
                  </option>
                ))}
              </select>
            ) : (
              <strong className="ellipsis">{active.title}</strong>
            )}
            {isEdited && <span className="ui-status-chip info">{g.editedBadge}</span>}
            {group.versions.length > 1 && (
              <div className="ui-version-nav" role="group" aria-label={g.versionHistory}>
                <button
                  type="button"
                  className="ghost small-button ui-version-step"
                  disabled={!prevVersion}
                  aria-label={g.prevVersion}
                  title={g.prevVersion}
                  onClick={() => prevVersion && onSelectKey(prevVersion.key)}
                >
                  ‹
                </button>
                <select
                  className="ui-version-select"
                  aria-label={g.selectVersion}
                  value={active.key}
                  onChange={(e) => onSelectKey(e.target.value)}
                >
                  {group.versions.map((ver) => (
                    <option key={ver.key} value={ver.key}>
                      {ver.agentName
                        ? g.versionOfBy(ver.version, group.versions.length, ver.agentName)
                        : g.versionOf(ver.version, group.versions.length)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="ghost small-button ui-version-step"
                  disabled={!nextVersion}
                  aria-label={g.nextVersion}
                  title={g.nextVersion}
                  onClick={() => nextVersion && onSelectKey(nextVersion.key)}
                >
                  ›
                </button>
              </div>
            )}
          </div>
          <DialogClose onClick={onClose} />
        </header>

        <div className="ui-widget-panel-bar">
          <div className="segmented" role="radiogroup" aria-label={g.viewMode}>
            <button
              type="button"
              role="radio"
              aria-checked={view === 'preview'}
              className={view === 'preview' ? 'on' : ''}
              onClick={() => setView('preview')}
            >
              {g.previewView}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={view === 'code'}
              className={view === 'code' ? 'on' : ''}
              disabled={!sourceCode}
              onClick={() => {
                setAnnotating(false);
                setView('code');
              }}
            >
              {g.viewCode}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={view === 'edit'}
              className={view === 'edit' ? 'on' : ''}
              disabled={sourceCode === undefined}
              onClick={() => {
                setAnnotating(false);
                setView('edit');
              }}
            >
              {g.editView}
            </button>
          </div>

          {view === 'preview' && sourceCode && (
            <button
              type="button"
              className={`ghost small-button ui-annotate-toggle ${annotating ? 'on' : ''}`}
              aria-pressed={annotating}
              title={g.annotatePanelLabel}
              onClick={() => {
                if (annotating) {
                  resetSelection(false);
                } else {
                  setTaggedMembers(active.agentName && agents.some((a) => a.name === active.agentName) ? [active.agentName] : []);
                  setAnnotating(true);
                }
              }}
            >
              {g.selectRegion}
            </button>
          )}

          {view === 'preview' && active.kind === 'html' && !narrow && (
            <div className="segmented ui-viewport-switch" role="radiogroup" aria-label={g.viewportLabel}>
              {ARTIFACT_VIEWPORTS.map((vp) => (
                <button
                  key={vp.id}
                  type="button"
                  role="radio"
                  aria-checked={viewport === vp.id}
                  className={viewport === vp.id ? 'on' : ''}
                  onClick={() => setViewport(vp.id)}
                >
                  {g.viewport[vp.id]}
                </button>
              ))}
            </div>
          )}

          {view === 'preview' && (active.kind === 'svg' || active.kind === 'mermaid') && activeDiagramUrl && (
            <div className="ui-zoom-group" role="group" aria-label={g.zoomLabel}>
              <button
                type="button"
                className="ghost small-button"
                aria-label={g.zoomOut}
                title={g.zoomOut}
                disabled={zoom <= 50}
                onClick={() => setZoom((z) => stepZoom(z, -1))}
              >
                −
              </button>
              <button type="button" className="ghost small-button ui-zoom-readout" title={g.zoomReset} onClick={() => setZoom(100)}>
                {zoom}%
              </button>
              <button
                type="button"
                className="ghost small-button"
                aria-label={g.zoomIn}
                title={g.zoomIn}
                disabled={zoom >= 200}
                onClick={() => setZoom((z) => stepZoom(z, 1))}
              >
                +
              </button>
            </div>
          )}

          <div className="ui-widget-panel-actions">
            {view === 'preview' && active.kind === 'html' && sourceCode && (
              <button type="button" className="ghost small-button" onClick={reloadHtml}>
                {g.reload}
              </button>
            )}
            {sourceCode && <CopyButton text={() => sourceCode} className="ghost small-button" />}
            {(sourceCode || activeDiagramSvg) && (
              <button type="button" className="ghost small-button" onClick={downloadPrimary}>
                {g.download}
              </button>
            )}
            {activeDiagramUrl && (
              <button
                type="button"
                className="ghost small-button"
                onClick={() => void downloadSvgAsPng(activeDiagramUrl, artifactFilename(active.title, 'png'))}
              >
                {g.downloadPng}
              </button>
            )}
            {canFullscreen && (
              <button type="button" className="ghost small-button" onClick={toggleFullscreen}>
                {fullscreen ? g.exitFullscreen : g.fullscreen}
              </button>
            )}
            {active.file && onPreviewFile && (
              <button type="button" className="ghost small-button" onClick={() => onPreviewFile(active.messageId, active.file!)}>
                {t.appPreview.open}
              </button>
            )}
          </div>
        </div>

        {annotating && view === 'preview' && (
          <p className="muted small ui-annotate-hint" role="status">
            {active.kind === 'html' ? g.annotateHintHtml : g.annotateHintDiagram}
          </p>
        )}

        <div className="ui-widget-panel-body">
          {loadError ? (
            <p className="error-line">{loadError}</p>
          ) : view === 'edit' && sourceCode !== undefined ? (
            <div className="ui-widget-editor-wrap">
              <div className="ui-widget-editor-bar">
                <span className="muted small">{t.files.lines(lineCount(sourceCode))}</span>
                <div className="ui-card-tools">
                  {isEdited && (
                    <button type="button" className="ghost small-button" onClick={resetEdit}>
                      {g.resetEdit}
                    </button>
                  )}
                  <button type="button" className="primary small-button" onClick={() => setView('preview')}>
                    {g.applyAndPreview}
                  </button>
                </div>
              </div>
              <textarea
                className="ui-widget-editor"
                aria-label={g.editorLabel}
                value={sourceCode}
                onChange={(e) => updateEdit(e.target.value)}
                onKeyDown={handleEditorKeyDown}
                spellCheck={false}
              />
              {isEdited && (onPrefill || onSendMessage) && (
                <div className="ui-annotate-bar">
                  <div className="ui-annotate-bar-head">
                    <strong>{g.sendEditTitle}</strong>
                  </div>
                  <MemberTagPicker agents={agents} selected={taggedMembers} onToggle={toggleMember} />
                  <div className="ui-annotate-row">
                    <input
                      type="text"
                      className="ui-input"
                      value={editNote}
                      onChange={(e) => setEditNote(e.target.value)}
                      placeholder={g.editNotePlaceholder}
                      aria-label={g.editNotePlaceholder}
                    />
                    <div className="ui-card-tools">
                      {onPrefill && (
                        <button type="button" className="ghost small-button" onClick={() => void submitEditHandoff(false)}>
                          {g.fillComposer}
                        </button>
                      )}
                      {onSendMessage && (
                        <button
                          type="button"
                          className="primary small-button"
                          disabled={sendingTag}
                          onClick={() => void submitEditHandoff(true)}
                        >
                          {sendingTag ? t.common.sending : g.sendToMember}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : view === 'code' && sourceCode ? (
            <div className="ui-widget-panel-code">
              <CodeView text={sourceCode} language={codeLang} />
            </div>
          ) : active.kind === 'html' ? (
            <div ref={stageRef} className={`ui-widget-stage ${viewportWidth ? 'framed' : ''}`}>
              {srcdoc ? (
                <iframe
                  key={`${active.key}:${reloadSeq}`}
                  ref={frameRef}
                  className="ui-widget-frame"
                  style={viewportWidth ? { width: `min(100%, ${viewportWidth}px)` } : undefined}
                  sandbox="allow-scripts"
                  allow="camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; usb 'none'; payment 'none'"
                  referrerPolicy="no-referrer"
                  title={active.title}
                  srcDoc={srcdoc}
                  onLoad={() => {
                    const win = frameRef.current?.contentWindow;
                    if (!win) return;
                    win.postMessage({ type: 'relay-widget-theme', channel: channelId, tokens: readThemeTokens(dark) }, '*');
                    if (annotating) win.postMessage({ type: 'relay-widget-annotate', channel: channelId, active: true }, '*');
                  }}
                />
              ) : (
                <div className="ui-skel-row" style={{ height: 220 }} />
              )}
            </div>
          ) : activeDiagramUrl ? (
            <div ref={stageRef} className="ui-widget-stage ui-widget-diagram-stage">
              <div
                ref={diagramWrapRef}
                className={`ui-annot-img-wrap ${annotating ? 'annotating' : ''}`}
                onPointerDown={onDiagramPointerDown}
                onPointerMove={onDiagramPointerMove}
                onPointerUp={onDiagramPointerUp}
              >
                <img
                  src={activeDiagramUrl}
                  alt={active.title}
                  className="ui-widget-diagram-img"
                  draggable={false}
                  style={zoom === 100 ? undefined : { width: `${zoom}%`, maxWidth: 'none' }}
                />
                {diagramDrag && (
                  <div
                    className="ui-annot-box"
                    style={{
                      left: `${Math.min(diagramDrag.x1, diagramDrag.x2)}%`,
                      top: `${Math.min(diagramDrag.y1, diagramDrag.y2)}%`,
                      width: `${Math.abs(diagramDrag.x2 - diagramDrag.x1)}%`,
                      height: `${Math.abs(diagramDrag.y2 - diagramDrag.y1)}%`,
                    }}
                  />
                )}
                {!diagramDrag && selection && (
                  <div
                    className="ui-annot-box"
                    style={{
                      left: `${selection.x}%`,
                      top: `${selection.y}%`,
                      width: `${selection.width}%`,
                      height: `${selection.height}%`,
                    }}
                  />
                )}
              </div>
            </div>
          ) : mermaidFailed ? (
            <p className="muted small">{t.message.diagramFailed}</p>
          ) : (
            <div className="ui-skel-row" style={{ height: 220 }} />
          )}
        </div>

        {annotating && selection && view === 'preview' && (
          <form
            className="ui-annotate-bar ui-annotate-panel-foot"
            aria-label={g.annotatePanelLabel}
            onSubmit={(e) => {
              e.preventDefault();
              void submitAnnotation();
            }}
          >
            <div className="ui-annotate-bar-head">
              {selection.screenshot && <img className="ui-annotate-thumb" src={selection.screenshot} alt={g.annotationScreenshotAlt} />}
              <span className="ui-annotate-target ellipsis" title={activeSelectionSummary}>
                <strong>{g.selectedTarget}</strong> <code>{activeSelectionSummary}</code>
              </span>
              <button type="button" className="ghost small-button" onClick={() => resetSelection(true)}>
                {g.reselect}
              </button>
            </div>
            <MemberTagPicker agents={agents} selected={taggedMembers} onToggle={toggleMember} />
            {annotVoiceError && (
              <p className="error-line small ui-annotate-voice-error" role="alert">
                {annotVoiceError}
              </p>
            )}
            <div className="ui-annotate-row">
              <div className="ui-annotate-input-group">
                <input
                  ref={annotInputRef}
                  type="text"
                  className="ui-input"
                  value={annotNote}
                  onChange={(e) => {
                    setAnnotVoiceError('');
                    setAnnotNote(e.target.value);
                  }}
                  placeholder={g.annotatePlaceholder}
                  aria-label={g.annotatePlaceholder}
                />
                <VoiceButton onText={insertAnnotVoice} onError={setAnnotVoiceError} onOpenSettings={narrow ? onClose : undefined} />
              </div>
              <div className="ui-card-tools">
                <button type="submit" className="primary small-button" disabled={sendingTag || !onSendMessage}>
                  {sendingTag ? t.common.sending : g.sendToMember}
                </button>
                <button type="button" className="ghost small-button" onClick={() => resetSelection(false)}>
                  {t.common.cancel}
                </button>
              </div>
            </div>
          </form>
        )}

        {problems.length > 0 && (
          <WidgetProblemsBar
            title={active.title}
            problems={problems}
            agentName={active.agentName}
            onFix={
              onPrefill
                ? () => {
                    if (narrow) onClose();
                    onPrefill(widgetErrorDraft(g.canvasErrorHeading, active.title, problems, active.agentName));
                  }
                : undefined
            }
          />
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
      </aside>
    </>
  );
}
