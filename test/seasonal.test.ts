import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  activeSeasonalTheme,
  applySeasonal,
  isLunarNewYearsEve,
  isSeasonalEnabled,
  isThanksgivingWindow,
  lunarMonthDay,
  parseSeasonalEnabled,
  readSeasonalEnabled,
  resolveSeasonalTheme,
  saveSeasonalEnabled,
  SEASONAL_KEY,
  SEASONAL_THEMES,
  setSeasonalEnabled,
  setSeasonalLang,
  startSeasonal,
  type SeasonalDocument,
} from '../src/web/seasonal';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';

/** Local calendar date at noon. */
const day = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12, 0, 0, 0);

function fakeDocument() {
  const html = new Map<string, string>();
  const doc: SeasonalDocument = {
    documentElement: {
      setAttribute: (k, v) => void html.set(k, v),
      removeAttribute: (k) => void html.delete(k),
    },
  };
  return { doc, html };
}

function memoryStorage() {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
}

describe('seasonal calendar resolution', () => {
  it('resolves shared solar holidays in both languages', () => {
    for (const lang of ['zh-TW', 'en'] as const) {
      expect(resolveSeasonalTheme(lang, day(2026, 12, 30)), `${lang} 12/30`).toBeNull();
      expect(resolveSeasonalTheme(lang, day(2026, 12, 31)), `${lang} 12/31`).toBe('new-year');
      expect(resolveSeasonalTheme(lang, day(2027, 1, 1)), `${lang} 1/1`).toBe('new-year');
      expect(resolveSeasonalTheme(lang, day(2027, 1, 2)), `${lang} 1/2`).toBe('new-year');
      expect(resolveSeasonalTheme(lang, day(2027, 1, 3)), `${lang} 1/3`).toBeNull();

      expect(resolveSeasonalTheme(lang, day(2026, 12, 19)), `${lang} 12/19`).toBeNull();
      expect(resolveSeasonalTheme(lang, day(2026, 12, 20)), `${lang} 12/20`).toBe('christmas');
      expect(resolveSeasonalTheme(lang, day(2026, 12, 24)), `${lang} 12/24`).toBe('christmas');
      expect(resolveSeasonalTheme(lang, day(2026, 12, 26)), `${lang} 12/26`).toBe('christmas');
      expect(resolveSeasonalTheme(lang, day(2026, 12, 27)), `${lang} 12/27`).toBeNull();

      expect(resolveSeasonalTheme(lang, day(2026, 2, 12)), `${lang} 2/12`).toBeNull();
      expect(resolveSeasonalTheme(lang, day(2026, 2, 13)), `${lang} 2/13`).toBe('valentines');
      expect(resolveSeasonalTheme(lang, day(2026, 2, 14)), `${lang} 2/14`).toBe('valentines');
      expect(resolveSeasonalTheme(lang, day(2026, 2, 15)), `${lang} 2/15`).toBeNull();
    }
  });

  it('resolves Chinese lunar festivals only in zh-TW, handling 29-day and 30-day lunar Eves and leap months', () => {
    // 2026: LNY Eve is Feb 16 (lunar 12/29), LNY 1/1 is Feb 17, 1/5 is Feb 21
    expect(isLunarNewYearsEve(day(2026, 2, 15))).toBe(false);
    expect(isLunarNewYearsEve(day(2026, 2, 16))).toBe(true);
    expect(resolveSeasonalTheme('zh-TW', day(2026, 2, 16))).toBe('lunar-new-year');
    expect(resolveSeasonalTheme('zh-TW', day(2026, 2, 17))).toBe('lunar-new-year');
    expect(resolveSeasonalTheme('zh-TW', day(2026, 2, 21))).toBe('lunar-new-year');
    expect(resolveSeasonalTheme('zh-TW', day(2026, 2, 22))).toBeNull();
    expect(resolveSeasonalTheme('en', day(2026, 2, 17))).toBeNull();

    // 2027: LNY Eve is Feb 6 (lunar 12/30), LNY 1/1 is Feb 7
    expect(isLunarNewYearsEve(day(2027, 2, 5))).toBe(false);
    expect(isLunarNewYearsEve(day(2027, 2, 6))).toBe(true);
    expect(resolveSeasonalTheme('zh-TW', day(2027, 2, 6))).toBe('lunar-new-year');
    expect(resolveSeasonalTheme('zh-TW', day(2027, 2, 7))).toBe('lunar-new-year');

    // 2026 Lantern Festival: Lunar 1/15 = Mar 3 (window Mar 2..4)
    expect(resolveSeasonalTheme('zh-TW', day(2026, 3, 1))).toBeNull();
    expect(resolveSeasonalTheme('zh-TW', day(2026, 3, 2))).toBe('lantern');
    expect(resolveSeasonalTheme('zh-TW', day(2026, 3, 3))).toBe('lantern');
    expect(resolveSeasonalTheme('zh-TW', day(2026, 3, 4))).toBe('lantern');
    expect(resolveSeasonalTheme('zh-TW', day(2026, 3, 5))).toBeNull();
    expect(resolveSeasonalTheme('en', day(2026, 3, 3))).toBeNull();

    // 2026 Dragon Boat Festival: Lunar 5/5 = Jun 19 (window Jun 18..20)
    expect(resolveSeasonalTheme('zh-TW', day(2026, 6, 17))).toBeNull();
    expect(resolveSeasonalTheme('zh-TW', day(2026, 6, 18))).toBe('dragon-boat');
    expect(resolveSeasonalTheme('zh-TW', day(2026, 6, 19))).toBe('dragon-boat');
    expect(resolveSeasonalTheme('zh-TW', day(2026, 6, 20))).toBe('dragon-boat');
    expect(resolveSeasonalTheme('zh-TW', day(2026, 6, 21))).toBeNull();
    expect(resolveSeasonalTheme('en', day(2026, 6, 19))).toBeNull();

    // 2026 Mid-Autumn Festival: Lunar 8/15 = Sep 25 (window Sep 23..26)
    expect(resolveSeasonalTheme('zh-TW', day(2026, 9, 22))).toBeNull();
    expect(resolveSeasonalTheme('zh-TW', day(2026, 9, 23))).toBe('mid-autumn');
    expect(resolveSeasonalTheme('zh-TW', day(2026, 9, 25))).toBe('mid-autumn');
    expect(resolveSeasonalTheme('zh-TW', day(2026, 9, 26))).toBe('mid-autumn');
    expect(resolveSeasonalTheme('zh-TW', day(2026, 9, 27))).toBeNull();
    expect(resolveSeasonalTheme('en', day(2026, 9, 25))).toBeNull();

    // 2025 had a leap 6th month (starts Jul 25); 2028 has a leap 5th month (5bis/5 = Jun 27).
    // Leap months never trigger regular lunar festivals.
    const leap = lunarMonthDay(day(2025, 7, 25));
    expect(leap).toEqual({ month: 6, day: 1, leap: true });
    expect(lunarMonthDay(day(2028, 6, 27))).toEqual({ month: 5, day: 5, leap: true });
    expect(resolveSeasonalTheme('zh-TW', day(2028, 6, 27))).toBeNull();
    // 2024: LNY 1/5 overlaps Feb 14; 2014: Lantern 1/15 overlaps Feb 14.
    // zh-TW prioritizes lunar festivals, en shows Valentine's Day.
    expect(resolveSeasonalTheme('zh-TW', day(2024, 2, 14))).toBe('lunar-new-year');
    expect(resolveSeasonalTheme('en', day(2024, 2, 14))).toBe('valentines');
    expect(resolveSeasonalTheme('zh-TW', day(2014, 2, 14))).toBe('lantern');
    expect(resolveSeasonalTheme('en', day(2014, 2, 14))).toBe('valentines');
  });

  it('resolves Halloween windows per language and Thanksgiving only in English (including Dec 1 rollover)', () => {
    // Halloween: en Oct 25..31, zh-TW Oct 29..31
    expect(resolveSeasonalTheme('en', day(2026, 10, 24))).toBeNull();
    expect(resolveSeasonalTheme('en', day(2026, 10, 25))).toBe('halloween');
    expect(resolveSeasonalTheme('zh-TW', day(2026, 10, 25))).toBeNull();
    expect(resolveSeasonalTheme('zh-TW', day(2026, 10, 28))).toBeNull();
    expect(resolveSeasonalTheme('zh-TW', day(2026, 10, 29))).toBe('halloween');
    expect(resolveSeasonalTheme('zh-TW', day(2026, 10, 31))).toBe('halloween');
    expect(resolveSeasonalTheme('en', day(2026, 11, 1))).toBeNull();

    // Thanksgiving 2026: 4th Thursday is Nov 26 (Thu 26..Sun 29)
    expect(isThanksgivingWindow(day(2026, 11, 25))).toBe(false);
    expect(isThanksgivingWindow(day(2026, 11, 26))).toBe(true);
    expect(isThanksgivingWindow(day(2026, 11, 29))).toBe(true);
    expect(isThanksgivingWindow(day(2026, 11, 30))).toBe(false);
    expect(resolveSeasonalTheme('en', day(2026, 11, 26))).toBe('thanksgiving');
    expect(resolveSeasonalTheme('zh-TW', day(2026, 11, 26))).toBeNull();

    // Thanksgiving 2024: 4th Thursday is Nov 28, so Sunday falls on Dec 1!
    expect(isThanksgivingWindow(day(2024, 11, 28))).toBe(true);
    expect(isThanksgivingWindow(day(2024, 12, 1))).toBe(true);
    expect(isThanksgivingWindow(day(2024, 12, 2))).toBe(false);
    expect(resolveSeasonalTheme('en', day(2024, 12, 1))).toBe('thanksgiving');
  });
});

