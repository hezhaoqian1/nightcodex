import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import {
  CHAMBER_FRAMING_PIGMENTS,
  COURTYARD_HEARTH_AMBER_WASH,
  COURTYARD_HEARTH_BRONZE_FILLET,
  SEAL_COURT_CADENCE_FILLET,
  SEAL_COURT_CADENCE_WELL,
  SEAL_COURT_INLAY_PIGMENTS,
  SEAL_COURT_VERDIGRIS_PATINA,
  disposeTileCaches,
  drawBellGalleryNodalResonanceOverlay,
  drawBellGalleryResonanceOverlay,
  drawCorrodeTideOverlay,
  drawCourtyardHearthGlowOverlay,
  drawCourtyardLanternMotesOverlay,
  drawDungeonViewport,
  drawSealCourtAmbientOverlay,
  drawSealCourtCadenceOverlay,
  drawSpecialRoomChamberFramingOverlay,
  drawSteleCloisterMistDriftOverlay,
  releaseTileFloorCache,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
  type SteleBrazierRenderItem,
} from '../src/render/tiles';

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedOp {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect' | 'drawImage' | 'clip';
  readonly style: string;
  readonly alpha: number;
  readonly compositeOp: GlobalCompositeOperation;
  readonly pointCount?: number;
  readonly radius?: number;
  readonly dx?: number;
  readonly dy?: number;
  readonly clipRects: readonly RecordedRect[];
}

interface RecorderHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly nonFiniteCalls: string[];
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

interface MockOffscreenCanvas {
  width: number;
  height: number;
  readonly rec: RecorderHandle;
  getContext: (kind: string) => CanvasRenderingContext2D | null;
}

interface SpyDomHandle {
  readonly canvases: readonly MockOffscreenCanvas[];
  readonly findStaticCanvas: (vpW?: number) => MockOffscreenCanvas | undefined;
  readonly restore: () => void;
}

