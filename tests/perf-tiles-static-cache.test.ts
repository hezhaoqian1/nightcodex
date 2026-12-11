import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { getFloorTheme, type FloorNumber } from '../src/render/floorThemes';
import {
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  releaseTileFloorCache,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
  type ReleaseTileFloorCacheOptions,
  type TileRenderInput,
} from '../src/render/tiles';

// =============================================================================
// Headless Canvas2D Instrumentation Harness
// =============================================================================

interface DrawOp {
  readonly op: string;
  readonly args: readonly number[];
  readonly style?: string;
}

interface DrawImageCall {
  readonly img: unknown;
  readonly dx: number;
  readonly dy: number;
  readonly dw?: number;
  readonly dh?: number;
}

interface SpyCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: DrawOp[];
  readonly drawImages: DrawImageCall[];
  readonly counts: {
    stroke: number;
    fill: number;
    fillRect: number;
    clearRect: number;
    clip: number;
    save: number;
    restore: number;
    drawImage: number;
    radialGrad: number;
    linearGrad: number;
  };
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function createSpyCtx(recordOps = false, ownerCanvas?: FakeCanvas): SpyCtxHandle {
  const counts = {
    stroke: 0,
    fill: 0,
    fillRect: 0,
    clearRect: 0,
    clip: 0,
    save: 0,
    restore: 0,
    drawImage: 0,
    radialGrad: 0,
    linearGrad: 0,
  };
  const ops: DrawOp[] = [];
  const drawImages: DrawImageCall[] = [];
  let saveDepth = 0;

  interface StateSnap {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    tx: number;
    ty: number;
  }
  const stack: StateSnap[] = [];
  let fillStyle: unknown = '#0b0e14';
  let strokeStyle: unknown = '#0b0e14';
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
      ...(style !== undefined ? { style: formatStyle(style) } : {}),
    });
  };

  const ctx = {
    canvas: ownerCanvas ?? null,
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
      pushOp('translate', [Math.round(tx * 100), Math.round(ty * 100)]);
    },
    scale(sx: number, sy: number) {
      pushOp('scale', [Math.round(sx * 1000), Math.round(sy * 1000)]);
    },
    rotate() {},
    clearRect(x: number, y: number, w: number, h: number) {
      counts.clearRect += 1;
      pushOp('clearRect', [Math.round((x + tx) * 100), Math.round((y + ty) * 100), Math.round(w * 100), Math.round(h * 100)]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      counts.fillRect += 1;
      pushOp(
        'fillRect',
        [Math.round((x + tx) * 100), Math.round((y + ty) * 100), Math.round(w * 100), Math.round(h * 100)],
        fillStyle,
      );
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      pushOp(
        'strokeRect',
        [Math.round((x + tx) * 100), Math.round((y + ty) * 100), Math.round(w * 100), Math.round(h * 100)],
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
    drawImage(img: unknown, dx: number, dy: number, dw?: number, dh?: number) {
      counts.drawImage += 1;
      drawImages.push({
        img,
        dx,
        dy,
        ...(dw !== undefined ? { dw } : {}),
        ...(dh !== undefined ? { dh } : {}),
      });
      pushOp('drawImage', [Math.round(dx * 100), Math.round(dy * 100)]);
    },
    setLineDash() {},
    measureText(text: string): TextMetrics {
      return { width: text.length * 7.2 } as TextMetrics;
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      counts.linearGrad += 1;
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
      counts.radialGrad += 1;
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
    drawImages,
    counts,
    getSaveDepth: () => saveDepth,
    reset() {
      counts.stroke = 0;
      counts.fill = 0;
      counts.fillRect = 0;
      counts.clearRect = 0;
      counts.clip = 0;
      counts.save = 0;
      counts.restore = 0;
      counts.drawImage = 0;
      counts.radialGrad = 0;
      counts.linearGrad = 0;
      ops.length = 0;
      drawImages.length = 0;
    },
  };
}

interface FakeCanvas {
  width: number;
  height: number;
  maxWidth: number;
  maxHeight: number;
  resizeCount: number;
  returnNullCtx: boolean;
  returnUndefinedCtx: boolean;
  readonly ctxHandle: SpyCtxHandle;
  getContext(type: string): CanvasRenderingContext2D | null | undefined;
}

interface SpyDomHandle {
  readonly createdCanvases: FakeCanvas[];
  readonly findStaticDungeonCanvas: (vpW?: number, vpH?: number) => FakeCanvas | undefined;
  readonly findVignetteCanvas: (vpW?: number, vpH?: number) => FakeCanvas | undefined;
  readonly restore: () => void;
}

function installSpyDom(recordOps = false): SpyDomHandle {
  const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const createdCanvases: FakeCanvas[] = [];

  const createFakeCanvas = (): FakeCanvas => {
    let w = 0;
    let h = 0;
    const canvas: FakeCanvas = {
      get width() {
        return w;
      },
      set width(v: number) {
        if (v !== w) {
          canvas.resizeCount += 1;
        }
        w = v;
        if (v > canvas.maxWidth) canvas.maxWidth = v;
      },
      get height() {
        return h;
      },
      set height(v: number) {
        if (v !== h) {
          canvas.resizeCount += 1;
        }
        h = v;
        if (v > canvas.maxHeight) canvas.maxHeight = v;
      },
      maxWidth: 0,
      maxHeight: 0,
      resizeCount: 0,
      returnNullCtx: false,
      returnUndefinedCtx: false,
      ctxHandle: null as unknown as SpyCtxHandle,
      getContext(type: string) {
        if (type !== '2d') return null;
        if (canvas.returnNullCtx) return null;
        if (canvas.returnUndefinedCtx) return undefined;
        return canvas.ctxHandle.ctx;
      },
    };
    (canvas as { ctxHandle: SpyCtxHandle }).ctxHandle = createSpyCtx(recordOps, canvas);
    createdCanvases.push(canvas);
    return canvas;
  };

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      createElement(tag: string) {
        if (tag === 'canvas') {
          return createFakeCanvas();
        }
        return {};
      },
    },
  });

  return {
    createdCanvases,
    findStaticDungeonCanvas: (vpW = VIEWPORT.width, vpH = VIEWPORT.height) =>
      createdCanvases.find((c) => c.maxWidth > vpW && c.maxHeight > vpH),
    findVignetteCanvas: (vpW = VIEWPORT.width, vpH = VIEWPORT.height) =>
      createdCanvases.find((c) => c.maxWidth === vpW && c.maxHeight === vpH),
    restore() {
      if (savedDoc !== undefined) {
        Object.defineProperty(globalThis, 'document', savedDoc);
      } else {
        delete (globalThis as Record<string, unknown>).document;
      }
    },
  };
}

// =============================================================================
// Synthetic Dungeon Builders (Corridor + Rooms + Doorways + Corrode Tide)
// =============================================================================

