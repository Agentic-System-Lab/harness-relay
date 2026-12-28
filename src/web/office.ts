// Client-side Office / OpenDocument / RTF / Apple iWork parser (lazy-loaded by OfficePreview and ResultCard).
// Pure TypeScript, zero DOM usage, zero external dependencies, strict resource caps and XSS-safe output.

import { officeFormat, safeOfficeHref, safeOfficeImageMime, type OfficeFormat } from './officeKind';
import type { OfficeBlock, OfficeImage, OfficePreviewData, OfficeRun, OfficeSheet, OfficeSlide, OfficeTable } from './officeTypes';
import { parseRtf } from './rtf';
import { parseXml, xmlAll, xmlAttr, xmlChild, xmlChildren, xmlFind, xmlNamespacedAttr, xmlText, type XmlElement } from './xml';
import { openZip, resolveZipPath, type ZipArchive } from './zipRead';

export type { OfficeBlock, OfficeFormat, OfficeImage, OfficePreviewData, OfficeRun, OfficeSheet, OfficeSlide, OfficeTable };

/** Parse an integer XML attribute safely without NaN propagation. */
function safeInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

/** Maximum file size fetched into the browser for full Office preview (25 MB). */
export const OFFICE_PREVIEW_MAX_BYTES = 25 * 1024 * 1024;
/** Maximum file size fetched into the browser for a ResultCard opening preview (10 MB). */
export const OFFICE_LINES_MAX_BYTES = 10 * 1024 * 1024;

export const MAX_OFFICE_SHEETS = 50;
export const MAX_OFFICE_ROWS = 5_000;
export const MAX_OFFICE_COLS = 200;
export const MAX_OFFICE_BLOCKS = 2_000;
export const MAX_OFFICE_SLIDES = 200;
const MAX_EMBEDDED_IMAGES = 100;
const MAX_SINGLE_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_XML_ENTRY_BYTES = 16 * 1024 * 1024;

export type OfficeErrorCode = 'encrypted' | 'too-large' | 'unreadable';

export class OfficeParseError extends Error {
  readonly code: OfficeErrorCode;
  constructor(code: OfficeErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Detect OLE2 Compound Document header (used by encrypted OOXML files). */
function isOle2Compound(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 &&
    bytes[5] === 0xb1 &&
    bytes[6] === 0x1a &&
    bytes[7] === 0xe1
  );
}

/** Heuristic check for UTF-16LE `EncryptedPackage` inside an OLE2 container (password-protected OOXML). */
function containsEncryptedPackage(bytes: Uint8Array): boolean {
  const needle = 'E\0n\0c\0r\0y\0p\0t\0e\0d\0P\0a\0c\0k\0a\0g\0e';
  const scanLen = Math.min(bytes.byteLength, 256 * 1024);
  const latin = new TextDecoder('latin1').decode(bytes.subarray(0, scanLen));
  return latin.includes(needle);
}

/** Fetch an Office file's bytes from the app's download endpoint, enforcing `maxBytes`. */
export async function officeFileBytes(url: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
  const res = await fetch(url, { credentials: 'same-origin', signal });
  if (!res.ok) throw new OfficeParseError('unreadable', `HTTP ${res.status}`);
  const len = Number(res.headers.get('content-length') ?? 0);
  if (len > maxBytes) {
    void res.body?.cancel();
    throw new OfficeParseError('too-large', 'File exceeds preview size limit');
  }
  const data = new Uint8Array(await res.arrayBuffer());
  if (data.byteLength > maxBytes) throw new OfficeParseError('too-large', 'File exceeds preview size limit');
  return data;
}

// ---------------------------------------------------------------------------
// Shared XML / relationship / table helpers
// ---------------------------------------------------------------------------

interface RelTarget {
  target: string;
  type: string;
  external: boolean;
}

async function readRels(zip: ZipArchive, relsPath: string): Promise<Map<string, RelTarget>> {
  const out = new Map<string, RelTarget>();
  const text = await zip.readText(relsPath, MAX_XML_ENTRY_BYTES).catch(() => null);
  if (!text) return out;
  const root = parseXml(text);
  if (!root) return out;
  for (const rel of xmlChildren(root, 'Relationship')) {
    const id = xmlAttr(rel, 'Id');
    const target = xmlAttr(rel, 'Target');
    if (!id || !target) continue;
    out.set(id, {
      target,
      type: xmlAttr(rel, 'Type') ?? '',
      external: (xmlAttr(rel, 'TargetMode') ?? '').toLowerCase() === 'external',
    });
  }
  return out;
}

function relsPathFor(partPath: string): string {
  const slash = partPath.lastIndexOf('/');
  if (slash < 0) return `_rels/${partPath}.rels`;
  return `${partPath.slice(0, slash)}/_rels/${partPath.slice(slash + 1)}.rels`;
}

function normalizeTable(rows: string[][], truncated = false): OfficeTable {
  // Trim completely empty trailing rows.
  let end = rows.length;
  while (end > 0 && rows[end - 1]!.every((c) => !c.trim())) end--;
  const used = rows.slice(0, end);
  if (!used.length) return { headers: [], rows: [], ...(truncated ? { truncated: true } : {}) };

  // Compute rightmost non-empty column across all rows.
  let maxCol = 0;
  for (const r of used) {
    for (let c = r.length - 1; c >= maxCol; c--) {
      if ((r[c] ?? '').trim()) {
        maxCol = c + 1;
        break;
      }
    }
  }
  const cols = Math.min(Math.max(maxCol, 1), MAX_OFFICE_COLS);
  const first = used[0]!.slice(0, cols);
  const headers = first.length === cols ? first : [...first, ...Array<string>(cols - first.length).fill('')];
  const body = used.slice(1).map((r) => {
    const sliced = r.slice(0, cols);
    let last = sliced.length;
    while (last > 0 && !sliced[last - 1]) last--;
    return sliced.slice(0, last);
  });
  return { headers, rows: body, ...(truncated ? { truncated: true } : {}) };
}

function isMonospaceFont(fontName: string | undefined): boolean {
  if (!fontName) return false;
  return /\b(courier|consolas|menlo|monaco|monospace|fira\s*code|jetbrains\s*mono|sf\s*mono|source\s*code|dejavu\s*sans\s*mono|inconsolata)\b/i.test(
    fontName,
  );
}

function runsText(runs: readonly OfficeRun[]): string {
  return runs.map((r) => r.text).join('');
}

function compactRuns(runs: OfficeRun[]): OfficeRun[] {
  const out: OfficeRun[] = [];
  for (const r of runs) {
    if (!r.text) continue;
    const prev = out[out.length - 1];
    if (
      prev &&
      Boolean(prev.bold) === Boolean(r.bold) &&
      Boolean(prev.italic) === Boolean(r.italic) &&
      Boolean(prev.underline) === Boolean(r.underline) &&
      Boolean(prev.strike) === Boolean(r.strike) &&
      Boolean(prev.code) === Boolean(r.code) &&
      prev.href === r.href
    ) {
      prev.text += r.text;
    } else {
      out.push({ ...r });
    }
  }
  return out;
}

class ImageLoader {
  private count = 0;
  private readonly cache = new Map<string, OfficeImage | null>();
  constructor(private readonly zip: ZipArchive) {}

