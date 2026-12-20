import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { SPRITE_NORMALIZED, createVisualRng, hashVisualSeed } from '../src/render/coords';
import {
  disposeCreatureCaches,
  drawCreature,
  prewarmCreatureRenderer,
  type CreatureRenderSpec,
} from '../src/render/creatures';
import { CLAN_COLORS, ELEMENT_COLORS, PALETTE, type ClanId, type ElementId } from '../src/render/palette';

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

interface RosterSilhouetteCapture {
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

function parseColorRgbKey(raw: string): string | null {
  const c = raw.trim().toLowerCase();
  if (c.startsWith('#')) {
    const hex = c.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0]! + hex[0]!, 16);
      const g = parseInt(hex[1]! + hex[1]!, 16);
      const b = parseInt(hex[2]! + hex[2]!, 16);
      return Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) ? `${r},${g},${b}` : null;
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) ? `${r},${g},${b}` : null;
    }
    return null;
  }
  const rgbaMatch = c.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*[0-9.]+)?\s*\)$/);
  if (rgbaMatch) {
    return `${Number(rgbaMatch[1])},${Number(rgbaMatch[2])},${Number(rgbaMatch[3])}`;
  }
  return null;
}

const ALLOWED_UNDISCOVERED_RGB = new Set<string>(
  [
    PALETTE.inkDeep,
    PALETTE.borderStrong,
    PALETTE.bgAbyss,
    PALETTE.inkWash,
    PALETTE.borderSubtle,
  ]
    .map(parseColorRgbKey)
    .filter((k): k is string => k !== null),
);

const FORBIDDEN_PIGMENT_RGB = new Set<string>(
  [...Object.values(CLAN_COLORS), ...Object.values(ELEMENT_COLORS)]
    .map(parseColorRgbKey)
    .filter((k): k is string => k !== null),
);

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

