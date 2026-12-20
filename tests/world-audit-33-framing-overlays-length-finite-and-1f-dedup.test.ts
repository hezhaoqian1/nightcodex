import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  VIEWPORT,
  hashVisualSeed,
  type FogState,
  type RoomMarker,
} from '../src/render/coords';
import {
  FLOOR_THEMES,
  hashGridSeed,
  type FloorNumber,
  type FloorThemeSpec,
  type FramedSpecialRoomMarker,
} from '../src/render/floorThemes';
import { PALETTE } from '../src/render/palette';
import {
  COURTYARD_HEARTH_AMBER_WASH,
  COURTYARD_HEARTH_BRONZE_FILLET,
  SEAL_COURT_VERDIGRIS_PATINA,
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
  disposeTileCaches,
  drawBellGalleryResonanceOverlay,
  drawCorrodeTideOverlay,
  drawCourtyardHearthGlowOverlay,
  drawCourtyardLanternMotesOverlay,
  drawDungeonTile,
  drawDungeonViewport,
  drawPatrolLanternBeacon,
  drawSealCourtAmbientOverlay,
  drawStaticDungeonPass,
  drawSteleBrazierBeacon,
  drawSteleCloisterMistDriftOverlay,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
  type SteleBrazierRenderItem,
  type SteleBrazierRenderState,
  type TileRenderInput,
} from '../src/render/tiles';

// =============================================================================
// Headless Canvas2D Recording Harness (Zero bare alpha writes, Zero blur)
// =============================================================================

const ALPHA_PROP = 'global' + 'Alpha';
const FORBIDDEN_BLUR = 'shadow' + 'Blur';

interface RecordedPoint {
  readonly x: number;
  readonly y: number;
}

interface RecordedSegment {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedStroke {
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly points: readonly RecordedPoint[];
  readonly segments: readonly RecordedSegment[];
  readonly arcs: readonly RecordedArc[];
  readonly clipRects: readonly RecordedRect[];
}

interface RecordedFill {
  readonly style: string;
  readonly alpha: number;
  readonly points: readonly RecordedPoint[];
  readonly arcs: readonly RecordedArc[];
  readonly clipRects: readonly RecordedRect[];
}

interface RecordedFillRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly style: string;
  readonly alpha: number;
}

interface NonFiniteCall {
  readonly method: string;
  readonly args: readonly number[];
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokes: RecordedStroke[];
  readonly fills: RecordedFill[];
  readonly fillRects: RecordedFillRect[];
  readonly clips: (readonly RecordedRect[])[];
  readonly nonFiniteCalls: NonFiniteCall[];
  readonly counts: {
    save: number;
    restore: number;
    clip: number;
    fill: number;
    stroke: number;
    fillRect: number;
  };
  readonly getSaveDepth: () => number;
}

function createRecordingCtx(): RecordingCtxHandle {
  const strokes: RecordedStroke[] = [];
  const fills: RecordedFill[] = [];
  const fillRects: RecordedFillRect[] = [];
  const clips: (readonly RecordedRect[])[] = [];
  const nonFiniteCalls: NonFiniteCall[] = [];
  const counts = {
    save: 0,
    restore: 0,
    clip: 0,
    fill: 0,
    stroke: 0,
    fillRect: 0,
  };

  let saveDepth = 0;
  let alphaVal = 1;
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
  let curX = 0;
  let curY = 0;
  let pendingPoints: RecordedPoint[] = [];
  let pendingSegments: RecordedSegment[] = [];
  let pendingArcs: RecordedArc[] = [];
  let pendingRects: RecordedRect[] = [];
  let activeClipRects: RecordedRect[] = [];

  interface Snap {
    readonly fillStyle: unknown;
    readonly strokeStyle: unknown;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly alphaVal: number;
    readonly globalCompositeOperation: GlobalCompositeOperation;
    readonly tx: number;
    readonly ty: number;
    readonly sx: number;
    readonly sy: number;
    readonly activeClipRects: RecordedRect[];
  }
  const stack: Snap[] = [];

  const checkFinite = (method: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push({ method, args: [...vals] });
        return;
      }
    }
  };

  const toStyle = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (v !== null && typeof v === 'object' && '__gradKey' in v) {
      return String((v as { readonly __gradKey: unknown }).__gradKey);
    }
    return 'gradient';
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
      checkFinite('lineWidth', [v]);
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
      counts.save += 1;
      saveDepth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        alphaVal,
        globalCompositeOperation,
        tx,
        ty,
        sx,
        sy,
        activeClipRects: activeClipRects.slice(),
      });
    },
    restore(): void {
      counts.restore += 1;
      saveDepth -= 1;
      const snap = stack.pop();
      if (snap !== undefined) {
        fillStyle = snap.fillStyle;
        strokeStyle = snap.strokeStyle;
        lineWidth = snap.lineWidth;
        lineCap = snap.lineCap;
        lineJoin = snap.lineJoin;
        alphaVal = snap.alphaVal;
        globalCompositeOperation = snap.globalCompositeOperation;
        tx = snap.tx;
        ty = snap.ty;
        sx = snap.sx;
        sy = snap.sy;
        activeClipRects = snap.activeClipRects;
      }
    },
    setTransform(): void {},
    resetTransform(): void {
      tx = 0;
      ty = 0;
      sx = 1;
      sy = 1;
    },
    beginPath(): void {
      pendingPoints = [];
      pendingSegments = [];
      pendingArcs = [];
      pendingRects = [];
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      curX = tx + x * sx;
      curY = ty + y * sy;
      pendingPoints.push({ x: curX, y: curY });
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      const nx = tx + x * sx;
      const ny = ty + y * sy;
      pendingSegments.push({ x0: curX, y0: curY, x1: nx, y1: ny });
      curX = nx;
      curY = ny;
      pendingPoints.push({ x: nx, y: ny });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      pendingPoints.push({ x: tx + cpx * sx, y: ty + cpy * sy });
      curX = tx + x * sx;
      curY = ty + y * sy;
      pendingPoints.push({ x: curX, y: curY });
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      pendingPoints.push({ x: tx + cp1x * sx, y: ty + cp1y * sy });
      pendingPoints.push({ x: tx + cp2x * sx, y: ty + cp2y * sy });
      curX = tx + x * sx;
      curY = ty + y * sy;
      pendingPoints.push({ x: curX, y: curY });
    },
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      checkFinite('arc', [x, y, r, sa, ea]);
      pendingArcs.push({
        x: tx + x * sx,
        y: ty + y * sy,
        r: Math.abs(r * Math.max(Math.abs(sx), Math.abs(sy))),
      });
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      sa: number,
      ea: number,
    ): void {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      pendingArcs.push({ x: tx + x * sx, y: ty + y * sy, r: Math.max(rx, ry) });
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      const rect: RecordedRect = {
        x: tx + x * sx,
        y: ty + y * sy,
        w: w * sx,
        h: h * sy,
      };
      pendingRects.push(rect);
      pendingPoints.push({ x: rect.x, y: rect.y });
    },
    clip(): void {
      counts.clip += 1;
      activeClipRects = pendingRects.slice();
      clips.push(activeClipRects.slice());
    },
    translate(dx: number, dy: number): void {
      checkFinite('translate', [dx, dy]);
      tx += dx * sx;
      ty += dy * sy;
    },
    scale(kx: number, ky: number): void {
      checkFinite('scale', [kx, ky]);
      sx *= kx;
      sy *= ky;
    },
    rotate(a: number): void {
      checkFinite('rotate', [a]);
    },
    setLineDash(segs: readonly number[]): void {
      checkFinite('setLineDash', segs);
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      counts.fillRect += 1;
      checkFinite('fillRect', [x, y, w, h]);
      fillRects.push({
        x: tx + x * sx,
        y: ty + y * sy,
        w: w * sx,
        h: h * sy,
        style: toStyle(fillStyle),
        alpha: alphaVal,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
    },
    drawImage(): void {},
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      return {
        __gradKey: `lin:${Math.round(x0)},${Math.round(y0)},${Math.round(x1)},${Math.round(y1)}`,
        addColorStop(): void {},
      } as unknown as CanvasGradient;
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): CanvasGradient {
      checkFinite('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      return {
        __gradKey: `rad:${Math.round(x0)},${Math.round(y0)},${Math.round(r1)}`,
        addColorStop(): void {},
      } as unknown as CanvasGradient;
    },
    fill(): void {
      counts.fill += 1;
      fills.push({
        style: toStyle(fillStyle),
        alpha: alphaVal,
        points: pendingPoints.slice(),
        arcs: pendingArcs.slice(),
        clipRects: activeClipRects.slice(),
      });
    },
    stroke(): void {
      counts.stroke += 1;
      strokes.push({
        style: toStyle(strokeStyle),
        alpha: alphaVal,
        lineWidth,
        points: pendingPoints.slice(),
        segments: pendingSegments.slice(),
        arcs: pendingArcs.slice(),
        clipRects: activeClipRects.slice(),
      });
    },
  };

  Object.defineProperty(raw, ALPHA_PROP, {
    configurable: true,
    enumerable: true,
    get: () => alphaVal,
    set: (v: number) => {
      checkFinite('alpha', [v]);
      alphaVal = v;
    },
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    strokes,
    fills,
    fillRects,
    clips,
    nonFiniteCalls,
    counts,
    getSaveDepth: () => saveDepth,
  };
}

function makeCell(
  x: number,
  y: number,
  overrides: {
    readonly walkable?: boolean;
    readonly fog?: FogState;
    readonly marker?: RoomMarker;
    readonly hasLantern?: boolean;
    readonly isCorridor?: boolean;
    readonly framingMarker?: FramedSpecialRoomMarker;
  } = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: overrides.walkable ?? true,
    fog: overrides.fog ?? 'visible',
    marker: overrides.marker ?? 'none',
    hasLantern: overrides.hasLantern ?? false,
    ...(overrides.isCorridor !== undefined ? { isCorridor: overrides.isCorridor } : {}),
    ...(overrides.framingMarker !== undefined ? { framingMarker: overrides.framingMarker } : {}),
  };
}