  async load(archivePath: string, alt?: string): Promise<OfficeImage | null> {
    const mimeType = safeOfficeImageMime(archivePath);
    if (!mimeType) return null;
    const cached = this.cache.get(archivePath);
    if (cached !== undefined) return cached ? { ...cached, ...(alt ? { alt } : {}) } : null;
    if (this.count >= MAX_EMBEDDED_IMAGES) return null;
    try {
      const bytes = await this.zip.readBytes(archivePath, MAX_SINGLE_IMAGE_BYTES);
      if (!bytes || !bytes.byteLength) {
        this.cache.set(archivePath, null);
        return null;
      }
      this.count++;
      const img: OfficeImage = { bytes, mimeType, ...(alt ? { alt } : {}) };
      this.cache.set(archivePath, img);
      return img;
    } catch {
      this.cache.set(archivePath, null);
      return null;
    }
  }
}

// ---------------------------------------------------------------------------
// DOCX parser
// ---------------------------------------------------------------------------

function headingLevelFromStyle(
  styleId: string | undefined,
  styles: Map<string, { name?: string; outline?: number }>,
): 1 | 2 | 3 | 4 | 5 | 6 | undefined {
  if (!styleId) return undefined;
  const info = styles.get(styleId);
  if (info?.outline !== undefined && info.outline >= 0 && info.outline <= 5) {
    return (info.outline + 1) as 1 | 2 | 3 | 4 | 5 | 6;
  }
  const candidates = [styleId, info?.name ?? ''];
  for (const cand of candidates) {
    const m = /^(?:heading|標題)\s*([1-6])$/i.exec(cand.trim());
    if (m) return Number(m[1]) as 1 | 2 | 3 | 4 | 5 | 6;
    if (/^title$/i.test(cand.trim())) return 1;
    if (/^subtitle$/i.test(cand.trim())) return 2;
  }
  return undefined;
}

function parseDocxRun(rEl: XmlElement, href?: string): OfficeRun[] {
  const rPr = xmlChild(rEl, 'rPr');
  const flagOn = (tag: string): boolean => {
    const el = rPr ? xmlChild(rPr, tag) : undefined;
    if (!el) return false;
    const val = (xmlAttr(el, 'val') ?? '').toLowerCase();
    return val !== '0' && val !== 'false' && val !== 'none';
  };
  const bold = flagOn('b');
  const italic = flagOn('i');
  const underline = flagOn('u');
  const strike = flagOn('strike') || flagOn('dstrike');
  const rFonts = rPr ? xmlChild(rPr, 'rFonts') : undefined;
  const code = isMonospaceFont(rFonts ? (xmlAttr(rFonts, 'ascii') ?? xmlAttr(rFonts, 'hAnsi')) : undefined);

  let text = '';
  for (const child of rEl.children) {
    if (typeof child === 'string') continue;
    if (child.local === 't' || child.local === 'instrText') {
      if (child.local === 't') text += xmlText(child);
    } else if (child.local === 'tab') {
      text += '\t';
    } else if (child.local === 'br' || child.local === 'cr') {
      text += '\n';
    } else if (child.local === 'noBreakHyphen') {
      text += '-';
    }
  }
  if (!text) return [];
  const run: OfficeRun = { text };
  if (bold) run.bold = true;
  if (italic) run.italic = true;
  if (underline) run.underline = true;
  if (strike) run.strike = true;
  if (code) run.code = true;
  if (href) run.href = href;
  return [run];
}

async function parseDocx(zip: ZipArchive): Promise<OfficePreviewData | null> {
  const rootRels = await readRels(zip, '_rels/.rels');
  let docPath = 'word/document.xml';
  for (const rel of rootRels.values()) {
    if (!rel.external && rel.type.endsWith('/officeDocument')) {
      const resolved = resolveZipPath('', rel.target);
      if (resolved && zip.has(resolved)) {
        docPath = resolved;
        break;
      }
    }
  }

  const docText = await zip.readText(docPath, MAX_XML_ENTRY_BYTES);
  if (!docText) return null;
  const docRoot = parseXml(docText);
  const body = docRoot ? xmlFind(docRoot, 'body') : undefined;
  if (!body) return null;

  const rels = await readRels(zip, relsPathFor(docPath));
  const images = new ImageLoader(zip);

  // Parse styles for heading detection.
  const styles = new Map<string, { name?: string; outline?: number }>();
  const stylesText = await zip.readText(resolveZipPath(docPath, 'styles.xml') ?? 'word/styles.xml', MAX_XML_ENTRY_BYTES).catch(() => null);
  if (stylesText) {
    const stylesRoot = parseXml(stylesText);
    if (stylesRoot) {
      for (const st of xmlChildren(stylesRoot, 'style')) {
        const id = xmlAttr(st, 'styleId');
        if (!id) continue;
        const nameEl = xmlChild(st, 'name');
        const pPr = xmlChild(st, 'pPr');
        const outlineEl = pPr ? xmlChild(pPr, 'outlineLvl') : undefined;
        const outlineRaw = outlineEl ? xmlAttr(outlineEl, 'val') : undefined;
        const outline = outlineRaw !== undefined && /^\d+$/.test(outlineRaw) ? Number(outlineRaw) : undefined;
        styles.set(id, { name: nameEl ? xmlAttr(nameEl, 'val') : undefined, outline });
      }
    }
  }

  // Parse numbering definitions to distinguish ordered vs bulleted lists.
  const abstractOrdered = new Map<string, Map<number, boolean>>();
  const numToAbstract = new Map<string, string>();
  const numText = await zip
    .readText(resolveZipPath(docPath, 'numbering.xml') ?? 'word/numbering.xml', MAX_XML_ENTRY_BYTES)
    .catch(() => null);
  if (numText) {
    const numRoot = parseXml(numText);
    if (numRoot) {
      for (const abs of xmlChildren(numRoot, 'abstractNum')) {
        const id = xmlAttr(abs, 'abstractNumId');
        if (!id) continue;
        const lvls = new Map<number, boolean>();
        for (const lvl of xmlChildren(abs, 'lvl')) {
          const ilvl = Number(xmlAttr(lvl, 'ilvl') ?? 0);
          const fmtEl = xmlChild(lvl, 'numFmt');
          const fmt = (fmtEl ? xmlAttr(fmtEl, 'val') : '')?.toLowerCase() ?? '';
          lvls.set(ilvl, fmt !== '' && fmt !== 'bullet' && fmt !== 'none');
        }
        abstractOrdered.set(id, lvls);
      }
      for (const num of xmlChildren(numRoot, 'num')) {
        const id = xmlAttr(num, 'numId');
        const absEl = xmlChild(num, 'abstractNumId');
        const absId = absEl ? xmlAttr(absEl, 'val') : undefined;
        if (id && absId) numToAbstract.set(id, absId);
      }
    }
  }

  const blocks: OfficeBlock[] = [];
  let truncated = false;

  const extractParagraphContent = async (pEl: XmlElement): Promise<{ runs: OfficeRun[]; pics: OfficeImage[] }> => {
    const runs: OfficeRun[] = [];
    const pics: OfficeImage[] = [];

    const collectFromRun = async (rEl: XmlElement, href?: string) => {
      runs.push(...parseDocxRun(rEl, href));
      for (const drawing of xmlAll(rEl, 'drawing')) {
        const docPr = xmlFind(drawing, 'docPr');
        const alt = docPr ? (xmlAttr(docPr, 'descr') ?? xmlAttr(docPr, 'name')) : undefined;
        for (const blip of xmlAll(drawing, 'blip')) {
          const rId = xmlNamespacedAttr(blip, 'embed');
          const rel = rId ? rels.get(rId) : undefined;
          if (!rel || rel.external) continue;
          const target = resolveZipPath(docPath, rel.target);
          if (!target) continue;
          const img = await images.load(target, alt);
          if (img) pics.push(img);
        }
      }
      for (const imagedata of xmlAll(rEl, 'imagedata')) {
        const rId = xmlNamespacedAttr(imagedata, 'id');
        const rel = rId ? rels.get(rId) : undefined;
        if (!rel || rel.external) continue;
        const target = resolveZipPath(docPath, rel.target);
        if (!target) continue;
        const img = await images.load(target, xmlAttr(imagedata, 'title'));
        if (img) pics.push(img);
      }
    };

    for (const child of pEl.children) {
      if (typeof child === 'string') continue;
      if (child.local === 'r') {
        await collectFromRun(child);
      } else if (child.local === 'hyperlink') {
        const rId = xmlNamespacedAttr(child, 'id');
        const rel = rId ? rels.get(rId) : undefined;
        const href = rel ? safeOfficeHref(rel.target) : undefined;
        for (const r of xmlAll(child, 'r')) await collectFromRun(r, href);
      } else if (child.local === 'sdt' || child.local === 'ins' || child.local === 'smartTag') {
        for (const r of xmlAll(child, 'r')) await collectFromRun(r);
      }
    }
    return { runs: compactRuns(runs), pics };
  };

  const walkBody = async (container: XmlElement) => {
    for (const child of container.children) {
      if (typeof child === 'string') continue;
      if (blocks.length >= MAX_OFFICE_BLOCKS) {
        truncated = true;
        break;
      }

      if (child.local === 'sdt') {
        const sdtContent = xmlChild(child, 'sdtContent');
        if (sdtContent) await walkBody(sdtContent);
        continue;
      }

      if (child.local === 'p') {
        const pPr = xmlChild(child, 'pPr');
        const pStyle = pPr ? xmlAttr(xmlChild(pPr, 'pStyle') ?? { name: '', local: '', attrs: {}, children: [] }, 'val') : undefined;
        const numPr = pPr ? xmlChild(pPr, 'numPr') : undefined;
        const { runs, pics } = await extractParagraphContent(child);
        const plain = runsText(runs).trim();

        if (plain) {
          const headingLevel = headingLevelFromStyle(pStyle, styles);
          if (headingLevel) {
            blocks.push({ kind: 'heading', level: headingLevel, runs });
          } else if (numPr) {
            const numId = xmlAttr(xmlChild(numPr, 'numId') ?? { name: '', local: '', attrs: {}, children: [] }, 'val');
            const ilvl = Math.min(
              4,
              Math.max(0, safeInt(xmlAttr(xmlChild(numPr, 'ilvl') ?? { name: '', local: '', attrs: {}, children: [] }, 'val'), 0)),
            );
            const absId = numId ? numToAbstract.get(numId) : undefined;
            const ordered = absId ? (abstractOrdered.get(absId)?.get(ilvl) ?? false) : false;
            const prev = blocks[blocks.length - 1];
            if (prev && prev.kind === 'list' && prev.ordered === ordered) {
              prev.items.push({ runs, ...(ilvl ? { level: ilvl } : {}) });
            } else {
              blocks.push({ kind: 'list', ordered, items: [{ runs, ...(ilvl ? { level: ilvl } : {}) }] });
            }
          } else {
            blocks.push({ kind: 'paragraph', runs });
          }
        }

        for (const pic of pics) {
          if (blocks.length >= MAX_OFFICE_BLOCKS) {
            truncated = true;
            break;
          }
          blocks.push({ kind: 'image', image: pic });
        }
      } else if (child.local === 'tbl') {
        const tableRows: string[][] = [];
        let tblTruncated = false;
        for (const tr of xmlChildren(child, 'tr')) {
          if (tableRows.length >= MAX_OFFICE_ROWS) {
            tblTruncated = true;
            break;
          }
          const rowCells: string[] = [];
          for (const tc of xmlChildren(tr, 'tc')) {
            if (rowCells.length >= MAX_OFFICE_COLS) {
              tblTruncated = true;
              break;
            }
            const paras = xmlChildren(tc, 'p').map((p) =>
              xmlAll(p, 'r')
                .flatMap((r) => parseDocxRun(r))
                .map((run) => run.text)
                .join('')
                .trim(),
            );
            rowCells.push(paras.filter(Boolean).join('\n'));
          }
          tableRows.push(rowCells);
        }
        const table = normalizeTable(tableRows, tblTruncated);
        if (tblTruncated) truncated = true;
        if (table.headers.length) blocks.push({ kind: 'table', table });
      }
    }
  };

  await walkBody(body);

  return { kind: 'document', format: 'docx', blocks, ...(truncated ? { truncated: true } : {}) };
}

// ---------------------------------------------------------------------------
// XLSX parser
// ---------------------------------------------------------------------------

/** Convert Excel column letters (e.g. `A` -> 0, `Z` -> 25, `AA` -> 26) to 0-based index. */
function excelColIndex(ref: string): number {
  let col = 0;
  for (let i = 0; i < ref.length; i++) {
    const code = ref.charCodeAt(i);
    if (code >= 65 && code <= 90) col = col * 26 + (code - 64);
    else if (code >= 97 && code <= 122) col = col * 26 + (code - 96);
    else break;
  }
  return col > 0 ? col - 1 : -1;
}

const BUILTIN_DATE_FMTS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function isDateFormatCode(code: string): boolean {
  // Strip quoted strings, bracketed colors/locales, and escaped characters.
  const stripped = code
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '')
    .toLowerCase();
  if (!stripped) return false;
  return /[ymdhs]/.test(stripped) && !/[#0]/.test(stripped.replace(/\.0+/g, ''));
}

function formatExcelSerialDate(serial: number, date1904: boolean): string {
  if (!Number.isFinite(serial)) return String(serial);
  const pad = (n: number) => String(n).padStart(2, '0');
  // Pure time value (< 1 day)
  if (serial >= 0 && serial < 1) {
    const secs = Math.round(serial * 86400) % 86400;
    const h = Math.floor(secs / 3600) % 24;
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    return `${pad(h)}:${pad(m)}:${pad(s)}`;
  }
  // Excel 1900 epoch starts 1899-12-30 (accounts for Excel's fictional 1900-02-29); 1904 epoch starts 1904-01-01.
  const epochMs = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const days = Math.floor(serial);
  const frac = serial - days;
  const hasTime = frac > 1e-6;
  const roundedSecs = hasTime ? Math.round(frac * 86400) : 0;
  const extraDays = Math.floor(roundedSecs / 86400);
  const secsOfDay = roundedSecs % 86400;
  const d = new Date(epochMs + (days + extraDays) * 86400_000);
  if (Number.isNaN(d.getTime())) return String(serial);
  const datePart = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  if (hasTime) {
    const h = Math.floor(secsOfDay / 3600) % 24;
    const m = Math.floor((secsOfDay % 3600) / 60);
    return `${datePart} ${pad(h)}:${pad(m)}`;
  }
  return datePart;
}

/** Extract visible text from an XLSX `<si>` or `<is>` element, excluding `<rPh>` phonetic ruby runs. */
function xlsxRichText(el: XmlElement): string {
  let out = '';
  for (const child of el.children) {
    if (typeof child === 'string') continue;
    if (child.local === 't') {
      out += xmlText(child);
    } else if (child.local === 'r') {
      for (const t of xmlChildren(child, 't')) out += xmlText(t);
    }
  }
  return out;
}

async function parseXlsx(zip: ZipArchive): Promise<OfficePreviewData | null> {
  const wbPath = 'xl/workbook.xml';
  const wbText = await zip.readText(wbPath, MAX_XML_ENTRY_BYTES);
  if (!wbText) return null;
  const wbRoot = parseXml(wbText);
  if (!wbRoot) return null;

  const wbPr = xmlFind(wbRoot, 'workbookPr');
  const date1904 = wbPr ? xmlAttr(wbPr, 'date1904') === '1' || xmlAttr(wbPr, 'date1904') === 'true' : false;

  const wbRels = await readRels(zip, relsPathFor(wbPath));

  // Shared strings table (skips <rPh> CJK phonetic ruby elements)
  const sharedStrings: string[] = [];
  const ssText = await zip.readText('xl/sharedStrings.xml', MAX_XML_ENTRY_BYTES).catch(() => null);
  if (ssText) {
    const ssRoot = parseXml(ssText);
    if (ssRoot) {
      for (const si of xmlChildren(ssRoot, 'si')) {
        sharedStrings.push(xlsxRichText(si));
      }
    }
  }

  // Date style indices from xl/styles.xml
  const dateStyleIndices = new Set<number>();
  const stylesText = await zip.readText('xl/styles.xml', MAX_XML_ENTRY_BYTES).catch(() => null);
  if (stylesText) {
    const stylesRoot = parseXml(stylesText);
    if (stylesRoot) {
      const customFmts = new Map<number, string>();
      const numFmtsEl = xmlChild(stylesRoot, 'numFmts');
      if (numFmtsEl) {
        for (const nf of xmlChildren(numFmtsEl, 'numFmt')) {
          const id = Number(xmlAttr(nf, 'numFmtId'));
          const code = xmlAttr(nf, 'formatCode');
          if (Number.isFinite(id) && code) customFmts.set(id, code);
        }
      }
      const cellXfsEl = xmlChild(stylesRoot, 'cellXfs');
      if (cellXfsEl) {
        xmlChildren(cellXfsEl, 'xf').forEach((xf, idx) => {
          const id = Number(xmlAttr(xf, 'numFmtId') ?? -1);
          if (BUILTIN_DATE_FMTS.has(id) || (customFmts.has(id) && isDateFormatCode(customFmts.get(id)!))) {
            dateStyleIndices.add(idx);
          }
        });
      }
    }
  }

  const sheetsEl = xmlFind(wbRoot, 'sheets');
  if (!sheetsEl) return null;
  const sheetNodes = xmlChildren(sheetsEl, 'sheet');
  const sheets: OfficeSheet[] = [];
  let truncated = false;

  for (const sNode of sheetNodes) {
    if (sheets.length >= MAX_OFFICE_SHEETS) {
      truncated = true;
      break;
    }
    const name = xmlAttr(sNode, 'name') || `Sheet ${sheets.length + 1}`;
    const rId = xmlNamespacedAttr(sNode, 'id');
    const rel = rId ? wbRels.get(rId) : undefined;
    if (!rel || rel.external) continue;
    const sheetPath = resolveZipPath(wbPath, rel.target);
    if (!sheetPath) continue;
    const sheetText = await zip.readText(sheetPath, MAX_XML_ENTRY_BYTES).catch(() => null);
    if (!sheetText) continue;
    const sheetRoot = parseXml(sheetText);
    const sheetData = sheetRoot ? xmlFind(sheetRoot, 'sheetData') : undefined;
    if (!sheetData) {
      sheets.push({ name, table: { headers: [], rows: [] }, empty: true });
      continue;
    }

    const rawRows: string[][] = [];
    let sheetTruncated = false;

    for (const rowEl of xmlChildren(sheetData, 'row')) {
      if (rawRows.length >= MAX_OFFICE_ROWS) {
        sheetTruncated = true;
        break;
      }
      const rowCells: string[] = [];
      let nextCol = 0;
      for (const cEl of xmlChildren(rowEl, 'c')) {
        const ref = xmlAttr(cEl, 'r');
        const colIdx = ref ? excelColIndex(ref) : nextCol;
        const col = colIdx >= 0 ? colIdx : nextCol;
        nextCol = col + 1;
        if (col >= MAX_OFFICE_COLS) {
          sheetTruncated = true;
          continue;
        }
        const type = xmlAttr(cEl, 't') ?? '';
        const styleIdx = Number(xmlAttr(cEl, 's') ?? -1);
        let value = '';
        if (type === 's') {
          const v = xmlChild(cEl, 'v');
          const idx = v ? Number(xmlText(v)) : -1;
          value = idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx]! : '';
        } else if (type === 'inlineStr') {
          const isEl = xmlChild(cEl, 'is');
          value = isEl ? xlsxRichText(isEl) : '';
        } else if (type === 'b') {
          const v = xmlChild(cEl, 'v');
          value = v && xmlText(v).trim() === '1' ? 'TRUE' : 'FALSE';
        } else if (type === 'str' || type === 'e') {
          const v = xmlChild(cEl, 'v');
          value = v ? xmlText(v) : '';
        } else {
          const v = xmlChild(cEl, 'v');
          const raw = v ? xmlText(v).trim() : '';
          if (raw && dateStyleIndices.has(styleIdx) && /^-?\d+(?:\.\d+)?$/.test(raw)) {
            value = formatExcelSerialDate(Number(raw), date1904);
          } else {
            value = raw;
          }
        }
        while (rowCells.length < col) rowCells.push('');
        rowCells[col] = value;
      }
      // Drop leading empty rows before the first populated row.
      if (rawRows.length > 0 || rowCells.some((cell) => cell.trim() !== '')) {
        rawRows.push(rowCells);
      }
    }

    const table = normalizeTable(rawRows, sheetTruncated);
    if (sheetTruncated) truncated = true;
    sheets.push({ name, table, ...(table.headers.length === 0 ? { empty: true } : {}) });
  }