function buildExplorationCorridorView(
  floor: FloorNumber,
  px: number,
  py: number,
  opts?: {
    readonly width?: number;
    readonly height?: number;
    readonly corrodeTide?: CorrodeTideRenderState;
    readonly exploredTrail?: boolean;
  },
): DungeonRenderView {
  const width = opts?.width ?? 48;
  const height = opts?.height ?? 28;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      // Main straight east-west corridor (y = 14) connecting 5x5 chambers at x = 8..12, 18..22, 28..32
      const inMainCorridor = y === 14 && x >= 3 && x <= width - 4;
      const inRoomA = x >= 8 && x <= 12 && y >= 12 && y <= 16;
      const inRoomB = x >= 18 && x <= 22 && y >= 12 && y <= 16;
      const inRoomC = x >= 28 && x <= 32 && y >= 12 && y <= 16;
      const inNorthAlcove = x === 15 && y >= 11 && y <= 13;
      const inSouthAlcove = x === 25 && y >= 15 && y <= 17;
      const walkable = inMainCorridor || inRoomA || inRoomB || inRoomC || inNorthAlcove || inSouthAlcove;
      const isCorridor = walkable && !inRoomA && !inRoomB && !inRoomC;

      const dist = Math.hypot(x - px, y - py);
      let fog: FogState = 'hidden';
      if (dist <= 6.2) {
        fog = 'visible';
      } else if (opts?.exploredTrail !== false && x <= px + 2 && x >= 2 && Math.abs(y - 14) <= 6) {
        fog = 'explored';
      }

      let marker: RoomMarker = 'none';
      if (walkable && x === 10 && y === 14) marker = 'entrance';
      else if (walkable && x === 20 && y === 14) marker = 'relic';
      else if (walkable && x === 30 && y === 14) marker = 'exit';
      else if (!walkable && x === 15 && y === 10) marker = 'secret';

      const hasLantern = !walkable && y === 13 && x % 4 === 0;
      cells.push({
        x,
        y,
        walkable,
        fog,
        marker,
        hasLantern,
        ...(walkable ? { isCorridor } : {}),
      });
    }
  }
  return {
    floor,
    width,
    height,
    playerX: px,
    playerY: py,
    cells,
    ...(opts?.corrodeTide !== undefined ? { corrodeTide: opts.corrodeTide } : {}),
  };
}

/**
 * Extracts per-tile static draw command signatures from a SpyCtxHandle op log
 * keyed by grid `(gx, gy)` using tile clip rects (`beginPath -> rect -> clip`).
 */
function bucketStaticOpsByTile(
  ops: readonly DrawOp[],
  drawOriginX: number,
  drawOriginY: number,
  tileSize: number,
): Map<string, string[]> {
  const byTile = new Map<string, string[]>();
  const tileSize100 = Math.round(tileSize * 100);
  let activeKey: string | null = null;
  let clipDepth = 0;
  let saveDepth = 0;

  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i]!;
    if (op.op === 'save') {
      saveDepth += 1;
    } else if (op.op === 'restore') {
      saveDepth -= 1;
      if (activeKey !== null && saveDepth < clipDepth) {
        activeKey = null;
      }
    } else if (op.op === 'rect' && op.args[2] === tileSize100 && op.args[3] === tileSize100) {
      const next = ops[i + 1];
      const afterClip = ops[i + 2];
      if (next !== undefined && next.op === 'clip' && afterClip?.op !== 'clearRect') {
        const tx = op.args[0]! / 100;
        const ty = op.args[1]! / 100;
        const gx = Math.round((tx - drawOriginX) / tileSize);
        const gy = Math.round((ty - drawOriginY) / tileSize);
        activeKey = `${gx},${gy}`;
        clipDepth = saveDepth;
        if (!byTile.has(activeKey)) {
          byTile.set(activeKey, []);
        }
      }
    }

    if (activeKey !== null && op.op !== 'save' && op.op !== 'restore' && op.op !== 'clip') {
      const rx = Math.round((drawOriginX + Number(activeKey.split(',')[0]) * tileSize) * 100);
      const ry = Math.round((drawOriginY + Number(activeKey.split(',')[1]) * tileSize) * 100);
      let normalized = op.op;
      if (op.op === 'scale') {
        normalized += `:${op.args.join(',')}`;
      } else if (op.op === 'qCurve' && op.args.length >= 4) {
        normalized += `:${op.args[0]! - rx},${op.args[1]! - ry},${op.args[2]! - rx},${op.args[3]! - ry}`;
      } else if (op.op === 'arc' && op.args.length >= 5) {
        normalized += `:${op.args[0]! - rx},${op.args[1]! - ry},${op.args[2]!},${op.args[3]!},${op.args[4]!}`;
      } else if (op.args.length >= 2) {
        normalized += `:${op.args[0]! - rx},${op.args[1]! - ry}`;
        if (op.args.length >= 4) {
          normalized += `,${op.args[2]!},${op.args[3]!}`;
        }
      }
      if (op.style !== undefined) {
        normalized += `@${op.style}`;
      }
      byTile.get(activeKey)!.push(normalized);
    }
  }
  return byTile;
}

let activeDom: SpyDomHandle | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// 1. Lossless Canvas Backing Reuse via releaseTileFloorCache(options?)
// =============================================================================

