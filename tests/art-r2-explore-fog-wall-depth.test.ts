import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE, hexToRgb, withAlpha } from '../src/render/palette';
import {
  EXPLORED_FLOOR_FOG_ALPHA,
  EXPLORED_WALL_FOG_ALPHA,
  disposeTileCaches,
  drawCorridorDepthPass,
  drawDungeonViewport,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];

interface RecordedGradient {
  readonly kind: 'linear' | 'radial';
  readonly args: readonly number[];
  readonly stops: Array<{ readonly offset: number; readonly color: string }>;
}

interface RecordedFillRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly style: unknown;
  readonly alpha: number;
  readonly composite: string;
  readonly seq: number;
}

interface RecordedStroke {
  readonly style: unknown;
  readonly lineWidth: number;
  readonly alpha: number;
  readonly seq: number;
}

interface RecordedRectCall {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly seq: number;
}

interface RecordedLightPoolDraw {
  readonly kind: 'radial' | 'sprite';
  readonly cx: number;
  readonly cy: number;
  readonly radius: number;
  readonly alpha: number;
  readonly composite: string;
  readonly clipIndex: number;
  readonly seq: number;
}

interface RecordingCtxOptions {
  readonly omitRect?: boolean;
  readonly omitClip?: boolean;
  readonly omitDrawImage?: boolean;
  readonly omitCreateLinearGradient?: boolean;
  readonly nullCreateLinearGradient?: boolean;
  readonly malformedCreateLinearGradient?: boolean;
  readonly throwOn?:
    | 'fillRect'
    | 'createLinearGradient'
    | 'translate'
    | 'rect'
    | 'clip'
    | 'stroke'
    | 'drawImage';
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly fillRects: RecordedFillRect[];
  readonly strokes: RecordedStroke[];
  readonly rectCalls: RecordedRectCall[];
  readonly clipRectGroups: Array<readonly RecordedRectCall[]>;
  readonly lightPools: RecordedLightPoolDraw[];
  readonly linearGradients: RecordedGradient[];
  readonly radialGradients: RecordedGradient[];
  readonly rgbaStyles: Set<string>;
  readonly commands: string[];
  getSaveDepth: () => number;
  getMinSaveDepth: () => number;
  resetLogs: () => void;
}

function createRecordingCtx(options: RecordingCtxOptions = {}): RecordingCtxHandle {
  const fillRects: RecordedFillRect[] = [];
  const strokes: RecordedStroke[] = [];
  const rectCalls: RecordedRectCall[] = [];
  const clipRectGroups: Array<readonly RecordedRectCall[]> = [];
  const lightPools: RecordedLightPoolDraw[] = [];
  const linearGradients: RecordedGradient[] = [];
  const radialGradients: RecordedGradient[] = [];
  const rgbaStyles = new Set<string>();
  const commands: string[] = [];

  let seq = 0;
  let saveDepth = 0;
  let minSaveDepth = 0;
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let globalAlpha = 1;
  let globalCompositeOperation = 'source-over';
  let fillStyle: unknown = PALETTE.bgAbyss;
  let strokeStyle: unknown = PALETTE.bgAbyss;
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let currentPathRects: RecordedRectCall[] = [];
  let clipCount = 0;

  const stack: Array<{
    tx: number;
    ty: number;
    sx: number;
    sy: number;
    alpha: number;
    composite: string;
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
  }> = [];

  const captureRgba = (style: unknown): void => {
    if (typeof style === 'string' && style.startsWith('rgba(')) {
      rgbaStyles.add(style);
    }
  };

  const formatStyleSig = (style: unknown): string => {
    if (typeof style === 'string') return style;
    if (style !== null && typeof style === 'object' && 'kind' in style && 'stops' in style) {
      const g = style as RecordedGradient;
      const stopSig = g.stops.map((st) => `${st.offset}@${st.color}`).join(',');
      return `${g.kind === 'linear' ? 'L' : 'R'}(${g.args.map((n) => n.toFixed(2)).join(',')}|${stopSig})`;
    }
    return String(style);
  };

  const raw: Record<string, unknown> = {
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      globalCompositeOperation = v;
    },
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
      captureRgba(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
      captureRgba(v);
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: string) {
      lineCap = v;
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: string) {
      lineJoin = v;
    },
    save: () => {
      saveDepth += 1;
      stack.push({
        tx,
        ty,
        sx,
        sy,
        alpha: globalAlpha,
        composite: globalCompositeOperation,
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
      });
    },
    restore: () => {
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) {
        minSaveDepth = saveDepth;
      }
      const top = stack.pop();
      if (top !== undefined) {
        tx = top.tx;
        ty = top.ty;
        sx = top.sx;
        sy = top.sy;
        globalAlpha = top.alpha;
        globalCompositeOperation = top.composite;
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
      }
    },
    translate: (x: number, y: number) => {
      if (options.throwOn === 'translate') {
        throw new Error('injected translate throw');
      }
      tx += x * sx;
      ty += y * sy;
    },
    scale: (x: number, y: number) => {
      sx *= x;
      sy *= y;
    },
    setLineDash: () => {},
    beginPath: () => {
      currentPathRects = [];
    },
    closePath: () => {},
    moveTo: (x: number, y: number) => {
      commands.push(`M:${Math.round((tx + x * sx) * 100)},${Math.round((ty + y * sy) * 100)}`);
    },
    lineTo: (x: number, y: number) => {
      commands.push(`L:${Math.round((tx + x * sx) * 100)},${Math.round((ty + y * sy) * 100)}`);
    },
    quadraticCurveTo: (cx: number, cy: number, x: number, y: number) => {
      commands.push(
        `Q:${Math.round((tx + cx * sx) * 100)},${Math.round((ty + cy * sy) * 100)},${Math.round((tx + x * sx) * 100)},${Math.round((ty + y * sy) * 100)}`,
      );
    },
    arc: (x: number, y: number, r: number) => {
      commands.push(
        `A:${Math.round((tx + x * sx) * 100)},${Math.round((ty + y * sy) * 100)},${Math.round(r * 100)}`,
      );
    },
    clearRect: (x: number, y: number, w: number, h: number) => {
      commands.push(
        `CR:${Math.round((tx + x * sx) * 100)},${Math.round((ty + y * sy) * 100)},${Math.round(w * sx * 100)},${Math.round(h * sy * 100)}`,
      );
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      if (options.throwOn === 'fillRect') {
        throw new Error('injected fillRect throw');
      }
      seq += 1;
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      const ww = w * sx;
      const wh = h * sy;
      fillRects.push({
        x: wx,
        y: wy,
        w: ww,
        h: wh,
        style: fillStyle,
        alpha: globalAlpha,
        composite: globalCompositeOperation,
        seq,
      });
      commands.push(
        `FR:${Math.round(wx * 100)},${Math.round(wy * 100)},${Math.round(ww * 100)},${Math.round(wh * 100)}:${formatStyleSig(fillStyle)}:${globalAlpha.toFixed(3)}`,
      );
    },
    strokeRect: (x: number, y: number, w: number, h: number) => {
      seq += 1;
      commands.push(
        `SR:${Math.round((tx + x * sx) * 100)},${Math.round((ty + y * sy) * 100)},${Math.round(w * sx * 100)},${Math.round(h * sy * 100)}:${formatStyleSig(strokeStyle)}`,
      );
    },
    fill: () => {
      seq += 1;
      if (
        fillStyle !== null &&
        typeof fillStyle === 'object' &&
        'kind' in fillStyle &&
        (fillStyle as RecordedGradient).kind === 'radial'
      ) {
        const g = fillStyle as RecordedGradient;
        lightPools.push({
          kind: 'radial',
          cx: tx + (g.args[0] ?? 0) * sx,
          cy: ty + (g.args[1] ?? 0) * sy,
          radius: (g.args[5] ?? 0) * sx,
          alpha: globalAlpha,
          composite: globalCompositeOperation,
          clipIndex: clipCount,
          seq,
        });
      }
      commands.push(`F:${formatStyleSig(fillStyle)}:${globalAlpha.toFixed(3)}`);
    },
    stroke: () => {
      if (options.throwOn === 'stroke') {
        throw new Error('injected stroke throw');
      }
      seq += 1;
      strokes.push({
        style: strokeStyle,
        lineWidth,
        alpha: globalAlpha,
        seq,
      });
      commands.push(`S:${formatStyleSig(strokeStyle)}:${lineWidth.toFixed(2)}:${globalAlpha.toFixed(3)}`);
    },
    createRadialGradient: (
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ) => {
      const grad: RecordedGradient & { addColorStop: (offset: number, color: string) => void } = {
        kind: 'radial',
        args: [x0, y0, r0, x1, y1, r1],
        stops: [],
        addColorStop(offset: number, color: string) {
          captureRgba(color);
          this.stops.push({ offset, color });
        },
      };
      radialGradients.push(grad);
      return grad;
    },
  };

  if (options.omitCreateLinearGradient !== true) {
    raw.createLinearGradient = (x0: number, y0: number, x1: number, y1: number) => {
      if (options.throwOn === 'createLinearGradient') {
        throw new Error('injected createLinearGradient throw');
      }
      if (options.nullCreateLinearGradient === true) {
        return null;
      }
      if (options.malformedCreateLinearGradient === true) {
        return {};
      }
      const grad: RecordedGradient & { addColorStop: (offset: number, color: string) => void } = {
        kind: 'linear',
        args: [x0, y0, x1, y1],
        stops: [],
        addColorStop(offset: number, color: string) {
          captureRgba(color);
          this.stops.push({ offset, color });
        },
      };
      linearGradients.push(grad);
      return grad;
    };
  }

  if (options.omitRect !== true) {
    raw.rect = (x: number, y: number, w: number, h: number) => {
      if (options.throwOn === 'rect') {
        throw new Error('injected rect throw');
      }
      seq += 1;
      const entry: RecordedRectCall = {
        x: tx + x * sx,
        y: ty + y * sy,
        w: w * sx,
        h: h * sy,
        seq,
      };
      rectCalls.push(entry);
      currentPathRects.push(entry);
    };
  }

  if (options.omitClip !== true) {
    raw.clip = () => {
      if (options.throwOn === 'clip') {
        throw new Error('injected clip throw');
      }
      clipCount += 1;
      clipRectGroups.push(currentPathRects.slice());
    };
  }

  if (options.omitDrawImage !== true) {
    raw.drawImage = (_img: unknown, dx: number, dy: number, dw?: number, dh?: number) => {
      if (options.throwOn === 'drawImage') {
        throw new Error('injected drawImage throw');
      }
      seq += 1;
      if (typeof dw === 'number' && typeof dh === 'number' && globalCompositeOperation === 'lighter') {
        lightPools.push({
          kind: 'sprite',
          cx: tx + (dx + dw * 0.5) * sx,
          cy: ty + (dy + dh * 0.5) * sy,
          radius: dw * 0.5 * sx,
          alpha: globalAlpha,
          composite: globalCompositeOperation,
          clipIndex: clipCount,
          seq,
        });
      }
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    fillRects,
    strokes,
    rectCalls,
    clipRectGroups,
    lightPools,
    linearGradients,
    radialGradients,
    rgbaStyles,
    commands,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    resetLogs: () => {
      fillRects.length = 0;
      strokes.length = 0;
      rectCalls.length = 0;
      clipRectGroups.length = 0;
      lightPools.length = 0;
      linearGradients.length = 0;
      radialGradients.length = 0;
      commands.length = 0;
    },
  };
}

