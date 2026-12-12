import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, type RoomMarker } from '../src/render/coords';
import { drawRoomMarker } from '../src/render/emblems';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import { PALETTE, withAlpha } from '../src/render/palette';
import {
  disposeTileCaches,
  drawCorrodeTideOverlay,
  drawDungeonTile,
  drawPatrolLanternBeacon,
  traceCorrodeTideCornerTicks,
  traceCorrodeTideSurgeRim,
  type DungeonRenderCell,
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
    translate(x: number, y: number): void {
      tx += x * sx;
      ty += y * sy;
    },
    scale(x: number, y: number): void {
      sx *= x;
      sy *= y;
    },
    rotate(): void {},
    setLineDash(): void {},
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
      const sp: Subpath = { pts: [toWorld(x, y)], closed: false };
      subpaths.push(sp);
      active = sp;
    },
    lineTo(x: number, y: number): void {
      const pt = toWorld(x, y);
      if (active === null) {
        const sp: Subpath = { pts: [pt], closed: false };
        subpaths.push(sp);
        active = sp;
      } else {
        active.pts.push(pt);
      }
    },
    quadraticCurveTo(_cpx: number, _cpy: number, x: number, y: number): void {
      const pt = toWorld(x, y);
      if (active !== null) {
        active.pts.push(pt);
      }
    },
    bezierCurveTo(_cp1x: number, _cp1y: number, _cp2x: number, _cp2y: number, x: number, y: number): void {
      const pt = toWorld(x, y);
      if (active !== null) {
        active.pts.push(pt);
      }
    },
    arc(x: number, y: number, r: number, s: number, e: number, ccw = false): void {
      const center = toWorld(x, y);
      arcs.push({
        x: center.x,
        y: center.y,
        rx: r * Math.abs(sx),
        ry: r * Math.abs(sy),
        s,
        e,
        ccw,
      });
      const endPt = toWorld(x + Math.cos(e) * r, y + Math.sin(e) * r);
      const startPt = toWorld(x + Math.cos(s) * r, y + Math.sin(s) * r);
      if (active === null) {
        const sp: Subpath = { pts: [startPt, endPt], closed: false };
        subpaths.push(sp);
        active = sp;
      } else {
        active.pts.push(startPt, endPt);
      }
    },
    rect(x: number, y: number, w: number, h: number): void {
      const tl = toWorld(x, y);
      rects.push({ x: tl.x, y: tl.y, w: w * sx, h: h * sy });
      active = null;
    },
    clip(): void {},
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
        arcs: [...arcs],
        rects: [...rects],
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
        arcs: [...arcs],
        rects: [...rects],
        tx,
        ty,
        sx,
        sy,
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      const tl = toWorld(x, y);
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
        rects: [{ x: tl.x, y: tl.y, w: w * sx, h: h * sy }],
        tx,
        ty,
        sx,
        sy,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      const tl = toWorld(x, y);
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
        rects: [{ x: tl.x, y: tl.y, w: w * sx, h: h * sy }],
        tx,
        ty,
        sx,
        sy,
      });
    },
    clearRect(): void {},
    createLinearGradient() {
      const stops: string[] = [];
      return {
        get __grad() {
          return `L(${stops.join(',')})`;
        },
        addColorStop(o: number, c: string) {
          if (c.startsWith('rgba(')) rgbaStyles.add(c);
          stops.push(`${o}:${c}`);
        },
      };
    },
    createRadialGradient() {
      const stops: string[] = [];
      return {
        get __grad() {
          return `R(${stops.join(',')})`;
        },
        addColorStop(o: number, c: string) {
          if (c.startsWith('rgba(')) rgbaStyles.add(c);
          stops.push(`${o}:${c}`);
        },
      };
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    paints,
    rgbaStyles,
    getSaveDepth: () => saveDepth,
  };
}

