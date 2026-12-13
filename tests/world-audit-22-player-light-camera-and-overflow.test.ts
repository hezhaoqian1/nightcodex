import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE } from '../src/render/palette';
import {
  disposeTileCaches,
  drawCorridorDepthPass,
  drawCorrodeTideOverlay,
  drawDungeonTile,
  drawDungeonViewport,
  drawFloorCoupledSealPedestal,
  drawPatrolLanternBeacon,
  drawPlayerToken,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
  type TileRenderInput,
} from '../src/render/tiles';

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

interface RecordedLightPool {
  readonly kind: 'radial' | 'sprite';
  readonly cx: number;
  readonly cy: number;
  readonly radius: number;
  readonly alpha: number;
}

interface RecordedTokenTranslate {
  readonly x: number;
  readonly y: number;
}

interface RecordedFillArc {
  readonly style: string;
  readonly compositeOp: string;
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly alpha: number;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly nonFiniteCalls: string[];
  readonly lightPools: RecordedLightPool[];
  readonly translates: RecordedTokenTranslate[];
  readonly fillArcs: RecordedFillArc[];
  readonly counts: {
    fill: number;
    stroke: number;
    fillRect: number;
    drawImage: number;
    radialGrad: number;
  };
  getSaveDepth(): number;
  getMinSaveDepth(): number;
  getAlpha(): number;
  reset(): void;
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

function createRecordingCtx(): RecordingCtxHandle {
  const nonFiniteCalls: string[] = [];
  const lightPools: RecordedLightPool[] = [];
  const translates: RecordedTokenTranslate[] = [];
  const fillArcs: RecordedFillArc[] = [];
  const counts = {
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
  let globalAlpha = 1;
  let globalCompositeOperation = 'source-over';
  let pathArcs: RecordedArc[] = [];

  interface Frame {
    readonly fillStyle: unknown;
    readonly strokeStyle: unknown;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly globalAlpha: number;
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
      checkFinite('lineWidth', [v]);
      lineWidth = v;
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
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      globalAlpha = v;
    },
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      globalCompositeOperation = v;
    },
    save(): void {
      saveDepth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        globalAlpha,
        globalCompositeOperation,
      });
    },
    restore(): void {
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
        globalAlpha = prev.globalAlpha;
        globalCompositeOperation = prev.globalCompositeOperation;
      }
    },
    beginPath(): void {
      pathArcs = [];
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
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
      checkFinite('ellipse', [x, y, rx, ry, rot, startAngle, endAngle]);
    },
    clip(): void {},
    setLineDash(segments: readonly number[]): void {
      checkFinite('setLineDash', segments);
    },
    translate(x: number, y: number): void {
      checkFinite('translate', [x, y]);
      translates.push({ x, y });
    },
    scale(x: number, y: number): void {
      checkFinite('scale', [x, y]);
    },
    rotate(angle: number): void {
      checkFinite('rotate', [angle]);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      counts.fillRect += 1;
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
    },
    fill(): void {
      counts.fill += 1;
      const styleStr = typeof fillStyle === 'string' ? fillStyle : 'gradient';
      for (let i = 0; i < pathArcs.length; i += 1) {
        const a = pathArcs[i];
        if (a !== undefined) {
          fillArcs.push({
            style: styleStr,
            compositeOp: globalCompositeOperation,
            x: a.x,
            y: a.y,
            r: a.r,
            alpha: globalAlpha,
          });
          if (globalCompositeOperation === 'lighter') {
            lightPools.push({
              kind: 'radial',
              cx: a.x,
              cy: a.y,
              radius: a.r,
              alpha: globalAlpha,
            });
          }
        }
      }
    },
    stroke(): void {
      counts.stroke += 1;
    },
    drawImage(...args: readonly unknown[]): void {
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
          alpha: globalAlpha,
        });
      }
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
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
      checkFinite('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      counts.radialGrad += 1;
      return {
        addColorStop(offset: number): void {
          checkFinite('addColorStop', [offset]);
        },
      } as unknown as CanvasGradient;
    },
  };

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    nonFiniteCalls,
    lightPools,
    translates,
    fillArcs,
    counts,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getAlpha: () => globalAlpha,
    reset(): void {
      nonFiniteCalls.length = 0;
      lightPools.length = 0;
      translates.length = 0;
      fillArcs.length = 0;
      counts.fill = 0;
      counts.stroke = 0;
      counts.fillRect = 0;
      counts.drawImage = 0;
      counts.radialGrad = 0;
    },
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
      const handle = createRecordingCtx();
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

