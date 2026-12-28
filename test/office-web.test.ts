import { describe, expect, it } from 'vitest';
import {
  buildZip,
  sampleDocx,
  sampleEncryptedDocx,
  sampleIworkCover,
  sampleOdp,
  sampleOds,
  sampleOdt,
  samplePptx,
  sampleRtf,
  sampleXlsx,
  TINY_PNG,
} from '../e2e/support/office';
import { officeCardPreview, OfficeParseError, officeSummaryLines, parseOfficeFile } from '../src/web/office';
import { isOfficeFile, officeCategory, officeFormat, officeNoticeKind, safeOfficeHref, safeOfficeImageMime } from '../src/web/officeKind';
import { parseRtf } from '../src/web/rtf';
import { parseXml, xmlText } from '../src/web/xml';
import { normalizeZipPath, openZip, resolveZipPath } from '../src/web/zipRead';

describe('officeKind detection and security helpers', () => {
  it('recognizes all 10 Office / OpenDocument / RTF / Apple iWork extensions case-insensitively', () => {
    for (const [name, expected] of [
      ['report.docx', 'docx'],
      ['BUDGET.XLSX', 'xlsx'],
      ['deck.Pptx', 'pptx'],
      ['notes.odt', 'odt'],
      ['sheet.ods', 'ods'],
      ['slides.odp', 'odp'],
      ['memo.rtf', 'rtf'],
      ['proposal.pages', 'pages'],
      ['ledger.numbers', 'numbers'],
      ['keynote.key', 'key'],
    ] as const) {
      expect(officeFormat(name)).toBe(expected);
      expect(isOfficeFile(name)).toBe(true);
    }
    for (const nonOffice of ['README.md', 'data.csv', 'report.pdf', '.docx', 'docx', 'legacy.doc', 'macro.xlsm']) {
      expect(officeFormat(nonOffice)).toBeUndefined();
      expect(isOfficeFile(nonOffice)).toBe(false);
    }
    expect(officeCategory('docx')).toBe('document');
    expect(officeCategory('ods')).toBe('spreadsheet');
    expect(officeCategory('pptx')).toBe('presentation');
    expect(officeCategory('pages')).toBe('iwork');
  });

  it('maps every rendered data kind to an explicit native-Office notice kind', () => {
    expect(officeNoticeKind('docx', 'document')).toBe('document');
    expect(officeNoticeKind('xlsx', 'spreadsheet')).toBe('spreadsheet');
    expect(officeNoticeKind('pptx', 'presentation')).toBe('presentation');
    expect(officeNoticeKind('pages', 'embedded-pdf')).toBe('iwork-pdf');
    expect(officeNoticeKind('pages', 'embedded-image')).toBe('iwork-image');
  });

  it('allowlists only http/https/mailto links and local raster images', () => {
    expect(safeOfficeHref('https://example.com/a')).toBe('https://example.com/a');
    expect(safeOfficeHref('http://example.com')).toBe('http://example.com/');
    expect(safeOfficeHref('mailto:user@example.com')).toBe('mailto:user@example.com');
    expect(safeOfficeHref('javascript:alert(1)')).toBeUndefined();
    expect(safeOfficeHref('data:text/html,<script>alert(1)</script>')).toBeUndefined();
    expect(safeOfficeHref('file:///etc/passwd')).toBeUndefined();
    expect(safeOfficeHref('vbscript:msgbox(1)')).toBeUndefined();

    expect(safeOfficeImageMime('word/media/pic.PNG')).toBe('image/png');
    expect(safeOfficeImageMime('preview.jpg')).toBe('image/jpeg');
    expect(safeOfficeImageMime('media/x.svg')).toBeUndefined();
    expect(safeOfficeImageMime('media/x.emf')).toBeUndefined();
    expect(safeOfficeImageMime('media/x.html')).toBeUndefined();
  });
});

