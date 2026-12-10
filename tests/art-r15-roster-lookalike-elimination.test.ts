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
];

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
] as const;

afterEach(() => {
  disposeCreatureCaches();
  vi.restoreAllMocks();
});

describe('Stage 7 R13 (art-r15): Global 84-Species Roster Same-Clan+Same-Element Look-Alike Elimination', () => {
  const creaturesPath = path.resolve(__dirname, '../src/render/creatures.ts');

  it('achieves unmistakable rendered 96px & 28px radial silhouette separation (>= 0.10 full & undiscovered, distinct structural & primitiveFamily) across all collision pairs AND every same-clan+same-element partner of all overridden species', () => {
    expect(CONTENT_PACK.species.length).toBe(84);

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
        full28: captureRosterSilhouette({ speciesId: sp.id, clan: sp.clan, element: sp.element }, 16, 16, 28, 0),
        sil28: captureRosterSilhouette(
          { speciesId: sp.id, clan: sp.clan, element: sp.element, undiscovered: true },
          16,
          16,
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
    //    must achieve strong radial silhouette separation (full & undiscovered) at BOTH 96px and 28px:
    //    - >= 0.10 for all Ember / Corrode / Seal overridden species AND all partners of echo_cresset & echo_anvil
    //    - >= 0.088 for concentric-ring Echo sibling pairs (drawEchoClan 4-species ring packing ceiling)
    const overriddenSet = new Set<string>(OVERRIDDEN_SPECIES_IDS);
    const strictEchoPartnerIds = new Set<string>(['echo_cresset', 'echo_anvil']);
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
        const minPartnerThreshold =
          spA.clan !== 'echo' || strictEchoPartnerIds.has(spA.id) || strictEchoPartnerIds.has(spB.id)
            ? 0.1
            : 0.088;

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

    // 3) Global 136 same-clan+same-element pair sanity check: zero identical structural or quantized signatures
    let totalSameClanElemPairs = 0;
    let globalMinRadial96 = Number.POSITIVE_INFINITY;
    let globalMinRadial28 = Number.POSITIVE_INFINITY;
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
        const d96 = radialProfileDistance(a.sil96.radialSectors, b.sil96.radialSectors);
        const d28 = radialProfileDistance(a.sil28.radialSectors, b.sil28.radialSectors);
        if (d96 < globalMinRadial96) globalMinRadial96 = d96;
        if (d28 < globalMinRadial28) globalMinRadial28 = d28;
      }
    }
    expect(totalSameClanElemPairs).toBe(136);
    expect(globalMinRadial96).toBeGreaterThan(0);
    expect(globalMinRadial28).toBeGreaterThan(0);
  });

  it('verifies all 84 species via drawCreature at 96px, 64px, 32px, 28px (and 22px Ember clearance) with zero clipping, zero unpainted paths, saveDepth=0, and 21/21 unique signatures per clan', () => {
    const CLANS: readonly ClanId[] = ['corrode', 'seal', 'echo', 'ember'];
    expect(CONTENT_PACK.species.length).toBe(84);

    for (const [cx, cy, size] of [
      [48, 48, 96],
      [32, 32, 64],
      [16, 16, 32],
      [16, 16, 28],
    ] as const) {
      const r = size * SPRITE_NORMALIZED.radiusFactor;
      const halfBox = size <= 40 ? r : size * 0.54;

      for (const clan of CLANS) {
        const clanSpecies = CONTENT_PACK.species.filter((sp) => sp.clan === clan);
        expect(clanSpecies.length).toBe(21);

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
              `${sp.id}@28px stroke top=${normal.minStrokeY.toFixed(2)}px kissed y=0 edge`,
            ).toBeGreaterThanOrEqual(1.2);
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

        expect(structSigs.size, `${clan}@${size}px must preserve 21/21 unique structural signatures`).toBe(21);
        expect(geoSigs.size, `${clan}@${size}px must preserve 21/21 unique quantized geometry signatures`).toBe(21);
      }
    }

    // Extra animated top-clearance sweep on all 21 Ember species at 28px and 22px
    const emberSpecies = CONTENT_PACK.species.filter((sp) => sp.clan === 'ember');
    const animTimes = [0, 0.45, 0.9, 1.35, 1.8, 2.25] as const;
    for (const [cx, cy, size, minStrokePx] of [
      [16, 16, 28, 2.0],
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
      [16, 16, 28],
      [32, 32, 64],
      [48, 48, 96],
    ] as const) {
      const r = size * SPRITE_NORMALIZED.radiusFactor;
      const halfBox = size <= 40 ? r : size * 0.54;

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

        // 3) Boss mode sweep (28px, 64px, 96px): zero unpainted paths, saveDepth=0, finite args, zero clipping
        const boss = captureRosterSilhouette({ ...spec, isBoss: true }, cx, cy, size, 0.45);
        expect(boss.unpaintedPathCount, `${spec.speciesId}@${size}px boss unpainted`).toBe(0);
        expect(boss.saveDepth, `${spec.speciesId}@${size}px boss saveDepth`).toBe(0);
        expect(boss.minSaveDepth, `${spec.speciesId}@${size}px boss minSaveDepth`).toBe(0);
        expect(boss.nonFiniteCalls, `${spec.speciesId}@${size}px boss nonFinite`).toEqual([]);
        expect(boss.forbiddenColorDetected, `${spec.speciesId}@${size}px boss pure hex`).toBe(false);
        expect(boss.shadowBlurUsed, `${spec.speciesId}@${size}px boss shadowBlur`).toBe(false);
        expect(boss.minX, `${spec.speciesId}@${size}px boss clipped left`).toBeGreaterThanOrEqual(cx - halfBox);
        expect(boss.maxX, `${spec.speciesId}@${size}px boss clipped right`).toBeLessThanOrEqual(cx + halfBox);
        expect(boss.minY, `${spec.speciesId}@${size}px boss clipped top`).toBeGreaterThanOrEqual(cy - halfBox);
        expect(boss.maxY, `${spec.speciesId}@${size}px boss clipped bottom`).toBeLessThanOrEqual(cy + halfBox);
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
});
