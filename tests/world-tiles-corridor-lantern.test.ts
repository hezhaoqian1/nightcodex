import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { drawRoomMarker } from '../src/render/emblems';
import type { CorridorAxis, FloorNumber } from '../src/render/floorThemes';
import { PALETTE } from '../src/render/palette';
import {
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
} from '../src/render/tiles';

// =============================================================================
// Headless Canvas2D Recording Spy & Offscreen DOM Harness
// =============================================================================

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

function createRecordingCtx(): RecordingCtxHandle {
  const ops: RecordedOp[] = [];
  const styles: string[] = [];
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

  interface StackFrame {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    globalAlpha: number;
    globalCompositeOperation: string;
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
  let globalAlpha = 1;
  let globalCompositeOperation = 'source-over';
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
      alpha: globalAlpha,
      compositeOp: globalCompositeOperation,
      ...(op === 'stroke' || op === 'strokeRect' ? { lineWidth, lineCap, lineJoin } : {}),
    });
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
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        globalAlpha,
        globalCompositeOperation,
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
        globalAlpha = prev.globalAlpha;
        globalCompositeOperation = prev.globalCompositeOperation;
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
      ops.push({ op: 'scale', geometry: `scale(${x.toFixed(2)},${y.toFixed(2)})`, sx: x, sy: y });
    },
    rotate(a: number): void {
      ops.push({ op: 'rotate', geometry: `rotate(${a.toFixed(2)})` });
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
      ops.push({ op: 'moveTo', geometry: `moveTo(${wx.toFixed(1)},${wy.toFixed(1)})`, x: wx, y: wy });
    },
    lineTo(x: number, y: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      ops.push({ op: 'lineTo', geometry: `lineTo(${wx.toFixed(1)},${wy.toFixed(1)})`, x: wx, y: wy });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      ops.push({
        op: 'qCurve',
        geometry: `qCurve(${(tx + cpx * sx).toFixed(1)},${(ty + cpy * sy).toFixed(1)},${wx.toFixed(1)},${wy.toFixed(1)})`,
        x: wx,
        y: wy,
      });
    },
    bezierCurveTo(): void {
      ops.push({ op: 'bezier', geometry: 'bezier' });
    },
    arc(x: number, y: number, r: number, s: number, e: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      ops.push({
        op: 'arc',
        geometry: `arc(${wx.toFixed(1)},${wy.toFixed(1)},${r.toFixed(2)},${s.toFixed(2)},${e.toFixed(2)})`,
        x: wx,
        y: wy,
        r,
        sx,
        sy,
      });
    },
    rect(x: number, y: number, w: number, h: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      ops.push({
        op: 'rect',
        geometry: `rect(${wx.toFixed(1)},${wy.toFixed(1)},${(w * sx).toFixed(1)},${(h * sy).toFixed(1)})`,
        x: wx,
        y: wy,
      });
    },
    clip(): void {
      counts.clip += 1;
      ops.push({ op: 'clip', geometry: 'clip' });
    },
    fill(): void {
      counts.fill += 1;
      recordPaint('fill', 'fill', fillStyle);
    },
    stroke(): void {
      counts.stroke += 1;
      recordPaint('stroke', 'stroke', strokeStyle);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      counts.fillRect += 1;
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      recordPaint('fillRect', `fillRect(${wx.toFixed(1)},${wy.toFixed(1)},${(w * sx).toFixed(1)},${(h * sy).toFixed(1)})`, fillStyle);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      counts.strokeRect += 1;
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      recordPaint('strokeRect', `strokeRect(${wx.toFixed(1)},${wy.toFixed(1)},${(w * sx).toFixed(1)},${(h * sy).toFixed(1)})`, strokeStyle);
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      counts.clearRect += 1;
      ops.push({ op: 'clearRect', geometry: `clearRect(${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})` });
    },
    drawImage(_img: unknown, x: number, y: number, w?: number, h?: number): void {
      counts.drawImage += 1;
      ops.push({
        op: 'drawImage',
        geometry:
          w !== undefined && h !== undefined
            ? `drawImage(${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})`
            : `drawImage(${x.toFixed(1)},${y.toFixed(1)})`,
        alpha: globalAlpha,
        compositeOp: globalCompositeOperation,
      });
    },
    setLineDash(): void {},
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      const stops: string[] = [];
      const grad = {
        get __gradKey() {
          return `L(${x0.toFixed(1)},${y0.toFixed(1)}->${x1.toFixed(1)},${y1.toFixed(1)}:${stops.join(',')})`;
        },
        addColorStop(offset: number, color: string) {
          stops.push(`${offset}:${color}`);
        },
      };
      return grad;
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      const stops: string[] = [];
      const grad = {
        get __gradKey() {
          return `R(${x0.toFixed(1)},${y0.toFixed(1)},${r0.toFixed(1)}->${x1.toFixed(1)},${y1.toFixed(1)},${r1.toFixed(1)}:${stops.join(',')})`;
        },
        addColorStop(offset: number, color: string) {
          stops.push(`${offset}:${color}`);
        },
      };
      return grad;
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    ops,
    styles,
    counts,
    getSaveDepth: () => saveDepth,
    reset() {
      ops.length = 0;
      styles.length = 0;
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

interface SpyCanvas {
  width: number;
  height: number;
  readonly ctxHandle: RecordingCtxHandle;
  getContext(type: string): CanvasRenderingContext2D | null;
}

interface SpyDomHandle {
  readonly canvases: SpyCanvas[];
  readonly findStaticDungeonCanvas: () => SpyCanvas | undefined;
  readonly restore: () => void;
}

function installSpyDom(): SpyDomHandle {
  const g = globalThis as unknown as { document?: unknown };
  const prevDoc = g.document;
  const canvases: SpyCanvas[] = [];

  g.document = {
    createElement(tag: string) {
      if (tag !== 'canvas') return {};
      const ctxHandle = createRecordingCtx();
      const canvas: SpyCanvas = {
        width: 0,
        height: 0,
        ctxHandle,
        getContext(type: string) {
          return type === '2d' ? ctxHandle.ctx : null;
        },
      };
      canvases.push(canvas);
      return canvas;
    },
  };

  return {
    canvases,
    findStaticDungeonCanvas: () => canvases.find((c) => c.width > VIEWPORT.width),
    restore() {
      if (prevDoc === undefined) {
        delete g.document;
      } else {
        g.document = prevDoc;
      }
    },
  };
}

function extractTileClipBlock(
  ops: readonly RecordedOp[],
  tx: number,
  ty: number,
  tileSize: number,
): RecordedOp[] {
  const targetRect = `rect(${tx.toFixed(1)},${ty.toFixed(1)},${tileSize.toFixed(1)},${tileSize.toFixed(1)})`;
  let lastBlock: RecordedOp[] = [];
  for (let i = 0; i + 3 < ops.length; i += 1) {
    const op0 = ops[i];
    const op1 = ops[i + 1];
    const op2 = ops[i + 2];
    const op3 = ops[i + 3];
    if (
      op0 !== undefined &&
      op1 !== undefined &&
      op2 !== undefined &&
      op3 !== undefined &&
      op0.op === 'save' &&
      op1.op === 'beginPath' &&
      op2.op === 'rect' &&
      op2.geometry === targetRect &&
      op3.op === 'clip'
    ) {
      const block: RecordedOp[] = [];
      let depth = 0;
      let j = i;
      while (j < ops.length) {
        const cur = ops[j];
        if (cur === undefined) break;
        block.push(cur);
        if (cur.op === 'save') depth += 1;
        else if (cur.op === 'restore') {
          depth -= 1;
          if (depth === 0) break;
        }
        j += 1;
      }
      lastBlock = block;
    }
  }
  return lastBlock;
}

function extractUniqueRgbaStrings(styles: readonly string[]): string[] {
  const found = new Set<string>();
  const re = /rgba\([^)]+\)/g;
  for (const s of styles) {
    const matches = s.match(re);
    if (matches !== null) {
      for (const m of matches) {
        found.add(m);
      }
    }
  }
  return [...found].sort();
}

function pointToSegmentDist(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 0) {
    return Math.hypot(px - ax, py - ay);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  return Math.hypot(px - (ax + t * abx), py - (ay + t * aby));
}