describe('[Tiles Static Cache] releaseTileFloorCache(options?) lossless canvas backing reuse & zero-leak contracts', () => {
  it('reuses the exact staticCanvas & same-floor vignette canvas with preserveCanvasBacking + keepVignetteFloor, drops stale dungeon refs, redraws cross-floor content, and zeroes all canvases on no-arg release / dispose', () => {
    activeDom = installSpyDom(false);
    const stage = createSpyCtx(false);

    // Cold render Floor 1
    const f1View = buildExplorationCorridorView(1, 10, 14);
    drawDungeonViewport(stage.ctx, f1View, VIEWPORT.width, VIEWPORT.height, 0.1);
    expect(stage.getSaveDepth()).toBe(0);

    const staticCanvas = activeDom.findStaticDungeonCanvas()!;
    const vignetteCanvas = activeDom.findVignetteCanvas()!;
    expect(staticCanvas).toBeDefined();
    expect(vignetteCanvas).toBeDefined();
    const origStaticW = staticCanvas.width;
    const origStaticH = staticCanvas.height;
    const initialCanvasCount = activeDom.createdCanvases.length;
    const initialStaticResizes = staticCanvas.resizeCount;
    const initialVignetteResizes = vignetteCanvas.resizeCount;

    // 1) Same-floor restart (1F -> 1F): preserve backing AND keep Floor 1 vignette zero-redraw
    const optsSameFloor: ReleaseTileFloorCacheOptions = {
      preserveCanvasBacking: true,
      keepVignetteFloor: 1,
    };
    releaseTileFloorCache(optsSameFloor);

    // Canvases must remain allocated at identical size (no 0x0 tear-down)
    expect(staticCanvas.width).toBe(origStaticW);
    expect(staticCanvas.height).toBe(origStaticH);
    expect(vignetteCanvas.width).toBe(VIEWPORT.width);
    expect(vignetteCanvas.height).toBe(VIEWPORT.height);

    // Double-release with preserveCanvasBacking stays idempotent and keeps the pooled canvases
    releaseTileFloorCache(optsSameFloor);
    expect(staticCanvas.width).toBe(origStaticW);
    expect(vignetteCanvas.width).toBe(VIEWPORT.width);

    // Re-render on Floor 1 (even with the SAME f1View ref!):
    // - Must NOT allocate any new canvas (reuses staticCanvas + vignetteCanvas!)
    // - Must NOT resize either canvas
    // - Must redraw static dungeon content in full (proving dungeon ref & sig were cleared — NOT falsely hit!)
    // - Must perform ZERO redraw on vignetteCanvas (1F -> 1F kept warm!)
    staticCanvas.ctxHandle.reset();
    vignetteCanvas.ctxHandle.reset();
    stage.reset();
    drawDungeonViewport(stage.ctx, f1View, VIEWPORT.width, VIEWPORT.height, 0.2);

    expect(activeDom.createdCanvases.length).toBe(initialCanvasCount);
    expect(staticCanvas.resizeCount).toBe(initialStaticResizes);
    expect(vignetteCanvas.resizeCount).toBe(initialVignetteResizes);
    expect(staticCanvas.ctxHandle.counts.clearRect).toBe(0);
    expect(staticCanvas.ctxHandle.counts.stroke).toBeGreaterThan(100);
    expect(vignetteCanvas.ctxHandle.counts.clearRect).toBe(0);
    expect(vignetteCanvas.ctxHandle.counts.radialGrad).toBe(0);
    expect(vignetteCanvas.ctxHandle.counts.fillRect).toBe(0);
    expect(stage.drawImages.some((d) => d.img === staticCanvas)).toBe(true);
    expect(stage.drawImages.some((d) => d.img === vignetteCanvas)).toBe(true);

    // 2) Cross-floor transition (1F -> 2F): preserve backing for both static & vignette, but redraw Floor 2 vignette & terrain
    releaseTileFloorCache({
      preserveCanvasBacking: true,
      keepVignetteFloor: 2,
    });
    expect(staticCanvas.width).toBe(origStaticW);
    expect(vignetteCanvas.width).toBe(VIEWPORT.width);

    staticCanvas.ctxHandle.reset();
    vignetteCanvas.ctxHandle.reset();
    const f2View = buildExplorationCorridorView(2, 10, 14);
    drawDungeonViewport(stage.ctx, f2View, VIEWPORT.width, VIEWPORT.height, 0.3);

    expect(activeDom.createdCanvases.length).toBe(initialCanvasCount);
    expect(staticCanvas.resizeCount).toBe(initialStaticResizes);
    expect(vignetteCanvas.resizeCount).toBe(initialVignetteResizes);
    // Floor 2 static dungeon must perform a clean full redraw (clearRect=0, full abyssBg fill + strokes)
    expect(staticCanvas.ctxHandle.counts.clearRect).toBe(0);
    expect(staticCanvas.ctxHandle.counts.stroke).toBeGreaterThan(100);
    // Floor 2 vignette must overwrite the reused canvas with Floor 2's gradient
    expect(vignetteCanvas.ctxHandle.counts.clearRect).toBe(1);
    expect(vignetteCanvas.ctxHandle.counts.radialGrad).toBe(1);
    expect(vignetteCanvas.ctxHandle.counts.fillRect).toBe(1);

    // Verify Floor 2 abyssBg was actually painted on the reused staticCanvas
    const f2Ops = createSpyCtx(true);
    disposeTileCaches();
    // After disposeTileCaches(), EVERY created canvas including glow sprite must be 0x0
    expect(activeDom.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);

    // 3) No-arg releaseTileFloorCache() MUST zero canvases even when parked in the reuse pool!
    drawDungeonViewport(f2Ops.ctx, f2View, VIEWPORT.width, VIEWPORT.height, 0.4);
    const activeCanvases = activeDom.createdCanvases.filter((c) => c.width > 0 || c.height > 0);
    expect(activeCanvases.length).toBe(3); // static + vignette + 128x128 glow
    // Park canvases in reuse pool first
    releaseTileFloorCache({ preserveCanvasBacking: true });
    expect(activeDom.createdCanvases.filter((c) => c.width >= VIEWPORT.width)).toHaveLength(2);
    // Now call no-arg releaseTileFloorCache(): must tear down ALL parked large canvases while keeping 128x128 glow!
    releaseTileFloorCache();
    expect(activeDom.createdCanvases.filter((c) => c.width >= VIEWPORT.width)).toHaveLength(0);
    expect(activeDom.createdCanvases.filter((c) => c.width === 128 && c.height === 128)).toHaveLength(1);

    // Finally, disposeTileCaches() zeroes the glow sprite too
    disposeTileCaches();
    expect(activeDom.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
  });

  it('drops dungeon & cell object references on preserveCanvasBacking release (no stale cell reads on Proxy)', () => {
    activeDom = installSpyDom(false);
    const stage = createSpyCtx(false);

    const baseView = buildExplorationCorridorView(1, 10, 14);
    let cellReads = 0;
    const proxiedCells = new Proxy(baseView.cells, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          cellReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const proxiedView: DungeonRenderView = { ...baseView, cells: proxiedCells };

    drawDungeonViewport(stage.ctx, proxiedView, VIEWPORT.width, VIEWPORT.height, 0);
    expect(cellReads).toBeGreaterThan(0);

    // Same-ref cached frame does 0 cell reads
    cellReads = 0;
    drawDungeonViewport(stage.ctx, proxiedView, VIEWPORT.width, VIEWPORT.height, 0.1);
    expect(cellReads).toBe(0);

    // Release with preserveCanvasBacking: MUST clear dungeon ref so passing proxiedView again triggers full read & redraw
    releaseTileFloorCache({ preserveCanvasBacking: true, keepVignetteFloor: 1 });
    cellReads = 0;
    drawDungeonViewport(stage.ctx, proxiedView, VIEWPORT.width, VIEWPORT.height, 0.2);
    expect(cellReads).toBeGreaterThan(0);

    // Cloned view with identical cells inside pad takes zero-change fast exit (0 static draws)
    const staticCanvas = activeDom.findStaticDungeonCanvas()!;
    staticCanvas.ctxHandle.reset();
    const clonedSame: DungeonRenderView = {
      ...baseView,
      cells: baseView.cells.map((c) => ({ ...c })),
    };
    drawDungeonViewport(stage.ctx, clonedSame, VIEWPORT.width, VIEWPORT.height, 0.3);
    expect(staticCanvas.ctxHandle.counts.stroke).toBe(0);
    expect(staticCanvas.ctxHandle.counts.clearRect).toBe(0);
    expect(staticCanvas.ctxHandle.counts.drawImage).toBe(0);
    expect(staticCanvas.ctxHandle.getSaveDepth()).toBe(0);
  });

  it('reuses pooled backing cleanly across viewport resize and zeroes all canvases on dispose', () => {
    activeDom = installSpyDom(false);
    const stage = createSpyCtx(false);
    const view1 = buildExplorationCorridorView(1, 10, 14);

    drawDungeonViewport(stage.ctx, view1, VIEWPORT.width, VIEWPORT.height, 0);
    const initialCount = activeDom.createdCanvases.length;
    const staticCanvas = activeDom.findStaticDungeonCanvas()!;
    const vignetteCanvas = activeDom.findVignetteCanvas()!;

    releaseTileFloorCache({ preserveCanvasBacking: true });
    // Next frame at a smaller viewport resizes the pooled canvases in-place without creating duplicates
    drawDungeonViewport(stage.ctx, view1, 960, 540, 0.1);
    expect(activeDom.createdCanvases.length).toBe(initialCount);
    expect(vignetteCanvas.width).toBe(960);
    expect(vignetteCanvas.height).toBe(540);
    expect(staticCanvas.width).toBeGreaterThan(960);
    expect(staticCanvas.height).toBeGreaterThan(540);

    disposeTileCaches();
    expect(activeDom.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
  });
});

// =============================================================================
// 2. 20-Step Straight Exploration Walk: Self-Copy Frequency, Parity & Microbenchmark
// =============================================================================

describe('[Tiles Static Cache] 20-step exploration self-copy reduction, backtracking stability & full-redraw parity', () => {
  it('reduces staticCanvas self-copy drawImage calls to <= 5 over 20 smooth-glide steps and <= 4 over 20 discrete steps with 0 full rebuilds and 1 static canvas', () => {
    activeDom = installSpyDom(false);
    const stage = createSpyCtx(false);

    // A) 20-step smooth-glide walk (8 frames/step = 160 glide frames, matching ExploreScene 60fps camera)
    const startX = 8;
    const py = 14;
    const steps = 20;
    const glideSubframes = 8;

    drawDungeonViewport(
      stage.ctx,
      buildExplorationCorridorView(1, startX, py),
      VIEWPORT.width,
      VIEWPORT.height,
      0,
      { cameraX: startX, cameraY: py },
    );
    const staticCanvas = activeDom.findStaticDungeonCanvas()!;
    expect(staticCanvas).toBeDefined();

    let smoothSelfCopies = 0;
    let smoothFullRebuilds = 0;
    staticCanvas.ctxHandle.reset();

    const t0 = performance.now();
    for (let s = 1; s <= steps; s += 1) {
      const px = startX + s;
      const stepView = buildExplorationCorridorView(1, px, py);
      for (let f = 1; f <= glideSubframes; f += 1) {
        const cameraX = px - 1 + f / glideSubframes;
        staticCanvas.ctxHandle.reset();
        drawDungeonViewport(stage.ctx, stepView, VIEWPORT.width, VIEWPORT.height, (s * glideSubframes + f) * 0.016, {
          cameraX,
          cameraY: py,
        });
        expect(stage.getSaveDepth()).toBe(0);
        expect(staticCanvas.ctxHandle.getSaveDepth()).toBe(0);
        for (const call of staticCanvas.ctxHandle.drawImages) {
          if (call.img === staticCanvas) {
            smoothSelfCopies += 1;
          }
        }
        if (staticCanvas.ctxHandle.counts.clearRect === 0 && staticCanvas.ctxHandle.counts.stroke > 100) {
          smoothFullRebuilds += 1;
        }
      }
    }
    const smoothMs = performance.now() - t0;

    // Only 1 static dungeon canvas ever created (strict R3 canvas count budget)
    const largeStaticCanvases = activeDom.createdCanvases.filter(
      (c) => c.maxWidth > VIEWPORT.width && c.maxHeight > VIEWPORT.height,
    );
    expect(largeStaticCanvases).toHaveLength(1);
    expect(smoothFullRebuilds).toBe(0);
    // Target: <= 5 self-copies across 20 smooth-glide steps (down from >= 9 baseline)
    expect(smoothSelfCopies).toBeLessThanOrEqual(5);

    // B) 20-step discrete resting-camera walk (1 frame/step)
    disposeTileCaches();
    activeDom.restore();
    activeDom = installSpyDom(false);
    const discreteStage = createSpyCtx(false);
    drawDungeonViewport(
      discreteStage.ctx,
      buildExplorationCorridorView(1, startX, py),
      VIEWPORT.width,
      VIEWPORT.height,
      0,
    );
    const discreteStatic = activeDom.findStaticDungeonCanvas()!;
    let discreteSelfCopies = 0;
    let discreteFullRebuilds = 0;

    const t1 = performance.now();
    for (let s = 1; s <= steps; s += 1) {
      discreteStatic.ctxHandle.reset();
      drawDungeonViewport(
        discreteStage.ctx,
        buildExplorationCorridorView(1, startX + s, py),
        VIEWPORT.width,
        VIEWPORT.height,
        s * 0.16,
      );
      expect(discreteStage.getSaveDepth()).toBe(0);
      expect(discreteStatic.ctxHandle.getSaveDepth()).toBe(0);
      for (const call of discreteStatic.ctxHandle.drawImages) {
        if (call.img === discreteStatic) {
          discreteSelfCopies += 1;
        }
      }
      if (discreteStatic.ctxHandle.counts.clearRect === 0 && discreteStatic.ctxHandle.counts.stroke > 100) {
        discreteFullRebuilds += 1;
      }
    }
    const discreteMs = performance.now() - t1;

    expect(discreteFullRebuilds).toBe(0);
    expect(discreteSelfCopies).toBeLessThanOrEqual(4);

    // C) Oscillation / backtracking right after a shift must NOT thrash!
    let oscSelfCopies = 0;
    const pivotX = startX + steps;
    for (let k = 0; k < 10; k += 1) {
      const targetX = k % 2 === 0 ? pivotX - 1 : pivotX;
      discreteStatic.ctxHandle.reset();
      drawDungeonViewport(
        discreteStage.ctx,
        buildExplorationCorridorView(1, targetX, py),
        VIEWPORT.width,
        VIEWPORT.height,
        4 + k * 0.16,
      );
      for (const call of discreteStatic.ctxHandle.drawImages) {
        if (call.img === discreteStatic) {
          oscSelfCopies += 1;
        }
      }
    }
    expect(oscSelfCopies).toBeLessThanOrEqual(1);

    // Emit microbenchmark summary for verifiable before/after comparison
    console.info(
      `[tiles-bench] smooth20: selfCopies=${smoothSelfCopies}, timeMs=${smoothMs.toFixed(2)} | discrete20: selfCopies=${discreteSelfCopies}, timeMs=${discreteMs.toFixed(2)} | osc10: selfCopies=${oscSelfCopies}`,
    );
  });

  it('maintains bit-for-bit incremental vs cold-full-redraw parity across FOV shifts, doorway sills, wall rims, shadows & 4F corrodeTide phases', () => {
    const startX = 12;
    const py = 14;
    const tileSize = 48;
    const pad = tileSize * 2;
    const bufW = VIEWPORT.width + pad * 2;
    const bufH = VIEWPORT.height + pad * 2;

    const gridW = 48;
    const gridH = 28;
    const floodedMask = new Array<boolean>(gridW * gridH).fill(false);
    for (const fx of [13, 14, 15, 18, 19]) {
      floodedMask[14 * gridW + fx] = true;
    }
    const corrodeTide: CorrodeTideRenderState = {
      phase: 'surge',
      floodedMask,
    };

    // Walk 6 steps east on Floor 4 with corrodeTide (crosses pad boundary via directional lookahead on step 3!)
    activeDom = installSpyDom(true);
    const incMain = createSpyCtx(true);
    let currentDrawOriginX = Math.round(VIEWPORT.width * 0.5 - (startX + 0.5) * tileSize) + pad;
    const currentDrawOriginY = Math.round(VIEWPORT.height * 0.5 - (py + 0.5) * tileSize) + pad;

    const v0 = buildExplorationCorridorView(4, startX, py, { corrodeTide });
    drawDungeonViewport(incMain.ctx, v0, VIEWPORT.width, VIEWPORT.height, 0.25);
    const incStatic = activeDom.findStaticDungeonCanvas()!;
    let compositeByTile = bucketStaticOpsByTile(
      incStatic.ctxHandle.ops,
      currentDrawOriginX,
      currentDrawOriginY,
      tileSize,
    );

    let lastView = v0;
    let totalSelfBlits = 0;
    for (let s = 1; s <= 6; s += 1) {
      const px = startX + s;
      const nextView = buildExplorationCorridorView(4, px, py, { corrodeTide });
      incStatic.ctxHandle.reset();
      incMain.reset();
      drawDungeonViewport(incMain.ctx, nextView, VIEWPORT.width, VIEWPORT.height, 0.25 + s * 0.1);
      expect(incMain.getSaveDepth()).toBe(0);
      expect(incStatic.ctxHandle.getSaveDepth()).toBe(0);

      const selfBlit = incStatic.ctxHandle.drawImages.find((d) => d.img === incStatic);
      if (selfBlit !== undefined) {
        totalSelfBlits += 1;
        const shiftX = selfBlit.dx;
        const shiftY = selfBlit.dy;
        currentDrawOriginX += shiftX;
        const validX0 = shiftX > 0 ? shiftX : 0;
        const validX1 = shiftX < 0 ? bufW + shiftX : bufW;
        const validY0 = shiftY > 0 ? shiftY : 0;
        const validY1 = shiftY < 0 ? bufH + shiftY : bufH;
        const surviving = new Map<string, string[]>();
        for (const [key, ops] of compositeByTile.entries()) {
          const [gxStr, gyStr] = key.split(',');
          const gx = Number(gxStr);
          const gy = Number(gyStr);
          const newTx = currentDrawOriginX + gx * tileSize;
          const newTy = currentDrawOriginY + gy * tileSize;
          const visX0 = Math.max(0, newTx);
          const visX1 = Math.min(bufW, newTx + tileSize);
          const visY0 = Math.max(0, newTy);
          const visY1 = Math.min(bufH, newTy + tileSize);
          if (visX1 <= visX0 || visY1 <= visY0) continue;
          if (visX0 >= validX0 && visX1 <= validX1 && visY0 >= validY0 && visY1 <= validY1) {
            surviving.set(key, ops);
          }
        }
        compositeByTile = surviving;
      }

      const patchBuckets = bucketStaticOpsByTile(
        incStatic.ctxHandle.ops,
        currentDrawOriginX,
        currentDrawOriginY,
        tileSize,
      );
      for (const [k, ops] of patchBuckets.entries()) {
        compositeByTile.set(k, ops);
      }
      for (const cell of nextView.cells) {
        if (cell.fog === 'hidden') {
          compositeByTile.delete(`${cell.x},${cell.y}`);
        }
      }
      lastView = nextView;
    }

    expect(totalSelfBlits).toBeGreaterThanOrEqual(1);
    const incDynamicOps = incMain.ops.filter((o) => o.op !== 'drawImage');

    // Cold full redraw at the EXACT final static buffer origin (`currentDrawOriginX - pad`)
    // Convert `currentDrawOriginX - pad` back into cameraX: originX = width*0.5 - (camX + 0.5)*tileSize
    const coldCameraX = (VIEWPORT.width * 0.5 - (currentDrawOriginX - pad)) / tileSize - 0.5;
    disposeTileCaches();
    activeDom.restore();
    activeDom = installSpyDom(true);
    const coldMain = createSpyCtx(true);
    drawDungeonViewport(coldMain.ctx, lastView, VIEWPORT.width, VIEWPORT.height, 0.25 + 6 * 0.1, {
      cameraX: coldCameraX,
      cameraY: py,
    });
    const coldStatic = activeDom.findStaticDungeonCanvas()!;
    const coldByTile = bucketStaticOpsByTile(
      coldStatic.ctxHandle.ops,
      currentDrawOriginX,
      currentDrawOriginY,
      tileSize,
    );

    expect(compositeByTile.size).toBe(coldByTile.size);
    for (const [key, expectedOps] of coldByTile.entries()) {
      expect(compositeByTile.get(key), `4F tile (${key}) diverged after 6-step walk + lookahead shift`).toEqual(
        expectedOps,
      );
    }

    // Dynamic viewport pass (4F corrodeTide surge + seals + lanterns + player) at final player camera must match cold draw!
    disposeTileCaches();
    activeDom.restore();
    activeDom = installSpyDom(true);
    const coldFinalMain = createSpyCtx(true);
    drawDungeonViewport(coldFinalMain.ctx, lastView, VIEWPORT.width, VIEWPORT.height, 0.25 + 6 * 0.1);
    const coldDynamicOps = coldFinalMain.ops.filter((o) => o.op !== 'drawImage');
    expect(incDynamicOps).toEqual(coldDynamicOps);
    expect(getFloorTheme(4).palette.abyssBg.length).toBeGreaterThan(0);
  });
});

// =============================================================================
// 3. Context Failure Safety (null / undefined / missing getContext)
// =============================================================================

describe('[Tiles Static Cache] getContext("2d") null/undefined/missing boundary safety & zero-leak', () => {
  it('never throws and leaks 0 non-zero canvases when pooled backing getContext("2d") turns null or undefined', () => {
    activeDom = installSpyDom(false);
    const stage = createSpyCtx(false);
    const view1 = buildExplorationCorridorView(1, 10, 14);

    // Warm static + vignette canvases
    drawDungeonViewport(stage.ctx, view1, VIEWPORT.width, VIEWPORT.height, 0);
    const staticCanvas = activeDom.findStaticDungeonCanvas()!;
    const vignetteCanvas = activeDom.findVignetteCanvas()!;

    // Park both in reuse pool
    releaseTileFloorCache({ preserveCanvasBacking: true });

    // Simulate context loss (null on static, undefined on vignette)
    staticCanvas.returnNullCtx = true;
    vignetteCanvas.returnUndefinedCtx = true;

    const view2 = buildExplorationCorridorView(2, 10, 14);
    expect(() =>
      drawDungeonViewport(stage.ctx, view2, VIEWPORT.width, VIEWPORT.height, 0.1),
    ).not.toThrow();
    expect(stage.getSaveDepth()).toBe(0);

    // Failed reused canvases MUST be zeroed (no lingering multi-MB backing!)
    expect(staticCanvas.width).toBe(0);
    expect(staticCanvas.height).toBe(0);
    expect(vignetteCanvas.width).toBe(0);
    expect(vignetteCanvas.height).toBe(0);

    disposeTileCaches();
    expect(activeDom.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
  });

  it('never throws and leaks 0 non-zero canvases when document.createElement returns a canvas missing getContext', () => {
    const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const stubs: Array<{ width: number; height: number }> = [];
    try {
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: {
          createElement() {
            const stub = { width: 0, height: 0 };
            stubs.push(stub);
            return stub;
          },
        },
      });
      disposeTileCaches();
      const stage = createSpyCtx(false);
      const view = buildExplorationCorridorView(3, 12, 14);
      expect(() =>
        drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.2),
      ).not.toThrow();
      expect(stage.getSaveDepth()).toBe(0);
      expect(stage.counts.fillRect).toBeGreaterThan(0);
      expect(stubs.filter((s) => s.width > 0 || s.height > 0)).toHaveLength(0);
    } finally {
      if (savedDoc !== undefined) {
        Object.defineProperty(globalThis, 'document', savedDoc);
      } else {
        delete (globalThis as Record<string, unknown>).document;
      }
    }
  });
});

// =============================================================================
// 4. Audit Regression Guards: Incremental Patch Throw Cleanup (Finding 3)
//    & Pooled Backing Floor-Aware Gradient Eviction (Finding 6)
// =============================================================================

describe('[Tiles Static Cache] incremental patch throw cleanup & pooled backing floor gradient hygiene', () => {
  const f1WallProbe: TileRenderInput = {
    floor: 1,
    gridX: 0,
    gridY: 0,
    walkable: false,
    fog: 'visible',
    marker: 'none',
    hasLantern: false,
  };
  const f2WallProbe: TileRenderInput = {
    floor: 2,
    gridX: 0,
    gridY: 0,
    walkable: false,
    fog: 'visible',
    marker: 'none',
    hasLantern: false,
  };

  it('zeroes detached staticCanvas and evicts tileLinearGradByCtx if tryIncrementalStaticPatch throws during scroll-shift drawImage or within-pad clip', () => {
    activeDom = installSpyDom(false);
    const stage = createSpyCtx(false);

    // Subcase A: Throw inside tryIncrementalStaticPatch during scroll-shift self-copy (drawImage)
    const v0 = buildExplorationCorridorView(1, 10, 14);
    drawDungeonViewport(stage.ctx, v0, VIEWPORT.width, VIEWPORT.height, 0);
    const firstStatic = activeDom.findStaticDungeonCanvas()!;
    expect(firstStatic).toBeDefined();
    expect(firstStatic.width).toBeGreaterThan(VIEWPORT.width);
    expect(firstStatic.height).toBeGreaterThan(VIEWPORT.height);

    // Confirm Floor 1 wall gradients are currently cached on firstStatic's context
    firstStatic.ctxHandle.reset();
    drawDungeonTile(firstStatic.ctxHandle.ctx, f1WallProbe, 0, 0, 48, 0);
    expect(firstStatic.ctxHandle.counts.linearGrad).toBe(0);

    const origDrawImage = firstStatic.ctxHandle.ctx.drawImage;
    firstStatic.ctxHandle.ctx.drawImage = (() => {
      throw new Error('injected incremental self-copy failure');
    }) as CanvasRenderingContext2D['drawImage'];

    // Move 3 tiles east (> 2-tile pad) to enter tryIncrementalStaticPatch scroll-shift path
    const vShift = buildExplorationCorridorView(1, 13, 14);
    try {
      expect(() =>
        drawDungeonViewport(stage.ctx, vShift, VIEWPORT.width, VIEWPORT.height, 0.1),
      ).toThrow('injected incremental self-copy failure');
    } finally {
      firstStatic.ctxHandle.ctx.drawImage = origDrawImage;
    }

    expect(stage.getSaveDepth()).toBe(0);
    expect(firstStatic.ctxHandle.getSaveDepth()).toBe(0);
    // Detached 1472x912 staticCanvas MUST be zeroed immediately (no 5.4 MB leak!)
    expect(firstStatic.width).toBe(0);
    expect(firstStatic.height).toBe(0);
    // tileLinearGradByCtx entry for firstStatic's context MUST have been evicted!
    firstStatic.ctxHandle.reset();
    drawDungeonTile(firstStatic.ctxHandle.ctx, f1WallProbe, 0, 0, 48, 0);
    expect(firstStatic.ctxHandle.counts.linearGrad).toBeGreaterThan(0);

    // Subsequent valid draw recovers cleanly with a fresh static canvas
    const countBeforeRecovery = activeDom.createdCanvases.length;
    drawDungeonViewport(stage.ctx, v0, VIEWPORT.width, VIEWPORT.height, 0.2);
    expect(stage.getSaveDepth()).toBe(0);
    const secondStatic = activeDom.createdCanvases
      .slice(countBeforeRecovery)
      .find((c) => c.maxWidth > VIEWPORT.width && c.maxHeight > VIEWPORT.height)!;
    expect(secondStatic).toBeDefined();
    expect(secondStatic).not.toBe(firstStatic);
    expect(secondStatic.width).toBeGreaterThan(VIEWPORT.width);

    // Confirm Floor 1 wall gradients are cached on secondStatic's context
    secondStatic.ctxHandle.reset();
    drawDungeonTile(secondStatic.ctxHandle.ctx, f1WallProbe, 0, 0, 48, 0);
    expect(secondStatic.ctxHandle.counts.linearGrad).toBe(0);

    // Subcase B: Throw inside tryIncrementalStaticPatch during within-pad dirty-clip patch (clip)
    const origClip = secondStatic.ctxHandle.ctx.clip;
    secondStatic.ctxHandle.ctx.clip = (() => {
      throw new Error('injected incremental clip failure');
    }) as CanvasRenderingContext2D['clip'];

    const vStepWithinPad = buildExplorationCorridorView(1, 11, 14);
    try {
      expect(() =>
        drawDungeonViewport(stage.ctx, vStepWithinPad, VIEWPORT.width, VIEWPORT.height, 0.3),
      ).toThrow('injected incremental clip failure');
    } finally {
      secondStatic.ctxHandle.ctx.clip = origClip;
    }

    expect(stage.getSaveDepth()).toBe(0);
    expect(secondStatic.ctxHandle.getSaveDepth()).toBe(0);
    expect(secondStatic.width).toBe(0);
    expect(secondStatic.height).toBe(0);
    secondStatic.ctxHandle.reset();
    drawDungeonTile(secondStatic.ctxHandle.ctx, f1WallProbe, 0, 0, 48, 0);
    expect(secondStatic.ctxHandle.counts.linearGrad).toBeGreaterThan(0);

    disposeTileCaches();
    expect(activeDom.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
  });

  it('tracks pooled backing floor and evicts stale Floor 1 gradients on mismatched/unspecified second releaseTileFloorCache or direct Floor 2 adoption while keeping same-floor warm', () => {
    activeDom = installSpyDom(false);
    const stage = createSpyCtx(false);
    const f1View = buildExplorationCorridorView(1, 10, 14);
    const f2View = buildExplorationCorridorView(2, 10, 14);

    // 1) Same-floor preserve stays warm across repeated keepVignetteFloor: 1 releases
    drawDungeonViewport(stage.ctx, f1View, VIEWPORT.width, VIEWPORT.height, 0);
    const staticCanvas = activeDom.findStaticDungeonCanvas()!;
    const initialCanvasCount = activeDom.createdCanvases.length;

    releaseTileFloorCache({ preserveCanvasBacking: true, keepVignetteFloor: 1 });
    releaseTileFloorCache({ preserveCanvasBacking: true, keepVignetteFloor: 1 });
    staticCanvas.ctxHandle.reset();
    drawDungeonViewport(stage.ctx, f1View, VIEWPORT.width, VIEWPORT.height, 0.1);
    expect(activeDom.createdCanvases.length).toBe(initialCanvasCount);
    expect(staticCanvas.ctxHandle.counts.linearGrad).toBe(0);

    // 2) Parked Floor 1 -> second release with keepVignetteFloor: 2 MUST evict Floor 1 gradients
    releaseTileFloorCache({ preserveCanvasBacking: true, keepVignetteFloor: 1 });
    releaseTileFloorCache({ preserveCanvasBacking: true, keepVignetteFloor: 2 });
    expect(staticCanvas.width).toBeGreaterThan(VIEWPORT.width);
    staticCanvas.ctxHandle.reset();
    drawDungeonTile(staticCanvas.ctxHandle.ctx, f1WallProbe, 0, 0, 48, 0);
    expect(staticCanvas.ctxHandle.counts.linearGrad).toBeGreaterThan(0);

    // 3) Parked Floor 1 -> second release with no keepVignetteFloor MUST evict Floor 1 gradients
    drawDungeonViewport(stage.ctx, f1View, VIEWPORT.width, VIEWPORT.height, 0.2);
    releaseTileFloorCache({ preserveCanvasBacking: true, keepVignetteFloor: 1 });
    releaseTileFloorCache({ preserveCanvasBacking: true });
    expect(staticCanvas.width).toBeGreaterThan(VIEWPORT.width);
    staticCanvas.ctxHandle.reset();
    drawDungeonTile(staticCanvas.ctxHandle.ctx, f1WallProbe, 0, 0, 48, 0);
    expect(staticCanvas.ctxHandle.counts.linearGrad).toBeGreaterThan(0);

    // 4) Parked Floor 1 (kept warm) -> direct Floor 2 drawDungeonViewport adopts pooledBacking
    //    and MUST evict Floor 1 gradients before painting Floor 2 (no stranded Floor 1 entries!)
    drawDungeonViewport(stage.ctx, f1View, VIEWPORT.width, VIEWPORT.height, 0.3);
    releaseTileFloorCache({ preserveCanvasBacking: true, keepVignetteFloor: 1 });
    staticCanvas.ctxHandle.reset();
    drawDungeonViewport(stage.ctx, f2View, VIEWPORT.width, VIEWPORT.height, 0.4);
    expect(activeDom.createdCanvases.length).toBe(initialCanvasCount);
    // Floor 2 gradients are now warm on staticCanvas
    staticCanvas.ctxHandle.reset();
    drawDungeonTile(staticCanvas.ctxHandle.ctx, f2WallProbe, 0, 0, 48, 0);
    expect(staticCanvas.ctxHandle.counts.linearGrad).toBe(0);
    // Floor 1 gradients MUST have been evicted on Floor 2 adoption!
    staticCanvas.ctxHandle.reset();
    drawDungeonTile(staticCanvas.ctxHandle.ctx, f1WallProbe, 0, 0, 48, 0);
    expect(staticCanvas.ctxHandle.counts.linearGrad).toBeGreaterThan(0);

    disposeTileCaches();
    expect(activeDom.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
  });

  it('[B1] clears cachedViewportVignette and zeroes vignette canvas on throw without leaving a blank cached vignette', () => {
    activeDom = installSpyDom(false);
    const stage = createSpyCtx(false);
    const f1View = buildExplorationCorridorView(1, 10, 14);
    const f2View = buildExplorationCorridorView(2, 10, 14);

    drawDungeonViewport(stage.ctx, f1View, VIEWPORT.width, VIEWPORT.height, 0);
    const vig1 = activeDom.findVignetteCanvas()!;
    expect(vig1).toBeDefined();
    expect(vig1.width).toBe(VIEWPORT.width);
    expect(vig1.height).toBe(VIEWPORT.height);

    const origRadial = vig1.ctxHandle.ctx.createRadialGradient;
    vig1.ctxHandle.ctx.createRadialGradient = (() => {
      throw new Error('injected vignette gradient failure');
    }) as CanvasRenderingContext2D['createRadialGradient'];
    try {
      expect(() =>
        drawDungeonViewport(stage.ctx, f2View, VIEWPORT.width, VIEWPORT.height, 0.1),
      ).toThrow('injected vignette gradient failure');
    } finally {
      vig1.ctxHandle.ctx.createRadialGradient = origRadial;
    }

    expect(vig1.width).toBe(0);
    expect(vig1.height).toBe(0);

    const canvasesBeforeRecovery = activeDom.createdCanvases.length;
    stage.reset();
    drawDungeonViewport(stage.ctx, f1View, VIEWPORT.width, VIEWPORT.height, 0.2);
    const vigRecovered = activeDom.createdCanvases
      .slice(canvasesBeforeRecovery)
      .find((c) => c.maxWidth === VIEWPORT.width && c.maxHeight === VIEWPORT.height);
    expect(vigRecovered).toBeDefined();
    expect(vigRecovered).not.toBe(vig1);
    expect(vigRecovered!.width).toBe(VIEWPORT.width);
    expect(vigRecovered!.height).toBe(VIEWPORT.height);
    expect(vigRecovered!.ctxHandle.counts.radialGrad).toBeGreaterThan(0);

    releaseTileFloorCache({ preserveCanvasBacking: true });
    vigRecovered!.ctxHandle.ctx.createRadialGradient = (() => {
      throw new Error('injected pooled vignette failure');
    }) as CanvasRenderingContext2D['createRadialGradient'];
    expect(() =>
      drawDungeonViewport(stage.ctx, f2View, VIEWPORT.width, VIEWPORT.height, 0.3),
    ).toThrow('injected pooled vignette failure');
    expect(vigRecovered!.width).toBe(0);
    expect(vigRecovered!.height).toBe(0);

    disposeTileCaches();
  });

  it('[Audit-E3] falls back to inline viewport vignette when document.createElement returns null or throws without breaking [B1] rethrow semantics', () => {
    activeDom = installSpyDom(false);
    const doc = globalThis.document as unknown as {
      createElement: (tag: string) => FakeCanvas | null;
    };
    const origCreate = doc.createElement;
    const view = buildExplorationCorridorView(1, 10, 14);

    // 1. createElement returning null -> must not throw TypeError, falls back to inline vignette gradient on stage ctx
    doc.createElement = () => null;
    const stage1 = createSpyCtx(false);
    expect(() =>
      drawDungeonViewport(stage1.ctx, view, VIEWPORT.width, VIEWPORT.height, 0),
    ).not.toThrow();
    expect(stage1.counts.radialGrad).toBeGreaterThan(0);

    // 2. createElement throwing on vignette allocation -> must fall back cleanly to inline vignette gradient
    disposeTileCaches();
    doc.createElement = () => {
      throw new Error('simulated createElement failure');
    };
    const stage2 = createSpyCtx(false);
    expect(() =>
      drawDungeonViewport(stage2.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.1),
    ).not.toThrow();
    expect(stage2.counts.radialGrad).toBeGreaterThan(0);

    doc.createElement = origCreate;
    disposeTileCaches();
  });

  it('[B2] rounds backing canvas dimensions with Math.ceil so non-integer viewport sizes never trigger per-step canvas reallocation under DOM uint32 truncation', () => {
    activeDom = installSpyDom(false);
    const doc = globalThis.document as unknown as {
      createElement: (tag: string) => FakeCanvas;
    };
    const origCreate = doc.createElement;
    const resizeCounts = new WeakMap<FakeCanvas, number>();
    doc.createElement = (tag: string) => {
      const c = origCreate(tag);
      if (tag === 'canvas') {
        let w = 0;
        let h = 0;
        resizeCounts.set(c, 0);
        Object.defineProperty(c, 'width', {
          configurable: true,
          get: () => w,
          set: (v: number) => {
            w = v >>> 0;
            if (w > c.maxWidth) c.maxWidth = w;
            resizeCounts.set(c, (resizeCounts.get(c) ?? 0) + 1);
          },
        });
        Object.defineProperty(c, 'height', {
          configurable: true,
          get: () => h,
          set: (v: number) => {
            h = v >>> 0;
            if (h > c.maxHeight) c.maxHeight = h;
          },
        });
      }
      return c;
    };

    const stage = createSpyCtx(false);
    const vpW = 800.5;
    const vpH = 600.5;
    const v0 = buildExplorationCorridorView(1, 10, 14);
    const v1 = buildExplorationCorridorView(1, 11, 14);

    drawDungeonViewport(stage.ctx, v0, vpW, vpH, 0);
    const staticCanvas = activeDom.createdCanvases.find((c) => c.maxWidth > 801 && c.maxHeight > 601)!;
    expect(staticCanvas).toBeDefined();
    expect(Number.isInteger(staticCanvas.width)).toBe(true);
    expect(staticCanvas.width).toBeGreaterThanOrEqual(Math.ceil(vpW));
    expect(staticCanvas.height).toBeGreaterThanOrEqual(Math.ceil(vpH));

    const resizesAfterInit = resizeCounts.get(staticCanvas) ?? 0;
    const fillRectsAfterInit = staticCanvas.ctxHandle.counts.fillRect;
    staticCanvas.ctxHandle.reset();

    drawDungeonViewport(stage.ctx, v1, vpW, vpH, 0.1);
    expect(resizeCounts.get(staticCanvas)).toBe(resizesAfterInit);
    expect(staticCanvas.ctxHandle.counts.fillRect).toBeLessThan(fillRectsAfterInit);

    disposeTileCaches();
  });

  it('[B3] zeroes detached staticCanvas and evicts context gradients if getContext(2d) or fallback cell scan throws before committedOffscreenCache', () => {
    activeDom = installSpyDom(false);
    const stage = createSpyCtx(false);
    const f1View = buildExplorationCorridorView(1, 10, 14);

    drawDungeonViewport(stage.ctx, f1View, VIEWPORT.width, VIEWPORT.height, 0);
    const pooled = activeDom.findStaticDungeonCanvas()!;
    expect(pooled).toBeDefined();
    releaseTileFloorCache({ preserveCanvasBacking: true, keepVignetteFloor: 1 });

    const origGetCtx = pooled.getContext;
    pooled.getContext = () => {
      throw new Error('injected pooled getContext failure');
    };
    try {
      expect(() =>
        drawDungeonViewport(stage.ctx, f1View, VIEWPORT.width, VIEWPORT.height, 0.1),
      ).toThrow('injected pooled getContext failure');
    } finally {
      pooled.getContext = origGetCtx;
    }
    expect(pooled.width).toBe(0);
    expect(pooled.height).toBe(0);
    pooled.ctxHandle.reset();
    drawDungeonTile(pooled.ctxHandle.ctx, f1WallProbe, 0, 0, 48, 0);
    expect(pooled.ctxHandle.counts.linearGrad).toBeGreaterThan(0);

    const countBeforeScanThrow = activeDom.createdCanvases.length;
    const throwingCell = {
      x: 10,
      y: 14,
      walkable: true,
      get fog(): 'visible' {
        throw new Error('injected cell scan getter failure');
      },
      marker: 'none' as const,
      hasLantern: false,
    };
    const brokenView: DungeonRenderView = {
      ...f1View,
      cells: [throwingCell],
    };
    expect(() =>
      drawDungeonViewport(stage.ctx, brokenView, VIEWPORT.width, VIEWPORT.height, 0.2),
    ).toThrow('injected cell scan getter failure');
    const leaked = activeDom.createdCanvases
      .slice(countBeforeScanThrow)
      .filter((c) => c.width > 0 || c.height > 0);
    expect(leaked).toHaveLength(0);

    disposeTileCaches();
  });

  it('[B4] completes releaseTileFloorCache/disposeTileCaches when a canvas throws on width=0 and normalizes unclamped keepVignetteFloor', () => {
    activeDom = installSpyDom(false);
    const stage = createSpyCtx(false);

    const f5View = buildExplorationCorridorView(5, 10, 14);
    drawDungeonViewport(stage.ctx, f5View, VIEWPORT.width, VIEWPORT.height, 0);
    const vig5 = activeDom.findVignetteCanvas()!;
    const static5 = activeDom.findStaticDungeonCanvas()!;
    const countBefore = activeDom.createdCanvases.length;

    releaseTileFloorCache({ preserveCanvasBacking: true, keepVignetteFloor: 6 });
    vig5.ctxHandle.reset();
    static5.ctxHandle.reset();
    drawDungeonViewport(stage.ctx, f5View, VIEWPORT.width, VIEWPORT.height, 0.1);
    expect(activeDom.createdCanvases.length).toBe(countBefore);
    expect(vig5.ctxHandle.counts.radialGrad).toBe(0);
    expect(static5.ctxHandle.counts.linearGrad).toBe(0);

    let vigHeight = vig5.height;
    Object.defineProperty(vig5, 'width', {
      configurable: true,
      get: () => VIEWPORT.width,
      set: (v: number) => {
        if (v === 0) throw new Error('simulated vignette width=0 throw');
      },
    });
    Object.defineProperty(vig5, 'height', {
      configurable: true,
      get: () => vigHeight,
      set: (v: number) => {
        vigHeight = v;
      },
    });

    expect(() => disposeTileCaches()).not.toThrow();
    expect(vigHeight).toBe(0);
    expect(static5.width).toBe(0);
    expect(static5.height).toBe(0);
    static5.ctxHandle.reset();
    drawDungeonTile(static5.ctxHandle.ctx, f1WallProbe, 0, 0, 48, 0);
    expect(static5.ctxHandle.counts.linearGrad).toBeGreaterThan(0);
  });

  it('[Audit-C1] falls back cleanly without throwing when globalThis.document is explicitly null', () => {
    const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', {
      value: null,
      configurable: true,
      writable: true,
    });
    try {
      const stage = createSpyCtx(false);
      const f1View = buildExplorationCorridorView(1, 10, 14);
      expect(() =>
        drawDungeonViewport(stage.ctx, f1View, VIEWPORT.width, VIEWPORT.height, 0),
      ).not.toThrow();
      expect(stage.counts.fillRect).toBeGreaterThan(0);
    } finally {
      if (prevDocDesc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDocDesc);
      }
      disposeTileCaches();
    }
  });

  it('[Audit-C4] survives throwing .width/.height getter reads in releaseTileFloorCache({ preserveCanvasBacking: true }) and still clears static caches', () => {
    activeDom = installSpyDom(false);
    const stage = createSpyCtx(false);

    // Case 1: Vignette canvas throws on .width getter during preserveCanvasBacking=true transition
    const f1View = buildExplorationCorridorView(1, 10, 14);
    drawDungeonViewport(stage.ctx, f1View, VIEWPORT.width, VIEWPORT.height, 0);
    const vig1 = activeDom.findVignetteCanvas()!;
    const static1 = activeDom.findStaticDungeonCanvas()!;
    let vigHeight = vig1.height;
    Object.defineProperty(vig1, 'width', {
      configurable: true,
      get: () => {
        throw new Error('simulated detached vignette width getter throw');
      },
      set: () => {},
    });
    Object.defineProperty(vig1, 'height', {
      configurable: true,
      get: () => vigHeight,
      set: (v: number) => {
        vigHeight = v;
      },
    });
    expect(() =>
      releaseTileFloorCache({ preserveCanvasBacking: true, keepVignetteFloor: 2 }),
    ).not.toThrow();
    expect(vigHeight).toBe(0);
    // Static floor cache must still have been released & its gradient cache flushed for cross-floor transition
    static1.ctxHandle.reset();
    drawDungeonTile(static1.ctxHandle.ctx, f1WallProbe, 0, 0, 48, 0);
    expect(static1.ctxHandle.counts.linearGrad).toBeGreaterThan(0);

    // Case 2: Static canvas throws on .width getter during preserveCanvasBacking=true transition
    disposeTileCaches();
    const f2View = buildExplorationCorridorView(2, 10, 14);
    drawDungeonViewport(stage.ctx, f2View, VIEWPORT.width, VIEWPORT.height, 0);
    const static2 = activeDom.findStaticDungeonCanvas()!;
    let static2Height = static2.height;
    Object.defineProperty(static2, 'width', {
      configurable: true,
      get: () => {
        throw new Error('simulated detached static width getter throw');
      },
      set: () => {},
    });
    Object.defineProperty(static2, 'height', {
      configurable: true,
      get: () => static2Height,
      set: (v: number) => {
        static2Height = v;
      },
    });
    expect(() =>
      releaseTileFloorCache({ preserveCanvasBacking: true, keepVignetteFloor: 2 }),
    ).not.toThrow();
    expect(static2Height).toBe(0);
    static2.ctxHandle.reset();
    drawDungeonTile(static2.ctxHandle.ctx, f1WallProbe, 0, 0, 48, 0);
    expect(static2.ctxHandle.counts.linearGrad).toBeGreaterThan(0);
    disposeTileCaches();
  });
});