function measureMaxRadiusFromPoint(
  paints: readonly PaintRecord[],
  cx: number,
  cy: number,
): { readonly maxNaive: number; readonly maxExact: number } {
  let maxNaive = 0;
  let maxExact = 0;

  const updateBoth = (x: number, y: number, pad: number): void => {
    const d = Math.hypot(x - cx, y - cy) + pad;
    if (d > maxNaive) maxNaive = d;
    if (d > maxExact) maxExact = d;
  };
  const updateExact = (x: number, y: number): void => {
    const d = Math.hypot(x - cx, y - cy);
    if (d > maxExact) maxExact = d;
  };

  const addCapEnds = (
    a: Point2D,
    b: Point2D,
    hw: number,
    cap: CanvasLineCap,
    includeStart: boolean,
    includeEnd: boolean,
  ): void => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len <= 1e-12) {
      updateBoth(a.x, a.y, hw);
      return;
    }
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    const ends: Array<readonly [Point2D, number]> = [];
    if (includeStart) ends.push([a, -1]);
    if (includeEnd) ends.push([b, 1]);
    for (const [pt, dir] of ends) {
      if (cap === 'round') {
        const d = Math.hypot(pt.x - cx, pt.y - cy) + hw;
        if (d > maxExact) maxExact = d;
      } else if (cap === 'butt') {
        updateExact(pt.x + nx * hw, pt.y + ny * hw);
        updateExact(pt.x - nx * hw, pt.y - ny * hw);
      } else {
        const ex = pt.x + dir * ux * hw;
        const ey = pt.y + dir * uy * hw;
        updateExact(ex + nx * hw, ey + ny * hw);
        updateExact(ex - nx * hw, ey - ny * hw);
      }
    }
  };

  const measureStrokedPolyline = (
    pts: readonly Point2D[],
    closed: boolean,
    hw: number,
    cap: CanvasLineCap,
    join: CanvasLineJoin,
    miterLimit: number,
  ): void => {
    const n = pts.length;
    if (n === 0) return;
    for (const p of pts) {
      const d = Math.hypot(p.x - cx, p.y - cy) + hw;
      if (d > maxNaive) maxNaive = d;
    }
    if (n === 1) {
      const p0 = pts[0];
      if (p0 !== undefined) updateBoth(p0.x, p0.y, hw);
      return;
    }
    const segCount = closed ? n : n - 1;
    for (let i = 0; i < segCount; i += 1) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      if (a === undefined || b === undefined) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len <= 1e-12) continue;
      const nx = -dy / len;
      const ny = dx / len;
      updateExact(a.x + nx * hw, a.y + ny * hw);
      updateExact(a.x - nx * hw, a.y - ny * hw);
      updateExact(b.x + nx * hw, b.y + ny * hw);
      updateExact(b.x - nx * hw, b.y - ny * hw);
      if (!closed) {
        addCapEnds(a, b, hw, cap, i === 0, i === segCount - 1);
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
        const d = Math.hypot(cur.x - cx, cur.y - cy) + hw;
        if (d > maxExact) maxExact = d;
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
          updateExact(cur.x + ex * miterLen, cur.y + ey * miterLen);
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
      if (isStroke) {
        measureStrokedPolyline(corners, true, hw, p.lineCap, p.lineJoin, p.miterLimit);
      } else {
        for (const c of corners) updateBoth(c.x, c.y, 0);
      }
    }
    for (const a of p.arcs) {
      const span = Math.abs(a.e - a.s);
      if (span >= Math.PI * 2 - 1e-6) {
        updateBoth(a.x, a.y, Math.max(a.rx, a.ry) + hw);
      } else {
        let sweep = a.e - a.s;
        if (a.ccw) {
          while (sweep > 0) sweep -= Math.PI * 2;
        } else {
          while (sweep < 0) sweep += Math.PI * 2;
        }
        const steps = 64;
        for (let k = 0; k <= steps; k += 1) {
          const ang = a.s + sweep * (k / steps);
          updateBoth(a.x + Math.cos(ang) * a.rx, a.y + Math.sin(ang) * a.ry, hw);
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
            measureStrokedPolyline([p0, p1], false, hw, p.lineCap, p.lineJoin, p.miterLimit);
            measureStrokedPolyline([p3, p4], false, hw, p.lineCap, p.lineJoin, p.miterLimit);
          }
        } else if (p.arcs.length > 0 && sp.pts.length === 4 && !sp.closed) {
          const p0 = sp.pts[0];
          const p1 = sp.pts[1];
          const p2 = sp.pts[2];
          const p3 = sp.pts[3];
          if (p0 !== undefined && p1 !== undefined && p2 !== undefined && p3 !== undefined) {
            measureStrokedPolyline([p0, p1], false, hw, p.lineCap, p.lineJoin, p.miterLimit);
            measureStrokedPolyline([p2, p3], false, hw, p.lineCap, p.lineJoin, p.miterLimit);
          }
        } else if (p.arcs.length === 0) {
          measureStrokedPolyline(sp.pts, sp.closed, hw, p.lineCap, p.lineJoin, p.miterLimit);
        }
      } else {
        for (const pt of sp.pts) updateBoth(pt.x, pt.y, 0);
      }
    }
  }
  return { maxNaive, maxExact };
}

function pointToSegmentDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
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
      // Arc-only subpath already handled via paint.arcs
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

function bossOuterCrestPaintedRadius(tileSize: number): number {
  const scale = tileSize / TILE_METRICS.size;
  const outerR = Math.min(tileSize * 0.46, tileSize * 0.34 * 1.2);
  const halfLw = Math.max(1, 1.2 * scale) * 0.5;
  return outerR + halfLw;
}

