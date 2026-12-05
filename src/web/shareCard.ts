// The picture a share's link shows in link previews (a chat app's, a social network's): the page's card,
// 1200×630 as they want one, drawn in the browser when the page is made (sharePage.tsx) and kept in the
// page as a PNG (`<meta name="share-card">`, shareDocument()), which the share links serve
// (share-link/worker.ts). It says what the page is (design/design-language.md, 10.5): Harness Relay's mark
// and name, that it is a shared conversation, its title (up to three lines, … when cut), the coding agents
// that answered, each in its colour, and the day it was shared. Light whatever the app's theme: previews
// put it on any background. The layout is pure (tested in test/share-card.test.ts); drawShareCard() draws
// it on a canvas.

import { graphemes, SHARE_CARD_PREFIX } from './share';

export const CARD_SIZE = { width: 1200, height: 630 } as const;

/** The card's layout, in its pixels, and its colours (the app's light ones, src/web/styles.css). */
export const CARD = {
  pad: 72,
  bg: '#ffffff',
  text: '#18181b',
  muted: '#71717a',
  /** Harness Relay's mark (the favicon's three dots) and name, at the top. */
  brand: { top: 64, mark: 40, size: 30, gap: 14 },
  /** "Shared conversation", over the title. */
  label: { baseline: 206, size: 28 },
  /** The title: up to three lines. */
  title: { top: 232, size: 64, line: 80, lines: 3 },
  /** At the foot: the agents that answered (a dot of their colour, then their name), and the day it was shared. */
  foot: { baseline: 558, size: 28, dot: 10, dotGap: 14, gap: 36 },
} as const;

/** The favicon's three dots (`site/favicon.svg`, its 32-unit box): x, y, radius, colour. */
export const CARD_MARK = [
  [9, 16, 6, '#d97757'],
  [23, 10, 5, '#10a37f'],
  [23, 23, 5, '#7c5cff'],
] as const;

/** Marks a line never starts with (closing brackets and quotes, stops, commas…), in English and Chinese. */
const CLOSES = /^[\p{Pe}\p{Pf}.,:;!?%…‥、。，．：；！？]+$/u;
/** Marks a line never ends with (opening brackets and quotes). */
const OPENS = /^[\p{Ps}\p{Pi}]+$/u;

/**
 * Where a line of text may break: after each word (Intl.Segmenter's, which knows Chinese words), else after
 * each character; a closing mark kept with what it closes, an opening one with what it opens.
 */
function pieces(text: string): string[] {
  const split =
    typeof Intl.Segmenter === 'function'
      ? Array.from(new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text), (s) => s.segment)
      : Array.from(text);
  const out: string[] = [];
  let opening = '';
  for (const piece of split) {
    if (CLOSES.test(piece) && out.length && !opening) out[out.length - 1] += piece;
    else if (OPENS.test(piece)) opening += piece;
    else {
      out.push(opening + piece);
      opening = '';
    }
  }
  if (opening) out.push(opening);
  return out;
}

/**
 * The lines `text` takes within `width`, as `measure` measures them: at most `max`, the last one ending in …
 * when the text goes on. A word wider than a line breaks between its characters.
 */
export function fitLines(text: string, measure: (s: string) => number, width: number, max: number): string[] {
  const words = text.replace(/\s+/g, ' ').trim();
  if (!words || max < 1) return [];
  const lines: string[] = [];
  let line = '';
  const push = () => {
    lines.push(line.trimEnd());
    line = '';
  };
  for (const piece of pieces(words)) {
    if (measure(line + piece) <= width) {
      line += piece;
      continue;
    }
    if (line.trim()) push();
    const start = piece.trimStart();
    if (measure(start) <= width) {
      line = start;
      continue;
    }
    // Wider than a line by itself: as many of its characters as fit on each.
    for (const char of graphemes(start)) {
      if (line && measure(line + char) > width) push();
      line += char;
    }
  }
  if (line.trim()) push();
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  const chars = graphemes(kept[max - 1]!);
  while (chars.length && measure(`${chars.join('').trimEnd()}…`) > width) chars.pop();
  kept[max - 1] = `${chars.join('').trimEnd()}…`;
  return kept;
}

/**
 * How many of the agents' chips fit in `width` (each a dot, the gap after it and the name, then the gap
 * to the next), keeping room for "+N" for those left out.
 */
