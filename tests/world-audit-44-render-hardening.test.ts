import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import {
  disposeTileCaches,
  drawCorridorDepthPass,
  drawCourtyardHearthGlowOverlay,
  drawDungeonViewport,
  drawSealCourtAmbientOverlay,
  drawSealCourtCadenceOverlay,
  drawStaticDungeonPass,
  drawSteleCloisterMistDriftOverlay,
  releaseTileFloorCache,
  type CorrodeTideRenderState,
  type CourtyardHearthRenderItem,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
  type SteleBrazierRenderItem,
} from '../src/render/tiles';

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';
const TILE_SIZE = TILE_METRICS.size;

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

  const styleStr = (v: unknown): string => (typeof v === 'string' ? v : '<grad>');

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
      return { addColorStop(): void {} } as unknown as CanvasGradient;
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
  overrides: Partial<DungeonRenderCell> = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: true,
    fog: 'visible',
    marker: 'none',
    hasLantern: false,
    ...overrides,
  };
}

function buildDungeonView(opts: {
  readonly floor?: FloorNumber;
  readonly width?: number;
  readonly height?: number;
  readonly playerX?: number;
  readonly playerY?: number;
  readonly cellOverrides?: ReadonlyMap<string, Partial<DungeonRenderCell>>;
  readonly extraCells?: readonly DungeonRenderCell[];
  readonly courtyardHearths?: readonly CourtyardHearthRenderItem[];
  readonly steleBraziers?: readonly SteleBrazierRenderItem[];
  readonly patrolLanterns?: readonly PatrolLanternRenderItem[];
  readonly corrodeTide?: CorrodeTideRenderState;
} = {}): DungeonRenderView {
  const width = opts.width ?? 11;
  const height = opts.height ?? 9;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const patch = opts.cellOverrides?.get(`${x},${y}`);
      cells.push(
        makeCell(x, y, {
          walkable: !isBorder,
          fog: 'visible',
          ...patch,
        }),
      );
    }
  }
  if (opts.extraCells !== undefined) {
    for (let i = 0; i < opts.extraCells.length; i += 1) {
      const c = opts.extraCells[i];
      if (c !== undefined) {
        cells.push(c);
      }
    }
  }
  return {
    floor: opts.floor ?? 1,
    width,
    height,
    playerX: opts.playerX ?? Number.NaN,
    playerY: opts.playerY ?? Number.NaN,
    cells,
    ...(opts.courtyardHearths !== undefined ? { courtyardHearths: opts.courtyardHearths } : {}),
    ...(opts.steleBraziers !== undefined ? { steleBraziers: opts.steleBraziers } : {}),
    ...(opts.patrolLanterns !== undefined ? { patrolLanterns: opts.patrolLanterns } : {}),
    ...(opts.corrodeTide !== undefined ? { corrodeTide: opts.corrodeTide } : {}),
  };
}

function makeThrowingPropHearth(
  base: CourtyardHearthRenderItem,
  throwingProps: readonly string[],
): CourtyardHearthRenderItem {
  const obj: Record<string, unknown> = { ...(base as unknown as Record<string, unknown>) };
  for (const prop of throwingProps) {
    Object.defineProperty(obj, prop, {
      enumerable: true,
      configurable: true,
      get(): never {
        throw new Error(`hostile hearth.${prop}`);
      },
    });
  }
  return obj as unknown as CourtyardHearthRenderItem;
}

let activeDom: SpyDomHandle | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  releaseTileFloorCache();
  disposeTileCaches();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// 1. [WORLD-AUD-44.2][P1] collectRenderCourtyardHearths fail-closed tombstones
//    on throwing turnsRemaining / kindledRadius / emberRadius
// =============================================================================