describe('zipRead security and path handling', () => {
  it('reads stored and deflated entries, supports archive comments, and normalizes paths safely', async () => {
    const buf = buildZip(
      [
        { name: 'a/hello.txt', data: 'Hello deflate!' },
        { name: 'b/raw.bin', data: TINY_PNG, store: true },
      ],
      'zip archive comment',
    );
    const zip = openZip(buf);
    expect(await zip.readText('a/hello.txt')).toBe('Hello deflate!');
    expect(await zip.readText('A/HELLO.TXT')).toBe('Hello deflate!');
    expect(Buffer.from((await zip.readBytes('b/raw.bin'))!)).toEqual(TINY_PNG);

    expect(normalizeZipPath('/word/./media/../media/a.png')).toBe('word/media/a.png');
    expect(normalizeZipPath('../escape.xml')).toBeNull();
    expect(normalizeZipPath('a/../../escape.xml')).toBeNull();
    expect(resolveZipPath('ppt/slides/slide1.xml', '../media/slide.png')).toBe('ppt/media/slide.png');
    expect(resolveZipPath('ppt/slides/slide1.xml', '../../../etc/passwd')).toBeNull();
    expect(resolveZipPath('word/document.xml', 'https://evil.example/a.png')).toBeNull();
  });

  it('rejects encrypted entries and zip bombs with forged header sizes', async () => {
    const enc = openZip(buildZip([{ name: 'secret.xml', data: 'abc', flags: 1 }]));
    expect(enc.encrypted).toBe(true);
    await expect(enc.readBytes('secret.xml')).rejects.toThrow(/Encrypted/);

    // Compress 200 KB of zeroes (tiny compressed payload), forge header uncompressed size as 10 bytes, enforce 1 KB cap.
    const big = Buffer.alloc(200 * 1024, 0x41);
    const bomb = openZip(buildZip([{ name: 'bomb.xml', data: big, forgedUncompressedSize: 10 }]));
    await expect(bomb.readBytes('bomb.xml', 1024)).rejects.toThrow(/size limit/i);
  });
});

describe('xml parser safety', () => {
  it('ignores DOCTYPE/ENTITY declarations (no XXE or Billion Laughs) and decodes standard entities', () => {
    const xxe = `<?xml version="1.0"?>
<!DOCTYPE foo [
  <!ENTITY lol "lol">
  <!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;">
]>
<root a="1 &amp; 2">&lt;ok&gt; &lol2; &#65; &#x1F4C4;<![CDATA[<raw>&tag</raw>]]></root>`;
    const root = parseXml(xxe);
    expect(root?.local).toBe('root');
    expect(root?.attrs.a).toBe('1 & 2');
    // Unknown entity &lol2; stays literal text rather than expanding exponentially.
    expect(xmlText(root!)).toBe('<ok> &lol2; A 📄<raw>&tag</raw>');
  });
});