function floorGrooveOuterRadius(tileSize: number): number {
  const scale = tileSize / TILE_METRICS.size;
  return tileSize * 0.34 + Math.max(1.4, 2.0 * scale) * 0.5;
}

afterEach(() => {
  disposeTileCaches();
});

describe('Audit 957f (#4/#5/#6) + 9e86 (#5) render quality regressions', () => {
  it('[957f #4 P1] floor & wall room seals clear inlayInner for ALL 11 markers across ts = 12..64px while keeping ts >= 16px 0-ULP bit-identical', () => {
    const ox = 12;
    const oy = 18;

    for (let ts = 12; ts <= 64; ts += 1) {
      const scale = ts / TILE_METRICS.size;
      const floorCx = ox + ts * 0.5;
      const floorCy = oy + ts * 0.5;
      const ringR = ts * 0.34;
      const floorInlayInner = ringR * 0.85 - Math.max(1, 1.15 * scale) * 0.5;

      const wallCx = ox + ts * 0.5;
      const wallCy = oy + ts * 0.3;
      const wallR = ts * 0.21;
      const wallInlayInner = wallR * 0.9 - Math.max(0.7, 1.05 * scale) * 0.5;

      for (const marker of ACTIVE_MARKERS) {
        // Floor seal
        const fSpy = createSpyCtx();
        drawDungeonTile(
          fSpy.ctx,
          { floor: 1, gridX: 2, gridY: 3, walkable: true, fog: 'visible', marker, hasLantern: false },
          ox,
          oy,
          ts,
          0.5,
        );
        expect(fSpy.getSaveDepth()).toBe(0);
        const fEmblem = fSpy.paints.filter(
          (p) => Math.abs(p.tx - floorCx) < 1e-6 && Math.abs(p.ty - floorCy) < 1e-6,
        );
        expect(fEmblem.length, `floor ${marker}@${ts}px emits emblem`).toBeGreaterThan(0);
        const fExt = measureMaxRadiusFromPoint(fEmblem, floorCx, floorCy);
        expect(
          fExt.maxNaive,
          `floor ${marker}@${ts}px naive=${fExt.maxNaive.toFixed(3)} < inlayInner=${floorInlayInner.toFixed(3)}`,
        ).toBeLessThan(floorInlayInner);
        expect(
          fExt.maxExact,
          `floor ${marker}@${ts}px exact=${fExt.maxExact.toFixed(3)} < inlayInner=${floorInlayInner.toFixed(3)}`,
        ).toBeLessThan(floorInlayInner);

        // >= 16px floor 0-ULP bit-identity check (relaxed < 30px stroke floor keeps ts >= 30px 0-ULP identical)
        if (ts === 16 || ts === 20 || ts === 24 || ts === 28 || ts === 30 || ts === 48) {
          const rawF = ts * 0.48;
          const refF = createSpyCtx();
          drawRoomMarker(refF.ctx, marker, floorCx, floorCy, rawF < 12 ? ts * 0.35 : rawF, {
            lineWidth: ts < 30 ? Math.max(0.9, 1.7 * scale) : Math.max(1.35, 1.7 * scale),
          });
          expect(fEmblem, `floor ${marker}@${ts}px must stay 0-ULP bit-identical`).toEqual(refF.paints);
        }

        // Wall seal
        const wSpy = createSpyCtx();
        drawDungeonTile(
          wSpy.ctx,
          { floor: 2, gridX: 1, gridY: 1, walkable: false, fog: 'visible', marker, hasLantern: false },
          ox,
          oy,
          ts,
          0.5,
        );
        expect(wSpy.getSaveDepth()).toBe(0);
        const wEmblem = wSpy.paints.filter(
          (p) => Math.abs(p.tx - wallCx) < 1e-6 && Math.abs(p.ty - wallCy) < 1e-6,
        );
        expect(wEmblem.length, `wall ${marker}@${ts}px emits emblem`).toBeGreaterThan(0);
        const wExt = measureMaxRadiusFromPoint(wEmblem, wallCx, wallCy);
        expect(
          wExt.maxNaive,
          `wall ${marker}@${ts}px naive=${wExt.maxNaive.toFixed(3)} < inlayInner=${wallInlayInner.toFixed(3)}`,
        ).toBeLessThan(wallInlayInner);
        expect(
          wExt.maxExact,
          `wall ${marker}@${ts}px exact=${wExt.maxExact.toFixed(3)} < inlayInner=${wallInlayInner.toFixed(3)}`,
        ).toBeLessThan(wallInlayInner);

        // >= 16px wall 0-ULP bit-identity check
        if (ts === 16 || ts === 19 || ts === 20 || ts === 32 || ts === 48) {
          const rawW = wallR * 1.48;
          const isCW = rawW < 12;
          const refW = createSpyCtx();
          drawRoomMarker(
            refW.ctx,
            marker,
            wallCx,
            wallCy,
            isCW ? (ts < 20 ? wallR * 0.98 : wallR * 1.1) : rawW,
            {
              lineWidth: isCW ? Math.max(0.85, 1.4 * scale) : Math.max(1.0, 1.4 * scale),
            },
          );
          expect(wEmblem, `wall ${marker}@${ts}px must stay 0-ULP bit-identical`).toEqual(refW.paints);
        }
      }
    }

    // [R47-4c] non-finite / zero / negative sizes remain safe no-ops
    for (const badSize of [0, -12, Number.NaN, Number.POSITIVE_INFINITY] as const) {
      for (const walkable of [true, false] as const) {
        const spy = createSpyCtx();
        expect(() =>
          drawDungeonTile(
            spy.ctx,
            { floor: 1, gridX: 0, gridY: 0, walkable, fog: 'visible', marker: 'vault', hasLantern: false },
            0,
            0,
            badSize,
            0,
          ),
        ).not.toThrow();
        expect(spy.getSaveDepth()).toBe(0);
        expect(spy.paints.length).toBe(0);
      }
    }
  });

  it('[957f #5 P1] 4F corrode-tide clearRadiusOverride === 0 disables center-seal clipping so 4-way doorway (edgeMask = 15) emits crisp L2 surge rims & ticks across ts = 16..64px', () => {
    const tx = 40;
    const ty = 80;

    for (let ts = 16; ts <= 64; ts += 1) {
      const scale = ts / TILE_METRICS.size;
      const sillBase = ts * 0.14;
      const sillBand = ts * 0.13;

      // Explored / calm / warning ticks with edgeMask = 15 & clearRadiusOverride = 0
      const tickSpecs = [
        ['explored', ts * 0.08, ts * 0.14, Math.max(1.0, 1.28 * scale)],
        ['calm', ts * 0.08, ts * 0.14, Math.max(1.1, 1.35 * scale)],
        ['warning', ts * 0.08, ts * 0.2, Math.max(1.3, 1.6 * scale)],
      ] as const;

      for (const [label, inset, tick, lw] of tickSpecs) {
        const hw = lw * 0.5;
        const sillInset = sillBase + hw;
        const spy = createSpyCtx();
        spy.ctx.lineWidth = lw;
        spy.ctx.lineCap = 'square';
        spy.ctx.beginPath();
        traceCorrodeTideCornerTicks(spy.ctx, tx, ty, ts, inset, tick, sillInset, hw, 15, 0);
        spy.ctx.stroke();
        const paint = spy.paints[0];
        const segs = paint !== undefined ? extractSegments(paint) : [];
        expect(segs.length, `${label} mask=15 override=0 ts=${ts} must emit 8 tick segments`).toBe(8);
        for (const seg of segs) {
          expect(Math.hypot(seg[2] - seg[0], seg[3] - seg[1])).toBeGreaterThan(0);
          expect(Math.min(seg[0], seg[2]) - hw).toBeGreaterThan(tx + sillBand - 1e-6);
          expect(Math.max(seg[0], seg[2]) + hw).toBeLessThan(tx + ts - sillBand + 1e-6);
          expect(Math.min(seg[1], seg[3]) - hw).toBeGreaterThan(ty + sillBand - 1e-6);
          expect(Math.max(seg[1], seg[3]) + hw).toBeLessThan(ty + ts - sillBand + 1e-6);
        }
      }

      // Surge Layer 2 rim with edgeMask = 15 & clearRadiusOverride = 0
      const surgeLw = Math.max(1.5, 1.85 * scale);
      const surgeHw = surgeLw * 0.5;
      const rimSillInset = sillBase + surgeHw;
      const rimSpy = createSpyCtx();
      rimSpy.ctx.lineWidth = surgeLw;
      rimSpy.ctx.lineCap = 'square';
      rimSpy.ctx.beginPath();
      traceCorrodeTideSurgeRim(rimSpy.ctx, tx, ty, ts, ts * 0.06, rimSillInset, surgeHw, 15, 0);
      rimSpy.ctx.stroke();
      const rimPaint = rimSpy.paints[0];
      const rimSegs = rimPaint !== undefined ? extractSegments(rimPaint) : [];
      expect(rimSegs.length, `surge rim mask=15 override=0 ts=${ts} must emit 4 full edges`).toBe(4);
      for (const seg of rimSegs) {
        expect(Math.hypot(seg[2] - seg[0], seg[3] - seg[1])).toBeGreaterThan(0);
        expect(Math.min(seg[0], seg[2]) - surgeHw).toBeGreaterThan(tx + sillBand - 1e-6);
        expect(Math.max(seg[0], seg[2]) + surgeHw).toBeLessThan(tx + ts - sillBand + 1e-6);
        expect(Math.min(seg[1], seg[3]) - surgeHw).toBeGreaterThan(ty + sillBand - 1e-6);
        expect(Math.max(seg[1], seg[3]) + surgeHw).toBeLessThan(ty + ts - sillBand + 1e-6);
      }
    }

    // Positive clearRadiusOverride < baseClearRadius still clamps up to baseClearRadius (backward-compatible),
    // while undefined uses baseClearRadius and negative/non-finite remains a no-op.
    const baseTick = createSpyCtx();
    baseTick.ctx.beginPath();
    traceCorrodeTideCornerTicks(baseTick.ctx, 0, 0, 48, 3.84, 9.6, 8.6, 0.8, 3);
    baseTick.ctx.stroke();
    const smallPosTick = createSpyCtx();
    smallPosTick.ctx.beginPath();
    traceCorrodeTideCornerTicks(smallPosTick.ctx, 0, 0, 48, 3.84, 9.6, 8.6, 0.8, 3, 1);
    smallPosTick.ctx.stroke();
    expect(smallPosTick.paints).toEqual(baseTick.paints);

    const baseRim = createSpyCtx();
    baseRim.ctx.beginPath();
    traceCorrodeTideSurgeRim(baseRim.ctx, 0, 0, 48, 2.88, 7.645, 0.925, 3);
    baseRim.ctx.stroke();
    const smallPosRim = createSpyCtx();
    smallPosRim.ctx.beginPath();
    traceCorrodeTideSurgeRim(smallPosRim.ctx, 0, 0, 48, 2.88, 7.645, 0.925, 3, 1);
    smallPosRim.ctx.stroke();
    expect(smallPosRim.paints).toEqual(baseRim.paints);

    // Marked edgeMask < 15 drawCorrodeTideOverlay remains 0-ULP bit-identical to default helper traces,
    // while unmarked edgeMask < 15 disables center-seal clipping (unbroken solid doorway rim per [WORLD-AUD-11.2]).
    const theme4 = FLOOR_THEMES[4];
    const floodCenter = [false, false, false, false, true, false, false, false, false];
    const buildSingleDoorwayGrid = (centerMarker: DungeonRenderCell['marker']): DungeonRenderCell[] => [
      { x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 1, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 2, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 0, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: true },
      { x: 1, y: 1, walkable: true, fog: 'visible', marker: centerMarker, hasLantern: false, isCorridor: true },
      { x: 2, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false },
      { x: 0, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 1, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 2, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
    ];
    const sHw = Math.max(1.5, 1.85 * (20 / 48)) * 0.5;
    for (const [centerMarker, expectedClearOv] of [
      ['relic', undefined],
      ['none', 0],
    ] as const) {
      const cells = buildSingleDoorwayGrid(centerMarker);
      const ovSpy = createSpyCtx();
      drawCorrodeTideOverlay(
        ovSpy.ctx,
        { phase: 'surge', floodedMask: floodCenter },
        3,
        3,
        cells,
        0,
        0,
        20,
        theme4,
        0.25,
        cells,
        null,
      );
      expect(ovSpy.getSaveDepth()).toBe(0);
      const ovRim = ovSpy.paints.find(
        (p) => p.op === 'stroke' && p.style === withAlpha(theme4.palette.accentBright, 0.82),
      );
      expect(ovRim).toBeDefined();
      if (ovRim !== undefined) {
        const refRim = createSpyCtx();
        refRim.ctx.beginPath();
        traceCorrodeTideSurgeRim(refRim.ctx, 20, 20, 20, 20 * 0.06, 20 * 0.14 + sHw, sHw, 1, expectedClearOv);
        refRim.ctx.stroke();
        expect(extractSegments(ovRim)).toEqual(
          refRim.paints[0] !== undefined ? extractSegments(refRim.paints[0]) : [],
        );
      }
    }
  });

  it('[957f #6 P2] 3F drawPatrolLanternBeacon corner-hover strictly clears bossCrestLimit and tile bounds across ts = 12..64px while keeping ts >= 16px & centered beacons bit-identical', () => {
    const theme3 = FLOOR_THEMES[3];
    const peakDownT = Math.PI / (2 * 3.1);
    const peakUpT = (3 * Math.PI) / (2 * 3.1);
    const sampleTimes = [0, peakDownT, peakUpT, 5.5737] as const;

    for (let ts = 12; ts <= 64; ts += 1) {
      const tx = 24;
      const ty = 40;
      const tileCx = tx + ts * 0.5;
      const tileCy = ty + ts * 0.5;
      const bossMax = bossOuterCrestPaintedRadius(ts);

      for (const hasSconce of [false, true] as const) {
        const offsetX = hasSconce ? 1 - 0.885 : 0.885;
        const bcx = tx + ts * offsetX;
        const bcy = ty + ts * 0.135;

        for (const t of sampleTimes) {
          const spy = createSpyCtx();
          drawPatrolLanternBeacon(spy.ctx, bcx, bcy, ts, theme3, t, 0, 0.29);
          expect(spy.getSaveDepth()).toBe(0);
          expect(spy.paints.length, `3F hover ts=${ts} emits paints`).toBeGreaterThanOrEqual(8);

          for (let i = 0; i < spy.paints.length; i += 1) {
            const paint = spy.paints[i];
            if (paint === undefined) continue;
            const g = measurePaintGeometry(paint, tileCx, tileCy);
            expect(
              g.minDistToCenter,
              `3F hover ts=${ts} sconce=${String(hasSconce)} t=${t.toFixed(3)} paint[${i}](${paint.op}) minDist=${g.minDistToCenter.toFixed(4)} > bossMax=${bossMax.toFixed(4)}`,
            ).toBeGreaterThan(bossMax);
            expect(
              g.minX,
              `3F hover ts=${ts} paint[${i}] minX >= tx`,
            ).toBeGreaterThanOrEqual(tx - 1e-6);
            expect(
              g.maxX,
              `3F hover ts=${ts} paint[${i}] maxX <= tx+ts`,
            ).toBeLessThanOrEqual(tx + ts + 1e-6);
            expect(
              g.minY,
              `3F hover ts=${ts} paint[${i}] minY >= ty`,
            ).toBeGreaterThanOrEqual(ty - 1e-6);
            expect(
              g.maxY,
              `3F hover ts=${ts} paint[${i}] maxY <= ty+ts`,
            ).toBeLessThanOrEqual(ty + ts + 1e-6);
          }
        }
      }

      // Centered unmarked beacon (beaconScale === 1) remains 0-ULP bit-identical even at ts = 12..15px
      if (ts === 12 || ts === 14 || ts === 16 || ts === 48) {
        const spy = createSpyCtx();
        drawPatrolLanternBeacon(spy.ctx, tileCx, tileCy, ts, theme3, 0.5067, 0, 1);
        const r = ts * 0.24;
        const scale = ts / TILE_METRICS.size;
        const octInk = spy.paints[6]; // shadow(0), aura(1), bailInk(2), bailBronze(3), finialDot(4), octFill(5), octInk(6)
        expect(octInk?.op).toBe('stroke');
        expect(octInk?.lineWidth).toBe(
          ts < 20 ? Math.max(1.35 * (ts / 48), 3.2 * scale) : Math.max(2.6, 3.2 * scale),
        );
        const auraPaint = spy.paints[1];
        const breath = 0.5 + 0.5 * Math.sin(0.5067 * 2.6);
        expect(auraPaint?.arcs[0]?.rx).toBe(r * (1.42 + 0.1 * breath));
      }
    }
  });

  it('[9e86 #5 P1] static floor & wall sconces clear room seals across ts = 16..64px while keeping unmarked sconces & wall ts >= 24px 0-ULP bit-identical', () => {
    const ox = 20;
    const oy = 30;

    // 1. Floor sconce + room seal collision check across ts = 16..64px and all 11 markers (visible & explored)
    for (let ts = 16; ts <= 64; ts += 1) {
      const cx = ox + ts * 0.5;
      const cy = oy + ts * 0.5;
      const grooveMax = floorGrooveOuterRadius(ts);
      const bossMax = bossOuterCrestPaintedRadius(ts);
      const requiredClearR = Math.max(grooveMax, bossMax);

      // Test boss + representative markers across every integer size, and all 11 markers at key sizes
      const markersToTest =
        ts === 16 || ts === 20 || ts === 24 || ts === 32 || ts === 48 || ts === 64
          ? ACTIVE_MARKERS
          : (['boss', 'vault', 'exit'] as const);

      for (const marker of markersToTest) {
        for (const fog of ['visible', 'explored'] as const) {
          const baseSpy = createSpyCtx();
          drawDungeonTile(
            baseSpy.ctx,
            { floor: 1, gridX: 2, gridY: 3, walkable: true, fog, marker, hasLantern: false },
            ox,
            oy,
            ts,
            0.75,
          );
          const lanternSpy = createSpyCtx();
          drawDungeonTile(
            lanternSpy.ctx,
            { floor: 1, gridX: 2, gridY: 3, walkable: true, fog, marker, hasLantern: true },
            ox,
            oy,
            ts,
            0.75,
          );
          expect(lanternSpy.getSaveDepth()).toBe(0);

          // Isolate sconce paints:
          // - On 'visible', drawLanternSconce runs strictly AFTER drawFloorRoomSeal -> suffix paints
          // - On 'explored', drawLanternSconce runs strictly BEFORE fog veil + drawFloorRoomSeal -> middle slice
          const baseCount = baseSpy.paints.length;
          const extraCount = lanternSpy.paints.length - baseCount;
          expect(extraCount, `floor ${marker} ${fog}@${ts}px must render sconce`).toBeGreaterThanOrEqual(8);

          const sconcePaints =
            fog === 'visible'
              ? lanternSpy.paints.slice(baseCount)
              : lanternSpy.paints.slice(
                  // Find first paint index where baseSpy and lanternSpy diverge
                  (() => {
                    let firstDiff = 0;
                    while (
                      firstDiff < baseCount &&
                      JSON.stringify(baseSpy.paints[firstDiff]) === JSON.stringify(lanternSpy.paints[firstDiff])
                    ) {
                      firstDiff += 1;
                    }
                    return firstDiff;
                  })(),
                  (() => {
                    let firstDiff = 0;
                    while (
                      firstDiff < baseCount &&
                      JSON.stringify(baseSpy.paints[firstDiff]) === JSON.stringify(lanternSpy.paints[firstDiff])
                    ) {
                      firstDiff += 1;
                    }
                    return firstDiff + extraCount;
                  })(),
                );

          expect(sconcePaints.length).toBe(extraCount);

          for (let i = 0; i < sconcePaints.length; i += 1) {
            const sp = sconcePaints[i];
            if (sp === undefined) continue;
            const g = measurePaintGeometry(sp, cx, cy);
            expect(
              g.minDistToCenter,
              `floor sconce ${marker} ${fog}@${ts}px paint[${i}](${sp.op} ${sp.style}) dist=${g.minDistToCenter.toFixed(3)} > requiredClear=${requiredClearR.toFixed(3)}`,
            ).toBeGreaterThan(requiredClearR);
            // Physical sconce primitives (everything except the radial light pool) must stay inside [ox, ox+ts] x [oy, oy+ts]
            if (!sp.style.startsWith('R(')) {
              expect(
                g.minX,
                `floor sconce ${marker} ${fog}@${ts}px paint[${i}] minX >= ox`,
              ).toBeGreaterThanOrEqual(ox - 1e-6);
              expect(
                g.maxX,
                `floor sconce ${marker} ${fog}@${ts}px paint[${i}] maxX <= ox+ts`,
              ).toBeLessThanOrEqual(ox + ts + 1e-6);
              expect(
                g.minY,
                `floor sconce ${marker} ${fog}@${ts}px paint[${i}] minY >= oy`,
              ).toBeGreaterThanOrEqual(oy - 1e-6);
              expect(
                g.maxY,
                `floor sconce ${marker} ${fog}@${ts}px paint[${i}] maxY <= oy+ts`,
              ).toBeLessThanOrEqual(oy + ts + 1e-6);
            }
          }
        }
      }
    }

    // 2. Wall sconce + wall room seal vertical clearance across ts = 16..64px (all 11 markers on key sizes, boss+secret every size)
    for (let ts = 16; ts <= 64; ts += 1) {
      const scale = ts / TILE_METRICS.size;
      const wallCy = oy + ts * 0.3;
      const wallR = ts * 0.21;
      const bossWallOuterR = Math.min(ts * 0.228, wallR * 1.08);
      const bossWallBottom = wallCy + bossWallOuterR + Math.max(0.65, 1.05 * scale) * 0.5;
      const tickWallBottom = wallCy + wallR * 1.04;
      const requiredSealBottom = Math.max(bossWallBottom, tickWallBottom);

      const markersToTest =
        ts === 16 || ts === 18 || ts === 20 || ts === 23 || ts === 24 || ts === 48
          ? ACTIVE_MARKERS
          : (['boss', 'secret'] as const);

      for (const marker of markersToTest) {
        const noLanternSpy = createSpyCtx();
        drawDungeonTile(
          noLanternSpy.ctx,
          { floor: 2, gridX: 1, gridY: 1, walkable: false, fog: 'visible', marker, hasLantern: false },
          ox,
          oy,
          ts,
          0.5,
        );
        const withLanternSpy = createSpyCtx();
        drawDungeonTile(
          withLanternSpy.ctx,
          { floor: 2, gridX: 1, gridY: 1, walkable: false, fog: 'visible', marker, hasLantern: true },
          ox,
          oy,
          ts,
          0.5,
        );
        expect(withLanternSpy.getSaveDepth()).toBe(0);

        const extraCount = withLanternSpy.paints.length - noLanternSpy.paints.length;
        expect(extraCount, `wall ${marker}@${ts}px must render sconce`).toBeGreaterThanOrEqual(8);

        let firstDiff = 0;
        while (
          firstDiff < noLanternSpy.paints.length &&
          JSON.stringify(noLanternSpy.paints[firstDiff]) === JSON.stringify(withLanternSpy.paints[firstDiff])
        ) {
          firstDiff += 1;
        }
        const wallSconcePaints = withLanternSpy.paints.slice(firstDiff, firstDiff + extraCount);
        const physicalPaints = wallSconcePaints.filter((p) => !p.style.startsWith('R('));
        expect(physicalPaints.length).toBeGreaterThanOrEqual(8);

        for (let i = 0; i < physicalPaints.length; i += 1) {
          const sp = physicalPaints[i];
          if (sp === undefined) continue;
          const g = measurePaintGeometry(sp, ox + ts * 0.5, oy + ts * 0.5);
          expect(
            g.minY,
            `wall sconce ${marker}@${ts}px paint[${i}](${sp.op}) minY=${g.minY.toFixed(3)} > wallSealBottom=${requiredSealBottom.toFixed(3)}`,
          ).toBeGreaterThan(requiredSealBottom);
          expect(
            g.maxY,
            `wall sconce ${marker}@${ts}px paint[${i}] maxY=${g.maxY.toFixed(3)} <= oy+ts`,
          ).toBeLessThanOrEqual(oy + ts + 1e-6);
          expect(g.minX).toBeGreaterThanOrEqual(ox - 1e-6);
          expect(g.maxX).toBeLessThanOrEqual(ox + ts + 1e-6);
        }
      }
    }

    // 3. Unmarked ('none' & prototype marker) floor & wall sconces stay 100% 0-ULP bit-identical at (0.84, 0.17) / (0.5, 0.66)
    for (const ts of [16, 20, 24, 48, 64] as const) {
      for (const walkable of [true, false] as const) {
        const spy = createSpyCtx();
        drawDungeonTile(
          spy.ctx,
          { floor: 1, gridX: 2, gridY: 2, walkable, fog: 'visible', marker: 'none', hasLantern: true },
          ox,
          oy,
          ts,
          0,
        );
        expect(spy.getSaveDepth()).toBe(0);
        const flameArc = spy.paints
          .filter((p) => p.op === 'fill' && p.style === PALETTE.amberBright && p.arcs.length === 1)
          .pop()?.arcs[0];
        expect(flameArc).toBeDefined();
        expect(flameArc?.x).toBe(ox + ts * (walkable ? 0.84 : 0.5));
        expect(flameArc?.y).toBe(oy + ts * (walkable ? 0.17 : 0.66));

        // Prototype-property marker ('toString') must match unmarked bit-identically
        const protoSpy = createSpyCtx();
        drawDungeonTile(
          protoSpy.ctx,
          {
            floor: 1,
            gridX: 2,
            gridY: 2,
            walkable,
            fog: 'visible',
            marker: 'toString' as unknown as RoomMarker,
            hasLantern: true,
          },
          ox,
          oy,
          ts,
          0,
        );
        expect(protoSpy.paints).toEqual(spy.paints);
      }

      // Wall sconce at ts >= 24 stays at exact (0.5, 0.66) even on marked walls
      if (ts >= 24) {
        const wallMarkedSpy = createSpyCtx();
        drawDungeonTile(
          wallMarkedSpy.ctx,
          { floor: 2, gridX: 2, gridY: 2, walkable: false, fog: 'visible', marker: 'boss', hasLantern: true },
          ox,
          oy,
          ts,
          0,
        );
        const flameArc = wallMarkedSpy.paints.find(
          (p) => p.op === 'fill' && p.style === FLOOR_THEMES[2].palette.lanternCoreBright && p.arcs.length === 1,
        )?.arcs[0];
        expect(flameArc?.x).toBe(ox + ts * 0.5);
        expect(flameArc?.y).toBe(oy + ts * 0.66);
      }
    }

    // 4. Zero WITH_ALPHA_CACHE churn on marked floor & wall sconces across timestamps
    for (const walkable of [true, false] as const) {
      for (const ts of [16, 48] as const) {
        let refRgba: Set<string> | undefined;
        for (const t of [0, 0.31, 0.89, 1.77, 3.14] as const) {
          const spy = createSpyCtx();
          drawDungeonTile(
            spy.ctx,
            { floor: 1, gridX: 2, gridY: 3, walkable, fog: 'visible', marker: 'boss', hasLantern: true },
            0,
            0,
            ts,
            t,
          );
          expect(spy.getSaveDepth()).toBe(0);
          if (refRgba === undefined) {
            refRgba = spy.rgbaStyles;
          } else {
            expect(spy.rgbaStyles, `walkable=${String(walkable)} ts=${ts} t=${t} zero rgba churn`).toEqual(refRgba);
          }
        }
      }
    }
  });
});
