import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { drawRoomMarker } from '../src/render/emblems';
import type { CorridorAxis, FloorNumber } from '../src/render/floorThemes';
import { PALETTE } from '../src/render/palette';
import { computeVisible } from '../src/sim/dungeon/fov';
import type { TileKind } from '../src/sim/dungeon/types';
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
    readonly extraMarkers?: readonly {
      readonly x: number;
      readonly y: number;
      readonly marker: RoomMarker;
      readonly fog?: FogState;
      readonly hasLantern?: boolean;
    }[];
    readonly patrolLanterns?: readonly PatrolLanternRenderItem[];
    readonly duplicateCornerCell?: boolean;
  }): DungeonRenderView {
    const width = opts.width ?? 10;
    const height = opts.height ?? 8;
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const isWall = x === 0 || y === 0 || x === width - 1 || y === height - 1;
        let matched =
          opts.markerAt !== undefined && x === opts.markerAt.x && y === opts.markerAt.y
            ? opts.markerAt
            : undefined;
        if (matched === undefined && opts.extraMarkers !== undefined) {
          for (const extra of opts.extraMarkers) {
            if (extra.x === x && extra.y === y) {
              matched = extra;
              break;
            }
          }
        }
        cells.push({
          x,
          y,
          walkable: !isWall,
          fog: matched !== undefined && matched.fog !== undefined ? matched.fog : 'visible',
          marker: matched !== undefined ? matched.marker : 'none',
          hasLantern: matched !== undefined && matched.hasLantern === true,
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
      readonly beaconScale?: number;
    },
  ): void {
    const tileCx = tx + tileSize * 0.5;
    const tileCy = ty + tileSize * 0.5;
    const tileScale = tileSize / TILE_METRICS.size;
    const lw = Math.max(1.35, 1.7 * tileScale);
    const markerRadius = tileSize * (0.9 * 0.48 * 0.42) + lw * 0.5;
    // Recessed stone medallion outer engraved groove (ringR = 0.34, lw = max(1.4, 2.0 * scale))
    const medallionRimOuterR = tileSize * 0.34 + Math.max(1.4, 2.0 * tileScale) * 0.5;
    // Boss outer crest arc at peak pulse = 1 (outerR = 0.34 * 1.20 = 0.4080, lw = max(1, 1.2 * scale))
    const bossCrestOuterR = tileSize * (0.34 * 1.2) + Math.max(1, 1.2 * tileScale) * 0.5;
    const requiredSealClearanceR = opts?.marker === 'boss' ? bossCrestOuterR : medallionRimOuterR;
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
    const effSize = tileSize * (opts?.beaconScale ?? 0.29);
    const expectedOctagons = effSize < 20 ? 1 : 2;
    expect(
      octagons.length,
      `${label}: expected ${expectedOctagons} octagon cage(s) at effSize=${effSize.toFixed(2)}`,
    ).toBe(expectedOctagons);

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
        expect(
          edgeDist - halfStrokeMiter - requiredSealClearanceR,
          `${label}: octagon edge ${k} must clear stone medallion rim / boss outer crest arc`,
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

    // 3. Verify EVERY arc (outer aura, bail ring, finial dot, ember cores) stays strictly inside
    //    [tx, tx + tileSize] x [ty, ty + tileSize], opaque arcs clear marker + medallion rim / boss outer crest,
    //    and NO ground contact shadow ellipse is dropped onto the stone medallion rim below!
    let opaqueArcCount = 0;
    let scaledShadowEllipses = 0;
    for (let i = 0; i < pass2cOps.length; i += 1) {
      const op = pass2cOps[i];
      if (op === undefined || op.op !== 'arc') continue;
      if (op.x === undefined || op.y === undefined || op.r === undefined) continue;
      const rx = op.r * Math.abs(op.sx ?? 1);
      const ry = op.r * Math.abs(op.sy ?? 1);
      if (Math.abs((op.sy ?? 1) - (op.sx ?? 1)) > 1e-3) {
        scaledShadowEllipses += 1;
      }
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
          `${label}: opaque arc at (${op.x.toFixed(1)},${op.y.toFixed(1)}) must clear centered marker`,
        ).toBeGreaterThan(0);
        expect(
          centerDist - supportR - strokePad - requiredSealClearanceR,
          `${label}: opaque arc at (${op.x.toFixed(1)},${op.y.toFixed(1)}) must clear medallion rim / boss outer crest`,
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
            `${label}: opaque arc at (${op.x.toFixed(1)},${op.y.toFixed(1)}) must clear real ${opts?.marker} glyph point (${sample.x.toFixed(1)},${sample.y.toFixed(1)})`,
          ).toBeGreaterThan(0);
        }
      }
    }
    expect(scaledShadowEllipses, `${label}: corner-hover beacon must suppress ground contact shadow`).toBe(0);
    expect(opaqueArcCount, `${label}: opaque beacon arcs verified (2 bail + 1 finial + 3 ember cores)`).toBe(6);

    // 4. Verify open stroked line segments (specifically the finial stem ink outline + bronze core)
    //    stay strictly inside [tx, tx + tileSize] x [ty, ty + tileSize] and clear marker + medallion rim / boss crest.
    let pendingLineSegs: {
      readonly ax: number;
      readonly ay: number;
      readonly bx: number;
      readonly by: number;
    }[] = [];
    let penX: number | undefined;
    let penY: number | undefined;
    let closedPath = false;
    let strokedOpenSegCount = 0;
    for (let i = 0; i < pass2cOps.length; i += 1) {
      const op = pass2cOps[i];
      if (op === undefined) continue;
      if (op.op === 'beginPath') {
        pendingLineSegs = [];
        penX = undefined;
        penY = undefined;
        closedPath = false;
      } else if (op.op === 'moveTo' && op.x !== undefined && op.y !== undefined) {
        penX = op.x;
        penY = op.y;
      } else if (op.op === 'lineTo' && op.x !== undefined && op.y !== undefined) {
        if (penX !== undefined && penY !== undefined) {
          pendingLineSegs.push({ ax: penX, ay: penY, bx: op.x, by: op.y });
        }
        penX = op.x;
        penY = op.y;
      } else if (op.op === 'closePath') {
        closedPath = true;
      } else if (op.op === 'stroke' && !closedPath && pendingLineSegs.length > 0) {
        const halfLw = (op.lineWidth ?? 0) * 0.5;
        const capPad = op.lineCap === 'square' ? halfLw * Math.SQRT2 : halfLw;
        for (const seg of pendingLineSegs) {
          strokedOpenSegCount += 1;
          expect(Math.min(seg.ax, seg.bx) - capPad, `${label}: finial segment left inside tile`).toBeGreaterThanOrEqual(
            tx - eps,
          );
          expect(Math.max(seg.ax, seg.bx) + capPad, `${label}: finial segment right inside tile`).toBeLessThanOrEqual(
            tx + tileSize + eps,
          );
          expect(Math.min(seg.ay, seg.by) - capPad, `${label}: finial segment top inside tile`).toBeGreaterThanOrEqual(
            ty - eps,
          );
          expect(
            Math.max(seg.ay, seg.by) + capPad,
            `${label}: finial segment bottom inside tile`,
          ).toBeLessThanOrEqual(ty + tileSize + eps);

          const segDist = pointToSegmentDist(tileCx, tileCy, seg.ax, seg.ay, seg.bx, seg.by);
          expect(
            segDist - capPad - markerRadius,
            `${label}: finial stem segment must clear centered marker`,
          ).toBeGreaterThan(0);
          expect(
            segDist - capPad - requiredSealClearanceR,
            `${label}: finial stem segment must clear stone medallion rim / boss outer crest arc`,
          ).toBeGreaterThan(0);
          for (const sample of realMarkerSamples) {
            const glyphDist = pointToSegmentDist(sample.x, sample.y, seg.ax, seg.ay, seg.bx, seg.by);
            expect(
              glyphDist - capPad - sample.pad,
              `${label}: finial stem segment must clear real ${opts?.marker} glyph point`,
            ).toBeGreaterThan(0);
          }
        }
      }
    }
    expect(strokedOpenSegCount, `${label}: finial stem ink + bronze strokes verified`).toBeGreaterThanOrEqual(2);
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

          // Pass 3 radial light pool remains active (walkable + wall clips) and stays locked to Pass 2c beacon anchor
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
          let beaconSparkX: number | undefined;
          let beaconSparkY: number | undefined;
          for (let i = 1; i < pass2cOps.length; i += 1) {
            const cur = pass2cOps[i];
            const prev = pass2cOps[i - 1];
            if (
              cur !== undefined &&
              prev !== undefined &&
              cur.op === 'fill' &&
              cur.style === PALETTE.textPrimary &&
              prev.op === 'arc'
            ) {
              beaconSparkX = prev.x;
              beaconSparkY = prev.y;
            }
          }
          expect(beaconSparkX).toBeDefined();
          expect(beaconSparkY).toBeDefined();
          if (beaconSparkX !== undefined && beaconSparkY !== undefined) {
            for (const pa of poolArcs) {
              expect(pa.x).toBeCloseTo(beaconSparkX, 4);
              if (t === 0) {
                expect(pa.y).toBeCloseTo(beaconSparkY, 4);
              } else {
                expect(pa.y).toBeLessThan(ty + tileSize * 0.25);
                expect(Math.abs((pa.y ?? 0) - beaconSparkY)).toBeLessThanOrEqual(tileSize * 0.02 + 1e-4);
              }
            }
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
    expect(unmarkedOctHalfW, 'unmarked tile keeps 1.0x octagon scale rather than compact marker scale').toBeCloseTo(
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

    // 3. Fractional coordinate inside the core hover zone ({ x: 3.12, y: 2.90 }, d = 0.12 <= 0.15)
    //    must engage full corner-hover strictly inside tile (3, 3) and clear its centered marker & medallion rim.
    const fracRec = createRecordingCtx();
    drawDungeonViewport(
      fracRec.ctx,
      buildMarkerRoomView({
        markerAt: { x: gx, y: gy, marker: 'relic' },
        patrolLanterns: [{ x: 3.12, y: 2.9, lightRadius: 3 }],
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
      'fractional core hover over relic marker',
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

  it('[P1-A] clears boss outer crest arcs at pulse=1 (unmirrored & sconce-mirrored) with zero contact shadow and smoothly glides across marked tiles with locked Pass-3 light pools', () => {
    const extractSparkAndPool = (
      ops: readonly RecordedOp[],
      expectedPoolCount = 2,
    ): {
      readonly sparkX: number;
      readonly sparkY: number;
      readonly octHalfW: number;
      readonly shadowEllipseCount: number;
      readonly shadowAlpha: number;
      readonly poolArcs: readonly { readonly x: number; readonly y: number }[];
    } => {
      const pass2cOps = extractPass2cOps(ops);
      let sparkX: number | undefined;
      let sparkY: number | undefined;
      let shadowEllipseCount = 0;
      let shadowAlpha = 0;
      for (let i = 0; i < pass2cOps.length; i += 1) {
        const cur = pass2cOps[i];
        const prev = i > 0 ? pass2cOps[i - 1] : undefined;
        if (
          cur !== undefined &&
          cur.op === 'arc' &&
          Math.abs((cur.sy ?? 1) - (cur.sx ?? 1)) > 1e-3
        ) {
          shadowEllipseCount += 1;
          const nextFill = pass2cOps[i + 1];
          if (nextFill !== undefined && nextFill.op === 'fill' && nextFill.alpha !== undefined) {
            shadowAlpha = nextFill.alpha;
          }
        }
        if (
          cur !== undefined &&
          prev !== undefined &&
          cur.op === 'fill' &&
          cur.style === PALETTE.textPrimary &&
          prev.op === 'arc'
        ) {
          sparkX = prev.x;
          sparkY = prev.y;
        }
      }
      const octHalfW = extractOuterOctagonHalfWidth(pass2cOps);
      expect(sparkX).toBeDefined();
      expect(sparkY).toBeDefined();
      expect(octHalfW).toBeDefined();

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
      expect(poolArcs.length).toBe(expectedPoolCount);
      return {
        sparkX: sparkX ?? 0,
        sparkY: sparkY ?? 0,
        octHalfW: octHalfW ?? 0,
        shadowEllipseCount,
        shadowAlpha,
        poolArcs,
      };
    };

    // 1. Explicit 'boss' outer crest arc midpoint clearance at pulse=1 (outerR = 0.4080, diagonal midpoint
    //    (0.7885, 0.2115) & mirrored (0.2115, 0.2115)) across 48px and 64px viewports at peak downward/upward bob.
    const viewports = [
      { label: '48px', gridW: 20, gridH: 13 },
      { label: '64px', gridW: 10, gridH: 8 },
    ] as const;
    const peakDownT = Math.PI / 2 / 3.1;
    const peakUpAndBreathT = 5.57;

    for (const vp of viewports) {
      const { tileSize, originX, originY } = computeViewportGeometry(
        vp.gridW,
        vp.gridH,
        VIEWPORT.width,
        VIEWPORT.height,
      );
      const gx = 4;
      const gy = 3;
      const tx = originX + gx * tileSize;
      const ty = originY + gy * tileSize;
      const bossArcHalfLw = Math.max(1, 1.2 * (tileSize / TILE_METRICS.size)) * 0.5;
      const crestMidDiag = 0.34 * 1.2 * Math.SQRT1_2; // 0.4080 / sqrt(2) ~= 0.2885 -> 0.5 +- 0.2885

      for (const hasSconce of [false, true] as const) {
        const crestMidX = tx + tileSize * (hasSconce ? 0.5 - crestMidDiag : 0.5 + crestMidDiag);
        const crestMidY = ty + tileSize * (0.5 - crestMidDiag);
        const view = buildMarkerRoomView({
          width: vp.gridW,
          height: vp.gridH,
          markerAt: { x: gx, y: gy, marker: 'boss', hasLantern: hasSconce },
          patrolLanterns: [{ x: gx, y: gy, lightRadius: 3 }],
        });
        for (const t of [0, peakDownT, peakUpAndBreathT] as const) {
          const rec = createRecordingCtx();
          drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, t, {
            skipPlayerToken: true,
          });
          expect(rec.getSaveDepth()).toBe(0);
          const pass2cOps = extractPass2cOps(rec.ops);
          assertBeaconBoundsAndClearance(
            pass2cOps,
            tx,
            ty,
            tileSize,
            `${vp.label} boss sconce=${String(hasSconce)} t=${t.toFixed(2)}`,
            { expectedSide: hasSconce ? 'left' : 'right', marker: 'boss' },
          );
          const metrics = extractSparkAndPool(rec.ops, hasSconce ? 4 : 2);
          // Read actual recorded outer octagon ink stroke width so clearance proof tracks live strokes
          let recordedOuterInkLw = 0;
          let polyPts = 0;
          for (let i = 0; i < pass2cOps.length; i += 1) {
            const op = pass2cOps[i];
            if (op === undefined) continue;
            if (op.op === 'beginPath') {
              polyPts = 0;
            } else if (op.op === 'moveTo' || op.op === 'lineTo') {
              polyPts += 1;
            } else if (op.op === 'closePath' && polyPts === 8) {
              for (let k = i + 1; k < pass2cOps.length; k += 1) {
                const next = pass2cOps[k];
                if (next === undefined || next.op === 'beginPath') break;
                if (next.op === 'stroke' && next.lineWidth !== undefined && next.lineWidth > recordedOuterInkLw) {
                  recordedOuterInkLw = next.lineWidth;
                }
              }
              break;
            }
          }
          expect(recordedOuterInkLw).toBeGreaterThan(0);
          // Conservative bounding radius of the octagon cage + actual ink stroke clears the boss outer crest midpoint
          const octBoundR =
            (metrics.octHalfW / Math.cos(Math.PI / 8)) * 1.06 +
            recordedOuterInkLw * 0.5 * 1.0824;
          const distToCrestMid = Math.hypot(metrics.sparkX - crestMidX, metrics.sparkY - crestMidY);
          expect(
            distToCrestMid - octBoundR - bossArcHalfLw,
            `${vp.label} boss sconce=${String(hasSconce)} t=${t.toFixed(2)}: beacon bounding radius must clear boss diagonal crest midpoint`,
          ).toBeGreaterThan(0);
          expect(metrics.shadowEllipseCount).toBe(0);
          // At t=0 (bob === 0), the patrol lantern's two Pass 3 light pools stay locked to its beacon center
          if (t === 0) {
            const patrolPools = hasSconce
              ? [metrics.poolArcs[1], metrics.poolArcs[3]]
              : [metrics.poolArcs[0], metrics.poolArcs[1]];
            for (const pool of patrolPools) {
              expect(pool).toBeDefined();
              if (pool !== undefined) {
                expect(Math.hypot(pool.x - metrics.sparkX, pool.y - metrics.sparkY)).toBeLessThan(1e-4);
              }
            }
          }
        }
      }
    }

    // 2. Smooth fractional gliding across marked tile (4, 3): x = 3.40 -> 4.60 in 0.01-tile steps
    //    (explicitly covering 3.49, 3.50, 3.75, 4.00, 4.25, 4.499, 4.50).
    const glideW = 20;
    const glideH = 13;
    const { tileSize, originX, originY } = computeViewportGeometry(
      glideW,
      glideH,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const fullOctHalfW = 0.24 * tileSize * Math.cos(Math.PI / 8);

    const sampleGlide = (xPos: number) => {
      const rec = createRecordingCtx();
      drawDungeonViewport(
        rec.ctx,
        buildMarkerRoomView({
          width: glideW,
          height: glideH,
          markerAt: { x: 4, y: 3, marker: 'boss' },
          patrolLanterns: [{ x: xPos, y: 3, lightRadius: 3 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0,
        { skipPlayerToken: true },
      );
      expect(rec.getSaveDepth()).toBe(0);
      return extractSparkAndPool(rec.ops);
    };

    let prevStep = sampleGlide(3.4);
    let maxPosDelta = 0;
    let maxScaleDelta = 0;
    for (let step = 1; step <= 120; step += 1) {
      const xPos = Number((3.4 + step * 0.01).toFixed(2));
      const cur = sampleGlide(xPos);
      const posDelta = Math.hypot(cur.sparkX - prevStep.sparkX, cur.sparkY - prevStep.sparkY);
      const scaleDelta = Math.abs(cur.octHalfW - prevStep.octHalfW) / fullOctHalfW;
      if (posDelta > maxPosDelta) maxPosDelta = posDelta;
      if (scaleDelta > maxScaleDelta) maxScaleDelta = scaleDelta;
      prevStep = cur;
    }
    // Zero teleport across tile boundaries (old hard-pin jumped 0.871 tiles = 41.8px!)
    expect(maxPosDelta, 'max 0.01-tile glide displacement must stay smooth (< 0.06 tiles)').toBeLessThan(
      tileSize * 0.06,
    );
    expect(maxScaleDelta, 'max 0.01-tile scale delta must stay smooth (< 0.06)').toBeLessThan(0.06);

    // Key points: 3.49, 3.50, 3.75, 4.00, 4.25, 4.499, 4.50
    const keyXs = [3.49, 3.5, 3.75, 4.0, 4.25, 4.499, 4.5] as const;
    const keySamples = keyXs.map((xPos) => ({ xPos, metrics: sampleGlide(xPos) }));
    for (const entry of keySamples) {
      for (const pool of entry.metrics.poolArcs) {
        expect(
          Math.hypot(pool.x - entry.metrics.sparkX, pool.y - entry.metrics.sparkY),
          `x=${entry.xPos}: Pass 3 light pool center must stay locked to Pass 2c beacon center`,
        ).toBeLessThan(1e-4);
      }
    }

    const s349 = keySamples[0];
    const s350 = keySamples[1];
    const s375 = keySamples[2];
    const s400 = keySamples[3];
    const s425 = keySamples[4];
    const s4499 = keySamples[5];
    const s450 = keySamples[6];
    expect(s349).toBeDefined();
    expect(s350).toBeDefined();
    expect(s375).toBeDefined();
    expect(s400).toBeDefined();
    expect(s425).toBeDefined();
    expect(s4499).toBeDefined();
    expect(s450).toBeDefined();
    if (
      s349 !== undefined &&
      s350 !== undefined &&
      s375 !== undefined &&
      s400 !== undefined &&
      s425 !== undefined &&
      s4499 !== undefined &&
      s450 !== undefined
    ) {
      // Exact continuity across x = 3.49 -> 3.50 and x = 4.499 -> 4.50
      expect(
        Math.hypot(s350.metrics.sparkX - s349.metrics.sparkX, s350.metrics.sparkY - s349.metrics.sparkY),
      ).toBeCloseTo(0.01 * tileSize, 3);
      expect(
        Math.hypot(s450.metrics.sparkX - s4499.metrics.sparkX, s450.metrics.sparkY - s4499.metrics.sparkY),
      ).toBeLessThan(0.01 * tileSize);
      // Full 1.0x scale and centered position at tile boundaries 3.50 and 4.50 (with contact shadow present)
      expect(s350.metrics.sparkX).toBeCloseTo(originX + 4.0 * tileSize, 4);
      expect(s350.metrics.sparkY).toBeCloseTo(originY + 3.5 * tileSize, 4);
      expect(s350.metrics.octHalfW).toBeCloseTo(fullOctHalfW, 4);
      expect(s350.metrics.shadowEllipseCount).toBe(1);
      expect(s450.metrics.sparkX).toBeCloseTo(originX + 5.0 * tileSize, 4);
      expect(s450.metrics.sparkY).toBeCloseTo(originY + 3.5 * tileSize, 4);
      expect(s450.metrics.octHalfW).toBeCloseTo(fullOctHalfW, 4);
      expect(s450.metrics.shadowEllipseCount).toBe(1);
      // Non-zero continuous motion inside [3.50, 4.499] (zero full-tile freeze!)
      expect(Math.hypot(s375.metrics.sparkX - s350.metrics.sparkX, s375.metrics.sparkY - s350.metrics.sparkY)).toBeGreaterThan(
        tileSize * 0.1,
      );
      expect(Math.hypot(s400.metrics.sparkX - s375.metrics.sparkX, s400.metrics.sparkY - s375.metrics.sparkY)).toBeGreaterThan(
        tileSize * 0.05,
      );
      expect(Math.hypot(s425.metrics.sparkX - s400.metrics.sparkX, s425.metrics.sparkY - s400.metrics.sparkY)).toBeGreaterThan(
        tileSize * 0.05,
      );
      expect(Math.hypot(s4499.metrics.sparkX - s425.metrics.sparkX, s4499.metrics.sparkY - s425.metrics.sparkY)).toBeGreaterThan(
        tileSize * 0.1,
      );
      // Full corner hover at tile center x = 4.00 suppresses contact shadow completely
      expect(s400.metrics.shadowEllipseCount).toBe(0);
    }

    // 2b. Vertical fractional glide across marked tile (4, 3): y = 2.49 -> 2.50 -> 3.00 -> 3.499 -> 3.50
    const sampleVertGlide = (yPos: number) => {
      const rec = createRecordingCtx();
      drawDungeonViewport(
        rec.ctx,
        buildMarkerRoomView({
          width: glideW,
          height: glideH,
          markerAt: { x: 4, y: 3, marker: 'exit' },
          patrolLanterns: [{ x: 4, y: yPos, lightRadius: 3 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0,
        { skipPlayerToken: true },
      );
      expect(rec.getSaveDepth()).toBe(0);
      return extractSparkAndPool(rec.ops);
    };
    const vy249 = sampleVertGlide(2.49);
    const vy250 = sampleVertGlide(2.5);
    const vy300 = sampleVertGlide(3.0);
    const vy3499 = sampleVertGlide(3.499);
    const vy350 = sampleVertGlide(3.5);
    expect(Math.hypot(vy250.sparkX - vy249.sparkX, vy250.sparkY - vy249.sparkY)).toBeCloseTo(
      0.01 * tileSize,
      3,
    );
    expect(Math.hypot(vy350.sparkX - vy3499.sparkX, vy350.sparkY - vy3499.sparkY)).toBeLessThan(
      0.01 * tileSize,
    );
    expect(vy300.shadowEllipseCount).toBe(0);
    for (const sample of [vy249, vy250, vy300, vy3499, vy350]) {
      for (const pool of sample.poolArcs) {
        expect(Math.hypot(pool.x - sample.sparkX, pool.y - sample.sparkY)).toBeLessThan(1e-4);
      }
    }

    // 2c. Smooth monotonic contact-shadow alpha fade across beaconScale in (0.7, 1.0) -> 0 at <= 0.7
    const fadeXs = [3.5, 3.55, 3.6, 3.63, 3.65, 3.66, 3.7, 4.0] as const;
    const fadeSamples = fadeXs.map((xPos) => sampleGlide(xPos));
    const firstFade = fadeSamples[0];
    expect(firstFade?.shadowAlpha).toBeCloseTo(0.52, 4);
    for (let i = 1; i <= 4; i += 1) {
      const prevF = fadeSamples[i - 1];
      const curF = fadeSamples[i];
      expect(curF?.shadowEllipseCount, `x=${fadeXs[i]}: shadow still fading`).toBe(1);
      expect(curF?.shadowAlpha ?? 0, `x=${fadeXs[i]}: shadow alpha strictly positive`).toBeGreaterThan(0);
      expect(curF?.shadowAlpha ?? 1, `x=${fadeXs[i]}: shadow alpha strictly decreases`).toBeLessThan(
        prevF?.shadowAlpha ?? 0,
      );
    }
    for (let i = 5; i < fadeSamples.length; i += 1) {
      const curF = fadeSamples[i];
      expect(curF?.shadowEllipseCount, `x=${fadeXs[i]}: shadow fully suppressed for beaconScale <= 0.7`).toBe(0);
      expect(curF?.shadowAlpha).toBe(0);
    }

    // 2d. Diagonal & horizontal glide across two adjacent marked tiles with OPPOSITE sconce mirroring:
    //     (3, 3) boss sconce=false (upper-right) -> (4, 4) & (4, 3) boss sconce=true (upper-left).
    //     C^1 smoothstep guarantees zero teleport across the shared boundary (3.5, 3.0) and corner (3.5, 3.5).
    const sampleMultiMarked = (
      xPos: number,
      yPos: number,
      secondTile: { readonly x: number; readonly y: number },
    ) => {
      const rec = createRecordingCtx();
      drawDungeonViewport(
        rec.ctx,
        buildMarkerRoomView({
          width: glideW,
          height: glideH,
          markerAt: { x: 3, y: 3, marker: 'boss', hasLantern: false },
          extraMarkers: [{ x: secondTile.x, y: secondTile.y, marker: 'boss', hasLantern: true }],
          patrolLanterns: [{ x: xPos, y: yPos, lightRadius: 3 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0,
        { skipPlayerToken: true },
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ctx.globalAlpha).toBe(1);
      // 1 active floor sconce + 1 patrol lantern -> 2 pools per clip (walkable + wall) = 4 total;
      // patrol lantern pools are indices 1 and 3.
      const m = extractSparkAndPool(rec.ops, 4);
      const patrolPool0 = m.poolArcs[1];
      const patrolPool1 = m.poolArcs[3];
      expect(patrolPool0).toBeDefined();
      expect(patrolPool1).toBeDefined();
      if (patrolPool0 !== undefined && patrolPool1 !== undefined) {
        expect(Math.hypot(patrolPool0.x - m.sparkX, patrolPool0.y - m.sparkY)).toBeLessThan(1e-4);
        expect(Math.hypot(patrolPool1.x - m.sparkX, patrolPool1.y - m.sparkY)).toBeLessThan(1e-4);
      }
      return m;
    };

    let prevAdjH = sampleMultiMarked(3.0, 3.0, { x: 4, y: 3 });
    let maxAdjHDelta = 0;
    for (let step = 1; step <= 100; step += 1) {
      const xPos = Number((3.0 + step * 0.01).toFixed(2));
      const cur = sampleMultiMarked(xPos, 3.0, { x: 4, y: 3 });
      const delta = Math.hypot(cur.sparkX - prevAdjH.sparkX, cur.sparkY - prevAdjH.sparkY);
      if (delta > maxAdjHDelta) maxAdjHDelta = delta;
      prevAdjH = cur;
    }
    expect(maxAdjHDelta, 'horizontal opposite-sconce glide stays smooth (< 0.06 tiles/step)').toBeLessThan(
      tileSize * 0.06,
    );
    const adjHMid = sampleMultiMarked(3.5, 3.0, { x: 4, y: 3 });
    expect(adjHMid.sparkX).toBeCloseTo(originX + 4.0 * tileSize, 4);
    expect(adjHMid.sparkY).toBeCloseTo(originY + 3.5 * tileSize, 4);
    expect(adjHMid.octHalfW).toBeCloseTo(fullOctHalfW, 4);

    let prevDiag = sampleMultiMarked(3.0, 3.0, { x: 4, y: 4 });
    let maxDiagDelta = 0;
    for (let step = 1; step <= 100; step += 1) {
      const pos = Number((3.0 + step * 0.01).toFixed(2));
      const cur = sampleMultiMarked(pos, pos, { x: 4, y: 4 });
      const delta = Math.hypot(cur.sparkX - prevDiag.sparkX, cur.sparkY - prevDiag.sparkY);
      if (delta > maxDiagDelta) maxDiagDelta = delta;
      prevDiag = cur;
    }
    expect(maxDiagDelta, 'diagonal opposite-sconce glide stays smooth (< 0.06 tiles/step)').toBeLessThan(
      tileSize * 0.06,
    );
    const diagCorner = sampleMultiMarked(3.5, 3.5, { x: 4, y: 4 });
    expect(diagCorner.sparkX).toBeCloseTo(originX + 4.0 * tileSize, 4);
    expect(diagCorner.sparkY).toBeCloseTo(originY + 4.0 * tileSize, 4);
    expect(diagCorner.octHalfW).toBeCloseTo(fullOctHalfW, 4);

    // 3. Zero WITH_ALPHA_CACHE rgba churn across fractional glide weights on cached DOM path
    activeDom = installSpyDom();
    const glideMain = createRecordingCtx();
    drawDungeonViewport(
      glideMain.ctx,
      buildMarkerRoomView({
        width: glideW,
        height: glideH,
        markerAt: { x: 4, y: 3, marker: 'boss' },
        patrolLanterns: [{ x: 3.5, y: 3, lightRadius: 3 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0,
      { skipPlayerToken: true },
    );
    const sc = activeDom.findStaticDungeonCanvas();
    expect(sc).toBeDefined();
    if (sc !== undefined) {
      sc.ctxHandle.reset();
      let glideRefRgba: string[] | null = null;
      for (const xPos of [3.5, 3.6, 3.7, 3.85, 4.0, 4.25, 4.45] as const) {
        const frameRec = createRecordingCtx();
        drawDungeonViewport(
          frameRec.ctx,
          buildMarkerRoomView({
            width: glideW,
            height: glideH,
            markerAt: { x: 4, y: 3, marker: 'boss' },
            patrolLanterns: [{ x: xPos, y: 3, lightRadius: 3 }],
          }),
          VIEWPORT.width,
          VIEWPORT.height,
          0.3,
          { skipPlayerToken: true },
        );
        expect(frameRec.getSaveDepth()).toBe(0);
        const rgba = extractUniqueRgbaStrings(frameRec.styles);
        if (glideRefRgba === null) {
          glideRefRgba = rgba;
        } else {
          expect(rgba, `glide x=${xPos} must not churn withAlpha rgba strings`).toEqual(glideRefRgba);
        }
      }
      expect(sc.ctxHandle.counts.clearRect).toBe(0);
      expect(sc.ctxHandle.counts.stroke).toBe(0);
    }
  });

  it('[P2-W1] applies crisp compact-hover LOD when effSize < 20 (skips sub-pixel inner filigree, enforces readable stroke & ember minimums at 48px/54px/64px) while keeping full-size beacons 2-octagon bit-identical', () => {
    const inspectBeaconPrimitives = (pass2cOps: readonly RecordedOp[]) => {
      let polyPts = 0;
      const octagonStrokes: number[][] = [];
      for (let i = 0; i < pass2cOps.length; i += 1) {
        const op = pass2cOps[i];
        if (op === undefined) continue;
        if (op.op === 'beginPath') {
          polyPts = 0;
        } else if (op.op === 'moveTo' || op.op === 'lineTo') {
          polyPts += 1;
        } else if (op.op === 'closePath' && polyPts === 8) {
          const widths: number[] = [];
          for (let k = i + 1; k < pass2cOps.length; k += 1) {
            const next = pass2cOps[k];
            if (next === undefined || next.op === 'beginPath') break;
            if (next.op === 'stroke' && next.lineWidth !== undefined) {
              widths.push(next.lineWidth);
            }
          }
          octagonStrokes.push(widths);
        }
      }

      const bailInkWidths: number[] = [];
      const bailBronzeWidths: number[] = [];
      let finialDotRadius = 0;
      let amberPrimaryR = 0;
      let amberBrightR = 0;
      let sparkR = 0;
      for (let i = 1; i < pass2cOps.length; i += 1) {
        const cur = pass2cOps[i];
        const prev = pass2cOps[i - 1];
        if (cur === undefined || prev === undefined) continue;
        if (cur.op === 'stroke' && cur.lineCap === 'round' && cur.lineWidth !== undefined) {
          if (bailInkWidths.length === 0) {
            bailInkWidths.push(cur.lineWidth);
          } else {
            bailBronzeWidths.push(cur.lineWidth);
          }
        }
        if (cur.op === 'fill' && prev.op === 'arc' && prev.r !== undefined) {
          if (cur.style === PALETTE.amberPrimary && (cur.alpha ?? 1) > 0.5) {
            amberPrimaryR = prev.r;
          } else if (cur.style === PALETTE.amberBright) {
            amberBrightR = prev.r;
          } else if (cur.style === PALETTE.textPrimary) {
            sparkR = prev.r;
          } else if (
            Math.abs((prev.sx ?? 1) - (prev.sy ?? 1)) < 1e-3 &&
            cur.style !== PALETTE.amberPrimary &&
            (cur.alpha ?? 1) > 0.9
          ) {
            finialDotRadius = prev.r;
          }
        }
      }

      return {
        octagonCount: octagonStrokes.length,
        outerOctInkLw: octagonStrokes[0]?.[0] ?? 0,
        outerOctBronzeLw: octagonStrokes[0]?.[1] ?? 0,
        innerOctFiligreeLw: octagonStrokes[1]?.[0] ?? 0,
        bailInkLw: bailInkWidths[0] ?? 0,
        bailBronzeLw: bailBronzeWidths[0] ?? 0,
        finialDotRadius,
        amberPrimaryR,
        amberBrightR,
        sparkR,
      };
    };

    const viewports = [
      { label: '48px', gridW: 20, gridH: 13 },
      { label: '54px', gridW: 16, gridH: 10 },
      { label: '64px', gridW: 10, gridH: 8 },
    ] as const;
    const peakDownT = Math.PI / 2 / 3.1;
    const peakUpAndBreathT = 5.57;

    for (const vp of viewports) {
      const { tileSize, originX, originY } = computeViewportGeometry(
        vp.gridW,
        vp.gridH,
        VIEWPORT.width,
        VIEWPORT.height,
      );
      const gx = 3;
      const gy = 3;
      const tx = originX + gx * tileSize;
      const ty = originY + gy * tileSize;

      // 1. Compact 0.29x corner-hover over marked tiles (effSize < 20 across 48px/54px/64px)
      for (const marker of ['boss', 'relic', 'exit'] as const) {
        for (const hasSconce of [false, true] as const) {
          for (const t of [0, peakDownT, peakUpAndBreathT] as const) {
            const rec = createRecordingCtx();
            drawDungeonViewport(
              rec.ctx,
              buildMarkerRoomView({
                width: vp.gridW,
                height: vp.gridH,
                markerAt: { x: gx, y: gy, marker, hasLantern: hasSconce },
                patrolLanterns: [{ x: gx, y: gy, lightRadius: 3 }],
              }),
              VIEWPORT.width,
              VIEWPORT.height,
              t,
              { skipPlayerToken: true },
            );
            expect(rec.getSaveDepth()).toBe(0);
            const pass2cOps = extractPass2cOps(rec.ops);
            assertBeaconBoundsAndClearance(
              pass2cOps,
              tx,
              ty,
              tileSize,
              `[P2-W1] ${vp.label} marker=${marker} sconce=${String(hasSconce)} t=${t.toFixed(2)}`,
              { expectedSide: hasSconce ? 'left' : 'right', marker, beaconScale: 0.29 },
            );
            const prim = inspectBeaconPrimitives(pass2cOps);
            expect(prim.octagonCount, `${vp.label} compact hover skips sub-pixel inner filigree`).toBe(1);
            expect(prim.outerOctInkLw, `${vp.label} outer octagon ink >= 1.25px`).toBeGreaterThanOrEqual(1.25);
            expect(prim.outerOctBronzeLw, `${vp.label} outer octagon bronze rim >= 0.9px`).toBeGreaterThanOrEqual(0.9);
            expect(prim.bailInkLw, `${vp.label} bail/finial ink >= 1.25px`).toBeGreaterThanOrEqual(1.25);
            expect(prim.bailBronzeLw, `${vp.label} bail/finial bronze >= 0.85px`).toBeGreaterThanOrEqual(0.85);
            expect(prim.finialDotRadius, `${vp.label} finial dot radius >= 0.75px`).toBeGreaterThanOrEqual(0.75);
            expect(prim.amberPrimaryR, `${vp.label} amberPrimary ember >= 1.65px`).toBeGreaterThanOrEqual(1.65);
            expect(prim.amberBrightR, `${vp.label} amberBright ember >= 1.05px`).toBeGreaterThanOrEqual(1.05);
            expect(prim.sparkR, `${vp.label} textPrimary spark >= 0.65px`).toBeGreaterThanOrEqual(0.65);
          }
        }
      }

      // 2. Full-size un-offset beacon (beaconScale = 1, effSize >= 20) stays 100% bit-identical with 2 octagons!
      const fullRec = createRecordingCtx();
      drawDungeonViewport(
        fullRec.ctx,
        buildMarkerRoomView({
          width: vp.gridW,
          height: vp.gridH,
          markerAt: { x: gx, y: gy, marker: 'none' },
          patrolLanterns: [{ x: gx, y: gy, lightRadius: 3 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0,
        { skipPlayerToken: true },
      );
      expect(fullRec.getSaveDepth()).toBe(0);
      const fullPrim = inspectBeaconPrimitives(extractPass2cOps(fullRec.ops));
      const fullScale = tileSize / TILE_METRICS.size;
      const fullR = tileSize * 0.24;
      expect(fullPrim.octagonCount, `${vp.label} full-size beacon retains outer + inner filigree octagons`).toBe(2);
      expect(fullPrim.outerOctInkLw).toBeCloseTo(Math.max(2.6, 3.2 * fullScale), 5);
      expect(fullPrim.outerOctBronzeLw).toBeCloseTo(Math.max(1.55, 1.95 * fullScale), 5);
      expect(fullPrim.innerOctFiligreeLw).toBeCloseTo(Math.max(0.95, 1.15 * fullScale), 5);
      expect(fullPrim.bailInkLw).toBeCloseTo(Math.max(2.2, 2.7 * fullScale), 5);
      expect(fullPrim.bailBronzeLw).toBeCloseTo(Math.max(1.15, 1.45 * fullScale), 5);
      expect(fullPrim.finialDotRadius).toBeCloseTo(Math.max(1.1, fullR * 0.12), 5);
      expect(fullPrim.amberPrimaryR).toBeCloseTo(Math.max(1.8, fullR * (0.44 + 0.05 * 0.5)), 5);
      expect(fullPrim.amberBrightR).toBeCloseTo(Math.max(1.2, fullR * (0.26 + 0.03 * 0.5)), 5);
      expect(fullPrim.sparkR).toBeCloseTo(Math.max(0.85, fullR * 0.1), 5);
    }

    // 3. Fractional glide across effSize = 20 threshold transitions cleanly (2 octagons -> 1 octagon) with zero rgba churn
    const glideRecOuter = createRecordingCtx();
    drawDungeonViewport(
      glideRecOuter.ctx,
      buildMarkerRoomView({
        width: 20,
        height: 13,
        markerAt: { x: 4, y: 3, marker: 'boss' },
        patrolLanterns: [{ x: 3.5, y: 3, lightRadius: 3 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0,
      { skipPlayerToken: true },
    );
    const glideRecInner = createRecordingCtx();
    drawDungeonViewport(
      glideRecInner.ctx,
      buildMarkerRoomView({
        width: 20,
        height: 13,
        markerAt: { x: 4, y: 3, marker: 'boss' },
        patrolLanterns: [{ x: 4.0, y: 3, lightRadius: 3 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0,
      { skipPlayerToken: true },
    );
    expect(inspectBeaconPrimitives(extractPass2cOps(glideRecOuter.ops)).octagonCount).toBe(2);
    expect(inspectBeaconPrimitives(extractPass2cOps(glideRecInner.ops)).octagonCount).toBe(1);
    expect(extractUniqueRgbaStrings(glideRecInner.styles)).toEqual(
      extractUniqueRgbaStrings(glideRecOuter.styles),
    );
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

  it('[P1-B] preserves horizontal & vertical corridor paving on legacy (isCorridor=undefined) 1-tile padding=1 room bridges while still excluding 1x1 interior room pillars across Floors 1-5', () => {
    const BRIDGE_W = 14;
    const BRIDGE_H = 12;
    const { tileSize, originX, originY } = computeViewportGeometry(
      BRIDGE_W,
      BRIDGE_H,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pad = tileSize * 2;
    const drawOriginX = originX + pad;
    const drawOriginY = originY + pad;

    // Legacy (isCorridor: undefined everywhere) padding=1 room layout:
    // - Room A: x in [1..4], y in [1..5]
    // - Room B: x in [6..12], y in [1..5] with 1x1 interior pillars at (9,2) and (11,2)
    // - 1-tile vertical dividing wall at x=5 with horizontal 1-tile room bridge at (5,3)
    //   -> N=(5,2) wall, S=(5,4) wall, NW=(4,2) & NE=(6,2) room floors, SW=(4,4) & SE=(6,4) room floors,
    //      while north2=(5,1) and south2=(5,5) continue as dividing wall!
    // - Room C: x in [1..4], y in [7..10]
    // - 1-tile horizontal dividing wall at y=6 with vertical 1-tile room bridge at (2,6)
    //   -> W=(1,6) wall, E=(3,6) wall, NW=(1,5) & SW=(1,7) room floors, NE=(3,5) & SE=(3,7) room floors,
    //      while west2=(0,6) and east2=(4,6) continue as dividing wall!
    // - Real 1x1 interior room pillars inside Room B:
    //   (9,1) pinched between outer wall (9,0) and pillar (9,2) with floor south2=(9,3) -> 'none'
    //   (10,2) pinched between pillar (9,2) (floor west2=(8,2)) and pillar (11,2) (floor east2=(12,2)) -> 'none'
    const buildPadding1BridgeView = (
      floor: FloorNumber,
      duplicateCornerCell = false,
    ): DungeonRenderView => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < BRIDGE_H; y += 1) {
        for (let x = 0; x < BRIDGE_W; x += 1) {
          const inRoomA = x >= 1 && x <= 4 && y >= 1 && y <= 5;
          const inRoomB = x >= 6 && x <= 12 && y >= 1 && y <= 5;
          const inRoomC = x >= 1 && x <= 4 && y >= 7 && y <= 10;
          const isHorizBridge = x === 5 && y === 3;
          const isVertBridge = x === 2 && y === 6;
          const isInteriorPillar = (x === 9 && y === 2) || (x === 11 && y === 2);
          const walkable = (inRoomA || inRoomB || inRoomC || isHorizBridge || isVertBridge) && !isInteriorPillar;
          cells.push({
            x,
            y,
            walkable,
            fog: 'visible',
            marker: 'none',
            hasLantern: false,
          });
        }
      }
      if (duplicateCornerCell) {
        cells.push({ x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false });
      }
      return {
        floor,
        width: BRIDGE_W,
        height: BRIDGE_H,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
      };
    };

    for (const floor of [1, 2, 3, 4, 5] as const) {
      for (const useMapFallback of [false, true] as const) {
        const view = buildPadding1BridgeView(floor, useMapFallback);
        const mode = useMapFallback ? 'cellLookup' : 'gridCells';

        const horizBridgeOps = renderColdAndExtract(view, 5, 3);
        const horizRef = renderTileRef(
          floor,
          5,
          3,
          drawOriginX + 5 * tileSize,
          drawOriginY + 3 * tileSize,
          tileSize,
          'horizontal',
        );
        const horizNoneRef = renderTileRef(
          floor,
          5,
          3,
          drawOriginX + 5 * tileSize,
          drawOriginY + 3 * tileSize,
          tileSize,
          'none',
        );
        expect(
          horizBridgeOps,
          `${floor}F [${mode}] padding=1 horizontal 1-tile room bridge (5,3) must render 'horizontal'`,
        ).toEqual(horizRef);
        expect(horizBridgeOps).not.toEqual(horizNoneRef);

        const vertBridgeOps = renderColdAndExtract(view, 2, 6);
        const vertRef = renderTileRef(
          floor,
          2,
          6,
          drawOriginX + 2 * tileSize,
          drawOriginY + 6 * tileSize,
          tileSize,
          'vertical',
        );
        const vertNoneRef = renderTileRef(
          floor,
          2,
          6,
          drawOriginX + 2 * tileSize,
          drawOriginY + 6 * tileSize,
          tileSize,
          'none',
        );
        expect(
          vertBridgeOps,
          `${floor}F [${mode}] padding=1 vertical 1-tile room bridge (2,6) must render 'vertical'`,
        ).toEqual(vertRef);
        expect(vertBridgeOps).not.toEqual(vertNoneRef);

        // Real 1x1 interior room pillars STILL resolve 'none' (room paving)
        expect(
          renderColdAndExtract(view, 9, 1),
          `${floor}F [${mode}] N/S room tile pinched by 1x1 interior pillar (9,1) must stay 'none'`,
        ).toEqual(
          renderTileRef(floor, 9, 1, drawOriginX + 9 * tileSize, drawOriginY + 1 * tileSize, tileSize, 'none'),
        );
        expect(
          renderColdAndExtract(view, 10, 2),
          `${floor}F [${mode}] W/E room tile pinched between 1x1 interior pillars (10,2) must stay 'none'`,
        ).toEqual(
          renderTileRef(floor, 10, 2, drawOriginX + 10 * tileSize, drawOriginY + 2 * tileSize, tileSize, 'none'),
        );
      }
    }
  });

  it('[P1-B] maintains bit-for-bit StaticDungeonCache incremental parity when distance-2 cardinal cells (x, y+-2) / (x+-2, y) reveal or toggle beside isCorridor=undefined bridge/pillar tiles', () => {
    const DIST2_W = 14;
    const DIST2_H = 12;
    const { tileSize, originX, originY } = computeViewportGeometry(
      DIST2_W,
      DIST2_H,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pad = tileSize * 2;
    const drawOriginX = originX + pad;
    const drawOriginY = originY + pad;

    // 14x12 layout testing ALL 4 distance-2 cardinal directions for legacy isCorridor=undefined cells:
    // - North-2 probe on (9,4): north wall/pillar at (9,3), south outer wall at (9,5), diagonals (8,3)&(10,3) visible floor;
    //   distance-2 north cell is (9,2) (flips hidden -> visible floor -> visible wall -> explored floor -> hidden).
    // - South-2 probe on (3,1): north outer wall at (3,0), south pillar at (3,2), diagonals (2,2)&(4,2) visible floor;
    //   distance-2 south cell is (3,3).
    // - West-2 probe on (10,8): west pillar at (9,8), east wall at (11,8), diagonals (9,7)&(9,9) visible floor;
    //   distance-2 west cell is (8,8).
    // - East-2 probe on (4,8): west wall at (3,8), east pillar at (5,8), diagonals (5,7)&(5,9) visible floor;
    //   distance-2 east cell is (6,8).
    // - Dividing-wall distance-2 reveal on 1-tile bridge (5,3) where dividing wall (5,1) reveals hidden -> visible wall.
    const buildDist2View = (
      floor: FloorNumber,
      overrides?: {
        readonly fogOverride?: (x: number, y: number) => FogState | undefined;
        readonly walkableOverride?: (x: number, y: number, base: boolean) => boolean;
        readonly omitCell?: (x: number, y: number) => boolean;
        readonly playerX?: number;
        readonly playerY?: number;
      },
    ): DungeonRenderView => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < DIST2_H; y += 1) {
        for (let x = 0; x < DIST2_W; x += 1) {
          if (overrides?.omitCell?.(x, y) === true) {
            continue;
          }
          const inTopLeftRoom = x >= 1 && x <= 4 && y >= 1 && y <= 4;
          const inTopRightRoom = x >= 6 && x <= 12 && y >= 1 && y <= 4;
          const isBridge = x === 5 && y === 3;
          const inBottomRoom = x >= 4 && x <= 10 && y >= 7 && y <= 9;
          const isPillar =
            (x === 3 && y === 2) ||
            (x === 9 && y === 3) ||
            (x === 5 && y === 8) ||
            (x === 9 && y === 8);
          const baseWalkable = (inTopLeftRoom || inTopRightRoom || isBridge || inBottomRoom) && !isPillar;
          const walkable = overrides?.walkableOverride?.(x, y, baseWalkable) ?? baseWalkable;
          const fog = overrides?.fogOverride?.(x, y) ?? 'visible';
          cells.push({
            x,
            y,
            walkable,
            fog,
            marker: 'none',
            hasLantern: false,
          });
        }
      }
      return {
        floor,
        width: DIST2_W,
        height: DIST2_H,
        playerX: overrides?.playerX ?? Number.NaN,
        playerY: overrides?.playerY ?? Number.NaN,
        cells,
      };
    };

    const dist2Probes: readonly {
      readonly label: string;
      readonly targetX: number;
      readonly targetY: number;
      readonly d2X: number;
      readonly d2Y: number;
      readonly corridorAxisWhenD2Wall: CorridorAxis;
    }[] = [
      { label: 'north-2 (x,y-2)', targetX: 9, targetY: 4, d2X: 9, d2Y: 2, corridorAxisWhenD2Wall: 'horizontal' },
      { label: 'south-2 (x,y+2)', targetX: 3, targetY: 1, d2X: 3, d2Y: 3, corridorAxisWhenD2Wall: 'horizontal' },
      { label: 'west-2 (x-2,y)', targetX: 10, targetY: 8, d2X: 8, d2Y: 8, corridorAxisWhenD2Wall: 'vertical' },
      { label: 'east-2 (x+2,y)', targetX: 4, targetY: 8, d2X: 6, d2Y: 8, corridorAxisWhenD2Wall: 'vertical' },
    ];

    for (const floor of [1, 3, 5] as const) {
      for (const probe of dist2Probes) {
        const viewHiddenFloor = buildDist2View(floor, {
          fogOverride: (x, y) => (x === probe.d2X && y === probe.d2Y ? 'hidden' : 'visible'),
        });
        const viewHiddenWall = buildDist2View(floor, {
          fogOverride: (x, y) => (x === probe.d2X && y === probe.d2Y ? 'hidden' : 'visible'),
          walkableOverride: (x, y, base) => (x === probe.d2X && y === probe.d2Y ? false : base),
        });
        const viewVisibleFloor = buildDist2View(floor);
        const viewVisibleWall = buildDist2View(floor, {
          walkableOverride: (x, y, base) => (x === probe.d2X && y === probe.d2Y ? false : base),
        });
        const viewExploredFloor = buildDist2View(floor, {
          fogOverride: (x, y) => (x === probe.d2X && y === probe.d2Y ? 'explored' : 'visible'),
        });

        // Cold references computed before starting incremental session
        const coldHiddenFloor = renderColdAndExtract(viewHiddenFloor, probe.targetX, probe.targetY);
        const coldHiddenWall = renderColdAndExtract(viewHiddenWall, probe.targetX, probe.targetY);
        const coldVisibleFloor = renderColdAndExtract(viewVisibleFloor, probe.targetX, probe.targetY);
        const coldVisibleWall = renderColdAndExtract(viewVisibleWall, probe.targetX, probe.targetY);
        const coldExploredFloor = renderColdAndExtract(viewExploredFloor, probe.targetX, probe.targetY);

        const targetTx = drawOriginX + probe.targetX * tileSize;
        const targetTy = drawOriginY + probe.targetY * tileSize;
        expect(coldHiddenFloor, `${floor}F ${probe.label}: hidden d2 shadow keeps room paving ('none')`).toEqual(
          renderTileRef(floor, probe.targetX, probe.targetY, targetTx, targetTy, tileSize, 'none'),
        );
        expect(coldHiddenWall, `${floor}F ${probe.label}: hidden wall vs hidden floor at d2 renders bit-identically (zero fog leak)`).toEqual(
          coldHiddenFloor,
        );
        expect(coldVisibleFloor, `${floor}F ${probe.label}: visible floor d2 stays bit-identical to hidden d2 (zero pop-in)`).toEqual(
          coldHiddenFloor,
        );
        expect(coldVisibleWall, `${floor}F ${probe.label}: known wall d2 restores corridor paving`).toEqual(
          renderTileRef(floor, probe.targetX, probe.targetY, targetTx, targetTy, tileSize, probe.corridorAxisWhenD2Wall),
        );
        expect(coldExploredFloor).toEqual(coldVisibleFloor);

        // Incremental session: hidden wall -> visible wall -> explored floor -> visible wall -> hidden floor -> visible floor
        disposeTileCaches();
        if (activeDom !== null) activeDom.restore();
        activeDom = installSpyDom();
        const incMain = createRecordingCtx();

        drawDungeonViewport(incMain.ctx, viewHiddenWall, VIEWPORT.width, VIEWPORT.height, 0.1, {
          skipPlayerToken: true,
        });
        const incSc = activeDom.findStaticDungeonCanvas();
        expect(incSc).toBeDefined();
        if (incSc === undefined) return;
        expect(extractTileClipBlock(incSc.ctxHandle.ops, targetTx, targetTy, tileSize)).toEqual(
          coldHiddenWall,
        );

        // Step 1: ONLY d2 flips hidden wall -> visible wall (isPresentNonWallState true->false while isKnownWalkableState stays false!)
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewVisibleWall, VIEWPORT.width, VIEWPORT.height, 0.2, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.getSaveDepth()).toBe(0);
        expect(incSc.ctxHandle.counts.clearRect, `${floor}F ${probe.label}: hidden->visible wall uses incremental patch`).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, targetTx, targetTy, tileSize),
          `${floor}F ${probe.label}: incremental hidden->visible wall repaints target to corridor paving bit-for-bit`,
        ).toEqual(coldVisibleWall);

        // Step 2: ONLY d2 flips visible wall -> explored floor (secret wall reveal: isPresentNonWallState false->true)
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewExploredFloor, VIEWPORT.width, VIEWPORT.height, 0.3, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.getSaveDepth()).toBe(0);
        expect(incSc.ctxHandle.counts.clearRect, `${floor}F ${probe.label}: wall->explored floor uses incremental patch`).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, targetTx, targetTy, tileSize),
          `${floor}F ${probe.label}: incremental wall->explored floor matches cold redraw bit-for-bit`,
        ).toEqual(coldExploredFloor);

        // Step 3: ONLY d2 flips explored floor -> visible wall
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewVisibleWall, VIEWPORT.width, VIEWPORT.height, 0.4, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.getSaveDepth()).toBe(0);
        expect(incSc.ctxHandle.counts.clearRect, `${floor}F ${probe.label}: explored floor->visible wall uses incremental patch`).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, targetTx, targetTy, tileSize),
          `${floor}F ${probe.label}: incremental explored floor->visible wall matches cold redraw bit-for-bit`,
        ).toEqual(coldVisibleWall);

        // Step 4: ONLY d2 flips visible wall -> hidden floor (isPresentNonWallState false->true while isKnownWalkableState stays false!)
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewHiddenFloor, VIEWPORT.width, VIEWPORT.height, 0.5, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.getSaveDepth()).toBe(0);
        expect(incSc.ctxHandle.counts.clearRect, `${floor}F ${probe.label}: visible wall->hidden uses incremental patch`).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, targetTx, targetTy, tileSize),
          `${floor}F ${probe.label}: incremental visible wall->hidden repaints target to room paving bit-for-bit`,
        ).toEqual(coldHiddenFloor);

        // Step 5: ONLY d2 flips hidden floor -> visible floor (target stays room paving 'none' with zero pop-in!)
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewVisibleFloor, VIEWPORT.width, VIEWPORT.height, 0.6, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.getSaveDepth()).toBe(0);
        expect(incSc.ctxHandle.counts.clearRect, `${floor}F ${probe.label}: hidden->visible floor uses incremental patch`).toBe(1);
        const popInBlock = extractTileClipBlock(incSc.ctxHandle.ops, targetTx, targetTy, tileSize);
        if (popInBlock.length > 0) {
          expect(popInBlock).toEqual(coldVisibleFloor);
        }
      }

      // Dividing wall (5,1) revealing hidden -> visible wall north-2 of bridge (5,3):
      // starts as 'none' (zero hidden-wall leakage) and incrementally repaints to 'horizontal' matching cold rebuild!
      const bridgeWallHidden = buildDist2View(floor, {
        fogOverride: (x, y) => (x === 5 && y === 1 ? 'hidden' : 'visible'),
      });
      const bridgeWallVisible = buildDist2View(floor);
      const coldBridgeBefore = renderColdAndExtract(bridgeWallHidden, 5, 3);
      const coldBridgeAfter = renderColdAndExtract(bridgeWallVisible, 5, 3);
      const bridgeTx = drawOriginX + 5 * tileSize;
      const bridgeTy = drawOriginY + 3 * tileSize;
      expect(coldBridgeBefore).toEqual(
        renderTileRef(floor, 5, 3, bridgeTx, bridgeTy, tileSize, 'none'),
      );
      expect(coldBridgeAfter).toEqual(
        renderTileRef(floor, 5, 3, bridgeTx, bridgeTy, tileSize, 'horizontal'),
      );

      disposeTileCaches();
      if (activeDom !== null) activeDom.restore();
      activeDom = installSpyDom();
      const bridgeMain = createRecordingCtx();
      drawDungeonViewport(bridgeMain.ctx, bridgeWallHidden, VIEWPORT.width, VIEWPORT.height, 0.1, {
        skipPlayerToken: true,
      });
      const bridgeSc = activeDom.findStaticDungeonCanvas();
      expect(bridgeSc).toBeDefined();
      if (bridgeSc === undefined) return;
      expect(extractTileClipBlock(bridgeSc.ctxHandle.ops, bridgeTx, bridgeTy, tileSize)).toEqual(
        coldBridgeBefore,
      );
      bridgeSc.ctxHandle.reset();
      drawDungeonViewport(bridgeMain.ctx, bridgeWallVisible, VIEWPORT.width, VIEWPORT.height, 0.2, {
        skipPlayerToken: true,
      });
      expect(bridgeSc.ctxHandle.getSaveDepth()).toBe(0);
      expect(bridgeSc.ctxHandle.counts.clearRect).toBe(1);
      const bridgePatchBlock = extractTileClipBlock(bridgeSc.ctxHandle.ops, bridgeTx, bridgeTy, tileSize);
      expect(bridgePatchBlock, `${floor}F dividing wall hidden->visible wall must dirty & repaint bridge (5,3) to horizontal`).toEqual(
        coldBridgeAfter,
      );

      // Absent <-> present distance-2 cardinal transitions on north-2 (9,2) beside target (9,4):
      // tests BOTH absent <-> present hidden (where isKnownWalkableState stays false!) AND absent <-> present visible floor.
      const viewAbsent = buildDist2View(floor, {
        omitCell: (x, y) => x === 9 && y === 2,
      });
      const viewPresentHidden = buildDist2View(floor, {
        fogOverride: (x, y) => (x === 9 && y === 2 ? 'hidden' : 'visible'),
      });
      const viewPresent = buildDist2View(floor);
      const coldAbsent = renderColdAndExtract(viewAbsent, 9, 4);
      const coldPresentHidden = renderColdAndExtract(viewPresentHidden, 9, 4);
      const coldPresent = renderColdAndExtract(viewPresent, 9, 4);
      const absentTx = drawOriginX + 9 * tileSize;
      const absentTy = drawOriginY + 4 * tileSize;
      expect(coldAbsent).toEqual(renderTileRef(floor, 9, 4, absentTx, absentTy, tileSize, 'horizontal'));
      expect(coldPresentHidden).toEqual(renderTileRef(floor, 9, 4, absentTx, absentTy, tileSize, 'none'));
      expect(coldPresent).toEqual(coldPresentHidden);

      disposeTileCaches();
      if (activeDom !== null) activeDom.restore();
      activeDom = installSpyDom();
      const absMain = createRecordingCtx();
      drawDungeonViewport(absMain.ctx, viewAbsent, VIEWPORT.width, VIEWPORT.height, 0.1, {
        skipPlayerToken: true,
      });
      const absSc = activeDom.findStaticDungeonCanvas();
      expect(absSc).toBeDefined();
      if (absSc === undefined) return;

      // absent -> present hidden (isPresentNonWallState false -> true while isKnownWalkableState stays false!)
      absSc.ctxHandle.reset();
      drawDungeonViewport(absMain.ctx, viewPresentHidden, VIEWPORT.width, VIEWPORT.height, 0.15, {
        skipPlayerToken: true,
      });
      expect(absSc.ctxHandle.getSaveDepth()).toBe(0);
      expect(absSc.ctxHandle.counts.clearRect, `${floor}F absent->present hidden d2 uses incremental patch`).toBe(1);
      expect(
        extractTileClipBlock(absSc.ctxHandle.ops, absentTx, absentTy, tileSize),
        `${floor}F absent->present hidden d2 repaints target bit-for-bit`,
      ).toEqual(coldPresentHidden);

      // present hidden -> absent
      absSc.ctxHandle.reset();
      drawDungeonViewport(absMain.ctx, viewAbsent, VIEWPORT.width, VIEWPORT.height, 0.2, {
        skipPlayerToken: true,
      });
      expect(absSc.ctxHandle.getSaveDepth()).toBe(0);
      expect(absSc.ctxHandle.counts.clearRect, `${floor}F present hidden->absent d2 uses incremental patch`).toBe(1);
      expect(
        extractTileClipBlock(absSc.ctxHandle.ops, absentTx, absentTy, tileSize),
        `${floor}F present hidden->absent d2 repaints target bit-for-bit`,
      ).toEqual(coldAbsent);

      // absent -> present visible floor -> absent
      absSc.ctxHandle.reset();
      drawDungeonViewport(absMain.ctx, viewPresent, VIEWPORT.width, VIEWPORT.height, 0.25, {
        skipPlayerToken: true,
      });
      expect(absSc.ctxHandle.getSaveDepth()).toBe(0);
      expect(absSc.ctxHandle.counts.clearRect, `${floor}F absent->present floor d2 uses incremental patch`).toBe(1);
      expect(
        extractTileClipBlock(absSc.ctxHandle.ops, absentTx, absentTy, tileSize),
        `${floor}F absent->present floor d2 matches cold redraw bit-for-bit`,
      ).toEqual(coldPresent);

      absSc.ctxHandle.reset();
      drawDungeonViewport(absMain.ctx, viewAbsent, VIEWPORT.width, VIEWPORT.height, 0.3, {
        skipPlayerToken: true,
      });
      expect(absSc.ctxHandle.getSaveDepth()).toBe(0);
      expect(absSc.ctxHandle.counts.clearRect, `${floor}F present floor->absent d2 uses incremental patch`).toBe(1);
      expect(
        extractTileClipBlock(absSc.ctxHandle.ops, absentTx, absentTy, tileSize),
        `${floor}F present floor->absent d2 matches cold redraw bit-for-bit`,
      ).toEqual(coldAbsent);

      // Simultaneous hasShift scroll-blit (camera jump 3 tiles > pad = 2 tiles) + distance-2 cardinal reveal:
      // target (9,4) stays strictly inside the shifted valid region [0, bufW + shiftX] while north-2 (9,2) reveals
      // hidden wall -> visible wall (isPresentNonWallState true -> false), proving distance-2 dirtying triggers
      // and matches cold rebuild under scroll-blit!
      const shiftViewBefore = buildDist2View(floor, {
        fogOverride: (x, y) => (x === 9 && y === 2 ? 'hidden' : 'visible'),
        walkableOverride: (x, y, base) => (x === 9 && y === 2 ? false : base),
        playerX: 5,
        playerY: 5,
      });
      const shiftViewAfter = buildDist2View(floor, {
        walkableOverride: (x, y, base) => (x === 9 && y === 2 ? false : base),
        playerX: 8,
        playerY: 5,
      });
      const shiftOriginAfterX = Math.round(VIEWPORT.width * 0.5 - (8 + 0.5) * tileSize);
      const shiftOriginAfterY = Math.round(VIEWPORT.height * 0.5 - (5 + 0.5) * tileSize);
      const shiftTargetTx = shiftOriginAfterX + pad + 9 * tileSize;
      const shiftTargetTy = shiftOriginAfterY + pad + 4 * tileSize;

      disposeTileCaches();
      if (activeDom !== null) activeDom.restore();
      activeDom = installSpyDom();
      const shiftColdMain = createRecordingCtx();
      drawDungeonViewport(shiftColdMain.ctx, shiftViewAfter, VIEWPORT.width, VIEWPORT.height, 0.2, {
        skipPlayerToken: true,
      });
      const shiftColdSc = activeDom.findStaticDungeonCanvas();
      expect(shiftColdSc).toBeDefined();
      if (shiftColdSc === undefined) return;
      const coldShiftTarget = extractTileClipBlock(
        shiftColdSc.ctxHandle.ops,
        shiftTargetTx,
        shiftTargetTy,
        tileSize,
      );
      expect(coldShiftTarget).toEqual(
        renderTileRef(floor, 9, 4, shiftTargetTx, shiftTargetTy, tileSize, 'horizontal'),
      );

      disposeTileCaches();
      if (activeDom !== null) activeDom.restore();
      activeDom = installSpyDom();
      const shiftIncMain = createRecordingCtx();
      drawDungeonViewport(shiftIncMain.ctx, shiftViewBefore, VIEWPORT.width, VIEWPORT.height, 0.1, {
        skipPlayerToken: true,
      });
      const shiftIncSc = activeDom.findStaticDungeonCanvas();
      expect(shiftIncSc).toBeDefined();
      if (shiftIncSc === undefined) return;

      shiftIncSc.ctxHandle.reset();
      drawDungeonViewport(shiftIncMain.ctx, shiftViewAfter, VIEWPORT.width, VIEWPORT.height, 0.2, {
        skipPlayerToken: true,
      });
      expect(shiftIncSc.ctxHandle.getSaveDepth()).toBe(0);
      expect(
        shiftIncSc.ctxHandle.counts.drawImage,
        `${floor}F scroll > pad must self-blit static cache via drawImage`,
      ).toBe(1);
      expect(
        shiftIncSc.ctxHandle.counts.clearRect,
        `${floor}F scroll + d2 reveal must use incremental patch rather than full rebuild`,
      ).toBe(1);
      expect(
        extractTileClipBlock(shiftIncSc.ctxHandle.ops, shiftTargetTx, shiftTargetTy, tileSize),
        `${floor}F simultaneous hasShift + d2 hidden->visible wall reveal matches cold redraw bit-for-bit`,
      ).toEqual(coldShiftTarget);
    }
  });

  it('[P1-W1] prevents legacy (isCorridor=undefined) pillared-room shadow misclassification with zero pop-in, zero hidden-tile leakage, outer-border safety, and 500-trial StaticDungeonCache fuzz parity', () => {
    const PEEK_W = 11;
    const PEEK_H = 9;
    const { tileSize, originX, originY } = computeViewportGeometry(
      PEEK_W,
      PEEK_H,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pad = tileSize * 2;
    const drawOriginX = originX + pad;
    const drawOriginY = originY + pad;

    // 1. Pillared room peek across Floors 1-5 (both gridCells & cellLookup fallback):
    //    Room interior x in [1..9], y in [1..7], perimeter walls on border.
    //    Interior 1x1 pillar at (5,6) directly north of floor tile (5,7) (which touches south perimeter wall (5,8)).
    //    When peeking from south/side of the pillar: nw=(4,6) & ne=(6,6) are visible room floor,
    //    while north2=(5,5) is in the pillar's shadow (fog: 'hidden').
    //    Also test outer-border safety on a genuine 1-tile corridor notch on border row y=1 where north=(2,0)
    //    is outer border wall (north2=(2,-1) is out-of-bounds undefined) and south=(2,2) is known wall.
    const buildPillaredRoomPeekView = (
      floor: FloorNumber,
      north2Fog: FogState,
      north2Walkable: boolean,
      duplicateCornerCell = false,
    ): DungeonRenderView => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < PEEK_H; y += 1) {
        for (let x = 0; x < PEEK_W; x += 1) {
          const isOuterWall = x === 0 || y === 0 || x === PEEK_W - 1 || y === PEEK_H - 1;
          const isPillar = x === 5 && y === 6;
          // Border corridor pocket at (2,1): north=(2,0) outer wall (north2 out-of-bounds!), south=(2,2) wall,
          // south2=(2,3) wall so (2,1) is a real horizontal corridor along the outer north rim!
          const isPocketWall = (x === 2 && y === 2) || (x === 2 && y === 3);
          let walkable = !isOuterWall && !isPillar && !isPocketWall;
          let fog: FogState = 'visible';
          if (x === 5 && y === 5) {
            fog = north2Fog;
            walkable = north2Walkable;
          }
          cells.push({
            x,
            y,
            walkable,
            fog,
            marker: 'none',
            hasLantern: false,
          });
        }
      }
      if (duplicateCornerCell) {
        cells.push({ x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false });
      }
      return {
        floor,
        width: PEEK_W,
        height: PEEK_H,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
      };
    };

    for (const floor of [1, 2, 3, 4, 5] as const) {
      for (const useMapFallback of [false, true] as const) {
        const mode = useMapFallback ? 'cellLookup' : 'gridCells';
        const shadowFloorOps = renderColdAndExtract(
          buildPillaredRoomPeekView(floor, 'hidden', true, useMapFallback),
          5,
          7,
        );
        const shadowWallOps = renderColdAndExtract(
          buildPillaredRoomPeekView(floor, 'hidden', false, useMapFallback),
          5,
          7,
        );
        const revealedFloorOps = renderColdAndExtract(
          buildPillaredRoomPeekView(floor, 'visible', true, useMapFallback),
          5,
          7,
        );
        const roomRef = renderTileRef(
          floor,
          5,
          7,
          drawOriginX + 5 * tileSize,
          drawOriginY + 7 * tileSize,
          tileSize,
          'none',
        );
        expect(
          shadowFloorOps,
          `${floor}F [${mode}] room tile (5,7) beside pillar with hidden north2 shadow must render room paving ('none')`,
        ).toEqual(roomRef);
        expect(
          shadowWallOps,
          `${floor}F [${mode}] hidden walkable vs hidden wall at north2 must render bit-identically (zero map leakage)`,
        ).toEqual(shadowFloorOps);
        expect(
          revealedFloorOps,
          `${floor}F [${mode}] stepping around pillar (hidden->visible walkable at north2) must have zero pop-in`,
        ).toEqual(shadowFloorOps);

        // Outer border safety: (2,1) has north=(2,0) with north2=undefined (OOB) and south=(2,2)+south2=(2,3) walls -> stays 'horizontal'
        const borderPocketOps = renderColdAndExtract(
          buildPillaredRoomPeekView(floor, 'hidden', true, useMapFallback),
          2,
          1,
        );
        expect(
          borderPocketOps,
          `${floor}F [${mode}] outer-border corridor (2,1) with OOB north2=undefined must keep 'horizontal' paving`,
        ).toEqual(
          renderTileRef(
            floor,
            2,
            1,
            drawOriginX + 2 * tileSize,
            drawOriginY + 1 * tileSize,
            tileSize,
            'horizontal',
          ),
        );
      }
    }

    // 2. Deterministic 500-trial stateful StaticDungeonCache incremental-vs-cold fuzz parity across Floors 1-5:
    //    Randomly mutates 1-2 cells per trial across {absent, hidden-wall, hidden-floor, explored-wall,
    //    explored-floor, visible-wall, visible-floor} and tri-state isCorridor, asserting 100% bit-exact parity
    //    for EVERY cell on the persistent cached static canvas vs a fresh cold rebuild!
    const FUZZ_W = 7;
    const FUZZ_H = 7;
    const fuzzGeom = computeViewportGeometry(FUZZ_W, FUZZ_H, VIEWPORT.width, VIEWPORT.height);
    const fuzzPad = fuzzGeom.tileSize * 2;
    const fuzzDrawX = fuzzGeom.originX + fuzzPad;
    const fuzzDrawY = fuzzGeom.originY + fuzzPad;

    let rngState = 0x5e1ec7ed;
    const nextRand = (): number => {
      rngState ^= rngState << 13;
      rngState ^= rngState >>> 17;
      rngState ^= rngState << 5;
      return rngState >>> 0;
    };

    interface FuzzCellSpec {
      present: boolean;
      walkable: boolean;
      fog: FogState;
      isCorridor: boolean | undefined;
    }

    const randomCellSpec = (): FuzzCellSpec => {
      const modeRoll = nextRand() % 10;
      const present = modeRoll !== 0; // 10% absent, 90% present
      const walkable = (nextRand() & 1) === 1;
      const fogRoll = nextRand() % 3;
      const fog: FogState = fogRoll === 0 ? 'hidden' : fogRoll === 1 ? 'explored' : 'visible';
      const corrRoll = nextRand() % 10;
      // 75%+ legacy undefined to heavily stress distance-2 & diagonal pillar/bridge transitions
      const isCorridor: boolean | undefined = corrRoll < 7 ? undefined : corrRoll < 9 ? true : false;
      return { present, walkable, fog, isCorridor };
    };

    const buildFuzzView = (floor: FloorNumber, grid: readonly FuzzCellSpec[]): DungeonRenderView => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < FUZZ_H; y += 1) {
        for (let x = 0; x < FUZZ_W; x += 1) {
          const spec = grid[y * FUZZ_W + x];
          if (spec === undefined || !spec.present) continue;
          cells.push({
            x,
            y,
            walkable: spec.walkable,
            fog: spec.fog,
            marker: 'none',
            hasLantern: false,
            ...(spec.isCorridor !== undefined ? { isCorridor: spec.isCorridor } : {}),
          });
        }
      }
      return {
        floor,
        width: FUZZ_W,
        height: FUZZ_H,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
      };
    };

    const extractAllTileBlocks = (
      ops: readonly RecordedOp[],
      baseOriginX: number,
      baseOriginY: number,
    ): Map<string, RecordedOp[]> => {
      const blocks = new Map<string, RecordedOp[]>();
      const sizeStr = fuzzGeom.tileSize.toFixed(1);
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
          op3.op === 'clip' &&
          ops[i + 4]?.op !== 'clearRect' &&
          op2.x !== undefined &&
          op2.y !== undefined &&
          op2.geometry.endsWith(`,${sizeStr},${sizeStr})`)
        ) {
          const gx = Math.round((op2.x - baseOriginX) / fuzzGeom.tileSize);
          const gy = Math.round((op2.y - baseOriginY) / fuzzGeom.tileSize);
          if (gx >= 0 && gx < FUZZ_W && gy >= 0 && gy < FUZZ_H) {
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
            // Preserve the Pass 1 static tile render block: Pass 2c dynamic atmosphere overlays
            // (e.g. 2F mist drift on an isolated visible tile) can also emit a single-tile clip
            // block after Pass 1 and must not overwrite the Pass 1 static block being compared.
            const key = `${gx},${gy}`;
            if (!blocks.has(key)) {
              blocks.set(key, block);
            }
            i = j;
          }
        }
      }
      return blocks;
    };

    const parseClearRectBounds = (
      ops: readonly RecordedOp[],
    ): { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number } | null => {
      for (let i = 0; i < ops.length; i += 1) {
        const op = ops[i];
        if (op !== undefined && op.op === 'clearRect') {
          const m = op.geometry.match(/^clearRect\((-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)\)$/);
          if (m !== null) {
            const rx = Number(m[1]);
            const ry = Number(m[2]);
            const rw = Number(m[3]);
            const rh = Number(m[4]);
            return { x0: rx, y0: ry, x1: rx + rw, y1: ry + rh };
          }
        }
      }
      return null;
    };

    const fuzzFloors: readonly FloorNumber[] = [1, 2, 3, 4, 5];
    const trialsPerFloor = 100; // 5 * 100 = 500 trials total
    let totalIncrementalPatches = 0;

    for (const floor of fuzzFloors) {
      const grid: FuzzCellSpec[] = [];
      for (let idx = 0; idx < FUZZ_W * FUZZ_H; idx += 1) {
        grid.push(randomCellSpec());
      }

      disposeTileCaches();
      if (activeDom !== null) activeDom.restore();
      activeDom = installSpyDom();
      const incMain = createRecordingCtx();
      drawDungeonViewport(incMain.ctx, buildFuzzView(floor, grid), VIEWPORT.width, VIEWPORT.height, 0, {
        skipPlayerToken: true,
      });
      const incSc = activeDom.findStaticDungeonCanvas();
      expect(incSc).toBeDefined();
      if (incSc === undefined) return;
      const persistentBlocks = extractAllTileBlocks(incSc.ctxHandle.ops, fuzzDrawX, fuzzDrawY);

      for (let trial = 0; trial < trialsPerFloor; trial += 1) {
        const mutCount = 1 + (nextRand() % 2); // 1..2 mutated cells <= 4.1% of 49 cells -> always incremental!
        for (let m = 0; m < mutCount; m += 1) {
          const cellIdx = nextRand() % (FUZZ_W * FUZZ_H);
          grid[cellIdx] = randomCellSpec();
        }
        const nextView = buildFuzzView(floor, grid);

        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, nextView, VIEWPORT.width, VIEWPORT.height, (trial + 1) * 0.05, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.getSaveDepth()).toBe(0);

        const clearRectCount = incSc.ctxHandle.counts.clearRect;
        const repaintedBlocks = extractAllTileBlocks(incSc.ctxHandle.ops, fuzzDrawX, fuzzDrawY);
        if (clearRectCount === 1) {
          totalIncrementalPatches += 1;
          const clearBounds = parseClearRectBounds(incSc.ctxHandle.ops);
          for (const [key, block] of repaintedBlocks) {
            persistentBlocks.set(key, block);
          }
          // Any previously painted tile that is now hidden or absent MUST have been cleared inside clearRect
          for (let gy = 0; gy < FUZZ_H; gy += 1) {
            for (let gx = 0; gx < FUZZ_W; gx += 1) {
              const spec = grid[gy * FUZZ_W + gx];
              const isHiddenOrAbsent = spec === undefined || !spec.present || spec.fog === 'hidden';
              const key = `${gx},${gy}`;
              if (isHiddenOrAbsent && persistentBlocks.has(key)) {
                const tx = fuzzDrawX + gx * fuzzGeom.tileSize;
                const ty = fuzzDrawY + gy * fuzzGeom.tileSize;
                expect(
                  clearBounds,
                  `${floor}F trial ${trial} (${gx},${gy}): cleared tile requires non-null clearRect`,
                ).not.toBeNull();
                if (clearBounds !== null) {
                  expect(tx).toBeGreaterThanOrEqual(clearBounds.x0 - 0.1);
                  expect(tx + fuzzGeom.tileSize).toBeLessThanOrEqual(clearBounds.x1 + 0.1);
                  expect(ty).toBeGreaterThanOrEqual(clearBounds.y0 - 0.1);
                  expect(ty + fuzzGeom.tileSize).toBeLessThanOrEqual(clearBounds.y1 + 0.1);
                }
                persistentBlocks.delete(key);
              }
            }
          }
        } else if (incSc.ctxHandle.ops.length > 0) {
          // Full rebuild path (should not happen for 1-2 mutations, but handle faithfully if triggered)
          persistentBlocks.clear();
          for (const [key, block] of repaintedBlocks) {
            persistentBlocks.set(key, block);
          }
        }

        // Compare EVERY non-hidden cell's persistent cached tile block against a fresh cold render
        // (direct mode drawDungeonViewport without touching cachedStaticDungeon!)
        const savedDoc = (globalThis as unknown as { document?: unknown }).document;
        (globalThis as unknown as { document?: unknown }).document = undefined;
        const coldDirect = createRecordingCtx();
        try {
          drawDungeonViewport(coldDirect.ctx, nextView, VIEWPORT.width, VIEWPORT.height, 0, {
            skipPlayerToken: true,
          });
        } finally {
          (globalThis as unknown as { document?: unknown }).document = savedDoc;
        }
        // Single-pass extraction of all tile clip blocks from direct cold render
        const directBlocks = extractAllTileBlocks(coldDirect.ops, fuzzGeom.originX, fuzzGeom.originY);
        for (let gy = 0; gy < FUZZ_H; gy += 1) {
          for (let gx = 0; gx < FUZZ_W; gx += 1) {
            const spec = grid[gy * FUZZ_W + gx];
            const key = `${gx},${gy}`;
            if (spec === undefined || !spec.present || spec.fog === 'hidden') {
              expect(
                persistentBlocks.has(key),
                `${floor}F trial ${trial} (${gx},${gy}): hidden/absent tile must not remain painted`,
              ).toBe(false);
              continue;
            }
            const cachedBlock = persistentBlocks.get(key);
            const directBlock = directBlocks.get(key);
            expect(
              cachedBlock,
              `${floor}F trial ${trial} (${gx},${gy}): non-hidden tile must be present on static canvas`,
            ).toBeDefined();
            expect(
              directBlock,
              `${floor}F trial ${trial} (${gx},${gy}): non-hidden tile must be present in direct cold render`,
            ).toBeDefined();
            if (cachedBlock !== undefined && directBlock !== undefined) {
              if (cachedBlock.length !== directBlock.length) {
                expect(
                  cachedBlock.length,
                  `${floor}F trial ${trial} (${gx},${gy}): op count matches cold direct render`,
                ).toBe(directBlock.length);
              }
              for (let opIdx = 0; opIdx < cachedBlock.length; opIdx += 1) {
                const incOp = cachedBlock[opIdx];
                const coldOp = directBlock[opIdx];
                const xMismatch =
                  (incOp?.x === undefined) !== (coldOp?.x === undefined) ||
                  (incOp?.x !== undefined &&
                    coldOp?.x !== undefined &&
                    Math.abs(incOp.x - fuzzPad - coldOp.x) > 1e-3);
                const yMismatch =
                  (incOp?.y === undefined) !== (coldOp?.y === undefined) ||
                  (incOp?.y !== undefined &&
                    coldOp?.y !== undefined &&
                    Math.abs(incOp.y - fuzzPad - coldOp.y) > 1e-3);
                if (
                  incOp?.op !== coldOp?.op ||
                  incOp?.style !== coldOp?.style ||
                  incOp?.lineWidth !== coldOp?.lineWidth ||
                  xMismatch ||
                  yMismatch
                ) {
                  expect(
                    {
                      op: incOp?.op,
                      style: incOp?.style,
                      lineWidth: incOp?.lineWidth,
                      x: incOp?.x !== undefined ? incOp.x - fuzzPad : undefined,
                      y: incOp?.y !== undefined ? incOp.y - fuzzPad : undefined,
                    },
                    `${floor}F trial ${trial} (${gx},${gy}) op[${opIdx}] mismatch vs cold direct render`,
                  ).toEqual({
                    op: coldOp?.op,
                    style: coldOp?.style,
                    lineWidth: coldOp?.lineWidth,
                    x: coldOp?.x,
                    y: coldOp?.y,
                  });
                }
              }
            }
          }
        }
      }
    }
    expect(totalIncrementalPatches, '500-trial fuzz must exercise incremental patching heavily').toBeGreaterThanOrEqual(450);
  });

  it('[Audit 3dea46a9 P1 #3] prevents phantom corridor paving on legacy (isCorridor=undefined) 6x5 pillared-room side-peeks across ALL 4 orientations & 5 floors with zero fog leakage and 100% StaticDungeonCache incremental parity', () => {
    const ROOM_W = 8;
    const ROOM_H = 7;
    const { tileSize, originX, originY } = computeViewportGeometry(
      ROOM_W,
      ROOM_H,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pad = tileSize * 2;
    const drawOriginX = originX + pad;
    const drawOriginY = originY + pad;

    const buildSidePeekView = (
      floor: FloorNumber,
      pillarX: number,
      pillarY: number,
      opts?: {
        readonly fogOverride?: (x: number, y: number) => FogState | undefined;
        readonly walkableOverride?: (x: number, y: number, base: boolean) => boolean;
        readonly duplicateCornerCell?: boolean;
      },
    ): DungeonRenderView => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < ROOM_H; y += 1) {
        for (let x = 0; x < ROOM_W; x += 1) {
          const isOuterWall = x === 0 || y === 0 || x === ROOM_W - 1 || y === ROOM_H - 1;
          const isPillar = x === pillarX && y === pillarY;
          const baseWalkable = !isOuterWall && !isPillar;
          const walkable = opts?.walkableOverride?.(x, y, baseWalkable) ?? baseWalkable;
          const fog = opts?.fogOverride?.(x, y) ?? 'visible';
          cells.push({
            x,
            y,
            walkable,
            fog,
            marker: 'none',
            hasLantern: false,
          });
        }
      }
      if (opts?.duplicateCornerCell === true) {
        cells.push({ x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false });
      }
      return {
        floor,
        width: ROOM_W,
        height: ROOM_H,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
      };
    };

    const orientations: readonly {
      readonly label: string;
      readonly targetX: number;
      readonly targetY: number;
      readonly pillarX: number;
      readonly pillarY: number;
      readonly shadowFlankX: number;
      readonly shadowFlankY: number;
      readonly farCardX: number;
      readonly farCardY: number;
      readonly fallbackAxis: CorridorAxis;
    }[] = [
      {
        label: 'south pillar (6x5 room side-peek)',
        targetX: 5,
        targetY: 1,
        pillarX: 5,
        pillarY: 2,
        shadowFlankX: 6,
        shadowFlankY: 2,
        farCardX: 5,
        farCardY: 3,
        fallbackAxis: 'horizontal',
      },
      {
        label: 'north pillar',
        targetX: 5,
        targetY: 5,
        pillarX: 5,
        pillarY: 4,
        shadowFlankX: 6,
        shadowFlankY: 4,
        farCardX: 5,
        farCardY: 3,
        fallbackAxis: 'horizontal',
      },
      {
        label: 'east pillar',
        targetX: 1,
        targetY: 3,
        pillarX: 2,
        pillarY: 3,
        shadowFlankX: 2,
        shadowFlankY: 4,
        farCardX: 3,
        farCardY: 3,
        fallbackAxis: 'vertical',
      },
      {
        label: 'west pillar',
        targetX: 6,
        targetY: 3,
        pillarX: 5,
        pillarY: 3,
        shadowFlankX: 5,
        shadowFlankY: 4,
        farCardX: 4,
        farCardY: 3,
        fallbackAxis: 'vertical',
      },
    ];

    for (const floor of [1, 2, 3, 4, 5] as const) {
      for (const o of orientations) {
        const targetTx = drawOriginX + o.targetX * tileSize;
        const targetTy = drawOriginY + o.targetY * tileSize;
        const roomRef = renderTileRef(floor, o.targetX, o.targetY, targetTx, targetTy, tileSize, 'none');
        const corrRef = renderTileRef(
          floor,
          o.targetX,
          o.targetY,
          targetTx,
          targetTy,
          tileSize,
          o.fallbackAxis,
        );

        // 1. Cold parity + zero fog leakage across both gridCells & cellLookup fallback:
        for (const useMapFallback of [false, true] as const) {
          const mode = useMapFallback ? 'cellLookup' : 'gridCells';
          const hiddenFloorFlank = buildSidePeekView(floor, o.pillarX, o.pillarY, {
            fogOverride: (x, y) =>
              x === o.shadowFlankX && y === o.shadowFlankY ? 'hidden' : 'visible',
            duplicateCornerCell: useMapFallback,
          });
          const hiddenWallFlank = buildSidePeekView(floor, o.pillarX, o.pillarY, {
            fogOverride: (x, y) =>
              x === o.shadowFlankX && y === o.shadowFlankY ? 'hidden' : 'visible',
            walkableOverride: (x, y, base) =>
              x === o.shadowFlankX && y === o.shadowFlankY ? false : base,
            duplicateCornerCell: useMapFallback,
          });
          const visibleFloorFlank = buildSidePeekView(floor, o.pillarX, o.pillarY, {
            duplicateCornerCell: useMapFallback,
          });
          const visibleWallFlank = buildSidePeekView(floor, o.pillarX, o.pillarY, {
            walkableOverride: (x, y, base) =>
              x === o.shadowFlankX && y === o.shadowFlankY ? false : base,
            duplicateCornerCell: useMapFallback,
          });

          const opsHiddenFloor = renderColdAndExtract(hiddenFloorFlank, o.targetX, o.targetY);
          const opsHiddenWall = renderColdAndExtract(hiddenWallFlank, o.targetX, o.targetY);
          const opsVisibleFloor = renderColdAndExtract(visibleFloorFlank, o.targetX, o.targetY);
          const opsVisibleWall = renderColdAndExtract(visibleWallFlank, o.targetX, o.targetY);

          expect(
            opsHiddenFloor,
            `${floor}F [${mode}] ${o.label}: side-peek with hidden flank must render room paving ('none')`,
          ).toEqual(roomRef);
          expect(
            opsHiddenWall,
            `${floor}F [${mode}] ${o.label}: hidden floor vs hidden wall flank must be bit-identical (zero fog leakage)`,
          ).toEqual(opsHiddenFloor);
          expect(
            opsVisibleFloor,
            `${floor}F [${mode}] ${o.label}: revealing hidden flank as floor must have zero pop-in`,
          ).toEqual(roomRef);
          expect(
            opsVisibleWall,
            `${floor}F [${mode}] ${o.label}: revealing hidden flank as wall restores '${o.fallbackAxis}' paving`,
          ).toEqual(corrRef);
        }

        // 2. StaticDungeonCache incremental-vs-cold bit-exact parity for ALL diagonal & distance-2 transitions:
        const viewFlankHidden = buildSidePeekView(floor, o.pillarX, o.pillarY, {
          fogOverride: (x, y) =>
            x === o.shadowFlankX && y === o.shadowFlankY ? 'hidden' : 'visible',
        });
        const viewFlankVisibleWall = buildSidePeekView(floor, o.pillarX, o.pillarY, {
          walkableOverride: (x, y, base) =>
            x === o.shadowFlankX && y === o.shadowFlankY ? false : base,
        });
        const viewFlankVisibleFloor = buildSidePeekView(floor, o.pillarX, o.pillarY);
        const viewFlankAndFarHidden = buildSidePeekView(floor, o.pillarX, o.pillarY, {
          fogOverride: (x, y) =>
            (x === o.shadowFlankX && y === o.shadowFlankY) ||
            (x === o.farCardX && y === o.farCardY)
              ? 'hidden'
              : 'visible',
        });

        const coldFlankAndFarHidden = renderColdAndExtract(viewFlankAndFarHidden, o.targetX, o.targetY);
        expect(
          coldFlankAndFarHidden,
          `${floor}F ${o.label}: hiding BOTH flank and far cardinal falls back to '${o.fallbackAxis}' (zero fog leakage)`,
        ).toEqual(corrRef);

        disposeTileCaches();
        if (activeDom !== null) activeDom.restore();
        activeDom = installSpyDom();
        const incMain = createRecordingCtx();
        drawDungeonViewport(incMain.ctx, viewFlankHidden, VIEWPORT.width, VIEWPORT.height, 0.1, {
          skipPlayerToken: true,
        });
        const incSc = activeDom.findStaticDungeonCanvas();
        expect(incSc).toBeDefined();
        if (incSc === undefined) return;
        expect(extractTileClipBlock(incSc.ctxHandle.ops, targetTx, targetTy, tileSize)).toEqual(roomRef);

        // Step 1: shadowed flank hidden -> visible wall (dist2NonWallChanged ONLY on diagonal behind known wall)
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewFlankVisibleWall, VIEWPORT.width, VIEWPORT.height, 0.2, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.getSaveDepth()).toBe(0);
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, targetTx, targetTy, tileSize),
          `${floor}F ${o.label}: incremental flank hidden->visible wall repaints to '${o.fallbackAxis}'`,
        ).toEqual(corrRef);

        // Step 2: shadowed flank visible wall -> hidden (dist2NonWallChanged ONLY on diagonal behind known wall)
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewFlankHidden, VIEWPORT.width, VIEWPORT.height, 0.3, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.getSaveDepth()).toBe(0);
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, targetTx, targetTy, tileSize),
          `${floor}F ${o.label}: incremental flank visible wall->hidden repaints to 'none'`,
        ).toEqual(roomRef);

        // Step 3: shadowed flank hidden -> visible floor -> hidden
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewFlankVisibleFloor, VIEWPORT.width, VIEWPORT.height, 0.4, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.getSaveDepth()).toBe(0);
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, targetTx, targetTy, tileSize),
          `${floor}F ${o.label}: incremental flank hidden->visible floor matches 'none'`,
        ).toEqual(roomRef);

        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewFlankHidden, VIEWPORT.width, VIEWPORT.height, 0.5, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.getSaveDepth()).toBe(0);
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, targetTx, targetTy, tileSize),
          `${floor}F ${o.label}: incremental flank visible floor->hidden matches 'none'`,
        ).toEqual(roomRef);

        // Step 4: far cardinal visible floor -> hidden while flank stays hidden (diagWalkChanged ONLY on distance-2 behind known wall!)
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewFlankAndFarHidden, VIEWPORT.width, VIEWPORT.height, 0.6, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.getSaveDepth()).toBe(0);
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, targetTx, targetTy, tileSize),
          `${floor}F ${o.label}: incremental far cardinal visible->hidden repaints to '${o.fallbackAxis}'`,
        ).toEqual(corrRef);

        // Step 5: far cardinal hidden -> visible floor while flank stays hidden (diagWalkChanged ONLY on distance-2 behind known wall!)
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewFlankHidden, VIEWPORT.width, VIEWPORT.height, 0.7, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.getSaveDepth()).toBe(0);
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, targetTx, targetTy, tileSize),
          `${floor}F ${o.label}: incremental far cardinal hidden->visible repaints to 'none'`,
        ).toEqual(roomRef);
      }
    }
  });

  it('[Audit 6abb5136 P1 #3 Failure A] preserves legacy (isCorridor=undefined) corridor paving on real padding=1 doorways when real computeVisible leaves opposite wall flank hidden across ALL 8 dihedral symmetries & 5 floors with zero fog leakage and 100% StaticDungeonCache parity', () => {
    // Base orientation (East doorway):
    // - Upper room x=7..10, y=1..3 (previously explored)
    // - 1-tile dividing north wall at y=4 (x=7..10)
    // - Horizontal corridor at x=8..10, y=5 opening east into room x=11..14, y=4..7
    // - Player at origin=(12,4), visionRadius=6 -> computeVisible leaves nw=(9,4) hidden!
    const BASE_W = 16;
    const BASE_H = 16;
    const { tileSize, originX, originY } = computeViewportGeometry(
      BASE_W,
      BASE_H,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pad = tileSize * 2;
    const drawOriginX = originX + pad;
    const drawOriginY = originY + pad;

    const transformPt = (
      x: number,
      y: number,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
    ): { readonly x: number; readonly y: number } => {
      const mx = mirror ? BASE_W - 1 - x : x;
      switch (rot) {
        case 0:
          return { x: mx, y };
        case 1: // 90 deg CW: (mx, y) -> (BASE_H - 1 - y, mx)
          return { x: BASE_H - 1 - y, y: mx };
        case 2: // 180 deg: (mx, y) -> (BASE_W - 1 - mx, BASE_H - 1 - y)
          return { x: BASE_W - 1 - mx, y: BASE_H - 1 - y };
        case 3: // 270 deg CW: (mx, y) -> (y, BASE_W - 1 - mx)
          return { x: y, y: BASE_W - 1 - mx };
      }
    };

    const orientations: readonly {
      readonly label: string;
      readonly rot: 0 | 1 | 2 | 3;
      readonly mirror: boolean;
      readonly expectedAxis: CorridorAxis;
    }[] = [
      { label: 'east doorway (north explored room)', rot: 0, mirror: false, expectedAxis: 'horizontal' },
      { label: 'south doorway (east explored room)', rot: 1, mirror: false, expectedAxis: 'vertical' },
      { label: 'west doorway (south explored room)', rot: 2, mirror: false, expectedAxis: 'horizontal' },
      { label: 'north doorway (west explored room)', rot: 3, mirror: false, expectedAxis: 'vertical' },
      { label: 'west doorway mirrored (north explored room)', rot: 0, mirror: true, expectedAxis: 'horizontal' },
      { label: 'north doorway mirrored (east explored room)', rot: 1, mirror: true, expectedAxis: 'vertical' },
      { label: 'east doorway mirrored (south explored room)', rot: 2, mirror: true, expectedAxis: 'horizontal' },
      { label: 'south doorway mirrored (west explored room)', rot: 3, mirror: true, expectedAxis: 'vertical' },
    ];

    const buildFailureA = (
      floor: FloorNumber,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
      opts?: {
        readonly hideSwWall?: boolean;
        readonly removeSwWall?: boolean;
        readonly flipHiddenNwWalkable?: boolean;
        readonly duplicateCornerCell?: boolean;
      },
    ): {
      readonly view: DungeonRenderView;
      readonly target: { readonly x: number; readonly y: number };
      readonly nwPt: { readonly x: number; readonly y: number };
      readonly swPt: { readonly x: number; readonly y: number };
      readonly visibleMask: readonly boolean[];
    } => {
      const tiles: TileKind[] = new Array<TileKind>(BASE_W * BASE_H).fill('wall');
      const exploredUpper = new Uint8Array(BASE_W * BASE_H);
      const setBase = (bx: number, by: number, kind: TileKind, explored = false): void => {
        const pt = transformPt(bx, by, rot, mirror);
        tiles[pt.y * BASE_W + pt.x] = kind;
        if (explored) exploredUpper[pt.y * BASE_W + pt.x] = 1;
      };
      // Upper previously explored room x=7..10, y=1..3
      for (let by = 1; by <= 3; by += 1) {
        for (let bx = 7; bx <= 10; bx += 1) {
          setBase(bx, by, 'floor', true);
        }
      }
      // Horizontal corridor x=8..10, y=5
      for (let bx = 8; bx <= 10; bx += 1) {
        setBase(bx, 5, 'corridor');
      }
      // East room x=11..14, y=4..7
      for (let by = 4; by <= 7; by += 1) {
        for (let bx = 11; bx <= 14; bx += 1) {
          setBase(bx, by, 'floor');
        }
      }

      const playerPt = transformPt(12, 4, rot, mirror);
      const target = transformPt(10, 5, rot, mirror);
      const nwPt = transformPt(9, 4, rot, mirror);
      const swPt = transformPt(9, 6, rot, mirror);
      const visibleMask = computeVisible(BASE_W, BASE_H, tiles, playerPt, 6);

      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < BASE_H; y += 1) {
        for (let x = 0; x < BASE_W; x += 1) {
          if (opts?.removeSwWall === true && x === swPt.x && y === swPt.y) {
            continue;
          }
          const idx = y * BASE_W + x;
          let fog: FogState =
            visibleMask[idx] === true
              ? 'visible'
              : exploredUpper[idx] === 1
                ? 'explored'
                : 'hidden';
          if (opts?.hideSwWall === true && x === swPt.x && y === swPt.y) {
            fog = 'hidden';
          }
          let walkable = tiles[idx] !== 'wall';
          if (opts?.flipHiddenNwWalkable === true && x === nwPt.x && y === nwPt.y) {
            walkable = !walkable;
          }
          cells.push({
            x,
            y,
            walkable,
            fog,
            marker: 'none',
            hasLantern: false,
          });
        }
      }
      if (opts?.duplicateCornerCell === true) {
        cells.push({ x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false });
      }
      return {
        view: {
          floor,
          width: BASE_W,
          height: BASE_H,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells,
        },
        target,
        nwPt,
        swPt,
        visibleMask,
      };
    };

    for (const o of orientations) {
      // Verify real computeVisible reproduces the exact shadow geometry:
      const probe = buildFailureA(1, o.rot, o.mirror);
      const northPt = transformPt(10, 4, o.rot, o.mirror);
      const southPt = transformPt(10, 6, o.rot, o.mirror);
      const nePt = transformPt(11, 4, o.rot, o.mirror);
      const sePt = transformPt(11, 6, o.rot, o.mirror);
      const westPt = transformPt(9, 5, o.rot, o.mirror);
      expect(probe.visibleMask[probe.nwPt.y * BASE_W + probe.nwPt.x], `${o.label}: nw solid wall hidden by FOV`).toBe(false);
      expect(probe.visibleMask[northPt.y * BASE_W + northPt.x], `${o.label}: north wall visible`).toBe(true);
      expect(probe.visibleMask[southPt.y * BASE_W + southPt.x], `${o.label}: south wall visible`).toBe(true);
      expect(probe.visibleMask[nePt.y * BASE_W + nePt.x], `${o.label}: ne room floor visible`).toBe(true);
      expect(probe.visibleMask[sePt.y * BASE_W + sePt.x], `${o.label}: se room floor visible`).toBe(true);
      expect(probe.visibleMask[probe.target.y * BASE_W + probe.target.x], `${o.label}: doorway C visible`).toBe(true);
      expect(probe.visibleMask[westPt.y * BASE_W + westPt.x], `${o.label}: west corridor visible`).toBe(true);
      expect(probe.visibleMask[probe.swPt.y * BASE_W + probe.swPt.x], `${o.label}: sw corridor wall visible`).toBe(true);

      for (const floor of [1, 2, 3, 4, 5] as const) {
        const tx = drawOriginX + probe.target.x * tileSize;
        const ty = drawOriginY + probe.target.y * tileSize;
        const corrRef = renderTileRef(floor, probe.target.x, probe.target.y, tx, ty, tileSize, o.expectedAxis);
        const roomRef = renderTileRef(floor, probe.target.x, probe.target.y, tx, ty, tileSize, 'none');

        for (const useMapFallback of [false, true] as const) {
          const mode = useMapFallback ? 'cellLookup' : 'gridCells';
          const realWallNw = buildFailureA(floor, o.rot, o.mirror, { duplicateCornerCell: useMapFallback });
          const flippedFloorNw = buildFailureA(floor, o.rot, o.mirror, {
            flipHiddenNwWalkable: true,
            duplicateCornerCell: useMapFallback,
          });
          const opsReal = renderColdAndExtract(realWallNw.view, probe.target.x, probe.target.y);
          const opsFlipped = renderColdAndExtract(flippedFloorNw.view, probe.target.x, probe.target.y);

          expect(
            opsReal,
            `${floor}F [${mode}] ${o.label}: real doorway C must retain '${o.expectedAxis}' corridor paving`,
          ).toEqual(corrRef);
          expect(
            opsFlipped,
            `${floor}F [${mode}] ${o.label}: hidden nw wall vs hidden nw floor must be bit-identical (zero fog leakage)`,
          ).toEqual(opsReal);
        }

        // Incremental StaticDungeonCache parity: sw wall transitions (visible <-> hidden & visible <-> absent):
        const viewSwVis = buildFailureA(floor, o.rot, o.mirror).view;
        const viewSwHidden = buildFailureA(floor, o.rot, o.mirror, { hideSwWall: true }).view;
        const viewSwAbsent = buildFailureA(floor, o.rot, o.mirror, { removeSwWall: true }).view;

        disposeTileCaches();
        if (activeDom !== null) activeDom.restore();
        activeDom = installSpyDom();
        const incMain = createRecordingCtx();
        drawDungeonViewport(incMain.ctx, viewSwVis, VIEWPORT.width, VIEWPORT.height, 0.1, {
          skipPlayerToken: true,
        });
        const incSc = activeDom.findStaticDungeonCanvas();
        expect(incSc).toBeDefined();
        if (incSc === undefined) return;
        expect(extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize)).toEqual(corrRef);

        // sw visible wall -> absent (diagWallChanged ONLY, dist2NonWallChanged is false!)
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewSwAbsent, VIEWPORT.width, VIEWPORT.height, 0.2, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.getSaveDepth()).toBe(0);
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize),
          `${floor}F ${o.label}: incremental sw visible wall -> absent repaints C`,
        ).toEqual(roomRef);

        // sw absent -> visible wall (diagWallChanged ONLY!)
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewSwVis, VIEWPORT.width, VIEWPORT.height, 0.3, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.getSaveDepth()).toBe(0);
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize),
          `${floor}F ${o.label}: incremental sw absent -> visible wall restores '${o.expectedAxis}'`,
        ).toEqual(corrRef);

        // sw visible wall -> hidden -> visible wall
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewSwHidden, VIEWPORT.width, VIEWPORT.height, 0.4, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize)).toEqual(roomRef);

        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewSwVis, VIEWPORT.width, VIEWPORT.height, 0.5, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize)).toEqual(corrRef);
      }
    }
  });

  it('[Audit 6abb5136 P1 #3 Failure B] keeps legacy (isCorridor=undefined) ruined-pillar room floor as room paving when viewed from flush entry corridor via real computeVisible across ALL 8 dihedral symmetries & 5 floors, preserving entry doorway & real T-junction/corner corridors with full Knight-move & (±2,±2) StaticDungeonCache parity', () => {
    // Base orientation (South flush entry into 6x6 ruined-pillar room):
    // - Room x=5..10, y=5..10 with west outer wall x=4
    // - Ruined pillar at (6,9)
    // - Vertical entry corridor at (5,11)-(5,12)
    // - Player at origin=(5,12), visionRadius=6 via real computeVisible
    // - C=(5,9) is open room floor (must render 'none'), M=(5,11) is real entry doorway (must render 'vertical')
    const BASE_W = 16;
    const BASE_H = 16;
    const { tileSize, originX, originY } = computeViewportGeometry(
      BASE_W,
      BASE_H,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pad = tileSize * 2;
    const drawOriginX = originX + pad;
    const drawOriginY = originY + pad;

    const transformPt = (
      x: number,
      y: number,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
    ): { readonly x: number; readonly y: number } => {
      const mx = mirror ? BASE_W - 1 - x : x;
      switch (rot) {
        case 0:
          return { x: mx, y };
        case 1:
          return { x: BASE_H - 1 - y, y: mx };
        case 2:
          return { x: BASE_W - 1 - mx, y: BASE_H - 1 - y };
        case 3:
          return { x: y, y: BASE_W - 1 - mx };
      }
    };

    const orientations: readonly {
      readonly label: string;
      readonly rot: 0 | 1 | 2 | 3;
      readonly mirror: boolean;
      readonly corridorAxis: CorridorAxis;
    }[] = [
      { label: 'south flush entry (east ruined pillar)', rot: 0, mirror: false, corridorAxis: 'vertical' },
      { label: 'west flush entry (south ruined pillar)', rot: 1, mirror: false, corridorAxis: 'horizontal' },
      { label: 'north flush entry (west ruined pillar)', rot: 2, mirror: false, corridorAxis: 'vertical' },
      { label: 'east flush entry (north ruined pillar)', rot: 3, mirror: false, corridorAxis: 'horizontal' },
      { label: 'south flush entry mirrored (west ruined pillar)', rot: 0, mirror: true, corridorAxis: 'vertical' },
      { label: 'east flush entry mirrored (south ruined pillar)', rot: 1, mirror: true, corridorAxis: 'horizontal' },
      { label: 'north flush entry mirrored (east ruined pillar)', rot: 2, mirror: true, corridorAxis: 'vertical' },
      { label: 'west flush entry mirrored (north ruined pillar)', rot: 3, mirror: true, corridorAxis: 'horizontal' },
    ];

    const buildFailureB = (
      floor: FloorNumber,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
      opts?: {
        readonly flipHiddenShadowWalkable?: boolean;
        readonly hideSeSouthWall?: boolean;
        readonly removeSeSouthWall?: boolean;
        readonly seSouthAsVisibleFloor?: boolean;
        readonly hideSouth2Floor?: boolean;
        readonly outerEntryState?: 'hidden-floor' | 'visible-floor' | 'visible-wall';
        readonly makeTJunction?: boolean;
        readonly duplicateCornerCell?: boolean;
      },
    ): {
      readonly view: DungeonRenderView;
      readonly target: { readonly x: number; readonly y: number };
      readonly doorway: { readonly x: number; readonly y: number };
      readonly nePt: { readonly x: number; readonly y: number };
      readonly east2Pt: { readonly x: number; readonly y: number };
      readonly seSouthPt: { readonly x: number; readonly y: number };
      readonly outerEntryPt: { readonly x: number; readonly y: number };
      readonly visibleMask: readonly boolean[];
    } => {
      const tiles: TileKind[] = new Array<TileKind>(BASE_W * BASE_H).fill('wall');
      const setBase = (bx: number, by: number, kind: TileKind): void => {
        const pt = transformPt(bx, by, rot, mirror);
        tiles[pt.y * BASE_W + pt.x] = kind;
      };
      if (opts?.makeTJunction === true) {
        // Real vertical corridor x=5, y=6..12 with east branch y=10, x=6..9 (NO pillar — (6,8) and (7,9) are solid walls!)
        for (let by = 6; by <= 12; by += 1) {
          setBase(5, by, 'corridor');
        }
        for (let bx = 6; bx <= 9; bx += 1) {
          setBase(bx, 10, 'corridor');
        }
      } else {
        // 6x6 room x=5..10, y=5..10 with ruined pillar at (6,9) + flush entry corridor (5,11)-(5,12)
        for (let by = 5; by <= 10; by += 1) {
          for (let bx = 5; bx <= 10; bx += 1) {
            setBase(bx, by, 'floor');
          }
        }
        setBase(6, 9, 'wall');
        setBase(5, 11, 'corridor');
        setBase(5, 12, 'corridor');
      }

      const playerPt = transformPt(5, 12, rot, mirror);
      const target = transformPt(5, 9, rot, mirror);
      const doorway = transformPt(5, 11, rot, mirror);
      const nePt = transformPt(6, 8, rot, mirror);
      const east2Pt = transformPt(7, 9, rot, mirror);
      const seSouthPt = transformPt(6, 11, rot, mirror);
      const outerEntryPt = transformPt(7, 11, rot, mirror);
      const visibleMask = computeVisible(BASE_W, BASE_H, tiles, playerPt, 6);

      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < BASE_H; y += 1) {
        for (let x = 0; x < BASE_W; x += 1) {
          if (opts?.removeSeSouthWall === true && x === seSouthPt.x && y === seSouthPt.y) {
            continue;
          }
          const idx = y * BASE_W + x;
          let fog: FogState = visibleMask[idx] === true ? 'visible' : 'hidden';
          let walkable = tiles[idx] !== 'wall';
          if (opts?.hideSeSouthWall === true && x === seSouthPt.x && y === seSouthPt.y) {
            fog = 'hidden';
          }
          if (opts?.seSouthAsVisibleFloor === true && x === seSouthPt.x && y === seSouthPt.y) {
            fog = 'visible';
            walkable = true;
          }
          if (opts?.hideSouth2Floor === true && x === doorway.x && y === doorway.y) {
            fog = 'hidden';
          }
          if (opts?.outerEntryState !== undefined && x === outerEntryPt.x && y === outerEntryPt.y) {
            if (opts.outerEntryState === 'hidden-floor') {
              fog = 'hidden';
              walkable = true;
            } else if (opts.outerEntryState === 'visible-floor') {
              fog = 'visible';
              walkable = true;
            } else {
              fog = 'visible';
              walkable = false;
            }
          }
          if (
            opts?.flipHiddenShadowWalkable === true &&
            ((x === nePt.x && y === nePt.y) || (x === east2Pt.x && y === east2Pt.y))
          ) {
            walkable = !walkable;
          }
          cells.push({
            x,
            y,
            walkable,
            fog,
            marker: 'none',
            hasLantern: false,
          });
        }
      }
      if (opts?.duplicateCornerCell === true) {
        cells.push({ x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false });
      }
      return {
        view: {
          floor,
          width: BASE_W,
          height: BASE_H,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells,
        },
        target,
        doorway,
        nePt,
        east2Pt,
        seSouthPt,
        outerEntryPt,
        visibleMask,
      };
    };

    for (const o of orientations) {
      // Verify real computeVisible produces exact pillar-shadow geometry:
      const probe = buildFailureB(1, o.rot, o.mirror);
      const sePt = transformPt(6, 10, o.rot, o.mirror);
      const northPt = transformPt(5, 8, o.rot, o.mirror);
      const nwPt = transformPt(4, 8, o.rot, o.mirror);
      const swPt = transformPt(4, 10, o.rot, o.mirror);
      expect(probe.visibleMask[probe.target.y * BASE_W + probe.target.x], `${o.label}: C visible`).toBe(true);
      expect(probe.visibleMask[sePt.y * BASE_W + sePt.x], `${o.label}: se room floor visible`).toBe(true);
      expect(probe.visibleMask[northPt.y * BASE_W + northPt.x], `${o.label}: north floor visible`).toBe(true);
      expect(probe.visibleMask[nwPt.y * BASE_W + nwPt.x], `${o.label}: nw outer wall visible`).toBe(true);
      expect(probe.visibleMask[swPt.y * BASE_W + swPt.x], `${o.label}: sw outer wall visible`).toBe(true);
      expect(probe.visibleMask[probe.nePt.y * BASE_W + probe.nePt.x], `${o.label}: ne pillar shadow hidden`).toBe(false);
      expect(probe.visibleMask[probe.east2Pt.y * BASE_W + probe.east2Pt.x], `${o.label}: east2 pillar shadow hidden`).toBe(false);

      for (const floor of [1, 2, 3, 4, 5] as const) {
        const tx = drawOriginX + probe.target.x * tileSize;
        const ty = drawOriginY + probe.target.y * tileSize;
        const doorTx = drawOriginX + probe.doorway.x * tileSize;
        const doorTy = drawOriginY + probe.doorway.y * tileSize;
        const roomRef = renderTileRef(floor, probe.target.x, probe.target.y, tx, ty, tileSize, 'none');
        const corrRef = renderTileRef(floor, probe.target.x, probe.target.y, tx, ty, tileSize, o.corridorAxis);
        const doorCorrRef = renderTileRef(
          floor,
          probe.doorway.x,
          probe.doorway.y,
          doorTx,
          doorTy,
          tileSize,
          o.corridorAxis,
        );

        for (const useMapFallback of [false, true] as const) {
          const mode = useMapFallback ? 'cellLookup' : 'gridCells';
          const pillarView = buildFailureB(floor, o.rot, o.mirror, { duplicateCornerCell: useMapFallback });
          const flippedShadowView = buildFailureB(floor, o.rot, o.mirror, {
            flipHiddenShadowWalkable: true,
            duplicateCornerCell: useMapFallback,
          });
          const tJunctionView = buildFailureB(floor, o.rot, o.mirror, {
            makeTJunction: true,
            duplicateCornerCell: useMapFallback,
          });

          const opsRoom = renderColdAndExtract(pillarView.view, probe.target.x, probe.target.y);
          const opsFlipped = renderColdAndExtract(flippedShadowView.view, probe.target.x, probe.target.y);
          const opsDoor = renderColdAndExtract(pillarView.view, probe.doorway.x, probe.doorway.y);
          const opsTJunc = renderColdAndExtract(tJunctionView.view, probe.target.x, probe.target.y);

          expect(
            opsRoom,
            `${floor}F [${mode}] ${o.label}: ruined-pillar room floor C must render room paving ('none')`,
          ).toEqual(roomRef);
          expect(
            opsFlipped,
            `${floor}F [${mode}] ${o.label}: hidden pillar shadow wall vs floor must be bit-identical (zero fog leakage)`,
          ).toEqual(opsRoom);
          expect(
            opsDoor,
            `${floor}F [${mode}] ${o.label}: real flush entry doorway M must keep '${o.corridorAxis}' paving`,
          ).toEqual(doorCorrRef);
          expect(
            opsTJunc,
            `${floor}F [${mode}] ${o.label}: real T-junction corridor viewed from same origin must keep '${o.corridorAxis}' paving`,
          ).toEqual(corrRef);
        }

        // Incremental StaticDungeonCache parity covering ALL 8 Knight's-move diagWallChanged branches,
        // dist-2 south2 floor transitions, ALL 4 (±2,±2) diagWalkChanged branches (both hidden<->visible floor
        // and visible wall<->visible floor, on both nWall/sWall and wWall/eWall sides), AND simultaneous
        // entry-wall + (±2,±2) outer-cell transitions:
        const viewBase = buildFailureB(floor, o.rot, o.mirror).view;
        const viewSeSouthHidden = buildFailureB(floor, o.rot, o.mirror, { hideSeSouthWall: true }).view;
        const viewSeSouthAbsent = buildFailureB(floor, o.rot, o.mirror, { removeSeSouthWall: true }).view;
        const viewSouth2Hidden = buildFailureB(floor, o.rot, o.mirror, { hideSouth2Floor: true }).view;
        const viewOuterHiddenFloor = buildFailureB(floor, o.rot, o.mirror, {
          outerEntryState: 'hidden-floor',
        }).view;
        const viewOuterVisibleFloor = buildFailureB(floor, o.rot, o.mirror, {
          outerEntryState: 'visible-floor',
        }).view;
        const viewOuterVisibleWall = buildFailureB(floor, o.rot, o.mirror, {
          outerEntryState: 'visible-wall',
        }).view;
        const viewBothWalkable = buildFailureB(floor, o.rot, o.mirror, {
          seSouthAsVisibleFloor: true,
          outerEntryState: 'visible-floor',
        }).view;

        disposeTileCaches();
        if (activeDom !== null) activeDom.restore();
        activeDom = installSpyDom();
        const incMain = createRecordingCtx();
        drawDungeonViewport(incMain.ctx, viewBase, VIEWPORT.width, VIEWPORT.height, 0.1, {
          skipPlayerToken: true,
        });
        const incSc = activeDom.findStaticDungeonCanvas();
        expect(incSc).toBeDefined();
        if (incSc === undefined) return;
        expect(extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize)).toEqual(roomRef);

        // Knight's-move seSouth visible wall -> hidden -> visible wall (all 8 dihedral branches!)
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewSeSouthHidden, VIEWPORT.width, VIEWPORT.height, 0.2, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.getSaveDepth()).toBe(0);
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize),
          `${floor}F ${o.label}: incremental Knight's-move seSouth wall->hidden repaints C to '${o.corridorAxis}'`,
        ).toEqual(corrRef);

        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewBase, VIEWPORT.width, VIEWPORT.height, 0.3, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize),
          `${floor}F ${o.label}: incremental Knight's-move seSouth hidden->wall repaints C to 'none'`,
        ).toEqual(roomRef);

        // Knight's-move seSouth visible wall -> absent -> visible wall (diagWallChanged ONLY!)
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewSeSouthAbsent, VIEWPORT.width, VIEWPORT.height, 0.4, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize)).toEqual(corrRef);

        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewBase, VIEWPORT.width, VIEWPORT.height, 0.5, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize)).toEqual(roomRef);

        // Distance-2 south2 visible floor -> hidden -> visible floor
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewSouth2Hidden, VIEWPORT.width, VIEWPORT.height, 0.6, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize)).toEqual(corrRef);

        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewBase, VIEWPORT.width, VIEWPORT.height, 0.7, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize)).toEqual(roomRef);

        // (±2,±2) outerEntryPt: hidden floor -> visible floor -> hidden floor (pure diagWalkChanged!)
        // First transition outerEntryPt hidden wall -> hidden floor (bothPresentHidden: 0 static redraws)
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewOuterHiddenFloor, VIEWPORT.width, VIEWPORT.height, 0.8, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.counts.clearRect).toBe(0);

        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewOuterVisibleFloor, VIEWPORT.width, VIEWPORT.height, 0.9, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.getSaveDepth()).toBe(0);
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize),
          `${floor}F ${o.label}: incremental (±2,±2) hidden floor -> visible floor repaints C to '${o.corridorAxis}'`,
        ).toEqual(corrRef);

        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewOuterHiddenFloor, VIEWPORT.width, VIEWPORT.height, 1.0, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize),
          `${floor}F ${o.label}: incremental (±2,±2) visible floor -> hidden floor repaints C to 'none'`,
        ).toEqual(roomRef);

        // (±2,±2) outerEntryPt: visible wall <-> visible floor
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewOuterVisibleWall, VIEWPORT.width, VIEWPORT.height, 1.1, {
          skipPlayerToken: true,
        });
        // Transitioning hidden floor -> visible wall on (±2,±2) does not change Clause 3 (still 'none')
        expect(incSc.ctxHandle.getSaveDepth()).toBe(0);

        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewOuterVisibleFloor, VIEWPORT.width, VIEWPORT.height, 1.2, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize),
          `${floor}F ${o.label}: incremental (±2,±2) visible wall -> visible floor repaints C to '${o.corridorAxis}'`,
        ).toEqual(corrRef);

        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewOuterVisibleWall, VIEWPORT.width, VIEWPORT.height, 1.3, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize),
          `${floor}F ${o.label}: incremental (±2,±2) visible floor -> visible wall repaints C to 'none'`,
        ).toEqual(roomRef);

        // Simultaneous same-frame transition: BOTH entry wall seSouthPt AND (±2,±2) outerEntryPt flip together!
        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewBothWalkable, VIEWPORT.width, VIEWPORT.height, 1.4, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize),
          `${floor}F ${o.label}: simultaneous seSouthPt + (±2,±2) wall->floor repaints C to '${o.corridorAxis}'`,
        ).toEqual(corrRef);

        incSc.ctxHandle.reset();
        drawDungeonViewport(incMain.ctx, viewOuterVisibleWall, VIEWPORT.width, VIEWPORT.height, 1.5, {
          skipPlayerToken: true,
        });
        expect(incSc.ctxHandle.counts.clearRect).toBe(1);
        expect(
          extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize),
          `${floor}F ${o.label}: simultaneous seSouthPt + (±2,±2) floor->wall repaints C to 'none'`,
        ).toEqual(roomRef);
      }
    }
  });

  it.each([
    {
      kind: 'ce1' as const,
      title: 'Counterexample 1 (flush L-bend entry doorway viewed from inside pillared room)',
    },
    {
      kind: 'ce2' as const,
      title: 'Counterexample 2 (1-tile padding=1 bridge doorway viewed from south pillared room)',
    },
  ])(
    '[Audit 9f796da8 P1 #1] preserves real corridor doorway under Clause 3 when a 1x1 interior room pillar sits at the Knight-move offset: $title across ALL 8 dihedral symmetries & both lookup modes with zero fog leakage',
    ({ kind }) => {
    const BASE_W = 16;
    const BASE_H = 16;
    const { tileSize, originX, originY } = computeViewportGeometry(
      BASE_W,
      BASE_H,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pad = tileSize * 2;
    const drawOriginX = originX + pad;
    const drawOriginY = originY + pad;

    const transformPt = (
      x: number,
      y: number,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
    ): { readonly x: number; readonly y: number } => {
      const mx = mirror ? BASE_W - 1 - x : x;
      switch (rot) {
        case 0:
          return { x: mx, y };
        case 1:
          return { x: BASE_H - 1 - y, y: mx };
        case 2:
          return { x: BASE_W - 1 - mx, y: BASE_H - 1 - y };
        case 3:
          return { x: y, y: BASE_W - 1 - mx };
      }
    };

    const symmetries: readonly {
      readonly label: string;
      readonly rot: 0 | 1 | 2 | 3;
      readonly mirror: boolean;
      readonly expectedAxis: CorridorAxis;
    }[] = [
      { label: 'rot=0 mirror=false', rot: 0, mirror: false, expectedAxis: 'vertical' },
      { label: 'rot=1 mirror=false', rot: 1, mirror: false, expectedAxis: 'horizontal' },
      { label: 'rot=2 mirror=false', rot: 2, mirror: false, expectedAxis: 'vertical' },
      { label: 'rot=3 mirror=false', rot: 3, mirror: false, expectedAxis: 'horizontal' },
      { label: 'rot=0 mirror=true', rot: 0, mirror: true, expectedAxis: 'vertical' },
      { label: 'rot=1 mirror=true', rot: 1, mirror: true, expectedAxis: 'horizontal' },
      { label: 'rot=2 mirror=true', rot: 2, mirror: true, expectedAxis: 'vertical' },
      { label: 'rot=3 mirror=true', rot: 3, mirror: true, expectedAxis: 'horizontal' },
    ];

    const buildCounterexampleView = (
      floor: FloorNumber,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
      ceKind: 'ce1' | 'ce2',
      opts?: {
        readonly flipHiddenWalkable?: boolean;
        readonly duplicateCornerCell?: boolean;
      },
    ): {
      readonly view: DungeonRenderView;
      readonly doorway: { readonly x: number; readonly y: number };
      readonly pillarPt: { readonly x: number; readonly y: number };
      readonly outerFloorPt: { readonly x: number; readonly y: number };
      readonly hiddenPts: readonly { readonly x: number; readonly y: number }[];
      readonly visibleMask: readonly boolean[];
    } => {
      const tiles: TileKind[] = new Array<TileKind>(BASE_W * BASE_H).fill('wall');
      const setBase = (bx: number, by: number, tileKind: TileKind): void => {
        const pt = transformPt(bx, by, rot, mirror);
        tiles[pt.y * BASE_W + pt.x] = tileKind;
      };

      let playerPt: { readonly x: number; readonly y: number };
      let doorway: { readonly x: number; readonly y: number };
      let pillarPt: { readonly x: number; readonly y: number };
      let outerFloorPt: { readonly x: number; readonly y: number };
      let hiddenPts: readonly { readonly x: number; readonly y: number }[];

      if (ceKind === 'ce1') {
        // Counterexample 1: 6x6 ruined-pillar room (x=5..10, y=5..10, pillar at (6,9))
        // with flush L-bend entry corridor (5,11)-(5,12)-(6,12)-(7,12), player at (5,8)
        for (let by = 5; by <= 10; by += 1) {
          for (let bx = 5; bx <= 10; bx += 1) {
            setBase(bx, by, 'floor');
          }
        }
        setBase(6, 9, 'wall');
        setBase(5, 11, 'corridor');
        setBase(5, 12, 'corridor');
        setBase(6, 12, 'corridor');
        setBase(7, 12, 'corridor');
        playerPt = transformPt(5, 8, rot, mirror);
        doorway = transformPt(5, 11, rot, mirror);
        pillarPt = transformPt(6, 9, rot, mirror);
        outerFloorPt = transformPt(7, 9, rot, mirror);
        hiddenPts = [transformPt(6, 12, rot, mirror), transformPt(7, 11, rot, mirror)];
      } else {
        // Counterexample 2: North Room x=5..9, y=7..8, real 1-tile padding=1 bridge T=(5,9),
        // South Pillared Room x=5..9, y=10..14 with 1-inset pillar at (6,11), player at (5,12)
        for (let by = 7; by <= 8; by += 1) {
          for (let bx = 5; bx <= 9; bx += 1) {
            setBase(bx, by, 'floor');
          }
        }
        setBase(5, 9, 'corridor');
        for (let by = 10; by <= 14; by += 1) {
          for (let bx = 5; bx <= 9; bx += 1) {
            setBase(bx, by, 'floor');
          }
        }
        setBase(6, 11, 'wall');
        playerPt = transformPt(5, 12, rot, mirror);
        doorway = transformPt(5, 9, rot, mirror);
        pillarPt = transformPt(6, 11, rot, mirror);
        outerFloorPt = transformPt(7, 11, rot, mirror);
        hiddenPts = [transformPt(6, 8, rot, mirror), transformPt(7, 9, rot, mirror)];
      }

      const visibleMask = computeVisible(BASE_W, BASE_H, tiles, playerPt, 6);
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < BASE_H; y += 1) {
        for (let x = 0; x < BASE_W; x += 1) {
          const idx = y * BASE_W + x;
          const fog: FogState = visibleMask[idx] === true ? 'visible' : 'hidden';
          let walkable = tiles[idx] !== 'wall';
          if (
            opts?.flipHiddenWalkable === true &&
            fog === 'hidden' &&
            hiddenPts.some((pt) => pt.x === x && pt.y === y)
          ) {
            walkable = !walkable;
          }
          cells.push({
            x,
            y,
            walkable,
            fog,
            marker: 'none',
            hasLantern: false,
          });
        }
      }
      if (opts?.duplicateCornerCell === true) {
        cells.push({ x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false });
      }
      return {
        view: {
          floor,
          width: BASE_W,
          height: BASE_H,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells,
        },
        doorway,
        pillarPt,
        outerFloorPt,
        hiddenPts,
        visibleMask,
      };
    };

    for (const s of symmetries) {
      const probe = buildCounterexampleView(1, s.rot, s.mirror, kind);
      expect(
        probe.visibleMask[probe.doorway.y * BASE_W + probe.doorway.x],
        `${kind} ${s.label}: doorway visible`,
      ).toBe(true);
      expect(
        probe.visibleMask[probe.pillarPt.y * BASE_W + probe.pillarPt.x],
        `${kind} ${s.label}: interior pillar visible`,
      ).toBe(true);
      expect(
        probe.visibleMask[probe.outerFloorPt.y * BASE_W + probe.outerFloorPt.x],
        `${kind} ${s.label}: room floor on outer side of pillar visible`,
      ).toBe(true);
      for (const hp of probe.hiddenPts) {
        expect(
          probe.visibleMask[hp.y * BASE_W + hp.x],
          `${kind} ${s.label}: shadowed tile (${hp.x},${hp.y}) hidden by real FOV`,
        ).toBe(false);
      }

      const tx = drawOriginX + probe.doorway.x * tileSize;
      const ty = drawOriginY + probe.doorway.y * tileSize;
      for (const floor of [1, 3, 5] as const) {
        const corrRef = renderTileRef(
          floor,
          probe.doorway.x,
          probe.doorway.y,
          tx,
          ty,
          tileSize,
          s.expectedAxis,
        );
        for (const useMapFallback of [false, true] as const) {
          const mode = useMapFallback ? 'cellLookup' : 'gridCells';
          const base = buildCounterexampleView(floor, s.rot, s.mirror, kind, {
            duplicateCornerCell: useMapFallback,
          });
          const flipped = buildCounterexampleView(floor, s.rot, s.mirror, kind, {
            flipHiddenWalkable: true,
            duplicateCornerCell: useMapFallback,
          });
          const opsBase = renderColdAndExtract(base.view, probe.doorway.x, probe.doorway.y);
          const opsFlipped = renderColdAndExtract(flipped.view, probe.doorway.x, probe.doorway.y);
          expect(
            opsBase,
            `${kind} ${floor}F [${mode}] ${s.label}: real doorway must render '${s.expectedAxis}' paving (not 'none')`,
          ).toEqual(corrRef);
          expect(
            opsFlipped,
            `${kind} ${floor}F [${mode}] ${s.label}: flipping hidden tiles must be bit-identical (zero fog leakage)`,
          ).toEqual(opsBase);
        }
      }
    }
  });

  it('[Audit da51b3c6 P1 #1 + 3bccbef4 R2] preserves legacy (isCorridor=undefined) corridor paving under Clause 2 on L-bend parallel padding=1 corridor ((x-2,y) is wall) across ALL 8 dihedral symmetries & both lookup modes with zero fog leakage, near-wall pillar exclusion, and full L / W / Q / simultaneous L+W+Q StaticDungeonCache parity', () => {
    const BASE_W = 16;
    const BASE_H = 16;
    const { tileSize, originX, originY } = computeViewportGeometry(
      BASE_W,
      BASE_H,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pad = tileSize * 2;
    const drawOriginX = originX + pad;
    const drawOriginY = originY + pad;

    const transformPt = (
      x: number,
      y: number,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
    ): { readonly x: number; readonly y: number } => {
      const mx = mirror ? BASE_W - 1 - x : x;
      switch (rot) {
        case 0:
          return { x: mx, y };
        case 1:
          return { x: BASE_H - 1 - y, y: mx };
        case 2:
          return { x: BASE_W - 1 - mx, y: BASE_H - 1 - y };
        case 3:
          return { x: y, y: BASE_W - 1 - mx };
      }
    };

    const symmetries: readonly {
      readonly label: string;
      readonly rot: 0 | 1 | 2 | 3;
      readonly mirror: boolean;
      readonly expectedAxis: CorridorAxis;
    }[] = [
      { label: 'rot=0 mirror=false (horizontal, north doorway)', rot: 0, mirror: false, expectedAxis: 'horizontal' },
      { label: 'rot=1 mirror=false (vertical, east doorway)', rot: 1, mirror: false, expectedAxis: 'vertical' },
      { label: 'rot=2 mirror=false (horizontal, south doorway)', rot: 2, mirror: false, expectedAxis: 'horizontal' },
      { label: 'rot=3 mirror=false (vertical, west doorway)', rot: 3, mirror: false, expectedAxis: 'vertical' },
      { label: 'rot=0 mirror=true (horizontal, north doorway mirrored)', rot: 0, mirror: true, expectedAxis: 'horizontal' },
      { label: 'rot=1 mirror=true (vertical, east doorway mirrored)', rot: 1, mirror: true, expectedAxis: 'vertical' },
      { label: 'rot=2 mirror=true (horizontal, south doorway mirrored)', rot: 2, mirror: true, expectedAxis: 'horizontal' },
      { label: 'rot=3 mirror=true (vertical, west doorway mirrored)', rot: 3, mirror: true, expectedAxis: 'vertical' },
    ];

    // Base geometry (C = (8, 8)):
    //       x=6  x=7  x=8  x=9
    // y=6:   Q    .   n2   .   (Room floor x=5..10, y=4..6)
    // y=7:   W    @    #   #   (Room south wall, doorway at @=(7,7))
    // y=8:   L   west  C   ,   (L-bend corridor along y=8; L=(6,8)='#', west=(7,8)=',')
    // y=9:   #    #    #   #   (Solid corridor south wall)
    const buildParallelLBendView = (
      floor: FloorNumber,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
      opts?: {
        readonly flipHiddenNeWalkable?: boolean;
        readonly duplicateCornerCell?: boolean;
        readonly nearWallPillarControl?: boolean;
        readonly cornerWallState?: 'hidden' | 'absent' | 'visible-floor';
        readonly wallContState?: 'hidden' | 'absent' | 'visible-floor';
        readonly roomOuterState?: 'hidden-floor' | 'visible-wall';
      },
    ): {
      readonly view: DungeonRenderView;
      readonly target: { readonly x: number; readonly y: number };
      readonly doorway: { readonly x: number; readonly y: number };
      readonly westPt: { readonly x: number; readonly y: number };
      readonly cornerWallPt: { readonly x: number; readonly y: number };
      readonly northPt: { readonly x: number; readonly y: number };
      readonly southPt: { readonly x: number; readonly y: number };
      readonly north2Pt: { readonly x: number; readonly y: number };
      readonly nePt: { readonly x: number; readonly y: number };
      readonly wallContPt: { readonly x: number; readonly y: number };
      readonly roomOuterPt: { readonly x: number; readonly y: number };
      readonly visibleMask: readonly boolean[];
    } => {
      const tiles: TileKind[] = new Array<TileKind>(BASE_W * BASE_H).fill('wall');
      const setBase = (bx: number, by: number, tileKind: TileKind): void => {
        const pt = transformPt(bx, by, rot, mirror);
        tiles[pt.y * BASE_W + pt.x] = tileKind;
      };

      if (opts?.nearWallPillarControl === true) {
        // Commit 74 control: 1x1 interior room pillar at (8,7) sitting 1 tile from room's west outer wall x=6.
        // (6,7) is wall AND (6,6) is ALSO wall (NOT walkable room floor) -> C=(8,8) MUST remain room paving ('none')!
        for (let by = 4; by <= 8; by += 1) {
          for (let bx = 7; bx <= 11; bx += 1) {
            setBase(bx, by, 'floor');
          }
        }
        setBase(8, 7, 'wall');
      } else {
        // Parallel padding=1 L-bend corridor separated from north room (x=5..10, y=4..6) by 1-tile wall at y=7
        for (let by = 4; by <= 6; by += 1) {
          for (let bx = 5; bx <= 10; bx += 1) {
            setBase(bx, by, 'floor');
          }
        }
        setBase(7, 7, 'corridor'); // Doorway @=(x-1, y-1)
        for (let bx = 7; bx <= 10; bx += 1) {
          setBase(bx, 8, 'corridor');
        }
      }

      const doorway = transformPt(7, 7, rot, mirror);
      const target = transformPt(8, 8, rot, mirror);
      const westPt = transformPt(7, 8, rot, mirror);
      const cornerWallPt = transformPt(6, 8, rot, mirror);
      const northPt = transformPt(8, 7, rot, mirror);
      const southPt = transformPt(8, 9, rot, mirror);
      const north2Pt = transformPt(8, 6, rot, mirror);
      const nePt = transformPt(9, 7, rot, mirror);
      const wallContPt = transformPt(6, 7, rot, mirror);
      const roomOuterPt = transformPt(6, 6, rot, mirror);
      const visibleMask = computeVisible(BASE_W, BASE_H, tiles, doorway, 6);

      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < BASE_H; y += 1) {
        for (let x = 0; x < BASE_W; x += 1) {
          if (opts?.cornerWallState === 'absent' && x === cornerWallPt.x && y === cornerWallPt.y) {
            continue;
          }
          if (opts?.wallContState === 'absent' && x === wallContPt.x && y === wallContPt.y) {
            continue;
          }
          const idx = y * BASE_W + x;
          let fog: FogState = visibleMask[idx] === true ? 'visible' : 'hidden';
          let walkable = tiles[idx] !== 'wall';
          if (opts?.flipHiddenNeWalkable === true && x === nePt.x && y === nePt.y) {
            walkable = !walkable;
          }
          if (x === cornerWallPt.x && y === cornerWallPt.y) {
            if (opts?.cornerWallState === 'hidden') {
              fog = 'hidden';
            } else if (opts?.cornerWallState === 'visible-floor') {
              fog = 'visible';
              walkable = true;
            }
          }
          if (x === wallContPt.x && y === wallContPt.y) {
            if (opts?.wallContState === 'hidden') {
              fog = 'hidden';
            } else if (opts?.wallContState === 'visible-floor') {
              fog = 'visible';
              walkable = true;
            }
          }
          if (x === roomOuterPt.x && y === roomOuterPt.y) {
            if (opts?.roomOuterState === 'hidden-floor') {
              fog = 'hidden';
              walkable = true;
            } else if (opts?.roomOuterState === 'visible-wall') {
              fog = 'visible';
              walkable = false;
            }
          }
          cells.push({
            x,
            y,
            walkable,
            fog,
            marker: 'none',
            hasLantern: false,
          });
        }
      }
      if (opts?.duplicateCornerCell === true) {
        cells.push({ x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false });
      }
      return {
        view: {
          floor,
          width: BASE_W,
          height: BASE_H,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells,
        },
        target,
        doorway,
        westPt,
        cornerWallPt,
        northPt,
        southPt,
        north2Pt,
        nePt,
        wallContPt,
        roomOuterPt,
        visibleMask,
      };
    };

    for (const s of symmetries) {
      // Verify real computeVisible (visionRadius = 6) creates exact Clause 2 side-peek + L-bend corner wall geometry:
      const probe = buildParallelLBendView(1, s.rot, s.mirror);
      expect(probe.visibleMask[probe.target.y * BASE_W + probe.target.x], `l-bend ${s.label}: C visible`).toBe(true);
      expect(probe.visibleMask[probe.doorway.y * BASE_W + probe.doorway.x], `l-bend ${s.label}: @ doorway visible`).toBe(true);
      expect(probe.visibleMask[probe.westPt.y * BASE_W + probe.westPt.x], `l-bend ${s.label}: walkway (x-1,y) visible`).toBe(true);
      expect(probe.visibleMask[probe.cornerWallPt.y * BASE_W + probe.cornerWallPt.x], `l-bend ${s.label}: corner wall L=(x-2,y) visible`).toBe(true);
      expect(probe.visibleMask[probe.northPt.y * BASE_W + probe.northPt.x], `l-bend ${s.label}: north wall visible`).toBe(true);
      expect(probe.visibleMask[probe.southPt.y * BASE_W + probe.southPt.x], `l-bend ${s.label}: south wall visible`).toBe(true);
      expect(probe.visibleMask[probe.north2Pt.y * BASE_W + probe.north2Pt.x], `l-bend ${s.label}: north2 room floor visible`).toBe(true);
      expect(probe.visibleMask[probe.wallContPt.y * BASE_W + probe.wallContPt.x], `l-bend ${s.label}: wall continuation W=(x-2,y-1) visible`).toBe(true);
      expect(probe.visibleMask[probe.roomOuterPt.y * BASE_W + probe.roomOuterPt.x], `l-bend ${s.label}: room floor Q=(x-2,y-2) visible`).toBe(true);
      expect(probe.visibleMask[probe.nePt.y * BASE_W + probe.nePt.x], `l-bend ${s.label}: ne wall hidden by real FOV`).toBe(false);

      const controlProbe = buildParallelLBendView(1, s.rot, s.mirror, { nearWallPillarControl: true });
      expect(controlProbe.visibleMask[controlProbe.nePt.y * BASE_W + controlProbe.nePt.x], `${s.label}: pillar control ne hidden`).toBe(false);
      expect(controlProbe.visibleMask[controlProbe.roomOuterPt.y * BASE_W + controlProbe.roomOuterPt.x], `${s.label}: pillar control outer wall visible`).toBe(true);

      const tx = drawOriginX + probe.target.x * tileSize;
      const ty = drawOriginY + probe.target.y * tileSize;
      for (const floor of [1, 3, 5] as const) {
        const corrRef = renderTileRef(
          floor,
          probe.target.x,
          probe.target.y,
          tx,
          ty,
          tileSize,
          s.expectedAxis,
        );
        const roomRef = renderTileRef(
          floor,
          probe.target.x,
          probe.target.y,
          tx,
          ty,
          tileSize,
          'none',
        );

        for (const useMapFallback of [false, true] as const) {
          const mode = useMapFallback ? 'cellLookup' : 'gridCells';
          const corrBase = buildParallelLBendView(floor, s.rot, s.mirror, {
            duplicateCornerCell: useMapFallback,
          });
          const corrFlippedNe = buildParallelLBendView(floor, s.rot, s.mirror, {
            flipHiddenNeWalkable: true,
            duplicateCornerCell: useMapFallback,
          });
          const pillarCtrl = buildParallelLBendView(floor, s.rot, s.mirror, {
            nearWallPillarControl: true,
            duplicateCornerCell: useMapFallback,
          });
          const pillarCtrlFlippedNe = buildParallelLBendView(floor, s.rot, s.mirror, {
            nearWallPillarControl: true,
            flipHiddenNeWalkable: true,
            duplicateCornerCell: useMapFallback,
          });

          const opsCorr = renderColdAndExtract(corrBase.view, probe.target.x, probe.target.y);
          const opsCorrFlipped = renderColdAndExtract(corrFlippedNe.view, probe.target.x, probe.target.y);
          const opsPillar = renderColdAndExtract(pillarCtrl.view, probe.target.x, probe.target.y);
          const opsPillarFlipped = renderColdAndExtract(pillarCtrlFlippedNe.view, probe.target.x, probe.target.y);

          expect(
            opsCorr,
            `l-bend ${floor}F [${mode}] ${s.label}: parallel padding=1 L-bend corridor C must retain '${s.expectedAxis}' paving`,
          ).toEqual(corrRef);
          expect(
            opsCorrFlipped,
            `l-bend ${floor}F [${mode}] ${s.label}: flipping hidden ne between wall and floor must be bit-identical (zero fog leakage)`,
          ).toEqual(opsCorr);
          expect(
            opsPillar,
            `${floor}F [${mode}] ${s.label}: Commit 74 near-wall 1x1 room pillar control must remain room paving ('none')`,
          ).toEqual(roomRef);
          expect(
            opsPillarFlipped,
            `${floor}F [${mode}] ${s.label}: pillar control hidden ne flip must be bit-identical (zero fog leakage)`,
          ).toEqual(opsPillar);
        }

        // StaticDungeonCache incremental-vs-cold bit-parity covering:
        // - ALL 4 distance-2 cardinal diagWallChanged branches on L-bend corner wall L=(x±2,y)/(x,y±2) (wall <-> hidden, wall <-> absent, wall <-> floor)
        // - ALL 8 Clause 2 Knight's-move diagWallChanged branches on W=(x-2,y-1) (wall <-> hidden, wall <-> absent, wall <-> floor)
        // - ALL 4 (±2,±2) diagWalkChanged branches on Q=(x-2,y-2) (visible floor <-> hidden floor, visible floor <-> visible wall)
        // - Simultaneous same-frame W+Q and L+W+Q transitions (all hide/absent/flip simultaneously & all restore simultaneously!)
        const viewBase = buildParallelLBendView(floor, s.rot, s.mirror).view;
        const viewCornerHidden = buildParallelLBendView(floor, s.rot, s.mirror, {
          cornerWallState: 'hidden',
        }).view;
        const viewCornerAbsent = buildParallelLBendView(floor, s.rot, s.mirror, {
          cornerWallState: 'absent',
        }).view;
        const viewCornerFloor = buildParallelLBendView(floor, s.rot, s.mirror, {
          cornerWallState: 'visible-floor',
        }).view;
        const viewWallHidden = buildParallelLBendView(floor, s.rot, s.mirror, {
          wallContState: 'hidden',
        }).view;
        const viewWallAbsent = buildParallelLBendView(floor, s.rot, s.mirror, {
          wallContState: 'absent',
        }).view;
        const viewWallFloor = buildParallelLBendView(floor, s.rot, s.mirror, {
          wallContState: 'visible-floor',
        }).view;
        const viewOuterHidden = buildParallelLBendView(floor, s.rot, s.mirror, {
          roomOuterState: 'hidden-floor',
        }).view;
        const viewOuterWall = buildParallelLBendView(floor, s.rot, s.mirror, {
          roomOuterState: 'visible-wall',
        }).view;
        const viewBothHidden = buildParallelLBendView(floor, s.rot, s.mirror, {
          wallContState: 'hidden',
          roomOuterState: 'hidden-floor',
        }).view;
        const viewBothFlipped = buildParallelLBendView(floor, s.rot, s.mirror, {
          wallContState: 'absent',
          roomOuterState: 'visible-wall',
        }).view;
        const viewTripleHidden = buildParallelLBendView(floor, s.rot, s.mirror, {
          cornerWallState: 'hidden',
          wallContState: 'hidden',
          roomOuterState: 'hidden-floor',
        }).view;
        const viewTripleAbsentWall = buildParallelLBendView(floor, s.rot, s.mirror, {
          cornerWallState: 'absent',
          wallContState: 'absent',
          roomOuterState: 'visible-wall',
        }).view;
        const viewTripleFlipped = buildParallelLBendView(floor, s.rot, s.mirror, {
          cornerWallState: 'visible-floor',
          wallContState: 'visible-floor',
          roomOuterState: 'visible-wall',
        }).view;

        disposeTileCaches();
        if (activeDom !== null) activeDom.restore();
        activeDom = installSpyDom();
        const incMain = createRecordingCtx();
        drawDungeonViewport(incMain.ctx, viewBase, VIEWPORT.width, VIEWPORT.height, 0.1, {
          skipPlayerToken: true,
        });
        const incSc = activeDom.findStaticDungeonCanvas();
        expect(incSc).toBeDefined();
        if (incSc === undefined) return;
        expect(extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize)).toEqual(corrRef);

        const assertIncrementalStep = (
          nextView: DungeonRenderView,
          expectedOps: readonly RecordedOp[],
          timeVal: number,
          stepLabel: string,
        ): void => {
          incSc.ctxHandle.reset();
          drawDungeonViewport(incMain.ctx, nextView, VIEWPORT.width, VIEWPORT.height, timeVal, {
            skipPlayerToken: true,
          });
          expect(incSc.ctxHandle.getSaveDepth()).toBe(0);
          expect(
            incSc.ctxHandle.counts.clearRect,
            `l-bend ${floor}F ${s.label} [${stepLabel}]: must use incremental patch`,
          ).toBe(1);
          expect(
            extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize),
            `l-bend ${floor}F ${s.label} [${stepLabel}]: incremental repaint matches cold reference`,
          ).toEqual(expectedOps);
        };

        // 1. Distance-2 cardinal L-bend corner wall L: visible wall <-> hidden / absent / floor (pure diagWallChanged!)
        assertIncrementalStep(viewCornerHidden, roomRef, 0.12, 'L wall->hidden');
        assertIncrementalStep(viewBase, corrRef, 0.14, 'L hidden->wall');
        assertIncrementalStep(viewCornerAbsent, roomRef, 0.16, 'L wall->absent');
        assertIncrementalStep(viewBase, corrRef, 0.18, 'L absent->wall');
        assertIncrementalStep(viewCornerFloor, roomRef, 0.19, 'L wall->floor');
        assertIncrementalStep(viewBase, corrRef, 0.195, 'L floor->wall');
        // 2. Knight's-move W visible wall <-> hidden / absent / floor
        assertIncrementalStep(viewWallHidden, roomRef, 0.2, 'W wall->hidden');
        assertIncrementalStep(viewBase, corrRef, 0.3, 'W hidden->wall');
        assertIncrementalStep(viewWallAbsent, roomRef, 0.4, 'W wall->absent');
        assertIncrementalStep(viewBase, corrRef, 0.5, 'W absent->wall');
        assertIncrementalStep(viewWallFloor, roomRef, 0.6, 'W wall->floor');
        assertIncrementalStep(viewBase, corrRef, 0.7, 'W floor->wall');
        // 3. (±2,±2) Q visible floor <-> hidden floor / visible wall (pure diagWalkChanged!)
        assertIncrementalStep(viewOuterHidden, roomRef, 0.8, 'Q floor->hidden');
        assertIncrementalStep(viewBase, corrRef, 0.9, 'Q hidden->floor');
        assertIncrementalStep(viewOuterWall, roomRef, 1.0, 'Q floor->wall');
        assertIncrementalStep(viewBase, corrRef, 1.1, 'Q wall->floor');
        // 4. Simultaneous W + Q same-frame transitions
        assertIncrementalStep(viewBothHidden, roomRef, 1.2, 'simultaneous W+Q -> both hidden');
        assertIncrementalStep(viewBase, corrRef, 1.3, 'simultaneous W+Q -> both visible');
        assertIncrementalStep(viewBothFlipped, roomRef, 1.4, 'simultaneous W absent + Q wall');
        assertIncrementalStep(viewBase, corrRef, 1.5, 'simultaneous W+Q restored');
        // 5. Simultaneous L + W + Q same-frame transitions (L's single-flank diagWallChanged across west dirties C!)
        assertIncrementalStep(viewTripleHidden, roomRef, 1.6, 'simultaneous L+W+Q -> all hidden');
        assertIncrementalStep(viewBase, corrRef, 1.7, 'simultaneous L+W+Q -> all visible');
        assertIncrementalStep(viewTripleAbsentWall, roomRef, 1.8, 'simultaneous L absent + W absent + Q wall');
        assertIncrementalStep(viewBase, corrRef, 1.9, 'simultaneous L+W+Q restored from absent');
        assertIncrementalStep(viewTripleFlipped, roomRef, 2.0, 'simultaneous L floor + W floor + Q wall');
        assertIncrementalStep(viewBase, corrRef, 2.1, 'simultaneous L+W+Q restored from flipped');
      }
    }
  });

  it('[Audit 3bccbef4 R2] renders explicit isCorridor=true T-junction parallel padding=1 corridor paving cleanly across ALL 8 dihedral symmetries & both lookup modes with zero fog leakage (documenting legacy isCorridor=undefined equivalence to 6x5..9x5 colonnade rooms)', () => {
    // Information-theoretic note:
    // Under real computeVisible, a legacy (isCorridor === undefined) T-junction parallel padding=1 corridor
    // has a visible tile graph identical to a standard procedurally generated 6x5..9x5 4-pillar colonnade room
    // (placeRuinedPillars), because L=(x∓2,y)/(x,y∓2) is walkable floor in both cases. Explicit `isCorridor: true`
    // (emitted by the live dungeon renderer) disambiguates T-junctions cleanly with zero false positives in colonnades.
    const BASE_W = 16;
    const BASE_H = 16;
    const { tileSize, originX, originY } = computeViewportGeometry(
      BASE_W,
      BASE_H,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pad = tileSize * 2;
    const drawOriginX = originX + pad;
    const drawOriginY = originY + pad;

    const transformPt = (
      x: number,
      y: number,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
    ): { readonly x: number; readonly y: number } => {
      const mx = mirror ? BASE_W - 1 - x : x;
      switch (rot) {
        case 0:
          return { x: mx, y };
        case 1:
          return { x: BASE_H - 1 - y, y: mx };
        case 2:
          return { x: BASE_W - 1 - mx, y: BASE_H - 1 - y };
        case 3:
          return { x: y, y: BASE_W - 1 - mx };
      }
    };

    const symmetries: readonly {
      readonly label: string;
      readonly rot: 0 | 1 | 2 | 3;
      readonly mirror: boolean;
      readonly expectedAxis: CorridorAxis;
    }[] = [
      { label: 'rot=0 mirror=false (horizontal, north doorway)', rot: 0, mirror: false, expectedAxis: 'horizontal' },
      { label: 'rot=1 mirror=false (vertical, east doorway)', rot: 1, mirror: false, expectedAxis: 'vertical' },
      { label: 'rot=2 mirror=false (horizontal, south doorway)', rot: 2, mirror: false, expectedAxis: 'horizontal' },
      { label: 'rot=3 mirror=false (vertical, west doorway)', rot: 3, mirror: false, expectedAxis: 'vertical' },
      { label: 'rot=0 mirror=true (horizontal, north doorway mirrored)', rot: 0, mirror: true, expectedAxis: 'horizontal' },
      { label: 'rot=1 mirror=true (vertical, east doorway mirrored)', rot: 1, mirror: true, expectedAxis: 'vertical' },
      { label: 'rot=2 mirror=true (horizontal, south doorway mirrored)', rot: 2, mirror: true, expectedAxis: 'horizontal' },
      { label: 'rot=3 mirror=true (vertical, west doorway mirrored)', rot: 3, mirror: true, expectedAxis: 'vertical' },
    ];

    const buildExplicitTJunctionView = (
      floor: FloorNumber,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
      opts?: {
        readonly flipHiddenNeWalkable?: boolean;
        readonly duplicateCornerCell?: boolean;
      },
    ): {
      readonly view: DungeonRenderView;
      readonly target: { readonly x: number; readonly y: number };
      readonly nePt: { readonly x: number; readonly y: number };
      readonly visibleMask: readonly boolean[];
    } => {
      const tiles: TileKind[] = new Array<TileKind>(BASE_W * BASE_H).fill('wall');
      const setBase = (bx: number, by: number, tileKind: TileKind): void => {
        const pt = transformPt(bx, by, rot, mirror);
        tiles[pt.y * BASE_W + pt.x] = tileKind;
      };

      for (let by = 4; by <= 6; by += 1) {
        for (let bx = 5; bx <= 10; bx += 1) {
          setBase(bx, by, 'floor');
        }
      }
      setBase(7, 7, 'corridor');
      for (let bx = 5; bx <= 10; bx += 1) {
        setBase(bx, 8, 'corridor');
      }

      const doorway = transformPt(7, 7, rot, mirror);
      const target = transformPt(8, 8, rot, mirror);
      const nePt = transformPt(9, 7, rot, mirror);
      const visibleMask = computeVisible(BASE_W, BASE_H, tiles, doorway, 6);

      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < BASE_H; y += 1) {
        for (let x = 0; x < BASE_W; x += 1) {
          const idx = y * BASE_W + x;
          const tile = tiles[idx];
          const fog: FogState = visibleMask[idx] === true ? 'visible' : 'hidden';
          let walkable = tile !== 'wall';
          if (opts?.flipHiddenNeWalkable === true && x === nePt.x && y === nePt.y) {
            walkable = !walkable;
          }
          cells.push({
            x,
            y,
            walkable,
            fog,
            marker: 'none',
            hasLantern: false,
            ...(tile === 'corridor' ? { isCorridor: true } : tile === 'floor' ? { isCorridor: false } : {}),
          });
        }
      }
      if (opts?.duplicateCornerCell === true) {
        cells.push({ x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false });
      }
      return {
        view: {
          floor,
          width: BASE_W,
          height: BASE_H,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells,
        },
        target,
        nePt,
        visibleMask,
      };
    };

    for (const s of symmetries) {
      const probe = buildExplicitTJunctionView(1, s.rot, s.mirror);
      expect(probe.visibleMask[probe.target.y * BASE_W + probe.target.x], `t-junction ${s.label}: C visible`).toBe(true);
      expect(probe.visibleMask[probe.nePt.y * BASE_W + probe.nePt.x], `t-junction ${s.label}: ne wall hidden`).toBe(false);

      const tx = drawOriginX + probe.target.x * tileSize;
      const ty = drawOriginY + probe.target.y * tileSize;
      for (const floor of [1, 3, 5] as const) {
        const corrRef = renderTileRef(
          floor,
          probe.target.x,
          probe.target.y,
          tx,
          ty,
          tileSize,
          s.expectedAxis,
        );
        for (const useMapFallback of [false, true] as const) {
          const mode = useMapFallback ? 'cellLookup' : 'gridCells';
          const base = buildExplicitTJunctionView(floor, s.rot, s.mirror, {
            duplicateCornerCell: useMapFallback,
          });
          const flipped = buildExplicitTJunctionView(floor, s.rot, s.mirror, {
            flipHiddenNeWalkable: true,
            duplicateCornerCell: useMapFallback,
          });
          const opsBase = renderColdAndExtract(base.view, probe.target.x, probe.target.y);
          const opsFlipped = renderColdAndExtract(flipped.view, probe.target.x, probe.target.y);
          expect(
            opsBase,
            `t-junction ${floor}F [${mode}] ${s.label}: explicit isCorridor=true T-junction C must render '${s.expectedAxis}' paving`,
          ).toEqual(corrRef);
          expect(
            opsFlipped,
            `t-junction ${floor}F [${mode}] ${s.label}: flipping hidden ne must be bit-identical (zero fog leakage)`,
          ).toEqual(opsBase);
        }
      }
    }
  });

  it('[Audit 3bccbef4 P1] keeps legacy (isCorridor=undefined) 6x5 4-pillar colonnade room tiles (5,6) and (5,8) as room paving across ALL 8 dihedral symmetries & both lookup modes via real computeVisible with zero fog leakage', () => {
    const BASE_W = 16;
    const BASE_H = 16;
    const { tileSize, originX, originY } = computeViewportGeometry(
      BASE_W,
      BASE_H,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pad = tileSize * 2;
    const drawOriginX = originX + pad;
    const drawOriginY = originY + pad;

    const transformPt = (
      x: number,
      y: number,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
    ): { readonly x: number; readonly y: number } => {
      const mx = mirror ? BASE_W - 1 - x : x;
      switch (rot) {
        case 0:
          return { x: mx, y };
        case 1:
          return { x: BASE_H - 1 - y, y: mx };
        case 2:
          return { x: BASE_W - 1 - mx, y: BASE_H - 1 - y };
        case 3:
          return { x: y, y: BASE_W - 1 - mx };
      }
    };

    const symmetries: readonly {
      readonly label: string;
      readonly rot: 0 | 1 | 2 | 3;
      readonly mirror: boolean;
    }[] = [
      { label: 'rot=0 mirror=false', rot: 0, mirror: false },
      { label: 'rot=1 mirror=false', rot: 1, mirror: false },
      { label: 'rot=2 mirror=false', rot: 2, mirror: false },
      { label: 'rot=3 mirror=false', rot: 3, mirror: false },
      { label: 'rot=0 mirror=true', rot: 0, mirror: true },
      { label: 'rot=1 mirror=true', rot: 1, mirror: true },
      { label: 'rot=2 mirror=true', rot: 2, mirror: true },
      { label: 'rot=3 mirror=true', rot: 3, mirror: true },
    ];

    // Standard procedurally generated 6x5 4-pillar colonnade room (placeRuinedPillars):
    // - Room floor: x=5..10, y=5..9 surrounded by outer walls at x=4, x=11, y=4, y=10
    // - 4 interior pillars: P1=(6,6), P2=(9,6), P3=(6,8), P4=(9,8)
    // - Player standing at @=(6,7), visionRadius=6 via real computeVisible
    // - Open room tiles C_n=(5,6) and C_s=(5,8) MUST both render room paving ('none')
    const buildColonnadeView = (
      floor: FloorNumber,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
      opts?: {
        readonly flipHiddenShadowWalkable?: boolean;
        readonly duplicateCornerCell?: boolean;
      },
    ): {
      readonly view: DungeonRenderView;
      readonly cNorth: { readonly x: number; readonly y: number };
      readonly cSouth: { readonly x: number; readonly y: number };
      readonly p1: { readonly x: number; readonly y: number };
      readonly p3: { readonly x: number; readonly y: number };
      readonly q1: { readonly x: number; readonly y: number };
      readonly q2: { readonly x: number; readonly y: number };
      readonly shadowNorth: { readonly x: number; readonly y: number };
      readonly shadowSouth: { readonly x: number; readonly y: number };
      readonly visibleMask: readonly boolean[];
    } => {
      const tiles: TileKind[] = new Array<TileKind>(BASE_W * BASE_H).fill('wall');
      const setBase = (bx: number, by: number, tileKind: TileKind): void => {
        const pt = transformPt(bx, by, rot, mirror);
        tiles[pt.y * BASE_W + pt.x] = tileKind;
      };

      for (let by = 5; by <= 9; by += 1) {
        for (let bx = 5; bx <= 10; bx += 1) {
          setBase(bx, by, 'floor');
        }
      }
      setBase(6, 6, 'wall');
      setBase(9, 6, 'wall');
      setBase(6, 8, 'wall');
      setBase(9, 8, 'wall');

      const playerPt = transformPt(6, 7, rot, mirror);
      const cNorth = transformPt(5, 6, rot, mirror);
      const cSouth = transformPt(5, 8, rot, mirror);
      const p1 = transformPt(6, 6, rot, mirror);
      const p3 = transformPt(6, 8, rot, mirror);
      const q1 = transformPt(7, 6, rot, mirror);
      const q2 = transformPt(7, 8, rot, mirror);
      const shadowNorth = transformPt(6, 5, rot, mirror);
      const shadowSouth = transformPt(6, 9, rot, mirror);
      const visibleMask = computeVisible(BASE_W, BASE_H, tiles, playerPt, 6);

      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < BASE_H; y += 1) {
        for (let x = 0; x < BASE_W; x += 1) {
          const idx = y * BASE_W + x;
          const fog: FogState = visibleMask[idx] === true ? 'visible' : 'hidden';
          let walkable = tiles[idx] !== 'wall';
          if (
            opts?.flipHiddenShadowWalkable === true &&
            fog === 'hidden' &&
            ((x === shadowNorth.x && y === shadowNorth.y) ||
              (x === shadowSouth.x && y === shadowSouth.y))
          ) {
            walkable = !walkable;
          }
          cells.push({
            x,
            y,
            walkable,
            fog,
            marker: 'none',
            hasLantern: false,
          });
        }
      }
      if (opts?.duplicateCornerCell === true) {
        cells.push({ x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false });
      }
      return {
        view: {
          floor,
          width: BASE_W,
          height: BASE_H,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells,
        },
        cNorth,
        cSouth,
        p1,
        p3,
        q1,
        q2,
        shadowNorth,
        shadowSouth,
        visibleMask,
      };
    };

    for (const s of symmetries) {
      const probe = buildColonnadeView(1, s.rot, s.mirror);
      expect(probe.visibleMask[probe.cNorth.y * BASE_W + probe.cNorth.x], `${s.label}: C_n=(5,6) visible`).toBe(true);
      expect(probe.visibleMask[probe.cSouth.y * BASE_W + probe.cSouth.x], `${s.label}: C_s=(5,8) visible`).toBe(true);
      expect(probe.visibleMask[probe.p1.y * BASE_W + probe.p1.x], `${s.label}: P1=(6,6) visible`).toBe(true);
      expect(probe.visibleMask[probe.p3.y * BASE_W + probe.p3.x], `${s.label}: P3=(6,8) visible`).toBe(true);
      expect(probe.visibleMask[probe.q1.y * BASE_W + probe.q1.x], `${s.label}: Q1=(7,6) visible`).toBe(true);
      expect(probe.visibleMask[probe.q2.y * BASE_W + probe.q2.x], `${s.label}: Q2=(7,8) visible`).toBe(true);
      expect(
        probe.visibleMask[probe.shadowNorth.y * BASE_W + probe.shadowNorth.x],
        `${s.label}: pillar shadow (6,5) hidden by real FOV`,
      ).toBe(false);
      expect(
        probe.visibleMask[probe.shadowSouth.y * BASE_W + probe.shadowSouth.x],
        `${s.label}: pillar shadow (6,9) hidden by real FOV`,
      ).toBe(false);

      const nTx = drawOriginX + probe.cNorth.x * tileSize;
      const nTy = drawOriginY + probe.cNorth.y * tileSize;
      const sTx = drawOriginX + probe.cSouth.x * tileSize;
      const sTy = drawOriginY + probe.cSouth.y * tileSize;

      for (const floor of [1, 3, 5] as const) {
        const roomRefNorth = renderTileRef(floor, probe.cNorth.x, probe.cNorth.y, nTx, nTy, tileSize, 'none');
        const roomRefSouth = renderTileRef(floor, probe.cSouth.x, probe.cSouth.y, sTx, sTy, tileSize, 'none');

        for (const useMapFallback of [false, true] as const) {
          const mode = useMapFallback ? 'cellLookup' : 'gridCells';
          const base = buildColonnadeView(floor, s.rot, s.mirror, { duplicateCornerCell: useMapFallback });
          const flipped = buildColonnadeView(floor, s.rot, s.mirror, {
            flipHiddenShadowWalkable: true,
            duplicateCornerCell: useMapFallback,
          });

          const opsNorth = renderColdAndExtract(base.view, probe.cNorth.x, probe.cNorth.y);
          const opsNorthFlipped = renderColdAndExtract(flipped.view, probe.cNorth.x, probe.cNorth.y);
          const opsSouth = renderColdAndExtract(base.view, probe.cSouth.x, probe.cSouth.y);
          const opsSouthFlipped = renderColdAndExtract(flipped.view, probe.cSouth.x, probe.cSouth.y);

          expect(
            opsNorth,
            `${floor}F [${mode}] ${s.label}: colonnade room tile C_n=(5,6) must render room paving ('none')`,
          ).toEqual(roomRefNorth);
          expect(
            opsNorthFlipped,
            `${floor}F [${mode}] ${s.label}: C_n=(5,6) hidden shadow flip must be bit-identical (zero fog leakage)`,
          ).toEqual(opsNorth);
          expect(
            opsSouth,
            `${floor}F [${mode}] ${s.label}: colonnade room tile C_s=(5,8) must render room paving ('none')`,
          ).toEqual(roomRefSouth);
          expect(
            opsSouthFlipped,
            `${floor}F [${mode}] ${s.label}: C_s=(5,8) hidden shadow flip must be bit-identical (zero fog leakage)`,
          ).toEqual(opsSouth);
        }
      }
    }
  });

  it('[Audit d42f9ad1 #4 / 198c6ad4 #2 P1] keeps legacy (isCorridor=undefined) ruined-pillar room floor next to a centered 1-wide doorway as room paving across ALL 8 dihedral symmetries & both lookup modes with zero fog leakage and full Q2 (±2,±3)/(±3,±2) StaticDungeonCache parity', () => {
    // Standard placeRuinedPillars 6x5 room (x=2..7, y=1..5) inside a 10x10 grid:
    // - Outer walls at x=1, x=8, y=0, y=6
    // - Centered 1-wide west doorway at Q=(1,3) (leading to corridor (0,3)), flanked by Q2=(1,2) wall & W=(1,4) wall
    // - Interior pillar at (3,4)
    // - Player at @=(2,4) with real computeVisible(..., 7) -> ne=(4,4) is hidden in pillar shadow
    // - Room floor C=(3,5) MUST render room paving ('none'), NOT 'horizontal' corridor paving!
    const BASE_W = 10;
    const BASE_H = 10;
    const { tileSize, originX, originY } = computeViewportGeometry(
      BASE_W,
      BASE_H,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    const pad = tileSize * 2;
    const drawOriginX = originX + pad;
    const drawOriginY = originY + pad;

    const transformPt = (
      x: number,
      y: number,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
    ): { readonly x: number; readonly y: number } => {
      const mx = mirror ? BASE_W - 1 - x : x;
      switch (rot) {
        case 0:
          return { x: mx, y };
        case 1:
          return { x: BASE_H - 1 - y, y: mx };
        case 2:
          return { x: BASE_W - 1 - mx, y: BASE_H - 1 - y };
        case 3:
          return { x: y, y: BASE_W - 1 - mx };
      }
    };

    const symmetries: readonly {
      readonly label: string;
      readonly rot: 0 | 1 | 2 | 3;
      readonly mirror: boolean;
      readonly parallelAxis: CorridorAxis;
    }[] = [
      { label: 'rot=0 mirror=false (hasNS, Q2=(x-2,y-3))', rot: 0, mirror: false, parallelAxis: 'horizontal' },
      { label: 'rot=1 mirror=false (hasWE, Q2=(x+3,y-2))', rot: 1, mirror: false, parallelAxis: 'vertical' },
      { label: 'rot=2 mirror=false (hasNS, Q2=(x+2,y+3))', rot: 2, mirror: false, parallelAxis: 'horizontal' },
      { label: 'rot=3 mirror=false (hasWE, Q2=(x-3,y+2))', rot: 3, mirror: false, parallelAxis: 'vertical' },
      { label: 'rot=0 mirror=true (hasNS, Q2=(x+2,y-3))', rot: 0, mirror: true, parallelAxis: 'horizontal' },
      { label: 'rot=1 mirror=true (hasWE, Q2=(x+3,y+2))', rot: 1, mirror: true, parallelAxis: 'vertical' },
      { label: 'rot=2 mirror=true (hasNS, Q2=(x-2,y+3))', rot: 2, mirror: true, parallelAxis: 'horizontal' },
      { label: 'rot=3 mirror=true (hasWE, Q2=(x-3,y-2))', rot: 3, mirror: true, parallelAxis: 'vertical' },
    ];

    const buildRuinedPillarDoorwayView = (
      floor: FloorNumber,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
      opts?: {
        readonly flipHiddenNeWalkable?: boolean;
        readonly duplicateCornerCell?: boolean;
        readonly q2State?: 'visible-wall' | 'hidden-wall' | 'hidden-floor' | 'visible-floor' | 'absent';
        readonly hideLWQ?: boolean;
      },
    ): {
      readonly view: DungeonRenderView;
      readonly target: { readonly x: number; readonly y: number };
      readonly pillarPt: { readonly x: number; readonly y: number };
      readonly southWallPt: { readonly x: number; readonly y: number };
      readonly neShadowPt: { readonly x: number; readonly y: number };
      readonly north2Pt: { readonly x: number; readonly y: number };
      readonly lPt: { readonly x: number; readonly y: number };
      readonly wPt: { readonly x: number; readonly y: number };
      readonly qPt: { readonly x: number; readonly y: number };
      readonly q2Pt: { readonly x: number; readonly y: number };
      readonly visibleMask: readonly boolean[];
    } => {
      const tiles: TileKind[] = new Array<TileKind>(BASE_W * BASE_H).fill('wall');
      const setBase = (bx: number, by: number, tileKind: TileKind): void => {
        const pt = transformPt(bx, by, rot, mirror);
        tiles[pt.y * BASE_W + pt.x] = tileKind;
      };

      // 6x5 room x=2..7, y=1..5 with interior ruined pillar at (3,4) and 1-wide west doorway at (1,3)
      for (let by = 1; by <= 5; by += 1) {
        for (let bx = 2; bx <= 7; bx += 1) {
          setBase(bx, by, 'floor');
        }
      }
      setBase(3, 4, 'wall');
      setBase(1, 3, 'corridor');
      setBase(0, 3, 'corridor');

      const playerPt = transformPt(2, 4, rot, mirror);
      const target = transformPt(3, 5, rot, mirror);
      const pillarPt = transformPt(3, 4, rot, mirror);
      const southWallPt = transformPt(3, 6, rot, mirror);
      const neShadowPt = transformPt(4, 4, rot, mirror);
      const north2Pt = transformPt(3, 3, rot, mirror);
      const lPt = transformPt(1, 5, rot, mirror);
      const wPt = transformPt(1, 4, rot, mirror);
      const qPt = transformPt(1, 3, rot, mirror);
      const q2Pt = transformPt(1, 2, rot, mirror);
      const visibleMask = computeVisible(BASE_W, BASE_H, tiles, playerPt, 7);

      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < BASE_H; y += 1) {
        for (let x = 0; x < BASE_W; x += 1) {
          if (opts?.q2State === 'absent' && x === q2Pt.x && y === q2Pt.y) {
            continue;
          }
          const idx = y * BASE_W + x;
          let fog: FogState = visibleMask[idx] === true ? 'visible' : 'hidden';
          let walkable = tiles[idx] !== 'wall';
          if (opts?.flipHiddenNeWalkable === true && x === neShadowPt.x && y === neShadowPt.y) {
            walkable = !walkable;
          }
          if (x === q2Pt.x && y === q2Pt.y && opts?.q2State !== undefined) {
            if (opts.q2State === 'visible-wall') {
              fog = 'visible';
              walkable = false;
            } else if (opts.q2State === 'hidden-wall') {
              fog = 'hidden';
              walkable = false;
            } else if (opts.q2State === 'hidden-floor') {
              fog = 'hidden';
              walkable = true;
            } else if (opts.q2State === 'visible-floor') {
              fog = 'visible';
              walkable = true;
            }
          }
          if (
            opts?.hideLWQ === true &&
            ((x === lPt.x && y === lPt.y) ||
              (x === wPt.x && y === wPt.y) ||
              (x === qPt.x && y === qPt.y))
          ) {
            fog = 'hidden';
          }
          cells.push({
            x,
            y,
            walkable,
            fog,
            marker: 'none',
            hasLantern: false,
          });
        }
      }
      if (opts?.duplicateCornerCell === true) {
        cells.push({ x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false });
      }
      return {
        view: {
          floor,
          width: BASE_W,
          height: BASE_H,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells,
        },
        target,
        pillarPt,
        southWallPt,
        neShadowPt,
        north2Pt,
        lPt,
        wPt,
        qPt,
        q2Pt,
        visibleMask,
      };
    };

    for (const s of symmetries) {
      const probe = buildRuinedPillarDoorwayView(1, s.rot, s.mirror);
      expect(probe.visibleMask[probe.target.y * BASE_W + probe.target.x], `${s.label}: C=(3,5) visible`).toBe(true);
      expect(probe.visibleMask[probe.pillarPt.y * BASE_W + probe.pillarPt.x], `${s.label}: pillar (3,4) visible`).toBe(true);
      expect(probe.visibleMask[probe.southWallPt.y * BASE_W + probe.southWallPt.x], `${s.label}: south wall (3,6) visible`).toBe(true);
      expect(probe.visibleMask[probe.north2Pt.y * BASE_W + probe.north2Pt.x], `${s.label}: north2 (3,3) visible`).toBe(true);
      expect(probe.visibleMask[probe.neShadowPt.y * BASE_W + probe.neShadowPt.x], `${s.label}: ne shadow (4,4) hidden`).toBe(false);
      expect(probe.visibleMask[probe.lPt.y * BASE_W + probe.lPt.x], `${s.label}: L=(1,5) visible wall`).toBe(true);
      expect(probe.visibleMask[probe.wPt.y * BASE_W + probe.wPt.x], `${s.label}: W=(1,4) visible wall`).toBe(true);
      expect(probe.visibleMask[probe.qPt.y * BASE_W + probe.qPt.x], `${s.label}: Q=(1,3) visible doorway`).toBe(true);
      expect(probe.visibleMask[probe.q2Pt.y * BASE_W + probe.q2Pt.x], `${s.label}: Q2=(1,2) visible wall`).toBe(true);

      const tx = drawOriginX + probe.target.x * tileSize;
      const ty = drawOriginY + probe.target.y * tileSize;

      for (const floor of [1, 3, 5] as const) {
        const roomRef = renderTileRef(floor, probe.target.x, probe.target.y, tx, ty, tileSize, 'none');
        const corrRef = renderTileRef(
          floor,
          probe.target.x,
          probe.target.y,
          tx,
          ty,
          tileSize,
          s.parallelAxis,
        );

        for (const useMapFallback of [false, true] as const) {
          const mode = useMapFallback ? 'cellLookup' : 'gridCells';
          const base = buildRuinedPillarDoorwayView(floor, s.rot, s.mirror, {
            duplicateCornerCell: useMapFallback,
          });
          const flippedNe = buildRuinedPillarDoorwayView(floor, s.rot, s.mirror, {
            flipHiddenNeWalkable: true,
            duplicateCornerCell: useMapFallback,
          });
          const absentQ2 = buildRuinedPillarDoorwayView(floor, s.rot, s.mirror, {
            q2State: 'absent',
            duplicateCornerCell: useMapFallback,
          });
          const hiddenQ2Wall = buildRuinedPillarDoorwayView(floor, s.rot, s.mirror, {
            q2State: 'hidden-wall',
            duplicateCornerCell: useMapFallback,
          });
          const hiddenQ2Floor = buildRuinedPillarDoorwayView(floor, s.rot, s.mirror, {
            q2State: 'hidden-floor',
            duplicateCornerCell: useMapFallback,
          });

          const opsBase = renderColdAndExtract(base.view, probe.target.x, probe.target.y);
          const opsFlippedNe = renderColdAndExtract(flippedNe.view, probe.target.x, probe.target.y);
          const opsAbsentQ2 = renderColdAndExtract(absentQ2.view, probe.target.x, probe.target.y);
          const opsHiddenQ2Wall = renderColdAndExtract(hiddenQ2Wall.view, probe.target.x, probe.target.y);
          const opsHiddenQ2Floor = renderColdAndExtract(hiddenQ2Floor.view, probe.target.x, probe.target.y);

          expect(
            opsBase,
            `${floor}F [${mode}] ${s.label}: ruined-pillar room floor C=(3,5) beside 1-wide doorway Q=(1,3) must render room paving ('none')`,
          ).toEqual(roomRef);
          expect(
            opsFlippedNe,
            `${floor}F [${mode}] ${s.label}: flipping hidden ne=(4,4) must be bit-identical (zero fog leakage)`,
          ).toEqual(opsBase);
          expect(
            opsAbsentQ2,
            `${floor}F [${mode}] ${s.label}: map-edge 1-wide doorway (Q2 absent/OOB) must render room paving ('none')`,
          ).toEqual(roomRef);
          expect(
            opsHiddenQ2Wall,
            `${floor}F [${mode}] ${s.label}: hidden Q2 wall vs hidden Q2 floor must be bit-identical (zero fog leakage)`,
          ).toEqual(opsHiddenQ2Floor);
        }

        // StaticDungeonCache cold-vs-incremental parity across ALL 8 (±2,±3)/(±3,±2) Q2 transitions!
        const viewBase = buildRuinedPillarDoorwayView(floor, s.rot, s.mirror).view;
        const viewQ2HiddenWall = buildRuinedPillarDoorwayView(floor, s.rot, s.mirror, {
          q2State: 'hidden-wall',
        }).view;
        const viewQ2VisibleFloor = buildRuinedPillarDoorwayView(floor, s.rot, s.mirror, {
          q2State: 'visible-floor',
        }).view;
        const viewQ2Absent = buildRuinedPillarDoorwayView(floor, s.rot, s.mirror, {
          q2State: 'absent',
        }).view;
        const viewSimulAllHidden = buildRuinedPillarDoorwayView(floor, s.rot, s.mirror, {
          q2State: 'hidden-wall',
          hideLWQ: true,
        }).view;

        disposeTileCaches();
        if (activeDom !== null) activeDom.restore();
        activeDom = installSpyDom();
        const incMain = createRecordingCtx();
        drawDungeonViewport(incMain.ctx, viewBase, VIEWPORT.width, VIEWPORT.height, 0.1, {
          skipPlayerToken: true,
        });
        const incSc = activeDom.findStaticDungeonCanvas();
        expect(incSc).toBeDefined();
        if (incSc === undefined) return;
        expect(extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize)).toEqual(roomRef);

        const assertIncrementalStep = (
          nextView: DungeonRenderView,
          expectedOps: readonly RecordedOp[],
          timeVal: number,
          stepLabel: string,
        ): void => {
          incSc.ctxHandle.reset();
          drawDungeonViewport(incMain.ctx, nextView, VIEWPORT.width, VIEWPORT.height, timeVal, {
            skipPlayerToken: true,
          });
          expect(incSc.ctxHandle.getSaveDepth()).toBe(0);
          expect(
            incSc.ctxHandle.counts.clearRect,
            `ruined-pillar Q2 ${floor}F ${s.label} [${stepLabel}]: must use incremental patch`,
          ).toBe(1);
          expect(
            extractTileClipBlock(incSc.ctxHandle.ops, tx, ty, tileSize),
            `ruined-pillar Q2 ${floor}F ${s.label} [${stepLabel}]: incremental repaint matches cold reference`,
          ).toEqual(expectedOps);
        };

        // 1. Q2 visible wall <-> hidden wall (pure dist2NonWallChanged at (±2,±3)/(±3,±2)!)
        assertIncrementalStep(viewQ2HiddenWall, corrRef, 0.2, 'Q2 wall->hidden');
        assertIncrementalStep(viewBase, roomRef, 0.3, 'Q2 hidden->wall');
        // 2. Q2 visible wall <-> visible floor
        assertIncrementalStep(viewQ2VisibleFloor, corrRef, 0.4, 'Q2 wall->floor');
        assertIncrementalStep(viewBase, roomRef, 0.5, 'Q2 floor->wall');
        // 3. Q2 visible floor -> absent -> hidden wall -> visible wall
        assertIncrementalStep(viewQ2VisibleFloor, corrRef, 0.6, 'Q2 wall->floor (prep absent)');
        assertIncrementalStep(viewQ2Absent, roomRef, 0.7, 'Q2 floor->absent');
        assertIncrementalStep(viewQ2HiddenWall, corrRef, 0.8, 'Q2 absent->hidden');
        // 4. Simultaneous L+W+Q+Q2 hide & restore (from corrRef -> roomRef -> corrRef -> roomRef)
        assertIncrementalStep(viewSimulAllHidden, roomRef, 0.9, 'simultaneous L+W+Q+Q2 hidden');
        assertIncrementalStep(viewQ2VisibleFloor, corrRef, 1.0, 'simultaneous L+W+Q+Q2 restored to floor');
        assertIncrementalStep(viewBase, roomRef, 1.1, 'Q2 restored to wall');
      }
    }
  });
});
