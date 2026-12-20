import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { SPRITE_NORMALIZED } from '../src/render/coords';
import {
  disposeCreatureCaches,
  drawCreature,
  type CreatureRenderSpec,
} from '../src/render/creatures';
import { CLAN_COLORS, ELEMENT_COLORS, PALETTE, type ClanId } from '../src/render/palette';

interface Matrix2D {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

interface MockGradient {
  readonly kind: 'linear' | 'radial';
  readonly stops: Array<{ readonly offset: number; readonly color: string }>;
  addColorStop(offset: number, color: string): void;
}

type PaintStyle = string | MockGradient;

interface SilhouetteCapture {
  readonly opCounts: {
    readonly moveTo: number;
    readonly lineTo: number;
    readonly arc: number;
    readonly quadraticCurveTo: number;
    readonly bezierCurveTo: number;
    readonly fill: number;
    readonly stroke: number;
  };
  readonly pathTopology: readonly number[];
  readonly unpaintedPathCount: number;
  readonly structuralSignature: string;
  readonly primitiveFamily: string;
  readonly quantizedGeometrySignature: string;
  readonly paintColors: readonly string[];
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minStrokeY: number;
  readonly width: number;
  readonly height: number;
  readonly aspectRatio: number;
  readonly radialSectors: readonly number[];
  readonly saveDepth: number;
  readonly minSaveDepth: number;
  readonly nonFiniteCalls: readonly string[];
  readonly forbiddenColorDetected: boolean;
  readonly shadowBlurUsed: boolean;
}

function isForbiddenPureHex(style: PaintStyle): boolean {
  if (typeof style !== 'string') {
    return style.stops.some((s) => isForbiddenPureHex(s.color));
  }
  const c = style.trim().toLowerCase().replace(/\s+/g, '');
  return (
    c === '#fff' ||
    c === '#ffff' ||
    c === '#ffffff' ||
    c === '#000' ||
    c === '#0000' ||
    c === '#000000' ||
    c === 'white' ||
    c === 'black' ||
    c === 'rgb(255,255,255)' ||
    c === 'rgb(0,0,0)' ||
    c.startsWith('rgba(255,255,255,') ||
    c.startsWith('rgba(0,0,0,')
  );
}

function captureSilhouette(
  spec: CreatureRenderSpec,
  cx: number,
  cy: number,
  size: number,
  timeSec = 0,
): SilhouetteCapture {
  const normR = size * SPRITE_NORMALIZED.radiusFactor;

  const opCounts = {
    moveTo: 0,
    lineTo: 0,
    arc: 0,
    quadraticCurveTo: 0,
    bezierCurveTo: 0,
    fill: 0,
    stroke: 0,
  };

  let curMoveTo = 0;
  let curLineTo = 0;
  let curArc = 0;
  let curQuad = 0;
  let curBezier = 0;
  let curPathOps = 0;
  let curPathPainted = false;
  let curPathClosed = false;
  let curPathIsEllipseOnly = false;
  let unpaintedPathCount = 0;
  let curPathPoints: Array<readonly [number, number]> = [];
  let curStrokeVertices: Array<readonly [number, number]> = [];
  let curTokens: string[] = [];
  let lastLocalX = 0;
  let lastLocalY = 0;

  const pathTopology: number[] = [];
  const quantizedTokens: string[] = [];
  const paintColors: string[] = [];
  const committedPoints: Array<readonly [number, number]> = [];
  let minStrokeY = Number.POSITIVE_INFINITY;

  let m: Matrix2D = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let fillStyle: PaintStyle = PALETTE.inkDeep;
  let strokeStyle: PaintStyle = PALETTE.inkDeep;
  let globalAlpha = 1;
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let miterLimit = 10;
  let shadowBlur = 0;
  let shadowBlurUsed = false;
  let forbiddenColorDetected = false;
  let depth = 0;
  let minDepth = 0;
  const nonFiniteCalls: string[] = [];

  const stack: Array<{
    m: Matrix2D;
    fillStyle: PaintStyle;
    strokeStyle: PaintStyle;
    globalAlpha: number;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
    miterLimit: number;
    shadowBlur: number;
  }> = [];

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const toWorld = (lx: number, ly: number): readonly [number, number] => [
    m.a * lx + m.c * ly + m.e,
    m.b * lx + m.d * ly + m.f,
  ];

  const qCoord = (wx: number, wy: number): string =>
    `${Math.round(((wx - cx) / normR) * 12)},${Math.round(((wy - cy) / normR) * 12)}`;

  const pushPathPoint = (lx: number, ly: number, isVertex = false): void => {
    const pt = toWorld(lx, ly);
    curPathPoints.push(pt);
    if (isVertex) {
      curStrokeVertices.push(pt);
    }
  };

  const collectPaintStyle = (style: PaintStyle): void => {
    if (isForbiddenPureHex(style)) {
      forbiddenColorDetected = true;
    }
    if (typeof style === 'string') {
      paintColors.push(style);
    } else {
      for (const stop of style.stops) {
        paintColors.push(stop.color);
      }
    }
  };

  const commitPath = (op: 'F' | 'S', isGlowFill: boolean): void => {
    if (!curPathPainted && curPathOps > 0) {
      opCounts.moveTo += curMoveTo;
      opCounts.lineTo += curLineTo;
      opCounts.arc += curArc;
      opCounts.quadraticCurveTo += curQuad;
      opCounts.bezierCurveTo += curBezier;
      pathTopology.push(curPathOps);
      curPathPainted = true;
    }
    if (!curPathIsEllipseOnly && !isGlowFill) {
      for (const pt of curPathPoints) {
        committedPoints.push(pt);
      }
    }
    quantizedTokens.push(`${op}(${curTokens.join(';')})`);
  };

  const recordStrokeExtentY = (): void => {
    if (curPathIsEllipseOnly) return;
    const scaleY = Math.hypot(m.c, m.d);
    const effLineWidth = lineWidth * Math.max(0.001, scaleY);
    const halfW = effLineWidth * 0.5;
    for (const [, py] of curPathPoints) {
      if (py - halfW < minStrokeY) {
        minStrokeY = py - halfW;
      }
    }
    // Account for Canvas2D acute-angle miter spike projection at vertices
    const n = curStrokeVertices.length;
    if (lineJoin === 'miter' && n >= 3) {
      for (let i = 0; i < n; i += 1) {
        if (!curPathClosed && (i === 0 || i === n - 1)) continue;
        const curr = curStrokeVertices[i]!;
        const prev = curStrokeVertices[(i - 1 + n) % n]!;
        const next = curStrokeVertices[(i + 1) % n]!;
        const v1x = prev[0] - curr[0];
        const v1y = prev[1] - curr[1];
        const v2x = next[0] - curr[0];
        const v2y = next[1] - curr[1];
        const l1 = Math.hypot(v1x, v1y);
        const l2 = Math.hypot(v2x, v2y);
        if (l1 <= 1e-4 || l2 <= 1e-4) continue;
        const dot = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
        const sinHalf = Math.sqrt(Math.max(1e-6, (1 - dot) * 0.5));
        const miterRatio = 1 / sinHalf;
        if (miterRatio <= miterLimit && v1y > 0 && v2y > 0) {
          const spikeY = curr[1] - halfW * miterRatio;
          if (spikeY < minStrokeY) {
            minStrokeY = spikeY;
          }
        }
      }
    }
  };

  const makeGrad = (kind: 'linear' | 'radial', coords: readonly number[]): MockGradient => {
    checkFinite(`${kind}Gradient`, coords);
    const stops: Array<{ readonly offset: number; readonly color: string }> = [];
    return {
      kind,
      stops,
      addColorStop(offset: number, color: string) {
        checkFinite('addColorStop', [offset]);
        if (isForbiddenPureHex(color)) forbiddenColorDetected = true;
        stops.push({ offset, color });
      },
    };
  };

  const ctx = {
    get fillStyle(): PaintStyle {
      return fillStyle;
    },
    set fillStyle(v: PaintStyle) {
      fillStyle = v;
      if (isForbiddenPureHex(v)) forbiddenColorDetected = true;
    },
    get strokeStyle(): PaintStyle {
      return strokeStyle;
    },
    set strokeStyle(v: PaintStyle) {
      strokeStyle = v;
      if (isForbiddenPureHex(v)) forbiddenColorDetected = true;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      globalAlpha = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      lineWidth = v;
    },
    get lineCap(): string {
      return lineCap;
    },
    set lineCap(v: string) {
      lineCap = v;
    },
    get lineJoin(): string {
      return lineJoin;
    },
    set lineJoin(v: string) {
      lineJoin = v;
    },
    get miterLimit(): number {
      return miterLimit;
    },
    set miterLimit(v: number) {
      checkFinite('miterLimit', [v]);
      miterLimit = v;
    },
    get shadowBlur(): number {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      if (v > 0) shadowBlurUsed = true;
    },
    globalCompositeOperation: 'source-over',
    save(): void {
      depth += 1;
      stack.push({
        m: { ...m },
        fillStyle,
        strokeStyle,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        shadowBlur,
      });
    },
    restore(): void {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev) {
        m = prev.m;
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        globalAlpha = prev.globalAlpha;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        miterLimit = prev.miterLimit;
        shadowBlur = prev.shadowBlur;
      }
    },
    translate(tx: number, ty: number): void {
      checkFinite('translate', [tx, ty]);
      m = {
        a: m.a,
        b: m.b,
        c: m.c,
        d: m.d,
        e: m.a * tx + m.c * ty + m.e,
        f: m.b * tx + m.d * ty + m.f,
      };
    },
    scale(sx: number, sy: number): void {
      checkFinite('scale', [sx, sy]);
      m = {
        a: m.a * sx,
        b: m.b * sx,
        c: m.c * sy,
        d: m.d * sy,
        e: m.e,
        f: m.f,
      };
    },
    rotate(rad: number): void {
      checkFinite('rotate', [rad]);
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      m = {
        a: m.a * cos + m.c * sin,
        b: m.b * cos + m.d * sin,
        c: -m.a * sin + m.c * cos,
        d: -m.b * sin + m.d * cos,
        e: m.e,
        f: m.f,
      };
    },
    setLineDash(seg: readonly number[]): void {
      checkFinite('setLineDash', seg);
    },
    beginPath(): void {
      if (curPathOps > 0 && !curPathPainted) {
        unpaintedPathCount += 1;
      }
      curMoveTo = 0;
      curLineTo = 0;
      curArc = 0;
      curQuad = 0;
      curBezier = 0;
      curPathOps = 0;
      curPathPainted = false;
      curPathClosed = false;
      curPathIsEllipseOnly = false;
      curPathPoints = [];
      curStrokeVertices = [];
      curTokens = [];
    },
    closePath(): void {
      curPathClosed = true;
      curTokens.push('Z');
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      curMoveTo += 1;
      curPathOps += 1;
      lastLocalX = x;
      lastLocalY = y;
      pushPathPoint(x, y, true);
      const pt = toWorld(x, y);
      curTokens.push(`M${qCoord(pt[0], pt[1])}`);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      curLineTo += 1;
      curPathOps += 1;
      lastLocalX = x;
      lastLocalY = y;
      pushPathPoint(x, y, true);
      const pt = toWorld(x, y);
      curTokens.push(`L${qCoord(pt[0], pt[1])}`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      curQuad += 1;
      curPathOps += 2;
      const x0 = lastLocalX;
      const y0 = lastLocalY;
      for (const t of [0.25, 0.5, 0.75, 1]) {
        const mt = 1 - t;
        pushPathPoint(
          mt * mt * x0 + 2 * mt * t * cpx + t * t * x,
          mt * mt * y0 + 2 * mt * t * cpy + t * t * y,
          t === 1,
        );
      }
      const pt = toWorld(x, y);
      curTokens.push(`Q${qCoord(pt[0], pt[1])}`);
      lastLocalX = x;
      lastLocalY = y;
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
      curBezier += 1;
      curPathOps += 3;
      const x0 = lastLocalX;
      const y0 = lastLocalY;
      for (const t of [0.25, 0.5, 0.75, 1]) {
        const mt = 1 - t;
        pushPathPoint(
          mt * mt * mt * x0 + 3 * mt * mt * t * cp1x + 3 * mt * t * t * cp2x + t * t * t * x,
          mt * mt * mt * y0 + 3 * mt * mt * t * cp1y + 3 * mt * t * t * cp2y + t * t * t * y,
          t === 1,
        );
      }
      const pt = toWorld(x, y);
      curTokens.push(`C${qCoord(pt[0], pt[1])}`);
      lastLocalX = x;
      lastLocalY = y;
    },
    arc(x: number, y: number, r: number, sa: number, ea: number, ccw = false): void {
      checkFinite('arc', [x, y, r, sa, ea]);
      curArc += 1;
      curPathOps += 1;
      const sweep = ccw ? sa - ea : ea - sa;
      const effectiveSweep = Math.abs(sweep) < 1e-6 ? Math.PI * 2 : sweep;
      const steps = 16;
      for (let i = 0; i <= steps; i += 1) {
        const ang = ccw
          ? sa - (effectiveSweep * i) / steps
          : sa + (effectiveSweep * i) / steps;
        pushPathPoint(x + Math.cos(ang) * r, y + Math.sin(ang) * r, false);
      }
      const pt = toWorld(x, y);
      curTokens.push(`A${qCoord(pt[0], pt[1])}:${Math.round((r / normR) * 10)}`);
      lastLocalX = x + Math.cos(ea) * r;
      lastLocalY = y + Math.sin(ea) * r;
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      sa: number,
      ea: number,
    ): void {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      if (curPathOps === 0) curPathIsEllipseOnly = true;
      curPathOps += 1;
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      curPathOps += 4;
      pushPathPoint(x, y, true);
      pushPathPoint(x + w, y, true);
      pushPathPoint(x + w, y + h, true);
      pushPathPoint(x, y + h, true);
    },
    fill(): void {
      opCounts.fill += 1;
      collectPaintStyle(fillStyle);
      const isRadialGlow =
        typeof fillStyle !== 'string' &&
        fillStyle.kind === 'radial' &&
        fillStyle.stops.some((s) => s.color.endsWith('0.000)'));
      commitPath('F', isRadialGlow);
    },
    stroke(): void {
      opCounts.stroke += 1;
      collectPaintStyle(strokeStyle);
      recordStrokeExtentY();
      commitPath('S', false);
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      return makeGrad('linear', [x0, y0, x1, y1]);
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      return makeGrad('radial', [x0, y0, r0, x1, y1, r1]);
    },
    getTransform: () => ({ ...m }),
  };

  drawCreature(ctx as unknown as CanvasRenderingContext2D, spec, cx, cy, size, timeSec);
  if (curPathOps > 0 && !curPathPainted) {
    unpaintedPathCount += 1;
  }

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const sectors = [0, 0, 0, 0, 0, 0, 0, 0];

  for (const [px, py] of committedPoints) {
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
    const dx = px - cx;
    const dy = py - cy;
    const dist = Math.hypot(dx, dy) / normR;
    const ang = (Math.atan2(dy, dx) + Math.PI * 2) % (Math.PI * 2);
    const idx = Math.min(7, Math.floor((ang / (Math.PI * 2)) * 8));
    if (dist > (sectors[idx] ?? 0)) {
      sectors[idx] = dist;
    }
  }

  const width = Number.isFinite(minX) ? maxX - minX : 0;
  const height = Number.isFinite(minY) ? maxY - minY : 0;
  const aspectRatio = height > 0 ? width / height : 0;

  const structuralSignature = [
    `m:${opCounts.moveTo}`,
    `l:${opCounts.lineTo}`,
    `a:${opCounts.arc}`,
    `q:${opCounts.quadraticCurveTo}`,
    `b:${opCounts.bezierCurveTo}`,
    `p:${pathTopology.join('.')}`,
  ].join('|');

  const primitiveFamily = [
    `a:${opCounts.arc}`,
    `q:${opCounts.quadraticCurveTo}`,
    `b:${opCounts.bezierCurveTo}`,
    `k:${[...new Set(pathTopology)].sort((a, b) => a - b).join(',')}`,
  ].join('|');

  const quantizedGeometrySignature = `${structuralSignature}##${quantizedTokens.join('|')}`;

  return {
    opCounts,
    pathTopology,
    unpaintedPathCount,
    structuralSignature,
    primitiveFamily,
    quantizedGeometrySignature,
    paintColors,
    minX,
    maxX,
    minY,
    maxY,
    minStrokeY,
    width,
    height,
    aspectRatio,
    radialSectors: sectors,
    saveDepth: depth,
    minSaveDepth: minDepth,
    nonFiniteCalls,
    forbiddenColorDetected,
    shadowBlurUsed,
  };
}

function radialProfileDistance(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    sum += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
  }
  return n > 0 ? sum / n : 0;
}

