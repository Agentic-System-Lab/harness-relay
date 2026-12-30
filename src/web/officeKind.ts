// Lightweight Office format detection & pure view-mode decisions (imported eagerly by FileBrowser & ResultCard,
// while the heavy parsers in office.ts / zipRead.ts / xml.ts / rtf.ts are lazy-loaded only when needed).

import type { OfficeCategory, OfficeFormat } from './officeTypes';

export type { OfficeCategory, OfficeFormat };

const OFFICE_EXTS: Record<string, OfficeFormat> = {
  docx: 'docx',
  xlsx: 'xlsx',
  pptx: 'pptx',
  odt: 'odt',
  ods: 'ods',
  odp: 'odp',
  rtf: 'rtf',
  pages: 'pages',
  numbers: 'numbers',
  key: 'key',
};

/** The Office preview format for a file name, or undefined for any other file. */
export function officeFormat(name: string): OfficeFormat | undefined {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return undefined;
  const ext = base.slice(dot + 1).toLowerCase();
  return Object.prototype.hasOwnProperty.call(OFFICE_EXTS, ext) ? OFFICE_EXTS[ext] : undefined;
}

/** Whether a file name is handled by the client-side Office previewer. */
export function isOfficeFile(name: string): boolean {
  return officeFormat(name) !== undefined;
}

/** High-level category for selecting native-Office limitation notices and layout. */
export function officeCategory(format: OfficeFormat): OfficeCategory {
  if (format === 'docx' || format === 'odt' || format === 'rtf') return 'document';
  if (format === 'xlsx' || format === 'ods') return 'spreadsheet';
  if (format === 'pptx' || format === 'odp') return 'presentation';
  return 'iwork';
}

export type OfficeNoticeKind = 'document' | 'spreadsheet' | 'presentation' | 'iwork-pdf' | 'iwork-image';

/**
 * Which native-Office limitation notice banner to display (`bend/features.bend`: `office_notice_kind`).
 * Every rendered Office preview shows an explicit notice explaining differences from native Office.
 */
export function officeNoticeKind(
  format: OfficeFormat,
  dataKind: 'document' | 'spreadsheet' | 'presentation' | 'embedded-pdf' | 'embedded-image',
): OfficeNoticeKind {
  if (dataKind === 'embedded-pdf') return 'iwork-pdf';
  if (dataKind === 'embedded-image') return 'iwork-image';
  if (dataKind === 'spreadsheet') return 'spreadsheet';
  if (dataKind === 'presentation') return 'presentation';
  // iWork '09 XML text or Word/ODT/RTF document all render as simplified document previews.
  void format;
  return 'document';
}

/**
 * Whether an Office file may be edited as raw text or copied via Copy contents (`bend/features.bend`:
 * `office_allows_text_actions`). Always false for Office files (ZIP/RTF bytes must never open in the
 * plain-text editor or be copied as raw markup).
 */
export function officeAllowsTextActions(isOffice: boolean): boolean {
  return !isOffice;
}

/**
 * Whether a URL inside an Office document is safe to render as a clickable link (`bend/features.bend`:
 * `office_safe_href`). Allows only http:, https:, and mailto: — rejects javascript:, data:, file:, etc.
 */
export function safeOfficeHref(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:') return u.href;
    return undefined;
  } catch {
    return undefined;
  }
}

const SAFE_IMAGE_MIMES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
};

/**
 * Allowlisted raster MIME type for an embedded archive image path (`bend/features.bend`: `office_safe_image_mime`).
 * Explicitly excludes SVG, EMF/WMF, and non-image entries.
 */
export function safeOfficeImageMime(path: string): string | undefined {
  const dot = path.lastIndexOf('.');
  if (dot < 0) return undefined;
  const ext = path.slice(dot + 1).toLowerCase();
  return Object.prototype.hasOwnProperty.call(SAFE_IMAGE_MIMES, ext) ? SAFE_IMAGE_MIMES[ext] : undefined;
}
