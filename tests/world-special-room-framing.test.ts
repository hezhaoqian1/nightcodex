import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import type { RoomMarker } from '../src/render/coords';
import {
  FLOOR_THEMES,
  drawSpecialRoomSurroundingInlay,
  isFramedSpecialRoomMarker,
  type FloorNumber,
  type FramedSpecialRoomMarker,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, relativeLuminance } from '../src/render/palette';

// =============================================================================
// Constants & Machado 2009 Severity 1.0 Linear-RGB CVD Simulation
// =============================================================================

const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];

const ALL_MARKERS: readonly FramedSpecialRoomMarker[] = [
  'vault',
  'altar',
  'sanctuary',
  'relic',
  'elite',
  'boss',
];

// Compile-time guarantee: FramedSpecialRoomMarker is a strict subset of canonical RoomMarker.
const CANONICAL_ROOM_MARKERS: readonly RoomMarker[] = ALL_MARKERS;

const ALL_OFFSETS: readonly (readonly [number, number])[] = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
];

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

const CVD_MODES: readonly (readonly [string, Matrix3x3])[] = [
  ['Protanopia', MACHADO_PROTAN],
  ['Deuteranopia', MACHADO_DEUTAN],
  ['Tritanopia', MACHADO_TRITAN],
];

interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

interface RgbaColor extends RgbColor {
  readonly a: number;
}

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgbLuminance(rgb: RgbColor): number {
  return (
    0.2126 * channelToLinear(rgb.r) +
    0.7152 * channelToLinear(rgb.g) +
    0.0722 * channelToLinear(rgb.b)
  );
}

