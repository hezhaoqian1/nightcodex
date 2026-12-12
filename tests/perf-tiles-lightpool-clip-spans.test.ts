import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TILE_METRICS, VIEWPORT, hashVisualSeed } from '../src/render/coords';
import {
  disposeTileCaches,
  drawDungeonViewport,
  drawPlayerToken,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
} from '../src/render/tiles';

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedClipBlock {
  readonly rects: readonly RecordedRect[];
  readonly isLighterPass: boolean;
  readonly drawImageCount: number;
}

interface RecordedDrawImage {
  readonly dx: number;
  readonly dy: number;
  readonly dw?: number;
  readonly dh?: number;
  readonly alpha: number;
  readonly compositeOp: string;
}

interface SpyCtxOptions {
  readonly throwOnPass3RectAt?: number;
  readonly throwOnPass3ClipAt?: number;
  readonly throwOnLighterDrawImageAt?: number;
  readonly onPass3Rect?: (rectIndex: number) => void;
  readonly onLighterDrawImage?: (drawIndex: number) => void;
}

interface SpyCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly clipBlocks: RecordedClipBlock[];
  readonly drawImages: RecordedDrawImage[];
  readonly counts: {
    save: number;
    restore: number;
    clip: number;
    rect: number;
    drawImage: number;
  };
  readonly getSaveDepth: () => number;
  readonly getLighterClipBlocks: () => readonly RecordedClipBlock[];
  readonly reset: () => void;
}

function createClipSpyCtx(opts?: SpyCtxOptions): SpyCtxHandle {
  const clipBlocks: RecordedClipBlock[] = [];
  const drawImages: RecordedDrawImage[] = [];
  const counts = {
    save: 0,
    restore: 0,
    clip: 0,
    rect: 0,
    drawImage: 0,
  };

  let saveDepth = 0;
  let globalAlpha = 1;
  let globalCompositeOperation = 'source-over';
  let fillStyle: unknown = '#0B0F1A';
  let strokeStyle: unknown = '#0B0F1A';
  let lineWidth = 1;

  interface StateFrame {
    globalAlpha: number;
    globalCompositeOperation: string;
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
  }
  const stack: StateFrame[] = [];

  let currentPathRects: RecordedRect[] = [];
  let pendingClipBlock: {
    rects: readonly RecordedRect[];
    isLighterPass: boolean;
    drawImageCount: number;
  } | null = null;
  let pass3RectCounter = 0;
  let pass3ClipCounter = 0;
  let lighterDrawCounter = 0;
  let sawStaticBlit = false;

  const ctx = {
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
      if (v === 'lighter' && pendingClipBlock !== null) {
        pendingClipBlock.isLighterPass = true;
      }
    },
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
    save() {
      counts.save += 1;
      saveDepth += 1;
      stack.push({
        globalAlpha,
        globalCompositeOperation,
        fillStyle,
        strokeStyle,
        lineWidth,
      });
    },
    restore() {
      counts.restore += 1;
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        globalAlpha = prev.globalAlpha;
        globalCompositeOperation = prev.globalCompositeOperation;
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
      }
      if (pendingClipBlock !== null && globalCompositeOperation !== 'lighter') {
        pendingClipBlock = null;
      }
    },
    beginPath() {
      currentPathRects = [];
    },
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    ellipse() {},
    rect(x: number, y: number, w: number, h: number) {
      counts.rect += 1;
      currentPathRects.push({ x, y, w, h });
      if (sawStaticBlit) {
        pass3RectCounter += 1;
        if (opts?.onPass3Rect !== undefined) {
          opts.onPass3Rect(pass3RectCounter);
        }
        if (opts?.throwOnPass3RectAt !== undefined && pass3RectCounter === opts.throwOnPass3RectAt) {
          throw new Error(`injected pass3 rect failure #${pass3RectCounter}`);
        }
      }
    },
    roundRect() {},
    translate() {},
    scale() {},
    rotate() {},
    setTransform() {},
    resetTransform() {},
    setLineDash() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    fill() {},
    stroke() {},
    clip() {
      counts.clip += 1;
      if (sawStaticBlit) {
        pass3ClipCounter += 1;
        if (opts?.throwOnPass3ClipAt !== undefined && pass3ClipCounter === opts.throwOnPass3ClipAt) {
          throw new Error(`injected pass3 clip failure #${pass3ClipCounter}`);
        }
      }
      const block = {
        rects: currentPathRects.slice(),
        isLighterPass: false,
        drawImageCount: 0,
      };
      clipBlocks.push(block);
      pendingClipBlock = block;
    },
    fillText() {},
    strokeText() {},
    measureText(text: string): TextMetrics {
      return { width: text.length * 7.2 } as TextMetrics;
    },
    drawImage(_img: unknown, dx: number, dy: number, dw?: number, dh?: number) {
      counts.drawImage += 1;
      if (arguments.length === 3 && globalCompositeOperation === 'source-over' && !sawStaticBlit) {
        sawStaticBlit = true;
      }
      if (globalCompositeOperation === 'lighter') {
        lighterDrawCounter += 1;
        if (opts?.onLighterDrawImage !== undefined) {
          opts.onLighterDrawImage(lighterDrawCounter);
        }
        if (
          opts?.throwOnLighterDrawImageAt !== undefined &&
          lighterDrawCounter === opts.throwOnLighterDrawImageAt
        ) {
          throw new Error(`injected lighter drawImage failure #${lighterDrawCounter}`);
        }
        if (pendingClipBlock !== null) {
          pendingClipBlock.drawImageCount += 1;
        }
      }
      drawImages.push({
        dx,
        dy,
        ...(dw !== undefined ? { dw } : {}),
        ...(dh !== undefined ? { dh } : {}),
        alpha: globalAlpha,
        compositeOp: globalCompositeOperation,
      });
    },
    createLinearGradient() {
      return { addColorStop() {} } as unknown as CanvasGradient;
    },
    createRadialGradient() {
      return { addColorStop() {} } as unknown as CanvasGradient;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    clipBlocks,
    drawImages,
    counts,
    getSaveDepth: () => saveDepth,
    getLighterClipBlocks: () => clipBlocks.filter((b) => b.isLighterPass),
    reset() {
      clipBlocks.length = 0;
      drawImages.length = 0;
      counts.save = 0;
      counts.restore = 0;
      counts.clip = 0;
      counts.rect = 0;
      counts.drawImage = 0;
      currentPathRects = [];
      pendingClipBlock = null;
      pass3RectCounter = 0;
      pass3ClipCounter = 0;
      lighterDrawCounter = 0;
      sawStaticBlit = false;
    },
  };
}