describe('Office / OpenDocument / RTF / Apple iWork parsers', () => {
  it('parses .docx headings, styled runs, safe-only links, lists, tables, and local raster-only images', async () => {
    const data = await parseOfficeFile(sampleDocx(), 'docx');
    expect(data?.kind).toBe('document');
    if (data?.kind !== 'document') return;

    expect(data.blocks[0]).toEqual({ kind: 'heading', level: 1, runs: [{ text: 'Q4 Launch Summary' }] });
    const para = data.blocks[1];
    expect(para?.kind).toBe('paragraph');
    if (para?.kind === 'paragraph') {
      const safeLink = para.runs.find((r) => r.text === 'live metrics');
      const badLink = para.runs.find((r) => r.text === 'blocked link');
      expect(safeLink?.href).toBe('https://example.com/report');
      expect(badLink?.href).toBeUndefined();
    }
    // Bullet list + ordered list
    expect(data.blocks.filter((b) => b.kind === 'list')).toHaveLength(2);
    // Only the local PNG image is kept (external URL and SVG are dropped).
    const images = data.blocks.filter((b) => b.kind === 'image');
    expect(images).toHaveLength(1);
    if (images[0]?.kind === 'image') expect(images[0].image.mimeType).toBe('image/png');
    // Table parsed cleanly
    const table = data.blocks.find((b) => b.kind === 'table');
    expect(table?.kind).toBe('table');
    if (table?.kind === 'table') {
      expect(table.table.headers).toEqual(['Owner', 'Milestone', 'Target Region', 'Verification Notes']);
      expect(table.table.rows).toEqual([['Alice', 'Beta Rollout', 'APAC & US', 'All smoke tests green']]);
    }

    expect(officeSummaryLines(data, 3)).toEqual([
      'Q4 Launch Summary',
      'Status: On track — see live metrics and blocked link',
      'Verify API latency',
    ]);
  });

  it('parses .xlsx multiple sheets, shared/inline strings, Excel dates, booleans, and cached formula values', async () => {
    const data = await parseOfficeFile(sampleXlsx(), 'xlsx');
    expect(data?.kind).toBe('spreadsheet');
    if (data?.kind !== 'spreadsheet') return;

    expect(data.sheets.map((s) => s.name)).toEqual(['Revenue', 'Team']);
    expect(data.sheets[0]!.table.headers).toEqual(['Quarter', 'Date', 'Amount', 'Approved']);
    // Excel serial 46023 = 2026-01-01
    expect(data.sheets[0]!.table.rows).toEqual([['Q1', '2026-01-01', '1250', 'TRUE']]);
    expect(data.sheets[1]!.table.headers).toEqual(['Member', 'Role']);
    expect(data.sheets[1]!.table.rows).toEqual([['Bob', 'Design Lead']]);
    expect(officeSummaryLines(data, 2)).toEqual(['Quarter · Date · Amount · Approved', 'Q1 · 2026-01-01 · 1250 · TRUE']);
  });

  it('parses .pptx slide order, titles, bullets, embedded images, tables, and speaker notes', async () => {
    const data = await parseOfficeFile(samplePptx(), 'pptx');
    expect(data?.kind).toBe('presentation');
    if (data?.kind !== 'presentation') return;

    expect(data.slides).toHaveLength(2);
    expect(data.slides[0]!.title).toBe('Product Roadmap 2027');
    expect(data.slides[0]!.notes).toBe('Mention zero-dependency browser parsing.');
    expect(data.slides[0]!.blocks.some((b) => b.kind === 'image')).toBe(true);
    expect(data.slides[1]!.title).toBe('Metrics');
    expect(data.slides[1]!.blocks.some((b) => b.kind === 'table')).toBe(true);
    expect(officeSummaryLines(data, 2)).toEqual(['Product Roadmap 2027', 'Faster offline file previews']);
  });

  it('parses .odt, .ods (without expanding 1M empty repeated rows), and .odp', async () => {
    const odt = await parseOfficeFile(sampleOdt(), 'odt');
    expect(odt?.kind).toBe('document');
    if (odt?.kind === 'document') {
      expect(odt.blocks[0]).toEqual({ kind: 'heading', level: 1, runs: [{ text: 'Design Brief' }] });
      expect(odt.blocks.some((b) => b.kind === 'image')).toBe(true);
      expect(odt.blocks.some((b) => b.kind === 'table')).toBe(true);
    }

    const ods = await parseOfficeFile(sampleOds(), 'ods');
    expect(ods?.kind).toBe('spreadsheet');
    if (ods?.kind === 'spreadsheet') {
      expect(ods.sheets[0]!.name).toBe('Budget');
      expect(ods.sheets[0]!.table.headers).toEqual(['Category', 'Cost']);
      expect(ods.sheets[0]!.table.rows).toEqual([['Hosting', '42']]);
    }

    const odp = await parseOfficeFile(sampleOdp(), 'odp');
    expect(odp?.kind).toBe('presentation');
    if (odp?.kind === 'presentation') {
      expect(odp.slides[0]!.title).toBe('OpenDeck Intro');
      expect(odp.slides[0]!.notes).toBe('Speaker reminder');
    }
  });

  it('parses .rtf headings, Unicode CJK escapes, hex escapes, and simple tables', async () => {
    const parsed = parseRtf(sampleRtf());
    expect(parsed).not.toBeNull();
    expect(parsed!.blocks[0]).toEqual({ kind: 'heading', level: 1, runs: [{ text: 'Meeting Memo', bold: true }] });
    const data = await parseOfficeFile(sampleRtf(), 'rtf');
    expect(data?.kind).toBe('document');
    if (data?.kind === 'document') {
      expect(officeSummaryLines(data, 3)).toEqual(['Meeting Memo', 'Hello world and 中文 (é).', 'Col A · Col B']);
    }
    expect(parseRtf(Buffer.from('not an rtf file'))).toBeNull();
  });

  it('parses Apple iWork (.pages / .numbers / .key) embedded PDF, cover preview image, and iWork 09 XML', async () => {
    const cover = await parseOfficeFile(sampleIworkCover(), 'pages');
    expect(cover?.kind).toBe('embedded-image');
    const cardCover = await officeCardPreview(sampleIworkCover(), 'proposal.pages');
    expect(cardCover.lines).toEqual([]);
    expect(cardCover.image?.mimeType).toBe('image/jpeg');

    const withPdf = buildZip([{ name: 'QuickLook/Preview.pdf', data: Buffer.from('%PDF-1.4\n%%EOF\n'), store: true }]);
    const pdfRes = await parseOfficeFile(withPdf, 'key');
    expect(pdfRes?.kind).toBe('embedded-pdf');

    const legacyXml = buildZip([
      { name: 'index.xml', data: '<sl:document xmlns:sl="x"><sf:p xmlns:sf="y">Legacy iWork line</sf:p></sl:document>' },
    ]);
    const xmlRes = await parseOfficeFile(legacyXml, 'numbers');
    expect(xmlRes?.kind).toBe('document');
    if (xmlRes?.kind === 'document') expect(officeSummaryLines(xmlRes, 2)).toEqual(['Legacy iWork line']);
  });

  it('detects password-protected OOXML and encrypted ODF files with OfficeParseError("encrypted")', async () => {
    await expect(parseOfficeFile(sampleEncryptedDocx(), 'docx')).rejects.toMatchObject({
      code: 'encrypted',
    } satisfies Partial<OfficeParseError>);

    const encOdt = buildZip([
      { name: 'META-INF/manifest.xml', data: '<manifest:manifest><manifest:encryption-data/></manifest:manifest>' },
      { name: 'content.xml', data: 'encrypted-bytes' },
    ]);
    await expect(parseOfficeFile(encOdt, 'odt')).rejects.toMatchObject({ code: 'encrypted' });
  });
});