  if (!sheets.length) return null;
  return { kind: 'spreadsheet', format: 'xlsx', sheets, ...(truncated ? { truncated: true } : {}) };
}

// ---------------------------------------------------------------------------
// PPTX parser
// ---------------------------------------------------------------------------

function parseDrawingRuns(pEl: XmlElement, rels: Map<string, RelTarget>): OfficeRun[] {
  const runs: OfficeRun[] = [];
  for (const child of pEl.children) {
    if (typeof child === 'string') continue;
    if (child.local === 'r' || child.local === 'fld') {
      const rPr = xmlChild(child, 'rPr');
      const bold = rPr ? xmlAttr(rPr, 'b') === '1' || xmlAttr(rPr, 'b') === 'true' : false;
      const italic = rPr ? xmlAttr(rPr, 'i') === '1' || xmlAttr(rPr, 'i') === 'true' : false;
      const u = rPr ? xmlAttr(rPr, 'u') : undefined;
      const underline = Boolean(u && u !== 'none');
      const strikeAttr = rPr ? xmlAttr(rPr, 'strike') : undefined;
      const strike = Boolean(strikeAttr && strikeAttr !== 'noStrike');
      const linkEl = rPr ? xmlChild(rPr, 'hlinkClick') : undefined;
      const linkId = linkEl ? xmlNamespacedAttr(linkEl, 'id') : undefined;
      const rel = linkId ? rels.get(linkId) : undefined;
      const href = rel ? safeOfficeHref(rel.target) : undefined;
      const tEl = xmlChild(child, 't');
      const text = tEl ? xmlText(tEl) : '';
      if (text) {
        const run: OfficeRun = { text };
        if (bold) run.bold = true;
        if (italic) run.italic = true;
        if (underline) run.underline = true;
        if (strike) run.strike = true;
        if (href) run.href = href;
        runs.push(run);
      }
    } else if (child.local === 'br') {
      runs.push({ text: '\n' });
    }
  }
  return compactRuns(runs);
}

