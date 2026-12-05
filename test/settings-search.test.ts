import { describe, expect, it } from 'vitest';
import { PROVIDERS, PROVIDER_LABEL } from '../src/shared/types';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';
import {
  APPS_ITEMS,
  CATEGORY_SECTIONS,
  LIBRARY_ITEMS,
  SETTINGS_CATEGORIES,
  categoryOf,
  itemHref,
  routeFromHash,
  settingsHref,
} from '../src/web/route';
import {
  LEAD_ROWS,
  OAUTH_SETTINGS,
  entryHref,
  keywordList,
  searchSettings,
  settingsEntries,
  settingsTerms,
  type SettingsEntry,
} from '../src/web/settingsSearch';

const entries = { en: settingsEntries(en), 'zh-TW': settingsEntries(zhTW) };
const ids = (list: SettingsEntry[]) => list.map((e) => e.id);
const first = (lang: keyof typeof entries, query: string) => searchSettings(entries[lang], query)[0]?.id;

describe('settings search: what it finds', () => {
  it.each(Object.entries(entries))('lists every card, every row of Apps and tools, and the folded rows, once each (%s)', (_, list) => {
    expect(new Set(ids(list)).size).toBe(list.length);
    // Every card a category holds (its own top aside, but Apps', which is its card's too).
    const cards = SETTINGS_CATEGORIES.flatMap((c) => CATEGORY_SECTIONS[c].filter((s) => s === 'apps' || s !== c));
    for (const section of cards)
      expect(
        list.some((e) => e.section === section && !e.item && !e.anchor),
        section,
      ).toBe(true);
    for (const item of [...APPS_ITEMS, ...LIBRARY_ITEMS])
      expect(
        list.filter((e) => e.item === item),
        item,
      ).toHaveLength(1);
    for (const anchor of [...Object.values(LEAD_ROWS), OAUTH_SETTINGS])
      expect(
        list.filter((e) => e.anchor === anchor),
        anchor,
      ).toHaveLength(1);
    for (const p of PROVIDERS) expect(list.find((e) => e.id === p)?.title).toBe(PROVIDER_LABEL[p]);
  });

  it('lists them in the same order in both languages, each with a name, a sentence, a place and other words', () => {
    expect(ids(entries.en)).toEqual(ids(entries['zh-TW']));
    for (const list of Object.values(entries)) {
      for (const e of list) {
        expect(e.title.trim(), e.id).not.toBe('');
        expect(e.description.trim(), e.id).not.toBe('');
        expect(e.keywords.length, e.id).toBeGreaterThan(0);
        expect(e.where.length, e.id).toBeGreaterThan(0);
      }
    }
  });

  it('places each one in the category that holds its card, as the page names it', () => {
    for (const [lang, list] of Object.entries(entries)) {
      const t = lang === 'en' ? en : zhTW;
      for (const e of list) expect(e.where[0], e.id).toBe(t.settings.categories[categoryOf(e.section)]);
    }
    const mail = entries.en.find((e) => e.id === 'mail')!;
    expect(mail.where).toEqual(['Apps', 'Mail and calendar']);
    expect(entries.en.find((e) => e.id === 'mcp')!.where).toEqual(['Advanced', 'Tool library']);
    expect(entries['zh-TW'].find((e) => e.id === 'lead#longTerm')!.where).toEqual(['成員', '首席成員']);
  });

  it('leads each one where its own link does: a row of Apps and tools to its row, the others to their card', () => {
    for (const e of entries.en) {
      const href = entryHref(e);
      expect(href, e.id).toBe(e.item ? itemHref(e.item) : settingsHref(e.section));
      // An address this version knows, which opens that card (or row) in its category.
      expect(routeFromHash(href), e.id).toEqual({ page: 'settings', section: e.section, ...(e.item ? { item: e.item } : {}) });
    }
    expect(entryHref(entries.en.find((e) => e.id === 'computer')!)).toBe('#/settings/apps/computer');
    expect(entryHref(entries.en.find((e) => e.id === 'jobs')!)).toBe('#/settings/tools/jobs');
    expect(entryHref(entries.en.find((e) => e.id === 'lead#longTerm')!)).toBe('#/settings/lead');
    expect(entryHref(entries.en.find((e) => e.id === 'apps#oauth')!)).toBe('#/settings/apps');
  });

  it('reads the locales’ other words, separated by commas, ideographic commas or 、', () => {
    expect(keywordList(' dark mode, light ,, 深色，淺色、夜間 ')).toEqual(['dark mode', 'light', '深色', '淺色', '夜間']);
    expect(keywordList('')).toEqual([]);
    expect(Object.keys(en.settings.search.keywords).sort()).toEqual(Object.keys(zhTW.settings.search.keywords).sort());
  });
});

