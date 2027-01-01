import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { avatarSpeciesFor, avatarSrc, resolveAvatarOutfit } from '../../shared/avatar';
import type { ProviderStatus, VirtualOfficeMacroKind, VirtualOfficeMember, VirtualOfficeRoom } from '../../shared/types';
import {
  ISO_TILE_W,
  computeOfficeLod,
  isoPoint,
  isoPoly,
  layoutIsometricCampus,
  officeDragThresholdPx,
  officeMaxZoom,
  officePointerDownAction,
  officePointerReleaseOutcome,
  rectIntersects,
  shouldReleaseLostCapture,
  visibleSvgBounds,
  type AgentStrollMotion,
  type OfficeLod,
  type OfficePointerDevice,
  type OfficeStageGestureMode,
  type OfficeStageTarget,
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
  /** Optional floor identifier when rendered inside a multi-floor building; resets camera cleanly on floor switch without resetting on live 3s polls. */
  floorKey?: number | string;
  onSelectRoom?: (room: VirtualOfficeRoom) => void;
  onOpenRoom?: (room: VirtualOfficeRoom) => void;
  onEnterZone?: (zone: OfficeZone) => void;
  onEnterMacro?: (macro: VirtualOfficeMacroKind) => void;
  variant?: 'full' | 'embedded' | 'compact';
  emptyMessage?: string;
}

const MIN_ZOOM = 0.5;

function clampZoom(z: number, maxZoom: number): number {
  return Math.min(maxZoom, Math.max(MIN_ZOOM, Math.round(z * 100) / 100));
}

