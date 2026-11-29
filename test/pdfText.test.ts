import { describe, expect, it } from 'vitest';
import { pdfLines, type PdfTextPiece } from '../src/web/pdfText';

const piece = (text: string, x: number, y: number, height = 12): PdfTextPiece => ({ text, x, y, height });

describe("a PDF page's lines", () => {
  it('are read from the top, each left to right, whatever order the pieces come in', () => {
    expect(pdfLines([piece('world', 120, 700), piece('second line', 72, 680), piece('Hello', 72, 700)])).toEqual([
      'Hello world',
      'second line',
    ]);
  });

  it('take pieces a little off the same baseline (a superscript, a rounding) into one line, not those a line apart', () => {
    expect(pdfLines([piece('E = mc', 72, 700), piece('2', 120, 703, 8), piece('next', 72, 686)])).toEqual(['E = mc 2', 'next']);
  });

  it('put no space between two CJK characters, nor where a piece already has one', () => {
    expect(pdfLines([piece('A 公司最便宜', 72, 700), piece('，但要等 6 週。', 160, 700)])).toEqual(['A 公司最便宜，但要等 6 週。']);
    expect(pdfLines([piece('Revenue ', 72, 700), piece('up', 140, 700)])).toEqual(['Revenue up']);
  });

  it('leave out empty pieces and lines of spaces, and runs of spaces become one', () => {
    expect(pdfLines([piece('', 72, 720), piece('   ', 72, 700), piece('Title    here', 72, 680)])).toEqual(['Title here']);
    expect(pdfLines([])).toEqual([]);
  });
});
