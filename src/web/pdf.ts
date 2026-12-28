// PDF files in the app (the Files panel's preview, a result card's first lines), drawn by pdf.js in the
// page. Loaded only when a PDF is shown. The file's bytes come through the app's own download route, so a
// PDF never opens as a document of its own on the app's origin (every file the server hands over keeps its
// `sandbox` policy), and pdf.js runs none of a PDF's own scripts or forms (no scripting, no XFA).
import { GlobalWorkerOptions, getDocument, type PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { matchCidCollections } from './pdfFix';
import { pdfLines } from './pdfText';

GlobalWorkerOptions.workerSrc = workerUrl;

type Loader = () => Promise<string>;

/**
 * The data pdf.js asks for by name, bundled with the app (each file its own asset, loaded when asked for):
 * the character maps of CJK fonts a PDF names without embedding them, the standard fonts, its decoders.
 */
const BUNDLED: Record<string, Record<string, Loader>> = {
  cMapUrl: import.meta.glob<string>('../../node_modules/pdfjs-dist/cmaps/*.bcmap', { query: '?url', import: 'default' }),
  standardFontDataUrl: import.meta.glob<string>(
    ['../../node_modules/pdfjs-dist/standard_fonts/*.pfb', '../../node_modules/pdfjs-dist/standard_fonts/*.ttf'],
    {
      query: '?url',
      import: 'default',
    },
  ),
  wasmUrl: import.meta.glob<string>('../../node_modules/pdfjs-dist/wasm/*.wasm', { query: '?url', import: 'default' }),
};

/** pdf.js's `BinaryDataFactory`: its data from the app's own bundle, never from elsewhere. */
class BundledData {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const files = BUNDLED[kind] ?? {};
    const key = Object.keys(files).find((path) => path.endsWith(`/${filename}`));
    if (!key) throw new Error(`pdf.js asked for ${kind} ${filename}, which the app does not bundle`);
    const res = await fetch(await files[key]!());
    if (!res.ok) throw new Error(`pdf.js data ${filename}: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

/** A PDF's document, from its bytes. */
export function openPdf(data: Uint8Array): Promise<PDFDocumentProxy> {
  return getDocument({
    // A CJK font whose collection differs from its encoding's reads as other characters: matched first.
    data: matchCidCollections(data),
    BinaryDataFactory: BundledData,
    // Named for pdf.js, which fetches nothing itself with a factory of its own.
    cMapUrl: 'bundled/',
    cMapPacked: true,
    standardFontDataUrl: 'bundled/',
    wasmUrl: 'bundled/',
    useWorkerFetch: false,
    enableXfa: false,
    verbosity: 0,
  }).promise;
}

/** Draws a page on a canvas `cssWidth` pixels wide (sharp on a high-density screen, at most twice). */
export async function renderPage(
  doc: PDFDocumentProxy,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  cssWidth: number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return;
  const page = await doc.getPage(pageNumber);
  if (signal?.aborted) return;
  const natural = page.getViewport({ scale: 1 });
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const viewport = page.getViewport({ scale: (cssWidth / natural.width) * ratio });
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const task = page.render({ canvas, viewport });
  const onAbort = () => task.cancel();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    await task.promise;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

/** Release pdf.js page caches for an offscreen page whose canvas has been cleared. */
export async function cleanupPage(doc: PDFDocumentProxy, pageNumber: number): Promise<void> {
  try {
    const page = await doc.getPage(pageNumber);
    page.cleanup();
  } catch {
    /* document already destroyed */
  }
}

/** A page's size at scale 1, for the room its canvas takes before it is drawn. */
export async function pageSize(doc: PDFDocumentProxy, pageNumber: number): Promise<{ width: number; height: number }> {
  const { width, height } = (await doc.getPage(pageNumber)).getViewport({ scale: 1 });
  return { width, height };
}

/** The first lines of a PDF's first page with words in them (a result card's preview). */
export async function pdfFirstLines(data: Uint8Array, max = 3): Promise<string[]> {
  const doc = await openPdf(data);
  try {
    const page = await doc.getPage(1);
    const content = await page.getTextContent();
    page.cleanup();
    const pieces = content.items.flatMap((item) =>
      'str' in item
        ? [
            {
              text: item.str,
              x: item.transform[4] as number,
              y: item.transform[5] as number,
              height: item.height || Math.abs(item.transform[3] as number),
              eol: item.hasEOL,
            },
          ]
        : [],
    );
    return pdfLines(pieces).slice(0, max);
  } finally {
    void doc.loadingTask.destroy();
  }
}

/** A file's bytes through the app's download route (`url`), at most `maxBytes`. */
export async function fileBytes(url: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
  const res = await fetch(url, { credentials: 'same-origin', signal });
  if (!res.ok) throw new Error(`${res.status}`);
  const size = Number(res.headers.get('content-length') ?? 0);
  if (size > maxBytes) {
    void res.body?.cancel();
    throw new Error('too large');
  }
  const data = new Uint8Array(await res.arrayBuffer());
  if (data.byteLength > maxBytes) throw new Error('too large');
  return data;
}
