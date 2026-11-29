import { useEffect, useState } from 'react';
import type { FileRoot, MessageChanges } from '../../shared/types';
import { ApiError, api } from '../api';
import { useT } from '../i18n';
import { RESULT_LIMIT, locateFile, previewLines, resultFiles, type ResultFile } from '../results';
import { formatBytes } from '../util';
import { DownloadIcon } from './icons';
import { Loading } from './Loading';

/** Where a file is for the Files panel: its root's id and its path there. */
export interface FilePlace {
  root: string;
  path: string;
}

/** The largest PDF whose first lines a card reads (its bytes come to the page whole). */
const PDF_LINES_MAX_BYTES = 10 * 1024 * 1024;

/** Each conversation's roots, asked once a while (a turn may add a worktree). */
const rootsAsked = new Map<string, { at: number; roots: Promise<FileRoot[]> }>();
const ROOTS_FOR_MS = 10_000;

function rootsOf(convId: string): Promise<FileRoot[]> {
  const known = rootsAsked.get(convId);
  if (known && Date.now() - known.at < ROOTS_FOR_MS) return known.roots;
  const roots = api.listFiles(convId, 'cwd', '').then((l) => l.roots);
  rootsAsked.set(convId, { at: Date.now(), roots });
  roots.catch(() => rootsAsked.delete(convId));
  return roots;
}

/** Where the Files panel finds an absolute path of a conversation, if it can. */
export async function placeOf(convId: string, absolute: string): Promise<FilePlace | undefined> {
  return locateFile(await rootsOf(convId), absolute);
}

type Preview =
  { state: 'loading' } | { state: 'missing' } | { state: 'ready'; place?: FilePlace; size?: number; lines: string[]; image: boolean };

/**
 * The files a member's reply made (the documents its turn added or changed: the design language's
 * result card), one card each, under the reply: its name, its kind and size, its first lines or a
 * picture, Open (the Files panel, on it) and Download.
 */
export function ResultCards({
  convId,
  changes,
  onOpen,
}: {
  convId: string;
  changes: MessageChanges[] | undefined;
  onOpen: (place: FilePlace) => void;
}) {
  const t = useT();
  const files = resultFiles(changes);
  if (!files.length) return null;
  const shown = files.slice(0, RESULT_LIMIT);
  return (
    <div className="result-cards">
      {shown.map((f) => (
        <ResultCard key={f.path} convId={convId} file={f} onOpen={onOpen} />
      ))}
      {files.length > shown.length && <p className="muted small">{t.results.more(files.length - shown.length)}</p>}
    </div>
  );
}

function ResultCard({ convId, file, onOpen }: { convId: string; file: ResultFile; onOpen: (place: FilePlace) => void }) {
  const t = useT();
  const [preview, setPreview] = useState<Preview>({ state: 'loading' });
  useEffect(() => {
    let stop = false;
    void (async () => {
      try {
        const place = await placeOf(convId, file.path);
        if (!place) {
          if (!stop) setPreview({ state: 'ready', lines: [], image: false });
          return;
        }
        const p = await api.previewFile(convId, place.root, place.path);
        if (stop) return;
        const ready = { state: 'ready' as const, place, size: p.size, image: p.kind === 'image' };
        setPreview({ ...ready, lines: file.lines && p.kind === 'text' ? previewLines(p.text ?? '', file.ext) : [] });
        // A PDF's first lines, read from its first page by pdf.js (loaded now), when it is not too large.
        if (file.ext === 'pdf' && p.size <= PDF_LINES_MAX_BYTES) {
          const pdf = await import('../pdf');
          const lines = await pdf
            .pdfFirstLines(await pdf.fileBytes(api.downloadFileUrl(convId, place.root, place.path), PDF_LINES_MAX_BYTES))
            .catch(() => []);
          if (!stop && lines.length) setPreview({ ...ready, lines });
        }
      } catch (e) {
        if (!stop)
          setPreview(e instanceof ApiError && e.status === 404 ? { state: 'missing' } : { state: 'ready', lines: [], image: false });
      }
    })();
    return () => {
      stop = true;
    };
  }, [convId, file.path, file.lines, file.ext]);

  const ready = preview.state === 'ready' ? preview : undefined;
  const place = ready?.place;
  const meta = [file.ext.toUpperCase(), ready?.size !== undefined ? formatBytes(ready.size) : ''].filter(Boolean).join(' · ');
  return (
    <section className="result-card" aria-label={file.name}>
      <header className="result-card-head">
        <FileGlyph />
        <strong className="result-card-name" title={file.path}>
          {file.name}
        </strong>
        <span className="muted small">{meta}</span>
      </header>
      {preview.state === 'loading' && <Loading />}
      {preview.state === 'missing' && <p className="muted small">{t.results.missing}</p>}
      {ready && ready.lines.length > 0 && (
        <div className="result-card-preview">
          {ready.lines.map((line, i) => (
            <p key={i}>{line}</p>
          ))}
        </div>
      )}
      {ready?.image && place && <img className="result-card-image" src={api.rawFileUrl(convId, place.root, place.path)} alt="" />}
      {place && (
        <div className="result-card-actions">
          <button type="button" className="ghost small-button" onClick={() => onOpen(place)}>
            {t.results.open}
          </button>
          <a className="ghost small-button button-link" href={api.downloadFileUrl(convId, place.root, place.path)} download={file.name}>
            <DownloadIcon size={14} />
            {t.results.download}
          </a>
        </div>
      )}
    </section>
  );
}

/** A page with its corner folded: a file. */
function FileGlyph() {
  return (
    <svg
      className="result-card-icon"
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
      <path d="M14 3v5h5M9 13h6M9 17h4" />
    </svg>
  );
}