async function parsePptx(zip: ZipArchive): Promise<OfficePreviewData | null> {
  const presPath = 'ppt/presentation.xml';
  const presText = await zip.readText(presPath, MAX_XML_ENTRY_BYTES);
  const presRels = await readRels(zip, relsPathFor(presPath));
  const slidePaths: string[] = [];

  if (presText) {
    const presRoot = parseXml(presText);
    const sldIdLst = presRoot ? xmlFind(presRoot, 'sldIdLst') : undefined;
    if (sldIdLst) {
      for (const sldId of xmlChildren(sldIdLst, 'sldId')) {
        const rId = xmlNamespacedAttr(sldId, 'id');
        const rel = rId ? presRels.get(rId) : undefined;
        if (!rel || rel.external) continue;
        const resolved = resolveZipPath(presPath, rel.target);
        if (resolved && zip.has(resolved)) slidePaths.push(resolved);
      }
    }
  }

  // Fallback: enumerate ppt/slides/slideN.xml in numeric order if sldIdLst is absent.
  if (!slidePaths.length) {
    const found = zip
      .list()
      .filter((p) => /^ppt\/slides\/slide\d+\.xml$/i.test(p))
      .sort((a, b) => Number(a.match(/(\d+)\.xml$/i)?.[1] ?? 0) - Number(b.match(/(\d+)\.xml$/i)?.[1] ?? 0));
    slidePaths.push(...found);
  }
  if (!slidePaths.length) return null;

  const images = new ImageLoader(zip);
  const slides: OfficeSlide[] = [];
  let truncated = false;
  let totalBlocks = 0;

  for (const slidePath of slidePaths) {
    if (slides.length >= MAX_OFFICE_SLIDES) {
      truncated = true;
      break;
    }
    const slideText = await zip.readText(slidePath, MAX_XML_ENTRY_BYTES).catch(() => null);
    if (!slideText) continue;
    const slideRoot = parseXml(slideText);
    if (!slideRoot) continue;
    const rels = await readRels(zip, relsPathFor(slidePath));
    const spTree = xmlFind(slideRoot, 'spTree');

    let title: string | undefined;
    const blocks: OfficeBlock[] = [];

    const pushBlock = (b: OfficeBlock): boolean => {
      if (totalBlocks >= MAX_OFFICE_BLOCKS) {
        truncated = true;
        return false;
      }
      blocks.push(b);
      totalBlocks++;
      return true;
    };

    const walkTree = async (container: XmlElement) => {
      for (const node of container.children) {
        if (typeof node === 'string') continue;
        if (totalBlocks >= MAX_OFFICE_BLOCKS) {
          truncated = true;
          return;
        }
        if (node.local === 'grpSp') {
          await walkTree(node);
          continue;
        }
        if (node.local === 'sp') {
          const ph = xmlFind(node, 'ph');
          const phType = (ph ? xmlAttr(ph, 'type') : '')?.toLowerCase() ?? '';
          // Skip slide number / footer / date chrome placeholders.
          if (phType === 'sldnum' || phType === 'dt' || phType === 'ftr' || phType === 'hdr') continue;
          const txBody = xmlChild(node, 'txBody');
          if (!txBody) continue;
          const isTitle = phType === 'title' || phType === 'ctrtitle';
          const paras = xmlChildren(txBody, 'p');
          if (isTitle && !title) {
            const joined = paras
              .map((p) => runsText(parseDrawingRuns(p, rels)).trim())
              .filter(Boolean)
              .join(' ');
            if (joined) {
              title = joined;
              continue;
            }
          }
          for (const p of paras) {
            if (totalBlocks >= MAX_OFFICE_BLOCKS) {
              truncated = true;
              break;
            }
            const runs = parseDrawingRuns(p, rels);
            if (!runsText(runs).trim()) continue;
            const pPr = xmlChild(p, 'pPr');
            const lvl = Math.min(4, Math.max(0, safeInt(pPr ? xmlAttr(pPr, 'lvl') : undefined, 0)));
            const hasNoBullet = Boolean(pPr && xmlChild(pPr, 'buNone'));
            const hasAutoNum = Boolean(pPr && xmlChild(pPr, 'buAutoNum'));
            const hasCharBullet = Boolean(pPr && xmlChild(pPr, 'buChar'));
            const isListItem = !hasNoBullet && (hasAutoNum || hasCharBullet || lvl > 0 || phType === 'body');
            if (isListItem) {
              const prev = blocks[blocks.length - 1];
              if (prev && prev.kind === 'list' && prev.ordered === hasAutoNum) {
                prev.items.push({ runs, ...(lvl ? { level: lvl } : {}) });
                totalBlocks++;
              } else {
                pushBlock({ kind: 'list', ordered: hasAutoNum, items: [{ runs, ...(lvl ? { level: lvl } : {}) }] });
              }
            } else {
              pushBlock({ kind: 'paragraph', runs });
            }
          }
        } else if (node.local === 'graphicFrame') {
          for (const tbl of xmlAll(node, 'tbl')) {
            if (totalBlocks >= MAX_OFFICE_BLOCKS) {
              truncated = true;
              break;
            }
            const rows: string[][] = [];
            let tblTruncated = false;
            for (const tr of xmlChildren(tbl, 'tr')) {
              if (rows.length >= MAX_OFFICE_ROWS) {
                tblTruncated = true;
                break;
              }
              const cells: string[] = [];
              for (const tc of xmlChildren(tr, 'tc')) {
                if (cells.length >= MAX_OFFICE_COLS) {
                  tblTruncated = true;
                  break;
                }
                const cellText = xmlAll(tc, 'p')
                  .map((p) => runsText(parseDrawingRuns(p, rels)).trim())
                  .filter(Boolean)
                  .join('\n');
                cells.push(cellText);
              }
              rows.push(cells);
            }
            const table = normalizeTable(rows, tblTruncated);
            if (table.truncated) truncated = true;
            if (table.headers.length) pushBlock({ kind: 'table', table });
          }
        } else if (node.local === 'pic') {
          const blip = xmlFind(node, 'blip');
          const rId = blip ? xmlNamespacedAttr(blip, 'embed') : undefined;
          const rel = rId ? rels.get(rId) : undefined;
          if (!rel || rel.external) continue;
          const target = resolveZipPath(slidePath, rel.target);
          if (!target) continue;
          const cNvPr = xmlFind(node, 'cNvPr');
          const alt = cNvPr ? (xmlAttr(cNvPr, 'descr') ?? xmlAttr(cNvPr, 'name')) : undefined;
          const img = await images.load(target, alt);
          if (img) pushBlock({ kind: 'image', image: img });
        }
      }
    };

    if (spTree) await walkTree(spTree);

    // Speaker notes from linked notesSlide relationship.
    let notes: string | undefined;
    for (const rel of rels.values()) {
      if (rel.external || !rel.type.endsWith('/notesSlide')) continue;
      const notesPath = resolveZipPath(slidePath, rel.target);
      if (!notesPath) continue;
      const notesText = await zip.readText(notesPath, MAX_XML_ENTRY_BYTES).catch(() => null);
      if (!notesText) continue;
      const notesRoot = parseXml(notesText);
      if (!notesRoot) continue;
      const noteLines: string[] = [];
      for (const sp of xmlAll(notesRoot, 'sp')) {
        const ph = xmlFind(sp, 'ph');
        const phType = (ph ? xmlAttr(ph, 'type') : '')?.toLowerCase() ?? '';
        if (phType === 'sldnum' || phType === 'sldimg' || phType === 'hdr' || phType === 'ftr' || phType === 'dt') continue;
        const txBody = xmlChild(sp, 'txBody');
        if (!txBody) continue;
        for (const p of xmlChildren(txBody, 'p')) {
          const line = xmlAll(p, 't')
            .map((t) => xmlText(t))
            .join('')
            .trim();
          if (line) noteLines.push(line);
        }
      }
      if (noteLines.length) notes = noteLines.join('\n');
      break;
    }

    slides.push({ index: slides.length + 1, ...(title ? { title } : {}), blocks, ...(notes ? { notes } : {}) });
  }

  return { kind: 'presentation', format: 'pptx', slides, ...(truncated ? { truncated: true } : {}) };
}

