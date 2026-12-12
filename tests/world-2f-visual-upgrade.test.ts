import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE, hexToRgb, withAlpha } from '../src/render/palette';
import {
  EXPLORED_FLOOR_FOG_ALPHA,
  disposeTileCaches,
  drawDungeonViewport,
  drawSteleBrazierBeacon,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
  type SteleBrazierRenderItem,
  type SteleBrazierRenderState,
} from '../src/render/tiles';

// =============================================================================
// Colorimetry & Machado 2009 Severity-1.0 CVD Contrast Helpers
// =============================================================================

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

type Matrix3x3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

const MACHADO_PROTAN: Matrix3x3 = [
  [0.152286, 1.052583, -0.204868],
  [0.114503, 0.786281, 0.099216],
  [-0.003882, -0.048116, 1.051998],
];

const MACHADO_DEUTAN: Matrix3x3 = [
  [0.367322, 0.860646, -0.227968],
  [0.280085, 0.672501, 0.047413],
  [-0.01182, 0.04294, 0.968881],
];

const MACHADO_TRITAN: Matrix3x3 = [
  [1.255528, -0.076749, -0.178779],
  [-0.078411, 0.930809, 0.147602],
  [0.004733, 0.691367, 0.3039],
];

const CVD_MATRICES: readonly (readonly [string, Matrix3x3])[] = [
  ['Protanopia', MACHADO_PROTAN],
  ['Deuteranopia', MACHADO_DEUTAN],
  ['Tritanopia', MACHADO_TRITAN],
];

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgbLuminance(rgb: Rgb): number {
  return (
    0.2126 * channelToLinear(rgb.r) +
    0.7152 * channelToLinear(rgb.g) +
    0.0722 * channelToLinear(rgb.b)
  );
}

