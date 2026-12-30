import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { useT } from '../i18n';
import { Loading } from './Loading';

/** The largest PDF the Files panel draws (its bytes come to the page whole). */
export const PDF_PREVIEW_MAX_BYTES = 50 * 1024 * 1024;

/** Maximum number of decoded page canvases retained at once around the viewport (prevents multi-GB GPU/RAM spikes). */
const MAX_DRAWN_PAGES = 16;

type State =
  { state: 'loading' } | { state: 'failed' } | { state: 'ready'; doc: PDFDocumentProxy; sizes: { width: number; height: number }[] };

/**
 * A PDF in the Files panel: its pages one under another, each drawn by pdf.js (src/web/pdf.ts, loaded
 * now) when it comes into view, at the panel's width. `url`: its download address; `onPages`: how many
 * pages it has, for the panel's title line; `fallback`: what shows when it cannot be drawn.
 */
export function PdfPreview({
  url,
  data,
  onPages,
  onFailed,
  fallback,
}: {
  url?: string;
  data?: Uint8Array;
  onPages?: (n: number) => void;
  onFailed?: () => void;
  fallback: React.ReactNode;
}) {
  const t = useT();
  const [view, setView] = useState<State>({ state: 'loading' });
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let stop = false;
    let doc: PDFDocumentProxy | undefined;
    const ac = new AbortController();
    setView({ state: 'loading' });
    void (async () => {
      try {
        const pdf = await import('../pdf');
        const bytes = data ? data.slice() : url ? await pdf.fileBytes(url, PDF_PREVIEW_MAX_BYTES, ac.signal) : null;
        if (!bytes || stop) return;
        const opened = await pdf.openPdf(bytes);
        if (stop) {
          void opened.loadingTask.destroy();
          return;
        }
        doc = opened;
        const sizes = await Promise.all(Array.from({ length: opened.numPages }, (_, i) => pdf.pageSize(opened, i + 1)));
        if (stop) {
          void opened.loadingTask.destroy();
          doc = undefined;
          return;
        }
        onPages?.(opened.numPages);
        setView({ state: 'ready', doc: opened, sizes });
      } catch {
        if (!stop) {
          setView({ state: 'failed' });
          onFailed?.();
        }
      }
    })();
    return () => {
      stop = true;
      ac.abort();
      void doc?.loadingTask.destroy();
      doc = undefined;
    };
  }, [url, data]);

  // Share one IntersectionObserver + one ResizeObserver across all pages and reclaim offscreen canvases.
  useEffect(() => {
    if (view.state !== 'ready') return;
    const container = containerRef.current;
    if (!container) return;
    const doc = view.doc;
    let disposed = false;
    const canvases = new Map<number, HTMLCanvasElement>();
    const renderedWidths = new Map<number, number>();
    const visible = new Set<number>();
    const inFlight = new Map<number, { ac: AbortController; done: Promise<void> }>();
    const drawnOrder: number[] = [];

    const touchOrder = (pageNum: number) => {
      const idx = drawnOrder.indexOf(pageNum);
      if (idx >= 0) drawnOrder.splice(idx, 1);
      drawnOrder.push(pageNum);
    };

    const evictFarPages = () => {
      while (drawnOrder.length > MAX_DRAWN_PAGES) {
        const victimIdx = drawnOrder.findIndex((p) => !visible.has(p));
        if (victimIdx < 0) break;
        const victim = drawnOrder.splice(victimIdx, 1)[0]!;
        inFlight.get(victim)?.ac.abort();
        inFlight.delete(victim);
        renderedWidths.delete(victim);
        const canvas = canvases.get(victim);
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
          canvas.classList.remove('drawn');
        }
        void import('../pdf').then((pdf) => {
          // Re-check before cleaning up: rapid scrolling may have re-entered and started rendering `victim`.
          if (disposed || visible.has(victim) || inFlight.has(victim) || renderedWidths.has(victim)) return;
          return pdf.cleanupPage(doc, victim);
        });
      }
    };

    const drawPage = (pageNum: number) => {
      if (disposed) return;
      const canvas = canvases.get(pageNum);
      if (!canvas) return;
      const now = Math.round(canvas.getBoundingClientRect().width);
      if (!now || renderedWidths.get(pageNum) === now) return;
      const prev = inFlight.get(pageNum);
      prev?.ac.abort();
      const ac = new AbortController();
      renderedWidths.set(pageNum, now);
      touchOrder(pageNum);
      evictFarPages();
      // Serialize renders on the same `<canvas>`: wait for any cancelled RenderTask to settle before starting a new one.
      const done = (async () => {
        if (prev) await prev.done.catch(() => {});
        if (disposed || ac.signal.aborted) return;
        const pdf = await import('../pdf');
        if (disposed || ac.signal.aborted) return;
        await pdf.renderPage(doc, pageNum, canvas, now, ac.signal);
      })().then(
        () => {
          if (inFlight.get(pageNum)?.ac === ac) inFlight.delete(pageNum);
          if (!disposed && !ac.signal.aborted) canvas.classList.add('drawn');
        },
        () => {
          if (inFlight.get(pageNum)?.ac === ac) {
            inFlight.delete(pageNum);
            if (renderedWidths.get(pageNum) === now) renderedWidths.delete(pageNum);
          }
        },
      );
      inFlight.set(pageNum, { ac, done });
    };

    const seen = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const pageNum = Number((entry.target as HTMLElement).dataset.page);
          if (!pageNum) continue;
          if (entry.isIntersecting) {
            visible.add(pageNum);
            drawPage(pageNum);
          } else {
            visible.delete(pageNum);
          }
        }
        evictFarPages();
      },
      { rootMargin: '400px 0px' },
    );

    const resized = new ResizeObserver(() => {
      for (const pageNum of visible) drawPage(pageNum);
    });
    resized.observe(container);

    const nodes = container.querySelectorAll<HTMLCanvasElement>('canvas.pdf-page[data-page]');
    nodes.forEach((node) => {
      const pageNum = Number(node.dataset.page);
      if (!pageNum) return;
      canvases.set(pageNum, node);
      seen.observe(node);
    });

    return () => {
      disposed = true;
      seen.disconnect();
      resized.disconnect();
      for (const entry of inFlight.values()) entry.ac.abort();
      inFlight.clear();
      for (const canvas of canvases.values()) {
        canvas.width = 0;
        canvas.height = 0;
      }
      canvases.clear();
    };
  }, [view]);

  if (view.state === 'loading') return <Loading />;
  if (view.state === 'failed') return <>{fallback}</>;
  return (
    <div ref={containerRef} className="pdf-preview" role="document" aria-label={t.files.pdfPages(view.sizes.length)}>
      {view.sizes.map((size, i) => (
        <canvas
          key={i}
          data-page={i + 1}
          className="pdf-page"
          style={{ aspectRatio: `${size.width} / ${size.height}` }}
          role="img"
          aria-label={t.files.pdfPage(i + 1, view.sizes.length)}
        />
      ))}
    </div>
  );
}
