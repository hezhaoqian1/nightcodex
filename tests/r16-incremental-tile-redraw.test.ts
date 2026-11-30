import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import {
  disposeTileCaches,
  drawDungeonViewport,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';
import { createRun, step, type Direction, type RunState } from '../src/sim/index';
import { createLiveViewModelSource } from '../src/ui/liveAdapter';

// =============================================================================
// Headless Canvas2D Instrumentation Harness (Counts + Exact Operation Log)
// =============================================================================

interface DrawOpRecord {
  readonly op: string;
  readonly args: readonly unknown[];
  readonly style?: string;
  readonly lineWidth?: number;
}

interface SpyCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: DrawOpRecord[];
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

function createSpyCtx(recordOps = false): SpyCtxHandle {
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
  const ops: DrawOpRecord[] = [];
  let saveDepth = 0;

  interface StateSnap {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    tx: number;
    ty: number;
  }
  const stateStack: StateSnap[] = [];
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let tx = 0;
  let ty = 0;

  const formatStyle = (s: unknown): string => {
    if (typeof s === 'string') return s;
    if (s !== null && typeof s === 'object' && '__gradKey' in s) {
      return String((s as { __gradKey: string }).__gradKey);
    }
    return 'obj';
  };

  const pushOp = (op: string, args: readonly unknown[], style?: unknown): void => {
    if (!recordOps) return;
    ops.push({
      op,
      args,
      ...(style !== undefined ? { style: formatStyle(style), lineWidth } : {}),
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
      stateStack.push({ fillStyle, strokeStyle, lineWidth, tx, ty });
      pushOp('save', []);
    },
    restore() {
      counts.restore += 1;
      saveDepth -= 1;
      const prev = stateStack.pop();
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
      pushOp('translate', [Math.round(x * 100), Math.round(y * 100)]);
    },
    scale(sx: number, sy: number) {
      pushOp('scale', [Math.round(sx * 1000), Math.round(sy * 1000)]);
    },
    rotate() {},
    clearRect(x: number, y: number, w: number, h: number) {
      counts.clearRect += 1;
      pushOp('clearRect', [x + tx, y + ty, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      counts.fillRect += 1;
      pushOp('fillRect', [Math.round((x + tx) * 100), Math.round((y + ty) * 100), Math.round(w * 100), Math.round(h * 100)], fillStyle);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      counts.strokeRect += 1;
      pushOp('strokeRect', [Math.round((x + tx) * 100), Math.round((y + ty) * 100), Math.round(w * 100), Math.round(h * 100)], strokeStyle);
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
      pushOp('qCurve', [Math.round((cpx + tx) * 100), Math.round((cpy + ty) * 100), Math.round((x + tx) * 100), Math.round((y + ty) * 100)]);
    },
    bezierCurveTo() {},
    arc(x: number, y: number, r: number, s: number, e: number) {
      pushOp('arc', [Math.round((x + tx) * 100), Math.round((y + ty) * 100), Math.round(r * 100), Math.round(s * 100), Math.round(e * 100)]);
    },
    ellipse() {},
    rect(x: number, y: number, w: number, h: number) {
      pushOp('rect', [Math.round((x + tx) * 100), Math.round((y + ty) * 100), Math.round(w * 100), Math.round(h * 100)]);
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
    drawImage(_img: unknown, dx: number, dy: number, dw?: number, dh?: number) {
      counts.drawImage += 1;
      pushOp('drawImage', [dx, dy, dw, dh]);
    },
    setLineDash() {},
    measureText(text: string): TextMetrics {
      return { width: text.length * 7.4 } as TextMetrics;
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
  readonly findStaticDungeonCanvas: () => FakeCanvasElement | undefined;
  readonly restore: () => void;
}

function installSpyDom(recordOps = false): InstalledSpyDom {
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
    // The static dungeon offscreen canvas is strictly larger than the viewport (width + 2*pad, height + 2*pad),
    // distinguishing it cleanly from the 128x128 lantern glow sprite and viewport-sized vignette canvas.
    findStaticDungeonCanvas: () =>
      createdCanvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height),
    restore: () => {
      if (prevDocDesc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDocDesc);
      }
    },
  };
}

// =============================================================================
// Real CONTENT_PACK Floor 1 Helpers
// =============================================================================

function projectStageDungeonView(run: RunState): DungeonRenderView {
  const src = createLiveViewModelSource(() => run, { content: CONTENT_PACK });
  const dv = src.getSnapshot().dungeon;
  const cells: DungeonRenderCell[] = dv.cells.map((cell) => ({
    x: cell.x,
    y: cell.y,
    walkable: cell.walkable,
    fog: cell.fog,
    marker: cell.marker === 'encounter' || cell.marker === 'boss' ? 'none' : cell.marker,
    hasLantern: cell.hasLantern,
  }));
  return {
    width: dv.width,
    height: dv.height,
    playerX: dv.playerX,
    playerY: dv.playerY,
    cells,
  };
}

function countFogDiffs(a: DungeonRenderView, b: DungeonRenderView): {
  readonly newlyRevealed: number;
  readonly totalFogChanged: number;
} {
  let newlyRevealed = 0;
  let totalFogChanged = 0;
  for (let i = 0; i < a.cells.length; i += 1) {
    const ca = a.cells[i]!;
    const cb = b.cells[i]!;
    if (ca.fog !== cb.fog) {
      totalFogChanged += 1;
      if (ca.fog === 'hidden' && cb.fog !== 'hidden') {
        newlyRevealed += 1;
      }
    }
  }
  return { newlyRevealed, totalFogChanged };
}

/**
 * Walks a real CONTENT_PACK Floor 1 run until we find a 1-step movement transition
 * `(beforeRun -> afterRun)` that stays in explore mode AND reveals >= 1 new hidden fog tile
 * (also returns a sequence of consecutive explore moves for multi-step scrolling tests).
 */
function findFogRevealingStep(seed = 20261128): {
  readonly beforeRun: RunState;
  readonly afterRun: RunState;
  readonly beforeView: DungeonRenderView;
  readonly afterView: DungeonRenderView;
  readonly newlyRevealed: number;
  readonly totalFogChanged: number;
} {
  const dirs: readonly Direction[] = ['right', 'down', 'left', 'up'];
  let cur = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
  });

  // BFS/walk up to 40 explore steps to find a clean step that reveals new fog tiles while staying in explore mode
  const visited = new Set<string>([`${cur.dungeon.playerPos.x},${cur.dungeon.playerPos.y}`]);
  const queue: RunState[] = [cur];
  let best: {
    beforeRun: RunState;
    afterRun: RunState;
    beforeView: DungeonRenderView;
    afterView: DungeonRenderView;
    newlyRevealed: number;
    totalFogChanged: number;
  } | null = null;

  let expansions = 0;
  while (queue.length > 0 && expansions < 60) {
    const state = queue.shift()!;
    expansions += 1;
    const beforeView = projectStageDungeonView(state);
    for (const dir of dirs) {
      const next = step(state, { type: 'move', dir }, CONTENT_PACK);
      if (
        next.phase !== 'explore' ||
        (next.dungeon.playerPos.x === state.dungeon.playerPos.x &&
          next.dungeon.playerPos.y === state.dungeon.playerPos.y)
      ) {
        continue;
      }
      const afterView = projectStageDungeonView(next);
      const diff = countFogDiffs(beforeView, afterView);
      if (diff.newlyRevealed > 0 && diff.newlyRevealed <= 24) {
        return {
          beforeRun: state,
          afterRun: next,
          beforeView,
          afterView,
          newlyRevealed: diff.newlyRevealed,
          totalFogChanged: diff.totalFogChanged,
        };
      }
      if (diff.newlyRevealed > 0 && best === null) {
        best = {
          beforeRun: state,
          afterRun: next,
          beforeView,
          afterView,
          newlyRevealed: diff.newlyRevealed,
          totalFogChanged: diff.totalFogChanged,
        };
      }
      const posKey = `${next.dungeon.playerPos.x},${next.dungeon.playerPos.y}`;
      if (!visited.has(posKey)) {
        visited.add(posKey);
        queue.push(next);
      }
    }
  }
  if (best !== null) {
    return best;
  }
  throw new Error('Could not find a fog-revealing 1-step move on Floor 1');
}

/**
 * Extracts per-tile draw operations from an offscreen canvas op log by grouping
 * Pass 1 (`save -> clip(rect(tx,ty,size,size)) ... restore`) and Pass 2 operations
 * into canonical per-tile buckets for pixel-level equivalence verification.
 */
interface TileOpBuckets {
  readonly byTile: Map<string, string[]>;
  readonly clipRects: readonly string[];
}

function bucketOpsByTile(
  ops: readonly DrawOpRecord[],
  drawOriginX: number,
  drawOriginY: number,
  tileSize: number,
): TileOpBuckets {
  const byTile = new Map<string, string[]>();
  const clipRects: string[] = [];
  const scale100 = 100;

  const tileKeyFromPx = (px100: number, py100: number): string => {
    const px = px100 / scale100;
    const py = py100 / scale100;
    const gx = Math.floor((px - drawOriginX + 1e-4) / tileSize);
    const gy = Math.floor((py - drawOriginY + 1e-4) / tileSize);
    return `${gx},${gy}`;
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
  let pathOps: string[] = [];
  let activeTileClip: string | null = null;
  const clipStack: Array<string | null> = [];

  for (let i = 0; i < ops.length; i += 1) {
    const rec = ops[i]!;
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
      pathOps = [];
      continue;
    }
    if (rec.op === 'rect') {
      const nums = rec.args as readonly number[];
      lastRects.push(nums);
      if (inPath) {
        pathOps.push(`rect(${nums.join(',')})`);
      }
      continue;
    }
    if (rec.op === 'clip') {
      for (const r of lastRects) {
        clipRects.push(r.join(','));
      }
      // Track exact single-tile clip from drawDungeonTile (so clipped sub-tile paths like edge moss stay in their own tile).
      if (lastRects.length === 1) {
        const r = lastRects[0]!;
        const rw = (r[2] ?? 0) / scale100;
        const rh = (r[3] ?? 0) / scale100;
        if (Math.abs(rw - tileSize) < 0.5 && Math.abs(rh - tileSize) < 0.5) {
          activeTileClip = tileKeyFromPx((r[0] ?? 0) + (r[2] ?? 0) * 0.5, (r[1] ?? 0) + (r[3] ?? 0) * 0.5);
        }
      }
      inPath = false;
      continue;
    }
    if (rec.op === 'moveTo' || rec.op === 'lineTo' || rec.op === 'arc' || rec.op === 'qCurve') {
      const nums = rec.args as readonly number[];
      if (curPathStartTile === null && nums.length >= 2) {
        const px = nums[0]! / scale100;
        const py = nums[1]! / scale100;
        const gx = Math.floor((px - drawOriginX + 1e-4) / tileSize);
        const gy = Math.floor((py - drawOriginY + 1e-4) / tileSize);
        curPathStartTile = `${gx},${gy}`;
      }
      pathOps.push(`${rec.op}(${nums.join(',')})`);
      continue;
    }
    if (rec.op === 'fillRect' || rec.op === 'strokeRect') {
      const nums = rec.args as readonly number[];
      const w = (nums[2] ?? 0) / scale100;
      const h = (nums[3] ?? 0) / scale100;
      const prevOp = i > 0 ? ops[i - 1]!.op : '';
      // Ignore full-canvas / multi-tile backdrop clears and single-tile clearRect+bgAbyss resets
      if (
        !(rec.op === 'fillRect' && prevOp === 'clearRect') &&
        w <= tileSize + 0.5 &&
        h <= tileSize + 0.5 &&
        w > 0 &&
        h > 0
      ) {
        const cx100 = (nums[0] ?? 0) + (nums[2] ?? 0) * 0.5;
        const cy100 = (nums[1] ?? 0) + (nums[3] ?? 0) * 0.5;
        const key = activeTileClip ?? tileKeyFromPx(cx100, cy100);
        const lwSuffix = rec.op === 'strokeRect' ? `:${rec.lineWidth ?? 0}` : '';
        pushToTile(key, `${rec.op}:${nums.join(',')}:${rec.style ?? ''}${lwSuffix}`);
      }
      continue;
    }
    if (rec.op === 'fill' || rec.op === 'stroke') {
      const targetTile = activeTileClip ?? curPathStartTile;
      if (targetTile !== null && pathOps.length > 0) {
        const lwSuffix = rec.op === 'stroke' ? `:${rec.lineWidth ?? 0}` : '';
        pushToTile(
          targetTile,
          `${rec.op}:${rec.style ?? ''}${lwSuffix}:${pathOps.join(';')}`,
        );
      }
      inPath = false;
      continue;
    }
  }

  return { byTile, clipRects };
}

function buildSyntheticDungeon(
  width: number,
  height: number,
  playerX: number,
  playerY: number,
  customize?: (x: number, y: number) => Partial<DungeonRenderCell>,
): DungeonRenderView {
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const border = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const base: DungeonRenderCell = {
        x,
        y,
        walkable: !border,
        fog: 'visible',
        marker: 'none',
        hasLantern: !border && y === 1 && (x === 2 || x === width - 3),
      };
      const override = customize?.(x, y);
      cells.push(override !== undefined ? { ...base, ...override } : base);
    }
  }
  return { width, height, playerX, playerY, cells };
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
// R16 Incremental Tile Cache Redraw Tests (RED -> GREEN)
// =============================================================================

describe('R16 [P2] 2.3: incremental dirty-tile offscreen redraw in tiles.ts', () => {
  it('reduces offscreen stroke() and fill()/fillRect() draw calls by >= 60% on a 1-step fog-revealing move on a real CONTENT_PACK Floor 1 dungeon', () => {
    activeDom = installSpyDom(false);
    const mainSpy = createSpyCtx(false);
    const { beforeView, afterView, newlyRevealed, totalFogChanged } = findFogRevealingStep(20261128);

    expect(newlyRevealed).toBeGreaterThan(0);
    expect(totalFogChanged).toBeGreaterThan(0);

    // Frame 0: Cold full draw of beforeView
    drawDungeonViewport(mainSpy.ctx, beforeView, VIEWPORT.width, VIEWPORT.height, 0.1);
    expect(mainSpy.getSaveDepth()).toBe(0);

    const staticCanvas = activeDom.findStaticDungeonCanvas();
    expect(staticCanvas, 'expected static dungeon offscreen canvas to be created').toBeDefined();
    expect(staticCanvas!.ctxHandle.getSaveDepth()).toBe(0);

    const fullStroke = staticCanvas!.ctxHandle.counts.stroke;
    const fullFillOps =
      staticCanvas!.ctxHandle.counts.fill + staticCanvas!.ctxHandle.counts.fillRect;
    const fullClip = staticCanvas!.ctxHandle.counts.clip;

    // Sanity-check that the cold full draw actually rendered dozens of tiles (~hundreds of ops)
    expect(fullStroke).toBeGreaterThan(150);
    expect(fullFillOps).toBeGreaterThan(100);

    // Frame 1: 1-step player move revealing new fog tiles on the SAME floor
    staticCanvas!.ctxHandle.reset();
    mainSpy.reset();
    drawDungeonViewport(mainSpy.ctx, afterView, VIEWPORT.width, VIEWPORT.height, 0.25);

    expect(mainSpy.getSaveDepth()).toBe(0);
    expect(staticCanvas!.ctxHandle.getSaveDepth()).toBe(0);

    const incStroke = staticCanvas!.ctxHandle.counts.stroke;
    const incFillOps =
      staticCanvas!.ctxHandle.counts.fill + staticCanvas!.ctxHandle.counts.fillRect;
    const incClip = staticCanvas!.ctxHandle.counts.clip;

    // Must actually patch the revealed tiles (not skip)
    expect(incStroke).toBeGreaterThan(0);
    expect(incFillOps).toBeGreaterThan(0);

    // Incremental patch must cut stroke() and fill()+fillRect() by >= 60% vs full redraw
    const strokeReduction = 1 - incStroke / fullStroke;
    const fillReduction = 1 - incFillOps / fullFillOps;
    expect(
      strokeReduction,
      `expected >= 60% stroke() reduction (full=${fullStroke}, inc=${incStroke}, fullClip=${fullClip}, incClip=${incClip})`,
    ).toBeGreaterThanOrEqual(0.6);
    expect(
      fillReduction,
      `expected >= 60% fill/fillRect reduction (full=${fullFillOps}, inc=${incFillOps})`,
    ).toBeGreaterThanOrEqual(0.6);
  });

  it('preserves 0 offscreen draw calls on identical static frames (both same-ref and new-ref)', () => {
    activeDom = installSpyDom(false);
    const mainSpy = createSpyCtx(false);
    const { beforeView } = findFogRevealingStep(20261128);

    drawDungeonViewport(mainSpy.ctx, beforeView, VIEWPORT.width, VIEWPORT.height, 0.1);
    const staticCanvas = activeDom.findStaticDungeonCanvas()!;
    expect(staticCanvas).toBeDefined();

    // Same ref, different animation time -> 0 offscreen draws
    staticCanvas.ctxHandle.reset();
    drawDungeonViewport(mainSpy.ctx, beforeView, VIEWPORT.width, VIEWPORT.height, 0.4);
    expect(staticCanvas.ctxHandle.counts.stroke).toBe(0);
    expect(staticCanvas.ctxHandle.counts.fill).toBe(0);
    expect(staticCanvas.ctxHandle.counts.fillRect).toBe(0);
    expect(staticCanvas.ctxHandle.counts.clearRect).toBe(0);
    expect(staticCanvas.ctxHandle.counts.clip).toBe(0);

    // New DungeonRenderView ref with identical cells (e.g., player shifted 1 tile with same fog) -> 0 offscreen draws
    const clonedSameStatic: DungeonRenderView = {
      width: beforeView.width,
      height: beforeView.height,
      playerX: beforeView.playerX,
      playerY: beforeView.playerY,
      cells: beforeView.cells.map((c) => ({ ...c })),
    };
    staticCanvas.ctxHandle.reset();
    drawDungeonViewport(mainSpy.ctx, clonedSameStatic, VIEWPORT.width, VIEWPORT.height, 0.7);
    expect(staticCanvas.ctxHandle.counts.stroke).toBe(0);
    expect(staticCanvas.ctxHandle.counts.fill).toBe(0);
    expect(staticCanvas.ctxHandle.counts.fillRect).toBe(0);
    expect(staticCanvas.ctxHandle.counts.clearRect).toBe(0);
    expect(staticCanvas.ctxHandle.counts.clip).toBe(0);
    expect(staticCanvas.ctxHandle.getSaveDepth()).toBe(0);
  });

  it('produces pixel-exact identical per-tile draw commands on incremental fog reveal vs fresh cold full redraw', () => {
    const { beforeView, afterView } = findFogRevealingStep(20261128);

    // Compute exact tileSize & drawOrigin used for beforeView (which incremental patch keeps while |deltaOrigin| <= pad)
    const rawTileSize = Math.floor(
      Math.min((VIEWPORT.width * 0.72) / beforeView.width, (VIEWPORT.height * 0.76) / beforeView.height),
    );
    const tileSize = Math.max(48, Math.min(64, rawTileSize));
    const pad = tileSize * 2;
    const baseOriginX = Math.round(VIEWPORT.width * 0.5 - (beforeView.playerX + 0.5) * tileSize);
    const baseOriginY = Math.round(VIEWPORT.height * 0.5 - (beforeView.playerY + 0.5) * tileSize);
    const drawOriginX = baseOriginX + pad;
    const drawOriginY = baseOriginY + pad;

    // 1. Run incremental path: Frame 0 (beforeView) -> Frame 1 (afterView, with camera still at beforeView center so both buffers share exact drawOrigin)
    activeDom = installSpyDom(true);
    const incMain = createSpyCtx(false);
    drawDungeonViewport(incMain.ctx, beforeView, VIEWPORT.width, VIEWPORT.height, 0.1, {
      cameraX: beforeView.playerX,
      cameraY: beforeView.playerY,
    });
    const incCanvas = activeDom.findStaticDungeonCanvas()!;
    const frame0Buckets = bucketOpsByTile(incCanvas.ctxHandle.ops, drawOriginX, drawOriginY, tileSize);

    incCanvas.ctxHandle.reset();
    drawDungeonViewport(incMain.ctx, afterView, VIEWPORT.width, VIEWPORT.height, 0.2, {
      cameraX: beforeView.playerX,
      cameraY: beforeView.playerY,
    });
    expect(incCanvas.ctxHandle.getSaveDepth()).toBe(0);
    const patchBuckets = bucketOpsByTile(incCanvas.ctxHandle.ops, drawOriginX, drawOriginY, tileSize);
    // Incremental path must have clipped and cleared dirty tiles
    expect(incCanvas.ctxHandle.counts.clearRect).toBeGreaterThan(0);

    // Merge Frame 0 untouched tiles + Frame 1 patched tiles (patched tiles were cleared & completely redrawn)
    const compositeByTile = new Map<string, string[]>(frame0Buckets.byTile);
    for (const [key, tileOps] of patchBuckets.byTile.entries()) {
      compositeByTile.set(key, tileOps);
    }
    // Any tile that transitioned to hidden would have been cleared to bgAbyss and have no non-hidden ops
    for (const cell of afterView.cells) {
      if (cell.fog === 'hidden') {
        compositeByTile.delete(`${cell.x},${cell.y}`);
      }
    }

    // 2. Run fresh cold full redraw of afterView at the EXACT same drawOrigin
    disposeTileCaches();
    activeDom.restore();
    activeDom = installSpyDom(true);
    const refMain = createSpyCtx(false);
    drawDungeonViewport(refMain.ctx, afterView, VIEWPORT.width, VIEWPORT.height, 0.2, {
      cameraX: beforeView.playerX,
      cameraY: beforeView.playerY,
    });
    const refCanvas = activeDom.findStaticDungeonCanvas()!;
    const refBuckets = bucketOpsByTile(refCanvas.ctxHandle.ops, drawOriginX, drawOriginY, tileSize);

    // Every single on-screen non-hidden tile must have BIT-FOR-BIT IDENTICAL draw commands!
    expect(compositeByTile.size).toBe(refBuckets.byTile.size);
    for (const [key, expectedOps] of refBuckets.byTile.entries()) {
      const actualOps = compositeByTile.get(key);
      expect(actualOps, `tile (${key}) draw commands diverged from full redraw`).toEqual(expectedOps);
    }
  });

  it('accurately redraws shrine claim (relic->none), sanctuary use (sanctuary->none), stairs unlock/toggle, and Floor 1 -> Floor 2 transitions', () => {
    activeDom = installSpyDom(true);
    const mainSpy = createSpyCtx(false);

    const w = 16;
    const h = 12;
    const shrinePos = { x: 5, y: 5 };
    const sanctuaryPos = { x: 9, y: 5 };
    const stairsPos = { x: 11, y: 6 };

    const makeFloor = (opts: {
      shrineClaimed: boolean;
      sanctuaryUsed: boolean;
      stairsUnlocked: boolean;
      stairsFog?: FogState;
    }): DungeonRenderView =>
      buildSyntheticDungeon(w, h, 7, 5, (x, y) => {
        if (x === shrinePos.x && y === shrinePos.y) {
          return { marker: opts.shrineClaimed ? 'none' : 'relic', fog: 'visible' };
        }
        if (x === sanctuaryPos.x && y === sanctuaryPos.y) {
          return { marker: opts.sanctuaryUsed ? 'none' : 'sanctuary', fog: 'visible' };
        }
        if (x === stairsPos.x && y === stairsPos.y) {
          return {
            marker: opts.stairsUnlocked ? 'exit' : 'none',
            fog: opts.stairsFog ?? 'explored',
          };
        }
        return {};
      });

    // Initial full draw: unclaimed shrine, unused sanctuary, locked stairs
    const v0 = makeFloor({ shrineClaimed: false, sanctuaryUsed: false, stairsUnlocked: false });
    drawDungeonViewport(mainSpy.ctx, v0, VIEWPORT.width, VIEWPORT.height, 0.1);
    const staticCanvas = activeDom.findStaticDungeonCanvas()!;
    const fullStroke = staticCanvas.ctxHandle.counts.stroke;
    expect(fullStroke).toBeGreaterThan(200);

    // 1) Claim shrine (relic -> none): ONLY 1 tile should redraw (>95% stroke reduction!)
    staticCanvas.ctxHandle.reset();
    const v1 = makeFloor({ shrineClaimed: true, sanctuaryUsed: false, stairsUnlocked: false });
    drawDungeonViewport(mainSpy.ctx, v1, VIEWPORT.width, VIEWPORT.height, 0.2);
    expect(staticCanvas.ctxHandle.getSaveDepth()).toBe(0);
    expect(staticCanvas.ctxHandle.counts.stroke).toBeGreaterThan(0);
    expect(staticCanvas.ctxHandle.counts.stroke).toBeLessThan(fullStroke * 0.1);
    expect(staticCanvas.ctxHandle.counts.clearRect).toBeGreaterThan(0);

    // 2) Use sanctuary (sanctuary -> none): ONLY 1 tile should redraw (>95% stroke reduction!)
    staticCanvas.ctxHandle.reset();
    const v2 = makeFloor({ shrineClaimed: true, sanctuaryUsed: true, stairsUnlocked: false });
    drawDungeonViewport(mainSpy.ctx, v2, VIEWPORT.width, VIEWPORT.height, 0.3);
    expect(staticCanvas.ctxHandle.getSaveDepth()).toBe(0);
    expect(staticCanvas.ctxHandle.counts.stroke).toBeGreaterThan(0);
    expect(staticCanvas.ctxHandle.counts.stroke).toBeLessThan(fullStroke * 0.1);

    // 3) Unlock stairs (none -> exit on explored tile): static canvas updates stairs seal cleanly
    staticCanvas.ctxHandle.reset();
    const v3 = makeFloor({
      shrineClaimed: true,
      sanctuaryUsed: true,
      stairsUnlocked: true,
      stairsFog: 'explored',
    });
    drawDungeonViewport(mainSpy.ctx, v3, VIEWPORT.width, VIEWPORT.height, 0.4);
    expect(staticCanvas.ctxHandle.getSaveDepth()).toBe(0);
    expect(staticCanvas.ctxHandle.counts.stroke).toBeGreaterThan(0);
    expect(staticCanvas.ctxHandle.counts.stroke).toBeLessThan(fullStroke * 0.1);

    // 4) Reveal stairs to visible (explored -> visible): animated seal moves to main ctx (Pass 2b) and static redraws cleanly
    staticCanvas.ctxHandle.reset();
    mainSpy.reset();
    const v4 = makeFloor({
      shrineClaimed: true,
      sanctuaryUsed: true,
      stairsUnlocked: true,
      stairsFog: 'visible',
    });
    drawDungeonViewport(mainSpy.ctx, v4, VIEWPORT.width, VIEWPORT.height, 0.5);
    expect(staticCanvas.ctxHandle.getSaveDepth()).toBe(0);
    expect(mainSpy.getSaveDepth()).toBe(0);
    expect(staticCanvas.ctxHandle.counts.stroke).toBeGreaterThan(0);
    expect(staticCanvas.ctxHandle.counts.stroke).toBeLessThan(fullStroke * 0.25);

    // 5) Floor 1 -> Floor 2 transition (real CONTENT_PACK floors with distinct layouts): clean full redraw!
    const runF1 = createRun(20261128, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const runF2 = createRun(20261129, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const f1View = projectStageDungeonView(runF1);
    const f2View = projectStageDungeonView(runF2);

    drawDungeonViewport(mainSpy.ctx, f1View, VIEWPORT.width, VIEWPORT.height, 0.6);
    staticCanvas.ctxHandle.reset();
    drawDungeonViewport(mainSpy.ctx, f2View, VIEWPORT.width, VIEWPORT.height, 0.7);
    expect(staticCanvas.ctxHandle.getSaveDepth()).toBe(0);
    expect(staticCanvas.ctxHandle.counts.stroke).toBeGreaterThan(150);

    // 6) Big vision jump (> 40% of floor changing at once): falls back cleanly to full redraw!
    const darkFloor = buildSyntheticDungeon(w, h, 7, 5, () => ({ fog: 'hidden' }));
    const litFloor = buildSyntheticDungeon(w, h, 7, 5, () => ({ fog: 'visible' }));
    drawDungeonViewport(mainSpy.ctx, darkFloor, VIEWPORT.width, VIEWPORT.height, 0.8);
    staticCanvas.ctxHandle.reset();
    drawDungeonViewport(mainSpy.ctx, litFloor, VIEWPORT.width, VIEWPORT.height, 0.9);
    expect(staticCanvas.ctxHandle.getSaveDepth()).toBe(0);
    // Full redraw fills the entire buffer without dirty-tile clearRect clipping
    expect(staticCanvas.ctxHandle.counts.clearRect).toBe(0);
    expect(staticCanvas.ctxHandle.counts.stroke).toBeGreaterThan(200);
  });

  it('keeps multi-step scrolling across the 2-tile pad boundary cheap and pixel-consistent without leaking save/clip state', () => {
    activeDom = installSpyDom(false);
    const mainSpy = createSpyCtx(false);

    // 44x28 corridor floor where player walks 5 steps east (crossing pad = 2*tileSize on step 3!)
    const w = 44;
    const h = 28;
    const buildCorridorStep = (px: number): DungeonRenderView =>
      buildSyntheticDungeon(w, h, px, 14, (x, y) => {
        const isCorridor = y >= 11 && y <= 17 && x >= 2 && x <= 40;
        const dist = Math.hypot(x - px, y - 14);
        let fog: FogState = 'hidden';
        if (dist <= 6) {
          fog = 'visible';
        } else if (x < px && Math.abs(y - 14) <= 5 && x >= 4) {
          fog = 'explored';
        }
        return {
          walkable: isCorridor,
          fog,
          marker: x === 20 && y === 14 ? 'relic' : ('none' as RoomMarker),
          hasLantern: !isCorridor && y === 10 && x % 4 === 0,
        };
      });

    // Step 0: Cold full build at x = 12
    drawDungeonViewport(mainSpy.ctx, buildCorridorStep(12), VIEWPORT.width, VIEWPORT.height, 0.0);
    const staticCanvas = activeDom.findStaticDungeonCanvas()!;
    const fullStroke = staticCanvas.ctxHandle.counts.stroke;
    expect(fullStroke).toBeGreaterThan(200);

    // Steps 1..5: Walk east across pad boundary (x = 13, 14, 15, 16, 17)
    let totalStepStrokes = 0;
    for (let stepIdx = 1; stepIdx <= 5; stepIdx += 1) {
      staticCanvas.ctxHandle.reset();
      drawDungeonViewport(
        mainSpy.ctx,
        buildCorridorStep(12 + stepIdx),
        VIEWPORT.width,
        VIEWPORT.height,
        stepIdx * 0.14,
      );
      expect(mainSpy.getSaveDepth()).toBe(0);
      expect(staticCanvas.ctxHandle.getSaveDepth()).toBe(0);
      totalStepStrokes += staticCanvas.ctxHandle.counts.stroke;
      // Every single step (including step 3 which crosses the 2-tile pad) must stay far below a full redraw!
      expect(
        staticCanvas.ctxHandle.counts.stroke,
        `step ${stepIdx} exceeded incremental stroke budget (full=${fullStroke}, step=${staticCanvas.ctxHandle.counts.stroke})`,
      ).toBeLessThan(fullStroke * 0.55);
    }
    expect(totalStepStrokes).toBeGreaterThan(0);
  });

  it('clears cached canvases and flat Uint8Array snapshots cleanly in disposeTileCaches()', () => {
    activeDom = installSpyDom(false);
    const mainSpy = createSpyCtx(false);
    const { beforeView } = findFogRevealingStep(20261128);

    drawDungeonViewport(mainSpy.ctx, beforeView, VIEWPORT.width, VIEWPORT.height, 0.1);
    const firstCanvas = activeDom.findStaticDungeonCanvas()!;
    expect(firstCanvas).toBeDefined();
    expect(firstCanvas.width).toBeGreaterThan(VIEWPORT.width);
    expect(firstCanvas.height).toBeGreaterThan(VIEWPORT.height);

    disposeTileCaches();
    expect(firstCanvas.width).toBe(0);
    expect(firstCanvas.height).toBe(0);

    // Next draw after disposeTileCaches() must rebuild cleanly on a fresh canvas with full draw count
    const prevCanvasCount = activeDom.createdCanvases.length;
    drawDungeonViewport(mainSpy.ctx, beforeView, VIEWPORT.width, VIEWPORT.height, 0.2);
    expect(activeDom.createdCanvases.length).toBeGreaterThan(prevCanvasCount);
    const rebuiltCanvas = activeDom.createdCanvases
      .slice(prevCanvasCount)
      .find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height);
    expect(rebuiltCanvas).toBeDefined();
    expect(rebuiltCanvas!.ctxHandle.counts.stroke).toBeGreaterThan(150);
    expect(rebuiltCanvas!.ctxHandle.getSaveDepth()).toBe(0);

    // Static check: tiles.ts uses Uint8Array snapshots and cleans them up in disposeTileCaches
    const tilesSrc = fs.readFileSync(path.resolve(__dirname, '../src/render/tiles.ts'), 'utf8');
    expect(tilesSrc).toContain('Uint8Array');
    expect(tilesSrc).toContain('prevCellStates');
  });

  it('matches cold full redraw bit-for-bit after shrine claim, sanctuary use, stairs unlock, and visible->hidden rollback', () => {
    const w = 16;
    const h = 12;
    const rawTileSize = Math.floor(
      Math.min((VIEWPORT.width * 0.72) / w, (VIEWPORT.height * 0.76) / h),
    );
    const tileSize = Math.max(48, Math.min(64, rawTileSize));
    const pad = tileSize * 2;
    const baseOriginX = Math.round(VIEWPORT.width * 0.5 - (7 + 0.5) * tileSize);
    const baseOriginY = Math.round(VIEWPORT.height * 0.5 - (5 + 0.5) * tileSize);
    const drawOriginX = baseOriginX + pad;
    const drawOriginY = baseOriginY + pad;

    const v0 = buildSyntheticDungeon(w, h, 7, 5, (x, y) => {
      if (x === 5 && y === 5) return { marker: 'relic', fog: 'visible' };
      if (x === 9 && y === 5) return { marker: 'sanctuary', fog: 'visible' };
      if (x === 11 && y === 6) return { marker: 'none', fog: 'explored' };
      if (x === 4 && y === 4) return { fog: 'visible' };
      return {};
    });
    const v1 = buildSyntheticDungeon(w, h, 7, 5, (x, y) => {
      if (x === 5 && y === 5) return { marker: 'none', fog: 'visible' };
      if (x === 9 && y === 5) return { marker: 'none', fog: 'visible' };
      if (x === 11 && y === 6) return { marker: 'exit', fog: 'explored' };
      if (x === 4 && y === 4) return { fog: 'hidden' }; // visible -> hidden rollback + cardinal mist neighbors!
      return {};
    });

    activeDom = installSpyDom(true);
    const incMain = createSpyCtx(false);
    drawDungeonViewport(incMain.ctx, v0, VIEWPORT.width, VIEWPORT.height, 0.1);
    const incCanvas = activeDom.findStaticDungeonCanvas()!;
    const frame0Buckets = bucketOpsByTile(incCanvas.ctxHandle.ops, drawOriginX, drawOriginY, tileSize);

    incCanvas.ctxHandle.reset();
    drawDungeonViewport(incMain.ctx, v1, VIEWPORT.width, VIEWPORT.height, 0.2);
    expect(incCanvas.ctxHandle.getSaveDepth()).toBe(0);
    expect(incCanvas.ctxHandle.counts.clearRect).toBeGreaterThan(0);

    const patchBuckets = bucketOpsByTile(incCanvas.ctxHandle.ops, drawOriginX, drawOriginY, tileSize);
    const compositeByTile = new Map<string, string[]>(frame0Buckets.byTile);
    for (const [key, tileOps] of patchBuckets.byTile.entries()) {
      compositeByTile.set(key, tileOps);
    }
    // Tile (4,4) rolled back visible -> hidden and was cleared via clip + clearRect + bgAbyss fill
    compositeByTile.delete('4,4');
    expect(patchBuckets.clipRects.some((r) => r.startsWith(`${(drawOriginX + 4 * tileSize) * 100},${(drawOriginY + 4 * tileSize) * 100},`))).toBe(true);

    disposeTileCaches();
    activeDom.restore();
    activeDom = installSpyDom(true);
    const refMain = createSpyCtx(false);
    drawDungeonViewport(refMain.ctx, v1, VIEWPORT.width, VIEWPORT.height, 0.2);
    const refCanvas = activeDom.findStaticDungeonCanvas()!;
    const refBuckets = bucketOpsByTile(refCanvas.ctxHandle.ops, drawOriginX, drawOriginY, tileSize);

    expect(compositeByTile.size).toBe(refBuckets.byTile.size);
    for (const [key, expectedOps] of refBuckets.byTile.entries()) {
      expect(compositeByTile.get(key), `tile (${key}) diverged after shrine/sanctuary/stairs/rollback`).toEqual(expectedOps);
    }
  });

  it('allocates zero new Uint8Array/Map objects on steady incremental steps and falls back safely on irregular cell coordinates', () => {
    activeDom = installSpyDom(false);
    const mainSpy = createSpyCtx(false);
    const { beforeView, afterView } = findFogRevealingStep(20261128);

    // Cold build allocates reusable Uint8Array snapshots once
    drawDungeonViewport(mainSpy.ctx, beforeView, VIEWPORT.width, VIEWPORT.height, 0.1);

    // Source verification: tryIncrementalStaticPatch performs zero new Uint8Array / new Map allocations
    const tilesSrc = fs.readFileSync(path.resolve(__dirname, '../src/render/tiles.ts'), 'utf8');
    const fnStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = tilesSrc.indexOf('\nexport function drawDungeonViewport(', fnStart);
    const fnSlice = tilesSrc.slice(fnStart, fnEnd > fnStart ? fnEnd : undefined);
    expect(fnSlice).not.toContain('new Uint8Array');
    expect(fnSlice).not.toContain('new Map');

    // Incremental step runs cleanly with balanced save/restore
    const staticCanvas = activeDom.findStaticDungeonCanvas()!;
    staticCanvas.ctxHandle.reset();
    drawDungeonViewport(mainSpy.ctx, afterView, VIEWPORT.width, VIEWPORT.height, 0.2);
    expect(staticCanvas.ctxHandle.getSaveDepth()).toBe(0);
    expect(mainSpy.getSaveDepth()).toBe(0);

    // Irregular dungeon with duplicate & out-of-bounds cell coordinates must fall back safely without throwing
    const irregularView: DungeonRenderView = {
      width: 6,
      height: 6,
      playerX: 2,
      playerY: 2,
      cells: [
        { x: -1, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 2, y: 2, walkable: true, fog: 'visible', marker: 'entrance', hasLantern: false },
        { x: 2, y: 2, walkable: true, fog: 'visible', marker: 'relic', hasLantern: true },
        { x: 3, y: 2, walkable: true, fog: 'explored', marker: 'exit', hasLantern: false },
      ],
    };
    drawDungeonViewport(mainSpy.ctx, irregularView, VIEWPORT.width, VIEWPORT.height, 0.3);
    expect(mainSpy.getSaveDepth()).toBe(0);
    expect(staticCanvas.ctxHandle.getSaveDepth()).toBe(0);
  });
});
