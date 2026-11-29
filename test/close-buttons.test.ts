import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const COMPONENTS = join(__dirname, '..', 'src', 'web', 'components');
/** The heads of the panels and dialogs: the frame's, the drawers', the tour's and the browser handed over. */
const HEADS = /<header className="((?:drawer-head|relay-dialog-head|tour-head|handover-bar)\b[^"]*)"[^>]*>([\s\S]*?)<\/header>/g;
/** Heads with nothing to close: the question asked before a dialog closes, answered with its own two buttons. */
const NO_CLOSE = new Set(['DiscardConfirm.tsx']);

describe('closing a panel or a dialog', () => {
  it('is the same Close, in words, at the top right of every one (design language 10.1), never an icon of its own', () => {
    const heads: string[] = [];
    const wrong: string[] = [];
    for (const file of readdirSync(COMPONENTS).filter((f) => f.endsWith('.tsx'))) {
      for (const [, cls, body] of readFileSync(join(COMPONENTS, file), 'utf8').matchAll(HEADS)) {
        heads.push(`${file} ${cls}`);
        const closes = body!.includes('<DialogClose');
        if (/[×✕✖]/.test(body!) || closes === NO_CLOSE.has(file)) wrong.push(`${file} ${cls}`);
      }
    }
    // The check reads what it should: the panels and dialogs are many (those on the frame share its head).
    expect(heads.length).toBeGreaterThan(15);
    expect(wrong).toEqual([]);
  });
});