function computeViewportGeometry(
  dungeonW: number,
  dungeonH: number,
  viewportW: number,
  viewportH: number,
): { readonly tileSize: number; readonly originX: number; readonly originY: number } {
  const rawTileSize = Math.floor(
    Math.min((viewportW * 0.72) / dungeonW, (viewportH * 0.76) / dungeonH),
  );
  const tileSize = Math.max(48, Math.min(64, rawTileSize));
  const focusX = (dungeonW - 1) * 0.5;
  const focusY = (dungeonH - 1) * 0.5;
  const originX = Math.round(viewportW * 0.5 - (focusX + 0.5) * tileSize);
  const originY = Math.round(viewportH * 0.5 - (focusY + 0.5) * tileSize);
  return { tileSize, originX, originY };
}

function renderTileRef(
  floor: FloorNumber,
  gx: number,
  gy: number,
  tx: number,
  ty: number,
  tileSize: number,
  axis: CorridorAxis,
  fog: FogState = 'visible',
): RecordedOp[] {
  const ref = createRecordingCtx();
  drawDungeonTile(
    ref.ctx,
    {
      floor,
      gridX: gx,
      gridY: gy,
      walkable: true,
      fog,
      marker: 'none',
      hasLantern: false,
      corridorAxis: axis,
    },
    tx,
    ty,
    tileSize,
    0,
  );
  expect(ref.getSaveDepth()).toBe(0);
  return ref.ops;
}

// =============================================================================
// Shared Teardown
// =============================================================================

let activeDom: SpyDomHandle | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// Finding 1 Part A: 3F Patrol Lantern Corner-Hover Offset Over Room Markers
// =============================================================================

