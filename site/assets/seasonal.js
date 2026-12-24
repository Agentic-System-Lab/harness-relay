// Harness Relay landing pages (site/index.html, site/zh-TW/index.html): seasonal themes driven by
// the visitor's local date and the page's language (`<html lang>`), mirroring src/web/seasonal.ts.
// Pure functions and DOM wiring are tested in test/site-seasonal.test.ts.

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
];

const SVG_NS = 'http://www.w3.org/2000/svg';

let chineseCalendarFmt;

function getChineseCalendarFmt() {
  if (chineseCalendarFmt !== undefined) return chineseCalendarFmt;
  try {
    chineseCalendarFmt = new Intl.DateTimeFormat('en-u-ca-chinese', { month: 'numeric', day: 'numeric' });
  } catch {
    chineseCalendarFmt = null;
  }
  return chineseCalendarFmt;
}

/** Chinese lunar month/day for `date` in local time; leap months set `leap: true`. */
export function lunarMonthDay(date) {
  const fmt = getChineseCalendarFmt();
  if (!fmt) return null;
  try {
    const noon = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12, 0, 0, 0);
    const parts = fmt.formatToParts(noon);
    const rawMonth = parts.find((p) => p.type === 'month')?.value?.trim();
    const rawDay = parts.find((p) => p.type === 'day')?.value?.trim();
    if (!rawMonth || !rawDay) return null;
    const dayMatch = /^(\d+)$/.exec(rawDay);
    if (!dayMatch) return null;
    const day = Number(dayMatch[1]);

    const monthMatch = /^M?0?(\d+)(\D.*)?$/i.exec(rawMonth);
    if (monthMatch) return { month: Number(monthMatch[1]), day, leap: Boolean(monthMatch[2]) };
    return null;
  } catch {
    return null;
  }
}

/** Whether `date` is Chinese New Year's Eve (the day immediately before Lunar 1/1). */
export function isLunarNewYearsEve(date) {
  const tomorrow = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 12, 0, 0, 0);
  const next = lunarMonthDay(tomorrow);
  return Boolean(next && !next.leap && next.month === 1 && next.day === 1);
}