// ---------------------------------------------------------------------------
// OpenDocument (ODT / ODS / ODP) parsers
// ---------------------------------------------------------------------------

async function checkOdfEncrypted(zip: ZipArchive): Promise<void> {
  const manifest = await zip.readText('META-INF/manifest.xml', MAX_XML_ENTRY_BYTES).catch(() => null);
  if (manifest && manifest.includes('encryption-data')) {
    throw new OfficeParseError('encrypted', 'OpenDocument file is encrypted');
  }
}

function collectOdfRuns(el: XmlElement, inheritedHref?: string): OfficeRun[] {
  const runs: OfficeRun[] = [];
  for (const child of el.children) {
    if (typeof child === 'string') {
      if (child) runs.push(inheritedHref ? { text: child, href: inheritedHref } : { text: child });
      continue;
    }
    if (child.local === 's') {
      const count = Math.min(32, Math.max(1, safeInt(xmlAttr(child, 'c'), 1)));
      runs.push(inheritedHref ? { text: ' '.repeat(count), href: inheritedHref } : { text: ' '.repeat(count) });
    } else if (child.local === 'tab') {
      runs.push({ text: '\t' });
    } else if (child.local === 'line-break') {
      runs.push({ text: '\n' });
    } else if (child.local === 'a') {
      const href = safeOfficeHref(xmlAttr(child, 'href'));
      runs.push(...collectOdfRuns(child, href ?? inheritedHref));
    } else if (child.local === 'span' || child.local === 'bookmark' || child.local === 'note-body') {
      runs.push(...collectOdfRuns(child, inheritedHref));
    }
  }
  return compactRuns(runs);
}

