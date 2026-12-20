import { describe, expect, it } from 'vitest';
import { currentLang, isDefaultTitle, parseLang, t, withLang } from '../src/server/i18n';
import { builtinPresets } from '../src/server/presets';
import { LANG_NAMES, browserLang, lastChoice, loadMessages } from '../src/web/i18n';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';

/** Same keys and same list lengths, recursively (types only check the keys). */
function shape(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(shape);
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, shape((v as any)[k])]),
    );
  return typeof v;
}

describe('server language', () => {
  it('follows X-Relay-Lang, then Accept-Language, defaulting to zh-TW', () => {
    expect(parseLang('en')).toBe('en');
    expect(parseLang('zh-TW', 'en-US')).toBe('zh-TW');
    expect(parseLang(undefined, 'en-GB,en;q=0.9')).toBe('en');
    expect(parseLang(undefined, 'ja-JP')).toBe('zh-TW');
    expect(parseLang('fr')).toBe('zh-TW');
  });

  it('carries the language through async work started inside a request', async () => {
    expect(currentLang()).toBe('zh-TW');
    const inside = await withLang('en', async () => {
      await new Promise((r) => setTimeout(r, 1));
      return t().busy;
    });
    expect(inside).toMatch(/still replying/);
    expect(t().busy).toMatch(/回覆中/);
  });

  it('has the built-in templates and default titles in both languages', () => {
    expect(builtinPresets('en').map((p) => p.name)).toContain('General-question panel');
    expect(builtinPresets('zh-TW').map((p) => p.name)).toContain('一般問題智囊團');
    expect(builtinPresets('en').map((p) => p.id)).toEqual(builtinPresets('zh-TW').map((p) => p.id));
    expect(isDefaultTitle('New chat')).toBe(true);
    expect(isDefaultTitle('新對話')).toBe(true);
    expect(isDefaultTitle('My chat')).toBe(false);
  });
});

