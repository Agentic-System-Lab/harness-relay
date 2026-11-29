import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { useT } from '../i18n';
import { Loading } from './Loading';

/** The largest PDF the Files panel draws (its bytes come to the page whole). */
export const PDF_PREVIEW_MAX_BYTES = 50 * 1024 * 1024;

type State =
  { state: 'loading' } | { state: 'failed' } | { state: 'ready'; doc: PDFDocumentProxy; sizes: { width: number; height: number }[] };

/**
 * A PDF in the Files panel: its pages one under another, each drawn by pdf.js (src/web/pdf.ts, loaded
 * now) when it comes into view, at the panel's width. `url`: its download address; `onPages`: how many
 * pages it has, for the panel's title line; `fallback`: what shows when it cannot be drawn.
 */
export function PdfPreview({ url, onPages, fallback }: { url: string; onPages?: (n: number) => void; fallback: React.ReactNode }) {
  const t = useT();
  const [view, setView] = useState<State>({ state: 'loading' });
  useEffect(() => {
    let stop = false;
    let doc: PDFDocumentProxy | undefined;
    void (async () => {
      try {
        const pdf = await import('../pdf');
        const opened = await pdf.openPdf(await pdf.fileBytes(url, PDF_PREVIEW_MAX_BYTES));
        doc = opened;
        const sizes = await Promise.all(Array.from({ length: opened.numPages }, (_, i) => pdf.pageSize(opened, i + 1)));
        if (stop) return;
        onPages?.(opened.numPages);
        setView({ state: 'ready', doc: opened, sizes });
      } catch {
        if (!stop) setView({ state: 'failed' });
      }
    })();
    return () => {
      stop = true;
      void doc?.loadingTask.destroy();
    };
  }, [url]);

  if (view.state === 'loading') return <Loading />;
  if (view.state === 'failed') return <>{fallback}</>;
  return (
    <div className="pdf-preview" role="document" aria-label={t.files.pdfPages(view.sizes.length)}>
      {view.sizes.map((size, i) => (
        <PdfPage key={i} doc={view.doc} number={i + 1} size={size} label={t.files.pdfPage(i + 1, view.sizes.length)} />
      ))}
    </div>
  );
}

/** One page: its room kept at its shape until it comes into view, then drawn at the width it has. */
function PdfPage({
  doc,
  number,
  size,
  label,
}: {
  doc: PDFDocumentProxy;
  number: number;
  size: { width: number; height: number };
  label: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let width = 0;
    const draw = () => {
      const now = Math.round(el.getBoundingClientRect().width);
      if (!now || now === width) return;
      width = now;
      void import('../pdf').then((pdf) =>
        pdf.renderPage(doc, number, el, now).then(
          () => setDrawn(true),
          () => {},
        ),
      );
    };
    const seen = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && draw(), { rootMargin: '400px 0px' });
    const resized = new ResizeObserver(() => width && draw());
    seen.observe(el);
    resized.observe(el);
    return () => {
      seen.disconnect();
      resized.disconnect();
    };
  }, [doc, number]);
  return (
    <canvas
      ref={canvas}
      className={`pdf-page${drawn ? ' drawn' : ''}`}
      style={{ aspectRatio: `${size.width} / ${size.height}` }}
      role="img"
      aria-label={label}
    />
  );
}
