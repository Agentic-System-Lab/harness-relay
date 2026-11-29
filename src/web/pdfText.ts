// A PDF page's text as lines (pure, for the tests): pdf.js gives its text as pieces, each with where it
// starts on the page; a result card previews the first lines of a PDF a reply made from them.

/** A piece of a page's text: its words, and where it starts (`x`, `y`, from the page's bottom left) and how tall it is. */
export interface PdfTextPiece {
  text: string;
  x: number;
  y: number;
  height: number;
  /** A line ends after it (pdf.js's `hasEOL`). */
  eol?: boolean;
}

/**
 * The page's lines from the top: pieces on the same baseline (within a third of their height) are one
 * line, read left to right, a space between two pieces where the first did not end in one (none between
 * two CJK characters); a line with no words left out.
 */
export function pdfLines(pieces: readonly PdfTextPiece[]): string[] {
  const lines: { y: number; height: number; pieces: PdfTextPiece[] }[] = [];
  for (const p of pieces) {
    if (!p.text) continue;
    const near = lines.find((l) => Math.abs(l.y - p.y) <= Math.max(l.height, p.height, 1) / 3);
    if (near) near.pieces.push(p);
    else lines.push({ y: p.y, height: p.height, pieces: [p] });
  }
  return lines
    .sort((a, b) => b.y - a.y)
    .map((l) =>
      l.pieces
        .sort((a, b) => a.x - b.x)
        .reduce(
          (line, p) =>
            line && !/\s$/.test(line) && !/^\s/.test(p.text) && !(cjk(line.slice(-1)) && cjk(p.text[0]!))
              ? `${line} ${p.text}`
              : line + p.text,
          '',
        )
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean);
}

/** A character of Chinese, Japanese or Korean writing, or their punctuation: no space goes between two. */
function cjk(ch: string): boolean {
  return /[　-〿぀-ヿ㐀-䶿一-鿿가-힯＀-￯]/.test(ch);
}
