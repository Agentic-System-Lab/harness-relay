import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useT } from '../i18n';
import { officeNoticeKind, type OfficeFormat, type OfficeNoticeKind } from '../officeKind';
import type { OfficeBlock, OfficeImage, OfficePreviewData, OfficeRun, OfficeTable } from '../officeTypes';
import { formatBytes } from '../util';
import { DelimitedPreview } from './DelimitedPreview';
import { Loading } from './Loading';
import { PdfPreview } from './PdfPreview';
import { useStackedTables } from './useStackedTables';

const BLOCKS_PER_BATCH = 120;
const SLIDES_PER_BATCH = 30;
const OFFICE_MAX_BYTES_LABEL = 25 * 1024 * 1024;

type ViewState =
  | { state: 'loading' }
  | { state: 'failed'; reason: 'encrypted' | 'too-large' | 'unreadable' }
  | { state: 'ready'; data: OfficePreviewData };

/** Collect every embedded image object inside parsed Office data so we can manage its blob URL lifecycle once. */
function collectImages(data: OfficePreviewData): OfficeImage[] {
  const out: OfficeImage[] = [];
  if (data.kind === 'embedded-image') {
    out.push(data.image);
  } else if (data.kind === 'document') {
    for (const b of data.blocks) if (b.kind === 'image') out.push(b.image);
  } else if (data.kind === 'presentation') {
    for (const s of data.slides) {
      for (const b of s.blocks) if (b.kind === 'image') out.push(b.image);
    }
  }
  return out;
}

/**
 * Pure client-side preview for Office (.docx, .xlsx, .pptx), OpenDocument (.odt, .ods, .odp),
 * RTF (.rtf), and single-file Apple iWork (.pages, .numbers, .key) files in the Files panel.
 * Always displays an explicit notice explaining rendering differences and limitations vs. native Office.
 */
