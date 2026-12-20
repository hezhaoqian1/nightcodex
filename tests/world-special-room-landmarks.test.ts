import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  AQUEDUCT_ARCHITECTURE_PIGMENTS,
  BELL_GALLERY_ARCHITECTURE_PIGMENTS,
  COURTYARD_ARCHITECTURE_PIGMENTS,
  COURTYARD_SPECIAL_ROOM_PIGMENTS,
  FLOOR_THEMES,
  SEAL_COURT_ARCHITECTURE_PIGMENTS,
  SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS,
  drawSpecialRoomSurroundingInlay,
  type FloorNumber,
  type FramedSpecialRoomMarker,
} from '../src/render/floorThemes';
import {
  PALETTE,
  hexToRgb,
  registerAlphaTableHexes,
  relativeLuminance,
  withAlpha,
} from '../src/render/palette';

// =============================================================================
// Constants, Photometry, CIELAB CIE76 & Machado 2009 Severity 1.0 CVD Helpers
// =============================================================================

const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];
const FLOORS_2_TO_5: readonly Exclude<FloorNumber, 1>[] = [2, 3, 4, 5];

const ALL_MARKERS: readonly FramedSpecialRoomMarker[] = [
  'vault',
  'altar',
  'sanctuary',
  'relic',
  'elite',
  'boss',
];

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

interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

interface RgbaColor extends RgbColor {
  readonly a: number;
}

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

