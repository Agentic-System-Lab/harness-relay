import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import { avatarSpeciesFor, avatarSrc, resolveAvatarOutfit } from '../../shared/avatar';
import type { ProviderStatus, VirtualOfficeMember, VirtualOfficeRoom } from '../../shared/types';
import {
  isoPoint,
  isoPoly,
  layoutIsometricCampus,
  type AgentStrollMotion,
  type OfficeZone,
  type PositionedLounge,
  type PositionedMacroSpace,
  type PositionedRoom,
  type PositionedZone,
  type SlicedOfficeWorld,
} from '../../shared/virtualOffice';
import { useT } from '../i18n';
import { initials, providerColor } from '../util';
import { FitViewIcon, MinusIcon, PlusIcon } from './icons';
import { useMemberAvatars, useOpenMemberProfile } from './MemberAvatar';
import '../virtualOffice.css';

export interface VirtualOfficeStageProps {
  sliced: SlicedOfficeWorld;
  providers?: ProviderStatus[];
  selectedRoomId?: string;
  onSelectRoom?: (room: VirtualOfficeRoom) => void;
  onOpenRoom?: (room: VirtualOfficeRoom) => void;
  onEnterZone?: (zone: OfficeZone) => void;
  variant?: 'full' | 'embedded' | 'compact';
  emptyMessage?: string;
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2.4;

function clampZoom(z: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 100) / 100));
}