interface StageCamera {
  zoom: number;
  panX: number;
  panY: number;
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

/** Simplified oak workstation used at medium LOD (6 nodes instead of 32). */
function IsoMediumWorkstation({ gx, gy, active }: { gx: number; gy: number; active: boolean }) {
  const monBase = isoPoint(gx + 0.58, gy + 0.36, 0.52);
  return (
    <g aria-hidden="true">
      <IsoBox
        gx={gx}
        gy={gy}
        gz={0.38}
        gw={1.24}
        gd={0.68}
        gh={0.14}
        topFill="var(--vo-wood-light)"
        leftFill="var(--vo-wood)"
        rightFill="var(--vo-wood-dark)"
        strokeWidth={1.1}
      />
      <polygon
        points={`${(monBase.x - 10).toFixed(1)},${(monBase.y - 17).toFixed(1)} ${(monBase.x + 8).toFixed(1)},${(monBase.y - 12).toFixed(1)} ${(monBase.x + 8).toFixed(1)},${(monBase.y - 3).toFixed(1)} ${(monBase.x - 10).toFixed(1)},${(monBase.y - 8).toFixed(1)}`}
        fill={active ? 'var(--vo-monitor-on)' : 'var(--vo-monitor-off)'}
        stroke="var(--vo-monitor-frame)"
        strokeWidth="1.4"
      />
    </g>
  );
}

/** Simplified round meeting table used at medium LOD (3 nodes instead of 22). */
function IsoMediumRoundTable({ gx, gy, active }: { gx: number; gy: number; active: boolean }) {
  const c = isoPoint(gx, gy, 0);
  const top = isoPoint(gx, gy, 0.45);
  return (
    <g aria-hidden="true">
      <ellipse cx={c.x} cy={c.y + 2} rx="38" ry="19" fill="var(--vo-rug)" stroke="var(--vo-rug-edge)" strokeWidth="1.1" />
      <ellipse cx={top.x} cy={top.y} rx="22" ry="11" fill="var(--vo-wood-light)" stroke="var(--vo-ink)" strokeWidth="1.15" />
      {active && <circle cx={top.x + 6} cy={top.y} r="3.5" fill="var(--vo-monitor-on)" stroke="var(--vo-ink)" strokeWidth="0.8" />}
    </g>
  );
}

/** Simplified glass partition used at medium LOD (4 nodes instead of 23). */
function IsoMediumGlassPartition({
  x1,
  y1,
  x2,
  y2,
  height = 1.15,
  glassGradId,
}: {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  height?: number;
  glassGradId: string;
}) {
  const bStart = isoPoint(x1, y1, 0);
  const bEnd = isoPoint(x2, y2, 0);
  const tStart = isoPoint(x1, y1, height);
  const tEnd = isoPoint(x2, y2, height);
  return (
    <g aria-hidden="true" pointerEvents="none">
      <polygon
        points={`${bStart.x.toFixed(1)},${bStart.y.toFixed(1)} ${bEnd.x.toFixed(1)},${bEnd.y.toFixed(1)} ${tEnd.x.toFixed(1)},${tEnd.y.toFixed(1)} ${tStart.x.toFixed(1)},${tStart.y.toFixed(1)}`}
        fill={`url(#${glassGradId})`}
        opacity="0.72"
      />
      <line x1={bStart.x} y1={bStart.y} x2={bEnd.x} y2={bEnd.y} stroke="var(--vo-wood)" strokeWidth="2.6" strokeLinecap="round" />
      <line x1={tStart.x} y1={tStart.y} x2={tEnd.x} y2={tEnd.y} stroke="var(--vo-wood)" strokeWidth="2.8" strokeLinecap="round" />
    </g>
  );
}

interface IsoRoomItemProps {
  pr: PositionedRoom;
  lod: OfficeLod;
  isSelected: boolean;
  isSingleRoom: boolean;
  spriteSize: number;
  showAvatars: boolean;
  glassGradId: string;
  memberCountLabel: string;
  onSelect: (room: VirtualOfficeRoom) => void;
  onOpen?: (room: VirtualOfficeRoom) => void;
  onInspect: (agent: VirtualOfficeMember) => void;
}

/** Memoized isometric room renderer adapting cleanly across `overview`, `medium`, and `full` LOD. */
const IsoRoomItem = memo(function IsoRoomItem({
  pr,
  lod,
  isSelected,
  isSingleRoom,
  spriteSize,
  showAvatars,
  glassGradId,
  memberCountLabel,
  onSelect,
  onOpen,
  onInspect,
}: IsoRoomItemProps) {
  const { room, gx, gy, gw, gd, furnishing, seats } = pr;
  const isWorking = room.running;
  const isNeedsUser = room.state === 'needs-user';

  const floorPoints = useMemo(
    () =>
      isoPoly([
        [gx, gy, 0.02],
        [gx + gw, gy, 0.02],
        [gx + gw, gy + gd, 0.02],
        [gx, gy + gd, 0.02],
      ]),
    [gx, gy, gw, gd],
  );

  // Ultra-light architectural tile for zoomed-out overview (~5 SVG nodes per room instead of 160).
  if (lod === 'overview') {
    const frontLeft = isoPoint(gx, gy + gd, 0.02);
    const frontCorner = isoPoint(gx + gw, gy + gd, 0.02);
    const frontRight = isoPoint(gx + gw, gy, 0.02);
    const furnPoly = isoPoly([
      [gx + gw * 0.28, gy + gd * 0.28, 0.08],
      [gx + gw * 0.72, gy + gd * 0.28, 0.08],
      [gx + gw * 0.72, gy + gd * 0.66, 0.08],
      [gx + gw * 0.28, gy + gd * 0.66, 0.08],
    ]);
    return (
      <g
        className={`vo-room-group is-overview${isSelected ? ' is-selected' : ''}${isNeedsUser ? ' is-needs-user' : ''}${isWorking ? ' is-working' : ''}`}
        role="button"
        tabIndex={0}
        aria-label={`${room.title} (${memberCountLabel})`}
        onClick={() => onSelect(room)}
        onDoubleClick={() => onOpen?.(room)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect(room);
          }
        }}
      >
        <title>{room.title}</title>
        <polygon
          className="vo-room-floor-hit"
          points={floorPoints}
          fill={
            isNeedsUser
              ? 'rgba(229, 131, 38, 0.22)'
              : isWorking
                ? 'rgba(59, 130, 246, 0.16)'
                : isSelected
                  ? 'rgba(59, 130, 246, 0.12)'
                  : 'rgba(255, 255, 255, 0.02)'
          }
          stroke={isNeedsUser ? 'var(--vo-warn-pill-bg)' : isWorking ? '#4f83f1' : 'var(--vo-ink-soft)'}
          strokeWidth={isNeedsUser || isWorking || isSelected ? 2.1 : 1.15}
          strokeLinejoin="round"
        />
        <polygon
          points={furnPoly}
          fill={furnishing === 'roundtable' ? 'var(--vo-rug)' : 'var(--vo-wood)'}
          opacity="0.72"
          pointerEvents="none"
        />
        <polyline
          points={`${frontLeft.x.toFixed(1)},${frontLeft.y.toFixed(1)} ${frontCorner.x.toFixed(1)},${frontCorner.y.toFixed(1)} ${frontRight.x.toFixed(1)},${frontRight.y.toFixed(1)}`}
          fill="none"
          stroke="var(--vo-wood)"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          pointerEvents="none"
        />
        {seats.slice(0, 4).map((s) => {
          const p = isoPoint(s.gx, s.gy, 0.25);
          return (
            <circle
              key={s.agent.id}
              cx={p.x.toFixed(1)}
              cy={p.y.toFixed(1)}
              r="7.5"
              fill={providerColor(s.agent.provider)}
              stroke="var(--vo-ink)"
              strokeWidth="1.2"
              pointerEvents="none"
            />
          );
        })}
      </g>
    );
  }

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
      className={`vo-room-group${isSelected ? ' is-selected' : ''}${isNeedsUser ? ' is-needs-user' : ''}`}
      role="button"
      tabIndex={0}
      aria-label={`${room.title} (${memberCountLabel})`}
      onClick={() => onSelect(room)}
      onDoubleClick={() => onOpen?.(room)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(room);
        }
      }}
    >
      <title>{room.title}</title>

      <polygon
        className="vo-room-floor-hit"
        points={floorPoints}
        fill={isNeedsUser ? 'rgba(229, 131, 38, 0.09)' : isWorking ? 'rgba(59, 130, 246, 0.06)' : 'rgba(255, 255, 255, 0.01)'}
        stroke="var(--vo-ink-soft)"
        strokeWidth="1.05"
        strokeLinejoin="round"
      />

      {lod === 'medium' ? (
        furnishing === 'roundtable' ? (
          <IsoMediumRoundTable gx={gx + gw * 0.52} gy={gy + gd * 0.54} active={isWorking} />
        ) : furnishing === 'studio' ? (
          <>
            <IsoMediumWorkstation gx={gx + gw * 0.16} gy={gy + gd * 0.16} active={isWorking} />
            <IsoMediumWorkstation gx={gx + gw * 0.5} gy={gy + gd * 0.48} active={isWorking} />
          </>
        ) : (
          <IsoMediumWorkstation gx={gx + gw * 0.36} gy={gy + gd * 0.34} active={isWorking} />
        )
      ) : furnishing === 'roundtable' ? (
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

      {sortedSeats.map((s) => (
        <IsoAgentCharacter
          key={s.agent.id}
          agent={s.agent}
          gx={s.gx}
          gy={s.gy}
          motion={s.motion}
          spriteSize={spriteSize}
          showAvatars={showAvatars}
          onInspect={onInspect}
        />
      ))}

      {lod === 'medium' ? (
        <>
          <IsoMediumGlassPartition x1={gx} y1={gy + gd} x2={gx + gw} y2={gy + gd} height={1.15} glassGradId={glassGradId} />
          <IsoMediumGlassPartition x1={gx + gw} y1={gy} x2={gx + gw} y2={gy + gd} height={1.15} glassGradId={glassGradId} />
        </>
      ) : (
        <>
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
        </>
      )}
    </g>
  );
});

interface IsoRoomOverlayItemProps {
  pr: PositionedRoom;
  lod: OfficeLod;
  isSelected: boolean;
  isSingleRoom: boolean;
  attentionLabel: string;
  onSelect: (room: VirtualOfficeRoom) => void;
  onOpen?: (room: VirtualOfficeRoom) => void;
  onInspect: (agent: VirtualOfficeMember) => void;
}

