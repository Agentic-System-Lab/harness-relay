import { describe, expect, it } from 'vitest';
import {
  delimitedDelimiter,
  delimitedRecordEmitted,
  delimitedShowsSourceToggle,
  delimitedViewMode,
  isDelimited,
  readDelimited,
} from '../src/web/delimited';

describe('CSV and TSV file detection', () => {
  it('recognises CSV and TSV extensions regardless of case', () => {
    expect(delimitedDelimiter('report.csv')).toBe(',');
    expect(delimitedDelimiter('dir/DATA.CSV')).toBe(',');
    expect(delimitedDelimiter('metrics.tsv')).toBe('\t');
    expect(delimitedDelimiter('dir/LOG.TSV')).toBe('\t');
    expect(isDelimited('report.csv')).toBe(true);
    expect(isDelimited('metrics.tsv')).toBe(true);
    expect(delimitedDelimiter('notes.md')).toBeUndefined();
    expect(delimitedDelimiter('csv.txt')).toBeUndefined();
    expect(isDelimited('data.json')).toBe(false);
  });
});

describe('CSV and TSV parsing (RFC 4180)', () => {
  it('parses basic CSV with LF, CRLF, CR and UTF-8 BOM without creating a phantom trailing row', () => {
    expect(readDelimited('\uFEFFname,score\r\nAlice,95\r\nBob,88\r\n', ',')).toEqual({
      headers: ['name', 'score'],
      rows: [
        ['Alice', '95'],
        ['Bob', '88'],
      ],
    });
    expect(readDelimited('a,b\n1,2', ',')).toEqual({
      headers: ['a', 'b'],
      rows: [['1', '2']],
    });
    expect(readDelimited('a,b\r1,2\r', ',')).toEqual({
      headers: ['a', 'b'],
      rows: [['1', '2']],
    });
  });

  it('handles quoted delimiters, embedded newlines, escaped double quotes and CJK text', () => {
    const csv = 'item,note,price\n"Widget, ""Pro""","Line 1\nLine 2",120\n"中文,測試","換行\r\n第二行",250\n';
    expect(readDelimited(csv, ',')).toEqual({
      headers: ['item', 'note', 'price'],
      rows: [
        ['Widget, "Pro"', 'Line 1\nLine 2', '120'],
        ['中文,測試', '換行\r\n第二行', '250'],
      ],
    });
  });

  it('keeps header-only tables, pads headers to the widest row, and keeps ragged rows unpadded for O(N) memory', () => {
    expect(readDelimited('date,text\n', ',')).toEqual({
      headers: ['date', 'text'],
      rows: [],
    });
    expect(readDelimited('a,b\n1,2,3\n4\n', ',')).toEqual({
      headers: ['a', 'b', ''],
      rows: [['1', '2', '3'], ['4']],
    });
  });

  it('parses RFC 4180 quoted TSV and falls back to literal tab splitting for Unix-style unescaped quotes', () => {
    expect(readDelimited('col1\tcol2\n"a\tb"\t"line1\nline2"\n', '\t')).toEqual({
      headers: ['col1', 'col2'],
      rows: [['a\tb', 'line1\nline2']],
    });
    // Unix TSV with literal unescaped quote at start of a cell.
    expect(readDelimited('item\tdesc\n"12" screen\tmatte\n', '\t')).toEqual({
      headers: ['item', 'desc'],
      rows: [['"12" screen', 'matte']],
    });
    // Mid-field quote in an unquoted CSV or TSV cell is kept literally.
    expect(readDelimited('item,size\nMonitor,27" IPS\n', ',')).toEqual({
      headers: ['item', 'size'],
      rows: [['Monitor', '27" IPS']],
    });
  });

  it('returns null for empty inputs and malformed CSV quotes so Files falls back to source', () => {
    expect(readDelimited('', ',')).toBeNull();
    expect(readDelimited('\uFEFF', ',')).toBeNull();
    expect(readDelimited('\n', ',')).toBeNull();
    expect(readDelimited('a,b\n"unclosed,2\n', ',')).toBeNull();
    expect(readDelimited('a,b\n"bad"trailing,2\n', ',')).toBeNull();
  });

  it('drops an incomplete trailing record when the preview is truncated (> 512 KB)', () => {
    expect(delimitedRecordEmitted(true, false)).toBe(false);
    expect(delimitedRecordEmitted(true, true)).toBe(true);
    expect(delimitedRecordEmitted(false, false)).toBe(true);

    // Complete trailing newline: both rows kept.
    expect(readDelimited('a,b\n1,2\n', ',', { truncated: true })).toEqual({
      headers: ['a', 'b'],
      rows: [['1', '2']],
    });
    // Cut mid-line without trailing newline: partial row dropped.
    expect(readDelimited('a,b\n1,2\n3,cut', ',', { truncated: true })).toEqual({
      headers: ['a', 'b'],
      rows: [['1', '2']],
    });
    // Cut inside a quoted field: complete rows before it kept, partial quoted row dropped.
    expect(readDelimited('a,b\n1,2\n3,"cut mid quote', ',', { truncated: true })).toEqual({
      headers: ['a', 'b'],
      rows: [['1', '2']],
    });
    // Truncated before even the header line finishes: returns null (falls back to source).
    expect(readDelimited('header_cut_before_newline', ',', { truncated: true })).toBeNull();
    // Truncated Unix-style TSV also drops the unterminated trailing line (both mid-row and unclosed leading quote).
    expect(readDelimited('item\tdesc\n"12" screen\tmatte\npartial\tcut', '\t', { truncated: true })).toEqual({
      headers: ['item', 'desc'],
      rows: [['"12" screen', 'matte']],
    });
    // Row 1 unclosed leading quote in truncated Unix TSV still falls back to literal tab splitting.
    expect(readDelimited('"col1\tcol2\n1\t2\n3\tcut', '\t', { truncated: true })).toEqual({
      headers: ['"col1', 'col2'],
      rows: [['1', '2']],
    });
    // Row 2 unclosed leading quote in truncated Unix TSV does not silently drop subsequent rows.
    expect(readDelimited('item\tdesc\n"12 inch\tmatte\nMouse\twireless\npartial\tcut', '\t', { truncated: true })).toEqual({
      headers: ['item', 'desc'],
      rows: [
        ['"12 inch', 'matte'],
        ['Mouse', 'wireless'],
      ],
    });
  });

  it('guards against pathological ragged CSV/TSV column blowups in linear time and memory', () => {
    // 10,000 commas on row 1 followed by 50,000 1-column rows: rejected cleanly without quadratic padding.
    const pathological = ','.repeat(10_000) + '\n' + 'x\n'.repeat(50_000);
    const t0 = performance.now();
    expect(readDelimited(pathological, ',')).toBeNull();
    expect(performance.now() - t0).toBeLessThan(1000);

    // 400 columns on row 1 followed by 2,000 1-column rows: parsed without eagerly allocating 800k empty strings.
    const ragged = Array.from({ length: 400 }, (_, i) => `c${i}`).join(',') + '\n' + 'x\n'.repeat(2_000);
    const table = readDelimited(ragged, ',');
    expect(table).not.toBeNull();
    expect(table!.headers).toHaveLength(400);
    expect(table!.rows).toHaveLength(2_000);
    expect(table!.rows[0]).toEqual(['x']);
  });

  it('parses a 512 KB CSV in linear time', () => {
    const line = '2026-12-24,alpha,beta,"gamma, delta",42\n';
    const big = 'date,a,b,c,n\n' + line.repeat(Math.floor((512 * 1024) / line.length));
    const start = performance.now();
    const table = readDelimited(big, ',');
    const elapsed = performance.now() - start;
    expect(table).not.toBeNull();
    expect(table!.headers).toEqual(['date', 'a', 'b', 'c', 'n']);
    expect(table!.rows.length).toBeGreaterThan(10_000);
    expect(elapsed).toBeLessThan(2000);
  });
});

