import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { avatarSpeciesFor, avatarSrc, resolveAvatarOutfit } from '../../shared/avatar';
import type { ProviderStatus, VirtualOfficeMacroKind, VirtualOfficeMember, VirtualOfficeRoom } from '../../shared/types';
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
  onEnterMacro?: (macro: VirtualOfficeMacroKind) => void;
  variant?: 'full' | 'embedded' | 'compact';
  emptyMessage?: string;
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2.6;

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

/** 3D isometric box prism helper: draws front-left, front-right, and top faces with hand-drawn ink outlines. */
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

/** Thick architectural cream-plaster cutaway back walls (Candidate A signature thick top wall cap + baseboard). */
function IsoThickBackWalls({ gx, gy, gw, gd, wallH }: { gx: number; gy: number; gw: number; gd: number; wallH: number }) {
  const th = 0.16;
  return (
    <g aria-hidden="true">
      {/* Back-left thick wall slab (along x = gx) */}
      <IsoBox
        gx={gx - th}
        gy={gy - th}
        gw={th}
        gd={gd + th}
        gh={wallH}
        topFill="var(--vo-wall-top)"
        leftFill="var(--vo-wall-left)"
        rightFill="var(--vo-wall-left)"
        strokeWidth={1.35}
      />
      {/* Back-right thick wall slab (along y = gy) */}
      <IsoBox
        gx={gx}
        gy={gy - th}
        gw={gw}
        gd={th}
        gh={wallH}
        topFill="var(--vo-wall-top)"
        leftFill="var(--vo-wall-right)"
        rightFill="var(--vo-wall-right)"
        strokeWidth={1.35}
      />
      {/* Seamless corner cutaway top cap joining the two thick walls */}
      <polygon
        points={isoPoly([
          [gx - th, gy - th, wallH],
          [gx + gw, gy - th, wallH],
          [gx + gw, gy, wallH],
          [gx, gy, wallH],
          [gx, gy + gd, wallH],
          [gx - th, gy + gd, wallH],
        ])}
        fill="var(--vo-wall-top)"
        stroke="var(--vo-ink)"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      {/* Subtle oak baseboard along inner wall bases */}
      <polygon
        points={isoPoly([
          [gx, gy, 0],
          [gx + gw, gy, 0],
          [gx + gw, gy, 0.2],
          [gx, gy, 0.2],
        ])}
        fill="var(--vo-wall-base)"
      />
      <polygon
        points={isoPoly([
          [gx, gy, 0],
          [gx, gy + gd, 0],
          [gx, gy + gd, 0.2],
          [gx, gy, 0.2],
        ])}
        fill="var(--vo-wall-base)"
      />
    </g>
  );
}

/** Lush Candidate A potted monstera or snake plant in terracotta pot. */
function IsoPlant({ gx, gy, scale = 1, kind = 'monstera' }: { gx: number; gy: number; scale?: number; kind?: 'monstera' | 'snake' }) {
  const p = isoPoint(gx, gy, 0);
  return (
    <g transform={`translate(${p.x.toFixed(1)}, ${p.y.toFixed(1)}) scale(${scale})`} aria-hidden="true">
      <ellipse cx="0" cy="3" rx="10" ry="4.8" fill="var(--vo-shadow)" />
      <path d="M-6.5,-8 L6.5,-8 L5,2.5 L-5,2.5 Z" fill="var(--vo-pot)" stroke="var(--vo-ink)" strokeWidth="1.2" strokeLinejoin="round" />
      <ellipse cx="0" cy="-8" rx="6.5" ry="2.7" fill="#704c34" stroke="var(--vo-ink)" strokeWidth="1.1" />
      {kind === 'snake' ? (
        <>
          <path d="M-3,-8 C-6,-18 -5,-27 -2,-30 C0,-24 -1,-15 -2,-8 Z" fill="var(--vo-plant)" stroke="var(--vo-ink)" strokeWidth="1.1" />
          <path d="M0,-8 C-2,-20 0,-31 2,-33 C4,-25 3,-15 1,-8 Z" fill="var(--vo-plant-light)" stroke="var(--vo-ink)" strokeWidth="1.1" />
          <path d="M3,-8 C6,-18 6,-26 4,-29 C1,-23 1,-15 2,-8 Z" fill="var(--vo-plant)" stroke="var(--vo-ink)" strokeWidth="1.1" />
        </>
      ) : (
        <>
          <path
            d="M0,-8 C-11,-12 -15,-20 -8,-25 C-3,-23 -1,-15 0,-8 Z"
            fill="var(--vo-plant)"
            stroke="var(--vo-ink)"
            strokeWidth="1.15"
            strokeLinejoin="round"
          />
          <path
            d="M0,-8 C11,-12 15,-21 8,-26 C3,-23 1,-15 0,-8 Z"
            fill="var(--vo-plant-light)"
            stroke="var(--vo-ink)"
            strokeWidth="1.15"
            strokeLinejoin="round"
          />
          <path
            d="M0,-9 C-4,-20 -2,-30 2,-30 C6,-29 4,-18 0,-9 Z"
            fill="var(--vo-plant-light)"
            stroke="var(--vo-ink)"
            strokeWidth="1.15"
            strokeLinejoin="round"
          />
          <path
            d="M-1,-8 C-8,-16 -5,-27 0,-26 C3,-21 1,-14 -1,-8 Z"
            fill="var(--vo-plant)"
            stroke="var(--vo-ink)"
            strokeWidth="1.1"
            strokeLinejoin="round"
          />
        </>
      )}
    </g>
  );
}

/** Candidate A ergonomic black rolling office chair with 5-star caster base and curved mesh backrest. */
function IsoOfficeChair({ gx, gy }: { gx: number; gy: number }) {
  const p = isoPoint(gx, gy, 0);
  return (
    <g transform={`translate(${p.x.toFixed(1)}, ${p.y.toFixed(1)})`} aria-hidden="true">
      <ellipse cx="0" cy="2" rx="9" ry="4.5" fill="var(--vo-shadow)" />
      {/* 5-star rolling caster legs */}
      <path d="M-7,1 L7,-1 M-5,-2 L5,2 M0,-1 L0,-8" stroke="var(--vo-chair-dark)" strokeWidth="1.7" strokeLinecap="round" />
      <circle cx="-7" cy="1.5" r="1.4" fill="var(--vo-chair-dark)" />
      <circle cx="7" cy="-0.8" r="1.4" fill="var(--vo-chair-dark)" />
      <circle cx="5" cy="2.2" r="1.4" fill="var(--vo-chair-dark)" />
      {/* Cushioned seat */}
      <ellipse cx="0" cy="-9" rx="8.5" ry="4.4" fill="var(--vo-chair)" stroke="var(--vo-ink)" strokeWidth="1.15" />
      {/* Curved ergonomic backrest */}
      <path
        d="M-7,-10 C-8,-18 -4,-23 1,-23 C6,-23 8,-18 7,-10 Z"
        fill="var(--vo-chair-hi)"
        stroke="var(--vo-ink)"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
      <path d="M-4,-19 C-1,-20 2,-20 4,-19" fill="none" stroke="var(--vo-chair-dark)" strokeWidth="1" opacity="0.55" />
    </g>
  );
}

