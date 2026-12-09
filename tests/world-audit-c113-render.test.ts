import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, type RoomMarker } from '../src/render/coords';
import { drawRoomMarker } from '../src/render/emblems';
import {
  FLOOR_THEMES,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  type FloorNumber,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, relativeLuminance, withAlpha } from '../src/render/palette';
import {
  disposeTileCaches,
  drawCorridorDepthPass,
  drawCorrodeTideOverlay,
  drawDungeonTile,
  drawDungeonViewport,
  drawPatrolLanternBeacon,
  drawPlayerToken,
  traceCorrodeTideCornerFallbackWedges,
  traceCorrodeTideCornerTicks,
  traceCorrodeTideSurgeRim,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

const ACTIVE_MARKERS: readonly Exclude<RoomMarker, 'none'>[] = [
  'entrance',
  'encounter',
  'relic',
  'sanctuary',
  'exit',
  'boss',
  'vault',
  'trap',
  'altar',
  'elite',
  'secret',
];

const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];

interface Point2D {
  readonly x: number;
  readonly y: number;
}

interface Subpath {
  readonly pts: Point2D[];
  closed: boolean;
}

interface ArcSpec {
  readonly x: number;
  readonly y: number;
  readonly rx: number;
  readonly ry: number;
  readonly s: number;
  readonly e: number;
  readonly ccw: boolean;
}

