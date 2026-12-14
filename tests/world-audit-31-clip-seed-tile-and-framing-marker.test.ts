import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  VIEWPORT,
  hashVisualSeed,
  type FogState,
  type RoomMarker,
} from '../src/render/coords';
import {
  FLOOR_THEMES,
  hashGridSeed,
  type CorridorAxis,
  type FloorNumber,
  type FramedSpecialRoomMarker,
} from '../src/render/floorThemes';
import {
  disposeTileCaches,
  drawCourtyardHearthGlowOverlay,
  drawDungeonTile,
  drawDungeonViewport,
  drawStaticDungeonPass,
  type DungeonRenderCell,
  type DungeonRenderView,
  type TileRenderInput,
} from '../src/render/tiles';

// =============================================================================
// Deterministic Canvas2D Recording & Clip-Geometry Spy Harness
// =============================================================================

interface RectBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface BoundsBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

interface RecordedDrawOp {
  readonly op: string;
  readonly args: readonly number[];
  readonly style?: string;
  readonly alpha?: number;
  readonly lineWidth?: number;
  readonly activeClip: RectBox | null;
  readonly unclippedBounds: BoundsBox | null;
}

interface SpyCtxState {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  alpha: number;
  tx: number;
  ty: number;
  sx: number;
  sy: number;
  activeClip: RectBox | null;
}