/** Hand-drawn Candidate A oak workstation desk + dual sleek monitors + keyboard + rolling chair + mug. */
function IsoWorkstation({ gx, gy, active, dual = true }: { gx: number; gy: number; active: boolean; dual?: boolean }) {
  const monBase = isoPoint(gx + 0.56, gy + 0.34, 0.56);
  return (
    <g aria-hidden="true">
      {/* Ergonomic rolling chair behind/beside desk */}
      <IsoOfficeChair gx={gx + 0.72} gy={gy + 0.94} />
      {/* Desk floor shadow */}
      <polygon
        points={isoPoly([
          [gx + 0.04, gy + 0.06, 0.01],
          [gx + 1.32, gy + 0.06, 0.01],
          [gx + 1.32, gy + 0.78, 0.01],
          [gx + 0.04, gy + 0.78, 0.01],
        ])}
        fill="var(--vo-shadow)"
      />
      {/* Sleek oak side legs */}
      <IsoBox
        gx={gx + 0.06}
        gy={gy + 0.08}
        gw={0.12}
        gd={0.56}
        gh={0.46}
        topFill="var(--vo-wood)"
        leftFill="var(--vo-wood-dark)"
        rightFill="var(--vo-wood-dark)"
        strokeWidth={1}
      />
      <IsoBox
        gx={gx + 1.1}
        gy={gy + 0.08}
        gw={0.12}
        gd={0.56}
        gh={0.46}
        topFill="var(--vo-wood)"
        leftFill="var(--vo-wood-dark)"
        rightFill="var(--vo-wood-dark)"
        strokeWidth={1}
      />
      {/* Warm light-oak desktop */}
      <IsoBox
        gx={gx}
        gy={gy}
        gz={0.46}
        gw={1.28}
        gd={0.72}
        gh={0.1}
        topFill="var(--vo-wood-light)"
        leftFill="var(--vo-wood)"
        rightFill="var(--vo-wood-dark)"
        strokeWidth={1.2}
      />
      {/* Sleek dark-bezel monitor(s), keyboard, and ceramic mug */}
      <g transform={`translate(${monBase.x.toFixed(1)}, ${monBase.y.toFixed(1)})`}>
        {/* Keyboard */}
        <polygon points="-9,3 4,7 7,4 -6,0" fill="#475569" stroke="var(--vo-ink)" strokeWidth="0.85" />
        {/* Primary monitor */}
        <path d="M-2,0 L2,0 L3,-6 L-3,-6 Z" fill="var(--vo-monitor-frame)" stroke="var(--vo-ink)" strokeWidth="1" />
        <polygon
          points="-13,-22 8,-16 8,-4 -13,-10"
          fill="var(--vo-monitor-frame)"
          stroke="var(--vo-ink)"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        <polygon points="-11,-20 6,-15 6,-6 -11,-11" fill={active ? 'var(--vo-monitor-on)' : 'var(--vo-monitor-off)'} />
        {/* Optional second monitor side-by-side (Candidate A dual-screen setup) */}
        {dual && (
          <g transform="translate(16, 4.5)">
            <path d="M-2,0 L2,0 L3,-5 L-3,-5 Z" fill="var(--vo-monitor-frame)" stroke="var(--vo-ink)" strokeWidth="0.9" />
            <polygon
              points="-9,-19 8,-14 8,-3 -9,-8"
              fill="var(--vo-monitor-frame)"
              stroke="var(--vo-ink)"
              strokeWidth="1.15"
              strokeLinejoin="round"
            />
            <polygon points="-7,-17 6,-13 6,-5 -7,-9" fill={active ? 'var(--vo-monitor-on)' : 'var(--vo-monitor-off)'} />
          </g>
        )}
        {active && (
          <>
            <line
              x1="-8"
              y1="-16"
              x2="3"
              y2="-13"
              stroke="var(--info)"
              strokeWidth="1.5"
              strokeLinecap="round"
              className="vo-screen-line"
            />
            <line
              x1="-8"
              y1="-12.5"
              x2="1"
              y2="-10"
              stroke="var(--info)"
              strokeWidth="1.3"
              strokeLinecap="round"
              opacity="0.72"
              className="vo-screen-line"
            />
          </>
        )}
        {/* Tiny ceramic coffee mug */}
        <rect x="-19" y="-2" width="5" height="5" rx="1.5" fill="#fffaf0" stroke="var(--vo-ink)" strokeWidth="0.95" />
      </g>
    </g>
  );
}

/** Cozy Candidate A round oak meeting table with Scandinavian chairs, sketchbooks, and tablet. */
function IsoRoundTable({ gx, gy, active }: { gx: number; gy: number; active: boolean }) {
  const c = isoPoint(gx, gy, 0);
  const top = isoPoint(gx, gy, 0.5);
  const chairOffsets: readonly [number, number][] = [
    [-0.75, 0.15],
    [0.72, -0.25],
    [0.12, 0.72],
  ];
  return (
    <g aria-hidden="true">
      {/* Woven oval area rug */}
      <ellipse
        cx={c.x}
        cy={c.y + 2}
        rx="44"
        ry="22"
        fill="var(--vo-rug)"
        stroke="var(--vo-rug-edge)"
        strokeWidth="1.3"
        strokeDasharray="3 2"
      />
      {/* Scandinavian light-wood chairs around the table */}
      {chairOffsets.map(([dx, dy], idx) => {
        const cp = isoPoint(gx + dx, gy + dy, 0);
        return (
          <g key={`rc-${idx}`} transform={`translate(${cp.x.toFixed(1)}, ${cp.y.toFixed(1)})`}>
            <ellipse cx="0" cy="2" rx="7" ry="3.5" fill="var(--vo-shadow)" />
            <path d="M-4,1 L-3,-7 M4,1 L3,-7" stroke="var(--vo-wood-dark)" strokeWidth="1.3" strokeLinecap="round" />
            <ellipse cx="0" cy="-7" rx="7" ry="3.6" fill="var(--vo-wall-left)" stroke="var(--vo-ink)" strokeWidth="1.05" />
          </g>
        );
      })}
      {/* Table shadow & oak pedestal */}
      <ellipse cx={c.x} cy={c.y + 2} rx="22" ry="11" fill="var(--vo-shadow)" />
      <rect
        x={c.x - 3.5}
        y={top.y}
        width="7"
        height={Math.max(4, c.y - top.y)}
        fill="var(--vo-wood-dark)"
        stroke="var(--vo-ink)"
        strokeWidth="1.1"
      />
      {/* Table top bevel & surface */}
      <ellipse cx={top.x} cy={top.y + 3} rx="24" ry="12" fill="var(--vo-wood-dark)" stroke="var(--vo-ink)" strokeWidth="1.2" />
      <ellipse cx={top.x} cy={top.y} rx="24" ry="12" fill="var(--vo-wood-light)" stroke="var(--vo-ink)" strokeWidth="1.2" />
      {/* Sketchbook & glowing tablet */}
      <polygon
        points={`${top.x - 10},${top.y - 1} ${top.x - 1},${top.y - 4.5} ${top.x + 5},${top.y - 1} ${top.x - 4},${top.y + 2.5}`}
        fill="#fffdf8"
        stroke="var(--vo-ink)"
        strokeWidth="0.9"
      />
      <polygon
        points={`${top.x + 4},${top.y + 1} ${top.x + 11},${top.y - 2} ${top.x + 16},${top.y + 1} ${top.x + 9},${top.y + 4}`}
        fill={active ? 'var(--vo-monitor-on)' : 'var(--vo-monitor-off)'}
        stroke="var(--vo-ink)"
        strokeWidth="0.9"
      />
    </g>
  );
}