interface MockOffscreenCanvas {
  width: number;
  height: number;
  readonly ctxHandle: RecordingCtxHandle;
  getContext: (kind: string) => CanvasRenderingContext2D | null;
}

interface MockDomEnv {
  readonly canvases: MockOffscreenCanvas[];
  findStaticCanvas: () => MockOffscreenCanvas | undefined;
  restore: () => void;
}

function installMockDom(): MockDomEnv {
  const prevDocument = (globalThis as { document?: unknown }).document;
  const canvases: MockOffscreenCanvas[] = [];

  (globalThis as { document?: unknown }).document = {
    createElement: (tag: string) => {
      if (tag !== 'canvas') {
        return {};
      }
      const ctxHandle = createRecordingCtx();
      const canvas: MockOffscreenCanvas = {
        width: 0,
        height: 0,
        ctxHandle,
        getContext: (kind: string) => (kind === '2d' ? ctxHandle.ctx : null),
      };
      canvases.push(canvas);
      return canvas;
    },
  };

  return {
    canvases,
    findStaticCanvas: () =>
      canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height),
    restore: () => {
      if (prevDocument === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = prevDocument;
      }
    },
  };
}

function makeCell(
  x: number,
  y: number,
  walkable: boolean,
  fog: FogState = 'visible',
  extra?: {
    readonly marker?: RoomMarker;
    readonly hasLantern?: boolean;
    readonly isCorridor?: boolean;
  },
): DungeonRenderCell {
  return {
    x,
    y,
    walkable,
    fog,
    marker: extra?.marker ?? 'none',
    hasLantern: extra?.hasLantern ?? false,
    ...(extra?.isCorridor !== undefined ? { isCorridor: extra.isCorridor } : {}),
  };
}

function isLinearGrad(style: unknown): style is RecordedGradient {
  return (
    style !== null &&
    typeof style === 'object' &&
    'kind' in style &&
    (style as RecordedGradient).kind === 'linear'
  );
}

function srgbChannelToLinear(c255: number): number {
  const s = Math.max(0, Math.min(255, c255)) / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function rgbLuminance(r: number, g: number, b: number): number {
  return (
    0.2126 * srgbChannelToLinear(r) +
    0.7152 * srgbChannelToLinear(g) +
    0.0722 * srgbChannelToLinear(b)
  );
}

function addLightHex(baseHex: string, lightHex: string, alpha: number): { r: number; g: number; b: number } {
  const base = hexToRgb(baseHex);
  const light = hexToRgb(lightHex);
  return {
    r: Math.min(255, base.r + light.r * alpha),
    g: Math.min(255, base.g + light.g * alpha),
    b: Math.min(255, base.b + light.b * alpha),
  };
}

function buildRoomGrid(
  width: number,
  height: number,
  floor: FloorNumber,
  opts?: {
    readonly playerX?: number;
    readonly playerY?: number;
    readonly fogAt?: (x: number, y: number) => FogState;
    readonly walkableAt?: (x: number, y: number) => boolean;
    readonly markerAt?: (x: number, y: number) => RoomMarker;
    readonly lanternAt?: (x: number, y: number) => boolean;
  },
): DungeonRenderView {
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const border = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const walkable = opts?.walkableAt ? opts.walkableAt(x, y) : !border;
      const fog = opts?.fogAt ? opts.fogAt(x, y) : 'visible';
      const marker = opts?.markerAt ? opts.markerAt(x, y) : 'none';
      const hasLantern = opts?.lanternAt ? opts.lanternAt(x, y) : false;
      cells.push(makeCell(x, y, walkable, fog, { marker, hasLantern }));
    }
  }
  return {
    floor,
    width,
    height,
    playerX: opts?.playerX ?? Math.floor(width / 2),
    playerY: opts?.playerY ?? Math.floor(height / 2),
    cells,
  };
}

afterEach(() => {
  disposeTileCaches();
});

// =============================================================================
// 1. Two-Tier Atmospheric Fog-Edge Softening across 1F–5F
// =============================================================================

