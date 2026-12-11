import { afterEach, describe, expect, it } from 'vitest';

import type { FogState, RoomMarker } from '../src/render/coords';
import type { FloorNumber } from '../src/render/floorThemes';
import {
  disposeTileCaches,
  drawDungeonViewport,
  releaseTileFloorCache,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

// =============================================================================
// HTML5-Spec Integer-Truncating Offscreen Canvas & Strict drawImage Harness
// =============================================================================

interface DrawOp {
  readonly op: string;
  readonly args: readonly number[];
  readonly style?: string;
}

interface DrawImageRecord {
  readonly img: unknown;
  readonly dx: number;
  readonly dy: number;
  readonly dw?: number;
  readonly dh?: number;
}

interface Html5CanvasStub {
  width: number;
  height: number;
  maxWidth: number;
  maxHeight: number;
  widthResets: number;
  heightResets: number;
  readonly ctxHandle: Html5SpyCtxHandle;
  getContext(type: string): CanvasRenderingContext2D | null;
}

interface Html5SpyCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: DrawOp[];
  readonly drawImages: DrawImageRecord[];
  readonly counts: {
    stroke: number;
    fill: number;
    fillRect: number;
    clearRect: number;
    clip: number;
    save: number;
    restore: number;
    drawImage: number;
    drawImageInvalidStateErrors: number;
    radialGrad: number;
    linearGrad: number;
    fullCanvasFillRects: number;
  };
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function isCanvasStub(value: unknown): value is Html5CanvasStub {
  return (
    value !== null &&
    typeof value === 'object' &&
    'width' in value &&
    'height' in value &&
    'widthResets' in value &&
    typeof (value as { width?: unknown }).width === 'number' &&
    typeof (value as { height?: unknown }).height === 'number'
  );
}

function createHtml5SpyCtx(recordOps = false, ownerCanvas?: Html5CanvasStub): Html5SpyCtxHandle {
  const counts = {
    stroke: 0,
    fill: 0,
    fillRect: 0,
    clearRect: 0,
    clip: 0,
    save: 0,
    restore: 0,
    drawImage: 0,
    drawImageInvalidStateErrors: 0,
    radialGrad: 0,
    linearGrad: 0,
    fullCanvasFillRects: 0,
  };
  const ops: DrawOp[] = [];
  const drawImages: DrawImageRecord[] = [];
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
      pushOp('clearRect', [
        Math.round((x + tx) * 100),
        Math.round((y + ty) * 100),
        Math.round(w * 100),
        Math.round(h * 100),
      ]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      counts.fillRect += 1;
      if (
        ownerCanvas !== undefined &&
        ownerCanvas.width > 0 &&
        ownerCanvas.height > 0 &&
        x === 0 &&
        y === 0 &&
        w >= ownerCanvas.width &&
        h >= ownerCanvas.height
      ) {
        counts.fullCanvasFillRects += 1;
      }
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
    drawImage(img: unknown, dx: number, dy: number, dw?: number, dh?: number) {
      counts.drawImage += 1;
      // HTML5 Canvas2D spec: drawing a canvas whose width or height is 0 throws InvalidStateError.
      if (isCanvasStub(img) && (img.width === 0 || img.height === 0)) {
        counts.drawImageInvalidStateErrors += 1;
        throw new DOMException(
          'The image argument is a canvas element with a width or height of 0.',
          'InvalidStateError',
        );
      }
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
      counts.drawImageInvalidStateErrors = 0;
      counts.radialGrad = 0;
      counts.linearGrad = 0;
      counts.fullCanvasFillRects = 0;
      ops.length = 0;
      drawImages.length = 0;
    },
  };
}

interface Html5DomHandle {
  readonly createdCanvases: Html5CanvasStub[];
  readonly restore: () => void;
}

function installHtml5SpecDom(recordOps = false): Html5DomHandle {
  const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const createdCanvases: Html5CanvasStub[] = [];

  const createCanvas = (): Html5CanvasStub => {
    // HTML5 default canvas dimensions before assignment are 300x150.
    let _w = 300;
    let _h = 150;
    let handle: Html5SpyCtxHandle | null = null;
    const canvas: Html5CanvasStub = {
      get width() {
        return _w;
      },
      set width(v: number) {
        // HTML5 unsigned long setter: truncates to uint32 and always resets backing store.
        _w = (Number.isFinite(v) ? Math.trunc(v) : 0) >>> 0;
        canvas.widthResets += 1;
        if (_w > canvas.maxWidth) canvas.maxWidth = _w;
      },
      get height() {
        return _h;
      },
      set height(v: number) {
        _h = (Number.isFinite(v) ? Math.trunc(v) : 0) >>> 0;
        canvas.heightResets += 1;
        if (_h > canvas.maxHeight) canvas.maxHeight = _h;
      },
      maxWidth: 0,
      maxHeight: 0,
      widthResets: 0,
      heightResets: 0,
      get ctxHandle(): Html5SpyCtxHandle {
        if (handle === null) {
          handle = createHtml5SpyCtx(recordOps, canvas);
        }
        return handle;
      },
      getContext(type: string) {
        if (type !== '2d') return null;
        return canvas.ctxHandle.ctx;
      },
    };
    handle = createHtml5SpyCtx(recordOps, canvas);
    createdCanvases.push(canvas);
    return canvas;
  };

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      createElement(tag: string) {
        if (tag === 'canvas') {
          return createCanvas();
        }
        return {};
      },
    },
  });

  return {
    createdCanvases,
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
// Synthetic Corridor Builder & Per-Tile Command Extractor
// =============================================================================

function buildCorridorView(floor: FloorNumber, px: number, py: number): DungeonRenderView {
  const width = 44;
  const height = 24;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inCorridor = y === 12 && x >= 3 && x <= width - 4;
      const inRoomA = x >= 8 && x <= 12 && y >= 10 && y <= 14;
      const inRoomB = x >= 18 && x <= 22 && y >= 10 && y <= 14;
      const inRoomC = x >= 28 && x <= 32 && y >= 10 && y <= 14;
      const walkable = inCorridor || inRoomA || inRoomB || inRoomC;
      const isCorridor = walkable && !inRoomA && !inRoomB && !inRoomC;

      const dist = Math.hypot(x - px, y - py);
      let fog: FogState = 'hidden';
      if (dist <= 5.5) {
        fog = 'visible';
      } else if (x <= px + 2 && x >= 2 && Math.abs(y - 12) <= 5) {
        fog = 'explored';
      }

      let marker: RoomMarker = 'none';
      if (walkable && x === 10 && y === 12) marker = 'entrance';
      else if (walkable && x === 20 && y === 12) marker = 'relic';
      else if (walkable && x === 30 && y === 12) marker = 'exit';

      const hasLantern = !walkable && y === 11 && x % 4 === 0;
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
  };
}

