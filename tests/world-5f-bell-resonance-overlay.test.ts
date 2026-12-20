import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE, hexToRgb } from '../src/render/palette';
import {
  BELL_RESONANCE_CHIME_WAVE,
  disposeTileCaches,
  drawBellGalleryResonanceOverlay,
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

interface RecordedStrokeOp {
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly arcs: readonly RecordedArcGeom[];
}

interface RecordedClipOp {
  readonly rects: readonly RecordedRectGeom[];
}

interface StubCtxOptions {
  readonly initialAlpha?: number;
  readonly nonSnapshottingSaveRestore?: boolean;
  readonly hostileMode?: HostileGlobalAlphaMode;
  readonly throwOnMutatedStroke?: boolean;
  readonly includeDrawImage?: boolean;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokes: RecordedStrokeOp[];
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
  const throwOnMutatedStroke = options.throwOnMutatedStroke ?? false;
  const includeDrawImage = options.includeDrawImage ?? true;

  const strokes: RecordedStrokeOp[] = [];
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
      counts.fill += 1;
      styles.push(toStyleLabel(fillStyle));
    },
    stroke(): void {
      if (throwOnMutatedStroke) {
        const activeAlpha = hostileMode !== undefined ? attemptedAlpha : globalAlpha;
        if (Math.abs(activeAlpha - initialAlpha) > 1e-4) {
          alphaAtThrow = activeAlpha;
          drawErrorThrown = true;
          throw new Error('simulated bell resonance stroke failure');
        }
      }
      counts.stroke += 1;
      const label = toStyleLabel(strokeStyle);
      styles.push(label);
      strokes.push({
        style: label,
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        arcs: pendingArcs.slice(),
      });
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
    strokes,
    clips,
    styles,
    counts,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getAlphaAtThrow: () => alphaAtThrow,
    getSetterThrowsAfterDrawError: () => setterThrowsAfterDrawError,
    reset: () => {
      strokes.length = 0;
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
    readonly withFocalMarkers?: boolean;
  } = {},
): DungeonRenderView {
  const width = 9;
  const height = 7;
  const cells: DungeonRenderCell[] = [];
  const withMarkers = opts.withFocalMarkers ?? false;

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
      if (withMarkers && !isBorder && fog === 'visible') {
        if (x === 2 && y === 2) marker = 'altar';
        else if (x === 6 && y === 2) marker = 'boss';
        else if (x === 4 && y === 4) marker = 'exit';
      }
      cells.push({
        x,
        y,
        walkable: !isBorder,
        fog,
        marker,
        hasLantern: false,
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

describe('[WORLD-VIS-5F] 5F「幽鸣钟廊」Live Acoustic Resonance Pulse Overlay', () => {
  it('1. 5F-only isolation: renders acoustic resonance arcs strictly on Floor 5 (direct helper & drawDungeonViewport) and emits 0 ops on Floors 1..4 or invalid inputs', () => {
    const theme5 = FLOOR_THEMES[5];
    const focalCells: readonly DungeonRenderCell[] = [
      makeCell(2, 2, { marker: 'altar' }),
      makeCell(4, 2, { marker: 'boss' }),
    ];

    // 1a. Direct helper emits accentBright arc strokes on Floor 5
    const rec5 = createRecordingCtx();
    drawBellGalleryResonanceOverlay(rec5.ctx, focalCells, 40, 40, 48, theme5, 0.75, 2, 2, 640, 480);
    expect(rec5.getSaveDepth()).toBe(0);
    expect(rec5.counts.save).toBe(rec5.counts.restore);
    expect(rec5.strokes.length).toBeGreaterThanOrEqual(4);
    for (const s of rec5.strokes) {
      expect(s.style).toBe(BELL_RESONANCE_CHIME_WAVE);
      expect(s.lineCap).toBe('round');
      expect(s.arcs.length).toBeGreaterThanOrEqual(4);
    }

    // 1b. Direct helper emits ZERO ops on Floors 1..4
    for (const floor of [1, 2, 3, 4] as const) {
      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(
        rec.ctx,
        focalCells,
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
      expect(rec.strokes, `Floor ${floor} must emit 0 resonance strokes`).toHaveLength(0);
      expect(rec.counts.save, `Floor ${floor} must skip ctx.save`).toBe(0);
      expect(rec.counts.clip, `Floor ${floor} must skip ctx.clip`).toBe(0);
    }

    // 1c. Guard clauses: tileSize < 12, empty cells, non-finite origin/tileSize, missing accentBright, null ctx
    const guardCases: readonly { readonly label: string; readonly invoke: (ctx: CanvasRenderingContext2D) => void }[] = [
      {
        label: 'tileSize < 12',
        invoke: (ctx) => drawBellGalleryResonanceOverlay(ctx, focalCells, 0, 0, 11.5, theme5, 0.5, 2, 2),
      },
      {
        label: 'tileSize NaN',
        invoke: (ctx) => drawBellGalleryResonanceOverlay(ctx, focalCells, 0, 0, Number.NaN, theme5, 0.5, 2, 2),
      },
      {
        label: 'empty visibleWalkableCells',
        invoke: (ctx) => drawBellGalleryResonanceOverlay(ctx, [], 0, 0, 48, theme5, 0.5, 2, 2),
      },
      {
        label: 'non-finite originX',
        invoke: (ctx) => drawBellGalleryResonanceOverlay(ctx, focalCells, Number.POSITIVE_INFINITY, 0, 48, theme5, 0.5, 2, 2),
      },
      {
        label: 'empty accentBright',
        invoke: (ctx) =>
          drawBellGalleryResonanceOverlay(
            ctx,
            focalCells,
            0,
            0,
            48,
            { ...theme5, palette: { ...theme5.palette, accentBright: '' } },
            0.5,
            2,
            2,
          ),
      },
    ];
    for (const c of guardCases) {
      const rec = createRecordingCtx();
      expect(() => c.invoke(rec.ctx), c.label).not.toThrow();
      expect(rec.strokes, `${c.label}: 0 strokes`).toHaveLength(0);
      expect(rec.counts.save, `${c.label}: 0 save`).toBe(0);
      expect(rec.getSaveDepth()).toBe(0);
    }
    expect(() =>
      drawBellGalleryResonanceOverlay(
        null as unknown as CanvasRenderingContext2D,
        focalCells,
        0,
        0,
        48,
        theme5,
        0.5,
      ),
    ).not.toThrow();

    // 1d. Full drawDungeonViewport with Spy DOM: Floors 1..4 emit 0 resonance strokes on main ctx; Floor 5 emits live arcs
    activeDom = installSpyDom();
    for (const floor of [1, 2, 3, 4, 5] as const) {
      disposeTileCaches();
      const vpRec = createRecordingCtx();
      const view = buildFloorRoomView(floor, { playerX: 4, playerY: 3, withFocalMarkers: false });
      drawDungeonViewport(vpRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.8, {
        skipPlayerToken: true,
      });
      expect(vpRec.getSaveDepth()).toBe(0);
      const accentArcStrokes = vpRec.strokes.filter(
        (s) => s.style === BELL_RESONANCE_CHIME_WAVE && s.arcs.length > 0,
      );
      if (floor === 5) {
        expect(
          accentArcStrokes.length,
          'Floor 5 drawDungeonViewport must render live acoustic resonance arcs on Pass 2c',
        ).toBeGreaterThanOrEqual(2);
      } else {
        expect(
          accentArcStrokes,
          `Floor ${floor} drawDungeonViewport must emit 0 bell resonance arcs`,
        ).toHaveLength(0);
      }
    }
  });

  it('2. clips strictly to visible walkable tiles (never walls/explored/hidden) and animates deterministically across t = 0, 0.45, 0.9, 1.8 & degenerate times', () => {
    const theme5 = FLOOR_THEMES[5];
    const originX = 100;
    const originY = 80;
    const tileSize = 48;

    const visWalkA = makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'altar' });
    const visWalkB = makeCell(3, 2, { walkable: true, fog: 'visible', marker: 'none' });
    const visWalkC = makeCell(2, 3, { walkable: true, fog: 'visible', marker: 'none' });
    const mixedCells: readonly DungeonRenderCell[] = [
      visWalkA,
      visWalkB,
      visWalkC,
      makeCell(1, 2, { walkable: false, fog: 'visible', marker: 'boss' }),
      makeCell(4, 2, { walkable: false, fog: 'visible', marker: 'none' }),
      makeCell(3, 3, { walkable: true, fog: 'explored', marker: 'exit' }),
      makeCell(4, 3, { walkable: true, fog: 'explored', marker: 'none' }),
      makeCell(1, 3, { walkable: true, fog: 'hidden', marker: 'altar' }),
      makeCell(0, 0, { walkable: false, fog: 'hidden', marker: 'none' }),
    ];

    // 2a. Strict clipping to visible walkable tiles only (horizontally run-length merged across adjacent (2,2)-(3,2))
    const clipRec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(clipRec.ctx, mixedCells, originX, originY, tileSize, theme5, 0.45);
    expect(clipRec.counts.clip).toBe(1);
    const expectedMergedRects = [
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
    // Wall/explored/hidden focal markers must NEVER become emitters
    const expectedCenterX = originX + (visWalkA.x + 0.5) * tileSize;
    const expectedCenterY = originY + (visWalkA.y + 0.5) * tileSize;
    for (const s of clipRec.strokes) {
      for (const a of s.arcs) {
        expect(a.x).toBeCloseTo(expectedCenterX, 5);
        expect(a.y).toBeCloseTo(expectedCenterY, 5);
      }
    }

    // 2b. Smooth deterministic animation across t = 0, 0.45, 0.9, 1.8
    const singleFocal: readonly DungeonRenderCell[] = [visWalkA];
    const samplePrimaryRadii = (t: number): number[] => {
      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(rec.ctx, singleFocal, originX, originY, tileSize, theme5, t);
      expect(rec.getSaveDepth()).toBe(0);
      // Primary rings have thicker lineWidth than secondary harmonic rings
      const maxLw = Math.max(...rec.strokes.map((s) => s.lineWidth));
      return rec.strokes
        .filter((s) => Math.abs(s.lineWidth - maxLw) < 1e-6)
        .map((s) => s.arcs[0]?.r ?? 0);
    };

    const r0 = samplePrimaryRadii(0);
    const r045 = samplePrimaryRadii(0.45);
    const r09 = samplePrimaryRadii(0.9);
    const r18 = samplePrimaryRadii(1.8);

    expect(r0.length).toBeGreaterThanOrEqual(1);
    expect(r045.length).toBeGreaterThanOrEqual(1);
    expect(r09.length).toBeGreaterThanOrEqual(1);
    expect(r18.length).toBeGreaterThanOrEqual(1);

    // Every emitted radius stays strictly within [minR, maxR]
    const minR = tileSize * 0.28;
    const maxR = tileSize * 1.55;
    for (const arr of [r0, r045, r09, r18]) {
      for (const r of arr) {
        expect(r).toBeGreaterThanOrEqual(minR - 1e-6);
        expect(r).toBeLessThanOrEqual(maxR + 1e-6);
      }
    }

    // Wave radii evolve deterministically across timestamps (0 != 0.45 != 0.9, and wave 0 at t=1.8 advances half cycle)
    expect(r0).not.toEqual(r045);
    expect(r045).not.toEqual(r09);
    expect(r0).not.toEqual(r09);
    expect(r0[0]).not.toBeCloseTo(r18[0] ?? -1, 3);

    // Deterministic repeatability at identical timestamp
    expect(samplePrimaryRadii(0.45)).toEqual(r045);

    // 2c. Degenerate times (NaN, Infinity, -Infinity, -0) degrade deterministically to t = 0 without throwing
    const refZero = createRecordingCtx();
    drawBellGalleryResonanceOverlay(refZero.ctx, singleFocal, originX, originY, tileSize, theme5, 0);

    for (const badT of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0]) {
      const badRec = createRecordingCtx();
      expect(() =>
        drawBellGalleryResonanceOverlay(badRec.ctx, singleFocal, originX, originY, tileSize, theme5, badT),
      ).not.toThrow();
      expect(badRec.getSaveDepth()).toBe(0);
      expect(badRec.strokes).toEqual(refZero.strokes);
    }

    // Negative finite time also renders cleanly without NaN radii/alphas
    const negRec = createRecordingCtx();
    expect(() =>
      drawBellGalleryResonanceOverlay(negRec.ctx, singleFocal, originX, originY, tileSize, theme5, -1.25),
    ).not.toThrow();
    expect(negRec.strokes.length).toBeGreaterThanOrEqual(2);
    for (const s of negRec.strokes) {
      expect(Number.isFinite(s.alpha) && s.alpha > 0).toBe(true);
      for (const a of s.arcs) {
        expect(Number.isFinite(a.r) && a.r > 0).toBe(true);
      }
    }
  });

  it('3. satisfies WCAG 2.1 AA + Machado P/D/T contrast (>= 4.5:1) & subtractive restraint (blended luminance <= 0.022 over 5F floorBase/floorWash, + Pass 3 < 0.06160, zero rgba churn)', () => {
    const theme5 = FLOOR_THEMES[5];
    const p5 = theme5.palette;
    const chimeRgb = hexToRgb(BELL_RESONANCE_CHIME_WAVE);
    const floorBaseRgb = hexToRgb(p5.floorBase);
    const floorWashRgb = hexToRgb(p5.floorWash);
    const amberRgb = hexToRgb(PALETTE.amberPrimary);

    const focalOnly: readonly DungeonRenderCell[] = [makeCell(3, 3, { marker: 'boss' })];
    const playerOnly: readonly DungeonRenderCell[] = [makeCell(3, 3, { marker: 'none' })];

    let maxFocalAlpha = 0;
    let maxPlayerAlpha = 0;

    // Dense 36-step sweep across the entire 3.6s cycle to capture true peak envelope alpha
    for (let step = 0; step < 36; step += 1) {
      const t = step * 0.1;

      const fRec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(fRec.ctx, focalOnly, 0, 0, 48, theme5, t);
      expect(extractUniqueRgba(fRec.styles)).toEqual([]);
      for (const s of fRec.strokes) {
        expect(s.style).toBe(BELL_RESONANCE_CHIME_WAVE);
        expect(s.lineWidth).toBeGreaterThanOrEqual(1.0);
        if (s.alpha > maxFocalAlpha) maxFocalAlpha = s.alpha;
      }

      const pRec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(pRec.ctx, playerOnly, 0, 0, 48, theme5, t, 3, 3);
      expect(extractUniqueRgba(pRec.styles)).toEqual([]);
      for (const s of pRec.strokes) {
        expect(s.style).toBe(BELL_RESONANCE_CHIME_WAVE);
        if (s.alpha > maxPlayerAlpha) maxPlayerAlpha = s.alpha;
      }
    }

    // Both focal and player emit genuinely visible subtractive chime-wave alphas, with focal stronger than player
    expect(maxFocalAlpha).toBeGreaterThan(0.7);
    expect(maxFocalAlpha).toBeLessThanOrEqual(0.78);
    expect(maxPlayerAlpha).toBeGreaterThan(0.5);
    expect(maxPlayerAlpha).toBeLessThan(maxFocalAlpha);

    // Peak blended luminance over 5F floorBase & floorWash MUST stay <= 0.022 and + Pass 3 (0.209) < 0.06160
    const blendedOverBase = blendRgb(chimeRgb, floorBaseRgb, maxFocalAlpha);
    const blendedOverWash = blendRgb(chimeRgb, floorWashRgb, maxFocalAlpha);
    const lumOverBase = rgbLuminance(blendedOverBase);
    const lumOverWash = rgbLuminance(blendedOverWash);
    expect(lumOverBase).toBeLessThanOrEqual(0.022);
    expect(lumOverWash).toBeLessThanOrEqual(0.022);
    const addLight = (bg: Rgb, light: Rgb, a: number): Rgb => ({
      r: Math.min(255, bg.r + light.r * a),
      g: Math.min(255, bg.g + light.g * a),
      b: Math.min(255, bg.b + light.b * a),
    });
    expect(rgbLuminance(addLight(blendedOverBase, amberRgb, 0.209))).toBeLessThan(0.0616);
    expect(rgbLuminance(addLight(blendedOverWash, amberRgb, 0.209))).toBeLessThan(0.0616);

    const machadoMatrices: readonly (readonly [
      string,
      readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]],
    ])[] = [
      ['Protanopia', [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]]],
      ['Deuteranopia', [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]]],
      ['Tritanopia', [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]]],
    ];
    const cvdLum = (
      rgb: Rgb,
      m: readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]],
    ): number => {
      const lr = channelToLinear(rgb.r);
      const lg = channelToLinear(rgb.g);
      const lb = channelToLinear(rgb.b);
      return (
        0.2126 * Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb)) +
        0.7152 * Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb)) +
        0.0722 * Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb))
      );
    };

    // All foreground HUD/creature/marker tokens MUST strictly clear >= 4.5:1 WCAG 2.1 AA + Machado P/D/T
    const fgTokens: readonly (readonly [string, string])[] = [
      ['textPrimary', PALETTE.textPrimary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['foeOchre', PALETTE.foeOchre],
      ['jadeBright', PALETTE.jadeBright],
    ];
    for (const [label, hex] of fgTokens) {
      const fgRgb = hexToRgb(hex);
      const fgLum = rgbLuminance(fgRgb);
      expect(
        lumContrast(fgLum, lumOverBase),
        `${label} (${hex}) vs 5F floorBase + peak resonance must clear >= 4.5:1`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        lumContrast(fgLum, lumOverWash),
        `${label} (${hex}) vs 5F floorWash + peak resonance must clear >= 4.5:1`,
      ).toBeGreaterThanOrEqual(4.5);
      for (const [mode, mat] of machadoMatrices) {
        expect(
          lumContrast(cvdLum(fgRgb, mat), cvdLum(blendedOverBase, mat)),
          `${label} (${hex}) [${mode}] vs 5F floorBase + peak resonance >= 4.5:1`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          lumContrast(cvdLum(fgRgb, mat), cvdLum(blendedOverWash, mat)),
          `${label} (${hex}) [${mode}] vs 5F floorWash + peak resonance >= 4.5:1`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('4. incurs zero staticCanvas rebakes, zero vignetteCanvas rebakes, and zero WITH_ALPHA_CACHE churn across 5 animated 5F timestamps', () => {
    activeDom = installSpyDom();
    const main = createRecordingCtx();
    const view5F = buildFloorRoomView(5, { playerX: 4, playerY: 3, withFocalMarkers: true });

    // Frame 0: warm static & vignette offscreen caches
    drawDungeonViewport(main.ctx, view5F, VIEWPORT.width, VIEWPORT.height, 0, {
      skipPlayerToken: true,
    });
    expect(main.getSaveDepth()).toBe(0);

    const staticCanvas = activeDom.findStaticCanvas();
    const vignetteCanvas = activeDom.findVignetteCanvas();
    expect(staticCanvas).toBeDefined();
    expect(vignetteCanvas).toBeDefined();

    const timestamps = [0.15, 0.62, 1.18, 1.95, 2.77] as const;
    let baselineRgba: string[] | null = null;
    const radiusSnapshots: string[] = [];

    for (const t of timestamps) {
      staticCanvas?.handle.reset();
      vignetteCanvas?.handle.reset();
      main.reset();

      drawDungeonViewport(main.ctx, view5F, VIEWPORT.width, VIEWPORT.height, t, {
        skipPlayerToken: true,
      });

      expect(main.getSaveDepth(), `t=${t}: saveDepth === 0`).toBe(0);
      expect(main.ctx.globalAlpha, `t=${t}: globalAlpha === 1`).toBe(1);
      expect(staticCanvas?.handle.counts.fillRect, `t=${t}: 0 static fillRects`).toBe(0);
      expect(staticCanvas?.handle.counts.fill, `t=${t}: 0 static fills`).toBe(0);
      expect(staticCanvas?.handle.counts.stroke, `t=${t}: 0 static strokes`).toBe(0);
      expect(vignetteCanvas?.handle.counts.fillRect, `t=${t}: 0 vignette fillRects`).toBe(0);

      const resonanceStrokes = main.strokes.filter(
        (s) => s.style === BELL_RESONANCE_CHIME_WAVE && s.arcs.length > 0,
      );
      expect(resonanceStrokes.length, `t=${t}: live 5F resonance strokes emitted`).toBeGreaterThanOrEqual(4);
      radiusSnapshots.push(
        resonanceStrokes
          .map((s) => (s.arcs[0]?.r ?? 0).toFixed(2))
          .join(','),
      );

      const rgbaTokens = extractUniqueRgba(main.styles);
      if (baselineRgba === null) {
        baselineRgba = rgbaTokens;
      } else {
        expect(rgbaTokens, `t=${t}: 0 WITH_ALPHA_CACHE churn`).toEqual(baselineRgba);
      }
    }

    // Confirm animation actually moved across the 5 frames (non-static)
    expect(new Set(radiusSnapshots).size).toBeGreaterThanOrEqual(4);
  });

  it('5. hardens globalAlpha across non-snapshotting stubs, all 3 hostile modes, and mid-draw stroke throw unwind', () => {
    const theme5 = FLOOR_THEMES[5];
    const cells: readonly DungeonRenderCell[] = [
      makeCell(2, 2, { marker: 'altar' }),
      makeCell(3, 2, { marker: 'none' }),
    ];

    // 5a. Non-snapshotting stub restores callerAlpha cleanly
    for (const callerAlpha of [1, 0.78, 0.55] as const) {
      const rec = createRecordingCtx({
        initialAlpha: callerAlpha,
        nonSnapshottingSaveRestore: true,
      });
      drawBellGalleryResonanceOverlay(rec.ctx, cells, 24, 24, 48, theme5, 0.65, 3, 2, 640, 480);
      expect(rec.ctx.globalAlpha, `callerAlpha=${callerAlpha}: must restore globalAlpha`).toBeCloseTo(
        callerAlpha,
        6,
      );
      expect(rec.counts.save).toBe(rec.counts.restore);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.strokes.length).toBeGreaterThanOrEqual(4);
      for (const s of rec.strokes) {
        expect(s.alpha).toBeLessThan(callerAlpha);
      }
    }

    // 5b. All 3 hostile globalAlpha modes tolerate direct helper & 5F viewport without throwing
    const hostileModes: readonly HostileGlobalAlphaMode[] = [
      'readonly-getter',
      'throwing-getter-and-setter',
      'throwing-setter-only',
    ];
    for (const mode of hostileModes) {
      const directRec = createRecordingCtx({
        initialAlpha: 0.82,
        nonSnapshottingSaveRestore: true,
        hostileMode: mode,
      });
      expect(
        () => drawBellGalleryResonanceOverlay(directRec.ctx, cells, 24, 24, 48, theme5, 0.65, 3, 2, 640, 480),
        `${mode}: direct drawBellGalleryResonanceOverlay`,
      ).not.toThrow();
      expect(directRec.counts.save).toBe(directRec.counts.restore);
      expect(directRec.getSaveDepth()).toBe(0);
      expect(directRec.strokes.length).toBeGreaterThanOrEqual(4);

      const vpRec = createRecordingCtx({
        initialAlpha: 0.82,
        nonSnapshottingSaveRestore: true,
        includeDrawImage: false,
        hostileMode: mode,
      });
      expect(
        () =>
          drawDungeonViewport(
            vpRec.ctx,
            buildFloorRoomView(5, { playerX: 4, playerY: 3, withFocalMarkers: true }),
            VIEWPORT.width,
            VIEWPORT.height,
            0.65,
          ),
        `${mode}: 5F drawDungeonViewport`,
      ).not.toThrow();
      expect(vpRec.counts.save).toBe(vpRec.counts.restore);
      expect(vpRec.getSaveDepth()).toBe(0);
    }

    // 5c. Mid-draw stroke throw while alpha is mutated: unwinds save/restore, globalAlpha & scratch array
    const callerAlpha = 0.8;
    const writableThrowRec = createRecordingCtx({
      initialAlpha: callerAlpha,
      nonSnapshottingSaveRestore: true,
      throwOnMutatedStroke: true,
    });
    expect(() =>
      drawBellGalleryResonanceOverlay(writableThrowRec.ctx, cells, 24, 24, 48, theme5, 0.65, 3, 2),
    ).toThrow('simulated bell resonance stroke failure');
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
      throwOnMutatedStroke: true,
    });
    expect(() =>
      drawBellGalleryResonanceOverlay(hostileThrowRec.ctx, cells, 24, 24, 48, theme5, 0.65, 3, 2),
    ).toThrow('simulated bell resonance stroke failure');
    const alphaAtThrowHostile = hostileThrowRec.getAlphaAtThrow();
    expect(alphaAtThrowHostile).not.toBeNull();
    expect(Math.abs((alphaAtThrowHostile ?? callerAlpha) - callerAlpha)).toBeGreaterThan(1e-4);
    expect(hostileThrowRec.getSetterThrowsAfterDrawError()).toBeGreaterThan(0);
    expect(hostileThrowRec.counts.save).toBe(hostileThrowRec.counts.restore);
    expect(hostileThrowRec.getSaveDepth()).toBe(0);

    // Follow-up clean call confirms scratch buffer was fully cleared in finally (only 1 emitter emitted, not stale entries)
    const afterThrowRec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(afterThrowRec.ctx, [makeCell(5, 5, { marker: 'exit' })], 0, 0, 48, theme5, 0.65);
    const centersAfterThrow = new Set(
      afterThrowRec.strokes.map((s) => `${Math.round(s.arcs[0]?.x ?? -1)},${Math.round(s.arcs[0]?.y ?? -1)}`),
    );
    expect(centersAfterThrow.size).toBe(1);
    expect(centersAfterThrow.has(`${Math.round(5.5 * 48)},${Math.round(5.5 * 48)}`)).toBe(true);
  });

  it('6. enforces 6-emitter cap, integer-grid deduplication (no duplicate player/focal rings), and viewport off-screen culling', () => {
    const theme5 = FLOOR_THEMES[5];
    const tileSize = 48;

    // 6a. 10 visible focal tiles + duplicate focal at (2, 1) (Loop 1 focal-vs-focal dedup)
    //     + non-overlapping visible player at (1, 4) -> capped strictly at 6 focal emitters,
    //     non-overlapping player excluded (focal priority proven), ZERO duplicate rings.
    const tenFocalCells: DungeonRenderCell[] = [
      // Duplicate focal cell at integer (2, 1) with fractional offset (last-wins dedup selects (2, 1) cleanly)
      makeCell(2.04, 1.02, { marker: 'altar' }),
      makeCell(2, 1, { marker: 'boss' }),
    ];
    const markers: readonly RoomMarker[] = ['boss', 'exit', 'altar'];
    for (let i = 0; i < 9; i += 1) {
      tenFocalCells.push(
        makeCell(i + 3, 1, {
          marker: markers[i % markers.length] ?? 'altar',
        }),
      );
    }
    tenFocalCells.push(makeCell(1, 4, { marker: 'none' }));
    const capRec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(capRec.ctx, tenFocalCells, 0, 0, tileSize, theme5, 0.72, 1, 4, 1200, 600);
    expect(capRec.getSaveDepth()).toBe(0);

    const strokesByCenter = new Map<string, number>();
    for (const s of capRec.strokes) {
      const a = s.arcs[0];
      if (a !== undefined) {
        const key = `${Math.round(a.x)},${Math.round(a.y)}`;
        strokesByCenter.set(key, (strokesByCenter.get(key) ?? 0) + 1);
      }
    }
    expect(strokesByCenter.size).toBe(6);
    const dedupFocalKey = `${Math.round(2.5 * tileSize)},${Math.round(1.5 * tileSize)}`;
    const nonOverlapPlayerKey = `${Math.round(1.5 * tileSize)},${Math.round(4.5 * tileSize)}`;
    // Loop 1 duplicate focal cell emits at most 2 waves * (1 primary + 1 harmonic) = 4 strokes — NEVER doubled to 8
    expect(strokesByCenter.get(dedupFocalKey)).toBeGreaterThanOrEqual(2);
    expect(strokesByCenter.get(dedupFocalKey)).toBeLessThanOrEqual(4);
    // Focal tiles take priority over non-overlapping player when 6 focal emitters saturate the cap
    expect(strokesByCenter.has(nonOverlapPlayerKey)).toBe(false);

    // 6b. 2 focal tiles + overlapping player tile vs non-overlapping player tile
    const twoFocalPlusFloor: readonly DungeonRenderCell[] = [
      makeCell(1, 1, { marker: 'boss' }),
      makeCell(4, 1, { marker: 'altar' }),
      makeCell(2, 2, { marker: 'none' }),
    ];
    const overlapRec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(overlapRec.ctx, twoFocalPlusFloor, 0, 0, tileSize, theme5, 0.72, 1, 1, 640, 480);
    const overlapCenters = new Set(
      overlapRec.strokes.map((s) => `${Math.round(s.arcs[0]?.x ?? -1)},${Math.round(s.arcs[0]?.y ?? -1)}`),
    );
    expect(overlapCenters.size).toBe(2);

    const distinctRec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(distinctRec.ctx, twoFocalPlusFloor, 0, 0, tileSize, theme5, 0.72, 2, 2, 640, 480);
    const distinctCenters = new Set(
      distinctRec.strokes.map((s) => `${Math.round(s.arcs[0]?.x ?? -1)},${Math.round(s.arcs[0]?.y ?? -1)}`),
    );
    expect(distinctCenters.size).toBe(3);

    // 6c. Pre-cap off-screen culling: 7 (>= MAX_BELL_RESONANCE_EMITTERS = 6) off-screen focal tiles placed AHEAD
    //     of 2 on-screen focal tiles MUST be culled without consuming cap slots.
    const vpW = 320;
    const vpH = 240;
    const offAndOnCells: readonly DungeonRenderCell[] = [
      // 7 far off-screen focal tiles beyond 2.0 * 48 = 96px margin (would exhaust the 6-emitter cap if culled post-cap)
      makeCell(-6, 1, { marker: 'boss' }),
      makeCell(-7, 2, { marker: 'exit' }),
      makeCell(-8, 3, { marker: 'altar' }),
      makeCell(15, 1, { marker: 'exit' }),
      makeCell(16, 2, { marker: 'boss' }),
      makeCell(2, 12, { marker: 'altar' }),
      makeCell(3, 13, { marker: 'boss' }),
      // On-screen visible focal tiles AFTER the 7 off-screen tiles
      makeCell(2, 2, { marker: 'boss' }),
      makeCell(4, 2, { marker: 'altar' }),
      // Far off-screen player cell
      makeCell(20, 20, { marker: 'none' }),
    ];
    const cullRec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(cullRec.ctx, offAndOnCells, 0, 0, tileSize, theme5, 0.72, 20, 20, vpW, vpH);
    const culledCenters = new Set(
      cullRec.strokes.map((s) => `${Math.round(s.arcs[0]?.x ?? -1)},${Math.round(s.arcs[0]?.y ?? -1)}`),
    );
    expect(culledCenters).toEqual(
      new Set([
        `${Math.round(2.5 * tileSize)},${Math.round(2.5 * tileSize)}`,
        `${Math.round(4.5 * tileSize)},${Math.round(2.5 * tileSize)}`,
      ]),
    );

    // 6d. Extreme finite tileSize / origin overflow guards, unclipped-fallback guard, baseAlpha <= 0 early-out,
    //     and dirty / fractional / NaN player coordinate resilience.
    const overflowTileRec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(
      overflowTileRec.ctx,
      [makeCell(1, 1, { marker: 'boss' })],
      0,
      0,
      1.2e308,
      theme5,
      0.72,
      1,
      1,
    );
    expect(overflowTileRec.strokes).toHaveLength(0);
    expect(overflowTileRec.getSaveDepth()).toBe(0);

    // originX = -Number.MAX_VALUE with tileSize = 1e300 makes rx = -Infinity while cx could remain finite if unchecked
    const unclippedFallbackRec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(
      unclippedFallbackRec.ctx,
      [makeCell(-0.25, 0, { marker: 'boss' })],
      -Number.MAX_VALUE,
      0,
      1e300,
      theme5,
      0.72,
    );
    expect(unclippedFallbackRec.strokes).toHaveLength(0);
    expect(unclippedFallbackRec.getSaveDepth()).toBe(0);

    // baseAlpha <= 0 skips clip & stroke passes cleanly
    const zeroAlphaRec = createRecordingCtx({ initialAlpha: 0 });
    drawBellGalleryResonanceOverlay(zeroAlphaRec.ctx, [makeCell(2, 2, { marker: 'boss' })], 0, 0, tileSize, theme5, 0.72);
    expect(zeroAlphaRec.strokes).toHaveLength(0);
    expect(zeroAlphaRec.counts.clip).toBe(0);
    expect(zeroAlphaRec.getSaveDepth()).toBe(0);

    // Dirty player targets (wall / explored / hidden) and NaN/fractional player coords never emit rogue rings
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
      drawBellGalleryResonanceOverlay(rec.ctx, dirtyPlayerCells, 0, 0, tileSize, theme5, 0.72, px, py, 640, 480);
      const emittedCenters = new Set(
        rec.strokes.map((s) => `${Math.round(s.arcs[0]?.x ?? -1)},${Math.round(s.arcs[0]?.y ?? -1)}`),
      );
      expect(emittedCenters.size, `player=(${px},${py})`).toBe(expectedCount);
      expect(rec.getSaveDepth()).toBe(0);
    }

    // 6e. releaseTileFloorCache cleans scratch safely and subsequent overlay call still works
    releaseTileFloorCache();
    const postReleaseRec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(postReleaseRec.ctx, [makeCell(2, 2, { marker: 'exit' })], 0, 0, tileSize, theme5, 0.5);
    expect(postReleaseRec.strokes.length).toBeGreaterThanOrEqual(2);
    expect(postReleaseRec.getSaveDepth()).toBe(0);
  });
});