export function OfficePreview({
  url,
  name,
  format,
  download,
  onSummary,
  fallback,
}: {
  url: string;
  name: string;
  format: OfficeFormat;
  download: ReactNode;
  onSummary?: (summary: string | undefined) => void;
  fallback: ReactNode;
}) {
  const t = useT();
  const [view, setView] = useState<ViewState>({ state: 'loading' });
  const [sheetIndex, setSheetIndex] = useState(0);
  const [visibleBlocks, setVisibleBlocks] = useState(BLOCKS_PER_BATCH);
  const [visibleSlides, setVisibleSlides] = useState(SLIDES_PER_BATCH);
  const [iworkPdfPages, setIworkPdfPages] = useState<number>();
  const [blobUrls, setBlobUrls] = useState<Map<OfficeImage, string>>(() => new Map());
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let stop = false;
    const ac = new AbortController();
    setView({ state: 'loading' });
    setSheetIndex(0);
    setVisibleBlocks(BLOCKS_PER_BATCH);
    setVisibleSlides(SLIDES_PER_BATCH);
    setIworkPdfPages(undefined);
    onSummary?.(undefined);

    void (async () => {
      try {
        const office = await import('../office');
        const bytes = await office.officeFileBytes(url, office.OFFICE_PREVIEW_MAX_BYTES, ac.signal);
        if (stop) return;
        const parsed = await office.parseOfficeFile(bytes, format);
        if (stop) return;
        if (!parsed) {
          setView({ state: 'failed', reason: 'unreadable' });
          return;
        }
        setView({ state: 'ready', data: parsed });
      } catch (e) {
        if (stop || ac.signal.aborted) return;
        const code = (e as { code?: string })?.code;
        if (code === 'encrypted') setView({ state: 'failed', reason: 'encrypted' });
        else if (code === 'too-large') setView({ state: 'failed', reason: 'too-large' });
        else setView({ state: 'failed', reason: 'unreadable' });
      }
    })();

    return () => {
      stop = true;
      ac.abort();
    };
  }, [url, format]);

  // Create and revoke local blob: URLs for embedded archive images cleanly.
  useEffect(() => {
    if (view.state !== 'ready') {
      setBlobUrls(new Map());
      return;
    }
    const imgs = collectImages(view.data);
    if (!imgs.length) {
      setBlobUrls(new Map());
      return;
    }
    const urls = new Map<OfficeImage, string>();
    for (const img of imgs) {
      const copy = new Uint8Array(img.bytes.byteLength);
      copy.set(img.bytes);
      urls.set(img, URL.createObjectURL(new Blob([copy], { type: img.mimeType })));
    }
    setBlobUrls(urls);
    return () => {
      for (const u of urls.values()) URL.revokeObjectURL(u);
    };
  }, [view]);

  // Report summary metadata (sheets / rows×cols / slides / embedded PDF pages / cover preview) to FileBrowser's title line.
  const summary = useMemo(() => {
    if (view.state !== 'ready') return undefined;
    const d = view.data;
    if (d.kind === 'spreadsheet') {
      const sheet = d.sheets[sheetIndex] ?? d.sheets[0];
      const parts = [t.files.officeSheets(d.sheets.length)];
      if (sheet && !sheet.empty && sheet.table.headers.length > 0) {
        parts.push(t.files.tableShape(sheet.table.rows.length, sheet.table.headers.length, Boolean(sheet.table.truncated)));
      }
      return parts.join(' · ');
    }
    if (d.kind === 'presentation') return t.files.officeSlides(d.slides.length);
    if (d.kind === 'embedded-pdf') return iworkPdfPages ? t.files.pdfPages(iworkPdfPages) : undefined;
    if (d.kind === 'embedded-image') return t.files.officeCoverPreview;
    return undefined;
  }, [view, sheetIndex, iworkPdfPages, t]);

  useEffect(() => {
    onSummary?.(summary);
  }, [summary, onSummary]);

  // Stack any wide table inside documents or presentation slides when narrower than its min-content width.
  const stackKey =
    view.state === 'ready' && (view.data.kind === 'document' || view.data.kind === 'presentation')
      ? `${view.data.kind}:${visibleBlocks}:${visibleSlides}`
      : null;
  useStackedTables(contentRef, stackKey);

  if (view.state === 'loading') return <Loading />;

  if (view.state === 'failed') {
    if (view.reason === 'encrypted') {
      return (
        <div className="preview-empty preview-unshown">
          <p className="muted">{t.files.officeEncrypted}</p>
          {download}
        </div>
      );
    }
    if (view.reason === 'too-large') {
      return (
        <div className="preview-empty preview-unshown">
          <p className="muted">{t.files.officeTooLarge(formatBytes(OFFICE_MAX_BYTES_LABEL))}</p>
          {download}
        </div>
      );
    }
    return <>{fallback}</>;
  }

  const data = view.data;
  const noticeKind = officeNoticeKind(format, data.kind);
  const noticeText = noticeFor(noticeKind, t.files.officeNotice);

  return (
    <div className={`office-preview office-${data.kind}`}>
      <p className="office-notice small" role="note">
        {noticeText}
      </p>
      {'truncated' in data && data.truncated && <p className="warn-line small">{t.files.officeTruncated}</p>}

      {data.kind === 'document' && (
        <div className="office-doc" ref={contentRef}>
          {data.blocks.length === 0 ? (
            <p className="muted small">{t.files.officeEmptyDoc}</p>
          ) : (
            <>
              <OfficeBlocks blocks={data.blocks.slice(0, visibleBlocks)} blobUrls={blobUrls} name={name} />
              {visibleBlocks < data.blocks.length && (
                <button
                  type="button"
                  className="ghost small-button table-more"
                  onClick={() => setVisibleBlocks((n) => n + BLOCKS_PER_BATCH)}
                >
                  {t.files.officeMoreBlocks(Math.min(BLOCKS_PER_BATCH, data.blocks.length - visibleBlocks))}
                </button>
              )}
            </>
          )}
        </div>
      )}

      {data.kind === 'spreadsheet' && (
        <div className="office-sheet-body">
          {data.sheets.length > 1 && (
            <div className="office-tabs" role="tablist" aria-label={t.files.officeSheetTabs}>
              {data.sheets.map((s, idx) => (
                <button
                  key={`${idx}:${s.name}`}
                  type="button"
                  role="tab"
                  aria-selected={idx === sheetIndex}
                  className={`ghost small-button office-tab ${idx === sheetIndex ? 'on' : ''}`}
                  onClick={() => setSheetIndex(idx)}
                >
                  {s.name}
                </button>
              ))}
            </div>
          )}
          {(() => {
            const active = data.sheets[sheetIndex] ?? data.sheets[0];
            if (!active || active.empty || active.table.headers.length === 0) {
              return <p className="muted small office-empty-sheet">{t.files.officeEmptySheet}</p>;
            }
            return <DelimitedPreview key={`${sheetIndex}:${active.name}`} table={active.table} name={`${name} — ${active.name}`} />;
          })()}
        </div>
      )}

      {data.kind === 'presentation' && (
        <div className="office-slides" ref={contentRef}>
          {data.slides.slice(0, visibleSlides).map((slide) => (
            <article key={slide.index} className="office-slide" aria-label={t.files.officeSlideOf(slide.index, data.slides.length)}>
              <header className="office-slide-head">
                <span className="office-slide-num muted small">{t.files.officeSlideOf(slide.index, data.slides.length)}</span>
                {slide.title && <h3 className="office-slide-title">{slide.title}</h3>}
              </header>
              {slide.blocks.length > 0 && (
                <div className="office-slide-body">
                  <OfficeBlocks blocks={slide.blocks} blobUrls={blobUrls} name={slide.title || name} />
                </div>
              )}
              {slide.notes && (
                <div className="office-slide-notes">
                  <span className="office-slide-notes-label">{t.files.officeNotes}</span>
                  <p>{slide.notes}</p>
                </div>
              )}
            </article>
          ))}
          {visibleSlides < data.slides.length && (
            <button type="button" className="ghost small-button table-more" onClick={() => setVisibleSlides((n) => n + SLIDES_PER_BATCH)}>
              {t.files.officeMoreSlides(Math.min(SLIDES_PER_BATCH, data.slides.length - visibleSlides))}
            </button>
          )}
        </div>
      )}

      {data.kind === 'embedded-pdf' && (
        <PdfPreview
          data={data.pdfBytes}
          onPages={setIworkPdfPages}
          onFailed={() => setView({ state: 'failed', reason: 'unreadable' })}
          fallback={fallback}
        />
      )}

      {data.kind === 'embedded-image' && (
        <div className="office-cover-wrap">
          {blobUrls.get(data.image) ? <img className="office-cover-image" src={blobUrls.get(data.image)} alt={name} /> : <Loading />}
        </div>
      )}
    </div>
  );
}