/** Candidate A freestanding rolling whiteboard on wheeled frame with flowchart sketch. */
function IsoRollingWhiteboard({ gx, gy, onRightWall = false }: { gx: number; gy: number; onRightWall?: boolean }) {
  const pts: [number, number, number][] = onRightWall
    ? [
        [gx, gy + 0.14, 0.52],
        [gx + 1.55, gy + 0.14, 0.52],
        [gx + 1.55, gy + 0.14, 1.52],
        [gx, gy + 0.14, 1.52],
      ]
    : [
        [gx + 0.14, gy, 0.52],
        [gx + 0.14, gy + 1.5, 0.52],
        [gx + 0.14, gy + 1.5, 1.52],
        [gx + 0.14, gy, 1.52],
      ];
  const leg1Top = isoPoint(pts[0]![0], pts[0]![1], 0.52);
  const leg1Bot = isoPoint(pts[0]![0], pts[0]![1], 0.02);
  const leg2Top = isoPoint(pts[1]![0], pts[1]![1], 0.52);
  const leg2Bot = isoPoint(pts[1]![0], pts[1]![1], 0.02);
  const a = isoPoint(pts[0]![0], pts[0]![1], 1.12);
  const b = isoPoint(pts[1]![0], pts[1]![1], 1.12);
  return (
    <g aria-hidden="true">
      {/* Wheeled stand legs */}
      <line x1={leg1Top.x} y1={leg1Top.y} x2={leg1Bot.x} y2={leg1Bot.y} stroke="#64748b" strokeWidth="2.2" strokeLinecap="round" />
      <line x1={leg2Top.x} y1={leg2Top.y} x2={leg2Bot.x} y2={leg2Bot.y} stroke="#64748b" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx={leg1Bot.x} cy={leg1Bot.y} r="2" fill="#334155" />
      <circle cx={leg2Bot.x} cy={leg2Bot.y} r="2" fill="#334155" />
      {/* Board frame & crisp white surface */}
      <polygon points={isoPoly(pts)} fill="#fffef9" stroke="#94a3b8" strokeWidth="2.6" strokeLinejoin="round" />
      <polygon points={isoPoly(pts)} fill="none" stroke="var(--vo-ink)" strokeWidth="1.1" strokeLinejoin="round" />
      {/* Flowchart nodes & arrows */}
      <line
        x1={a.x + (b.x - a.x) * 0.16}
        y1={a.y + (b.y - a.y) * 0.16 - 4}
        x2={a.x + (b.x - a.x) * 0.55}
        y2={a.y + (b.y - a.y) * 0.55 - 4}
        stroke="#64748b"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <line
        x1={a.x + (b.x - a.x) * 0.24}
        y1={a.y + (b.y - a.y) * 0.24 + 3}
        x2={a.x + (b.x - a.x) * 0.78}
        y2={a.y + (b.y - a.y) * 0.78 + 3}
        stroke="#e58326"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <line
        x1={a.x + (b.x - a.x) * 0.3}
        y1={a.y + (b.y - a.y) * 0.3 + 9}
        x2={a.x + (b.x - a.x) * 0.68}
        y2={a.y + (b.y - a.y) * 0.68 + 9}
        stroke="#10a37f"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </g>
  );
}

/** Sunlit Candidate A window with horizontal Venetian blind slats & warm golden floor sunbeam. */
function IsoBlindsWindow({ gx, gy, side }: { gx: number; gy: number; side: 'left' | 'right' }) {
  const frame: [number, number, number][] =
    side === 'right'
      ? [
          [gx, gy + 0.02, 0.72],
          [gx + 1.4, gy + 0.02, 0.72],
          [gx + 1.4, gy + 0.02, 1.66],
          [gx, gy + 0.02, 1.66],
        ]
      : [
          [gx + 0.02, gy, 0.72],
          [gx + 0.02, gy + 1.4, 0.72],
          [gx + 0.02, gy + 1.4, 1.66],
          [gx + 0.02, gy, 1.66],
        ];
  const beam: [number, number, number][] =
    side === 'right'
      ? [
          [gx, gy + 0.04, 0.02],
          [gx + 1.4, gy + 0.04, 0.02],
          [gx + 1.75, gy + 1.3, 0.02],
          [gx + 0.3, gy + 1.3, 0.02],
        ]
      : [
          [gx + 0.04, gy, 0.02],
          [gx + 0.04, gy + 1.4, 0.02],
          [gx + 1.3, gy + 1.75, 0.02],
          [gx + 1.3, gy + 0.3, 0.02],
        ];
  const slats = [1.48, 1.34, 1.2];
  return (
    <g aria-hidden="true">
      <polygon points={isoPoly(beam)} fill="var(--vo-sunbeam)" />
      <polygon points={isoPoly(frame)} fill="var(--vo-window-sky)" stroke="var(--vo-wood-dark)" strokeWidth="1.9" strokeLinejoin="round" />
      {slats.map((z) => {
        const s1 = isoPoint(frame[0]![0], frame[0]![1], z);
        const s2 = isoPoint(frame[1]![0], frame[1]![1], z);
        return <line key={z} x1={s1.x} y1={s1.y} x2={s2.x} y2={s2.y} stroke="var(--vo-wall-trim)" strokeWidth="1.15" opacity="0.7" />;
      })}
    </g>
  );
}

/** Floating wall decor (bookshelf with books + framed art + wall clock) straight from Candidate A. */
function IsoWallDecor({ gx, gy, side }: { gx: number; gy: number; side: 'left' | 'right' }) {
  if (side === 'left') {
    // Floating oak bookshelf with colorful books on the back-left wall
    const shelf: [number, number, number][] = [
      [gx + 0.02, gy, 1.15],
      [gx + 0.02, gy + 0.95, 1.15],
      [gx + 0.02, gy + 0.95, 1.24],
      [gx + 0.02, gy, 1.24],
    ];
    const b1 = isoPoint(gx + 0.05, gy + 0.25, 1.24);
    const b2 = isoPoint(gx + 0.05, gy + 0.52, 1.24);
    const b3 = isoPoint(gx + 0.05, gy + 0.72, 1.24);
    return (
      <g aria-hidden="true">
        <polygon points={isoPoly(shelf)} fill="var(--vo-wood)" stroke="var(--vo-ink)" strokeWidth="1.1" />
        <rect x={b1.x - 3} y={b1.y - 9} width="5" height="9" rx="1" fill="#d97757" stroke="var(--vo-ink)" strokeWidth="0.85" />
        <rect x={b2.x - 3} y={b2.y - 10} width="5" height="10" rx="1" fill="#6aa264" stroke="var(--vo-ink)" strokeWidth="0.85" />
        <rect x={b3.x - 3} y={b3.y - 8} width="5" height="8" rx="1" fill="#60a5fa" stroke="var(--vo-ink)" strokeWidth="0.85" />
      </g>
    );
  }
  // Framed minimalist art + small analog clock on back-right wall
  const art: [number, number, number][] = [
    [gx, gy + 0.02, 0.95],
    [gx + 0.55, gy + 0.02, 0.95],
    [gx + 0.55, gy + 0.02, 1.5],
    [gx, gy + 0.02, 1.5],
  ];
  const clockPos = isoPoint(gx + 0.95, gy + 0.03, 1.38);
  return (
    <g aria-hidden="true">
      <polygon points={isoPoly(art)} fill="#f6ecdc" stroke="var(--vo-wood-dark)" strokeWidth="1.6" strokeLinejoin="round" />
      <circle cx={clockPos.x} cy={clockPos.y} r="5.5" fill="#fffef9" stroke="var(--vo-wood-dark)" strokeWidth="1.4" />
      <path
        d={`M${clockPos.x},${clockPos.y} L${clockPos.x},${clockPos.y - 3} M${clockPos.x},${clockPos.y} L${clockPos.x + 2.5},${clockPos.y + 1}`}
        stroke="var(--vo-ink)"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
    </g>
  );
}

/**
 * Candidate A signature oak-framed translucent glass partition with vertical wood mullions,
 * crisp white diagonal glass reflections, and an open doorway bay.
 */
