import { useSeasonalTheme, type SeasonalThemeId } from '../seasonal';

/** Small festive SVG accent drawn over the 32×32 brand mark space without changing its layout box. */
function SeasonalOrnament({ theme }: { theme: SeasonalThemeId }) {
  return (
    <svg className="seasonal-ornament" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      {theme === 'christmas' && (
        <g transform="translate(1 -5) rotate(-18 11 10)">
          <path d="M5 13C7 5.5 14 2.5 19.5 6.5L18 13Z" fill="#dc2626" />
          <rect x="4" y="11.5" width="14.8" height="3.2" rx="1.6" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="0.6" />
          <circle cx="20.2" cy="6.8" r="2.1" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="0.6" />
        </g>
      )}
      {theme === 'new-year' && (
        <g fill="var(--seasonal-accent)">
          <path d="M9 1.2 10.1 4.1 13 5.2 10.1 6.3 9 9.2 7.9 6.3 5 5.2 7.9 4.1Z" />
          <path d="M27.5 0.5 28.2 2.3 30 3 28.2 3.7 27.5 5.5 26.8 3.7 25 3 26.8 2.3Z" opacity="0.85" />
        </g>
      )}
      {theme === 'lunar-new-year' && (
        <g transform="translate(19 -3)">
          <line x1="6" y1="0" x2="6" y2="2.5" stroke="#d99b26" strokeWidth="1.1" />
          <ellipse cx="6" cy="6.4" rx="4.2" ry="3.7" fill="#dc2626" />
          <path d="M4.2 3.2c-.8 1.9-.8 4.5 0 6.4M7.8 3.2c.8 1.9.8 4.5 0 6.4" fill="none" stroke="#fbbf24" strokeWidth="0.7" />
          <rect x="4.3" y="2.3" width="3.4" height="1.1" rx="0.4" fill="#d99b26" />
          <rect x="4.3" y="9.6" width="3.4" height="1.1" rx="0.4" fill="#d99b26" />
          <line x1="6" y1="10.7" x2="6" y2="13.5" stroke="#d99b26" strokeWidth="1" strokeLinecap="round" />
        </g>
      )}
      {theme === 'valentines' && (
        <path
          d="M14.5 7.8s-4.2-2.6-5.1-5.1C8.7.8 10-1 11.9-1c1.1 0 2 .6 2.6 1.5C15.1-.4 16-1 17.1-1 19-1 20.3.8 19.6 2.7c-.9 2.5-5.1 5.1-5.1 5.1Z"
          fill="#e11d48"
        />
      )}
      {theme === 'lantern' && (
        <g transform="translate(8 -5)">
          <path d="M3 3.2c0-1.2 1.8-2.2 4-2.2s4 1 4 2.2l1.1 6.4c0 1.4-2.3 2.4-5.1 2.4S1.9 11 1.9 9.6L3 3.2Z" fill="#f59e0b" />
          <circle cx="7" cy="11.2" r="1.5" fill="#fef3c7" />
        </g>
      )}
      {theme === 'dragon-boat' && (
        <g fill="#15803d">
          <path d="M4.5 8.5C5 3.5 9.2.6 14 .4c-.5 4.4-4 7.7-9.5 8.1Z" />
          <path d="M2.2 10.5C.8 6.5 2.5 2.6 6.2.8c1.1 3.7-.3 7.4-4 9.7Z" fill="#0d9488" opacity="0.88" />
        </g>
      )}
      {theme === 'mid-autumn' && <path d="M11.8 0.2A5.2 5.2 0 1 0 16.6 7.4a4.2 4.2 0 0 1-4.8-7.2Z" fill="#eab308" />}
      {theme === 'halloween' && (
        <g transform="translate(0 -5) rotate(-14 11 10)">
          <path d="M5.5 13 11.2 1.8 17 13Z" fill="#6b21a8" />
          <ellipse cx="11.2" cy="13" rx="8.6" ry="2.1" fill="#581c87" />
          <path d="M6.8 10.6h8.9l.6 1.5H6.2Z" fill="#d97706" />
        </g>
      )}
      {theme === 'thanksgiving' && (
        <path
          transform="translate(17 -3) scale(0.55)"
          d="M12 2.5 14 7.5l4.2-1.5-1.8 4.4 3.6 1.8-4.5 2 .7 3.3-3.4-1.2v4.7h-1.6v-4.7l-3.4 1.2.7-3.3-4.5-2 3.6-1.8L5.8 6 10 7.5Z"
          fill="#c2410c"
        />
      )}
    </svg>
  );
}

/** The Harness Relay mark — the same drawing as the favicon in index.html. */
export function Logo({ size = 24, seasonal = false }: { size?: number; seasonal?: boolean }) {
  const theme = useSeasonalTheme();
  const svg = (
    <svg className="brand-logo" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <circle cx="9" cy="16" r="6" fill="var(--claude)" />
      <circle cx="23" cy="10" r="5" fill="var(--codex)" />
      <circle cx="23" cy="23" r="5" fill="var(--grok)" />
    </svg>
  );
  if (!seasonal || !theme) return svg;
  return (
    <span className="brand-logo-wrap" style={{ width: size, height: size }} aria-hidden="true">
      {svg}
      <SeasonalOrnament theme={theme} />
    </span>
  );
}

/**
 * The Logo's drawing in motion: made of three elements rather than an SVG, so that its animation runs
 * on the compositor (styles.css, `.logo-motion`). As it appears, the dots spiral in and meet while the
 * mark turns once; with `turning` it then turns again and again, half a second still after each turn.
 * Its size is the class's (`--u`, pixels a unit of the Logo's 32): the home page's (`home-logo`) and a
 * team design's card while the lead agent designs it (`plan-logo`).
 */
export function AnimatedLogo({
  className,
  turning = false,
  seasonal = false,
}: {
  className: string;
  turning?: boolean;
  seasonal?: boolean;
}) {
  const theme = useSeasonalTheme();
  const ornamented = seasonal && Boolean(theme);
  return (
    <div className={`logo-motion ${className}${turning ? ' turning' : ''}${ornamented ? ' has-seasonal-ornament' : ''}`} aria-hidden="true">
      <div className="logo-motion-orbit">
        <span className="logo-dot logo-dot-claude" />
        <span className="logo-dot logo-dot-codex" />
        <span className="logo-dot logo-dot-grok" />
      </div>
      {ornamented && theme && <SeasonalOrnament theme={theme} />}
    </div>
  );
}

/**
 * The app's loader: the Logo's drawing turning as the team design card's mark does (1.4 s turning in
 * each 1.9 s), wherever something is in progress (a step running, the lead agent revising the team,
 * an install, a sign-in, a voice download, a reply about to begin). It turns from the first moment,
 * without the dots spiralling in, since it comes and goes as steps start and end (styles.css,
 * `.logo-spinner`), and stands still with reduced motion. Inline, `size` pixels square.
 */
export function LogoSpinner({ size = 14 }: { size?: number }) {
  return (
    <span className="logo-motion logo-spinner" style={{ ['--u' as string]: `${size / 32}px` }} aria-hidden="true">
      <span className="logo-motion-orbit">
        <span className="logo-dot logo-dot-claude" />
        <span className="logo-dot logo-dot-codex" />
        <span className="logo-dot logo-dot-grok" />
      </span>
    </span>
  );
}
