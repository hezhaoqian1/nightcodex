import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { withAlpha } from '../src/render/palette';
import {
  SEAL_COURT_VERDIGRIS_PATINA,
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
  disposeTileCaches,
  drawDungeonViewport,
  drawStaticDungeonPass,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];

const DRY_STATIC_FLOOR_MARKERS: readonly Exclude<RoomMarker, 'none' | 'exit' | 'boss'>[] = [
  'altar',
  'vault',
  'sanctuary',
  'relic',
  'elite',
  'secret',
  'trap',
  'encounter',
  'entrance',
];

const ALL_ACTIVE_FLOOR_MARKERS: readonly Exclude<RoomMarker, 'none'>[] = [
  ...DRY_STATIC_FLOOR_MARKERS,
  'exit',
  'boss',
];

const PEDESTAL_MARKERS: ReadonlySet<RoomMarker> = new Set<RoomMarker>([
  'relic',
  'sanctuary',
  'vault',
  'altar',
  'elite',
  'secret',
  'exit',
]);

type HostileGlobalAlphaMode =
  | 'readonly-getter'
  | 'throwing-getter-and-setter'
  | 'throwing-setter-only';

interface ClipRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedArc {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
}

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface PathBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface RecordedOp {
  readonly index: number;
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect' | 'drawImage';
  readonly style: string;
  readonly alpha: number;
  readonly lineDash: readonly number[];
  readonly clip: ClipRect | null;
  readonly rect: RecordedRect | null;
  readonly arcs: readonly RecordedArc[];
  readonly bounds: PathBounds | null;
}

interface ThrowOnOpSpec {
  readonly op: 'fill' | 'stroke' | 'fillRect';
  readonly matchAlpha?: (alpha: number) => boolean;
}

interface RecorderOptions {
  readonly initialAlpha?: number;
  readonly initialLineDash?: readonly number[];
  readonly nonSnapshottingSaveRestore?: boolean;
  readonly hostileMode?: HostileGlobalAlphaMode;
  readonly throwSpec?: ThrowOnOpSpec;
}

interface OrderedRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly getSaveDepth: () => number;
  readonly getSaveCount: () => number;
  readonly getRestoreCount: () => number;
  readonly getRawAlpha: () => number;
  readonly getLineDash: () => readonly number[];
  readonly getAlphaAtThrow: () => number | null;
  readonly getSetterThrowsAfterDrawError: () => number;
  readonly reset: () => void;
}

