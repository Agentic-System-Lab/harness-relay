import { useEffect, useState } from 'react';
import type { FileRoot, MessageChanges } from '../../shared/types';
import { ApiError, api } from '../api';
import { useT } from '../i18n';
import { officeFormat } from '../officeKind';
import { RESULT_LIMIT, locateResult, previewLines, resultFiles, type ResultFile } from '../results';
import { formatBytes } from '../util';
import { DownloadIcon } from './icons';
import { Loading } from './Loading';

/** Where a file is for the Files panel: its root's id and its path there. */
export interface FilePlace {
  root: string;
  path: string;
}

/** The largest PDF or Office file whose opening lines a card reads (its bytes come to the page whole). */
const BINARY_LINES_MAX_BYTES = 10 * 1024 * 1024;

/**
 * Each conversation's roots, asked once a while, and again once its worktrees changed (`worktreesKey()`:
 * a turn may add one, applying a result removes it).
 */
const rootsAsked = new Map<string, { at: number; worktrees: string; roots: Promise<FileRoot[]> }>();
const ROOTS_FOR_MS = 10_000;
const MAX_ROOTS_ASKED = 64;

function rootsOf(convId: string, worktrees: string): Promise<FileRoot[]> {
  const now = Date.now();
  const known = rootsAsked.get(convId);
  if (known && known.worktrees === worktrees && now - known.at < ROOTS_FOR_MS) return known.roots;
  for (const [k, v] of rootsAsked) if (now - v.at >= ROOTS_FOR_MS) rootsAsked.delete(k);
  const roots = api.listFiles(convId, 'cwd', '').then((l) => l.roots);
  rootsAsked.delete(convId);
  rootsAsked.set(convId, { at: now, worktrees, roots });
  while (rootsAsked.size > MAX_ROOTS_ASKED) {
    const oldest = rootsAsked.keys().next().value;
    if (oldest === undefined) break;
    rootsAsked.delete(oldest);
  }
  roots.catch(() => rootsAsked.delete(convId));
  return roots;
}

/** Where the Files panel finds a reply's result, if it can: in its worktree while it is there (`locateResult()`). */
async function placeOf(convId: string, file: ResultFile, worktrees: string): Promise<FilePlace | undefined> {
  return locateResult(await rootsOf(convId, worktrees), file);
}

type Preview =
  | { state: 'loading' }
  | { state: 'missing' }
  | { state: 'ready'; place?: FilePlace; size?: number; lines: string[]; image: boolean; blobImageUrl?: string };

/**
 * The files a member's reply made (the documents its turn added or changed: the design language's
 * result card), one card each, under the reply: its name, its kind and size, its first lines or a
 * picture, Open (the Files panel, on it) and Download.
 */
export function ResultCards({
  convId,
  changes,
  owner,
  worktrees,
  onOpen,
}: {
  convId: string;
  changes: MessageChanges[] | undefined;
  /** Whose worktrees the reply's isolated changes are in (`resultOwner()`). */
  owner: string | undefined;
  /** The conversation's worktrees (`worktreesKey()`): a card looks for its file again when they change. */
  worktrees: string;
  onOpen: (place: FilePlace) => void;
}) {
  const t = useT();
  const files = resultFiles(changes, owner);
  if (!files.length) return null;
  const shown = files.slice(0, RESULT_LIMIT);
  return (
    <div className="result-cards">
      {shown.map((f) => (
        <ResultCard key={f.path} convId={convId} file={f} worktrees={worktrees} onOpen={onOpen} />
      ))}
      {files.length > shown.length && <p className="muted small">{t.results.more(files.length - shown.length)}</p>}
    </div>
  );
}

function ResultCard({
  convId,
  file,
  worktrees,
  onOpen,
}: {
  convId: string;
  file: ResultFile;
  worktrees: string;
  onOpen: (place: FilePlace) => void;
}) {
  const t = useT();
  const [preview, setPreview] = useState<Preview>({ state: 'loading' });
  useEffect(() => {
    let stop = false;
    let blobUrl: string | undefined;
    const ac = new AbortController();
    void (async () => {
      try {
        const place = await placeOf(convId, file, worktrees);
        if (!place) {
          if (!stop) setPreview({ state: 'ready', lines: [], image: false });
          return;
        }
        const p = await api.previewFile(convId, place.root, place.path);
        if (stop) return;
        const ready = { state: 'ready' as const, place, size: p.size, image: p.kind === 'image' };
        setPreview({ ...ready, lines: file.lines && p.kind === 'text' ? previewLines(p.text ?? '', file.ext) : [] });
        // A PDF's first lines, read from its first page by pdf.js (loaded now), when it is not too large.
        if (file.ext === 'pdf' && p.size <= BINARY_LINES_MAX_BYTES) {
          try {
            const pdf = await import('../pdf');
            const bytes = await pdf.fileBytes(api.downloadFileUrl(convId, place.root, place.path), BINARY_LINES_MAX_BYTES, ac.signal);
            if (stop) return;
            const lines = await pdf.pdfFirstLines(bytes).catch(() => []);
            if (!stop && lines.length) setPreview({ ...ready, lines });
          } catch {
            // Keep the ready card with place, size, and Open/Download actions.
          }
        } else if (officeFormat(file.name) && p.size <= BINARY_LINES_MAX_BYTES) {
          // Office / OpenDocument / RTF / Apple iWork opening lines (or embedded iWork cover image).
          try {
            const office = await import('../office');
            const bytes = await office.officeFileBytes(
              api.downloadFileUrl(convId, place.root, place.path),
              BINARY_LINES_MAX_BYTES,
              ac.signal,
            );
            if (stop) return;
            const card = await office.officeCardPreview(bytes, file.name);
            if (stop) return;
            if (card.lines.length) {
              setPreview({ ...ready, lines: card.lines });
            } else if (card.image) {
              const copy = new Uint8Array(card.image.bytes.byteLength);
              copy.set(card.image.bytes);
              blobUrl = URL.createObjectURL(new Blob([copy], { type: card.image.mimeType }));
              setPreview({ ...ready, lines: [], blobImageUrl: blobUrl });
            }
          } catch {
            // Keep the ready card with place, size, and Open/Download actions.
          }
        }
      } catch (e) {
        if (!stop)
          setPreview(e instanceof ApiError && e.status === 404 ? { state: 'missing' } : { state: 'ready', lines: [], image: false });
      }
    })();
    return () => {
      stop = true;
      ac.abort();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [convId, file.path, file.name, file.worktree, file.lines, file.ext, worktrees]);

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
      {!ready?.image && ready?.blobImageUrl && <img className="result-card-image" src={ready.blobImageUrl} alt="" />}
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