function parseOdfTable(tableEl: XmlElement): OfficeTable {
  const rows: string[][] = [];
  let truncated = false;
  let pendingEmptyRows = 0;

  const processRow = (rowEl: XmlElement) => {
    if (rows.length >= MAX_OFFICE_ROWS) {
      truncated = true;
      return;
    }
    const repeatRows = Math.max(1, safeInt(xmlAttr(rowEl, 'number-rows-repeated'), 1));
    const cells: string[] = [];
    let pendingEmptyCols = 0;
    let hasValue = false;

    for (const cellEl of rowEl.children) {
      if (typeof cellEl === 'string') continue;
      if (cellEl.local !== 'table-cell' && cellEl.local !== 'covered-table-cell') continue;
      const repeatCols = Math.max(1, safeInt(xmlAttr(cellEl, 'number-columns-repeated'), 1));
      let val = '';
      if (cellEl.local === 'table-cell') {
        const paras = xmlChildren(cellEl, 'p')
          .map((p) => runsText(collectOdfRuns(p)).trim())
          .filter(Boolean);
        val = paras.join('\n');
        if (!val) {
          val =
            xmlAttr(cellEl, 'value') ??
            xmlAttr(cellEl, 'date-value') ??
            xmlAttr(cellEl, 'time-value') ??
            xmlAttr(cellEl, 'boolean-value') ??
            xmlAttr(cellEl, 'string-value') ??
            '';
        }
      }
      if (!val) {
        pendingEmptyCols += repeatCols;
        continue;
      }
      hasValue = true;
      if (pendingEmptyCols > 0) {
        const fill = Math.min(pendingEmptyCols, MAX_OFFICE_COLS - cells.length);
        for (let k = 0; k < fill; k++) cells.push('');
        pendingEmptyCols = 0;
      }
      const add = Math.min(repeatCols, MAX_OFFICE_COLS - cells.length);
      for (let k = 0; k < add; k++) cells.push(val);
      if (cells.length >= MAX_OFFICE_COLS) {
        truncated = true;
        break;
      }
    }

    if (!hasValue) {
      if (rows.length > 0) pendingEmptyRows += repeatRows;
      return;
    }

    // Materialize a small gap of blank rows only if a non-empty row follows (never expand 1M empty rows).
    if (pendingEmptyRows > 0) {
      const gap = Math.min(pendingEmptyRows, 20, MAX_OFFICE_ROWS - rows.length);
      for (let g = 0; g < gap; g++) rows.push([]);
      pendingEmptyRows = 0;
    }

    const addRows = Math.min(repeatRows, MAX_OFFICE_ROWS - rows.length);
    for (let r = 0; r < addRows; r++) rows.push(r === 0 ? cells : [...cells]);
    if (repeatRows > addRows) truncated = true;
  };

  for (const child of tableEl.children) {
    if (typeof child === 'string') continue;
    if (child.local === 'table-row') {
      processRow(child);
    } else if (child.local === 'table-header-rows' || child.local === 'table-row-group') {
      for (const r of xmlChildren(child, 'table-row')) processRow(r);
    }
  }

  return normalizeTable(rows, truncated);
}

