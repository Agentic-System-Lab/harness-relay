// Lightweight pure-JS RTF parser for the Files panel (no DOM, no dependencies).
// Extracts readable paragraphs, inline styles (bold, italic, underline, strike), and simple tables,
// while skipping header/metadata/picture/ignorable destinations.

import type { OfficeBlock, OfficeRun } from './officeTypes';

const MAX_RTF_BLOCKS = 2_000;
const MAX_RTF_CHARS = 512 * 1024;
const MAX_RTF_TABLE_ROWS = 5_000;
const MAX_RTF_TABLE_COLS = 200;
const MAX_RTF_DEPTH = 256;

const SKIP_DESTINATIONS = new Set([
  'fonttbl',
  'colortbl',
  'stylesheet',
  'info',
  'pict',
  'object',
  'header',
  'footer',
  'headerl',
  'headerr',
  'headerf',
  'footerl',
  'footerr',
  'footerf',
  'footnote',
  'listtable',
  'listoverridetable',
  'revtbl',
  'rsidtbl',
  'mmathPr',
  'themedata',
  'colorschememapping',
  'datastore',
  'latentstyles',
  'fldinst',
  'bkmkstart',
  'bkmkend',
  'xe',
  'tc',
  'rxe',
  'datafield',
  'xmlnstbl',
  'pgdsctbl',
  'generator',
]);

const CODEPAGES: Record<number, string> = {
  65001: 'utf-8',
  1252: 'windows-1252',
  1250: 'windows-1250',
  1251: 'windows-1251',
  1253: 'windows-1253',
  1254: 'windows-1254',
  1255: 'windows-1255',
  1256: 'windows-1256',
  1257: 'windows-1257',
  1258: 'windows-1258',
  950: 'big5',
  936: 'gb18030',
  932: 'shift_jis',
  949: 'euc-kr',
  874: 'windows-874',
};

interface RtfState {
  skip: boolean;
  uc: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  fontSize: number; // in half-points, default 24 (12pt)
}

function decoderFor(codepage: number): TextDecoder {
  const label = CODEPAGES[codepage] ?? 'windows-1252';
  try {
    return new TextDecoder(label);
  } catch {
    return new TextDecoder('windows-1252');
  }
}

function appendRun(runs: OfficeRun[], text: string, st: RtfState): void {
  if (!text) return;
  const prev = runs[runs.length - 1];
  const same =
    prev &&
    !prev.href &&
    !prev.code &&
    Boolean(prev.bold) === st.bold &&
    Boolean(prev.italic) === st.italic &&
    Boolean(prev.underline) === st.underline &&
    Boolean(prev.strike) === st.strike;
  if (same) {
    prev.text += text;
    return;
  }
  const run: OfficeRun = { text };
  if (st.bold) run.bold = true;
  if (st.italic) run.italic = true;
  if (st.underline) run.underline = true;
  if (st.strike) run.strike = true;
  runs.push(run);
}

