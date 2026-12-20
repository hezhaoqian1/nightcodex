import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import {
  drawClanEmblem,
  drawRelicCategoryEmblem,
  drawRoomMarker,
  drawStatusGlyph,
} from '../src/render/emblems';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE, contrastRatio, hexToRgb, withAlpha } from '../src/render/palette';
import {
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

// =============================================================================
// Constants & Marker Groups
// =============================================================================

const LEGACY_ACTIVE_MARKERS = [
  'entrance',
  'encounter',
  'relic',
  'sanctuary',
  'exit',
  'boss',
] as const satisfies readonly Exclude<RoomMarker, 'none'>[];

const NEW_SPECIAL_MARKERS = [
  'vault',
  'trap',
  'altar',
  'elite',
  'secret',
] as const satisfies readonly Exclude<RoomMarker, 'none'>[];

type LegacyActiveMarker = (typeof LEGACY_ACTIVE_MARKERS)[number];
type NewSpecialMarker = (typeof NEW_SPECIAL_MARKERS)[number];

const ALL_ACTIVE_MARKERS: readonly Exclude<RoomMarker, 'none'>[] = [
  ...LEGACY_ACTIVE_MARKERS,
  ...NEW_SPECIAL_MARKERS,
];

const ALL_MARKERS: readonly RoomMarker[] = ['none', ...ALL_ACTIVE_MARKERS];

const MARKER_SIZES = [11, 16, 24, 32, 64] as const;
const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];

const EXPECTED_NEW_PRIMARY_COLORS: Readonly<Record<NewSpecialMarker, string>> = {
  vault: PALETTE.amberBright,
  trap: PALETTE.dangerCoral,
  altar: PALETTE.weaknessViolet,
  elite: PALETTE.foeOchre,
  secret: PALETTE.jadeBright,
};

const EXPECTED_LEGACY_PRIMARY_COLORS: Readonly<Record<LegacyActiveMarker, string>> = {
  entrance: PALETTE.textPrimary,
  encounter: PALETTE.foeOchre,
  relic: PALETTE.jadeBright,
  sanctuary: PALETTE.allyTeal,
  exit: PALETTE.amberBright,
  boss: PALETTE.dangerCoral,
};

// =============================================================================
// Machado 2009 Severity 1.0 Linear-RGB CVD Simulation Helpers
// =============================================================================

type Matrix3x3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

const MACHADO_PROTAN: Matrix3x3 = [
  [0.152286, 1.052583, -0.204868],
  [0.114503, 0.786281, 0.099216],
  [-0.003882, -0.048116, 1.051998],
];

const MACHADO_DEUTAN: Matrix3x3 = [
  [0.367322, 0.860646, -0.227968],
  [0.280085, 0.672501, 0.047413],
  [-0.01182, 0.04294, 0.968881],
];

const MACHADO_TRITAN: Matrix3x3 = [
  [1.255528, -0.076749, -0.178779],
  [-0.078411, 0.930809, 0.147602],
  [0.004733, 0.691367, 0.3039],
];

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function simulatedLuminance(hex: string, m: Matrix3x3): number {
  const { r, g, b } = hexToRgb(hex);
  const lr = channelToLinear(r);
  const lg = channelToLinear(g);
  const lb = channelToLinear(b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function cvdContrastRatio(hexA: string, hexB: string, m: Matrix3x3): number {
  const la = simulatedLuminance(hexA, m);
  const lb = simulatedLuminance(hexB, m);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// =============================================================================
// Geometry-Aware Canvas2D Recording & Supersampled 1-Bit Rasterization Harness
// =============================================================================

interface PathPoint {
  readonly x: number;
  readonly y: number;
}

interface SubpathRecord {
  readonly pts: PathPoint[];
  closed: boolean;
}

interface RasterShape {
  readonly type: 'fill' | 'stroke';
  readonly subpaths: readonly SubpathRecord[];
  readonly lineWidth: number;
  readonly lineCap: string;
  readonly lineJoin: string;
  readonly miterLimit: number;
}

interface RecordedMarkerArc {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly op: 'fill' | 'stroke';
  readonly style: string;
}

interface RecordedStrokeSegment {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly lineWidth: number;
  readonly lineCap: string;
  readonly strokeIndex: number;
}

interface MarkerRecordedCtx {
  readonly ctx: CanvasRenderingContext2D;
  readonly geometryOps: string[];
  readonly coarseGeometryOps: string[];
  readonly paintColors: string[];
  readonly strokeColors: string[];
  readonly strokeLineWidths: number[];
  readonly strokeLineCaps: string[];
  readonly fillColors: string[];
  readonly dashCalls: readonly (readonly number[])[];
  readonly strokedSubpaths: number[];
  readonly recordedArcs: readonly RecordedMarkerArc[];
  readonly recordedStrokeSegments: readonly RecordedStrokeSegment[];
  readonly recordedFillPolygons: readonly (readonly PathPoint[])[];
  readonly minX: () => number;
  readonly maxX: () => number;
  readonly minY: () => number;
  readonly maxY: () => number;
  readonly maxStrokeExpandedExtent: (cx: number, cy: number) => number;
  readonly rasterize1Bit: (cx: number, cy: number, size: number) => Float32Array;
  readonly saveDepth: () => number;
}

function pointInPolygon(px: number, py: number, pts: readonly PathPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i]!.x;
    const yi = pts[i]!.y;
    const xj = pts[j]!.x;
    const yj = pts[j]!.y;
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function createMarkerRecordingCtx(): MarkerRecordedCtx {
  const geometryOps: string[] = [];
  const coarseGeometryOps: string[] = [];
  const paintColors: string[] = [];
  const strokeColors: string[] = [];
  const strokeLineWidths: number[] = [];
  const strokeLineCaps: string[] = [];
  const fillColors: string[] = [];
  const dashCalls: (readonly number[])[] = [];
  const strokedSubpaths: number[] = [];
  const recordedArcs: RecordedMarkerArc[] = [];
  const recordedStrokeSegments: RecordedStrokeSegment[] = [];
  const recordedFillPolygons: (readonly PathPoint[])[] = [];
  const shapes: RasterShape[] = [];
  let pendingArcs: Array<{ readonly x: number; readonly y: number; readonly radius: number }> = [];

  let depth = 0;
  let tx = 0;
  let ty = 0;
  let currentLineWidth = 1;
  let currentLineCap = 'butt';
  let currentLineJoin = 'miter';
  let currentMiterLimit = 10;
  let currentStrokeStyle = '';
  let currentFillStyle = '';
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let exactMinX = Number.POSITIVE_INFINITY;
  let exactMaxX = Number.NEGATIVE_INFINITY;
  let exactMinY = Number.POSITIVE_INFINITY;
  let exactMaxY = Number.NEGATIVE_INFINITY;
  let currentPathMoveCount = 0;

  let currentSubpaths: SubpathRecord[] = [];
  let activeSubpath: SubpathRecord | null = null;

  interface StackFrame {
    readonly tx: number;
    readonly ty: number;
    readonly lineWidth: number;
    readonly lineCap: string;
    readonly lineJoin: string;
    readonly miterLimit: number;
    readonly strokeStyle: string;
    readonly fillStyle: string;
  }
  const stack: StackFrame[] = [];

  const recordVertex = (wx: number, wy: number): void => {
    if (wx < minX) minX = wx;
    if (wx > maxX) maxX = wx;
    if (wy < minY) minY = wy;
    if (wy > maxY) maxY = wy;
  };

  const expandExactBounds = (wx: number, wy: number): void => {
    if (wx < exactMinX) exactMinX = wx;
    if (wx > exactMaxX) exactMaxX = wx;
    if (wy < exactMinY) exactMinY = wy;
    if (wy > exactMaxY) exactMaxY = wy;
  };

  const expandStrokeBounds = (
    subpaths: readonly SubpathRecord[],
    lw: number,
    cap: string,
    join: string,
    miterLim: number,
  ): void => {
    const half = lw * 0.5;
    for (const sp of subpaths) {
      const pts = sp.pts;
      const n = pts.length;
      if (n === 0) continue;
      for (let i = 0; i < n; i += 1) {
        const pt = pts[i]!;
        const px = pt.x;
        const py = pt.y;
        if (!sp.closed && (i === 0 || i === n - 1) && n >= 2) {
          const neighbor = i === 0 ? pts[1]! : pts[n - 2]!;
          const dx = px - neighbor.x;
          const dy = py - neighbor.y;
          const len = Math.hypot(dx, dy) || 1;
          const ux = dx / len;
          const uy = dy / len;
          const nx = -uy;
          const ny = ux;
          if (cap === 'square') {
            expandExactBounds(px + (ux + nx) * half, py + (uy + ny) * half);
            expandExactBounds(px + (ux - nx) * half, py + (uy - ny) * half);
          } else if (cap === 'butt') {
            expandExactBounds(px + nx * half, py + ny * half);
            expandExactBounds(px - nx * half, py - ny * half);
          } else {
            expandExactBounds(px - half, py - half);
            expandExactBounds(px + half, py + half);
          }
        } else {
          const prev = pts[(i - 1 + n) % n];
          const next = pts[(i + 1) % n];
          if (prev !== undefined && next !== undefined && (sp.closed || (i > 0 && i < n - 1))) {
            const v1x = px - prev.x;
            const v1y = py - prev.y;
            const v2x = next.x - px;
            const v2y = next.y - py;
            const l1 = Math.hypot(v1x, v1y);
            const l2 = Math.hypot(v2x, v2y);
            if (l1 > 1e-6 && l2 > 1e-6) {
              const u1x = v1x / l1;
              const u1y = v1y / l1;
              const u2x = v2x / l2;
              const u2y = v2y / l2;
              const dot = -u1x * u2x + -u1y * u2y;
              const sinHalf = Math.sqrt(Math.max(0, (1 - dot) * 0.5));
              if (join === 'miter' && sinHalf > 1e-4 && 1 / sinHalf <= miterLim) {
                const miterLen = half / sinHalf;
                const bx = u1x - u2x;
                const by = u1y - u2y;
                const bl = Math.hypot(bx, by);
                if (bl > 1e-6) {
                  expandExactBounds(px + (bx / bl) * miterLen, py + (by / bl) * miterLen);
                }
              }
            }
          }
          expandExactBounds(px - half, py - half);
          expandExactBounds(px + half, py + half);
        }
      }
    }
  };

  const mock = {
    get strokeStyle(): string {
      return currentStrokeStyle;
    },
    set strokeStyle(v: string) {
      currentStrokeStyle = String(v);
    },
    get fillStyle(): string {
      return currentFillStyle;
    },
    set fillStyle(v: string) {
      currentFillStyle = String(v);
    },
    get lineWidth(): number {
      return currentLineWidth;
    },
    set lineWidth(v: number) {
      currentLineWidth = v;
    },
    get lineCap(): string {
      return currentLineCap;
    },
    set lineCap(v: string) {
      currentLineCap = v;
    },
    get lineJoin(): string {
      return currentLineJoin;
    },
    set lineJoin(v: string) {
      currentLineJoin = v;
    },
    get miterLimit(): number {
      return currentMiterLimit;
    },
    set miterLimit(v: number) {
      currentMiterLimit = v;
    },
    globalAlpha: 1,
    save(): void {
      depth += 1;
      stack.push({
        tx,
        ty,
        lineWidth: currentLineWidth,
        lineCap: currentLineCap,
        lineJoin: currentLineJoin,
        miterLimit: currentMiterLimit,
        strokeStyle: currentStrokeStyle,
        fillStyle: currentFillStyle,
      });
    },
    restore(): void {
      depth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        tx = prev.tx;
        ty = prev.ty;
        currentLineWidth = prev.lineWidth;
        currentLineCap = prev.lineCap;
        currentLineJoin = prev.lineJoin;
        currentMiterLimit = prev.miterLimit;
        currentStrokeStyle = prev.strokeStyle;
        currentFillStyle = prev.fillStyle;
      }
    },
    translate(dx: number, dy: number): void {
      tx += dx;
      ty += dy;
    },
    scale(): void {},
    rotate(): void {},
    beginPath(): void {
      currentPathMoveCount = 0;
      currentSubpaths = [];
      activeSubpath = null;
      pendingArcs = [];
      geometryOps.push('beginPath');
      coarseGeometryOps.push('beginPath');
    },
    closePath(): void {
      if (activeSubpath !== null) {
        activeSubpath.closed = true;
      }
      geometryOps.push('closePath');
      coarseGeometryOps.push('closePath');
    },
    moveTo(x: number, y: number): void {
      currentPathMoveCount += 1;
      const wx = x + tx;
      const wy = y + ty;
      recordVertex(wx, wy);
      activeSubpath = { pts: [{ x: wx, y: wy }], closed: false };
      currentSubpaths.push(activeSubpath);
      geometryOps.push(`M(${wx.toFixed(2)},${wy.toFixed(2)})`);
      coarseGeometryOps.push(`M(${Math.round(wx)},${Math.round(wy)})`);
    },
    lineTo(x: number, y: number): void {
      const wx = x + tx;
      const wy = y + ty;
      recordVertex(wx, wy);
      if (activeSubpath === null) {
        activeSubpath = { pts: [], closed: false };
        currentSubpaths.push(activeSubpath);
      }
      activeSubpath.pts.push({ x: wx, y: wy });
      geometryOps.push(`L(${wx.toFixed(2)},${wy.toFixed(2)})`);
      coarseGeometryOps.push(`L(${Math.round(wx)},${Math.round(wy)})`);
    },
    arc(x: number, y: number, radius: number, startAngle: number, endAngle: number, ccw = false): void {
      const wx = x + tx;
      const wy = y + ty;
      pendingArcs.push({ x: wx, y: wy, radius });
      let start = startAngle;
      let end = endAngle;
      if (!ccw) {
        while (end < start) end += Math.PI * 2;
      } else {
        while (end > start) end -= Math.PI * 2;
      }
      const steps = Math.max(24, Math.ceil((Math.abs(end - start) * 16) / 4) * 4);
      if (activeSubpath === null) {
        activeSubpath = { pts: [], closed: false };
        currentSubpaths.push(activeSubpath);
      }
      for (let i = 0; i <= steps; i += 1) {
        const a = start + (end - start) * (i / steps);
        const px = wx + Math.cos(a) * radius;
        const py = wy + Math.sin(a) * radius;
        recordVertex(px, py);
        activeSubpath.pts.push({ x: px, y: py });
      }
      geometryOps.push(
        `A(${wx.toFixed(2)},${wy.toFixed(2)},${radius.toFixed(2)},${startAngle.toFixed(2)},${endAngle.toFixed(2)},${ccw ? 1 : 0})`,
      );
      coarseGeometryOps.push(
        `A(${Math.round(wx)},${Math.round(wy)},${Math.round(radius)},${startAngle.toFixed(1)},${endAngle.toFixed(1)})`,
      );
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      const wx = x + tx;
      const wy = y + ty;
      recordVertex(cpx + tx, cpy + ty);
      recordVertex(wx, wy);
      if (activeSubpath === null) {
        activeSubpath = { pts: [], closed: false };
        currentSubpaths.push(activeSubpath);
      }
      activeSubpath.pts.push({ x: wx, y: wy });
      geometryOps.push(`Q(${(cpx + tx).toFixed(2)},${(cpy + ty).toFixed(2)},${wx.toFixed(2)},${wy.toFixed(2)})`);
      coarseGeometryOps.push(`Q(${Math.round(wx)},${Math.round(wy)})`);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
      const wx = x + tx;
      const wy = y + ty;
      recordVertex(cp1x + tx, cp1y + ty);
      recordVertex(cp2x + tx, cp2y + ty);
      recordVertex(wx, wy);
      if (activeSubpath === null) {
        activeSubpath = { pts: [], closed: false };
        currentSubpaths.push(activeSubpath);
      }
      activeSubpath.pts.push({ x: wx, y: wy });
      geometryOps.push(`C(${wx.toFixed(2)},${wy.toFixed(2)})`);
      coarseGeometryOps.push(`C(${Math.round(wx)},${Math.round(wy)})`);
    },
    stroke(): void {
      const strokeIndex = strokeLineWidths.length;
      paintColors.push(currentStrokeStyle);
      strokeColors.push(currentStrokeStyle);
      strokeLineWidths.push(currentLineWidth);
      strokeLineCaps.push(currentLineCap);
      strokedSubpaths.push(currentPathMoveCount);
      for (const a of pendingArcs) {
        recordedArcs.push({ ...a, op: 'stroke', style: currentStrokeStyle });
      }
      const cloned: SubpathRecord[] = currentSubpaths.map((sp) => ({
        pts: sp.pts.slice(),
        closed: sp.closed,
      }));
      for (const sp of cloned) {
        const segCount = sp.pts.length < 2 ? 0 : sp.closed ? sp.pts.length : sp.pts.length - 1;
        for (let i = 0; i < segCount; i += 1) {
          const p0 = sp.pts[i]!;
          const p1 = sp.pts[(i + 1) % sp.pts.length]!;
          recordedStrokeSegments.push({
            x0: p0.x,
            y0: p0.y,
            x1: p1.x,
            y1: p1.y,
            lineWidth: currentLineWidth,
            lineCap: currentLineCap,
            strokeIndex,
          });
        }
      }
      expandStrokeBounds(cloned, currentLineWidth, currentLineCap, currentLineJoin, currentMiterLimit);
      shapes.push({
        type: 'stroke',
        subpaths: cloned,
        lineWidth: currentLineWidth,
        lineCap: currentLineCap,
        lineJoin: currentLineJoin,
        miterLimit: currentMiterLimit,
      });
      geometryOps.push('stroke');
      coarseGeometryOps.push('stroke');
    },
    fill(): void {
      paintColors.push(currentFillStyle);
      fillColors.push(currentFillStyle);
      for (const a of pendingArcs) {
        recordedArcs.push({ ...a, op: 'fill', style: currentFillStyle });
      }
      const cloned: SubpathRecord[] = currentSubpaths.map((sp) => {
        for (const pt of sp.pts) {
          expandExactBounds(pt.x, pt.y);
        }
        const ptsCopy = sp.pts.slice();
        recordedFillPolygons.push(ptsCopy);
        return { pts: ptsCopy, closed: true };
      });
      shapes.push({
        type: 'fill',
        subpaths: cloned,
        lineWidth: 0,
        lineCap: 'butt',
        lineJoin: 'miter',
        miterLimit: 10,
      });
      geometryOps.push('fill');
      coarseGeometryOps.push('fill');
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      const wx0 = x + tx;
      const wy0 = y + ty;
      const wx1 = wx0 + w;
      const wy1 = wy0 + h;
      const half = currentLineWidth * 0.5;
      recordVertex(wx0, wy0);
      recordVertex(wx1, wy1);
      expandExactBounds(wx0 - half, wy0 - half);
      expandExactBounds(wx1 + half, wy1 + half);
      shapes.push({
        type: 'stroke',
        subpaths: [
          {
            pts: [
              { x: wx0, y: wy0 },
              { x: wx1, y: wy0 },
              { x: wx1, y: wy1 },
              { x: wx0, y: wy1 },
            ],
            closed: true,
          },
        ],
        lineWidth: currentLineWidth,
        lineCap: 'square',
        lineJoin: 'miter',
        miterLimit: currentMiterLimit,
      });
      paintColors.push(currentStrokeStyle);
      strokeColors.push(currentStrokeStyle);
      strokeLineWidths.push(currentLineWidth);
      strokeLineCaps.push('square');
      geometryOps.push(`SR(${wx0.toFixed(2)},${wy0.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)})`);
      coarseGeometryOps.push(`SR(${Math.round(wx0)},${Math.round(wy0)},${Math.round(w)},${Math.round(h)})`);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      const wx0 = x + tx;
      const wy0 = y + ty;
      const wx1 = wx0 + w;
      const wy1 = wy0 + h;
      recordVertex(wx0, wy0);
      recordVertex(wx1, wy1);
      expandExactBounds(wx0, wy0);
      expandExactBounds(wx1, wy1);
      shapes.push({
        type: 'fill',
        subpaths: [
          {
            pts: [
              { x: wx0, y: wy0 },
              { x: wx1, y: wy0 },
              { x: wx1, y: wy1 },
              { x: wx0, y: wy1 },
            ],
            closed: true,
          },
        ],
        lineWidth: 0,
        lineCap: 'butt',
        lineJoin: 'miter',
        miterLimit: 10,
      });
      paintColors.push(currentFillStyle);
      fillColors.push(currentFillStyle);
      geometryOps.push(`FR(${wx0.toFixed(2)},${wy0.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)})`);
      coarseGeometryOps.push(`FR(${Math.round(wx0)},${Math.round(wy0)},${Math.round(w)},${Math.round(h)})`);
    },
    setLineDash(segments: readonly number[]): void {
      dashCalls.push(segments);
    },
  };

  const rasterize1Bit = (cx: number, cy: number, size: number): Float32Array => {
    const dim = Math.max(1, Math.round(size));
    const ss = dim <= 24 ? 4 : 2;
    const grid = new Float32Array(dim * dim);
    const originX = cx - dim * 0.5;
    const originY = cy - dim * 0.5;
    for (let py = 0; py < dim; py += 1) {
      for (let px = 0; px < dim; px += 1) {
        let hits = 0;
        for (let sy = 0; sy < ss; sy += 1) {
          for (let sx = 0; sx < ss; sx += 1) {
            const x = originX + px + (sx + 0.5) / ss;
            const y = originY + py + (sy + 0.5) / ss;
            let covered = false;
            for (const sh of shapes) {
              if (sh.type === 'fill') {
                for (const sp of sh.subpaths) {
                  if (sp.pts.length >= 3 && pointInPolygon(x, y, sp.pts)) {
                    covered = true;
                    break;
                  }
                }
              } else {
                const half = sh.lineWidth * 0.5;
                for (const sp of sh.subpaths) {
                  const pts = sp.pts;
                  const segCount = sp.closed ? pts.length : pts.length - 1;
                  for (let i = 0; i < segCount; i += 1) {
                    const p1 = pts[i]!;
                    const p2 = pts[(i + 1) % pts.length]!;
                    const isStart = !sp.closed && i === 0;
                    const isEnd = !sp.closed && i === segCount - 1;
                    const dx = p2.x - p1.x;
                    const dy = p2.y - p1.y;
                    const len = Math.hypot(dx, dy);
                    if (len < 1e-6) continue;
                    const ux = dx / len;
                    const uy = dy / len;
                    const proj = (x - p1.x) * ux + (y - p1.y) * uy;
                    const perp = Math.abs(-(x - p1.x) * uy + (y - p1.y) * ux);
                    if (proj >= 0 && proj <= len && perp <= half) {
                      covered = true;
                      break;
                    }
                    if (isStart && sh.lineCap === 'square' && proj >= -half && proj <= 0 && perp <= half) {
                      covered = true;
                      break;
                    }
                    if (isEnd && sh.lineCap === 'square' && proj >= len && proj <= len + half && perp <= half) {
                      covered = true;
                      break;
                    }
                    if (isStart && sh.lineCap === 'round' && Math.hypot(x - p1.x, y - p1.y) <= half) {
                      covered = true;
                      break;
                    }
                    if (isEnd && sh.lineCap === 'round' && Math.hypot(x - p2.x, y - p2.y) <= half) {
                      covered = true;
                      break;
                    }
                    if (!isStart && Math.hypot(x - p1.x, y - p1.y) <= half) {
                      covered = true;
                      break;
                    }
                  }
                  if (covered) break;
                }
              }
              if (covered) break;
            }
            if (covered) hits += 1;
          }
        }
        grid[py * dim + px] = hits / (ss * ss);
      }
    }
    return grid;
  };

  return {
    ctx: mock as unknown as CanvasRenderingContext2D,
    geometryOps,
    coarseGeometryOps,
    paintColors,
    strokeColors,
    strokeLineWidths,
    strokeLineCaps,
    fillColors,
    dashCalls,
    strokedSubpaths,
    recordedArcs,
    recordedStrokeSegments,
    recordedFillPolygons,
    minX: () => minX,
    maxX: () => maxX,
    minY: () => minY,
    maxY: () => maxY,
    maxStrokeExpandedExtent: (cx: number, cy: number) => {
      if (!Number.isFinite(exactMinX)) return 0;
      return Math.max(
        Math.abs(exactMinX - cx),
        Math.abs(exactMaxX - cx),
        Math.abs(exactMinY - cy),
        Math.abs(exactMaxY - cy),
      );
    },
    rasterize1Bit,
    saveDepth: () => depth,
  };
}

// =============================================================================
// Spy DOM & Tile Viewport Recording Harness (for StaticDungeonCache Tests)
// =============================================================================

interface RecordedViewportOp {
  readonly op: string;
  readonly geometry: string;
  readonly style?: string;
  readonly x?: number;
  readonly y?: number;
}

interface SpyTileCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedViewportOp[];
  readonly styles: string[];
  readonly clipRects: Array<{ readonly x: number; readonly y: number; readonly w: number; readonly h: number }>;
  readonly counts: {
    stroke: number;
    fill: number;
    fillRect: number;
    strokeRect: number;
    clearRect: number;
    clip: number;
    drawImage: number;
  };
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function createSpyTileCtx(): SpyTileCtxHandle {
  const ops: RecordedViewportOp[] = [];
  const styles: string[] = [];
  const clipRects: Array<{ readonly x: number; readonly y: number; readonly w: number; readonly h: number }> = [];
  let pendingRects: Array<{ readonly x: number; readonly y: number; readonly w: number; readonly h: number }> = [];
  const counts = {
    stroke: 0,
    fill: 0,
    fillRect: 0,
    strokeRect: 0,
    clearRect: 0,
    clip: 0,
    drawImage: 0,
  };

  let saveDepth = 0;
  let fillStyle: unknown = '';
  let strokeStyle: unknown = '';
  let lineWidth = 1;
  let globalAlpha = 1;
  let globalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;

  interface StackFrame {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    globalAlpha: number;
    globalCompositeOperation: string;
    tx: number;
    ty: number;
  }
  const stack: StackFrame[] = [];

  const fmtStyle = (s: unknown): string => {
    if (typeof s === 'string') return s;
    if (s !== null && typeof s === 'object' && '__gradKey' in s) {
      return String((s as { __gradKey: string }).__gradKey);
    }
    return 'obj';
  };

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      globalCompositeOperation = v;
    },
    save(): void {
      saveDepth += 1;
      stack.push({ fillStyle, strokeStyle, lineWidth, globalAlpha, globalCompositeOperation, tx, ty });
      ops.push({ op: 'save', geometry: 'save' });
    },
    restore(): void {
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        globalAlpha = prev.globalAlpha;
        globalCompositeOperation = prev.globalCompositeOperation;
        tx = prev.tx;
        ty = prev.ty;
      }
      ops.push({ op: 'restore', geometry: 'restore' });
    },
    translate(x: number, y: number): void {
      tx += x;
      ty += y;
      ops.push({ op: 'translate', geometry: `translate(${x.toFixed(1)},${y.toFixed(1)})` });
    },
    scale(sx: number, sy: number): void {
      ops.push({ op: 'scale', geometry: `scale(${sx.toFixed(2)},${sy.toFixed(2)})` });
    },
    rotate(a: number): void {
      ops.push({ op: 'rotate', geometry: `rotate(${a.toFixed(2)})` });
    },
    beginPath(): void {
      pendingRects = [];
      ops.push({ op: 'beginPath', geometry: 'beginPath' });
    },
    closePath(): void {
      ops.push({ op: 'closePath', geometry: 'closePath' });
    },
    moveTo(x: number, y: number): void {
      ops.push({ op: 'moveTo', geometry: `M(${(x + tx).toFixed(1)},${(y + ty).toFixed(1)})`, x: x + tx, y: y + ty });
    },
    lineTo(x: number, y: number): void {
      ops.push({ op: 'lineTo', geometry: `L(${(x + tx).toFixed(1)},${(y + ty).toFixed(1)})`, x: x + tx, y: y + ty });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      ops.push({
        op: 'qCurve',
        geometry: `Q(${(cpx + tx).toFixed(1)},${(cpy + ty).toFixed(1)},${(x + tx).toFixed(1)},${(y + ty).toFixed(1)})`,
        x: x + tx,
        y: y + ty,
      });
    },
    bezierCurveTo(): void {
      ops.push({ op: 'bezier', geometry: 'bezier' });
    },
    arc(x: number, y: number, r: number, s: number, e: number): void {
      ops.push({
        op: 'arc',
        geometry: `A(${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${r.toFixed(1)},${s.toFixed(2)},${e.toFixed(2)})`,
        x: x + tx,
        y: y + ty,
      });
    },
    rect(x: number, y: number, w: number, h: number): void {
      const rx = x + tx;
      const ry = y + ty;
      pendingRects.push({ x: rx, y: ry, w, h });
      ops.push({ op: 'rect', geometry: `R(${rx.toFixed(1)},${ry.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})`, x: rx, y: ry });
    },
    clip(): void {
      counts.clip += 1;
      for (const r of pendingRects) {
        clipRects.push(r);
      }
      ops.push({ op: 'clip', geometry: 'clip' });
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      counts.clearRect += 1;
      ops.push({ op: 'clearRect', geometry: `CR(${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})` });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      counts.fillRect += 1;
      const s = fmtStyle(fillStyle);
      styles.push(s);
      ops.push({
        op: 'fillRect',
        geometry: `FR(${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})`,
        style: s,
        x: x + tx,
        y: y + ty,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      counts.strokeRect += 1;
      const s = fmtStyle(strokeStyle);
      styles.push(s);
      ops.push({
        op: 'strokeRect',
        geometry: `SR(${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})`,
        style: s,
        x: x + tx,
        y: y + ty,
      });
    },
    fill(): void {
      counts.fill += 1;
      const s = fmtStyle(fillStyle);
      styles.push(s);
      ops.push({ op: 'fill', geometry: 'fill', style: s });
    },
    stroke(): void {
      counts.stroke += 1;
      const s = fmtStyle(strokeStyle);
      styles.push(s);
      ops.push({ op: 'stroke', geometry: 'stroke', style: s });
    },
    drawImage(_img: unknown, dx: number, dy: number, dw?: number, dh?: number): void {
      counts.drawImage += 1;
      ops.push({
        op: 'drawImage',
        geometry:
          dw !== undefined && dh !== undefined
            ? `DI(${dx.toFixed(1)},${dy.toFixed(1)},${dw.toFixed(1)},${dh.toFixed(1)})`
            : `DI(${dx.toFixed(1)},${dy.toFixed(1)})`,
      });
    },
    setLineDash(): void {},
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      const stops: string[] = [];
      const grad = {
        __gradKey: `L(${Math.round(x0)},${Math.round(y0)},${Math.round(x1)},${Math.round(y1)})`,
        addColorStop(offset: number, color: string) {
          stops.push(`${offset}:${color}`);
          grad.__gradKey = `L(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
    createRadialGradient() {
      const stops: string[] = [];
      const grad = {
        __gradKey: 'R()',
        addColorStop(offset: number, color: string) {
          stops.push(`${offset}:${color}`);
          grad.__gradKey = `R(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    ops,
    styles,
    clipRects,
    counts,
    getSaveDepth: () => saveDepth,
    reset: () => {
      ops.length = 0;
      styles.length = 0;
      clipRects.length = 0;
      pendingRects = [];
      counts.stroke = 0;
      counts.fill = 0;
      counts.fillRect = 0;
      counts.strokeRect = 0;
      counts.clearRect = 0;
      counts.clip = 0;
      counts.drawImage = 0;
    },
  };
}

interface FakeCanvasElement {
  width: number;
  height: number;
  readonly ctxHandle: SpyTileCtxHandle;
  getContext(kind: string): CanvasRenderingContext2D | null;
}

interface InstalledSpyDom {
  readonly createdCanvases: FakeCanvasElement[];
  readonly findStaticDungeonCanvas: (vpW?: number, vpH?: number) => FakeCanvasElement | undefined;
  readonly restore: () => void;
}

function installSpyDom(): InstalledSpyDom {
  const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const createdCanvases: FakeCanvasElement[] = [];

  const fakeDocument = {
    createElement(tag: string) {
      if (tag.toLowerCase() === 'canvas') {
        const ctxHandle = createSpyTileCtx();
        const canvas: FakeCanvasElement = {
          width: 0,
          height: 0,
          ctxHandle,
          getContext(kind: string) {
            return kind === '2d' ? ctxHandle.ctx : null;
          },
        };
        createdCanvases.push(canvas);
        return canvas;
      }
      return {};
    },
  };

  Object.defineProperty(globalThis, 'document', {
    value: fakeDocument,
    configurable: true,
    writable: true,
  });

  return {
    createdCanvases,
    findStaticDungeonCanvas: (vpW = VIEWPORT.width, vpH = VIEWPORT.height) =>
      createdCanvases.find((c) => c.width > vpW && c.height > vpH),
    restore: () => {
      if (prevDocDesc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDocDesc);
      }
    },
  };
}

function extractUniqueRgbaStrings(styles: readonly string[]): string[] {
  const set = new Set<string>();
  const re = /rgba\([^)]+\)/g;
  for (const s of styles) {
    let match: RegExpExecArray | null = re.exec(s);
    while (match !== null) {
      set.add(match[0]);
      match = re.exec(s);
    }
    re.lastIndex = 0;
  }
  return Array.from(set).sort();
}

function buildMarkerTestDungeon(
  width: number,
  height: number,
  overrideCell: (x: number, y: number) => Partial<DungeonRenderCell> | undefined,
  floor: FloorNumber = 1,
): DungeonRenderView {
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const base: DungeonRenderCell = {
        x,
        y,
        walkable: !isBorder,
        fog: isBorder ? 'explored' : 'visible',
        marker: 'none',
        hasLantern: false,
      };
      const patch = overrideCell(x, y);
      cells.push(patch !== undefined ? { ...base, ...patch } : base);
    }
  }
  return {
    floor,
    width,
    height,
    playerX: Math.floor(width / 2),
    playerY: Math.floor(height / 2),
    cells,
  };
}

