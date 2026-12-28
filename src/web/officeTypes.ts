// Shared TypeScript types for client-side Office / OpenDocument / RTF / Apple iWork previews (no DOM).

import type { DelimitedTable } from './delimited';

export type OfficeFormat = 'docx' | 'xlsx' | 'pptx' | 'odt' | 'ods' | 'odp' | 'rtf' | 'pages' | 'numbers' | 'key';

export type OfficeCategory = 'document' | 'spreadsheet' | 'presentation' | 'iwork';

export interface OfficeImage {
  bytes: Uint8Array;
  mimeType: string;
  alt?: string;
}

export interface OfficeRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  /** Safe hyperlink (`http:`, `https:`, or `mailto:` only). */
  href?: string;
}

export interface OfficeTable extends DelimitedTable {
  truncated?: boolean;
}

export type OfficeBlock =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; runs: OfficeRun[] }
  | { kind: 'paragraph'; runs: OfficeRun[] }
  | { kind: 'list'; ordered: boolean; items: { runs: OfficeRun[]; level?: number }[] }
  | { kind: 'table'; table: OfficeTable }
  | { kind: 'image'; image: OfficeImage };

export interface OfficeSheet {
  name: string;
  table: OfficeTable;
  empty?: boolean;
}

export interface OfficeSlide {
  index: number;
  title?: string;
  blocks: OfficeBlock[];
  notes?: string;
}

export type OfficePreviewData =
  | { kind: 'document'; format: OfficeFormat; blocks: OfficeBlock[]; truncated?: boolean }
  | { kind: 'spreadsheet'; format: OfficeFormat; sheets: OfficeSheet[]; truncated?: boolean }
  | { kind: 'presentation'; format: OfficeFormat; slides: OfficeSlide[]; truncated?: boolean }
  | { kind: 'embedded-pdf'; format: OfficeFormat; pdfBytes: Uint8Array }
  | { kind: 'embedded-image'; format: OfficeFormat; image: OfficeImage };
