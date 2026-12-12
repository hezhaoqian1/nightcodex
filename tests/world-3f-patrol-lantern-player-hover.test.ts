import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import {
  disposeTileCaches,
  drawDungeonViewport,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
} from '../src/render/tiles';

// =============================================================================
// Headless Canvas2D Recording & Hostile Alpha Harness (strict, zero non-null assertions)
// =============================================================================

type HostileAlphaMode =
  | 'readonly-getter'
  | 'throwing-getter-and-setter'
  | 'throwing-setter-only';

interface RecordedOp {
  readonly op: string;
  readonly geometry: string;
  readonly style?: string;
  readonly alpha?: number;
  readonly compositeOp?: string;
  readonly lineWidth?: number;
  readonly lineCap?: CanvasLineCap;
  readonly lineJoin?: CanvasLineJoin;
  readonly x?: number;
  readonly y?: number;
  readonly r?: number;
  readonly sx?: number;
  readonly sy?: number;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly styles: string[];
  readonly getSaveDepth: () => number;
  readonly getAlpha: () => number;
}

function createRecordingCtx(hostileMode?: HostileAlphaMode): RecordingCtxHandle {
  const ops: RecordedOp[] = [];
  const styles: string[] = [];
  let saveDepth = 0;

  interface StackFrame {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    alpha: number;
    compositeOp: string;
    tx: number;
    ty: number;
    sx: number;
    sy: number;
  }

  const stack: StackFrame[] = [];
  let fillStyle: unknown = '';
  let strokeStyle: unknown = '';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let currentAlpha = 1;
  let compositeOp = 'source-over';
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;

  const formatStyle = (s: unknown): string => {
    if (typeof s === 'string') return s;
    if (s !== null && typeof s === 'object' && '__gradKey' in s) {
      return String((s as { __gradKey: string }).__gradKey);
    }
    return 'obj';
  };

  const recordPaint = (op: string, geom: string, paint: unknown): void => {
    const s = formatStyle(paint);
    styles.push(s);
    ops.push({
      op,
      geometry: geom,
      style: s,
      alpha: currentAlpha,
      compositeOp,
      ...(op === 'stroke' || op === 'strokeRect' ? { lineWidth, lineCap, lineJoin } : {}),
    });
  };

  const ctxObj: Record<string, unknown> = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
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
    miterLimit: 10,
    get globalCompositeOperation() {
      return compositeOp;
    },
    set globalCompositeOperation(v: string) {
      compositeOp = v;
    },
    save(): void {
      saveDepth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        alpha: currentAlpha,
        compositeOp,
        tx,
        ty,
        sx,
        sy,
      });
      ops.push({ op: 'save', geometry: 'save' });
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
        currentAlpha = prev.alpha;
        compositeOp = prev.compositeOp;
        tx = prev.tx;
        ty = prev.ty;
        sx = prev.sx;
        sy = prev.sy;
      }
      ops.push({ op: 'restore', geometry: 'restore' });
    },
    translate(x: number, y: number): void {
      tx += x * sx;
      ty += y * sy;
      ops.push({ op: 'translate', geometry: `translate(${x.toFixed(1)},${y.toFixed(1)})`, x, y });
    },
    scale(x: number, y: number): void {
      sx *= x;
      sy *= y;
      ops.push({ op: 'scale', geometry: `scale(${x.toFixed(3)},${y.toFixed(3)})`, sx: x, sy: y });
    },
    rotate(a: number): void {
      ops.push({ op: 'rotate', geometry: `rotate(${a.toFixed(3)})` });
    },
    beginPath(): void {
      ops.push({ op: 'beginPath', geometry: 'beginPath' });
    },
    closePath(): void {
      ops.push({ op: 'closePath', geometry: 'closePath' });
    },
    moveTo(x: number, y: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      ops.push({ op: 'moveTo', geometry: `moveTo(${wx.toFixed(2)},${wy.toFixed(2)})`, x: wx, y: wy });
    },
    lineTo(x: number, y: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      ops.push({ op: 'lineTo', geometry: `lineTo(${wx.toFixed(2)},${wy.toFixed(2)})`, x: wx, y: wy });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      ops.push({
        op: 'qCurve',
        geometry: `qCurve(${(tx + cpx * sx).toFixed(2)},${(ty + cpy * sy).toFixed(2)},${wx.toFixed(2)},${wy.toFixed(2)})`,
        x: wx,
        y: wy,
      });
    },
    bezierCurveTo(): void {
      ops.push({ op: 'bezier', geometry: 'bezier' });
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      ops.push({
        op: 'arc',
        geometry: `arc(${wx.toFixed(2)},${wy.toFixed(2)},${r.toFixed(2)},${startAngle.toFixed(2)},${endAngle.toFixed(2)})`,
        x: wx,
        y: wy,
        r,
        sx,
        sy,
      });
    },
    rect(x: number, y: number, w: number, h: number): void {
      ops.push({
        op: 'rect',
        geometry: `rect(${(tx + x * sx).toFixed(2)},${(ty + y * sy).toFixed(2)},${(w * sx).toFixed(2)},${(h * sy).toFixed(2)})`,
      });
    },
    clip(): void {
      ops.push({ op: 'clip', geometry: 'clip' });
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      ops.push({
        op: 'clearRect',
        geometry: `clearRect(${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})`,
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      recordPaint(
        'fillRect',
        `fillRect(${(tx + x * sx).toFixed(1)},${(ty + y * sy).toFixed(1)},${(w * sx).toFixed(1)},${(h * sy).toFixed(1)})`,
        fillStyle,
      );
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      recordPaint(
        'strokeRect',
        `strokeRect(${(tx + x * sx).toFixed(1)},${(ty + y * sy).toFixed(1)},${(w * sx).toFixed(1)},${(h * sy).toFixed(1)})`,
        strokeStyle,
      );
    },
    fill(): void {
      recordPaint('fill', 'fill', fillStyle);
    },
    stroke(): void {
      recordPaint('stroke', 'stroke', strokeStyle);
    },
    setLineDash(segments: readonly number[]): void {
      ops.push({ op: 'setLineDash', geometry: `setLineDash(${segments.length})` });
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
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
    createRadialGradient(
      _x0: number,
      _y0: number,
      _r0: number,
      _x1: number,
      _y1: number,
      _r1: number,
    ): CanvasGradient {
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
  };

  if (hostileMode === 'readonly-getter') {
    Object.defineProperty(ctxObj, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => 1,
    });
  } else if (hostileMode === 'throwing-getter-and-setter') {
    Object.defineProperty(ctxObj, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => {
        throw new Error('simulated alpha getter failure');
      },
      set: () => {
        throw new Error('simulated alpha setter failure');
      },
    });
  } else if (hostileMode === 'throwing-setter-only') {
    Object.defineProperty(ctxObj, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => currentAlpha,
      set: () => {
        throw new Error('simulated alpha setter failure');
      },
    });
  } else {
    Object.defineProperty(ctxObj, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => currentAlpha,
      set: (v: number) => {
        if (Number.isFinite(v) && v >= 0 && v <= 1) {
          currentAlpha = v;
        }
      },
    });
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    ops,
    styles,
    getSaveDepth: () => saveDepth,
    getAlpha: () => currentAlpha,
  };
}