function cvdLuminance(rgb: Rgb, m: Matrix3x3): number {
  const lr = channelToLinear(rgb.r);
  const lg = channelToLinear(rgb.g);
  const lb = channelToLinear(rgb.b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function blendRgb(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function lumContrast(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function compositedContrast(fgHex: string, alpha: number, bgRgb: Rgb): number {
  const blended = blendRgb(hexToRgb(fgHex), bgRgb, alpha);
  return lumContrast(rgbLuminance(blended), rgbLuminance(bgRgb));
}

function compositedCvdContrast(fgHex: string, alpha: number, bgRgb: Rgb, m: Matrix3x3): number {
  const blended = blendRgb(hexToRgb(fgHex), bgRgb, alpha);
  return lumContrast(cvdLuminance(blended, m), cvdLuminance(bgRgb, m));
}

// =============================================================================
// Headless Canvas2D Recording Harness & Spy DOM
// =============================================================================

interface RecordedPoint {
  readonly x: number;
  readonly y: number;
  readonly halfLw: number;
}

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly rx: number;
  readonly ry: number;
  readonly halfLw: number;
}

interface RecordedOp {
  readonly op: 'save' | 'restore' | 'clip' | 'fill' | 'stroke' | 'fillRect' | 'clearRect' | 'drawImage';
  readonly style?: string;
  readonly alpha?: number;
  readonly compositeOp?: string;
  readonly lineWidth?: number;
  readonly radius?: number;
}

interface RecordedGradient {
  readonly kind: 'radial' | 'linear';
  readonly x0: number;
  readonly y0: number;
  readonly r0: number;
  readonly r1: number;
  readonly stops: string[];
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly styles: string[];
  readonly points: RecordedPoint[];
  readonly arcs: RecordedArc[];
  readonly gradients: RecordedGradient[];
  readonly forbiddenCalls: string[];
  readonly counts: {
    save: number;
    restore: number;
    clip: number;
    fill: number;
    stroke: number;
    fillRect: number;
    clearRect: number;
    drawImage: number;
  };
  readonly getSaveDepth: () => number;
  readonly getMinSaveDepth: () => number;
  readonly reset: () => void;
}

interface MockOffscreenCanvas {
  width: number;
  height: number;
  readonly handle: RecordingCtxHandle;
  getContext: (kind: string) => CanvasRenderingContext2D | null;
}

interface InstalledSpyDom {
  readonly canvases: readonly MockOffscreenCanvas[];
  readonly findStaticCanvas: () => MockOffscreenCanvas | undefined;
  readonly findVignetteCanvas: (vpW?: number, vpH?: number) => MockOffscreenCanvas | undefined;
  readonly restore: () => void;
}

interface CtxSnapshot {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  globalAlpha: number;
  globalCompositeOperation: GlobalCompositeOperation;
  tx: number;
  ty: number;
  sx: number;
  sy: number;
}

function createRecordingCtx(): RecordingCtxHandle {
  const ops: RecordedOp[] = [];
  const styles: string[] = [];
  const points: RecordedPoint[] = [];
  const arcs: RecordedArc[] = [];
  const gradients: RecordedGradient[] = [];
  const forbiddenCalls: string[] = [];
  const counts = {
    save: 0,
    restore: 0,
    clip: 0,
    fill: 0,
    stroke: 0,
    fillRect: 0,
    clearRect: 0,
    drawImage: 0,
  };

  let saveDepth = 0;
  let minSaveDepth = 0;
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let globalAlpha = 1;
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let pendingPoints: { x: number; y: number }[] = [];
  let pendingArcs: { x: number; y: number; rx: number; ry: number }[] = [];
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  const stack: CtxSnapshot[] = [];

  const toStyleLabel = (value: unknown): string => {
    if (typeof value === 'string') {
      return value;
    }
    if (value !== null && typeof value === 'object' && '__gradKey' in value) {
      return String((value as { __gradKey: unknown }).__gradKey);
    }
    return String(value);
  };

  const commitGeometry = (includeStroke: boolean): void => {
    const halfLw = includeStroke ? lineWidth * 0.5 : 0;
    for (let i = 0; i < pendingPoints.length; i += 1) {
      const pt = pendingPoints[i];
      if (pt !== undefined) {
        points.push({ x: pt.x, y: pt.y, halfLw });
      }
    }
    for (let i = 0; i < pendingArcs.length; i += 1) {
      const a = pendingArcs[i];
      if (a !== undefined) {
        arcs.push({ x: a.x, y: a.y, rx: a.rx, ry: a.ry, halfLw });
      }
    }
  };

  const raw: Record<string, unknown> = {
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
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get globalCompositeOperation(): GlobalCompositeOperation {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      globalCompositeOperation = v;
    },
    save: (): void => {
      saveDepth += 1;
      counts.save += 1;
      ops.push({ op: 'save' });
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        globalAlpha,
        globalCompositeOperation,
        tx,
        ty,
        sx,
        sy,
      });
    },
    restore: (): void => {
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) {
        minSaveDepth = saveDepth;
      }
      counts.restore += 1;
      ops.push({ op: 'restore' });
      const snap = stack.pop();
      if (snap !== undefined) {
        fillStyle = snap.fillStyle;
        strokeStyle = snap.strokeStyle;
        lineWidth = snap.lineWidth;
        lineCap = snap.lineCap;
        lineJoin = snap.lineJoin;
        globalAlpha = snap.globalAlpha;
        globalCompositeOperation = snap.globalCompositeOperation;
        tx = snap.tx;
        ty = snap.ty;
        sx = snap.sx;
        sy = snap.sy;
      }
    },
    beginPath: (): void => {
      pendingPoints = [];
      pendingArcs = [];
    },
    closePath: (): void => {},
    moveTo: (x: number, y: number): void => {
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    lineTo: (x: number, y: number): void => {
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    arc: (x: number, y: number, r: number): void => {
      pendingArcs.push({
        x: tx + x * sx,
        y: ty + y * sy,
        rx: Math.abs(r * sx),
        ry: Math.abs(r * sy),
      });
    },
    rect: (): void => {},
    clip: (): void => {
      counts.clip += 1;
      ops.push({ op: 'clip' });
    },
    translate: (dx: number, dy: number): void => {
      tx += dx * sx;
      ty += dy * sy;
    },
    scale: (kx: number, ky: number): void => {
      sx *= kx;
      sy *= ky;
    },
    setLineDash: (): void => {},
    strokeRect: (): void => {
      forbiddenCalls.push('strokeRect');
    },
    ellipse: (): void => {
      forbiddenCalls.push('ellipse');
    },
    fill: (): void => {
      counts.fill += 1;
      const label = toStyleLabel(fillStyle);
      styles.push(label);
      commitGeometry(false);
      const lastArc = pendingArcs[pendingArcs.length - 1];
      ops.push({
        op: 'fill',
        style: label,
        alpha: globalAlpha,
        compositeOp: globalCompositeOperation,
        ...(lastArc !== undefined ? { radius: Math.max(lastArc.rx, lastArc.ry) } : {}),
      });
    },
    stroke: (): void => {
      counts.stroke += 1;
      const label = toStyleLabel(strokeStyle);
      styles.push(label);
      commitGeometry(true);
      ops.push({
        op: 'stroke',
        style: label,
        alpha: globalAlpha,
        compositeOp: globalCompositeOperation,
        lineWidth,
      });
    },
    fillRect: (): void => {
      counts.fillRect += 1;
      const label = toStyleLabel(fillStyle);
      styles.push(label);
      ops.push({
        op: 'fillRect',
        style: label,
        alpha: globalAlpha,
        compositeOp: globalCompositeOperation,
      });
    },
    clearRect: (): void => {
      counts.clearRect += 1;
      ops.push({ op: 'clearRect' });
    },
    drawImage: (_img: unknown, _dx?: number, _dy?: number, dw?: number): void => {
      counts.drawImage += 1;
      ops.push({
        op: 'drawImage',
        alpha: globalAlpha,
        compositeOp: globalCompositeOperation,
        ...(typeof dw === 'number' ? { radius: dw * 0.5 } : {}),
      });
    },
    createRadialGradient: (x0: number, y0: number, r0: number, _x1: number, _y1: number, r1: number) => {
      const stops: string[] = [];
      const rec: RecordedGradient = { kind: 'radial', x0, y0, r0, r1, stops };
      gradients.push(rec);
      const grad = {
        __gradKey: 'R()',
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset}:${color}`);
          styles.push(color);
          grad.__gradKey = `R(${stops.join(',')})`;
        },
      };
      return grad;
    },
    createLinearGradient: (x0: number, y0: number, _x1: number, _y1: number) => {
      const stops: string[] = [];
      const rec: RecordedGradient = { kind: 'linear', x0, y0, r0: 0, r1: 0, stops };
      gradients.push(rec);
      const grad = {
        __gradKey: 'L()',
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset}:${color}`);
          styles.push(color);
          grad.__gradKey = `L(${stops.join(',')})`;
        },
      };
      return grad;
    },
  };

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    styles,
    points,
    arcs,
    gradients,
    forbiddenCalls,
    counts,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    reset: () => {
      ops.length = 0;
      styles.length = 0;
      points.length = 0;
      arcs.length = 0;
      gradients.length = 0;
      forbiddenCalls.length = 0;
      counts.save = 0;
      counts.restore = 0;
      counts.clip = 0;
      counts.fill = 0;
      counts.stroke = 0;
      counts.fillRect = 0;
      counts.clearRect = 0;
      counts.drawImage = 0;
    },
  };
}