afterEach(() => {
  disposeCreatureCaches();
  vi.restoreAllMocks();
});

describe('Stage 7 R11 (art-r14): Live-Playtest & 16801 Species Silhouette Pair Separation + Spire Clearance', () => {
  it('closes [R98-Play-2][P2]: unmistakably separates ember_shrine (龛烬兽) vs ember_candle (烛烬兽) at full battle sizes (64/96/120px) AND compact sizes (22/28px)', () => {
    const shrine = CONTENT_PACK.species.find((sp) => sp.id === 'ember_shrine');
    const candle = CONTENT_PACK.species.find((sp) => sp.id === 'ember_candle');
    expect(shrine?.clan).toBe('ember');
    expect(candle?.clan).toBe('ember');

    for (const [cx, cy, size] of [
      [11, 11, 22],
      [16, 16, 28],
      [32, 32, 64],
      [48, 48, 96],
      [60, 60, 120],
    ] as const) {
      const shrineFull = captureSilhouette(
        { speciesId: 'ember_shrine', clan: 'ember', element: shrine!.element },
        cx,
        cy,
        size,
        0,
      );
      const candleFull = captureSilhouette(
        { speciesId: 'ember_candle', clan: 'ember', element: candle!.element },
        cx,
        cy,
        size,
        0,
      );
      // Hold element fixed & enable undiscovered so pure silhouette geometry alone separates them
      const shrineSil = captureSilhouette(
        { speciesId: 'ember_shrine', clan: 'ember', element: 'fire', undiscovered: true },
        cx,
        cy,
        size,
        0,
      );
      const candleSil = captureSilhouette(
        { speciesId: 'ember_candle', clan: 'ember', element: 'fire', undiscovered: true },
        cx,
        cy,
        size,
        0,
      );

      expect(shrineFull.structuralSignature).not.toBe(candleFull.structuralSignature);
      expect(shrineSil.structuralSignature).not.toBe(candleSil.structuralSignature);
      expect(shrineSil.primitiveFamily).not.toBe(candleSil.primitiveFamily);

      // Broad temple-shrine silhouette vs tall slender candle-taper silhouette
      expect(
        shrineSil.aspectRatio,
        `ember_shrine (ar=${shrineSil.aspectRatio.toFixed(3)}) must read broader than ember_candle (ar=${candleSil.aspectRatio.toFixed(3)}) @${size}px`,
      ).toBeGreaterThan(candleSil.aspectRatio + 0.2);

      const fullRadial = radialProfileDistance(shrineFull.radialSectors, candleFull.radialSectors);
      const silRadial = radialProfileDistance(shrineSil.radialSectors, candleSil.radialSectors);
      expect(
        fullRadial,
        `ember_shrine vs ember_candle full radial divergence (${fullRadial.toFixed(4)}) @${size}px must be >= 0.12`,
      ).toBeGreaterThanOrEqual(0.12);
      expect(
        silRadial,
        `ember_shrine vs ember_candle pure-silhouette radial divergence (${silRadial.toFixed(4)}) @${size}px must be >= 0.12`,
      ).toBeGreaterThanOrEqual(0.12);
    }
  });

  it('closes bb1bb6a6 16801 finding: strongly separates echo_flint (燧鸣兽, fire) vs echo_cresset (燎鸣兽, fire) at 22px, 28px, and 64-120px beyond core glyph', () => {
    const flint = CONTENT_PACK.species.find((sp) => sp.id === 'echo_flint');
    const cresset = CONTENT_PACK.species.find((sp) => sp.id === 'echo_cresset');
    expect(flint?.clan).toBe('echo');
    expect(flint?.element).toBe('fire');
    expect(cresset?.clan).toBe('echo');
    expect(cresset?.element).toBe('fire');

    for (const [cx, cy, size, minRadial] of [
      [11, 11, 22, 0.12],
      [16, 16, 28, 0.12],
      [32, 32, 64, 0.15],
      [48, 48, 96, 0.15],
      [60, 60, 120, 0.15],
    ] as const) {
      const flintFull = captureSilhouette(
        { speciesId: 'echo_flint', clan: 'echo', element: 'fire' },
        cx,
        cy,
        size,
        0,
      );
      const cressetFull = captureSilhouette(
        { speciesId: 'echo_cresset', clan: 'echo', element: 'fire' },
        cx,
        cy,
        size,
        0,
      );
      const flintSil = captureSilhouette(
        { speciesId: 'echo_flint', clan: 'echo', element: 'fire', undiscovered: true },
        cx,
        cy,
        size,
        0,
      );
      const cressetSil = captureSilhouette(
        { speciesId: 'echo_cresset', clan: 'echo', element: 'fire', undiscovered: true },
        cx,
        cy,
        size,
        0,
      );

      // Must diverge in macro structural topology & primitive family (not identical bell arch!)
      expect(flintFull.structuralSignature).not.toBe(cressetFull.structuralSignature);
      expect(flintSil.structuralSignature).not.toBe(cressetSil.structuralSignature);
      expect(flintSil.primitiveFamily).not.toBe(cressetSil.primitiveFamily);

      // Distinct outer aspect ratio (tall vertical bell arch vs wide winged split-crescent gong)
      const arDiff = Math.abs(flintSil.aspectRatio - cressetSil.aspectRatio);
      expect(
        arDiff,
        `echo_flint (ar=${flintSil.aspectRatio.toFixed(3)}) vs echo_cresset (ar=${cressetSil.aspectRatio.toFixed(3)}) @${size}px aspect ratio diff must be >= 0.20`,
      ).toBeGreaterThanOrEqual(0.2);

      // Strong 8-sector radial silhouette divergence at compact (22/28px >= 0.12) & battle (64-120px >= 0.15)
      const fullRadial = radialProfileDistance(flintFull.radialSectors, cressetFull.radialSectors);
      const silRadial = radialProfileDistance(flintSil.radialSectors, cressetSil.radialSectors);
      expect(
        fullRadial,
        `echo_flint vs echo_cresset full radial divergence (${fullRadial.toFixed(4)}) @${size}px must be >= ${minRadial}`,
      ).toBeGreaterThanOrEqual(minRadial);
      expect(
        silRadial,
        `echo_flint vs echo_cresset pure-silhouette radial divergence (${silRadial.toFixed(4)}) @${size}px must be >= ${minRadial}`,
      ).toBeGreaterThanOrEqual(minRadial);
    }
  });

  it('closes bb1bb6a6 16801 y=0 top-edge kiss on ember_beacon & ember_kiln (and all 21 Ember species) at 28px & 22px while preserving conical spire height', () => {
    const emberSpecies = CONTENT_PACK.species.filter((sp) => sp.clan === 'ember');
    expect(emberSpecies.length).toBeGreaterThanOrEqual(21);

    const animTimes = [0, 0.35, 0.7, 1.05, 1.4, 1.8, 2.2, 2.6] as const;

    for (const [cx, cy, size, minStrokePx] of [
      [16, 16, 28, 2.0],
      [11, 11, 22, 0.75],
    ] as const) {
      const r = size * SPRITE_NORMALIZED.radiusFactor;

      for (const sp of emberSpecies) {
        for (const t of animTimes) {
          const cap = captureSilhouette(
            { speciesId: sp.id, clan: 'ember', element: sp.element },
            cx,
            cy,
            size,
            t,
          );

          // Raw vertex top clearance: strictly >= cy - 0.90*r AND >= 1.5px inside [cy - r, cy + r]
          expect(
            cap.minY,
            `${sp.id}@${size}px t=${t} minY=${((cap.minY - cy) / r).toFixed(3)}r must stay >= -0.90r`,
          ).toBeGreaterThanOrEqual(cy - r * 0.9);
          expect(
            cap.minY - (cy - r),
            `${sp.id}@${size}px t=${t} top margin inside [cy-r, cy+r] must be >= 1.5px`,
          ).toBeGreaterThanOrEqual(1.5);

          // Stroke + miter-projected pixel top clearance: zero y=0 canvas edge kiss!
          expect(
            cap.minStrokeY,
            `${sp.id}@${size}px t=${t} stroke/miter top=${cap.minStrokeY.toFixed(2)}px kissed y=0 edge`,
          ).toBeGreaterThanOrEqual(minStrokePx);
        }
      }

      // Confirm ember_beacon & ember_kiln preserve tall conical spire silhouettes (not squashed!)
      for (const id of ['ember_beacon', 'ember_kiln'] as const) {
        const sp = emberSpecies.find((s) => s.id === id)!;
        const cap = captureSilhouette(
          { speciesId: sp.id, clan: 'ember', element: sp.element },
          cx,
          cy,
          size,
          0,
        );
        expect(
          cap.minY,
          `${id}@${size}px must keep tall upward spire apex (<= -0.68r)`,
        ).toBeLessThanOrEqual(cy - r * 0.68);
      }
    }
  });

  it('preserves 84/84 pairwise-unique species geometry across all 4 clans at 22px, 28px, 64px, and 96px', () => {
    const CLANS: readonly ClanId[] = ['corrode', 'seal', 'echo', 'ember'];
    expect(CONTENT_PACK.species.length).toBeGreaterThanOrEqual(84);

    for (const [cx, cy, size] of [
      [11, 11, 22],
      [16, 16, 28],
      [32, 32, 64],
      [48, 48, 96],
    ] as const) {
      for (const clan of CLANS) {
        const clanSpecies = CONTENT_PACK.species.filter((sp) => sp.clan === clan);
        const structSigs = new Set<string>();
        const geoSigs = new Set<string>();
        for (const sp of clanSpecies) {
          const cap = captureSilhouette(
            { speciesId: sp.id, clan, element: 'metal' },
            cx,
            cy,
            size,
            0,
          );
          expect(cap.unpaintedPathCount, `${sp.id}@${size}px unpainted paths`).toBe(0);
          expect(cap.saveDepth, `${sp.id}@${size}px saveDepth`).toBe(0);
          structSigs.add(cap.structuralSignature);
          geoSigs.add(cap.quantizedGeometrySignature);
        }
        expect(structSigs.size, `${clan}@${size}px structural collisions`).toBe(clanSpecies.length);
        expect(geoSigs.size, `${clan}@${size}px quantized geometry collisions`).toBe(clanSpecies.length);
      }
    }
  });

  it('upholds undiscovered zero-color-leak, warm-ivory hitFlash, zero unpainted paths, zero steady-state Map.set churn, and strict creatures.ts source redlines', () => {
    const targetSpecs: readonly CreatureRenderSpec[] = [
      { speciesId: 'ember_shrine', clan: 'ember', element: 'wood' },
      { speciesId: 'ember_candle', clan: 'ember', element: 'fire' },
      { speciesId: 'ember_beacon', clan: 'ember', element: 'fire' },
      { speciesId: 'ember_kiln', clan: 'ember', element: 'earth' },
      { speciesId: 'echo_flint', clan: 'echo', element: 'fire' },
      { speciesId: 'echo_cresset', clan: 'echo', element: 'fire' },
    ];

    for (const [cx, cy, size] of [
      [11, 11, 22],
      [16, 16, 28],
      [32, 32, 64],
      [48, 48, 96],
    ] as const) {
      for (const spec of targetSpecs) {
        const normal = captureSilhouette(spec, cx, cy, size, 0);
        expect(normal.unpaintedPathCount).toBe(0);
        expect(normal.saveDepth).toBe(0);
        expect(normal.minSaveDepth).toBe(0);
        expect(normal.nonFiniteCalls).toEqual([]);
        expect(normal.forbiddenColorDetected).toBe(false);
        expect(normal.shadowBlurUsed).toBe(false);

        const undisc = captureSilhouette({ ...spec, undiscovered: true }, cx, cy, size, 0);
        expect(undisc.unpaintedPathCount).toBe(0);
        expect(undisc.saveDepth).toBe(0);
        expect(undisc.minSaveDepth).toBe(0);
        expect(undisc.nonFiniteCalls).toEqual([]);
        expect(undisc.forbiddenColorDetected).toBe(false);
        expect(undisc.shadowBlurUsed).toBe(false);
        expect(undisc.paintColors).toContain(PALETTE.borderStrong);
        expect(undisc.paintColors).not.toContain(CLAN_COLORS[spec.clan]);
        expect(undisc.paintColors).not.toContain(ELEMENT_COLORS[spec.element]);

        const flashed = captureSilhouette({ ...spec, hitFlash: 0.85 }, cx, cy, size, 0);
        expect(flashed.unpaintedPathCount).toBe(0);
        expect(flashed.saveDepth).toBe(0);
        expect(flashed.minSaveDepth).toBe(0);
        expect(flashed.nonFiniteCalls).toEqual([]);
        expect(flashed.forbiddenColorDetected).toBe(false);
        expect(flashed.shadowBlurUsed).toBe(false);
        expect(
          flashed.paintColors.some(
            (c) => c.includes('255, 246, 223') || c.toUpperCase() === '#FFF6DF',
          ),
          `${spec.speciesId}@${size}px hitFlash must emit warm ivory tint`,
        ).toBe(true);
      }
    }

    // Steady-state animated rendering must cause 0 Map.set churn after warm frame
    disposeCreatureCaches();
    const noop = (): void => {};
    const spyCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      save: noop,
      restore: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      setLineDash: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      arc: noop,
      ellipse: noop,
      rect: noop,
      fill: noop,
      stroke: noop,
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    } as unknown as CanvasRenderingContext2D;

    for (const spec of targetSpecs) {
      drawCreature(spyCtx, spec, 48, 48, 96, 0);
    }
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    for (let f = 1; f <= 10; f += 1) {
      for (const spec of targetSpecs) {
        drawCreature(spyCtx, spec, 48, 48, 96, f * 0.1);
      }
    }
    expect(mapSetSpy).toHaveBeenCalledTimes(0);

    // Hard source redlines on src/render/creatures.ts
    const src = fs.readFileSync(path.resolve(__dirname, '../src/render/creatures.ts'), 'utf8');
    expect(src).not.toContain('=>');
    expect(src).not.toContain('shadow' + 'Blur');
    expect(src).not.toContain('Math.' + 'random');
    expect(src).not.toMatch(/#(?:000000|ffffff|000|fff)\b/i);
    expect(src).not.toMatch(/setLineDash\s*\(\s*\[/);
  });
});