function buildDecoupledCameraDungeon(overrides?: {
  readonly floor?: FloorNumber;
  readonly playerX?: number;
  readonly playerY?: number;
  readonly patrolLanterns?: DungeonRenderView['patrolLanterns'];
}): DungeonRenderView {
  // 17 x 10 at 1280 x 720 => rawTileSize = floor(min(1280*0.72/17, 720*0.76/10)) = floor(min(54.21, 54.72)) = 54.
  const width = 17;
  const height = 10;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      // Place an interior visible wall pillar at (7, 2) where cameraX: 7, cameraY: 2 points!
      const isCameraWall = x === 7 && y === 2;
      cells.push({
        x,
        y,
        walkable: !isBorder && !isCameraWall,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      });
    }
  }
  return {
    floor: overrides?.floor ?? 1,
    width,
    height,
    playerX: overrides?.playerX ?? 2,
    playerY: overrides?.playerY ?? 2,
    cells,
    ...(overrides?.patrolLanterns !== undefined ? { patrolLanterns: overrides.patrolLanterns } : {}),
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

describe('WORLD-AUD-22: decoupled player light/token coordinates and finite overflow guards', () => {
  describe('[WORLD-AUD-22.1][P1] drawDungeonViewport anchors Pass 3 player light & Pass 5 token to player coords, not camera focus', () => {
    it('1. keeps BOTH Pass 3 player light pool AND Pass 5 player token at player (370, 360) when cameraX=7, cameraY=2 pans to a wall (640, 360)', () => {
      const view = buildDecoupledCameraDungeon({ playerX: 2, playerY: 2 });
      const vpW = 1280;
      const vpH = 720;
      // tileSize = 54; originX = round(640 - 7.5 * 54) = 235; originY = round(360 - 2.5 * 54) = 225.
      // Player (2, 2) => (235 + 2.5 * 54, 225 + 2.5 * 54) = (370, 360). Camera wall (7, 2) => (640, 360).
      const expectedPlayerCx = 370;
      const expectedPlayerCy = 360;

      for (const withDom of [false, true] as const) {
        disposeTileCaches();
        if (activeDom !== null) {
          activeDom.restore();
          activeDom = null;
        }
        if (withDom) {
          activeDom = installSpyDom();
        }

        const rec = createRecordingCtx();
        drawDungeonViewport(rec.ctx, view, vpW, vpH, 0.25, { cameraX: 7, cameraY: 2 });

        expect(rec.getSaveDepth(), `withDom=${String(withDom)}: balanced saveDepth`).toBe(0);
        expect(rec.getMinSaveDepth(), `withDom=${String(withDom)}: minSaveDepth`).toBe(0);
        expect(rec.getAlpha(), `withDom=${String(withDom)}: restored globalAlpha`).toBe(1);
        expect(rec.nonFiniteCalls, `withDom=${String(withDom)}: 0 non-finite ops`).toEqual([]);

        // Pass 3 player light pools (walkable 1.0x + wall 0.34x -> exactly 2 pools since map has 0 sconces)
        expect(rec.lightPools, `withDom=${String(withDom)}: 2 Pass-3 player light pools`).toHaveLength(2);
        for (const pool of rec.lightPools) {
          expect(pool.cx, `withDom=${String(withDom)}: Pass-3 light pool X must anchor at player 370, not wall 640`).toBeCloseTo(
            expectedPlayerCx,
            3,
          );
          expect(pool.cy, `withDom=${String(withDom)}: Pass-3 light pool Y must anchor at player 360`).toBeCloseTo(
            expectedPlayerCy,
            3,
          );
        }

        // Pass 5 player token: heart spark arc (PALETTE.textPrimary) and cloak translate anchor at (370, ~360)
        const tokenSpark = rec.fillArcs.find(
          (a) => a.compositeOp === 'source-over' && a.style === PALETTE.textPrimary,
        );
        expect(tokenSpark, `withDom=${String(withDom)}: Pass-5 player token heart spark must be rendered`).toBeDefined();
        expect(tokenSpark?.x, `withDom=${String(withDom)}: Pass-5 player token X must anchor at 370, not 640`).toBeCloseTo(
          expectedPlayerCx,
          3,
        );
        expect(
          Math.abs((tokenSpark?.y ?? 0) - expectedPlayerCy),
          `withDom=${String(withDom)}: Pass-5 player token Y must anchor near 360 (within bob + chest offset)`,
        ).toBeLessThan(3);

        const lastTranslate = rec.translates[rec.translates.length - 1];
        expect(lastTranslate, `withDom=${String(withDom)}: Pass-5 token cloak translate must be recorded`).toBeDefined();
        expect(lastTranslate?.x).toBeCloseTo(expectedPlayerCx, 3);
        expect(Math.abs((lastTranslate?.y ?? 0) - expectedPlayerCy)).toBeLessThan(2);
      }

      // Baseline parity when cameraX/cameraY are omitted: player light & token remain centered at (640, 360)
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
        activeDom = null;
      }
      const centeredRec = createRecordingCtx();
      drawDungeonViewport(centeredRec.ctx, view, vpW, vpH, 0.25);
      expect(centeredRec.lightPools).toHaveLength(2);
      expect(centeredRec.lightPools[0]?.cx).toBeCloseTo(640, 3);
      expect(centeredRec.lightPools[0]?.cy).toBeCloseTo(360, 3);
      const centeredSpark = centeredRec.fillArcs.find(
        (a) => a.compositeOp === 'source-over' && a.style === PALETTE.textPrimary,
      );
      expect(centeredSpark?.x).toBeCloseTo(640, 3);
    });

    it('2. glides Pass 3 player light, Pass 5 token, and 3F patrol-lantern hover smoothly via optional playerRenderX/playerRenderY independent of cameraX/cameraY', () => {
      const view = buildDecoupledCameraDungeon({ playerX: 2, playerY: 2 });
      const vpW = 1280;
      const vpH = 720;
      // originX = 235, originY = 225, tileSize = 54
      // playerRenderX = 2.4, playerRenderY = 2.0 => (235 + 2.9 * 54, 225 + 2.5 * 54) = (391.6, 360)
      const expectedGlideCx = 235 + (2.4 + 0.5) * 54;
      const expectedGlideCy = 225 + (2.0 + 0.5) * 54;

      const rec = createRecordingCtx();
      drawDungeonViewport(rec.ctx, view, vpW, vpH, 0.25, {
        cameraX: 7,
        cameraY: 2,
        playerRenderX: 2.4,
        playerRenderY: 2.0,
      });
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toEqual([]);
      expect(rec.lightPools).toHaveLength(2);
      for (const pool of rec.lightPools) {
        expect(pool.cx).toBeCloseTo(expectedGlideCx, 3);
        expect(pool.cy).toBeCloseTo(expectedGlideCy, 3);
      }
      const glideSpark = rec.fillArcs.find(
        (a) => a.compositeOp === 'source-over' && a.style === PALETTE.textPrimary,
      );
      expect(glideSpark?.x).toBeCloseTo(expectedGlideCx, 3);
      expect(Math.abs((glideSpark?.y ?? 0) - expectedGlideCy)).toBeLessThan(3);

      // 3F patrol-lantern hover follows rawPlayerTileX/Y when playerRenderX/Y is supplied while staying identical when omitted
      const f3View = buildDecoupledCameraDungeon({
        floor: 3,
        playerX: 2,
        playerY: 2,
        patrolLanterns: [{ x: 3, y: 2, lightRadius: 3 }],
      });
      const recOmitted = createRecordingCtx();
      drawDungeonViewport(recOmitted.ctx, f3View, vpW, vpH, 0, {
        skipPlayerToken: true,
        cameraX: 7,
        cameraY: 2,
      });
      const lanternSparkOmitted = recOmitted.fillArcs.find(
        (a) => a.compositeOp === 'source-over' && a.style === PALETTE.textPrimary,
      );
      // Player is at (2, 2), lantern is at (3, 2) -> lantern stays centered at (3 + 0.5)
      expect(lanternSparkOmitted?.x).toBeCloseTo(235 + 3.5 * 54, 3);

      const recGlidingIntoLantern = createRecordingCtx();
      drawDungeonViewport(recGlidingIntoLantern.ctx, f3View, vpW, vpH, 0, {
        skipPlayerToken: true,
        cameraX: 7,
        cameraY: 2,
        playerRenderX: 2.8,
        playerRenderY: 2.0,
      });
      const lanternSparkHovered = recGlidingIntoLantern.fillArcs.find(
        (a) => a.compositeOp === 'source-over' && a.style === PALETTE.textPrimary,
      );
      // Math.round(2.8) === 3 -> lantern shifts to corner hover offset (0.885, 0.135) away from tile center (0.5, 0.5)
      expect(lanternSparkHovered).toBeDefined();
      expect(lanternSparkHovered?.x).toBeCloseTo(235 + (3 + 0.885) * 54, 3);
      expect(lanternSparkHovered?.y).toBeCloseTo(225 + (2 + 0.135) * 54, 3);
    });

    it('3. falls back to dungeon.playerX/Y on non-finite playerRenderX/Y and emits 0 non-finite ops on extreme finite player coordinates', () => {
      const view = buildDecoupledCameraDungeon({ playerX: 2, playerY: 2 });
      const vpW = 1280;
      const vpH = 720;
      const expectedCx = 370;
      const expectedCy = 360;

      // Non-finite playerRenderX/Y falls back cleanly to dungeon.playerX/Y
      for (const badOpts of [
        { cameraX: 7, cameraY: 2, playerRenderX: Number.NaN, playerRenderY: Number.NaN },
        { cameraX: 7, cameraY: 2, playerRenderX: Number.POSITIVE_INFINITY, playerRenderY: Number.NEGATIVE_INFINITY },
        { cameraX: 7, cameraY: 2, playerRenderX: Number.NaN, playerRenderY: 2.0 },
      ] as const) {
        const rec = createRecordingCtx();
        drawDungeonViewport(rec.ctx, view, vpW, vpH, 0.25, badOpts);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.nonFiniteCalls).toEqual([]);
        expect(rec.lightPools).toHaveLength(2);
        expect(rec.lightPools[0]?.cx).toBeCloseTo(expectedCx, 3);
        expect(rec.lightPools[0]?.cy).toBeCloseTo(expectedCy, 3);
        const spark = rec.fillArcs.find(
          (a) => a.compositeOp === 'source-over' && a.style === PALETTE.textPrimary,
        );
        expect(spark?.x).toBeCloseTo(expectedCx, 3);
      }

      // Extreme finite player coords with finite camera (originX/originY finite, playerCx/playerCy overflow to +/-Infinity)
      for (const extremeCase of [
        {
          label: 'dungeon.playerX=1e307',
          v: buildDecoupledCameraDungeon({ playerX: 1e307, playerY: 2 }),
          opts: { cameraX: 7, cameraY: 2 },
        },
        {
          label: 'playerRenderX=Number.MAX_VALUE',
          v: view,
          opts: { cameraX: 7, cameraY: 2, playerRenderX: Number.MAX_VALUE, playerRenderY: 2 },
        },
        {
          label: 'playerRenderX/Y=-Number.MAX_VALUE',
          v: view,
          opts: { cameraX: 7, cameraY: 2, playerRenderX: -Number.MAX_VALUE, playerRenderY: -Number.MAX_VALUE },
        },
      ] as const) {
        const rec = createRecordingCtx();
        expect(
          () => drawDungeonViewport(rec.ctx, extremeCase.v, vpW, vpH, 0.25, extremeCase.opts),
          extremeCase.label,
        ).not.toThrow();
        expect(rec.getSaveDepth(), `${extremeCase.label}: saveDepth`).toBe(0);
        expect(rec.getAlpha(), `${extremeCase.label}: globalAlpha`).toBe(1);
        expect(rec.nonFiniteCalls, `${extremeCase.label}: 0 non-finite ops`).toEqual([]);
        expect(rec.lightPools, `${extremeCase.label}: overflowing player light skipped`).toHaveLength(0);
      }
    });
  });

  describe('[WORLD-AUD-22.2][P2] finite tx/ty/tx+tileSize/ty+tileSize overflow guards across corridor depth, corrode tide, and direct helpers', () => {
    it('4. drawCorridorDepthPass emits 0 non-finite ops on overflowing cell.x=1e307 and extreme origin/tileSize while still rendering normal cells', () => {
      const cells: DungeonRenderCell[] = [
        { x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 1, y: 0, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 0, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 1e307, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 1e307, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      ];
      const lookup = new Map<string, DungeonRenderCell>();
      for (const c of cells) {
        lookup.set(`${c.x},${c.y}`, c);
      }

      // Case A: mixed normal + x=1e307 cells (lookup pairs (1e307,0) wall with (1e307,1) walkable to trigger rim & facade & shadow paths!)
      const mixedRec = createRecordingCtx();
      expect(() =>
        drawCorridorDepthPass(mixedRec.ctx, cells, null, 0, 0, lookup, 100, 80, 48, 1),
      ).not.toThrow();
      expect(mixedRec.getSaveDepth()).toBe(0);
      expect(mixedRec.nonFiniteCalls).toEqual([]);
      // Normal adjacent (0,0)-(1,0)/(0,1) still painted rims & shadows
      expect(mixedRec.counts.stroke).toBeGreaterThan(0);
      expect(mixedRec.counts.fillRect).toBeGreaterThan(0);

      // Case B: extreme originX / tileSize causing tx + tileSize or tileSize * 10 overflow
      for (const params of [
        { ox: Number.MAX_VALUE, oy: 0, ts: 1e307 },
        { ox: 0, oy: Number.MAX_VALUE, ts: 1e307 },
        { ox: 0, oy: 0, ts: Number.MAX_VALUE },
        { ox: 0, oy: 0, ts: 1e308 },
      ] as const) {
        const rec = createRecordingCtx();
        expect(() =>
          drawCorridorDepthPass(rec.ctx, cells.slice(0, 3), null, 0, 0, lookup, params.ox, params.oy, params.ts, 4),
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.nonFiniteCalls, `ox=${params.ox},oy=${params.oy},ts=${params.ts}`).toEqual([]);
      }
    });

    it('5. drawCorrodeTideOverlay emits 0 non-finite ops across surge/warning/calm/explored when originX=Number.MAX_VALUE and tileSize=1e307', () => {
      const theme4 = FLOOR_THEMES[4];
      const gridW = 3;
      const gridH = 3;
      const allCells: DungeonRenderCell[] = [];
      const mask: boolean[] = [];
      for (let y = 0; y < gridH; y += 1) {
        for (let x = 0; x < gridW; x += 1) {
          const isWall = x === 0 && y === 0;
          const isExplored = x === 2 && y === 2;
          allCells.push({
            x,
            y,
            walkable: !isWall,
            fog: isExplored ? 'explored' : 'visible',
            marker: x === 1 && y === 1 ? 'boss' : 'none',
            hasLantern: false,
            isCorridor: x === 1 && y === 0,
          });
          mask.push(!isWall);
        }
      }

      const phases: readonly CorrodeTideRenderState['phase'][] = ['surge', 'warning', 'calm'];
      const extremeCases = [
        { ox: Number.MAX_VALUE, oy: 0, ts: 1e307 },
        { ox: 0, oy: Number.MAX_VALUE, ts: 1e307 },
        { ox: -Number.MAX_VALUE, oy: -Number.MAX_VALUE, ts: 1e307 },
        { ox: Number.MAX_VALUE, oy: Number.MAX_VALUE, ts: Number.MAX_VALUE },
      ] as const;

      for (const phase of phases) {
        const tide: CorrodeTideRenderState = { phase, floodedMask: mask };
        for (const c of extremeCases) {
          const rec = createRecordingCtx();
          expect(() =>
            drawCorrodeTideOverlay(
              rec.ctx,
              tide,
              gridW,
              gridH,
              allCells,
              c.ox,
              c.oy,
              c.ts,
              theme4,
              0.45,
              allCells,
            ),
          ).not.toThrow();
          expect(rec.getSaveDepth(), `phase=${phase} ox=${c.ox} oy=${c.oy} ts=${c.ts}: saveDepth`).toBe(0);
          expect(rec.getAlpha(), `phase=${phase} ox=${c.ox} oy=${c.oy} ts=${c.ts}: alpha`).toBe(1);
          expect(rec.nonFiniteCalls, `phase=${phase} ox=${c.ox} oy=${c.oy} ts=${c.ts}: 0 non-finite ops`).toEqual([]);
        }

        // Normal coordinates remain active and finite
        const okRec = createRecordingCtx();
        drawCorrodeTideOverlay(okRec.ctx, tide, gridW, gridH, allCells, 100, 80, 48, theme4, 0.45, allCells);
        expect(okRec.getSaveDepth()).toBe(0);
        expect(okRec.nonFiniteCalls).toEqual([]);
        expect(okRec.counts.stroke + okRec.counts.fill, `phase=${phase}: normal coords must draw`).toBeGreaterThan(0);
      }
    });

    it('6. direct drawDungeonTile, drawPatrolLanternBeacon, drawFloorCoupledSealPedestal, and drawPlayerToken emit 0 non-finite ops under extreme finite coordinates and keep normal draws intact', () => {
      const theme3 = FLOOR_THEMES[3];
      const sampleTiles: readonly TileRenderInput[] = [
        { floor: 1, gridX: 1, gridY: 1, walkable: false, fog: 'visible', marker: 'secret', hasLantern: true },
        { floor: 2, gridX: 0, gridY: 0, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        { floor: 3, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'boss', hasLantern: true },
        { floor: 4, gridX: 3, gridY: 3, walkable: true, fog: 'explored', marker: 'vault', hasLantern: false },
        { floor: 5, gridX: 1, gridY: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        { floor: 1, gridX: 0, gridY: 1, walkable: false, fog: 'hidden', marker: 'none', hasLantern: false },
        { floor: 2, gridX: 4, gridY: 4, walkable: false, fog: 'hidden', marker: 'none', hasLantern: false },
      ];

      const extremeTileArgs = [
        { x: Number.MAX_VALUE, y: 0, size: 1e308 },
        { x: 0, y: Number.MAX_VALUE, size: 1e308 },
        { x: Number.MAX_VALUE, y: Number.MAX_VALUE, size: 1e307 },
        { x: Number.MAX_VALUE, y: Number.MAX_VALUE, size: 48 },
        { x: -Number.MAX_VALUE, y: -Number.MAX_VALUE, size: 48 },
        { x: 1e308, y: 1e308, size: 48 },
        { x: 0, y: 0, size: 1e307 },
        { x: 0, y: 0, size: Number.MAX_VALUE },
        { x: 0, y: 0, size: 1e308 },
      ] as const;

      // 6a. drawDungeonTile
      for (const tile of sampleTiles) {
        for (const arg of extremeTileArgs) {
          const rec = createRecordingCtx();
          expect(() => drawDungeonTile(rec.ctx, tile, arg.x, arg.y, arg.size, 0.3)).not.toThrow();
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getAlpha()).toBe(1);
          expect(rec.nonFiniteCalls, `drawDungeonTile(${tile.floor},${tile.marker},${arg.x},${arg.y},${arg.size})`).toEqual([]);
        }
        const normalRec = createRecordingCtx();
        drawDungeonTile(normalRec.ctx, tile, 100, 100, 48, 0.3);
        expect(normalRec.getSaveDepth()).toBe(0);
        expect(normalRec.nonFiniteCalls).toEqual([]);
        expect(normalRec.counts.fill + normalRec.counts.fillRect + normalRec.counts.stroke).toBeGreaterThan(0);
      }

      // 6b. drawPatrolLanternBeacon
      const extremeBeaconArgs = [
        { cx: Number.MAX_VALUE, cy: 0, size: 1e308, scale: 1 },
        { cx: -Number.MAX_VALUE, cy: 0, size: 1e307, scale: 1 },
        { cx: 0, cy: Number.MAX_VALUE, size: 1e307, scale: 0.72 },
        { cx: 0, cy: 0, size: 1e-10, scale: Number.MAX_VALUE },
      ] as const;
      for (const arg of extremeBeaconArgs) {
        const rec = createRecordingCtx();
        expect(() =>
          drawPatrolLanternBeacon(rec.ctx, arg.cx, arg.cy, arg.size, theme3, 0.4, 1, arg.scale),
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getAlpha()).toBe(1);
        expect(rec.nonFiniteCalls, `drawPatrolLanternBeacon(${arg.cx},${arg.cy},${arg.size},${arg.scale})`).toEqual([]);
      }
      const normalBeaconRec = createRecordingCtx();
      drawPatrolLanternBeacon(normalBeaconRec.ctx, 124, 124, 48, theme3, 0.4, 1, 1);
      expect(normalBeaconRec.getSaveDepth()).toBe(0);
      expect(normalBeaconRec.nonFiniteCalls).toEqual([]);
      expect(normalBeaconRec.counts.fill).toBeGreaterThan(0);

      // 6c. drawFloorCoupledSealPedestal (floors 2..5, including quadratic rMaxSafe*rMaxSafe overflow at 1e200..Number.MAX_VALUE)
      const pedestalFloors: readonly FloorNumber[] = [2, 3, 4, 5];
      const extremePedestalArgs = [
        { cx: Number.MAX_VALUE, cy: 0, size: 1e307 },
        { cx: -Number.MAX_VALUE, cy: 0, size: 1e307 },
        { cx: 0, cy: Number.MAX_VALUE, size: 1e307 },
        { cx: 0, cy: 0, size: Number.MAX_VALUE },
        { cx: 0, cy: 0, size: 1e308 },
        { cx: 0, cy: 0, size: 1e200 },
      ] as const;
      for (const fl of pedestalFloors) {
        for (const arg of extremePedestalArgs) {
          const rec = createRecordingCtx();
          expect(() => drawFloorCoupledSealPedestal(rec.ctx, fl, arg.cx, arg.cy, arg.size)).not.toThrow();
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getAlpha()).toBe(1);
          expect(rec.nonFiniteCalls, `drawFloorCoupledSealPedestal(F${fl},${arg.cx},${arg.cy},${arg.size})`).toEqual([]);
        }
        const okPedRec = createRecordingCtx();
        drawFloorCoupledSealPedestal(okPedRec.ctx, fl, 124, 124, 48);
        expect(okPedRec.getSaveDepth()).toBe(0);
        expect(okPedRec.nonFiniteCalls).toEqual([]);
        expect(okPedRec.counts.fill + okPedRec.counts.stroke).toBeGreaterThan(0);
      }

      // 6d. drawPlayerToken (both direct gradient path and DOM sprite path)
      const extremeTokenArgs = [
        { cx: Number.MAX_VALUE, cy: 0, size: 1e308 },
        { cx: -Number.MAX_VALUE, cy: 0, size: 1e307 },
        { cx: 0, cy: Number.MAX_VALUE, size: 1e307 },
        { cx: 0, cy: 0, size: Number.MAX_VALUE },
        { cx: 0, cy: 0, size: 1e308 },
      ] as const;
      for (const withDom of [false, true] as const) {
        disposeTileCaches();
        if (activeDom !== null) {
          activeDom.restore();
          activeDom = null;
        }
        if (withDom) {
          activeDom = installSpyDom();
        }
        for (const arg of extremeTokenArgs) {
          const rec = createRecordingCtx();
          expect(() => drawPlayerToken(rec.ctx, arg.cx, arg.cy, arg.size, 0.5)).not.toThrow();
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getAlpha()).toBe(1);
          expect(rec.nonFiniteCalls, `drawPlayerToken(withDom=${String(withDom)},${arg.cx},${arg.cy},${arg.size})`).toEqual([]);
        }
        const okTokenRec = createRecordingCtx();
        drawPlayerToken(okTokenRec.ctx, 124, 124, 48, 0.5);
        expect(okTokenRec.getSaveDepth()).toBe(0);
        expect(okTokenRec.nonFiniteCalls).toEqual([]);
        expect(okTokenRec.counts.fill).toBeGreaterThan(0);
      }
    });
  });

  describe('Static source hygiene guard on src/render/tiles.ts', () => {
    it('7. keeps zero banned blur tokens, zero raw alpha accesses, zero any casts, zero suppressions, and zero postfix non-null assertions', () => {
      const tilesPath = resolve(process.cwd(), 'src/render/tiles.ts');
      const source = readFileSync(tilesPath, 'utf8');
      const bannedBlur = 'shadow' + 'Blur';
      const bannedTsIgnore = '@ts-' + 'ignore';
      const bannedEslintDisable = 'eslint-' + 'disable';
      const rawAlphaPattern = new RegExp('\\.' + 'global' + 'Alpha\\b');

      expect(source.includes(bannedBlur), 'zero banned blur token in source or comments').toBe(false);
      expect(source.includes(bannedTsIgnore), 'zero ts suppression directive').toBe(false);
      expect(source.includes(bannedEslintDisable), 'zero linter suppression directive').toBe(false);

      const codeOnly = source
        .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '))
        .replace(/\/\/[^\n]*/g, '');
      const postfixAssertionPattern = new RegExp('[A-Za-z0-9_)\\]]' + '!(?!=)', 'g');
      expect(codeOnly.match(/:\s*any\b|\bas\s+any\b/g) ?? [], 'zero any annotations/casts').toEqual([]);
      expect(codeOnly.match(postfixAssertionPattern) ?? [], 'zero postfix non-null assertions').toEqual([]);

      const lines = codeOnly.split('\n');
      const rawAlphaOffenders: string[] = [];
      let insideSafeHelper = false;
      let braceDepth = 0;
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i] ?? '';
        if (/^function (readSafeGlobalAlpha|writeSafeGlobalAlpha)\b/.test(line.trim())) {
          insideSafeHelper = true;
          braceDepth = 0;
        }
        if (insideSafeHelper) {
          for (let c = 0; c < line.length; c += 1) {
            const ch = line[c];
            if (ch === '{') braceDepth += 1;
            else if (ch === '}') braceDepth -= 1;
          }
          if (braceDepth <= 0 && line.includes('}')) {
            insideSafeHelper = false;
          }
          continue;
        }
        if (rawAlphaPattern.test(line)) {
          rawAlphaOffenders.push(`L${i + 1}: ${line.trim()}`);
        }
      }
      expect(rawAlphaOffenders, 'zero bare alpha accesses outside safe helpers').toEqual([]);
    });
  });
});
