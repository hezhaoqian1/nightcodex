import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { VIEWPORT, type FogState } from '../src/render/coords';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import { PALETTE } from '../src/render/palette';
import {
  disposeTileCaches,
  drawDungeonViewport,
  drawSteleBrazierBeacon,
  type DungeonRenderCell,
  type DungeonRenderView,
  type SteleBrazierRenderItem,
  type SteleBrazierRenderState,
} from '../src/render/tiles';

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
  readonly startAngle: number;
  readonly endAngle: number;
  readonly halfLw: number;
}

interface RecordedOp {
  readonly op: 'save' | 'restore' | 'clip' | 'fill' | 'stroke' | 'fillRect' | 'clearRect' | 'drawImage';
  readonly style?: string;
  readonly alpha?: number;
  readonly compositeOp?: string;
  readonly lineWidth?: number;
  readonly radius?: number;
  readonly arcSpan?: number;
}

interface RecordingCtxOptions {
  readonly initialAlpha?: number;
  readonly nonSnapshottingSaveRestore?: boolean;
  readonly throwOnStrokeAfter?: number;
  readonly hostileGlobalAlpha?: 'readonly-getter' | 'throwing-getter-and-setter' | 'throwing-setter-only';
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly styles: string[];
  readonly points: RecordedPoint[];
  readonly arcs: RecordedArc[];
  readonly counts: {
    save: number;
    restore: number;
    fill: number;
    stroke: number;
  };
  readonly getSaveDepth: () => number;
  readonly getMinSaveDepth: () => number;
}

function createRecordingCtx(opts: RecordingCtxOptions = {}): RecordingCtxHandle {
  const ops: RecordedOp[] = [];
  const styles: string[] = [];
  const points: RecordedPoint[] = [];
  const arcs: RecordedArc[] = [];
  const counts = { save: 0, restore: 0, fill: 0, stroke: 0 };

  let saveDepth = 0;
  let minSaveDepth = 0;
  let strokeCounter = 0;
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let globalAlpha = opts.initialAlpha ?? 1;
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;

  let pendingPoints: { x: number; y: number }[] = [];
  let pendingArcs: {
    x: number;
    y: number;
    rx: number;
    ry: number;
    startAngle: number;
    endAngle: number;
  }[] = [];

  const stack: {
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
  }[] = [];

  const toStyleLabel = (value: unknown): string => {
    if (typeof value === 'string') {
      return value;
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
        arcs.push({
          x: a.x,
          y: a.y,
          rx: a.rx,
          ry: a.ry,
          startAngle: a.startAngle,
          endAngle: a.endAngle,
          halfLw,
        });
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
      if (snap !== undefined && opts.nonSnapshottingSaveRestore !== true) {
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
    rect: (): void => {},
    clip: (): void => {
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
    arc: (x: number, y: number, r: number, startAngle: number, endAngle: number): void => {
      pendingArcs.push({
        x: tx + x * sx,
        y: ty + y * sy,
        rx: Math.abs(r * sx),
        ry: Math.abs(r * sy),
        startAngle,
        endAngle,
      });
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
        ...(lastArc !== undefined
          ? {
              radius: Math.max(lastArc.rx, lastArc.ry),
              arcSpan: Math.abs(lastArc.endAngle - lastArc.startAngle),
            }
          : {}),
      });
    },
    stroke: (): void => {
      strokeCounter += 1;
      if (opts.throwOnStrokeAfter !== undefined && strokeCounter > opts.throwOnStrokeAfter) {
        throw new Error('simulated stroke failure');
      }
      counts.stroke += 1;
      const label = toStyleLabel(strokeStyle);
      styles.push(label);
      commitGeometry(true);
      const lastArc = pendingArcs[pendingArcs.length - 1];
      ops.push({
        op: 'stroke',
        style: label,
        alpha: globalAlpha,
        compositeOp: globalCompositeOperation,
        lineWidth,
        ...(lastArc !== undefined
          ? {
              radius: Math.max(lastArc.rx, lastArc.ry),
              arcSpan: Math.abs(lastArc.endAngle - lastArc.startAngle),
            }
          : {}),
      });
    },
    fillRect: (): void => {
      const label = toStyleLabel(fillStyle);
      styles.push(label);
      ops.push({ op: 'fillRect', style: label, alpha: globalAlpha, compositeOp: globalCompositeOperation });
    },
    clearRect: (): void => {
      ops.push({ op: 'clearRect' });
    },
    createRadialGradient: () => ({
      addColorStop: (_offset: number, color: string): void => {
        styles.push(color);
      },
    }),
    createLinearGradient: () => ({
      addColorStop: (_offset: number, color: string): void => {
        styles.push(color);
      },
    }),
  };

  if (opts.hostileGlobalAlpha === 'readonly-getter') {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => globalAlpha,
    });
  } else if (opts.hostileGlobalAlpha === 'throwing-getter-and-setter') {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => {
        throw new Error('simulated globalAlpha get failure');
      },
      set: () => {
        throw new Error('simulated globalAlpha set failure');
      },
    });
  } else if (opts.hostileGlobalAlpha === 'throwing-setter-only') {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => globalAlpha,
      set: () => {
        throw new Error('simulated globalAlpha set failure');
      },
    });
  } else {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => globalAlpha,
      set: (v: number) => {
        globalAlpha = v;
      },
    });
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    styles,
    points,
    arcs,
    counts,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
  };
}