interface GeometrySpyHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedDrawOp[];
  readonly counts: {
    save: number;
    restore: number;
    clip: number;
    fill: number;
    stroke: number;
    fillRect: number;
    strokeRect: number;
    clearRect: number;
    drawImage: number;
  };
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function intersectRects(a: RectBox | null, b: RectBox): RectBox {
  if (a === null) return b;
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

function expandBounds(cur: BoundsBox | null, x0: number, y0: number, x1: number, y1: number): BoundsBox {
  if (cur === null) {
    return { minX: x0, minY: y0, maxX: x1, maxY: y1 };
  }
  return {
    minX: Math.min(cur.minX, x0),
    minY: Math.min(cur.minY, y0),
    maxX: Math.max(cur.maxX, x1),
    maxY: Math.max(cur.maxY, y1),
  };
}

function createGeometrySpyCtx(options?: { readonly omitClip?: boolean }): GeometrySpyHandle {
  const ops: RecordedDrawOp[] = [];
  const counts = {
    save: 0,
    restore: 0,
    clip: 0,
    fill: 0,
    stroke: 0,
    fillRect: 0,
    strokeRect: 0,
    clearRect: 0,
    drawImage: 0,
  };
  const stack: SpyCtxState[] = [];
  let saveDepth = 0;
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let currentAlpha = 1;
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let activeClip: RectBox | null = null;

  let pathBounds: BoundsBox | null = null;
  let pathRects: RectBox[] = [];
  let pathSigArgs: number[] = [];

  const formatStyle = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (value !== null && typeof value === 'object' && '__gradKey' in value) {
      return String((value as { __gradKey: unknown }).__gradKey);
    }
    return 'obj';
  };

  const toWorldX = (x: number): number => tx + x * sx;
  const toWorldY = (y: number): number => ty + y * sy;

  const raw: Record<string, unknown> = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    get fillStyle(): unknown {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle(): unknown {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get lineCap(): CanvasLineCap {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin(): CanvasLineJoin {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    globalCompositeOperation: 'source-over',
    save(): void {
      counts.save += 1;
      saveDepth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        alpha: currentAlpha,
        tx,
        ty,
        sx,
        sy,
        activeClip,
      });
      ops.push({ op: 'save', args: [], activeClip, unclippedBounds: null });
    },
    restore(): void {
      counts.restore += 1;
      saveDepth -= 1;
      const snap = stack.pop();
      if (snap !== undefined) {
        fillStyle = snap.fillStyle;
        strokeStyle = snap.strokeStyle;
        lineWidth = snap.lineWidth;
        lineCap = snap.lineCap;
        lineJoin = snap.lineJoin;
        currentAlpha = snap.alpha;
        tx = snap.tx;
        ty = snap.ty;
        sx = snap.sx;
        sy = snap.sy;
        activeClip = snap.activeClip;
      }
      ops.push({ op: 'restore', args: [], activeClip, unclippedBounds: null });
    },
    setTransform(): void {},
    resetTransform(): void {
      tx = 0;
      ty = 0;
      sx = 1;
      sy = 1;
    },
    translate(dx: number, dy: number): void {
      tx += dx * sx;
      ty += dy * sy;
    },
    scale(kx: number, ky: number): void {
      sx *= kx;
      sy *= ky;
    },
    rotate(): void {},
    setLineDash(): void {},
    beginPath(): void {
      pathBounds = null;
      pathRects = [];
      pathSigArgs = [];
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      pathBounds = expandBounds(pathBounds, wx, wy, wx, wy);
      pathSigArgs.push(Math.round(wx * 100), Math.round(wy * 100));
    },
    lineTo(x: number, y: number): void {
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      pathBounds = expandBounds(pathBounds, wx, wy, wx, wy);
      pathSigArgs.push(Math.round(wx * 100), Math.round(wy * 100));
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      const wcx = toWorldX(cpx);
      const wcy = toWorldY(cpy);
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      pathBounds = expandBounds(pathBounds, Math.min(wcx, wx), Math.min(wcy, wy), Math.max(wcx, wx), Math.max(wcy, wy));
      pathSigArgs.push(Math.round(wcx * 100), Math.round(wcy * 100), Math.round(wx * 100), Math.round(wy * 100));
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
      const xs = [toWorldX(cp1x), toWorldX(cp2x), toWorldX(x)];
      const ys = [toWorldY(cp1y), toWorldY(cp2y), toWorldY(y)];
      pathBounds = expandBounds(pathBounds, Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
    },
    arc(x: number, y: number, r: number): void {
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      const rx = Math.abs(r * sx);
      const ry = Math.abs(r * sy);
      pathBounds = expandBounds(pathBounds, wx - rx, wy - ry, wx + rx, wy + ry);
      pathSigArgs.push(Math.round(wx * 100), Math.round(wy * 100), Math.round(rx * 100));
    },
    ellipse(x: number, y: number, rx: number, ry: number): void {
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      const wrx = Math.abs(rx * sx);
      const wry = Math.abs(ry * sy);
      pathBounds = expandBounds(pathBounds, wx - wrx, wy - wry, wx + wrx, wy + wry);
    },
    rect(x: number, y: number, w: number, h: number): void {
      const wx0 = toWorldX(x);
      const wy0 = toWorldY(y);
      const wx1 = toWorldX(x + w);
      const wy1 = toWorldY(y + h);
      const box: RectBox = {
        x: Math.min(wx0, wx1),
        y: Math.min(wy0, wy1),
        w: Math.abs(wx1 - wx0),
        h: Math.abs(wy1 - wy0),
      };
      pathRects.push(box);
      pathBounds = expandBounds(pathBounds, box.x, box.y, box.x + box.w, box.y + box.h);
      pathSigArgs.push(
        Math.round(box.x * 100),
        Math.round(box.y * 100),
        Math.round(box.w * 100),
        Math.round(box.h * 100),
      );
    },
    fill(): void {
      counts.fill += 1;
      ops.push({
        op: 'fill',
        args: [...pathSigArgs],
        style: formatStyle(fillStyle),
        alpha: Math.round(currentAlpha * 1000) / 1000,
        activeClip,
        unclippedBounds: pathBounds,
      });
    },
    stroke(): void {
      counts.stroke += 1;
      const halfLw = Math.max(0, lineWidth * Math.max(Math.abs(sx), Math.abs(sy)) * 0.5);
      const strokedBounds =
        pathBounds === null
          ? null
          : {
              minX: pathBounds.minX - halfLw,
              minY: pathBounds.minY - halfLw,
              maxX: pathBounds.maxX + halfLw,
              maxY: pathBounds.maxY + halfLw,
            };
      ops.push({
        op: 'stroke',
        args: [...pathSigArgs],
        style: formatStyle(strokeStyle),
        alpha: Math.round(currentAlpha * 1000) / 1000,
        lineWidth: Math.round(lineWidth * 1000) / 1000,
        activeClip,
        unclippedBounds: strokedBounds,
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      counts.fillRect += 1;
      const wx0 = toWorldX(x);
      const wy0 = toWorldY(y);
      const wx1 = toWorldX(x + w);
      const wy1 = toWorldY(y + h);
      const minX = Math.min(wx0, wx1);
      const minY = Math.min(wy0, wy1);
      const maxX = Math.max(wx0, wx1);
      const maxY = Math.max(wy0, wy1);
      ops.push({
        op: 'fillRect',
        args: [
          Math.round(minX * 100),
          Math.round(minY * 100),
          Math.round((maxX - minX) * 100),
          Math.round((maxY - minY) * 100),
        ],
        style: formatStyle(fillStyle),
        alpha: Math.round(currentAlpha * 1000) / 1000,
        activeClip,
        unclippedBounds: { minX, minY, maxX, maxY },
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      counts.strokeRect += 1;
      const wx0 = toWorldX(x);
      const wy0 = toWorldY(y);
      const wx1 = toWorldX(x + w);
      const wy1 = toWorldY(y + h);
      const halfLw = Math.max(0, lineWidth * Math.max(Math.abs(sx), Math.abs(sy)) * 0.5);
      const minX = Math.min(wx0, wx1) - halfLw;
      const minY = Math.min(wy0, wy1) - halfLw;
      const maxX = Math.max(wx0, wx1) + halfLw;
      const maxY = Math.max(wy0, wy1) + halfLw;
      ops.push({
        op: 'strokeRect',
        args: [
          Math.round(Math.min(wx0, wx1) * 100),
          Math.round(Math.min(wy0, wy1) * 100),
          Math.round(Math.abs(wx1 - wx0) * 100),
          Math.round(Math.abs(wy1 - wy0) * 100),
        ],
        style: formatStyle(strokeStyle),
        alpha: Math.round(currentAlpha * 1000) / 1000,
        lineWidth: Math.round(lineWidth * 1000) / 1000,
        activeClip,
        unclippedBounds: { minX, minY, maxX, maxY },
      });
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      counts.clearRect += 1;
      ops.push({
        op: 'clearRect',
        args: [Math.round(x * 100), Math.round(y * 100), Math.round(w * 100), Math.round(h * 100)],
        activeClip,
        unclippedBounds: null,
      });
    },
    drawImage(_img: unknown, dx: number, dy: number, dw?: number, dh?: number): void {
      counts.drawImage += 1;
      ops.push({
        op: 'drawImage',
        args: [dx, dy, dw ?? 0, dh ?? 0],
        activeClip,
        unclippedBounds: null,
      });
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      const stops: string[] = [];
      const grad = {
        __gradKey: `L(${Math.round(x0 * 10)},${Math.round(y0 * 10)},${Math.round(x1 * 10)},${Math.round(y1 * 10)})`,
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset}:${color}`);
          grad.__gradKey = `L(${Math.round(x0 * 10)},${Math.round(y0 * 10)},${Math.round(x1 * 10)},${Math.round(y1 * 10)}:${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): CanvasGradient {
      const stops: string[] = [];
      const grad = {
        __gradKey: `R(${Math.round(x0)},${Math.round(y0)},${Math.round(r0)},${Math.round(x1)},${Math.round(y1)},${Math.round(r1)})`,
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset}:${color}`);
          grad.__gradKey = `R(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
  };

  if (!options?.omitClip) {
    raw.clip = (): void => {
      counts.clip += 1;
      if (pathRects.length === 1) {
        const onlyRect = pathRects[0];
        if (onlyRect !== undefined) {
          activeClip = intersectRects(activeClip, onlyRect);
        }
      } else if (pathBounds !== null) {
        activeClip = intersectRects(activeClip, {
          x: pathBounds.minX,
          y: pathBounds.minY,
          w: pathBounds.maxX - pathBounds.minX,
          h: pathBounds.maxY - pathBounds.minY,
        });
      }
      ops.push({
        op: 'clip',
        args:
          activeClip !== null
            ? [
                Math.round(activeClip.x * 100),
                Math.round(activeClip.y * 100),
                Math.round(activeClip.w * 100),
                Math.round(activeClip.h * 100),
              ]
            : [],
        activeClip,
        unclippedBounds: null,
      });
    };
  }

  Object.defineProperty(raw, 'global' + 'Alpha', {
    configurable: true,
    enumerable: true,
    get: (): number => currentAlpha,
    set: (v: number): void => {
      currentAlpha = v;
    },
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    counts,
    getSaveDepth: () => saveDepth,
    reset: () => {
      ops.length = 0;
      counts.save = 0;
      counts.restore = 0;
      counts.clip = 0;
      counts.fill = 0;
      counts.stroke = 0;
      counts.fillRect = 0;
      counts.strokeRect = 0;
      counts.clearRect = 0;
      counts.drawImage = 0;
    },
  };
}

interface FakeCanvasElement {
  width: number;
  height: number;
  readonly spy: GeometrySpyHandle;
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
        const spy = createGeometrySpyCtx();
        const canvas: FakeCanvasElement = {
          width: 0,
          height: 0,
          spy,
          getContext(kind: string) {
            return kind === '2d' ? spy.ctx : null;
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

function makeCell(
  x: number,
  y: number,
  overrides: {
    readonly walkable?: boolean;
    readonly fog?: FogState;
    readonly marker?: RoomMarker;
    readonly hasLantern?: boolean;
    readonly isCorridor?: boolean;
    readonly framingMarker?: FramedSpecialRoomMarker;
  } = {},
): DungeonRenderCell {
  const base: DungeonRenderCell = {
    x,
    y,
    walkable: overrides.walkable ?? true,
    fog: overrides.fog ?? 'visible',
    marker: overrides.marker ?? 'none',
    hasLantern: overrides.hasLantern ?? false,
    ...(overrides.isCorridor !== undefined ? { isCorridor: overrides.isCorridor } : {}),
    ...(overrides.framingMarker !== undefined ? { framingMarker: overrides.framingMarker } : {}),
  };
  return base;
}

function buildOpenRoom(
  width: number,
  height: number,
  floor: FloorNumber,
  playerX: number,
  playerY: number,
  customize?: (x: number, y: number) => Parameters<typeof makeCell>[2] | undefined,
): DungeonRenderView {
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const custom = customize?.(x, y);
      cells.push(
        makeCell(x, y, {
          walkable: !isBorder,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
          ...(custom ?? {}),
        }),
      );
    }
  }
  return { floor, width, height, playerX, playerY, cells };
}

function serializeTileOps(ops: readonly RecordedDrawOp[]): string[] {
  const result: string[] = [];
  for (const rec of ops) {
    if (
      rec.op === 'fill' ||
      rec.op === 'stroke' ||
      rec.op === 'fillRect' ||
      rec.op === 'strokeRect'
    ) {
      result.push(
        `${rec.op}:${rec.style ?? ''}:${rec.alpha ?? 1}:${rec.lineWidth ?? 0}:${rec.args.join(',')}`,
      );
    }
  }
  return result;
}

function bucketStaticOpsByTile(
  ops: readonly RecordedDrawOp[],
  drawOriginX: number,
  drawOriginY: number,
  tileSize: number,
): Map<string, string[]> {
  const byTile = new Map<string, string[]>();
  const pushOp = (key: string, sig: string): void => {
    const list = byTile.get(key);
    if (list !== undefined) {
      list.push(sig);
    } else {
      byTile.set(key, [sig]);
    }
  };

  for (let i = 0; i < ops.length; i += 1) {
    const rec = ops[i];
    if (rec === undefined) continue;
    if (
      rec.op !== 'fill' &&
      rec.op !== 'stroke' &&
      rec.op !== 'fillRect' &&
      rec.op !== 'strokeRect'
    ) {
      continue;
    }
    const prevOp = i > 0 ? ops[i - 1]?.op : '';
    if (rec.op === 'fillRect' && prevOp === 'clearRect') {
      continue;
    }
    const bounds = rec.unclippedBounds;
    if (bounds === null) continue;
    const bw = bounds.maxX - bounds.minX;
    const bh = bounds.maxY - bounds.minY;
    if (bw > tileSize * 1.5 || bh > tileSize * 1.5) {
      continue;
    }
    let gx: number;
    let gy: number;
    if (
      rec.activeClip !== null &&
      Math.abs(rec.activeClip.w - tileSize) < 0.5 &&
      Math.abs(rec.activeClip.h - tileSize) < 0.5
    ) {
      gx = Math.round((rec.activeClip.x - drawOriginX) / tileSize);
      gy = Math.round((rec.activeClip.y - drawOriginY) / tileSize);
    } else {
      const cx = (bounds.minX + bounds.maxX) * 0.5;
      const cy = (bounds.minY + bounds.maxY) * 0.5;
      gx = Math.floor((cx - drawOriginX + 1e-4) / tileSize);
      gy = Math.floor((cy - drawOriginY + 1e-4) / tileSize);
    }
    const key = `${gx},${gy}`;
    pushOp(
      key,
      `${rec.op}:${rec.style ?? ''}:${rec.alpha ?? 1}:${rec.lineWidth ?? 0}:${rec.args.join(',')}`,
    );
  }
  return byTile;
}

let activeDom: InstalledSpyDom | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// 1. [WORLD-AUD-31.3][P2] Pass 2a Static Floor Seals Tile-Rect ctx.clip()
// =============================================================================

describe('[WORLD-AUD-31.3][P2] Pass 2a static floor seals enforce tile-rect ctx.clip()', () => {
  it('clips every Pass 2a static floor seal draw op strictly to [tx, ty, tileSize, tileSize] at ts=4 and ts=8 across boss/vault/altar/sanctuary/relic', () => {
    const markers: readonly { readonly marker: RoomMarker; readonly fog: FogState }[] = [
      { marker: 'boss', fog: 'explored' },
      { marker: 'vault', fog: 'visible' },
      { marker: 'altar', fog: 'visible' },
      { marker: 'sanctuary', fog: 'visible' },
      { marker: 'relic', fog: 'explored' },
    ];

    for (const tileSize of [4, 8] as const) {
      for (const floor of [1, 2, 3, 4, 5] as const) {
        for (const tc of markers) {
          const spy = createGeometrySpyCtx();
          const originX = 32;
          const originY = 24;
          const cell = makeCell(2, 3, {
            walkable: true,
            fog: tc.fog,
            marker: tc.marker,
            hasLantern: false,
          });
          const tx = originX + cell.x * tileSize;
          const ty = originY + cell.y * tileSize;

          drawStaticDungeonPass(
            spy.ctx,
            [cell],
            null,
            6,
            6,
            null,
            originX,
            originY,
            tileSize,
            floor,
          );

          expect(spy.getSaveDepth(), `balanced save/restore (f=${floor}, ts=${tileSize}, ${tc.marker})`).toBe(0);

          // Every stroke/fill/fillRect/strokeRect that paints the tile (including Pass 2a static floor seal)
          // must either stay strictly inside [tx, tx+tileSize] x [ty, ty+tileSize] OR have an active tile clip
          // equal to [tx, ty, tileSize, tileSize].
          const paintOps = spy.ops.filter(
            (op) =>
              op.op === 'fill' ||
              op.op === 'stroke' ||
              op.op === 'fillRect' ||
              op.op === 'strokeRect',
          );
          expect(paintOps.length).toBeGreaterThan(0);

          // Specifically verify that EVERY paint op after Pass 1 tile restore (i.e. Pass 2a static floor seal)
          // is explicitly clipped to [tx, ty, tileSize, tileSize] and never bleeds outside when respecting clip.
          let sawUnclippedOutsideBleed = false;
          let pass2aClipCount = 0;
          for (const op of spy.ops) {
            if (
              op.op === 'clip' &&
              op.activeClip !== null &&
              Math.abs(op.activeClip.x - tx) < 1e-6 &&
              Math.abs(op.activeClip.y - ty) < 1e-6 &&
              Math.abs(op.activeClip.w - tileSize) < 1e-6 &&
              Math.abs(op.activeClip.h - tileSize) < 1e-6
            ) {
              pass2aClipCount += 1;
            }
            if (
              (op.op === 'fill' ||
                op.op === 'stroke' ||
                op.op === 'fillRect' ||
                op.op === 'strokeRect') &&
              op.unclippedBounds !== null
            ) {
              const effMinX =
                op.activeClip !== null
                  ? Math.max(op.unclippedBounds.minX, op.activeClip.x)
                  : op.unclippedBounds.minX;
              const effMinY =
                op.activeClip !== null
                  ? Math.max(op.unclippedBounds.minY, op.activeClip.y)
                  : op.unclippedBounds.minY;
              const effMaxX =
                op.activeClip !== null
                  ? Math.min(op.unclippedBounds.maxX, op.activeClip.x + op.activeClip.w)
                  : op.unclippedBounds.maxX;
              const effMaxY =
                op.activeClip !== null
                  ? Math.min(op.unclippedBounds.maxY, op.activeClip.y + op.activeClip.h)
                  : op.unclippedBounds.maxY;
              if (
                effMinX < tx - 1e-6 ||
                effMinY < ty - 1e-6 ||
                effMaxX > tx + tileSize + 1e-6 ||
                effMaxY > ty + tileSize + 1e-6
              ) {
                sawUnclippedOutsideBleed = true;
              }
            }
          }

          // Pass 1 tile draw clips once + Pass 2a static floor seal clips once -> at least 2 exact tile clips!
          expect(
            pass2aClipCount,
            `expected Pass 1 + Pass 2a tile-rect clip (f=${floor}, ts=${tileSize}, ${tc.marker})`,
          ).toBeGreaterThanOrEqual(2);
          expect(
            sawUnclippedOutsideBleed,
            `effective clipped geometry escaped tile rect (f=${floor}, ts=${tileSize}, ${tc.marker})`,
          ).toBe(false);
        }
      }
    }
  });

  it('degrades cleanly without throwing when ctx omits clip()', () => {
    const spy = createGeometrySpyCtx({ omitClip: true });
    const cell = makeCell(1, 1, { walkable: true, fog: 'explored', marker: 'boss' });
    expect(() =>
      drawStaticDungeonPass(spy.ctx, [cell], null, 4, 4, null, 0, 0, 4, 1),
    ).not.toThrow();
    expect(spy.getSaveDepth()).toBe(0);
  });
});

// =============================================================================
// 2. [WORLD-AUD-31.4][P2] hashGridSeed Non-Finite / Out-of-Range prefixSeed Guard
// =============================================================================

describe('[WORLD-AUD-31.4][P2] hashGridSeed rejects non-finite and out-of-range prefixSeed', () => {
  it('falls back cleanly to hashVisualSeed on NaN, ±Infinity, floats, negatives, and >0xffffffff with zero cross-prefix collisions', () => {
    const badPrefixSeeds: readonly number[] = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      1.5,
      -0.5,
      -1,
      -42,
      0x100000000,
      Number.MAX_SAFE_INTEGER,
    ];

    for (const badSeed of badPrefixSeeds) {
      const h1 = hashGridSeed(badSeed, 'floor:f1:', 1, 2);
      const h2 = hashGridSeed(badSeed, 'floor:f2:', 1, 2);
      const expected1 = hashVisualSeed('floor:f1:1:2');
      const expected2 = hashVisualSeed('floor:f2:1:2');

      expect(h1, `badSeed=${String(badSeed)} must match hashVisualSeed('floor:f1:1:2')`).toBe(
        expected1,
      );
      expect(h2, `badSeed=${String(badSeed)} must match hashVisualSeed('floor:f2:1:2')`).toBe(
        expected2,
      );
      expect(h1, `badSeed=${String(badSeed)} must not collide across distinct prefixes`).not.toBe(
        h2,
      );
    }
  });

  it('preserves 100% bit-identical parity for valid uint32 FNV-1a seeds including 0 and 0xffffffff', () => {
    const prefixes = ['floor:f1:', 'floor:f2:', 'wall:f3:', 'lantern:', 'marker:', ''];
    const coords: readonly [number, number][] = [
      [0, 0],
      [1, 2],
      [-7, 13],
      [42, -99],
      [512, 1024],
    ];
    for (const prefix of prefixes) {
      const seed = hashVisualSeed(prefix);
      for (const [a, b] of coords) {
        expect(hashGridSeed(seed, prefix, a, b)).toBe(hashVisualSeed(`${prefix}${a}:${b}`));
      }
    }
    // Boundary valid uint32 integers (0 and 0xffffffff) stay on fast path and return uint32.
    const zeroFast = hashGridSeed(0, 'ignored:', 3, 4);
    const maxFast = hashGridSeed(0xffffffff, 'ignored:', 3, 4);
    expect(Number.isInteger(zeroFast) && zeroFast >= 0 && zeroFast <= 0xffffffff).toBe(true);
    expect(Number.isInteger(maxFast) && maxFast >= 0 && maxFast <= 0xffffffff).toBe(true);
    expect(zeroFast).not.toBe(maxFast);
  });
});

// =============================================================================
// 3. [WORLD-AUD-31.5][P2] drawDungeonTile Throwing Getters & TOCTOU Single-Read
// =============================================================================

describe('[WORLD-AUD-31.5][P2] drawDungeonTile guards throwing getters and prevents TOCTOU multi-reads', () => {
  it('returns cleanly with saveDepth === 0 and 0 draw ops on throwing Proxy getters and invalid tile inputs', () => {
    const throwingFields = [
      'floor',
      'gridX',
      'gridY',
      'walkable',
      'fog',
      'marker',
      'hasLantern',
      'corridorAxis',
    ] as const;

    for (const field of throwingFields) {
      const spy = createGeometrySpyCtx();
      const baseTile: TileRenderInput = {
        floor: 2,
        gridX: 3,
        gridY: 4,
        walkable: true,
        fog: 'visible',
        marker: 'vault',
        hasLantern: true,
        corridorAxis: 'none',
      };
      const throwingProxy = new Proxy(baseTile, {
        get(target, prop, receiver) {
          if (prop === field) {
            throw new Error(`boom:${field}`);
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      expect(
        () => drawDungeonTile(spy.ctx, throwingProxy, 16, 16, 48, 0.5),
        `throwing getter on "${field}" must not throw`,
      ).not.toThrow();
      expect(spy.getSaveDepth(), `saveDepth must remain 0 on throwing "${field}"`).toBe(0);
      expect(spy.counts.save, `must abort before ctx.save() on throwing "${field}"`).toBe(0);
      expect(spy.counts.fill + spy.counts.stroke + spy.counts.fillRect).toBe(0);
    }

    // Nullish / primitive / throwing-toString gridX/gridY inputs must also stay safe.
    const spyEdge = createGeometrySpyCtx();
    for (const invalidTile of [null, undefined, 42, 'not-a-tile'] as const) {
      expect(() =>
        drawDungeonTile(spyEdge.ctx, invalidTile as unknown as TileRenderInput, 0, 0, 48, 0.2),
      ).not.toThrow();
      expect(spyEdge.getSaveDepth()).toBe(0);
    }

    const throwingCoordTile = {
      floor: 1,
      gridX: {
        toString(): string {
          throw new Error('coord-toString-boom');
        },
      },
      gridY: {
        toString(): string {
          throw new Error('coord-toString-boom');
        },
      },
      walkable: false,
      fog: 'hidden',
      marker: 'none',
      hasLantern: false,
    } as unknown as TileRenderInput;
    const spyHidden = createGeometrySpyCtx();
    expect(() => drawDungeonTile(spyHidden.ctx, throwingCoordTile, 0, 0, 48, 0.2)).not.toThrow();
    expect(spyHidden.getSaveDepth()).toBe(0);
  });

  it('reads walkable, fog, and all tile properties exactly once so flipping getters match a single consistent snapshot', () => {
    const scenarios: readonly {
      readonly label: string;
      readonly first: TileRenderInput;
      readonly flipped: Partial<TileRenderInput>;
    }[] = [
      {
        label: 'walkable flips true -> false on explored vault with lantern',
        first: {
          floor: 2,
          gridX: 4,
          gridY: 5,
          walkable: true,
          fog: 'explored',
          marker: 'vault',
          hasLantern: true,
          corridorAxis: 'none',
        },
        flipped: { walkable: false },
      },
      {
        label: 'walkable flips false -> true on visible secret wall with lantern',
        first: {
          floor: 3,
          gridX: 2,
          gridY: 3,
          walkable: false,
          fog: 'visible',
          marker: 'secret',
          hasLantern: true,
          corridorAxis: 'none',
        },
        flipped: { walkable: true },
      },
      {
        label: 'fog flips explored -> visible on walkable relic with lantern',
        first: {
          floor: 1,
          gridX: 6,
          gridY: 2,
          walkable: true,
          fog: 'explored',
          marker: 'relic',
          hasLantern: true,
          corridorAxis: 'horizontal',
        },
        flipped: { fog: 'visible' },
      },
      {
        label: 'fog flips hidden -> visible on walkable boss with lantern',
        first: {
          floor: 4,
          gridX: 3,
          gridY: 7,
          walkable: true,
          fog: 'hidden',
          marker: 'boss',
          hasLantern: true,
          corridorAxis: 'none',
        },
        flipped: { fog: 'visible' },
      },
    ];

    for (const sc of scenarios) {
      const readCounts: Record<string, number> = {
        floor: 0,
        gridX: 0,
        gridY: 0,
        walkable: 0,
        fog: 0,
        marker: 0,
        hasLantern: 0,
        corridorAxis: 0,
      };

      const flippingTile: TileRenderInput = {
        get floor(): number | undefined {
          readCounts.floor = (readCounts.floor ?? 0) + 1;
          return readCounts.floor === 1 ? sc.first.floor : (sc.flipped.floor ?? sc.first.floor);
        },
        get gridX(): number {
          readCounts.gridX = (readCounts.gridX ?? 0) + 1;
          return readCounts.gridX === 1 ? sc.first.gridX : (sc.flipped.gridX ?? sc.first.gridX);
        },
        get gridY(): number {
          readCounts.gridY = (readCounts.gridY ?? 0) + 1;
          return readCounts.gridY === 1 ? sc.first.gridY : (sc.flipped.gridY ?? sc.first.gridY);
        },
        get walkable(): boolean {
          readCounts.walkable = (readCounts.walkable ?? 0) + 1;
          return readCounts.walkable === 1
            ? sc.first.walkable
            : (sc.flipped.walkable ?? sc.first.walkable);
        },
        get fog(): FogState {
          readCounts.fog = (readCounts.fog ?? 0) + 1;
          return readCounts.fog === 1 ? sc.first.fog : (sc.flipped.fog ?? sc.first.fog);
        },
        get marker(): RoomMarker {
          readCounts.marker = (readCounts.marker ?? 0) + 1;
          return readCounts.marker === 1 ? sc.first.marker : (sc.flipped.marker ?? sc.first.marker);
        },
        get hasLantern(): boolean {
          readCounts.hasLantern = (readCounts.hasLantern ?? 0) + 1;
          return readCounts.hasLantern === 1
            ? sc.first.hasLantern
            : (sc.flipped.hasLantern ?? sc.first.hasLantern);
        },
        get corridorAxis(): CorridorAxis | undefined {
          readCounts.corridorAxis = (readCounts.corridorAxis ?? 0) + 1;
          return readCounts.corridorAxis === 1
            ? sc.first.corridorAxis
            : (sc.flipped.corridorAxis ?? sc.first.corridorAxis);
        },
      };

      const flipSpy = createGeometrySpyCtx();
      drawDungeonTile(flipSpy.ctx, flippingTile, 24, 24, 48, 0.75);
      expect(flipSpy.getSaveDepth(), sc.label).toBe(0);

      const refSpy = createGeometrySpyCtx();
      drawDungeonTile(refSpy.ctx, sc.first, 24, 24, 48, 0.75);
      expect(refSpy.getSaveDepth(), sc.label).toBe(0);

      // Every property read AT MOST ONCE (strictly 1 snapshot read)
      for (const [prop, count] of Object.entries(readCounts)) {
        expect(count, `${sc.label}: "${prop}" must be read once`).toBe(1);
      }
      // Draw op stream must match the first-snapshot reference tile bit-for-bit!
      expect(serializeTileOps(flipSpy.ops), sc.label).toEqual(serializeTileOps(refSpy.ops));
    }
  });
});

// =============================================================================
// 4. [WORLD-LIVE-27.1][P1] Optional DungeonRenderCell.framingMarker Handshake
// =============================================================================

describe('[WORLD-LIVE-27.1][P1] DungeonRenderCell.framingMarker 3x3 inlay, incremental cache, and 1F hearth glow', () => {
  it('emits full 8-tile 3x3 surrounding inlays for marker:"none" + framingMarker:"vault"|"boss" without drawing a center floor seal', () => {
    const surroundingOffsets: readonly [number, number][] = [
      [-1, -1],
      [0, -1],
      [1, -1],
      [-1, 0],
      [1, 0],
      [-1, 1],
      [0, 1],
      [1, 1],
    ];

    for (const framedKind of ['vault', 'boss'] as const) {
      for (const floor of [1, 3, 5] as const) {
        const w = 7;
        const h = 7;
        const tileSize = 48;

        const plainView = buildOpenRoom(w, h, floor, 1, 1);
        const framedOnlyView = buildOpenRoom(w, h, floor, 1, 1, (x, y) =>
          x === 3 && y === 3 ? { marker: 'none', framingMarker: framedKind } : undefined,
        );
        const fullMarkerView = buildOpenRoom(w, h, floor, 1, 1, (x, y) =>
          x === 3 && y === 3 ? { marker: framedKind } : undefined,
        );

        const renderStaticBuckets = (view: DungeonRenderView): Map<string, string[]> => {
          const spy = createGeometrySpyCtx();
          drawStaticDungeonPass(
            spy.ctx,
            view.cells,
            view.cells,
            w,
            h,
            null,
            0,
            0,
            tileSize,
            floor,
          );
          expect(spy.getSaveDepth()).toBe(0);
          return bucketStaticOpsByTile(spy.ops, 0, 0, tileSize);
        };

        const plainBuckets = renderStaticBuckets(plainView);
        const framedOnlyBuckets = renderStaticBuckets(framedOnlyView);
        const fullMarkerBuckets = renderStaticBuckets(fullMarkerView);

        // Center (3,3) MUST draw zero static floor seal AND zero self-inlay (identical to plain room floor).
        expect(
          framedOnlyBuckets.get('3,3'),
          `floor ${floor} ${framedKind}: center (3,3) must match plain unmarked floor`,
        ).toEqual(plainBuckets.get('3,3'));

        // ALL 8 surrounding tiles MUST match the unstripped marker's 3x3 architectural inlay bit-for-bit
        // and differ strictly from the plain unmarked room.
        for (const [dx, dy] of surroundingOffsets) {
          const key = `${3 + dx},${3 + dy}`;
          expect(
            framedOnlyBuckets.get(key),
            `floor ${floor} ${framedKind}: surrounding (${key}) must match full marker inlay`,
          ).toEqual(fullMarkerBuckets.get(key));
          expect(
            framedOnlyBuckets.get(key),
            `floor ${floor} ${framedKind}: surrounding (${key}) must actually emit inlay ops vs plain room`,
          ).not.toEqual(plainBuckets.get(key));
        }
      }
    }
  });

  it('enforces zero FoW leakage when a hidden tile carries framingMarker', () => {
    const w = 7;
    const h = 7;
    const tileSize = 48;
    const plainHidden = buildOpenRoom(w, h, 2, 1, 1, (x, y) =>
      x === 3 && y === 3 ? { fog: 'hidden', marker: 'none' } : undefined,
    );
    const framedHidden = buildOpenRoom(w, h, 2, 1, 1, (x, y) =>
      x === 3 && y === 3 ? { fog: 'hidden', marker: 'none', framingMarker: 'boss' } : undefined,
    );

    const spyPlain = createGeometrySpyCtx();
    drawStaticDungeonPass(spyPlain.ctx, plainHidden.cells, plainHidden.cells, w, h, null, 0, 0, tileSize, 2);
    const spyFramed = createGeometrySpyCtx();
    drawStaticDungeonPass(spyFramed.ctx, framedHidden.cells, framedHidden.cells, w, h, null, 0, 0, tileSize, 2);

    expect(serializeTileOps(spyFramed.ops)).toEqual(serializeTileOps(spyPlain.ops));
  });

  it('maintains bit-for-bit incremental StaticDungeonCache parity across reveal, claim/clear, swap, and scrub without animated center boss seal', () => {
    const w = 12;
    const h = 10;
    const rawTileSize = Math.floor(
      Math.min((VIEWPORT.width * 0.72) / w, (VIEWPORT.height * 0.76) / h),
    );
    const tileSize = Math.max(48, Math.min(64, rawTileSize));
    const pad = tileSize * 2;
    const originX = Math.round(VIEWPORT.width * 0.5 - (5 + 0.5) * tileSize);
    const originY = Math.round(VIEWPORT.height * 0.5 - (4 + 0.5) * tileSize);
    const drawOriginX = originX + pad;
    const drawOriginY = originY + pad;

    const makeStage = (
      centerOverride: Parameters<typeof makeCell>[2],
    ): DungeonRenderView =>
      buildOpenRoom(w, h, 4, 5, 4, (x, y) => (x === 6 && y === 5 ? centerOverride : undefined));

    const transitions: readonly {
      readonly label: string;
      readonly from: DungeonRenderView;
      readonly to: DungeonRenderView;
    }[] = [
      {
        label: 'reveal hidden framingMarker:vault -> visible framingMarker:vault',
        from: makeStage({ fog: 'hidden', marker: 'none', framingMarker: 'vault' }),
        to: makeStage({ fog: 'visible', marker: 'none', framingMarker: 'vault' }),
      },
      {
        label: 'claim/clear visible framingMarker:vault -> unmarked',
        from: makeStage({ fog: 'visible', marker: 'none', framingMarker: 'vault' }),
        to: makeStage({ fog: 'visible', marker: 'none' }),
      },
      {
        label: 'swap visible framingMarker:vault -> framingMarker:boss',
        from: makeStage({ fog: 'visible', marker: 'none', framingMarker: 'vault' }),
        to: makeStage({ fog: 'visible', marker: 'none', framingMarker: 'boss' }),
      },
      {
        label: 'scrub visible marker:vault -> marker:none + framingMarker:vault',
        from: makeStage({ fog: 'visible', marker: 'vault' }),
        to: makeStage({ fog: 'visible', marker: 'none', framingMarker: 'vault' }),
      },
    ];

    for (const tc of transitions) {
      disposeTileCaches();
      activeDom = installSpyDom();
      const incMain = createGeometrySpyCtx();
      drawDungeonViewport(incMain.ctx, tc.from, VIEWPORT.width, VIEWPORT.height, 0.1);
      const staticCanvas = activeDom.findStaticDungeonCanvas();
      expect(staticCanvas, `${tc.label}: static cache canvas must exist`).toBeDefined();
      if (staticCanvas === undefined) continue;

      const baseBuckets = bucketStaticOpsByTile(
        staticCanvas.spy.ops,
        drawOriginX,
        drawOriginY,
        tileSize,
      );

      staticCanvas.spy.reset();
      incMain.reset();
      drawDungeonViewport(incMain.ctx, tc.to, VIEWPORT.width, VIEWPORT.height, 0.2);
      expect(staticCanvas.spy.getSaveDepth(), tc.label).toBe(0);
      expect(incMain.getSaveDepth(), tc.label).toBe(0);
      // Must perform an incremental dirty-tile patch (clearRect > 0, no second offscreen canvas created)
      expect(staticCanvas.spy.counts.clearRect, `${tc.label}: must patch dirty tiles`).toBeGreaterThan(0);

      const patchBuckets = bucketStaticOpsByTile(
        staticCanvas.spy.ops,
        drawOriginX,
        drawOriginY,
        tileSize,
      );
      const composite = new Map<string, string[]>(baseBuckets);
      for (const [k, opsList] of patchBuckets.entries()) {
        composite.set(k, opsList);
      }

      // Cold full redraw of tc.to
      disposeTileCaches();
      activeDom.restore();
      activeDom = installSpyDom();
      const refMain = createGeometrySpyCtx();
      drawDungeonViewport(refMain.ctx, tc.to, VIEWPORT.width, VIEWPORT.height, 0.2);
      const refCanvas = activeDom.findStaticDungeonCanvas();
      expect(refCanvas).toBeDefined();
      if (refCanvas === undefined) continue;
      const refBuckets = bucketStaticOpsByTile(
        refCanvas.spy.ops,
        drawOriginX,
        drawOriginY,
        tileSize,
      );

      expect(composite.size, `${tc.label}: tile count mismatch`).toBe(refBuckets.size);
      for (const [key, expectedOps] of refBuckets.entries()) {
        expect(composite.get(key), `${tc.label}: tile (${key}) diverged from cold redraw`).toEqual(
          expectedOps,
        );
      }

      activeDom.restore();
      activeDom = null;
    }

    // Also verify zero Pass 2b animated boss seal on main viewport center tile (6,5) when marker:'none' + framingMarker:'boss'
    // (Commit 209 Pass 2a-chamber-framing legitimately emits 8 surrounding 3x3 chamber-framing rails on Floor 4,
    // strictly excluding center tile (6,5)).
    disposeTileCaches();
    activeDom = installSpyDom();
    const mainNoBossSeal = createGeometrySpyCtx();
    const plainRoom = makeStage({ fog: 'visible', marker: 'none' });
    const bossFramedOnly = makeStage({ fog: 'visible', marker: 'none', framingMarker: 'boss' });
    drawDungeonViewport(mainNoBossSeal.ctx, plainRoom, VIEWPORT.width, VIEWPORT.height, 0.3);
    const plainMainStrokeCount = mainNoBossSeal.counts.stroke;
    const plainCenterOps = bucketStaticOpsByTile(
      mainNoBossSeal.ops,
      originX,
      originY,
      tileSize,
    ).get('6,5') ?? [];

    disposeTileCaches();
    mainNoBossSeal.reset();
    drawDungeonViewport(mainNoBossSeal.ctx, bossFramedOnly, VIEWPORT.width, VIEWPORT.height, 0.3);
    const bossFramedBuckets = bucketStaticOpsByTile(
      mainNoBossSeal.ops,
      originX,
      originY,
      tileSize,
    );
    expect(
      bossFramedBuckets.get('6,5') ?? [],
      'framingMarker:"boss" with marker:"none" must NOT emit a dynamic Pass 2b boss center seal on center tile (6,5)',
    ).toEqual(plainCenterOps);
    expect(
      mainNoBossSeal.counts.stroke,
      'framingMarker:"boss" emits exactly +8 surrounding 3x3 Floor-4 chamber framing rails and 0 extra center strokes',
    ).toBe(plainMainStrokeCount + 8);
  });

  it('invalidates static signature cleanly when only framingMarker changes on irregular (non-grid) views', () => {
    activeDom = installSpyDom();
    const main = createGeometrySpyCtx();

    const makeIrregular = (framingMarker?: FramedSpecialRoomMarker): DungeonRenderView => ({
      floor: 4,
      width: 6,
      height: 6,
      playerX: 1,
      playerY: 1,
      cells: [
        // Out-of-bounds cell forces non-grid Map lookup + computeDungeonStaticSignature path
        makeCell(-1, 0, { walkable: false, fog: 'visible' }),
        makeCell(1, 1, { walkable: true, fog: 'visible' }),
        makeCell(2, 1, { walkable: true, fog: 'visible' }),
        makeCell(3, 1, { walkable: true, fog: 'visible' }),
        makeCell(1, 2, { walkable: true, fog: 'visible' }),
        makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'none', framingMarker }),
        makeCell(3, 2, { walkable: true, fog: 'visible' }),
        makeCell(1, 3, { walkable: true, fog: 'visible' }),
        makeCell(2, 3, { walkable: true, fog: 'visible' }),
        makeCell(3, 3, { walkable: true, fog: 'visible' }),
      ],
    });

    drawDungeonViewport(main.ctx, makeIrregular(undefined), VIEWPORT.width, VIEWPORT.height, 0.1);
    const sc = activeDom.findStaticDungeonCanvas();
    expect(sc).toBeDefined();
    if (sc === undefined) return;
    sc.spy.reset();

    // Changing ONLY framingMarker on an irregular view must NOT false-hit static signature cache!
    drawDungeonViewport(main.ctx, makeIrregular('vault'), VIEWPORT.width, VIEWPORT.height, 0.2);
    expect(sc.spy.counts.fillRect + sc.spy.counts.fill + sc.spy.counts.stroke).toBeGreaterThan(0);
    expect(sc.spy.getSaveDepth()).toBe(0);
  });

  it('triggers 1F drawCourtyardHearthGlowOverlay focal tier (tier=0) on scrubbed framingMarker vault/sanctuary/relic and suppresses framingMarker boss & overflow vault in Loop 4', () => {
    const theme1 = FLOOR_THEMES[1];

    // Part A: Plinth-anchor tile (3, 3) where isCourtyardPlinthAnchor(3, 3) === true
    const plinthPlain = makeCell(3, 3, { walkable: true, fog: 'visible', marker: 'none' });
    const plinthMarkerBoss = makeCell(3, 3, { walkable: true, fog: 'visible', marker: 'boss' });
    const plinthFramingBoss = makeCell(3, 3, {
      walkable: true,
      fog: 'visible',
      marker: 'none',
      framingMarker: 'boss',
    });
    const plinthMarkerVault = makeCell(3, 3, { walkable: true, fog: 'visible', marker: 'vault' });
    const plinthFramingVault = makeCell(3, 3, {
      walkable: true,
      fog: 'visible',
      marker: 'none',
      framingMarker: 'vault',
    });
    const plinthHiddenFramingVault = makeCell(3, 3, {
      walkable: true,
      fog: 'hidden',
      marker: 'none',
      framingMarker: 'vault',
    });

    const spyPlinthPlain = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(spyPlinthPlain.ctx, [plinthPlain], 0, 0, 48, theme1, 0.6, undefined, undefined, 640, 480);
    expect(spyPlinthPlain.counts.fill + spyPlinthPlain.counts.stroke).toBeGreaterThan(0);

    const spyPlinthMarkerBoss = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(spyPlinthMarkerBoss.ctx, [plinthMarkerBoss], 0, 0, 48, theme1, 0.6, undefined, undefined, 640, 480);
    expect(spyPlinthMarkerBoss.counts.fill + spyPlinthMarkerBoss.counts.stroke).toBe(0);

    const spyPlinthFramingBoss = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(spyPlinthFramingBoss.ctx, [plinthFramingBoss], 0, 0, 48, theme1, 0.6, undefined, undefined, 640, 480);
    expect(spyPlinthFramingBoss.getSaveDepth()).toBe(0);
    expect(spyPlinthFramingBoss.counts.fill + spyPlinthFramingBoss.counts.stroke).toBe(0);
    expect(serializeTileOps(spyPlinthFramingBoss.ops)).toEqual(serializeTileOps(spyPlinthMarkerBoss.ops));

    const spyPlinthMarkerVault = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(spyPlinthMarkerVault.ctx, [plinthMarkerVault], 0, 0, 48, theme1, 0.6, undefined, undefined, 640, 480);
    const spyPlinthFramingVault = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(spyPlinthFramingVault.ctx, [plinthFramingVault], 0, 0, 48, theme1, 0.6, undefined, undefined, 640, 480);
    expect(spyPlinthFramingVault.getSaveDepth()).toBe(0);
    expect(serializeTileOps(spyPlinthFramingVault.ops)).toEqual(serializeTileOps(spyPlinthMarkerVault.ops));
    expect(serializeTileOps(spyPlinthFramingVault.ops)).not.toEqual(serializeTileOps(spyPlinthPlain.ops));

    const spyHiddenVault = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(spyHiddenVault.ctx, [plinthHiddenFramingVault], 0, 0, 48, theme1, 0.6, undefined, undefined, 640, 480);
    expect(spyHiddenVault.getSaveDepth()).toBe(0);
    expect(spyHiddenVault.counts.fill + spyHiddenVault.counts.stroke).toBe(0);

    // Throwing framingMarker getter on a non-focal plinth tile must be caught cleanly in Loop 4 with saveDepth === 0
    const throwingPlinth = new Proxy(plinthPlain, {
      get(target, prop, receiver) {
        if (prop === 'framingMarker') {
          throw new Error('boom-framingMarker');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const spyThrow = createGeometrySpyCtx();
    expect(() =>
      drawCourtyardHearthGlowOverlay(spyThrow.ctx, [throwingPlinth], 0, 0, 48, theme1, 0.6, undefined, undefined, 640, 480),
    ).not.toThrow();
    expect(spyThrow.getSaveDepth()).toBe(0);

    // Overflow exclusion: >= 16 focal tiles precede a framingMarker:'vault' on plinth-anchor (3, 3);
    // Loop 4 must NOT downgrade that overflow vault into a tier-2 ambient plinth emitter.
    const focalPrefix: DungeonRenderCell[] = [];
    for (let k = 0; k < 16; k += 1) {
      focalPrefix.push(
        makeCell(k % 8, Math.floor(k / 8), {
          walkable: true,
          fog: 'visible',
          marker: 'none',
          hasLantern: true,
        }),
      );
    }
    const spyOverflowMarkerVault = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(
      spyOverflowMarkerVault.ctx,
      [...focalPrefix, plinthMarkerVault],
      0,
      0,
      48,
      theme1,
      0.6,
      undefined,
      undefined,
      640,
      480,
    );
    const spyOverflowFramingVault = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(
      spyOverflowFramingVault.ctx,
      [...focalPrefix, plinthFramingVault],
      0,
      0,
      48,
      theme1,
      0.6,
      undefined,
      undefined,
      640,
      480,
    );
    const spyOverflowPlain = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(
      spyOverflowPlain.ctx,
      [...focalPrefix, plinthPlain],
      0,
      0,
      48,
      theme1,
      0.6,
      undefined,
      undefined,
      640,
      480,
    );
    expect(serializeTileOps(spyOverflowFramingVault.ops)).toEqual(
      serializeTileOps(spyOverflowMarkerVault.ops),
    );
    expect(serializeTileOps(spyOverflowFramingVault.ops)).not.toEqual(
      serializeTileOps(spyOverflowPlain.ops),
    );

    // Part B: Non-plinth tile (2, 3) where isCourtyardPlinthAnchor(2, 3) === false
    const nonPlinthPlain = makeCell(2, 3, { walkable: true, fog: 'visible', marker: 'none' });
    const nonPlinthMarkerVault = makeCell(2, 3, { walkable: true, fog: 'visible', marker: 'vault' });
    const nonPlinthFramingVault = makeCell(2, 3, {
      walkable: true,
      fog: 'visible',
      marker: 'none',
      framingMarker: 'vault',
    });
    const nonPlinthMarkerSanctuary = makeCell(2, 3, {
      walkable: true,
      fog: 'visible',
      marker: 'sanctuary',
    });
    const nonPlinthFramingSanctuary = makeCell(2, 3, {
      walkable: true,
      fog: 'visible',
      marker: 'none',
      framingMarker: 'sanctuary',
    });
    const nonPlinthMarkerRelic = makeCell(2, 3, { walkable: true, fog: 'visible', marker: 'relic' });
    const nonPlinthFramingRelic = makeCell(2, 3, {
      walkable: true,
      fog: 'visible',
      marker: 'none',
      framingMarker: 'relic',
    });
    const nonPlinthFramingBoss = makeCell(2, 3, {
      walkable: true,
      fog: 'visible',
      marker: 'none',
      framingMarker: 'boss',
    });

    const spyNonPlinthPlain = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(spyNonPlinthPlain.ctx, [nonPlinthPlain], 0, 0, 48, theme1, 0.6, undefined, undefined, 640, 480);
    expect(spyNonPlinthPlain.counts.fill + spyNonPlinthPlain.counts.stroke).toBe(0);

    const spyNonPlinthMarkerVault = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(spyNonPlinthMarkerVault.ctx, [nonPlinthMarkerVault], 0, 0, 48, theme1, 0.6, undefined, undefined, 640, 480);
    const spyNonPlinthFramingVault = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(spyNonPlinthFramingVault.ctx, [nonPlinthFramingVault], 0, 0, 48, theme1, 0.6, undefined, undefined, 640, 480);
    expect(spyNonPlinthMarkerVault.counts.fill + spyNonPlinthMarkerVault.counts.stroke).toBeGreaterThan(0);
    expect(serializeTileOps(spyNonPlinthFramingVault.ops)).toEqual(
      serializeTileOps(spyNonPlinthMarkerVault.ops),
    );

    const spyNonPlinthMarkerSanctuary = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(spyNonPlinthMarkerSanctuary.ctx, [nonPlinthMarkerSanctuary], 0, 0, 48, theme1, 0.6, undefined, undefined, 640, 480);
    const spyNonPlinthFramingSanctuary = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(spyNonPlinthFramingSanctuary.ctx, [nonPlinthFramingSanctuary], 0, 0, 48, theme1, 0.6, undefined, undefined, 640, 480);
    expect(spyNonPlinthMarkerSanctuary.counts.fill + spyNonPlinthMarkerSanctuary.counts.stroke).toBeGreaterThan(0);
    expect(serializeTileOps(spyNonPlinthFramingSanctuary.ops)).toEqual(
      serializeTileOps(spyNonPlinthMarkerSanctuary.ops),
    );

    const spyNonPlinthMarkerRelic = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(spyNonPlinthMarkerRelic.ctx, [nonPlinthMarkerRelic], 0, 0, 48, theme1, 0.6, undefined, undefined, 640, 480);
    const spyNonPlinthFramingRelic = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(spyNonPlinthFramingRelic.ctx, [nonPlinthFramingRelic], 0, 0, 48, theme1, 0.6, undefined, undefined, 640, 480);
    expect(spyNonPlinthMarkerRelic.counts.fill + spyNonPlinthMarkerRelic.counts.stroke).toBeGreaterThan(0);
    expect(serializeTileOps(spyNonPlinthFramingRelic.ops)).toEqual(
      serializeTileOps(spyNonPlinthMarkerRelic.ops),
    );

    const spyNonPlinthFramingBoss = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(spyNonPlinthFramingBoss.ctx, [nonPlinthFramingBoss], 0, 0, 48, theme1, 0.6, undefined, undefined, 640, 480);
    expect(spyNonPlinthFramingBoss.counts.fill + spyNonPlinthFramingBoss.counts.stroke).toBe(0);
  });
});

// =============================================================================
// 5. Static Redlines, Bit-Layout Verification & Zero-Alloc Hygiene (BAD_COUNTS: 0)
// =============================================================================

describe('Static redlines, Uint16 cell-state bit layout, and zero-alloc hygiene (BAD_COUNTS: 0)', () => {
  it('enforces zero redlines, zero per-frame allocations in new helpers, and disjoint Uint16 CELL_STATE masks', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8').replace(
      /\r\n/g,
      '\n',
    );
    const themesSrc = readFileSync(
      resolve(process.cwd(), 'src/render/floorThemes.ts'),
      'utf8',
    ).replace(/\r\n/g, '\n');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-31-clip-seed-tile-and-framing-marker.test.ts'),
      'utf8',
    ).replace(/\r\n/g, '\n');

    const forbiddenShadowToken = 'shadow' + 'Blur';
    const forbiddenBareAlphaToken = '.' + 'global' + 'Alpha';
    const forbiddenGlobalAlphaRe = new RegExp('\\.' + 'global' + 'Alpha\\b');
    const forbiddenSuppressRe = new RegExp(
      '@ts-' + 'ignore|@ts-' + 'expect-error|eslint-' + 'disable',
    );
    const forbiddenNonNullRe = new RegExp('[\\w)\\]]' + '!\\s*[.[,;)]');

    // Test file self-hygiene
    expect(testSrc.includes(forbiddenShadowToken), 'test file: zero shadow blur').toBe(false);
    expect(testSrc.includes(forbiddenBareAlphaToken), 'test file: zero bare globalAlpha').toBe(
      false,
    );
    expect(testSrc, 'test file: zero ts/lint suppressions').not.toMatch(forbiddenSuppressRe);
    expect(testSrc, 'test file: zero postfix non-null assertions').not.toMatch(forbiddenNonNullRe);

    // Source files: zero shadow blur anywhere
    expect(tilesSrc.includes(forbiddenShadowToken), 'tiles.ts: zero shadow blur').toBe(false);
    expect(themesSrc.includes(forbiddenShadowToken), 'floorThemes.ts: zero shadow blur').toBe(false);

    // SCRATCH_NORMALIZED_TILE must be declared module-level ABOVE tryIncrementalStaticPatch
    const scratchIdx = tilesSrc.indexOf('const SCRATCH_NORMALIZED_TILE:');
    const patchIdx = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    expect(scratchIdx, 'SCRATCH_NORMALIZED_TILE must exist').toBeGreaterThan(-1);
    expect(scratchIdx, 'SCRATCH_NORMALIZED_TILE must be above tryIncrementalStaticPatch').toBeLessThan(
      patchIdx,
    );

    // Verify Uint16 CELL_STATE_* bit masks are pairwise disjoint and fit inside 16 bits (<= 0xFFFF)
    const masks = [
      0x0001, // WALKABLE
      0x0006, // FOG
      0x0078, // MARKER
      0x0080, // LANTERN
      0x0100, // PRESENT
      0x0600, // CORRIDOR
      0x0800, // DEFERRED_TIDE_SEAL
      0x7000, // FRAMING
    ];
    let combined = 0;
    for (const m of masks) {
      expect(combined & m, `mask 0x${m.toString(16)} must not overlap`).toBe(0);
      combined |= m;
    }
    expect(combined).toBeLessThanOrEqual(0xffff);
    expect(tilesSrc).toContain('const CELL_STATE_FRAMING_SHIFT = 12;');
    expect(tilesSrc).toContain('const CELL_STATE_FRAMING_MASK = 0x7000;');

    const targets: readonly { readonly src: string; readonly sig: string; readonly forbidWithAlpha: boolean }[] = [
      { src: tilesSrc, sig: 'function drawDungeonTileInternal(', forbidWithAlpha: false },
      { src: tilesSrc, sig: 'function encodeFramingMarkerCode(', forbidWithAlpha: true },
      { src: tilesSrc, sig: 'function resolveEffectiveFramingCodeFromState(', forbidWithAlpha: true },
      { src: tilesSrc, sig: 'function isKnownFramedSpecialRoomState(', forbidWithAlpha: true },
      { src: tilesSrc, sig: 'function isSurroundingInlayCandidateState(', forbidWithAlpha: true },
      { src: tilesSrc, sig: 'function packCellState(', forbidWithAlpha: true },
      { src: tilesSrc, sig: 'function resolveEffectiveFramingMarker(', forbidWithAlpha: true },
      { src: tilesSrc, sig: 'function resolveSurroundingSpecialRoomInlay(', forbidWithAlpha: true },
      { src: tilesSrc, sig: 'export function drawCourtyardHearthGlowOverlay(', forbidWithAlpha: true },
      { src: themesSrc, sig: 'export function hashGridSeed(', forbidWithAlpha: true },
    ];

    for (const target of targets) {
      const start = target.src.indexOf(target.sig);
      expect(start, `must define ${target.sig}`).toBeGreaterThan(-1);
      const end = target.src.indexOf('\n}\n', start + 1);
      expect(end, `must close ${target.sig}`).toBeGreaterThan(start);
      const body = target.src.slice(start, end + 2);
      const codeOnly = body
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '');

      expect(codeOnly, `${target.sig}: zero bare globalAlpha`).not.toMatch(forbiddenGlobalAlphaRe);
      if (target.forbidWithAlpha) {
        expect(codeOnly, `${target.sig}: zero withAlpha`).not.toContain('withAlpha');
      }
      expect(codeOnly, `${target.sig}: zero suppressions`).not.toMatch(forbiddenSuppressRe);
      expect(codeOnly, `${target.sig}: zero explicit any`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      expect(codeOnly, `${target.sig}: zero postfix non-null`).not.toMatch(forbiddenNonNullRe);
      expect(codeOnly, `${target.sig}: zero per-frame heap container allocs`).not.toMatch(
        /\bnew\s+(Map|Set|Array|Object)\b|\.(slice|map|filter|concat|sort)\s*\(/,
      );
    }
  });
});