describe('1. Two-tier atmospheric fog-edge softening across 1F–5F (0.34 abyss + 0.28 twilight + 0.14 mist)', () => {
  it('paints 0.34 outer abyss penumbra BEFORE 0.14 inner mist along all 4 cardinal edges on visible & explored tiles across 1F–5F', () => {
    const tileSize = 48;
    const abyssFeather = tileSize * 0.34;
    const mistFeather = tileSize * 0.14;
    const eps = 1e-4;

    const dirs = [
      { name: 'north', dx: 0, dy: -1 },
      { name: 'south', dx: 0, dy: 1 },
      { name: 'west', dx: -1, dy: 0 },
      { name: 'east', dx: 1, dy: 0 },
    ] as const;

    for (const floor of ALL_FLOORS) {
      const abyssBg = FLOOR_THEMES[floor].palette.abyssBg;
      for (const centerFog of ['visible', 'explored'] as const) {
        for (const dir of dirs) {
          const grid: DungeonRenderCell[] = [];
          for (let y = 0; y < 3; y += 1) {
            for (let x = 0; x < 3; x += 1) {
              const isTargetNeighbor = x === 1 + dir.dx && y === 1 + dir.dy;
              grid.push(
                makeCell(
                  x,
                  y,
                  true,
                  x === 1 && y === 1 ? centerFog : isTargetNeighbor ? 'hidden' : centerFog,
                ),
              );
            }
          }
          const center = grid[4];
          expect(center).toBeDefined();
          const rec = createRecordingCtx();
          if (center !== undefined) {
            drawCorridorDepthPass(rec.ctx, [center], grid, 3, 3, null, 0, 0, tileSize, floor);
          }
          expect(rec.getSaveDepth()).toBe(0);
          // Every paint on a non-threshold walkable tile must be a LinearGradient (zero solid fills)
          expect(rec.fillRects.every((fr) => isLinearGrad(fr.style))).toBe(true);
          expect(rec.fillRects).toHaveLength(2);

          const outer = rec.fillRects[0];
          const inner = rec.fillRects[1];
          expect(outer).toBeDefined();
          expect(inner).toBeDefined();
          if (outer === undefined || inner === undefined) continue;

          // Outer penumbra painted strictly BEFORE inner 0.14 mistFeather
          expect(outer.seq).toBeLessThan(inner.seq);

          const outerGrad = outer.style as RecordedGradient;
          const innerGrad = inner.style as RecordedGradient;
          const expectedOuterStops =
            centerFog === 'visible'
              ? [
                  { offset: 0, color: withAlpha(abyssBg, 0.56) },
                  { offset: 0.44, color: withAlpha(abyssBg, 0.22) },
                  { offset: 1, color: withAlpha(abyssBg, 0) },
                ]
              : [
                  { offset: 0, color: withAlpha(abyssBg, 0.62) },
                  { offset: 0.44, color: withAlpha(abyssBg, 0.26) },
                  { offset: 1, color: withAlpha(abyssBg, 0) },
                ];
          const expectedInnerStops = [
            { offset: 0, color: withAlpha(abyssBg, centerFog === 'visible' ? 0.34 : 0.22) },
            { offset: 1, color: withAlpha(abyssBg, 0) },
          ];

          expect(outerGrad.stops, `${floor}F ${centerFog} ${dir.name} outer stops`).toEqual(
            expectedOuterStops,
          );
          expect(innerGrad.stops, `${floor}F ${centerFog} ${dir.name} inner stops`).toEqual(
            expectedInnerStops,
          );

          // Verify exact edge bounds and inward gradient orientation
          if (dir.name === 'north') {
            expect(outer.y).toBeCloseTo(tileSize, 4);
            expect(outer.h).toBeCloseTo(abyssFeather, 4);
            expect(outerGrad.args).toEqual([0, 0, 0, abyssFeather]);
            expect(inner.y).toBeCloseTo(tileSize, 4);
            expect(inner.h).toBeCloseTo(mistFeather, 4);
          } else if (dir.name === 'south') {
            expect(Math.abs(outer.y - (tileSize * 2 - abyssFeather))).toBeLessThan(eps);
            expect(outer.h).toBeCloseTo(abyssFeather, 4);
            expect(outerGrad.args).toEqual([0, tileSize, 0, tileSize - abyssFeather]);
            expect(Math.abs(inner.y - (tileSize * 2 - mistFeather))).toBeLessThan(eps);
            expect(inner.h).toBeCloseTo(mistFeather, 4);
          } else if (dir.name === 'west') {
            expect(outer.x).toBeCloseTo(tileSize, 4);
            expect(outer.w).toBeCloseTo(abyssFeather, 4);
            expect(outerGrad.args).toEqual([0, 0, abyssFeather, 0]);
            expect(inner.x).toBeCloseTo(tileSize, 4);
            expect(inner.w).toBeCloseTo(mistFeather, 4);
          } else {
            expect(Math.abs(outer.x - (tileSize * 2 - abyssFeather))).toBeLessThan(eps);
            expect(outer.w).toBeCloseTo(abyssFeather, 4);
            expect(outerGrad.args).toEqual([tileSize, 0, tileSize - abyssFeather, 0]);
            expect(Math.abs(inner.x - (tileSize * 2 - mistFeather))).toBeLessThan(eps);
            expect(inner.w).toBeCloseTo(mistFeather, 4);
          }
        }
      }
    }
  });

  it('paints 0.28 twilight sight-boundary feather ONLY on visible->explored borders (strictly before 0.14 mist & doorway sills) and ignores diagonal-only fog neighbors', () => {
    const tileSize = 48;
    const twilightFeather = tileSize * 0.28;
    const mistFeather = tileSize * 0.14;

    for (const floor of ALL_FLOORS) {
      const abyssBg = FLOOR_THEMES[floor].palette.abyssBg;

      // 1. Visible horizontal corridor tile (2,1) bordering explored room mouth (3,1) on east:
      //    twilightFeather (0.28) -> mistFeather (0.14) -> doorway sill (solid substrate + relief)
      const width = 5;
      const height = 3;
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const isCorr = y === 1 && (x === 1 || x === 2);
          const isRoom = x >= 3 && x <= 4 && y >= 0 && y <= 2;
          const walkable = isCorr || isRoom;
          const fog: FogState = x === 3 && y === 1 ? 'explored' : 'visible';
          cells.push(
            makeCell(x, y, walkable, fog, {
              isCorridor: isCorr ? true : isRoom ? false : undefined,
            }),
          );
        }
      }
      const corridorCell = cells[1 * width + 2];
      expect(corridorCell).toBeDefined();
      const rec = createRecordingCtx();
      if (corridorCell !== undefined) {
        drawCorridorDepthPass(rec.ctx, [corridorCell], cells, width, height, null, 0, 0, tileSize, floor);
      }
      expect(rec.getSaveDepth()).toBe(0);

      const eastTwilight = rec.fillRects.find(
        (fr) =>
          isLinearGrad(fr.style) &&
          Math.abs(fr.w - twilightFeather) < 1e-4 &&
          Math.abs(fr.x - (2 * tileSize + tileSize - twilightFeather)) < 1e-4,
      );
      const eastInnerMist = rec.fillRects.find(
        (fr) =>
          isLinearGrad(fr.style) &&
          Math.abs(fr.w - mistFeather) < 1e-4 &&
          Math.abs(fr.x - (2 * tileSize + tileSize - mistFeather)) < 1e-4,
      );
      expect(eastTwilight, `${floor}F must emit 0.28 twilight feather`).toBeDefined();
      expect(eastInnerMist, `${floor}F must emit 0.14 inner mist`).toBeDefined();
      if (eastTwilight !== undefined && eastInnerMist !== undefined) {
        expect((eastTwilight.style as RecordedGradient).stops).toEqual([
          { offset: 0, color: withAlpha(abyssBg, 0.22) },
          { offset: 0.48, color: withAlpha(abyssBg, 0.07) },
          { offset: 1, color: withAlpha(abyssBg, 0) },
        ]);
        expect(eastTwilight.seq).toBeLessThan(eastInnerMist.seq);

        // First doorway sill paint (solid fillRect or stroke) must occur strictly AFTER inner mist
        const firstNonGradFill = rec.fillRects.find((fr) => !isLinearGrad(fr.style));
        const firstStroke = rec.strokes[0];
        const firstSillSeq = Math.min(
          firstNonGradFill?.seq ?? Number.POSITIVE_INFINITY,
          firstStroke?.seq ?? Number.POSITIVE_INFINITY,
        );
        expect(firstSillSeq).toBeGreaterThan(eastInnerMist.seq);
      }

      // 2. Explored tile bordered by explored & visible neighbors emits ZERO twilight/abyss mist
      const expGrid: DungeonRenderCell[] = [];
      for (let y = 0; y < 3; y += 1) {
        for (let x = 0; x < 3; x += 1) {
          const isDiag = x !== 1 && y !== 1;
          expGrid.push(
            makeCell(x, y, true, isDiag ? 'hidden' : x === 2 && y === 1 ? 'visible' : 'explored'),
          );
        }
      }
      const expRec = createRecordingCtx();
      const expCenter = expGrid[4];
      if (expCenter !== undefined) {
        drawCorridorDepthPass(expRec.ctx, [expCenter], expGrid, 3, 3, null, 0, 0, tileSize, floor);
      }
      expect(
        expRec.fillRects,
        `${floor}F explored tile with only diagonal hidden & cardinal visible/explored neighbors must emit 0 mist`,
      ).toHaveLength(0);
    }
  });

  it('paints two-tier abyss penumbra strictly BEFORE Pass 2a static wall seals (secret wall)', () => {
    const dom = installMockDom();
    try {
      const view = buildRoomGrid(7, 7, 4, {
        playerX: 2,
        playerY: 3,
        walkableAt: (x, y) => x >= 1 && x <= 2 && y >= 2 && y <= 4,
        fogAt: (x, y) => (x >= 4 ? 'hidden' : 'visible'),
        markerAt: (x, y) => (x === 3 && y === 3 ? 'secret' : 'none'),
      });
      const main = createRecordingCtx();
      drawDungeonViewport(main.ctx, view, VIEWPORT.width, VIEWPORT.height, 0, {
        skipPlayerToken: true,
      });
      const staticCanvas = dom.findStaticCanvas();
      expect(staticCanvas).toBeDefined();
      if (staticCanvas === undefined) return;

      const abyssBg = FLOOR_THEMES[4].palette.abyssBg;
      const outerPenumbraOps = staticCanvas.ctxHandle.fillRects.filter(
        (fr) =>
          isLinearGrad(fr.style) &&
          fr.style.stops.some((s) => s.color === withAlpha(abyssBg, 0.56)),
      );
      const secretJadeStrokes = staticCanvas.ctxHandle.strokes.filter(
        (st) => st.style === PALETTE.jadeBright || st.style === withAlpha(PALETTE.jadeBright, 0.78),
      );
      expect(outerPenumbraOps.length).toBeGreaterThanOrEqual(1);
      expect(secretJadeStrokes.length).toBeGreaterThanOrEqual(1);
      const lastOuterSeq = Math.max(...outerPenumbraOps.map((o) => o.seq));
      const firstSealSeq = Math.min(...secretJadeStrokes.map((s) => s.seq));
      expect(firstSealSeq).toBeGreaterThan(lastOuterSeq);
    } finally {
      dom.restore();
    }
  });
});

// =============================================================================
// 2. 2.5D Wall Depth — Overhang Cast Shadows & Exposed South-Facade Relief
// =============================================================================