function trimLabel(text: string, max: number): string {
  const s = text.trim();
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(1, max - 1))}…`;
}

/** Accurate SVG pill width accounting for full-width CJK glyphs vs proportional Latin glyphs. */
function pillWidth(text: string, fontSize: number, padX: number): number {
  let units = 0;
  for (const ch of text) {
    units += /[\u2E80-\u9FFF\u3000-\u303F\uFF00-\uFFEF]/.test(ch) ? 1.08 : 0.62;
  }
  return Math.ceil(units * fontSize + padX * 2);
}

/** 3D isometric box prism helper: draws top, left (front-left), and right (front-right) faces. */
function IsoBox({
  gx,
  gy,
  gz = 0,
  gw,
  gd,
  gh,
  topFill,
  leftFill,
  rightFill,
  stroke = 'var(--vo-ink)',
  strokeWidth = 1.25,
  opacity = 1,
}: {
  gx: number;
  gy: number;
  gz?: number;
  gw: number;
  gd: number;
  gh: number;
  topFill: string;
  leftFill: string;
  rightFill: string;
  stroke?: string;
  strokeWidth?: number;
  opacity?: number;
}) {
  return (
    <g opacity={opacity}>
      {/* Front-left face (y = gy + gd) */}
      <polygon
        points={isoPoly([
          [gx, gy + gd, gz],
          [gx + gw, gy + gd, gz],
          [gx + gw, gy + gd, gz + gh],
          [gx, gy + gd, gz + gh],
        ])}
        fill={leftFill}
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
      />
      {/* Front-right face (x = gx + gw) */}
      <polygon
        points={isoPoly([
          [gx + gw, gy, gz],
          [gx + gw, gy + gd, gz],
          [gx + gw, gy + gd, gz + gh],
          [gx + gw, gy, gz + gh],
        ])}
        fill={rightFill}
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
      />
      {/* Top face (z = gz + gh) */}
      <polygon
        points={isoPoly([
          [gx, gy, gz + gh],
          [gx + gw, gy, gz + gh],
          [gx + gw, gy + gd, gz + gh],
          [gx, gy + gd, gz + gh],
        ])}
        fill={topFill}
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
      />
    </g>
  );
}

/** Cozy potted plant in 2.5D hand-drawn cel-shaded style. */
function IsoPlant({ gx, gy, scale = 1 }: { gx: number; gy: number; scale?: number }) {
  const p = isoPoint(gx, gy, 0);
  const s = scale;
  return (
    <g transform={`translate(${p.x.toFixed(1)}, ${p.y.toFixed(1)}) scale(${s})`} aria-hidden="true">
      <ellipse cx="0" cy="3" rx="9" ry="4.5" fill="var(--vo-shadow)" />
      <path d="M-6,-7 L6,-7 L4.5,2.5 L-4.5,2.5 Z" fill="var(--vo-pot)" stroke="var(--vo-ink)" strokeWidth="1.2" strokeLinejoin="round" />
      <ellipse cx="0" cy="-7" rx="6" ry="2.6" fill="#6f4d36" stroke="var(--vo-ink)" strokeWidth="1.1" />
      <path
        d="M0,-7 C-8,-14 -12,-18 -6,-22 C-2,-20 0,-14 0,-7 Z"
        fill="var(--vo-plant)"
        stroke="var(--vo-ink)"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      <path
        d="M0,-7 C8,-14 12,-19 6,-23 C2,-20 0,-14 0,-7 Z"
        fill="var(--vo-plant-light)"
        stroke="var(--vo-ink)"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      <path
        d="M0,-8 C-3,-18 -1,-26 2,-26 C5,-25 3,-16 0,-8 Z"
        fill="var(--vo-plant-light)"
        stroke="var(--vo-ink)"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
    </g>
  );
}

/** Hand-drawn isometric oak desk + glowing monitor + mug. */
function IsoDesk({ gx, gy, active }: { gx: number; gy: number; active: boolean }) {
  const monBase = isoPoint(gx + 0.52, gy + 0.36, 0.55);
  return (
    <g aria-hidden="true">
      {/* Desk shadow */}
      <polygon
        points={isoPoly([
          [gx + 0.05, gy + 0.08, 0.01],
          [gx + 1.28, gy + 0.08, 0.01],
          [gx + 1.28, gy + 0.78, 0.01],
          [gx + 0.05, gy + 0.78, 0.01],
        ])}
        fill="var(--vo-shadow)"
      />
      {/* Desk legs */}
      <IsoBox
        gx={gx + 0.08}
        gy={gy + 0.08}
        gw={0.14}
        gd={0.54}
        gh={0.44}
        topFill="var(--vo-wood)"
        leftFill="var(--vo-wood-dark)"
        rightFill="var(--vo-wood-dark)"
        strokeWidth={1}
      />
      <IsoBox
        gx={gx + 1.0}
        gy={gy + 0.08}
        gw={0.14}
        gd={0.54}
        gh={0.44}
        topFill="var(--vo-wood)"
        leftFill="var(--vo-wood-dark)"
        rightFill="var(--vo-wood-dark)"
        strokeWidth={1}
      />
      {/* Desk top */}
      <IsoBox
        gx={gx}
        gy={gy}
        gz={0.44}
        gw={1.22}
        gd={0.7}
        gh={0.11}
        topFill="var(--vo-wood-light)"
        leftFill="var(--vo-wood)"
        rightFill="var(--vo-wood-dark)"
        strokeWidth={1.2}
      />
      {/* Monitor stand & glowing screen */}
      <g transform={`translate(${monBase.x.toFixed(1)}, ${monBase.y.toFixed(1)})`}>
        <path d="M-2,0 L2,0 L3,-6 L-3,-6 Z" fill="var(--vo-monitor-frame)" stroke="var(--vo-ink)" strokeWidth="1" />
        <polygon
          points="-13,-22 10,-16 10,-4 -13,-10"
          fill="var(--vo-monitor-frame)"
          stroke="var(--vo-ink)"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        <polygon points="-11,-20 8,-15 8,-6 -11,-11" fill={active ? 'var(--vo-monitor-on)' : 'var(--vo-monitor-off)'} />
        {active && (
          <>
            <line
              x1="-8"
              y1="-16"
              x2="4"
              y2="-13"
              stroke="var(--info)"
              strokeWidth="1.5"
              strokeLinecap="round"
              className="vo-screen-line"
            />
            <line
              x1="-8"
              y1="-13"
              x2="1"
              y2="-10.8"
              stroke="var(--info)"
              strokeWidth="1.3"
              strokeLinecap="round"
              opacity="0.7"
              className="vo-screen-line"
            />
          </>
        )}
        {/* Tiny coffee mug on desk corner */}
        <rect x="12" y="-3" width="5" height="5" rx="1.5" fill="#fffaf0" stroke="var(--vo-ink)" strokeWidth="1" />
      </g>
    </g>
  );
}

/** Cozy round oak meeting table over a woven isometric rug. */
function IsoRoundTable({ gx, gy, active }: { gx: number; gy: number; active: boolean }) {
  const c = isoPoint(gx, gy, 0);
  const top = isoPoint(gx, gy, 0.5);
  return (
    <g aria-hidden="true">
      {/* Woven oval area rug */}
      <ellipse
        cx={c.x}
        cy={c.y + 2}
        rx="42"
        ry="21"
        fill="var(--vo-rug)"
        stroke="var(--vo-rug-edge)"
        strokeWidth="1.4"
        strokeDasharray="3 2"
      />
      {/* Table shadow */}
      <ellipse cx={c.x} cy={c.y + 2} rx="22" ry="11" fill="var(--vo-shadow)" />
      {/* Pedestal */}
      <rect
        x={c.x - 4}
        y={top.y}
        width="8"
        height={Math.max(4, c.y - top.y)}
        fill="var(--vo-wood-dark)"
        stroke="var(--vo-ink)"
        strokeWidth="1.1"
      />
      {/* Table top bevel & surface */}
      <ellipse cx={top.x} cy={top.y + 3} rx="23" ry="11.5" fill="var(--vo-wood-dark)" stroke="var(--vo-ink)" strokeWidth="1.2" />
      <ellipse cx={top.x} cy={top.y} rx="23" ry="11.5" fill="var(--vo-wood-light)" stroke="var(--vo-ink)" strokeWidth="1.2" />
      {/* Notes & glowing tablet on table */}
      <polygon
        points={`${top.x - 9},${top.y - 1} ${top.x - 1},${top.y - 4} ${top.x + 5},${top.y - 1} ${top.x - 3},${top.y + 2}`}
        fill="#fffdf8"
        stroke="var(--vo-ink)"
        strokeWidth="0.9"
      />
      <polygon
        points={`${top.x + 4},${top.y + 1} ${top.x + 11},${top.y - 2} ${top.x + 15},${top.y + 1} ${top.x + 8},${top.y + 4}`}
        fill={active ? 'var(--vo-monitor-on)' : 'var(--vo-monitor-off)'}
        stroke="var(--vo-ink)"
        strokeWidth="0.9"
      />
    </g>
  );
}

/** Back-wall whiteboard with hand-drawn diagram sketch. */
function IsoWhiteboard({ gx, gy, onRightWall = false }: { gx: number; gy: number; onRightWall?: boolean }) {
  const pts: [number, number, number][] = onRightWall
    ? [
        [gx, gy + 0.04, 0.72],
        [gx + 1.5, gy + 0.04, 0.72],
        [gx + 1.5, gy + 0.04, 1.58],
        [gx, gy + 0.04, 1.58],
      ]
    : [
        [gx + 0.04, gy, 0.72],
        [gx + 0.04, gy + 1.45, 0.72],
        [gx + 0.04, gy + 1.45, 1.58],
        [gx + 0.04, gy, 1.58],
      ];
  const a = isoPoint(pts[0]![0], pts[0]![1], 1.15);
  const b = isoPoint(pts[1]![0], pts[1]![1], 1.25);
  return (
    <g aria-hidden="true">
      <polygon points={isoPoly(pts)} fill="#fffef9" stroke="var(--vo-wood-dark)" strokeWidth="2.2" strokeLinejoin="round" />
      <line
        x1={a.x + (b.x - a.x) * 0.18}
        y1={a.y + (b.y - a.y) * 0.18}
        x2={a.x + (b.x - a.x) * 0.56}
        y2={a.y + (b.y - a.y) * 0.56}
        stroke="#94a3b8"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <line
        x1={a.x + (b.x - a.x) * 0.22}
        y1={a.y + (b.y - a.y) * 0.22 + 5}
        x2={a.x + (b.x - a.x) * 0.78}
        y2={a.y + (b.y - a.y) * 0.78 + 5}
        stroke="#d97757"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <line
        x1={a.x + (b.x - a.x) * 0.3}
        y1={a.y + (b.y - a.y) * 0.3 + 10}
        x2={a.x + (b.x - a.x) * 0.68}
        y2={a.y + (b.y - a.y) * 0.68 + 10}
        stroke="#10a37f"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </g>
  );
}

/** Sunlit isometric window on a back wall with warm light beam on the floor. */
function IsoWindow({ gx, gy, side }: { gx: number; gy: number; side: 'left' | 'right' }) {
  const frame: [number, number, number][] =
    side === 'right'
      ? [
          [gx, gy + 0.03, 0.78],
          [gx + 1.35, gy + 0.03, 0.78],
          [gx + 1.35, gy + 0.03, 1.68],
          [gx, gy + 0.03, 1.68],
        ]
      : [
          [gx + 0.03, gy, 0.78],
          [gx + 0.03, gy + 1.35, 0.78],
          [gx + 0.03, gy + 1.35, 1.68],
          [gx + 0.03, gy, 1.68],
        ];
  const beam: [number, number, number][] =
    side === 'right'
      ? [
          [gx, gy + 0.05, 0.02],
          [gx + 1.35, gy + 0.05, 0.02],
          [gx + 1.65, gy + 1.2, 0.02],
          [gx + 0.25, gy + 1.2, 0.02],
        ]
      : [
          [gx + 0.05, gy, 0.02],
          [gx + 0.05, gy + 1.35, 0.02],
          [gx + 1.2, gy + 1.65, 0.02],
          [gx + 1.2, gy + 0.25, 0.02],
        ];
  const midA = isoPoint((frame[0]![0] + frame[1]![0]) / 2, (frame[0]![1] + frame[1]![1]) / 2, 0.78);
  const midB = isoPoint((frame[2]![0] + frame[3]![0]) / 2, (frame[2]![1] + frame[3]![1]) / 2, 1.68);
  return (
    <g aria-hidden="true">
      <polygon points={isoPoly(beam)} fill="var(--vo-sunbeam)" />
      <polygon points={isoPoly(frame)} fill="var(--vo-window-sky)" stroke="var(--vo-wood-dark)" strokeWidth="1.8" strokeLinejoin="round" />
      <line x1={midA.x} y1={midA.y} x2={midB.x} y2={midB.y} stroke="var(--vo-wood-dark)" strokeWidth="1.2" />
    </g>
  );
}

/** Translucent glass-and-oak front/divider partition wall (zero occlusion of desks & mascots). */
function IsoGlassWall({
  x1,
  y1,
  x2,
  y2,
  height = 1.2,
  glassGradId,
}: {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  height?: number;
  glassGradId: string;
}) {
  const b1 = isoPoint(x1, y1, 0);
  const b2 = isoPoint(x2, y2, 0);
  const t1 = isoPoint(x1, y1, height);
  const t2 = isoPoint(x2, y2, height);
  return (
    <g aria-hidden="true" pointerEvents="none">
      {/* Translucent glass pane */}
      <polygon
        points={isoPoly([
          [x1, y1, 0.08],
          [x2, y2, 0.08],
          [x2, y2, height],
          [x1, y1, height],
        ])}
        fill={`url(#${glassGradId})`}
      />
      {/* Warm oak bottom rail, top rail, and corner posts */}
      <line x1={b1.x} y1={b1.y} x2={b2.x} y2={b2.y} stroke="var(--vo-wall-trim)" strokeWidth="2.4" strokeLinecap="round" />
      <line x1={t1.x} y1={t1.y} x2={t2.x} y2={t2.y} stroke="var(--vo-wall-trim)" strokeWidth="2.2" strokeLinecap="round" />
      <line x1={b1.x} y1={b1.y} x2={t1.x} y2={t1.y} stroke="var(--vo-wall-trim)" strokeWidth="2.4" strokeLinecap="round" />
      <line x1={b2.x} y1={b2.y} x2={t2.x} y2={t2.y} stroke="var(--vo-wall-trim)" strokeWidth="2.4" strokeLinecap="round" />
    </g>
  );
}

