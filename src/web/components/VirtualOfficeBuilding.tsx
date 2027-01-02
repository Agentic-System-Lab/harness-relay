import { useMemo, useState } from 'react';
import type { VirtualOfficeRoomState } from '../../shared/types';
import type { OfficeBuildingPlan, OfficeFloor } from '../../shared/virtualOffice';
import { useT } from '../i18n';
import { ChevronIcon, OfficeIcon } from './icons';
import '../virtualOffice.css';

interface VirtualOfficeBuildingOverviewProps {
  plan: OfficeBuildingPlan;
  onSelectFloor: (floor: number) => void;
  variant?: 'full' | 'embedded';
}

function stateDotFill(state: VirtualOfficeRoomState): string {
  switch (state) {
    case 'needs-user':
      return 'var(--vo-warn-pill-bg)';
    case 'working':
      return '#4f83f1';
    case 'error':
      return 'var(--danger)';
    case 'done':
      return '#34a853';
    default:
      return 'var(--vo-wood-dark)';
  }
}

/**
 * Interactive 2.5D isometric stacked-building cutaway SVG showing all floors (`1F` at bottom to `NF` at top).
 * Each floor slab displays the central Break Lounge and miniature status dots around it; clicking any slab
 * immediately enters that floor without rendering all 300+ rooms at once.
 */
