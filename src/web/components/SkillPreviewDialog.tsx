import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import type { SkillPreview, ToolLibraryView } from '../../shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import { DialogShell } from './DialogShell';
import { Loading } from './Loading';

const Markdown = lazy(() => import('./Markdown').then((m) => ({ default: m.Markdown })));

export type SkillPreviewTarget = { kind: 'recommended'; itemId: string; title: string } | { kind: 'library'; path: string; title: string };

/** Splits leading YAML frontmatter (`---\n...\n---`) from the Markdown body for formatted display. */
function splitFrontMatter(raw: string): { meta?: string; body: string } {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(raw);
  if (!m) return { body: raw };
  return { meta: m[1]!.trim(), body: m[2]!.trim() };
}

/**
 * Preview and inline-edit modal for a skill's SKILL.md (both bundled/recommended skills before or
 * after applying, and registered local skills in the Tool Library). Supports formatted Markdown
 * view, raw SKILL.md view, inline editing with live preview for registered library skills, and
 * explicit one-click reset back to the bundled offline default for customized recommended skills.
 */
export function SkillPreviewDialog({
  target,
  onClose,
  onLibraryChanged,
}: {
  target: SkillPreviewTarget;
  onClose: () => void;
  onLibraryChanged?: (next: ToolLibraryView) => void;
}) {
  const t = useT();
  const r = t.tools.recommendations;
  const p = t.tools.skillPreview;
  const [preview, setPreview] = useState<SkillPreview | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [mode, setMode] = useState<'formatted' | 'raw' | 'edit'>('formatted');
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    setPreview(null);
    setDraft('');
    setError('');
    setNotice('');
    setMode('formatted');
    setConfirmReset(false);
    const req = target.kind === 'recommended' ? api.previewRecommendedSkill(target.itemId) : api.previewLibrarySkill(target.path);
    req.then(
      (data) => {
        if (alive) {
          setPreview(data);
          setDraft(data.content);
        }
      },
      (err: Error) => {
        if (alive) setError(err.message);
      },
    );
    return () => {
      alive = false;
    };
  }, [target]);

  const dirty = Boolean(preview?.editable && draft !== preview.content);
  const busy = saving || resetting;

  const save = useCallback(async () => {
    if (!preview?.editable || !preview.path || !dirty || busy) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const res = await api.updateLibrarySkillContent(preview.path, draft);
      if (!aliveRef.current) return;
      setPreview(res.preview);
      setDraft(res.preview.content);
      setConfirmReset(false);
      setNotice(p.saved);
      onLibraryChanged?.(res.library);
    } catch (err) {
      if (aliveRef.current) setError((err as Error).message);
    } finally {
      if (aliveRef.current) setSaving(false);
    }
  }, [preview, dirty, busy, draft, p.saved, onLibraryChanged]);

  const resetToDefault = useCallback(async () => {
    if (!preview?.canReset || !preview.path || busy) return;
    setResetting(true);
    setError('');
    setNotice('');
    try {
      const res = await api.resetLibrarySkillContent(preview.path);
      if (!aliveRef.current) return;
      setPreview(res.preview);
      setDraft(res.preview.content);
      setConfirmReset(false);
      setNotice(p.resetDone);
      onLibraryChanged?.(res.library);
    } catch (err) {
      if (aliveRef.current) setError((err as Error).message);
    } finally {
      if (aliveRef.current) setResetting(false);
    }
  }, [preview, busy, p.resetDone, onLibraryChanged]);

  const displayContent = preview ? (preview.editable ? draft : preview.content) : '';
  const parsed = preview ? splitFrontMatter(displayContent) : null;
  const provenance = preview?.source
    ? r.trust.offlineSkillAdapted(preview.source.repo, preview.source.license)
    : target.kind === 'recommended'
      ? r.trust.offlineSkill
      : '';

  return (
    <DialogShell
      title={target.title}
      wide
      portal
      dirty={dirty}
      closeDisabled={busy}
      className="skill-preview-dialog"
      onClose={onClose}
      footer={(close) => (
        <div className="skill-preview-footer">
          <div className="skill-preview-footer-left">
            {preview?.canReset && !confirmReset && (
              <button
                type="button"
                className="ghost small-button"
                disabled={busy}
                onClick={() => {
                  setConfirmReset(true);
                  setNotice('');
                }}
              >
                {p.resetDefault}
              </button>
            )}
            {preview?.canReset && confirmReset && (
              <div className="skill-preview-reset-confirm" role="group" aria-label={p.resetDefault}>
                <span className="small muted">{p.resetConfirmPrompt}</span>
                <button type="button" className="danger small-button" disabled={busy} onClick={() => void resetToDefault()}>
                  {resetting ? p.resetting : p.resetConfirmAction}
                </button>
                <button type="button" className="ghost small-button" disabled={busy} onClick={() => setConfirmReset(false)}>
                  {t.common.cancel}
                </button>
              </div>
            )}
            {dirty && !confirmReset && <span className="badge skill-preview-unsaved">{p.unsaved}</span>}
            {notice && !dirty && !confirmReset && (
              <span className="saved-note" role="status">
                {notice}
              </span>
            )}
          </div>
          <div className="skill-preview-footer-right">
            {dirty && (
              <>
                <button
                  type="button"
                  className="ghost"
                  disabled={busy}
                  onClick={() => {
                    if (preview) setDraft(preview.content);
                    setError('');
                    setNotice('');
                  }}
                >
                  {p.discard}
                </button>
                <button type="button" className="primary" disabled={busy || !draft.trim()} onClick={() => void save()}>
                  {saving ? p.saving : t.common.save}
                </button>
              </>
            )}
            <button
              type="button"
              className={dirty ? 'ghost' : 'primary'}
              disabled={busy}
              data-autofocus={!dirty || undefined}
              onClick={close}
            >
              {t.common.close}
            </button>
          </div>
        </div>
      )}
    >
      {error && (
        <p className="error-line" role="alert">
          {error}
        </p>
      )}
      {!preview && !error && <Loading />}
      {preview && parsed && (
        <div className="skill-preview-wrap">
          <div className="skill-preview-bar">
            <div className="skill-preview-meta">
              {provenance && <span className="muted small">{provenance}</span>}
              {preview.customized && <span className="badge skill-preview-custom">{p.customized}</span>}
              {preview.path && (
                <code className="skill-preview-path">
                  {preview.path}
                  {preview.path.includes('\\') ? '\\' : '/'}SKILL.md
                </code>
              )}
              {!preview.editable && target.kind === 'recommended' && <span className="muted small">{p.applyToEdit}</span>}
            </div>
            <div className="skill-preview-modes" role="group" aria-label={p.viewMode}>
              <button
                type="button"
                className={`ghost small-button${mode === 'formatted' ? ' on' : ''}`}
                aria-pressed={mode === 'formatted'}
                onClick={() => setMode('formatted')}
              >
                {p.formatted}
              </button>
              <button
                type="button"
                className={`ghost small-button${mode === 'raw' ? ' on' : ''}`}
                aria-pressed={mode === 'raw'}
                onClick={() => setMode('raw')}
              >
                {p.raw}
              </button>
              {preview.editable && (
                <button
                  type="button"
                  className={`ghost small-button${mode === 'edit' ? ' on' : ''}`}
                  aria-pressed={mode === 'edit'}
                  onClick={() => setMode('edit')}
                >
                  {p.edit}
                </button>
              )}
            </div>
          </div>
          {mode === 'formatted' && (
            <div className="skill-preview-rendered">
              <Suspense fallback={<Loading />}>
                <Markdown text={parsed.body} />
              </Suspense>
            </div>
          )}
          {mode === 'raw' && <pre className="skill-preview-raw">{displayContent}</pre>}
          {mode === 'edit' && preview.editable && (
            <textarea
              className="skill-preview-editor"
              aria-label={p.editorLabel}
              value={draft}
              spellCheck={false}
              disabled={busy}
              onChange={(e) => {
                setDraft(e.target.value);
                setNotice('');
                setConfirmReset(false);
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                  e.preventDefault();
                  void save();
                }
              }}
            />
          )}
        </div>
      )}
    </DialogShell>
  );
}