function createRecorder(opts: { readonly omitDrawImage?: boolean } = {}): RecorderHandle {
  const ops: RecordedOp[] = [];
  const nonFiniteCalls: string[] = [];

  interface Snap {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    alphaVal: number;
    compositeOp: GlobalCompositeOperation;
    tx: number;
    ty: number;
    activeClipRects: RecordedRect[];
  }

  let saveDepth = 0;
  let fillStyleVal: unknown = '#000000';
  let strokeStyleVal: unknown = '#000000';
  let lineWidthVal = 1;
  let lineCapVal: CanvasLineCap = 'butt';
  let lineJoinVal: CanvasLineJoin = 'miter';
  let alphaVal = 1;
  let compositeOpVal: GlobalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;
  let activeClipRects: RecordedRect[] = [];
  let pendingPointCount = 0;
  let pendingLastRadius: number | undefined;
  let pendingRects: RecordedRect[] = [];
  const stack: Snap[] = [];

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}(${vals.join(',')})`);
        return;
      }
    }
  };

  const styleStr = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (typeof v === 'object' && v !== null && '__tag' in v) {
      const tag = (v as { readonly __tag?: unknown }).__tag;
      if (typeof tag === 'string') return tag;
    }
    return '<grad>';
  };

  const raw: Record<string, unknown> = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    get fillStyle(): unknown {
      return fillStyleVal;
    },
    set fillStyle(v: unknown) {
      fillStyleVal = v;
    },
    get strokeStyle(): unknown {
      return strokeStyleVal;
    },
    set strokeStyle(v: unknown) {
      strokeStyleVal = v;
    },
    get lineWidth(): number {
      return lineWidthVal;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      lineWidthVal = v;
    },
    get lineCap(): CanvasLineCap {
      return lineCapVal;
    },
    set lineCap(v: CanvasLineCap) {
      lineCapVal = v;
    },
    get lineJoin(): CanvasLineJoin {
      return lineJoinVal;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoinVal = v;
    },
    get globalCompositeOperation(): GlobalCompositeOperation {
      return compositeOpVal;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      compositeOpVal = v;
    },
    save(): void {
      saveDepth += 1;
      stack.push({
        fillStyle: fillStyleVal,
        strokeStyle: strokeStyleVal,
        lineWidth: lineWidthVal,
        lineCap: lineCapVal,
        lineJoin: lineJoinVal,
        alphaVal,
        compositeOp: compositeOpVal,
        tx,
        ty,
        activeClipRects: activeClipRects.slice(),
      });
    },
    restore(): void {
      saveDepth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        fillStyleVal = top.fillStyle;
        strokeStyleVal = top.strokeStyle;
        lineWidthVal = top.lineWidth;
        lineCapVal = top.lineCap;
        lineJoinVal = top.lineJoin;
        alphaVal = top.alphaVal;
        compositeOpVal = top.compositeOp;
        tx = top.tx;
        ty = top.ty;
        activeClipRects = top.activeClipRects;
      }
    },
    translate(dx: number, dy: number): void {
      checkFinite('translate', [dx, dy]);
      tx += dx;
      ty += dy;
    },
    scale(sx: number, sy: number): void {
      checkFinite('scale', [sx, sy]);
    },
    rotate(rad: number): void {
      checkFinite('rotate', [rad]);
    },
    setLineDash(): void {
      // no-op
    },
    beginPath(): void {
      pendingPointCount = 0;
      pendingLastRadius = undefined;
      pendingRects = [];
    },
    closePath(): void {
      // no-op
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      pendingPointCount += 1;
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      pendingPointCount += 1;
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      pendingPointCount += 2;
    },
    arc(x: number, y: number, r: number): void {
      checkFinite('arc', [x, y, r]);
      pendingPointCount += 2;
      pendingLastRadius = Math.abs(r);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      pendingRects.push({ x: x + tx, y: y + ty, w, h });
      pendingPointCount += 2;
    },
    clip(): void {
      activeClipRects = pendingRects.slice();
      ops.push({
        op: 'clip',
        style: '<clip>',
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        clipRects: activeClipRects.slice(),
      });
    },
    fill(): void {
      ops.push({
        op: 'fill',
        style: styleStr(fillStyleVal),
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        pointCount: pendingPointCount,
        ...(pendingLastRadius !== undefined ? { radius: pendingLastRadius } : {}),
        clipRects: activeClipRects.slice(),
      });
    },
    stroke(): void {
      ops.push({
        op: 'stroke',
        style: styleStr(strokeStyleVal),
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        pointCount: pendingPointCount,
        clipRects: activeClipRects.slice(),
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      ops.push({
        op: 'fillRect',
        style: styleStr(fillStyleVal),
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        clipRects: activeClipRects.slice(),
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      ops.push({
        op: 'strokeRect',
        style: styleStr(strokeStyleVal),
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        clipRects: activeClipRects.slice(),
      });
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      return { addColorStop(): void {} } as unknown as CanvasGradient;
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
        __tag: `<rad:${Math.round(x0 * 100)},${Math.round(y0 * 100)},${Math.round(r1 * 100)}>`,
        addColorStop(): void {},
      } as unknown as CanvasGradient;
    },
  };

  if (opts.omitDrawImage !== true) {
    raw.drawImage = (_img: unknown, dx: number, dy: number, dw?: number): void => {
      checkFinite('drawImage', [dx, dy]);
      ops.push({
        op: 'drawImage',
        style: '<image>',
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        dx,
        dy,
        ...(typeof dw === 'number' ? { radius: dw * 0.5 } : {}),
        clipRects: activeClipRects.slice(),
      });
    };
  }

  Object.defineProperty(raw, ALPHA_PROP, {
    get(): number {
      return alphaVal;
    },
    set(v: number) {
      checkFinite(ALPHA_PROP, [v]);
      alphaVal = v;
    },
    enumerable: true,
    configurable: true,
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    nonFiniteCalls,
    getSaveDepth: () => saveDepth,
    reset: () => {
      ops.length = 0;
      nonFiniteCalls.length = 0;
    },
  };
}

function installSpyDom(): SpyDomHandle {
  const canvases: MockOffscreenCanvas[] = [];
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const mockDocument = {
    createElement(tag: string): MockOffscreenCanvas | Record<string, never> {
      if (tag !== 'canvas') {
        return {};
      }
      const rec = createRecorder();
      const canvas: MockOffscreenCanvas = {
        width: 0,
        height: 0,
        rec,
        getContext(kind: string): CanvasRenderingContext2D | null {
          return kind === '2d' ? rec.ctx : null;
        },
      };
      canvases.push(canvas);
      return canvas;
    },
  };
  Object.defineProperty(globalThis, 'document', {
    value: mockDocument,
    configurable: true,
    writable: true,
  });
  return {
    canvases,
    findStaticCanvas: (vpW = VIEWPORT.width) => {
      for (let i = canvases.length - 1; i >= 0; i -= 1) {
        const c = canvases[i];
        if (c !== undefined && c.width > vpW) {
          return c;
        }
      }
      return undefined;
    },
    restore: () => {
      if (prevDescriptor !== undefined) {
        Object.defineProperty(globalThis, 'document', prevDescriptor);
      } else {
        delete (globalThis as { document?: unknown }).document;
      }
    },
  };
}

function makeCell(
  x: number,
  y: number,
  overrides: Partial<DungeonRenderCell> & { readonly corridorAxis?: string } = {},
): DungeonRenderCell {
  const base: Record<string, unknown> = {
    x,
    y,
    walkable: overrides.walkable ?? true,
    fog: overrides.fog ?? 'visible',
    marker: overrides.marker ?? 'none',
    hasLantern: overrides.hasLantern ?? false,
  };
  if (overrides.isCorridor !== undefined) {
    base.isCorridor = overrides.isCorridor;
  }
  if (overrides.framingMarker !== undefined) {
    base.framingMarker = overrides.framingMarker;
  }
  if (overrides.corridorAxis !== undefined) {
    base.corridorAxis = overrides.corridorAxis;
  }
  return base as unknown as DungeonRenderCell;
}

interface SpyCellCounts {
  walkable: number;
  fog: number;
  marker: number;
  hasLantern: number;
  isCorridor: number;
  framingMarker: number;
}

interface SpyCellHandle {
  readonly cell: DungeonRenderCell;
  readonly counts: SpyCellCounts;
  readonly reset: () => void;
  setArmed: (armed: boolean) => void;
}

function makeSpyCell(
  x: number,
  y: number,
  opts: {
    readonly walkable?: boolean;
    readonly fog?: FogState;
    readonly marker?: RoomMarker;
    readonly hasLantern?: boolean;
    readonly isCorridor?: boolean;
    readonly framingMarker?: DungeonRenderCell['framingMarker'];
    readonly flipOnRead2?: {
      readonly walkable?: boolean;
      readonly fog?: FogState;
      readonly marker?: RoomMarker;
      readonly hasLantern?: boolean;
    };
    readonly throwOnRead2?: {
      readonly walkable?: boolean;
      readonly fog?: boolean;
      readonly marker?: boolean;
      readonly hasLantern?: boolean;
    };
  } = {},
): SpyCellHandle {
  const counts: SpyCellCounts = {
    walkable: 0,
    fog: 0,
    marker: 0,
    hasLantern: 0,
    isCorridor: 0,
    framingMarker: 0,
  };
  let armed = true;
  const rawWalk = opts.walkable ?? true;
  const rawFog = opts.fog ?? 'visible';
  const rawMarker = opts.marker ?? 'none';
  const rawLantern = opts.hasLantern ?? false;
  const rawIsCorr = opts.isCorridor;
  const rawFraming = opts.framingMarker;

  const obj: Record<string, unknown> = { x, y };
  Object.defineProperty(obj, 'walkable', {
    enumerable: true,
    configurable: true,
    get(): boolean {
      if (armed) counts.walkable += 1;
      if (opts.throwOnRead2?.walkable === true && counts.walkable >= 2) {
        throw new Error('TOCTOU read #2: walkable');
      }
      if (opts.flipOnRead2?.walkable !== undefined && counts.walkable >= 2) {
        return opts.flipOnRead2.walkable;
      }
      return rawWalk;
    },
  });
  Object.defineProperty(obj, 'fog', {
    enumerable: true,
    configurable: true,
    get(): FogState {
      if (armed) counts.fog += 1;
      if (opts.throwOnRead2?.fog === true && counts.fog >= 2) {
        throw new Error('TOCTOU read #2: fog');
      }
      if (opts.flipOnRead2?.fog !== undefined && counts.fog >= 2) {
        return opts.flipOnRead2.fog;
      }
      return rawFog;
    },
  });
  Object.defineProperty(obj, 'marker', {
    enumerable: true,
    configurable: true,
    get(): RoomMarker {
      if (armed) counts.marker += 1;
      if (opts.throwOnRead2?.marker === true && counts.marker >= 2) {
        throw new Error('TOCTOU read #2: marker');
      }
      if (opts.flipOnRead2?.marker !== undefined && counts.marker >= 2) {
        return opts.flipOnRead2.marker;
      }
      return rawMarker;
    },
  });
  Object.defineProperty(obj, 'hasLantern', {
    enumerable: true,
    configurable: true,
    get(): boolean {
      if (armed) counts.hasLantern += 1;
      if (opts.throwOnRead2?.hasLantern === true && counts.hasLantern >= 2) {
        throw new Error('TOCTOU read #2: hasLantern');
      }
      if (opts.flipOnRead2?.hasLantern !== undefined && counts.hasLantern >= 2) {
        return opts.flipOnRead2.hasLantern;
      }
      return rawLantern;
    },
  });
  Object.defineProperty(obj, 'isCorridor', {
    enumerable: true,
    configurable: true,
    get(): boolean | undefined {
      if (armed) counts.isCorridor += 1;
      return rawIsCorr;
    },
  });
  Object.defineProperty(obj, 'framingMarker', {
    enumerable: true,
    configurable: true,
    get(): DungeonRenderCell['framingMarker'] {
      if (armed) counts.framingMarker += 1;
      return rawFraming;
    },
  });

  return {
    cell: obj as unknown as DungeonRenderCell,
    counts,
    reset: () => {
      counts.walkable = 0;
      counts.fog = 0;
      counts.marker = 0;
      counts.hasLantern = 0;
      counts.isCorridor = 0;
      counts.framingMarker = 0;
    },
    setArmed: (v: boolean) => {
      armed = v;
    },
  };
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
// 1. [WORLD-AUD-45.2][P1] 1F trustVisibleSnapshot Inversion & Pass 2a/2b/2c
//    Pre-Snapped TOCTOU & Cache-Hit 0 Live Re-Reads
// =============================================================================

describe('[WORLD-AUD-45.2][P1] 1F cache-hit trustVisibleSnapshot fix & Pass 2a/2b/2c pre-snapped TOCTOU elimination', () => {
  it('1a. 1F cache-hit incurs 0 live re-reads of walkable/fog/hasLantern/marker/framingMarker/isCorridor on floor & wall cells (both validGrid and !validGrid)', () => {
    activeDom = installSpyDom();

    for (const nonGrid of [false, true]) {
      disposeTileCaches();
      const landmarkSpy = makeSpyCell(4, 3, {
        walkable: true,
        fog: 'visible',
        marker: 'sanctuary',
        hasLantern: false,
        isCorridor: false,
      });
      const plinthSpy = makeSpyCell(2, 2, {
        walkable: true,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
        isCorridor: false,
      });
      const sconceSpy = makeSpyCell(5, 2, {
        walkable: false,
        fog: 'visible',
        marker: 'none',
        hasLantern: true,
        isCorridor: false,
      });

      const cells: DungeonRenderCell[] = nonGrid
        ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
        : [];
      for (let y = 0; y < 7; y += 1) {
        for (let x = 0; x < 9; x += 1) {
          if (x === 4 && y === 3) {
            cells.push(landmarkSpy.cell);
          } else if (x === 2 && y === 2) {
            cells.push(plinthSpy.cell);
          } else if (x === 5 && y === 2) {
            cells.push(sconceSpy.cell);
          } else {
            const isBorder = x === 0 || y === 0 || x === 8 || y === 6;
            cells.push(makeCell(x, y, { walkable: !isBorder, fog: 'visible', isCorridor: false }));
          }
        }
      }

      const view: DungeonRenderView = {
        floor: 1,
        width: 9,
        height: 7,
        playerX: 3,
        playerY: 3,
        cells,
      };

      const rec = createRecorder();
      // Frame 1: cold build populates StaticDungeonCache
      drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25, {
        skipPlayerToken: true,
      });
      expect(rec.getSaveDepth()).toBe(0);
      expect(
        rec.ops.filter((o) => o.op === 'fill' && o.style === COURTYARD_HEARTH_AMBER_WASH).length,
        `1a nonGrid=${String(nonGrid)} F1 emits 1F hearth glow`,
      ).toBeGreaterThan(0);
      expect(
        sconceSpy.counts.walkable,
        `1a nonGrid=${String(nonGrid)} F1 sconce.walkable read <= 1x (Pass 3 uses pre-snapped state)`,
      ).toBeLessThanOrEqual(1);
      expect(
        sconceSpy.counts.marker,
        `1a nonGrid=${String(nonGrid)} F1 sconce.marker read <= 1x (Pass 3 uses pre-snapped state)`,
      ).toBeLessThanOrEqual(1);

      // Frame 2: steady-state cache hit (same DungeonRenderView + same cells)
      rec.reset();
      landmarkSpy.reset();
      plinthSpy.reset();
      sconceSpy.reset();

      drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      expect(rec.getSaveDepth()).toBe(0);
      expect(
        rec.ops.filter((o) => o.op === 'fill' && o.style === COURTYARD_HEARTH_AMBER_WASH).length,
        `1a nonGrid=${String(nonGrid)} F2 cache-hit still emits 1F hearth glow`,
      ).toBeGreaterThan(0);
      expect(
        rec.ops.filter((o) => o.op === 'stroke' && o.style === COURTYARD_HEARTH_BRONZE_FILLET)
          .length,
        `1a nonGrid=${String(nonGrid)} F2 cache-hit still emits 1F bronze fillets`,
      ).toBeGreaterThan(0);

      expect(landmarkSpy.counts, `1a nonGrid=${String(nonGrid)} F2 landmark 0 live re-reads`).toEqual({
        walkable: 0,
        fog: 0,
        marker: 0,
        hasLantern: 0,
        isCorridor: 0,
        framingMarker: 0,
      });
      expect(plinthSpy.counts, `1a nonGrid=${String(nonGrid)} F2 plinth 0 live re-reads`).toEqual({
        walkable: 0,
        fog: 0,
        marker: 0,
        hasLantern: 0,
        isCorridor: 0,
        framingMarker: 0,
      });
      expect(sconceSpy.counts, `1a nonGrid=${String(nonGrid)} F2 sconce 0 live re-reads incl. Pass 3`).toEqual({
        walkable: 0,
        fog: 0,
        marker: 0,
        hasLantern: 0,
        isCorridor: 0,
        framingMarker: 0,
      });
    }
  });

  it('1b. Pass 2b (walkable floor seals, lantern sconces, dynamic wall seals) & 4F deferred flooded static floor seals incur 0 live TOCTOU re-reads', () => {
    activeDom = installSpyDom();

    // (i) Pass 2b floor seal + wall seal + lantern sconce: flip on Read #2 must NOT drop or mutate Pass 2b
    {
      const exitSpy = makeSpyCell(3, 3, {
        walkable: true,
        fog: 'visible',
        marker: 'exit',
        hasLantern: false,
        flipOnRead2: { fog: 'hidden', walkable: false, marker: 'boss' },
      });
      const secretWallSpy = makeSpyCell(5, 2, {
        walkable: false,
        fog: 'visible',
        marker: 'secret',
        hasLantern: false,
        flipOnRead2: { fog: 'hidden', walkable: true, marker: 'none' },
      });
      const sconceSpy = makeSpyCell(4, 2, {
        walkable: false,
        fog: 'visible',
        marker: 'none',
        hasLantern: true,
        flipOnRead2: { fog: 'hidden', hasLantern: false },
      });

      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 7; y += 1) {
        for (let x = 0; x < 9; x += 1) {
          if (x === 3 && y === 3) {
            cells.push(exitSpy.cell);
          } else if (x === 5 && y === 2) {
            cells.push(secretWallSpy.cell);
          } else if (x === 4 && y === 2) {
            cells.push(sconceSpy.cell);
          } else {
            const isBorder = x === 0 || y === 0 || x === 8 || y === 6;
            cells.push(makeCell(x, y, { walkable: !isBorder, fog: 'visible' }));
          }
        }
      }

      const view: DungeonRenderView = {
        floor: 2,
        width: 9,
        height: 7,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
      };

      const rec = createRecorder();
      drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.3, {
        skipPlayerToken: true,
      });
      expect(rec.getSaveDepth()).toBe(0);
      expect(exitSpy.counts.fog, '1b F1 animated floor seal cell.fog read strictly 1x').toBe(1);
      expect(exitSpy.counts.walkable, '1b F1 animated floor seal cell.walkable read strictly 1x').toBe(1);
      expect(exitSpy.counts.marker, '1b F1 animated floor seal cell.marker read strictly 1x').toBe(1);
      expect(secretWallSpy.counts.fog, '1b F1 dynamic wall seal cell.fog read strictly 1x').toBe(1);
      expect(secretWallSpy.counts.walkable, '1b F1 dynamic wall seal cell.walkable read strictly 1x').toBe(1);
      expect(secretWallSpy.counts.marker, '1b F1 dynamic wall seal cell.marker read strictly 1x').toBe(1);
      expect(sconceSpy.counts.fog, '1b F1 lantern sconce cell.fog read strictly 1x').toBe(1);
      expect(sconceSpy.counts.walkable, '1b F1 lantern sconce cell.walkable read strictly 1x').toBe(1);
      expect(sconceSpy.counts.marker, '1b F1 lantern sconce cell.marker read strictly 1x').toBe(1);
      expect(sconceSpy.counts.hasLantern, '1b F1 lantern sconce cell.hasLantern read strictly 1x').toBe(1);

      // Frame 2 cache hit -> 0 live re-reads in Pass 2b & Pass 3
      exitSpy.reset();
      secretWallSpy.reset();
      sconceSpy.reset();
      rec.reset();
      drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.6, {
        skipPlayerToken: true,
      });
      expect(rec.getSaveDepth()).toBe(0);
      expect(exitSpy.counts, '1b F2 cache hit animated floor seal 0 live re-reads').toEqual({
        walkable: 0,
        fog: 0,
        marker: 0,
        hasLantern: 0,
        isCorridor: 0,
        framingMarker: 0,
      });
      expect(secretWallSpy.counts, '1b F2 cache hit dynamic wall seal 0 live re-reads').toEqual({
        walkable: 0,
        fog: 0,
        marker: 0,
        hasLantern: 0,
        isCorridor: 0,
        framingMarker: 0,
      });
      expect(sconceSpy.counts, '1b F2 cache hit sconce 0 live re-reads incl. Pass 3').toEqual({
        walkable: 0,
        fog: 0,
        marker: 0,
        hasLantern: 0,
        isCorridor: 0,
        framingMarker: 0,
      });
    }

    // (ii) 4F deferred flooded static floor seal + corrode tide overlay
    {
      disposeTileCaches();
      const w = 9;
      const h = 7;
      const floodedMask = new Array<boolean>(w * h).fill(false);
      floodedMask[3 * w + 4] = true;
      floodedMask[3 * w + 5] = true;
      floodedMask[4 * w + 4] = true;

      const floodedVaultSpy = makeSpyCell(4, 3, {
        walkable: true,
        fog: 'visible',
        marker: 'vault',
        hasLantern: false,
        flipOnRead2: { fog: 'hidden', walkable: false, marker: 'none' },
      });
      const floodedNeighborSpy = makeSpyCell(5, 3, {
        walkable: true,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
        flipOnRead2: { fog: 'hidden', walkable: false },
      });
      const exploredFloodedSpy = makeSpyCell(4, 4, {
        walkable: true,
        fog: 'explored',
        marker: 'none',
        hasLantern: false,
        flipOnRead2: { fog: 'hidden', walkable: false },
      });

      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          if (x === 4 && y === 3) {
            cells.push(floodedVaultSpy.cell);
          } else if (x === 5 && y === 3) {
            cells.push(floodedNeighborSpy.cell);
          } else if (x === 4 && y === 4) {
            cells.push(exploredFloodedSpy.cell);
          } else {
            const isBorder = x === 0 || y === 0 || x === w - 1 || y === h - 1;
            cells.push(makeCell(x, y, { walkable: !isBorder, fog: 'visible' }));
          }
        }
      }

      const view4F: DungeonRenderView = {
        floor: 4,
        width: w,
        height: h,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
        corrodeTide: { phase: 'surge', floodedMask },
      };

      const rec = createRecorder();
      drawDungeonViewport(rec.ctx, view4F, VIEWPORT.width, VIEWPORT.height, 0.3, {
        skipPlayerToken: true,
      });
      expect(rec.getSaveDepth()).toBe(0);
      expect(floodedVaultSpy.counts.fog, '1b 4F F1 flooded vault cell.fog read strictly 1x').toBe(1);
      expect(floodedVaultSpy.counts.marker, '1b 4F F1 flooded vault cell.marker read strictly 1x').toBe(1);
      expect(floodedVaultSpy.counts.walkable, '1b 4F F1 flooded vault cell.walkable read strictly 1x').toBe(1);
      expect(floodedNeighborSpy.counts.fog, '1b 4F F1 flooded neighbor cell.fog read strictly 1x').toBe(1);
      expect(exploredFloodedSpy.counts.fog, '1b 4F F1 explored flooded cell.fog read strictly 1x').toBe(1);

      // Frame 2 cache hit -> 0 live re-reads in Pass 2a corrode tide + deferred flooded static seal
      floodedVaultSpy.reset();
      floodedNeighborSpy.reset();
      exploredFloodedSpy.reset();
      rec.reset();
      drawDungeonViewport(rec.ctx, view4F, VIEWPORT.width, VIEWPORT.height, 0.6, {
        skipPlayerToken: true,
      });
      expect(rec.getSaveDepth()).toBe(0);
      expect(floodedVaultSpy.counts, '1b 4F F2 cache-hit flooded vault 0 live re-reads').toEqual({
        walkable: 0,
        fog: 0,
        marker: 0,
        hasLantern: 0,
        isCorridor: 0,
        framingMarker: 0,
      });
      expect(floodedNeighborSpy.counts, '1b 4F F2 cache-hit flooded neighbor 0 live re-reads').toEqual({
        walkable: 0,
        fog: 0,
        marker: 0,
        hasLantern: 0,
        isCorridor: 0,
        framingMarker: 0,
      });
      expect(exploredFloodedSpy.counts, '1b 4F F2 cache-hit explored flooded 0 live re-reads').toEqual({
        walkable: 0,
        fog: 0,
        marker: 0,
        hasLantern: 0,
        isCorridor: 0,
        framingMarker: 0,
      });
    }
  });

  it('1c. Pass 2a/2c viewport overlays (2F mist & chamber framing, 3F cadence & ambient, 5F nodal & resonance) incur 0 live re-reads on cache hit and block Read-#2 TOCTOU', () => {
    activeDom = installSpyDom();

    // 2F: drawSpecialRoomChamberFramingOverlayInternal + drawSteleCloisterMistDriftOverlayInternal
    {
      disposeTileCaches();
      const anchorSpy = makeSpyCell(4, 3, {
        walkable: true,
        fog: 'visible',
        marker: 'vault',
        isCorridor: false,
        flipOnRead2: { fog: 'hidden', walkable: false, marker: 'none' },
      });
      const floorSpy = makeSpyCell(5, 3, {
        walkable: true,
        fog: 'visible',
        marker: 'none',
        isCorridor: false,
        flipOnRead2: { fog: 'hidden', walkable: false },
      });
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 7; y += 1) {
        for (let x = 0; x < 9; x += 1) {
          if (x === 4 && y === 3) cells.push(anchorSpy.cell);
          else if (x === 5 && y === 3) cells.push(floorSpy.cell);
          else {
            const isBorder = x === 0 || y === 0 || x === 8 || y === 6;
            cells.push(makeCell(x, y, { walkable: !isBorder, fog: 'visible', isCorridor: false }));
          }
        }
      }
      const view2F: DungeonRenderView = {
        floor: 2,
        width: 9,
        height: 7,
        playerX: 5,
        playerY: 3,
        cells,
        steleBraziers: [{ x: 3, y: 3, state: 'unlit', lightRadius: 6 }],
      };

      const rec = createRecorder();
      drawDungeonViewport(rec.ctx, view2F, VIEWPORT.width, VIEWPORT.height, 0.25, {
        skipPlayerToken: true,
      });
      expect(anchorSpy.counts.fog, '1c 2F F1 anchor.fog read strictly 1x').toBe(1);
      expect(floorSpy.counts.fog, '1c 2F F1 floor.fog read strictly 1x').toBe(1);
      expect(
        rec.ops.filter((o) => o.op === 'fill' && o.style === CHAMBER_FRAMING_PIGMENTS[2].vault.apron)
          .length,
        '1c 2F F1 vault chamber framing painted despite Read-#2 flip',
      ).toBeGreaterThan(0);

      anchorSpy.reset();
      floorSpy.reset();
      rec.reset();
      drawDungeonViewport(rec.ctx, view2F, VIEWPORT.width, VIEWPORT.height, 0.55, {
        skipPlayerToken: true,
      });
      expect(anchorSpy.counts, '1c 2F F2 cache-hit anchor 0 live re-reads').toEqual({
        walkable: 0,
        fog: 0,
        marker: 0,
        hasLantern: 0,
        isCorridor: 0,
        framingMarker: 0,
      });
      expect(floorSpy.counts, '1c 2F F2 cache-hit floor 0 live re-reads').toEqual({
        walkable: 0,
        fog: 0,
        marker: 0,
        hasLantern: 0,
        isCorridor: 0,
        framingMarker: 0,
      });
    }

    // 3F: drawSealCourtCadenceOverlayInternal + drawSealCourtAmbientOverlayInternal + collectSealCourtVisiblePatrolLanterns
    {
      disposeTileCaches();
      const anchorSpy = makeSpyCell(4, 3, {
        walkable: true,
        fog: 'visible',
        marker: 'sanctuary',
        isCorridor: false,
        flipOnRead2: { fog: 'hidden', walkable: false, marker: 'none' },
      });
      const floorSpy = makeSpyCell(5, 3, {
        walkable: true,
        fog: 'visible',
        marker: 'none',
        isCorridor: false,
        flipOnRead2: { fog: 'hidden', walkable: false },
      });
      const patrolCellSpy = makeSpyCell(2, 3, {
        walkable: true,
        fog: 'visible',
        marker: 'none',
        isCorridor: false,
        flipOnRead2: { fog: 'hidden', walkable: false },
      });
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 7; y += 1) {
        for (let x = 0; x < 9; x += 1) {
          if (x === 4 && y === 3) cells.push(anchorSpy.cell);
          else if (x === 5 && y === 3) cells.push(floorSpy.cell);
          else if (x === 2 && y === 3) cells.push(patrolCellSpy.cell);
          else {
            const isBorder = x === 0 || y === 0 || x === 8 || y === 6;
            cells.push(makeCell(x, y, { walkable: !isBorder, fog: 'visible', isCorridor: false }));
          }
        }
      }
      const view3F: DungeonRenderView = {
        floor: 3,
        width: 9,
        height: 7,
        playerX: 6,
        playerY: 3,
        cells,
        patrolLanterns: [{ x: 2, y: 3, lightRadius: 3 }],
      };

      const rec = createRecorder();
      drawDungeonViewport(rec.ctx, view3F, VIEWPORT.width, VIEWPORT.height, 0.25, {
        skipPlayerToken: true,
      });
      expect(anchorSpy.counts.fog, '1c 3F F1 anchor.fog read strictly 1x').toBe(1);
      expect(floorSpy.counts.fog, '1c 3F F1 floor.fog read strictly 1x').toBe(1);
      expect(patrolCellSpy.counts.fog, '1c 3F F1 patrolCell.fog read strictly 1x').toBe(1);
      expect(
        rec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA).length,
        '1c 3F F1 emits verdigris runes',
      ).toBeGreaterThan(0);

      anchorSpy.reset();
      floorSpy.reset();
      patrolCellSpy.reset();
      rec.reset();
      drawDungeonViewport(rec.ctx, view3F, VIEWPORT.width, VIEWPORT.height, 0.55, {
        skipPlayerToken: true,
      });
      expect(anchorSpy.counts, '1c 3F F2 cache-hit anchor 0 live re-reads').toEqual({
        walkable: 0,
        fog: 0,
        marker: 0,
        hasLantern: 0,
        isCorridor: 0,
        framingMarker: 0,
      });
      expect(floorSpy.counts, '1c 3F F2 cache-hit floor 0 live re-reads').toEqual({
        walkable: 0,
        fog: 0,
        marker: 0,
        hasLantern: 0,
        isCorridor: 0,
        framingMarker: 0,
      });
      expect(patrolCellSpy.counts, '1c 3F F2 cache-hit patrol cell 0 live re-reads').toEqual({
        walkable: 0,
        fog: 0,
        marker: 0,
        hasLantern: 0,
        isCorridor: 0,
        framingMarker: 0,
      });
    }

    // 5F: drawSpecialRoomChamberFramingOverlayInternal + drawBellGalleryNodalResonanceOverlayInternal + drawBellGalleryResonanceOverlayInternal
    {
      disposeTileCaches();
      const altarSpy = makeSpyCell(4, 3, {
        walkable: true,
        fog: 'visible',
        marker: 'altar',
        isCorridor: false,
        flipOnRead2: { fog: 'hidden', walkable: false, marker: 'none' },
      });
      const floorSpy = makeSpyCell(5, 3, {
        walkable: true,
        fog: 'visible',
        marker: 'none',
        isCorridor: false,
        flipOnRead2: { fog: 'hidden', walkable: false },
      });
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 7; y += 1) {
        for (let x = 0; x < 9; x += 1) {
          if (x === 4 && y === 3) cells.push(altarSpy.cell);
          else if (x === 5 && y === 3) cells.push(floorSpy.cell);
          else {
            const isBorder = x === 0 || y === 0 || x === 8 || y === 6;
            cells.push(makeCell(x, y, { walkable: !isBorder, fog: 'visible', isCorridor: false }));
          }
        }
      }
      const view5F: DungeonRenderView = {
        floor: 5,
        width: 9,
        height: 7,
        playerX: 5,
        playerY: 3,
        cells,
      };

      const rec = createRecorder();
      drawDungeonViewport(rec.ctx, view5F, VIEWPORT.width, VIEWPORT.height, 0.25, {
        skipPlayerToken: true,
      });
      expect(altarSpy.counts.fog, '1c 5F F1 altar.fog read strictly 1x').toBe(1);
      expect(floorSpy.counts.fog, '1c 5F F1 floor.fog read strictly 1x').toBe(1);

      altarSpy.reset();
      floorSpy.reset();
      rec.reset();
      drawDungeonViewport(rec.ctx, view5F, VIEWPORT.width, VIEWPORT.height, 0.55, {
        skipPlayerToken: true,
      });
      expect(altarSpy.counts, '1c 5F F2 cache-hit altar 0 live re-reads').toEqual({
        walkable: 0,
        fog: 0,
        marker: 0,
        hasLantern: 0,
        isCorridor: 0,
        framingMarker: 0,
      });
      expect(floorSpy.counts, '1c 5F F2 cache-hit floor 0 live re-reads').toEqual({
        walkable: 0,
        fog: 0,
        marker: 0,
        hasLantern: 0,
        isCorridor: 0,
        framingMarker: 0,
      });
    }
  });

  it('1d. standalone public overlay exports retain 100% existing behavior when pre-snapped tables default to null', () => {
    const f1Cells = [
      makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'sanctuary', isCorridor: false }),
      makeCell(3, 2, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false }),
    ];
    const r1 = createRecorder();
    drawCourtyardHearthGlowOverlay(r1.ctx, f1Cells, 0, 0, 48, FLOOR_THEMES[1], 0.5, 3, 2, 640, 480);
    expect(r1.ops.filter((o) => o.style === COURTYARD_HEARTH_AMBER_WASH).length).toBeGreaterThan(0);

    const r1m = createRecorder();
    drawCourtyardLanternMotesOverlay(r1m.ctx, f1Cells, 0, 0, 48, FLOOR_THEMES[1], 0.5, 3, 2, 640, 480);
    expect(r1m.ops.filter((o) => o.op === 'fill').length).toBeGreaterThan(0);

    const r2 = createRecorder();
    drawSteleCloisterMistDriftOverlay(r2.ctx, f1Cells, 0, 0, 48, FLOOR_THEMES[2], 0.5, 3, 2, 640, 480);
    expect(r2.ops.filter((o) => o.op === 'fill').length).toBeGreaterThan(0);

    const r3a = createRecorder();
    drawSealCourtAmbientOverlay(r3a.ctx, f1Cells, 0, 0, 48, FLOOR_THEMES[3], 0.5, 3, 2, 640, 480);
    expect(r3a.ops.filter((o) => o.style === SEAL_COURT_VERDIGRIS_PATINA).length).toBeGreaterThan(0);

    const r4 = createRecorder();
    const mask = new Array<boolean>(25).fill(false);
    mask[2 * 5 + 3] = true;
    drawCorrodeTideOverlay(
      r4.ctx,
      { phase: 'surge', floodedMask: mask },
      5,
      5,
      f1Cells,
      0,
      0,
      48,
      FLOOR_THEMES[4],
      0.5,
    );
    expect(r4.ops.filter((o) => o.op === 'fill').length).toBeGreaterThan(0);

    const r5n = createRecorder();
    drawBellGalleryNodalResonanceOverlay(r5n.ctx, f1Cells, 0, 0, 48, FLOOR_THEMES[5], 0.5, 3, 2, 640, 480);
    expect(r5n.ops.filter((o) => o.op === 'fill').length).toBeGreaterThan(0);

    const r5r = createRecorder();
    drawBellGalleryResonanceOverlay(
      r5r.ctx,
      [makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'altar' })],
      0,
      0,
      48,
      FLOOR_THEMES[5],
      0.5,
      2,
      2,
      640,
      480,
    );
    expect(r5r.ops.filter((o) => o.op === 'stroke').length).toBeGreaterThan(0);
  });
});

// =============================================================================
// 2. [WORLD-AUD-46.3][P1] 2F Braziers & 3F Patrol Lanterns Pre-Snapped TOCTOU,
//    Pool Cap (64), and turnsRemaining: 1e20 -> 'spent'
// =============================================================================

describe('[WORLD-AUD-46.3][P1] 2F stele braziers & 3F patrol lanterns pre-snapped TOCTOU, pool cap, and turnsRemaining: 1e20', () => {
  it('2a. 2F collectRenderSteleBraziers blocks hidden->visible Read-#2 lighter light pool & flame leaks (validGrid & !validGrid, direct & cached)', () => {
    for (const useDom of [false, true]) {
      for (const nonGrid of [false, true]) {
        disposeTileCaches();
        if (activeDom !== null) {
          activeDom.restore();
          activeDom = null;
        }
        if (useDom) {
          activeDom = installSpyDom();
        }

        const flippingHiddenCell = makeSpyCell(3, 3, {
          walkable: true,
          fog: 'hidden',
          marker: 'none',
          hasLantern: false,
          flipOnRead2: { fog: 'visible' },
        });
        const cells: DungeonRenderCell[] = nonGrid
          ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
          : [];
        for (let y = 0; y < 7; y += 1) {
          for (let x = 0; x < 9; x += 1) {
            if (x === 3 && y === 3) {
              cells.push(flippingHiddenCell.cell);
            } else {
              cells.push(makeCell(x, y, { walkable: true, fog: 'visible' }));
            }
          }
        }

        const view: DungeonRenderView = {
          floor: 2,
          width: 9,
          height: 7,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells,
          steleBraziers: [{ x: 3, y: 3, state: 'lit', lightRadius: 6, turnsRemaining: 5 }],
        };

        const rec = createRecorder({ omitDrawImage: !useDom });
        drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.35, {
          skipPlayerToken: true,
        });
        expect(rec.getSaveDepth()).toBe(0);
        expect(
          flippingHiddenCell.counts.fog,
          `2a useDom=${String(useDom)} nonGrid=${String(nonGrid)} F1 hidden cell.fog read strictly 1x`,
        ).toBe(1);
        expect(
          rec.ops.filter((o) => o.compositeOp === 'lighter'),
          `2a useDom=${String(useDom)} nonGrid=${String(nonGrid)} F1 emits 0 leaked brazier lighter pools`,
        ).toHaveLength(0);

        if (useDom) {
          flippingHiddenCell.reset();
          rec.reset();
          drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.65, {
            skipPlayerToken: true,
          });
          expect(
            flippingHiddenCell.counts.fog,
            `2a nonGrid=${String(nonGrid)} F2 cache-hit hidden brazier cell.fog 0 live re-reads`,
          ).toBe(0);
          expect(
            rec.ops.filter((o) => o.compositeOp === 'lighter'),
            `2a nonGrid=${String(nonGrid)} F2 cache-hit emits 0 leaked brazier lighter pools`,
          ).toHaveLength(0);
        }
      }
    }
  });

  it('2b. 3F collectVisiblePatrolLanterns & collectSealCourtVisiblePatrolLanterns block hidden->visible Read-#2 lighter beacon leaks (validGrid & !validGrid, direct & cached)', () => {
    for (const useDom of [false, true]) {
      for (const nonGrid of [false, true]) {
        disposeTileCaches();
        if (activeDom !== null) {
          activeDom.restore();
          activeDom = null;
        }
        if (useDom) {
          activeDom = installSpyDom();
        }

        const flippingHiddenCell = makeSpyCell(3, 3, {
          walkable: true,
          fog: 'hidden',
          marker: 'none',
          hasLantern: false,
          flipOnRead2: { fog: 'visible' },
        });
        const cells: DungeonRenderCell[] = nonGrid
          ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
          : [];
        for (let y = 0; y < 7; y += 1) {
          for (let x = 0; x < 9; x += 1) {
            if (x === 3 && y === 3) {
              cells.push(flippingHiddenCell.cell);
            } else {
              cells.push(makeCell(x, y, { walkable: true, fog: 'visible' }));
            }
          }
        }

        const view: DungeonRenderView = {
          floor: 3,
          width: 9,
          height: 7,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells,
          patrolLanterns: [{ x: 3, y: 3, lightRadius: 4 }],
        };

        const rec = createRecorder({ omitDrawImage: !useDom });
        drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.35, {
          skipPlayerToken: true,
        });
        expect(rec.getSaveDepth()).toBe(0);
        expect(
          flippingHiddenCell.counts.fog,
          `2b useDom=${String(useDom)} nonGrid=${String(nonGrid)} F1 hidden patrol cell.fog read strictly 1x`,
        ).toBe(1);
        expect(
          rec.ops.filter((o) => o.compositeOp === 'lighter'),
          `2b useDom=${String(useDom)} nonGrid=${String(nonGrid)} F1 emits 0 leaked patrol lighter pools`,
        ).toHaveLength(0);

        if (useDom) {
          flippingHiddenCell.reset();
          rec.reset();
          drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.65, {
            skipPlayerToken: true,
          });
          expect(
            flippingHiddenCell.counts.fog,
            `2b nonGrid=${String(nonGrid)} F2 cache-hit hidden patrol cell.fog 0 live re-reads`,
          ).toBe(0);
          expect(
            rec.ops.filter((o) => o.compositeOp === 'lighter'),
            `2b nonGrid=${String(nonGrid)} F2 cache-hit emits 0 leaked patrol lighter pools`,
          ).toHaveLength(0);
        }
      }
    }
  });

  it('2c. 2F stele brazier turnsRemaining: 1e20 (and MAX_SAFE_INTEGER + 1) fails closed to spent across BOTH Pass 2c/3 AND Pass 2a-mist', () => {
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < 7; y += 1) {
      for (let x = 0; x < 9; x += 1) {
        const isBorder = x === 0 || y === 0 || x === 8 || y === 6;
        cells.push(makeCell(x, y, { walkable: !isBorder, fog: 'visible' }));
      }
    }

    const spentView: DungeonRenderView = {
      floor: 2,
      width: 9,
      height: 7,
      playerX: Number.NaN,
      playerY: Number.NaN,
      cells,
      steleBraziers: [{ x: 4, y: 3, state: 'spent', lightRadius: 6 }],
    };
    const spentRec = createRecorder({ omitDrawImage: true });
    drawDungeonViewport(spentRec.ctx, spentView, VIEWPORT.width, VIEWPORT.height, 0.4, {
      skipPlayerToken: true,
    });
    expect(spentRec.ops.filter((o) => o.compositeOp === 'lighter')).toHaveLength(0);

    for (const unsafeTurns of [1e20, Number.MAX_SAFE_INTEGER + 1, 1e308]) {
      const unsafeView: DungeonRenderView = {
        floor: 2,
        width: 9,
        height: 7,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
        steleBraziers: [{ x: 4, y: 3, state: 'lit', lightRadius: 6, turnsRemaining: unsafeTurns }],
      };
      const unsafeRec = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(unsafeRec.ctx, unsafeView, VIEWPORT.width, VIEWPORT.height, 0.4, {
        skipPlayerToken: true,
      });
      expect(
        unsafeRec.ops.filter((o) => o.compositeOp === 'lighter'),
        `2c turnsRemaining=${String(unsafeTurns)} emits 0 lighter light pools`,
      ).toHaveLength(0);
      expect(
        unsafeRec.ops,
        `2c turnsRemaining=${String(unsafeTurns)} viewport render matches spent bit-for-bit`,
      ).toEqual(spentRec.ops);

      // Direct Pass 2a-mist verification: unsafeTurns must NOT dispel cold mist at (4, 3)
      const singleTile = [makeCell(4, 3, { walkable: true, fog: 'visible', marker: 'none' })];
      const mistSpentRec = createRecorder();
      drawSteleCloisterMistDriftOverlay(
        mistSpentRec.ctx,
        singleTile,
        0,
        0,
        48,
        FLOOR_THEMES[2],
        0.4,
        undefined,
        undefined,
        640,
        480,
        [{ x: 4, y: 3, state: 'spent', lightRadius: 6 }],
      );
      const mistUnsafeRec = createRecorder();
      drawSteleCloisterMistDriftOverlay(
        mistUnsafeRec.ctx,
        singleTile,
        0,
        0,
        48,
        FLOOR_THEMES[2],
        0.4,
        undefined,
        undefined,
        640,
        480,
        [{ x: 4, y: 3, state: 'lit', lightRadius: 6, turnsRemaining: unsafeTurns }],
      );
      expect(mistSpentRec.ops.filter((o) => o.op === 'fill').length).toBeGreaterThan(0);
      expect(
        mistUnsafeRec.ops,
        `2c Pass 2a-mist turnsRemaining=${String(unsafeTurns)} matches spent (no cold mist dispel)`,
      ).toEqual(mistSpentRec.ops);
    }

    // Sanity: valid safe integer turnsRemaining: 5 still burns lit (emits lighter pool & dispels mist)
    const validLitView: DungeonRenderView = {
      floor: 2,
      width: 9,
      height: 7,
      playerX: Number.NaN,
      playerY: Number.NaN,
      cells,
      steleBraziers: [{ x: 4, y: 3, state: 'lit', lightRadius: 6, turnsRemaining: 5 }],
    };
    const validLitRec = createRecorder({ omitDrawImage: true });
    drawDungeonViewport(validLitRec.ctx, validLitView, VIEWPORT.width, VIEWPORT.height, 0.4, {
      skipPlayerToken: true,
    });
    expect(validLitRec.ops.filter((o) => o.compositeOp === 'lighter').length).toBeGreaterThan(0);

    const mistLitRec = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      mistLitRec.ctx,
      [makeCell(4, 3, { walkable: true, fog: 'visible', marker: 'none' })],
      0,
      0,
      48,
      FLOOR_THEMES[2],
      0.4,
      undefined,
      undefined,
      640,
      480,
      [{ x: 4, y: 3, state: 'lit', lightRadius: 6, turnsRemaining: 5 }],
    );
    expect(mistLitRec.ops).toHaveLength(0);
  });

  it('2d. 2F stele braziers & 3F patrol lanterns hard-cap pool growth at 64 in collectors and reject >64 upfront', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');

    const brazierStart = tilesSrc.indexOf('function collectRenderSteleBraziers(');
    const brazierEnd = tilesSrc.indexOf('\nfunction ', brazierStart + 1);
    const brazierBody = tilesSrc.slice(brazierStart, brazierEnd);
    expect(brazierBody).toContain('if (poolCursor >= MAX_STELE_BRAZIER_POOL)');
    expect(brazierBody).toContain('lookupPreSnappedCellState(');

    const patrolStart = tilesSrc.indexOf('function collectVisiblePatrolLanterns(');
    const patrolEnd = tilesSrc.indexOf('\nfunction ', patrolStart + 1);
    const patrolBody = tilesSrc.slice(patrolStart, patrolEnd);
    expect(patrolBody).toContain('if (slotIdx >= MAX_PATROL_LANTERN_POOL)');
    expect(patrolBody).toContain('lookupPreSnappedCellState(');

    const sealPatrolStart = tilesSrc.indexOf('function collectSealCourtVisiblePatrolLanterns(');
    const sealPatrolEnd = tilesSrc.indexOf('\nfunction ', sealPatrolStart + 1);
    const sealPatrolBody = tilesSrc.slice(sealPatrolStart, sealPatrolEnd);
    expect(sealPatrolBody).toContain(
      'MAX_PATROL_LANTERN_POOL * SEAL_COURT_VISIBLE_LANTERN_STRIDE',
    );
    expect(sealPatrolBody).toContain('lookupPreSnappedCellState(');

    // Runtime sanity: 64 valid items render cleanly, 65 rejected upfront with 0 lighter ops
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < 10; y += 1) {
      for (let x = 0; x < 10; x += 1) {
        cells.push(makeCell(x, y, { walkable: true, fog: 'visible' }));
      }
    }
    const braziers64: SteleBrazierRenderItem[] = [];
    const lanterns64: PatrolLanternRenderItem[] = [];
    for (let i = 0; i < 64; i += 1) {
      const gx = (i % 8) + 1;
      const gy = Math.floor(i / 8) + 1;
      braziers64.push({ x: gx, y: gy, state: 'lit', lightRadius: 4, turnsRemaining: 3 });
      lanterns64.push({ x: gx, y: gy, lightRadius: 3 });
    }
    const braziers65 = [...braziers64, { x: 9, y: 9, state: 'lit' as const, lightRadius: 4 }];
    const lanterns65 = [...lanterns64, { x: 9, y: 9, lightRadius: 3 }];

    const rB64 = createRecorder({ omitDrawImage: true });
    drawDungeonViewport(
      rB64.ctx,
      { floor: 2, width: 10, height: 10, playerX: Number.NaN, playerY: Number.NaN, cells, steleBraziers: braziers64 },
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    expect(rB64.ops.filter((o) => o.compositeOp === 'lighter').length).toBeGreaterThan(0);

    const rB65 = createRecorder({ omitDrawImage: true });
    drawDungeonViewport(
      rB65.ctx,
      { floor: 2, width: 10, height: 10, playerX: Number.NaN, playerY: Number.NaN, cells, steleBraziers: braziers65 },
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    expect(rB65.ops.filter((o) => o.compositeOp === 'lighter')).toHaveLength(0);

    const rL64 = createRecorder({ omitDrawImage: true });
    drawDungeonViewport(
      rL64.ctx,
      { floor: 3, width: 10, height: 10, playerX: Number.NaN, playerY: Number.NaN, cells, patrolLanterns: lanterns64 },
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    expect(rL64.ops.filter((o) => o.compositeOp === 'lighter').length).toBeGreaterThan(0);

    const rL65 = createRecorder({ omitDrawImage: true });
    drawDungeonViewport(
      rL65.ctx,
      { floor: 3, width: 10, height: 10, playerX: Number.NaN, playerY: Number.NaN, cells, patrolLanterns: lanterns65 },
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    expect(rL65.ops.filter((o) => o.compositeOp === 'lighter')).toHaveLength(0);
  });

  it('2e. [AUD-12A-2][P1] 1e8 sparse steleBraziers/patrolLanterns complete in <20ms with 0 indexed reads, and 2F/3F drawDungeonViewport reads every cell walkable & fog strictly <= 1x (5x -> 1x, 0x on cache hit)', () => {
    // (i) 1e8 sparse steleBraziers & patrolLanterns DoS guard (< 20ms, 0 indexed reads)
    const baseCells: DungeonRenderCell[] = [];
    for (let y = 0; y < 7; y += 1) {
      for (let x = 0; x < 9; x += 1) {
        const isBorder = x === 0 || y === 0 || x === 8 || y === 6;
        baseCells.push(makeCell(x, y, { walkable: !isBorder, fog: 'visible' }));
      }
    }

    let brazierIdxReads = 0;
    const sparseBraziers = new Proxy(new Array<SteleBrazierRenderItem>(1e8), {
      get(target, prop, receiver): unknown {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          brazierIdxReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const recB = createRecorder({ omitDrawImage: true });
    const t0B = performance.now();
    drawDungeonViewport(
      recB.ctx,
      {
        floor: 2,
        width: 9,
        height: 7,
        playerX: 4,
        playerY: 3,
        cells: baseCells,
        steleBraziers: sparseBraziers,
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    const elapsedB = performance.now() - t0B;
    expect(brazierIdxReads, '2e 1e8 sparse steleBraziers incurs 0 indexed reads').toBe(0);
    expect(elapsedB, '2e 1e8 sparse steleBraziers completes in < 20ms').toBeLessThan(20);
    expect(recB.getSaveDepth()).toBe(0);

    let patrolIdxReads = 0;
    const sparsePatrols = new Proxy(new Array<PatrolLanternRenderItem>(1e8), {
      get(target, prop, receiver): unknown {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          patrolIdxReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const recP = createRecorder({ omitDrawImage: true });
    const t0P = performance.now();
    drawDungeonViewport(
      recP.ctx,
      {
        floor: 3,
        width: 9,
        height: 7,
        playerX: 4,
        playerY: 3,
        cells: baseCells,
        patrolLanterns: sparsePatrols,
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    const elapsedP = performance.now() - t0P;
    expect(patrolIdxReads, '2e 1e8 sparse patrolLanterns incurs 0 indexed reads').toBe(0);
    expect(elapsedP, '2e 1e8 sparse patrolLanterns completes in < 20ms').toBeLessThan(20);
    expect(recP.getSaveDepth()).toBe(0);

    // (ii) Full-grid single-read verification (5x -> 1x on F1, 0x on F2 cache hit) across 2F & 3F, direct & cached, validGrid & !validGrid
    for (const floor of [2, 3] as const) {
      for (const useDom of [false, true]) {
        for (const nonGrid of [false, true]) {
          disposeTileCaches();
          if (activeDom !== null) {
            activeDom.restore();
            activeDom = null;
          }
          if (useDom) {
            activeDom = installSpyDom();
          }

          const spies: SpyCellHandle[] = [];
          const cells: DungeonRenderCell[] = [];
          if (nonGrid) {
            const stray = makeSpyCell(-1, -1, { walkable: false, fog: 'hidden' });
            spies.push(stray);
            cells.push(stray.cell);
          }
          for (let y = 0; y < 7; y += 1) {
            for (let x = 0; x < 9; x += 1) {
              const isBorder = x === 0 || y === 0 || x === 8 || y === 6;
              const marker: RoomMarker =
                x === 5 && y === 3 ? 'vault' : x === 2 && y === 2 ? 'exit' : 'none';
              const fog: FogState =
                x === 7 && y === 5 ? 'hidden' : x === 6 && y === 5 ? 'explored' : 'visible';
              const hasLantern = (x === 4 && y === 2) || (x === 4 && y === 0);
              const spy = makeSpyCell(x, y, {
                walkable: !isBorder,
                fog,
                marker,
                hasLantern,
                isCorridor: false,
              });
              spies.push(spy);
              cells.push(spy.cell);
            }
          }

          const view: DungeonRenderView = {
            floor,
            width: 9,
            height: 7,
            playerX: 4,
            playerY: 3,
            cells,
            ...(floor === 2
              ? {
                  steleBraziers: [
                    { x: 3, y: 3, state: 'lit' as const, lightRadius: 6, turnsRemaining: 4 },
                    { x: 6, y: 3, state: 'unlit' as const, lightRadius: 6 },
                  ],
                }
              : {
                  patrolLanterns: [
                    { x: 3, y: 3, lightRadius: 3 },
                    { x: 6, y: 3, lightRadius: 3 },
                  ],
                }),
          };

          const rec = createRecorder({ omitDrawImage: !useDom });
          drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25, {
            skipPlayerToken: true,
          });
          expect(rec.getSaveDepth()).toBe(0);
          let maxWalkF1 = 0;
          let maxMarkerF1 = 0;
          let maxFogF1 = 0;
          for (let i = 0; i < spies.length; i += 1) {
            const s = spies[i];
            if (s !== undefined) {
              if (s.counts.walkable > maxWalkF1) maxWalkF1 = s.counts.walkable;
              if (s.counts.marker > maxMarkerF1) maxMarkerF1 = s.counts.marker;
              if (s.counts.fog > maxFogF1) maxFogF1 = s.counts.fog;
            }
          }
          expect(
            maxWalkF1,
            `2e F${floor} useDom=${String(useDom)} nonGrid=${String(nonGrid)} F1 max cell.walkable reads <= 1 (incl. lantern floor & wall sconce)`,
          ).toBeLessThanOrEqual(1);
          expect(
            maxMarkerF1,
            `2e F${floor} useDom=${String(useDom)} nonGrid=${String(nonGrid)} F1 max cell.marker reads <= 1 (incl. lantern floor & wall sconce)`,
          ).toBeLessThanOrEqual(1);
          expect(
            maxFogF1,
            `2e F${floor} useDom=${String(useDom)} nonGrid=${String(nonGrid)} F1 max cell.fog reads <= 1 (was 5x)`,
          ).toBeLessThanOrEqual(1);

          if (useDom) {
            for (let i = 0; i < spies.length; i += 1) {
              spies[i]?.reset();
            }
            rec.reset();
            drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.55, {
              skipPlayerToken: true,
            });
            expect(rec.getSaveDepth()).toBe(0);
            let maxWalkF2 = 0;
            let maxMarkerF2 = 0;
            let maxFogF2 = 0;
            for (let i = 0; i < spies.length; i += 1) {
              const s = spies[i];
              if (s !== undefined) {
                if (s.counts.walkable > maxWalkF2) maxWalkF2 = s.counts.walkable;
                if (s.counts.marker > maxMarkerF2) maxMarkerF2 = s.counts.marker;
                if (s.counts.fog > maxFogF2) maxFogF2 = s.counts.fog;
              }
            }
            expect(
              maxWalkF2,
              `2e F${floor} nonGrid=${String(nonGrid)} F2 cache-hit max cell.walkable reads === 0`,
            ).toBe(0);
            expect(
              maxMarkerF2,
              `2e F${floor} nonGrid=${String(nonGrid)} F2 cache-hit max cell.marker reads === 0`,
            ).toBe(0);
            expect(
              maxFogF2,
              `2e F${floor} nonGrid=${String(nonGrid)} F2 cache-hit max cell.fog reads === 0`,
            ).toBe(0);
          }
        }
      }
    }
  });
});

// =============================================================================
// 3. [WORLD-AUD-46.4][P1] Optional Getter Isolation (isCorridor / framingMarker /
//    corridorAxis) Across 2F/4F/5F Chamber Framing, 3F Cadence, and packCellState
// =============================================================================

describe('[WORLD-AUD-46.4][P1] Throwing optional getters (isCorridor / framingMarker / corridorAxis) never wipe valid cells', () => {
  function withThrowingOptional(
    base: DungeonRenderCell,
    prop: 'framingMarker' | 'isCorridor' | 'corridorAxis',
  ): DungeonRenderCell {
    const clone: Record<string, unknown> = { ...base };
    Object.defineProperty(clone, prop, {
      enumerable: true,
      configurable: true,
      get(): never {
        throw new Error(`hostile optional getter: ${prop}`);
      },
    });
    return clone as unknown as DungeonRenderCell;
  }

  it('3a. 2F/4F/5F drawSpecialRoomChamberFramingOverlay & packChamberFramingRawNeighborState survive throwing framingMarker/isCorridor/corridorAxis without wiping anchor or target tiles', () => {
    for (const floor of [2, 4, 5] as const) {
      const vaultApron = CHAMBER_FRAMING_PIGMENTS[floor].vault.apron;

      // (i) Target tile with throwing framingMarker / isCorridor / corridorAxis still gets framed!
      for (const prop of ['framingMarker', 'isCorridor', 'corridorAxis'] as const) {
        const anchor = makeCell(3, 3, { walkable: true, fog: 'visible', marker: 'vault' });
        const hostileTarget = withThrowingOptional(
          makeCell(4, 3, { walkable: true, fog: 'visible', marker: 'none' }),
          prop,
        );
        const rec = createRecorder();
        drawSpecialRoomChamberFramingOverlay(
          rec.ctx,
          [anchor, hostileTarget],
          0,
          0,
          48,
          FLOOR_THEMES[floor],
          0.5,
          640,
          480,
        );
        expect(
          rec.ops.filter((o) => o.op === 'fill' && o.style === vaultApron),
          `3a F${floor} target throwing ${prop} must still receive vault apron`,
        ).toHaveLength(1);
      }

      // (ii) Anchor tile (marker: 'vault') with throwing framingMarker in Step 0 AND via neighbor gridCells/cellLookup/allCells still frames adjacent tile!
      const hostileAnchor = withThrowingOptional(
        makeCell(3, 3, { walkable: true, fog: 'visible', marker: 'vault' }),
        'framingMarker',
      );
      const cleanTarget = makeCell(4, 3, { walkable: true, fog: 'visible', marker: 'none' });

      // Standalone (Step 0)
      const recStep0 = createRecorder();
      drawSpecialRoomChamberFramingOverlay(
        recStep0.ctx,
        [hostileAnchor, cleanTarget],
        0,
        0,
        48,
        FLOOR_THEMES[floor],
        0.5,
        640,
        480,
      );
      expect(
        recStep0.ops.filter((o) => o.op === 'fill' && o.style === vaultApron),
        `3a F${floor} Step-0 anchor throwing framingMarker still frames cleanTarget`,
      ).toHaveLength(1);

      // Neighbor lookup (packChamberFramingRawNeighborState via gridCells & allCells)
      const gridCells = new Array<DungeonRenderCell | undefined>(49);
      gridCells[3 * 7 + 3] = hostileAnchor;
      gridCells[3 * 7 + 4] = cleanTarget;
      const recGrid = createRecorder();
      drawSpecialRoomChamberFramingOverlay(
        recGrid.ctx,
        [cleanTarget],
        0,
        0,
        48,
        FLOOR_THEMES[floor],
        0.5,
        640,
        480,
        gridCells,
        7,
        7,
      );
      expect(
        recGrid.ops.filter((o) => o.op === 'fill' && o.style === vaultApron),
        `3a F${floor} gridCells neighbor anchor throwing framingMarker still frames cleanTarget`,
      ).toHaveLength(1);

      const recAll = createRecorder();
      drawSpecialRoomChamberFramingOverlay(
        recAll.ctx,
        [cleanTarget],
        0,
        0,
        48,
        FLOOR_THEMES[floor],
        0.5,
        640,
        480,
        null,
        0,
        0,
        null,
        [hostileAnchor, cleanTarget],
      );
      expect(
        recAll.ops.filter((o) => o.op === 'fill' && o.style === vaultApron),
        `3a F${floor} allCells neighbor anchor throwing framingMarker still frames cleanTarget`,
      ).toHaveLength(1);
    }
  });

  it('3b. 3F drawSealCourtCadenceOverlay, packSealCadenceRawNeighborState, and wall-sconce loops survive throwing framingMarker/isCorridor/corridorAxis without wiping cells or sconces', () => {
    const sanctApron = SEAL_COURT_INLAY_PIGMENTS.sanctuary.apron;

    // (i) Target tile with throwing framingMarker / isCorridor / corridorAxis still receives Sub-Pass 2 inlay!
    for (const prop of ['framingMarker', 'isCorridor', 'corridorAxis'] as const) {
      const anchor = makeCell(3, 3, { walkable: true, fog: 'visible', marker: 'sanctuary' });
      const hostileTarget = withThrowingOptional(
        makeCell(4, 3, { walkable: true, fog: 'visible', marker: 'none' }),
        prop,
      );
      const rec = createRecorder();
      drawSealCourtCadenceOverlay(
        rec.ctx,
        [anchor, hostileTarget],
        0,
        0,
        48,
        FLOOR_THEMES[3],
        0.5,
        undefined,
        undefined,
        640,
        480,
      );
      expect(
        rec.ops.filter((o) => o.op === 'fill' && o.style === sanctApron),
        `3b 3F target throwing ${prop} still receives sanctuary inlay`,
      ).toHaveLength(1);
    }

    // (ii) Anchor tile with throwing framingMarker via Step 0 & neighbor packSealCadenceRawNeighborState
    const hostileAnchor = withThrowingOptional(
      makeCell(3, 3, { walkable: true, fog: 'visible', marker: 'sanctuary' }),
      'framingMarker',
    );
    const cleanTarget = makeCell(4, 3, { walkable: true, fog: 'visible', marker: 'none' });
    const gridCells = new Array<DungeonRenderCell | undefined>(49);
    gridCells[3 * 7 + 3] = hostileAnchor;
    gridCells[3 * 7 + 4] = cleanTarget;

    const recNeighbor = createRecorder();
    drawSealCourtCadenceOverlay(
      recNeighbor.ctx,
      [cleanTarget],
      0,
      0,
      48,
      FLOOR_THEMES[3],
      0.5,
      undefined,
      undefined,
      640,
      480,
      undefined,
      undefined,
      gridCells,
      7,
      7,
    );
    expect(
      recNeighbor.ops.filter((o) => o.op === 'fill' && o.style === sanctApron),
      '3b 3F gridCells neighbor anchor throwing framingMarker still emits sanctuary inlay',
    ).toHaveLength(1);

    // (iii) Wall sconce with throwing framingMarker still projects focal bronze cadence onto South floor tile!
    const southFloor = makeCell(3, 4, {
      walkable: true,
      fog: 'visible',
      marker: 'none',
      isCorridor: false,
    });
    const hostileSconce = withThrowingOptional(
      makeCell(3, 3, { walkable: false, fog: 'visible', marker: 'none', hasLantern: true }),
      'framingMarker',
    );
    const recSconce = createRecorder();
    drawSealCourtCadenceOverlay(
      recSconce.ctx,
      [southFloor],
      0,
      0,
      48,
      FLOOR_THEMES[3],
      0.5,
      undefined,
      undefined,
      640,
      480,
      [hostileSconce],
    );
    expect(
      recSconce.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL),
      '3b 3F wall sconce with throwing framingMarker still projects bronze cadence well onto South tile',
    ).toHaveLength(1);
  });

  it('3c. packCellState isolates throwing optional cell.isCorridor getter', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const packStart = tilesSrc.indexOf('function packCellState(');
    const packEnd = tilesSrc.indexOf('\n}', packStart);
    expect(packStart).toBeGreaterThan(-1);
    const packBody = tilesSrc.slice(packStart, packEnd + 2);
    expect(packBody, 'packCellState uses readSafeCellIsCorridor(cell)').toContain(
      'readSafeCellIsCorridor(cell)',
    );
    expect(packBody, 'packCellState has no naked cell.isCorridor').not.toContain('cell.isCorridor');
  });

  it('3d. [R2][P2-2] 1F plinth throwing isCorridor fails closed in standalone (preserving healthy siblings) while drawDungeonViewport isolates it cleanly', () => {
    // Positive control: clean 1F plinth anchor (3, 3) emits warm amber hearth wash
    const cleanPlinth = makeCell(3, 3, {
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: false,
    });
    const cleanRec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      cleanRec.ctx,
      [cleanPlinth],
      0,
      0,
      48,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      640,
      480,
    );
    const cleanAmberOps = cleanRec.ops.filter(
      (o) => o.op === 'fill' && o.style === COURTYARD_HEARTH_AMBER_WASH,
    );
    expect(cleanAmberOps.length, '3d positive control clean plinth emits amber wash').toBeGreaterThan(0);

    // (i) Standalone drawCourtyardHearthGlowOverlay fails closed on throwing isCorridor (matching readSafeEffectiveOverlayMarkerOrNull
    //     & world-1f-courtyard-hearth-glow.test.ts): skips bad plinth (3,3) with 0 throw & preserves healthy sibling (2,2)!
    const hostilePlinth = withThrowingOptional(cleanPlinth, 'isCorridor');
    const healthySibling = makeCell(2, 2, {
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: true,
    });
    const standaloneRec = createRecorder();
    expect(() =>
      drawCourtyardHearthGlowOverlay(
        standaloneRec.ctx,
        [hostilePlinth, healthySibling],
        0,
        0,
        48,
        FLOOR_THEMES[1],
        0.5,
        undefined,
        undefined,
        640,
        480,
      ),
    ).not.toThrow();
    expect(standaloneRec.getSaveDepth()).toBe(0);
    const standaloneAmberOps = standaloneRec.ops.filter(
      (o) => o.op === 'fill' && o.style === COURTYARD_HEARTH_AMBER_WASH,
    );
    expect(
      standaloneAmberOps,
      '3d standalone throwing isCorridor skips hostile plinth (3,3) while preserving healthy sibling (2,2)',
    ).toHaveLength(1);

    // (ii) drawDungeonViewport isolates throwing optional isCorridor via Pass-1 readSafeCellIsCorridor(cell),
    //      preserving plinth (3,3) cleanly across both direct & cached / validGrid & !validGrid!
    for (const useDom of [false, true]) {
      for (const nonGrid of [false, true]) {
        disposeTileCaches();
        if (activeDom !== null) {
          activeDom.restore();
          activeDom = null;
        }
        if (useDom) {
          activeDom = installSpyDom();
        }
        const cells: DungeonRenderCell[] = nonGrid
          ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
          : [];
        for (let y = 0; y < 7; y += 1) {
          for (let x = 0; x < 9; x += 1) {
            if (x === 3 && y === 3) {
              cells.push(withThrowingOptional(cleanPlinth, 'isCorridor'));
            } else {
              cells.push(makeCell(x, y, { walkable: false, fog: 'visible' }));
            }
          }
        }
        const vpView: DungeonRenderView = {
          floor: 1,
          width: 9,
          height: 7,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells,
        };
        const vpRec = createRecorder({ omitDrawImage: !useDom });
        expect(() =>
          drawDungeonViewport(vpRec.ctx, vpView, VIEWPORT.width, VIEWPORT.height, 0.5, {
            skipPlayerToken: true,
          }),
        ).not.toThrow();
        expect(vpRec.getSaveDepth()).toBe(0);
        expect(
          vpRec.ops.filter((o) => o.op === 'fill' && o.style === COURTYARD_HEARTH_AMBER_WASH).length,
          `3d viewport useDom=${String(useDom)} nonGrid=${String(nonGrid)} preserves 1F plinth despite throwing isCorridor`,
        ).toBeGreaterThan(0);

        if (useDom) {
          vpRec.reset();
          drawDungeonViewport(vpRec.ctx, vpView, VIEWPORT.width, VIEWPORT.height, 0.75, {
            skipPlayerToken: true,
          });
          expect(vpRec.getSaveDepth()).toBe(0);
          expect(
            vpRec.ops.filter((o) => o.op === 'fill' && o.style === COURTYARD_HEARTH_AMBER_WASH).length,
            `3d viewport nonGrid=${String(nonGrid)} F2 cache hit preserves 1F plinth`,
          ).toBeGreaterThan(0);
        }
      }
    }
  });
});

// =============================================================================
// 3R. Commit 207S R2 Red-Team Closures ([P1-1], [P1-2] TOCTOU, [P2-1] State Parity)
// =============================================================================

describe('[Commit 207S R2] 3F boss framing exclusion, Pass 3 light-pool TOCTOU, and 16-bit corridorAxis/framingMarker parity', () => {
  it('R2-1. [P1-1] 3F drawDungeonViewport excludes { marker: "vault", framingMarker: "boss", hasLantern: true } with 0 bronze cadence plinth ops (matching standalone)', () => {
    for (const useDom of [false, true]) {
      for (const nonGrid of [false, true]) {
        disposeTileCaches();
        if (activeDom !== null) {
          activeDom.restore();
          activeDom = null;
        }
        if (useDom) {
          activeDom = installSpyDom();
        }

        const build3FStage = (
          framingMarker: DungeonRenderCell['framingMarker'],
        ): DungeonRenderCell[] => {
          const cells: DungeonRenderCell[] = nonGrid
            ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
            : [];
          for (let y = 0; y < 7; y += 1) {
            for (let x = 0; x < 9; x += 1) {
              if (x === 4 && y === 3) {
                cells.push(
                  makeCell(x, y, {
                    walkable: true,
                    fog: 'visible',
                    marker: 'vault',
                    framingMarker,
                    hasLantern: true,
                    isCorridor: false,
                  }),
                );
              } else {
                cells.push(makeCell(x, y, { walkable: false, fog: 'visible' }));
              }
            }
          }
          return cells;
        };

        const isBronzeCadencePlinthOp = (o: RecordedOp): boolean =>
          (o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL) ||
          (o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET);

        // Positive control: vault + lantern WITHOUT framingMarker: 'boss' emits bronze cadence plinth op
        const posRec = createRecorder({ omitDrawImage: !useDom });
        drawDungeonViewport(
          posRec.ctx,
          {
            floor: 3,
            width: 9,
            height: 7,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells: build3FStage(undefined),
          },
          VIEWPORT.width,
          VIEWPORT.height,
          0.35,
          { skipPlayerToken: true },
        );
        expect(
          posRec.ops.filter(isBronzeCadencePlinthOp).length,
          `R2-1 useDom=${String(useDom)} nonGrid=${String(nonGrid)} positive control emits bronze cadence plinth`,
        ).toBeGreaterThan(0);

        // Standalone reference for { marker: 'vault', framingMarker: 'boss', hasLantern: true } -> 0 plinth ops
        const bossVaultTile = makeCell(4, 3, {
          walkable: true,
          fog: 'visible',
          marker: 'vault',
          framingMarker: 'boss',
          hasLantern: true,
          isCorridor: false,
        });
        const standaloneRec = createRecorder();
        drawSealCourtCadenceOverlay(
          standaloneRec.ctx,
          [bossVaultTile],
          0,
          0,
          48,
          FLOOR_THEMES[3],
          0.35,
          undefined,
          undefined,
          640,
          480,
        );
        expect(
          standaloneRec.ops.filter(isBronzeCadencePlinthOp),
          'R2-1 standalone { marker: "vault", framingMarker: "boss", hasLantern: true } emits 0 bronze cadence plinth ops',
        ).toHaveLength(0);

        // Viewport F1 (and F2 cache hit when DOM enabled) MUST match standalone with 0 bronze cadence plinth ops!
        disposeTileCaches();
        const bossView: DungeonRenderView = {
          floor: 3,
          width: 9,
          height: 7,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells: build3FStage('boss'),
        };
        const vpRec = createRecorder({ omitDrawImage: !useDom });
        drawDungeonViewport(vpRec.ctx, bossView, VIEWPORT.width, VIEWPORT.height, 0.35, {
          skipPlayerToken: true,
        });
        expect(vpRec.getSaveDepth()).toBe(0);
        expect(
          vpRec.ops.filter(isBronzeCadencePlinthOp),
          `R2-1 useDom=${String(useDom)} nonGrid=${String(nonGrid)} F1 viewport emits 0 bronze cadence plinth ops`,
        ).toHaveLength(0);

        if (useDom) {
          vpRec.reset();
          drawDungeonViewport(vpRec.ctx, bossView, VIEWPORT.width, VIEWPORT.height, 0.65, {
            skipPlayerToken: true,
          });
          expect(vpRec.getSaveDepth()).toBe(0);
          expect(
            vpRec.ops.filter(isBronzeCadencePlinthOp),
            `R2-1 nonGrid=${String(nonGrid)} F2 cache-hit viewport emits 0 bronze cadence plinth ops`,
          ).toHaveLength(0);
        }
      }
    }
  });

  it('R2-2. [P1-2] Pass 3 drawLightPoolsForClip TOCTOU: lanternCell.walkable & lanternCell.marker flipping or throwing on Read #2 draws exact Pass-1 snapped light pool with 0 drift & 0 crash', () => {
    for (const useDom of [false, true]) {
      for (const nonGrid of [false, true]) {
        for (const mode of ['flip', 'throw'] as const) {
          disposeTileCaches();
          if (activeDom !== null) {
            activeDom.restore();
            activeDom = null;
          }
          if (useDom) {
            activeDom = installSpyDom();
          }

          const buildCells = (
            sconceCell: DungeonRenderCell,
            floorLanternCell: DungeonRenderCell,
          ): DungeonRenderCell[] => {
            const list: DungeonRenderCell[] = nonGrid
              ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
              : [];
            for (let y = 0; y < 7; y += 1) {
              for (let x = 0; x < 9; x += 1) {
                if (x === 4 && y === 2) {
                  list.push(sconceCell);
                } else if (x === 5 && y === 3) {
                  list.push(floorLanternCell);
                } else {
                  const isBorder = x === 0 || y === 0 || x === 8 || y === 6;
                  list.push(makeCell(x, y, { walkable: !isBorder, fog: 'visible' }));
                }
              }
            }
            return list;
          };

          // Clean reference view (wall sconce at (4,2), marked vault floor lantern at (5,3))
          const cleanView: DungeonRenderView = {
            floor: 2,
            width: 9,
            height: 7,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells: buildCells(
              makeCell(4, 2, { walkable: false, fog: 'visible', marker: 'none', hasLantern: true }),
              makeCell(5, 3, { walkable: true, fog: 'visible', marker: 'vault', hasLantern: true }),
            ),
          };
          const cleanRec = createRecorder({ omitDrawImage: !useDom });
          drawDungeonViewport(cleanRec.ctx, cleanView, VIEWPORT.width, VIEWPORT.height, 0.4, {
            skipPlayerToken: true,
          });
          const expectedLighter = cleanRec.ops.filter((o) => o.compositeOp === 'lighter');
          expect(
            expectedLighter.length,
            `R2-2 clean reference emits lighter pools (useDom=${String(useDom)} nonGrid=${String(nonGrid)})`,
          ).toBeGreaterThanOrEqual(2);

          // Hostile TOCTOU view: walkable & marker flip or throw on Read #2
          disposeTileCaches();
          const hostileSconce = makeSpyCell(4, 2, {
            walkable: false,
            fog: 'visible',
            marker: 'none',
            hasLantern: true,
            ...(mode === 'flip'
              ? { flipOnRead2: { walkable: true, marker: 'vault' } }
              : { throwOnRead2: { walkable: true, marker: true } }),
          });
          const hostileFloorLantern = makeSpyCell(5, 3, {
            walkable: true,
            fog: 'visible',
            marker: 'vault',
            hasLantern: true,
            ...(mode === 'flip'
              ? { flipOnRead2: { walkable: false, marker: 'none' } }
              : { throwOnRead2: { walkable: true, marker: true } }),
          });
          const hostileView: DungeonRenderView = {
            floor: 2,
            width: 9,
            height: 7,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells: buildCells(hostileSconce.cell, hostileFloorLantern.cell),
          };

          const hostileRec = createRecorder({ omitDrawImage: !useDom });
          drawDungeonViewport(hostileRec.ctx, hostileView, VIEWPORT.width, VIEWPORT.height, 0.4, {
            skipPlayerToken: true,
          });
          expect(hostileRec.getSaveDepth()).toBe(0);
          expect(hostileSconce.counts.walkable).toBe(1);
          expect(hostileSconce.counts.marker).toBe(1);
          expect(hostileFloorLantern.counts.walkable).toBe(1);
          expect(hostileFloorLantern.counts.marker).toBe(1);
          expect(
            hostileRec.ops.filter((o) => o.compositeOp === 'lighter'),
            `R2-2 mode=${mode} useDom=${String(useDom)} nonGrid=${String(nonGrid)} F1 Pass 3 lighter pools match clean reference with 0 drift`,
          ).toEqual(expectedLighter);

          if (useDom) {
            hostileSconce.reset();
            hostileFloorLantern.reset();
            hostileRec.reset();
            drawDungeonViewport(hostileRec.ctx, hostileView, VIEWPORT.width, VIEWPORT.height, 0.4, {
              skipPlayerToken: true,
            });
            expect(hostileRec.getSaveDepth()).toBe(0);
            expect(hostileSconce.counts.walkable).toBe(0);
            expect(hostileSconce.counts.marker).toBe(0);
            expect(hostileFloorLantern.counts.walkable).toBe(0);
            expect(hostileFloorLantern.counts.marker).toBe(0);
            expect(
              hostileRec.ops.filter((o) => o.compositeOp === 'lighter'),
              `R2-2 mode=${mode} nonGrid=${String(nonGrid)} F2 cache-hit Pass 3 lighter pools match clean reference`,
            ).toEqual(expectedLighter);
          }
        }
      }
    }
  });

  it('R2-3. [P2-1] 16-bit pre-snapped state preserves corridorAxis & non-framed framingMarker exclusions across 3F cadence/sconces and 2F/4F/5F chamber framing (viewport === standalone)', () => {
    const sanctApron3F = SEAL_COURT_INLAY_PIGMENTS.sanctuary.apron;

    // (a) 3F cadence Sub-Pass 2 inlays + Sub-Pass 1 cadence on corridorAxis: 'horizontal' & framingMarker: 'exit'
    for (const useDom of [false, true]) {
      for (const nonGrid of [false, true]) {
        for (const variant of ['corridorAxis', 'framingExit'] as const) {
          disposeTileCaches();
          if (activeDom !== null) {
            activeDom.restore();
            activeDom = null;
          }
          if (useDom) {
            activeDom = installSpyDom();
          }

          const targetOverrides: Partial<DungeonRenderCell> & { readonly corridorAxis?: string } =
            variant === 'corridorAxis'
              ? { marker: 'none', corridorAxis: 'horizontal' }
              : {
                  marker: 'none',
                  framingMarker: 'exit' as unknown as DungeonRenderCell['framingMarker'],
                  hasLantern: true,
                };

          // 2x2 open chamber: (3,3)=sanctuary anchor, (3,2) & (4,2)=entrance (keeps (4,3) non-corridor & ineligible), (4,3)=target
          const anchorCell = makeCell(3, 3, {
            walkable: true,
            fog: 'visible',
            marker: 'sanctuary',
            isCorridor: false,
          });
          const guardNW = makeCell(3, 2, {
            walkable: true,
            fog: 'visible',
            marker: 'entrance',
            isCorridor: false,
          });
          const guardNE = makeCell(4, 2, {
            walkable: true,
            fog: 'visible',
            marker: 'entrance',
            isCorridor: false,
          });
          const targetCell = makeCell(4, 3, {
            walkable: true,
            fog: 'visible',
            ...targetOverrides,
          });

          const standaloneRec = createRecorder();
          drawSealCourtCadenceOverlay(
            standaloneRec.ctx,
            [anchorCell, guardNW, guardNE, targetCell],
            0,
            0,
            48,
            FLOOR_THEMES[3],
            0.5,
            undefined,
            undefined,
            640,
            480,
          );
          expect(
            standaloneRec.ops.filter((o) => o.op === 'fill' && o.style === sanctApron3F),
            `R2-3a 3F standalone ${variant} excludes target from sanctuary inlay`,
          ).toHaveLength(0);

          const cells: DungeonRenderCell[] = nonGrid
            ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
            : [];
          for (let y = 0; y < 7; y += 1) {
            for (let x = 0; x < 9; x += 1) {
              if (x === 3 && y === 3) {
                cells.push(anchorCell);
              } else if (x === 3 && y === 2) {
                cells.push(guardNW);
              } else if (x === 4 && y === 2) {
                cells.push(guardNE);
              } else if (x === 4 && y === 3) {
                cells.push(targetCell);
              } else {
                cells.push(makeCell(x, y, { walkable: false, fog: 'visible' }));
              }
            }
          }
          const view3F: DungeonRenderView = {
            floor: 3,
            width: 9,
            height: 7,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells,
          };

          const vpRec = createRecorder({ omitDrawImage: !useDom });
          drawDungeonViewport(vpRec.ctx, view3F, VIEWPORT.width, VIEWPORT.height, 0.5, {
            skipPlayerToken: true,
          });
          expect(vpRec.getSaveDepth()).toBe(0);
          expect(
            vpRec.ops.filter((o) => o.op === 'fill' && o.style === sanctApron3F),
            `R2-3a 3F viewport ${variant} useDom=${String(useDom)} nonGrid=${String(nonGrid)} emits 0 sanctuary inlays (matches standalone)`,
          ).toHaveLength(0);

          if (variant === 'framingExit') {
            // Only anchorCell (3,3) gets a bronze cadence well; excluded targetCell (4,3) (with hasLantern:true, framingMarker:'exit') must NOT!
            const standaloneWells = standaloneRec.ops.filter(
              (o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL,
            ).length;
            const vpWells = vpRec.ops.filter(
              (o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL,
            ).length;
            expect(vpWells, `R2-3a 3F framingExit well count matches standalone (${standaloneWells})`).toBe(
              standaloneWells,
            );
          }
        }
      }
    }

    // (b) 3F wall sconce with framingMarker: 'exit' excluded identically in viewport & standalone
    for (const useDom of [false, true]) {
      for (const nonGrid of [false, true]) {
        disposeTileCaches();
        if (activeDom !== null) {
          activeDom.restore();
          activeDom = null;
        }
        if (useDom) {
          activeDom = installSpyDom();
        }

        const buildSconce3F = (
          sconceFraming: DungeonRenderCell['framingMarker'],
        ): DungeonRenderCell[] => {
          const list: DungeonRenderCell[] = nonGrid
            ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
            : [];
          for (let y = 0; y < 7; y += 1) {
            for (let x = 0; x < 9; x += 1) {
              if (x === 4 && y === 2) {
                list.push(
                  makeCell(x, y, {
                    walkable: false,
                    fog: 'visible',
                    marker: 'none',
                    framingMarker: sconceFraming,
                    hasLantern: true,
                  }),
                );
              } else if (x === 4 && y === 3) {
                list.push(
                  makeCell(x, y, {
                    walkable: true,
                    fog: 'visible',
                    marker: 'none',
                    isCorridor: false,
                  }),
                );
              } else {
                list.push(makeCell(x, y, { walkable: false, fog: 'visible' }));
              }
            }
          }
          return list;
        };

        // Positive control: plain wall sconce projects bronze cadence well onto South floor (4,3)
        const posRec = createRecorder({ omitDrawImage: !useDom });
        drawDungeonViewport(
          posRec.ctx,
          {
            floor: 3,
            width: 9,
            height: 7,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells: buildSconce3F(undefined),
          },
          VIEWPORT.width,
          VIEWPORT.height,
          0.5,
          { skipPlayerToken: true },
        );
        expect(
          posRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL).length,
          `R2-3b 3F plain wall sconce positive control projects bronze well`,
        ).toBeGreaterThan(0);

        // Excluded wall sconce with framingMarker: 'exit' -> 0 bronze cadence wells (matches standalone!)
        disposeTileCaches();
        const exitFraming = 'exit' as unknown as DungeonRenderCell['framingMarker'];
        const standaloneRec = createRecorder();
        drawSealCourtCadenceOverlay(
          standaloneRec.ctx,
          [makeCell(4, 3, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false })],
          0,
          0,
          48,
          FLOOR_THEMES[3],
          0.5,
          undefined,
          undefined,
          640,
          480,
          [
            makeCell(4, 2, {
              walkable: false,
              fog: 'visible',
              marker: 'none',
              framingMarker: exitFraming,
              hasLantern: true,
            }),
          ],
        );
        expect(
          standaloneRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL),
        ).toHaveLength(0);

        const vpExitRec = createRecorder({ omitDrawImage: !useDom });
        drawDungeonViewport(
          vpExitRec.ctx,
          {
            floor: 3,
            width: 9,
            height: 7,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells: buildSconce3F(exitFraming),
          },
          VIEWPORT.width,
          VIEWPORT.height,
          0.5,
          { skipPlayerToken: true },
        );
        expect(
          vpExitRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL),
          `R2-3b 3F viewport wall sconce framingMarker:"exit" useDom=${String(useDom)} nonGrid=${String(nonGrid)} emits 0 bronze wells`,
        ).toHaveLength(0);
      }
    }

    // (c) 2F / 4F / 5F chamber framing: corridorAxis: 'horizontal' & non-framed framingMarkers ('exit', 'secret', 'entrance', 'encounter', 'trap')
    for (const floor of [2, 4, 5] as const) {
      const vaultApron = CHAMBER_FRAMING_PIGMENTS[floor].vault.apron;
      for (const nonGrid of [false, true]) {
        const cases: readonly (readonly [
          string,
          Partial<DungeonRenderCell> & { readonly corridorAxis?: string },
        ])[] = [
          ['corridorAxis:horizontal', { marker: 'none', corridorAxis: 'horizontal' }],
          ['corridorAxis:vertical', { marker: 'none', corridorAxis: 'vertical' }],
          [
            'framingMarker:exit',
            { marker: 'none', framingMarker: 'exit' as unknown as DungeonRenderCell['framingMarker'] },
          ],
          [
            'framingMarker:secret',
            { marker: 'none', framingMarker: 'secret' as unknown as DungeonRenderCell['framingMarker'] },
          ],
          [
            'framingMarker:entrance',
            {
              marker: 'none',
              framingMarker: 'entrance' as unknown as DungeonRenderCell['framingMarker'],
            },
          ],
        ];
        for (const [label, targetOverrides] of cases) {
          disposeTileCaches();
          if (activeDom !== null) {
            activeDom.restore();
            activeDom = null;
          }
          activeDom = installSpyDom();

          const anchor = makeCell(3, 3, {
            walkable: true,
            fog: 'visible',
            marker: 'vault',
            isCorridor: false,
          });
          const guardNW = makeCell(3, 2, {
            walkable: true,
            fog: 'visible',
            marker: 'entrance',
            isCorridor: false,
          });
          const guardNE = makeCell(4, 2, {
            walkable: true,
            fog: 'visible',
            marker: 'entrance',
            isCorridor: false,
          });
          const target = makeCell(4, 3, {
            walkable: true,
            fog: 'visible',
            ...targetOverrides,
          });

          const standaloneRec = createRecorder();
          drawSpecialRoomChamberFramingOverlay(
            standaloneRec.ctx,
            [anchor, guardNW, guardNE, target],
            0,
            0,
            48,
            FLOOR_THEMES[floor],
            0.5,
            640,
            480,
          );
          expect(
            standaloneRec.ops.filter((o) => o.op === 'fill' && o.style === vaultApron),
            `R2-3c F${floor} standalone ${label} emits 0 vault aprons`,
          ).toHaveLength(0);

          const cells: DungeonRenderCell[] = nonGrid
            ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
            : [];
          for (let y = 0; y < 7; y += 1) {
            for (let x = 0; x < 9; x += 1) {
              if (x === 3 && y === 3) {
                cells.push(anchor);
              } else if (x === 3 && y === 2) {
                cells.push(guardNW);
              } else if (x === 4 && y === 2) {
                cells.push(guardNE);
              } else if (x === 4 && y === 3) {
                cells.push(target);
              } else {
                cells.push(makeCell(x, y, { walkable: false, fog: 'visible' }));
              }
            }
          }
          const view: DungeonRenderView = {
            floor,
            width: 9,
            height: 7,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells,
          };

          const vpRec = createRecorder();
          drawDungeonViewport(vpRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.5, {
            skipPlayerToken: true,
          });
          expect(vpRec.getSaveDepth()).toBe(0);
          expect(
            vpRec.ops.filter((o) => o.op === 'fill' && o.style === vaultApron),
            `R2-3c F${floor} nonGrid=${String(nonGrid)} F1 viewport ${label} emits 0 vault aprons (matches standalone)`,
          ).toHaveLength(0);

          // Frame 2 cache hit retains identical exclusion
          vpRec.reset();
          drawDungeonViewport(vpRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.75, {
            skipPlayerToken: true,
          });
          expect(
            vpRec.ops.filter((o) => o.op === 'fill' && o.style === vaultApron),
            `R2-3c F${floor} nonGrid=${String(nonGrid)} F2 cache-hit viewport ${label} emits 0 vault aprons`,
          ).toHaveLength(0);
        }

        // Positive control: anchor { marker: 'vault', framingMarker: 'secret' } STILL frames plain target (4,3)
        // AND incremental patch / signature bust cleanly updates when target transitions plain -> corridorAxis:'horizontal'!
        disposeTileCaches();
        if (activeDom !== null) {
          activeDom.restore();
          activeDom = null;
        }
        activeDom = installSpyDom();
        const buildPairView = (targetAxis?: string): DungeonRenderView => {
          const cells: DungeonRenderCell[] = nonGrid
            ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
            : [];
          for (let y = 0; y < 7; y += 1) {
            for (let x = 0; x < 9; x += 1) {
              if (x === 3 && y === 3) {
                cells.push(
                  makeCell(x, y, {
                    walkable: true,
                    fog: 'visible',
                    marker: 'vault',
                    framingMarker: 'secret' as unknown as DungeonRenderCell['framingMarker'],
                    isCorridor: false,
                  }),
                );
              } else if ((x === 3 && y === 2) || (x === 4 && y === 2)) {
                cells.push(
                  makeCell(x, y, {
                    walkable: true,
                    fog: 'visible',
                    marker: 'entrance',
                    isCorridor: false,
                  }),
                );
              } else if (x === 4 && y === 3) {
                cells.push(
                  makeCell(x, y, {
                    walkable: true,
                    fog: 'visible',
                    marker: 'none',
                    ...(targetAxis !== undefined ? { corridorAxis: targetAxis } : {}),
                  }),
                );
              } else {
                cells.push(makeCell(x, y, { walkable: false, fog: 'visible' }));
              }
            }
          }
          return { floor, width: 9, height: 7, playerX: Number.NaN, playerY: Number.NaN, cells };
        };

        const pairRec = createRecorder();
        drawDungeonViewport(pairRec.ctx, buildPairView(undefined), VIEWPORT.width, VIEWPORT.height, 0.5, {
          skipPlayerToken: true,
        });
        expect(
          pairRec.ops.filter((o) => o.op === 'fill' && o.style === vaultApron),
          `R2-3c F${floor} nonGrid=${String(nonGrid)} anchor {marker:"vault",framingMarker:"secret"} falls back to vault and frames plain (4,3)`,
        ).toHaveLength(1);

        pairRec.reset();
        drawDungeonViewport(
          pairRec.ctx,
          buildPairView('horizontal'),
          VIEWPORT.width,
          VIEWPORT.height,
          0.6,
          { skipPlayerToken: true },
        );
        expect(
          pairRec.ops.filter((o) => o.op === 'fill' && o.style === vaultApron),
          `R2-3c F${floor} nonGrid=${String(nonGrid)} toggling target corridorAxis->horizontal busts cache & removes vault apron`,
        ).toHaveLength(0);
      }
    }
  });
});

// =============================================================================
// 4. Commit 207Q R2 Advisory [P2-1] — StaticDungeonCache.cells Reference Check
// =============================================================================

describe('[Commit 207Q R2][P2-1] StaticDungeonCache.cells reference check busts stale cache on same-wrapper swapped cells', () => {
  it('4a. same DungeonRenderView wrapper with swapped cells array (same length) busts cache cleanly on BOTH validGrid and !validGrid', () => {
    activeDom = installSpyDom();

    for (const nonGrid of [false, true]) {
      disposeTileCaches();
      const buildCells = (revealLantern: boolean): DungeonRenderCell[] => {
        const list: DungeonRenderCell[] = nonGrid
          ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
          : [];
        for (let y = 0; y < 7; y += 1) {
          for (let x = 0; x < 9; x += 1) {
            if (x === 4 && y === 3) {
              list.push(
                makeCell(x, y, {
                  walkable: true,
                  fog: revealLantern ? 'visible' : 'hidden',
                  marker: revealLantern ? 'vault' : 'none',
                  hasLantern: revealLantern,
                }),
              );
            } else {
              const isBorder = x === 0 || y === 0 || x === 8 || y === 6;
              list.push(makeCell(x, y, { walkable: !isBorder, fog: 'visible' }));
            }
          }
        }
        return list;
      };

      const mutableView: {
        floor: FloorNumber;
        width: number;
        height: number;
        playerX: number;
        playerY: number;
        cells: readonly DungeonRenderCell[];
      } = {
        floor: 2,
        width: 9,
        height: 7,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: buildCells(false),
      };

      const rec = createRecorder();
      // Frame 1: (4, 3) is hidden with no lantern -> 0 lighter ops
      drawDungeonViewport(rec.ctx, mutableView as DungeonRenderView, VIEWPORT.width, VIEWPORT.height, 0.25, {
        skipPlayerToken: true,
      });
      expect(rec.ops.filter((o) => o.compositeOp === 'lighter')).toHaveLength(0);

      // Swap view.cells on the SAME DungeonRenderView object reference (exact same length!)
      const nextCells = buildCells(true);
      expect(nextCells.length).toBe(mutableView.cells.length);
      mutableView.cells = nextCells;

      const staticCanvas = activeDom.findStaticCanvas(VIEWPORT.width);
      expect(staticCanvas).toBeDefined();
      staticCanvas?.rec.reset();
      rec.reset();

      // Frame 2: MUST bust sameDungeonRef, repaint/patch static canvas, and emit new lighter lantern pool!
      drawDungeonViewport(rec.ctx, mutableView as DungeonRenderView, VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      expect(rec.getSaveDepth()).toBe(0);
      expect(
        staticCanvas?.rec.ops.length ?? 0,
        `4a nonGrid=${String(nonGrid)} swapped view.cells triggers static canvas update`,
      ).toBeGreaterThan(0);
      expect(
        rec.ops.filter((o) => o.compositeOp === 'lighter').length,
        `4a nonGrid=${String(nonGrid)} swapped view.cells emits new lantern lighter pool`,
      ).toBeGreaterThan(0);
    }
  });

  it('4b. same DungeonRenderView wrapper with UNCHANGED cells reference incurs 0 indexed cell reads and 0 static redraws on Frame 2..3', () => {
    activeDom = installSpyDom();
    const rawCells: DungeonRenderCell[] = [];
    for (let y = 0; y < 7; y += 1) {
      for (let x = 0; x < 9; x += 1) {
        const isBorder = x === 0 || y === 0 || x === 8 || y === 6;
        rawCells.push(
          makeCell(x, y, {
            walkable: !isBorder,
            fog: 'visible',
            hasLantern: x === 4 && y === 3,
          }),
        );
      }
    }
    let idxReads = 0;
    const proxiedCells = new Proxy(rawCells, {
      get(target, prop, receiver): unknown {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          idxReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const view: DungeonRenderView = {
      floor: 1,
      width: 9,
      height: 7,
      playerX: 3,
      playerY: 3,
      cells: proxiedCells,
    };

    const rec = createRecorder();
    drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });
    expect(idxReads).toBeGreaterThan(0);
    const staticCanvas = activeDom.findStaticCanvas(VIEWPORT.width);
    expect(staticCanvas).toBeDefined();

    idxReads = 0;
    rec.reset();
    staticCanvas?.rec.reset();
    drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.5, {
      skipPlayerToken: true,
    });
    drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.75, {
      skipPlayerToken: true,
    });
    expect(idxReads, '4b steady-state sameDungeonRef + same cells ref incurs 0 indexed cell reads').toBe(0);
    expect(
      staticCanvas?.rec.ops ?? [],
      '4b steady-state sameDungeonRef + same cells ref incurs 0 static redraws',
    ).toHaveLength(0);

    // releaseTileFloorCache({ preserveCanvasBacking: true }) clears cache.cells cleanly
    releaseTileFloorCache({ preserveCanvasBacking: true });
    idxReads = 0;
    rec.reset();
    drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 1.0, {
      skipPlayerToken: true,
    });
    expect(idxReads, '4b after releaseTileFloorCache({ preserveCanvasBacking: true }), next frame rebuilds').toBeGreaterThan(0);
  });
});

// =============================================================================
// 5. Static Source-Guard & Zero-Allocation Compliance (Commit 207S)
// =============================================================================

describe('[Commit 207S] Static source-guard, zero-allocation & hardening compliance', () => {
  it('5. enforces zero forbidden tokens, zero hot-path allocations, and Commit 207S structural invariants in tiles.ts & this test file', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-45-46-render-hardening.test.ts'),
      'utf8',
    );
    const bareAlpha = '.' + ALPHA_PROP;
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;
    const tsSuppressRe = new RegExp('@ts-' + '(ignore|expect-error)|eslint-' + 'disable');
    const consoleToken = 'con' + 'sole.';

    // Hygiene on this test file
    const testCode = testSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(testSrc).not.toContain(SHADOW_PROP);
    expect(testSrc).not.toContain(bareAlpha);
    expect(testCode).not.toMatch(anyTypeRe);
    expect(testCode).not.toMatch(postfixBangRe);
    expect(testSrc).not.toMatch(tsSuppressRe);
    expect(testCode).not.toContain(consoleToken);

    // Zero forbidden tokens in tiles.ts
    expect(tilesSrc).not.toContain(SHADOW_PROP);
    expect(tilesSrc).not.toMatch(tsSuppressRe);

    // Zero hot-path allocations in tiles.ts
    const patchStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const vpStart = tilesSrc.indexOf('export function drawDungeonViewport(');
    expect(patchStart).toBeGreaterThan(-1);
    expect(vpStart).toBeGreaterThan(patchStart);
    const hotBlock = tilesSrc.slice(patchStart, vpStart);
    expect(hotBlock).not.toMatch(/\bnew\s+(Map|Set|Uint8Array)\b/);

    const nodalStart = tilesSrc.indexOf('function isBellNodalAmbientAnchor(');
    const chamberStart = tilesSrc.indexOf('function isChamberFramingAnchorMarker(');
    const pushBucketsStart = tilesSrc.indexOf('function pushCellToRenderBuckets(');
    expect(nodalStart).toBeGreaterThan(-1);
    expect(chamberStart).toBeGreaterThan(nodalStart);
    expect(pushBucketsStart).toBeGreaterThan(chamberStart);
    const nodalCode = tilesSrc
      .slice(nodalStart, pushBucketsStart)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    expect(nodalCode).not.toContain('{}');
    const chamberCode = tilesSrc
      .slice(chamberStart, pushBucketsStart)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    expect(chamberCode).not.toContain('{}');
    expect(chamberCode).not.toContain('[]');

    // Shared Foundation: lookupPreSnappedCellState exists
    expect(tilesSrc).toContain('function lookupPreSnappedCellState(');

    // Item 1: 1F trustVisibleSnapshot no longer uses inverted `!renderedFromCache`
    const vpBody = tilesSrc.slice(vpStart);
    const hearthCallIdx = vpBody.indexOf('drawCourtyardHearthGlowOverlayInternal(');
    const hearthCallEnd = vpBody.indexOf(');', hearthCallIdx);
    expect(hearthCallIdx).toBeGreaterThan(-1);
    expect(vpBody.slice(hearthCallIdx, hearthCallEnd)).not.toContain('!renderedFromCache');
    const motesCallIdx = vpBody.indexOf('drawCourtyardLanternMotesOverlayInternal(');
    const motesCallEnd = vpBody.indexOf(');', motesCallIdx);
    expect(motesCallIdx).toBeGreaterThan(-1);
    expect(vpBody.slice(motesCallIdx, motesCallEnd)).not.toContain('!renderedFromCache');

    // Item 2: resolveEffectiveSteleBrazierState guards turnsRemaining with Number.isSafeInteger
    const resBrazierStart = tilesSrc.indexOf('function resolveEffectiveSteleBrazierState(');
    const resBrazierEnd = tilesSrc.indexOf('\n}', resBrazierStart);
    expect(tilesSrc.slice(resBrazierStart, resBrazierEnd + 2)).toContain('Number.isSafeInteger(');

    // Item 3: readSafeRawFramingMarker & readSafeCellCorridorAxis exist
    expect(tilesSrc).toContain('function readSafeRawFramingMarker(');
    expect(tilesSrc).toContain('function readSafeCellCorridorAxis(');

    // Item 4: StaticDungeonCache.cells checked in sameDungeonRef & cleared on release
    const cacheIfaceStart = tilesSrc.indexOf('interface StaticDungeonCache {');
    const cacheIfaceEnd = tilesSrc.indexOf('\n}', cacheIfaceStart);
    expect(tilesSrc.slice(cacheIfaceStart, cacheIfaceEnd + 2)).toContain(
      'cells: readonly DungeonRenderCell[];',
    );
    expect(vpBody).toContain('cachedStaticDungeon.cells === cells &&');
    const relStaticStart = tilesSrc.indexOf('function releaseStaticDungeonCache(');
    const relStaticEnd = tilesSrc.indexOf('\n}', relStaticStart);
    expect(tilesSrc.slice(relStaticStart, relStaticEnd + 2)).toContain(
      'cache.cells = EMPTY_RENDER_CELLS;',
    );
    const relFloorStart = tilesSrc.indexOf('export function releaseTileFloorCache(');
    const relFloorEnd = tilesSrc.indexOf('\nexport ', relFloorStart + 1);
    expect(tilesSrc.slice(relFloorStart, relFloorEnd)).toContain(
      'prev.cells = EMPTY_RENDER_CELLS;',
    );
  });
});
