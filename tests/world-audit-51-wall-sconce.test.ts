import { afterEach, describe, expect, it } from 'vitest';

import type { FogState, RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE, withAlpha } from '../src/render/palette';
import {
  EXPLORED_WALL_FOG_ALPHA,
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  drawStaticDungeonPass,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];
const WALL_MARKERS: readonly Exclude<RoomMarker, 'none'>[] = ['secret', 'boss', 'vault'];
const SMALL_TILE_SIZES = [12, 14, 16, 20, 23] as const;
const CONTROL_TILE_SIZES = [24, 48, 64] as const;

interface Point2D {
  readonly x: number;
  readonly y: number;
}

interface ArcCenter {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

interface ClipBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface PaintRecord {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect' | 'drawImage';
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly exactMinX: number;
  readonly exactMaxX: number;
  readonly exactMinY: number;
  readonly exactMaxY: number;
  readonly arcCenters: readonly ArcCenter[];
  readonly clipBox: ClipBox | null;
}

interface SpyCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: PaintRecord[];
  readonly getSaveDepth: () => number;
  readonly getDrawImageCount: () => number;
  readonly reset: () => void;
}

function createGeometrySpyCtx(): SpyCtxHandle {
  const paints: PaintRecord[] = [];

  interface StateFrame {
    readonly fillStyle: unknown;
    readonly strokeStyle: unknown;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly miterLimit: number;
    readonly globalAlpha: number;
    readonly globalCompositeOperation: string;
    readonly tx: number;
    readonly ty: number;
    readonly sx: number;
    readonly sy: number;
    readonly clipBox: ClipBox | null;
  }

  interface SubpathPoints {
    readonly pts: Point2D[];
    closed: boolean;
  }

  const stack: StateFrame[] = [];
  let saveDepth = 0;
  let drawImageCount = 0;
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let miterLimit = 10;
  let globalAlpha = 1;
  let globalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let clipBox: ClipBox | null = null;

  let pathMinX = Number.POSITIVE_INFINITY;
  let pathMaxX = Number.NEGATIVE_INFINITY;
  let pathMinY = Number.POSITIVE_INFINITY;
  let pathMaxY = Number.NEGATIVE_INFINITY;
  let pathArcs: ArcCenter[] = [];
  let pathSubpaths: SubpathPoints[] = [];
  let currentSubpath: SubpathPoints | null = null;
  let pathRects: ClipBox[] = [];

  const resetPath = (): void => {
    pathMinX = Number.POSITIVE_INFINITY;
    pathMaxX = Number.NEGATIVE_INFINITY;
    pathMinY = Number.POSITIVE_INFINITY;
    pathMaxY = Number.NEGATIVE_INFINITY;
    pathArcs = [];
    pathSubpaths = [];
    currentSubpath = null;
    pathRects = [];
  };

  const trackPoint = (wx: number, wy: number): void => {
    if (wx < pathMinX) pathMinX = wx;
    if (wx > pathMaxX) pathMaxX = wx;
    if (wy < pathMinY) pathMinY = wy;
    if (wy > pathMaxY) pathMaxY = wy;
  };

  const pushVertex = (wx: number, wy: number, startNew: boolean): void => {
    trackPoint(wx, wy);
    if (startNew || currentSubpath === null) {
      currentSubpath = { pts: [{ x: wx, y: wy }], closed: false };
      pathSubpaths.push(currentSubpath);
    } else {
      currentSubpath.pts.push({ x: wx, y: wy });
    }
  };

  const computeExactStrokeBounds = (): {
    readonly minX: number;
    readonly maxX: number;
    readonly minY: number;
    readonly maxY: number;
  } => {
    const half = lineWidth * 0.5;
    let exMinX = pathMinX - half;
    let exMaxX = pathMaxX + half;
    let exMinY = pathMinY - half;
    let exMaxY = pathMaxY + half;
    const expand = (wx: number, wy: number): void => {
      if (wx < exMinX) exMinX = wx;
      if (wx > exMaxX) exMaxX = wx;
      if (wy < exMinY) exMinY = wy;
      if (wy > exMaxY) exMaxY = wy;
    };
    for (const sp of pathSubpaths) {
      const pts = sp.pts;
      const n = pts.length;
      for (let i = 0; i < n; i += 1) {
        const p = pts[i];
        if (p === undefined) continue;
        if (!sp.closed && (i === 0 || i === n - 1) && n >= 2) {
          const nb = i === 0 ? pts[1] : pts[n - 2];
          if (nb !== undefined && lineCap === 'square') {
            const dx = p.x - nb.x;
            const dy = p.y - nb.y;
            const len = Math.hypot(dx, dy) || 1;
            const ux = dx / len;
            const uy = dy / len;
            const nx = -uy;
            const ny = ux;
            expand(p.x + (ux + nx) * half, p.y + (uy + ny) * half);
            expand(p.x + (ux - nx) * half, p.y + (uy - ny) * half);
          }
        } else if (n >= 3 && (sp.closed || (i > 0 && i < n - 1)) && lineJoin === 'miter') {
          const prev = pts[(i - 1 + n) % n];
          const next = pts[(i + 1) % n];
          if (prev !== undefined && next !== undefined) {
            const v1x = p.x - prev.x;
            const v1y = p.y - prev.y;
            const v2x = next.x - p.x;
            const v2y = next.y - p.y;
            const l1 = Math.hypot(v1x, v1y);
            const l2 = Math.hypot(v2x, v2y);
            if (l1 > 1e-6 && l2 > 1e-6) {
              const u1x = v1x / l1;
              const u1y = v1y / l1;
              const u2x = v2x / l2;
              const u2y = v2y / l2;
              const dot = -(u1x * u2x + u1y * u2y);
              const sinHalf = Math.sqrt(Math.max(0, (1 - dot) * 0.5));
              if (sinHalf > 1e-4 && 1 / sinHalf <= miterLimit) {
                const mLen = half / sinHalf;
                const bx = u1x - u2x;
                const by = u1y - u2y;
                const bl = Math.hypot(bx, by);
                if (bl > 1e-6) {
                  expand(p.x + (bx / bl) * mLen, p.y + (by / bl) * mLen);
                }
              }
            }
          }
        }
      }
    }
    return { minX: exMinX, maxX: exMaxX, minY: exMinY, maxY: exMaxY };
  };

  const formatStyle = (s: unknown): string => {
    if (typeof s === 'string') return s;
    if (s !== null && typeof s === 'object' && '__gradKey' in s) {
      return String((s as { readonly __gradKey: string }).__gradKey);
    }
    return 'obj';
  };

  const ctx = {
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
    get miterLimit(): number {
      return miterLimit;
    },
    set miterLimit(v: number) {
      miterLimit = v;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get globalCompositeOperation(): string {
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
        miterLimit,
        globalAlpha,
        globalCompositeOperation,
        tx,
        ty,
        sx,
        sy,
        clipBox,
      });
    },
    restore(): void {
      saveDepth -= 1;
      const frame = stack.pop();
      if (frame !== undefined) {
        fillStyle = frame.fillStyle;
        strokeStyle = frame.strokeStyle;
        lineWidth = frame.lineWidth;
        lineCap = frame.lineCap;
        lineJoin = frame.lineJoin;
        miterLimit = frame.miterLimit;
        globalAlpha = frame.globalAlpha;
        globalCompositeOperation = frame.globalCompositeOperation;
        tx = frame.tx;
        ty = frame.ty;
        sx = frame.sx;
        sy = frame.sy;
        clipBox = frame.clipBox;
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
    setLineDash(): void {},
    beginPath(): void {
      resetPath();
    },
    closePath(): void {
      if (currentSubpath !== null) {
        currentSubpath.closed = true;
      }
    },
    clip(): void {
      if (pathRects.length === 1) {
        clipBox = pathRects[0] ?? null;
      }
    },
    moveTo(x: number, y: number): void {
      pushVertex(tx + x * sx, ty + y * sy, true);
    },
    lineTo(x: number, y: number): void {
      pushVertex(tx + x * sx, ty + y * sy, false);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      const p0 =
        currentSubpath !== null && currentSubpath.pts.length > 0
          ? currentSubpath.pts[currentSubpath.pts.length - 1]
          : undefined;
      const wcpx = tx + cpx * sx;
      const wcpy = ty + cpy * sy;
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      if (p0 !== undefined) {
        for (let i = 1; i <= 12; i += 1) {
          const u = i / 12;
          const inv = 1 - u;
          trackPoint(
            inv * inv * p0.x + 2 * inv * u * wcpx + u * u * wx,
            inv * inv * p0.y + 2 * inv * u * wcpy + u * u * wy,
          );
        }
      }
      pushVertex(wx, wy, false);
    },
    arc(cx: number, cy: number, r: number, startAngle: number, endAngle: number): void {
      const wcx = tx + cx * sx;
      const wcy = ty + cy * sy;
      const rx = r * Math.abs(sx);
      const ry = r * Math.abs(sy);
      pathArcs.push({ x: wcx, y: wcy, r: Math.max(rx, ry) });
      const steps = 24;
      const span = endAngle - startAngle;
      for (let i = 0; i <= steps; i += 1) {
        const a = startAngle + (span * i) / steps;
        trackPoint(wcx + Math.cos(a) * rx, wcy + Math.sin(a) * ry);
      }
    },
    rect(x: number, y: number, w: number, h: number): void {
      const wx0 = tx + x * sx;
      const wy0 = ty + y * sy;
      const wx1 = tx + (x + w) * sx;
      const wy1 = ty + (y + h) * sy;
      const minX = Math.min(wx0, wx1);
      const minY = Math.min(wy0, wy1);
      pathRects.push({ x: minX, y: minY, w: Math.abs(wx1 - wx0), h: Math.abs(wy1 - wy0) });
      trackPoint(wx0, wy0);
      trackPoint(wx1, wy1);
    },
    fill(): void {
      paints.push({
        op: 'fill',
        style: formatStyle(fillStyle),
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        minX: pathMinX,
        maxX: pathMaxX,
        minY: pathMinY,
        maxY: pathMaxY,
        exactMinX: pathMinX,
        exactMaxX: pathMaxX,
        exactMinY: pathMinY,
        exactMaxY: pathMaxY,
        arcCenters: pathArcs.slice(),
        clipBox,
      });
    },
    stroke(): void {
      const exact = computeExactStrokeBounds();
      paints.push({
        op: 'stroke',
        style: formatStyle(strokeStyle),
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        minX: pathMinX,
        maxX: pathMaxX,
        minY: pathMinY,
        maxY: pathMaxY,
        exactMinX: exact.minX,
        exactMaxX: exact.maxX,
        exactMinY: exact.minY,
        exactMaxY: exact.maxY,
        arcCenters: pathArcs.slice(),
        clipBox,
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      const wx0 = tx + x * sx;
      const wy0 = ty + y * sy;
      const wx1 = tx + (x + w) * sx;
      const wy1 = ty + (y + h) * sy;
      const minX = Math.min(wx0, wx1);
      const maxX = Math.max(wx0, wx1);
      const minY = Math.min(wy0, wy1);
      const maxY = Math.max(wy0, wy1);
      paints.push({
        op: 'fillRect',
        style: formatStyle(fillStyle),
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        minX,
        maxX,
        minY,
        maxY,
        exactMinX: minX,
        exactMaxX: maxX,
        exactMinY: minY,
        exactMaxY: maxY,
        arcCenters: [],
        clipBox,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      const wx0 = tx + x * sx;
      const wy0 = ty + y * sy;
      const wx1 = tx + (x + w) * sx;
      const wy1 = ty + (y + h) * sx;
      const minX = Math.min(wx0, wx1);
      const maxX = Math.max(wx0, wx1);
      const minY = Math.min(wy0, wy1);
      const maxY = Math.max(wy0, wy1);
      const half = lineWidth * 0.5;
      paints.push({
        op: 'strokeRect',
        style: formatStyle(strokeStyle),
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        minX,
        maxX,
        minY,
        maxY,
        exactMinX: minX - half,
        exactMaxX: maxX + half,
        exactMinY: minY - half,
        exactMaxY: maxY + half,
        arcCenters: [],
        clipBox,
      });
    },
    clearRect(): void {},
    drawImage(_img: unknown, dx: number, dy: number, dw?: number, dh?: number): void {
      drawImageCount += 1;
      const w = dw ?? 0;
      const h = dh ?? 0;
      const minX = tx + dx * sx;
      const minY = ty + dy * sy;
      const maxX = minX + w * sx;
      const maxY = minY + h * sy;
      paints.push({
        op: 'drawImage',
        style: 'drawImage',
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        minX,
        maxX,
        minY,
        maxY,
        exactMinX: minX,
        exactMaxX: maxX,
        exactMinY: minY,
        exactMaxY: maxY,
        arcCenters: [],
        clipBox,
      });
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      return {
        __gradKey: `lin(${x0.toFixed(1)},${y0.toFixed(1)},${x1.toFixed(1)},${y1.toFixed(1)})`,
        addColorStop(): void {},
      };
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      return {
        __gradKey: `rad(${x0.toFixed(1)},${y0.toFixed(1)},${r0.toFixed(1)},${x1.toFixed(1)},${y1.toFixed(1)},${r1.toFixed(1)})`,
        addColorStop(): void {},
      };
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    paints,
    getSaveDepth: () => saveDepth,
    getDrawImageCount: () => drawImageCount,
    reset: () => {
      paints.length = 0;
      drawImageCount = 0;
    },
  };
}

interface MockOffscreenCanvas {
  width: number;
  height: number;
  readonly spy: SpyCtxHandle;
  getContext: (kind: string) => CanvasRenderingContext2D | null;
}

const ORIGINAL_DOCUMENT_DESC = Object.getOwnPropertyDescriptor(globalThis, 'document');

function installMockOffscreenDocument(): { readonly canvases: MockOffscreenCanvas[] } {
  const canvases: MockOffscreenCanvas[] = [];
  const doc = {
    createElement(tag: string): MockOffscreenCanvas {
      if (tag !== 'canvas') {
        throw new Error(`Unexpected tag: ${tag}`);
      }
      const spy = createGeometrySpyCtx();
      const canvas: MockOffscreenCanvas = {
        width: 0,
        height: 0,
        spy,
        getContext(kind: string): CanvasRenderingContext2D | null {
          return kind === '2d' ? spy.ctx : null;
        },
      };
      canvases.push(canvas);
      return canvas;
    },
  };
  Object.defineProperty(globalThis, 'document', {
    value: doc,
    configurable: true,
    writable: true,
  });
  return { canvases };
}

function restoreDocument(): void {
  if (ORIGINAL_DOCUMENT_DESC !== undefined) {
    Object.defineProperty(globalThis, 'document', ORIGINAL_DOCUMENT_DESC);
  } else {
    Reflect.deleteProperty(globalThis, 'document');
  }
}

function findSconceCoreArcs(
  paints: readonly PaintRecord[],
  floor: FloorNumber,
  fog: FogState,
): ArcCenter[] {
  const p = FLOOR_THEMES[floor].palette;
  const primary = fog === 'visible' ? p.lanternCorePrimary : p.lanternCoreMuted;
  const secondary = fog === 'visible' ? p.lanternCoreBright : p.lanternCorePrimary;
  const out: ArcCenter[] = [];
  for (const paint of paints) {
    if (
      paint.op === 'fill' &&
      paint.arcCenters.length === 1 &&
      (paint.style === primary || paint.style === secondary)
    ) {
      const arc = paint.arcCenters[0];
      if (arc !== undefined) {
        out.push(arc);
      }
    }
  }
  return out;
}

function findSconceEavesPaint(
  paints: readonly PaintRecord[],
  floor: FloorNumber,
): PaintRecord | undefined {
  const eavesStyle = withAlpha(FLOOR_THEMES[floor].palette.wallTrimStrong, 0.78);
  return paints.find((paint) => paint.op === 'stroke' && paint.style === eavesStyle);
}

function findWallSealBezelBackingPaints(
  paints: readonly PaintRecord[],
  floor: FloorNumber,
): PaintRecord[] {
  const backingStyle = withAlpha(FLOOR_THEMES[floor].palette.abyssBg, 0.56);
  return paints.filter(
    (paint) => paint.op === 'fill' && paint.style === backingStyle && paint.arcCenters.length === 1,
  );
}

/**
 * Selects strictly the paints clipped to the exact tile box `(tx, ty, tileSize, tileSize)`.
 * Both Pass 1 (`drawDungeonTileInternal`) and Pass 2a (`drawWallRoomSeal`) clip to this exact rect,
 * so neighboring tiles' border strokes can never bleed into the filter.
 */
function filterTileClippedPaints(
  paints: readonly PaintRecord[],
  tx: number,
  ty: number,
  tileSize: number,
): PaintRecord[] {
  return paints.filter(
    (p) =>
      p.clipBox !== null &&
      Math.abs(p.clipBox.x - tx) < 1e-4 &&
      Math.abs(p.clipBox.y - ty) < 1e-4 &&
      Math.abs(p.clipBox.w - tileSize) < 1e-4 &&
      Math.abs(p.clipBox.h - tileSize) < 1e-4,
  );
}

function buildWallTestGrid(
  wallFog: FogState,
  wallMarker: RoomMarker,
  wallHasLantern: boolean,
): { readonly cells: DungeonRenderCell[]; readonly gridWidth: number; readonly gridHeight: number } {
  // Real room-north-wall layout: row y=0..1 are explored walls (target wall at (1, 1)),
  // row y=2 is explored room floor directly south of the north wall (mirroring liveAdapter sconce + secret wall placement).
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < 3; y += 1) {
    for (let x = 0; x < 3; x += 1) {
      const isCenter = x === 1 && y === 1;
      const isFloor = y === 2;
      cells.push({
        x,
        y,
        walkable: isFloor,
        fog: isCenter ? wallFog : 'explored',
        marker: isCenter ? wallMarker : 'none',
        hasLantern: isCenter ? wallHasLantern : false,
      });
    }
  }
  return { cells, gridWidth: 3, gridHeight: 3 };
}

function buildViewportDungeon(
  floor: FloorNumber,
  wallFog: FogState,
  wallMarker: RoomMarker,
  wallHasLantern: boolean,
): DungeonRenderView {
  const width = 9;
  const height = 7;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isRoomFloor = x >= 2 && x <= 6 && y >= 2 && y <= 4;
      const isTargetWall = x === 4 && y === 1;
      cells.push({
        x,
        y,
        walkable: isRoomFloor,
        fog: isTargetWall ? wallFog : isRoomFloor || y === 1 ? 'explored' : 'hidden',
        marker: isTargetWall ? wallMarker : 'none',
        hasLantern: isTargetWall ? wallHasLantern : false,
      });
    }
  }
  return {
    floor,
    width,
    height,
    playerX: 4,
    playerY: 3,
    cells,
  };
}

describe('[WORLD-AUD-5.1] explored marked wall sconce anchor parity & seal clearance', () => {
  afterEach(() => {
    disposeTileCaches();
    restoreDocument();
  });

  it('anchors explored marked wall sconces at y + 0.70*size across 12..23px (matching drawDungeonTile and visible sconces with zero jump) across Floors 1-5', () => {
    const originX = 16;
    const originY = 20;

    for (const floor of ALL_FLOORS) {
      for (const marker of WALL_MARKERS) {
        for (const size of SMALL_TILE_SIZES) {
          const tx = originX + size;
          const ty = originY + size;
          const { cells, gridWidth, gridHeight } = buildWallTestGrid('explored', marker, true);

          const staticSpy = createGeometrySpyCtx();
          drawStaticDungeonPass(
            staticSpy.ctx,
            cells,
            cells,
            gridWidth,
            gridHeight,
            null,
            originX,
            originY,
            size,
            floor,
          );
          expect(staticSpy.getSaveDepth()).toBe(0);

          const tilePaints = filterTileClippedPaints(staticSpy.paints, tx, ty, size);
          const coreArcs = findSconceCoreArcs(tilePaints, floor, 'explored');
          expect(
            coreArcs.length,
            `${floor}F marker=${marker} size=${size}: expected 2 sconce ember-core arcs`,
          ).toBe(2);

          // Standalone drawDungeonTile references for both explored and visible
          const tileExploredSpy = createGeometrySpyCtx();
          drawDungeonTile(
            tileExploredSpy.ctx,
            { floor, gridX: 1, gridY: 1, walkable: false, fog: 'explored', marker, hasLantern: true },
            tx,
            ty,
            size,
            0,
          );
          const refExploredCores = findSconceCoreArcs(tileExploredSpy.paints, floor, 'explored');

          const tileVisibleSpy = createGeometrySpyCtx();
          drawDungeonTile(
            tileVisibleSpy.ctx,
            { floor, gridX: 1, gridY: 1, walkable: false, fog: 'visible', marker, hasLantern: true },
            tx,
            ty,
            size,
            0,
          );
          const refVisibleCores = findSconceCoreArcs(tileVisibleSpy.paints, floor, 'visible');

          expect(refExploredCores.length).toBe(2);
          expect(refVisibleCores.length).toBe(2);

          const expectedAnchorY = ty + size * 0.7;
          const actualStaticCore = coreArcs[0];
          const refExploredCore = refExploredCores[0];
          const refVisibleCore = refVisibleCores[0];
          expect(actualStaticCore).toBeDefined();
          expect(refExploredCore).toBeDefined();
          expect(refVisibleCore).toBeDefined();
          if (
            actualStaticCore !== undefined &&
            refExploredCore !== undefined &&
            refVisibleCore !== undefined
          ) {
            expect(
              actualStaticCore.y,
              `${floor}F marker=${marker} size=${size}: static Pass 1 explored wall sconce anchor y`,
            ).toBeCloseTo(expectedAnchorY, 5);
            expect(
              actualStaticCore.y,
              `${floor}F marker=${marker} size=${size}: static pass vs drawDungeonTile(explored)`,
            ).toBeCloseTo(refExploredCore.y, 5);
            expect(
              actualStaticCore.y,
              `${floor}F marker=${marker} size=${size}: visible <-> explored vertical jump must be 0px`,
            ).toBeCloseTo(refVisibleCore.y, 5);
          }
        }
      }
    }
  });

  it('prevents Pass 2a wall seals (secret fissures, boss outer rings, vault ticks) from colliding with Pass 1 explored wall sconce eaves at 12..23px across Floors 1-5', () => {
    const originX = 16;
    const originY = 20;

    for (const floor of ALL_FLOORS) {
      const theme = FLOOR_THEMES[floor];
      const fogVeilStyle = withAlpha(theme.palette.abyssBg, EXPLORED_WALL_FOG_ALPHA);
      const fissureDarkStyle = withAlpha(theme.palette.crackInk, 0.94);
      const bossOuterRingStyle = withAlpha(PALETTE.amberBright, 0.35);

      for (const marker of WALL_MARKERS) {
        for (const size of SMALL_TILE_SIZES) {
          const tx = originX + size;
          const ty = originY + size;
          const { cells, gridWidth, gridHeight } = buildWallTestGrid('explored', marker, true);

          const staticSpy = createGeometrySpyCtx();
          drawStaticDungeonPass(
            staticSpy.ctx,
            cells,
            cells,
            gridWidth,
            gridHeight,
            null,
            originX,
            originY,
            size,
            floor,
          );
          expect(staticSpy.getSaveDepth()).toBe(0);

          const tilePaints = filterTileClippedPaints(staticSpy.paints, tx, ty, size);
          const eavesPaint = findSconceEavesPaint(tilePaints, floor);
          expect(eavesPaint, `${floor}F marker=${marker} size=${size}: sconce eaves stroke`).toBeDefined();

          const veilIdx = tilePaints.findIndex(
            (p) => p.op === 'fillRect' && p.style === fogVeilStyle,
          );
          expect(veilIdx, `${floor}F marker=${marker} size=${size}: explored wall fog veil`).toBeGreaterThan(-1);

          // Every Pass 2a paint after the fog veil belongs strictly to drawWallRoomSeal for (1, 1)
          const sealPaints = tilePaints.slice(veilIdx + 1);
          expect(sealPaints.length).toBeGreaterThan(2);

          // Wall seal must draw ONCE (Pass 2a only, never duplicated in Pass 1)
          expect(
            findWallSealBezelBackingPaints(tilePaints, floor).length,
            `${floor}F marker=${marker} size=${size}: single Pass 2a wall seal`,
          ).toBe(1);

          if (marker === 'secret') {
            expect(
              sealPaints.some((p) => p.op === 'stroke' && p.style === fissureDarkStyle),
              `${floor}F size=${size}: secret wall fissures must render in Pass 2a`,
            ).toBe(true);
          }
          if (marker === 'boss') {
            expect(
              sealPaints.some((p) => p.op === 'stroke' && p.style === bossOuterRingStyle),
              `${floor}F size=${size}: boss outer ring must render in Pass 2a`,
            ).toBe(true);
          }

          if (eavesPaint !== undefined) {
            for (const sp of sealPaints) {
              expect(sp.alpha).toBeCloseTo(0.78, 4);
              expect(
                sp.exactMaxY,
                `${floor}F marker=${marker} size=${size} ${sp.op}(${sp.style}) maxY=${sp.exactMaxY.toFixed(4)} must strictly clear sconce eaves top ${eavesPaint.exactMinY.toFixed(4)}`,
              ).toBeLessThan(eavesPaint.exactMinY);
            }
          }
        }
      }
    }
  });

  it('preserves exact y + 0.66*size anchor for control sizes (24, 48, 64) and for unmarked walls across all sizes (12..64px), with single Pass 2a seal and zero double-draw', () => {
    const originX = 12;
    const originY = 12;

    for (const floor of ALL_FLOORS) {
      const fogVeilStyle = withAlpha(FLOOR_THEMES[floor].palette.abyssBg, EXPLORED_WALL_FOG_ALPHA);

      for (const marker of WALL_MARKERS) {
        for (const size of CONTROL_TILE_SIZES) {
          const tx = originX + size;
          const ty = originY + size;
          const { cells, gridWidth, gridHeight } = buildWallTestGrid('explored', marker, true);

          const staticSpy = createGeometrySpyCtx();
          drawStaticDungeonPass(
            staticSpy.ctx,
            cells,
            cells,
            gridWidth,
            gridHeight,
            null,
            originX,
            originY,
            size,
            floor,
          );
          expect(staticSpy.getSaveDepth()).toBe(0);

          const tilePaints = filterTileClippedPaints(staticSpy.paints, tx, ty, size);
          const coreArcs = findSconceCoreArcs(tilePaints, floor, 'explored');
          expect(coreArcs.length).toBe(2);
          const firstCore = coreArcs[0];
          expect(firstCore).toBeDefined();
          if (firstCore !== undefined) {
            expect(firstCore.y).toBeCloseTo(ty + size * 0.66, 5);
          }

          // Exactly one wall seal bezel (deferred cleanly to Pass 2a, never drawn in Pass 1)
          expect(findWallSealBezelBackingPaints(tilePaints, floor).length).toBe(1);

          const eavesPaint = findSconceEavesPaint(tilePaints, floor);
          const veilIdx = tilePaints.findIndex(
            (p) => p.op === 'fillRect' && p.style === fogVeilStyle,
          );
          expect(eavesPaint).toBeDefined();
          expect(veilIdx).toBeGreaterThan(-1);
          if (eavesPaint !== undefined) {
            const sealPaints = tilePaints.slice(veilIdx + 1);
            expect(sealPaints.length).toBeGreaterThan(2);
            for (const sp of sealPaints) {
              expect(sp.alpha).toBeCloseTo(0.78, 4);
              expect(sp.exactMaxY).toBeLessThan(eavesPaint.exactMinY);
            }
          }
        }
      }
    }

    // Unmarked explored walls must NEVER shift to 0.70*size at <24px; they stay at 0.66*size across all sizes
    for (const size of [...SMALL_TILE_SIZES, ...CONTROL_TILE_SIZES]) {
      const tx = originX + size;
      const ty = originY + size;
      const { cells, gridWidth, gridHeight } = buildWallTestGrid('explored', 'none', true);

      const staticSpy = createGeometrySpyCtx();
      drawStaticDungeonPass(
        staticSpy.ctx,
        cells,
        cells,
        gridWidth,
        gridHeight,
        null,
        originX,
        originY,
        size,
        1,
      );
      const tilePaints = filterTileClippedPaints(staticSpy.paints, tx, ty, size);
      const coreArcs = findSconceCoreArcs(tilePaints, 1, 'explored');
      expect(coreArcs.length).toBe(2);
      const firstCore = coreArcs[0];
      expect(firstCore).toBeDefined();
      if (firstCore !== undefined) {
        expect(firstCore.y).toBeCloseTo(ty + size * 0.66, 5);
      }
      expect(findWallSealBezelBackingPaints(tilePaints, 1).length).toBe(0);
    }
  });

  it('keeps drawDungeonViewport direct, StaticDungeonCache offscreen, and incremental visible->explored patch paths in exact parity with zero wall-seal double-draw', () => {
    const vpWidth = 960;
    const vpHeight = 640;
    // drawDungeonViewport clamps tileSize strictly into [48, 64]
    const expectedTileSize = Math.max(
      48,
      Math.min(64, Math.floor(Math.min((vpWidth * 0.72) / 9, (vpHeight * 0.76) / 7))),
    );
    const originX = Math.round(vpWidth * 0.5 - 4.5 * expectedTileSize);
    const originY = Math.round(vpHeight * 0.5 - 3.5 * expectedTileSize);
    const wallX = originX + 4 * expectedTileSize;
    const wallY = originY + 1 * expectedTileSize;

    for (const floor of ALL_FLOORS) {
      const fogVeilStyle = withAlpha(FLOOR_THEMES[floor].palette.abyssBg, EXPLORED_WALL_FOG_ALPHA);

      for (const marker of WALL_MARKERS) {
        // A. Direct headless fallback path (no document)
        restoreDocument();
        disposeTileCaches();
        const directSpy = createGeometrySpyCtx();
        const exploredView = buildViewportDungeon(floor, 'explored', marker, true);
        drawDungeonViewport(directSpy.ctx, exploredView, vpWidth, vpHeight, 0.5, {
          skipPlayerToken: true,
        });
        expect(directSpy.getSaveDepth()).toBe(0);

        const directWallPaints = filterTileClippedPaints(
          directSpy.paints,
          wallX,
          wallY,
          expectedTileSize,
        );
        const directCores = findSconceCoreArcs(directWallPaints, floor, 'explored');
        expect(directCores.length).toBe(2);
        const directCore = directCores[0];
        expect(directCore).toBeDefined();
        if (directCore !== undefined) {
          expect(directCore.y).toBeCloseTo(wallY + expectedTileSize * 0.66, 5);
        }
        expect(findWallSealBezelBackingPaints(directWallPaints, floor).length).toBe(1);
        const directVeilIdx = directWallPaints.findIndex(
          (p) => p.op === 'fillRect' && p.style === fogVeilStyle,
        );
        const directBackingIdx = directWallPaints.findIndex(
          (p) =>
            p.op === 'fill' &&
            p.style === withAlpha(FLOOR_THEMES[floor].palette.abyssBg, 0.56) &&
            p.arcCenters.length === 1,
        );
        expect(directVeilIdx).toBeGreaterThan(-1);
        expect(directBackingIdx).toBeGreaterThan(directVeilIdx);

        // B. Cached StaticDungeonCache offscreen + incremental visible -> explored patch path
        disposeTileCaches();
        const { canvases } = installMockOffscreenDocument();
        const screenSpy = createGeometrySpyCtx();
        const visibleView = buildViewportDungeon(floor, 'visible', marker, true);

        // Frame 1: target wall is visible (Pass 1 skips sconce & wall seal; Pass 2b draws both dynamically)
        drawDungeonViewport(screenSpy.ctx, visibleView, vpWidth, vpHeight, 0.5, {
          skipPlayerToken: true,
        });
        expect(screenSpy.getSaveDepth()).toBe(0);
        const staticCanvas = canvases[0];
        expect(staticCanvas).toBeDefined();
        if (staticCanvas === undefined) {
          throw new Error('Expected offscreen StaticDungeonCache canvas');
        }
        const pad = expectedTileSize * 2;
        const offWallX = wallX + pad;
        const offWallY = wallY + pad;

        // Visible dynamic wall must NOT have baked seal or sconce in offscreen static cache
        const frame1OffWall = filterTileClippedPaints(
          staticCanvas.spy.paints,
          offWallX,
          offWallY,
          expectedTileSize,
        );
        expect(findWallSealBezelBackingPaints(frame1OffWall, floor).length).toBe(0);
        expect(findSconceCoreArcs(frame1OffWall, floor, 'explored').length).toBe(0);

        // Frame 2: toggle target wall visible -> explored (triggers tryIncrementalStaticPatch -> renderStaticTilesToContext)
        staticCanvas.spy.reset();
        screenSpy.reset();
        drawDungeonViewport(screenSpy.ctx, exploredView, vpWidth, vpHeight, 0.5, {
          skipPlayerToken: true,
        });
        expect(screenSpy.getSaveDepth()).toBe(0);
        expect(screenSpy.getDrawImageCount()).toBeGreaterThanOrEqual(1);

        const patchedOffWall = filterTileClippedPaints(
          staticCanvas.spy.paints,
          offWallX,
          offWallY,
          expectedTileSize,
        );
        const patchedCores = findSconceCoreArcs(patchedOffWall, floor, 'explored');
        expect(patchedCores.length).toBe(2);
        const patchedCore = patchedCores[0];
        expect(patchedCore).toBeDefined();
        if (patchedCore !== undefined) {
          expect(patchedCore.y).toBeCloseTo(offWallY + expectedTileSize * 0.66, 5);
        }
        expect(
          findWallSealBezelBackingPaints(patchedOffWall, floor).length,
          `${floor}F marker=${marker}: incremental patch must bake wall seal once`,
        ).toBe(1);
        const patchedVeilIdx = patchedOffWall.findIndex(
          (p) => p.op === 'fillRect' && p.style === fogVeilStyle,
        );
        const patchedBackingIdx = patchedOffWall.findIndex(
          (p) =>
            p.op === 'fill' &&
            p.style === withAlpha(FLOOR_THEMES[floor].palette.abyssBg, 0.56) &&
            p.arcCenters.length === 1,
        );
        expect(patchedVeilIdx).toBeGreaterThan(-1);
        expect(patchedBackingIdx).toBeGreaterThan(patchedVeilIdx);
      }
    }
  });

  it('preserves static/dynamic wall-seal deferral and walkable marked floor sconce behavior with zero side effects', () => {
    const originX = 16;
    const originY = 16;
    const size = 16;
    const tx = originX + size;
    const ty = originY + size;

    // 1. Visible dynamic marked wall (hasLantern: true or pulsing 'boss'/'exit') must emit 0 wall seals in static pass
    for (const marker of ['secret', 'boss', 'vault', 'exit'] as const) {
      const { cells, gridWidth, gridHeight } = buildWallTestGrid('visible', marker, true);
      const spy = createGeometrySpyCtx();
      drawStaticDungeonPass(spy.ctx, cells, cells, gridWidth, gridHeight, null, originX, originY, size, 2);
      expect(spy.getSaveDepth()).toBe(0);
      const tilePaints = filterTileClippedPaints(spy.paints, tx, ty, size);
      expect(
        findWallSealBezelBackingPaints(tilePaints, 2).length,
        `visible dynamic wall marker=${marker}: must not draw wall seal in static pass`,
      ).toBe(0);
      expect(findSconceCoreArcs(tilePaints, 2, 'visible').length).toBe(0);
    }

    // 2. Visible static lanternless wall (secret, vault) draws wall seal ONCE in Pass 2a at alpha 1.0 (never in Pass 1)
    for (const marker of ['secret', 'vault'] as const) {
      const { cells, gridWidth, gridHeight } = buildWallTestGrid('visible', marker, false);
      const spy = createGeometrySpyCtx();
      drawStaticDungeonPass(spy.ctx, cells, cells, gridWidth, gridHeight, null, originX, originY, size, 3);
      expect(spy.getSaveDepth()).toBe(0);
      const tilePaints = filterTileClippedPaints(spy.paints, tx, ty, size);
      const backings = findWallSealBezelBackingPaints(tilePaints, 3);
      expect(backings.length).toBe(1);
      expect(backings[0]?.alpha).toBeCloseTo(1, 4);
    }

    // 3. Explored walkable marked tile keeps compact corner floor sconce at (0.905, 0.095) and floor seal unchanged
    const floorCell: DungeonRenderCell = {
      x: 1,
      y: 1,
      walkable: true,
      fog: 'explored',
      marker: 'boss',
      hasLantern: true,
    };
    const floorSpy = createGeometrySpyCtx();
    drawStaticDungeonPass(floorSpy.ctx, [floorCell], null, 3, 3, null, originX, originY, size, 1);
    expect(floorSpy.getSaveDepth()).toBe(0);
    const floorTilePaints = filterTileClippedPaints(floorSpy.paints, tx, ty, size);
    const floorCores = findSconceCoreArcs(floorTilePaints, 1, 'explored');
    expect(floorCores.length).toBe(2);
    expect(floorCores[0]?.x).toBeCloseTo(tx + size * 0.905, 5);
    expect(floorCores[0]?.y).toBeCloseTo(ty + size * 0.095, 5);
  });

  it('guards drawStaticDungeonPass against minimal/null contexts and non-finite inputs without throwing', () => {
    const validCell: DungeonRenderCell = {
      x: 0,
      y: 0,
      walkable: false,
      fog: 'explored',
      marker: 'secret',
      hasLantern: true,
    };
    const nanCell: DungeonRenderCell = {
      x: Number.NaN,
      y: 0,
      walkable: false,
      fog: 'explored',
      marker: 'secret',
      hasLantern: true,
    };
    expect(() =>
      drawStaticDungeonPass(
        null as unknown as CanvasRenderingContext2D,
        [validCell],
        null,
        1,
        1,
        null,
        0,
        0,
        16,
        1,
      ),
    ).not.toThrow();

    const spy = createGeometrySpyCtx();
    expect(() =>
      drawStaticDungeonPass(spy.ctx, [validCell], null, 1, 1, null, 0, 0, Number.NaN, 1),
    ).not.toThrow();
    expect(() =>
      drawStaticDungeonPass(spy.ctx, [validCell], null, 1, 1, null, 0, 0, 0, 1),
    ).not.toThrow();
    expect(() =>
      drawStaticDungeonPass(spy.ctx, [nanCell], null, 1, 1, null, 0, 0, 16, 1),
    ).not.toThrow();
    expect(spy.paints.length).toBe(0);
    expect(spy.getSaveDepth()).toBe(0);

    // Malformed / undefined gridCells & cellLookup must degrade cleanly without throwing
    const walkCell: DungeonRenderCell = {
      x: 1,
      y: 1,
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: false,
    };
    const undefGridSpy = createGeometrySpyCtx();
    expect(() =>
      drawStaticDungeonPass(
        undefGridSpy.ctx,
        [walkCell],
        undefined as unknown as null,
        3,
        3,
        null,
        0,
        0,
        48,
        4,
      ),
    ).not.toThrow();
    expect(undefGridSpy.getSaveDepth()).toBe(0);

    const undefLookupSpy = createGeometrySpyCtx();
    expect(() =>
      drawStaticDungeonPass(
        undefLookupSpy.ctx,
        [walkCell],
        null,
        0,
        0,
        undefined as unknown as null,
        0,
        0,
        48,
        4,
      ),
    ).not.toThrow();
    expect(undefLookupSpy.getSaveDepth()).toBe(0);

    // Out-of-bounds walkable cell (-1, 2) with a valid 3x4 grid must NOT wrap rows into a corridor motif.
    // Unfixed resolveTileCorridorAxis computes idx = 2*3 + (-1) = 5, reading north=grid3x4[2] (2,0 wall)
    // and south=grid3x4[8] (2,2 wall), falsely classifying (-1, 2) as a horizontal corridor!
    const grid3x4: DungeonRenderCell[] = [];
    for (let gy = 0; gy < 4; gy += 1) {
      for (let gx = 0; gx < 3; gx += 1) {
        const isWall = gx === 2 && (gy === 0 || gy === 2);
        grid3x4.push({
          x: gx,
          y: gy,
          walkable: !isWall,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
        });
      }
    }
    const oobCell: DungeonRenderCell = {
      x: -1,
      y: 2,
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: false,
    };
    const oobGridSpy = createGeometrySpyCtx();
    const oobPlainSpy = createGeometrySpyCtx();
    expect(() =>
      drawStaticDungeonPass(oobGridSpy.ctx, [oobCell], grid3x4, 3, 4, null, 48, 0, 48, 4),
    ).not.toThrow();
    expect(() =>
      drawStaticDungeonPass(oobPlainSpy.ctx, [oobCell], null, 0, 0, null, 48, 0, 48, 4),
    ).not.toThrow();
    expect(oobGridSpy.getSaveDepth()).toBe(0);
    expect(oobPlainSpy.paints.length).toBeGreaterThan(0);
    expect(oobGridSpy.paints).toEqual(oobPlainSpy.paints);
  });
});
