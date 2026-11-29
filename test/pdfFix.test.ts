import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { matchCidCollections } from '../src/web/pdfFix';
import { pdfLines } from '../src/web/pdfText';

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array) => new TextDecoder('latin1').decode(data);

/** A font object as ReportLab writes one, its descendant inline: `ordering` with `encoding`. */
const font = (ordering: string, encoding: string) =>
  `%PDF-1.3\n3 0 obj\n<< /BaseFont /MSung-Light /DescendantFonts [ << /BaseFont /MSung-Light /CIDSystemInfo << /Ordering (${ordering}) /Registry (Adobe) /Supplement 1 >> >> ] /Encoding /${encoding} /Subtype /Type0 /Type /Font >>\nendobj\n4 0 obj\n<< /Length 3 >>\nendobj\n`;

describe("a CJK font's collection, matched to its Unicode encoding", () => {
  it("is made the encoding's, padded so that every byte stays where it was", () => {
    const before = bytes(font('CNS1', 'UniGB-UCS2-H'));
    const after = matchCidCollections(before);
    expect(after.length).toBe(before.length);
    expect(text(after)).toContain('/Ordering (GB1)  /Registry');
    expect(text(after).replace('(GB1) ', '(CNS1)')).toBe(text(before));
    expect(text(matchCidCollections(bytes(font('Japan1', 'UniGB-UTF16-V'))))).toContain('/Ordering (GB1)    /Registry');
  });

  it('is left alone where it is already right, cannot fit, or the encoding is no Unicode one', () => {
    for (const [ordering, encoding] of [
      ['GB1', 'UniGB-UCS2-H'],
      ['CNS1', 'UniCNS-UTF16-H'],
      ['GB1', 'UniCNS-UCS2-H'],
      ['CNS1', 'GBK-EUC-H'],
    ]) {
      const data = bytes(font(ordering!, encoding!));
      expect(matchCidCollections(data), `${ordering} ${encoding}`).toBe(data);
    }
    const plain = bytes('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n');
    expect(matchCidCollections(plain)).toBe(plain);
  });

  it("makes ReportLab's MSung-Light read as the words it wrote, with pdf.js (its CMaps as the app bundles them)", async () => {
    const file = new Uint8Array(readFileSync(join(__dirname, 'fixtures', 'pdf', 'reportlab-msung-light.pdf')));
    const lines = async (data: Uint8Array) => {
      const doc = await getDocument({
        data,
        cMapUrl: join(__dirname, '..', 'node_modules', 'pdfjs-dist', 'cmaps') + '/',
        cMapPacked: true,
        verbosity: 0,
      }).promise;
      const content = await (await doc.getPage(1)).getTextContent();
      const found = pdfLines(
        content.items.flatMap((i) => ('str' in i ? [{ text: i.str, x: i.transform[4], y: i.transform[5], height: i.height }] : [])),
      );
      await doc.loadingTask.destroy();
      return found;
    };
    const written = ['本週笑話精選', 'A 公司最便宜，但要等 6 週。', 'B 公司含兩年保固。', 'C 公司可以分三期付款。'];
    expect(await lines(file.slice())).not.toEqual(written);
    expect(await lines(matchCidCollections(file))).toEqual(written);
  });
});