describe('seasonal preference storage and runtime state', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('defaults to enabled and disables only on explicit off values', () => {
    expect(parseSeasonalEnabled(null)).toBe(true);
    expect(parseSeasonalEnabled(undefined)).toBe(true);
    expect(parseSeasonalEnabled('')).toBe(true);
    expect(parseSeasonalEnabled('on')).toBe(true);
    expect(parseSeasonalEnabled('off')).toBe(false);
    expect(parseSeasonalEnabled('false')).toBe(false);
    expect(parseSeasonalEnabled('0')).toBe(false);

    const storage = memoryStorage();
    expect(readSeasonalEnabled(storage)).toBe(true);
    saveSeasonalEnabled(storage, false);
    expect(storage.data.get(SEASONAL_KEY)).toBe('off');
    expect(readSeasonalEnabled(storage)).toBe(false);
    saveSeasonalEnabled(storage, true);
    expect(storage.data.get(SEASONAL_KEY)).toBe('on');
    expect(readSeasonalEnabled(storage)).toBe(true);

    const refusing = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(readSeasonalEnabled(refusing)).toBe(true);
    expect(() => saveSeasonalEnabled(refusing, false)).not.toThrow();
    expect(readSeasonalEnabled(null)).toBe(true);
  });

  it('applies and clears data-seasonal on <html> and reacts to toggles, language switches, and other tabs', () => {
    vi.useFakeTimers();
    const midAutumn = day(2026, 9, 25);
    vi.setSystemTime(midAutumn);

    const { doc, html } = fakeDocument();
    const storage = memoryStorage();
    let otherTab: ((e: { key: string | null; newValue: string | null }) => void) | undefined;
    vi.stubGlobal('document', doc);
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('addEventListener', (type: string, fn: typeof otherTab) => type === 'storage' && (otherTab = fn));

    applySeasonal(doc, 'christmas');
    expect(html.get('data-seasonal')).toBe('christmas');
    applySeasonal(doc, null);
    expect(html.has('data-seasonal')).toBe(false);

    // Default ON: zh-TW on Mid-Autumn activates mid-autumn
    startSeasonal('zh-TW', midAutumn);
    expect(isSeasonalEnabled()).toBe(true);
    expect(activeSeasonalTheme()).toBe('mid-autumn');
    expect(html.get('data-seasonal')).toBe('mid-autumn');

    // Switching language to en clears mid-autumn immediately
    setSeasonalLang('en', midAutumn);
    expect(activeSeasonalTheme()).toBeNull();
    expect(html.has('data-seasonal')).toBe(false);

    // Switching back to zh-TW restores mid-autumn
    setSeasonalLang('zh-TW', midAutumn);
    expect(activeSeasonalTheme()).toBe('mid-autumn');
    expect(html.get('data-seasonal')).toBe('mid-autumn');

    // Turning off in Settings persists 'off' and clears attribute
    setSeasonalEnabled(false, midAutumn);
    expect(isSeasonalEnabled()).toBe(false);
    expect(storage.data.get(SEASONAL_KEY)).toBe('off');
    expect(activeSeasonalTheme()).toBeNull();
    expect(html.has('data-seasonal')).toBe(false);

    // Another tab turns it back on, or clears localStorage (e.key === null) restoring default ON.
    otherTab!({ key: 'unrelated', newValue: 'on' });
    expect(isSeasonalEnabled()).toBe(false);
    otherTab!({ key: SEASONAL_KEY, newValue: 'on' });
    expect(isSeasonalEnabled()).toBe(true);
    expect(activeSeasonalTheme()).toBe('mid-autumn');
    expect(html.get('data-seasonal')).toBe('mid-autumn');

    setSeasonalEnabled(false, midAutumn);
    storage.data.clear();
    otherTab!({ key: null, newValue: null });
    expect(isSeasonalEnabled()).toBe(true);
    expect(activeSeasonalTheme()).toBe('mid-autumn');
  });

  it('refreshes across local midnight and when the tab returns to foreground', () => {
    vi.useFakeTimers();
    const beforeXmas = new Date(2026, 11, 19, 23, 59, 55, 0);
    vi.setSystemTime(beforeXmas);

    const html = new Map<string, string>();
    let visibilityState = 'hidden';
    let onVis: (() => void) | undefined;
    const doc = {
      documentElement: {
        setAttribute: (k: string, v: string) => void html.set(k, v),
        removeAttribute: (k: string) => void html.delete(k),
      },
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: (type: string, fn: () => void) => {
        if (type === 'visibilitychange') onVis = fn;
      },
    };
    const storage = memoryStorage();
    vi.stubGlobal('document', doc);
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('addEventListener', () => {});

    startSeasonal('en', beforeXmas);
    expect(activeSeasonalTheme()).toBeNull();
    expect(html.has('data-seasonal')).toBe(false);

    // Crossing midnight into Dec 20 triggers the scheduled midnight refresh.
    vi.advanceTimersByTime(8_000);
    expect(activeSeasonalTheme()).toBe('christmas');
    expect(html.get('data-seasonal')).toBe('christmas');

    // Moving past Dec 26 while tab is backgrounded, then returning to visible refreshes immediately.
    vi.setSystemTime(new Date(2026, 11, 27, 10, 0, 0, 0));
    visibilityState = 'visible';
    onVis!();
    expect(activeSeasonalTheme()).toBeNull();
    expect(html.has('data-seasonal')).toBe(false);
  });
});

