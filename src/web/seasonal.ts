/**
 * Seasonal appearance themes: festive ambient visuals driven by the current local date and the
 * interface language (`zh-TW` vs `en`), enabled by default and toggleable in Settings → Appearance
 * (kept in this browser's `localStorage`, like light/dark and language). Pure date/calendar logic is
 * tested in `test/seasonal.test.ts` and mirrored in `site/assets/seasonal.js` for the landing pages.
 */
import { useSyncExternalStore } from 'react';
import type { Lang } from '../shared/types';
import { currentLang } from './i18n';

export const SEASONAL_THEMES = [
  'new-year',
  'lunar-new-year',
  'valentines',
  'lantern',
  'dragon-boat',
  'mid-autumn',
  'halloween',
  'thanksgiving',
  'christmas',
] as const;
export type SeasonalThemeId = (typeof SEASONAL_THEMES)[number];

/** Where the on/off choice is kept in this browser (absent means enabled). */
export const SEASONAL_KEY = 'relay:seasonal';

/** Saved preference: enabled by default; only explicit off values disable it. */
export function parseSeasonalEnabled(value: unknown): boolean {
  return value !== 'off' && value !== 'false' && value !== '0';
}

export interface LunarDate {
  month: number;
  day: number;
  leap: boolean;
}

let chineseCalendarFmt: Intl.DateTimeFormat | null | undefined;

function getChineseCalendarFmt(): Intl.DateTimeFormat | null {
  if (chineseCalendarFmt !== undefined) return chineseCalendarFmt;
  try {
    chineseCalendarFmt = new Intl.DateTimeFormat('en-u-ca-chinese', { month: 'numeric', day: 'numeric' });
  } catch {
    chineseCalendarFmt = null;
  }
  return chineseCalendarFmt;
}

/**
 * Chinese lunar month and day for `date` in local time, using the runtime's built-in ICU calendar.
 * Leap months (e.g. `6bis`) are marked `leap: true` so lunar festivals do not trigger in leap months.
 */
export function lunarMonthDay(date: Date): LunarDate | null {
  const fmt = getChineseCalendarFmt();
  if (!fmt) return null;
  try {
    // Evaluate at local noon so daylight-saving shifts never cross a calendar day boundary.
    const noon = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12, 0, 0, 0);
    const parts = fmt.formatToParts(noon);
    const rawMonth = parts.find((p) => p.type === 'month')?.value?.trim();
    const rawDay = parts.find((p) => p.type === 'day')?.value?.trim();
    if (!rawMonth || !rawDay) return null;
    const dayMatch = /^(\d+)$/.exec(rawDay);
    if (!dayMatch) return null;
    const day = Number(dayMatch[1]);

    // Standard ICU numeric output: "1".."12", leap month "6bis" (or "M06bis" in some engines).
    const plainMonth = /^(\d+)$/.exec(rawMonth);
    if (plainMonth) return { month: Number(plainMonth[1]), day, leap: false };
    const prefixedMonth = /^M?0?(\d+)(bis)?$/i.exec(rawMonth);
    if (prefixedMonth) return { month: Number(prefixedMonth[1]), day, leap: Boolean(prefixedMonth[2]) };
    const leapSuffix = /^(\d+)\D+/.exec(rawMonth);
    if (leapSuffix) return { month: Number(leapSuffix[1]), day, leap: true };
    return null;
  } catch {
    return null;
  }
}

/** Whether `date` is Chinese New Year's Eve (the day immediately before Lunar 1/1, whether 12/29 or 12/30). */
export function isLunarNewYearsEve(date: Date): boolean {
  const tomorrow = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 12, 0, 0, 0);
  const next = lunarMonthDay(tomorrow);
  return Boolean(next && !next.leap && next.month === 1 && next.day === 1);
}

/** Whether `date` is inside the US Thanksgiving weekend (4th Thursday of November through Sunday). */
export function isThanksgivingWindow(date: Date): boolean {
  const y = date.getFullYear();
  const m = date.getMonth() + 1;
  const d = date.getDate();
  if (m !== 11 && !(m === 12 && d === 1)) return false;
  const nov1Dow = new Date(y, 10, 1, 12, 0, 0, 0).getDay();
  const fourthThu = 22 + ((4 - nov1Dow + 7) % 7);
  const startUtc = Date.UTC(y, 10, fourthThu);
  const curUtc = Date.UTC(y, m - 1, d);
  const diffDays = Math.round((curUtc - startUtc) / 86_400_000);
  return diffDays >= 0 && diffDays <= 3;
}

/**
 * The holiday theme active for `lang` on `date` (local calendar date), or `null` on ordinary days.
 * Priority resolves rare calendar overlaps (e.g. Lunar New Year / Lantern Festival taking precedence
 * over Valentine's Day in Traditional Chinese).
 */