function noticeFor(
  kind: OfficeNoticeKind,
  notices: { document: string; spreadsheet: string; presentation: string; iworkPdf: string; iworkImage: string },
): string {
  switch (kind) {
    case 'document':
      return notices.document;
    case 'spreadsheet':
      return notices.spreadsheet;
    case 'presentation':
      return notices.presentation;
    case 'iwork-pdf':
      return notices.iworkPdf;
    case 'iwork-image':
      return notices.iworkImage;
  }
}

function OfficeRuns({ runs }: { runs: readonly OfficeRun[] }) {
  return (
    <>
      {runs.map((run, i) => {
        let node: ReactNode = run.text;
        if (run.code) node = <code>{node}</code>;
        if (run.strike) node = <s>{node}</s>;
        if (run.underline) node = <u>{node}</u>;
        if (run.italic) node = <em>{node}</em>;
        if (run.bold) node = <strong>{node}</strong>;
        if (run.href) {
          node = (
            <a href={run.href} target="_blank" rel="noopener noreferrer">
              {node}
            </a>
          );
        }
        return <span key={i}>{node}</span>;
      })}
    </>
  );
}

function OfficeTableView({ table, name }: { table: OfficeTable; name: string }) {
  const t = useT();
  const labels = table.headers.map((header, i) => header.trim() || t.files.tableColumn(i + 1));
  return (
    <div className="office-table-wrap">
      <table aria-label={name}>
        <thead>
          <tr>
            {table.headers.map((h, col) => (
              <th key={col} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        {table.rows.length > 0 && (
          <tbody>
            {table.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {table.headers.map((_, col) => (
                  <td key={col} data-label={labels[col]}>
                    {row[col] ?? ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        )}
      </table>
    </div>
  );
}

function OfficeBlocks({
  blocks,
  blobUrls,
  name,
}: {
  blocks: readonly OfficeBlock[];
  blobUrls: ReadonlyMap<OfficeImage, string>;
  name: string;
}) {
  const t = useT();
  return (
    <>
      {blocks.map((block, idx) => {
        if (block.kind === 'heading') {
          const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
          return (
            <Tag key={idx} className="office-heading">
              <OfficeRuns runs={block.runs} />
            </Tag>
          );
        }
        if (block.kind === 'paragraph') {
          return (
            <p key={idx} className="office-para">
              <OfficeRuns runs={block.runs} />
            </p>
          );
        }
        if (block.kind === 'list') {
          const ListTag = block.ordered ? 'ol' : 'ul';
          return (
            <ListTag key={idx} className="office-list">
              {block.items.map((item, j) => (
                <li key={j} style={item.level ? { marginLeft: `${item.level * 18}px` } : undefined}>
                  <OfficeRuns runs={item.runs} />
                </li>
              ))}
            </ListTag>
          );
        }
        if (block.kind === 'table') {
          return <OfficeTableView key={idx} table={block.table} name={name} />;
        }
        const src = blobUrls.get(block.image);
        if (!src) return null;
        return (
          <figure key={idx} className="office-image-wrap">
            <img src={src} alt={block.image.alt || t.files.officeImage} loading="lazy" />
          </figure>
        );
      })}
    </>
  );
}