interface FakeDomHandle {
  readonly restore: () => void;
}

function installFakeDom(): FakeDomHandle {
  const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');

  const createFakeCanvas = () => {
    let w = 0;
    let h = 0;
    const handle = createClipSpyCtx();
    return {
      get width() {
        return w;
      },
      set width(v: number) {
        w = v;
      },
      get height() {
        return h;
      },
      set height(v: number) {
        h = v;
      },
      getContext(type: string) {
        return type === '2d' ? handle.ctx : null;
      },
    };
  };

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      createElement(tag: string) {
        return tag === 'canvas' ? createFakeCanvas() : {};
      },
    },
  });

  return {
    restore() {
      if (savedDoc !== undefined) {
        Object.defineProperty(globalThis, 'document', savedDoc);
      } else {
        delete (globalThis as Record<string, unknown>).document;
      }
    },
  };
}

function resolveViewportGeometry(
  view: DungeonRenderView,
  width: number,
  height: number,
  cameraX?: number,
  cameraY?: number,
): {
  readonly tileSize: number;
  readonly originX: number;
  readonly originY: number;
  readonly playerCx: number;
  readonly playerCy: number;
} {
  const rawTileSize = Math.floor(
    Math.min((width * 0.72) / view.width, (height * 0.76) / view.height),
  );
  const tileSize = Math.max(48, Math.min(64, rawTileSize));
  const hasValidPlayer = Number.isFinite(view.playerX) && Number.isFinite(view.playerY);
  const focusX =
    cameraX !== undefined && Number.isFinite(cameraX)
      ? cameraX
      : hasValidPlayer
        ? view.playerX
        : (view.width - 1) * 0.5;
  const focusY =
    cameraY !== undefined && Number.isFinite(cameraY)
      ? cameraY
      : hasValidPlayer
        ? view.playerY
        : (view.height - 1) * 0.5;
  const isRestingCamera =
    Math.abs(focusX - Math.round(focusX)) < 1e-4 && Math.abs(focusY - Math.round(focusY)) < 1e-4;
  const rawOriginX = width * 0.5 - (focusX + 0.5) * tileSize;
  const rawOriginY = height * 0.5 - (focusY + 0.5) * tileSize;
  const originX = isRestingCamera ? Math.round(rawOriginX) : rawOriginX;
  const originY = isRestingCamera ? Math.round(rawOriginY) : rawOriginY;
  return {
    tileSize,
    originX,
    originY,
    playerCx: originX + (focusX + 0.5) * tileSize,
    playerCy: originY + (focusY + 0.5) * tileSize,
  };
}

function lanternVisualPhase(x: number, y: number): number {
  const h = hashVisualSeed(`lantern:${x}:${y}`);
  return (h % 6283) / 1000;
}

/**
 * Computes the exact set of grid coordinates `(gx, gy)` from `bucketCells` whose tile rect
 * overlaps the clamped tight union AABB of all active lights overlapping `bucketCells`'s outer AABB.
 */