function wrapCellsWithReadCounter(view: DungeonRenderView): {
  readonly view: DungeonRenderView;
  readonly getCellIndexReads: () => number;
} {
  let indexReads = 0;
  const proxiedCells = new Proxy(view.cells, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        indexReads += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return {
    view: {
      ...view,
      cells: proxiedCells,
    },
    getCellIndexReads: () => indexReads,
  };
}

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
    const op = ops[i];
    if (op === undefined) continue;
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
      const arg0 = op.args[0];
      const arg1 = op.args[1];
      if (
        next !== undefined &&
        next.op === 'clip' &&
        afterClip?.op !== 'clearRect' &&
        arg0 !== undefined &&
        arg1 !== undefined
      ) {
        const tx = arg0 / 100;
        const ty = arg1 / 100;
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
      const parts = activeKey.split(',');
      const rx = Math.round((drawOriginX + Number(parts[0]) * tileSize) * 100);
      const ry = Math.round((drawOriginY + Number(parts[1]) * tileSize) * 100);
      let normalized = op.op;
      const a0 = op.args[0];
      const a1 = op.args[1];
      const a2 = op.args[2];
      const a3 = op.args[3];
      const a4 = op.args[4];
      if (op.op === 'scale') {
        normalized += `:${op.args.join(',')}`;
      } else if (
        op.op === 'qCurve' &&
        a0 !== undefined &&
        a1 !== undefined &&
        a2 !== undefined &&
        a3 !== undefined
      ) {
        normalized += `:${a0 - rx},${a1 - ry},${a2 - rx},${a3 - ry}`;
      } else if (
        op.op === 'arc' &&
        a0 !== undefined &&
        a1 !== undefined &&
        a2 !== undefined &&
        a3 !== undefined &&
        a4 !== undefined
      ) {
        normalized += `:${a0 - rx},${a1 - ry},${a2},${a3},${a4}`;
      } else if (a0 !== undefined && a1 !== undefined) {
        normalized += `:${a0 - rx},${a1 - ry}`;
        if (a2 !== undefined && a3 !== undefined) {
          normalized += `,${a2},${a3}`;
        }
      }
      if (op.style !== undefined) {
        normalized += `@${op.style}`;
      }
      const bucket = byTile.get(activeKey);
      if (bucket !== undefined) {
        bucket.push(normalized);
      }
    }
  }
  return byTile;
}