/** Parse raw RTF bytes into Office document blocks, or null if not valid RTF. */
export function parseRtf(bytes: Uint8Array): { blocks: OfficeBlock[]; truncated: boolean } | null {
  const src = new TextDecoder('latin1').decode(bytes);
  const trimmedStart = src.trimStart();
  if (!trimmedStart.startsWith('{\\rtf')) return null;

  let i = src.indexOf('{\\rtf');
  const len = src.length;
  let codepage = 1252;
  let decoder = decoderFor(codepage);

  const stack: RtfState[] = [];
  let overflowDepth = 0;
  let state: RtfState = { skip: false, uc: 1, bold: false, italic: false, underline: false, strike: false, fontSize: 24 };
  let hexBytes: number[] = [];

  const blocks: OfficeBlock[] = [];
  let currentRuns: OfficeRun[] = [];
  let currentMaxFs = 0;
  let totalChars = 0;
  let truncated = false;

  // Simple table accumulator for consecutive \cell / \row sequences.
  let inTableRow = false;
  let currentRowCells: string[] = [];
  let pendingTableRows: string[][] = [];
  let tableTruncated = false;

  const flushHex = () => {
    if (!hexBytes.length) return;
    if (!state.skip) {
      const text = decoder.decode(new Uint8Array(hexBytes));
      if (text) {
        totalChars += text.length;
        if (totalChars > MAX_RTF_CHARS) {
          truncated = true;
          hexBytes = [];
          return;
        }
        if (state.fontSize > currentMaxFs) currentMaxFs = state.fontSize;
        appendRun(currentRuns, text, state);
      }
    }
    hexBytes = [];
  };

  const flushTable = () => {
    if (!pendingTableRows.length) return;
    if (blocks.length >= MAX_RTF_BLOCKS) {
      truncated = true;
      pendingTableRows = [];
      tableTruncated = false;
      return;
    }
    let cols = 0;
    for (const r of pendingTableRows) if (r.length > cols) cols = r.length;
    cols = Math.min(cols, MAX_RTF_TABLE_COLS);
    if (cols > 0) {
      const first = pendingTableRows[0]!.slice(0, cols);
      const headers = first.length === cols ? first : [...first, ...Array<string>(cols - first.length).fill('')];
      const rows = pendingTableRows.slice(1).map((r) => r.slice(0, cols));
      blocks.push({ kind: 'table', table: { headers, rows, ...(tableTruncated ? { truncated: true } : {}) } });
    }
    pendingTableRows = [];
    tableTruncated = false;
  };

  const flushParagraph = () => {
    flushHex();
    const plain = currentRuns
      .map((r) => r.text)
      .join('')
      .trim();
    if (!plain) {
      currentRuns = [];
      currentMaxFs = 0;
      return;
    }
    flushTable();
    if (blocks.length >= MAX_RTF_BLOCKS) {
      truncated = true;
      currentRuns = [];
      return;
    }
    const allBold = currentRuns.every((r) => !r.text.trim() || r.bold);
    if (currentMaxFs >= 36 && plain.length <= 160) {
      blocks.push({ kind: 'heading', level: 1, runs: currentRuns });
    } else if (currentMaxFs >= 30 && plain.length <= 160) {
      blocks.push({ kind: 'heading', level: 2, runs: currentRuns });
    } else if (currentMaxFs >= 26 && allBold && plain.length <= 140) {
      blocks.push({ kind: 'heading', level: 3, runs: currentRuns });
    } else {
      blocks.push({ kind: 'paragraph', runs: currentRuns });
    }
    currentRuns = [];
    currentMaxFs = 0;
  };

  const emitText = (text: string) => {
    flushHex();
    if (state.skip || !text) return;
    totalChars += text.length;
    if (totalChars > MAX_RTF_CHARS) {
      truncated = true;
      return;
    }
    if (state.fontSize > currentMaxFs) currentMaxFs = state.fontSize;
    appendRun(currentRuns, text, state);
  };

  let skipFallbackChars = 0;

  while (i < len && !truncated) {
    const ch = src[i]!;

    if (ch === '{') {
      flushHex();
      skipFallbackChars = 0;
      if (overflowDepth > 0 || stack.length >= MAX_RTF_DEPTH) {
        overflowDepth++;
        state = { ...state, skip: true };
      } else {
        stack.push({ ...state });
      }
      i++;
      continue;
    }
    if (ch === '}') {
      flushHex();
      skipFallbackChars = 0;
      if (overflowDepth > 0) {
        overflowDepth--;
      } else {
        state = stack.pop() ?? { skip: false, uc: 1, bold: false, italic: false, underline: false, strike: false, fontSize: 24 };
      }
      i++;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      i++;
      continue;
    }

    if (ch === '\\') {
      i++;
      if (i >= len) break;
      const next = src[i]!;

      // Hex escape \'hh
      if (next === "'") {
        const hex = src.slice(i + 1, i + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          i += 3;
          if (skipFallbackChars > 0) {
            skipFallbackChars--;
          } else if (!state.skip) {
            hexBytes.push(Number.parseInt(hex, 16));
          }
          continue;
        }
      }

      flushHex();

      // Ignorable destination marker \*
      if (next === '*') {
        state.skip = true;
        i++;
        continue;
      }

      // Escaped literal characters & single-symbol controls
      if (next === '\\' || next === '{' || next === '}') {
        i++;
        if (skipFallbackChars > 0) skipFallbackChars--;
        else emitText(next);
        continue;
      }
      if (next === '~') {
        i++;
        emitText('\u00A0');
        continue;
      }
      if (next === '_') {
        i++;
        emitText('-');
        continue;
      }
      if (next === '-') {
        i++;
        continue;
      }
      if (next === '\r' || next === '\n') {
        i++;
        if (!state.skip) flushParagraph();
        continue;
      }

      // Control word: [a-zA-Z]+ followed by optional signed integer and optional delimiting space.
      if (/[a-zA-Z]/.test(next)) {
        const wordStart = i;
        while (i < len && /[a-zA-Z]/.test(src[i]!)) i++;
        const word = src.slice(wordStart, i);

        let param: number | undefined;
        if (i < len && (src[i] === '-' || (src[i]! >= '0' && src[i]! <= '9'))) {
          const numStart = i;
          if (src[i] === '-') i++;
          while (i < len && src[i]! >= '0' && src[i]! <= '9') i++;
          param = Number.parseInt(src.slice(numStart, i), 10);
        }
        if (i < len && src[i] === ' ') i++;

        // Binary data run (\binN): must be skipped even inside skipped destinations (\pict/\object)
        // so raw bytes containing `{` or `}` never corrupt group nesting.
        if (word === 'bin' && param !== undefined && param > 0) {
          i = Math.min(len, i + param);
          continue;
        }
        if (word === 'ansicpg' && param !== undefined) {
          codepage = param;
          decoder = decoderFor(codepage);
          continue;
        }
        if (word === 'uc' && param !== undefined && param >= 0 && param <= 10) {
          state.uc = param;
          continue;
        }
        if (SKIP_DESTINATIONS.has(word)) {
          state.skip = true;
          continue;
        }
        if (state.skip) continue;

        if (word === 'u' && param !== undefined) {
          const code = param < 0 ? param + 65536 : param;
          if (code >= 0 && code <= 0xffff) {
            emitText(String.fromCharCode(code));
          }
          skipFallbackChars = state.uc;
        } else if (word === 'par') {
          if (inTableRow) emitText('\n');
          else flushParagraph();
        } else if (word === 'line') {
          emitText('\n');
        } else if (word === 'tab') {
          emitText('\t');
        } else if (word === 'page') {
          flushParagraph();
        } else if (word === 'b') {
          state.bold = param !== 0;
        } else if (word === 'i') {
          state.italic = param !== 0;
        } else if (word === 'ul') {
          state.underline = param !== 0;
        } else if (word === 'ulnone') {
          state.underline = false;
        } else if (word === 'strike') {
          state.strike = param !== 0;
        } else if (word === 'plain') {
          state.bold = false;
          state.italic = false;
          state.underline = false;
          state.strike = false;
          state.fontSize = 24;
        } else if (word === 'fs' && param !== undefined && param > 0) {
          state.fontSize = param;
        } else if (word === 'emdash') {
          emitText('—');
        } else if (word === 'endash') {
          emitText('–');
        } else if (word === 'lquote') {
          emitText('‘');
        } else if (word === 'rquote') {
          emitText('’');
        } else if (word === 'ldblquote') {
          emitText('“');
        } else if (word === 'rdblquote') {
          emitText('”');
        } else if (word === 'bullet') {
          emitText('• ');
        } else if (word === 'intbl') {
          inTableRow = true;
        } else if (word === 'cell') {
          inTableRow = true;
          if (currentRowCells.length < MAX_RTF_TABLE_COLS) {
            currentRowCells.push(
              currentRuns
                .map((r) => r.text)
                .join('')
                .trim(),
            );
          } else {
            tableTruncated = true;
          }
          currentRuns = [];
        } else if (word === 'row') {
          if (currentRuns.length && currentRowCells.length < MAX_RTF_TABLE_COLS) {
            currentRowCells.push(
              currentRuns
                .map((r) => r.text)
                .join('')
                .trim(),
            );
            currentRuns = [];
          } else {
            currentRuns = [];
          }
          if (currentRowCells.length) {
            if (pendingTableRows.length < MAX_RTF_TABLE_ROWS) {
              pendingTableRows.push(currentRowCells);
            } else {
              tableTruncated = true;
              truncated = true;
            }
          }
          currentRowCells = [];
          inTableRow = false;
        } else if (word === 'pard') {
          inTableRow = false;
        }
        continue;
      }

      // Unknown symbol escape: skip it.
      i++;
      continue;
    }

    // Plain character
    i++;
    if (skipFallbackChars > 0) {
      skipFallbackChars--;
      continue;
    }
    emitText(ch);
  }

  flushHex();
  if (currentRowCells.length) pendingTableRows.push(currentRowCells);
  flushParagraph();
  flushTable();

  return { blocks, truncated };
}