function agentMotionStyle(motion: AgentStrollMotion): CSSProperties {
  return {
    '--vo-walk-x': `${motion.dx}px`,
    '--vo-walk-y': `${motion.dy}px`,
    '--vo-walk-dur': `${motion.strollSec}s`,
    '--vo-walk-delay': `${motion.delaySec}s`,
    '--vo-bob-delay': `${motion.bobDelaySec}s`,
  } as CSSProperties;
}

/** Full-body illustrated mascot (or classic brand standee when memberAvatars is off) standing/strolling on an isometric floor tile. */
function IsoAgentCharacter({
  agent,
  gx,
  gy,
  motion,
  spriteSize,
  showAvatars,
  providers,
  onInspect,
}: {
  agent: VirtualOfficeMember;
  gx: number;
  gy: number;
  motion: AgentStrollMotion;
  spriteSize: number;
  showAvatars: boolean;
  providers?: ProviderStatus[];
  onInspect: (agent: VirtualOfficeMember) => void;
}) {
  const t = useT();
  const pos = isoPoint(gx, gy, 0);
  const accent = providerColor(agent.provider);
  const species = avatarSpeciesFor(agent.provider);
  const outfit = resolveAvatarOutfit({ name: agent.name, role: agent.role, isLead: agent.isLead });
  const src = avatarSrc(species, outfit);
  const half = spriteSize / 2;
  const hasStroll = motion.strollSec > 0 && (Math.abs(motion.dx) > 0.5 || Math.abs(motion.dy) > 0.5);
  const motionStyle = agentMotionStyle(motion);
  const stateLabel =
    agent.state === 'working'
      ? t.office.workingNow
      : agent.state === 'needs-user'
        ? t.office.needsDecision
        : agent.state === 'done'
          ? t.office.statusDone
          : agent.state === 'error'
            ? t.office.statusError
            : t.office.statusIdle;

  return (
    <g
      className={`vo-agent-node is-${agent.state}${hasStroll ? ' is-strolling' : ''}`}
      transform={`translate(${pos.x.toFixed(1)}, ${pos.y.toFixed(1)})`}
      style={motionStyle}
      role="button"
      tabIndex={0}
      aria-label={`@${agent.name} · ${stateLabel}`}
      onClick={(e) => {
        e.stopPropagation();
        onInspect(agent);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          onInspect(agent);
        }
      }}
    >
      <title>
        @{agent.name} ({stateLabel}){agent.activity ? ` · ${agent.activity}` : ''}
      </title>

      <g className={`vo-agent-mover${hasStroll ? ' is-strolling' : ''}`}>
        {/* Soft ground shadow + brand-color working halo */}
        {agent.state === 'working' && (
          <ellipse
            cx="0"
            cy="2"
            rx={half * 0.58}
            ry={half * 0.29}
            fill={accent}
            fillOpacity="0.22"
            stroke={accent}
            strokeWidth="1.5"
            className="vo-working-halo"
          />
        )}
        <ellipse cx="0" cy="2" rx={half * 0.44} ry={half * 0.21} fill="var(--vo-shadow)" />

        {/* Full-body cel-shaded mascot sprite (or initial standee when avatars off) */}
        <g className="vo-agent-sprite">
          {showAvatars ? (
            <image href={src} x={-half} y={-spriteSize + 6} width={spriteSize} height={spriteSize} preserveAspectRatio="xMidYMax meet" />
          ) : (
            <g>
              <circle cx="0" cy={-half * 0.72} r={half * 0.48} fill={accent} stroke="var(--vo-ink)" strokeWidth="1.6" />
              <text x="0" y={-half * 0.72 + 4.5} textAnchor="middle" fill="#ffffff" fontSize="12" fontWeight="700" fontFamily="var(--font)">
                {initials(agent.name)}
              </text>
            </g>
          )}
        </g>

        {/* Floating status indicator above the character */}
        {agent.state === 'working' && (
          <g transform={`translate(0, ${(-spriteSize - 2).toFixed(1)})`}>
            <circle cx="0" cy="0" r="5" fill="var(--info)" stroke="#ffffff" strokeWidth="1.6" className="vo-working-dot" />
            {agent.activity && (
              <g transform="translate(8, -9)">
                <rect
                  x="0"
                  y="0"
                  width={Math.min(112, Math.max(46, agent.activity.length * 6.5 + 14))}
                  height="18"
                  rx="9"
                  fill="var(--vo-plate-bg)"
                  stroke="var(--vo-working-pill-border)"
                  strokeWidth="1.1"
                />
                <text x="7" y="12.5" fontSize="9.5" fontWeight="600" fill="var(--info)" fontFamily="var(--mono)">
                  {trimLabel(agent.activity, 14)}
                </text>
              </g>
            )}
          </g>
        )}
        {agent.state === 'done' && (
          <g transform={`translate(${(half * 0.36).toFixed(1)}, ${(-spriteSize + 10).toFixed(1)})`}>
            <circle cx="0" cy="0" r="6.5" fill="var(--ok)" stroke="#ffffff" strokeWidth="1.5" />
            <path
              d="M-2.8,0.2 L-0.8,2.2 L3.2,-2.2"
              fill="none"
              stroke="#ffffff"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        )}
        {agent.state === 'error' && (
          <g transform={`translate(${(half * 0.36).toFixed(1)}, ${(-spriteSize + 10).toFixed(1)})`}>
            <circle cx="0" cy="0" r="6.5" fill="var(--danger)" stroke="#ffffff" strokeWidth="1.5" />
            <text x="0" y="3.2" textAnchor="middle" fill="#ffffff" fontSize="9.5" fontWeight="800">
              !
            </text>
          </g>
        )}
      </g>

      {providers ? null : null}
    </g>
  );
}