describe('2. 2.5D wall depth (0.28 northShadow, exact 0.10 westShadow, 0 east shadow, >=0.68 southFacade)', () => {
  it('casts 0.28 4-stop northShadow and exact 0.10 3-stop westShadow with ZERO east shadow across 1F–5F', () => {
    const tileSize = 48;
    const expectedNorthH = tileSize * 0.28;
    const expectedWestW = tileSize * 0.1;

    for (const floor of ALL_FLOORS) {
      const abyssBg = FLOOR_THEMES[floor].palette.abyssBg;
      for (const fog of ['visible', 'explored'] as const) {
        // 3x3 grid: walls at north (1,0), west (0,1), AND east (2,1); walkable at center (1,1) & south (1,2)
        const grid: DungeonRenderCell[] = [];
        for (let y = 0; y < 3; y += 1) {
          for (let x = 0; x < 3; x += 1) {
            const isWall = (x === 1 && y === 0) || (x === 0 && y === 1) || (x === 2 && y === 1);
            grid.push(makeCell(x, y, !isWall, fog));
          }
        }
        const center = grid[4];
        const rec = createRecordingCtx();
        if (center !== undefined) {
          drawCorridorDepthPass(rec.ctx, [center], grid, 3, 3, null, 0, 0, tileSize, floor);
        }
        expect(rec.getSaveDepth()).toBe(0);
        // Exactly 2 shadows: north + west (ZERO east shadow!)
        expect(rec.fillRects, `${floor}F ${fog}: must emit north + west only (0 east shadow)`).toHaveLength(2);

        const northShadow = rec.fillRects[0];
        const westShadow = rec.fillRects[1];
        expect(northShadow).toBeDefined();
        expect(westShadow).toBeDefined();
        if (northShadow === undefined || westShadow === undefined) continue;

        expect(northShadow.x).toBeCloseTo(tileSize, 5);
        expect(northShadow.y).toBeCloseTo(tileSize, 5);
        expect(northShadow.w).toBeCloseTo(tileSize, 5);
        expect(northShadow.h).toBeCloseTo(expectedNorthH, 5);
        const northGrad = northShadow.style as RecordedGradient;
        expect(northGrad.args).toEqual([0, 0, 0, expectedNorthH]);
        expect(northGrad.stops).toEqual(
          fog === 'visible'
            ? [
                { offset: 0, color: withAlpha(abyssBg, 0.72) },
                { offset: 0.18, color: withAlpha(abyssBg, 0.48) },
                { offset: 0.52, color: withAlpha(abyssBg, 0.2) },
                { offset: 1, color: withAlpha(abyssBg, 0) },
              ]
            : [
                { offset: 0, color: withAlpha(abyssBg, 0.38) },
                { offset: 0.42, color: withAlpha(abyssBg, 0.16) },
                { offset: 1, color: withAlpha(abyssBg, 0) },
              ],
        );

        expect(westShadow.x).toBeCloseTo(tileSize, 5);
        expect(westShadow.y).toBeCloseTo(tileSize, 5);
        expect(westShadow.w).toBeCloseTo(expectedWestW, 5);
        expect(westShadow.h).toBeCloseTo(tileSize, 5);
        const westGrad = westShadow.style as RecordedGradient;
        expect(westGrad.args).toEqual([0, 0, expectedWestW, 0]);
        expect(westGrad.stops).toEqual(
          fog === 'visible'
            ? [
                { offset: 0, color: withAlpha(abyssBg, 0.42) },
                { offset: 0.42, color: withAlpha(abyssBg, 0.16) },
                { offset: 1, color: withAlpha(abyssBg, 0) },
              ]
            : [
                { offset: 0, color: withAlpha(abyssBg, 0.22) },
                { offset: 0.42, color: withAlpha(abyssBg, 0.08) },
                { offset: 1, color: withAlpha(abyssBg, 0) },
              ],
        );

        // Explicitly confirm ZERO east-edge gradient rect
        const eastShadow = rec.fillRects.find((fr) => fr.x > tileSize + tileSize * 0.5);
        expect(eastShadow).toBeUndefined();
      }
    }
  });

  it('paints exposed south-facade wash strictly inside y >= 0.68*tileSize BEFORE wall rims on exposed walls and emits 0 on buried walls across 1F–5F', () => {
    const tileSize = 48;
    const capH = tileSize * 0.68;
    const faceH = tileSize - capH;

    for (const floor of ALL_FLOORS) {
      const abyssBg = FLOOR_THEMES[floor].palette.abyssBg;
      for (const fog of ['visible', 'explored'] as const) {
        // Exposed wall at (1,1) with known walkable floor at south (1,2)
        const exposedGrid: DungeonRenderCell[] = [];
        for (let y = 0; y < 3; y += 1) {
          for (let x = 0; x < 3; x += 1) {
            exposedGrid.push(makeCell(x, y, x === 1 && y === 2, fog));
          }
        }
        const exposedRec = createRecordingCtx();
        const exposedWall = exposedGrid[4];
        if (exposedWall !== undefined) {
          drawCorridorDepthPass(
            exposedRec.ctx,
            [exposedWall],
            exposedGrid,
            3,
            3,
            null,
            0,
            0,
            tileSize,
            floor,
          );
        }
        expect(exposedRec.getSaveDepth()).toBe(0);
        expect(exposedRec.fillRects).toHaveLength(1);
        expect(exposedRec.strokes).toHaveLength(1);

        const facade = exposedRec.fillRects[0];
        const rim = exposedRec.strokes[0];
        expect(facade).toBeDefined();
        expect(rim).toBeDefined();
        if (facade !== undefined && rim !== undefined) {
          // Painted strictly BEFORE wall rim stroke
          expect(facade.seq).toBeLessThan(rim.seq);
          // Strictly bounded to y in [ty + 0.68*tileSize, ty + tileSize], clearing y <= 0.55*tileSize seals
          expect(facade.x).toBeCloseTo(tileSize, 5);
          expect(facade.y).toBeCloseTo(tileSize + capH, 5);
          expect(facade.w).toBeCloseTo(tileSize, 5);
          expect(facade.h).toBeCloseTo(faceH, 5);
          expect(facade.y).toBeGreaterThan(tileSize + tileSize * 0.55);

          const grad = facade.style as RecordedGradient;
          expect(grad.args).toEqual([0, capH, 0, tileSize]);
          expect(grad.stops).toEqual(
            fog === 'visible'
              ? [
                  { offset: 0, color: withAlpha(abyssBg, 0.46) },
                  { offset: 0.3, color: withAlpha(abyssBg, 0.12) },
                  { offset: 0.72, color: withAlpha(abyssBg, 0.18) },
                  { offset: 1, color: withAlpha(abyssBg, 0.54) },
                ]
              : [
                  { offset: 0, color: withAlpha(abyssBg, 0.24) },
                  { offset: 0.35, color: withAlpha(abyssBg, 0.06) },
                  { offset: 1, color: withAlpha(abyssBg, 0.3) },
                ],
          );

          // Wall rim stroke alpha remains untouched
          const expectedRim =
            floor === 1
              ? withAlpha(PALETTE.textMuted, fog === 'visible' ? 0.96 : 0.88)
              : withAlpha(FLOOR_THEMES[floor].palette.wallRimColor, fog === 'visible' ? 0.96 : 0.56);
          expect(rim.style).toBe(expectedRim);
        }

        // Buried wall (south neighbor is wall) -> 0 south-facade washes
        const buriedGrid: DungeonRenderCell[] = [];
        for (let y = 0; y < 3; y += 1) {
          for (let x = 0; x < 3; x += 1) {
            buriedGrid.push(makeCell(x, y, false, fog));
          }
        }
        const buriedRec = createRecordingCtx();
        const buriedWall = buriedGrid[4];
        if (buriedWall !== undefined) {
          drawCorridorDepthPass(
            buriedRec.ctx,
            [buriedWall],
            buriedGrid,
            3,
            3,
            null,
            0,
            0,
            tileSize,
            floor,
          );
        }
        expect(buriedRec.fillRects, `${floor}F ${fog} buried wall emits 0 southFacade`).toHaveLength(0);

        // Wall with hidden walkable cell to south -> NOT a known walkable cell -> 0 southFacade (only abyss mist)
        const hiddenSouthGrid: DungeonRenderCell[] = [];
        for (let y = 0; y < 3; y += 1) {
          for (let x = 0; x < 3; x += 1) {
            hiddenSouthGrid.push(makeCell(x, y, x === 1 && y === 2, x === 1 && y === 2 ? 'hidden' : fog));
          }
        }
        const hiddenSouthRec = createRecordingCtx();
        const hiddenSouthWall = hiddenSouthGrid[4];
        if (hiddenSouthWall !== undefined) {
          drawCorridorDepthPass(
            hiddenSouthRec.ctx,
            [hiddenSouthWall],
            hiddenSouthGrid,
            3,
            3,
            null,
            0,
            0,
            tileSize,
            floor,
          );
        }
        const anyFacadeOnHidden = hiddenSouthRec.fillRects.some(
          (fr) => Math.abs(fr.y - (tileSize + capH)) < 1e-4 && Math.abs(fr.h - faceH) < 1e-4,
        );
        expect(anyFacadeOnHidden, `${floor}F ${fog}: hidden south floor must never leak southFacade`).toBe(false);
      }
    }
  });
});

// =============================================================================
// 3. North-Wall Sconce Floor-Spill, Widened 1.04x Player Lantern & 1F–5F Anti-Inversion
// =============================================================================

