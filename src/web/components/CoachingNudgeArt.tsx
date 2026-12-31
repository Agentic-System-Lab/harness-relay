import type { CoachingNudgeKind } from '../../shared/types';
import { BranchIcon, FollowUpIcon } from './icons';

/**
 * Compact looping SVG UI micro-animations for workflow coaching tips (`CoachingCard.tsx`,
 * `FocusDigest.tsx`). Shows the exact in-reply UI gesture without words so it stays clear in
 * every language, adapts to light/dark themes via CSS variables, and falls back to a calm still
 * diagram under `prefers-reduced-motion: reduce`.
 */
export function CoachingNudgeArt({ kind }: { kind: CoachingNudgeKind }) {
  if (kind !== 'try-branch') return null;

  return (
    <div className="coaching-nudge-art" data-nudge-art={kind} aria-hidden="true">
      <svg viewBox="0 0 248 92" fill="none" xmlns="http://www.w3.org/2000/svg">
        {/* Miniature reply card */}
        <rect className="nudge-art-card" x="6" y="8" width="164" height="76" rx="10" />
        {/* Member header */}
        <circle cx="20" cy="21" r="4.5" fill="var(--claude)" />
        <rect className="nudge-art-ink-strong" x="29" y="18.5" width="32" height="5" rx="2.5" />

        {/* Reply text lines */}
        <rect className="nudge-art-line" x="18" y="32" width="136" height="4.5" rx="2.25" />
        <rect className="nudge-art-line" x="18" y="42" width="122" height="4.5" rx="2.25" />
        <rect className="nudge-art-line" x="18" y="52" width="92" height="4.5" rx="2.25" />

        {/* Phase 1: Highlighted phrase on line 2 + floating private follow-up pill above it */}
        <rect className="nudge-art-select" x="44" y="39.5" width="64" height="9.5" rx="3" />
        <g className="nudge-art-float">
          <rect className="nudge-art-pill" x="44" y="15" width="64" height="20" rx="10" />
          <g transform="translate(52 19) scale(0.75)" className="nudge-art-glyph">
            <FollowUpIcon size={16} />
          </g>
          <rect className="nudge-art-ink-strong" x="68" y="23" width="31" height="4" rx="2" />
        </g>

        {/* Reply footer action bar (mirrors copy / speak / retry / follow-up / share / branch) */}
        <line className="nudge-art-divider" x1="16" y1="62" x2="160" y2="62" />
        <circle className="nudge-art-dot" cx="24" cy="73" r="2.2" />
        <circle className="nudge-art-dot" cx="38" cy="73" r="2.2" />
        <circle className="nudge-art-dot" cx="52" cy="73" r="2.2" />
        <circle className="nudge-art-dot" cx="66" cy="73" r="2.2" />
        <circle className="nudge-art-dot" cx="80" cy="73" r="2.2" />

        {/* Phase 2: Branch icon button glowing in the reply footer */}
        <rect className="nudge-art-branch-ring" x="139" y="64" width="22" height="18" rx="6" />
        <rect className="nudge-art-branch-btn" x="141" y="66" width="18" height="14" rx="4.5" />
        <g transform="translate(144.5 67.5) scale(0.68)" className="nudge-art-branch-glyph">
          <BranchIcon size={16} />
        </g>

        {/* Curved fork path + newly branched conversation card */}
        <path className="nudge-art-fork-line" d="M161 73 C176 73 175 46 188 46" />
        <g className="nudge-art-fork">
          <rect className="nudge-art-card nudge-art-fork-card" x="188" y="22" width="54" height="48" rx="9" />
          <circle cx="200" cy="34" r="3.5" fill="var(--codex)" />
          <rect className="nudge-art-ink-strong" x="207" y="32" width="24" height="4" rx="2" />
          <rect className="nudge-art-line" x="196" y="44" width="38" height="4" rx="2" />
          <rect className="nudge-art-line" x="196" y="53" width="28" height="4" rx="2" />
        </g>
      </svg>
    </div>
  );
}