function IsoGlassPartition({
  x1,
  y1,
  x2,
  y2,
  height = 1.3,
  glassGradId,
  withDoorway = true,
}: {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  height?: number;
  glassGradId: string;
  withDoorway?: boolean;
}) {
  const bays = withDoorway ? [0, 0.34, 0.66, 1] : [0, 0.5, 1];
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const bStart = isoPoint(x1, y1, 0);
  const bEnd = isoPoint(x2, y2, 0);
  const tStart = isoPoint(x1, y1, height);
  const tEnd = isoPoint(x2, y2, height);

  return (
    <g aria-hidden="true" pointerEvents="none">
      {bays.slice(0, -1).map((tA, idx) => {
        const tB = bays[idx + 1]!;
        // Leave the middle bay open as a walkable glass-framed doorway
        if (withDoorway && idx === 1) return null;
        const px1 = lerp(x1, x2, tA);
        const py1 = lerp(y1, y2, tA);
        const px2 = lerp(x1, x2, tB);
        const py2 = lerp(y1, y2, tB);
        const s1 = isoPoint(lerp(px1, px2, 0.25), lerp(py1, py2, 0.25), height * 0.78);
        const s2 = isoPoint(lerp(px1, px2, 0.62), lerp(py1, py2, 0.62), height * 0.32);
        return (
          <g key={`bay-${idx}`}>
            <polygon
              points={isoPoly([
                [px1, py1, 0.08],
                [px2, py2, 0.08],
                [px2, py2, height - 0.04],
                [px1, py1, height - 0.04],
              ])}
              fill={`url(#${glassGradId})`}
            />
            {/* Crisp Candidate A diagonal white glass sheen streak */}
            <line x1={s1.x} y1={s1.y} x2={s2.x} y2={s2.y} stroke="#ffffff" strokeOpacity="0.45" strokeWidth="1.6" strokeLinecap="round" />
          </g>
        );
      })}
      {/* Oak bottom sill (interrupted at doorway) */}
      {withDoorway ? (
        <>
          <line
            x1={bStart.x}
            y1={bStart.y}
            x2={isoPoint(lerp(x1, x2, 0.34), lerp(y1, y2, 0.34), 0).x}
            y2={isoPoint(lerp(x1, x2, 0.34), lerp(y1, y2, 0.34), 0).y}
            stroke="var(--vo-wood)"
            strokeWidth="3.2"
            strokeLinecap="round"
          />
          <line
            x1={isoPoint(lerp(x1, x2, 0.66), lerp(y1, y2, 0.66), 0).x}
            y1={isoPoint(lerp(x1, x2, 0.66), lerp(y1, y2, 0.66), 0).y}
            x2={bEnd.x}
            y2={bEnd.y}
            stroke="var(--vo-wood)"
            strokeWidth="3.2"
            strokeLinecap="round"
          />
        </>
      ) : (
        <line x1={bStart.x} y1={bStart.y} x2={bEnd.x} y2={bEnd.y} stroke="var(--vo-wood)" strokeWidth="3.2" strokeLinecap="round" />
      )}
      {/* Continuous oak header transom & vertical mullions */}
      <line x1={tStart.x} y1={tStart.y} x2={tEnd.x} y2={tEnd.y} stroke="var(--vo-wood)" strokeWidth="3.4" strokeLinecap="round" />
      <line x1={tStart.x} y1={tStart.y} x2={tEnd.x} y2={tEnd.y} stroke="var(--vo-ink)" strokeWidth="0.9" strokeLinecap="round" />
      {bays.map((tVal, idx) => {
        const bp = isoPoint(lerp(x1, x2, tVal), lerp(y1, y2, tVal), 0);
        const tp = isoPoint(lerp(x1, x2, tVal), lerp(y1, y2, tVal), height);
        return (
          <g key={`mullion-${idx}`}>
            <line x1={bp.x} y1={bp.y} x2={tp.x} y2={tp.y} stroke="var(--vo-wood)" strokeWidth="3.2" strokeLinecap="round" />
            <line x1={bp.x} y1={bp.y} x2={tp.x} y2={tp.y} stroke="var(--vo-ink)" strokeWidth="0.85" strokeLinecap="round" />
          </g>
        );
      })}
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

/** Full-body illustrated mascot standing/strolling on an isometric floor tile. */
function IsoAgentCharacter({
  agent,
  gx,
  gy,
  motion,
  spriteSize,
  showAvatars,
  onInspect,
}: {
  agent: VirtualOfficeMember;
  gx: number;
  gy: number;
  motion: AgentStrollMotion;
  spriteSize: number;
  showAvatars: boolean;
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

        {/* Full-body cel-shaded mascot sprite + attached status badge */}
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

          {agent.state === 'working' && (
            <g transform={`translate(0, ${(-spriteSize - 2).toFixed(1)})`}>
              <circle cx="0" cy="0" r="5" fill="#4f83f1" stroke="#ffffff" strokeWidth="1.8" className="vo-working-dot" />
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
              <circle cx="0" cy="0" r="7" fill="#34a853" stroke="#ffffff" strokeWidth="1.7" />
              <path
                d="M-3,0.3 L-0.8,2.5 L3.4,-2.4"
                fill="none"
                stroke="#ffffff"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          )}
          {agent.state === 'error' && (
            <g transform={`translate(${(half * 0.36).toFixed(1)}, ${(-spriteSize + 10).toFixed(1)})`}>
              <circle cx="0" cy="0" r="7" fill="var(--danger)" stroke="#ffffff" strokeWidth="1.7" />
              <text x="0" y="3.3" textAnchor="middle" fill="#ffffff" fontSize="9.5" fontWeight="800">
                !
              </text>
            </g>
          )}
        </g>
      </g>
    </g>
  );
}

/** Topmost character nameplate pill rendered in the overlay layer — moves in 100% lockstep with the character. */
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
  const w = Math.max(44, pillWidth(display, 9.2, 8));
  const hasStroll = motion.strollSec > 0 && (Math.abs(motion.dx) > 0.5 || Math.abs(motion.dy) > 0.5);
  return (
    <g
      className={`vo-nameplate-node is-${agent.state}${hasStroll ? ' is-strolling' : ''}`}
      role="button"
      tabIndex={0}
      aria-label={`@${agent.name}`}
      transform={`translate(${pos.x.toFixed(1)}, ${(pos.y + 11).toFixed(1)})`}
      style={agentMotionStyle(motion)}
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
        <g className="vo-nameplate-bob">
          <rect
            x={-w / 2}
            y="-7.5"
            width={w}
            height="15"
            rx="7.5"
            fill="var(--vo-plate-bg)"
            stroke={accent}
            strokeOpacity="0.58"
            strokeWidth="1.05"
          />
          <text x="0" y="3.3" textAnchor="middle" fontSize="9.2" fontWeight="600" fill="var(--text)" fontFamily="var(--font)">
            {display}
          </text>
        </g>
      </g>
    </g>
  );
}

/**
 * Cozy Candidate A Central Break Lounge Hub:
 * Cream cutaway low wall, marble-top espresso bar with espresso machine, drip coffee maker & mugs,
 * plush tufted sage-green sofa with pillows, tasseled woven rug, steaming coffee table, and monstera/snake plants.
 */
function IsoBreakLounge({
  lounge,
  showAvatars,
  onInspect,
}: {
  lounge: PositionedLounge;
  showAvatars: boolean;
  onInspect: (agent: VirtualOfficeMember) => void;
}) {
  const t = useT();
  const { gx, gy, gw, gd } = lounge;
  const rugCenter = isoPoint(gx + gw * 0.62, gy + gd * 0.56, 0);
  const mugSteam = isoPoint(gx + 3.0, gy + 2.25, 0.36);

  return (
    <g aria-label={t.office.breakLounge}>
      {/* Low cream cutaway nook wall behind the coffee bar & sofa (keeps 360° sightlines open) */}
      <IsoThickBackWalls gx={gx} gy={gy} gw={gw * 0.92} gd={gd * 0.45} wallH={1.15} />

      {/* Cream-countertop coffee bar along left edge */}
      <IsoBox
        gx={gx + 0.25}
        gy={gy + 0.55}
        gw={0.92}
        gd={2.15}
        gh={0.58}
        topFill="var(--vo-counter-top)"
        leftFill="var(--vo-wood)"
        rightFill="var(--vo-wood-dark)"
        strokeWidth={1.2}
      />
      {/* Espresso machine + drip coffee maker on counter */}
      <IsoBox
        gx={gx + 0.38}
        gy={gy + 0.72}
        gz={0.58}
        gw={0.48}
        gd={0.54}
        gh={0.48}
        topFill="#9ca3af"
        leftFill="#6b7280"
        rightFill="#4b5563"
        strokeWidth={1.1}
      />
      <IsoBox
        gx={gx + 0.42}
        gy={gy + 1.5}
        gz={0.58}
        gw={0.42}
        gd={0.4}
        gh={0.42}
        topFill="#374151"
        leftFill="#1f2937"
        rightFill="#111827"
        strokeWidth={1.05}
      />
      {/* White ceramic mugs lined up on the counter */}
      {[2.1, 2.34, 2.55].map((off, i) => {
        const mp = isoPoint(gx + 0.72, gy + off, 0.62);
        return (
          <rect
            key={`cmug-${i}`}
            x={mp.x - 2.5}
            y={mp.y - 4}
            width="4.5"
            height="4.5"
            rx="1.2"
            fill="#fffef9"
            stroke="var(--vo-ink)"
            strokeWidth="0.85"
          />
        );
      })}

      {/* Tasseled woven cream lounge rug */}
      <polygon
        points={isoPoly([
          [gx + 1.85, gy + 1.35, 0.02],
          [gx + 4.35, gy + 1.35, 0.02],
          [gx + 4.35, gy + 3.4, 0.02],
          [gx + 1.85, gy + 3.4, 0.02],
        ])}
        fill="var(--vo-rug)"
        stroke="var(--vo-rug-edge)"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      {/* Plush tufted sage-green 3-seater sofa with arms & cream pillows */}
      <IsoBox
        gx={gx + 2.2}
        gy={gy + 0.58}
        gw={2.05}
        gd={0.82}
        gh={0.34}
        topFill="var(--vo-sofa-hi)"
        leftFill="var(--vo-sofa)"
        rightFill="var(--vo-sofa-shade)"
        strokeWidth={1.2}
      />
      <IsoBox
        gx={gx + 2.2}
        gy={gy + 0.42}
        gz={0.34}
        gw={2.05}
        gd={0.26}
        gh={0.44}
        topFill="var(--vo-sofa-hi)"
        leftFill="var(--vo-sofa)"
        rightFill="var(--vo-sofa-shade)"
        strokeWidth={1.15}
      />
      {/* Sofa armrests */}
      <IsoBox
        gx={gx + 2.12}
        gy={gy + 0.5}
        gz={0.24}
        gw={0.22}
        gd={0.9}
        gh={0.26}
        topFill="var(--vo-sofa-hi)"
        leftFill="var(--vo-sofa)"
        rightFill="var(--vo-sofa-shade)"
        strokeWidth={1.05}
      />
      <IsoBox
        gx={gx + 4.14}
        gy={gy + 0.5}
        gz={0.24}
        gw={0.22}
        gd={0.9}
        gh={0.26}
        topFill="var(--vo-sofa-hi)"
        leftFill="var(--vo-sofa)"
        rightFill="var(--vo-sofa-shade)"
        strokeWidth={1.05}
      />
      {/* Cream throw pillows */}
      <IsoBox
        gx={gx + 2.42}
        gy={gy + 0.68}
        gz={0.34}
        gw={0.32}
        gd={0.18}
        gh={0.26}
        topFill="var(--vo-pillow)"
        leftFill="var(--vo-pillow)"
        rightFill="var(--vo-rug-edge)"
        strokeWidth={0.9}
      />
      <IsoBox
        gx={gx + 3.68}
        gy={gy + 0.68}
        gz={0.34}
        gw={0.32}
        gd={0.18}
        gh={0.26}
        topFill="var(--vo-pillow)"
        leftFill="var(--vo-pillow)"
        rightFill="var(--vo-rug-edge)"
        strokeWidth={0.9}
      />

      {/* Cozy oak coffee table + steaming ceramic mug */}
      <ellipse cx={rugCenter.x} cy={rugCenter.y + 4} rx="22" ry="10" fill="var(--vo-shadow)" />
      <IsoBox
        gx={gx + 2.48}
        gy={gy + 1.98}
        gw={1.25}
        gd={0.72}
        gh={0.26}
        topFill="var(--vo-wood-light)"
        leftFill="var(--vo-wood)"
        rightFill="var(--vo-wood-dark)"
        strokeWidth={1.15}
      />
      <rect x={mugSteam.x - 3} y={mugSteam.y - 4} width="5" height="5" rx="1.4" fill="#fffef9" stroke="var(--vo-ink)" strokeWidth="0.9" />
      <path
        d={`M${mugSteam.x - 1},${mugSteam.y - 6} Q${mugSteam.x + 1.5},${mugSteam.y - 10} ${mugSteam.x - 1},${mugSteam.y - 14}`}
        fill="none"
        stroke="var(--vo-ink-soft)"
        strokeWidth="1.2"
        strokeLinecap="round"
        className="vo-steam"
      />

      {/* Lush monstera & snake plants framing the lounge */}
      <IsoPlant gx={gx + 1.65} gy={gy + 0.56} scale={1.0} kind="monstera" />
      <IsoPlant gx={gx + gw - 0.45} gy={gy + 1.5} scale={0.95} kind="snake" />
      <IsoPlant gx={gx + 1.45} gy={gy + gd - 0.5} scale={0.9} kind="monstera" />

      {/* Idle mascot guests strolling & unwinding in the Break Lounge */}
      {lounge.guests.map((g) => (
        <IsoAgentCharacter
          key={`lounge-${g.agent.id}-${g.agent.name}`}
          agent={g.agent}
          gx={g.gx}
          gy={g.gy}
          motion={g.motion}
          spriteSize={48}
          showAvatars={showAvatars}
          onInspect={onInspect}
        />
      ))}
    </g>
  );
}

/**
 * Shared 2.5D Hand-Drawn Isometric Virtual Office Renderer (Candidate A).
 * Renders Unified HQ (`all`), Project Suite (`project`), Group Wing (`group`),
 * and Single Conversation Studio (`conversation`) using the exact same architectural cutaway style.
 */
export function VirtualOfficeStage({
  sliced,
  providers,
  selectedRoomId,
  onSelectRoom,
  onOpenRoom,
  onEnterZone,
  onEnterMacro,
  variant = 'full',
  emptyMessage,
}: VirtualOfficeStageProps) {
  const t = useT();
  const uid = useId().replace(/:/g, '');
  const showAvatars = useMemberAvatars();
  const openProfile = useOpenMemberProfile();

  const layout = useMemo(() => layoutIsometricCampus(sliced), [sliced]);
  const vb = layout.viewBox;
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    captured: boolean;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);

  // Auto-fit zoom & pan whenever the viewed scope, filter, or visible subset changes.
  const scopeKey = useMemo(() => {
    const s = sliced.scope;
    const base =
      s.kind === 'all'
        ? 'all'
        : s.kind === 'macro'
          ? `macro:${s.macro}`
          : s.kind === 'conversation'
            ? `conv:${s.convId}`
            : `${s.kind}:${s.groupId}`;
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

  // Non-passive wheel listener so zoom cleanly prevents browser page scroll & pinch-zoom.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey && variant !== 'full') return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 0.91;
      setZoom((z) => clampZoom(z * factor));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [variant]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    // Allow dragging even when starting over a room floor; only skip explicit interactive pills/buttons/mascots.
    if (
      (e.target as HTMLElement).closest(
        'button, .vo-agent-node, .vo-nameplate-node, .vo-room-plate, .vo-zone-label-group, .vo-macro-banner-btn',
      )
    )
      return;
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
      captured: false,
      moved: false,
    };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const dxPx = e.clientX - d.startX;
    const dyPx = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dxPx, dyPx) > 4) {
      d.moved = true;
      d.captured = true;
      setPanning(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }
    if (!d.moved) return;
    // Convert CSS pixel drag delta into SVG viewBox units so panning matches cursor 1:1 at every screen size.
    const rect = e.currentTarget.getBoundingClientRect();
    const scale = rect.width > 0 && rect.height > 0 ? Math.max(vb.width / rect.width, vb.height / rect.height) : 1;
    setPan({ x: d.origX + dxPx * scale, y: d.origY + dyPx * scale });
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    if (d.moved) {
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    }
    if (d.captured) {
      setPanning(false);
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* capture already released */
      }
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

  const floorPlankId = `vo-oak-planks-${uid}`;
  const glassGradId = `vo-glass-${uid}`;
  const isSingleRoom = sliced.scope.kind === 'conversation';
  const spriteSize = isSingleRoom ? 70 : 54;

  // When a status filter is active and matches zero rooms, show the clean filtered-empty state.
  const hasContent =
    sliced.filter !== 'all'
      ? sliced.summary.totalRooms > 0
      : layout.macroSpaces.length > 0 || layout.zones.some((z) => z.rooms.length > 0 || sliced.scope.kind !== 'conversation');

  const handleRoomSelect = (room: VirtualOfficeRoom) => {
    if (suppressClickRef.current) return;
    onSelectRoom?.(room);
  };

  const renderRoom = (pr: PositionedRoom) => {
    const { room, gx, gy, gw, gd, furnishing, seats } = pr;
    const isSelected = selectedRoomId === room.id;
    const isWorking = room.running;
    const isNeedsUser = room.state === 'needs-user';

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

    const sortedSeats = [...seats].sort((a, b) => a.gx + a.gy - (b.gx + b.gy));

    return (
      <g
        key={room.id}
        className={`vo-room-group${isSelected ? ' is-selected' : ''}${isNeedsUser ? ' is-needs-user' : ''}`}
        role="button"
        tabIndex={0}
        aria-label={`${room.title} (${t.office.memberCount(room.agents.length)})`}
        onClick={() => handleRoomSelect(room)}
        onDoubleClick={() => onOpenRoom?.(room)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectRoom?.(room);
          }
        }}
      >
        <title>{room.title}</title>

        {/* Subtle interactive sub-room floor boundary */}
        <polygon
          className="vo-room-floor-hit"
          points={isoPoly([
            [gx, gy, 0.02],
            [gx + gw, gy, 0.02],
            [gx + gw, gy + gd, 0.02],
            [gx, gy + gd, 0.02],
          ])}
          fill={isNeedsUser ? 'rgba(229, 131, 38, 0.09)' : isWorking ? 'rgba(59, 130, 246, 0.06)' : 'rgba(255, 255, 255, 0.01)'}
          stroke="var(--vo-ink-soft)"
          strokeWidth="1.05"
          strokeLinejoin="round"
        />

        {/* Candidate A interior furniture matching room mode & role */}
        {furnishing === 'roundtable' ? (
          <>
            <IsoRollingWhiteboard gx={gx + gw * 0.2} gy={gy} onRightWall />
            <IsoRoundTable gx={gx + gw * 0.52} gy={gy + gd * 0.54} active={isWorking} />
            <IsoPlant gx={gx + gw - 0.42} gy={gy + 0.45} scale={isSingleRoom ? 1.05 : 0.78} kind="monstera" />
          </>
        ) : furnishing === 'studio' ? (
          <>
            <IsoRollingWhiteboard gx={gx} gy={gy + gd * 0.14} />
            <IsoWorkstation gx={gx + gw * 0.16} gy={gy + gd * 0.14} active={isWorking} dual />
            <IsoWorkstation gx={gx + gw * 0.52} gy={gy + gd * 0.48} active={isWorking} dual={false} />
            <IsoPlant gx={gx + gw - 0.4} gy={gy + 0.45} scale={isSingleRoom ? 1.05 : 0.78} kind="snake" />
          </>
        ) : (
          <>
            <IsoRollingWhiteboard gx={gx + gw * 0.16} gy={gy} onRightWall />
            <IsoWorkstation gx={gx + gw * 0.36} gy={gy + gd * 0.34} active={isWorking} dual />
            <IsoPlant gx={gx + 0.42} gy={gy + gd - 0.42} scale={isSingleRoom ? 1.05 : 0.78} kind="monstera" />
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

        {/* Mascot characters in back-to-front painter's order */}
        {sortedSeats.map((s) => (
          <IsoAgentCharacter
            key={s.agent.id}
            agent={s.agent}
            gx={s.gx}
            gy={s.gy}
            motion={s.motion}
            spriteSize={spriteSize}
            showAvatars={showAvatars}
            onInspect={inspectAgent}
          />
        ))}

        {/* Candidate A oak-framed glass partitions with mullions & open doorway */}
        <IsoGlassPartition
          x1={gx}
          y1={gy + gd}
          x2={gx + gw}
          y2={gy + gd}
          height={isSingleRoom ? 1.38 : 1.15}
          glassGradId={glassGradId}
          withDoorway
        />
        <IsoGlassPartition
          x1={gx + gw}
          y1={gy}
          x2={gx + gw}
          y2={gy + gd}
          height={isSingleRoom ? 1.38 : 1.15}
          glassGradId={glassGradId}
          withDoorway={false}
        />
      </g>
    );
  };

  /** Topmost overlay labels for a room — guaranteed never occluded by walls, glass, or characters. */
  const renderRoomOverlay = (pr: PositionedRoom) => {
    const { room, gx, gy, gw, gd, seats } = pr;
    const isSelected = selectedRoomId === room.id;
    const isWorking = room.running;
    const isNeedsUser = room.state === 'needs-user';
    const platePos = isoPoint(gx + gw * 0.5, gy + gd + 0.14, 0);
    const pillPos = isoPoint(gx + gw * 0.5, gy + gd * 0.24, 2.05);
    const roomTitleText = trimLabel(room.title, isSingleRoom ? 26 : 14);
    const plateW = Math.max(82, pillWidth(roomTitleText, 10.2, 15) + 10);
    const statusFill =
      room.state === 'needs-user'
        ? 'var(--vo-warn-pill-bg)'
        : room.state === 'working'
          ? '#4f83f1'
          : room.state === 'error'
            ? 'var(--danger)'
            : room.state === 'done'
              ? '#34a853'
              : 'var(--muted)';
    const attentionLabel = room.attention ? trimLabel(t.office.attention[room.attention], 12) : t.office.needsDecision;
    const attentionW = Math.max(82, pillWidth(attentionLabel, 10.5, 13));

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
              height="23"
              rx="11.5"
              fill="var(--vo-warn-pill-bg)"
              stroke="#ffffff"
              strokeWidth="1.6"
            />
            <text x="0" y="3" textAnchor="middle" fontSize="10.5" fontWeight="700" fill="var(--vo-warn-pill-fg)" fontFamily="var(--font)">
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
            y="-10"
            width={plateW}
            height="20"
            rx="10"
            fill="var(--vo-plate-bg)"
            stroke={isSelected ? 'var(--info)' : isNeedsUser ? 'var(--vo-warn-pill-bg)' : 'var(--vo-plate-border)'}
            strokeWidth={isSelected || isNeedsUser ? 1.5 : 1.05}
          />
          <circle cx={-plateW / 2 + 11.5} cy="0" r="3.5" fill={statusFill} className={isWorking ? 'vo-working-dot' : undefined} />
          <text x={-plateW / 2 + 20} y="3.6" fontSize="10.2" fontWeight="600" fill="var(--text)" fontFamily="var(--font)">
            {roomTitleText}
          </text>
        </g>
      </g>
    );
  };

  const renderZone = (pz: PositionedZone) => {
    const { zone, gx, gy, gw, gd, rooms } = pz;
    const wallH = isSingleRoom ? 2.1 : 1.85;
    const isStandaloneSubset = layout.macroSpaces.length === 0;

    return (
      <g key={zone.id} aria-label={zoneTitle(zone)}>
        {/* In subset views (no macro deck beneath), draw the zone's own architectural drop shadow & beveled oak slab */}
        {isStandaloneSubset && (
          <>
            <polygon
              points={isoPoly([
                [gx + 0.14, gy + 0.24, -0.34],
                [gx + gw + 0.14, gy + 0.24, -0.34],
                [gx + gw + 0.14, gy + gd + 0.24, -0.34],
                [gx + 0.14, gy + gd + 0.24, -0.34],
              ])}
              fill="var(--vo-floor-shadow)"
            />
            <IsoBox
              gx={gx}
              gy={gy}
              gz={-0.3}
              gw={gw}
              gd={gd}
              gh={0.3}
              topFill={`url(#${floorPlankId})`}
              leftFill="var(--vo-slab-left)"
              rightFill="var(--vo-slab-right)"
              strokeWidth={1.5}
            />
          </>
        )}

        {/* Thick cream cutaway architectural back walls */}
        <IsoThickBackWalls gx={gx} gy={gy} gw={gw} gd={gd} wallH={wallH} />

        {/* Candidate A wall windows with blinds & cozy floating shelves / art / clock */}
        {gw >= 4.2 && <IsoBlindsWindow gx={gx + gw * 0.56} gy={gy} side="right" />}
        {gw >= 4.2 && <IsoWallDecor gx={gx + gw * 0.18} gy={gy} side="right" />}
        {gd >= 4.2 && <IsoWallDecor gx={gx} gy={gy + gd * 0.18} side="left" />}
        {gd >= 4.5 && <IsoBlindsWindow gx={gx} gy={gy + gd * 0.55} side="left" />}

        {/* Nested conversation rooms inside this zone */}
        {rooms.length > 0 ? (
          rooms.map(renderRoom)
        ) : (
          <g>
            <IsoPlant gx={gx + gw * 0.5} gy={gy + gd * 0.45} scale={1.1} kind="monstera" />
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

  /** Topmost zone header pill — refined Candidate A architectural label. */
  const renderZoneHeaderOverlay = (pz: PositionedZone, hideStandaloneHeader: boolean) => {
    const { zone, gx, gy } = pz;
    if (hideStandaloneHeader && zone.kind === 'other') return null;
    const wallH = isSingleRoom ? 2.1 : 1.85;
    const labelPt = isoPoint(gx, gy, wallH + 0.62);
    const labelStr = `${zoneTag(zone)}${zone.kind !== 'other' ? ` · ${trimLabel(zoneTitle(zone), 16)}` : ''}`;
    const labelW = Math.max(106, pillWidth(labelStr, 11.2, 14));
    const canDrillZone = Boolean(onEnterZone && (sliced.scope.kind === 'all' || sliced.scope.kind === 'macro') && zone.kind !== 'other');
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
          y="-11.5"
          width={labelW}
          height="23"
          rx="11.5"
          fill="var(--vo-plate-bg)"
          stroke={zone.needsUserCount > 0 ? 'var(--vo-warn-pill-bg)' : 'var(--vo-plate-border)'}
          strokeWidth={zone.needsUserCount > 0 ? 1.5 : 1.05}
        />
        <text x="0" y="3.8" textAnchor="middle" fontSize="11.2" fontWeight="600" fill="var(--vo-arch-title)" fontFamily="var(--font)">
          {labelStr}
        </text>
      </g>
    );
  };

  /** Render one interlocking macro-space wing: flush honey-oak beveled slab + zones inside (no boxy neon carpet). */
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
        {/* Soft diorama drop shadow under this wing's cutaway slab */}
        <polygon
          points={isoPoly([
            [gx + 0.16, gy + 0.28, -0.38],
            [gx + gw + 0.16, gy + 0.28, -0.38],
            [gx + gw + 0.16, gy + gd + 0.28, -0.38],
            [gx + 0.16, gy + gd + 0.28, -0.38],
          ])}
          fill="var(--vo-floor-shadow)"
        />
        {/* Beveled honey-oak cutaway floor slab matching Candidate A */}
        <IsoBox
          gx={gx}
          gy={gy}
          gz={-0.34}
          gw={gw}
          gd={gd}
          gh={0.34}
          topFill={`url(#${floorPlankId})`}
          leftFill="var(--vo-slab-left)"
          rightFill="var(--vo-slab-right)"
          strokeWidth={1.55}
        />

        {zones.length > 0 ? (
          zones.map(renderZone)
        ) : (
          <g>
            <IsoThickBackWalls gx={gx + 0.4} gy={gy + 0.4} gw={gw - 0.8} gd={gd - 0.8} wallH={1.55} />
            <IsoPlant gx={gx + gw * 0.5} gy={gy + gd * 0.38} scale={1.05} kind="monstera" />
            <text x={centerPt.x} y={centerPt.y + 18} textAnchor="middle" fontSize="11.5" fill="var(--muted)" fontFamily="var(--font)">
              {emptyText}
            </text>
          </g>
        )}
      </g>
    );
  };

  /** Clean Candidate A architectural title callout for each macro-space wing. */
  const renderMacroBannerOverlay = (ms: PositionedMacroSpace) => {
    const { kind, gx, gy, gw, gd, zones } = ms;
    const heading =
      kind === 'projects'
        ? `${t.office.macroProjects} · ${t.office.projectCount(zones.length)}`
        : kind === 'groups'
          ? `${t.office.macroGroups} · ${t.office.groupCount(zones.length)}`
          : `${t.office.macroStandalone} · ${t.office.zoneCount(zones.reduce((n, z) => n + z.rooms.length, 0))}`;
    const canDrillMacro = Boolean(onEnterMacro && sliced.scope.kind === 'all');
    const displayLabel = canDrillMacro ? `${heading} ›` : heading;
    const bannerW = Math.max(138, pillWidth(displayLabel, 12.8, 18));
    const bannerPt =
      sliced.scope.kind === 'macro'
        ? isoPoint(gx + gw * 0.5, gy - 0.65, 4.1)
        : kind === 'standalone'
          ? isoPoint(gx + gw * 0.65, gy + gd + 2.25, 0)
          : kind === 'groups'
            ? isoPoint(gx + gw * 0.5, gy - 0.65, 4.1)
            : isoPoint(gx + gw * 0.25, gy - 0.65, 4.85);
    return (
      <g
        key={`lbl-macro-${kind}`}
        className={canDrillMacro ? `vo-macro-banner-btn is-${kind}` : undefined}
        transform={`translate(${bannerPt.x.toFixed(1)}, ${bannerPt.y.toFixed(1)})`}
        pointerEvents={canDrillMacro ? 'auto' : 'none'}
        role={canDrillMacro ? 'button' : undefined}
        tabIndex={canDrillMacro ? 0 : undefined}
        aria-label={canDrillMacro ? `${t.office.enterZone}: ${heading}` : undefined}
        onClick={
          canDrillMacro
            ? (e) => {
                if (suppressClickRef.current) return;
                e.stopPropagation();
                onEnterMacro?.(kind);
              }
            : undefined
        }
        onKeyDown={
          canDrillMacro
            ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  onEnterMacro?.(kind);
                }
              }
            : undefined
        }
      >
        {canDrillMacro && (
          <rect
            className="vo-macro-pill"
            x={-bannerW / 2}
            y="-14"
            width={bannerW}
            height="28"
            rx="14"
            fill="var(--vo-plate-bg)"
            stroke="var(--vo-plate-border)"
            strokeWidth="1.2"
          />
        )}
        <text
          x="0"
          y="4.2"
          textAnchor="middle"
          fontSize="12.8"
          fontWeight="700"
          letterSpacing="0.02em"
          fill="var(--vo-arch-title)"
          stroke={canDrillMacro ? undefined : 'var(--vo-canvas-bg)'}
          strokeWidth={canDrillMacro ? undefined : '4'}
          paintOrder={canDrillMacro ? undefined : 'stroke'}
          fontFamily="var(--font)"
        >
          {displayLabel}
        </text>
      </g>
    );
  };

  // SVG-native centered zoom + pan transform (100% consistent across Chromium, Safari, and Firefox).
  const cx = vb.minX + vb.width / 2;
  const cy = vb.minY + vb.height / 2;
  const stageTransform = `translate(${(cx + pan.x).toFixed(1)}, ${(cy + pan.y).toFixed(1)}) scale(${zoom.toFixed(3)}) translate(${(-cx).toFixed(1)}, ${(-cy).toFixed(1)})`;

  return (
    <div className={`vo-stage-shell${variant === 'embedded' ? ' is-embedded' : variant === 'compact' ? ' is-compact' : ''}`}>
      {!hasContent ? (
        <div className="vo-empty">
          <p>{emptyMessage ?? t.office.empty}</p>
        </div>
      ) : (
        <>
          <div
            ref={viewportRef}
            className={`vo-stage-viewport${panning ? ' is-panning' : ''}`}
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
                {/* Authentic Candidate A 30° parallel honey-oak wood floorboards (no diamond crosshatch) */}
                <pattern id={floorPlankId} width="56" height="16" patternUnits="userSpaceOnUse" patternTransform="rotate(26.565)">
                  <rect width="56" height="8" fill="var(--vo-floor-base)" />
                  <rect y="8" width="56" height="8" fill="var(--vo-floor-plank-alt)" />
                  <line x1="0" y1="0" x2="56" y2="0" stroke="var(--vo-floor-seam)" strokeWidth="0.75" />
                  <line x1="0" y1="8" x2="56" y2="8" stroke="var(--vo-floor-seam)" strokeWidth="0.75" />
                  <line x1="18" y1="0" x2="18" y2="8" stroke="var(--vo-floor-seam)" strokeWidth="0.7" opacity="0.75" />
                  <line x1="44" y1="8" x2="44" y2="16" stroke="var(--vo-floor-seam)" strokeWidth="0.7" opacity="0.75" />
                </pattern>
                <linearGradient id={glassGradId} x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="var(--vo-glass-sheen)" />
                  <stop offset="48%" stopColor="var(--vo-glass)" />
                  <stop offset="100%" stopColor="var(--vo-glass)" stopOpacity="0.18" />
                </linearGradient>
              </defs>

              <g transform={stageTransform}>
                {/* Interlocking central honey-oak hallway hub + flush oak bridges connecting all 3 wings */}
                {layout.deck && (
                  <g className="vo-campus-deck" aria-hidden="true" pointerEvents="none">
                    {/* Ambient floor shadow under the central hub & hallway bridges */}
                    <polygon
                      points={isoPoly([
                        [layout.deck.gx + 0.16, layout.deck.gy + 0.28, -0.38],
                        [layout.deck.gx + layout.deck.gw + 0.16, layout.deck.gy + 0.28, -0.38],
                        [layout.deck.gx + layout.deck.gw + 0.16, layout.deck.gy + layout.deck.gd + 0.28, -0.38],
                        [layout.deck.gx + 0.16, layout.deck.gy + layout.deck.gd + 0.28, -0.38],
                      ])}
                      fill="var(--vo-floor-shadow)"
                    />
                    {layout.deck.corridors.map((c, idx) => (
                      <polygon
                        key={`cor-sh-${idx}`}
                        points={isoPoly([
                          [c.gx + 0.16, c.gy + 0.28, -0.38],
                          [c.gx + c.gw + 0.16, c.gy + 0.28, -0.38],
                          [c.gx + c.gw + 0.16, c.gy + c.gd + 0.28, -0.38],
                          [c.gx + 0.16, c.gy + c.gd + 0.28, -0.38],
                        ])}
                        fill="var(--vo-floor-shadow)"
                      />
                    ))}
                    {/* Flush honey-oak hallway bridges */}
                    {layout.deck.corridors.map((c, idx) => (
                      <IsoBox
                        key={`cor-${idx}`}
                        gx={c.gx}
                        gy={c.gy}
                        gz={-0.34}
                        gw={c.gw}
                        gd={c.gd}
                        gh={0.34}
                        topFill={`url(#${floorPlankId})`}
                        leftFill="var(--vo-slab-left)"
                        rightFill="var(--vo-slab-right)"
                        stroke="var(--vo-ink)"
                        strokeWidth={1.3}
                      />
                    ))}
                    {/* Central Break Lounge honey-oak hub slab */}
                    <IsoBox
                      gx={layout.deck.gx}
                      gy={layout.deck.gy}
                      gz={-0.34}
                      gw={layout.deck.gw}
                      gd={layout.deck.gd}
                      gh={0.34}
                      topFill={`url(#${floorPlankId})`}
                      leftFill="var(--vo-slab-left)"
                      rightFill="var(--vo-slab-right)"
                      stroke="var(--vo-ink)"
                      strokeWidth={1.55}
                    />
                    {/* Seamless plank overlay uniting hub & hallway joints */}
                    {layout.deck.corridors.map((c, idx) => (
                      <polygon
                        key={`cor-top-${idx}`}
                        points={isoPoly([
                          [c.gx - 0.04, c.gy + 0.04, 0.005],
                          [c.gx + c.gw + 0.04, c.gy + 0.04, 0.005],
                          [c.gx + c.gw + 0.04, c.gy + c.gd - 0.04, 0.005],
                          [c.gx - 0.04, c.gy + c.gd - 0.04, 0.005],
                        ])}
                        fill={`url(#${floorPlankId})`}
                      />
                    ))}
                  </g>
                )}

                {/* Render in strict back-to-front painter's order with Central Break Lounge at (0, 0) */}
                {layout.macroSpaces.length > 0 ? (
                  <>
                    {layout.macroSpaces.filter((m) => m.gx + m.gy < 0).map(renderMacroSpace)}
                    {layout.lounge && <IsoBreakLounge lounge={layout.lounge} showAvatars={showAvatars} onInspect={inspectAgent} />}
                    {layout.macroSpaces.filter((m) => m.gx + m.gy >= 0).map(renderMacroSpace)}
                  </>
                ) : (
                  <>
                    {layout.zones.map(renderZone)}
                    {layout.lounge && <IsoBreakLounge lounge={layout.lounge} showAvatars={showAvatars} onInspect={inspectAgent} />}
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
                        const p = isoPoint(layout.lounge.gx + layout.lounge.gw * 0.55, layout.lounge.gy + layout.lounge.gd + 0.45, 0);
                        return (
                          <g transform={`translate(${p.x.toFixed(1)}, ${(p.y + 6).toFixed(1)})`} pointerEvents="none">
                            <text
                              x="0"
                              y="4"
                              textAnchor="middle"
                              fontSize="12.5"
                              fontWeight="700"
                              fill="var(--vo-arch-title)"
                              stroke="var(--vo-canvas-bg)"
                              strokeWidth="4"
                              paintOrder="stroke"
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