describe('3. North-wall sconce +0.24 floor-spill projection, 1.04x player lantern & 1F–5F anti-inversion', () => {
  it('projects north-wall sconce light pool downward by +0.24*tileSize on walkable clip pass while keeping 0.34x wall-graze anchored, lifts floor sconce, and widens player lantern to 1.04x', () => {
    const view = buildRoomGrid(7, 5, 1, {
      playerX: 3,
      playerY: 2,
      lanternAt: (x, y) => (x === 3 && y === 0) || (x === 5 && y === 2), // (3,0) = wall sconce, (5,2) = floor sconce
    });
    const rawTileSize = Math.floor(Math.min((VIEWPORT.width * 0.72) / 7, (VIEWPORT.height * 0.76) / 5));
    const tileSize = Math.max(48, Math.min(64, rawTileSize));
    const originX = Math.round(VIEWPORT.width * 0.5 - 3.5 * tileSize);
    const originY = Math.round(VIEWPORT.height * 0.5 - 2.5 * tileSize);

    // Run without DOM (radial gradient path) so every Pass-3 light pool records exact cx, cy, radius, alpha!
    const t = 0.65;
    const rec = createRecordingCtx({ omitDrawImage: true });
    drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, t, {
      skipPlayerToken: true,
    });
    expect(rec.getSaveDepth()).toBe(0);

    const lighterPools = rec.lightPools.filter((p) => p.composite === 'lighter');
    // Two clip passes (walkable @ 1.0x and wall @ 0.34x), each with 3 sources: wall sconce, floor sconce, player lantern
    expect(lighterPools).toHaveLength(6);

    const walkWallSconce = lighterPools[0];
    const walkFloorSconce = lighterPools[1];
    const walkPlayer = lighterPools[2];
    const wallWallSconce = lighterPools[3];
    const wallFloorSconce = lighterPools[4];
    const wallPlayer = lighterPools[5];
    expect(walkWallSconce).toBeDefined();
    expect(walkFloorSconce).toBeDefined();
    expect(walkPlayer).toBeDefined();
    expect(wallWallSconce).toBeDefined();
    expect(wallFloorSconce).toBeDefined();
    expect(wallPlayer).toBeDefined();
    if (
      walkWallSconce === undefined ||
      walkFloorSconce === undefined ||
      walkPlayer === undefined ||
      wallWallSconce === undefined ||
      wallFloorSconce === undefined ||
      wallPlayer === undefined
    ) {
      return;
    }

    // Wall sconce anchor at (3,0): x = originX + 3.5*ts, y = originY + 0.66*ts
    const wallAnchorX = originX + 3 * tileSize + tileSize * 0.5;
    const wallAnchorY = originY + 0 * tileSize + tileSize * 0.66;
    expect(walkWallSconce.cx).toBeCloseTo(wallAnchorX, 5);
    expect(walkWallSconce.cy).toBeCloseTo(wallAnchorY + tileSize * 0.24, 5);
    expect(wallWallSconce.cx).toBeCloseTo(wallAnchorX, 5);
    expect(wallWallSconce.cy).toBeCloseTo(wallAnchorY, 5);
    // Wall sconce walkable peakAlpha stays strictly in [0.182 - 0.024, 0.182 + 0.024] = [0.158, 0.206] < 0.210
    expect(walkWallSconce.alpha).toBeGreaterThanOrEqual(0.158 - 1e-6);
    expect(walkWallSconce.alpha).toBeLessThanOrEqual(0.206 + 1e-6);
    expect(wallWallSconce.alpha).toBeCloseTo(walkWallSconce.alpha * 0.34, 5);

    // Floor sconce anchor at (5,2): unchanged between walkable & wall passes, peakAlpha in [0.141, 0.189]
    const floorAnchorX = originX + 5 * tileSize + tileSize * 0.84;
    const floorAnchorY = originY + 2 * tileSize + tileSize * 0.17;
    expect(walkFloorSconce.cx).toBeCloseTo(floorAnchorX, 5);
    expect(walkFloorSconce.cy).toBeCloseTo(floorAnchorY, 5);
    expect(wallFloorSconce.cx).toBeCloseTo(floorAnchorX, 5);
    expect(wallFloorSconce.cy).toBeCloseTo(floorAnchorY, 5);
    expect(walkFloorSconce.alpha).toBeGreaterThanOrEqual(0.141 - 1e-6);
    expect(walkFloorSconce.alpha).toBeLessThanOrEqual(0.189 + 1e-6);
    expect(wallFloorSconce.alpha).toBeCloseTo(walkFloorSconce.alpha * 0.34, 5);

    // Player lantern: widened 1.04x radius and peakAlpha = 0.185 + 0.024 * sin(t * 2.4) <= 0.209 < 0.210
    const playerBreath = Math.sin(t * 2.4);
    const expectedPlayerR =
      tileSize * (TILE_METRICS.lanternRadiusTiles * 1.04) * (0.96 + 0.04 * playerBreath);
    const expectedPlayerAlpha = 0.185 + 0.024 * playerBreath;
    expect(walkPlayer.cx).toBeCloseTo(originX + 3.5 * tileSize, 5);
    expect(walkPlayer.cy).toBeCloseTo(originY + 2.5 * tileSize, 5);
    expect(walkPlayer.radius).toBeCloseTo(expectedPlayerR, 5);
    expect(walkPlayer.alpha).toBeCloseTo(expectedPlayerAlpha, 5);
    expect(walkPlayer.alpha).toBeLessThan(0.21);
    expect(wallPlayer.radius).toBeCloseTo(expectedPlayerR, 5);
    expect(wallPlayer.alpha).toBeCloseTo(expectedPlayerAlpha * 0.34, 5);

    // Also verify exact peak-breath timestamp (sin = +1) stays strictly < 0.210
    const peakT = (Math.PI * 0.5) / 2.4;
    const peakRec = createRecordingCtx({ omitDrawImage: true });
    drawDungeonViewport(peakRec.ctx, view, VIEWPORT.width, VIEWPORT.height, peakT, {
      skipPlayerToken: true,
    });
    const peakPlayer = peakRec.lightPools.filter((p) => p.composite === 'lighter')[2];
    expect(peakPlayer?.alpha).toBeCloseTo(0.209, 5);
    expect(peakPlayer?.alpha ?? 1).toBeLessThan(0.21);

    // Verify cached glow sprite (DOM drawImage) path ALSO projects wall sconce +0.24*tileSize on walkable clip
    // while keeping wall-graze clip anchored at anchor.y!
    const dom = installMockDom();
    try {
      const spriteRec = createRecordingCtx();
      drawDungeonViewport(spriteRec.ctx, view, VIEWPORT.width, VIEWPORT.height, t, {
        skipPlayerToken: true,
      });
      expect(spriteRec.getSaveDepth()).toBe(0);
      const spritePools = spriteRec.lightPools.filter(
        (p) => p.kind === 'sprite' && p.composite === 'lighter',
      );
      expect(spritePools).toHaveLength(6);
      expect(spritePools[0]?.cy).toBeCloseTo(wallAnchorY + tileSize * 0.24, 5);
      expect(spritePools[3]?.cy).toBeCloseTo(wallAnchorY, 5);
      expect(spritePools[2]?.radius).toBeCloseTo(expectedPlayerR, 5);
    } finally {
      dom.restore();
    }
  });

  it('proves 1F–5F Pass-3 anti-inversion: L(litWallCap) > L(litFloorWash) at peak alpha = 0.209', () => {
    for (const floor of ALL_FLOORS) {
      const p = FLOOR_THEMES[floor].palette;
      for (const alpha of [0.209, 0.206, 0.189, 0.185, 0.182] as const) {
        const litFloor = addLightHex(p.floorWash, PALETTE.amberPrimary, alpha);
        const litCap = addLightHex(p.wallCap, PALETTE.amberPrimary, alpha * 0.34);
        const lLitFloor = rgbLuminance(litFloor.r, litFloor.g, litFloor.b);
        const lLitCap = rgbLuminance(litCap.r, litCap.g, litCap.b);
        expect(
          lLitCap,
          `${floor}F anti-inversion failed at alpha=${alpha}: L(litWallCap)=${lLitCap.toFixed(5)} <= L(litFloorWash)=${lLitFloor.toFixed(5)}`,
        ).toBeGreaterThan(lLitFloor);
      }
    }
  });
});

// =============================================================================
// 4. Pass-3 Horizontal Span Batching (drawLightPoolsForClip)
// =============================================================================