function rgbToLab(rgb: RgbColor): { readonly L: number; readonly a: number; readonly b: number } {
  const lr = channelToLinear(rgb.r);
  const lg = channelToLinear(rgb.g);
  const lb = channelToLinear(rgb.b);
  const X = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047;
  const Y = 0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb;
  const Z = (0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883;
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(X);
  const fy = f(Y);
  const fz = f(Z);
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

function deltaE(a: RgbColor, b: RgbColor): number {
  const la = rgbToLab(a);
  const lb = rgbToLab(b);
  return Math.hypot(la.L - lb.L, la.a - lb.a, la.b - lb.b);
}

function rgbToHue(rgb: RgbColor): number {
  const mx = Math.max(rgb.r, rgb.g, rgb.b);
  const mn = Math.min(rgb.r, rgb.g, rgb.b);
  const d = mx - mn;
  if (d === 0) return 0;
  let hue = 0;
  if (mx === rgb.r) {
    hue = ((rgb.g - rgb.b) / d) % 6;
  } else if (mx === rgb.g) {
    hue = (rgb.b - rgb.r) / d + 2;
  } else {
    hue = (rgb.r - rgb.g) / d + 4;
  }
  hue *= 60;
  return hue < 0 ? hue + 360 : hue;
}

function circularHueGap(h1: number, h2: number): number {
  const raw = Math.abs(h1 - h2) % 360;
  return raw > 180 ? 360 - raw : raw;
}

function compositeRgbaOverRgb(fg: RgbaColor, bg: RgbColor): RgbColor {
  return {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
  };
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

function isHalfCentipixel(val: number): boolean {
  return Math.abs((((Math.abs(val) * 100) % 1) + 1) % 1 - 0.5) < 1e-4;
}

function decodeCodes(codes: readonly number[]): string {
  return String.fromCharCode(...codes);
}

// =============================================================================
// High-Resolution Canvas2D Geometry, Raster & Coordinate Recorder
// =============================================================================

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

interface RecordedOp {
  readonly op: 'stroke' | 'fill' | 'fillRect';
  readonly style: string;
  readonly lineWidth: number;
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

type PathCmd =
  | { readonly kind: 'line'; readonly ax: number; readonly ay: number; readonly bx: number; readonly by: number }
  | { readonly kind: 'arc'; readonly cx: number; readonly cy: number; readonly r: number; readonly start: number; readonly end: number };

interface Subpath {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  closed: boolean;
  cmds: PathCmd[];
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

function rasterOpCoversPoint(op: RecordedOp, px: number, py: number): boolean {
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

interface LandmarkRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly geomEvents: string[];
  readonly rawCoords: Array<readonly [string, number, number]>;
  readonly counts: {
    save: number;
    restore: number;
    arc: number;
    fill: number;
    fillRect: number;
    stroke: number;
  };
  getSaveDepth(): number;
}

function createLandmarkRecorder(opts?: {
  readonly includeArc?: boolean;
  readonly includeFill?: boolean;
  readonly includeClosePath?: boolean;
}): LandmarkRecorder {
  const includeArc = opts?.includeArc ?? true;
  const includeFill = opts?.includeFill ?? true;
  const includeClosePath = opts?.includeClosePath ?? true;

  const ops: RecordedOp[] = [];
  const geomEvents: string[] = [];
  const rawCoords: Array<readonly [string, number, number]> = [];
  const counts = { save: 0, restore: 0, arc: 0, fill: 0, fillRect: 0, stroke: 0 };

  let saveDepth = 0;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let currentSubpaths: Subpath[] = [];
  let activeSubpath: Subpath | null = null;
  let arcActiveInCurrentCall = false;

  interface StackFrame {
    readonly fillStyle: string;
    readonly strokeStyle: string;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
  }
  const stack: StackFrame[] = [];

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
      counts.save += 1;
      saveDepth += 1;
      stack.push({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin });
    },
    restore(): void {
      counts.restore += 1;
      saveDepth -= 1;
      const frame = stack.pop();
      if (frame !== undefined) {
        fillStyle = frame.fillStyle;
        strokeStyle = frame.strokeStyle;
        lineWidth = frame.lineWidth;
        lineCap = frame.lineCap;
        lineJoin = frame.lineJoin;
      }
    },
    setLineDash(): void {},
    beginPath(): void {
      currentSubpaths = [];
      activeSubpath = null;
      arcActiveInCurrentCall = false;
      geomEvents.push('B');
    },
    moveTo(px: number, py: number): void {
      activeSubpath = { startX: px, startY: py, curX: px, curY: py, closed: false, cmds: [] };
      currentSubpaths.push(activeSubpath);
      geomEvents.push(`M(${px.toFixed(2)},${py.toFixed(2)})`);
      if (!arcActiveInCurrentCall) {
        rawCoords.push(['moveTo', px, py]);
      }
    },
    lineTo(px: number, py: number): void {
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
      geomEvents.push(`L(${px.toFixed(2)},${py.toFixed(2)})`);
      rawCoords.push(['lineTo', px, py]);
    },
    stroke(): void {
      counts.stroke += 1;
      const halfW = lineWidth * 0.5;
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
            const padX = halfW * Math.abs(uy);
            const padY = halfW * Math.abs(ux);
            const seg: RasterSeg2D = {
              ax: cmd.ax,
              ay: cmd.ay,
              bx: cmd.bx,
              by: cmd.by,
              ux,
              uy,
              len,
              minX: Math.min(cmd.ax, cmd.bx) - padX,
              maxX: Math.max(cmd.ax, cmd.bx) + padX,
              minY: Math.min(cmd.ay, cmd.by) - padY,
              maxY: Math.max(cmd.ay, cmd.by) + padY,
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
            for (let s = 0; s <= 16; s += 1) {
              const ang = cmd.start + ((cmd.end - cmd.start) * s) / 16;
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

      ops.push({
        op: 'stroke',
        style: strokeStyle,
        lineWidth,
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
      geomEvents.push(`S(w=${lineWidth.toFixed(2)})`);
    },
    fillRect(rx: number, ry: number, rw: number, rh: number): void {
      counts.fillRect += 1;
      const eps = Math.min(1e-3, Math.abs(rw) * 0.05, Math.abs(rh) * 0.05);
      ops.push({
        op: 'fillRect',
        style: fillStyle,
        lineWidth,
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
      geomEvents.push(`FR(${rx.toFixed(2)},${ry.toFixed(2)},${rw.toFixed(2)},${rh.toFixed(2)})`);
      rawCoords.push(['fillRect:tl', rx, ry], ['fillRect:br', rx + rw, ry + rh]);
    },
  };

  if (includeClosePath) {
    raw.closePath = (): void => {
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
      geomEvents.push('Z');
    };
  }

  if (includeFill) {
    raw.fill = (): void => {
      counts.fill += 1;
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
      ops.push({
        op: 'fill',
        style: fillStyle,
        lineWidth,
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
      geomEvents.push('F');
    };
  }

  if (includeArc) {
    raw.arc = (cx: number, cy: number, r: number, startAngle: number, endAngle: number): void => {
      counts.arc += 1;
      arcActiveInCurrentCall = true;
      // Remove the preceding arc-start moveTo from rawCoords because trig arc endpoints are irrational;
      // verify exact integer arc center (cx, cy) and radius instead.
      if (rawCoords.length > 0 && rawCoords[rawCoords.length - 1]?.[0] === 'moveTo') {
        rawCoords.pop();
      }
      rawCoords.push(['arc:center', cx, cy], ['arc:radius', r, r]);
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
      geomEvents.push(
        `A(${cx.toFixed(2)},${cy.toFixed(2)},${r.toFixed(2)},${startAngle.toFixed(2)},${endAngle.toFixed(2)})`,
      );
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    geomEvents,
    rawCoords,
    counts,
    getSaveDepth: () => saveDepth,
  };
}

function auditLightOverlaps(
  ops: readonly RecordedOp[],
  isLightMask: readonly boolean[],
  size: number,
  gridN: number,
): { readonly hits: number; readonly firstDesc: string | null } {
  let hits = 0;
  let firstDesc: string | null = null;
  const check = (px: number, py: number): void => {
    let lightHits = 0;
    let mask = 0;
    for (let k = 0; k < ops.length; k += 1) {
      const op = ops[k];
      if (op !== undefined && rasterOpCoversPoint(op, px, py)) {
        mask |= 1 << k;
        if (isLightMask[k] === true) {
          lightHits += 1;
        }
      }
    }
    if (lightHits >= 2) {
      hits += 1;
      if (firstDesc === null) {
        firstDesc = `pt=(${px.toFixed(3)},${py.toFixed(3)}) mask=0b${mask.toString(2)}`;
      }
    }
  };

  for (let gy = 0; gy < gridN; gy += 1) {
    const py = ((gy + 0.5) / gridN) * size;
    for (let gx = 0; gx < gridN; gx += 1) {
      const px = ((gx + 0.5) / gridN) * size;
      check(px, py);
    }
  }
  for (let k = 0; k < ops.length; k += 1) {
    const op = ops[k];
    if (op === undefined) continue;
    for (let i = 0; i < op.probes.length; i += 1) {
      const p = op.probes[i];
      if (p !== undefined) {
        check(p[0], p[1]);
      }
    }
  }
  return { hits, firstDesc };
}

// =============================================================================
// Canonical Expected Subtractive 2F-5F Pigment & Alpha Blueprint
// =============================================================================

const EXPECTED_SUBTRACTIVE_PIGMENTS = Object.freeze({
  2: Object.freeze({
    vaultPrimary: '#431C00',
    vaultSecondary: '#382206',
    altarPrimary: '#44095B',
    altarSecondary: '#461C03',
    sanctuaryPrimary: '#071E42',
    sanctuarySecondary: '#194045',
    relicPrimary: '#00283E',
    relicSecondary: '#194045',
    elitePrimary: '#3C0600',
    eliteSecondary: '#3E1F05',
    bossPrimary: '#510026',
    bossSecondary: '#3E1E00',
  }),
  3: Object.freeze({
    vaultPrimary: '#431C00',
    vaultSecondary: '#382206',
    altarPrimary: '#44095B',
    altarSecondary: '#461C03',
    sanctuaryPrimary: '#072044',
    sanctuarySecondary: '#091E4E',
    relicPrimary: '#002D22',
    relicSecondary: '#072044',
    elitePrimary: '#3C0600',
    eliteSecondary: '#3E1F05',
    bossPrimary: '#510026',
    bossSecondary: '#3E1E00',
  }),
  4: Object.freeze({
    vaultPrimary: '#431C00',
    vaultSecondary: '#382206',
    altarPrimary: '#44095B',
    altarSecondary: '#461C03',
    sanctuaryPrimary: '#08214A',
    sanctuarySecondary: '#141B4D',
    relicPrimary: '#1A1650',
    relicSecondary: '#17164C',
    elitePrimary: '#3C0600',
    eliteSecondary: '#3E1F05',
    bossPrimary: '#510026',
    bossSecondary: '#3E1E00',
  }),
  5: Object.freeze({
    vaultPrimary: '#431C00',
    vaultSecondary: '#382206',
    altarPrimary: '#4A094E',
    altarSecondary: '#461C03',
    sanctuaryPrimary: '#002B25',
    sanctuarySecondary: '#04291E',
    relicPrimary: '#072044',
    relicSecondary: '#002B25',
    elitePrimary: '#3C0600',
    eliteSecondary: '#3E1F05',
    bossPrimary: '#510026',
    bossSecondary: '#3E1E00',
  }),
});

const EXPECTED_F2_TO_5_ALPHAS: Readonly<
  Record<
    Exclude<FloorNumber, 1>,
    Readonly<Record<FramedSpecialRoomMarker, readonly [number, number]>>
  >
> = {
  2: {
    vault: [0.84, 0.78],
    altar: [0.84, 0.78],
    sanctuary: [0.84, 0.36],
    relic: [0.8, 0.36],
    elite: [0.86, 0.78],
    boss: [0.86, 0.82],
  },
  3: {
    vault: [0.84, 0.78],
    altar: [0.84, 0.78],
    sanctuary: [0.84, 0.8],
    relic: [0.82, 0.8],
    elite: [0.86, 0.78],
    boss: [0.86, 0.82],
  },
  4: {
    vault: [0.84, 0.78],
    altar: [0.84, 0.78],
    sanctuary: [0.84, 0.8],
    relic: [0.8, 0.8],
    elite: [0.86, 0.78],
    boss: [0.86, 0.82],
  },
  5: {
    vault: [0.84, 0.78],
    altar: [0.84, 0.78],
    sanctuary: [0.84, 0.82],
    relic: [0.82, 0.8],
    elite: [0.86, 0.78],
    boss: [0.86, 0.82],
  },
};

const EXPECTED_F2_TO_5_GROOVES: Readonly<Record<FramedSpecialRoomMarker, number>> = Object.freeze({
  vault: 0.56,
  altar: 0.56,
  sanctuary: 0.5,
  relic: 0.54,
  elite: 0.6,
  boss: 0.6,
});

const EXPECTED_F2_TO_5_RECESS = 0.42;

const LEGACY_F2_TO_5_ALPHAS: Readonly<
  Record<
    Exclude<FloorNumber, 1>,
    Readonly<Record<FramedSpecialRoomMarker, readonly [number, number]>>
  >
> = {
  2: {
    vault: [0.08, 0.1],
    altar: [0.09, 0.13],
    sanctuary: [0.07, 0.14],
    relic: [0.1, 0.07],
    elite: [0.1, 0.1],
    boss: [0.09, 0.07],
  },
  3: {
    vault: [0.08, 0.1],
    altar: [0.09, 0.13],
    sanctuary: [0.08, 0.13],
    relic: [0.1, 0.08],
    elite: [0.1, 0.1],
    boss: [0.09, 0.07],
  },
  4: {
    vault: [0.07, 0.08],
    altar: [0.07, 0.11],
    sanctuary: [0.05, 0.1],
    relic: [0.08, 0.05],
    elite: [0.08, 0.08],
    boss: [0.08, 0.05],
  },
  5: {
    vault: [0.09, 0.11],
    altar: [0.09, 0.14],
    sanctuary: [0.08, 0.16],
    relic: [0.11, 0.09],
    elite: [0.1, 0.11],
    boss: [0.1, 0.07],
  },
};

function captureCardinalRoles(
  floor: FloorNumber,
  marker: FramedSpecialRoomMarker,
): {
  readonly recess: string;
  readonly groove: string;
  readonly primary: string;
  readonly secondary: string;
} {
  const rec = createLandmarkRecorder();
  drawSpecialRoomSurroundingInlay(rec.ctx, FLOOR_THEMES[floor], marker, 0, -1, 0, 0, 48);
  const firstOp = rec.ops[0];
  const strokes = rec.ops.filter((o) => o.op === 'stroke');
  return {
    recess:
      firstOp !== undefined && (firstOp.op === 'fillRect' || firstOp.op === 'fill')
        ? firstOp.style
        : '',
    groove: strokes[0]?.style ?? '',
    primary: strokes[1]?.style ?? '',
    secondary: strokes[strokes.length - 1]?.style ?? '',
  };
}

// =============================================================================
// Commit 219 Test Suite
// =============================================================================

describe('[Commit 219][WORLD-VIS-SPECIAL-ROOM-LANDMARKS-AND-SUBTRACTIVE-2F5F-INLAYS]', () => {
  it('1. exports deeply frozen SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS (2F-5F), keeps 1F locked, preserves 2F frost-aqua lock, and incurs 0 Tier-2 Map.set/delete churn', () => {
    expect(SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS).toBeDefined();
    expect(Object.isFrozen(SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS)).toBe(true);
    expect(SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS).toEqual(EXPECTED_SUBTRACTIVE_PIGMENTS);
    for (const floor of FLOORS_2_TO_5) {
      expect(Object.isFrozen(SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[floor])).toBe(true);
    }

    // 2F frost-aqua preservation (world-audit-28-1 lock)
    expect(SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[2].sanctuarySecondary).toBe(
      FLOOR_THEMES[2].palette.accentDark,
    );
    expect(SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[2].relicSecondary).toBe(
      FLOOR_THEMES[2].palette.accentDark,
    );

    // 1F COURTYARD_SPECIAL_ROOM_PIGMENTS stays 100% locked
    expect(Object.isFrozen(COURTYARD_SPECIAL_ROOM_PIGMENTS)).toBe(true);
    expect(COURTYARD_SPECIAL_ROOM_PIGMENTS.vaultPrimary).toBe('#482000');
    expect(COURTYARD_SPECIAL_ROOM_PIGMENTS.bossSecondary).toBe('#422200');

    // Verify exact rendered styles across Floors 2-5 x 6 rooms
    for (const floor of FLOORS_2_TO_5) {
      const p = FLOOR_THEMES[floor].palette;
      const pig = EXPECTED_SUBTRACTIVE_PIGMENTS[floor];
      for (const marker of ALL_MARKERS) {
        const roles = captureCardinalRoles(floor, marker);
        const [pA, sA] = EXPECTED_F2_TO_5_ALPHAS[floor][marker];
        const pHex = pig[`${marker}Primary`];
        const sHex = pig[`${marker}Secondary`];

        expect(roles.recess, `F${floor} ${marker} recess style`).toBe(
          withAlpha(p.abyssBg, EXPECTED_F2_TO_5_RECESS),
        );
        expect(roles.groove, `F${floor} ${marker} groove style`).toBe(
          withAlpha(p.abyssBg, EXPECTED_F2_TO_5_GROOVES[marker]),
        );
        expect(roles.primary, `F${floor} ${marker} primary style`).toBe(withAlpha(pHex, pA));
        expect(roles.secondary, `F${floor} ${marker} secondary style`).toBe(withAlpha(sHex, sA));
      }
    }

    // Tier-1 pre-registration proof: 0 Map.set on re-registration + 0 Map.set/delete after Tier-2 flood
    const allSubtractiveHexes = new Set<string>();
    for (const floor of FLOORS_2_TO_5) {
      for (const hex of Object.values(SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[floor])) {
        allSubtractiveHexes.add(hex);
      }
    }
    expect(allSubtractiveHexes.size).toBeGreaterThanOrEqual(16);

    const regSpy = vi.spyOn(Map.prototype, 'set');
    try {
      registerAlphaTableHexes(Array.from(allSubtractiveHexes));
      expect(
        regSpy,
        'all SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS hexes must be Tier-1 pre-registered at module init',
      ).not.toHaveBeenCalled();
    } finally {
      regSpy.mockRestore();
    }

    for (let i = 0; i < 1500; i += 1) {
      const transient = `#${(0x710000 + (i % 19)).toString(16).toUpperCase().padStart(6, '0')}`;
      withAlpha(transient, ((i % 240) + 1) / 241);
    }

    const setSpy = vi.spyOn(Map.prototype, 'set');
    const delSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (const hex of allSubtractiveHexes) {
        for (const a of [0.36, 0.78, 0.8, 0.82, 0.84, 0.86] as const) {
          expect(withAlpha(hex, a)).toMatch(/^rgba\(/);
        }
      }
      for (const floor of ALL_FLOORS) {
        for (const marker of ALL_MARKERS) {
          for (const [dx, dy] of ALL_OFFSETS) {
            const rec = createLandmarkRecorder();
            drawSpecialRoomSurroundingInlay(rec.ctx, FLOOR_THEMES[floor], marker, dx, dy, 0, 0, 48);
          }
        }
      }
      expect(setSpy, '0 Tier-2 Map.set churn').not.toHaveBeenCalled();
      expect(delSpy, '0 Tier-2 Map.delete churn').not.toHaveBeenCalled();
    } finally {
      setSpy.mockRestore();
      delSpy.mockRestore();
    }
  });

  it('2. sculpts signature carved s.recess centerpieces on BOTH cardinal & corner for all 6 rooms (standard + fallback), preserves seams & ordering, clears 1F mossBorder, and guarantees 0 OOB & 0 light-on-light overlaps', () => {
    const f1 = FLOOR_THEMES[1];
    const f1Base = f1.palette.floorBase;
    const f1BaseLum = relativeLuminance(f1Base);
    const f1RecessStyle = withAlpha(f1.palette.abyssBg, 0.44);
    const sizes = [16, 24, 40, 48, 64] as const;

    // 2a. Every room emits carved s.recess aprons FIRST on BOTH cardinal AND corner (standard + fallback)
    for (const fallback of [false, true] as const) {
      const cardRecessSigs = new Map<FramedSpecialRoomMarker, string>();
      const cornerRecessSigs = new Map<FramedSpecialRoomMarker, string>();

      for (const marker of ALL_MARKERS) {
        for (const [kind, dx, dy] of [
          ['cardinal', 0, -1],
          ['corner', -1, -1],
        ] as const) {
          const rec = createLandmarkRecorder({
            includeArc: !fallback,
            includeFill: !fallback,
            includeClosePath: !fallback,
          });
          drawSpecialRoomSurroundingInlay(rec.ctx, f1, marker, dx, dy, 0, 0, 48);
          expect(rec.getSaveDepth()).toBe(0);

          const recessOps = rec.ops.filter(
            (o) => (o.op === 'fillRect' || o.op === 'fill') && o.style === f1RecessStyle,
          );
          expect(
            recessOps.length,
            `${marker} ${kind} (fallback=${String(fallback)}) must emit >= 1 carved s.recess apron`,
          ).toBeGreaterThanOrEqual(1);

          // Strict painter ordering: recess fills precede groove stroke (strokes[0])
          const firstStrokeIdx = rec.ops.findIndex((o) => o.op === 'stroke');
          expect(firstStrokeIdx, `${marker} ${kind}: recess precedes first stroke`).toBeGreaterThan(0);
          for (let i = 0; i < firstStrokeIdx; i += 1) {
            expect(rec.ops[i]?.style, `${marker} ${kind} op[${i}] must be s.recess`).toBe(
              f1RecessStyle,
            );
          }

          // Boss cardinal ops[0] invariant: [0.10..0.90] x [0.24..0.46] fillRect
          if (marker === 'boss' && kind === 'cardinal') {
            const op0 = rec.ops[0];
            expect(op0?.op).toBe('fillRect');
            expect(op0?.style).toBe(f1RecessStyle);
            const rc0 = op0?.rects[0];
            expect(rc0).toBeDefined();
            if (rc0 !== undefined) {
              expect(rc0.x).toBeCloseTo(0.1 * 48, 4);
              expect(rc0.w).toBeCloseTo(0.8 * 48, 4);
              expect(rc0.y).toBeCloseTo((1 - 0.46) * 48, 4);
              expect(rc0.h).toBeCloseTo(0.22 * 48, 4);
            }
          }

          // Sanctuary cardinal must strictly clear 1F mossBorder [0.084..0.108] -> all ops inside [0.11..0.89] horizontally
          if (marker === 'sanctuary' && kind === 'cardinal') {
            for (const op of rec.ops) {
              expect(op.minX, `sanctuary cardinal clears left mossBorder (0.108*48=5.184)`).toBeGreaterThan(
                0.108 * 48,
              );
              expect(op.maxX, `sanctuary cardinal clears right mossBorder (0.892*48=42.816)`).toBeLessThan(
                0.892 * 48,
              );
            }
          }

          const recessSig = recessOps
            .map((o) => `${o.op}:${o.minX.toFixed(1)},${o.minY.toFixed(1)},${o.maxX.toFixed(1)},${o.maxY.toFixed(1)}:${o.polys.map((p) => p.pts.length).join(',')}`)
            .join('|');
          if (kind === 'cardinal') cardRecessSigs.set(marker, recessSig);
          else cornerRecessSigs.set(marker, recessSig);
        }
      }

      // All 15 room pairs have distinct carved s.recess apron silhouettes on BOTH cardinal and corner!
      for (let i = 0; i < ALL_MARKERS.length; i += 1) {
        for (let j = i + 1; j < ALL_MARKERS.length; j += 1) {
          const a = ALL_MARKERS[i];
          const b = ALL_MARKERS[j];
          if (a === undefined || b === undefined) continue;
          expect(
            cardRecessSigs.get(a),
            `cardinal recess silhouette (fb=${String(fallback)}): ${a} vs ${b}`,
          ).not.toBe(cardRecessSigs.get(b));
          expect(
            cornerRecessSigs.get(a),
            `corner recess silhouette (fb=${String(fallback)}): ${a} vs ${b}`,
          ).not.toBe(cornerRecessSigs.get(b));
        }
      }
    }

    // 2b. Sanctuary NW arc >= 4, N arc === 0, and exact NW<->N seams preserved (vault=0.42, relic=0.50, elite=0.44, boss=0.48)
    const sanctNW = createLandmarkRecorder();
    drawSpecialRoomSurroundingInlay(sanctNW.ctx, f1, 'sanctuary', -1, -1, 0, 0, 48);
    expect(sanctNW.counts.arc).toBeGreaterThanOrEqual(4);
    const sanctN = createLandmarkRecorder();
    drawSpecialRoomSurroundingInlay(sanctN.ctx, f1, 'sanctuary', 0, -1, 48, 0, 48);
    expect(sanctN.counts.arc).toBe(0);

    const seamExpectations: readonly (readonly [FramedSpecialRoomMarker, number])[] = [
      ['vault', 0.42],
      ['relic', 0.5],
      ['elite', 0.44],
      ['boss', 0.48],
    ];
    for (const [marker, railD] of seamExpectations) {
      const expectedY = (1 - railD) * 48;
      const recNW = createLandmarkRecorder();
      const recN = createLandmarkRecorder();
      drawSpecialRoomSurroundingInlay(recNW.ctx, f1, marker, -1, -1, 0, 0, 48);
      drawSpecialRoomSurroundingInlay(recN.ctx, f1, marker, 0, -1, 48, 0, 48);
      const nwHitsSeam = recNW.ops.some((o) =>
        o.segs.some(
          (s) =>
            (Math.abs(s.ay - expectedY) < 0.01 && s.ax > 48 * 0.85) ||
            (Math.abs(s.by - expectedY) < 0.01 && s.bx > 48 * 0.85),
        ),
      );
      const nHitsSeam = recN.ops.some((o) =>
        o.segs.some(
          (s) =>
            (Math.abs(s.ay - expectedY) < 0.01 && s.ax < 48 + 48 * 0.15) ||
            (Math.abs(s.by - expectedY) < 0.01 && s.bx < 48 + 48 * 0.15),
        ),
      );
      expect(nwHitsSeam, `${marker} NW corner aligns seam y=${expectedY}`).toBe(true);
      expect(nHitsSeam, `${marker} N cardinal aligns seam y=${expectedY}`).toBe(true);
    }

    // 2b-ii. Signature centerpiece structure checks per room (standard path)
    const countRecessAndFills = (marker: FramedSpecialRoomMarker, dx: number, dy: number) => {
      const rec = createLandmarkRecorder();
      drawSpecialRoomSurroundingInlay(rec.ctx, f1, marker, dx, dy, 0, 0, 48);
      const recessOps = rec.ops.filter((o) => o.style === f1RecessStyle);
      const accentFills = rec.ops.filter(
        (o) => (o.op === 'fill' || o.op === 'fillRect') && o.style !== f1RecessStyle,
      );
      const strokes = rec.ops.filter((o) => o.op === 'stroke');
      return { recessOps, accentFills, strokes };
    };

    // Vault: 2 cardinal recess bands + 2 studs; 3 corner recess rects + 1 diamond rivet
    const vaultCard = countRecessAndFills('vault', 0, -1);
    const vaultCorn = countRecessAndFills('vault', -1, -1);
    expect(vaultCard.recessOps).toHaveLength(2);
    expect(vaultCard.accentFills).toHaveLength(2);
    expect(vaultCorn.recessOps).toHaveLength(3);
    expect(vaultCorn.accentFills).toHaveLength(1);

    // Altar: trapezoidal 4-vtx cardinal recess + offering diamond + 4 secondary ticks; 5-vtx octagonal corner basin
    const altarCard = countRecessAndFills('altar', 0, -1);
    const altarCorn = countRecessAndFills('altar', -1, -1);
    expect(altarCard.recessOps[0]?.polys[0]?.pts.length).toBe(4);
    expect(altarCard.accentFills).toHaveLength(1);
    expect(altarCard.strokes[altarCard.strokes.length - 1]?.segs.length).toBe(4);
    expect(altarCorn.recessOps[0]?.polys[0]?.pts.length).toBe(5);

    // Sanctuary: 2 cruciform cardinal recess bands + hearth-diamond; 6-vtx corner sector + lotus diamond
    const sanctCard = countRecessAndFills('sanctuary', 0, -1);
    const sanctCorn = countRecessAndFills('sanctuary', -1, -1);
    expect(sanctCard.recessOps).toHaveLength(2);
    expect(sanctCard.accentFills).toHaveLength(1);
    expect(sanctCorn.recessOps[0]?.polys[0]?.pts.length).toBe(6);
    expect(sanctCorn.accentFills).toHaveLength(1);

    // Relic: 3-tier narrowing cardinal recess + inner offering diamond; 12-vtx notched corner tablet + relic bead
    const relicCard = countRecessAndFills('relic', 0, -1);
    const relicCorn = countRecessAndFills('relic', -1, -1);
    expect(relicCard.recessOps).toHaveLength(3);
    expect(relicCard.accentFills).toHaveLength(1);
    expect(relicCorn.recessOps[0]?.polys[0]?.pts.length).toBe(12);
    expect(relicCorn.accentFills).toHaveLength(1);

    // Elite: 2 cardinal battle-prow recess bands + secondary rails + spear-chevron (4 segs); 5-vtx bastion corner plate
    const eliteCard = countRecessAndFills('elite', 0, -1);
    const eliteCorn = countRecessAndFills('elite', -1, -1);
    expect(eliteCard.recessOps).toHaveLength(2);
    expect(eliteCard.strokes[eliteCard.strokes.length - 1]?.segs.length).toBe(4);
    expect(eliteCorn.recessOps[0]?.polys[0]?.pts.length).toBe(5);

    // Boss: 2 cardinal royal recess bands + 3 accent fills (center stud + twin crown-guard diamonds); 3 corner plinth rects + corner stud
    const bossCard = countRecessAndFills('boss', 0, -1);
    const bossCorn = countRecessAndFills('boss', -1, -1);
    expect(bossCard.recessOps).toHaveLength(2);
    expect(bossCard.accentFills).toHaveLength(3);
    expect(bossCorn.recessOps).toHaveLength(3);
    expect(bossCorn.accentFills).toHaveLength(1);

    // 2c. Strict 0 OOB & 0 light-on-light double-compositing pixels across sizes [16,24,40,48,64] (standard & fallback)
    for (const fallback of [false, true] as const) {
      for (const marker of ALL_MARKERS) {
        for (const [dx, dy] of [
          [0, -1],
          [1, 0],
          [-1, -1],
          [1, 1],
        ] as const) {
          for (const size of sizes) {
            const rec = createLandmarkRecorder({
              includeArc: !fallback,
              includeFill: !fallback,
              includeClosePath: !fallback,
            });
            drawSpecialRoomSurroundingInlay(rec.ctx, f1, marker, dx, dy, 0, 0, size);

            for (let k = 0; k < rec.ops.length; k += 1) {
              const op = rec.ops[k];
              if (op === undefined) continue;
              expect(op.minX, `${marker} (${dx},${dy}) s=${size} fb=${String(fallback)} op[${k}] minX`).toBeGreaterThan(0);
              expect(op.maxX, `${marker} (${dx},${dy}) s=${size} fb=${String(fallback)} op[${k}] maxX`).toBeLessThan(size);
              expect(op.minY, `${marker} (${dx},${dy}) s=${size} fb=${String(fallback)} op[${k}] minY`).toBeGreaterThan(0);
              expect(op.maxY, `${marker} (${dx},${dy}) s=${size} fb=${String(fallback)} op[${k}] maxY`).toBeLessThan(size);
            }

            const isLightMask = rec.ops.map((op) => {
              const parsed = parseColorStyle(op.style);
              if (parsed === null) return false;
              return rgbLuminance(compositeRgbaOverRgb(parsed, hexToRgb(f1Base))) > f1BaseLum;
            });
            const audit = auditLightOverlaps(rec.ops, isLightMask, size, 128);
            expect(
              audit.hits,
              `${marker} (${dx},${dy}) s=${size} fb=${String(fallback)} zero light-on-light overlap (${String(audit.firstDesc)})`,
            ).toBe(0);
          }
        }
      }
    }
  });

  it('3. closes [WORLD-AUD-55.3] across ALL 5F x 6 rooms x ALL architectural bay pigments x 19 FGs x Normal + Machado P/D/T (L <= 0.022 < L(wallCap), minCR >= 4.5:1)', () => {
    const baySubstratesByFloor: Readonly<Record<FloorNumber, readonly (readonly [string, RgbColor])[]>> = {
      1: [
        ['floorBase', hexToRgb(FLOOR_THEMES[1].palette.floorBase)],
        ['floorWash', hexToRgb(FLOOR_THEMES[1].palette.floorWash)],
        ['brazierBorder', hexToRgb(COURTYARD_ARCHITECTURE_PIGMENTS.brazierBorder)],
        [
          'mossBorder+recess',
          compositeRgbaOverRgb(
            { ...hexToRgb(FLOOR_THEMES[1].palette.abyssBg), a: 0.44 },
            hexToRgb(COURTYARD_ARCHITECTURE_PIGMENTS.mossBorder),
          ),
        ],
      ],
      2: [
        ['floorBase', hexToRgb(FLOOR_THEMES[2].palette.floorBase)],
        ['floorWash', hexToRgb(FLOOR_THEMES[2].palette.floorWash)],
      ],
      3: [
        ['floorBase', hexToRgb(FLOOR_THEMES[3].palette.floorBase)],
        ['floorWash', hexToRgb(FLOOR_THEMES[3].palette.floorWash)],
        ['sandstoneSlab', hexToRgb(SEAL_COURT_ARCHITECTURE_PIGMENTS.sandstoneSlab)],
        ['verdigrisInlay', hexToRgb(SEAL_COURT_ARCHITECTURE_PIGMENTS.verdigrisInlay)],
        ['corridorSlate', hexToRgb(SEAL_COURT_ARCHITECTURE_PIGMENTS.corridorSlate)],
      ],
      4: [
        ['floorBase', hexToRgb(FLOOR_THEMES[4].palette.floorBase)],
        ['floorWash', hexToRgb(FLOOR_THEMES[4].palette.floorWash)],
        ['causewayStone', hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone)],
        ['sluiceBrass', hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass)],
        ['sumpSlate', hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.sumpSlate)],
      ],
      5: [
        ['floorBase', hexToRgb(FLOOR_THEMES[5].palette.floorBase)],
        ['floorWash', hexToRgb(FLOOR_THEMES[5].palette.floorWash)],
        ['sanctumSlate', hexToRgb(BELL_GALLERY_ARCHITECTURE_PIGMENTS.sanctumSlate)],
        ['bellGoldInlay', hexToRgb(BELL_GALLERY_ARCHITECTURE_PIGMENTS.bellGoldInlay)],
      ],
    };

    let globalMaxL = 0;
    let globalMinCR = Number.POSITIVE_INFINITY;
    let totalStacksChecked = 0;

    for (const floor of ALL_FLOORS) {
      const p = FLOOR_THEMES[floor].palette;
      const wallCapLum = relativeLuminance(p.wallCap);
      const floorBaseRgb = hexToRgb(p.floorBase);
      const floorBaseLum = relativeLuminance(p.floorBase);
      const floorWashRgb = hexToRgb(p.floorWash);
      const floorWashLum = relativeLuminance(p.floorWash);
      const all19Fg = getAll19Foregrounds(p.wallRimColor);
      const substrates = baySubstratesByFloor[floor];

      for (const marker of ALL_MARKERS) {
        const roles = captureCardinalRoles(floor, marker);
        const recessRgba = parseColorStyle(roles.recess);
        const grooveRgba = parseColorStyle(roles.groove);
        const primaryRgba = parseColorStyle(roles.primary);
        const secondaryRgba = parseColorStyle(roles.secondary);
        expect(grooveRgba, `F${floor} ${marker} groove`).not.toBeNull();
        expect(primaryRgba, `F${floor} ${marker} primary`).not.toBeNull();
        expect(secondaryRgba, `F${floor} ${marker} secondary`).not.toBeNull();
        if (grooveRgba === null || primaryRgba === null || secondaryRgba === null) {
          continue;
        }

        // Verify dark groove & readable light accent
        expect(rgbLuminance(compositeRgbaOverRgb(grooveRgba, floorWashRgb))).toBeLessThan(floorWashLum);
        expect(rgbLuminance(compositeRgbaOverRgb(primaryRgba, floorBaseRgb))).toBeGreaterThan(floorBaseLum);
        expect(rgbLuminance(compositeRgbaOverRgb(secondaryRgba, floorBaseRgb))).toBeGreaterThan(floorBaseLum);

        for (const [subName, subRgb] of substrates) {
          // Check bare primary/secondary over architectural bay pigment FIRST so [WORLD-AUD-55.3] breaches surface directly
          const bareSurfaces: readonly (readonly [string, RgbColor])[] = [
            [`F${floor} ${marker} primary over ${subName}`, compositeRgbaOverRgb(primaryRgba, subRgb)],
            [`F${floor} ${marker} secondary over ${subName}`, compositeRgbaOverRgb(secondaryRgba, subRgb)],
          ];
          for (const [label, compRgb] of bareSurfaces) {
            totalStacksChecked += 1;
            const compLum = rgbLuminance(compRgb);
            if (compLum > globalMaxL) globalMaxL = compLum;
            expect(compLum, `${label}: L=${compLum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
            expect(compLum, `${label}: L < wallCap (${wallCapLum.toFixed(5)})`).toBeLessThan(wallCapLum);
            for (const [fgName, fgHex] of all19Fg) {
              const fgRgb = hexToRgb(fgHex);
              const normalCr = lumContrastRatio(rgbLuminance(fgRgb), compLum);
              if (normalCr < globalMinCR) globalMinCR = normalCr;
              expect(normalCr, `${label} vs ${fgName} [Normal]`).toBeGreaterThanOrEqual(4.5);
              for (const [modeName, matrix] of CVD_MODES) {
                const modeCr = lumContrastRatio(
                  cvdLuminance(fgRgb, matrix),
                  cvdLuminance(compRgb, matrix),
                );
                if (modeCr < globalMinCR) globalMinCR = modeCr;
                expect(modeCr, `${label} vs ${fgName} [${modeName}]`).toBeGreaterThanOrEqual(4.5);
              }
            }
          }

          expect(recessRgba, `F${floor} ${marker} recess`).not.toBeNull();
          if (recessRgba === null) continue;
          const subRecess = compositeRgbaOverRgb(recessRgba, subRgb);
          const subGroove = compositeRgbaOverRgb(grooveRgba, subRgb);
          const subRecessGroove = compositeRgbaOverRgb(grooveRgba, subRecess);

          const surfaces: readonly (readonly [string, RgbColor])[] = [
            [`F${floor} ${marker} ${subName}+recess`, subRecess],
            [`F${floor} ${marker} ${subName}+groove`, subGroove],
            [`F${floor} ${marker} ${subName}+recess+groove`, subRecessGroove],
            [`F${floor} ${marker} primary over ${subName}+recess`, compositeRgbaOverRgb(primaryRgba, subRecess)],
            [`F${floor} ${marker} primary over ${subName}+groove`, compositeRgbaOverRgb(primaryRgba, subGroove)],
            [`F${floor} ${marker} primary over ${subName}+recess+groove`, compositeRgbaOverRgb(primaryRgba, subRecessGroove)],
            [`F${floor} ${marker} secondary over ${subName}+recess`, compositeRgbaOverRgb(secondaryRgba, subRecess)],
            [`F${floor} ${marker} secondary over ${subName}+groove`, compositeRgbaOverRgb(secondaryRgba, subGroove)],
            [`F${floor} ${marker} secondary over ${subName}+recess+groove`, compositeRgbaOverRgb(secondaryRgba, subRecessGroove)],
          ];

          for (const [label, compRgb] of surfaces) {
            totalStacksChecked += 1;
            const compLum = rgbLuminance(compRgb);
            if (compLum > globalMaxL) globalMaxL = compLum;

            expect(compLum, `${label}: L=${compLum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
            expect(compLum, `${label}: L < wallCap (${wallCapLum.toFixed(5)})`).toBeLessThan(wallCapLum);

            for (const [fgName, fgHex] of all19Fg) {
              const fgRgb = hexToRgb(fgHex);
              const normalCr = lumContrastRatio(rgbLuminance(fgRgb), compLum);
              if (normalCr < globalMinCR) globalMinCR = normalCr;
              expect(normalCr, `${label} vs ${fgName} [Normal]`).toBeGreaterThanOrEqual(4.5);

              for (const [modeName, matrix] of CVD_MODES) {
                const modeCr = lumContrastRatio(
                  cvdLuminance(fgRgb, matrix),
                  cvdLuminance(compRgb, matrix),
                );
                if (modeCr < globalMinCR) globalMinCR = modeCr;
                expect(modeCr, `${label} vs ${fgName} [${modeName}]`).toBeGreaterThanOrEqual(4.5);
              }
            }
          }
        }
      }
    }

    expect(totalStacksChecked).toBe((4 + 2 + 5 + 5 + 4) * 6 * 11);
    expect(globalMaxL).toBeLessThanOrEqual(0.022);
    expect(globalMinCR).toBeGreaterThanOrEqual(4.5);
  });

  it('4. delivers strong CIELAB DeltaE chromatic pop across 2F-5F over legacy faint inlays and keeps 3F sanctuary sapphire strictly separated from 3F verdigrisInlay', () => {
    for (const floor of FLOORS_2_TO_5) {
      const p = FLOOR_THEMES[floor].palette;
      const floorWashRgb = hexToRgb(p.floorWash);
      const legacyHexes: Readonly<Record<FramedSpecialRoomMarker, readonly [string, string]>> = {
        vault: [PALETTE.amberPrimary, p.wallTrimStrong],
        altar: [PALETTE.weaknessViolet, PALETTE.amberMuted],
        sanctuary: [PALETTE.jadeBright, p.accentMid],
        relic: [p.wallTrimStrong, p.accentBright],
        elite: [PALETTE.foeOchre, p.wallTrimStrong],
        boss: [PALETTE.dangerCoral, PALETTE.amberBright],
      };

      for (const marker of ALL_MARKERS) {
        const roles = captureCardinalRoles(floor, marker);
        const primaryRgba = parseColorStyle(roles.primary);
        const secondaryRgba = parseColorStyle(roles.secondary);
        expect(primaryRgba).not.toBeNull();
        expect(secondaryRgba).not.toBeNull();
        if (primaryRgba === null || secondaryRgba === null) continue;

        const newPrimaryDe = deltaE(compositeRgbaOverRgb(primaryRgba, floorWashRgb), floorWashRgb);
        const newSecondaryDe = deltaE(
          compositeRgbaOverRgb(secondaryRgba, floorWashRgb),
          floorWashRgb,
        );

        const [legacyPrimaryHex, legacySecondaryHex] = legacyHexes[marker];
        const [legacyPrimaryAlpha, legacySecondaryAlpha] = LEGACY_F2_TO_5_ALPHAS[floor][marker];
        const legacyPrimaryDe = deltaE(
          compositeRgbaOverRgb(
            { ...hexToRgb(legacyPrimaryHex), a: legacyPrimaryAlpha },
            floorWashRgb,
          ),
          floorWashRgb,
        );
        const legacySecondaryDe = deltaE(
          compositeRgbaOverRgb(
            { ...hexToRgb(legacySecondaryHex), a: legacySecondaryAlpha },
            floorWashRgb,
          ),
          floorWashRgb,
        );

        expect(
          newPrimaryDe,
          `F${floor} ${marker} primary DeltaE=${newPrimaryDe.toFixed(2)} >= 11.0 (legacy=${legacyPrimaryDe.toFixed(2)})`,
        ).toBeGreaterThanOrEqual(11.0);
        expect(
          newPrimaryDe / legacyPrimaryDe,
          `F${floor} ${marker} primary DeltaE lift=${(newPrimaryDe / legacyPrimaryDe).toFixed(2)}x >= 1.75x`,
        ).toBeGreaterThanOrEqual(1.75);
        expect(
          Math.max(newPrimaryDe, newSecondaryDe),
          `F${floor} ${marker} peak accent DeltaE >= 17.0`,
        ).toBeGreaterThanOrEqual(17.0);
        expect(
          newSecondaryDe,
          `F${floor} ${marker} secondary DeltaE=${newSecondaryDe.toFixed(2)} >= 7.9 (legacy=${legacySecondaryDe.toFixed(2)})`,
        ).toBeGreaterThanOrEqual(7.9);
        expect(
          newSecondaryDe / legacySecondaryDe,
          `F${floor} ${marker} secondary DeltaE lift=${(newSecondaryDe / legacySecondaryDe).toFixed(2)}x >= 1.15x`,
        ).toBeGreaterThanOrEqual(1.15);
      }
    }

    // 3F sanctuary royal sapphire/indigo (#072044 / #091E4E) clears >= 25deg hue separation from 3F verdigrisInlay (#062A31)
    const verdigrisHue = rgbToHue(hexToRgb(SEAL_COURT_ARCHITECTURE_PIGMENTS.verdigrisInlay));
    const sanct3PrimaryHue = rgbToHue(hexToRgb(SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[3].sanctuaryPrimary));
    const sanct3SecondaryHue = rgbToHue(hexToRgb(SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[3].sanctuarySecondary));
    expect(
      circularHueGap(sanct3PrimaryHue, verdigrisHue),
      '3F sanctuary primary royal sapphire clears >= 25deg from verdigrisInlay',
    ).toBeGreaterThanOrEqual(25);
    expect(
      circularHueGap(sanct3SecondaryHue, verdigrisHue),
      '3F sanctuary secondary royal indigo clears >= 30deg from verdigrisInlay',
    ).toBeGreaterThanOrEqual(30);
  });

  it('5. eliminates .xx5 centipixel drift across 16..64px (0,0 vs 137,513) and enforces zero static hygiene redlines & zero hot-path allocations', () => {
    const f1 = FLOOR_THEMES[1];
    for (let size = 16; size <= 64; size += 1) {
      for (const marker of ALL_MARKERS) {
        for (const [dx, dy] of ALL_OFFSETS) {
          const base = createLandmarkRecorder();
          const shifted = createLandmarkRecorder();
          drawSpecialRoomSurroundingInlay(base.ctx, f1, marker, dx, dy, 0, 0, size);
          drawSpecialRoomSurroundingInlay(shifted.ctx, f1, marker, dx, dy, 137, 513, size);

          expect(shifted.rawCoords.length).toBe(base.rawCoords.length);
          for (let i = 0; i < base.rawCoords.length; i += 1) {
            const b = base.rawCoords[i];
            const s = shifted.rawCoords[i];
            if (b === undefined || s === undefined) continue;
            const [tag, bx, by] = b;
            const [, sx, sy] = s;
            expect(
              isHalfCentipixel(bx),
              `${marker} (${dx},${dy}) @${size}px ${tag}[${i}] x=${bx.toFixed(6)} avoids .xx5 tie`,
            ).toBe(false);
            expect(
              isHalfCentipixel(by),
              `${marker} (${dx},${dy}) @${size}px ${tag}[${i}] y=${by.toFixed(6)} avoids .xx5 tie`,
            ).toBe(false);
            if (tag === 'arc:radius') {
              expect(Math.round(sx * 100)).toBe(Math.round(bx * 100));
              expect(Math.round(sy * 100)).toBe(Math.round(by * 100));
            } else {
              expect(Math.round(sx * 100), `${marker} (${dx},${dy}) @${size}px ${tag}[${i}] x shift`).toBe(
                Math.round(bx * 100) + 13700,
              );
              expect(Math.round(sy * 100), `${marker} (${dx},${dy}) @${size}px ${tag}[${i}] y shift`).toBe(
                Math.round(by * 100) + 51300,
              );
            }
          }
        }
      }
    }

    // Static source redlines across floorThemes.ts and this test file
    const bannedBlur = 'shadow' + 'Blur';
    const bannedAlpha = 'global' + 'Alpha';
    const bannedTsIgnore = '@' + 'ts-ignore';
    const bannedTsExpect = '@' + 'ts-expect-error';
    const bannedEslintDisable = 'eslint-' + 'disable';
    const postfixBangRe = new RegExp('[A-Za-z0-9_)\\]]' + '!(?!=)', 'g');
    const forbiddenTerms = [
      decodeCodes([112, 111, 107, 101, 109, 111, 110]),
      decodeCodes([112, 111, 107, 233, 109, 111, 110]),
      decodeCodes([112, 111, 107, 101]),
      decodeCodes([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
      decodeCodes([31934, 28789, 29699]),
      decodeCodes([22823, 24072, 29699]),
    ];

    for (const relPath of [
      'src/render/floorThemes.ts',
      'tests/world-special-room-landmarks.test.ts',
    ] as const) {
      const fullSrc = readFileSync(resolve(process.cwd(), relPath), 'utf8');
      const codeOnly = fullSrc
        .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
        .replace(/\/\/[^\n]*/g, '');

      expect(fullSrc.includes(bannedBlur), `${relPath}: 0 banned blur`).toBe(false);
      expect(fullSrc.includes(bannedAlpha), `${relPath}: 0 raw alpha token even in comments`).toBe(false);
      expect(fullSrc.includes(bannedTsIgnore), `${relPath}: 0 ts ignore`).toBe(false);
      expect(fullSrc.includes(bannedTsExpect), `${relPath}: 0 ts expect`).toBe(false);
      expect(fullSrc.includes(bannedEslintDisable), `${relPath}: 0 eslint disable`).toBe(false);
      expect(codeOnly.match(/:\s*any\b|\bas\s+any\b/g) ?? [], `${relPath}: 0 any`).toEqual([]);
      expect(codeOnly.match(postfixBangRe) ?? [], `${relPath}: 0 postfix !`).toEqual([]);

      const lower = fullSrc.toLowerCase();
      for (const term of forbiddenTerms) {
        expect(lower.includes(term), `${relPath}: 0 forbidden term`).toBe(false);
      }
    }

    // Hot-path zero-allocation & zero direct closePath/rect guard in drawSpecialRoomSurroundingInlay
    const themesSrc = readFileSync(resolve(process.cwd(), 'src/render/floorThemes.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
      .replace(/\/\/[^\n]*/g, '');
    const hotPathStart = themesSrc.indexOf('function isValidSpecialRoomFloorNumber(');
    expect(hotPathStart).toBeGreaterThan(-1);
    const hotPathCode = themesSrc.slice(hotPathStart);

    expect(hotPathCode.includes('withAlpha('), 'hot path: 0 withAlpha(').toBe(false);
    expect(hotPathCode.includes('rgba('), 'hot path: 0 rgba(').toBe(false);
    expect(hotPathCode.includes('new '), 'hot path: 0 new ').toBe(false);
    expect(hotPathCode.includes('=>'), 'hot path: 0 closures').toBe(false);
    expect(hotPathCode.includes('Array('), 'hot path: 0 Array(').toBe(false);
    expect(hotPathCode.includes('`'), 'hot path: 0 template literals').toBe(false);
    expect(hotPathCode.includes('.closePath('), 'hot path: 0 direct closePath(').toBe(false);
    expect(hotPathCode.includes('.rect('), 'hot path: 0 direct rect(').toBe(false);
  });

  it('6. [R1-P1/P2] underpins 1F sanctuary fallback r=0.42 tips with disjoint recess bands, cradles relic diamond, and fails closed on revoked Proxy ctx', () => {
    // [R1-P1] Minimal-canvas fallback (no ctx.fill / no ctx.arc) on all 4 corners of 1F sanctuary:
    // Every emitted primary-arc vertex must lie inside the union of disjoint s.recess fillRects.
    const f1 = FLOOR_THEMES[1];
    const sz = 48;
    const cornerOffsets: readonly (readonly [number, number])[] = [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ];
    for (const [dx, dy] of cornerOffsets) {
      const recessRects: { x0: number; y0: number; x1: number; y1: number }[] = [];
      const primaryPts: { x: number; y: number }[] = [];
      let curPath: { x: number; y: number }[] = [];
      let fillStyle = '';
      let strokeStyle = '';
      const fbCtx = {
        get fillStyle(): string {
          return fillStyle;
        },
        set fillStyle(v: string) {
          fillStyle = v;
        },
        get strokeStyle(): string {
          return strokeStyle;
        },
        set strokeStyle(v: string) {
          strokeStyle = v;
        },
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        save(): void {},
        restore(): void {},
        setLineDash(): void {},
        beginPath(): void {
          curPath = [];
        },
        moveTo(x: number, y: number): void {
          curPath.push({ x, y });
        },
        lineTo(x: number, y: number): void {
          curPath.push({ x, y });
        },
        stroke(): void {
          // Identify primary healing arc stroke (3rd stroke after groove; distinct color from groove)
          if (strokeStyle.includes('0, 46, 39')) {
            for (const pt of curPath) {
              primaryPts.push(pt);
            }
          }
        },
        fillRect(x: number, y: number, w: number, h: number): void {
          if (recessRects.length < 3 && !fillStyle.includes('0, 46, 39')) {
            recessRects.push({ x0: x, y0: y, x1: x + w, y1: y + h });
          }
        },
      } as unknown as CanvasRenderingContext2D;

      drawSpecialRoomSurroundingInlay(fbCtx, f1, 'sanctuary', dx, dy, 0, 0, sz);

      expect(recessRects.length, `1F sanctuary fallback (${dx},${dy}) emits 3 disjoint recess bands`).toBe(3);
      // Pairwise disjointness (zero double-composited dark bands)
      for (let i = 0; i < recessRects.length; i += 1) {
        const a = recessRects[i];
        if (a === undefined) continue;
        for (let j = i + 1; j < recessRects.length; j += 1) {
          const b = recessRects[j];
          if (b === undefined) continue;
          const overlapX = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
          const overlapY = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
          expect(
            overlapX > 1e-4 && overlapY > 1e-4,
            `1F sanctuary fallback (${dx},${dy}) recess rects [${i}] & [${j}] must be disjoint`,
          ).toBe(false);
        }
      }

      expect(primaryPts.length, `1F sanctuary fallback (${dx},${dy}) draws primary arc`).toBeGreaterThanOrEqual(5);
      for (const pt of primaryPts) {
        const covered = recessRects.some(
          (r) =>
            pt.x >= r.x0 - 1e-4 &&
            pt.x <= r.x1 + 1e-4 &&
            pt.y >= r.y0 - 1e-4 &&
            pt.y <= r.y1 + 1e-4,
        );
        expect(
          covered,
          `1F sanctuary fallback (${dx},${dy}) primary arc pt (${(pt.x / sz).toFixed(4)},${(pt.y / sz).toFixed(4)}) must be covered by s.recess`,
        ).toBe(true);
      }
    }

    // [R1-P2] Revoked Proxy ctx & throwing ctx getter fail closed with 0 throws
    const rev = Proxy.revocable<Record<string, unknown>>({}, {});
    rev.revoke();
    expect(() =>
      drawSpecialRoomSurroundingInlay(
        rev.proxy as unknown as CanvasRenderingContext2D,
        f1,
        'vault',
        0,
        -1,
        0,
        0,
        48,
      ),
    ).not.toThrow();

    const throwingCtx = new Proxy(
      {},
      {
        get(): unknown {
          throw new TypeError('hostile ctx getter');
        },
      },
    ) as unknown as CanvasRenderingContext2D;
    expect(() =>
      drawSpecialRoomSurroundingInlay(throwingCtx, f1, 'boss', -1, -1, 0, 0, 48),
    ).not.toThrow();
  });
});
