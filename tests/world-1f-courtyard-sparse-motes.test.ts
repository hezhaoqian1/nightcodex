import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { TILE_METRICS, VIEWPORT, hashVisualSeed, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, hashGridSeed, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE, hexToRgb, relativeLuminance } from '../src/render/palette';
import {
  disposeTileCaches,
  drawCourtyardLanternMotesOverlay,
  drawDungeonViewport,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';
import { createRun } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

// =============================================================================
// Colorimetry & Machado 2009 Severity-1.0 Linear-RGB CVD Simulation Helpers
// =============================================================================

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

type Matrix3x3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

const MACHADO_PROTAN: Matrix3x3 = [
  [0.152286, 1.052583, -0.204868],
  [0.114503, 0.786281, 0.099216],
  [-0.003882, -0.048116, 1.051998],
];

const MACHADO_DEUTAN: Matrix3x3 = [
  [0.367322, 0.860646, -0.227968],
  [0.280085, 0.672501, 0.047413],
  [-0.01182, 0.04294, 0.968881],
];

const MACHADO_TRITAN: Matrix3x3 = [
  [1.255528, -0.076749, -0.178779],
  [-0.078411, 0.930809, 0.147602],
  [0.004733, 0.691367, 0.3039],
];

const CVD_MATRICES: readonly (readonly [string, Matrix3x3])[] = [
  ['Protanopia', MACHADO_PROTAN],
  ['Deuteranopia', MACHADO_DEUTAN],
  ['Tritanopia', MACHADO_TRITAN],
];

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

function cvdLuminance(rgb: Rgb, m: Matrix3x3): number {
  const lr = channelToLinear(rgb.r);
  const lg = channelToLinear(rgb.g);
  const lb = channelToLinear(rgb.b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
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

// Reference 1F floorThemes.ts courtyard plinth anchor predicate for independent parity checks.
const PLINTH_PREFIX_STR = 'floor:f1:plinth:';
const PLINTH_PREFIX_SEED = hashVisualSeed(PLINTH_PREFIX_STR);

function refIsCourtyardPlinthAnchor(gx: number, gy: number): boolean {
  if (!Number.isSafeInteger(gx) || !Number.isSafeInteger(gy) || !Number.isSafeInteger(gx + gy)) {
    return false;
  }
  if (((gx + gy) & 1) !== 0) {
    return false;
  }
  let h = (hashGridSeed(PLINTH_PREFIX_SEED, PLINTH_PREFIX_STR, gx, gy) + 0x6d2b79f5) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 1 | h);
  h = (h + Math.imul(h ^ (h >>> 7), 61 | h)) ^ h;
  h = (h ^ (h >>> 14)) >>> 0;
  return (h & 0xff) < 136;
}

// =============================================================================
// Headless Canvas2D Recording Harness & Spy Offscreen DOM
// =============================================================================

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';

type HostileAlphaMode =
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
  readonly clipRects: readonly RecordedRectGeom[];
}

interface RecordedClipOp {
  readonly rects: readonly RecordedRectGeom[];
}

interface StubCtxOptions {
  readonly initialAlpha?: number;
  readonly nonSnapshottingSaveRestore?: boolean;
  readonly hostileMode?: HostileAlphaMode;
  readonly throwOnFillIndex?: number;
  readonly includeDrawImage?: boolean;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly fills: RecordedFillOp[];
  readonly clips: RecordedClipOp[];
  readonly styles: string[];
  readonly fillStyleWrites: string[];
  readonly counts: {
    save: number;
    restore: number;
    rect: number;
    clip: number;
    fill: number;
    stroke: number;
    fillRect: number;
    clearRect: number;
    drawImage: number;
  };
  readonly getAlpha: () => number;
  readonly getSaveDepth: () => number;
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
  alpha: number;
  globalCompositeOperation: GlobalCompositeOperation;
  tx: number;
  ty: number;
  sx: number;
  sy: number;
  clipRects: readonly RecordedRectGeom[];
}

function createRecordingCtx(options: StubCtxOptions = {}): RecordingCtxHandle {
  const initialAlpha = options.initialAlpha ?? 1;
  const nonSnapshotting = options.nonSnapshottingSaveRestore ?? false;
  const hostileMode = options.hostileMode;
  const throwOnFillIndex = options.throwOnFillIndex;
  const includeDrawImage = options.includeDrawImage ?? true;

  const fills: RecordedFillOp[] = [];
  const clips: RecordedClipOp[] = [];
  const styles: string[] = [];
  const fillStyleWrites: string[] = [];
  const counts = {
    save: 0,
    restore: 0,
    rect: 0,
    clip: 0,
    fill: 0,
    stroke: 0,
    fillRect: 0,
    clearRect: 0,
    drawImage: 0,
  };

  let saveDepth = 0;
  let alpha = initialAlpha;
  let fillCallCounter = 0;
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
  let activeClipRects: readonly RecordedRectGeom[] = [];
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
      fillStyleWrites.push(toStyleLabel(v));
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
          alpha,
          globalCompositeOperation,
          tx,
          ty,
          sx,
          sy,
          clipRects: activeClipRects,
        });
      }
    },
    restore(): void {
      saveDepth -= 1;
      counts.restore += 1;
      if (!nonSnapshotting) {
        const snap = stack.pop();
        if (snap !== undefined) {
          fillStyle = snap.fillStyle;
          strokeStyle = snap.strokeStyle;
          lineWidth = snap.lineWidth;
          lineCap = snap.lineCap;
          lineJoin = snap.lineJoin;
          alpha = snap.alpha;
          globalCompositeOperation = snap.globalCompositeOperation;
          tx = snap.tx;
          ty = snap.ty;
          sx = snap.sx;
          sy = snap.sy;
          activeClipRects = snap.clipRects;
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
      counts.rect += 1;
      pendingRects.push({
        x: tx + x * sx,
        y: ty + y * sy,
        w: w * sx,
        h: h * sy,
      });
    },
    clip(): void {
      counts.clip += 1;
      const snapshot = pendingRects.slice();
      activeClipRects = snapshot;
      clips.push({ rects: snapshot });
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
      const idx = fillCallCounter;
      fillCallCounter += 1;
      if (throwOnFillIndex !== undefined && idx === throwOnFillIndex) {
        throw new Error(`simulated sparse mote fill failure at #${idx}`);
      }
      counts.fill += 1;
      const label = toStyleLabel(fillStyle);
      styles.push(label);
      fills.push({
        style: label,
        alpha,
        arcs: pendingArcs.slice(),
        clipRects: activeClipRects,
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
    Object.defineProperty(raw, ALPHA_PROP, {
      configurable: true,
      enumerable: true,
      get: () => initialAlpha,
    });
  } else if (hostileMode === 'throwing-getter-and-setter') {
    Object.defineProperty(raw, ALPHA_PROP, {
      configurable: true,
      enumerable: true,
      get: () => {
        throw new Error('simulated canvas alpha get failure');
      },
      set: () => {
        throw new Error('simulated canvas alpha set failure');
      },
    });
  } else if (hostileMode === 'throwing-setter-only') {
    Object.defineProperty(raw, ALPHA_PROP, {
      configurable: true,
      enumerable: true,
      get: () => initialAlpha,
      set: () => {
        throw new Error('simulated canvas alpha set failure');
      },
    });
  } else {
    Object.defineProperty(raw, ALPHA_PROP, {
      configurable: true,
      enumerable: true,
      get: () => alpha,
      set: (v: number) => {
        alpha = v;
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
    fillStyleWrites,
    counts,
    getAlpha: () => alpha,
    getSaveDepth: () => saveDepth,
    reset: () => {
      fills.length = 0;
      clips.length = 0;
      styles.length = 0;
      fillStyleWrites.length = 0;
      counts.save = 0;
      counts.restore = 0;
      counts.rect = 0;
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

function tileKeyOfFill(
  f: RecordedFillOp,
  originX: number,
  originY: number,
  tileSize: number,
): string {
  const a = f.arcs[0];
  if (a === undefined) return 'none';
  return `${Math.floor((a.x - originX) / tileSize)},${Math.floor((a.y - originY) / tileSize)}`;
}

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

let activeDom: InstalledSpyDom | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

describe('[WORLD-VIS-1F-SPARSE-MOTES] 1F「残灯外庭」Loop 4 Sparse Courtyard Plinth Embers & R19 Off-Screen Pre-Culling', () => {
  it('1. animates warm amber embers across wide open 1F rooms, long H/V corridors, and live 16787/101 dungeons with zero sconces, landmarks, or player', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const tileSize = 48;

    // 1a. Verify 1F sparse courtyard plinth anchor coverage (~18%..28%) and zero cardinal adjacency across 40x40
    let anchorCount = 0;
    const anchorSet = new Set<string>();
    for (let gy = 0; gy < 40; gy += 1) {
      for (let gx = 0; gx < 40; gx += 1) {
        if (refIsCourtyardPlinthAnchor(gx, gy)) {
          anchorCount += 1;
          anchorSet.add(`${gx},${gy}`);
          expect((gx + gy) & 1, `anchor (${gx},${gy}) must be even-parity`).toBe(0);
        }
      }
    }
    const coverage = anchorCount / 1600;
    expect(coverage).toBeGreaterThanOrEqual(0.18);
    expect(coverage).toBeLessThanOrEqual(0.28);
    for (const key of anchorSet) {
      const [xs, ys] = key.split(',');
      const gx = Number(xs);
      const gy = Number(ys);
      expect(anchorSet.has(`${gx + 1},${gy}`), `zero east adjacency at (${key})`).toBe(false);
      expect(anchorSet.has(`${gx - 1},${gy}`), `zero west adjacency at (${key})`).toBe(false);
      expect(anchorSet.has(`${gx},${gy + 1}`), `zero south adjacency at (${key})`).toBe(false);
      expect(anchorSet.has(`${gx},${gy - 1}`), `zero north adjacency at (${key})`).toBe(false);
    }

    // 1b. Open 12x8 indigo courtyard room with ZERO sconces, ZERO landmarks, NO player -> fills all 8 emitter slots
    const openRoom: DungeonRenderCell[] = [];
    for (let y = 1; y <= 8; y += 1) {
      for (let x = 1; x <= 12; x += 1) {
        openRoom.push(makeCell(x, y));
      }
    }
    const snapshots = new Set<string>();
    const timestamps = [0, 0.7, 1.4, 2.1, 2.8, 3.5, 4.1] as const;
    for (const t of timestamps) {
      const rec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(rec.ctx, openRoom, 0, 0, tileSize, theme1, t, undefined, undefined, 960, 640);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.fillStyleWrites.length).toBeLessThanOrEqual(2);
      expect(rec.fillStyleWrites).toEqual([p1.lanternCorePrimary, p1.lanternCoreBright]);
      expect(extractUniqueRgba(rec.styles)).toEqual([]);

      const halos = rec.fills.filter((f) => f.style === p1.lanternCorePrimary);
      const cores = rec.fills.filter((f) => f.style === p1.lanternCoreBright);
      expect(halos.length).toBeGreaterThanOrEqual(16);
      expect(cores.length).toBe(halos.length);

      const emittedTiles = new Set<string>();
      for (const c of cores) {
        const key = tileKeyOfFill(c, 0, 0, tileSize);
        emittedTiles.add(key);
        const [txs, tys] = key.split(',');
        expect(
          refIsCourtyardPlinthAnchor(Number(txs), Number(tys)),
          `open room emitter (${key}) must match isCourtyardPlinthAnchor`,
        ).toBe(true);
      }
      expect(emittedTiles.size).toBe(8);
      snapshots.add(
        cores.map((c) => `${(c.arcs[0]?.x ?? 0).toFixed(2)},${(c.arcs[0]?.y ?? 0).toFixed(2)}`).join(';'),
      );
    }
    expect(snapshots.size, 'ambient courtyard embers must smoothly drift across t=0..4.1s').toBe(timestamps.length);

    // Deterministic repeatability at identical timestamp and distinct per-tile coordinates
    const repA = createRecordingCtx();
    const repB = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(repA.ctx, openRoom, 0, 0, tileSize, theme1, 1.35, undefined, undefined, 960, 640);
    drawCourtyardLanternMotesOverlay(repB.ctx, openRoom, 0, 0, tileSize, theme1, 1.35, undefined, undefined, 960, 640);
    expect(repB.fills).toEqual(repA.fills);

    // 1c. Long horizontal & vertical 1F corridors far from sconces/landmarks/player stay alive
    const horizCorridor: DungeonRenderCell[] = [];
    const vertCorridor: DungeonRenderCell[] = [];
    for (let i = 0; i < 12; i += 1) {
      horizCorridor.push(makeCell(i + 1, 3));
      vertCorridor.push(makeCell(4, i + 1));
    }
    for (const [label, cells] of [
      ['12-tile horizontal corridor', horizCorridor],
      ['12-tile vertical corridor', vertCorridor],
    ] as const) {
      const rec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(rec.ctx, cells, 0, 0, tileSize, theme1, 0.85, undefined, undefined, 960, 960);
      expect(rec.getSaveDepth(), label).toBe(0);
      expect(rec.fillStyleWrites.length, label).toBeLessThanOrEqual(2);
      const coreTiles = new Set(
        rec.fills
          .filter((f) => f.style === p1.lanternCoreBright)
          .map((f) => tileKeyOfFill(f, 0, 0, tileSize)),
      );
      expect(coreTiles.size, `${label} must emit >= 1 sparse courtyard anchor`).toBeGreaterThanOrEqual(1);
    }

    // 1d. Live 1F seed=16787 & seed=101 dungeons with ALL sconces, landmarks & player stripped:
    //     full drawDungeonViewport renders live drifting amber embers with 0 static/vignette rebakes & 0 WITH_ALPHA_CACHE churn!
    activeDom = installSpyDom();
    for (const seed of [16787, 101] as const) {
      disposeTileCaches();
      const run = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        floorThemeMode: true,
      });
      const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
      expect(vm.dungeon.floor).toBe(1);

      const darkNoLightView: DungeonRenderView = {
        floor: 1,
        width: vm.dungeon.width,
        height: vm.dungeon.height,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: vm.dungeon.cells.map((c) => ({
          ...c,
          marker: 'none',
          hasLantern: false,
        })),
      };

      const main = createRecordingCtx();
      drawDungeonViewport(main.ctx, darkNoLightView, VIEWPORT.width, VIEWPORT.height, 0, {
        skipPlayerToken: true,
        cameraX: vm.dungeon.playerX,
        cameraY: vm.dungeon.playerY,
      });
      expect(main.getSaveDepth()).toBe(0);

      const staticCanvas = activeDom.findStaticCanvas();
      const vignetteCanvas = activeDom.findVignetteCanvas();
      expect(staticCanvas).toBeDefined();
      expect(vignetteCanvas).toBeDefined();

      let baselineRgba: string[] | null = null;
      const frameCoords = new Set<string>();
      for (const t of [0.25, 1.15, 2.25, 3.35] as const) {
        staticCanvas?.handle.reset();
        vignetteCanvas?.handle.reset();
        main.reset();

        drawDungeonViewport(main.ctx, darkNoLightView, VIEWPORT.width, VIEWPORT.height, t, {
          skipPlayerToken: true,
          cameraX: vm.dungeon.playerX,
          cameraY: vm.dungeon.playerY,
        });

        expect(main.getSaveDepth()).toBe(0);
        expect(staticCanvas?.handle.counts.fillRect, `seed=${seed} t=${t}: 0 static rebakes`).toBe(0);
        expect(staticCanvas?.handle.counts.fill, `seed=${seed} t=${t}: 0 static fill rebakes`).toBe(0);
        expect(vignetteCanvas?.handle.counts.fillRect, `seed=${seed} t=${t}: 0 vignette rebakes`).toBe(0);

        const coreFills = main.fills.filter(
          (f) => f.style === p1.lanternCoreBright && f.arcs.length === 1 && f.alpha > 0 && f.alpha < 0.2,
        );
        expect(
          coreFills.length,
          `seed=${seed} t=${t}: lightless 1F courtyard must emit live sparse golden micro-embers`,
        ).toBeGreaterThanOrEqual(4);
        frameCoords.add(
          coreFills.map((f) => `${(f.arcs[0]?.x ?? 0).toFixed(1)},${(f.arcs[0]?.y ?? 0).toFixed(1)}`).join(';'),
        );

        const rgba = extractUniqueRgba(main.styles);
        if (baselineRgba === null) baselineRgba = rgba;
        else expect(rgba, `seed=${seed} t=${t}: 0 WITH_ALPHA_CACHE churn`).toEqual(baselineRgba);
      }
      expect(frameCoords.size, `seed=${seed}: sparse embers drift across frames`).toBe(4);
    }
  });

  it('2. prioritizes sconces, landmarks & player ahead of Loop 4 within the 8-emitter cap, skips boss/exit tiles, isolates Floors 2..5, and enforces zero wall/fog clip leakage', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const tileSize = 48;

    // 2a. Priority order: 2 landmarks + 2 wall sconces + 1 player = 5 priority emitters,
    //     Loop 4 fills ONLY the remaining 3 slots (total strictly 8 emitters), zero duplicates,
    //     and skips pulsing boss/exit markers even when seated on even-parity plinth coordinates.
    const cells: DungeonRenderCell[] = [
      // Landmarks (Loop 1) on odd-parity coords so their focal identity is unambiguous
      makeCell(1, 2, { marker: 'sanctuary' }),
      makeCell(3, 2, { marker: 'relic' }),
      // Sconce target south floor tiles (Loop 1b)
      makeCell(5, 2, { marker: 'none' }),
      makeCell(7, 2, { marker: 'none' }),
      // Player tile (Loop 2) on odd-parity plain tile
      makeCell(9, 2, { marker: 'none' }),
      // Boss & exit tiles seated on verified even-parity plinth anchors (1,1) & (2,2) -> Loop 4 MUST skip them!
      makeCell(1, 1, { marker: 'boss' }),
      makeCell(2, 2, { marker: 'exit' }),
      // Non-walkable / explored / hidden tiles that MUST NEVER emit or appear in clip rects
      makeCell(0, 0, { walkable: false, fog: 'visible' }),
      makeCell(6, 4, { walkable: true, fog: 'explored' }),
      makeCell(4, 6, { walkable: true, fog: 'hidden' }),
    ];
    // Add 10+ visible walkable sparse courtyard plinth anchors in rows y = 4..7
    const sparseCandidateKeys: string[] = [];
    for (let y = 4; y <= 7; y += 1) {
      for (let x = 1; x <= 12; x += 1) {
        if ((x === 6 && y === 4) || (x === 4 && y === 6)) continue; // explored/hidden above
        cells.push(makeCell(x, y));
        if (refIsCourtyardPlinthAnchor(x, y)) {
          sparseCandidateKeys.push(`${x},${y}`);
        }
      }
    }
    expect(sparseCandidateKeys.length).toBeGreaterThanOrEqual(8);

    const sconces: readonly DungeonRenderCell[] = [
      makeCell(5, 1, { walkable: false, hasLantern: true }),
      makeCell(7, 1, { walkable: false, hasLantern: true }),
    ];

    const rec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(rec.ctx, cells, 0, 0, tileSize, theme1, 0.72, 9, 2, 1280, 720, sconces);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.fillStyleWrites.length).toBeLessThanOrEqual(2);
    expect(rec.fillStyleWrites).toEqual([p1.lanternCorePrimary, p1.lanternCoreBright]);
    expect(extractUniqueRgba(rec.styles)).toEqual([]);

    const coreCountsByTile = new Map<string, number>();
    for (const f of rec.fills) {
      if (f.style !== p1.lanternCoreBright) continue;
      const key = tileKeyOfFill(f, 0, 0, tileSize);
      coreCountsByTile.set(key, (coreCountsByTile.get(key) ?? 0) + 1);
    }

    // Strict 8-emitter cap
    expect(coreCountsByTile.size).toBe(8);
    // All 5 priority emitters (2 landmarks + 2 sconces + 1 player) MUST be present
    for (const priKey of ['1,2', '3,2', '5,2', '7,2', '9,2'] as const) {
      expect(coreCountsByTile.has(priKey), `priority emitter (${priKey}) must be preserved`).toBe(true);
      expect(coreCountsByTile.get(priKey) ?? 0).toBeLessThanOrEqual(3);
    }
    // Pulsing boss (1,1) & exit (2,2), wall (0,0), explored (6,4), hidden (4,6) MUST NOT emit
    for (const forbidden of ['1,1', '2,2', '0,0', '6,4', '4,6'] as const) {
      expect(coreCountsByTile.has(forbidden), `forbidden tile (${forbidden}) must not emit`).toBe(false);
    }
    // Exactly 3 remaining slots filled by the first 3 sparse plinth anchors
    let sparseEmitted = 0;
    for (const key of coreCountsByTile.keys()) {
      if (!['1,2', '3,2', '5,2', '7,2', '9,2'].includes(key)) {
        const [xs, ys] = key.split(',');
        expect(refIsCourtyardPlinthAnchor(Number(xs), Number(ys))).toBe(true);
        sparseEmitted += 1;
      }
    }
    expect(sparseEmitted).toBe(3);

    // Strict clip containment: zero wall, explored, or hidden tiles in clip rects
    const allowedVisibleWalkable = new Set(
      cells.filter((c) => c.walkable && c.fog === 'visible').map((c) => `${c.x},${c.y}`),
    );
    expect(rec.clips).toHaveLength(1);
    for (const r of rec.clips[0]?.rects ?? []) {
      const cols = Math.round(r.w / tileSize);
      const gx0 = Math.round(r.x / tileSize);
      const gy = Math.round(r.y / tileSize);
      for (let dx = 0; dx < cols; dx += 1) {
        expect(
          allowedVisibleWalkable.has(`${gx0 + dx},${gy}`),
          `clip rect tile (${gx0 + dx},${gy}) leaked into wall/fog`,
        ).toBe(true);
      }
    }

    // 2b. Floors 2..5 emit 0 ops even on open rooms full of 1F plinth anchor coordinates
    for (const floor of [2, 3, 4, 5] as readonly FloorNumber[]) {
      const floorRec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(floorRec.ctx, cells, 0, 0, tileSize, FLOOR_THEMES[floor], 0.72, 9, 2, 1280, 720, sconces);
      expect(floorRec.fills, `Floor ${floor} must emit 0 courtyard motes`).toHaveLength(0);
      expect(floorRec.counts.save, `Floor ${floor} must skip save`).toBe(0);
      expect(floorRec.counts.clip, `Floor ${floor} must skip clip`).toBe(0);
    }
  });

  it('3. [R19 WORLD-AUD-19.2] prevents off-screen static-cache apron starvation across Loop 4 sparse anchors and Loop 1 focal emitters', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const tileSize = 48;
    const vpW = 320; // x in [0, 320] -> tiles 0..6
    const vpH = 240; // y in [0, 240] -> tiles 0..4

    // 3a. Loop 4 off-screen apron rows y = -2, y = -1 (ry = -96..-48 & -48..0 -> completely above viewport)
    //     and col x = -1, x = 8 placed AHEAD of on-screen courtyard anchors MUST be culled before consuming slots!
    const apronAndVisibleCells: DungeonRenderCell[] = [];
    let offscreenApronAnchorCount = 0;
    for (const y of [-2, -1] as const) {
      for (let x = -2; x <= 20; x += 1) {
        apronAndVisibleCells.push(makeCell(x, y));
        if (refIsCourtyardPlinthAnchor(x, y)) offscreenApronAnchorCount += 1;
      }
    }
    for (let y = 0; y <= 4; y += 1) {
      for (const x of [-2, -1, 8, 9] as const) {
        apronAndVisibleCells.push(makeCell(x, y));
        if (refIsCourtyardPlinthAnchor(x, y)) offscreenApronAnchorCount += 1;
      }
    }
    expect(
      offscreenApronAnchorCount,
      'test must place >= 10 off-screen apron plinth anchors ahead of on-screen tiles',
    ).toBeGreaterThanOrEqual(10);

    // Append on-screen courtyard room tiles AFTER all off-screen apron tiles
    const expectedOnScreenAnchors: string[] = [];
    for (let y = 0; y <= 4; y += 1) {
      for (let x = 0; x <= 6; x += 1) {
        apronAndVisibleCells.push(makeCell(x, y));
        if (refIsCourtyardPlinthAnchor(x, y) && expectedOnScreenAnchors.length < 8) {
          expectedOnScreenAnchors.push(`${x},${y}`);
        }
      }
    }
    expect(expectedOnScreenAnchors.length).toBeGreaterThanOrEqual(6);

    const apronRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(apronRec.ctx, apronAndVisibleCells, 0, 0, tileSize, theme1, 0.72, undefined, undefined, vpW, vpH);
    expect(apronRec.getSaveDepth()).toBe(0);
    expect(apronRec.fillStyleWrites.length).toBeLessThanOrEqual(2);

    const emittedOnScreen = new Set(
      apronRec.fills
        .filter((f) => f.style === p1.lanternCoreBright)
        .map((f) => tileKeyOfFill(f, 0, 0, tileSize)),
    );
    expect(emittedOnScreen).toEqual(new Set(expectedOnScreenAnchors));

    // 3b. Unified cullMargin = maxDrift * 0.87 + haloR across ALL 4 loops (Loop 1, Loop 1b, Loop 2, Loop 4):
    //     flush integer off-screen apron rows/cols (y = -1, y = vpH/ts, x = -1, x = vpW/ts) at 960x720 & 1280x720 (ts = 48)
    //     MUST steal 0 slots and emit 0 invisible ghost draws, while all 4 half-exposed edges (cy = 0/vpH, cx = 0/vpW) stay 100% rendered.
    const flushW = 960; // 20 * 48 -> rightCol = flushW / tileSize = 20
    const flushH = 720; // 15 * 48 -> bottomRow = flushH / tileSize = 15
    const rightCol = flushW / tileSize;
    const bottomRow = flushH / tileSize;

    // 3b-i. Loop 1 (landmarks & ground lanterns) on all 4 flush-outside integer apron rows/cols
    const loop1FlushOutside: DungeonRenderCell[] = [
      makeCell(1, -1, { hasLantern: true }),
      makeCell(3, -1, { marker: 'sanctuary' }),
      makeCell(5, -1, { marker: 'relic' }),
      makeCell(1, bottomRow, { hasLantern: true }),
      makeCell(3, bottomRow, { marker: 'vault' }),
      makeCell(5, bottomRow, { marker: 'entrance' }),
      makeCell(-1, 2, { hasLantern: true }),
      makeCell(-1, 6, { marker: 'sanctuary' }),
      makeCell(rightCol, 2, { hasLantern: true }),
      makeCell(rightCol, 6, { marker: 'relic' }),
    ];
    const loop1GhostRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(loop1GhostRec.ctx, loop1FlushOutside, 0, 0, tileSize, theme1, 0.72, undefined, undefined, flushW, flushH);
    expect(loop1GhostRec.fills, 'Loop 1 flush-outside apron emits 0 ghost draws').toHaveLength(0);
    expect(loop1GhostRec.counts.save, 'Loop 1 flush-outside apron skips save').toBe(0);

    const loop1Combined = [
      ...loop1FlushOutside,
      makeCell(1, 2, { hasLantern: true }),
      makeCell(3, 2, { marker: 'sanctuary' }),
    ];
    const loop1CullRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(loop1CullRec.ctx, loop1Combined, 0, 0, tileSize, theme1, 0.72, undefined, undefined, flushW, flushH);
    expect(loop1CullRec.getSaveDepth()).toBe(0);
    const loop1Emitted = new Set(
      loop1CullRec.fills
        .filter((f) => f.style === p1.lanternCoreBright)
        .map((f) => tileKeyOfFill(f, 0, 0, tileSize)),
    );
    expect(loop1Emitted, 'Loop 1 flush-outside apron steals 0 slots').toEqual(new Set(['1,2', '3,2']));

    // Static 1280x720 camera (ts = 48): top y=-1, bottom y=15, left x=-1, right x=27 (plus exact flush right via originX=-16)
    const loop1Static1280: DungeonRenderCell[] = [
      makeCell(2, -1, { hasLantern: true }),
      makeCell(4, -1, { marker: 'sanctuary' }),
      makeCell(6, -1, { marker: 'relic' }),
      makeCell(2, 15, { hasLantern: true }),
      makeCell(4, 15, { marker: 'vault' }),
      makeCell(6, 15, { marker: 'entrance' }),
      makeCell(-1, 3, { hasLantern: true }),
      makeCell(-1, 7, { marker: 'sanctuary' }),
      makeCell(27, 3, { hasLantern: true }),
      makeCell(27, 7, { marker: 'relic' }),
      makeCell(3, 4, { hasLantern: true }),
    ];
    for (const ox of [0, -16] as const) {
      const static1280Rec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(static1280Rec.ctx, loop1Static1280, ox, 0, tileSize, theme1, 0.72, undefined, undefined, VIEWPORT.width, VIEWPORT.height);
      const emitted1280 = new Set(
        static1280Rec.fills
          .filter((f) => f.style === p1.lanternCoreBright)
          .map((f) => tileKeyOfFill(f, ox, 0, tileSize)),
      );
      expect(emitted1280, `1280x720 (originX=${ox}) Loop 1 flush-outside steals 0 slots`).toEqual(new Set(['3,4']));
    }

    // 3b-ii. Loop 1b (wall sconces: y = -2 north-wall sconces projecting south onto y = -1, plus bottom/left/right flush aprons)
    const loop1bFlushSconces: DungeonRenderCell[] = [
      makeCell(1, -2, { walkable: false, hasLantern: true }),
      makeCell(3, -2, { walkable: false, hasLantern: true }),
      makeCell(5, -2, { walkable: false, hasLantern: true }),
      makeCell(7, -2, { walkable: false, hasLantern: true }),
      makeCell(2, bottomRow + 1, { walkable: false, hasLantern: true }),
      makeCell(6, bottomRow + 1, { walkable: false, hasLantern: true }),
      makeCell(-2, 3, { walkable: false, hasLantern: true }),
      makeCell(-2, 7, { walkable: false, hasLantern: true }),
      makeCell(rightCol + 1, 3, { walkable: false, hasLantern: true }),
      makeCell(rightCol + 1, 7, { walkable: false, hasLantern: true }),
    ];
    const loop1bFlushFloorTargets: DungeonRenderCell[] = [
      makeCell(1, -1),
      makeCell(3, -1),
      makeCell(5, -1),
      makeCell(7, -1),
      makeCell(2, bottomRow),
      makeCell(6, bottomRow),
      makeCell(-1, 3),
      makeCell(-1, 7),
      makeCell(rightCol, 3),
      makeCell(rightCol, 7),
    ];
    const loop1bGhostRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      loop1bGhostRec.ctx,
      loop1bFlushFloorTargets,
      0,
      0,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      flushW,
      flushH,
      loop1bFlushSconces,
    );
    expect(loop1bGhostRec.fills, 'Loop 1b flush-outside sconces emit 0 ghost draws').toHaveLength(0);
    expect(loop1bGhostRec.counts.save, 'Loop 1b flush-outside sconces skip save').toBe(0);

    const loop1bCombinedRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      loop1bCombinedRec.ctx,
      [...loop1bFlushFloorTargets, makeCell(5, 2)],
      0,
      0,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      flushW,
      flushH,
      [...loop1bFlushSconces, makeCell(5, 1, { walkable: false, hasLantern: true })],
    );
    expect(loop1bCombinedRec.getSaveDepth()).toBe(0);
    const loop1bEmitted = new Set(
      loop1bCombinedRec.fills
        .filter((f) => f.style === p1.lanternCoreBright)
        .map((f) => tileKeyOfFill(f, 0, 0, tileSize)),
    );
    expect(loop1bEmitted, 'Loop 1b y=-2->y=-1 & flush-outside sconces steal 0 slots').toEqual(new Set(['5,2']));

    // 3b-iii. Loop 2 (off-screen player on flush apron y=-1, y=vpH/ts, x=-1, x=vpW/ts)
    const onScreenEightAnchors: DungeonRenderCell[] = [];
    const onScreenEightKeys: string[] = [];
    for (let y = 1; y <= 13 && onScreenEightAnchors.length < 8; y += 1) {
      for (let x = 1; x <= 18 && onScreenEightAnchors.length < 8; x += 1) {
        if (refIsCourtyardPlinthAnchor(x, y)) {
          onScreenEightAnchors.push(makeCell(x, y));
          onScreenEightKeys.push(`${x},${y}`);
        }
      }
    }
    expect(onScreenEightAnchors).toHaveLength(8);

    for (const [px, py] of [
      [2, -1],
      [2, bottomRow],
      [-1, 3],
      [rightCol, 3],
    ] as const) {
      const playerGhostRec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        playerGhostRec.ctx,
        [makeCell(px, py)],
        0,
        0,
        tileSize,
        theme1,
        0.72,
        px,
        py,
        flushW,
        flushH,
      );
      expect(playerGhostRec.fills, `Loop 2 flush-outside player (${px},${py}) emits 0 ghost draws`).toHaveLength(0);
      expect(playerGhostRec.counts.save, `Loop 2 flush-outside player (${px},${py}) skips save`).toBe(0);

      const playerStealRec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        playerStealRec.ctx,
        [makeCell(px, py), ...onScreenEightAnchors],
        0,
        0,
        tileSize,
        theme1,
        0.72,
        px,
        py,
        flushW,
        flushH,
      );
      const emittedAfterPlayer = new Set(
        playerStealRec.fills
          .filter((f) => f.style === p1.lanternCoreBright)
          .map((f) => tileKeyOfFill(f, 0, 0, tileSize)),
      );
      expect(
        emittedAfterPlayer,
        `Loop 2 flush-outside player (${px},${py}) steals 0 slots from 8 on-screen anchors`,
      ).toEqual(new Set(onScreenEightKeys));
    }

    // 3b-iv. Loop 4 flush-outside integer apron ring at 960x720 (y=-1, y=15, x=-1, x=20) & 1280x720 (y=-1, y=15, x=-1, x=27)
    const loop4FlushOnly: DungeonRenderCell[] = [];
    for (let x = 0; x < rightCol; x += 1) {
      loop4FlushOnly.push(makeCell(x, -1), makeCell(x, bottomRow));
    }
    for (let y = 0; y < bottomRow; y += 1) {
      loop4FlushOnly.push(makeCell(-1, y), makeCell(rightCol, y));
    }
    const loop4GhostRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(loop4GhostRec.ctx, loop4FlushOnly, 0, 0, tileSize, theme1, 0.72, undefined, undefined, flushW, flushH);
    expect(loop4GhostRec.fills, 'Loop 4 flush-outside apron emits 0 ghost draws').toHaveLength(0);
    expect(loop4GhostRec.counts.save, 'Loop 4 flush-outside apron skips save').toBe(0);

    const loop4CombinedRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      loop4CombinedRec.ctx,
      [...loop4FlushOnly, ...onScreenEightAnchors],
      0,
      0,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      flushW,
      flushH,
    );
    const loop4Emitted = new Set(
      loop4CombinedRec.fills
        .filter((f) => f.style === p1.lanternCoreBright)
        .map((f) => tileKeyOfFill(f, 0, 0, tileSize)),
    );
    expect(loop4Emitted, 'Loop 4 flush-outside apron steals 0 slots').toEqual(new Set(onScreenEightKeys));

    // 3b-v. Anti-over-cull guard: all 4 half-exposed edge tiles (cy = 0, cy = vpH, cx = 0, cx = vpW)
    //       MUST remain 100% preserved & drawn across ALL 4 loops (Loop 1 / 1b / 2 / 4)!
    expect(refIsCourtyardPlinthAnchor(1, 1)).toBe(true);
    const halfExposedEdges = [
      ['top cy=0', 200, -(1 + 0.5) * tileSize],
      ['bottom cy=vpH', 200, flushH - (1 + 0.5) * tileSize],
      ['left cx=0', -(1 + 0.5) * tileSize, 200],
      ['right cx=vpW', flushW - (1 + 0.5) * tileSize, 200],
    ] as const;

    for (const [edgeLabel, ox, oy] of halfExposedEdges) {
      // Loop 1 (landmark/lantern)
      const edgeL1 = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(edgeL1.ctx, [makeCell(1, 1, { hasLantern: true })], ox, oy, tileSize, theme1, 0.72, undefined, undefined, flushW, flushH);
      expect(edgeL1.getSaveDepth(), `Loop 1 ${edgeLabel}`).toBe(0);
      expect(edgeL1.fills.length, `Loop 1 ${edgeLabel} must stay rendered`).toBeGreaterThan(0);

      // Loop 1b (wall sconce (1,0) projecting south onto half-exposed (1,1))
      const edgeL1b = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        edgeL1b.ctx,
        [makeCell(1, 1)],
        ox,
        oy,
        tileSize,
        theme1,
        0.72,
        undefined,
        undefined,
        flushW,
        flushH,
        [makeCell(1, 0, { walkable: false, hasLantern: true })],
      );
      expect(edgeL1b.getSaveDepth(), `Loop 1b ${edgeLabel}`).toBe(0);
      const maxEdge1bHalo = Math.max(
        0,
        ...edgeL1b.fills.filter((f) => f.style === p1.lanternCorePrimary).map((f) => f.alpha),
      );
      expect(maxEdge1bHalo, `Loop 1b ${edgeLabel} must render focal sconce halo`).toBeGreaterThan(0.088);

      // Loop 2 (player on half-exposed (1,1))
      const edgeL2 = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(edgeL2.ctx, [makeCell(1, 1)], ox, oy, tileSize, theme1, 0.72, 1, 1, flushW, flushH);
      expect(edgeL2.getSaveDepth(), `Loop 2 ${edgeLabel}`).toBe(0);
      const maxEdge2Halo = Math.max(
        0,
        ...edgeL2.fills.filter((f) => f.style === p1.lanternCorePrimary).map((f) => f.alpha),
      );
      expect(maxEdge2Halo, `Loop 2 ${edgeLabel} must render player halo`).toBeGreaterThan(0.048);
      expect(maxEdge2Halo, `Loop 2 ${edgeLabel} stays in player alpha tier`).toBeLessThanOrEqual(0.088 + 1e-6);

      // Loop 4 (sparse plinth anchor on half-exposed (1,1))
      const edgeL4 = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(edgeL4.ctx, [makeCell(1, 1)], ox, oy, tileSize, theme1, 0.72, undefined, undefined, flushW, flushH);
      expect(edgeL4.getSaveDepth(), `Loop 4 ${edgeLabel}`).toBe(0);
      const maxEdge4Halo = Math.max(
        0,
        ...edgeL4.fills.filter((f) => f.style === p1.lanternCorePrimary).map((f) => f.alpha),
      );
      expect(maxEdge4Halo, `Loop 4 ${edgeLabel} must render ambient plinth halo`).toBeGreaterThan(0.004);
      expect(maxEdge4Halo, `Loop 4 ${edgeLabel} stays in ambient alpha tier`).toBeLessThanOrEqual(0.048 + 1e-6);
    }
  });

  it('4. enforces 3-tier alpha hierarchy (focal > player > ambient), L <= 0.022 (<= 0.032), >= 4.5:1 Normal & Machado P/D/T across all 18 foreground tokens, and strong visible RGB delta', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const haloRgb = hexToRgb(p1.lanternCorePrimary);
    const coreRgb = hexToRgb(p1.lanternCoreBright);
    const floorBaseRgb = hexToRgb(p1.floorBase);
    const floorWashRgb = hexToRgb(p1.floorWash);
    const wallCapLum = relativeLuminance(p1.wallCap);

    // Pick verified even-parity courtyard plinth anchor (1, 1)
    expect(refIsCourtyardPlinthAnchor(1, 1)).toBe(true);
    const focalOnly: readonly DungeonRenderCell[] = [makeCell(1, 1, { hasLantern: true })];
    const playerOnly: readonly DungeonRenderCell[] = [makeCell(1, 1, { marker: 'none' })];
    const ambientOnly: readonly DungeonRenderCell[] = [makeCell(1, 1, { marker: 'none' })];

    let maxFocalHalo = 0;
    let maxPlayerHalo = 0;
    let maxAmbientHalo = 0;
    let maxAmbientCore = 0;

    for (let step = 0; step < 42; step += 1) {
      const t = step * 0.1;

      const fRec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(fRec.ctx, focalOnly, 0, 0, 48, theme1, t);
      for (const f of fRec.fills) {
        if (f.style === p1.lanternCorePrimary && f.alpha > maxFocalHalo) maxFocalHalo = f.alpha;
      }

      const pRec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(pRec.ctx, playerOnly, 0, 0, 48, theme1, t, 1, 1);
      for (const f of pRec.fills) {
        if (f.style === p1.lanternCorePrimary && f.alpha > maxPlayerHalo) maxPlayerHalo = f.alpha;
      }

      const aRec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(aRec.ctx, ambientOnly, 0, 0, 48, theme1, t);
      expect(extractUniqueRgba(aRec.styles)).toEqual([]);
      for (const f of aRec.fills) {
        if (f.style === p1.lanternCorePrimary && f.alpha > maxAmbientHalo) maxAmbientHalo = f.alpha;
        if (f.style === p1.lanternCoreBright && f.alpha > maxAmbientCore) maxAmbientCore = f.alpha;
      }
    }

    // Strict 3-tier luminance hierarchy: focal (0.115) > player (0.088) > ambient (0.048)
    expect(maxAmbientHalo).toBeGreaterThan(0.042);
    expect(maxAmbientHalo).toBeLessThanOrEqual(0.048 + 1e-6);
    expect(maxAmbientCore).toBeGreaterThan(0.13);
    expect(maxAmbientCore).toBeLessThanOrEqual(0.048 * 3.2 + 1e-6);
    expect(maxAmbientHalo).toBeLessThan(maxPlayerHalo);
    expect(maxPlayerHalo).toBeLessThan(maxFocalHalo);

    // Visible RGB delta over 1F floorWash (#192238): halo >= 8 and inner micro-ember core >= 35
    const haloOverWash = blendRgb(haloRgb, floorWashRgb, maxAmbientHalo);
    const coreOverHaloWash = blendRgb(coreRgb, haloOverWash, maxAmbientCore);
    const haloMaxDelta = Math.max(
      Math.abs(Math.round(haloOverWash.r) - floorWashRgb.r),
      Math.abs(Math.round(haloOverWash.g) - floorWashRgb.g),
      Math.abs(Math.round(haloOverWash.b) - floorWashRgb.b),
    );
    const coreMaxDelta = Math.max(
      Math.abs(Math.round(coreOverHaloWash.r) - floorWashRgb.r),
      Math.abs(Math.round(coreOverHaloWash.g) - floorWashRgb.g),
      Math.abs(Math.round(coreOverHaloWash.b) - floorWashRgb.b),
    );
    expect(haloMaxDelta, 'ambient halo peak RGB delta >= 8').toBeGreaterThanOrEqual(8);
    expect(coreMaxDelta, 'ambient inner ember core peak RGB delta >= 35').toBeGreaterThanOrEqual(35);

    // Strict sRGB + Machado 2009 P/D/T WCAG 2.1 AA >= 4.5:1 across ALL 18 foreground tokens
    const fgTokens: readonly (readonly [string, string])[] = [
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['weaknessViolet', PALETTE.weaknessViolet],
      ['jadeBright', PALETTE.jadeBright],
      ['clanCorrode', PALETTE.clanCorrode],
      ['clanEcho', PALETTE.clanEcho],
      ['clanEmber', PALETTE.clanEmber],
      ['elMetal', PALETTE.elMetal],
      ['elWood', PALETTE.elWood],
      ['elWater', PALETTE.elWater],
      ['elFire', PALETTE.elFire],
      ['elEarth', PALETTE.elEarth],
    ];

    for (const [groundName, groundRgb] of [
      ['floorBase', floorBaseRgb],
      ['floorWash', floorWashRgb],
    ] as const) {
      const blended = blendRgb(haloRgb, groundRgb, maxAmbientHalo);
      const lum = rgbLuminance(blended);
      expect(lum, `1F ${groundName} + ambient halo L=${lum.toFixed(6)} <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(lum, `1F ${groundName} + ambient halo L <= 0.032`).toBeLessThanOrEqual(0.032);
      expect(lum, `1F ${groundName} + ambient halo L < L(wallCap)`).toBeLessThan(wallCapLum);

      for (const [label, hex] of fgTokens) {
        const fgRgb = hexToRgb(hex);
        const normalCr = lumContrast(rgbLuminance(fgRgb), lum);
        expect(
          normalCr,
          `${label} (${hex}) vs 1F ${groundName} + ambient halo [Normal]=${normalCr.toFixed(3)} >= 4.5:1`,
        ).toBeGreaterThanOrEqual(4.5);

        for (const [cvdName, matrix] of CVD_MATRICES) {
          const cvdCr = lumContrast(cvdLuminance(fgRgb, matrix), cvdLuminance(blended, matrix));
          expect(
            cvdCr,
            `${label} (${hex}) vs 1F ${groundName} + ambient halo [${cvdName}]=${cvdCr.toFixed(3)} >= 4.5:1`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('5. holds across tileSize 12..64, dirty/extreme/negative/non-safe/TOCTOU/hostile inputs, mid-draw unwind, and static source hygiene invariants', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;

    // 5a. Tile-size sweep ts = 12..64 on sparse anchor room
    const roomCells: DungeonRenderCell[] = [];
    for (let y = 1; y <= 5; y += 1) {
      for (let x = 1; x <= 6; x += 1) {
        roomCells.push(makeCell(x, y));
      }
    }
    for (const ts of [12, 16, 20, 24, 32, 48, 64] as const) {
      const expectedMoteR = Math.max(0.85, (1.45 * ts) / TILE_METRICS.size);
      const expectedHaloR = expectedMoteR * 2.2;
      const rec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(rec.ctx, roomCells, 24, 24, ts, theme1, 0.9, undefined, undefined, 800, 600);
      expect(rec.getSaveDepth(), `ts=${ts}: saveDepth === 0`).toBe(0);
      expect(rec.fillStyleWrites.length, `ts=${ts}: <= 2 fillStyle writes`).toBeLessThanOrEqual(2);
      expect(rec.fills.length, `ts=${ts}: emits sparse motes`).toBeGreaterThanOrEqual(8);
      for (const f of rec.fills) {
        const a = f.arcs[0];
        expect(a).toBeDefined();
        if (a !== undefined) {
          expect(Number.isFinite(a.x) && Number.isFinite(a.y) && a.r > 0).toBe(true);
          expect(a.r).toBeCloseTo(f.style === p1.lanternCorePrimary ? expectedHaloR : expectedMoteR, 5);
        }
      }
    }

    // 5b. Degenerate / sparse-null / extreme-finite / negative / non-safe-int / TOCTOU / hostile alpha / mid-draw throw resilience
    const dirtyCells = [
      null,
      undefined,
      makeCell(Number.NaN, 2),
      makeCell(1e300, 1e300),
      makeCell(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
      makeCell(1, 1), // valid even-parity courtyard plinth anchor
    ] as unknown as readonly DungeonRenderCell[];

    for (const badT of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0, -2.5] as const) {
      const rec = createRecordingCtx();
      expect(() =>
        drawCourtyardLanternMotesOverlay(rec.ctx, dirtyCells, 0, 0, 48, theme1, badT, undefined, undefined, 640, 480),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      const emittedTiles = new Set(
        rec.fills
          .filter((f) => f.style === p1.lanternCoreBright)
          .map((f) => tileKeyOfFill(f, 0, 0, 48)),
      );
      expect(emittedTiles).toEqual(new Set(['1,1']));
    }

    // Extreme finite coordinates & huge tileSizes (no overflow / NaN / throw)
    const extremeCases = [
      ['originX=-MAX_VALUE, ts=1e307', -Number.MAX_VALUE, 0, 1e307, [makeCell(-1, 1), makeCell(0, 0), makeCell(1, 1)]],
      ['originX=0, ts=9e307', 0, 0, 9e307, [makeCell(-2, -2), makeCell(0, 0), makeCell(1, 1)]],
      ['originX=0, ts=1.2e308', 0, 0, 1.2e308, [makeCell(-1, -1), makeCell(0, 0), makeCell(1, 1)]],
      ['originX=0, ts=1.3e308 (moteR overflow early-return)', 0, 0, 1.3e308, [makeCell(0, 0), makeCell(1, 1)]],
    ] as const;
    for (const [label, ox, oy, ts, cells] of extremeCases) {
      const extRec = createRecordingCtx();
      expect(
        () => drawCourtyardLanternMotesOverlay(extRec.ctx, cells, ox, oy, ts, theme1, 0.72),
        label,
      ).not.toThrow();
      expect(extRec.getSaveDepth(), `${label}: saveDepth === 0`).toBe(0);
      for (const f of extRec.fills) {
        for (const a of f.arcs) {
          expect(
            Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.r) && a.r > 0,
            `${label}: emitted arc must remain strictly finite`,
          ).toBe(true);
        }
      }
    }

    // Negative coordinates (valid negative even-parity plinth anchors render cleanly when mapped on-screen)
    const negCells: DungeonRenderCell[] = [];
    const expectedNegAnchors: string[] = [];
    for (let y = -8; y <= -1; y += 1) {
      for (let x = -8; x <= -1; x += 1) {
        negCells.push(makeCell(x, y));
        if (refIsCourtyardPlinthAnchor(x, y) && expectedNegAnchors.length < 8) {
          expectedNegAnchors.push(`${x},${y}`);
        }
      }
    }
    expect(expectedNegAnchors.length).toBeGreaterThanOrEqual(4);
    const negOriginX = 480;
    const negOriginY = 480;
    const negRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(negRec.ctx, negCells, negOriginX, negOriginY, 48, theme1, 0.72, undefined, undefined, 640, 640);
    expect(negRec.getSaveDepth()).toBe(0);
    const negEmitted = new Set(
      negRec.fills
        .filter((f) => f.style === p1.lanternCoreBright)
        .map((f) => tileKeyOfFill(f, negOriginX, negOriginY, 48)),
    );
    expect(negEmitted).toEqual(new Set(expectedNegAnchors));

    // Non-safe integers & sum-overflow coordinates MUST be safely rejected by isCourtyardPlinthAnchor (0 draws, 0 throws)
    const unsafeIntCells: readonly DungeonRenderCell[] = [
      makeCell(Number.MAX_SAFE_INTEGER + 1, 0),
      makeCell(Number.MAX_SAFE_INTEGER + 1, 2),
      makeCell(Number.MIN_SAFE_INTEGER - 1, 0),
      makeCell(Number.MIN_SAFE_INTEGER - 1, -2),
      makeCell(Number.MAX_SAFE_INTEGER, 1), // safe individually, gx + gy overflows MAX_SAFE_INTEGER
      makeCell(Number.MIN_SAFE_INTEGER, -1), // safe individually, gx + gy underflows MIN_SAFE_INTEGER
    ];
    const unsafeRec = createRecordingCtx();
    expect(() =>
      drawCourtyardLanternMotesOverlay(unsafeRec.ctx, unsafeIntCells, 0, 0, 48, theme1, 0.72),
    ).not.toThrow();
    expect(unsafeRec.fills, 'non-safe integer & sum-overflow coords emit 0 Loop 4 motes').toHaveLength(0);
    expect(unsafeRec.counts.save).toBe(0);

    // Loop 4 hit-anchor path (1, 1) TOCTOU protection: stateful cell.x / cell.y / cell.marker getters read ONCE per pass
    {
      expect(refIsCourtyardPlinthAnchor(1, 1)).toBe(true);
      let hitXReads = 0;
      let hitYReads = 0;
      let hitMarkerReads = 0;
      const statefulHitAnchor: DungeonRenderCell = {
        get x(): number {
          hitXReads += 1;
          // Read 1 (Loop 4): returns 1 (hits verified anchor (1,1)); any 2nd read in Loop 4 would return 99 and displace/cull it
          return hitXReads === 1 ? 1 : 99;
        },
        get y(): number {
          hitYReads += 1;
          return hitYReads === 1 ? 1 : 99;
        },
        walkable: true,
        fog: 'visible',
        get marker(): RoomMarker {
          hitMarkerReads += 1;
          // Read 1 (Loop 1) + Read 2 (Loop 4): 'none'; any extra read flips to 'boss'
          return hitMarkerReads <= 2 ? 'none' : 'boss';
        },
        hasLantern: false,
      };
      const toctouHitRec = createRecordingCtx();
      // Second cell (1,1) marked 'boss' is skipped by Loop 1 & Loop 4 while supplying the clip rect for tile (1,1) in Step 4
      drawCourtyardLanternMotesOverlay(
        toctouHitRec.ctx,
        [statefulHitAnchor, makeCell(1, 1, { marker: 'boss' })],
        0,
        0,
        48,
        theme1,
        0.72,
        undefined,
        undefined,
        640,
        480,
      );
      expect(hitXReads, 'Loop 4 hit-anchor reads cell.x once (+ once in Step 4)').toBe(2);
      expect(hitYReads, 'Loop 4 hit-anchor reads cell.y once (+ once in Step 4)').toBe(2);
      expect(hitMarkerReads, 'Loop 1 & Loop 4 each read cell.marker once').toBe(2);
      const toctouHitTiles = new Set(
        toctouHitRec.fills
          .filter((f) => f.style === p1.lanternCoreBright)
          .map((f) => tileKeyOfFill(f, 0, 0, 48)),
      );
      expect(toctouHitTiles, 'Loop 4 hit-anchor emits strictly from its single snapshotted (1,1)').toEqual(
        new Set(['1,1']),
      );

      // Stateful marker getter returning 'boss' on Loop 4 snapshot and 'none' thereafter MUST still be skipped (single-snapshot defense)
      let bossFlipMarkerReads = 0;
      let bossFlipXReads = 0;
      const statefulBossFlip: DungeonRenderCell = {
        get x(): number {
          bossFlipXReads += 1;
          return 1;
        },
        y: 1,
        walkable: true,
        fog: 'visible',
        get marker(): RoomMarker {
          bossFlipMarkerReads += 1;
          return bossFlipMarkerReads === 2 ? 'boss' : 'none';
        },
        hasLantern: false,
      };
      const bossFlipRec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        bossFlipRec.ctx,
        [statefulBossFlip],
        0,
        0,
        48,
        theme1,
        0.72,
        undefined,
        undefined,
        640,
        480,
      );
      expect(bossFlipMarkerReads, 'Loop 1 & Loop 4 single-snapshot marker reads total 2').toBe(2);
      expect(bossFlipXReads, 'boss snapshot short-circuits before reading cell.x').toBe(0);
      expect(bossFlipRec.fills, 'single-snapshot boss marker prevents TOCTOU leak').toHaveLength(0);
    }

    for (const mode of ['readonly-getter', 'throwing-getter-and-setter', 'throwing-setter-only'] as const) {
      const hRec = createRecordingCtx({
        initialAlpha: 0.78,
        nonSnapshottingSaveRestore: true,
        hostileMode: mode,
      });
      expect(() =>
        drawCourtyardLanternMotesOverlay(hRec.ctx, [makeCell(1, 1)], 0, 0, 48, theme1, 0.72, undefined, undefined, 640, 480),
      ).not.toThrow();
      expect(hRec.getSaveDepth()).toBe(0);
      expect(hRec.counts.save).toBe(hRec.counts.restore);
      expect(hRec.fills.length).toBeGreaterThanOrEqual(4);
    }

    // Mid-draw throw unwinds saveDepth & clears scratch
    const throwRec = createRecordingCtx({
      initialAlpha: 0.8,
      nonSnapshottingSaveRestore: true,
      throwOnFillIndex: 1,
    });
    expect(() =>
      drawCourtyardLanternMotesOverlay(throwRec.ctx, roomCells, 0, 0, 48, theme1, 0.72, undefined, undefined, 640, 480),
    ).toThrow('simulated sparse mote fill failure at #1');
    expect(throwRec.getSaveDepth()).toBe(0);
    expect(throwRec.getAlpha()).toBeCloseTo(0.8, 6);

    const followRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(followRec.ctx, [makeCell(6, 4)], 0, 0, 48, theme1, 0.72, undefined, undefined, 640, 480);
    const followTiles = new Set(
      followRec.fills
        .filter((f) => f.style === p1.lanternCoreBright)
        .map((f) => tileKeyOfFill(f, 0, 0, 48)),
    );
    expect(followTiles).toEqual(new Set(['6,4']));

    // 5c. Static source hygiene guard on isCourtyardPlinthAnchor & drawCourtyardLanternMotesOverlay
    const src = readFileSync(resolve('src/render/tiles.ts'), 'utf8');
    const fnStart = src.indexOf('function isCourtyardPlinthAnchor(');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = src.indexOf('function drawLightPoolsForClip(', fnStart);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const block = src.slice(fnStart, fnEnd);
    const codeOnly = block.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

    const dotAlphaRe = new RegExp(`\\.${ALPHA_PROP}\\b`);
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    expect(block).not.toContain(SHADOW_PROP);
    expect(codeOnly).not.toMatch(dotAlphaRe);
    expect(codeOnly).not.toContain('withAlpha(');
    expect(block).not.toContain('@ts-' + 'ignore');
    expect(block).not.toContain('eslint-' + 'disable');
    expect(codeOnly).not.toMatch(anyTypeRe);
    expect(codeOnly).not.toMatch(/[\w)\]]!\s*[.[,;)]/);
    expect(codeOnly).not.toContain('Math.random');
    expect(codeOnly).not.toContain('Date.now');
  });

  it('6. [WORLD-VIS-1F3F-DARK-HALL-ANCHORS / WORLD-AUD-23.3] reserves >= 2 far dark-courtyard plinth slots behind 7+ sconces/landmarks (with 8-sconce backfill parity) and applies anisotropic X/Y pre-cull at tileSize=15 with 0 off-screen draws', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const tileSize = 48;

    // 6a. Exact R19 seed=41 f1.png reproduction:
    //     7 priority emitters near player (2 landmarks + 5 wall sconces + player) + upper-row lit plinths
    //     placed AHEAD of genuinely dark far-courtyard plain plinths (strictly outside player warm light
    //     pool 3.536 tiles AND every sconce/lantern warm light pool 3.4 tiles).
    const playerX = 6;
    const playerY = 3;
    const playerLightR = TILE_METRICS.lanternRadiusTiles * 1.04;
    const lanternLightR = TILE_METRICS.lanternRadiusTiles;

    const sconces: readonly DungeonRenderCell[] = [
      makeCell(3, 1, { walkable: false, hasLantern: true }),
      makeCell(5, 1, { walkable: false, hasLantern: true }),
      makeCell(7, 1, { walkable: false, hasLantern: true }),
      makeCell(9, 1, { walkable: false, hasLantern: true }),
      makeCell(11, 1, { walkable: false, hasLantern: true }),
    ];

    const isOutsideAll1fLights = (gx: number, gy: number): boolean => {
      const padX = Math.max(0, Math.abs(gx - playerX) - 0.5);
      const padY = Math.max(0, Math.abs(gy - playerY) - 0.5);
      if (padX * padX + padY * padY <= playerLightR * playerLightR) {
        return false;
      }
      for (const s of sconces) {
        const sadX = Math.max(0, Math.abs(gx - s.x) - 0.5);
        const sadY = Math.max(0, Math.abs(gy - (s.y + 0.4)) - 0.5);
        if (sadX * sadX + sadY * sadY <= lanternLightR * lanternLightR) {
          return false;
        }
      }
      return true;
    };

    const courtyardCells: DungeonRenderCell[] = [
      // 2 landmarks (Loop 1)
      makeCell(2, 2, { marker: 'entrance' }),
      makeCell(4, 2, { marker: 'sanctuary' }),
      // 5 wall-sconce target south floor tiles (Loop 1b -> combined 7 focal emitters!)
      makeCell(3, 2),
      makeCell(5, 2),
      makeCell(7, 2),
      makeCell(9, 2),
      makeCell(11, 2),
      // Player tile (Loop 2)
      makeCell(playerX, playerY),
    ];

    // Add near/lit plinth anchors AHEAD of far dark courtyard plinths
    const nearLitPlinths: string[] = [];
    for (let y = 3; y <= 5; y += 1) {
      for (let x = 3; x <= 10; x += 1) {
        if (x === playerX && y === playerY) continue;
        courtyardCells.push(makeCell(x, y));
        if (refIsCourtyardPlinthAnchor(x, y) && !isOutsideAll1fLights(x, y)) {
          nearLitPlinths.push(`${x},${y}`);
        }
      }
    }
    expect(nearLitPlinths.length).toBeGreaterThanOrEqual(4);

    // Add far dark courtyard chamber (rows y = 9..12, x = 1..15) strictly outside ALL light pools
    const farDarkPlinthSet = new Set<string>();
    for (let y = 9; y <= 12; y += 1) {
      for (let x = 1; x <= 15; x += 1) {
        courtyardCells.push(makeCell(x, y));
        if (refIsCourtyardPlinthAnchor(x, y) && isOutsideAll1fLights(x, y)) {
          farDarkPlinthSet.add(`${x},${y}`);
        }
      }
    }
    expect(farDarkPlinthSet.size).toBeGreaterThanOrEqual(5);

    const reservedRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      reservedRec.ctx,
      courtyardCells,
      0,
      0,
      tileSize,
      theme1,
      0.72,
      playerX,
      playerY,
      1280,
      720,
      sconces,
    );
    expect(reservedRec.getSaveDepth()).toBe(0);
    expect(reservedRec.fillStyleWrites.length).toBeLessThanOrEqual(2);
    expect(reservedRec.fillStyleWrites).toEqual([p1.lanternCorePrimary, p1.lanternCoreBright]);
    expect(extractUniqueRgba(reservedRec.styles)).toEqual([]);

    const emittedCoreTiles = new Set(
      reservedRec.fills
        .filter((f) => f.style === p1.lanternCoreBright)
        .map((f) => tileKeyOfFill(f, 0, 0, tileSize)),
    );
    expect(emittedCoreTiles.size, 'strictly respects MAX_COURTYARD_MOTE_EMITTERS = 8').toBe(8);

    const emittedFarDark = Array.from(emittedCoreTiles).filter((k) => farDarkPlinthSet.has(k));
    expect(
      emittedFarDark.length,
      '1F far dark courtyard plinths must reserve >= 2 emitter slots even behind 7 sconces/landmarks + player',
    ).toBeGreaterThanOrEqual(2);
    for (const darkKey of emittedFarDark) {
      const darkHalos = reservedRec.fills.filter(
        (f) => f.style === p1.lanternCorePrimary && tileKeyOfFill(f, 0, 0, tileSize) === darkKey,
      );
      expect(darkHalos.length).toBeGreaterThanOrEqual(2);
      for (const h of darkHalos) {
        expect(h.alpha, `far dark plinth ${darkKey} stays in ambient tier <= 0.048`).toBeLessThanOrEqual(
          0.048 + 1e-6,
        );
      }
    }

    // 6b. Compact-room backfill parity: 8 sconces/landmarks with 0 far dark plinths MUST backfill all 8/8!
    const compactEightCells: DungeonRenderCell[] = [
      makeCell(2, 2, { marker: 'entrance' }),
      makeCell(4, 2, { marker: 'sanctuary' }),
      makeCell(6, 2, { marker: 'relic' }),
      makeCell(3, 2),
      makeCell(5, 2),
      makeCell(7, 2),
      makeCell(9, 2),
      makeCell(11, 2),
      makeCell(playerX, playerY),
      // Near-lit plinths only (0 far dark plinths!)
      makeCell(4, 4),
      makeCell(6, 4),
      makeCell(8, 4),
    ];
    const compactRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      compactRec.ctx,
      compactEightCells,
      0,
      0,
      tileSize,
      theme1,
      0.72,
      playerX,
      playerY,
      1280,
      720,
      sconces,
    );
    expect(compactRec.getSaveDepth()).toBe(0);
    const compactTiles = new Set(
      compactRec.fills
        .filter((f) => f.style === p1.lanternCoreBright)
        .map((f) => tileKeyOfFill(f, 0, 0, tileSize)),
    );
    expect(compactTiles, 'compact room with 0 far dark plinths backfills all 8 sconces/landmarks').toEqual(
      new Set(['2,2', '4,2', '6,2', '3,2', '5,2', '7,2', '9,2', '11,2']),
    );

    // 6c. [WORLD-AUD-23.3][P2] Clamped anisotropic X/Y pre-cull across small tile sizes ts = 12, 13, 15:
    //     cullReachX <= halfTile and cullReachY <= halfTile so flush x=-1/rightCol AND y=-1/bottomRow
    //     apron tiles steal 0 slots and emit 0 invisible off-screen draws at ts = 12, 13, and 15, while
    //     on-screen vaults (4,2)/(5,2) stay 100% rendered on-screen!
    for (const smallTs of [12, 13, 15] as const) {
      const vpW = 20 * smallTs;
      const vpH = 16 * smallTs;
      const rightCol = 20;
      const bottomRow = 16;

      const flushXApron: DungeonRenderCell[] = [];
      for (let y = 0; y < 12; y += 1) {
        flushXApron.push(makeCell(-1, y, { marker: y % 2 === 0 ? 'vault' : 'none', hasLantern: y % 3 === 0 }));
        flushXApron.push(makeCell(rightCol, y, { marker: y % 2 === 0 ? 'relic' : 'none' }));
      }

      const apronOnlyRec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        apronOnlyRec.ctx,
        flushXApron,
        0,
        0,
        smallTs,
        theme1,
        0.72,
        undefined,
        undefined,
        vpW,
        vpH,
      );
      expect(apronOnlyRec.fills, `ts=${smallTs} flush x=-1/rightCol apron emits 0 invisible off-screen fills`).toHaveLength(0);
      expect(apronOnlyRec.counts.save, `ts=${smallTs} flush x=-1/rightCol apron skips ctx.save`).toBe(0);
      expect(apronOnlyRec.counts.clip, `ts=${smallTs} flush x=-1/rightCol apron skips ctx.clip`).toBe(0);

      const flushYApron: DungeonRenderCell[] = [];
      for (let x = 0; x < 16; x += 1) {
        flushYApron.push(makeCell(x, -1, { marker: 'vault' }));
        flushYApron.push(makeCell(x, bottomRow, { marker: 'relic' }));
      }
      const apronYRec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        apronYRec.ctx,
        flushYApron,
        0,
        0,
        smallTs,
        theme1,
        0.72,
        undefined,
        undefined,
        vpW,
        vpH,
      );
      expect(apronYRec.fills, `ts=${smallTs} flush y=-1/bottomRow apron emits 0 invisible off-screen fills`).toHaveLength(0);
      expect(apronYRec.counts.save, `ts=${smallTs} flush y=-1/bottomRow apron skips ctx.save`).toBe(0);

      const combinedCells: DungeonRenderCell[] = [
        ...flushXApron,
        ...flushYApron,
        makeCell(0, 2, { marker: 'none' }),
        makeCell(4, 2, { marker: 'vault' }),
        makeCell(5, 2, { marker: 'vault' }),
      ];
      const combinedRec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        combinedRec.ctx,
        combinedCells,
        0,
        0,
        smallTs,
        theme1,
        0.72,
        undefined,
        undefined,
        vpW,
        vpH,
      );
      expect(combinedRec.getSaveDepth(), `ts=${smallTs}`).toBe(0);
      const emittedTiles = new Set(
        combinedRec.fills
          .filter((f) => f.style === p1.lanternCoreBright)
          .map((f) => tileKeyOfFill(f, 0, 0, smallTs)),
      );
      expect(emittedTiles.has('4,2'), `ts=${smallTs} on-screen vault (4,2) MUST NOT be starved by apron`).toBe(true);
      expect(emittedTiles.has('5,2'), `ts=${smallTs} on-screen vault (5,2) MUST NOT be starved by apron`).toBe(true);
      expect(emittedTiles.has('-1,0'), `ts=${smallTs} off-screen (-1,0) must not emit`).toBe(false);
      for (const f of combinedRec.fills) {
        const a = f.arcs[0];
        expect(a).toBeDefined();
        if (a !== undefined) {
          expect(a.x + a.r, `ts=${smallTs} every emitted arc must intersect viewport X > 0`).toBeGreaterThan(0);
          expect(a.x - a.r, `ts=${smallTs} every emitted arc must intersect viewport X < vpW`).toBeLessThan(vpW);
          expect(a.y + a.r, `ts=${smallTs} every emitted arc must intersect viewport Y > 0`).toBeGreaterThan(0);
          expect(a.y - a.r, `ts=${smallTs} every emitted arc must intersect viewport Y < vpH`).toBeLessThan(vpH);
        }
      }
    }

    // 6d. Off-buffer visible ground lantern present ONLY in activeLanternCells (absent from visibleWalkableCells):
    //     Must still be recorded into SCRATCH_COURTYARD_LIGHT_SOURCES so edge plinths lit by it (e.g. x=0..2, y=3
    //     within 3.4 tiles of (-1, 3)) are NOT misclassified as far dark plinths ahead of genuinely dark x=10..15!
    {
      const offBufferGroundLantern = makeCell(-1, 3, { walkable: true, fog: 'visible', hasLantern: true });
      const edgeLitPlinths: string[] = [];
      const edgeCells: DungeonRenderCell[] = [
        // 6 priority landmarks (fills pre-ambient cap = 6, reserving 2 slots for genuinely far dark plinths!)
        makeCell(1, 0, { marker: 'entrance' }),
        makeCell(3, 0, { marker: 'sanctuary' }),
        makeCell(5, 0, { marker: 'relic' }),
        makeCell(7, 0, { marker: 'vault' }),
        makeCell(9, 0, { marker: 'sanctuary' }),
        makeCell(11, 0, { marker: 'relic' }),
      ];
      // Edge plinths at x=0..2, y=2..4 lit ONLY by off-buffer ground lantern (-1, 3) (placed AHEAD of far dark hall!)
      for (let y = 2; y <= 4; y += 1) {
        for (let x = 0; x <= 2; x += 1) {
          edgeCells.push(makeCell(x, y));
          if (refIsCourtyardPlinthAnchor(x, y)) {
            edgeLitPlinths.push(`${x},${y}`);
          }
        }
      }
      expect(edgeLitPlinths.length).toBeGreaterThanOrEqual(2);
      // Genuinely far dark plinths at x=10..15, y=9..12 strictly outside (-1, 3) light pool
      const trulyDarkPlinths = new Set<string>();
      for (let y = 9; y <= 12; y += 1) {
        for (let x = 10; x <= 15; x += 1) {
          edgeCells.push(makeCell(x, y));
          if (refIsCourtyardPlinthAnchor(x, y)) {
            trulyDarkPlinths.add(`${x},${y}`);
          }
        }
      }
      expect(trulyDarkPlinths.size).toBeGreaterThanOrEqual(3);

      const offBufRec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        offBufRec.ctx,
        edgeCells,
        0,
        0,
        tileSize,
        theme1,
        0.72,
        undefined,
        undefined,
        1280,
        720,
        [offBufferGroundLantern],
      );
      expect(offBufRec.getSaveDepth()).toBe(0);
      const emittedKeys = new Set(
        offBufRec.fills
          .filter((f) => f.style === p1.lanternCoreBright)
          .map((f) => tileKeyOfFill(f, 0, 0, tileSize)),
      );
      expect(emittedKeys.size).toBe(8);
      for (const litEdgeKey of edgeLitPlinths) {
        expect(
          emittedKeys.has(litEdgeKey),
          `edge plinth ${litEdgeKey} lit by off-buffer ground lantern (-1,3) must NOT consume reserved far-dark slots`,
        ).toBe(false);
      }
      const pickedDark = Array.from(emittedKeys).filter((k) => trulyDarkPlinths.has(k));
      expect(
        pickedDark.length,
        'reserved >= 2 slots must go to genuinely dark plinths outside off-buffer ground lantern (-1,3)',
      ).toBeGreaterThanOrEqual(2);
    }
  });
});