/** Topmost character nameplate pill rendered in the overlay layer — moves in lockstep with strolling characters. */
function IsoAgentNameplate({
  agent,
  gx,
  gy,
  motion,
  onInspect,
}: {
  agent: VirtualOfficeMember;
  gx: number;
  gy: number;
  motion: AgentStrollMotion;
  onInspect: (agent: VirtualOfficeMember) => void;
}) {
  const pos = isoPoint(gx, gy, 0);
  const accent = providerColor(agent.provider);
  const display = trimLabel(agent.name, 12);
  const w = Math.max(46, pillWidth(display, 9.5, 9));
  const hasStroll = motion.strollSec > 0 && (Math.abs(motion.dx) > 0.5 || Math.abs(motion.dy) > 0.5);
  return (
    <g
      className="vo-nameplate-node"
      role="button"
      tabIndex={0}
      aria-label={`@${agent.name}`}
      transform={`translate(${pos.x.toFixed(1)}, ${(pos.y + 11).toFixed(1)})`}
      style={{ ...agentMotionStyle(motion), cursor: 'pointer' }}
      onClick={(e) => {
        e.stopPropagation();
        onInspect(agent);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          onInspect(agent);
        }
      }}
    >
      <g className={`vo-agent-mover${hasStroll ? ' is-strolling' : ''}`}>
        <rect
          x={-w / 2}
          y="-7.5"
          width={w}
          height="15.5"
          rx="7.75"
          fill="var(--vo-plate-bg)"
          stroke={accent}
          strokeOpacity="0.65"
          strokeWidth="1.1"
        />
        <text x="0" y="3.5" textAnchor="middle" fontSize="9.5" fontWeight="600" fill="var(--text)" fontFamily="var(--font)">
          {display}
        </text>
      </g>
    </g>
  );
}

/** Cozy Central Break Lounge Hub (open 360° courtyard atrium at the center of the concentric campus). */
function IsoBreakLounge({
  lounge,
  floorPatId,
  showAvatars,
  providers,
  onInspect,
}: {
  lounge: PositionedLounge;
  floorPatId: string;
  showAvatars: boolean;
  providers?: ProviderStatus[];
  onInspect: (agent: VirtualOfficeMember) => void;
}) {
  const t = useT();
  const { gx, gy, gw, gd } = lounge;
  const tableCenter = isoPoint(gx + gw * 0.58, gy + gd * 0.56, 0);

  return (
    <g aria-label={t.office.breakLounge}>
      {/* Raised central atrium floor slab */}
      <IsoBox
        gx={gx}
        gy={gy}
        gz={-0.3}
        gw={gw}
        gd={gd}
        gh={0.3}
        topFill={`url(#${floorPatId})`}
        leftFill="var(--vo-slab-left)"
        rightFill="var(--vo-slab-right)"
        strokeWidth={1.6}
      />
      {/* Low timber perimeter trim (keeps 360° visibility of surrounding macro-wings) */}
      <polyline
        points={isoPoly([
          [gx, gy + gd, 0.22],
          [gx, gy, 0.22],
          [gx + gw, gy, 0.22],
        ])}
        fill="none"
        stroke="var(--vo-wall-trim)"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Espresso counter bar along left edge */}
      <IsoBox
        gx={gx + 0.3}
        gy={gy + 0.45}
        gw={0.85}
        gd={1.95}
        gh={0.55}
        topFill="var(--vo-wood-light)"
        leftFill="var(--vo-wood)"
        rightFill="var(--vo-wood-dark)"
        strokeWidth={1.2}
      />
      {/* Espresso machine */}
      <IsoBox
        gx={gx + 0.44}
        gy={gy + 0.85}
        gz={0.55}
        gw={0.46}
        gd={0.52}
        gh={0.44}
        topFill="#52525b"
        leftFill="#3f3f46"
        rightFill="#27272a"
        strokeWidth={1.1}
      />

      {/* Cozy lounge rug & sage-green sofa */}
      <ellipse cx={tableCenter.x} cy={tableCenter.y} rx="42" ry="20" fill="var(--vo-rug)" stroke="var(--vo-rug-edge)" strokeWidth="1.2" />
      <IsoBox
        gx={gx + 2.25}
        gy={gy + 0.55}
        gw={1.85}
        gd={0.72}
        gh={0.34}
        topFill="var(--vo-sofa)"
        leftFill="var(--vo-sofa)"
        rightFill="var(--vo-sofa-shade)"
        strokeWidth={1.2}
      />
      <IsoBox
        gx={gx + 2.25}
        gy={gy + 0.44}
        gz={0.34}
        gw={1.85}
        gd={0.22}
        gh={0.38}
        topFill="var(--vo-sofa)"
        leftFill="var(--vo-sofa)"
        rightFill="var(--vo-sofa-shade)"
        strokeWidth={1.1}
      />
      {/* Coffee table */}
      <IsoBox
        gx={gx + 2.45}
        gy={gy + 1.85}
        gw={1.25}
        gd={0.72}
        gh={0.26}
        topFill="var(--vo-wood-light)"
        leftFill="var(--vo-wood)"
        rightFill="var(--vo-wood-dark)"
        strokeWidth={1.1}
      />

      {/* Potted monstera plants at corners */}
      <IsoPlant gx={gx + 1.65} gy={gy + 0.55} scale={0.95} />
      <IsoPlant gx={gx + gw - 0.5} gy={gy + gd - 0.5} scale={0.95} />
      <IsoPlant gx={gx + 0.55} gy={gy + gd - 0.55} scale={0.85} />

      {/* Idle mascot guests strolling & unwinding in the central hub */}
      {lounge.guests.map((g) => (
        <IsoAgentCharacter
          key={`lounge-${g.agent.id}-${g.agent.name}`}
          agent={g.agent}
          gx={g.gx}
          gy={g.gy}
          motion={g.motion}
          spriteSize={48}
          showAvatars={showAvatars}
          providers={providers}
          onInspect={onInspect}
        />
      ))}
    </g>
  );
}

/**
 * Shared 2.5D Hand-Drawn Isometric Virtual Office Renderer (Candidate A).
 * Renders Unified HQ (`all`), Project Suite (`project`), Group Wing (`group`),
 * and Single Conversation Studio (`conversation`) using the exact same geometry & art language.
 */