describe('settings search: ranking', () => {
  it('finds nothing for an empty search, or one of spaces', () => {
    expect(searchSettings(entries.en, '')).toEqual([]);
    expect(searchSettings(entries.en, '   ')).toEqual([]);
    expect(settingsTerms('  ')).toEqual([]);
  });

  it('puts the name that matches first, ignoring case and full-width letters', () => {
    expect(first('en', 'labs')).toBe('labs');
    expect(first('en', 'LABS')).toBe('labs');
    expect(first('en', 'ｌａｂｓ')).toBe('labs');
    expect(first('en', 'sandbox')).toBe('sandboxes');
    expect(first('en', 'voice')).toBe('voice');
    expect(first('en', 'mcp')).toBe('mcp');
    expect(first('en', 'Codex')).toBe('codex');
    expect(first('zh-TW', '沙箱')).toBe('sandboxes');
    expect(first('zh-TW', '語音')).toBe('voice');
    expect(first('zh-TW', '實驗室')).toBe('labs');
  });

  it('finds a setting by the words people use for it, in either language', () => {
    expect(first('en', 'dark mode')).toBe('theme');
    expect(first('zh-TW', '深色')).toBe('theme');
    expect(first('zh-TW', 'dark')).toBe('theme');
    expect(first('en', 'Gmail')).toBe('mail');
    expect(first('zh-TW', '信箱')).toBe('mail');
    expect(first('en', 'Ollama')).toBe('backends');
    expect(first('en', 'OAuth')).toBe('apps#oauth');
    expect(first('zh-TW', '密鑰')).toBe('handoffs');
    expect(first('en', 'deploy')).toBe('publish');
    expect(first('zh-TW', '手機')).toBe('home-screen');
    expect(first('en', 'onboarding')).toBe('tour');
    expect(first('en', 'cursor-agent')).toBe('cursor');
    expect(first('zh-TW', 'gemini')).toBe('antigravity');
    expect(first('en', 'CodeAct')).toBe('labs');
  });

  it('needs every word to match somewhere in the same setting', () => {
    expect(ids(searchSettings(entries.en, 'mail password'))).toEqual(['mail']);
    expect(ids(searchSettings(entries['zh-TW'], '郵件 密碼'))).toEqual(['mail']);
    expect(searchSettings(entries.en, 'mail zzzz-nothing')).toEqual([]);
    expect(searchSettings(entries.en, 'qwertyuiop')).toEqual([]);
  });

  it('finds the folded rows of the lead member, and both memories, the lead member’s first by its name', () => {
    expect(first('en', 'long-term memory')).toBe('lead#longTerm');
    expect(first('zh-TW', '長期記憶')).toBe('lead#longTerm');
    const memories = ids(searchSettings(entries['zh-TW'], '記憶'));
    expect(memories.slice(0, 2).sort()).toEqual(['lead#longTerm', 'memory']);
    expect(first('en', 'name new chats')).toBe('lead#chatTitles');
    expect(first('zh-TW', '探索')).toBe('lead#suggestions');
  });

  it('keeps page order among results that match alike, and lists every member for what each card has', () => {
    const keys = ids(searchSettings(entries.en, 'API key'));
    const members = PROVIDERS.filter((p) => keys.includes(p));
    // Every member with a sign-in has API keys on its card; in page order among themselves.
    expect(members).toEqual(PROVIDERS.filter((p) => ['claude', 'codex', 'grok', 'cursor', 'antigravity', 'copilot', 'muse'].includes(p)));
    expect(keys.filter((k) => members.includes(k as never))).toEqual(members);
    // A category's name finds what it holds, after any name that matches.
    const advanced = ids(searchSettings(entries.en, 'advanced'));
    expect(advanced).toContain('labs');
    expect(advanced).toContain('mcp');
    expect(advanced).not.toContain('theme');
  });

  it('counts the words every member card shares less than a card’s own: an update is the version’s first', () => {
    expect(first('en', 'update')).toBe('version');
    expect(first('zh-TW', '更新')).toBe('version');
    expect(ids(searchSettings(entries.en, 'update'))).toContain('claude');
    expect(first('en', 'API key')).toBe('backends');
    // A member's own names still find it first.
    expect(first('en', 'anthropic')).toBe('claude');
  });

  it('takes at most eight words, without repeats', () => {
    expect(settingsTerms('a b c d e f g h i j')).toHaveLength(8);
    expect(settingsTerms('Mail mail MAIL')).toEqual(['mail']);
  });
});
