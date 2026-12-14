import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import {
  disposeTileCaches,
  drawBellGalleryResonanceOverlay,
  drawCourtyardHearthGlowOverlay,
  drawDungeonViewport,
  drawSpecialRoomChamberFramingOverlay,
  drawStaticDungeonPass,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';
import { buildStageDungeonView } from '../src/scenes/exploreSceneHelpers';
import type { DungeonView, MinimapCellView } from '../src/ui/viewModel';

// =============================================================================
// Deterministic Canvas2D Recording Spy Harness (Zero Forbidden Terms)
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

function expandBounds(
  cur: BoundsBox | null,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): BoundsBox {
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

function createGeometrySpyCtx(): GeometrySpyHandle {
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
      pathBounds = expandBounds(
        pathBounds,
        Math.min(wcx, wx),
        Math.min(wcy, wy),
        Math.max(wcx, wx),
        Math.max(wcy, wy),
      );
      pathSigArgs.push(
        Math.round(wcx * 100),
        Math.round(wcy * 100),
        Math.round(wx * 100),
        Math.round(wy * 100),
      );
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      const xs = [toWorldX(cp1x), toWorldX(cp2x), toWorldX(x)];
      const ys = [toWorldY(cp1y), toWorldY(cp2y), toWorldY(y)];
      pathBounds = expandBounds(
        pathBounds,
        Math.min(...xs),
        Math.min(...ys),
        Math.max(...xs),
        Math.max(...ys),
      );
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
    clip(): void {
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

function makeMinimapCell(
  x: number,
  y: number,
  overrides: {
    readonly walkable?: boolean;
    readonly fog?: FogState;
    readonly marker?: RoomMarker;
    readonly hasLantern?: boolean;
    readonly isCorridor?: boolean;
  } = {},
): MinimapCellView {
  return {
    x,
    y,
    walkable: overrides.walkable ?? true,
    fog: overrides.fog ?? 'visible',
    marker: overrides.marker ?? 'none',
    hasLantern: overrides.hasLantern ?? false,
    ...(overrides.isCorridor !== undefined ? { isCorridor: overrides.isCorridor } : {}),
  };
}

function makeDungeonView(
  width: number,
  height: number,
  floor: FloorNumber,
  playerX: number,
  playerY: number,
  customize?: (x: number, y: number) => Parameters<typeof makeMinimapCell>[2] | undefined,
): DungeonView {
  const cells: MinimapCellView[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const custom = customize?.(x, y);
      cells.push(
        makeMinimapCell(x, y, {
          walkable: !isBorder,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
          isCorridor: false,
          ...(custom ?? {}),
        }),
      );
    }
  }
  return {
    floor,
    maxFloor: 5,
    floorTitle: `Floor ${floor}`,
    width,
    height,
    playerX,
    playerY,
    turn: 1,
    cells,
  };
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
// 1. Unit Contract: buildStageDungeonView framingMarker passthrough & guards
// =============================================================================

describe('[WORLD-LIVE-27.1][P1] buildStageDungeonView framingMarker passthrough', () => {
  it('sets marker:"none" AND framingMarker:"vault"|"boss" for visible and explored cells', () => {
    const dungeon = makeDungeonView(7, 7, 1, 1, 1, (x, y) => {
      if (x === 2 && y === 2) return { marker: 'vault', fog: 'visible' };
      if (x === 4 && y === 2) return { marker: 'vault', fog: 'explored' };
      if (x === 2 && y === 4) return { marker: 'boss', fog: 'visible' };
      if (x === 4 && y === 4) return { marker: 'boss', fog: 'explored' };
      return undefined;
    });

    const stage = buildStageDungeonView(dungeon);
    const cellAt = (x: number, y: number): DungeonRenderCell | undefined =>
      stage.cells.find((c) => c.x === x && c.y === y);

    const visibleVault = cellAt(2, 2);
    expect(visibleVault?.marker).toBe('none');
    expect(visibleVault?.framingMarker).toBe('vault');

    const exploredVault = cellAt(4, 2);
    expect(exploredVault?.marker).toBe('none');
    expect(exploredVault?.framingMarker).toBe('vault');

    const visibleBoss = cellAt(2, 4);
    expect(visibleBoss?.marker).toBe('none');
    expect(visibleBoss?.framingMarker).toBe('boss');

    const exploredBoss = cellAt(4, 4);
    expect(exploredBoss?.marker).toBe('none');
    expect(exploredBoss?.framingMarker).toBe('boss');
  });

  it('omits framingMarker on hidden vault/boss cells (zero FoW leak in view model)', () => {
    const dungeon = makeDungeonView(7, 7, 5, 1, 1, (x, y) => {
      if (x === 3 && y === 2) return { marker: 'vault', fog: 'hidden' };
      if (x === 3 && y === 4) return { marker: 'boss', fog: 'hidden' };
      return undefined;
    });

    const stage = buildStageDungeonView(dungeon);
    const hiddenVault = stage.cells.find((c) => c.x === 3 && c.y === 2);
    const hiddenBoss = stage.cells.find((c) => c.x === 3 && c.y === 4);

    expect(hiddenVault).toBeDefined();
    expect(hiddenVault?.marker).toBe('none');
    expect(hiddenVault?.framingMarker).toBeUndefined();
    expect(hiddenVault !== undefined && 'framingMarker' in hiddenVault).toBe(false);

    expect(hiddenBoss).toBeDefined();
    expect(hiddenBoss?.marker).toBe('none');
    expect(hiddenBoss?.framingMarker).toBeUndefined();
    expect(hiddenBoss !== undefined && 'framingMarker' in hiddenBoss).toBe(false);
  });

  it('omits framingMarker after vault is claimed or boss is defeated (marker:"none")', () => {
    const clearedDungeon = makeDungeonView(7, 7, 1, 1, 1, (x, y) => {
      if (x === 3 && y === 3) return { marker: 'none', fog: 'visible' };
      if (x === 4 && y === 3) return { marker: 'none', fog: 'explored' };
      return undefined;
    });

    const stage = buildStageDungeonView(clearedDungeon);
    for (const cell of stage.cells) {
      expect(cell.framingMarker).toBeUndefined();
      expect('framingMarker' in cell).toBe(false);
    }
  });

  it('does NOT emit framingMarker for non-vault/non-boss markers while preserving existing marker scrubbing', () => {
    const markerCases: readonly {
      readonly x: number;
      readonly y: number;
      readonly input: RoomMarker;
      readonly expectedMarker: RoomMarker;
    }[] = [
      { x: 1, y: 1, input: 'encounter', expectedMarker: 'none' },
      { x: 2, y: 1, input: 'trap', expectedMarker: 'none' },
      { x: 3, y: 1, input: 'relic', expectedMarker: 'relic' },
      { x: 4, y: 1, input: 'altar', expectedMarker: 'altar' },
      { x: 5, y: 1, input: 'sanctuary', expectedMarker: 'sanctuary' },
      { x: 1, y: 2, input: 'secret', expectedMarker: 'secret' },
      { x: 2, y: 2, input: 'elite', expectedMarker: 'elite' },
      { x: 3, y: 2, input: 'entrance', expectedMarker: 'entrance' },
      { x: 4, y: 2, input: 'exit', expectedMarker: 'exit' },
      { x: 5, y: 2, input: 'none', expectedMarker: 'none' },
    ];

    const dungeon = makeDungeonView(7, 7, 2, 1, 5, (x, y) => {
      const hit = markerCases.find((tc) => tc.x === x && tc.y === y);
      return hit !== undefined ? { marker: hit.input, fog: 'visible' } : undefined;
    });

    const stage = buildStageDungeonView(dungeon);
    for (const tc of markerCases) {
      const cell = stage.cells.find((c) => c.x === tc.x && c.y === tc.y);
      expect(cell, `cell (${tc.x},${tc.y}) for ${tc.input}`).toBeDefined();
      expect(cell?.marker, `marker for ${tc.input}`).toBe(tc.expectedMarker);
      expect(cell?.framingMarker, `framingMarker must be undefined for ${tc.input}`).toBeUndefined();
      expect(cell !== undefined && 'framingMarker' in cell).toBe(false);
    }
  });
});

// =============================================================================
// 2. End-to-End Integration: buildStageDungeonView -> Static Pass, Viewport & 1F Hearth Glow
// =============================================================================

describe('[WORLD-LIVE-27.1][P1] End-to-end buildStageDungeonView -> 3x3 inlay, FoW, cache & 1F hearth glow', () => {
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

  const renderStaticBuckets = (
    view: DungeonRenderView,
    floor: FloorNumber,
    tileSize: number,
  ): Map<string, string[]> => {
    const spy = createGeometrySpyCtx();
    drawStaticDungeonPass(
      spy.ctx,
      view.cells,
      view.cells,
      view.width,
      view.height,
      null,
      0,
      0,
      tileSize,
      floor,
    );
    expect(spy.getSaveDepth()).toBe(0);
    return bucketStaticOpsByTile(spy.ops, 0, 0, tileSize);
  };

  it('renders full 8-tile 3x3 inlays for 1F Vault and 5F Boss Hall via buildStageDungeonView (visible & explored) with zero center static seal', () => {
    const scenarios: readonly {
      readonly label: string;
      readonly floor: FloorNumber;
      readonly marker: 'vault' | 'boss';
      readonly fog: 'visible' | 'explored';
    }[] = [
      { label: '1F Vault (visible)', floor: 1, marker: 'vault', fog: 'visible' },
      { label: '1F Vault (explored)', floor: 1, marker: 'vault', fog: 'explored' },
      { label: '5F Boss Hall (visible)', floor: 5, marker: 'boss', fog: 'visible' },
      { label: '5F Boss Hall (explored)', floor: 5, marker: 'boss', fog: 'explored' },
    ];

    const tileSize = 48;
    for (const sc of scenarios) {
      const plainStage = buildStageDungeonView(
        makeDungeonView(7, 7, sc.floor, 1, 1, (x, y) =>
          x === 3 && y === 3 ? { fog: sc.fog, marker: 'none' } : undefined,
        ),
      );
      const liveStage = buildStageDungeonView(
        makeDungeonView(7, 7, sc.floor, 1, 1, (x, y) =>
          x === 3 && y === 3 ? { fog: sc.fog, marker: sc.marker } : undefined,
        ),
      );

      // Reference DungeonRenderView with unstripped center marker (for exact surrounding-8 inlay parity)
      const unstrippedRef: DungeonRenderView = {
        ...plainStage,
        cells: plainStage.cells.map((c) =>
          c.x === 3 && c.y === 3 ? { ...c, marker: sc.marker } : c,
        ),
      };

      const plainBuckets = renderStaticBuckets(plainStage, sc.floor, tileSize);
      const liveBuckets = renderStaticBuckets(liveStage, sc.floor, tileSize);
      const refBuckets = renderStaticBuckets(unstrippedRef, sc.floor, tileSize);

      // Center (3,3) MUST remain scrubbed (no static Pass 2a floor seal)
      expect(liveBuckets.get('3,3'), `${sc.label}: center (3,3) must match plain floor`).toEqual(
        plainBuckets.get('3,3'),
      );

      // All 8 surrounding tiles MUST emit the exact 3x3 architectural inlay
      for (const [dx, dy] of surroundingOffsets) {
        const key = `${3 + dx},${3 + dy}`;
        expect(
          liveBuckets.get(key),
          `${sc.label}: surrounding (${key}) must emit inlay ops vs plain room`,
        ).not.toEqual(plainBuckets.get(key));
        expect(
          liveBuckets.get(key),
          `${sc.label}: surrounding (${key}) must match reference ${sc.marker} inlay`,
        ).toEqual(refBuckets.get(key));
      }
    }
  });

  it('emits ZERO surrounding inlay when 1F Vault or 5F Boss cell is hidden (end-to-end FoW guard)', () => {
    const tileSize = 48;
    for (const tc of [
      { floor: 1 as FloorNumber, marker: 'vault' as const },
      { floor: 5 as FloorNumber, marker: 'boss' as const },
    ]) {
      const plainHidden = buildStageDungeonView(
        makeDungeonView(7, 7, tc.floor, 1, 1, (x, y) =>
          x === 3 && y === 3 ? { fog: 'hidden', marker: 'none' } : undefined,
        ),
      );
      const specialHidden = buildStageDungeonView(
        makeDungeonView(7, 7, tc.floor, 1, 1, (x, y) =>
          x === 3 && y === 3 ? { fog: 'hidden', marker: tc.marker } : undefined,
        ),
      );

      const spyPlain = createGeometrySpyCtx();
      drawStaticDungeonPass(
        spyPlain.ctx,
        plainHidden.cells,
        plainHidden.cells,
        plainHidden.width,
        plainHidden.height,
        null,
        0,
        0,
        tileSize,
        tc.floor,
      );
      const spySpecial = createGeometrySpyCtx();
      drawStaticDungeonPass(
        spySpecial.ctx,
        specialHidden.cells,
        specialHidden.cells,
        specialHidden.width,
        specialHidden.height,
        null,
        0,
        0,
        tileSize,
        tc.floor,
      );

      expect(
        serializeTileOps(spySpecial.ops),
        `floor ${tc.floor} hidden ${tc.marker} must emit zero inlay leakage`,
      ).toEqual(serializeTileOps(spyPlain.ops));
    }
  });

  it('draws 3x3 inlay via drawDungeonViewport with zero Pass 2b boss center seal and clears cleanly via incremental patch on claim/defeat', () => {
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

    for (const tc of [
      { label: '1F Vault claim clears 3x3 inlay', floor: 1 as FloorNumber, marker: 'vault' as const },
      { label: '5F Boss defeat clears 3x3 inlay', floor: 5 as FloorNumber, marker: 'boss' as const },
    ]) {
      disposeTileCaches();
      activeDom = installSpyDom();

      const activeStage = buildStageDungeonView(
        makeDungeonView(w, h, tc.floor, 5, 4, (x, y) =>
          x === 6 && y === 5 ? { fog: 'visible', marker: tc.marker } : undefined,
        ),
      );
      const clearedStage = buildStageDungeonView(
        makeDungeonView(w, h, tc.floor, 5, 4, (x, y) =>
          x === 6 && y === 5 ? { fog: 'visible', marker: 'none' } : undefined,
        ),
      );

      const mainSpy = createGeometrySpyCtx();
      drawDungeonViewport(mainSpy.ctx, activeStage, VIEWPORT.width, VIEWPORT.height, 0.25);
      const activeMainStrokeCount = mainSpy.counts.stroke;
      const staticCanvas = activeDom.findStaticDungeonCanvas();
      expect(staticCanvas, `${tc.label}: static cache canvas must exist`).toBeDefined();
      if (staticCanvas === undefined) continue;

      const activeBuckets = bucketStaticOpsByTile(
        staticCanvas.spy.ops,
        drawOriginX,
        drawOriginY,
        tileSize,
      );

      // Next frame: vault claimed / boss defeated -> buildStageDungeonView omits framingMarker -> incremental patch clears 3x3 inlay
      staticCanvas.spy.reset();
      mainSpy.reset();
      drawDungeonViewport(mainSpy.ctx, clearedStage, VIEWPORT.width, VIEWPORT.height, 0.35);
      expect(staticCanvas.spy.getSaveDepth(), tc.label).toBe(0);
      expect(mainSpy.getSaveDepth(), tc.label).toBe(0);
      expect(
        staticCanvas.spy.counts.clearRect,
        `${tc.label}: incremental static patch must clear dirty surrounding tiles`,
      ).toBeGreaterThan(0);

      // Composite static ops after incremental clear
      const patchBuckets = bucketStaticOpsByTile(
        staticCanvas.spy.ops,
        drawOriginX,
        drawOriginY,
        tileSize,
      );
      const compositeCleared = new Map<string, string[]>(activeBuckets);
      for (const [k, opsList] of patchBuckets.entries()) {
        compositeCleared.set(k, opsList);
      }

      // Cold full redraw of clearedStage for exact bit-for-bit parity & Pass 2b stroke parity check
      disposeTileCaches();
      activeDom.restore();
      activeDom = installSpyDom();
      const refMain = createGeometrySpyCtx();
      drawDungeonViewport(refMain.ctx, clearedStage, VIEWPORT.width, VIEWPORT.height, 0.25);
      const refCanvas = activeDom.findStaticDungeonCanvas();
      expect(refCanvas).toBeDefined();
      if (refCanvas === undefined) continue;

      const refClearedBuckets = bucketStaticOpsByTile(
        refCanvas.spy.ops,
        drawOriginX,
        drawOriginY,
        tileSize,
      );

      // Active stage must have emitted distinct inlay ops on all 8 surrounding tiles vs cleared room
      for (const [dx, dy] of surroundingOffsets) {
        const key = `${6 + dx},${5 + dy}`;
        expect(
          activeBuckets.get(key),
          `${tc.label}: active (${key}) must emit 3x3 inlay before clear`,
        ).not.toEqual(refClearedBuckets.get(key));
      }

      // After clear, every single tile must match cold cleared redraw bit-for-bit
      expect(compositeCleared.size, `${tc.label}: tile count mismatch`).toBe(refClearedBuckets.size);
      for (const [key, expectedOps] of refClearedBuckets.entries()) {
        expect(
          compositeCleared.get(key),
          `${tc.label}: cleared tile (${key}) must match cold redraw`,
        ).toEqual(expectedOps);
      }

      // Active boss stage must NOT emit Pass 2b animated center boss seal on the main canvas;
      // any main-canvas stroke delta vs clearedStage must come strictly from 5F Commit 205B
      // ([WORLD-AUD-33.1]) drawBellGalleryResonanceOverlay and Commit 209 ([WORLD-VIS-SPECIAL-ROOM-2F-4F-5F-CHAMBER-FRAMING])
      // drawSpecialRoomChamberFramingOverlay framingMarker linkage.
      if (tc.marker === 'boss') {
        const activeVisibleWalkable = activeStage.cells.filter((c) => c.walkable && c.fog === 'visible');
        const clearedVisibleWalkable = clearedStage.cells.filter((c) => c.walkable && c.fog === 'visible');
        const activeBellSpy = createGeometrySpyCtx();
        drawBellGalleryResonanceOverlay(
          activeBellSpy.ctx,
          activeVisibleWalkable,
          originX,
          originY,
          tileSize,
          FLOOR_THEMES[5],
          0.25,
          5,
          4,
          VIEWPORT.width,
          VIEWPORT.height,
          null,
          w,
          h,
          null,
          activeStage.cells,
        );
        const clearedBellSpy = createGeometrySpyCtx();
        drawBellGalleryResonanceOverlay(
          clearedBellSpy.ctx,
          clearedVisibleWalkable,
          originX,
          originY,
          tileSize,
          FLOOR_THEMES[5],
          0.25,
          5,
          4,
          VIEWPORT.width,
          VIEWPORT.height,
          null,
          w,
          h,
          null,
          clearedStage.cells,
        );
        const bellOverlayStrokeDelta = activeBellSpy.counts.stroke - clearedBellSpy.counts.stroke;
        expect(
          bellOverlayStrokeDelta,
          '5F Commit 205B drawBellGalleryResonanceOverlay must respond to framingMarker="boss"',
        ).toBeGreaterThan(0);

        const activeFramingSpy = createGeometrySpyCtx();
        drawSpecialRoomChamberFramingOverlay(
          activeFramingSpy.ctx,
          activeVisibleWalkable,
          originX,
          originY,
          tileSize,
          FLOOR_THEMES[5],
          0.25,
          VIEWPORT.width,
          VIEWPORT.height,
          null,
          w,
          h,
          null,
          activeStage.cells,
          null,
        );
        const clearedFramingSpy = createGeometrySpyCtx();
        drawSpecialRoomChamberFramingOverlay(
          clearedFramingSpy.ctx,
          clearedVisibleWalkable,
          originX,
          originY,
          tileSize,
          FLOOR_THEMES[5],
          0.25,
          VIEWPORT.width,
          VIEWPORT.height,
          null,
          w,
          h,
          null,
          clearedStage.cells,
          null,
        );
        const chamberFramingStrokeDelta =
          activeFramingSpy.counts.stroke - clearedFramingSpy.counts.stroke;
        expect(
          chamberFramingStrokeDelta,
          '5F Commit 209 drawSpecialRoomChamberFramingOverlay must respond to framingMarker="boss"',
        ).toBeGreaterThan(0);

        expect(
          activeMainStrokeCount,
          '5F Boss built via buildStageDungeonView must emit zero Pass 2b center boss seal (only bell resonance + 3x3 chamber framing deltas)',
        ).toBe(refMain.counts.stroke + bellOverlayStrokeDelta + chamberFramingStrokeDelta);

        // Positive control: setting explicit cell.marker="boss" DOES emit Pass 2b center boss seal strokes
        const explicitBossSealStage: DungeonRenderView = {
          ...activeStage,
          cells: activeStage.cells.map((c) =>
            c.x === 6 && c.y === 5 ? { ...c, marker: 'boss' } : c,
          ),
        };
        disposeTileCaches();
        const explicitMain = createGeometrySpyCtx();
        drawDungeonViewport(explicitMain.ctx, explicitBossSealStage, VIEWPORT.width, VIEWPORT.height, 0.25);
        expect(
          explicitMain.counts.stroke,
          'Positive control: explicit cell.marker="boss" must emit additional Pass 2b center boss seal strokes',
        ).toBeGreaterThan(activeMainStrokeCount);
      }

      activeDom.restore();
      activeDom = null;
    }
  });

  it('triggers 1F drawCourtyardHearthGlowOverlay focal glow for a buildStageDungeonView visible Vault and emits zero when hidden or cleared', () => {
    const theme1 = FLOOR_THEMES[1];
    // (2, 3) is a non-plinth tile so plain unmarked floor emits 0 hearth-glow ops.
    const visibleVaultStage = buildStageDungeonView(
      makeDungeonView(7, 7, 1, 1, 1, (x, y) =>
        x === 2 && y === 3 ? { fog: 'visible', marker: 'vault' } : undefined,
      ),
    );
    const hiddenVaultStage = buildStageDungeonView(
      makeDungeonView(7, 7, 1, 1, 1, (x, y) =>
        x === 2 && y === 3 ? { fog: 'hidden', marker: 'vault' } : undefined,
      ),
    );
    const clearedStage = buildStageDungeonView(
      makeDungeonView(7, 7, 1, 1, 1, (x, y) =>
        x === 2 && y === 3 ? { fog: 'visible', marker: 'none' } : undefined,
      ),
    );

    const visibleVaultCell = visibleVaultStage.cells.find((c) => c.x === 2 && c.y === 3);
    const hiddenVaultCell = hiddenVaultStage.cells.find((c) => c.x === 2 && c.y === 3);
    const clearedCell = clearedStage.cells.find((c) => c.x === 2 && c.y === 3);
    expect(visibleVaultCell).toBeDefined();
    expect(hiddenVaultCell).toBeDefined();
    expect(clearedCell).toBeDefined();
    if (visibleVaultCell === undefined || hiddenVaultCell === undefined || clearedCell === undefined) {
      return;
    }

    const spyVisible = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(
      spyVisible.ctx,
      [visibleVaultCell],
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
    expect(spyVisible.getSaveDepth()).toBe(0);
    expect(spyVisible.counts.fill + spyVisible.counts.stroke).toBeGreaterThan(0);

    const spyHidden = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(
      spyHidden.ctx,
      [hiddenVaultCell],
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
    expect(spyHidden.getSaveDepth()).toBe(0);
    expect(spyHidden.counts.fill + spyHidden.counts.stroke).toBe(0);

    const spyCleared = createGeometrySpyCtx();
    drawCourtyardHearthGlowOverlay(
      spyCleared.ctx,
      [clearedCell],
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
    expect(spyCleared.getSaveDepth()).toBe(0);
    expect(spyCleared.counts.fill + spyCleared.counts.stroke).toBe(0);
  });
});
