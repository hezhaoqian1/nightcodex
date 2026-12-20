import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { hexToRgb, relativeLuminance, withAlpha } from '../src/render/palette';
import { computeVisible } from '../src/sim/dungeon/fov';
import type { TileKind } from '../src/sim/dungeon/types';
import {
  CORRODE_TIDE_ABYSS_FILL,
  disposeTileCaches,
  drawCorridorDepthPass,
  drawCorrodeTideOverlay,
  drawDungeonViewport,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

// =============================================================================
// Constants
// =============================================================================

const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];
const THRESHOLD_SIZES: readonly number[] = [16, 24, 32, 48, 64];
const TINY_SKIP_SIZES: readonly number[] = [8, 12, 15];

// =============================================================================
// Geometry-Aware Canvas2D Recording Spy & Offscreen DOM Harness
// =============================================================================

interface PaintOp {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly exactMinX: number;
  readonly exactMaxX: number;
  readonly exactMinY: number;
  readonly exactMaxY: number;
  readonly drawnSpanY: number;
  readonly subpathCount: number;
  readonly geometrySig: string;
}

interface RecordingSpy {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: PaintOp[];
  readonly styles: string[];
  readonly counts: {
    stroke: number;
    fill: number;
    fillRect: number;
    clearRect: number;
    drawImage: number;
  };
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function createGeometrySpyCtx(): RecordingSpy {
  const paints: PaintOp[] = [];
  const styles: string[] = [];
  const counts = {
    stroke: 0,
    fill: 0,
    fillRect: 0,
    clearRect: 0,
    drawImage: 0,
  };

  interface StateFrame {
    readonly fillStyle: unknown;
    readonly strokeStyle: unknown;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly miterLimit: number;
    readonly globalAlpha: number;
    readonly tx: number;
    readonly ty: number;
    readonly sx: number;
    readonly sy: number;
  }

  const stack: StateFrame[] = [];
  let saveDepth = 0;
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let miterLimit = 10;
  let globalAlpha = 1;
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;

  interface Subpath {
    readonly pts: Array<{ readonly x: number; readonly y: number }>;
    closed: boolean;
  }

  let pathMinX = Number.POSITIVE_INFINITY;
  let pathMaxX = Number.NEGATIVE_INFINITY;
  let pathMinY = Number.POSITIVE_INFINITY;
  let pathMaxY = Number.NEGATIVE_INFINITY;
  let pathTokens: string[] = [];
  let pathSubpaths: Subpath[] = [];
  let activeSubpath: Subpath | null = null;

  const resetPath = (): void => {
    pathMinX = Number.POSITIVE_INFINITY;
    pathMaxX = Number.NEGATIVE_INFINITY;
    pathMinY = Number.POSITIVE_INFINITY;
    pathMaxY = Number.NEGATIVE_INFINITY;
    pathTokens = [];
    pathSubpaths = [];
    activeSubpath = null;
  };

  const trackPoint = (wx: number, wy: number): void => {
    if (wx < pathMinX) pathMinX = wx;
    if (wx > pathMaxX) pathMaxX = wx;
    if (wy < pathMinY) pathMinY = wy;
    if (wy > pathMaxY) pathMaxY = wy;
  };

  const pushVertex = (wx: number, wy: number, startNew: boolean): void => {
    trackPoint(wx, wy);
    if (startNew || activeSubpath === null) {
      activeSubpath = { pts: [{ x: wx, y: wy }], closed: false };
      pathSubpaths.push(activeSubpath);
    } else {
      activeSubpath.pts.push({ x: wx, y: wy });
    }
  };

  const computeExactStrokeBounds = (): {
    readonly minX: number;
    readonly maxX: number;
    readonly minY: number;
    readonly maxY: number;
  } => {
    const half = lineWidth * 0.5;
    let exMinX = pathMinX - half;
    let exMaxX = pathMaxX + half;
    let exMinY = pathMinY - half;
    let exMaxY = pathMaxY + half;
    const expand = (wx: number, wy: number): void => {
      if (wx < exMinX) exMinX = wx;
      if (wx > exMaxX) exMaxX = wx;
      if (wy < exMinY) exMinY = wy;
      if (wy > exMaxY) exMaxY = wy;
    };
    for (const sp of pathSubpaths) {
      const pts = sp.pts;
      const n = pts.length;
      for (let i = 0; i < n; i += 1) {
        const p = pts[i];
        if (p === undefined) continue;
        if (!sp.closed && (i === 0 || i === n - 1) && n >= 2) {
          const nb = i === 0 ? pts[1] : pts[n - 2];
          if (nb !== undefined && lineCap === 'square') {
            const dx = p.x - nb.x;
            const dy = p.y - nb.y;
            const len = Math.hypot(dx, dy) || 1;
            const ux = dx / len;
            const uy = dy / len;
            const nx = -uy;
            const ny = ux;
            expand(p.x + (ux + nx) * half, p.y + (uy + ny) * half);
            expand(p.x + (ux - nx) * half, p.y + (uy - ny) * half);
          }
        } else if (n >= 3 && (sp.closed || (i > 0 && i < n - 1)) && lineJoin === 'miter') {
          const prev = pts[(i - 1 + n) % n];
          const next = pts[(i + 1) % n];
          if (prev !== undefined && next !== undefined) {
            const v1x = p.x - prev.x;
            const v1y = p.y - prev.y;
            const v2x = next.x - p.x;
            const v2y = next.y - p.y;
            const l1 = Math.hypot(v1x, v1y);
            const l2 = Math.hypot(v2x, v2y);
            if (l1 > 1e-6 && l2 > 1e-6) {
              const u1x = v1x / l1;
              const u1y = v1y / l1;
              const u2x = v2x / l2;
              const u2y = v2y / l2;
              const dot = -(u1x * u2x + u1y * u2y);
              const sinHalf = Math.sqrt(Math.max(0, (1 - dot) * 0.5));
              if (sinHalf > 1e-4 && 1 / sinHalf <= miterLimit) {
                const mLen = half / sinHalf;
                const bx = u1x - u2x;
                const by = u1y - u2y;
                const bl = Math.hypot(bx, by);
                if (bl > 1e-6) {
                  expand(p.x + (bx / bl) * mLen, p.y + (by / bl) * mLen);
                }
              }
            }
          }
        }
      }
    }
    return { minX: exMinX, maxX: exMaxX, minY: exMinY, maxY: exMaxY };
  };

  const formatStyle = (s: unknown): string => {
    if (typeof s === 'string') return s;
    if (s !== null && typeof s === 'object' && '__gradKey' in s) {
      return String((s as { readonly __gradKey: string }).__gradKey);
    }
    return 'obj';
  };

  const ctx = {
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
    get miterLimit(): number {
      return miterLimit;
    },
    set miterLimit(v: number) {
      miterLimit = v;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    globalCompositeOperation: 'source-over',
    save(): void {
      saveDepth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        globalAlpha,
        tx,
        ty,
        sx,
        sy,
      });
    },
    restore(): void {
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        miterLimit = prev.miterLimit;
        globalAlpha = prev.globalAlpha;
        tx = prev.tx;
        ty = prev.ty;
        sx = prev.sx;
        sy = prev.sy;
      }
    },
    translate(x: number, y: number): void {
      tx += x * sx;
      ty += y * sy;
    },
    scale(x: number, y: number): void {
      sx *= x;
      sy *= y;
    },
    rotate(): void {},
    beginPath(): void {
      resetPath();
    },
    closePath(): void {
      if (activeSubpath !== null) {
        activeSubpath.closed = true;
      }
      pathTokens.push('Z');
    },
    moveTo(x: number, y: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      pushVertex(wx, wy, true);
      pathTokens.push(`M(${wx.toFixed(2)},${wy.toFixed(2)})`);
    },
    lineTo(x: number, y: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      pushVertex(wx, wy, false);
      pathTokens.push(`L(${wx.toFixed(2)},${wy.toFixed(2)})`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      const wcx = tx + cpx * sx;
      const wcy = ty + cpy * sy;
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      trackPoint(wcx, wcy);
      trackPoint(wx, wy);
      pathTokens.push(`Q(${wcx.toFixed(2)},${wcy.toFixed(2)},${wx.toFixed(2)},${wy.toFixed(2)})`);
    },
    bezierCurveTo(): void {},
    arc(x: number, y: number, r: number, s: number, e: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      const rx = Math.abs(r * sx);
      const ry = Math.abs(r * sy);
      trackPoint(wx - rx, wy - ry);
      trackPoint(wx + rx, wy + ry);
      pathTokens.push(`A(${wx.toFixed(2)},${wy.toFixed(2)},${r.toFixed(2)},${s.toFixed(2)},${e.toFixed(2)})`);
    },
    rect(x: number, y: number, w: number, h: number): void {
      const wx0 = tx + x * sx;
      const wy0 = ty + y * sy;
      const wx1 = tx + (x + w) * sx;
      const wy1 = ty + (y + h) * sy;
      trackPoint(wx0, wy0);
      trackPoint(wx1, wy1);
      pathTokens.push(`R(${wx0.toFixed(2)},${wy0.toFixed(2)},${(w * sx).toFixed(2)},${(h * sy).toFixed(2)})`);
    },
    clip(): void {},
    fill(): void {
      counts.fill += 1;
      if (!Number.isFinite(pathMinX) || pathMinX > pathMaxX) {
        return;
      }
      const s = formatStyle(fillStyle);
      styles.push(s);
      paints.push({
        op: 'fill',
        style: s,
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        exactMinX: pathMinX,
        exactMaxX: pathMaxX,
        exactMinY: pathMinY,
        exactMaxY: pathMaxY,
        drawnSpanY: 0,
        subpathCount: pathSubpaths.length,
        geometrySig: `fill:${pathTokens.join(';')}`,
      });
    },
    stroke(): void {
      counts.stroke += 1;
      if (!Number.isFinite(pathMinX) || pathMinX > pathMaxX) {
        return;
      }
      const s = formatStyle(strokeStyle);
      styles.push(s);
      const exact = computeExactStrokeBounds();
      let drawnSpanY = 0;
      for (const sp of pathSubpaths) {
        const pts = sp.pts;
        for (let i = 1; i < pts.length; i += 1) {
          const prev = pts[i - 1];
          const cur = pts[i];
          if (prev !== undefined && cur !== undefined) {
            drawnSpanY += Math.abs(cur.y - prev.y);
          }
        }
        if (sp.closed && pts.length >= 2) {
          const first = pts[0];
          const last = pts[pts.length - 1];
          if (first !== undefined && last !== undefined) {
            drawnSpanY += Math.abs(first.y - last.y);
          }
        }
      }
      paints.push({
        op: 'stroke',
        style: s,
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        exactMinX: exact.minX,
        exactMaxX: exact.maxX,
        exactMinY: exact.minY,
        exactMaxY: exact.maxY,
        drawnSpanY,
        subpathCount: pathSubpaths.length,
        geometrySig: `stroke(lw=${lineWidth.toFixed(2)}):${pathTokens.join(';')}`,
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      counts.fillRect += 1;
      const s = formatStyle(fillStyle);
      styles.push(s);
      const wx0 = tx + x * sx;
      const wy0 = ty + y * sy;
      const wx1 = tx + (x + w) * sx;
      const wy1 = ty + (y + h) * sy;
      paints.push({
        op: 'fillRect',
        style: s,
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        exactMinX: Math.min(wx0, wx1),
        exactMaxX: Math.max(wx0, wx1),
        exactMinY: Math.min(wy0, wy1),
        exactMaxY: Math.max(wy0, wy1),
        drawnSpanY: 0,
        subpathCount: 1,
        geometrySig: `fillRect(${wx0.toFixed(2)},${wy0.toFixed(2)},${(w * sx).toFixed(2)},${(h * sy).toFixed(2)})`,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      const s = formatStyle(strokeStyle);
      styles.push(s);
      const wx0 = tx + x * sx;
      const wy0 = ty + y * sy;
      const wx1 = tx + (x + w) * sx;
      const wy1 = ty + (y + h) * sy;
      const half = lineWidth * 0.5;
      paints.push({
        op: 'strokeRect',
        style: s,
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        exactMinX: Math.min(wx0, wx1) - half,
        exactMaxX: Math.max(wx0, wx1) + half,
        exactMinY: Math.min(wy0, wy1) - half,
        exactMaxY: Math.max(wy0, wy1) + half,
        drawnSpanY: Math.abs(wy1 - wy0) * 2,
        subpathCount: 1,
        geometrySig: `strokeRect(${wx0.toFixed(2)},${wy0.toFixed(2)},${(w * sx).toFixed(2)},${(h * sy).toFixed(2)})`,
      });
    },
    clearRect(): void {
      counts.clearRect += 1;
    },
    drawImage(): void {
      counts.drawImage += 1;
    },
    setLineDash(): void {},
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      const stops: string[] = [];
      const grad = {
        __gradKey: `L(${x0.toFixed(1)},${y0.toFixed(1)}->${x1.toFixed(1)},${y1.toFixed(1)})`,
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset}:${color}`);
          grad.__gradKey = `L(${x0.toFixed(1)},${y0.toFixed(1)}->${x1.toFixed(1)},${y1.toFixed(1)}:${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): CanvasGradient {
      const stops: string[] = [];
      const grad = {
        __gradKey: `R(${Math.round(x0)},${Math.round(y0)},${Math.round(r0)},${Math.round(x1)},${Math.round(y1)},${Math.round(r1)})`,
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset}:${color}`);
          grad.__gradKey = `R(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    paints,
    styles,
    counts,
    getSaveDepth: () => saveDepth,
    reset() {
      paints.length = 0;
      styles.length = 0;
      counts.stroke = 0;
      counts.fill = 0;
      counts.fillRect = 0;
      counts.clearRect = 0;
      counts.drawImage = 0;
      resetPath();
    },
  };
}

interface SpyCanvas {
  width: number;
  height: number;
  readonly spy: RecordingSpy;
  getContext(kind: string): CanvasRenderingContext2D | null;
}

interface SpyDom {
  readonly canvases: SpyCanvas[];
  readonly findStaticCanvas: () => SpyCanvas | undefined;
  readonly restore: () => void;
}

function installSpyDom(): SpyDom {
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases: SpyCanvas[] = [];

  Object.defineProperty(globalThis, 'document', {
    value: {
      createElement(tag: string): unknown {
        if (tag.toLowerCase() !== 'canvas') return {};
        const spy = createGeometrySpyCtx();
        const canvas: SpyCanvas = {
          width: 0,
          height: 0,
          spy,
          getContext(kind: string): CanvasRenderingContext2D | null {
            return kind === '2d' ? spy.ctx : null;
          },
        };
        canvases.push(canvas);
        return canvas;
      },
    },
    configurable: true,
    writable: true,
  });

  return {
    canvases,
    findStaticCanvas: () => canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height),
    restore() {
      if (prevDesc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDesc);
      }
    },
  };
}

// =============================================================================
// Grid Builders & Threshold Extraction Helpers
// =============================================================================

function buildGridFromAscii(
  rows: readonly string[],
  opts?: {
    readonly legacyUndefined?: boolean;
    readonly fogOverride?: (x: number, y: number) => FogState | undefined;
    readonly isCorridorOverride?: (
      x: number,
      y: number,
      base: boolean | undefined,
    ) => boolean | undefined;
  },
): {
  readonly width: number;
  readonly height: number;
  readonly cells: DungeonRenderCell[];
  readonly gridCells: Array<DungeonRenderCell | undefined>;
  readonly cellLookup: Map<string, DungeonRenderCell>;
} {
  const height = rows.length;
  const firstRow = rows[0];
  const width = firstRow !== undefined ? firstRow.length : 0;
  const cells: DungeonRenderCell[] = [];
  const gridCells: Array<DungeonRenderCell | undefined> = new Array(width * height).fill(undefined);
  const cellLookup = new Map<string, DungeonRenderCell>();

  for (let y = 0; y < height; y += 1) {
    const row = rows[y] ?? '';
    for (let x = 0; x < width; x += 1) {
      const ch = row[x] ?? '#';
      const walkable = ch !== '#';
      let baseIsCorridor: boolean | undefined;
      if (opts?.legacyUndefined === true) {
        baseIsCorridor = undefined;
      } else if (ch === 'c') {
        baseIsCorridor = true;
      } else if (ch === '.') {
        baseIsCorridor = false;
      } else {
        baseIsCorridor = undefined;
      }
      const isCorridor =
        opts?.isCorridorOverride !== undefined
          ? opts.isCorridorOverride(x, y, baseIsCorridor)
          : baseIsCorridor;
      const fog = opts?.fogOverride?.(x, y) ?? 'visible';
      const cell: DungeonRenderCell = {
        x,
        y,
        walkable,
        fog,
        marker: 'none',
        hasLantern: false,
        ...(isCorridor !== undefined ? { isCorridor } : {}),
      };
      cells.push(cell);
      gridCells[y * width + x] = cell;
      cellLookup.set(`${x},${y}`, cell);
    }
  }

  return { width, height, cells, gridCells, cellLookup };
}

/**
 * Runs `drawCorridorDepthPass` on a single target cell and returns ONLY solid-color paints
 * (excluding linear-gradient wall shadows & fog mist feathers). On any walkable cell, every
 * solid-color paint emitted by `drawCorridorDepthPass` comes exclusively from doorway thresholds.
 */
function extractSingleCellThresholdPaints(
  grid: ReturnType<typeof buildGridFromAscii>,
  gx: number,
  gy: number,
  opts?: {
    readonly floor?: FloorNumber;
    readonly tileSize?: number;
    readonly originX?: number;
    readonly originY?: number;
    readonly useMapLookup?: boolean;
    readonly polluteContext?: boolean;
  },
): { readonly spy: RecordingSpy; readonly thresholdPaints: PaintOp[] } {
  const floor = opts?.floor ?? 1;
  const tileSize = opts?.tileSize ?? 48;
  const originX = opts?.originX ?? 0;
  const originY = opts?.originY ?? 0;
  const target = grid.gridCells[gy * grid.width + gx];
  expect(target, `target cell (${gx},${gy}) must exist`).toBeDefined();
  const spy = createGeometrySpyCtx();
  if (opts?.polluteContext === true) {
    spy.ctx.lineCap = 'round';
    spy.ctx.lineJoin = 'bevel';
  }
  if (target !== undefined) {
    drawCorridorDepthPass(
      spy.ctx,
      [target],
      opts?.useMapLookup === true ? null : grid.gridCells,
      grid.width,
      grid.height,
      opts?.useMapLookup === true ? grid.cellLookup : null,
      originX,
      originY,
      tileSize,
      floor,
    );
  }
  expect(spy.getSaveDepth()).toBe(0);
  const thresholdPaints = spy.paints.filter(
    (p) => !p.style.startsWith('L(') && !p.style.startsWith('R('),
  );
  return { spy, thresholdPaints };
}

function computeViewportGeometry(
  dungeonW: number,
  dungeonH: number,
  viewportW: number,
  viewportH: number,
  playerX = Number.NaN,
  playerY = Number.NaN,
): { readonly tileSize: number; readonly originX: number; readonly originY: number } {
  const rawTileSize = Math.floor(
    Math.min((viewportW * 0.72) / dungeonW, (viewportH * 0.76) / dungeonH),
  );
  const tileSize = Math.max(48, Math.min(64, rawTileSize));
  const hasPlayer = Number.isFinite(playerX) && Number.isFinite(playerY);
  const focusX = hasPlayer ? playerX : (dungeonW - 1) * 0.5;
  const focusY = hasPlayer ? playerY : (dungeonH - 1) * 0.5;
  const originX = Math.round(viewportW * 0.5 - (focusX + 0.5) * tileSize);
  const originY = Math.round(viewportH * 0.5 - (focusY + 0.5) * tileSize);
  return { tileSize, originX, originY };
}

function extractTileLocalizedPaints(
  paints: readonly PaintOp[],
  tx: number,
  ty: number,
  tileSize: number,
): Array<{
  readonly op: string;
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly relMinX: number;
  readonly relMaxX: number;
  readonly relMinY: number;
  readonly relMaxY: number;
}> {
  const eps = 0.05;
  const result: Array<{
    readonly op: string;
    readonly style: string;
    readonly alpha: number;
    readonly lineWidth: number;
    readonly relMinX: number;
    readonly relMaxX: number;
    readonly relMinY: number;
    readonly relMaxY: number;
  }> = [];
  for (const p of paints) {
    if (
      p.exactMinX >= tx - eps &&
      p.exactMaxX <= tx + tileSize + eps &&
      p.exactMinY >= ty - eps &&
      p.exactMaxY <= ty + tileSize + eps
    ) {
      result.push({
        op: p.op,
        style: p.style,
        alpha: Number(p.alpha.toFixed(3)),
        lineWidth: p.op === 'stroke' || p.op === 'strokeRect' ? Number(p.lineWidth.toFixed(3)) : 0,
        relMinX: Number((p.exactMinX - tx).toFixed(2)),
        relMaxX: Number((p.exactMaxX - tx).toFixed(2)),
        relMinY: Number((p.exactMinY - ty).toFixed(2)),
        relMaxY: Number((p.exactMaxY - ty).toFixed(2)),
      });
    }
  }
  return result;
}

function compositeRgbaOverHexLuminance(rgba: string, bgHex: string): number {
  const m = rgba.match(/^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/);
  if (m === null) {
    return relativeLuminance(rgba);
  }
  const sr = Number(m[1]);
  const sg = Number(m[2]);
  const sb = Number(m[3]);
  const a = Number(m[4]);
  const bg = hexToRgb(bgHex);
  const r = Math.round(sr * a + bg.r * (1 - a));
  const g = Math.round(sg * a + bg.g * (1 - a));
  const b = Math.round(sb * a + bg.b * (1 - a));
  const hex = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
  return relativeLuminance(hex);
}

// =============================================================================
// Shared Teardown
// =============================================================================

let activeDom: SpyDom | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// Criterion 1: Accurate Mouth Detection & Zero False Triggers
// =============================================================================

describe('Criterion 1: Doorway threshold mouth detection & zero false triggers', () => {
  // Layout with ALL topologies:
  // - West Room: x in [1..3], y in [1..3]
  // - Horizontal corridor (explicit/legacy): (4,2) [west mouth], (5,2) [mid], (6,2) [east mouth]
  // - East Room: x in [7..10], y in [1..3]
  // - Vertical corridor south from East Room: (8,4) [north mouth], (8,5) [mid], (8,6) [south mouth]
  // - South Room: x in [7..10], y in [7..9]
  // - L-bend corridor branch off West Room (south):
  //   (2,4) [north mouth], (2,5) [mid], (2,6) [L-bend corner], (3,6) [mid], (4,6) [T-hub], (5,6) [corridor arm]
  //   (4,7) [T-stem corridor]
  // - 1-tile dual-mouth bridge at (11,2) connecting East Room (7..10,1..3) and Far East Room (12..14,1..3)
  const TOPOLOGY_MAP: readonly string[] = [
    '################',
    '#...###....#...#',
    '#...ccc....c...#',
    '#...###....#...#',
    '##c#####c#######',
    '##c#####c#######',
    '##cccc##c#######',
    '####c##....#####',
    '#######....#####',
    '#######....#####',
    '################',
  ];

  it('draws thresholds ONLY on straight corridor mouths opening into rooms in explicit isCorridor mode (zero false triggers on mid-corridors, rooms, L-bends, T-junctions, hidden rooms & walls)', () => {
    const grid = buildGridFromAscii(TOPOLOGY_MAP);

    // Expected doorway mouth corridor tiles across all 4 directions + dual-mouth 1-tile bridge:
    const expectedMouths: readonly (readonly [string, number, number, number])[] = [
      ['West mouth (4,2) into West Room', 4, 2, 1],
      ['East mouth (6,2) into East Room', 6, 2, 1],
      ['North mouth (8,4) into East Room', 8, 4, 1],
      ['South mouth (8,6) into South Room', 8, 6, 1],
      ['North mouth (2,4) into West Room', 2, 4, 1],
      ['Dual-mouth 1-tile horizontal bridge (11,2)', 11, 2, 2],
    ];

    // Non-mouth tiles that MUST emit ZERO threshold ops:
    const nonMouths: readonly (readonly [string, number, number])[] = [
      ['Straight horizontal mid-corridor (5,2)', 5, 2],
      ['Straight vertical mid-corridor (8,5)', 8, 5],
      ['Open room interior (2,2)', 2, 2],
      ['Room tile adjacent to doorway (3,2)', 3, 2],
      ['Room tile adjacent to doorway (7,2)', 7, 2],
      ['Straight corridor leading into L-bend (2,5)', 2, 5],
      ['L-bend corner tile (2,6)', 2, 6],
      ['Straight corridor between L-bend & T-hub (3,6)', 3, 6],
      ['T-junction hub tile (4,6)', 4, 6],
      ['T-junction corridor arm (5,6)', 5, 6],
      ['T-junction stem corridor (4,7)', 4, 7],
    ];

    for (const floor of ALL_FLOORS) {
      const singleMouthCount = extractSingleCellThresholdPaints(grid, 4, 2, { floor }).thresholdPaints.length;
      expect(singleMouthCount, `${floor}F single doorway mouth must emit threshold paints`).toBeGreaterThanOrEqual(3);

      for (const [label, gx, gy, mouthMultiplier] of expectedMouths) {
        const fast = extractSingleCellThresholdPaints(grid, gx, gy, { floor });
        const mapPath = extractSingleCellThresholdPaints(grid, gx, gy, { floor, useMapLookup: true });
        expect(fast.thresholdPaints.length, `${floor}F ${label}`).toBe(singleMouthCount * mouthMultiplier);
        expect(mapPath.thresholdPaints, `${floor}F ${label} cellLookup matches gridCells`).toEqual(fast.thresholdPaints);
      }

      for (const [label, gx, gy] of nonMouths) {
        const res = extractSingleCellThresholdPaints(grid, gx, gy, { floor });
        expect(res.thresholdPaints.length, `${floor}F ${label} must emit ZERO threshold ops`).toBe(0);
      }
    }

    // Hidden corridor tile, wall tile, and corridor bordering a hidden room must emit ZERO threshold ops:
    const hiddenProbe = buildGridFromAscii(TOPOLOGY_MAP, {
      fogOverride: (x, y) => {
        if (x === 4 && y === 2) return 'hidden'; // hidden corridor mouth
        if (x === 7 && y === 2) return 'hidden'; // hidden room east of (6,2)
        return 'visible';
      },
    });
    expect(extractSingleCellThresholdPaints(hiddenProbe, 4, 2).thresholdPaints.length).toBe(0);
    expect(extractSingleCellThresholdPaints(hiddenProbe, 6, 2).thresholdPaints.length).toBe(0);

    // Wall tile never emits threshold ops (only wall rims when adjacent to walkable; non-walkable skips threshold branch)
    const wallOnlyGrid = buildGridFromAscii([
      '###',
      '###',
      '###',
    ]);
    expect(extractSingleCellThresholdPaints(wallOnlyGrid, 1, 1).thresholdPaints.length).toBe(0);
  });

  it('detects legacy (isCorridor=undefined) doorway mouths via 2x2 forward room quadrants while rejecting L-bends, 1-tile T/+ junctions, 1x1 interior room pillars, hidden quadrants & tileSize < 16', () => {
    const legacyGrid = buildGridFromAscii(TOPOLOGY_MAP, { legacyUndefined: true });

    // All 4 cardinal room mouths + 1-tile bridge still trigger in legacy mode:
    for (const [gx, gy] of [
      [4, 2],
      [6, 2],
      [8, 4],
      [8, 6],
      [2, 4],
      [11, 2],
    ] as const) {
      const fast = extractSingleCellThresholdPaints(legacyGrid, gx, gy, { floor: 3 });
      const mapPath = extractSingleCellThresholdPaints(legacyGrid, gx, gy, {
        floor: 3,
        useMapLookup: true,
      });
      expect(fast.thresholdPaints.length, `legacy mouth (${gx},${gy}) must draw`).toBeGreaterThanOrEqual(3);
      expect(mapPath.thresholdPaints).toEqual(fast.thresholdPaints);
    }

    // Straight corridor leading into L-bend (2,5 -> 2,6) MUST NOT trigger!
    expect(extractSingleCellThresholdPaints(legacyGrid, 2, 5, { floor: 3 }).thresholdPaints.length).toBe(0);
    expect(extractSingleCellThresholdPaints(legacyGrid, 2, 6, { floor: 3 }).thresholdPaints.length).toBe(0);
    // Straight mid-corridor (5,2) and (8,5), open room (2,2), T-hub (4,6), T-arms (3,6),(5,6) & T-stem (4,7) MUST NOT trigger:
    expect(extractSingleCellThresholdPaints(legacyGrid, 5, 2, { floor: 3 }).thresholdPaints.length).toBe(0);
    expect(extractSingleCellThresholdPaints(legacyGrid, 8, 5, { floor: 3 }).thresholdPaints.length).toBe(0);
    expect(extractSingleCellThresholdPaints(legacyGrid, 2, 2, { floor: 3 }).thresholdPaints.length).toBe(0);
    expect(extractSingleCellThresholdPaints(legacyGrid, 3, 6, { floor: 3 }).thresholdPaints.length).toBe(0);
    expect(extractSingleCellThresholdPaints(legacyGrid, 4, 6, { floor: 3 }).thresholdPaints.length).toBe(0);
    expect(extractSingleCellThresholdPaints(legacyGrid, 5, 6, { floor: 3 }).thresholdPaints.length).toBe(0);
    expect(extractSingleCellThresholdPaints(legacyGrid, 4, 7, { floor: 3 }).thresholdPaints.length).toBe(0);

    // 1x1 interior room pillar exclusion in legacy mode:
    // Tile (3,1) pinched between outer north wall (3,0) and 1x1 interior pillar (3,2) inside an open room
    const pillarRoomGrid = buildGridFromAscii(
      [
        '#######',
        '#.....#',
        '#..#..#',
        '#.....#',
        '#######',
      ],
      { legacyUndefined: true },
    );
    expect(extractSingleCellThresholdPaints(pillarRoomGrid, 3, 1, { floor: 1 }).thresholdPaints.length).toBe(0);

    // Zero hidden-tile fog leakage in legacy mode:
    // - Hiding BOTH flanks NE=(7,1) & SE=(7,3) suppresses east mouth on (6,2)
    const hiddenBothFlanksGrid = buildGridFromAscii(TOPOLOGY_MAP, {
      legacyUndefined: true,
      fogOverride: (x, y) => (x === 7 && (y === 1 || y === 3) ? 'hidden' : 'visible'),
    });
    expect(extractSingleCellThresholdPaints(hiddenBothFlanksGrid, 6, 2, { floor: 2 }).thresholdPaints.length).toBe(0);

    // - When BOTH flanks aQuad=(7,1),(8,1) and bQuad=(7,3),(8,3) are known walkable,
    //   mouthFwd=(8,2) is NOT consulted: hidden, pillar, and visible floor at (8,2) produce
    //   identical doorway sills (zero fog leakage about (8,2)). When one flank (8,1) is also
    //   hidden (single-quadrant corner/edge view), hiding mouthFwd=(8,2) suppresses the sill.
    const hiddenMouthFwdBothFlanksGrid = buildGridFromAscii(TOPOLOGY_MAP, {
      legacyUndefined: true,
      fogOverride: (x, y) => (x === 8 && y === 2 ? 'hidden' : 'visible'),
    });
    const visibleMouthFwdGrid = buildGridFromAscii(TOPOLOGY_MAP, { legacyUndefined: true });
    expect(
      extractSingleCellThresholdPaints(hiddenMouthFwdBothFlanksGrid, 6, 2, { floor: 2 }).thresholdPaints,
    ).toEqual(
      extractSingleCellThresholdPaints(visibleMouthFwdGrid, 6, 2, { floor: 2 }).thresholdPaints,
    );
    const hiddenMouthFwdSingleFlankGrid = buildGridFromAscii(TOPOLOGY_MAP, {
      legacyUndefined: true,
      fogOverride: (x, y) => (x === 8 && (y === 1 || y === 2) ? 'hidden' : 'visible'),
    });
    expect(
      extractSingleCellThresholdPaints(hiddenMouthFwdSingleFlankGrid, 6, 2, { floor: 2 }).thresholdPaints.length,
    ).toBe(0);

    // - Hiding BOTH forward flanks (8,1) & (8,3) suppresses east mouth on (6,2)
    const hiddenBothFwdFlanksGrid = buildGridFromAscii(TOPOLOGY_MAP, {
      legacyUndefined: true,
      fogOverride: (x, y) => (x === 8 && (y === 1 || y === 3) ? 'hidden' : 'visible'),
    });
    expect(extractSingleCellThresholdPaints(hiddenBothFwdFlanksGrid, 6, 2, { floor: 2 }).thresholdPaints.length).toBe(0);

    // LOD skip when tileSize < 16 across ALL 5 floors:
    for (const floor of ALL_FLOORS) {
      for (const tinySize of TINY_SKIP_SIZES) {
        expect(
          extractSingleCellThresholdPaints(legacyGrid, 6, 2, { floor, tileSize: tinySize })
            .thresholdPaints.length,
          `${floor}F tileSize=${tinySize} must emit ZERO threshold ops`,
        ).toBe(0);
      }
    }
  });

  it('[Audit 5e7c7b42 P1 #1] emits ZERO doorway sills on legacy (isCorridor=undefined) 1-tile T-junctions & +-junctions across ALL 5 floors', () => {
    const tJunctionGrid = buildGridFromAscii(
      [
        '#########',
        '#########',
        '##ccccc##',
        '####c####',
        '####c####',
        '#########',
      ],
      { legacyUndefined: true },
    );
    const plusJunctionGrid = buildGridFromAscii(
      [
        '#########',
        '####c####',
        '####c####',
        '##ccccc##',
        '####c####',
        '####c####',
        '#########',
      ],
      { legacyUndefined: true },
    );

    const tProbes: readonly (readonly [string, number, number])[] = [
      ['T-junction west arm (3,2)', 3, 2],
      ['T-junction hub (4,2)', 4, 2],
      ['T-junction east arm (5,2)', 5, 2],
      ['T-junction south stem (4,3)', 4, 3],
    ];
    const plusProbes: readonly (readonly [string, number, number])[] = [
      ['+-junction west arm (3,3)', 3, 3],
      ['+-junction east arm (5,3)', 5, 3],
      ['+-junction north arm (4,2)', 4, 2],
      ['+-junction south arm (4,4)', 4, 4],
      ['+-junction hub (4,3)', 4, 3],
    ];

    for (const floor of ALL_FLOORS) {
      for (const [label, gx, gy] of tProbes) {
        expect(
          extractSingleCellThresholdPaints(tJunctionGrid, gx, gy, { floor }).thresholdPaints.length,
          `${floor}F legacy ${label} must emit ZERO sills`,
        ).toBe(0);
        expect(
          extractSingleCellThresholdPaints(tJunctionGrid, gx, gy, { floor, useMapLookup: true })
            .thresholdPaints.length,
          `${floor}F legacy map-lookup ${label} must emit ZERO sills`,
        ).toBe(0);
      }
      for (const [label, gx, gy] of plusProbes) {
        expect(
          extractSingleCellThresholdPaints(plusJunctionGrid, gx, gy, { floor }).thresholdPaints.length,
          `${floor}F legacy ${label} must emit ZERO sills`,
        ).toBe(0);
        expect(
          extractSingleCellThresholdPaints(plusJunctionGrid, gx, gy, { floor, useMapLookup: true })
            .thresholdPaints.length,
          `${floor}F legacy map-lookup ${label} must emit ZERO sills`,
        ).toBe(0);
      }
    }
  });

  it('[Audit 5e7c7b42 P1 #1] emits 1 doorway sill on legacy (isCorridor=undefined) room-corner doorways across ALL 5 floors and 0 when the forward room corner is hidden', () => {
    const cornerCases: readonly {
      readonly label: string;
      readonly rows: readonly string[];
      readonly gx: number;
      readonly gy: number;
      readonly fwdCornerX: number;
      readonly fwdCornerY: number;
      readonly mouthFwdX: number;
      readonly mouthFwdY: number;
    }[] = [
      {
        label: 'East doorway flush with top room wall',
        rows: [
          '#######',
          '#cc...#',
          '###...#',
          '###...#',
          '#######',
        ],
        gx: 2,
        gy: 1,
        fwdCornerX: 4,
        fwdCornerY: 2,
        mouthFwdX: 4,
        mouthFwdY: 1,
      },
      {
        label: 'East doorway flush with bottom room wall',
        rows: [
          '#######',
          '###...#',
          '###...#',
          '#cc...#',
          '#######',
        ],
        gx: 2,
        gy: 3,
        fwdCornerX: 4,
        fwdCornerY: 2,
        mouthFwdX: 4,
        mouthFwdY: 3,
      },
      {
        label: 'West doorway flush with top room wall',
        rows: [
          '#######',
          '#...cc#',
          '#...###',
          '#...###',
          '#######',
        ],
        gx: 4,
        gy: 1,
        fwdCornerX: 2,
        fwdCornerY: 2,
        mouthFwdX: 2,
        mouthFwdY: 1,
      },
      {
        label: 'North doorway flush with left room wall',
        rows: [
          '#####',
          '#...#',
          '#...#',
          '#c###',
          '#c###',
          '#####',
        ],
        gx: 1,
        gy: 3,
        fwdCornerX: 2,
        fwdCornerY: 1,
        mouthFwdX: 1,
        mouthFwdY: 1,
      },
      {
        label: 'South doorway flush with right room wall',
        rows: [
          '#####',
          '###c#',
          '###c#',
          '#...#',
          '#...#',
          '#####',
        ],
        gx: 3,
        gy: 2,
        fwdCornerX: 2,
        fwdCornerY: 4,
        mouthFwdX: 3,
        mouthFwdY: 4,
      },
    ];

    for (const floor of ALL_FLOORS) {
      for (const c of cornerCases) {
        const explicitRef = buildGridFromAscii(c.rows);
        const legacyVisible = buildGridFromAscii(c.rows, { legacyUndefined: true });
        const legacyHiddenFwdCorner = buildGridFromAscii(c.rows, {
          legacyUndefined: true,
          fogOverride: (x, y) => (x === c.fwdCornerX && y === c.fwdCornerY ? 'hidden' : 'visible'),
        });
        const legacyHiddenMouthFwd = buildGridFromAscii(c.rows, {
          legacyUndefined: true,
          fogOverride: (x, y) => (x === c.mouthFwdX && y === c.mouthFwdY ? 'hidden' : 'visible'),
        });

        const explicitRes = extractSingleCellThresholdPaints(explicitRef, c.gx, c.gy, { floor });
        const legacyRes = extractSingleCellThresholdPaints(legacyVisible, c.gx, c.gy, { floor });
        const legacyMapRes = extractSingleCellThresholdPaints(legacyVisible, c.gx, c.gy, {
          floor,
          useMapLookup: true,
        });
        expect(explicitRes.thresholdPaints.length, `${floor}F ${c.label} explicit ref`).toBeGreaterThanOrEqual(3);
        expect(legacyRes.thresholdPaints, `${floor}F ${c.label} legacy matches explicit 1 sill`).toEqual(
          explicitRes.thresholdPaints,
        );
        expect(legacyMapRes.thresholdPaints, `${floor}F ${c.label} legacy map-lookup matches`).toEqual(
          explicitRes.thresholdPaints,
        );
        expect(
          extractSingleCellThresholdPaints(legacyHiddenFwdCorner, c.gx, c.gy, { floor }).thresholdPaints.length,
          `${floor}F ${c.label} hidden forward corner emits ZERO sills`,
        ).toBe(0);
        expect(
          extractSingleCellThresholdPaints(legacyHiddenMouthFwd, c.gx, c.gy, { floor }).thresholdPaints.length,
          `${floor}F ${c.label} hidden mouthFwd emits ZERO sills`,
        ).toBe(0);
      }
    }
  });

  it('[Audit f6a74e0a P1 #1] preserves legacy (isCorridor=undefined) doorway sills on pillared rooms and 5F twin_wing_gallery Boss Hall approaches when a 1-inset pillar sits at mouthFwd', () => {
    const pillaredCases: readonly {
      readonly label: string;
      readonly rows: readonly string[];
      readonly gx: number;
      readonly gy: number;
      readonly hideFlankX: number;
      readonly hideFlankY: number;
      readonly hideFlankFwdX: number;
      readonly hideFlankFwdY: number;
    }[] = [
      {
        label: 'East doorway into 5-high pillared room aligned with 1-inset corner pillar at mouthFwd',
        rows: [
          '#########',
          '###.....#',
          '#cc.#.#.#',
          '###.....#',
          '###.#.#.#',
          '###.....#',
          '#########',
        ],
        gx: 2,
        gy: 2,
        hideFlankX: 3,
        hideFlankY: 1,
        hideFlankFwdX: 4,
        hideFlankFwdY: 3,
      },
      {
        label: 'West doorway into 5F twin_wing_gallery Boss Hall aligned with colonnade pillar at mouthFwd',
        rows: [
          '#########',
          '#.....###',
          '#.#...###',
          '#...#.cc#',
          '#.#...###',
          '#.....###',
          '#########',
        ],
        gx: 6,
        gy: 3,
        hideFlankX: 5,
        hideFlankY: 2,
        hideFlankFwdX: 4,
        hideFlankFwdY: 4,
      },
      {
        label: 'North doorway into pillared room aligned with 1-inset pillar at mouthFwd',
        rows: [
          '#######',
          '#.....#',
          '#..#..#',
          '#.....#',
          '###c###',
          '###c###',
          '#######',
        ],
        gx: 3,
        gy: 4,
        hideFlankX: 2,
        hideFlankY: 3,
        hideFlankFwdX: 4,
        hideFlankFwdY: 2,
      },
      {
        label: 'South doorway into pillared room aligned with 1-inset pillar at mouthFwd',
        rows: [
          '#######',
          '###c###',
          '###c###',
          '#.....#',
          '#..#..#',
          '#.....#',
          '#######',
        ],
        gx: 3,
        gy: 2,
        hideFlankX: 2,
        hideFlankY: 3,
        hideFlankFwdX: 4,
        hideFlankFwdY: 4,
      },
    ];

    for (const floor of ALL_FLOORS) {
      for (const pc of pillaredCases) {
        const explicitRef = buildGridFromAscii(pc.rows);
        const legacyVisible = buildGridFromAscii(pc.rows, { legacyUndefined: true });
        const legacyHiddenFlank = buildGridFromAscii(pc.rows, {
          legacyUndefined: true,
          fogOverride: (x, y) => (x === pc.hideFlankX && y === pc.hideFlankY ? 'hidden' : 'visible'),
        });
        const legacyHiddenFlankFwd = buildGridFromAscii(pc.rows, {
          legacyUndefined: true,
          fogOverride: (x, y) =>
            x === pc.hideFlankFwdX && y === pc.hideFlankFwdY ? 'hidden' : 'visible',
        });

        const explicitRes = extractSingleCellThresholdPaints(explicitRef, pc.gx, pc.gy, { floor });
        const legacyRes = extractSingleCellThresholdPaints(legacyVisible, pc.gx, pc.gy, { floor });
        const legacyMapRes = extractSingleCellThresholdPaints(legacyVisible, pc.gx, pc.gy, {
          floor,
          useMapLookup: true,
        });

        expect(explicitRes.thresholdPaints.length, `${floor}F ${pc.label} explicit ref`).toBeGreaterThanOrEqual(3);
        expect(legacyRes.thresholdPaints, `${floor}F ${pc.label} legacy matches explicit sill`).toEqual(
          explicitRes.thresholdPaints,
        );
        expect(legacyMapRes.thresholdPaints, `${floor}F ${pc.label} legacy map-lookup matches`).toEqual(
          explicitRes.thresholdPaints,
        );
        expect(
          extractSingleCellThresholdPaints(legacyHiddenFlank, pc.gx, pc.gy, { floor }).thresholdPaints.length,
          `${floor}F ${pc.label} hiding one flank suppresses sill (zero fog leakage)`,
        ).toBe(0);
        expect(
          extractSingleCellThresholdPaints(legacyHiddenFlankFwd, pc.gx, pc.gy, { floor }).thresholdPaints.length,
          `${floor}F ${pc.label} hiding one forward flank suppresses sill (zero fog leakage)`,
        ).toBe(0);
      }
    }
  });

  it('[Audit 3dea46a9 P1 #3] suppresses phantom doorway threshold sills when side-peeking a 1x1 interior room pillar across ALL 4 orientations & 5 floors with zero fog leakage', () => {
    // 6x5 pillared room interior x in [1..6], y in [1..5] inside an 8x7 outer-walled shell.
    const buildSidePeekRoom = (
      pillarX: number,
      pillarY: number,
      opts?: {
        readonly fogOverride?: (x: number, y: number) => FogState | undefined;
        readonly walkableOverride?: (x: number, y: number, base: boolean) => boolean;
      },
    ) => {
      const rows: string[] = [];
      for (let y = 0; y < 7; y += 1) {
        let row = '';
        for (let x = 0; x < 8; x += 1) {
          const isOuterWall = x === 0 || y === 0 || x === 7 || y === 6;
          const isPillar = x === pillarX && y === pillarY;
          const baseWalkable = !isOuterWall && !isPillar;
          const walkable = opts?.walkableOverride?.(x, y, baseWalkable) ?? baseWalkable;
          row += walkable ? '.' : '#';
        }
        rows.push(row);
      }
      return buildGridFromAscii(rows, {
        legacyUndefined: true,
        ...(opts?.fogOverride !== undefined ? { fogOverride: opts.fogOverride } : {}),
      });
    };

    const sidePeekCases: readonly {
      readonly label: string;
      readonly targetX: number;
      readonly targetY: number;
      readonly pillarX: number;
      readonly pillarY: number;
      readonly shadowFlankX: number;
      readonly shadowFlankY: number;
      readonly altShadowFlankX: number;
      readonly altShadowFlankY: number;
    }[] = [
      {
        label: 'south pillar (exact 6x5 room side-peek)',
        targetX: 5,
        targetY: 1,
        pillarX: 5,
        pillarY: 2,
        shadowFlankX: 6,
        shadowFlankY: 2,
        altShadowFlankX: 4,
        altShadowFlankY: 2,
      },
      {
        label: 'north pillar',
        targetX: 5,
        targetY: 5,
        pillarX: 5,
        pillarY: 4,
        shadowFlankX: 6,
        shadowFlankY: 4,
        altShadowFlankX: 4,
        altShadowFlankY: 4,
      },
      {
        label: 'east pillar',
        targetX: 1,
        targetY: 3,
        pillarX: 2,
        pillarY: 3,
        shadowFlankX: 2,
        shadowFlankY: 4,
        altShadowFlankX: 2,
        altShadowFlankY: 2,
      },
      {
        label: 'west pillar',
        targetX: 6,
        targetY: 3,
        pillarX: 5,
        pillarY: 3,
        shadowFlankX: 5,
        shadowFlankY: 4,
        altShadowFlankX: 5,
        altShadowFlankY: 2,
      },
    ];

    for (const floor of ALL_FLOORS) {
      for (const sc of sidePeekCases) {
        const hiddenFloorFlank = buildSidePeekRoom(sc.pillarX, sc.pillarY, {
          fogOverride: (x, y) =>
            x === sc.shadowFlankX && y === sc.shadowFlankY ? 'hidden' : 'visible',
        });
        const hiddenWallFlank = buildSidePeekRoom(sc.pillarX, sc.pillarY, {
          fogOverride: (x, y) =>
            x === sc.shadowFlankX && y === sc.shadowFlankY ? 'hidden' : 'visible',
          walkableOverride: (x, y, base) =>
            x === sc.shadowFlankX && y === sc.shadowFlankY ? false : base,
        });
        const altHiddenFloorFlank = buildSidePeekRoom(sc.pillarX, sc.pillarY, {
          fogOverride: (x, y) =>
            x === sc.altShadowFlankX && y === sc.altShadowFlankY ? 'hidden' : 'visible',
        });
        const visibleWallFlank = buildSidePeekRoom(sc.pillarX, sc.pillarY, {
          walkableOverride: (x, y, base) =>
            x === sc.shadowFlankX && y === sc.shadowFlankY ? false : base,
        });

        for (const useMapLookup of [false, true] as const) {
          const mode = useMapLookup ? 'cellLookup' : 'gridCells';
          const resHiddenFloor = extractSingleCellThresholdPaints(
            hiddenFloorFlank,
            sc.targetX,
            sc.targetY,
            { floor, useMapLookup },
          );
          const resHiddenWall = extractSingleCellThresholdPaints(
            hiddenWallFlank,
            sc.targetX,
            sc.targetY,
            { floor, useMapLookup },
          );
          const resAltHidden = extractSingleCellThresholdPaints(
            altHiddenFloorFlank,
            sc.targetX,
            sc.targetY,
            { floor, useMapLookup },
          );

          expect(
            resHiddenFloor.thresholdPaints.length,
            `${floor}F [${mode}] ${sc.label}: side-peek with hidden flank must emit ZERO phantom doorway sills`,
          ).toBe(0);
          expect(
            resHiddenWall.thresholdPaints,
            `${floor}F [${mode}] ${sc.label}: hidden floor vs hidden wall flank must be bit-identical (zero fog leakage)`,
          ).toEqual(resHiddenFloor.thresholdPaints);
          expect(
            resAltHidden.thresholdPaints.length,
            `${floor}F [${mode}] ${sc.label}: opposite-side peek must emit ZERO phantom doorway sills`,
          ).toBe(0);

          // Sanity: when the shadowed flank reveals as a real visible wall, the wall is no longer an
          // isolated 1x1 pillar so the doorway sill cleanly activates.
          const resVisibleWall = extractSingleCellThresholdPaints(
            visibleWallFlank,
            sc.targetX,
            sc.targetY,
            { floor, useMapLookup },
          );
          expect(
            resVisibleWall.thresholdPaints.length,
            `${floor}F [${mode}] ${sc.label}: revealing shadowed flank as visible wall activates doorway sill`,
          ).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });

  it('[Audit 6abb5136 P1 #3 + 9f796da8] retains doorway threshold sills on real padding=1 doorways (Failure A) and pillared-room Knight-move doorways (CE1 & CE2), and emits zero phantom sills on ruined-pillar room floor (Failure B) under real computeVisible across ALL 8 dihedral symmetries & 5 floors', () => {
    const W = 16;
    const H = 16;
    const transformPt = (
      x: number,
      y: number,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
    ): { readonly x: number; readonly y: number } => {
      const mx = mirror ? W - 1 - x : x;
      switch (rot) {
        case 0:
          return { x: mx, y };
        case 1:
          return { x: H - 1 - y, y: mx };
        case 2:
          return { x: W - 1 - mx, y: H - 1 - y };
        case 3:
          return { x: y, y: W - 1 - mx };
      }
    };

    const buildGridFromTiles = (
      tiles: readonly TileKind[],
      visibleMask: readonly boolean[],
      exploredMask?: Uint8Array,
      opts?: {
        readonly flipHiddenPts?: readonly { readonly x: number; readonly y: number }[];
        readonly explicitRoomPts?: readonly { readonly x: number; readonly y: number }[];
      },
    ): ReturnType<typeof buildGridFromAscii> => {
      const cells: DungeonRenderCell[] = [];
      const gridCells: Array<DungeonRenderCell | undefined> = new Array<
        DungeonRenderCell | undefined
      >(W * H);
      const cellLookup = new Map<string, DungeonRenderCell>();
      for (let y = 0; y < H; y += 1) {
        for (let x = 0; x < W; x += 1) {
          const idx = y * W + x;
          const fog: FogState =
            visibleMask[idx] === true
              ? 'visible'
              : exploredMask !== undefined && exploredMask[idx] === 1
                ? 'explored'
                : 'hidden';
          let walkable = tiles[idx] !== 'wall';
          if (
            opts?.flipHiddenPts !== undefined &&
            fog === 'hidden' &&
            opts.flipHiddenPts.some((pt) => pt.x === x && pt.y === y)
          ) {
            walkable = !walkable;
          }
          const isExplicitRoom =
            opts?.explicitRoomPts !== undefined &&
            opts.explicitRoomPts.some((pt) => pt.x === x && pt.y === y);
          const cell: DungeonRenderCell = {
            x,
            y,
            walkable,
            fog,
            marker: 'none',
            hasLantern: false,
            ...(isExplicitRoom ? { isCorridor: false } : {}),
          };
          cells.push(cell);
          gridCells[idx] = cell;
          cellLookup.set(`${x},${y}`, cell);
        }
      }
      return { width: W, height: H, cells, gridCells, cellLookup };
    };

    for (const rot of [0, 1, 2, 3] as const) {
      for (const mirror of [false, true] as const) {
        const symLabel = `rot=${rot} mirror=${String(mirror)}`;

        // --- Failure A: Real padding=1 doorway must RETAIN its carved stone doorway threshold sill ---
        const tilesA: TileKind[] = new Array<TileKind>(W * H).fill('wall');
        const exploredA = new Uint8Array(W * H);
        const setA = (bx: number, by: number, kind: TileKind, explored = false): void => {
          const pt = transformPt(bx, by, rot, mirror);
          tilesA[pt.y * W + pt.x] = kind;
          if (explored) exploredA[pt.y * W + pt.x] = 1;
        };
        for (let by = 1; by <= 3; by += 1) {
          for (let bx = 7; bx <= 10; bx += 1) {
            setA(bx, by, 'floor', true);
          }
        }
        for (let bx = 8; bx <= 10; bx += 1) {
          setA(bx, 5, 'corridor');
        }
        for (let by = 4; by <= 7; by += 1) {
          for (let bx = 11; bx <= 14; bx += 1) {
            setA(bx, by, 'floor');
          }
        }
        const originA = transformPt(12, 4, rot, mirror);
        const targetA = transformPt(10, 5, rot, mirror);
        const nwA = transformPt(9, 4, rot, mirror);
        const visA = computeVisible(W, H, tilesA, originA, 6);
        expect(visA[nwA.y * W + nwA.x], `Failure A ${symLabel}: nw wall hidden by real FOV`).toBe(false);

        const gridA = buildGridFromTiles(tilesA, visA, exploredA);
        const gridAFlipped = buildGridFromTiles(tilesA, visA, exploredA, { flipHiddenPts: [nwA] });

        // --- Failure B: Ruined-pillar room floor emits 0 sills; real flush doorway emits >= 3 paints ---
        const tilesB: TileKind[] = new Array<TileKind>(W * H).fill('wall');
        const setB = (bx: number, by: number, kind: TileKind): void => {
          const pt = transformPt(bx, by, rot, mirror);
          tilesB[pt.y * W + pt.x] = kind;
        };
        for (let by = 5; by <= 10; by += 1) {
          for (let bx = 5; bx <= 10; bx += 1) {
            setB(bx, by, 'floor');
          }
        }
        setB(6, 9, 'wall');
        setB(5, 11, 'corridor');
        setB(5, 12, 'corridor');
        const originB = transformPt(5, 12, rot, mirror);
        const targetB = transformPt(5, 9, rot, mirror);
        const doorwayB = transformPt(5, 11, rot, mirror);
        const visB = computeVisible(W, H, tilesB, originB, 6);
        const gridB = buildGridFromTiles(tilesB, visB);

        // Same flush room without the ruined pillar at (6,9): real corner doorway at doorwayB MUST emit >= 3 sill paints
        const tilesBNoPillar: TileKind[] = [...tilesB];
        const pillarBPt = transformPt(6, 9, rot, mirror);
        tilesBNoPillar[pillarBPt.y * W + pillarBPt.x] = 'floor';
        const visBNoPillar = computeVisible(W, H, tilesBNoPillar, originB, 6);
        const gridBNoPillar = buildGridFromTiles(tilesBNoPillar, visBNoPillar);

        // --- Counterexample 1: Pillared room + flush L-bend entry corridor viewed from (5,8) ---
        const tilesCe1: TileKind[] = [...tilesB];
        const setCe1 = (bx: number, by: number, kind: TileKind): void => {
          const pt = transformPt(bx, by, rot, mirror);
          tilesCe1[pt.y * W + pt.x] = kind;
        };
        setCe1(6, 12, 'corridor');
        setCe1(7, 12, 'corridor');
        const originCe1 = transformPt(5, 8, rot, mirror);
        const doorwayCe1 = transformPt(5, 11, rot, mirror);
        const roomMouthCe1 = transformPt(5, 10, rot, mirror);
        const hiddenCe1 = [transformPt(6, 12, rot, mirror), transformPt(7, 11, rot, mirror)];
        const visCe1 = computeVisible(W, H, tilesCe1, originCe1, 6);
        const gridCe1 = buildGridFromTiles(tilesCe1, visCe1, undefined, {
          explicitRoomPts: [roomMouthCe1],
        });
        const gridCe1Flipped = buildGridFromTiles(tilesCe1, visCe1, undefined, {
          explicitRoomPts: [roomMouthCe1],
          flipHiddenPts: hiddenCe1,
        });

        // --- Counterexample 2: North Room + 1-tile bridge T=(5,9) + South Pillared Room viewed from (5,12) ---
        const tilesCe2: TileKind[] = new Array<TileKind>(W * H).fill('wall');
        const setCe2 = (bx: number, by: number, kind: TileKind): void => {
          const pt = transformPt(bx, by, rot, mirror);
          tilesCe2[pt.y * W + pt.x] = kind;
        };
        for (let by = 7; by <= 8; by += 1) {
          for (let bx = 5; bx <= 9; bx += 1) {
            setCe2(bx, by, 'floor');
          }
        }
        setCe2(5, 9, 'corridor');
        for (let by = 10; by <= 14; by += 1) {
          for (let bx = 5; bx <= 9; bx += 1) {
            setCe2(bx, by, 'floor');
          }
        }
        setCe2(6, 11, 'wall');
        const originCe2 = transformPt(5, 12, rot, mirror);
        const doorwayCe2 = transformPt(5, 9, rot, mirror);
        const roomMouthCe2 = transformPt(5, 10, rot, mirror);
        const hiddenCe2 = [transformPt(6, 8, rot, mirror), transformPt(7, 9, rot, mirror)];
        const visCe2 = computeVisible(W, H, tilesCe2, originCe2, 6);
        const gridCe2 = buildGridFromTiles(tilesCe2, visCe2, undefined, {
          explicitRoomPts: [roomMouthCe2],
        });
        const gridCe2Flipped = buildGridFromTiles(tilesCe2, visCe2, undefined, {
          explicitRoomPts: [roomMouthCe2],
          flipHiddenPts: hiddenCe2,
        });

        for (const floor of ALL_FLOORS) {
          for (const useMapLookup of [false, true] as const) {
            const mode = useMapLookup ? 'cellLookup' : 'gridCells';
            const resA = extractSingleCellThresholdPaints(gridA, targetA.x, targetA.y, {
              floor,
              useMapLookup,
            });
            const resAFlipped = extractSingleCellThresholdPaints(gridAFlipped, targetA.x, targetA.y, {
              floor,
              useMapLookup,
            });
            expect(
              resA.thresholdPaints.length,
              `${floor}F [${mode}] Failure A ${symLabel}: real padding=1 doorway must emit threshold sill`,
            ).toBeGreaterThanOrEqual(3);
            expect(
              resAFlipped.thresholdPaints,
              `${floor}F [${mode}] Failure A ${symLabel}: hidden nw wall vs floor must be bit-identical`,
            ).toEqual(resA.thresholdPaints);

            const resBRoom = extractSingleCellThresholdPaints(gridB, targetB.x, targetB.y, {
              floor,
              useMapLookup,
            });
            expect(
              resBRoom.thresholdPaints.length,
              `${floor}F [${mode}] Failure B ${symLabel}: ruined-pillar room floor must emit ZERO sills`,
            ).toBe(0);
            expect(
              extractSingleCellThresholdPaints(gridBNoPillar, doorwayB.x, doorwayB.y, {
                floor,
                useMapLookup,
              }).thresholdPaints.length,
              `${floor}F [${mode}] Failure B ${symLabel}: real flush corner doorway (without 1-inset pillar) retains doorway sill`,
            ).toBeGreaterThanOrEqual(3);

            const resCe1 = extractSingleCellThresholdPaints(gridCe1, doorwayCe1.x, doorwayCe1.y, {
              floor,
              useMapLookup,
            });
            const resCe1Flipped = extractSingleCellThresholdPaints(
              gridCe1Flipped,
              doorwayCe1.x,
              doorwayCe1.y,
              { floor, useMapLookup },
            );
            expect(
              resCe1.thresholdPaints.length,
              `${floor}F [${mode}] CE1 ${symLabel}: real flush L-bend doorway emits threshold sill`,
            ).toBeGreaterThanOrEqual(3);
            expect(
              resCe1Flipped.thresholdPaints,
              `${floor}F [${mode}] CE1 ${symLabel}: hidden cells have zero fog leakage`,
            ).toEqual(resCe1.thresholdPaints);

            const resCe2 = extractSingleCellThresholdPaints(gridCe2, doorwayCe2.x, doorwayCe2.y, {
              floor,
              useMapLookup,
            });
            const resCe2Flipped = extractSingleCellThresholdPaints(
              gridCe2Flipped,
              doorwayCe2.x,
              doorwayCe2.y,
              { floor, useMapLookup },
            );
            expect(
              resCe2.thresholdPaints.length,
              `${floor}F [${mode}] CE2 ${symLabel}: real 1-tile padding=1 bridge doorway emits threshold sill`,
            ).toBeGreaterThanOrEqual(3);
            expect(
              resCe2Flipped.thresholdPaints,
              `${floor}F [${mode}] CE2 ${symLabel}: hidden cells have zero fog leakage`,
            ).toEqual(resCe2.thresholdPaints);
          }
        }
      }
    }
  });
});

// =============================================================================
// Criterion 2: 5 Distinct Floor Styles, Restrained Luminance & Strict Bounds
// =============================================================================

describe('Criterion 2: 5 distinct floor sill styles, restrained luminance & strict bounds', () => {
  const EAST_MOUTH_GRID = buildGridFromAscii([
    '######',
    '###..#',
    '#cc..#',
    '###..#',
    '######',
  ]);
  const WEST_MOUTH_GRID = buildGridFromAscii([
    '######',
    '#..###',
    '#..cc#',
    '#..###',
    '######',
  ]);
  const NORTH_MOUTH_GRID = buildGridFromAscii([
    '#####',
    '#...#',
    '#...#',
    '##c##',
    '##c##',
    '#####',
  ]);
  const SOUTH_MOUTH_GRID = buildGridFromAscii([
    '#####',
    '##c##',
    '##c##',
    '#...#',
    '#...#',
    '#####',
  ]);

  it('produces 5 mutually distinct floor threshold signatures (BOTH styles AND pure geometry) with fill luminance L <= 0.022', () => {
    const styleSigs = new Set<string>();
    const geomSigs = new Set<string>();

    for (const floor of ALL_FLOORS) {
      const { thresholdPaints } = extractSingleCellThresholdPaints(EAST_MOUTH_GRID, 2, 2, {
        floor,
        tileSize: 48,
      });
      expect(thresholdPaints.length, `${floor}F must emit threshold paints`).toBeGreaterThanOrEqual(3);

      const palette = FLOOR_THEMES[floor].palette;
      const fillPaints = thresholdPaints.filter((p) => p.op === 'fill' || p.op === 'fillRect');
      expect(fillPaints.length, `${floor}F must emit at least one fill backing surface`).toBeGreaterThanOrEqual(1);
      for (const fp of fillPaints) {
        const lumBase = compositeRgbaOverHexLuminance(fp.style, palette.floorBase);
        const lumWash = compositeRgbaOverHexLuminance(fp.style, palette.floorWash);
        expect(lumBase, `${floor}F fill ${fp.style} over floorBase L <= 0.022`).toBeLessThanOrEqual(0.022);
        expect(lumWash, `${floor}F fill ${fp.style} over floorWash L <= 0.022`).toBeLessThanOrEqual(0.022);
      }

      styleSigs.add(thresholdPaints.map((p) => `${p.op}:${p.style}`).join('|'));
      geomSigs.add(thresholdPaints.map((p) => p.geometrySig).join('|'));
    }

    expect(styleSigs.size, 'All 5 floors must have mutually distinct threshold color/op signatures').toBe(5);
    expect(geomSigs.size, 'All 5 floors must have mutually distinct pure-geometry threshold signatures').toBe(5);
  });

  it('[Audit bf14edab P2 #1] keeps explored-fog primary doorway sill strokes legible (CR >= 1.28:1) yet well below solid wall rims (< 4.5:1) across ALL 5 floors', () => {
    const exploredGrid = buildGridFromAscii(
      [
        '######',
        '###..#',
        '#cc..#',
        '###..#',
        '######',
      ],
      { fogOverride: (x, y) => (x === 2 && y === 2 ? 'explored' : 'visible') },
    );

    const mixHex = (fgHex: string, bgHex: string, alpha: number): string => {
      const f = hexToRgb(fgHex);
      const b = hexToRgb(bgHex);
      const r = Math.round(f.r * alpha + b.r * (1 - alpha));
      const g = Math.round(f.g * alpha + b.g * (1 - alpha));
      const bl = Math.round(f.b * alpha + b.b * (1 - alpha));
      return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${bl.toString(16).padStart(2, '0')}`;
    };

    const scaleColorAlpha = (style: string, mul: number): string => {
      const m = style.match(/^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/);
      if (m !== null) {
        const a = Number(m[4]) * mul;
        return `rgba(${m[1]},${m[2]},${m[3]},${a.toFixed(4)})`;
      }
      const rgb = hexToRgb(style);
      return `rgba(${rgb.r},${rgb.g},${rgb.b},${mul.toFixed(4)})`;
    };

    const matchesHexRgb = (style: string, targetHex: string): boolean => {
      const target = hexToRgb(targetHex);
      const m = style.match(/^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/);
      if (m !== null) {
        return Number(m[1]) === target.r && Number(m[2]) === target.g && Number(m[3]) === target.b;
      }
      if (style.startsWith('#')) {
        const rgb = hexToRgb(style);
        return rgb.r === target.r && rgb.g === target.g && rgb.b === target.b;
      }
      return false;
    };

    for (const floor of ALL_FLOORS) {
      const palette = FLOOR_THEMES[floor].palette;
      const exploredFloorHex = mixHex(palette.abyssBg, palette.floorBase, 0.5);
      const exploredFloorLum = relativeLuminance(exploredFloorHex);
      const visibleFloorLum = relativeLuminance(palette.floorBase);

      // 1. Explored-fog primary structural sill stroke legibility (every primary wallTrimStrong stroke >= 1.28:1).
      const { thresholdPaints: expPaints } = extractSingleCellThresholdPaints(exploredGrid, 2, 2, {
        floor,
        tileSize: 48,
      });
      const expStrokes = expPaints.filter((p) => p.op === 'stroke');
      expect(expStrokes.length, `${floor}F explored sill must emit stroke paints`).toBeGreaterThanOrEqual(2);

      const primaryExpStrokes = expStrokes.filter((sp) => matchesHexRgb(sp.style, palette.wallTrimStrong));
      expect(
        primaryExpStrokes.length,
        `${floor}F explored sill must paint primary structural strokes using wallTrimStrong`,
      ).toBeGreaterThanOrEqual(1);

      if (floor === 4) {
        // 4F sluice grate uses 5 transverse iron bars spanning >= 24px across the doorway mouth.
        const hasFullGrate = primaryExpStrokes.some(
          (sp) => sp.exactMaxY - sp.exactMinY >= 24 && sp.subpathCount >= 5,
        );
        expect(hasFullGrate, '4F primary sill stroke must span >= 24px with >= 5 transverse grate bars').toBe(true);
      } else {
        // 1F, 2F, 3F, 5F must paint wallTrimStrong onto a continuous main sill bar (actual drawn Y-span >= 24px),
        // strictly distinguishing main bars (34.5–39.3px) from short bolster ticks (3.2px), studs (7.2px) & end-pins (0px).
        const hasMainBar = primaryExpStrokes.some((sp) => sp.drawnSpanY >= 24);
        expect(
          hasMainBar,
          `${floor}F primary wallTrimStrong stroke must have actual drawn longitudinal span >= 24px`,
        ).toBe(true);
      }

      for (const sp of primaryExpStrokes) {
        const expStrokeLum = compositeRgbaOverHexLuminance(scaleColorAlpha(sp.style, sp.alpha), exploredFloorHex);
        const expCr = (expStrokeLum + 0.05) / (exploredFloorLum + 0.05);
        expect(
          expCr,
          `${floor}F explored primary sill stroke (${sp.style} @alpha=${sp.alpha}) CR=${expCr.toFixed(2)}:1 must be >= 1.28:1`,
        ).toBeGreaterThanOrEqual(1.28);
      }

      // 2. Real visible-tile restraint (< 4.5:1 across ALL visible strokes so sills never read as solid wall rims).
      const { thresholdPaints: visPaints } = extractSingleCellThresholdPaints(EAST_MOUTH_GRID, 2, 2, {
        floor,
        tileSize: 48,
      });
      const visStrokes = visPaints.filter((p) => p.op === 'stroke');
      expect(visStrokes.length, `${floor}F visible sill must emit stroke paints`).toBeGreaterThanOrEqual(2);
      for (const sp of visStrokes) {
        const visStrokeLum = compositeRgbaOverHexLuminance(scaleColorAlpha(sp.style, sp.alpha), palette.floorBase);
        const visCr = (Math.max(visStrokeLum, visibleFloorLum) + 0.05) / (Math.min(visStrokeLum, visibleFloorLum) + 0.05);
        expect(
          visCr,
          `${floor}F visible sill stroke (${sp.style} @alpha=${sp.alpha}) CR=${visCr.toFixed(2)}:1 must stay < 4.5:1`,
        ).toBeLessThan(4.5);
      }
    }
  });

  it('bounds EVERY painted stroke/fill strictly inside [tx,tx+tileSize]x[ty,ty+tileSize] and the [0,0.13*tileSize] mouth strip across all 5 floors, sizes [16..64], 4 edges, visible/explored alpha 0.62 & polluted context', () => {
    const cases: readonly {
      readonly edge: 'east' | 'west' | 'north' | 'south';
      readonly grid: ReturnType<typeof buildGridFromAscii>;
      readonly gx: number;
      readonly gy: number;
    }[] = [
      { edge: 'east', grid: EAST_MOUTH_GRID, gx: 2, gy: 2 },
      { edge: 'west', grid: WEST_MOUTH_GRID, gx: 3, gy: 2 },
      { edge: 'north', grid: NORTH_MOUTH_GRID, gx: 2, gy: 3 },
      { edge: 'south', grid: SOUTH_MOUTH_GRID, gx: 2, gy: 2 },
    ];
    const eps = 1e-4;

    for (const floor of ALL_FLOORS) {
      for (const tileSize of THRESHOLD_SIZES) {
        const depth = tileSize * 0.13;
        const inset = tileSize * 0.08;
        for (const c of cases) {
          for (const origin of [
            [0, 0],
            [-96, -144],
          ] as const) {
            const tx = origin[0] + c.gx * tileSize;
            const ty = origin[1] + c.gy * tileSize;

            const cleanVis = extractSingleCellThresholdPaints(c.grid, c.gx, c.gy, {
              floor,
              tileSize,
              originX: origin[0],
              originY: origin[1],
            });
            const pollutedVis = extractSingleCellThresholdPaints(c.grid, c.gx, c.gy, {
              floor,
              tileSize,
              originX: origin[0],
              originY: origin[1],
              polluteContext: true,
            });
            expect(pollutedVis.thresholdPaints, `${floor}F ${c.edge} ${tileSize}px polluted ctx parity`).toEqual(
              cleanVis.thresholdPaints,
            );

            // Verify visible paints: exact bounds inside tile AND inside [0, 0.13*tileSize] strip + [0.08, 0.92] inset
            expect(cleanVis.thresholdPaints.length).toBeGreaterThanOrEqual(3);
            for (const p of cleanVis.thresholdPaints) {
              expect(p.alpha).toBeCloseTo(1, 5);
              if (p.op === 'stroke') {
                expect(p.lineCap).toBe('butt');
                expect(p.lineJoin).toBe('miter');
              }
              expect(p.exactMinX, `${floor}F ${c.edge} ${tileSize}px minX`).toBeGreaterThanOrEqual(tx - eps);
              expect(p.exactMaxX, `${floor}F ${c.edge} ${tileSize}px maxX`).toBeLessThanOrEqual(tx + tileSize + eps);
              expect(p.exactMinY, `${floor}F ${c.edge} ${tileSize}px minY`).toBeGreaterThanOrEqual(ty - eps);
              expect(p.exactMaxY, `${floor}F ${c.edge} ${tileSize}px maxY`).toBeLessThanOrEqual(ty + tileSize + eps);

              if (c.edge === 'east') {
                expect(p.exactMinX).toBeGreaterThanOrEqual(tx + tileSize - depth - eps);
                expect(p.exactMinY).toBeGreaterThanOrEqual(ty + inset - eps);
                expect(p.exactMaxY).toBeLessThanOrEqual(ty + tileSize - inset + eps);
              } else if (c.edge === 'west') {
                expect(p.exactMaxX).toBeLessThanOrEqual(tx + depth + eps);
                expect(p.exactMinY).toBeGreaterThanOrEqual(ty + inset - eps);
                expect(p.exactMaxY).toBeLessThanOrEqual(ty + tileSize - inset + eps);
              } else if (c.edge === 'north') {
                expect(p.exactMaxY).toBeLessThanOrEqual(ty + depth + eps);
                expect(p.exactMinX).toBeGreaterThanOrEqual(tx + inset - eps);
                expect(p.exactMaxX).toBeLessThanOrEqual(tx + tileSize - inset + eps);
              } else {
                expect(p.exactMinY).toBeGreaterThanOrEqual(ty + tileSize - depth - eps);
                expect(p.exactMinX).toBeGreaterThanOrEqual(tx + inset - eps);
                expect(p.exactMaxX).toBeLessThanOrEqual(tx + tileSize - inset + eps);
              }
            }
          }
        }
      }

      // Explored corridor tile renders identical geometry: paint 0 is the 100%-opaque explored-veiled
      // floorBase substrate under-bed (alpha 1), and all subsequent sill relief paints render at 0.62 alpha.
      const exploredGrid = buildGridFromAscii(
        [
          '######',
          '###..#',
          '#cc..#',
          '###..#',
          '######',
        ],
        { fogOverride: (x, y) => (x === 2 && y === 2 ? 'explored' : 'visible') },
      );
      const visRes = extractSingleCellThresholdPaints(EAST_MOUTH_GRID, 2, 2, { floor, tileSize: 48 });
      const expRes = extractSingleCellThresholdPaints(exploredGrid, 2, 2, { floor, tileSize: 48 });
      const floorPal = FLOOR_THEMES[floor].palette;
      const abyssRgb = hexToRgb(floorPal.abyssBg);
      const baseRgb = hexToRgb(floorPal.floorBase);
      const expectedExploredSub = `#${Math.round((abyssRgb.r + baseRgb.r) * 0.5)
        .toString(16)
        .padStart(2, '0')}${Math.round((abyssRgb.g + baseRgb.g) * 0.5)
        .toString(16)
        .padStart(2, '0')}${Math.round((abyssRgb.b + baseRgb.b) * 0.5)
        .toString(16)
        .padStart(2, '0')}`;
      expect(expRes.thresholdPaints.length).toBe(visRes.thresholdPaints.length);
      for (let i = 0; i < expRes.thresholdPaints.length; i += 1) {
        const vp = visRes.thresholdPaints[i];
        const ep = expRes.thresholdPaints[i];
        expect(ep?.geometrySig).toBe(vp?.geometrySig);
        if (i === 0) {
          expect(vp?.style.toLowerCase()).toBe(floorPal.floorBase.toLowerCase());
          expect(ep?.style.toLowerCase()).toBe(expectedExploredSub.toLowerCase());
          expect(ep?.alpha).toBeCloseTo(1, 5);
        } else {
          expect(ep?.style).toBe(vp?.style);
          expect(ep?.alpha).toBeCloseTo(0.62, 5);
        }
      }
    }
  });

  it('[Audit 5e7c7b42 P1 #1] paints doorway threshold sills strictly AFTER mistFeather on visible corridor tiles bordering explored room mouths across all 4 edges and all 5 floors', () => {
    const tileSize = 48;
    const mistFeather = tileSize * 0.14;
    const eps = 0.05;
    const edgeCases: readonly {
      readonly edge: 'east' | 'west' | 'north' | 'south';
      readonly rows: readonly string[];
      readonly gx: number;
      readonly gy: number;
      readonly mouthX: number;
      readonly mouthY: number;
    }[] = [
      {
        edge: 'east',
        rows: [
          '######',
          '###..#',
          '#cc..#',
          '###..#',
          '######',
        ],
        gx: 2,
        gy: 2,
        mouthX: 3,
        mouthY: 2,
      },
      {
        edge: 'west',
        rows: [
          '######',
          '#..###',
          '#..cc#',
          '#..###',
          '######',
        ],
        gx: 3,
        gy: 2,
        mouthX: 2,
        mouthY: 2,
      },
      {
        edge: 'north',
        rows: [
          '#####',
          '#...#',
          '#...#',
          '##c##',
          '##c##',
          '#####',
        ],
        gx: 2,
        gy: 3,
        mouthX: 2,
        mouthY: 2,
      },
      {
        edge: 'south',
        rows: [
          '#####',
          '##c##',
          '##c##',
          '#...#',
          '#...#',
          '#####',
        ],
        gx: 2,
        gy: 2,
        mouthX: 2,
        mouthY: 3,
      },
    ];

    for (const floor of ALL_FLOORS) {
      for (const c of edgeCases) {
        const grid = buildGridFromAscii(c.rows, {
          fogOverride: (x, y) => (x === c.mouthX && y === c.mouthY ? 'explored' : 'visible'),
        });
        const tx = c.gx * tileSize;
        const ty = c.gy * tileSize;
        const { spy, thresholdPaints } = extractSingleCellThresholdPaints(grid, c.gx, c.gy, {
          floor,
          tileSize,
        });

        expect(thresholdPaints.length, `${floor}F ${c.edge} visible->explored must emit sill`).toBeGreaterThanOrEqual(3);

        const mistIndices: number[] = [];
        const thresholdIndices: number[] = [];
        for (let i = 0; i < spy.paints.length; i += 1) {
          const p = spy.paints[i];
          if (p === undefined) continue;
          if (!p.style.startsWith('L(') && !p.style.startsWith('R(')) {
            thresholdIndices.push(i);
            continue;
          }
          if (p.op === 'fillRect' && p.style.startsWith('L(')) {
            const matchesEdgeMist =
              (c.edge === 'east' &&
                Math.abs(p.exactMinX - (tx + tileSize - mistFeather)) < eps &&
                Math.abs(p.exactMaxX - (tx + tileSize)) < eps) ||
              (c.edge === 'west' &&
                Math.abs(p.exactMinX - tx) < eps &&
                Math.abs(p.exactMaxX - (tx + mistFeather)) < eps) ||
              (c.edge === 'north' &&
                Math.abs(p.exactMinY - ty) < eps &&
                Math.abs(p.exactMaxY - (ty + mistFeather)) < eps) ||
              (c.edge === 'south' &&
                Math.abs(p.exactMinY - (ty + tileSize - mistFeather)) < eps &&
                Math.abs(p.exactMaxY - (ty + tileSize)) < eps);
            if (matchesEdgeMist) {
              mistIndices.push(i);
            }
          }
        }

        expect(mistIndices.length, `${floor}F ${c.edge} must paint 1 doorway-edge mistFeather`).toBe(1);
        const mistIdx = mistIndices[0] ?? -1;
        const firstSillIdx = thresholdIndices[0] ?? -1;
        expect(
          firstSillIdx,
          `${floor}F ${c.edge} ALL doorway sill ops (first=${firstSillIdx}) must paint strictly AFTER mistFeather (idx=${mistIdx})`,
        ).toBeGreaterThan(mistIdx);
      }
    }
  });
});

// =============================================================================
// Criterion 3: 100% StaticDungeonCache Incremental-vs-Cold Parity
// =============================================================================

describe('Criterion 3: 100% StaticDungeonCache incremental-vs-cold parity & zero fog leakage', () => {
  const CACHE_MAP: readonly string[] = [
    '############',
    '#####......#',
    '#cccc......#',
    '#####......#',
    '############',
    '############',
    '############',
    '############',
  ];

  function makeView(
    floor: FloorNumber,
    opts?: {
      readonly legacyUndefined?: boolean;
      readonly fogOverride?: (x: number, y: number) => FogState | undefined;
      readonly isCorridorOverride?: (
        x: number,
        y: number,
        base: boolean | undefined,
      ) => boolean | undefined;
      readonly walkableOverride?: (x: number, y: number, base: boolean) => boolean;
      readonly playerX?: number;
      readonly playerY?: number;
    },
  ): DungeonRenderView {
    const built = buildGridFromAscii(CACHE_MAP, opts);
    const cells: DungeonRenderCell[] = built.cells.map((c) => {
      const walkable =
        opts?.walkableOverride !== undefined
          ? opts.walkableOverride(c.x, c.y, c.walkable)
          : c.walkable;
      return walkable === c.walkable ? c : { ...c, walkable };
    });
    return {
      floor,
      width: built.width,
      height: built.height,
      playerX: opts?.playerX ?? Number.NaN,
      playerY: opts?.playerY ?? Number.NaN,
      cells,
    };
  }

  function renderColdTilePaints(
    view: DungeonRenderView,
    gx: number,
    gy: number,
  ) {
    disposeTileCaches();
    if (activeDom !== null) activeDom.restore();
    activeDom = installSpyDom();
    const geom = computeViewportGeometry(
      view.width,
      view.height,
      VIEWPORT.width,
      VIEWPORT.height,
      view.playerX,
      view.playerY,
    );
    const pad = geom.tileSize * 2;
    const tx = geom.originX + pad + gx * geom.tileSize;
    const ty = geom.originY + pad + gy * geom.tileSize;

    const main = createGeometrySpyCtx();
    drawDungeonViewport(main.ctx, view, VIEWPORT.width, VIEWPORT.height, 0, {
      skipPlayerToken: true,
    });
    const sc = activeDom.findStaticCanvas();
    expect(sc).toBeDefined();
    if (sc === undefined) return [];
    expect(sc.spy.getSaveDepth()).toBe(0);
    return extractTileLocalizedPaints(sc.spy.paints, tx, ty, geom.tileSize);
  }

  it('matches cold rebuild bit-for-bit across doorway discovery (hidden->visible), room corner reveal (ne/se), ALL 6 isCorridor tri-state toggles & hasShift scroll-blit', () => {
    for (const floor of [1, 3, 5] as const) {
      const geom = computeViewportGeometry(12, 8, VIEWPORT.width, VIEWPORT.height);
      const pad = geom.tileSize * 2;
      const mouthTx = geom.originX + pad + 4 * geom.tileSize;
      const mouthTy = geom.originY + pad + 2 * geom.tileSize;

      // 1. Zero hidden-tile fog leakage behind doorway mouth (5,2):
      const hiddenRoom = makeView(floor, {
        fogOverride: (x, y) => (x >= 5 ? 'hidden' : 'visible'),
      });
      const hiddenCorridor = makeView(floor, {
        fogOverride: (x, y) => (x >= 5 ? 'hidden' : 'visible'),
        isCorridorOverride: (x, y, base) => (x === 5 && y === 2 ? true : base),
      });
      const hiddenWall = makeView(floor, {
        fogOverride: (x, y) => (x >= 5 ? 'hidden' : 'visible'),
        walkableOverride: (x, y, base) => (x === 5 && y === 2 ? false : base),
      });
      const coldHiddenRoom = renderColdTilePaints(hiddenRoom, 4, 2);
      expect(renderColdTilePaints(hiddenCorridor, 4, 2)).toEqual(coldHiddenRoom);
      expect(renderColdTilePaints(hiddenWall, 4, 2)).toEqual(coldHiddenRoom);

      // 2. Doorway discovery (hidden -> visible on room mouth (5,2)) + steady frame + ALL 6 isCorridor tri-state toggles:
      const discovered = makeView(floor, {
        fogOverride: (x, y) => (x >= 6 || (x === 5 && y !== 2) ? 'hidden' : 'visible'),
      });
      const coldDiscovered = renderColdTilePaints(discovered, 4, 2);
      expect(coldDiscovered.length).toBeGreaterThan(coldHiddenRoom.length);

      disposeTileCaches();
      if (activeDom !== null) activeDom.restore();
      activeDom = installSpyDom();
      const main = createGeometrySpyCtx();
      drawDungeonViewport(main.ctx, hiddenRoom, VIEWPORT.width, VIEWPORT.height, 0.1, {
        skipPlayerToken: true,
      });
      const sc = activeDom.findStaticCanvas();
      expect(sc).toBeDefined();
      if (sc === undefined) return;

      // Step A: hidden -> visible discovery of mouth (5,2)
      sc.spy.reset();
      drawDungeonViewport(main.ctx, discovered, VIEWPORT.width, VIEWPORT.height, 0.2, {
        skipPlayerToken: true,
      });
      expect(sc.spy.getSaveDepth()).toBe(0);
      expect(sc.spy.counts.clearRect, `${floor}F doorway discovery uses incremental patch`).toBe(1);
      expect(extractTileLocalizedPaints(sc.spy.paints, mouthTx, mouthTy, geom.tileSize)).toEqual(
        coldDiscovered,
      );

      // Step B: Steady cloned frame -> 0 static redraws
      sc.spy.reset();
      drawDungeonViewport(
        main.ctx,
        { ...discovered, cells: discovered.cells.map((c) => ({ ...c })) },
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      );
      expect(sc.spy.counts.clearRect).toBe(0);
      expect(sc.spy.counts.stroke).toBe(0);

      // Step C: Mixed explicit corridor (4,2) + undefined mouth (5,2) where NE=(5,1) & SE=(5,3) are hidden ->
      //         cycle ALL 6 isCorridor transitions on (5,2): false -> undefined -> true -> false -> true -> undefined -> false!
      const triStates: readonly (boolean | undefined)[] = [
        undefined,
        true,
        false,
        true,
        undefined,
        false,
      ];
      // Precompute cold reference for each of the 3 states without resetting our active incremental cache:
      const coldByState = new Map<string, ReturnType<typeof renderColdTilePaints>>();
      const makeTriView = (state: boolean | undefined) =>
        makeView(floor, {
          fogOverride: (x, y) => (x >= 6 || (x === 5 && y !== 2) ? 'hidden' : 'visible'),
          isCorridorOverride: (x, y, base) => (x === 5 && y === 2 ? state : base),
        });
      // Save/run cold refs first, then run a clean incremental session through all transitions:
      for (const st of [false, undefined, true] as const) {
        coldByState.set(String(st), renderColdTilePaints(makeTriView(st), 4, 2));
      }
      // Verify false (explicit room -> threshold ON) differs from undefined (hidden NE/SE -> threshold OFF)
      expect(coldByState.get('false')).not.toEqual(coldByState.get('undefined'));
      expect(coldByState.get('false')).not.toEqual(coldByState.get('true'));

      disposeTileCaches();
      if (activeDom !== null) activeDom.restore();
      activeDom = installSpyDom();
      const triMain = createGeometrySpyCtx();
      drawDungeonViewport(triMain.ctx, makeTriView(false), VIEWPORT.width, VIEWPORT.height, 0.1, {
        skipPlayerToken: true,
      });
      const triSc = activeDom.findStaticCanvas();
      expect(triSc).toBeDefined();
      if (triSc === undefined) return;

      let stepTime = 0.2;
      for (const nextState of triStates) {
        triSc.spy.reset();
        drawDungeonViewport(
          triMain.ctx,
          makeTriView(nextState),
          VIEWPORT.width,
          VIEWPORT.height,
          stepTime,
          { skipPlayerToken: true },
        );
        stepTime += 0.1;
        expect(triSc.spy.getSaveDepth()).toBe(0);
        expect(triSc.spy.counts.clearRect, `${floor}F isCorridor -> ${String(nextState)} incremental patch`).toBe(1);
        expect(
          extractTileLocalizedPaints(triSc.spy.paints, mouthTx, mouthTy, geom.tileSize),
          `${floor}F isCorridor -> ${String(nextState)} matches cold rebuild`,
        ).toEqual(coldByState.get(String(nextState)));
      }

      // Step D: Diagonal SE=(5,3) reveal (with NE=(5,1) kept hidden) on BOTH mixed explicit-corridor + undefined-mouth AND full legacy mode!
      for (const legacyAll of [false, true] as const) {
        const beforeDiag = makeView(floor, {
          legacyUndefined: legacyAll,
          fogOverride: (x, y) => (x === 5 && (y === 1 || y === 3) ? 'hidden' : 'visible'),
          isCorridorOverride: (x, y, base) =>
            !legacyAll && x === 5 && y === 2 ? undefined : base,
        });
        const afterDiag = makeView(floor, {
          legacyUndefined: legacyAll,
          fogOverride: (x, y) => (x === 5 && y === 1 ? 'hidden' : 'visible'),
          isCorridorOverride: (x, y, base) =>
            !legacyAll && x === 5 && y === 2 ? undefined : base,
        });
        const coldBeforeDiag = renderColdTilePaints(beforeDiag, 4, 2);
        const coldAfterDiag = renderColdTilePaints(afterDiag, 4, 2);
        expect(coldAfterDiag.length, `${floor}F legacyAll=${String(legacyAll)} SE reveal activates threshold`).toBeGreaterThan(
          coldBeforeDiag.length,
        );

        disposeTileCaches();
        if (activeDom !== null) activeDom.restore();
        activeDom = installSpyDom();
        const diagMain = createGeometrySpyCtx();
        drawDungeonViewport(diagMain.ctx, beforeDiag, VIEWPORT.width, VIEWPORT.height, 0.1, {
          skipPlayerToken: true,
        });
        const diagSc = activeDom.findStaticCanvas();
        expect(diagSc).toBeDefined();
        if (diagSc === undefined) return;

        diagSc.spy.reset();
        drawDungeonViewport(diagMain.ctx, afterDiag, VIEWPORT.width, VIEWPORT.height, 0.2, {
          skipPlayerToken: true,
        });
        expect(diagSc.spy.getSaveDepth()).toBe(0);
        expect(diagSc.spy.counts.clearRect).toBe(1);
        expect(
          extractTileLocalizedPaints(diagSc.spy.paints, mouthTx, mouthTy, geom.tileSize),
          `${floor}F legacyAll=${String(legacyAll)} incremental SE reveal matches cold rebuild`,
        ).toEqual(coldAfterDiag);
      }

      // Step E: Simultaneous hasShift scroll-blit (> 2*tileSize pad) + SE diagonal doorway reveal!
      const shiftBefore = makeView(floor, {
        legacyUndefined: true,
        fogOverride: (x, y) => (x === 5 && (y === 1 || y === 3) ? 'hidden' : 'visible'),
        playerX: 2,
        playerY: 2,
      });
      const shiftAfter = makeView(floor, {
        legacyUndefined: true,
        fogOverride: (x, y) => (x === 5 && y === 1 ? 'hidden' : 'visible'),
        playerX: 5,
        playerY: 2,
      });
      const shiftGeom = computeViewportGeometry(12, 8, VIEWPORT.width, VIEWPORT.height, 5, 2);
      const shiftPad = shiftGeom.tileSize * 2;
      const shiftTx = shiftGeom.originX + shiftPad + 4 * shiftGeom.tileSize;
      const shiftTy = shiftGeom.originY + shiftPad + 2 * shiftGeom.tileSize;
      const coldShiftAfter = renderColdTilePaints(shiftAfter, 4, 2);

      disposeTileCaches();
      if (activeDom !== null) activeDom.restore();
      activeDom = installSpyDom();
      const shiftMain = createGeometrySpyCtx();
      drawDungeonViewport(shiftMain.ctx, shiftBefore, VIEWPORT.width, VIEWPORT.height, 0.1, {
        skipPlayerToken: true,
      });
      const shiftSc = activeDom.findStaticCanvas();
      expect(shiftSc).toBeDefined();
      if (shiftSc === undefined) return;

      shiftSc.spy.reset();
      drawDungeonViewport(shiftMain.ctx, shiftAfter, VIEWPORT.width, VIEWPORT.height, 0.2, {
        skipPlayerToken: true,
      });
      expect(shiftSc.spy.getSaveDepth()).toBe(0);
      expect(shiftSc.spy.counts.drawImage, `${floor}F scroll > pad triggers static self-blit`).toBe(1);
      expect(shiftSc.spy.counts.clearRect, `${floor}F scroll + doorway reveal stays incremental`).toBe(1);
      expect(
        extractTileLocalizedPaints(shiftSc.spy.paints, shiftTx, shiftTy, shiftGeom.tileSize),
        `${floor}F hasShift + SE reveal matches cold rebuild bit-for-bit`,
      ).toEqual(coldShiftAfter);
    }
  });

  it('[Audit 5e7c7b42 P1 #1] matches cold rebuild bit-for-bit when toggling hidden<->visible on mouthFwd (±2,0)/(0,±2) and Knight-move flankFwd (±2,±1)/(±1,±2) in legacy & mixed modes', () => {
    const HORIZ_CORNER_MAP: readonly string[] = [
      '############',
      '#cc..##..cc#',
      '###..##..###',
      '############',
      '###..##..###',
      '#cc..##..cc#',
      '############',
      '############',
    ];
    const VERT_CORNER_MAP: readonly string[] = [
      '#############',
      '#..#..#c###c#',
      '#..#..#c###c#',
      '#c###c#..#..#',
      '#c###c#..#..#',
      '#############',
      '#############',
      '#############',
    ];

    const toggleCases: readonly {
      readonly label: string;
      readonly rows: readonly string[];
      readonly corridorX: number;
      readonly corridorY: number;
      readonly mouthX: number;
      readonly mouthY: number;
      readonly toggleX: number;
      readonly toggleY: number;
    }[] = [
      // All 4 distance-2 cardinal mouthFwd offsets: (+2,0), (-2,0), (0,-2), (0,+2)
      { label: 'mouthFwd (+2,0)', rows: HORIZ_CORNER_MAP, corridorX: 2, corridorY: 1, mouthX: 3, mouthY: 1, toggleX: 4, toggleY: 1 },
      { label: 'mouthFwd (-2,0)', rows: HORIZ_CORNER_MAP, corridorX: 9, corridorY: 1, mouthX: 8, mouthY: 1, toggleX: 7, toggleY: 1 },
      { label: 'mouthFwd (0,-2)', rows: VERT_CORNER_MAP, corridorX: 1, corridorY: 3, mouthX: 1, mouthY: 2, toggleX: 1, toggleY: 1 },
      { label: 'mouthFwd (0,+2)', rows: VERT_CORNER_MAP, corridorX: 7, corridorY: 2, mouthX: 7, mouthY: 3, toggleX: 7, toggleY: 4 },
      // All 8 Knight-move flankFwd offsets: (±2,±1) and (±1,±2)
      { label: 'flankFwd (+2,+1)', rows: HORIZ_CORNER_MAP, corridorX: 2, corridorY: 1, mouthX: 3, mouthY: 1, toggleX: 4, toggleY: 2 },
      { label: 'flankFwd (+2,-1)', rows: HORIZ_CORNER_MAP, corridorX: 2, corridorY: 5, mouthX: 3, mouthY: 5, toggleX: 4, toggleY: 4 },
      { label: 'flankFwd (-2,+1)', rows: HORIZ_CORNER_MAP, corridorX: 9, corridorY: 1, mouthX: 8, mouthY: 1, toggleX: 7, toggleY: 2 },
      { label: 'flankFwd (-2,-1)', rows: HORIZ_CORNER_MAP, corridorX: 9, corridorY: 5, mouthX: 8, mouthY: 5, toggleX: 7, toggleY: 4 },
      { label: 'flankFwd (+1,-2)', rows: VERT_CORNER_MAP, corridorX: 1, corridorY: 3, mouthX: 1, mouthY: 2, toggleX: 2, toggleY: 1 },
      { label: 'flankFwd (-1,-2)', rows: VERT_CORNER_MAP, corridorX: 5, corridorY: 3, mouthX: 5, mouthY: 2, toggleX: 4, toggleY: 1 },
      { label: 'flankFwd (+1,+2)', rows: VERT_CORNER_MAP, corridorX: 7, corridorY: 2, mouthX: 7, mouthY: 3, toggleX: 8, toggleY: 4 },
      { label: 'flankFwd (-1,+2)', rows: VERT_CORNER_MAP, corridorX: 11, corridorY: 2, mouthX: 11, mouthY: 3, toggleX: 10, toggleY: 4 },
    ];

    const makeCustomView = (
      rows: readonly string[],
      floor: FloorNumber,
      legacyAll: boolean,
      mouthX: number,
      mouthY: number,
      toggleX: number,
      toggleY: number,
      toggleFog: FogState,
    ): DungeonRenderView => {
      const built = buildGridFromAscii(rows, {
        legacyUndefined: legacyAll,
        fogOverride: (x, y) => (x === toggleX && y === toggleY ? toggleFog : 'visible'),
        isCorridorOverride: (x, y, base) =>
          !legacyAll && x === mouthX && y === mouthY ? undefined : base,
      });
      return {
        floor,
        width: built.width,
        height: built.height,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: built.cells,
      };
    };

    for (const legacyAll of [true, false] as const) {
      for (const tc of toggleCases) {
        const floor: FloorNumber = legacyAll ? 2 : 4;
        const hiddenView = makeCustomView(
          tc.rows,
          floor,
          legacyAll,
          tc.mouthX,
          tc.mouthY,
          tc.toggleX,
          tc.toggleY,
          'hidden',
        );
        const visibleView = makeCustomView(
          tc.rows,
          floor,
          legacyAll,
          tc.mouthX,
          tc.mouthY,
          tc.toggleX,
          tc.toggleY,
          'visible',
        );

        const coldHidden = renderColdTilePaints(hiddenView, tc.corridorX, tc.corridorY);
        const coldVisible = renderColdTilePaints(visibleView, tc.corridorX, tc.corridorY);
        expect(
          coldVisible.length,
          `legacyAll=${String(legacyAll)} ${tc.label}: visible quadrant activates sill`,
        ).toBeGreaterThan(coldHidden.length);

        const geom = computeViewportGeometry(
          hiddenView.width,
          hiddenView.height,
          VIEWPORT.width,
          VIEWPORT.height,
        );
        const pad = geom.tileSize * 2;
        const corrTx = geom.originX + pad + tc.corridorX * geom.tileSize;
        const corrTy = geom.originY + pad + tc.corridorY * geom.tileSize;

        disposeTileCaches();
        if (activeDom !== null) activeDom.restore();
        activeDom = installSpyDom();
        const main = createGeometrySpyCtx();
        drawDungeonViewport(main.ctx, hiddenView, VIEWPORT.width, VIEWPORT.height, 0.1, {
          skipPlayerToken: true,
        });
        const sc = activeDom.findStaticCanvas();
        expect(sc).toBeDefined();
        if (sc === undefined) return;

        // 1. hidden -> visible incremental patch
        sc.spy.reset();
        drawDungeonViewport(main.ctx, visibleView, VIEWPORT.width, VIEWPORT.height, 0.2, {
          skipPlayerToken: true,
        });
        expect(sc.spy.getSaveDepth()).toBe(0);
        expect(
          sc.spy.counts.clearRect,
          `legacyAll=${String(legacyAll)} ${tc.label} hidden->visible uses incremental patch`,
        ).toBe(1);
        expect(
          extractTileLocalizedPaints(sc.spy.paints, corrTx, corrTy, geom.tileSize),
          `legacyAll=${String(legacyAll)} ${tc.label} hidden->visible matches cold rebuild bit-for-bit`,
        ).toEqual(coldVisible);

        // 2. visible -> hidden incremental patch
        sc.spy.reset();
        drawDungeonViewport(main.ctx, hiddenView, VIEWPORT.width, VIEWPORT.height, 0.3, {
          skipPlayerToken: true,
        });
        expect(sc.spy.getSaveDepth()).toBe(0);
        expect(
          sc.spy.counts.clearRect,
          `legacyAll=${String(legacyAll)} ${tc.label} visible->hidden uses incremental patch`,
        ).toBe(1);
        expect(
          extractTileLocalizedPaints(sc.spy.paints, corrTx, corrTy, geom.tileSize),
          `legacyAll=${String(legacyAll)} ${tc.label} visible->hidden matches cold rebuild bit-for-bit`,
        ).toEqual(coldHidden);
      }
    }
  });

  it('[Audit f6a74e0a P1 #1] matches cold rebuild bit-for-bit when toggling hidden<->visible on a pillared room Knight-move flankFwd in legacy & mixed modes', () => {
    const PILLARED_MAP: readonly string[] = [
      '##########',
      '###.....##',
      '#cc.#.#.##',
      '###.....##',
      '###.#.#.##',
      '###.....##',
      '##########',
    ];
    // Corridor mouth (2,2), mouth=(3,2), pillar at mouthFwd=(4,2), Knight-move flankFwd=(4,3)
    const makePillaredView = (legacyAll: boolean, flankFwdFog: FogState): DungeonRenderView => {
      const built = buildGridFromAscii(PILLARED_MAP, {
        legacyUndefined: legacyAll,
        fogOverride: (x, y) => (x === 4 && y === 3 ? flankFwdFog : 'visible'),
        isCorridorOverride: (x, y, base) => (!legacyAll && x === 3 && y === 2 ? undefined : base),
      });
      return {
        floor: 5,
        width: built.width,
        height: built.height,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: built.cells,
      };
    };

    for (const legacyAll of [true, false] as const) {
      const hiddenView = makePillaredView(legacyAll, 'hidden');
      const visibleView = makePillaredView(legacyAll, 'visible');
      const coldHidden = renderColdTilePaints(hiddenView, 2, 2);
      const coldVisible = renderColdTilePaints(visibleView, 2, 2);
      expect(coldVisible.length, `pillared legacyAll=${String(legacyAll)} reveals sill`).toBeGreaterThan(
        coldHidden.length,
      );

      const geom = computeViewportGeometry(
        hiddenView.width,
        hiddenView.height,
        VIEWPORT.width,
        VIEWPORT.height,
      );
      const pad = geom.tileSize * 2;
      const corrTx = geom.originX + pad + 2 * geom.tileSize;
      const corrTy = geom.originY + pad + 2 * geom.tileSize;

      disposeTileCaches();
      if (activeDom !== null) activeDom.restore();
      activeDom = installSpyDom();
      const main = createGeometrySpyCtx();
      drawDungeonViewport(main.ctx, hiddenView, VIEWPORT.width, VIEWPORT.height, 0.1, {
        skipPlayerToken: true,
      });
      const sc = activeDom.findStaticCanvas();
      expect(sc).toBeDefined();
      if (sc === undefined) return;

      sc.spy.reset();
      drawDungeonViewport(main.ctx, visibleView, VIEWPORT.width, VIEWPORT.height, 0.2, {
        skipPlayerToken: true,
      });
      expect(sc.spy.getSaveDepth()).toBe(0);
      expect(sc.spy.counts.clearRect).toBe(1);
      expect(
        extractTileLocalizedPaints(sc.spy.paints, corrTx, corrTy, geom.tileSize),
        `pillared legacyAll=${String(legacyAll)} hidden->visible matches cold rebuild`,
      ).toEqual(coldVisible);

      sc.spy.reset();
      drawDungeonViewport(main.ctx, hiddenView, VIEWPORT.width, VIEWPORT.height, 0.3, {
        skipPlayerToken: true,
      });
      expect(sc.spy.getSaveDepth()).toBe(0);
      expect(sc.spy.counts.clearRect).toBe(1);
      expect(
        extractTileLocalizedPaints(sc.spy.paints, corrTx, corrTy, geom.tileSize),
        `pillared legacyAll=${String(legacyAll)} visible->hidden matches cold rebuild`,
      ).toEqual(coldHidden);
    }
  });

  it('[Audit 3dea46a9 P1 #3] maintains 100% StaticDungeonCache incremental-vs-cold bit-exact parity across ALL 4 pillar side-peek orientations when shadowed flank flips hidden<->visible wall/floor and far cardinal flips hidden<->visible floor', () => {
    const buildSidePeekView = (
      floor: FloorNumber,
      pillarX: number,
      pillarY: number,
      opts?: {
        readonly fogOverride?: (x: number, y: number) => FogState | undefined;
        readonly walkableOverride?: (x: number, y: number, base: boolean) => boolean;
      },
    ): DungeonRenderView => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 7; y += 1) {
        for (let x = 0; x < 8; x += 1) {
          const isOuterWall = x === 0 || y === 0 || x === 7 || y === 6;
          const isPillar = x === pillarX && y === pillarY;
          const baseWalkable = !isOuterWall && !isPillar;
          const walkable = opts?.walkableOverride?.(x, y, baseWalkable) ?? baseWalkable;
          const fog = opts?.fogOverride?.(x, y) ?? 'visible';
          cells.push({
            x,
            y,
            walkable,
            fog,
            marker: 'none',
            hasLantern: false,
          });
        }
      }
      return {
        floor,
        width: 8,
        height: 7,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
      };
    };

    const orientations: readonly {
      readonly label: string;
      readonly targetX: number;
      readonly targetY: number;
      readonly pillarX: number;
      readonly pillarY: number;
      readonly shadowFlankX: number;
      readonly shadowFlankY: number;
      readonly farCardX: number;
      readonly farCardY: number;
    }[] = [
      {
        label: 'south pillar',
        targetX: 5,
        targetY: 1,
        pillarX: 5,
        pillarY: 2,
        shadowFlankX: 6,
        shadowFlankY: 2,
        farCardX: 5,
        farCardY: 3,
      },
      {
        label: 'north pillar',
        targetX: 5,
        targetY: 5,
        pillarX: 5,
        pillarY: 4,
        shadowFlankX: 6,
        shadowFlankY: 4,
        farCardX: 5,
        farCardY: 3,
      },
      {
        label: 'east pillar',
        targetX: 1,
        targetY: 3,
        pillarX: 2,
        pillarY: 3,
        shadowFlankX: 2,
        shadowFlankY: 4,
        farCardX: 3,
        farCardY: 3,
      },
      {
        label: 'west pillar',
        targetX: 6,
        targetY: 3,
        pillarX: 5,
        pillarY: 3,
        shadowFlankX: 5,
        shadowFlankY: 4,
        farCardX: 4,
        farCardY: 3,
      },
    ];

    const geom = computeViewportGeometry(8, 7, VIEWPORT.width, VIEWPORT.height);
    const pad = geom.tileSize * 2;

    for (const floor of [1, 3, 5] as const) {
      for (const o of orientations) {
        const targetTx = geom.originX + pad + o.targetX * geom.tileSize;
        const targetTy = geom.originY + pad + o.targetY * geom.tileSize;

        // Views:
        // 1. Flank hidden floor (side-peek -> room tile, zero sill)
        const flankHiddenFloor = buildSidePeekView(floor, o.pillarX, o.pillarY, {
          fogOverride: (x, y) =>
            x === o.shadowFlankX && y === o.shadowFlankY ? 'hidden' : 'visible',
        });
        // 2. Flank hidden wall (zero fog leakage -> identical to flankHiddenFloor)
        const flankHiddenWall = buildSidePeekView(floor, o.pillarX, o.pillarY, {
          fogOverride: (x, y) =>
            x === o.shadowFlankX && y === o.shadowFlankY ? 'hidden' : 'visible',
          walkableOverride: (x, y, base) =>
            x === o.shadowFlankX && y === o.shadowFlankY ? false : base,
        });
        // 3. Flank revealed as visible wall (diagonal isPresentNonWallState true -> false -> corridor + sill ON!)
        const flankVisibleWall = buildSidePeekView(floor, o.pillarX, o.pillarY, {
          walkableOverride: (x, y, base) =>
            x === o.shadowFlankX && y === o.shadowFlankY ? false : base,
        });
        // 4. Flank revealed as visible floor (room tile, zero sill)
        const flankVisibleFloor = buildSidePeekView(floor, o.pillarX, o.pillarY);
        // 5. Flank hidden AND far cardinal hidden (distance-2 isKnownWalkableState true -> false -> corridor + sill ON!)
        const flankAndFarHidden = buildSidePeekView(floor, o.pillarX, o.pillarY, {
          fogOverride: (x, y) =>
            (x === o.shadowFlankX && y === o.shadowFlankY) ||
            (x === o.farCardX && y === o.farCardY)
              ? 'hidden'
              : 'visible',
        });

        const coldFlankHiddenFloor = renderColdTilePaints(flankHiddenFloor, o.targetX, o.targetY);
        const coldFlankHiddenWall = renderColdTilePaints(flankHiddenWall, o.targetX, o.targetY);
        const coldFlankVisibleWall = renderColdTilePaints(flankVisibleWall, o.targetX, o.targetY);
        const coldFlankVisibleFloor = renderColdTilePaints(flankVisibleFloor, o.targetX, o.targetY);
        const coldFlankAndFarHidden = renderColdTilePaints(flankAndFarHidden, o.targetX, o.targetY);

        // Zero fog leakage & exact room vs corridor+sill separation
        expect(coldFlankHiddenWall).toEqual(coldFlankHiddenFloor);
        expect(coldFlankVisibleFloor).toEqual(coldFlankHiddenFloor);
        expect(coldFlankVisibleWall).not.toEqual(coldFlankHiddenFloor);
        expect(coldFlankAndFarHidden).not.toEqual(coldFlankHiddenFloor);
        expect(coldFlankVisibleWall).toEqual(coldFlankAndFarHidden);

        // Incremental session exercising ALL diagonal & distance-2 transitions on StaticDungeonCache:
        disposeTileCaches();
        if (activeDom !== null) activeDom.restore();
        activeDom = installSpyDom();
        const main = createGeometrySpyCtx();
        drawDungeonViewport(main.ctx, flankHiddenFloor, VIEWPORT.width, VIEWPORT.height, 0.1, {
          skipPlayerToken: true,
        });
        const sc = activeDom.findStaticCanvas();
        expect(sc).toBeDefined();
        if (sc === undefined) return;

        // A. Shadowed flank: hidden -> visible wall (dist2NonWallChanged ONLY on diagonal behind known wall)
        sc.spy.reset();
        drawDungeonViewport(main.ctx, flankVisibleWall, VIEWPORT.width, VIEWPORT.height, 0.2, {
          skipPlayerToken: true,
        });
        expect(sc.spy.getSaveDepth()).toBe(0);
        expect(sc.spy.counts.clearRect, `${floor}F ${o.label} flank hidden->visible wall incremental`).toBe(1);
        expect(
          extractTileLocalizedPaints(sc.spy.paints, targetTx, targetTy, geom.tileSize),
          `${floor}F ${o.label} flank hidden->visible wall matches cold rebuild`,
        ).toEqual(coldFlankVisibleWall);

        // B. Shadowed flank: visible wall -> hidden floor (dist2NonWallChanged ONLY on diagonal behind known wall)
        sc.spy.reset();
        drawDungeonViewport(main.ctx, flankHiddenFloor, VIEWPORT.width, VIEWPORT.height, 0.3, {
          skipPlayerToken: true,
        });
        expect(sc.spy.getSaveDepth()).toBe(0);
        expect(sc.spy.counts.clearRect, `${floor}F ${o.label} flank visible wall->hidden incremental`).toBe(1);
        expect(
          extractTileLocalizedPaints(sc.spy.paints, targetTx, targetTy, geom.tileSize),
          `${floor}F ${o.label} flank visible wall->hidden matches cold rebuild`,
        ).toEqual(coldFlankHiddenFloor);

        // C. Shadowed flank: hidden floor -> visible floor -> hidden floor (zero pop-in + incremental parity)
        sc.spy.reset();
        drawDungeonViewport(main.ctx, flankVisibleFloor, VIEWPORT.width, VIEWPORT.height, 0.4, {
          skipPlayerToken: true,
        });
        expect(sc.spy.getSaveDepth()).toBe(0);
        expect(sc.spy.counts.clearRect, `${floor}F ${o.label} flank hidden->visible floor incremental`).toBe(1);
        expect(
          extractTileLocalizedPaints(sc.spy.paints, targetTx, targetTy, geom.tileSize),
          `${floor}F ${o.label} flank hidden->visible floor matches cold rebuild`,
        ).toEqual(coldFlankVisibleFloor);

        sc.spy.reset();
        drawDungeonViewport(main.ctx, flankHiddenFloor, VIEWPORT.width, VIEWPORT.height, 0.5, {
          skipPlayerToken: true,
        });
        expect(sc.spy.getSaveDepth()).toBe(0);
        expect(sc.spy.counts.clearRect, `${floor}F ${o.label} flank visible floor->hidden incremental`).toBe(1);
        expect(
          extractTileLocalizedPaints(sc.spy.paints, targetTx, targetTy, geom.tileSize),
          `${floor}F ${o.label} flank visible floor->hidden matches cold rebuild`,
        ).toEqual(coldFlankHiddenFloor);

        // D. Far cardinal (south2/north2/east2/west2) with shadowed flank hidden:
        //    visible floor -> hidden (diagWalkChanged ONLY on distance-2 cardinal behind known wall!)
        sc.spy.reset();
        drawDungeonViewport(main.ctx, flankAndFarHidden, VIEWPORT.width, VIEWPORT.height, 0.6, {
          skipPlayerToken: true,
        });
        expect(sc.spy.getSaveDepth()).toBe(0);
        expect(sc.spy.counts.clearRect, `${floor}F ${o.label} far cardinal visible->hidden incremental`).toBe(1);
        expect(
          extractTileLocalizedPaints(sc.spy.paints, targetTx, targetTy, geom.tileSize),
          `${floor}F ${o.label} far cardinal visible->hidden matches cold rebuild`,
        ).toEqual(coldFlankAndFarHidden);

        // E. Far cardinal: hidden -> visible floor (diagWalkChanged ONLY on distance-2 cardinal behind known wall!)
        sc.spy.reset();
        drawDungeonViewport(main.ctx, flankHiddenFloor, VIEWPORT.width, VIEWPORT.height, 0.7, {
          skipPlayerToken: true,
        });
        expect(sc.spy.getSaveDepth()).toBe(0);
        expect(sc.spy.counts.clearRect, `${floor}F ${o.label} far cardinal hidden->visible incremental`).toBe(1);
        expect(
          extractTileLocalizedPaints(sc.spy.paints, targetTx, targetTy, geom.tileSize),
          `${floor}F ${o.label} far cardinal hidden->visible matches cold rebuild`,
        ).toEqual(coldFlankHiddenFloor);
      }
    }
  });

  it('[Audit 9f796da8 P2] maintains 100% StaticDungeonCache incremental-vs-cold doorway-sill parity across ALL 8 Knight-move diagWallChanged branches AND ALL 4 (±2,±2) diagWalkChanged branches (hidden<->visible floor & visible wall<->visible floor)', () => {
    const W = 16;
    const H = 16;
    const geom = computeViewportGeometry(W, H, VIEWPORT.width, VIEWPORT.height);
    const pad = geom.tileSize * 2;

    const transformPt = (
      x: number,
      y: number,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
    ): { readonly x: number; readonly y: number } => {
      const mx = mirror ? W - 1 - x : x;
      switch (rot) {
        case 0:
          return { x: mx, y };
        case 1:
          return { x: H - 1 - y, y: mx };
        case 2:
          return { x: W - 1 - mx, y: H - 1 - y };
        case 3:
          return { x: y, y: W - 1 - mx };
      }
    };

    const buildClause3SillView = (
      floor: FloorNumber,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
      opts?: {
        readonly hideEntryWall?: boolean;
        readonly removeEntryWall?: boolean;
        readonly outerState?: 'hidden-floor' | 'visible-floor' | 'visible-wall';
      },
    ): {
      readonly view: DungeonRenderView;
      readonly target: { readonly x: number; readonly y: number };
    } => {
      const tiles: TileKind[] = new Array<TileKind>(W * H).fill('wall');
      const setBase = (bx: number, by: number, kind: TileKind): void => {
        const pt = transformPt(bx, by, rot, mirror);
        tiles[pt.y * W + pt.x] = kind;
      };
      for (let by = 5; by <= 10; by += 1) {
        for (let bx = 5; bx <= 10; bx += 1) {
          setBase(bx, by, 'floor');
        }
      }
      setBase(6, 9, 'wall');
      setBase(5, 11, 'corridor');
      setBase(5, 12, 'corridor');

      const playerPt = transformPt(5, 12, rot, mirror);
      const target = transformPt(5, 9, rot, mirror);
      const roomMouth = transformPt(5, 10, rot, mirror);
      const entryWallPt = transformPt(6, 11, rot, mirror);
      const outerPt = transformPt(7, 11, rot, mirror);
      const visibleMask = computeVisible(W, H, tiles, playerPt, 6);

      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < H; y += 1) {
        for (let x = 0; x < W; x += 1) {
          if (opts?.removeEntryWall === true && x === entryWallPt.x && y === entryWallPt.y) {
            continue;
          }
          const idx = y * W + x;
          let fog: FogState = visibleMask[idx] === true ? 'visible' : 'hidden';
          let walkable = tiles[idx] !== 'wall';
          if (opts?.hideEntryWall === true && x === entryWallPt.x && y === entryWallPt.y) {
            fog = 'hidden';
          }
          if (opts?.outerState !== undefined && x === outerPt.x && y === outerPt.y) {
            if (opts.outerState === 'hidden-floor') {
              fog = 'hidden';
              walkable = true;
            } else if (opts.outerState === 'visible-floor') {
              fog = 'visible';
              walkable = true;
            } else {
              fog = 'visible';
              walkable = false;
            }
          }
          const isRoomMouth = x === roomMouth.x && y === roomMouth.y;
          cells.push({
            x,
            y,
            walkable,
            fog,
            marker: 'none',
            hasLantern: false,
            ...(isRoomMouth ? { isCorridor: false } : {}),
          });
        }
      }
      return {
        view: {
          floor,
          width: W,
          height: H,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells,
        },
        target,
      };
    };

    for (const rot of [0, 1, 2, 3] as const) {
      for (const mirror of [false, true] as const) {
        const symLabel = `rot=${rot} mirror=${String(mirror)}`;
        const floor: FloorNumber = ((rot + (mirror ? 2 : 1)) % 5 + 1) as FloorNumber;
        const baseBuilt = buildClause3SillView(floor, rot, mirror);
        const entryHiddenBuilt = buildClause3SillView(floor, rot, mirror, { hideEntryWall: true });
        const entryAbsentBuilt = buildClause3SillView(floor, rot, mirror, { removeEntryWall: true });
        const outerHiddenFloorBuilt = buildClause3SillView(floor, rot, mirror, {
          outerState: 'hidden-floor',
        });
        const outerVisibleFloorBuilt = buildClause3SillView(floor, rot, mirror, {
          outerState: 'visible-floor',
        });
        const outerVisibleWallBuilt = buildClause3SillView(floor, rot, mirror, {
          outerState: 'visible-wall',
        });

        const { x: gx, y: gy } = baseBuilt.target;
        const targetTx = geom.originX + pad + gx * geom.tileSize;
        const targetTy = geom.originY + pad + gy * geom.tileSize;

        const coldRoom = renderColdTilePaints(baseBuilt.view, gx, gy);
        const coldEntryHidden = renderColdTilePaints(entryHiddenBuilt.view, gx, gy);
        const coldEntryAbsent = renderColdTilePaints(entryAbsentBuilt.view, gx, gy);
        const coldOuterVisibleFloor = renderColdTilePaints(outerVisibleFloorBuilt.view, gx, gy);
        const coldOuterVisibleWall = renderColdTilePaints(outerVisibleWallBuilt.view, gx, gy);

        expect(coldEntryHidden, `${symLabel}: hiding Knight-move wall enables corridor + sill`).not.toEqual(
          coldRoom,
        );
        expect(coldEntryAbsent).toEqual(coldEntryHidden);
        expect(
          coldOuterVisibleFloor,
          `${symLabel}: revealing (±2,±2) floor enables corridor + sill`,
        ).toEqual(coldEntryHidden);
        expect(coldOuterVisibleWall).toEqual(coldRoom);

        disposeTileCaches();
        if (activeDom !== null) activeDom.restore();
        activeDom = installSpyDom();
        const main = createGeometrySpyCtx();
        drawDungeonViewport(main.ctx, baseBuilt.view, VIEWPORT.width, VIEWPORT.height, 0.1, {
          skipPlayerToken: true,
        });
        const sc = activeDom.findStaticCanvas();
        expect(sc).toBeDefined();
        if (sc === undefined) return;

        // 1. Knight-move diagWallChanged: visible wall -> hidden -> visible wall
        sc.spy.reset();
        drawDungeonViewport(main.ctx, entryHiddenBuilt.view, VIEWPORT.width, VIEWPORT.height, 0.2, {
          skipPlayerToken: true,
        });
        expect(sc.spy.getSaveDepth()).toBe(0);
        expect(sc.spy.counts.clearRect).toBe(1);
        expect(extractTileLocalizedPaints(sc.spy.paints, targetTx, targetTy, geom.tileSize)).toEqual(
          coldEntryHidden,
        );

        sc.spy.reset();
        drawDungeonViewport(main.ctx, baseBuilt.view, VIEWPORT.width, VIEWPORT.height, 0.3, {
          skipPlayerToken: true,
        });
        expect(sc.spy.counts.clearRect).toBe(1);
        expect(extractTileLocalizedPaints(sc.spy.paints, targetTx, targetTy, geom.tileSize)).toEqual(
          coldRoom,
        );

        // 2. Knight-move diagWallChanged ONLY: visible wall -> absent -> visible wall
        sc.spy.reset();
        drawDungeonViewport(main.ctx, entryAbsentBuilt.view, VIEWPORT.width, VIEWPORT.height, 0.4, {
          skipPlayerToken: true,
        });
        expect(sc.spy.counts.clearRect).toBe(1);
        expect(extractTileLocalizedPaints(sc.spy.paints, targetTx, targetTy, geom.tileSize)).toEqual(
          coldEntryAbsent,
        );

        sc.spy.reset();
        drawDungeonViewport(main.ctx, outerHiddenFloorBuilt.view, VIEWPORT.width, VIEWPORT.height, 0.5, {
          skipPlayerToken: true,
        });
        expect(sc.spy.counts.clearRect).toBe(1);
        expect(extractTileLocalizedPaints(sc.spy.paints, targetTx, targetTy, geom.tileSize)).toEqual(
          coldRoom,
        );

        // 3. (±2,±2) diagWalkChanged ONLY: hidden floor -> visible floor -> hidden floor
        sc.spy.reset();
        drawDungeonViewport(main.ctx, outerVisibleFloorBuilt.view, VIEWPORT.width, VIEWPORT.height, 0.6, {
          skipPlayerToken: true,
        });
        expect(sc.spy.counts.clearRect).toBe(1);
        expect(extractTileLocalizedPaints(sc.spy.paints, targetTx, targetTy, geom.tileSize)).toEqual(
          coldOuterVisibleFloor,
        );

        sc.spy.reset();
        drawDungeonViewport(main.ctx, outerHiddenFloorBuilt.view, VIEWPORT.width, VIEWPORT.height, 0.7, {
          skipPlayerToken: true,
        });
        expect(sc.spy.counts.clearRect).toBe(1);
        expect(extractTileLocalizedPaints(sc.spy.paints, targetTx, targetTy, geom.tileSize)).toEqual(
          coldRoom,
        );

        // 4. (±2,±2) diagWalkChanged: visible wall -> visible floor -> visible wall
        sc.spy.reset();
        drawDungeonViewport(main.ctx, outerVisibleWallBuilt.view, VIEWPORT.width, VIEWPORT.height, 0.8, {
          skipPlayerToken: true,
        });
        expect(sc.spy.getSaveDepth()).toBe(0);

        sc.spy.reset();
        drawDungeonViewport(main.ctx, outerVisibleFloorBuilt.view, VIEWPORT.width, VIEWPORT.height, 0.9, {
          skipPlayerToken: true,
        });
        expect(sc.spy.counts.clearRect).toBe(1);
        expect(extractTileLocalizedPaints(sc.spy.paints, targetTx, targetTy, geom.tileSize)).toEqual(
          coldOuterVisibleFloor,
        );

        sc.spy.reset();
        drawDungeonViewport(main.ctx, outerVisibleWallBuilt.view, VIEWPORT.width, VIEWPORT.height, 1.0, {
          skipPlayerToken: true,
        });
        expect(sc.spy.counts.clearRect).toBe(1);
        expect(extractTileLocalizedPaints(sc.spy.paints, targetTx, targetTy, geom.tileSize)).toEqual(
          coldOuterVisibleWall,
        );
      }
    }
  });
});

// =============================================================================
// Criterion 5: Bounded WITH_ALPHA_CACHE & Determinism
// =============================================================================

describe('Criterion 5: Zero WITH_ALPHA_CACHE continuous-float churn & determinism', () => {
  it('emits a small strictly finite set of RGBA styles across all 5 floors, sizes, orientations & fog states', () => {
    const grid = buildGridFromAscii([
      '######',
      '###..#',
      '#cc..#',
      '###..#',
      '######',
    ]);
    const uniqueRgba = new Set<string>();

    for (const floor of ALL_FLOORS) {
      for (const tileSize of THRESHOLD_SIZES) {
        const resA = extractSingleCellThresholdPaints(grid, 2, 2, { floor, tileSize });
        const resB = extractSingleCellThresholdPaints(grid, 2, 2, { floor, tileSize });
        expect(resA.thresholdPaints, `${floor}F ${tileSize}px deterministic`).toEqual(resB.thresholdPaints);
        for (const p of resA.thresholdPaints) {
          if (p.style.startsWith('rgba(')) {
            uniqueRgba.add(p.style);
          }
        }
      }
    }

    // 5 floors x at most 4 constant precomputed tokens per floor <= 20 unique RGBA strings total (zero size/float churn)
    expect(uniqueRgba.size).toBeGreaterThanOrEqual(10);
    expect(uniqueRgba.size).toBeLessThanOrEqual(20);
  });
});

// =============================================================================
// Audit 6abb5136 Defect #4B [P1]: Opaque Sill Substrate + 4F corrodeTide Sill Clearance
// =============================================================================

describe('Audit 6abb5136 Defect #4B [P1]: Opaque sill substrate under-bed & 4F corrodeTide sill clearance', () => {
  const mixOpaqueHex = (fgHex: string, bgHex: string, alpha: number): string => {
    const fg = hexToRgb(fgHex);
    const bg = hexToRgb(bgHex);
    const inv = 1 - alpha;
    const r = Math.round(fg.r * alpha + bg.r * inv);
    const g = Math.round(fg.g * alpha + bg.g * inv);
    const b = Math.round(fg.b * alpha + bg.b * inv);
    return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
  };

  it('[Part 1] paints a crisp 100%-opaque substrate under-bed covering the sill band strictly BEFORE sill backing/relief across ALL 5 floors, H & V mouths, sizes [16..64], and visible/explored states', () => {
    const mouthCases: readonly {
      readonly edge: 'east' | 'west' | 'north' | 'south';
      readonly rows: readonly string[];
      readonly gx: number;
      readonly gy: number;
    }[] = [
      {
        edge: 'east',
        rows: ['######', '###..#', '#cc..#', '###..#', '######'],
        gx: 2,
        gy: 2,
      },
      {
        edge: 'west',
        rows: ['######', '#..###', '#..cc#', '#..###', '######'],
        gx: 3,
        gy: 2,
      },
      {
        edge: 'north',
        rows: ['#####', '#...#', '#...#', '##c##', '##c##', '#####'],
        gx: 2,
        gy: 3,
      },
      {
        edge: 'south',
        rows: ['#####', '##c##', '##c##', '#...#', '#...#', '#####'],
        gx: 2,
        gy: 2,
      },
    ];

    const eps = 1e-4;
    for (const floor of ALL_FLOORS) {
      const palette = FLOOR_THEMES[floor].palette;
      const expectedVisibleSubstrate = palette.floorBase.toLowerCase();
      const expectedExploredSubstrate = mixOpaqueHex(palette.abyssBg, palette.floorBase, 0.5).toLowerCase();

      for (const tileSize of [16, 24, 48, 64] as const) {
        const depth = tileSize * 0.13;
        const inset = tileSize * 0.08;

        for (const mc of mouthCases) {
          for (const fog of ['visible', 'explored'] as const) {
            const grid = buildGridFromAscii(mc.rows, {
              fogOverride: (x, y) => (x === mc.gx && y === mc.gy ? fog : 'visible'),
            });
            const tx = mc.gx * tileSize;
            const ty = mc.gy * tileSize;
            const { thresholdPaints } = extractSingleCellThresholdPaints(grid, mc.gx, mc.gy, {
              floor,
              tileSize,
            });
            expect(
              thresholdPaints.length,
              `${floor}F ${mc.edge} ${tileSize}px ${fog} must emit substrate + sill ops`,
            ).toBeGreaterThanOrEqual(4);

            const substrateOp = thresholdPaints[0];
            expect(substrateOp, `${floor}F ${mc.edge} ${fog} first threshold op must exist`).toBeDefined();
            if (substrateOp === undefined) continue;

            // 1. Strictly opaque solid hex substrate (no alpha transparency, globalAlpha === 1).
            expect(
              substrateOp.op === 'fill' || substrateOp.op === 'fillRect',
              `${floor}F ${mc.edge} ${fog} substrate must be a fill op`,
            ).toBe(true);
            expect(
              substrateOp.style.startsWith('#'),
              `${floor}F ${mc.edge} ${fog} substrate must be opaque hex (got ${substrateOp.style})`,
            ).toBe(true);
            expect(
              substrateOp.style.toLowerCase(),
              `${floor}F ${mc.edge} ${fog} substrate color`,
            ).toBe(fog === 'visible' ? expectedVisibleSubstrate : expectedExploredSubstrate);
            expect(
              substrateOp.alpha,
              `${floor}F ${mc.edge} ${fog} substrate must paint at full globalAlpha=1 (zero corridor seam bleed)`,
            ).toBeCloseTo(1, 5);

            // 2. Exact sill-band bounding box coverage [u0..u1] x [0..depth] (masks continuous 0.15..0.85 corridor rails/seams/waves).
            if (mc.edge === 'east') {
              expect(substrateOp.exactMinX).toBeCloseTo(tx + tileSize - depth, 3);
              expect(substrateOp.exactMaxX).toBeCloseTo(tx + tileSize, 3);
              expect(substrateOp.exactMinY).toBeCloseTo(ty + inset, 3);
              expect(substrateOp.exactMaxY).toBeCloseTo(ty + tileSize - inset, 3);
            } else if (mc.edge === 'west') {
              expect(substrateOp.exactMinX).toBeCloseTo(tx, 3);
              expect(substrateOp.exactMaxX).toBeCloseTo(tx + depth, 3);
              expect(substrateOp.exactMinY).toBeCloseTo(ty + inset, 3);
              expect(substrateOp.exactMaxY).toBeCloseTo(ty + tileSize - inset, 3);
            } else if (mc.edge === 'north') {
              expect(substrateOp.exactMinX).toBeCloseTo(tx + inset, 3);
              expect(substrateOp.exactMaxX).toBeCloseTo(tx + tileSize - inset, 3);
              expect(substrateOp.exactMinY).toBeCloseTo(ty, 3);
              expect(substrateOp.exactMaxY).toBeCloseTo(ty + depth, 3);
            } else {
              expect(substrateOp.exactMinX).toBeCloseTo(tx + inset, 3);
              expect(substrateOp.exactMaxX).toBeCloseTo(tx + tileSize - inset, 3);
              expect(substrateOp.exactMinY).toBeCloseTo(ty + tileSize - depth, 3);
              expect(substrateOp.exactMaxY).toBeCloseTo(ty + tileSize, 3);
            }
            expect(substrateOp.exactMinX).toBeGreaterThanOrEqual(tx - eps);
            expect(substrateOp.exactMaxX).toBeLessThanOrEqual(tx + tileSize + eps);
            expect(substrateOp.exactMinY).toBeGreaterThanOrEqual(ty - eps);
            expect(substrateOp.exactMaxY).toBeLessThanOrEqual(ty + tileSize + eps);

            // 3. Subsequent sill backing & relief strokes paint AFTER the substrate under-bed.
            const reliefOps = thresholdPaints.slice(1);
            expect(reliefOps.some((p) => p.op === 'fill' || p.op === 'fillRect')).toBe(true);
            expect(reliefOps.some((p) => p.op === 'stroke')).toBe(true);
            for (const rp of reliefOps) {
              expect(rp.alpha).toBeCloseTo(fog === 'visible' ? 1 : 0.62, 5);
            }
          }
        }
      }
    }
  });

  it('[Part 2] insets 4F drawCorrodeTideOverlay clear of the 0.13*tileSize doorway sill band across calm/warning/surge, H/V & dual-mouth bridges, 48px & 64px viewports, zero fog leakage, bit-identical non-doorway tiles & zero static redraws', () => {
    const F4_TIDE_MAP: readonly string[] = [
      '################',
      '#...###....#...#',
      '#...ccc....c...#',
      '#...###....#...#',
      '##c#####c#######',
      '##c#####c#######',
      '##c#####c#######',
      '#######....#####',
      '#######....#####',
      '################',
    ];
    // Doorway mouths on F4_TIDE_MAP:
    // - (4,2): west sill
    // - (6,2): east sill
    // - (11,2): dual west + east sills (1-tile horizontal bridge)
    // - (8,4): north sill
    // - (8,6): south sill
    // Non-doorway controls:
    // - (5,2): mid horizontal corridor
    // - (8,5): mid vertical corridor
    // - (2,2): open room tile
    const p4 = FLOOR_THEMES[4].palette;
    const tideStyles = new Set<string>([
      withAlpha(p4.accentMid, 0.62),
      withAlpha(CORRODE_TIDE_ABYSS_FILL, 0.58),
      withAlpha(p4.accentBright, 0.82),
      CORRODE_TIDE_ABYSS_FILL,
      p4.accentBright,
    ]);

    const extractTidePaints = (
      view: DungeonRenderView,
      vpWidth: number,
      vpHeight: number,
      t: number,
    ): { readonly paints: PaintOp[]; readonly styles: string[] } => {
      const baseView: DungeonRenderView = {
        floor: view.floor,
        width: view.width,
        height: view.height,
        playerX: view.playerX,
        playerY: view.playerY,
        cells: view.cells,
      };
      const baseSpy = createGeometrySpyCtx();
      drawDungeonViewport(baseSpy.ctx, baseView, vpWidth, vpHeight, t, { skipPlayerToken: true });
      expect(baseSpy.getSaveDepth()).toBe(0);

      const tideSpy = createGeometrySpyCtx();
      drawDungeonViewport(tideSpy.ctx, view, vpWidth, vpHeight, t, { skipPlayerToken: true });
      expect(tideSpy.getSaveDepth()).toBe(0);

      // Tide ops are strictly the delta emitted after the static pass (before vignette).
      const baseSigs = new Map<string, number>();
      for (const p of baseSpy.paints) {
        const k = `${p.op}|${p.style}|${p.alpha.toFixed(4)}|${p.geometrySig}`;
        baseSigs.set(k, (baseSigs.get(k) ?? 0) + 1);
      }
      const delta: PaintOp[] = [];
      for (const p of tideSpy.paints) {
        const k = `${p.op}|${p.style}|${p.alpha.toFixed(4)}|${p.geometrySig}`;
        const cnt = baseSigs.get(k) ?? 0;
        if (cnt > 0) {
          baseSigs.set(k, cnt - 1);
        } else if (tideStyles.has(p.style)) {
          delta.push(p);
        }
      }
      return { paints: delta, styles: tideSpy.styles };
    };

    const viewports = [
      { label: '48px', width: VIEWPORT.width, height: VIEWPORT.height },
      { label: '64px', width: 1600, height: 1000 },
    ] as const;

    const mouthTargets: readonly {
      readonly label: string;
      readonly gx: number;
      readonly gy: number;
      readonly westSill: boolean;
      readonly eastSill: boolean;
      readonly northSill: boolean;
      readonly southSill: boolean;
    }[] = [
      { label: 'west mouth (4,2)', gx: 4, gy: 2, westSill: true, eastSill: false, northSill: false, southSill: false },
      { label: 'east mouth (6,2)', gx: 6, gy: 2, westSill: false, eastSill: true, northSill: false, southSill: false },
      { label: 'dual H-bridge (11,2)', gx: 11, gy: 2, westSill: true, eastSill: true, northSill: false, southSill: false },
      { label: 'north mouth (8,4)', gx: 8, gy: 4, westSill: false, eastSill: false, northSill: true, southSill: false },
      { label: 'south mouth (8,6)', gx: 8, gy: 6, westSill: false, eastSill: false, northSill: false, southSill: true },
    ];

    const eps = 1e-4;
    for (const vp of viewports) {
      const built = buildGridFromAscii(F4_TIDE_MAP);
      const geom = computeViewportGeometry(built.width, built.height, vp.width, vp.height);
      const tileSize = geom.tileSize;
      const sillBand = tileSize * 0.13;

      for (const phase of ['calm', 'warning', 'surge'] as const) {
        // 1. Every flooded doorway mouth clears the 0.13*tileSize sill band on EVERY sill-bearing edge (across multiple surge timestamps).
        const sampleTimes = phase === 'surge' ? [0, 0.37, 0.89, 1.43] : [0.25];
        for (const target of mouthTargets) {
          const mask = new Array<boolean>(built.width * built.height).fill(false);
          mask[target.gy * built.width + target.gx] = true;
          const view: DungeonRenderView = {
            floor: 4,
            width: built.width,
            height: built.height,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells: built.cells,
            corrodeTide: { phase, floodedMask: mask },
          };
          const tx = geom.originX + target.gx * tileSize;
          const ty = geom.originY + target.gy * tileSize;

          for (const t of sampleTimes) {
            const { paints } = extractTidePaints(view, vp.width, vp.height, t);
            expect(
              paints.length,
              `${vp.label} ${phase} ${target.label} t=${t} must emit tide paints`,
            ).toBeGreaterThanOrEqual(phase === 'calm' ? 1 : phase === 'warning' ? 2 : 3);

            for (const p of paints) {
              expect(p.exactMinX, `${vp.label} ${phase} ${target.label} tile left bound`).toBeGreaterThanOrEqual(tx - eps);
              expect(p.exactMaxX, `${vp.label} ${phase} ${target.label} tile right bound`).toBeLessThanOrEqual(tx + tileSize + eps);
              expect(p.exactMinY, `${vp.label} ${phase} ${target.label} tile top bound`).toBeGreaterThanOrEqual(ty - eps);
              expect(p.exactMaxY, `${vp.label} ${phase} ${target.label} tile bottom bound`).toBeLessThanOrEqual(ty + tileSize + eps);

              if (target.westSill) {
                expect(
                  p.exactMinX,
                  `${vp.label} ${phase} ${target.label} (${p.op} ${p.style}) must clear west sill [0, 0.13*tileSize]`,
                ).toBeGreaterThan(tx + sillBand + eps);
              }
              if (target.eastSill) {
                expect(
                  p.exactMaxX,
                  `${vp.label} ${phase} ${target.label} (${p.op} ${p.style}) must clear east sill [0.87*tileSize, tileSize]`,
                ).toBeLessThan(tx + tileSize - sillBand - eps);
              }
              if (target.northSill) {
                expect(
                  p.exactMinY,
                  `${vp.label} ${phase} ${target.label} (${p.op} ${p.style}) must clear north sill [0, 0.13*tileSize]`,
                ).toBeGreaterThan(ty + sillBand + eps);
              }
              if (target.southSill) {
                expect(
                  p.exactMaxY,
                  `${vp.label} ${phase} ${target.label} (${p.op} ${p.style}) must clear south sill [0.87*tileSize, tileSize]`,
                ).toBeLessThan(ty + tileSize - sillBand - eps);
              }
            }
          }
        }

        // 2. Non-doorway 4F flooded tiles (mid-corridor & room) remain 100% bit-identical to pure non-doorway geometry!
        for (const [gx, gy] of [
          [5, 2],
          [8, 5],
          [2, 2],
        ] as const) {
          const mask = new Array<boolean>(built.width * built.height).fill(false);
          mask[gy * built.width + gx] = true;
          const view: DungeonRenderView = {
            floor: 4,
            width: built.width,
            height: built.height,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells: built.cells,
            corrodeTide: { phase, floodedMask: mask },
          };
          const tx = geom.originX + gx * tileSize;
          const ty = geom.originY + gy * tileSize;
          const { paints } = extractTidePaints(view, vp.width, vp.height, 0.25);
          if (phase === 'calm') {
            const p0 = paints[0];
            expect(p0).toBeDefined();
            const lw = Math.max(1.1, 1.35 * (tileSize / 48));
            expect(p0?.exactMinX).toBeCloseTo(tx + tileSize * 0.08 - lw * 0.5, 4);
            expect(p0?.exactMaxX).toBeCloseTo(tx + tileSize - tileSize * 0.08 + lw * 0.5, 4);
          } else if (phase === 'warning') {
            const wash = paints.find((p) => p.op === 'fill');
            expect(wash?.exactMinX).toBeCloseTo(tx + tileSize * 0.08, 4);
            expect(wash?.exactMaxX).toBeCloseTo(tx + tileSize - tileSize * 0.08, 4);
          } else {
            const wash = paints.find((p) => p.op === 'fill');
            expect(wash?.exactMinX).toBeCloseTo(tx, 4);
            expect(wash?.exactMaxX).toBeCloseTo(tx + tileSize, 4);
          }
        }
      }
    }

    // 3. Zero fog-of-war leakage on 4F corrodeTide doorway clearance:
    //    When the room tile (7,2) east of corridor (6,2) is hidden, hidden room vs hidden corridor vs hidden wall
    //    MUST produce bit-identical tide paints (NO doorway inset!), and revealing (7,2) activates the sill inset.
    const hiddenMask = new Array<boolean>(16 * 10).fill(false);
    hiddenMask[2 * 16 + 6] = true;
    const makeHiddenMouthView = (
      phase: CorrodeTideRenderState['phase'],
      hiddenKind: 'room' | 'corridor' | 'wall',
    ): DungeonRenderView => {
      const g = buildGridFromAscii(F4_TIDE_MAP, {
        fogOverride: (x, y) => (x >= 7 ? 'hidden' : 'visible'),
        isCorridorOverride: (x, y, base) =>
          x === 7 && y === 2 && hiddenKind === 'corridor' ? true : base,
      });
      const cells = g.cells.map((c) =>
        c.x === 7 && c.y === 2 && hiddenKind === 'wall' ? { ...c, walkable: false } : c,
      );
      return {
        floor: 4,
        width: g.width,
        height: g.height,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
        corrodeTide: { phase, floodedMask: hiddenMask },
      };
    };

    for (const phase of ['calm', 'warning', 'surge'] as const) {
      const hiddenRoomRes = extractTidePaints(makeHiddenMouthView(phase, 'room'), VIEWPORT.width, VIEWPORT.height, 0.25);
      const hiddenCorrRes = extractTidePaints(makeHiddenMouthView(phase, 'corridor'), VIEWPORT.width, VIEWPORT.height, 0.25);
      const hiddenWallRes = extractTidePaints(makeHiddenMouthView(phase, 'wall'), VIEWPORT.width, VIEWPORT.height, 0.25);
      expect(hiddenCorrRes.paints, `${phase}: hidden corridor vs hidden room must be bit-identical`).toEqual(hiddenRoomRes.paints);
      expect(hiddenWallRes.paints, `${phase}: hidden wall vs hidden room must be bit-identical`).toEqual(hiddenRoomRes.paints);

      const visibleBuilt = buildGridFromAscii(F4_TIDE_MAP);
      const visibleRes = extractTidePaints(
        {
          floor: 4,
          width: visibleBuilt.width,
          height: visibleBuilt.height,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells: visibleBuilt.cells,
          corrodeTide: { phase, floodedMask: hiddenMask },
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
      );
      expect(visibleRes.paints, `${phase}: revealing room activates doorway sill clearance`).not.toEqual(hiddenRoomRes.paints);
    }

    // 4. Cached StaticDungeonCache path: cycling calm -> warning -> surge on flooded doorway mouths triggers
    //    ZERO static redraws and ZERO WITH_ALPHA_CACHE churn!
    activeDom = installSpyDom();
    const builtCached = buildGridFromAscii(F4_TIDE_MAP);
    const allMouthMask = new Array<boolean>(builtCached.width * builtCached.height).fill(false);
    for (const target of mouthTargets) {
      allMouthMask[target.gy * builtCached.width + target.gx] = true;
    }
    const cachedMain = createGeometrySpyCtx();
    drawDungeonViewport(
      cachedMain.ctx,
      {
        floor: 4,
        width: builtCached.width,
        height: builtCached.height,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: builtCached.cells,
        corrodeTide: { phase: 'calm', floodedMask: allMouthMask },
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.1,
      { skipPlayerToken: true },
    );
    const sc = activeDom.findStaticCanvas();
    expect(sc).toBeDefined();
    if (sc === undefined) return;
    sc.spy.reset();

    for (const phase of ['warning', 'surge', 'calm'] as const) {
      let refRgba: string[] | null = null;
      for (const sampleT of [0.15, 0.52, 1.07] as const) {
        const frameSpy = createGeometrySpyCtx();
        drawDungeonViewport(
          frameSpy.ctx,
          {
            floor: 4,
            width: builtCached.width,
            height: builtCached.height,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells: builtCached.cells,
            corrodeTide: { phase, floodedMask: allMouthMask },
          },
          VIEWPORT.width,
          VIEWPORT.height,
          sampleT,
          { skipPlayerToken: true },
        );
        expect(frameSpy.getSaveDepth()).toBe(0);
        const rgba = [...new Set(frameSpy.styles.filter((s) => s.startsWith('rgba(')))].sort();
        if (refRgba === null) {
          refRgba = rgba;
        } else {
          expect(rgba, `cached ${phase} t=${sampleT} must not churn WITH_ALPHA_CACHE`).toEqual(refRgba);
        }
      }
    }
    expect(sc.spy.counts.clearRect, 'corrodeTide phase changes must trigger 0 static clearRects').toBe(0);
    expect(sc.spy.counts.stroke, 'corrodeTide phase changes must trigger 0 static strokes').toBe(0);
    expect(sc.spy.counts.fill, 'corrodeTide phase changes must trigger 0 static fills').toBe(0);
    expect(sc.spy.counts.fillRect, 'corrodeTide phase changes must trigger 0 static fillRects').toBe(0);
  });

  it('[Part 2 Compact-to-Large & <16px LOD] clears doorway sill edges cleanly across [16, 24, 40, 48, 64] (including dual-mouth H/V bridges, legacy undefined & cellLookup/allCells fallbacks) and degrades gracefully on <16px', () => {
    const BRIDGE_MAP: readonly string[] = [
      '###########',
      '#...#.....#',
      '#...c.....#',
      '#...#.....#',
      '#######c###',
      '#####.....#',
      '#####.....#',
      '###########',
    ];
    // (4,2): 1-tile horizontal dual-mouth bridge (west + east sills)
    // (7,4): 1-tile vertical dual-mouth bridge (north + south sills)
    // (2,2): non-doorway room tile
    const theme4 = FLOOR_THEMES[4];
    const eps = 1e-4;

    for (const legacyUndefined of [false, true] as const) {
      const built = buildGridFromAscii(BRIDGE_MAP, { legacyUndefined });
      const targets = [
        { label: 'dual H-bridge', gx: 4, gy: 2, west: true, east: true, north: false, south: false },
        { label: 'dual V-bridge', gx: 7, gy: 4, west: false, east: false, north: true, south: true },
      ] as const;

      for (const tileSize of [16, 24, 40, 48, 64] as const) {
        const sillBand = tileSize * 0.13;
        for (const phase of ['calm', 'warning', 'surge'] as const) {
          for (const target of targets) {
            const cell = built.gridCells[target.gy * built.width + target.gx];
            expect(cell).toBeDefined();
            if (cell === undefined) continue;
            const mask = new Array<boolean>(built.width * built.height).fill(false);
            mask[target.gy * built.width + target.gx] = true;
            const tide: CorrodeTideRenderState = { phase, floodedMask: mask };
            const tx = target.gx * tileSize;
            const ty = target.gy * tileSize;

            const fastSpy = createGeometrySpyCtx();
            drawCorrodeTideOverlay(
              fastSpy.ctx,
              tide,
              built.width,
              built.height,
              [cell],
              0,
              0,
              tileSize,
              theme4,
              0.37,
              built.gridCells,
              null,
            );
            expect(fastSpy.getSaveDepth()).toBe(0);

            const lookupSpy = createGeometrySpyCtx();
            drawCorrodeTideOverlay(
              lookupSpy.ctx,
              tide,
              built.width,
              built.height,
              [cell],
              0,
              0,
              tileSize,
              theme4,
              0.37,
              null,
              built.cellLookup,
            );
            expect(lookupSpy.getSaveDepth()).toBe(0);
            expect(lookupSpy.paints).toEqual(fastSpy.paints);

            const fallbackSpy = createGeometrySpyCtx();
            drawCorrodeTideOverlay(
              fallbackSpy.ctx,
              tide,
              built.width,
              built.height,
              [cell],
              0,
              0,
              tileSize,
              theme4,
              0.37,
              null,
              null,
              built.cells,
            );
            expect(fallbackSpy.getSaveDepth()).toBe(0);
            expect(fallbackSpy.paints).toEqual(fastSpy.paints);

            expect(
              fastSpy.paints.length,
              `legacy=${String(legacyUndefined)} ${tileSize}px ${phase} ${target.label}`,
            ).toBeGreaterThanOrEqual(phase === 'calm' ? 1 : phase === 'warning' ? 2 : 3);

            for (const p of fastSpy.paints) {
              expect(p.exactMinX).toBeGreaterThanOrEqual(tx - eps);
              expect(p.exactMaxX).toBeLessThanOrEqual(tx + tileSize + eps);
              expect(p.exactMinY).toBeGreaterThanOrEqual(ty - eps);
              expect(p.exactMaxY).toBeLessThanOrEqual(ty + tileSize + eps);
              if (target.west) {
                expect(
                  p.exactMinX,
                  `${tileSize}px ${phase} ${target.label} (${p.op}) clears west sill`,
                ).toBeGreaterThan(tx + sillBand + eps);
              }
              if (target.east) {
                expect(
                  p.exactMaxX,
                  `${tileSize}px ${phase} ${target.label} (${p.op}) clears east sill`,
                ).toBeLessThan(tx + tileSize - sillBand - eps);
              }
              if (target.north) {
                expect(
                  p.exactMinY,
                  `${tileSize}px ${phase} ${target.label} (${p.op}) clears north sill`,
                ).toBeGreaterThan(ty + sillBand + eps);
              }
              if (target.south) {
                expect(
                  p.exactMaxY,
                  `${tileSize}px ${phase} ${target.label} (${p.op}) clears south sill`,
                ).toBeLessThan(ty + tileSize - sillBand - eps);
              }
            }
          }
        }
      }

      // Graceful <16px LOD degradation (matches drawCorridorDepthPass skipping sills when tileSize < 16):
      // bridge tile produces identical relative geometry to a non-doorway tile, with zero NaN/crash and saveDepth === 0.
      const bridgeCell = built.gridCells[2 * built.width + 4];
      const roomCell = built.gridCells[2 * built.width + 2];
      expect(bridgeCell).toBeDefined();
      expect(roomCell).toBeDefined();
      if (bridgeCell !== undefined && roomCell !== undefined) {
        for (const tinySize of TINY_SKIP_SIZES) {
          for (const phase of ['calm', 'warning', 'surge'] as const) {
            const bridgeMask = new Array<boolean>(built.width * built.height).fill(false);
            bridgeMask[2 * built.width + 4] = true;
            const bridgeSpy = createGeometrySpyCtx();
            drawCorrodeTideOverlay(
              bridgeSpy.ctx,
              { phase, floodedMask: bridgeMask },
              built.width,
              built.height,
              [bridgeCell],
              -4 * tinySize,
              -2 * tinySize,
              tinySize,
              theme4,
              0.25,
              built.gridCells,
              null,
            );
            expect(bridgeSpy.getSaveDepth()).toBe(0);

            const noGridSpy = createGeometrySpyCtx();
            drawCorrodeTideOverlay(
              noGridSpy.ctx,
              { phase, floodedMask: bridgeMask },
              built.width,
              built.height,
              [bridgeCell],
              -4 * tinySize,
              -2 * tinySize,
              tinySize,
              theme4,
              0.25,
              null,
              null,
            );
            expect(noGridSpy.getSaveDepth()).toBe(0);
            expect(
              bridgeSpy.paints,
              `<16px (${tinySize}px) ${phase} skips sill inset cleanly matching no-sill baseline`,
            ).toEqual(noGridSpy.paints);
          }
        }
      }
    }
  });

  it('[Audit da51b3c6 P1 #1 + 3bccbef4 R2] preserves doorway threshold sill on legacy L-bend parallel padding=1 corridor mouth tile C with full L / W / Q / simultaneous L+W+Q StaticDungeonCache parity across ALL 8 dihedral symmetries & both lookup modes via real computeVisible with zero fog leakage', () => {
    const BASE_W = 16;
    const BASE_H = 16;
    const TILE = 48;

    const transformPt = (
      x: number,
      y: number,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
    ): { readonly x: number; readonly y: number } => {
      const mx = mirror ? BASE_W - 1 - x : x;
      switch (rot) {
        case 0:
          return { x: mx, y };
        case 1:
          return { x: BASE_H - 1 - y, y: mx };
        case 2:
          return { x: BASE_W - 1 - mx, y: BASE_H - 1 - y };
        case 3:
          return { x: y, y: BASE_W - 1 - mx };
      }
    };

    const symmetries: readonly {
      readonly label: string;
      readonly rot: 0 | 1 | 2 | 3;
      readonly mirror: boolean;
    }[] = [
      { label: 'rot=0 mirror=false', rot: 0, mirror: false },
      { label: 'rot=1 mirror=false', rot: 1, mirror: false },
      { label: 'rot=2 mirror=false', rot: 2, mirror: false },
      { label: 'rot=3 mirror=false', rot: 3, mirror: false },
      { label: 'rot=0 mirror=true', rot: 0, mirror: true },
      { label: 'rot=1 mirror=true', rot: 1, mirror: true },
      { label: 'rot=2 mirror=true', rot: 2, mirror: true },
      { label: 'rot=3 mirror=true', rot: 3, mirror: true },
    ];

    const buildScenario = (
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
      opts: {
        readonly eastRoom: boolean;
        readonly flipHiddenNeWalkable?: boolean;
        readonly explicitDoorwayCorridor?: boolean;
        readonly cornerWallState?: 'hidden' | 'absent' | 'visible-floor';
        readonly hideWallCont?: boolean;
        readonly hideRoomOuter?: boolean;
      },
    ): {
      readonly grid: ReturnType<typeof buildGridFromAscii>;
      readonly cells: DungeonRenderCell[];
      readonly target: { readonly x: number; readonly y: number };
      readonly doorway: { readonly x: number; readonly y: number };
      readonly cornerWallPt: { readonly x: number; readonly y: number };
      readonly nePt: { readonly x: number; readonly y: number };
      readonly wallContPt: { readonly x: number; readonly y: number };
      readonly roomOuterPt: { readonly x: number; readonly y: number };
      readonly visibleMask: readonly boolean[];
    } => {
      const tiles: TileKind[] = new Array<TileKind>(BASE_W * BASE_H).fill('wall');
      const exploredEastRoom = new Uint8Array(BASE_W * BASE_H);
      const setBase = (bx: number, by: number, tileKind: TileKind, explored = false): void => {
        const pt = transformPt(bx, by, rot, mirror);
        tiles[pt.y * BASE_W + pt.x] = tileKind;
        if (explored) exploredEastRoom[pt.y * BASE_W + pt.x] = 1;
      };

      // North room (x=5..10, y=4..6) + doorway @=(7,7) + parallel L-bend corridor row y=8 (L=(6,8)='#')
      for (let by = 4; by <= 6; by += 1) {
        for (let bx = 5; bx <= 10; bx += 1) {
          setBase(bx, by, 'floor');
        }
      }
      setBase(7, 7, 'corridor');
      for (let bx = 7; bx <= 8; bx += 1) {
        setBase(bx, 8, 'corridor');
      }
      if (opts.eastRoom) {
        // Corridor tile C=(8,8) opens east into an explored 3x2 room (x=9..11, y=8..9) while (9,7) stays wall & hidden!
        for (let by = 8; by <= 9; by += 1) {
          for (let bx = 9; bx <= 11; bx += 1) {
            setBase(bx, by, 'floor', true);
          }
        }
      } else {
        setBase(9, 8, 'corridor');
        setBase(10, 8, 'corridor');
      }

      const doorway = transformPt(7, 7, rot, mirror);
      const target = transformPt(8, 8, rot, mirror);
      const cornerWallPt = transformPt(6, 8, rot, mirror);
      const nePt = transformPt(9, 7, rot, mirror);
      const wallContPt = transformPt(6, 7, rot, mirror);
      const roomOuterPt = transformPt(6, 6, rot, mirror);
      const visibleMask = computeVisible(BASE_W, BASE_H, tiles, doorway, 6);

      const rows: string[] = [];
      for (let y = 0; y < BASE_H; y += 1) {
        let row = '';
        for (let x = 0; x < BASE_W; x += 1) {
          const idx = y * BASE_W + x;
          let isWall = tiles[idx] === 'wall';
          if (opts.flipHiddenNeWalkable === true && x === nePt.x && y === nePt.y) {
            isWall = !isWall;
          }
          if (opts.cornerWallState === 'visible-floor' && x === cornerWallPt.x && y === cornerWallPt.y) {
            isWall = false;
          }
          row += isWall ? '#' : tiles[idx] === 'corridor' ? 'c' : '.';
        }
        rows.push(row);
      }

      const grid = buildGridFromAscii(rows, {
        legacyUndefined: opts.explicitDoorwayCorridor !== true,
        fogOverride: (x, y) => {
          if (opts.cornerWallState === 'hidden' && x === cornerWallPt.x && y === cornerWallPt.y) {
            return 'hidden';
          }
          if (opts.cornerWallState === 'visible-floor' && x === cornerWallPt.x && y === cornerWallPt.y) {
            return 'visible';
          }
          if (opts.hideWallCont === true && x === wallContPt.x && y === wallContPt.y) {
            return 'hidden';
          }
          if (opts.hideRoomOuter === true && x === roomOuterPt.x && y === roomOuterPt.y) {
            return 'hidden';
          }
          const idx = y * BASE_W + x;
          if (visibleMask[idx] === true) return 'visible';
          if (exploredEastRoom[idx] === 1) return 'explored';
          return 'hidden';
        },
      });
      const cells =
        opts.cornerWallState === 'absent'
          ? grid.cells.filter((c) => !(c.x === cornerWallPt.x && c.y === cornerWallPt.y))
          : grid.cells;
      return { grid, cells, target, doorway, cornerWallPt, nePt, wallContPt, roomOuterPt, visibleMask };
    };

    for (const s of symmetries) {
      // 1. East-room mouth at C=(8,8): must emit doorway threshold sill on C with zero fog leakage!
      const mouthBase = buildScenario(s.rot, s.mirror, { eastRoom: true });
      const mouthFlipped = buildScenario(s.rot, s.mirror, {
        eastRoom: true,
        flipHiddenNeWalkable: true,
      });
      expect(
        mouthBase.visibleMask[mouthBase.cornerWallPt.y * BASE_W + mouthBase.cornerWallPt.x],
        `l-bend ${s.label}: corner wall L=(x-2,y) visible by real computeVisible`,
      ).toBe(true);
      expect(
        mouthBase.visibleMask[mouthBase.nePt.y * BASE_W + mouthBase.nePt.x],
        `l-bend ${s.label}: ne wall hidden by real computeVisible`,
      ).toBe(false);

      for (const useMapLookup of [false, true] as const) {
        const mode = useMapLookup ? 'cellLookup' : 'gridCells';
        const resBase = extractSingleCellThresholdPaints(
          mouthBase.grid,
          mouthBase.target.x,
          mouthBase.target.y,
          { floor: 1, tileSize: TILE, useMapLookup },
        );
        const resFlipped = extractSingleCellThresholdPaints(
          mouthFlipped.grid,
          mouthFlipped.target.x,
          mouthFlipped.target.y,
          { floor: 1, tileSize: TILE, useMapLookup },
        );
        expect(
          resBase.thresholdPaints.length,
          `l-bend [${mode}] ${s.label}: corridor mouth C must emit doorway threshold sill`,
        ).toBeGreaterThanOrEqual(4);
        expect(
          resFlipped.thresholdPaints,
          `l-bend [${mode}] ${s.label}: flipping hidden ne wall vs floor must yield bit-identical threshold sill`,
        ).toEqual(resBase.thresholdPaints);

        // 2. Pure parallel L-bend corridor (no east room): mid-corridor C emits 0 false doorway sills,
        //    while explicit doorway @=(7,7) emits its room-facing doorway threshold sill.
        const pureLegacy = buildScenario(s.rot, s.mirror, { eastRoom: false });
        const pureMidC = extractSingleCellThresholdPaints(
          pureLegacy.grid,
          pureLegacy.target.x,
          pureLegacy.target.y,
          { floor: 1, tileSize: TILE, useMapLookup },
        );
        expect(
          pureMidC.thresholdPaints.length,
          `l-bend [${mode}] ${s.label}: mid-corridor C must emit 0 false doorway threshold sills`,
        ).toBe(0);

        const pureExplicit = buildScenario(s.rot, s.mirror, {
          eastRoom: false,
          explicitDoorwayCorridor: true,
        });
        const doorwaySill = extractSingleCellThresholdPaints(
          pureExplicit.grid,
          pureExplicit.doorway.x,
          pureExplicit.doorway.y,
          { floor: 1, tileSize: TILE, useMapLookup },
        );
        expect(
          doorwaySill.thresholdPaints.length,
          `l-bend [${mode}] ${s.label}: doorway @ must emit its room-facing doorway threshold sill`,
        ).toBeGreaterThanOrEqual(4);
      }

      // 3. StaticDungeonCache incremental-vs-cold doorway-sill parity on mouth tile C when L, W, Q, W+Q, or L+W+Q simultaneously flip:
      const geom = computeViewportGeometry(BASE_W, BASE_H, VIEWPORT.width, VIEWPORT.height);
      const pad = geom.tileSize * 2;
      const targetTx = geom.originX + pad + mouthBase.target.x * geom.tileSize;
      const targetTy = geom.originY + pad + mouthBase.target.y * geom.tileSize;
      const makeView = (cells: DungeonRenderCell[]): DungeonRenderView => ({
        floor: 1,
        width: BASE_W,
        height: BASE_H,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
      });
      const mouthCornerHidden = buildScenario(s.rot, s.mirror, {
        eastRoom: true,
        cornerWallState: 'hidden',
      });
      const mouthCornerAbsent = buildScenario(s.rot, s.mirror, {
        eastRoom: true,
        cornerWallState: 'absent',
      });
      const mouthCornerFloor = buildScenario(s.rot, s.mirror, {
        eastRoom: true,
        cornerWallState: 'visible-floor',
      });
      const mouthWallHidden = buildScenario(s.rot, s.mirror, {
        eastRoom: true,
        hideWallCont: true,
      });
      const mouthOuterHidden = buildScenario(s.rot, s.mirror, {
        eastRoom: true,
        hideRoomOuter: true,
      });
      const mouthBothHidden = buildScenario(s.rot, s.mirror, {
        eastRoom: true,
        hideWallCont: true,
        hideRoomOuter: true,
      });
      const mouthTripleHidden = buildScenario(s.rot, s.mirror, {
        eastRoom: true,
        cornerWallState: 'hidden',
        hideWallCont: true,
        hideRoomOuter: true,
      });
      const mouthTripleAbsent = buildScenario(s.rot, s.mirror, {
        eastRoom: true,
        cornerWallState: 'absent',
        hideWallCont: true,
        hideRoomOuter: true,
      });

      const renderColdTilePaints = (view: DungeonRenderView) => {
        disposeTileCaches();
        if (activeDom !== null) activeDom.restore();
        activeDom = installSpyDom();
        const mainSpy = createGeometrySpyCtx();
        drawDungeonViewport(mainSpy.ctx, view, VIEWPORT.width, VIEWPORT.height, 0, {
          skipPlayerToken: true,
        });
        const sc = activeDom.findStaticCanvas();
        expect(sc).toBeDefined();
        return sc !== undefined
          ? extractTileLocalizedPaints(sc.spy.paints, targetTx, targetTy, geom.tileSize)
          : [];
      };

      const coldWithSill = renderColdTilePaints(makeView(mouthBase.cells));
      const coldNoSill = renderColdTilePaints(makeView(mouthTripleHidden.cells));
      expect(coldWithSill).not.toEqual(coldNoSill);

      disposeTileCaches();
      if (activeDom !== null) activeDom.restore();
      activeDom = installSpyDom();
      const incMain = createGeometrySpyCtx();
      drawDungeonViewport(incMain.ctx, makeView(mouthBase.cells), VIEWPORT.width, VIEWPORT.height, 0.1, {
        skipPlayerToken: true,
      });
      const incSc = activeDom.findStaticCanvas();
      expect(incSc).toBeDefined();
      if (incSc === undefined) return;
      expect(
        extractTileLocalizedPaints(incSc.spy.paints, targetTx, targetTy, geom.tileSize),
      ).toEqual(coldWithSill);

      const assertSillPatch = (
        nextView: DungeonRenderView,
        expectedPaints: ReturnType<typeof extractTileLocalizedPaints>,
        tVal: number,
        stepLabel: string,
      ): void => {
        incSc.spy.reset();
        drawDungeonViewport(incMain.ctx, nextView, VIEWPORT.width, VIEWPORT.height, tVal, {
          skipPlayerToken: true,
        });
        expect(incSc.spy.getSaveDepth()).toBe(0);
        expect(incSc.spy.counts.clearRect, `l-bend ${s.label} [${stepLabel}]`).toBe(1);
        expect(
          extractTileLocalizedPaints(incSc.spy.paints, targetTx, targetTy, geom.tileSize),
          `l-bend ${s.label} [${stepLabel}]: incremental doorway sill matches cold rebuild`,
        ).toEqual(expectedPaints);
      };

      assertSillPatch(makeView(mouthCornerHidden.cells), coldNoSill, 0.12, 'L hidden');
      assertSillPatch(makeView(mouthBase.cells), coldWithSill, 0.14, 'L restored from hidden');
      assertSillPatch(makeView(mouthCornerAbsent.cells), coldNoSill, 0.16, 'L absent');
      assertSillPatch(makeView(mouthBase.cells), coldWithSill, 0.18, 'L restored from absent');
      assertSillPatch(makeView(mouthCornerFloor.cells), coldNoSill, 0.19, 'L visible floor');
      assertSillPatch(makeView(mouthBase.cells), coldWithSill, 0.195, 'L restored from floor');
      assertSillPatch(makeView(mouthWallHidden.cells), coldNoSill, 0.2, 'W hidden');
      assertSillPatch(makeView(mouthBase.cells), coldWithSill, 0.3, 'W restored');
      assertSillPatch(makeView(mouthOuterHidden.cells), coldNoSill, 0.4, 'Q hidden');
      assertSillPatch(makeView(mouthBase.cells), coldWithSill, 0.5, 'Q restored');
      assertSillPatch(makeView(mouthBothHidden.cells), coldNoSill, 0.6, 'simultaneous W+Q hidden');
      assertSillPatch(makeView(mouthBase.cells), coldWithSill, 0.7, 'simultaneous W+Q restored');
      assertSillPatch(makeView(mouthTripleHidden.cells), coldNoSill, 0.8, 'simultaneous L+W+Q hidden');
      assertSillPatch(makeView(mouthBase.cells), coldWithSill, 0.9, 'simultaneous L+W+Q restored');
      assertSillPatch(makeView(mouthTripleAbsent.cells), coldNoSill, 1.0, 'simultaneous L absent + W+Q hidden');
      assertSillPatch(makeView(mouthBase.cells), coldWithSill, 1.1, 'simultaneous L+W+Q restored from absent');
    }
  });

  it('[Audit 3bccbef4 R2] renders explicit isCorridor=true doorway threshold sills on T-junction parallel padding=1 corridors and suppresses phantom doorway sills on legacy 6x5 4-pillar colonnade rooms across ALL 8 dihedral symmetries & both lookup modes with zero fog leakage', () => {
    // Information-theoretic note:
    // Legacy (isCorridor === undefined) parallel padding=1 T-junctions have an identical visible graph
    // to 6x5..9x5 4-pillar colonnade rooms under real computeVisible because L=(x∓2,y)/(x,y∓2) is walkable
    // in both. Explicit `isCorridor: true` renders T-junction sills cleanly while legacy 4-pillar colonnade
    // room tiles (5,6) and (5,8) stay pure room paving with 0 phantom doorway sills.
    const BASE_W = 16;
    const BASE_H = 16;
    const TILE = 48;

    const transformPt = (
      x: number,
      y: number,
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
    ): { readonly x: number; readonly y: number } => {
      const mx = mirror ? BASE_W - 1 - x : x;
      switch (rot) {
        case 0:
          return { x: mx, y };
        case 1:
          return { x: BASE_H - 1 - y, y: mx };
        case 2:
          return { x: BASE_W - 1 - mx, y: BASE_H - 1 - y };
        case 3:
          return { x: y, y: BASE_W - 1 - mx };
      }
    };

    const symmetries: readonly {
      readonly label: string;
      readonly rot: 0 | 1 | 2 | 3;
      readonly mirror: boolean;
    }[] = [
      { label: 'rot=0 mirror=false', rot: 0, mirror: false },
      { label: 'rot=1 mirror=false', rot: 1, mirror: false },
      { label: 'rot=2 mirror=false', rot: 2, mirror: false },
      { label: 'rot=3 mirror=false', rot: 3, mirror: false },
      { label: 'rot=0 mirror=true', rot: 0, mirror: true },
      { label: 'rot=1 mirror=true', rot: 1, mirror: true },
      { label: 'rot=2 mirror=true', rot: 2, mirror: true },
      { label: 'rot=3 mirror=true', rot: 3, mirror: true },
    ];

    const buildExplicitTJunction = (
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
      opts: { readonly eastRoom: boolean; readonly flipHiddenNeWalkable?: boolean },
    ) => {
      const tiles: TileKind[] = new Array<TileKind>(BASE_W * BASE_H).fill('wall');
      const exploredEastRoom = new Uint8Array(BASE_W * BASE_H);
      const setBase = (bx: number, by: number, tileKind: TileKind, explored = false): void => {
        const pt = transformPt(bx, by, rot, mirror);
        tiles[pt.y * BASE_W + pt.x] = tileKind;
        if (explored) exploredEastRoom[pt.y * BASE_W + pt.x] = 1;
      };
      for (let by = 4; by <= 6; by += 1) {
        for (let bx = 5; bx <= 10; bx += 1) {
          setBase(bx, by, 'floor');
        }
      }
      setBase(7, 7, 'corridor');
      for (let bx = 5; bx <= 8; bx += 1) {
        setBase(bx, 8, 'corridor');
      }
      if (opts.eastRoom) {
        for (let by = 8; by <= 9; by += 1) {
          for (let bx = 9; bx <= 11; bx += 1) {
            setBase(bx, by, 'floor', true);
          }
        }
      } else {
        setBase(9, 8, 'corridor');
        setBase(10, 8, 'corridor');
      }
      const doorway = transformPt(7, 7, rot, mirror);
      const target = transformPt(8, 8, rot, mirror);
      const nePt = transformPt(9, 7, rot, mirror);
      const visibleMask = computeVisible(BASE_W, BASE_H, tiles, doorway, 6);

      const rows: string[] = [];
      for (let y = 0; y < BASE_H; y += 1) {
        let row = '';
        for (let x = 0; x < BASE_W; x += 1) {
          const idx = y * BASE_W + x;
          let isWall = tiles[idx] === 'wall';
          if (opts.flipHiddenNeWalkable === true && x === nePt.x && y === nePt.y) {
            isWall = !isWall;
          }
          row += isWall ? '#' : tiles[idx] === 'corridor' ? 'c' : '.';
        }
        rows.push(row);
      }
      const grid = buildGridFromAscii(rows, {
        legacyUndefined: false,
        fogOverride: (x, y) => {
          const idx = y * BASE_W + x;
          if (visibleMask[idx] === true) return 'visible';
          if (exploredEastRoom[idx] === 1) return 'explored';
          return 'hidden';
        },
      });
      return { grid, target, doorway, nePt, visibleMask };
    };

    const buildColonnadeGrid = (
      rot: 0 | 1 | 2 | 3,
      mirror: boolean,
      opts?: { readonly flipHiddenShadowWalkable?: boolean },
    ) => {
      const tiles: TileKind[] = new Array<TileKind>(BASE_W * BASE_H).fill('wall');
      const setBase = (bx: number, by: number, tileKind: TileKind): void => {
        const pt = transformPt(bx, by, rot, mirror);
        tiles[pt.y * BASE_W + pt.x] = tileKind;
      };
      for (let by = 5; by <= 9; by += 1) {
        for (let bx = 5; bx <= 10; bx += 1) {
          setBase(bx, by, 'floor');
        }
      }
      setBase(6, 6, 'wall');
      setBase(9, 6, 'wall');
      setBase(6, 8, 'wall');
      setBase(9, 8, 'wall');

      const playerPt = transformPt(6, 7, rot, mirror);
      const cNorth = transformPt(5, 6, rot, mirror);
      const cSouth = transformPt(5, 8, rot, mirror);
      const shadowNorth = transformPt(6, 5, rot, mirror);
      const shadowSouth = transformPt(6, 9, rot, mirror);
      const visibleMask = computeVisible(BASE_W, BASE_H, tiles, playerPt, 6);

      const rows: string[] = [];
      for (let y = 0; y < BASE_H; y += 1) {
        let row = '';
        for (let x = 0; x < BASE_W; x += 1) {
          const idx = y * BASE_W + x;
          let isWall = tiles[idx] === 'wall';
          if (
            opts?.flipHiddenShadowWalkable === true &&
            visibleMask[idx] !== true &&
            ((x === shadowNorth.x && y === shadowNorth.y) ||
              (x === shadowSouth.x && y === shadowSouth.y))
          ) {
            isWall = !isWall;
          }
          row += isWall ? '#' : '.';
        }
        rows.push(row);
      }
      const grid = buildGridFromAscii(rows, {
        legacyUndefined: true,
        fogOverride: (x, y) => (visibleMask[y * BASE_W + x] === true ? 'visible' : 'hidden'),
      });
      return { grid, cNorth, cSouth, shadowNorth, shadowSouth, visibleMask };
    };

    for (const s of symmetries) {
      // 1. Explicit isCorridor=true T-junction: doorway sills emit on both east-room mouth C & doorway @, 0 false sills on mid-corridor C
      const tMouth = buildExplicitTJunction(s.rot, s.mirror, { eastRoom: true });
      const tMouthFlipped = buildExplicitTJunction(s.rot, s.mirror, {
        eastRoom: true,
        flipHiddenNeWalkable: true,
      });
      const tPure = buildExplicitTJunction(s.rot, s.mirror, { eastRoom: false });
      expect(tMouth.visibleMask[tMouth.nePt.y * BASE_W + tMouth.nePt.x]).toBe(false);

      // 2. Legacy 6x5 4-pillar colonnade room: 0 phantom doorway sills on both (5,6) and (5,8) with zero fog leakage
      const colBase = buildColonnadeGrid(s.rot, s.mirror);
      const colFlipped = buildColonnadeGrid(s.rot, s.mirror, { flipHiddenShadowWalkable: true });
      expect(colBase.visibleMask[colBase.cNorth.y * BASE_W + colBase.cNorth.x]).toBe(true);
      expect(colBase.visibleMask[colBase.cSouth.y * BASE_W + colBase.cSouth.x]).toBe(true);
      expect(colBase.visibleMask[colBase.shadowNorth.y * BASE_W + colBase.shadowNorth.x]).toBe(false);
      expect(colBase.visibleMask[colBase.shadowSouth.y * BASE_W + colBase.shadowSouth.x]).toBe(false);

      for (const useMapLookup of [false, true] as const) {
        const mode = useMapLookup ? 'cellLookup' : 'gridCells';

        const tMouthRes = extractSingleCellThresholdPaints(
          tMouth.grid,
          tMouth.target.x,
          tMouth.target.y,
          { floor: 1, tileSize: TILE, useMapLookup },
        );
        const tMouthFlipRes = extractSingleCellThresholdPaints(
          tMouthFlipped.grid,
          tMouthFlipped.target.x,
          tMouthFlipped.target.y,
          { floor: 1, tileSize: TILE, useMapLookup },
        );
        expect(
          tMouthRes.thresholdPaints.length,
          `t-junction explicit [${mode}] ${s.label}: east-room mouth C must emit doorway threshold sill`,
        ).toBeGreaterThanOrEqual(4);
        expect(
          tMouthFlipRes.thresholdPaints,
          `t-junction explicit [${mode}] ${s.label}: flipping hidden ne must be bit-identical (zero fog leakage)`,
        ).toEqual(tMouthRes.thresholdPaints);

        const tPureMid = extractSingleCellThresholdPaints(
          tPure.grid,
          tPure.target.x,
          tPure.target.y,
          { floor: 1, tileSize: TILE, useMapLookup },
        );
        expect(
          tPureMid.thresholdPaints.length,
          `t-junction explicit [${mode}] ${s.label}: mid-corridor C must emit 0 false sills`,
        ).toBe(0);

        const tDoorwaySill = extractSingleCellThresholdPaints(
          tPure.grid,
          tPure.doorway.x,
          tPure.doorway.y,
          { floor: 1, tileSize: TILE, useMapLookup },
        );
        expect(
          tDoorwaySill.thresholdPaints.length,
          `t-junction explicit [${mode}] ${s.label}: doorway @ must emit room-facing threshold sill`,
        ).toBeGreaterThanOrEqual(4);

        const colNorthRes = extractSingleCellThresholdPaints(
          colBase.grid,
          colBase.cNorth.x,
          colBase.cNorth.y,
          { floor: 1, tileSize: TILE, useMapLookup },
        );
        const colNorthFlipRes = extractSingleCellThresholdPaints(
          colFlipped.grid,
          colFlipped.cNorth.x,
          colFlipped.cNorth.y,
          { floor: 1, tileSize: TILE, useMapLookup },
        );
        const colSouthRes = extractSingleCellThresholdPaints(
          colBase.grid,
          colBase.cSouth.x,
          colBase.cSouth.y,
          { floor: 1, tileSize: TILE, useMapLookup },
        );
        const colSouthFlipRes = extractSingleCellThresholdPaints(
          colFlipped.grid,
          colFlipped.cSouth.x,
          colFlipped.cSouth.y,
          { floor: 1, tileSize: TILE, useMapLookup },
        );
        expect(
          colNorthRes.thresholdPaints.length,
          `colonnade [${mode}] ${s.label}: C_n=(5,6) must emit 0 phantom doorway sills`,
        ).toBe(0);
        expect(colNorthFlipRes.thresholdPaints).toEqual(colNorthRes.thresholdPaints);
        expect(
          colSouthRes.thresholdPaints.length,
          `colonnade [${mode}] ${s.label}: C_s=(5,8) must emit 0 phantom doorway sills`,
        ).toBe(0);
        expect(colSouthFlipRes.thresholdPaints).toEqual(colSouthRes.thresholdPaints);
      }
    }
  });
});