function extractTileClipSignature(
  ops: readonly RecordedViewportOp[],
  tileX: number,
  tileY: number,
  tileSize: number,
): string[] {
  // Find every drawDungeonTile clipped block matching exact rect (tileX, tileY, tileSize, tileSize),
  // skipping the outer tryIncrementalStaticPatch wrapper (which immediately follows clip with clearRect).
  const targetRect = `R(${tileX.toFixed(1)},${tileY.toFixed(1)},${tileSize.toFixed(1)},${tileSize.toFixed(1)})`;
  const blocks: string[][] = [];
  for (let i = 0; i < ops.length; i += 1) {
    if (
      ops[i]?.op === 'save' &&
      ops[i + 1]?.op === 'beginPath' &&
      ops[i + 2]?.op === 'rect' &&
      ops[i + 2]?.geometry === targetRect &&
      ops[i + 3]?.op === 'clip' &&
      ops[i + 4]?.op !== 'clearRect'
    ) {
      const block: string[] = [];
      let depth = 1;
      block.push('save');
      let j = i + 1;
      while (j < ops.length && depth > 0) {
        const cur = ops[j]!;
        if (cur.op === 'save') depth += 1;
        else if (cur.op === 'restore') depth -= 1;
        block.push(cur.style !== undefined ? `${cur.op}:${cur.geometry}:${cur.style}` : `${cur.op}:${cur.geometry}`);
        j += 1;
      }
      blocks.push(block);
    }
  }
  return blocks[blocks.length - 1] ?? [];
}

let activeDom: InstalledSpyDom | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

function requireDefined<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

// =============================================================================
// 1. Exhaustive Geometry, Bounds, Colorblind-Safe 1-Bit Uniqueness & Purity
// =============================================================================

