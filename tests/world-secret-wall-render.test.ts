import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE, contrastRatio, hexToRgb, withAlpha } from '../src/render/palette';
import {
  EXPLORED_WALL_FOG_ALPHA,
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  type DungeonRenderCell,
  type DungeonRenderView,
  type TileRenderInput,
} from '../src/render/tiles';

// =============================================================================
// Constants
// =============================================================================

const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];

const ALL_ACTIVE_MARKERS: readonly Exclude<RoomMarker, 'none'>[] = [
  'entrance',
  'encounter',
  'relic',
  'sanctuary',
  'exit',
  'boss',
  'vault',
  'trap',
  'altar',
  'elite',
  'secret',
];

// =============================================================================
// Geometry-Aware Canvas2D Recording Spy & Offscreen DOM Harness
// =============================================================================

interface PaintBounds {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect' | 'drawImage';
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly exactMinX: number;
  readonly exactMaxX: number;
  readonly exactMinY: number;
  readonly exactMaxY: number;
  readonly arcCenters: readonly { readonly x: number; readonly y: number; readonly r: number }[];
  readonly seqIndex: number;
}

interface RecordedCommand {
  readonly op: string;
  readonly detail: string;
  readonly style?: string;
  readonly alpha?: number;
  readonly lineWidth?: number;
  readonly lineCap?: CanvasLineCap;
  readonly lineJoin?: CanvasLineJoin;
}

