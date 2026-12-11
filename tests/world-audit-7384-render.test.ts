import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, type RoomMarker } from '../src/render/coords';
import { drawRoomMarker } from '../src/render/emblems';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import { PALETTE, withAlpha } from '../src/render/palette';
import {
  disposeTileCaches,
  drawCorrodeTideOverlay,
  drawDungeonTile,
  drawDungeonViewport,
  drawPatrolLanternBeacon,
  traceCorrodeTideCornerTicks,
  traceCorrodeTideSurgeRim,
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

const DOORWAY_EAST = 1;
const DOORWAY_WEST = 2;
const DOORWAY_NORTH = 4;
const DOORWAY_SOUTH = 8;

const PHYSICAL_DOORWAY_MASKS: readonly number[] = [
  0,
  DOORWAY_NORTH,
  DOORWAY_EAST,
  DOORWAY_SOUTH,
  DOORWAY_WEST,
  DOORWAY_EAST | DOORWAY_WEST,
  DOORWAY_NORTH | DOORWAY_SOUTH,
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
  readonly r: number;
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
      arcs.push({ x: center.x, y: center.y, r: r * Math.max(Math.abs(sx), Math.abs(sy)), s, e, ccw });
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

function measureEmblemExtents(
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
        updateBoth(a.x, a.y, a.r + hw);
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
          updateBoth(a.x + Math.cos(ang) * a.r, a.y + Math.sin(ang) * a.r, hw);
        }
      }
    }

    for (const sp of p.subpaths) {
      if (isStroke) {
        // When an open subpath contains an embedded arc (e.g. 'exit' arch: moveTo -> lineTo -> arc(start,end) -> lineTo),
        // createSpyCtx().arc appends both startPt and endPt (yielding 5 points), so measure the two straight legs separately.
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

function minPaintedRectDistFromCenter(
  seg: readonly [number, number, number, number],
  hw: number,
  cx: number,
  cy: number,
): number {
  const minX = Math.min(seg[0], seg[2]) - hw;
  const maxX = Math.max(seg[0], seg[2]) + hw;
  const minY = Math.min(seg[1], seg[3]) - hw;
  const maxY = Math.max(seg[1], seg[3]) + hw;
  const px = Math.max(minX, Math.min(cx, maxX));
  const py = Math.max(minY, Math.min(cy, maxY));
  return Math.hypot(cx - px, cy - py);
}

function buildDoorway3x3(
  mask: number,
  marker: RoomMarker,
  fog: 'visible' | 'explored' = 'visible',
): readonly DungeonRenderCell[] {
  const isNorthOpen = (mask & DOORWAY_NORTH) !== 0;
  const isEastOpen = (mask & DOORWAY_EAST) !== 0;
  const isSouthOpen = (mask & DOORWAY_SOUTH) !== 0;
  const isWestOpen = (mask & DOORWAY_WEST) !== 0;
  const isVert = isNorthOpen || isSouthOpen;
  const isHoriz = isEastOpen || isWestOpen;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < 3; y += 1) {
    for (let x = 0; x < 3; x += 1) {
      if (x === 1 && y === 1) {
        cells.push({
          x,
          y,
          walkable: true,
          fog,
          marker,
          hasLantern: false,
          isCorridor: mask !== 0,
        });
      } else if (mask === 0) {
        cells.push({ x, y, walkable: true, fog, marker: 'none', hasLantern: false, isCorridor: false });
      } else if (isHoriz && !isVert) {
        if (y === 0 || y === 2) {
          cells.push({ x, y, walkable: false, fog, marker: 'none', hasLantern: false });
        } else {
          const openSide = (x === 0 && isWestOpen) || (x === 2 && isEastOpen);
          cells.push({
            x,
            y,
            walkable: true,
            fog,
            marker: 'none',
            hasLantern: false,
            isCorridor: !openSide,
          });
        }
      } else {
        if (x === 0 || x === 2) {
          cells.push({ x, y, walkable: false, fog, marker: 'none', hasLantern: false });
        } else {
          const openSide = (y === 0 && isNorthOpen) || (y === 2 && isSouthOpen);
          cells.push({
            x,
            y,
            walkable: true,
            fog,
            marker: 'none',
            hasLantern: false,
            isCorridor: !openSide,
          });
        }
      }
    }
  }
  return cells;
}

function bossOuterCrestPaintedRadius(tileSize: number): number {
  const scale = tileSize / TILE_METRICS.size;
  const outerR = Math.min(tileSize * 0.46, tileSize * 0.34 * 1.2);
  const halfLw = Math.max(1, 1.2 * scale) * 0.5;
  return outerR + halfLw;
}

afterEach(() => {
  disposeTileCaches();
});

describe('Audit 7384 #2 [P1] + #6 [P2] render geometry regressions', () => {
  it('[7384 #2 P1] drawFloorRoomSeal keeps all 11 markers strictly inside inlayInner across ts = 16..64px while keeping ts >= 28px 0-ULP bit-identical', () => {
    const ox = 10;
    const oy = 20;
    for (let ts = 16; ts <= 64; ts += 1) {
      const scale = ts / TILE_METRICS.size;
      const cx = ox + ts * 0.5;
      const cy = oy + ts * 0.5;
      const ringR = ts * 0.34;
      const inlayLw = Math.max(1, 1.15 * scale);
      const inlayInner = ringR * 0.85 - inlayLw * 0.5;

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

        // drawRoomMarker calls ctx.translate(cx, cy) inside drawFloorRoomSeal.
        const emblemPaints = spy.paints.filter(
          (p) => Math.abs(p.tx - cx) < 1e-6 && Math.abs(p.ty - cy) < 1e-6,
        );
        expect(emblemPaints.length, `floor ${marker}@${ts}px emits emblem paints`).toBeGreaterThan(0);

        const { maxNaive, maxExact } = measureEmblemExtents(emblemPaints, cx, cy);
        expect(
          maxNaive,
          `floor ${marker}@${ts}px naive radius ${maxNaive.toFixed(3)} must stay < inlayInner ${inlayInner.toFixed(3)}`,
        ).toBeLessThan(inlayInner);

        expect(
          maxExact,
          `floor ${marker}@${ts}px exact stroked radius ${maxExact.toFixed(3)} must stay < inlayInner ${inlayInner.toFixed(3)}`,
        ).toBeLessThan(inlayInner);
        expect(
          maxExact,
          `floor ${marker}@${ts}px exact stroked radius must stay < ringR ${ringR.toFixed(3)}`,
        ).toBeLessThan(ringR);

        if (ts === 28 || ts === 30 || ts === 32 || ts === 40 || ts === 48 || ts === 54 || ts === 64) {
          const refSpy = createSpyCtx();
          drawRoomMarker(refSpy.ctx, marker, cx, cy, ts * 0.48, {
            lineWidth: ts < 30 ? Math.max(0.9, 1.7 * scale) : Math.max(1.35, 1.7 * scale),
          });
          expect(emblemPaints, `floor ${marker}@${ts}px must stay 0-ULP bit-identical`).toEqual(
            refSpy.paints,
          );
        }
      }
    }

    // Zero WITH_ALPHA_CACHE Tier-2 churn across timestamps on pulsing boss & exit seals.
    for (const marker of ['boss', 'exit'] as const) {
      for (const ts of [16, 20, 24, 25, 48] as const) {
        let refSet: Set<string> | undefined;
        for (const t of [0, 0.31, 0.77, 1.42, 2.89] as const) {
          const spy = createSpyCtx();
          drawDungeonTile(
            spy.ctx,
            { floor: 1, gridX: 2, gridY: 3, walkable: true, fog: 'visible', marker, hasLantern: false },
            0,
            0,
            ts,
            t,
          );
          expect(spy.getSaveDepth()).toBe(0);
          if (refSet === undefined) {
            refSet = spy.rgbaStyles;
          } else {
            expect(spy.rgbaStyles, `floor ${marker}@${ts}px t=${t} no rgba churn`).toEqual(refSet);
          }
        }
      }
    }
  });

  it('[7384 #2 P1] drawWallRoomSeal keeps all 11 markers (incl. vault at 16..18px) strictly inside inlayInner across ts = 16..64px while keeping ts >= 20px 0-ULP bit-identical', () => {
    const ox = 16;
    const oy = 32;
    for (let ts = 16; ts <= 64; ts += 1) {
      const scale = ts / TILE_METRICS.size;
      const cx = ox + ts * 0.5;
      const cy = oy + ts * 0.3;
      const r = ts * 0.21;
      const inlayLw = Math.max(0.7, 1.05 * scale);
      const inlayInner = r * 0.9 - inlayLw * 0.5;

      for (const marker of ACTIVE_MARKERS) {
        const spy = createSpyCtx();
        drawDungeonTile(
          spy.ctx,
          { floor: 2, gridX: 1, gridY: 1, walkable: false, fog: 'visible', marker, hasLantern: false },
          ox,
          oy,
          ts,
          0.5,
        );
        expect(spy.getSaveDepth()).toBe(0);

        const emblemPaints = spy.paints.filter(
          (p) => Math.abs(p.tx - cx) < 1e-6 && Math.abs(p.ty - cy) < 1e-6,
        );
        expect(emblemPaints.length, `wall ${marker}@${ts}px emits emblem paints`).toBeGreaterThan(0);

        const { maxNaive, maxExact } = measureEmblemExtents(emblemPaints, cx, cy);
        expect(
          maxNaive,
          `wall ${marker}@${ts}px naive radius ${maxNaive.toFixed(3)} must stay < inlayInner ${inlayInner.toFixed(3)}`,
        ).toBeLessThan(inlayInner);
        expect(
          maxExact,
          `wall ${marker}@${ts}px exact stroked radius ${maxExact.toFixed(3)} must stay < inlayInner ${inlayInner.toFixed(3)}`,
        ).toBeLessThan(inlayInner);

        if (ts === 20 || ts === 24 || ts === 32 || ts === 38 || ts === 39 || ts === 48 || ts === 64) {
          const raw = r * 1.48;
          const isC = raw < 12;
          const refSpy = createSpyCtx();
          drawRoomMarker(refSpy.ctx, marker, cx, cy, isC ? r * 1.1 : raw, {
            lineWidth: isC ? Math.max(0.85, 1.4 * scale) : Math.max(1.0, 1.4 * scale),
          });
          expect(emblemPaints, `wall ${marker}@${ts}px must stay 0-ULP bit-identical`).toEqual(
            refSpy.paints,
          );
        }
      }
    }
  });

  it('[7384 #6a P2] 4F corrode_tide L2 rims/brackets and L3 surge ripples clear boss outer crest arcs across ts = 16..64px while keeping non-boss cells 0-ULP bit-identical', () => {
    const floodCenter = [false, false, false, false, true, false, false, false, false];
    const theme4 = FLOOR_THEMES[4];
    const sampleTimes = [0, 0.37, 1.23, 2.71] as const;

    for (let ts = 16; ts <= 64; ts += 1) {
      const tx = ts;
      const ty = ts;
      const cx = tx + ts * 0.5;
      const cy = ty + ts * 0.5;
      const bossMax = bossOuterCrestPaintedRadius(ts);
      const sillBand = ts * 0.13;

      for (const mask of PHYSICAL_DOORWAY_MASKS) {
        // Explored boss tile
        const expCells = buildDoorway3x3(mask, 'boss', 'explored');
        const expSpy = createSpyCtx();
        drawCorrodeTideOverlay(
          expSpy.ctx,
          { phase: 'calm', floodedMask: floodCenter },
          3,
          3,
          expCells,
          0,
          0,
          ts,
          theme4,
          0.25,
          expCells,
          null,
          expCells,
        );
        expect(expSpy.getSaveDepth()).toBe(0);
        let expSegCount = 0;
        for (const p of expSpy.paints) {
          if (p.op !== 'stroke') continue;
          const hw = p.lineWidth * 0.5;
          for (const seg of extractSegments(p)) {
            expSegCount += 1;
            const dist = minPaintedRectDistFromCenter(seg, hw, cx, cy);
            expect(
              dist,
              `explored boss ts=${ts} mask=${mask} dist=${dist.toFixed(3)} must exceed bossMax=${bossMax.toFixed(3)}`,
            ).toBeGreaterThan(bossMax);
          }
        }
        expect(
          expSegCount,
          `explored boss ts=${ts} mask=${mask} must emit corrode-tide segments`,
        ).toBeGreaterThan(0);

        // Visible calm, warning, surge boss tile
        const visCells = buildDoorway3x3(mask, 'boss', 'visible');
        for (const phase of ['calm', 'warning', 'surge'] as const) {
          const times = phase === 'surge' && (ts === 16 || ts === 24 || ts === 32 || ts === 48 || ts === 64)
            ? sampleTimes
            : ([0.25] as const);
          for (const t of times) {
            const spy = createSpyCtx();
            drawCorrodeTideOverlay(
              spy.ctx,
              { phase, floodedMask: floodCenter },
              3,
              3,
              visCells,
              0,
              0,
              ts,
              theme4,
              t,
              visCells,
              null,
            );
            expect(spy.getSaveDepth()).toBe(0);
            let segCount = 0;
            for (const p of spy.paints) {
              if (p.op !== 'stroke') continue;
              const hw = p.lineWidth * 0.5;
              for (const seg of extractSegments(p)) {
                segCount += 1;
                const dist = minPaintedRectDistFromCenter(seg, hw, cx, cy);
                expect(
                  dist,
                  `${phase} boss ts=${ts} mask=${mask} t=${t} cap=${p.lineCap} dist=${dist.toFixed(3)} must exceed bossMax=${bossMax.toFixed(3)}`,
                ).toBeGreaterThan(bossMax);
                expect(Math.min(seg[0], seg[2]) - hw).toBeGreaterThanOrEqual(tx - 1e-6);
                expect(Math.max(seg[0], seg[2]) + hw).toBeLessThanOrEqual(tx + ts + 1e-6);
                expect(Math.min(seg[1], seg[3]) - hw).toBeGreaterThanOrEqual(ty - 1e-6);
                expect(Math.max(seg[1], seg[3]) + hw).toBeLessThanOrEqual(ty + ts + 1e-6);
                if ((mask & DOORWAY_WEST) !== 0) {
                  expect(Math.min(seg[0], seg[2]) - hw).toBeGreaterThan(tx + sillBand - 1e-6);
                }
                if ((mask & DOORWAY_EAST) !== 0) {
                  expect(Math.max(seg[0], seg[2]) + hw).toBeLessThan(tx + ts - sillBand + 1e-6);
                }
                if ((mask & DOORWAY_NORTH) !== 0) {
                  expect(Math.min(seg[1], seg[3]) - hw).toBeGreaterThan(ty + sillBand - 1e-6);
                }
                if ((mask & DOORWAY_SOUTH) !== 0) {
                  expect(Math.max(seg[1], seg[3]) + hw).toBeLessThan(ty + ts - sillBand + 1e-6);
                }
              }
            }
            expect(
              segCount,
              `${phase} boss ts=${ts} mask=${mask} t=${t} must emit corrode-tide segments`,
            ).toBeGreaterThan(0);
          }
        }
      }
    }

    // Marked non-boss markers remain 0-ULP bit-identical to default helper traces;
    // unmarked ('none') doorways disable phantom center clearance (clearRadiusOverride = 0).
    for (const ts of [16, 24, 32, 48, 64] as const) {
      const scale = ts / TILE_METRICS.size;
      const sillBase = ts * 0.14;
      const warnLw = Math.max(1.3, 1.6 * scale);
      const surgeLw = Math.max(1.5, 1.85 * scale);
      const nonBossMarkers: readonly RoomMarker[] = [
        'none',
        'entrance',
        'encounter',
        'relic',
        'sanctuary',
        'exit',
        'vault',
        'trap',
        'altar',
        'elite',
        'secret',
      ];
      for (const mask of [0, DOORWAY_EAST] as const) {
        const refWarn = createSpyCtx();
        refWarn.ctx.beginPath();
        traceCorrodeTideCornerTicks(
          refWarn.ctx,
          ts,
          ts,
          ts,
          ts * 0.08,
          ts * 0.2,
          sillBase + warnLw * 0.5,
          warnLw * 0.5,
          mask,
        );
        refWarn.ctx.stroke();
        const refWarnSegs = refWarn.paints[0] !== undefined ? extractSegments(refWarn.paints[0]) : [];

        const refSurge = createSpyCtx();
        refSurge.ctx.beginPath();
        traceCorrodeTideSurgeRim(
          refSurge.ctx,
          ts,
          ts,
          ts,
          ts * 0.06,
          sillBase + surgeLw * 0.5,
          surgeLw * 0.5,
          mask,
        );
        refSurge.ctx.stroke();
        const refSurgeSegs =
          refSurge.paints[0] !== undefined ? extractSegments(refSurge.paints[0]) : [];

        for (const marker of nonBossMarkers) {
          const isUnmarkedDoorway = mask !== 0 && marker === 'none';
          const expectedWarnSegs = isUnmarkedDoorway
            ? (() => {
                const uWarn = createSpyCtx();
                uWarn.ctx.beginPath();
                traceCorrodeTideCornerTicks(
                  uWarn.ctx,
                  ts,
                  ts,
                  ts,
                  ts * 0.08,
                  ts * 0.2,
                  sillBase + warnLw * 0.5,
                  warnLw * 0.5,
                  mask,
                  0,
                );
                uWarn.ctx.stroke();
                return uWarn.paints[0] !== undefined ? extractSegments(uWarn.paints[0]) : [];
              })()
            : refWarnSegs;
          const expectedSurgeSegs = isUnmarkedDoorway
            ? (() => {
                const uSurge = createSpyCtx();
                uSurge.ctx.beginPath();
                traceCorrodeTideSurgeRim(
                  uSurge.ctx,
                  ts,
                  ts,
                  ts,
                  ts * 0.06,
                  sillBase + surgeLw * 0.5,
                  surgeLw * 0.5,
                  mask,
                  0,
                );
                uSurge.ctx.stroke();
                return uSurge.paints[0] !== undefined ? extractSegments(uSurge.paints[0]) : [];
              })()
            : refSurgeSegs;

          const cells = buildDoorway3x3(mask, marker, 'visible');
          const wSpy = createSpyCtx();
          drawCorrodeTideOverlay(
            wSpy.ctx,
            { phase: 'warning', floodedMask: floodCenter },
            3,
            3,
            cells,
            0,
            0,
            ts,
            theme4,
            0.25,
            cells,
            null,
          );
          const wStroke = wSpy.paints.find((p) => p.op === 'stroke');
          expect(wStroke !== undefined ? extractSegments(wStroke) : []).toEqual(expectedWarnSegs);

          const sSpy = createSpyCtx();
          drawCorrodeTideOverlay(
            sSpy.ctx,
            { phase: 'surge', floodedMask: floodCenter },
            3,
            3,
            cells,
            0,
            0,
            ts,
            theme4,
            0.25,
            cells,
            null,
          );
          const sRim = sSpy.paints.find(
            (p) => p.op === 'stroke' && p.style === withAlpha(theme4.palette.accentBright, 0.82),
          );
          expect(sRim !== undefined ? extractSegments(sRim) : []).toEqual(expectedSurgeSegs);
        }
      }
    }
  });

  it('[7384 #6b P2] 4F surge Layer 3 ripples stay strictly inside/disjoint from L2 surge rim inner edge at ts = 4..15px while keeping ts >= 16px 0-ULP bit-identical', () => {
    const floodCenter = [false, false, false, false, true, false, false, false, false];
    const theme4 = FLOOR_THEMES[4];
    const rimStyle = withAlpha(theme4.palette.accentBright, 0.82);
    const sampleTimes = [0, 0.25, 0.61, 1.37, 2.83] as const;

    for (let ts = 4; ts <= 15; ts += 1) {
      const scale = ts / TILE_METRICS.size;
      const rimInset = ts * 0.06;
      const rimHalfLw = Math.max(1.5, 1.85 * scale) * 0.5;
      const safeInset = Math.max(rimInset, rimHalfLw);
      const rimInner = safeInset + rimHalfLw;
      const cells = buildDoorway3x3(0, 'none', 'visible');
      const tx = ts;
      const ty = ts;

      for (const t of sampleTimes) {
        const spy = createSpyCtx();
        drawCorrodeTideOverlay(
          spy.ctx,
          { phase: 'surge', floodedMask: floodCenter },
          3,
          3,
          cells,
          0,
          0,
          ts,
          theme4,
          t,
          cells,
          null,
        );
        expect(spy.getSaveDepth()).toBe(0);
        const rimPaint = spy.paints.find((p) => p.op === 'stroke' && p.style === rimStyle);
        const ripplePaint = spy.paints.find(
          (p) => p.op === 'stroke' && p.style === theme4.palette.accentBright && p.lineCap === 'round',
        );
        const rimSegs = rimPaint !== undefined ? extractSegments(rimPaint) : [];
        if (ts >= 8) {
          expect(rimPaint, `surge tiny ts=${ts} t=${t} must emit L2 surge rim`).toBeDefined();
          expect(rimSegs.length, `surge tiny ts=${ts} t=${t} must emit L2 rim segments`).toBeGreaterThan(0);
        }
        if (ts >= 7) {
          expect(ripplePaint, `surge tiny ts=${ts} t=${t} must emit L3 ripples`).toBeDefined();
        }
        if (ripplePaint === undefined) continue;
        const rHw = ripplePaint.lineWidth * 0.5;
        const rSegs = extractSegments(ripplePaint);
        if (ts >= 7) {
          expect(rSegs.length, `surge tiny ts=${ts} t=${t} must emit >=3 L3 ripples`).toBeGreaterThanOrEqual(3);
        }

        for (const rSeg of rSegs) {
          const rMinX = Math.min(rSeg[0], rSeg[2]) - rHw;
          const rMaxX = Math.max(rSeg[0], rSeg[2]) + rHw;
          const rMinY = Math.min(rSeg[1], rSeg[3]) - rHw;
          const rMaxY = Math.max(rSeg[1], rSeg[3]) + rHw;
          expect(
            rMinX,
            `surge tiny ts=${ts} t=${t} ripple left ${rMinX.toFixed(3)} >= tx + rimInner ${(tx + rimInner).toFixed(3)}`,
          ).toBeGreaterThanOrEqual(tx + rimInner - 1e-6);
          expect(
            rMaxX,
            `surge tiny ts=${ts} t=${t} ripple right ${rMaxX.toFixed(3)} <= tx + ts - rimInner ${(tx + ts - rimInner).toFixed(3)}`,
          ).toBeLessThanOrEqual(tx + ts - rimInner + 1e-6);
          expect(rMinY).toBeGreaterThanOrEqual(ty + rimInner - 1e-6);
          expect(rMaxY).toBeLessThanOrEqual(ty + ts - rimInner + 1e-6);

          for (const mSeg of rimSegs) {
            const mMinX = Math.min(mSeg[0], mSeg[2]) - rimHalfLw;
            const mMaxX = Math.max(mSeg[0], mSeg[2]) + rimHalfLw;
            const mMinY = Math.min(mSeg[1], mSeg[3]) - rimHalfLw;
            const mMaxY = Math.max(mSeg[1], mSeg[3]) + rimHalfLw;
            const overlapsX = rMinX < mMaxX - 1e-9 && rMaxX > mMinX + 1e-9;
            const overlapsY = rMinY < mMaxY - 1e-9 && rMaxY > mMinY + 1e-9;
            expect(
              overlapsX && overlapsY,
              `surge tiny ts=${ts} t=${t} ripple must not overlap L2 surge rim`,
            ).toBe(false);
          }
        }
      }
    }

    // ts >= 16 unmarked ripples remain 0-ULP bit-identical to pad = ts * 0.14.
    for (const ts of [16, 20, 24, 32, 48, 64] as const) {
      const cells = buildDoorway3x3(0, 'none', 'visible');
      const pad = ts * 0.14;
      const span = ts - pad * 2;
      const innerLeft = ts + pad;
      const innerRight = ts * 2 - pad;
      const tilePhase = 1 * 0.9 + 1 * 1.3;
      const expected: Array<readonly [number, number, number, number]> = [];
      for (let r = 0; r < 3; r += 1) {
        const rowFrac = r === 0 ? 0.28 : r === 1 ? 0.52 : 0.74;
        const ry = ts + ts * rowFrac;
        const barLen = span * (r === 1 ? 0.44 : 0.34);
        const rawNorm = (0.61 * 0.32 + tilePhase * 0.17 + r * 0.37) % 1;
        const norm = rawNorm < 0 ? rawNorm + 1 : rawNorm >= 1 ? 0 : rawNorm;
        const x0 = innerLeft + norm * span;
        const x1 = x0 + barLen;
        if (x1 <= innerRight) {
          expected.push([x0, ry, x1, ry]);
        } else {
          if (innerRight - x0 > 0.5) expected.push([x0, ry, innerRight, ry]);
          const wrapEnd = Math.min(innerRight, innerLeft + (x1 - innerRight));
          if (wrapEnd - innerLeft > 0.5) expected.push([innerLeft, ry, wrapEnd, ry]);
        }
      }
      const spy = createSpyCtx();
      drawCorrodeTideOverlay(
        spy.ctx,
        { phase: 'surge', floodedMask: floodCenter },
        3,
        3,
        cells,
        0,
        0,
        ts,
        theme4,
        0.61,
        cells,
        null,
      );
      const ripplePaint = spy.paints.find(
        (p) => p.op === 'stroke' && p.style === theme4.palette.accentBright && p.lineCap === 'round',
      );
      expect(ripplePaint !== undefined ? extractSegments(ripplePaint) : []).toEqual(expected);
    }
  });

  it('[7384 #6c P2] 3F drawPatrolLanternBeacon hover aura clears pulsing boss crest across ts = 16..72px and top bail clears ty across ts = 12..16px', () => {
    const theme3 = FLOOR_THEMES[3];
    const sampleTimes = [0, 0.5067, 1.5201, 2.5335, 5.5737] as const;

    // 1. Direct sweep over ALL integer tileSize = 12..72px (both upper-right and sconce-mirrored upper-left).
    for (let ts = 12; ts <= 72; ts += 1) {
      const tx = 24;
      const ty = 40;
      const tileCx = tx + ts * 0.5;
      const tileCy = ty + ts * 0.5;
      const bossMax = bossOuterCrestPaintedRadius(ts);

      for (const hasSconce of [false, true] as const) {
        const offsetX = hasSconce ? 1 - 0.885 : 0.885;
        const bcx = tx + ts * offsetX;
        const bcy = ty + ts * 0.135;
        const auraRadii: number[] = [];

        for (const t of sampleTimes) {
          const spy = createSpyCtx();
          drawPatrolLanternBeacon(spy.ctx, bcx, bcy, ts, theme3, t, 0, 0.29);
          expect(spy.getSaveDepth()).toBe(0);

          const auraPaint = spy.paints[0];
          expect(auraPaint, `3F hover ts=${ts} emits aura`).toBeDefined();
          if (auraPaint === undefined || auraPaint.arcs[0] === undefined) continue;
          const auraArc = auraPaint.arcs[0];
          auraRadii.push(auraArc.r);

          if (ts >= 16) {
            const dist = Math.hypot(auraArc.x - tileCx, auraArc.y - tileCy);
            expect(
              dist - auraArc.r,
              `3F hover ts=${ts} sconce=${String(hasSconce)} t=${t}: aura inner ${(dist - auraArc.r).toFixed(3)} > bossMax ${bossMax.toFixed(3)}`,
            ).toBeGreaterThan(bossMax);
          }

          // Top bail ink stroke immediately follows aura fill.
          const bailInk = spy.paints[1];
          expect(bailInk, `3F hover ts=${ts} emits bail ink stroke`).toBeDefined();
          if (bailInk !== undefined && bailInk.arcs[0] !== undefined) {
            const bailArc = bailInk.arcs[0];
            const topBail = bailArc.y - bailArc.r - bailInk.lineWidth * 0.5;
            expect(
              topBail,
              `3F hover ts=${ts} sconce=${String(hasSconce)} t=${t}: topBail ${topBail.toFixed(4)} >= ty ${ty}`,
            ).toBeGreaterThanOrEqual(ty - 1e-9);

            if (ts >= 17) {
              const effR = ts * 0.29 * 0.24;
              expect(bailArc.r).toBeCloseTo(Math.max(1.5 * 0.29, effR * 0.22), 12);
            }
          }
        }

        const minR = Math.min(...auraRadii);
        const maxR = Math.max(...auraRadii);
        expect(minR, `3F hover ts=${ts} aura stays positive`).toBeGreaterThan(0);
        expect(maxR, `3F hover ts=${ts} aura visibly breathes`).toBeGreaterThan(minR);
      }

      // Centered unmarked beacon (beaconScale === 1) remains 0-ULP bit-identical at every size.
      if (ts === 12 || ts === 16 || ts === 24 || ts === 48 || ts === 64 || ts === 72) {
        const spy = createSpyCtx();
        const t = 0.5067;
        drawPatrolLanternBeacon(spy.ctx, tileCx, tileCy, ts, theme3, t, 0, 1);
        const auraPaint = spy.paints[1]; // index 0 is ground contact shadow when beaconScale === 1
        const bailInk = spy.paints[2];
        const breath = 0.5 + 0.5 * Math.sin(t * 2.6);
        const r = ts * 0.24;
        expect(auraPaint?.arcs[0]?.r).toBe(r * (1.42 + 0.1 * breath));
        expect(bailInk?.arcs[0]?.r).toBe(Math.max(1.5, r * 0.22));
      }
    }

    // 2. End-to-end drawDungeonViewport check at 48px and 64px.
    const view: DungeonRenderView = {
      floor: 3,
      width: 3,
      height: 3,
      cells: [
        { x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 1, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 2, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 0, y: 1, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'boss', hasLantern: false },
        { x: 2, y: 1, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 0, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 1, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 2, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      ],
      playerX: 1,
      playerY: 1,
      patrolLanterns: [{ x: 1, y: 1, lightRadius: 3 }],
    };
    for (const [vpW, vpH, expectedTs] of [
      [200, 180, 48],
      [320, 280, 64],
    ] as const) {
      const spy = createSpyCtx();
      drawDungeonViewport(spy.ctx, view, vpW, vpH, 0.5067, { skipPlayerToken: true });
      expect(spy.getSaveDepth()).toBe(0);
      const auraPaint = spy.paints.find(
        (p) =>
          p.op === 'fill' &&
          p.style === PALETTE.amberPrimary &&
          p.alpha > 0.1 &&
          p.alpha < 0.3 &&
          p.arcs.length === 1,
      );
      const medallionPaint = spy.paints.find(
        (p) =>
          p.op === 'fill' &&
          p.style === withAlpha(theme3.palette.abyssBg, 0.34) &&
          p.arcs.length === 1,
      );
      expect(auraPaint?.arcs[0]).toBeDefined();
      expect(medallionPaint?.arcs[0]).toBeDefined();
      if (auraPaint?.arcs[0] !== undefined && medallionPaint?.arcs[0] !== undefined) {
        const actualTs = medallionPaint.arcs[0].r / 0.34;
        expect(actualTs).toBeCloseTo(expectedTs, 6);
        const dist = Math.hypot(
          auraPaint.arcs[0].x - medallionPaint.arcs[0].x,
          auraPaint.arcs[0].y - medallionPaint.arcs[0].y,
        );
        expect(dist - auraPaint.arcs[0].r).toBeGreaterThan(bossOuterCrestPaintedRadius(actualTs));
      }
    }
  });

  it('[R47-4c] validates drawPatrolLanternBeacon, clearRadiusOverride, full edgeMask=0..15 boss clearance, and tiny/invalid drawDungeonTile sizes', () => {
    const theme3 = FLOOR_THEMES[3];

    // (a) drawPatrolLanternBeacon malformed/non-finite/overflow inputs must no-op without throwing
    expect(() =>
      drawPatrolLanternBeacon(null as unknown as CanvasRenderingContext2D, 24, 24, 48, theme3, 0, 0, 1),
    ).not.toThrow();
    expect(() =>
      drawPatrolLanternBeacon(undefined as unknown as CanvasRenderingContext2D, 24, 24, 48, theme3, 0, 0, 1),
    ).not.toThrow();

    const badThemeCases: readonly unknown[] = [
      null,
      undefined,
      {},
      { palette: null },
      { palette: {} },
      { palette: { abyssBg: '', wallTrimStrong: '#A89072' } },
      { palette: { abyssBg: '#090D16', wallTrimStrong: '' } },
    ];
    for (const badTheme of badThemeCases) {
      const spy = createSpyCtx();
      expect(() =>
        drawPatrolLanternBeacon(spy.ctx, 24, 24, 48, badTheme as typeof theme3, 0.25, 0, 1),
      ).not.toThrow();
      expect(spy.getSaveDepth()).toBe(0);
      expect(spy.paints.length).toBe(0);
    }

    const badNumCases: readonly (readonly [number, number, number, number, number, number])[] = [
      [Number.NaN, 24, 48, 0, 0, 1],
      [24, Number.POSITIVE_INFINITY, 48, 0, 0, 1],
      [24, 24, 0, 0, 0, 1],
      [24, 24, -16, 0, 0, 1],
      [24, 24, Number.NaN, 0, 0, 1],
      [24, 24, 48, Number.NaN, 0, 1],
      [24, 24, 48, Number.POSITIVE_INFINITY, 0, 1],
      [24, 24, 48, 0, Number.NaN, 1],
      [24, 24, 48, 0, Number.NEGATIVE_INFINITY, 1],
      [24, 24, 48, 0, 0, 0],
      [24, 24, 48, 0, 0, -0.5],
      [24, 24, 48, 0, 0, Number.NaN],
      [24, 24, 1e308, 0, 0, 2],
      [24, 24, 48, 1e308, 0, 1],
    ];
    for (const [cx, cy, ts, t, idx, bScale] of badNumCases) {
      const spy = createSpyCtx();
      expect(() => drawPatrolLanternBeacon(spy.ctx, cx, cy, ts, theme3, t, idx, bScale)).not.toThrow();
      expect(spy.getSaveDepth()).toBe(0);
      expect(spy.paints.length).toBe(0);
    }

    // Fractional tileSize in (16, 17) must also keep top bail >= ty at peak upward bob
    for (const fracTs of [16.1, 16.3, 16.5, 16.9]) {
      const spy = createSpyCtx();
      const bx = fracTs * 0.885;
      const by = fracTs * 0.135;
      drawPatrolLanternBeacon(spy.ctx, bx, by, fracTs, theme3, -Math.PI / (2 * 3.1), 0, 0.29);
      expect(spy.getSaveDepth()).toBe(0);
      const bailStroke = spy.paints.find((p) => p.op === 'stroke' && p.arcs.length === 1);
      expect(bailStroke?.arcs[0]).toBeDefined();
      if (bailStroke?.arcs[0] !== undefined) {
        expect(bailStroke.arcs[0].y - bailStroke.arcs[0].r - bailStroke.lineWidth * 0.5).toBeGreaterThanOrEqual(0);
      }
    }

    // (b) clearRadiusOverride invalid & boundary values on traceCorrodeTideCornerTicks / traceCorrodeTideSurgeRim
    const invalidOverrides: readonly unknown[] = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -5,
      null,
    ];
    for (const ov of invalidOverrides) {
      const sTick = createSpyCtx();
      sTick.ctx.beginPath();
      traceCorrodeTideCornerTicks(sTick.ctx, 0, 0, 48, 3.84, 9.6, 8.6, 0.8, 1, ov as number);
      sTick.ctx.stroke();
      expect(sTick.paints[0] === undefined ? 0 : extractSegments(sTick.paints[0]).length).toBe(0);

      const sRim = createSpyCtx();
      sRim.ctx.beginPath();
      traceCorrodeTideSurgeRim(sRim.ctx, 0, 0, 48, 2.88, 7.645, 0.925, 1, ov as number);
      sRim.ctx.stroke();
      expect(sRim.paints[0] === undefined ? 0 : extractSegments(sRim.paints[0]).length).toBe(0);
    }
    for (const hugeOv of [9999, 1e308] as const) {
      const sTick = createSpyCtx();
      sTick.ctx.beginPath();
      traceCorrodeTideCornerTicks(sTick.ctx, 0, 0, 48, 3.84, 9.6, 8.6, 0.8, 0, hugeOv);
      sTick.ctx.stroke();
      expect(sTick.paints[0] === undefined ? 0 : extractSegments(sTick.paints[0]).length).toBe(0);

      const sRim = createSpyCtx();
      sRim.ctx.beginPath();
      traceCorrodeTideSurgeRim(sRim.ctx, 0, 0, 48, 2.88, 7.645, 0.925, 0, hugeOv);
      sRim.ctx.stroke();
      expect(sRim.paints[0] === undefined ? 0 : extractSegments(sRim.paints[0]).length).toBe(0);
    }
    const baseTick = createSpyCtx();
    baseTick.ctx.beginPath();
    traceCorrodeTideCornerTicks(baseTick.ctx, 0, 0, 48, 3.84, 9.6, 8.6, 0.8, 3);
    baseTick.ctx.stroke();
    const smallPosTick = createSpyCtx();
    smallPosTick.ctx.beginPath();
    traceCorrodeTideCornerTicks(smallPosTick.ctx, 0, 0, 48, 3.84, 9.6, 8.6, 0.8, 3, 1);
    smallPosTick.ctx.stroke();
    expect(smallPosTick.paints).toEqual(baseTick.paints);

    // (c) Exhaustive edgeMask = 0..15 boss clearance sweep across ts = 16..64
    for (let ts = 16; ts <= 64; ts += 1) {
      const scale = ts / 48;
      const bossMax = bossOuterCrestPaintedRadius(ts);
      const bossClear = bossMax + ts * 0.005;
      const warnLw = Math.max(1.3, 1.6 * scale);
      const warnHw = warnLw * 0.5;
      const surgeLw = Math.max(1.5, 1.85 * scale);
      const surgeHw = surgeLw * 0.5;
      const sillBand = ts * 0.13;
      const tx = 40;
      const ty = 80;
      const cx = tx + ts * 0.5;
      const cy = ty + ts * 0.5;
      for (let edgeMask = 0; edgeMask <= 15; edgeMask += 1) {
        const tSpy = createSpyCtx();
        tSpy.ctx.lineWidth = warnLw;
        tSpy.ctx.lineCap = 'square';
        tSpy.ctx.beginPath();
        traceCorrodeTideCornerTicks(tSpy.ctx, tx, ty, ts, ts * 0.08, ts * 0.2, ts * 0.14 + warnHw, warnHw, edgeMask, bossClear);
        tSpy.ctx.stroke();
        const tPaint = tSpy.paints[0];
        const tSegs = tPaint !== undefined ? extractSegments(tPaint) : [];
        if (edgeMask !== 15 || ts >= 32) {
          expect(
            tSegs.length,
            `corner ticks boss ts=${ts} edgeMask=${edgeMask} must emit segments`,
          ).toBeGreaterThan(0);
        }
        for (const seg of tSegs) {
          expect(minPaintedRectDistFromCenter(seg, warnHw, cx, cy)).toBeGreaterThan(bossMax - 1e-6);
          expect(Math.min(seg[0], seg[2]) - warnHw).toBeGreaterThanOrEqual(tx - 1e-6);
          expect(Math.max(seg[0], seg[2]) + warnHw).toBeLessThanOrEqual(tx + ts + 1e-6);
          expect(Math.min(seg[1], seg[3]) - warnHw).toBeGreaterThanOrEqual(ty - 1e-6);
          expect(Math.max(seg[1], seg[3]) + warnHw).toBeLessThanOrEqual(ty + ts + 1e-6);
          if ((edgeMask & 1) !== 0) expect(Math.max(seg[0], seg[2]) + warnHw).toBeLessThan(tx + ts - sillBand);
          if ((edgeMask & 2) !== 0) expect(Math.min(seg[0], seg[2]) - warnHw).toBeGreaterThan(tx + sillBand);
          if ((edgeMask & 4) !== 0) expect(Math.min(seg[1], seg[3]) - warnHw).toBeGreaterThan(ty + sillBand);
          if ((edgeMask & 8) !== 0) expect(Math.max(seg[1], seg[3]) + warnHw).toBeLessThan(ty + ts - sillBand);
        }

        const rSpy = createSpyCtx();
        rSpy.ctx.lineWidth = surgeLw;
        rSpy.ctx.lineCap = 'square';
        rSpy.ctx.beginPath();
        traceCorrodeTideSurgeRim(rSpy.ctx, tx, ty, ts, ts * 0.06, ts * 0.14 + surgeHw, surgeHw, edgeMask, bossClear);
        rSpy.ctx.stroke();
        const rPaint = rSpy.paints[0];
        const rSegs = rPaint !== undefined ? extractSegments(rPaint) : [];
        if (edgeMask !== 15 || ts >= 32) {
          expect(
            rSegs.length,
            `surge rim boss ts=${ts} edgeMask=${edgeMask} must emit segments`,
          ).toBeGreaterThan(0);
        }
        for (const seg of rSegs) {
          expect(minPaintedRectDistFromCenter(seg, surgeHw, cx, cy)).toBeGreaterThan(bossMax - 1e-6);
          expect(Math.min(seg[0], seg[2]) - surgeHw).toBeGreaterThanOrEqual(tx - 1e-6);
          expect(Math.max(seg[0], seg[2]) + surgeHw).toBeLessThanOrEqual(tx + ts + 1e-6);
          expect(Math.min(seg[1], seg[3]) - surgeHw).toBeGreaterThanOrEqual(ty - 1e-6);
          expect(Math.max(seg[1], seg[3]) + surgeHw).toBeLessThanOrEqual(ty + ts + 1e-6);
          if ((edgeMask & 1) !== 0) expect(Math.max(seg[0], seg[2]) + surgeHw).toBeLessThan(tx + ts - sillBand);
          if ((edgeMask & 2) !== 0) expect(Math.min(seg[0], seg[2]) - surgeHw).toBeGreaterThan(tx + sillBand);
          if ((edgeMask & 4) !== 0) expect(Math.min(seg[1], seg[3]) - surgeHw).toBeGreaterThan(ty + sillBand);
          if ((edgeMask & 8) !== 0) expect(Math.max(seg[1], seg[3]) + surgeHw).toBeLessThan(ty + ts - sillBand);
        }
      }
    }

    // (d) drawDungeonTile floor & wall seals on tiny (< 16), zero, negative, and non-finite sizes
    for (const walkable of [true, false] as const) {
      for (const badSize of [0, -16, Number.NaN, Number.POSITIVE_INFINITY] as const) {
        const spy = createSpyCtx();
        expect(() =>
          drawDungeonTile(
            spy.ctx,
            { floor: 1, gridX: 1, gridY: 1, walkable, fog: 'visible', marker: walkable ? 'vault' : 'secret', hasLantern: false },
            0,
            0,
            badSize,
            0.25,
          ),
        ).not.toThrow();
        expect(spy.getSaveDepth()).toBe(0);
        expect(spy.paints.length).toBe(0);
      }
      for (const tinySize of [1, 4, 8, 12, 15] as const) {
        const spy = createSpyCtx();
        expect(() =>
          drawDungeonTile(
            spy.ctx,
            { floor: 1, gridX: 1, gridY: 1, walkable, fog: 'visible', marker: walkable ? 'vault' : 'secret', hasLantern: false },
            0,
            0,
            tinySize,
            0.25,
          ),
        ).not.toThrow();
        expect(spy.getSaveDepth()).toBe(0);
        for (const paint of spy.paints) {
          expect(Number.isFinite(paint.lineWidth)).toBe(true);
          for (const a of paint.arcs) {
            expect(Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.r) && a.r >= 0).toBe(true);
          }
        }
      }
    }
  });
});
