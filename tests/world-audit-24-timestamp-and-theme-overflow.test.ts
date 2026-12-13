import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  FLOOR_THEMES,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  type CorridorAxis,
  type FloorNumber,
} from '../src/render/floorThemes';
import {
  disposeTileCaches,
  drawBellGalleryResonanceOverlay,
  drawCorrodeTideOverlay,
  drawCourtyardLanternMotesOverlay,
  drawDungeonTile,
  drawDungeonViewport,
  drawPatrolLanternBeacon,
  drawPlayerToken,
  drawSealCourtAmbientOverlay,
  drawSteleBrazierBeacon,
  drawSteleCloisterMistDriftOverlay,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
  type TileRenderInput,
} from '../src/render/tiles';

const ALPHA_PROP = 'global' + 'Alpha';

interface RecordedFillOp {
  readonly style: string;
  readonly alpha: number;
  readonly compositeOp: string;
}

interface RecordedLightPool {
  readonly kind: 'radial' | 'sprite';
  readonly cx: number;
  readonly cy: number;
  readonly radius: number;
  readonly alpha: number;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly nonFiniteCalls: string[];
  readonly fillOps: RecordedFillOp[];
  readonly lightPools: RecordedLightPool[];
  readonly counts: {
    totalCanvasOps: number;
    fill: number;
    stroke: number;
    fillRect: number;
    drawImage: number;
    radialGrad: number;
  };
  getSaveDepth(): number;
  getMinSaveDepth(): number;
  getAlpha(): number;
}

interface MockOffscreenCanvas {
  width: number;
  height: number;
  readonly handle: RecordingCtxHandle;
  getContext: (kind: string) => CanvasRenderingContext2D | null;
}

interface InstalledSpyDom {
  readonly canvases: readonly MockOffscreenCanvas[];
  readonly restore: () => void;
}

