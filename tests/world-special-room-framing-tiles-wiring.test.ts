import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  TILE_METRICS,
  VIEWPORT,
  type FogState,
  type RoomMarker,
} from '../src/render/coords';
import {
  drawSpecialRoomSurroundingInlay,
  getFloorTheme,
  type FloorNumber,
  type FramedSpecialRoomMarker,
} from '../src/render/floorThemes';
import { withAlpha } from '../src/render/palette';
import {
  EXPLORED_FLOOR_FOG_ALPHA,
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  drawStaticDungeonPass,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

// =============================================================================
// Constants
// =============================================================================

const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];

const ALL_FRAMED_MARKERS: readonly FramedSpecialRoomMarker[] = [
  'boss',
  'elite',
  'vault',
  'altar',
  'sanctuary',
  'relic',
];

const NON_FRAMED_MARKERS: readonly Exclude<RoomMarker, FramedSpecialRoomMarker | 'none'>[] = [
  'entrance',
  'encounter',
  'exit',
  'trap',
  'secret',
];

const SURROUNDING_OFFSETS: readonly (readonly [number, number])[] = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
];

// =============================================================================
// Headless Canvas2D Instrumentation & Per-Tile Op Bucketing Harness
// =============================================================================

interface RawOpRecord {
  readonly op: string;
  readonly args: readonly number[];
  readonly style?: string;
  readonly lineWidth?: number;
}