/** Whether `date` is inside the US Thanksgiving weekend (4th Thursday of November through Sunday). */
export function isThanksgivingWindow(date) {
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

/** Maps `<html lang>` to `'zh-TW'` or `'en'`. */
export function pageLang(raw) {
  return /^zh/i.test(String(raw || '')) ? 'zh-TW' : 'en';
}

/** The holiday theme active for `lang` on `date` (local calendar date), or `null`. */
export function resolveSeasonalTheme(lang, date = new Date()) {
  const month = date.getMonth() + 1;
  const day = date.getDate();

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

  if (isThanksgivingWindow(date)) return 'thanksgiving';
  if (month === 10 && day >= 25 && day <= 31) return 'halloween';
  if (month === 2 && day >= 13 && day <= 14) return 'valentines';
  return null;
}

const PARTICLES = [
  { x: 4, size: 12, dur: 16.5, delay: -3.2, drift: 18, spin: 160, alt: 0 },
  { x: 11, size: 8, dur: 13.0, delay: -10.4, drift: -14, spin: -120, alt: 1 },
  { x: 18, size: 14, dur: 19.2, delay: -6.8, drift: 22, spin: 210, alt: 0 },
  { x: 25, size: 9, dur: 14.4, delay: -12.1, drift: -16, spin: 140, alt: 1 },
  { x: 32, size: 11, dur: 17.6, delay: -1.5, drift: 14, spin: -180, alt: 0 },
  { x: 40, size: 13, dur: 20.5, delay: -15.3, drift: -20, spin: 150, alt: 1 },
  { x: 48, size: 9, dur: 13.4, delay: -7.9, drift: 12, spin: -90, alt: 0 },
  { x: 56, size: 14, dur: 21.0, delay: -17.6, drift: -18, spin: 220, alt: 1 },
  { x: 64, size: 10, dur: 15.2, delay: -4.6, drift: 16, spin: -140, alt: 0 },
  { x: 72, size: 12, dur: 18.0, delay: -11.7, drift: -15, spin: 175, alt: 1 },
  { x: 80, size: 9, dur: 13.8, delay: -2.4, drift: 20, spin: -160, alt: 0 },
  { x: 88, size: 14, dur: 19.8, delay: -14.2, drift: -22, spin: 190, alt: 1 },
  { x: 94, size: 10, dur: 15.8, delay: -8.5, drift: 14, spin: -110, alt: 0 },
  { x: 22, size: 7, dur: 12.1, delay: -5.5, drift: 10, spin: 105, alt: 1 },
  { x: 77, size: 7, dur: 12.6, delay: -1.1, drift: -12, spin: -110, alt: 0 },
];

function svgEl(doc, tag, attrs) {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function particleSvg(doc, theme, alt) {
  if (theme === 'christmas') {
    if (alt === 0) {
      const svg = svgEl(doc, 'svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
      svg.appendChild(
        svgEl(doc, 'path', {
          d: 'M12 2v20M2 12h20M4.9 4.9l14.2 14.2M19.1 4.9 4.9 19.1',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.7',
          'stroke-linecap': 'round',
        }),
      );
      svg.appendChild(svgEl(doc, 'circle', { cx: 12, cy: 12, r: 2.2, fill: 'currentColor' }));
      return svg;
    }
    const svg = svgEl(doc, 'svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' });
    svg.appendChild(svgEl(doc, 'circle', { cx: 8, cy: 8, r: 4.5, fill: 'currentColor' }));
    return svg;
  }
  if (theme === 'new-year') {
    if (alt === 0) {
      const svg = svgEl(doc, 'svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
      svg.appendChild(svgEl(doc, 'path', { d: 'M12 2 14.3 9.7 22 12l-7.7 2.3L12 22l-2.3-7.7L2 12l7.7-2.3Z', fill: 'currentColor' }));
      return svg;
    }
    const svg = svgEl(doc, 'svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' });
    svg.appendChild(
      svgEl(doc, 'rect', { x: 4.5, y: 4.5, width: 7, height: 7, rx: 1.2, transform: 'rotate(45 8 8)', fill: 'currentColor' }),
    );
    return svg;
  }
  if (theme === 'lunar-new-year') {
    if (alt === 0) {
      const svg = svgEl(doc, 'svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
      svg.appendChild(
        svgEl(doc, 'path', {
          d: 'M12 3c3.5 0 6.5 2.7 6.5 6.8S15.5 16.5 12 16.5 5.5 13.9 5.5 9.8 8.5 3 12 3Zm-2.5 15h5M12 16.5V21',
          fill: 'currentColor',
          stroke: 'currentColor',
          'stroke-width': '1.4',
          'stroke-linecap': 'round',
        }),
      );
      return svg;
    }
    const svg = svgEl(doc, 'svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true' });
    svg.appendChild(svgEl(doc, 'path', { d: 'M10 2.5C13 5.5 15 8.5 10 17.5 5 8.5 7 5.5 10 2.5Z', fill: 'currentColor' }));
    return svg;
  }
  if (theme === 'valentines') {
    if (alt === 0) {
      const svg = svgEl(doc, 'svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
      svg.appendChild(
        svgEl(doc, 'path', {
          d: 'M12 20.5s-7.5-4.7-9.2-9.2C1.6 7.8 4 4.5 7.4 4.5c2 0 3.6 1.1 4.6 2.7 1-1.6 2.6-2.7 4.6-2.7 3.4 0 5.8 3.3 4.6 6.8-1.7 4.5-9.2 9.2-9.2 9.2Z',
          fill: 'currentColor',
        }),
      );
      return svg;
    }
    const svg = svgEl(doc, 'svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true' });
    svg.appendChild(svgEl(doc, 'path', { d: 'M10 2c4 3.5 5.5 8 1.5 14C7.5 13 6 7 10 2Z', fill: 'currentColor' }));
    return svg;
  }
  if (theme === 'lantern') {
    const svg = svgEl(doc, 'svg', { viewBox: '0 0 24 28', 'aria-hidden': 'true' });
    svg.appendChild(
      svgEl(doc, 'path', { d: 'M7 5c0-1.6 2.2-3 5-3s5 1.4 5 3l1.5 10.5c0 2.2-2.9 4-6.5 4s-6.5-1.8-6.5-4L7 5Z', fill: 'currentColor' }),
    );
    svg.appendChild(svgEl(doc, 'circle', { cx: 12, cy: 18.5, r: 2.2, fill: 'var(--seasonal-accent)', opacity: '0.85' }));
    return svg;
  }
  if (theme === 'dragon-boat') {
    const svg = svgEl(doc, 'svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    svg.appendChild(svgEl(doc, 'path', { d: 'M4 19C6 10 12 4.5 20 4c-.8 7.5-6 13.5-16 15Z', fill: 'currentColor' }));
    return svg;
  }
  if (theme === 'mid-autumn') {
    if (alt === 0) {
      const svg = svgEl(doc, 'svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
      for (const [cx, cy] of [
        [12, 7.2],
        [16.8, 12],
        [12, 16.8],
        [7.2, 12],
      ])
        svg.appendChild(svgEl(doc, 'circle', { cx, cy, r: 3.4, fill: 'currentColor' }));
      return svg;
    }
    const svg = svgEl(doc, 'svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true' });
    svg.appendChild(svgEl(doc, 'circle', { cx: 10, cy: 10, r: 3.6, fill: 'currentColor' }));
    return svg;
  }
  if (theme === 'halloween') {
    if (alt === 0) {
      const svg = svgEl(doc, 'svg', { viewBox: '0 0 28 16', 'aria-hidden': 'true' });
      svg.appendChild(
        svgEl(doc, 'path', {
          d: 'M14 9c-1.8-3.8-5.5-5.6-12-5 2.5 2.1 2.8 4.2 1.8 6.8 2.6-.7 4.4-.2 5.7 1.3.9-1.1 2.4-1.3 4.5-.1 2.1-1.2 3.6-1 4.5.1 1.3-1.5 3.1-2 5.7-1.3-1-2.6-.7-4.7 1.8-6.8-6.5-.6-10.2 1.2-12 5Z',
          fill: 'currentColor',
        }),
      );
      return svg;
    }
    const svg = svgEl(doc, 'svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true' });
    svg.appendChild(svgEl(doc, 'path', { d: 'M10 2 11.8 8.2 18 10l-6.2 1.8L10 18l-1.8-6.2L2 10l6.2-1.8Z', fill: 'currentColor' }));
    return svg;
  }
  // thanksgiving
  const svg = svgEl(doc, 'svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  svg.appendChild(
    svgEl(doc, 'path', {
      d: 'M12 2.5 14 7.5l4.2-1.5-1.8 4.4 3.6 1.8-4.5 2 .7 3.3-3.4-1.2v4.7h-1.6v-4.7l-3.4 1.2.7-3.3-4.5-2 3.6-1.8L5.8 6 10 7.5Z',
      fill: 'currentColor',
    }),
  );
  return svg;
}

function brandOrnamentSvg(doc, theme) {
  const svg = svgEl(doc, 'svg', {
    class: 'seasonal-brand-ornament',
    viewBox: '0 0 32 32',
    'aria-hidden': 'true',
    focusable: 'false',
  });
  if (theme === 'christmas') {
    const g = svgEl(doc, 'g', { transform: 'translate(1 -5) rotate(-18 11 10)' });
    g.appendChild(svgEl(doc, 'path', { d: 'M5 13C7 5.5 14 2.5 19.5 6.5L18 13Z', fill: '#dc2626' }));
    g.appendChild(
      svgEl(doc, 'rect', { x: 4, y: 11.5, width: 14.8, height: 3.2, rx: 1.6, fill: '#f8fafc', stroke: '#cbd5e1', 'stroke-width': '0.6' }),
    );
    g.appendChild(svgEl(doc, 'circle', { cx: 20.2, cy: 6.8, r: 2.1, fill: '#f8fafc', stroke: '#cbd5e1', 'stroke-width': '0.6' }));
    svg.appendChild(g);
  } else if (theme === 'new-year') {
    const g = svgEl(doc, 'g', { fill: 'var(--seasonal-accent)' });
    g.appendChild(svgEl(doc, 'path', { d: 'M9 1.2 10.1 4.1 13 5.2 10.1 6.3 9 9.2 7.9 6.3 5 5.2 7.9 4.1Z' }));
    g.appendChild(svgEl(doc, 'path', { d: 'M27.5 0.5 28.2 2.3 30 3 28.2 3.7 27.5 5.5 26.8 3.7 25 3 26.8 2.3Z', opacity: '0.85' }));
    svg.appendChild(g);
  } else if (theme === 'lunar-new-year') {
    const g = svgEl(doc, 'g', { transform: 'translate(19 -3)' });
    g.appendChild(svgEl(doc, 'line', { x1: 6, y1: 0, x2: 6, y2: 2.5, stroke: '#d99b26', 'stroke-width': '1.1' }));
    g.appendChild(svgEl(doc, 'ellipse', { cx: 6, cy: 6.4, rx: 4.2, ry: 3.7, fill: '#dc2626' }));
    g.appendChild(
      svgEl(doc, 'path', {
        d: 'M4.2 3.2c-.8 1.9-.8 4.5 0 6.4M7.8 3.2c.8 1.9.8 4.5 0 6.4',
        fill: 'none',
        stroke: '#fbbf24',
        'stroke-width': '0.7',
      }),
    );
    g.appendChild(svgEl(doc, 'rect', { x: 4.3, y: 2.3, width: 3.4, height: 1.1, rx: 0.4, fill: '#d99b26' }));
    g.appendChild(svgEl(doc, 'rect', { x: 4.3, y: 9.6, width: 3.4, height: 1.1, rx: 0.4, fill: '#d99b26' }));
    g.appendChild(
      svgEl(doc, 'line', { x1: 6, y1: 10.7, x2: 6, y2: 13.5, stroke: '#d99b26', 'stroke-width': '1', 'stroke-linecap': 'round' }),
    );
    svg.appendChild(g);
  } else if (theme === 'valentines') {
    svg.appendChild(
      svgEl(doc, 'path', {
        d: 'M14.5 7.8s-4.2-2.6-5.1-5.1C8.7.8 10-1 11.9-1c1.1 0 2 .6 2.6 1.5C15.1-.4 16-1 17.1-1 19-1 20.3.8 19.6 2.7c-.9 2.5-5.1 5.1-5.1 5.1Z',
        fill: '#e11d48',
      }),
    );
  } else if (theme === 'lantern') {
    const g = svgEl(doc, 'g', { transform: 'translate(8 -5)' });
    g.appendChild(
      svgEl(doc, 'path', {
        d: 'M3 3.2c0-1.2 1.8-2.2 4-2.2s4 1 4 2.2l1.1 6.4c0 1.4-2.3 2.4-5.1 2.4S1.9 11 1.9 9.6L3 3.2Z',
        fill: '#f59e0b',
      }),
    );
    g.appendChild(svgEl(doc, 'circle', { cx: 7, cy: 11.2, r: 1.5, fill: '#fef3c7' }));
    svg.appendChild(g);
  } else if (theme === 'dragon-boat') {
    const g = svgEl(doc, 'g', { fill: '#15803d' });
    g.appendChild(svgEl(doc, 'path', { d: 'M4.5 8.5C5 3.5 9.2.6 14 .4c-.5 4.4-4 7.7-9.5 8.1Z' }));
    g.appendChild(svgEl(doc, 'path', { d: 'M2.2 10.5C.8 6.5 2.5 2.6 6.2.8c1.1 3.7-.3 7.4-4 9.7Z', fill: '#0d9488', opacity: '0.88' }));
    svg.appendChild(g);
  } else if (theme === 'mid-autumn') {
    svg.appendChild(svgEl(doc, 'path', { d: 'M11.8 0.2A5.2 5.2 0 1 0 16.6 7.4a4.2 4.2 0 0 1-4.8-7.2Z', fill: '#eab308' }));
  } else if (theme === 'halloween') {
    const g = svgEl(doc, 'g', { transform: 'translate(0 -5) rotate(-14 11 10)' });
    g.appendChild(svgEl(doc, 'path', { d: 'M5.5 13 11.2 1.8 17 13Z', fill: '#6b21a8' }));
    g.appendChild(svgEl(doc, 'ellipse', { cx: 11.2, cy: 13, rx: 8.6, ry: 2.1, fill: '#581c87' }));
    g.appendChild(svgEl(doc, 'path', { d: 'M6.8 10.6h8.9l.6 1.5H6.2Z', fill: '#d97706' }));
    svg.appendChild(g);
  } else if (theme === 'thanksgiving') {
    svg.appendChild(
      svgEl(doc, 'path', {
        transform: 'translate(17 -3) scale(0.55)',
        d: 'M12 2.5 14 7.5l4.2-1.5-1.8 4.4 3.6 1.8-4.5 2 .7 3.3-3.4-1.2v4.7h-1.6v-4.7l-3.4 1.2.7-3.3-4.5-2 3.6-1.8L5.8 6 10 7.5Z',
        fill: '#c2410c',
      }),
    );
  }
  return svg;
}

/** Applies the seasonal attribute, hero ambient layer, and header brand ornament to a landing page. */
export function applySeasonalPage(doc, theme) {
  const root = doc.documentElement;
  const hero = doc.querySelector?.('section.hero');
  const headerBrand = doc.querySelector?.('.site-header .brand');
  const existingLayer = hero?.querySelector?.('.seasonal-hero-layer');
  const existingOrnament = headerBrand?.querySelector?.('.seasonal-brand-ornament');

  if (!theme) {
    root.removeAttribute('data-seasonal');
    existingLayer?.remove?.();
    existingOrnament?.remove?.();
    return;
  }
  root.setAttribute('data-seasonal', theme);

  if (hero) {
    if (existingLayer && existingLayer.getAttribute?.('data-seasonal-backdrop') !== theme) existingLayer.remove?.();
    if (!hero.querySelector?.('.seasonal-hero-layer')) {
      const layer = doc.createElement('div');
      layer.className = 'seasonal-hero-layer';
      layer.setAttribute('aria-hidden', 'true');
      layer.setAttribute('data-seasonal-backdrop', theme);

      const glow = doc.createElement('div');
      glow.className = 'seasonal-hero-glow';
      layer.appendChild(glow);

      if (theme === 'mid-autumn') {
        const moon = doc.createElement('div');
        moon.className = 'seasonal-hero-moon';
        layer.appendChild(moon);
      }

      const particles = doc.createElement('div');
      particles.className = 'seasonal-hero-particles';
      const rising = theme === 'lantern';
      const twinkling = theme === 'new-year';
      for (const p of PARTICLES) {
        const el = doc.createElement('span');
        el.className = `seasonal-hero-particle ${p.alt ? 'is-alt' : 'is-main'}${rising ? ' is-rising' : ''}${twinkling ? ' is-twinkling' : ''}`;
        el.style.left = `${p.x}%`;
        el.style.width = `${p.size}px`;
        el.style.height = `${p.size}px`;
        el.style.setProperty('--dur', `${p.dur}s`);
        el.style.setProperty('--delay', `${p.delay}s`);
        el.style.setProperty('--drift', `${p.drift}px`);
        el.style.setProperty('--spin', `${p.spin}deg`);
        el.appendChild(particleSvg(doc, theme, p.alt));
        particles.appendChild(el);
      }
      layer.appendChild(particles);
      hero.insertBefore(layer, hero.firstChild);
    }
  }

  if (headerBrand) {
    if (existingOrnament && existingOrnament.getAttribute?.('data-seasonal-ornament') !== theme) existingOrnament.remove?.();
    if (!headerBrand.querySelector?.('.seasonal-brand-ornament')) {
      const ornament = brandOrnamentSvg(doc, theme);
      ornament.setAttribute('data-seasonal-ornament', theme);
      headerBrand.appendChild(ornament);
    }
  }
}

/** Wires seasonal themes on the landing page for `now` (defaults to the visitor's local date). */
export function wire({ doc = document, now = new Date() } = {}) {
  const lang = pageLang(doc.documentElement.getAttribute?.('lang') || doc.documentElement.lang);
  const theme = resolveSeasonalTheme(lang, now);
  applySeasonalPage(doc, theme);
  return theme;
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => wire(), { once: true });
  else wire();
}
