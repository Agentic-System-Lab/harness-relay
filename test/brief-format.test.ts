import { describe, expect, it } from 'vitest';
import { applyBriefFormat, briefSaveAction } from '../src/web/briefFormat';

describe('briefSaveAction', () => {
  it('plans initial tasks when no execution tasks exist, reviews adjustments when tasks exist, and skips both when unchecked', () => {
    expect(briefSaveAction(false, true)).toBe('plan');
    expect(briefSaveAction(true, true)).toBe('adjust');
    expect(briefSaveAction(false, false)).toBe('none');
    expect(briefSaveAction(true, false)).toBe('none');
  });
});

describe('applyBriefFormat', () => {
  it('wraps selected text in bold and toggles bold off when already bold', () => {
    const wrapped = applyBriefFormat('Focus on organic growth only', 9, 23, 'bold', 'important');
    expect(wrapped.text).toBe('Focus on **organic growth** only');
    expect(wrapped.text.slice(wrapped.selectionStart, wrapped.selectionEnd)).toBe('organic growth');

    // Toggling again with the inner text selected removes surrounding `**`.
    const unwrapped = applyBriefFormat(wrapped.text, wrapped.selectionStart, wrapped.selectionEnd, 'bold', 'important');
    expect(unwrapped.text).toBe('Focus on organic growth only');
    expect(unwrapped.text.slice(unwrapped.selectionStart, unwrapped.selectionEnd)).toBe('organic growth');

    // Toggling when `**...**` itself is selected also removes it.
    const unwrappedOuter = applyBriefFormat('**Launch** now', 0, 10, 'bold', 'important');
    expect(unwrappedOuter.text).toBe('Launch now');
  });

  it('inserts and selects localized placeholders when nothing is selected on an empty line', () => {
    const bold = applyBriefFormat('', 0, 0, 'bold', '重點文字');
    expect(bold.text).toBe('**重點文字**');
    expect(bold.text.slice(bold.selectionStart, bold.selectionEnd)).toBe('重點文字');

    const heading = applyBriefFormat('', 0, 0, 'heading', '區段標題');
    expect(heading.text).toBe('## 區段標題');
    expect(heading.text.slice(heading.selectionStart, heading.selectionEnd)).toBe('區段標題');

    const bullet = applyBriefFormat('', 0, 0, 'bullet', '項目內容');
    expect(bullet.text).toBe('- 項目內容');
    expect(bullet.text.slice(bullet.selectionStart, bullet.selectionEnd)).toBe('項目內容');

    const numbered = applyBriefFormat('', 0, 0, 'numbered', '步驟內容');
    expect(numbered.text).toBe('1. 步驟內容');
    expect(numbered.text.slice(numbered.selectionStart, numbered.selectionEnd)).toBe('步驟內容');
  });

  it('toggles headings, bullet lists, and numbered lists across single and multiple lines', () => {
    const h = applyBriefFormat('Scope\nDetails', 2, 2, 'heading', 'Title');
    expect(h.text).toBe('## Scope\nDetails');
    const hOff = applyBriefFormat(h.text, 0, 8, 'heading', 'Title');
    expect(hOff.text).toBe('Scope\nDetails');

    const b = applyBriefFormat('Alpha\nBeta\n\nGamma', 0, 17, 'bullet', 'Item');
    expect(b.text).toBe('- Alpha\n- Beta\n\n- Gamma');
    const bOff = applyBriefFormat(b.text, 0, b.text.length, 'bullet', 'Item');
    expect(bOff.text).toBe('Alpha\nBeta\n\nGamma');

    const n = applyBriefFormat('- First\n- Second', 0, 16, 'numbered', 'Step');
    expect(n.text).toBe('1. First\n2. Second');
    const nOff = applyBriefFormat(n.text, 0, n.text.length, 'numbered', 'Step');
    expect(nOff.text).toBe('First\nSecond');
  });

  it('handles index 0 on a leading newline without duplicating it, and toggles headings across blank lines', () => {
    const leadingHeading = applyBriefFormat('\nHello', 0, 0, 'heading', 'Section');
    expect(leadingHeading.text).toBe('## Section\nHello');
    expect(leadingHeading.text.slice(leadingHeading.selectionStart, leadingHeading.selectionEnd)).toBe('Section');

    const leadingBullet = applyBriefFormat('\nHello', 0, 0, 'bullet', 'Item');
    expect(leadingBullet.text).toBe('- Item\nHello');

    const headingToggleBlank = applyBriefFormat('## Scope\n\n## Goals', 0, 18, 'heading', 'Section');
    expect(headingToggleBlank.text).toBe('Scope\n\nGoals');
  });
});