function computeExpectedOverlappingTiles(
  bucketCells: readonly DungeonRenderCell[],
  allCells: readonly DungeonRenderCell[],
  patrolLanterns: readonly PatrolLanternRenderItem[],
  originX: number,
  originY: number,
  tileSize: number,
  viewportWidth: number,
  viewportHeight: number,
  t: number,
  playerX: number,
  playerY: number,
): Set<string> {
  const result = new Set<string>();
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const cell of bucketCells) {
    const tx = originX + cell.x * tileSize;
    const ty = originY + cell.y * tileSize;
    if (!Number.isFinite(tx) || !Number.isFinite(ty)) continue;
    if (tx < minX) minX = tx;
    if (ty < minY) minY = ty;
    if (tx + tileSize > maxX) maxX = tx + tileSize;
    if (ty + tileSize > maxY) maxY = ty + tileSize;
  }
  minX = Math.max(0, minX);
  minY = Math.max(0, minY);
  maxX = Math.min(viewportWidth, maxX);
  maxY = Math.min(viewportHeight, maxY);
  if (minX >= maxX || minY >= maxY) return result;

  let lMinX = Number.POSITIVE_INFINITY;
  let lMinY = Number.POSITIVE_INFINITY;
  let lMaxX = Number.NEGATIVE_INFINITY;
  let lMaxY = Number.NEGATIVE_INFINITY;
  let lightCount = 0;

  const includeLight = (lx: number, ly: number, r: number): void => {
    if (Number.isFinite(r) && r > 0 && lx + r > minX && lx - r < maxX && ly + r > minY && ly - r < maxY) {
      lightCount += 1;
      lMinX = Math.min(lMinX, lx - r);
      lMinY = Math.min(lMinY, ly - r);
      lMaxX = Math.max(lMaxX, lx + r);
      lMaxY = Math.max(lMaxY, ly + r);
    }
  };

  for (const c of allCells) {
    if (c.fog === 'visible' && c.hasLantern) {
      const tx = originX + c.x * tileSize;
      const ty = originY + c.y * tileSize;
      const lx = c.walkable ? tx + tileSize * 0.84 : tx + tileSize * 0.5;
      const ly = c.walkable ? ty + tileSize * 0.17 : ty + tileSize * 0.66;
      const breath = Math.sin(t * 2.4 + lanternVisualPhase(c.x, c.y));
      const r = tileSize * TILE_METRICS.lanternRadiusTiles * (0.96 + 0.04 * breath);
      includeLight(lx, ly, r);
    }
  }

  for (let i = 0; i < patrolLanterns.length; i += 1) {
    const p = patrolLanterns[i];
    if (p === undefined) continue;
    const clampedR =
      typeof p.lightRadius === 'number' && Number.isFinite(p.lightRadius)
        ? Math.max(1, Math.min(6, p.lightRadius))
        : 3;
    const lcx = originX + (p.x + 0.5) * tileSize;
    const lcy = originY + (p.y + 0.5) * tileSize;
    const breath = Math.sin(t * 2.4 + i * 1.9);
    const r = tileSize * (clampedR * 0.72) * (0.96 + 0.04 * breath);
    includeLight(lcx, lcy, r);
  }

  if (Number.isFinite(playerX) && Number.isFinite(playerY)) {
    const breath = Math.sin(t * 2.4);
    const r = tileSize * (TILE_METRICS.lanternRadiusTiles * 0.94) * (0.96 + 0.04 * breath);
    includeLight(playerX, playerY, r);
  }

  if (lightCount === 0) return result;
  lMinX = Math.max(minX, lMinX);
  lMinY = Math.max(minY, lMinY);
  lMaxX = Math.min(maxX, lMaxX);
  lMaxY = Math.min(maxY, lMaxY);

  for (const cell of bucketCells) {
    const tx = originX + cell.x * tileSize;
    const ty = originY + cell.y * tileSize;
    if (
      Number.isFinite(tx) &&
      Number.isFinite(ty) &&
      tx + tileSize > lMinX &&
      tx < lMaxX &&
      ty + tileSize > lMinY &&
      ty < lMaxY
    ) {
      result.add(`${cell.x},${cell.y}`);
    }
  }
  return result;
}

/**
 * Verifies 100% geometric equivalence between emitted coalesced clip rects and the exact set of
 * expected tile coordinates:
 * - Every rect has strictly positive integer tile dimensions aligned to `(originX, originY, tileSize)`.
 * - All rects are strictly pairwise interior-disjoint (no tile covered more than once).
 * - The union of all covered tiles equals `expectedTiles` with zero missing and zero extraneous tiles.
 */
function assertExactClipUnion(
  rects: readonly RecordedRect[],
  expectedTiles: ReadonlySet<string>,
  originX: number,
  originY: number,
  tileSize: number,
  label: string,
): void {
  const covered = new Set<string>();
  const tileBounds: { x0: number; x1: number; y0: number; y1: number }[] = [];

  for (const rect of rects) {
    expect(rect.w, `${label}: positive rect width`).toBeGreaterThan(0);
    expect(rect.h, `${label}: positive rect height`).toBeGreaterThan(0);

    const gx0Raw = (rect.x - originX) / tileSize;
    const gy0Raw = (rect.y - originY) / tileSize;
    const gwRaw = rect.w / tileSize;
    const ghRaw = rect.h / tileSize;

    const gx0 = Math.round(gx0Raw);
    const gy0 = Math.round(gy0Raw);
    const gw = Math.round(gwRaw);
    const gh = Math.round(ghRaw);

    expect(Math.abs(gx0Raw - gx0), `${label}: x0 grid-aligned (${rect.x})`).toBeLessThan(1e-6);
    expect(Math.abs(gy0Raw - gy0), `${label}: y0 grid-aligned (${rect.y})`).toBeLessThan(1e-6);
    expect(Math.abs(gwRaw - gw), `${label}: w grid-aligned (${rect.w})`).toBeLessThan(1e-6);
    expect(Math.abs(ghRaw - gh), `${label}: h grid-aligned (${rect.h})`).toBeLessThan(1e-6);
    expect(gw, `${label}: integer tile width >= 1`).toBeGreaterThanOrEqual(1);
    expect(gh, `${label}: integer tile height >= 1`).toBeGreaterThanOrEqual(1);

    const bounds = { x0: gx0, x1: gx0 + gw, y0: gy0, y1: gy0 + gh };
    for (const prev of tileBounds) {
      const overlaps =
        bounds.x0 < prev.x1 && bounds.x1 > prev.x0 && bounds.y0 < prev.y1 && bounds.y1 > prev.y0;
      expect(overlaps, `${label}: emitted rects must be pairwise interior-disjoint`).toBe(false);
    }
    tileBounds.push(bounds);

    for (let y = gy0; y < gy0 + gh; y += 1) {
      for (let x = gx0; x < gx0 + gw; x += 1) {
        const key = `${x},${y}`;
        expect(covered.has(key), `${label}: tile (${key}) must not be covered twice`).toBe(false);
        covered.add(key);
      }
    }
  }

  expect(covered.size, `${label}: exact tile count match`).toBe(expectedTiles.size);
  for (const key of expectedTiles) {
    expect(covered.has(key), `${label}: missing expected tile (${key})`).toBe(true);
  }
}

let activeDom: FakeDomHandle | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