export function fitChips(names: readonly string[], measure: (s: string) => number, width: number): { shown: number; more: number } {
  const { dot, dotGap, gap } = CARD.foot;
  const chip = (name: string) => dot * 2 + dotGap + measure(name);
  let used = 0;
  for (let i = 0; i < names.length; i++) {
    const next = used + (i ? gap : 0) + chip(names[i]!);
    const left = names.length - i - 1;
    const room = left ? gap + measure(`+${left}`) : 0;
    if (next + room > width) return { shown: i, more: names.length - i };
    used = next;
  }
  return { shown: names.length, more: 0 };
}

export interface CardContent {
  /** The conversation's title. */
  title: string;
  /** "Shared conversation", in the page's language. */
  label: string;
  /** When it was shared ("Shared on December 5, 2026"). */
  shared: string;
  /** The coding agents that answered, by name, with their colour (a CSS colour). */
  agents: { name: string; color: string }[];
  /** The page's language (the canvas picks its glyphs by it), and the app's font family. */
  lang: string;
  font: string;
}

/** The card, drawn on a canvas, as a PNG data URL; undefined where the browser cannot draw or encode one. */
export function drawShareCard(o: CardContent): string | undefined {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = CARD_SIZE.width;
    canvas.height = CARD_SIZE.height;
    canvas.lang = o.lang;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    if ('lang' in ctx) (ctx as { lang: string }).lang = o.lang;
    const font = (weight: number, size: number) => `${weight} ${size}px ${o.font}`;
    const measure = (s: string) => ctx.measureText(s).width;
    const { pad, brand, label, title, foot } = CARD;
    const inner = CARD_SIZE.width - pad * 2;
    ctx.fillStyle = CARD.bg;
    ctx.fillRect(0, 0, CARD_SIZE.width, CARD_SIZE.height);
    ctx.textBaseline = 'alphabetic';

    // The mark and the name, centred on each other.
    const scale = brand.mark / 32;
    for (const [x, y, r, color] of CARD_MARK) {
      ctx.beginPath();
      ctx.arc(pad + x * scale, brand.top + y * scale, r * scale, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
    ctx.font = font(650, brand.size);
    ctx.fillStyle = CARD.text;
    ctx.textBaseline = 'middle';
    ctx.fillText('Harness Relay', pad + brand.mark + brand.gap, brand.top + brand.mark / 2);
    ctx.textBaseline = 'alphabetic';

    ctx.font = font(500, label.size);
    ctx.fillStyle = CARD.muted;
    ctx.fillText(o.label, pad, label.baseline, inner);

    ctx.font = font(700, title.size);
    ctx.fillStyle = CARD.text;
    const lines = fitLines(o.title, measure, inner, title.lines);
    lines.forEach((line, i) => ctx.fillText(line, pad, title.top + title.size * 0.8 + i * title.line));

    // The day on the right, the agents on the left in the room it leaves.
    ctx.font = font(500, foot.size);
    ctx.fillStyle = CARD.muted;
    const day = measure(o.shared);
    ctx.textAlign = 'right';
    ctx.fillText(o.shared, CARD_SIZE.width - pad, foot.baseline);
    ctx.textAlign = 'left';
    const names = o.agents.map((a) => a.name);
    const { shown, more } = fitChips(names, measure, inner - day - foot.gap);
    let x = pad;
    // The dots sit on the middle of the names' capitals.
    const middle = foot.baseline - foot.size * 0.36;
    for (const agent of o.agents.slice(0, shown)) {
      ctx.beginPath();
      ctx.arc(x + foot.dot, middle, foot.dot, 0, Math.PI * 2);
      ctx.fillStyle = agent.color;
      ctx.fill();
      x += foot.dot * 2 + foot.dotGap;
      ctx.fillStyle = CARD.text;
      ctx.fillText(agent.name, x, foot.baseline);
      x += measure(agent.name) + foot.gap;
    }
    if (more) {
      ctx.fillStyle = CARD.muted;
      ctx.fillText(`+${more}`, x, foot.baseline);
    }
    const png = canvas.toDataURL('image/png');
    return png.startsWith(SHARE_CARD_PREFIX) ? png : undefined;
  } catch {
    return undefined;
  }
}
