import { useEffect, useState } from 'react';
import { useSeasonalTheme, type SeasonalThemeId } from '../seasonal';

interface ParticleSpec {
  id: number;
  /** Horizontal start position across the viewport (percentage). */
  x: number;
  /** Size in px. */
  size: number;
  /** Animation duration in seconds. */
  dur: number;
  /** Negative delay in seconds so particles are already distributed on first paint. */
  delay: number;
  /** Horizontal drift in px during the cycle. */
  drift: number;
  /** Rotation angle in degrees. */
  spin: number;
  /** Alternate visual variant (0 or 1) for natural variety. */
  alt: 0 | 1;
}

/**
 * Deterministic, well-spaced particle specs (18 across the width) so the backdrop never bunches up
 * and needs no per-frame JavaScript animation loop.
 */
const PARTICLES: readonly ParticleSpec[] = [
  { id: 0, x: 4, size: 12, dur: 16.5, delay: -3.2, drift: 18, spin: 160, alt: 0 },
  { id: 1, x: 10, size: 8, dur: 13.0, delay: -10.4, drift: -14, spin: -120, alt: 1 },
  { id: 2, x: 16, size: 14, dur: 19.2, delay: -6.8, drift: 22, spin: 210, alt: 0 },
  { id: 3, x: 22, size: 9, dur: 14.4, delay: -12.1, drift: -16, spin: 140, alt: 1 },
  { id: 4, x: 28, size: 11, dur: 17.6, delay: -1.5, drift: 14, spin: -180, alt: 0 },
  { id: 5, x: 34, size: 13, dur: 20.5, delay: -15.3, drift: -20, spin: 150, alt: 1 },
  { id: 6, x: 40, size: 8, dur: 12.8, delay: -7.9, drift: 12, spin: -90, alt: 0 },
  { id: 7, x: 46, size: 15, dur: 21.4, delay: -18.0, drift: -18, spin: 220, alt: 1 },
  { id: 8, x: 52, size: 10, dur: 15.2, delay: -4.6, drift: 16, spin: -140, alt: 0 },
  { id: 9, x: 58, size: 12, dur: 18.0, delay: -11.7, drift: -15, spin: 175, alt: 1 },
  { id: 10, x: 64, size: 9, dur: 13.8, delay: -2.4, drift: 20, spin: -160, alt: 0 },
  { id: 11, x: 70, size: 14, dur: 19.8, delay: -14.2, drift: -22, spin: 190, alt: 1 },
  { id: 12, x: 76, size: 10, dur: 15.8, delay: -8.5, drift: 14, spin: -110, alt: 0 },
  { id: 13, x: 82, size: 13, dur: 18.6, delay: -16.1, drift: -16, spin: 200, alt: 1 },
  { id: 14, x: 88, size: 8, dur: 13.4, delay: -5.3, drift: 18, spin: -130, alt: 0 },
  { id: 15, x: 94, size: 12, dur: 17.2, delay: -9.8, drift: -14, spin: 165, alt: 1 },
  { id: 16, x: 31, size: 7, dur: 11.9, delay: -6.1, drift: 10, spin: 100, alt: 1 },
  { id: 17, x: 73, size: 7, dur: 12.4, delay: -0.9, drift: -12, spin: -105, alt: 0 },
];

