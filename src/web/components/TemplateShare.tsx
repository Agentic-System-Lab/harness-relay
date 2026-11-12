import { useEffect, useRef, useState } from 'react';
import { GALLERY_AUTHOR_MAX, type GalleryState, type SharedTemplate, type TeamPreset, type TemplatePublication } from '../../shared/types';
import { api } from '../api';
import { useT, type Messages } from '../i18n';
import { AUTHOR_KEY, templateFileName, templateFileText } from '../templates';
import { DialogClose } from './DialogShell';
import { ShareIcon } from './icons';
import { SharedTemplateView } from './TemplateView';
import { useDialog } from './useDialog';

/** Saves `text` as a file named `name` from the browser (the desktop app asks where). */
function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function readAuthor(): string {
  try {
    return localStorage.getItem(AUTHOR_KEY) ?? '';
  } catch {
    return '';
  }
}

function rememberAuthor(name: string): void {
  try {
    localStorage.setItem(AUTHOR_KEY, name);
  } catch {
    /* storage unavailable */
  }
}

/** Where a template stands in the gallery, in words, and whether it needs the user's attention. */
function stateText(pub: TemplatePublication, s: Messages['templateShare']['state']): { text: string; warn: boolean } {
  const st: GalleryState | undefined = pub.state;
  if (!st) return { text: s.unknown(pub.stateError ?? ''), warn: true };
  if (st.pending) return { text: st.published ? s.publishedUpdating : s.pending, warn: false };
  if (st.published) return { text: s.published, warn: false };
  if (st.removed) return { text: s.removed(st.removed), warn: true };
  if (st.rejected) return { text: s.rejected(st.rejected), warn: true };
  return { text: s.pending, warn: false };
}

interface Props {
  /** A template of the user's, as it is saved. */
  preset: TeamPreset;
  /** It was published from here, or taken down (for the template list). */
  onPublished?: (published: TeamPreset['published']) => void;
  onClose: () => void;
}

/**
 * Shares a template of the user's: published to the template gallery (through its API, under an
 * author name, no account; reviewed before it shows there), then updated or taken down from here with
 * the key the server keeps; or downloaded as a template file to send. What goes along is shown as the
 * server wrote it, so the user sees exactly what others will.
 */
export function TemplateShare({ preset, onPublished, onClose }: Props) {
  const t = useT();
  const s = t.templateShare;
  const [template, setTemplate] = useState<SharedTemplate | null>(null);
  /** undefined: still asking; null: not published from here. */
  const [pub, setPub] = useState<TemplatePublication | null | undefined>(undefined);
  const [author, setAuthor] = useState(readAuthor);
  const [busy, setBusy] = useState<'publish' | 'unpublish' | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDivElement>(null);
  useDialog(dialog, onClose);

  useEffect(() => {
    let live = true;
    api.exportPreset(preset.id).then(
      (shared) => live && setTemplate(shared),
      (e: Error) => live && setError(e.message),
    );
    api.presetPublication(preset.id).then(
      (p) => {
        if (!live) return;
        setPub(p);
        if (p) setAuthor(p.author);
      },
      (e: Error) => live && (setPub(null), setError(e.message)),
    );
    return () => {
      live = false;
    };
  }, [preset.id]);

  const name = author.replace(/\s+/g, ' ').trim();
  const nameOk = name.length > 0 && [...name].length <= GALLERY_AUTHOR_MAX;

  const publish = async () => {
    setBusy('publish');
    setError('');
    setNote('');
    try {
      const p = await api.publishPreset(preset.id, name);
      rememberAuthor(name);
      setPub(p);
      onPublished?.({ galleryId: p.galleryId, author: p.author });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const unpublish = async () => {
    if (!confirm(s.confirmUnpublish(preset.name))) return;
    setBusy('unpublish');
    setError('');
    setNote('');
    try {
      const { removed } = await api.unpublishPreset(preset.id);
      setPub(null);
      setNote(removed ? s.unpublished : s.forgotten);
      onPublished?.(undefined);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const title = s.title(preset.name);
  const state = pub ? stateText(pub, s.state) : undefined;
  return (
    // Opened over the template editor, inside its scrim: a click here closes this dialog only.
    <div
      className="modal-scrim"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div
        ref={dialog}
        className="modal share-dialog template-share"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="drawer-head">
          <h2>{title}</h2>
          <DialogClose onClick={onClose} />
        </header>

        <section className="template-share-publish">
          <div className="share-option-text">
            <strong>{s.publishHeading}</strong>
            <span className="muted small">{s.publishHint}</span>
          </div>
          {pub && state && (
            <>
              <p className={`template-share-state small${state.warn ? ' warn' : ''}`} role="status">
                {state.text}
                {pub.state?.published && (
                  <>
                    {' '}
                    <a href={pub.url} target="_blank" rel="noreferrer">
                      {s.viewPage}
                    </a>
                  </>
                )}
              </p>
              <span className="muted small">{s.sentNote}</span>
            </>
          )}
          {pub !== undefined && (
            <>
              <label className="field">
                <span>{s.author}</span>
                <input
                  value={author}
                  maxLength={GALLERY_AUTHOR_MAX + 10}
                  placeholder={s.authorPlaceholder}
                  onChange={(e) => setAuthor(e.target.value)}
                />
              </label>
              <div className="template-share-actions">
                <button
                  type="button"
                  className="primary small-button share-action"
                  disabled={!template || !nameOk || busy !== null}
                  onClick={publish}
                >
                  <ShareIcon size={15} />
                  <span>{pub ? (busy === 'publish' ? s.updating : s.update) : busy === 'publish' ? s.publishing : s.publish}</span>
                </button>
                {pub && (
                  <button type="button" className="ghost small-button share-action" disabled={busy !== null} onClick={unpublish}>
                    {busy === 'unpublish' ? s.unpublishing : s.unpublish}
                  </button>
                )}
              </div>
            </>
          )}
          {note && (
            <p className="muted small" role="status">
              {note}
            </p>
          )}
        </section>

        <section className="share-option">
          <div className="share-option-text">
            <strong>{s.fileHeading}</strong>
            <span className="muted small">{s.fileHint}</span>
          </div>
          <button
            type="button"
            className="ghost small-button share-action"
            disabled={!template}
            onClick={() => template && download(templateFileName(template.name), templateFileText(template))}
          >
            {s.download}
          </button>
        </section>

        {template && (
          <details className="template-share-contents">
            <summary>{s.contents}</summary>
            <SharedTemplateView template={template} />
          </details>
        )}
        <p className="muted small">{s.notShared}</p>
        {error && (
          <p className="error-line" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