function createHtml5SpecRecordingCtx(): RecordingCtxHandle {
  const nonFiniteCalls: string[] = [];
  const fillOps: RecordedFillOp[] = [];
  const lightPools: RecordedLightPool[] = [];
  const counts = {
    totalCanvasOps: 0,
    fill: 0,
    stroke: 0,
    fillRect: 0,
    drawImage: 0,
    radialGrad: 0,
  };

  let saveDepth = 0;
  let minSaveDepth = 0;
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let activeAlpha = 1;
  let globalCompositeOperation = 'source-over';
  let pathArcs: { readonly x: number; readonly y: number; readonly r: number }[] = [];

  interface Frame {
    readonly fillStyle: unknown;
    readonly strokeStyle: unknown;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly alpha: number;
    readonly globalCompositeOperation: string;
  }
  const stack: Frame[] = [];

  const checkFinite = (label: string, values: readonly number[]): void => {
    for (let i = 0; i < values.length; i += 1) {
      const val = values[i];
      if (val === undefined || !Number.isFinite(val)) {
        nonFiniteCalls.push(`${label}(${values.map((n) => String(n)).join(',')})`);
        return;
      }
    }
  };

  const raw: Record<string, unknown> = {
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
      counts.totalCanvasOps += 1;
      checkFinite('lineWidth', [v]);
      if (Number.isFinite(v) && v > 0) {
        lineWidth = v;
      }
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      globalCompositeOperation = v;
    },
    save(): void {
      counts.totalCanvasOps += 1;
      saveDepth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        alpha: activeAlpha,
        globalCompositeOperation,
      });
    },
    restore(): void {
      counts.totalCanvasOps += 1;
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) {
        minSaveDepth = saveDepth;
      }
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        activeAlpha = prev.alpha;
        globalCompositeOperation = prev.globalCompositeOperation;
      }
    },
    beginPath(): void {
      counts.totalCanvasOps += 1;
      pathArcs = [];
    },
    closePath(): void {
      counts.totalCanvasOps += 1;
    },
    moveTo(x: number, y: number): void {
      counts.totalCanvasOps += 1;
      checkFinite('moveTo', [x, y]);
    },
    lineTo(x: number, y: number): void {
      counts.totalCanvasOps += 1;
      checkFinite('lineTo', [x, y]);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      counts.totalCanvasOps += 1;
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
      counts.totalCanvasOps += 1;
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
    },
    rect(x: number, y: number, w: number, h: number): void {
      counts.totalCanvasOps += 1;
      checkFinite('rect', [x, y, w, h]);
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      counts.totalCanvasOps += 1;
      checkFinite('arc', [x, y, r, startAngle, endAngle]);
      pathArcs.push({ x, y, r });
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      startAngle: number,
      endAngle: number,
    ): void {
      counts.totalCanvasOps += 1;
      checkFinite('ellipse', [x, y, rx, ry, rot, startAngle, endAngle]);
    },
    clip(): void {
      counts.totalCanvasOps += 1;
    },
    setLineDash(segments: readonly number[]): void {
      counts.totalCanvasOps += 1;
      checkFinite('setLineDash', segments);
    },
    translate(x: number, y: number): void {
      counts.totalCanvasOps += 1;
      checkFinite('translate', [x, y]);
    },
    scale(x: number, y: number): void {
      counts.totalCanvasOps += 1;
      checkFinite('scale', [x, y]);
    },
    rotate(angle: number): void {
      counts.totalCanvasOps += 1;
      checkFinite('rotate', [angle]);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      counts.totalCanvasOps += 1;
      checkFinite('fillRect', [x, y, w, h]);
      counts.fillRect += 1;
      fillOps.push({
        style: typeof fillStyle === 'string' ? fillStyle : 'gradient',
        alpha: activeAlpha,
        compositeOp: globalCompositeOperation,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      counts.totalCanvasOps += 1;
      checkFinite('strokeRect', [x, y, w, h]);
      counts.stroke += 1;
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      counts.totalCanvasOps += 1;
      checkFinite('clearRect', [x, y, w, h]);
    },
    fill(): void {
      counts.totalCanvasOps += 1;
      counts.fill += 1;
      const styleStr = typeof fillStyle === 'string' ? fillStyle : 'gradient';
      fillOps.push({
        style: styleStr,
        alpha: activeAlpha,
        compositeOp: globalCompositeOperation,
      });
      for (let i = 0; i < pathArcs.length; i += 1) {
        const a = pathArcs[i];
        if (a !== undefined && globalCompositeOperation === 'lighter') {
          lightPools.push({
            kind: 'radial',
            cx: a.x,
            cy: a.y,
            radius: a.r,
            alpha: activeAlpha,
          });
        }
      }
    },
    stroke(): void {
      counts.totalCanvasOps += 1;
      counts.stroke += 1;
    },
    drawImage(...args: readonly unknown[]): void {
      counts.totalCanvasOps += 1;
      const nums: number[] = [];
      for (let i = 1; i < args.length; i += 1) {
        const arg = args[i];
        if (typeof arg === 'number') {
          nums.push(arg);
        }
      }
      checkFinite('drawImage', nums);
      counts.drawImage += 1;
      if (globalCompositeOperation === 'lighter' && nums.length === 4) {
        const dx = nums[0] ?? 0;
        const dy = nums[1] ?? 0;
        const dw = nums[2] ?? 0;
        const dh = nums[3] ?? 0;
        lightPools.push({
          kind: 'sprite',
          cx: dx + dw * 0.5,
          cy: dy + dh * 0.5,
          radius: dw * 0.5,
          alpha: activeAlpha,
        });
      }
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      counts.totalCanvasOps += 1;
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      return {
        addColorStop(offset: number): void {
          checkFinite('addColorStop', [offset]);
        },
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
      counts.totalCanvasOps += 1;
      checkFinite('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      counts.radialGrad += 1;
      return {
        addColorStop(offset: number): void {
          checkFinite('addColorStop', [offset]);
        },
      } as unknown as CanvasGradient;
    },
  };

  // Emulate HTML5 Canvas2D alpha spec: NaN / Infinity / out-of-range writes are ignored,
  // preserving the previous activeAlpha (e.g. 1.0) while recording the non-finite write.
  Object.defineProperty(raw, ALPHA_PROP, {
    configurable: true,
    enumerable: true,
    get(): number {
      return activeAlpha;
    },
    set(v: number): void {
      counts.totalCanvasOps += 1;
      checkFinite(ALPHA_PROP, [v]);
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1) {
        activeAlpha = v;
      }
    },
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    nonFiniteCalls,
    fillOps,
    lightPools,
    counts,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getAlpha: () => activeAlpha,
  };
}

function installSpyDom(): InstalledSpyDom {
  const prevDoc = (globalThis as { document?: unknown }).document;
  const canvases: MockOffscreenCanvas[] = [];
  (globalThis as { document?: unknown }).document = {
    createElement(tag: string): MockOffscreenCanvas {
      if (tag !== 'canvas') {
        throw new Error(`unexpected tag ${tag}`);
      }
      const handle = createHtml5SpecRecordingCtx();
      const canvas: MockOffscreenCanvas = {
        width: 0,
        height: 0,
        handle,
        getContext(kind: string): CanvasRenderingContext2D | null {
          return kind === '2d' ? handle.ctx : null;
        },
      };
      canvases.push(canvas);
      return canvas;
    },
  };
  return {
    canvases,
    restore(): void {
      if (prevDoc === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = prevDoc;
      }
    },
  };
}

function buildCompactRoomCells(width: number, height: number): DungeonRenderCell[] {
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const isLanternSconce = !isBorder && x === 2 && y === 1;
      const isExit = !isBorder && x === width - 2 && y === height - 2;
      const isBoss = !isBorder && x === 3 && y === 3;
      const isSecretWall = x === 0 && y === 2;
      cells.push({
        x,
        y,
        walkable: !isBorder,
        fog: 'visible',
        marker: isSecretWall ? 'secret' : isExit ? 'exit' : isBoss ? 'boss' : 'none',
        hasLantern: isLanternSconce || (x === 1 && y === 0),
      });
    }
  }
  return cells;
}