/** Memoized topmost room label overlay adapting across LOD tiers. */
const IsoRoomOverlayItem = memo(function IsoRoomOverlayItem({
  pr,
  lod,
  isSelected,
  isSingleRoom,
  attentionLabel,
  onSelect,
  onOpen,
  onInspect,
}: IsoRoomOverlayItemProps) {
  const { room, gx, gy, gw, gd, seats } = pr;
  const isWorking = room.running;
  const isNeedsUser = room.state === 'needs-user';

  // At overview LOD, only draw crisp status beacons for urgent/working/selected rooms (skip tiny unreadable plates).
  if (lod === 'overview') {
    if (!isNeedsUser && !isWorking && !isSelected) return null;
    const beaconPos = isoPoint(gx + gw * 0.5, gy + gd * 0.5, 1.35);
    if (!isNeedsUser && !isWorking && isSelected) {
      return (
        <g
          className="vo-room-label-overlay"
          transform={`translate(${beaconPos.x.toFixed(1)}, ${beaconPos.y.toFixed(1)})`}
          pointerEvents="none"
        >
          <circle cx="0" cy="0" r="13" fill="var(--vo-plate-bg)" stroke="var(--info)" strokeWidth="3" />
          <circle cx="0" cy="0" r="4.5" fill="var(--info)" />
        </g>
      );
    }
    return (
      <g
        className="vo-room-label-overlay"
        transform={`translate(${beaconPos.x.toFixed(1)}, ${beaconPos.y.toFixed(1)})`}
        pointerEvents="none"
      >
        <circle
          cx="0"
          cy="0"
          r={isNeedsUser ? 15 : 12}
          fill={isNeedsUser ? 'var(--vo-warn-pill-bg)' : '#4f83f1'}
          stroke="#ffffff"
          strokeWidth="2.5"
        />
        {isNeedsUser && (
          <text x="0" y="5" textAnchor="middle" fontSize="14" fontWeight="800" fill="#ffffff" fontFamily="var(--font)">
            !
          </text>
        )}
      </g>
    );
  }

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
  const attentionW = Math.max(82, pillWidth(attentionLabel, 10.5, 13));

  return (
    <g className="vo-room-label-overlay">
      {lod === 'full' &&
        seats.map((s) => (
          <IsoAgentNameplate key={`np-${s.agent.id}`} agent={s.agent} gx={s.gx} gy={s.gy} motion={s.motion} onInspect={onInspect} />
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
          onSelect(room);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          onOpen?.(room);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            onSelect(room);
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
});

/**
 * Shared 2.5D Hand-Drawn Isometric Virtual Office Renderer (Candidate A).
 * Renders Unified HQ (`all`), Project Suite (`project`), Group Wing (`group`),
 * and Single Conversation Studio (`conversation`) using the exact same architectural cutaway style,
 * enhanced with GPU-composited pan/pinch/wheel gestures, screen-pixel LOD, and viewport frustum culling.
 */
export function VirtualOfficeStage({
  sliced,
  providers,
  selectedRoomId,
  floorKey,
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
  const maxZoom = useMemo(() => officeMaxZoom(vb), [vb]);
  // When a status filter is active and matches zero rooms, show the clean filtered-empty state.
  const hasContent =
    sliced.filter !== 'all'
      ? sliced.summary.totalRooms > 0
      : layout.macroSpaces.length > 0 || layout.zones.some((z) => z.rooms.length > 0 || sliced.scope.kind !== 'conversation');

  const shellRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const layerRef = useRef<HTMLDivElement | null>(null);
  const zoomReadoutRef = useRef<HTMLSpanElement | null>(null);

  const [vpSize, setVpSize] = useState<{ w: number; h: number }>({ w: 960, h: 600 });
  const [committedCam, setCommittedCam] = useState<StageCamera>({ zoom: 1, panX: 0, panY: 0 });
  const [panning, setPanning] = useState(false);

  const committedCamRef = useRef<StageCamera>(committedCam);
  committedCamRef.current = committedCam;
  const liveCamRef = useRef<StageCamera>({ zoom: 1, panX: 0, panY: 0 });
  const rafIdRef = useRef<number | null>(null);
  const wheelCommitTimerRef = useRef<number | null>(null);
  const suppressClickTimerRef = useRef<number | null>(null);

  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragRef = useRef<{
    pointerId: number;
    pointerType: string;
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
    captured: boolean;
    moved: boolean;
  } | null>(null);
  const pinchRef = useRef<{
    startDist: number;
    startMidX: number;
    startMidY: number;
    origZoom: number;
    origPanX: number;
    origPanY: number;
  } | null>(null);
  const suppressClickRef = useRef(false);

  // Track viewport size for accurate screen-pixel LOD, frustum culling, and 1:1 pan scaling.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const w = Math.round(rect.width);
        const h = Math.round(rect.height);
        setVpSize((prev) => (Math.abs(prev.w - w) < 2 && Math.abs(prev.h - h) < 2 ? prev : { w, h }));
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasContent]);

  const baseScale = useMemo(() => {
    if (vpSize.w <= 0 || vpSize.h <= 0 || vb.width <= 0 || vb.height <= 0) return 1;
    return Math.min(vpSize.w / vb.width, vpSize.h / vb.height);
  }, [vpSize.w, vpSize.h, vb.width, vb.height]);
  const baseScaleRef = useRef(baseScale);
  baseScaleRef.current = baseScale;

  const setInteractingDom = useCallback((active: boolean) => {
    shellRef.current?.classList.toggle('is-interacting', active);
  }, []);

  const applyTransientTransform = useCallback(() => {
    rafIdRef.current = null;
    const layer = layerRef.current;
    const live = liveCamRef.current;
    const base = committedCamRef.current;
    const bs = baseScaleRef.current;
    if (layer) {
      const ratio = live.zoom / Math.max(1e-6, base.zoom);
      const tx = (live.panX - ratio * base.panX) * bs;
      const ty = (live.panY - ratio * base.panY) * bs;
      if (Math.abs(ratio - 1) < 1e-4 && Math.abs(tx) < 0.25 && Math.abs(ty) < 0.25) {
        layer.style.transform = '';
      } else {
        layer.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${ratio.toFixed(4)})`;
      }
    }
    if (zoomReadoutRef.current) {
      zoomReadoutRef.current.textContent = `${Math.round(live.zoom * 100)}%`;
    }
  }, []);

  const scheduleTransientTransform = useCallback(() => {
    if (rafIdRef.current !== null) return;
    rafIdRef.current = window.requestAnimationFrame(applyTransientTransform);
  }, [applyTransientTransform]);

  const commitLiveCamera = useCallback(
    (keepInteracting = false) => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (wheelCommitTimerRef.current !== null) {
        window.clearTimeout(wheelCommitTimerRef.current);
        wheelCommitTimerRef.current = null;
      }
      if (!keepInteracting) setInteractingDom(false);
      const live = liveCamRef.current;
      const prev = committedCamRef.current;
      if (Math.abs(live.zoom - prev.zoom) < 1e-3 && Math.abs(live.panX - prev.panX) < 0.5 && Math.abs(live.panY - prev.panY) < 0.5) {
        if (layerRef.current) layerRef.current.style.transform = '';
        return;
      }
      setCommittedCam({ zoom: live.zoom, panX: live.panX, panY: live.panY });
    },
    [setInteractingDom],
  );

  // Re-commit mid-gesture when zoomed-in frustum culling would otherwise expose empty canvas during long drags or pinch-out.
  const maybeCommitMidGesture = useCallback(() => {
    const prev = committedCamRef.current;
    const live = liveCamRef.current;
    if (prev.zoom <= 1.04 && Math.abs(prev.panX) < 1 && Math.abs(prev.panY) < 1) return;
    const bs = Math.max(1e-6, baseScaleRef.current);
    const visSvgW = vpSize.w / Math.max(1e-6, bs * prev.zoom);
    const visSvgH = vpSize.h / Math.max(1e-6, bs * prev.zoom);
    const panDriftX = Math.abs(live.panX - prev.panX) / Math.max(1e-6, prev.zoom);
    const panDriftY = Math.abs(live.panY - prev.panY) / Math.max(1e-6, prev.zoom);
    const zoomedOutFar = live.zoom < prev.zoom * 0.78;
    if (panDriftX > visSvgW * 0.42 || panDriftY > visSvgH * 0.42 || zoomedOutFar) {
      commitLiveCamera(true);
    }
  }, [vpSize.w, vpSize.h, commitLiveCamera]);

  // Synchronously clear transient CSS transform in the exact paint frame committed SVG transform renders.
  useLayoutEffect(() => {
    if (layerRef.current) layerRef.current.style.transform = '';
    if (zoomReadoutRef.current) zoomReadoutRef.current.textContent = `${Math.round(committedCam.zoom * 100)}%`;
  }, [committedCam]);

  // Cleanup any pending animation frame or timer on unmount.
  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) window.cancelAnimationFrame(rafIdRef.current);
      if (wheelCommitTimerRef.current !== null) window.clearTimeout(wheelCommitTimerRef.current);
      if (suppressClickTimerRef.current !== null) window.clearTimeout(suppressClickTimerRef.current);
    };
  }, []);

  // Auto-fit zoom & pan only when scope, filter, or explicit floor changes (never on live 3s poll room reorders).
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
    return `${base}|${sliced.filter}|${floorKey ?? ''}`;
  }, [sliced.scope, sliced.filter, floorKey]);

  useEffect(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (wheelCommitTimerRef.current !== null) {
      window.clearTimeout(wheelCommitTimerRef.current);
      wheelCommitTimerRef.current = null;
    }
    if (suppressClickTimerRef.current !== null) {
      window.clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = null;
    }
    suppressClickRef.current = false;
    pointersRef.current.clear();
    dragRef.current = null;
    pinchRef.current = null;
    setPanning(false);
    liveCamRef.current = { zoom: 1, panX: 0, panY: 0 };
    if (layerRef.current) layerRef.current.style.transform = '';
    setInteractingDom(false);
    setCommittedCam({ zoom: 1, panX: 0, panY: 0 });
  }, [scopeKey, setInteractingDom]);

  const resetView = useCallback(() => {
    liveCamRef.current = { zoom: 1, panX: 0, panY: 0 };
    setInteractingDom(false);
    setCommittedCam({ zoom: 1, panX: 0, panY: 0 });
  }, [setInteractingDom]);

  /** Zoom toward a screen anchor `(anchorX, anchorY)` relative to viewport center (in CSS pixels). */
  const zoomToward = useCallback(
    (nextZoomRaw: number, anchorX = 0, anchorY = 0, immediateCommit = false) => {
      const cur = liveCamRef.current;
      const nextZoom = clampZoom(nextZoomRaw, maxZoom);
      if (Math.abs(nextZoom - cur.zoom) < 1e-4) return;
      const ratio = nextZoom / Math.max(1e-6, cur.zoom);
      const bs = Math.max(1e-6, baseScaleRef.current);
      const axSvg = anchorX / bs;
      const aySvg = anchorY / bs;
      const nextPanX = ratio * cur.panX + (1 - ratio) * axSvg;
      const nextPanY = ratio * cur.panY + (1 - ratio) * aySvg;
      liveCamRef.current = { zoom: nextZoom, panX: nextPanX, panY: nextPanY };
      if (immediateCommit) {
        commitLiveCamera();
      } else {
        setInteractingDom(true);
        scheduleTransientTransform();
        maybeCommitMidGesture();
        if (wheelCommitTimerRef.current !== null) window.clearTimeout(wheelCommitTimerRef.current);
        wheelCommitTimerRef.current = window.setTimeout(() => commitLiveCamera(false), 130);
      }
    },
    [maxZoom, commitLiveCamera, setInteractingDom, scheduleTransientTransform, maybeCommitMidGesture],
  );

  // Non-passive wheel & touchmove listeners: cursor-anchored wheel zoom, and belt-and-suspenders
  // touchmove preventDefault so iOS Safari / WebKit never hijacks SVG drags or pinches into rubber-band
  // scroll / pointercancel (touchstart is left untouched so single taps still emit click events).
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey && variant !== 'full') return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const anchorX = e.clientX - (rect.left + rect.width / 2);
      const anchorY = e.clientY - (rect.top + rect.height / 2);
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      zoomToward(liveCamRef.current.zoom * factor, anchorX, anchorY, false);
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.cancelable) e.preventDefault();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchmove', onTouchMove);
    };
  }, [hasContent, variant, zoomToward]);

  const clearSuppressClick = useCallback(() => {
    if (suppressClickTimerRef.current !== null) {
      window.clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = null;
    }
    suppressClickRef.current = false;
  }, []);

  const scheduleClearSuppressClick = useCallback(() => {
    if (suppressClickTimerRef.current !== null) window.clearTimeout(suppressClickTimerRef.current);
    // Keep click/dblclick suppressed across slow mobile LOD commits (~380ms); a genuinely new
    // gesture clears it immediately on the next fresh pointerdown so rapid taps are never lost.
    suppressClickTimerRef.current = window.setTimeout(() => {
      suppressClickTimerRef.current = null;
      suppressClickRef.current = false;
    }, 380);
  }, []);

  // Reset active gesture state if content disappears mid-drag (e.g. a live poll empties a filtered view),
  // preventing ghost pointers or stuck `is-interacting` state when content later returns.
  useEffect(() => {
    if (hasContent) return;
    pointersRef.current.clear();
    dragRef.current = null;
    pinchRef.current = null;
    clearSuppressClick();
    setPanning(false);
    setInteractingDom(false);
  }, [hasContent, clearSuppressClick, setInteractingDom]);

  const startPinchFromPointers = (el: HTMLDivElement) => {
    const entries = [...pointersRef.current.entries()];
    if (entries.length < 2) return;
    const [, p0] = entries[0]!;
    const [, p1] = entries[1]!;
    const startDist = Math.max(12, Math.hypot(p1.x - p0.x, p1.y - p0.y));
    const rect = el.getBoundingClientRect();
    const startMidX = (p0.x + p1.x) / 2 - (rect.left + rect.width / 2);
    const startMidY = (p0.y + p1.y) / 2 - (rect.top + rect.height / 2);
    const cur = liveCamRef.current;
    pinchRef.current = {
      startDist,
      startMidX,
      startMidY,
      origZoom: cur.zoom,
      origPanX: cur.panX,
      origPanY: cur.panY,
    };
    dragRef.current = null;
    setPanning(true);
    setInteractingDom(true);
    // Capture EVERY active pointer (including 3+ fingers) so lifting any finger outside the viewport never leaks a ghost pointer.
    for (const pid of pointersRef.current.keys()) {
      try {
        el.setPointerCapture(pid);
      } catch {
        /* ignore */
      }
    }
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (wheelCommitTimerRef.current !== null) {
      window.clearTimeout(wheelCommitTimerRef.current);
      wheelCommitTimerRef.current = null;
    }

    const device: OfficePointerDevice =
      e.pointerType === 'touch' ? 'touch' : e.pointerType === 'pen' ? 'pen' : e.button === 0 ? 'mouse-primary' : 'mouse-secondary';

    const targetEl = e.target instanceof Element ? e.target : null;
    const target: OfficeStageTarget = targetEl?.closest('button, a, input, select, textarea')
      ? 'native-control'
      : targetEl?.closest('.vo-agent-node, .vo-nameplate-node, .vo-room-plate, .vo-zone-label-group, .vo-macro-banner-btn')
        ? 'svg-interactive'
        : 'canvas';

    // Count distinct *other* tracked pointers so a reused pointerId (e.g. after an OS/chrome interruption)
    // never falsely triggers 2-finger pinch with only 1 live pointer.
    const hadSamePointer = pointersRef.current.has(e.pointerId);
    const otherActivePointers = hadSamePointer ? pointersRef.current.size - 1 : pointersRef.current.size;

    const action = officePointerDownAction({
      device,
      target,
      activePointers: otherActivePointers,
    });
    if (action === 'ignore') return;

    if (otherActivePointers === 0) {
      clearSuppressClick();
      pinchRef.current = null;
    }

    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (action === 'start-pinch') {
      startPinchFromPointers(e.currentTarget);
      return;
    }

    const cur = liveCamRef.current;
    dragRef.current = {
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      startX: e.clientX,
      startY: e.clientY,
      origPanX: cur.panX,
      origPanY: cur.panY,
      captured: false,
      moved: false,
    };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    // Active 2-finger pinch zoom & pan on mobile/tablet
    const pinch = pinchRef.current;
    if (pinch && pointersRef.current.size >= 2) {
      const pts = [...pointersRef.current.values()];
      const p0 = pts[0]!;
      const p1 = pts[1]!;
      const curDist = Math.max(12, Math.hypot(p1.x - p0.x, p1.y - p0.y));
      const rect = e.currentTarget.getBoundingClientRect();
      const midX = (p0.x + p1.x) / 2 - (rect.left + rect.width / 2);
      const midY = (p0.y + p1.y) / 2 - (rect.top + rect.height / 2);
      const bs = Math.max(1e-6, baseScaleRef.current);

      const nextZoom = clampZoom(pinch.origZoom * (curDist / pinch.startDist), maxZoom);
      const ratio = nextZoom / Math.max(1e-6, pinch.origZoom);
      const startMidSvgX = pinch.startMidX / bs;
      const startMidSvgY = pinch.startMidY / bs;
      const curMidSvgX = midX / bs;
      const curMidSvgY = midY / bs;

      // Keep the SVG point initially under startMid pinned under curMid at the new zoom.
      const nextPanX = curMidSvgX - ratio * (startMidSvgX - pinch.origPanX);
      const nextPanY = curMidSvgY - ratio * (startMidSvgY - pinch.origPanY);

      liveCamRef.current = { zoom: nextZoom, panX: nextPanX, panY: nextPanY };
      suppressClickRef.current = true;
      scheduleTransientTransform();
      maybeCommitMidGesture();
      return;
    }

    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    if (e.pointerType === 'mouse' && (e.buttons & 1) === 0) {
      releasePointer(e.currentTarget, e.pointerId);
      return;
    }
    const dxPx = e.clientX - d.startX;
    const dyPx = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dxPx, dyPx) > officeDragThresholdPx(d.pointerType)) {
      d.moved = true;
      d.captured = true;
      suppressClickRef.current = true;
      setPanning(true);
      setInteractingDom(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }
    if (!d.moved) return;

    const bs = Math.max(1e-6, baseScaleRef.current);
    liveCamRef.current = {
      zoom: liveCamRef.current.zoom,
      panX: d.origPanX + dxPx / bs,
      panY: d.origPanY + dyPx / bs,
    };
    scheduleTransientTransform();
    maybeCommitMidGesture();
  };

  const releasePointer = (el: HTMLDivElement, pointerId: number) => {
    const hadPointer = pointersRef.current.has(pointerId);
    const isDragOwner = dragRef.current?.pointerId === pointerId;
    if (!hadPointer && !isDragOwner) return;

    const mode: OfficeStageGestureMode = pinchRef.current
      ? 'pinch'
      : dragRef.current
        ? dragRef.current.moved
          ? 'drag-panning'
          : 'drag-pending'
        : 'idle';

    pointersRef.current.delete(pointerId);
    try {
      if (el.hasPointerCapture(pointerId)) {
        el.releasePointerCapture(pointerId);
      }
    } catch {
      /* ignore */
    }

    const outcome = officePointerReleaseOutcome({
      mode,
      remainingPointers: pointersRef.current.size,
      isDragOwner,
    });

    if (outcome === 'rebaseline-pinch') {
      // 3+ fingers -> re-baseline remaining 2 fingers smoothly without jumping.
      startPinchFromPointers(el);
      return;
    }
    if (outcome === 'pinch-to-pan') {
      pinchRef.current = null;
      suppressClickRef.current = true;
      scheduleClearSuppressClick();
      // Commit new zoom level so frustum culling & LOD refresh before continuing 1-finger pan.
      commitLiveCamera(true);
      const [remId, remPt] = [...pointersRef.current.entries()][0]!;
      const cur = liveCamRef.current;
      dragRef.current = {
        pointerId: remId,
        pointerType: 'touch',
        startX: remPt.x,
        startY: remPt.y,
        origPanX: cur.panX,
        origPanY: cur.panY,
        captured: true,
        moved: true,
      };
      return;
    }
    if (outcome === 'commit-and-suppress') {
      pinchRef.current = null;
      dragRef.current = null;
      suppressClickRef.current = true;
      scheduleClearSuppressClick();
      setPanning(false);
      commitLiveCamera(false);
      return;
    }
    if (outcome === 'tap-end') {
      const wasCaptured = Boolean(dragRef.current?.captured);
      dragRef.current = null;
      if (wasCaptured) {
        setPanning(false);
        setInteractingDom(false);
      }
    }
  };

  const releasePointerRef = useRef(releasePointer);
  releasePointerRef.current = releasePointer;

  // Window-level safety net: clean up uncaptured pointers released outside the viewport or on tab/app blur.
  useEffect(() => {
    const onWindowPointerEnd = (e: PointerEvent) => {
      const tracked = pointersRef.current.has(e.pointerId) || dragRef.current?.pointerId === e.pointerId;
      if (!tracked) return;
      const vp = viewportRef.current;
      if (vp) {
        releasePointerRef.current(vp, e.pointerId);
        return;
      }
      // Viewport unmounted mid-gesture (e.g. filtered view became empty): clean up tracked state directly.
      pointersRef.current.delete(e.pointerId);
      if (dragRef.current?.pointerId === e.pointerId) dragRef.current = null;
      if (pointersRef.current.size < 2) pinchRef.current = null;
      if (pointersRef.current.size === 0) {
        setPanning(false);
        setInteractingDom(false);
      }
    };
    const onWindowBlur = () => {
      if (pointersRef.current.size === 0 && !dragRef.current && !pinchRef.current) return;
      const vp = viewportRef.current;
      if (vp) {
        for (const pid of [...pointersRef.current.keys()]) {
          try {
            if (vp.hasPointerCapture(pid)) vp.releasePointerCapture(pid);
          } catch {
            /* ignore */
          }
        }
      }
      const hadActiveMotion = Boolean(pinchRef.current || dragRef.current?.moved);
      pointersRef.current.clear();
      dragRef.current = null;
      pinchRef.current = null;
      setPanning(false);
      if (hadActiveMotion) commitLiveCamera(false);
      else setInteractingDom(false);
    };
    window.addEventListener('pointerup', onWindowPointerEnd);
    window.addEventListener('pointercancel', onWindowPointerEnd);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('pointerup', onWindowPointerEnd);
      window.removeEventListener('pointercancel', onWindowPointerEnd);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [commitLiveCamera, setInteractingDom]);

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    releasePointer(e.currentTarget, e.pointerId);
  };

  const onLostPointerCapture = (e: ReactPointerEvent<HTMLDivElement>) => {
    let stillCaptured = false;
    try {
      stillCaptured = e.currentTarget.hasPointerCapture(e.pointerId);
    } catch {
      stillCaptured = false;
    }
    if (
      shouldReleaseLostCapture({
        isOwnTarget: e.target === e.currentTarget,
        stillCaptured,
        isTracked: pointersRef.current.has(e.pointerId),
      })
    ) {
      releasePointer(e.currentTarget, e.pointerId);
    }
  };

  const onClickCapture = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!suppressClickRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    // Do NOT clear suppressClickRef here so a paired `dblclick` right after a click-then-drag is also
    // swallowed by `onDoubleClickCapture`; the next fresh `pointerdown` or fallback timer clears it.
  };

  const onDoubleClickCapture = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!suppressClickRef.current) return;
    e.preventDefault();
    e.stopPropagation();
  };

  // Stable ref-backed room callbacks preserve React.memo across room selection, inspector drag, and live refreshes.
  const onSelectRoomRef = useRef(onSelectRoom);
  onSelectRoomRef.current = onSelectRoom;
  const onOpenRoomRef = useRef(onOpenRoom);
  onOpenRoomRef.current = onOpenRoom;
  const openProfileRef = useRef(openProfile);
  openProfileRef.current = openProfile;
  const providersRef = useRef(providers);
  providersRef.current = providers;

  const inspectAgent = useCallback((agent: VirtualOfficeMember) => {
    openProfileRef.current({
      provider: agent.provider,
      name: agent.name,
      role: agent.role,
      isLead: agent.isLead,
      providers: providersRef.current,
    });
  }, []);

  const handleRoomSelect = useCallback((room: VirtualOfficeRoom) => {
    if (suppressClickRef.current) return;
    onSelectRoomRef.current?.(room);
  }, []);

  const handleRoomOpen = useCallback((room: VirtualOfficeRoom) => {
    if (suppressClickRef.current) return;
    onOpenRoomRef.current?.(room);
  }, []);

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
  const totalRooms = sliced.summary.totalRooms;
  const spriteSize = isSingleRoom ? 70 : 54;

  // Compute screen-pixel LOD & viewport frustum culling bounds from committed camera.
  const effectiveScale = baseScale * committedCam.zoom;
  const roomTileSpan = isSingleRoom ? 7.0 + 5.8 : 4.5 + 3.9;
  const roomPx = roomTileSpan * (ISO_TILE_W / 2) * effectiveScale;
  const lod = computeOfficeLod({ totalRooms, isSingleRoom, roomPx });
  const floorFill = lod === 'overview' ? 'var(--vo-floor-base)' : `url(#${floorPlankId})`;

  // Inverse-scale macro-wing banners mildly when zoomed way out so wing buttons stay readable & tappable on mobile.
  const macroBannerScale = effectiveScale < 0.55 ? Math.min(2.1, Math.max(1, 0.55 / Math.max(0.15, effectiveScale))) : 1;

  // Frustum culling: skip off-screen rooms whenever campus is large and zoomed in (or large enough to benefit).
  const cullRect = useMemo(() => {
    if (isSingleRoom || totalRooms <= 16) return null;
    if (committedCam.zoom <= 1.04 && Math.abs(committedCam.panX) < 1 && Math.abs(committedCam.panY) < 1) return null;
    return visibleSvgBounds({
      viewBox: vb,
      viewportW: vpSize.w,
      viewportH: vpSize.h,
      zoom: committedCam.zoom,
      panX: committedCam.panX,
      panY: committedCam.panY,
      overscanRatio: 0.7,
    });
  }, [isSingleRoom, totalRooms, committedCam, vb, vpSize.w, vpSize.h]);

  const visibleRoomsByZone = useMemo(() => {
    const map = new Map<string, PositionedRoom[]>();
    let count = 0;
    for (const z of layout.zones) {
      const list = cullRect ? z.rooms.filter((pr) => rectIntersects(pr.bounds, cullRect)) : z.rooms;
      map.set(z.zone.id, list);
      count += list.length;
    }
    return { map, count };
  }, [layout.zones, cullRect]);

  // Suppress ambient idle stroll/breathe CSS animations when zoomed out or showing many rooms at once.
  const quietMotion = lod !== 'full' || visibleRoomsByZone.count > 24;

  const renderRoom = (pr: PositionedRoom) => (
    <IsoRoomItem
      key={pr.room.id}
      pr={pr}
      lod={lod}
      isSelected={selectedRoomId === pr.room.id}
      isSingleRoom={isSingleRoom}
      spriteSize={spriteSize}
      showAvatars={showAvatars}
      glassGradId={glassGradId}
      memberCountLabel={t.office.memberCount(pr.room.agents.length)}
      onSelect={handleRoomSelect}
      onOpen={handleRoomOpen}
      onInspect={inspectAgent}
    />
  );

  const renderRoomOverlay = (pr: PositionedRoom) => {
    const attentionLabel = pr.room.attention ? trimLabel(t.office.attention[pr.room.attention], 12) : t.office.needsDecision;
    return (
      <IsoRoomOverlayItem
        key={`lbl-room-${pr.room.id}`}
        pr={pr}
        lod={lod}
        isSelected={selectedRoomId === pr.room.id}
        isSingleRoom={isSingleRoom}
        attentionLabel={attentionLabel}
        onSelect={handleRoomSelect}
        onOpen={handleRoomOpen}
        onInspect={inspectAgent}
      />
    );
  };

  const renderZone = (pz: PositionedZone) => {
    const { zone, gx, gy, gw, gd, rooms } = pz;
    const wallH = isSingleRoom ? 2.1 : 1.85;
    const isStandaloneSubset = layout.macroSpaces.length === 0;
    const visibleRooms = visibleRoomsByZone.map.get(zone.id) ?? rooms;

    return (
      <g key={zone.id} aria-label={zoneTitle(zone)}>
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
              topFill={floorFill}
              leftFill="var(--vo-slab-left)"
              rightFill="var(--vo-slab-right)"
              strokeWidth={1.5}
            />
          </>
        )}

        {/* Thick cream cutaway architectural back walls */}
        <IsoThickBackWalls gx={gx} gy={gy} gw={gw} gd={gd} wallH={wallH} />

        {/* Candidate A wall windows with blinds & cozy floating shelves / art / clock (skipped at overview LOD) */}
        {lod !== 'overview' && (
          <>
            {gw >= 4.2 && <IsoBlindsWindow gx={gx + gw * 0.56} gy={gy} side="right" />}
            {gw >= 4.2 && <IsoWallDecor gx={gx + gw * 0.18} gy={gy} side="right" />}
            {gd >= 4.2 && <IsoWallDecor gx={gx} gy={gy + gd * 0.18} side="left" />}
            {gd >= 4.5 && <IsoBlindsWindow gx={gx} gy={gy + gd * 0.55} side="left" />}
          </>
        )}

        {/* Nested conversation rooms inside this zone */}
        {rooms.length > 0 ? (
          visibleRooms.map(renderRoom)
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
    if (cullRect && !rectIntersects(pz.bounds, cullRect)) return null;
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
          topFill={floorFill}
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
    const bannerTransform =
      macroBannerScale > 1.02
        ? `translate(${bannerPt.x.toFixed(1)}, ${bannerPt.y.toFixed(1)}) scale(${macroBannerScale.toFixed(2)})`
        : `translate(${bannerPt.x.toFixed(1)}, ${bannerPt.y.toFixed(1)})`;

    return (
      <g
        key={`lbl-macro-${kind}`}
        className={canDrillMacro ? `vo-macro-banner-btn is-${kind}` : undefined}
        transform={bannerTransform}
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
  const stageTransform = `translate(${(cx + committedCam.panX).toFixed(1)}, ${(cy + committedCam.panY).toFixed(1)}) scale(${committedCam.zoom.toFixed(3)}) translate(${(-cx).toFixed(1)}, ${(-cy).toFixed(1)})`;

  return (
    <div
      ref={shellRef}
      className={`vo-stage-shell${variant === 'embedded' ? ' is-embedded' : variant === 'compact' ? ' is-compact' : ''}${quietMotion ? ' is-quiet-motion' : ''}`}
      data-lod={lod}
    >
      {!hasContent ? (
        <div className="vo-empty">
          <p>{emptyMessage ?? t.office.empty}</p>
        </div>
      ) : (
        <>
          <div
            ref={viewportRef}
            className={`vo-stage-viewport${panning ? ' is-panning' : ''}`}
            data-touch-canvas="true"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onLostPointerCapture={onLostPointerCapture}
            onClickCapture={onClickCapture}
            onDoubleClickCapture={onDoubleClickCapture}
          >
            <div ref={layerRef} className="vo-svg-layer">
              <svg
                className="vo-svg"
                viewBox={`${vb.minX} ${vb.minY} ${vb.width} ${vb.height}`}
                preserveAspectRatio="xMidYMid meet"
                role="img"
                aria-label={t.office.title}
              >
                <defs>
                  {lod !== 'overview' && (
                    /* Authentic Candidate A 30° parallel honey-oak wood floorboards (skipped when sub-pixel at overview LOD) */
                    <pattern id={floorPlankId} width="56" height="16" patternUnits="userSpaceOnUse" patternTransform="rotate(26.565)">
                      <rect width="56" height="8" fill="var(--vo-floor-base)" />
                      <rect y="8" width="56" height="8" fill="var(--vo-floor-plank-alt)" />
                      <line x1="0" y1="0" x2="56" y2="0" stroke="var(--vo-floor-seam)" strokeWidth="0.75" />
                      <line x1="0" y1="8" x2="56" y2="8" stroke="var(--vo-floor-seam)" strokeWidth="0.75" />
                      <line x1="18" y1="0" x2="18" y2="8" stroke="var(--vo-floor-seam)" strokeWidth="0.7" opacity="0.75" />
                      <line x1="44" y1="8" x2="44" y2="16" stroke="var(--vo-floor-seam)" strokeWidth="0.7" opacity="0.75" />
                    </pattern>
                  )}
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
                      {layout.deck.corridors.map((c, idx) => (
                        <IsoBox
                          key={`cor-${idx}`}
                          gx={c.gx}
                          gy={c.gy}
                          gz={-0.34}
                          gw={c.gw}
                          gd={c.gd}
                          gh={0.34}
                          topFill={floorFill}
                          leftFill="var(--vo-slab-left)"
                          rightFill="var(--vo-slab-right)"
                          stroke="var(--vo-ink)"
                          strokeWidth={1.3}
                        />
                      ))}
                      <IsoBox
                        gx={layout.deck.gx}
                        gy={layout.deck.gy}
                        gz={-0.34}
                        gw={layout.deck.gw}
                        gd={layout.deck.gd}
                        gh={0.34}
                        topFill={floorFill}
                        leftFill="var(--vo-slab-left)"
                        rightFill="var(--vo-slab-right)"
                        stroke="var(--vo-ink)"
                        strokeWidth={1.55}
                      />
                      {layout.deck.corridors.map((c, idx) => (
                        <polygon
                          key={`cor-top-${idx}`}
                          points={isoPoly([
                            [c.gx - 0.04, c.gy + 0.04, 0.005],
                            [c.gx + c.gw + 0.04, c.gy + 0.04, 0.005],
                            [c.gx + c.gw + 0.04, c.gy + c.gd - 0.04, 0.005],
                            [c.gx - 0.04, c.gy + c.gd - 0.04, 0.005],
                          ])}
                          fill={floorFill}
                        />
                      ))}
                    </g>
                  )}

                  {/* Render in strict back-to-front painter's order with Central Break Lounge at (0, 0) */}
                  {layout.macroSpaces.length > 0 ? (
                    <>
                      {layout.macroSpaces.filter((m) => m.gx + m.gy < 0).map(renderMacroSpace)}
                      {layout.lounge && (
                        <IsoBreakLounge lounge={layout.lounge} showAvatars={showAvatars && lod !== 'overview'} onInspect={inspectAgent} />
                      )}
                      {layout.macroSpaces.filter((m) => m.gx + m.gy >= 0).map(renderMacroSpace)}
                    </>
                  ) : (
                    <>
                      {layout.zones.map(renderZone)}
                      {layout.lounge && (
                        <IsoBreakLounge lounge={layout.lounge} showAvatars={showAvatars && lod !== 'overview'} onInspect={inspectAgent} />
                      )}
                    </>
                  )}

                  {/* Dedicated topmost overlay layer for ALL labels so no wall, furniture, or mascot ever occludes text */}
                  <g className="vo-labels-layer">
                    {layout.zones.flatMap((z) => visibleRoomsByZone.map.get(z.zone.id) ?? z.rooms).map(renderRoomOverlay)}
                    {layout.lounge && (
                      <>
                        {lod === 'full' &&
                          layout.lounge.guests.map((g) => (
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
          </div>

          {variant === 'full' && (
            <div className="vo-stage-hint">
              <span className="vo-hint-mouse">{t.office.dragHint}</span>
              <span className="vo-hint-touch">{t.office.dragHintTouch}</span>
            </div>
          )}

          <div className="vo-stage-toolbar" role="toolbar" aria-label={t.office.title}>
            <button
              type="button"
              onClick={() => zoomToward(liveCamRef.current.zoom / 1.22, 0, 0, true)}
              aria-label={t.office.zoomOut}
              title={t.office.zoomOut}
            >
              <MinusIcon size={14} />
            </button>
            <span ref={zoomReadoutRef} className="vo-zoom-readout">
              {Math.round(committedCam.zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => zoomToward(liveCamRef.current.zoom * 1.22, 0, 0, true)}
              aria-label={t.office.zoomIn}
              title={t.office.zoomIn}
            >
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