function captureRosterSilhouette(
  spec: CreatureRenderSpec,
  cx: number,
  cy: number,
  size: number,
  timeSec = 0,
): RosterSilhouetteCapture {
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

const COLLISION_PAIRS: ReadonlyArray<{
  readonly a: string;
  readonly b: string;
  readonly clan: ClanId;
  readonly element: ElementId;
  readonly label: string;
  readonly minRadial96: number;
  readonly minRadial28: number;
}> = [
  {
    a: 'ember_kiln',
    b: 'ember_hearth',
    clan: 'ember',
    element: 'earth',
    label: 'Earth-Ember triplet (窑烬兽 vs 灶烬兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'ember_kiln',
    b: 'ember_mound',
    clan: 'ember',
    element: 'earth',
    label: 'Earth-Ember triplet (窑烬兽 vs 墩烬兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'ember_hearth',
    b: 'ember_mound',
    clan: 'ember',
    element: 'earth',
    label: 'Earth-Ember triplet (灶烬兽 vs 墩烬兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'ember_lamp',
    b: 'ember_incense',
    clan: 'ember',
    element: 'fire',
    label: 'Fire-Ember pair (盏烬兽 vs 香烬兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'ember_candle',
    b: 'ember_incense',
    clan: 'ember',
    element: 'fire',
    label: 'Fire-Ember F4 regression pair (烛烬兽 vs 香烬兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'corrode_fume',
    b: 'corrode_ash',
    clan: 'corrode',
    element: 'fire',
    label: 'Fire-Corrode pair (瘴蚀兽 vs 灰蚀兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'seal_nail',
    b: 'seal_gouge',
    clan: 'seal',
    element: 'metal',
    label: 'Metal-Seal pair (钉印兽 vs 凿印兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'echo_well',
    b: 'echo_conch',
    clan: 'echo',
    element: 'water',
    label: 'Water-Echo pair (井鸣兽 vs 螺鸣兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'echo_chime',
    b: 'echo_anvil',
    clan: 'echo',
    element: 'earth',
    label: 'Earth-Echo pair (磬鸣兽 vs 砧鸣兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  // Stage 7 R16B: Eliminate all remaining < 0.045 same-clan+same-element twin/triplet look-alikes
  {
    a: 'seal_vermilion',
    b: 'seal_lacquer',
    clan: 'seal',
    element: 'fire',
    label: 'Fire-Seal triplet (朱印兽 vs 漆印兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'seal_vermilion',
    b: 'seal_wax',
    clan: 'seal',
    element: 'fire',
    label: 'Fire-Seal triplet (朱印兽 vs 蜡印兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'seal_lacquer',
    b: 'seal_wax',
    clan: 'seal',
    element: 'fire',
    label: 'Fire-Seal triplet (漆印兽 vs 蜡印兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'echo_sheng',
    b: 'echo_xiao',
    clan: 'echo',
    element: 'wood',
    label: 'Wood-Echo quartet (笙鸣兽 vs 箫鸣兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'echo_bamboo',
    b: 'echo_zither',
    clan: 'echo',
    element: 'wood',
    label: 'Wood-Echo quartet (竹鸣兽 vs 琴鸣兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'ember_phosphor',
    b: 'ember_billow',
    clan: 'ember',
    element: 'water',
    label: 'Water-Ember pair (磷烬兽 vs 澜烬兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'ember_phosphor',
    b: 'ember_spring',
    clan: 'ember',
    element: 'water',
    label: 'Water-Ember pair (磷烬兽 vs 泉烬兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'ember_forge',
    b: 'ember_chain',
    clan: 'ember',
    element: 'metal',
    label: 'Metal-Ember pair (铸烬兽 vs 链烬兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'seal_inscribe',
    b: 'seal_nail',
    clan: 'seal',
    element: 'metal',
    label: 'Metal-Seal pair (铭印兽 vs 钉印兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'echo_chime',
    b: 'echo_vessel',
    clan: 'echo',
    element: 'earth',
    label: 'Earth-Echo residual pair (磬鸣兽 vs 瓮鸣兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'corrode_mercury',
    b: 'corrode_bronze',
    clan: 'corrode',
    element: 'metal',
    label: 'Metal-Corrode residual pair (汞蚀兽 vs 铜蚀兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
  {
    a: 'corrode_thorn',
    b: 'corrode_gnarl',
    clan: 'corrode',
    element: 'wood',
    label: 'Wood-Corrode residual pair (棘蚀兽 vs 瘤蚀兽)',
    minRadial96: 0.1,
    minRadial28: 0.1,
  },
];

function toStyleIndex4(val: number): 0 | 1 | 2 | 3 {
  const idx = Math.floor(val * 4) % 4;
  if (idx === 1) return 1;
  if (idx === 2) return 2;
  if (idx === 3) return 3;
  return 0;
}

interface ParsedGenomeOverride {
  readonly bodyForm?: 0 | 1 | 2 | 3;
  readonly crownStyle?: 0 | 1 | 2 | 3;
  readonly flankVariant?: 0 | 1 | 2 | 3;
}

function parseSpeciesGenomeOverrides(src: string): Record<string, ParsedGenomeOverride> {
  const startMarker = 'const SPECIES_GENOME_OVERRIDES:';
  const startIdx = src.indexOf(startMarker);
  if (startIdx < 0) {
    throw new Error('SPECIES_GENOME_OVERRIDES table not found in src/render/creatures.ts');
  }
  const openBrace = src.indexOf('= {', startIdx);
  const closeBlock = src.indexOf('\n};', openBrace);
  if (openBrace < 0 || closeBlock < 0) {
    throw new Error('Failed to bound SPECIES_GENOME_OVERRIDES block');
  }
  const block = src.slice(openBrace + 3, closeBlock);
  const result: Record<string, ParsedGenomeOverride> = {};
  const entryRe = /([a-z0-9_]+)\s*:\s*\{([^}]*)\}/g;
  let match: RegExpExecArray | null = entryRe.exec(block);
  while (match !== null) {
    const id = match[1]!;
    const body = match[2]!;
    const readIdx = (field: string): (0 | 1 | 2 | 3) | undefined => {
      const fm = new RegExp(`\\b${field}\\s*:\\s*([0-3])\\b`).exec(body);
      return fm ? (Number(fm[1]) as 0 | 1 | 2 | 3) : undefined;
    };
    result[id] = {
      bodyForm: readIdx('bodyForm'),
      crownStyle: readIdx('crownStyle'),
      flankVariant: readIdx('flankVariant'),
    };
    match = entryRe.exec(block);
  }
  return result;
}

function resolveEffectiveOuterTuple(
  speciesId: string,
  overrides: Readonly<Record<string, ParsedGenomeOverride>>,
): string {
  const rng = createVisualRng(hashVisualSeed(speciesId));
  const archRng = createVisualRng(hashVisualSeed(`${speciesId}:arch`));
  rng(); // phase
  rng(); // aspectX
  rng(); // aspectY
  const baseCrownStyle = toStyleIndex4(rng());
  rng(); // apertureStyle
  rng(); // runeStyle
  const baseBodyForm = toStyleIndex4(archRng());
  archRng(); // coreStyle
  const baseFlankVariant = toStyleIndex4(archRng());
  const ov = overrides[speciesId];
  const bf = ov?.bodyForm ?? baseBodyForm;
  const cr = ov?.crownStyle ?? baseCrownStyle;
  const fl = ov?.flankVariant ?? baseFlankVariant;
  return `${bf}:${cr}:${fl}`;
}

/**
 * All overridden species whose same-clan + same-element neighbors must ALL stay
 * unmistakably separated (>= 0.10 radial silhouette distance at both 96px and 28px,
 * full & undiscovered) so no disambiguation fix creates a new look-alike with any sibling.
 */
const OVERRIDDEN_SPECIES_IDS = [
  'ember_shrine',
  'ember_candle',
  'echo_cresset',
  'ember_hearth',
  'ember_mound',
  'ember_incense',
  'ember_locust',
  'ember_mulberry',
  'corrode_ash',
  'seal_gouge',
  'echo_conch',
  'echo_anvil',
  'echo_ocarina',
  'echo_torch',
  'echo_string',
  'echo_cymbal',
  // Stage 7 R16B overrides
  'seal_vermilion',
  'echo_xiao',
  'echo_zither',
  'echo_drum',
  'ember_phosphor',
  'ember_chain',
  'seal_inscribe',
  'echo_vessel',
  'corrode_bronze',
  'corrode_thorn',
] as const;

afterEach(() => {
  disposeCreatureCaches();
  vi.restoreAllMocks();
});

describe('Stage 7 R13 (art-r15): Global 84-Species Roster Same-Clan+Same-Element Look-Alike Elimination', () => {
  const creaturesPath = path.resolve(__dirname, '../src/render/creatures.ts');

  it('achieves unmistakable rendered 96px & 28px radial silhouette separation (>= 0.10 full & undiscovered, distinct structural & primitiveFamily) across all collision pairs AND every same-clan+same-element partner of all overridden species', () => {
    expect(CONTENT_PACK.species.length).toBeGreaterThanOrEqual(84);

    // Pre-capture full & undiscovered silhouettes at 96px and 28px for all 84 species via drawCreature
    const capturedById = new Map<
      string,
      {
        readonly sp: (typeof CONTENT_PACK.species)[number];
        readonly full96: RosterSilhouetteCapture;
        readonly sil96: RosterSilhouetteCapture;
        readonly full28: RosterSilhouetteCapture;
        readonly sil28: RosterSilhouetteCapture;
      }
    >();

    for (const sp of CONTENT_PACK.species) {
      capturedById.set(sp.id, {
        sp,
        full96: captureRosterSilhouette({ speciesId: sp.id, clan: sp.clan, element: sp.element }, 48, 48, 96, 0),
        sil96: captureRosterSilhouette(
          { speciesId: sp.id, clan: sp.clan, element: sp.element, undiscovered: true },
          48,
          48,
          96,
          0,
        ),
        full28: captureRosterSilhouette({ speciesId: sp.id, clan: sp.clan, element: sp.element }, 14, 14, 28, 0),
        sil28: captureRosterSilhouette(
          { speciesId: sp.id, clan: sp.clan, element: sp.element, undiscovered: true },
          14,
          14,
          28,
          0,
        ),
      });
    }

    const failures: string[] = [];

    // 1) Explicit regression checks on all primary collision pairs (including F4 ember_candle vs ember_incense)
    for (const pair of COLLISION_PAIRS) {
      const a = capturedById.get(pair.a);
      const b = capturedById.get(pair.b);
      expect(a?.sp.clan).toBe(pair.clan);
      expect(a?.sp.element).toBe(pair.element);
      expect(b?.sp.clan).toBe(pair.clan);
      expect(b?.sp.element).toBe(pair.element);

      for (const [size, fullA, fullB, silA, silB, minRadial] of [
        [96, a!.full96, b!.full96, a!.sil96, b!.sil96, pair.minRadial96],
        [28, a!.full28, b!.full28, a!.sil28, b!.sil28, pair.minRadial28],
      ] as const) {
        expect(fullA.structuralSignature).not.toBe(fullB.structuralSignature);
        expect(silA.structuralSignature).not.toBe(silB.structuralSignature);

        if (silA.primitiveFamily === silB.primitiveFamily) {
          failures.push(
            `${pair.label} @${size}px identical sil primitiveFamily (${silA.primitiveFamily})`,
          );
        }

        const fullRadial = radialProfileDistance(fullA.radialSectors, fullB.radialSectors);
        const silRadial = radialProfileDistance(silA.radialSectors, silB.radialSectors);

        if (fullRadial < minRadial) {
          failures.push(
            `${pair.label} @${size}px fullRadial=${fullRadial.toFixed(4)} < ${minRadial.toFixed(2)}`,
          );
        }
        if (silRadial < minRadial) {
          failures.push(
            `${pair.label} @${size}px silRadial=${silRadial.toFixed(4)} < ${minRadial.toFixed(2)}`,
          );
        }
      }
    }

    // 2) Exhaustive partner check: EVERY same-clan + same-element partner of EVERY overridden species
    //    must achieve uniform >= 0.10 radial silhouette separation (full & undiscovered) at BOTH 96px and 28px.
    const src = fs.readFileSync(creaturesPath, 'utf8');
    const parsedOverrides = parseSpeciesGenomeOverrides(src);
    const overriddenSet = new Set<string>([...OVERRIDDEN_SPECIES_IDS, ...Object.keys(parsedOverrides)]);
    const checkedPairs = new Set<string>();
    const partnerFailures: string[] = [];

    for (let i = 0; i < CONTENT_PACK.species.length; i += 1) {
      for (let j = i + 1; j < CONTENT_PACK.species.length; j += 1) {
        const spA = CONTENT_PACK.species[i]!;
        const spB = CONTENT_PACK.species[j]!;
        if (spA.clan !== spB.clan || spA.element !== spB.element) continue;
        if (!overriddenSet.has(spA.id) && !overriddenSet.has(spB.id)) continue;

        const key = `${spA.id}|${spB.id}`;
        checkedPairs.add(key);
        const a = capturedById.get(spA.id)!;
        const b = capturedById.get(spB.id)!;
        const minPartnerThreshold = 0.1;

        for (const [size, fullA, fullB, silA, silB] of [
          [96, a.full96, b.full96, a.sil96, b.sil96],
          [28, a.full28, b.full28, a.sil28, b.sil28],
        ] as const) {
          expect(fullA.structuralSignature).not.toBe(fullB.structuralSignature);
          expect(silA.structuralSignature).not.toBe(silB.structuralSignature);

          const fullRadial = radialProfileDistance(fullA.radialSectors, fullB.radialSectors);
          const silRadial = radialProfileDistance(silA.radialSectors, silB.radialSectors);
          if (fullRadial < minPartnerThreshold || silRadial < minPartnerThreshold) {
            partnerFailures.push(
              `[${spA.clan}/${spA.element}] ${spA.id}(${spA.name}) vs ${spB.id}(${spB.name}) @${size}px full=${fullRadial.toFixed(4)} sil=${silRadial.toFixed(4)} (< ${minPartnerThreshold.toFixed(3)})`,
            );
          }
        }
      }
    }

    expect(checkedPairs.size).toBeGreaterThanOrEqual(25);
    expect(failures, 'All explicit collision pairs must exceed 96px & 28px radial thresholds with distinct primitiveFamily').toEqual([]);
    expect(
      partnerFailures,
      'Zero same-clan+same-element partners of ANY overridden species may fall below radialProfileDistance 0.10 at 96px or 28px',
    ).toEqual([]);

    // 3) Global 136 same-clan+same-element pair sanity & R16B floor guard:
    //    - Zero identical structural or quantized signatures
    //    - Zero pairs across all 136 same-clan+same-element pairs below 0.045 at 96px (full & undiscovered)
    //    - Zero pairs across corrode/echo/ember (and fire/water/wood/earth seal) below 0.045 at 28px
    let totalSameClanElemPairs = 0;
    let globalMinRadial96 = Number.POSITIVE_INFINITY;
    let globalMinRadial28 = Number.POSITIVE_INFINITY;
    let compactMetalSealPairMin28: number | null = null;
    const COMPACT_METAL_SEAL_28_FLOOR = 0.026;
    const floorFailures96: string[] = [];
    const floorFailures28: string[] = [];
    for (let i = 0; i < CONTENT_PACK.species.length; i += 1) {
      for (let j = i + 1; j < CONTENT_PACK.species.length; j += 1) {
        const spA = CONTENT_PACK.species[i]!;
        const spB = CONTENT_PACK.species[j]!;
        if (spA.clan !== spB.clan || spA.element !== spB.element) continue;
        totalSameClanElemPairs += 1;
        const a = capturedById.get(spA.id)!;
        const b = capturedById.get(spB.id)!;
        expect(a.full96.quantizedGeometrySignature).not.toBe(b.full96.quantizedGeometrySignature);
        expect(a.full28.quantizedGeometrySignature).not.toBe(b.full28.quantizedGeometrySignature);
        const f96 = radialProfileDistance(a.full96.radialSectors, b.full96.radialSectors);
        const s96 = radialProfileDistance(a.sil96.radialSectors, b.sil96.radialSectors);
        const f28 = radialProfileDistance(a.full28.radialSectors, b.full28.radialSectors);
        const s28 = radialProfileDistance(a.sil28.radialSectors, b.sil28.radialSectors);
        const d96 = Math.min(f96, s96);
        const d28 = Math.min(f28, s28);
        if (d96 < globalMinRadial96) globalMinRadial96 = d96;
        if (d28 < globalMinRadial28) globalMinRadial28 = d28;
        if (d96 < 0.045) {
          floorFailures96.push(
            `[${spA.clan}/${spA.element}] ${spA.id} vs ${spB.id} @96px full=${f96.toFixed(4)} sil=${s96.toFixed(4)} (< 0.045)`,
          );
        }
        const isKnownCompactMetalSealPair =
          (spA.id === 'seal_script' && spB.id === 'seal_nail') ||
          (spA.id === 'seal_nail' && spB.id === 'seal_script');
        if (isKnownCompactMetalSealPair) {
          compactMetalSealPairMin28 = d28;
          expect(
            d28,
            `[P2-3] seal_script vs seal_nail @28px must stay >= ${COMPACT_METAL_SEAL_28_FLOOR} (full=${f28.toFixed(4)} sil=${s28.toFixed(4)})`,
          ).toBeGreaterThanOrEqual(COMPACT_METAL_SEAL_28_FLOOR);
        } else if (d28 < 0.045) {
          floorFailures28.push(
            `[${spA.clan}/${spA.element}] ${spA.id} vs ${spB.id} @28px full=${f28.toFixed(4)} sil=${s28.toFixed(4)} (< 0.045)`,
          );
        }
      }
    }
    expect(totalSameClanElemPairs).toBeGreaterThanOrEqual(136);
    expect(compactMetalSealPairMin28).not.toBeNull();
    expect(compactMetalSealPairMin28!).toBeGreaterThanOrEqual(COMPACT_METAL_SEAL_28_FLOOR);
    expect(floorFailures96, 'Zero pairs out of all 136 same-clan+same-element pairs may fall below 0.045 at 96px').toEqual([]);
    expect(floorFailures28, 'Zero non-exempt pairs across all 136 same-clan+same-element pairs may fall below 0.045 at 28px').toEqual([]);
    expect(globalMinRadial96).toBeGreaterThanOrEqual(0.045);
    expect(globalMinRadial28).toBeGreaterThanOrEqual(COMPACT_METAL_SEAL_28_FLOOR);
  });

  it('closes P1-2: wires g.aspectY into drawEchoClan and eliminates cross-element same-clan undiscovered silhouette collisions for all overridden species', () => {
    const src = fs.readFileSync(creaturesPath, 'utf8');
    const parsedOverrides = parseSpeciesGenomeOverrides(src);
    const overriddenSet = new Set<string>([...OVERRIDDEN_SPECIES_IDS, ...Object.keys(parsedOverrides)]);

    const silById = new Map<
      string,
      {
        readonly sp: (typeof CONTENT_PACK.species)[number];
        readonly sil96: RosterSilhouetteCapture;
        readonly sil28: RosterSilhouetteCapture;
      }
    >();
    for (const sp of CONTENT_PACK.species) {
      silById.set(sp.id, {
        sp,
        sil96: captureRosterSilhouette(
          { speciesId: sp.id, clan: sp.clan, element: sp.element, undiscovered: true },
          48,
          48,
          96,
          0,
        ),
        sil28: captureRosterSilhouette(
          { speciesId: sp.id, clan: sp.clan, element: sp.element, undiscovered: true },
          14,
          14,
          28,
          0,
        ),
      });
    }

    const crossFailures: string[] = [];

    // 1) Explicit cross-element same-clan undiscovered outer-silhouette distinctness (>= 0.10 at 96px & 28px)
    const crossElementPairs: ReadonlyArray<{
      readonly a: string;
      readonly b: string;
      readonly label: string;
    }> = [
      { a: 'echo_conch', b: 'echo_ocarina', label: 'Echo cross-element (echo_conch vs echo_ocarina)' },
      { a: 'ember_candle', b: 'ember_locust', label: 'Ember cross-element (ember_candle vs ember_locust)' },
    ];
    for (const pair of crossElementPairs) {
      const a = silById.get(pair.a)!;
      const b = silById.get(pair.b)!;
      for (const [size, silA, silB] of [
        [96, a.sil96, b.sil96],
        [28, a.sil28, b.sil28],
      ] as const) {
        if (silA.structuralSignature === silB.structuralSignature) {
          crossFailures.push(`${pair.label} @${size}px identical undiscovered structuralSignature`);
        }
        if (silA.primitiveFamily === silB.primitiveFamily) {
          crossFailures.push(`${pair.label} @${size}px identical undiscovered primitiveFamily (${silA.primitiveFamily})`);
        }
        const silRadial = radialProfileDistance(silA.radialSectors, silB.radialSectors);
        if (silRadial < 0.1) {
          crossFailures.push(`${pair.label} @${size}px undiscovered silRadial=${silRadial.toFixed(4)} < 0.10`);
        }
      }
    }

    // 2) No overridden species may share (bodyForm, crownStyle, flankVariant) with ANY other same-clan species
    const tupleById = new Map<string, string>();
    for (const sp of CONTENT_PACK.species) {
      tupleById.set(sp.id, resolveEffectiveOuterTuple(sp.id, parsedOverrides));
    }
    for (let i = 0; i < CONTENT_PACK.species.length; i += 1) {
      for (let j = i + 1; j < CONTENT_PACK.species.length; j += 1) {
        const spA = CONTENT_PACK.species[i]!;
        const spB = CONTENT_PACK.species[j]!;
        if (spA.clan !== spB.clan) continue;
        if (!overriddenSet.has(spA.id) && !overriddenSet.has(spB.id)) continue;
        const tupA = tupleById.get(spA.id)!;
        const tupB = tupleById.get(spB.id)!;
        if (tupA === tupB) {
          crossFailures.push(
            `[${spA.clan}] ${spA.id}(${spA.element}) vs ${spB.id}(${spB.element}) share outer tuple bf:cr:fl=${tupA}`,
          );
        }
        const a = silById.get(spA.id)!;
        const b = silById.get(spB.id)!;
        if (a.sil96.quantizedGeometrySignature === b.sil96.quantizedGeometrySignature) {
          crossFailures.push(`[${spA.clan}] ${spA.id} vs ${spB.id} @96px identical undiscovered quantizedGeometrySignature`);
        }
        if (a.sil28.quantizedGeometrySignature === b.sil28.quantizedGeometrySignature) {
          crossFailures.push(`[${spA.clan}] ${spA.id} vs ${spB.id} @28px identical undiscovered quantizedGeometrySignature`);
        }
      }
    }

    // 3) drawEchoClan must actively wire g.aspectY into vertical Echo geometry
    const echoFnStart = src.indexOf('function drawEchoClan(');
    const echoFnEnd = src.indexOf('function traceEmberBrazierVessel(', echoFnStart);
    expect(echoFnStart).toBeGreaterThan(-1);
    expect(echoFnEnd).toBeGreaterThan(echoFnStart);
    const echoClanSrc = src.slice(echoFnStart, echoFnEnd);
    if (!echoClanSrc.includes('g.aspectY')) {
      crossFailures.push('drawEchoClan does not reference g.aspectY');
    }
    const conchSil96 = silById.get('echo_conch')!.sil96;
    const flintSil96 = silById.get('echo_flint')!.sil96;
    if (!(conchSil96.height > flintSil96.height + 1.5)) {
      crossFailures.push(
        `echo_conch (ay=1.09, h=${conchSil96.height.toFixed(2)}) must render vertically taller than echo_flint (ay=0.93, h=${flintSil96.height.toFixed(2)})`,
      );
    }

    expect(crossFailures, 'All P1-2 cross-element silhouette & drawEchoClan g.aspectY checks must pass').toEqual([]);
  });

  it('verifies all 84 species via drawCreature at 96px, 64px, 32px, 28px (and 22px Ember clearance) with zero clipping, zero unpainted paths, saveDepth=0, and 21/21 unique signatures per clan', () => {
    const CLANS: readonly ClanId[] = ['corrode', 'seal', 'echo', 'ember'];
    expect(CONTENT_PACK.species.length).toBeGreaterThanOrEqual(84);

    for (const [cx, cy, size] of [
      [48, 48, 96],
      [32, 32, 64],
      [16, 16, 32],
      [14, 14, 28],
    ] as const) {
      const r = size * SPRITE_NORMALIZED.radiusFactor;
      const halfBox = size <= 40 ? r : size * 0.54;

      for (const clan of CLANS) {
        const clanSpecies = CONTENT_PACK.species.filter((sp) => sp.clan === clan);
        expect(clanSpecies.length).toBeGreaterThanOrEqual(21);

        const structSigs = new Set<string>();
        const geoSigs = new Set<string>();

        for (const sp of clanSpecies) {
          const normal = captureRosterSilhouette(
            { speciesId: sp.id, clan: sp.clan, element: sp.element },
            cx,
            cy,
            size,
            0,
          );
          expect(normal.unpaintedPathCount, `${sp.id}@${size}px unpainted paths`).toBe(0);
          expect(normal.saveDepth, `${sp.id}@${size}px saveDepth`).toBe(0);
          expect(normal.minSaveDepth, `${sp.id}@${size}px minSaveDepth`).toBe(0);
          expect(normal.nonFiniteCalls, `${sp.id}@${size}px nonFinite`).toEqual([]);
          expect(normal.forbiddenColorDetected, `${sp.id}@${size}px forbidden hex`).toBe(false);
          expect(normal.shadowBlurUsed, `${sp.id}@${size}px shadowBlur`).toBe(false);

          expect(normal.minX, `${sp.id}@${size}px clipped left`).toBeGreaterThanOrEqual(cx - halfBox);
          expect(normal.maxX, `${sp.id}@${size}px clipped right`).toBeLessThanOrEqual(cx + halfBox);
          expect(normal.minY, `${sp.id}@${size}px clipped top`).toBeGreaterThanOrEqual(cy - halfBox);
          expect(normal.maxY, `${sp.id}@${size}px clipped bottom`).toBeLessThanOrEqual(cy + halfBox);
          if (size === 28) {
            expect(
              normal.minStrokeY,
              `${sp.id}@28px (14,14) stroke top=${normal.minStrokeY.toFixed(2)}px kissed y=0 edge`,
            ).toBeGreaterThanOrEqual(0.5);
          }

          // Hold element fixed to 'metal' to verify pure structural & quantized geometry uniqueness
          const fixedElem = captureRosterSilhouette(
            { speciesId: sp.id, clan, element: 'metal' },
            cx,
            cy,
            size,
            0,
          );
          structSigs.add(fixedElem.structuralSignature);
          geoSigs.add(fixedElem.quantizedGeometrySignature);
        }

        expect(
          structSigs.size,
          `${clan}@${size}px must preserve ${clanSpecies.length}/${clanSpecies.length} unique structural signatures`,
        ).toBe(clanSpecies.length);
        expect(
          geoSigs.size,
          `${clan}@${size}px must preserve ${clanSpecies.length}/${clanSpecies.length} unique quantized geometry signatures`,
        ).toBe(clanSpecies.length);
      }
    }

    // Extra animated top-clearance sweep on all 21 Ember species at 28px and 22px
    const emberSpecies = CONTENT_PACK.species.filter((sp) => sp.clan === 'ember');
    const animTimes = [0, 0.45, 0.9, 1.35, 1.8, 2.25] as const;
    for (const [cx, cy, size, minStrokePx] of [
      [14, 14, 28, 0.5],
      [11, 11, 22, 0.75],
    ] as const) {
      const r = size * SPRITE_NORMALIZED.radiusFactor;
      for (const sp of emberSpecies) {
        for (const t of animTimes) {
          const cap = captureRosterSilhouette(
            { speciesId: sp.id, clan: 'ember', element: sp.element },
            cx,
            cy,
            size,
            t,
          );
          expect(cap.unpaintedPathCount).toBe(0);
          expect(cap.saveDepth).toBe(0);
          expect(cap.minY, `${sp.id}@${size}px t=${t} top >= -0.90r`).toBeGreaterThanOrEqual(cy - r * 0.9);
          expect(cap.minY - (cy - r), `${sp.id}@${size}px t=${t} top margin >= 1.5px`).toBeGreaterThanOrEqual(1.5);
          expect(cap.minStrokeY, `${sp.id}@${size}px t=${t} minStrokeY`).toBeGreaterThanOrEqual(minStrokePx);
        }
      }
    }
  });

  it('enforces strict neutral-only RGB undiscovered palette (hex + rgba), warm-ivory hitFlash, 64px & isBoss sweeps, zero Map.set churn, and creatures.ts source redlines across all overridden species', () => {
    const checkIds = Array.from(
      new Set<string>([
        ...OVERRIDDEN_SPECIES_IDS,
        'ember_kiln',
        'ember_lamp',
        'corrode_fume',
        'seal_nail',
        'echo_well',
        'echo_chime',
      ]),
    );

    const specs: CreatureRenderSpec[] = checkIds.map((id) => {
      const sp = CONTENT_PACK.species.find((s) => s.id === id)!;
      return { speciesId: sp.id, clan: sp.clan, element: sp.element };
    });

    for (const [cx, cy, size] of [
      [14, 14, 28],
      [32, 32, 64],
      [48, 48, 96],
    ] as const) {
      for (const spec of specs) {
        // 1) Undiscovered mode: EVERY painted color (hex OR rgba) must be strictly within neutral undiscovered RGB palette
        const undisc = captureRosterSilhouette({ ...spec, undiscovered: true }, cx, cy, size, 0);
        expect(undisc.unpaintedPathCount, `${spec.speciesId}@${size}px undisc unpainted`).toBe(0);
        expect(undisc.saveDepth, `${spec.speciesId}@${size}px undisc saveDepth`).toBe(0);
        expect(undisc.minSaveDepth, `${spec.speciesId}@${size}px undisc minSaveDepth`).toBe(0);
        expect(undisc.nonFiniteCalls, `${spec.speciesId}@${size}px undisc nonFinite`).toEqual([]);
        expect(undisc.forbiddenColorDetected).toBe(false);
        expect(undisc.shadowBlurUsed).toBe(false);
        expect(undisc.paintColors.length).toBeGreaterThan(0);
        expect(undisc.paintColors).toContain(PALETTE.borderStrong);

        for (const color of undisc.paintColors) {
          const rgbKey = parseColorRgbKey(color);
          expect(
            rgbKey,
            `${spec.speciesId}@${size}px undiscovered emitted unparseable color "${color}"`,
          ).not.toBeNull();
          expect(
            ALLOWED_UNDISCOVERED_RGB.has(rgbKey!),
            `${spec.speciesId}@${size}px undiscovered leaked non-neutral color "${color}" (rgb=${rgbKey})`,
          ).toBe(true);
          expect(
            FORBIDDEN_PIGMENT_RGB.has(rgbKey!),
            `${spec.speciesId}@${size}px undiscovered leaked clan/element pigment "${color}" (rgb=${rgbKey})`,
          ).toBe(false);
        }

        // 2) HitFlash mode
        const flashed = captureRosterSilhouette({ ...spec, hitFlash: 0.8 }, cx, cy, size, 0);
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

    // 3) Expanded Boss mode sweep (22px, 28px, 64px, 96px x timestamps x facing right/left)
    const bossTimes = [0, 0.45, 1.1, 2.2] as const;
    const bossFacings = ['right', 'left'] as const;
    for (const [cx, cy, size] of [
      [11, 11, 22],
      [14, 14, 28],
      [32, 32, 64],
      [48, 48, 96],
    ] as const) {
      const r = size * SPRITE_NORMALIZED.radiusFactor;
      const halfBox = size <= 40 ? r : size * 0.54;
      for (const spec of specs) {
        for (const t of bossTimes) {
          for (const facing of bossFacings) {
            const boss = captureRosterSilhouette({ ...spec, isBoss: true, facing }, cx, cy, size, t);
            expect(boss.unpaintedPathCount, `${spec.speciesId}@${size}px t=${t} ${facing} boss unpainted`).toBe(0);
            expect(boss.saveDepth, `${spec.speciesId}@${size}px t=${t} ${facing} boss saveDepth`).toBe(0);
            expect(boss.minSaveDepth, `${spec.speciesId}@${size}px t=${t} ${facing} boss minSaveDepth`).toBe(0);
            expect(boss.nonFiniteCalls, `${spec.speciesId}@${size}px t=${t} ${facing} boss nonFinite`).toEqual([]);
            expect(boss.forbiddenColorDetected, `${spec.speciesId}@${size}px t=${t} ${facing} boss pure hex`).toBe(false);
            expect(boss.shadowBlurUsed, `${spec.speciesId}@${size}px t=${t} ${facing} boss shadowBlur`).toBe(false);
            expect(boss.minX, `${spec.speciesId}@${size}px t=${t} ${facing} boss clipped left`).toBeGreaterThanOrEqual(cx - halfBox);
            expect(boss.maxX, `${spec.speciesId}@${size}px t=${t} ${facing} boss clipped right`).toBeLessThanOrEqual(cx + halfBox);
            expect(boss.minY, `${spec.speciesId}@${size}px t=${t} ${facing} boss clipped top`).toBeGreaterThanOrEqual(cy - halfBox);
            expect(boss.maxY, `${spec.speciesId}@${size}px t=${t} ${facing} boss clipped bottom`).toBeLessThanOrEqual(cy + halfBox);
          }
        }
      }
    }

    // 4) Steady-state zero Map.set churn after warm frame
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

    for (const spec of specs) {
      drawCreature(spyCtx, spec, 48, 48, 96, 0);
    }
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    for (let f = 1; f <= 8; f += 1) {
      for (const spec of specs) {
        drawCreature(spyCtx, spec, 48, 48, 96, f * 0.12);
      }
    }
    expect(mapSetSpy).toHaveBeenCalledTimes(0);

    // 5) Strict source redlines on src/render/creatures.ts
    const src = fs.readFileSync(creaturesPath, 'utf8');
    expect(src).not.toContain('=>');
    expect(src).not.toContain('shadow' + 'Blur');
    expect(src).not.toContain('Math.' + 'random');
    expect(src).not.toMatch(/#(?:000000|ffffff|000|fff)\b/i);
    expect(src).not.toMatch(/setLineDash\s*\(\s*\[/);
  });

  it('closes P2-3: degrades cleanly with 0 throws and saveDepth === 0 on hostile ctx objects with throwing getters', () => {
    const makeTrackingCtx = (): {
      ctx: Record<string, unknown>;
      getSaveDepth: () => number;
      getMinSaveDepth: () => number;
      getPaints: () => number;
    } => {
      let saveDepth = 0;
      let minSaveDepth = 0;
      let paints = 0;
      const noop = (): void => {};
      const ctx: Record<string, unknown> = {
        fillStyle: PALETTE.inkDeep,
        strokeStyle: PALETTE.inkDeep,
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        miterLimit: 10,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        save(): void {
          saveDepth += 1;
        },
        restore(): void {
          saveDepth -= 1;
          if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
        },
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
        clip: noop,
        clearRect: noop,
        fillRect: noop,
        setTransform: noop,
        fill(): void {
          paints += 1;
        },
        stroke(): void {
          paints += 1;
        },
        drawImage: noop,
        createLinearGradient: () => ({ addColorStop: noop }),
        createRadialGradient: () => ({ addColorStop: noop }),
        getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      };
      return {
        ctx,
        getSaveDepth: () => saveDepth,
        getMinSaveDepth: () => minSaveDepth,
        getPaints: () => paints,
      };
    };

    const defineThrowingGetter = (obj: Record<string, unknown>, prop: string): void => {
      Object.defineProperty(obj, prop, {
        configurable: true,
        enumerable: true,
        get(): never {
          throw new Error(`hostile getter on ${prop}`);
        },
      });
    };

    const spec: CreatureRenderSpec = {
      speciesId: 'echo_ocarina',
      clan: 'echo',
      element: 'earth',
    };

    // 1) Throwing getters on required primitives inspected by hasCreatureDrawPrimitives
    for (const prop of ['save', 'restore', 'arc'] as const) {
      const h = makeTrackingCtx();
      defineThrowingGetter(h.ctx, prop);
      expect(
        () => drawCreature(h.ctx as unknown as CanvasRenderingContext2D, spec, 48, 48, 96, 0),
        `throwing getter on ctx.${prop} must not throw`,
      ).not.toThrow();
      expect(h.getSaveDepth()).toBe(0);
      expect(h.getMinSaveDepth()).toBe(0);
    }

    // 2) Throwing getter on ctx.setLineDash across normal, undiscovered, and boss passes
    for (const variant of [
      spec,
      { ...spec, undiscovered: true },
      { ...spec, isBoss: true },
    ] as const) {
      const h = makeTrackingCtx();
      defineThrowingGetter(h.ctx, 'setLineDash');
      expect(
        () => drawCreature(h.ctx as unknown as CanvasRenderingContext2D, variant, 48, 48, 96, 0),
        'throwing getter on ctx.setLineDash must degrade cleanly',
      ).not.toThrow();
      expect(h.getSaveDepth()).toBe(0);
      expect(h.getMinSaveDepth()).toBe(0);
      expect(h.getPaints()).toBeGreaterThan(0);
    }

    // 3) Throwing getters on ctx.drawImage and ctx.getTransform with OffscreenCanvas & document active
    const prevOffscreen = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
    const prevDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    class StubOffscreenCanvas {
      width: number;
      height: number;
      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
      }
      getContext(): CanvasRenderingContext2D {
        return makeTrackingCtx().ctx as unknown as CanvasRenderingContext2D;
      }
    }
    try {
      Object.defineProperty(globalThis, 'OffscreenCanvas', {
        configurable: true,
        writable: true,
        value: StubOffscreenCanvas,
      });
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: {
          createElement: () => ({
            width: 0,
            height: 0,
            getContext: () => makeTrackingCtx().ctx,
          }),
        },
      });

      for (const prop of ['drawImage', 'getTransform'] as const) {
        // Cache-eligible size (48px -> hits resolveCreatureCacheScaleFactor)
        const cacheHostile = makeTrackingCtx();
        defineThrowingGetter(cacheHostile.ctx, prop);
        expect(
          () => drawCreature(cacheHostile.ctx as unknown as CanvasRenderingContext2D, spec, 24, 24, 48, 0),
          `throwing getter on ctx.${prop} at cache size 48px must degrade cleanly`,
        ).not.toThrow();
        expect(cacheHostile.getSaveDepth()).toBe(0);
        expect(cacheHostile.getMinSaveDepth()).toBe(0);
        expect(cacheHostile.getPaints()).toBeGreaterThan(0);

        // Source-atop hitFlash path (96px + hitFlash > 0 -> hits tryDrawWithSourceAtopFlash)
        const flashHostile = makeTrackingCtx();
        defineThrowingGetter(flashHostile.ctx, prop);
        expect(
          () =>
            drawCreature(
              flashHostile.ctx as unknown as CanvasRenderingContext2D,
              { ...spec, hitFlash: 0.8 },
              48,
              48,
              96,
              0,
            ),
          `throwing getter on ctx.${prop} during hitFlash must degrade cleanly`,
        ).not.toThrow();
        expect(flashHostile.getSaveDepth()).toBe(0);
        expect(flashHostile.getMinSaveDepth()).toBe(0);
        expect(flashHostile.getPaints()).toBeGreaterThan(0);
      }
    } finally {
      if (prevOffscreen === undefined) {
        Reflect.deleteProperty(globalThis, 'OffscreenCanvas');
      } else {
        Object.defineProperty(globalThis, 'OffscreenCanvas', prevOffscreen);
      }
      if (prevDocument === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDocument);
      }
    }

    // 4) Throwing getters on optional drawing helpers (gradients, ellipse, quadraticCurveTo) & prewarm clip/rect
    for (const prop of [
      'createLinearGradient',
      'createRadialGradient',
      'ellipse',
      'quadraticCurveTo',
    ] as const) {
      const h = makeTrackingCtx();
      defineThrowingGetter(h.ctx, prop);
      expect(
        () => drawCreature(h.ctx as unknown as CanvasRenderingContext2D, spec, 48, 48, 96, 0),
        `throwing getter on ctx.${prop} must degrade cleanly`,
      ).not.toThrow();
      expect(h.getSaveDepth()).toBe(0);
      expect(h.getMinSaveDepth()).toBe(0);
      expect(h.getPaints()).toBeGreaterThan(0);
    }

    for (const prop of ['rect', 'clip'] as const) {
      const h = makeTrackingCtx();
      defineThrowingGetter(h.ctx, prop);
      expect(
        () => prewarmCreatureRenderer([spec], [64], h.ctx as unknown as CanvasRenderingContext2D),
        `throwing getter on targetCtx.${prop} in prewarmCreatureRenderer must degrade cleanly`,
      ).not.toThrow();
      expect(h.getSaveDepth()).toBe(0);
      expect(h.getMinSaveDepth()).toBe(0);
    }
  });

  it('closes P1-3: keeps all 84 species within true 28x28 (14,14) full-stroke bounds including rim-backer across peak positive and negative breath', () => {
    const captureFullStrokeBounds = (
      spec: CreatureRenderSpec,
      cx: number,
      cy: number,
      size: number,
      timeSec: number,
    ): {
      minStrokeX: number;
      maxStrokeX: number;
      minStrokeY: number;
      maxStrokeY: number;
    } => {
      let m: Matrix2D = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
      let lineWidth = 1;
      let lineJoin = 'miter';
      let miterLimit = 10;
      const stack: Array<{ m: Matrix2D; lineWidth: number; lineJoin: string; miterLimit: number }> = [];
      let curPoints: Array<readonly [number, number]> = [];
      let curSegs: Array<{
        p0: readonly [number, number];
        t0: readonly [number, number];
        p1: readonly [number, number];
        t1: readonly [number, number];
      }> = [];
      let curClosed = false;
      let curEllipseOnly = false;
      let curOps = 0;
      let startX = 0;
      let startY = 0;
      let lastX = 0;
      let lastY = 0;

      let minStrokeX = Number.POSITIVE_INFINITY;
      let maxStrokeX = Number.NEGATIVE_INFINITY;
      let minStrokeY = Number.POSITIVE_INFINITY;
      let maxStrokeY = Number.NEGATIVE_INFINITY;

      const toWorld = (lx: number, ly: number): readonly [number, number] => [
        m.a * lx + m.c * ly + m.e,
        m.b * lx + m.d * ly + m.f,
      ];
      const pushPt = (lx: number, ly: number): void => {
        curPoints.push(toWorld(lx, ly));
      };
      const recordBounds = (padX: number, padY: number, withMiter: boolean): void => {
        if (curEllipseOnly) return;
        for (const [px, py] of curPoints) {
          if (px - padX < minStrokeX) minStrokeX = px - padX;
          if (px + padX > maxStrokeX) maxStrokeX = px + padX;
          if (py - padY < minStrokeY) minStrokeY = py - padY;
          if (py + padY > maxStrokeY) maxStrokeY = py + padY;
        }
        if (withMiter && lineJoin === 'miter' && curSegs.length >= 2) {
          const n = curSegs.length;
          for (let i = 0; i < n; i += 1) {
            if (!curClosed && i === n - 1) continue;
            const segA = curSegs[i]!;
            const segB = curSegs[(i + 1) % n]!;
            const curr = segA.p1;
            // Incoming vector points back along segA from curr; outgoing points forward along segB from curr
            const v1x = segA.t1[0] - curr[0];
            const v1y = segA.t1[1] - curr[1];
            const v2x = segB.t0[0] - curr[0];
            const v2y = segB.t0[1] - curr[1];
            const l1 = Math.hypot(v1x, v1y);
            const l2 = Math.hypot(v2x, v2y);
            if (l1 <= 1e-4 || l2 <= 1e-4) continue;
            const u1x = v1x / l1;
            const u1y = v1y / l1;
            const u2x = v2x / l2;
            const u2y = v2y / l2;
            const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
            const sinHalf = Math.sqrt(Math.max(1e-6, (1 - dot) * 0.5));
            const miterRatio = 1 / sinHalf;
            if (miterRatio <= miterLimit) {
              const bx = -(u1x + u2x);
              const by = -(u1y + u2y);
              const bl = Math.hypot(bx, by);
              if (bl > 1e-4) {
                const spikeX = curr[0] + (bx / bl) * padX * miterRatio;
                const spikeY = curr[1] + (by / bl) * padY * miterRatio;
                if (spikeX < minStrokeX) minStrokeX = spikeX;
                if (spikeX > maxStrokeX) maxStrokeX = spikeX;
                if (spikeY < minStrokeY) minStrokeY = spikeY;
                if (spikeY > maxStrokeY) maxStrokeY = spikeY;
              }
            }
          }
        }
      };

      const noop = (): void => {};
      const ctx = {
        fillStyle: PALETTE.inkDeep,
        strokeStyle: PALETTE.inkDeep,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        lineCap: 'butt',
        get lineWidth(): number {
          return lineWidth;
        },
        set lineWidth(v: number) {
          lineWidth = v;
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
          miterLimit = v;
        },
        save(): void {
          stack.push({ m: { ...m }, lineWidth, lineJoin, miterLimit });
        },
        restore(): void {
          const prev = stack.pop();
          if (prev) {
            m = prev.m;
            lineWidth = prev.lineWidth;
            lineJoin = prev.lineJoin;
            miterLimit = prev.miterLimit;
          }
        },
        translate(tx: number, ty: number): void {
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
          m = { a: m.a * sx, b: m.b * sx, c: m.c * sy, d: m.d * sy, e: m.e, f: m.f };
        },
        rotate(rad: number): void {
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
        setLineDash: noop,
        beginPath(): void {
          curPoints = [];
          curSegs = [];
          curClosed = false;
          curEllipseOnly = false;
          curOps = 0;
        },
        closePath(): void {
          if (Math.hypot(lastX - startX, lastY - startY) > 1e-4) {
            const p0 = toWorld(lastX, lastY);
            const p1 = toWorld(startX, startY);
            curSegs.push({ p0, t0: p1, p1, t1: p0 });
          }
          curClosed = true;
        },
        moveTo(x: number, y: number): void {
          curOps += 1;
          startX = x;
          startY = y;
          lastX = x;
          lastY = y;
          pushPt(x, y);
        },
        lineTo(x: number, y: number): void {
          curOps += 1;
          const p0 = toWorld(lastX, lastY);
          const p1 = toWorld(x, y);
          if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) > 1e-4) {
            curSegs.push({ p0, t0: p1, p1, t1: p0 });
          }
          lastX = x;
          lastY = y;
          pushPt(x, y);
        },
        quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
          curOps += 2;
          const x0 = lastX;
          const y0 = lastY;
          const p0 = toWorld(x0, y0);
          const cp = toWorld(cpx, cpy);
          const p1 = toWorld(x, y);
          curSegs.push({ p0, t0: cp, p1, t1: cp });
          const ts = [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1];
          const denomX = x0 - 2 * cpx + x;
          if (Math.abs(denomX) > 1e-6) {
            const tx = (x0 - cpx) / denomX;
            if (tx > 0 && tx < 1) ts.push(tx);
          }
          const denomY = y0 - 2 * cpy + y;
          if (Math.abs(denomY) > 1e-6) {
            const ty = (y0 - cpy) / denomY;
            if (ty > 0 && ty < 1) ts.push(ty);
          }
          for (const t of ts) {
            const mt = 1 - t;
            pushPt(
              mt * mt * x0 + 2 * mt * t * cpx + t * t * x,
              mt * mt * y0 + 2 * mt * t * cpy + t * t * y,
            );
          }
          lastX = x;
          lastY = y;
        },
        bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
          curOps += 3;
          const x0 = lastX;
          const y0 = lastY;
          const p0 = toWorld(x0, y0);
          const cp1 = toWorld(cp1x, cp1y);
          const cp2 = toWorld(cp2x, cp2y);
          const p1 = toWorld(x, y);
          curSegs.push({ p0, t0: cp1, p1, t1: cp2 });
          for (let i = 1; i <= 16; i += 1) {
            const t = i / 16;
            const mt = 1 - t;
            pushPt(
              mt * mt * mt * x0 + 3 * mt * mt * t * cp1x + 3 * mt * t * t * cp2x + t * t * t * x,
              mt * mt * mt * y0 + 3 * mt * mt * t * cp1y + 3 * mt * t * t * cp2y + t * t * t * y,
            );
          }
          lastX = x;
          lastY = y;
        },
        arc(x: number, y: number, r: number, sa: number, ea: number, ccw = false): void {
          curOps += 1;
          const sweep = ccw ? sa - ea : ea - sa;
          const eff = Math.abs(sweep) < 1e-6 ? Math.PI * 2 : sweep;
          for (let i = 0; i <= 32; i += 1) {
            const ang = ccw ? sa - (eff * i) / 32 : sa + (eff * i) / 32;
            pushPt(x + Math.cos(ang) * r, y + Math.sin(ang) * r);
          }
          lastX = x + Math.cos(ea) * r;
          lastY = y + Math.sin(ea) * r;
        },
        ellipse(): void {
          if (curOps === 0) curEllipseOnly = true;
          curOps += 1;
        },
        fill(): void {
          recordBounds(0, 0, false);
        },
        stroke(): void {
          const sx = Math.hypot(m.a, m.b);
          const sy = Math.hypot(m.c, m.d);
          recordBounds(lineWidth * Math.max(0.001, sx) * 0.5, lineWidth * Math.max(0.001, sy) * 0.5, true);
        },
        createLinearGradient: () => ({ addColorStop: noop }),
        createRadialGradient: () => ({ addColorStop: noop }),
        getTransform: () => ({ ...m }),
      } as unknown as CanvasRenderingContext2D;

      drawCreature(ctx, spec, cx, cy, size, timeSec);
      return { minStrokeX, maxStrokeX, minStrokeY, maxStrokeY };
    };

    const failures: string[] = [];
    for (const sp of CONTENT_PACK.species) {
      const phase = createVisualRng(hashVisualSeed(sp.id))() * Math.PI * 2;
      const tPos = ((((Math.PI * 0.5 - phase) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / 2.1;
      const tNeg = ((((Math.PI * 1.5 - phase) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / 2.1;
      const spec: CreatureRenderSpec = { speciesId: sp.id, clan: sp.clan, element: sp.element };
      for (const [label, t] of [
        ['t=0', 0],
        ['breath+1', tPos],
        ['breath-1', tNeg],
      ] as const) {
        const b = captureFullStrokeBounds(spec, 14, 14, 28, t);
        if (b.maxStrokeY > 26.8) {
          failures.push(`${sp.id} (${sp.clan}) @ ${label}: maxStrokeY=${b.maxStrokeY.toFixed(3)} > 26.8`);
        }
        if (b.minStrokeY < 0.5) {
          failures.push(`${sp.id} (${sp.clan}) @ ${label}: minStrokeY=${b.minStrokeY.toFixed(3)} < 0.5`);
        }
        if (b.minStrokeX < 0.2) {
          failures.push(`${sp.id} (${sp.clan}) @ ${label}: minStrokeX=${b.minStrokeX.toFixed(3)} < 0.2`);
        }
        if (b.maxStrokeX > 27.8) {
          failures.push(`${sp.id} (${sp.clan}) @ ${label}: maxStrokeX=${b.maxStrokeX.toFixed(3)} > 27.8`);
        }
      }
    }

    expect(failures).toEqual([]);
  });

  it('closes P2-1: seats circular ringForm===3 Echo crowns cleanly on -outerR without burying (echo_cymbal/echo_string) or detaching (echo_ocarina)', () => {
    const measureRingForm3CrownSeat = (
      spec: CreatureRenderSpec,
      size: number,
    ): {
      crownBaseY: number;
      crownTopY: number;
      ringTopCenterY: number;
      ringTopOuterEdgeY: number;
      outerTotalWidthWorld: number;
    } => {
      let m: Matrix2D = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
      let lineWidth = 1;
      let fillStyle: unknown = PALETTE.inkDeep;
      let strokeStyle: unknown = PALETTE.inkDeep;
      const stack: Array<{ m: Matrix2D; lineWidth: number; fillStyle: unknown; strokeStyle: unknown }> = [];
      let curPoints: Array<readonly [number, number]> = [];
      let curArc: { x: number; y: number; r: number; sa: number; ea: number } | null = null;

      let crownBaseY = Number.NEGATIVE_INFINITY;
      let crownTopY = Number.POSITIVE_INFINITY;
      let sawMainRing = false;
      let ringTopCenterY = Number.NaN;
      let ringTopOuterEdgeY = Number.NaN;
      let outerTotalWidthWorld = Number.NaN;

      const toWorld = (lx: number, ly: number): readonly [number, number] => [
        m.a * lx + m.c * ly + m.e,
        m.b * lx + m.d * ly + m.f,
      ];
      const noop = (): void => {};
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
        lineCap: 'butt',
        lineJoin: 'miter',
        miterLimit: 10,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        save(): void {
          stack.push({ m: { ...m }, lineWidth, fillStyle, strokeStyle });
        },
        restore(): void {
          const prev = stack.pop();
          if (prev) {
            m = prev.m;
            lineWidth = prev.lineWidth;
            fillStyle = prev.fillStyle;
            strokeStyle = prev.strokeStyle;
          }
        },
        translate(tx: number, ty: number): void {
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
          m = { a: m.a * sx, b: m.b * sx, c: m.c * sy, d: m.d * sy, e: m.e, f: m.f };
        },
        rotate(rad: number): void {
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
        setLineDash: noop,
        beginPath(): void {
          curPoints = [];
          curArc = null;
        },
        closePath: noop,
        moveTo(x: number, y: number): void {
          curPoints.push(toWorld(x, y));
        },
        lineTo(x: number, y: number): void {
          curPoints.push(toWorld(x, y));
        },
        quadraticCurveTo(_cpx: number, _cpy: number, x: number, y: number): void {
          curPoints.push(toWorld(x, y));
        },
        bezierCurveTo(_c1x: number, _c1y: number, _c2x: number, _c2y: number, x: number, y: number): void {
          curPoints.push(toWorld(x, y));
        },
        arc(x: number, y: number, r: number, sa: number, ea: number): void {
          curArc = { x, y, r, sa, ea };
        },
        ellipse: noop,
        fill(): void {
          // Crown polygon fills occur with fillStyle === PALETTE.inkMid BEFORE the main outer ring is stroked.
          if (!sawMainRing && fillStyle === PALETTE.inkMid && curPoints.length > 0) {
            for (const [, py] of curPoints) {
              if (py > crownBaseY) crownBaseY = py;
              if (py < crownTopY) crownTopY = py;
            }
          }
        },
        stroke(): void {
          // Main circular outer ring halo stroke (RGBA_CLAN_ECHO_86 / 92) has curArc at (0,0) with full break arc after crown.
          if (
            !sawMainRing &&
            curArc !== null &&
            curArc.x === 0 &&
            curArc.y === 0 &&
            typeof strokeStyle === 'string' &&
            strokeStyle.startsWith('rgba(') &&
            (strokeStyle.endsWith('0.860)') ||
              strokeStyle.endsWith('0.86)') ||
              strokeStyle.endsWith('0.920)') ||
              strokeStyle.endsWith('0.92)'))
          ) {
            const sy = Math.hypot(m.c, m.d);
            const [, ringCy] = toWorld(0, 0);
            const outerRWorld = curArc.r * sy;
            outerTotalWidthWorld = lineWidth * sy;
            ringTopCenterY = ringCy - outerRWorld;
            ringTopOuterEdgeY = ringTopCenterY - outerTotalWidthWorld * 0.5;
            sawMainRing = true;
          }
        },
        createLinearGradient: () => ({ addColorStop: noop }),
        createRadialGradient: () => ({ addColorStop: noop }),
        getTransform: () => ({ ...m }),
      } as unknown as CanvasRenderingContext2D;

      drawCreature(ctx, spec, size * 0.5, size * 0.5, size, 0);
      return { crownBaseY, crownTopY, ringTopCenterY, ringTopOuterEdgeY, outerTotalWidthWorld };
    };

    const ring3Cases: readonly CreatureRenderSpec[] = [
      { speciesId: 'echo_cymbal', clan: 'echo', element: 'metal' },
      { speciesId: 'echo_string', clan: 'echo', element: 'fire' },
      { speciesId: 'echo_ocarina', clan: 'echo', element: 'earth' },
      { speciesId: 'echo_sheng', clan: 'echo', element: 'wood' },
    ];

    for (const spec of ring3Cases) {
      for (const size of [96, 28] as const) {
        const seat = measureRingForm3CrownSeat(spec, size);
        expect(Number.isFinite(seat.ringTopCenterY), `${spec.speciesId}@${size}px must capture outer ring`).toBe(true);
        expect(Number.isFinite(seat.crownBaseY), `${spec.speciesId}@${size}px must capture crown`).toBe(true);
        // 1) Crown must attach cleanly into the outer ring rim (NOT float detached above ringTopOuterEdgeY)
        expect(
          seat.crownBaseY,
          `${spec.speciesId}@${size}px crown detached above outer ring edge`,
        ).toBeGreaterThanOrEqual(seat.ringTopOuterEdgeY);
        // 2) Crown must sit clearly above -outerR near the top rim (NOT buried 40-50% behind the ring)
        expect(
          seat.crownBaseY,
          `${spec.speciesId}@${size}px crown buried behind outer ring`,
        ).toBeLessThanOrEqual(seat.ringTopOuterEdgeY + seat.outerTotalWidthWorld * 0.2);
        expect(
          seat.crownBaseY,
          `${spec.speciesId}@${size}px crown base must sit clearly above -outerR`,
        ).toBeLessThan(seat.ringTopCenterY - seat.outerTotalWidthWorld * 0.3);
      }
    }
  });

  it('closes P1-4: degrades cleanly with 0 throws, saveDepth===0, and restored globalAlpha on hostile lineCap/lineJoin/miterLimit getters and setters', () => {
    const makeHostileStrokePropCtx = (
      prop: 'lineCap' | 'lineJoin' | 'miterLimit',
      mode: 'get' | 'set' | 'both',
      initialAlpha = 0.8,
    ): {
      ctx: CanvasRenderingContext2D;
      getSaveDepth: () => number;
      getMinSaveDepth: () => number;
      getPaints: () => number;
      getGlobalAlpha: () => number;
      getPaintAlphas: () => readonly number[];
    } => {
      let saveDepth = 0;
      let minSaveDepth = 0;
      let paints = 0;
      let globalAlpha = initialAlpha;
      const paintAlphas: number[] = [];
      let lineCap = 'butt';
      let lineJoin = 'miter';
      let miterLimit = 10;
      const alphaStack: number[] = [];
      const noop = (): void => {};

      const raw: Record<string, unknown> = {
        fillStyle: PALETTE.inkDeep,
        strokeStyle: PALETTE.inkDeep,
        lineWidth: 1,
        globalCompositeOperation: 'source-over',
        get globalAlpha(): number {
          return globalAlpha;
        },
        set globalAlpha(v: number) {
          globalAlpha = v;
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
          miterLimit = v;
        },
        save(): void {
          saveDepth += 1;
          alphaStack.push(globalAlpha);
        },
        restore(): void {
          saveDepth -= 1;
          if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
          const prev = alphaStack.pop();
          if (prev !== undefined) globalAlpha = prev;
        },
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
        fill(): void {
          paints += 1;
          paintAlphas.push(globalAlpha);
        },
        stroke(): void {
          paints += 1;
          paintAlphas.push(globalAlpha);
        },
        createLinearGradient: () => ({ addColorStop: noop }),
        createRadialGradient: () => ({ addColorStop: noop }),
        getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      };

      const defaultValue = prop === 'lineCap' ? 'butt' : prop === 'lineJoin' ? 'miter' : 10;
      Object.defineProperty(raw, prop, {
        configurable: true,
        enumerable: true,
        get(): unknown {
          if (mode === 'get' || mode === 'both') {
            throw new Error(`hostile getter on ctx.${prop}`);
          }
          return defaultValue;
        },
        set(): void {
          if (mode === 'set' || mode === 'both') {
            throw new Error(`hostile setter on ctx.${prop}`);
          }
        },
      });

      return {
        ctx: raw as unknown as CanvasRenderingContext2D,
        getSaveDepth: () => saveDepth,
        getMinSaveDepth: () => minSaveDepth,
        getPaints: () => paints,
        getGlobalAlpha: () => globalAlpha,
        getPaintAlphas: () => paintAlphas,
      };
    };

    // Find a real echo species with flankVariant === 0 so drawEchoWaveArc runs with alphaScale = 0.76 < 1
    const echoFlank0 = CONTENT_PACK.species.find((sp) => {
      if (sp.clan !== 'echo') return false;
      const archRng = createVisualRng(hashVisualSeed(`${sp.id}:arch`));
      archRng();
      archRng();
      const flank = Math.floor(archRng() * 4) % 4;
      return flank === 0 && !['echo_cresset', 'echo_conch', 'echo_anvil', 'echo_ocarina', 'echo_torch', 'echo_string', 'echo_cymbal', 'echo_xiao', 'echo_zither', 'echo_drum', 'echo_vessel'].includes(sp.id);
    });
    expect(echoFlank0).toBeDefined();

    const targetSpecs: readonly CreatureRenderSpec[] = [
      { speciesId: echoFlank0!.id, clan: 'echo', element: echoFlank0!.element },
      { speciesId: 'echo_cymbal', clan: 'echo', element: 'metal' },
      { speciesId: 'ember_candle', clan: 'ember', element: 'fire' },
      { speciesId: 'corrode_ash', clan: 'corrode', element: 'fire' },
      { speciesId: 'seal_gouge', clan: 'seal', element: 'metal' },
    ];

    for (const prop of ['lineCap', 'lineJoin', 'miterLimit'] as const) {
      for (const mode of ['get', 'set', 'both'] as const) {
        for (const base of targetSpecs) {
          for (const variant of [
            base,
            { ...base, undiscovered: true },
            { ...base, isBoss: true },
          ] as const) {
            for (const size of [28, 64, 96] as const) {
              const h = makeHostileStrokePropCtx(prop, mode, 0.8);
              expect(
                () => drawCreature(h.ctx, variant, size * 0.5, size * 0.5, size, 0.5),
                `${base.speciesId}@${size}px undisc=${Boolean(variant.undiscovered)} boss=${Boolean(variant.isBoss)} hostile ${mode} on ctx.${prop}`,
              ).not.toThrow();
              expect(h.getSaveDepth()).toBe(0);
              expect(h.getMinSaveDepth()).toBe(0);
              expect(h.getPaints()).toBeGreaterThan(0);
              expect(h.getGlobalAlpha()).toBeCloseTo(0.8, 6);
            }
          }
        }
      }
    }

    // Specifically verify drawEchoWaveArc restores globalAlpha BEFORE subsequent runes when ctx.lineCap setter throws:
    // drawEchoWaveArc(0.76) -> restores 0.8 -> primary floating rune paints at 0.8 * 0.92 = 0.736 -> secondary rune paints at 0.8 * 0.85 = 0.68 (NOT leaked 0.8 * 0.76 * 0.92 / 0.85).
    const echoAlphaCheck = makeHostileStrokePropCtx('lineCap', 'set', 0.8);
    expect(() =>
      drawCreature(
        echoAlphaCheck.ctx,
        { speciesId: echoFlank0!.id, clan: 'echo', element: echoFlank0!.element },
        48,
        48,
        96,
        0.5,
      ),
    ).not.toThrow();
    expect(echoAlphaCheck.getSaveDepth()).toBe(0);
    expect(echoAlphaCheck.getGlobalAlpha()).toBeCloseTo(0.8, 6);
    const alphas = echoAlphaCheck.getPaintAlphas();
    const waveAlphaIdx = alphas.findIndex((a) => Math.abs(a - 0.8 * 0.76) < 1e-6);
    expect(waveAlphaIdx).toBeGreaterThan(-1);
    // Primary floating rune right after the 0.76 wave arcs must see restored 0.8 * 0.92 = 0.736 alpha
    expect(alphas.slice(waveAlphaIdx + 1).some((a) => Math.abs(a - 0.8 * 0.92) < 1e-6)).toBe(true);
    // Secondary floating rune at the very end must see 0.8 * 0.85 = 0.68 (proving zero 0.76 leak)
    expect(alphas[alphas.length - 1]).toBeCloseTo(0.8 * 0.85, 6);
  });

  it('[P1-3 / 83ed20fe P1-2] keeps drawSealClan bodyForm === 3 twin scroll endcaps strictly clear of flanking jade tablets (both half-strokes deducted) across [22, 28, 64, 96, 128] x [full, undiscovered, flash] and >= 1.2px gap for seal_jade@96px/128px', () => {
    const src = fs.readFileSync(creaturesPath, 'utf8');
    const parsedOverrides = parseSpeciesGenomeOverrides(src);

    const bodyForm3Seals = CONTENT_PACK.species.filter((sp) => {
      if (sp.clan !== 'seal') return false;
      return resolveEffectiveOuterTuple(sp.id, parsedOverrides).startsWith('3:');
    });
    const ids = bodyForm3Seals.map((sp) => sp.id);
    expect(ids).toContain('seal_jade');
    expect(ids).toContain('seal_inscribe');
    expect(ids).toContain('seal_wax');
    expect(ids).toContain('seal_ink');
    expect(ids).toContain('seal_gate');
    expect(bodyForm3Seals.length).toBeGreaterThanOrEqual(5);

    type SealPass = 'full' | 'undiscovered' | 'flash';

    const measureSealScrollVsTablets = (
      spec: CreatureRenderSpec,
      size: number,
      pass: SealPass,
    ): {
      readonly scrollOuterEdge: number;
      readonly tabletInnerEdge: number;
      readonly scrollCount: number;
      readonly tabletCount: number;
    } => {
      let inBodySpace = false;
      let localTx = 0;
      let localTy = 0;
      const tfStack: Array<{ inBodySpace: boolean; localTx: number; localTy: number }> = [];
      let fillStyle: unknown = PALETTE.inkDeep;
      let strokeStyle: unknown = PALETTE.inkDeep;
      let lineWidth = 1;
      let curXs: number[] = [];
      let curYs: number[] = [];
      let lastX = 0;
      let lastY = 0;
      let scrollOuterEdge = 0;
      let tabletInnerEdge = Number.POSITIVE_INFINITY;
      let scrollCount = 0;
      let tabletCount = 0;

      const noop = (): void => {};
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
        lineCap: 'butt',
        lineJoin: 'miter',
        miterLimit: 10,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        save(): void {
          tfStack.push({ inBodySpace, localTx, localTy });
        },
        restore(): void {
          const prev = tfStack.pop();
          if (prev !== undefined) {
            inBodySpace = prev.inBodySpace;
            localTx = prev.localTx;
            localTy = prev.localTy;
          }
        },
        setLineDash: noop,
        rotate: noop,
        translate(tx: number, ty: number): void {
          if (inBodySpace) {
            localTx += tx;
            localTy += ty;
          }
        },
        scale(sx: number, sy: number): void {
          if (!inBodySpace && sx > 0 && sy > 0) {
            inBodySpace = true;
            localTx = 0;
            localTy = 0;
          }
        },
        beginPath(): void {
          curXs = [];
          curYs = [];
        },
        closePath: noop,
        moveTo(x: number, y: number): void {
          lastX = x;
          lastY = y;
          curXs.push(localTx + x);
          curYs.push(y);
        },
        lineTo(x: number, y: number): void {
          lastX = x;
          lastY = y;
          curXs.push(localTx + x);
          curYs.push(y);
        },
        quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
          const x0 = lastX;
          const y0 = lastY;
          for (let step = 1; step <= 10; step += 1) {
            const t = step / 10;
            const mt = 1 - t;
            curXs.push(localTx + mt * mt * x0 + 2 * mt * t * cpx + t * t * x);
            curYs.push(mt * mt * y0 + 2 * mt * t * cpy + t * t * y);
          }
          lastX = x;
          lastY = y;
        },
        bezierCurveTo(
          cp1x: number,
          cp1y: number,
          cp2x: number,
          cp2y: number,
          x: number,
          y: number,
        ): void {
          const x0 = lastX;
          const y0 = lastY;
          for (let step = 1; step <= 10; step += 1) {
            const t = step / 10;
            const mt = 1 - t;
            curXs.push(
              localTx +
                mt * mt * mt * x0 +
                3 * mt * mt * t * cp1x +
                3 * mt * t * t * cp2x +
                t * t * t * x,
            );
            curYs.push(
              mt * mt * mt * y0 +
                3 * mt * mt * t * cp1y +
                3 * mt * t * t * cp2y +
                t * t * t * y,
            );
          }
          lastX = x;
          lastY = y;
        },
        arc(x: number, y: number, rad: number): void {
          curXs.push(localTx + x - rad, localTx + x + rad);
          curYs.push(y - rad, y + rad);
        },
        ellipse: noop,
        rect(x: number, y: number, w: number, h: number): void {
          curXs.push(localTx + x, localTx + x + w);
          curYs.push(y, y + h);
        },
        fill: noop,
        stroke(): void {
          if (!inBodySpace || curXs.length === 0) return;
          const matchesPassStroke =
            pass === 'full'
              ? strokeStyle === CLAN_COLORS.seal
              : pass === 'undiscovered'
                ? strokeStyle === PALETTE.borderStrong
                : typeof strokeStyle === 'string' && strokeStyle.startsWith('rgba(255, 246, 223,');
          if (!matchesPassStroke) return;

          const minX = Math.min(...curXs);
          const maxX = Math.max(...curXs);
          const midY = (Math.min(...curYs) + Math.max(...curYs)) * 0.5;
          // Twin horizontal scroll endcaps sit symmetrically at x=0 and offset sy != 0 (8-vertex chamfered rects)
          if (
            Math.abs(localTx) < 1e-4 &&
            Math.abs(localTy) < 1e-4 &&
            curXs.length === 8 &&
            Math.abs(minX + maxX) < 1e-4 &&
            Math.abs(midY) > 1e-4
          ) {
            scrollCount += 1;
            const edge = maxX + lineWidth * 0.5;
            if (edge > scrollOuterEdge) scrollOuterEdge = edge;
          } else if (
            Math.abs(localTx) > 1e-4 &&
            curXs.length >= 6 &&
            Math.abs(midY) < 1e-4
          ) {
            tabletCount += 1;
            for (const bx of curXs) {
              const inner = Math.abs(bx) - lineWidth * 0.5;
              if (inner < tabletInnerEdge) tabletInnerEdge = inner;
            }
          }
        },
        createLinearGradient: () => ({ addColorStop: noop }),
        createRadialGradient: () => ({ addColorStop: noop }),
        getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      } as unknown as CanvasRenderingContext2D;

      const renderSpec: CreatureRenderSpec =
        pass === 'undiscovered'
          ? { ...spec, undiscovered: true }
          : pass === 'flash'
            ? { ...spec, hitFlash: 0.8 }
            : spec;
      drawCreature(ctx, renderSpec, size * 0.5, size * 0.5, size, 0);
      return { scrollOuterEdge, tabletInnerEdge, scrollCount, tabletCount };
    };

    const collisions: string[] = [];
    const jadeGaps: string[] = [];
    const jadeStrictMoatGaps: string[] = [];
    for (const sp of bodyForm3Seals) {
      const tuple = resolveEffectiveOuterTuple(sp.id, parsedOverrides);
      for (const size of [22, 28, 64, 96, 128] as const) {
        for (const pass of ['full', 'undiscovered', 'flash'] as const) {
          const res = measureSealScrollVsTablets(
            { speciesId: sp.id, clan: sp.clan, element: sp.element },
            size,
            pass,
          );
          expect(res.scrollCount, `${sp.id}@${size}px(${pass}) scrollCount`).toBe(2);
          expect(res.tabletCount, `${sp.id}@${size}px(${pass}) tabletCount`).toBe(2);
          const gap = res.tabletInnerEdge - res.scrollOuterEdge;
          if (!(gap > 0)) {
            collisions.push(
              `${sp.id}(tuple=${tuple})@${size}px(${pass}) scrollOuterEdge=${res.scrollOuterEdge.toFixed(3)} >= tabletInnerEdge=${res.tabletInnerEdge.toFixed(3)} (gap=${gap.toFixed(3)})`,
            );
          }
          if (sp.id === 'seal_jade' && (size === 96 || size === 128) && !(gap >= 1.2)) {
            jadeGaps.push(
              `${sp.id}@${size}px(${pass}) gap=${gap.toFixed(3)} < 1.200`,
            );
          }
          if (sp.id === 'seal_jade' && size === 96 && !(gap >= 1.8)) {
            jadeStrictMoatGaps.push(
              `${sp.id}@96px(${pass}) gap=${gap.toFixed(3)} < 1.800`,
            );
          }
          if (sp.id === 'seal_jade' && size === 128 && !(gap >= 2.4)) {
            jadeStrictMoatGaps.push(
              `${sp.id}@128px(${pass}) gap=${gap.toFixed(3)} < 2.400`,
            );
          }
        }
      }
    }
    expect(
      collisions,
      'All bodyForm === 3 seal species scroll endcaps must maintain positive stroke-to-stroke clearance from flanking jade tablets across [22, 28, 64, 96, 128] x [full, undiscovered, flash]',
    ).toEqual([]);
    expect(
      jadeGaps,
      'seal_jade at 96px and 128px must retain >= 1.2px crisp stroke-to-stroke dark gap',
    ).toEqual([]);
    expect(
      jadeStrictMoatGaps,
      'seal_jade non-tiny stroke-to-stroke moat must be >= 1.8px at 96px and >= 2.4px at 128px across [full, undiscovered, flash]',
    ).toEqual([]);
  });

  it('[Live-16801 / 9a4ceaf1] strokes every flankVariant === 3 seal curved flank tablet with lineJoin === "round" across [28, 96, 128] x [full, undiscovered, flash], restores caller lineJoin cleanly, and degrades without throwing on hostile lineJoin getter/setter', () => {
    const src = fs.readFileSync(creaturesPath, 'utf8');
    const parsedOverrides = parseSpeciesGenomeOverrides(src);

    const flank3Seals = CONTENT_PACK.species.filter((sp) => {
      if (sp.clan !== 'seal') return false;
      return resolveEffectiveOuterTuple(sp.id, parsedOverrides).endsWith(':3');
    });
    const flank3Ids = flank3Seals.map((sp) => sp.id);
    expect(flank3Ids).toContain('seal_jade');
    expect(flank3Seals.length).toBeGreaterThanOrEqual(2);

    type SealPass = 'full' | 'undiscovered' | 'flash';

    const inspectFlank3TabletLineJoins = (
      spec: CreatureRenderSpec,
      size: number,
      pass: SealPass,
    ): {
      readonly tabletStrokeJoins: readonly string[];
      readonly postTabletUntranslateJoins: readonly string[];
      readonly finalLineJoin: string;
      readonly saveDepth: number;
      readonly minSaveDepth: number;
    } => {
      let inBodySpace = false;
      let localTx = 0;
      let localTy = 0;
      let lineJoin = 'miter';
      let strokeStyle: unknown = PALETTE.inkDeep;
      let saveDepth = 0;
      let minSaveDepth = 0;
      const stack: Array<{ inBodySpace: boolean; localTx: number; localTy: number; lineJoin: string }> = [];
      let curQuadCount = 0;
      let curPointCount = 0;
      let sawTabletStrokeAtCurrentTranslate = false;
      const tabletStrokeJoins: string[] = [];
      const postTabletUntranslateJoins: string[] = [];

      const noop = (): void => {};
      const ctx = {
        fillStyle: PALETTE.inkDeep,
        get strokeStyle(): unknown {
          return strokeStyle;
        },
        set strokeStyle(v: unknown) {
          strokeStyle = v;
        },
        lineWidth: 1,
        lineCap: 'butt',
        get lineJoin(): string {
          return lineJoin;
        },
        set lineJoin(v: string) {
          lineJoin = v;
        },
        miterLimit: 10,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        save(): void {
          saveDepth += 1;
          stack.push({ inBodySpace, localTx, localTy, lineJoin });
        },
        restore(): void {
          saveDepth -= 1;
          if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
          const prev = stack.pop();
          if (prev !== undefined) {
            inBodySpace = prev.inBodySpace;
            localTx = prev.localTx;
            localTy = prev.localTy;
            lineJoin = prev.lineJoin;
          }
        },
        setLineDash: noop,
        rotate: noop,
        translate(tx: number, ty: number): void {
          if (inBodySpace) {
            const wasDisplacedX = Math.abs(localTx) > 1e-4;
            localTx += tx;
            localTy += ty;
            if (wasDisplacedX && Math.abs(localTx) < 1e-4 && sawTabletStrokeAtCurrentTranslate) {
              postTabletUntranslateJoins.push(lineJoin);
              sawTabletStrokeAtCurrentTranslate = false;
            }
          }
        },
        scale(sx: number, sy: number): void {
          if (!inBodySpace && sx > 0 && sy > 0) {
            inBodySpace = true;
            localTx = 0;
            localTy = 0;
          }
        },
        beginPath(): void {
          curQuadCount = 0;
          curPointCount = 0;
        },
        closePath: noop,
        moveTo(): void {
          curPointCount += 1;
        },
        lineTo(): void {
          curPointCount += 1;
        },
        quadraticCurveTo(): void {
          curQuadCount += 1;
          curPointCount += 1;
        },
        bezierCurveTo(): void {
          curPointCount += 1;
        },
        arc: noop,
        ellipse: noop,
        rect: noop,
        fill: noop,
        stroke(): void {
          if (!inBodySpace || curPointCount === 0) return;
          const matchesPassStroke =
            pass === 'full'
              ? strokeStyle === CLAN_COLORS.seal
              : pass === 'undiscovered'
                ? strokeStyle === PALETTE.borderStrong
                : typeof strokeStyle === 'string' && strokeStyle.startsWith('rgba(255, 246, 223,');
          if (!matchesPassStroke) return;
          // flankVariant === 3 crescent tablet is translated horizontally (|localTx| > 0) and traced with 2 quadraticCurveTo cusps
          if (Math.abs(localTx) > 1e-4 && curQuadCount === 2) {
            tabletStrokeJoins.push(lineJoin);
            sawTabletStrokeAtCurrentTranslate = true;
          }
        },
        createLinearGradient: () => ({ addColorStop: noop }),
        createRadialGradient: () => ({ addColorStop: noop }),
        getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      } as unknown as CanvasRenderingContext2D;

      const renderSpec: CreatureRenderSpec =
        pass === 'undiscovered'
          ? { ...spec, undiscovered: true }
          : pass === 'flash'
            ? { ...spec, hitFlash: 0.8 }
            : spec;
      drawCreature(ctx, renderSpec, size * 0.5, size * 0.5, size, 0);
      return {
        tabletStrokeJoins,
        postTabletUntranslateJoins,
        finalLineJoin: lineJoin,
        saveDepth,
        minSaveDepth,
      };
    };

    const badJoins: string[] = [];
    const badRestores: string[] = [];
    for (const sp of flank3Seals) {
      for (const size of [28, 96, 128] as const) {
        for (const pass of ['full', 'undiscovered', 'flash'] as const) {
          const res = inspectFlank3TabletLineJoins(
            { speciesId: sp.id, clan: sp.clan, element: sp.element },
            size,
            pass,
          );
          expect(res.tabletStrokeJoins.length, `${sp.id}@${size}px(${pass}) curved tablet stroke count`).toBe(2);
          expect(res.postTabletUntranslateJoins.length, `${sp.id}@${size}px(${pass}) untranslate count`).toBe(2);
          expect(res.saveDepth, `${sp.id}@${size}px(${pass}) saveDepth`).toBe(0);
          expect(res.minSaveDepth, `${sp.id}@${size}px(${pass}) minSaveDepth`).toBe(0);
          expect(res.finalLineJoin, `${sp.id}@${size}px(${pass}) final caller lineJoin`).toBe('miter');
          if (!res.tabletStrokeJoins.every((j) => j === 'round')) {
            badJoins.push(`${sp.id}@${size}px(${pass}) joins=[${res.tabletStrokeJoins.join(',')}]`);
          }
          if (!res.postTabletUntranslateJoins.every((j) => j === 'miter')) {
            badRestores.push(`${sp.id}@${size}px(${pass}) postTabletJoins=[${res.postTabletUntranslateJoins.join(',')}]`);
          }
        }
      }
    }
    expect(
      badJoins,
      'Every flankVariant === 3 curved tablet stroke must use lineJoin === "round" to prevent acute cusp miter spikes across [28, 96, 128] x [full, undiscovered, flash]',
    ).toEqual([]);
    expect(
      badRestores,
      'drawSealFlankTablet must restore caller lineJoin ("miter") cleanly in finally before ctx.translate(-tx, -ty)',
    ).toEqual([]);

    // Hostile throwing ctx.lineJoin getter/setter/both across flankVariant === 3 seals x [28, 96, 128] x [full, undiscovered, flash]
    const makeHostileLineJoinCtx = (mode: 'get' | 'set' | 'both') => {
      let saveDepth = 0;
      let minSaveDepth = 0;
      let strokes = 0;
      const noop = (): void => {};
      const raw: Record<string, unknown> = {
        fillStyle: PALETTE.inkDeep,
        strokeStyle: PALETTE.inkDeep,
        lineWidth: 1,
        lineCap: 'butt',
        miterLimit: 10,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        save(): void {
          saveDepth += 1;
        },
        restore(): void {
          saveDepth -= 1;
          if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
        },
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
        stroke(): void {
          strokes += 1;
        },
        createLinearGradient: () => ({ addColorStop: noop }),
        createRadialGradient: () => ({ addColorStop: noop }),
        getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      };
      Object.defineProperty(raw, 'lineJoin', {
        configurable: true,
        enumerable: true,
        get(): unknown {
          if (mode === 'get' || mode === 'both') {
            throw new Error('hostile getter on ctx.lineJoin');
          }
          return 'miter';
        },
        set(): void {
          if (mode === 'set' || mode === 'both') {
            throw new Error('hostile setter on ctx.lineJoin');
          }
        },
      });
      return {
        ctx: raw as unknown as CanvasRenderingContext2D,
        getSaveDepth: () => saveDepth,
        getMinSaveDepth: () => minSaveDepth,
        getStrokes: () => strokes,
      };
    };

    for (const sp of flank3Seals) {
      for (const mode of ['get', 'set', 'both'] as const) {
        for (const size of [28, 96, 128] as const) {
          for (const pass of ['full', 'undiscovered', 'flash'] as const) {
            const h = makeHostileLineJoinCtx(mode);
            const renderSpec: CreatureRenderSpec =
              pass === 'undiscovered'
                ? { speciesId: sp.id, clan: sp.clan, element: sp.element, undiscovered: true }
                : pass === 'flash'
                  ? { speciesId: sp.id, clan: sp.clan, element: sp.element, hitFlash: 0.8 }
                  : { speciesId: sp.id, clan: sp.clan, element: sp.element };
            expect(
              () => drawCreature(h.ctx, renderSpec, size * 0.5, size * 0.5, size, 0),
              `${sp.id}@${size}px(${pass}) hostile ${mode} on ctx.lineJoin`,
            ).not.toThrow();
            expect(h.getSaveDepth()).toBe(0);
            expect(h.getMinSaveDepth()).toBe(0);
            expect(h.getStrokes()).toBeGreaterThan(0);
          }
        }
      }
    }
  });

  it('[Stage 7 R20B] eliminates horizontal x=0/x=27 rimBacker micro-halo across all 84 species x 6 breath frames x [full, undiscovered, flash] at 28x28 (minStrokeX >= 0.9, maxStrokeX <= 27.1)', () => {
    const captureFullStrokeBounds28 = (
      spec: CreatureRenderSpec,
      timeSec: number,
    ): {
      minStrokeX: number;
      maxStrokeX: number;
      minStrokeY: number;
      maxStrokeY: number;
    } => {
      let m: Matrix2D = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
      let lineWidth = 1;
      let lineJoin = 'miter';
      let miterLimit = 10;
      const stack: Array<{ m: Matrix2D; lineWidth: number; lineJoin: string; miterLimit: number }> = [];
      let curPoints: Array<readonly [number, number]> = [];
      let curSegs: Array<{
        p0: readonly [number, number];
        t0: readonly [number, number];
        p1: readonly [number, number];
        t1: readonly [number, number];
      }> = [];
      let curClosed = false;
      let curEllipseOnly = false;
      let curOps = 0;
      let startX = 0;
      let startY = 0;
      let lastX = 0;
      let lastY = 0;

      let minStrokeX = Number.POSITIVE_INFINITY;
      let maxStrokeX = Number.NEGATIVE_INFINITY;
      let minStrokeY = Number.POSITIVE_INFINITY;
      let maxStrokeY = Number.NEGATIVE_INFINITY;

      const toWorld = (lx: number, ly: number): readonly [number, number] => [
        m.a * lx + m.c * ly + m.e,
        m.b * lx + m.d * ly + m.f,
      ];
      const pushPt = (lx: number, ly: number): void => {
        curPoints.push(toWorld(lx, ly));
      };
      const recordBounds = (padX: number, padY: number, withMiter: boolean): void => {
        if (curEllipseOnly) return;
        for (const [px, py] of curPoints) {
          if (px - padX < minStrokeX) minStrokeX = px - padX;
          if (px + padX > maxStrokeX) maxStrokeX = px + padX;
          if (py - padY < minStrokeY) minStrokeY = py - padY;
          if (py + padY > maxStrokeY) maxStrokeY = py + padY;
        }
        if (withMiter && lineJoin === 'miter' && curSegs.length >= 2) {
          const n = curSegs.length;
          for (let i = 0; i < n; i += 1) {
            if (!curClosed && i === n - 1) continue;
            const segA = curSegs[i]!;
            const segB = curSegs[(i + 1) % n]!;
            const curr = segA.p1;
            const v1x = segA.t1[0] - curr[0];
            const v1y = segA.t1[1] - curr[1];
            const v2x = segB.t0[0] - curr[0];
            const v2y = segB.t0[1] - curr[1];
            const l1 = Math.hypot(v1x, v1y);
            const l2 = Math.hypot(v2x, v2y);
            if (l1 <= 1e-4 || l2 <= 1e-4) continue;
            const u1x = v1x / l1;
            const u1y = v1y / l1;
            const u2x = v2x / l2;
            const u2y = v2y / l2;
            const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
            const sinHalf = Math.sqrt(Math.max(1e-6, (1 - dot) * 0.5));
            const miterRatio = 1 / sinHalf;
            if (miterRatio <= miterLimit) {
              const bx = -(u1x + u2x);
              const by = -(u1y + u2y);
              const bl = Math.hypot(bx, by);
              if (bl > 1e-4) {
                const spikeX = curr[0] + (bx / bl) * padX * miterRatio;
                const spikeY = curr[1] + (by / bl) * padY * miterRatio;
                if (spikeX < minStrokeX) minStrokeX = spikeX;
                if (spikeX > maxStrokeX) maxStrokeX = spikeX;
                if (spikeY < minStrokeY) minStrokeY = spikeY;
                if (spikeY > maxStrokeY) maxStrokeY = spikeY;
              }
            }
          }
        }
      };

      const noop = (): void => {};
      const ctx = {
        fillStyle: PALETTE.inkDeep,
        strokeStyle: PALETTE.inkDeep,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        lineCap: 'butt',
        get lineWidth(): number {
          return lineWidth;
        },
        set lineWidth(v: number) {
          lineWidth = v;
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
          miterLimit = v;
        },
        save(): void {
          stack.push({ m: { ...m }, lineWidth, lineJoin, miterLimit });
        },
        restore(): void {
          const prev = stack.pop();
          if (prev) {
            m = prev.m;
            lineWidth = prev.lineWidth;
            lineJoin = prev.lineJoin;
            miterLimit = prev.miterLimit;
          }
        },
        translate(tx: number, ty: number): void {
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
          m = { a: m.a * sx, b: m.b * sx, c: m.c * sy, d: m.d * sy, e: m.e, f: m.f };
        },
        rotate(rad: number): void {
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
        setLineDash: noop,
        beginPath(): void {
          curPoints = [];
          curSegs = [];
          curClosed = false;
          curEllipseOnly = false;
          curOps = 0;
        },
        closePath(): void {
          if (Math.hypot(lastX - startX, lastY - startY) > 1e-4) {
            const p0 = toWorld(lastX, lastY);
            const p1 = toWorld(startX, startY);
            curSegs.push({ p0, t0: p1, p1, t1: p0 });
          }
          curClosed = true;
        },
        moveTo(x: number, y: number): void {
          curOps += 1;
          startX = x;
          startY = y;
          lastX = x;
          lastY = y;
          pushPt(x, y);
        },
        lineTo(x: number, y: number): void {
          curOps += 1;
          const p0 = toWorld(lastX, lastY);
          const p1 = toWorld(x, y);
          if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) > 1e-4) {
            curSegs.push({ p0, t0: p1, p1, t1: p0 });
          }
          lastX = x;
          lastY = y;
          pushPt(x, y);
        },
        quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
          curOps += 2;
          const x0 = lastX;
          const y0 = lastY;
          const p0 = toWorld(x0, y0);
          const cp = toWorld(cpx, cpy);
          const p1 = toWorld(x, y);
          curSegs.push({ p0, t0: cp, p1, t1: cp });
          const ts = [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1];
          const denomX = x0 - 2 * cpx + x;
          if (Math.abs(denomX) > 1e-6) {
            const tx = (x0 - cpx) / denomX;
            if (tx > 0 && tx < 1) ts.push(tx);
          }
          const denomY = y0 - 2 * cpy + y;
          if (Math.abs(denomY) > 1e-6) {
            const ty = (y0 - cpy) / denomY;
            if (ty > 0 && ty < 1) ts.push(ty);
          }
          for (const t of ts) {
            const mt = 1 - t;
            pushPt(
              mt * mt * x0 + 2 * mt * t * cpx + t * t * x,
              mt * mt * y0 + 2 * mt * t * cpy + t * t * y,
            );
          }
          lastX = x;
          lastY = y;
        },
        bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
          curOps += 3;
          const x0 = lastX;
          const y0 = lastY;
          const p0 = toWorld(x0, y0);
          const cp1 = toWorld(cp1x, cp1y);
          const cp2 = toWorld(cp2x, cp2y);
          const p1 = toWorld(x, y);
          curSegs.push({ p0, t0: cp1, p1, t1: cp2 });
          for (let i = 1; i <= 16; i += 1) {
            const t = i / 16;
            const mt = 1 - t;
            pushPt(
              mt * mt * mt * x0 + 3 * mt * mt * t * cp1x + 3 * mt * t * t * cp2x + t * t * t * x,
              mt * mt * mt * y0 + 3 * mt * mt * t * cp1y + 3 * mt * t * t * cp2y + t * t * t * y,
            );
          }
          lastX = x;
          lastY = y;
        },
        arc(x: number, y: number, r: number, sa: number, ea: number, ccw = false): void {
          curOps += 1;
          const sweep = ccw ? sa - ea : ea - sa;
          const eff = Math.abs(sweep) < 1e-6 ? Math.PI * 2 : sweep;
          for (let i = 0; i <= 32; i += 1) {
            const ang = ccw ? sa - (eff * i) / 32 : sa + (eff * i) / 32;
            pushPt(x + Math.cos(ang) * r, y + Math.sin(ang) * r);
          }
          lastX = x + Math.cos(ea) * r;
          lastY = y + Math.sin(ea) * r;
        },
        ellipse(): void {
          if (curOps === 0) curEllipseOnly = true;
          curOps += 1;
        },
        fill(): void {
          recordBounds(0, 0, false);
        },
        stroke(): void {
          const sx = Math.hypot(m.a, m.b);
          const sy = Math.hypot(m.c, m.d);
          recordBounds(lineWidth * Math.max(0.001, sx) * 0.5, lineWidth * Math.max(0.001, sy) * 0.5, true);
        },
        createLinearGradient: () => ({ addColorStop: noop }),
        createRadialGradient: () => ({ addColorStop: noop }),
        getTransform: () => ({ ...m }),
      } as unknown as CanvasRenderingContext2D;

      drawCreature(ctx, spec, 14, 14, 28, timeSec);
      return { minStrokeX, maxStrokeX, minStrokeY, maxStrokeY };
    };

    const failures: string[] = [];
    const worstPerSpecies: string[] = [];
    for (const sp of CONTENT_PACK.species) {
      const phase = createVisualRng(hashVisualSeed(sp.id))() * Math.PI * 2;
      const twoPi = Math.PI * 2;
      const tBreathPos = ((((Math.PI * 0.5 - phase) % twoPi) + twoPi) % twoPi) / 2.1;
      const tBreathNeg = ((((Math.PI * 1.5 - phase) % twoPi) + twoPi) % twoPi) / 2.1;
      const tDriftPos = ((((-phase) % twoPi) + twoPi) % twoPi) / 1.9;
      const tDriftNeg = ((((Math.PI - phase) % twoPi) + twoPi) % twoPi) / 1.9;
      const tWavePos = ((((Math.PI * 0.5 - phase) % twoPi) + twoPi) % twoPi) / 2.8;
      const frames: ReadonlyArray<readonly [string, number]> = [
        ['t=0', 0],
        ['breath+1', tBreathPos],
        ['breath-1', tBreathNeg],
        ['drift+1', tDriftPos],
        ['drift-1', tDriftNeg],
        ['wave+1', tWavePos],
      ];

      let spMinX = Number.POSITIVE_INFINITY;
      let spMaxX = Number.NEGATIVE_INFINITY;
      let spMinTag = '';
      let spMaxTag = '';

      for (const pass of ['full', 'undiscovered', 'flash'] as const) {
        const spec: CreatureRenderSpec =
          pass === 'undiscovered'
            ? { speciesId: sp.id, clan: sp.clan, element: sp.element, undiscovered: true }
            : pass === 'flash'
              ? { speciesId: sp.id, clan: sp.clan, element: sp.element, hitFlash: 0.8 }
              : { speciesId: sp.id, clan: sp.clan, element: sp.element };
        for (const [label, t] of frames) {
          const b = captureFullStrokeBounds28(spec, t);
          if (b.minStrokeX < spMinX) {
            spMinX = b.minStrokeX;
            spMinTag = `${pass}@${label}`;
          }
          if (b.maxStrokeX > spMaxX) {
            spMaxX = b.maxStrokeX;
            spMaxTag = `${pass}@${label}`;
          }
          if (b.minStrokeX < 0.9 || b.maxStrokeX > 27.1) {
            failures.push(
              `${sp.id} (${sp.clan}/${pass}@${label}): minStrokeX=${b.minStrokeX.toFixed(3)}, maxStrokeX=${b.maxStrokeX.toFixed(3)}`,
            );
          }
          if (b.minStrokeY < 0.5 || b.maxStrokeY > 26.8) {
            failures.push(
              `${sp.id} (${sp.clan}/${pass}@${label}): minStrokeY=${b.minStrokeY.toFixed(3)}, maxStrokeY=${b.maxStrokeY.toFixed(3)}`,
            );
          }
        }
      }
      if (spMinX < 0.9 || spMaxX > 27.1) {
        worstPerSpecies.push(
          `${sp.id} (${sp.clan}): minX=${spMinX.toFixed(3)}(${spMinTag}), maxX=${spMaxX.toFixed(3)}(${spMaxTag})`,
        );
      }
    }

    expect(
      worstPerSpecies,
      `All 84 species must keep >= 0.9px clean left/right stroke clearance inside [0, 28] (minStrokeX >= 0.9, maxStrokeX <= 27.1) across 6 breath/drift/wave frames x [full, undiscovered, flash]. Offenders (${worstPerSpecies.length}): ${worstPerSpecies.join('; ')}`,
    ).toEqual([]);
    expect(failures).toEqual([]);

    // Also verify hostile ctx.miterLimit getter/setter on tiny ember flankVariant === 1 (ember_beacon) degrades cleanly with saveDepth === 0
    for (const mode of ['get', 'set', 'both'] as const) {
      for (const pass of ['full', 'undiscovered', 'flash'] as const) {
        let saveDepth = 0;
        let minSaveDepth = 0;
        let paints = 0;
        const noop = (): void => {};
        const raw: Record<string, unknown> = {
          fillStyle: PALETTE.inkDeep,
          strokeStyle: PALETTE.inkDeep,
          lineWidth: 1,
          lineCap: 'butt',
          lineJoin: 'miter',
          globalAlpha: 1,
          globalCompositeOperation: 'source-over',
          save(): void {
            saveDepth += 1;
          },
          restore(): void {
            saveDepth -= 1;
            if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
          },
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
          fill(): void {
            paints += 1;
          },
          stroke(): void {
            paints += 1;
          },
          createLinearGradient: () => ({ addColorStop: noop }),
          createRadialGradient: () => ({ addColorStop: noop }),
          getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
        };
        Object.defineProperty(raw, 'miterLimit', {
          configurable: true,
          enumerable: true,
          get(): unknown {
            if (mode === 'get' || mode === 'both') throw new Error('hostile getter on miterLimit');
            return 10;
          },
          set(): void {
            if (mode === 'set' || mode === 'both') throw new Error('hostile setter on miterLimit');
          },
        });
        const spec: CreatureRenderSpec =
          pass === 'undiscovered'
            ? { speciesId: 'ember_beacon', clan: 'ember', element: 'fire', undiscovered: true }
            : pass === 'flash'
              ? { speciesId: 'ember_beacon', clan: 'ember', element: 'fire', hitFlash: 0.8 }
              : { speciesId: 'ember_beacon', clan: 'ember', element: 'fire' };
        expect(
          () => drawCreature(raw as unknown as CanvasRenderingContext2D, spec, 14, 14, 28, 0),
          `ember_beacon@28px(${pass}) hostile ${mode} ctx.miterLimit`,
        ).not.toThrow();
        expect(saveDepth).toBe(0);
        expect(minSaveDepth).toBe(0);
        expect(paints).toBeGreaterThan(0);
      }
    }
  });
});