function createOrderedRecorder(options: RecorderOptions = {}): OrderedRecorder {
  const ops: RecordedOp[] = [];
  const initialAlpha = options.initialAlpha ?? 1;
  const nonSnapshotting = options.nonSnapshottingSaveRestore ?? false;
  const hostileMode = options.hostileMode;
  const throwSpec = options.throwSpec;

  let globalAlpha = initialAlpha;
  let attemptedAlpha = initialAlpha;
  let alphaAtThrow: number | null = null;
  let drawErrorThrown = false;
  let setterThrowsAfterDrawError = 0;

  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let lineDash: number[] = options.initialLineDash !== undefined ? [...options.initialLineDash] : [];
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let activeClip: ClipRect | null = null;
  let saveDepth = 0;
  let saveCount = 0;
  let restoreCount = 0;

  let pendingRects: RecordedRect[] = [];
  let pendingArcs: RecordedArc[] = [];
  let pendingBounds: PathBounds | null = null;
  const expandBounds = (px: number, py: number): void => {
    if (!Number.isFinite(px) || !Number.isFinite(py)) return;
    if (pendingBounds === null) {
      pendingBounds = { minX: px, maxX: px, minY: py, maxY: py };
    } else {
      pendingBounds = {
        minX: Math.min(pendingBounds.minX, px),
        maxX: Math.max(pendingBounds.maxX, px),
        minY: Math.min(pendingBounds.minY, py),
        maxY: Math.max(pendingBounds.maxY, py),
      };
    }
  };

  interface StackFrame {
    readonly globalAlpha: number;
    readonly fillStyle: string;
    readonly strokeStyle: string;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly lineDash: number[];
    readonly tx: number;
    readonly ty: number;
    readonly sx: number;
    readonly sy: number;
    readonly activeClip: ClipRect | null;
  }
  const stack: StackFrame[] = [];

  const fmtStyle = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (v !== null && typeof v === 'object' && '__gradKey' in v) {
      return String((v as { readonly __gradKey: string }).__gradKey);
    }
    return 'obj';
  };

  const maybeThrow = (op: 'fill' | 'stroke' | 'fillRect'): void => {
    if (throwSpec === undefined || throwSpec.op !== op) {
      return;
    }
    const activeAlpha = hostileMode !== undefined ? attemptedAlpha : globalAlpha;
    if (throwSpec.matchAlpha === undefined || throwSpec.matchAlpha(activeAlpha)) {
      alphaAtThrow = activeAlpha;
      drawErrorThrown = true;
      throw new Error(`simulated ${op} failure`);
    }
  };

  const raw: Record<string, unknown> = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = fmtStyle(v);
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = fmtStyle(v);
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
    miterLimit: 10,
    globalCompositeOperation: 'source-over',
    save(): void {
      saveDepth += 1;
      saveCount += 1;
      stack.push({
        globalAlpha,
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        lineDash: [...lineDash],
        tx,
        ty,
        sx,
        sy,
        activeClip,
      });
    },
    restore(): void {
      saveDepth -= 1;
      restoreCount += 1;
      const snap = stack.pop();
      if (snap !== undefined) {
        if (!nonSnapshotting) {
          globalAlpha = snap.globalAlpha;
          attemptedAlpha = snap.globalAlpha;
        }
        fillStyle = snap.fillStyle;
        strokeStyle = snap.strokeStyle;
        lineWidth = snap.lineWidth;
        lineCap = snap.lineCap;
        lineJoin = snap.lineJoin;
        lineDash = snap.lineDash;
        tx = snap.tx;
        ty = snap.ty;
        sx = snap.sx;
        sy = snap.sy;
        activeClip = snap.activeClip;
      }
    },
    translate(dx: number, dy: number): void {
      tx += dx * sx;
      ty += dy * sy;
    },
    scale(nsx: number, nsy: number): void {
      sx *= nsx;
      sy *= nsy;
    },
    rotate(): void {
      // no-op
    },
    setLineDash(segments: number[]): void {
      lineDash = Array.isArray(segments) ? [...segments] : [];
    },
    beginPath(): void {
      pendingRects = [];
      pendingArcs = [];
      pendingBounds = null;
    },
    closePath(): void {
      // no-op
    },
    moveTo(x: number, y: number): void {
      expandBounds(tx + x * sx, ty + y * sy);
    },
    lineTo(x: number, y: number): void {
      expandBounds(tx + x * sx, ty + y * sy);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      expandBounds(tx + cpx * sx, ty + cpy * sy);
      expandBounds(tx + x * sx, ty + y * sy);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
      expandBounds(tx + cp1x * sx, ty + cp1y * sy);
      expandBounds(tx + cp2x * sx, ty + cp2y * sy);
      expandBounds(tx + x * sx, ty + y * sy);
    },
    rect(x: number, y: number, w: number, h: number): void {
      const rx = tx + x * sx;
      const ry = ty + y * sy;
      const rw = w * sx;
      const rh = h * sy;
      pendingRects.push({ x: rx, y: ry, w: rw, h: rh });
      expandBounds(rx, ry);
      expandBounds(rx + rw, ry + rh);
    },
    arc(cx: number, cy: number, r: number): void {
      const acx = tx + cx * sx;
      const acy = ty + cy * sy;
      const ar = r * Math.abs(sx);
      pendingArcs.push({ cx: acx, cy: acy, r: ar });
      expandBounds(acx - ar, acy - ar);
      expandBounds(acx + ar, acy + ar);
    },
    ellipse(): void {
      // no-op
    },
    clip(): void {
      if (pendingRects.length === 1) {
        const only = pendingRects[0];
        if (only !== undefined) {
          activeClip = only;
        }
      } else if (pendingRects.length > 1) {
        activeClip = null;
      }
    },
    clearRect(): void {
      // no-op
    },
    fill(): void {
      maybeThrow('fill');
      ops.push({
        index: ops.length,
        op: 'fill',
        style: fillStyle,
        alpha: globalAlpha,
        lineDash: [...lineDash],
        clip: activeClip,
        rect: pendingRects[0] ?? null,
        arcs: [...pendingArcs],
        bounds: pendingBounds,
      });
    },
    stroke(): void {
      maybeThrow('stroke');
      ops.push({
        index: ops.length,
        op: 'stroke',
        style: strokeStyle,
        alpha: globalAlpha,
        lineDash: [...lineDash],
        clip: activeClip,
        rect: pendingRects[0] ?? null,
        arcs: [...pendingArcs],
        bounds: pendingBounds,
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      maybeThrow('fillRect');
      const rx = tx + x * sx;
      const ry = ty + y * sy;
      const rw = w * sx;
      const rh = h * sy;
      ops.push({
        index: ops.length,
        op: 'fillRect',
        style: fillStyle,
        alpha: globalAlpha,
        lineDash: [...lineDash],
        clip: activeClip,
        rect: { x: rx, y: ry, w: rw, h: rh },
        arcs: [],
        bounds: {
          minX: Math.min(rx, rx + rw),
          maxX: Math.max(rx, rx + rw),
          minY: Math.min(ry, ry + rh),
          maxY: Math.max(ry, ry + rh),
        },
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      const rx = tx + x * sx;
      const ry = ty + y * sy;
      const rw = w * sx;
      const rh = h * sy;
      ops.push({
        index: ops.length,
        op: 'strokeRect',
        style: strokeStyle,
        alpha: globalAlpha,
        lineDash: [...lineDash],
        clip: activeClip,
        rect: { x: rx, y: ry, w: rw, h: rh },
        arcs: [],
        bounds: {
          minX: Math.min(rx, rx + rw),
          maxX: Math.max(rx, rx + rw),
          minY: Math.min(ry, ry + rh),
          maxY: Math.max(ry, ry + rh),
        },
      });
    },
    drawImage(): void {
      ops.push({
        index: ops.length,
        op: 'drawImage',
        style: 'image',
        alpha: globalAlpha,
        lineDash: [...lineDash],
        clip: activeClip,
        rect: null,
        arcs: [],
        bounds: null,
      });
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      const stops: string[] = [];
      const grad = {
        __gradKey: `L(${x0.toFixed(1)},${y0.toFixed(1)},${x1.toFixed(1)},${y1.toFixed(1)})`,
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset}:${color}`);
          grad.__gradKey = `L(${x0.toFixed(1)},${y0.toFixed(1)},${x1.toFixed(1)},${y1.toFixed(1)}:${stops.join(',')})`;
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
        __gradKey: `R(${x0.toFixed(1)},${y0.toFixed(1)},${r0.toFixed(1)},${x1.toFixed(1)},${y1.toFixed(1)},${r1.toFixed(1)})`,
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset}:${color}`);
          grad.__gradKey = `R(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
  };

  if (hostileMode === 'readonly-getter') {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => initialAlpha,
    });
  } else if (hostileMode === 'throwing-getter-and-setter') {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => {
        throw new Error('simulated globalAlpha get failure');
      },
      set: (value: number) => {
        attemptedAlpha = value;
        if (drawErrorThrown) {
          setterThrowsAfterDrawError += 1;
        }
        throw new Error('simulated globalAlpha set failure');
      },
    });
  } else if (hostileMode === 'throwing-setter-only') {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => initialAlpha,
      set: (value: number) => {
        attemptedAlpha = value;
        if (drawErrorThrown) {
          setterThrowsAfterDrawError += 1;
        }
        throw new Error('simulated globalAlpha set failure');
      },
    });
  } else {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => globalAlpha,
      set: (value: number) => {
        globalAlpha = value;
        attemptedAlpha = value;
      },
    });
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    getSaveDepth: () => saveDepth,
    getSaveCount: () => saveCount,
    getRestoreCount: () => restoreCount,
    getRawAlpha: () => globalAlpha,
    getLineDash: () => lineDash,
    getAlphaAtThrow: () => alphaAtThrow,
    getSetterThrowsAfterDrawError: () => setterThrowsAfterDrawError,
    reset: () => {
      ops.length = 0;
    },
  };
}

interface CapturedOffscreenCanvas {
  readonly width: number;
  readonly height: number;
  readonly rec: OrderedRecorder;
}

interface SpyDomHandle {
  readonly canvases: readonly CapturedOffscreenCanvas[];
  readonly findStaticCanvas: (vpW?: number, vpH?: number) => CapturedOffscreenCanvas | undefined;
  readonly restore: () => void;
}

function installSpyDom(): SpyDomHandle {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases: CapturedOffscreenCanvas[] = [];

  const mockDoc = {
    createElement(tag: string): unknown {
      if (tag.toLowerCase() !== 'canvas') {
        return {};
      }
      const rec = createOrderedRecorder();
      let width = 0;
      let height = 0;
      const entry: CapturedOffscreenCanvas = {
        get width() {
          return width;
        },
        get height() {
          return height;
        },
        rec,
      };
      canvases.push(entry);
      return {
        get width() {
          return width;
        },
        set width(v: number) {
          width = v;
        },
        get height() {
          return height;
        },
        set height(v: number) {
          height = v;
        },
        getContext(kind: string): CanvasRenderingContext2D | null {
          return kind === '2d' ? rec.ctx : null;
        },
      };
    },
  };

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: mockDoc,
  });

  return {
    canvases,
    findStaticCanvas: (vpW = VIEWPORT.width, vpH = VIEWPORT.height) =>
      canvases.find((c) => c.width > vpW && c.height > vpH),
    restore(): void {
      if (prevDescriptor !== undefined) {
        Object.defineProperty(globalThis, 'document', prevDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>).document;
      }
    },
  };
}

/**
 * Builds a 5x5 grid focused around room tile `(2, 2)`:
 * - `(2, 1)` = known wall (casts Pass 2 `northShadowH = 0.28 * ts` onto `(2, 2)`)
 * - `(1, 2)` = known wall (casts Pass 2 `westShadowW = 0.10 * ts` onto `(2, 2)`)
 * - `(3, 2)` = neighbor tile with configurable fog (`'hidden'` -> `abyssFeather + mistFeather`, `'explored'` -> `twilightFeather + mistFeather`)
 * - `(2, 3)` = room floor neighbor
 * - `(2, 2)` = target walkable room tile with configurable `fog`, `marker`, `hasLantern`
 */
function buildShadowedSealGrid(opts: {
  readonly targetFog: FogState;
  readonly targetMarker: RoomMarker;
  readonly targetHasLantern?: boolean;
  readonly eastFog?: FogState;
  readonly wallMarkerAtNorth?: RoomMarker;
}): {
  readonly width: number;
  readonly height: number;
  readonly cells: DungeonRenderCell[];
} {
  const width = 5;
  const height = 5;
  const eastFog = opts.eastFog ?? 'hidden';
  const wallFog: FogState = opts.targetFog === 'explored' ? 'explored' : 'visible';
  const cells: DungeonRenderCell[] = [];

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x === 2 && y === 2) {
        cells.push({
          x,
          y,
          walkable: true,
          fog: opts.targetFog,
          marker: opts.targetMarker,
          hasLantern: opts.targetHasLantern ?? false,
          isCorridor: false,
        });
      } else if (x === 2 && y === 1) {
        cells.push({
          x,
          y,
          walkable: false,
          fog: wallFog,
          marker: opts.wallMarkerAtNorth ?? 'none',
          hasLantern: false,
        });
      } else if (x === 1 && y === 2) {
        cells.push({
          x,
          y,
          walkable: false,
          fog: wallFog,
          marker: 'none',
          hasLantern: false,
        });
      } else if (x === 3 && y === 2) {
        cells.push({
          x,
          y,
          walkable: true,
          fog: eastFog,
          marker: 'none',
          hasLantern: false,
          isCorridor: false,
        });
      } else if (x === 2 && y === 3) {
        cells.push({
          x,
          y,
          walkable: true,
          fog: opts.targetFog === 'hidden' ? 'visible' : opts.targetFog,
          marker: 'none',
          hasLantern: false,
          isCorridor: false,
        });
      } else {
        cells.push({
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

  return { width, height, cells };
}

function isRectNear(
  rect: RecordedRect | null,
  x: number,
  y: number,
  w: number,
  h: number,
  tol = 1e-3,
): boolean {
  if (rect === null) return false;
  return (
    Math.abs(rect.x - x) <= tol &&
    Math.abs(rect.y - y) <= tol &&
    Math.abs(rect.w - w) <= tol &&
    Math.abs(rect.h - h) <= tol
  );
}

function isClipOnTile(clip: ClipRect | null, tx: number, ty: number, tileSize: number): boolean {
  return isRectNear(clip, tx, ty, tileSize, tileSize, 1e-3);
}

function isPass2ShadowOrFeatherRectOnTile(
  op: RecordedOp,
  tx: number,
  ty: number,
  tileSize: number,
): boolean {
  if (op.op !== 'fillRect' || !op.style.startsWith('L(') || op.rect === null) {
    return false;
  }
  const northShadowH = tileSize * 0.28;
  const westShadowW = tileSize * 0.1;
  const abyssFeather = tileSize * 0.34;
  const twilightFeather = tileSize * 0.28;
  const mistFeather = tileSize * 0.14;

  return (
    isRectNear(op.rect, tx, ty, tileSize, northShadowH) ||
    isRectNear(op.rect, tx, ty, westShadowW, tileSize) ||
    isRectNear(op.rect, tx + tileSize - abyssFeather, ty, abyssFeather, tileSize) ||
    isRectNear(op.rect, tx + tileSize - twilightFeather, ty, twilightFeather, tileSize) ||
    isRectNear(op.rect, tx + tileSize - mistFeather, ty, mistFeather, tileSize)
  );
}

function isMedallionWellFill(
  op: RecordedOp,
  floor: FloorNumber,
  tx: number,
  ty: number,
  tileSize: number,
): boolean {
  const wellStyle = withAlpha(FLOOR_THEMES[floor].palette.abyssBg, 0.34);
  if (op.op !== 'fill' || op.style !== wellStyle) {
    return false;
  }
  const cx = tx + tileSize * 0.5;
  const cy = ty + tileSize * 0.5;
  const ringR = tileSize * 0.34;
  return op.arcs.some(
    (a) =>
      Math.abs(a.cx - cx) <= 1e-3 &&
      Math.abs(a.cy - cy) <= 1e-3 &&
      Math.abs(a.r - ringR) <= 1e-3,
  );
}

function isOuterGrooveStroke(
  op: RecordedOp,
  floor: FloorNumber,
  tx: number,
  ty: number,
  tileSize: number,
): boolean {
  const grooveStyle = withAlpha(FLOOR_THEMES[floor].palette.abyssBg, 0.72);
  if (op.op !== 'stroke' || op.style !== grooveStyle) {
    return false;
  }
  const cx = tx + tileSize * 0.5;
  const cy = ty + tileSize * 0.5;
  const ringR = tileSize * 0.34;
  return op.arcs.some(
    (a) =>
      Math.abs(a.cx - cx) <= 1e-3 &&
      Math.abs(a.cy - cy) <= 1e-3 &&
      Math.abs(a.r - ringR) <= 1e-3,
  );
}

function isBoundsInsideTile(
  bounds: PathBounds | null,
  tx: number,
  ty: number,
  tileSize: number,
): boolean {
  if (bounds === null) return false;
  return (
    bounds.minX >= tx - 1e-3 &&
    bounds.maxX <= tx + tileSize + 1e-3 &&
    bounds.minY >= ty - 1e-3 &&
    bounds.maxY <= ty + tileSize + 1e-3
  );
}

function isPedestalTrimOp(
  op: RecordedOp,
  floor: FloorNumber,
  tx: number,
  ty: number,
  tileSize: number,
): boolean {
  if (floor === 1) return false;
  const strongTrim = FLOOR_THEMES[floor].palette.wallTrimStrong;
  return (
    (op.op === 'stroke' || op.op === 'fill') &&
    op.style === strongTrim &&
    isBoundsInsideTile(op.bounds, tx, ty, tileSize)
  );
}

let activeDom: SpyDomHandle | null = null;

afterEach(() => {
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
  disposeTileCaches();
});

describe('[WORLD-AUD-7.3][P1] Static floor room seals deferred to Pass 2a above wall shadows & fog feathers', () => {
  it('1. visible dry static floor seals across 1F-5F paint strictly AFTER Pass 2 wall shadows & abyss/twilight/mist fog feathers (with pedestals & strict tile bounds)', () => {
    const tileSize = TILE_METRICS.size;
    const originX = 24;
    const originY = 32;
    const tx = originX + 2 * tileSize;
    const ty = originY + 2 * tileSize;

    for (const floor of ALL_FLOORS) {
      for (const marker of DRY_STATIC_FLOOR_MARKERS) {
        const grid = buildShadowedSealGrid({
          targetFog: 'visible',
          targetMarker: marker,
          eastFog: 'hidden',
        });
        const rec = createOrderedRecorder({ initialLineDash: [4, 3] });
        drawStaticDungeonPass(
          rec.ctx,
          grid.cells,
          grid.cells,
          grid.width,
          grid.height,
          null,
          originX,
          originY,
          tileSize,
          floor,
        );

        expect(rec.getSaveDepth(), `F${floor}/${marker}: saveDepth`).toBe(0);
        expect(rec.getLineDash(), `F${floor}/${marker}: caller dash restored`).toEqual([4, 3]);

        // Verify Pass 2 actually emitted northShadowH, westShadowW, abyssFeather, and mistFeather on (2,2)
        const shadowAndFeatherOps = rec.ops.filter((o) =>
          isPass2ShadowOrFeatherRectOnTile(o, tx, ty, tileSize),
        );
        expect(
          shadowAndFeatherOps.length,
          `F${floor}/${marker}: Pass 2 must emit northShadowH + westShadowW + abyssFeather + mistFeather`,
        ).toBe(4);
        const lastPass2Idx = Math.max(...shadowAndFeatherOps.map((o) => o.index));

        // Verify floor seal emitted medallion well & outer groove exactly ONCE and strictly AFTER Pass 2
        const wellOps = rec.ops.filter((o) => isMedallionWellFill(o, floor, tx, ty, tileSize));
        const grooveOps = rec.ops.filter((o) => isOuterGrooveStroke(o, floor, tx, ty, tileSize));
        expect(wellOps, `F${floor}/${marker}: medallion well drawn exactly once`).toHaveLength(1);
        expect(grooveOps, `F${floor}/${marker}: outer groove drawn exactly once`).toHaveLength(1);

        const wellOp = wellOps[0];
        const grooveOp = grooveOps[0];
        expect(wellOp).toBeDefined();
        expect(grooveOp).toBeDefined();
        if (wellOp !== undefined && grooveOp !== undefined) {
          expect(
            wellOp.index,
            `F${floor}/${marker}: medallion well (idx=${wellOp.index}) must paint strictly AFTER Pass 2 shadows/feathers (lastPass2Idx=${lastPass2Idx})`,
          ).toBeGreaterThan(lastPass2Idx);
          expect(
            grooveOp.index,
            `F${floor}/${marker}: outer groove (idx=${grooveOp.index}) must paint strictly AFTER Pass 2 shadows/feathers (lastPass2Idx=${lastPass2Idx})`,
          ).toBeGreaterThan(lastPass2Idx);
          expect(isBoundsInsideTile(wellOp.bounds, tx, ty, tileSize), `F${floor}/${marker}: medallion bounded in tile`).toBe(true);
          expect(isBoundsInsideTile(grooveOp.bounds, tx, ty, tileSize), `F${floor}/${marker}: groove bounded in tile`).toBe(true);
          expect(wellOp.alpha, `F${floor}/${marker}: visible seal full alpha`).toBeCloseTo(1, 5);
          expect(grooveOp.lineDash, `F${floor}/${marker}: solid dash inside Pass 2a floor seal`).toEqual([]);
        }

        // On Floors 2-5 for pedestal special markers, the pedestal itself MUST also paint strictly AFTER Pass 2
        if (floor >= 2 && PEDESTAL_MARKERS.has(marker)) {
          const pedestalOps = rec.ops.filter((o) => isPedestalTrimOp(o, floor, tx, ty, tileSize));
          expect(
            pedestalOps.length,
            `F${floor}/${marker}: pedestal must emit wallTrimStrong ops`,
          ).toBeGreaterThanOrEqual(1);
          const firstPedestalIdx = Math.min(...pedestalOps.map((o) => o.index));
          expect(
            firstPedestalIdx,
            `F${floor}/${marker}: pedestal (idx=${firstPedestalIdx}) must paint strictly AFTER Pass 2 shadows/feathers (lastPass2Idx=${lastPass2Idx})`,
          ).toBeGreaterThan(lastPass2Idx);
          if (wellOp !== undefined) {
            expect(
              firstPedestalIdx,
              `F${floor}/${marker}: pedestal must still frame beneath medallion well`,
            ).toBeLessThan(wellOp.index);
          }
        }
      }
    }

    // Also confirm visible tile bordering an explored neighbor (`twilightFeather` + `mistFeather`)
    const twilightGrid = buildShadowedSealGrid({
      targetFog: 'visible',
      targetMarker: 'altar',
      eastFog: 'explored',
    });
    const twilightRec = createOrderedRecorder();
    drawStaticDungeonPass(
      twilightRec.ctx,
      twilightGrid.cells,
      twilightGrid.cells,
      twilightGrid.width,
      twilightGrid.height,
      null,
      originX,
      originY,
      tileSize,
      3,
    );
    const twilightPass2 = twilightRec.ops.filter((o) =>
      isPass2ShadowOrFeatherRectOnTile(o, tx, ty, tileSize),
    );
    expect(twilightPass2.length).toBe(4);
    const lastTwilightPass2Idx = Math.max(...twilightPass2.map((o) => o.index));
    const twilightPedestals = twilightRec.ops.filter((o) => isPedestalTrimOp(o, 3, tx, ty, tileSize));
    const twilightWells = twilightRec.ops.filter((o) => isMedallionWellFill(o, 3, tx, ty, tileSize));
    expect(twilightPedestals.length).toBeGreaterThanOrEqual(1);
    expect(twilightWells).toHaveLength(1);
    expect(Math.min(...twilightPedestals.map((o) => o.index))).toBeGreaterThan(lastTwilightPass2Idx);
    expect(twilightWells[0]?.index ?? -1).toBeGreaterThan(lastTwilightPass2Idx);
  });

  it('2. explored floor seals (including explored exit & boss) across 1F-5F paint strictly AFTER Pass 2 shadows/feathers at 0.78 * baseAlpha while explored sconce stays in Pass 1 under fog veil', () => {
    const tileSize = TILE_METRICS.size;
    const originX = 16;
    const originY = 20;
    const tx = originX + 2 * tileSize;
    const ty = originY + 2 * tileSize;
    const callerAlpha = 0.85;
    const expectedExploredAlpha = callerAlpha * 0.78;

    for (const floor of ALL_FLOORS) {
      const p = FLOOR_THEMES[floor].palette;
      const exploredVeilStyle = withAlpha(p.abyssBg, 0.5);

      for (const marker of ALL_ACTIVE_FLOOR_MARKERS) {
        const hasLantern = marker === 'boss' || marker === 'altar';
        const grid = buildShadowedSealGrid({
          targetFog: 'explored',
          targetMarker: marker,
          targetHasLantern: hasLantern,
          eastFog: 'hidden',
        });
        const rec = createOrderedRecorder({ initialAlpha: callerAlpha });
        drawStaticDungeonPass(
          rec.ctx,
          grid.cells,
          grid.cells,
          grid.width,
          grid.height,
          null,
          originX,
          originY,
          tileSize,
          floor,
        );

        expect(rec.getSaveDepth(), `F${floor}/explored/${marker}: saveDepth`).toBe(0);
        expect(rec.getRawAlpha(), `F${floor}/explored/${marker}: callerAlpha restored`).toBeCloseTo(
          callerAlpha,
          6,
        );

        // Pass 1 explored fog veil on (2,2)
        const veilOps = rec.ops.filter(
          (o) =>
            o.op === 'fillRect' &&
            o.style === exploredVeilStyle &&
            isRectNear(o.rect, tx, ty, tileSize, tileSize),
        );
        expect(veilOps, `F${floor}/explored/${marker}: Pass 1 explored fog veil`).toHaveLength(1);
        const veilIdx = veilOps[0]?.index ?? -1;

        // Pass 2 shadows & fog feathers on (2,2) must paint AFTER Pass 1 fog veil
        const pass2Ops = rec.ops.filter((o) =>
          isPass2ShadowOrFeatherRectOnTile(o, tx, ty, tileSize),
        );
        expect(pass2Ops.length, `F${floor}/explored/${marker}: Pass 2 shadow/feather ops`).toBe(4);
        const firstPass2Idx = Math.min(...pass2Ops.map((o) => o.index));
        const lastPass2Idx = Math.max(...pass2Ops.map((o) => o.index));
        expect(firstPass2Idx).toBeGreaterThan(veilIdx);

        // Explored floor sconce (if hasLantern) stays in Pass 1 strictly BEFORE the explored fog veil
        // AND preserves the compact marked-tile corner anchor (0.905, 0.095) instead of unmarked (0.84, 0.16).
        if (hasLantern) {
          const sconceCoreOps = rec.ops.filter(
            (o) =>
              o.op === 'fill' &&
              o.style === p.lanternCoreMuted &&
              isClipOnTile(o.clip, tx, ty, tileSize),
          );
          expect(
            sconceCoreOps.length,
            `F${floor}/explored/${marker}: explored floor sconce emitted in Pass 1`,
          ).toBeGreaterThanOrEqual(1);
          expect(
            Math.max(...sconceCoreOps.map((o) => o.index)),
            `F${floor}/explored/${marker}: explored sconce must remain under Pass 1 fog veil`,
          ).toBeLessThan(veilIdx);
          const firstCoreArc = sconceCoreOps[0]?.arcs[0];
          expect(firstCoreArc).toBeDefined();
          if (firstCoreArc !== undefined) {
            expect(firstCoreArc.cx).toBeCloseTo(tx + tileSize * 0.905, 4);
            expect(firstCoreArc.cy).toBeCloseTo(ty + tileSize * 0.095, 4);
          }
        }

        // Pass 2a explored floor seal paints ONCE strictly AFTER Pass 2 shadows/feathers at 0.78 * callerAlpha
        const wellOps = rec.ops.filter((o) => isMedallionWellFill(o, floor, tx, ty, tileSize));
        const grooveOps = rec.ops.filter((o) => isOuterGrooveStroke(o, floor, tx, ty, tileSize));
        expect(wellOps, `F${floor}/explored/${marker}: medallion well drawn once`).toHaveLength(1);
        expect(grooveOps, `F${floor}/explored/${marker}: outer groove drawn once`).toHaveLength(1);

        const wellOp = wellOps[0];
        const grooveOp = grooveOps[0];
        expect(wellOp).toBeDefined();
        expect(grooveOp).toBeDefined();
        if (wellOp !== undefined && grooveOp !== undefined) {
          expect(
            wellOp.index,
            `F${floor}/explored/${marker}: well (idx=${wellOp.index}) must paint strictly AFTER Pass 2 (lastPass2Idx=${lastPass2Idx})`,
          ).toBeGreaterThan(lastPass2Idx);
          expect(
            grooveOp.index,
            `F${floor}/explored/${marker}: groove (idx=${grooveOp.index}) must paint strictly AFTER Pass 2 (lastPass2Idx=${lastPass2Idx})`,
          ).toBeGreaterThan(lastPass2Idx);
          expect(wellOp.alpha, `F${floor}/explored/${marker}: well alpha = 0.78 * callerAlpha`).toBeCloseTo(
            expectedExploredAlpha,
            5,
          );
          expect(
            grooveOp.alpha,
            `F${floor}/explored/${marker}: groove alpha = 0.78 * callerAlpha`,
          ).toBeCloseTo(expectedExploredAlpha, 5);
          expect(isBoundsInsideTile(wellOp.bounds, tx, ty, tileSize)).toBe(true);
          expect(isBoundsInsideTile(grooveOp.bounds, tx, ty, tileSize)).toBe(true);
        }

        // On 2F-5F pedestal markers (including explored 'exit'), pedestal also paints strictly AFTER Pass 2
        if (floor >= 2 && PEDESTAL_MARKERS.has(marker)) {
          const pedestalOps = rec.ops.filter((o) => isPedestalTrimOp(o, floor, tx, ty, tileSize));
          expect(pedestalOps.length).toBeGreaterThanOrEqual(1);
          expect(Math.min(...pedestalOps.map((o) => o.index))).toBeGreaterThan(lastPass2Idx);
        }
      }
    }
  });

  it('3. preserves dynamic visible exit/boss & 4F flooded deferral, hidden 0-op guard, static wall seal Z-order, and 4F dry-vs-flooded parity', () => {
    const tileSize = TILE_METRICS.size;
    const originX = 0;
    const originY = 0;
    const tx = 2 * tileSize;
    const ty = 2 * tileSize;

    // 3a. Visible 'exit' and 'boss' floor seals emit 0 seal ops in drawStaticDungeonPass (deferred to Dynamic Pass 2b)
    for (const marker of ['exit', 'boss'] as const) {
      const grid = buildShadowedSealGrid({ targetFog: 'visible', targetMarker: marker });
      const rec = createOrderedRecorder();
      drawStaticDungeonPass(
        rec.ctx,
        grid.cells,
        grid.cells,
        grid.width,
        grid.height,
        null,
        originX,
        originY,
        tileSize,
        4,
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(
        rec.ops.filter((o) => isMedallionWellFill(o, 4, tx, ty, tileSize)),
        `visible ${marker} must NOT paint floor seal in static pass`,
      ).toHaveLength(0);
    }

    // 3b. Hidden floor tiles with markers emit 0 seal ops
    for (const marker of ['altar', 'vault', 'exit', 'boss'] as const) {
      const grid = buildShadowedSealGrid({ targetFog: 'hidden', targetMarker: marker });
      const rec = createOrderedRecorder();
      drawStaticDungeonPass(
        rec.ctx,
        grid.cells,
        grid.cells,
        grid.width,
        grid.height,
        null,
        originX,
        originY,
        tileSize,
        3,
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ops.filter((o) => isMedallionWellFill(o, 3, tx, ty, tileSize))).toHaveLength(0);
    }

    // 3c. 4F flooded visible static floor seal is NOT drawn in drawStaticDungeonPass when corrodeTideMask marks it flooded,
    //     while explored flooded static floor seal IS drawn once in Pass 2a above shadows/feathers
    const floodedMask = new Array<boolean>(25).fill(false);
    floodedMask[2 * 5 + 2] = true;

    const visFloodGrid = buildShadowedSealGrid({ targetFog: 'visible', targetMarker: 'vault' });
    const visFloodRec = createOrderedRecorder();
    drawStaticDungeonPass(
      visFloodRec.ctx,
      visFloodGrid.cells,
      visFloodGrid.cells,
      visFloodGrid.width,
      visFloodGrid.height,
      null,
      originX,
      originY,
      tileSize,
      4,
      floodedMask,
    );
    expect(visFloodRec.ops.filter((o) => isMedallionWellFill(o, 4, tx, ty, tileSize))).toHaveLength(0);

    const expFloodGrid = buildShadowedSealGrid({ targetFog: 'explored', targetMarker: 'vault' });
    const expFloodRec = createOrderedRecorder();
    drawStaticDungeonPass(
      expFloodRec.ctx,
      expFloodGrid.cells,
      expFloodGrid.cells,
      expFloodGrid.width,
      expFloodGrid.height,
      null,
      originX,
      originY,
      tileSize,
      4,
      floodedMask,
    );
    const expFloodPass2 = expFloodRec.ops.filter((o) =>
      isPass2ShadowOrFeatherRectOnTile(o, tx, ty, tileSize),
    );
    const expFloodWells = expFloodRec.ops.filter((o) => isMedallionWellFill(o, 4, tx, ty, tileSize));
    expect(expFloodWells).toHaveLength(1);
    expect(expFloodWells[0]?.index ?? -1).toBeGreaterThan(
      Math.max(...expFloodPass2.map((o) => o.index)),
    );

    // 3d. Static floor seals paint AFTER Pass 2 shadows/feathers and BEFORE Pass 2a static wall seals
    const bothSealsGrid = buildShadowedSealGrid({
      targetFog: 'visible',
      targetMarker: 'relic',
      wallMarkerAtNorth: 'secret',
    });
    const bothRec = createOrderedRecorder();
    drawStaticDungeonPass(
      bothRec.ctx,
      bothSealsGrid.cells,
      bothSealsGrid.cells,
      bothSealsGrid.width,
      bothSealsGrid.height,
      null,
      originX,
      originY,
      tileSize,
      3,
    );
    const pass2Last = Math.max(
      ...bothRec.ops
        .filter((o) => isPass2ShadowOrFeatherRectOnTile(o, tx, ty, tileSize))
        .map((o) => o.index),
    );
    const floorWell = bothRec.ops.find((o) => isMedallionWellFill(o, 3, tx, ty, tileSize));
    const wallTileClipX = 2 * tileSize;
    const wallTileClipY = 1 * tileSize;
    const wallBezelStyle = withAlpha(FLOOR_THEMES[3].palette.abyssBg, 0.56);
    const wallSealBacking = bothRec.ops.find(
      (o) =>
        o.op === 'fill' &&
        o.style === wallBezelStyle &&
        isClipOnTile(o.clip, wallTileClipX, wallTileClipY, tileSize),
    );
    expect(floorWell).toBeDefined();
    expect(wallSealBacking).toBeDefined();
    if (floorWell !== undefined && wallSealBacking !== undefined) {
      expect(floorWell.index).toBeGreaterThan(pass2Last);
      expect(wallSealBacking.index).toBeGreaterThan(floorWell.index);
    }

    // 3e. Full 4F drawDungeonViewport dry-vs-flooded parity: BOTH dry 'vault' (1,2) and flooded 'vault' (3,2)
    //     paint strictly ONCE, strictly AFTER their Pass 2 shadows/feathers, at identical full alpha 1.0!
    const width = 5;
    const height = 5;
    const vpCells: DungeonRenderCell[] = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const isWall = x === 0 || y === 0 || x === 4 || y === 4 || y === 1;
        let marker: RoomMarker = 'none';
        if (x === 1 && y === 2) marker = 'vault';
        if (x === 3 && y === 2) marker = 'vault';
        vpCells.push({
          x,
          y,
          walkable: !isWall,
          fog: 'visible',
          marker,
          hasLantern: false,
          isCorridor: false,
        });
      }
    }
    const vpFloodMask = new Array<boolean>(25).fill(false);
    vpFloodMask[2 * 5 + 3] = true; // (3,2) flooded, (1,2) dry

    const vpView: DungeonRenderView = {
      width,
      height,
      floor: 4,
      playerX: 2,
      playerY: 2,
      cells: vpCells,
      corrodeTide: { phase: 'surge', floodedMask: vpFloodMask },
    };
    const vpRec = createOrderedRecorder();
    drawDungeonViewport(vpRec.ctx, vpView, VIEWPORT.width, VIEWPORT.height, 0.4, {
      skipPlayerToken: true,
    });
    expect(vpRec.getSaveDepth()).toBe(0);

    const vpTileSize = Math.max(
      48,
      Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / width, (VIEWPORT.height * 0.76) / height))),
    );
    const wellStyle4 = withAlpha(FLOOR_THEMES[4].palette.abyssBg, 0.34);
    const vpWells = vpRec.ops.filter((o) => o.op === 'fill' && o.style === wellStyle4 && o.arcs.length > 0);
    expect(vpWells, '4F viewport must draw dry vault + flooded vault exactly once each (2 total)').toHaveLength(2);
    const dryWell = vpWells[0];
    const floodedWell = vpWells[1];
    expect(dryWell).toBeDefined();
    expect(floodedWell).toBeDefined();
    if (dryWell !== undefined && floodedWell !== undefined) {
      expect(dryWell.alpha).toBeCloseTo(1, 5);
      expect(floodedWell.alpha).toBeCloseTo(1, 5);
      // Both must paint strictly after every northShadowH cast shadow (fillRect with linear gradient)
      const allCastShadows = vpRec.ops.filter(
        (o) =>
          o.op === 'fillRect' &&
          o.style.startsWith('L(') &&
          o.rect !== null &&
          Math.abs(o.rect.h - vpTileSize * 0.28) <= 0.5,
      );
      expect(allCastShadows.length).toBeGreaterThan(0);
      const lastCastShadowIdx = Math.max(...allCastShadows.map((o) => o.index));
      expect(dryWell.index, '4F dry vault must paint strictly after Pass 2 cast wall shadows').toBeGreaterThan(
        lastCastShadowIdx,
      );
      expect(
        floodedWell.index,
        '4F flooded vault must paint strictly after Pass 2 cast wall shadows & tide',
      ).toBeGreaterThan(lastCastShadowIdx);
    }
  });

  it('4. hardens Pass 2a floor seals against non-snapshotting stubs, hostile globalAlpha stubs, and mid-draw throws with clean unwind', () => {
    const tileSize = TILE_METRICS.size;
    const callerAlpha = 0.85;

    const exploredGrid = buildShadowedSealGrid({
      targetFog: 'explored',
      targetMarker: 'altar',
      eastFog: 'hidden',
    });
    const visible2FGrid = buildShadowedSealGrid({
      targetFog: 'visible',
      targetMarker: 'altar',
      eastFog: 'hidden',
    });

    // 4a. Non-snapshotting save/restore stub preserves callerAlpha across visible & explored static floor seals (Floors 1-5)
    for (const floor of ALL_FLOORS) {
      for (const grid of [exploredGrid, visible2FGrid] as const) {
        const rec = createOrderedRecorder({
          initialAlpha: callerAlpha,
          nonSnapshottingSaveRestore: true,
        });
        drawStaticDungeonPass(
          rec.ctx,
          grid.cells,
          grid.cells,
          grid.width,
          grid.height,
          null,
          0,
          0,
          tileSize,
          floor,
        );
        expect(rec.getRawAlpha(), `F${floor}: non-snapshotting stub must restore callerAlpha`).toBeCloseTo(
          callerAlpha,
          6,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getSaveCount()).toBe(rec.getRestoreCount());
      }
    }

    // 4b. Hostile globalAlpha modes never throw and keep saveDepth === 0 (Floors 1, 3, 4, 5 — matching audit-55 scope)
    const hostileModes: readonly HostileGlobalAlphaMode[] = [
      'readonly-getter',
      'throwing-getter-and-setter',
      'throwing-setter-only',
    ];
    for (const mode of hostileModes) {
      for (const floor of [1, 3, 4, 5] as const) {
        for (const grid of [exploredGrid, visible2FGrid] as const) {
          const rec = createOrderedRecorder({
            initialAlpha: callerAlpha,
            nonSnapshottingSaveRestore: true,
            hostileMode: mode,
          });
          expect(() =>
            drawStaticDungeonPass(
              rec.ctx,
              grid.cells,
              grid.cells,
              grid.width,
              grid.height,
              null,
              0,
              0,
              tileSize,
              floor,
            ),
          ).not.toThrow();
          expect(rec.getSaveDepth(), `${mode}/F${floor}: saveDepth === 0`).toBe(0);
          expect(rec.getSaveCount()).toBe(rec.getRestoreCount());
          expect(rec.ops.length).toBeGreaterThan(0);
        }
      }
    }

    // 4c. Mid-draw throw inside Pass 2a explored floor seal (0.78 * callerAlpha) on BOTH writable non-snapshotting
    //     and throwing-setter-only stubs unwinds globalAlpha and saveDepth === 0 cleanly while propagating original error
    const exploredThrowTarget = (a: number): boolean => Math.abs(a - callerAlpha * 0.78) < 1e-4;
    const writableExpRec = createOrderedRecorder({
      initialAlpha: callerAlpha,
      nonSnapshottingSaveRestore: true,
      throwSpec: { op: 'stroke', matchAlpha: exploredThrowTarget },
    });
    expect(() =>
      drawStaticDungeonPass(
        writableExpRec.ctx,
        exploredGrid.cells,
        exploredGrid.cells,
        exploredGrid.width,
        exploredGrid.height,
        null,
        0,
        0,
        tileSize,
        1,
      ),
    ).toThrow('simulated stroke failure');
    expect(writableExpRec.getAlphaAtThrow()).toBeCloseTo(callerAlpha * 0.78, 5);
    expect(
      writableExpRec.ops.some((o) =>
        isPass2ShadowOrFeatherRectOnTile(o, 2 * tileSize, 2 * tileSize, tileSize),
      ),
      'mid-draw throw at 0.78 alpha must fire inside Pass 2a AFTER Pass 2 shadows/feathers',
    ).toBe(true);
    expect(writableExpRec.getRawAlpha()).toBeCloseTo(callerAlpha, 6);
    expect(writableExpRec.getSaveDepth()).toBe(0);
    expect(writableExpRec.getSaveCount()).toBe(writableExpRec.getRestoreCount());

    const hostileExpRec = createOrderedRecorder({
      initialAlpha: callerAlpha,
      nonSnapshottingSaveRestore: true,
      hostileMode: 'throwing-setter-only',
      throwSpec: { op: 'stroke', matchAlpha: exploredThrowTarget },
    });
    expect(() =>
      drawStaticDungeonPass(
        hostileExpRec.ctx,
        exploredGrid.cells,
        exploredGrid.cells,
        exploredGrid.width,
        exploredGrid.height,
        null,
        0,
        0,
        tileSize,
        1,
      ),
    ).toThrow('simulated stroke failure');
    expect(hostileExpRec.getAlphaAtThrow()).toBeCloseTo(callerAlpha * 0.78, 5);
    expect(hostileExpRec.getSetterThrowsAfterDrawError()).toBeGreaterThan(0);
    expect(hostileExpRec.getSaveDepth()).toBe(0);
    expect(hostileExpRec.getSaveCount()).toBe(hostileExpRec.getRestoreCount());

    // 4d. Mid-draw throw inside Pass 2a visible 2F pedestal (0.30 * callerAlpha) unwinds cleanly
    const pedestalThrowTarget = (a: number): boolean => Math.abs(a - callerAlpha * 0.3) < 1e-4;
    const writableVisRec = createOrderedRecorder({
      initialAlpha: callerAlpha,
      nonSnapshottingSaveRestore: true,
      throwSpec: { op: 'stroke', matchAlpha: pedestalThrowTarget },
    });
    expect(() =>
      drawStaticDungeonPass(
        writableVisRec.ctx,
        visible2FGrid.cells,
        visible2FGrid.cells,
        visible2FGrid.width,
        visible2FGrid.height,
        null,
        0,
        0,
        tileSize,
        2,
      ),
    ).toThrow('simulated stroke failure');
    expect(writableVisRec.getAlphaAtThrow()).toBeCloseTo(callerAlpha * 0.3, 5);
    expect(
      writableVisRec.ops.some((o) =>
        isPass2ShadowOrFeatherRectOnTile(o, 2 * tileSize, 2 * tileSize, tileSize),
      ),
      'mid-draw throw inside 2F pedestal must fire inside Pass 2a AFTER Pass 2 shadows/feathers',
    ).toBe(true);
    expect(writableVisRec.getRawAlpha()).toBeCloseTo(callerAlpha, 6);
    expect(writableVisRec.getSaveDepth()).toBe(0);
    expect(writableVisRec.getSaveCount()).toBe(writableVisRec.getRestoreCount());
  });

  it('5. maintains 0 static cache rebakes on steady-state drawDungeonViewport frames and preserves Z-order across offscreen cache & incremental dirty patches', () => {
    const width = 7;
    const height = 5;
    const buildCells = (eastFog: FogState): DungeonRenderCell[] => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const isBorderWall = x === 0 || y === 0 || x === width - 1 || y === height - 1;
          let marker: RoomMarker = 'none';
          let fog: FogState = 'visible';
          if (x === 2 && y === 1) {
            marker = 'altar';
            fog = 'visible';
          } else if (x === 3 && y === 1) {
            marker = 'none';
            fog = eastFog;
          } else if (x === 4 && y === 1) {
            marker = 'exit';
            fog = 'explored';
          } else if (x === 5 && y === 1) {
            marker = 'boss';
            fog = 'visible';
          }
          cells.push({
            x,
            y,
            walkable: !isBorderWall,
            fog,
            marker,
            hasLantern: x === 1 && y === 2,
            isCorridor: false,
          });
        }
      }
      return cells;
    };

    const view1: DungeonRenderView = {
      width,
      height,
      floor: 4,
      playerX: 1,
      playerY: 1,
      cells: buildCells('hidden'),
    };

    activeDom = installSpyDom();
    const vpRec = createOrderedRecorder();

    // Frame 1: builds offscreen static cache once (dry 4F bakes dry visible 'altar' + explored 'exit')
    drawDungeonViewport(vpRec.ctx, view1, VIEWPORT.width, VIEWPORT.height, 0.1, {
      skipPlayerToken: true,
    });
    expect(vpRec.getSaveDepth()).toBe(0);

    const staticCanvas = activeDom.findStaticCanvas(VIEWPORT.width, VIEWPORT.height);
    expect(staticCanvas, 'StaticDungeonCache offscreen canvas must be created').toBeDefined();
    if (staticCanvas === undefined) return;

    // Offscreen static canvas baked visible dry 'altar' + explored 'exit' strictly AFTER Pass 2 shadows/feathers
    const vpTileSize = Math.max(
      48,
      Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / width, (VIEWPORT.height * 0.76) / height))),
    );
    const wellStyle4 = withAlpha(FLOOR_THEMES[4].palette.abyssBg, 0.34);
    const bakedWells = staticCanvas.rec.ops.filter(
      (o) => o.op === 'fill' && o.style === wellStyle4 && o.arcs.length > 0,
    );
    const bakedCastShadows = staticCanvas.rec.ops.filter(
      (o) =>
        o.op === 'fillRect' &&
        o.style.startsWith('L(') &&
        o.rect !== null &&
        Math.abs(o.rect.h - vpTileSize * 0.28) <= 0.5,
    );
    expect(bakedWells, 'StaticDungeonCache must bake dry altar + explored exit (2 seals; visible boss deferred)').toHaveLength(2);
    expect(bakedCastShadows.length).toBeGreaterThan(0);
    const lastBakedShadowIdx = Math.max(...bakedCastShadows.map((o) => o.index));
    expect(
      Math.min(...bakedWells.map((o) => o.index)),
      'all baked static floor seals in StaticDungeonCache must paint strictly AFTER Pass 2 shadows/feathers',
    ).toBeGreaterThan(lastBakedShadowIdx);

    // Frames 2..5: steady state with advancing timeSec must incur 0 static cache rebake ops!
    staticCanvas.rec.reset();
    for (let f = 2; f <= 5; f += 1) {
      drawDungeonViewport(vpRec.ctx, view1, VIEWPORT.width, VIEWPORT.height, f * 0.25, {
        skipPlayerToken: true,
      });
      expect(vpRec.getSaveDepth()).toBe(0);
    }
    expect(
      staticCanvas.rec.ops.length,
      'steady-state frames must incur 0 static cache rebake draw ops',
    ).toBe(0);

    // Frame 6: neighbor (3,1) changes from 'hidden' -> 'visible' -> triggers incremental dirty patch on (2,1) 'altar' & (4,1) explored 'exit'
    const view2: DungeonRenderView = {
      ...view1,
      cells: buildCells('visible'),
    };
    drawDungeonViewport(vpRec.ctx, view2, VIEWPORT.width, VIEWPORT.height, 1.5, {
      skipPlayerToken: true,
    });
    expect(vpRec.getSaveDepth()).toBe(0);

    const patchedWells = staticCanvas.rec.ops.filter(
      (o) => o.op === 'fill' && o.style === wellStyle4 && o.arcs.length > 0,
    );
    const patchedShadows = staticCanvas.rec.ops.filter(
      (o) =>
        o.op === 'fillRect' &&
        o.style.startsWith('L(') &&
        o.rect !== null &&
        Math.abs(o.rect.h - vpTileSize * 0.28) <= 0.5,
    );
    expect(patchedWells.length, 'incremental patch must repaint affected floor seals').toBeGreaterThanOrEqual(2);
    expect(patchedShadows.length).toBeGreaterThan(0);
    expect(
      Math.min(...patchedWells.map((o) => o.index)),
      'incrementally patched static floor seals must also paint strictly AFTER Pass 2 shadows',
    ).toBeGreaterThan(Math.max(...patchedShadows.map((o) => o.index)));
  });

  it('6. [2F Stele Mist & 3F Seal Court Z-order] defers visible 2F & 3F floor seals out of StaticDungeonCache Pass 1 into Pass 2b strictly AFTER Pass 2a-mist (#0066E0/#34CCF6) & Pass 2a-seal (#002730) with 0 steady-state rebakes and exact 1x draw across scroll-shift, dirty patch, and visible<->explored transitions', () => {
    const width = 7;
    const height = 5;
    const buildOverlayFloorCells = (eastFog: FogState, altarFog: FogState): DungeonRenderCell[] => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const isBorderWall = x === 0 || y === 0 || x === width - 1 || y === height - 1;
          let marker: RoomMarker = 'none';
          let fog: FogState = 'visible';
          if (x === 2 && y === 1) {
            marker = 'altar';
            fog = altarFog;
          } else if (x === 3 && y === 1) {
            marker = 'none';
            fog = eastFog;
          } else if (x === 4 && y === 1) {
            marker = 'exit';
            fog = 'explored';
          } else if (x === 5 && y === 1) {
            marker = 'boss';
            fog = 'visible';
          }
          cells.push({
            x,
            y,
            walkable: !isBorderWall,
            fog,
            marker,
            hasLantern: x === 1 && y === 2,
            isCorridor: false,
          });
        }
      }
      return cells;
    };

    const vpTileSize = Math.max(
      48,
      Math.min(
        64,
        Math.floor(Math.min((VIEWPORT.width * 0.72) / width, (VIEWPORT.height * 0.76) / height)),
      ),
    );
    const ringR = vpTileSize * 0.34;

    for (const floor of [2, 3] as const) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
        activeDom = null;
      }
      const pf = FLOOR_THEMES[floor].palette;
      const wellStyle = withAlpha(pf.abyssBg, 0.34);
      const grooveStyle = withAlpha(pf.abyssBg, 0.72);
      const trimAlpha = floor === 2 ? 0.58 : 0.68;
      const accentOp = floor === 2 ? 'stroke' : 'fill';
      const accentStyle = floor === 2 ? '#314939' : pf.accentMid;
      const accentAlpha = floor === 2 ? 0.3 : 0.74;

      const expectDynamicAltarOnceAfterPass2aOverlay = (
        rec: OrderedRecorder,
        camX: number,
        camY: number,
        label: string,
      ): void => {
        const originX = Math.round(VIEWPORT.width * 0.5 - (camX + 0.5) * vpTileSize);
        const originY = Math.round(VIEWPORT.height * 0.5 - (camY + 0.5) * vpTileSize);
        const tileLeft = originX + 2 * vpTileSize;
        const tileTop = originY + 1 * vpTileSize;
        const cx = tileLeft + vpTileSize * 0.5;
        const cy = tileTop + vpTileSize * 0.5;
        const inAltarTile = (b: PathBounds | null): boolean =>
          b !== null &&
          b.minX >= tileLeft - 0.5 &&
          b.maxX <= tileLeft + vpTileSize + 0.5 &&
          b.minY >= tileTop - 0.5 &&
          b.maxY <= tileTop + vpTileSize + 0.5;

        const staticBlits = rec.ops.filter((o) => o.op === 'drawImage');
        expect(staticBlits.length, `${floor}F ${label}: static cache blit must occur`).toBeGreaterThanOrEqual(1);
        const firstBlitIdx = staticBlits[0]?.index ?? -1;

        const overlayOps =
          floor === 2
            ? rec.ops.filter(
                (o) =>
                  (o.op === 'fill' && o.style === STELE_MIST_RIBBON_PIGMENT) ||
                  (o.op === 'stroke' && o.style === STELE_MIST_FILAMENT_PIGMENT),
              )
            : rec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA);
        expect(
          overlayOps.length,
          floor === 2
            ? `2F ${label}: Pass 2a-mist must emit #0066E0/#34CCF6 ops`
            : `3F ${label}: Pass 2a-seal must emit #002730 strokes`,
        ).toBeGreaterThan(0);
        const lastOverlayIdx = Math.max(...overlayOps.map((o) => o.index));
        expect(
          lastOverlayIdx,
          `${floor}F ${label}: Pass 2a overlay must paint after static cache blit (which holds Pass 2 shadows)`,
        ).toBeGreaterThan(firstBlitIdx);

        const altarWells = rec.ops.filter(
          (o) =>
            o.op === 'fill' &&
            o.style === wellStyle &&
            o.arcs.some(
              (a) =>
                Math.abs(a.cx - cx) < 0.6 &&
                Math.abs(a.cy - cy) < 0.6 &&
                Math.abs(a.r - ringR) < 0.6,
            ),
        );
        const altarGrooves = rec.ops.filter(
          (o) =>
            o.op === 'stroke' &&
            o.style === grooveStyle &&
            o.arcs.some(
              (a) =>
                Math.abs(a.cx - cx) < 0.6 &&
                Math.abs(a.cy - cy) < 0.6 &&
                Math.abs(a.r - ringR) < 0.6,
            ),
        );
        const altarMounts = rec.ops.filter(
          (o) =>
            o.op === 'fill' &&
            o.style === pf.wallShadowInk &&
            Math.abs(o.alpha - 0.72) < 1e-4 &&
            inAltarTile(o.bounds),
        );
        const altarTrims = rec.ops.filter(
          (o) =>
            o.op === 'stroke' &&
            o.style === pf.wallTrimStrong &&
            Math.abs(o.alpha - trimAlpha) < 1e-4 &&
            inAltarTile(o.bounds),
        );
        const altarAccents = rec.ops.filter(
          (o) =>
            o.op === accentOp &&
            o.style === accentStyle &&
            Math.abs(o.alpha - accentAlpha) < 1e-4 &&
            inAltarTile(o.bounds),
        );

        expect(altarWells, `${floor}F ${label}: visible altar well paints strictly 1x`).toHaveLength(1);
        expect(altarGrooves, `${floor}F ${label}: visible altar outer groove paints strictly 1x`).toHaveLength(1);
        expect(altarMounts, `${floor}F ${label}: visible altar pedestal mount paints strictly 1x`).toHaveLength(1);
        expect(altarTrims, `${floor}F ${label}: visible altar pedestal trim paints strictly 1x`).toHaveLength(1);
        expect(altarAccents, `${floor}F ${label}: visible altar pedestal accent paints strictly 1x`).toHaveLength(1);
        expect(
          altarMounts[0]?.index ?? -1,
          `${floor}F ${label}: altar pedestal paints strictly AFTER last Pass 2a overlay op`,
        ).toBeGreaterThan(lastOverlayIdx);
        expect(
          altarWells[0]?.index ?? -1,
          `${floor}F ${label}: altar well paints strictly AFTER last Pass 2a overlay op`,
        ).toBeGreaterThan(lastOverlayIdx);
        expect(
          altarGrooves[0]?.index ?? -1,
          `${floor}F ${label}: altar outer groove paints strictly AFTER last Pass 2a overlay op`,
        ).toBeGreaterThan(lastOverlayIdx);
      };

      const view1: DungeonRenderView = {
        width,
        height,
        floor,
        playerX: 1,
        playerY: 1,
        cells: buildOverlayFloorCells('hidden', 'visible'),
      };

      activeDom = installSpyDom();
      const vpRec = createOrderedRecorder();

      // Frame 1: StaticDungeonCache bakes ONLY explored 'exit' (1 well; visible 'altar' & 'boss' deferred)
      drawDungeonViewport(vpRec.ctx, view1, VIEWPORT.width, VIEWPORT.height, 0.4, {
        skipPlayerToken: true,
      });
      expect(vpRec.getSaveDepth()).toBe(0);

      const staticCanvas = activeDom.findStaticCanvas(VIEWPORT.width, VIEWPORT.height);
      expect(staticCanvas, `${floor}F StaticDungeonCache offscreen canvas must be created`).toBeDefined();
      if (staticCanvas === undefined) return;

      const bakedWells = staticCanvas.rec.ops.filter(
        (o) => o.op === 'fill' && o.style === wellStyle && o.arcs.length > 0,
      );
      const bakedCastShadows = staticCanvas.rec.ops.filter(
        (o) =>
          o.op === 'fillRect' &&
          o.style.startsWith('L(') &&
          o.rect !== null &&
          Math.abs(o.rect.h - vpTileSize * 0.28) <= 0.5,
      );
      expect(
        bakedWells,
        `${floor}F StaticDungeonCache must bake ONLY explored exit (1 well; visible altar & boss deferred)`,
      ).toHaveLength(1);
      expect(bakedCastShadows.length).toBeGreaterThan(0);
      expect(
        bakedWells[0]?.index ?? -1,
        `baked explored exit in ${floor}F StaticDungeonCache must paint strictly AFTER Pass 2 shadows`,
      ).toBeGreaterThan(Math.max(...bakedCastShadows.map((o) => o.index)));
      expectDynamicAltarOnceAfterPass2aOverlay(vpRec, 1, 1, 'Frame 1 cold build');

      // Frames 2..5: steady-state frames incur 0 static cache rebakes while keeping 1x altar after Pass 2a overlay
      staticCanvas.rec.reset();
      for (let f = 2; f <= 5; f += 1) {
        vpRec.reset();
        drawDungeonViewport(vpRec.ctx, view1, VIEWPORT.width, VIEWPORT.height, f * 0.35, {
          skipPlayerToken: true,
        });
        expect(vpRec.getSaveDepth()).toBe(0);
        expectDynamicAltarOnceAfterPass2aOverlay(vpRec, 1, 1, `Steady Frame ${f}`);
      }
      expect(
        staticCanvas.rec.ops.length,
        `${floor}F steady-state frames must incur 0 static cache rebake draw ops`,
      ).toBe(0);

      // Frame 6: neighbor (3,1) changes 'hidden' -> 'visible' -> incremental dirty patch repaints explored
      // 'exit' ONLY (1 well; visible 'altar' remains deferred with 0 double-compositing)
      staticCanvas.rec.reset();
      vpRec.reset();
      const view2: DungeonRenderView = {
        ...view1,
        cells: buildOverlayFloorCells('visible', 'visible'),
      };
      drawDungeonViewport(vpRec.ctx, view2, VIEWPORT.width, VIEWPORT.height, 1.5, {
        skipPlayerToken: true,
      });
      expect(vpRec.getSaveDepth()).toBe(0);

      const patchedWells = staticCanvas.rec.ops.filter(
        (o) => o.op === 'fill' && o.style === wellStyle && o.arcs.length > 0,
      );
      const patchedShadows = staticCanvas.rec.ops.filter(
        (o) =>
          o.op === 'fillRect' &&
          o.style.startsWith('L(') &&
          o.rect !== null &&
          Math.abs(o.rect.h - vpTileSize * 0.28) <= 0.5,
      );
      expect(
        patchedWells,
        `${floor}F incremental patch must repaint ONLY explored exit (1 well; visible altar stays deferred)`,
      ).toHaveLength(1);
      expect(patchedShadows.length).toBeGreaterThan(0);
      expect(
        patchedWells[0]?.index ?? -1,
        `${floor}F incrementally patched explored exit must paint strictly AFTER Pass 2 shadows`,
      ).toBeGreaterThan(Math.max(...patchedShadows.map((o) => o.index)));
      expectDynamicAltarOnceAfterPass2aOverlay(vpRec, 1, 1, 'Frame 6 incremental dirty patch');

      // Frame 7: pure scroll-shift fast path (sameContentRef && hasShift beyond pad = 2*ts)
      staticCanvas.rec.reset();
      vpRec.reset();
      drawDungeonViewport(vpRec.ctx, view2, VIEWPORT.width, VIEWPORT.height, 1.75, {
        skipPlayerToken: true,
        cameraX: 4,
        cameraY: 1,
      });
      expect(vpRec.getSaveDepth()).toBe(0);
      const scrollShiftedStaticWells = staticCanvas.rec.ops.filter(
        (o) => o.op === 'fill' && o.style === wellStyle && o.arcs.length > 0,
      );
      expect(
        scrollShiftedStaticWells,
        `${floor}F pure scroll-shift fast path must NOT bake visible altar into StaticDungeonCache`,
      ).toHaveLength(0);
      expectDynamicAltarOnceAfterPass2aOverlay(vpRec, 4, 1, 'Frame 7 pure scroll-shift fast path');

      // Frame 8: altar transitions 'visible' -> 'explored' -> bakes into StaticDungeonCache at 0.78 alpha
      // (1 patched well strictly after Pass 2 shadows) and draws 0 dynamic altar wells on main viewport!
      staticCanvas.rec.reset();
      vpRec.reset();
      const view3ExploredAltar: DungeonRenderView = {
        ...view2,
        cells: buildOverlayFloorCells('visible', 'explored'),
      };
      drawDungeonViewport(vpRec.ctx, view3ExploredAltar, VIEWPORT.width, VIEWPORT.height, 2.0, {
        skipPlayerToken: true,
        cameraX: 4,
        cameraY: 1,
      });
      expect(vpRec.getSaveDepth()).toBe(0);

      const exploredAltarStaticWells = staticCanvas.rec.ops.filter(
        (o) => o.op === 'fill' && o.style === wellStyle && o.arcs.length > 0,
      );
      const exploredAltarStaticShadows = staticCanvas.rec.ops.filter(
        (o) =>
          o.op === 'fillRect' &&
          o.style.startsWith('L(') &&
          o.rect !== null &&
          Math.abs(o.rect.h - vpTileSize * 0.28) <= 0.5,
      );
      expect(
        exploredAltarStaticWells,
        `${floor}F visible->explored transition must bake altar into StaticDungeonCache (1 well)`,
      ).toHaveLength(1);
      expect(exploredAltarStaticWells[0]?.alpha ?? 0).toBeCloseTo(0.78, 5);
      expect(exploredAltarStaticShadows.length).toBeGreaterThan(0);
      expect(exploredAltarStaticWells[0]?.index ?? -1).toBeGreaterThan(
        Math.max(...exploredAltarStaticShadows.map((o) => o.index)),
      );
      const originX4 = Math.round(VIEWPORT.width * 0.5 - (4 + 0.5) * vpTileSize);
      const originY1 = Math.round(VIEWPORT.height * 0.5 - (1 + 0.5) * vpTileSize);
      const altarCx4 = originX4 + 2.5 * vpTileSize;
      const altarCy1 = originY1 + 1.5 * vpTileSize;
      const dynamicExploredAltarWells = vpRec.ops.filter(
        (o) =>
          o.op === 'fill' &&
          o.style === wellStyle &&
          o.arcs.some(
            (a) =>
              Math.abs(a.cx - altarCx4) < 0.6 &&
              Math.abs(a.cy - altarCy1) < 0.6 &&
              Math.abs(a.r - ringR) < 0.6,
          ),
      );
      expect(
        dynamicExploredAltarWells,
        `explored ${floor}F altar must NOT draw dynamically in Pass 2b (0 double-compositing)`,
      ).toHaveLength(0);

      // Frame 9: altar transitions back 'explored' -> 'visible' -> cleared from StaticDungeonCache
      // (0 baked altar wells repainted) and restored to exact 1x Pass 2b draw strictly AFTER Pass 2a overlay!
      staticCanvas.rec.reset();
      vpRec.reset();
      const view4VisibleAltar: DungeonRenderView = {
        ...view2,
        cells: buildOverlayFloorCells('visible', 'visible'),
      };
      drawDungeonViewport(vpRec.ctx, view4VisibleAltar, VIEWPORT.width, VIEWPORT.height, 2.25, {
        skipPlayerToken: true,
        cameraX: 4,
        cameraY: 1,
      });
      expect(vpRec.getSaveDepth()).toBe(0);

      const reVisibleStaticWells = staticCanvas.rec.ops.filter(
        (o) => o.op === 'fill' && o.style === wellStyle && o.arcs.length > 0,
      );
      expect(
        reVisibleStaticWells,
        `${floor}F explored->visible transition must omit altar from StaticDungeonCache (0 baked wells)`,
      ).toHaveLength(0);
      expectDynamicAltarOnceAfterPass2aOverlay(vpRec, 4, 1, 'Frame 9 explored->visible transition');
    }
  });
});