function ParticleGlyph({ theme, alt }: { theme: SeasonalThemeId; alt: 0 | 1 }) {
  switch (theme) {
    case 'christmas':
      return alt === 0 ? (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M12 2v20M2 12h20M4.9 4.9l14.2 14.2M19.1 4.9 4.9 19.1"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
          <circle cx="12" cy="12" r="2.2" fill="currentColor" />
        </svg>
      ) : (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="4.5" fill="currentColor" />
        </svg>
      );
    case 'new-year':
      return alt === 0 ? (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 2 14.3 9.7 22 12l-7.7 2.3L12 22l-2.3-7.7L2 12l7.7-2.3Z" fill="currentColor" />
        </svg>
      ) : (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <rect x="4.5" y="4.5" width="7" height="7" rx="1.2" transform="rotate(45 8 8)" fill="currentColor" />
        </svg>
      );
    case 'lunar-new-year':
      return alt === 0 ? (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M12 3c3.5 0 6.5 2.7 6.5 6.8S15.5 16.5 12 16.5 5.5 13.9 5.5 9.8 8.5 3 12 3Zm-2.5 15h5M12 16.5V21"
            fill="currentColor"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      ) : (
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M10 2.5C13 5.5 15 8.5 10 17.5 5 8.5 7 5.5 10 2.5Z" fill="currentColor" />
        </svg>
      );
    case 'valentines':
      return alt === 0 ? (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M12 20.5s-7.5-4.7-9.2-9.2C1.6 7.8 4 4.5 7.4 4.5c2 0 3.6 1.1 4.6 2.7 1-1.6 2.6-2.7 4.6-2.7 3.4 0 5.8 3.3 4.6 6.8-1.7 4.5-9.2 9.2-9.2 9.2Z"
            fill="currentColor"
          />
        </svg>
      ) : (
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M10 2c4 3.5 5.5 8 1.5 14C7.5 13 6 7 10 2Z" fill="currentColor" />
        </svg>
      );
    case 'lantern':
      return (
        <svg viewBox="0 0 24 28" aria-hidden="true">
          <path d="M7 5c0-1.6 2.2-3 5-3s5 1.4 5 3l1.5 10.5c0 2.2-2.9 4-6.5 4s-6.5-1.8-6.5-4L7 5Z" fill="currentColor" />
          <circle cx="12" cy="18.5" r="2.2" fill="var(--seasonal-accent)" opacity="0.85" />
        </svg>
      );
    case 'dragon-boat':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 19C6 10 12 4.5 20 4c-.8 7.5-6 13.5-16 15Z" fill="currentColor" />
        </svg>
      );
    case 'mid-autumn':
      return alt === 0 ? (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="7.2" r="3.4" fill="currentColor" />
          <circle cx="16.8" cy="12" r="3.4" fill="currentColor" />
          <circle cx="12" cy="16.8" r="3.4" fill="currentColor" />
          <circle cx="7.2" cy="12" r="3.4" fill="currentColor" />
        </svg>
      ) : (
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="3.6" fill="currentColor" />
        </svg>
      );
    case 'halloween':
      return alt === 0 ? (
        <svg viewBox="0 0 28 16" aria-hidden="true">
          <path
            d="M14 9c-1.8-3.8-5.5-5.6-12-5 2.5 2.1 2.8 4.2 1.8 6.8 2.6-.7 4.4-.2 5.7 1.3.9-1.1 2.4-1.3 4.5-.1 2.1-1.2 3.6-1 4.5.1 1.3-1.5 3.1-2 5.7-1.3-1-2.6-.7-4.7 1.8-6.8-6.5-.6-10.2 1.2-12 5Z"
            fill="currentColor"
          />
        </svg>
      ) : (
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M10 2 11.8 8.2 18 10l-6.2 1.8L10 18l-1.8-6.2L2 10l6.2-1.8Z" fill="currentColor" />
        </svg>
      );
    case 'thanksgiving':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M12 2.5 14 7.5l4.2-1.5-1.8 4.4 3.6 1.8-4.5 2 .7 3.3-3.4-1.2v4.7h-1.6v-4.7l-3.4 1.2.7-3.3-4.5-2 3.6-1.8L5.8 6 10 7.5Z"
            fill="currentColor"
          />
        </svg>
      );
  }
}

/**
 * Ambient seasonal backdrop rendered behind the workspace or sign-in card.
 * Purely decorative (`aria-hidden`, `pointer-events: none`), compositor-driven, and paused/hidden
 * under `prefers-reduced-motion: reduce`.
 */
export function SeasonalBackdrop({ intensity = 'subtle' }: { intensity?: 'hero' | 'subtle' }) {
  const theme = useSeasonalTheme();
  const [paused, setPaused] = useState(() => (typeof document !== 'undefined' ? document.hidden || !document.hasFocus() : false));
  useEffect(() => {
    if (!theme) return;
    const sync = () => setPaused(document.hidden || !document.hasFocus());
    sync();
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('blur', sync);
    window.addEventListener('focus', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('blur', sync);
      window.removeEventListener('focus', sync);
    };
  }, [theme]);
  if (!theme) return null;
  const rising = theme === 'lantern';
  const twinkling = theme === 'new-year';

  return (
    <div
      className={`seasonal-backdrop seasonal-${intensity}${paused ? ' is-paused' : ''}`}
      data-seasonal-backdrop={theme}
      aria-hidden="true"
    >
      <div className="seasonal-glow" />
      {theme === 'mid-autumn' && <div className="seasonal-moon" />}
      <div className="seasonal-particles">
        {PARTICLES.map((p) => (
          <span
            key={p.id}
            className={`seasonal-particle ${p.alt ? 'seasonal-p-alt' : 'seasonal-p-main'}${rising ? ' is-rising' : ''}${twinkling ? ' is-twinkling' : ''}`}
            style={
              {
                left: `${p.x}%`,
                width: `${p.size}px`,
                height: `${p.size}px`,
                ['--dur' as string]: `${p.dur}s`,
                ['--delay' as string]: `${p.delay}s`,
                ['--drift' as string]: `${p.drift}px`,
                ['--spin' as string]: `${p.spin}deg`,
              } as React.CSSProperties
            }
          >
            <ParticleGlyph theme={theme} alt={p.alt} />
          </span>
        ))}
      </div>
    </div>
  );
}
