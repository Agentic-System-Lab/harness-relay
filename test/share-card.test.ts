import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CARD, CARD_MARK, CARD_SIZE, fitChips, fitLines } from '../src/web/shareCard';
import { CARD_SIZE as LINK_CARD_SIZE } from '../share-link/link';

// The card a share's link shows in link previews (src/web/shareCard.ts): its size, as the share links
// serve it, and its layout, measured here with a stand-in for the canvas (each character one unit wide,
// a space too). The drawing itself, in a browser, is tried in e2e/specs/share.spec.ts.

const measure = (s: string) => Array.from(s).length;

describe('the card', () => {
  it('is the size link previews want, which the share links check', () => {
    expect(CARD_SIZE).toEqual({ width: 1200, height: 630 });
    expect(LINK_CARD_SIZE).toEqual(CARD_SIZE);
  });

  it("draws the website's mark: the favicon's three dots", () => {
    const favicon = readFileSync(new URL('../site/favicon.svg', import.meta.url), 'utf8');
    const dots = [...favicon.matchAll(/<circle cx="(\d+)" cy="(\d+)" r="(\d+)" fill="(#[0-9a-f]{6})"/g)].map((m) => [
      Number(m[1]),
      Number(m[2]),
      Number(m[3]),
      m[4],
    ]);
    expect(dots).toEqual(CARD_MARK.map((d) => [...d]));
  });

  it('keeps every part inside the card, the title’s lines above the foot', () => {
    const { pad, title, foot, label, brand } = CARD;
    expect(brand.top + brand.mark).toBeLessThan(label.baseline - label.size);
    expect(label.baseline).toBeLessThan(title.top);
    const lastLine = title.top + title.size * 0.8 + (title.lines - 1) * title.line;
    expect(lastLine + title.size * 0.25).toBeLessThan(foot.baseline - foot.size);
    // The foot's line on the margin, as the mark's top is on it at the top.
    expect(foot.baseline).toBeLessThanOrEqual(CARD_SIZE.height - pad);
    expect(brand.top).toBeLessThanOrEqual(pad);
  });
});

describe("the title's lines", () => {
  it('break between words, and between Chinese words, never inside one that fits a line', () => {
    expect(fitLines('pelicans eat fish and more fish', measure, 12, 3)).toEqual(['pelicans eat', 'fish and', 'more fish']);
    expect(fitLines('巴菲特投資與人生之道', measure, 5, 3)).toEqual(['巴菲特投資', '與人生之道']);
  });

  it('end in … on the last line when the title goes on', () => {
    expect(fitLines('one two three four five six seven', measure, 9, 2)).toEqual(['one two', 'three…']);
    const lines = fitLines('字'.repeat(40), measure, 10, 3);
    expect(lines).toEqual(['字'.repeat(10), '字'.repeat(10), `${'字'.repeat(9)}…`]);
  });

  it('never start with a closing mark, nor end with an opening one', () => {
    expect(fitLines('Hello, world. Fine.', measure, 6, 4)).toEqual(['Hello,', 'world.', 'Fine.']);
    expect(fitLines('see (the notes) now', measure, 8, 4)).toEqual(['see (the', 'notes)', 'now']);
    for (const width of [3, 4, 5, 6, 7]) {
      const lines = fitLines('巴菲特投資，與人生之道。「好」公司！', measure, width, 9);
      expect(lines.join(''), String(width)).toBe('巴菲特投資，與人生之道。「好」公司！');
      for (const line of lines) {
        expect(line, `${width}: ${lines.join('|')}`).not.toMatch(/^[，。」！]/);
        expect(line, `${width}: ${lines.join('|')}`).not.toMatch(/「$/);
      }
    }
  });

  it('break a word wider than a line between its characters', () => {
    expect(fitLines('a supercalifragilistic word', measure, 8, 4)).toEqual(['a', 'supercal', 'ifragili', 'stic…']);
  });

  it('are on one line each, spaces folded, and none for no title', () => {
    expect(fitLines('  Plan\n the   store ', measure, 40, 3)).toEqual(['Plan the store']);
    expect(fitLines('   ', measure, 40, 3)).toEqual([]);
    expect(fitLines('x', measure, 40, 0)).toEqual([]);
  });
});

describe("the agents' chips", () => {
  // A chip: the dot (20), the gap after it (14) and the name; 36 between chips.
  const chip = (name: string) => 2 * CARD.foot.dot + CARD.foot.dotGap + name.length;

  it('all show when they fit', () => {
    const names = ['Claude Code', 'Codex'];
    expect(fitChips(names, measure, chip('Claude Code') + CARD.foot.gap + chip('Codex'))).toEqual({ shown: 2, more: 0 });
  });

  it('leave room for "+N" for those that do not', () => {
    const names = ['Claude Code', 'Codex', 'Grok', 'Cursor'];
    const two = chip('Claude Code') + CARD.foot.gap + chip('Codex');
    expect(fitChips(names, measure, two + CARD.foot.gap + 2)).toEqual({ shown: 2, more: 2 });
    expect(fitChips(names, measure, two)).toEqual({ shown: 1, more: 3 });
    expect(fitChips(names, measure, 10)).toEqual({ shown: 0, more: 4 });
    expect(fitChips([], measure, 10)).toEqual({ shown: 0, more: 0 });
  });
});