function IsometricTowerStack({
  floors,
  hoveredFloor,
  onHoverFloor,
  onSelectFloor,
}: {
  floors: readonly OfficeFloor[];
  hoveredFloor: number | null;
  onHoverFloor: (floor: number | null) => void;
  onSelectFloor: (floor: number) => void;
}) {
  const t = useT();
  const o = t.office;

  // Stack bottom-to-top: 1F sits at the bottom, NF at the top. Keep vertical spacing >= slabHalfH + slabThick
  // so every floor's center (and its central Break Lounge) stays clearly visible and unoccluded for direct clicks.
  const count = floors.length;
  const slabHalfW = 120;
  const slabHalfH = 36;
  const slabThick = 11;
  const slabStep = count > 10 ? 52 : count > 6 ? 56 : 62;
  const topPad = 42;
  const bottomPad = 36;
  const svgW = 360;
  const svgH = topPad + (count - 1) * slabStep + slabHalfH * 2 + slabThick + bottomPad;
  const cx = 186;

  // Precompute deterministic mini dot offsets arranged around the central Break Lounge diamond on each slab.
  const dotOffsets = useMemo(() => {
    const pts: { dx: number; dy: number }[] = [];
    // Two concentric rings of isometric points avoiding the center lounge square.
    const coords: readonly [number, number][] = [
      [-0.72, -0.18],
      [-0.56, -0.44],
      [-0.36, -0.66],
      [-0.12, -0.78],
      [0.14, -0.74],
      [0.38, -0.6],
      [0.6, -0.42],
      [0.74, -0.16],
      [0.64, 0.16],
      [0.44, 0.42],
      [0.2, 0.64],
      [-0.08, 0.72],
      [-0.34, 0.58],
      [-0.58, 0.36],
      [-0.74, 0.1],
      [-0.44, -0.14],
      [-0.24, -0.38],
      [0.06, -0.44],
      [0.32, -0.28],
      [0.44, -0.02],
      [0.3, 0.24],
      [0.04, 0.4],
      [-0.26, 0.32],
      [-0.44, 0.12],
    ];
    for (const [u, v] of coords) {
      pts.push({ dx: u * (slabHalfW - 22), dy: v * (slabHalfH - 12) });
    }
    return pts;
  }, [slabHalfW, slabHalfH]);

  return (
    <svg
      className="vo-tower-svg"
      viewBox={`0 0 ${svgW} ${svgH}`}
      role="img"
      aria-label={o.buildingTitle}
      preserveAspectRatio="xMidYMid meet"
    >
      {floors.map((fl, idx) => {
        // idx = 0 is 1F (bottom), idx = count - 1 is NF (top)
        const baseCy = topPad + (count - 1 - idx) * slabStep + slabHalfH;
        const isHovered = hoveredFloor === fl.floor;
        const hasNeeds = fl.sliced.summary.needsUserRooms > 0;
        const hasWorking = fl.sliced.summary.workingRooms > 0;
        const liftY = isHovered ? -5 : 0;

        // Diamond corners of the isometric slab top
        const topPt = `${cx},${baseCy - slabHalfH}`;
        const rightPt = `${cx + slabHalfW},${baseCy}`;
        const botPt = `${cx},${baseCy + slabHalfH}`;
        const leftPt = `${cx - slabHalfW},${baseCy}`;
        const leftBot = `${cx - slabHalfW},${baseCy + slabThick}`;
        const botBot = `${cx},${baseCy + slabHalfH + slabThick}`;
        const rightBot = `${cx + slabHalfW},${baseCy + slabThick}`;

        // Sample up to 24 representative room dots (prioritizing needs-user & working since roomStates is urgency-sorted)
        const sampleDots = fl.roomStates.slice(0, dotOffsets.length);
        const showLounge = fl.sliced.showLounge;

        return (
          <g
            key={fl.floor}
            className={`vo-tower-slab${isHovered ? ' is-hovered' : ''}${hasNeeds ? ' is-needs-user' : hasWorking ? ' is-working' : ''}`}
            role="button"
            tabIndex={0}
            aria-label={`${o.enterFloor(fl.floor)} (${o.zoneCount(fl.sliced.summary.totalRooms)})`}
            onMouseEnter={() => onHoverFloor(fl.floor)}
            onMouseLeave={() => onHoverFloor(null)}
            onFocus={() => onHoverFloor(fl.floor)}
            onBlur={() => onHoverFloor(null)}
            onClick={() => onSelectFloor(fl.floor)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelectFloor(fl.floor);
              }
            }}
          >
            {/* Stationary transparent hit polygon prevents hover-lift oscillation along the bottom rim */}
            <polygon points={`${topPt} ${rightPt} ${rightBot} ${botBot} ${leftBot} ${leftPt}`} fill="transparent" />
            <g className="vo-tower-slab-visual" transform={`translate(0, ${liftY})`}>
              {/* Soft drop shadow beneath slab */}
              <polygon
                points={`${cx},${baseCy - slabHalfH + 16} ${cx + slabHalfW},${baseCy + 16} ${cx},${baseCy + slabHalfH + 16} ${cx - slabHalfW},${baseCy + 16}`}
                fill="var(--vo-floor-shadow)"
              />
              {/* Front-left & front-right beveled slab edges */}
              <polygon
                points={`${leftPt} ${botPt} ${botBot} ${leftBot}`}
                fill="var(--vo-slab-left)"
                stroke="var(--vo-ink)"
                strokeWidth="1.35"
                strokeLinejoin="round"
              />
              <polygon
                points={`${rightPt} ${botPt} ${botBot} ${rightBot}`}
                fill="var(--vo-slab-right)"
                stroke="var(--vo-ink)"
                strokeWidth="1.35"
                strokeLinejoin="round"
              />
              {/* Honey-oak slab top */}
              <polygon
                className="vo-tower-slab-top"
                points={`${topPt} ${rightPt} ${botPt} ${leftPt}`}
                fill="var(--vo-floor-base)"
                stroke={isHovered ? 'var(--info)' : hasNeeds ? 'var(--vo-warn-pill-bg)' : 'var(--vo-ink)'}
                strokeWidth={isHovered || hasNeeds ? 2 : 1.35}
                strokeLinejoin="round"
              />

              {/* Subtle cutaway back-wall rim for architectural depth */}
              <polyline
                points={`${leftPt} ${topPt} ${rightPt}`}
                fill="none"
                stroke="var(--vo-wall-top)"
                strokeWidth="3.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity="0.72"
              />

              {/* Central Break Lounge tile in the middle of every floor */}
              {showLounge && (
                <g pointerEvents="none">
                  <polygon
                    points={`${cx},${baseCy - 12} ${cx + 22},${baseCy} ${cx},${baseCy + 12} ${cx - 22},${baseCy}`}
                    fill="var(--vo-rug)"
                    stroke="var(--vo-sofa)"
                    strokeWidth="1.3"
                  />
                  <circle cx={cx} cy={baseCy} r="3.4" fill="var(--vo-sofa)" />
                </g>
              )}

              {/* Mini room status dots distributed around the slab */}
              <g pointerEvents="none">
                {sampleDots.map((st, di) => {
                  const off = dotOffsets[di]!;
                  const r = st === 'needs-user' || st === 'working' ? 3.5 : 2.5;
                  return (
                    <circle
                      key={di}
                      cx={cx + off.dx}
                      cy={baseCy + off.dy}
                      r={r}
                      fill={stateDotFill(st)}
                      opacity={st === 'idle' ? 0.55 : 0.95}
                    />
                  );
                })}
              </g>

              {/* Left floor tag pill (1F, 2F, ...) */}
              <g transform={`translate(${cx - slabHalfW - 28}, ${baseCy + 3})`}>
                <rect
                  x="-22"
                  y="-11"
                  width="44"
                  height="22"
                  rx="11"
                  fill={isHovered ? 'var(--text)' : 'var(--vo-plate-bg)'}
                  stroke={hasNeeds ? 'var(--vo-warn-pill-bg)' : isHovered ? 'var(--text)' : 'var(--vo-plate-border)'}
                  strokeWidth={hasNeeds || isHovered ? 1.5 : 1.1}
                />
                <text
                  x="0"
                  y="4"
                  textAnchor="middle"
                  fontSize="11"
                  fontWeight="700"
                  fill={isHovered ? 'var(--bg)' : 'var(--vo-arch-title)'}
                  fontFamily="var(--mono)"
                >
                  {o.floorLabel(fl.floor)}
                </text>
              </g>

              {/* Right status callout badge when floor has urgent or active rooms */}
              {(hasNeeds || hasWorking) && (
                <g transform={`translate(${cx + slabHalfW + 18}, ${baseCy + 3})`} pointerEvents="none">
                  <circle cx="0" cy="0" r="10" fill={hasNeeds ? 'var(--vo-warn-pill-bg)' : '#4f83f1'} />
                  <text x="0" y="3.5" textAnchor="middle" fontSize="9.5" fontWeight="700" fill="#ffffff" fontFamily="var(--mono)">
                    {hasNeeds ? fl.sliced.summary.needsUserRooms : fl.sliced.summary.workingRooms}
                  </text>
                </g>
              )}
            </g>
          </g>
        );
      })}
    </svg>
  );
}

