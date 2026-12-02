import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => ({
          getContext: () => null,
          refresh: () => {},
        }),
      };
      public readonly add = { image: () => ({ destroy: () => {} }) };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = { once: () => {}, off: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { VIEWPORT } from '../src/render/coords';
import type { FloorNumber } from '../src/render/floorThemes';
import {
  disposeTileCaches,
  drawDungeonViewport,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';
import { buildStageDungeonView } from '../src/scenes/ExploreScene';
import { createRun, type RunState, type TileKind } from '../src/sim/index';
import { createLiveViewModelSource, projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { DungeonView, MinimapCellView } from '../src/ui/viewModel';

// =============================================================================
// Lightweight Geometry-Tracking Canvas2D Spy + Offscreen Cache DOM Harness
// =============================================================================

interface PaintOp {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly alpha: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly sig: string;
}

interface SpyCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: PaintOp[];
  readonly counts: {
    clearRect: number;
    drawImage: number;
  };
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function formatStyle(style: unknown): string {
  if (typeof style === 'string') return style;
  if (style !== null && typeof style === 'object' && '__gradKey' in style) {
    return String((style as { readonly __gradKey: string }).__gradKey);
  }
  return '<unknown>';
}

function createSpyCtx(): SpyCtxHandle {
  const paints: PaintOp[] = [];
  const counts = { clearRect: 0, drawImage: 0 };

  interface Frame {
    readonly fillStyle: unknown;
    readonly strokeStyle: unknown;
    readonly lineWidth: number;
    readonly globalAlpha: number;
    readonly tx: number;
    readonly ty: number;
    readonly sx: number;
    readonly sy: number;
  }

  const stack: Frame[] = [];
  let saveDepth = 0;
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let globalAlpha = 1;
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;

  let pathMinX = Number.POSITIVE_INFINITY;
  let pathMaxX = Number.NEGATIVE_INFINITY;
  let pathMinY = Number.POSITIVE_INFINITY;
  let pathMaxY = Number.NEGATIVE_INFINITY;
  let pathTokens: string[] = [];

  const resetPath = (): void => {
    pathMinX = Number.POSITIVE_INFINITY;
    pathMaxX = Number.NEGATIVE_INFINITY;
    pathMinY = Number.POSITIVE_INFINITY;
    pathMaxY = Number.NEGATIVE_INFINITY;
    pathTokens = [];
  };

  const track = (wx: number, wy: number): void => {
    if (wx < pathMinX) pathMinX = wx;
    if (wx > pathMaxX) pathMaxX = wx;
    if (wy < pathMinY) pathMinY = wy;
    if (wy > pathMaxY) pathMaxY = wy;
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
    lineCap: 'butt' as CanvasLineCap,
    lineJoin: 'miter' as CanvasLineJoin,
    miterLimit: 10,
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    globalCompositeOperation: 'source-over' as GlobalCompositeOperation,
    save(): void {
      saveDepth += 1;
      stack.push({ fillStyle, strokeStyle, lineWidth, globalAlpha, tx, ty, sx, sy });
    },
    restore(): void {
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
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
    beginPath(): void {
      resetPath();
    },
    closePath(): void {
      pathTokens.push('Z');
    },
    moveTo(x: number, y: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      track(wx, wy);
      pathTokens.push(`M(${wx.toFixed(2)},${wy.toFixed(2)})`);
    },
    lineTo(x: number, y: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      track(wx, wy);
      pathTokens.push(`L(${wx.toFixed(2)},${wy.toFixed(2)})`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      const wcx = tx + cpx * sx;
      const wcy = ty + cpy * sy;
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      track(wcx, wcy);
      track(wx, wy);
      pathTokens.push(`Q(${wcx.toFixed(2)},${wcy.toFixed(2)},${wx.toFixed(2)},${wy.toFixed(2)})`);
    },
    bezierCurveTo(): void {},
    arc(x: number, y: number, r: number, s: number, e: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      const rx = Math.abs(r * sx);
      const ry = Math.abs(r * sy);
      track(wx - rx, wy - ry);
      track(wx + rx, wy + ry);
      pathTokens.push(
        `A(${wx.toFixed(2)},${wy.toFixed(2)},${r.toFixed(2)},${s.toFixed(2)},${e.toFixed(2)})`,
      );
    },
    rect(x: number, y: number, w: number, h: number): void {
      const wx0 = tx + x * sx;
      const wy0 = ty + y * sy;
      const wx1 = tx + (x + w) * sx;
      const wy1 = ty + (y + h) * sx;
      track(wx0, wy0);
      track(wx1, wy1);
      pathTokens.push(
        `R(${wx0.toFixed(2)},${wy0.toFixed(2)},${(w * sx).toFixed(2)},${(h * sy).toFixed(2)})`,
      );
    },
    clip(): void {},
    fill(): void {
      if (!Number.isFinite(pathMinX) || pathMinX > pathMaxX) return;
      paints.push({
        op: 'fill',
        style: formatStyle(fillStyle),
        alpha: globalAlpha,
        minX: pathMinX,
        maxX: pathMaxX,
        minY: pathMinY,
        maxY: pathMaxY,
        sig: `fill:${pathTokens.join(';')}`,
      });
    },
    stroke(): void {
      if (!Number.isFinite(pathMinX) || pathMinX > pathMaxX) return;
      const half = lineWidth * 0.5;
      paints.push({
        op: 'stroke',
        style: formatStyle(strokeStyle),
        alpha: globalAlpha,
        minX: pathMinX - half,
        maxX: pathMaxX + half,
        minY: pathMinY - half,
        maxY: pathMaxY + half,
        sig: `stroke(${lineWidth.toFixed(2)}):${pathTokens.join(';')}`,
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      const wx0 = tx + x * sx;
      const wy0 = ty + y * sy;
      const wx1 = tx + (x + w) * sx;
      const wy1 = ty + (y + h) * sy;
      paints.push({
        op: 'fillRect',
        style: formatStyle(fillStyle),
        alpha: globalAlpha,
        minX: Math.min(wx0, wx1),
        maxX: Math.max(wx0, wx1),
        minY: Math.min(wy0, wy1),
        maxY: Math.max(wy0, wy1),
        sig: `fillRect(${wx0.toFixed(2)},${wy0.toFixed(2)},${(w * sx).toFixed(2)},${(h * sy).toFixed(2)})`,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      const wx0 = tx + x * sx;
      const wy0 = ty + y * sy;
      const wx1 = tx + (x + w) * sx;
      const wy1 = ty + (y + h) * sy;
      const half = lineWidth * 0.5;
      paints.push({
        op: 'strokeRect',
        style: formatStyle(strokeStyle),
        alpha: globalAlpha,
        minX: Math.min(wx0, wx1) - half,
        maxX: Math.max(wx0, wx1) + half,
        minY: Math.min(wy0, wy1) - half,
        maxY: Math.max(wy0, wy1) + half,
        sig: `strokeRect(${wx0.toFixed(2)},${wy0.toFixed(2)},${(w * sx).toFixed(2)},${(h * sy).toFixed(2)})`,
      });
    },
    clearRect(): void {
      counts.clearRect += 1;
    },
    drawImage(): void {
      counts.drawImage += 1;
    },
    setLineDash(): void {},
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      const stops: string[] = [];
      const grad = {
        __gradKey: `L(${x0.toFixed(1)},${y0.toFixed(1)}->${x1.toFixed(1)},${y1.toFixed(1)})`,
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset}:${color}`);
          grad.__gradKey = `L(${x0.toFixed(1)},${y0.toFixed(1)}->${x1.toFixed(1)},${y1.toFixed(1)}:${stops.join(',')})`;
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
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    paints,
    counts,
    getSaveDepth: () => saveDepth,
    reset() {
      paints.length = 0;
      counts.clearRect = 0;
      counts.drawImage = 0;
      resetPath();
    },
  };
}

interface SpyCanvas {
  width: number;
  height: number;
  readonly spy: SpyCtxHandle;
  getContext(kind: string): CanvasRenderingContext2D | null;
}

interface SpyDom {
  readonly findStaticCanvas: () => SpyCanvas | undefined;
  readonly restore: () => void;
}

let activeDom: SpyDom | null = null;

function installSpyDom(): SpyDom {
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases: SpyCanvas[] = [];

  Object.defineProperty(globalThis, 'document', {
    value: {
      createElement(tag: string): unknown {
        if (tag.toLowerCase() !== 'canvas') return {};
        const spy = createSpyCtx();
        const canvas: SpyCanvas = {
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
    },
    configurable: true,
    writable: true,
  });

  return {
    findStaticCanvas: () =>
      canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height),
    restore(): void {
      if (prevDesc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDesc);
      }
    },
  };
}

function computeStaticTileOrigin(
  gridWidth: number,
  gridHeight: number,
  playerX: number,
  playerY: number,
  tileX: number,
  tileY: number,
): { readonly tx: number; readonly ty: number; readonly tileSize: number } {
  const rawTileSize = Math.floor(
    Math.min((VIEWPORT.width * 0.72) / gridWidth, (VIEWPORT.height * 0.76) / gridHeight),
  );
  const tileSize = Math.max(48, Math.min(64, rawTileSize));
  const originX = Math.round(VIEWPORT.width * 0.5 - (playerX + 0.5) * tileSize);
  const originY = Math.round(VIEWPORT.height * 0.5 - (playerY + 0.5) * tileSize);
  const pad = tileSize * 2;
  return {
    tx: originX + pad + tileX * tileSize,
    ty: originY + pad + tileY * tileSize,
    tileSize,
  };
}

function extractTilePaints(
  paints: readonly PaintOp[],
  tx: number,
  ty: number,
  tileSize: number,
): readonly string[] {
  const eps = 1.5;
  const out: string[] = [];
  for (const p of paints) {
    if (
      p.minX >= tx - eps &&
      p.maxX <= tx + tileSize + eps &&
      p.minY >= ty - eps &&
      p.maxY <= ty + tileSize + eps
    ) {
      out.push(`${p.op}|${p.style}|${p.alpha.toFixed(3)}|${p.sig}`);
    }
  }
  return out;
}

function renderColdTilePaints(
  view: DungeonRenderView,
  tileX: number,
  tileY: number,
): readonly string[] {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
  }
  activeDom = installSpyDom();
  const main = createSpyCtx();
  drawDungeonViewport(main.ctx, view, VIEWPORT.width, VIEWPORT.height, 0, {
    skipPlayerToken: true,
  });
  expect(main.getSaveDepth()).toBe(0);
  const sc = activeDom.findStaticCanvas();
  expect(sc).toBeDefined();
  if (sc === undefined) {
    return [];
  }
  expect(sc.spy.getSaveDepth()).toBe(0);
  const geom = computeStaticTileOrigin(
    view.width,
    view.height,
    view.playerX,
    view.playerY,
    tileX,
    tileY,
  );
  return extractTilePaints(sc.spy.paints, geom.tx, geom.ty, geom.tileSize);
}

/**
 * Builds a synthetic RunState from ASCII tile rows (`#` wall, `.` floor, `c` corridor, `>` stairs_down)
 * with explicit per-cell fog overrides.
 */
function buildRunStateFromAscii(
  baseRun: RunState,
  rows: readonly string[],
  options: {
    readonly floor: FloorNumber;
    readonly playerX: number;
    readonly playerY: number;
    readonly isVisible?: (x: number, y: number) => boolean;
    readonly isExplored?: (x: number, y: number) => boolean;
  },
): RunState {
  const height = rows.length;
  const width = rows[0]?.length ?? 0;
  const total = width * height;
  const tiles: TileKind[] = new Array<TileKind>(total).fill('wall');
  const visible: boolean[] = new Array<boolean>(total).fill(false);
  const explored: boolean[] = new Array<boolean>(total).fill(false);
  let stairsPos = { x: options.playerX, y: options.playerY };

  for (let y = 0; y < height; y += 1) {
    const row = rows[y] ?? '';
    for (let x = 0; x < width; x += 1) {
      const idx = y * width + x;
      const ch = row[x] ?? '#';
      if (ch === 'c') tiles[idx] = 'corridor';
      else if (ch === '.') tiles[idx] = 'floor';
      else if (ch === '>') {
        tiles[idx] = 'stairs_down';
        stairsPos = { x, y };
      } else {
        tiles[idx] = 'wall';
      }
      const vis = options.isVisible ? options.isVisible(x, y) : true;
      const exp = options.isExplored ? options.isExplored(x, y) : vis;
      visible[idx] = vis;
      explored[idx] = exp || vis;
    }
  }

  return {
    ...baseRun,
    floor: options.floor,
    maxFloors: 5,
    dungeon: {
      ...baseRun.dungeon,
      floorIndex: options.floor,
      width,
      height,
      tiles,
      visible,
      explored,
      rooms: [],
      encounters: [],
      shrines: [],
      sanctuaries: [],
      vaults: [],
      traps: [],
      altars: [],
      eliteTrials: [],
      secretRooms: [],
      playerPos: { x: options.playerX, y: options.playerY },
      stairsPos,
      stairsUnlocked: true,
    },
  };
}

function stripIsCorridor(view: DungeonRenderView): DungeonRenderView {
  return {
    ...view,
    cells: view.cells.map((c): DungeonRenderCell => ({
      x: c.x,
      y: c.y,
      walkable: c.walkable,
      fog: c.fog,
      marker: c.marker,
      hasLantern: c.hasLantern,
    })),
  };
}

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// R60-B: MinimapCellView.isCorridor Passthrough Tests
// =============================================================================

describe('R60-B: MinimapCellView.isCorridor liveAdapter projection & zero-alloc contract', () => {
  it('sets isCorridor: true strictly on tile === "corridor" and isCorridor: false on floor/stairs_down/wall across live & synthetic floors', () => {
    const baseRun = createRun(2026060, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    // 1) Real generated floor: 1-to-1 parity across every cell in every fog state
    const liveVm = projectRunStateToViewModel(baseRun, { content: CONTENT_PACK });
    expect(liveVm.dungeon.cells.length).toBe(baseRun.dungeon.tiles.length);
    let corridorCells = 0;
    let roomFloorCells = 0;
    let wallCells = 0;
    for (let i = 0; i < baseRun.dungeon.tiles.length; i += 1) {
      const tile = baseRun.dungeon.tiles[i];
      const cell = liveVm.dungeon.cells[i]!;
      expect(typeof cell.isCorridor).toBe('boolean');
      expect(cell.isCorridor).toBe(tile === 'corridor');
      if (tile === 'corridor') corridorCells += 1;
      else if (tile === 'floor' || tile === 'stairs_down') roomFloorCells += 1;
      else wallCells += 1;
    }
    expect(corridorCells).toBeGreaterThan(0);
    expect(roomFloorCells).toBeGreaterThan(0);
    expect(wallCells).toBeGreaterThan(0);

    // 2) Synthetic 4-tile matrix covering every TileKind + fog combination
    const synthetic = buildRunStateFromAscii(baseRun, ['#.', 'c>'], {
      floor: 3,
      playerX: 1,
      playerY: 0,
      isVisible: (x, y) => y === 0,
      isExplored: (x, y) => x === 0 && y === 1,
    });
    const source = createLiveViewModelSource(() => synthetic, { content: CONTENT_PACK });
    const synVm = source.getSnapshot();
    expect(synVm.dungeon.cells.map((c) => ({ walkable: c.walkable, fog: c.fog, isCorridor: c.isCorridor }))).toEqual([
      { walkable: false, fog: 'visible', isCorridor: false }, // wall
      { walkable: true, fog: 'visible', isCorridor: false }, // floor
      { walkable: true, fog: 'explored', isCorridor: true }, // corridor
      { walkable: true, fog: 'hidden', isCorridor: false }, // stairs_down
    ]);

    // 3) Source-level zero-alloc invariant on projectDungeon..projectRelics
    const adapterSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/liveAdapter.ts'), 'utf8');
    const fnStart = adapterSrc.indexOf('function projectDungeon(');
    const fnEnd = adapterSrc.indexOf('function projectRelics(', fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const projectDungeonSrc = adapterSrc.slice(fnStart, fnEnd);
    expect(projectDungeonSrc).not.toContain('new Map<string');
    expect(projectDungeonSrc).not.toContain('new Set<string');
    expect(projectDungeonSrc).not.toMatch(/`\$\{[^}]+\},\$\{[^}]+\}`/);
  });
});

describe('R60-B: buildStageDungeonView -> tiles.ts exact corridor fast path on 5-tile colonnade rooms', () => {
  const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];

  // 5-tile-wide colonnade hall (x=4..8, y=1..5) with symmetric pillars at (5,2), (7,2), (5,4), (7,4),
  // entered from the west via an explicit 1-tile corridor at (1,2)-(3,2).
  const COLONNADE_MAP: readonly string[] = [
    '##########', // y=0
    '####.....#', // y=1  (5-tile wide room: x=4..8)
    '#ccc.#.#.#', // y=2  corridor (1,2)-(3,2) -> room mouth (4,2) facing pillar (5,2)
    '####.....#', // y=3
    '####.#.#.#', // y=4  aisle (4,4) pinched between outer wall (3,4) & pillar (5,4)
    '####.....#', // y=5
    '##########', // y=6
  ];

  // Reference unobstructed room with identical coordinates for (4,4) to verify true room-floor paving
  const UNOBSTRUCTED_ROOM_MAP: readonly string[] = [
    '##########',
    '####.....#',
    '#ccc.....#',
    '####.....#',
    '####.....#',
    '####.....#',
    '##########',
  ];

  it('forwards isCorridor from liveAdapter through buildStageDungeonView so tiles.ts takes exact fast paths on 5-tile colonnade doorway mouths, colonnade aisles under partial FOV, and corridor FOV tips across Floors 1-5', () => {
    const baseRun = createRun(2026061, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    for (const floor of ALL_FLOORS) {
      // Scenario A: Player at corridor mouth (3,2) peeking into 5-tile colonnade room.
      // Pillar (5,2) blocks mouthFwd, and corridor doorway occludes (5,1) & (5,3) behind FOV.
      // Explicit isCorridor (true on corridor (3,2), false on room mouth (4,2)) MUST trigger
      // tiles.ts exact doorway threshold sill (石槛), whereas legacy undefined fails the 2x2 heuristic!
      const doorwayRun = buildRunStateFromAscii(baseRun, COLONNADE_MAP, {
        floor,
        playerX: 3,
        playerY: 2,
        isVisible: (x, y) => !(x >= 5 && (y === 1 || y === 3)),
      });
      const doorwayVm = projectRunStateToViewModel(doorwayRun, { content: CONTENT_PACK });
      const doorwayStage = buildStageDungeonView(doorwayVm.dungeon);

      const corrMouthCell = doorwayStage.cells.find((c) => c.x === 3 && c.y === 2);
      const roomMouthCell = doorwayStage.cells.find((c) => c.x === 4 && c.y === 2);
      expect(corrMouthCell?.isCorridor, `${floor}F corridor mouth must have isCorridor=true`).toBe(true);
      expect(roomMouthCell?.isCorridor, `${floor}F colonnade room mouth must have isCorridor=false`).toBe(false);

      const exactDoorwayPaints = renderColdTilePaints(doorwayStage, 3, 2);
      const legacyDoorwayPaints = renderColdTilePaints(stripIsCorridor(doorwayStage), 3, 2);
      expect(
        exactDoorwayPaints.length,
        `${floor}F explicit isCorridor passthrough must paint doorway sill on 5-tile colonnade room mouth even with pillar + occluded flanks`,
      ).toBeGreaterThan(legacyDoorwayPaints.length);

      // Scenario B: Colonnade aisle tile (4,4) pinched between outer wall (3,4) and interior pillar (5,4),
      // while (5,5) south of the pillar is still hidden in FOV.
      // Explicit isCorridor=false MUST keep (4,4) on genuine room-floor paving ('none'), matching the
      // unobstructed room bit-for-bit, whereas legacy undefined misclassifies (4,4) as a vertical corridor!
      const aisleRun = buildRunStateFromAscii(baseRun, COLONNADE_MAP, {
        floor,
        playerX: 4,
        playerY: 3,
        isVisible: (x, y) => !(x === 5 && y === 5),
      });
      const aisleStage = buildStageDungeonView(
        projectRunStateToViewModel(aisleRun, { content: CONTENT_PACK }).dungeon,
      );
      const aisleCell = aisleStage.cells.find((c) => c.x === 4 && c.y === 4);
      expect(aisleCell?.walkable).toBe(true);
      expect(aisleCell?.isCorridor, `${floor}F colonnade aisle must have isCorridor=false`).toBe(false);

      const refRoomRun = buildRunStateFromAscii(baseRun, UNOBSTRUCTED_ROOM_MAP, {
        floor,
        playerX: 4,
        playerY: 3,
        isVisible: (x, y) => !(x === 5 && y === 5),
      });
      const refRoomStage = buildStageDungeonView(
        projectRunStateToViewModel(refRoomRun, { content: CONTENT_PACK }).dungeon,
      );

      // Compare only floor paving + west outer wall shadow by keeping (5,4) wall present vs legacy:
      // Note (5,4) is east of (4,4) and neither casts westShadow nor northShadow onto (4,4),
      // so the ONLY difference between (4,4) in colonnade vs unobstructed room is corridorAxis!
      const exactAislePaints = renderColdTilePaints(aisleStage, 4, 4);
      const refRoomPaints = renderColdTilePaints(refRoomStage, 4, 4);
      const legacyAislePaints = renderColdTilePaints(stripIsCorridor(aisleStage), 4, 4);

      expect(
        exactAislePaints,
        `${floor}F explicit isCorridor=false on 5-tile colonnade aisle must render genuine room floor (never vertical corridor)`,
      ).toEqual(refRoomPaints);
      // Note: dev-world@fa18940 (Audit 3bccbef4 P1) also fixed legacy undefined 4-pillar colonnade
      // misclassification in tiles.ts, so legacyAislePaints now matches refRoomPaints too (Scenario C
      // below continues verifying explicit isCorridor=true vs legacy undefined divergence).
      expect(
        legacyAislePaints,
        `${floor}F legacy undefined colonnade aisle now also renders room floor after dev-world@fa18940`,
      ).toEqual(refRoomPaints);

      // Scenario C: Corridor FOV tip (3,2) with south flank wall (3,3) still hidden,
      // west neighbor (2,2) visible corridor (isCorridor=true).
      // Explicit isCorridor=true preserves horizontal corridor paving via cardinal corridor continuation,
      // whereas legacy undefined degrades to 'none'.
      const tipRun = buildRunStateFromAscii(baseRun, COLONNADE_MAP, {
        floor,
        playerX: 2,
        playerY: 2,
        isVisible: (x, y) => !(x === 3 && y === 3) && x <= 3,
      });
      const tipStage = buildStageDungeonView(
        projectRunStateToViewModel(tipRun, { content: CONTENT_PACK }).dungeon,
      );
      const exactTipPaints = renderColdTilePaints(tipStage, 3, 2);
      const legacyTipPaints = renderColdTilePaints(stripIsCorridor(tipStage), 3, 2);
      expect(
        exactTipPaints,
        `${floor}F explicit isCorridor=true on FOV tip preserves directional corridor paving`,
      ).not.toEqual(legacyTipPaints);
    }
  });

  it('maintains bit-exact StaticDungeonCache incremental parity when revealing tiles behind a 5-tile colonnade pillar', () => {
    const baseRun = createRun(2026062, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    const beforeRun = buildRunStateFromAscii(baseRun, COLONNADE_MAP, {
      floor: 2,
      playerX: 4,
      playerY: 3,
      isVisible: (x, y) => !(x === 5 && y === 5),
    });
    const afterRun = buildRunStateFromAscii(baseRun, COLONNADE_MAP, {
      floor: 2,
      playerX: 4,
      playerY: 3,
      isVisible: () => true,
    });

    const beforeStage = buildStageDungeonView(
      projectRunStateToViewModel(beforeRun, { content: CONTENT_PACK }).dungeon,
    );
    const afterStage = buildStageDungeonView(
      projectRunStateToViewModel(afterRun, { content: CONTENT_PACK }).dungeon,
    );

    const coldAfter = renderColdTilePaints(afterStage, 5, 5);

    disposeTileCaches();
    if (activeDom !== null) activeDom.restore();
    activeDom = installSpyDom();
    const main = createSpyCtx();
    drawDungeonViewport(main.ctx, beforeStage, VIEWPORT.width, VIEWPORT.height, 0.1, {
      skipPlayerToken: true,
    });
    const sc = activeDom.findStaticCanvas();
    expect(sc).toBeDefined();
    if (sc === undefined) return;

    sc.spy.reset();
    drawDungeonViewport(main.ctx, afterStage, VIEWPORT.width, VIEWPORT.height, 0.2, {
      skipPlayerToken: true,
    });
    expect(main.getSaveDepth()).toBe(0);
    expect(sc.spy.getSaveDepth()).toBe(0);
    expect(sc.spy.counts.clearRect).toBe(1);

    const geom = computeStaticTileOrigin(
      afterStage.width,
      afterStage.height,
      afterStage.playerX,
      afterStage.playerY,
      5,
      5,
    );
    expect(extractTilePaints(sc.spy.paints, geom.tx, geom.ty, geom.tileSize)).toEqual(coldAfter);
  });
});

describe('R60-B: buildStageDungeonView zero drift on minimal and malformed MinimapCellView inputs', () => {
  it('omits isCorridor cleanly when omitted or non-boolean, preserves true/false strictly, and never throws on malformed dungeon.cells', () => {
    const minimalCells: MinimapCellView[] = [
      { x: 0, y: 0, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 1, y: 0, walkable: true, fog: 'visible', marker: 'encounter', hasLantern: false, isCorridor: true },
      { x: 2, y: 0, walkable: true, fog: 'explored', marker: 'relic', hasLantern: false, isCorridor: false },
      { x: 3, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: true },
    ];
    const minimalDungeon: DungeonView = {
      floor: 1,
      maxFloor: 5,
      floorTitle: '残灯外庭',
      width: 4,
      height: 1,
      playerX: 0,
      playerY: 0,
      turn: 1,
      cells: minimalCells,
    };

    const minimalStage = buildStageDungeonView(minimalDungeon);
    expect(minimalStage.cells).toHaveLength(4);
    expect('isCorridor' in minimalStage.cells[0]!).toBe(false);
    expect(minimalStage.cells[0]?.isCorridor).toBeUndefined();
    expect(minimalStage.cells[1]?.isCorridor).toBe(true);
    expect(minimalStage.cells[1]?.marker).toBe('none'); // encounter marker stripped for floor pass, isCorridor preserved
    expect(minimalStage.cells[2]?.isCorridor).toBe(false);
    expect(minimalStage.cells[2]?.marker).toBe('relic');
    expect('isCorridor' in minimalStage.cells[3]!).toBe(false);
    expect(minimalStage.cells[3]?.isCorridor).toBeUndefined();

    // Malformed runtime non-boolean isCorridor values MUST be omitted (never leaked into DungeonRenderCell)
    const malformedCorridorValues: readonly unknown[] = [null, 1, 0, 'true', 'false', Number.NaN, {}];
    const malformedDungeon: DungeonView = {
      ...minimalDungeon,
      width: malformedCorridorValues.length,
      cells: malformedCorridorValues.map(
        (badVal, idx) =>
          ({
            x: idx,
            y: 0,
            walkable: true,
            fog: 'visible',
            marker: 'none',
            hasLantern: false,
            isCorridor: badVal,
          }) as unknown as MinimapCellView,
      ),
    };
    const sanitizedStage = buildStageDungeonView(malformedDungeon);
    expect(sanitizedStage.cells).toHaveLength(malformedCorridorValues.length);
    for (let i = 0; i < sanitizedStage.cells.length; i += 1) {
      const c = sanitizedStage.cells[i]!;
      expect('isCorridor' in c, `malformed isCorridor[${i}] must be omitted`).toBe(false);
      expect(c.isCorridor).toBeUndefined();
    }

    // Malformed sparse / non-array dungeon.cells degrades cleanly without throwing
    const sparseDungeon = {
      ...minimalDungeon,
      cells: [null, undefined, 42, 'bad', minimalCells[1]],
    } as unknown as DungeonView;
    expect(() => buildStageDungeonView(sparseDungeon)).not.toThrow();
    const sparseStage = buildStageDungeonView(sparseDungeon);
    expect(sparseStage.cells).toHaveLength(1);
    expect(sparseStage.cells[0]?.isCorridor).toBe(true);

    const nonArrayCellsDungeon = {
      ...minimalDungeon,
      cells: null,
    } as unknown as DungeonView;
    expect(() => buildStageDungeonView(nonArrayCellsDungeon)).not.toThrow();
    expect(buildStageDungeonView(nonArrayCellsDungeon).cells).toEqual([]);

    // Active secretRoom overlay preserves explicit isCorridor values cleanly on both wall and floor targets
    const secretOverlayStage = buildStageDungeonView(
      {
        ...minimalDungeon,
        cells: [
          { x: 0, y: 0, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: true },
          { x: 1, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false },
          { x: 2, y: 0, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false },
        ],
        width: 3,
      },
      undefined,
      [
        {
          id: 'sr_1',
          kind: 'relic_cache',
          pos: { x: 2, y: 0 },
          crackedWallPos: { x: 1, y: 0 },
          chamberTiles: [{ x: 2, y: 0 }],
          revealed: false,
          claimed: false,
        },
      ],
    );
    expect(secretOverlayStage.cells[0]?.isCorridor).toBe(true);
    expect(secretOverlayStage.cells[1]?.marker).toBe('secret');
    expect(secretOverlayStage.cells[1]?.isCorridor).toBe(false);
    expect(secretOverlayStage.cells[2]?.isCorridor).toBe(false);
  });
});
