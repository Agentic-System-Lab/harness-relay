import { Suspense, lazy, useEffect, useState } from 'react';
import type { SkillPreview } from '../../shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import { DialogShell } from './DialogShell';
import { Loading } from './Loading';

const Markdown = lazy(() => import('./Markdown').then((m) => ({ default: m.Markdown })));

export type SkillPreviewTarget = { kind: 'recommended'; itemId: string; title: string } | { kind: 'library'; path: string; title: string };

/** Splits leading YAML frontmatter (`---\n...\n---`) from the Markdown body for formatted display. */
function splitFrontMatter(raw: string): { meta?: string; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!m) return { body: raw };
  return { meta: m[1]!.trim(), body: m[2]!.trim() };
}

/**
 * Read-only modal preview of a skill's SKILL.md (both bundled/recommended skills before or after
 * applying, and registered local skills in the Tool Library). Supports formatted Markdown view and
 * verbatim raw SKILL.md inspection.
 */
export function SkillPreviewDialog({ target, onClose }: { target: SkillPreviewTarget; onClose: () => void }) {
  const t = useT();
  const r = t.tools.recommendations;
  const p = t.tools.skillPreview;
  const [preview, setPreview] = useState<SkillPreview | null>(null);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<'formatted' | 'raw'>('formatted');

  useEffect(() => {
    let alive = true;
    setPreview(null);
    setError('');
    const req = target.kind === 'recommended' ? api.previewRecommendedSkill(target.itemId) : api.previewLibrarySkill(target.path);
    req.then(
      (data) => {
        if (alive) setPreview(data);
      },
      (err: Error) => {
        if (alive) setError(err.message);
      },
    );
    return () => {
      alive = false;
    };
  }, [target]);

  const parsed = preview ? splitFrontMatter(preview.content) : null;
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
      className="skill-preview-dialog"
      onClose={onClose}
      footer={(close) => (
        <button type="button" className="primary" data-autofocus onClick={close}>
          {t.common.close}
        </button>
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
              {preview.path && <code className="skill-preview-path">{preview.path}/SKILL.md</code>}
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
            </div>
          </div>
          {mode === 'formatted' ? (
            <div className="skill-preview-rendered">
              <Suspense fallback={<Loading />}>
                <Markdown text={parsed.body} />
              </Suspense>
            </div>
          ) : (
            <pre className="skill-preview-raw">{preview.content}</pre>
          )}
        </div>
      )}
    </DialogShell>
  );
}