describe('4. Pass-3 horizontal span batching (>= 65% rect reduction, exact tile union, edge safety, Pass 2c untouched)', () => {
  function expandClipRectsToTiles(
    rects: readonly RecordedRectCall[],
    originX: number,
    originY: number,
    tileSize: number,
  ): Set<string> {
    const covered = new Set<string>();
    for (const r of rects) {
      expect(r.h).toBeCloseTo(tileSize, 5);
      const startX = Math.round((r.x - originX) / tileSize);
      const y = Math.round((r.y - originY) / tileSize);
      const span = Math.round(r.w / tileSize);
      expect(span).toBeGreaterThanOrEqual(1);
      for (let gx = startX; gx < startX + span; gx += 1) {
        const key = `${gx},${y}`;
        expect(covered.has(key), `duplicate tile ${key} in span clip rects`).toBe(false);
        covered.add(key);
      }
    }
    return covered;
  }

  it('reduces Pass-3 ctx.rect() calls by >= 65% with exact pixel-for-pixel tile union while leaving Pass 2c untouched', () => {
    const width = 10;
    const height = 8;
    const view: DungeonRenderView = {
      ...buildRoomGrid(width, height, 3, {
        playerX: 4,
        playerY: 4,
        // Carve one interior pillar (4,3) and one explored cell (2,6) + one hidden cell (1,1)
        walkableAt: (x, y) => !(x === 0 || y === 0 || x === width - 1 || y === height - 1 || (x === 4 && y === 3)),
        fogAt: (x, y) => (x === 1 && y === 1 ? 'hidden' : x === 2 && y === 6 ? 'explored' : 'visible'),
      }),
      patrolLanterns: [{ x: 3, y: 2, lightRadius: 3 }],
    };

    const rawTileSize = Math.floor(
      Math.min((VIEWPORT.width * 0.72) / width, (VIEWPORT.height * 0.76) / height),
    );
    const tileSize = Math.max(48, Math.min(64, rawTileSize));
    const originX = Math.round(VIEWPORT.width * 0.5 - (4 + 0.5) * tileSize);
    const originY = Math.round(VIEWPORT.height * 0.5 - (4 + 0.5) * tileSize);

    const rec = createRecordingCtx({ omitDrawImage: true });
    drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });
    expect(rec.getSaveDepth()).toBe(0);

    // Last 3 clip groups are: [Pass 2c walkable, Pass 3 walkable, Pass 3 walls]
    const n = rec.clipRectGroups.length;
    expect(n).toBeGreaterThanOrEqual(4);
    const pass2cRects = rec.clipRectGroups[n - 3] ?? [];
    const pass3WalkRects = rec.clipRectGroups[n - 2] ?? [];
    const pass3WallRects = rec.clipRectGroups[n - 1] ?? [];

    const expectedVisWalkTiles = new Set(
      view.cells
        .filter((c) => c.fog === 'visible' && c.walkable)
        .map((c) => `${c.x},${c.y}`),
    );
    const expectedVisWallTiles = new Set(
      view.cells
        .filter((c) => c.fog === 'visible' && !c.walkable)
        .map((c) => `${c.x},${c.y}`),
    );

    // Pass 2c clip rects MUST cover a non-empty subset of visible walkable tiles containing lantern (3,2)
    // with zero wall/fog tile leaks (supports full-room or tight lantern bbox span-coalescing; unblocks [R122-4])
    expect(pass2cRects.length).toBeGreaterThan(0);
    expect(pass2cRects.length).toBeLessThanOrEqual(expectedVisWalkTiles.size);
    const actualPass2cTiles = expandClipRectsToTiles(pass2cRects, originX, originY, tileSize);
    expect(actualPass2cTiles.size).toBeGreaterThan(0);
    for (const key of actualPass2cTiles) {
      expect(expectedVisWalkTiles.has(key), `Pass 2c leaked non-visible/non-walkable tile ${key}`).toBe(true);
    }
    expect(actualPass2cTiles.has('3,2')).toBe(true);

    // Pass 3 walkable rects MUST achieve >= 65% reduction (45 -> 8 spans = 82.2% reduction!)
    const walkReduction = 1 - pass3WalkRects.length / expectedVisWalkTiles.size;
    expect(
      walkReduction,
      `Pass-3 walkable rect reduction ${(walkReduction * 100).toFixed(1)}% (${pass3WalkRects.length}/${expectedVisWalkTiles.size}) must be >= 65%`,
    ).toBeGreaterThanOrEqual(0.65);

    // Exact tile union parity for BOTH walkable and wall clip passes
    const actualWalkTiles = expandClipRectsToTiles(pass3WalkRects, originX, originY, tileSize);
    const actualWallTiles = expandClipRectsToTiles(pass3WallRects, originX, originY, tileSize);
    expect(actualWalkTiles).toEqual(expectedVisWalkTiles);
    expect(actualWallTiles).toEqual(expectedVisWallTiles);

    // Top wall row (y=0, x=0..9) and bottom wall row (y=7, x=0..9) must each coalesce to a single 10-tile span
    const topWallSpan = pass3WallRects.find(
      (r) => Math.abs(r.y - originY) < 1e-4 && Math.abs(r.w - width * tileSize) < 1e-4,
    );
    const botWallSpan = pass3WallRects.find(
      (r) =>
        Math.abs(r.y - (originY + (height - 1) * tileSize)) < 1e-4 &&
        Math.abs(r.w - width * tileSize) < 1e-4,
    );
    expect(topWallSpan).toBeDefined();
    expect(botWallSpan).toBeDefined();
  });

  it('handles non-contiguous, out-of-order, malformed cells, and missing ctx.rect/ctx.clip safely', () => {
    const rawTileSize = Math.floor(Math.min((VIEWPORT.width * 0.72) / 6, (VIEWPORT.height * 0.76) / 4));
    const tileSize = Math.max(48, Math.min(64, rawTileSize));
    const originX = Math.round(VIEWPORT.width * 0.5 - 2.5 * tileSize);
    const originY = Math.round(VIEWPORT.height * 0.5 - 1.5 * tileSize);

    // Deliberately out-of-order, non-contiguous, and containing malformed null/NaN/Infinity entries
    const messyCells: Array<DungeonRenderCell | null | undefined> = [
      makeCell(4, 1, true, 'visible'),
      makeCell(2, 1, true, 'visible'),
      null,
      makeCell(3, 1, true, 'visible'), // (2,1) -> (3,1) coalesces across null!
      { x: Number.NaN, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 1, y: Number.POSITIVE_INFINITY, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      makeCell(0, 1, true, 'visible'),
      undefined,
      makeCell(1, 2, false, 'visible', { hasLantern: true }),
    ];

    const view: DungeonRenderView = {
      floor: 2,
      width: 6,
      height: 4,
      playerX: 2,
      playerY: 1,
      cells: messyCells as unknown as readonly DungeonRenderCell[],
    };

    const rec = createRecordingCtx({ omitDrawImage: true });
    drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.4, {
      skipPlayerToken: true,
    });
    expect(rec.getSaveDepth()).toBe(0);

    // Last 2 clip groups: Pass 3 walkable + Pass 3 walls
    const pass3WalkRects = rec.clipRectGroups[rec.clipRectGroups.length - 2] ?? [];
    const covered = expandClipRectsToTiles(pass3WalkRects, originX, originY, tileSize);
    expect(covered).toEqual(new Set(['4,1', '2,1', '3,1', '0,1']));
    // (4,1) [1], (2..3,1) [1], (0,1) [1] -> exactly 3 coalesced spans for 4 out-of-order walkable tiles
    expect(pass3WalkRects).toHaveLength(3);

    // Minimal mock omitting ctx.rect and ctx.clip must still succeed cleanly
    const minimal = createRecordingCtx({ omitRect: true, omitClip: true, omitDrawImage: true });
    drawDungeonViewport(minimal.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.4, {
      skipPlayerToken: true,
    });
    expect(minimal.getSaveDepth()).toBe(0);
    expect(minimal.lightPools.filter((p) => p.composite === 'lighter').length).toBeGreaterThan(0);
  });
});

// =============================================================================
// 5. Steady-State 20-Frame + 5-Floor Cache Stability, Incremental Parity, Throw Safety & Static Redlines
// =============================================================================