export function VirtualOfficeStage({
  sliced,
  providers,
  selectedRoomId,
  onSelectRoom,
  onOpenRoom,
  onEnterZone,
  variant = 'full',
  emptyMessage,
}: VirtualOfficeStageProps) {
  const t = useT();
  const uid = useId().replace(/:/g, '');
  const showAvatars = useMemberAvatars();
  const openProfile = useOpenMemberProfile();

  const layout = useMemo(() => layoutIsometricCampus(sliced), [sliced]);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(null);

  // Auto-fit zoom & pan whenever the viewed scope, filter, or visible subset changes
  // so focusing a project, group, or single conversation room always frames it at the ideal size.
  const scopeKey = useMemo(() => {
    const s = sliced.scope;
    const base = s.kind === 'all' ? 'all' : s.kind === 'conversation' ? `conv:${s.convId}` : `${s.kind}:${s.groupId}`;
    const roomIds = sliced.zones.flatMap((z) => z.rooms.map((r) => r.id)).join(',');
    return `${base}|${sliced.filter}|${roomIds}`;
  }, [sliced]);

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [scopeKey]);

  const resetView = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const handleWheel = useCallback(
    (e: ReactWheelEvent<HTMLDivElement>) => {
      if (!e.ctrlKey && !e.metaKey && variant !== 'full') return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 0.91;
      setZoom((z) => clampZoom(z * factor));
    },
    [variant],
  );

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, [role="button"]')) return;
    dragRef.current = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
    setPanning(true);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) d.moved = true;
    setPan({ x: d.origX + dx, y: d.origY + dy });
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setPanning(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* capture already released */
    }
  };

  const inspectAgent = useCallback(
    (agent: VirtualOfficeMember) => {
      openProfile({
        provider: agent.provider,
        name: agent.name,
        role: agent.role,
        isLead: agent.isLead,
        providers,
      });
    },
    [openProfile, providers],
  );

  const zoneTitle = (zone: OfficeZone): string => {
    if (zone.kind === 'other') return t.office.openStudio;
    return zone.name;
  };

  const zoneTag = (zone: OfficeZone): string => {
    if (zone.kind === 'project') return t.office.projectSuite;
    if (zone.kind === 'group') return t.office.groupWing;
    return t.office.openStudio;
  };

  const floorProjectId = `vo-floor-proj-${uid}`;
  const floorGroupId = `vo-floor-grp-${uid}`;
  const floorLoungeId = `vo-floor-lng-${uid}`;
  const floorHallId = `vo-floor-hall-${uid}`;
  const glassGradId = `vo-glass-${uid}`;
  const isSingleRoom = sliced.scope.kind === 'conversation';
  const spriteSize = isSingleRoom ? 68 : 52;

  const hasContent = layout.macroSpaces.length > 0 || layout.zones.some((z) => z.rooms.length > 0 || sliced.scope.kind !== 'conversation');

  const renderRoom = (pr: PositionedRoom) => {
    const { room, gx, gy, gw, gd, furnishing, seats } = pr;
    const isSelected = selectedRoomId === room.id;
    const isWorking = room.running;
    const isNeedsUser = room.state === 'needs-user';
    const platePos = isoPoint(gx + gw * 0.5, gy + gd + 0.16, 0);
    const pillPos = isoPoint(gx + gw * 0.5, gy + gd * 0.25, 1.95);

    // Relay handoff arc between previous speaker and latest speaker in this room.
    const fromSeat = room.handoffFromId ? seats.find((s) => s.agent.id === room.handoffFromId) : undefined;
    const toSeat = room.lastSpeakerId ? seats.find((s) => s.agent.id === room.lastSpeakerId) : undefined;
    const handoffPath =
      fromSeat && toSeat && fromSeat.agent.id !== toSeat.agent.id
        ? (() => {
            const p1 = isoPoint(fromSeat.gx, fromSeat.gy, 0.9);
            const p2 = isoPoint(toSeat.gx, toSeat.gy, 0.9);
            const mx = (p1.x + p2.x) / 2;
            const my = Math.min(p1.y, p2.y) - 24;
            return `M ${p1.x.toFixed(1)},${p1.y.toFixed(1)} Q ${mx.toFixed(1)},${my.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`;
          })()
        : undefined;

    // Sort seats back-to-front so characters further back draw behind front characters.
    const sortedSeats = [...seats].sort((a, b) => a.gx + a.gy - (b.gx + b.gy));

    return (
      <g
        key={room.id}
        className={`vo-room-group${isSelected ? ' is-selected' : ''}${isNeedsUser ? ' is-needs-user' : ''}`}
        role="button"
        tabIndex={0}
        aria-label={`${room.title} (${t.office.memberCount(room.agents.length)})`}
        onClick={() => onSelectRoom?.(room)}
        onDoubleClick={() => onOpenRoom?.(room)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectRoom?.(room);
          }
        }}
      >
        <title>{room.title}</title>

        {/* Sub-room floor highlight & clickable surface */}
        <polygon
          className="vo-room-floor-hit"
          points={isoPoly([
            [gx, gy, 0.02],
            [gx + gw, gy, 0.02],
            [gx + gw, gy + gd, 0.02],
            [gx, gy + gd, 0.02],
          ])}
          fill={isNeedsUser ? 'rgba(217, 119, 6, 0.09)' : isWorking ? 'rgba(37, 99, 235, 0.06)' : 'rgba(255, 255, 255, 0.04)'}
          stroke="var(--vo-ink-soft)"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />

        {/* Room interior furniture matching mode & role */}
        {furnishing === 'roundtable' ? (
          <>
            <IsoWhiteboard gx={gx + gw * 0.22} gy={gy} onRightWall />
            <IsoRoundTable gx={gx + gw * 0.52} gy={gy + gd * 0.54} active={isWorking} />
            <IsoPlant gx={gx + gw - 0.42} gy={gy + 0.45} scale={isSingleRoom ? 1.05 : 0.78} />
          </>
        ) : furnishing === 'studio' ? (
          <>
            <IsoWhiteboard gx={gx} gy={gy + gd * 0.16} />
            <IsoDesk gx={gx + gw * 0.18} gy={gy + gd * 0.14} active={isWorking} />
            <IsoDesk gx={gx + gw * 0.54} gy={gy + gd * 0.48} active={isWorking} />
            <IsoPlant gx={gx + gw - 0.4} gy={gy + 0.45} scale={isSingleRoom ? 1.05 : 0.76} />
          </>
        ) : (
          <>
            <IsoWhiteboard gx={gx + gw * 0.16} gy={gy} onRightWall />
            <IsoDesk gx={gx + gw * 0.42} gy={gy + gd * 0.36} active={isWorking} />
            <IsoPlant gx={gx + 0.42} gy={gy + gd - 0.42} scale={isSingleRoom ? 1.05 : 0.76} />
          </>
        )}

        {/* Animated relay/handoff arc between teammates */}
        {handoffPath && (
          <path
            d={handoffPath}
            fill="none"
            stroke={isWorking ? 'var(--info)' : 'var(--vo-ink-soft)'}
            strokeWidth="1.8"
            strokeLinecap="round"
            className={isWorking ? 'vo-handoff-arc' : undefined}
            pointerEvents="none"
          />
        )}

        {/* Mascot characters seated/strolling in back-to-front painter's order */}
        {sortedSeats.map((s) => (
          <IsoAgentCharacter
            key={s.agent.id}
            agent={s.agent}
            gx={s.gx}
            gy={s.gy}
            motion={s.motion}
            spriteSize={spriteSize}
            showAvatars={showAvatars}
            providers={providers}
            onInspect={inspectAgent}
          />
        ))}

        {/* Translucent front-left & front-right oak-framed glass partitions (Candidate A signature) */}
        <IsoGlassWall x1={gx} y1={gy + gd} x2={gx + gw} y2={gy + gd} height={isSingleRoom ? 1.3 : 1.05} glassGradId={glassGradId} />
        <IsoGlassWall x1={gx + gw} y1={gy} x2={gx + gw} y2={gy + gd} height={isSingleRoom ? 1.3 : 1.05} glassGradId={glassGradId} />
      </g>
    );
  };

  /** Topmost overlay labels for a room (agent nameplates, amber Needs decision pill, room nameplate) — never occluded. */
  const renderRoomOverlay = (pr: PositionedRoom) => {
    const { room, gx, gy, gw, gd, seats } = pr;
    const isSelected = selectedRoomId === room.id;
    const isWorking = room.running;
    const isNeedsUser = room.state === 'needs-user';
    const platePos = isoPoint(gx + gw * 0.5, gy + gd + 0.12, 0);
    const pillPos = isoPoint(gx + gw * 0.5, gy + gd * 0.22, 2.05);
    const roomTitleText = trimLabel(room.title, isSingleRoom ? 26 : 14);
    const plateW = Math.max(84, pillWidth(roomTitleText, 10.5, 16) + 12);
    const statusFill =
      room.state === 'needs-user'
        ? 'var(--warn)'
        : room.state === 'working'
          ? 'var(--info)'
          : room.state === 'error'
            ? 'var(--danger)'
            : room.state === 'done'
              ? 'var(--ok)'
              : 'var(--muted)';
    const attentionLabel = room.attention ? trimLabel(t.office.attention[room.attention], 10) : t.office.needsDecision;
    const attentionW = Math.max(78, pillWidth(attentionLabel, 10.5, 12));

    return (
      <g key={`lbl-room-${room.id}`} className="vo-room-label-overlay">
        {seats.map((s) => (
          <IsoAgentNameplate key={`np-${s.agent.id}`} agent={s.agent} gx={s.gx} gy={s.gy} motion={s.motion} onInspect={inspectAgent} />
        ))}

        {isNeedsUser && (
          <g transform={`translate(${pillPos.x.toFixed(1)}, ${pillPos.y.toFixed(1)})`} pointerEvents="none">
            <rect
              x={-attentionW / 2}
              y="-12"
              width={attentionW}
              height="22"
              rx="11"
              fill="var(--vo-warn-pill-bg)"
              stroke="#ffffff"
              strokeWidth="1.5"
            />
            <text x="0" y="2.8" textAnchor="middle" fontSize="10.5" fontWeight="700" fill="var(--vo-warn-pill-fg)" fontFamily="var(--font)">
              {attentionLabel}
            </text>
          </g>
        )}

        <g
          className="vo-room-plate"
          role="button"
          tabIndex={0}
          aria-label={room.title}
          transform={`translate(${platePos.x.toFixed(1)}, ${(platePos.y + 4).toFixed(1)})`}
          style={{ cursor: 'pointer' }}
          onClick={(e) => {
            e.stopPropagation();
            onSelectRoom?.(room);
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            onOpenRoom?.(room);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              e.stopPropagation();
              onSelectRoom?.(room);
            }
          }}
        >
          <rect
            x={-plateW / 2}
            y="-10.5"
            width={plateW}
            height="21"
            rx="10.5"
            fill="var(--vo-plate-bg)"
            stroke={isSelected ? 'var(--info)' : isNeedsUser ? 'var(--warn)' : 'var(--vo-plate-border)'}
            strokeWidth={isSelected || isNeedsUser ? 1.6 : 1.15}
          />
          <circle cx={-plateW / 2 + 12} cy="0" r="3.6" fill={statusFill} className={isWorking ? 'vo-working-dot' : undefined} />
          <text x={-plateW / 2 + 21} y="3.8" fontSize="10.5" fontWeight="600" fill="var(--text)" fontFamily="var(--font)">
            {roomTitleText}
          </text>
        </g>
      </g>
    );
  };

  const renderZone = (pz: PositionedZone) => {
    const { zone, gx, gy, gw, gd, rooms } = pz;
    const floorFill = zone.kind === 'project' ? `url(#${floorProjectId})` : `url(#${floorGroupId})`;
    const wallH = isSingleRoom ? 2.05 : 1.75;

    return (
      <g key={zone.id} aria-label={zoneTitle(zone)}>
        {/* 2.5D raised cutaway oak floor slab */}
        <IsoBox
          gx={gx}
          gy={gy}
          gz={-0.32}
          gw={gw}
          gd={gd}
          gh={0.32}
          topFill={floorFill}
          leftFill="var(--vo-slab-left)"
          rightFill="var(--vo-slab-right)"
          strokeWidth={1.6}
        />

        {/* Back-right plaster wall (along y = gy) with wainscoting trim & sunlit window */}
        <polygon
          points={isoPoly([
            [gx, gy, 0],
            [gx + gw, gy, 0],
            [gx + gw, gy, wallH],
            [gx, gy, wallH],
          ])}
          fill="var(--vo-wall-right)"
          stroke="var(--vo-ink)"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        <polygon
          points={isoPoly([
            [gx, gy, 0],
            [gx + gw, gy, 0],
            [gx + gw, gy, 0.28],
            [gx, gy, 0.28],
          ])}
          fill="var(--vo-wall-base)"
        />
        {/* Back-left plaster wall (along x = gx) */}
        <polygon
          points={isoPoly([
            [gx, gy, 0],
            [gx, gy + gd, 0],
            [gx, gy + gd, wallH],
            [gx, gy, wallH],
          ])}
          fill="var(--vo-wall-left)"
          stroke="var(--vo-ink)"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        <polygon
          points={isoPoly([
            [gx, gy, 0],
            [gx, gy + gd, 0],
            [gx, gy + gd, 0.28],
            [gx, gy, 0.28],
          ])}
          fill="var(--vo-wall-base)"
        />
        {/* Oak top wall cap trim */}
        <polyline
          points={isoPoly([
            [gx, gy + gd, wallH],
            [gx, gy, wallH],
            [gx + gw, gy, wallH],
          ])}
          fill="none"
          stroke="var(--vo-wall-trim)"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Sunlit windows on the back walls */}
        {gw >= 4 && <IsoWindow gx={gx + gw * 0.55} gy={gy} side="right" />}
        {gd >= 4 && <IsoWindow gx={gx} gy={gy + gd * 0.52} side="left" />}

        {/* Nested conversation rooms inside this zone */}
        {rooms.length > 0 ? (
          rooms.map(renderRoom)
        ) : (
          <g>
            <IsoPlant gx={gx + gw * 0.5} gy={gy + gd * 0.45} scale={1.1} />
            {(() => {
              const p = isoPoint(gx + gw * 0.5, gy + gd * 0.72, 0);
              return (
                <text x={p.x} y={p.y} textAnchor="middle" fontSize="11.5" fill="var(--muted)" fontFamily="var(--font)">
                  {t.office.emptyZone}
                </text>
              );
            })()}
          </g>
        )}
      </g>
    );
  };

  /** Topmost overlay pill for a zone header — never occluded by any wall, room, or character. */
  const renderZoneHeaderOverlay = (pz: PositionedZone, hideStandaloneHeader: boolean) => {
    const { zone, gx, gy } = pz;
    if (hideStandaloneHeader && zone.kind === 'other') return null;
    const wallH = isSingleRoom ? 2.05 : 1.75;
    const labelPt = isoPoint(gx, gy, wallH + 0.65);
    const labelStr = `${zoneTag(zone)}${zone.kind !== 'other' ? ` · ${trimLabel(zoneTitle(zone), 16)}` : ''}`;
    const labelW = Math.max(108, pillWidth(labelStr, 11.5, 16));
    const canDrillZone = Boolean(onEnterZone && sliced.scope.kind === 'all' && zone.kind !== 'other');
    return (
      <g
        key={`lbl-zone-${zone.id}`}
        className={canDrillZone ? 'vo-zone-label-group' : undefined}
        transform={`translate(${labelPt.x.toFixed(1)}, ${labelPt.y.toFixed(1)})`}
        role={canDrillZone ? 'button' : undefined}
        tabIndex={canDrillZone ? 0 : undefined}
        aria-label={canDrillZone ? `${t.office.enterZone}: ${zoneTitle(zone)}` : undefined}
        onClick={
          canDrillZone
            ? (e) => {
                e.stopPropagation();
                onEnterZone?.(zone);
              }
            : undefined
        }
        onKeyDown={
          canDrillZone
            ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  onEnterZone?.(zone);
                }
              }
            : undefined
        }
      >
        <rect
          className="vo-zone-pill"
          x={-labelW / 2}
          y="-12"
          width={labelW}
          height="24"
          rx="12"
          fill="var(--vo-plate-bg)"
          stroke={zone.needsUserCount > 0 ? 'var(--warn)' : 'var(--vo-plate-border)'}
          strokeWidth={zone.needsUserCount > 0 ? 1.5 : 1.15}
        />
        <text x="0" y="4" textAnchor="middle" fontSize="11.5" fontWeight="600" fill="var(--text)" fontFamily="var(--font)">
          {labelStr}
        </text>
      </g>
    );
  };

  const renderMacroSpace = (ms: PositionedMacroSpace) => {
    const { kind, gx, gy, gw, gd, zones } = ms;
    const heading =
      kind === 'projects'
        ? `${t.office.macroProjects} · ${t.office.projectCount(zones.length)}`
        : kind === 'groups'
          ? `${t.office.macroGroups} · ${t.office.groupCount(zones.length)}`
          : `${t.office.macroStandalone} · ${t.office.zoneCount(zones.reduce((n, z) => n + z.rooms.length, 0))}`;
    const emptyText =
      kind === 'projects' ? t.office.emptyProjectsMacro : kind === 'groups' ? t.office.emptyGroupsMacro : t.office.emptyStandaloneMacro;
    const centerPt = isoPoint(gx + gw * 0.5, gy + gd * 0.56, 0);

    return (
      <g key={`macro-${kind}`} className={`vo-macro-space is-${kind}`} aria-label={heading}>
        {/* Inlaid architectural wing zone carpet/border flush on the unified campus floor */}
        <polygon
          points={isoPoly([
            [gx, gy, -0.02],
            [gx + gw, gy, -0.02],
            [gx + gw, gy + gd, -0.02],
            [gx, gy + gd, -0.02],
          ])}
          fill={
            kind === 'projects' ? 'rgba(217, 119, 87, 0.11)' : kind === 'groups' ? 'rgba(16, 163, 127, 0.11)' : 'rgba(124, 92, 255, 0.09)'
          }
          stroke={
            kind === 'projects' ? 'rgba(217, 119, 87, 0.42)' : kind === 'groups' ? 'rgba(16, 163, 127, 0.42)' : 'rgba(124, 92, 255, 0.36)'
          }
          strokeWidth="1.8"
          strokeLinejoin="round"
        />

        {zones.length > 0 ? (
          zones.map(renderZone)
        ) : (
          <g>
            <IsoPlant gx={gx + gw * 0.5} gy={gy + gd * 0.36} scale={1.05} />
            <text x={centerPt.x} y={centerPt.y + 16} textAnchor="middle" fontSize="11.5" fill="var(--muted)" fontFamily="var(--font)">
              {emptyText}
            </text>
          </g>
        )}
      </g>
    );
  };

  /** Topmost macro-space wing banner — never occluded by any geometry. */
  const renderMacroBannerOverlay = (ms: PositionedMacroSpace) => {
    const { kind, gx, gy, gw, gd, zones } = ms;
    const heading =
      kind === 'projects'
        ? `${t.office.macroProjects} · ${t.office.projectCount(zones.length)}`
        : kind === 'groups'
          ? `${t.office.macroGroups} · ${t.office.groupCount(zones.length)}`
          : `${t.office.macroStandalone} · ${t.office.zoneCount(zones.reduce((n, z) => n + z.rooms.length, 0))}`;
    const bannerPt = kind === 'standalone' ? isoPoint(gx + gw, gy + gd + 1.05, 0) : isoPoint(gx, gy, 3.5);
    const bannerW = Math.max(140, pillWidth(heading, 12, 18));
    return (
      <g key={`lbl-macro-${kind}`} transform={`translate(${bannerPt.x.toFixed(1)}, ${bannerPt.y.toFixed(1)})`}>
        <rect
          x={-bannerW / 2}
          y="-13.5"
          width={bannerW}
          height="27"
          rx="13.5"
          fill="var(--vo-plate-bg)"
          stroke="var(--vo-wall-trim)"
          strokeWidth="1.5"
        />
        <text x="0" y="4.2" textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--text)" fontFamily="var(--font)">
          {heading}
        </text>
      </g>
    );
  };

  const vb = layout.viewBox;

  return (
    <div className={`vo-stage-shell${variant === 'embedded' ? ' is-embedded' : variant === 'compact' ? ' is-compact' : ''}`}>
      {!hasContent ? (
        <div className="vo-empty">
          <p>{emptyMessage ?? t.office.empty}</p>
        </div>
      ) : (
        <>
          <div
            className={`vo-stage-viewport${panning ? ' is-panning' : ''}`}
            onWheel={handleWheel}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          >
            <svg
              className="vo-svg"
              viewBox={`${vb.minX} ${vb.minY} ${vb.width} ${vb.height}`}
              preserveAspectRatio="xMidYMid meet"
              role="img"
              aria-label={t.office.title}
            >
              <defs>
                {/* Warm diagonal isometric oak plank patterns */}
                <pattern id={floorProjectId} width="28" height="14" patternUnits="userSpaceOnUse">
                  <rect width="28" height="14" fill="var(--vo-floor-project)" />
                  <path d="M0,7 L14,0 L28,7 L14,14 Z" fill="none" stroke="var(--vo-floor-plank)" strokeWidth="0.9" />
                </pattern>
                <pattern id={floorGroupId} width="28" height="14" patternUnits="userSpaceOnUse">
                  <rect width="28" height="14" fill="var(--vo-floor-group)" />
                  <path d="M0,7 L14,0 L28,7 L14,14 Z" fill="none" stroke="var(--vo-floor-plank)" strokeWidth="0.9" />
                </pattern>
                <pattern id={floorLoungeId} width="28" height="14" patternUnits="userSpaceOnUse">
                  <rect width="28" height="14" fill="var(--vo-floor-lounge)" />
                  <path d="M0,7 L14,0 L28,7 L14,14 Z" fill="none" stroke="var(--vo-floor-plank)" strokeWidth="0.8" />
                </pattern>
                <pattern id={floorHallId} width="28" height="14" patternUnits="userSpaceOnUse">
                  <rect width="28" height="14" fill="var(--vo-floor-hall)" />
                  <path d="M0,7 L14,0 L28,7 L14,14 Z" fill="none" stroke="var(--vo-floor-hall-line)" strokeWidth="0.9" />
                </pattern>
                <linearGradient id={glassGradId} x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="var(--vo-glass-sheen)" />
                  <stop offset="45%" stopColor="var(--vo-glass)" />
                  <stop offset="100%" stopColor="var(--vo-glass)" stopOpacity="0.18" />
                </linearGradient>
              </defs>

              <g
                transform={`translate(${pan.x.toFixed(1)}, ${pan.y.toFixed(1)}) scale(${zoom.toFixed(3)})`}
                style={{ transformOrigin: `${(vb.minX + vb.width / 2).toFixed(1)}px ${(vb.minY + vb.height / 2).toFixed(1)}px` }}
              >
                {/* Single continuous raised studio floor slab uniting all 3 wings and the central Break Lounge */}
                {layout.deck && (
                  <g className="vo-campus-deck" aria-hidden="true" pointerEvents="none">
                    <IsoBox
                      gx={layout.deck.gx}
                      gy={layout.deck.gy}
                      gz={-0.55}
                      gw={layout.deck.gw}
                      gd={layout.deck.gd}
                      gh={0.48}
                      topFill={`url(#${floorHallId})`}
                      leftFill="var(--vo-slab-left)"
                      rightFill="var(--vo-slab-right)"
                      stroke="var(--vo-ink)"
                      strokeWidth={1.7}
                    />
                    {/* Low outer perimeter timber curb along the back edges of the unified campus floor */}
                    <polyline
                      points={isoPoly([
                        [layout.deck.gx, layout.deck.gy + layout.deck.gd, 0.14],
                        [layout.deck.gx, layout.deck.gy, 0.14],
                        [layout.deck.gx + layout.deck.gw, layout.deck.gy, 0.14],
                      ])}
                      fill="none"
                      stroke="var(--vo-wall-trim)"
                      strokeWidth="3.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    {/* Central inlaid circular courtyard ring cleanly framed around the Break Lounge */}
                    {layout.ring && (
                      <ellipse
                        cx={layout.ring.cx}
                        cy={layout.ring.cy}
                        rx={layout.ring.innerRx}
                        ry={layout.ring.innerRy}
                        fill="var(--vo-corridor)"
                        fillOpacity="0.55"
                        stroke="var(--vo-wall-trim)"
                        strokeOpacity="0.55"
                        strokeWidth="1.8"
                      />
                    )}
                    {/* Wide walkable oak corridor runners bridging the central Break Lounge into all 3 macro-wings */}
                    {layout.deck.corridors.map((c, idx) => (
                      <polygon
                        key={`cor-${idx}`}
                        points={isoPoly([
                          [c.gx, c.gy, -0.04],
                          [c.gx + c.gw, c.gy, -0.04],
                          [c.gx + c.gw, c.gy + c.gd, -0.04],
                          [c.gx, c.gy + c.gd, -0.04],
                        ])}
                        fill="var(--vo-corridor)"
                        stroke="var(--vo-wall-trim)"
                        strokeOpacity="0.5"
                        strokeWidth="1.3"
                        strokeLinejoin="round"
                      />
                    ))}
                    {/* Potted corridor greenery at central courtyard intersections */}
                    {layout.deck.decorPlants.map((pl, idx) => (
                      <IsoPlant key={`cor-plant-${idx}`} gx={pl.gx} gy={pl.gy} scale={0.85} />
                    ))}
                  </g>
                )}

                {/* Render in strict back-to-front painter's order with Central Break Lounge at (0, 0) */}
                {layout.macroSpaces.length > 0 ? (
                  <>
                    {layout.macroSpaces.filter((m) => m.gx + m.gy < 0).map(renderMacroSpace)}
                    {layout.lounge && (
                      <IsoBreakLounge
                        lounge={layout.lounge}
                        floorPatId={floorLoungeId}
                        showAvatars={showAvatars}
                        providers={providers}
                        onInspect={inspectAgent}
                      />
                    )}
                    {layout.macroSpaces.filter((m) => m.gx + m.gy >= 0).map(renderMacroSpace)}
                  </>
                ) : (
                  <>
                    {layout.zones.map(renderZone)}
                    {layout.lounge && (
                      <IsoBreakLounge
                        lounge={layout.lounge}
                        floorPatId={floorLoungeId}
                        showAvatars={showAvatars}
                        providers={providers}
                        onInspect={inspectAgent}
                      />
                    )}
                  </>
                )}

                {/* Dedicated topmost overlay layer for ALL labels so no wall, furniture, or mascot ever occludes text */}
                <g className="vo-labels-layer">
                  {layout.zones.flatMap((z) => z.rooms).map(renderRoomOverlay)}
                  {layout.lounge && (
                    <>
                      {layout.lounge.guests.map((g) => (
                        <IsoAgentNameplate
                          key={`np-lounge-${g.agent.id}-${g.agent.name}`}
                          agent={g.agent}
                          gx={g.gx}
                          gy={g.gy}
                          motion={g.motion}
                          onInspect={inspectAgent}
                        />
                      ))}
                      {(() => {
                        const p = isoPoint(layout.lounge.gx + layout.lounge.gw * 0.5, layout.lounge.gy + layout.lounge.gd + 0.32, 0);
                        const w = Math.max(96, pillWidth(t.office.breakLounge, 11.5, 16));
                        return (
                          <g transform={`translate(${p.x.toFixed(1)}, ${(p.y + 8).toFixed(1)})`}>
                            <rect
                              x={-w / 2}
                              y="-11"
                              width={w}
                              height="22"
                              rx="11"
                              fill="var(--vo-plate-bg)"
                              stroke="var(--vo-wall-trim)"
                              strokeWidth="1.4"
                            />
                            <text
                              x="0"
                              y="4"
                              textAnchor="middle"
                              fontSize="11.5"
                              fontWeight="700"
                              fill="var(--text)"
                              fontFamily="var(--font)"
                            >
                              {t.office.breakLounge}
                            </text>
                          </g>
                        );
                      })()}
                    </>
                  )}
                  {layout.zones.map((z) => renderZoneHeaderOverlay(z, layout.macroSpaces.length > 0))}
                  {layout.macroSpaces.map(renderMacroBannerOverlay)}
                </g>
              </g>
            </svg>
          </div>

          {variant === 'full' && <div className="vo-stage-hint">{t.office.dragHint}</div>}

          <div className="vo-stage-toolbar" role="toolbar" aria-label={t.office.title}>
            <button
              type="button"
              onClick={() => setZoom((z) => clampZoom(z / 1.18))}
              aria-label={t.office.zoomOut}
              title={t.office.zoomOut}
            >
              <MinusIcon size={14} />
            </button>
            <span className="vo-zoom-readout">{Math.round(zoom * 100)}%</span>
            <button type="button" onClick={() => setZoom((z) => clampZoom(z * 1.18))} aria-label={t.office.zoomIn} title={t.office.zoomIn}>
              <PlusIcon size={14} />
            </button>
            <button type="button" onClick={resetView} aria-label={t.office.fitView} title={t.office.fitView}>
              <FitViewIcon size={14} />
            </button>
          </div>
        </>
      )}
    </div>
  );
}