function measureMaxRadiusFromCenter(handle: RecordingCtxHandle, cx: number, cy: number): number {
  let maxDist = 0;
  for (let i = 0; i < handle.points.length; i += 1) {
    const pt = handle.points[i];
    if (pt !== undefined) {
      const dist = Math.hypot(pt.x - cx, pt.y - cy) + pt.halfLw;
      if (dist > maxDist) {
        maxDist = dist;
      }
    }
  }
  for (let i = 0; i < handle.arcs.length; i += 1) {
    const arc = handle.arcs[i];
    if (arc !== undefined) {
      if (Math.abs(arc.rx - arc.ry) < 1e-9) {
        const dist = Math.hypot(arc.x - cx, arc.y - cy) + arc.rx + arc.halfLw;
        if (dist > maxDist) {
          maxDist = dist;
        }
      } else {
        for (let k = 0; k < 64; k += 1) {
          const theta = (k / 64) * Math.PI * 2;
          const px = arc.x + Math.cos(theta) * arc.rx;
          const py = arc.y + Math.sin(theta) * arc.ry;
          const dist = Math.hypot(px - cx, py - cy) + arc.halfLw;
          if (dist > maxDist) {
            maxDist = dist;
          }
        }
      }
    }
  }
  return maxDist;
}

function measureVerticalSpan(handle: RecordingCtxHandle): number {
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < handle.points.length; i += 1) {
    const pt = handle.points[i];
    if (pt !== undefined) {
      if (pt.y - pt.halfLw < minY) minY = pt.y - pt.halfLw;
      if (pt.y + pt.halfLw > maxY) maxY = pt.y + pt.halfLw;
    }
  }
  for (let i = 0; i < handle.arcs.length; i += 1) {
    const arc = handle.arcs[i];
    if (arc !== undefined) {
      if (arc.y - arc.ry - arc.halfLw < minY) minY = arc.y - arc.ry - arc.halfLw;
      if (arc.y + arc.ry + arc.halfLw > maxY) maxY = arc.y + arc.ry + arc.halfLw;
    }
  }
  return Number.isFinite(minY) && Number.isFinite(maxY) ? maxY - minY : 0;
}

type Rgb = readonly [number, number, number];
type CvdMat = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

const MACHADO_CVD_MODES: readonly (readonly [string, CvdMat])[] = [
  [
    'Protanopia',
    [
      [0.152286, 1.052583, -0.204868],
      [0.114503, 0.786281, 0.099216],
      [-0.003882, -0.048116, 1.051998],
    ],
  ],
  [
    'Deuteranopia',
    [
      [0.367322, 0.860646, -0.227968],
      [0.280085, 0.672501, 0.047413],
      [-0.01182, 0.04294, 0.968881],
    ],
  ],
  [
    'Tritanopia',
    [
      [1.255528, -0.076749, -0.178779],
      [-0.078411, 0.930809, 0.147602],
      [0.004733, 0.691367, 0.3039],
    ],
  ],
];