function installSpyDom(): InstalledSpyDom {
  const prevDoc = (globalThis as { document?: unknown }).document;
  const canvases: MockOffscreenCanvas[] = [];
  const mockDocument = {
    createElement: (tag: string): MockOffscreenCanvas => {
      if (tag !== 'canvas') {
        throw new Error(`Unexpected tag: ${tag}`);
      }
      const handle = createRecordingCtx();
      const canvas: MockOffscreenCanvas = {
        width: 0,
        height: 0,
        handle,
        getContext: (kind: string) => (kind === '2d' ? handle.ctx : null),
      };
      canvases.push(canvas);
      return canvas;
    },
  };
  (globalThis as { document?: unknown }).document = mockDocument;

  return {
    canvases,
    findStaticCanvas: () =>
      canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height),
    findVignetteCanvas: (vpW = VIEWPORT.width, vpH = VIEWPORT.height) =>
      canvases.find((c) => c.width === vpW && c.height === vpH),
    restore: () => {
      if (prevDoc === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = prevDoc;
      }
    },
  };
}

function extractUniqueRgba(styles: readonly string[]): string[] {
  const unique = new Set<string>();
  const re = /rgba\([^)]+\)/g;
  for (let i = 0; i < styles.length; i += 1) {
    const token = styles[i];
    if (token === undefined) continue;
    const matches = token.match(re);
    if (matches !== null) {
      for (let j = 0; j < matches.length; j += 1) {
        const m = matches[j];
        if (m !== undefined) {
          unique.add(m);
        }
      }
    }
  }
  return Array.from(unique).sort();
}

function measureMaxRadiusFromCenter(handle: RecordingCtxHandle, cx: number, cy: number): number {
  let maxDist = 0;
  for (let i = 0; i < handle.points.length; i += 1) {
    const pt = handle.points[i];
    if (pt !== undefined) {
      const dist = Math.hypot(pt.x - cx, pt.y - cy) + pt.halfLw;
      if (dist > maxDist) maxDist = dist;
    }
  }
  for (let i = 0; i < handle.arcs.length; i += 1) {
    const arc = handle.arcs[i];
    if (arc !== undefined) {
      if (Math.abs(arc.rx - arc.ry) < 1e-9) {
        const dist = Math.hypot(arc.x - cx, arc.y - cy) + arc.rx + arc.halfLw;
        if (dist > maxDist) maxDist = dist;
      } else {
        for (let k = 0; k < 64; k += 1) {
          const theta = (k / 64) * Math.PI * 2;
          const px = arc.x + Math.cos(theta) * arc.rx;
          const py = arc.y + Math.sin(theta) * arc.ry;
          const dist = Math.hypot(px - cx, py - cy) + arc.halfLw;
          if (dist > maxDist) maxDist = dist;
        }
      }
    }
  }
  return maxDist;
}

