import { describe, expect, it } from 'vitest';
import { changes, draftWith } from '../src/web/leadCard';

describe("the lead member card's drafts", () => {
  const saved = { enabled: true, review: false, autoTidy: true };

  it('keeps what differs from what is saved, and forgets a change back', () => {
    const off = draftWith(saved, {}, { enabled: false });
    expect(off).toEqual({ enabled: false });
    expect(changes(off)).toBe(true);
    const both = draftWith(saved, off, { review: true });
    expect(both).toEqual({ enabled: false, review: true });
    // Switched back: as saved, so nothing to save for it.
    const back = draftWith(saved, both, { enabled: true });
    expect(back).toEqual({ review: true });
    expect(draftWith(saved, back, { review: false })).toEqual({});
    expect(changes({})).toBe(false);
  });

  it('leaves a part of the draft the change does not touch as it is', () => {
    // Saved meanwhile as the draft says (another browser): a later change elsewhere keeps it, which saves the same.
    expect(draftWith({ ...saved, enabled: false }, { enabled: false }, { autoTidy: false })).toEqual({ enabled: false, autoTidy: false });
  });
});