let activeDom: Html5DomHandle | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// [R98-2][P1] Integerized Fractional Viewport Offscreen Cache Dimensions
// =============================================================================

describe('[R98-2][P1] Fractional viewport integer offscreen backing & vignette safety', () => {
  it('reuses integerized staticCanvas & vignette across 10 steps on fractional 800.5x600.5 viewport with canDeferSignatureToPatch, 0 full rebuilds, and bit-identical per-tile parity', () => {
    const vpW = 800.5;
    const vpH = 600.5;
    const tileSize = 48;
    const pad = tileSize * 2;
    const expectedStaticW = Math.max(1, Math.ceil(vpW + pad * 2)); // 993
    const expectedStaticH = Math.max(1, Math.ceil(vpH + pad * 2)); // 793
    const expectedVigW = Math.max(1, Math.ceil(vpW)); // 801
    const expectedVigH = Math.max(1, Math.ceil(vpH)); // 601

    activeDom = installHtml5SpecDom(true);
    const stage = createHtml5SpyCtx(true);

    const startX = 10;
    const py = 12;
    const v0 = buildCorridorView(1, startX, py);
    drawDungeonViewport(stage.ctx, v0, vpW, vpH, 0.1);
    expect(stage.getSaveDepth()).toBe(0);
    expect(stage.counts.drawImageInvalidStateErrors).toBe(0);

    // Locate static & vignette canvases by size band so RED runs the full 10-step loop and observes widthResets/fullRedraws too.
    const staticCanvas = activeDom.createdCanvases.find(
      (c) => c.maxWidth > vpW && c.maxHeight > vpH,
    );
    const vignetteCanvas = activeDom.createdCanvases.find(
      (c) => c !== staticCanvas && c.maxWidth >= Math.floor(vpW) && c.maxHeight >= Math.floor(vpH),
    );
    expect(staticCanvas, 'staticCanvas should be allocated').toBeDefined();
    expect(vignetteCanvas, 'vignetteCanvas should be allocated').toBeDefined();
    if (staticCanvas === undefined || vignetteCanvas === undefined) {
      return;
    }

    let currentDrawOriginX = Math.round(vpW * 0.5 - (startX + 0.5) * tileSize) + pad;
    const currentDrawOriginY = Math.round(vpH * 0.5 - (py + 0.5) * tileSize) + pad;
    let compositeByTile = bucketStaticOpsByTile(
      staticCanvas.ctxHandle.ops,
      currentDrawOriginX,
      currentDrawOriginY,
      tileSize,
    );

    let fullRedraws = 0;
    let totalSelfBlits = 0;
    let maxStepCellReads = 0;
    let minStaticCoverageX = Infinity;
    let minStaticCoverageY = Infinity;
    let lastView = v0;

    for (let step = 1; step <= 10; step += 1) {
      const nextRaw = buildCorridorView(1, startX + step, py);
      lastView = nextRaw;
      const proxied = wrapCellsWithReadCounter(nextRaw);

      staticCanvas.ctxHandle.reset();
      vignetteCanvas.ctxHandle.reset();
      stage.reset();

      drawDungeonViewport(stage.ctx, proxied.view, vpW, vpH, 0.1 + step * 0.12);

      expect(stage.getSaveDepth()).toBe(0);
      expect(staticCanvas.ctxHandle.getSaveDepth()).toBe(0);
      expect(stage.counts.drawImageInvalidStateErrors).toBe(0);

      const stepReads = proxied.getCellIndexReads();
      if (stepReads > maxStepCellReads) {
        maxStepCellReads = stepReads;
      }

      const staticBlit = stage.drawImages.find((d) => d.img === staticCanvas);
      expect(staticBlit).toBeDefined();
      if (staticBlit !== undefined) {
        expect(staticBlit.dx).toBeLessThanOrEqual(0);
        expect(staticBlit.dy).toBeLessThanOrEqual(0);
        minStaticCoverageX = Math.min(minStaticCoverageX, staticBlit.dx + staticCanvas.width);
        minStaticCoverageY = Math.min(minStaticCoverageY, staticBlit.dy + staticCanvas.height);
      }

      // Vignette must hit cache cleanly with 0 redraws.
      expect(vignetteCanvas.ctxHandle.counts.radialGrad).toBe(0);
      expect(vignetteCanvas.ctxHandle.counts.fillRect).toBe(0);
      expect(stage.drawImages.some((d) => d.img === vignetteCanvas)).toBe(true);

      // Track full static redraws vs incremental self-blits.
      if (staticCanvas.ctxHandle.counts.fullCanvasFillRects > 0) {
        fullRedraws += 1;
      }
      const selfBlit = staticCanvas.ctxHandle.drawImages.find((d) => d.img === staticCanvas);
      if (selfBlit !== undefined) {
        totalSelfBlits += 1;
        const shiftX = selfBlit.dx;
        const shiftY = selfBlit.dy;
        currentDrawOriginX += shiftX;
        const validX0 = shiftX > 0 ? shiftX : 0;
        const validX1 = shiftX < 0 ? expectedStaticW + shiftX : expectedStaticW;
        const validY0 = shiftY > 0 ? shiftY : 0;
        const validY1 = shiftY < 0 ? expectedStaticH + shiftY : expectedStaticH;
        const surviving = new Map<string, string[]>();
        for (const [key, cmds] of compositeByTile.entries()) {
          const parts = key.split(',');
          const gx = Number(parts[0]);
          const gy = Number(parts[1]);
          const tx = currentDrawOriginX + gx * tileSize;
          const ty = currentDrawOriginY + gy * tileSize;
          if (tx >= validX0 && tx + tileSize <= validX1 && ty >= validY0 && ty + tileSize <= validY1) {
            surviving.set(key, cmds);
          }
        }
        compositeByTile = surviving;
      }

      const patchBuckets = bucketStaticOpsByTile(
        staticCanvas.ctxHandle.ops,
        currentDrawOriginX,
        currentDrawOriginY,
        tileSize,
      );
      for (const [key, cmds] of patchBuckets.entries()) {
        compositeByTile.set(key, cmds);
      }
    }

    // Core R98-2 assertions: 1 initial allocation only, 0 full rebuilds, 1-pass deferred signature across all 10 steps!
    expect(staticCanvas.widthResets, 'staticCanvas widthResets across cold + 10 steps').toBe(1);
    expect(staticCanvas.heightResets, 'staticCanvas heightResets across cold + 10 steps').toBe(1);
    expect(fullRedraws, 'full static rebuilds across 10 steps').toBe(0);
    expect(
      maxStepCellReads,
      'canDeferSignatureToPatch must scan cells exactly once per step (not 2x)',
    ).toBe(v0.cells.length);
    expect(totalSelfBlits).toBeGreaterThanOrEqual(1);
    expect(staticCanvas.width).toBe(expectedStaticW);
    expect(staticCanvas.height).toBe(expectedStaticH);
    expect(minStaticCoverageX).toBeGreaterThanOrEqual(vpW);
    expect(minStaticCoverageY).toBeGreaterThanOrEqual(vpH);
    expect(vignetteCanvas.width).toBe(expectedVigW);
    expect(vignetteCanvas.height).toBe(expectedVigH);
    expect(vignetteCanvas.widthResets).toBe(1);
    expect(vignetteCanvas.heightResets).toBe(1);

    // Floor swap at 800.5x600.5 must reuse vignetteCanvas with 0 additional width/height resets!
    vignetteCanvas.ctxHandle.reset();
    drawDungeonViewport(stage.ctx, buildCorridorView(2, startX + 10, py), vpW, vpH, 2.0);
    expect(vignetteCanvas.widthResets).toBe(1);
    expect(vignetteCanvas.heightResets).toBe(1);
    expect(vignetteCanvas.ctxHandle.counts.clearRect).toBe(1);
    expect(vignetteCanvas.ctxHandle.counts.radialGrad).toBe(1);

    // Smooth-glide fractional camera on the same 800.5x600.5 viewport must also never reset staticCanvas!
    const glideView = buildCorridorView(2, startX + 10, py);
    drawDungeonViewport(stage.ctx, glideView, vpW, vpH, 2.1, { cameraX: startX + 10, cameraY: py });
    const resetsBeforeGlide = staticCanvas.widthResets;
    for (let g = 1; g <= 16; g += 1) {
      staticCanvas.ctxHandle.reset();
      stage.reset();
      drawDungeonViewport(stage.ctx, glideView, vpW, vpH, 2.1 + g * 0.04, {
        cameraX: startX + 10 + g * 0.25,
        cameraY: py,
      });
      expect(stage.getSaveDepth()).toBe(0);
      expect(stage.counts.drawImageInvalidStateErrors).toBe(0);
      expect(staticCanvas.ctxHandle.counts.fullCanvasFillRects).toBe(0);
      const glideBlit = stage.drawImages.find((d) => d.img === staticCanvas);
      expect(glideBlit).toBeDefined();
      if (glideBlit !== undefined) {
        expect(glideBlit.dx).toBeLessThanOrEqual(0);
        expect(glideBlit.dy).toBeLessThanOrEqual(0);
        expect(glideBlit.dx + staticCanvas.width).toBeGreaterThanOrEqual(vpW);
        expect(glideBlit.dy + staticCanvas.height).toBeGreaterThanOrEqual(vpH);
      }
    }
    expect(staticCanvas.widthResets).toBe(resetsBeforeGlide);
    expect(staticCanvas.heightResets).toBe(1);

    // Per-tile parity: compare step-10 incrementally-patched tiles against a cold fresh render.
    disposeTileCaches();
    activeDom.restore();
    activeDom = installHtml5SpecDom(true);
    const coldStage = createHtml5SpyCtx(true);
    drawDungeonViewport(coldStage.ctx, lastView, vpW, vpH, 1.3);
    const coldStatic = activeDom.createdCanvases.find(
      (c) => c.maxWidth === expectedStaticW && c.maxHeight === expectedStaticH,
    );
    expect(coldStatic).toBeDefined();
    if (coldStatic === undefined) {
      return;
    }
    const coldOriginX = Math.round(vpW * 0.5 - (lastView.playerX + 0.5) * tileSize);
    const coldOriginY = Math.round(vpH * 0.5 - (lastView.playerY + 0.5) * tileSize);
    const coldDrawOriginX = coldOriginX + pad;
    const coldDrawOriginY = coldOriginY + pad;
    const coldByTile = bucketStaticOpsByTile(
      coldStatic.ctxHandle.ops,
      coldDrawOriginX,
      coldDrawOriginY,
      tileSize,
    );

    let comparedVisibleTiles = 0;
    for (const cell of lastView.cells) {
      if (cell.fog === 'hidden') continue;
      const vx = coldOriginX + cell.x * tileSize;
      const vy = coldOriginY + cell.y * tileSize;
      if (vx + tileSize <= 0 || vx >= vpW || vy + tileSize <= 0 || vy >= vpH) continue;
      const key = `${cell.x},${cell.y}`;
      expect(
        compositeByTile.get(key),
        `fractional viewport tile (${key}) incremental draw commands must match cold render`,
      ).toEqual(coldByTile.get(key));
      comparedVisibleTiles += 1;
    }
    expect(comparedVisibleTiles).toBeGreaterThan(20);
  });

  it('clamps sub-pixel viewports (0.5x0.5, 0.25x600.5, 800.5x0.25) to >= 1x1 offscreen backings with 0 InvalidStateError throws and clean cache reuse', () => {
    const cases: readonly { readonly w: number; readonly h: number }[] = [
      { w: 0.5, h: 0.5 },
      { w: 0.25, h: 600.5 },
      { w: 800.5, h: 0.25 },
    ];

    for (const { w, h } of cases) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
      }
      activeDom = installHtml5SpecDom(false);
      const stage = createHtml5SpyCtx(false);

      const expectedVigW = Math.max(1, Math.ceil(w));
      const expectedVigH = Math.max(1, Math.ceil(h));
      const pad = 48 * 2;
      const expectedStaticW = Math.max(1, Math.ceil(w + pad * 2));
      const expectedStaticH = Math.max(1, Math.ceil(h + pad * 2));

      const view1 = buildCorridorView(1, 10, 12);
      expect(
        () => drawDungeonViewport(stage.ctx, view1, w, h, 0.1),
        `viewport ${w}x${h} frame 1 must not throw`,
      ).not.toThrow();

      expect(stage.getSaveDepth(), `viewport ${w}x${h} saveDepth`).toBe(0);
      expect(
        stage.counts.drawImageInvalidStateErrors,
        `viewport ${w}x${h} must have 0 InvalidStateError drawImage throws`,
      ).toBe(0);
      // Direct fallback radial gradient for vignette must NOT run when offscreen vignette succeeded.
      expect(
        stage.counts.radialGrad,
        `viewport ${w}x${h} must use cached offscreen vignette instead of direct fallback`,
      ).toBe(0);

      const vignetteCanvas = activeDom.createdCanvases.find(
        (c) => c.width === expectedVigW && c.height === expectedVigH,
      );
      const staticCanvas = activeDom.createdCanvases.find(
        (c) => c.width === expectedStaticW && c.height === expectedStaticH,
      );
      expect(vignetteCanvas, `viewport ${w}x${h} vignette canvas ${expectedVigW}x${expectedVigH}`).toBeDefined();
      expect(staticCanvas, `viewport ${w}x${h} static canvas ${expectedStaticW}x${expectedStaticH}`).toBeDefined();
      if (vignetteCanvas === undefined || staticCanvas === undefined) {
        return;
      }

      expect(vignetteCanvas.width).toBeGreaterThanOrEqual(1);
      expect(vignetteCanvas.height).toBeGreaterThanOrEqual(1);
      expect(vignetteCanvas.widthResets).toBe(1);
      expect(vignetteCanvas.heightResets).toBe(1);
      expect(staticCanvas.widthResets).toBe(1);
      expect(staticCanvas.heightResets).toBe(1);

      // Frame 2 (same ref): both static & vignette must hit cache with 0 resizes, 0 redraws, 0 InvalidStateErrors.
      stage.reset();
      vignetteCanvas.ctxHandle.reset();
      staticCanvas.ctxHandle.reset();
      drawDungeonViewport(stage.ctx, view1, w, h, 0.2);

      expect(stage.getSaveDepth()).toBe(0);
      expect(stage.counts.drawImageInvalidStateErrors).toBe(0);
      expect(stage.counts.radialGrad).toBe(0);
      expect(stage.drawImages.some((d) => d.img === vignetteCanvas)).toBe(true);
      expect(stage.drawImages.some((d) => d.img === staticCanvas)).toBe(true);
      expect(vignetteCanvas.widthResets).toBe(1);
      expect(vignetteCanvas.heightResets).toBe(1);
      expect(vignetteCanvas.ctxHandle.counts.radialGrad).toBe(0);
      expect(staticCanvas.widthResets).toBe(1);
      expect(staticCanvas.heightResets).toBe(1);

      // Frame 3 (step): incremental patch with 0 staticCanvas resizes and 0 vignette resizes.
      stage.reset();
      vignetteCanvas.ctxHandle.reset();
      staticCanvas.ctxHandle.reset();
      drawDungeonViewport(stage.ctx, buildCorridorView(1, 11, 12), w, h, 0.3);

      expect(stage.getSaveDepth()).toBe(0);
      expect(stage.counts.drawImageInvalidStateErrors).toBe(0);
      expect(staticCanvas.widthResets).toBe(1);
      expect(staticCanvas.heightResets).toBe(1);
      expect(staticCanvas.ctxHandle.counts.fullCanvasFillRects).toBe(0);
      expect(vignetteCanvas.widthResets).toBe(1);
      expect(vignetteCanvas.heightResets).toBe(1);

      // Preserve backing across floor release -> must keep & reuse both canvases with 0 new allocations.
      const canvasesBeforeRelease = activeDom.createdCanvases.length;
      releaseTileFloorCache({ preserveCanvasBacking: true, keepVignetteFloor: 1 });
      expect(vignetteCanvas.width).toBe(expectedVigW);
      expect(vignetteCanvas.height).toBe(expectedVigH);
      expect(staticCanvas.width).toBe(expectedStaticW);
      expect(staticCanvas.height).toBe(expectedStaticH);

      stage.reset();
      vignetteCanvas.ctxHandle.reset();
      drawDungeonViewport(stage.ctx, view1, w, h, 0.4);
      expect(activeDom.createdCanvases.length).toBe(canvasesBeforeRelease);
      expect(stage.counts.drawImageInvalidStateErrors).toBe(0);
      expect(vignetteCanvas.widthResets).toBe(1);
      expect(vignetteCanvas.heightResets).toBe(1);
      expect(vignetteCanvas.ctxHandle.counts.radialGrad).toBe(0);
      expect(staticCanvas.widthResets).toBe(1);
      expect(staticCanvas.heightResets).toBe(1);

      // Early-return empty dungeon path on sub-pixel viewport must also use 1x1+ vignette safely.
      stage.reset();
      const emptyDungeon: DungeonRenderView = {
        floor: 1,
        width: 0,
        height: 0,
        playerX: 0,
        playerY: 0,
        cells: [],
      };
      drawDungeonViewport(stage.ctx, emptyDungeon, w, h, 0.5);
      expect(stage.getSaveDepth()).toBe(0);
      expect(stage.counts.drawImageInvalidStateErrors).toBe(0);
      expect(stage.drawImages.some((d) => d.img === vignetteCanvas)).toBe(true);
    }
  });

  it('preserves 100% exact cache dimensions and zero-resize incremental reuse for integer viewports (800x600 and 1280x720)', () => {
    const viewports: readonly { readonly w: number; readonly h: number }[] = [
      { w: 800, h: 600 },
      { w: 1280, h: 720 },
    ];

    for (const { w, h } of viewports) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
      }
      activeDom = installHtml5SpecDom(false);
      const stage = createHtml5SpyCtx(false);

      const v0 = buildCorridorView(1, 10, 12);
      const pad = 48 * 2;
      const expectedStaticW = w + pad * 2;
      const expectedStaticH = h + pad * 2;

      drawDungeonViewport(stage.ctx, v0, w, h, 0.1);
      expect(stage.getSaveDepth()).toBe(0);
      expect(stage.counts.drawImageInvalidStateErrors).toBe(0);

      const staticCanvas = activeDom.createdCanvases.find(
        (c) => c.width === expectedStaticW && c.height === expectedStaticH,
      );
      const vignetteCanvas = activeDom.createdCanvases.find(
        (c) => c.width === w && c.height === h,
      );
      expect(staticCanvas).toBeDefined();
      expect(vignetteCanvas).toBeDefined();
      if (staticCanvas === undefined || vignetteCanvas === undefined) {
        return;
      }

      expect(staticCanvas.width).toBe(expectedStaticW);
      expect(staticCanvas.height).toBe(expectedStaticH);
      expect(vignetteCanvas.width).toBe(w);
      expect(vignetteCanvas.height).toBe(h);
      expect(staticCanvas.widthResets).toBe(1);
      expect(staticCanvas.heightResets).toBe(1);
      expect(vignetteCanvas.widthResets).toBe(1);
      expect(vignetteCanvas.heightResets).toBe(1);

      for (let step = 1; step <= 4; step += 1) {
        staticCanvas.ctxHandle.reset();
        vignetteCanvas.ctxHandle.reset();
        stage.reset();
        drawDungeonViewport(stage.ctx, buildCorridorView(1, 10 + step, 12), w, h, 0.1 + step * 0.1);
        expect(stage.getSaveDepth()).toBe(0);
        expect(stage.counts.drawImageInvalidStateErrors).toBe(0);
        expect(staticCanvas.ctxHandle.counts.fullCanvasFillRects).toBe(0);
        expect(vignetteCanvas.ctxHandle.counts.radialGrad).toBe(0);
      }

      expect(staticCanvas.widthResets).toBe(1);
      expect(staticCanvas.heightResets).toBe(1);
      expect(vignetteCanvas.widthResets).toBe(1);
      expect(vignetteCanvas.heightResets).toBe(1);
    }
  });
});