async function parseOdt(zip: ZipArchive): Promise<OfficePreviewData | null> {
  await checkOdfEncrypted(zip);
  const contentText = await zip.readText('content.xml', MAX_XML_ENTRY_BYTES);
  if (!contentText) return null;
  const root = parseXml(contentText);
  const body = root ? xmlFind(root, 'body') : undefined;
  const textEl = body ? xmlChild(body, 'text') : undefined;
  if (!textEl) return null;

  const images = new ImageLoader(zip);
  const blocks: OfficeBlock[] = [];
  let truncated = false;

  const collectEmbeddedImages = async (el: XmlElement) => {
    for (const imgEl of xmlAll(el, 'image')) {
      if (blocks.length >= MAX_OFFICE_BLOCKS) {
        truncated = true;
        return;
      }
      const href = xmlAttr(imgEl, 'href');
      if (!href) continue;
      const target = resolveZipPath('', href);
      if (!target) continue;
      const img = await images.load(target);
      if (img) blocks.push({ kind: 'image', image: img });
    }
  };

  const collectList = (listEl: XmlElement, level = 0, items: { runs: OfficeRun[]; level?: number }[] = []) => {
    for (const item of xmlChildren(listEl, 'list-item')) {
      for (const child of item.children) {
        if (typeof child === 'string') continue;
        if (child.local === 'p' || child.local === 'h') {
          const runs = collectOdfRuns(child);
          if (runsText(runs).trim()) items.push({ runs, ...(level ? { level: Math.min(4, level) } : {}) });
        } else if (child.local === 'list') {
          collectList(child, level + 1, items);
        }
      }
    }
    return items;
  };

  const walk = async (container: XmlElement) => {
    for (const child of container.children) {
      if (typeof child === 'string') continue;
      if (blocks.length >= MAX_OFFICE_BLOCKS) {
        truncated = true;
        return;
      }
      if (child.local === 'h') {
        const level = Math.min(6, Math.max(1, safeInt(xmlAttr(child, 'outline-level'), 1))) as 1 | 2 | 3 | 4 | 5 | 6;
        const runs = collectOdfRuns(child);
        if (runsText(runs).trim()) blocks.push({ kind: 'heading', level, runs });
        await collectEmbeddedImages(child);
      } else if (child.local === 'p') {
        const runs = collectOdfRuns(child);
        if (runsText(runs).trim()) blocks.push({ kind: 'paragraph', runs });
        await collectEmbeddedImages(child);
      } else if (child.local === 'list') {
        const items = collectList(child);
        if (items.length) blocks.push({ kind: 'list', ordered: false, items });
      } else if (child.local === 'table') {
        const table = parseOdfTable(child);
        if (table.truncated) truncated = true;
        if (table.headers.length) blocks.push({ kind: 'table', table });
      } else if (child.local === 'section') {
        await walk(child);
      }
    }
  };

  await walk(textEl);
  return { kind: 'document', format: 'odt', blocks, ...(truncated ? { truncated: true } : {}) };
}

async function parseOds(zip: ZipArchive): Promise<OfficePreviewData | null> {
  await checkOdfEncrypted(zip);
  const contentText = await zip.readText('content.xml', MAX_XML_ENTRY_BYTES);
  if (!contentText) return null;
  const root = parseXml(contentText);
  const body = root ? xmlFind(root, 'body') : undefined;
  const spreadsheet = body ? xmlChild(body, 'spreadsheet') : undefined;
  if (!spreadsheet) return null;

  const sheets: OfficeSheet[] = [];
  let truncated = false;
  for (const tableEl of xmlChildren(spreadsheet, 'table')) {
    if (sheets.length >= MAX_OFFICE_SHEETS) {
      truncated = true;
      break;
    }
    const name = xmlAttr(tableEl, 'name') || `Sheet ${sheets.length + 1}`;
    const table = parseOdfTable(tableEl);
    if (table.truncated) truncated = true;
    sheets.push({ name, table, ...(table.headers.length === 0 ? { empty: true } : {}) });
  }
  if (!sheets.length) return null;
  return { kind: 'spreadsheet', format: 'ods', sheets, ...(truncated ? { truncated: true } : {}) };
}

async function parseOdp(zip: ZipArchive): Promise<OfficePreviewData | null> {
  await checkOdfEncrypted(zip);
  const contentText = await zip.readText('content.xml', MAX_XML_ENTRY_BYTES);
  if (!contentText) return null;
  const root = parseXml(contentText);
  const body = root ? xmlFind(root, 'body') : undefined;
  const pres = body ? xmlChild(body, 'presentation') : undefined;
  if (!pres) return null;

  const images = new ImageLoader(zip);
  const slides: OfficeSlide[] = [];
  let truncated = false;
  let totalBlocks = 0;

  for (const page of xmlChildren(pres, 'page')) {
    if (slides.length >= MAX_OFFICE_SLIDES) {
      truncated = true;
      break;
    }
    let title: string | undefined;
    const blocks: OfficeBlock[] = [];
    let notes: string | undefined;

    const pushBlock = (b: OfficeBlock): boolean => {
      if (totalBlocks >= MAX_OFFICE_BLOCKS) {
        truncated = true;
        return false;
      }
      blocks.push(b);
      totalBlocks++;
      return true;
    };

    for (const child of page.children) {
      if (typeof child === 'string') continue;
      if (child.local === 'frame') {
        if (totalBlocks >= MAX_OFFICE_BLOCKS) {
          truncated = true;
          continue;
        }
        const pClass = (xmlAttr(child, 'class') ?? '').toLowerCase();
        if (pClass === 'page-number' || pClass === 'date-time' || pClass === 'footer' || pClass === 'header') continue;

        const textBox = xmlChild(child, 'text-box');
        if (textBox) {
          if (pClass === 'title' && !title) {
            const joined = xmlAll(textBox, 'p')
              .map((p) => runsText(collectOdfRuns(p)).trim())
              .filter(Boolean)
              .join(' ');
            if (joined) {
              title = joined;
              continue;
            }
          }
          for (const sub of textBox.children) {
            if (typeof sub === 'string') continue;
            if (totalBlocks >= MAX_OFFICE_BLOCKS) {
              truncated = true;
              break;
            }
            if (sub.local === 'p' || sub.local === 'h') {
              const runs = collectOdfRuns(sub);
              if (runsText(runs).trim()) pushBlock({ kind: 'paragraph', runs });
            } else if (sub.local === 'list') {
              const items: { runs: OfficeRun[] }[] = [];
              for (const li of xmlAll(sub, 'list-item')) {
                for (const p of xmlChildren(li, 'p')) {
                  const runs = collectOdfRuns(p);
                  if (runsText(runs).trim()) items.push({ runs });
                }
              }
              if (items.length) pushBlock({ kind: 'list', ordered: false, items });
            }
          }
        }
        const tableEl = xmlChild(child, 'table');
        if (tableEl) {
          const table = parseOdfTable(tableEl);
          if (table.truncated) truncated = true;
          if (table.headers.length) pushBlock({ kind: 'table', table });
        }
        for (const imgEl of xmlChildren(child, 'image')) {
          if (totalBlocks >= MAX_OFFICE_BLOCKS) {
            truncated = true;
            break;
          }
          const href = xmlAttr(imgEl, 'href');
          if (!href) continue;
          const target = resolveZipPath('', href);
          if (!target) continue;
          const img = await images.load(target);
          if (img) pushBlock({ kind: 'image', image: img });
        }
      } else if (child.local === 'notes') {
        const noteLines = xmlAll(child, 'p')
          .map((p) => runsText(collectOdfRuns(p)).trim())
          .filter(Boolean);
        if (noteLines.length) notes = noteLines.join('\n');
      }
    }

    slides.push({ index: slides.length + 1, ...(title ? { title } : {}), blocks, ...(notes ? { notes } : {}) });
  }

  if (!slides.length) return null;
  return { kind: 'presentation', format: 'odp', slides, ...(truncated ? { truncated: true } : {}) };
}

// ---------------------------------------------------------------------------
// Apple iWork (.pages, .numbers, .key) single-file ZIP best-effort parser
// ---------------------------------------------------------------------------