function buildStandardView(
  floor: FloorNumber,
  opts: {
    readonly steleBraziers?: readonly SteleBrazierRenderItem[];
    readonly patrolLanterns?: readonly PatrolLanternRenderItem[];
  } = {},
): DungeonRenderView {
  const width = 11;
  const height = 9;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      cells.push({
        x,
        y,
        walkable: !isBorder,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      });
    }
  }
  return {
    floor,
    width,
    height,
    playerX: Number.NaN,
    playerY: Number.NaN,
    cells,
    ...(opts.steleBraziers !== undefined ? { steleBraziers: opts.steleBraziers } : {}),
    ...(opts.patrolLanterns !== undefined ? { patrolLanterns: opts.patrolLanterns } : {}),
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

describe('Commit 144 — 2F「残碑回廊」Visual Upgrade & Non-Grid Lookup', () => {
  it('1. [WORLD-AUD-5.6][P2] renders beacons and Pass-3 light pools on irregular/non-grid 2F views (width=4.5, negative x=-1) matching 3F patrolLanterns while guarding grid lookup bounds', () => {
    const p2 = FLOOR_THEMES[2].palette;

    // Irregular non-grid 2F view: non-integer width (4.5) and negative/offset cell coordinates (-1..5, -1..3)
    const irregularCells: DungeonRenderCell[] = [];
    for (let y = -1; y <= 3; y += 1) {
      for (let x = -1; x <= 5; x += 1) {
        const isWall = x === 5 && y === 3;
        irregularCells.push({
          x,
          y,
          walkable: !isWall,
          fog: x === 4 && y === 2 ? 'explored' : x === 3 && y === 3 ? 'hidden' : 'visible',
          marker: 'none',
          hasLantern: false,
        });
      }
    }

    const baseIrregular: DungeonRenderView = {
      floor: 2,
      width: 4.5,
      height: 4.5,
      playerX: Number.NaN,
      playerY: Number.NaN,
      cells: irregularCells,
    };

    const vpOpts = { skipPlayerToken: true, cameraX: 1, cameraY: 1 } as const;

    // Reference: 3F patrolLantern at (-1, 1) on the same irregular view emits both beacon + Pass-3 light pool
    const patrolRec = createRecordingCtx();
    drawDungeonViewport(
      patrolRec.ctx,
      { ...baseIrregular, patrolLanterns: [{ x: -1, y: 1, lightRadius: 4 }] },
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      vpOpts,
    );
    expect(patrolRec.getSaveDepth()).toBe(0);
    const patrolLightOps = patrolRec.ops.filter(
      (o) => o.compositeOp === 'lighter' && (o.op === 'fill' || o.op === 'drawImage'),
    );
    expect(patrolLightOps.length).toBeGreaterThanOrEqual(2);

    // 2F lit brazier at negative (-1, 1) AND beyond non-integer width (5, 1) MUST render BOTH beacons & Pass-3 light pools!
    const litIrregularRec = createRecordingCtx();
    drawDungeonViewport(
      litIrregularRec.ctx,
      {
        ...baseIrregular,
        steleBraziers: [
          { x: -1, y: 1, state: 'lit', turnsRemaining: 5, lightRadius: 5 },
          { x: 5, y: 1, state: 'unlit' },
          { x: 4, y: 2, state: 'spent' },
          // Fail-closed targets: hidden cell (3,3), wall cell (5,3), nonexistent cell (99,99), non-integer (1.5, 1)
          { x: 3, y: 3, state: 'lit', turnsRemaining: 5 },
          { x: 5, y: 3, state: 'lit', turnsRemaining: 5 },
          { x: 99, y: 99, state: 'lit', turnsRemaining: 5 },
          { x: 1.5, y: 1, state: 'lit', turnsRemaining: 5 },
        ],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      vpOpts,
    );
    expect(litIrregularRec.getSaveDepth()).toBe(0);
    expect(litIrregularRec.ctx.globalAlpha).toBe(1);

    // Negative (-1, 1) lit brazier emitted Pass-2c bright flame core AND Pass-3 walkable+wall lighter pools (2 ops total)
    expect(litIrregularRec.styles).toContain(p2.lanternCoreBright);
    const brazierLightOps = litIrregularRec.ops.filter(
      (o) => o.compositeOp === 'lighter' && (o.op === 'fill' || o.op === 'drawImage'),
    );
    expect(brazierLightOps).toHaveLength(2);

    // Out-of-nominal-width (5, 1) unlit brazier emitted Pass-2c moonlit rim + frost-jade crystal
    expect(
      litIrregularRec.ops.filter((o) => o.op === 'fill' && o.style === p2.accentBright),
    ).toHaveLength(1);
    expect(litIrregularRec.styles).toContain(p2.wallRimColor);

    // Standard integer grid (useGridLookup === true) MUST still reject negative & OOB braziers without row wraparound
    const stdBaseRec = createRecordingCtx();
    drawDungeonViewport(
      stdBaseRec.ctx,
      buildStandardView(2),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    const stdOobRec = createRecordingCtx();
    drawDungeonViewport(
      stdOobRec.ctx,
      buildStandardView(2, {
        steleBraziers: [
          { x: -1, y: 2, state: 'lit', turnsRemaining: 5 },
          { x: 11, y: 2, state: 'lit', turnsRemaining: 5 },
          { x: 2, y: -1, state: 'unlit' },
          { x: 2, y: 9, state: 'spent' },
        ],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    expect(stdOobRec.ops).toEqual(stdBaseRec.ops);
  });

  it('2. [R99-Play-5] upgrades unlit brazier figure-ground contrast with wallRimColor (CR >= 8.0:1 on 2F floor) while preserving distinct 3-state signatures and bounds', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const floorBaseRgb = hexToRgb(p2.floorBase);
    const floorWashRgb = hexToRgb(p2.floorWash);
    const expFloorBaseRgb = blendRgb(hexToRgb(p2.abyssBg), floorBaseRgb, EXPLORED_FLOOR_FOG_ALPHA);
    const expFloorWashRgb = blendRgb(hexToRgb(p2.abyssBg), floorWashRgb, EXPLORED_FLOOR_FOG_ALPHA);

    const unlitVis = createRecordingCtx();
    drawSteleBrazierBeacon(unlitVis.ctx, 120, 120, 48, theme2, 'unlit', 0.25, 0, 'visible');
    const unlitExp = createRecordingCtx();
    drawSteleBrazierBeacon(unlitExp.ctx, 120, 120, 48, theme2, 'unlit', 0.25, 0, 'explored');

    expect(unlitVis.getSaveDepth()).toBe(0);
    expect(unlitExp.getSaveDepth()).toBe(0);
    expect(unlitVis.forbiddenCalls).toEqual([]);
    expect(extractUniqueRgba(unlitVis.styles)).toEqual([]);

    // Outer stepped pedestal rim MUST stroke with high-contrast wallRimColor (#BCC3CA)
    const rimVisStroke = unlitVis.ops.find((o) => o.op === 'stroke' && o.style === p2.wallRimColor);
    const rimExpStroke = unlitExp.ops.find((o) => o.op === 'stroke' && o.style === p2.wallRimColor);
    expect(rimVisStroke, 'unlit visible outer pedestal rim must use wallRimColor').toBeDefined();
    expect(rimExpStroke, 'unlit explored outer pedestal rim must use wallRimColor').toBeDefined();

    const visRimAlpha = rimVisStroke?.alpha ?? 0;
    const expRimAlpha = rimExpStroke?.alpha ?? 0;
    expect(compositedContrast(p2.wallRimColor, visRimAlpha, floorBaseRgb)).toBeGreaterThanOrEqual(8.0);
    expect(compositedContrast(p2.wallRimColor, visRimAlpha, floorWashRgb)).toBeGreaterThanOrEqual(8.0);
    expect(compositedContrast(p2.wallRimColor, expRimAlpha, expFloorBaseRgb)).toBeGreaterThanOrEqual(4.5);
    expect(compositedContrast(p2.wallRimColor, expRimAlpha, expFloorWashRgb)).toBeGreaterThanOrEqual(4.5);
    for (const [mode, matrix] of CVD_MATRICES) {
      expect(
        compositedCvdContrast(p2.wallRimColor, visRimAlpha, floorWashRgb, matrix),
        `unlit visible wallRimColor [${mode}] >= 8.0`,
      ).toBeGreaterThanOrEqual(8.0);
      expect(
        compositedCvdContrast(p2.wallRimColor, expRimAlpha, expFloorWashRgb, matrix),
        `unlit explored wallRimColor [${mode}] >= 4.5`,
      ).toBeGreaterThanOrEqual(4.5);
    }

    // Dormant interactive frost-jade hearth crystal + central moonlit pilot spark, ZERO flame tokens
    expect(unlitVis.ops.filter((o) => o.op === 'fill' && o.style === p2.accentBright)).toHaveLength(1);
    expect(unlitVis.styles).toContain(PALETTE.textPrimary);
    expect(unlitVis.styles).not.toContain(p2.lanternCorePrimary);
    expect(unlitVis.styles).not.toContain(p2.lanternCoreBright);
    expect(unlitVis.styles).not.toContain(p2.lanternCoreMuted);

    // Distinct from lit (no Pass-3 light pool for unlit)
    const vpUnlit = createRecordingCtx();
    drawDungeonViewport(
      vpUnlit.ctx,
      buildStandardView(2, { steleBraziers: [{ x: 5, y: 4, state: 'unlit' }] }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    expect(vpUnlit.ops.some((o) => o.compositeOp === 'lighter')).toBe(false);

    // Bounds <= 0.42 * tileSize across all tile sizes
    for (const ts of [10, 16, 24, 48, 64] as const) {
      const rec = createRecordingCtx();
      drawSteleBrazierBeacon(rec.ctx, 100, 100, ts, theme2, 'unlit', 0, 0, 'visible');
      expect(measureMaxRadiusFromCenter(rec, 100, 100)).toBeLessThanOrEqual(0.42 * ts + 1e-6);
    }

    // Palette guard fails closed if wallRimColor is missing/empty
    const brokenTheme = {
      ...theme2,
      palette: { ...theme2.palette, wallRimColor: '' },
    };
    const brokenRec = createRecordingCtx();
    drawSteleBrazierBeacon(brokenRec.ctx, 100, 100, 48, brokenTheme, 'unlit', 0, 0, 'visible');
    expect(brokenRec.ops).toHaveLength(0);
  });

  it('3. satisfies WCAG 1.4.11 (>= 3.0:1) for spent broken rim in BOTH visible & explored fog AND explored lit static embers with zero time animation', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const floorBaseRgb = hexToRgb(p2.floorBase);
    const floorWashRgb = hexToRgb(p2.floorWash);
    const wallShadowRgb = hexToRgb(p2.wallShadowInk);
    const expFloorBaseRgb = blendRgb(hexToRgb(p2.abyssBg), floorBaseRgb, EXPLORED_FLOOR_FOG_ALPHA);
    const expFloorWashRgb = blendRgb(hexToRgb(p2.abyssBg), floorWashRgb, EXPLORED_FLOOR_FOG_ALPHA);

    // 3a. 'spent' broken rim segments + recessed ash ring
    const spentVis = createRecordingCtx();
    drawSteleBrazierBeacon(spentVis.ctx, 100, 100, 48, theme2, 'spent', 0.2, 0, 'visible');
    const spentExpA = createRecordingCtx();
    drawSteleBrazierBeacon(spentExpA.ctx, 100, 100, 48, theme2, 'spent', 0.0, 0, 'explored');
    const spentExpB = createRecordingCtx();
    drawSteleBrazierBeacon(spentExpB.ctx, 100, 100, 48, theme2, 'spent', 1.93, 0, 'explored');

    expect(spentExpA.ops).toEqual(spentExpB.ops);
    expect(spentVis.styles).not.toContain(p2.wallRimColor);
    expect(spentVis.styles).not.toContain(p2.accentBright);
    expect(spentVis.styles).not.toContain(p2.lanternCorePrimary);

    const spentVisStrongStrokes = spentVis.ops.filter(
      (o) => o.op === 'stroke' && o.style === p2.wallTrimStrong,
    );
    const spentExpStrongStrokes = spentExpA.ops.filter(
      (o) => o.op === 'stroke' && o.style === p2.wallTrimStrong,
    );
    // Both 3 broken rim segments (high alpha) AND recessed ash ring (moderate alpha) use wallTrimStrong
    expect(spentVisStrongStrokes.length).toBeGreaterThanOrEqual(2);
    expect(spentExpStrongStrokes.length).toBeGreaterThanOrEqual(2);

    const visRimAlpha = Math.max(...spentVisStrongStrokes.map((o) => o.alpha ?? 0));
    const expRimAlpha = Math.max(...spentExpStrongStrokes.map((o) => o.alpha ?? 0));
    expect(compositedContrast(p2.wallTrimStrong, visRimAlpha, floorBaseRgb)).toBeGreaterThanOrEqual(4.9);
    expect(compositedContrast(p2.wallTrimStrong, visRimAlpha, floorWashRgb)).toBeGreaterThanOrEqual(4.9);
    expect(compositedContrast(p2.wallTrimStrong, expRimAlpha, expFloorBaseRgb)).toBeGreaterThanOrEqual(3.0);
    expect(compositedContrast(p2.wallTrimStrong, expRimAlpha, expFloorWashRgb)).toBeGreaterThanOrEqual(3.0);
    for (const [mode, matrix] of CVD_MATRICES) {
      expect(
        compositedCvdContrast(p2.wallTrimStrong, visRimAlpha, floorWashRgb, matrix),
        `spent visible rim [${mode}] >= 4.5`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        compositedCvdContrast(p2.wallTrimStrong, expRimAlpha, expFloorWashRgb, matrix),
        `spent explored rim [${mode}] >= 3.0`,
      ).toBeGreaterThanOrEqual(3.0);
    }

    // 3b. 'lit' in 'explored' fog: static embers with zero time animation clearing >= 3.0:1 WCAG 1.4.11
    const litExpA = createRecordingCtx();
    drawSteleBrazierBeacon(litExpA.ctx, 100, 100, 48, theme2, 'lit', 0.0, 2, 'explored');
    const litExpB = createRecordingCtx();
    drawSteleBrazierBeacon(litExpB.ctx, 100, 100, 48, theme2, 'lit', 1.73, 2, 'explored');

    expect(litExpA.getSaveDepth()).toBe(0);
    expect(litExpA.ops, 'explored lit embers must have zero time animation').toEqual(litExpB.ops);

    const litExpEmberOps = litExpA.ops.filter(
      (o) =>
        o.op === 'fill' &&
        (o.style === p2.lanternCorePrimary || o.style === p2.lanternCoreBright),
    );
    expect(litExpEmberOps.length).toBeGreaterThanOrEqual(1);
    const bestEmber = litExpEmberOps.reduce((acc, cur) =>
      (cur.alpha ?? 0) > (acc.alpha ?? 0) ? cur : acc,
    );
    const emberStyle = bestEmber.style ?? p2.lanternCorePrimary;
    const emberAlpha = bestEmber.alpha ?? 0;

    // Must remain dimmed explored memory (< 0.85) while clearing >= 3.0:1 across all grounds & CVD modes
    expect(emberAlpha).toBeLessThan(0.85);
    expect(compositedContrast(emberStyle, emberAlpha, expFloorBaseRgb)).toBeGreaterThanOrEqual(3.0);
    expect(compositedContrast(emberStyle, emberAlpha, expFloorWashRgb)).toBeGreaterThanOrEqual(3.0);
    expect(compositedContrast(emberStyle, emberAlpha, wallShadowRgb)).toBeGreaterThanOrEqual(3.0);
    for (const [mode, matrix] of CVD_MATRICES) {
      expect(
        compositedCvdContrast(emberStyle, emberAlpha, expFloorWashRgb, matrix),
        `explored lit ember [${mode}] >= 3.0`,
      ).toBeGreaterThanOrEqual(3.0);
      expect(
        compositedCvdContrast(emberStyle, emberAlpha, wallShadowRgb, matrix),
        `explored lit ember over coal bed [${mode}] >= 3.0`,
      ).toBeGreaterThanOrEqual(3.0);
    }
  });

  it('4. [WORLD-VIS-2F] enriches 2F vignette with cold silver-jade mist stops (accentMid/accentDark) while keeping 1F/3F/4F/5F untouched, zero WITH_ALPHA_CACHE churn, zero static rebakes, and saveDepth === 0', () => {
    const p2 = FLOOR_THEMES[2].palette;
    const expectedF2MistMid = withAlpha(p2.accentMid, 0.035);
    const expectedF2MistDark = withAlpha(p2.accentDark, 0.12);

    // 4a. Direct fallback path (no DOM): capture vignette radial gradient stops across all 5 floors
    const vignetteByFloor = new Map<FloorNumber, readonly string[]>();
    for (const floor of [1, 2, 3, 4, 5] as const) {
      disposeTileCaches();
      const rec = createRecordingCtx();
      drawDungeonViewport(rec.ctx, buildStandardView(floor), VIEWPORT.width, VIEWPORT.height, 0, {
        skipPlayerToken: true,
      });
      expect(rec.getSaveDepth(), `${floor}F direct saveDepth === 0`).toBe(0);
      expect(rec.ctx.globalAlpha).toBe(1);
      const vig = rec.gradients.find(
        (g) => g.kind === 'radial' && g.r0 > 0 && g.x0 === VIEWPORT.width * 0.5 && g.y0 === VIEWPORT.height * 0.5,
      );
      expect(vig, `${floor}F vignette radial gradient must exist`).toBeDefined();
      vignetteByFloor.set(floor, vig?.stops ?? []);
    }

    const f2Stops = vignetteByFloor.get(2) ?? [];
    expect(f2Stops.some((s) => s.includes(expectedF2MistMid)), '2F vignette must include cold silver-jade accentMid mist band').toBe(true);
    expect(f2Stops.some((s) => s.includes(expectedF2MistDark)), '2F vignette must include deep cloister accentDark mist band').toBe(true);

    // Floors 1, 3, 4, 5 remain 100% untouched (no 2F mist tokens and bit-exact expected stops)
    for (const floor of [1, 3, 4, 5] as const) {
      const p = FLOOR_THEMES[floor].palette;
      const stops = vignetteByFloor.get(floor) ?? [];
      expect(stops.some((s) => s.includes(withAlpha(p.accentMid, 0.035))), `${floor}F must stay untouched`).toBe(false);
      expect(stops.some((s) => s.includes(withAlpha(p.accentDark, 0.12))), `${floor}F must stay untouched`).toBe(false);
      if (floor === 5) {
        expect(stops).toEqual([
          `0:${withAlpha(p.abyssBg, 0)}`,
          `0.64:${withAlpha(p.wallFace, 0.14)}`,
          `0.86:${withAlpha(p.abyssBg, 0.38)}`,
          `1:${withAlpha(p.abyssBg, 0.66)}`,
        ]);
      } else {
        expect(stops).toEqual([
          `0:${withAlpha(p.abyssBg, 0)}`,
          `0.62:${withAlpha(p.abyssBg, 0.08)}`,
          `0.86:${withAlpha(p.abyssBg, 0.34)}`,
          `1:${withAlpha(p.abyssBg, 0.62)}`,
        ]);
      }
    }

    // 4b. Mist veil stays strictly dark over 2F floor stone (L <= 0.022, textMuted >= 4.5:1)
    const floorWashRgb = hexToRgb(p2.floorWash);
    const mistMidBlended = blendRgb(hexToRgb(p2.accentMid), floorWashRgb, 0.035);
    const mistDarkBlended = blendRgb(hexToRgb(p2.accentDark), floorWashRgb, 0.12);
    expect(rgbLuminance(mistMidBlended)).toBeLessThanOrEqual(0.022);
    expect(rgbLuminance(mistDarkBlended)).toBeLessThanOrEqual(0.022);
    expect(lumContrast(rgbLuminance(hexToRgb(PALETTE.textMuted)), rgbLuminance(mistMidBlended))).toBeGreaterThanOrEqual(4.5);

    // 4c. Cached offscreen path (spy DOM): identical 2F cold-mist stops, 0 staticCanvas rebakes & 0 WITH_ALPHA_CACHE churn across animated frames
    disposeTileCaches();
    activeDom = installSpyDom();
    const main = createRecordingCtx();
    const base2F = buildStandardView(2, {
      steleBraziers: [{ x: 5, y: 4, state: 'unlit' }],
    });
    drawDungeonViewport(main.ctx, base2F, VIEWPORT.width, VIEWPORT.height, 0, {
      skipPlayerToken: true,
    });
    expect(main.getSaveDepth()).toBe(0);

    const staticCanvas = activeDom.findStaticCanvas();
    const vignetteCanvas = activeDom.findVignetteCanvas();
    expect(staticCanvas).toBeDefined();
    expect(vignetteCanvas).toBeDefined();

    const cachedVig = vignetteCanvas?.handle.gradients.find(
      (g) => g.kind === 'radial' && g.r0 > 0,
    );
    expect(cachedVig?.stops).toEqual(f2Stops);

    // Subsequent animated frames across unlit -> lit -> spent MUST incur 0 staticCanvas & 0 vignetteCanvas redraws, and identical rgba token set
    const transitions: readonly { readonly t: number; readonly state: SteleBrazierRenderState }[] = [
      { t: 0.15, state: 'lit' },
      { t: 0.62, state: 'lit' },
      { t: 1.44, state: 'lit' },
      { t: 2.1, state: 'spent' },
      { t: 2.6, state: 'unlit' },
    ];
    let refLitRgba: string[] | null = null;
    for (const step of transitions) {
      staticCanvas?.handle.reset();
      vignetteCanvas?.handle.reset();
      main.reset();
      drawDungeonViewport(
        main.ctx,
        {
          ...base2F,
          cells: base2F.cells.map((c) => ({ ...c })),
          steleBraziers: [
            step.state === 'lit'
              ? { x: 5, y: 4, state: 'lit', turnsRemaining: 5 }
              : { x: 5, y: 4, state: step.state },
          ],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        step.t,
        { skipPlayerToken: true },
      );
      expect(main.getSaveDepth()).toBe(0);
      expect(staticCanvas?.handle.counts.fillRect, `t=${step.t}: 0 static rebakes`).toBe(0);
      expect(staticCanvas?.handle.counts.fill, `t=${step.t}: 0 static fills`).toBe(0);
      expect(vignetteCanvas?.handle.counts.fillRect, `t=${step.t}: 0 vignette rebakes`).toBe(0);

      if (step.state === 'lit') {
        const rgba = extractUniqueRgba(main.styles);
        if (refLitRgba === null) {
          refLitRgba = rgba;
        } else {
          expect(rgba, `t=${step.t}: 0 WITH_ALPHA_CACHE churn`).toEqual(refLitRgba);
        }
      }
    }
  });
});