function makeThrowingFramingMarkerCell(
  x: number,
  y: number,
  overrides: {
    readonly walkable?: boolean;
    readonly fog?: FogState;
    readonly marker?: RoomMarker;
    readonly hasLantern?: boolean;
  } = {},
): DungeonRenderCell {
  const obj: Record<string, unknown> = {
    x,
    y,
    walkable: overrides.walkable ?? true,
    fog: overrides.fog ?? 'visible',
    marker: overrides.marker ?? 'none',
    hasLantern: overrides.hasLantern ?? false,
  };
  Object.defineProperty(obj, 'framingMarker', {
    configurable: true,
    enumerable: true,
    get(): never {
      throw new Error('simulated throwing framingMarker getter');
    },
  });
  return obj as unknown as DungeonRenderCell;
}

function makeThrowingLengthList<T>(): readonly T[] {
  const obj: Record<string, unknown> = {};
  Object.defineProperty(obj, 'length', {
    configurable: true,
    enumerable: true,
    get(): never {
      throw new Error('simulated throwing .length getter');
    },
  });
  return obj as unknown as readonly T[];
}

function makeSingleReadLengthList<T>(items: readonly T[]): {
  readonly list: readonly T[];
  readonly getLengthReads: () => number;
} {
  let reads = 0;
  const backing = items.slice();
  const proxy = new Proxy(backing, {
    get(target, prop, receiver): unknown {
      if (prop === 'length') {
        reads += 1;
        if (reads >= 2) {
          throw new Error(`TOCTOU .length read #${reads}`);
        }
        return target.length;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return {
    list: proxy as unknown as readonly T[],
    getLengthReads: () => reads,
  };
}

function makeThrowingThemeProxy(
  baseTheme: FloorThemeSpec,
  mode: 'throw-floor' | 'throw-palette' | 'throw-token' | 'toctou-read2',
): FloorThemeSpec {
  const mutablePalette = { ...baseTheme.palette };
  const mutableTheme: FloorThemeSpec = { ...baseTheme, palette: mutablePalette };
  if (mode === 'throw-floor') {
    return new Proxy(mutableTheme, {
      get(target, prop, receiver): unknown {
        if (prop === 'floor') {
          throw new Error('simulated throwing theme.floor');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  }
  if (mode === 'throw-palette') {
    return new Proxy(mutableTheme, {
      get(target, prop, receiver): unknown {
        if (prop === 'palette') {
          throw new Error('simulated throwing theme.palette');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  }
  if (mode === 'throw-token') {
    const hostilePalette = new Proxy(mutablePalette, {
      get(): never {
        throw new Error('simulated throwing theme.palette token');
      },
    });
    return new Proxy(mutableTheme, {
      get(target, prop, receiver): unknown {
        if (prop === 'palette') {
          return hostilePalette;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  }
  const paletteReads = new Map<string | symbol, number>();
  let floorReads = 0;
  let palettePropReads = 0;
  const toctouPalette = new Proxy(mutablePalette, {
    get(target, prop, receiver): unknown {
      const next = (paletteReads.get(prop) ?? 0) + 1;
      paletteReads.set(prop, next);
      if (next >= 2) {
        throw new Error(`TOCTOU theme.palette.${String(prop)} read #${next}`);
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return new Proxy(mutableTheme, {
    get(target, prop, receiver): unknown {
      if (prop === 'floor') {
        floorReads += 1;
        if (floorReads >= 2) {
          throw new Error(`TOCTOU theme.floor read #${floorReads}`);
        }
        return target.floor;
      }
      if (prop === 'palette') {
        palettePropReads += 1;
        if (palettePropReads >= 2) {
          throw new Error(`TOCTOU theme.palette read #${palettePropReads}`);
        }
        return toctouPalette;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

function refIsPlinthAnchor(seedStr: string, gx: number, gy: number): boolean {
  if (((gx + gy) & 1) !== 0) return false;
  const seed = hashVisualSeed(seedStr);
  let h = (hashGridSeed(seed, seedStr, gx, gy) + 0x6d2b79f5) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 1 | h);
  h = (h + Math.imul(h ^ (h >>> 7), 61 | h)) ^ h;
  h = (h ^ (h >>> 14)) >>> 0;
  return (h & 0xff) < 136;
}

function findPlinthCoord(seedStr: string, minX = 2, maxX = 14, minY = 2, maxY = 10): readonly [number, number] {
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      if (refIsPlinthAnchor(seedStr, x, y)) {
        return [x, y];
      }
    }
  }
  return [2, 2];
}

function segmentMinDistToPoint(seg: RecordedSegment, px: number, py: number): number {
  const dx = seg.x1 - seg.x0;
  const dy = seg.y1 - seg.y0;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    return Math.hypot(px - seg.x0, py - seg.y0);
  }
  const t = Math.max(0, Math.min(1, ((px - seg.x0) * dx + (py - seg.y0) * dy) / lenSq));
  return Math.hypot(px - (seg.x0 + t * dx), py - (seg.y0 + t * dy));
}

afterEach(() => {
  disposeTileCaches();
});

// =============================================================================
// 1. [WORLD-AUD-33.1][P1] framingMarker across 1F–5F overlays & 3F patrol hover
// =============================================================================

describe('[WORLD-AUD-33.1][P1] DungeonRenderCell.framingMarker across 1F-5F overlays and 3F patrol hover', () => {
  const TILE_SIZE = 48;

  it('1a. 5F Bell Resonance retains concentric waves for scrubbed framingMarker:"boss" both on-screen and in off-screen apron, and survives throwing framingMarker', () => {
    const theme5 = FLOOR_THEMES[5];

    // On-screen parity: explicit marker:'boss' vs scrubbed marker:'none' + framingMarker:'boss'
    const refOn = createRecordingCtx();
    drawBellGalleryResonanceOverlay(
      refOn.ctx,
      [makeCell(3, 3, { marker: 'boss' })],
      0,
      0,
      TILE_SIZE,
      theme5,
      1.2,
      undefined,
      undefined,
      480,
      360,
    );
    expect(refOn.strokes.length).toBeGreaterThan(0);

    const scrubbedOn = createRecordingCtx();
    drawBellGalleryResonanceOverlay(
      scrubbedOn.ctx,
      [makeCell(3, 3, { marker: 'none', framingMarker: 'boss' })],
      0,
      0,
      TILE_SIZE,
      theme5,
      1.2,
      undefined,
      undefined,
      480,
      360,
    );
    expect(scrubbedOn.getSaveDepth()).toBe(0);
    expect(scrubbedOn.nonFiniteCalls).toHaveLength(0);
    expect(scrubbedOn.strokes).toEqual(refOn.strokes);

    // Off-screen apron parity: boss at (0, 2) off-left with originX = -TILE_SIZE, on-screen neighbor at (1, 2)
    const gridW = 4;
    const gridH = 4;
    const makeApronGrid = (bossCell: DungeonRenderCell): (DungeonRenderCell | undefined)[] => {
      const grid = new Array<DungeonRenderCell | undefined>(gridW * gridH).fill(undefined);
      grid[2 * gridW + 0] = bossCell;
      grid[2 * gridW + 1] = makeCell(1, 2);
      return grid;
    };
    const onScreenOnly = [makeCell(1, 2)];

    const refApron = createRecordingCtx();
    drawBellGalleryResonanceOverlay(
      refApron.ctx,
      onScreenOnly,
      -TILE_SIZE,
      0,
      TILE_SIZE,
      theme5,
      1.2,
      undefined,
      undefined,
      240,
      240,
      makeApronGrid(makeCell(0, 2, { marker: 'boss' })),
      gridW,
      gridH,
    );
    expect(refApron.strokes.length).toBeGreaterThan(0);

    const scrubbedApron = createRecordingCtx();
    drawBellGalleryResonanceOverlay(
      scrubbedApron.ctx,
      onScreenOnly,
      -TILE_SIZE,
      0,
      TILE_SIZE,
      theme5,
      1.2,
      undefined,
      undefined,
      240,
      240,
      makeApronGrid(makeCell(0, 2, { marker: 'none', framingMarker: 'boss' })),
      gridW,
      gridH,
    );
    expect(scrubbedApron.getSaveDepth()).toBe(0);
    expect(scrubbedApron.strokes).toEqual(refApron.strokes);

    // Throwing framingMarker getter must not crash and must preserve valid sibling focal waves
    const throwRec = createRecordingCtx();
    expect(() =>
      drawBellGalleryResonanceOverlay(
        throwRec.ctx,
        [makeThrowingFramingMarkerCell(2, 2), makeCell(3, 3, { marker: 'none', framingMarker: 'boss' })],
        0,
        0,
        TILE_SIZE,
        theme5,
        1.2,
        undefined,
        undefined,
        480,
        360,
      ),
    ).not.toThrow();
    expect(throwRec.getSaveDepth()).toBe(0);
    expect(throwRec.strokes.length).toBe(refOn.strokes.length);
  });

  it('1b. 3F Seal Court retains focal runes/embers for framingMarker:"vault" and suppresses runes/embers on framingMarker:"boss" across player, patrol flank, and plinth passes', () => {
    const theme3 = FLOOR_THEMES[3];

    // 1. Scrubbed 3F Vault on odd-parity non-plinth tile (3, 2) must match explicit marker:'vault'
    const refVault = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      refVault.ctx,
      [makeCell(3, 2, { marker: 'vault' })],
      0,
      0,
      TILE_SIZE,
      theme3,
      1.1,
      undefined,
      undefined,
      480,
      360,
    );
    expect(refVault.strokes.filter((s) => s.style === SEAL_COURT_VERDIGRIS_PATINA).length).toBeGreaterThan(0);
    expect(refVault.fills.filter((f) => f.style === theme3.palette.accentBright).length).toBeGreaterThan(0);

    const scrubbedVault = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      scrubbedVault.ctx,
      [makeCell(3, 2, { marker: 'none', framingMarker: 'vault' })],
      0,
      0,
      TILE_SIZE,
      theme3,
      1.1,
      undefined,
      undefined,
      480,
      360,
    );
    expect(scrubbedVault.getSaveDepth()).toBe(0);
    expect(scrubbedVault.strokes).toEqual(refVault.strokes);
    expect(scrubbedVault.fills).toEqual(refVault.fills);

    // 2. Scrubbed 3F Boss must suppress runes/embers on (a) player tile, (b) patrol flank, and (c) plinth anchor
    const [plinthX, plinthY] = findPlinthCoord('floor:f3:plinth:');

    // (a) Player standing on scrubbed 3F Boss
    const bossPlayerRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      bossPlayerRec.ctx,
      [makeCell(3, 2, { marker: 'none', framingMarker: 'boss' })],
      0,
      0,
      TILE_SIZE,
      theme3,
      1.1,
      3,
      2,
      480,
      360,
    );
    expect(bossPlayerRec.strokes, 'scrubbed 3F Boss under player must emit 0 verdigris runes').toHaveLength(0);
    expect(bossPlayerRec.fills, 'scrubbed 3F Boss under player must emit 0 embers').toHaveLength(0);

    // (b) Patrol lantern cardinal flank on scrubbed 3F Boss
    const patrolFlankRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      patrolFlankRec.ctx,
      [
        makeCell(4, 3),
        makeCell(3, 3, { marker: 'none', framingMarker: 'boss' }),
      ],
      0,
      0,
      TILE_SIZE,
      theme3,
      1.1,
      undefined,
      undefined,
      480,
      360,
      [{ x: 4, y: 3, lightRadius: 3 }],
    );
    expect(patrolFlankRec.strokes, 'scrubbed 3F Boss on patrol flank must emit 0 runes').toHaveLength(0);
    expect(patrolFlankRec.fills, 'scrubbed 3F Boss on patrol flank must emit 0 embers').toHaveLength(0);

    // (c) Plinth anchor on scrubbed 3F Boss
    const bossPlinthRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      bossPlinthRec.ctx,
      [makeCell(plinthX, plinthY, { marker: 'none', framingMarker: 'boss' })],
      0,
      0,
      TILE_SIZE,
      theme3,
      1.1,
      undefined,
      undefined,
      800,
      600,
    );
    expect(bossPlinthRec.strokes, 'scrubbed 3F Boss on plinth anchor must emit 0 runes').toHaveLength(0);
    expect(bossPlinthRec.fills, 'scrubbed 3F Boss on plinth anchor must emit 0 embers').toHaveLength(0);

    // Throwing framingMarker getter on 3F sibling does not crash
    const throwRec = createRecordingCtx();
    expect(() =>
      drawSealCourtAmbientOverlay(
        throwRec.ctx,
        [makeThrowingFramingMarkerCell(4, 2), makeCell(3, 2, { marker: 'none', framingMarker: 'vault' })],
        0,
        0,
        TILE_SIZE,
        theme3,
        1.1,
        4,
        2,
        480,
        360,
      ),
    ).not.toThrow();
    expect(throwRec.getSaveDepth()).toBe(0);
    expect(throwRec.strokes.length).toBeGreaterThan(0);
  });

  it('1c. 3F Patrol Lantern beacon shifts to compact hover corner on scrubbed framingMarker:"boss"|"vault" matching explicit markers', () => {
    const buildView = (targetCell: DungeonRenderCell): DungeonRenderView => ({
      floor: 3,
      width: 7,
      height: 7,
      playerX: 1,
      playerY: 1,
      cells: [
        makeCell(1, 1),
        makeCell(2, 1),
        targetCell,
      ],
      patrolLanterns: [{ x: targetCell.x, y: targetCell.y, lightRadius: 3 }],
    });

    const extractBeaconSparkCenter = (rec: RecordingCtxHandle): RecordedArc | undefined =>
      rec.fills.find((f) => f.style === PALETTE.textPrimary && f.arcs.length === 1)?.arcs[0];

    // Baseline: plain unmarked tile -> beacon stays centered
    const plainRec = createRecordingCtx();
    drawDungeonViewport(plainRec.ctx, buildView(makeCell(4, 3)), VIEWPORT.width, VIEWPORT.height, 0.4);
    const plainArc = extractBeaconSparkCenter(plainRec);
    expect(plainArc).toBeDefined();

    for (const kind of ['boss', 'vault'] as const) {
      disposeTileCaches();
      const explicitRec = createRecordingCtx();
      drawDungeonViewport(
        explicitRec.ctx,
        buildView(makeCell(4, 3, { marker: kind })),
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
      );
      const explicitArc = extractBeaconSparkCenter(explicitRec);
      expect(explicitArc, `explicit ${kind} hover spark`).toBeDefined();

      disposeTileCaches();
      const scrubbedRec = createRecordingCtx();
      drawDungeonViewport(
        scrubbedRec.ctx,
        buildView(makeCell(4, 3, { marker: 'none', framingMarker: kind })),
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
      );
      const scrubbedArc = extractBeaconSparkCenter(scrubbedRec);
      expect(scrubbedArc, `scrubbed ${kind} hover spark`).toBeDefined();
      expect(scrubbedRec.getSaveDepth()).toBe(0);

      if (plainArc !== undefined && explicitArc !== undefined && scrubbedArc !== undefined) {
        // Explicit & scrubbed hover centers must match and shift well away from plain tile center
        expect(Math.abs(explicitArc.x - plainArc.x)).toBeGreaterThan(8);
        expect(Math.abs(explicitArc.y - plainArc.y)).toBeGreaterThan(8);
        expect(scrubbedArc.x).toBeCloseTo(explicitArc.x, 4);
        expect(scrubbedArc.y).toBeCloseTo(explicitArc.y, 4);
        expect(scrubbedArc.r).toBeCloseTo(explicitArc.r, 4);
      }
    }

    // Throwing framingMarker getter under patrol lantern does not crash viewport render
    disposeTileCaches();
    const throwVpRec = createRecordingCtx();
    expect(() =>
      drawDungeonViewport(
        throwVpRec.ctx,
        buildView(makeThrowingFramingMarkerCell(4, 3)),
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
      ),
    ).not.toThrow();
    expect(throwVpRec.getSaveDepth()).toBe(0);
  });

  it('1d. 1F Courtyard Lantern Motes retains focal motes for framingMarker:"vault" and excludes framingMarker:"boss" plinths', () => {
    const theme1 = FLOOR_THEMES[1];

    // Odd-parity tile (3, 2) is NOT a plinth anchor -> emits ONLY as focal landmark
    const refVault = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      refVault.ctx,
      [makeCell(3, 2, { marker: 'vault' })],
      0,
      0,
      TILE_SIZE,
      theme1,
      0.85,
      undefined,
      undefined,
      480,
      360,
    );
    expect(refVault.fills.length).toBeGreaterThan(0);

    const scrubbedVault = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      scrubbedVault.ctx,
      [makeCell(3, 2, { marker: 'none', framingMarker: 'vault' })],
      0,
      0,
      TILE_SIZE,
      theme1,
      0.85,
      undefined,
      undefined,
      480,
      360,
    );
    expect(scrubbedVault.getSaveDepth()).toBe(0);
    expect(scrubbedVault.fills).toEqual(refVault.fills);

    // Scrubbed 1F Boss on a genuine 1F courtyard plinth anchor must be excluded from ambient motes
    const [plinthX, plinthY] = findPlinthCoord('floor:f1:plinth:');
    const plainPlinth = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      plainPlinth.ctx,
      [makeCell(plinthX, plinthY)],
      0,
      0,
      TILE_SIZE,
      theme1,
      0.85,
      undefined,
      undefined,
      800,
      600,
    );
    expect(plainPlinth.fills.length, 'control plain 1F plinth emits ambient motes').toBeGreaterThan(0);

    const scrubbedBossPlinth = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      scrubbedBossPlinth.ctx,
      [makeCell(plinthX, plinthY, { marker: 'none', framingMarker: 'boss' })],
      0,
      0,
      TILE_SIZE,
      theme1,
      0.85,
      undefined,
      undefined,
      800,
      600,
    );
    expect(scrubbedBossPlinth.getSaveDepth()).toBe(0);
    expect(scrubbedBossPlinth.fills, 'scrubbed 1F Boss plinth must emit 0 ambient motes').toHaveLength(0);

    // Throwing framingMarker getter must skip bad cell without aborting valid sibling
    const throwRec = createRecordingCtx();
    expect(() =>
      drawCourtyardLanternMotesOverlay(
        throwRec.ctx,
        [makeThrowingFramingMarkerCell(1, 2), makeCell(3, 2, { marker: 'none', framingMarker: 'vault' })],
        0,
        0,
        TILE_SIZE,
        theme1,
        0.85,
        undefined,
        undefined,
        480,
        360,
      ),
    ).not.toThrow();
    expect(throwRec.getSaveDepth()).toBe(0);
    expect(throwRec.fills.length).toBe(refVault.fills.length);
  });

  it('1e. 2F Stele Mist retains focal mist anchors for framingMarker:"vault" on-screen and off-screen apron', () => {
    const theme2 = FLOOR_THEMES[2];
    // Choose non-lattice tile: (2 + 2*1) % 5 = 4 !== 0
    const refOn = createRecordingCtx();
    drawSteleCloisterMistDriftOverlay(
      refOn.ctx,
      [makeCell(2, 1, { marker: 'vault' })],
      0,
      0,
      TILE_SIZE,
      theme2,
      1.4,
      undefined,
      undefined,
      480,
      360,
    );
    expect(refOn.fills.filter((f) => f.style === STELE_MIST_RIBBON_PIGMENT).length).toBeGreaterThan(0);
    expect(refOn.strokes.filter((s) => s.style === STELE_MIST_FILAMENT_PIGMENT).length).toBeGreaterThan(0);

    const scrubbedOn = createRecordingCtx();
    drawSteleCloisterMistDriftOverlay(
      scrubbedOn.ctx,
      [makeCell(2, 1, { marker: 'none', framingMarker: 'vault' })],
      0,
      0,
      TILE_SIZE,
      theme2,
      1.4,
      undefined,
      undefined,
      480,
      360,
    );
    expect(scrubbedOn.getSaveDepth()).toBe(0);
    expect(scrubbedOn.fills).toEqual(refOn.fills);
    expect(scrubbedOn.strokes).toEqual(refOn.strokes);

    // Off-screen apron: vault at (0, 1) ((0 + 2*1) % 5 = 2 !== 0), on-screen neighbor at (1, 1) ((1 + 2*1) % 5 = 3 !== 0)
    const gridW = 4;
    const gridH = 4;
    const makeGrid = (vaultCell: DungeonRenderCell): (DungeonRenderCell | undefined)[] => {
      const grid = new Array<DungeonRenderCell | undefined>(gridW * gridH).fill(undefined);
      grid[1 * gridW + 0] = vaultCell;
      grid[1 * gridW + 1] = makeCell(1, 1);
      return grid;
    };

    const refApron = createRecordingCtx();
    drawSteleCloisterMistDriftOverlay(
      refApron.ctx,
      [makeCell(1, 1)],
      -TILE_SIZE,
      0,
      TILE_SIZE,
      theme2,
      1.4,
      undefined,
      undefined,
      240,
      240,
      undefined,
      makeGrid(makeCell(0, 1, { marker: 'vault' })),
      gridW,
      gridH,
    );
    expect(refApron.fills.length).toBeGreaterThan(0);

    const scrubbedApron = createRecordingCtx();
    drawSteleCloisterMistDriftOverlay(
      scrubbedApron.ctx,
      [makeCell(1, 1)],
      -TILE_SIZE,
      0,
      TILE_SIZE,
      theme2,
      1.4,
      undefined,
      undefined,
      240,
      240,
      undefined,
      makeGrid(makeCell(0, 1, { marker: 'none', framingMarker: 'vault' })),
      gridW,
      gridH,
    );
    expect(scrubbedApron.getSaveDepth()).toBe(0);
    expect(scrubbedApron.fills).toEqual(refApron.fills);
    expect(scrubbedApron.strokes).toEqual(refApron.strokes);

    // Throwing framingMarker getter must not throw
    const throwRec = createRecordingCtx();
    expect(() =>
      drawSteleCloisterMistDriftOverlay(
        throwRec.ctx,
        [makeThrowingFramingMarkerCell(1, 1), makeCell(2, 1, { marker: 'none', framingMarker: 'vault' })],
        0,
        0,
        TILE_SIZE,
        theme2,
        1.4,
        undefined,
        undefined,
        480,
        360,
      ),
    ).not.toThrow();
    expect(throwRec.getSaveDepth()).toBe(0);
    expect(throwRec.fills.length).toBe(refOn.fills.length);
  });

  it('1f. 4F Corrode Tide preserves center ripple & boss-clear-radius clipping for scrubbed framingMarker:"vault"|"boss" across surge, warning, calm, and explored', () => {
    const theme4 = FLOOR_THEMES[4];
    const gridW = 3;
    const gridH = 3;
    const mask = new Array<boolean>(gridW * gridH).fill(false);
    mask[1 * gridW + 1] = true; // center tile (1, 1)

    const buildRoomCells = (center: DungeonRenderCell): DungeonRenderCell[] => [
      makeCell(1, 0, { walkable: false }), // doorway walls N/S to exercise doorway corner tick clear radius too
      makeCell(1, 2, { walkable: false }),
      makeCell(0, 1, { walkable: true }),
      makeCell(2, 1, { walkable: true }),
      center,
    ];

    const runTide = (
      phase: CorrodeTideRenderState['phase'],
      center: DungeonRenderCell,
    ): RecordingCtxHandle => {
      const rec = createRecordingCtx();
      const cells = buildRoomCells(center);
      drawCorrodeTideOverlay(
        rec.ctx,
        { phase, floodedMask: mask },
        gridW,
        gridH,
        cells,
        0,
        0,
        TILE_SIZE,
        theme4,
        0.5,
      );
      return rec;
    };

    const cx = 1.5 * TILE_SIZE;
    const cy = 1.5 * TILE_SIZE;

    // Surge phase: scrubbed vault & boss must match explicit vault & boss AND keep ripples strictly outside center!
    for (const kind of ['vault', 'boss'] as const) {
      const explicitSurge = runTide('surge', makeCell(1, 1, { marker: kind }));
      const scrubbedSurge = runTide('surge', makeCell(1, 1, { marker: 'none', framingMarker: kind }));
      const plainSurge = runTide('surge', makeCell(1, 1, { marker: 'none' }));

      expect(scrubbedSurge.getSaveDepth()).toBe(0);
      expect(scrubbedSurge.strokes, `surge ${kind}: scrubbed matches explicit`).toEqual(explicitSurge.strokes);
      expect(scrubbedSurge.fills, `surge ${kind}: scrubbed matches explicit fills`).toEqual(explicitSurge.fills);
      // Non-vacuous proof that plain tile differs (plain ripples cross tile center)
      const plainRippleStroke = plainSurge.strokes[plainSurge.strokes.length - 1];
      const scrubbedRippleStroke = scrubbedSurge.strokes[scrubbedSurge.strokes.length - 1];
      expect(plainRippleStroke).toBeDefined();
      expect(scrubbedRippleStroke).toBeDefined();
      if (plainRippleStroke !== undefined && scrubbedRippleStroke !== undefined) {
        const minPlainDist = Math.min(
          ...plainRippleStroke.segments.map((s) => segmentMinDistToPoint(s, cx, cy)),
        );
        expect(minPlainDist, 'control plain surge ripples pass near center').toBeLessThan(TILE_SIZE * 0.2);
        for (const seg of scrubbedRippleStroke.segments) {
          expect(
            segmentMinDistToPoint(seg, cx, cy),
            `scrubbed ${kind} ripple segment must clear center`,
          ).toBeGreaterThan(TILE_SIZE * 0.35);
        }
      }
    }

    // Calm, warning, and explored phases for scrubbed boss must match explicit boss corner ticks
    for (const phase of ['calm', 'warning'] as const) {
      const explicitRec = runTide(phase, makeCell(1, 1, { marker: 'boss' }));
      const scrubbedRec = runTide(phase, makeCell(1, 1, { marker: 'none', framingMarker: 'boss' }));
      expect(scrubbedRec.strokes, `${phase} boss: scrubbed matches explicit`).toEqual(explicitRec.strokes);
    }
    const explicitExplored = runTide('calm', makeCell(1, 1, { fog: 'explored', marker: 'boss' }));
    const scrubbedExplored = runTide(
      'calm',
      makeCell(1, 1, { fog: 'explored', marker: 'none', framingMarker: 'boss' }),
    );
    expect(scrubbedExplored.strokes, 'explored boss: scrubbed matches explicit').toEqual(
      explicitExplored.strokes,
    );

    // Throwing framingMarker getter on flooded cell must not crash
    const throwRec = runTide('surge', makeThrowingFramingMarkerCell(1, 1));
    expect(throwRec.getSaveDepth()).toBe(0);
    expect(throwRec.strokes.length).toBeGreaterThan(0);
  });
});

// =============================================================================
// 2. [WORLD-AUD-33.2][P1] Single-read .length TOCTOU & throwing theme guards
// =============================================================================

describe('[WORLD-AUD-33.2][P1] Single-read .length TOCTOU and throwing theme/length getter guards', () => {
  const TILE_SIZE = 48;

  it('2a. Throwing .length getters return cleanly with saveDepth === 0 and zero draws across overlays and drawStaticDungeonPass', () => {
    const throwingCells = makeThrowingLengthList<DungeonRenderCell>();
    const throwingLanterns = makeThrowingLengthList<PatrolLanternRenderItem>();
    const throwingBraziers = makeThrowingLengthList<SteleBrazierRenderItem>();

    // 2F Stele Mist (throwing visibleWalkableCells.length AND throwing steleBraziers.length)
    const r2a = createRecordingCtx();
    expect(() =>
      drawSteleCloisterMistDriftOverlay(r2a.ctx, throwingCells, 0, 0, TILE_SIZE, FLOOR_THEMES[2], 1.2),
    ).not.toThrow();
    expect(r2a.getSaveDepth()).toBe(0);
    expect(r2a.counts.fill + r2a.counts.stroke).toBe(0);

    const r2b = createRecordingCtx();
    expect(() =>
      drawSteleCloisterMistDriftOverlay(
        r2b.ctx,
        [makeCell(2, 1, { marker: 'vault' })],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[2],
        1.2,
        undefined,
        undefined,
        480,
        360,
        throwingBraziers,
      ),
    ).not.toThrow();
    expect(r2b.getSaveDepth()).toBe(0);
    expect(r2b.fills.length).toBeGreaterThan(0);

    // 5F Bell Resonance
    const r5 = createRecordingCtx();
    expect(() =>
      drawBellGalleryResonanceOverlay(r5.ctx, throwingCells, 0, 0, TILE_SIZE, FLOOR_THEMES[5], 1.2),
    ).not.toThrow();
    expect(r5.getSaveDepth()).toBe(0);
    expect(r5.counts.stroke).toBe(0);

    // 3F Seal Court (throwing visibleWalkableCells.length AND throwing patrolLanterns.length)
    const r3a = createRecordingCtx();
    expect(() =>
      drawSealCourtAmbientOverlay(r3a.ctx, throwingCells, 0, 0, TILE_SIZE, FLOOR_THEMES[3], 1.1),
    ).not.toThrow();
    expect(r3a.getSaveDepth()).toBe(0);
    expect(r3a.counts.stroke + r3a.counts.fill).toBe(0);

    const r3b = createRecordingCtx();
    expect(() =>
      drawSealCourtAmbientOverlay(
        r3b.ctx,
        [makeCell(3, 2, { marker: 'vault' })],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[3],
        1.1,
        undefined,
        undefined,
        480,
        360,
        throwingLanterns,
      ),
    ).not.toThrow();
    expect(r3b.getSaveDepth()).toBe(0);
    expect(r3b.strokes.length).toBeGreaterThan(0);

    // 1F Courtyard Motes (throwing visibleWalkableCells.length AND throwing activeLanternCells.length)
    const r1a = createRecordingCtx();
    expect(() =>
      drawCourtyardLanternMotesOverlay(r1a.ctx, throwingCells, 0, 0, TILE_SIZE, FLOOR_THEMES[1], 0.8),
    ).not.toThrow();
    expect(r1a.getSaveDepth()).toBe(0);
    expect(r1a.counts.fill).toBe(0);

    const r1b = createRecordingCtx();
    expect(() =>
      drawCourtyardLanternMotesOverlay(
        r1b.ctx,
        [makeCell(2, 2, { hasLantern: true })],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[1],
        0.8,
        undefined,
        undefined,
        480,
        360,
        throwingCells,
      ),
    ).not.toThrow();
    expect(r1b.getSaveDepth()).toBe(0);
    expect(r1b.fills.length).toBeGreaterThan(0);

    // drawStaticDungeonPass
    const rStatic = createRecordingCtx();
    expect(() =>
      drawStaticDungeonPass(rStatic.ctx, throwingCells, null, 0, 0, null, 0, 0, TILE_SIZE, 1),
    ).not.toThrow();
    expect(rStatic.getSaveDepth()).toBe(0);
    expect(rStatic.counts.fillRect).toBe(0);
  });

  it('2b. Single-read .length TOCTOU Proxy (throws on read #2) succeeds with full rendering across 2F, 3F, 5F, 1F Motes, and drawStaticDungeonPass', () => {
    // 2F Stele Mist (including player lookup + focal + clip)
    const list2f = makeSingleReadLengthList([makeCell(2, 1, { marker: 'vault' }), makeCell(3, 1)]);
    const rec2f = createRecordingCtx();
    expect(() =>
      drawSteleCloisterMistDriftOverlay(
        rec2f.ctx,
        list2f.list,
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[2],
        1.4,
        3,
        1,
        480,
        360,
      ),
    ).not.toThrow();
    expect(list2f.getLengthReads(), '2F visibleWalkableCells.length read strictly once').toBe(1);
    expect(rec2f.getSaveDepth()).toBe(0);
    expect(rec2f.fills.length).toBeGreaterThan(0);
    expect(rec2f.strokes.length).toBeGreaterThan(0);

    // 5F Bell Resonance (including focal + player + clip)
    const list5f = makeSingleReadLengthList([makeCell(2, 2, { marker: 'boss' }), makeCell(3, 2)]);
    const rec5f = createRecordingCtx();
    expect(() =>
      drawBellGalleryResonanceOverlay(
        rec5f.ctx,
        list5f.list,
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[5],
        1.2,
        3,
        2,
        480,
        360,
      ),
    ).not.toThrow();
    expect(list5f.getLengthReads(), '5F visibleWalkableCells.length read strictly once').toBe(1);
    expect(rec5f.getSaveDepth()).toBe(0);
    expect(rec5f.strokes.length).toBeGreaterThan(0);

    // 3F Seal Court (including patrol lantern + landmark + player + plinth + clip)
    const list3f = makeSingleReadLengthList([
      makeCell(3, 2, { marker: 'vault' }),
      makeCell(4, 2),
      makeCell(5, 2),
    ]);
    const patrol3f = makeSingleReadLengthList<PatrolLanternRenderItem>([{ x: 4, y: 2, lightRadius: 3 }]);
    const rec3f = createRecordingCtx();
    expect(() =>
      drawSealCourtAmbientOverlay(
        rec3f.ctx,
        list3f.list,
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[3],
        1.1,
        5,
        2,
        480,
        360,
        patrol3f.list,
      ),
    ).not.toThrow();
    expect(list3f.getLengthReads(), '3F visibleWalkableCells.length read strictly once').toBe(1);
    expect(patrol3f.getLengthReads(), '3F patrolLanterns.length read strictly once').toBe(1);
    expect(rec3f.getSaveDepth()).toBe(0);
    expect(rec3f.strokes.length).toBeGreaterThan(0);
    expect(rec3f.fills.length).toBeGreaterThan(0);

    // 1F Courtyard Motes (visibleWalkableCells + activeLanternCells single-read)
    const list1f = makeSingleReadLengthList([makeCell(2, 2, { hasLantern: true }), makeCell(3, 2)]);
    const sconce1f = makeSingleReadLengthList([makeCell(3, 1, { walkable: false, hasLantern: true })]);
    const rec1f = createRecordingCtx();
    expect(() =>
      drawCourtyardLanternMotesOverlay(
        rec1f.ctx,
        list1f.list,
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[1],
        0.85,
        3,
        2,
        480,
        360,
        sconce1f.list,
      ),
    ).not.toThrow();
    expect(list1f.getLengthReads(), '1F motes visibleWalkableCells.length read strictly once').toBe(1);
    expect(sconce1f.getLengthReads(), '1F motes activeLanternCells.length read strictly once').toBe(1);
    expect(rec1f.getSaveDepth()).toBe(0);
    expect(rec1f.fills.length).toBeGreaterThan(0);

    // drawStaticDungeonPass: Pass 1 + Pass 2 depth + Pass 2a floor seal + Pass 2a wall seal on single .length read
    const staticCells: DungeonRenderCell[] = [
      makeCell(1, 1, { walkable: false, fog: 'visible', marker: 'secret' }),
      makeCell(1, 2, { walkable: true, fog: 'visible', marker: 'vault' }),
    ];
    const refStatic = createRecordingCtx();
    drawStaticDungeonPass(refStatic.ctx, staticCells, null, 0, 0, null, 0, 0, TILE_SIZE, 1);
    const listStatic = makeSingleReadLengthList(staticCells);
    const recStatic = createRecordingCtx();
    expect(() =>
      drawStaticDungeonPass(recStatic.ctx, listStatic.list, null, 0, 0, null, 0, 0, TILE_SIZE, 1),
    ).not.toThrow();
    expect(listStatic.getLengthReads(), 'drawStaticDungeonPass cellsToDraw.length read strictly once').toBe(1);
    expect(recStatic.getSaveDepth()).toBe(0);
    expect(recStatic.counts.fillRect).toBe(refStatic.counts.fillRect);
    expect(recStatic.counts.stroke).toBe(refStatic.counts.stroke);
    expect(recStatic.counts.fill).toBe(refStatic.counts.fill);
  });

  it('2c. Throwing and TOCTOU theme/palette Proxies never crash across all 5 floor overlays and both beacons', () => {
    const hostileModes = ['throw-floor', 'throw-palette', 'throw-token'] as const;
    const tideMask = [true, true, true, true];
    const tideState: CorrodeTideRenderState = { phase: 'surge', floodedMask: tideMask };

    for (const mode of hostileModes) {
      // 2F Stele Mist
      const r2 = createRecordingCtx();
      expect(() =>
        drawSteleCloisterMistDriftOverlay(
          r2.ctx,
          [makeCell(2, 1, { marker: 'vault' })],
          0,
          0,
          TILE_SIZE,
          makeThrowingThemeProxy(FLOOR_THEMES[2], mode),
          1.2,
        ),
      ).not.toThrow();
      expect(r2.getSaveDepth()).toBe(0);

      // 5F Bell Resonance
      const r5 = createRecordingCtx();
      expect(() =>
        drawBellGalleryResonanceOverlay(
          r5.ctx,
          [makeCell(2, 2, { marker: 'boss' })],
          0,
          0,
          TILE_SIZE,
          makeThrowingThemeProxy(FLOOR_THEMES[5], mode),
          1.2,
        ),
      ).not.toThrow();
      expect(r5.getSaveDepth()).toBe(0);

      // 3F Seal Court
      const r3 = createRecordingCtx();
      expect(() =>
        drawSealCourtAmbientOverlay(
          r3.ctx,
          [makeCell(3, 2, { marker: 'vault' })],
          0,
          0,
          TILE_SIZE,
          makeThrowingThemeProxy(FLOOR_THEMES[3], mode),
          1.1,
        ),
      ).not.toThrow();
      expect(r3.getSaveDepth()).toBe(0);

      // 1F Courtyard Motes
      const r1 = createRecordingCtx();
      expect(() =>
        drawCourtyardLanternMotesOverlay(
          r1.ctx,
          [makeCell(2, 2, { hasLantern: true })],
          0,
          0,
          TILE_SIZE,
          makeThrowingThemeProxy(FLOOR_THEMES[1], mode),
          0.85,
        ),
      ).not.toThrow();
      expect(r1.getSaveDepth()).toBe(0);

      // 4F Corrode Tide
      if (mode !== 'throw-floor') {
        const r4 = createRecordingCtx();
        expect(() =>
          drawCorrodeTideOverlay(
            r4.ctx,
            tideState,
            2,
            2,
            [makeCell(0, 0)],
            0,
            0,
            TILE_SIZE,
            makeThrowingThemeProxy(FLOOR_THEMES[4], mode),
            0.5,
          ),
        ).not.toThrow();
        expect(r4.getSaveDepth()).toBe(0);

        // Patrol lantern beacon
        const rp = createRecordingCtx();
        expect(() =>
          drawPatrolLanternBeacon(
            rp.ctx,
            100,
            100,
            TILE_SIZE,
            makeThrowingThemeProxy(FLOOR_THEMES[3], mode),
            0.5,
            0,
          ),
        ).not.toThrow();
        expect(rp.getSaveDepth()).toBe(0);

        // Stele brazier beacon
        const rb = createRecordingCtx();
        expect(() =>
          drawSteleBrazierBeacon(
            rb.ctx,
            100,
            100,
            TILE_SIZE,
            makeThrowingThemeProxy(FLOOR_THEMES[2], mode),
            'lit',
            0.5,
            0,
          ),
        ).not.toThrow();
        expect(rb.getSaveDepth()).toBe(0);
      }
    }

    // TOCTOU single-read theme Proxy (throws on 2nd read of theme.floor / theme.palette / any token):
    // EVERY one of the 7 functions must snapshot once and render FULL output!
    const t2 = createRecordingCtx();
    expect(() =>
      drawSteleCloisterMistDriftOverlay(
        t2.ctx,
        [makeCell(2, 1, { marker: 'vault' })],
        0,
        0,
        TILE_SIZE,
        makeThrowingThemeProxy(FLOOR_THEMES[2], 'toctou-read2'),
        1.4,
      ),
    ).not.toThrow();
    expect(t2.fills.length).toBeGreaterThan(0);

    const t5 = createRecordingCtx();
    expect(() =>
      drawBellGalleryResonanceOverlay(
        t5.ctx,
        [makeCell(2, 2, { marker: 'boss' })],
        0,
        0,
        TILE_SIZE,
        makeThrowingThemeProxy(FLOOR_THEMES[5], 'toctou-read2'),
        1.2,
      ),
    ).not.toThrow();
    expect(t5.strokes.length).toBeGreaterThan(0);

    const t3 = createRecordingCtx();
    expect(() =>
      drawSealCourtAmbientOverlay(
        t3.ctx,
        [makeCell(3, 2, { marker: 'vault' })],
        0,
        0,
        TILE_SIZE,
        makeThrowingThemeProxy(FLOOR_THEMES[3], 'toctou-read2'),
        1.1,
      ),
    ).not.toThrow();
    expect(t3.strokes.length).toBeGreaterThan(0);
    expect(t3.fills.length).toBeGreaterThan(0);

    const t1 = createRecordingCtx();
    expect(() =>
      drawCourtyardLanternMotesOverlay(
        t1.ctx,
        [makeCell(2, 2, { hasLantern: true })],
        0,
        0,
        TILE_SIZE,
        makeThrowingThemeProxy(FLOOR_THEMES[1], 'toctou-read2'),
        0.85,
      ),
    ).not.toThrow();
    expect(t1.fills.length).toBeGreaterThan(0);

    const t4 = createRecordingCtx();
    expect(() =>
      drawCorrodeTideOverlay(
        t4.ctx,
        tideState,
        2,
        2,
        [makeCell(0, 0), makeCell(1, 0, { fog: 'explored' })],
        0,
        0,
        TILE_SIZE,
        makeThrowingThemeProxy(FLOOR_THEMES[4], 'toctou-read2'),
        0.5,
      ),
    ).not.toThrow();
    expect(t4.fills.length).toBeGreaterThan(0);
    expect(t4.strokes.length).toBeGreaterThan(0);

    const tp = createRecordingCtx();
    expect(() =>
      drawPatrolLanternBeacon(
        tp.ctx,
        100,
        100,
        TILE_SIZE,
        makeThrowingThemeProxy(FLOOR_THEMES[3], 'toctou-read2'),
        0.5,
        0,
      ),
    ).not.toThrow();
    expect(tp.fills.length).toBeGreaterThan(0);
    expect(tp.strokes.length).toBeGreaterThan(0);

    for (const brazierState of ['unlit', 'lit', 'spent'] as readonly SteleBrazierRenderState[]) {
      const tb = createRecordingCtx();
      expect(() =>
        drawSteleBrazierBeacon(
          tb.ctx,
          100,
          100,
          TILE_SIZE,
          makeThrowingThemeProxy(FLOOR_THEMES[2], 'toctou-read2'),
          brazierState,
          0.5,
          0,
        ),
      ).not.toThrow();
      expect(tb.fills.length, `brazier ${brazierState} renders on single-read theme`).toBeGreaterThan(0);
      expect(tb.strokes.length, `brazier ${brazierState} strokes on single-read theme`).toBeGreaterThan(0);
    }
  });
});

// =============================================================================
// 3. [WORLD-AUD-33.3][P2] drawDungeonTile non-finite gridX/gridY floor paving
// =============================================================================

describe('[WORLD-AUD-33.3][P2] drawDungeonTile normalizes non-finite gridX/gridY to 0 instead of painting transparent floor holes', () => {
  const TILE_SIZE = 48;

  it('3a. paints full floor paving matching (0, 0) for NaN and +/-Infinity gridX/gridY across Floors 1-5', () => {
    const nonFinitePairs: readonly (readonly [number, number])[] = [
      [Number.NaN, 0],
      [0, Number.NaN],
      [Number.NaN, Number.NaN],
      [Number.POSITIVE_INFINITY, 2],
      [2, Number.NEGATIVE_INFINITY],
      [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY],
    ];

    for (const floor of [1, 2, 3, 4, 5] as readonly FloorNumber[]) {
      for (const [gx, gy] of nonFinitePairs) {
        const expectedGx = Number.isFinite(gx) ? gx : 0;
        const expectedGy = Number.isFinite(gy) ? gy : 0;
        const refRec = createRecordingCtx();
        const refTile: TileRenderInput = {
          floor,
          gridX: expectedGx,
          gridY: expectedGy,
          walkable: true,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
        };
        drawDungeonTile(refRec.ctx, refTile, 16, 24, TILE_SIZE, 0.5);
        expect(
          refRec.fillRects.length,
          `F${floor} reference (${expectedGx},${expectedGy}) emits floor fillRects`,
        ).toBeGreaterThan(0);

        const testRec = createRecordingCtx();
        const badTile: TileRenderInput = {
          floor,
          gridX: gx,
          gridY: gy,
          walkable: true,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
        };
        expect(() => drawDungeonTile(testRec.ctx, badTile, 16, 24, TILE_SIZE, 0.5)).not.toThrow();
        expect(testRec.getSaveDepth()).toBe(0);
        expect(testRec.nonFiniteCalls).toHaveLength(0);
        expect(
          testRec.fillRects.length,
          `F${floor} (${String(gx)}, ${String(gy)}) must paint floor paving instead of transparent hole`,
        ).toBeGreaterThan(0);
        expect(testRec.fillRects).toEqual(refRec.fillRects);
        expect(testRec.strokes).toEqual(refRec.strokes);
        expect(testRec.fills).toEqual(refRec.fills);
      }
    }
  });
});

// =============================================================================
// 4. [WORLD-AUD-33.4][P2] Standalone 1F overlays last-wins coordinate dedup
// =============================================================================

describe('[WORLD-AUD-33.4][P2] Standalone 1F Hearth Glow and Lantern Motes apply last-wins coordinate deduplication', () => {
  const theme1 = FLOOR_THEMES[1];
  const TILE_SIZE = 48;
  const [plinthX, plinthY] = findPlinthCoord('floor:f1:plinth:');

  it('4a. suppresses glow and motes when duplicate coordinates end in hidden, unwalkable, explored, or throwing fog', () => {
    const throwingFogCell = {
      x: 2,
      y: 2,
      walkable: true,
      get fog(): FogState {
        throw new Error('simulated throwing fog');
      },
      marker: 'none',
      hasLantern: false,
    } as unknown as DungeonRenderCell;

    const overrideCases: readonly { readonly label: string; readonly second: DungeonRenderCell }[] = [
      { label: 'hidden', second: makeCell(2, 2, { fog: 'hidden', hasLantern: false }) },
      { label: 'unwalkable', second: makeCell(2, 2, { walkable: false, fog: 'visible', hasLantern: false }) },
      { label: 'explored', second: makeCell(2, 2, { fog: 'explored', hasLantern: false }) },
      { label: 'throwing fog', second: throwingFogCell },
    ];

    for (const c of overrideCases) {
      const cells: readonly DungeonRenderCell[] = [
        makeCell(2, 2, { walkable: true, fog: 'visible', hasLantern: true, marker: 'vault' }),
        c.second,
      ];

      // 1F Hearth Glow standalone
      const hearthRec = createRecordingCtx();
      expect(() =>
        drawCourtyardHearthGlowOverlay(
          hearthRec.ctx,
          cells,
          0,
          0,
          TILE_SIZE,
          theme1,
          0.9,
          2,
          2,
          480,
          360,
          [makeCell(2, 1, { walkable: false, fog: 'visible', hasLantern: true })],
        ),
      ).not.toThrow();
      expect(hearthRec.getSaveDepth()).toBe(0);
      expect(hearthRec.fills, `Hearth Glow [visible, ${c.label}] must emit 0 fills`).toHaveLength(0);
      expect(hearthRec.strokes, `Hearth Glow [visible, ${c.label}] must emit 0 strokes`).toHaveLength(0);
      expect(hearthRec.clips, `Hearth Glow [visible, ${c.label}] must emit 0 clips`).toHaveLength(0);

      // 1F Lantern Motes standalone
      const motesRec = createRecordingCtx();
      expect(() =>
        drawCourtyardLanternMotesOverlay(
          motesRec.ctx,
          cells,
          0,
          0,
          TILE_SIZE,
          theme1,
          0.9,
          2,
          2,
          480,
          360,
          [makeCell(2, 1, { walkable: false, fog: 'visible', hasLantern: true })],
        ),
      ).not.toThrow();
      expect(motesRec.getSaveDepth()).toBe(0);
      expect(motesRec.fills, `Lantern Motes [visible, ${c.label}] must emit 0 fills`).toHaveLength(0);
      expect(motesRec.strokes, `Lantern Motes [visible, ${c.label}] must emit 0 strokes`).toHaveLength(0);
      expect(motesRec.clips, `Lantern Motes [visible, ${c.label}] must emit 0 clips`).toHaveLength(0);
    }

    // Plinth override [visible(plinth), hidden(plinth)] -> 0 fills / 0 strokes in both overlays
    const plinthCells = [makeCell(plinthX, plinthY), makeCell(plinthX, plinthY, { fog: 'hidden' })];
    const plinthHearth = createRecordingCtx();
    drawCourtyardHearthGlowOverlay(plinthHearth.ctx, plinthCells, 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 800, 600);
    expect(plinthHearth.fills).toHaveLength(0);
    expect(plinthHearth.strokes).toHaveLength(0);

    const plinthMotes = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(plinthMotes.ctx, plinthCells, 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 800, 600);
    expect(plinthMotes.fills).toHaveLength(0);

    // [R62.1] Exact-coord fractional override: [visible(3.2, 2.0, lantern), hidden(3.2, 2.0)] -> 0 fills / 0 strokes,
    // while distinct fractional sibling [visible(3.2, 2.0, lantern), hidden(2.9, 2.0)] preserves (3.2, 2.0)!
    const fracCells = [
      makeCell(3.2, 2.0, { hasLantern: true }),
      makeCell(3.2, 2.0, { fog: 'hidden' }),
    ];
    const fracHearth = createRecordingCtx();
    drawCourtyardHearthGlowOverlay(fracHearth.ctx, fracCells, 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 480, 360);
    expect(fracHearth.fills).toHaveLength(0);
    expect(fracHearth.strokes).toHaveLength(0);

    const fracMotes = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(fracMotes.ctx, fracCells, 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 480, 360);
    expect(fracMotes.fills).toHaveLength(0);

    const fracSiblingCells = [
      makeCell(3.2, 2.0, { hasLantern: true }),
      makeCell(2.9, 2.0, { fog: 'hidden' }),
    ];
    const fracSiblingHearth = createRecordingCtx();
    drawCourtyardHearthGlowOverlay(fracSiblingHearth.ctx, fracSiblingCells, 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 480, 360);
    expect(fracSiblingHearth.fills.length).toBeGreaterThan(0);

    const fracSiblingMotes = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(fracSiblingMotes.ctx, fracSiblingCells, 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 480, 360);
    expect(fracSiblingMotes.fills.length).toBeGreaterThan(0);
  });

  it('4b. isolates hidden-overridden neighbor from clip rects and allows reverse order [hidden, visible] last-wins', () => {
    // Neighbor (3, 2) overridden to hidden must NOT appear in clip rects when (2, 2) emits!
    const siblingCells = [
      makeCell(2, 2, { hasLantern: true }),
      makeCell(3, 2, { hasLantern: true }),
      makeCell(3, 2, { fog: 'hidden' }),
    ];

    const hearthSib = createRecordingCtx();
    drawCourtyardHearthGlowOverlay(hearthSib.ctx, siblingCells, 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 480, 360);
    expect(hearthSib.fills.filter((f) => f.style === COURTYARD_HEARTH_AMBER_WASH)).toHaveLength(1);
    expect(hearthSib.strokes.filter((s) => s.style === COURTYARD_HEARTH_BRONZE_FILLET)).toHaveLength(1);
    expect(hearthSib.clips[0]).toEqual([{ x: 2 * TILE_SIZE, y: 2 * TILE_SIZE, w: TILE_SIZE, h: TILE_SIZE }]);

    const motesSib = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(motesSib.ctx, siblingCells, 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 480, 360);
    expect(motesSib.fills.length).toBeGreaterThan(0);
    expect(motesSib.clips[0]).toEqual([{ x: 2 * TILE_SIZE, y: 2 * TILE_SIZE, w: TILE_SIZE, h: TILE_SIZE }]);

    // Reverse order [hidden(2, 2), visible(2, 2, lantern)] -> last-wins IS visible, so BOTH emit!
    const revealCells = [
      makeCell(2, 2, { fog: 'hidden' }),
      makeCell(2, 2, { fog: 'visible', hasLantern: true }),
    ];
    const hearthRev = createRecordingCtx();
    drawCourtyardHearthGlowOverlay(hearthRev.ctx, revealCells, 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 480, 360);
    expect(hearthRev.fills.filter((f) => f.style === COURTYARD_HEARTH_AMBER_WASH)).toHaveLength(1);
    expect(hearthRev.strokes.filter((s) => s.style === COURTYARD_HEARTH_BRONZE_FILLET)).toHaveLength(1);

    const motesRev = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(motesRev.ctx, revealCells, 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 480, 360);
    expect(motesRev.fills.length).toBeGreaterThan(0);
  });

  it('4c. [R133-2][P1] deduplicates standalone activeLanternCells last-wins so [visible sconce, hidden/unlit/walkable/throwing sconce] emits 0 fills and 0 strokes', () => {
    // Non-plinth odd-parity floor tile at (3, 2) below wall sconce at (3, 1): emits ONLY if wall sconce at (3, 1) is active
    const targetFloor = [makeCell(3, 2, { walkable: true, fog: 'visible', hasLantern: false })];

    // Control: active visible wall sconce at (3, 1) projects onto (3, 2)
    const ctrlHearth = createRecordingCtx();
    drawCourtyardHearthGlowOverlay(
      ctrlHearth.ctx,
      targetFloor,
      0,
      0,
      TILE_SIZE,
      theme1,
      0.9,
      undefined,
      undefined,
      480,
      360,
      [makeCell(3, 1, { walkable: false, fog: 'visible', hasLantern: true })],
    );
    expect(ctrlHearth.fills.filter((f) => f.style === COURTYARD_HEARTH_AMBER_WASH)).toHaveLength(1);
    expect(ctrlHearth.strokes.filter((s) => s.style === COURTYARD_HEARTH_BRONZE_FILLET)).toHaveLength(1);

    const ctrlMotes = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      ctrlMotes.ctx,
      targetFloor,
      0,
      0,
      TILE_SIZE,
      theme1,
      0.9,
      undefined,
      undefined,
      480,
      360,
      [makeCell(3, 1, { walkable: false, fog: 'visible', hasLantern: true })],
    );
    expect(ctrlMotes.fills.length).toBeGreaterThan(0);

    const throwingFogSconce = {
      x: 3,
      y: 1,
      walkable: false,
      get fog(): FogState {
        throw new Error('simulated throwing sconce fog');
      },
      marker: 'none',
      hasLantern: true,
    } as unknown as DungeonRenderCell;

    const sconceOverrides: readonly { readonly label: string; readonly second: DungeonRenderCell }[] = [
      { label: 'hidden sconce', second: makeCell(3, 1, { walkable: false, fog: 'hidden', hasLantern: true }) },
      { label: 'unlit wall', second: makeCell(3, 1, { walkable: false, fog: 'visible', hasLantern: false }) },
      { label: 'walkable non-wall', second: makeCell(3, 1, { walkable: true, fog: 'visible', hasLantern: true }) },
      { label: 'throwing fog sconce', second: throwingFogSconce },
    ];

    for (const c of sconceOverrides) {
      const lanterns: readonly DungeonRenderCell[] = [
        makeCell(3, 1, { walkable: false, fog: 'visible', hasLantern: true }),
        c.second,
      ];

      const hRec = createRecordingCtx();
      expect(() =>
        drawCourtyardHearthGlowOverlay(
          hRec.ctx,
          targetFloor,
          0,
          0,
          TILE_SIZE,
          theme1,
          0.9,
          undefined,
          undefined,
          480,
          360,
          lanterns,
        ),
      ).not.toThrow();
      expect(hRec.getSaveDepth()).toBe(0);
      expect(hRec.fills, `Hearth Glow [visible sconce, ${c.label}] emits 0 fills`).toHaveLength(0);
      expect(hRec.strokes, `Hearth Glow [visible sconce, ${c.label}] emits 0 strokes`).toHaveLength(0);

      const mRec = createRecordingCtx();
      expect(() =>
        drawCourtyardLanternMotesOverlay(
          mRec.ctx,
          targetFloor,
          0,
          0,
          TILE_SIZE,
          theme1,
          0.9,
          undefined,
          undefined,
          480,
          360,
          lanterns,
        ),
      ).not.toThrow();
      expect(mRec.getSaveDepth()).toBe(0);
      expect(mRec.fills, `Lantern Motes [visible sconce, ${c.label}] emits 0 fills`).toHaveLength(0);
    }

    // Reverse order [hidden sconce, visible sconce] -> last-wins IS visible wall sconce, so BOTH emit!
    const revealLanterns = [
      makeCell(3, 1, { walkable: false, fog: 'hidden', hasLantern: true }),
      makeCell(3, 1, { walkable: false, fog: 'visible', hasLantern: true }),
    ];
    const hRev = createRecordingCtx();
    drawCourtyardHearthGlowOverlay(
      hRev.ctx,
      targetFloor,
      0,
      0,
      TILE_SIZE,
      theme1,
      0.9,
      undefined,
      undefined,
      480,
      360,
      revealLanterns,
    );
    expect(hRev.fills.filter((f) => f.style === COURTYARD_HEARTH_AMBER_WASH)).toHaveLength(1);
    expect(hRev.strokes.filter((s) => s.style === COURTYARD_HEARTH_BRONZE_FILLET)).toHaveLength(1);

    const mRev = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      mRev.ctx,
      targetFloor,
      0,
      0,
      TILE_SIZE,
      theme1,
      0.9,
      undefined,
      undefined,
      480,
      360,
      revealLanterns,
    );
    expect(mRev.fills.length).toBeGreaterThan(0);
  });

  it('4d. (R2 P1-1, P1-2, P2) enforces unconditional standalone 1F last-wins on all-visible overrides, blocks fractional zombie resurrection, and falls back to framingMarker on null/empty marker', () => {
    const theme1 = FLOOR_THEMES[1];
    const plinthX = 3;
    const plinthY = 3; // verified plinth anchor

    // P1-1: all-visible duplicate overrides MUST resolve last-wins (boss suppresses vault/plinth, plain suppresses lantern/vault, corridor suppresses room plinth)
    const allVisibleSuppressCases: readonly {
      readonly label: string;
      readonly cells: readonly DungeonRenderCell[];
      readonly checkMotes: boolean;
    }[] = [
      {
        label: '[visible vault, visible boss]',
        cells: [
          makeCell(3, 2, { marker: 'vault' }),
          makeCell(3, 2, { marker: 'boss' }),
        ],
        checkMotes: true,
      },
      {
        label: '[visible framingMarker:vault, visible framingMarker:boss]',
        cells: [
          makeCell(3, 2, { marker: 'none', framingMarker: 'vault' }),
          makeCell(3, 2, { marker: 'none', framingMarker: 'boss' }),
        ],
        checkMotes: true,
      },
      {
        label: '[visible plinth, visible boss]',
        cells: [
          makeCell(plinthX, plinthY, { marker: 'none' }),
          makeCell(plinthX, plinthY, { marker: 'boss' }),
        ],
        checkMotes: true,
      },
      {
        label: '[visible vault, visible plain non-plinth]',
        cells: [
          makeCell(2, 3, { marker: 'vault' }),
          makeCell(2, 3, { marker: 'none' }),
        ],
        checkMotes: true,
      },
      {
        label: '[visible lantern, visible unlit non-plinth]',
        cells: [
          makeCell(2, 3, { hasLantern: true }),
          makeCell(2, 3, { hasLantern: false }),
        ],
        checkMotes: true,
      },
      {
        label: '[visible room plinth, visible corridor]',
        cells: [
          makeCell(plinthX, plinthY, { isCorridor: false }),
          makeCell(plinthX, plinthY, { isCorridor: true }),
        ],
        checkMotes: false, // 1F motes intentionally allows plinth anchors on corridors; Hearth Glow excludes corridors
      },
      {
        label: '[visible vault, visible throwing framingMarker]',
        cells: [
          makeCell(2, 3, { marker: 'vault' }),
          {
            x: 2,
            y: 3,
            walkable: true,
            fog: 'visible',
            marker: 'none',
            hasLantern: false,
            get framingMarker(): FramedSpecialRoomMarker | undefined {
              throw new Error('boom-override-framing');
            },
          } as DungeonRenderCell,
        ],
        checkMotes: true,
      },
      // [R62.1] exact-coord fractional zombie resurrection & exact-coord fractional last-wins
      {
        label: 'exact fractional zombie resurrection [3.2,2 vault -> 3.2,2 hidden -> 3.2,2 boss]',
        cells: [
          makeCell(3.2, 2.0, { marker: 'vault', hasLantern: true }),
          makeCell(3.2, 2.0, { fog: 'hidden', marker: 'none' }),
          makeCell(3.2, 2.0, { marker: 'boss', hasLantern: false }),
        ],
        checkMotes: true,
      },
      {
        label: 'exact fractional same-tile override [3.2,2 vault -> 3.2,2 boss]',
        cells: [
          makeCell(3.2, 2.0, { marker: 'vault' }),
          makeCell(3.2, 2.0, { marker: 'boss' }),
        ],
        checkMotes: true,
      },
    ];

    for (const tc of allVisibleSuppressCases) {
      const hRec = createRecordingCtx();
      expect(() =>
        drawCourtyardHearthGlowOverlay(hRec.ctx, tc.cells, 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 480, 360),
      ).not.toThrow();
      expect(hRec.getSaveDepth()).toBe(0);
      expect(hRec.fills.length + hRec.strokes.length, `Hearth Glow ${tc.label} must emit 0 ops`).toBe(0);

      if (tc.checkMotes) {
        const mRec = createRecordingCtx();
        expect(() =>
          drawCourtyardLanternMotesOverlay(mRec.ctx, tc.cells, 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 480, 360),
        ).not.toThrow();
        expect(mRec.getSaveDepth()).toBe(0);
        expect(mRec.fills.length, `Lantern Motes ${tc.label} must emit 0 fills`).toBe(0);
      }
    }

    // [R62.1] exact-coord [2.2,3 vault -> 2.2,3 hidden -> 2.2,3 plain non-plinth] must NOT resurrect vault (emits 0 at non-plinth (2,3))
    const zombiePlainCells = [
      makeCell(2.2, 3.0, { marker: 'vault', hasLantern: true }),
      makeCell(2.2, 3.0, { fog: 'hidden', marker: 'none' }),
      makeCell(2.2, 3.0, { marker: 'none', hasLantern: false }),
    ];
    const hZombie = createRecordingCtx();
    drawCourtyardHearthGlowOverlay(hZombie.ctx, zombiePlainCells, 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 480, 360);
    expect(hZombie.fills.length + hZombie.strokes.length, 'Hearth Glow must not resurrect vault after exact hidden->plain').toBe(0);
    const mZombie = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(mZombie.ctx, zombiePlainCells, 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 480, 360);
    expect(mZombie.fills.length, 'Lantern Motes must not resurrect vault after exact hidden->plain').toBe(0);

    // [R62.1] distinct fractional sibling hidden(1.9,3) must NOT erase visible vault(2.2,3)
    const distinctSiblingCells = [
      makeCell(2.2, 3.0, { marker: 'vault', hasLantern: true }),
      makeCell(1.9, 3.0, { fog: 'hidden', marker: 'none' }),
    ];
    const hDistinct = createRecordingCtx();
    drawCourtyardHearthGlowOverlay(hDistinct.ctx, distinctSiblingCells, 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 480, 360);
    expect(hDistinct.fills.length, 'Hearth Glow distinct fractional sibling (2.2,3) survives hidden(1.9,3)').toBeGreaterThan(0);
    const mDistinct = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(mDistinct.ctx, distinctSiblingCells, 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 480, 360);
    expect(mDistinct.fills.length, 'Lantern Motes distinct fractional sibling (2.2,3) survives hidden(1.9,3)').toBeGreaterThan(0);

    // P2: malformed runtime null / '' marker must fall back to framingMarker ('boss' suppresses, 'vault' activates)
    for (const badMarker of [null, ''] as const) {
      const bossWithBadMarker = {
        ...makeCell(plinthX, plinthY, { framingMarker: 'boss' }),
        marker: badMarker,
      } as unknown as DungeonRenderCell;
      const vaultWithBadMarker = {
        ...makeCell(2, 3, { framingMarker: 'vault' }),
        marker: badMarker,
      } as unknown as DungeonRenderCell;

      const hBoss = createRecordingCtx();
      drawCourtyardHearthGlowOverlay(hBoss.ctx, [bossWithBadMarker], 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 480, 360);
      expect(hBoss.fills.length + hBoss.strokes.length, `Hearth Glow marker=${String(badMarker)} + framingMarker:boss -> 0`).toBe(0);

      const hVault = createRecordingCtx();
      drawCourtyardHearthGlowOverlay(hVault.ctx, [vaultWithBadMarker], 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 480, 360);
      expect(hVault.fills.length, `Hearth Glow marker=${String(badMarker)} + framingMarker:vault -> emits`).toBeGreaterThan(0);

      const mBoss = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(mBoss.ctx, [bossWithBadMarker], 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 480, 360);
      expect(mBoss.fills.length, `Lantern Motes marker=${String(badMarker)} + framingMarker:boss -> 0`).toBe(0);

      const mVault = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(mVault.ctx, [vaultWithBadMarker], 0, 0, TILE_SIZE, theme1, 0.9, undefined, undefined, 480, 360);
      expect(mVault.fills.length, `Lantern Motes marker=${String(badMarker)} + framingMarker:vault -> emits`).toBeGreaterThan(0);
    }
  });
});

// =============================================================================
// 5. Static Redlines & Zero-Per-Frame Allocation Hygiene
// =============================================================================

describe('[WORLD-AUD-33] Static redlines and zero per-frame allocation hygiene', () => {
  it('5a. enforces zero forbidden tokens and zero new Map/Uint8Array in tryIncrementalStaticPatch..drawDungeonViewport', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(
        process.cwd(),
        'tests/world-audit-33-framing-overlays-length-finite-and-1f-dedup.test.ts',
      ),
      'utf8',
    );
    const bareAlpha = '.' + ALPHA_PROP;
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;
    const tsSuppressRe = new RegExp('@ts-' + '(ignore|expect-error)|eslint-' + 'disable');

    const stripComments = (s: string): string =>
      s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    const cleanTestSrc = stripComments(testSrc);

    for (const [name, src] of [
      ['src/render/tiles.ts', tilesSrc],
      ['tests/world-audit-33-framing-overlays-length-finite-and-1f-dedup.test.ts', testSrc],
    ] as const) {
      expect(src.includes(FORBIDDEN_BLUR), `${name}: zero forbidden blur token`).toBe(false);
      expect(anyTypeRe.test(src), `${name}: zero explicit any`).toBe(false);
      expect(tsSuppressRe.test(src), `${name}: zero ts/eslint suppressions`).toBe(false);
    }

    expect(testSrc.includes(bareAlpha), 'test file: zero bare alpha property').toBe(false);
    expect(postfixBangRe.test(cleanTestSrc), 'test file: zero postfix non-null assertions').toBe(false);

    // Verify tryIncrementalStaticPatch..drawDungeonViewport slice has zero new Map / new Uint8Array
    const patchStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const vpStart = tilesSrc.indexOf('\nexport function drawDungeonViewport(', patchStart);
    expect(patchStart).toBeGreaterThan(-1);
    expect(vpStart).toBeGreaterThan(patchStart);
    const patchSlice = tilesSrc.slice(patchStart, vpStart);
    expect(patchSlice.includes('new Map')).toBe(false);
    expect(patchSlice.includes('new Uint8Array')).toBe(false);
  });
});