interface SpyCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RawOpRecord[];
  readonly counts: {
    stroke: number;
    fill: number;
    fillRect: number;
    strokeRect: number;
    clearRect: number;
    clip: number;
    save: number;
    restore: number;
    drawImage: number;
  };
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function createSpyCtx(recordOps = true): SpyCtxHandle {
  const counts = {
    stroke: 0,
    fill: 0,
    fillRect: 0,
    strokeRect: 0,
    clearRect: 0,
    clip: 0,
    save: 0,
    restore: 0,
    drawImage: 0,
  };
  const ops: RawOpRecord[] = [];
  let saveDepth = 0;

  interface StateSnap {
    readonly fillStyle: unknown;
    readonly strokeStyle: unknown;
    readonly lineWidth: number;
    readonly tx: number;
    readonly ty: number;
  }
  const stack: StateSnap[] = [];
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let tx = 0;
  let ty = 0;

  const formatStyle = (s: unknown): string => {
    if (typeof s === 'string') return s;
    if (s !== null && typeof s === 'object' && '__gradKey' in s) {
      return String((s as { readonly __gradKey: string }).__gradKey);
    }
    return 'obj';
  };

  const pushOp = (op: string, args: readonly number[], style?: unknown): void => {
    if (!recordOps) return;
    ops.push({
      op,
      args,
      ...(style !== undefined ? { style: formatStyle(style), lineWidth: Math.round(lineWidth * 1000) } : {}),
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
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '600 12px monospace',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      counts.save += 1;
      saveDepth += 1;
      stack.push({ fillStyle, strokeStyle, lineWidth, tx, ty });
      pushOp('save', []);
    },
    restore() {
      counts.restore += 1;
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        tx = prev.tx;
        ty = prev.ty;
      }
      pushOp('restore', []);
    },
    setTransform() {},
    resetTransform() {
      tx = 0;
      ty = 0;
    },
    translate(x: number, y: number) {
      tx += x;
      ty += y;
    },
    scale() {},
    rotate() {},
    clearRect(x: number, y: number, w: number, h: number) {
      counts.clearRect += 1;
      pushOp('clearRect', [
        Math.round((x + tx) * 100),
        Math.round((y + ty) * 100),
        Math.round(w * 100),
        Math.round(h * 100),
      ]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      counts.fillRect += 1;
      pushOp(
        'fillRect',
        [
          Math.round((x + tx) * 100),
          Math.round((y + ty) * 100),
          Math.round(w * 100),
          Math.round(h * 100),
        ],
        fillStyle,
      );
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      counts.strokeRect += 1;
      pushOp(
        'strokeRect',
        [
          Math.round((x + tx) * 100),
          Math.round((y + ty) * 100),
          Math.round(w * 100),
          Math.round(h * 100),
        ],
        strokeStyle,
      );
    },
    beginPath() {
      pushOp('beginPath', []);
    },
    closePath() {
      pushOp('closePath', []);
    },
    moveTo(x: number, y: number) {
      pushOp('moveTo', [Math.round((x + tx) * 100), Math.round((y + ty) * 100)]);
    },
    lineTo(x: number, y: number) {
      pushOp('lineTo', [Math.round((x + tx) * 100), Math.round((y + ty) * 100)]);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      pushOp('qCurve', [
        Math.round((cpx + tx) * 100),
        Math.round((cpy + ty) * 100),
        Math.round((x + tx) * 100),
        Math.round((y + ty) * 100),
      ]);
    },
    bezierCurveTo() {},
    arc(x: number, y: number, r: number, s: number, e: number) {
      pushOp('arc', [
        Math.round((x + tx) * 100),
        Math.round((y + ty) * 100),
        Math.round(r * 100),
        Math.round(s * 100),
        Math.round(e * 100),
      ]);
    },
    ellipse() {},
    rect(x: number, y: number, w: number, h: number) {
      pushOp('rect', [
        Math.round((x + tx) * 100),
        Math.round((y + ty) * 100),
        Math.round(w * 100),
        Math.round(h * 100),
      ]);
    },
    roundRect() {},
    fill() {
      counts.fill += 1;
      pushOp('fill', [], fillStyle);
    },
    stroke() {
      counts.stroke += 1;
      pushOp('stroke', [], strokeStyle);
    },
    clip() {
      counts.clip += 1;
      pushOp('clip', []);
    },
    fillText() {},
    strokeText() {},
    drawImage(_img: unknown, dx: number, dy: number) {
      counts.drawImage += 1;
      pushOp('drawImage', [Math.round(dx * 100), Math.round(dy * 100)]);
    },
    setLineDash() {},
    measureText(text: string): TextMetrics {
      return { width: text.length * 7.2 } as TextMetrics;
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      const stops: string[] = [];
      const grad = {
        __gradKey: `L(${Math.round(x0 * 10)},${Math.round(y0 * 10)},${Math.round(x1 * 10)},${Math.round(y1 * 10)})`,
        addColorStop(offset: number, color: string) {
          stops.push(`${offset}:${color}`);
          grad.__gradKey = `L(${Math.round(x0 * 10)},${Math.round(y0 * 10)},${Math.round(x1 * 10)},${Math.round(y1 * 10)}:${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      const stops: string[] = [];
      const grad = {
        __gradKey: `R(${Math.round(x0)},${Math.round(y0)},${Math.round(r0)},${Math.round(x1)},${Math.round(y1)},${Math.round(r1)})`,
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
    counts,
    getSaveDepth: () => saveDepth,
    reset: () => {
      counts.stroke = 0;
      counts.fill = 0;
      counts.fillRect = 0;
      counts.strokeRect = 0;
      counts.clearRect = 0;
      counts.clip = 0;
      counts.save = 0;
      counts.restore = 0;
      counts.drawImage = 0;
      ops.length = 0;
    },
  };
}

interface FakeCanvasElement {
  width: number;
  height: number;
  readonly ctxHandle: SpyCtxHandle;
  getContext(kind: string): CanvasRenderingContext2D | null;
}

interface InstalledSpyDom {
  readonly createdCanvases: FakeCanvasElement[];
  readonly findStaticDungeonCanvas: (vpW?: number, vpH?: number) => FakeCanvasElement | undefined;
  readonly restore: () => void;
}

function installSpyDom(recordOps = true): InstalledSpyDom {
  const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const createdCanvases: FakeCanvasElement[] = [];

  const fakeDocument = {
    createElement(tag: string) {
      if (tag.toLowerCase() === 'canvas') {
        const ctxHandle = createSpyCtx(recordOps);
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

function uninstallDocumentTemporarily(): () => void {
  const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Reflect.deleteProperty(globalThis, 'document');
  return () => {
    if (prevDocDesc !== undefined) {
      Object.defineProperty(globalThis, 'document', prevDocDesc);
    }
  };
}

function computeStaticViewportLayout(
  dungeon: DungeonRenderView,
  viewportW = VIEWPORT.width,
  viewportH = VIEWPORT.height,
  withOffscreenPad = true,
): {
  readonly tileSize: number;
  readonly drawOriginX: number;
  readonly drawOriginY: number;
} {
  const rawTileSize = Math.floor(
    Math.min((viewportW * 0.72) / dungeon.width, (viewportH * 0.76) / dungeon.height),
  );
  const tileSize = Math.max(48, Math.min(64, rawTileSize));
  const pad = withOffscreenPad ? tileSize * 2 : 0;
  const rawOriginX = Math.round(viewportW * 0.5 - (dungeon.playerX + 0.5) * tileSize);
  const rawOriginY = Math.round(viewportH * 0.5 - (dungeon.playerY + 0.5) * tileSize);
  return {
    tileSize,
    drawOriginX: rawOriginX + pad,
    drawOriginY: rawOriginY + pad,
  };
}

interface RawPathSegment {
  readonly op: string;
  readonly nums: readonly number[];
}

interface TileBucketResult {
  readonly byTile: Map<string, string[]>;
  readonly clippedTiles: Set<string>;
}

/**
 * Buckets recorded Canvas2D draw ops into tile-local signatures keyed by `"gx,gy"`,
 * faithfully tracking single-tile Pass 1 clips and multi-tile incremental dirty clips.
 */
function bucketOpsByTile(
  ops: readonly RawOpRecord[],
  drawOriginX: number,
  drawOriginY: number,
  tileSize: number,
): TileBucketResult {
  const byTile = new Map<string, string[]>();
  const clippedTiles = new Set<string>();
  const scale100 = 100;

  const tileKeyFromPx100 = (px100: number, py100: number): string => {
    const gx = Math.floor((px100 / scale100 - drawOriginX + 1e-4) / tileSize);
    const gy = Math.floor((py100 / scale100 - drawOriginY + 1e-4) / tileSize);
    return `${gx},${gy}`;
  };

  const tileOrigin100 = (key: string): readonly [number, number] => {
    const comma = key.indexOf(',');
    const gx = Number(key.slice(0, comma));
    const gy = Number(key.slice(comma + 1));
    return [
      Math.round((drawOriginX + gx * tileSize) * scale100),
      Math.round((drawOriginY + gy * tileSize) * scale100),
    ];
  };

  const formatSegment = (seg: RawPathSegment, ox: number, oy: number): string => {
    const n = seg.nums;
    if (seg.op === 'moveTo' || seg.op === 'lineTo') {
      return `${seg.op}(${(n[0] ?? 0) - ox},${(n[1] ?? 0) - oy})`;
    }
    if (seg.op === 'arc') {
      return `${seg.op}(${(n[0] ?? 0) - ox},${(n[1] ?? 0) - oy},${n[2] ?? 0},${n[3] ?? 0},${n[4] ?? 0})`;
    }
    if (seg.op === 'qCurve') {
      return `${seg.op}(${(n[0] ?? 0) - ox},${(n[1] ?? 0) - oy},${(n[2] ?? 0) - ox},${(n[3] ?? 0) - oy})`;
    }
    if (seg.op === 'rect') {
      return `${seg.op}(${(n[0] ?? 0) - ox},${(n[1] ?? 0) - oy},${n[2] ?? 0},${n[3] ?? 0})`;
    }
    return `${seg.op}(${n.join(',')})`;
  };

  const pushToTile = (key: string, sig: string): void => {
    let arr = byTile.get(key);
    if (arr === undefined) {
      arr = [];
      byTile.set(key, arr);
    }
    arr.push(sig);
  };

  let curPathStartTile: string | null = null;
  let lastRects: Array<readonly number[]> = [];
  let inPath = false;
  let pathSegs: RawPathSegment[] = [];
  let activeTileClip: string | null = null;
  const clipStack: Array<string | null> = [];

  for (let i = 0; i < ops.length; i += 1) {
    const rec = ops[i];
    if (rec === undefined) continue;
    if (rec.op === 'save') {
      clipStack.push(activeTileClip);
      continue;
    }
    if (rec.op === 'restore') {
      activeTileClip = clipStack.pop() ?? null;
      continue;
    }
    if (rec.op === 'beginPath') {
      inPath = true;
      curPathStartTile = null;
      lastRects = [];
      pathSegs = [];
      continue;
    }
    if (rec.op === 'rect') {
      lastRects.push(rec.args);
      if (inPath) {
        pathSegs.push({ op: 'rect', nums: rec.args });
      }
      continue;
    }
    if (rec.op === 'clip') {
      for (const r of lastRects) {
        const rw = (r[2] ?? 0) / scale100;
        const rh = (r[3] ?? 0) / scale100;
        if (Math.abs(rw - tileSize) < 0.5 && Math.abs(rh - tileSize) < 0.5) {
          clippedTiles.add(tileKeyFromPx100((r[0] ?? 0) + (r[2] ?? 0) * 0.5, (r[1] ?? 0) + (r[3] ?? 0) * 0.5));
        }
      }
      if (lastRects.length === 1) {
        const r = lastRects[0];
        if (r !== undefined) {
          const rw = (r[2] ?? 0) / scale100;
          const rh = (r[3] ?? 0) / scale100;
          if (Math.abs(rw - tileSize) < 0.5 && Math.abs(rh - tileSize) < 0.5) {
            activeTileClip = tileKeyFromPx100(
              (r[0] ?? 0) + (r[2] ?? 0) * 0.5,
              (r[1] ?? 0) + (r[3] ?? 0) * 0.5,
            );
          }
        }
      }
      inPath = false;
      continue;
    }
    if (rec.op === 'moveTo' || rec.op === 'lineTo' || rec.op === 'arc' || rec.op === 'qCurve') {
      if (curPathStartTile === null && rec.args.length >= 2) {
        curPathStartTile = tileKeyFromPx100(rec.args[0] ?? 0, rec.args[1] ?? 0);
      }
      pathSegs.push({ op: rec.op, nums: rec.args });
      continue;
    }
    if (rec.op === 'closePath') {
      pathSegs.push({ op: 'closePath', nums: [] });
      continue;
    }
    if (rec.op === 'fillRect' || rec.op === 'strokeRect') {
      const rx = rec.args[0] ?? 0;
      const ry = rec.args[1] ?? 0;
      const rw = rec.args[2] ?? 0;
      const rh = rec.args[3] ?? 0;
      // Ignore full-canvas / multi-tile abyssBg clears.
      if (rw / scale100 > tileSize * 1.1 || rh / scale100 > tileSize * 1.1) {
        continue;
      }
      const key = activeTileClip ?? tileKeyFromPx100(rx + rw * 0.5, ry + rh * 0.5);
      const [ox, oy] = tileOrigin100(key);
      const lwSuffix = rec.op === 'strokeRect' ? `@lw=${rec.lineWidth ?? 1000}` : '';
      pushToTile(key, `${rec.op}[${rx - ox},${ry - oy},${rw},${rh}|${rec.style ?? ''}${lwSuffix}]`);
      continue;
    }
    if (rec.op === 'fill' || rec.op === 'stroke') {
      const key = activeTileClip ?? curPathStartTile;
      if (key === null) continue;
      const [ox, oy] = tileOrigin100(key);
      const segSig = pathSegs.map((s) => formatSegment(s, ox, oy)).join(';');
      const lwSuffix = rec.op === 'stroke' ? `@lw=${rec.lineWidth ?? 1000}` : '';
      pushToTile(key, `${rec.op}[${segSig}|${rec.style ?? ''}${lwSuffix}]`);
    }
  }

  return { byTile, clippedTiles };
}

/**
 * Records the exact tile-local signature sequence emitted by a standalone
 * `drawSpecialRoomSurroundingInlay` call at `(0, 0, tileSize)`.
 */
function recordStandaloneInlayOps(
  floor: FloorNumber,
  marker: FramedSpecialRoomMarker,
  relDx: number,
  relDy: number,
  tileSize: number = TILE_METRICS.size,
): string[] {
  const spy = createSpyCtx(true);
  const theme = getFloorTheme(floor);
  drawSpecialRoomSurroundingInlay(spy.ctx, theme, marker, relDx, relDy, 0, 0, tileSize);
  expect(spy.getSaveDepth()).toBe(0);
  const bucketed = bucketOpsByTile(spy.ops, 0, 0, tileSize);
  return bucketed.byTile.get('0,0') ?? [];
}

/**
 * Extracts the exact subsequence added to `tileOps` relative to `baseOps`, asserting
 * `baseOps` is a prefix/suffix framing of `added` (i.e., the inlay slots cleanly inside Pass 1).
 */
function extractAddedOps(baseOps: readonly string[], actualOps: readonly string[]): string[] {
  let prefix = 0;
  while (
    prefix < baseOps.length &&
    prefix < actualOps.length &&
    baseOps[prefix] === actualOps[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < baseOps.length - prefix &&
    suffix < actualOps.length - prefix &&
    baseOps[baseOps.length - 1 - suffix] === actualOps[actualOps.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  expect(prefix + suffix).toBe(baseOps.length);
  return actualOps.slice(prefix, actualOps.length - suffix);
}

// =============================================================================
// Synthetic Dungeon Builders
// =============================================================================

type CellOverride = Partial<Omit<DungeonRenderCell, 'x' | 'y'>>;

function buildRoomDungeon(
  width: number,
  height: number,
  floor: FloorNumber,
  playerX: number,
  playerY: number,
  override?: (x: number, y: number) => CellOverride | undefined,
): DungeonRenderView {
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const border = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const ov = override !== undefined ? override(x, y) : undefined;
      cells.push({
        x,
        y,
        walkable: ov?.walkable ?? !border,
        fog: ov?.fog ?? 'visible',
        marker: ov?.marker ?? 'none',
        hasLantern: ov?.hasLantern ?? false,
        ...(ov !== undefined && 'isCorridor' in ov
          ? ov.isCorridor !== undefined
            ? { isCorridor: ov.isCorridor }
            : {}
          : !border
            ? { isCorridor: false }
            : {}),
      });
    }
  }
  return {
    floor,
    width,
    height,
    playerX,
    playerY,
    cells,
  };
}

/**
 * Renders `v0` -> `v1` incrementally on a single static offscreen canvas, composites the
 * patched tile buckets over the initial tile buckets, and asserts 100% bit-for-bit equality
 * against a fresh cold full redraw of `v1`.
 */
function assertIncrementalMatchesCold(
  v0: DungeonRenderView,
  v1: DungeonRenderView,
  label: string,
): {
  readonly patchedTiles: Set<string>;
  readonly patchClearRects: number;
  readonly coldByTile: Map<string, string[]>;
} {
  disposeTileCaches();
  const domInc = installSpyDom(true);
  let patchedTiles = new Set<string>();
  let patchClearRects = 0;
  let compositeByTile = new Map<string, string[]>();

  try {
    const mainSpy = createSpyCtx(false);
    drawDungeonViewport(mainSpy.ctx, v0, VIEWPORT.width, VIEWPORT.height, 0.1);
    const staticCanvas = domInc.findStaticDungeonCanvas();
    expect(staticCanvas, `${label}: static offscreen canvas must be created`).toBeDefined();
    if (staticCanvas === undefined) {
      throw new Error('staticCanvas missing');
    }
    const layout0 = computeStaticViewportLayout(v0);
    const initial = bucketOpsByTile(
      staticCanvas.ctxHandle.ops,
      layout0.drawOriginX,
      layout0.drawOriginY,
      layout0.tileSize,
    );
    compositeByTile = new Map(initial.byTile);

    const prevCanvasCount = domInc.createdCanvases.length;
    staticCanvas.ctxHandle.reset();

    drawDungeonViewport(mainSpy.ctx, v1, VIEWPORT.width, VIEWPORT.height, 0.2);
    expect(staticCanvas.ctxHandle.getSaveDepth(), `${label}: balanced save/restore`).toBe(0);
    expect(domInc.createdCanvases.length, `${label}: must reuse existing static canvas`).toBe(
      prevCanvasCount,
    );

    patchClearRects = staticCanvas.ctxHandle.counts.clearRect;
    const layout1 = computeStaticViewportLayout(v1);
    const patch = bucketOpsByTile(
      staticCanvas.ctxHandle.ops,
      layout1.drawOriginX,
      layout1.drawOriginY,
      layout1.tileSize,
    );
    patchedTiles = patch.clippedTiles;

    for (const key of patch.clippedTiles) {
      const updated = patch.byTile.get(key);
      if (updated === undefined || updated.length === 0) {
        compositeByTile.delete(key);
      } else {
        compositeByTile.set(key, updated);
      }
    }
  } finally {
    domInc.restore();
  }

  // Fresh cold full rebuild of v1.
  disposeTileCaches();
  const domCold = installSpyDom(true);
  let coldByTile = new Map<string, string[]>();
  try {
    const mainSpy = createSpyCtx(false);
    drawDungeonViewport(mainSpy.ctx, v1, VIEWPORT.width, VIEWPORT.height, 0.2);
    const coldCanvas = domCold.findStaticDungeonCanvas();
    expect(coldCanvas, `${label}: cold static canvas must be created`).toBeDefined();
    if (coldCanvas === undefined) {
      throw new Error('coldCanvas missing');
    }
    const layout1 = computeStaticViewportLayout(v1);
    coldByTile = bucketOpsByTile(
      coldCanvas.ctxHandle.ops,
      layout1.drawOriginX,
      layout1.drawOriginY,
      layout1.tileSize,
    ).byTile;
  } finally {
    domCold.restore();
  }

  const allKeys = new Set<string>([...compositeByTile.keys(), ...coldByTile.keys()]);
  for (const key of allKeys) {
    expect(
      compositeByTile.get(key),
      `${label}: tile (${key}) incremental patch diverged from cold rebuild`,
    ).toEqual(coldByTile.get(key));
  }

  return { patchedTiles, patchClearRects, coldByTile };
}

let activeDom: InstalledSpyDom | null = null;

afterEach(() => {
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
  disposeTileCaches();
});

// =============================================================================
// 1. All 6 Special Rooms x All 5 Floors + Zero Steady-State Rebakes + Exclusions
// =============================================================================

describe('1. All 6 framed special rooms x all 5 floors in drawDungeonViewport', () => {
  it('bakes all 8 surrounding architectural inlays into StaticDungeonCache across all 5F x 6 rooms with 0 steady-state rebakes across Frames 2..5', () => {
    const w = 9;
    const h = 7;
    const cx = 4;
    const cy = 3;

    for (const floor of ALL_FLOORS) {
      // Baseline dungeon with marker='none' at center.
      disposeTileCaches();
      activeDom = installSpyDom(true);
      const baseMain = createSpyCtx(false);
      const baseView = buildRoomDungeon(w, h, floor, 2, 2);
      drawDungeonViewport(baseMain.ctx, baseView, VIEWPORT.width, VIEWPORT.height, 0.1);
      const baseStatic = activeDom.findStaticDungeonCanvas();
      expect(baseStatic).toBeDefined();
      if (baseStatic === undefined) throw new Error('missing base static canvas');
      const layout = computeStaticViewportLayout(baseView);
      const baseBuckets = bucketOpsByTile(
        baseStatic.ctxHandle.ops,
        layout.drawOriginX,
        layout.drawOriginY,
        layout.tileSize,
      ).byTile;
      activeDom.restore();
      activeDom = null;

      for (const marker of ALL_FRAMED_MARKERS) {
        disposeTileCaches();
        activeDom = installSpyDom(true);
        const mainSpy = createSpyCtx(false);
        const view = buildRoomDungeon(w, h, floor, 2, 2, (x, y) =>
          x === cx && y === cy ? { marker } : undefined,
        );

        // Frame 1: cold bake into StaticDungeonCache.
        drawDungeonViewport(mainSpy.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.1);
        const staticCanvas = activeDom.findStaticDungeonCanvas();
        expect(staticCanvas).toBeDefined();
        if (staticCanvas === undefined) throw new Error('missing static canvas');
        expect(staticCanvas.ctxHandle.getSaveDepth()).toBe(0);
        expect(mainSpy.getSaveDepth()).toBe(0);

        const actualBuckets = bucketOpsByTile(
          staticCanvas.ctxHandle.ops,
          layout.drawOriginX,
          layout.drawOriginY,
          layout.tileSize,
        ).byTile;

        // Every one of the 8 surrounding room floor tiles must emit the exact standalone inlay ops.
        for (const [relDx, relDy] of SURROUNDING_OFFSETS) {
          const key = `${cx + relDx},${cy + relDy}`;
          const expectedInlayOps = recordStandaloneInlayOps(floor, marker, relDx, relDy, layout.tileSize);
          expect(expectedInlayOps.length, `F${floor} ${marker} (${relDx},${relDy})`).toBeGreaterThan(0);

          const baseTileOps = baseBuckets.get(key) ?? [];
          const actualTileOps = actualBuckets.get(key) ?? [];
          const addedOps = extractAddedOps(baseTileOps, actualTileOps);
          expect(
            addedOps,
            `F${floor} ${marker} tile (${key}) rel=(${relDx},${relDy}) inlay mismatch`,
          ).toEqual(expectedInlayOps);
        }

        // Non-adjacent floor tiles (distance >= 2) and all border walls must stay bit-for-bit identical.
        for (let y = 0; y < h; y += 1) {
          for (let x = 0; x < w; x += 1) {
            if (Math.abs(x - cx) <= 1 && Math.abs(y - cy) <= 1) continue;
            const key = `${x},${y}`;
            expect(actualBuckets.get(key), `F${floor} ${marker} non-neighbor (${key})`).toEqual(
              baseBuckets.get(key),
            );
          }
        }

        // Frames 2..5: steady-state zero static rebakes (same ref AND cloned ref).
        staticCanvas.ctxHandle.reset();
        const clonedView: DungeonRenderView = {
          ...view,
          cells: view.cells.map((c) => ({ ...c })),
        };
        const steadyViews: readonly DungeonRenderView[] = [view, view, clonedView, view];
        for (let f = 0; f < steadyViews.length; f += 1) {
          const sv = steadyViews[f];
          if (sv === undefined) continue;
          drawDungeonViewport(mainSpy.ctx, sv, VIEWPORT.width, VIEWPORT.height, 0.4 + f * 0.35);
          expect(staticCanvas.ctxHandle.ops.length, `F${floor} ${marker} frame ${f + 2} zero static ops`).toBe(
            0,
          );
          expect(staticCanvas.ctxHandle.counts.stroke).toBe(0);
          expect(staticCanvas.ctxHandle.counts.fill).toBe(0);
          expect(staticCanvas.ctxHandle.counts.fillRect).toBe(0);
        }

        activeDom.restore();
        activeDom = null;
      }
    }
  });

  it('emits 0 inlays on explicit corridor tiles, inferred corridor doorways, marked tiles, wall tiles, non-framed markers, and tileSize < 16', () => {
    const floor: FloorNumber = 2;
    const w = 11;
    const h = 9;
    const cx = 5;
    const cy = 4;

    // 1) Explicit corridor (5,3), implicit horizontal corridor doorway (6,4) flanked by walls at (6,3)&(6,5),
    //    implicit vertical corridor doorway (4,6) flanked by walls at (3,6)&(5,6) adjacent to a south vault at (4,5),
    //    marked tile (4,4) with 'trap', wall tile (5,5), and unmarked room floor (4,3) (control).
    const makeExclusionView = (centerMarker: RoomMarker): DungeonRenderView =>
      buildRoomDungeon(w, h, floor, 2, 2, (x, y) => {
        if (x === cx && y === cy) return { marker: centerMarker, isCorridor: false };
        if (x === 5 && y === 3) return { isCorridor: true }; // explicit corridor N of center
        if (x === 6 && y === 3) return { walkable: false }; // N wall of horizontal doorway
        if (x === 6 && y === 5) return { walkable: false }; // S wall of horizontal doorway
        if (x === 6 && y === 4) return { isCorridor: undefined }; // implicit horizontal corridor E of center
        if (x === 7 && y === 3) return { walkable: false }; // extend doorway walls so not isolated pillar
        if (x === 7 && y === 5) return { walkable: false };
        if (x === 4 && y === 4) return { marker: 'trap', isCorridor: false }; // own marker W of center
        if (x === 5 && y === 5) return { walkable: false }; // wall S of center
        return undefined;
      });

    // Vertical inferred corridor doorway at (4,5) flanked by walls at (3,5)/(5,5) and (3,6)/(5,6),
    // directly south of a visible 'vault' at (4,4).
    const makeVerticalDoorwayView = (centerMarker: RoomMarker): DungeonRenderView =>
      buildRoomDungeon(w, h, floor, 2, 2, (x, y) => {
        if (x === 4 && y === 4) return { marker: centerMarker, isCorridor: false };
        if (x === 3 && y === 5) return { walkable: false };
        if (x === 5 && y === 5) return { walkable: false };
        if (x === 3 && y === 6) return { walkable: false };
        if (x === 5 && y === 6) return { walkable: false };
        if (x === 4 && y === 5) return { isCorridor: undefined };
        return undefined;
      });

    const renderStaticBuckets = (v: DungeonRenderView): Map<string, string[]> => {
      disposeTileCaches();
      const dom = installSpyDom(true);
      try {
        const mainSpy = createSpyCtx(false);
        drawDungeonViewport(mainSpy.ctx, v, VIEWPORT.width, VIEWPORT.height, 0.1);
        const sc = dom.findStaticDungeonCanvas();
        if (sc === undefined) throw new Error('missing static canvas');
        const layout = computeStaticViewportLayout(v);
        return bucketOpsByTile(
          sc.ctxHandle.ops,
          layout.drawOriginX,
          layout.drawOriginY,
          layout.tileSize,
        ).byTile;
      } finally {
        dom.restore();
      }
    };

    const base = renderStaticBuckets(makeExclusionView('none'));
    const boss = renderStaticBuckets(makeExclusionView('boss'));

    // Excluded tiles must stay bit-for-bit identical to baseline.
    expect(boss.get('5,3'), 'explicit isCorridor:true must emit 0 inlays').toEqual(base.get('5,3'));
    expect(boss.get('6,4'), 'inferred horizontal corridorAxis must emit 0 inlays').toEqual(base.get('6,4'));
    expect(boss.get('4,4'), 'tile with own marker must emit 0 inlays').toEqual(base.get('4,4'));
    expect(boss.get('5,5'), 'wall tile must emit 0 inlays').toEqual(base.get('5,5'));

    const vDoorBase = renderStaticBuckets(makeVerticalDoorwayView('none'));
    const vDoorVault = renderStaticBuckets(makeVerticalDoorwayView('vault'));
    expect(vDoorVault.get('4,5'), 'inferred vertical corridorAxis must emit 0 inlays').toEqual(
      vDoorBase.get('4,5'),
    );

    // Control tile (4,3) (unmarked room floor NW of boss, connected via (4,4) walkable) must emit inlay.
    const exclusionLayout = computeStaticViewportLayout(makeExclusionView('boss'));
    const expectedControl = recordStandaloneInlayOps(floor, 'boss', -1, -1, exclusionLayout.tileSize);
    expect(extractAddedOps(base.get('4,3') ?? [], boss.get('4,3') ?? [])).toEqual(expectedControl);

    // Incremental corridor doorway open/close next to visible vault matches cold rebuild bit-for-bit.
    const vDoorClosed = makeVerticalDoorwayView('vault');
    const vDoorOpened = buildRoomDungeon(w, h, floor, 2, 2, (x, y) => {
      if (x === 4 && y === 4) return { marker: 'vault', isCorridor: false };
      if (x === 5 && y === 5) return { walkable: false };
      if (x === 3 && y === 6) return { walkable: false };
      if (x === 5 && y === 6) return { walkable: false };
      if (x === 4 && y === 5) return { isCorridor: undefined };
      return undefined;
    });
    assertIncrementalMatchesCold(vDoorClosed, vDoorOpened, 'open vertical corridor wall next to vault');
    assertIncrementalMatchesCold(vDoorOpened, vDoorClosed, 'close vertical corridor wall next to vault');

    // 2) Non-framed markers emit 0 surrounding inlays across all 8 neighbors.
    const plainRoomBase = renderStaticBuckets(buildRoomDungeon(7, 7, 3, 1, 1));
    for (const nonFramed of NON_FRAMED_MARKERS) {
      const nonFramedBuckets = renderStaticBuckets(
        buildRoomDungeon(7, 7, 3, 1, 1, (x, y) =>
          x === 3 && y === 3 ? { marker: nonFramed } : undefined,
        ),
      );
      for (const [relDx, relDy] of SURROUNDING_OFFSETS) {
        const key = `${3 + relDx},${3 + relDy}`;
        expect(
          nonFramedBuckets.get(key),
          `non-framed marker '${nonFramed}' must emit 0 inlays at (${key})`,
        ).toEqual(plainRoomBase.get(key));
      }
    }

    // 3) LOD gate: tileSize = 15 (< 16) emits 0 surrounding inlays in drawStaticDungeonPass.
    const smallViewNone = buildRoomDungeon(5, 5, 1, 1, 1);
    const smallViewVault = buildRoomDungeon(5, 5, 1, 1, 1, (x, y) =>
      x === 2 && y === 2 ? { marker: 'vault' } : undefined,
    );
    const spyNone15 = createSpyCtx(true);
    const spyVault15 = createSpyCtx(true);
    drawStaticDungeonPass(spyNone15.ctx, smallViewNone.cells, smallViewNone.cells, 5, 5, null, 0, 0, 15, 1);
    drawStaticDungeonPass(
      spyVault15.ctx,
      smallViewVault.cells,
      smallViewVault.cells,
      5,
      5,
      null,
      0,
      0,
      15,
      1,
    );
    const bNone15 = bucketOpsByTile(spyNone15.ops, 0, 0, 15).byTile;
    const bVault15 = bucketOpsByTile(spyVault15.ops, 0, 0, 15).byTile;
    for (const [relDx, relDy] of SURROUNDING_OFFSETS) {
      const key = `${2 + relDx},${2 + relDy}`;
      expect(bVault15.get(key), `tileSize=15 LOD gate at (${key})`).toEqual(bNone15.get(key));
    }
  });
});

// =============================================================================
// 2. Strict FoW Isolation & Reveal Incremental Patch Parity
// =============================================================================

describe('2. Strict FoW isolation & hidden->visible incremental reveal parity', () => {
  it('emits 0 surrounding inlays from hidden special rooms and 0 leakage through hidden corner connectors', () => {
    const w = 9;
    const h = 7;
    const cx = 4;
    const cy = 3;

    const renderBuckets = (v: DungeonRenderView): Map<string, string[]> => {
      disposeTileCaches();
      const dom = installSpyDom(true);
      try {
        const mainSpy = createSpyCtx(false);
        drawDungeonViewport(mainSpy.ctx, v, VIEWPORT.width, VIEWPORT.height, 0.1);
        const sc = dom.findStaticDungeonCanvas();
        if (sc === undefined) throw new Error('missing static canvas');
        const layout = computeStaticViewportLayout(v);
        return bucketOpsByTile(
          sc.ctxHandle.ops,
          layout.drawOriginX,
          layout.drawOriginY,
          layout.tileSize,
        ).byTile;
      } finally {
        dom.restore();
      }
    };

    const baselineHiddenCenter = renderBuckets(
      buildRoomDungeon(w, h, 4, 2, 2, (x, y) =>
        x === cx && y === cy ? { fog: 'hidden', marker: 'none' } : undefined,
      ),
    );

    for (const marker of ALL_FRAMED_MARKERS) {
      const hiddenSpecial = renderBuckets(
        buildRoomDungeon(w, h, 4, 2, 2, (x, y) =>
          x === cx && y === cy ? { fog: 'hidden', marker } : undefined,
        ),
      );
      for (const [relDx, relDy] of SURROUNDING_OFFSETS) {
        const key = `${cx + relDx},${cy + relDy}`;
        expect(
          hiddenSpecial.get(key),
          `hidden '${marker}' leaked inlay onto visible tile (${key})`,
        ).toEqual(baselineHiddenCenter.get(key));
      }
    }

    // Hidden diagonal corner connectors: visible floor (3,2) + visible vault (4,3),
    // shared orthogonal tiles (4,2) and (3,3) both 'hidden' (walkable:true vs walkable:false).
    const hiddenOrthoNone = renderBuckets(
      buildRoomDungeon(w, h, 1, 2, 2, (x, y) => {
        if (x === 4 && y === 2) return { fog: 'hidden', walkable: false };
        if (x === 3 && y === 3) return { fog: 'hidden', walkable: false };
        return undefined;
      }),
    );
    const hiddenOrthoWalkableVault = renderBuckets(
      buildRoomDungeon(w, h, 1, 2, 2, (x, y) => {
        if (x === 4 && y === 3) return { fog: 'visible', marker: 'vault' };
        if (x === 4 && y === 2) return { fog: 'hidden', walkable: true };
        if (x === 3 && y === 3) return { fog: 'hidden', walkable: true };
        return undefined;
      }),
    );
    expect(
      hiddenOrthoWalkableVault.get('3,2'),
      'diagonal tile must not leak walkability of hidden orthogonal neighbors',
    ).toEqual(hiddenOrthoNone.get('3,2'));
  });

  it('revealing hidden special rooms (all 6) and hidden corner connectors patches all affected neighbors bit-for-bit vs cold rebuild', () => {
    const w = 13;
    const h = 11;
    const cx = 6;
    const cy = 5;

    for (const marker of ALL_FRAMED_MARKERS) {
      const vHidden = buildRoomDungeon(w, h, 5, 6, 5, (x, y) =>
        x === cx && y === cy ? { fog: 'hidden', marker } : undefined,
      );
      const vVisible = buildRoomDungeon(w, h, 5, 6, 5, (x, y) =>
        x === cx && y === cy ? { fog: 'visible', marker } : undefined,
      );

      const { patchedTiles, patchClearRects } = assertIncrementalMatchesCold(
        vHidden,
        vVisible,
        `reveal hidden->visible (${marker})`,
      );
      expect(patchClearRects).toBeGreaterThan(0);
      // All 8 surrounding tiles + center must have been dirtied and patched.
      for (const [relDx, relDy] of SURROUNDING_OFFSETS) {
        expect(patchedTiles.has(`${cx + relDx},${cy + relDy}`)).toBe(true);
      }
      expect(patchedTiles.size).toBeLessThan(w * h * 0.35);
    }

    // Revealing a hidden orthogonal corner connector (6,4) unlocks diagonal corner (5,4) for visible vault at (6,5).
    const vConnHidden = buildRoomDungeon(w, h, 3, 6, 5, (x, y) => {
      if (x === 6 && y === 5) return { fog: 'visible', marker: 'vault' };
      if (x === 6 && y === 4) return { fog: 'hidden', walkable: true };
      if (x === 5 && y === 5) return { fog: 'visible', walkable: false };
      return undefined;
    });
    const vConnVisible = buildRoomDungeon(w, h, 3, 6, 5, (x, y) => {
      if (x === 6 && y === 5) return { fog: 'visible', marker: 'vault' };
      if (x === 6 && y === 4) return { fog: 'visible', walkable: true };
      if (x === 5 && y === 5) return { fog: 'visible', walkable: false };
      return undefined;
    });
    const res = assertIncrementalMatchesCold(vConnHidden, vConnVisible, 'reveal corner connector');
    expect(res.patchedTiles.has('5,4')).toBe(true);
  });
});

// =============================================================================
// 3. Diagonal Wall-Corner Isolation & Wall-Toggle Incremental Parity
// =============================================================================

describe('3. Diagonal wall-corner isolation', () => {
  it('blocks diagonal corner inlays across two solid orthogonal walls, allows L-corner opening, and matches cold rebuild across wall toggles', () => {
    const w = 11;
    const h = 9;
    // Target diagonal floor tile at (4,3), special room at (5,4), shared orthogonal cells (5,3) & (4,4).
    const makeCornerView = (
      marker: RoomMarker,
      orthoNorthEastWalkable: boolean,
      orthoSouthWestWalkable: boolean,
    ): DungeonRenderView =>
      buildRoomDungeon(w, h, 1, 5, 4, (x, y) => {
        if (x === 5 && y === 4) return { marker, isCorridor: false };
        if (x === 5 && y === 3) return { walkable: orthoNorthEastWalkable, isCorridor: false };
        if (x === 4 && y === 4) return { walkable: orthoSouthWestWalkable, isCorridor: false };
        return undefined;
      });

    const renderTile = (v: DungeonRenderView, key: string): string[] => {
      disposeTileCaches();
      const dom = installSpyDom(true);
      try {
        const mainSpy = createSpyCtx(false);
        drawDungeonViewport(mainSpy.ctx, v, VIEWPORT.width, VIEWPORT.height, 0.1);
        const sc = dom.findStaticDungeonCanvas();
        if (sc === undefined) throw new Error('missing static canvas');
        const layout = computeStaticViewportLayout(v);
        return (
          bucketOpsByTile(
            sc.ctxHandle.ops,
            layout.drawOriginX,
            layout.drawOriginY,
            layout.tileSize,
          ).byTile.get(key) ?? []
        );
      } finally {
        dom.restore();
      }
    };

    const closedBase = renderTile(makeCornerView('none', false, false), '4,3');
    for (const marker of ['vault', 'boss', 'altar'] as const) {
      const closedSpecial = renderTile(makeCornerView(marker, false, false), '4,3');
      expect(
        closedSpecial,
        `diagonal corner across two solid walls must emit 0 inlay ops for '${marker}'`,
      ).toEqual(closedBase);
    }

    // Opening one orthogonal wall ((5,3) walkable:true) allows the diagonal corner inlay.
    const openBase = renderTile(makeCornerView('none', true, false), '4,3');
    const openVault = renderTile(makeCornerView('vault', true, false), '4,3');
    const cornerLayout = computeStaticViewportLayout(makeCornerView('vault', true, false));
    const expectedCornerInlay = recordStandaloneInlayOps(1, 'vault', -1, -1, cornerLayout.tileSize);
    expect(extractAddedOps(openBase, openVault)).toEqual(expectedCornerInlay);

    // Incremental wall open (false -> true) and close (true -> false) match cold rebuilds bit-for-bit.
    assertIncrementalMatchesCold(
      makeCornerView('vault', false, false),
      makeCornerView('vault', true, false),
      'open shared orthogonal corner wall',
    );
    assertIncrementalMatchesCold(
      makeCornerView('vault', true, false),
      makeCornerView('vault', false, false),
      'close shared orthogonal corner wall',
    );
  });
});

// =============================================================================
// 4. Marker Claim/Clear, Swap, Hide & Sparse Incremental Dirty Patch Parity
// =============================================================================

describe('4. Marker claim/clear, swap, hide & sparse incremental dirty patch parity', () => {
  it('cleanly clears all 8 surrounding inlays when claiming any of the 6 framed markers, swapping markers, hiding, or removing sparse cells', () => {
    const w = 13;
    const h = 11;
    const cx = 6;
    const cy = 5;

    for (const marker of ALL_FRAMED_MARKERS) {
      const vActive = buildRoomDungeon(w, h, 2, 6, 5, (x, y) =>
        x === cx && y === cy ? { marker } : undefined,
      );
      const vCleared = buildRoomDungeon(w, h, 2, 6, 5, (x, y) =>
        x === cx && y === cy ? { marker: 'none' } : undefined,
      );

      const { patchedTiles, patchClearRects } = assertIncrementalMatchesCold(
        vActive,
        vCleared,
        `claim ${marker} -> none`,
      );
      expect(patchClearRects).toBeGreaterThan(0);
      for (const [relDx, relDy] of SURROUNDING_OFFSETS) {
        expect(patchedTiles.has(`${cx + relDx},${cy + relDy}`)).toBe(true);
      }
      expect(patchedTiles.size).toBeLessThan(w * h * 0.35);
    }

    // Framed marker swap (relic -> boss, then boss -> sanctuary).
    const vRelic = buildRoomDungeon(w, h, 3, 6, 5, (x, y) =>
      x === cx && y === cy ? { marker: 'relic' } : undefined,
    );
    const vBoss = buildRoomDungeon(w, h, 3, 6, 5, (x, y) =>
      x === cx && y === cy ? { marker: 'boss' } : undefined,
    );
    const vSanctuary = buildRoomDungeon(w, h, 3, 6, 5, (x, y) =>
      x === cx && y === cy ? { marker: 'sanctuary' } : undefined,
    );
    assertIncrementalMatchesCold(vRelic, vBoss, 'swap relic -> boss');
    assertIncrementalMatchesCold(vBoss, vSanctuary, 'swap boss -> sanctuary');

    // Rollback hide (visible vault -> hidden vault), visible <-> explored vault, and wall <-> floor vault.
    const vVaultVis = buildRoomDungeon(w, h, 4, 6, 5, (x, y) =>
      x === cx && y === cy ? { fog: 'visible', marker: 'vault' } : undefined,
    );
    const vVaultExp = buildRoomDungeon(w, h, 4, 6, 5, (x, y) =>
      x === cx && y === cy ? { fog: 'explored', marker: 'vault' } : undefined,
    );
    const vVaultHid = buildRoomDungeon(w, h, 4, 6, 5, (x, y) =>
      x === cx && y === cy ? { fog: 'hidden', marker: 'vault' } : undefined,
    );
    const vVaultWall = buildRoomDungeon(w, h, 4, 6, 5, (x, y) =>
      x === cx && y === cy ? { walkable: false, fog: 'visible', marker: 'vault' } : undefined,
    );
    assertIncrementalMatchesCold(vVaultVis, vVaultHid, 'rollback visible -> hidden vault');
    assertIncrementalMatchesCold(vVaultVis, vVaultExp, 'visible -> explored vault');
    assertIncrementalMatchesCold(vVaultExp, vVaultHid, 'explored -> hidden vault');
    assertIncrementalMatchesCold(vVaultHid, vVaultExp, 'hidden -> explored vault');
    assertIncrementalMatchesCold(vVaultVis, vVaultWall, 'walkable -> wall vault');
    assertIncrementalMatchesCold(vVaultWall, vVaultVis, 'wall -> walkable vault');

    // Sparse dungeon present <-> absent framed special room cell.
    const vSparsePresent = buildRoomDungeon(w, h, 1, 6, 5, (x, y) =>
      x === cx && y === cy ? { marker: 'altar' } : undefined,
    );
    const vSparseAbsent: DungeonRenderView = {
      ...vSparsePresent,
      cells: vSparsePresent.cells.filter((c) => !(c.x === cx && c.y === cy)),
    };
    assertIncrementalMatchesCold(vSparsePresent, vSparseAbsent, 'sparse altar present -> absent');
    assertIncrementalMatchesCold(vSparseAbsent, vSparsePresent, 'sparse altar absent -> present');
  });

  it('preserves exact surrounding inlays when scrolling a framed special room across the 2-tile static buffer boundary', () => {
    const w = 30;
    const h = 14;
    const vaultX = 21;
    const vaultY = 7;
    const baseDungeon = buildRoomDungeon(w, h, 3, 4, 7, (x, y) =>
      x === vaultX && y === vaultY ? { marker: 'vault' } : undefined,
    );
    const layout = computeStaticViewportLayout(baseDungeon);

    disposeTileCaches();
    const domScroll = installSpyDom(true);
    try {
      const mainSpy = createSpyCtx(false);
      // Frame 1 at cameraX=4 covers up to gx=19 in the static buffer; jumping to cameraX=7
      // shifts the buffer by -3 tiles (streak resets to 0) and exposes gx=20..22 around vaultX=21.
      drawDungeonViewport(mainSpy.ctx, baseDungeon, VIEWPORT.width, VIEWPORT.height, 0.1, {
        cameraX: 4,
        cameraY: 7,
      });
      const sc = domScroll.findStaticDungeonCanvas();
      expect(sc).toBeDefined();
      if (sc === undefined) throw new Error('missing scroll static canvas');
      const prevCanvasCount = domScroll.createdCanvases.length;

      sc.ctxHandle.reset();
      drawDungeonViewport(mainSpy.ctx, baseDungeon, VIEWPORT.width, VIEWPORT.height, 0.2, {
        cameraX: 7,
        cameraY: 7,
      });
      expect(domScroll.createdCanvases.length).toBe(prevCanvasCount);
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);
      expect(sc.ctxHandle.counts.drawImage).toBeGreaterThan(0);

      // Extract the newly exposed surrounding tiles painted during the scroll shift.
      const pad = layout.tileSize * 2;
      const scrollOriginX = Math.round(VIEWPORT.width * 0.5 - (7 + 0.5) * layout.tileSize) + pad;
      const scrollOriginY = Math.round(VIEWPORT.height * 0.5 - (7 + 0.5) * layout.tileSize) + pad;
      const scrolledBuckets = bucketOpsByTile(
        sc.ctxHandle.ops,
        scrollOriginX,
        scrollOriginY,
        layout.tileSize,
      ).byTile;

      // Compare against a fresh cold draw at cameraX=7.
      const spyCold = createSpyCtx(true);
      drawStaticDungeonPass(
        spyCold.ctx,
        baseDungeon.cells,
        baseDungeon.cells,
        w,
        h,
        null,
        scrollOriginX,
        scrollOriginY,
        layout.tileSize,
        3,
      );
      const coldBuckets = bucketOpsByTile(
        spyCold.ops,
        scrollOriginX,
        scrollOriginY,
        layout.tileSize,
      ).byTile;

      // All 8 scrolled-in surrounding tiles around (vaultX, vaultY) must match cold rebuild bit-for-bit.
      let checkedScrolledSurrounding = 0;
      for (const [relDx, relDy] of SURROUNDING_OFFSETS) {
        const key = `${vaultX + relDx},${vaultY + relDy}`;
        const scrolledTile = scrolledBuckets.get(key);
        if (scrolledTile !== undefined && scrolledTile.length > 0) {
          expect(scrolledTile, `scroll-shift tile (${key}) parity`).toEqual(coldBuckets.get(key));
          checkedScrolledSurrounding += 1;
        }
      }
      expect(checkedScrolledSurrounding).toBe(8);
    } finally {
      domScroll.restore();
    }
  });
});

// =============================================================================
// 5. Explored Fog Veil Parity, Double-Marker Priority & 5-Path Render Parity
// =============================================================================

describe('5. Explored fog veil parity, double-marker priority & lookup/direct pass parity', () => {
  it('renders surrounding inlays strictly beneath Pass 1 EXPLORED_FLOOR_FOG_ALPHA (0.50) veil on explored tiles and keeps standalone drawDungeonTile untouched', () => {
    const w = 7;
    const h = 7;
    const cx = 3;
    const cy = 3;

    for (const floor of ALL_FLOORS) {
      const theme = getFloorTheme(floor);

      for (const centerFog of ['visible', 'explored'] as const satisfies readonly FogState[]) {
        disposeTileCaches();
        const dom = installSpyDom(true);
        try {
          const mainSpy = createSpyCtx(false);
          const view = buildRoomDungeon(w, h, floor, 1, 1, (x, y) => {
            if (x === cx && y === cy) return { fog: centerFog, marker: 'vault' };
            if (x === cx && y === cy - 1) return { fog: 'explored', marker: 'none' };
            return undefined;
          });
          drawDungeonViewport(mainSpy.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.1);
          const sc = dom.findStaticDungeonCanvas();
          if (sc === undefined) throw new Error('missing static canvas');
          const layout = computeStaticViewportLayout(view);
          const expectedVeilSig = `fillRect[0,0,${layout.tileSize * 100},${layout.tileSize * 100}|${withAlpha(theme.palette.abyssBg, EXPLORED_FLOOR_FOG_ALPHA)}]`;
          const tileOps =
            bucketOpsByTile(
              sc.ctxHandle.ops,
              layout.drawOriginX,
              layout.drawOriginY,
              layout.tileSize,
            ).byTile.get(`${cx},${cy - 1}`) ?? [];

          const inlayOps = recordStandaloneInlayOps(floor, 'vault', 0, -1, layout.tileSize);
          expect(inlayOps.length).toBeGreaterThan(0);

          const veilIdx = tileOps.indexOf(expectedVeilSig);
          expect(veilIdx, `F${floor} (${centerFog}) explored fog veil must exist`).toBeGreaterThan(0);

          // Every single inlay op must appear strictly BEFORE the explored fog veil fillRect.
          let cursor = 0;
          for (const op of inlayOps) {
            const found = tileOps.indexOf(op, cursor);
            expect(found, `F${floor} (${centerFog}) inlay op must exist before fog veil`).toBeGreaterThanOrEqual(0);
            expect(found, `F${floor} (${centerFog}) inlay op must precede fog veil`).toBeLessThan(veilIdx);
            cursor = found + 1;
          }
        } finally {
          dom.restore();
        }
      }

      // Standalone drawDungeonTile on an unmarked floor tile remains 100% untouched (0 inlay ops).
      const spyDirect = createSpyCtx(true);
      drawDungeonTile(
        spyDirect.ctx,
        {
          floor,
          gridX: cx,
          gridY: cy - 1,
          walkable: true,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
        },
        0,
        0,
        TILE_METRICS.size,
        0,
      );
      const standaloneOps = bucketOpsByTile(spyDirect.ops, 0, 0, TILE_METRICS.size).byTile.get('0,0') ?? [];
      const vaultNorthInlay = recordStandaloneInlayOps(floor, 'vault', 0, -1, TILE_METRICS.size);
      // Confirm the standalone tile does NOT contain the full surrounding inlay subsequence.
      let matched = 0;
      for (const op of standaloneOps) {
        if (op === vaultNorthInlay[matched]) {
          matched += 1;
          if (matched === vaultNorthInlay.length) break;
        }
      }
      expect(matched).toBeLessThan(vaultNorthInlay.length);
    }
  });

  it('enforces <= 1 inlay per shared tile with deterministic priority (cardinal > diagonal, boss > elite > vault > altar > sanctuary > relic, ascending (nb.y, nb.x))', () => {
    const floor: FloorNumber = 1;
    const w = 9;
    const h = 9;
    const tx = 4;
    const ty = 4;

    const renderCenterTile = (
      markers: ReadonlyArray<readonly [number, number, FramedSpecialRoomMarker]>,
    ): string[] => {
      const v = buildRoomDungeon(w, h, floor, 2, 2, (x, y) => {
        for (const [mx, my, m] of markers) {
          if (x === mx && y === my) return { marker: m };
        }
        return undefined;
      });
      const spy = createSpyCtx(true);
      drawStaticDungeonPass(spy.ctx, v.cells, v.cells, w, h, null, 0, 0, TILE_METRICS.size, floor);
      return bucketOpsByTile(spy.ops, 0, 0, TILE_METRICS.size).byTile.get(`${tx},${ty}`) ?? [];
    };

    const baseCenter = renderCenterTile([]);

    // 1) Cardinal 'relic' (lowest priority) strictly beats diagonal 'boss' (highest priority), <= 1 inlay.
    const cardinalVsDiagonal = renderCenterTile([
      [tx, ty + 1, 'relic'], // South cardinal -> rel=(0, -1)
      [tx - 1, ty - 1, 'boss'], // NW diagonal -> rel=(1, 1)
    ]);
    expect(extractAddedOps(baseCenter, cardinalVsDiagonal)).toEqual(
      recordStandaloneInlayOps(floor, 'relic', 0, -1, TILE_METRICS.size),
    );

    // 2) Full priority chain boss > elite > vault > altar > sanctuary > relic (cardinal & diagonal).
    for (let i = 0; i < ALL_FRAMED_MARKERS.length - 1; i += 1) {
      const high = ALL_FRAMED_MARKERS[i];
      const low = ALL_FRAMED_MARKERS[i + 1];
      if (high === undefined || low === undefined) continue;

      // Put lower priority at North (earlier in scan) and higher priority at South (later in scan).
      const cardOps = renderCenterTile([
        [tx, ty - 1, low],
        [tx, ty + 1, high],
      ]);
      expect(
        extractAddedOps(baseCenter, cardOps),
        `cardinal ${high} must beat ${low}`,
      ).toEqual(recordStandaloneInlayOps(floor, high, 0, -1, TILE_METRICS.size));

      // Put lower priority at NW (earlier in scan) and higher priority at SE (later in scan).
      const diagOps = renderCenterTile([
        [tx - 1, ty - 1, low],
        [tx + 1, ty + 1, high],
      ]);
      expect(
        extractAddedOps(baseCenter, diagOps),
        `diagonal ${high} must beat ${low}`,
      ).toEqual(recordStandaloneInlayOps(floor, high, -1, -1, TILE_METRICS.size));
    }

    // 3) Same-priority deterministic (nb.y, nb.x) tie-breaks:
    // Cardinal: N (0,-1) beats W (-1,0) beats E (+1,0) beats S (0,+1).
    expect(
      extractAddedOps(
        baseCenter,
        renderCenterTile([
          [tx, ty - 1, 'vault'],
          [tx - 1, ty, 'vault'],
          [tx + 1, ty, 'vault'],
          [tx, ty + 1, 'vault'],
        ]),
      ),
    ).toEqual(recordStandaloneInlayOps(floor, 'vault', 0, 1, TILE_METRICS.size));

    expect(
      extractAddedOps(
        baseCenter,
        renderCenterTile([
          [tx - 1, ty, 'vault'],
          [tx + 1, ty, 'vault'],
          [tx, ty + 1, 'vault'],
        ]),
      ),
    ).toEqual(recordStandaloneInlayOps(floor, 'vault', 1, 0, TILE_METRICS.size));

    expect(
      extractAddedOps(
        baseCenter,
        renderCenterTile([
          [tx + 1, ty, 'vault'],
          [tx, ty + 1, 'vault'],
        ]),
      ),
    ).toEqual(recordStandaloneInlayOps(floor, 'vault', -1, 0, TILE_METRICS.size));

    // Diagonal: NW (-1,-1) beats NE (+1,-1) beats SW (-1,+1) beats SE (+1,+1).
    expect(
      extractAddedOps(
        baseCenter,
        renderCenterTile([
          [tx - 1, ty - 1, 'altar'],
          [tx + 1, ty - 1, 'altar'],
          [tx - 1, ty + 1, 'altar'],
          [tx + 1, ty + 1, 'altar'],
        ]),
      ),
    ).toEqual(recordStandaloneInlayOps(floor, 'altar', 1, 1, TILE_METRICS.size));

    expect(
      extractAddedOps(
        baseCenter,
        renderCenterTile([
          [tx + 1, ty - 1, 'altar'],
          [tx - 1, ty + 1, 'altar'],
          [tx + 1, ty + 1, 'altar'],
        ]),
      ),
    ).toEqual(recordStandaloneInlayOps(floor, 'altar', -1, 1, TILE_METRICS.size));

    expect(
      extractAddedOps(
        baseCenter,
        renderCenterTile([
          [tx - 1, ty + 1, 'altar'],
          [tx + 1, ty + 1, 'altar'],
        ]),
      ),
    ).toEqual(recordStandaloneInlayOps(floor, 'altar', 1, -1, TILE_METRICS.size));
  });

  it('produces 100% bit-for-bit identical surrounding inlays across cached viewport, direct no-offscreen viewport, !validGrid cellLookup fallback, and direct drawStaticDungeonPass (grid & Map)', () => {
    const floor: FloorNumber = 5;
    const w = 9;
    const h = 7;
    const cx = 4;
    const cy = 3;
    const view = buildRoomDungeon(w, h, floor, 4, 3, (x, y) => {
      if (x === cx && y === cy) return { marker: 'elite' };
      if (x === cx + 1 && y === cy + 1) return { fog: 'explored' };
      return undefined;
    });

    // Path 1: Cached drawDungeonViewport (valid grid).
    disposeTileCaches();
    const dom1 = installSpyDom(true);
    let cachedBuckets: Map<string, string[]>;
    try {
      const mainSpy = createSpyCtx(false);
      drawDungeonViewport(mainSpy.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.1);
      const sc = dom1.findStaticDungeonCanvas();
      if (sc === undefined) throw new Error('missing static canvas');
      const layout = computeStaticViewportLayout(view, VIEWPORT.width, VIEWPORT.height, true);
      cachedBuckets = bucketOpsByTile(
        sc.ctxHandle.ops,
        layout.drawOriginX,
        layout.drawOriginY,
        layout.tileSize,
      ).byTile;
    } finally {
      dom1.restore();
    }

    // Path 2: !validGrid cellLookup fallback in cached drawDungeonViewport (sentinel out-of-bounds cell).
    const invalidGridView: DungeonRenderView = {
      ...view,
      cells: [
        ...view.cells,
        { x: -1, y: -1, walkable: false, fog: 'hidden', marker: 'none', hasLantern: false },
      ],
    };
    disposeTileCaches();
    const dom2 = installSpyDom(true);
    let fallbackLookupBuckets: Map<string, string[]>;
    try {
      const mainSpy = createSpyCtx(false);
      drawDungeonViewport(mainSpy.ctx, invalidGridView, VIEWPORT.width, VIEWPORT.height, 0.1);
      const sc = dom2.findStaticDungeonCanvas();
      if (sc === undefined) throw new Error('missing fallback static canvas');
      const layout = computeStaticViewportLayout(invalidGridView, VIEWPORT.width, VIEWPORT.height, true);
      fallbackLookupBuckets = bucketOpsByTile(
        sc.ctxHandle.ops,
        layout.drawOriginX,
        layout.drawOriginY,
        layout.tileSize,
      ).byTile;
    } finally {
      dom2.restore();
    }

    // Path 3: Direct drawStaticDungeonPass with flat gridCells.
    const parityLayout = computeStaticViewportLayout(view, VIEWPORT.width, VIEWPORT.height, false);
    const spyPassGrid = createSpyCtx(true);
    drawStaticDungeonPass(
      spyPassGrid.ctx,
      view.cells,
      view.cells,
      w,
      h,
      null,
      0,
      0,
      parityLayout.tileSize,
      floor,
    );
    const passGridBuckets = bucketOpsByTile(spyPassGrid.ops, 0, 0, parityLayout.tileSize).byTile;

    // Path 4: Direct drawStaticDungeonPass with ReadonlyMap<string, DungeonRenderCell> cellLookup.
    const stringLookup = new Map<string, DungeonRenderCell>();
    for (const c of view.cells) {
      stringLookup.set(`${c.x},${c.y}`, c);
    }
    const spyPassMap = createSpyCtx(true);
    drawStaticDungeonPass(
      spyPassMap.ctx,
      view.cells,
      null,
      0,
      0,
      stringLookup,
      0,
      0,
      parityLayout.tileSize,
      floor,
    );
    const passMapBuckets = bucketOpsByTile(spyPassMap.ops, 0, 0, parityLayout.tileSize).byTile;

    // Path 5: Direct no-offscreen drawDungeonViewport fallback (no global document).
    disposeTileCaches();
    const restoreDoc = uninstallDocumentTemporarily();
    let noOffscreenBuckets: Map<string, string[]>;
    try {
      const directSpy = createSpyCtx(true);
      drawDungeonViewport(directSpy.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.1);
      const layout = computeStaticViewportLayout(view, VIEWPORT.width, VIEWPORT.height, false);
      noOffscreenBuckets = bucketOpsByTile(
        directSpy.ops,
        layout.drawOriginX,
        layout.drawOriginY,
        layout.tileSize,
      ).byTile;
    } finally {
      restoreDoc();
    }

    for (const [relDx, relDy] of SURROUNDING_OFFSETS) {
      const key = `${cx + relDx},${cy + relDy}`;
      const expected = cachedBuckets.get(key) ?? [];
      expect(expected.length).toBeGreaterThan(0);
      expect(fallbackLookupBuckets.get(key), `!validGrid lookup parity at (${key})`).toEqual(expected);
      expect(passGridBuckets.get(key), `drawStaticDungeonPass grid parity at (${key})`).toEqual(expected);
      expect(passMapBuckets.get(key), `drawStaticDungeonPass Map parity at (${key})`).toEqual(expected);

      // Direct viewport also draws Pass 3/5 overlays after static pass, so static ops must match as prefix.
      const directOps = noOffscreenBuckets.get(key) ?? [];
      expect(
        directOps.slice(0, expected.length),
        `no-offscreen viewport static prefix parity at (${key})`,
      ).toEqual(expected);
    }
  });
});

// =============================================================================
// 6. Static Redline & Zero-Allocation Source Hygiene
// =============================================================================

describe('6. Static redline & zero-allocation hygiene in src/render/tiles.ts', () => {
  it('enforces 0 forbidden blur, 0 unsafe canvas alpha, and 0 allocations or type escapes in surrounding inlay wiring', () => {
    const tilesSrc = fs.readFileSync(path.resolve(__dirname, '../src/render/tiles.ts'), 'utf8');

    const shadowToken = 'shadow' + 'Blur';
    expect(tilesSrc.includes(shadowToken)).toBe(false);

    // Extract our newly added helper functions for surgical hygiene checks.
    const helperStart = tilesSrc.indexOf('function isRevealedWalkableCell(');
    const helperEnd = tilesSrc.indexOf('function isDynamicWallSealCell(');
    expect(helperStart).toBeGreaterThan(0);
    expect(helperEnd).toBeGreaterThan(helperStart);
    const helperSlice = tilesSrc.slice(helperStart, helperEnd);

    const stateStart = tilesSrc.indexOf('function isFramedSpecialRoomMarkerCode(');
    const stateEnd = tilesSrc.indexOf('function encodeFogCode(');
    expect(stateStart).toBeGreaterThan(0);
    expect(stateEnd).toBeGreaterThan(stateStart);
    const stateSlice = tilesSrc.slice(stateStart, stateEnd);

    const combined = `${helperSlice}\n${stateSlice}`;
    const bareGlobalAlpha = new RegExp(`\\.${'global'}${'Alpha'}\\b`);
    const tsIgnoreToken = '@' + 'ts-ignore';
    const tsExpectErrorToken = '@' + 'ts-expect-error';
    const eslintDisableToken = 'eslint-' + 'disable';
    expect(bareGlobalAlpha.test(combined)).toBe(false);
    expect(/\bany\b/.test(combined)).toBe(false);
    expect(combined.includes(tsIgnoreToken)).toBe(false);
    expect(combined.includes(tsExpectErrorToken)).toBe(false);
    expect(combined.includes(eslintDisableToken)).toBe(false);
    // Zero postfix non-null assertions (identifier followed by bang and member/call/index).
    expect(new RegExp('[A-Za-z0-9_)\\]]' + '![.[\\s(;,]').test(combined)).toBe(false);
    // Zero hot-path allocations or withAlpha() calls.
    expect(/\bnew\s+/.test(combined)).toBe(false);
    expect(/\.(map|filter|reduce|slice|concat)\(/.test(combined)).toBe(false);
    expect(combined.includes('withAlpha(')).toBe(false);
  });
});