/**
 * Multi-Floor Building Overview shown when a Virtual Office scope contains more than 50 rooms.
 * Lets users preview all floors cleanly on both Desktop (2.5D stacked cutaway + cards) and Mobile
 * (compact floor quick-jump rail + touch-friendly cards) without loading hundreds of rooms at once.
 */
export function VirtualOfficeBuildingOverview({ plan, onSelectFloor, variant = 'full' }: VirtualOfficeBuildingOverviewProps) {
  const t = useT();
  const o = t.office;
  const [hoveredFloor, setHoveredFloor] = useState<number | null>(null);

  return (
    <div className={`vo-building-overview${variant === 'embedded' ? ' is-embedded' : ''}`} aria-label={o.buildingTitle}>
      <div className="vo-building-inner">
        {/* Desktop architectural cutaway tower */}
        <div className="vo-tower-panel">
          <div className="vo-tower-panel-head">
            <span className="vo-tower-panel-title">
              <OfficeIcon size={15} />
              <span>{o.buildingTitle}</span>
            </span>
            <span className="muted small">
              {o.floorLabel(1)} – {o.floorLabel(plan.floors.length)}
            </span>
          </div>
          <div className="vo-tower-scroll">
            <IsometricTowerStack
              floors={plan.floors}
              hoveredFloor={hoveredFloor}
              onHoverFloor={setHoveredFloor}
              onSelectFloor={onSelectFloor}
            />
          </div>
          {plan.floors[0]?.sliced.showLounge && (
            <p className="vo-tower-legend muted small">
              <span className="vo-tower-lounge-swatch" aria-hidden="true" />
              <span>{o.floorLoungeIncluded}</span>
            </p>
          )}
        </div>

        {/* Floor directory cards (primary touch-friendly list on mobile & right column on desktop) */}
        <div className="vo-floor-directory">
          {/* Mobile quick-jump floor strip so users with many floors can jump straight to any floor */}
          <div className="vo-floor-quick-rail" role="navigation" aria-label={o.buildingTitle}>
            {plan.floors.map((fl) => {
              const hasNeeds = fl.sliced.summary.needsUserRooms > 0;
              const hasWorking = fl.sliced.summary.workingRooms > 0;
              return (
                <button
                  key={`q-${fl.floor}`}
                  type="button"
                  className={`vo-floor-quick-pill${hasNeeds ? ' is-needs-user' : hasWorking ? ' is-working' : ''}`}
                  onClick={() => onSelectFloor(fl.floor)}
                >
                  <span>{o.floorLabel(fl.floor)}</span>
                  {hasNeeds && <span className="vo-floor-dot is-warn" aria-hidden="true" />}
                  {!hasNeeds && hasWorking && <span className="vo-floor-dot is-working" aria-hidden="true" />}
                </button>
              );
            })}
          </div>

          <div className="vo-floor-grid">
            {plan.floors.map((fl) => {
              const s = fl.sliced.summary;
              const hasNeeds = s.needsUserRooms > 0;
              const hasWorking = s.workingRooms > 0;
              const isHovered = hoveredFloor === fl.floor;
              const breakdown = o.floorBreakdown(fl.projectRooms, fl.groupRooms, fl.standaloneRooms);

              return (
                <button
                  key={fl.floor}
                  type="button"
                  className={`vo-floor-card${isHovered ? ' is-hovered' : ''}${hasNeeds ? ' is-needs-user' : hasWorking ? ' is-working' : ''}`}
                  onMouseEnter={() => setHoveredFloor(fl.floor)}
                  onMouseLeave={() => setHoveredFloor(null)}
                  onFocus={() => setHoveredFloor(fl.floor)}
                  onBlur={() => setHoveredFloor(null)}
                  onClick={() => onSelectFloor(fl.floor)}
                >
                  <div className="vo-floor-card-top">
                    <div className="vo-floor-card-id">
                      <span className="vo-floor-badge">{o.floorLabel(fl.floor)}</span>
                      <span className="vo-floor-room-count">{o.zoneCount(s.totalRooms)}</span>
                      {fl.floor === 1 && (hasNeeds || hasWorking) && <span className="vo-floor-priority">{o.floorPriorityTag}</span>}
                    </div>
                    <span className="vo-floor-enter" aria-hidden="true">
                      <ChevronIcon size={15} />
                    </span>
                  </div>

                  <div className="vo-floor-status-row">
                    {hasNeeds && (
                      <span className="vo-floor-pill is-warn">
                        {s.needsUserRooms} {o.needsDecision}
                      </span>
                    )}
                    {hasWorking && (
                      <span className="vo-floor-pill is-working">
                        {s.workingRooms} {o.workingNow}
                      </span>
                    )}
                    {!hasNeeds && !hasWorking && <span className="vo-floor-pill is-quiet">{o.floorQuiet}</span>}
                    {fl.sliced.showLounge && <span className="vo-floor-pill is-lounge">{o.floorLoungeIncluded}</span>}
                  </div>

                  {/* Mini proportional room-state bar across the floor's rooms */}
                  <div className="vo-floor-mosaic" aria-hidden="true">
                    {fl.roomStates.map((st, idx) => (
                      <span key={idx} className={`vo-floor-mosaic-cell is-${st}`} />
                    ))}
                  </div>

                  {breakdown && <div className="vo-floor-breakdown muted small">{breakdown}</div>}

                  {fl.highlights.length > 0 && (
                    <div className="vo-floor-highlights">
                      {fl.highlights.map((h) => (
                        <span key={h.id} className="vo-floor-chip" title={h.name}>
                          <span className="vo-floor-chip-name">{h.name}</span>
                          <span className="vo-floor-chip-count">· {h.roomCount}</span>
                        </span>
                      ))}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Compact Elevator / Floor Switcher bar shown above a single floor's 2.5D stage when inside a multi-floor building.
 * Horizontally scrollable on mobile with >= 44px touch targets on coarse pointers.
 */
export function VirtualOfficeFloorBar({
  plan,
  activeFloor,
  onSelectFloor,
  onBackToOverview,
}: {
  plan: OfficeBuildingPlan;
  activeFloor: number;
  onSelectFloor: (floor: number) => void;
  onBackToOverview: () => void;
}) {
  const t = useT();
  const o = t.office;
  const current = plan.floors[activeFloor - 1];

  return (
    <nav className="vo-floor-bar" aria-label={o.buildingTitle}>
      <button type="button" className="vo-floor-overview-btn" onClick={onBackToOverview}>
        <OfficeIcon size={14} />
        <span>{o.allFloors}</span>
      </button>
      <div
        className="vo-floor-tabs"
        onWheel={(e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
        {plan.floors.map((fl) => {
          const on = fl.floor === activeFloor;
          const hasNeeds = fl.sliced.summary.needsUserRooms > 0;
          const hasWorking = fl.sliced.summary.workingRooms > 0;
          return (
            <button
              key={fl.floor}
              type="button"
              aria-current={on ? 'page' : undefined}
              className={`vo-floor-tab${on ? ' on' : ''}${hasNeeds ? ' is-needs-user' : hasWorking ? ' is-working' : ''}`}
              onClick={() => onSelectFloor(fl.floor)}
            >
              <span>{o.floorLabel(fl.floor)}</span>
              {hasNeeds && <span className="vo-floor-dot is-warn" aria-hidden="true" />}
              {!hasNeeds && hasWorking && <span className="vo-floor-dot is-working" aria-hidden="true" />}
            </button>
          );
        })}
      </div>
      {current && <span className="vo-floor-bar-meta muted small">{o.zoneCount(current.sliced.summary.totalRooms)}</span>}
    </nav>
  );
}