// =============================================================================
// Geometry & Pass-2c Extraction Helpers
// =============================================================================

const HOVER_OFFSET_X = 0.885;
const HOVER_OFFSET_Y = 0.135;
const HOVER_SCALE = 0.29;

function computeViewportGeometry(
  gridW: number,
  gridH: number,
  vpW: number,
  vpH: number,
  focusX: number,
  focusY: number,
): { readonly tileSize: number; readonly originX: number; readonly originY: number } {
  const rawTileSize = Math.floor(Math.min((vpW * 0.72) / gridW, (vpH * 0.76) / gridH));
  const tileSize = Math.max(48, Math.min(64, rawTileSize));
  const isResting =
    Math.abs(focusX - Math.round(focusX)) < 1e-4 && Math.abs(focusY - Math.round(focusY)) < 1e-4;
  const rawOriginX = vpW * 0.5 - (focusX + 0.5) * tileSize;
  const rawOriginY = vpH * 0.5 - (focusY + 0.5) * tileSize;
  return {
    tileSize,
    originX: isResting ? Math.round(rawOriginX) : rawOriginX,
    originY: isResting ? Math.round(rawOriginY) : rawOriginY,
  };
}

interface CellOverride {
  readonly x: number;
  readonly y: number;
  readonly walkable?: boolean;
  readonly fog?: FogState;
  readonly marker?: RoomMarker;
  readonly hasLantern?: boolean;
}

function buildFloor3RoomView(opts: {
  readonly width?: number;
  readonly height?: number;
  readonly playerX: number;
  readonly playerY: number;
  readonly overrides?: readonly CellOverride[];
  readonly patrolLanterns?: readonly PatrolLanternRenderItem[];
  readonly duplicateCornerCell?: boolean;
}): DungeonRenderView {
  const width = opts.width ?? 10;
  const height = opts.height ?? 8;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      let matched: CellOverride | undefined;
      if (opts.overrides !== undefined) {
        for (const ov of opts.overrides) {
          if (ov.x === x && ov.y === y) {
            matched = ov;
            break;
          }
        }
      }
      cells.push({
        x,
        y,
        walkable: matched?.walkable ?? !isBorder,
        fog: matched?.fog ?? 'visible',
        marker: matched?.marker ?? 'none',
        hasLantern: matched?.hasLantern ?? false,
        isCorridor: false,
      });
    }
  }
  if (opts.duplicateCornerCell === true) {
    cells.push({
      x: 0,
      y: 0,
      walkable: false,
      fog: 'visible',
      marker: 'none',
      hasLantern: false,
    });
  }
  return {
    floor: 3,
    width,
    height,
    playerX: opts.playerX,
    playerY: opts.playerY,
    cells,
    ...(opts.patrolLanterns !== undefined ? { patrolLanterns: opts.patrolLanterns } : {}),
  };
}