function hexToRgb(hex: string): Rgb {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

function linearizeChannel(channel: number): number {
  const v = channel / 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function rgbLuminance(rgb: Rgb): number {
  return (
    0.2126 * linearizeChannel(rgb[0]) +
    0.7152 * linearizeChannel(rgb[1]) +
    0.0722 * linearizeChannel(rgb[2])
  );
}

function cvdLuminance(rgb: Rgb, mat: CvdMat): number {
  const lr = linearizeChannel(rgb[0]);
  const lg = linearizeChannel(rgb[1]);
  const lb = linearizeChannel(rgb[2]);
  const clamp = (v: number): number => Math.max(0, Math.min(1, v));
  const nr = clamp(mat[0][0] * lr + mat[0][1] * lg + mat[0][2] * lb);
  const ng = clamp(mat[1][0] * lr + mat[1][1] * lg + mat[1][2] * lb);
  const nb = clamp(mat[2][0] * lr + mat[2][1] * lg + mat[2][2] * lb);
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function blendRgb(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}

function contrastRatio(l1: number, l2: number): number {
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function build2FView(steleBraziers: readonly SteleBrazierRenderItem[]): DungeonRenderView {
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
    floor: 2,
    width,
    height,
    playerX: Number.NaN,
    playerY: Number.NaN,
    cells,
    steleBraziers,
  };
}

afterEach(() => {
  disposeTileCaches();
});

describe('Commit 164 [WORLD-VIS-2F-BRAZIER-IDLE] — 2F unlit stele brazier cool silver-jade slow beckon idle pulse', () => {
  it('1. animates visible unlit brazier smoothly between t=0 and t=0.72 (outer mist halo, twin beckon arcs, hearth glow/crystal, moonlit pilot spark) with zero warm-amber confusion', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const tileSize = 48;
    const r = tileSize * 0.25;

    // idx=0: t=2.14 -> trough (sin ≈ -1, pulse ≈ 0), t=0 -> mid (pulse = 0.5), t=0.72 -> peak (sin ≈ +1, pulse ≈ 1)
    const recTrough = createRecordingCtx();
    drawSteleBrazierBeacon(recTrough.ctx, 120, 120, tileSize, theme2, 'unlit', 2.14, 0, 'visible');
    const recT0 = createRecordingCtx();
    drawSteleBrazierBeacon(recT0.ctx, 120, 120, tileSize, theme2, 'unlit', 0, 0, 'visible');
    const recT72 = createRecordingCtx();
    drawSteleBrazierBeacon(recT72.ctx, 120, 120, tileSize, theme2, 'unlit', 0.72, 0, 'visible');
    const recIdx1 = createRecordingCtx();
    drawSteleBrazierBeacon(recIdx1.ctx, 120, 120, tileSize, theme2, 'unlit', 0, 1, 'visible');

    expect(recT0.getSaveDepth()).toBe(0);
    expect(recT72.getSaveDepth()).toBe(0);

    // Must produce observable live difference between t=0 and t=0.72 (fixes R12 16787 changedPx=0)
    expect(recT0.ops).not.toEqual(recT72.ops);
    // Distinct per-brazier phase offset so multiple unlit braziers breathe asynchronously
    expect(recT0.ops).not.toEqual(recIdx1.ops);

    // Outer soft cool silver-jade mist halo (p.accentMid fill with radius >= 1.10*r)
    const getOuterHalo = (rec: RecordingCtxHandle): RecordedOp | undefined =>
      rec.ops.find(
        (o) => o.op === 'fill' && o.style === p2.accentMid && (o.radius ?? 0) > r * 1.05,
      );
    const haloTrough = getOuterHalo(recTrough);
    const haloT0 = getOuterHalo(recT0);
    const haloT72 = getOuterHalo(recT72);
    expect(haloTrough, 'visible unlit must emit outer cool mist halo at trough').toBeDefined();
    expect(haloT0, 'visible unlit must emit outer cool mist halo at t=0').toBeDefined();
    expect(haloT72, 'visible unlit must emit outer cool mist halo at t=0.72').toBeDefined();
    expect(haloTrough?.alpha ?? 0).toBeLessThan(haloT0?.alpha ?? 0);
    expect(haloT0?.alpha ?? 0).toBeLessThan(haloT72?.alpha ?? 0);
    expect(haloTrough?.radius ?? 0).toBeLessThan(haloT0?.radius ?? 0);
    expect(haloT0?.radius ?? 0).toBeLessThan(haloT72?.radius ?? 0);
    // Restrained alpha envelope (<= 0.05 co-budgeted with 2F mist + vignette so 3-layer Machado Protanopia CR(foeOchre) stays >= 4.5:1)
    expect(haloT72?.alpha ?? 1).toBeLessThanOrEqual(0.05);

    // Outer fine beckoning contour arcs (exact twin symmetric partial arcs outside opaque pedestal)
    const getOuterArcs = (rec: RecordingCtxHandle): RecordedOp[] =>
      rec.ops.filter(
        (o) => o.op === 'stroke' && o.style === p2.accentBright && (o.radius ?? 0) > r * 1.05,
      );
    const arcsTrough = getOuterArcs(recTrough);
    const arcsT0 = getOuterArcs(recT0);
    const arcsT72 = getOuterArcs(recT72);
    expect(arcsTrough, 'visible unlit must emit exactly 2 outer beckoning contour arcs').toHaveLength(2);
    expect(arcsT0).toHaveLength(2);
    expect(arcsT72).toHaveLength(2);
    for (const a of [...arcsTrough, ...arcsT0, ...arcsT72]) {
      expect(a.arcSpan ?? Math.PI * 2, 'partial beckoning arc must stay < PI (distinct from lit full 2*PI ring)').toBeLessThan(Math.PI);
      expect(a.radius ?? 0, 'outer beckoning arc must clear opaque stone pedestal').toBeGreaterThanOrEqual(r * 1.09);
    }
    expect(arcsTrough[0]?.alpha ?? 0).toBeLessThan(arcsT0[0]?.alpha ?? 0);
    expect(arcsT0[0]?.alpha ?? 0).toBeLessThan(arcsT72[0]?.alpha ?? 0);
    expect(arcsTrough[0]?.radius ?? 0).toBeLessThan(arcsT0[0]?.radius ?? 0);
    expect(arcsT0[0]?.radius ?? 0).toBeLessThan(arcsT72[0]?.radius ?? 0);

    // Hearth frost-jade mist glow (p.accentMid fill with radius ~ 0.44*r) breathes gently
    const getHearthGlow = (rec: RecordingCtxHandle): RecordedOp | undefined =>
      rec.ops.find(
        (o) => o.op === 'fill' && o.style === p2.accentMid && (o.radius ?? 999) < r * 0.6,
      );
    const glowTrough = getHearthGlow(recTrough);
    const glowT0 = getHearthGlow(recT0);
    const glowT72 = getHearthGlow(recT72);
    expect(glowTrough).toBeDefined();
    expect(glowT0).toBeDefined();
    expect(glowT72).toBeDefined();
    expect(glowTrough?.alpha ?? 0).toBeLessThan(glowT0?.alpha ?? 0);
    expect(glowT0?.alpha ?? 0).toBeLessThan(glowT72?.alpha ?? 0);

    // Hearth frost-jade crystal (p.accentBright fill): EXACTLY 1 fill (preserves legacy fill-count contract) & breathes in [0.90, 1.00]
    const crystalFillsTrough = recTrough.ops.filter((o) => o.op === 'fill' && o.style === p2.accentBright);
    const crystalFillsT0 = recT0.ops.filter((o) => o.op === 'fill' && o.style === p2.accentBright);
    const crystalFillsT72 = recT72.ops.filter((o) => o.op === 'fill' && o.style === p2.accentBright);
    expect(crystalFillsTrough).toHaveLength(1);
    expect(crystalFillsT0).toHaveLength(1);
    expect(crystalFillsT72).toHaveLength(1);
    expect(crystalFillsTrough[0]?.alpha ?? 0).toBeGreaterThanOrEqual(0.899);
    expect(crystalFillsTrough[0]?.alpha ?? 0).toBeLessThan(crystalFillsT0[0]?.alpha ?? 0);
    expect(crystalFillsT0[0]?.alpha ?? 0).toBeLessThan(crystalFillsT72[0]?.alpha ?? 0);

    // Central moonlit pilot spark (PALETTE.textPrimary fill): both alpha and radius breathe with beckonPulse
    const sparkTrough = recTrough.ops.find((o) => o.op === 'fill' && o.style === PALETTE.textPrimary);
    const sparkT0 = recT0.ops.find((o) => o.op === 'fill' && o.style === PALETTE.textPrimary);
    const sparkT72 = recT72.ops.find((o) => o.op === 'fill' && o.style === PALETTE.textPrimary);
    expect(sparkTrough).toBeDefined();
    expect(sparkT0).toBeDefined();
    expect(sparkT72).toBeDefined();
    expect(sparkTrough?.alpha ?? 0).toBeLessThan(sparkT0?.alpha ?? 0);
    expect(sparkT0?.alpha ?? 0).toBeLessThan(sparkT72?.alpha ?? 0);
    expect(sparkTrough?.radius ?? 0).toBeLessThan(sparkT0?.radius ?? 0);
    expect(sparkT0?.radius ?? 0).toBeLessThan(sparkT72?.radius ?? 0);

    // Zero warm-amber flame tokens or lighter composite ops (clear cool silver-jade vs warm-amber separation)
    for (const rec of [recTrough, recT0, recT72]) {
      expect(rec.styles).not.toContain(p2.lanternCorePrimary);
      expect(rec.styles).not.toContain(p2.lanternCoreBright);
      expect(rec.styles).not.toContain(p2.lanternCoreMuted);
      expect(rec.ops.some((o) => o.compositeOp === 'lighter')).toBe(false);
    }
  });

  it('2. keeps explored unlit brazier 100% static with zero flicker across t=0 vs t=0.72 and omits visible beckoning rings', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const tileSize = 48;
    const r = tileSize * 0.25;

    const expT0 = createRecordingCtx();
    drawSteleBrazierBeacon(expT0.ctx, 120, 120, tileSize, theme2, 'unlit', 0, 0, 'explored');
    const expT72 = createRecordingCtx();
    drawSteleBrazierBeacon(expT72.ctx, 120, 120, tileSize, theme2, 'unlit', 0.72, 0, 'explored');
    const expT214Idx3 = createRecordingCtx();
    drawSteleBrazierBeacon(expT214Idx3.ctx, 120, 120, tileSize, theme2, 'unlit', 2.14, 3, 'explored');

    expect(expT0.getSaveDepth()).toBe(0);
    expect(expT0.ops, 'explored unlit t=0 vs t=0.72 must be 100% static').toEqual(expT72.ops);
    expect(expT0.ops, 'explored unlit must be invariant across t and idx').toEqual(expT214Idx3.ops);
    expect(expT0.arcs).toEqual(expT72.arcs);

    // No outer visible beckoning halo or outer beckoning contour arcs in explored fog memory
    expect(
      expT0.ops.some((o) => o.op === 'fill' && o.style === p2.accentMid && (o.radius ?? 0) > r * 1.05),
      'explored unlit must omit outer visible beckoning halo',
    ).toBe(false);
    expect(
      expT0.ops.some((o) => o.op === 'stroke' && o.style === p2.accentBright && (o.radius ?? 0) > r * 0.98),
      'explored unlit must omit outer visible beckoning contour arcs',
    ).toBe(false);

    // Hearth crystal remains dimmed (< 0.75) and single-fill
    const expCrystals = expT0.ops.filter((o) => o.op === 'fill' && o.style === p2.accentBright);
    expect(expCrystals).toHaveLength(1);
    expect(expCrystals[0]?.alpha ?? 1).toBeLessThan(0.75);
    expect(expCrystals[0]?.alpha ?? 0).toBeGreaterThan(0.5);
  });

  it('3. preserves 3-state live visual hierarchy (unlit cool slow beckon vs lit warm active flame vs spent static extinguished basin)', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;

    const spentT0 = createRecordingCtx();
    drawSteleBrazierBeacon(spentT0.ctx, 120, 120, 48, theme2, 'spent', 0, 0, 'visible');
    const spentT72 = createRecordingCtx();
    drawSteleBrazierBeacon(spentT72.ctx, 120, 120, 48, theme2, 'spent', 0.72, 0, 'visible');

    const unlitPeak = createRecordingCtx();
    drawSteleBrazierBeacon(unlitPeak.ctx, 120, 120, 48, theme2, 'unlit', 0.72, 0, 'visible');
    const litT0 = createRecordingCtx();
    drawSteleBrazierBeacon(litT0.ctx, 120, 120, 48, theme2, 'lit', 0, 0, 'visible');

    // Spent stays 100% static and extinguished with zero glow or crystal tokens
    expect(spentT0.ops, 'spent brazier must stay 100% static across time').toEqual(spentT72.ops);
    expect(spentT0.styles).not.toContain(p2.accentMid);
    expect(spentT0.styles).not.toContain(p2.accentBright);
    expect(spentT0.styles).not.toContain(PALETTE.textPrimary);
    expect(spentT0.styles).not.toContain(p2.lanternCorePrimary);
    expect(spentT0.styles).not.toContain(p2.lanternCoreBright);

    // Silhouette vertical hierarchy strictly holds even at unlit peak pulse: spent < unlit < lit
    expect(measureVerticalSpan(spentT0)).toBeLessThan(measureVerticalSpan(unlitPeak));
    expect(measureVerticalSpan(unlitPeak)).toBeLessThan(measureVerticalSpan(litT0));

    // Viewport Pass 3: only lit emits additive lighter light pool; unlit & spent emit 0 lighter ops
    const vpUnlit = createRecordingCtx();
    drawDungeonViewport(vpUnlit.ctx, build2FView([{ x: 5, y: 4, state: 'unlit' }]), VIEWPORT.width, VIEWPORT.height, 0.72, {
      skipPlayerToken: true,
    });
    const vpSpent = createRecordingCtx();
    drawDungeonViewport(vpSpent.ctx, build2FView([{ x: 5, y: 4, state: 'spent' }]), VIEWPORT.width, VIEWPORT.height, 0.72, {
      skipPlayerToken: true,
    });
    const vpLit = createRecordingCtx();
    drawDungeonViewport(
      vpLit.ctx,
      build2FView([{ x: 5, y: 4, state: 'lit', turnsRemaining: 5 }]),
      VIEWPORT.width,
      VIEWPORT.height,
      0.72,
      { skipPlayerToken: true },
    );

    expect(vpUnlit.ops.some((o) => o.compositeOp === 'lighter')).toBe(false);
    expect(vpSpent.ops.some((o) => o.compositeOp === 'lighter')).toBe(false);
    expect(vpLit.ops.some((o) => o.compositeOp === 'lighter')).toBe(true);
  });

  it('4. guarantees 0 WITH_ALPHA_CACHE churn, hostile globalAlpha exception safety, fail-closed non-finite guards, and clean source hygiene', () => {
    const theme2 = FLOOR_THEMES[2];

    // 4a. Zero WITH_ALPHA_CACHE / Map.set churn across 60 animated timestamps
    const setSpy = vi.spyOn(Map.prototype, 'set');
    const delSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (let i = 0; i < 60; i += 1) {
        const rec = createRecordingCtx({ initialAlpha: 0.85, nonSnapshottingSaveRestore: true });
        drawSteleBrazierBeacon(rec.ctx, 120, 120, 48, theme2, 'unlit', i * 0.13, i % 3, 'visible');
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.globalAlpha).toBeCloseTo(0.85, 6);
        expect(rec.styles.some((s) => s.startsWith('rgba(')), 'must never emit dynamic rgba() strings').toBe(false);
      }
      expect(setSpy, '60 animated unlit frames must cause 0 Map.set writes').not.toHaveBeenCalled();
      expect(delSpy, '60 animated unlit frames must cause 0 Map.delete writes').not.toHaveBeenCalled();
    } finally {
      setSpy.mockRestore();
      delSpy.mockRestore();
    }

    // 4b. Hostile globalAlpha getters/setters & mid-draw throw inside new beckoning stroke unwind cleanly
    const modes = ['readonly-getter', 'throwing-getter-and-setter', 'throwing-setter-only'] as const;
    const fogs: readonly FogState[] = ['visible', 'explored'];
    for (const mode of modes) {
      for (const fog of fogs) {
        const rec = createRecordingCtx({ nonSnapshottingSaveRestore: true, hostileGlobalAlpha: mode });
        expect(
          () => drawSteleBrazierBeacon(rec.ctx, 120, 120, 48, theme2, 'unlit', 0.72, 1, fog),
          `${mode}/${fog}: must not throw`,
        ).not.toThrow();
        expect(rec.counts.save).toBe(rec.counts.restore);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.counts.fill + rec.counts.stroke).toBeGreaterThan(0);
      }
    }

    // Mid-draw throw on very first stroke (the new visible unlit beckon contour arc) with throwing setter in finally
    const midThrowRec = createRecordingCtx({
      nonSnapshottingSaveRestore: true,
      throwOnStrokeAfter: 0,
      hostileGlobalAlpha: 'throwing-setter-only',
    });
    expect(() =>
      drawSteleBrazierBeacon(midThrowRec.ctx, 120, 120, 48, theme2, 'unlit', 0.72, 0, 'visible'),
    ).toThrow('simulated stroke failure');
    expect(midThrowRec.counts.save).toBe(midThrowRec.counts.restore);
    expect(midThrowRec.getSaveDepth()).toBe(0);

    // 4c. Non-finite t / idx fail-closed with 0 ops, and t = -0 matches t = 0 bit-identically
    for (const [badT, badIdx] of [
      [Number.NaN, 0],
      [Number.POSITIVE_INFINITY, 0],
      [Number.NEGATIVE_INFINITY, 0],
      [1e308, 0],
      [0.5, Number.NaN],
      [0.5, Number.NEGATIVE_INFINITY],
    ] as const) {
      const rec = createRecordingCtx();
      expect(() =>
        drawSteleBrazierBeacon(rec.ctx, 120, 120, 48, theme2, 'unlit', badT, badIdx, 'visible'),
      ).not.toThrow();
      expect(rec.ops).toHaveLength(0);
      expect(rec.getSaveDepth()).toBe(0);
    }
    const recNegZero = createRecordingCtx();
    const recPosZero = createRecordingCtx();
    drawSteleBrazierBeacon(recNegZero.ctx, 120, 120, 48, theme2, 'unlit', -0, 0, 'visible');
    drawSteleBrazierBeacon(recPosZero.ctx, 120, 120, 48, theme2, 'unlit', 0, 0, 'visible');
    expect(recNegZero.ops).toEqual(recPosZero.ops);

    // 4d. Static source hygiene guard inside drawSteleBrazierBeacon
    const src = fs.readFileSync(path.resolve('src/render/tiles.ts'), 'utf8');
    const fnStart = src.indexOf('export function drawSteleBrazierBeacon(');
    const fnEnd = src.indexOf('\nfunction steleMistClipCellLess(', fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = src.slice(fnStart, fnEnd);
    const codeOnly = fnBody
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    expect(codeOnly, 'drawSteleBrazierBeacon must have 0 raw .globalAlpha').not.toMatch(/\.globalAlpha\b/);
    expect(codeOnly, 'drawSteleBrazierBeacon must have 0 withAlpha() calls').not.toMatch(/\bwithAlpha\s*\(/);
    expect(fnBody, 'drawSteleBrazierBeacon must have 0 shadowBlur tokens').not.toContain('shadowBlur');
  });

  it('5. stays within single-tile visual envelope (<= 0.42*tileSize) across tileSize=10/16/24/48/64 and satisfies Normal + Machado P/D/T contrast across all phases', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const states: readonly SteleBrazierRenderState[] = ['unlit', 'lit', 'spent'];

    // 5a. Bounds across tileSize=10/16/24/48/64 at trough, mid, and peak phases
    for (const tileSize of [10, 16, 24, 48, 64] as const) {
      for (const t of [2.14, 0, 0.72] as const) {
        for (const state of states) {
          const rec = createRecordingCtx();
          drawSteleBrazierBeacon(rec.ctx, 120, 120, tileSize, theme2, state, t, 0, 'visible');
          const maxR = measureMaxRadiusFromCenter(rec, 120, 120);
          expect(
            maxR,
            `${state} ts=${tileSize} t=${t}: maxR=${maxR.toFixed(2)} must be <= 0.42*ts (${(0.42 * tileSize).toFixed(2)})`,
          ).toBeLessThanOrEqual(0.42 * tileSize + 1e-6);
        }
      }
    }

    // 5b. Luminance & WCAG 1.4.11 + Machado P/D/T contrast across trough & peak
    const floorWashRgb = hexToRgb(p2.floorWash);
    const floorBaseRgb = hexToRgb(p2.floorBase);
    const wallShadowRgb = hexToRgb(p2.wallShadowInk);
    const accentMidRgb = hexToRgb(p2.accentMid);
    const accentBrightRgb = hexToRgb(p2.accentBright);
    const textPrimaryRgb = hexToRgb(PALETTE.textPrimary);
    const textMutedRgb = hexToRgb(PALETTE.textMuted);
    const foeOchreRgb = hexToRgb(PALETTE.foeOchre);
    const allyTealRgb = hexToRgb(PALETTE.allyTeal);
    const amberPrimaryRgb = hexToRgb(PALETTE.amberPrimary);
    const dangerCoralRgb = hexToRgb(PALETTE.dangerCoral);

    for (const [label, t] of [
      ['trough', 2.14],
      ['mid', 0],
      ['peak', 0.72],
    ] as const) {
      const rec = createRecordingCtx();
      drawSteleBrazierBeacon(rec.ctx, 120, 120, 48, theme2, 'unlit', t, 0, 'visible');
      const r = 48 * 0.25;

      const outerHalo = rec.ops.find(
        (o) => o.op === 'fill' && o.style === p2.accentMid && (o.radius ?? 0) > r * 1.05,
      );
      const hearthGlow = rec.ops.find(
        (o) => o.op === 'fill' && o.style === p2.accentMid && (o.radius ?? 999) < r * 0.6,
      );
      const crystal = rec.ops.find((o) => o.op === 'fill' && o.style === p2.accentBright);
      const pilotSpark = rec.ops.find((o) => o.op === 'fill' && o.style === PALETTE.textPrimary);

      expect(outerHalo, `${label}: outer halo`).toBeDefined();
      expect(hearthGlow, `${label}: hearth glow`).toBeDefined();
      expect(crystal, `${label}: hearth crystal`).toBeDefined();
      expect(pilotSpark, `${label}: pilot spark`).toBeDefined();

      // Outer mist halo over 2F floor stone stays strictly dark (L <= 0.032) and clears >= 4.5:1 across Normal + Machado P/D/T
      const haloOverWash = blendRgb(accentMidRgb, floorWashRgb, outerHalo?.alpha ?? 0);
      expect(rgbLuminance(haloOverWash), `${label}: outer halo over floorWash L <= 0.032`).toBeLessThanOrEqual(0.032);
      for (const [fgName, fgRgb] of [
        ['textMuted', textMutedRgb],
        ['foeOchre', foeOchreRgb],
        ['allyTeal', allyTealRgb],
        ['amberPrimary', amberPrimaryRgb],
        ['dangerCoral', dangerCoralRgb],
      ] as const) {
        expect(
          contrastRatio(rgbLuminance(fgRgb), rgbLuminance(haloOverWash)),
          `${label}: ${fgName} over outer halo [Normal] >= 4.5`,
        ).toBeGreaterThanOrEqual(4.5);
        for (const [mode, mat] of MACHADO_CVD_MODES) {
          expect(
            contrastRatio(cvdLuminance(fgRgb, mat), cvdLuminance(haloOverWash, mat)),
            `${label}: ${fgName} over outer halo [${mode}] >= 4.5`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }

      // Hearth crystal composited over hearth mist glow clears WCAG 1.4.11 >= 3.0:1 across Normal + Machado P/D/T
      const bowlGlowRgb = blendRgb(accentMidRgb, wallShadowRgb, hearthGlow?.alpha ?? 0);
      const crystalRgb = blendRgb(accentBrightRgb, bowlGlowRgb, crystal?.alpha ?? 0);
      const sparkRgb = blendRgb(textPrimaryRgb, crystalRgb, pilotSpark?.alpha ?? 0);

      for (const [groundName, groundRgb] of [
        ['wallShadowInk', wallShadowRgb],
        ['bowlGlow', bowlGlowRgb],
        ['floorWash', floorWashRgb],
        ['floorBase', floorBaseRgb],
      ] as const) {
        expect(
          contrastRatio(rgbLuminance(crystalRgb), rgbLuminance(groundRgb)),
          `${label}: crystal vs ${groundName} [Normal] >= 3.0`,
        ).toBeGreaterThanOrEqual(3.0);
        for (const [mode, mat] of MACHADO_CVD_MODES) {
          expect(
            contrastRatio(cvdLuminance(crystalRgb, mat), cvdLuminance(groundRgb, mat)),
            `${label}: crystal vs ${groundName} [${mode}] >= 3.0`,
          ).toBeGreaterThanOrEqual(3.0);
        }
      }

      // Moonlit pilot spark clears >= 4.5:1 against dark bowl/floor grounds across Normal + Machado P/D/T
      for (const [groundName, groundRgb] of [
        ['wallShadowInk', wallShadowRgb],
        ['floorWash', floorWashRgb],
      ] as const) {
        expect(
          contrastRatio(rgbLuminance(sparkRgb), rgbLuminance(groundRgb)),
          `${label}: pilot spark vs ${groundName} [Normal] >= 4.5`,
        ).toBeGreaterThanOrEqual(4.5);
        for (const [mode, mat] of MACHADO_CVD_MODES) {
          expect(
            contrastRatio(cvdLuminance(sparkRgb, mat), cvdLuminance(groundRgb, mat)),
            `${label}: pilot spark vs ${groundName} [${mode}] >= 4.5`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('6. [WORLD-VIS-2F-MIST-POP] upgrades visible unlit beckon crispness (outer arcs, shoulder ticks, inner rim, hearth glow, pilot spark) while tightening outer halo to <= 0.026 for 2F mist Protanopia budget and keeping explored 100% static', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const tileSize = 48;
    const r = tileSize * 0.25;

    const trough = createRecordingCtx();
    drawSteleBrazierBeacon(trough.ctx, 120, 120, tileSize, theme2, 'unlit', 2.14, 0, 'visible');
    const peak = createRecordingCtx();
    drawSteleBrazierBeacon(peak.ctx, 120, 120, tileSize, theme2, 'unlit', 0.72, 0, 'visible');

    const outerHaloPeak = peak.ops.find(
      (o) => o.op === 'fill' && o.style === p2.accentMid && (o.radius ?? 0) > r * 1.05,
    );
    expect(outerHaloPeak?.alpha ?? 0).toBeGreaterThan(0.02);
    expect(outerHaloPeak?.alpha ?? 1).toBeLessThanOrEqual(0.026);

    const outerArcsTrough = trough.ops.filter(
      (o) => o.op === 'stroke' && o.style === p2.accentBright && (o.radius ?? 0) > r * 1.05,
    );
    const outerArcsPeak = peak.ops.filter(
      (o) => o.op === 'stroke' && o.style === p2.accentBright && (o.radius ?? 0) > r * 1.05,
    );
    expect(outerArcsTrough).toHaveLength(2);
    expect(outerArcsPeak).toHaveLength(2);
    expect(outerArcsPeak[0]?.alpha ?? 0, 'crisp 1x beckon contour arcs peak >= 0.65').toBeGreaterThanOrEqual(0.65);
    expect((outerArcsPeak[0]?.alpha ?? 0) - (outerArcsTrough[0]?.alpha ?? 0), 'strong beckon pulse delta >= 0.30').toBeGreaterThanOrEqual(0.3);
    expect(outerArcsPeak[0]?.lineWidth ?? 0, 'crisp outer beckon arc stroke >= 1.35px at ts=48').toBeGreaterThanOrEqual(1.35);

    // Inner fire-bowl frost-jade rim arcs (radius ~ 0.54*r) breathe visibly between trough and peak
    const innerArcsTrough = trough.ops.filter(
      (o) => o.op === 'stroke' && o.style === p2.accentBright && (o.radius ?? 0) > 0 && (o.radius ?? 0) < r * 0.8,
    );
    const innerArcsPeak = peak.ops.filter(
      (o) => o.op === 'stroke' && o.style === p2.accentBright && (o.radius ?? 0) > 0 && (o.radius ?? 0) < r * 0.8,
    );
    expect(innerArcsTrough).toHaveLength(2);
    expect(innerArcsPeak).toHaveLength(2);
    expect(innerArcsPeak[0]?.alpha ?? 0).toBeGreaterThan((innerArcsTrough[0]?.alpha ?? 0) + 0.18);

    // Hearth glow & pilot spark breathe noticeably stronger at 1x
    const hearthPeak = peak.ops.find(
      (o) => o.op === 'fill' && o.style === p2.accentMid && (o.radius ?? 999) < r * 0.6,
    );
    expect(hearthPeak?.alpha ?? 0).toBeGreaterThanOrEqual(0.6);

    const sparkTrough = trough.ops.find((o) => o.op === 'fill' && o.style === PALETTE.textPrimary);
    const sparkPeak = peak.ops.find((o) => o.op === 'fill' && o.style === PALETTE.textPrimary);
    expect((sparkPeak?.radius ?? 0) - (sparkTrough?.radius ?? 0)).toBeGreaterThanOrEqual(r * 0.05);
  });
});
