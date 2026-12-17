import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { validateSkillFormat } from '../../shared/recommendedTools';
import type { FolderHandoffs, SkillPreview, ToolLibraryView } from '../../shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import { DialogShell } from './DialogShell';
import { Loading } from './Loading';

const Markdown = lazy(() => import('./Markdown').then((m) => ({ default: m.Markdown })));

export type SkillPreviewTarget = { kind: 'recommended'; itemId: string; title: string } | { kind: 'library'; path: string; title: string };

/** Normalizes folder paths for UI matching (strips trailing slashes and macOS `/private` alias on `/tmp`/`/var`). */
function normalizeFolderForMatch(raw: string): string {
  const trimmed = raw.trim().replace(/[\\/]+$/, '');
  return trimmed.replace(/^\/private(?=\/(?:var|tmp)(?:\/|$))/, '');
}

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
  const [mode, setMode] = useState<'formatted' | 'raw' | 'edit' | 'script'>('formatted');
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [scriptFolder, setScriptFolder] = useState('');
  const [handoffFolders, setHandoffFolders] = useState<FolderHandoffs[]>([]);
  const [pinningScript, setPinningScript] = useState(false);
  const [removingScript, setRemovingScript] = useState(false);
  const [scriptNotice, setScriptNotice] = useState('');
  const aliveRef = useRef(true);
  const handoffsReqRef = useRef(0);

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
    setScriptNotice('');
    const req = target.kind === 'recommended' ? api.previewRecommendedSkill(target.itemId) : api.previewLibrarySkill(target.path);
    req.then(
      (data) => {
        if (alive) {
          setPreview(data);
          setDraft(data.content);
          if (data.commandTemplate) {
            if (!scriptFolder) {
              void api
                .getSettings()
                .then((s) => {
                  if (alive && s.defaultCwd) setScriptFolder((cur) => cur || s.defaultCwd);
                })
                .catch(() => undefined);
            }
            const reqId = ++handoffsReqRef.current;
            void api
              .handoffs()
              .then((h) => {
                if (alive && reqId === handoffsReqRef.current) setHandoffFolders(h.folders);
              })
              .catch(() => undefined);
          }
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
  const formatProblem = preview?.editable ? validateSkillFormat(draft) : null;
  const formatError = formatProblem ? p.formatProblems[formatProblem] : '';
  const busy = saving || resetting || pinningScript || removingScript;

  const matchedCommand = (() => {
    const tplName = preview?.commandTemplate?.name;
    const norm = normalizeFolderForMatch(scriptFolder);
    if (!tplName || !norm) return undefined;
    const entry = handoffFolders.find((f) => normalizeFolderForMatch(f.folder) === norm);
    return entry?.commands.find((c) => c.name === tplName);
  })();

  const saveScriptTemplate = useCallback(async () => {
    if (!preview?.commandTemplate || !scriptFolder.trim() || busy) return;
    setPinningScript(true);
    setError('');
    setScriptNotice('');
    try {
      const itemId = target.kind === 'recommended' ? target.itemId : (preview.itemId ?? `skill:${preview.name}`);
      const res = await api.saveRecommendedCommand({ itemId, folder: scriptFolder.trim() });
      const reqId = ++handoffsReqRef.current;
      const updated = await api.handoffs().catch(() => null);
      if (!aliveRef.current) return;
      if (updated && reqId === handoffsReqRef.current) setHandoffFolders(updated.folders);
      if (res.command.folder) setScriptFolder(res.command.folder);
      setScriptNotice(p.savedFixedCommand(res.command.name));
    } catch (err) {
      if (aliveRef.current) setError((err as Error).message);
    } finally {
      if (aliveRef.current) setPinningScript(false);
    }
  }, [preview, scriptFolder, busy, target, p]);

  const removeScriptTemplate = useCallback(async () => {
    if (!matchedCommand || busy) return;
    setRemovingScript(true);
    setError('');
    setScriptNotice('');
    try {
      await api.deleteFixedCommand(matchedCommand.id);
      const reqId = ++handoffsReqRef.current;
      const updated = await api.handoffs().catch(() => null);
      if (!aliveRef.current) return;
      if (updated && reqId === handoffsReqRef.current) setHandoffFolders(updated.folders);
      setScriptNotice(p.removedFixedCommand(matchedCommand.name));
    } catch (err) {
      if (aliveRef.current) setError((err as Error).message);
    } finally {
      if (aliveRef.current) setRemovingScript(false);
    }
  }, [matchedCommand, busy, p]);

  const save = useCallback(async () => {
    if (!preview?.editable || !preview.path || !dirty || busy) return;
    if (formatError) {
      setError(formatError);
      return;
    }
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
  }, [preview, dirty, busy, draft, formatError, p.saved, onLibraryChanged]);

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
      footer={(close) =>
        preview?.canReset && confirmReset ? (
          <div className="skill-preview-footer skill-preview-reset-confirm" role="group" aria-label={p.resetDefault}>
            <span className="small muted">{p.resetConfirmPrompt}</span>
            <div className="skill-preview-footer-right">
              <button type="button" className="ghost small-button" disabled={busy} onClick={() => setConfirmReset(false)}>
                {t.common.cancel}
              </button>
              <button type="button" className="ghost danger small-button" disabled={busy} onClick={() => void resetToDefault()}>
                {resetting ? p.resetting : p.resetConfirmAction}
              </button>
            </div>
          </div>
        ) : (
          <div className="skill-preview-footer">
            <div className="skill-preview-footer-left">
              {preview?.canReset && (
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
              {dirty && <span className="badge skill-preview-unsaved">{p.unsaved}</span>}
              {notice && !dirty && (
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
                  <button type="button" className="primary" disabled={busy || Boolean(formatError)} onClick={() => void save()}>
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
        )
      }
    >
      {(error || (dirty && formatError)) && (
        <p className="error-line" role="alert">
          {error || formatError}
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
              {preview.commandTemplate && (
                <button
                  type="button"
                  className={`ghost small-button${mode === 'script' ? ' on' : ''}`}
                  aria-pressed={mode === 'script'}
                  onClick={() => setMode('script')}
                >
                  {p.scriptTab}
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
          {mode === 'script' && preview.commandTemplate && (
            <div className="skill-script-panel">
              <p className="muted small skill-script-guard">
                {p.scriptGuard}{' '}
                <a href={p.scriptDocsUrl} target="_blank" rel="noreferrer">
                  {p.scriptDocsLabel}
                </a>
              </p>
              <div className="skill-script-folder-group">
                <div className="skill-script-folder-head">
                  <label className="small muted" htmlFor="skill-script-folder-input">
                    {p.scriptFolderLabel}
                  </label>
                  <span className={`badge ${matchedCommand ? 'rec-status installed' : ''}`}>
                    {matchedCommand ? p.scriptAddedBadge : p.scriptNotAddedBadge}
                  </span>
                </div>
                <div className="skill-script-save-row">
                  <input
                    id="skill-script-folder-input"
                    type="text"
                    value={scriptFolder}
                    placeholder={p.scriptFolderPlaceholder}
                    disabled={busy}
                    onChange={(e) => {
                      setScriptFolder(e.target.value);
                      setError('');
                      setScriptNotice('');
                    }}
                  />
                  {matchedCommand ? (
                    <button type="button" className="ghost danger small-button" disabled={busy} onClick={() => void removeScriptTemplate()}>
                      {removingScript ? p.removingFixedCommand : p.removeFixedCommand}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="primary small-button"
                      disabled={busy || !scriptFolder.trim()}
                      onClick={() => void saveScriptTemplate()}
                    >
                      {pinningScript ? p.savingFixedCommand : p.saveFixedCommand}
                    </button>
                  )}
                </div>
              </div>
              {scriptNotice && (
                <p className="saved-note small" role="status">
                  {scriptNotice}
                </p>
              )}
              <div className="small muted">
                <code>{preview.commandTemplate.command}</code>
              </div>
              <pre className="skill-preview-raw">{preview.commandTemplate.content}</pre>
            </div>
          )}
          {mode === 'edit' && preview.editable && (
            <textarea
              className="skill-preview-editor"
              aria-label={p.editorLabel}
              value={draft}
              spellCheck={false}
              disabled={busy}
              onChange={(e) => {
                setDraft(e.target.value);
                setError('');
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