function extractPass2cOps(ops: readonly RecordedOp[]): RecordedOp[] {
  const clipIndices: number[] = [];
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];
    if (op !== undefined && op.op === 'clip') {
      clipIndices.push(i);
    }
  }
  // In direct mode with visible patrol lantern:
  // last 3 clips are Pass 2c (visibleWalkableCells), Pass 3 walkable clip, Pass 3 wall clip.
  expect(clipIndices.length).toBeGreaterThanOrEqual(4);
  const pass2cClipIdx = clipIndices[clipIndices.length - 3];
  const pass3ClipIdx = clipIndices[clipIndices.length - 2];
  expect(pass2cClipIdx).toBeDefined();
  expect(pass3ClipIdx).toBeDefined();
  if (pass2cClipIdx === undefined || pass3ClipIdx === undefined) {
    return [];
  }
  return ops.slice(pass2cClipIdx + 1, pass3ClipIdx);
}

interface BeaconMetrics {
  readonly sparkX: number;
  readonly sparkY: number;
  readonly octHalfW: number;
  readonly octagonCount: number;
  readonly shadowEllipseCount: number;
  readonly outerOctPts: readonly { readonly x: number; readonly y: number }[];
  readonly outerOctInkLw: number;
  readonly poolArcs: readonly { readonly x: number; readonly y: number }[];
}

function extractBeaconMetrics(ops: readonly RecordedOp[]): BeaconMetrics {
  const pass2c = extractPass2cOps(ops);
  let sparkX: number | undefined;
  let sparkY: number | undefined;
  let shadowEllipseCount = 0;
  let currentPoly: { readonly x: number; readonly y: number }[] = [];
  const octagons: {
    readonly pts: readonly { readonly x: number; readonly y: number }[];
    readonly maxInkLw: number;
  }[] = [];

  for (let i = 0; i < pass2c.length; i += 1) {
    const op = pass2c[i];
    if (op === undefined) continue;
    const prev = i > 0 ? pass2c[i - 1] : undefined;
    if (
      prev !== undefined &&
      op.op === 'fill' &&
      op.style === PALETTE.textPrimary &&
      prev.op === 'arc' &&
      prev.x !== undefined &&
      prev.y !== undefined
    ) {
      sparkX = prev.x;
      sparkY = prev.y;
    }
    if (
      op.op === 'arc' &&
      op.sx !== undefined &&
      op.sy !== undefined &&
      Math.abs(op.sx - op.sy) > 1e-3
    ) {
      shadowEllipseCount += 1;
    }
    if (op.op === 'beginPath') {
      currentPoly = [];
    } else if ((op.op === 'moveTo' || op.op === 'lineTo') && op.x !== undefined && op.y !== undefined) {
      currentPoly.push({ x: op.x, y: op.y });
    } else if (op.op === 'closePath' && currentPoly.length === 8) {
      let maxInkLw = 0;
      for (let k = i + 1; k < pass2c.length; k += 1) {
        const next = pass2c[k];
        if (next === undefined || next.op === 'beginPath') break;
        if (next.op === 'stroke' && next.lineWidth !== undefined && next.lineWidth > maxInkLw) {
          maxInkLw = next.lineWidth;
        }
      }
      octagons.push({ pts: [...currentPoly], maxInkLw });
    }
  }

  expect(sparkX, 'Pass 2c lantern sparkX must exist').toBeDefined();
  expect(sparkY, 'Pass 2c lantern sparkY must exist').toBeDefined();
  const outerOct = octagons[0];
  expect(outerOct, 'Pass 2c outer octagon cage must exist').toBeDefined();

  let octHalfW = 0;
  if (outerOct !== undefined) {
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    for (const pt of outerOct.pts) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
    }
    octHalfW = (maxX - minX) * 0.5;
  }

  const poolArcs: { readonly x: number; readonly y: number }[] = [];
  for (let i = 1; i < ops.length; i += 1) {
    const cur = ops[i];
    const prev = ops[i - 1];
    if (
      cur !== undefined &&
      prev !== undefined &&
      cur.compositeOp === 'lighter' &&
      cur.op === 'fill' &&
      prev.op === 'arc' &&
      prev.x !== undefined &&
      prev.y !== undefined
    ) {
      poolArcs.push({ x: prev.x, y: prev.y });
    }
  }

  return {
    sparkX: sparkX ?? 0,
    sparkY: sparkY ?? 0,
    octHalfW,
    octagonCount: octagons.length,
    shadowEllipseCount,
    outerOctPts: outerOct?.pts ?? [],
    outerOctInkLw: outerOct?.maxInkLw ?? 0,
    poolArcs,
  };
}

function pointToSegmentDist(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function extractUniqueRgbaStrings(styles: readonly string[]): string[] {
  const set = new Set<string>();
  const re = /rgba\([^)]+\)/g;
  for (const s of styles) {
    const matches = s.match(re);
    if (matches !== null) {
      for (const m of matches) {
        set.add(m);
      }
    }
  }
  return Array.from(set).sort();
}