describe('Finding 1 Part A: 3F Patrol Lantern beacon corner-hover offset over centered room markers', () => {
  const ALL_MARKERS: readonly Exclude<RoomMarker, 'none'>[] = [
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

  function buildMarkerRoomView(opts: {
    readonly width?: number;
    readonly height?: number;
    readonly markerAt?: {
      readonly x: number;
      readonly y: number;
      readonly marker: RoomMarker;
      readonly fog?: FogState;
      readonly hasLantern?: boolean;
    };
    readonly patrolLanterns?: readonly PatrolLanternRenderItem[];
    readonly duplicateCornerCell?: boolean;
  }): DungeonRenderView {
    const width = opts.width ?? 10;
    const height = opts.height ?? 8;
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const isWall = x === 0 || y === 0 || x === width - 1 || y === height - 1;
        const isTarget =
          opts.markerAt !== undefined && x === opts.markerAt.x && y === opts.markerAt.y;
        cells.push({
          x,
          y,
          walkable: !isWall,
          fog: isTarget && opts.markerAt.fog !== undefined ? opts.markerAt.fog : 'visible',
          marker: isTarget ? opts.markerAt.marker : 'none',
          hasLantern: isTarget && opts.markerAt.hasLantern === true,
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
      playerX: Number.NaN,
      playerY: Number.NaN,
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
    // Last 3 clips in direct mode are: Pass 2c (visibleWalkableCells), Pass 3 walkable clip, Pass 3 wall clip.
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

  function extractOuterOctagonHalfWidth(pass2cOps: readonly RecordedOp[]): number | undefined {
    let currentPoly: { readonly x: number; readonly y: number }[] = [];
    for (let i = 0; i < pass2cOps.length; i += 1) {
      const op = pass2cOps[i];
      if (op === undefined) continue;
      if (op.op === 'beginPath') {
        currentPoly = [];
      } else if ((op.op === 'moveTo' || op.op === 'lineTo') && op.x !== undefined && op.y !== undefined) {
        currentPoly.push({ x: op.x, y: op.y });
      } else if (op.op === 'closePath' && currentPoly.length === 8) {
        let minX = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        for (const pt of currentPoly) {
          if (pt.x < minX) minX = pt.x;
          if (pt.x > maxX) maxX = pt.x;
        }
        return (maxX - minX) * 0.5;
      }
    }
    return undefined;
  }

  function assertBeaconBoundsAndClearance(
    pass2cOps: readonly RecordedOp[],
    tx: number,
    ty: number,
    tileSize: number,
    label: string,
    opts?: {
      readonly expectedSide?: 'right' | 'left';
      readonly marker?: Exclude<RoomMarker, 'none'>;
    },
  ): void {
    const tileCx = tx + tileSize * 0.5;
    const tileCy = ty + tileSize * 0.5;
    const lw = Math.max(1.35, 1.7 * (tileSize / TILE_METRICS.size));
    const markerRadius = tileSize * (0.9 * 0.48 * 0.42) + lw * 0.5;
    const expectedSide = opts?.expectedSide ?? 'right';
    const eps = 1e-4;

    // Collect actual rendered painted points from drawRoomMarker when a marker kind is supplied,
    // including conservative half-stroke + square-cap expansion for stroked primitives.
    const realMarkerSamples: { readonly x: number; readonly y: number; readonly pad: number }[] = [];
    if (opts?.marker !== undefined) {
      const mRec = createRecordingCtx();
      drawRoomMarker(mRec.ctx, opts.marker, tileCx, tileCy, tileSize * 0.48, { lineWidth: lw });
      let pendingPts: { readonly x: number; readonly y: number }[] = [];
      let pendingArcs: { readonly x: number; readonly y: number; readonly r: number }[] = [];
      for (let i = 0; i < mRec.ops.length; i += 1) {
        const op = mRec.ops[i];
        if (op === undefined) continue;
        if (op.op === 'beginPath') {
          pendingPts = [];
          pendingArcs = [];
        } else if ((op.op === 'moveTo' || op.op === 'lineTo' || op.op === 'qCurve') && op.x !== undefined && op.y !== undefined) {
          pendingPts.push({ x: op.x, y: op.y });
        } else if (op.op === 'arc' && op.x !== undefined && op.y !== undefined && op.r !== undefined) {
          pendingArcs.push({ x: op.x, y: op.y, r: op.r * Math.max(Math.abs(op.sx ?? 1), Math.abs(op.sy ?? 1)) });
        } else if (op.op === 'strokeRect' && op.geometry.startsWith('strokeRect(')) {
          const m = op.geometry.match(/^strokeRect\((-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)\)$/);
          if (m !== null) {
            const rx = Number(m[1]);
            const ry = Number(m[2]);
            const rw = Number(m[3]);
            const rh = Number(m[4]);
            const halfW = (op.lineWidth ?? lw) * 0.5;
            realMarkerSamples.push(
              { x: rx - halfW, y: ry - halfW, pad: 0 },
              { x: rx + rw + halfW, y: ry - halfW, pad: 0 },
              { x: rx - halfW, y: ry + rh + halfW, pad: 0 },
              { x: rx + rw + halfW, y: ry + rh + halfW, pad: 0 },
            );
          }
        } else if (op.op === 'fill' || op.op === 'stroke') {
          const halfW = op.op === 'stroke' ? (op.lineWidth ?? lw) * 0.5 : 0;
          // Square caps & mitered corners extend up to sqrt(2) * halfW from stroke endpoints/vertices
          const capPad =
            op.op === 'stroke' && (op.lineCap === 'square' || op.lineJoin === 'miter')
              ? halfW * Math.SQRT2
              : halfW;
          for (const pt of pendingPts) {
            realMarkerSamples.push({ x: pt.x, y: pt.y, pad: capPad });
          }
          for (const arc of pendingArcs) {
            realMarkerSamples.push({ x: arc.x, y: arc.y, pad: arc.r + halfW });
          }
        }
      }
      expect(realMarkerSamples.length, `${label}: real marker samples captured`).toBeGreaterThan(0);
    }

    // 1. Locate parchment spark arc (ember center of the beacon)
    let sparkX: number | undefined;
    let sparkY: number | undefined;
    for (let i = 1; i < pass2cOps.length; i += 1) {
      const op = pass2cOps[i];
      const prev = pass2cOps[i - 1];
      if (
        op !== undefined &&
        prev !== undefined &&
        op.op === 'fill' &&
        op.style === PALETTE.textPrimary &&
        prev.op === 'arc'
      ) {
        sparkX = prev.x;
        sparkY = prev.y;
      }
    }
    expect(sparkX, `${label}: spark arc X present`).toBeDefined();
    expect(sparkY, `${label}: spark arc Y present`).toBeDefined();
    if (sparkX === undefined || sparkY === undefined) {
      return;
    }

    // Must hover in the upper-right (or upper-left when sconce-mirrored) quadrant
    if (expectedSide === 'right') {
      expect(sparkX, `${label}: beacon must shift right of tile center`).toBeGreaterThan(
        tileCx + tileSize * 0.2,
      );
    } else {
      expect(sparkX, `${label}: beacon must shift left of tile center to avoid sconce`).toBeLessThan(
        tileCx - tileSize * 0.2,
      );
    }
    expect(sparkY, `${label}: beacon must shift above tile center`).toBeLessThan(
      tileCy - tileSize * 0.2,
    );

    // 2. Collect ALL octagon cage vertices (moveTo + 7 lineTo before closePath) and verify
    //    both strict tile-bounds containment AND strictly positive painted clearance from markerRadius
    //    AND from EVERY actual rendered drawRoomMarker primitive!
    let currentPoly: { readonly x: number; readonly y: number }[] = [];
    const octagons: {
      readonly pts: readonly { readonly x: number; readonly y: number }[];
      readonly maxInkLineWidth: number;
    }[] = [];
    for (let i = 0; i < pass2cOps.length; i += 1) {
      const op = pass2cOps[i];
      if (op === undefined) continue;
      if (op.op === 'beginPath') {
        currentPoly = [];
      } else if ((op.op === 'moveTo' || op.op === 'lineTo') && op.x !== undefined && op.y !== undefined) {
        currentPoly.push({ x: op.x, y: op.y });
      } else if (op.op === 'closePath' && currentPoly.length === 8) {
        // Inspect following strokes for this octagon path to capture the ink outline width
        let maxLw = 0;
        for (let k = i + 1; k < pass2cOps.length; k += 1) {
          const next = pass2cOps[k];
          if (next === undefined || next.op === 'beginPath') break;
          if (next.op === 'stroke' && next.lineWidth !== undefined && next.lineWidth > maxLw) {
            maxLw = next.lineWidth;
          }
        }
        octagons.push({ pts: [...currentPoly], maxInkLineWidth: maxLw });
      }
    }
    expect(octagons.length, `${label}: outer + inner octagon cages drawn`).toBe(2);

    const outerOct = octagons[0];
    expect(outerOct, `${label}: outer octagon present`).toBeDefined();
    if (outerOct !== undefined) {
      // Miter-adjusted outer half-stroke for an 8-sided regular octagon (1 / cos(pi/8) = 1.0824)
      const halfStrokeMiter = outerOct.maxInkLineWidth * 0.5 * 1.0824;
      for (let k = 0; k < outerOct.pts.length; k += 1) {
        const a = outerOct.pts[k];
        const b = outerOct.pts[(k + 1) % outerOct.pts.length];
        if (a === undefined || b === undefined) continue;
        expect(a.x - halfStrokeMiter, `${label}: octagon left inside tile`).toBeGreaterThanOrEqual(tx - eps);
        expect(a.x + halfStrokeMiter, `${label}: octagon right inside tile`).toBeLessThanOrEqual(
          tx + tileSize + eps,
        );
        expect(a.y - halfStrokeMiter, `${label}: octagon top inside tile`).toBeGreaterThanOrEqual(ty - eps);
        expect(a.y + halfStrokeMiter, `${label}: octagon bottom inside tile`).toBeLessThanOrEqual(
          ty + tileSize + eps,
        );

        const edgeDist = pointToSegmentDist(tileCx, tileCy, a.x, a.y, b.x, b.y);
        const paintedClearance = edgeDist - halfStrokeMiter - markerRadius;
        expect(
          paintedClearance,
          `${label}: octagon edge ${k} must have strictly positive painted clearance from centered marker`,
        ).toBeGreaterThan(0);

        for (const sample of realMarkerSamples) {
          const glyphDist = pointToSegmentDist(sample.x, sample.y, a.x, a.y, b.x, b.y);
          expect(
            glyphDist - halfStrokeMiter - sample.pad,
            `${label}: octagon edge ${k} must have strictly positive painted clearance from real ${opts?.marker} glyph point (${sample.x.toFixed(1)},${sample.y.toFixed(1)})`,
          ).toBeGreaterThan(0);
        }
      }
    }

    // 3. Verify EVERY arc (ground shadow ellipse, outer aura, bail ring, finial dot, ember cores)
    //    stays strictly inside [tx, tx + tileSize] x [ty, ty + tileSize], and opaque/shadow arcs stay clear of marker.
    let opaqueArcCount = 0;
    for (let i = 0; i < pass2cOps.length; i += 1) {
      const op = pass2cOps[i];
      if (op === undefined || op.op !== 'arc') continue;
      if (op.x === undefined || op.y === undefined || op.r === undefined) continue;
      const rx = op.r * Math.abs(op.sx ?? 1);
      const ry = op.r * Math.abs(op.sy ?? 1);
      // Look ahead for stroke lineWidth if this arc is stroked (e.g. bail ring)
      let strokePad = 0;
      let isTranslucentAura = false;
      for (let k = i + 1; k < pass2cOps.length; k += 1) {
        const next = pass2cOps[k];
        if (next === undefined || next.op === 'beginPath') break;
        if (next.op === 'stroke' && next.lineWidth !== undefined) {
          strokePad = Math.max(strokePad, next.lineWidth * 0.5);
        }
        if (
          next.op === 'fill' &&
          next.style === PALETTE.amberPrimary &&
          next.alpha !== undefined &&
          next.alpha < 0.5
        ) {
          isTranslucentAura = true;
        }
      }

      expect(op.x - rx - strokePad, `${label}: arc left inside tile`).toBeGreaterThanOrEqual(tx - eps);
      expect(op.x + rx + strokePad, `${label}: arc right inside tile`).toBeLessThanOrEqual(
        tx + tileSize + eps,
      );
      expect(op.y - ry - strokePad, `${label}: arc top inside tile`).toBeGreaterThanOrEqual(ty - eps);
      expect(op.y + ry + strokePad, `${label}: arc bottom inside tile`).toBeLessThanOrEqual(
        ty + tileSize + eps,
      );

      if (!isTranslucentAura) {
        opaqueArcCount += 1;
        // Mathematically conservative clearance check via ellipse support-function radius
        // h(u) = hypot(ux * rx, uy * ry) >= dirR (exact for circles rx === ry; guarantees
        // dist - h(u) <= true Euclidean distance to the ellipse, eliminating false-positive passes).
        const dx = op.x - tileCx;
        const dy = op.y - tileCy;
        const centerDist = Math.hypot(dx, dy);
        const supportR =
          centerDist > 0
            ? Math.hypot((dx / centerDist) * rx, (dy / centerDist) * ry)
            : Math.max(rx, ry);
        expect(
          centerDist - supportR - strokePad - markerRadius,
          `${label}: opaque/shadow arc at (${op.x.toFixed(1)},${op.y.toFixed(1)}) must clear centered marker`,
        ).toBeGreaterThan(0);

        for (const sample of realMarkerSamples) {
          const sdx = op.x - sample.x;
          const sdy = op.y - sample.y;
          const sampleDist = Math.hypot(sdx, sdy);
          const sampleSupportR =
            sampleDist > 0
              ? Math.hypot((sdx / sampleDist) * rx, (sdy / sampleDist) * ry)
              : Math.max(rx, ry);
          expect(
            sampleDist - sampleSupportR - strokePad - sample.pad,
            `${label}: opaque/shadow arc at (${op.x.toFixed(1)},${op.y.toFixed(1)}) must clear real ${opts?.marker} glyph point (${sample.x.toFixed(1)},${sample.y.toFixed(1)})`,
          ).toBeGreaterThan(0);
        }
      }
    }
    expect(opaqueArcCount, `${label}: opaque/shadow beacon arcs verified`).toBeGreaterThanOrEqual(7);
  }

  it('offsets 3F patrol lantern beacon to compact upper-right corner across all 11 RoomMarkers with strictly positive painted clearance and tile-bounds containment at peak bob (48px & 64px, full & reducedMotion)', () => {
    const viewports = [
      { label: '64px', width: VIEWPORT.width, height: VIEWPORT.height, gridW: 10, gridH: 8 },
      { label: '48px', width: VIEWPORT.width, height: VIEWPORT.height, gridW: 20, gridH: 13 },
    ] as const;

    // Timestamps explicitly covering reducedMotion (0), peak upward bob (sin = -1), peak downward bob (sin = +1),
    // simultaneous peak-upward-bob + peak-breath-aura (t ~= 5.57), and mid-phase
    const peakDownT = Math.PI / 2 / 3.1;
    const peakUpT = (3 * Math.PI) / 2 / 3.1;
    const peakUpAndMaxBreathT = 5.57;
    const sampleTimes = [0, peakUpT, peakDownT, peakUpAndMaxBreathT, 0.73, 2.41] as const;

    for (const vp of viewports) {
      const { tileSize, originX, originY } = computeViewportGeometry(
        vp.gridW,
        vp.gridH,
        vp.width,
        vp.height,
      );
      const gx = 3;
      const gy = 3;
      const tx = originX + gx * tileSize;
      const ty = originY + gy * tileSize;

      for (const marker of ALL_MARKERS) {
        const view = buildMarkerRoomView({
          width: vp.gridW,
          height: vp.gridH,
          markerAt: { x: gx, y: gy, marker },
          patrolLanterns: [{ x: gx, y: gy, lightRadius: 3 }],
        });
        for (const t of sampleTimes) {
          const rec = createRecordingCtx();
          drawDungeonViewport(rec.ctx, view, vp.width, vp.height, t, { skipPlayerToken: true });
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.ctx.globalAlpha).toBe(1);

          const pass2cOps = extractPass2cOps(rec.ops);
          assertBeaconBoundsAndClearance(
            pass2cOps,
            tx,
            ty,
            tileSize,
            `${vp.label} marker=${marker} t=${t.toFixed(2)}`,
            { marker },
          );

          // Pass 3 radial light pool remains active (walkable + wall clips) and centered on tile center
          const lighterFills = rec.ops.filter((o) => o.compositeOp === 'lighter' && o.op === 'fill');
          expect(lighterFills.length).toBe(2);
          const poolArcs: RecordedOp[] = [];
          for (let i = 1; i < rec.ops.length; i += 1) {
            const cur = rec.ops[i];
            const prev = rec.ops[i - 1];
            if (
              cur !== undefined &&
              prev !== undefined &&
              cur.compositeOp === 'lighter' &&
              cur.op === 'fill' &&
              prev.op === 'arc'
            ) {
              poolArcs.push(prev);
            }
          }
          expect(poolArcs.length).toBe(2);
          for (const pa of poolArcs) {
            expect(pa.x).toBeCloseTo(tx + tileSize * 0.5, 4);
            expect(pa.y).toBeCloseTo(ty + tileSize * 0.5, 4);
          }
        }
      }
    }
  });

  it('keeps unmarked tiles centered at 1.0x scale, supports allCells fallback & fractional glides, blocks hidden/explored leaks, and causes zero WITH_ALPHA_CACHE churn', () => {
    const { tileSize, originX, originY } = computeViewportGeometry(
      10,
      8,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const gx = 3;
    const gy = 3;
    const tx = originX + gx * tileSize;
    const ty = originY + gy * tileSize;

    // 1. Negative control: unmarked tile ('none') keeps beacon centered at (tx + 0.5*tileSize, ty + 0.5*tileSize)
    const unmarkedRec = createRecordingCtx();
    drawDungeonViewport(
      unmarkedRec.ctx,
      buildMarkerRoomView({
        markerAt: { x: gx, y: gy, marker: 'none' },
        patrolLanterns: [{ x: gx, y: gy, lightRadius: 3 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0,
      { skipPlayerToken: true },
    );
    const unmarkedPass2c = extractPass2cOps(unmarkedRec.ops);
    let unmarkedSparkX: number | undefined;
    let unmarkedSparkY: number | undefined;
    for (let i = 1; i < unmarkedPass2c.length; i += 1) {
      const cur = unmarkedPass2c[i];
      const prev = unmarkedPass2c[i - 1];
      if (cur !== undefined && prev !== undefined && cur.op === 'fill' && cur.style === PALETTE.textPrimary && prev.op === 'arc') {
        unmarkedSparkX = prev.x;
        unmarkedSparkY = prev.y;
      }
    }
    const expectedFullOctHalfW = 0.24 * tileSize * Math.cos(Math.PI / 8);
    expect(unmarkedRec.getSaveDepth()).toBe(0);
    expect(unmarkedSparkX).toBeCloseTo(tx + tileSize * 0.5, 4);
    expect(unmarkedSparkY).toBeCloseTo(ty + tileSize * 0.5, 4);
    const unmarkedOctHalfW = extractOuterOctagonHalfWidth(unmarkedPass2c);
    expect(unmarkedOctHalfW, 'unmarked tile outer octagon half-width present').toBeDefined();
    expect(unmarkedOctHalfW, 'unmarked tile keeps 1.0x octagon scale rather than 0.48x').toBeCloseTo(
      expectedFullOctHalfW,
      4,
    );

    // 2. allCells fallback path (duplicate corner cell disables gridCells): still offsets over 'exit'
    //    and non-zero phaseIndex at t=0 (reducedMotion) stays strictly within bounds & clear of marker.
    const fallbackRec = createRecordingCtx();
    drawDungeonViewport(
      fallbackRec.ctx,
      buildMarkerRoomView({
        markerAt: { x: gx, y: gy, marker: 'exit' },
        patrolLanterns: [
          { x: 99, y: 99, lightRadius: 3 }, // off-grid index 0 so marked lantern gets phaseIndex = 1 (sin(1.7) ~= +0.992 at t=0!)
          { x: gx, y: gy, lightRadius: 3 },
        ],
        duplicateCornerCell: true,
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0,
      { skipPlayerToken: true },
    );
    expect(fallbackRec.getSaveDepth()).toBe(0);
    assertBeaconBoundsAndClearance(
      extractPass2cOps(fallbackRec.ops),
      tx,
      ty,
      tileSize,
      'allCells fallback exit marker (phaseIndex=1, t=0)',
      { marker: 'exit' },
    );

    // 3. Fractional glide over a marked tile ({ x: 3.22, y: 2.85 } -> rounds to (3, 3))
    //    must still clamp strictly inside tile (3, 3) and clear its centered marker.
    const fracRec = createRecordingCtx();
    drawDungeonViewport(
      fracRec.ctx,
      buildMarkerRoomView({
        markerAt: { x: gx, y: gy, marker: 'relic' },
        patrolLanterns: [{ x: 3.22, y: 2.85, lightRadius: 3 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.4,
      { skipPlayerToken: true },
    );
    expect(fracRec.getSaveDepth()).toBe(0);
    assertBeaconBoundsAndClearance(
      extractPass2cOps(fracRec.ops),
      tx,
      ty,
      tileSize,
      'fractional glide over relic marker',
      { marker: 'relic' },
    );

    // 4. Hidden / explored marked tiles emit ZERO Pass 2c / Pass 3 ops (zero fog leak)
    for (const hiddenFog of ['hidden', 'explored'] as const) {
      const baseRec = createRecordingCtx();
      const withLanternRec = createRecordingCtx();
      drawDungeonViewport(
        baseRec.ctx,
        buildMarkerRoomView({ markerAt: { x: gx, y: gy, marker: 'vault', fog: hiddenFog } }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      );
      drawDungeonViewport(
        withLanternRec.ctx,
        buildMarkerRoomView({
          markerAt: { x: gx, y: gy, marker: 'vault', fog: hiddenFog },
          patrolLanterns: [{ x: gx, y: gy, lightRadius: 3 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      );
      expect(withLanternRec.ops).toEqual(baseRec.ops);
    }

    // 5. Cached offscreen path: zero static redraws & zero WITH_ALPHA_CACHE churn moving between
    //    unmarked and marked tiles across multiple animated frames!
    activeDom = installSpyDom();
    const firstMain = createRecordingCtx();
    drawDungeonViewport(
      firstMain.ctx,
      buildMarkerRoomView({
        markerAt: { x: gx, y: gy, marker: 'sanctuary' },
        patrolLanterns: [{ x: gx, y: gy, lightRadius: 3 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0,
      { skipPlayerToken: true },
    );
    const sc = activeDom.findStaticDungeonCanvas();
    expect(sc).toBeDefined();
    if (sc === undefined) return;
    sc.ctxHandle.reset();

    let refRgba: string[] | null = null;
    const frames: readonly { readonly x: number; readonly y: number; readonly t: number }[] = [
      { x: 3, y: 3, t: 0.1 },
      { x: 3, y: 3, t: 0.45 },
      { x: 4, y: 3, t: 0.88 },
      { x: 3, y: 3, t: 1.32 },
    ];
    for (const f of frames) {
      const frameRec = createRecordingCtx();
      drawDungeonViewport(
        frameRec.ctx,
        buildMarkerRoomView({
          markerAt: { x: gx, y: gy, marker: 'sanctuary' },
          patrolLanterns: [{ x: f.x, y: f.y, lightRadius: 3 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        f.t,
        { skipPlayerToken: true },
      );
      expect(frameRec.getSaveDepth()).toBe(0);
      const rgba = extractUniqueRgbaStrings(frameRec.styles);
      if (refRgba === null) {
        refRgba = rgba;
      } else {
        expect(rgba, `frame t=${f.t} must not churn withAlpha rgba strings`).toEqual(refRgba);
      }
    }
    expect(sc.ctxHandle.counts.clearRect).toBe(0);
    expect(sc.ctxHandle.counts.stroke).toBe(0);
    activeDom.restore();
    disposeTileCaches();
    activeDom = null;

    // 6. Walkable floor sconce (hasLantern: true at upper-right 0.84,0.17) on a marked tile:
    //    patrol lantern must mirror to the upper-left corner so it clears BOTH the centered marker
    //    AND the upper-right sconce, staying strictly inside tile bounds!
    const sconceRec = createRecordingCtx();
    drawDungeonViewport(
      sconceRec.ctx,
      buildMarkerRoomView({
        markerAt: { x: gx, y: gy, marker: 'boss', hasLantern: true },
        patrolLanterns: [{ x: gx, y: gy, lightRadius: 3 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      Math.PI / 2 / 3.1,
      { skipPlayerToken: true },
    );
    expect(sconceRec.getSaveDepth()).toBe(0);
    expect(
      sconceRec.counts.drawImage,
      'subtest 6 runs in direct mode without leaked offscreen DOM',
    ).toBe(0);
    assertBeaconBoundsAndClearance(
      extractPass2cOps(sconceRec.ops),
      tx,
      ty,
      tileSize,
      'marked tile with walkable sconce mirrors to upper-left',
      { expectedSide: 'left', marker: 'boss' },
    );

    // 7. Prototype-property marker resilience ('toString' / 'constructor'):
    //    must never throw and must treat as unmarked (centered at 1.0x scale).
    for (const protoMarker of ['toString', 'constructor'] as const) {
      const protoRec = createRecordingCtx();
      expect(() =>
        drawDungeonViewport(
          protoRec.ctx,
          buildMarkerRoomView({
            markerAt: { x: gx, y: gy, marker: protoMarker as unknown as RoomMarker },
            patrolLanterns: [{ x: gx, y: gy, lightRadius: 3 }],
          }),
          VIEWPORT.width,
          VIEWPORT.height,
          0,
          { skipPlayerToken: true },
        ),
      ).not.toThrow();
      expect(protoRec.getSaveDepth()).toBe(0);
      expect(
        protoRec.counts.drawImage,
        `${protoMarker}: runs in direct mode without leaked offscreen DOM`,
      ).toBe(0);
      const protoPass2c = extractPass2cOps(protoRec.ops);
      let protoSparkX: number | undefined;
      let protoSparkY: number | undefined;
      for (let i = 1; i < protoPass2c.length; i += 1) {
        const cur = protoPass2c[i];
        const prev = protoPass2c[i - 1];
        if (
          cur !== undefined &&
          prev !== undefined &&
          cur.op === 'fill' &&
          cur.style === PALETTE.textPrimary &&
          prev.op === 'arc'
        ) {
          protoSparkX = prev.x;
          protoSparkY = prev.y;
        }
      }
      expect(protoSparkX, `${protoMarker}: spark X centered`).toBeCloseTo(tx + tileSize * 0.5, 4);
      expect(protoSparkY, `${protoMarker}: spark Y centered`).toBeCloseTo(ty + tileSize * 0.5, 4);
      const protoOctHalfW = extractOuterOctagonHalfWidth(protoPass2c);
      expect(protoOctHalfW, `${protoMarker}: outer octagon half-width present`).toBeDefined();
      expect(protoOctHalfW, `${protoMarker}: keeps 1.0x octagon scale`).toBeCloseTo(
        expectedFullOctHalfW,
        4,
      );
    }
  });
});

// =============================================================================
// Finding 3: resolveTileCorridorAxis & StaticDungeonCache Parity
// =============================================================================

describe('Finding 3: resolveTileCorridorAxis FOV-tip retention, T-junction continuity, L-bend symmetry, zero fog leak & StaticDungeonCache parity', () => {
  const GRID_W = 14;
  const GRID_H = 11;

  function buildCorridorTopologyView(
    floor: FloorNumber,
    opts?: {
      readonly fogOverride?: (x: number, y: number) => FogState | undefined;
      readonly isCorridorOverride?: (x: number, y: number, base: boolean | undefined) => boolean | undefined;
      readonly walkableOverride?: (x: number, y: number, base: boolean) => boolean;
      readonly duplicateCornerCell?: boolean;
    },
  ): DungeonRenderView {
    // 14x11 layout with clean distinct topologies:
    // - Straight horizontal corridor: y = 2, x in [2..5] (walls at y=1, y=3)
    // - Horizontal T-junction: (9, 2) with W=(8,2), E=(10,2), S=(9,3) corridors, N=(9,1) wall
    // - Straight vertical corridor: x = 2, y in [5..8] (walls at x=1, x=3)
    // - Vertical T-junction: (6, 6) with N=(6,5), S=(6,7), E=(7,6) corridors, W=(5,6) wall
    // - 90-deg L-bend: (10, 6) with W=(9,6) and S=(10,7) corridors, N=(10,5) & E=(11,6) walls
    // - 4-way '+' crossroads: (10, 8) with N=(10,7), S=(10,9), W=(9,8), E=(11,8) corridors
    const corridorCoords = new Set<string>([
      '2,2', '3,2', '4,2', '5,2',
      '8,2', '9,2', '10,2', '9,3',
      '2,5', '2,6', '2,7', '2,8',
      '6,5', '6,6', '6,7', '7,6',
      '9,6', '10,6', '10,7',
      '9,8', '10,8', '11,8', '10,9',
    ]);

    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < GRID_H; y += 1) {
      for (let x = 0; x < GRID_W; x += 1) {
        const key = `${x},${y}`;
        const baseWalkable = corridorCoords.has(key);
        const walkable = opts?.walkableOverride?.(x, y, baseWalkable) ?? baseWalkable;
        const baseIsCorr: boolean | undefined = baseWalkable ? true : undefined;
        const isCorridor = opts?.isCorridorOverride
          ? opts.isCorridorOverride(x, y, baseIsCorr)
          : baseIsCorr;
        const fog = opts?.fogOverride?.(x, y) ?? 'visible';
        cells.push({
          x,
          y,
          walkable,
          fog,
          marker: 'none',
          hasLantern: false,
          ...(isCorridor !== undefined ? { isCorridor } : {}),
        });
      }
    }
    if (opts?.duplicateCornerCell === true) {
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
      floor,
      width: GRID_W,
      height: GRID_H,
      playerX: Number.NaN,
      playerY: Number.NaN,
      cells,
    };
  }

  function renderColdAndExtract(
    view: DungeonRenderView,
    gx: number,
    gy: number,
  ): RecordedOp[] {
    disposeTileCaches();
    if (activeDom !== null) {
      activeDom.restore();
    }
    activeDom = installSpyDom();
    const { tileSize, originX, originY } = computeViewportGeometry(
      view.width,
      view.height,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pad = tileSize * 2;
    const drawOriginX = originX + pad;
    const drawOriginY = originY + pad;

    const main = createRecordingCtx();
    drawDungeonViewport(main.ctx, view, VIEWPORT.width, VIEWPORT.height, 0, {
      skipPlayerToken: true,
    });
    const sc = activeDom.findStaticDungeonCanvas();
    expect(sc).toBeDefined();
    if (sc === undefined) return [];
    expect(sc.ctxHandle.getSaveDepth()).toBe(0);
    return extractTileClipBlock(
      sc.ctxHandle.ops,
      drawOriginX + gx * tileSize,
      drawOriginY + gy * tileSize,
      tileSize,
    );
  }

  it('retains corridor axis at straight-corridor FOV tips (zero pop-in morphing) and T-junction through-runs while keeping L-bends & 4-way crossroads symmetrical across Floors 1-5', () => {
    const { tileSize, originX, originY } = computeViewportGeometry(
      GRID_W,
      GRID_H,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pad = tileSize * 2;
    const drawOriginX = originX + pad;
    const drawOriginY = originY + pad;

    for (const floor of [1, 2, 3, 4, 5] as const) {
      // Hide flanking walls at straight-corridor FOV tips:
      // - Horizontal tip (4,2): hide BOTH flanking walls (4,1) & (4,3) and ahead tile (5,2)
      // - Vertical tip (2,7): hide BOTH flanking walls (1,7) & (3,7) and ahead tile (2,8)
      const tipView = buildCorridorTopologyView(floor, {
        fogOverride: (x, y) => {
          if ((x === 4 && (y === 1 || y === 3)) || (x === 5 && y === 2)) return 'hidden';
          if ((y === 7 && (x === 1 || x === 3)) || (x === 2 && y === 8)) return 'hidden';
          return 'visible';
        },
      });

      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
      }
      activeDom = installSpyDom();
      const main = createRecordingCtx();
      drawDungeonViewport(main.ctx, tipView, VIEWPORT.width, VIEWPORT.height, 0, {
        skipPlayerToken: true,
      });
      const sc = activeDom.findStaticDungeonCanvas();
      expect(sc).toBeDefined();
      if (sc === undefined) return;
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);

      const expectations: readonly (readonly [string, number, number, CorridorAxis])[] = [
        ['Horizontal FOV tip (hidden N/S flanks)', 4, 2, 'horizontal'],
        ['Vertical FOV tip (hidden W/E flanks)', 2, 7, 'vertical'],
        ['Horizontal T-junction through-run', 9, 2, 'horizontal'],
        ['Vertical T-junction through-run', 6, 6, 'vertical'],
        ['90-deg L-bend symmetrical corner landing', 10, 6, 'none'],
        ['4-way crossroads symmetrical hub', 10, 8, 'none'],
      ];

      for (const [label, gx, gy, expectedAxis] of expectations) {
        const tx = drawOriginX + gx * tileSize;
        const ty = drawOriginY + gy * tileSize;
        const rendered = extractTileClipBlock(sc.ctxHandle.ops, tx, ty, tileSize);
        const ref = renderTileRef(floor, gx, gy, tx, ty, tileSize, expectedAxis);
        expect(rendered, `${floor}F ${label} (${gx},${gy}) -> ${expectedAxis}`).toEqual(ref);
      }

      // Verify zero pop-in morphing on straight FOV tip when its hidden flanking walls reveal!
      const revealedView = buildCorridorTopologyView(floor);
      const revealedHorizTip = renderColdAndExtract(revealedView, 4, 2);
      const revealedVertTip = renderColdAndExtract(revealedView, 2, 7);
      expect(revealedHorizTip, `${floor}F (4,2) after flank reveal stays horizontal`).toEqual(
        renderTileRef(floor, 4, 2, drawOriginX + 4 * tileSize, drawOriginY + 2 * tileSize, tileSize, 'horizontal'),
      );
      expect(revealedVertTip, `${floor}F (2,7) after flank reveal stays vertical`).toEqual(
        renderTileRef(floor, 2, 7, drawOriginX + 2 * tileSize, drawOriginY + 7 * tileSize, tileSize, 'vertical'),
      );

      // Verify cellLookup Map fallback path matches gridCells 100%
      const mapTipView = buildCorridorTopologyView(floor, {
        duplicateCornerCell: true,
        fogOverride: (x, y) => {
          if ((x === 4 && (y === 1 || y === 3)) || (x === 5 && y === 2)) return 'hidden';
          return 'visible';
        },
      });
      expect(
        renderColdAndExtract(mapTipView, 4, 2),
        `${floor}F cellLookup fallback FOV tip (4,2) must stay horizontal`,
      ).toEqual(
        renderTileRef(floor, 4, 2, drawOriginX + 4 * tileSize, drawOriginY + 2 * tileSize, tileSize, 'horizontal'),
      );
      expect(
        renderColdAndExtract(mapTipView, 9, 2),
        `${floor}F cellLookup fallback T-junction (9,2) must stay horizontal`,
      ).toEqual(
        renderTileRef(floor, 9, 2, drawOriginX + 9 * tileSize, drawOriginY + 2 * tileSize, tileSize, 'horizontal'),
      );
    }
  });

  it('guarantees zero hidden-fog leakage and respects explicit isCorridor=false & legacy isCorridor=undefined boundaries', () => {
    const { tileSize, originX, originY } = computeViewportGeometry(
      GRID_W,
      GRID_H,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pad = tileSize * 2;
    const drawOriginX = originX + pad;
    const drawOriginY = originY + pad;

    for (const floor of [1, 3, 5] as const) {
      // Visible tile (4,2) has isCorridor: true, north wall (4,1) visible, south wall (4,3) hidden,
      // west (3,2) hidden, east (5,2) hidden. Mutating the hidden east tile (5,2) between
      // hidden corridor / hidden room / hidden wall MUST produce 100% identical rendering on (4,2)!
      const buildFogProbe = (eastMode: 'hidden_corridor' | 'hidden_room' | 'hidden_wall') =>
        buildCorridorTopologyView(floor, {
          fogOverride: (x, y) => {
            if (x === 4 && y === 2) return 'visible';
            if (x === 4 && y === 1) return 'visible';
            return 'hidden';
          },
          walkableOverride: (x, y, base) => {
            if (x === 5 && y === 2) return eastMode !== 'hidden_wall';
            return base;
          },
          isCorridorOverride: (x, y, base) => {
            if (x === 5 && y === 2) {
              return eastMode === 'hidden_corridor'
                ? true
                : eastMode === 'hidden_room'
                  ? false
                  : undefined;
            }
            return base;
          },
        });

      const opsHiddenCorr = renderColdAndExtract(buildFogProbe('hidden_corridor'), 4, 2);
      const opsHiddenRoom = renderColdAndExtract(buildFogProbe('hidden_room'), 4, 2);
      const opsHiddenWall = renderColdAndExtract(buildFogProbe('hidden_wall'), 4, 2);
      const roomRef = renderTileRef(
        floor,
        4,
        2,
        drawOriginX + 4 * tileSize,
        drawOriginY + 2 * tileSize,
        tileSize,
        'none',
      );
      expect(opsHiddenCorr, `${floor}F hidden corridor neighbor must NOT leak axis`).toEqual(roomRef);
      expect(opsHiddenRoom).toEqual(opsHiddenCorr);
      expect(opsHiddenWall).toEqual(opsHiddenCorr);

      // Explicit isCorridor: false MUST remain 'none' even when flanked by visible isCorridor: true neighbors
      const forcedRoomView = buildCorridorTopologyView(floor, {
        isCorridorOverride: (x, y, base) => (x === 9 && y === 2 ? false : base),
      });
      expect(
        renderColdAndExtract(forcedRoomView, 9, 2),
        `${floor}F explicit isCorridor=false must never adopt neighbor corridor axis`,
      ).toEqual(
        renderTileRef(floor, 9, 2, drawOriginX + 9 * tileSize, drawOriginY + 2 * tileSize, tileSize, 'none'),
      );

      // Legacy isCorridor: undefined on FOV tip (with hidden south flank) keeps legacy 'none' behavior
      const legacyUndefTip = buildCorridorTopologyView(floor, {
        fogOverride: (x, y) => (x === 4 && y === 3 ? 'hidden' : 'visible'),
        isCorridorOverride: (x, y, base) => (x === 4 && y === 2 ? undefined : base),
      });
      expect(
        renderColdAndExtract(legacyUndefTip, 4, 2),
        `${floor}F legacy isCorridor=undefined keeps existing behavior`,
      ).toEqual(
        renderTileRef(floor, 4, 2, drawOriginX + 4 * tileSize, drawOriginY + 2 * tileSize, tileSize, 'none'),
      );

      // Explored cardinal corridor neighbor still stabilizes visible FOV tip without flickering,
      // while a non-walkable wall erroneously tagged isCorridor=true is NEVER treated as a corridor neighbor.
      const exploredNeighborView = buildCorridorTopologyView(floor, {
        fogOverride: (x, y) => {
          if (x === 3 && y === 2) return 'explored';
          if ((x === 4 && (y === 1 || y === 3)) || (x === 5 && y === 2)) return 'hidden';
          return 'visible';
        },
      });
      expect(
        renderColdAndExtract(exploredNeighborView, 4, 2),
        `${floor}F explored west corridor neighbor stabilizes visible FOV tip (4,2)`,
      ).toEqual(
        renderTileRef(floor, 4, 2, drawOriginX + 4 * tileSize, drawOriginY + 2 * tileSize, tileSize, 'horizontal'),
      );

      const taggedWallView = buildCorridorTopologyView(floor, {
        fogOverride: (x, y) => {
          if (x === 4 && y === 2) return 'visible';
          if (x === 4 && y === 1) return 'visible'; // north wall
          return 'hidden';
        },
        isCorridorOverride: (x, y, base) => (x === 4 && y === 1 ? true : base),
      });
      expect(
        renderColdAndExtract(taggedWallView, 4, 2),
        `${floor}F non-walkable wall erroneously tagged isCorridor=true must not infer vertical axis`,
      ).toEqual(
        renderTileRef(floor, 4, 2, drawOriginX + 4 * tileSize, drawOriginY + 2 * tileSize, tileSize, 'none'),
      );
    }
  });

  it('maintains bit-for-bit cold-vs-incremental StaticDungeonCache parity when neighbor fog OR isCorridor flips adjacent to an explicit corridor tile', () => {
    const { tileSize, originX, originY } = computeViewportGeometry(
      GRID_W,
      GRID_H,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pad = tileSize * 2;
    const drawOriginX = originX + pad;
    const drawOriginY = originY + pad;

    for (const floor of [1, 2, 3, 4, 5] as const) {
      // Scenario A: L-bend corner (10,6) starts with W=(9,6) visible corridor and S=(10,7) HIDDEN corridor
      //   -> initially (10,6) renders 'horizontal'.
      //   -> when S=(10,7) flips fog: hidden -> visible, incremental patch MUST dirty & repaint (10,6) to 'none'
      //      AND paint (10,7) as 'vertical', bit-for-bit identical to a cold rebuild!
      const viewFogBefore = buildCorridorTopologyView(floor, {
        fogOverride: (x, y) => {
          if (x === 10 && y >= 7) return 'hidden';
          if (x === 9 && y === 8) return 'hidden';
          if (x === 11 && y === 8) return 'hidden';
          if ((x === 9 || x === 11) && y === 7) return 'hidden';
          return 'visible';
        },
      });
      const viewFogAfter = buildCorridorTopologyView(floor, {
        fogOverride: (x, y) => {
          if (x === 10 && y >= 8) return 'hidden';
          if (x === 9 && y === 8) return 'hidden';
          if (x === 11 && y === 8) return 'hidden';
          if ((x === 9 || x === 11) && y === 7) return 'hidden';
          return 'visible';
        },
      });

      disposeTileCaches();
      if (activeDom !== null) activeDom.restore();
      activeDom = installSpyDom();
      const fogMain = createRecordingCtx();

      drawDungeonViewport(fogMain.ctx, viewFogBefore, VIEWPORT.width, VIEWPORT.height, 0.1, {
        skipPlayerToken: true,
      });
      const fogSc = activeDom.findStaticDungeonCanvas();
      expect(fogSc).toBeDefined();
      if (fogSc === undefined) return;
      expect(
        extractTileClipBlock(fogSc.ctxHandle.ops, drawOriginX + 10 * tileSize, drawOriginY + 6 * tileSize, tileSize),
        `${floor}F before south reveal: (10,6) is horizontal FOV tip`,
      ).toEqual(
        renderTileRef(floor, 10, 6, drawOriginX + 10 * tileSize, drawOriginY + 6 * tileSize, tileSize, 'horizontal'),
      );

      fogSc.ctxHandle.reset();
      drawDungeonViewport(fogMain.ctx, viewFogAfter, VIEWPORT.width, VIEWPORT.height, 0.2, {
        skipPlayerToken: true,
      });
      expect(fogSc.ctxHandle.getSaveDepth()).toBe(0);
      expect(fogSc.ctxHandle.counts.clearRect, `${floor}F fog reveal uses incremental patch`).toBe(1);
      const incCornerAfter = extractTileClipBlock(
        fogSc.ctxHandle.ops,
        drawOriginX + 10 * tileSize,
        drawOriginY + 6 * tileSize,
        tileSize,
      );
      const incSouthTipAfter = extractTileClipBlock(
        fogSc.ctxHandle.ops,
        drawOriginX + 10 * tileSize,
        drawOriginY + 7 * tileSize,
        tileSize,
      );
      const coldCornerAfter = renderColdAndExtract(viewFogAfter, 10, 6);
      const coldSouthTipAfter = renderColdAndExtract(viewFogAfter, 10, 7);
      expect(incCornerAfter, `${floor}F incremental (10,6) L-bend matches cold rebuild`).toEqual(coldCornerAfter);
      expect(incCornerAfter).toEqual(
        renderTileRef(floor, 10, 6, drawOriginX + 10 * tileSize, drawOriginY + 6 * tileSize, tileSize, 'none'),
      );
      expect(incSouthTipAfter, `${floor}F incremental (10,7) vertical tip matches cold rebuild`).toEqual(
        coldSouthTipAfter,
      );
      expect(incSouthTipAfter).toEqual(
        renderTileRef(floor, 10, 7, drawOriginX + 10 * tileSize, drawOriginY + 7 * tileSize, tileSize, 'vertical'),
      );

      // Scenario B: ONLY cell.isCorridor flips on cardinal neighbor (10,2) of T-junction (9,2)!
      //   - Frame 0: (10,2) has isCorridor: false -> (9,2) sees W=(8,2) & S=(9,3) -> L-bend ('none').
      //   - Frame 1: ONLY (10,2).isCorridor flips false -> true -> incremental patch MUST dirty (9,2)
      //     and repaint (9,2) to 'horizontal' matching a cold rebuild bit-for-bit!
      //   - Frame 2: Steady cloned frame -> 0 clearRect, 0 strokes.
      //   - Frame 3: ONLY (10,2).isCorridor flips true -> false -> incremental patch MUST repaint (9,2) back to 'none'!
      const viewToggleOff = buildCorridorTopologyView(floor, {
        isCorridorOverride: (x, y, base) => (x === 10 && y === 2 ? false : base),
      });
      const viewToggleOn = buildCorridorTopologyView(floor);

      disposeTileCaches();
      if (activeDom !== null) activeDom.restore();
      activeDom = installSpyDom();
      const toggleMain = createRecordingCtx();

      drawDungeonViewport(toggleMain.ctx, viewToggleOff, VIEWPORT.width, VIEWPORT.height, 0.1, {
        skipPlayerToken: true,
      });
      const toggleSc = activeDom.findStaticDungeonCanvas();
      expect(toggleSc).toBeDefined();
      if (toggleSc === undefined) return;
      expect(
        extractTileClipBlock(toggleSc.ctxHandle.ops, drawOriginX + 9 * tileSize, drawOriginY + 2 * tileSize, tileSize),
        `${floor}F before neighbor isCorridor=true: (9,2) is L-bend ('none')`,
      ).toEqual(
        renderTileRef(floor, 9, 2, drawOriginX + 9 * tileSize, drawOriginY + 2 * tileSize, tileSize, 'none'),
      );

      // Flip ONLY (10,2).isCorridor: false -> true
      toggleSc.ctxHandle.reset();
      drawDungeonViewport(toggleMain.ctx, viewToggleOn, VIEWPORT.width, VIEWPORT.height, 0.2, {
        skipPlayerToken: true,
      });
      expect(toggleSc.ctxHandle.getSaveDepth()).toBe(0);
      expect(toggleSc.ctxHandle.counts.clearRect, `${floor}F neighbor isCorridor flip triggers incremental patch`).toBe(1);
      const incTOn = extractTileClipBlock(
        toggleSc.ctxHandle.ops,
        drawOriginX + 9 * tileSize,
        drawOriginY + 2 * tileSize,
        tileSize,
      );
      expect(incTOn.length, `${floor}F (9,2) must be dirtied and repainted when neighbor (10,2).isCorridor flips`).toBeGreaterThan(10);
      const coldTOn = renderColdAndExtract(viewToggleOn, 9, 2);
      expect(incTOn, `${floor}F incremental (9,2) matches cold rebuild after false->true`).toEqual(coldTOn);
      expect(incTOn).toEqual(
        renderTileRef(floor, 9, 2, drawOriginX + 9 * tileSize, drawOriginY + 2 * tileSize, tileSize, 'horizontal'),
      );

      // Re-prime toggle cache at viewToggleOn for steady-frame & true->false verification
      disposeTileCaches();
      if (activeDom !== null) activeDom.restore();
      activeDom = installSpyDom();
      const toggleMain2 = createRecordingCtx();
      drawDungeonViewport(toggleMain2.ctx, viewToggleOn, VIEWPORT.width, VIEWPORT.height, 0.25, {
        skipPlayerToken: true,
      });
      const toggleSc2 = activeDom.findStaticDungeonCanvas();
      expect(toggleSc2).toBeDefined();
      if (toggleSc2 === undefined) return;

      // Steady cloned viewToggleOn -> 0 static redraws
      toggleSc2.ctxHandle.reset();
      drawDungeonViewport(
        toggleMain2.ctx,
        { ...viewToggleOn, cells: viewToggleOn.cells.map((c) => ({ ...c })) },
        VIEWPORT.width,
        VIEWPORT.height,
        0.3,
        { skipPlayerToken: true },
      );
      expect(toggleSc2.ctxHandle.counts.clearRect).toBe(0);
      expect(toggleSc2.ctxHandle.counts.stroke).toBe(0);

      // Flip ONLY (10,2).isCorridor: true -> false
      toggleSc2.ctxHandle.reset();
      drawDungeonViewport(toggleMain2.ctx, viewToggleOff, VIEWPORT.width, VIEWPORT.height, 0.35, {
        skipPlayerToken: true,
      });
      expect(toggleSc2.ctxHandle.getSaveDepth()).toBe(0);
      expect(toggleSc2.ctxHandle.counts.clearRect).toBe(1);
      const incTOff = extractTileClipBlock(
        toggleSc2.ctxHandle.ops,
        drawOriginX + 9 * tileSize,
        drawOriginY + 2 * tileSize,
        tileSize,
      );
      expect(incTOff, `${floor}F incremental (9,2) matches cold rebuild after true->false`).toEqual(
        renderColdAndExtract(viewToggleOff, 9, 2),
      );
    }
  });

  it('treats room-adjacent 90-deg corridor L-bends as symmetrical corner landings while preserving room-doorway straight FOV tips, room-side T-junctions & cold-vs-incremental parity across Floors 1-5', () => {
    const { tileSize, originX, originY } = computeViewportGeometry(
      GRID_W,
      GRID_H,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pad = tileSize * 2;
    const drawOriginX = originX + pad;
    const drawOriginY = originY + pad;

    for (const floor of [1, 2, 3, 4, 5] as const) {
      // Turn (9,6) into a visible ROOM tile (walkable: true, isCorridor: false) west of L-bend (10,6),
      // while (10,7) south of (10,6) remains a visible CORRIDOR (isCorridor: true), and N=(10,5), E=(11,6) are walls.
      // (10,6) is a 90-deg room-to-corridor L-bend and must render symmetrical corner paving ('none'),
      // NOT 'vertical' (which would paint curbs across the open West room doorway into (9,6))!
      const roomBendView = buildCorridorTopologyView(floor, {
        isCorridorOverride: (x, y, base) => {
          if (x === 9 && y === 6) return false; // room doorway west of L-bend (10,6)
          if (x === 9 && y === 3) return false; // room doorway south of horizontal T-junction (9,2)
          if (x === 2 && y === 2) return false; // room doorway west of straight horizontal corridor (3,2)->(4,2)
          return base;
        },
        fogOverride: (x, y) => {
          // Hide south wall (3,3) of straight corridor doorway (3,2) to verify straight room-exit FOV tip still infers 'horizontal'
          if (x === 3 && y === 3) return 'hidden';
          return 'visible';
        },
      });

      expect(
        renderColdAndExtract(roomBendView, 10, 6),
        `${floor}F room-adjacent 90-deg L-bend (10,6) must render symmetrical 'none' landing (never paint curbs across West room doorway)`,
      ).toEqual(
        renderTileRef(floor, 10, 6, drawOriginX + 10 * tileSize, drawOriginY + 6 * tileSize, tileSize, 'none'),
      );

      // Straight corridor exiting room (2,2) eastward into (3,2)->(4,2) with hidden south flank (3,3) MUST stay 'horizontal'
      expect(
        renderColdAndExtract(roomBendView, 3, 2),
        `${floor}F straight corridor exiting room at FOV tip (3,2) must stay 'horizontal'`,
      ).toEqual(
        renderTileRef(floor, 3, 2, drawOriginX + 3 * tileSize, drawOriginY + 2 * tileSize, tileSize, 'horizontal'),
      );

      // Horizontal T-junction (9,2) with corridor W=(8,2), corridor E=(10,2), and room doorway S=(9,3) MUST stay 'horizontal'
      expect(
        renderColdAndExtract(roomBendView, 9, 2),
        `${floor}F horizontal T-junction opening into room doorway (9,2) must stay 'horizontal'`,
      ).toEqual(
        renderTileRef(floor, 9, 2, drawOriginX + 9 * tileSize, drawOriginY + 2 * tileSize, tileSize, 'horizontal'),
      );

      // Incremental StaticDungeonCache parity: when West room doorway (9,6) flips hidden -> visible,
      // (10,6) must incrementally repaint from 'vertical' -> 'none' bit-for-bit identically to a cold rebuild!
      const roomHiddenBefore = buildCorridorTopologyView(floor, {
        isCorridorOverride: (x, y, base) => (x === 9 && y === 6 ? false : base),
        fogOverride: (x, y) => (x === 9 && y === 6 ? 'hidden' : 'visible'),
      });
      const roomVisibleAfter = buildCorridorTopologyView(floor, {
        isCorridorOverride: (x, y, base) => (x === 9 && y === 6 ? false : base),
      });

      disposeTileCaches();
      if (activeDom !== null) activeDom.restore();
      activeDom = installSpyDom();
      const incMain = createRecordingCtx();
      drawDungeonViewport(incMain.ctx, roomHiddenBefore, VIEWPORT.width, VIEWPORT.height, 0.1, {
        skipPlayerToken: true,
      });
      const incSc = activeDom.findStaticDungeonCanvas();
      expect(incSc).toBeDefined();
      if (incSc === undefined) return;
      expect(
        extractTileClipBlock(incSc.ctxHandle.ops, drawOriginX + 10 * tileSize, drawOriginY + 6 * tileSize, tileSize),
        `${floor}F before West room reveals: (10,6) renders 'vertical' (zero fog leak)`,
      ).toEqual(
        renderTileRef(floor, 10, 6, drawOriginX + 10 * tileSize, drawOriginY + 6 * tileSize, tileSize, 'vertical'),
      );

      incSc.ctxHandle.reset();
      drawDungeonViewport(incMain.ctx, roomVisibleAfter, VIEWPORT.width, VIEWPORT.height, 0.2, {
        skipPlayerToken: true,
      });
      expect(incSc.ctxHandle.getSaveDepth()).toBe(0);
      expect(incSc.ctxHandle.counts.clearRect).toBe(1);
      const incBendAfter = extractTileClipBlock(
        incSc.ctxHandle.ops,
        drawOriginX + 10 * tileSize,
        drawOriginY + 6 * tileSize,
        tileSize,
      );
      expect(incBendAfter, `${floor}F incremental (10,6) matches cold rebuild when West room reveals`).toEqual(
        renderColdAndExtract(roomVisibleAfter, 10, 6),
      );
      expect(incBendAfter).toEqual(
        renderTileRef(floor, 10, 6, drawOriginX + 10 * tileSize, drawOriginY + 6 * tileSize, tileSize, 'none'),
      );
    }
  });
});