describe('seasonal themes in styles and locales', () => {
  const css = readFileSync('src/web/seasonal.css', 'utf8');

  it('defines light, system-dark, and explicit-dark palettes for every seasonal theme and respects reduced motion', () => {
    for (const id of SEASONAL_THEMES) {
      expect(css, `${id} light`).toContain(`:root[data-seasonal='${id}'] {`);
      expect(css, `${id} system dark`).toContain(`:root:not([data-theme='light'])[data-seasonal='${id}'] {`);
      expect(css, `${id} explicit dark`).toContain(`:root[data-theme='dark'][data-seasonal='${id}'] {`);
    }
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('.seasonal-particles {\n    display: none;');
  });

  it('names and greets every seasonal theme in both languages without exclamation marks', () => {
    for (const t of [zhTW, en]) {
      expect(t.settings.seasonal.title).toBeTruthy();
      expect(t.settings.seasonal.hint).toBeTruthy();
      expect(t.settings.seasonal.toggle).toBeTruthy();
      expect(Object.keys(t.settings.seasonal.names).sort()).toEqual([...SEASONAL_THEMES].sort());
      expect(Object.keys(t.settings.seasonal.greetings).sort()).toEqual([...SEASONAL_THEMES].sort());
      for (const id of SEASONAL_THEMES) {
        expect(t.settings.seasonal.names[id]).toBeTruthy();
        expect(t.settings.seasonal.greetings[id]).toBeTruthy();
        expect(t.settings.seasonal.greetings[id]).not.toMatch(/[!！]/);
      }
    }
  });
});