describe('CSV and TSV view mode decisions', () => {
  const base = { isDelimited: true, isText: true, isEmpty: false, parsed: true, showSource: false, editing: false };

  it('defaults to table, switches to source, and always lets editing win', () => {
    expect(delimitedViewMode(base)).toBe('table');
    expect(delimitedShowsSourceToggle(base)).toBe(true);
    expect(delimitedViewMode({ ...base, showSource: true })).toBe('source');
    expect(delimitedShowsSourceToggle({ ...base, showSource: true })).toBe(true);
    expect(delimitedViewMode({ ...base, editing: true })).toBe('editor');
    expect(delimitedShowsSourceToggle({ ...base, editing: true })).toBe(false);
  });

  it('falls back to unreadable when parsing fails, and ignores empty or non-delimited files', () => {
    expect(delimitedViewMode({ ...base, parsed: false })).toBe('unreadable');
    expect(delimitedShowsSourceToggle({ ...base, parsed: false })).toBe(false);
    expect(delimitedViewMode({ ...base, isEmpty: true, parsed: false })).toBe('other');
    expect(delimitedShowsSourceToggle({ ...base, isEmpty: true, parsed: false })).toBe(false);
    expect(delimitedViewMode({ ...base, isDelimited: false })).toBe('other');
    expect(delimitedViewMode({ ...base, isText: false })).toBe('other');
  });
});
