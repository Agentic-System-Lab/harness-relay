import { useEffect, useRef, useState } from 'react';
import {
  SHARED_TEMPLATE_MAX_BYTES,
  type TeamPreset,
  type TemplateGallery,
  type TemplateImportInput,
  type TemplatePreview,
} from '../../shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import { filterGallery } from '../templates';
import { DialogClose } from './DialogShell';
import { MemberDots } from './MemberDots';
import { SharedTemplateView } from './TemplateView';
import { useDialog } from './useDialog';

/** A template read for the user to look at before adding it: what was asked for, and the file's name. */
interface Reading {
  input: TemplateImportInput;
  preview: TemplatePreview;
  fileName?: string;
}

interface Props {
  /** A gallery template to open at once: a link from the gallery's website (`#/template/<id>`). */
  initialId?: string;
  onImported: (p: TeamPreset) => void;
  onClose: () => void;
}

/**
 * Loads a template someone else made: from the template gallery (its list, or a link to one there) or
 * from a template file. The template is shown in full first, each member's position too, since those
 * become the agents' instructions; adding it saves a copy as the user's own.
 */
export function TemplateImport({ initialId, onImported, onClose }: Props) {
  const t = useT();
  const ti = t.templateImport;
  const [gallery, setGallery] = useState<TemplateGallery | null>(null);
  const [galleryError, setGalleryError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [link, setLink] = useState('');
  const [reading, setReading] = useState<Reading | null>(null);
  const [busy, setBusy] = useState<'read' | 'add' | null>(null);
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  useDialog(dialog, onClose);

  useEffect(() => {
    let live = true;
    setGalleryError('');
    api.templateGallery().then(
      (g) => live && setGallery(g),
      (e: Error) => live && setGalleryError(e.message),
    );
    return () => {
      live = false;
    };
  }, [attempt]);

  const read = async (input: TemplateImportInput, fileName?: string) => {
    setBusy('read');
    setError('');
    try {
      setReading({ input, preview: await api.previewTemplate(input), fileName });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  // A link from the gallery's website names the template to show.
  useEffect(() => {
    if (initialId) void read({ url: initialId });
  }, [initialId]);

  const openFile = async (f: File) => {
    // Far larger than any template: not read at all (the server says the same of one a little larger).
    if (f.size > SHARED_TEMPLATE_MAX_BYTES * 4) {
      setError(ti.tooLarge(SHARED_TEMPLATE_MAX_BYTES / 1000));
      return;
    }
    await read({ text: await f.text() }, f.name);
  };

  const add = async () => {
    if (!reading) return;
    setBusy('add');
    setError('');
    try {
      onImported(await api.importTemplate(reading.input));
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  const back = () => {
    setReading(null);
    setError('');
  };

  const shown = gallery ? filterGallery(gallery.templates, query) : [];
  const source = reading?.preview.source;

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div
        ref={dialog}
        className="modal template-editor template-import"
        role="dialog"
        aria-modal="true"
        aria-label={ti.title}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="drawer-head">
          <h2>{ti.title}</h2>
          <DialogClose onClick={onClose} />
        </header>
        <div className="template-editor-body">
          {reading && source ? (
            <>
              <p className="template-import-source small">
                <button type="button" className="link-button" onClick={back}>
                  {ti.back}
                </button>
                <span className="muted">
                  {source.kind === 'gallery' ? ti.fromGallery : ti.fromFile(reading.fileName ?? '')}
                  {source.url && (
                    <>
                      {' · '}
                      <a href={source.url} target="_blank" rel="noreferrer">
                        {t.template.viewOriginal}
                      </a>
                    </>
                  )}
                </span>
              </p>
              <SharedTemplateView template={reading.preview.template} />
              <p className="template-warning small" role="note">
                {ti.rolesWarning}
              </p>
            </>
          ) : (
            <>
              <p className="muted small">{ti.intro}</p>
              <section className="template-gallery" aria-busy={!gallery && !galleryError}>
                <div className="section-head">
                  <h3>{ti.gallery}</h3>
                  {gallery && (
                    <a className="small" href={gallery.url} target="_blank" rel="noreferrer">
                      {ti.openGallery}
                    </a>
                  )}
                </div>
                {gallery && gallery.templates.length > 0 && (
                  <input
                    type="search"
                    className="template-search"
                    value={query}
                    placeholder={ti.search}
                    aria-label={ti.search}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                )}
                {galleryError ? (
                  <p className="error-line">
                    {ti.galleryFailed(galleryError)}{' '}
                    <button type="button" className="link-button" onClick={() => setAttempt((n) => n + 1)}>
                      {ti.retry}
                    </button>
                  </p>
                ) : !gallery ? (
                  <p className="muted small">{ti.loading}</p>
                ) : !gallery.templates.length ? (
                  <p className="muted small">{ti.empty}</p>
                ) : !shown.length ? (
                  <p className="muted small">{ti.noMatch}</p>
                ) : (
                  <div className="preset-row">
                    {shown.map((e) => (
                      <div key={e.id} className="preset-card">
                        <button type="button" className="preset-main" disabled={busy !== null} onClick={() => read({ url: e.id })}>
                          <span className="preset-top">
                            <MemberDots agents={e.agents} className="preset-dots" max={6} />
                            <span className="preset-tag preset-tag-source">{e.author}</span>
                          </span>
                          <strong className="preset-name" title={e.name}>
                            {e.name}
                          </strong>
                          {e.description && (
                            <span className="muted small preset-desc" title={e.description}>
                              {e.description}
                            </span>
                          )}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
              <section className="template-import-other">
                <h3>{ti.other}</h3>
                <form
                  className="template-link-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (link.trim()) void read({ url: link.trim() });
                  }}
                >
                  <input
                    value={link}
                    placeholder={ti.linkPlaceholder}
                    aria-label={ti.linkLabel}
                    onChange={(e) => setLink(e.target.value)}
                  />
                  <button type="submit" className="ghost" disabled={busy !== null || !link.trim()}>
                    {busy === 'read' ? ti.reading : ti.read}
                  </button>
                </form>
                <div>
                  <button type="button" className="ghost" disabled={busy !== null} onClick={() => file.current?.click()}>
                    {ti.openFile}
                  </button>
                  <input
                    ref={file}
                    type="file"
                    accept=".json,application/json"
                    hidden
                    data-testid="template-file"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) void openFile(f);
                    }}
                  />
                </div>
              </section>
            </>
          )}
        </div>
        <footer className="template-editor-foot">
          {error ? (
            <span className="error-line" role="alert">
              {error}
            </span>
          ) : (
            busy === 'read' && <span className="muted small">{ti.reading}</span>
          )}
          <button type="button" className="ghost" onClick={onClose}>
            {t.common.cancel}
          </button>
          {reading && (
            <button type="button" className="primary" disabled={busy !== null} onClick={add}>
              {busy === 'add' ? ti.adding : ti.add}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
