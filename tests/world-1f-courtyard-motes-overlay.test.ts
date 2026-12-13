import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE, hexToRgb } from '../src/render/palette';
import {
  disposeTileCaches,
  drawCourtyardLanternMotesOverlay,
  drawDungeonViewport,
  releaseTileFloorCache,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

// =============================================================================
// Colorimetry Helpers (WCAG 2.1 Relative Luminance & Contrast)
// =============================================================================

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgbLuminance(rgb: Rgb): number {
  return (
    0.2126 * channelToLinear(rgb.r) +
    0.7152 * channelToLinear(rgb.g) +
    0.0722 * channelToLinear(rgb.b)
  );
}

function blendRgb(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function lumContrast(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// =============================================================================
// Headless Canvas2D Recording Harness, Hostile Alpha Stubs & Spy DOM
// =============================================================================

type HostileGlobalAlphaMode =
  | 'readonly-getter'
  | 'throwing-getter-and-setter'
  | 'throwing-setter-only';

interface RecordedArcGeom {
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly startAngle: number;
  readonly endAngle: number;
}

interface RecordedRectGeom {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedFillOp {
  readonly style: string;
  readonly alpha: number;
  readonly arcs: readonly RecordedArcGeom[];
}

interface RecordedClipOp {
  readonly rects: readonly RecordedRectGeom[];
}

interface StubCtxOptions {
  readonly initialAlpha?: number;
  readonly nonSnapshottingSaveRestore?: boolean;
  readonly hostileMode?: HostileGlobalAlphaMode;
  readonly throwOnMutatedFill?: boolean;
  readonly includeDrawImage?: boolean;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly fills: RecordedFillOp[];
  readonly clips: RecordedClipOp[];
  readonly styles: string[];
  readonly counts: {
    save: number;
    restore: number;
    clip: number;
    fill: number;
    stroke: number;
    fillRect: number;
    clearRect: number;
    drawImage: number;
  };
  readonly getSaveDepth: () => number;
  readonly getMinSaveDepth: () => number;
  readonly getAlphaAtThrow: () => number | null;
  readonly getSetterThrowsAfterDrawError: () => number;
  readonly reset: () => void;
}

interface MockOffscreenCanvas {
  width: number;
  height: number;
  readonly handle: RecordingCtxHandle;
  getContext: (kind: string) => CanvasRenderingContext2D | null;
}

interface InstalledSpyDom {
  readonly canvases: readonly MockOffscreenCanvas[];
  readonly findStaticCanvas: () => MockOffscreenCanvas | undefined;
  readonly findVignetteCanvas: (vpW?: number, vpH?: number) => MockOffscreenCanvas | undefined;
  readonly restore: () => void;
}

interface CtxSnapshot {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  globalAlpha: number;
  globalCompositeOperation: GlobalCompositeOperation;
  tx: number;
  ty: number;
  sx: number;
  sy: number;
}

function createRecordingCtx(options: StubCtxOptions = {}): RecordingCtxHandle {
  const initialAlpha = options.initialAlpha ?? 1;
  const nonSnapshotting = options.nonSnapshottingSaveRestore ?? false;
  const hostileMode = options.hostileMode;
  const throwOnMutatedFill = options.throwOnMutatedFill ?? false;
  const includeDrawImage = options.includeDrawImage ?? true;

  const fills: RecordedFillOp[] = [];
  const clips: RecordedClipOp[] = [];
  const styles: string[] = [];
  const counts = {
    save: 0,
    restore: 0,
    clip: 0,
    fill: 0,
    stroke: 0,
    fillRect: 0,
    clearRect: 0,
    drawImage: 0,
  };

  let saveDepth = 0;
  let minSaveDepth = 0;
  let globalAlpha = initialAlpha;
  let attemptedAlpha = initialAlpha;
  let alphaAtThrow: number | null = null;
  let drawErrorThrown = false;
  let setterThrowsAfterDrawError = 0;
  let fillStyle: unknown = '#0B0F1A';
  let strokeStyle: unknown = '#0B0F1A';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let pendingArcs: RecordedArcGeom[] = [];
  let pendingRects: RecordedRectGeom[] = [];
  const stack: CtxSnapshot[] = [];

  const toStyleLabel = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (v !== null && typeof v === 'object' && '__gradKey' in v) {
      return String((v as { __gradKey: unknown }).__gradKey);
    }
    return String(v);
  };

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
    get globalCompositeOperation(): GlobalCompositeOperation {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      globalCompositeOperation = v;
    },
    save(): void {
      saveDepth += 1;
      counts.save += 1;
      if (!nonSnapshotting) {
        stack.push({
          fillStyle,
          strokeStyle,
          lineWidth,
          lineCap,
          lineJoin,
          globalAlpha,
          globalCompositeOperation,
          tx,
          ty,
          sx,
          sy,
        });
      }
    },
    restore(): void {
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
      counts.restore += 1;
      if (!nonSnapshotting) {
        const snap = stack.pop();
        if (snap !== undefined) {
          fillStyle = snap.fillStyle;
          strokeStyle = snap.strokeStyle;
          lineWidth = snap.lineWidth;
          lineCap = snap.lineCap;
          lineJoin = snap.lineJoin;
          globalAlpha = snap.globalAlpha;
          attemptedAlpha = snap.globalAlpha;
          globalCompositeOperation = snap.globalCompositeOperation;
          tx = snap.tx;
          ty = snap.ty;
          sx = snap.sx;
          sy = snap.sy;
        }
      }
    },
    beginPath(): void {
      pendingArcs = [];
      pendingRects = [];
    },
    closePath(): void {},
    moveTo(): void {},
    lineTo(): void {},
    quadraticCurveTo(): void {},
    bezierCurveTo(): void {},
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      pendingArcs.push({
        x: tx + x * sx,
        y: ty + y * sy,
        r: Math.abs(r * sx),
        startAngle,
        endAngle,
      });
    },
    rect(x: number, y: number, w: number, h: number): void {
      pendingRects.push({
        x: tx + x * sx,
        y: ty + y * sy,
        w: w * sx,
        h: h * sy,
      });
    },
    clip(): void {
      counts.clip += 1;
      clips.push({ rects: pendingRects.slice() });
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
    clearRect(): void {
      counts.clearRect += 1;
    },
    fill(): void {
      if (throwOnMutatedFill) {
        const activeAlpha = hostileMode !== undefined ? attemptedAlpha : globalAlpha;
        if (Math.abs(activeAlpha - initialAlpha) > 1e-4) {
          alphaAtThrow = activeAlpha;
          drawErrorThrown = true;
          throw new Error('simulated courtyard mote fill failure');
        }
      }
      counts.fill += 1;
      const label = toStyleLabel(fillStyle);
      styles.push(label);
      fills.push({
        style: label,
        alpha: globalAlpha,
        arcs: pendingArcs.slice(),
      });
    },
    stroke(): void {
      counts.stroke += 1;
      styles.push(toStyleLabel(strokeStyle));
    },
    fillRect(): void {
      counts.fillRect += 1;
      styles.push(toStyleLabel(fillStyle));
    },
    strokeRect(): void {},
    createRadialGradient(): CanvasGradient {
      const stops: string[] = [];
      const grad = {
        __gradKey: 'R()',
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset}:${color}`);
          styles.push(color);
          grad.__gradKey = `R(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
    createLinearGradient(): CanvasGradient {
      const stops: string[] = [];
      const grad = {
        __gradKey: 'L()',
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset}:${color}`);
          styles.push(color);
          grad.__gradKey = `L(${stops.join(',')})`;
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
      set: (v: number) => {
        attemptedAlpha = v;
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
      set: (v: number) => {
        attemptedAlpha = v;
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
      set: (v: number) => {
        globalAlpha = v;
        attemptedAlpha = v;
      },
    });
  }

  if (includeDrawImage) {
    raw.drawImage = (): void => {
      counts.drawImage += 1;
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    fills,
    clips,
    styles,
    counts,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getAlphaAtThrow: () => alphaAtThrow,
    getSetterThrowsAfterDrawError: () => setterThrowsAfterDrawError,
    reset: () => {
      fills.length = 0;
      clips.length = 0;
      styles.length = 0;
      counts.save = 0;
      counts.restore = 0;
      counts.clip = 0;
      counts.fill = 0;
      counts.stroke = 0;
      counts.fillRect = 0;
      counts.clearRect = 0;
      counts.drawImage = 0;
    },
  };
}

function installSpyDom(): InstalledSpyDom {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases: MockOffscreenCanvas[] = [];
  const mockDocument = {
    createElement: (tag: string): MockOffscreenCanvas => {
      if (tag !== 'canvas') {
        throw new Error(`Unexpected element tag: ${tag}`);
      }
      const handle = createRecordingCtx({ includeDrawImage: true });
      const canvas: MockOffscreenCanvas = {
        width: 0,
        height: 0,
        handle,
        getContext: (kind: string) => (kind === '2d' ? handle.ctx : null),
      };
      canvases.push(canvas);
      return canvas;
    },
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: mockDocument,
  });

  return {
    canvases,
    findStaticCanvas: () =>
      canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height),
    findVignetteCanvas: (vpW = VIEWPORT.width, vpH = VIEWPORT.height) =>
      canvases.find((c) => c.width === vpW && c.height === vpH),
    restore: () => {
      if (prevDescriptor !== undefined) {
        Object.defineProperty(globalThis, 'document', prevDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>).document;
      }
    },
  };
}

function extractUniqueRgba(styles: readonly string[]): string[] {
  const unique = new Set<string>();
  const re = /rgba\([^)]+\)/g;
  for (let i = 0; i < styles.length; i += 1) {
    const token = styles[i];
    if (token === undefined) continue;
    const matches = token.match(re);
    if (matches !== null) {
      for (let j = 0; j < matches.length; j += 1) {
        const m = matches[j];
        if (m !== undefined) {
          unique.add(m);
        }
      }
    }
  }
  return Array.from(unique).sort();
}

function makeCell(
  x: number,
  y: number,
  opts: {
    readonly walkable?: boolean;
    readonly fog?: FogState;
    readonly marker?: RoomMarker;
    readonly hasLantern?: boolean;
  } = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: opts.walkable ?? true,
    fog: opts.fog ?? 'visible',
    marker: opts.marker ?? 'none',
    hasLantern: opts.hasLantern ?? false,
  };
}

function buildFloorRoomView(
  floor: FloorNumber,
  opts: {
    readonly playerX?: number;
    readonly playerY?: number;
    readonly withCourtyardLandmarks?: boolean;
  } = {},
): DungeonRenderView {
  const width = 9;
  const height = 7;
  const cells: DungeonRenderCell[] = [];
  const withLandmarks = opts.withCourtyardLandmarks ?? false;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      let fog: FogState = 'visible';
      if (x === width - 2 && y === height - 2) {
        fog = 'explored';
      } else if (x === 1 && y === height - 2) {
        fog = 'hidden';
      }
      let marker: RoomMarker = 'none';
      let hasLantern = false;
      if (withLandmarks && !isBorder && fog === 'visible') {
        if (x === 2 && y === 2) marker = 'entrance';
        else if (x === 6 && y === 2) marker = 'sanctuary';
        else if (x === 4 && y === 4) marker = 'vault';
        else if (x === 3 && y === 2) hasLantern = true;
      }
      cells.push({
        x,
        y,
        walkable: !isBorder,
        fog,
        marker,
        hasLantern,
      });
    }
  }

  return {
    floor,
    width,
    height,
    playerX: opts.playerX ?? 4,
    playerY: opts.playerY ?? 3,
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

describe('[WORLD-VIS-1F] 1F「残灯外庭」Live Warm Courtyard Lantern-Mote & Hearth-Ember Overlay', () => {
  it('1. 1F-only isolation: renders warm amber lantern-mote fills strictly on Floor 1 (direct helper & drawDungeonViewport) and emits 0 ops on Floors 2..5 or invalid inputs', () => {
    const theme1 = FLOOR_THEMES[1];
    const courtyardCells: readonly DungeonRenderCell[] = [
      makeCell(2, 2, { hasLantern: true }),
      makeCell(4, 2, { marker: 'sanctuary' }),
    ];

    // 1a. Direct helper emits both lanternCorePrimary halos and lanternCoreBright inner cores on Floor 1
    const rec1 = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(rec1.ctx, courtyardCells, 40, 40, 48, theme1, 0.75, 2, 2, 640, 480);
    expect(rec1.getSaveDepth()).toBe(0);
    expect(rec1.counts.save).toBe(rec1.counts.restore);
    const haloFills1 = rec1.fills.filter((f) => f.style === theme1.palette.lanternCorePrimary);
    const coreFills1 = rec1.fills.filter((f) => f.style === theme1.palette.lanternCoreBright);
    expect(haloFills1.length).toBeGreaterThanOrEqual(4);
    expect(coreFills1.length).toBe(haloFills1.length);
    for (const f of rec1.fills) {
      expect(f.arcs).toHaveLength(1);
    }

    // 1b. Direct helper emits ZERO ops on Floors 2..5
    for (const floor of [2, 3, 4, 5] as const) {
      const rec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        rec.ctx,
        courtyardCells,
        40,
        40,
        48,
        FLOOR_THEMES[floor],
        0.75,
        2,
        2,
        640,
        480,
      );
      expect(rec.fills, `Floor ${floor} must emit 0 courtyard mote fills`).toHaveLength(0);
      expect(rec.counts.save, `Floor ${floor} must skip ctx.save`).toBe(0);
      expect(rec.counts.clip, `Floor ${floor} must skip ctx.clip`).toBe(0);
    }

    // 1c. Guard clauses: tileSize < 12, NaN tileSize, empty cells, non-finite origin, missing palette tokens, null ctx
    const guardCases: readonly {
      readonly label: string;
      readonly invoke: (ctx: CanvasRenderingContext2D) => void;
    }[] = [
      {
        label: 'tileSize < 12',
        invoke: (ctx) => drawCourtyardLanternMotesOverlay(ctx, courtyardCells, 0, 0, 11.5, theme1, 0.5, 2, 2),
      },
      {
        label: 'tileSize NaN',
        invoke: (ctx) => drawCourtyardLanternMotesOverlay(ctx, courtyardCells, 0, 0, Number.NaN, theme1, 0.5, 2, 2),
      },
      {
        label: 'empty visibleWalkableCells',
        invoke: (ctx) => drawCourtyardLanternMotesOverlay(ctx, [], 0, 0, 48, theme1, 0.5, 2, 2),
      },
      {
        label: 'non-finite originX',
        invoke: (ctx) =>
          drawCourtyardLanternMotesOverlay(ctx, courtyardCells, Number.POSITIVE_INFINITY, 0, 48, theme1, 0.5, 2, 2),
      },
      {
        label: 'empty lanternCorePrimary',
        invoke: (ctx) =>
          drawCourtyardLanternMotesOverlay(
            ctx,
            courtyardCells,
            0,
            0,
            48,
            { ...theme1, palette: { ...theme1.palette, lanternCorePrimary: '' } },
            0.5,
            2,
            2,
          ),
      },
      {
        label: 'empty lanternCoreBright',
        invoke: (ctx) =>
          drawCourtyardLanternMotesOverlay(
            ctx,
            courtyardCells,
            0,
            0,
            48,
            { ...theme1, palette: { ...theme1.palette, lanternCoreBright: '' } },
            0.5,
            2,
            2,
          ),
      },
    ];
    for (const c of guardCases) {
      const rec = createRecordingCtx();
      expect(() => c.invoke(rec.ctx), c.label).not.toThrow();
      expect(rec.fills, `${c.label}: 0 fills`).toHaveLength(0);
      expect(rec.counts.save, `${c.label}: 0 save`).toBe(0);
      expect(rec.getSaveDepth()).toBe(0);
    }
    expect(() =>
      drawCourtyardLanternMotesOverlay(
        null as unknown as CanvasRenderingContext2D,
        courtyardCells,
        0,
        0,
        48,
        theme1,
        0.5,
      ),
    ).not.toThrow();

    // 1d. Full drawDungeonViewport with Spy DOM: Floor 1 emits warm amber mote fills; Floors 2..5 emit 0 mote fills
    activeDom = installSpyDom();
    for (const floor of [1, 2, 3, 4, 5] as const) {
      disposeTileCaches();
      const vpRec = createRecordingCtx();
      const view = buildFloorRoomView(floor, {
        playerX: 4,
        playerY: 3,
        withCourtyardLandmarks: false,
      });
      drawDungeonViewport(vpRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.8, {
        skipPlayerToken: true,
      });
      expect(vpRec.getSaveDepth()).toBe(0);
      const p = FLOOR_THEMES[floor].palette;
      const moteFills = vpRec.fills.filter(
        (f) =>
          (f.style === p.lanternCorePrimary || f.style === p.lanternCoreBright) &&
          f.arcs.length === 1,
      );
      if (floor === 1) {
        const primaryCount = moteFills.filter((f) => f.style === p.lanternCorePrimary).length;
        const brightCount = moteFills.filter((f) => f.style === p.lanternCoreBright).length;
        expect(
          primaryCount,
          'Floor 1 drawDungeonViewport must emit warm amber lantern-mote halo fills on Pass 2c',
        ).toBeGreaterThanOrEqual(2);
        expect(
          brightCount,
          'Floor 1 drawDungeonViewport must emit matching bright inner ember core fills on Pass 2c',
        ).toBe(primaryCount);
      } else {
        expect(
          moteFills,
          `Floor ${floor} drawDungeonViewport must emit 0 courtyard lantern-mote fills`,
        ).toHaveLength(0);
      }
    }
  });

  it('2. clips strictly to visible walkable tiles (never walls/explored/hidden) and drifts smoothly & deterministically across t = 0, 0.7, 1.4, 2.8 & degenerate times', () => {
    const theme1 = FLOOR_THEMES[1];
    const originX = 100;
    const originY = 80;
    const tileSize = 48;
    const maxDrift = tileSize * 0.44;
    const expectedMoteR = Math.max(0.85, (1.45 * tileSize) / TILE_METRICS.size);
    const expectedHaloR = expectedMoteR * 2.2;

    const visWalkA = makeCell(2, 2, { walkable: true, fog: 'visible', hasLantern: true });
    const visWalkB = makeCell(3, 2, { walkable: true, fog: 'visible', marker: 'none' });
    const visWalkC = makeCell(2, 3, { walkable: true, fog: 'visible', marker: 'none' });
    const mixedCells: readonly DungeonRenderCell[] = [
      visWalkA,
      visWalkB,
      visWalkC,
      makeCell(1, 2, { walkable: false, fog: 'visible', hasLantern: true }),
      makeCell(4, 2, { walkable: false, fog: 'visible', marker: 'sanctuary' }),
      makeCell(3, 3, { walkable: true, fog: 'explored', marker: 'vault', hasLantern: true }),
      makeCell(4, 3, { walkable: true, fog: 'explored', marker: 'none' }),
      makeCell(1, 3, { walkable: true, fog: 'hidden', marker: 'entrance', hasLantern: true }),
      makeCell(0, 0, { walkable: false, fog: 'hidden', marker: 'none' }),
    ];

    // 2a. Strict clipping to visible walkable tiles within emitter envelope, horizontally run-merged
    const clipRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(clipRec.ctx, mixedCells, originX, originY, tileSize, theme1, 0.7);
    expect(clipRec.counts.clip).toBe(1);
    const expectedMergedRects: readonly RecordedRectGeom[] = [
      {
        x: originX + visWalkA.x * tileSize,
        y: originY + visWalkA.y * tileSize,
        w: tileSize * 2,
        h: tileSize,
      },
      {
        x: originX + visWalkC.x * tileSize,
        y: originY + visWalkC.y * tileSize,
        w: tileSize,
        h: tileSize,
      },
    ];
    expect(clipRec.clips[0]?.rects).toEqual(expectedMergedRects);
    const coveredKeys = new Set<string>();
    for (const r of clipRec.clips[0]?.rects ?? []) {
      const cols = Math.round(r.w / tileSize);
      expect(cols).toBeGreaterThanOrEqual(1);
      expect(r.w).toBeCloseTo(cols * tileSize, 4);
      expect(r.h).toBeCloseTo(tileSize, 4);
      const gx0 = Math.round((r.x - originX) / tileSize);
      const gy = Math.round((r.y - originY) / tileSize);
      for (let dx = 0; dx < cols; dx += 1) {
        coveredKeys.add(`${gx0 + dx},${gy}`);
      }
    }
    expect(coveredKeys).toEqual(
      new Set([`${visWalkA.x},${visWalkA.y}`, `${visWalkB.x},${visWalkB.y}`, `${visWalkC.x},${visWalkC.y}`]),
    );

    // Wall/explored/hidden lantern/landmark cells must NEVER become emitters:
    // every single mote stays strictly inside [cx - maxDrift, cx + maxDrift] x [cy - maxDrift, cy + maxDrift] of visWalkA
    const expectedCx = originX + (visWalkA.x + 0.5) * tileSize;
    const expectedCy = originY + (visWalkA.y + 0.5) * tileSize;
    expect(clipRec.fills.length).toBeGreaterThanOrEqual(4);
    for (const f of clipRec.fills) {
      const a = f.arcs[0];
      expect(a).toBeDefined();
      if (a !== undefined) {
        expect(Math.abs(a.x - expectedCx)).toBeLessThanOrEqual(maxDrift + 1e-6);
        expect(Math.abs(a.y - expectedCy)).toBeLessThanOrEqual(maxDrift + 1e-6);
        if (f.style === theme1.palette.lanternCorePrimary) {
          expect(a.r).toBeCloseTo(expectedHaloR, 6);
        } else {
          expect(f.style).toBe(theme1.palette.lanternCoreBright);
          expect(a.r).toBeCloseTo(expectedMoteR, 6);
        }
      }
    }

    // 2b. Smooth deterministic drifting across t = 0, 0.7, 1.4, 2.8
    const singleEmitter: readonly DungeonRenderCell[] = [visWalkA];
    const sampleCorePositions = (t: number): readonly { readonly x: number; readonly y: number }[] => {
      const rec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(rec.ctx, singleEmitter, originX, originY, tileSize, theme1, t);
      expect(rec.getSaveDepth()).toBe(0);
      const cores = rec.fills.filter((f) => f.style === theme1.palette.lanternCoreBright);
      return cores.map((f) => ({
        x: f.arcs[0]?.x ?? Number.NaN,
        y: f.arcs[0]?.y ?? Number.NaN,
      }));
    };

    const p0 = sampleCorePositions(0);
    const p07 = sampleCorePositions(0.7);
    const p14 = sampleCorePositions(1.4);
    const p28 = sampleCorePositions(2.8);

    for (const pts of [p0, p07, p14, p28]) {
      expect(pts.length).toBeGreaterThanOrEqual(2);
      expect(pts.length).toBeLessThanOrEqual(3);
      for (const pt of pts) {
        expect(Number.isFinite(pt.x) && Number.isFinite(pt.y)).toBe(true);
        expect(Math.abs(pt.x - expectedCx)).toBeLessThanOrEqual(maxDrift + 1e-6);
        expect(Math.abs(pt.y - expectedCy)).toBeLessThanOrEqual(maxDrift + 1e-6);
      }
    }

    // All 4 timestamps produce distinct drifting mote positions
    const serialize = (pts: readonly { readonly x: number; readonly y: number }[]): string =>
      pts.map((pt) => `${pt.x.toFixed(2)},${pt.y.toFixed(2)}`).join('|');
    expect(new Set([serialize(p0), serialize(p07), serialize(p14), serialize(p28)]).size).toBe(4);

    // Deterministic repeatability at identical timestamp
    expect(sampleCorePositions(0.7)).toEqual(p07);

    // 2c. Degenerate times (NaN, +Infinity, -Infinity, -0) degrade deterministically to t = 0 without throwing
    const refZero = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(refZero.ctx, singleEmitter, originX, originY, tileSize, theme1, 0);

    for (const badT of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0]) {
      const badRec = createRecordingCtx();
      expect(() =>
        drawCourtyardLanternMotesOverlay(badRec.ctx, singleEmitter, originX, originY, tileSize, theme1, badT),
      ).not.toThrow();
      expect(badRec.getSaveDepth()).toBe(0);
      expect(badRec.fills).toEqual(refZero.fills);
    }

    // Negative finite time renders cleanly without NaN coords or alphas
    const negRec = createRecordingCtx();
    expect(() =>
      drawCourtyardLanternMotesOverlay(negRec.ctx, singleEmitter, originX, originY, tileSize, theme1, -1.25),
    ).not.toThrow();
    expect(negRec.fills.length).toBeGreaterThanOrEqual(4);
    for (const f of negRec.fills) {
      expect(Number.isFinite(f.alpha) && f.alpha > 0).toBe(true);
      const a = f.arcs[0];
      expect(a !== undefined && Number.isFinite(a.x) && Number.isFinite(a.y) && a.r > 0).toBe(true);
      if (a !== undefined) {
        expect(Math.abs(a.x - expectedCx)).toBeLessThanOrEqual(maxDrift + 1e-6);
        expect(Math.abs(a.y - expectedCy)).toBeLessThanOrEqual(maxDrift + 1e-6);
      }
    }
  });

  it('3. satisfies WCAG 2.1 AA contrast (>= 4.5:1), visual restraint (halo lum <= 0.032/0.035 over 1F floorBase/floorWash), and strict 1F palette parity', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const allowedStyles = new Set([p1.lanternCorePrimary, p1.lanternCoreBright]);
    const haloRgb = hexToRgb(p1.lanternCorePrimary);
    const floorBaseRgb = hexToRgb(p1.floorBase);
    const floorWashRgb = hexToRgb(p1.floorWash);

    const focalOnly: readonly DungeonRenderCell[] = [makeCell(3, 3, { hasLantern: true })];
    const playerOnly: readonly DungeonRenderCell[] = [makeCell(3, 3, { marker: 'none' })];

    let maxFocalHaloAlpha = 0;
    let maxFocalCoreAlpha = 0;
    let maxPlayerHaloAlpha = 0;
    let maxPlayerCoreAlpha = 0;

    // Dense 42-step sweep across the entire 4.2s cycle to capture peak envelope alphas
    for (let step = 0; step < 42; step += 1) {
      const t = step * 0.1;

      const fRec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(fRec.ctx, focalOnly, 0, 0, 48, theme1, t);
      expect(extractUniqueRgba(fRec.styles)).toEqual([]);
      for (const f of fRec.fills) {
        expect(allowedStyles.has(f.style), `unexpected custom style literal: ${f.style}`).toBe(true);
        if (f.style === p1.lanternCorePrimary) {
          if (f.alpha > maxFocalHaloAlpha) maxFocalHaloAlpha = f.alpha;
        } else if (f.style === p1.lanternCoreBright) {
          if (f.alpha > maxFocalCoreAlpha) maxFocalCoreAlpha = f.alpha;
        }
      }

      const pRec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(pRec.ctx, playerOnly, 0, 0, 48, theme1, t, 3, 3);
      expect(extractUniqueRgba(pRec.styles)).toEqual([]);
      for (const f of pRec.fills) {
        expect(allowedStyles.has(f.style), `unexpected custom style literal: ${f.style}`).toBe(true);
        if (f.style === p1.lanternCorePrimary) {
          if (f.alpha > maxPlayerHaloAlpha) maxPlayerHaloAlpha = f.alpha;
        } else if (f.style === p1.lanternCoreBright) {
          if (f.alpha > maxPlayerCoreAlpha) maxPlayerCoreAlpha = f.alpha;
        }
      }
    }

    // Both focal and player emit genuinely visible yet restrained alphas within spec bounds
    expect(maxFocalHaloAlpha).toBeGreaterThan(0.08);
    expect(maxFocalHaloAlpha).toBeLessThanOrEqual(0.14);
    expect(maxFocalCoreAlpha).toBeGreaterThan(0.24);
    expect(maxFocalCoreAlpha).toBeLessThanOrEqual(0.42);
    expect(maxPlayerHaloAlpha).toBeGreaterThan(0.05);
    expect(maxPlayerHaloAlpha).toBeLessThan(maxFocalHaloAlpha);
    expect(maxPlayerCoreAlpha).toBeGreaterThan(0.18);
    expect(maxPlayerCoreAlpha).toBeLessThan(maxFocalCoreAlpha);

    // Peak halo blended luminance over 1F floorBase & floorWash MUST stay <= 0.032 (and <= 0.035)
    const blendedOverBase = blendRgb(haloRgb, floorBaseRgb, maxFocalHaloAlpha);
    const blendedOverWash = blendRgb(haloRgb, floorWashRgb, maxFocalHaloAlpha);
    const lumOverBase = rgbLuminance(blendedOverBase);
    const lumOverWash = rgbLuminance(blendedOverWash);
    expect(lumOverBase).toBeLessThanOrEqual(0.032);
    expect(lumOverWash).toBeLessThanOrEqual(0.032);

    // All foreground HUD/creature/marker tokens MUST strictly clear >= 4.5:1 WCAG 2.1 AA
    const fgTokens: readonly (readonly [string, string])[] = [
      ['textPrimary', PALETTE.textPrimary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['foeOchre', PALETTE.foeOchre],
      ['jadeBright', PALETTE.jadeBright],
    ];
    for (const [label, hex] of fgTokens) {
      const fgLum = rgbLuminance(hexToRgb(hex));
      expect(
        lumContrast(fgLum, lumOverBase),
        `${label} (${hex}) vs 1F floorBase + peak halo must clear >= 4.5:1`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        lumContrast(fgLum, lumOverWash),
        `${label} (${hex}) vs 1F floorWash + peak halo must clear >= 4.5:1`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('4. incurs zero staticCanvas rebakes, zero vignetteCanvas rebakes, and zero WITH_ALPHA_CACHE churn across 5 animated 1F timestamps', () => {
    activeDom = installSpyDom();
    const main = createRecordingCtx();
    const view1F = buildFloorRoomView(1, {
      playerX: 4,
      playerY: 3,
      withCourtyardLandmarks: true,
    });

    // Frame 0: warm static & vignette offscreen caches
    drawDungeonViewport(main.ctx, view1F, VIEWPORT.width, VIEWPORT.height, 0, {
      skipPlayerToken: true,
    });
    expect(main.getSaveDepth()).toBe(0);

    const staticCanvas = activeDom.findStaticCanvas();
    const vignetteCanvas = activeDom.findVignetteCanvas();
    expect(staticCanvas).toBeDefined();
    expect(vignetteCanvas).toBeDefined();

    const timestamps = [0.15, 0.72, 1.45, 2.33, 3.41] as const;
    let baselineRgba: string[] | null = null;
    const coordSnapshots: string[] = [];
    const p1 = FLOOR_THEMES[1].palette;

    for (const t of timestamps) {
      staticCanvas?.handle.reset();
      vignetteCanvas?.handle.reset();
      main.reset();

      drawDungeonViewport(main.ctx, view1F, VIEWPORT.width, VIEWPORT.height, t, {
        skipPlayerToken: true,
      });

      expect(main.getSaveDepth(), `t=${t}: saveDepth === 0`).toBe(0);
      expect(main.ctx.globalAlpha, `t=${t}: globalAlpha === 1`).toBe(1);
      expect(staticCanvas?.handle.counts.fillRect, `t=${t}: 0 static fillRects`).toBe(0);
      expect(staticCanvas?.handle.counts.fill, `t=${t}: 0 static fills`).toBe(0);
      expect(staticCanvas?.handle.counts.stroke, `t=${t}: 0 static strokes`).toBe(0);
      expect(vignetteCanvas?.handle.counts.fillRect, `t=${t}: 0 vignette fillRects`).toBe(0);

      const moteCoreFills = main.fills.filter(
        (f) => f.style === p1.lanternCoreBright && f.arcs.length === 1,
      );
      expect(moteCoreFills.length, `t=${t}: live 1F mote cores emitted`).toBeGreaterThanOrEqual(8);
      coordSnapshots.push(
        moteCoreFills
          .map((f) => `${(f.arcs[0]?.x ?? 0).toFixed(1)},${(f.arcs[0]?.y ?? 0).toFixed(1)}`)
          .join(';'),
      );

      const rgbaTokens = extractUniqueRgba(main.styles);
      if (baselineRgba === null) {
        baselineRgba = rgbaTokens;
      } else {
        expect(rgbaTokens, `t=${t}: 0 WITH_ALPHA_CACHE churn`).toEqual(baselineRgba);
      }
    }

    // Confirm animation actually drifted across the 5 frames (non-static)
    expect(new Set(coordSnapshots).size).toBeGreaterThanOrEqual(4);
  });

  it('5. hardens globalAlpha across non-snapshotting stubs, all 3 hostile modes, and mid-draw fill throw unwind', () => {
    const theme1 = FLOOR_THEMES[1];
    const cells: readonly DungeonRenderCell[] = [
      makeCell(2, 2, { hasLantern: true }),
      makeCell(3, 2, { marker: 'none' }),
    ];

    // 5a. Non-snapshotting stub restores callerAlpha cleanly
    for (const callerAlpha of [1, 0.78, 0.55] as const) {
      const rec = createRecordingCtx({
        initialAlpha: callerAlpha,
        nonSnapshottingSaveRestore: true,
      });
      drawCourtyardLanternMotesOverlay(rec.ctx, cells, 24, 24, 48, theme1, 0.65, 3, 2, 640, 480);
      expect(rec.ctx.globalAlpha, `callerAlpha=${callerAlpha}: must restore globalAlpha`).toBeCloseTo(
        callerAlpha,
        6,
      );
      expect(rec.counts.save).toBe(rec.counts.restore);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.fills.length).toBeGreaterThanOrEqual(8);
      for (const f of rec.fills) {
        expect(f.alpha).toBeLessThan(callerAlpha);
      }
    }

    // 5b. All 3 hostile globalAlpha modes tolerate direct helper & 1F viewport without throwing
    const hostileModes: readonly HostileGlobalAlphaMode[] = [
      'readonly-getter',
      'throwing-getter-and-setter',
      'throwing-setter-only',
    ];
    activeDom = installSpyDom();
    for (const mode of hostileModes) {
      const directRec = createRecordingCtx({
        initialAlpha: 0.82,
        nonSnapshottingSaveRestore: true,
        hostileMode: mode,
      });
      expect(
        () => drawCourtyardLanternMotesOverlay(directRec.ctx, cells, 24, 24, 48, theme1, 0.65, 3, 2, 640, 480),
        `${mode}: direct drawCourtyardLanternMotesOverlay`,
      ).not.toThrow();
      expect(directRec.counts.save).toBe(directRec.counts.restore);
      expect(directRec.getSaveDepth()).toBe(0);
      expect(directRec.fills.length).toBeGreaterThanOrEqual(8);

      disposeTileCaches();
      const vpRec = createRecordingCtx({
        initialAlpha: 0.82,
        nonSnapshottingSaveRestore: true,
        includeDrawImage: true,
        hostileMode: mode,
      });
      expect(
        () =>
          drawDungeonViewport(
            vpRec.ctx,
            buildFloorRoomView(1, { playerX: 4, playerY: 3, withCourtyardLandmarks: true }),
            VIEWPORT.width,
            VIEWPORT.height,
            0.65,
          ),
        `${mode}: 1F drawDungeonViewport`,
      ).not.toThrow();
      expect(vpRec.counts.save).toBe(vpRec.counts.restore);
      expect(vpRec.getSaveDepth()).toBe(0);
      expect(
        vpRec.fills.filter((f) => f.style === theme1.palette.lanternCoreBright && f.arcs.length === 1).length,
        `${mode}: 1F drawDungeonViewport must still emit live courtyard motes`,
      ).toBeGreaterThanOrEqual(8);
    }

    // 5c. Mid-draw fill throw while alpha is mutated: unwinds save/restore, globalAlpha & scratch array
    const callerAlpha = 0.8;
    const writableThrowRec = createRecordingCtx({
      initialAlpha: callerAlpha,
      nonSnapshottingSaveRestore: true,
      throwOnMutatedFill: true,
    });
    expect(() =>
      drawCourtyardLanternMotesOverlay(writableThrowRec.ctx, cells, 24, 24, 48, theme1, 0.65, 3, 2),
    ).toThrow('simulated courtyard mote fill failure');
    const alphaAtThrowWritable = writableThrowRec.getAlphaAtThrow();
    expect(alphaAtThrowWritable).not.toBeNull();
    expect(Math.abs((alphaAtThrowWritable ?? callerAlpha) - callerAlpha)).toBeGreaterThan(1e-4);
    expect(writableThrowRec.counts.save).toBe(writableThrowRec.counts.restore);
    expect(writableThrowRec.getSaveDepth()).toBe(0);
    expect(writableThrowRec.ctx.globalAlpha).toBeCloseTo(callerAlpha, 6);

    // Hostile throwing setter during mid-draw throw unwind: original draw error preserved & restore balanced
    const hostileThrowRec = createRecordingCtx({
      initialAlpha: callerAlpha,
      nonSnapshottingSaveRestore: true,
      hostileMode: 'throwing-setter-only',
      throwOnMutatedFill: true,
    });
    expect(() =>
      drawCourtyardLanternMotesOverlay(hostileThrowRec.ctx, cells, 24, 24, 48, theme1, 0.65, 3, 2),
    ).toThrow('simulated courtyard mote fill failure');
    const alphaAtThrowHostile = hostileThrowRec.getAlphaAtThrow();
    expect(alphaAtThrowHostile).not.toBeNull();
    expect(Math.abs((alphaAtThrowHostile ?? callerAlpha) - callerAlpha)).toBeGreaterThan(1e-4);
    expect(hostileThrowRec.getSetterThrowsAfterDrawError()).toBeGreaterThan(0);
    expect(hostileThrowRec.counts.save).toBe(hostileThrowRec.counts.restore);
    expect(hostileThrowRec.getSaveDepth()).toBe(0);

    // Follow-up clean call confirms scratch buffer was fully cleared in finally (only tile (5,5), zero stale entries)
    const afterThrowRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      afterThrowRec.ctx,
      [makeCell(5, 5, { marker: 'vault' })],
      0,
      0,
      48,
      theme1,
      0.65,
    );
    const tilesAfterThrow = new Set(
      afterThrowRec.fills.map((f) => {
        const a = f.arcs[0];
        return a !== undefined ? `${Math.floor(a.x / 48)},${Math.floor(a.y / 48)}` : 'none';
      }),
    );
    expect(tilesAfterThrow).toEqual(new Set(['5,5']));
  });

  it('6. enforces 8-emitter cap, pre-cap off-screen culling, Loop 1 lantern/landmark dedup + priority over player, and extreme/dirty guards', () => {
    const theme1 = FLOOR_THEMES[1];
    const tileSize = 48;

    const tileKeyOfFill = (f: RecordedFillOp): string => {
      const a = f.arcs[0];
      if (a === undefined) return 'none';
      return `${Math.floor(a.x / tileSize)},${Math.floor(a.y / tileSize)}`;
    };

    // 6a. 11 visible lantern/landmark tiles + duplicate at integer (2, 1) (Loop 1 dedup)
    //     + non-overlapping visible player at (1, 4) -> strictly capped at 8 emitters,
    //     non-overlapping player excluded (lantern/landmark priority proven), ZERO duplicate emitters.
    const manyCourtyardCells: DungeonRenderCell[] = [
      // Duplicate emitter at integer (2, 1) with fractional offset to exercise Loop 1 dedup directly
      makeCell(2, 1, { hasLantern: true }),
      makeCell(2.04, 1.02, { marker: 'sanctuary' }),
    ];
    const landmarkVariants: readonly { readonly marker?: RoomMarker; readonly hasLantern?: boolean }[] = [
      { hasLantern: true },
      { marker: 'sanctuary' },
      { marker: 'relic' },
      { marker: 'vault' },
      { marker: 'entrance' },
    ];
    for (let i = 0; i < 10; i += 1) {
      const spec = landmarkVariants[i % landmarkVariants.length] ?? { hasLantern: true };
      manyCourtyardCells.push(makeCell(i + 3, 1, spec));
    }
    manyCourtyardCells.push(makeCell(1, 4, { marker: 'none' }));

    const capRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(capRec.ctx, manyCourtyardCells, 0, 0, tileSize, theme1, 0.72, 1, 4, 1600, 600);
    expect(capRec.getSaveDepth()).toBe(0);

    const fillsByTile = new Map<string, number>();
    for (const f of capRec.fills) {
      const key = tileKeyOfFill(f);
      fillsByTile.set(key, (fillsByTile.get(key) ?? 0) + 1);
    }
    expect(fillsByTile.size).toBe(8);
    // Loop 1 duplicate at (2, 1) emits at most 3 motes * 2 fills (halo + core) = 6 fills — NEVER doubled to 12
    expect(fillsByTile.get('2,1')).toBeGreaterThanOrEqual(4);
    expect(fillsByTile.get('2,1')).toBeLessThanOrEqual(6);
    // Lantern/landmark emitters take priority over non-overlapping player when 8 emitters saturate the cap
    expect(fillsByTile.has('1,4')).toBe(false);

    // 6b. 2 lantern/landmark tiles + overlapping player tile vs non-overlapping player tile
    //     Use an odd-parity plain floor tile (2, 3) (non-plinth anchor) to isolate Loop 2 player behavior.
    const twoLandmarksPlusFloor: readonly DungeonRenderCell[] = [
      makeCell(1, 1, { hasLantern: true }),
      makeCell(4, 1, { marker: 'entrance' }),
      makeCell(2, 3, { marker: 'none' }),
    ];
    const noPlayerRefRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(noPlayerRefRec.ctx, twoLandmarksPlusFloor, 0, 0, tileSize, theme1, 0.72, undefined, undefined, 640, 480);

    const overlapRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(overlapRec.ctx, twoLandmarksPlusFloor, 0, 0, tileSize, theme1, 0.72, 1, 1, 640, 480);
    const overlapFillsByTile = new Map<string, number>();
    for (const f of overlapRec.fills) {
      const key = tileKeyOfFill(f);
      overlapFillsByTile.set(key, (overlapFillsByTile.get(key) ?? 0) + 1);
    }
    expect(new Set(overlapFillsByTile.keys())).toEqual(new Set(['1,1', '4,1']));
    // Non-vacuous Loop 2 dedup proof: overlapping player at (1,1) MUST NOT emit a duplicate emitter on (1,1)
    expect(overlapFillsByTile.get('1,1')).toBeGreaterThanOrEqual(4);
    expect(overlapFillsByTile.get('1,1')).toBeLessThanOrEqual(6);
    expect(overlapRec.fills).toHaveLength(noPlayerRefRec.fills.length);

    const distinctRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(distinctRec.ctx, twoLandmarksPlusFloor, 0, 0, tileSize, theme1, 0.72, 2, 3, 640, 480);
    const distinctTiles = new Set(distinctRec.fills.map(tileKeyOfFill));
    expect(distinctTiles).toEqual(new Set(['1,1', '4,1', '2,3']));
    expect(distinctRec.fills.length).toBeGreaterThan(noPlayerRefRec.fills.length);

    // 6c. Pre-cap off-screen culling: 9 (>= MAX_COURTYARD_MOTE_EMITTERS = 8) off-screen tiles placed AHEAD
    //     of 2 on-screen tiles MUST be culled before cap so both on-screen tiles render.
    const vpW = 320;
    const vpH = 240;
    const offAndOnCells: readonly DungeonRenderCell[] = [
      // 9 far off-screen lantern/landmark tiles beyond 1.4 * 48 = 67.2px margin
      makeCell(-5, 1, { hasLantern: true }),
      makeCell(-6, 2, { marker: 'sanctuary' }),
      makeCell(-7, 3, { marker: 'relic' }),
      makeCell(-8, 1, { marker: 'vault' }),
      makeCell(12, 1, { marker: 'entrance' }),
      makeCell(13, 2, { hasLantern: true }),
      makeCell(14, 3, { marker: 'sanctuary' }),
      makeCell(2, 10, { marker: 'vault' }),
      makeCell(3, 11, { hasLantern: true }),
      // 2 on-screen visible tiles AFTER the 9 off-screen tiles
      makeCell(2, 2, { hasLantern: true }),
      makeCell(4, 2, { marker: 'sanctuary' }),
      // Far off-screen player cell
      makeCell(20, 20, { marker: 'none' }),
    ];
    const cullRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(cullRec.ctx, offAndOnCells, 0, 0, tileSize, theme1, 0.72, 20, 20, vpW, vpH);
    const culledTiles = new Set(cullRec.fills.map(tileKeyOfFill));
    expect(culledTiles).toEqual(new Set(['2,2', '4,2']));

    // 6d. Extreme finite overflow guards, clipRectCount === 0 unclipped-fallback guard,
    //     baseAlpha <= 0 early-out, and dirty / fractional / NaN player coordinate resilience.
    const overflowTileRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      overflowTileRec.ctx,
      [makeCell(1, 1, { hasLantern: true })],
      0,
      0,
      1.2e308,
      theme1,
      0.72,
      1,
      1,
    );
    expect(overflowTileRec.fills).toHaveLength(0);
    expect(overflowTileRec.getSaveDepth()).toBe(0);

    const overflowOriginRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      overflowOriginRec.ctx,
      [makeCell(0, 0, { hasLantern: true })],
      -Number.MAX_VALUE,
      0,
      1e307,
      theme1,
      0.72,
    );
    expect(overflowOriginRec.fills).toHaveLength(0);
    // Proves cx - reach finiteness guard rejected the emitter BEFORE ctx.save()/clip setup (rx and rx+tileSize are finite)
    expect(overflowOriginRec.counts.save).toBe(0);
    expect(overflowOriginRec.getSaveDepth()).toBe(0);

    // Single-read TOCTOU immunity on single cell + direct clipRectCount === 0 guard (off-screen apron emitter
    // with zero on-screen walkable clip rects): NEVER draw unclipped
    let walkableReads = 0;
    const disappearingCell: DungeonRenderCell = {
      x: 2,
      y: 2,
      get walkable(): boolean {
        walkableReads += 1;
        return walkableReads <= 1;
      },
      fog: 'visible',
      marker: 'sanctuary',
      hasLantern: true,
    };
    const singleSnapRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(singleSnapRec.ctx, [disappearingCell], 0, 0, tileSize, theme1, 0.72);
    expect(walkableReads).toBe(1);
    expect(singleSnapRec.getSaveDepth()).toBe(0);

    const zeroClipRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      zeroClipRec.ctx,
      [makeCell(10, 2, { hasLantern: true })],
      0,
      0,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      10 * tileSize,
      480,
    );
    expect(zeroClipRec.counts.clip).toBe(0);
    expect(zeroClipRec.fills).toHaveLength(0);
    expect(zeroClipRec.getSaveDepth()).toBe(0);

    // baseAlpha <= 0 skips save, clip & fill passes cleanly
    const zeroAlphaRec = createRecordingCtx({ initialAlpha: 0 });
    drawCourtyardLanternMotesOverlay(
      zeroAlphaRec.ctx,
      [makeCell(2, 2, { hasLantern: true })],
      0,
      0,
      tileSize,
      theme1,
      0.72,
    );
    expect(zeroAlphaRec.fills).toHaveLength(0);
    expect(zeroAlphaRec.counts.clip).toBe(0);
    expect(zeroAlphaRec.counts.save).toBe(0);
    expect(zeroAlphaRec.getSaveDepth()).toBe(0);

    // Dirty player targets (wall / explored / hidden) and NaN/fractional player coords never emit rogue motes
    const dirtyPlayerCells: readonly DungeonRenderCell[] = [
      makeCell(1, 1, { walkable: false, fog: 'visible', marker: 'none' }),
      makeCell(2, 1, { walkable: true, fog: 'explored', marker: 'none' }),
      makeCell(3, 1, { walkable: true, fog: 'hidden', marker: 'none' }),
      makeCell(4, 1, { walkable: true, fog: 'visible', marker: 'none' }),
    ];
    for (const [px, py, expectedCount] of [
      [1, 1, 0],
      [2, 1, 0],
      [3, 1, 0],
      [Number.NaN, 1, 0],
      [4.2, 0.9, 1],
    ] as const) {
      const rec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(rec.ctx, dirtyPlayerCells, 0, 0, tileSize, theme1, 0.72, px, py, 640, 480);
      const emittedTiles = new Set(rec.fills.map(tileKeyOfFill));
      expect(emittedTiles.size, `player=(${px},${py})`).toBe(expectedCount);
      expect(rec.getSaveDepth()).toBe(0);
    }

    // 6e. releaseTileFloorCache cleans scratch safely and subsequent overlay call still works
    releaseTileFloorCache();
    const postReleaseRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      postReleaseRec.ctx,
      [makeCell(2, 2, { marker: 'relic' })],
      0,
      0,
      tileSize,
      theme1,
      0.5,
    );
    expect(postReleaseRec.fills.length).toBeGreaterThanOrEqual(4);
    expect(postReleaseRec.getSaveDepth()).toBe(0);
  });
});