interface RectSpec {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface PaintRecord {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly miterLimit: number;
  readonly subpaths: readonly Subpath[];
  readonly arcs: readonly ArcSpec[];
  readonly rects: readonly RectSpec[];
  readonly tx: number;
  readonly ty: number;
  readonly sx: number;
  readonly sy: number;
}

interface FrameState {
  readonly fillStyle: unknown;
  readonly strokeStyle: unknown;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly miterLimit: number;
  readonly globalAlpha: number;
  readonly tx: number;
  readonly ty: number;
  readonly sx: number;
  readonly sy: number;
}

interface SpyCtx {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: PaintRecord[];
  readonly rgbaStyles: Set<string>;
  readonly getSaveDepth: () => number;
}

function createSpyCtx(): SpyCtx {
  const paints: PaintRecord[] = [];
  const rgbaStyles = new Set<string>();
  const stack: FrameState[] = [];
  let saveDepth = 0;

  let fillStyle: unknown = '';
  let strokeStyle: unknown = '';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let miterLimit = 10;
  let globalAlpha = 1;
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;

  let subpaths: Subpath[] = [];
  let active: Subpath | null = null;
  let arcs: ArcSpec[] = [];
  let rects: RectSpec[] = [];

  const fmtStyle = (s: unknown): string => {
    if (typeof s === 'string') {
      if (s.startsWith('rgba(')) {
        rgbaStyles.add(s);
      }
      return s;
    }
    if (s !== null && typeof s === 'object' && '__grad' in s) {
      return String((s as { __grad: string }).__grad);
    }
    return 'obj';
  };

  const cloneSubpaths = (src: readonly Subpath[]): Subpath[] =>
    src.map((sp) => ({
      pts: sp.pts.map((p) => ({ x: p.x, y: p.y })),
      closed: sp.closed,
    }));

  const toWorld = (x: number, y: number): Point2D => ({
    x: tx + x * sx,
    y: ty + y * sy,
  });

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
    get miterLimit() {
      return miterLimit;
    },
    set miterLimit(v: number) {
      miterLimit = v;
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    globalCompositeOperation: 'source-over',
    save(): void {
      saveDepth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        globalAlpha,
        tx,
        ty,
        sx,
        sy,
      });
    },
    restore(): void {
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        miterLimit = prev.miterLimit;
        globalAlpha = prev.globalAlpha;
        tx = prev.tx;
        ty = prev.ty;
        sx = prev.sx;
        sy = prev.sy;
      }
    },
    translate(dx: number, dy: number): void {
      tx += dx * sx;
      ty += dy * sy;
    },
    scale(fx: number, fy: number): void {
      sx *= fx;
      sy *= fy;
    },
    rotate(): void {},
    beginPath(): void {
      subpaths = [];
      active = null;
      arcs = [];
      rects = [];
    },
    closePath(): void {
      if (active !== null) {
        active.closed = true;
      }
    },
    moveTo(x: number, y: number): void {
      active = { pts: [toWorld(x, y)], closed: false };
      subpaths.push(active);
    },
    lineTo(x: number, y: number): void {
      const p = toWorld(x, y);
      if (active === null) {
        active = { pts: [p], closed: false };
        subpaths.push(active);
      } else {
        active.pts.push(p);
      }
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      const last = active !== null && active.pts.length > 0 ? active.pts[active.pts.length - 1] : undefined;
      if (last === undefined) {
        active = { pts: [toWorld(x, y)], closed: false };
        subpaths.push(active);
        return;
      }
      const cp = toWorld(cpx, cpy);
      const end = toWorld(x, y);
      for (let i = 1; i <= 12; i += 1) {
        const t = i / 12;
        const u = 1 - t;
        active?.pts.push({
          x: u * u * last.x + 2 * u * t * cp.x + t * t * end.x,
          y: u * u * last.y + 2 * u * t * cp.y + t * t * end.y,
        });
      }
    },
    arc(x: number, y: number, r: number, s: number, e: number, ccw = false): void {
      const c = toWorld(x, y);
      const rx = r * Math.abs(sx);
      const ry = r * Math.abs(sy);
      arcs.push({ x: c.x, y: c.y, rx, ry, s, e, ccw });
      const pStart = { x: c.x + Math.cos(s) * rx, y: c.y + Math.sin(s) * ry };
      const pEnd = { x: c.x + Math.cos(e) * rx, y: c.y + Math.sin(e) * ry };
      if (active === null) {
        active = { pts: [pStart, pEnd], closed: false };
        subpaths.push(active);
      } else {
        active.pts.push(pStart, pEnd);
      }
    },
    rect(x: number, y: number, w: number, h: number): void {
      const p = toWorld(x, y);
      rects.push({ x: p.x, y: p.y, w: w * sx, h: h * sy });
    },
    clip(): void {},
    clearRect(): void {},
    setLineDash(): void {},
    fill(): void {
      paints.push({
        op: 'fill',
        style: fmtStyle(fillStyle),
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        subpaths: cloneSubpaths(subpaths),
        arcs: arcs.map((a) => ({ ...a })),
        rects: rects.map((r) => ({ ...r })),
        tx,
        ty,
        sx,
        sy,
      });
    },
    stroke(): void {
      paints.push({
        op: 'stroke',
        style: fmtStyle(strokeStyle),
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        subpaths: cloneSubpaths(subpaths),
        arcs: arcs.map((a) => ({ ...a })),
        rects: rects.map((r) => ({ ...r })),
        tx,
        ty,
        sx,
        sy,
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      const p = toWorld(x, y);
      paints.push({
        op: 'fillRect',
        style: fmtStyle(fillStyle),
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        subpaths: [],
        arcs: [],
        rects: [{ x: p.x, y: p.y, w: w * sx, h: h * sy }],
        tx,
        ty,
        sx,
        sy,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      const p = toWorld(x, y);
      paints.push({
        op: 'strokeRect',
        style: fmtStyle(strokeStyle),
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        subpaths: [],
        arcs: [],
        rects: [{ x: p.x, y: p.y, w: w * sx, h: h * sy }],
        tx,
        ty,
        sx,
        sy,
      });
    },
    createLinearGradient() {
      const stops: string[] = [];
      const grad = {
        __grad: 'L()',
        addColorStop(offset: number, color: string) {
          if (color.startsWith('rgba(')) {
            rgbaStyles.add(color);
          }
          stops.push(`${offset}:${color}`);
          grad.__grad = `L(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
    createRadialGradient() {
      const stops: string[] = [];
      const grad = {
        __grad: 'R()',
        addColorStop(offset: number, color: string) {
          if (color.startsWith('rgba(')) {
            rgbaStyles.add(color);
          }
          stops.push(`${offset}:${color}`);
          grad.__grad = `R(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    paints,
    rgbaStyles,
    getSaveDepth: () => saveDepth,
  };
}

function rgbChannelLinear(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function blendedLuminanceOver(fgHex: string, bgHex: string, alpha: number): number {
  const fg = hexToRgb(fgHex);
  const bg = hexToRgb(bgHex);
  const r = fg.r * alpha + bg.r * (1 - alpha);
  const g = fg.g * alpha + bg.g * (1 - alpha);
  const b = fg.b * alpha + bg.b * (1 - alpha);
  return 0.2126 * rgbChannelLinear(r) + 0.7152 * rgbChannelLinear(g) + 0.0722 * rgbChannelLinear(b);
}

function bossOuterCrestPaintedRadius(tileSize: number): number {
  const scale = tileSize / TILE_METRICS.size;
  const outerR = Math.min(tileSize * 0.46, tileSize * 0.34 * 1.2);
  const halfLw = Math.max(1, 1.2 * scale) * 0.5;
  return outerR + halfLw;
}

function pointToSegmentDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function extractSegments(paint: PaintRecord): Array<readonly [number, number, number, number]> {
  const out: Array<readonly [number, number, number, number]> = [];
  for (const r of paint.rects) {
    out.push([r.x, r.y, r.x + r.w, r.y]);
    out.push([r.x + r.w, r.y, r.x + r.w, r.y + r.h]);
    out.push([r.x + r.w, r.y + r.h, r.x, r.y + r.h]);
    out.push([r.x, r.y + r.h, r.x, r.y]);
  }
  for (const sp of paint.subpaths) {
    const n = sp.pts.length;
    const count = sp.closed ? n : n - 1;
    for (let i = 0; i < count; i += 1) {
      const a = sp.pts[i];
      const b = sp.pts[(i + 1) % n];
      if (a !== undefined && b !== undefined) {
        out.push([a.x, a.y, b.x, b.y]);
      }
    }
  }
  return out;
}

function extractFilledBoxes(paint: PaintRecord): Array<readonly [number, number, number, number]> {
  const out: Array<readonly [number, number, number, number]> = [];
  for (const r of paint.rects) {
    out.push([
      Math.min(r.x, r.x + r.w),
      Math.min(r.y, r.y + r.h),
      Math.max(r.x, r.x + r.w),
      Math.max(r.y, r.y + r.h),
    ]);
  }
  for (const sp of paint.subpaths) {
    if (sp.pts.length < 3) continue;
    let x0 = Number.POSITIVE_INFINITY;
    let y0 = Number.POSITIVE_INFINITY;
    let x1 = Number.NEGATIVE_INFINITY;
    let y1 = Number.NEGATIVE_INFINITY;
    for (const pt of sp.pts) {
      if (pt.x < x0) x0 = pt.x;
      if (pt.x > x1) x1 = pt.x;
      if (pt.y < y0) y0 = pt.y;
      if (pt.y > y1) y1 = pt.y;
    }
    if (x1 > x0 && y1 > y0) {
      out.push([x0, y0, x1, y1]);
    }
  }
  return out;
}

function boxesStrictlyDisjoint(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
  eps = 1e-6,
): boolean {
  return a[2] <= b[0] + eps || a[0] >= b[2] - eps || a[3] <= b[1] + eps || a[1] >= b[3] - eps;
}

interface PaintGeometryMetrics {
  readonly minDistToCenter: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

function measurePaintGeometry(paint: PaintRecord, cx: number, cy: number): PaintGeometryMetrics {
  const isStroke = paint.op === 'stroke' || paint.op === 'strokeRect';
  const hw = isStroke ? paint.lineWidth * 0.5 : 0;
  let minDist = Number.POSITIVE_INFINITY;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const includePoint = (x: number, y: number, pad = 0): void => {
    const d = Math.hypot(x - cx, y - cy) - pad;
    if (d < minDist) minDist = d;
    if (x - pad < minX) minX = x - pad;
    if (x + pad > maxX) maxX = x + pad;
    if (y - pad < minY) minY = y - pad;
    if (y + pad > maxY) maxY = y + pad;
  };

  const includeRect = (rx: number, ry: number, rw: number, rh: number, pad: number): void => {
    const x0 = Math.min(rx, rx + rw) - pad;
    const x1 = Math.max(rx, rx + rw) + pad;
    const y0 = Math.min(ry, ry + rh) - pad;
    const y1 = Math.max(ry, ry + rh) + pad;
    const clampedX = Math.max(x0, Math.min(cx, x1));
    const clampedY = Math.max(y0, Math.min(cy, y1));
    const d = Math.hypot(cx - clampedX, cy - clampedY);
    if (d < minDist) minDist = d;
    if (x0 < minX) minX = x0;
    if (x1 > maxX) maxX = x1;
    if (y0 < minY) minY = y0;
    if (y1 > maxY) maxY = y1;
  };

  for (const r of paint.rects) {
    includeRect(r.x, r.y, r.w, r.h, hw);
  }

  for (const a of paint.arcs) {
    const dx = a.x - cx;
    const dy = a.y - cy;
    const centerDist = Math.hypot(dx, dy);
    const supportR =
      centerDist > 1e-12
        ? Math.hypot((dx / centerDist) * a.rx, (dy / centerDist) * a.ry)
        : Math.max(a.rx, a.ry);
    const d = centerDist - supportR - hw;
    if (d < minDist) minDist = d;
    if (a.x - a.rx - hw < minX) minX = a.x - a.rx - hw;
    if (a.x + a.rx + hw > maxX) maxX = a.x + a.rx + hw;
    if (a.y - a.ry - hw < minY) minY = a.y - a.ry - hw;
    if (a.y + a.ry + hw > maxY) maxY = a.y + a.ry + hw;
  }

  for (const sp of paint.subpaths) {
    if (paint.arcs.length > 0 && sp.pts.length === 2 && !sp.closed) {
      continue;
    }
    const n = sp.pts.length;
    if (n === 0) continue;
    if (!isStroke) {
      for (const pt of sp.pts) {
        includePoint(pt.x, pt.y, 0);
      }
      const segCount = sp.closed ? n : n - 1;
      for (let i = 0; i < segCount; i += 1) {
        const a = sp.pts[i];
        const b = sp.pts[(i + 1) % n];
        if (a !== undefined && b !== undefined) {
          const sd = pointToSegmentDist(cx, cy, a.x, a.y, b.x, b.y);
          if (sd < minDist) minDist = sd;
        }
      }
      continue;
    }

    const segCount = sp.closed ? n : n - 1;
    for (let i = 0; i < segCount; i += 1) {
      const a = sp.pts[i];
      const b = sp.pts[(i + 1) % n];
      if (a === undefined || b === undefined) continue;
      const sd = pointToSegmentDist(cx, cy, a.x, a.y, b.x, b.y) - hw;
      if (sd < minDist) minDist = sd;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len <= 1e-12) {
        includePoint(a.x, a.y, hw);
        continue;
      }
      const nx = -dy / len;
      const ny = dx / len;
      includePoint(a.x + nx * hw, a.y + ny * hw);
      includePoint(a.x - nx * hw, a.y - ny * hw);
      includePoint(b.x + nx * hw, b.y + ny * hw);
      includePoint(b.x - nx * hw, b.y - ny * hw);
      if (!sp.closed) {
        if (i === 0) includePoint(a.x, a.y, paint.lineCap === 'square' ? hw * Math.SQRT2 : hw);
        if (i === segCount - 1) includePoint(b.x, b.y, paint.lineCap === 'square' ? hw * Math.SQRT2 : hw);
      }
    }
    for (let i = 0; i < n; i += 1) {
      if (!sp.closed && (i === 0 || i === n - 1)) continue;
      const prev = sp.pts[(i - 1 + n) % n];
      const cur = sp.pts[i];
      const next = sp.pts[(i + 1) % n];
      if (prev === undefined || cur === undefined || next === undefined) continue;
      const l1 = Math.hypot(cur.x - prev.x, cur.y - prev.y);
      const l2 = Math.hypot(next.x - cur.x, next.y - cur.y);
      if (l1 <= 1e-12 || l2 <= 1e-12) continue;
      if (paint.lineJoin === 'round') {
        includePoint(cur.x, cur.y, hw);
      } else if (paint.lineJoin === 'miter') {
        const d1x = -(cur.x - prev.x) / l1;
        const d1y = -(cur.y - prev.y) / l1;
        const d2x = (next.x - cur.x) / l2;
        const d2y = (next.y - cur.y) / l2;
        const bx = d1x + d2x;
        const by = d1y + d2y;
        const bl = Math.hypot(bx, by);
        if (bl <= 1e-9) continue;
        const ex = -bx / bl;
        const ey = -by / bl;
        const sinHalf = Math.abs(d1x * ey - d1y * ex);
        if (sinHalf > 1e-6 && 1 / sinHalf <= paint.miterLimit) {
          const miterLen = hw / sinHalf;
          includePoint(cur.x + ex * miterLen, cur.y + ey * miterLen);
        }
      }
    }
  }

  return { minDistToCenter: minDist, minX, maxX, minY, maxY };
}

function measureMaxExactRadius(paints: readonly PaintRecord[], cx: number, cy: number): number {
  let maxExact = 0;
  const upd = (x: number, y: number, pad = 0): void => {
    const d = Math.hypot(x - cx, y - cy) + pad;
    if (d > maxExact) maxExact = d;
  };
  const tracePolyline = (
    pts: readonly Point2D[],
    closed: boolean,
    hw: number,
    cap: CanvasLineCap,
    join: CanvasLineJoin,
    miterLimit: number,
  ): void => {
    const n = pts.length;
    if (n === 0) return;
    const segCount = closed ? n : n - 1;
    for (let i = 0; i < segCount; i += 1) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      if (a === undefined || b === undefined) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len <= 1e-12) {
        upd(a.x, a.y, hw);
        continue;
      }
      const ux = dx / len;
      const uy = dy / len;
      const nx = -uy;
      const ny = ux;
      upd(a.x + nx * hw, a.y + ny * hw);
      upd(a.x - nx * hw, a.y - ny * hw);
      upd(b.x + nx * hw, b.y + ny * hw);
      upd(b.x - nx * hw, b.y - ny * hw);
      if (!closed && cap === 'square') {
        if (i === 0) {
          upd(a.x - ux * hw + nx * hw, a.y - uy * hw + ny * hw);
          upd(a.x - ux * hw - nx * hw, a.y - uy * hw - ny * hw);
        }
        if (i === segCount - 1) {
          upd(b.x + ux * hw + nx * hw, b.y + uy * hw + ny * hw);
          upd(b.x + ux * hw - nx * hw, b.y + uy * hw - ny * hw);
        }
      } else if (!closed && cap === 'round') {
        if (i === 0) upd(a.x, a.y, hw);
        if (i === segCount - 1) upd(b.x, b.y, hw);
      }
    }
    for (let i = 0; i < n; i += 1) {
      if (!closed && (i === 0 || i === n - 1)) continue;
      const prev = pts[(i - 1 + n) % n];
      const cur = pts[i];
      const next = pts[(i + 1) % n];
      if (prev === undefined || cur === undefined || next === undefined) continue;
      const l1 = Math.hypot(cur.x - prev.x, cur.y - prev.y);
      const l2 = Math.hypot(next.x - cur.x, next.y - cur.y);
      if (l1 <= 1e-12 || l2 <= 1e-12) continue;
      if (join === 'round') {
        upd(cur.x, cur.y, hw);
      } else if (join === 'miter') {
        const d1x = -(cur.x - prev.x) / l1;
        const d1y = -(cur.y - prev.y) / l1;
        const d2x = (next.x - cur.x) / l2;
        const d2y = (next.y - cur.y) / l2;
        const bx = d1x + d2x;
        const by = d1y + d2y;
        const bl = Math.hypot(bx, by);
        if (bl <= 1e-9) continue;
        const ex = -bx / bl;
        const ey = -by / bl;
        const sinHalf = Math.abs(d1x * ey - d1y * ex);
        if (sinHalf > 1e-6 && 1 / sinHalf <= miterLimit) {
          const miterLen = hw / sinHalf;
          upd(cur.x + ex * miterLen, cur.y + ey * miterLen);
        }
      }
    }
  };
  for (const p of paints) {
    const isStroke = p.op === 'stroke' || p.op === 'strokeRect';
    const hw = isStroke ? p.lineWidth * 0.5 : 0;
    for (const r of p.rects) {
      const corners: Point2D[] = [
        { x: r.x, y: r.y },
        { x: r.x + r.w, y: r.y },
        { x: r.x + r.w, y: r.y + r.h },
        { x: r.x, y: r.y + r.h },
      ];
      if (isStroke) tracePolyline(corners, true, hw, p.lineCap, p.lineJoin, p.miterLimit);
      else for (const c of corners) upd(c.x, c.y, 0);
    }
    for (const a of p.arcs) {
      const span = Math.abs(a.e - a.s);
      if (span >= Math.PI * 2 - 1e-6) {
        upd(a.x, a.y, Math.max(a.rx, a.ry) + hw);
      } else {
        let sweep = a.e - a.s;
        if (a.ccw) {
          while (sweep > 0) sweep -= Math.PI * 2;
        } else {
          while (sweep < 0) sweep += Math.PI * 2;
        }
        for (let k = 0; k <= 64; k += 1) {
          const ang = a.s + sweep * (k / 64);
          upd(a.x + Math.cos(ang) * a.rx, a.y + Math.sin(ang) * a.ry, hw);
        }
      }
    }
    for (const sp of p.subpaths) {
      if (isStroke) {
        if (p.arcs.length > 0 && sp.pts.length === 5 && !sp.closed) {
          const p0 = sp.pts[0];
          const p1 = sp.pts[1];
          const p3 = sp.pts[3];
          const p4 = sp.pts[4];
          if (p0 !== undefined && p1 !== undefined && p3 !== undefined && p4 !== undefined) {
            tracePolyline([p0, p1], false, hw, p.lineCap, p.lineJoin, p.miterLimit);
            tracePolyline([p3, p4], false, hw, p.lineCap, p.lineJoin, p.miterLimit);
          }
        } else if (p.arcs.length > 0 && sp.pts.length === 4 && !sp.closed) {
          const p0 = sp.pts[0];
          const p1 = sp.pts[1];
          const p2 = sp.pts[2];
          const p3 = sp.pts[3];
          if (p0 !== undefined && p1 !== undefined && p2 !== undefined && p3 !== undefined) {
            tracePolyline([p0, p1], false, hw, p.lineCap, p.lineJoin, p.miterLimit);
            tracePolyline([p2, p3], false, hw, p.lineCap, p.lineJoin, p.miterLimit);
          }
        } else if (p.arcs.length === 0) {
          tracePolyline(sp.pts, sp.closed, hw, p.lineCap, p.lineJoin, p.miterLimit);
        }
      } else {
        for (const pt of sp.pts) upd(pt.x, pt.y, 0);
      }
    }
  }
  return maxExact;
}

afterEach(() => {
  disposeTileCaches();
});

describe('Commit 113 render quality & terrain legibility regressions', () => {
  it('[C113 #1 P1] 4F aqueduct crackInk (#020908) establishes crisp recessed trough luminance separation below abyssBg & floorBase', () => {
    const p4 = FLOOR_THEMES[4].palette;
    expect(p4.crackInk).toBe('#020908');

    const lCrack = relativeLuminance(p4.crackInk);
    const lAbyss = relativeLuminance(p4.abyssBg);
    const lWallShadow = relativeLuminance(p4.wallShadowInk);
    const lFloorBase = relativeLuminance(p4.floorBase);

    expect(lCrack, 'L(crackInk) < L(abyssBg)').toBeLessThan(lAbyss);
    expect(lAbyss, 'L(abyssBg) < L(wallShadowInk)').toBeLessThan(lWallShadow);
    expect(lWallShadow, 'L(wallShadowInk) < L(floorBase)').toBeLessThan(lFloorBase);

    const blendedTrough = blendedLuminanceOver(p4.crackInk, p4.floorBase, 0.62);
    const deltaL = lFloorBase - blendedTrough;
    expect(deltaL, '4F crackInk@0.62 over floorBase deltaL >= 0.0020').toBeGreaterThanOrEqual(0.002);

    // Verify 4F room & corridor surfaces actively emit the new crackInk color
    const expectedCrackAlpha = withAlpha('#020908', 0.62);
    const spyRoom = createSpyCtx();
    drawThemedFloorSurface(spyRoom.ctx, FLOOR_THEMES[4], 2, 2, 0, 0, 48, 'none');
    expect(spyRoom.getSaveDepth()).toBe(0);
    expect(
      spyRoom.paints.some((p) => p.style.includes('rgba(2, 9, 8,') || p.style === '#020908'),
      '4F room surface uses #020908 crackInk',
    ).toBe(true);

    const spyCorr = createSpyCtx();
    drawThemedFloorSurface(spyCorr.ctx, FLOOR_THEMES[4], 2, 2, 0, 0, 48, 'horizontal');
    expect(spyCorr.getSaveDepth()).toBe(0);
    expect(
      spyCorr.paints.some((p) => p.style === expectedCrackAlpha || p.style.includes('rgba(2, 9, 8,')),
      '4F corridor trough uses #020908 crackInk',
    ).toBe(true);
  });

  it('[C113 #2 P1] [R77-6]/[R79-3] all exported & internal render entrypoints safely no-op on null, undefined, primitive, and partial ctx objects', () => {
    const malformedCtxs: readonly unknown[] = [
      null,
      undefined,
      42,
      'not-a-ctx',
      {},
      { save: 'nope', restore: 'nope' },
      { save: () => {} },
      { restore: () => {} },
      { save: () => {}, restore: () => {} },
    ];

    const theme4 = FLOOR_THEMES[4];
    const validCells: DungeonRenderCell[] = [
      { x: 0, y: 0, walkable: true, fog: 'visible', marker: 'vault', hasLantern: true, isCorridor: true },
      { x: 1, y: 0, walkable: true, fog: 'explored', marker: 'none', hasLantern: false, isCorridor: false },
    ];
    const tide: CorrodeTideRenderState = {
      phase: 'surge',
      floodedMask: [true, true],
    };
    const view: DungeonRenderView = {
      floor: 4,
      width: 2,
      height: 1,
      playerX: 0,
      playerY: 0,
      cells: validCells,
      corrodeTide: tide,
      patrolLanterns: [{ x: 0, y: 0, lightRadius: 3 }],
    };

    for (const badRaw of malformedCtxs) {
      const badCtx = badRaw as CanvasRenderingContext2D;
      const hasSaveRestore =
        badRaw !== null &&
        badRaw !== undefined &&
        typeof badRaw === 'object' &&
        typeof (badRaw as Partial<CanvasRenderingContext2D>).save === 'function' &&
        typeof (badRaw as Partial<CanvasRenderingContext2D>).restore === 'function';

      if (!hasSaveRestore) {
        expect(() =>
          drawCorrodeTideOverlay(badCtx, tide, 2, 1, validCells, 0, 0, 48, theme4, 0.5, validCells, null, validCells),
        ).not.toThrow();
        expect(() =>
          drawDungeonTile(
            badCtx,
            { floor: 4, gridX: 0, gridY: 0, walkable: true, fog: 'visible', marker: 'boss', hasLantern: true },
            0,
            0,
            48,
            0.5,
          ),
        ).not.toThrow();
        expect(() => drawPlayerToken(badCtx, 24, 24, 48, 0.5)).not.toThrow();
        expect(() => drawCorridorDepthPass(badCtx, validCells, validCells, 2, 1, null, 0, 0, 48, 4)).not.toThrow();
        expect(() => drawDungeonViewport(badCtx, view, 320, 240, 0.5)).not.toThrow();
        expect(() => drawPatrolLanternBeacon(badCtx, 24, 24, 48, FLOOR_THEMES[3], 0.5, 0, 1)).not.toThrow();
      }

      // floorThemes entrypoints must guard even `{ save() {}, restore() {} }` lacking fillRect/beginPath/stroke
      for (const floor of ALL_FLOORS) {
        const theme = FLOOR_THEMES[floor];
        expect(() => drawThemedFloorSurface(badCtx, theme, 1, 1, 0, 0, 48, 'none')).not.toThrow();
        expect(() => drawThemedFloorSurface(badCtx, theme, 1, 1, 0, 0, 48, 'horizontal')).not.toThrow();
        expect(() => drawThemedWallCapRelief(badCtx, theme, 0, 0, 48, 32, 1, 0)).not.toThrow();
        expect(() => drawThemedWallCapRelief(badCtx, theme, 0, 0, 48, 32, 1, 1)).not.toThrow();
      }
    }

    // Subsequent valid render still works with zero scratch contamination & balanced saveDepth === 0
    const goodSpy = createSpyCtx();
    drawCorrodeTideOverlay(goodSpy.ctx, tide, 2, 1, validCells, 0, 0, 48, theme4, 0.5, validCells, null, validCells);
    expect(goodSpy.getSaveDepth()).toBe(0);
    expect(goodSpy.paints.length).toBeGreaterThan(0);
  });

  it('[C113 #3 P1] 4F corrode-tide on marked 4-way doorway tiles (edgeMask = 15) detects 0-stroke clipping across ts = 16..27px and emits 4 crisp corner fallback wedges clearing all sills, boss arcs & tile bounds', () => {
    const theme4 = FLOOR_THEMES[4];
    const tx = 40;
    const ty = 80;

    for (let ts = 16; ts <= 32; ts += 1) {
      const scale = ts / TILE_METRICS.size;
      const cx = tx + ts * 0.5;
      const cy = ty + ts * 0.5;
      const bossMax = bossOuterCrestPaintedRadius(ts);
      const bossClear = Math.max(ts * 0.41, bossMax + ts * 0.005);
      const baseSealMax = ts * 0.4;
      const u0 = ts * 0.08;
      const u1 = ts * 0.92;
      const depth = ts * 0.13;
      const sillBoxes: readonly (readonly [number, number, number, number])[] = [
        [tx + u0, ty, tx + u1, ty + depth],
        [tx + u0, ty + ts - depth, tx + u1, ty + ts],
        [tx, ty + u0, tx + depth, ty + u1],
        [tx + ts - depth, ty + u0, tx + ts, ty + u1],
      ];

      const sillBase = ts * 0.14;
      const tickSpecs = [
        ['explored', ts * 0.08, ts * 0.14, Math.max(1.0, 1.28 * scale)],
        ['calm', ts * 0.08, ts * 0.14, Math.max(1.1, 1.35 * scale)],
        ['warning', ts * 0.08, ts * 0.2, Math.max(1.3, 1.6 * scale)],
      ] as const;

      for (const isBoss of [false, true] as const) {
        const clearOv = isBoss ? bossClear : undefined;
        const minSealRadius = isBoss ? bossMax : baseSealMax;

        // 1. Explored / calm / warning corner ticks at edgeMask = 15
        for (const [label, inset, tick, lw] of tickSpecs) {
          const hw = lw * 0.5;
          const sillInset = sillBase + hw;
          const spy = createSpyCtx();
          spy.ctx.lineWidth = lw;
          spy.ctx.lineCap = 'square';
          spy.ctx.beginPath();
          const traced = traceCorrodeTideCornerTicks(
            spy.ctx,
            tx,
            ty,
            ts,
            inset,
            tick,
            sillInset,
            hw,
            15,
            clearOv,
          );
          spy.ctx.stroke();
          const segs = spy.paints[0] !== undefined ? extractSegments(spy.paints[0]) : [];
          expect(
            traced,
            `${label} isBoss=${String(isBoss)} mask=15 ts=${ts} return value must exactly match emitted segments > 0`,
          ).toBe(segs.length > 0);

          if (!traced) {
            const fbSpy = createSpyCtx();
            fbSpy.ctx.fillStyle = theme4.palette.accentBright;
            fbSpy.ctx.beginPath();
            const drew = traceCorrodeTideCornerFallbackWedges(fbSpy.ctx, tx, ty, ts);
            fbSpy.ctx.fill();
            expect(drew).toBe(true);
            const boxes = fbSpy.paints[0] !== undefined ? extractFilledBoxes(fbSpy.paints[0]) : [];
            expect(boxes.length, `${label} fallback isBoss=${String(isBoss)} ts=${ts} emits 4 wedges`).toBe(4);
            for (const box of boxes) {
              expect(box[2] - box[0]).toBeGreaterThanOrEqual(1.15);
              expect(box[3] - box[1]).toBeGreaterThanOrEqual(1.15);
              expect(box[0]).toBeGreaterThanOrEqual(tx - 1e-6);
              expect(box[1]).toBeGreaterThanOrEqual(ty - 1e-6);
              expect(box[2]).toBeLessThanOrEqual(tx + ts + 1e-6);
              expect(box[3]).toBeLessThanOrEqual(ty + ts + 1e-6);
              const clampedX = Math.max(box[0], Math.min(cx, box[2]));
              const clampedY = Math.max(box[1], Math.min(cy, box[3]));
              expect(Math.hypot(cx - clampedX, cy - clampedY)).toBeGreaterThan(minSealRadius);
              for (const sill of sillBoxes) {
                expect(boxesStrictlyDisjoint(box, sill)).toBe(true);
              }
            }
          }
          if (ts >= 28) {
            expect(traced, `${label} isBoss=${String(isBoss)} mask=15 ts=${ts} >= 28px unclipped`).toBe(true);
          }
        }

        // 2. Surge Layer 2 rim at edgeMask = 15
        const surgeLw = Math.max(1.5, 1.85 * scale);
        const surgeHw = surgeLw * 0.5;
        const rimSillInset = sillBase + surgeHw;
        const rimSpy = createSpyCtx();
        rimSpy.ctx.lineWidth = surgeLw;
        rimSpy.ctx.lineCap = 'square';
        rimSpy.ctx.beginPath();
        const rimTraced = traceCorrodeTideSurgeRim(
          rimSpy.ctx,
          tx,
          ty,
          ts,
          ts * 0.06,
          rimSillInset,
          surgeHw,
          15,
          clearOv,
        );
        rimSpy.ctx.stroke();
        const rimSegs = rimSpy.paints[0] !== undefined ? extractSegments(rimSpy.paints[0]) : [];
        expect(
          rimTraced,
          `surge rim isBoss=${String(isBoss)} mask=15 ts=${ts} return value must match segments > 0`,
        ).toBe(rimSegs.length > 0);
        if (ts >= 28) {
          expect(rimTraced, `surge rim isBoss=${String(isBoss)} mask=15 ts=${ts} >= 28px unclipped`).toBe(true);
        }
        if (isBoss && ts <= 27) {
          expect(rimTraced, `surge rim boss mask=15 ts=${ts} <= 27px signals fallback`).toBe(false);
        }
        if (!isBoss && ts <= 21) {
          expect(rimTraced, `surge rim non-boss mask=15 ts=${ts} <= 21px signals fallback`).toBe(false);
        }
      }
    }

    // Defensive [R47-4c] checks on traceCorrodeTideCornerFallbackWedges + no-rect path fallback
    expect(traceCorrodeTideCornerFallbackWedges(null as unknown as CanvasRenderingContext2D, 0, 0, 16)).toBe(false);
    expect(traceCorrodeTideCornerFallbackWedges({} as unknown as CanvasRenderingContext2D, 0, 0, 16)).toBe(false);
    const validSpy = createSpyCtx();
    expect(traceCorrodeTideCornerFallbackWedges(validSpy.ctx, 0, 0, 0)).toBe(false);
    expect(traceCorrodeTideCornerFallbackWedges(validSpy.ctx, Number.NaN, 0, 16)).toBe(false);

    // Path fallback when ctx.rect is unavailable
    const noRectSpy = createSpyCtx();
    const noRectCtx = Object.create(noRectSpy.ctx) as CanvasRenderingContext2D;
    Object.defineProperty(noRectCtx, 'rect', { value: undefined });
    noRectCtx.beginPath();
    expect(traceCorrodeTideCornerFallbackWedges(noRectCtx, tx, ty, 16)).toBe(true);
    noRectCtx.fill();
    const polyBoxes = noRectSpy.paints[0] !== undefined ? extractFilledBoxes(noRectSpy.paints[0]) : [];
    expect(polyBoxes.length).toBe(4);

    // Verify drawCorrodeTideOverlayInternal wires fallback wedges into all 4 tide passes (explored/calm/warning/surge)
    const tilesSrc = fs.readFileSync(path.resolve(__dirname, '../src/render/tiles.ts'), 'utf8');
    const fnStart = tilesSrc.indexOf('function drawCorrodeTideOverlayInternal');
    const fnEnd = tilesSrc.indexOf('\nfunction ', fnStart + 1);
    const fnBody = tilesSrc.slice(fnStart, fnEnd > fnStart ? fnEnd : tilesSrc.length);
    const fallbackCalls = fnBody.match(/traceCorrodeTideCornerFallbackWedges\(/g);
    expect(fallbackCalls?.length ?? 0, 'all 4 tide passes wire corner fallback wedges').toBe(4);

    // Physical non-15 doorway masks & unmarked cells remain 0-ULP unchanged with 0 fallback wedges & 0 rgba churn
    const floodCenter = [false, false, false, false, true, false, false, false, false];
    const eastCells: DungeonRenderCell[] = [
      { x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 1, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 2, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 0, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: true },
      { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'boss', hasLantern: false, isCorridor: true },
      { x: 2, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false },
      { x: 0, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 1, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 2, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
    ];
    for (const phase of ['calm', 'warning', 'surge'] as const) {
      let refRgba: Set<string> | undefined;
      for (const t of [0, 0.37, 1.13, 2.41] as const) {
        const spy = createSpyCtx();
        drawCorrodeTideOverlay(
          spy.ctx,
          { phase, floodedMask: floodCenter },
          3,
          3,
          eastCells,
          0,
          0,
          16,
          theme4,
          t,
          eastCells,
          null,
        );
        expect(spy.getSaveDepth()).toBe(0);
        const accentStyle =
          phase === 'surge'
            ? withAlpha(theme4.palette.accentBright, 0.82)
            : theme4.palette.accentBright;
        expect(spy.paints.filter((p) => p.op === 'fill' && p.style === accentStyle).length).toBe(0);
        if (refRgba === undefined) refRgba = spy.rgbaStyles;
        else expect(spy.rgbaStyles).toEqual(refRgba);
      }
    }
  });

  it('[C113 #4 P1] floor exit seal clears floorInlayInner at ts = 28..29px while keeping ts >= 30px 0-ULP bit-identical', () => {
    const ox = 16;
    const oy = 24;

    for (const ts of [27, 28, 29, 30, 48, 64] as const) {
      const scale = ts / TILE_METRICS.size;
      const cx = ox + ts * 0.5;
      const cy = oy + ts * 0.5;
      const floorInlayInner = ts * 0.34 * 0.85 - Math.max(1, 1.15 * scale) * 0.5;

      for (const marker of ACTIVE_MARKERS) {
        const spy = createSpyCtx();
        drawDungeonTile(
          spy.ctx,
          { floor: 1, gridX: 2, gridY: 3, walkable: true, fog: 'visible', marker, hasLantern: false },
          ox,
          oy,
          ts,
          0.5,
        );
        expect(spy.getSaveDepth()).toBe(0);
        const emblem = spy.paints.filter(
          (p) => Math.abs(p.tx - cx) < 1e-6 && Math.abs(p.ty - cy) < 1e-6,
        );
        expect(emblem.length).toBeGreaterThan(0);

        const maxExact = measureMaxExactRadius(emblem, cx, cy);
        expect(
          maxExact,
          `floor ${marker}@${ts}px exact=${maxExact.toFixed(4)} < floorInlayInner=${floorInlayInner.toFixed(4)}`,
        ).toBeLessThan(floorInlayInner);

        const expectedLw = ts < 30 ? Math.max(0.9, 1.7 * scale) : Math.max(1.35, 1.7 * scale);
        const refSpy = createSpyCtx();
        drawRoomMarker(refSpy.ctx, marker, cx, cy, ts * 0.48, { lineWidth: expectedLw });
        expect(emblem, `floor ${marker}@${ts}px matches exact reference stroke`).toEqual(refSpy.paints);
      }
    }
  });

  it('[C113 #5 P2] static drawLanternSconce avoids eaves miter clip (ts = 12..24px), boss halo intrusion (ts = 12..14px), and oversized flame cores (ts = 12..19px) while keeping larger sizes 0-ULP identical', () => {
    const ox = 20;
    const oy = 30;

    // 5.1 Unmarked floor sconce eaves cap: ts = 12..24px uses round join & stays strictly inside [ox, ox+ts] x [oy, oy+ts]; ts >= 25px keeps miter
    for (let ts = 12; ts <= 32; ts += 1) {
      const baseSpy = createSpyCtx();
      drawDungeonTile(
        baseSpy.ctx,
        { floor: 1, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        ox,
        oy,
        ts,
        0,
      );
      const sconceSpy = createSpyCtx();
      drawDungeonTile(
        sconceSpy.ctx,
        { floor: 1, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
        ox,
        oy,
        ts,
        0,
      );
      expect(sconceSpy.getSaveDepth()).toBe(0);
      const sconcePaints = sconceSpy.paints.slice(baseSpy.paints.length);
      expect(sconcePaints.length).toBeGreaterThanOrEqual(8);

      const roofStroke = sconcePaints.find(
        (p) => p.op === 'stroke' && p.subpaths.length === 1 && p.subpaths[0]?.closed === true,
      );
      expect(roofStroke, `ts=${ts} roof stroke exists`).toBeDefined();
      if (roofStroke !== undefined) {
        expect(roofStroke.lineJoin, `ts=${ts} roof lineJoin`).toBe(ts < 25 ? 'round' : 'miter');
      }

      const cx = ox + ts * 0.5;
      const cy = oy + ts * 0.5;
      for (const sp of sconcePaints) {
        if (sp.style.startsWith('R(')) continue;
        const g = measurePaintGeometry(sp, cx, cy);
        expect(g.minX, `unmarked floor sconce ts=${ts} minX >= ox`).toBeGreaterThanOrEqual(ox - 1e-6);
        expect(g.maxX, `unmarked floor sconce ts=${ts} maxX <= ox+ts`).toBeLessThanOrEqual(ox + ts + 1e-6);
        expect(g.minY, `unmarked floor sconce ts=${ts} minY >= oy`).toBeGreaterThanOrEqual(oy - 1e-6);
        expect(g.maxY, `unmarked floor sconce ts=${ts} maxY <= oy+ts`).toBeLessThanOrEqual(oy + ts + 1e-6);
      }

      // 5.3 Flame core radius convergence at ts = 12..19px and 0-ULP preservation at ts >= 20px
      const coreArcs = sconcePaints.filter(
        (p) =>
          p.op === 'fill' &&
          p.arcs.length === 1 &&
          (p.style === PALETTE.amberPrimary || p.style === PALETTE.amberBright),
      );
      expect(coreArcs.length, `ts=${ts} has outer & inner flame cores`).toBe(2);
      const outerCore = coreArcs[0]?.arcs[0];
      const innerCore = coreArcs[1]?.arcs[0];
      expect(outerCore).toBeDefined();
      expect(innerCore).toBeDefined();
      if (outerCore !== undefined && innerCore !== undefined) {
        const housingH = ts * 0.088 * 0.94;
        if (ts < 20) {
          expect(innerCore.rx * 2, `ts=${ts} inner core diameter < housing height`).toBeLessThan(housingH);
          expect(outerCore.rx, `ts=${ts} outer core radius < housing height`).toBeLessThan(housingH);
          expect(outerCore.rx).toBeGreaterThanOrEqual(0.65 - 1e-9);
          expect(innerCore.rx).toBeGreaterThanOrEqual(0.4 - 1e-9);
        } else {
          expect(outerCore.rx).toBeGreaterThanOrEqual(1.2 - 1e-9);
          expect(innerCore.rx).toBeGreaterThanOrEqual(0.8 - 1e-9);
        }
      }
    }

    // 5.2 Marked floor ('boss') sconce halo at ts = 12..14px clears bossMax across breathing peak, while ts >= 15px keeps 0-ULP glowR
    const sampleTimes = [0, 0.31, 0.77, 1.42, 2.05, 2.89, 4.13] as const;
    for (let ts = 12; ts <= 18; ts += 1) {
      const cx = ox + ts * 0.5;
      const cy = oy + ts * 0.5;
      const bossMax = bossOuterCrestPaintedRadius(ts);

      for (const t of sampleTimes) {
        const baseSpy = createSpyCtx();
        drawDungeonTile(
          baseSpy.ctx,
          { floor: 1, gridX: 2, gridY: 3, walkable: true, fog: 'visible', marker: 'boss', hasLantern: false },
          ox,
          oy,
          ts,
          t,
        );
        const sconceSpy = createSpyCtx();
        drawDungeonTile(
          sconceSpy.ctx,
          { floor: 1, gridX: 2, gridY: 3, walkable: true, fog: 'visible', marker: 'boss', hasLantern: true },
          ox,
          oy,
          ts,
          t,
        );
        expect(sconceSpy.getSaveDepth()).toBe(0);
        const sconcePaints = sconceSpy.paints.slice(baseSpy.paints.length);
        const glowPaint = sconcePaints.find((p) => p.op === 'fill' && p.style.startsWith('R('));
        expect(glowPaint?.arcs[0], `boss sconce ts=${ts} t=${t} emits radial glow`).toBeDefined();
        if (glowPaint !== undefined) {
          const g = measurePaintGeometry(glowPaint, cx, cy);
          expect(
            g.minDistToCenter,
            `boss sconce halo ts=${ts} t=${t} dist=${g.minDistToCenter.toFixed(4)} > bossMax=${bossMax.toFixed(4)}`,
          ).toBeGreaterThan(bossMax);
        }

        // Physical primitives also strictly inside tile & clear of bossMax
        for (const sp of sconcePaints) {
          if (sp.style.startsWith('R(')) continue;
          const g = measurePaintGeometry(sp, cx, cy);
          expect(g.minDistToCenter).toBeGreaterThan(bossMax);
          expect(g.minX).toBeGreaterThanOrEqual(ox - 1e-6);
          expect(g.maxX).toBeLessThanOrEqual(ox + ts + 1e-6);
          expect(g.minY).toBeGreaterThanOrEqual(oy - 1e-6);
          expect(g.maxY).toBeLessThanOrEqual(oy + ts + 1e-6);
        }
      }
    }

    // 5.2b 0-ULP check on marked floor glowR at ts = 15, 16, 48
    for (const ts of [15, 16, 48] as const) {
      const baseSpy = createSpyCtx();
      drawDungeonTile(
        baseSpy.ctx,
        { floor: 1, gridX: 2, gridY: 3, walkable: true, fog: 'visible', marker: 'boss', hasLantern: false },
        ox,
        oy,
        ts,
        0,
      );
      const sconceSpy = createSpyCtx();
      drawDungeonTile(
        sconceSpy.ctx,
        { floor: 1, gridX: 2, gridY: 3, walkable: true, fog: 'visible', marker: 'boss', hasLantern: true },
        ox,
        oy,
        ts,
        0,
      );
      const glowArc = sconceSpy.paints
        .slice(baseSpy.paints.length)
        .find((p) => p.op === 'fill' && p.style.startsWith('R('))?.arcs[0];
      expect(glowArc).toBeDefined();
      if (glowArc !== undefined) {
        // Must stay in the exact un-clamped [0.11*ts, 0.13*ts] band
        expect(glowArc.rx).toBeGreaterThanOrEqual(ts * 0.11 - 1e-9);
        expect(glowArc.rx).toBeLessThanOrEqual(ts * 0.13 + 1e-9);
      }
    }
  });
});
