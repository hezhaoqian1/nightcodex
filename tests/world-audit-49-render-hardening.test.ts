import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import {
  CHAMBER_FRAMING_PIGMENTS,
  CORRODE_TIDE_ABYSS_FILL,
  SEAL_COURT_CADENCE_FILLET,
  SEAL_COURT_CADENCE_WELL,
  SEAL_COURT_INLAY_PIGMENTS,
  disposeTileCaches,
  drawCorrodeTideOverlay,
  drawDungeonViewport,
  drawSealCourtCadenceOverlay,
  releaseTileFloorCache,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';
const TILE_SIZE = TILE_METRICS.size;

interface Point2D {
  readonly x: number;
  readonly y: number;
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
  readonly cx: number;
  readonly cy: number;
}

interface RecordedOp {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect' | 'drawImage' | 'clip' | 'clearRect';
  readonly style: string;
  readonly alpha: number;
  readonly compositeOp: GlobalCompositeOperation;
  readonly bounds: PathBounds | null;
  readonly clipRects: readonly RecordedRect[];
}

interface RecorderHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly nonFiniteCalls: string[];
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function computePointsBounds(points: readonly Point2D[]): PathBounds | null {
  if (points.length === 0) {
    return null;
  }
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i];
    if (pt === undefined) continue;
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  if (
    !Number.isFinite(minX) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxY)
  ) {
    return null;
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5,
  };
}