interface SpyCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly commands: RecordedCommand[];
  readonly paints: PaintBounds[];
  readonly styles: string[];
  readonly counts: {
    stroke: number;
    fill: number;
    fillRect: number;
    strokeRect: number;
    clearRect: number;
    clip: number;
    drawImage: number;
  };
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function createGeometrySpyCtx(): SpyCtxHandle {
  const commands: RecordedCommand[] = [];
  const paints: PaintBounds[] = [];
  const styles: string[] = [];
  const counts = {
    stroke: 0,
    fill: 0,
    fillRect: 0,
    strokeRect: 0,
    clearRect: 0,
    clip: 0,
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
    readonly globalCompositeOperation: string;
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
  let globalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;

  interface SubpathPoints {
    readonly pts: Array<{ readonly x: number; readonly y: number }>;
    closed: boolean;
  }

  let pathMinX = Number.POSITIVE_INFINITY;
  let pathMaxX = Number.NEGATIVE_INFINITY;
  let pathMinY = Number.POSITIVE_INFINITY;
  let pathMaxY = Number.NEGATIVE_INFINITY;
  let pathArcs: Array<{ readonly x: number; readonly y: number; readonly r: number }> = [];
  let pathSubpaths: SubpathPoints[] = [];
  let currentSubpath: SubpathPoints | null = null;

  const resetPath = (): void => {
    pathMinX = Number.POSITIVE_INFINITY;
    pathMaxX = Number.NEGATIVE_INFINITY;
    pathMinY = Number.POSITIVE_INFINITY;
    pathMaxY = Number.NEGATIVE_INFINITY;
    pathArcs = [];
    pathSubpaths = [];
    currentSubpath = null;
  };

  const trackPoint = (wx: number, wy: number): void => {
    if (wx < pathMinX) pathMinX = wx;
    if (wx > pathMaxX) pathMaxX = wx;
    if (wy < pathMinY) pathMinY = wy;
    if (wy > pathMaxY) pathMaxY = wy;
  };

  const pushSubpathVertex = (wx: number, wy: number, startNew: boolean): void => {
    trackPoint(wx, wy);
    if (startNew || currentSubpath === null) {
      currentSubpath = { pts: [{ x: wx, y: wy }], closed: false };
      pathSubpaths.push(currentSubpath);
    } else {
      currentSubpath.pts.push({ x: wx, y: wy });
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
    get globalCompositeOperation(): string {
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
        miterLimit,
        globalAlpha,
        globalCompositeOperation,
        tx,
        ty,
        sx,
        sy,
      });
      commands.push({ op: 'save', detail: '' });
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
        globalCompositeOperation = prev.globalCompositeOperation;
        tx = prev.tx;
        ty = prev.ty;
        sx = prev.sx;
        sy = prev.sy;
      }
      commands.push({ op: 'restore', detail: '' });
    },
    translate(x: number, y: number): void {
      tx += x * sx;
      ty += y * sy;
      commands.push({ op: 'translate', detail: `${Math.round(x * 100)},${Math.round(y * 100)}` });
    },
    scale(x: number, y: number): void {
      sx *= x;
      sy *= y;
      commands.push({ op: 'scale', detail: `${Math.round(x * 1000)},${Math.round(y * 1000)}` });
    },
    rotate(a: number): void {
      commands.push({ op: 'rotate', detail: `${Math.round(a * 1000)}` });
    },
    beginPath(): void {
      resetPath();
      commands.push({ op: 'beginPath', detail: '' });
    },
    closePath(): void {
      if (currentSubpath !== null) {
        currentSubpath.closed = true;
      }
      commands.push({ op: 'closePath', detail: '' });
    },
    moveTo(x: number, y: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      pushSubpathVertex(wx, wy, true);
      commands.push({ op: 'moveTo', detail: `${Math.round(wx * 100)},${Math.round(wy * 100)}` });
    },
    lineTo(x: number, y: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      pushSubpathVertex(wx, wy, false);
      commands.push({ op: 'lineTo', detail: `${Math.round(wx * 100)},${Math.round(wy * 100)}` });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      const wcx = tx + cpx * sx;
      const wcy = ty + cpy * sy;
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      trackPoint(wcx, wcy);
      trackPoint(wx, wy);
      commands.push({
        op: 'qCurve',
        detail: `${Math.round(wcx * 100)},${Math.round(wcy * 100)},${Math.round(wx * 100)},${Math.round(wy * 100)}`,
      });
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      const w1x = tx + cp1x * sx;
      const w1y = ty + cp1y * sy;
      const w2x = tx + cp2x * sx;
      const w2y = ty + cp2y * sy;
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      trackPoint(w1x, w1y);
      trackPoint(w2x, w2y);
      trackPoint(wx, wy);
      commands.push({
        op: 'bCurve',
        detail: `${Math.round(wx * 100)},${Math.round(wy * 100)}`,
      });
    },
    arc(x: number, y: number, r: number, s: number, e: number, ccw?: boolean): void {
      if (!Number.isFinite(r) || r < 0) {
        throw new RangeError(`Canvas arc radius must be finite and >= 0, got ${r}`);
      }
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      const rx = Math.abs(r * sx);
      const ry = Math.abs(r * sy);
      // Sample arc extremes conservatively along the sweep
      const steps = 24;
      const start = s;
      let delta = e - s;
      if (ccw === true) {
        if (delta >= 0) delta -= Math.PI * 2;
      } else {
        if (delta <= 0) delta += Math.PI * 2;
      }
      if (Math.abs(e - s) >= Math.PI * 2 - 1e-6) {
        trackPoint(wx - rx, wy - ry);
        trackPoint(wx + rx, wy + ry);
      } else {
        for (let i = 0; i <= steps; i += 1) {
          const ang = start + (delta * i) / steps;
          trackPoint(wx + Math.cos(ang) * rx, wy + Math.sin(ang) * ry);
        }
      }
      pathArcs.push({ x: wx, y: wy, r: Math.max(rx, ry) });
      commands.push({
        op: 'arc',
        detail: `${Math.round(wx * 100)},${Math.round(wy * 100)},${Math.round(r * 100)},${Math.round(s * 100)},${Math.round(e * 100)}`,
      });
    },
    rect(x: number, y: number, w: number, h: number): void {
      const wx0 = tx + x * sx;
      const wy0 = ty + y * sy;
      const wx1 = tx + (x + w) * sx;
      const wy1 = ty + (y + h) * sy;
      trackPoint(wx0, wy0);
      trackPoint(wx1, wy1);
      pathSubpaths.push({
        pts: [
          { x: wx0, y: wy0 },
          { x: wx1, y: wy0 },
          { x: wx1, y: wy1 },
          { x: wx0, y: wy1 },
        ],
        closed: true,
      });
      currentSubpath = null;
      commands.push({
        op: 'rect',
        detail: `${Math.round(wx0 * 100)},${Math.round(wy0 * 100)},${Math.round(w * sx * 100)},${Math.round(h * sy * 100)}`,
      });
    },
    clip(): void {
      counts.clip += 1;
      commands.push({ op: 'clip', detail: '' });
    },
    fill(): void {
      counts.fill += 1;
      const s = formatStyle(fillStyle);
      styles.push(s);
      const seqIndex = commands.length;
      commands.push({ op: 'fill', detail: '', style: s, alpha: globalAlpha });
      paints.push({
        op: 'fill',
        style: s,
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        minX: pathMinX,
        maxX: pathMaxX,
        minY: pathMinY,
        maxY: pathMaxY,
        exactMinX: pathMinX,
        exactMaxX: pathMaxX,
        exactMinY: pathMinY,
        exactMaxY: pathMaxY,
        arcCenters: pathArcs.slice(),
        seqIndex,
      });
    },
    stroke(): void {
      counts.stroke += 1;
      const s = formatStyle(strokeStyle);
      styles.push(s);
      const seqIndex = commands.length;
      const exact = computeExactStrokeBounds();
      commands.push({
        op: 'stroke',
        detail: '',
        style: s,
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
      });
      paints.push({
        op: 'stroke',
        style: s,
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        minX: pathMinX,
        maxX: pathMaxX,
        minY: pathMinY,
        maxY: pathMaxY,
        exactMinX: exact.minX,
        exactMaxX: exact.maxX,
        exactMinY: exact.minY,
        exactMaxY: exact.maxY,
        arcCenters: pathArcs.slice(),
        seqIndex,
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
      const seqIndex = commands.length;
      commands.push({
        op: 'fillRect',
        detail: `${Math.round(wx0 * 100)},${Math.round(wy0 * 100)},${Math.round(w * sx * 100)},${Math.round(h * sy * 100)}`,
        style: s,
        alpha: globalAlpha,
      });
      paints.push({
        op: 'fillRect',
        style: s,
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        minX: Math.min(wx0, wx1),
        maxX: Math.max(wx0, wx1),
        minY: Math.min(wy0, wy1),
        maxY: Math.max(wy0, wy1),
        exactMinX: Math.min(wx0, wx1),
        exactMaxX: Math.max(wx0, wx1),
        exactMinY: Math.min(wy0, wy1),
        exactMaxY: Math.max(wy0, wy1),
        arcCenters: [],
        seqIndex,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      counts.strokeRect += 1;
      const s = formatStyle(strokeStyle);
      styles.push(s);
      const wx0 = tx + x * sx;
      const wy0 = ty + y * sy;
      const wx1 = tx + (x + w) * sx;
      const wy1 = ty + (y + h) * sy;
      const half = lineWidth * 0.5;
      const seqIndex = commands.length;
      commands.push({
        op: 'strokeRect',
        detail: `${Math.round(wx0 * 100)},${Math.round(wy0 * 100)},${Math.round(w * sx * 100)},${Math.round(h * sy * 100)}`,
        style: s,
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
      });
      paints.push({
        op: 'strokeRect',
        style: s,
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        minX: Math.min(wx0, wx1),
        maxX: Math.max(wx0, wx1),
        minY: Math.min(wy0, wy1),
        maxY: Math.max(wy0, wy1),
        exactMinX: Math.min(wx0, wx1) - half,
        exactMaxX: Math.max(wx0, wx1) + half,
        exactMinY: Math.min(wy0, wy1) - half,
        exactMaxY: Math.max(wy0, wy1) + half,
        arcCenters: [],
        seqIndex,
      });
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      counts.clearRect += 1;
      commands.push({
        op: 'clearRect',
        detail: `${Math.round((tx + x) * 100)},${Math.round((ty + y) * 100)},${Math.round(w * 100)},${Math.round(h * 100)}`,
      });
    },
    drawImage(_img: unknown, x: number, y: number, w?: number, h?: number): void {
      counts.drawImage += 1;
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      const seqIndex = commands.length;
      commands.push({
        op: 'drawImage',
        detail:
          w !== undefined && h !== undefined
            ? `${Math.round(wx * 100)},${Math.round(wy * 100)},${Math.round(w * sx * 100)},${Math.round(h * sy * 100)}`
            : `${Math.round(wx * 100)},${Math.round(wy * 100)}`,
        alpha: globalAlpha,
      });
      if (w !== undefined && h !== undefined) {
        paints.push({
          op: 'drawImage',
          style: 'image',
          alpha: globalAlpha,
          lineWidth,
          lineCap,
          lineJoin,
          minX: wx,
          maxX: wx + w * sx,
          minY: wy,
          maxY: wy + h * sy,
          exactMinX: wx,
          exactMaxX: wx + w * sx,
          exactMinY: wy,
          exactMaxY: wy + h * sy,
          arcCenters: [],
          seqIndex,
        });
      }
    },
    setLineDash(): void {},
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      const stops: string[] = [];
      const grad = {
        __gradKey: `L(${Math.round(x0 * 10)},${Math.round(y0 * 10)},${Math.round(x1 * 10)},${Math.round(y1 * 10)})`,
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset}:${color}`);
          grad.__gradKey = `L(${Math.round(x0 * 10)},${Math.round(y0 * 10)},${Math.round(x1 * 10)},${Math.round(y1 * 10)}:${stops.join(',')})`;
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
      if (!Number.isFinite(r0) || !Number.isFinite(r1) || r0 < 0 || r1 < 0) {
        throw new RangeError(`Canvas radial gradient radii must be finite and >= 0, got (${r0}, ${r1})`);
      }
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
    commands,
    paints,
    styles,
    counts,
    getSaveDepth: () => saveDepth,
    reset: () => {
      commands.length = 0;
      paints.length = 0;
      styles.length = 0;
      counts.stroke = 0;
      counts.fill = 0;
      counts.fillRect = 0;
      counts.strokeRect = 0;
      counts.clearRect = 0;
      counts.clip = 0;
      counts.drawImage = 0;
      resetPath();
    },
  };
}

interface FakeCanvasElement {
  width: number;
  height: number;
  readonly ctxHandle: SpyCtxHandle;
  getContext(kind: string): CanvasRenderingContext2D | null;
}

interface InstalledSpyDom {
  readonly createdCanvases: FakeCanvasElement[];
  readonly findStaticDungeonCanvas: (vpW?: number, vpH?: number) => FakeCanvasElement | undefined;
  readonly restore: () => void;
}

function installSpyDom(): InstalledSpyDom {
  const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const createdCanvases: FakeCanvasElement[] = [];

  const fakeDocument = {
    createElement(tag: string): unknown {
      if (tag.toLowerCase() === 'canvas') {
        const ctxHandle = createGeometrySpyCtx();
        const canvas: FakeCanvasElement = {
          width: 0,
          height: 0,
          ctxHandle,
          getContext(kind: string): CanvasRenderingContext2D | null {
            return kind === '2d' ? ctxHandle.ctx : null;
          },
        };
        createdCanvases.push(canvas);
        return canvas;
      }
      return {};
    },
  };

  Object.defineProperty(globalThis, 'document', {
    value: fakeDocument,
    configurable: true,
    writable: true,
  });

  return {
    createdCanvases,
    findStaticDungeonCanvas: (vpW = VIEWPORT.width, vpH = VIEWPORT.height) =>
      createdCanvases.find((c) => c.width > vpW && c.height > vpH),
    restore: () => {
      if (prevDocDesc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDocDesc);
      }
    },
  };
}

// =============================================================================
// Helpers
// =============================================================================

function extractUniqueRgbaStrings(styles: readonly string[]): string[] {
  const unique = new Set<string>();
  const re = /rgba\([^)]+\)/g;
  for (const style of styles) {
    const matches = style.match(re);
    if (matches !== null) {
      for (const m of matches) {
        unique.add(m);
      }
    }
  }
  return Array.from(unique).sort();
}

function buildDungeonView(
  width: number,
  height: number,
  floor: FloorNumber,
  playerX: number,
  playerY: number,
  overrideCell: (x: number, y: number) => Partial<DungeonRenderCell> | undefined,
): DungeonRenderView {
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const base: DungeonRenderCell = {
        x,
        y,
        walkable: !isBorder,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      };
      const ov = overrideCell(x, y);
      cells.push(ov !== undefined ? { ...base, ...ov } : base);
    }
  }
  return { floor, width, height, playerX, playerY, cells };
}

/**
 * Extracts the clip-delimited draw command block for a single tile `(px, py, tileSize)`
 * from a recorded static offscreen canvas op log.
 */
function extractTileClipBlock(
  commands: readonly RecordedCommand[],
  px: number,
  py: number,
  tileSize: number,
): string[] {
  // Match drawDungeonTile's clip block for (px, py, tileSize), skipping tryIncrementalStaticPatch's outer
  // dirty-region wrapper (which immediately follows clip with clearRect).
  const targetRect = `${Math.round(px * 100)},${Math.round(py * 100)},${Math.round(tileSize * 100)},${Math.round(tileSize * 100)}`;
  const blocks: string[][] = [];
  for (let i = 0; i < commands.length; i += 1) {
    const cmd = commands[i];
    const next1 = commands[i + 1];
    const next2 = commands[i + 2];
    const next3 = commands[i + 3];
    const next4 = commands[i + 4];
    if (
      cmd !== undefined &&
      cmd.op === 'save' &&
      next1 !== undefined &&
      next1.op === 'beginPath' &&
      next2 !== undefined &&
      next2.op === 'rect' &&
      next2.detail === targetRect &&
      next3 !== undefined &&
      next3.op === 'clip' &&
      next4?.op !== 'clearRect'
    ) {
      const out: string[] = [];
      let depth = 1;
      let j = i + 4;
      while (j < commands.length && depth > 0) {
        const cur = commands[j];
        if (cur === undefined) break;
        if (cur.op === 'save') depth += 1;
        else if (cur.op === 'restore') depth -= 1;
        if (depth > 0) {
          out.push(
            `${cur.op}:${cur.detail}:${cur.style ?? ''}:${cur.alpha ?? ''}:${cur.lineWidth ?? ''}:${cur.lineCap ?? ''}:${cur.lineJoin ?? ''}`,
          );
        }
        j += 1;
      }
      blocks.push(out);
    }
  }
  const combined: string[] = [];
  for (const blk of blocks) {
    for (const op of blk) {
      combined.push(op);
    }
  }
  return combined;
}

function compositeHexOverHex(fgHex: string, alpha: number, bgHex: string): string {
  const fg = hexToRgb(fgHex);
  const bg = hexToRgb(bgHex);
  const r = Math.round(fg.r * alpha + bg.r * (1 - alpha));
  const g = Math.round(fg.g * alpha + bg.g * (1 - alpha));
  const b = Math.round(fg.b * alpha + bg.b * (1 - alpha));
  const toHex = (n: number): string => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

type MachadoMatrix = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

const MACHADO_PROTAN: MachadoMatrix = [
  [0.152286, 1.052583, -0.204868],
  [0.114503, 0.786281, 0.099216],
  [-0.003882, -0.048116, 1.051998],
];

const MACHADO_DEUTAN: MachadoMatrix = [
  [0.367322, 0.860646, -0.227968],
  [0.280085, 0.672501, 0.047413],
  [-0.01182, 0.04294, 0.968881],
];

const MACHADO_TRITAN: MachadoMatrix = [
  [1.255528, -0.076749, -0.178779],
  [-0.078411, 0.930809, 0.147602],
  [0.004733, 0.691367, 0.3039],
];

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgbLuminance(r: number, g: number, b: number): number {
  return 0.2126 * channelToLinear(r) + 0.7152 * channelToLinear(g) + 0.0722 * channelToLinear(b);
}

function simulatedLuminanceRgb(r: number, g: number, b: number, m: MachadoMatrix): number {
  const lr = channelToLinear(r);
  const lg = channelToLinear(g);
  const lb = channelToLinear(b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function blendRgbOverRgb(
  fg: { readonly r: number; readonly g: number; readonly b: number },
  alpha: number,
  bg: { readonly r: number; readonly g: number; readonly b: number },
): { readonly r: number; readonly g: number; readonly b: number } {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function lumContrastRatio(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * Finds a wall grid coordinate on `floor` where `marker: 'none'` draws decorative wall-cap relief
 * (detected by the characteristic `lineCap === 'square'` relief strokes inside the coping cap).
 */
function findReliefBearingWallCoord(
  floor: FloorNumber,
  minX = 0,
  minY = 0,
  maxX = 15,
  maxY = 15,
  exclude?: { readonly x: number; readonly y: number },
): { readonly gridX: number; readonly gridY: number } {
  for (let gx = minX; gx <= maxX; gx += 1) {
    for (let gy = minY; gy <= maxY; gy += 1) {
      if (exclude !== undefined && gx === exclude.x && gy === exclude.y) {
        continue;
      }
      const spy = createGeometrySpyCtx();
      drawDungeonTile(
        spy.ctx,
        {
          floor,
          gridX: gx,
          gridY: gy,
          walkable: false,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
        },
        0,
        0,
        48,
        0,
      );
      const hasSquareRelief = spy.paints.some(
        (p) => p.op === 'stroke' && p.lineCap === 'square' && p.maxY < 48 * 0.68,
      );
      if (hasSquareRelief) {
        return { gridX: gx, gridY: gy };
      }
    }
  }
  throw new Error(`Could not find a wall-cap relief coordinate on floor ${floor}`);
}

/**
 * Finds the filled circular ember core paint indices belonging specifically to `drawLanternSconce`
 * (excludes stroked/polygonal room emblems such as `'exit'`/`'vault'`/`'boss'` that also use amber tones).
 */
function findSconcePaintIndices(paints: readonly PaintBounds[], floor: FloorNumber): number[] {
  const p = FLOOR_THEMES[floor].palette;
  const indices: number[] = [];
  for (let i = 0; i < paints.length; i += 1) {
    const paint = paints[i];
    if (paint === undefined) continue;
    if (
      paint.op === 'fill' &&
      paint.arcCenters.length > 0 &&
      (paint.style === p.lanternCorePrimary ||
        paint.style === p.lanternCoreBright ||
        paint.style === p.lanternCoreMuted)
    ) {
      indices.push(i);
    }
  }
  return indices;
}

function findSecretEmblemPaintIndices(paints: readonly PaintBounds[]): number[] {
  const indices: number[] = [];
  for (let i = 0; i < paints.length; i += 1) {
    const paint = paints[i];
    if (paint === undefined) continue;
    if (paint.style === PALETTE.jadeBright) {
      indices.push(i);
    }
  }
  return indices;
}

// =============================================================================
// Test Suite
// =============================================================================

let activeDom: InstalledSpyDom | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

describe('Track V2: Wall-mounted secret cracked wall seal rendering & StaticDungeonCache parity', () => {
  it('bounds wall-seal geometry strictly inside [x, x+size] x [y, y+0.55*size] across Floors 1-5 and sizes 24, 32, 48, 64 (clearing 0.56 sconce & 0.68 overhang cliff) while suppressing wall-cap relief', () => {
    const tileSizes = [24, 32, 48, 64] as const;
    const ox = 16;
    const oy = 20;

    for (const floor of ALL_FLOORS) {
      const reliefCoord = findReliefBearingWallCoord(floor);
      const theme = FLOOR_THEMES[floor];

      for (const size of tileSizes) {
        const plainSpy = createGeometrySpyCtx();
        const secretSpy = createGeometrySpyCtx();

        const baseInput: TileRenderInput = {
          floor,
          gridX: reliefCoord.gridX,
          gridY: reliefCoord.gridY,
          walkable: false,
          fog: 'visible',
          marker: 'none',
          hasLantern: true,
        };
        const secretInput: TileRenderInput = {
          ...baseInput,
          marker: 'secret',
        };

        drawDungeonTile(plainSpy.ctx, baseInput, ox, oy, size, 0.25);
        drawDungeonTile(secretSpy.ctx, secretInput, ox, oy, size, 0.25);

        expect(plainSpy.getSaveDepth()).toBe(0);
        expect(secretSpy.getSaveDepth()).toBe(0);

        // 1. Wall-cap relief (drawn with lineCap === 'square' inside the raised cap) MUST be suppressed on marked wall
        const plainReliefCount = plainSpy.paints.filter(
          (p) => p.op === 'stroke' && p.lineCap === 'square' && p.maxY < oy + size * 0.68,
        ).length;
        const secretReliefCount = secretSpy.paints.filter(
          (p) => p.op === 'stroke' && p.lineCap === 'square' && p.maxY < oy + size * 0.68,
        ).length;
        expect(plainReliefCount, `${floor}F plain wall must have cap relief`).toBeGreaterThan(0);
        expect(secretReliefCount, `${floor}F marked wall must suppress cap relief`).toBe(0);

        // 2. Locate sconce core paints and ensure the wall seal paints draw strictly AFTER the sconce
        const sconceIdxList = findSconcePaintIndices(secretSpy.paints, floor);
        expect(sconceIdxList.length, `${floor}F size=${size}: sconce must render`).toBeGreaterThanOrEqual(2);
        const lastSconceIdx = sconceIdxList[sconceIdxList.length - 1];
        expect(lastSconceIdx).toBeDefined();
        if (lastSconceIdx === undefined) {
          throw new Error('Missing sconce paint index');
        }

        // All paints after the wall sconce belong strictly to drawWallRoomSeal
        const wallSealPaints = secretSpy.paints.slice(lastSconceIdx + 1);
        expect(
          wallSealPaints.length,
          `${floor}F size=${size}: wall seal must draw after sconce`,
        ).toBeGreaterThanOrEqual(7);

        // Must contain both the recessed bezel circle (centered around y = oy + 0.30*size) and jadeBright 'secret' emblem
        const emblemPaints = findSecretEmblemPaintIndices(wallSealPaints);
        expect(emblemPaints.length, `${floor}F size=${size}: secret emblem must render in wall seal`).toBeGreaterThanOrEqual(2);

        // Must contain widened radial masonry fracture fissures in theme.palette.crackInk + luminous jade glint
        const expectedCrackStyle = withAlpha(theme.palette.crackInk, 0.94);
        const fissurePaints = wallSealPaints.filter(
          (p) => p.op === 'stroke' && p.style === expectedCrackStyle,
        );
        expect(fissurePaints.length, `${floor}F size=${size}: secret wall must carve radial fissures`).toBeGreaterThanOrEqual(1);

        // 3. EVERY single wall-seal paint (including miter/cap stroke bounds) MUST stay strictly inside
        //    [ox, ox + size] x [oy, oy + 0.55 * size] — clearing both y = 0.56*size sconce AND y = 0.68*size cliff.
        const yCeiling = oy + size * 0.55;
        for (const paint of wallSealPaints) {
          expect(
            paint.exactMinX,
            `${floor}F size=${size} ${paint.op} (${paint.style}) exactMinX >= ox`,
          ).toBeGreaterThanOrEqual(ox);
          expect(
            paint.exactMaxX,
            `${floor}F size=${size} ${paint.op} (${paint.style}) exactMaxX <= ox+size`,
          ).toBeLessThanOrEqual(ox + size);
          expect(
            paint.exactMinY,
            `${floor}F size=${size} ${paint.op} (${paint.style}) exactMinY >= oy`,
          ).toBeGreaterThanOrEqual(oy);
          expect(
            paint.exactMaxY,
            `${floor}F size=${size} ${paint.op} (${paint.style}) exactMaxY (${paint.exactMaxY.toFixed(2)}) < ${yCeiling.toFixed(2)} (0.55*size)`,
          ).toBeLessThan(yCeiling);
        }

        // Verify the recessed bezel arc center sits in the raised wall cap (~0.30*size), NOT floor center (0.50*size)
        const bezelArc = wallSealPaints.flatMap((p) => p.arcCenters).find((a) => a.r >= size * 0.18);
        expect(bezelArc, `${floor}F size=${size}: compact wall bezel arc expected`).toBeDefined();
        if (bezelArc !== undefined) {
          expect(bezelArc.x).toBeCloseTo(ox + size * 0.5, 2);
          expect(bezelArc.y).toBeCloseTo(oy + size * 0.3, 2);
          expect(bezelArc.r).toBeCloseTo(size * 0.21, 2);
        }

        // 4. Also verify hasLantern: false (visible & explored) stays strictly above 0.55*size & suppresses relief
        for (const noLanternFog of ['visible', 'explored'] as const) {
          const noLanternSpy = createGeometrySpyCtx();
          drawDungeonTile(
            noLanternSpy.ctx,
            {
              floor,
              gridX: reliefCoord.gridX,
              gridY: reliefCoord.gridY,
              walkable: false,
              fog: noLanternFog,
              marker: 'secret',
              hasLantern: false,
            },
            ox,
            oy,
            size,
            0.25,
          );
          expect(noLanternSpy.getSaveDepth()).toBe(0);
          const noLanternRelief = noLanternSpy.paints.filter(
            (p) => p.op === 'stroke' && p.lineCap === 'square' && p.maxY < oy + size * 0.68,
          ).length;
          expect(noLanternRelief, `${floor}F ${noLanternFog} no-lantern secret wall must suppress relief`).toBe(0);
          const noLanternEmblems = findSecretEmblemPaintIndices(noLanternSpy.paints);
          expect(noLanternEmblems.length).toBeGreaterThanOrEqual(2);
          for (const idx of noLanternEmblems) {
            const p = noLanternSpy.paints[idx];
            expect(p).toBeDefined();
            if (p !== undefined) {
              expect(p.exactMinY).toBeGreaterThanOrEqual(oy);
              expect(p.exactMaxY).toBeLessThan(yCeiling);
              expect(p.alpha).toBeCloseTo(noLanternFog === 'explored' ? 0.78 : 1, 4);
            }
          }
        }
      }
    }
  });

  it('renders every other known RoomMarker on non-walkable walls cleanly inside [x, x+size] x [y, y+0.55*size] with strictly positive sconce miter-peak clearance across full pulse sweep and zero tiny-size radius inversion', () => {
    const pulseTimes = [0, 0.25, 0.5, 0.75, 1.0, 1.35, 1.7, 2.05, 2.4, 2.75] as const;
    for (const size of [20, 24, 32, 48, 64] as const) {
      // Measure actual sconce eaves peak (including miter join spike) on Floor 3 at this tile size
      const sconceRefSpy = createGeometrySpyCtx();
      drawDungeonTile(
        sconceRefSpy.ctx,
        { floor: 3, gridX: 2, gridY: 3, walkable: false, fog: 'visible', marker: 'none', hasLantern: true },
        0,
        0,
        size,
        0,
      );
      const eavesStyle = withAlpha(FLOOR_THEMES[3].palette.wallTrimStrong, 0.78);
      const eavesPaint = sconceRefSpy.paints.find((p) => p.op === 'stroke' && p.style === eavesStyle);
      expect(eavesPaint, `size=${size}: sconce eaves stroke must be recorded`).toBeDefined();
      const sconceEavesTop = eavesPaint !== undefined ? eavesPaint.exactMinY : size * 0.54;

      for (const marker of ALL_ACTIVE_MARKERS) {
        const timesToTest: readonly number[] =
          marker === 'exit' || marker === 'boss' ? pulseTimes : [0.7];
        for (const t of timesToTest) {
          const spy = createGeometrySpyCtx();
          drawDungeonTile(
            spy.ctx,
            {
              floor: 3,
              gridX: 2,
              gridY: 3,
              walkable: false,
              fog: 'visible',
              marker,
              hasLantern: true,
            },
            0,
            0,
            size,
            t,
          );
          expect(spy.getSaveDepth()).toBe(0);

          const sconceIndices = findSconcePaintIndices(spy.paints, 3);
          const lastSconceIdx = sconceIndices[sconceIndices.length - 1];
          expect(lastSconceIdx).toBeDefined();
          if (lastSconceIdx === undefined) {
            throw new Error(`Missing sconce paint for marker=${marker}`);
          }

          const sealPaints = spy.paints.slice(lastSconceIdx + 1);
          expect(sealPaints.length, `marker=${marker} size=${size} must draw wall seal after sconce`).toBeGreaterThan(3);

          for (const paint of sealPaints) {
            expect(paint.exactMinX, `${marker} size=${size} t=${t} minX`).toBeGreaterThanOrEqual(0);
            expect(paint.exactMaxX, `${marker} size=${size} t=${t} maxX`).toBeLessThanOrEqual(size);
            expect(paint.exactMinY, `${marker} size=${size} t=${t} minY`).toBeGreaterThanOrEqual(0);
            expect(
              paint.exactMaxY,
              `${marker} size=${size} t=${t} ${paint.op} (${paint.style}) maxY=${paint.exactMaxY.toFixed(2)} must stay < ${(size * 0.55).toFixed(2)}`,
            ).toBeLessThan(size * 0.55);
            expect(
              paint.exactMaxY,
              `${marker} size=${size} t=${t} ${paint.op} (${paint.style}) maxY=${paint.exactMaxY.toFixed(2)} must clear sconce eaves miter peak ${sconceEavesTop.toFixed(2)}`,
            ).toBeLessThan(sconceEavesTop);
          }
        }
      }
    }

    // Tiny tile sizes (1..5px) must never invert inner bevel or aura arc radii larger than outer bezel r = 0.21*size
    for (const tinySize of [1, 2, 3, 4, 5] as const) {
      const outerR = tinySize * 0.21;
      for (const marker of ['secret', 'exit', 'boss'] as const) {
        const tinySpy = createGeometrySpyCtx();
        drawDungeonTile(
          tinySpy.ctx,
          { floor: 1, gridX: 1, gridY: 1, walkable: false, fog: 'visible', marker, hasLantern: false },
          0,
          0,
          tinySize,
          0.5,
        );
        expect(tinySpy.getSaveDepth()).toBe(0);
        for (const p of tinySpy.paints) {
          for (const arc of p.arcCenters) {
            expect(
              arc.r,
              `tiny size=${tinySize} marker=${marker} arc r=${arc.r.toFixed(2)} must not bloat past outer wall-seal cap`,
            ).toBeLessThanOrEqual(tinySize * 0.235 + 1e-6);
          }
        }
        // Specifically verify inner bevel circle is skipped when r - 0.85*scale <= 0.5
        const innerBevelStyle = withAlpha(FLOOR_THEMES[1].palette.wallTrimSubtle, 0.48);
        const innerBevelArc = tinySpy.paints
          .filter((p) => p.op === 'stroke' && p.style === innerBevelStyle)
          .flatMap((p) => p.arcCenters);
        for (const arc of innerBevelArc) {
          expect(arc.r).toBeLessThan(outerR);
        }
      }
    }
  });

  it('maintains WCAG AA (>= 4.5:1) contrast for the secret wall emblem over the recessed dark backing on all 5 floors in both visible and explored fog', () => {
    for (const floor of ALL_FLOORS) {
      const p = FLOOR_THEMES[floor].palette;
      const recessedBackingHex = compositeHexOverHex(p.abyssBg, 0.56, p.wallCap);
      const visCr = contrastRatio(PALETTE.jadeBright, recessedBackingHex);
      expect(visCr, `${floor}F visible secret emblem contrast on wall-seal backing CR=${visCr.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);

      const exploredWallCap = compositeHexOverHex(p.abyssBg, EXPLORED_WALL_FOG_ALPHA, p.wallCap);
      const exploredBacking = compositeHexOverHex(p.abyssBg, 0.78 * 0.56, exploredWallCap);
      const exploredEmblem = compositeHexOverHex(PALETTE.jadeBright, 0.78, exploredBacking);
      const expCr = contrastRatio(exploredEmblem, exploredBacking);
      expect(expCr, `${floor}F explored secret emblem contrast on dimmed wall-seal backing CR=${expCr.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('enforces consistent seal-over-sconce Z-order across both visible and explored fog states in drawDungeonTile AND drawDungeonViewport', () => {
    for (const floor of ALL_FLOORS) {
      const theme = FLOOR_THEMES[floor];

      // 1. Standalone drawDungeonTile: visible vs explored
      for (const fog of ['visible', 'explored'] as const) {
        const spy = createGeometrySpyCtx();
        drawDungeonTile(
          spy.ctx,
          {
            floor,
            gridX: 4,
            gridY: 2,
            walkable: false,
            fog,
            marker: 'secret',
            hasLantern: true,
          },
          0,
          0,
          48,
          0.4,
        );
        expect(spy.getSaveDepth()).toBe(0);

        const sconceIndices = findSconcePaintIndices(spy.paints, floor);
        const emblemIndices = findSecretEmblemPaintIndices(spy.paints);
        expect(sconceIndices.length).toBeGreaterThanOrEqual(2);
        expect(emblemIndices.length).toBeGreaterThanOrEqual(2);

        const lastSconceIdx = sconceIndices[sconceIndices.length - 1];
        const firstEmblemIdx = emblemIndices[0];
        expect(lastSconceIdx).toBeDefined();
        expect(firstEmblemIdx).toBeDefined();
        if (lastSconceIdx !== undefined && firstEmblemIdx !== undefined) {
          expect(
            firstEmblemIdx,
            `${floor}F ${fog}: wall secret seal must render strictly AFTER wall sconce`,
          ).toBeGreaterThan(lastSconceIdx);
        }

        // Check fog veil ordering and 0.78 alpha on explored vs 1.0 on visible
        const veilStyle = withAlpha(theme.palette.abyssBg, EXPLORED_WALL_FOG_ALPHA);
        const veilIdx = spy.paints.findIndex((p) => p.op === 'fillRect' && p.style === veilStyle);
        const firstEmblemPaint = firstEmblemIdx !== undefined ? spy.paints[firstEmblemIdx] : undefined;
        expect(firstEmblemPaint).toBeDefined();
        if (fog === 'explored') {
          expect(veilIdx).toBeGreaterThan(lastSconceIdx ?? -1);
          expect(firstEmblemIdx).toBeGreaterThan(veilIdx);
          if (firstEmblemPaint !== undefined) {
            expect(firstEmblemPaint.alpha).toBeCloseTo(0.78, 4);
          }
        } else {
          expect(veilIdx).toBe(-1);
          if (firstEmblemPaint !== undefined) {
            expect(firstEmblemPaint.alpha).toBeCloseTo(1, 4);
          }
        }
      }

      // 2. drawDungeonViewport (headless direct path without DOM): visible & explored cracked wall with hasLantern: true
      const vpSpy = createGeometrySpyCtx();
      const vpView = buildDungeonView(9, 7, floor, 4, 3, (x, y) => {
        if (x === 4 && y === 1) {
          return { walkable: false, fog: 'visible', marker: 'secret', hasLantern: true };
        }
        if (x === 5 && y === 1) {
          return { walkable: false, fog: 'explored', marker: 'secret', hasLantern: true };
        }
        return undefined;
      });
      drawDungeonViewport(vpSpy.ctx, vpView, VIEWPORT.width, VIEWPORT.height, 0.4, { skipPlayerToken: true });
      expect(vpSpy.getSaveDepth()).toBe(0);

      // Visible wall tile (4,1) is drawn dynamically in Pass 2b: its sconce must precede its secret emblem
      // and its secret emblem must NOT be double-composited (appears once in Pass 2b, not twice)
      const tileSize = Math.max(
        48,
        Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / 9, (VIEWPORT.height * 0.76) / 7))),
      );
      const originX = Math.round(VIEWPORT.width * 0.5 - 4.5 * tileSize);
      const originY = Math.round(VIEWPORT.height * 0.5 - 3.5 * tileSize);
      const visWallX = originX + 4 * tileSize;
      const visWallY = originY + 1 * tileSize;

      const visWallPaints = vpSpy.paints.filter(
        (p) =>
          p.minX >= visWallX - 1 &&
          p.maxX <= visWallX + tileSize + 1 &&
          p.minY >= visWallY - 1 &&
          p.maxY <= visWallY + tileSize + 1,
      );
      const visSconceIdx = findSconcePaintIndices(visWallPaints, floor);
      const visEmblemIdx = findSecretEmblemPaintIndices(visWallPaints);
      expect(visSconceIdx.length).toBeGreaterThanOrEqual(2);
      // Secret emblem draws exactly 2 jadeBright ops (archway stroke + diamond fill) — zero double-compositing
      expect(visEmblemIdx.length, `${floor}F visible wall secret emblem must not double-composite`).toBe(2);
      const lastVisSconce = visSconceIdx[visSconceIdx.length - 1];
      const firstVisEmblem = visEmblemIdx[0];
      expect(lastVisSconce).toBeDefined();
      expect(firstVisEmblem).toBeDefined();
      if (lastVisSconce !== undefined && firstVisEmblem !== undefined) {
        expect(
          firstVisEmblem,
          `${floor}F drawDungeonViewport visible wall: secret seal must draw strictly AFTER wall sconce`,
        ).toBeGreaterThan(lastVisSconce);
      }

      // Explored wall tile (5,1) is baked in Pass 1: sconce -> EXPLORED_WALL_FOG_ALPHA abyssBg veil -> 0.78-alpha wall secret seal
      const expWallX = originX + 5 * tileSize;
      const expWallY = originY + 1 * tileSize;
      const expWallPaints = vpSpy.paints.filter(
        (p) =>
          p.minX >= expWallX - 1 &&
          p.maxX <= expWallX + tileSize + 1 &&
          p.minY >= expWallY - 1 &&
          p.maxY <= expWallY + tileSize + 1,
      );
      const expSconceIdx = findSconcePaintIndices(expWallPaints, floor);
      const expEmblemIdx = findSecretEmblemPaintIndices(expWallPaints);
      const expVeilStyle = withAlpha(theme.palette.abyssBg, EXPLORED_WALL_FOG_ALPHA);
      const expVeilIdx = expWallPaints.findIndex((p) => p.op === 'fillRect' && p.style === expVeilStyle);
      expect(expSconceIdx.length, `${floor}F viewport explored wall: sconce must render`).toBeGreaterThanOrEqual(2);
      expect(expEmblemIdx.length, `${floor}F viewport explored wall: secret emblem must not double-composite`).toBe(2);
      const lastExpSconce = expSconceIdx[expSconceIdx.length - 1];
      const firstExpEmblem = expEmblemIdx[0];
      expect(lastExpSconce).toBeDefined();
      expect(firstExpEmblem).toBeDefined();
      if (lastExpSconce !== undefined && firstExpEmblem !== undefined) {
        expect(expVeilIdx, `${floor}F viewport explored wall: veil after sconce`).toBeGreaterThan(lastExpSconce);
        expect(firstExpEmblem, `${floor}F viewport explored wall: secret seal after veil`).toBeGreaterThan(expVeilIdx);
        const firstExpEmblemPaint = expWallPaints[firstExpEmblem];
        expect(firstExpEmblemPaint).toBeDefined();
        if (firstExpEmblemPaint !== undefined) {
          expect(firstExpEmblemPaint.alpha).toBeCloseTo(0.78, 4);
          expect(firstExpEmblemPaint.exactMaxY).toBeLessThan(expWallY + tileSize * 0.55);
        }
      }
    }
  });

  it('preserves 100% unchanged walkable floor room seal behavior (cy = 0.50*size, ringR = 0.34*size, visible sconce over floor seal) and normal unmarked wall rendering', () => {
    // Walkable secret tile still uses drawFloorRoomSeal centered at (0.50, 0.50) with ringR = 0.34*size
    const floorSpy = createGeometrySpyCtx();
    drawDungeonTile(
      floorSpy.ctx,
      {
        floor: 1,
        gridX: 3,
        gridY: 3,
        walkable: true,
        fog: 'visible',
        marker: 'secret',
        hasLantern: true,
      },
      0,
      0,
      48,
      0.5,
    );
    expect(floorSpy.getSaveDepth()).toBe(0);

    const floorRingArc = floorSpy.paints
      .flatMap((p) => p.arcCenters)
      .find((a) => Math.abs(a.r - 48 * 0.34) < 0.05);
    expect(floorRingArc, 'walkable floor seal must keep ringR = 0.34*size').toBeDefined();
    if (floorRingArc !== undefined) {
      expect(floorRingArc.x).toBeCloseTo(24, 2);
      expect(floorRingArc.y).toBeCloseTo(24, 2);
    }

    // On walkable visible tile, sconce STILL draws after floor seal (existing contract)
    const floorSconce = findSconcePaintIndices(floorSpy.paints, 1);
    const floorEmblem = findSecretEmblemPaintIndices(floorSpy.paints);
    const firstFloorSconce = floorSconce[0];
    const lastFloorEmblem = floorEmblem[floorEmblem.length - 1];
    expect(firstFloorSconce).toBeDefined();
    expect(lastFloorEmblem).toBeDefined();
    if (firstFloorSconce !== undefined && lastFloorEmblem !== undefined) {
      expect(firstFloorSconce).toBeGreaterThan(lastFloorEmblem);
    }

    // Normal unmarked walls (marker: 'none') across Floors 1-5 retain decorative cap relief & zero secret seal
    for (const floor of ALL_FLOORS) {
      const reliefCoord = findReliefBearingWallCoord(floor);
      for (const fog of ['visible', 'explored'] as const) {
        const normalWallSpy = createGeometrySpyCtx();
        drawDungeonTile(
          normalWallSpy.ctx,
          {
            floor,
            gridX: reliefCoord.gridX,
            gridY: reliefCoord.gridY,
            walkable: false,
            fog,
            marker: 'none',
            hasLantern: false,
          },
          0,
          0,
          48,
          0.3,
        );
        expect(normalWallSpy.getSaveDepth()).toBe(0);
        const capReliefCount = normalWallSpy.paints.filter(
          (p) => p.op === 'stroke' && p.lineCap === 'square' && p.maxY < 48 * 0.68,
        ).length;
        expect(capReliefCount, `${floor}F ${fog} marker='none' wall must keep decorative cap relief`).toBeGreaterThan(0);
        expect(findSecretEmblemPaintIndices(normalWallSpy.paints).length).toBe(0);
      }
    }

    // Hidden cracked wall must NEVER leak marker or relief info
    for (const floor of ALL_FLOORS) {
      const hiddenPlain = createGeometrySpyCtx();
      const hiddenSecret = createGeometrySpyCtx();
      drawDungeonTile(
        hiddenPlain.ctx,
        { floor, gridX: 2, gridY: 2, walkable: false, fog: 'hidden', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0.3,
      );
      drawDungeonTile(
        hiddenSecret.ctx,
        { floor, gridX: 2, gridY: 2, walkable: false, fog: 'hidden', marker: 'secret', hasLantern: true },
        0,
        0,
        48,
        0.3,
      );
      expect(hiddenSecret.commands, `${floor}F hidden cracked wall must not leak`).toEqual(hiddenPlain.commands);
    }
  });

  it('matches cold full redraw bit-for-bit across StaticDungeonCache transitions (hidden->visible discovery, visible->explored, secret->none reveal to floor, wall marker/lantern toggles) and never leaks hidden walls', () => {
    const w = 14;
    const h = 10;
    const rawTileSize = Math.floor(
      Math.min((VIEWPORT.width * 0.72) / w, (VIEWPORT.height * 0.76) / h),
    );
    const tileSize = Math.max(48, Math.min(64, rawTileSize));
    const pad = tileSize * 2;
    const baseOriginX = Math.round(VIEWPORT.width * 0.5 - 7.5 * tileSize);
    const baseOriginY = Math.round(VIEWPORT.height * 0.5 - 5.5 * tileSize);
    const drawOriginX = baseOriginX + pad;
    const drawOriginY = baseOriginY + pad;

    const wallX = 5;
    const wallY = 3;

    interface TransitionCase {
      readonly label: string;
      readonly floor: FloorNumber;
      readonly before: Partial<DungeonRenderCell>;
      readonly after: Partial<DungeonRenderCell>;
      readonly expectPatch: boolean;
      readonly expectSquareReliefAfter?: boolean;
    }

    const relief1F = findReliefBearingWallCoord(1, 1, 1, w - 2, h - 2, { x: 7, y: 5 });
    const relief3F = findReliefBearingWallCoord(3, 1, 1, w - 2, h - 2, { x: 7, y: 5 });
    const cases: readonly (TransitionCase & {
      readonly coordX?: number;
      readonly coordY?: number;
    })[] = [
      {
        label: '1F hidden->visible cracked wall discovery (no lantern)',
        floor: 1,
        before: { walkable: false, fog: 'hidden', marker: 'secret', hasLantern: false },
        after: { walkable: false, fog: 'visible', marker: 'secret', hasLantern: false },
        expectPatch: true,
      },
      {
        label: '2F hidden->visible cracked wall discovery (with lantern)',
        floor: 2,
        before: { walkable: false, fog: 'hidden', marker: 'secret', hasLantern: true },
        after: { walkable: false, fog: 'visible', marker: 'secret', hasLantern: true },
        expectPatch: true,
      },
      {
        label: '3F visible->explored cracked wall (with lantern)',
        floor: 3,
        before: { walkable: false, fog: 'visible', marker: 'secret', hasLantern: true },
        after: { walkable: false, fog: 'explored', marker: 'secret', hasLantern: true },
        expectPatch: true,
      },
      {
        label: '4F secret wall reveal: (walkable:false, marker:secret) -> (walkable:true, marker:none)',
        floor: 4,
        before: { walkable: false, fog: 'visible', marker: 'secret', hasLantern: false },
        after: { walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        expectPatch: true,
      },
      {
        label: '5F secret lantern wall reveal: (walkable:false, marker:secret, lantern) -> (walkable:true, marker:none)',
        floor: 5,
        before: { walkable: false, fog: 'visible', marker: 'secret', hasLantern: true },
        after: { walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        expectPatch: true,
      },
      {
        label: '1F visible wall marker toggle none -> secret (suppresses wall-cap relief)',
        floor: 1,
        coordX: relief1F.gridX,
        coordY: relief1F.gridY,
        before: { walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        after: { walkable: false, fog: 'visible', marker: 'secret', hasLantern: false },
        expectPatch: true,
        expectSquareReliefAfter: false,
      },
      {
        label: '1F visible wall marker toggle secret -> none (restores wall-cap relief)',
        floor: 1,
        coordX: relief1F.gridX,
        coordY: relief1F.gridY,
        before: { walkable: false, fog: 'visible', marker: 'secret', hasLantern: false },
        after: { walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        expectPatch: true,
        expectSquareReliefAfter: true,
      },
      {
        label: '3F visible wall marker toggle none -> exit (Pass 1 relief suppression + Pass 2b handoff)',
        floor: 3,
        coordX: relief3F.gridX,
        coordY: relief3F.gridY,
        before: { walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        after: { walkable: false, fog: 'visible', marker: 'exit', hasLantern: false },
        expectPatch: true,
        expectSquareReliefAfter: false,
      },
      {
        label: '3F visible wall marker toggle boss -> none (Pass 2b removal + Pass 1 relief restoration)',
        floor: 3,
        coordX: relief3F.gridX,
        coordY: relief3F.gridY,
        before: { walkable: false, fog: 'visible', marker: 'boss', hasLantern: true },
        after: { walkable: false, fog: 'visible', marker: 'none', hasLantern: true },
        expectPatch: true,
        expectSquareReliefAfter: true,
      },
      {
        label: '2F visible cracked wall hasLantern toggle false -> true (static->dynamic wall seal handoff)',
        floor: 2,
        before: { walkable: false, fog: 'visible', marker: 'secret', hasLantern: false },
        after: { walkable: false, fog: 'visible', marker: 'secret', hasLantern: true },
        expectPatch: true,
      },
      {
        label: '3F visible cracked wall hasLantern toggle true -> false (dynamic->static wall seal handoff)',
        floor: 3,
        before: { walkable: false, fog: 'visible', marker: 'secret', hasLantern: true },
        after: { walkable: false, fog: 'visible', marker: 'secret', hasLantern: false },
        expectPatch: true,
      },
      {
        label: '5F hidden wall marker flip none -> secret (must NOT leak or repaint)',
        floor: 5,
        before: { walkable: false, fog: 'hidden', marker: 'none', hasLantern: false },
        after: { walkable: false, fog: 'hidden', marker: 'secret', hasLantern: false },
        expectPatch: false,
      },
    ];

    for (const tc of cases) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
        activeDom = null;
      }

      const cx = tc.coordX ?? wallX;
      const cy = tc.coordY ?? wallY;
      const cellPxX = drawOriginX + cx * tileSize;
      const cellPxY = drawOriginY + cy * tileSize;

      const v0 = buildDungeonView(w, h, tc.floor, 7, 5, (x, y) =>
        x === cx && y === cy ? tc.before : undefined,
      );
      const v1 = buildDungeonView(w, h, tc.floor, 7, 5, (x, y) =>
        x === cx && y === cy ? tc.after : undefined,
      );

      // 1. Incremental StaticDungeonCache path
      activeDom = installSpyDom();
      const incMain = createGeometrySpyCtx();
      drawDungeonViewport(incMain.ctx, v0, VIEWPORT.width, VIEWPORT.height, 0.1, { skipPlayerToken: true });
      const incStatic = activeDom.findStaticDungeonCanvas();
      expect(incStatic, `${tc.label}: static canvas must exist`).toBeDefined();
      if (incStatic === undefined) {
        throw new Error(`Missing static canvas for ${tc.label}`);
      }
      const coldStrokes = incStatic.ctxHandle.counts.stroke;

      incStatic.ctxHandle.reset();
      incMain.reset();
      drawDungeonViewport(incMain.ctx, v1, VIEWPORT.width, VIEWPORT.height, 0.25, { skipPlayerToken: true });
      expect(incMain.getSaveDepth(), `${tc.label}: main saveDepth`).toBe(0);
      expect(incStatic.ctxHandle.getSaveDepth(), `${tc.label}: static saveDepth`).toBe(0);

      if (!tc.expectPatch) {
        expect(incStatic.ctxHandle.counts.clearRect, `${tc.label}: hidden flip must not patch`).toBe(0);
        expect(incStatic.ctxHandle.counts.stroke, `${tc.label}: hidden flip must not stroke`).toBe(0);
        // Also confirm a cold render of v1 with a hidden secret wall leaks ZERO jadeBright or crackInk on static or main canvas
        disposeTileCaches();
        activeDom.restore();
        activeDom = installSpyDom();
        const hiddenColdMain = createGeometrySpyCtx();
        drawDungeonViewport(hiddenColdMain.ctx, v1, VIEWPORT.width, VIEWPORT.height, 0.25, { skipPlayerToken: true });
        const hiddenColdStatic = activeDom.findStaticDungeonCanvas();
        expect(hiddenColdStatic).toBeDefined();
        expect(findSecretEmblemPaintIndices(hiddenColdMain.paints).length, `${tc.label}: hidden wall leaks zero jadeBright on main`).toBe(0);
        if (hiddenColdStatic !== undefined) {
          expect(findSecretEmblemPaintIndices(hiddenColdStatic.ctxHandle.paints).length, `${tc.label}: hidden wall leaks zero jadeBright on static`).toBe(0);
        }
        continue;
      }

      // Must take incremental dirty-patch path
      expect(incStatic.ctxHandle.counts.clearRect, `${tc.label}: expected incremental clearRect`).toBe(1);
      expect(
        incStatic.ctxHandle.counts.stroke,
        `${tc.label}: incremental patch must redraw far fewer strokes than cold build`,
      ).toBeLessThan(coldStrokes * 0.45);

      const patchedTargetOps = extractTileClipBlock(
        incStatic.ctxHandle.commands,
        cellPxX,
        cellPxY,
        tileSize,
      );
      const incMainCommands = incMain.commands.slice();

      // 2. Cold full redraw reference for v1
      disposeTileCaches();
      activeDom.restore();
      activeDom = installSpyDom();
      const refMain = createGeometrySpyCtx();
      drawDungeonViewport(refMain.ctx, v1, VIEWPORT.width, VIEWPORT.height, 0.25, { skipPlayerToken: true });
      const refStatic = activeDom.findStaticDungeonCanvas();
      expect(refStatic, `${tc.label}: reference static canvas must exist`).toBeDefined();
      if (refStatic === undefined) {
        throw new Error(`Missing reference static canvas for ${tc.label}`);
      }
      const refTargetOps = extractTileClipBlock(
        refStatic.ctxHandle.commands,
        cellPxX,
        cellPxY,
        tileSize,
      );

      expect(
        patchedTargetOps.length,
        `${tc.label}: patchedTargetOps must capture a non-empty tile clip block`,
      ).toBeGreaterThan(0);
      expect(
        patchedTargetOps,
        `${tc.label}: incremental static tile ops must match cold full redraw bit-for-bit`,
      ).toEqual(refTargetOps);
      if (tc.expectSquareReliefAfter !== undefined) {
        const hasSquareCapReliefAfter = patchedTargetOps.some(
          (op) => op.startsWith('stroke:') && op.includes(':square:'),
        );
        expect(
          hasSquareCapReliefAfter,
          `${tc.label}: expected square wall-cap relief=${String(tc.expectSquareReliefAfter)}`,
        ).toBe(tc.expectSquareReliefAfter);
      }
      // When walkability or fog flipped, verify all 4 cardinal neighbors also match cold full redraw bit-for-bit
      if (tc.before.walkable !== tc.after.walkable || tc.before.fog !== tc.after.fog) {
        const cardinalOffsets: readonly (readonly [number, number])[] = [
          [0, -1],
          [0, 1],
          [-1, 0],
          [1, 0],
        ];
        for (const [dx, dy] of cardinalOffsets) {
          const nx = drawOriginX + (cx + dx) * tileSize;
          const ny = drawOriginY + (cy + dy) * tileSize;
          const patchedNeighborOps = extractTileClipBlock(
            incStatic.ctxHandle.commands,
            nx,
            ny,
            tileSize,
          );
          const refNeighborOps = extractTileClipBlock(
            refStatic.ctxHandle.commands,
            nx,
            ny,
            tileSize,
          );
          expect(
            patchedNeighborOps.length,
            `${tc.label}: cardinal neighbor (${cx + dx},${cy + dy}) must capture a non-empty tile clip block`,
          ).toBeGreaterThan(0);
          expect(
            patchedNeighborOps,
            `${tc.label}: cardinal neighbor (${cx + dx},${cy + dy}) must match cold full redraw bit-for-bit`,
          ).toEqual(refNeighborOps);
        }
      }
      expect(
        incMainCommands,
        `${tc.label}: main viewport dynamic Pass 2b/3/4 commands must match cold full redraw bit-for-bit`,
      ).toEqual(refMain.commands);
    }

    // 3. Scroll-shift (camera pan beyond pad) + multi-cell secret-chamber reveal in the same frame
    disposeTileCaches();
    if (activeDom !== null) {
      activeDom.restore();
      activeDom = null;
    }
    const bigW = 24;
    const bigH = 20;
    const bigTileSize = Math.max(
      48,
      Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / bigW, (VIEWPORT.height * 0.76) / bigH))),
    );
    const bigPad = bigTileSize * 2;
    const buildScrollGrid = (
      playerX: number,
      playerY: number,
      revealed: boolean,
    ): DungeonRenderView => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < bigH; y += 1) {
        for (let x = 0; x < bigW; x += 1) {
          const isOuter = x === 0 || y === 0 || x === bigW - 1 || y === bigH - 1;
          const isDivider = x === 12;
          const isCracked = x === 12 && y === 10;
          const isChamber = x >= 13 && x <= 14 && y >= 9 && y <= 11;
          if (isCracked) {
            cells.push({
              x,
              y,
              walkable: revealed,
              fog: 'visible',
              marker: revealed ? 'none' : 'secret',
              hasLantern: !revealed,
            });
          } else if (isChamber) {
            cells.push({
              x,
              y,
              walkable: true,
              fog: revealed ? 'visible' : 'hidden',
              marker: x === 14 && y === 10 ? 'relic' : 'none',
              hasLantern: false,
            });
          } else {
            cells.push({
              x,
              y,
              walkable: !isOuter && !isDivider && x < 12,
              fog: x <= 12 ? 'visible' : 'hidden',
              marker: 'none',
              hasLantern: false,
            });
          }
        }
      }
      return { floor: 2, width: bigW, height: bigH, playerX, playerY, cells };
    };

    const scrollV0 = buildScrollGrid(7, 10, false);
    const scrollV1 = buildScrollGrid(11, 10, true); // 4-tile pan (> 2-tile pad) + reveal + chamber unveil
    activeDom = installSpyDom();
    const scrollIncMain = createGeometrySpyCtx();
    drawDungeonViewport(scrollIncMain.ctx, scrollV0, VIEWPORT.width, VIEWPORT.height, 0.1, { skipPlayerToken: true });
    const scrollIncStatic = activeDom.findStaticDungeonCanvas();
    expect(scrollIncStatic).toBeDefined();
    if (scrollIncStatic === undefined) {
      throw new Error('Missing scroll static canvas');
    }
    scrollIncStatic.ctxHandle.reset();
    scrollIncMain.reset();
    drawDungeonViewport(scrollIncMain.ctx, scrollV1, VIEWPORT.width, VIEWPORT.height, 0.35, { skipPlayerToken: true });
    expect(scrollIncStatic.ctxHandle.counts.drawImage, 'scroll-shift patch must self-blit static buffer').toBeGreaterThanOrEqual(1);
    expect(scrollIncStatic.ctxHandle.counts.clearRect, 'scroll-shift patch must dirty-clear revealed tiles').toBe(1);
    const scrollIncMainCmds = scrollIncMain.commands.slice();

    const scrollOriginX = Math.round(VIEWPORT.width * 0.5 - 11.5 * bigTileSize) + bigPad;
    const scrollOriginY = Math.round(VIEWPORT.height * 0.5 - 10.5 * bigTileSize) + bigPad;
    const incRevealedOps = extractTileClipBlock(
      scrollIncStatic.ctxHandle.commands,
      scrollOriginX + 12 * bigTileSize,
      scrollOriginY + 10 * bigTileSize,
      bigTileSize,
    );
    const incRewardOps = extractTileClipBlock(
      scrollIncStatic.ctxHandle.commands,
      scrollOriginX + 14 * bigTileSize,
      scrollOriginY + 10 * bigTileSize,
      bigTileSize,
    );

    disposeTileCaches();
    activeDom.restore();
    activeDom = installSpyDom();
    const scrollRefMain = createGeometrySpyCtx();
    drawDungeonViewport(scrollRefMain.ctx, scrollV1, VIEWPORT.width, VIEWPORT.height, 0.35, { skipPlayerToken: true });
    const scrollRefStatic = activeDom.findStaticDungeonCanvas();
    expect(scrollRefStatic).toBeDefined();
    if (scrollRefStatic === undefined) {
      throw new Error('Missing scroll reference static canvas');
    }
    const refRevealedOps = extractTileClipBlock(
      scrollRefStatic.ctxHandle.commands,
      scrollOriginX + 12 * bigTileSize,
      scrollOriginY + 10 * bigTileSize,
      bigTileSize,
    );
    const refRewardOps = extractTileClipBlock(
      scrollRefStatic.ctxHandle.commands,
      scrollOriginX + 14 * bigTileSize,
      scrollOriginY + 10 * bigTileSize,
      bigTileSize,
    );
    expect(incRevealedOps.length, 'scroll-shift revealed doorway tile must capture non-empty clip ops').toBeGreaterThan(0);
    expect(incRewardOps.length, 'scroll-shift unveiled secret chamber reward tile must capture non-empty clip ops').toBeGreaterThan(0);
    expect(incRevealedOps, 'scroll-shift revealed doorway tile must match cold redraw bit-for-bit').toEqual(refRevealedOps);
    expect(incRewardOps, 'scroll-shift unveiled secret chamber reward tile must match cold redraw bit-for-bit').toEqual(refRewardOps);
    expect(scrollIncMainCmds, 'scroll-shift + reveal main Pass 2b/3/4 commands must match cold redraw bit-for-bit').toEqual(scrollRefMain.commands);
  });

  it('causes zero WITH_ALPHA_CACHE churn across ALL 11 markers (including pulsing exit/boss), guards undefined globalAlpha, survives polluted lineCap/lineJoin, and ignores prototype-key markers safely in tile AND viewport', () => {
    const sampleTimes = [0, 0.17, 0.43, 1.19, 2.71] as const;

    // 1. Zero WITH_ALPHA_CACHE continuous-float churn across animation frames on drawDungeonTile for ALL 11 markers (including pulsing exit/boss)
    for (const marker of ALL_ACTIVE_MARKERS) {
      let refTileRgba: string[] | null = null;
      for (const t of sampleTimes) {
        const spy = createGeometrySpyCtx();
        drawDungeonTile(
          spy.ctx,
          { floor: 3, gridX: 3, gridY: 2, walkable: false, fog: 'visible', marker, hasLantern: false },
          0,
          0,
          48,
          t,
        );
        expect(spy.getSaveDepth()).toBe(0);
        const rgba = extractUniqueRgbaStrings(spy.styles);
        if (refTileRgba === null) refTileRgba = rgba;
        else expect(rgba, `drawDungeonTile marker=${marker} t=${t}: zero withAlpha churn`).toEqual(refTileRgba);
      }
    }

    for (const floor of ALL_FLOORS) {
      let refTileRgba: string[] | null = null;
      for (const t of sampleTimes) {
        const spy = createGeometrySpyCtx();
        drawDungeonTile(
          spy.ctx,
          { floor, gridX: 3, gridY: 2, walkable: false, fog: 'visible', marker: 'secret', hasLantern: false },
          0,
          0,
          48,
          t,
        );
        expect(spy.getSaveDepth()).toBe(0);
        const rgba = extractUniqueRgbaStrings(spy.styles);
        if (refTileRgba === null) refTileRgba = rgba;
        else expect(rgba, `${floor}F drawDungeonTile secret wall t=${t}: zero withAlpha churn`).toEqual(refTileRgba);
      }
    }

    // Cached drawDungeonViewport with valid player + secret, exit, and boss walls (with and without lanterns) -> zero WITH_ALPHA_CACHE churn
    activeDom = installSpyDom();
    const vpMain = createGeometrySpyCtx();
    const baseVp = buildDungeonView(10, 8, 3, 5, 4, (x, y) =>
      x === 3 && y === 2
        ? { walkable: false, fog: 'visible', marker: 'secret', hasLantern: false }
        : x === 4 && y === 2
          ? { walkable: false, fog: 'explored', marker: 'secret', hasLantern: true }
          : x === 5 && y === 2
            ? { walkable: false, fog: 'visible', marker: 'secret', hasLantern: true }
            : x === 6 && y === 2
              ? { walkable: false, fog: 'visible', marker: 'exit', hasLantern: false }
              : x === 7 && y === 2
                ? { walkable: false, fog: 'visible', marker: 'boss', hasLantern: true }
                : undefined,
    );
    drawDungeonViewport(vpMain.ctx, baseVp, VIEWPORT.width, VIEWPORT.height, 0, { skipPlayerToken: true });
    const cachedStatic = activeDom.findStaticDungeonCanvas();
    expect(cachedStatic).toBeDefined();
    let refVpRgba: string[] | null = null;
    for (const t of sampleTimes) {
      if (cachedStatic !== undefined) {
        cachedStatic.ctxHandle.reset();
      }
      vpMain.reset();
      drawDungeonViewport(vpMain.ctx, baseVp, VIEWPORT.width, VIEWPORT.height, t, { skipPlayerToken: true });
      expect(vpMain.getSaveDepth()).toBe(0);
      if (cachedStatic !== undefined) {
        expect(cachedStatic.ctxHandle.counts.clearRect, `steady cached frame t=${t}: 0 dirty patches`).toBe(0);
        expect(cachedStatic.ctxHandle.counts.stroke, `steady cached frame t=${t}: 0 static strokes`).toBe(0);
      }
      const rgba = extractUniqueRgbaStrings(vpMain.styles);
      if (refVpRgba === null) refVpRgba = rgba;
      else expect(rgba, `cached drawDungeonViewport secret+exit+boss walls t=${t}: zero withAlpha churn`).toEqual(refVpRgba);
    }

    // Undefined / non-finite ctx.globalAlpha safety: drawDungeonTileInternal & drawWallRoomSeal must never write non-finite values to ctx.globalAlpha (both visible & explored)
    for (const fog of ['visible', 'explored'] as const) {
      for (const marker of ['secret', 'exit', 'boss'] as const) {
        let wroteInvalidAlpha = false;
        const baseSpy = createGeometrySpyCtx();
        const bareCtx = Object.create(baseSpy.ctx) as CanvasRenderingContext2D;
        Object.defineProperty(bareCtx, 'globalAlpha', {
          get: () => undefined,
          set: (v: unknown) => {
            if (typeof v !== 'number' || !Number.isFinite(v)) {
              wroteInvalidAlpha = true;
            }
          },
          configurable: true,
        });
        drawDungeonTile(
          bareCtx,
          { floor: 2, gridX: 2, gridY: 2, walkable: false, fog, marker, hasLantern: false },
          0,
          0,
          48,
          0.5,
        );
        expect(
          wroteInvalidAlpha,
          `fog=${fog} marker=${marker} with undefined globalAlpha must never assign non-finite or non-number alpha`,
        ).toBe(false);
      }
    }

    // Degenerate & tiny tile size safety for wall seals (must never throw or leak saveDepth)
    for (const edgeSize of [-4, 0, Number.NaN, 1, 8, 12, 16] as const) {
      const edgeSpy = createGeometrySpyCtx();
      drawDungeonTile(
        edgeSpy.ctx,
        { floor: 4, gridX: 1, gridY: 1, walkable: false, fog: 'visible', marker: 'secret', hasLantern: true },
        0,
        0,
        edgeSize,
        0.2,
      );
      expect(edgeSpy.getSaveDepth()).toBe(0);
      if (!Number.isFinite(edgeSize) || edgeSize <= 0) {
        expect(edgeSpy.commands.length).toBe(0);
      }
    }

    // 2. Polluted lineCap / lineJoin resilience across Floors 1-5 on visible & explored secret walls
    const pollutedStates: readonly (readonly [CanvasLineCap, CanvasLineJoin])[] = [
      ['round', 'round'],
      ['square', 'bevel'],
    ];
    for (const [pollutedCap, pollutedJoin] of pollutedStates) {
      for (const floor of ALL_FLOORS) {
        for (const fog of ['visible', 'explored'] as const) {
          const cleanSpy = createGeometrySpyCtx();
          const pollutedSpy = createGeometrySpyCtx();
          pollutedSpy.ctx.lineCap = pollutedCap;
          pollutedSpy.ctx.lineJoin = pollutedJoin;

          const tile: TileRenderInput = {
            floor,
            gridX: 3,
            gridY: 4,
            walkable: false,
            fog,
            marker: 'secret',
            hasLantern: true,
          };
          drawDungeonTile(cleanSpy.ctx, tile, 0, 0, 48, 0.35);
          drawDungeonTile(pollutedSpy.ctx, tile, 0, 0, 48, 0.35);

          expect(cleanSpy.getSaveDepth()).toBe(0);
          expect(pollutedSpy.getSaveDepth()).toBe(0);
          expect(pollutedSpy.ctx.lineCap).toBe(pollutedCap);
          expect(pollutedSpy.ctx.lineJoin).toBe(pollutedJoin);
          expect(
            pollutedSpy.commands,
            `${floor}F ${fog} secret wall polluted (${pollutedCap}/${pollutedJoin}) must match clean commands 100%`,
          ).toEqual(cleanSpy.commands);
        }
      }
    }

    // 3. Prototype-key marker safety ('toString', 'constructor', 'valueOf', '__proto__') on non-walkable walls (tile AND viewport)
    const protoKeys = ['toString', 'constructor', 'valueOf', '__proto__'] as const;
    for (const floor of [1, 3, 5] as const) {
      const reliefCoord = findReliefBearingWallCoord(floor);
      for (const fog of ['visible', 'explored'] as const) {
        const plainSpy = createGeometrySpyCtx();
        drawDungeonTile(
          plainSpy.ctx,
          {
            floor,
            gridX: reliefCoord.gridX,
            gridY: reliefCoord.gridY,
            walkable: false,
            fog,
            marker: 'none',
            hasLantern: true,
          },
          0,
          0,
          48,
          0.3,
        );

        for (const badKey of protoKeys) {
          const protoSpy = createGeometrySpyCtx();
          drawDungeonTile(
            protoSpy.ctx,
            {
              floor,
              gridX: reliefCoord.gridX,
              gridY: reliefCoord.gridY,
              walkable: false,
              fog,
              marker: badKey as unknown as RoomMarker,
              hasLantern: true,
            },
            0,
            0,
            48,
            0.3,
          );
          expect(protoSpy.getSaveDepth()).toBe(0);
          expect(
            protoSpy.commands,
            `${floor}F ${fog} prototype-key marker "${badKey}" must be ignored identically to "none"`,
          ).toEqual(plainSpy.commands);
        }
      }
    }

    // Also verify prototype-key wall markers in drawDungeonViewport match 'none' identically on both static & main canvases
    disposeTileCaches();
    if (activeDom !== null) {
      activeDom.restore();
      activeDom = null;
    }
    const vpPlain = buildDungeonView(9, 7, 1, 4, 3, (x, y) =>
      x === 4 && y === 1
        ? { walkable: false, fog: 'visible', marker: 'none', hasLantern: true }
        : x === 5 && y === 1
          ? { walkable: false, fog: 'explored', marker: 'none', hasLantern: false }
          : undefined,
    );
    const vpProto = buildDungeonView(9, 7, 1, 4, 3, (x, y) =>
      x === 4 && y === 1
        ? { walkable: false, fog: 'visible', marker: 'toString' as unknown as RoomMarker, hasLantern: true }
        : x === 5 && y === 1
          ? { walkable: false, fog: 'explored', marker: 'constructor' as unknown as RoomMarker, hasLantern: false }
          : undefined,
    );
    activeDom = installSpyDom();
    const plainVpSpy = createGeometrySpyCtx();
    drawDungeonViewport(plainVpSpy.ctx, vpPlain, VIEWPORT.width, VIEWPORT.height, 0.3, { skipPlayerToken: true });
    const plainVpStaticCmds = activeDom.findStaticDungeonCanvas()?.ctxHandle.commands.slice() ?? [];

    disposeTileCaches();
    activeDom.restore();
    activeDom = installSpyDom();
    const protoVpSpy = createGeometrySpyCtx();
    drawDungeonViewport(protoVpSpy.ctx, vpProto, VIEWPORT.width, VIEWPORT.height, 0.3, { skipPlayerToken: true });
    const protoVpStaticCmds = activeDom.findStaticDungeonCanvas()?.ctxHandle.commands.slice() ?? [];
    expect(protoVpSpy.commands, 'drawDungeonViewport prototype-key wall markers must match "none" on main canvas').toEqual(plainVpSpy.commands);
    expect(protoVpStaticCmds, 'drawDungeonViewport prototype-key wall markers must match "none" on static canvas').toEqual(plainVpStaticCmds);

    // 4. drawDungeonViewport Pass 2b animated wall markers ('exit'/'boss') & polluted ctx insulation
    for (const marker of ['exit', 'boss'] as const) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
        activeDom = null;
      }
      const reliefCoord = findReliefBearingWallCoord(3);
      const gw = Math.max(10, reliefCoord.gridX + 2);
      const gh = Math.max(8, reliefCoord.gridY + 2);
      const animWallView = buildDungeonView(
        gw,
        gh,
        3,
        reliefCoord.gridX,
        Math.min(gh - 2, reliefCoord.gridY + 1),
        (x, y) =>
          x === reliefCoord.gridX && y === reliefCoord.gridY
            ? { walkable: false, fog: 'visible', marker, hasLantern: true }
            : undefined,
      );

      activeDom = installSpyDom();
      const cleanVp = createGeometrySpyCtx();
      drawDungeonViewport(cleanVp.ctx, animWallView, VIEWPORT.width, VIEWPORT.height, 0.55, { skipPlayerToken: true });
      const staticCanvas = activeDom.findStaticDungeonCanvas();
      expect(staticCanvas).toBeDefined();
      expect(cleanVp.getSaveDepth()).toBe(0);

      const tileSize = Math.max(
        48,
        Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / gw, (VIEWPORT.height * 0.76) / gh))),
      );
      const pad = tileSize * 2;
      const originX = Math.round(VIEWPORT.width * 0.5 - (animWallView.playerX + 0.5) * tileSize);
      const originY = Math.round(VIEWPORT.height * 0.5 - (animWallView.playerY + 0.5) * tileSize);

      // Static pass MUST suppress wall-cap relief even though the animated marker is deferred to Pass 2b!
      if (staticCanvas !== undefined) {
        const wallStaticOps = extractTileClipBlock(
          staticCanvas.ctxHandle.commands,
          originX + pad + reliefCoord.gridX * tileSize,
          originY + pad + reliefCoord.gridY * tileSize,
          tileSize,
        );
        expect(wallStaticOps.length, `Pass 1 static wall ${marker} must capture a non-empty clip block`).toBeGreaterThan(0);
        const hasSquareCapRelief = wallStaticOps.some((op) => op.startsWith('stroke:') && op.includes(':square:'));
        expect(hasSquareCapRelief, `Pass 1 static wall must suppress cap relief for deferred wall ${marker}`).toBe(false);
      }

      // Main ctx Pass 2b must draw wall sconce FIRST, then compact wall seal strictly inside y < originY + y*tileSize + 0.55*tileSize
      const wallScreenX = originX + reliefCoord.gridX * tileSize;
      const wallScreenY = originY + reliefCoord.gridY * tileSize;
      const sconceIndices = findSconcePaintIndices(cleanVp.paints, 3);
      const lastSconceIdx = sconceIndices[sconceIndices.length - 1];
      expect(lastSconceIdx).toBeDefined();
      if (lastSconceIdx !== undefined) {
        const postSconceWallPaints = cleanVp.paints
          .slice(lastSconceIdx + 1)
          .filter(
            (p) =>
              p.minX >= wallScreenX - 1 &&
              p.maxX <= wallScreenX + tileSize + 1 &&
              p.minY >= wallScreenY - 1 &&
              p.maxY <= wallScreenY + tileSize + 1,
          );
        expect(postSconceWallPaints.length, `Pass 2b must draw compact wall ${marker} after sconce`).toBeGreaterThan(3);
        for (const p of postSconceWallPaints) {
          expect(
            p.exactMaxY,
            `Pass 2b wall ${marker} paint (${p.style}) maxY=${p.exactMaxY.toFixed(2)} must stay < ${(wallScreenY + tileSize * 0.55).toFixed(2)}`,
          ).toBeLessThan(wallScreenY + tileSize * 0.55);
        }
      }

      // Polluted caller ctx.lineCap / ctx.lineJoin on drawDungeonViewport must match clean commands identically
      disposeTileCaches();
      activeDom.restore();
      activeDom = installSpyDom();
      const pollutedVp = createGeometrySpyCtx();
      pollutedVp.ctx.lineCap = 'round';
      pollutedVp.ctx.lineJoin = 'bevel';
      drawDungeonViewport(pollutedVp.ctx, animWallView, VIEWPORT.width, VIEWPORT.height, 0.55, { skipPlayerToken: true });
      expect(pollutedVp.getSaveDepth()).toBe(0);
      expect(pollutedVp.ctx.lineCap).toBe('round');
      expect(pollutedVp.ctx.lineJoin).toBe('bevel');
      expect(pollutedVp.commands).toEqual(cleanVp.commands);
    }
  });

  it('[f41e2cf2 Defect #3A] draws lanternless visible & explored static wall seals strictly AFTER Pass 2 mistFeather/depth veils so hidden-chamber mist never dims the bezel or fissures', () => {
    const w = 12;
    const h = 10;
    const tileSize = Math.max(
      48,
      Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / w, (VIEWPORT.height * 0.76) / h))),
    );
    const pad = tileSize * 2;
    const originX = Math.round(VIEWPORT.width * 0.5 - 6.5 * tileSize);
    const originY = Math.round(VIEWPORT.height * 0.5 - 5.5 * tileSize);
    const drawOriginX = originX + pad;
    const drawOriginY = originY + pad;

    const directions: readonly { readonly name: string; readonly dx: number; readonly dy: number }[] = [
      { name: 'north-hidden-chamber', dx: 0, dy: -1 },
      { name: 'west-hidden-chamber', dx: -1, dy: 0 },
      { name: 'east-hidden-chamber', dx: 1, dy: 0 },
    ];

    for (const dir of directions) {
      for (const fog of ['visible', 'explored'] as const) {
        disposeTileCaches();
        if (activeDom !== null) {
          activeDom.restore();
          activeDom = null;
        }
        const cwX = 5;
        const cwY = 4;
        const hiddenX = cwX + dir.dx;
        const hiddenY = cwY + dir.dy;
        const view = buildDungeonView(w, h, 4, 6, 5, (x, y) => {
          if (x === cwX && y === cwY) {
            return { walkable: false, fog, marker: 'secret', hasLantern: false };
          }
          if (x === hiddenX && y === hiddenY) {
            return { walkable: true, fog: 'hidden', marker: 'none', hasLantern: false };
          }
          return undefined;
        });

        activeDom = installSpyDom();
        const vpSpy = createGeometrySpyCtx();
        drawDungeonViewport(vpSpy.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.2, { skipPlayerToken: true });
        const staticCanvas = activeDom.findStaticDungeonCanvas();
        expect(staticCanvas, `${dir.name} ${fog}: static canvas expected`).toBeDefined();
        if (staticCanvas === undefined) {
          throw new Error('Missing static canvas');
        }

        const cellX0 = drawOriginX + cwX * tileSize;
        const cellY0 = drawOriginY + cwY * tileSize;
        const cellPaints = staticCanvas.ctxHandle.paints.filter(
          (p) =>
            p.minX >= cellX0 - 0.5 &&
            p.maxX <= cellX0 + tileSize + 0.5 &&
            p.minY >= cellY0 - 0.5 &&
            p.maxY <= cellY0 + tileSize + 0.5,
        );
        const mistStyleToken = withAlpha(FLOOR_THEMES[4].palette.abyssBg, fog === 'visible' ? 0.34 : 0.22);
        const mistIndices = cellPaints
          .filter((p) => p.op === 'fillRect' && p.style.includes(mistStyleToken))
          .map((p) => p.seqIndex);
        expect(
          mistIndices.length,
          `${dir.name} ${fog}: Pass 2 mistFeather must be emitted on the hidden-chamber border`,
        ).toBeGreaterThanOrEqual(1);
        const lastMistSeq = Math.max(...mistIndices);

        const secretEmblemIndices = cellPaints
          .filter((p) => p.style === PALETTE.jadeBright)
          .map((p) => p.seqIndex);
        expect(
          secretEmblemIndices.length,
          `${dir.name} ${fog}: secret wall seal emblem must paint on static canvas`,
        ).toBeGreaterThanOrEqual(2);
        const firstSealEmblemSeq = Math.min(...secretEmblemIndices);
        expect(
          firstSealEmblemSeq,
          `${dir.name} ${fog}: static wall seal (seq=${firstSealEmblemSeq}) must paint strictly AFTER Pass 2 mistFeather (seq=${lastMistSeq})`,
        ).toBeGreaterThan(lastMistSeq);
      }
    }
  });

  it('[f41e2cf2 Defect #3B] etches secret wall fissures with widened dark cleft + luminous jade glint meeting >= 4.5:1 visible and >= 3.0:1 explored Normal + Machado P/D/T contrast across all 5 floors', () => {
    const cvdModes = [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const;
    const jadeRgb = hexToRgb(PALETTE.jadeBright);

    for (const floor of ALL_FLOORS) {
      const p = FLOOR_THEMES[floor].palette;
      const capRgb = hexToRgb(p.wallCap);
      const abyssRgb = hexToRgb(p.abyssBg);
      for (const fog of ['visible', 'explored'] as const) {
        const spy = createGeometrySpyCtx();
        drawDungeonTile(
          spy.ctx,
          { floor, gridX: 4, gridY: 3, walkable: false, fog, marker: 'secret', hasLantern: false },
          0,
          0,
          48,
          0.3,
        );
        const expectedCleft = withAlpha(p.crackInk, 0.94);
        const expectedGlintAlpha = fog === 'visible' ? 0.78 : 0.66;
        const expectedGlint = withAlpha(PALETTE.jadeBright, expectedGlintAlpha);
        const cleftStrokes = spy.paints.filter(
          (pt) => pt.op === 'stroke' && pt.style === expectedCleft && pt.maxY < 48 * 0.55,
        );
        const glintStrokes = spy.paints.filter(
          (pt) => pt.op === 'stroke' && pt.style === expectedGlint && pt.maxY < 48 * 0.55,
        );
        expect(
          cleftStrokes.length,
          `${floor}F ${fog}: widened dark masonry cleft (${expectedCleft}) must stroke fissures`,
        ).toBeGreaterThanOrEqual(1);
        expect(
          glintStrokes.length,
          `${floor}F ${fog}: luminous jade fissure glint (${expectedGlint}) must stroke fissures`,
        ).toBeGreaterThanOrEqual(1);

        if (fog === 'visible') {
          const cleftHex = compositeHexOverHex(p.crackInk, 0.94, p.wallCap);
          const glintHex = compositeHexOverHex(PALETTE.jadeBright, 0.78, p.wallCap);
          expect(
            contrastRatio(glintHex, p.wallCap),
            `${floor}F visible jade fissure glint vs wallCap must meet WCAG AA >= 4.5:1`,
          ).toBeGreaterThanOrEqual(4.5);
          expect(
            contrastRatio(glintHex, cleftHex),
            `${floor}F visible jade fissure glint vs dark cleft must meet WCAG AAA >= 7.0:1`,
          ).toBeGreaterThanOrEqual(7.0);
        } else {
          expect(expectedGlintAlpha, 'explored fissure glint must stay dimmer than visible 0.78').toBeLessThan(0.78);
          const exploredCap = compositeHexOverHex(p.abyssBg, EXPLORED_WALL_FOG_ALPHA, p.wallCap);
          const cleftExp = compositeHexOverHex(p.crackInk, 0.94 * 0.78, exploredCap);
          const glintExp = compositeHexOverHex(PALETTE.jadeBright, 0.66 * 0.78, exploredCap);
          expect(
            contrastRatio(glintExp, exploredCap),
            `${floor}F explored jade fissure glint vs dimmed wallCap must meet >= 3.0:1`,
          ).toBeGreaterThanOrEqual(3.0);
          expect(
            contrastRatio(glintExp, cleftExp),
            `${floor}F explored jade fissure glint vs dimmed dark cleft must meet >= 3.5:1`,
          ).toBeGreaterThanOrEqual(3.5);

          // Exact float compositing across Normal + Machado Protanopia / Deuteranopia / Tritanopia >= 3.0:1
          const expCapRgb = blendRgbOverRgb(abyssRgb, EXPLORED_WALL_FOG_ALPHA, capRgb);
          const expGlintRgb = blendRgbOverRgb(jadeRgb, 0.66 * 0.78, expCapRgb);
          const normalCr = lumContrastRatio(
            rgbLuminance(expGlintRgb.r, expGlintRgb.g, expGlintRgb.b),
            rgbLuminance(expCapRgb.r, expCapRgb.g, expCapRgb.b),
          );
          expect(
            normalCr,
            `${floor}F explored jade fissure glint (0.66) vs explored wallCap [Normal] = ${normalCr.toFixed(3)}:1 must clear >= 3.0:1`,
          ).toBeGreaterThanOrEqual(3.0);
          for (const [modeName, matrix] of cvdModes) {
            const cvdCr = lumContrastRatio(
              simulatedLuminanceRgb(expGlintRgb.r, expGlintRgb.g, expGlintRgb.b, matrix),
              simulatedLuminanceRgb(expCapRgb.r, expCapRgb.g, expCapRgb.b, matrix),
            );
            expect(
              cvdCr,
              `${floor}F explored jade fissure glint (0.66) vs explored wallCap [${modeName}] = ${cvdCr.toFixed(3)}:1 must clear >= 3.0:1`,
            ).toBeGreaterThanOrEqual(3.0);
          }
        }
      }
    }
  });

  it('[f41e2cf2 Defect #3C] keeps ALL 11 wall-mounted emblems strictly inside the circular bezel inlay ring across compact (<=38px) and full sizes (20, 24, 32, 36, 38, 39, 48, 64px)', () => {
    const sizes = [20, 24, 32, 36, 38, 39, 48, 64] as const;
    for (const size of sizes) {
      const scale = size / 48;
      const cx = size * 0.5;
      const cy = size * 0.3;
      const r = size * 0.21;
      const inlayR = r * 0.9;
      const inlayLw = Math.max(0.7, 1.05 * scale);
      const inlayInnerR = inlayR - inlayLw * 0.5;

      for (const marker of ALL_ACTIVE_MARKERS) {
        const spy = createGeometrySpyCtx();
        drawDungeonTile(
          spy.ctx,
          { floor: 3, gridX: 2, gridY: 2, walkable: false, fog: 'visible', marker, hasLantern: false },
          0,
          0,
          size,
          0.25,
        );
        expect(spy.getSaveDepth()).toBe(0);

        // Locate the circular inlay ring stroke (arc of radius inlayR at cx, cy), then check every
        // subsequent non-tick/non-boss-arc emblem paint fits strictly inside inlayInnerR!
        let inlayIdx = -1;
        for (let i = spy.paints.length - 1; i >= 0; i -= 1) {
          const pt = spy.paints[i];
          if (
            pt !== undefined &&
            pt.op === 'stroke' &&
            pt.arcCenters.some(
              (a) => Math.abs(a.x - cx) < 0.05 && Math.abs(a.y - cy) < 0.05 && Math.abs(a.r - inlayR) < 0.05,
            )
          ) {
            inlayIdx = i;
            break;
          }
        }
        expect(inlayIdx, `size=${size} marker=${marker}: inlay ring paint must exist`).toBeGreaterThanOrEqual(0);
        // Skip the cardinal ticks paint (non-secret) and 4 boss outer-crest arc paints (boss)
        const postInlay = spy.paints.slice(inlayIdx + 1);
        const skipCount = (marker !== 'secret' ? 1 : 0) + (marker === 'boss' ? 4 : 0);
        const emblemPaints = postInlay.slice(skipCount);
        expect(
          emblemPaints.length,
          `size=${size} marker=${marker}: emblem paints must follow bezel/ticks`,
        ).toBeGreaterThanOrEqual(1);

        for (const pt of emblemPaints) {
          // For circular/arc paints, check center-dist + radius + halfLw; for polygon/rect paints, check corners
          if (pt.arcCenters.length > 0 && pt.op !== 'strokeRect') {
            const halfW = pt.op === 'stroke' ? pt.lineWidth * 0.5 : 0;
            for (const a of pt.arcCenters) {
              const dist = Math.hypot(a.x - cx, a.y - cy) + a.r + halfW;
              expect(
                dist,
                `size=${size} marker=${marker}: arc emblem extent (${dist.toFixed(2)}) must stay < inlayInnerR (${inlayInnerR.toFixed(2)})`,
              ).toBeLessThan(inlayInnerR);
            }
          } else {
            const dx = Math.max(Math.abs(pt.exactMinX - cx), Math.abs(pt.exactMaxX - cx));
            const dy = Math.max(Math.abs(pt.exactMinY - cy), Math.abs(pt.exactMaxY - cy));
            // Tight conservative radial bound: exact corner for strokeRect/symmetric shapes, else axial max
            const radialExtent =
              pt.op === 'strokeRect' || marker === 'vault' || marker === 'secret' || marker === 'trap' || marker === 'exit'
                ? Math.hypot(dx, dy)
                : Math.max(dx, dy);
            expect(
              radialExtent,
              `size=${size} marker=${marker} ${pt.op}: radial extent (${radialExtent.toFixed(2)}) must stay < inlayInnerR (${inlayInnerR.toFixed(2)})`,
            ).toBeLessThan(inlayInnerR);
          }
        }
      }
    }
  });
});
