// Pure RFC 4180 CSV/TSV parser and view-mode decisions for the Files panel (tested offline without a DOM).

export type Delimiter = ',' | '\t';

/** Upper bound on columns rendered as a table so a pathological single-line comma flood falls back to source. */
export const MAX_DELIMITED_COLUMNS = 500;

export interface DelimitedTable {
  /** Column headers from the first record, padded to the widest row (at most MAX_DELIMITED_COLUMNS). */
  headers: string[];
  /**
   * Data rows after the header row, kept unpadded to guarantee linear O(N) memory on ragged files;
   * readers index missing trailing cells as `row[col] ?? ''`.
   */
  rows: string[][];
}

export type DelimitedView = 'table' | 'source' | 'unreadable' | 'editor' | 'other';

export interface DelimitedViewInput {
  isDelimited: boolean;
  isText: boolean;
  isEmpty: boolean;
  parsed: boolean;
  showSource: boolean;
  editing: boolean;
}

/** The field delimiter for a CSV or TSV file name, or undefined for any other file. */
export function delimitedDelimiter(name: string): Delimiter | undefined {
  if (/\.csv$/i.test(name)) return ',';
  if (/\.tsv$/i.test(name)) return '\t';
  return undefined;
}

export function isDelimited(name: string): boolean {
  return delimitedDelimiter(name) !== undefined;
}

/**
 * Whether a record at EOF may be emitted: a truncated prefix (> 512 KB) drops an unterminated trailing
 * row so a line cut mid-field never appears as corrupt data.
 */
export function delimitedRecordEmitted(truncated: boolean, terminated: boolean): boolean {
  return terminated || !truncated;
}

/**
 * Which view the Files panel shows for a file (`bend/features.bend`: `delimited_view_mode`).
 * Editing always wins; empty or non-text files never render as a table or unreadable table;
 * parsed CSV/TSV defaults to the table view and toggles to source; malformed CSV/TSV falls back to source
 * with a notice.
 */
export function delimitedViewMode(input: DelimitedViewInput): DelimitedView {
  if (input.editing) return 'editor';
  if (!input.isDelimited || !input.isText || input.isEmpty) return 'other';
  if (!input.parsed) return 'unreadable';
  return input.showSource ? 'source' : 'table';
}

/** Whether the Preview / Source toggle appears for a CSV/TSV file (`delimited_shows_source_toggle`). */
export function delimitedShowsSourceToggle(input: DelimitedViewInput): boolean {
  const mode = delimitedViewMode(input);
  return mode === 'table' || mode === 'source';
}

type ParseResult =
  | { kind: 'ok'; records: string[][] }
  | { kind: 'truncated-quote'; records: string[][]; spanned: boolean }
  | { kind: 'malformed'; at: 'mid' | 'eof' }
  | { kind: 'empty' };

/** Single-pass RFC 4180 parser (handles CRLF/LF/CR, quoted delimiters/newlines, and doubled quotes). */
function parseRfc4180(src: string, delimiter: Delimiter, truncated: boolean): ParseResult {
  if (!src) return { kind: 'empty' };
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let quoteSpanned = false;
  let fieldStart = true;
  let afterCloseQuote = false;
  let hasPending = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
          quoteSpanned = false;
          afterCloseQuote = true;
        }
      } else {
        if (ch === '\n' || ch === '\r' || ch === delimiter) quoteSpanned = true;
        field += ch;
      }
      continue;
    }

    if (afterCloseQuote) {
      if (ch === delimiter) {
        row.push(field);
        field = '';
        afterCloseQuote = false;
        fieldStart = true;
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && src[i + 1] === '\n') i++;
        row.push(field);
        records.push(row);
        row = [];
        field = '';
        afterCloseQuote = false;
        fieldStart = true;
        hasPending = false;
      } else {
        return { kind: 'malformed', at: 'mid' };
      }
      continue;
    }

    hasPending = true;
    if (fieldStart && ch === '"') {
      inQuotes = true;
      quoteSpanned = false;
      fieldStart = false;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
      fieldStart = true;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      records.push(row);
      row = [];
      field = '';
      fieldStart = true;
      hasPending = false;
    } else {
      field += ch;
      fieldStart = false;
    }
  }

  if (inQuotes) {
    if (!truncated) return { kind: 'malformed', at: 'eof' };
    return { kind: 'truncated-quote', records, spanned: quoteSpanned };
  }

  if (hasPending && delimitedRecordEmitted(truncated, false)) {
    row.push(field);
    records.push(row);
  }

  return records.length > 0 ? { kind: 'ok', records } : { kind: 'empty' };
}

/**
 * Literal tab-separated fallback for Unix-style TSV files that contain unescaped quotes (e.g. `"12" screen`).
 * Still respects `delimitedRecordEmitted` when `truncated` is true.
 */
function parseLiteralTsv(src: string, truncated: boolean): string[][] | null {
  if (!src) return null;
  const records: string[][] = [];
  let lineStart = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (ch === '\r' || ch === '\n') {
      records.push(src.slice(lineStart, i).split('\t'));
      if (ch === '\r' && src[i + 1] === '\n') i++;
      lineStart = i + 1;
    }
  }
  if (lineStart < src.length && delimitedRecordEmitted(truncated, false)) {
    records.push(src.slice(lineStart).split('\t'));
  }
  return records.length > 0 ? records : null;
}

function normalizeTable(records: string[][]): DelimitedTable | null {
  if (!records.length) return null;
  if (records.length === 1 && records[0]!.length === 1 && records[0]![0] === '') return null;
  let cols = 0;
  for (const r of records) if (r.length > cols) cols = r.length;
  if (cols > MAX_DELIMITED_COLUMNS) return null;
  const first = records[0]!;
  const headers = first.length === cols ? first : [...first, ...Array<string>(cols - first.length).fill('')];
  return { headers, rows: records.slice(1) };
}

/**
 * Parse a CSV or TSV text preview into a table (`headers` + unpadded `rows`), or return `null` when
 * the text cannot be read as a table (empty, malformed CSV quotes, excessive columns, or truncated before
 * the first complete row) so the Files panel falls back to raw source.
 */
export function readDelimited(text: string, delimiter: Delimiter, { truncated = false } = {}): DelimitedTable | null {
  const src = text.startsWith('\uFEFF') ? text.slice(1) : text;
  if (!src) return null;
  const parsed = parseRfc4180(src, delimiter, truncated);
  if (parsed.kind === 'ok') return normalizeTable(parsed.records);
  if (parsed.kind === 'truncated-quote') {
    if (delimiter === '\t' && (parsed.records.length === 0 || parsed.spanned)) {
      const literal = parseLiteralTsv(src, truncated);
      return literal ? normalizeTable(literal) : null;
    }
    return parsed.records.length > 0 ? normalizeTable(parsed.records) : null;
  }
  if (delimiter === '\t' && parsed.kind === 'malformed') {
    const literal = parseLiteralTsv(src, truncated);
    return literal ? normalizeTable(literal) : null;
  }
  return null;
}