function createRecorder(
  opts: {
    readonly omitDrawImage?: boolean;
    readonly onDrawOp?: (op: 'fill' | 'stroke', style: string) => void;
  } = {},
): RecorderHandle {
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
  let pendingPoints: Point2D[] = [];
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
      pendingPoints = [];
      pendingRects = [];
    },
    closePath(): void {
      // no-op
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      pendingPoints.push({ x: x + tx, y: y + ty });
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      pendingPoints.push({ x: x + tx, y: y + ty });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      pendingPoints.push({ x: cpx + tx, y: cpy + ty }, { x: x + tx, y: y + ty });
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
      pendingPoints.push({ x: x + tx, y: y + ty });
    },
    arc(x: number, y: number, r: number): void {
      checkFinite('arc', [x, y, r]);
      pendingPoints.push(
        { x: x + tx - r, y: y + ty - r },
        { x: x + tx + r, y: y + ty + r },
      );
    },
    ellipse(x: number, y: number, rx: number, ry: number): void {
      checkFinite('ellipse', [x, y, rx, ry]);
      pendingPoints.push(
        { x: x + tx - rx, y: y + ty - ry },
        { x: x + tx + rx, y: y + ty + ry },
      );
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      const r: RecordedRect = { x: x + tx, y: y + ty, w, h };
      pendingRects.push(r);
      pendingPoints.push({ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y + r.h });
    },
    clip(): void {
      activeClipRects = pendingRects.slice();
      ops.push({
        op: 'clip',
        style: '<clip>',
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: null,
        clipRects: activeClipRects.slice(),
      });
    },
    fill(): void {
      const style = styleStr(fillStyleVal);
      if (opts.onDrawOp !== undefined) {
        opts.onDrawOp('fill', style);
      }
      ops.push({
        op: 'fill',
        style,
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: computePointsBounds(pendingPoints),
        clipRects: activeClipRects.slice(),
      });
    },
    stroke(): void {
      const style = styleStr(strokeStyleVal);
      if (opts.onDrawOp !== undefined) {
        opts.onDrawOp('stroke', style);
      }
      ops.push({
        op: 'stroke',
        style,
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: computePointsBounds(pendingPoints),
        clipRects: activeClipRects.slice(),
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      const rx = x + tx;
      const ry = y + ty;
      ops.push({
        op: 'fillRect',
        style: styleStr(fillStyleVal),
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: {
          minX: rx,
          maxX: rx + w,
          minY: ry,
          maxY: ry + h,
          cx: rx + w * 0.5,
          cy: ry + h * 0.5,
        },
        clipRects: activeClipRects.slice(),
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      const rx = x + tx;
      const ry = y + ty;
      ops.push({
        op: 'strokeRect',
        style: styleStr(strokeStyleVal),
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: {
          minX: rx,
          maxX: rx + w,
          minY: ry,
          maxY: ry + h,
          cx: rx + w * 0.5,
          cy: ry + h * 0.5,
        },
        clipRects: activeClipRects.slice(),
      });
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
      ops.push({
        op: 'clearRect',
        style: '<clear>',
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: {
          minX: x + tx,
          maxX: x + tx + w,
          minY: y + ty,
          maxY: y + ty + h,
          cx: x + tx + w * 0.5,
          cy: y + ty + h * 0.5,
        },
        clipRects: activeClipRects.slice(),
      });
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
    createPattern(): CanvasPattern {
      return {} as CanvasPattern;
    },
  };

  if (!opts.omitDrawImage) {
    raw.drawImage = (...args: unknown[]): void => {
      const nums: number[] = [];
      for (let i = 1; i < args.length; i += 1) {
        const a = args[i];
        if (typeof a === 'number') nums.push(a);
      }
      checkFinite('drawImage', nums);
      ops.push({
        op: 'drawImage',
        style: '<image>',
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: null,
        clipRects: activeClipRects.slice(),
      });
    };
  }

  Object.defineProperty(raw, ALPHA_PROP, {
    configurable: true,
    enumerable: true,
    get(): number {
      return alphaVal;
    },
    set(v: unknown): void {
      if (typeof v === 'number') {
        checkFinite(ALPHA_PROP, [v]);
        if (Number.isFinite(v) && v >= 0 && v <= 1) {
          alphaVal = v;
        }
      }
    },
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    nonFiniteCalls,
    getSaveDepth: (): number => saveDepth,
    reset: (): void => {
      ops.length = 0;
      nonFiniteCalls.length = 0;
    },
  };
}

interface SpyDomHandle {
  readonly canvases: Array<{
    width: number;
    height: number;
    readonly ctxHandle: RecorderHandle;
  }>;
  readonly restore: () => void;
}

function installSpyDom(): SpyDomHandle {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const canvases: Array<{
    width: number;
    height: number;
    readonly ctxHandle: RecorderHandle;
  }> = [];

  (globalThis as Record<string, unknown>).document = {
    createElement(tag: string): unknown {
      if (tag !== 'canvas') {
        return {};
      }
      const ctxHandle = createRecorder();
      const entry = {
        width: 0,
        height: 0,
        ctxHandle,
        getContext(kind: string): CanvasRenderingContext2D | null {
          return kind === '2d' ? ctxHandle.ctx : null;
        },
      };
      canvases.push(entry);
      return entry;
    },
  };

  return {
    canvases,
    restore: (): void => {
      if (prevDoc === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = prevDoc;
      }
    },
  };
}

function makeCell(
  x: number,
  y: number,
  overrides: {
    walkable?: boolean;
    fog?: FogState;
    marker?: RoomMarker;
    hasLantern?: boolean;
    isCorridor?: boolean;
    framingMarker?: DungeonRenderCell['framingMarker'];
  } = {},
): DungeonRenderCell {
  const cell: {
    x: number;
    y: number;
    walkable: boolean;
    fog: FogState;
    marker: RoomMarker;
    hasLantern: boolean;
    isCorridor?: boolean;
    framingMarker?: DungeonRenderCell['framingMarker'];
  } = {
    x,
    y,
    walkable: overrides.walkable ?? true,
    fog: overrides.fog ?? 'visible',
    marker: overrides.marker ?? 'none',
    hasLantern: overrides.hasLantern ?? false,
  };
  if (overrides.isCorridor !== undefined) {
    cell.isCorridor = overrides.isCorridor;
  }
  if (overrides.framingMarker !== undefined) {
    cell.framingMarker = overrides.framingMarker;
  }
  return cell;
}

function asRawFramingMarker(raw: string): DungeonRenderCell['framingMarker'] {
  return raw as unknown as DungeonRenderCell['framingMarker'];
}

let activeDom: SpyDomHandle | null = null;

afterEach(() => {
  releaseTileFloorCache();
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// 1. [WORLD-AUD-49.1][P1] 3F Framing Code 7 Collision Fix (4-Bit Framing Field)
// =============================================================================

describe('[WORLD-AUD-49.1][P1] 3F drawSealCourtCadenceOverlay framing code 7 vs 8 separation', () => {
  const nonExitOtherMarkers = ['entrance', 'secret', 'encounter', 'trap'] as const;

  it('49.1a: 3F { marker: "vault", framingMarker: "entrance"|"secret"|"encounter"|"trap" } emits 1 bronze bezel & 1 well (matches standalone, never hijacked to "exit")', () => {
    for (const useDom of [false, true]) {
      for (const nonGrid of [false, true]) {
        for (const nonExitFraming of nonExitOtherMarkers) {
          disposeTileCaches();
          if (activeDom !== null) {
            activeDom.restore();
            activeDom = null;
          }
          if (useDom) {
            activeDom = installSpyDom();
          }

          const vaultCell = makeCell(3, 3, {
            walkable: true,
            fog: 'visible',
            marker: 'vault',
            framingMarker: asRawFramingMarker(nonExitFraming),
            isCorridor: false,
          });

          const standaloneRec = createRecorder();
          drawSealCourtCadenceOverlay(
            standaloneRec.ctx,
            [vaultCell],
            0,
            0,
            TILE_SIZE,
            FLOOR_THEMES[3],
            0.5,
            undefined,
            undefined,
            VIEWPORT.width,
            VIEWPORT.height,
          );
          const standaloneBezels = standaloneRec.ops.filter(
            (o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET,
          );
          expect(
            standaloneBezels,
            `49.1a standalone vault+framing:${nonExitFraming} emits 1 cadence bezel (#351B03)`,
          ).toHaveLength(1);

          const cells: DungeonRenderCell[] = nonGrid
            ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
            : [];
          for (let y = 0; y < 7; y += 1) {
            for (let x = 0; x < 7; x += 1) {
              if (x === 3 && y === 3) {
                cells.push(vaultCell);
              } else {
                cells.push(makeCell(x, y, { walkable: false, fog: 'visible' }));
              }
            }
          }
          const view3F: DungeonRenderView = {
            floor: 3,
            width: 7,
            height: 7,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells,
          };

          const vpRec = createRecorder({ omitDrawImage: !useDom });
          // Frame 1 (cold)
          drawDungeonViewport(vpRec.ctx, view3F, VIEWPORT.width, VIEWPORT.height, 0.5, {
            skipPlayerToken: true,
          });
          expect(vpRec.getSaveDepth()).toBe(0);
          expect(vpRec.nonFiniteCalls).toHaveLength(0);
          expect(
            vpRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET),
            `49.1a F1 viewport vault+framing:${nonExitFraming} useDom=${String(useDom)} nonGrid=${String(nonGrid)} emits 1 cadence bezel (#351B03)`,
          ).toHaveLength(1);

          // Frame 2 (same-ref cache hit)
          vpRec.reset();
          drawDungeonViewport(vpRec.ctx, view3F, VIEWPORT.width, VIEWPORT.height, 0.6, {
            skipPlayerToken: true,
          });
          expect(vpRec.getSaveDepth()).toBe(0);
          expect(
            vpRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET),
            `49.1a F2 cache-hit viewport vault+framing:${nonExitFraming} useDom=${String(useDom)} nonGrid=${String(nonGrid)} emits 1 cadence bezel`,
          ).toHaveLength(1);
        }

        // Negative control: { marker: 'vault', framingMarker: 'exit' } STILL excluded (0 bezels, 0 wells)
        disposeTileCaches();
        const exitCells: DungeonRenderCell[] = nonGrid
          ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
          : [];
        for (let y = 0; y < 7; y += 1) {
          for (let x = 0; x < 7; x += 1) {
            if (x === 3 && y === 3) {
              exitCells.push(
                makeCell(x, y, {
                  walkable: true,
                  fog: 'visible',
                  marker: 'vault',
                  framingMarker: asRawFramingMarker('exit'),
                  isCorridor: false,
                }),
              );
            } else {
              exitCells.push(makeCell(x, y, { walkable: false, fog: 'visible' }));
            }
          }
        }
        const negRec = createRecorder({ omitDrawImage: !useDom });
        drawDungeonViewport(
          negRec.ctx,
          {
            floor: 3,
            width: 7,
            height: 7,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells: exitCells,
          },
          VIEWPORT.width,
          VIEWPORT.height,
          0.5,
          { skipPlayerToken: true },
        );
        expect(
          negRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET),
          `49.1a negative control vault+framing:exit useDom=${String(useDom)} nonGrid=${String(nonGrid)} emits 0 bezels`,
        ).toHaveLength(0);
        expect(
          negRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL),
          `49.1a negative control vault+framing:exit useDom=${String(useDom)} nonGrid=${String(nonGrid)} emits 0 wells`,
        ).toHaveLength(0);
      }
    }
  });

  it('49.1b: 3F wall sconce { marker: "none", framingMarker: "secret"|"entrance"|"encounter"|"trap", hasLantern: true } projects 1 well + 1 bezel onto south floor (1,2), while "exit" emits 0', () => {
    for (const useDom of [false, true]) {
      for (const nonGrid of [false, true]) {
        for (const nonExitFraming of nonExitOtherMarkers) {
          disposeTileCaches();
          if (activeDom !== null) {
            activeDom.restore();
            activeDom = null;
          }
          if (useDom) {
            activeDom = installSpyDom();
          }

          const sconceCell = makeCell(1, 1, {
            walkable: false,
            fog: 'visible',
            marker: 'none',
            framingMarker: asRawFramingMarker(nonExitFraming),
            hasLantern: true,
          });
          const southFloor = makeCell(1, 2, {
            walkable: true,
            fog: 'visible',
            marker: 'none',
            isCorridor: false,
          });

          const standaloneRec = createRecorder();
          drawSealCourtCadenceOverlay(
            standaloneRec.ctx,
            [southFloor],
            0,
            0,
            TILE_SIZE,
            FLOOR_THEMES[3],
            0.5,
            undefined,
            undefined,
            VIEWPORT.width,
            VIEWPORT.height,
            [sconceCell],
          );
          expect(
            standaloneRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL),
            `49.1b standalone wall sconce framing:${nonExitFraming} emits 1 well`,
          ).toHaveLength(1);
          expect(
            standaloneRec.ops.filter(
              (o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET,
            ),
            `49.1b standalone wall sconce framing:${nonExitFraming} emits 1 bezel`,
          ).toHaveLength(1);

          const cells: DungeonRenderCell[] = nonGrid
            ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
            : [];
          for (let y = 0; y < 5; y += 1) {
            for (let x = 0; x < 5; x += 1) {
              if (x === 1 && y === 1) {
                cells.push(sconceCell);
              } else if (x === 1 && y === 2) {
                cells.push(southFloor);
              } else {
                cells.push(makeCell(x, y, { walkable: false, fog: 'visible' }));
              }
            }
          }
          const view3F: DungeonRenderView = {
            floor: 3,
            width: 5,
            height: 5,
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
            vpRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL),
            `49.1b F1 viewport sconce framing:${nonExitFraming} useDom=${String(useDom)} nonGrid=${String(nonGrid)} emits 1 well`,
          ).toHaveLength(1);
          expect(
            vpRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET),
            `49.1b F1 viewport sconce framing:${nonExitFraming} useDom=${String(useDom)} nonGrid=${String(nonGrid)} emits 1 bezel`,
          ).toHaveLength(1);
        }

        // Negative control: wall sconce framingMarker: 'exit' still emits 0 wells + 0 bezels
        disposeTileCaches();
        const exitCells: DungeonRenderCell[] = nonGrid
          ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
          : [];
        for (let y = 0; y < 5; y += 1) {
          for (let x = 0; x < 5; x += 1) {
            if (x === 1 && y === 1) {
              exitCells.push(
                makeCell(x, y, {
                  walkable: false,
                  fog: 'visible',
                  marker: 'none',
                  framingMarker: asRawFramingMarker('exit'),
                  hasLantern: true,
                }),
              );
            } else if (x === 1 && y === 2) {
              exitCells.push(
                makeCell(x, y, {
                  walkable: true,
                  fog: 'visible',
                  marker: 'none',
                  isCorridor: false,
                }),
              );
            } else {
              exitCells.push(makeCell(x, y, { walkable: false, fog: 'visible' }));
            }
          }
        }
        const exitRec = createRecorder({ omitDrawImage: !useDom });
        drawDungeonViewport(
          exitRec.ctx,
          {
            floor: 3,
            width: 5,
            height: 5,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells: exitCells,
          },
          VIEWPORT.width,
          VIEWPORT.height,
          0.5,
          { skipPlayerToken: true },
        );
        expect(
          exitRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL),
          `49.1b wall sconce framing:exit emits 0 wells`,
        ).toHaveLength(0);
        expect(
          exitRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET),
          `49.1b wall sconce framing:exit emits 0 bezels`,
        ).toHaveLength(0);
      }
    }
  });

  it('49.1c: 3F unmarked floor { marker: "none", framingMarker: "secret" } adjacent to vault emits 3x3 vault apron (#401802) AND static cache dirty-transitions "secret" <-> "exit" <-> undefined cleanly', () => {
    const vaultApron3F = SEAL_COURT_INLAY_PIGMENTS.vault.apron;
    expect(vaultApron3F).toBe('#401802');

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

        const build3FGrid = (
          targetFraming: DungeonRenderCell['framingMarker'],
          sconceFraming: DungeonRenderCell['framingMarker'],
        ): DungeonRenderCell[] => {
          const list: DungeonRenderCell[] = nonGrid
            ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
            : [];
          for (let y = 0; y < 7; y += 1) {
            for (let x = 0; x < 7; x += 1) {
              if (x === 3 && y === 3) {
                list.push(
                  makeCell(x, y, {
                    walkable: true,
                    fog: 'visible',
                    marker: 'vault',
                    isCorridor: false,
                  }),
                );
              } else if (x === 4 && y === 3) {
                list.push(
                  makeCell(x, y, {
                    walkable: true,
                    fog: 'visible',
                    marker: 'none',
                    framingMarker: targetFraming,
                    isCorridor: false,
                  }),
                );
              } else if (x === 1 && y === 1) {
                list.push(
                  makeCell(x, y, {
                    walkable: false,
                    fog: 'visible',
                    marker: 'none',
                    framingMarker: sconceFraming,
                    hasLantern: true,
                  }),
                );
              } else if (x === 1 && y === 2) {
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

        // Standalone reference for target (4,3) with framingMarker: 'secret'
        const standaloneCells = [
          makeCell(3, 3, { walkable: true, fog: 'visible', marker: 'vault', isCorridor: false }),
          makeCell(4, 3, {
            walkable: true,
            fog: 'visible',
            marker: 'none',
            framingMarker: asRawFramingMarker('secret'),
            isCorridor: false,
          }),
        ];
        const standaloneRec = createRecorder();
        drawSealCourtCadenceOverlay(
          standaloneRec.ctx,
          standaloneCells,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[3],
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(
          standaloneRec.ops.filter((o) => o.op === 'fill' && o.style === vaultApron3F),
          '49.1c standalone target {marker:"none",framingMarker:"secret"} emits 1 vault apron (#401802)',
        ).toHaveLength(1);

        // Frame 1: target (4,3) & sconce (1,1) carry framingMarker: 'secret'
        const vpRec = createRecorder({ omitDrawImage: !useDom });
        drawDungeonViewport(
          vpRec.ctx,
          {
            floor: 3,
            width: 7,
            height: 7,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells: build3FGrid(asRawFramingMarker('secret'), asRawFramingMarker('secret')),
          },
          VIEWPORT.width,
          VIEWPORT.height,
          0.5,
          { skipPlayerToken: true },
        );
        expect(vpRec.getSaveDepth()).toBe(0);
        expect(
          vpRec.ops.filter((o) => o.op === 'fill' && o.style === vaultApron3F),
          `49.1c F1 secret useDom=${String(useDom)} nonGrid=${String(nonGrid)} emits 1 vault apron (#401802)`,
        ).toHaveLength(1);
        // Wall sconce projection onto plain south floor (1,2) emits 1 bronze cadence well + 1 bezel (vault emits bezel only -> 2 bezels total)
        expect(
          vpRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL),
          `49.1c F1 secret emits 1 cadence well (from wall sconce projection onto (1,2))`,
        ).toHaveLength(1);
        expect(
          vpRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET),
          `49.1c F1 secret emits 2 cadence bezels (vault + sconce)`,
        ).toHaveLength(2);

        // Frame 2: dirty transition 'secret' -> 'exit' (must NOT hash-collide with Frame 1!)
        vpRec.reset();
        drawDungeonViewport(
          vpRec.ctx,
          {
            floor: 3,
            width: 7,
            height: 7,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells: build3FGrid(asRawFramingMarker('exit'), asRawFramingMarker('exit')),
          },
          VIEWPORT.width,
          VIEWPORT.height,
          0.6,
          { skipPlayerToken: true },
        );
        expect(vpRec.getSaveDepth()).toBe(0);
        expect(
          vpRec.ops.filter((o) => o.op === 'fill' && o.style === vaultApron3F),
          `49.1c F2 transition secret->exit useDom=${String(useDom)} nonGrid=${String(nonGrid)} drops vault apron to 0`,
        ).toHaveLength(0);
        expect(
          vpRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL),
          `49.1c F2 transition secret->exit drops sconce well to 0`,
        ).toHaveLength(0);
        expect(
          vpRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET),
          `49.1c F2 transition secret->exit drops sconce bezel (only vault bezel remains = 1)`,
        ).toHaveLength(1);

        // Frame 3: dirty transition 'exit' -> 'secret' (must restore vault apron + sconce well!)
        vpRec.reset();
        drawDungeonViewport(
          vpRec.ctx,
          {
            floor: 3,
            width: 7,
            height: 7,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells: build3FGrid(asRawFramingMarker('secret'), asRawFramingMarker('secret')),
          },
          VIEWPORT.width,
          VIEWPORT.height,
          0.7,
          { skipPlayerToken: true },
        );
        expect(vpRec.getSaveDepth()).toBe(0);
        expect(
          vpRec.ops.filter((o) => o.op === 'fill' && o.style === vaultApron3F),
          `49.1c F3 transition exit->secret useDom=${String(useDom)} nonGrid=${String(nonGrid)} restores vault apron to 1`,
        ).toHaveLength(1);
        expect(
          vpRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL),
          `49.1c F3 transition exit->secret restores sconce well to 1`,
        ).toHaveLength(1);
        expect(
          vpRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET),
          `49.1c F3 transition exit->secret restores sconce bezel (2 bezels total)`,
        ).toHaveLength(2);
      }
    }

    // 2F static-cache dirty transition 'secret' (code 8) <-> undefined (code 0):
    // Verifies bit 3 of framingCode is mixed into all 3 static-cache hash sites so code 8 NEVER collides with code 0!
    disposeTileCaches();
    activeDom = installSpyDom();
    const vaultApron2F = CHAMBER_FRAMING_PIGMENTS[2].vault.apron;
    const build2F = (targetFraming: DungeonRenderCell['framingMarker']): DungeonRenderCell[] => {
      const list: DungeonRenderCell[] = [];
      for (let y = 0; y < 7; y += 1) {
        for (let x = 0; x < 7; x += 1) {
          if (x === 3 && y === 3) {
            list.push(
              makeCell(x, y, { walkable: true, fog: 'visible', marker: 'vault', isCorridor: false }),
            );
          } else if (x === 4 && y === 3) {
            list.push(
              makeCell(x, y, {
                walkable: true,
                fog: 'visible',
                marker: 'none',
                framingMarker: targetFraming,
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

    const vp2F = createRecorder();
    drawDungeonViewport(
      vp2F.ctx,
      {
        floor: 2,
        width: 7,
        height: 7,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: build2F(asRawFramingMarker('secret')),
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.5,
      { skipPlayerToken: true },
    );
    expect(
      vp2F.ops.filter((o) => o.op === 'fill' && o.style === vaultApron2F),
      '49.1c 2F F1 framingMarker:secret excludes (4,3) -> 0 vault aprons',
    ).toHaveLength(0);

    vp2F.reset();
    drawDungeonViewport(
      vp2F.ctx,
      {
        floor: 2,
        width: 7,
        height: 7,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: build2F(undefined),
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.6,
      { skipPlayerToken: true },
    );
    expect(
      vp2F.ops.filter((o) => o.op === 'fill' && o.style === vaultApron2F),
      '49.1c 2F F2 secret->undefined busts static cache hash (code 8 != code 0) -> 1 vault apron',
    ).toHaveLength(1);

    vp2F.reset();
    drawDungeonViewport(
      vp2F.ctx,
      {
        floor: 2,
        width: 7,
        height: 7,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: build2F(asRawFramingMarker('secret')),
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.7,
      { skipPlayerToken: true },
    );
    expect(
      vp2F.ops.filter((o) => o.op === 'fill' && o.style === vaultApron2F),
      '49.1c 2F F3 undefined->secret busts static cache hash -> 0 vault aprons',
    ).toHaveLength(0);
  });
});

// =============================================================================
// 2. [WORLD-AUD-49.2][P1] Guarded Corrode Tide Coord Reads (Zero Post-Snapshot Reads)
// =============================================================================

describe('[WORLD-AUD-49.2][P1] 4F corrodeTide zero unguarded cell.x/cell.y re-reads', () => {
  interface HostileCoordCellHandle {
    readonly cell: DungeonRenderCell;
    readonly getXReads: () => number;
    readonly getYReads: () => number;
    readonly resetCounts: () => void;
  }

  function makeHostileCoordCell(
    xVal: number,
    yVal: number,
    opts: {
      readonly fog?: FogState;
      readonly marker?: RoomMarker;
      readonly throwXAt?: number;
      readonly throwYAt?: number;
      readonly sticky?: boolean;
      readonly isCorridor?: boolean;
    } = {},
  ): HostileCoordCellHandle {
    let xReads = 0;
    let yReads = 0;
    const sticky = opts.sticky ?? true;
    const obj: Record<string, unknown> = {
      walkable: true,
      fog: opts.fog ?? 'visible',
      marker: opts.marker ?? 'none',
      hasLantern: false,
    };
    if (opts.isCorridor !== undefined) {
      obj.isCorridor = opts.isCorridor;
    }
    Object.defineProperty(obj, 'x', {
      configurable: true,
      enumerable: true,
      get(): number {
        xReads += 1;
        if (
          opts.throwXAt !== undefined &&
          (sticky ? xReads >= opts.throwXAt : xReads === opts.throwXAt)
        ) {
          throw new Error(`hostile cell.x getter throw at read #${xReads}`);
        }
        return xVal;
      },
    });
    Object.defineProperty(obj, 'y', {
      configurable: true,
      enumerable: true,
      get(): number {
        yReads += 1;
        if (
          opts.throwYAt !== undefined &&
          (sticky ? yReads >= opts.throwYAt : yReads === opts.throwYAt)
        ) {
          throw new Error(`hostile cell.y getter throw at read #${yReads}`);
        }
        return yVal;
      },
    });
    return {
      cell: obj as unknown as DungeonRenderCell,
      getXReads: (): number => xReads,
      getYReads: (): number => yReads,
      resetCounts: (): void => {
        xReads = 0;
        yReads = 0;
      },
    };
  }

  function buildCorrode4FView(
    phase: CorrodeTideRenderState['phase'],
    visibleHandle: HostileCoordCellHandle,
    exploredHandle: HostileCoordCellHandle,
    opts: {
      readonly nonGrid?: boolean;
      readonly floor?: 1 | 4;
      readonly includeAdjacentVisible?: boolean;
    } = {},
  ): DungeonRenderView {
    const W = 6;
    const H = 6;
    const floodedMask = new Array<boolean>(W * H).fill(false);
    floodedMask[2 * W + 2] = true; // visible target (2,2)
    floodedMask[2 * W + 3] = true; // adjacent visible (3,2) for connected surge mask
    floodedMask[3 * W + 2] = true; // explored flooded tile (2,3)

    const cells: DungeonRenderCell[] = opts.nonGrid
      ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
      : [];
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        if (x === 2 && y === 2) {
          cells.push(visibleHandle.cell);
        } else if (x === 2 && y === 3) {
          cells.push(exploredHandle.cell);
        } else if (x === 3 && y === 2 && (opts.includeAdjacentVisible ?? true)) {
          cells.push(
            makeCell(x, y, {
              walkable: true,
              fog: 'visible',
              marker: 'none',
              isCorridor: false,
            }),
          );
        } else {
          cells.push(makeCell(x, y, { walkable: false, fog: 'visible' }));
        }
      }
    }
    return {
      floor: opts.floor ?? 4,
      width: W,
      height: H,
      playerX: Number.NaN,
      playerY: Number.NaN,
      cells,
      corrodeTide: {
        phase,
        floodedMask,
      },
    };
  }

  it('49.2a: 4F corrodeTide ("surge"|"warning"|"calm" + explored + static-sealed vault) survives hostile cell.x/cell.y throwing at reads #2..#10 with 0 uncaught throws & saveDepth === 0', () => {
    const phases: readonly CorrodeTideRenderState['phase'][] = ['surge', 'warning', 'calm'];
    for (const phase of phases) {
      for (const nonGrid of [false, true]) {
        for (const axis of ['x', 'y'] as const) {
          for (let throwAt = 2; throwAt <= 10; throwAt += 1) {
            for (const sticky of [true, false]) {
              disposeTileCaches();
              const visHostile = makeHostileCoordCell(2, 2, {
                fog: 'visible',
                marker: phase === 'surge' ? 'vault' : 'none',
                isCorridor: false,
                throwXAt: axis === 'x' ? throwAt : undefined,
                throwYAt: axis === 'y' ? throwAt : undefined,
                sticky,
              });
              const expHostile = makeHostileCoordCell(2, 3, {
                fog: 'explored',
                marker: 'vault',
                isCorridor: false,
                throwXAt: axis === 'x' ? throwAt : undefined,
                throwYAt: axis === 'y' ? throwAt : undefined,
                sticky,
              });
              const view = buildCorrode4FView(phase, visHostile, expHostile, { nonGrid });
              const rec = createRecorder({ omitDrawImage: true });

              expect(
                () =>
                  drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.5, {
                    skipPlayerToken: true,
                  }),
                `49.2a phase=${phase} nonGrid=${String(nonGrid)} axis=${axis} throwAt=${throwAt} sticky=${String(sticky)} must not throw`,
              ).not.toThrow();
              expect(
                rec.getSaveDepth(),
                `49.2a phase=${phase} axis=${axis} throwAt=${throwAt} balanced saveDepth`,
              ).toBe(0);
              expect(
                rec.nonFiniteCalls,
                `49.2a phase=${phase} axis=${axis} throwAt=${throwAt} zero non-finite calls`,
              ).toHaveLength(0);
            }
          }
        }
      }

      // Also verify DOM offscreen static-cache path (Frame 1 build + Frame 2 cache-hit) & 4-way doorway fallback wedges
      for (let throwAt = 2; throwAt <= 6; throwAt += 1) {
        disposeTileCaches();
        if (activeDom !== null) {
          activeDom.restore();
          activeDom = null;
        }
        activeDom = installSpyDom();
        // Build a 4-way doorway corridor cross centered on (2,2) so edgeMask === 15 triggers corner fallback wedges
        const W = 5;
        const H = 5;
        const mask = new Array<boolean>(W * H).fill(false);
        mask[2 * W + 2] = true;
        const visCross = makeHostileCoordCell(2, 2, {
          fog: 'visible',
          marker: 'vault',
          isCorridor: true,
          throwXAt: throwAt,
          throwYAt: throwAt,
          sticky: true,
        });
        const expCross = makeHostileCoordCell(2, 3, {
          fog: 'explored',
          marker: 'vault',
          isCorridor: false,
          throwXAt: throwAt,
          throwYAt: throwAt,
          sticky: true,
        });
        mask[3 * W + 2] = true;
        const cells: DungeonRenderCell[] = [];
        for (let y = 0; y < H; y += 1) {
          for (let x = 0; x < W; x += 1) {
            if (x === 2 && y === 2) {
              cells.push(visCross.cell);
            } else if (x === 2 && y === 3) {
              cells.push(expCross.cell);
            } else if ((x === 2 && y === 1) || (x === 1 && y === 2) || (x === 3 && y === 2)) {
              cells.push(
                makeCell(x, y, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false }),
              );
            } else {
              cells.push(makeCell(x, y, { walkable: false, fog: 'visible' }));
            }
          }
        }
        const domView: DungeonRenderView = {
          floor: 4,
          width: W,
          height: H,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells,
          corrodeTide: { phase, floodedMask: mask },
        };
        const domRec = createRecorder();
        expect(
          () =>
            drawDungeonViewport(domRec.ctx, domView, VIEWPORT.width, VIEWPORT.height, 0.5, {
              skipPlayerToken: true,
            }),
          `49.2a DOM F1 phase=${phase} throwAt=${throwAt} must not throw`,
        ).not.toThrow();
        expect(domRec.getSaveDepth()).toBe(0);
        expect(
          () =>
            drawDungeonViewport(domRec.ctx, domView, VIEWPORT.width, VIEWPORT.height, 0.6, {
              skipPlayerToken: true,
            }),
          `49.2a DOM F2 cache-hit phase=${phase} throwAt=${throwAt} must not throw`,
        ).not.toThrow();
        expect(domRec.getSaveDepth()).toBe(0);
      }
    }
  });

  it('49.2b: cell.x/cell.y read counts are strictly bounded across all 3 phases + explored (0 reads during all 5 draw sub-passes & <= 1 read in corrodeTide itself)', () => {
    const phases: readonly CorrodeTideRenderState['phase'][] = ['surge', 'warning', 'calm'];
    const tideAccentMid = FLOOR_THEMES[4].palette.accentMid;
    const tideAccentBright = FLOOR_THEMES[4].palette.accentBright;

    for (const phase of phases) {
      // 1. Standalone drawCorrodeTideOverlay: <= 1 total read of cell.x / cell.y and 0 during draw ops
      disposeTileCaches();
      const stVis = makeHostileCoordCell(2, 2, {
        fog: 'visible',
        marker: 'vault',
        isCorridor: false,
        throwXAt: 2,
        throwYAt: 2,
      });
      const stExp = makeHostileCoordCell(2, 3, {
        fog: 'explored',
        marker: 'none',
        isCorridor: false,
        throwXAt: 2,
        throwYAt: 2,
      });
      const W = 6;
      const H = 6;
      const mask = new Array<boolean>(W * H).fill(false);
      mask[2 * W + 2] = true;
      mask[2 * W + 3] = true;
      mask[3 * W + 2] = true;
      const stAdj = makeCell(3, 2, { walkable: true, fog: 'visible', marker: 'none' });
      let drawOpSawExtraReads = false;
      let readsAtFirstDrawOpX = -1;
      let readsAtFirstDrawOpY = -1;
      const stRec = createRecorder({
        onDrawOp: (): void => {
          if (readsAtFirstDrawOpX < 0) {
            readsAtFirstDrawOpX = stVis.getXReads();
            readsAtFirstDrawOpY = stVis.getYReads();
          } else if (
            stVis.getXReads() !== readsAtFirstDrawOpX ||
            stVis.getYReads() !== readsAtFirstDrawOpY
          ) {
            drawOpSawExtraReads = true;
          }
        },
      });
      expect(() =>
        drawCorrodeTideOverlay(
          stRec.ctx,
          { phase, floodedMask: mask },
          W,
          H,
          [stVis.cell, stAdj, stExp.cell],
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[4],
          0.5,
        ),
      ).not.toThrow();
      expect(stRec.getSaveDepth()).toBe(0);
      expect(stVis.getXReads(), `49.2b standalone ${phase} visible x reads <= 1`).toBeLessThanOrEqual(
        1,
      );
      expect(stVis.getYReads(), `49.2b standalone ${phase} visible y reads <= 1`).toBeLessThanOrEqual(
        1,
      );
      expect(stExp.getXReads(), `49.2b standalone ${phase} explored x reads <= 1`).toBeLessThanOrEqual(
        1,
      );
      expect(stExp.getYReads(), `49.2b standalone ${phase} explored y reads <= 1`).toBeLessThanOrEqual(
        1,
      );
      expect(drawOpSawExtraReads, `49.2b standalone ${phase} 0 reads during draw sub-passes`).toBe(
        false,
      );

      // 2. 4F baseline (corrodeTide: undefined) vs 4F with corrodeTide ({ phase, floodedMask }):
      //    Exact delta attributed to the ENTIRE corrodeTide pipeline (collection + doorway + connected mask +
      //    all 5 draw sub-passes + deferred static room seal redraw) MUST be <= 1 read per cell!
      disposeTileCaches();
      const baseVis4 = makeHostileCoordCell(2, 2, {
        fog: 'visible',
        marker: 'vault',
        isCorridor: false,
      });
      const baseExp4 = makeHostileCoordCell(2, 3, {
        fog: 'explored',
        marker: 'vault',
        isCorridor: false,
      });
      const baseView4 = buildCorrode4FView(phase, baseVis4, baseExp4, { floor: 4 });
      const baseNoTideView: DungeonRenderView = {
        floor: baseView4.floor,
        width: baseView4.width,
        height: baseView4.height,
        playerX: baseView4.playerX,
        playerY: baseView4.playerY,
        cells: baseView4.cells,
      };
      const baseRec = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(baseRec.ctx, baseNoTideView, VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      const baselineVisX = baseVis4.getXReads();
      const baselineVisY = baseVis4.getYReads();
      const baselineExpX = baseExp4.getXReads();
      const baselineExpY = baseExp4.getYReads();

      // 3. Full 4F viewport with corrodeTide (Pass 1 + Pass 2a-chamber-framing + Pass 2a corrodeTide + deferred seal):
      //    Track reads across tide draw ops (0 increments during all 5 tide draw sub-passes), verify
      //    total reads <= 3 (visible) / <= 2 (explored), and verify corrodeTide delta <= 1!
      disposeTileCaches();
      const vpVis4 = makeHostileCoordCell(2, 2, {
        fog: 'visible',
        marker: 'vault',
        isCorridor: false,
      });
      const vpExp4 = makeHostileCoordCell(2, 3, {
        fog: 'explored',
        marker: 'vault',
        isCorridor: false,
      });
      let tideOpReadDelta = 0;
      let tideFirstX = -1;
      let tideFirstY = -1;
      let tideOpsSeen = 0;
      const rec4 = createRecorder({
        omitDrawImage: true,
        onDrawOp: (_op, style): void => {
          if (
            style.includes(tideAccentMid) ||
            style.includes(CORRODE_TIDE_ABYSS_FILL) ||
            style.includes('rgba(0, 35, 54') ||
            style.includes(tideAccentBright) ||
            style.includes('rgba(208, 198, 107') ||
            style.includes('rgba(105, 114, 54')
          ) {
            tideOpsSeen += 1;
            if (tideFirstX < 0) {
              tideFirstX = vpVis4.getXReads();
              tideFirstY = vpVis4.getYReads();
            } else {
              tideOpReadDelta +=
                vpVis4.getXReads() - tideFirstX + (vpVis4.getYReads() - tideFirstY);
            }
          }
        },
      });
      const view4 = buildCorrode4FView(phase, vpVis4, vpExp4, { floor: 4 });
      drawDungeonViewport(rec4.ctx, view4, VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      expect(rec4.getSaveDepth()).toBe(0);
      expect(tideOpsSeen, `49.2b 4F ${phase} actually executed tide draw sub-passes`).toBeGreaterThan(
        0,
      );
      expect(
        tideOpReadDelta,
        `49.2b 4F ${phase} incurs 0 cell.x/cell.y reads across all tide draw sub-passes`,
      ).toBe(0);
      expect(
        vpVis4.getXReads() - baselineVisX,
        `49.2b 4F ${phase} corrodeTide visible x-read delta <= 1 (0 in draw sub-passes + deferred seal)`,
      ).toBeLessThanOrEqual(1);
      expect(
        vpVis4.getYReads() - baselineVisY,
        `49.2b 4F ${phase} corrodeTide visible y-read delta <= 1 (0 in draw sub-passes + deferred seal)`,
      ).toBeLessThanOrEqual(1);
      expect(
        vpExp4.getXReads() - baselineExpX,
        `49.2b 4F ${phase} corrodeTide explored x-read delta <= 1`,
      ).toBeLessThanOrEqual(1);
      expect(
        vpExp4.getYReads() - baselineExpY,
        `49.2b 4F ${phase} corrodeTide explored y-read delta <= 1`,
      ).toBeLessThanOrEqual(1);
      expect(
        vpVis4.getXReads(),
        `49.2b 4F ${phase} visible x reads <= 3 (Pass 1 + chamber-framing + corrodeTide)`,
      ).toBeLessThanOrEqual(3);
      expect(
        vpVis4.getYReads(),
        `49.2b 4F ${phase} visible y reads <= 3 (Pass 1 + chamber-framing + corrodeTide)`,
      ).toBeLessThanOrEqual(3);
      expect(
        vpExp4.getXReads(),
        `49.2b 4F ${phase} explored x reads <= 2 (Pass 1 + corrodeTide)`,
      ).toBeLessThanOrEqual(2);
      expect(
        vpExp4.getYReads(),
        `49.2b 4F ${phase} explored y reads <= 2 (Pass 1 + corrodeTide)`,
      ).toBeLessThanOrEqual(2);
    }
  });
});

// =============================================================================
// 3. Static Source-Guard, Zero-Allocation & Redline Compliance (Commit 207Z)
// =============================================================================

describe('[Commit 207Z] Static source-guard, zero-allocation & redline compliance', () => {
  it('3. enforces zero forbidden tokens, zero hot-path allocations, and Commit 207Z structural invariants in tiles.ts & this test file', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-49-render-hardening.test.ts'),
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

    // Zero forbidden tokens in tiles.ts (only the 2 sanctioned readSafeGlobalAlpha / writeSafeGlobalAlpha wrappers may access bareAlpha)
    expect(tilesSrc).not.toContain(SHADOW_PROP);
    expect(tilesSrc.split(bareAlpha).length - 1).toBe(2);
    expect(tilesSrc).not.toMatch(tsSuppressRe);
    expect(tilesSrc).not.toMatch(anyTypeRe);

    // Zero hot-path allocations in tryIncrementalStaticPatch..drawDungeonViewport
    const patchStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const vpStart = tilesSrc.indexOf('export function drawDungeonViewport(');
    expect(patchStart).toBeGreaterThan(-1);
    expect(vpStart).toBeGreaterThan(patchStart);
    const hotBlock = tilesSrc.slice(patchStart, vpStart);
    expect(hotBlock).not.toMatch(/\bnew\s+(Map|Set|Uint8Array|Uint16Array|Uint32Array)\b/);

    // Zero {} / [] literals inside ambient/chamber framing..pushCellToRenderBuckets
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
    expect(nodalCode).not.toMatch(/(?<![\w)])\[\]/);
    const chamberCode = tilesSrc
      .slice(chamberStart, pushBucketsStart)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    expect(chamberCode).not.toContain('{}');
    expect(chamberCode).not.toContain('[]');

    // Structural invariants for Commit 207Z (Option B: bits 14..12 = 0..7 w/ 'exit'=7, bit 15 = corridorAxis, bit 16 = non-exit other)
    expect(tilesSrc).toContain('CELL_STATE_FRAMING_EXIT_CODE = 7');
    expect(tilesSrc).toContain('CELL_STATE_FRAMING_NON_EXIT_OTHER_CODE = 8');
    expect(tilesSrc).toContain('CELL_STATE_FRAMING_MASK = 0x7000');
    expect(tilesSrc).toContain('CELL_STATE_CORRIDOR_AXIS_MASK = 0x8000');
    expect(tilesSrc).toContain('CELL_STATE_FRAMING_NON_EXIT_OTHER_MASK = 0x10000');
    expect(tilesSrc).toContain('CELL_STATE_ANY_FRAMING_MASK');
    expect(tilesSrc).toContain('function encodeFramingStateBits(');
    expect(tilesSrc).toContain('prevCellStates: Uint32Array;');
    expect(tilesSrc).toContain('nextCellStates: Uint32Array;');

    const releaseStart = tilesSrc.indexOf('export function releaseTileFloorCache(');
    const releaseEnd = tilesSrc.indexOf('\nexport ', releaseStart + 1);
    expect(releaseStart).toBeGreaterThan(-1);
    expect(releaseEnd).toBeGreaterThan(releaseStart);
    const releaseBlock = tilesSrc.slice(releaseStart, releaseEnd);
    expect(releaseBlock).toContain('SCRATCH_FLOODED_VISIBLE_META.length = 0;');
    expect(releaseBlock).toContain('SCRATCH_FLOODED_EXPLORED_META.length = 0;');
  });
});