describe('5. Cache stability (20-frame + 5-floor descent <= 256 grads, 0 evictions, 0 rebuilds), incremental parity, throw safety & static redlines', () => {
  it('maintains 0 static rebuilds and 0 WITH_ALPHA_CACHE churn over 20 steady-state frames and <= 256 linear gradients with 0 evictions across a 5-floor descent', () => {
    const dom = installMockDom();
    try {
      const buildRichFloorView = (floor: FloorNumber): DungeonRenderView =>
        buildRoomGrid(11, 9, floor, {
          playerX: 5,
          playerY: 4,
          // Exercise ALL 29 linear-gradient keys per floor (3 wall + 2 southFacade + 4 north/west shadows +
          // 8 abyssMist + 4 twilightMist + 8 inner mist = 29 x 5 floors = 145 keys > old 128 cap, <= 256):
          // - Hidden pocket (4,3) ringed by visible -> N/S/W/E abyssMistVis + mist*Strong
          // - Explored pocket (6,3) ringed by visible -> N/S/W/E twilightMist + mist*Soft
          // - Hidden pocket (2,6) ringed by explored -> N/S/W/E abyssMistExp + mist*Soft
          // - Visible walls (2,2)/(3,2) & explored walls (2,5)/(3,5) with walkable south & east -> southFacade + north/west shadows
          walkableAt: (x, y) => {
            if (x === 0 || y === 0 || x === 10 || y === 8) return false;
            if ((y === 2 || y === 5) && (x === 2 || x === 3 || x === 7 || x === 8)) return false;
            return true;
          },
          fogAt: (x, y) => {
            if ((x === 4 && y === 3) || (x === 2 && y === 6)) return 'hidden';
            if (
              (x === 6 && y === 3) ||
              (x >= 1 && x <= 4 && y >= 5 && y <= 7)
            ) {
              return 'explored';
            }
            return 'visible';
          },
          lanternAt: (x, y) => (x === 3 && y === 0) || (x === 5 && y === 2),
          markerAt: (x, y) => (x === 6 && y === 4 ? 'exit' : x === 7 && y === 2 ? 'secret' : 'none'),
        });

      const main = createRecordingCtx();
      const view1F = buildRichFloorView(1);

      // Frame 1: cold build
      drawDungeonViewport(main.ctx, view1F, VIEWPORT.width, VIEWPORT.height, 0.0, {
        skipPlayerToken: true,
      });
      const staticCanvas = dom.findStaticCanvas();
      expect(staticCanvas).toBeDefined();
      if (staticCanvas === undefined) return;
      const frame1StaticFills = staticCanvas.ctxHandle.fillRects.length;
      expect(frame1StaticFills).toBeGreaterThan(0);

      // Frames 2..20: steady-state reuse -> 0 static rebuilds & 0 WITH_ALPHA_CACHE churn
      staticCanvas.ctxHandle.resetLogs();
      let refRgbaSet: Set<string> | null = null;
      let cacheFullRebuilds = 0;
      for (let frame = 1; frame < 20; frame += 1) {
        const frameMain = createRecordingCtx();
        drawDungeonViewport(frameMain.ctx, view1F, VIEWPORT.width, VIEWPORT.height, frame * 0.137, {
          skipPlayerToken: true,
        });
        expect(frameMain.getSaveDepth()).toBe(0);
        if (staticCanvas.ctxHandle.fillRects.length > 0) {
          cacheFullRebuilds += 1;
        }
        if (refRgbaSet === null) {
          refRgbaSet = new Set(frameMain.rgbaStyles);
        } else {
          expect(frameMain.rgbaStyles, `frame ${frame}: 0 WITH_ALPHA_CACHE churn`).toEqual(refRgbaSet);
        }
      }
      expect(cacheFullRebuilds).toBe(0);

      // Full 5-floor descent (1F -> 2F -> 3F -> 4F -> 5F) reusing the SAME static canvas context!
      disposeTileCaches();
      dom.canvases.length = 0;

      const descentMain = createRecordingCtx();
      for (const floor of ALL_FLOORS) {
        drawDungeonViewport(descentMain.ctx, buildRichFloorView(floor), VIEWPORT.width, VIEWPORT.height, 0.25, {
          skipPlayerToken: true,
        });
      }
      const sharedStatic = dom.findStaticCanvas();
      expect(sharedStatic).toBeDefined();
      if (sharedStatic === undefined) return;

      const firstPassGradCount = sharedStatic.ctxHandle.linearGradients.length;
      expect(
        firstPassGradCount,
        `5-floor descent linear gradient count (${firstPassGradCount}) must exceed the old 128 cap so cache growth to 256 is genuinely exercised`,
      ).toBeGreaterThan(128);
      expect(
        firstPassGradCount,
        `5-floor descent linear gradient count (${firstPassGradCount}) must stay <= 256`,
      ).toBeLessThanOrEqual(256);

      // Second 5-floor revisit on the SAME ctx MUST create 0 new linear gradients (proves 0 evictions / no cache.clear() thrashing!)
      sharedStatic.ctxHandle.resetLogs();
      for (const floor of ALL_FLOORS) {
        drawDungeonViewport(descentMain.ctx, buildRichFloorView(floor), VIEWPORT.width, VIEWPORT.height, 0.5, {
          skipPlayerToken: true,
        });
      }
      expect(
        sharedStatic.ctxHandle.linearGradients.length,
        'revisiting all 5 floors must incur 0 cache evictions / 0 new createLinearGradient calls',
      ).toBe(0);
    } finally {
      dom.restore();
    }
  });

  it('maintains bit-for-bit incremental-vs-cold static parity when fog and wall states change (0 full rebuilds)', () => {
    const dom = installMockDom();
    try {
      const beforeView = buildRoomGrid(9, 7, 2, {
        playerX: 3,
        playerY: 3,
        walkableAt: (x, y) => !(x === 0 || y === 0 || x === 8 || y === 6 || (x === 5 && y === 2)),
        fogAt: (x, y) => (x >= 6 ? 'hidden' : x === 5 && y >= 2 && y <= 4 ? 'explored' : 'visible'),
      });
      const afterView = buildRoomGrid(9, 7, 2, {
        playerX: 4,
        playerY: 3,
        // 1-step fog reveal (~9 changed cells out of 63, well within 40% incremental budget):
        // (5,2..4) explored -> visible, (6,2..4) hidden -> visible, (1,2..4) visible -> explored
        walkableAt: (x, y) => !(x === 0 || y === 0 || x === 8 || y === 6 || (x === 5 && y === 2)),
        fogAt: (x, y) =>
          x >= 7 || (x === 6 && (y < 2 || y > 4))
            ? 'hidden'
            : x === 1 && y >= 2 && y <= 4
              ? 'explored'
              : 'visible',
      });

      const incMain = createRecordingCtx();
      drawDungeonViewport(incMain.ctx, beforeView, VIEWPORT.width, VIEWPORT.height, 0, {
        skipPlayerToken: true,
      });
      const staticCanvas = dom.findStaticCanvas();
      expect(staticCanvas).toBeDefined();
      if (staticCanvas === undefined) return;
      const coldFillCount = staticCanvas.ctxHandle.fillRects.length;

      staticCanvas.ctxHandle.resetLogs();
      drawDungeonViewport(incMain.ctx, afterView, VIEWPORT.width, VIEWPORT.height, 0.1, {
        skipPlayerToken: true,
      });
      // Incremental patch did strictly fewer fillRects than a full rebuild (no full canvas clear of bufW x bufH)
      const fullBufClear = staticCanvas.ctxHandle.fillRects.find(
        (fr) => fr.x === 0 && fr.y === 0 && fr.w === staticCanvas.width && fr.h === staticCanvas.height,
      );
      expect(fullBufClear, 'incremental step must NOT trigger a full static cache rebuild').toBeUndefined();
      expect(staticCanvas.ctxHandle.fillRects.length).toBeGreaterThan(0);
      expect(staticCanvas.ctxHandle.fillRects.length).toBeLessThan(coldFillCount);

      const incStaticFillRects = staticCanvas.ctxHandle.fillRects.slice();

      // Compare incremental Pass-2 linear-gradient fillRects on every dirty tile against a cold full rebuild!
      const rawTileSize = Math.floor(Math.min((VIEWPORT.width * 0.72) / 9, (VIEWPORT.height * 0.76) / 7));
      const tileSize = Math.max(48, Math.min(64, rawTileSize));
      const pad = tileSize * 2;
      const beforeOriginX = Math.round(VIEWPORT.width * 0.5 - 3.5 * tileSize);
      const beforeOriginY = Math.round(VIEWPORT.height * 0.5 - 3.5 * tileSize);
      const incDrawOriginX = beforeOriginX + pad;
      const incDrawOriginY = beforeOriginY + pad;

      disposeTileCaches();
      dom.canvases.length = 0;
      const coldMain = createRecordingCtx();
      drawDungeonViewport(coldMain.ctx, afterView, VIEWPORT.width, VIEWPORT.height, 0.1, {
        skipPlayerToken: true,
      });
      const coldStatic = dom.findStaticCanvas();
      expect(coldStatic).toBeDefined();
      if (coldStatic === undefined) return;
      const afterOriginX = Math.round(VIEWPORT.width * 0.5 - 4.5 * tileSize);
      const afterOriginY = Math.round(VIEWPORT.height * 0.5 - 3.5 * tileSize);
      const coldDrawOriginX = afterOriginX + pad;
      const coldDrawOriginY = afterOriginY + pad;

      const extractTileLinearGradSigs = (
        fills: readonly RecordedFillRect[],
        tx: number,
        ty: number,
      ): string[] =>
        fills
          .filter(
            (fr) =>
              isLinearGrad(fr.style) &&
              fr.x >= tx - 0.1 &&
              fr.x + fr.w <= tx + tileSize + 0.1 &&
              fr.y >= ty - 0.1 &&
              fr.y + fr.h <= ty + tileSize + 0.1,
          )
          .map((fr) => {
            const g = fr.style as RecordedGradient;
            const stops = g.stops.map((s) => `${s.offset}@${s.color}`).join(',');
            return `${Math.round((fr.x - tx) * 100)},${Math.round((fr.y - ty) * 100)},${Math.round(fr.w * 100)},${Math.round(fr.h * 100)}:${stops}`;
          });

      // Dirty cells covering: exposed wall (5,2), north-shadowed floor (5,3), hidden-bordering floor (6,3), twilight-bordering floor (2,3)
      const checkCoords: readonly (readonly [number, number])[] = [
        [5, 2],
        [5, 3],
        [6, 3],
        [2, 3],
      ];
      for (const [gx, gy] of checkCoords) {
        const incSigs = extractTileLinearGradSigs(
          incStaticFillRects,
          incDrawOriginX + gx * tileSize,
          incDrawOriginY + gy * tileSize,
        );
        const coldSigs = extractTileLinearGradSigs(
          coldStatic.ctxHandle.fillRects,
          coldDrawOriginX + gx * tileSize,
          coldDrawOriginY + gy * tileSize,
        );
        expect(incSigs.length, `dirty tile (${gx},${gy}) must emit gradients`).toBeGreaterThan(0);
        expect(incSigs, `incremental vs cold linear-gradient parity at (${gx},${gy})`).toEqual(coldSigs);

        const target = afterView.cells.find((c) => c.x === gx && c.y === gy);
        expect(target).toBeDefined();
        if (target === undefined) continue;
        const a = createRecordingCtx();
        const b = createRecordingCtx();
        drawCorridorDepthPass(a.ctx, [target], afterView.cells, 9, 7, null, 0, 0, tileSize, 2);
        const lookup = new Map(afterView.cells.map((c) => [`${c.x},${c.y}`, c]));
        drawCorridorDepthPass(b.ctx, [target], null, 9, 7, lookup, 0, 0, tileSize, 2);
        expect(a.commands).toEqual(b.commands);
      }
    } finally {
      dom.restore();
    }
  });

  it('unwinds saveDepth === 0 when ctx throws inside drawCorridorDepthPass and drawDungeonViewport', () => {
    const view = buildRoomGrid(5, 5, 3, {
      playerX: 2,
      playerY: 2,
      fogAt: (x, y) => (x === 4 ? 'hidden' : x === 3 ? 'explored' : 'visible'),
      lanternAt: (x, y) => x === 2 && y === 0,
    });

    for (const throwOn of ['fillRect', 'translate', 'stroke'] as const) {
      const rec = createRecordingCtx({ throwOn });
      expect(() =>
        drawCorridorDepthPass(rec.ctx, view.cells, view.cells, 5, 5, null, 0, 0, 48, 3),
      ).toThrow();
      expect(rec.getSaveDepth(), `drawCorridorDepthPass saveDepth on ${throwOn} throw`).toBe(0);
      expect(rec.getMinSaveDepth()).toBeGreaterThanOrEqual(0);
    }

    // [R87-9] Throwing createLinearGradient degrades cleanly without throwing or leaking saveDepth
    const gradThrowRec = createRecordingCtx({ throwOn: 'createLinearGradient' });
    expect(() =>
      drawCorridorDepthPass(gradThrowRec.ctx, view.cells, view.cells, 5, 5, null, 0, 0, 48, 3),
    ).not.toThrow();
    expect(gradThrowRec.getSaveDepth(), 'drawCorridorDepthPass saveDepth on createLinearGradient throw').toBe(0);
    expect(gradThrowRec.getMinSaveDepth()).toBeGreaterThanOrEqual(0);

    for (const throwOn of ['rect', 'clip', 'fillRect'] as const) {
      const rec = createRecordingCtx({ throwOn, omitDrawImage: true });
      expect(() =>
        drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.2),
      ).toThrow();
      expect(rec.getSaveDepth(), `drawDungeonViewport saveDepth on ${throwOn} throw`).toBe(0);
      expect(rec.getMinSaveDepth()).toBeGreaterThanOrEqual(0);
    }
  });

  it('[RedTeam P1] degrades cleanly without throwing when ctx.createLinearGradient is omitted, returns null, or lacks addColorStop while preserving wall rims and doorway sills', () => {
    const tileSize = 48;
    // Exposed wall + corridor doorway + visible/explored/hidden borders across 5x4 grid
    const width = 5;
    const height = 4;
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const isCorr = y === 2 && (x === 1 || x === 2);
        const isRoom = x >= 3 && x <= 4 && y >= 1 && y <= 3;
        const walkable = isCorr || isRoom;
        const fog: FogState =
          x === 0 && y === 2
            ? 'hidden'
            : x === 3 && y === 2
              ? 'explored'
              : 'visible';
        cells.push(
          makeCell(x, y, walkable, fog, {
            isCorridor: isCorr ? true : isRoom ? false : undefined,
          }),
        );
      }
    }
    const exposedWall = cells[1 * width + 1]; // wall at (1,1) above walkable corridor (1,2)
    const doorwayCorridor = cells[2 * width + 2]; // horizontal corridor at (2,2) bordering explored room mouth (3,2)
    expect(exposedWall).toBeDefined();
    expect(doorwayCorridor).toBeDefined();

    const view: DungeonRenderView = {
      floor: 2,
      width,
      height,
      playerX: 2,
      playerY: 2,
      cells,
    };

    const mockModes: readonly { readonly label: string; readonly opts: RecordingCtxOptions }[] = [
      { label: 'omitCreateLinearGradient', opts: { omitCreateLinearGradient: true, omitDrawImage: true } },
      { label: 'nullCreateLinearGradient', opts: { nullCreateLinearGradient: true, omitDrawImage: true } },
      { label: 'malformedCreateLinearGradient', opts: { malformedCreateLinearGradient: true, omitDrawImage: true } },
    ];

    for (const mode of mockModes) {
      // 1. Exposed wall in drawCorridorDepthPass: 0 throws, saveDepth === 0, 0 stale gradient fills, moonlit rim STILL strokes
      const wallRec = createRecordingCtx(mode.opts);
      if (exposedWall !== undefined) {
        expect(
          () => drawCorridorDepthPass(wallRec.ctx, [exposedWall], cells, width, height, null, 0, 0, tileSize, 2),
          `${mode.label}: exposed wall drawCorridorDepthPass must not throw`,
        ).not.toThrow();
      }
      expect(wallRec.getSaveDepth(), `${mode.label}: wall saveDepth`).toBe(0);
      expect(wallRec.getMinSaveDepth(), `${mode.label}: wall minSaveDepth`).toBeGreaterThanOrEqual(0);
      expect(
        wallRec.fillRects,
        `${mode.label}: exposed wall must skip southFacade gradient fill without leaking stale fillStyle`,
      ).toHaveLength(0);
      expect(
        wallRec.strokes.length,
        `${mode.label}: exposed wall moonlit rim must still render`,
      ).toBeGreaterThanOrEqual(1);

      // 2. Doorway corridor tile in drawCorridorDepthPass: 0 throws, saveDepth === 0, doorway threshold sill STILL paints
      const doorRec = createRecordingCtx(mode.opts);
      if (doorwayCorridor !== undefined) {
        expect(
          () => drawCorridorDepthPass(doorRec.ctx, [doorwayCorridor], cells, width, height, null, 0, 0, tileSize, 2),
          `${mode.label}: doorway corridor drawCorridorDepthPass must not throw`,
        ).not.toThrow();
      }
      expect(doorRec.getSaveDepth(), `${mode.label}: doorway saveDepth`).toBe(0);
      expect(doorRec.getMinSaveDepth(), `${mode.label}: doorway minSaveDepth`).toBeGreaterThanOrEqual(0);
      expect(
        doorRec.fillRects.some((fr) => typeof fr.style === 'string'),
        `${mode.label}: doorway sill solid substrate/backing must still render`,
      ).toBe(true);
      expect(
        doorRec.strokes.length,
        `${mode.label}: doorway sill relief strokes must still render`,
      ).toBeGreaterThanOrEqual(1);

      // 3. Full drawDungeonViewport on mixed wall/corridor/fog scene:
      //    Default call (WITH Pass 5 drawPlayerToken + cloak fallback) AND skipPlayerToken call
      const vpDefaultRec = createRecordingCtx(mode.opts);
      expect(
        () => drawDungeonViewport(vpDefaultRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.3),
        `${mode.label}: default drawDungeonViewport (with Pass 5 player token) must not throw`,
      ).not.toThrow();
      expect(vpDefaultRec.getSaveDepth(), `${mode.label}: default viewport saveDepth`).toBe(0);
      expect(vpDefaultRec.getMinSaveDepth(), `${mode.label}: default viewport minSaveDepth`).toBeGreaterThanOrEqual(0);
      expect(
        vpDefaultRec.commands.some((cmd) => cmd.startsWith(`F:${PALETTE.bgPanel}:`)),
        `${mode.label}: Pass 5 player cloak must fall back to solid PALETTE.bgPanel`,
      ).toBe(true);

      const vpSkipRec = createRecordingCtx(mode.opts);
      expect(
        () =>
          drawDungeonViewport(vpSkipRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.3, {
            skipPlayerToken: true,
          }),
        `${mode.label}: drawDungeonViewport (skipPlayerToken) must not throw`,
      ).not.toThrow();
      expect(vpSkipRec.getSaveDepth(), `${mode.label}: skipPlayerToken viewport saveDepth`).toBe(0);
      expect(vpSkipRec.getMinSaveDepth(), `${mode.label}: skipPlayerToken viewport minSaveDepth`).toBeGreaterThanOrEqual(0);
    }
  });

  it('enforces static redlines: zero postfix ! in tiles.ts, zero alloc/template/withAlpha/arrow inside drawCorridorDepthPass, cap = 256, and untouched fog alpha constants', () => {
    expect(EXPLORED_FLOOR_FOG_ALPHA).toBe(0.5);
    expect(EXPLORED_WALL_FOG_ALPHA).toBe(0.3);

    const src = fs.readFileSync(path.resolve('src/render/tiles.ts'), 'utf8');
    expect(src).toContain('const MAX_TILE_LINEAR_GRAD_CACHE = 256;');

    // Zero arrow closures, template literals, inline stop arrays, or withAlpha() between drawCorridorDepthPass and cachedLanternGlowSprite
    const depthStart = src.indexOf('function drawCorridorDepthPass(');
    const depthEnd = src.indexOf('\nlet cachedLanternGlowSprite', depthStart);
    expect(depthStart).toBeGreaterThan(-1);
    expect(depthEnd).toBeGreaterThan(depthStart);
    const depthBody = src.slice(depthStart, depthEnd);
    expect(depthBody).not.toContain('=>');
    expect(depthBody).not.toContain('withAlpha(');
    expect(depthBody).not.toContain('`');
    expect(depthBody).not.toMatch(/\[\s*\[0,\s*withAlpha\(/);

    // Strip comments & strings and confirm zero TypeScript postfix non-null assertions (!)
    let stripped = '';
    let i = 0;
    while (i < src.length) {
      const ch = src[i];
      const next = src[i + 1];
      if (ch === '/' && next === '/') {
        while (i < src.length && src[i] !== '\n') i += 1;
      } else if (ch === '/' && next === '*') {
        i += 2;
        while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
          if (src[i] === '\n') stripped += '\n';
          i += 1;
        }
        i += 2;
      } else if (ch === "'" || ch === '"' || ch === '`') {
        const q = ch;
        stripped += q;
        i += 1;
        while (i < src.length && src[i] !== q) {
          if (src[i] === '\\') {
            i += 2;
            continue;
          }
          if (src[i] === '\n') stripped += '\n';
          i += 1;
        }
        stripped += q;
        i += 1;
      } else {
        stripped += ch ?? '';
        i += 1;
      }
    }
    const postfixBang = /(?:\w|\)|\])!(?!=)/g;
    expect(stripped.match(postfixBang) ?? []).toEqual([]);
  });
});