export function resolveSeasonalTheme(lang: Lang, date: Date = new Date()): SeasonalThemeId | null {
  const month = date.getMonth() + 1;
  const day = date.getDate();

  // Shared solar holidays
  if ((month === 12 && day === 31) || (month === 1 && day <= 2)) return 'new-year';
  if (month === 12 && day >= 20 && day <= 26) return 'christmas';

  if (lang === 'zh-TW') {
    const lunar = lunarMonthDay(date);
    if (isLunarNewYearsEve(date) || (lunar && !lunar.leap && lunar.month === 1 && lunar.day >= 1 && lunar.day <= 5)) {
      return 'lunar-new-year';
    }
    if (lunar && !lunar.leap && lunar.month === 1 && lunar.day >= 14 && lunar.day <= 16) return 'lantern';
    if (lunar && !lunar.leap && lunar.month === 5 && lunar.day >= 4 && lunar.day <= 6) return 'dragon-boat';
    if (lunar && !lunar.leap && lunar.month === 8 && lunar.day >= 13 && lunar.day <= 16) return 'mid-autumn';
    if (month === 2 && day >= 13 && day <= 14) return 'valentines';
    if (month === 10 && day >= 29 && day <= 31) return 'halloween';
    return null;
  }

  // English (`en`)
  if (isThanksgivingWindow(date)) return 'thanksgiving';
  if (month === 10 && day >= 25 && day <= 31) return 'halloween';
  if (month === 2 && day >= 13 && day <= 14) return 'valentines';
  return null;
}

export interface SeasonalDocument {
  documentElement: { setAttribute(name: string, value: string): void; removeAttribute(name: string): void };
}

/** Reflects the active seasonal theme on `<html>` (`data-seasonal`), or clears it when inactive/off. */
export function applySeasonal(doc: SeasonalDocument, theme: SeasonalThemeId | null): void {
  if (theme) doc.documentElement.setAttribute('data-seasonal', theme);
  else doc.documentElement.removeAttribute('data-seasonal');
}

type SeasonalStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** Reads the saved enabled state; defaults to `true` when unset or storage is unavailable. */
export function readSeasonalEnabled(storage: SeasonalStorage | null | undefined): boolean {
  try {
    return parseSeasonalEnabled(storage?.getItem(SEASONAL_KEY));
  } catch {
    return true;
  }
}

/** Saves the enabled state; if storage is refused, the choice lasts until reload. */
export function saveSeasonalEnabled(storage: SeasonalStorage | null | undefined, enabled: boolean): void {
  try {
    storage?.setItem(SEASONAL_KEY, enabled ? 'on' : 'off');
  } catch {
    /* storage unavailable */
  }
}

// ---------- In the browser ----------

let enabled = true;
let lang: Lang = 'zh-TW';
let active: SeasonalThemeId | null = null;
let midnightTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function browserStorage(): SeasonalStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function notify(): void {
  for (const fn of listeners) fn();
}

function recompute(now: Date = new Date()): void {
  const next = enabled ? resolveSeasonalTheme(lang, now) : null;
  const changed = next !== active;
  active = next;
  if (typeof document !== 'undefined') applySeasonal(document, active);
  if (changed) notify();
}

function scheduleMidnightRefresh(): void {
  if (midnightTimer !== undefined) clearTimeout(midnightTimer);
  const now = new Date();
  const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 2, 0);
  const delay = Math.max(1_000, Math.min(nextMidnight.getTime() - now.getTime(), 86_405_000));
  midnightTimer = setTimeout(() => {
    recompute();
    scheduleMidnightRefresh();
  }, delay);
}

/**
 * Initializes seasonal theme state from `localStorage`, tracks other tabs and midnight transitions.
 * Called once in `main.tsx` before rendering.
 */
export function startSeasonal(initialLang: Lang = currentLang(), now: Date = new Date()): void {
  enabled = readSeasonalEnabled(browserStorage());
  lang = initialLang;
  active = enabled ? resolveSeasonalTheme(lang, now) : null;
  if (typeof document !== 'undefined') applySeasonal(document, active);
  if (typeof addEventListener === 'function') {
    addEventListener('storage', (e: StorageEvent) => {
      if (e.key !== SEASONAL_KEY) return;
      enabled = parseSeasonalEnabled(e.newValue);
      active = enabled ? resolveSeasonalTheme(lang) : null;
      if (typeof document !== 'undefined') applySeasonal(document, active);
      notify();
    });
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') recompute();
    });
  }
  scheduleMidnightRefresh();
  notify();
}

/** Updates the interface language used to resolve seasonal themes (called by `I18nProvider`). */
export function setSeasonalLang(nextLang: Lang, now: Date = new Date()): void {
  if (nextLang === lang) return;
  lang = nextLang;
  recompute(now);
}

/** Whether the user has seasonal themes enabled (default `true`). */
export function isSeasonalEnabled(): boolean {
  return enabled;
}

/** Sets whether seasonal themes are enabled, persisted in `localStorage`. */
export function setSeasonalEnabled(next: boolean, now: Date = new Date()): void {
  enabled = next;
  saveSeasonalEnabled(browserStorage(), next);
  active = enabled ? resolveSeasonalTheme(lang, now) : null;
  if (typeof document !== 'undefined') applySeasonal(document, active);
  notify();
}

/** Currently active seasonal theme ID (or `null` if disabled or not a holiday). */
export function activeSeasonalTheme(): SeasonalThemeId | null {
  return active;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Reactive enabled toggle for Settings → Appearance. */
export function useSeasonalEnabled(): boolean {
  return useSyncExternalStore(subscribe, isSeasonalEnabled, isSeasonalEnabled);
}

/** Reactive active seasonal theme ID (`null` when disabled or outside a holiday window). */
export function useSeasonalTheme(): SeasonalThemeId | null {
  return useSyncExternalStore(subscribe, activeSeasonalTheme, activeSeasonalTheme);
}