describe('RoomMarker 1-bit emblem renderer (all 11 active markers across 11/16/24/32/64px)', () => {
  it('draws all 11 active markers with balanced saveDepth, strict bounding-box containment, and 1-bit monochrome purity at 11/16/24/32/64px', () => {
    const cx = 48;
    const cy = 48;
    const sharedDashRefs = new Set<readonly number[]>();

    for (const size of MARKER_SIZES) {
      const half = size * 0.5;
      for (const marker of ALL_ACTIVE_MARKERS) {
        // 1. Default color mode
        const col = createMarkerRecordingCtx();
        drawRoomMarker(col.ctx, marker, cx, cy, size);
        expect(col.saveDepth(), `${marker} color @${size}px saveDepth`).toBe(0);
        expect(col.paintColors.length, `${marker} color @${size}px painted`).toBeGreaterThan(0);
        expect(col.minX(), `${marker} color @${size}px minX`).toBeGreaterThanOrEqual(cx - half - 0.01);
        expect(col.maxX(), `${marker} color @${size}px maxX`).toBeLessThanOrEqual(cx + half + 0.01);
        expect(col.minY(), `${marker} color @${size}px minY`).toBeGreaterThanOrEqual(cy - half - 0.01);
        expect(col.maxY(), `${marker} color @${size}px maxY`).toBeLessThanOrEqual(cy + half + 0.01);

        // 2. Strict 1-bit monochrome mode (default textPrimary)
        const mono = createMarkerRecordingCtx();
        drawRoomMarker(mono.ctx, marker, cx, cy, size, { monochrome: true });
        expect(mono.saveDepth(), `${marker} mono @${size}px saveDepth`).toBe(0);
        expect(mono.paintColors.length, `${marker} mono @${size}px painted`).toBeGreaterThan(0);
        const monoPalette = new Set(mono.paintColors);
        expect(monoPalette.size, `${marker} mono @${size}px single color`).toBe(1);
        expect(monoPalette.has(PALETTE.textPrimary), `${marker} mono @${size}px textPrimary`).toBe(true);
        for (const c of mono.paintColors) {
          expect(c.startsWith('rgba('), `${marker} mono @${size}px no rgba`).toBe(false);
        }
        expect(mono.minX(), `${marker} mono @${size}px minX`).toBeGreaterThanOrEqual(cx - half - 0.01);
        expect(mono.maxX(), `${marker} mono @${size}px maxX`).toBeLessThanOrEqual(cx + half + 0.01);
        expect(mono.minY(), `${marker} mono @${size}px minY`).toBeGreaterThanOrEqual(cy - half - 0.01);
        expect(mono.maxY(), `${marker} mono @${size}px maxY`).toBeLessThanOrEqual(cy + half + 0.01);

        // 3. Strict 1-bit monochrome with custom override color
        const customMono = createMarkerRecordingCtx();
        drawRoomMarker(customMono.ctx, marker, cx, cy, size, { monochrome: true, color: PALETTE.amberBright });
        expect(customMono.saveDepth()).toBe(0);
        expect(new Set(customMono.paintColors)).toEqual(new Set([PALETTE.amberBright]));

        // 4. All 5 new markers also keep EXACT cap/miter stroke-expanded extents strictly inside [-size/2, +size/2]
        if ((NEW_SPECIAL_MARKERS as readonly string[]).includes(marker)) {
          expect(
            mono.maxStrokeExpandedExtent(cx, cy),
            `${marker} @${size}px exact stroke/cap/miter extent must fit inside size/2=${half}`,
          ).toBeLessThanOrEqual(half + 0.01);
          expect(
            col.maxStrokeExpandedExtent(cx, cy),
            `${marker} color @${size}px exact stroke/cap/miter extent must fit inside size/2=${half}`,
          ).toBeLessThanOrEqual(half + 0.01);
        }

        // Track shared EMPTY_LINE_DASH reference (zero per-call array allocations, zero dash reliance)
        for (const segs of [...col.dashCalls, ...mono.dashCalls]) {
          expect(segs.length, `${marker} @${size}px must not use setLineDash patterns`).toBe(0);
          sharedDashRefs.add(segs);
        }
      }
    }

    // Minimap cell icons can render down to 7px..14px (src/ui/hud.ts) — verify zero cap/miter clipping even at 7/8/9/10/12/14px!
    for (const miniSize of [7, 8, 9, 10, 12, 14] as const) {
      const half = miniSize * 0.5;
      for (const marker of NEW_SPECIAL_MARKERS) {
        const rec = createMarkerRecordingCtx();
        drawRoomMarker(rec.ctx, marker, cx, cy, miniSize, { monochrome: true });
        expect(rec.saveDepth()).toBe(0);
        expect(
          rec.maxStrokeExpandedExtent(cx, cy),
          `${marker} minimap @${miniSize}px exact stroke/cap/miter extent must fit inside ${half}`,
        ).toBeLessThanOrEqual(half + 0.01);
      }
    }

    expect(sharedDashRefs.size).toBe(1);
  });

  it('produces 11/11 mutually distinct pure-geometry AND rasterized 1-bit pixel silhouettes in monochrome:true mode at EVERY size (11, 16, 24, 32, 64px)', () => {
    for (const size of MARKER_SIZES) {
      const exactSignatures = new Map<string, string>();
      const coarsePixelSignatures = new Map<string, string>();
      const bitmapSignatures = new Map<string, string>();
      const bitmaps = new Map<string, Uint8Array>();

      for (const marker of ALL_ACTIVE_MARKERS) {
        const rec = createMarkerRecordingCtx();
        drawRoomMarker(rec.ctx, marker, 32, 32, size, { monochrome: true });

        const exactSig = rec.geometryOps.join('|');
        const coarseSig = rec.coarseGeometryOps.join('|');
        const grid = rec.rasterize1Bit(32, 32, size);
        const binary = new Uint8Array(grid.length);
        let bitStr = '';
        let litCount = 0;
        for (let k = 0; k < grid.length; k += 1) {
          const on = grid[k]! >= 0.35 ? 1 : 0;
          binary[k] = on;
          bitStr += on === 1 ? '1' : '0';
          litCount += on;
        }
        expect(litCount, `${marker} @${size}px must rasterize visible 1-bit foreground pixels`).toBeGreaterThan(8);

        expect(
          exactSignatures.has(exactSig),
          `@${size}px exact monochrome geometry collision between "${marker}" and "${exactSignatures.get(exactSig)}"`,
        ).toBe(false);
        exactSignatures.set(exactSig, marker);

        expect(
          coarsePixelSignatures.has(coarseSig),
          `@${size}px integer-pixel silhouette collision between "${marker}" and "${coarsePixelSignatures.get(coarseSig)}"`,
        ).toBe(false);
        coarsePixelSignatures.set(coarseSig, marker);

        expect(
          bitmapSignatures.has(bitStr),
          `@${size}px 1-bit RASTERIZED BITMAP collision between "${marker}" and "${bitmapSignatures.get(bitStr)}"`,
        ).toBe(false);
        bitmapSignatures.set(bitStr, marker);
        bitmaps.set(marker, binary);
      }

      expect(exactSignatures.size, `@${size}px exact distinct monochrome silhouettes`).toBe(11);
      expect(coarsePixelSignatures.size, `@${size}px coarse-pixel distinct monochrome silhouettes`).toBe(11);
      expect(bitmapSignatures.size, `@${size}px 1-bit rasterized distinct silhouettes`).toBe(11);

      // Pairwise 1-bit pixel separation across all 55 pairs (no two markers collapse into near-identical bitmaps)
      const maxAllowedIou = size === 11 ? 0.62 : 0.57;
      const minRequiredHamming = size === 11 ? 18 : size === 16 ? 38 : 60;
      for (let i = 0; i < ALL_ACTIVE_MARKERS.length; i += 1) {
        for (let j = i + 1; j < ALL_ACTIVE_MARKERS.length; j += 1) {
          const mA = ALL_ACTIVE_MARKERS[i]!;
          const mB = ALL_ACTIVE_MARKERS[j]!;
          const a = bitmaps.get(mA)!;
          const b = bitmaps.get(mB)!;
          let inter = 0;
          let union = 0;
          let hamming = 0;
          for (let k = 0; k < a.length; k += 1) {
            if (a[k] === 1 && b[k] === 1) inter += 1;
            if (a[k] === 1 || b[k] === 1) union += 1;
            if (a[k] !== b[k]) hamming += 1;
          }
          const iou = union > 0 ? inter / union : 0;
          expect(
            iou,
            `@${size}px 1-bit IoU(${mA}, ${mB})=${iou.toFixed(3)} exceeds ${maxAllowedIou}`,
          ).toBeLessThanOrEqual(maxAllowedIou);
          expect(
            hamming,
            `@${size}px 1-bit Hamming(${mA}, ${mB})=${hamming} below ${minRequiredHamming}`,
          ).toBeGreaterThanOrEqual(minRequiredHamming);
        }
      }
    }

    // Explicit 1-bit negative-space legibility checks at 11px minimap legend scale:
    // 1) vault must preserve BOTH an open upper chamber row (y=3) AND open lower margin row (y=7) inside its square frame
    const vaultRec = createMarkerRecordingCtx();
    drawRoomMarker(vaultRec.ctx, 'vault', 5.5, 5.5, 11, { monochrome: true });
    const vaultGrid = vaultRec.rasterize1Bit(5.5, 5.5, 11);
    for (const interiorX of [3, 4, 5, 6, 7]) {
      expect(vaultGrid[3 * 11 + interiorX], `vault @11px open upper chamber (${interiorX},3)`).toBeLessThan(0.25);
      expect(vaultGrid[7 * 11 + interiorX], `vault @11px open lower margin (${interiorX},7)`).toBeLessThan(0.25);
    }

    // 2) trap must preserve a crisp open gap row (y=7) between the opposing snare jaws and pressure-plate baseline
    const trapRec = createMarkerRecordingCtx();
    drawRoomMarker(trapRec.ctx, 'trap', 5.5, 5.5, 11, { monochrome: true });
    const trapGrid = trapRec.rasterize1Bit(5.5, 5.5, 11);
    for (let x = 0; x < 11; x += 1) {
      expect(trapGrid[7 * 11 + x], `trap @11px open gap above baseline (${x},7)`).toBeLessThan(0.25);
    }

    // 3) elite must preserve an open horizontal gap separating the 3-prong crown from the crossed halberds at 16px
    const eliteRec = createMarkerRecordingCtx();
    drawRoomMarker(eliteRec.ctx, 'elite', 8, 8, 16, { monochrome: true });
    const eliteGrid = eliteRec.rasterize1Bit(8, 8, 16);
    for (let x = 0; x < 16; x += 1) {
      expect(eliteGrid[6 * 16 + x], `elite @16px open gap under crown (${x},6)`).toBeLessThan(0.25);
    }
  });

  it('scales default stroke lineWidth below 1.5px at compact minimap sizes (<12px) while preserving exact Math.max(1.5, size * 0.095) at >=12px', () => {
    const primaryStrokeMarkers: readonly Exclude<RoomMarker, 'none'>[] = [
      'entrance',
      'encounter',
      'relic',
      'sanctuary',
      'exit',
      'boss',
      'vault',
      'trap',
      'altar',
      'secret',
    ];

    // Compact minimap sizes 7..11.2px scale proportionally down to 1.0..1.288px instead of bloated 1.5px
    for (const size of [7, 8, 9, 9.6, 10, 10.24, 11, 11.2] as const) {
      const expectedLw = Math.max(1.0, size * 0.115);
      expect(expectedLw, `@${size}px expected lw must be strictly below 1.5px`).toBeLessThan(1.5);
      for (const marker of primaryStrokeMarkers) {
        const rec = createMarkerRecordingCtx();
        drawRoomMarker(rec.ctx, marker, 24, 24, size, { monochrome: true });
        expect(rec.strokeLineWidths.length, `${marker} @${size}px stroked`).toBeGreaterThan(0);
        expect(rec.strokeLineWidths[0], `${marker} @${size}px primary stroke lineWidth`).toBeCloseTo(expectedLw, 6);
        expect(rec.strokeLineWidths[0], `${marker} @${size}px primary stroke lineWidth < 1.5`).toBeLessThan(1.5);
        for (const sw of rec.strokeLineWidths) {
          expect(sw, `${marker} @${size}px stroke lineWidth <= primary lw`).toBeLessThanOrEqual(
            expectedLw + 1e-6,
          );
          expect(sw, `${marker} @${size}px stroke lineWidth < 1.5`).toBeLessThan(1.5);
        }
      }

      // Encounter crossed blades and exit staircase must stay <= primary lw at <12px
      const encounterRec = createMarkerRecordingCtx();
      drawRoomMarker(encounterRec.ctx, 'encounter', 24, 24, size, { monochrome: true });
      expect(encounterRec.strokeLineWidths.length).toBe(2);
      expect(encounterRec.strokeLineWidths[1], `encounter @${size}px blades lineWidth`).toBeCloseTo(
        Math.max(0.9, expectedLw * 0.9),
        6,
      );

      const exitRec = createMarkerRecordingCtx();
      drawRoomMarker(exitRec.ctx, 'exit', 24, 24, size, { monochrome: true });
      expect(exitRec.strokeLineWidths.length).toBe(2);
      expect(exitRec.strokeLineWidths[1], `exit @${size}px stair lineWidth`).toBeCloseTo(
        Math.max(0.86, expectedLw * 0.86),
        6,
      );

      // Other emblems.ts exports must also avoid secondary > primary inversion at <12px
      const sealRec = createMarkerRecordingCtx();
      drawClanEmblem(sealRec.ctx, 'seal', 24, 24, size, { monochrome: true });
      expect(sealRec.strokeLineWidths[0]).toBeCloseTo(expectedLw, 6);
      expect(sealRec.strokeLineWidths[1]).toBeCloseTo(Math.max(0.85, expectedLw * 0.85), 6);
      expect(sealRec.strokeLineWidths[1]).toBeLessThanOrEqual(expectedLw + 1e-6);

      const emberRec = createMarkerRecordingCtx();
      drawClanEmblem(emberRec.ctx, 'ember', 24, 24, size, { monochrome: true });
      expect(emberRec.strokeLineWidths[0]).toBeCloseTo(Math.max(1.1, expectedLw * 1.1), 6);

      const shieldRec = createMarkerRecordingCtx();
      drawStatusGlyph(shieldRec.ctx, 'shield', 24, 24, size, { monochrome: true });
      expect(shieldRec.strokeLineWidths[0]).toBeCloseTo(expectedLw, 6);
      expect(shieldRec.strokeLineWidths[1]).toBeCloseTo(Math.max(0.88, expectedLw * 0.88), 6);
      expect(shieldRec.strokeLineWidths[1]).toBeLessThanOrEqual(expectedLw + 1e-6);

      const dungeonRelicRec = createMarkerRecordingCtx();
      drawRelicCategoryEmblem(dungeonRelicRec.ctx, 'dungeon', 24, 24, size, { monochrome: true });
      expect(dungeonRelicRec.strokeLineWidths[0]).toBeCloseTo(expectedLw, 6);
      expect(dungeonRelicRec.strokeLineWidths[2]).toBeCloseTo(Math.max(1.0, expectedLw), 6);
      expect(dungeonRelicRec.strokeLineWidths[2]).toBeLessThanOrEqual(expectedLw + 1e-6);

      const pactRelicRec = createMarkerRecordingCtx();
      drawRelicCategoryEmblem(pactRelicRec.ctx, 'pact', 24, 24, size, { monochrome: true });
      expect(pactRelicRec.strokeLineWidths[0]).toBeCloseTo(expectedLw, 6);
      expect(pactRelicRec.strokeLineWidths[1]).toBeCloseTo(Math.max(0.82, expectedLw * 0.82), 6);
      expect(pactRelicRec.strokeLineWidths[1]).toBeLessThanOrEqual(expectedLw + 1e-6);

      // Vault clasp bar scales cleanly across the entire <12px band
      const vaultRec = createMarkerRecordingCtx();
      drawRoomMarker(vaultRec.ctx, 'vault', 24, 24, size, { monochrome: true });
      expect(vaultRec.strokeLineWidths.length).toBe(2);
      expect(vaultRec.strokeLineWidths[1], `vault @${size}px clasp lineWidth`).toBeCloseTo(
        Math.max(0.9, expectedLw * 0.78),
        6,
      );

      // Elite halberd shafts must also scale down cleanly below 1.25px for <12px instead of exceeding primary lw
      const eliteRec = createMarkerRecordingCtx();
      drawRoomMarker(eliteRec.ctx, 'elite', 24, 24, size, { monochrome: true });
      expect(eliteRec.strokeLineWidths.length).toBe(1);
      expect(eliteRec.strokeLineWidths[0], `elite @${size}px shaft lineWidth`).toBeLessThan(1.25);
      expect(eliteRec.strokeLineWidths[0], `elite @${size}px shaft lineWidth <= primary lw`).toBeLessThanOrEqual(
        expectedLw + 1e-6,
      );
    }

    // Sizes >= 12px remain 100% bit-identical to Math.max(1.5, size * 0.095)
    for (const size of [12, 14, 16, 24, 32, 64] as const) {
      const expectedLw = Math.max(1.5, size * 0.095);
      for (const marker of primaryStrokeMarkers) {
        const rec = createMarkerRecordingCtx();
        drawRoomMarker(rec.ctx, marker, 48, 48, size, { monochrome: true });
        expect(rec.strokeLineWidths.length, `${marker} @${size}px stroked`).toBeGreaterThan(0);
        expect(rec.strokeLineWidths[0], `${marker} @${size}px exact >=12px lineWidth`).toBe(expectedLw);
      }

      const vaultRec = createMarkerRecordingCtx();
      drawRoomMarker(vaultRec.ctx, 'vault', 48, 48, size, { monochrome: true });
      expect(vaultRec.strokeLineWidths[1], `vault @${size}px exact >=12px clasp lineWidth`).toBe(
        Math.max(1.0, expectedLw * 0.68),
      );

      const eliteRec = createMarkerRecordingCtx();
      drawRoomMarker(eliteRec.ctx, 'elite', 48, 48, size, { monochrome: true });
      expect(eliteRec.strokeLineWidths[0], `elite @${size}px exact >=12px shaft lineWidth`).toBe(
        Math.max(1.25, expectedLw * 0.86),
      );

      const encounterRec = createMarkerRecordingCtx();
      drawRoomMarker(encounterRec.ctx, 'encounter', 48, 48, size, { monochrome: true });
      expect(encounterRec.strokeLineWidths[1], `encounter @${size}px exact >=12px blades lineWidth`).toBe(
        Math.max(1.3, expectedLw * 0.9),
      );

      const exitRec = createMarkerRecordingCtx();
      drawRoomMarker(exitRec.ctx, 'exit', 48, 48, size, { monochrome: true });
      expect(exitRec.strokeLineWidths[1], `exit @${size}px exact >=12px stair lineWidth`).toBe(
        Math.max(1.3, expectedLw * 0.86),
      );

      const sealRec = createMarkerRecordingCtx();
      drawClanEmblem(sealRec.ctx, 'seal', 48, 48, size, { monochrome: true });
      expect(sealRec.strokeLineWidths[1]).toBe(Math.max(1.2, expectedLw * 0.85));

      const emberRec = createMarkerRecordingCtx();
      drawClanEmblem(emberRec.ctx, 'ember', 48, 48, size, { monochrome: true });
      expect(emberRec.strokeLineWidths[0]).toBe(Math.max(1.5, expectedLw * 1.1));

      const shieldRec = createMarkerRecordingCtx();
      drawStatusGlyph(shieldRec.ctx, 'shield', 48, 48, size, { monochrome: true });
      expect(shieldRec.strokeLineWidths[1]).toBe(Math.max(1.3, expectedLw * 0.88));

      const dungeonRelicRec = createMarkerRecordingCtx();
      drawRelicCategoryEmblem(dungeonRelicRec.ctx, 'dungeon', 48, 48, size, { monochrome: true });
      expect(dungeonRelicRec.strokeLineWidths[2]).toBe(Math.max(1.3, expectedLw));

      const pactRelicRec = createMarkerRecordingCtx();
      drawRelicCategoryEmblem(pactRelicRec.ctx, 'pact', 48, 48, size, { monochrome: true });
      expect(pactRelicRec.strokeLineWidths[1]).toBe(Math.max(1.2, expectedLw * 0.82));
    }

    // Explicit valid lineWidth overrides are honored at both compact (<12px) and standard (>=12px) sizes
    for (const size of [9, 10, 16] as const) {
      const customRec = createMarkerRecordingCtx();
      drawRoomMarker(customRec.ctx, 'trap', 24, 24, size, { monochrome: true, lineWidth: 2.25 });
      expect(customRec.strokeLineWidths[0], `trap @${size}px explicit lineWidth`).toBe(2.25);

      // Invalid lineWidth options fall back cleanly to the size-resolved default
      const expectedFallback = size < 12 ? Math.max(1.0, size * 0.115) : Math.max(1.5, size * 0.095);
      for (const badLw of [0, -1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        const fallbackRec = createMarkerRecordingCtx();
        drawRoomMarker(fallbackRec.ctx, 'trap', 24, 24, size, { monochrome: true, lineWidth: badLw });
        expect(fallbackRec.strokeLineWidths[0], `trap @${size}px invalid lw=${badLw} fallback`).toBeCloseTo(
          expectedFallback,
          6,
        );
      }
    }

    // Strict cap/miter bounds (<= size/2) & pure 1-bit monochrome across all 11 sizes x all 11 markers (mono + color)
    const cx = 48;
    const cy = 48;
    for (const size of [7, 8, 9, 10, 11, 12, 14, 16, 24, 32, 64] as const) {
      const half = size * 0.5;
      for (const marker of ALL_ACTIVE_MARKERS) {
        const mono = createMarkerRecordingCtx();
        drawRoomMarker(mono.ctx, marker, cx, cy, size, { monochrome: true });
        expect(mono.saveDepth(), `${marker} mono @${size}px saveDepth`).toBe(0);
        expect(new Set(mono.paintColors), `${marker} mono @${size}px pure 1-bit`).toEqual(
          new Set([PALETTE.textPrimary]),
        );
        for (const c of mono.paintColors) {
          expect(c.startsWith('rgba('), `${marker} mono @${size}px no rgba`).toBe(false);
        }
        expect(
          mono.maxStrokeExpandedExtent(cx, cy),
          `${marker} mono @${size}px exact cap/miter extent must stay strictly <= ${half}`,
        ).toBeLessThanOrEqual(half);

        const col = createMarkerRecordingCtx();
        drawRoomMarker(col.ctx, marker, cx, cy, size);
        expect(col.saveDepth(), `${marker} color @${size}px saveDepth`).toBe(0);
        expect(
          col.maxStrokeExpandedExtent(cx, cy),
          `${marker} color @${size}px exact cap/miter extent must stay strictly <= ${half}`,
        ).toBeLessThanOrEqual(half);
      }
    }
  });

  it('maintains 11/11 distinct 1-bit rasterized silhouettes, pairwise IoU/Hamming separation, open negative space, and exact bounds at 9px and 10px minimap scales', () => {
    const newSet = new Set<string>(NEW_SPECIAL_MARKERS);

    for (const size of [9, 10] as const) {
      const half = size * 0.5;
      const exactSignatures = new Map<string, string>();
      const bitmapSignatures = new Map<string, string>();
      const bitmaps = new Map<string, Uint8Array>();

      for (const marker of ALL_ACTIVE_MARKERS) {
        const mono = createMarkerRecordingCtx();
        drawRoomMarker(mono.ctx, marker, 32, 32, size, { monochrome: true });
        expect(mono.saveDepth(), `${marker} mono @${size}px saveDepth`).toBe(0);
        expect(new Set(mono.paintColors), `${marker} mono @${size}px pure 1-bit`).toEqual(
          new Set([PALETTE.textPrimary]),
        );
        expect(mono.minX(), `${marker} @${size}px minX`).toBeGreaterThanOrEqual(32 - half - 0.01);
        expect(mono.maxX(), `${marker} @${size}px maxX`).toBeLessThanOrEqual(32 + half + 0.01);
        expect(mono.minY(), `${marker} @${size}px minY`).toBeGreaterThanOrEqual(32 - half - 0.01);
        expect(mono.maxY(), `${marker} @${size}px maxY`).toBeLessThanOrEqual(32 + half + 0.01);

        if (newSet.has(marker)) {
          expect(
            mono.maxStrokeExpandedExtent(32, 32),
            `${marker} mono @${size}px exact cap/miter extent`,
          ).toBeLessThanOrEqual(half + 0.01);

          const col = createMarkerRecordingCtx();
          drawRoomMarker(col.ctx, marker, 32, 32, size);
          expect(col.saveDepth(), `${marker} color @${size}px saveDepth`).toBe(0);
          expect(
            col.maxStrokeExpandedExtent(32, 32),
            `${marker} color @${size}px exact cap/miter extent`,
          ).toBeLessThanOrEqual(half + 0.01);
        }

        const exactSig = mono.geometryOps.join('|');
        const grid = mono.rasterize1Bit(32, 32, size);
        const binary = new Uint8Array(grid.length);
        let bitStr = '';
        let litCount = 0;
        for (let k = 0; k < grid.length; k += 1) {
          const on = grid[k]! >= 0.35 ? 1 : 0;
          binary[k] = on;
          bitStr += on === 1 ? '1' : '0';
          litCount += on;
        }
        expect(litCount, `${marker} @${size}px visible foreground pixels`).toBeGreaterThan(8);

        expect(
          exactSignatures.has(exactSig),
          `@${size}px exact monochrome geometry collision: ${marker} vs ${exactSignatures.get(exactSig)}`,
        ).toBe(false);
        exactSignatures.set(exactSig, marker);

        expect(
          bitmapSignatures.has(bitStr),
          `@${size}px 1-bit rasterized bitmap collision: ${marker} vs ${bitmapSignatures.get(bitStr)}`,
        ).toBe(false);
        bitmapSignatures.set(bitStr, marker);
        bitmaps.set(marker, binary);

        // Verify left-right symmetry on all 5 new markers at compact scales
        if (newSet.has(marker)) {
          for (let y = 0; y < size; y += 1) {
            for (let x = 0; x < size; x += 1) {
              expect(
                grid[y * size + x],
                `${marker} @${size}px horizontal mirror symmetry at (${x},${y})`,
              ).toBeCloseTo(grid[y * size + (size - 1 - x)]!, 5);
            }
          }
        }
      }

      expect(exactSignatures.size, `@${size}px 11 distinct exact silhouettes`).toBe(11);
      expect(bitmapSignatures.size, `@${size}px 11 distinct 1-bit bitmaps`).toBe(11);

      // Pairwise 1-bit pixel separation across all 55 pairs (stricter bar for every pair involving any new marker)
      const maxAllIou = size === 9 ? 0.60 : 0.64;
      const minAllHamming = 16;
      const maxNewIou = size === 9 ? 0.55 : 0.52;
      const minNewHamming = size === 9 ? 18 : 20;

      for (let i = 0; i < ALL_ACTIVE_MARKERS.length; i += 1) {
        for (let j = i + 1; j < ALL_ACTIVE_MARKERS.length; j += 1) {
          const mA = ALL_ACTIVE_MARKERS[i]!;
          const mB = ALL_ACTIVE_MARKERS[j]!;
          const a = bitmaps.get(mA)!;
          const b = bitmaps.get(mB)!;
          let inter = 0;
          let union = 0;
          let hamming = 0;
          for (let k = 0; k < a.length; k += 1) {
            if (a[k] === 1 && b[k] === 1) inter += 1;
            if (a[k] === 1 || b[k] === 1) union += 1;
            if (a[k] !== b[k]) hamming += 1;
          }
          const iou = union > 0 ? inter / union : 0;
          const involvesNew = newSet.has(mA) || newSet.has(mB);
          const allowedIou = involvesNew ? maxNewIou : maxAllIou;
          const requiredHamming = involvesNew ? minNewHamming : minAllHamming;

          expect(
            iou,
            `@${size}px 1-bit IoU(${mA}, ${mB})=${iou.toFixed(3)} exceeds ${allowedIou}`,
          ).toBeLessThanOrEqual(allowedIou);
          expect(
            hamming,
            `@${size}px 1-bit Hamming(${mA}, ${mB})=${hamming} below ${requiredHamming}`,
          ).toBeGreaterThanOrEqual(requiredHamming);
        }
      }
    }

    // Explicit 1-bit internal negative-space checks for all 5 new markers at 9px & 10px:
    const rasterMarker = (marker: NewSpecialMarker, size: number): Float32Array => {
      const rec = createMarkerRecordingCtx();
      const c = size * 0.5;
      drawRoomMarker(rec.ctx, marker, c, c, size, { monochrome: true });
      return rec.rasterize1Bit(c, c, size);
    };

    // 1) vault: open upper chamber AND open lower margin inside the coffer frame at 9px & 10px
    const vault9 = rasterMarker('vault', 9);
    for (const x of [2, 3, 4, 5, 6]) {
      expect(vault9[2 * 9 + x], `vault @9px open upper chamber (${x},2)`).toBeLessThan(0.25);
      expect(vault9[6 * 9 + x], `vault @9px open lower margin (${x},6)`).toBeLessThan(0.25);
    }
    const vault10 = rasterMarker('vault', 10);
    for (const x of [2, 3, 4, 5, 6, 7]) {
      expect(vault10[2 * 10 + x], `vault @10px open upper chamber (${x},2)`).toBeLessThan(0.25);
      expect(vault10[7 * 10 + x], `vault @10px open lower margin (${x},7)`).toBeLessThan(0.25);
    }

    // 2) trap: open horizontal gap separating snare jaws from pressure-plate baseline at 9px & 10px
    const trap9 = rasterMarker('trap', 9);
    for (let x = 0; x < 9; x += 1) {
      expect(trap9[6 * 9 + x], `trap @9px open gap row (${x},6)`).toBeLessThan(0.25);
    }
    const trap10 = rasterMarker('trap', 10);
    for (let x = 0; x < 10; x += 1) {
      expect(trap10[6 * 10 + x], `trap @10px open gap row (${x},6)`).toBeLessThan(0.25);
      expect(trap10[7 * 10 + x], `trap @10px open gap row (${x},7)`).toBeLessThan(0.25);
    }

    // 3) altar: open crescent chalice interior around offering diamond at 9px, 10px & 11px
    const altar9 = rasterMarker('altar', 9);
    for (const x of [3, 4, 5]) {
      expect(altar9[4 * 9 + x], `altar @9px open chalice interior (${x},4)`).toBeLessThan(0.25);
    }
    const altar10 = rasterMarker('altar', 10);
    for (const x of [3, 4, 5, 6]) {
      expect(altar10[4 * 10 + x], `altar @10px open chalice interior (${x},4)`).toBeLessThan(0.25);
    }
    const altar11 = rasterMarker('altar', 11);
    for (const x of [3, 4, 5, 6, 7]) {
      expect(altar11[4 * 11 + x], `altar @11px open chalice interior (${x},4)`).toBeLessThan(0.25);
    }

    // 4) elite: open horizontal gap separating 3-prong crown from crossed halberds at 9px, 10px & 11px
    const elite9 = rasterMarker('elite', 9);
    for (let x = 0; x < 9; x += 1) {
      expect(elite9[3 * 9 + x], `elite @9px open gap under crown (${x},3)`).toBeLessThan(0.25);
    }
    const elite10 = rasterMarker('elite', 10);
    for (let x = 0; x < 10; x += 1) {
      expect(elite10[3 * 10 + x], `elite @10px open gap under crown (${x},3)`).toBeLessThan(0.25);
      expect(elite10[4 * 10 + x], `elite @10px open gap under crown (${x},4)`).toBeLessThan(0.25);
    }
    const elite11 = rasterMarker('elite', 11);
    for (let x = 0; x < 11; x += 1) {
      expect(elite11[4 * 11 + x], `elite @11px open gap under crown (${x},4)`).toBeLessThan(0.25);
    }

    // 5) secret: open doorway arch-break gap separating crown from jambs at 9px, 10px & 11px
    const secret9 = rasterMarker('secret', 9);
    for (let x = 0; x < 9; x += 1) {
      expect(secret9[3 * 9 + x], `secret @9px open arch-break gap (${x},3)`).toBeLessThan(0.25);
    }
    const secret10 = rasterMarker('secret', 10);
    for (let x = 0; x < 10; x += 1) {
      expect(secret10[3 * 10 + x], `secret @10px open arch-break gap (${x},3)`).toBeLessThan(0.25);
    }
    const secret11 = rasterMarker('secret', 11);
    for (let x = 0; x < 11; x += 1) {
      expect(secret11[3 * 11 + x], `secret @11px open arch-break gap (${x},3)`).toBeLessThan(0.25);
    }

    // 6) Unified sub-12 compact continuity: real fractional minimap sizes (9.6, 10.24, 10.5, 11.2px)
    //    must NOT suffer a size-inversion cliff or sanctuary/vault IoU spike across (10, 12)
    for (const fracSize of [9.6, 10.24, 10.5, 11.2] as const) {
      const dim = Math.round(fracSize);
      const half = fracSize * 0.5;
      const fracBitmaps = new Map<string, Uint8Array>();

      for (const marker of ALL_ACTIVE_MARKERS) {
        const rec = createMarkerRecordingCtx();
        drawRoomMarker(rec.ctx, marker, 32, 32, fracSize, { monochrome: true });
        expect(rec.saveDepth(), `${marker} @${fracSize}px saveDepth`).toBe(0);
        expect(
          rec.maxStrokeExpandedExtent(32, 32),
          `${marker} @${fracSize}px exact cap/miter extent <= ${half}`,
        ).toBeLessThanOrEqual(half);

        const grid = rec.rasterize1Bit(32, 32, fracSize);
        const binary = new Uint8Array(grid.length);
        for (let k = 0; k < grid.length; k += 1) {
          binary[k] = grid[k]! >= 0.35 ? 1 : 0;
        }
        fracBitmaps.set(marker, binary);

        if (newSet.has(marker)) {
          for (let y = 0; y < dim; y += 1) {
            for (let x = 0; x < dim; x += 1) {
              expect(
                grid[y * dim + x],
                `${marker} @${fracSize}px horizontal mirror symmetry at (${x},${y})`,
              ).toBeCloseTo(grid[y * dim + (dim - 1 - x)]!, 5);
            }
          }
        }
      }

      for (let i = 0; i < ALL_ACTIVE_MARKERS.length; i += 1) {
        for (let j = i + 1; j < ALL_ACTIVE_MARKERS.length; j += 1) {
          const mA = ALL_ACTIVE_MARKERS[i]!;
          const mB = ALL_ACTIVE_MARKERS[j]!;
          if (!newSet.has(mA) && !newSet.has(mB)) continue;
          const a = fracBitmaps.get(mA)!;
          const b = fracBitmaps.get(mB)!;
          let inter = 0;
          let union = 0;
          let hamming = 0;
          for (let k = 0; k < a.length; k += 1) {
            if (a[k] === 1 && b[k] === 1) inter += 1;
            if (a[k] === 1 || b[k] === 1) union += 1;
            if (a[k] !== b[k]) hamming += 1;
          }
          const iou = union > 0 ? inter / union : 0;
          expect(
            iou,
            `@${fracSize}px 1-bit IoU(${mA}, ${mB})=${iou.toFixed(3)} exceeds 0.55`,
          ).toBeLessThanOrEqual(0.55);
          expect(
            hamming,
            `@${fracSize}px 1-bit Hamming(${mA}, ${mB})=${hamming} below 22`,
          ).toBeGreaterThanOrEqual(22);
        }
      }
    }

    // Monotonic extent growth across 9 -> 10 -> 10.24 -> 11 -> 11.2px (no size-inversion cliff for any new marker)
    for (const marker of NEW_SPECIAL_MARKERS) {
      let prevExtent = 0;
      for (const s of [9, 10, 10.24, 11, 11.2] as const) {
        const rec = createMarkerRecordingCtx();
        drawRoomMarker(rec.ctx, marker, 32, 32, s, { monochrome: true });
        const ext = rec.maxStrokeExpandedExtent(32, 32);
        expect(
          ext,
          `${marker} extent must scale monotonically across <12px (${s}px=${ext.toFixed(3)} vs prev=${prevExtent.toFixed(3)})`,
        ).toBeGreaterThan(prevExtent);
        prevExtent = ext;
      }
    }
  });

  it('keeps relic inner dot clearance >= 0.5px and color halo strictly inside the diamond across compact minimap sizes (7..11px)', () => {
    const cx = 32;
    const cy = 32;
    const compactSizes = [7, 7.5, 8, 9, 9.6, 10, 10.24, 11, 11.2, 11.99] as const;

    const pointToSegmentDist = (px: number, py: number, seg: RecordedStrokeSegment): number => {
      const dx = seg.x1 - seg.x0;
      const dy = seg.y1 - seg.y0;
      const lenSq = dx * dx + dy * dy;
      if (lenSq <= 1e-12) return Math.hypot(px - seg.x0, py - seg.y0);
      const t = Math.max(0, Math.min(1, ((px - seg.x0) * dx + (py - seg.y0) * dy) / lenSq));
      return Math.hypot(px - (seg.x0 + t * dx), py - (seg.y0 + t * dy));
    };

    const measureActualDiamondApothem = (
      segs: readonly RecordedStrokeSegment[],
      px: number,
      py: number,
      r: number,
      label: string,
    ): number => {
      expect(segs, `${label} 4 diamond edges`).toHaveLength(4);
      let minApothem = Number.POSITIVE_INFINITY;
      for (const seg of segs) {
        // Every diamond vertex lies on one cardinal axis at distance 0.90*r from center
        const ax0 = Math.abs(seg.x0 - cx);
        const ay0 = Math.abs(seg.y0 - cy);
        expect(Math.max(ax0, ay0), `${label} vertex major axis = 0.90*r`).toBeCloseTo(0.90 * r, 6);
        expect(Math.min(ax0, ay0), `${label} vertex minor axis = 0 (rotated diamond, not square)`).toBeCloseTo(0, 6);
        const dist = pointToSegmentDist(px, py, seg);
        if (dist < minApothem) minApothem = dist;
      }
      expect(minApothem, `${label} measured apothem matches 0.90*r/sqrt(2)`).toBeCloseTo((0.90 * r) / Math.SQRT2, 6);
      return minApothem;
    };

    for (const size of compactSizes) {
      const r = size * 0.42;
      const expectedLw = Math.max(1.0, size * 0.115);

      // 1. Monochrome mode: single filled dot arc only (no halo)
      const mono = createMarkerRecordingCtx();
      drawRoomMarker(mono.ctx, 'relic', cx, cy, size, { monochrome: true });
      expect(mono.saveDepth(), `relic mono @${size}px saveDepth`).toBe(0);
      expect(mono.strokeLineWidths, `relic mono @${size}px stroke count`).toHaveLength(1);
      expect(mono.strokeLineWidths[0], `relic mono @${size}px diamond lw`).toBeCloseTo(expectedLw, 6);

      const monoFillArcs = mono.recordedArcs.filter((a) => a.op === 'fill');
      expect(monoFillArcs, `relic mono @${size}px single inner dot arc`).toHaveLength(1);
      const monoDot = monoFillArcs[0]!;
      const monoDotR = monoDot.radius;
      expect(monoDot.x).toBeCloseTo(cx, 6);
      expect(monoDot.y).toBeCloseTo(cy, 6);
      const monoApothem = measureActualDiamondApothem(
        mono.recordedStrokeSegments,
        monoDot.x,
        monoDot.y,
        r,
        `relic mono @${size}px`,
      );
      const monoInnerApothem = monoApothem - mono.strokeLineWidths[0]! * 0.5;
      expect(monoDotR, `relic mono @${size}px visible dot floor`).toBeGreaterThanOrEqual(0.72 - 1e-9);
      expect(
        monoInnerApothem - monoDotR,
        `relic mono @${size}px inner dot clearance (${(monoInnerApothem - monoDotR).toFixed(4)}px) must be >= 0.5px`,
      ).toBeGreaterThanOrEqual(0.5);

      // 2. Color mode: inner halo arc + solid dot arc, both strictly contained inside measured diamond inner apothem
      const col = createMarkerRecordingCtx();
      drawRoomMarker(col.ctx, 'relic', cx, cy, size);
      expect(col.saveDepth(), `relic color @${size}px saveDepth`).toBe(0);
      expect(col.strokeLineWidths, `relic color @${size}px stroke count`).toHaveLength(1);
      expect(col.strokeLineWidths[0], `relic color @${size}px diamond lw`).toBeCloseTo(expectedLw, 6);

      const colFillArcs = col.recordedArcs.filter((a) => a.op === 'fill');
      expect(colFillArcs, `relic color @${size}px halo + dot arcs`).toHaveLength(2);
      const haloArc = colFillArcs[0]!;
      const dotArc = colFillArcs[1]!;
      expect(haloArc.x).toBeCloseTo(cx, 6);
      expect(haloArc.y).toBeCloseTo(cy, 6);
      expect(dotArc.x).toBeCloseTo(cx, 6);
      expect(dotArc.y).toBeCloseTo(cy, 6);
      expect(haloArc.style, `relic color @${size}px halo fill style`).toBe(withAlpha(PALETTE.jadeBright, 0.28));
      expect(dotArc.style, `relic color @${size}px dot fill style`).toBe(PALETTE.jadeBright);
      expect(dotArc.radius, `relic color @${size}px dot matches mono dot`).toBeCloseTo(monoDotR, 6);

      const colApothem = measureActualDiamondApothem(
        col.recordedStrokeSegments,
        dotArc.x,
        dotArc.y,
        r,
        `relic color @${size}px`,
      );
      const colInnerApothem = colApothem - col.strokeLineWidths[0]! * 0.5;
      const colOuterApothem = colApothem + col.strokeLineWidths[0]! * 0.5;
      expect(
        colInnerApothem - dotArc.radius,
        `relic color @${size}px inner dot clearance (${(colInnerApothem - dotArc.radius).toFixed(4)}px) must be >= 0.5px`,
      ).toBeGreaterThanOrEqual(0.5);
      expect(
        haloArc.radius,
        `relic color @${size}px halo (${haloArc.radius.toFixed(4)}px) must stay <= outer diamond apothem (${colOuterApothem.toFixed(4)}px)`,
      ).toBeLessThanOrEqual(colOuterApothem);
      expect(
        haloArc.radius,
        `relic color @${size}px halo (${haloArc.radius.toFixed(4)}px) must stay cleanly <= inner diamond apothem (${colInnerApothem.toFixed(4)}px)`,
      ).toBeLessThanOrEqual(colInnerApothem);
      expect(col.maxStrokeExpandedExtent(cx, cy), `relic color @${size}px bounds <= ${size * 0.5}`).toBeLessThanOrEqual(
        size * 0.5,
      );
    }

    // Custom color override at live 7px scale keeps identical compact dot/halo radii with tinted alpha halo
    const tinted7 = createMarkerRecordingCtx();
    drawRoomMarker(tinted7.ctx, 'relic', cx, cy, 7, { color: PALETTE.amberBright });
    const tintedArcs = tinted7.recordedArcs.filter((a) => a.op === 'fill');
    expect(tintedArcs).toHaveLength(2);
    expect(tintedArcs[0]!.style).toBe(withAlpha(PALETTE.amberBright, 0.28));
    expect(tintedArcs[1]!.style).toBe(PALETTE.amberBright);
    expect(tintedArcs[1]!.radius).toBeCloseTo(0.72, 6);
    expect(tintedArcs[0]!.radius).toBeCloseTo(0.72 * 1.85, 6);

    // 1-bit rasterized negative-space ring verification across all integer compact minimap scales (7..11px)
    const relicRingChecks: readonly {
      readonly size: number;
      readonly litDot: readonly (readonly [number, number])[];
      readonly openRing: readonly (readonly [number, number])[];
      readonly maxRingCoverage: number;
    }[] = [
      {
        size: 7,
        litDot: [[3, 3]],
        openRing: [
          [3, 2],
          [2, 3],
          [4, 3],
          [3, 4],
        ],
        maxRingCoverage: 0.25,
      },
      {
        size: 8,
        litDot: [
          [3, 3],
          [4, 3],
          [3, 4],
          [4, 4],
        ],
        openRing: [
          [3, 2],
          [4, 2],
          [2, 3],
          [5, 3],
          [2, 4],
          [5, 4],
          [3, 5],
          [4, 5],
        ],
        maxRingCoverage: 0.25,
      },
      {
        size: 9,
        litDot: [[4, 4]],
        openRing: [
          [4, 3],
          [3, 4],
          [5, 4],
          [4, 5],
          [3, 3],
          [5, 3],
          [3, 5],
          [5, 5],
        ],
        maxRingCoverage: 0.3,
      },
      {
        size: 10,
        litDot: [
          [4, 4],
          [5, 4],
          [4, 5],
          [5, 5],
        ],
        openRing: [
          [4, 3],
          [5, 3],
          [3, 4],
          [6, 4],
          [3, 5],
          [6, 5],
          [4, 6],
          [5, 6],
        ],
        maxRingCoverage: 0.25,
      },
      {
        size: 11,
        litDot: [[5, 5]],
        openRing: [
          [5, 3],
          [3, 5],
          [7, 5],
          [5, 7],
          [4, 4],
          [6, 4],
          [4, 6],
          [6, 6],
        ],
        maxRingCoverage: 0.25,
      },
    ];
    for (const chk of relicRingChecks) {
      const rec = createMarkerRecordingCtx();
      const c = chk.size * 0.5;
      drawRoomMarker(rec.ctx, 'relic', c, c, chk.size, { monochrome: true });
      const grid = rec.rasterize1Bit(c, c, chk.size);
      for (const [dx, dy] of chk.litDot) {
        expect(grid[dy * chk.size + dx], `relic @${chk.size}px lit center dot (${dx},${dy})`).toBeGreaterThanOrEqual(
          0.35,
        );
      }
      for (const [rx, ry] of chk.openRing) {
        expect(
          grid[ry * chk.size + rx],
          `relic @${chk.size}px open negative-space ring (${rx},${ry})`,
        ).toBeLessThan(chk.maxRingCoverage);
      }
    }
  });

  it('keeps entrance double-lintel vertical gap >= 0.5px, seamless pillar joins, and strict [-size/2, +size/2] containment across compact minimap sizes (7..11px)', () => {
    const cx = 32;
    const cy = 32;
    const compactSizes = [7, 7.5, 7.99, 8, 9, 9.6, 10, 10.24, 11, 11.2, 11.99] as const;
    let prevExtentMono = 0;
    let prevExtentColor = 0;

    for (const size of compactSizes) {
      const half = size * 0.5;
      const expectedLw = Math.max(1.0, size * 0.115);

      for (const monochrome of [true, false] as const) {
        const mode = monochrome ? 'mono' : 'color';
        const rec = createMarkerRecordingCtx();
        drawRoomMarker(rec.ctx, 'entrance', cx, cy, size, monochrome ? { monochrome: true } : undefined);
        expect(rec.saveDepth(), `entrance ${mode} @${size}px saveDepth`).toBe(0);
        expect(rec.strokeLineWidths, `entrance ${mode} @${size}px single stroke call`).toHaveLength(1);
        expect(rec.strokeLineWidths[0], `entrance ${mode} @${size}px lw`).toBeCloseTo(expectedLw, 6);
        expect(rec.recordedStrokeSegments, `entrance ${mode} @${size}px 4 stone gate segments`).toHaveLength(4);

        const horizontals = rec.recordedStrokeSegments
          .filter((s) => Math.abs(s.y0 - s.y1) < 1e-6 && Math.abs(s.x0 - s.x1) > 1e-6)
          .sort((a, b) => a.y0 - b.y0);
        const verticals = rec.recordedStrokeSegments
          .filter((s) => Math.abs(s.x0 - s.x1) < 1e-6 && Math.abs(s.y0 - s.y1) > 1e-6)
          .sort((a, b) => a.x0 - b.x0);
        expect(horizontals, `entrance ${mode} @${size}px 2 horizontal lintels`).toHaveLength(2);
        expect(verticals, `entrance ${mode} @${size}px 2 vertical pillars`).toHaveLength(2);

        const topBeam = horizontals[0]!;
        const tieBeam = horizontals[1]!;
        const leftPillar = verticals[0]!;
        const rightPillar = verticals[1]!;
        const lw = topBeam.lineWidth;
        const lintelGap = Math.abs(tieBeam.y0 - topBeam.y0) - lw;
        expect(
          lintelGap,
          `entrance ${mode} @${size}px lintel negative-space gap (${lintelGap.toFixed(4)}px) must be >= 0.5px`,
        ).toBeGreaterThanOrEqual(0.5);

        // Eastern stone gate proportions & horizontal symmetry: overhanging topBeam > tieBeam > twin pillars
        const topHalfW = Math.abs(topBeam.x1 - topBeam.x0) * 0.5;
        const tieHalfW = Math.abs(tieBeam.x1 - tieBeam.x0) * 0.5;
        const pillarHalfX = (rightPillar.x0 - leftPillar.x0) * 0.5;
        expect((topBeam.x0 + topBeam.x1) * 0.5, `entrance ${mode} @${size}px topBeam centered`).toBeCloseTo(cx, 6);
        expect((tieBeam.x0 + tieBeam.x1) * 0.5, `entrance ${mode} @${size}px tieBeam centered`).toBeCloseTo(cx, 6);
        expect((leftPillar.x0 + rightPillar.x0) * 0.5, `entrance ${mode} @${size}px pillars centered`).toBeCloseTo(
          cx,
          6,
        );
        expect(topHalfW, `entrance ${mode} @${size}px topBeam overhangs tieBeam`).toBeGreaterThan(tieHalfW);
        expect(tieHalfW, `entrance ${mode} @${size}px tieBeam spans outside pillars`).toBeGreaterThan(pillarHalfX);
        expect(pillarHalfX, `entrance ${mode} @${size}px pillars separated`).toBeGreaterThan(lw);

        // Pillars must connect seamlessly at topY and extend well below lintelY
        for (const pillar of verticals) {
          expect(Math.min(pillar.y0, pillar.y1), `entrance ${mode} @${size}px pillar connects to topY`).toBeCloseTo(
            topBeam.y0,
            6,
          );
          expect(
            Math.max(pillar.y0, pillar.y1) - tieBeam.y0,
            `entrance ${mode} @${size}px pillar descends past tie-beam`,
          ).toBeGreaterThan(lw);
        }

        // Every stroke vertex + lw/2 AND exact cap/miter bounds stay strictly within [-size/2, +size/2]
        for (const seg of rec.recordedStrokeSegments) {
          for (const [vx, vy] of [
            [seg.x0, seg.y0],
            [seg.x1, seg.y1],
          ] as const) {
            expect(
              Math.abs(vx - cx) + lw * 0.5,
              `entrance ${mode} @${size}px vertex X+lw/2 within ${half}`,
            ).toBeLessThanOrEqual(half);
            expect(
              Math.abs(vy - cy) + lw * 0.5,
              `entrance ${mode} @${size}px vertex Y+lw/2 within ${half}`,
            ).toBeLessThanOrEqual(half);
          }
        }
        const extent = rec.maxStrokeExpandedExtent(cx, cy);
        expect(extent, `entrance ${mode} @${size}px exact stroke-expanded extent within ${half}`).toBeLessThanOrEqual(
          half,
        );
        // Extent must scale monotonically across <12px (no size-inversion cliff across 7.99 -> 8.00)
        if (monochrome) {
          expect(
            extent,
            `entrance mono @${size}px extent (${extent.toFixed(4)}px) must exceed prior (${prevExtentMono.toFixed(4)}px)`,
          ).toBeGreaterThan(prevExtentMono);
          prevExtentMono = extent;
        } else {
          expect(
            extent,
            `entrance color @${size}px extent (${extent.toFixed(4)}px) must exceed prior (${prevExtentColor.toFixed(4)}px)`,
          ).toBeGreaterThan(prevExtentColor);
          prevExtentColor = extent;
        }
      }
    }

    // 1-bit rasterized double-lintel verification at 7, 8, 9, 10, 11px:
    // lit top overhanging beam -> open dark lintel slot -> lit lower tie-beam
    const gapChecks: readonly {
      readonly size: number;
      readonly topYRow: number;
      readonly gapRows: readonly number[];
      readonly tieYRow: number;
      readonly innerXs: readonly number[];
    }[] = [
      { size: 7, topYRow: 0, gapRows: [1, 2], tieYRow: 3, innerXs: [3] },
      { size: 8, topYRow: 1, gapRows: [2], tieYRow: 3, innerXs: [3, 4] },
      { size: 9, topYRow: 1, gapRows: [2], tieYRow: 3, innerXs: [3, 4, 5] },
      { size: 10, topYRow: 1, gapRows: [2], tieYRow: 3, innerXs: [4, 5] },
      { size: 11, topYRow: 2, gapRows: [3], tieYRow: 4, innerXs: [4, 5, 6] },
    ];
    for (const chk of gapChecks) {
      const rec = createMarkerRecordingCtx();
      const c = chk.size * 0.5;
      drawRoomMarker(rec.ctx, 'entrance', c, c, chk.size, { monochrome: true });
      const grid = rec.rasterize1Bit(c, c, chk.size);
      for (const gx of chk.innerXs) {
        expect(
          grid[chk.topYRow * chk.size + gx],
          `entrance @${chk.size}px lit top beam (${gx},${chk.topYRow})`,
        ).toBeGreaterThanOrEqual(0.35);
        for (const gapY of chk.gapRows) {
          expect(
            grid[gapY * chk.size + gx],
            `entrance @${chk.size}px open lintel slot (${gx},${gapY})`,
          ).toBeLessThan(0.35);
        }
        expect(
          grid[chk.tieYRow * chk.size + gx],
          `entrance @${chk.size}px lit tie-beam (${gx},${chk.tieYRow})`,
        ).toBeGreaterThanOrEqual(0.35);
      }
    }

    // Live 1x DPR integer-centered minimap cell alignment (cellSize=4 -> cy integer) and subpixel phases at 7px:
    // must preserve a clean dark lintel slot between top beam and lower tie-beam across all vertical phases
    const ent7Int = createMarkerRecordingCtx();
    drawRoomMarker(ent7Int.ctx, 'entrance', 4, 4, 7, { monochrome: true });
    const ent7IntGrid = ent7Int.rasterize1Bit(4, 4, 8);
    for (const gx of [3, 4]) {
      expect(ent7IntGrid[1 * 8 + gx], `entrance @7px integer-center lit top beam (${gx},1)`).toBeGreaterThanOrEqual(
        0.35,
      );
      expect(ent7IntGrid[2 * 8 + gx], `entrance @7px integer-center open lintel slot (${gx},2)`).toBeLessThan(0.35);
      expect(ent7IntGrid[3 * 8 + gx], `entrance @7px integer-center lit tie-beam (${gx},3)`).toBeGreaterThanOrEqual(
        0.35,
      );
    }
    for (const subCy of [3.5, 3.75, 4.0, 4.25] as const) {
      const subRec = createMarkerRecordingCtx();
      drawRoomMarker(subRec.ctx, 'entrance', 4, subCy, 7, { monochrome: true });
      const subGrid = subRec.rasterize1Bit(4, 4, 8);
      let seenTop = false;
      let seenGap = false;
      let seenTie = false;
      for (let gy = 0; gy < 8; gy += 1) {
        const cov = subGrid[gy * 8 + 3]!;
        if (!seenTop && cov >= 0.35) seenTop = true;
        else if (seenTop && !seenGap && cov < 0.35) seenGap = true;
        else if (seenGap && !seenTie && cov >= 0.35) seenTie = true;
      }
      expect(
        seenTop && seenGap && seenTie,
        `entrance @7px subpixel phase cy=${subCy} must render lit top -> open dark lintel slot -> lit tie-beam`,
      ).toBe(true);
    }
  });

  it('keeps exit compact staircase endpoints >= 0.45px clear of inner arch legs (accounting for actual lineCap), preserves riser/tread spacing, and stays within [-size/2, +size/2] across <12px', () => {
    const cx = 32;
    const cy = 32;
    const compactSizes = [7, 7.5, 8, 9, 9.6, 10, 10.24, 11, 11.2, 11.99] as const;
    let prevExtentMono = 0;
    let prevExtentColor = 0;

    for (const size of compactSizes) {
      const half = size * 0.5;
      const expectedLw = Math.max(1.0, size * 0.115);
      const expectedStairLw = Math.max(0.86, expectedLw * 0.86);

      for (const monochrome of [true, false] as const) {
        const mode = monochrome ? 'mono' : 'color';
        const rec = createMarkerRecordingCtx();
        rec.ctx.lineCap = 'round';
        drawRoomMarker(rec.ctx, 'exit', cx, cy, size, monochrome ? { monochrome: true } : undefined);
        expect(rec.saveDepth(), `exit ${mode} @${size}px saveDepth`).toBe(0);
        expect(rec.ctx.lineCap, `exit ${mode} @${size}px restores caller lineCap`).toBe('round');
        expect(rec.strokeLineWidths, `exit ${mode} @${size}px 2 stroke calls (arch + stairs)`).toHaveLength(2);
        expect(rec.strokeLineCaps, `exit ${mode} @${size}px arch keeps square cap, compact stairs use butt cap`).toEqual(
          ['square', 'butt'],
        );
        expect(rec.strokeLineWidths[0], `exit ${mode} @${size}px arch lw`).toBeCloseTo(expectedLw, 6);
        expect(rec.strokeLineWidths[1], `exit ${mode} @${size}px stair lw`).toBeCloseTo(expectedStairLw, 6);

        // Parse recorded arch leg vertical segments (stroke 0) and compute inner leg edges
        const archSegs = rec.recordedStrokeSegments.filter((s) => s.strokeIndex === 0);
        const archLegs = archSegs
          .filter((s) => Math.abs(s.x0 - s.x1) < 1e-6 && Math.abs(s.y0 - s.y1) > 1e-6)
          .sort((a, b) => a.x0 - b.x0);
        expect(archLegs, `exit ${mode} @${size}px 2 vertical arch legs`).toHaveLength(2);
        const archLw = rec.strokeLineWidths[0]!;
        const leftArchInnerEdge = archLegs[0]!.x0 + archLw * 0.5;
        const rightArchInnerEdge = archLegs[1]!.x0 - archLw * 0.5;
        const archLegBottomInk = Math.max(archLegs[0]!.y0, archLegs[0]!.y1) + archLw * 0.5;
        expect((archLegs[0]!.x0 + archLegs[1]!.x0) * 0.5, `exit ${mode} @${size}px arch centered`).toBeCloseTo(cx, 6);

        const archArcs = rec.recordedArcs.filter((a) => a.op === 'stroke');
        expect(archArcs, `exit ${mode} @${size}px 1 arch crown arc`).toHaveLength(1);
        const archArc = archArcs[0]!;
        expect(archArc.radius, `exit ${mode} @${size}px arch radius matches legs`).toBeCloseTo(
          (archLegs[1]!.x0 - archLegs[0]!.x0) * 0.5,
          6,
        );

        // Parse recorded staircase segments (stroke 1): 3 horizontal treads + 2 vertical risers
        const stairSegs = rec.recordedStrokeSegments.filter((s) => s.strokeIndex === 1);
        expect(stairSegs, `exit ${mode} @${size}px 5 staircase polyline segments`).toHaveLength(5);
        const treads = stairSegs
          .filter((s) => Math.abs(s.y0 - s.y1) < 1e-6 && Math.abs(s.x0 - s.x1) > 1e-6)
          .sort((a, b) => a.y0 - b.y0);
        const risers = stairSegs
          .filter((s) => Math.abs(s.x0 - s.x1) < 1e-6 && Math.abs(s.y0 - s.y1) > 1e-6)
          .sort((a, b) => a.x0 - b.x0);
        expect(treads, `exit ${mode} @${size}px 3 staircase treads`).toHaveLength(3);
        expect(risers, `exit ${mode} @${size}px 2 staircase risers`).toHaveLength(2);

        // Account for actual recorded lineCap on the staircase stroke ('butt' adds 0, 'square'/'round' adds stairLw/2)
        const stairLw = rec.strokeLineWidths[1]!;
        const stairCap = rec.strokeLineCaps[1]!;
        expect(
          new Set(stairSegs.map((s) => s.lineCap)),
          `exit ${mode} @${size}px consistent staircase lineCap`,
        ).toEqual(new Set([stairCap]));
        const capExtension = stairCap === 'butt' ? 0 : stairLw * 0.5;

        const stairLeftInkX = Math.min(treads[0]!.x0, treads[0]!.x1) - capExtension;
        const stairRightInkX = Math.max(treads[2]!.x0, treads[2]!.x1) + capExtension;
        const leftClearance = stairLeftInkX - leftArchInnerEdge;
        const rightClearance = rightArchInnerEdge - stairRightInkX;

        expect(
          leftClearance,
          `exit ${mode} @${size}px left staircase clearance (${leftClearance.toFixed(4)}px, cap=${stairCap}) must be >= 0.45px`,
        ).toBeGreaterThanOrEqual(0.45);
        expect(
          rightClearance,
          `exit ${mode} @${size}px right staircase clearance (${rightClearance.toFixed(4)}px, cap=${stairCap}) must be >= 0.45px`,
        ).toBeGreaterThanOrEqual(0.45);

        // Step 1 upper-left ink corner must also stay >= 0.45px inside the curved arch crown
        const step1TopLeftY = treads[0]!.y0 - stairLw * 0.5;
        const radialClearance =
          archArc.radius - archLw * 0.5 - Math.hypot(stairLeftInkX - archArc.x, step1TopLeftY - archArc.y);
        expect(
          radialClearance,
          `exit ${mode} @${size}px step-1 radial clearance (${radialClearance.toFixed(4)}px) must be >= 0.45px`,
        ).toBeGreaterThanOrEqual(0.45);

        // Risers, treads, and outer step protrusions must remain cleanly separated & legible
        const riserGap = risers[1]!.x0 - risers[0]!.x0 - stairLw;
        expect(riserGap, `exit ${mode} @${size}px riser horizontal gap (${riserGap.toFixed(4)}px) > 0`).toBeGreaterThan(
          0,
        );
        expect(
          Math.abs(treads[0]!.x1 - treads[0]!.x0) - stairLw * 0.5,
          `exit ${mode} @${size}px step 1 tread protrudes beyond riser 1`,
        ).toBeGreaterThan(0);
        expect(
          Math.abs(treads[2]!.x1 - treads[2]!.x0) - stairLw * 0.5,
          `exit ${mode} @${size}px step 3 tread protrudes beyond riser 2`,
        ).toBeGreaterThan(0);
        expect(
          treads[1]!.y0 - treads[0]!.y0 - stairLw,
          `exit ${mode} @${size}px step 1->2 vertical gap > 0`,
        ).toBeGreaterThan(0);
        expect(
          treads[2]!.y0 - treads[1]!.y0 - stairLw,
          `exit ${mode} @${size}px step 2->3 vertical gap > 0`,
        ).toBeGreaterThan(0);
        expect(
          treads[2]!.y0 + stairLw * 0.5,
          `exit ${mode} @${size}px step 3 stays within arch leg bottom`,
        ).toBeLessThanOrEqual(archLegBottomInk);

        const extent = rec.maxStrokeExpandedExtent(cx, cy);
        expect(extent, `exit ${mode} @${size}px exact stroke-expanded extent within ${half}`).toBeLessThanOrEqual(half);
        if (monochrome) {
          expect(
            extent,
            `exit mono @${size}px extent (${extent.toFixed(4)}px) must exceed prior (${prevExtentMono.toFixed(4)}px)`,
          ).toBeGreaterThan(prevExtentMono);
          prevExtentMono = extent;
        } else {
          expect(
            extent,
            `exit color @${size}px extent (${extent.toFixed(4)}px) must exceed prior (${prevExtentColor.toFixed(4)}px)`,
          ).toBeGreaterThan(prevExtentColor);
          prevExtentColor = extent;
        }
      }
    }
  });

  it('keeps encounter compact crossed blades >= 0.50px ink-to-ink clear of chevron legs (with butt caps), monotonic bounds across 7..12px, mirror symmetry, and open 1-bit separation', () => {
    const cx = 32;
    const cy = 32;
    const compactSizes = [7, 7.5, 7.99, 8, 9, 9.6, 10, 10.24, 11, 11.2, 11.99] as const;

    const pointToSegDist = (
      px: number,
      py: number,
      x0: number,
      y0: number,
      x1: number,
      y1: number,
    ): number => {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const lenSq = dx * dx + dy * dy;
      if (lenSq <= 1e-12) return Math.hypot(px - x0, py - y0);
      const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / lenSq));
      return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
    };

    const buildStrokePolygon = (
      x0: number,
      y0: number,
      x1: number,
      y1: number,
      lw: number,
      cap0: number,
      cap1: number,
    ): readonly PathPoint[] => {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len;
      const uy = dy / len;
      const nx = -uy;
      const ny = ux;
      const h = lw * 0.5;
      return [
        { x: x0 - ux * cap0 + nx * h, y: y0 - uy * cap0 + ny * h },
        { x: x0 - ux * cap0 - nx * h, y: y0 - uy * cap0 - ny * h },
        { x: x1 + ux * cap1 - nx * h, y: y1 + uy * cap1 - ny * h },
        { x: x1 + ux * cap1 + nx * h, y: y1 + uy * cap1 + ny * h },
      ];
    };

    const segmentsIntersect = (a0: PathPoint, a1: PathPoint, b0: PathPoint, b1: PathPoint): boolean => {
      const orient = (p: PathPoint, q: PathPoint, r: PathPoint): number =>
        (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
      const onSeg = (p: PathPoint, q: PathPoint, r: PathPoint): boolean =>
        q.x >= Math.min(p.x, r.x) - 1e-9 &&
        q.x <= Math.max(p.x, r.x) + 1e-9 &&
        q.y >= Math.min(p.y, r.y) - 1e-9 &&
        q.y <= Math.max(p.y, r.y) + 1e-9;
      const o1 = orient(a0, a1, b0);
      const o2 = orient(a0, a1, b1);
      const o3 = orient(b0, b1, a0);
      const o4 = orient(b0, b1, a1);
      if (o1 * o2 < 0 && o3 * o4 < 0) return true;
      if (Math.abs(o1) <= 1e-9 && onSeg(a0, b0, a1)) return true;
      if (Math.abs(o2) <= 1e-9 && onSeg(a0, b1, a1)) return true;
      if (Math.abs(o3) <= 1e-9 && onSeg(b0, a0, b1)) return true;
      if (Math.abs(o4) <= 1e-9 && onSeg(b0, a1, b1)) return true;
      return false;
    };

    const convexPolygonGap = (a: readonly PathPoint[], b: readonly PathPoint[]): number => {
      for (const p of a) {
        if (pointInPolygon(p.x, p.y, b)) return -1;
      }
      for (const p of b) {
        if (pointInPolygon(p.x, p.y, a)) return -1;
      }
      for (const [i, a0] of a.entries()) {
        const a1 = requireDefined(a[(i + 1) % a.length], `convexPolygonGap a[${(i + 1) % a.length}]`);
        for (const [j, b0] of b.entries()) {
          const b1 = requireDefined(b[(j + 1) % b.length], `convexPolygonGap b[${(j + 1) % b.length}]`);
          if (segmentsIntersect(a0, a1, b0, b1)) return -1;
        }
      }
      let minDist = Number.POSITIVE_INFINITY;
      for (const p of a) {
        for (let i = 0; i < b.length; i += 1) {
          const p0 = b[i]!;
          const p1 = b[(i + 1) % b.length]!;
          const d = pointToSegDist(p.x, p.y, p0.x, p0.y, p1.x, p1.y);
          if (d < minDist) minDist = d;
        }
      }
      for (const p of b) {
        for (let i = 0; i < a.length; i += 1) {
          const p0 = a[i]!;
          const p1 = a[(i + 1) % a.length]!;
          const d = pointToSegDist(p.x, p.y, p0.x, p0.y, p1.x, p1.y);
          if (d < minDist) minDist = d;
        }
      }
      return minDist;
    };

    let prevExtentMono = 0;
    let prevExtentColor = 0;

    for (const size of compactSizes) {
      const half = size * 0.5;
      const expectedLw = Math.max(1.0, size * 0.115);
      const expectedBladeLw = Math.max(0.9, expectedLw * 0.9);

      for (const monochrome of [true, false] as const) {
        const mode = monochrome ? 'mono' : 'color';
        const rec = createMarkerRecordingCtx();
        rec.ctx.lineCap = 'round';
        drawRoomMarker(rec.ctx, 'encounter', cx, cy, size, monochrome ? { monochrome: true } : undefined);
        expect(rec.saveDepth(), `encounter ${mode} @${size}px saveDepth`).toBe(0);
        expect(rec.ctx.lineCap, `encounter ${mode} @${size}px restores caller lineCap`).toBe('round');
        expect(rec.strokeLineWidths, `encounter ${mode} @${size}px 2 stroke calls (chevron + blades)`).toHaveLength(2);
        expect(rec.strokeLineWidths[0], `encounter ${mode} @${size}px chevron lw`).toBeCloseTo(expectedLw, 6);
        expect(rec.strokeLineWidths[1], `encounter ${mode} @${size}px blade lw`).toBeCloseTo(expectedBladeLw, 6);
        expect(
          rec.strokeLineCaps,
          `encounter ${mode} @${size}px chevron uses square cap, compact blades use butt cap`,
        ).toEqual(['square', 'butt']);

        const chevronLegs = rec.recordedStrokeSegments.filter((s) => s.strokeIndex === 0);
        const bladeSegs = rec.recordedStrokeSegments.filter((s) => s.strokeIndex === 1);
        expect(chevronLegs, `encounter ${mode} @${size}px 2 chevron legs`).toHaveLength(2);
        expect(bladeSegs, `encounter ${mode} @${size}px 2 crossed blades`).toHaveLength(2);

        const chevLw = rec.strokeLineWidths[0]!;
        const bladeLw = rec.strokeLineWidths[1]!;
        const chevCap = rec.strokeLineCaps[0]!;
        const bladeCap = rec.strokeLineCaps[1]!;
        const chevOuterCapExt = chevCap === 'butt' ? 0 : chevLw * 0.5;
        const bladeCapExt = bladeCap === 'butt' ? 0 : bladeLw * 0.5;

        // Verify symmetric downward V-chevron geometry meeting at center vertex (cx, apexY)
        const leftLeg = chevronLegs[0]!;
        const rightLeg = chevronLegs[1]!;
        expect(leftLeg.x1, `encounter ${mode} @${size}px chevron apex X centered`).toBeCloseTo(cx, 6);
        expect(rightLeg.x0, `encounter ${mode} @${size}px chevron legs share apex X`).toBeCloseTo(leftLeg.x1, 6);
        expect(rightLeg.y0, `encounter ${mode} @${size}px chevron legs share apex Y`).toBeCloseTo(leftLeg.y1, 6);
        expect(leftLeg.x0 - cx, `encounter ${mode} @${size}px chevron shoulders mirror-symmetric X`).toBeCloseTo(
          -(rightLeg.x1 - cx),
          6,
        );
        expect(leftLeg.y0, `encounter ${mode} @${size}px chevron shoulders equal Y`).toBeCloseTo(rightLeg.y1, 6);
        expect(leftLeg.y1, `encounter ${mode} @${size}px chevron points downward`).toBeGreaterThan(leftLeg.y0);

        // Verify symmetric crossed blades centered horizontally
        const bladeA = bladeSegs[0]!;
        const bladeB = bladeSegs[1]!;
        expect(bladeA.x0 - cx, `encounter ${mode} @${size}px blade top X mirror-symmetric`).toBeCloseTo(
          -(bladeB.x0 - cx),
          6,
        );
        expect(bladeA.y0, `encounter ${mode} @${size}px blade top Y equal`).toBeCloseTo(bladeB.y0, 6);
        expect(bladeA.x1 - cx, `encounter ${mode} @${size}px blade bottom X mirror-symmetric`).toBeCloseTo(
          -(bladeB.x1 - cx),
          6,
        );
        expect(bladeA.y1, `encounter ${mode} @${size}px blade bottom Y equal`).toBeCloseTo(bladeB.y1, 6);
        expect(
          (bladeA.x0 - cx) * (bladeA.x1 - cx),
          `encounter ${mode} @${size}px blades actually cross the vertical centerline`,
        ).toBeLessThan(0);

        // Build exact stroke polygons for chevron legs (square cap at outer shoulder, miter at inner apex)
        const legPolys = chevronLegs.map((leg, idx) =>
          buildStrokePolygon(
            leg.x0,
            leg.y0,
            leg.x1,
            leg.y1,
            chevLw,
            idx === 0 ? chevOuterCapExt : 0,
            idx === 1 ? chevOuterCapExt : 0,
          ),
        );

        // Exact perpendicular ink-to-ink clearance >= 0.50px from EVERY blade endpoint & corner to BOTH chevron legs
        for (let bi = 0; bi < bladeSegs.length; bi += 1) {
          const b = bladeSegs[bi]!;
          const bPoly = buildStrokePolygon(b.x0, b.y0, b.x1, b.y1, bladeLw, bladeCapExt, bladeCapExt);
          const endpoints: readonly PathPoint[] = [
            { x: b.x0, y: b.y0 },
            { x: b.x1, y: b.y1 },
          ];
          for (let li = 0; li < chevronLegs.length; li += 1) {
            const leg = chevronLegs[li]!;
            const ldx = leg.x1 - leg.x0;
            const ldy = leg.y1 - leg.y0;
            const llen = Math.hypot(ldx, ldy) || 1;
            const lux = ldx / llen;
            const luy = ldy / llen;
            const extX0 = leg.x0 - (li === 0 ? lux * chevOuterCapExt : 0);
            const extY0 = leg.y0 - (li === 0 ? luy * chevOuterCapExt : 0);
            const extX1 = leg.x1 + (li === 1 ? lux * chevOuterCapExt : 0);
            const extY1 = leg.y1 + (li === 1 ? luy * chevOuterCapExt : 0);

            for (let ei = 0; ei < endpoints.length; ei += 1) {
              const ep = endpoints[ei]!;
              const epClearance =
                pointToSegDist(ep.x, ep.y, extX0, extY0, extX1, extY1) -
                chevLw * 0.5 -
                bladeLw * 0.5 -
                bladeCapExt;
              expect(
                epClearance,
                `encounter ${mode} @${size}px blade[${bi}] endpoint[${ei}] -> leg[${li}] clearance (${epClearance.toFixed(4)}px) must be >= 0.50px`,
              ).toBeGreaterThanOrEqual(0.5);
            }

            for (let ci = 0; ci < bPoly.length; ci += 1) {
              const corner = bPoly[ci]!;
              const cornerClearance =
                pointToSegDist(corner.x, corner.y, extX0, extY0, extX1, extY1) - chevLw * 0.5;
              expect(
                cornerClearance,
                `encounter ${mode} @${size}px blade[${bi}] corner[${ci}] -> leg[${li}] clearance (${cornerClearance.toFixed(4)}px) must be >= 0.50px`,
              ).toBeGreaterThanOrEqual(0.5);
            }

            const polyGap = convexPolygonGap(bPoly, legPolys[li]!);
            expect(
              polyGap,
              `encounter ${mode} @${size}px blade[${bi}] <-> leg[${li}] ink polygon gap (${polyGap.toFixed(4)}px) must be >= 0.50px`,
            ).toBeGreaterThanOrEqual(0.5);
          }
        }

        const extent = rec.maxStrokeExpandedExtent(cx, cy);
        expect(extent, `encounter ${mode} @${size}px exact stroke-expanded extent <= ${half}`).toBeLessThanOrEqual(
          half,
        );
        if (monochrome) {
          expect(
            extent,
            `encounter mono @${size}px extent (${extent.toFixed(4)}px) must exceed prior (${prevExtentMono.toFixed(4)}px)`,
          ).toBeGreaterThan(prevExtentMono);
          prevExtentMono = extent;
        } else {
          expect(
            extent,
            `encounter color @${size}px extent (${extent.toFixed(4)}px) must exceed prior (${prevExtentColor.toFixed(4)}px)`,
          ).toBeGreaterThan(prevExtentColor);
          prevExtentColor = extent;
        }
      }
    }

    // No size-inversion cliff across 11.99 -> 12px boundary
    for (const monochrome of [true, false] as const) {
      const rec12 = createMarkerRecordingCtx();
      drawRoomMarker(rec12.ctx, 'encounter', cx, cy, 12, monochrome ? { monochrome: true } : undefined);
      const ext12 = rec12.maxStrokeExpandedExtent(cx, cy);
      const prev = monochrome ? prevExtentMono : prevExtentColor;
      expect(
        ext12,
        `encounter ${monochrome ? 'mono' : 'color'} @12px extent (${ext12.toFixed(4)}px) must exceed @11.99px (${prev.toFixed(4)}px)`,
      ).toBeGreaterThan(prev);
    }

    // Horizontal mirror symmetry & 1-bit open negative-space separation across compact sizes
    for (const size of [7, 8, 9, 9.6, 10, 11, 11.2] as const) {
      const dim = Math.round(size);
      const c = dim * 0.5;
      const rec = createMarkerRecordingCtx();
      drawRoomMarker(rec.ctx, 'encounter', c, c, size, { monochrome: true });
      const grid = rec.rasterize1Bit(c, c, size);
      for (let y = 0; y < dim; y += 1) {
        for (let x = 0; x < dim; x += 1) {
          expect(
            grid[y * dim + x],
            `encounter @${size}px horizontal mirror symmetry at (${x},${y})`,
          ).toBeCloseTo(grid[y * dim + (dim - 1 - x)]!, 5);
        }
      }
    }

    // Explicit 1-bit open moat pixels between crossed blades and chevron cradle at 7..11px
    const encounterGapRows: readonly {
      readonly size: number;
      readonly gapY: number;
      readonly openXs: readonly number[];
    }[] = [
      { size: 7, gapY: 3, openXs: [1, 2, 3, 4, 5] },
      { size: 8, gapY: 4, openXs: [2, 3, 4, 5] },
      { size: 9, gapY: 4, openXs: [2, 3, 4, 5, 6] },
      { size: 10, gapY: 5, openXs: [3, 4, 5, 6] },
      { size: 11, gapY: 5, openXs: [2, 3, 4, 5, 6, 7, 8] },
    ];
    for (const chk of encounterGapRows) {
      const rec = createMarkerRecordingCtx();
      const c = chk.size * 0.5;
      drawRoomMarker(rec.ctx, 'encounter', c, c, chk.size, { monochrome: true });
      const grid = rec.rasterize1Bit(c, c, chk.size);
      for (const gx of chk.openXs) {
        expect(
          grid[chk.gapY * chk.size + gx],
          `encounter @${chk.size}px open gap pixel (${gx},${chk.gapY}) separating blades from chevron`,
        ).toBeLessThan(0.3);
      }
    }

    // Live 1x DPR integer-centered minimap cell alignment at 7px: blades, open separation notches, and chevron stay distinct
    const enc7Int = createMarkerRecordingCtx();
    drawRoomMarker(enc7Int.ctx, 'encounter', 4, 4, 7, { monochrome: true });
    const enc7IntGrid = enc7Int.rasterize1Bit(4, 4, 8);
    for (const [bx, by] of [
      [2, 1],
      [5, 1],
      [3, 2],
      [4, 2],
    ] as const) {
      expect(enc7IntGrid[by * 8 + bx], `encounter @7px int-center lit blades (${bx},${by})`).toBeGreaterThanOrEqual(
        0.35,
      );
    }
    for (const [gx, gy] of [
      [2, 3],
      [5, 3],
      [3, 4],
      [4, 4],
    ] as const) {
      expect(
        enc7IntGrid[gy * 8 + gx],
        `encounter @7px int-center open separation notch (${gx},${gy})`,
      ).toBeLessThan(0.15);
    }
    for (const [vx, vy] of [
      [1, 4],
      [6, 4],
      [2, 5],
      [5, 5],
      [3, 6],
      [4, 6],
    ] as const) {
      expect(enc7IntGrid[vy * 8 + vx], `encounter @7px int-center lit chevron (${vx},${vy})`).toBeGreaterThanOrEqual(
        0.35,
      );
    }
  });

  it('keeps sanctuary outer-ring-to-star clearance >= 0.55px, monotonic bounds (zero cliff at 10px/12px), symmetry, and 1-bit negative space across compact sizes (7..11.99px)', () => {
    const cx = 32;
    const cy = 32;
    const compactSizes = [7, 7.5, 8, 9, 9.6, 9.99, 10, 10.24, 11, 11.2, 11.99] as const;
    let prevExtentMono = 0;
    let prevExtentColor = 0;

    for (const size of compactSizes) {
      const half = size * 0.5;
      const expectedLw = Math.max(1.0, size * 0.115);

      for (const monochrome of [true, false] as const) {
        const mode = monochrome ? 'mono' : 'color';
        const rec = createMarkerRecordingCtx();
        drawRoomMarker(rec.ctx, 'sanctuary', cx, cy, size, monochrome ? { monochrome: true } : undefined);
        expect(rec.saveDepth(), `sanctuary ${mode} @${size}px saveDepth`).toBe(0);
        expect(rec.strokeLineWidths, `sanctuary ${mode} @${size}px single outer ring stroke`).toHaveLength(1);
        expect(rec.strokeLineWidths[0], `sanctuary ${mode} @${size}px ring lw`).toBeCloseTo(expectedLw, 6);

        const ringArcs = rec.recordedArcs.filter((a) => a.op === 'stroke');
        expect(ringArcs, `sanctuary ${mode} @${size}px 1 stroked outer ring arc`).toHaveLength(1);
        const ringArc = ringArcs[0]!;
        expect(ringArc.x, `sanctuary ${mode} @${size}px ring centered X`).toBeCloseTo(cx, 6);
        expect(ringArc.y, `sanctuary ${mode} @${size}px ring centered Y`).toBeCloseTo(cy, 6);

        expect(rec.recordedFillPolygons, `sanctuary ${mode} @${size}px 1 filled 4-point star polygon`).toHaveLength(1);
        const starPts = rec.recordedFillPolygons[0]!;
        expect(starPts, `sanctuary ${mode} @${size}px 8-vertex 4-point star`).toHaveLength(8);

        let maxStarRadius = 0;
        let minStarRadius = Number.POSITIVE_INFINITY;
        for (const pt of starPts) {
          const dist = Math.hypot(pt.x - cx, pt.y - cy);
          if (dist > maxStarRadius) maxStarRadius = dist;
          if (dist < minStarRadius) minStarRadius = dist;
        }
        expect(
          maxStarRadius / minStarRadius,
          `sanctuary ${mode} @${size}px retains sharp 4-point star tip-to-valley ratio`,
        ).toBeGreaterThanOrEqual(1.8);
        expect(maxStarRadius, `sanctuary ${mode} @${size}px star stays visibly larger than lw`).toBeGreaterThan(
          expectedLw,
        );

        const ringInnerRadius = ringArc.radius - rec.strokeLineWidths[0]! * 0.5;
        const clearance = ringInnerRadius - maxStarRadius;
        expect(
          clearance,
          `sanctuary ${mode} @${size}px ring-inner (${ringInnerRadius.toFixed(4)}px) - star-tip (${maxStarRadius.toFixed(4)}px) = ${clearance.toFixed(4)}px must be >= 0.55px`,
        ).toBeGreaterThanOrEqual(0.55);

        const extent = rec.maxStrokeExpandedExtent(cx, cy);
        expect(extent, `sanctuary ${mode} @${size}px exact stroke-expanded extent <= ${half}`).toBeLessThanOrEqual(
          half,
        );
        if (monochrome) {
          expect(
            extent,
            `sanctuary mono @${size}px extent (${extent.toFixed(4)}px) must exceed prior (${prevExtentMono.toFixed(4)}px)`,
          ).toBeGreaterThan(prevExtentMono);
          prevExtentMono = extent;
        } else {
          expect(
            extent,
            `sanctuary color @${size}px extent (${extent.toFixed(4)}px) must exceed prior (${prevExtentColor.toFixed(4)}px)`,
          ).toBeGreaterThan(prevExtentColor);
          prevExtentColor = extent;
        }
      }
    }

    // No size-inversion cliff across 11.99 -> 12px boundary
    for (const monochrome of [true, false] as const) {
      const rec12 = createMarkerRecordingCtx();
      drawRoomMarker(rec12.ctx, 'sanctuary', cx, cy, 12, monochrome ? { monochrome: true } : undefined);
      const ext12 = rec12.maxStrokeExpandedExtent(cx, cy);
      const prev = monochrome ? prevExtentMono : prevExtentColor;
      expect(
        ext12,
        `sanctuary ${monochrome ? 'mono' : 'color'} @12px extent (${ext12.toFixed(4)}px) must exceed @11.99px (${prev.toFixed(4)}px)`,
      ).toBeGreaterThan(prev);
    }

    // Horizontal & vertical mirror symmetry across compact sizes
    for (const size of [7, 8, 9, 9.6, 10, 11, 11.2] as const) {
      const dim = Math.round(size);
      const c = dim * 0.5;
      const rec = createMarkerRecordingCtx();
      drawRoomMarker(rec.ctx, 'sanctuary', c, c, size, { monochrome: true });
      const grid = rec.rasterize1Bit(c, c, size);
      for (let y = 0; y < dim; y += 1) {
        for (let x = 0; x < dim; x += 1) {
          expect(
            grid[y * dim + x],
            `sanctuary @${size}px horizontal mirror symmetry at (${x},${y})`,
          ).toBeCloseTo(grid[y * dim + (dim - 1 - x)]!, 5);
          expect(
            grid[y * dim + x],
            `sanctuary @${size}px vertical mirror symmetry at (${x},${y})`,
          ).toBeCloseTo(grid[(dim - 1 - y) * dim + x]!, 5);
        }
      }
    }

    // 1-bit open negative-space moat separating outer ring from inner 4-point star at 7..11px
    const sanctuaryMoatChecks: readonly {
      readonly size: number;
      readonly litStar: readonly (readonly [number, number])[];
      readonly openMoat: readonly (readonly [number, number])[];
      readonly maxMoatCoverage: number;
    }[] = [
      {
        size: 7,
        litStar: [
          [3, 3],
          [3, 2],
          [2, 3],
          [4, 3],
          [3, 4],
        ],
        openMoat: [
          [2, 2],
          [4, 2],
          [2, 4],
          [4, 4],
        ],
        maxMoatCoverage: 0.15,
      },
      {
        size: 8,
        litStar: [
          [3, 3],
          [4, 3],
          [3, 4],
          [4, 4],
        ],
        openMoat: [
          [2, 2],
          [3, 2],
          [4, 2],
          [5, 2],
          [2, 3],
          [5, 3],
          [2, 4],
          [5, 4],
          [2, 5],
          [3, 5],
          [4, 5],
          [5, 5],
        ],
        maxMoatCoverage: 0.2,
      },
      {
        size: 9,
        litStar: [
          [4, 4],
          [4, 3],
          [3, 4],
          [5, 4],
          [4, 5],
        ],
        openMoat: [
          [4, 2],
          [2, 4],
          [6, 4],
          [4, 6],
          [3, 2],
          [5, 2],
          [2, 3],
          [6, 3],
          [2, 5],
          [6, 5],
          [3, 6],
          [5, 6],
        ],
        maxMoatCoverage: 0.15,
      },
      {
        size: 10,
        litStar: [
          [4, 4],
          [5, 4],
          [4, 5],
          [5, 5],
        ],
        openMoat: [
          [4, 2],
          [5, 2],
          [2, 4],
          [7, 4],
          [2, 5],
          [7, 5],
          [4, 7],
          [5, 7],
          [3, 3],
          [6, 3],
          [3, 6],
          [6, 6],
        ],
        maxMoatCoverage: 0.15,
      },
      {
        size: 11,
        litStar: [
          [5, 5],
          [5, 4],
          [4, 5],
          [6, 5],
          [5, 6],
        ],
        openMoat: [
          [5, 2],
          [2, 5],
          [8, 5],
          [5, 8],
          [4, 3],
          [6, 3],
          [3, 4],
          [7, 4],
          [3, 6],
          [7, 6],
          [4, 7],
          [6, 7],
        ],
        maxMoatCoverage: 0.15,
      },
    ];
    for (const chk of sanctuaryMoatChecks) {
      const rec = createMarkerRecordingCtx();
      const c = chk.size * 0.5;
      drawRoomMarker(rec.ctx, 'sanctuary', c, c, chk.size, { monochrome: true });
      const grid = rec.rasterize1Bit(c, c, chk.size);
      for (const [sx, sy] of chk.litStar) {
        expect(
          grid[sy * chk.size + sx],
          `sanctuary @${chk.size}px lit star pixel (${sx},${sy})`,
        ).toBeGreaterThanOrEqual(0.35);
      }
      for (const [mx, my] of chk.openMoat) {
        expect(
          grid[my * chk.size + mx],
          `sanctuary @${chk.size}px open ring-to-star moat (${mx},${my})`,
        ).toBeLessThan(chk.maxMoatCoverage);
      }
    }

    // Live 1x DPR integer-centered minimap cell alignment at 7px: all 8 cardinal moat pixels stay cleanly open (< 0.12)
    const sanc7Int = createMarkerRecordingCtx();
    drawRoomMarker(sanc7Int.ctx, 'sanctuary', 4, 4, 7, { monochrome: true });
    const sanc7IntGrid = sanc7Int.rasterize1Bit(4, 4, 8);
    for (const [sx, sy] of [
      [3, 3],
      [4, 3],
      [3, 4],
      [4, 4],
    ] as const) {
      expect(sanc7IntGrid[sy * 8 + sx], `sanctuary @7px int-center lit star (${sx},${sy})`).toBeGreaterThanOrEqual(0.35);
    }
    for (const [mx, my] of [
      [3, 2],
      [4, 2],
      [2, 3],
      [5, 3],
      [2, 4],
      [5, 4],
      [3, 5],
      [4, 5],
    ] as const) {
      expect(sanc7IntGrid[my * 8 + mx], `sanctuary @7px int-center open cardinal moat (${mx},${my})`).toBeLessThan(0.12);
    }
  });

  it('keeps boss compact inner diamond >= 0.90px vertically & horizontally clear of hexagonal frame, monotonic bounds across 7..12px (zero cliff), mirror symmetry, crisp open horn valley, and crisp 1-bit moat pixels at 7..11px', () => {
    const cx = 32;
    const cy = 32;
    const compactSizes = [7, 7.5, 7.99, 8, 8.69, 8.7, 9, 9.6, 10, 10.24, 11, 11.2, 11.99, 11.999] as const;

    const pointToSegDist = (
      px: number,
      py: number,
      x0: number,
      y0: number,
      x1: number,
      y1: number,
    ): number => {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const lenSq = dx * dx + dy * dy;
      if (lenSq <= 1e-12) return Math.hypot(px - x0, py - y0);
      const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / lenSq));
      return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
    };

    let prevExtentMono = 0;
    let prevExtentColor = 0;

    // Even below the 7px minimap floor (6px), compact boss must remain strictly contained within [-size/2, +size/2]
    for (const monochrome of [true, false] as const) {
      const rec6 = createMarkerRecordingCtx();
      drawRoomMarker(rec6.ctx, 'boss', cx, cy, 6, monochrome ? { monochrome: true } : undefined);
      expect(rec6.saveDepth(), `boss ${monochrome ? 'mono' : 'color'} @6px saveDepth`).toBe(0);
      const ext6 = rec6.maxStrokeExpandedExtent(cx, cy);
      expect(ext6, `boss ${monochrome ? 'mono' : 'color'} @6px exact stroke-expanded extent <= 3.0`).toBeLessThanOrEqual(
        3.0,
      );
      if (monochrome) prevExtentMono = ext6;
      else prevExtentColor = ext6;
    }

    for (const size of compactSizes) {
      const half = size * 0.5;
      const expectedLw = Math.max(1.0, size * 0.115);

      for (const monochrome of [true, false] as const) {
        const mode = monochrome ? 'mono' : 'color';
        const rec = createMarkerRecordingCtx();
        rec.ctx.lineCap = 'butt';
        rec.ctx.lineJoin = 'bevel';
        drawRoomMarker(rec.ctx, 'boss', cx, cy, size, monochrome ? { monochrome: true } : undefined);
        expect(rec.saveDepth(), `boss ${mode} @${size}px saveDepth`).toBe(0);
        expect(rec.ctx.lineCap, `boss ${mode} @${size}px restores caller lineCap`).toBe('butt');
        expect(rec.ctx.lineJoin, `boss ${mode} @${size}px restores caller lineJoin`).toBe('bevel');
        expect(rec.strokeLineWidths, `boss ${mode} @${size}px 2 stroke calls (hexagon + horns)`).toHaveLength(2);
        expect(rec.strokeLineWidths[0], `boss ${mode} @${size}px hexagon lw`).toBeCloseTo(expectedLw, 6);
        expect(rec.strokeLineWidths[1], `boss ${mode} @${size}px horns lw`).toBeCloseTo(expectedLw, 6);
        expect(
          rec.strokeLineCaps,
          `boss ${mode} @${size}px hexagon keeps square cap, compact horns use round cap`,
        ).toEqual(['square', 'round']);
        expect(
          new Set(rec.paintColors),
          `boss ${mode} @${size}px locked palette`,
        ).toEqual(new Set(monochrome ? [PALETTE.textPrimary] : [PALETTE.dangerCoral, PALETTE.amberPrimary]));

        const hexSegs = rec.recordedStrokeSegments.filter((s) => s.strokeIndex === 0);
        const hornSegs = rec.recordedStrokeSegments.filter((s) => s.strokeIndex === 1);
        expect(hexSegs, `boss ${mode} @${size}px 6 hexagonal frame edges`).toHaveLength(6);
        expect(hornSegs, `boss ${mode} @${size}px 2 twin ritual horns`).toHaveLength(2);
        expect(rec.recordedFillPolygons, `boss ${mode} @${size}px 1 filled inner diamond`).toHaveLength(1);
        const diamondPts = requireDefined(
          rec.recordedFillPolygons[0],
          `boss ${mode} @${size}px inner diamond polygon`,
        );
        expect(diamondPts, `boss ${mode} @${size}px 4-vertex inner diamond`).toHaveLength(4);

        const lw = requireDefined(rec.strokeLineWidths[0], `boss ${mode} @${size}px hexagon lineWidth`);
        const halfLw = lw * 0.5;

        // Parse top & bottom horizontal bars and side mid-vertices directly from recorded hexagon segments
        const hexHoriz = hexSegs
          .filter((s) => Math.abs(s.y0 - s.y1) < 1e-6 && Math.abs(s.x0 - s.x1) > 1e-6)
          .sort((a, b) => a.y0 - b.y0);
        expect(hexHoriz, `boss ${mode} @${size}px top & bottom horizontal hex bars`).toHaveLength(2);
        const topBar = requireDefined(hexHoriz[0], `boss ${mode} @${size}px top horizontal hex bar`);
        const botBar = requireDefined(hexHoriz[1], `boss ${mode} @${size}px bottom horizontal hex bar`);
        const topBarY = topBar.y0;
        const botBarY = botBar.y0;
        const expectedMidY = (topBarY + botBarY) * 0.5;

        const topLeftX = Math.min(topBar.x0, topBar.x1);
        const topRightX = Math.max(topBar.x0, topBar.x1);
        expect(topLeftX - cx, `boss ${mode} @${size}px top bar horizontally symmetric`).toBeCloseTo(-(topRightX - cx), 6);
        expect(Math.min(botBar.x0, botBar.x1), `boss ${mode} @${size}px bottom bar matches top bar left X`).toBeCloseTo(
          topLeftX,
          6,
        );
        expect(Math.max(botBar.x0, botBar.x1), `boss ${mode} @${size}px bottom bar matches top bar right X`).toBeCloseTo(
          topRightX,
          6,
        );

        const hexXs = hexSegs.flatMap((s) => [s.x0, s.x1]);
        const hexLeftMidX = Math.min(...hexXs);
        const hexRightMidX = Math.max(...hexXs);
        expect(hexLeftMidX - cx, `boss ${mode} @${size}px hex side vertices mirror-symmetric`).toBeCloseTo(
          -(hexRightMidX - cx),
          6,
        );

        // Verify twin horns attach seamlessly to upper hex corners and flare upward & outward symmetrically
        const leftHorn = requireDefined(
          hornSegs.find((s) => Math.min(s.x0, s.x1) < cx),
          `boss ${mode} @${size}px left horn`,
        );
        const rightHorn = requireDefined(
          hornSegs.find((s) => Math.max(s.x0, s.x1) > cx),
          `boss ${mode} @${size}px right horn`,
        );
        expect(leftHorn.x0, `boss ${mode} @${size}px left horn root X matches upper-left hex corner`).toBeCloseTo(
          topLeftX,
          6,
        );
        expect(leftHorn.y0, `boss ${mode} @${size}px left horn root Y matches top hex bar`).toBeCloseTo(topBarY, 6);
        expect(rightHorn.x0, `boss ${mode} @${size}px right horn root X matches upper-right hex corner`).toBeCloseTo(
          topRightX,
          6,
        );
        expect(rightHorn.y0, `boss ${mode} @${size}px right horn root Y matches top hex bar`).toBeCloseTo(topBarY, 6);
        expect(leftHorn.x1 - cx, `boss ${mode} @${size}px horn tips horizontally symmetric`).toBeCloseTo(
          -(rightHorn.x1 - cx),
          6,
        );
        expect(leftHorn.y1, `boss ${mode} @${size}px horn tips equal Y`).toBeCloseTo(rightHorn.y1, 6);
        expect(leftHorn.y1, `boss ${mode} @${size}px horns rise above top hex bar`).toBeLessThan(topBarY - lw * 0.5);
        expect(Math.abs(leftHorn.x1 - cx), `boss ${mode} @${size}px horns flare outward beyond upper corners`).toBeGreaterThan(
          Math.abs(topLeftX - cx),
        );

        // Parse inner diamond vertices and verify symmetry & centering between top & bottom inner stroke edges
        const diaMinX = Math.min(...diamondPts.map((p) => p.x));
        const diaMaxX = Math.max(...diamondPts.map((p) => p.x));
        const diaMinY = Math.min(...diamondPts.map((p) => p.y));
        const diaMaxY = Math.max(...diamondPts.map((p) => p.y));
        const diaCx = (diaMinX + diaMaxX) * 0.5;
        const diaCy = (diaMinY + diaMaxY) * 0.5;
        const diaRx = (diaMaxX - diaMinX) * 0.5;
        const diaRy = (diaMaxY - diaMinY) * 0.5;
        expect(diaCx, `boss ${mode} @${size}px inner diamond centered X`).toBeCloseTo(cx, 6);
        expect(diaCy, `boss ${mode} @${size}px inner diamond centered cleanly between top & bottom bars`).toBeCloseTo(
          expectedMidY,
          6,
        );
        expect(diaRx, `boss ${mode} @${size}px inner eye-diamond retains wider-than-tall aspect`).toBeGreaterThan(diaRy);
        expect(diaRy, `boss ${mode} @${size}px inner diamond remains visibly non-degenerate`).toBeGreaterThan(0.5);

        // 1) Vertical clearance >= 0.90px from BOTH top and bottom hexagon inner stroke edges to inner diamond tips
        const topInnerEdge = topBarY + halfLw;
        const botInnerEdge = botBarY - halfLw;
        const topClearance = diaMinY - topInnerEdge;
        const botClearance = botInnerEdge - diaMaxY;
        expect(
          topClearance,
          `boss ${mode} @${size}px top vertical clearance (${topClearance.toFixed(4)}px) must be >= 0.90px`,
        ).toBeGreaterThanOrEqual(0.9);
        expect(
          botClearance,
          `boss ${mode} @${size}px bottom vertical clearance (${botClearance.toFixed(4)}px) must be >= 0.90px`,
        ).toBeGreaterThanOrEqual(0.9);

        // 2) Horizontal clearance >= 0.90px from hexagon inner side edges (miter-adjusted) to inner diamond side tips
        const sideDx = hexRightMidX - topRightX;
        const sideDy = (botBarY - topBarY) * 0.5;
        const sinHalfSide = sideDy / Math.hypot(sideDx, sideDy);
        const leftInnerVertexX = hexLeftMidX + halfLw / sinHalfSide;
        const rightInnerVertexX = hexRightMidX - halfLw / sinHalfSide;
        const leftHorizClearance = diaMinX - leftInnerVertexX;
        const rightHorizClearance = rightInnerVertexX - diaMaxX;
        expect(
          leftHorizClearance,
          `boss ${mode} @${size}px left horizontal vertex clearance (${leftHorizClearance.toFixed(4)}px) must be >= 0.90px`,
        ).toBeGreaterThanOrEqual(0.9);
        expect(
          rightHorizClearance,
          `boss ${mode} @${size}px right horizontal vertex clearance (${rightHorizClearance.toFixed(4)}px) must be >= 0.90px`,
        ).toBeGreaterThanOrEqual(0.9);

        // 3) Exact perpendicular ink-to-ink clearance >= 0.90px from EVERY diamond vertex to EVERY hexagon & horn segment
        for (const [vi, vp] of diamondPts.entries()) {
          for (const [si, seg] of hexSegs.entries()) {
            const perpClearance = pointToSegDist(vp.x, vp.y, seg.x0, seg.y0, seg.x1, seg.y1) - halfLw;
            expect(
              perpClearance,
              `boss ${mode} @${size}px diamond[${vi}] -> hexSeg[${si}] perpendicular clearance (${perpClearance.toFixed(4)}px) must be >= 0.90px`,
            ).toBeGreaterThanOrEqual(0.9);
          }
          for (const [hi, hseg] of hornSegs.entries()) {
            const hornClearance = pointToSegDist(vp.x, vp.y, hseg.x0, hseg.y0, hseg.x1, hseg.y1) - halfLw;
            expect(
              hornClearance,
              `boss ${mode} @${size}px diamond[${vi}] -> horn[${hi}] clearance (${hornClearance.toFixed(4)}px) must be >= 0.90px`,
            ).toBeGreaterThanOrEqual(0.9);
          }
        }

        // 4) Strict containment <= size/2 & strictly monotonic extent growth across 6..11.999px
        const extent = rec.maxStrokeExpandedExtent(cx, cy);
        expect(extent, `boss ${mode} @${size}px exact stroke-expanded extent <= ${half}`).toBeLessThanOrEqual(half);
        if (monochrome) {
          expect(
            extent,
            `boss mono @${size}px extent (${extent.toFixed(4)}px) must exceed prior (${prevExtentMono.toFixed(4)}px)`,
          ).toBeGreaterThan(prevExtentMono);
          prevExtentMono = extent;
        } else {
          expect(
            extent,
            `boss color @${size}px extent (${extent.toFixed(4)}px) must exceed prior (${prevExtentColor.toFixed(4)}px)`,
          ).toBeGreaterThan(prevExtentColor);
          prevExtentColor = extent;
        }
      }
    }

    // Custom color override at compact 7px suppresses secondary amberPrimary cleanly
    const tintedBoss7 = createMarkerRecordingCtx();
    drawRoomMarker(tintedBoss7.ctx, 'boss', cx, cy, 7, { color: PALETTE.jadeBright });
    expect(tintedBoss7.saveDepth()).toBe(0);
    expect(new Set(tintedBoss7.paintColors)).toEqual(new Set([PALETTE.jadeBright]));

    // Zero bounding-box cliff across 11.999 -> 12px boundary
    for (const monochrome of [true, false] as const) {
      const rec12 = createMarkerRecordingCtx();
      drawRoomMarker(rec12.ctx, 'boss', cx, cy, 12, monochrome ? { monochrome: true } : undefined);
      const ext12 = rec12.maxStrokeExpandedExtent(cx, cy);
      const prev = monochrome ? prevExtentMono : prevExtentColor;
      expect(
        ext12,
        `boss ${monochrome ? 'mono' : 'color'} @12px extent (${ext12.toFixed(4)}px) must exceed @11.999px (${prev.toFixed(4)}px)`,
      ).toBeGreaterThan(prev);
    }

    // Exact horizontal mirror symmetry across compact sizes
    for (const size of [7, 8, 9, 9.6, 10, 11, 11.2] as const) {
      const dim = Math.round(size);
      const c = dim * 0.5;
      const rec = createMarkerRecordingCtx();
      drawRoomMarker(rec.ctx, 'boss', c, c, size, { monochrome: true });
      const grid = rec.rasterize1Bit(c, c, size);
      for (let y = 0; y < dim; y += 1) {
        for (let x = 0; x < dim; x += 1) {
          const mirrorCov = requireDefined(
            grid[y * dim + (dim - 1 - x)],
            `boss @${size}px mirror pixel (${dim - 1 - x},${y})`,
          );
          expect(
            grid[y * dim + x],
            `boss @${size}px horizontal mirror symmetry at (${x},${y})`,
          ).toBeCloseTo(mirrorCov, 5);
        }
      }
    }

    // 4x4 supersampled 1-bit open moat & open horn-valley verification at 7..11px:
    // lit twin horns separated by an open horn valley (< 0.30), top & bottom bars, lit inner diamond,
    // and crisp open moat (< 0.30) on all 4 sides
    const bossMoatChecks: readonly {
      readonly size: number;
      readonly litHorns: readonly (readonly [number, number])[];
      readonly openHornValley: readonly (readonly [number, number])[];
      readonly litBars: readonly (readonly [number, number])[];
      readonly litCore: readonly (readonly [number, number])[];
      readonly openMoat: readonly (readonly [number, number])[];
      readonly maxMoatCoverage: number;
    }[] = [
      {
        size: 7,
        litHorns: [
          [1, 0],
          [5, 0],
        ],
        openHornValley: [
          [2, 0],
          [3, 0],
          [4, 0],
        ],
        litBars: [
          [2, 1],
          [3, 1],
          [4, 1],
          [2, 6],
          [3, 6],
          [4, 6],
        ],
        litCore: [
          [3, 3],
          [3, 4],
        ],
        openMoat: [
          [2, 2],
          [3, 2],
          [4, 2],
          [2, 3],
          [4, 3],
          [2, 4],
          [4, 4],
          [2, 5],
          [3, 5],
          [4, 5],
        ],
        maxMoatCoverage: 0.3,
      },
      {
        size: 8,
        litHorns: [
          [1, 0],
          [6, 0],
        ],
        openHornValley: [
          [2, 0],
          [3, 0],
          [4, 0],
          [5, 0],
        ],
        litBars: [
          [3, 1],
          [4, 1],
          [3, 7],
          [4, 7],
        ],
        litCore: [
          [3, 4],
          [4, 4],
        ],
        openMoat: [
          [2, 3],
          [3, 3],
          [4, 3],
          [5, 3],
          [2, 4],
          [5, 4],
          [2, 5],
          [3, 5],
          [4, 5],
          [5, 5],
        ],
        maxMoatCoverage: 0.2,
      },
      {
        size: 9,
        litHorns: [
          [1, 0],
          [7, 0],
          [1, 1],
          [7, 1],
        ],
        openHornValley: [
          [3, 0],
          [4, 0],
          [5, 0],
          [3, 1],
          [4, 1],
          [5, 1],
        ],
        litBars: [
          [4, 2],
          [4, 8],
        ],
        litCore: [
          [4, 4],
          [4, 5],
        ],
        openMoat: [
          [3, 3],
          [4, 3],
          [5, 3],
          [2, 4],
          [3, 4],
          [5, 4],
          [6, 4],
          [2, 5],
          [6, 5],
          [3, 6],
          [4, 6],
          [5, 6],
        ],
        maxMoatCoverage: 0.2,
      },
      {
        size: 10,
        litHorns: [
          [1, 0],
          [8, 0],
          [1, 1],
          [8, 1],
        ],
        openHornValley: [
          [3, 0],
          [4, 0],
          [5, 0],
          [6, 0],
          [3, 1],
          [4, 1],
          [5, 1],
          [6, 1],
        ],
        litBars: [
          [4, 2],
          [5, 2],
          [4, 9],
          [5, 9],
        ],
        litCore: [
          [4, 5],
          [5, 5],
        ],
        openMoat: [
          [3, 3],
          [4, 3],
          [5, 3],
          [6, 3],
          [2, 5],
          [3, 5],
          [6, 5],
          [7, 5],
          [3, 7],
          [4, 7],
          [5, 7],
          [6, 7],
        ],
        maxMoatCoverage: 0.2,
      },
      {
        size: 11,
        litHorns: [
          [1, 0],
          [9, 0],
          [1, 1],
          [9, 1],
        ],
        openHornValley: [
          [4, 0],
          [5, 0],
          [6, 0],
          [4, 1],
          [5, 1],
          [6, 1],
        ],
        litBars: [
          [5, 2],
          [5, 10],
        ],
        litCore: [
          [5, 5],
          [4, 6],
          [5, 6],
          [6, 6],
        ],
        openMoat: [
          [3, 4],
          [4, 4],
          [5, 4],
          [6, 4],
          [7, 4],
          [3, 5],
          [7, 5],
          [2, 6],
          [3, 6],
          [7, 6],
          [8, 6],
          [4, 8],
          [5, 8],
          [6, 8],
        ],
        maxMoatCoverage: 0.2,
      },
    ];
    for (const chk of bossMoatChecks) {
      const rec = createMarkerRecordingCtx();
      const c = chk.size * 0.5;
      drawRoomMarker(rec.ctx, 'boss', c, c, chk.size, { monochrome: true });
      const grid = rec.rasterize1Bit(c, c, chk.size);
      // Analytical continuous-coverage guard at @9px: top bar upper edge must sit >= 1.75px so row-1 valley bleed stays <= 0.25 even under fine MSAA
      if (chk.size === 9) {
        const topBarY9 = Math.min(
          ...rec.recordedStrokeSegments
            .filter((s) => s.strokeIndex === 0 && Math.abs(s.y0 - s.y1) < 1e-6)
            .map((s) => s.y0),
        );
        const halfLw9 = requireDefined(rec.strokeLineWidths[0], 'boss @9px hexagon lineWidth') * 0.5;
        expect(
          2.0 - (topBarY9 - halfLw9),
          'boss @9px analytical continuous top-bar bleed into valley row 1 must stay <= 0.25',
        ).toBeLessThanOrEqual(0.25);
      }
      for (const [hx, hy] of chk.litHorns) {
        expect(grid[hy * chk.size + hx], `boss @${chk.size}px lit horn (${hx},${hy})`).toBeGreaterThanOrEqual(0.35);
      }
      for (const [vx, vy] of chk.openHornValley) {
        expect(
          grid[vy * chk.size + vx],
          `boss @${chk.size}px open horn valley (${vx},${vy}) must stay < 0.30 between twin horns`,
        ).toBeLessThan(0.3);
      }
      for (const [bx, by] of chk.litBars) {
        expect(grid[by * chk.size + bx], `boss @${chk.size}px lit hex bar (${bx},${by})`).toBeGreaterThanOrEqual(0.35);
      }
      for (const [dx, dy] of chk.litCore) {
        expect(grid[dy * chk.size + dx], `boss @${chk.size}px lit inner diamond (${dx},${dy})`).toBeGreaterThanOrEqual(
          0.35,
        );
      }
      for (const [mx, my] of chk.openMoat) {
        expect(grid[my * chk.size + mx], `boss @${chk.size}px open moat (${mx},${my})`).toBeLessThan(
          chk.maxMoatCoverage,
        );
      }
    }

    // Live 1x DPR integer-centered minimap cell alignment at 7px (4, 4) on 8x8 grid:
    // crisp twin horns separated by an open horn valley (< 0.30), single-row crisp top bar,
    // crisp open moat (< 0.15 cardinal, < 0.30 diagonal) separating inner diamond from frame, and mirror symmetry
    const boss7Int = createMarkerRecordingCtx();
    drawRoomMarker(boss7Int.ctx, 'boss', 4, 4, 7, { monochrome: true });
    const boss7IntGrid = boss7Int.rasterize1Bit(4, 4, 8);
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        const mirrorCov = requireDefined(
          boss7IntGrid[y * 8 + (7 - x)],
          `boss @7px int-center mirror pixel (${7 - x},${y})`,
        );
        expect(
          boss7IntGrid[y * 8 + x],
          `boss @7px int-center horizontal mirror symmetry at (${x},${y})`,
        ).toBeCloseTo(mirrorCov, 5);
      }
    }
    for (const [hx, hy] of [
      [1, 0],
      [6, 0],
    ] as const) {
      expect(boss7IntGrid[hy * 8 + hx], `boss @7px int-center lit horn tip (${hx},${hy})`).toBeGreaterThanOrEqual(0.35);
    }
    for (const [hx, hy] of [
      [1, 1],
      [6, 1],
    ] as const) {
      expect(boss7IntGrid[hy * 8 + hx], `boss @7px int-center lit horn (${hx},${hy})`).toBeGreaterThanOrEqual(0.5);
    }
    for (const [vx, vy] of [
      [3, 1],
      [4, 1],
    ] as const) {
      expect(
        boss7IntGrid[vy * 8 + vx],
        `boss @7px int-center open horn valley (${vx},${vy}) must stay < 0.30 so twin horns do not fuse into a flat bar`,
      ).toBeLessThan(0.3);
    }
    for (const [bx, by] of [
      [3, 2],
      [4, 2],
    ] as const) {
      expect(boss7IntGrid[by * 8 + bx], `boss @7px int-center crisp top hex bar (${bx},${by})`).toBeGreaterThanOrEqual(
        0.5,
      );
    }
    for (const [bx, by] of [
      [3, 6],
      [4, 6],
    ] as const) {
      expect(
        boss7IntGrid[by * 8 + bx],
        `boss @7px int-center lit bottom hex bar (${bx},${by})`,
      ).toBeGreaterThanOrEqual(0.35);
    }
    for (const [dx, dy] of [
      [3, 4],
      [4, 4],
    ] as const) {
      expect(boss7IntGrid[dy * 8 + dx], `boss @7px int-center lit inner diamond (${dx},${dy})`).toBeGreaterThanOrEqual(
        0.5,
      );
    }
    for (const [mx, my] of [
      [3, 3],
      [4, 3],
      [2, 4],
      [5, 4],
      [3, 5],
      [4, 5],
    ] as const) {
      expect(
        boss7IntGrid[my * 8 + mx],
        `boss @7px int-center open cardinal moat (${mx},${my}) separating diamond from frame`,
      ).toBeLessThan(0.15);
    }
    for (const [mx, my] of [
      [2, 3],
      [5, 3],
      [2, 5],
      [5, 5],
    ] as const) {
      expect(
        boss7IntGrid[my * 8 + mx],
        `boss @7px int-center open inner corner moat (${mx},${my})`,
      ).toBeLessThan(0.3);
    }

    // Live HUD legend alignment at 11px integer center (6, 6) on 12x12 grid (hud.ts drawRoomMarker(ctx, marker, 6, 6, 11))
    const boss11Legend = createMarkerRecordingCtx();
    drawRoomMarker(boss11Legend.ctx, 'boss', 6, 6, 11, { monochrome: true });
    const boss11LegendGrid = boss11Legend.rasterize1Bit(6, 6, 12);
    for (const [hx, hy] of [
      [2, 1],
      [9, 1],
    ] as const) {
      expect(boss11LegendGrid[hy * 12 + hx], `boss @11px legend lit horn (${hx},${hy})`).toBeGreaterThanOrEqual(0.5);
    }
    for (const [vx, vy] of [
      [4, 1],
      [5, 1],
      [6, 1],
      [7, 1],
    ] as const) {
      expect(boss11LegendGrid[vy * 12 + vx], `boss @11px legend open horn valley (${vx},${vy})`).toBeLessThan(0.15);
    }
    for (const [vx, vy] of [
      [4, 2],
      [5, 2],
      [6, 2],
      [7, 2],
    ] as const) {
      expect(boss11LegendGrid[vy * 12 + vx], `boss @11px legend open upper valley notch (${vx},${vy})`).toBeLessThan(
        0.3,
      );
    }
    for (const [bx, by] of [
      [4, 3],
      [5, 3],
      [6, 3],
      [7, 3],
    ] as const) {
      expect(boss11LegendGrid[by * 12 + bx], `boss @11px legend crisp single-row top bar (${bx},${by})`).toBeGreaterThanOrEqual(
        0.75,
      );
    }
    for (const [dx, dy] of [
      [5, 6],
      [6, 6],
      [5, 7],
      [6, 7],
    ] as const) {
      expect(boss11LegendGrid[dy * 12 + dx], `boss @11px legend lit core (${dx},${dy})`).toBeGreaterThanOrEqual(0.5);
    }
    for (const [mx, my] of [
      [4, 4],
      [5, 4],
      [6, 4],
      [7, 4],
      [4, 6],
      [7, 6],
      [4, 8],
      [5, 8],
      [6, 8],
      [7, 8],
    ] as const) {
      expect(boss11LegendGrid[my * 12 + mx], `boss @11px legend open moat (${mx},${my})`).toBeLessThan(0.2);
    }

    // 2D 16-phase subpixel resilience at 7px across (cx, cy) in {3.5, 3.75, 4.0, 4.25}^2:
    // both vertical (top bar -> top moat -> core -> bot moat -> bot bar) and horizontal (left wall -> moat -> core -> moat -> right wall)
    for (const subCx of [3.5, 3.75, 4.0, 4.25] as const) {
      for (const subCy of [3.5, 3.75, 4.0, 4.25] as const) {
        const subRec = createMarkerRecordingCtx();
        drawRoomMarker(subRec.ctx, 'boss', subCx, subCy, 7, { monochrome: true });
        const subGrid = subRec.rasterize1Bit(4, 4, 8);
        const subCell = (gx: number, gy: number): number =>
          requireDefined(subGrid[gy * 8 + gx], `boss @7px subpixel (${subCx},${subCy}) cell (${gx},${gy})`);
        const col = Math.floor(subCx);
        let stageV = 0; // 0=top bar, 1=top moat, 2=core, 3=bot moat, 4=bot bar, 5=done
        for (let gy = 0; gy < 8; gy += 1) {
          const cov = subCell(col, gy);
          if (stageV === 0 && cov >= 0.35) stageV = 1;
          else if (stageV === 1 && cov < 0.3) stageV = 2;
          else if (stageV === 2 && cov >= 0.35) stageV = 3;
          else if (stageV === 3 && cov < 0.3) stageV = 4;
          else if (stageV === 4 && cov >= 0.35) stageV = 5;
        }
        expect(
          stageV,
          `boss @7px subpixel phase (${subCx},${subCy}) must render top bar -> top moat -> core -> bottom moat -> bottom bar`,
        ).toBe(5);

        const subDiaPts = requireDefined(
          subRec.recordedFillPolygons[0],
          `boss @7px subpixel (${subCx},${subCy}) inner diamond polygon`,
        );
        const subDiaCy =
          (Math.min(...subDiaPts.map((p) => p.y)) + Math.max(...subDiaPts.map((p) => p.y))) * 0.5;
        const row = Math.floor(subDiaCy);
        let stageH = 0; // 0=left wall, 1=left moat, 2=core, 3=right moat, 4=right wall, 5=done
        for (let gx = 0; gx < 8; gx += 1) {
          const cov = subCell(gx, row);
          if (stageH === 0 && cov >= 0.35) stageH = 1;
          else if (stageH === 1 && cov < 0.3) stageH = 2;
          else if (stageH === 2 && cov >= 0.35) stageH = 3;
          else if (stageH === 3 && cov < 0.3) stageH = 4;
          else if (stageH === 4 && cov >= 0.35) stageH = 5;
        }
        expect(
          stageH,
          `boss @7px subpixel phase (${subCx},${subCy}) must render left wall -> left moat -> core -> right moat -> right wall`,
        ).toBe(5);

        // Twin horns separated by an open horn valley (< 0.30) must survive all 16/16 2D subpixel phases
        let bestSubHorn = 0;
        for (const hornRow of [0, 1] as const) {
          const valleyMax = Math.max(subCell(3, hornRow), subCell(4, hornRow));
          if (valleyMax < 0.3) {
            const leftHornMax = Math.max(subCell(0, hornRow), subCell(1, hornRow), subCell(2, hornRow));
            const rightHornMax = Math.max(subCell(5, hornRow), subCell(6, hornRow), subCell(7, hornRow));
            bestSubHorn = Math.max(bestSubHorn, Math.min(leftHornMax, rightHornMax));
          }
        }
        expect(
          bestSubHorn,
          `boss @7px subpixel phase (${subCx},${subCy}) must preserve both twin horns (>= 0.35) across an open valley (< 0.30)`,
        ).toBeGreaterThanOrEqual(0.35);
      }
    }
  });

  it('maintains 11/11 distinct 1-bit rasterized silhouettes and pairwise IoU/Hamming separation at 7px, 8px, and fractional live minimap sizes (9.6px, 11.2px)', () => {
    const newSet = new Set<string>(NEW_SPECIAL_MARKERS);
    const symCheckedSet = new Set<string>([
      'entrance',
      'encounter',
      'relic',
      'sanctuary',
      'boss',
      ...NEW_SPECIAL_MARKERS,
    ]);

    for (const size of [7, 8, 9.6, 11.2] as const) {
      const dim = Math.round(size);
      const half = size * 0.5;
      const exactSignatures = new Map<string, string>();
      const bitmapSignatures = new Map<string, string>();
      const bitmaps = new Map<string, Uint8Array>();

      for (const marker of ALL_ACTIVE_MARKERS) {
        const mono = createMarkerRecordingCtx();
        drawRoomMarker(mono.ctx, marker, 32, 32, size, { monochrome: true });
        expect(mono.saveDepth(), `${marker} mono @${size}px saveDepth`).toBe(0);
        expect(new Set(mono.paintColors), `${marker} mono @${size}px pure 1-bit`).toEqual(
          new Set([PALETTE.textPrimary]),
        );
        expect(
          mono.maxStrokeExpandedExtent(32, 32),
          `${marker} mono @${size}px exact cap/miter extent <= ${half}`,
        ).toBeLessThanOrEqual(half);

        const exactSig = mono.geometryOps.join('|');
        const grid = mono.rasterize1Bit(32, 32, size);
        const binary = new Uint8Array(grid.length);
        let bitStr = '';
        let litCount = 0;
        for (let k = 0; k < grid.length; k += 1) {
          const on = grid[k]! >= 0.35 ? 1 : 0;
          binary[k] = on;
          bitStr += on === 1 ? '1' : '0';
          litCount += on;
        }
        expect(litCount, `${marker} @${size}px visible 1-bit foreground pixels`).toBeGreaterThan(8);

        // Preserve horizontal mirror symmetry on all 10 horizontally symmetric active markers (all except exit) at compact minimap sizes
        if (symCheckedSet.has(marker)) {
          for (let y = 0; y < dim; y += 1) {
            for (let x = 0; x < dim; x += 1) {
              expect(
                grid[y * dim + x],
                `${marker} @${size}px horizontal mirror symmetry at (${x},${y})`,
              ).toBeCloseTo(grid[y * dim + (dim - 1 - x)]!, 5);
            }
          }
        }

        expect(
          exactSignatures.has(exactSig),
          `@${size}px exact monochrome geometry collision: ${marker} vs ${exactSignatures.get(exactSig)}`,
        ).toBe(false);
        exactSignatures.set(exactSig, marker);

        expect(
          bitmapSignatures.has(bitStr),
          `@${size}px 1-bit rasterized bitmap collision: ${marker} vs ${bitmapSignatures.get(bitStr)}`,
        ).toBe(false);
        bitmapSignatures.set(bitStr, marker);
        bitmaps.set(marker, binary);
      }

      expect(exactSignatures.size, `@${size}px 11 distinct exact silhouettes`).toBe(11);
      expect(bitmapSignatures.size, `@${size}px 11 distinct 1-bit bitmaps`).toBe(11);

      const maxAllIou = size === 7 ? 0.66 : 0.62;
      const minAllHamming = size === 7 ? 11 : size === 8 ? 12 : size === 9.6 ? 16 : 24;
      const maxNewIou = size === 7 ? 0.55 : 0.52;
      const minNewHamming = size === 7 ? 12 : size === 8 ? 14 : 22;

      for (let i = 0; i < ALL_ACTIVE_MARKERS.length; i += 1) {
        for (let j = i + 1; j < ALL_ACTIVE_MARKERS.length; j += 1) {
          const mA = ALL_ACTIVE_MARKERS[i]!;
          const mB = ALL_ACTIVE_MARKERS[j]!;
          const a = bitmaps.get(mA)!;
          const b = bitmaps.get(mB)!;
          let inter = 0;
          let union = 0;
          let hamming = 0;
          for (let k = 0; k < a.length; k += 1) {
            if (a[k] === 1 && b[k] === 1) inter += 1;
            if (a[k] === 1 || b[k] === 1) union += 1;
            if (a[k] !== b[k]) hamming += 1;
          }
          const iou = union > 0 ? inter / union : 0;
          const involvesNew = newSet.has(mA) || newSet.has(mB);
          const allowedIou = involvesNew ? maxNewIou : maxAllIou;
          const requiredHamming = involvesNew ? minNewHamming : minAllHamming;

          expect(
            iou,
            `@${size}px 1-bit IoU(${mA}, ${mB})=${iou.toFixed(3)} exceeds ${allowedIou}`,
          ).toBeLessThanOrEqual(allowedIou);
          expect(
            hamming,
            `@${size}px 1-bit Hamming(${mA}, ${mB})=${hamming} below ${requiredHamming}`,
          ).toBeGreaterThanOrEqual(requiredHamming);
        }
      }
    }
  });

  it('locks exact SHA-256 bit-identical Canvas2D draw streams for all 11 markers across size >= 12px (12, 16, 24, 32, 64px)', () => {
    const captureExactStream = (marker: Exclude<RoomMarker, 'none'>, size: number, monochrome: boolean): string => {
      const ops: string[] = [];
      let st = { ss: '', fs: '', lw: 1, lc: 'butt', lj: 'miter', ml: 10, ga: 1 };
      const stack: Array<typeof st> = [];
      const ctx = {
        get strokeStyle() {
          return st.ss;
        },
        set strokeStyle(v: string) {
          st.ss = String(v);
        },
        get fillStyle() {
          return st.fs;
        },
        set fillStyle(v: string) {
          st.fs = String(v);
        },
        get lineWidth() {
          return st.lw;
        },
        set lineWidth(v: number) {
          st.lw = v;
        },
        get lineCap() {
          return st.lc;
        },
        set lineCap(v: string) {
          st.lc = v;
        },
        get lineJoin() {
          return st.lj;
        },
        set lineJoin(v: string) {
          st.lj = v;
        },
        get miterLimit() {
          return st.ml;
        },
        set miterLimit(v: number) {
          st.ml = v;
        },
        get globalAlpha() {
          return st.ga;
        },
        set globalAlpha(v: number) {
          st.ga = v;
        },
        save() {
          stack.push({ ...st });
          ops.push('save');
        },
        restore() {
          const prev = stack.pop();
          if (prev !== undefined) st = prev;
          ops.push('restore');
        },
        translate(x: number, y: number) {
          ops.push(`T:${x},${y}`);
        },
        scale(x: number, y: number) {
          ops.push(`SC:${x},${y}`);
        },
        rotate(a: number) {
          ops.push(`R:${a}`);
        },
        beginPath() {
          ops.push('BP');
        },
        closePath() {
          ops.push('CP');
        },
        moveTo(x: number, y: number) {
          ops.push(`M:${x},${y}`);
        },
        lineTo(x: number, y: number) {
          ops.push(`L:${x},${y}`);
        },
        arc(x: number, y: number, r: number, s: number, e: number, ccw = false) {
          ops.push(`A:${x},${y},${r},${s},${e},${ccw ? 1 : 0}`);
        },
        quadraticCurveTo(a: number, b: number, c: number, d: number) {
          ops.push(`Q:${a},${b},${c},${d}`);
        },
        bezierCurveTo(a: number, b: number, c: number, d: number, e: number, f: number) {
          ops.push(`C:${a},${b},${c},${d},${e},${f}`);
        },
        stroke() {
          ops.push(`S:${st.ss}|${st.lw}|${st.lc}|${st.lj}|${st.ml}|${st.ga}`);
        },
        fill() {
          ops.push(`F:${st.fs}|${st.ga}`);
        },
        strokeRect(x: number, y: number, w: number, h: number) {
          ops.push(`SR:${x},${y},${w},${h}|${st.ss}|${st.lw}|${st.lc}|${st.lj}`);
        },
        fillRect(x: number, y: number, w: number, h: number) {
          ops.push(`FR:${x},${y},${w},${h}|${st.fs}`);
        },
        setLineDash(d: readonly number[]) {
          ops.push(`D:${d.join(',')}`);
        },
      } as unknown as CanvasRenderingContext2D;

      drawRoomMarker(ctx, marker, 48, 48, size, monochrome ? { monochrome: true } : undefined);
      return ops.join('\n');
    };

    const baselineSha256BySize: Readonly<Record<12 | 16 | 24 | 32 | 64, string>> = {
      12: '369e5f2d0310161200cd3666ab8f7696233c6da1a74fefff6a6d10c3a8fc1d96',
      16: 'd13d42e9f3827c6f9884826b6d9f0f7af948604af07e722baa8d5f3d44a28ede',
      24: 'cc2e67a390ff0256eab35c754b4f27069420dd8cb67dac546d73f4cbffd38fd2',
      32: 'ae7c6797640ad12811ff5d361a988d2684e3b92472c0ee2579eeac883e753ada',
      64: 'c15aaca669637b8dec024629640763deb1d39207defbbbc18e38db88760bc259',
    };

    for (const size of [12, 16, 24, 32, 64] as const) {
      const hash = crypto.createHash('sha256');
      for (const marker of ALL_ACTIVE_MARKERS) {
        hash.update(`COLOR:${marker}:${size}\n${captureExactStream(marker, size, false)}\n`);
        hash.update(`MONO:${marker}:${size}\n${captureExactStream(marker, size, true)}\n`);
      }
      expect(hash.digest('hex'), `size=${size}px must remain 100% SHA-256 bit-identical to pre-fix baseline`).toBe(
        baselineSha256BySize[size],
      );
    }

    // Explicit size=12 boundary lock: compact <12 overrides must NOT leak to size=12
    const r12 = 12 * 0.42;
    const relic12 = createMarkerRecordingCtx();
    drawRoomMarker(relic12.ctx, 'relic', 48, 48, 12);
    const relic12Arcs = relic12.recordedArcs.filter((a) => a.op === 'fill');
    expect(relic12Arcs).toHaveLength(2);
    expect(relic12Arcs[1]!.radius, 'relic @12px keeps legacy 1.4px dot floor').toBeCloseTo(1.4, 9);
    expect(relic12Arcs[0]!.radius, 'relic @12px keeps legacy 1.4*1.85px halo').toBeCloseTo(1.4 * 1.85, 9);

    const ent12 = createMarkerRecordingCtx();
    drawRoomMarker(ent12.ctx, 'entrance', 48, 48, 12);
    const ent12Horiz = ent12.recordedStrokeSegments
      .filter((s) => Math.abs(s.y0 - s.y1) < 1e-6 && Math.abs(s.x0 - s.x1) > 1e-6)
      .sort((a, b) => a.y0 - b.y0);
    expect(ent12Horiz).toHaveLength(2);
    expect(ent12Horiz[0]!.y0 - 48, 'entrance @12px keeps legacy -0.66*r topY').toBeCloseTo(-0.66 * r12, 9);
    expect(ent12Horiz[1]!.y0 - 48, 'entrance @12px keeps legacy -0.34*r lintelY').toBeCloseTo(-0.34 * r12, 9);

    // Explicit size=8 boundary lock for entrance: <8px lintel separation must NOT leak to size=8
    const r8 = 8 * 0.42;
    const ent8 = createMarkerRecordingCtx();
    drawRoomMarker(ent8.ctx, 'entrance', 48, 48, 8);
    const ent8Horiz = ent8.recordedStrokeSegments
      .filter((s) => Math.abs(s.y0 - s.y1) < 1e-6 && Math.abs(s.x0 - s.x1) > 1e-6)
      .sort((a, b) => a.y0 - b.y0);
    expect(ent8Horiz).toHaveLength(2);
    expect(ent8Horiz[0]!.y0 - 48, 'entrance @8px keeps -0.78*r topY').toBeCloseTo(-0.78 * r8, 9);
    expect(ent8Horiz[1]!.y0 - 48, 'entrance @8px keeps -0.24*r lintelY').toBeCloseTo(-0.24 * r8, 9);

    // Explicit size=12 boundary lock for exit: compact butt cap & compact steps must NOT leak to size=12
    const exit12 = createMarkerRecordingCtx();
    drawRoomMarker(exit12.ctx, 'exit', 48, 48, 12);
    expect(exit12.strokeLineCaps, 'exit @12px keeps legacy square caps on both strokes').toEqual(['square', 'square']);
    const exit12Treads = exit12.recordedStrokeSegments
      .filter((s) => s.strokeIndex === 1 && Math.abs(s.y0 - s.y1) < 1e-6 && Math.abs(s.x0 - s.x1) > 1e-6)
      .sort((a, b) => a.y0 - b.y0);
    expect(exit12Treads).toHaveLength(3);
    expect(exit12Treads[0]!.y0 - 48, 'exit @12px keeps legacy -0.10*r step 1').toBeCloseTo(-0.10 * r12, 9);
    expect(exit12Treads[1]!.y0 - 48, 'exit @12px keeps legacy 0.28*r step 2').toBeCloseTo(0.28 * r12, 9);
    expect(exit12Treads[2]!.y0 - 48, 'exit @12px keeps legacy 0.66*r step 3').toBeCloseTo(0.66 * r12, 9);

    // Explicit size=12 boundary lock for encounter: compact butt cap & compact coordinates must NOT leak to size=12
    const enc12 = createMarkerRecordingCtx();
    drawRoomMarker(enc12.ctx, 'encounter', 48, 48, 12);
    expect(enc12.strokeLineCaps, 'encounter @12px keeps legacy square caps on both strokes').toEqual([
      'square',
      'square',
    ]);
    const enc12Chev = enc12.recordedStrokeSegments.filter((s) => s.strokeIndex === 0);
    const enc12Blades = enc12.recordedStrokeSegments.filter((s) => s.strokeIndex === 1);
    expect(enc12Chev).toHaveLength(2);
    expect(enc12Blades).toHaveLength(2);
    expect(enc12Chev[0]!.x0 - 48, 'encounter @12px keeps legacy -0.86*r chevron X').toBeCloseTo(-0.86 * r12, 9);
    expect(enc12Chev[0]!.y0 - 48, 'encounter @12px keeps legacy -0.16*r chevron top Y').toBeCloseTo(-0.16 * r12, 9);
    expect(enc12Chev[0]!.y1 - 48, 'encounter @12px keeps legacy 0.88*r chevron bottom Y').toBeCloseTo(0.88 * r12, 9);
    expect(enc12Blades[0]!.x0 - 48, 'encounter @12px keeps legacy -0.58*r blade top X').toBeCloseTo(-0.58 * r12, 9);
    expect(enc12Blades[0]!.y0 - 48, 'encounter @12px keeps legacy -0.78*r blade top Y').toBeCloseTo(-0.78 * r12, 9);
    expect(enc12Blades[0]!.x1 - 48, 'encounter @12px keeps legacy 0.32*r blade bottom X').toBeCloseTo(0.32 * r12, 9);
    expect(enc12Blades[0]!.y1 - 48, 'encounter @12px keeps legacy 0.14*r blade bottom Y').toBeCloseTo(0.14 * r12, 9);

    // Explicit size=12 boundary lock for sanctuary: compact 0.48*r outerStar must NOT leak to size=12
    const sanc12 = createMarkerRecordingCtx();
    drawRoomMarker(sanc12.ctx, 'sanctuary', 48, 48, 12);
    const sanc12Rings = sanc12.recordedArcs.filter((a) => a.op === 'stroke');
    expect(sanc12Rings).toHaveLength(1);
    expect(sanc12Rings[0]!.radius, 'sanctuary @12px keeps legacy 0.90*r ring radius').toBeCloseTo(0.90 * r12, 9);
    expect(sanc12.recordedFillPolygons).toHaveLength(1);
    const sanc12MaxR = Math.max(
      ...sanc12.recordedFillPolygons[0]!.map((p) => Math.hypot(p.x - 48, p.y - 48)),
    );
    expect(sanc12MaxR, 'sanctuary @12px keeps legacy 0.58*r outerStar tip').toBeCloseTo(0.58 * r12, 9);

    // Explicit size=12 boundary lock for boss: compact round cap & compact hex/diamond must NOT leak to size=12
    const boss12 = createMarkerRecordingCtx();
    drawRoomMarker(boss12.ctx, 'boss', 48, 48, 12);
    expect(boss12.strokeLineCaps, 'boss @12px keeps legacy square caps on both strokes').toEqual([
      'square',
      'square',
    ]);
    const boss12Hex = boss12.recordedStrokeSegments.filter((s) => s.strokeIndex === 0);
    const boss12Horns = boss12.recordedStrokeSegments.filter((s) => s.strokeIndex === 1);
    expect(boss12Hex).toHaveLength(6);
    expect(boss12Horns).toHaveLength(2);
    const boss12HexYs = boss12Hex.flatMap((s) => [s.y0 - 48, s.y1 - 48]);
    const boss12HexXs = boss12Hex.flatMap((s) => [s.x0 - 48, s.x1 - 48]);
    expect(Math.min(...boss12HexYs), 'boss @12px keeps legacy -0.50*r topY').toBeCloseTo(-0.50 * r12, 9);
    expect(Math.max(...boss12HexYs), 'boss @12px keeps legacy 0.78*r botY').toBeCloseTo(0.78 * r12, 9);
    expect(Math.max(...boss12HexXs), 'boss @12px keeps legacy 0.82*r hexMidX').toBeCloseTo(0.82 * r12, 9);
    const boss12FirstHorn = requireDefined(boss12Horns[0], 'boss @12px first horn segment');
    expect(boss12FirstHorn.y1 - 48, 'boss @12px keeps legacy -0.94*r hornY').toBeCloseTo(-0.94 * r12, 9);
    expect(boss12.recordedFillPolygons).toHaveLength(1);
    const boss12Dia = requireDefined(boss12.recordedFillPolygons[0], 'boss @12px inner diamond polygon');
    expect(boss12Dia).toHaveLength(4);
    expect(
      (Math.max(...boss12Dia.map((p) => p.x)) - Math.min(...boss12Dia.map((p) => p.x))) * 0.5,
      'boss @12px keeps legacy 0.36*r inner diamond rx',
    ).toBeCloseTo(0.36 * r12, 9);
    expect(
      (Math.max(...boss12Dia.map((p) => p.y)) - Math.min(...boss12Dia.map((p) => p.y))) * 0.5,
      'boss @12px keeps legacy 0.26*r inner diamond ry',
    ).toBeCloseTo(0.26 * r12, 9);
    expect(
      (Math.max(...boss12Dia.map((p) => p.y)) + Math.min(...boss12Dia.map((p) => p.y))) * 0.5 - 48,
      'boss @12px keeps legacy 0.14*r inner diamond cy',
    ).toBeCloseTo(0.14 * r12, 9);
  });

  it('enforces explicit multi-segment geometry for secret (zero setLineDash) and exact locked PALETTE colors for all 11 markers', () => {
    for (const marker of NEW_SPECIAL_MARKERS) {
      const rec = createMarkerRecordingCtx();
      drawRoomMarker(rec.ctx, marker, 32, 32, 24);
      const expectedPrimary = EXPECTED_NEW_PRIMARY_COLORS[marker];
      expect(rec.paintColors.includes(expectedPrimary), `${marker} must paint primary ${expectedPrimary}`).toBe(true);

      if (marker === 'elite') {
        expect(new Set(rec.paintColors)).toEqual(new Set([PALETTE.foeOchre, PALETTE.amberBright]));
        // Custom color override suppresses secondary pip to honor caller tint cleanly
        const tinted = createMarkerRecordingCtx();
        drawRoomMarker(tinted.ctx, 'elite', 32, 32, 24, { color: PALETTE.textPrimary });
        expect(new Set(tinted.paintColors)).toEqual(new Set([PALETTE.textPrimary]));
      } else {
        expect(new Set(rec.paintColors)).toEqual(new Set([expectedPrimary]));
      }
    }

    // Secret marker explicitly draws 3 separate broken doorframe segments without setLineDash
    // and succeeds identically on minimal Canvas2D stubs where ctx.setLineDash is undefined
    const secretRec = createMarkerRecordingCtx();
    drawRoomMarker(secretRec.ctx, 'secret', 32, 32, 24, { monochrome: true });
    expect(secretRec.dashCalls.every((d) => d.length === 0)).toBe(true);
    expect(secretRec.strokedSubpaths.length).toBe(1);
    expect(secretRec.strokedSubpaths[0]).toBe(3);
    expect(secretRec.fillColors.length).toBe(1);

    const noDashRec = createMarkerRecordingCtx();
    Reflect.deleteProperty(noDashRec.ctx as unknown as Record<string, unknown>, 'setLineDash');
    drawRoomMarker(noDashRec.ctx, 'secret', 32, 32, 24, { monochrome: true });
    expect(noDashRec.saveDepth()).toBe(0);
    expect(noDashRec.geometryOps).toEqual(secretRec.geometryOps);

    // All 6 legacy active markers keep their exact primary colors, stroke/fill structure, and deterministic output intact
    const expectedLegacyStrokeFill: Readonly<Record<LegacyActiveMarker, readonly [number, number]>> = {
      entrance: [1, 0],
      encounter: [2, 0],
      relic: [1, 2],
      sanctuary: [1, 1],
      exit: [2, 0],
      boss: [2, 1],
    };
    for (const marker of LEGACY_ACTIVE_MARKERS) {
      const recA = createMarkerRecordingCtx();
      const recB = createMarkerRecordingCtx();
      drawRoomMarker(recA.ctx, marker, 32, 32, 24);
      drawRoomMarker(recB.ctx, marker, 32, 32, 24);
      expect(recA.geometryOps).toEqual(recB.geometryOps);
      expect(recA.paintColors).toEqual(recB.paintColors);
      expect(recA.paintColors.includes(EXPECTED_LEGACY_PRIMARY_COLORS[marker])).toBe(true);
      const [expStrokes, expFills] = expectedLegacyStrokeFill[marker];
      expect(recA.strokeColors.length, `legacy ${marker} stroke count`).toBe(expStrokes);
      expect(recA.fillColors.length, `legacy ${marker} fill count`).toBe(expFills);
    }

    // Boss keeps its amberPrimary inner diamond in default color mode and pure 1-bit in monochrome
    const bossColor = createMarkerRecordingCtx();
    drawRoomMarker(bossColor.ctx, 'boss', 32, 32, 24);
    expect(new Set(bossColor.paintColors)).toEqual(new Set([PALETTE.dangerCoral, PALETTE.amberPrimary]));
  });

  it('safely no-ops on marker="none" and degenerate non-positive or non-finite inputs', () => {
    const rec = createMarkerRecordingCtx();

    for (const size of MARKER_SIZES) {
      drawRoomMarker(rec.ctx, 'none', 16, 16, size);
      drawRoomMarker(rec.ctx, 'none', 16, 16, size, { monochrome: true });
    }

    for (const marker of ALL_ACTIVE_MARKERS) {
      drawRoomMarker(rec.ctx, marker, 16, 16, 0);
      drawRoomMarker(rec.ctx, marker, 16, 16, -12);
      drawRoomMarker(rec.ctx, marker, 16, 16, Number.NaN);
      drawRoomMarker(rec.ctx, marker, 16, 16, Number.POSITIVE_INFINITY);
      drawRoomMarker(rec.ctx, marker, Number.NaN, 16, 24);
      drawRoomMarker(rec.ctx, marker, 16, Number.NEGATIVE_INFINITY, 24);
    }

    expect(rec.geometryOps.length).toBe(0);
    expect(rec.paintColors.length).toBe(0);
    expect(rec.saveDepth()).toBe(0);

    // Invalid lineWidth gracefully falls back to default stroke width without throwing
    for (const marker of NEW_SPECIAL_MARKERS) {
      for (const badLw of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
        const safe = createMarkerRecordingCtx();
        drawRoomMarker(safe.ctx, marker, 24, 24, 24, { lineWidth: badLw });
        expect(safe.saveDepth()).toBe(0);
        expect(safe.paintColors.length).toBeGreaterThan(0);
      }
    }

    // Corrupted / unknown runtime marker value safely no-ops without crashing in both drawRoomMarker & drawDungeonTile
    const unknownMarker = 'corrupted_unknown_marker' as unknown as RoomMarker;
    const unknownEmblemRec = createMarkerRecordingCtx();
    drawRoomMarker(unknownEmblemRec.ctx, unknownMarker, 24, 24, 24);
    expect(unknownEmblemRec.saveDepth()).toBe(0);
    expect(unknownEmblemRec.paintColors.length).toBe(0);

    const unknownTileRec = createSpyTileCtx();
    drawDungeonTile(
      unknownTileRec.ctx,
      { floor: 1, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: unknownMarker, hasLantern: false },
      0,
      0,
      48,
      0.5,
    );
    expect(unknownTileRec.getSaveDepth()).toBe(0);
  });
});

