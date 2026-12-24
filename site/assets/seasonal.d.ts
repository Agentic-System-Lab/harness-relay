// Types of seasonal.js for the tests (test/site-seasonal.test.ts); not published.
export type SeasonalThemeId =
  'new-year' | 'lunar-new-year' | 'valentines' | 'lantern' | 'dragon-boat' | 'mid-autumn' | 'halloween' | 'thanksgiving' | 'christmas';
export const SEASONAL_THEMES: readonly SeasonalThemeId[];
export function lunarMonthDay(date: Date): { month: number; day: number; leap: boolean } | null;
export function isLunarNewYearsEve(date: Date): boolean;
export function isThanksgivingWindow(date: Date): boolean;
export function pageLang(raw: unknown): 'en' | 'zh-TW';
export function resolveSeasonalTheme(lang: 'en' | 'zh-TW', date?: Date): SeasonalThemeId | null;
export function applySeasonalPage(doc: unknown, theme: SeasonalThemeId | null): void;
export function wire(deps?: { doc?: unknown; now?: Date }): SeasonalThemeId | null;