describe('web language', () => {
  it('picks the browser language: any Chinese → 繁體中文, otherwise English', () => {
    expect(browserLang(['zh-TW', 'en'])).toBe('zh-TW');
    expect(browserLang(['zh-CN'])).toBe('zh-TW');
    expect(browserLang(['en-US', 'zh-TW'])).toBe('en');
    expect(browserLang(['ja-JP', 'ko'])).toBe('en');
    expect(browserLang([])).toBe('en');
  });

  it("loads each language's messages when asked, and names each language as its messages do", async () => {
    // The page carries only the language it shows (i18n.tsx), so the switch names them without loading them.
    expect(await loadMessages('en')).toBe(en);
    expect(await loadMessages('zh-TW')).toBe(zhTW);
    expect(LANG_NAMES).toEqual({ en: en.langName, 'zh-TW': zhTW.langName });
  });

  it('shows the language chosen last, though one chosen before it finishes loading after it', async () => {
    const pending = new Map<string, { resolve: () => void; reject: (err: Error) => void }>();
    const load = (lang: string) => new Promise<void>((resolve, reject) => pending.set(lang, { resolve, reject }));
    const shown: string[] = [];
    const choose = lastChoice(load, (lang: string) => shown.push(lang));
    // English, then Chinese at once: Chinese loads first, English after it.
    const english = choose('en');
    const chinese = choose('zh-TW');
    pending.get('zh-TW')!.resolve();
    await chinese;
    pending.get('en')!.resolve();
    await english;
    expect(shown).toEqual(['zh-TW']);
    // The same language twice: once shown, when the second one's load finishes.
    const a = choose('en');
    const first = pending.get('en')!;
    const b = choose('en');
    first.resolve();
    await a;
    expect(shown).toEqual(['zh-TW']);
    pending.get('en')!.resolve();
    await b;
    expect(shown).toEqual(['zh-TW', 'en']);
  });

  it('says when the language chosen cannot be loaded, unless another was chosen after it', async () => {
    const pending = new Map<string, { resolve: () => void; reject: (err: Error) => void }>();
    const load = (lang: string) => new Promise<void>((resolve, reject) => pending.set(lang, { resolve, reject }));
    const shown: string[] = [];
    const choose = lastChoice(load, (lang: string) => shown.push(lang));
    const english = choose('en');
    pending.get('en')!.reject(new Error('404'));
    await expect(english).rejects.toThrow('404');
    // Failing after another choice: nothing to say, and the later one is shown.
    const again = choose('en');
    const chinese = choose('zh-TW');
    pending.get('en')!.reject(new Error('404'));
    await expect(again).resolves.toBeUndefined();
    pending.get('zh-TW')!.resolve();
    await chinese;
    expect(shown).toEqual(['zh-TW']);
  });

  it('has the same messages in both languages', () => {
    expect(shape(en)).toEqual(shape(zhTW));
    expect(en.effortLabel('xhigh')).toBe('Extra high (xhigh)');
    expect(en.effortLabel('high')).toBe('High');
    expect(zhTW.effortLabel('high')).toBe('高（high）');
  });

  it('says why a project block was not applied, and what approving a task goes on without, in both languages', () => {
    const unclosed = { block: 'purpose' as const, reason: 'malformed' as const, why: 'unclosed' as const, max: 20 };
    expect(en.taskGroup.part.unapplied(unclosed)).toBe(
      'This task’s purpose not updated: a code fence (```) before it never closes, so all after it reads as code',
    );
    expect(zhTW.taskGroup.part.unapplied(unclosed)).toBe(
      '沒有更新這個任務負責什麼：它前面的程式碼區塊（```）沒有結尾，之後的內容都被當成程式碼',
    );
    // One the chat may show as code: never applied as an example.
    const code = { block: 'message' as const, reason: 'malformed' as const, why: 'code' as const, to: 'API', max: 20 };
    expect(en.taskGroup.part.unapplied(code)).toMatch(
      /: the chat may show it as code or math there \(after a fence in a list item, or a code span or math the line before leaves open\), and an example is never applied$/,
    );
    expect(zhTW.taskGroup.part.unapplied(code)).toMatch(
      /：聊天可能把它顯示成程式碼或數學式（前面有清單項目裡的程式碼區塊，或前一行有沒結束的行內程式碼或數學式），範例不會被套用$/,
    );
    const failed = { block: 'card' as const, reason: 'failed' as const, title: 'Lost', max: 20 };
    expect(en.taskGroup.part.unapplied(failed)).toBe('Card "Lost" not added or changed: Harness Relay could not apply it');
    expect(zhTW.taskGroup.part.unapplied(failed)).toBe('沒有新增或修改卡片「Lost」：Harness Relay 沒能套用');
    expect(en.taskGroup.reviewUndone(1)).toBe('Something it wrote for the project was not sent or applied: approving goes on without it');
    expect(en.taskGroup.reviewUndone(3)).toBe('3 things it wrote for the project were not sent or applied: approving goes on without them');
    expect(zhTW.taskGroup.reviewUndone(3)).toBe('有 3 項專案內容沒有送出或套用，確認後會在沒有它們的情況下往下進行');
    // A card the board lacks, by the id it named; one saved before the id was kept, by its title.
    expect(en.taskGroup.part.cardSkipped['unknown-card']({ id: 'c_9', title: 'c_9', chars: 0, max: 200 })).toBe(
      'Not changed: the board has no card with the id "c_9"',
    );
    expect(en.taskGroup.part.cardSkipped['unknown-card']({ title: 'Old card', chars: 0, max: 200 })).toBe(
      'Not changed: the board has no card "Old card"',
    );
    expect(zhTW.taskGroup.part.cardSkipped['unknown-card']({ id: 'c_9', title: 'c_9', chars: 0, max: 200 })).toBe(
      '沒有改：看板上沒有 id 為「c_9」的卡片',
    );
    expect(zhTW.taskGroup.part.cardSkipped['unknown-card']({ title: 'Old card', chars: 0, max: 200 })).toBe(
      '沒有改：看板上沒有「Old card」這張卡片',
    );
  });

  it('frames preview region selection as asking a question or requesting a change in both languages', () => {
    expect(en.generativeUi.selectRegion).toBe('Point & ask');
    expect(en.generativeUi.annotatePanelLabel).toMatch(/question.*change/i);
    expect(en.generativeUi.annotatePlaceholder).toMatch(/ask.*change/i);
    expect(en.generativeUi.annotateDefaultPrompt).not.toMatch(/update|adjust/i);
    expect(en.appPreview.annotateDefaultPrompt).not.toMatch(/update|adjust/i);

    expect(zhTW.generativeUi.selectRegion).toBe('圈選提問');
    expect(zhTW.generativeUi.annotatePanelLabel).toMatch(/提問.*調整/);
    expect(zhTW.generativeUi.annotatePlaceholder).toMatch(/問題.*調整/);
    expect(zhTW.generativeUi.annotateDefaultPrompt).not.toMatch(/調整|修改/);
    expect(zhTW.appPreview.annotateDefaultPrompt).not.toMatch(/調整|修改/);
    expect(zhTW.appPreview.readOnlyNotice).toContain('圈選提問');
  });
});