// =============================================================================
// [WORLD-VIS-3F-LANTERN-PLAYER-HOVER] Regression Suite
// =============================================================================

describe('[WORLD-VIS-3F-LANTERN-PLAYER-HOVER] 3F patrol lantern corner-hover avoidance over player-occupied tile', () => {
  afterEach(() => {
    disposeTileCaches();
  });

  it('1. hovers compactly to upper-right on plain player-occupied tile, mirrors to upper-left with floor sconce, clears player token halo, stays inside tile bounds, and supports fractional player coords + non-grid negative coords', () => {
    const viewports = [
      { label: '64px', gridW: 10, gridH: 8 },
      { label: '48px', gridW: 20, gridH: 13 },
    ] as const;
    const peakDownT = Math.PI / 2 / 3.1;
    const peakUpT = (3 * Math.PI) / 2 / 3.1;

    for (const vp of viewports) {
      const gx = 4;
      const gy = 3;
      const { tileSize, originX, originY } = computeViewportGeometry(
        vp.gridW,
        vp.gridH,
        VIEWPORT.width,
        VIEWPORT.height,
        gx,
        gy,
      );
      const tx = originX + gx * tileSize;
      const ty = originY + gy * tileSize;
      const tileCx = tx + tileSize * 0.5;
      const tileCy = ty + tileSize * 0.5;
      // Player token outer compass halo peak radius = 0.42 * 0.93 * tileSize = 0.3906 * tileSize
      const playerHaloPeakR = tileSize * 0.42 * 0.93;
      const expectedHoverOctHalfW = HOVER_SCALE * 0.24 * tileSize * Math.cos(Math.PI / 8);

      for (const hasSconce of [false, true] as const) {
        for (const skipPlayerToken of [true, false] as const) {
          for (const t of [0, peakUpT, peakDownT] as const) {
            const rec = createRecordingCtx();
            const view = buildFloor3RoomView({
              width: vp.gridW,
              height: vp.gridH,
              playerX: gx,
              playerY: gy,
              overrides: hasSconce ? [{ x: gx, y: gy, hasLantern: true }] : undefined,
              patrolLanterns: [{ x: gx, y: gy, lightRadius: 3 }],
            });
            drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, t, {
              skipPlayerToken,
            });
            expect(rec.getSaveDepth()).toBe(0);
            expect(rec.getAlpha()).toBe(1);

            const m = extractBeaconMetrics(rec.ops);
            const expectedOffsetX = hasSconce ? 1 - HOVER_OFFSET_X : HOVER_OFFSET_X;
            const label = `${vp.label} sconce=${String(hasSconce)} skipToken=${String(skipPlayerToken)} t=${t.toFixed(2)}`;

            expect(m.sparkX, `${label}: hover X matches corner anchor`).toBeCloseTo(
              tx + expectedOffsetX * tileSize,
              4,
            );
            if (t === 0) {
              expect(m.sparkY, `${label}: hover Y at t=0 matches corner anchor`).toBeCloseTo(
                ty + HOVER_OFFSET_Y * tileSize,
                4,
              );
            } else {
              expect(m.sparkY, `${label}: hover Y stays in upper band`).toBeLessThan(
                ty + tileSize * 0.22,
              );
            }
            expect(m.octHalfW, `${label}: compact 0.29x hover scale`).toBeCloseTo(
              expectedHoverOctHalfW,
              4,
            );
            expect(m.octagonCount, `${label}: compact LOD 1-octagon cage`).toBe(1);
            expect(m.shadowEllipseCount, `${label}: ground contact shadow suppressed`).toBe(0);

            // Strict tile containment & strictly positive painted clearance from player token halo
            const halfStrokeMiter = m.outerOctInkLw * 0.5 * 1.0824;
            const eps = 1e-3;
            expect(m.outerOctPts.length).toBe(8);
            for (let k = 0; k < m.outerOctPts.length; k += 1) {
              const a = m.outerOctPts[k];
              const b = m.outerOctPts[(k + 1) % m.outerOctPts.length];
              if (a === undefined || b === undefined) continue;
              expect(a.x - halfStrokeMiter, `${label}: left in tile`).toBeGreaterThanOrEqual(tx - eps);
              expect(a.x + halfStrokeMiter, `${label}: right in tile`).toBeLessThanOrEqual(
                tx + tileSize + eps,
              );
              expect(a.y - halfStrokeMiter, `${label}: top in tile`).toBeGreaterThanOrEqual(ty - eps);
              expect(a.y + halfStrokeMiter, `${label}: bottom in tile`).toBeLessThanOrEqual(
                ty + tileSize + eps,
              );
              const edgeDist = pointToSegmentDist(tileCx, tileCy, a.x, a.y, b.x, b.y);
              expect(
                edgeDist - halfStrokeMiter - playerHaloPeakR,
                `${label}: octagon edge ${k} must clear player halo ring`,
              ).toBeGreaterThan(0);
            }

            // At t=0, patrol lantern Pass-3 light pools stay locked to the hovered beacon center
            if (t === 0) {
              const matchingPools = m.poolArcs.filter(
                (p) => Math.hypot(p.x - m.sparkX, p.y - m.sparkY) < 1e-4,
              );
              // Walkable clip + wall clip = 2 Pass-3 pools locked to the hovered beacon anchor
              expect(matchingPools.length, `${label}: Pass 3 pools locked to hovered beacon`).toBe(2);
            }
          }
        }
      }
    }

    // Fractional player coordinates that round to (4, 3) trigger the exact same corner-hover
    const fracRec = createRecordingCtx();
    const fracGeo = computeViewportGeometry(10, 8, VIEWPORT.width, VIEWPORT.height, 4, 3);
    drawDungeonViewport(
      fracRec.ctx,
      buildFloor3RoomView({
        playerX: 4.24,
        playerY: 2.81,
        patrolLanterns: [{ x: 4, y: 3, lightRadius: 3 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0,
      { skipPlayerToken: true, cameraX: 4, cameraY: 3 },
    );
    const fracMetrics = extractBeaconMetrics(fracRec.ops);
    expect(fracMetrics.sparkX).toBeCloseTo(
      fracGeo.originX + (4 + HOVER_OFFSET_X) * fracGeo.tileSize,
      4,
    );
    expect(fracMetrics.sparkY).toBeCloseTo(
      fracGeo.originY + (3 + HOVER_OFFSET_Y) * fracGeo.tileSize,
      4,
    );
    expect(fracMetrics.shadowEllipseCount).toBe(0);

    // Combined hasMarker && hasPlayer is idempotent (identical beacon placement to marker-only hover)
    const markerOnlyRec = createRecordingCtx();
    const markerAndPlayerRec = createRecordingCtx();
    drawDungeonViewport(
      markerOnlyRec.ctx,
      buildFloor3RoomView({
        playerX: 2,
        playerY: 2,
        overrides: [{ x: 4, y: 3, marker: 'boss' }],
        patrolLanterns: [{ x: 4, y: 3, lightRadius: 3 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0,
      { skipPlayerToken: true, cameraX: 4, cameraY: 3 },
    );
    drawDungeonViewport(
      markerAndPlayerRec.ctx,
      buildFloor3RoomView({
        playerX: 4,
        playerY: 3,
        overrides: [{ x: 4, y: 3, marker: 'boss' }],
        patrolLanterns: [{ x: 4, y: 3, lightRadius: 3 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0,
      { skipPlayerToken: true, cameraX: 4, cameraY: 3 },
    );
    const mOnly = extractBeaconMetrics(markerOnlyRec.ops);
    const mBoth = extractBeaconMetrics(markerAndPlayerRec.ops);
    expect(mBoth.sparkX).toBeCloseTo(mOnly.sparkX, 6);
    expect(mBoth.sparkY).toBeCloseTo(mOnly.sparkY, 6);
    expect(mBoth.octHalfW).toBeCloseTo(mOnly.octHalfW, 6);

    // Irregular non-grid view with negative coordinates (-1, 1) (ensures no -1 sentinel collision)
    const negCells: DungeonRenderCell[] = [
      { x: -1, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 0, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 1, y: 1, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
    ];
    const negView: DungeonRenderView = {
      floor: 3,
      width: 4.5,
      height: 3,
      playerX: -1,
      playerY: 1,
      cells: negCells,
      patrolLanterns: [{ x: -1, y: 1, lightRadius: 3 }],
    };
    const negGeo = computeViewportGeometry(4.5, 3, VIEWPORT.width, VIEWPORT.height, -1, 1);
    const negRec = createRecordingCtx();
    drawDungeonViewport(negRec.ctx, negView, VIEWPORT.width, VIEWPORT.height, 0, {
      skipPlayerToken: true,
    });
    expect(negRec.getSaveDepth()).toBe(0);
    const negMetrics = extractBeaconMetrics(negRec.ops);
    expect(negMetrics.sparkX).toBeCloseTo(
      negGeo.originX + (-1 + HOVER_OFFSET_X) * negGeo.tileSize,
      4,
    );
    expect(negMetrics.sparkY).toBeCloseTo(
      negGeo.originY + (1 + HOVER_OFFSET_Y) * negGeo.tileSize,
      4,
    );
    expect(negMetrics.octHalfW).toBeCloseTo(
      HOVER_SCALE * 0.24 * negGeo.tileSize * Math.cos(Math.PI / 8),
      4,
    );
  });

  it('2. smoothly interpolates when gliding into and out of a player-occupied tile (horizontal, vertical & marker-to-player-sconce handoff) with zero boundary jump and zero WITH_ALPHA_CACHE churn', () => {
    const glideW = 20;
    const glideH = 13;
    const { tileSize, originX, originY } = computeViewportGeometry(
      glideW,
      glideH,
      VIEWPORT.width,
      VIEWPORT.height,
      4,
      3,
    );
    const fullOctHalfW = 0.24 * tileSize * Math.cos(Math.PI / 8);
    const hoverOctHalfW = HOVER_SCALE * fullOctHalfW;

    const sampleHoriz = (xPos: number) => {
      const rec = createRecordingCtx();
      drawDungeonViewport(
        rec.ctx,
        buildFloor3RoomView({
          width: glideW,
          height: glideH,
          playerX: 4,
          playerY: 3,
          patrolLanterns: [{ x: xPos, y: 3, lightRadius: 3 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0,
        { skipPlayerToken: true, cameraX: 4, cameraY: 3 },
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getAlpha()).toBe(1);
      return { metrics: extractBeaconMetrics(rec.ops), rgba: extractUniqueRgbaStrings(rec.styles) };
    };

    let prev = sampleHoriz(3.4);
    let maxPosDelta = 0;
    let maxScaleDelta = 0;
    const refRgba = prev.rgba;
    for (let step = 1; step <= 120; step += 1) {
      const xPos = Number((3.4 + step * 0.01).toFixed(2));
      const cur = sampleHoriz(xPos);
      const posDelta = Math.hypot(
        cur.metrics.sparkX - prev.metrics.sparkX,
        cur.metrics.sparkY - prev.metrics.sparkY,
      );
      const scaleDelta = Math.abs(cur.metrics.octHalfW - prev.metrics.octHalfW) / fullOctHalfW;
      if (posDelta > maxPosDelta) maxPosDelta = posDelta;
      if (scaleDelta > maxScaleDelta) maxScaleDelta = scaleDelta;
      expect(cur.rgba, `x=${xPos}: zero WITH_ALPHA_CACHE rgba churn`).toEqual(refRgba);
      prev = cur;
    }
    expect(maxPosDelta, 'max 0.01-tile glide displacement stays smooth (< 0.06 tiles)').toBeLessThan(
      tileSize * 0.06,
    );
    expect(maxScaleDelta, 'max 0.01-tile scale delta stays smooth (< 0.06)').toBeLessThan(0.06);

    // Boundary continuity & exact key points: 3.49 -> 3.50 -> 3.75 -> 4.00 -> 4.25 -> 4.499 -> 4.50
    const s349 = sampleHoriz(3.49).metrics;
    const s350 = sampleHoriz(3.5).metrics;
    const s375 = sampleHoriz(3.75).metrics;
    const s400 = sampleHoriz(4.0).metrics;
    const s425 = sampleHoriz(4.25).metrics;
    const s4499 = sampleHoriz(4.499).metrics;
    const s450 = sampleHoriz(4.5).metrics;

    expect(Math.hypot(s350.sparkX - s349.sparkX, s350.sparkY - s349.sparkY)).toBeCloseTo(
      0.01 * tileSize,
      3,
    );
    expect(Math.hypot(s450.sparkX - s4499.sparkX, s450.sparkY - s4499.sparkY)).toBeLessThan(
      0.01 * tileSize,
    );
    expect(s350.sparkX).toBeCloseTo(originX + 4.0 * tileSize, 4);
    expect(s350.sparkY).toBeCloseTo(originY + 3.5 * tileSize, 4);
    expect(s350.octHalfW).toBeCloseTo(fullOctHalfW, 4);
    expect(s350.shadowEllipseCount).toBe(1);

    expect(s400.sparkX).toBeCloseTo(originX + (4 + HOVER_OFFSET_X) * tileSize, 4);
    expect(s400.sparkY).toBeCloseTo(originY + (3 + HOVER_OFFSET_Y) * tileSize, 4);
    expect(s400.octHalfW).toBeCloseTo(hoverOctHalfW, 4);
    expect(s400.shadowEllipseCount).toBe(0);

    expect(s450.sparkX).toBeCloseTo(originX + 5.0 * tileSize, 4);
    expect(s450.sparkY).toBeCloseTo(originY + 3.5 * tileSize, 4);
    expect(s450.octHalfW).toBeCloseTo(fullOctHalfW, 4);
    expect(s450.shadowEllipseCount).toBe(1);

    // Strictly intermediate smoothstep values at 3.75 and 4.25 (non-frozen glide)
    expect(s375.octHalfW).toBeGreaterThan(hoverOctHalfW + 0.5);
    expect(s375.octHalfW).toBeLessThan(fullOctHalfW - 0.5);
    expect(s425.octHalfW).toBeGreaterThan(hoverOctHalfW + 0.5);
    expect(s425.octHalfW).toBeLessThan(fullOctHalfW - 0.5);

    // Vertical glide across player tile (4, 3): y = 2.49 -> 2.50 -> 3.00 -> 3.499 -> 3.50
    const sampleVert = (yPos: number) => {
      const rec = createRecordingCtx();
      drawDungeonViewport(
        rec.ctx,
        buildFloor3RoomView({
          width: glideW,
          height: glideH,
          playerX: 4,
          playerY: 3,
          patrolLanterns: [{ x: 4, y: yPos, lightRadius: 3 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0,
        { skipPlayerToken: true, cameraX: 4, cameraY: 3 },
      );
      return extractBeaconMetrics(rec.ops);
    };
    const vy249 = sampleVert(2.49);
    const vy250 = sampleVert(2.5);
    const vy300 = sampleVert(3.0);
    const vy3499 = sampleVert(3.499);
    const vy350 = sampleVert(3.5);
    expect(Math.hypot(vy250.sparkX - vy249.sparkX, vy250.sparkY - vy249.sparkY)).toBeCloseTo(
      0.01 * tileSize,
      3,
    );
    expect(Math.hypot(vy350.sparkX - vy3499.sparkX, vy350.sparkY - vy3499.sparkY)).toBeLessThan(
      0.01 * tileSize,
    );
    expect(vy300.octHalfW).toBeCloseTo(hoverOctHalfW, 4);
    expect(vy300.shadowEllipseCount).toBe(0);

    // Smooth opposite-side handoff: marked tile (3, 3) [upper-right] -> adjacent player+sconce tile (4, 3) [upper-left]
    const sampleHandoff = (xPos: number) => {
      const rec = createRecordingCtx();
      drawDungeonViewport(
        rec.ctx,
        buildFloor3RoomView({
          width: glideW,
          height: glideH,
          playerX: 4,
          playerY: 3,
          overrides: [
            { x: 3, y: 3, marker: 'relic', hasLantern: false },
            { x: 4, y: 3, marker: 'none', hasLantern: true },
          ],
          patrolLanterns: [{ x: xPos, y: 3, lightRadius: 3 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0,
        { skipPlayerToken: true, cameraX: 4, cameraY: 3 },
      );
      return extractBeaconMetrics(rec.ops);
    };
    let prevHandoff = sampleHandoff(3.0);
    let maxHandoffDelta = 0;
    for (let step = 1; step <= 100; step += 1) {
      const xPos = Number((3.0 + step * 0.01).toFixed(2));
      const cur = sampleHandoff(xPos);
      const delta = Math.hypot(cur.sparkX - prevHandoff.sparkX, cur.sparkY - prevHandoff.sparkY);
      if (delta > maxHandoffDelta) maxHandoffDelta = delta;
      prevHandoff = cur;
    }
    expect(maxHandoffDelta, 'marker->player+sconce opposite-side handoff stays smooth').toBeLessThan(
      tileSize * 0.06,
    );
    const handoffEnd = sampleHandoff(4.0);
    expect(handoffEnd.sparkX).toBeCloseTo(originX + (4 + (1 - HOVER_OFFSET_X)) * tileSize, 4);
    expect(handoffEnd.sparkY).toBeCloseTo(originY + (3 + HOVER_OFFSET_Y) * tileSize, 4);
  });

  it('3. preserves 100% centered placement and beaconScale === 1 when player is on another tile (zero regression)', () => {
    const gx = 4;
    const gy = 3;
    const { tileSize, originX, originY } = computeViewportGeometry(
      10,
      8,
      VIEWPORT.width,
      VIEWPORT.height,
      gx,
      gy,
    );
    const fullOctHalfW = 0.24 * tileSize * Math.cos(Math.PI / 8);

    // Baseline with no valid player (camera pinned to (gx, gy))
    const baselineRec = createRecordingCtx();
    drawDungeonViewport(
      baselineRec.ctx,
      buildFloor3RoomView({
        playerX: Number.NaN,
        playerY: Number.NaN,
        patrolLanterns: [{ x: gx, y: gy, lightRadius: 3 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0,
      { skipPlayerToken: true, cameraX: gx, cameraY: gy },
    );
    const baselinePass2c = extractPass2cOps(baselineRec.ops);

    const nonOverlappingPositions: readonly { readonly x: number; readonly y: number }[] = [
      { x: gx - 1, y: gy },
      { x: gx + 1, y: gy },
      { x: gx, y: gy - 1 },
      { x: gx, y: gy + 1 },
      { x: gx + 1, y: gy + 1 },
      { x: 1, y: 1 },
    ];

    for (const pos of nonOverlappingPositions) {
      const rec = createRecordingCtx();
      drawDungeonViewport(
        rec.ctx,
        buildFloor3RoomView({
          playerX: pos.x,
          playerY: pos.y,
          patrolLanterns: [{ x: gx, y: gy, lightRadius: 3 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0,
        { skipPlayerToken: true, cameraX: gx, cameraY: gy },
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getAlpha()).toBe(1);

      const m = extractBeaconMetrics(rec.ops);
      expect(m.sparkX, `player=(${pos.x},${pos.y}) keeps centered X`).toBeCloseTo(
        originX + (gx + 0.5) * tileSize,
        4,
      );
      expect(m.sparkY, `player=(${pos.x},${pos.y}) keeps centered Y`).toBeCloseTo(
        originY + (gy + 0.5) * tileSize,
        4,
      );
      expect(m.octHalfW, `player=(${pos.x},${pos.y}) keeps 1.0x beaconScale`).toBeCloseTo(
        fullOctHalfW,
        4,
      );
      expect(m.octagonCount, `player=(${pos.x},${pos.y}) retains 2-octagon full cage`).toBe(2);
      expect(m.shadowEllipseCount, `player=(${pos.x},${pos.y}) retains contact shadow`).toBe(1);
      expect(
        extractPass2cOps(rec.ops),
        `player=(${pos.x},${pos.y}) Pass 2c ops match no-player baseline bit-for-bit`,
      ).toEqual(baselinePass2c);
    }
  });

  it('4. degrades safely with missing/NaN/Infinity player coords, prevents explored/hidden/wall fog leaks, and tolerates hostile alpha contexts', () => {
    const gx = 4;
    const gy = 3;
    const { tileSize, originX, originY } = computeViewportGeometry(
      10,
      8,
      VIEWPORT.width,
      VIEWPORT.height,
      gx,
      gy,
    );
    const fullOctHalfW = 0.24 * tileSize * Math.cos(Math.PI / 8);

    // 4a. Malformed / missing / non-finite player coordinates must never throw and must keep plain tile centered
    const badPlayers: readonly { readonly px: unknown; readonly py: unknown; readonly label: string }[] = [
      { px: undefined, py: undefined, label: 'undefined/undefined' },
      { px: Number.NaN, py: Number.NaN, label: 'NaN/NaN' },
      { px: gx, py: Number.NaN, label: 'finite/NaN' },
      { px: Number.NaN, py: gy, label: 'NaN/finite' },
      { px: Number.POSITIVE_INFINITY, py: gy, label: '+Inf/finite' },
      { px: gx, py: Number.NEGATIVE_INFINITY, label: 'finite/-Inf' },
      { px: '4', py: '3', label: 'string coords' },
    ];

    for (const bp of badPlayers) {
      const rec = createRecordingCtx();
      const badView = {
        ...buildFloor3RoomView({
          playerX: gx,
          playerY: gy,
          patrolLanterns: [{ x: gx, y: gy, lightRadius: 3 }],
        }),
        playerX: bp.px as number,
        playerY: bp.py as number,
      };
      expect(
        () =>
          drawDungeonViewport(rec.ctx, badView, VIEWPORT.width, VIEWPORT.height, 0, {
            skipPlayerToken: true,
            cameraX: gx,
            cameraY: gy,
          }),
        `${bp.label}: must not throw`,
      ).not.toThrow();
      expect(rec.getSaveDepth(), `${bp.label}: balanced saveDepth`).toBe(0);
      expect(rec.getAlpha(), `${bp.label}: restored alpha`).toBe(1);

      const m = extractBeaconMetrics(rec.ops);
      expect(m.sparkX, `${bp.label}: centered X`).toBeCloseTo(originX + (gx + 0.5) * tileSize, 4);
      expect(m.sparkY, `${bp.label}: centered Y`).toBeCloseTo(originY + (gy + 0.5) * tileSize, 4);
      expect(m.octHalfW, `${bp.label}: 1.0x scale`).toBeCloseTo(fullOctHalfW, 4);
      expect(m.shadowEllipseCount, `${bp.label}: contact shadow kept`).toBe(1);
    }

    // 4b. Fog-of-war & unwalkable safety: player on explored / hidden / wall cell with patrol lantern emits ZERO leak.
    const occludedCases: readonly { readonly label: string; readonly override: CellOverride }[] = [
      { label: 'explored floor', override: { x: gx, y: gy, walkable: true, fog: 'explored' } },
      { label: 'hidden floor', override: { x: gx, y: gy, walkable: true, fog: 'hidden' } },
      { label: 'visible wall', override: { x: gx, y: gy, walkable: false, fog: 'visible' } },
    ];

    for (const oc of occludedCases) {
      const baseRec = createRecordingCtx();
      const withLanternRec = createRecordingCtx();
      drawDungeonViewport(
        baseRec.ctx,
        buildFloor3RoomView({
          playerX: gx,
          playerY: gy,
          overrides: [oc.override],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.35,
        { skipPlayerToken: true },
      );
      drawDungeonViewport(
        withLanternRec.ctx,
        buildFloor3RoomView({
          playerX: gx,
          playerY: gy,
          overrides: [oc.override],
          patrolLanterns: [{ x: gx, y: gy, lightRadius: 3 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.35,
        { skipPlayerToken: true },
      );
      expect(withLanternRec.getSaveDepth(), `${oc.label}: saveDepth === 0`).toBe(0);
      expect(withLanternRec.ops, `${oc.label}: zero Pass 2c / Pass 3 fog leak`).toEqual(baseRec.ops);
    }

    // 4c. Hostile alpha contexts tolerate player-overlapping patrol lantern hover cleanly
    const hostileModes: readonly HostileAlphaMode[] = [
      'readonly-getter',
      'throwing-getter-and-setter',
      'throwing-setter-only',
    ];
    for (const mode of hostileModes) {
      const hostileRec = createRecordingCtx(mode);
      const view = buildFloor3RoomView({
        playerX: gx,
        playerY: gy,
        patrolLanterns: [{ x: gx, y: gy, lightRadius: 3 }],
        duplicateCornerCell: true,
      });
      expect(
        () => drawDungeonViewport(hostileRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25),
        `hostile alpha (${mode}) must not throw`,
      ).not.toThrow();
      expect(hostileRec.getSaveDepth(), `hostile alpha (${mode}) saveDepth === 0`).toBe(0);
    }
  });
});