describe('[WORLD-AUD-44.2][P1] collectRenderCourtyardHearths fail-closed on throwing turnsRemaining/kindledRadius/emberRadius', () => {
  it('1a. throwing turnsRemaining (kindled), kindledRadius (kindled), or emberRadius (embers / expired kindled) renders 0 plinths & 0 lighter ops while preserving non-throwing fallback parity', () => {
    const cleanRec = createRecorder();
    drawDungeonViewport(
      cleanRec.ctx,
      buildDungeonView({ floor: 1, courtyardHearths: [] }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    expect(cleanRec.getSaveDepth()).toBe(0);

    const hostileCases: readonly { readonly label: string; readonly item: CourtyardHearthRenderItem }[] = [
      {
        label: 'kindled with throwing turnsRemaining',
        item: makeThrowingPropHearth({ x: 5, y: 4, state: 'kindled', emberRadius: 2 }, ['turnsRemaining']),
      },
      {
        label: 'kindled with throwing kindledRadius',
        item: makeThrowingPropHearth({ x: 5, y: 4, state: 'kindled', turnsRemaining: 5 }, ['kindledRadius']),
      },
      {
        label: 'embers with throwing emberRadius',
        item: makeThrowingPropHearth({ x: 5, y: 4, state: 'embers' }, ['emberRadius']),
      },
      {
        label: 'expired kindled (turnsRemaining: 0) with throwing emberRadius',
        item: makeThrowingPropHearth({ x: 5, y: 4, state: 'kindled', turnsRemaining: 0 }, ['emberRadius']),
      },
    ];

    for (const tc of hostileCases) {
      disposeTileCaches();
      const rec = createRecorder();
      drawDungeonViewport(
        rec.ctx,
        buildDungeonView({ floor: 1, courtyardHearths: [tc.item] }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.3,
        { skipPlayerToken: true },
      );
      expect(rec.getSaveDepth(), `${tc.label}: saveDepth === 0`).toBe(0);
      expect(
        rec.ops.filter((o) => o.compositeOp === 'lighter'),
        `${tc.label}: emits 0 Pass 3 lighter ops`,
      ).toHaveLength(0);
      expect(
        rec.ops,
        `${tc.label}: matches clean baseline bit-for-bit (0 fabricated Pass 2c plinths)`,
      ).toEqual(cleanRec.ops);
    }

    // Preserve normal non-throwing undefined/invalid fallback parity & unused-prop isolation
    const refKindledDefault = createRecorder();
    drawDungeonViewport(
      refKindledDefault.ctx,
      buildDungeonView({
        floor: 1,
        courtyardHearths: [{ x: 5, y: 4, state: 'kindled', turnsRemaining: 5, kindledRadius: 5 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    const kindledUndefRadius = createRecorder();
    drawDungeonViewport(
      kindledUndefRadius.ctx,
      buildDungeonView({
        floor: 1,
        courtyardHearths: [
          makeThrowingPropHearth({ x: 5, y: 4, state: 'kindled', turnsRemaining: 5 }, ['emberRadius']),
        ],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    expect(kindledUndefRadius.ops).toEqual(refKindledDefault.ops);

    const refEmbersDefault = createRecorder();
    drawDungeonViewport(
      refEmbersDefault.ctx,
      buildDungeonView({
        floor: 1,
        courtyardHearths: [{ x: 5, y: 4, state: 'embers', emberRadius: 2 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    const expiredKindledNonThrow = createRecorder();
    drawDungeonViewport(
      expiredKindledNonThrow.ctx,
      buildDungeonView({
        floor: 1,
        courtyardHearths: [{ x: 5, y: 4, state: 'kindled', turnsRemaining: 0 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    expect(expiredKindledNonThrow.ops).toEqual(refEmbersDefault.ops);
  });

  it('1b. hostile duplicate with throwing turnsRemaining / kindledRadius / emberRadius tombstones earlier valid hearth at (gx, gy) while preserving unrelated siblings', () => {
    const siblingOnlyRec = createRecorder();
    drawDungeonViewport(
      siblingOnlyRec.ctx,
      buildDungeonView({
        floor: 1,
        courtyardHearths: [{ x: 3, y: 4, state: 'dim' }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );

    const tombstones: readonly { readonly label: string; readonly hostile: CourtyardHearthRenderItem }[] = [
      {
        label: 'tombstone via throwing turnsRemaining',
        hostile: makeThrowingPropHearth({ x: 6, y: 4, state: 'kindled', emberRadius: 2 }, ['turnsRemaining']),
      },
      {
        label: 'tombstone via throwing kindledRadius',
        hostile: makeThrowingPropHearth({ x: 6, y: 4, state: 'kindled', turnsRemaining: 6 }, ['kindledRadius']),
      },
      {
        label: 'tombstone via throwing emberRadius on embers',
        hostile: makeThrowingPropHearth({ x: 6, y: 4, state: 'embers' }, ['emberRadius']),
      },
      {
        label: 'tombstone via throwing emberRadius on expired kindled',
        hostile: makeThrowingPropHearth({ x: 6, y: 4, state: 'kindled', turnsRemaining: 0 }, ['emberRadius']),
      },
    ];

    for (const tc of tombstones) {
      disposeTileCaches();
      const rec = createRecorder();
      drawDungeonViewport(
        rec.ctx,
        buildDungeonView({
          floor: 1,
          courtyardHearths: [
            { x: 3, y: 4, state: 'dim' },
            { x: 6, y: 4, state: 'kindled', turnsRemaining: 6, kindledRadius: 5 },
            tc.hostile,
          ],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.3,
        { skipPlayerToken: true },
      );
      expect(rec.getSaveDepth(), `${tc.label}: saveDepth === 0`).toBe(0);
      expect(
        rec.ops.filter((o) => o.compositeOp === 'lighter'),
        `${tc.label}: earlier kindled light pool erased`,
      ).toHaveLength(0);
      expect(
        rec.ops,
        `${tc.label}: tombstones (6,4) completely and matches sibling-only baseline`,
      ).toEqual(siblingOnlyRec.ops);
    }
  });
});

// =============================================================================
// 2. [WORLD-AUD-44.3][P1] Render infinite loop on cells = { length: Infinity }
//    & uncapped non-array length in 2F/3F beacon collectors & readSafeCellListLength
// =============================================================================

describe('[WORLD-AUD-44.3][P1] Array.isArray + upfront single-read cap on dungeon.cells, 2F/3F beacons & readSafeCellListLength', () => {
  it('2a. drawDungeonViewport, computeDungeonStaticSignature, and tryIncrementalStaticPatch reject non-array { length: Infinity }, revoked Proxy, and >1M arrays with 0 indexed reads', () => {
    activeDom = installSpyDom();

    // 1. Direct viewport (cold rebuild): non-array { length: Infinity } (breaker prevents RED deadlock)
    let nonArrInfLenReads = 0;
    let nonArrInfIdxReads = 0;
    const nonArrInfCells: Record<string, unknown> = {};
    Object.defineProperty(nonArrInfCells, 'length', {
      configurable: true,
      enumerable: true,
      get(): number {
        nonArrInfLenReads += 1;
        if (nonArrInfLenReads > 64) {
          throw new Error('INFINITE_LOOP_BREAKER_NON_ARRAY');
        }
        return Number.POSITIVE_INFINITY;
      },
    });
    Object.defineProperty(nonArrInfCells, '0', {
      configurable: true,
      enumerable: true,
      get(): DungeonRenderCell {
        nonArrInfIdxReads += 1;
        return makeCell(1, 1);
      },
    });

    const recNonArr = createRecorder();
    expect(() =>
      drawDungeonViewport(
        recNonArr.ctx,
        {
          floor: 1,
          width: 7,
          height: 5,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells: nonArrInfCells as unknown as readonly DungeonRenderCell[],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.2,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(recNonArr.getSaveDepth()).toBe(0);
    expect(nonArrInfLenReads, 'non-array cells must fail Array.isArray before reading .length').toBe(0);
    expect(nonArrInfIdxReads, 'non-array cells must incur 0 indexed reads').toBe(0);

    // 2. Revoked Proxy as dungeon.cells -> fail-closed with 0 throws
    const revokedCells = Proxy.revocable<DungeonRenderCell[]>([], {});
    revokedCells.revoke();
    const recRevoked = createRecorder();
    expect(() =>
      drawDungeonViewport(
        recRevoked.ctx,
        {
          floor: 1,
          width: 7,
          height: 5,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells: revokedCells.proxy,
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.2,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(recRevoked.getSaveDepth()).toBe(0);

    // 3. Array Proxy with length: Infinity and length: 1_000_001 -> single .length read, 0 indexed reads
    for (const badLen of [Number.POSITIVE_INFINITY, 1_000_001] as const) {
      let proxyLenReads = 0;
      let proxyIdxReads = 0;
      const proxyArr = new Proxy([] as DungeonRenderCell[], {
        get(target, prop, receiver): unknown {
          if (prop === 'length') {
            proxyLenReads += 1;
            if (proxyLenReads > 64) {
              throw new Error(`INFINITE_LOOP_BREAKER_${String(badLen)}`);
            }
            return badLen;
          }
          if (typeof prop === 'string' && /^\d+$/.test(prop)) {
            proxyIdxReads += 1;
            return undefined;
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const recProxy = createRecorder();
      expect(() =>
        drawDungeonViewport(
          recProxy.ctx,
          {
            floor: 1,
            width: 7,
            height: 5,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells: proxyArr,
          },
          VIEWPORT.width,
          VIEWPORT.height,
          0.2,
          { skipPlayerToken: true },
        ),
      ).not.toThrow();
      expect(recProxy.getSaveDepth()).toBe(0);
      expect(proxyLenReads, `cells Proxy(length=${String(badLen)}) reads .length strictly 1x`).toBe(1);
      expect(proxyIdxReads, `cells Proxy(length=${String(badLen)}) incurs 0 indexed reads`).toBe(0);
    }

    // 4. computeDungeonStaticSignature path: warm non-grid cache on Frame 1, pass hostile cells on Frame 2
    disposeTileCaches();
    const warmNonGrid = buildDungeonView({
      floor: 1,
      width: 7,
      height: 5,
      extraCells: [makeCell(-1, -1, { walkable: false, fog: 'hidden' })],
    });
    const recSig = createRecorder();
    drawDungeonViewport(recSig.ctx, warmNonGrid, VIEWPORT.width, VIEWPORT.height, 0.2, {
      skipPlayerToken: true,
    });

    let sigLenReads = 0;
    let sigIdxReads = 0;
    const sigHostileCells: Record<string, unknown> = {};
    Object.defineProperty(sigHostileCells, 'length', {
      configurable: true,
      enumerable: true,
      get(): number {
        sigLenReads += 1;
        if (sigLenReads > 64) {
          throw new Error('SIG_INFINITE_LOOP_BREAKER');
        }
        return Number.POSITIVE_INFINITY;
      },
    });
    Object.defineProperty(sigHostileCells, '0', {
      configurable: true,
      enumerable: true,
      get(): DungeonRenderCell {
        sigIdxReads += 1;
        return makeCell(1, 1);
      },
    });
    expect(() =>
      drawDungeonViewport(
        recSig.ctx,
        { ...warmNonGrid, cells: sigHostileCells as unknown as readonly DungeonRenderCell[] },
        VIEWPORT.width,
        VIEWPORT.height,
        0.3,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(recSig.getSaveDepth()).toBe(0);
    expect(sigLenReads, 'computeDungeonStaticSignature rejects non-array before .length').toBe(0);
    expect(sigIdxReads, 'computeDungeonStaticSignature incurs 0 indexed reads').toBe(0);

    // 5. tryIncrementalStaticPatch path: warm valid-grid cache on Frame 1, pass hostile Proxy(1_000_001) on Frame 2
    disposeTileCaches();
    const warmGrid = buildDungeonView({ floor: 1, width: 7, height: 5 });
    const recPatch = createRecorder();
    drawDungeonViewport(recPatch.ctx, warmGrid, VIEWPORT.width, VIEWPORT.height, 0.2, {
      skipPlayerToken: true,
    });
    let patchLenReads = 0;
    let patchIdxReads = 0;
    const patchHostileProxy = new Proxy([] as DungeonRenderCell[], {
      get(target, prop, receiver): unknown {
        if (prop === 'length') {
          patchLenReads += 1;
          if (patchLenReads > 64) {
            throw new Error('PATCH_INFINITE_LOOP_BREAKER');
          }
          return 1_000_001;
        }
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          patchIdxReads += 1;
          return undefined;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(() =>
      drawDungeonViewport(
        recPatch.ctx,
        { ...warmGrid, cells: patchHostileProxy },
        VIEWPORT.width,
        VIEWPORT.height,
        0.3,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(recPatch.getSaveDepth()).toBe(0);
    expect(patchLenReads, 'tryIncrementalStaticPatch reads cells.length strictly 1x').toBe(1);
    expect(patchIdxReads, 'tryIncrementalStaticPatch incurs 0 indexed reads on >1M cells').toBe(0);
  });

  it('2b. 2F & 3F beacon collectors reject non-array array-likes, revoked Proxies, >64 arrays, and 100M sparse arrays with 0 indexed reads while preserving <=64 valid beacons', () => {
    const clean2F = createRecorder();
    drawDungeonViewport(
      clean2F.ctx,
      buildDungeonView({ floor: 2, width: 11, height: 9 }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );

    const clean3F = createRecorder();
    drawDungeonViewport(
      clean3F.ctx,
      buildDungeonView({ floor: 3, width: 11, height: 9 }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );

    // Non-array { length: 100_000, 0: ... } for steleBraziers (2F viewport + 2F mist overlay) & patrolLanterns (3F viewport + 3F ambient + 3F cadence)
    let brazierArrLikeIdx = 0;
    const brazierArrLike: Record<string, unknown> = { length: 100_000 };
    Object.defineProperty(brazierArrLike, '0', {
      configurable: true,
      enumerable: true,
      get(): SteleBrazierRenderItem {
        brazierArrLikeIdx += 1;
        return { x: 5, y: 4, state: 'lit', turnsRemaining: 5 };
      },
    });
    const rec2fArrLike = createRecorder();
    drawDungeonViewport(
      rec2fArrLike.ctx,
      buildDungeonView({
        floor: 2,
        width: 11,
        height: 9,
        steleBraziers: brazierArrLike as unknown as readonly SteleBrazierRenderItem[],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    expect(rec2fArrLike.getSaveDepth()).toBe(0);
    expect(brazierArrLikeIdx, '2F steleBraziers non-array incurs 0 indexed reads').toBe(0);
    expect(rec2fArrLike.ops).toEqual(clean2F.ops);

    let lanternArrLikeIdx = 0;
    const lanternArrLike: Record<string, unknown> = { length: 100_000 };
    Object.defineProperty(lanternArrLike, '0', {
      configurable: true,
      enumerable: true,
      get(): PatrolLanternRenderItem {
        lanternArrLikeIdx += 1;
        return { x: 5, y: 4, lightRadius: 3 };
      },
    });
    const rec3fArrLike = createRecorder();
    drawDungeonViewport(
      rec3fArrLike.ctx,
      buildDungeonView({
        floor: 3,
        width: 11,
        height: 9,
        patrolLanterns: lanternArrLike as unknown as readonly PatrolLanternRenderItem[],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    expect(rec3fArrLike.getSaveDepth()).toBe(0);
    expect(lanternArrLikeIdx, '3F patrolLanterns non-array incurs 0 indexed reads').toBe(0);
    expect(rec3fArrLike.ops).toEqual(clean3F.ops);

    // Direct 2F mist overlay (isTileDispelledByLitBrazier), 3F ambient (collectSealCourtVisiblePatrolLanterns), 3F cadence
    const visCells = [makeCell(5, 4, { marker: 'vault' }), makeCell(6, 4)];
    const directMistRec = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      directMistRec.ctx,
      visCells,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      0.5,
      undefined,
      undefined,
      640,
      480,
      brazierArrLike as unknown as readonly SteleBrazierRenderItem[],
    );
    expect(directMistRec.getSaveDepth()).toBe(0);
    expect(brazierArrLikeIdx, 'direct 2F mist non-array steleBraziers incurs 0 indexed reads').toBe(0);

    const directSealRec = createRecorder();
    drawSealCourtAmbientOverlay(
      directSealRec.ctx,
      visCells,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      0.5,
      undefined,
      undefined,
      640,
      480,
      lanternArrLike as unknown as readonly PatrolLanternRenderItem[],
    );
    expect(directSealRec.getSaveDepth()).toBe(0);
    expect(lanternArrLikeIdx, 'direct 3F seal ambient non-array patrolLanterns incurs 0 indexed reads').toBe(0);

    const directCadenceRec = createRecorder();
    drawSealCourtCadenceOverlay(
      directCadenceRec.ctx,
      visCells,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      0.5,
      undefined,
      undefined,
      640,
      480,
      undefined,
      lanternArrLike as unknown as readonly PatrolLanternRenderItem[],
    );
    expect(directCadenceRec.getSaveDepth()).toBe(0);
    expect(lanternArrLikeIdx, 'direct 3F cadence non-array patrolLanterns incurs 0 indexed reads').toBe(0);

    // Revoked Proxies on steleBraziers & patrolLanterns
    const revokedBraziers = Proxy.revocable<SteleBrazierRenderItem[]>([], {});
    revokedBraziers.revoke();
    const revokedLanterns = Proxy.revocable<PatrolLanternRenderItem[]>([], {});
    revokedLanterns.revoke();
    const recRev2 = createRecorder();
    expect(() =>
      drawDungeonViewport(
        recRev2.ctx,
        buildDungeonView({ floor: 2, width: 11, height: 9, steleBraziers: revokedBraziers.proxy }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(recRev2.ops).toEqual(clean2F.ops);
    const recRev3 = createRecorder();
    expect(() =>
      drawDungeonViewport(
        recRev3.ctx,
        buildDungeonView({ floor: 3, width: 11, height: 9, patrolLanterns: revokedLanterns.proxy }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(recRev3.ops).toEqual(clean3F.ops);

    // Oversized Array Proxy (length = 65 > 64) -> 0 indexed reads on BOTH 2F and 3F
    let brazier65Idx = 0;
    const brazier65Proxy = new Proxy([] as SteleBrazierRenderItem[], {
      get(target, prop, receiver): unknown {
        if (prop === 'length') return 65;
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          brazier65Idx += 1;
          return { x: 5, y: 4, state: 'lit', turnsRemaining: 5 };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const recBrazier65 = createRecorder();
    drawDungeonViewport(
      recBrazier65.ctx,
      buildDungeonView({ floor: 2, width: 11, height: 9, steleBraziers: brazier65Proxy }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    expect(brazier65Idx, '65-element steleBraziers Proxy rejected upfront with 0 indexed reads').toBe(0);
    expect(recBrazier65.ops).toEqual(clean2F.ops);

    let lantern65Idx = 0;
    const lantern65Proxy = new Proxy([] as PatrolLanternRenderItem[], {
      get(target, prop, receiver): unknown {
        if (prop === 'length') return 65;
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          lantern65Idx += 1;
          return { x: 5, y: 4, lightRadius: 3 };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const recLantern65 = createRecorder();
    drawDungeonViewport(
      recLantern65.ctx,
      buildDungeonView({ floor: 3, width: 11, height: 9, patrolLanterns: lantern65Proxy }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    expect(lantern65Idx, '65-element patrolLanterns Proxy rejected upfront with 0 indexed reads').toBe(0);
    expect(recLantern65.ops).toEqual(clean3F.ops);

    // Real sparse 100_000_000 arrays return immediately in < 50ms
    const hugeSparseBraziers = new Array<SteleBrazierRenderItem>(100_000_000);
    const hugeSparseLanterns = new Array<PatrolLanternRenderItem>(100_000_000);
    const t0 = performance.now();
    const recHuge2 = createRecorder();
    drawDungeonViewport(
      recHuge2.ctx,
      buildDungeonView({ floor: 2, width: 11, height: 9, steleBraziers: hugeSparseBraziers }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    const recHuge3 = createRecorder();
    drawDungeonViewport(
      recHuge3.ctx,
      buildDungeonView({ floor: 3, width: 11, height: 9, patrolLanterns: hugeSparseLanterns }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs, '100M sparse steleBraziers + patrolLanterns must return immediately').toBeLessThan(50);
    expect(recHuge2.ops).toEqual(clean2F.ops);
    expect(recHuge3.ops).toEqual(clean3F.ops);

    // Valid <= 64 boundary still renders cleanly
    const validBraziers64: SteleBrazierRenderItem[] = [];
    for (let i = 0; i < 64; i += 1) {
      validBraziers64.push({ x: 1 + (i % 8), y: 1 + Math.floor(i / 8), state: 'unlit' });
    }
    const recValid64 = createRecorder();
    drawDungeonViewport(
      recValid64.ctx,
      buildDungeonView({ floor: 2, width: 11, height: 10, steleBraziers: validBraziers64 }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    expect(recValid64.getSaveDepth()).toBe(0);
    expect(
      recValid64.ops.filter((o) => o.op === 'fill' && o.style === FLOOR_THEMES[2].palette.accentBright).length,
      '64 valid steleBraziers still render cleanly',
    ).toBeGreaterThan(0);
  });

  it('2c. readSafeCellListLength upfront <= 1_000_000 cap prevents huge-length indexing in standalone cell-list passes', () => {
    let hugeCellIdxReads = 0;
    const hugeCellList = new Proxy([] as DungeonRenderCell[], {
      get(target, prop, receiver): unknown {
        if (prop === 'length') return 1_000_001;
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          hugeCellIdxReads += 1;
          if (hugeCellIdxReads > 32) {
            throw new Error('HUGE_CELL_LIST_LOOP_BREAKER');
          }
          return undefined;
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const recStatic = createRecorder();
    expect(() =>
      drawStaticDungeonPass(recStatic.ctx, hugeCellList, null, 0, 0, null, 0, 0, TILE_SIZE, 1),
    ).not.toThrow();
    expect(recStatic.getSaveDepth()).toBe(0);

    const recDepth = createRecorder();
    expect(() =>
      drawCorridorDepthPass(recDepth.ctx, hugeCellList, null, 0, 0, null, 0, 0, TILE_SIZE, 2),
    ).not.toThrow();
    expect(recDepth.getSaveDepth()).toBe(0);

    const recHearthGlow = createRecorder();
    expect(() =>
      drawCourtyardHearthGlowOverlay(recHearthGlow.ctx, hugeCellList, 0, 0, TILE_SIZE, FLOOR_THEMES[1], 0.5),
    ).not.toThrow();
    expect(recHearthGlow.getSaveDepth()).toBe(0);

    expect(hugeCellIdxReads, 'readSafeCellListLength cap (> 1_000_000) incurs 0 indexed reads').toBe(0);
  });
});

// =============================================================================
// 3. [WORLD-AUD-44.4][P1] drawDungeonViewport single-read try/catch snapshot
//    of dungeon.* & elimination of TOCTOU row-stride FoW leak
// =============================================================================

describe('[WORLD-AUD-44.4][P1] drawDungeonViewport single-read dungeon.* snapshot & TOCTOU row-stride FoW isolation', () => {
  it('3a. survives throwing top-level dungeon getters (width, height, playerX, playerY, floor, cells) and revoked dungeon Proxy with saveDepth === 0', () => {
    const base = buildDungeonView({ floor: 2, width: 9, height: 7, playerX: 4, playerY: 3 });

    for (const prop of ['width', 'height', 'playerX', 'playerY', 'floor', 'cells'] as const) {
      const hostile: Record<string, unknown> = { ...(base as unknown as Record<string, unknown>) };
      Object.defineProperty(hostile, prop, {
        configurable: true,
        enumerable: true,
        get(): never {
          throw new Error(`hostile dungeon.${prop}`);
        },
      });
      const rec = createRecorder();
      expect(
        () =>
          drawDungeonViewport(
            rec.ctx,
            hostile as unknown as DungeonRenderView,
            VIEWPORT.width,
            VIEWPORT.height,
            0.25,
            { skipPlayerToken: true },
          ),
        `throwing dungeon.${prop} must not crash`,
      ).not.toThrow();
      expect(rec.getSaveDepth(), `throwing dungeon.${prop}: saveDepth === 0`).toBe(0);
      expect(rec.nonFiniteCalls, `throwing dungeon.${prop}: 0 non-finite canvas calls`).toEqual([]);
    }

    // Revoked Proxy passed as `dungeon`
    const revocableDungeon = Proxy.revocable(base, {});
    revocableDungeon.revoke();
    const revokedRec = createRecorder();
    expect(() =>
      drawDungeonViewport(
        revokedRec.ctx,
        revocableDungeon.proxy,
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(revokedRec.getSaveDepth()).toBe(0);
    expect(revokedRec.nonFiniteCalls).toEqual([]);
  });

  it('3b. reads dungeon.floor/width/height/playerX/playerY/cells strictly ONCE per drawDungeonViewport call across Floors 1-5 (including static-cache signature & incremental patch)', () => {
    activeDom = installSpyDom();

    const makeSingleReadDungeon = (base: DungeonRenderView): {
      readonly view: DungeonRenderView;
      readonly reads: Record<string, number>;
    } => {
      const reads: Record<string, number> = {
        floor: 0,
        width: 0,
        height: 0,
        playerX: 0,
        playerY: 0,
        cells: 0,
      };
      const proxy = new Proxy(base, {
        get(target, prop, receiver): unknown {
          if (typeof prop === 'string' && prop in reads) {
            const next = (reads[prop] ?? 0) + 1;
            reads[prop] = next;
            if (next >= 2) {
              throw new Error(`TOCTOU dungeon.${prop} read #${next}`);
            }
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      return { view: proxy, reads };
    };

    const floorConfigs: readonly DungeonRenderView[] = [
      buildDungeonView({
        floor: 1,
        width: 9,
        height: 7,
        playerX: 4,
        playerY: 3,
        courtyardHearths: [{ x: 5, y: 3, state: 'kindled', turnsRemaining: 5 }],
      }),
      buildDungeonView({
        floor: 2,
        width: 9,
        height: 7,
        playerX: 4,
        playerY: 3,
        steleBraziers: [{ x: 5, y: 3, state: 'lit', turnsRemaining: 5 }],
      }),
      buildDungeonView({
        floor: 3,
        width: 9,
        height: 7,
        playerX: 4,
        playerY: 3,
        patrolLanterns: [{ x: 5, y: 3, lightRadius: 3 }],
      }),
      buildDungeonView({
        floor: 4,
        width: 9,
        height: 7,
        playerX: 4,
        playerY: 3,
        corrodeTide: {
          phase: 'surge',
          floodedMask: new Array<boolean>(9 * 7).fill(false).map((_, i) => i === 3 * 9 + 5),
        },
      }),
      buildDungeonView({
        floor: 5,
        width: 9,
        height: 7,
        playerX: 4,
        playerY: 3,
        cellOverrides: new Map([['5,3', { marker: 'boss' }]]),
      }),
    ];

    for (const cfg of floorConfigs) {
      disposeTileCaches();
      const rec = createRecorder();
      const wrapped1 = makeSingleReadDungeon(cfg);
      expect(
        () => drawDungeonViewport(rec.ctx, wrapped1.view, VIEWPORT.width, VIEWPORT.height, 0.25),
        `Floor ${cfg.floor} Frame 1: single-read dungeon.* must succeed`,
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(wrapped1.reads.floor, `F${cfg.floor} floor reads`).toBe(1);
      expect(wrapped1.reads.width, `F${cfg.floor} width reads`).toBe(1);
      expect(wrapped1.reads.height, `F${cfg.floor} height reads`).toBe(1);
      expect(wrapped1.reads.playerX, `F${cfg.floor} playerX reads`).toBe(1);
      expect(wrapped1.reads.playerY, `F${cfg.floor} playerY reads`).toBe(1);
      expect(wrapped1.reads.cells, `F${cfg.floor} cells reads`).toBe(1);

      // Frame 2: incremental patch with a brand-new single-read wrapper (same dimensions, mutated tile)
      const wrapped2 = makeSingleReadDungeon({
        ...cfg,
        cells: cfg.cells.map((c) => (c.x === 2 && c.y === 2 ? { ...c, hasLantern: !c.hasLantern } : c)),
      });
      expect(
        () => drawDungeonViewport(rec.ctx, wrapped2.view, VIEWPORT.width, VIEWPORT.height, 0.4),
        `Floor ${cfg.floor} Frame 2 (patch): single-read dungeon.* must succeed`,
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(wrapped2.reads.width, `F${cfg.floor} Frame 2 width reads`).toBe(1);
      expect(wrapped2.reads.height, `F${cfg.floor} Frame 2 height reads`).toBe(1);
      expect(wrapped2.reads.playerX, `F${cfg.floor} Frame 2 playerX reads`).toBe(1);
      expect(wrapped2.reads.playerY, `F${cfg.floor} Frame 2 playerY reads`).toBe(1);
      expect(wrapped2.reads.cells, `F${cfg.floor} Frame 2 cells reads`).toBe(1);
    }
  });

  it('3c. blocks TOCTOU row-stride FoW leak where dungeon.width flips 8 -> 4 so hidden-fog 2F lit brazier & 3F patrol lantern at (2,2) leak 0 flame and 0 lighter light pools', () => {
    const p2 = FLOOR_THEMES[2].palette;
    const overrides = new Map<string, Partial<DungeonRenderCell>>([
      ['2,1', { walkable: true, fog: 'visible' }],
      ['2,2', { walkable: true, fog: 'hidden' }],
    ]);

    // 2F lit brazier at hidden (2,2): index 2*8+2 = 18 (hidden), whereas stride-4 index 2*4+2 = 10 is (2,1) (visible)!
    const base2F = buildDungeonView({
      floor: 2,
      width: 8,
      height: 8,
      cellOverrides: overrides,
    });
    const clean2FRec = createRecorder();
    drawDungeonViewport(clean2FRec.ctx, base2F, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });

    for (const flipAtRead of [2, 6] as const) {
      disposeTileCaches();
      let widthReads2F = 0;
      const toctou2F: DungeonRenderView = {
        ...base2F,
        steleBraziers: [{ x: 2, y: 2, state: 'lit', turnsRemaining: 5, lightRadius: 6 }],
        get width(): number {
          widthReads2F += 1;
          return widthReads2F < flipAtRead ? 8 : 4;
        },
      };
      const leak2FRec = createRecorder();
      drawDungeonViewport(leak2FRec.ctx, toctou2F, VIEWPORT.width, VIEWPORT.height, 0.25, {
        skipPlayerToken: true,
      });
      expect(leak2FRec.getSaveDepth()).toBe(0);
      expect(
        leak2FRec.ops.filter((o) => o.compositeOp === 'lighter'),
        `flipAtRead=${flipAtRead}: hidden 2F lit brazier must leak 0 Pass 3 lighter light pools`,
      ).toHaveLength(0);
      expect(
        leak2FRec.ops.filter((o) => o.style === p2.lanternCoreBright),
        `flipAtRead=${flipAtRead}: hidden 2F lit brazier must leak 0 Pass 2c flame ops`,
      ).toHaveLength(0);
      expect(widthReads2F, `flipAtRead=${flipAtRead}: 2F dungeon.width snapshotted strictly 1x`).toBe(1);
      expect(
        leak2FRec.ops,
        `flipAtRead=${flipAtRead}: 2F TOCTOU width matches clean no-brazier baseline bit-for-bit`,
      ).toEqual(clean2FRec.ops);
    }

    // 3F patrol lantern at hidden (2,2) under same width 8 -> 4 TOCTOU
    disposeTileCaches();
    const base3F = buildDungeonView({
      floor: 3,
      width: 8,
      height: 8,
      cellOverrides: overrides,
    });
    const clean3FRec = createRecorder();
    drawDungeonViewport(clean3FRec.ctx, base3F, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });

    let widthReads3F = 0;
    const toctou3F: DungeonRenderView = {
      ...base3F,
      patrolLanterns: [{ x: 2, y: 2, lightRadius: 3 }],
      get width(): number {
        widthReads3F += 1;
        return widthReads3F === 1 ? 8 : 4;
      },
    };
    const leak3FRec = createRecorder();
    drawDungeonViewport(leak3FRec.ctx, toctou3F, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });
    expect(leak3FRec.getSaveDepth()).toBe(0);
    expect(widthReads3F, '3F dungeon.width snapshotted strictly 1x').toBe(1);
    expect(
      leak3FRec.ops.filter((o) => o.compositeOp === 'lighter'),
      'hidden 3F patrol lantern must leak 0 Pass 3 lighter light pools under width TOCTOU',
    ).toHaveLength(0);
    expect(leak3FRec.ops, '3F TOCTOU width matches clean no-lantern baseline bit-for-bit').toEqual(
      clean3FRec.ops,
    );
  });

  it('3d. cross-frame sameDungeonRef cache hit validates snapshotted gridWidth/gridHeight/cellsLen/snappedCellsLen/playerX/playerY (blocks width 6->4 FoW leak, hostile cells stale blit, throwing/hidden playerX light leak) while keeping 0-cell-read steady-state hit', () => {
    activeDom = installSpyDom();
    const vpW = 960;
    const vpH = 540;
    const p2 = FLOOR_THEMES[2].palette;

    // (a) Cross-frame width: 6 -> 4 (clamped tileSize = 64 on 960x540, identical origin)
    //     Index (4,1) is 1*6+4 = 10 (visible), while hidden (2,2) is 2*6+2 = 14 on stride-6
    //     but collides with index 2*4+2 = 10 (visible!) if stride-6 prevCellStates is read with gridWidth=4.
    const strideOverrides = new Map<string, Partial<DungeonRenderCell>>([
      ['4,1', { walkable: true, fog: 'visible' }],
      ['2,2', { walkable: true, fog: 'hidden' }],
    ]);
    const beaconCases: readonly {
      readonly label: string;
      readonly floor: FloorNumber;
      readonly extra: Partial<DungeonRenderView>;
      readonly checkFlameStyle?: string;
    }[] = [
      {
        label: '2F hidden lit brazier',
        floor: 2,
        extra: { steleBraziers: [{ x: 2, y: 2, state: 'lit', turnsRemaining: 5, lightRadius: 6 }] },
        checkFlameStyle: p2.lanternCoreBright,
      },
      {
        label: '1F hidden kindled hearth',
        floor: 1,
        extra: { courtyardHearths: [{ x: 2, y: 2, state: 'kindled', turnsRemaining: 5, kindledRadius: 5 }] },
      },
      {
        label: '3F hidden patrol lantern',
        floor: 3,
        extra: { patrolLanterns: [{ x: 2, y: 2, lightRadius: 3 }] },
      },
    ];

    for (const bc of beaconCases) {
      disposeTileCaches();
      const baseView = buildDungeonView({
        floor: bc.floor,
        width: 6,
        height: 6,
        cellOverrides: strideOverrides,
      });
      const mutableView = {
        ...baseView,
        ...bc.extra,
      } as {
        floor: FloorNumber;
        width: number;
        height: number;
        playerX: number;
        playerY: number;
        cells: readonly DungeonRenderCell[];
      };

      const rec = createRecorder();
      // Frame 1: width = 6 warms StaticDungeonCache with stride-6 prevCellStates
      drawDungeonViewport(rec.ctx, mutableView as DungeonRenderView, vpW, vpH, 0.2, {
        cameraX: 2,
        cameraY: 2,
        skipPlayerToken: true,
      });
      expect(rec.getSaveDepth(), `${bc.label} F1 saveDepth`).toBe(0);
      expect(
        rec.ops.filter((o) => o.compositeOp === 'lighter'),
        `${bc.label} F1 emits 0 lighter ops`,
      ).toHaveLength(0);

      // Frame 2: flip width 6 -> 4 on the exact same DungeonRenderView reference
      mutableView.width = 4;
      rec.reset();
      drawDungeonViewport(rec.ctx, mutableView as DungeonRenderView, vpW, vpH, 0.35, {
        cameraX: 2,
        cameraY: 2,
        skipPlayerToken: true,
      });
      expect(rec.getSaveDepth(), `${bc.label} F2 saveDepth`).toBe(0);
      expect(rec.nonFiniteCalls, `${bc.label} F2 finite calls`).toEqual([]);
      expect(
        rec.ops.filter((o) => o.compositeOp === 'lighter'),
        `${bc.label} F2 (width 6->4 same ref) leaks 0 lighter ops`,
      ).toHaveLength(0);
      if (bc.checkFlameStyle !== undefined) {
        expect(
          rec.ops.filter((o) => o.style === bc.checkFlameStyle),
          `${bc.label} F2 (width 6->4 same ref) leaks 0 Pass 2c flame ops`,
        ).toHaveLength(0);
      }
    }

    // (b) Cross-frame mutation of view.cells -> throwing / revoked Proxy / { length: Infinity }
    //     must NOT blit stale Frame 1 tiles or emit Pass 2/3 ops.
    disposeTileCaches();
    const emptyBaselineRec = createRecorder();
    drawDungeonViewport(
      emptyBaselineRec.ctx,
      {
        floor: 1,
        width: 6,
        height: 6,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: [],
        courtyardHearths: [{ x: 3, y: 3, state: 'kindled', turnsRemaining: 5, kindledRadius: 5 }],
      },
      vpW,
      vpH,
      0.35,
      { cameraX: 2, cameraY: 2, skipPlayerToken: true },
    );
    expect(emptyBaselineRec.ops.filter((o) => o.compositeOp === 'lighter')).toHaveLength(0);

    const hostileCellsKinds: readonly ('throw' | 'revoked-proxy' | 'infinity-obj')[] = [
      'throw',
      'revoked-proxy',
      'infinity-obj',
    ];
    for (const kind of hostileCellsKinds) {
      disposeTileCaches();
      const baseWithProps = buildDungeonView({
        floor: 1,
        width: 6,
        height: 6,
        cellOverrides: new Map([
          ['2,2', { walkable: true, fog: 'visible', hasLantern: true }],
          ['3,2', { walkable: true, fog: 'visible', marker: 'exit' }],
          ['3,3', { walkable: true, fog: 'visible' }],
        ]),
        courtyardHearths: [{ x: 3, y: 3, state: 'kindled', turnsRemaining: 5, kindledRadius: 5 }],
      });
      const viewObj: Record<string, unknown> = {
        ...(baseWithProps as unknown as Record<string, unknown>),
      };

      const rec = createRecorder();
      drawDungeonViewport(rec.ctx, viewObj as unknown as DungeonRenderView, vpW, vpH, 0.2, {
        cameraX: 2,
        cameraY: 2,
        skipPlayerToken: true,
      });
      expect(
        rec.ops.filter((o) => o.compositeOp === 'lighter').length,
        `cells=${kind} F1 warms active lantern + hearth lighter ops`,
      ).toBeGreaterThanOrEqual(2);
      const staticCanvas = activeDom.findStaticCanvas(vpW);
      expect(staticCanvas, `cells=${kind} F1 created static offscreen canvas`).toBeDefined();
      if (staticCanvas === undefined) {
        continue;
      }

      let infLenReads = 0;
      let infIdxReads = 0;
      if (kind === 'throw') {
        Object.defineProperty(viewObj, 'cells', {
          configurable: true,
          enumerable: true,
          get(): never {
            throw new Error('hostile frame-2 cells');
          },
        });
      } else if (kind === 'revoked-proxy') {
        const rev = Proxy.revocable<DungeonRenderCell[]>([...baseWithProps.cells], {});
        rev.revoke();
        viewObj.cells = rev.proxy;
      } else {
        const infObj: Record<string, unknown> = {};
        Object.defineProperty(infObj, 'length', {
          configurable: true,
          enumerable: true,
          get(): number {
            infLenReads += 1;
            if (infLenReads > 64) {
              throw new Error('FRAME2_INF_CELLS_LOOP_BREAKER');
            }
            return Number.POSITIVE_INFINITY;
          },
        });
        Object.defineProperty(infObj, '0', {
          configurable: true,
          enumerable: true,
          get(): DungeonRenderCell {
            infIdxReads += 1;
            return makeCell(1, 1);
          },
        });
        viewObj.cells = infObj;
      }

      rec.reset();
      staticCanvas.rec.reset();
      expect(
        () =>
          drawDungeonViewport(rec.ctx, viewObj as unknown as DungeonRenderView, vpW, vpH, 0.35, {
            cameraX: 2,
            cameraY: 2,
            skipPlayerToken: true,
          }),
        `cells=${kind} F2 must not throw`,
      ).not.toThrow();
      expect(rec.getSaveDepth(), `cells=${kind} F2 saveDepth`).toBe(0);
      expect(rec.nonFiniteCalls, `cells=${kind} F2 finite calls`).toEqual([]);
      expect(
        rec.ops.filter((o) => o.compositeOp === 'lighter'),
        `cells=${kind} F2 emits 0 stale Pass 3 lighter ops`,
      ).toHaveLength(0);
      expect(
        staticCanvas.rec.ops.filter(
          (o) => o.op === 'fillRect' && o.style === FLOOR_THEMES[1].palette.abyssBg,
        ).length,
        `cells=${kind} F2 clears stale Frame 1 static canvas to abyssBg`,
      ).toBeGreaterThanOrEqual(1);
      expect(
        staticCanvas.rec.ops.filter((o) => o.op === 'stroke' || o.op === 'fill'),
        `cells=${kind} F2 draws 0 stale tiles onto static canvas`,
      ).toHaveLength(0);
      expect(
        rec.ops,
        `cells=${kind} F2 matches empty-cells abyss baseline bit-for-bit (0 Pass 2/3 ops)`,
      ).toEqual(emptyBaselineRec.ops);
      if (kind === 'infinity-obj') {
        expect(infLenReads, 'non-array { length: Infinity } fails Array.isArray before .length').toBe(0);
        expect(infIdxReads, 'non-array { length: Infinity } incurs 0 indexed reads').toBe(0);
      }
    }

    // (c1) Throwing view.playerX on Frame 2 (with finite options.playerRenderX/Y) emits 0 player lighter ops
    {
      disposeTileCaches();
      const basePlayerView = buildDungeonView({
        floor: 1,
        width: 6,
        height: 6,
        playerX: 2,
        playerY: 2,
      });
      const viewObj: Record<string, unknown> = {
        ...(basePlayerView as unknown as Record<string, unknown>),
      };
      const rec = createRecorder();
      drawDungeonViewport(rec.ctx, viewObj as unknown as DungeonRenderView, vpW, vpH, 0.2, {
        cameraX: 2,
        cameraY: 2,
        playerRenderX: 2,
        playerRenderY: 2,
        skipPlayerToken: true,
      });
      expect(
        rec.ops.filter((o) => o.compositeOp === 'lighter').length,
        'c1 F1 visible player emits >= 1 player lighter op',
      ).toBeGreaterThanOrEqual(1);

      Object.defineProperty(viewObj, 'playerX', {
        configurable: true,
        enumerable: true,
        get(): never {
          throw new Error('hostile frame-2 playerX');
        },
      });
      rec.reset();
      expect(() =>
        drawDungeonViewport(rec.ctx, viewObj as unknown as DungeonRenderView, vpW, vpH, 0.35, {
          cameraX: 2,
          cameraY: 2,
          playerRenderX: 2,
          playerRenderY: 2,
          skipPlayerToken: true,
        }),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(
        rec.ops.filter((o) => o.compositeOp === 'lighter'),
        'c1 F2 throwing view.playerX emits 0 player lighter ops even with finite options.playerRenderX/Y',
      ).toHaveLength(0);
    }

    // (c2) Moving view.playerX/playerY onto a hidden tile on Frame 2 emits 0 player lighter ops
    //      on BOTH valid-grid (prevCellStates) and non-grid (nonGridStates) static caches.
    for (const nonGrid of [false, true] as const) {
      disposeTileCaches();
      const baseMoveView = buildDungeonView({
        floor: 1,
        width: 6,
        height: 6,
        playerX: 2,
        playerY: 2,
        cellOverrides: new Map([
          ['2,2', { walkable: true, fog: 'visible' }],
          ['3,2', { walkable: true, fog: 'hidden' }],
        ]),
        ...(nonGrid ? { extraCells: [makeCell(-1, -1, { walkable: false, fog: 'hidden' })] } : {}),
      });
      const mutableMove = { ...baseMoveView } as {
        floor: FloorNumber;
        width: number;
        height: number;
        playerX: number;
        playerY: number;
        cells: readonly DungeonRenderCell[];
      };
      const rec = createRecorder();
      drawDungeonViewport(rec.ctx, mutableMove as DungeonRenderView, vpW, vpH, 0.2, {
        cameraX: 2,
        cameraY: 2,
        skipPlayerToken: true,
      });
      expect(
        rec.ops.filter((o) => o.compositeOp === 'lighter').length,
        `c2 nonGrid=${String(nonGrid)} F1 visible player emits >= 1 player lighter op`,
      ).toBeGreaterThanOrEqual(1);
      const staticCanvas = activeDom.findStaticCanvas(vpW);
      expect(staticCanvas).toBeDefined();

      // Frame 2: move player onto hidden tile (3,2) on the exact same DungeonRenderView ref
      mutableMove.playerX = 3;
      mutableMove.playerY = 2;
      rec.reset();
      staticCanvas?.rec.reset();
      drawDungeonViewport(rec.ctx, mutableMove as DungeonRenderView, vpW, vpH, 0.35, {
        cameraX: 2,
        cameraY: 2,
        skipPlayerToken: true,
      });
      expect(rec.getSaveDepth()).toBe(0);
      expect(
        staticCanvas?.rec.ops ?? [],
        `c2 nonGrid=${String(nonGrid)} F2 still hits O(1) static cache without offscreen redraw`,
      ).toHaveLength(0);
      expect(
        rec.ops.filter((o) => o.compositeOp === 'lighter'),
        `c2 nonGrid=${String(nonGrid)} F2 hidden player emits 0 player lighter ops`,
      ).toHaveLength(0);

      // Frame 3: move player back onto visible tile (2,2) -> player light restores cleanly on same ref
      mutableMove.playerX = 2;
      mutableMove.playerY = 2;
      rec.reset();
      staticCanvas?.rec.reset();
      drawDungeonViewport(rec.ctx, mutableMove as DungeonRenderView, vpW, vpH, 0.5, {
        cameraX: 2,
        cameraY: 2,
        skipPlayerToken: true,
      });
      expect(staticCanvas?.rec.ops ?? []).toHaveLength(0);
      expect(
        rec.ops.filter((o) => o.compositeOp === 'lighter').length,
        `c2 nonGrid=${String(nonGrid)} F3 returning to visible tile restores player lighter op`,
      ).toBeGreaterThanOrEqual(1);
    }

    // (d) Valid steady-state sameDungeonRef cache hit still blits cleanly with 0 indexed cell re-reads
    {
      disposeTileCaches();
      const baseSteady = buildDungeonView({
        floor: 2,
        width: 6,
        height: 6,
        playerX: 2,
        playerY: 2,
        cellOverrides: new Map([['3,2', { walkable: true, fog: 'visible', hasLantern: true }]]),
      });
      let cellIdxReads = 0;
      const proxiedCells = new Proxy(baseSteady.cells, {
        get(target, prop, receiver): unknown {
          if (typeof prop === 'string' && /^\d+$/.test(prop)) {
            cellIdxReads += 1;
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const steadyView: DungeonRenderView = {
        ...baseSteady,
        cells: proxiedCells,
      };
      const rec = createRecorder();
      drawDungeonViewport(rec.ctx, steadyView, vpW, vpH, 0.2, { skipPlayerToken: true });
      expect(cellIdxReads, 'd F1 cold build reads cells').toBeGreaterThan(0);
      const staticCanvas = activeDom.findStaticCanvas(vpW);
      expect(staticCanvas).toBeDefined();
      expect((staticCanvas?.rec.ops.length ?? 0), 'd F1 paints static canvas').toBeGreaterThan(0);

      cellIdxReads = 0;
      rec.reset();
      staticCanvas?.rec.reset();
      drawDungeonViewport(rec.ctx, steadyView, vpW, vpH, 0.4, { skipPlayerToken: true });
      drawDungeonViewport(rec.ctx, steadyView, vpW, vpH, 0.6, { skipPlayerToken: true });
      expect(rec.getSaveDepth()).toBe(0);
      expect(cellIdxReads, 'd F2/F3 steady-state sameDungeonRef incurs 0 indexed cell reads').toBe(0);
      expect(
        staticCanvas?.rec.ops ?? [],
        'd F2/F3 steady-state sameDungeonRef incurs 0 offscreen redraws',
      ).toHaveLength(0);
      expect(
        rec.ops.filter((o) => o.op === 'drawImage').length,
        'd F2/F3 steady-state sameDungeonRef blits cached static canvas cleanly',
      ).toBeGreaterThanOrEqual(2);
    }
  });
});

// =============================================================================
// 4. [WORLD-AUD-45.1][P1] Uncaught crash on non-numeric cell.x / cell.y
//    (Symbol, BigInt, throwing { valueOf, toString }) in drawDungeonViewport
//    & computeDungeonStaticSignature
// =============================================================================

describe('[WORLD-AUD-45.1][P1] Non-numeric cell.x / cell.y (Symbol, BigInt, throwing valueOf/toString) hardening', () => {
  const makeHostileCoordCells = (): readonly DungeonRenderCell[] => {
    const throwingObj = {
      valueOf(): never {
        throw new Error('hostile coord.valueOf');
      },
      toString(): never {
        throw new Error('hostile coord.toString');
      },
    };
    const nullProto = Object.create(null) as Record<string, unknown>;
    return [
      { x: Symbol('x'), y: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 2, y: Symbol('y'), walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: BigInt(3), y: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 3, y: BigInt(2), walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: throwingObj, y: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 2, y: throwingObj, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: nullProto, y: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
    ] as unknown as readonly DungeonRenderCell[];
  };

  it('4a. drawDungeonViewport (both direct non-offscreen & StaticDungeonCache full-rebuild + incremental patch) survives Symbol / BigInt / throwing valueOf/toString cell.x & cell.y and preserves valid siblings', () => {
    const validSibling = makeCell(4, 3, { walkable: true, fog: 'visible', hasLantern: true });
    const hostileCells = makeHostileCoordCells();

    // Direct render without DOM offscreen canvas
    const directRef = createRecorder({ omitDrawImage: true });
    drawDungeonViewport(
      directRef.ctx,
      {
        floor: 1,
        width: 9,
        height: 7,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: [validSibling],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    expect(directRef.ops.filter((o) => o.compositeOp === 'lighter').length).toBeGreaterThanOrEqual(1);

    const directHostile = createRecorder({ omitDrawImage: true });
    expect(() =>
      drawDungeonViewport(
        directHostile.ctx,
        {
          floor: 1,
          width: 9,
          height: 7,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells: [...hostileCells, validSibling],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(directHostile.getSaveDepth()).toBe(0);
    expect(directHostile.nonFiniteCalls).toEqual([]);
    expect(
      directHostile.ops,
      'direct render with hostile non-numeric coords matches clean sibling-only render bit-for-bit',
    ).toEqual(directRef.ops);

    // Offscreen StaticDungeonCache full-rebuild + incremental patch on Frame 2
    activeDom = installSpyDom();
    const offscreenRec = createRecorder();
    expect(() =>
      drawDungeonViewport(
        offscreenRec.ctx,
        {
          floor: 1,
          width: 9,
          height: 7,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells: [...hostileCells, validSibling],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(offscreenRec.getSaveDepth()).toBe(0);
    expect(offscreenRec.ops.filter((o) => o.compositeOp === 'lighter').length).toBeGreaterThanOrEqual(1);

    // Frame 2: incremental patch path with a fresh cell list containing hostile coords
    expect(() =>
      drawDungeonViewport(
        offscreenRec.ctx,
        {
          floor: 1,
          width: 9,
          height: 7,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells: [validSibling, ...hostileCells],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(offscreenRec.getSaveDepth()).toBe(0);
  });

  it('4b. computeDungeonStaticSignature survives Symbol / BigInt / throwing valueOf/toString cell.x & cell.y on non-grid cache hit check', () => {
    activeDom = installSpyDom();
    const validSibling = makeCell(4, 3, { walkable: true, fog: 'visible', hasLantern: true });
    const offGridMarker = makeCell(-1, -1, { walkable: false, fog: 'hidden' });
    const hostileCells = makeHostileCoordCells();

    // Frame 1: warm a non-grid StaticDungeonCache (`hasValidGrid === false`)
    const rec = createRecorder();
    drawDungeonViewport(
      rec.ctx,
      {
        floor: 1,
        width: 9,
        height: 7,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: [offGridMarker, validSibling],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    expect(rec.getSaveDepth()).toBe(0);

    // Frame 2: new DungeonRenderView wrapper with `hasValidGrid === false` -> enters computeDungeonStaticSignature!
    rec.reset();
    expect(() =>
      drawDungeonViewport(
        rec.ctx,
        {
          floor: 1,
          width: 9,
          height: 7,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells: [offGridMarker, ...hostileCells, validSibling],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.nonFiniteCalls).toEqual([]);
    expect(rec.ops.filter((o) => o.compositeOp === 'lighter').length).toBeGreaterThanOrEqual(1);
  });
});

// =============================================================================
// 5. Static Source-Guard & Zero-Allocation Compliance (Commit 207Q)
// =============================================================================

describe('[Commit 207Q] Static source-guard, zero-allocation & single-read structural compliance', () => {
  it('5. enforces zero forbidden tokens, zero hot-path allocations, single-read dungeon.* snapshot, and bounded Array.isArray checks in tiles.ts', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-44-render-hardening.test.ts'),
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

    // Forbidden hot-path allocations in tiles.ts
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

    // Structural single-read guard inside drawDungeonViewport: each top-level dungeon prop read at most once
    const vpBody = tilesSrc
      .slice(vpStart)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    expect((vpBody.match(/\bdungeon\.width\b/g) ?? []).length, 'dungeon.width read once').toBe(1);
    expect((vpBody.match(/\bdungeon\.height\b/g) ?? []).length, 'dungeon.height read once').toBe(1);
    expect((vpBody.match(/\bdungeon\.playerX\b/g) ?? []).length, 'dungeon.playerX read once').toBe(1);
    expect((vpBody.match(/\bdungeon\.playerY\b/g) ?? []).length, 'dungeon.playerY read once').toBe(1);
    expect((vpBody.match(/\bdungeon\.floor\b/g) ?? []).length, 'dungeon.floor read once').toBe(1);
    expect((vpBody.match(/\bdungeon\.cells\b/g) ?? []).length, 'dungeon.cells read once').toBe(1);

    // Structural guard: beacon collectors use bounded Array validation
    for (const fnSig of [
      'function collectVisiblePatrolLanterns(',
      'function collectRenderSteleBraziers(',
      'function isTileDispelledByLitBrazier(',
      'function collectSealCourtVisiblePatrolLanterns(',
    ] as const) {
      const fnStart = tilesSrc.indexOf(fnSig);
      const fnEnd = tilesSrc.indexOf('\n}\n', fnStart + 1);
      expect(fnStart, `${fnSig} exists`).toBeGreaterThan(-1);
      expect(fnEnd).toBeGreaterThan(fnStart);
      const fnBody = tilesSrc.slice(fnStart, fnEnd + 2);
      expect(fnBody, `${fnSig} uses readSafeBoundedArrayLength`).toContain('readSafeBoundedArrayLength(');
    }
  });
});