// =============================================================================
// 2. WCAG 2.1 AA Contrast & Machado 2009 CVD Guards Across All 5 Floors
// =============================================================================

describe('New room markers: WCAG 2.1 AA (>= 4.5:1) & Machado P/D/T CVD contrast across all 5 floors', () => {
  it('clears >= 4.5:1 in Normal vision AND Protanopia / Deuteranopia / Tritanopia on every floorBase & floorWash (1F-5F)', () => {
    const cvdModes = [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const;

    for (const marker of NEW_SPECIAL_MARKERS) {
      // Extract actual rendered colors directly from drawRoomMarker
      const rec = createMarkerRecordingCtx();
      drawRoomMarker(rec.ctx, marker, 32, 32, 24);
      const renderedHexes = Array.from(new Set(rec.paintColors)).filter((c) => /^#[0-9A-F]{6}$/i.test(c));
      expect(renderedHexes.length, `${marker} must paint valid hex palette tokens`).toBeGreaterThan(0);

      for (const fgHex of renderedHexes) {
        for (const floor of ALL_FLOORS) {
          const p = FLOOR_THEMES[floor].palette;
          for (const [surfaceName, bgHex] of [
            ['floorBase', p.floorBase],
            ['floorWash', p.floorWash],
          ] as const) {
            const normalCr = contrastRatio(fgHex, bgHex);
            expect(
              normalCr,
              `${marker} (${fgHex}) on ${floor}F ${surfaceName} (${bgHex}) Normal CR=${normalCr.toFixed(2)}`,
            ).toBeGreaterThanOrEqual(4.5);

            for (const [modeName, matrix] of cvdModes) {
              const cvdCr = cvdContrastRatio(fgHex, bgHex, matrix);
              expect(
                cvdCr,
                `${marker} (${fgHex}) on ${floor}F ${surfaceName} (${bgHex}) [${modeName}] CR=${cvdCr.toFixed(2)}`,
              ).toBeGreaterThanOrEqual(4.5);
            }
          }
        }
      }
    }
  });
});

// =============================================================================
// 3. Dungeon Tile & Incremental Static Cache Patching (Uint16Array 4-Bit Marker)
// =============================================================================

describe('Dungeon tile & viewport static cache: all 12 RoomMarkers, 4-bit packing & zero WITH_ALPHA_CACHE churn', () => {
  it('renders all 12 RoomMarkers deterministically across all 5 floors, suppresses hidden fog, and causes zero WITH_ALPHA_CACHE churn on all 5 new markers', () => {
    const fogStates: readonly FogState[] = ['hidden', 'explored', 'visible'];
    const sampleTimes = [0, 0.17, 0.43, 1.19, 2.71] as const;

    for (const floor of ALL_FLOORS) {
      for (const fog of fogStates) {
        for (const marker of ALL_MARKERS) {
          const recA = createSpyTileCtx();
          const recB = createSpyTileCtx();
          const input = { floor, gridX: 3, gridY: 4, walkable: true, fog, marker, hasLantern: false };
          drawDungeonTile(recA.ctx, input, 0, 0, 48, 0.6);
          drawDungeonTile(recB.ctx, input, 0, 0, 48, 0.6);
          expect(recA.getSaveDepth()).toBe(0);
          expect(recA.ops).toEqual(recB.ops);
        }
      }

      // Hidden fog must strictly suppress every new special marker (identical to marker='none')
      const hiddenPlain = createSpyTileCtx();
      drawDungeonTile(
        hiddenPlain.ctx,
        { floor, gridX: 2, gridY: 2, walkable: true, fog: 'hidden', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0.5,
      );
      for (const marker of NEW_SPECIAL_MARKERS) {
        const hiddenMarker = createSpyTileCtx();
        drawDungeonTile(
          hiddenMarker.ctx,
          { floor, gridX: 2, gridY: 2, walkable: true, fog: 'hidden', marker, hasLantern: false },
          0,
          0,
          48,
          0.5,
        );
        expect(hiddenMarker.ops, `${floor}F hidden ${marker} must not leak`).toEqual(hiddenPlain.ops);
      }
    }

    // Zero WITH_ALPHA_CACHE continuous-float churn across animation frames for all 5 new markers
    // (disable player light fallback gradient via non-finite player coords so only floor/marker rgba strings are observed)
    for (const marker of NEW_SPECIAL_MARKERS) {
      let refTileRgba: string[] | null = null;
      let refViewportRgba: string[] | null = null;
      const baseDungeon = buildMarkerTestDungeon(
        9,
        7,
        (x, y) => (x === 3 && y === 3 ? { marker, fog: 'visible' } : undefined),
        3,
      );
      const dungeon: DungeonRenderView = {
        ...baseDungeon,
        playerX: Number.NaN,
        playerY: Number.NaN,
      };

      for (const t of sampleTimes) {
        const tileRec = createSpyTileCtx();
        drawDungeonTile(
          tileRec.ctx,
          { floor: 3, gridX: 3, gridY: 3, walkable: true, fog: 'visible', marker, hasLantern: false },
          0,
          0,
          48,
          t,
        );
        expect(tileRec.getSaveDepth()).toBe(0);
        const tileRgba = extractUniqueRgbaStrings(tileRec.styles);
        if (refTileRgba === null) refTileRgba = tileRgba;
        else expect(tileRgba, `drawDungeonTile ${marker} at t=${t} must not churn withAlpha`).toEqual(refTileRgba);

        const vpRec = createSpyTileCtx();
        drawDungeonViewport(vpRec.ctx, dungeon, VIEWPORT.width, VIEWPORT.height, t, { skipPlayerToken: true });
        expect(vpRec.getSaveDepth()).toBe(0);
        const vpRgba = extractUniqueRgbaStrings(vpRec.styles);
        if (refViewportRgba === null) refViewportRgba = vpRgba;
        else expect(vpRgba, `drawDungeonViewport ${marker} at t=${t} must not churn withAlpha`).toEqual(refViewportRgba);
      }
    }
  });

  it('cleanly detects and incrementally patches every 4-bit marker transition (including 3-bit collision pairs trap:8<->none:0, altar:9<->entrance:1, elite:10<->encounter:2, secret:11<->relic:3) with bit-for-bit cold redraw parity', () => {
    const w = 14;
    const h = 10;
    const rawTileSize = Math.floor(
      Math.min((VIEWPORT.width * 0.72) / w, (VIEWPORT.height * 0.76) / h),
    );
    const tileSize = Math.max(48, Math.min(64, rawTileSize));
    const pad = tileSize * 2;
    const baseOriginX = Math.round(VIEWPORT.width * 0.5 - (Math.floor(w / 2) + 0.5) * tileSize);
    const baseOriginY = Math.round(VIEWPORT.height * 0.5 - (Math.floor(h / 2) + 0.5) * tileSize);
    const drawOriginX = baseOriginX + pad;
    const drawOriginY = baseOriginY + pad;

    const targetX = 4;
    const targetY = 4;
    const targetPxX = drawOriginX + targetX * tileSize;
    const targetPxY = drawOriginY + targetY * tileSize;

    const transitions: readonly {
      readonly from: RoomMarker;
      readonly to: RoomMarker;
      readonly fog?: FogState;
      readonly label: string;
    }[] = [
      { from: 'vault', to: 'none', label: 'vault(7) -> none(0)' },
      { from: 'trap', to: 'none', label: 'trap(8) -> none(0) [old 3-bit collision!]' },
      { from: 'trap', to: 'none', fog: 'explored', label: 'explored trap(8) -> none(0) [old 3-bit collision!]' },
      { from: 'none', to: 'trap', label: 'none(0) -> trap(8) [old 3-bit collision!]' },
      { from: 'vault', to: 'altar', label: 'vault(7) -> altar(9)' },
      { from: 'altar', to: 'entrance', label: 'altar(9) -> entrance(1) [old 3-bit collision!]' },
      { from: 'elite', to: 'encounter', label: 'elite(10) -> encounter(2) [old 3-bit collision!]' },
      { from: 'secret', to: 'relic', label: 'secret(11) -> relic(3) [old 3-bit collision!]' },
      { from: 'secret', to: 'none', label: 'secret(11) -> none(0)' },
      { from: 'altar', to: 'none', label: 'altar(9) -> none(0)' },
      { from: 'elite', to: 'none', label: 'elite(10) -> none(0)' },
      { from: 'vault', to: 'boss', label: 'static vault(7) -> animated boss(6)' },
      { from: 'boss', to: 'trap', label: 'animated boss(6) -> static trap(8)' },
      { from: 'trap', to: 'exit', label: 'static trap(8) -> animated exit(5)' },
      { from: 'exit', to: 'secret', label: 'animated exit(5) -> static secret(11)' },
    ];

    for (const tc of transitions) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
        activeDom = null;
      }

      const tileFog: FogState = tc.fog ?? 'visible';
      const v0 = buildMarkerTestDungeon(
        w,
        h,
        (x, y) => (x === targetX && y === targetY ? { marker: tc.from, fog: tileFog } : undefined),
        2,
      );
      const v1 = buildMarkerTestDungeon(
        w,
        h,
        (x, y) => (x === targetX && y === targetY ? { marker: tc.to, fog: tileFog } : undefined),
        2,
      );

      // 1. Incremental update v0 -> v1
      activeDom = installSpyDom();
      const incMain = createSpyTileCtx();
      drawDungeonViewport(incMain.ctx, v0, VIEWPORT.width, VIEWPORT.height, 0.1, { skipPlayerToken: true });
      const staticCanvas = activeDom.findStaticDungeonCanvas()!;
      expect(staticCanvas, `${tc.label}: static canvas created`).toBeDefined();
      const fullBuildStrokes = staticCanvas.ctxHandle.counts.stroke;

      staticCanvas.ctxHandle.reset();
      drawDungeonViewport(incMain.ctx, v1, VIEWPORT.width, VIEWPORT.height, 0.2, { skipPlayerToken: true });
      expect(incMain.getSaveDepth(), `${tc.label}: main saveDepth`).toBe(0);
      expect(staticCanvas.ctxHandle.getSaveDepth(), `${tc.label}: static saveDepth`).toBe(0);

      // Must take incremental dirty-patch fast path (clearRect === 1, far fewer strokes than full redraw)
      expect(staticCanvas.ctxHandle.counts.clearRect, `${tc.label}: dirty patch must run`).toBe(1);
      expect(staticCanvas.ctxHandle.counts.stroke, `${tc.label}: must not trigger full redraw`).toBeLessThan(
        fullBuildStrokes * 0.25,
      );
      const patchedTileSig = extractTileClipSignature(staticCanvas.ctxHandle.ops, targetPxX, targetPxY, tileSize);
      expect(patchedTileSig.length, `${tc.label}: target tile repainted`).toBeGreaterThan(5);

      // 2. Cold full redraw reference for v1 must match the patched target tile bit-for-bit!
      disposeTileCaches();
      activeDom.restore();
      activeDom = installSpyDom();
      const refMain = createSpyTileCtx();
      drawDungeonViewport(refMain.ctx, v1, VIEWPORT.width, VIEWPORT.height, 0.2, { skipPlayerToken: true });
      const refCanvas = activeDom.findStaticDungeonCanvas()!;
      const refTileSig = extractTileClipSignature(refCanvas.ctxHandle.ops, targetPxX, targetPxY, tileSize);

      expect(patchedTileSig, `${tc.label}: patched tile must match cold redraw bit-for-bit`).toEqual(refTileSig);
    }
  });

  it('cycles all 12 RoomMarkers sequentially on a visible tile without missed patches, suppresses hidden marker flips, and keeps hasLantern isolated from CELL_STATE_NEIGHBOR_MASK', () => {
    const w = 12;
    const h = 8;
    activeDom = installSpyDom();
    const main = createSpyTileCtx();

    // Cold build starting with 'none'
    drawDungeonViewport(
      main.ctx,
      buildMarkerTestDungeon(w, h, (x, y) => (x === 4 && y === 4 ? { marker: 'none' } : undefined), 4),
      VIEWPORT.width,
      VIEWPORT.height,
      0.0,
      { skipPlayerToken: true },
    );
    const staticCanvas = activeDom.findStaticDungeonCanvas()!;
    expect(staticCanvas).toBeDefined();

    // Cycle through every remaining marker and back to 'none' -> EVERY step must trigger dirty patch!
    const cycle: readonly RoomMarker[] = [...ALL_ACTIVE_MARKERS, 'none'];
    for (let i = 0; i < cycle.length; i += 1) {
      const marker = cycle[i]!;
      staticCanvas.ctxHandle.reset();
      drawDungeonViewport(
        main.ctx,
        buildMarkerTestDungeon(w, h, (x, y) => (x === 4 && y === 4 ? { marker } : undefined), 4),
        VIEWPORT.width,
        VIEWPORT.height,
        (i + 1) * 0.1,
        { skipPlayerToken: true },
      );
      expect(main.getSaveDepth()).toBe(0);
      expect(staticCanvas.ctxHandle.getSaveDepth()).toBe(0);
      expect(staticCanvas.ctxHandle.counts.clearRect, `cycle step -> ${marker} must dirty-patch`).toBe(1);
    }

    // Hidden cell flipping trap(8) <-> none(0) must NOT trigger any static patch (zero fog leak)
    const hiddenBase = buildMarkerTestDungeon(
      w,
      h,
      (x, y) => (x === 2 && y === 2 ? { fog: 'hidden', marker: 'trap' } : undefined),
      4,
    );
    drawDungeonViewport(main.ctx, hiddenBase, VIEWPORT.width, VIEWPORT.height, 2.0, { skipPlayerToken: true });
    staticCanvas.ctxHandle.reset();
    const hiddenNext = buildMarkerTestDungeon(
      w,
      h,
      (x, y) => (x === 2 && y === 2 ? { fog: 'hidden', marker: 'none' } : undefined),
      4,
    );
    drawDungeonViewport(main.ctx, hiddenNext, VIEWPORT.width, VIEWPORT.height, 2.1, { skipPlayerToken: true });
    expect(staticCanvas.ctxHandle.counts.clearRect).toBe(0);

    // Toggling hasLantern (bit 7 = 0x80) on a visible cell must dirty ONLY that 1 cell (NOT 5 cells via old 0x87 mask!)
    const lanternOff = buildMarkerTestDungeon(
      w,
      h,
      (x, y) => (x === 5 && y === 4 ? { hasLantern: false, marker: 'vault' } : undefined),
      4,
    );
    drawDungeonViewport(main.ctx, lanternOff, VIEWPORT.width, VIEWPORT.height, 3.0, { skipPlayerToken: true });
    staticCanvas.ctxHandle.reset();
    const lanternOn = buildMarkerTestDungeon(
      w,
      h,
      (x, y) => (x === 5 && y === 4 ? { hasLantern: true, marker: 'vault' } : undefined),
      4,
    );
    drawDungeonViewport(main.ctx, lanternOn, VIEWPORT.width, VIEWPORT.height, 3.1, { skipPlayerToken: true });
    expect(staticCanvas.ctxHandle.counts.clearRect).toBe(1);
    // Clip path for dirty patch contains exactly 1 cell rect + 1 drawDungeonTile rect = 2 clip rects (NOT 10!)
    expect(staticCanvas.ctxHandle.clipRects.length).toBe(2);
  });

  it('hits steady-state StaticDungeonCache with 0 redraws & 0 WITH_ALPHA_CACHE churn, handles scroll-shift + simultaneous trap disarm, and triggers full rebuild on floor swap', () => {
    const w = 14;
    const h = 10;
    activeDom = installSpyDom();
    const main = createSpyTileCtx();

    // Place all 5 new special markers simultaneously on floor 1
    const baseView = buildMarkerTestDungeon(
      w,
      h,
      (x, y) => {
        if (x === 3 && y === 3) return { marker: 'vault' };
        if (x === 4 && y === 3) return { marker: 'trap' };
        if (x === 5 && y === 3) return { marker: 'altar' };
        if (x === 6 && y === 3) return { marker: 'elite' };
        if (x === 7 && y === 3) return { marker: 'secret' };
        return undefined;
      },
      1,
    );
    const noPlayerView: DungeonRenderView = {
      ...baseView,
      playerX: Number.NaN,
      playerY: Number.NaN,
    };

    // Cold build
    drawDungeonViewport(main.ctx, noPlayerView, VIEWPORT.width, VIEWPORT.height, 0.0, { skipPlayerToken: true });
    const staticCanvas = activeDom.findStaticDungeonCanvas()!;
    expect(staticCanvas).toBeDefined();
    const coldStrokes = staticCanvas.ctxHandle.counts.stroke;
    expect(coldStrokes).toBeGreaterThan(20);

    // 1. Steady-state hits across multiple frames & new object refs with identical cell content:
    //    0 static redraws, 0 clearRects, and identical rgba style set (zero WITH_ALPHA_CACHE churn on real cached path)
    let steadyRgbaRef: string[] | null = null;
    for (const t of [0.17, 0.43, 1.29, 2.83] as const) {
      staticCanvas.ctxHandle.reset();
      main.reset();
      const clonedSameContent: DungeonRenderView = {
        ...noPlayerView,
        cells: noPlayerView.cells.map((c) => ({ ...c })),
      };
      drawDungeonViewport(main.ctx, clonedSameContent, VIEWPORT.width, VIEWPORT.height, t, { skipPlayerToken: true });
      expect(main.getSaveDepth()).toBe(0);
      expect(staticCanvas.ctxHandle.counts.clearRect, `steady frame t=${t}: 0 dirty patches`).toBe(0);
      expect(staticCanvas.ctxHandle.counts.stroke, `steady frame t=${t}: 0 static strokes`).toBe(0);
      const rgba = extractUniqueRgbaStrings(main.styles);
      if (steadyRgbaRef === null) steadyRgbaRef = rgba;
      else expect(rgba, `cached viewport steady frame t=${t}: 0 WITH_ALPHA_CACHE churn`).toEqual(steadyRgbaRef);
    }

    // 2. Scroll-shift + simultaneous trap(8) -> none(0) change on a large grid where camera shifts beyond cache pad
    disposeTileCaches();
    activeDom.restore();
    activeDom = installSpyDom();
    const shiftMain = createSpyTileCtx();
    const shiftW = 24;
    const shiftH = 16;
    const shiftBase = buildMarkerTestDungeon(
      shiftW,
      shiftH,
      (x, y) => (x === 10 && y === 8 ? { marker: 'trap' } : undefined),
      3,
    );
    const shiftV0: DungeonRenderView = { ...shiftBase, playerX: 8, playerY: 8 };
    drawDungeonViewport(shiftMain.ctx, shiftV0, VIEWPORT.width, VIEWPORT.height, 0.0, { skipPlayerToken: true });
    const shiftStatic = activeDom.findStaticDungeonCanvas()!;
    const shiftColdStrokes = shiftStatic.ctxHandle.counts.stroke;

    shiftStatic.ctxHandle.reset();
    // Move player by 3 tiles (> 2-tile pad) to force integer-pixel scroll-shift AND disarm trap(8) -> none(0) in same frame
    const shiftV1: DungeonRenderView = {
      ...buildMarkerTestDungeon(
        shiftW,
        shiftH,
        (x, y) => (x === 10 && y === 8 ? { marker: 'none' } : undefined),
        3,
      ),
      playerX: 11,
      playerY: 8,
    };
    drawDungeonViewport(shiftMain.ctx, shiftV1, VIEWPORT.width, VIEWPORT.height, 0.1, { skipPlayerToken: true });
    expect(shiftMain.getSaveDepth()).toBe(0);
    expect(shiftStatic.ctxHandle.getSaveDepth()).toBe(0);
    // Incremental scroll-shift copies staticCanvas via drawImage, then dirty-patches newly exposed strips + disarmed trap tile
    expect(shiftStatic.ctxHandle.counts.drawImage).toBe(1);
    expect(shiftStatic.ctxHandle.counts.clearRect).toBe(1);
    expect(shiftStatic.ctxHandle.counts.stroke).toBeLessThan(shiftColdStrokes * 0.75);

    // 3. Cross-floor transition (3F -> 5F) with new markers present must skip incremental patch and run full rebuild
    shiftStatic.ctxHandle.reset();
    const floor5View: DungeonRenderView = {
      ...shiftV1,
      floor: 5,
    };
    drawDungeonViewport(shiftMain.ctx, floor5View, VIEWPORT.width, VIEWPORT.height, 0.2, { skipPlayerToken: true });
    expect(shiftMain.getSaveDepth()).toBe(0);
    expect(shiftStatic.ctxHandle.getSaveDepth()).toBe(0);
    expect(shiftStatic.ctxHandle.counts.clearRect, 'floor swap must run full redraw, not incremental clearRect').toBe(0);
    expect(shiftStatic.ctxHandle.counts.stroke, 'floor swap must redraw full viewport').toBeGreaterThan(
      shiftColdStrokes * 0.5,
    );
  });

  it('verifies Uint16Array static state packing, zero incremental heap allocations, and strict redline hygiene across edited render modules', () => {
    const tilesSrc = fs.readFileSync(path.resolve('src/render/tiles.ts'), 'utf8');
    expect(tilesSrc).toContain('Uint16Array');
    expect(tilesSrc).toContain('CELL_STATE_PRESENT = 0x100');

    const patchStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const patchEnd = tilesSrc.indexOf('\nfunction resolveStaticViewportCreateElement(', patchStart);
    expect(patchStart).toBeGreaterThan(-1);
    expect(patchEnd).toBeGreaterThan(patchStart);
    const patchBody = tilesSrc.slice(patchStart, patchEnd);
    expect(patchBody).not.toContain('new Uint16Array');
    expect(patchBody).not.toContain('new Uint8Array');
    expect(patchBody).not.toContain('new Map');

    // Redlines across all 3 edited source modules
    const ownedFiles = ['src/render/coords.ts', 'src/render/emblems.ts', 'src/render/tiles.ts'];
    for (const rel of ownedFiles) {
      const src = fs.readFileSync(path.resolve(rel), 'utf8');
      expect(src, `${rel}: no @ts-ignore`).not.toContain('@ts-ignore');
      expect(src, `${rel}: no eslint-disable`).not.toContain('eslint-disable');
      expect(src, `${rel}: no Math.random`).not.toContain('Math.random');
      expect(src, `${rel}: no Date.now`).not.toContain('Date.now');
      expect(src, `${rel}: no explicit any type`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    }
  });
});