describe('Pass-3 light-pool 2D clip-span coalescing & tight AABB culling', () => {
  it('collapses a 7x5 room (35 walkable + 28 wall tiles) into 1 walkable rect & 4 wall rects (>= 85% reduction) and a room+corridor map by >= 85%', () => {
    activeDom = installFakeDom();

    // Case A: Pure 9x7 walled room (7x5 = 35 walkable tiles, 28 wall tiles), 2 lanterns + player covering full room
    const roomCells: DungeonRenderCell[] = [];
    for (let y = 0; y < 7; y += 1) {
      for (let x = 0; x < 9; x += 1) {
        const isWall = x === 0 || y === 0 || x === 8 || y === 6;
        roomCells.push({
          x,
          y,
          walkable: !isWall,
          fog: 'visible',
          marker: 'none',
          hasLantern: (x === 2 && y === 2) || (x === 6 && y === 4),
        });
      }
    }
    const roomView: DungeonRenderView = {
      floor: 1,
      width: 9,
      height: 7,
      playerX: 4,
      playerY: 3,
      cells: roomCells,
    };
    const stageA = createClipSpyCtx();
    const geomA = resolveViewportGeometry(roomView, VIEWPORT.width, VIEWPORT.height);
    drawDungeonViewport(stageA.ctx, roomView, VIEWPORT.width, VIEWPORT.height, 0.3, {
      skipPlayerToken: true,
    });
    expect(stageA.getSaveDepth()).toBe(0);

    const lighterClipsA = stageA.getLighterClipBlocks();
    expect(lighterClipsA).toHaveLength(2);
    const walkClipA = lighterClipsA[0];
    const wallClipA = lighterClipsA[1];
    expect(walkClipA).toBeDefined();
    expect(wallClipA).toBeDefined();

    // 35 walkable tiles collapse into 1 SINGLE ctx.rect()! 28 wall tiles collapse into 4 border bars!
    expect(walkClipA?.rects.length).toBe(1);
    expect(wallClipA?.rects.length).toBe(4);

    assertExactClipUnion(
      walkClipA?.rects ?? [],
      computeExpectedOverlappingTiles(
        roomCells.filter((c) => c.walkable),
        roomCells,
        [],
        geomA.originX,
        geomA.originY,
        geomA.tileSize,
        VIEWPORT.width,
        VIEWPORT.height,
        0.3,
        geomA.playerCx,
        geomA.playerCy,
      ),
      geomA.originX,
      geomA.originY,
      geomA.tileSize,
      '7x5 room walkable',
    );
    assertExactClipUnion(
      wallClipA?.rects ?? [],
      computeExpectedOverlappingTiles(
        roomCells.filter((c) => !c.walkable),
        roomCells,
        [],
        geomA.originX,
        geomA.originY,
        geomA.tileSize,
        VIEWPORT.width,
        VIEWPORT.height,
        0.3,
        geomA.playerCx,
        geomA.playerCy,
      ),
      geomA.originX,
      geomA.originY,
      geomA.tileSize,
      '7x5 room walls',
    );

    // Case B: Realistic 7x5 room + 5-tile east corridor + surrounding walls (40 walkable + 40 wall = 80 tiles)
    disposeTileCaches();
    const mapW = 15;
    const mapH = 7;
    const corridorCells: DungeonRenderCell[] = [];
    for (let y = 0; y < mapH; y += 1) {
      for (let x = 0; x < mapW; x += 1) {
        const inRoom = x >= 1 && x <= 7 && y >= 1 && y <= 5;
        const inCorridor = x >= 8 && x <= 12 && y === 3;
        const isWallBorder =
          (!inRoom && !inCorridor && x <= 8 && y <= 6) ||
          (x >= 8 && x <= 13 && (y === 2 || y === 4)) ||
          (x === 13 && y === 3);
        if (inRoom || inCorridor) {
          corridorCells.push({
            x,
            y,
            walkable: true,
            fog: 'visible',
            marker: 'none',
            hasLantern: (x === 3 && y === 3) || (x === 10 && y === 3),
          });
        } else if (isWallBorder) {
          corridorCells.push({
            x,
            y,
            walkable: false,
            fog: 'visible',
            marker: 'none',
            hasLantern: false,
          });
        } else {
          corridorCells.push({
            x,
            y,
            walkable: false,
            fog: 'hidden',
            marker: 'none',
            hasLantern: false,
          });
        }
      }
    }
    const corridorView: DungeonRenderView = {
      floor: 2,
      width: mapW,
      height: mapH,
      playerX: 6,
      playerY: 3,
      cells: corridorCells,
    };
    const stageB = createClipSpyCtx();
    const geomB = resolveViewportGeometry(corridorView, VIEWPORT.width, VIEWPORT.height);
    drawDungeonViewport(stageB.ctx, corridorView, VIEWPORT.width, VIEWPORT.height, 0.5, {
      skipPlayerToken: true,
    });
    expect(stageB.getSaveDepth()).toBe(0);

    const lighterClipsB = stageB.getLighterClipBlocks();
    expect(lighterClipsB).toHaveLength(2);
    const totalVisibleCellsB = corridorCells.filter((c) => c.fog === 'visible').length;
    const totalCoalescedRectsB = (lighterClipsB[0]?.rects.length ?? 0) + (lighterClipsB[1]?.rects.length ?? 0);
    // Walkable: 40 tiles -> 3 rects ([1..7]x[1..2], [1..12]x[3], [1..7]x[4..5]); Walls: 39 tiles -> <= 8 rects
    expect(lighterClipsB[0]?.rects.length).toBe(3);
    expect(totalCoalescedRectsB).toBeLessThanOrEqual(11);
    const reductionRatio = 1 - totalCoalescedRectsB / totalVisibleCellsB;
    expect(reductionRatio).toBeGreaterThanOrEqual(0.85);

    assertExactClipUnion(
      lighterClipsB[0]?.rects ?? [],
      computeExpectedOverlappingTiles(
        corridorCells.filter((c) => c.fog === 'visible' && c.walkable),
        corridorCells,
        [],
        geomB.originX,
        geomB.originY,
        geomB.tileSize,
        VIEWPORT.width,
        VIEWPORT.height,
        0.5,
        geomB.playerCx,
        geomB.playerCy,
      ),
      geomB.originX,
      geomB.originY,
      geomB.tileSize,
      'room+corridor walkable',
    );
    assertExactClipUnion(
      lighterClipsB[1]?.rects ?? [],
      computeExpectedOverlappingTiles(
        corridorCells.filter((c) => c.fog === 'visible' && !c.walkable),
        corridorCells,
        [],
        geomB.originX,
        geomB.originY,
        geomB.tileSize,
        VIEWPORT.width,
        VIEWPORT.height,
        0.5,
        geomB.playerCx,
        geomB.playerCy,
      ),
      geomB.originX,
      geomB.originY,
      geomB.tileSize,
      'room+corridor walls',
    );
  });

  it('culls out-of-light cells cleanly, emits 0 clip rects when light overlaps outer AABB hollow center with 0 wall tiles, and skips clip+drawImage when light misses outer AABB', () => {
    activeDom = installFakeDom();

    // 1. Hollow perimeter wall room (12x10) with single centered 3F patrol lantern (lightRadius: 3 -> radius <= 2.16 tiles).
    // Outer wall AABB [0..12, 0..10] encloses the light, yet 0 actual wall cells overlap the light!
    const w = 12;
    const h = 10;
    const hollowCells: DungeonRenderCell[] = [];
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const isWall = x === 0 || y === 0 || x === w - 1 || y === h - 1;
        hollowCells.push({
          x,
          y,
          walkable: !isWall,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
        });
      }
    }
    const patrol: readonly PatrolLanternRenderItem[] = [{ x: 5, y: 4, lightRadius: 3 }];
    const hollowView: DungeonRenderView = {
      floor: 3,
      width: w,
      height: h,
      playerX: Number.NaN,
      playerY: Number.NaN,
      cells: hollowCells,
      patrolLanterns: patrol,
    };

    const stage = createClipSpyCtx();
    const geom = resolveViewportGeometry(hollowView, VIEWPORT.width, VIEWPORT.height);
    drawDungeonViewport(stage.ctx, hollowView, VIEWPORT.width, VIEWPORT.height, 0, {
      skipPlayerToken: true,
    });
    expect(stage.getSaveDepth()).toBe(0);

    const lighterClips = stage.getLighterClipBlocks();
    expect(lighterClips).toHaveLength(2);
    // Walkable clip: ONLY tiles overlapping the ~5x5 light footprint around (5.5, 4.5) -> collapsed to 1 SINGLE rect!
    expect(lighterClips[0]?.rects.length).toBe(1);
    assertExactClipUnion(
      lighterClips[0]?.rects ?? [],
      computeExpectedOverlappingTiles(
        hollowCells.filter((c) => c.walkable),
        hollowCells,
        patrol,
        geom.originX,
        geom.originY,
        geom.tileSize,
        VIEWPORT.width,
        VIEWPORT.height,
        0,
        Number.NaN,
        Number.NaN,
      ),
      geom.originX,
      geom.originY,
      geom.tileSize,
      '3F patrol localized walkable footprint',
    );
    // Wall clip: 0 overlapping wall cells -> 0 ctx.rect() calls (empty clip path; 40 wall rects eliminated!)
    expect(lighterClips[1]?.rects.length).toBe(0);

    // 2. Strictly disjoint wall bucket: light & player at (14, 5), single visible wall far east at (24, 5) -> 0 wall clip & 0 wall drawImage!
    disposeTileCaches();
    const disjointCells: DungeonRenderCell[] = [
      { x: 14, y: 5, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
      { x: 24, y: 5, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
    ];
    const disjointStage = createClipSpyCtx();
    drawDungeonViewport(
      disjointStage.ctx,
      { floor: 1, width: 30, height: 12, playerX: 14, playerY: 5, cells: disjointCells },
      VIEWPORT.width,
      VIEWPORT.height,
      0.2,
      { skipPlayerToken: true, cameraX: 14, cameraY: 5 },
    );
    expect(disjointStage.getSaveDepth()).toBe(0);
    const disjointLighterClips = disjointStage.getLighterClipBlocks();
    expect(disjointLighterClips).toHaveLength(1);
    expect(disjointLighterClips[0]?.rects.length).toBe(1);
    expect(disjointLighterClips[0]?.drawImageCount).toBe(2); // sconce + player on walkable only; 0 wall clip/drawImage!
  });

  it('maintains 100% geometric clip-union equivalence across L/T/U-shapes, pillar holes, row gaps, unsorted/reversed >32 arrays, duplicates, negative coords, fractional origins, and single-cell maps', () => {
    activeDom = installFakeDom();

    // Helper to run and verify any cell topology
    const verifyTopology = (
      label: string,
      opts: {
        readonly floor?: 1 | 2 | 3 | 4 | 5;
        readonly width: number;
        readonly height: number;
        readonly cells: readonly DungeonRenderCell[];
        readonly playerX: number;
        readonly playerY: number;
        readonly cameraX?: number;
        readonly cameraY?: number;
        readonly patrolLanterns?: readonly PatrolLanternRenderItem[];
        readonly t?: number;
        readonly expectMaxWalkableRects?: number;
      },
    ) => {
      disposeTileCaches();
      const view: DungeonRenderView = {
        floor: opts.floor ?? 1,
        width: opts.width,
        height: opts.height,
        playerX: opts.playerX,
        playerY: opts.playerY,
        cells: opts.cells,
        ...(opts.patrolLanterns !== undefined ? { patrolLanterns: opts.patrolLanterns } : {}),
      };
      const t = opts.t ?? 0.42;
      const stage = createClipSpyCtx();
      const geom = resolveViewportGeometry(
        view,
        VIEWPORT.width,
        VIEWPORT.height,
        opts.cameraX,
        opts.cameraY,
      );
      drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, t, {
        skipPlayerToken: true,
        ...(opts.cameraX !== undefined ? { cameraX: opts.cameraX } : {}),
        ...(opts.cameraY !== undefined ? { cameraY: opts.cameraY } : {}),
      });
      expect(stage.getSaveDepth(), `${label}: balanced saveDepth`).toBe(0);

      const lighterClips = stage.getLighterClipBlocks();
      const walkCells = opts.cells.filter((c) => c.fog === 'visible' && c.walkable);
      const wallCells = opts.cells.filter((c) => c.fog === 'visible' && !c.walkable);
      const expectedWalk = computeExpectedOverlappingTiles(
        walkCells,
        opts.cells,
        opts.patrolLanterns ?? [],
        geom.originX,
        geom.originY,
        geom.tileSize,
        VIEWPORT.width,
        VIEWPORT.height,
        t,
        Number.isFinite(opts.playerX) ? geom.playerCx : Number.NaN,
        Number.isFinite(opts.playerY) ? geom.playerCy : Number.NaN,
      );
      const expectedWall = computeExpectedOverlappingTiles(
        wallCells,
        opts.cells,
        opts.patrolLanterns ?? [],
        geom.originX,
        geom.originY,
        geom.tileSize,
        VIEWPORT.width,
        VIEWPORT.height,
        t,
        Number.isFinite(opts.playerX) ? geom.playerCx : Number.NaN,
        Number.isFinite(opts.playerY) ? geom.playerCy : Number.NaN,
      );

      let clipIdx = 0;
      if (walkCells.length > 0 && expectedWalk.size > 0) {
        const block = lighterClips[clipIdx];
        clipIdx += 1;
        expect(block, `${label}: walkable clip present`).toBeDefined();
        if (opts.expectMaxWalkableRects !== undefined) {
          expect(block?.rects.length, `${label}: coalesced walkable rect cap`).toBeLessThanOrEqual(
            opts.expectMaxWalkableRects,
          );
        }
        assertExactClipUnion(
          block?.rects ?? [],
          expectedWalk,
          geom.originX,
          geom.originY,
          geom.tileSize,
          `${label} [walkable]`,
        );
      }
      if (wallCells.length > 0 && expectedWall.size > 0) {
        const block = lighterClips[clipIdx];
        expect(block, `${label}: wall clip present`).toBeDefined();
        assertExactClipUnion(
          block?.rects ?? [],
          expectedWall,
          geom.originX,
          geom.originY,
          geom.tileSize,
          `${label} [wall]`,
        );
      }
    };

    // 1. L-shaped room + central pillar hole + disconnected bottom row gap
    const lShapeCells: DungeonRenderCell[] = [];
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        const inUpperL = x >= 1 && x <= 3 && y >= 1 && y <= 4;
        const inLowerL = x >= 1 && x <= 6 && y >= 3 && y <= 4;
        const inDisconnectedStrip = x >= 1 && x <= 3 && y === 6; // gap at y=5!
        const isPillar = x === 2 && y === 3;
        const walkable = (inUpperL || inLowerL || inDisconnectedStrip) && !isPillar;
        lShapeCells.push({
          x,
          y,
          walkable,
          fog: 'visible',
          marker: 'none',
          hasLantern: x === 2 && y === 4,
        });
      }
    }
    verifyTopology('L-shape + pillar + row gap', {
      width: 8,
      height: 8,
      cells: lShapeCells,
      playerX: 3,
      playerY: 4,
      expectMaxWalkableRects: 5,
    });

    // 2. Unsorted small cell array (<= 32 cells -> insertion sort path) with duplicates
    const smallUnsorted: DungeonRenderCell[] = [
      { x: 4, y: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 2, y: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
      { x: 3, y: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 2, y: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: true }, // duplicate
      { x: 4, y: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 2, y: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 3, y: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 4, y: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: false }, // duplicate
    ];
    verifyTopology('small unsorted + duplicates (3x2 -> 1 rect)', {
      width: 8,
      height: 6,
      cells: smallUnsorted,
      playerX: 3,
      playerY: 2,
      expectMaxWalkableRects: 1,
    });

    // 3. Large reversed + shuffled array (> 32 cells -> heapsort path!) with duplicates
    const largeCells: DungeonRenderCell[] = [];
    for (let y = 7; y >= 1; y -= 1) {
      for (let x = 9; x >= 1; x -= 1) {
        if ((x === 5 && y === 4) || (x === 3 && y === 2)) continue; // two interior holes
        largeCells.push({
          x,
          y,
          walkable: true,
          fog: 'visible',
          marker: 'none',
          hasLantern: x === 4 && y === 4,
        });
      }
    }
    // Deterministic permutation + extra duplicate entries (> 60 walkable cells!)
    largeCells.push(
      { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 9, y: 7, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 4, y: 4, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
    );
    verifyTopology('large reversed + duplicates (>32 heapsort path)', {
      width: 11,
      height: 9,
      cells: largeCells,
      playerX: 5,
      playerY: 5,
      expectMaxWalkableRects: 8,
    });

    // 4. Negative grid coordinates (non-grid irregular view)
    const negCells: DungeonRenderCell[] = [];
    for (let y = -3; y <= -1; y += 1) {
      for (let x = -4; x <= -1; x += 1) {
        negCells.push({
          x,
          y,
          walkable: true,
          fog: 'visible',
          marker: 'none',
          hasLantern: x === -2 && y === -2,
        });
      }
    }
    verifyTopology('negative grid coords (-4..-1 x -3..-1 -> 1 rect)', {
      width: 4,
      height: 4,
      cells: negCells,
      playerX: -2,
      playerY: -2,
      cameraX: -2,
      cameraY: -2,
      expectMaxWalkableRects: 1,
    });

    // 5. Fractional camera/origin coordinates + 3F patrol lanterns
    const fracCells: DungeonRenderCell[] = [];
    for (let y = 0; y < 7; y += 1) {
      for (let x = 0; x < 9; x += 1) {
        const isWall = x === 0 || y === 0 || x === 8 || y === 6;
        fracCells.push({
          x,
          y,
          walkable: !isWall,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
        });
      }
    }
    verifyTopology('fractional camera origin + 3F patrol lanterns', {
      floor: 3,
      width: 9,
      height: 7,
      cells: fracCells,
      playerX: 4,
      playerY: 3,
      cameraX: 4.37,
      cameraY: 3.19,
      patrolLanterns: [
        { x: 2, y: 2, lightRadius: 3 },
        { x: 6, y: 4, lightRadius: 3 },
      ],
      t: 0.73,
      expectMaxWalkableRects: 1,
    });

    // 6. Single-cell map
    verifyTopology('single cell (1x1 -> 1 rect)', {
      width: 1,
      height: 1,
      cells: [{ x: 0, y: 0, walkable: true, fog: 'visible', marker: 'none', hasLantern: true }],
      playerX: 0,
      playerY: 0,
      expectMaxWalkableRects: 1,
    });
  });

  it('recovers cleanly with saveDepth === 0 and zero corrupted scratch on mid-rect, mid-clip, and mid-drawImage throws AND nested re-entrancy', () => {
    activeDom = installFakeDom();

    const buildRoom = (w: number, h: number, floor: 1 | 2 | 3 = 1): DungeonRenderView => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const isWall = x === 0 || y === 0 || x === w - 1 || y === h - 1;
          cells.push({
            x,
            y,
            walkable: !isWall,
            fog: 'visible',
            marker: 'none',
            hasLantern: (x === 2 && y === 2) || (x === w - 3 && y === h - 3),
          });
        }
      }
      return {
        floor,
        width: w,
        height: h,
        playerX: Math.floor(w / 2),
        playerY: Math.floor(h / 2),
        cells,
      };
    };

    const view = buildRoom(9, 7, 1);
    const geom = resolveViewportGeometry(view, VIEWPORT.width, VIEWPORT.height);

    // Baseline reference
    const refStage = createClipSpyCtx();
    drawDungeonViewport(refStage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });
    const refLighterClips = refStage.getLighterClipBlocks();
    expect(refLighterClips).toHaveLength(2);

    // 1. Throw mid-clip during Pass-3 ctx.rect() (e.g. on wall clip's 2nd coalesced rect)
    const rectThrowStage = createClipSpyCtx({ throwOnPass3RectAt: 5 });
    expect(() =>
      drawDungeonViewport(rectThrowStage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25, {
        skipPlayerToken: true,
      }),
    ).toThrow('injected pass3 rect failure #5');
    expect(rectThrowStage.getSaveDepth()).toBe(0);

    // 2. Throw during Pass-3 ctx.clip()
    const clipThrowStage = createClipSpyCtx({ throwOnPass3ClipAt: 3 });
    expect(() =>
      drawDungeonViewport(clipThrowStage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25, {
        skipPlayerToken: true,
      }),
    ).toThrow('injected pass3 clip failure #3');
    expect(clipThrowStage.getSaveDepth()).toBe(0);

    // 3. Throw during Pass-3 lighter drawImage()
    const drawThrowStage = createClipSpyCtx({ throwOnLighterDrawImageAt: 2 });
    drawThrowStage.ctx.globalAlpha = 0.67;
    expect(() =>
      drawDungeonViewport(drawThrowStage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25, {
        skipPlayerToken: true,
      }),
    ).toThrow('injected lighter drawImage failure #2');
    expect(drawThrowStage.getSaveDepth()).toBe(0);
    expect(drawThrowStage.ctx.globalAlpha).toBeCloseTo(0.67, 6);

    // 4. Subsequent clean call matches baseline 1:1 (zero stale scratch or stuck in-use flag)
    const postThrowStage = createClipSpyCtx();
    drawDungeonViewport(postThrowStage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });
    expect(postThrowStage.getSaveDepth()).toBe(0);
    expect(postThrowStage.getLighterClipBlocks()).toEqual(refLighterClips);

    // 5. Re-entrancy: nested drawDungeonViewport invoked synchronously from inside Pass-3 ctx.rect() AND lighter drawImage()
    const nestedView = buildRoom(7, 5, 2);
    const nestedGeom = resolveViewportGeometry(nestedView, VIEWPORT.width, VIEWPORT.height);
    const nestedStageRect = createClipSpyCtx();
    const nestedStageDraw = createClipSpyCtx();
    let firedRectReentry = false;
    let firedDrawReentry = false;

    const reentryStage = createClipSpyCtx({
      onPass3Rect: (idx) => {
        if (!firedRectReentry && idx === 3) {
          firedRectReentry = true;
          drawDungeonViewport(nestedStageRect.ctx, nestedView, VIEWPORT.width, VIEWPORT.height, 0.5, {
            skipPlayerToken: true,
          });
        }
      },
      onLighterDrawImage: (idx) => {
        if (!firedDrawReentry && idx === 1) {
          firedDrawReentry = true;
          drawDungeonViewport(nestedStageDraw.ctx, nestedView, VIEWPORT.width, VIEWPORT.height, 0.5, {
            skipPlayerToken: true,
          });
        }
      },
    });

    drawDungeonViewport(reentryStage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });

    expect(firedRectReentry).toBe(true);
    expect(firedDrawReentry).toBe(true);
    expect(reentryStage.getSaveDepth()).toBe(0);
    expect(nestedStageRect.getSaveDepth()).toBe(0);
    expect(nestedStageDraw.getSaveDepth()).toBe(0);

    // Both outer AND both nested calls must produce exact uncorrupted clip unions and drawImage counts
    expect(reentryStage.getLighterClipBlocks()).toEqual(refLighterClips);
    for (const nested of [nestedStageRect, nestedStageDraw]) {
      const nClips = nested.getLighterClipBlocks();
      expect(nClips).toHaveLength(2);
      expect(nClips[0]?.rects.length).toBe(1);
      expect(nClips[1]?.rects.length).toBe(4);
      assertExactClipUnion(
        nClips[0]?.rects ?? [],
        computeExpectedOverlappingTiles(
          nestedView.cells.filter((c) => c.walkable),
          nestedView.cells,
          [],
          nestedGeom.originX,
          nestedGeom.originY,
          nestedGeom.tileSize,
          VIEWPORT.width,
          VIEWPORT.height,
          0.5,
          nestedGeom.playerCx,
          nestedGeom.playerCy,
        ),
        nestedGeom.originX,
        nestedGeom.originY,
        nestedGeom.tileSize,
        'nested re-entrant walkable',
      );
    }

    assertExactClipUnion(
      reentryStage.getLighterClipBlocks()[0]?.rects ?? [],
      computeExpectedOverlappingTiles(
        view.cells.filter((c) => c.walkable),
        view.cells,
        [],
        geom.originX,
        geom.originY,
        geom.tileSize,
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        geom.playerCx,
        geom.playerCy,
      ),
      geom.originX,
      geom.originY,
      geom.tileSize,
      'outer re-entrant walkable',
    );
  });

  it('keeps zero Map.prototype.set churn on steady-state frames (seals, sconces, 3F patrol lanterns, player token) and zero TypeScript postfix `!` in src/render/tiles.ts', () => {
    activeDom = installFakeDom();
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < 7; y += 1) {
      for (let x = 0; x < 9; x += 1) {
        const isWall = x === 0 || y === 0 || x === 8 || y === 6;
        cells.push({
          x,
          y,
          walkable: !isWall,
          fog: 'visible',
          marker:
            x === 4 && y === 2
              ? 'exit'
              : x === 5 && y === 4
                ? 'boss'
                : x === 4 && y === 0
                  ? 'secret'
                  : 'none',
          hasLantern: (x === 2 && y === 2) || (x === 6 && y === 4),
        });
      }
    }
    const view: DungeonRenderView = {
      floor: 3,
      width: 9,
      height: 7,
      playerX: 4,
      playerY: 3,
      cells,
      patrolLanterns: [{ x: 3, y: 3, lightRadius: 3 }],
    };

    const stage = createClipSpyCtx();
    // Warm up caches
    drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0);
    drawPlayerToken(stage.ctx, 640, 360, 48, 0);

    const setSpy = vi.spyOn(Map.prototype, 'set');
    try {
      for (let k = 1; k <= 12; k += 1) {
        drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, k * 0.19);
        drawPlayerToken(stage.ctx, 640, 360, 48, k * 0.19);
      }
      expect(setSpy).not.toHaveBeenCalled();
    } finally {
      setSpy.mockRestore();
    }

    // Verify ZERO TypeScript postfix non-null assertions `!` in src/render/tiles.ts
    const tilesSrc = fs.readFileSync(path.resolve(__dirname, '../src/render/tiles.ts'), 'utf8');
    let stripped = '';
    for (let i = 0; i < tilesSrc.length; ) {
      const ch = tilesSrc[i] ?? '';
      const next = tilesSrc[i + 1] ?? '';
      if (ch === '/' && next === '/') {
        while (i < tilesSrc.length && tilesSrc[i] !== '\n') i += 1;
      } else if (ch === '/' && next === '*') {
        i += 2;
        while (i < tilesSrc.length && !(tilesSrc[i] === '*' && tilesSrc[i + 1] === '/')) {
          if (tilesSrc[i] === '\n') stripped += '\n';
          i += 1;
        }
        i += 2;
      } else if (ch === "'" || ch === '"' || ch === '`') {
        const q = ch;
        stripped += q;
        i += 1;
        while (i < tilesSrc.length && tilesSrc[i] !== q) {
          if (tilesSrc[i] === '\\') i += 2;
          else {
            if (tilesSrc[i] === '\n') stripped += '\n';
            i += 1;
          }
        }
        stripped += q;
        i += 1;
      } else {
        stripped += ch;
        i += 1;
      }
    }
    const lines = stripped.split('\n');
    const hits: string[] = [];
    for (let ln = 0; ln < lines.length; ln += 1) {
      const line = lines[ln] ?? '';
      for (const m of line.matchAll(/!(?!=)/g)) {
        const idx = m.index ?? 0;
        const before = line.slice(0, idx).trimEnd();
        const prevCh = before[before.length - 1] ?? '';
        if (
          /[A-Za-z0-9_$)\]]/.test(prevCh) &&
          !/\b(?:return|case|throw|yield|await|typeof|void|delete|in|of|new)$/.test(before)
        ) {
          hits.push(`L${ln + 1}: ${line.trim()}`);
        }
      }
    }
    expect(hits, 'src/render/tiles.ts must contain 0 TypeScript postfix `!` assertions').toEqual([]);
  });
});