function cvdLuminance(rgb: RgbColor, m: Matrix3x3): number {
  const lr = channelToLinear(rgb.r);
  const lg = channelToLinear(rgb.g);
  const lb = channelToLinear(rgb.b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function lumContrastRatio(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function parseColorStyle(style: string): RgbaColor | null {
  const rgbaMatch =
    /^rgba\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*\)$/.exec(
      style.trim(),
    );
  if (rgbaMatch !== null) {
    const r = Number(rgbaMatch[1]);
    const g = Number(rgbaMatch[2]);
    const b = Number(rgbaMatch[3]);
    const a = Number(rgbaMatch[4]);
    if (
      Number.isFinite(r) &&
      Number.isFinite(g) &&
      Number.isFinite(b) &&
      Number.isFinite(a)
    ) {
      return { r, g, b, a };
    }
    return null;
  }
  if (/^#[0-9A-Fa-f]{6}$/.test(style.trim())) {
    const rgb = hexToRgb(style.trim());
    return { r: rgb.r, g: rgb.g, b: rgb.b, a: 1 };
  }
  return null;
}

function compositeRgbaOverRgb(fg: RgbaColor, bg: RgbColor): RgbColor {
  return {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
  };
}

function compositeOver(fg: RgbaColor, bgHex: string): RgbColor {
  return compositeRgbaOverRgb(fg, hexToRgb(bgHex));
}

function getAll19Foregrounds(wallRimColor: string): readonly (readonly [string, string])[] {
  return [
    ['textPrimary', PALETTE.textPrimary],
    ['textSecondary', PALETTE.textSecondary],
    ['textMuted', PALETTE.textMuted],
    ['amberPrimary', PALETTE.amberPrimary],
    ['amberBright', PALETTE.amberBright],
    ['allyTeal', PALETTE.allyTeal],
    ['foeOchre', PALETTE.foeOchre],
    ['dangerCoral', PALETTE.dangerCoral],
    ['jadeBright', PALETTE.jadeBright],
    ['weaknessViolet', PALETTE.weaknessViolet],
    ['clanCorrode', PALETTE.clanCorrode],
    ['clanEcho', PALETTE.clanEcho],
    ['clanEmber', PALETTE.clanEmber],
    ['wallRimColor', wallRimColor],
    ['elMetal', PALETTE.elMetal],
    ['elWood', PALETTE.elWood],
    ['elWater', PALETTE.elWater],
    ['elFire', PALETTE.elFire],
    ['elEarth', PALETTE.elEarth],
  ];
}

// =============================================================================
// Headless Canvas2D Geometry & Style Recorder
// =============================================================================

interface BoundsPoint {
  readonly x: number;
  readonly y: number;
  readonly pad: number;
  readonly op: string;
}

interface RecordedPaint {
  readonly op: 'stroke' | 'fill' | 'fillRect';
  readonly style: string;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly lineDash: readonly number[];
}

interface RecordedPathEvent {
  readonly op: string;
  readonly geom: string;
}

interface RecorderOptions {
  readonly includeArc?: boolean;
  readonly includeFill?: boolean;
  readonly includeClosePath?: boolean;
  readonly includeSetLineDash?: boolean;
  readonly throwingSetLineDash?: boolean;
  readonly hostileAlpha?: boolean;
  readonly throwOnStrokeCall?: number;
  readonly initialLineCap?: CanvasLineCap;
  readonly initialLineJoin?: CanvasLineJoin;
  readonly initialLineWidth?: number;
  readonly initialLineDash?: readonly number[];
  readonly initialStrokeStyle?: string;
  readonly initialFillStyle?: string;
}

interface RasterRect2D {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RasterSeg2D {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly ux: number;
  readonly uy: number;
  readonly len: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface RasterPoly2D {
  readonly pts: readonly (readonly [number, number])[];
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface RasterArc2D {
  readonly cx: number;
  readonly cy: number;
  readonly radius: number;
  readonly startAngle: number;
  readonly endAngle: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface RecordedRasterOp {
  readonly op: 'stroke' | 'fill' | 'fillRect';
  readonly style: string;
  readonly halfWidth: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly rects: readonly RasterRect2D[];
  readonly polys: readonly RasterPoly2D[];
  readonly segs: readonly RasterSeg2D[];
  readonly arcs: readonly RasterArc2D[];
  readonly probes: readonly (readonly [number, number])[];
}

type RecordedPathCmd =
  | { readonly kind: 'line'; readonly ax: number; readonly ay: number; readonly bx: number; readonly by: number }
  | { readonly kind: 'arc'; readonly cx: number; readonly cy: number; readonly r: number; readonly start: number; readonly end: number };

interface RecordedSubpath {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  closed: boolean;
  cmds: RecordedPathCmd[];
}

function buildRasterPoly(pts: readonly (readonly [number, number])[]): RasterPoly2D {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < pts.length; i += 1) {
    const pt = pts[i];
    if (pt === undefined) continue;
    if (pt[0] < minX) minX = pt[0];
    if (pt[0] > maxX) maxX = pt[0];
    if (pt[1] < minY) minY = pt[1];
    if (pt[1] > maxY) maxY = pt[1];
  }
  return { pts, minX, maxX, minY, maxY };
}

function pointInRasterPoly(poly: RasterPoly2D, px: number, py: number): boolean {
  if (px < poly.minX || px > poly.maxX || py < poly.minY || py > poly.maxY) {
    return false;
  }
  let inside = false;
  const pts = poly.pts;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
    const pi = pts[i];
    const pj = pts[j];
    if (pi === undefined || pj === undefined) continue;
    const xi = pi[0];
    const yi = pi[1];
    const xj = pj[0];
    const yj = pj[1];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function rasterOpCoversPoint(op: RecordedRasterOp, px: number, py: number): boolean {
  if (px < op.minX || px > op.maxX || py < op.minY || py > op.maxY) {
    return false;
  }
  for (let i = 0; i < op.rects.length; i += 1) {
    const rc = op.rects[i];
    if (rc !== undefined && px >= rc.x && px <= rc.x + rc.w && py >= rc.y && py <= rc.y + rc.h) {
      return true;
    }
  }
  for (let i = 0; i < op.polys.length; i += 1) {
    const poly = op.polys[i];
    if (poly !== undefined && pointInRasterPoly(poly, px, py)) {
      return true;
    }
  }
  const r = op.halfWidth;
  for (let i = 0; i < op.segs.length; i += 1) {
    const s = op.segs[i];
    if (s === undefined) continue;
    if (px < s.minX || px > s.maxX || py < s.minY || py > s.maxY) continue;
    const dx = px - s.ax;
    const dy = py - s.ay;
    const along = dx * s.ux + dy * s.uy;
    if (along >= -1e-9 && along <= s.len + 1e-9) {
      const perp = Math.abs(dx * -s.uy + dy * s.ux);
      if (perp <= r + 1e-9) {
        return true;
      }
    }
  }
  for (let i = 0; i < op.arcs.length; i += 1) {
    const a = op.arcs[i];
    if (a === undefined) continue;
    if (px < a.minX || px > a.maxX || py < a.minY || py > a.maxY) continue;
    const dx = px - a.cx;
    const dy = py - a.cy;
    const dist = Math.hypot(dx, dy);
    if (Math.abs(dist - a.radius) <= r + 1e-9) {
      let ang = Math.atan2(dy, dx);
      while (ang < a.startAngle - 1e-9) ang += Math.PI * 2;
      while (ang >= a.startAngle + Math.PI * 2) ang -= Math.PI * 2;
      if (ang <= a.endAngle + 1e-9) {
        return true;
      }
    }
  }
  return false;
}

interface RasterAuditResult {
  readonly lightOverlapHits: number;
  readonly firstOverlapDesc: string | null;
  readonly observedMasks: ReadonlySet<number>;
}

function auditRasterComposite(
  ops: readonly RecordedRasterOp[],
  isLightMask: readonly boolean[],
  size: number,
  gridN: number,
): RasterAuditResult {
  const observedMasks = new Set<number>();
  let lightOverlapHits = 0;
  let firstOverlapDesc: string | null = null;

  const samplePoint = (px: number, py: number): void => {
    let mask = 0;
    let lightHits = 0;
    for (let k = 0; k < ops.length; k += 1) {
      const op = ops[k];
      if (op !== undefined && rasterOpCoversPoint(op, px, py)) {
        mask |= 1 << k;
        if (isLightMask[k] === true) {
          lightHits += 1;
        }
      }
    }
    if (mask !== 0) {
      observedMasks.add(mask);
    }
    if (lightHits >= 2) {
      lightOverlapHits += 1;
      if (firstOverlapDesc === null) {
        firstOverlapDesc = `pt=(${px.toFixed(3)},${py.toFixed(3)}) mask=0b${mask.toString(2)}`;
      }
    }
  };

  for (let gy = 0; gy < gridN; gy += 1) {
    const py = ((gy + 0.5) / gridN) * size;
    for (let gx = 0; gx < gridN; gx += 1) {
      const px = ((gx + 0.5) / gridN) * size;
      samplePoint(px, py);
    }
  }
  for (let k = 0; k < ops.length; k += 1) {
    const op = ops[k];
    if (op === undefined) continue;
    for (let pIdx = 0; pIdx < op.probes.length; pIdx += 1) {
      const probe = op.probes[pIdx];
      if (probe !== undefined) {
        samplePoint(probe[0], probe[1]);
      }
    }
  }

  return { lightOverlapHits, firstOverlapDesc, observedMasks };
}

interface RecorderHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly pathEvents: RecordedPathEvent[];
  readonly paints: RecordedPaint[];
  readonly rasterOps: RecordedRasterOp[];
  readonly boundsPoints: BoundsPoint[];
  readonly nonFiniteCalls: string[];
  readonly counts: {
    total: number;
    save: number;
    restore: number;
    stroke: number;
    fill: number;
    fillRect: number;
    arc: number;
    alphaReads: number;
    alphaWrites: number;
  };
  getSaveDepth(): number;
  getLineDash(): readonly number[];
}

const ALPHA_PROP_NAME = 'global' + 'Alpha';

function createInlayRecorder(opts: RecorderOptions = {}): RecorderHandle {
  const includeArc = opts.includeArc ?? true;
  const includeFill = opts.includeFill ?? true;
  const includeClosePath = opts.includeClosePath ?? true;
  const includeSetLineDash = opts.includeSetLineDash ?? true;
  const throwingSetLineDash = opts.throwingSetLineDash ?? false;
  const hostileAlpha = opts.hostileAlpha ?? false;
  const throwOnStrokeCall = opts.throwOnStrokeCall ?? -1;

  const pathEvents: RecordedPathEvent[] = [];
  const paints: RecordedPaint[] = [];
  const rasterOps: RecordedRasterOp[] = [];
  const boundsPoints: BoundsPoint[] = [];
  const nonFiniteCalls: string[] = [];
  const counts = {
    total: 0,
    save: 0,
    restore: 0,
    stroke: 0,
    fill: 0,
    fillRect: 0,
    arc: 0,
    alphaReads: 0,
    alphaWrites: 0,
  };

  let saveDepth = 0;
  let fillStyle: string = opts.initialFillStyle ?? '#000000';
  let strokeStyle: string = opts.initialStrokeStyle ?? '#000000';
  let lineWidth: number = opts.initialLineWidth ?? 1;
  let lineCap: CanvasLineCap = opts.initialLineCap ?? 'butt';
  let lineJoin: CanvasLineJoin = opts.initialLineJoin ?? 'miter';
  let lineDash: number[] = opts.initialLineDash ? [...opts.initialLineDash] : [];

  interface PendingPoint {
    readonly x: number;
    readonly y: number;
    readonly op: string;
  }
  let currentPathPoints: PendingPoint[] = [];
  let currentSubpaths: RecordedSubpath[] = [];
  let activeSubpath: RecordedSubpath | null = null;

  interface StackFrame {
    readonly fillStyle: string;
    readonly strokeStyle: string;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly lineDash: number[];
  }
  const stack: StackFrame[] = [];

  const checkFinite = (label: string, values: readonly number[]): void => {
    for (let i = 0; i < values.length; i += 1) {
      const v = values[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}(${values.map(String).join(',')})`);
        return;
      }
    }
  };

  const raw: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      counts.total += 1;
      checkFinite('lineWidth', [v]);
      lineWidth = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    save(): void {
      counts.total += 1;
      counts.save += 1;
      saveDepth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        lineDash: [...lineDash],
      });
    },
    restore(): void {
      counts.total += 1;
      counts.restore += 1;
      saveDepth -= 1;
      const frame = stack.pop();
      if (frame !== undefined) {
        fillStyle = frame.fillStyle;
        strokeStyle = frame.strokeStyle;
        lineWidth = frame.lineWidth;
        lineCap = frame.lineCap;
        lineJoin = frame.lineJoin;
        lineDash = [...frame.lineDash];
      }
    },
    beginPath(): void {
      counts.total += 1;
      currentPathPoints = [];
      currentSubpaths = [];
      activeSubpath = null;
      pathEvents.push({ op: 'beginPath', geom: 'beginPath' });
    },
    moveTo(px: number, py: number): void {
      counts.total += 1;
      checkFinite('moveTo', [px, py]);
      currentPathPoints.push({ x: px, y: py, op: 'moveTo' });
      activeSubpath = { startX: px, startY: py, curX: px, curY: py, closed: false, cmds: [] };
      currentSubpaths.push(activeSubpath);
      pathEvents.push({ op: 'moveTo', geom: `M(${px.toFixed(2)},${py.toFixed(2)})` });
    },
    lineTo(px: number, py: number): void {
      counts.total += 1;
      checkFinite('lineTo', [px, py]);
      currentPathPoints.push({ x: px, y: py, op: 'lineTo' });
      if (activeSubpath === null) {
        activeSubpath = { startX: px, startY: py, curX: px, curY: py, closed: false, cmds: [] };
        currentSubpaths.push(activeSubpath);
      } else {
        activeSubpath.cmds.push({
          kind: 'line',
          ax: activeSubpath.curX,
          ay: activeSubpath.curY,
          bx: px,
          by: py,
        });
        activeSubpath.curX = px;
        activeSubpath.curY = py;
      }
      pathEvents.push({ op: 'lineTo', geom: `L(${px.toFixed(2)},${py.toFixed(2)})` });
    },
    stroke(): void {
      counts.total += 1;
      counts.stroke += 1;
      if (counts.stroke === throwOnStrokeCall) {
        throw new Error(`simulated stroke failure on call #${counts.stroke}`);
      }
      const halfW = lineWidth * 0.5;
      for (let i = 0; i < currentPathPoints.length; i += 1) {
        const pt = currentPathPoints[i];
        if (pt !== undefined) {
          boundsPoints.push({ x: pt.x, y: pt.y, pad: halfW, op: `stroke:${pt.op}` });
        }
      }

      const segs: RasterSeg2D[] = [];
      const polys: RasterPoly2D[] = [];
      const arcs: RasterArc2D[] = [];
      const probes: [number, number][] = [];
      let minX = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      const expand = (x0: number, x1: number, y0: number, y1: number): void => {
        if (x0 < minX) minX = x0;
        if (x1 > maxX) maxX = x1;
        if (y0 < minY) minY = y0;
        if (y1 > maxY) maxY = y1;
      };

      for (let spIdx = 0; spIdx < currentSubpaths.length; spIdx += 1) {
        const sp = currentSubpaths[spIdx];
        if (sp === undefined) continue;
        const spSegs: (RasterSeg2D | null)[] = [];
        for (let cIdx = 0; cIdx < sp.cmds.length; cIdx += 1) {
          const cmd = sp.cmds[cIdx];
          if (cmd === undefined) continue;
          if (cmd.kind === 'line') {
            const len = Math.hypot(cmd.bx - cmd.ax, cmd.by - cmd.ay);
            if (len < 1e-9) {
              spSegs.push(null);
              continue;
            }
            const ux = (cmd.bx - cmd.ax) / len;
            const uy = (cmd.by - cmd.ay) / len;
            const seg: RasterSeg2D = {
              ax: cmd.ax,
              ay: cmd.ay,
              bx: cmd.bx,
              by: cmd.by,
              ux,
              uy,
              len,
              minX: Math.min(cmd.ax, cmd.bx) - halfW,
              maxX: Math.max(cmd.ax, cmd.bx) + halfW,
              minY: Math.min(cmd.ay, cmd.by) - halfW,
              maxY: Math.max(cmd.ay, cmd.by) + halfW,
            };
            segs.push(seg);
            spSegs.push(seg);
            expand(seg.minX, seg.maxX, seg.minY, seg.maxY);
            const nx = -uy * (halfW * 0.99);
            const ny = ux * (halfW * 0.99);
            const eps = Math.min(1e-3, len * 0.05);
            probes.push(
              [cmd.ax + ux * eps + nx, cmd.ay + uy * eps + ny],
              [cmd.ax + ux * eps - nx, cmd.ay + uy * eps - ny],
              [cmd.bx - ux * eps + nx, cmd.by - uy * eps + ny],
              [cmd.bx - ux * eps - nx, cmd.by - uy * eps - ny],
            );
          } else {
            spSegs.push(null);
            let arcMinX = Number.POSITIVE_INFINITY;
            let arcMaxX = Number.NEGATIVE_INFINITY;
            let arcMinY = Number.POSITIVE_INFINITY;
            let arcMaxY = Number.NEGATIVE_INFINITY;
            const arcSamples = 16;
            for (let s = 0; s <= arcSamples; s += 1) {
              const ang = cmd.start + ((cmd.end - cmd.start) * s) / arcSamples;
              const px = cmd.cx + Math.cos(ang) * cmd.r;
              const py = cmd.cy + Math.sin(ang) * cmd.r;
              if (px - halfW < arcMinX) arcMinX = px - halfW;
              if (px + halfW > arcMaxX) arcMaxX = px + halfW;
              if (py - halfW < arcMinY) arcMinY = py - halfW;
              if (py + halfW > arcMaxY) arcMaxY = py + halfW;
            }
            const arc: RasterArc2D = {
              cx: cmd.cx,
              cy: cmd.cy,
              radius: cmd.r,
              startAngle: cmd.start,
              endAngle: cmd.end,
              minX: arcMinX,
              maxX: arcMaxX,
              minY: arcMinY,
              maxY: arcMaxY,
            };
            arcs.push(arc);
            expand(arc.minX, arc.maxX, arc.minY, arc.maxY);
          }
        }
        const segCount = spSegs.length;
        const joinLimit = sp.closed ? segCount : segCount - 1;
        for (let i = 0; i < joinLimit; i += 1) {
          const s1 = spSegs[i];
          const s2 = spSegs[(i + 1) % segCount];
          if (s1 === null || s1 === undefined || s2 === null || s2 === undefined) continue;
          const cross = s1.ux * s2.uy - s1.uy * s2.ux;
          if (Math.abs(cross) < 1e-6) continue;
          const sign = cross > 0 ? 1 : -1;
          const n1x = sign * s1.uy;
          const n1y = -sign * s1.ux;
          const n2x = sign * s2.uy;
          const n2y = -sign * s2.ux;
          const vx = s1.bx;
          const vy = s1.by;
          const p1: readonly [number, number] = [vx + halfW * n1x, vy + halfW * n1y];
          const p2: readonly [number, number] = [vx + halfW * n2x, vy + halfW * n2y];
          const denom = 1 + (n1x * n2x + n1y * n2y);
          let joinPoly: RasterPoly2D;
          if (denom > 1e-6 && Math.sqrt(2 / denom) <= 10) {
            const mx = vx + (halfW / denom) * (n1x + n2x);
            const my = vy + (halfW / denom) * (n1y + n2y);
            joinPoly = buildRasterPoly([[vx, vy], p1, [mx, my], p2]);
            probes.push([mx + (vx - mx) * 1e-3, my + (vy - my) * 1e-3]);
          } else {
            joinPoly = buildRasterPoly([[vx, vy], p1, p2]);
          }
          polys.push(joinPoly);
          expand(joinPoly.minX, joinPoly.maxX, joinPoly.minY, joinPoly.maxY);
        }
      }

      rasterOps.push({
        op: 'stroke',
        style: strokeStyle,
        halfWidth: halfW,
        minX,
        maxX,
        minY,
        maxY,
        rects: [],
        polys,
        segs,
        arcs,
        probes,
      });

      paints.push({
        op: 'stroke',
        style: strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        lineDash: [...lineDash],
      });
      pathEvents.push({ op: 'stroke', geom: `stroke(w=${lineWidth.toFixed(2)})` });
    },
    fillRect(rx: number, ry: number, rw: number, rh: number): void {
      counts.total += 1;
      counts.fillRect += 1;
      checkFinite('fillRect', [rx, ry, rw, rh]);
      boundsPoints.push({ x: rx, y: ry, pad: 0, op: 'fillRect:tl' });
      boundsPoints.push({ x: rx + rw, y: ry + rh, pad: 0, op: 'fillRect:br' });
      const eps = Math.min(1e-3, Math.abs(rw) * 0.05, Math.abs(rh) * 0.05);
      rasterOps.push({
        op: 'fillRect',
        style: fillStyle,
        halfWidth: 0,
        minX: rx,
        maxX: rx + rw,
        minY: ry,
        maxY: ry + rh,
        rects: [{ x: rx, y: ry, w: rw, h: rh }],
        polys: [],
        segs: [],
        arcs: [],
        probes: [
          [rx + eps, ry + eps],
          [rx + rw - eps, ry + eps],
          [rx + eps, ry + rh - eps],
          [rx + rw - eps, ry + rh - eps],
          [rx + rw * 0.5, ry + rh * 0.5],
        ],
      });
      paints.push({
        op: 'fillRect',
        style: fillStyle,
        lineWidth,
        lineCap,
        lineJoin,
        lineDash: [...lineDash],
      });
      pathEvents.push({
        op: 'fillRect',
        geom: `FR(${rx.toFixed(2)},${ry.toFixed(2)},${rw.toFixed(2)},${rh.toFixed(2)})`,
      });
    },
  };

  if (includeClosePath) {
    raw.closePath = (): void => {
      counts.total += 1;
      if (activeSubpath !== null) {
        if (Math.hypot(activeSubpath.curX - activeSubpath.startX, activeSubpath.curY - activeSubpath.startY) > 1e-6) {
          activeSubpath.cmds.push({
            kind: 'line',
            ax: activeSubpath.curX,
            ay: activeSubpath.curY,
            bx: activeSubpath.startX,
            by: activeSubpath.startY,
          });
        }
        activeSubpath.closed = true;
        activeSubpath.curX = activeSubpath.startX;
        activeSubpath.curY = activeSubpath.startY;
      }
      pathEvents.push({ op: 'closePath', geom: 'Z' });
    };
  }

  if (includeFill) {
    raw.fill = (): void => {
      counts.total += 1;
      counts.fill += 1;
      for (let i = 0; i < currentPathPoints.length; i += 1) {
        const pt = currentPathPoints[i];
        if (pt !== undefined) {
          boundsPoints.push({ x: pt.x, y: pt.y, pad: 0, op: `fill:${pt.op}` });
        }
      }
      const polys: RasterPoly2D[] = [];
      const probes: [number, number][] = [];
      let minX = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      for (let spIdx = 0; spIdx < currentSubpaths.length; spIdx += 1) {
        const sp = currentSubpaths[spIdx];
        if (sp === undefined) continue;
        const pts: [number, number][] = [];
        for (let cIdx = 0; cIdx < sp.cmds.length; cIdx += 1) {
          const cmd = sp.cmds[cIdx];
          if (cmd !== undefined && cmd.kind === 'line') {
            pts.push([cmd.ax, cmd.ay]);
          }
        }
        if (pts.length >= 3) {
          const poly = buildRasterPoly(pts);
          polys.push(poly);
          if (poly.minX < minX) minX = poly.minX;
          if (poly.maxX > maxX) maxX = poly.maxX;
          if (poly.minY < minY) minY = poly.minY;
          if (poly.maxY > maxY) maxY = poly.maxY;
          let cx = 0;
          let cy = 0;
          for (let i = 0; i < pts.length; i += 1) {
            const pt = pts[i];
            if (pt !== undefined) {
              cx += pt[0];
              cy += pt[1];
            }
          }
          cx /= pts.length;
          cy /= pts.length;
          probes.push([cx, cy]);
          for (let i = 0; i < pts.length; i += 1) {
            const pt = pts[i];
            if (pt !== undefined) {
              probes.push([pt[0] + (cx - pt[0]) * 1e-3, pt[1] + (cy - pt[1]) * 1e-3]);
            }
          }
        }
      }
      rasterOps.push({
        op: 'fill',
        style: fillStyle,
        halfWidth: 0,
        minX,
        maxX,
        minY,
        maxY,
        rects: [],
        polys,
        segs: [],
        arcs: [],
        probes,
      });
      paints.push({
        op: 'fill',
        style: fillStyle,
        lineWidth,
        lineCap,
        lineJoin,
        lineDash: [...lineDash],
      });
      pathEvents.push({ op: 'fill', geom: 'fill' });
    };
  }

  if (includeArc) {
    raw.arc = (cx: number, cy: number, r: number, startAngle: number, endAngle: number): void => {
      counts.total += 1;
      counts.arc += 1;
      checkFinite('arc', [cx, cy, r, startAngle, endAngle]);
      const sx = cx + Math.cos(startAngle) * r;
      const sy = cy + Math.sin(startAngle) * r;
      const ex = cx + Math.cos(endAngle) * r;
      const ey = cy + Math.sin(endAngle) * r;
      if (activeSubpath === null) {
        activeSubpath = { startX: sx, startY: sy, curX: sx, curY: sy, closed: false, cmds: [] };
        currentSubpaths.push(activeSubpath);
      } else if (Math.hypot(activeSubpath.curX - sx, activeSubpath.curY - sy) > 1e-6) {
        activeSubpath.cmds.push({
          kind: 'line',
          ax: activeSubpath.curX,
          ay: activeSubpath.curY,
          bx: sx,
          by: sy,
        });
      }
      activeSubpath.cmds.push({ kind: 'arc', cx, cy, r, start: startAngle, end: endAngle });
      activeSubpath.curX = ex;
      activeSubpath.curY = ey;
      const samples = 8;
      for (let i = 0; i <= samples; i += 1) {
        const ang = startAngle + ((endAngle - startAngle) * i) / samples;
        currentPathPoints.push({
          x: cx + Math.cos(ang) * r,
          y: cy + Math.sin(ang) * r,
          op: 'arc',
        });
      }
      pathEvents.push({
        op: 'arc',
        geom: `A(${cx.toFixed(2)},${cy.toFixed(2)},${r.toFixed(2)},${startAngle.toFixed(2)},${endAngle.toFixed(2)})`,
      });
    };
  }

  if (throwingSetLineDash) {
    raw.setLineDash = (): void => {
      throw new Error('hostile setLineDash failure');
    };
  } else if (includeSetLineDash) {
    raw.setLineDash = (segs: readonly number[]): void => {
      counts.total += 1;
      checkFinite('setLineDash', segs);
      lineDash = [...segs];
    };
  }

  if (hostileAlpha) {
    Object.defineProperty(raw, ALPHA_PROP_NAME, {
      configurable: true,
      enumerable: true,
      get(): number {
        counts.alphaReads += 1;
        throw new Error('hostile alpha getter');
      },
      set(): void {
        counts.alphaWrites += 1;
        throw new Error('hostile alpha setter');
      },
    });
  } else {
    let activeAlpha = 1;
    Object.defineProperty(raw, ALPHA_PROP_NAME, {
      configurable: true,
      enumerable: true,
      get(): number {
        counts.alphaReads += 1;
        return activeAlpha;
      },
      set(v: number): void {
        counts.alphaWrites += 1;
        activeAlpha = v;
      },
    });
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    pathEvents,
    paints,
    rasterOps,
    boundsPoints,
    nonFiniteCalls,
    counts,
    getSaveDepth: () => saveDepth,
    getLineDash: () => [...lineDash],
  };
}

function serializeFullSignature(rec: RecorderHandle): string {
  const geomPart = rec.pathEvents.map((e) => e.geom).join('|');
  const stylePart = rec.paints
    .map((p) =>
      p.op === 'stroke'
        ? `${p.op}:${p.style}:${p.lineWidth.toFixed(2)}:${p.lineCap}:${p.lineJoin}:${p.lineDash.join(',')}`
        : `${p.op}:${p.style}`,
    )
    .join('|');
  return `${geomPart}##${stylePart}`;
}

function serializeGeometryOnlySignature(rec: RecorderHandle): string {
  return rec.pathEvents.map((e) => e.geom).join('|');
}

// =============================================================================
// 1. Determinism, 15-Pair Distinctness, Bounds & 3x3 Continuity Across 5F x 6 x 8
// =============================================================================

describe('[WORLD-VIS-SPECIAL-ROOM-FRAMING] Special-Room 3x3 Surrounding-Tile Inlays', () => {
  describe('1. Determinism, 15-pair room distinctness, 8-neighbor orientation & strict tile bounds', () => {
    it('renders deterministically across all 5 floors x 6 room markers x 8 offsets and guarantees all 15 room pairs have distinct geometry & style signatures', () => {
      for (const floor of ALL_FLOORS) {
        const theme = FLOOR_THEMES[floor];
        for (const [dx, dy] of ALL_OFFSETS) {
          const fullSigs = new Map<FramedSpecialRoomMarker, string>();
          const geomSigs = new Map<FramedSpecialRoomMarker, string>();

          for (const marker of ALL_MARKERS) {
            const recA = createInlayRecorder();
            const recB = createInlayRecorder();
            drawSpecialRoomSurroundingInlay(recA.ctx, theme, marker, dx, dy, 48, 96, 48);
            drawSpecialRoomSurroundingInlay(recB.ctx, theme, marker, dx, dy, 48, 96, 48);

            expect(recA.getSaveDepth(), `F${floor} ${marker} (${dx},${dy}) saveDepth`).toBe(0);
            expect(recA.nonFiniteCalls, `F${floor} ${marker} (${dx},${dy}) finite ops`).toEqual([]);
            expect(
              recA.counts.stroke,
              `F${floor} ${marker} (${dx},${dy}) must emit >= 3 stroke passes`,
            ).toBeGreaterThanOrEqual(3);

            const sigA = serializeFullSignature(recA);
            const sigB = serializeFullSignature(recB);
            expect(sigA, `F${floor} ${marker} (${dx},${dy}) deterministic`).toBe(sigB);

            fullSigs.set(marker, sigA);
            geomSigs.set(marker, serializeGeometryOnlySignature(recA));
          }

          // All 15 pairs (6 choose 2) MUST be distinct in both full (style+geom) AND pure geometry!
          let pairCount = 0;
          for (let i = 0; i < ALL_MARKERS.length; i += 1) {
            for (let j = i + 1; j < ALL_MARKERS.length; j += 1) {
              const mA = ALL_MARKERS[i];
              const mB = ALL_MARKERS[j];
              if (mA === undefined || mB === undefined) continue;
              pairCount += 1;
              expect(
                fullSigs.get(mA),
                `F${floor} (${dx},${dy}) full signature ${mA} vs ${mB}`,
              ).not.toBe(fullSigs.get(mB));
              expect(
                geomSigs.get(mA),
                `F${floor} (${dx},${dy}) grayscale geometry signature ${mA} vs ${mB}`,
              ).not.toBe(geomSigs.get(mB));
            }
          }
          expect(pairCount).toBe(15);
        }
      }
    });

    it('orients all 8 surrounding offsets distinctly around the center tile for every room marker', () => {
      const theme = FLOOR_THEMES[3];
      for (const marker of ALL_MARKERS) {
        const seen = new Set<string>();
        for (const [dx, dy] of ALL_OFFSETS) {
          const rec = createInlayRecorder();
          drawSpecialRoomSurroundingInlay(rec.ctx, theme, marker, dx, dy, 0, 0, 48);
          seen.add(serializeGeometryOnlySignature(rec));
        }
        expect(seen.size, `${marker}: all 8 neighbor offsets must have distinct oriented geometry`).toBe(8);
      }
    });

    it('keeps every painted stroke, arc sample, and fillRect strictly inside tile interior bounds across sizes [16,24,40,48,64] and negative/positive origins', () => {
      const sizes = [16, 24, 40, 48, 64] as const;
      const origins: readonly (readonly [number, number])[] = [
        [-96, -144],
        [0, 0],
        [48, 96],
      ];

      for (const floor of ALL_FLOORS) {
        const theme = FLOOR_THEMES[floor];
        for (const marker of ALL_MARKERS) {
          for (const size of sizes) {
            for (const [ox, oy] of origins) {
              for (const [dx, dy] of ALL_OFFSETS) {
                const rec = createInlayRecorder();
                drawSpecialRoomSurroundingInlay(rec.ctx, theme, marker, dx, dy, ox, oy, size);

                expect(rec.nonFiniteCalls).toEqual([]);
                expect(rec.boundsPoints.length).toBeGreaterThan(0);

                // Every painted pixel (including half stroke width) must remain strictly inside [ox, ox+size] x [oy, oy+size]
                const eps = 1e-6;
                for (let k = 0; k < rec.boundsPoints.length; k += 1) {
                  const pt = rec.boundsPoints[k];
                  if (pt === undefined) continue;
                  expect(
                    pt.x - pt.pad,
                    `F${floor} ${marker} (${dx},${dy}) s=${size} o=(${ox},${oy}) ${pt.op} minX`,
                  ).toBeGreaterThan(ox + eps);
                  expect(
                    pt.x + pt.pad,
                    `F${floor} ${marker} (${dx},${dy}) s=${size} o=(${ox},${oy}) ${pt.op} maxX`,
                  ).toBeLessThan(ox + size - eps);
                  expect(
                    pt.y - pt.pad,
                    `F${floor} ${marker} (${dx},${dy}) s=${size} o=(${ox},${oy}) ${pt.op} minY`,
                  ).toBeGreaterThan(oy + eps);
                  expect(
                    pt.y + pt.pad,
                    `F${floor} ${marker} (${dx},${dy}) s=${size} o=(${ox},${oy}) ${pt.op} maxY`,
                  ).toBeLessThan(oy + size - eps);
                }
              }
            }
          }
        }
      }
    });

    it('aligns corner and cardinal rails continuously across shared 3x3 room seams and invokes ctx.arc for sanctuary corners', () => {
      const theme = FLOOR_THEMES[1];
      const size = 48;

      // Sanctuary corners must invoke ctx.arc when available, while cardinals draw twin parallel rails.
      const sanctNW = createInlayRecorder();
      drawSpecialRoomSurroundingInlay(sanctNW.ctx, theme, 'sanctuary', -1, -1, 0, 0, size);
      expect(sanctNW.counts.arc, 'sanctuary NW corner must invoke ctx.arc').toBeGreaterThanOrEqual(4);

      const sanctN = createInlayRecorder();
      drawSpecialRoomSurroundingInlay(sanctN.ctx, theme, 'sanctuary', 0, -1, size, 0, size);
      expect(sanctN.counts.arc, 'sanctuary N cardinal draws straight rails, not arcs').toBe(0);

      // Verify exact seam Y alignment between NW (-1,-1) at (0,0) and N (0,-1) at (48,0)
      // for vault (0.42), relic (0.50), elite (0.44), boss (0.48):
      const seamPairs: readonly (readonly [FramedSpecialRoomMarker, number])[] = [
        ['vault', 0.42],
        ['relic', 0.5],
        ['elite', 0.44],
        ['boss', 0.48],
      ];
      for (const [marker, railD] of seamPairs) {
        const expectedY = (1 - railD) * size;
        const recNW = createInlayRecorder();
        const recN = createInlayRecorder();
        drawSpecialRoomSurroundingInlay(recNW.ctx, theme, marker, -1, -1, 0, 0, size);
        drawSpecialRoomSurroundingInlay(recN.ctx, theme, marker, 0, -1, size, 0, size);

        const nwHasRailY = recNW.boundsPoints.some(
          (p) => Math.abs(p.y - expectedY) < 0.01 && p.x > size * 0.85,
        );
        const nHasRailY = recN.boundsPoints.some(
          (p) => Math.abs(p.y - expectedY) < 0.01 && p.x < size + size * 0.15,
        );
        expect(nwHasRailY, `${marker} NW corner must reach seam at y=${expectedY}`).toBe(true);
        expect(nHasRailY, `${marker} N cardinal must reach seam at y=${expectedY}`).toBe(true);
      }
    });
  });

  // ===========================================================================
  // 2. LOD Gate, Prototype-Safe Predicate, Overflow & Hostile/Minimal Contexts
  // ===========================================================================

  describe('2. LOD gate, input guards, finite-overflow safety & minimal/missing-arc contexts', () => {
    it('validates isFramedSpecialRoomMarker with strict prototype-safe canonical RoomMarker matching', () => {
      expect(CANONICAL_ROOM_MARKERS.length).toBe(6);
      for (const marker of ALL_MARKERS) {
        expect(isFramedSpecialRoomMarker(marker), `valid marker ${marker}`).toBe(true);
      }
      const rejected: readonly unknown[] = [
        'none',
        'entrance',
        'encounter',
        'shrine',
        'exit',
        'trap',
        'secret',
        '',
        'VAULT',
        'boss ',
        '__proto__',
        'constructor',
        'toString',
        'valueOf',
        'hasOwnProperty',
        null,
        undefined,
        0,
        1,
        true,
        {},
        [],
        Symbol('boss'),
      ];
      for (const candidate of rejected) {
        expect(isFramedSpecialRoomMarker(candidate), `rejected ${String(candidate)}`).toBe(false);
      }
    });

    it('emits 0 ops below LOD threshold size < 16 and renders cleanly at exact boundary size === 16', () => {
      const belowSizes = [-48, -1, 0, 1, 6, 8, 12, 15, 15.99] as const;
      for (const s of belowSizes) {
        for (const marker of ALL_MARKERS) {
          const rec = createInlayRecorder();
          drawSpecialRoomSurroundingInlay(rec.ctx, FLOOR_THEMES[1], marker, 1, 0, 0, 0, s);
          expect(rec.counts.total, `size=${s} ${marker} must emit 0 ops`).toBe(0);
          expect(rec.getSaveDepth()).toBe(0);
        }
      }

      // Exact boundary size === 16 must actively draw
      for (const marker of ALL_MARKERS) {
        const rec = createInlayRecorder();
        drawSpecialRoomSurroundingInlay(rec.ctx, FLOOR_THEMES[1], marker, 1, 1, 0, 0, 16);
        expect(rec.counts.stroke, `size=16 ${marker} must draw`).toBeGreaterThanOrEqual(3);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.nonFiniteCalls).toEqual([]);
      }
    });

    it('emits 0 ops on invalid relDx/relDy, invalid/prototype-polluted markers, invalid themes, and extreme overflow coords', () => {
      const badOffsets: readonly (readonly [number, number])[] = [
        [0, 0],
        [-0, 0],
        [2, 0],
        [-2, 0],
        [0, 2],
        [0, -2],
        [2, -2],
        [0.5, 1],
        [1, -0.5],
        [Number.NaN, 1],
        [1, Number.NaN],
        [Number.POSITIVE_INFINITY, 0],
        [0, Number.NEGATIVE_INFINITY],
      ];
      for (const [dx, dy] of badOffsets) {
        const rec = createInlayRecorder();
        drawSpecialRoomSurroundingInlay(rec.ctx, FLOOR_THEMES[2], 'vault', dx, dy, 0, 0, 48);
        expect(rec.counts.total, `bad offset (${dx},${dy})`).toBe(0);
        expect(rec.getSaveDepth()).toBe(0);
      }

      const badMarkers: readonly unknown[] = ['none', '__proto__', 'constructor', 'toString', '', null, undefined];
      for (const badMarker of badMarkers) {
        const rec = createInlayRecorder();
        drawSpecialRoomSurroundingInlay(
          rec.ctx,
          FLOOR_THEMES[2],
          badMarker as FramedSpecialRoomMarker,
          1,
          0,
          0,
          0,
          48,
        );
        expect(rec.counts.total, `bad marker ${String(badMarker)}`).toBe(0);
        expect(rec.getSaveDepth()).toBe(0);
      }

      const badThemes: readonly unknown[] = [
        null,
        undefined,
        {},
        { motif: 'flagstone', palette: null },
        { ...FLOOR_THEMES[1], floor: Number.NaN },
        { ...FLOOR_THEMES[1], floor: 99 },
        { ...FLOOR_THEMES[1], floor: 0 },
        { ...FLOOR_THEMES[1], floor: -1 },
        { ...FLOOR_THEMES[1], floor: 2.5 },
        { ...FLOOR_THEMES[1], floor: Number.POSITIVE_INFINITY },
        { ...FLOOR_THEMES[1], floor: '1' },
      ];
      for (const badTheme of badThemes) {
        const rec = createInlayRecorder();
        drawSpecialRoomSurroundingInlay(
          rec.ctx,
          badTheme as unknown as (typeof FLOOR_THEMES)[1],
          'boss',
          0,
          1,
          0,
          0,
          48,
        );
        expect(rec.counts.total, `badTheme=${String(badTheme)} must emit 0 ops`).toBe(0);
        expect(rec.getSaveDepth()).toBe(0);
      }

      // Valid synthetic clone with strict floor in {1,2,3,4,5} renders identically to canonical FLOOR_THEMES[3]
      const syntheticValid = { ...FLOOR_THEMES[3] };
      const recCanon = createInlayRecorder();
      const recClone = createInlayRecorder();
      drawSpecialRoomSurroundingInlay(recCanon.ctx, FLOOR_THEMES[3], 'relic', 0, -1, 0, 0, 48);
      drawSpecialRoomSurroundingInlay(recClone.ctx, syntheticValid, 'relic', 0, -1, 0, 0, 48);
      expect(serializeFullSignature(recClone)).toBe(serializeFullSignature(recCanon));

      const overflowCases: readonly { readonly label: string; readonly x: number; readonly y: number; readonly size: number }[] = [
        { label: 'x=1e308', x: 1e308, y: 0, size: 48 },
        { label: 'y=-1e308', x: 0, y: -1e308, size: 48 },
        { label: 'size=1e308', x: 0, y: 0, size: 1e308 },
        { label: 'x=1e155', x: 1e155, y: 0, size: 48 },
        { label: 'y=1e155', x: 0, y: 1e155, size: 48 },
        { label: 'size=1e155', x: 0, y: 0, size: 1e155 },
        { label: 'x=MAX_VALUE', x: Number.MAX_VALUE, y: 0, size: 48 },
        { label: 'size=MAX_VALUE', x: 0, y: 0, size: Number.MAX_VALUE },
        { label: 'x=1e20 ULP collapse', x: 1e20, y: 0, size: 48 },
        { label: 'x=1e17 size=16 sub-tile ULP collapse', x: 1e17, y: 0, size: 16 },
        { label: 'x=-1e17 size=16 sub-tile ULP collapse', x: -1e17, y: 0, size: 16 },
        { label: 'y=1e17 size=16 sub-tile ULP collapse', x: 0, y: 1e17, size: 16 },
        { label: 'x=1e16 size=16 sub-tile ULP collapse', x: 1e16, y: 0, size: 16 },
        { label: 'x=NaN', x: Number.NaN, y: 0, size: 48 },
        { label: 'y=Infinity', x: 0, y: Number.POSITIVE_INFINITY, size: 48 },
        { label: 'size=Infinity', x: 0, y: 0, size: Number.POSITIVE_INFINITY },
      ];
      for (const c of overflowCases) {
        for (const marker of ALL_MARKERS) {
          const rec = createInlayRecorder();
          expect(
            () => drawSpecialRoomSurroundingInlay(rec.ctx, FLOOR_THEMES[4], marker, 1, 1, c.x, c.y, c.size),
            `overflow ${c.label} ${marker}`,
          ).not.toThrow();
          expect(rec.counts.total, `overflow ${c.label} ${marker}: 0 ops`).toBe(0);
          expect(rec.nonFiniteCalls, `overflow ${c.label} ${marker}: 0 non-finite`).toEqual([]);
          expect(rec.getSaveDepth()).toBe(0);
        }
      }
    });

    it('handles null/partial contexts without throwing and degrades cleanly on minimal contexts missing arc, fill, closePath, or setLineDash', () => {
      // Null / missing required methods must be silent 0-op no-ops
      const invalidCtxs: readonly unknown[] = [
        null,
        undefined,
        {},
        { save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} }, // missing fillRect
        { save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, fillRect() {} }, // missing stroke
        { restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fillRect() {} }, // missing save
        { save() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fillRect() {} }, // missing restore
      ];
      for (const badCtx of invalidCtxs) {
        expect(() =>
          drawSpecialRoomSurroundingInlay(
            badCtx as CanvasRenderingContext2D,
            FLOOR_THEMES[1],
            'vault',
            1,
            0,
            0,
            0,
            48,
          ),
        ).not.toThrow();
      }

      // Minimal context lacking arc, fill, closePath, and setLineDash (or throwing setLineDash)
      for (const throwingDash of [false, true] as const) {
        for (const marker of ALL_MARKERS) {
          for (const [dx, dy] of ALL_OFFSETS) {
            const minRec = createInlayRecorder({
              includeArc: false,
              includeFill: false,
              includeClosePath: false,
              includeSetLineDash: false,
              throwingSetLineDash: throwingDash,
            });
            expect(
              () => drawSpecialRoomSurroundingInlay(minRec.ctx, FLOOR_THEMES[5], marker, dx, dy, 48, 48, 48),
              `minimal ctx ${marker} (${dx},${dy}) throwingDash=${String(throwingDash)}`,
            ).not.toThrow();
            expect(minRec.getSaveDepth()).toBe(0);
            expect(minRec.nonFiniteCalls).toEqual([]);
            expect(minRec.counts.stroke).toBeGreaterThanOrEqual(3);

            // Verify polyline fallback for sanctuary corners still stays strictly inside [48, 96] x [48, 96]
            for (const pt of minRec.boundsPoints) {
              expect(pt.x - pt.pad).toBeGreaterThan(48);
              expect(pt.x + pt.pad).toBeLessThan(96);
              expect(pt.y - pt.pad).toBeGreaterThan(48);
              expect(pt.y + pt.pad).toBeLessThan(96);
            }
          }
        }
      }
    });
  });

  // ===========================================================================
  // 3. Full Photometry & WCAG 2.1 AA + Machado 2009 P/D/T Verification
  // ===========================================================================

  describe('3. Full photometry, WCAG 2.1 AA & Machado 2009 P/D/T accessibility across all 5F x 6 rooms x 8 offsets', () => {
    it('guarantees every emitted style composited over floorBase & floorWash clears L <= 0.022 < L(wallCap) and CR >= 4.5:1 across all 19 foreground tokens in Normal + P/D/T', () => {
      let globalMaxL = 0;
      let globalMinCR = Number.POSITIVE_INFINITY;
      let totalStylesChecked = 0;

      for (const floor of ALL_FLOORS) {
        const theme = FLOOR_THEMES[floor];
        const p = theme.palette;
        const wallCapLum = relativeLuminance(p.wallCap);
        const floorBaseLum = relativeLuminance(p.floorBase);
        const floorWashLum = relativeLuminance(p.floorWash);
        const all19Fg = getAll19Foregrounds(p.wallRimColor);
        expect(all19Fg.length).toBe(19);

        for (const marker of ALL_MARKERS) {
          const uniqueStyles = new Set<string>();
          for (const [dx, dy] of ALL_OFFSETS) {
            const rec = createInlayRecorder();
            drawSpecialRoomSurroundingInlay(rec.ctx, theme, marker, dx, dy, 0, 0, 48);
            expect(rec.paints.length).toBeGreaterThanOrEqual(3);
            for (const paint of rec.paints) {
              uniqueStyles.add(paint.style);
            }
          }

          // Every room must pair dark carved stone grooves AND subtle accent hairlines
          expect(uniqueStyles.size, `F${floor} ${marker}: must emit >= 3 distinct relief/accent styles`).toBeGreaterThanOrEqual(3);

          let sawDarkGroove = false;
          let sawLightAccent = false;

          for (const styleStr of uniqueStyles) {
            const parsed = parseColorStyle(styleStr);
            expect(parsed, `F${floor} ${marker}: valid RGBA/hex style "${styleStr}"`).not.toBeNull();
            if (parsed === null) continue;
            expect(parsed.a).toBeGreaterThan(0);
            expect(parsed.a).toBeLessThanOrEqual(1);
            totalStylesChecked += 1;

            const overWash = compositeOver(parsed, p.floorWash);
            const overBase = compositeOver(parsed, p.floorBase);
            if (rgbLuminance(overWash) < floorWashLum) {
              sawDarkGroove = true;
            }
            if (rgbLuminance(overBase) > floorBaseLum) {
              sawLightAccent = true;
            }

            const grounds: readonly (readonly [string, RgbColor])[] = [
              ['floorBase', overBase],
              ['floorWash', overWash],
            ];
            for (const [groundName, compRgb] of grounds) {
              const compLum = rgbLuminance(compRgb);
              if (compLum > globalMaxL) {
                globalMaxL = compLum;
              }
              expect(
                compLum,
                `F${floor} ${marker} ${styleStr} over ${groundName}: L=${compLum.toFixed(5)} <= 0.022`,
              ).toBeLessThanOrEqual(0.022);
              expect(
                compLum,
                `F${floor} ${marker} ${styleStr} over ${groundName}: L < 0.024`,
              ).toBeLessThan(0.024);
              expect(
                compLum,
                `F${floor} ${marker} ${styleStr} over ${groundName}: L < L(wallCap)=${wallCapLum.toFixed(5)}`,
              ).toBeLessThan(wallCapLum);

              for (const [fgName, fgHex] of all19Fg) {
                const fgRgb = hexToRgb(fgHex);
                const normalCr = lumContrastRatio(rgbLuminance(fgRgb), compLum);
                if (normalCr < globalMinCR) {
                  globalMinCR = normalCr;
                }
                expect(
                  normalCr,
                  `F${floor} ${marker} ${styleStr} over ${groundName} vs ${fgName} [Normal]`,
                ).toBeGreaterThanOrEqual(4.5);

                for (const [modeName, matrix] of CVD_MODES) {
                  const modeCr = lumContrastRatio(
                    cvdLuminance(fgRgb, matrix),
                    cvdLuminance(compRgb, matrix),
                  );
                  if (modeCr < globalMinCR) {
                    globalMinCR = modeCr;
                  }
                  expect(
                    modeCr,
                    `F${floor} ${marker} ${styleStr} over ${groundName} vs ${fgName} [${modeName}]`,
                  ).toBeGreaterThanOrEqual(4.5);
                }
              }
            }
          }

          expect(sawDarkGroove, `F${floor} ${marker}: must include dark carved stone groove`).toBe(true);
          expect(sawLightAccent, `F${floor} ${marker}: must include readable accent inlay`).toBe(true);
        }
      }

      expect(totalStylesChecked).toBeGreaterThanOrEqual(90);
      expect(globalMaxL).toBeLessThanOrEqual(0.022);
      expect(globalMinCR).toBeGreaterThanOrEqual(4.5);
    });

    it('proves via high-resolution 2D painter-order raster compositing that ZERO light-on-light double-compositing pixels exist and every composited pixel clears L <= 0.022 < L(wallCap) and CR >= 4.5:1 across all 5F x 6 rooms x cardinal/corner x sizes [16,24,40,48,64] (standard & fallback)', () => {
      const sizes = [16, 24, 40, 48, 64] as const;
      const sampleOffsets: readonly (readonly [string, number, number])[] = [
        ['cardinal-N', 0, -1],
        ['cardinal-E', 1, 0],
        ['corner-NW', -1, -1],
        ['corner-SE', 1, 1],
      ];

      let rasterMaxL = 0;
      let rasterMinCR = Number.POSITIVE_INFINITY;
      let tilesRasterized = 0;

      const f1Base = FLOOR_THEMES[1].palette.floorBase;
      const f1BaseLum = relativeLuminance(f1Base);

      for (const fallback of [false, true] as const) {
        for (const marker of ALL_MARKERS) {
          for (const [offsetLabel, dx, dy] of sampleOffsets) {
            for (const size of sizes) {
              // Geometry is identical across floors; rasterize once on F1 to collect exact coverage masks & overlap checks.
              const geomRec = createInlayRecorder({
                includeArc: !fallback,
                includeFill: !fallback,
                includeClosePath: !fallback,
              });
              drawSpecialRoomSurroundingInlay(geomRec.ctx, FLOOR_THEMES[1], marker, dx, dy, 0, 0, size);
              expect(geomRec.rasterOps.length).toBeGreaterThanOrEqual(3);

              // Verify true miter-inclusive raster AABB lies strictly inside (0, size) x (0, size)
              for (let k = 0; k < geomRec.rasterOps.length; k += 1) {
                const op = geomRec.rasterOps[k];
                if (op === undefined) continue;
                expect(op.minX, `${marker} ${offsetLabel} s=${size} fb=${String(fallback)} op[${k}] minX`).toBeGreaterThan(0);
                expect(op.maxX, `${marker} ${offsetLabel} s=${size} fb=${String(fallback)} op[${k}] maxX`).toBeLessThan(size);
                expect(op.minY, `${marker} ${offsetLabel} s=${size} fb=${String(fallback)} op[${k}] minY`).toBeGreaterThan(0);
                expect(op.maxY, `${marker} ${offsetLabel} s=${size} fb=${String(fallback)} op[${k}] maxY`).toBeLessThan(size);
              }

              const isLightMask = geomRec.rasterOps.map((op) => {
                const parsed = parseColorStyle(op.style);
                if (parsed === null) return false;
                return rgbLuminance(compositeOver(parsed, f1Base)) > f1BaseLum;
              });

              const audit = auditRasterComposite(geomRec.rasterOps, isLightMask, size, 128);
              expect(
                audit.lightOverlapHits,
                `${marker} ${offsetLabel} s=${size} fb=${String(fallback)}: zero light-on-light double-compositing (${String(audit.firstOverlapDesc)})`,
              ).toBe(0);
              expect(audit.observedMasks.size).toBeGreaterThanOrEqual(3);
              tilesRasterized += 1;

              // Composite every observed painter-order pixel stack across ALL 5 floors x floorBase & floorWash x 19 FGs x Normal + P/D/T
              for (const floor of ALL_FLOORS) {
                const theme = FLOOR_THEMES[floor];
                const p = theme.palette;
                const wallCapLum = relativeLuminance(p.wallCap);
                const all19Fg = getAll19Foregrounds(p.wallRimColor);

                const floorRec = createInlayRecorder({
                  includeArc: !fallback,
                  includeFill: !fallback,
                  includeClosePath: !fallback,
                });
                drawSpecialRoomSurroundingInlay(floorRec.ctx, theme, marker, dx, dy, 0, 0, size);
                expect(floorRec.rasterOps.length).toBe(geomRec.rasterOps.length);

                const parsedOps: RgbaColor[] = [];
                for (let k = 0; k < floorRec.rasterOps.length; k += 1) {
                  const ro = floorRec.rasterOps[k];
                  const parsed = ro !== undefined ? parseColorStyle(ro.style) : null;
                  expect(parsed).not.toBeNull();
                  if (parsed !== null) {
                    parsedOps.push(parsed);
                  }
                }

                const baseSubstrates: readonly (readonly [string, RgbColor])[] = [
                  ['floorBase', hexToRgb(p.floorBase)],
                  ['floorWash', hexToRgb(p.floorWash)],
                ];

                for (const mask of audit.observedMasks) {
                  for (const [subName, subRgb] of baseSubstrates) {
                    let pixelRgb: RgbColor = subRgb;
                    for (let k = 0; k < parsedOps.length; k += 1) {
                      if ((mask & (1 << k)) !== 0) {
                        const layer = parsedOps[k];
                        if (layer !== undefined) {
                          pixelRgb = compositeRgbaOverRgb(layer, pixelRgb);
                        }
                      }
                    }

                    const compLum = rgbLuminance(pixelRgb);
                    if (compLum > rasterMaxL) {
                      rasterMaxL = compLum;
                    }
                    expect(
                      compLum,
                      `F${floor} ${marker} ${offsetLabel} s=${size} fb=${String(fallback)} mask=0b${mask.toString(2)} over ${subName}: L=${compLum.toFixed(5)} <= 0.022`,
                    ).toBeLessThanOrEqual(0.022);
                    expect(compLum).toBeLessThan(0.024);
                    expect(compLum).toBeLessThan(wallCapLum);

                    for (const [fgName, fgHex] of all19Fg) {
                      const fgRgb = hexToRgb(fgHex);
                      const normalCr = lumContrastRatio(rgbLuminance(fgRgb), compLum);
                      if (normalCr < rasterMinCR) {
                        rasterMinCR = normalCr;
                      }
                      expect(
                        normalCr,
                        `F${floor} ${marker} ${offsetLabel} s=${size} mask=0b${mask.toString(2)} over ${subName} vs ${fgName} [Normal]`,
                      ).toBeGreaterThanOrEqual(4.5);

                      for (const [modeName, matrix] of CVD_MODES) {
                        const modeCr = lumContrastRatio(
                          cvdLuminance(fgRgb, matrix),
                          cvdLuminance(pixelRgb, matrix),
                        );
                        if (modeCr < rasterMinCR) {
                          rasterMinCR = modeCr;
                        }
                        expect(
                          modeCr,
                          `F${floor} ${marker} ${offsetLabel} s=${size} mask=0b${mask.toString(2)} over ${subName} vs ${fgName} [${modeName}]`,
                        ).toBeGreaterThanOrEqual(4.5);
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }

      expect(tilesRasterized).toBe(2 * 6 * 4 * 5);
      expect(rasterMaxL).toBeLessThanOrEqual(0.022);
      expect(rasterMinCR).toBeGreaterThanOrEqual(4.5);
    });

    it('self-verifies that the 2D rasterizer reliably catches ALL 4 R1 light-on-light double-compositing regressions plus the relic corner miter overlap', () => {
      const size = 16;
      const accentW = 0.72;
      const hairW = 0.6;
      const f1Wash = FLOOR_THEMES[1].palette.floorWash;

      // 1. Synthetic reproduction of R1 boss cardinal overlap: vertical light stroke + overlapping light stud
      const bossOverlapRec = createInlayRecorder();
      bossOverlapRec.ctx.strokeStyle = 'rgba(244, 198, 108, 0.03)';
      bossOverlapRec.ctx.lineWidth = accentW;
      bossOverlapRec.ctx.beginPath();
      bossOverlapRec.ctx.moveTo(0.5 * size, 0.26 * size);
      bossOverlapRec.ctx.lineTo(0.5 * size, 0.44 * size);
      bossOverlapRec.ctx.stroke();
      bossOverlapRec.ctx.fillStyle = 'rgba(244, 198, 108, 0.03)';
      bossOverlapRec.ctx.fillRect(0.5 * size - 0.6, 0.35 * size - 0.6, 1.2, 1.2);

      const bossAudit = auditRasterComposite(bossOverlapRec.rasterOps, [true, true], size, 128);
      expect(bossAudit.lightOverlapHits, 'rasterizer must catch boss stud-over-tick overlap').toBeGreaterThan(0);
      expect(bossAudit.observedMasks.has(0b11), 'boss: must emit double-composited mask 0b11').toBe(true);

      // 2. Synthetic reproduction of R1 altar cardinal overlap: tilted conduit + penetrating wing (0.10..0.28)
      const altarOverlapRec = createInlayRecorder();
      altarOverlapRec.ctx.strokeStyle = 'rgba(196, 134, 240, 0.04)';
      altarOverlapRec.ctx.lineWidth = accentW;
      altarOverlapRec.ctx.beginPath();
      altarOverlapRec.ctx.moveTo(0.22 * size, 0.56 * size);
      altarOverlapRec.ctx.lineTo(0.38 * size, 0.18 * size);
      altarOverlapRec.ctx.stroke();
      altarOverlapRec.ctx.strokeStyle = 'rgba(204, 152, 74, 0.07)';
      altarOverlapRec.ctx.lineWidth = hairW;
      altarOverlapRec.ctx.beginPath();
      altarOverlapRec.ctx.moveTo(0.1 * size, 0.38 * size);
      altarOverlapRec.ctx.lineTo(0.28 * size, 0.38 * size);
      altarOverlapRec.ctx.stroke();

      const altarAudit = auditRasterComposite(altarOverlapRec.rasterOps, [true, true], size, 128);
      expect(altarAudit.lightOverlapHits, 'rasterizer must catch altar wing-over-conduit overlap').toBeGreaterThan(0);
      expect(altarAudit.observedMasks.has(0b11), 'altar: must emit double-composited mask 0b11').toBe(true);

      // 3. Synthetic reproduction of R1 vault corner overlap at size=16: diamond rivetHalf=1.2 hitting primary L1 (0.42)
      const vaultOverlapRec = createInlayRecorder();
      vaultOverlapRec.ctx.strokeStyle = 'rgba(244, 184, 76, 0.04)';
      vaultOverlapRec.ctx.lineWidth = accentW;
      vaultOverlapRec.ctx.beginPath();
      vaultOverlapRec.ctx.moveTo(0.1 * size, 0.42 * size);
      vaultOverlapRec.ctx.lineTo(0.42 * size, 0.42 * size);
      vaultOverlapRec.ctx.lineTo(0.42 * size, 0.1 * size);
      vaultOverlapRec.ctx.stroke();
      vaultOverlapRec.ctx.fillStyle = 'rgba(244, 184, 76, 0.04)';
      const rCx = 0.33 * size;
      const rCy = 0.33 * size;
      vaultOverlapRec.ctx.beginPath();
      vaultOverlapRec.ctx.moveTo(rCx, rCy - 1.2);
      vaultOverlapRec.ctx.lineTo(rCx + 1.2, rCy);
      vaultOverlapRec.ctx.lineTo(rCx, rCy + 1.2);
      vaultOverlapRec.ctx.lineTo(rCx - 1.2, rCy);
      vaultOverlapRec.ctx.closePath();
      vaultOverlapRec.ctx.fill();

      const vaultAudit = auditRasterComposite(vaultOverlapRec.rasterOps, [true, true], size, 128);
      expect(vaultAudit.lightOverlapHits, 'rasterizer must catch vault corner diamond-over-L1 overlap').toBeGreaterThan(0);
      expect(vaultAudit.observedMasks.has(0b11), 'vault: must emit double-composited mask 0b11').toBe(true);

      // 4. Synthetic reproduction of R1 relic cardinal overlap at size=16: bar at d=0.35 vs hairline at d=0.31
      const relicCardRec = createInlayRecorder();
      relicCardRec.ctx.strokeStyle = 'rgba(130, 146, 168, 0.06)';
      relicCardRec.ctx.lineWidth = accentW;
      relicCardRec.ctx.beginPath();
      relicCardRec.ctx.moveTo(0.18 * size, 0.35 * size);
      relicCardRec.ctx.lineTo(0.82 * size, 0.35 * size);
      relicCardRec.ctx.stroke();
      relicCardRec.ctx.strokeStyle = 'rgba(182, 206, 224, 0.03)';
      relicCardRec.ctx.lineWidth = hairW;
      relicCardRec.ctx.beginPath();
      relicCardRec.ctx.moveTo(0.22 * size, 0.31 * size);
      relicCardRec.ctx.lineTo(0.78 * size, 0.31 * size);
      relicCardRec.ctx.stroke();

      const relicCardAudit = auditRasterComposite(relicCardRec.rasterOps, [true, true], size, 128);
      expect(relicCardAudit.lightOverlapHits, 'rasterizer must catch relic cardinal d=0.31/0.35 overlap').toBeGreaterThan(0);
      expect(relicCardAudit.observedMasks.has(0b11), 'relic cardinal: must emit double-composited mask 0b11').toBe(true);

      // 5. Synthetic reproduction of R1 relic corner miter overlap at size=16: notch (0.21,0.21) vs inner square (0.25,0.25)
      const relicCornerRec = createInlayRecorder();
      relicCornerRec.ctx.strokeStyle = 'rgba(130, 146, 168, 0.06)';
      relicCornerRec.ctx.lineWidth = accentW;
      relicCornerRec.ctx.beginPath();
      relicCornerRec.ctx.moveTo(0.14 * size, 0.21 * size);
      relicCornerRec.ctx.lineTo(0.21 * size, 0.21 * size);
      relicCornerRec.ctx.lineTo(0.21 * size, 0.14 * size);
      relicCornerRec.ctx.stroke();
      relicCornerRec.ctx.strokeStyle = 'rgba(182, 206, 224, 0.03)';
      relicCornerRec.ctx.lineWidth = hairW;
      relicCornerRec.ctx.beginPath();
      relicCornerRec.ctx.moveTo(0.25 * size, 0.43 * size);
      relicCornerRec.ctx.lineTo(0.25 * size, 0.25 * size);
      relicCornerRec.ctx.lineTo(0.43 * size, 0.25 * size);
      relicCornerRec.ctx.stroke();

      const relicCornerAudit = auditRasterComposite(relicCornerRec.rasterOps, [true, true], size, 128);
      expect(relicCornerAudit.lightOverlapHits, 'rasterizer must catch relic corner 0.02px miter overlap').toBeGreaterThan(0);
      expect(relicCornerAudit.observedMasks.has(0b11), 'relic corner: must emit double-composited mask 0b11').toBe(true);

      // Demonstrate that double-compositing F1 altar primary + secondary over floorWash DOES breach L > 0.022!
      const p1 = parseColorStyle('rgba(196, 134, 240, 0.04)');
      const p2 = parseColorStyle('rgba(204, 152, 74, 0.07)');
      expect(p1).not.toBeNull();
      expect(p2).not.toBeNull();
      if (p1 !== null && p2 !== null) {
        const stacked = compositeRgbaOverRgb(p2, compositeOver(p1, f1Wash));
        expect(rgbLuminance(stacked)).toBeGreaterThan(0.022);
      }
    });
  });

  // ===========================================================================
  // 4. Polluted Context Insulation, Mid-Draw Throw Unwind & Hostile Alpha Safety
  // ===========================================================================

  describe('4. Polluted context insulation, mid-draw throw unwind & zero canvas alpha access', () => {
    it('insulates output against polluted lineCap/lineJoin/lineDash and restores caller state bit-for-bit', () => {
      for (const marker of ALL_MARKERS) {
        for (const [dx, dy] of [
          [0, -1],
          [1, 1],
        ] as const) {
          const clean = createInlayRecorder();
          const polluted = createInlayRecorder({
            initialLineCap: 'round',
            initialLineJoin: 'bevel',
            initialLineDash: [4, 2],
            initialLineWidth: 9.5,
            initialStrokeStyle: '#FF00FF',
            initialFillStyle: '#00FF00',
          });

          drawSpecialRoomSurroundingInlay(clean.ctx, FLOOR_THEMES[2], marker, dx, dy, 16, 32, 48);
          drawSpecialRoomSurroundingInlay(polluted.ctx, FLOOR_THEMES[2], marker, dx, dy, 16, 32, 48);

          expect(serializeFullSignature(polluted), `${marker} (${dx},${dy}) polluted matches clean`).toBe(
            serializeFullSignature(clean),
          );
          for (const paint of polluted.paints) {
            expect(paint.lineCap).toBe('butt');
            expect(paint.lineJoin).toBe('miter');
            expect(paint.lineDash).toEqual([]);
          }

          // Caller state restored cleanly via ctx.restore()
          expect(polluted.getSaveDepth()).toBe(0);
          expect(polluted.ctx.lineCap).toBe('round');
          expect(polluted.ctx.lineJoin).toBe('bevel');
          expect(polluted.getLineDash()).toEqual([4, 2]);
          expect(polluted.ctx.lineWidth).toBe(9.5);
          expect(polluted.ctx.strokeStyle).toBe('#FF00FF');
          expect(polluted.ctx.fillStyle).toBe('#00FF00');
        }
      }
    });

    it('unwinds saveDepth === 0 cleanly when ctx.stroke() throws mid-draw and never reads/writes ctx alpha', () => {
      for (const marker of ALL_MARKERS) {
        const throwRec = createInlayRecorder({ throwOnStrokeCall: 2 });
        expect(() =>
          drawSpecialRoomSurroundingInlay(throwRec.ctx, FLOOR_THEMES[3], marker, -1, 1, 0, 0, 48),
        ).toThrow(/simulated stroke failure/);
        expect(throwRec.counts.save, `${marker} mid-draw throw save===restore`).toBe(throwRec.counts.restore);
        expect(throwRec.getSaveDepth(), `${marker} mid-draw throw unwinds saveDepth to 0`).toBe(0);

        const hostileRec = createInlayRecorder({ hostileAlpha: true });
        expect(() =>
          drawSpecialRoomSurroundingInlay(hostileRec.ctx, FLOOR_THEMES[4], marker, 1, -1, 0, 0, 48),
        ).not.toThrow();
        expect(hostileRec.counts.alphaReads, `${marker} 0 alpha reads`).toBe(0);
        expect(hostileRec.counts.alphaWrites, `${marker} 0 alpha writes`).toBe(0);
        expect(hostileRec.getSaveDepth()).toBe(0);
      }
    });
  });

  // ===========================================================================
  // 5. Static Zero-Allocation & Redline Hygiene
  // ===========================================================================

  describe('5. Static zero-allocation & redline hygiene', () => {
    it('enforces 0 runtime allocations in drawSpecialRoomSurroundingInlay hot path and 0 redline tokens in floorThemes.ts', () => {
      const floorThemesPath = resolve(process.cwd(), 'src/render/floorThemes.ts');
      const fullSource = readFileSync(floorThemesPath, 'utf8');

      const bannedBlur = 'shadow' + 'Blur';
      const bannedAlphaProp = '.' + 'global' + 'Alpha';
      const bannedTsIgnore = '@ts-' + 'ignore';
      const bannedTsExpect = '@ts-' + 'expect-error';
      const bannedEslintDisable = 'eslint-' + 'disable';

      expect(fullSource.includes(bannedBlur), 'floorThemes.ts: zero banned blur token').toBe(false);
      expect(fullSource.includes(bannedTsIgnore), 'floorThemes.ts: zero ts ignore').toBe(false);
      expect(fullSource.includes(bannedTsExpect), 'floorThemes.ts: zero ts expect').toBe(false);
      expect(fullSource.includes(bannedEslintDisable), 'floorThemes.ts: zero eslint disable').toBe(false);

      const codeOnly = fullSource
        .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
        .replace(/\/\/[^\n]*/g, '');
      expect(codeOnly.includes(bannedAlphaProp), 'floorThemes.ts: zero bare alpha property access').toBe(false);
      expect(codeOnly.match(/:\s*any\b|\bas\s+any\b/g) ?? [], 'floorThemes.ts: zero any').toEqual([]);
      const postfixBangRe = new RegExp('[A-Za-z0-9_)\\]]' + '!(?!=)', 'g');
      expect(codeOnly.match(postfixBangRe) ?? [], 'floorThemes.ts: zero postfix !').toEqual([]);

      // Extract the entire hot-path section starting at isValidSpecialRoomFloorNumber through EOF
      const hotPathStart = codeOnly.indexOf('function isValidSpecialRoomFloorNumber(');
      expect(hotPathStart).toBeGreaterThan(-1);
      const hotPathCode = codeOnly.slice(hotPathStart);

      expect(hotPathCode.includes('withAlpha('), 'hot path: zero withAlpha(').toBe(false);
      expect(hotPathCode.includes('rgba('), 'hot path: zero rgba(').toBe(false);
      expect(hotPathCode.includes('new '), 'hot path: zero new ').toBe(false);
      expect(hotPathCode.includes('=>'), 'hot path: zero closures =>').toBe(false);
      expect(hotPathCode.includes('Array('), 'hot path: zero Array(').toBe(false);
      expect(hotPathCode.includes('`'), 'hot path: zero template literals').toBe(false);
    });
  });
});
