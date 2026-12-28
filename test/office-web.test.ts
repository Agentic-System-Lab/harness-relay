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

  it('guards XML parser against malformed attribute loops and decodes uppercase &#X...; hex entities', () => {
    expect(parseXml('<a / >')).toBeNull();
    expect(parseXml('<a =1>hi</a>')).toBeNull();
    const hex = parseXml('<root>&#X41;&#x42;</root>');
    expect(hex && xmlText(hex)).toBe('AB');
  });

  it('honors reordered PPTX sldIdLst via namespaced r:id (not numeric id)', async () => {
    const pptx = buildZip([
      {
        name: 'ppt/presentation.xml',
        data: `<?xml version="1.0"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId2"/>
    <p:sldId id="257" r:id="rId1"/>
  </p:sldIdLst>
</p:presentation>`,
      },
      {
        name: 'ppt/_rels/presentation.xml.rels',
        data: `<?xml version="1.0"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
</Relationships>`,
      },
      {
        name: 'ppt/slides/slide1.xml',
        data: `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Second Slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
      },
      {
        name: 'ppt/slides/slide2.xml',
        data: `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>First Slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
      },
    ]);
    const res = await parseOfficeFile(pptx, 'pptx');
    expect(res?.kind).toBe('presentation');
    if (res?.kind === 'presentation') {
      expect(res.slides.map((s) => s.title)).toEqual(['First Slide', 'Second Slide']);
    }
  });

  it('strips XLSX <rPh> phonetic ruby runs and rolls midnight serial dates cleanly', async () => {
    const xlsx = buildZip([
      {
        name: 'xl/workbook.xml',
        data: `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        data: `<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>`,
      },
      {
        name: 'xl/sharedStrings.xml',
        data: `<sst><si><t>東京</t><rPh sb="0" eb="2"><t>トウキョウ</t></rPh></si></sst>`,
      },
      {
        name: 'xl/styles.xml',
        data: `<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="22"/></cellXfs></styleSheet>`,
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        data: `<worksheet><sheetData>
          <row r="1"><c r="A1" t="inlineStr"><is><t>City</t><rPh sb="0" eb="4"><t>シティー</t></rPh></is></c><c r="B1" t="inlineStr"><is><t>Timestamp</t></is></c></row>
          <row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" s="1"><v>46023.999999</v></c></row>
        </sheetData></worksheet>`,
      },
    ]);
    const res = await parseOfficeFile(xlsx, 'xlsx');
    expect(res?.kind).toBe('spreadsheet');
    if (res?.kind === 'spreadsheet') {
      expect(res.sheets[0]!.table.headers).toEqual(['City', 'Timestamp']);
      expect(res.sheets[0]!.table.rows).toEqual([['東京', '2026-01-02 00:00']]);
    }
  });

  it('extracts DOCX body-level content controls (<w:sdt>) and <wp:docPr> image alt text', async () => {
    const docx = buildZip([
      {
        name: 'word/document.xml',
        data: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
          <w:body>
            <w:sdt><w:sdtContent><w:p><w:r><w:t>Inside SDT block</w:t></w:r></w:p></w:sdtContent></w:sdt>
            <w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="Pic1" descr="System architecture"/><a:blip r:embed="rIdImg"/></wp:inline></w:drawing></w:r></w:p>
          </w:body>
        </w:document>`,
      },
      {
        name: 'word/_rels/document.xml.rels',
        data: `<Relationships><Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/arch.png"/></Relationships>`,
      },
      { name: 'word/media/arch.png', data: TINY_PNG, store: true },
    ]);
    const res = await parseOfficeFile(docx, 'docx');
    expect(res?.kind).toBe('document');
    if (res?.kind === 'document') {
      expect(res.blocks[0]).toEqual({ kind: 'paragraph', runs: [{ text: 'Inside SDT block' }] });
      expect(res.blocks[1]?.kind).toBe('image');
      if (res.blocks[1]?.kind === 'image') expect(res.blocks[1].image.alt).toBe('System architecture');
    }
  });

  it('handles RTF \\bin binary runs, hex heading font sizes, brace-scoped \\u fallback, and deep nesting', () => {
    // 1. \bin3 inside \pict contains `{}}` which must be skipped as binary rather than unbalancing braces.
    const rtfWithBin = Buffer.from("{\\rtf1\\ansi{\\pict\\bin3 {}}}{\\fs36\\b \\'e9t\\'e9\\par}{\\u20013}hello\\par}", 'latin1');
    const parsed = parseRtf(rtfWithBin);
    expect(parsed).not.toBeNull();
    expect(parsed!.blocks[0]).toEqual({ kind: 'heading', level: 1, runs: [{ text: 'été', bold: true }] });
    expect(parsed!.blocks[1]).toEqual({ kind: 'paragraph', runs: [{ text: '中hello' }] });

    // 2. Deep brace nesting (>256) skips overflow content safely and resumes once braces balance back.
    const deep = Buffer.from(`{\\rtf1\\ansi ${'{'.repeat(300)}deep${'}'.repeat(300)} after}`, 'latin1');
    const deepParsed = parseRtf(deep);
    expect(deepParsed?.blocks[0]).toEqual({ kind: 'paragraph', runs: [{ text: ' after' }] });
  });

  it('handles malformed ODF repeat attributes and invalid iWork Preview.pdf fallback gracefully', async () => {
    const ods = buildZip([
      {
        name: 'content.xml',
        data: `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
          <office:body><office:spreadsheet>
            <table:table table:name="BadAttrs">
              <table:table-row table:number-rows-repeated="abc">
                <table:table-cell table:number-columns-repeated="nope"><text:p>Key</text:p></table:table-cell>
                <table:table-cell><text:p>Value</text:p></table:table-cell>
              </table:table-row>
              <table:table-row>
                <table:table-cell><text:p>A</text:p></table:table-cell>
                <table:table-cell><text:p>1</text:p></table:table-cell>
              </table:table-row>
            </table:table>
          </office:spreadsheet></office:body>
        </office:document-content>`,
      },
    ]);
    const odsRes = await parseOfficeFile(ods, 'ods');
    expect(odsRes?.kind).toBe('spreadsheet');
    if (odsRes?.kind === 'spreadsheet') {
      expect(odsRes.sheets[0]!.table.headers).toEqual(['Key', 'Value']);
      expect(odsRes.sheets[0]!.table.rows).toEqual([['A', '1']]);
    }

    // Corrupt QuickLook/Preview.pdf (missing %PDF- header) falls back to preview.jpg.
    const badPdfIwork = buildZip([
      { name: 'QuickLook/Preview.pdf', data: Buffer.from('not a pdf payload'), store: true },
      { name: 'preview.jpg', data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), store: true },
    ]);
    const iworkRes = await parseOfficeFile(badPdfIwork, 'pages');
    expect(iworkRes?.kind).toBe('embedded-image');
  });
});