function buildDungeonView(overrides: {
  readonly floor: FloorNumber;
  readonly corrodeTide?: CorrodeTideRenderState;
  readonly patrolLanterns?: DungeonRenderView['patrolLanterns'];
  readonly steleBraziers?: DungeonRenderView['steleBraziers'];
}): DungeonRenderView {
  const width = 7;
  const height = 6;
  const cells = buildCompactRoomCells(width, height);
  return {
    floor: overrides.floor,
    width,
    height,
    playerX: 2,
    playerY: 2,
    cells,
    ...(overrides.corrodeTide !== undefined ? { corrodeTide: overrides.corrodeTide } : {}),
    ...(overrides.patrolLanterns !== undefined ? { patrolLanterns: overrides.patrolLanterns } : {}),
    ...(overrides.steleBraziers !== undefined ? { steleBraziers: overrides.steleBraziers } : {}),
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

describe('WORLD-AUD-24: Huge Finite Timestamps & FloorTheme Arithmetic Overflow Guards', () => {
  describe('[WORLD-AUD-24.2][P1] Huge finite timestamp normalization & writeSafeGlobalAlpha fail-closed guard', () => {
    it('1. prevents opaque #3C7E7B alpha=1 slab and non-finite ops in 4F drawCorrodeTideOverlay (warning & surge) at t=±1e308, MAX_VALUE, ±1e13', () => {
      const theme4 = FLOOR_THEMES[4];
      const gridW = 4;
      const gridH = 4;
      const allCells: DungeonRenderCell[] = [];
      const mask: boolean[] = [];
      for (let y = 0; y < gridH; y += 1) {
        for (let x = 0; x < gridW; x += 1) {
          const walkable = x > 0 && y > 0 && x < gridW - 1 && y < gridH - 1;
          allCells.push({
            x,
            y,
            walkable,
            fog: 'visible',
            marker: 'none',
            hasLantern: false,
          });
          mask.push(walkable);
        }
      }

      const hugeTimes = [
        1e308,
        -1e308,
        Number.MAX_VALUE,
        -Number.MAX_VALUE,
        1e13,
        -1e13,
      ] as const;

      for (const phase of ['warning', 'surge', 'calm'] as const) {
        const tide: CorrodeTideRenderState = { phase, floodedMask: mask };
        const refRec = createHtml5SpecRecordingCtx();
        drawCorrodeTideOverlay(refRec.ctx, tide, gridW, gridH, allCells, 64, 64, 48, theme4, 0, allCells);
        expect(refRec.nonFiniteCalls).toEqual([]);
        expect(refRec.counts.fill + refRec.counts.stroke).toBeGreaterThan(0);

        for (const t of hugeTimes) {
          const rec = createHtml5SpecRecordingCtx();
          drawCorrodeTideOverlay(rec.ctx, tide, gridW, gridH, allCells, 64, 64, 48, theme4, t, allCells);

          expect(rec.getSaveDepth(), `phase=${phase} t=${t}: balanced saveDepth`).toBe(0);
          expect(rec.getAlpha(), `phase=${phase} t=${t}: restored alpha`).toBe(1);
          expect(rec.nonFiniteCalls, `phase=${phase} t=${t}: 0 non-finite ops`).toEqual([]);
          expect(rec.counts.fill, `phase=${phase} t=${t}: fill parity with t=0`).toBe(refRec.counts.fill);
          expect(rec.counts.stroke, `phase=${phase} t=${t}: stroke parity with t=0`).toBe(refRec.counts.stroke);

          // Confirm zero opaque solid accentMid (#3C7E7B) alpha=1 slabs in warning or surge
          const solidAccentMidFills = rec.fillOps.filter(
            (op) => op.style === theme4.palette.accentMid && op.alpha > 0.2,
          );
          expect(
            solidAccentMidFills,
            `phase=${phase} t=${t}: accentMid fill must never paint an opaque alpha=1 slab`,
          ).toEqual([]);
        }

        // Exact MAX_SAFE_RENDER_TIME_SEC boundary (±1e12) must remain finite & translucent
        for (const boundaryT of [1e12, -1e12] as const) {
          const bRec = createHtml5SpecRecordingCtx();
          drawCorrodeTideOverlay(bRec.ctx, tide, gridW, gridH, allCells, 64, 64, 48, theme4, boundaryT, allCells);
          expect(bRec.getSaveDepth()).toBe(0);
          expect(bRec.getAlpha()).toBe(1);
          expect(bRec.nonFiniteCalls, `phase=${phase} t=${boundaryT}: 0 non-finite ops`).toEqual([]);
          const opaqueSlabs = bRec.fillOps.filter(
            (op) => op.style === theme4.palette.accentMid && op.alpha > 0.2,
          );
          expect(opaqueSlabs, `phase=${phase} t=${boundaryT}: no opaque slab`).toEqual([]);
        }
      }
    });

    it('2. eliminates all non-finite Canvas2D calls in drawPlayerToken at t=±1e308, MAX_VALUE, ±1e13 (with and without DOM glow sprite)', () => {
      for (const withDom of [false, true] as const) {
        disposeTileCaches();
        if (activeDom !== null) {
          activeDom.restore();
          activeDom = null;
        }
        if (withDom) {
          activeDom = installSpyDom();
        }

        const refRec = createHtml5SpecRecordingCtx();
        drawPlayerToken(refRec.ctx, 124, 124, 48, 0);
        expect(refRec.nonFiniteCalls).toEqual([]);
        expect(refRec.counts.fill).toBeGreaterThan(0);

        for (const t of [1e308, -1e308, Number.MAX_VALUE, 1e13, -1e13] as const) {
          const rec = createHtml5SpecRecordingCtx();
          drawPlayerToken(rec.ctx, 124, 124, 48, t);
          expect(rec.getSaveDepth(), `withDom=${String(withDom)} t=${t}: saveDepth`).toBe(0);
          expect(rec.getAlpha(), `withDom=${String(withDom)} t=${t}: alpha`).toBe(1);
          expect(rec.nonFiniteCalls, `withDom=${String(withDom)} t=${t}: 0 non-finite ops`).toEqual([]);
          expect(rec.counts.fill, `withDom=${String(withDom)} t=${t}: fill parity with t=0`).toBe(refRec.counts.fill);
          expect(rec.counts.stroke, `withDom=${String(withDom)} t=${t}: stroke parity with t=0`).toBe(
            refRec.counts.stroke,
          );
        }
      }
    });

    it('3. eliminates non-finite Canvas2D calls in drawDungeonTile across exit/boss/secret seals and lantern sconces at t=±1e308, ±1e13', () => {
      const animatedTiles: readonly TileRenderInput[] = [
        { floor: 1, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'exit', hasLantern: false },
        { floor: 3, gridX: 3, gridY: 3, walkable: true, fog: 'visible', marker: 'boss', hasLantern: false },
        { floor: 2, gridX: 0, gridY: 2, walkable: false, fog: 'visible', marker: 'secret', hasLantern: false },
        { floor: 1, gridX: 1, gridY: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
        { floor: 4, gridX: 2, gridY: 0, walkable: false, fog: 'visible', marker: 'secret', hasLantern: true },
      ];

      for (const tile of animatedTiles) {
        const refRec = createHtml5SpecRecordingCtx();
        drawDungeonTile(refRec.ctx, tile, 96, 96, 48, 0);
        expect(refRec.nonFiniteCalls).toEqual([]);
        expect(refRec.counts.fill + refRec.counts.fillRect + refRec.counts.stroke).toBeGreaterThan(0);

        for (const t of [1e308, -1e308, Number.MAX_VALUE, 1e13, -1e13] as const) {
          const rec = createHtml5SpecRecordingCtx();
          drawDungeonTile(rec.ctx, tile, 96, 96, 48, t);
          expect(rec.getSaveDepth(), `marker=${tile.marker} lantern=${String(tile.hasLantern)} t=${t}`).toBe(0);
          expect(rec.getAlpha()).toBe(1);
          expect(
            rec.nonFiniteCalls,
            `drawDungeonTile(F${tile.floor}, ${tile.marker}, lantern=${String(tile.hasLantern)}, t=${t})`,
          ).toEqual([]);
          expect(rec.counts.fill).toBe(refRec.counts.fill);
          expect(rec.counts.stroke).toBe(refRec.counts.stroke);
        }
      }
    });

    it('4. keeps drawDungeonViewport Pass 3 lantern light pools, 2F stele braziers, 3F patrol lanterns, and 4F corrode tide intact with 0 non-finite ops at t=1e308', () => {
      // 4a. 1F viewport with visible lanterns + player: Pass 3 lightPools must NOT drop to 0 at t=1e308
      const f1View = buildDungeonView({ floor: 1 });
      const f1Ref = createHtml5SpecRecordingCtx();
      drawDungeonViewport(f1Ref.ctx, f1View, 640, 480, 0);
      expect(f1Ref.nonFiniteCalls).toEqual([]);
      expect(f1Ref.lightPools.length, '1F t=0 must render >= 4 lighter pools (lanterns + player across walkable & wall)').toBeGreaterThanOrEqual(4);

      for (const t of [1e308, -1e308, 1e13] as const) {
        const rec = createHtml5SpecRecordingCtx();
        drawDungeonViewport(rec.ctx, f1View, 640, 480, t);
        expect(rec.getSaveDepth(), `1F viewport t=${t}: saveDepth`).toBe(0);
        expect(rec.getAlpha(), `1F viewport t=${t}: alpha`).toBe(1);
        expect(rec.nonFiniteCalls, `1F viewport t=${t}: 0 non-finite ops`).toEqual([]);
        expect(
          rec.lightPools.length,
          `1F viewport t=${t}: Pass 3 lighterPools must stay lit (parity with t=0)`,
        ).toBe(f1Ref.lightPools.length);
      }

      // 4b. 2F viewport with lit & unlit stele braziers: braziers + light pools must NOT vanish at t=1e308
      const f2NoBraziers = buildDungeonView({ floor: 2 });
      const f2WithBraziers = buildDungeonView({
        floor: 2,
        steleBraziers: [
          { x: 3, y: 2, state: 'lit', lightRadius: 5, turnsRemaining: 4 },
          { x: 4, y: 2, state: 'unlit', lightRadius: 5 },
        ],
      });
      const f2BaseRec = createHtml5SpecRecordingCtx();
      drawDungeonViewport(f2BaseRec.ctx, f2NoBraziers, 640, 480, 0);
      const f2RefRec = createHtml5SpecRecordingCtx();
      drawDungeonViewport(f2RefRec.ctx, f2WithBraziers, 640, 480, 0);
      expect(f2RefRec.counts.fill).toBeGreaterThan(f2BaseRec.counts.fill);
      expect(f2RefRec.lightPools.length).toBeGreaterThan(f2BaseRec.lightPools.length);

      const f2HugeRec = createHtml5SpecRecordingCtx();
      drawDungeonViewport(f2HugeRec.ctx, f2WithBraziers, 640, 480, 1e308);
      expect(f2HugeRec.getSaveDepth()).toBe(0);
      expect(f2HugeRec.nonFiniteCalls).toEqual([]);
      expect(f2HugeRec.counts.fill, '2F braziers must stay visible at t=1e308').toBe(f2RefRec.counts.fill);
      expect(f2HugeRec.lightPools.length, '2F lit brazier light pools must stay lit at t=1e308').toBe(
        f2RefRec.lightPools.length,
      );

      // 4c. 3F viewport with patrol lantern beacons: beacons + light pools must NOT vanish at t=1e308
      const f3NoPatrol = buildDungeonView({ floor: 3 });
      const f3WithPatrol = buildDungeonView({
        floor: 3,
        patrolLanterns: [{ x: 4, y: 2, lightRadius: 3 }],
      });
      const f3BaseRec = createHtml5SpecRecordingCtx();
      drawDungeonViewport(f3BaseRec.ctx, f3NoPatrol, 640, 480, 0);
      const f3RefRec = createHtml5SpecRecordingCtx();
      drawDungeonViewport(f3RefRec.ctx, f3WithPatrol, 640, 480, 0);
      expect(f3RefRec.counts.fill).toBeGreaterThan(f3BaseRec.counts.fill);
      expect(f3RefRec.lightPools.length).toBeGreaterThan(f3BaseRec.lightPools.length);

      const f3HugeRec = createHtml5SpecRecordingCtx();
      drawDungeonViewport(f3HugeRec.ctx, f3WithPatrol, 640, 480, 1e308);
      expect(f3HugeRec.getSaveDepth()).toBe(0);
      expect(f3HugeRec.nonFiniteCalls).toEqual([]);
      expect(f3HugeRec.counts.fill, '3F patrol lantern beacons must stay visible at t=1e308').toBe(
        f3RefRec.counts.fill,
      );
      expect(f3HugeRec.lightPools.length, '3F patrol lantern light pools must stay lit at t=1e308').toBe(
        f3RefRec.lightPools.length,
      );

      // 4d. 4F viewport with corrode tide surge & warning at t=1e308: zero opaque accentMid slabs, zero non-finite ops
      const theme4 = FLOOR_THEMES[4];
      const f4Base = buildDungeonView({ floor: 4 });
      const floodMask = f4Base.cells.map((c) => c.walkable);
      for (const phase of ['warning', 'surge'] as const) {
        const f4View = buildDungeonView({
          floor: 4,
          corrodeTide: { phase, floodedMask: floodMask },
        });
        const f4HugeRec = createHtml5SpecRecordingCtx();
        drawDungeonViewport(f4HugeRec.ctx, f4View, 640, 480, 1e308);
        expect(f4HugeRec.getSaveDepth(), `4F viewport ${phase} saveDepth`).toBe(0);
        expect(f4HugeRec.nonFiniteCalls, `4F viewport ${phase} 0 non-finite ops`).toEqual([]);
        expect(f4HugeRec.lightPools.length, `4F viewport ${phase} Pass 3 pools preserved`).toBeGreaterThanOrEqual(4);
        const opaqueSlabs = f4HugeRec.fillOps.filter(
          (op) => op.style === theme4.palette.accentMid && op.alpha > 0.2,
        );
        expect(opaqueSlabs, `4F viewport ${phase} must not paint opaque accentMid slab`).toEqual([]);
      }
    });

    it('5. routes all 5 floor ambient overlays through normalizeTime so ±1e308 & ±1e13 match t=0 instead of vanishing or emitting NaN', () => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 1; y <= 4; y += 1) {
        for (let x = 1; x <= 5; x += 1) {
          cells.push({
            x,
            y,
            walkable: true,
            fog: 'visible',
            marker: x === 3 && y === 2 ? 'boss' : x === 2 && y === 2 ? 'sanctuary' : 'none',
            hasLantern: x === 2 && y === 2,
          });
        }
      }
      const hugeTimes = [1e308, -1e308, 1e13, -1e13] as const;

      const overlays: readonly {
        readonly name: string;
        readonly draw: (ctx: CanvasRenderingContext2D, t: number) => void;
      }[] = [
        {
          name: '1F drawCourtyardLanternMotesOverlay',
          draw: (ctx, t) =>
            drawCourtyardLanternMotesOverlay(ctx, cells, 40, 40, 48, FLOOR_THEMES[1], t, 3, 3, 640, 480, cells),
        },
        {
          name: '2F drawSteleCloisterMistDriftOverlay',
          draw: (ctx, t) =>
            drawSteleCloisterMistDriftOverlay(ctx, cells, 40, 40, 48, FLOOR_THEMES[2], t, 3, 3, 640, 480, [
              { x: 2, y: 2, state: 'unlit', lightRadius: 5 },
            ]),
        },
        {
          name: '3F drawSealCourtAmbientOverlay',
          draw: (ctx, t) =>
            drawSealCourtAmbientOverlay(ctx, cells, 40, 40, 48, FLOOR_THEMES[3], t, 3, 3, 640, 480, [
              { x: 2, y: 2, lightRadius: 3 },
            ]),
        },
        {
          name: '4F drawCorrodeTideOverlay(surge)',
          draw: (ctx, t) =>
            drawCorrodeTideOverlay(
              ctx,
              { phase: 'surge', floodedMask: new Array<boolean>(36).fill(true) },
              6,
              6,
              cells,
              40,
              40,
              48,
              FLOOR_THEMES[4],
              t,
              cells,
            ),
        },
        {
          name: '5F drawBellGalleryResonanceOverlay',
          draw: (ctx, t) =>
            drawBellGalleryResonanceOverlay(ctx, cells, 40, 40, 48, FLOOR_THEMES[5], t, 3, 3, 640, 480),
        },
      ];

      for (const ov of overlays) {
        const refRec = createHtml5SpecRecordingCtx();
        ov.draw(refRec.ctx, 0);
        expect(refRec.nonFiniteCalls, `${ov.name} t=0 nonFinite`).toEqual([]);
        expect(
          refRec.counts.fill + refRec.counts.stroke,
          `${ov.name} t=0 must actively paint`,
        ).toBeGreaterThan(0);

        for (const t of hugeTimes) {
          const rec = createHtml5SpecRecordingCtx();
          ov.draw(rec.ctx, t);
          expect(rec.getSaveDepth(), `${ov.name} t=${t}: saveDepth`).toBe(0);
          expect(rec.getAlpha(), `${ov.name} t=${t}: alpha`).toBe(1);
          expect(rec.nonFiniteCalls, `${ov.name} t=${t}: 0 non-finite ops`).toEqual([]);
          expect(
            rec.counts.fill + rec.counts.stroke,
            `${ov.name} t=${t}: must match t=0 and not vanish`,
          ).toBe(refRec.counts.fill + refRec.counts.stroke);
        }

        // Exact boundary ±1e12 must emit 0 non-finite ops
        for (const bt of [1e12, -1e12] as const) {
          const bRec = createHtml5SpecRecordingCtx();
          ov.draw(bRec.ctx, bt);
          expect(bRec.getSaveDepth(), `${ov.name} t=${bt}: saveDepth`).toBe(0);
          expect(bRec.getAlpha(), `${ov.name} t=${bt}: alpha`).toBe(1);
          expect(bRec.nonFiniteCalls, `${ov.name} t=${bt}: 0 non-finite ops`).toEqual([]);
        }
      }
    });

    it('6. preserves direct drawPatrolLanternBeacon & drawSteleBrazierBeacon fail-closed behavior on non-finite and overflowing timestamps', () => {
      for (const badT of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1e308, -1e308] as const) {
        const patrolRec = createHtml5SpecRecordingCtx();
        drawPatrolLanternBeacon(patrolRec.ctx, 100, 100, 48, FLOOR_THEMES[3], badT, 0, 1);
        expect(patrolRec.getSaveDepth()).toBe(0);
        expect(patrolRec.nonFiniteCalls).toEqual([]);
        expect(patrolRec.counts.totalCanvasOps).toBe(0);

        const brazierRec = createHtml5SpecRecordingCtx();
        drawSteleBrazierBeacon(brazierRec.ctx, 100, 100, 48, FLOOR_THEMES[2], 'lit', badT, 0, 'visible', 1);
        expect(brazierRec.getSaveDepth()).toBe(0);
        expect(brazierRec.nonFiniteCalls).toEqual([]);
        expect(brazierRec.counts.totalCanvasOps).toBe(0);
      }
    });
  });

  describe('[WORLD-AUD-24.3][P2] src/render/floorThemes.ts finite overflow guards', () => {
    const allFloors: readonly FloorNumber[] = [1, 2, 3, 4, 5];
    const allAxes: readonly CorridorAxis[] = ['none', 'horizontal', 'vertical'];

    it('7. drawThemedFloorSurface early-returns with 0 Canvas2D calls and 0 non-finite args across all 5 floors x 3 corridor axes under finite overflow inputs', () => {
      const overflowCases: readonly { readonly label: string; readonly x: number; readonly y: number; readonly size: number }[] = [
        { label: 'x=1e308, size=1e308', x: 1e308, y: 0, size: 1e308 },
        { label: 'y=1e308, size=1e308', x: 0, y: 1e308, size: 1e308 },
        { label: 'x=MAX_VALUE, y=MAX_VALUE, size=1e307', x: Number.MAX_VALUE, y: Number.MAX_VALUE, size: 1e307 },
        { label: 'x=1e308, size=48 (midpoint x0+x1 overflow)', x: 1e308, y: 0, size: 48 },
        { label: 'y=1e308, size=48 (midpoint y0+y1 overflow)', x: 0, y: 1e308, size: 48 },
        { label: 'x=-1e308, y=-1e308, size=1e308', x: -1e308, y: -1e308, size: 1e308 },
        { label: 'x=6e307, y=6e307, size=6e307 ((x+size)*2 overflow)', x: 6e307, y: 6e307, size: 6e307 },
        { label: 'size=1e308 (size*2 overflow)', x: 0, y: 0, size: 1e308 },
        { label: 'size=MAX_VALUE', x: 0, y: 0, size: Number.MAX_VALUE },
      ];

      for (const floor of allFloors) {
        const theme = FLOOR_THEMES[floor];
        for (const axis of allAxes) {
          for (const c of overflowCases) {
            const rec = createHtml5SpecRecordingCtx();
            expect(
              () => drawThemedFloorSurface(rec.ctx, theme, 2, 3, c.x, c.y, c.size, axis),
              `F${floor} axis=${axis} ${c.label}`,
            ).not.toThrow();
            expect(rec.getSaveDepth(), `F${floor} axis=${axis} ${c.label}: saveDepth`).toBe(0);
            expect(rec.nonFiniteCalls, `F${floor} axis=${axis} ${c.label}: 0 non-finite ops`).toEqual([]);
            expect(rec.counts.totalCanvasOps, `F${floor} axis=${axis} ${c.label}: 0 Canvas2D calls`).toBe(0);
          }

          // Baseline sanity: normal coordinates still paint cleanly
          const okRec = createHtml5SpecRecordingCtx();
          drawThemedFloorSurface(okRec.ctx, theme, 2, 3, 96, 96, 48, axis);
          expect(okRec.getSaveDepth()).toBe(0);
          expect(okRec.nonFiniteCalls).toEqual([]);
          expect(okRec.counts.fillRect + okRec.counts.fill + okRec.counts.stroke).toBeGreaterThan(0);
        }
      }
    });

    it('8. drawThemedWallCapRelief early-returns with 0 Canvas2D calls and 0 non-finite args across all 5 floors x variants 0/1 under finite coordinate & scale=1.79e308 overflow inputs', () => {
      const overflowCases: readonly {
        readonly label: string;
        readonly x: number;
        readonly y: number;
        readonly size: number;
        readonly capH: number;
        readonly scale: number;
      }[] = [
        { label: 'scale=1.79e308 (lineWidth=Infinity)', x: 0, y: 0, size: 48, capH: 16, scale: 1.79e308 },
        { label: 'scale=MAX_VALUE', x: 0, y: 0, size: 48, capH: 16, scale: Number.MAX_VALUE },
        { label: 'x=1e308, size=1e308', x: 1e308, y: 0, size: 1e308, capH: 16, scale: 1 },
        { label: 'y=1e308, capH=1e308', x: 0, y: 1e308, size: 48, capH: 1e308, scale: 1 },
        { label: 'x=1e308, y=1e308, size=48, capH=16 (midY overflow)', x: 1e308, y: 1e308, size: 48, capH: 16, scale: 1 },
        { label: 'x=8e307, y=8e307, scale=1e308 (x+size+scale overflow)', x: 8e307, y: 8e307, size: 48, capH: 16, scale: 1e308 },
        { label: 'x=6e307, y=6e307, size=6e307, capH=6e307, scale=6e307', x: 6e307, y: 6e307, size: 6e307, capH: 6e307, scale: 6e307 },
        { label: 'x=-MAX_VALUE, y=-MAX_VALUE', x: -Number.MAX_VALUE, y: -Number.MAX_VALUE, size: 48, capH: 16, scale: 1 },
      ];

      for (const floor of allFloors) {
        const theme = FLOOR_THEMES[floor];
        for (const variant of [0, 1] as const) {
          for (const c of overflowCases) {
            const rec = createHtml5SpecRecordingCtx();
            expect(
              () => drawThemedWallCapRelief(rec.ctx, theme, c.x, c.y, c.size, c.capH, c.scale, variant),
              `F${floor} v=${variant} ${c.label}`,
            ).not.toThrow();
            expect(rec.getSaveDepth(), `F${floor} v=${variant} ${c.label}: saveDepth`).toBe(0);
            expect(rec.nonFiniteCalls, `F${floor} v=${variant} ${c.label}: 0 non-finite ops`).toEqual([]);
            expect(rec.counts.totalCanvasOps, `F${floor} v=${variant} ${c.label}: 0 Canvas2D calls`).toBe(0);
          }

          // Baseline sanity: normal coordinates still paint cleanly
          const okRec = createHtml5SpecRecordingCtx();
          drawThemedWallCapRelief(okRec.ctx, theme, 16, 16, 48, 32, 1, variant);
          expect(okRec.getSaveDepth()).toBe(0);
          expect(okRec.nonFiniteCalls).toEqual([]);
          expect(okRec.counts.fill + okRec.counts.stroke).toBeGreaterThan(0);
        }
      }
    });
  });

  describe('Static source hygiene & fail-closed alpha guard verification', () => {
    it('9. verifies writeSafeGlobalAlpha fail-closed clamp and zero redline violations in tiles.ts & floorThemes.ts', () => {
      const tilesSource = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
      const themesSource = readFileSync(resolve(process.cwd(), 'src/render/floorThemes.ts'), 'utf8');
      const bannedBlur = 'shadow' + 'Blur';
      const bannedTsIgnore = '@ts-' + 'ignore';
      const bannedTsExpect = '@ts-' + 'expect-error';
      const bannedEslintDisable = 'eslint-' + 'disable';

      // Verify writeSafeGlobalAlpha explicitly guards Number.isFinite(alpha) and clamps to [0, 1] with 0 fallback
      const wStart = tilesSource.indexOf('function writeSafeGlobalAlpha(');
      expect(wStart).toBeGreaterThan(-1);
      const wEnd = tilesSource.indexOf('\n}\n', wStart + 1);
      const wBody = tilesSource.slice(wStart, wEnd > wStart ? wEnd + 2 : tilesSource.length);
      expect(wBody, 'writeSafeGlobalAlpha must guard Number.isFinite(rawAlpha) and fail-closed to 0').toMatch(
        /Number\.isFinite\(\w+\)/,
      );
      expect(wBody, 'writeSafeGlobalAlpha must clamp to [0, 1]').toMatch(
        /Math\.max\(0,\s*Math\.min\(1,\s*\w+\)\)/,
      );

      for (const [label, src] of [
        ['src/render/tiles.ts', tilesSource],
        ['src/render/floorThemes.ts', themesSource],
      ] as const) {
        expect(src.includes(bannedBlur), `${label}: zero banned blur token`).toBe(false);
        expect(src.includes(bannedTsIgnore), `${label}: zero ts ignore directive`).toBe(false);
        expect(src.includes(bannedTsExpect), `${label}: zero ts expect directive`).toBe(false);
        expect(src.includes(bannedEslintDisable), `${label}: zero linter suppression directive`).toBe(false);

        const codeOnly = src
          .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
          .replace(/\/\/[^\n]*/g, '');
        const postfixAssertionPattern = new RegExp('[A-Za-z0-9_)\\]]' + '!(?!=)', 'g');
        expect(codeOnly.match(/:\s*any\b|\bas\s+any\b/g) ?? [], `${label}: zero any`).toEqual([]);
        expect(codeOnly.match(postfixAssertionPattern) ?? [], `${label}: zero postfix !`).toEqual([]);
      }
    });
  });
});
