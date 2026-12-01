import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { hexToRgb, relativeLuminance } from '../src/render/palette';
import {
  disposeTileCaches,
  drawCorridorDepthPass,
  drawDungeonViewport,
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

  it('detects legacy (isCorridor=undefined) doorway mouths via ne&&se / nw&&sw / nw&&ne / sw&&se while rejecting L-bends, 1x1 interior room pillars, hidden flanks & tileSize < 16', () => {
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

    // Straight corridor leading into L-bend (2,5 -> 2,6) MUST NOT trigger (sw=(1,6) is wall, se=(3,6) is walkable)!
    expect(extractSingleCellThresholdPaints(legacyGrid, 2, 5, { floor: 3 }).thresholdPaints.length).toBe(0);
    expect(extractSingleCellThresholdPaints(legacyGrid, 2, 6, { floor: 3 }).thresholdPaints.length).toBe(0);
    // Straight mid-corridor (5,2) and (8,5), open room (2,2), T-hub (4,6) MUST NOT trigger:
    expect(extractSingleCellThresholdPaints(legacyGrid, 5, 2, { floor: 3 }).thresholdPaints.length).toBe(0);
    expect(extractSingleCellThresholdPaints(legacyGrid, 8, 5, { floor: 3 }).thresholdPaints.length).toBe(0);
    expect(extractSingleCellThresholdPaints(legacyGrid, 2, 2, { floor: 3 }).thresholdPaints.length).toBe(0);
    expect(extractSingleCellThresholdPaints(legacyGrid, 4, 6, { floor: 3 }).thresholdPaints.length).toBe(0);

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

    // Zero hidden-flank fog leakage in legacy mode: hiding NE=(7,1) suppresses east mouth on (6,2)
    const hiddenFlankGrid = buildGridFromAscii(TOPOLOGY_MAP, {
      legacyUndefined: true,
      fogOverride: (x, y) => (x === 7 && y === 1 ? 'hidden' : 'visible'),
    });
    expect(extractSingleCellThresholdPaints(hiddenFlankGrid, 6, 2, { floor: 2 }).thresholdPaints.length).toBe(0);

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

      // Explored corridor tile renders identical geometry at 0.62 alpha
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
      expect(expRes.thresholdPaints.length).toBe(visRes.thresholdPaints.length);
      for (let i = 0; i < expRes.thresholdPaints.length; i += 1) {
        const vp = visRes.thresholdPaints[i];
        const ep = expRes.thresholdPaints[i];
        expect(ep?.geometrySig).toBe(vp?.geometrySig);
        expect(ep?.style).toBe(vp?.style);
        expect(ep?.alpha).toBeCloseTo(0.62, 5);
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

      // Step D: Diagonal NE=(5,1) & SE=(5,3) reveal on BOTH mixed explicit-corridor + undefined-mouth AND full legacy mode!
      for (const legacyAll of [false, true] as const) {
        const beforeDiag = makeView(floor, {
          legacyUndefined: legacyAll,
          fogOverride: (x, y) => (x === 5 && y === 3 ? 'hidden' : 'visible'),
          isCorridorOverride: (x, y, base) =>
            !legacyAll && x === 5 && y === 2 ? undefined : base,
        });
        const afterDiag = makeView(floor, {
          legacyUndefined: legacyAll,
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
        fogOverride: (x, y) => (x === 5 && y === 3 ? 'hidden' : 'visible'),
        playerX: 2,
        playerY: 2,
      });
      const shiftAfter = makeView(floor, {
        legacyUndefined: true,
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