const IWORK_PREVIEW_IMAGES = [
  'preview.jpg',
  'preview.jpeg',
  'preview.png',
  'preview-web.jpg',
  'preview-web.png',
  'QuickLook/Thumbnail.jpg',
  'QuickLook/Thumbnail.png',
  'preview-micro.jpg',
];

function hasPdfMagic(bytes: Uint8Array): boolean {
  return bytes.byteLength > 8 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}

async function parseIwork(zip: ZipArchive, format: 'pages' | 'numbers' | 'key'): Promise<OfficePreviewData | null> {
  // 1. Prefer full embedded QuickLook PDF when bundled and valid (common in iWork '09 and PDF-preview saves).
  const pdfBytes = await zip.readBytes('QuickLook/Preview.pdf', OFFICE_PREVIEW_MAX_BYTES).catch(() => null);
  if (pdfBytes && hasPdfMagic(pdfBytes)) {
    return { kind: 'embedded-pdf', format, pdfBytes };
  }

  // 2. Otherwise check embedded cover/first-page preview image (present in modern single-file iWork ZIPs).
  for (const candidate of IWORK_PREVIEW_IMAGES) {
    if (!zip.has(candidate)) continue;
    const mimeType = safeOfficeImageMime(candidate);
    if (!mimeType) continue;
    const bytes = await zip.readBytes(candidate, MAX_SINGLE_IMAGE_BYTES).catch(() => null);
    if (bytes && bytes.byteLength > 0) {
      return { kind: 'embedded-image', format, image: { bytes, mimeType } };
    }
  }

  // 3. Fallback: iWork '09 XML (`index.xml` / `index.apxl`).
  for (const xmlPath of ['index.xml', 'index.apxl']) {
    const xmlStr = await zip.readText(xmlPath, MAX_XML_ENTRY_BYTES).catch(() => null);
    if (!xmlStr) continue;
    const root = parseXml(xmlStr);
    if (!root) continue;
    const blocks: OfficeBlock[] = [];
    for (const p of xmlAll(root, 'p')) {
      if (blocks.length >= MAX_OFFICE_BLOCKS) break;
      const text = xmlText(p).trim();
      if (text) blocks.push({ kind: 'paragraph', runs: [{ text }] });
    }
    if (blocks.length) return { kind: 'document', format, blocks };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Public entry points
// ---------------------------------------------------------------------------

/** Parse raw bytes of an Office / OpenDocument / RTF / Apple iWork file into structured preview data. */
export async function parseOfficeFile(bytes: Uint8Array, format: OfficeFormat): Promise<OfficePreviewData | null> {
  if (bytes.byteLength > OFFICE_PREVIEW_MAX_BYTES) {
    throw new OfficeParseError('too-large', 'File exceeds preview size limit');
  }

  if (format === 'rtf') {
    const rtf = parseRtf(bytes);
    if (!rtf) return null;
    return { kind: 'document', format: 'rtf', blocks: rtf.blocks, ...(rtf.truncated ? { truncated: true } : {}) };
  }

  if ((format === 'docx' || format === 'xlsx' || format === 'pptx') && isOle2Compound(bytes)) {
    if (containsEncryptedPackage(bytes)) {
      throw new OfficeParseError('encrypted', 'Password-protected Office document');
    }
    return null;
  }

  let zip: ZipArchive;
  try {
    zip = openZip(bytes);
  } catch {
    return null;
  }
  if (zip.encrypted) throw new OfficeParseError('encrypted', 'Encrypted archive');

  switch (format) {
    case 'docx':
      return parseDocx(zip);
    case 'xlsx':
      return parseXlsx(zip);
    case 'pptx':
      return parsePptx(zip);
    case 'odt':
      return parseOdt(zip);
    case 'ods':
      return parseOds(zip);
    case 'odp':
      return parseOdp(zip);
    case 'pages':
    case 'numbers':
    case 'key':
      return parseIwork(zip, format);
  }
}

/** Extract up to `max` short opening lines from a parsed Office preview (for ResultCard). */
export function officeSummaryLines(data: OfficePreviewData, max = 3): string[] {
  const lines: string[] = [];
  const pushLine = (raw: string) => {
    for (const part of raw.replace(/\r\n?/g, '\n').split('\n')) {
      const clean = part.trim();
      if (!clean) continue;
      lines.push(clean);
      if (lines.length >= max) return true;
    }
    return false;
  };

  if (data.kind === 'document') {
    for (const b of data.blocks) {
      if (b.kind === 'heading' || b.kind === 'paragraph') {
        if (pushLine(runsText(b.runs))) break;
      } else if (b.kind === 'list') {
        for (const item of b.items) {
          if (pushLine(runsText(item.runs))) return lines;
        }
      } else if (b.kind === 'table') {
        const headerLine = b.table.headers
          .map((c) => c.trim())
          .filter(Boolean)
          .join(' · ');
        if (headerLine && pushLine(headerLine)) break;
        for (const row of b.table.rows) {
          const rowLine = row
            .map((c) => c.trim())
            .filter(Boolean)
            .join(' · ');
          if (rowLine && pushLine(rowLine)) return lines;
        }
      }
    }
  } else if (data.kind === 'spreadsheet') {
    const sheet = data.sheets.find((s) => !s.empty && s.table.headers.length > 0);
    if (sheet) {
      const headerLine = sheet.table.headers
        .map((c) => c.trim())
        .filter(Boolean)
        .join(' · ');
      if (headerLine && pushLine(headerLine)) return lines;
      for (const row of sheet.table.rows) {
        const rowLine = row
          .map((c) => c.trim())
          .filter(Boolean)
          .join(' · ');
        if (rowLine && pushLine(rowLine)) return lines;
      }
    }
  } else if (data.kind === 'presentation') {
    for (const slide of data.slides) {
      if (slide.title && pushLine(slide.title)) break;
      for (const b of slide.blocks) {
        if (b.kind === 'heading' || b.kind === 'paragraph') {
          if (pushLine(runsText(b.runs))) return lines;
        } else if (b.kind === 'list') {
          for (const item of b.items) {
            if (pushLine(runsText(item.runs))) return lines;
          }
        } else if (b.kind === 'table') {
          const headerLine = b.table.headers
            .map((c) => c.trim())
            .filter(Boolean)
            .join(' · ');
          if (headerLine && pushLine(headerLine)) return lines;
        }
      }
    }
  }

  return lines.slice(0, max);
}

/**
 * Extract ResultCard preview content (opening lines, or an embedded cover image for iWork) from raw bytes.
 * Returns `{ lines: [] }` on any parse failure so ResultCard stays calm.
 */
export async function officeCardPreview(bytes: Uint8Array, nameOrExt: string, max = 3): Promise<{ lines: string[]; image?: OfficeImage }> {
  const format = officeFormat(nameOrExt.includes('.') ? nameOrExt : `file.${nameOrExt}`);
  if (!format) return { lines: [] };
  try {
    const data = await parseOfficeFile(bytes, format);
    if (!data) return { lines: [] };
    if (data.kind === 'embedded-pdf') {
      const pdf = await import('./pdf');
      const lines = await pdf.pdfFirstLines(data.pdfBytes, max).catch(() => []);
      return { lines };
    }
    if (data.kind === 'embedded-image') {
      return { lines: [], image: data.image };
    }
    return { lines: officeSummaryLines(data, max) };
  } catch {
    return { lines: [] };
  }
}
