import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const withAlphaProbe = vi.hoisted(() => ({
  calls: 0,
}));

vi.mock('../src/render/palette', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/palette')>();
  return {
    ...actual,
    withAlpha: (hex: string, alpha: number): string => {
      withAlphaProbe.calls += 1;
      return actual.withAlpha(hex, alpha);
    },
  };
});

import { AFFIXES } from '../src/data/affixes';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { SPRITE_NORMALIZED, createVisualRng, hashVisualSeed } from '../src/render/coords';
import {
  MAX_CREATURE_CACHE_ENTRIES,
  classifyAffixVisualRole,
  disposeCreatureCaches,
  drawCreature,
  getCreatureCacheStats,
  prewarmCreatureRenderer,
  type CreatureRenderSpec,
} from '../src/render/creatures';
import { disposeEmblemCaches, getEmblemCacheStats } from '../src/render/emblems';
import {
  CLAN_COLORS,
  ELEMENT_COLORS,
  PALETTE,
  hexToRgb,
  withAlpha,
  type ClanId,
} from '../src/render/palette';

interface Matrix2D {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface MockGradient {
  readonly kind: 'linear' | 'radial';
  readonly stops: Array<{ readonly offset: number; readonly color: string }>;
  addColorStop(offset: number, color: string): void;
}

type PaintStyle = string | MockGradient;

interface CapturedPaintEvent {
  readonly kind: 'fill' | 'stroke';
  readonly style: PaintStyle;
  readonly lineWidth: number;
  readonly lineCap: string;
  readonly lineJoin: string;
  readonly miterLimit: number;
  readonly pathSignature: string;
  readonly points: ReadonlyArray<readonly [number, number]>;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly miterMinX: number;
  readonly miterMaxX: number;
  readonly miterMinY: number;
  readonly miterMaxY: number;
}

interface DetailedDrawCapture {
  readonly events: readonly CapturedPaintEvent[];
  readonly paintColors: readonly string[];
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minStrokeX: number;
  readonly maxStrokeX: number;
  readonly minStrokeY: number;
  readonly maxStrokeY: number;
  readonly saveDepth: number;
  readonly minSaveDepth: number;
  readonly saveCalls: number;
  readonly restoreCalls: number;
  readonly unpaintedPathCount: number;
  readonly nonFiniteCalls: readonly string[];
  readonly forbiddenColorDetected: boolean;
  readonly shadowBlurUsed: boolean;
}

const CLANS: readonly ClanId[] = ['corrode', 'seal', 'echo', 'ember'];

function toRgbKey(hex: string): string {
  const { r, g, b } = hexToRgb(hex);
  return `${r},${g},${b}`;
}

function parseColorRgbKey(color: string): string | null {
  const trimmed = color.trim();
  if (trimmed.startsWith('#')) {
    return toRgbKey(trimmed);
  }
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(trimmed);
  if (!m) return null;
  return `${Number(m[1])},${Number(m[2])},${Number(m[3])}`;
}

const ALLOWED_UNDISCOVERED_RGB = new Set<string>([
  toRgbKey(PALETTE.inkDeep),
  toRgbKey(PALETTE.borderStrong),
  toRgbKey(PALETTE.bgAbyss),
]);

const FORBIDDEN_UNDISCOVERED_PIGMENT_RGB = new Set<string>([
  ...Object.values(CLAN_COLORS).map(toRgbKey),
  ...Object.values(ELEMENT_COLORS).map(toRgbKey),
  toRgbKey(PALETTE.amberPrimary),
  toRgbKey(PALETTE.amberBright),
  toRgbKey(PALETTE.jadeBright),
  toRgbKey(PALETTE.jadeMid),
  toRgbKey(PALETTE.allyTeal),
  toRgbKey(PALETTE.dangerCoral),
  toRgbKey(PALETTE.weaknessViolet),
]);

function isForbiddenPureHex(style: PaintStyle): boolean {
  if (typeof style !== 'string') {
    return style.stops.some((s) => isForbiddenPureHex(s.color));
  }
  const c = style.trim().toLowerCase().replace(/\s+/g, '');
  return (
    c === '#fff' ||
    c === '#ffffff' ||
    c === '#000' ||
    c === '#000000' ||
    c === 'white' ||
    c === 'black' ||
    c === 'rgb(255,255,255)' ||
    c === 'rgb(0,0,0)'
  );
}

function captureDetailedDraw(
  spec: CreatureRenderSpec,
  cx: number,
  cy: number,
  size: number,
  timeSec = 0,
): DetailedDrawCapture {
  const events: CapturedPaintEvent[] = [];
  const paintColors: string[] = [];
  const nonFiniteCalls: string[] = [];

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

  let saveDepth = 0;
  let minSaveDepth = 0;
  let saveCalls = 0;
  let restoreCalls = 0;

  let curTokens: string[] = [];
  let curPoints: Array<readonly [number, number]> = [];
  let curSegs: Array<{
    readonly p0: readonly [number, number];
    readonly t0: readonly [number, number];
    readonly p1: readonly [number, number];
    readonly t1: readonly [number, number];
  }> = [];
  let curSubpathStart: readonly [number, number] | null = null;
  let curPathOps = 0;
  let curPathPainted = false;
  let unpaintedPathCount = 0;
  let lastLocalX = 0;
  let lastLocalY = 0;

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minStrokeX = Number.POSITIVE_INFINITY;
  let maxStrokeX = Number.NEGATIVE_INFINITY;
  let minStrokeY = Number.POSITIVE_INFINITY;
  let maxStrokeY = Number.NEGATIVE_INFINITY;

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

  const fmt = (n: number): string => (Math.abs(n) < 1e-6 ? '0.00' : n.toFixed(2));

  const pushPt = (lx: number, ly: number): void => {
    curPoints.push(toWorld(lx, ly));
  };

  const recordStyleColors = (style: PaintStyle): void => {
    if (isForbiddenPureHex(style)) forbiddenColorDetected = true;
    if (typeof style === 'string') {
      paintColors.push(style);
    } else {
      for (const stop of style.stops) {
        paintColors.push(stop.color);
      }
    }
  };

  const commitEvent = (kind: 'fill' | 'stroke', style: PaintStyle): void => {
    recordStyleColors(style);
    curPathPainted = true;
    let eMinX = Number.POSITIVE_INFINITY;
    let eMaxX = Number.NEGATIVE_INFINITY;
    let eMinY = Number.POSITIVE_INFINITY;
    let eMaxY = Number.NEGATIVE_INFINITY;

    const sx = Math.hypot(m.a, m.b);
    const sy = Math.hypot(m.c, m.d);
    const padX = kind === 'stroke' ? lineWidth * Math.max(0.001, sx) * 0.5 : 0;
    const padY = kind === 'stroke' ? lineWidth * Math.max(0.001, sy) * 0.5 : 0;

    let miterMinX = Number.POSITIVE_INFINITY;
    let miterMaxX = Number.NEGATIVE_INFINITY;
    let miterMinY = Number.POSITIVE_INFINITY;
    let miterMaxY = Number.NEGATIVE_INFINITY;

    const recordStrokeExt = (x: number, y: number): void => {
      if (x < miterMinX) miterMinX = x;
      if (x > miterMaxX) miterMaxX = x;
      if (y < miterMinY) miterMinY = y;
      if (y > miterMaxY) miterMaxY = y;
      if (x < minStrokeX) minStrokeX = x;
      if (x > maxStrokeX) maxStrokeX = x;
      if (y < minStrokeY) minStrokeY = y;
      if (y > maxStrokeY) maxStrokeY = y;
    };

    for (const [wx, wy] of curPoints) {
      if (wx < eMinX) eMinX = wx;
      if (wx > eMaxX) eMaxX = wx;
      if (wy < eMinY) eMinY = wy;
      if (wy > eMaxY) eMaxY = wy;

      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy;
      if (wy > maxY) maxY = wy;

      recordStrokeExt(wx - padX, wy - padY);
      recordStrokeExt(wx + padX, wy + padY);
    }

    // Miter-aware stroke join projection (catches acute miter spikes on Canvas2D strokes)
    if (kind === 'stroke' && lineJoin === 'miter' && curSegs.length >= 2) {
      const halfW = Math.max(padX, padY);
      const isClosed = curTokens.includes('Z');
      const joinCount = isClosed ? curSegs.length : curSegs.length - 1;
      for (let i = 0; i < joinCount; i += 1) {
        const sA = curSegs[i]!;
        const sB = curSegs[(i + 1) % curSegs.length]!;
        const dx = sA.p1[0] - sB.p0[0];
        const dy = sA.p1[1] - sB.p0[1];
        if (Math.hypot(dx, dy) > 1e-3) continue;
        // Outgoing unit vectors from vertex p = sA.p1
        const ax = sA.t1[0] - sA.p1[0];
        const ay = sA.t1[1] - sA.p1[1];
        const al = Math.hypot(ax, ay);
        const bx = sB.t0[0] - sB.p0[0];
        const by = sB.t0[1] - sB.p0[1];
        const bl = Math.hypot(bx, by);
        if (al < 1e-6 || bl < 1e-6) continue;
        const uax = ax / al;
        const uay = ay / al;
        const ubx = bx / bl;
        const uby = by / bl;
        const dot = Math.max(-1, Math.min(1, uax * ubx + uay * uby));
        const halfAngle = Math.acos(dot) * 0.5;
        const sinHalf = Math.sin(halfAngle);
        if (sinHalf < 1e-4) continue;
        const ratio = 1 / sinHalf;
        if (ratio <= miterLimit) {
          // Outer bisector points opposite to (ua + ub)
          const sumX = uax + ubx;
          const sumY = uay + uby;
          const sumL = Math.hypot(sumX, sumY);
          if (sumL > 1e-6) {
            const dist = halfW * ratio;
            recordStrokeExt(sA.p1[0] - (sumX / sumL) * dist, sA.p1[1] - (sumY / sumL) * dist);
          }
        }
      }
    }

    events.push({
      kind,
      style,
      lineWidth,
      lineCap,
      lineJoin,
      miterLimit,
      pathSignature: curTokens.join('|'),
      points: [...curPoints],
      minX: eMinX,
      maxX: eMaxX,
      minY: eMinY,
      maxY: eMaxY,
      miterMinX,
      miterMaxX,
      miterMinY,
      miterMaxY,
    });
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
      saveCalls += 1;
      saveDepth += 1;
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
      restoreCalls += 1;
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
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
    setLineDash(segs: readonly number[]): void {
      checkFinite('setLineDash', segs);
    },
    beginPath(): void {
      if (curPathOps > 0 && !curPathPainted) {
        unpaintedPathCount += 1;
      }
      curTokens = [];
      curPoints = [];
      curSegs = [];
      curSubpathStart = null;
      curPathOps = 0;
      curPathPainted = false;
    },
    closePath(): void {
      curTokens.push('Z');
      if (curSubpathStart !== null) {
        const p0 = toWorld(lastLocalX, lastLocalY);
        const p1 = curSubpathStart;
        if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) > 1e-4) {
          curSegs.push({ p0, t0: p1, p1, t1: p0 });
        }
      }
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      curPathOps += 1;
      lastLocalX = x;
      lastLocalY = y;
      pushPt(x, y);
      const pt = toWorld(x, y);
      curSubpathStart = pt;
      curTokens.push(`M(${fmt(pt[0])},${fmt(pt[1])})`);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      curPathOps += 1;
      const p0 = toWorld(lastLocalX, lastLocalY);
      const p1 = toWorld(x, y);
      if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) > 1e-4) {
        curSegs.push({ p0, t0: p1, p1, t1: p0 });
      }
      lastLocalX = x;
      lastLocalY = y;
      pushPt(x, y);
      curTokens.push(`L(${fmt(p1[0])},${fmt(p1[1])})`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      curPathOps += 2;
      const x0 = lastLocalX;
      const y0 = lastLocalY;
      const p0 = toWorld(x0, y0);
      const wcp = toWorld(cpx, cpy);
      const p1 = toWorld(x, y);
      curSegs.push({ p0, t0: wcp, p1, t1: wcp });
      for (const t of [0.25, 0.5, 0.75, 1]) {
        const mt = 1 - t;
        pushPt(
          mt * mt * x0 + 2 * mt * t * cpx + t * t * x,
          mt * mt * y0 + 2 * mt * t * cpy + t * t * y,
        );
      }
      lastLocalX = x;
      lastLocalY = y;
      curTokens.push(`Q(${fmt(wcp[0])},${fmt(wcp[1])};${fmt(p1[0])},${fmt(p1[1])})`);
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
      curPathOps += 3;
      const x0 = lastLocalX;
      const y0 = lastLocalY;
      for (const t of [0.25, 0.5, 0.75, 1]) {
        const mt = 1 - t;
        pushPt(
          mt * mt * mt * x0 + 3 * mt * mt * t * cp1x + 3 * mt * t * t * cp2x + t * t * t * x,
          mt * mt * mt * y0 + 3 * mt * mt * t * cp1y + 3 * mt * t * t * cp2y + t * t * t * y,
        );
      }
      lastLocalX = x;
      lastLocalY = y;
      const [wx, wy] = toWorld(x, y);
      curTokens.push(`C(${fmt(wx)},${fmt(wy)})`);
    },
    arc(x: number, y: number, r: number, sa: number, ea: number, ccw = false): void {
      checkFinite('arc', [x, y, r, sa, ea]);
      curPathOps += 1;
      const sweep = ccw ? sa - ea : ea - sa;
      const eff = Math.abs(sweep) < 1e-6 ? Math.PI * 2 : sweep;
      for (let i = 0; i <= 24; i += 1) {
        const ang = ccw ? sa - (eff * i) / 24 : sa + (eff * i) / 24;
        pushPt(x + Math.cos(ang) * r, y + Math.sin(ang) * r);
      }
      lastLocalX = x + Math.cos(ea) * r;
      lastLocalY = y + Math.sin(ea) * r;
      const [wx, wy] = toWorld(x, y);
      curTokens.push(`A(${fmt(wx)},${fmt(wy)},${fmt(r)},${fmt(sa)}..${fmt(ea)})`);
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
      curPathOps += 1;
      const [wx, wy] = toWorld(x, y);
      curTokens.push(`E(${fmt(wx)},${fmt(wy)},${fmt(rx)},${fmt(ry)})`);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      curPathOps += 1;
      pushPt(x, y);
      pushPt(x + w, y);
      pushPt(x + w, y + h);
      pushPt(x, y + h);
      curTokens.push(`R(${fmt(x)},${fmt(y)},${fmt(w)},${fmt(h)})`);
    },
    fill(): void {
      commitEvent('fill', fillStyle);
    },
    stroke(): void {
      commitEvent('stroke', strokeStyle);
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      return makeGrad('linear', [x0, y0, x1, y1]) as unknown as CanvasGradient;
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): CanvasGradient {
      return makeGrad('radial', [x0, y0, r0, x1, y1, r1]) as unknown as CanvasGradient;
    },
    getTransform: () => ({ ...m }),
  } as unknown as CanvasRenderingContext2D;

  drawCreature(ctx, spec, cx, cy, size, timeSec);
  if (curPathOps > 0 && !curPathPainted) {
    unpaintedPathCount += 1;
  }

  return {
    events,
    paintColors,
    minX,
    maxX,
    minY,
    maxY,
    minStrokeX,
    maxStrokeX,
    minStrokeY,
    maxStrokeY,
    saveDepth,
    minSaveDepth,
    saveCalls,
    restoreCalls,
    unpaintedPathCount,
    nonFiniteCalls,
    forbiddenColorDetected,
    shadowBlurUsed,
  };
}

/**
 * Extracts ONLY the Boss-added back-halo (drawn BEFORE body) and crown-seal (drawn AFTER body)
 * paint events by comparing an isBoss=true draw against the corresponding isBoss=false draw
 * (same speciesId, element, size, pass). Because the body is scaled inside drawCreature for Bosses,
 * we isolate the pre-body halo events (before the body's inner save()) and post-body crown events
 * (after the body's restore()) directly via saveDepth transitions!
 */
function isFlashOverlayEvent(ev: CapturedPaintEvent): boolean {
  if (typeof ev.style === 'string') {
    const c = ev.style.trim().toLowerCase();
    // Flash overlay emits translucent amberBright (242, 197, 124, <0.70) or warm ivory (255, 246, 223)
    if (c.includes('255, 246, 223') || c === '#fff6df') return true;
    const m = /^rgba\(\s*242\s*,\s*197\s*,\s*124\s*,\s*([0-9.]+)\s*\)$/.exec(c);
    if (m && Number(m[1]) < 0.675) return true;
    return false;
  }
  return ev.style.stops.some((st) => st.color.includes('255, 246, 223'));
}

function captureBossOnlyLayers(
  clan: ClanId,
  size: number,
  pass: 'full' | 'undiscovered' | 'flash' | 'undiscovered-flash',
  timeSec = 0,
): {
  readonly haloEvents: readonly CapturedPaintEvent[];
  readonly crownEvents: readonly CapturedPaintEvent[];
  readonly fullCapture: DetailedDrawCapture;
} {
  const isUndiscPass = pass === 'undiscovered' || pass === 'undiscovered-flash';
  const isFlashPass = pass === 'flash' || pass === 'undiscovered-flash';
  const spec: CreatureRenderSpec = {
    speciesId: `boss_clan_probe_${clan}`,
    clan,
    element: 'metal',
    isBoss: true,
    undiscovered: isUndiscPass,
    hitFlash: isFlashPass ? 0.78 : 0,
  };
  const cx = size * 0.5;
  const cy = size * 0.5;
  const fullCapture = captureDetailedDraw(spec, cx, cy, size, timeSec);

  const r = size * SPRITE_NORMALIZED.radiusFactor;
  const crownY = cy - r * (size <= 40 ? 0.83 : 0.9);
  const s = r * 0.12;

  const rawCrownEvents: CapturedPaintEvent[] = [];
  for (let i = fullCapture.events.length - 1; i >= 0; i -= 1) {
    const ev = fullCapture.events[i]!;
    if (
      ev.points.length > 0 &&
      ev.minY >= crownY - s * 2.4 &&
      ev.maxY <= crownY + s * 2.4 &&
      ev.minX >= cx - s * 2.4 &&
      ev.maxX <= cx + s * 2.4
    ) {
      rawCrownEvents.unshift(ev);
    } else if (rawCrownEvents.length > 0) {
      break;
    }
  }

  const rawHaloEvents: CapturedPaintEvent[] = [];
  let startIdx = 0;
  while (
    startIdx < fullCapture.events.length &&
    fullCapture.events[startIdx]!.pathSignature.startsWith('E(')
  ) {
    startIdx += 1;
  }
  for (let i = startIdx; i < fullCapture.events.length - rawCrownEvents.length; i += 1) {
    const ev = fullCapture.events[i]!;
    let maxDist = 0;
    for (const [wx, wy] of ev.points) {
      const d = Math.hypot(wx - cx, wy - cy);
      if (d > maxDist) maxDist = d;
    }
    if (maxDist >= r * 0.76) {
      rawHaloEvents.push(ev);
    } else {
      break;
    }
  }

  // [P2-2] For flash pass, isolate STRICTLY flash-only overlay events (never mixed with full pass events!)
  const haloEvents = isFlashPass ? rawHaloEvents.filter(isFlashOverlayEvent) : rawHaloEvents;
  const crownEvents = isFlashPass ? rawCrownEvents.filter(isFlashOverlayEvent) : rawCrownEvents;

  return { haloEvents, crownEvents, fullCapture };
}

afterEach(() => {
  disposeCreatureCaches();
  vi.restoreAllMocks();
});

describe('Stage 7 R17 (art-r16): Boss 4-Clan Ceremonial Presence, Semantic Elite Affix Sigils & P2-1 Cache Eviction Hardening', () => {
  const creaturesPath = path.resolve(__dirname, '../src/render/creatures.ts');

  it('R17A-1: differentiates Boss back halo AND crown seal geometry across all 4 clans at 128px, 96px, 64px, and 28px (full, undiscovered & true flash-only passes)', () => {
    for (const size of [128, 96, 64, 28] as const) {
      for (const pass of ['full', 'undiscovered', 'flash'] as const) {
        const haloSigs = new Map<ClanId, string>();
        const crownSigs = new Map<ClanId, string>();

        for (const clan of CLANS) {
          const { haloEvents, crownEvents, fullCapture } = captureBossOnlyLayers(clan, size, pass, 0.35);

          expect(fullCapture.saveDepth, `${clan}@${size}px ${pass} saveDepth`).toBe(0);
          expect(fullCapture.minSaveDepth, `${clan}@${size}px ${pass} minSaveDepth`).toBe(0);
          expect(fullCapture.unpaintedPathCount, `${clan}@${size}px ${pass} unpainted`).toBe(0);
          expect(fullCapture.nonFiniteCalls, `${clan}@${size}px ${pass} nonFinite`).toEqual([]);
          expect(fullCapture.forbiddenColorDetected, `${clan}@${size}px ${pass} pure hex`).toBe(false);
          expect(fullCapture.shadowBlurUsed, `${clan}@${size}px ${pass} shadowBlur`).toBe(false);

          expect(
            haloEvents.length,
            `${clan}@${size}px ${pass} must emit Boss back-halo paint ops`,
          ).toBeGreaterThanOrEqual(2);
          expect(
            crownEvents.length,
            `${clan}@${size}px ${pass} must emit Boss crown-seal paint ops`,
          ).toBeGreaterThanOrEqual(1);

          // Compare pure geometry path signatures (ignoring color) to verify true structural distinction
          const haloGeoSig = haloEvents.map((e) => `${e.kind}:${e.pathSignature}`).join('||');
          const crownGeoSig = crownEvents.map((e) => `${e.kind}:${e.pathSignature}`).join('||');
          haloSigs.set(clan, haloGeoSig);
          crownSigs.set(clan, crownGeoSig);

          // Strict undiscovered neutral RGB guard (zero clan/amber/element pigment leak)
          if (pass === 'undiscovered') {
            for (const color of fullCapture.paintColors) {
              const rgb = parseColorRgbKey(color);
              expect(rgb, `${clan}@${size}px undisc color "${color}" parseable`).not.toBeNull();
              expect(
                ALLOWED_UNDISCOVERED_RGB.has(rgb!),
                `${clan}@${size}px undisc Boss leaked non-neutral color "${color}" (rgb=${rgb})`,
              ).toBe(true);
              expect(
                FORBIDDEN_UNDISCOVERED_PIGMENT_RGB.has(rgb!),
                `${clan}@${size}px undisc Boss leaked pigment "${color}"`,
              ).toBe(false);
            }
          }

          // Flash pass must emit warm ivory or bright amber flash tint on BOTH halo and crown
          if (pass === 'flash') {
            expect(
              fullCapture.paintColors.some(
                (c) =>
                  c.includes('255, 246, 223') ||
                  c.includes('242, 197, 124') ||
                  c.toUpperCase() === '#FFF6DF',
              ),
              `${clan}@${size}px flash Boss must emit warm ivory/amber flash tint`,
            ).toBe(true);
          }
        }

        // All 4 clans must be 4/4 pairwise distinct in BOTH back halo AND crown geometry!
        expect(
          new Set(haloSigs.values()).size,
          `Boss back halos must be 4/4 pairwise geometrically distinct @${size}px (${pass})`,
        ).toBe(4);
        expect(
          new Set(crownSigs.values()).size,
          `Boss crown seals must be 4/4 pairwise geometrically distinct @${size}px (${pass})`,
        ).toBe(4);
      }
    }
  });

  it('R17A-2: keeps all 4 Boss clans strictly inside safe bounds across 22-128px (full, undiscovered & flash peak breath), enforces crown symmetry, corrode tiny fang protrusion, and echo inner-pearl rotation lock', () => {
    const representativeBosses: readonly CreatureRenderSpec[] = [
      { speciesId: 'corrode_abyss', clan: 'corrode', element: 'water', isBoss: true },
      { speciesId: 'corrode_fume', clan: 'corrode', element: 'fire', isBoss: true },
      { speciesId: 'seal_stele', clan: 'seal', element: 'earth', isBoss: true },
      { speciesId: 'echo_knell', clan: 'echo', element: 'metal', isBoss: true },
      { speciesId: 'ember_kiln', clan: 'ember', element: 'earth', isBoss: true },
    ];

    for (const base of representativeBosses) {
      const phase = createVisualRng(hashVisualSeed(base.speciesId))() * Math.PI * 2;
      const tPos = ((((Math.PI * 0.5 - phase) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / 2.1;
      const tNeg = ((((Math.PI * 1.5 - phase) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / 2.1;

      for (const size of [22, 28, 64, 96, 128] as const) {
        const cx = size * 0.5;
        const cy = size * 0.5;
        const r = size * SPRITE_NORMALIZED.radiusFactor;
        const halfBox = size <= 40 ? r : size * 0.5;

        for (const variant of [
          { label: 'full', spec: base },
          { label: 'undiscovered', spec: { ...base, undiscovered: true } },
          { label: 'flash', spec: { ...base, hitFlash: 0.85 } },
        ] as const) {
          for (const t of [0, tPos, tNeg] as const) {
            for (const facing of ['right', 'left'] as const) {
              const cap = captureDetailedDraw({ ...variant.spec, facing }, cx, cy, size, t);
              expect(cap.saveDepth).toBe(0);
              expect(cap.minSaveDepth).toBe(0);
              expect(cap.nonFiniteCalls).toEqual([]);

              expect(
                cap.minX,
                `${base.speciesId}@${size}px ${variant.label} t=${t} ${facing} minX`,
              ).toBeGreaterThanOrEqual(cx - halfBox);
              expect(
                cap.maxX,
                `${base.speciesId}@${size}px ${variant.label} t=${t} ${facing} maxX`,
              ).toBeLessThanOrEqual(cx + halfBox);
              expect(
                cap.minY,
                `${base.speciesId}@${size}px ${variant.label} t=${t} ${facing} minY`,
              ).toBeGreaterThanOrEqual(cy - halfBox);
              expect(
                cap.maxY,
                `${base.speciesId}@${size}px ${variant.label} t=${t} ${facing} maxY`,
              ).toBeLessThanOrEqual(cy + halfBox);

              // [P1-3] Miter-aware stroke bounds MUST stay strictly inside [0, size] at 22px & 28px across full/undisc/flash!
              if (size === 22) {
                expect(
                  cap.minStrokeX,
                  `${base.speciesId}@22px ${variant.label} t=${t} minStrokeX >= 0`,
                ).toBeGreaterThanOrEqual(0.05);
                expect(
                  cap.maxStrokeX,
                  `${base.speciesId}@22px ${variant.label} t=${t} maxStrokeX <= 22`,
                ).toBeLessThanOrEqual(21.95);
                expect(
                  cap.minStrokeY,
                  `${base.speciesId}@22px ${variant.label} t=${t} minStrokeY >= 0 (no miter spike overflow)`,
                ).toBeGreaterThanOrEqual(0.05);
                expect(
                  cap.maxStrokeY,
                  `${base.speciesId}@22px ${variant.label} t=${t} maxStrokeY <= 22`,
                ).toBeLessThanOrEqual(21.95);
              }
              if (size === 28) {
                expect(cap.minStrokeX, `${base.speciesId}@28px ${variant.label} minStrokeX`).toBeGreaterThanOrEqual(0.2);
                expect(cap.maxStrokeX, `${base.speciesId}@28px ${variant.label} maxStrokeX`).toBeLessThanOrEqual(27.8);
                expect(cap.minStrokeY, `${base.speciesId}@28px ${variant.label} minStrokeY`).toBeGreaterThanOrEqual(0.5);
                expect(cap.maxStrokeY, `${base.speciesId}@28px ${variant.label} maxStrokeY`).toBeLessThanOrEqual(27.5);
              }
            }
          }
        }
      }
    }

    // [P1-3] End of bounds & miter-spike sweep across 22-128px full/undiscovered/flash
  });

  it('R17A-3 [P1-1]: corrode Boss isTiny (22/28/40px) 6 serrated fangs protrude cleanly >= 0.45px past main arch outer edge while staying strictly inside [0, size]', () => {
    for (const size of [22, 28, 40] as const) {
      const cx = size * 0.5;
      const cy = size * 0.5;
      const { haloEvents } = captureBossOnlyLayers('corrode', size, 'full', 0);
      const archStrokes = haloEvents.filter((ev) => ev.kind === 'stroke' && ev.pathSignature.startsWith('A('));
      const fangFills = haloEvents.filter((ev) => ev.kind === 'fill' && ev.points.length === 3);
      expect(archStrokes.length, `corrode@${size}px must stroke twin arches`).toBeGreaterThanOrEqual(4);
      expect(fangFills.length, `corrode@${size}px must fill 6 serrated fangs`).toBe(6);

      let maxArchOuterEdge = 0;
      for (const ev of archStrokes) {
        let archR = 0;
        for (const [wx, wy] of ev.points) {
          const d = Math.hypot(wx - cx, wy - cy);
          if (d > archR) archR = d;
        }
        const outerEdge = archR + ev.lineWidth * 0.5;
        if (outerEdge > maxArchOuterEdge) maxArchOuterEdge = outerEdge;
      }

      let minFangTipR = Number.POSITIVE_INFINITY;
      let maxFangTipR = 0;
      for (const ev of fangFills) {
        let tipR = 0;
        for (const [wx, wy] of ev.points) {
          const d = Math.hypot(wx - cx, wy - cy);
          if (d > tipR) tipR = d;
        }
        if (tipR < minFangTipR) minFangTipR = tipR;
        if (tipR > maxFangTipR) maxFangTipR = tipR;
      }
      expect(
        minFangTipR - maxArchOuterEdge,
        `corrode@${size}px tiny fang tips (r=${minFangTipR.toFixed(3)}) must protrude >= 0.45px beyond arch outer edge (${maxArchOuterEdge.toFixed(3)})`,
      ).toBeGreaterThanOrEqual(0.45);
      expect(maxFangTipR, `corrode@${size}px tiny fang tips must stay strictly inside r`).toBeLessThanOrEqual(
        size * SPRITE_NORMALIZED.radiusFactor,
      );
    }
  });

  it('R17A-4 [P1-2]: enforces strict left-right mirror symmetry and [-1.52s,+1.52s] x [-0.92s,+0.80s] bounds across all 4 Boss crowns + corrode inner diamond cleft clearance', () => {
    for (const size of [28, 96] as const) {
      const cx = size * 0.5;
      const cy = size * 0.5;
      const r = size * SPRITE_NORMALIZED.radiusFactor;
      const s = r * 0.12;
      const crownBaseY = cy - r * (size <= 40 ? 0.83 : 0.9);
      for (const clan of CLANS) {
        const probePhase = createVisualRng(hashVisualSeed(`boss_clan_probe_${clan}`))() * Math.PI * 2;
        const crownY = crownBaseY + Math.sin(probePhase) * 0.03 * r * 0.35;
        const { crownEvents } = captureBossOnlyLayers(clan, size, 'undiscovered', 0);
        expect(crownEvents.length).toBeGreaterThanOrEqual(1);
        for (const ev of crownEvents) {
          for (const [wx, wy] of ev.points) {
            expect(Math.abs(wx - cx), `${clan}@${size}px crown |x| <= 1.52s`).toBeLessThanOrEqual(s * 1.52 + 1e-4);
            expect(wy - crownY, `${clan}@${size}px crown top >= -0.92s`).toBeGreaterThanOrEqual(-s * 0.92 - 1e-4);
            expect(wy - crownY, `${clan}@${size}px crown bot <= +0.80s`).toBeLessThanOrEqual(s * 0.8 + 1e-4);
          }
          // Every non-center sampled point must have a matching left-right mirror partner within 0.05px
          const leftCount = ev.points.filter(([wx]) => wx < cx - 1e-3).length;
          const rightCount = ev.points.filter(([wx]) => wx > cx + 1e-3).length;
          expect(leftCount, `${clan}@${size}px crown left/right sample count symmetry`).toBe(rightCount);
          for (const [wx, wy] of ev.points) {
            const mirrorX = cx - (wx - cx);
            const hasMirror = ev.points.some(
              ([ox, oy]) => Math.abs(ox - mirrorX) <= 0.05 && Math.abs(oy - wy) <= 0.05,
            );
            expect(
              hasMirror,
              `${clan}@${size}px crown point (${(wx - cx).toFixed(2)}, ${(wy - crownY).toFixed(2)}) missing mirror counterpart`,
            ).toBe(true);
          }
        }
      }
    }

    // Corrode crown inner amber diamond top must stay below central cleft (-0.06s) at 96px
    const r96 = 96 * SPRITE_NORMALIZED.radiusFactor;
    const s96 = r96 * 0.12;
    const probePhase = createVisualRng(hashVisualSeed('boss_clan_probe_corrode'))() * Math.PI * 2;
    const crownY96 = 48 - r96 * 0.9 + Math.sin(probePhase) * 0.03 * r96 * 0.35;
    const { crownEvents: corrodeFullCrown } = captureBossOnlyLayers('corrode', 96, 'full', 0);
    const innerDiamond = corrodeFullCrown.find(
      (ev) => ev.kind === 'fill' && ev.style === PALETTE.amberBright && ev.points.length === 4,
    );
    expect(innerDiamond).toBeDefined();
    expect(innerDiamond!.minY - crownY96).toBeGreaterThan(-s96 * 0.06);
  });

  it('R20B: balances tiny (22/28/40px) corrode Boss crown dark ink outline (<= 0.78px) & amber core visibility while preserving symmetry, inner diamond cleft clearance, and strict 22px/28px bounds', () => {
    for (const size of [22, 28, 40] as const) {
      const cx = size * 0.5;
      const cy = size * 0.5;
      const r = size * SPRITE_NORMALIZED.radiusFactor;
      const s = r * 0.12;
      const crownBaseY = cy - r * 0.83;
      const phase = createVisualRng(hashVisualSeed('corrode_abyss'))() * Math.PI * 2;
      const twoPi = Math.PI * 2;
      const tPos = ((((Math.PI * 0.5 - phase) % twoPi) + twoPi) % twoPi) / 2.1;
      const tNeg = ((((Math.PI * 1.5 - phase) % twoPi) + twoPi) % twoPi) / 2.1;

      const fullCap = captureDetailedDraw(
        { speciesId: 'corrode_abyss', clan: 'corrode', element: 'water', isBoss: true },
        cx,
        cy,
        size,
        0,
      );
      const crownY0 = crownBaseY + Math.sin(phase) * 0.03 * r * 0.35;
      const crownEvents: CapturedPaintEvent[] = [];
      for (let i = fullCap.events.length - 1; i >= 0; i -= 1) {
        const ev = fullCap.events[i]!;
        if (
          ev.points.length > 0 &&
          ev.minY >= crownY0 - s * 2.4 &&
          ev.maxY <= crownY0 + s * 2.4 &&
          ev.minX >= cx - s * 2.4 &&
          ev.maxX <= cx + s * 2.4
        ) {
          crownEvents.unshift(ev);
        } else if (crownEvents.length > 0) {
          break;
        }
      }

      const outlineStroke = crownEvents.find(
        (ev) => ev.kind === 'stroke' && ev.style === PALETTE.inkDeep,
      );
      expect(outlineStroke, `corrode_abyss@${size}px must stroke Boss crown ink outline`).toBeDefined();
      expect(
        outlineStroke!.lineWidth,
        `corrode_abyss@${size}px Boss crown ink outline must be <= 0.78px so amber center stays bright`,
      ).toBeLessThanOrEqual(0.78);
      expect(
        outlineStroke!.lineWidth,
        `corrode_abyss@${size}px Boss crown ink outline must remain visible (>= 0.60px)`,
      ).toBeGreaterThanOrEqual(0.6);

      // Measure central spine vertical thickness at x=cx (cleft top vs bottom tip) minus ink outline
      const centerPts = outlineStroke!.points
        .filter(([wx]) => Math.abs(wx - cx) < 1e-3)
        .map(([, wy]) => wy);
      expect(centerPts.length, `corrode_abyss@${size}px crown must have cleft & bottom center vertices`).toBeGreaterThanOrEqual(2);
      const cleftY = Math.min(...centerPts);
      const bottomY = Math.max(...centerPts);
      const exposedAmberHeight = bottomY - cleftY - outlineStroke!.lineWidth;
      expect(
        exposedAmberHeight,
        `corrode_abyss@${size}px central amber body height (${(bottomY - cleftY).toFixed(3)}px) minus ink outline (${outlineStroke!.lineWidth.toFixed(3)}px) must expose bright amber center`,
      ).toBeGreaterThan(size === 22 ? 0.3 : 0.6);

      // Inner amberBright diamond must sit strictly below the central cleft and strictly inside the crown bottom
      const innerDiamond = crownEvents.find(
        (ev) => ev.kind === 'fill' && ev.style === PALETTE.amberBright && ev.points.length === 4,
      );
      expect(innerDiamond, `corrode_abyss@${size}px must render inner amberBright diamond`).toBeDefined();
      expect(
        innerDiamond!.minY,
        `corrode_abyss@${size}px inner diamond top must stay below cleft (${cleftY.toFixed(3)})`,
      ).toBeGreaterThan(cleftY);
      expect(
        innerDiamond!.maxY,
        `corrode_abyss@${size}px inner diamond bottom must stay above crown bottom (${bottomY.toFixed(3)})`,
      ).toBeLessThan(bottomY);

      // Strict mirror symmetry on crown shape & inner diamond across full, undiscovered & flash
      for (const pass of ['full', 'undiscovered', 'flash'] as const) {
        const { crownEvents: passCrown } = captureBossOnlyLayers('corrode', size, pass, 0);
        expect(passCrown.length).toBeGreaterThanOrEqual(1);
        for (const ev of passCrown) {
          const leftCount = ev.points.filter(([wx]) => wx < cx - 1e-3).length;
          const rightCount = ev.points.filter(([wx]) => wx > cx + 1e-3).length;
          expect(leftCount, `corrode@${size}px(${pass}) crown symmetry count`).toBe(rightCount);
          for (const [wx, wy] of ev.points) {
            const mirrorX = cx - (wx - cx);
            const hasMirror = ev.points.some(
              ([ox, oy]) => Math.abs(ox - mirrorX) <= 0.05 && Math.abs(oy - wy) <= 0.05,
            );
            expect(hasMirror, `corrode@${size}px(${pass}) crown point mirror`).toBe(true);
          }
        }
      }

      // Bounds check across peak breath & passes at 22px & 28px
      if (size === 22 || size === 28) {
        for (const pass of ['full', 'undiscovered', 'flash'] as const) {
          const spec: CreatureRenderSpec =
            pass === 'undiscovered'
              ? { speciesId: 'corrode_abyss', clan: 'corrode', element: 'water', isBoss: true, undiscovered: true }
              : pass === 'flash'
                ? { speciesId: 'corrode_abyss', clan: 'corrode', element: 'water', isBoss: true, hitFlash: 0.85 }
                : { speciesId: 'corrode_abyss', clan: 'corrode', element: 'water', isBoss: true };
          for (const t of [0, tPos, tNeg] as const) {
            const cap = captureDetailedDraw(spec, cx, cy, size, t);
            if (size === 22) {
              expect(cap.minStrokeX, `corrode_abyss@22px(${pass}) t=${t} minStrokeX`).toBeGreaterThanOrEqual(0.05);
              expect(cap.maxStrokeX, `corrode_abyss@22px(${pass}) t=${t} maxStrokeX`).toBeLessThanOrEqual(21.95);
              expect(cap.minStrokeY, `corrode_abyss@22px(${pass}) t=${t} minStrokeY`).toBeGreaterThanOrEqual(0.05);
              expect(cap.maxStrokeY, `corrode_abyss@22px(${pass}) t=${t} maxStrokeY`).toBeLessThanOrEqual(21.95);
            } else {
              expect(cap.minStrokeX, `corrode_abyss@28px(${pass}) t=${t} minStrokeX`).toBeGreaterThanOrEqual(0.9);
              expect(cap.maxStrokeX, `corrode_abyss@28px(${pass}) t=${t} maxStrokeX`).toBeLessThanOrEqual(27.1);
              expect(cap.minStrokeY, `corrode_abyss@28px(${pass}) t=${t} minStrokeY`).toBeGreaterThanOrEqual(0.5);
              expect(cap.maxStrokeY, `corrode_abyss@28px(${pass}) t=${t} maxStrokeY`).toBeLessThanOrEqual(27.5);
            }
          }
        }
      }
    }

    // Verify all 4 Boss clans at 28px also stay strictly inside [0.9, 27.1] horizontally across peak breath & passes
    const allFourBosses: readonly CreatureRenderSpec[] = [
      { speciesId: 'corrode_abyss', clan: 'corrode', element: 'water', isBoss: true },
      { speciesId: 'seal_edict', clan: 'seal', element: 'metal', isBoss: true },
      { speciesId: 'echo_chime', clan: 'echo', element: 'earth', isBoss: true },
      { speciesId: 'ember_kiln', clan: 'ember', element: 'earth', isBoss: true },
    ];
    for (const boss of allFourBosses) {
      const bPhase = createVisualRng(hashVisualSeed(boss.speciesId))() * Math.PI * 2;
      const twoPi = Math.PI * 2;
      const bPos = ((((Math.PI * 0.5 - bPhase) % twoPi) + twoPi) % twoPi) / 2.1;
      const bNeg = ((((Math.PI * 1.5 - bPhase) % twoPi) + twoPi) % twoPi) / 2.1;
      for (const pass of ['full', 'undiscovered', 'flash'] as const) {
        const spec: CreatureRenderSpec =
          pass === 'undiscovered'
            ? { ...boss, undiscovered: true }
            : pass === 'flash'
              ? { ...boss, hitFlash: 0.85 }
              : boss;
        for (const t of [0, bPos, bNeg] as const) {
          const cap = captureDetailedDraw(spec, 14, 14, 28, t);
          expect(cap.minStrokeX, `${boss.speciesId}@28px(${pass}) t=${t} minStrokeX`).toBeGreaterThanOrEqual(0.9);
          expect(cap.maxStrokeX, `${boss.speciesId}@28px(${pass}) t=${t} maxStrokeX`).toBeLessThanOrEqual(27.1);
          expect(cap.minStrokeY, `${boss.speciesId}@28px(${pass}) t=${t} minStrokeY`).toBeGreaterThanOrEqual(0.5);
          expect(cap.maxStrokeY, `${boss.speciesId}@28px(${pass}) t=${t} maxStrokeY`).toBeLessThanOrEqual(27.5);
        }
      }
    }

    // Verify non-tiny (96px) corrode Boss crown outline stays completely untouched (>= 1.0px)
    const { crownEvents: crown96 } = captureBossOnlyLayers('corrode', 96, 'full', 0);
    const outline96 = crown96.find((ev) => ev.kind === 'stroke' && ev.style === PALETTE.inkDeep);
    expect(outline96).toBeDefined();
    expect(outline96!.lineWidth).toBeCloseTo(Math.max(1.0, 96 * 0.015), 4);
  });

  it('R22A-1: unifies <= 0.78px dark crown ink outline & opens echo/ember tiny (22/28/40px) crown core radiance across ALL 4 Boss clans (96px untouched) while preserving 100% mirror symmetry & 4/4 silhouette distinction', () => {
    const fourClanBosses: readonly CreatureRenderSpec[] = [
      { speciesId: 'corrode_abyss', clan: 'corrode', element: 'water', isBoss: true },
      { speciesId: 'seal_edict', clan: 'seal', element: 'metal', isBoss: true },
      { speciesId: 'echo_chime', clan: 'echo', element: 'earth', isBoss: true },
      { speciesId: 'ember_kiln', clan: 'ember', element: 'earth', isBoss: true },
    ];

    const extractTailCrownEvents = (
      cap: DetailedDrawCapture,
      cx: number,
      cy: number,
      r: number,
    ): readonly CapturedPaintEvent[] => {
      const s = r * 0.12;
      const out: CapturedPaintEvent[] = [];
      for (let i = cap.events.length - 1; i >= 0; i -= 1) {
        const ev = cap.events[i]!;
        if (
          ev.points.length > 0 &&
          ev.minY >= cy - r * 1.15 &&
          ev.maxY <= cy - r * 0.55 &&
          ev.minX >= cx - s * 2.4 &&
          ev.maxX <= cx + s * 2.4
        ) {
          out.unshift(ev);
        } else if (out.length > 0) {
          break;
        }
      }
      return out;
    };

    // 1) ALL 4 Boss clans at isTiny (22/28/40px): dark ink outline <= 0.78px (>= 0.60px), open core & inner amberBright containment
    for (const size of [22, 28, 40] as const) {
      const cx = size * 0.5;
      const cy = size * 0.5;
      const r = size * SPRITE_NORMALIZED.radiusFactor;
      const s = r * 0.12;

      for (const boss of fourClanBosses) {
        const cap = captureDetailedDraw(boss, cx, cy, size, 0);
        expect(cap.saveDepth, `${boss.speciesId}@${size}px saveDepth`).toBe(0);
        expect(cap.nonFiniteCalls, `${boss.speciesId}@${size}px nonFinite`).toEqual([]);

        const crownEvents = extractTailCrownEvents(cap, cx, cy, r);
        const outlineStroke = crownEvents.find(
          (ev) => ev.kind === 'stroke' && ev.style === PALETTE.inkDeep,
        );
        expect(outlineStroke, `${boss.speciesId}@${size}px must stroke Boss crown ink outline`).toBeDefined();
        expect(
          outlineStroke!.lineWidth,
          `${boss.speciesId}@${size}px tiny Boss crown dark outline must be <= 0.78px`,
        ).toBeLessThanOrEqual(0.78);
        expect(
          outlineStroke!.lineWidth,
          `${boss.speciesId}@${size}px tiny Boss crown dark outline must stay >= 0.60px`,
        ).toBeGreaterThanOrEqual(0.6);

        const innerBright = crownEvents.find(
          (ev) => ev.kind === 'fill' && ev.style === PALETTE.amberBright,
        );
        expect(innerBright, `${boss.speciesId}@${size}px must render inner amberBright crown core`).toBeDefined();
        expect(innerBright!.minY, `${boss.speciesId}@${size}px inner core below crown top`).toBeGreaterThan(
          outlineStroke!.minY,
        );
        expect(innerBright!.maxY, `${boss.speciesId}@${size}px inner core above crown bottom`).toBeLessThan(
          outlineStroke!.maxY,
        );

        if (boss.clan === 'echo') {
          // Echo tiny bell crown opens skirt depth & inner golden pearl radius for bright core readability
          const pearlR = (innerBright!.maxX - innerBright!.minX) * 0.5;
          expect(pearlR, `echo_chime@${size}px tiny inner pearl radius >= 0.42s`).toBeGreaterThanOrEqual(
            s * 0.42 - 1e-3,
          );
          const skirtLowerPts = outlineStroke!.points
            .filter(([wx, wy]) => Math.abs(wx - cx) >= s * 0.4 && wy > (outlineStroke!.minY + outlineStroke!.maxY) * 0.5)
            .map(([, wy]) => wy);
          expect(skirtLowerPts.length).toBeGreaterThanOrEqual(2);
          const skirtDepth = Math.max(...skirtLowerPts) - outlineStroke!.minY;
          expect(skirtDepth, `echo_chime@${size}px tiny bell dome-to-skirt depth >= 1.28s`).toBeGreaterThanOrEqual(
            s * 1.28 - 1e-3,
          );
        }

        if (boss.clan === 'ember') {
          // Ember tiny brazier crown opens mid-waist thickness & inner diamond span so 22px core stays radiant
          const waistPts = outlineStroke!.points.filter(
            ([wx]) => Math.abs(wx - cx) >= s * 0.45 && Math.abs(wx - cx) <= s * 0.75,
          );
          expect(waistPts.length).toBeGreaterThanOrEqual(4);
          const waistYs = waistPts.map(([, wy]) => wy);
          const waistHeight = Math.max(...waistYs) - Math.min(...waistYs);
          expect(waistHeight, `ember_kiln@${size}px tiny crown waist height >= 0.62s`).toBeGreaterThanOrEqual(
            s * 0.62 - 1e-3,
          );
          const diamondRx = (innerBright!.maxX - innerBright!.minX) * 0.5;
          const diamondRy = (innerBright!.maxY - innerBright!.minY) * 0.5;
          expect(diamondRx, `ember_kiln@${size}px tiny inner diamond rx >= 0.50s`).toBeGreaterThanOrEqual(
            s * 0.5 - 1e-3,
          );
          expect(diamondRy, `ember_kiln@${size}px tiny inner diamond ry >= 0.50s`).toBeGreaterThanOrEqual(
            s * 0.5 - 1e-3,
          );
        }
      }
    }

    // 2) Non-tiny (96px) Boss crowns stay 100% untouched across ALL 4 clans
    for (const clan of CLANS) {
      const r96 = 96 * SPRITE_NORMALIZED.radiusFactor;
      const s96 = r96 * 0.12;
      const { crownEvents: crown96 } = captureBossOnlyLayers(clan, 96, 'full', 0);
      const outline96 = crown96.find((ev) => ev.kind === 'stroke' && ev.style === PALETTE.inkDeep);
      expect(outline96, `${clan}@96px crown outline`).toBeDefined();
      expect(outline96!.lineWidth, `${clan}@96px crown outline untouched`).toBeCloseTo(
        Math.max(1.0, 96 * 0.015),
        4,
      );
      const inner96 = crown96.find((ev) => ev.kind === 'fill' && ev.style === PALETTE.amberBright);
      expect(inner96, `${clan}@96px inner core`).toBeDefined();
      if (clan === 'echo') {
        expect((inner96!.maxX - inner96!.minX) * 0.5, 'echo@96px pearl radius untouched').toBeCloseTo(
          s96 * 0.32,
          3,
        );
      }
      if (clan === 'ember') {
        expect((inner96!.maxX - inner96!.minX) * 0.5, 'ember@96px diamond rx untouched').toBeCloseTo(
          s96 * 0.44,
          3,
        );
        expect((inner96!.maxY - inner96!.minY) * 0.5, 'ember@96px diamond ry untouched').toBeCloseTo(
          s96 * 0.5,
          3,
        );
      }
    }

    // 3) Strict 100% bilateral mirror symmetry & 4/4 pairwise crown silhouette distinction at 22 / 28 / 40px across full / undiscovered / flash
    for (const size of [22, 28, 40] as const) {
      const cx = size * 0.5;
      for (const pass of ['full', 'undiscovered', 'flash'] as const) {
        const crownSigs = new Map<ClanId, string>();
        for (const clan of CLANS) {
          const { crownEvents } = captureBossOnlyLayers(clan, size, pass, 0);
          expect(crownEvents.length, `${clan}@${size}px(${pass}) crown events`).toBeGreaterThanOrEqual(1);
          crownSigs.set(clan, crownEvents.map((e) => `${e.kind}:${e.pathSignature}`).join('||'));

          for (const ev of crownEvents) {
            // Deduplicate closing vertex on closed loops / full 2*PI arcs (where start === end)
            const pts =
              ev.points.length >= 2 &&
              Math.hypot(
                ev.points[0]![0] - ev.points[ev.points.length - 1]![0],
                ev.points[0]![1] - ev.points[ev.points.length - 1]![1],
              ) < 1e-4
                ? ev.points.slice(0, -1)
                : ev.points;
            const leftCount = pts.filter(([wx]) => wx < cx - 1e-3).length;
            const rightCount = pts.filter(([wx]) => wx > cx + 1e-3).length;
            expect(leftCount, `${clan}@${size}px(${pass}) crown symmetry count`).toBe(rightCount);
            for (const [wx, wy] of pts) {
              const mirrorX = cx - (wx - cx);
              const hasMirror = pts.some(
                ([ox, oy]) => Math.abs(ox - mirrorX) <= 0.05 && Math.abs(oy - wy) <= 0.05,
              );
              expect(hasMirror, `${clan}@${size}px(${pass}) crown point mirror`).toBe(true);
            }
          }
        }
        expect(
          new Set(crownSigs.values()).size,
          `All 4 Boss crowns must stay 4/4 pairwise distinct @${size}px (${pass})`,
        ).toBe(4);
      }
    }
  });

  it('R22A-2: eliminates 22x22 y=0 top-edge stroke touch (full miter-expanded minStrokeY >= 0.85) across ALL 4 Boss clans x [full, undiscovered, flash] x peak breath & canonical timestamps', () => {
    const fourClanBosses: readonly CreatureRenderSpec[] = [
      { speciesId: 'corrode_abyss', clan: 'corrode', element: 'water', isBoss: true },
      { speciesId: 'seal_edict', clan: 'seal', element: 'metal', isBoss: true },
      { speciesId: 'echo_chime', clan: 'echo', element: 'earth', isBoss: true },
      { speciesId: 'ember_kiln', clan: 'ember', element: 'earth', isBoss: true },
    ];

    const twoPi = Math.PI * 2;
    for (const boss of fourClanBosses) {
      const phase = createVisualRng(hashVisualSeed(boss.speciesId))() * twoPi;
      const tPos = ((((Math.PI * 0.5 - phase) % twoPi) + twoPi) % twoPi) / 2.1;
      const tNeg = ((((Math.PI * 1.5 - phase) % twoPi) + twoPi) % twoPi) / 2.1;
      const sampleTimes = [0, 1.0, 2.0, 2.856, tPos, tNeg] as const;

      for (const pass of ['full', 'undiscovered', 'flash'] as const) {
        const baseSpec: CreatureRenderSpec =
          pass === 'undiscovered'
            ? { ...boss, undiscovered: true }
            : pass === 'flash'
              ? { ...boss, hitFlash: 0.85 }
              : boss;

        for (const t of sampleTimes) {
          for (const facing of ['right', 'left'] as const) {
            const cap = captureDetailedDraw({ ...baseSpec, facing }, 11, 11, 22, t);
            expect(cap.saveDepth, `${boss.speciesId}@22px(${pass}) t=${t} ${facing} saveDepth`).toBe(0);
            expect(cap.nonFiniteCalls, `${boss.speciesId}@22px(${pass}) t=${t} ${facing} nonFinite`).toEqual([]);
            expect(
              cap.minStrokeY,
              `${boss.speciesId}@22px(${pass}) t=${t.toFixed(3)} ${facing} miter-expanded minStrokeY must be >= 1.0 (zero Skia y=0 touch; >= 0.85 gate)`,
            ).toBeGreaterThanOrEqual(1.0);
            expect(
              cap.maxStrokeY,
              `${boss.speciesId}@22px(${pass}) t=${t.toFixed(3)} ${facing} maxStrokeY <= 21.95`,
            ).toBeLessThanOrEqual(21.95);
            expect(
              cap.minStrokeX,
              `${boss.speciesId}@22px(${pass}) t=${t.toFixed(3)} ${facing} minStrokeX >= 0.05`,
            ).toBeGreaterThanOrEqual(0.05);
            expect(
              cap.maxStrokeX,
              `${boss.speciesId}@22px(${pass}) t=${t.toFixed(3)} ${facing} maxStrokeX <= 21.95`,
            ).toBeLessThanOrEqual(21.95);
          }
        }
      }
    }
  });

  it('R17A-5 [P2-1 / 24fdde54 A-2 / ce2d837b C-7]: locks Echo Boss @128px 4 inner resonance pearls AND inner chime ring to rotated endpoints at peak rotation (t = 2.856) across full, flash, undiscovered & undiscovered-flash passes, and rotates corrode/ember undiscovered inner arches', () => {
    const size = 128;
    const cx = 64;
    const cy = 64;
    const tPeak = 2.856;
    const r = size * SPRITE_NORMALIZED.radiusFactor;
    const rOuter = r * 0.97;
    const rInner = r * 0.86;
    const innerRot = Math.sin(tPeak * 0.55) * 0.05;
    const span = 0.35 * Math.PI;
    const expectedEndpoints: Array<readonly [number, number]> = [
      -span,
      span,
      Math.PI - span,
      Math.PI + span,
    ].map((ang) => [cx + Math.cos(ang + innerRot) * rInner, cy + Math.sin(ang + innerRot) * rInner]);

    for (const pass of ['full', 'flash', 'undiscovered', 'undiscovered-flash'] as const) {
      const { haloEvents, fullCapture } = captureBossOnlyLayers('echo', size, pass, tPeak);
      expect(fullCapture.saveDepth, `echo@128px(${pass}) saveDepth`).toBe(0);
      expect(fullCapture.minSaveDepth, `echo@128px(${pass}) minSaveDepth`).toBe(0);

      // Select inner resonance pearls (fill circles at ~rInner, excluding outer chime beads at rOuter)
      const innerPearls = haloEvents.filter((ev) => {
        if (ev.kind !== 'fill' || !ev.pathSignature.startsWith('A(')) return false;
        if (pass === 'full' && ev.style !== PALETTE.amberPrimary) return false;
        const pcx = (ev.minX + ev.maxX) * 0.5;
        const pcy = (ev.minY + ev.maxY) * 0.5;
        return Math.hypot(pcx - cx, pcy - cy) < (rOuter + rInner) * 0.5;
      });
      expect(innerPearls.length, `echo@128px(${pass}) must render exactly 4 inner resonance pearls`).toBe(4);
      for (const [ex, ey] of expectedEndpoints) {
        const minDist = Math.min(
          ...innerPearls.map((ev) => {
            const pcx = (ev.minX + ev.maxX) * 0.5;
            const pcy = (ev.minY + ev.maxY) * 0.5;
            return Math.hypot(pcx - ex, pcy - ey);
          }),
        );
        expect(
          minDist,
          `echo@128px(${pass}) t=${tPeak} inner pearl detached from rotated inner arch endpoint (${ex.toFixed(2)},${ey.toFixed(2)}) by ${minDist.toFixed(3)}px`,
        ).toBeLessThanOrEqual(0.05);
      }

      // Also verify the stroked inner resonance arch pair endpoints match expectedEndpoints within <= 0.05px
      const innerArches = haloEvents.filter((ev) => {
        if (ev.kind !== 'stroke' || !ev.pathSignature.startsWith('A(') || ev.points.length < 2) return false;
        const [p0x, p0y] = ev.points[0]!;
        return Math.abs(Math.hypot(p0x - cx, p0y - cy) - rInner) <= 0.5;
      });
      expect(innerArches.length, `echo@128px(${pass}) must stroke 2 inner resonance arches`).toBe(2);
      const archEndpoints: Array<readonly [number, number]> = [];
      for (const arch of innerArches) {
        archEndpoints.push(arch.points[0]!, arch.points[arch.points.length - 1]!);
      }
      for (const [ex, ey] of expectedEndpoints) {
        const minArchDist = Math.min(
          ...archEndpoints.map(([ax, ay]) => Math.hypot(ax - ex, ay - ey)),
        );
        expect(
          minArchDist,
          `echo@128px(${pass}) t=${tPeak} inner arch endpoint detached from rotated target (${ex.toFixed(2)},${ey.toFixed(2)}) by ${minArchDist.toFixed(3)}px`,
        ).toBeLessThanOrEqual(0.05);
      }
    }

    // Verify corrode and ember undiscovered Bosses rotate their inner arches consistently vs t = 0
    const innerUndiscStyle = withAlpha(PALETTE.borderStrong, 0.42);
    for (const clan of ['corrode', 'ember'] as const) {
      const cap0 = captureBossOnlyLayers(clan, size, 'undiscovered', 0);
      const capPeak = captureBossOnlyLayers(clan, size, 'undiscovered', tPeak);
      expect(capPeak.fullCapture.saveDepth, `${clan}@128px(undiscovered) saveDepth`).toBe(0);
      expect(capPeak.fullCapture.minSaveDepth, `${clan}@128px(undiscovered) minSaveDepth`).toBe(0);

      const inner0 = cap0.haloEvents.filter(
        (ev) => ev.kind === 'stroke' && ev.style === innerUndiscStyle && ev.points.length >= 2,
      );
      const innerPeak = capPeak.haloEvents.filter(
        (ev) => ev.kind === 'stroke' && ev.style === innerUndiscStyle && ev.points.length >= 2,
      );
      expect(inner0.length, `${clan}@128px(undiscovered) t=0 inner arches`).toBe(2);
      expect(innerPeak.length, `${clan}@128px(undiscovered) t=${tPeak} inner arches`).toBe(2);

      const rot = Math.sin(tPeak * 0.55) * (clan === 'ember' ? 0.03 : 0.05);
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      let maxDeltaVsZero = 0;
      for (let i = 0; i < inner0.length; i += 1) {
        const p0Start = inner0[i]!.points[0]!;
        const p0End = inner0[i]!.points[inner0[i]!.points.length - 1]!;
        const pPeakStart = innerPeak[i]!.points[0]!;
        const pPeakEnd = innerPeak[i]!.points[innerPeak[i]!.points.length - 1]!;
        for (const [basePt, peakPt] of [
          [p0Start, pPeakStart],
          [p0End, pPeakEnd],
        ] as const) {
          const delta = Math.hypot(peakPt[0] - basePt[0], peakPt[1] - basePt[1]);
          if (delta > maxDeltaVsZero) {
            maxDeltaVsZero = delta;
          }
          const dx = basePt[0] - cx;
          const dy = basePt[1] - cy;
          const expX = cx + dx * cosR - dy * sinR;
          const expY = cy + dx * sinR + dy * cosR;
          expect(
            Math.hypot(peakPt[0] - expX, peakPt[1] - expY),
            `${clan}@128px(undiscovered) rotated inner arch endpoint mismatch`,
          ).toBeLessThanOrEqual(0.05);
        }
      }
      expect(
        maxDeltaVsZero,
        `${clan}@128px(undiscovered) inner arch must rotate with timeSec (non-zero delta vs t=0)`,
      ).toBeGreaterThan(0.8);
    }
  });

  it('R17B-1: classifies all 96 real affixes stably into 4 semantic roles and renders 4 distinct semantic pip geometries & core colors at 96px', () => {
    // 1) Representative 4 semantic roles + case/whitespace equivalence
    expect(classifyAffixVisualRole('affix_stone_shell')).toBe(0); // guard
    expect(classifyAffixVisualRole('AFFIX_STONE_SHELL')).toBe(0); // case-insensitive
    expect(classifyAffixVisualRole('affix_sharp_fang')).toBe(1); // strike
    expect(classifyAffixVisualRole('affix_night_stride')).toBe(2); // swift
    expect(classifyAffixVisualRole('  affix_night_stride  ')).toBe(2); // whitespace tolerant
    expect(classifyAffixVisualRole('affix_mute_seal')).toBe(3); // control
    expect(classifyAffixVisualRole('affix_deep_miasma')).toBe(3); // control

    // [24fdde54 A-3] Combat/status roots MUST outrank generic material adjectives (stone/iron/bronze/scale/vital)
    // and explicit control roots (seal/halt/glyph) MUST outrank swift pulse
    expect({
      affix_riven_scale: classifyAffixVisualRole('affix_riven_scale'),
      affix_iron_horn: classifyAffixVisualRole('affix_iron_horn'),
      affix_stone_glyph: classifyAffixVisualRole('affix_stone_glyph'),
      affix_bronze_echo: classifyAffixVisualRole('affix_bronze_echo'),
      affix_vital_pulse: classifyAffixVisualRole('affix_vital_pulse'),
      affix_sealed_pulse: classifyAffixVisualRole('affix_sealed_pulse'),
      affix_halt_pulse: classifyAffixVisualRole('affix_halt_pulse'),
    }).toEqual({
      affix_riven_scale: 1,
      affix_iron_horn: 1,
      affix_stone_glyph: 3,
      affix_bronze_echo: 2,
      affix_vital_pulse: 2,
      affix_sealed_pulse: 3,
      affix_halt_pulse: 3,
    });

    // 2) Full live affix coverage from src/data/affixes.ts
    expect(AFFIXES.length).toBeGreaterThanOrEqual(96);
    const roleCounts = [0, 0, 0, 0];
    for (const af of AFFIXES) {
      const roleA = classifyAffixVisualRole(af.id);
      const roleB = classifyAffixVisualRole(af.id);
      expect(roleA).toBe(roleB);
      expect([0, 1, 2, 3]).toContain(roleA);
      roleCounts[roleA]! += 1;
    }
    // Every semantic role must represent a meaningful subset of the 96 affixes
    for (let role = 0; role < 4; role += 1) {
      expect(roleCounts[role], `semantic role ${role} affix count`).toBeGreaterThanOrEqual(10);
    }

    // 3) Future unknown affixes deterministically degrade to 0..3; adversarial/empty/oversized never throw
    const unknownA = classifyAffixVisualRole('affix_future_zzz_144');
    expect([0, 1, 2, 3]).toContain(unknownA);
    expect(classifyAffixVisualRole('affix_future_zzz_144')).toBe(unknownA);

    const hostileInputs: readonly unknown[] = [
      '',
      '   ',
      'a'.repeat(50_000),
      '__proto__',
      'constructor',
      'toString',
      null,
      undefined,
      12345,
      {},
    ];
    for (const input of hostileInputs) {
      expect(() => classifyAffixVisualRole(input as string)).not.toThrow();
      const r = classifyAffixVisualRole(input as string);
      expect([0, 1, 2, 3]).toContain(r);
    }

    // 4) Rendered 96px elite affix pip diff against baseline (no affixes) must yield
    //    4 distinct geometries AND the 4 semantic core colors (allyTeal / dangerCoral / jadeBright / weaknessViolet)
    const baseSpec: CreatureRenderSpec = {
      speciesId: 'seal_stele',
      clan: 'seal',
      element: 'earth',
    };
    const baseCap = captureDetailedDraw(baseSpec, 48, 48, 96, 0);

    const roleCases = [
      { affixId: 'affix_stone_shell', expectedRole: 0, expectedCore: PALETTE.allyTeal },
      { affixId: 'affix_sharp_fang', expectedRole: 1, expectedCore: PALETTE.dangerCoral },
      { affixId: 'affix_night_stride', expectedRole: 2, expectedCore: PALETTE.jadeBright },
      { affixId: 'affix_mute_seal', expectedRole: 3, expectedCore: PALETTE.weaknessViolet },
    ] as const;

    const pipGeoSigs = new Set<string>();
    for (const tc of roleCases) {
      const eliteCap = captureDetailedDraw({ ...baseSpec, affixes: [tc.affixId] }, 48, 48, 96, 0);
      expect(eliteCap.saveDepth).toBe(0);
      expect(eliteCap.nonFiniteCalls).toEqual([]);
      expect(eliteCap.events.length).toBeGreaterThan(baseCap.events.length);

      const pipEvents = eliteCap.events.slice(baseCap.events.length);
      expect(pipEvents.length, `${tc.affixId} must emit affix pip events`).toBeGreaterThanOrEqual(3);
      expect(
        pipEvents.some((ev) => ev.style === tc.expectedCore),
        `${tc.affixId} (role=${tc.expectedRole}) must paint semantic core color ${tc.expectedCore}`,
      ).toBe(true);

      // Capture pip geometry signature (ignoring color and slight hash bob vertical offset)
      const geoSig = pipEvents
        .map((ev) => {
          const cyPip = (ev.minY + ev.maxY) * 0.5;
          const relPts = ev.points
            .map(([wx, wy]) => `${Math.round((wx - 48) * 2)},${Math.round((wy - cyPip) * 2)}`)
            .join(';');
          return `${ev.kind}:${ev.points.length}:${relPts}`;
        })
        .join('||');
      pipGeoSigs.add(geoSig);
    }
    expect(pipGeoSigs.size, 'All 4 semantic affix roles must render distinct pip geometries').toBe(4);

    // 5) Dual-affix elite renders BOTH left & right semantic sigils with their respective core colors
    const dualCap = captureDetailedDraw(
      { ...baseSpec, affixes: ['affix_stone_shell', 'affix_deep_miasma'] },
      48,
      48,
      96,
      0,
    );
    const dualPipEvents = dualCap.events.slice(baseCap.events.length);
    expect(dualPipEvents.some((ev) => ev.style === PALETTE.allyTeal && ev.maxX < 48)).toBe(true);
    expect(dualPipEvents.some((ev) => ev.style === PALETTE.weaknessViolet && ev.minX > 48)).toBe(true);

    // 6) size < 64 AND undiscovered strictly suppress affix pips
    const tinyBase = captureDetailedDraw(baseSpec, 24, 24, 48, 0);
    const tinyElite = captureDetailedDraw(
      { ...baseSpec, affixes: ['affix_stone_shell', 'affix_sharp_fang'] },
      24,
      24,
      48,
      0,
    );
    expect(tinyElite.events.length).toBe(tinyBase.events.length);

    const undiscBase = captureDetailedDraw({ ...baseSpec, undiscovered: true }, 48, 48, 96, 0);
    const undiscElite = captureDetailedDraw(
      { ...baseSpec, undiscovered: true, affixes: ['affix_stone_shell', 'affix_sharp_fang'] },
      48,
      48,
      96,
      0,
    );
    expect(undiscElite.events.length).toBe(undiscBase.events.length);

    // 7) Empty affixes array, sparse array, and hostile/malformed affixes never throw
    const emptyAffixCap = captureDetailedDraw({ ...baseSpec, affixes: [] }, 48, 48, 96, 0);
    expect(emptyAffixCap.events.length).toBe(baseCap.events.length);

    const sparseCap = captureDetailedDraw(
      { ...baseSpec, affixes: [undefined as unknown as string, 'affix_mute_seal'] },
      48,
      48,
      96,
      0,
    );
    const sparsePips = sparseCap.events.slice(baseCap.events.length);
    expect(sparsePips.length).toBeGreaterThanOrEqual(3);
    expect(sparsePips.some((ev) => ev.style === PALETTE.weaknessViolet && ev.maxX < 48)).toBe(true);

    expect(() =>
      captureDetailedDraw(
        {
          ...baseSpec,
          affixes: ['', 'x'.repeat(20_000), null as unknown as string, 'affix_sharp_fang'],
        },
        48,
        48,
        96,
        0,
      ),
    ).not.toThrow();
  });

  it('R17-Hostile: degrades cleanly with zero throws and saveDepth === 0 on throwing lineCap/lineJoin/miterLimit/globalAlpha & minimal mock lacking quadraticCurveTo across all 4 Boss clans and 4 semantic affix roles', () => {
    const makeHostileCtx = (
      throwingProp: 'lineCap' | 'lineJoin' | 'miterLimit' | 'globalAlpha' | null,
      omitQuadraticCurveTo: boolean,
    ) => {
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
      if (!omitQuadraticCurveTo) {
        raw.quadraticCurveTo = noop;
      }
      if (throwingProp !== null) {
        Object.defineProperty(raw, throwingProp, {
          configurable: true,
          enumerable: true,
          get(): never {
            throw new Error(`hostile getter on ${throwingProp}`);
          },
          set(): never {
            throw new Error(`hostile setter on ${throwingProp}`);
          },
        });
      }
      return {
        ctx: raw as unknown as CanvasRenderingContext2D,
        getSaveDepth: () => saveDepth,
        getMinSaveDepth: () => minSaveDepth,
        getPaints: () => paints,
      };
    };

    const testSpecs: readonly CreatureRenderSpec[] = [
      {
        speciesId: 'corrode_abyss',
        clan: 'corrode',
        element: 'water',
        isBoss: true,
        affixes: ['affix_stone_shell', 'affix_sharp_fang'],
      },
      {
        speciesId: 'seal_stele',
        clan: 'seal',
        element: 'earth',
        isBoss: true,
        affixes: ['affix_night_stride', 'affix_mute_seal'],
      },
      {
        speciesId: 'echo_knell',
        clan: 'echo',
        element: 'metal',
        isBoss: true,
        affixes: ['affix_deep_miasma', 'affix_stone_shell'],
      },
      {
        speciesId: 'ember_kiln',
        clan: 'ember',
        element: 'fire',
        isBoss: true,
        affixes: ['affix_sharp_fang', 'affix_night_stride'],
      },
    ];

    for (const [prop, omitQuad] of [
      ['lineCap', false],
      ['lineJoin', false],
      ['miterLimit', false],
      ['globalAlpha', false],
      [null, true],
    ] as const) {
      for (const base of testSpecs) {
        for (const variant of [
          base,
          { ...base, undiscovered: true },
          { ...base, hitFlash: 0.8 },
        ] as const) {
          for (const size of [28, 96] as const) {
            const h = makeHostileCtx(prop, omitQuad);
            expect(
              () => drawCreature(h.ctx, variant, size * 0.5, size * 0.5, size, 0.75),
              `hostile prop=${String(prop)} omitQuad=${String(omitQuad)} ${base.clan}@${size}px`,
            ).not.toThrow();
            expect(h.getSaveDepth()).toBe(0);
            expect(h.getMinSaveDepth()).toBe(0);
            expect(h.getPaints()).toBeGreaterThan(0);
          }
        }
      }
    }
  });

  it('P2-1: prevents same-epoch width=0 re-entrancy on identical cache key from double-counting creatureCacheBytes or leaking OffscreenCanvas', () => {
    const prevOffscreen = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
    const createdCanvases: Array<{ width: number; height: number; id: number }> = [];
    let onZeroWidthHook: ((id: number) => void) | undefined;

    const makeNoop2d = () => {
      const noop = (): void => {};
      return {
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
        drawImage: noop,
        createLinearGradient: () => ({ addColorStop: noop }),
        createRadialGradient: () => ({ addColorStop: noop }),
        getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      } as unknown as CanvasRenderingContext2D;
    };

    class ReentrantEvictOffscreenCanvas {
      private _w: number;
      private _h: number;
      readonly id: number;
      private readonly _ctx = makeNoop2d();

      constructor(w: number, h: number) {
        this._w = w;
        this._h = h;
        this.id = createdCanvases.length;
        createdCanvases.push(this as unknown as { width: number; height: number; id: number });
      }

      get width(): number {
        return this._w;
      }

      set width(v: number) {
        this._w = v;
        if (v === 0 && onZeroWidthHook !== undefined) {
          onZeroWidthHook(this.id);
        }
      }

      get height(): number {
        return this._h;
      }

      set height(v: number) {
        this._h = v;
      }

      getContext(kind: string): OffscreenCanvasRenderingContext2D | null {
        return kind === '2d' ? (this._ctx as unknown as OffscreenCanvasRenderingContext2D) : null;
      }
    }

    Object.defineProperty(globalThis, 'OffscreenCanvas', {
      configurable: true,
      writable: true,
      value: ReentrantEvictOffscreenCanvas,
    });

    try {
      disposeCreatureCaches();
      const destCtx = makeNoop2d();
      const triggerSpec: CreatureRenderSpec = {
        speciesId: 'p2_1_same_epoch_reentry_target',
        clan: 'seal',
        element: 'metal',
      };

      // 1) Fill the offscreen bitmap cache to exact capacity MAX_CREATURE_CACHE_ENTRIES (all 32px so pixelBox is identical)
      for (let i = 0; i < MAX_CREATURE_CACHE_ENTRIES; i += 1) {
        drawCreature(
          destCtx,
          { speciesId: `p2_1_seed_${i}`, clan: 'corrode', element: 'wood' },
          32,
          32,
          32,
          0,
        );
      }
      const statsAtFull = getCreatureCacheStats();
      expect(statsAtFull.size).toBe(MAX_CREATURE_CACHE_ENTRIES);
      const singleEntryBytes = statsAtFull.bytes / MAX_CREATURE_CACHE_ENTRIES;
      expect(Number.isInteger(singleEntryBytes)).toBe(true);
      expect(singleEntryBytes).toBeGreaterThan(0);

      // 2) Arm width=0 setter on the oldest canvas (id === 0): when LRU evicts id=0 for triggerSpec,
      //    synchronously re-enter drawCreature(triggerSpec) in the SAME epoch (NO disposeCreatureCaches!)
      //    so the inner call inserts triggerSpec into CREATURE_BITMAP_CACHE before the outer call resumes!
      let reenteredSameKey = false;
      onZeroWidthHook = (canvasId: number) => {
        if (canvasId === 0 && !reenteredSameKey) {
          reenteredSameKey = true;
          drawCreature(destCtx, triggerSpec, 32, 32, 32, 0);
        }
      };

      drawCreature(destCtx, triggerSpec, 32, 32, 32, 0);
      onZeroWidthHook = undefined;

      expect(reenteredSameKey).toBe(true);

      // 3) Invariant checks:
      //    - size <= MAX_CREATURE_CACHE_ENTRIES
      //    - bytes MUST equal exact size * singleEntryBytes (ZERO double-counting!)
      //    - live non-zero canvases MUST equal stats.size (ZERO leaked superseded OffscreenCanvas!)
      const statsAfter = getCreatureCacheStats();
      expect(statsAfter.size).toBeLessThanOrEqual(MAX_CREATURE_CACHE_ENTRIES);
      expect(statsAfter.bytes).toBe(statsAfter.size * singleEntryBytes);

      const liveCanvases = createdCanvases.filter((c) => c.width > 0 || c.height > 0);
      expect(liveCanvases.length).toBe(statsAfter.size);
    } finally {
      disposeCreatureCaches();
      if (prevOffscreen === undefined) {
        Reflect.deleteProperty(globalThis, 'OffscreenCanvas');
      } else {
        Object.defineProperty(globalThis, 'OffscreenCanvas', prevOffscreen);
      }
    }
  });

  it('Hygiene & Perf: enforces zero withAlpha runtime churn on steady-state Boss/Elite draws, zero arrow closures, zero src/data imports, and zero redline violations', () => {
    disposeCreatureCaches();
    const noop = (): void => {};
    const fastCtx = {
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

    const bossAndEliteSpecs: readonly CreatureRenderSpec[] = [
      {
        speciesId: 'corrode_abyss',
        clan: 'corrode',
        element: 'water',
        isBoss: true,
        affixes: ['affix_stone_shell', 'affix_deep_miasma'],
      },
      {
        speciesId: 'seal_stele',
        clan: 'seal',
        element: 'earth',
        isBoss: true,
        affixes: ['affix_sharp_fang', 'affix_night_stride'],
      },
      {
        speciesId: 'echo_knell',
        clan: 'echo',
        element: 'metal',
        isBoss: true,
        affixes: ['affix_mute_seal', 'affix_bronze_ward'],
      },
      {
        speciesId: 'ember_kiln',
        clan: 'ember',
        element: 'fire',
        isBoss: true,
        affixes: ['affix_sharp_fang', 'affix_night_stride'],
      },
    ];

    // Warm pass
    for (const spec of bossAndEliteSpecs) {
      drawCreature(fastCtx, spec, 48, 48, 96, 0);
    }

    // Steady-state frames: ZERO withAlpha() calls and ZERO Map.set churn!
    withAlphaProbe.calls = 0;
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    for (let f = 1; f <= 30; f += 1) {
      for (const spec of bossAndEliteSpecs) {
        drawCreature(fastCtx, spec, 48, 48, 96, f * 0.05);
      }
    }
    expect(withAlphaProbe.calls).toBe(0);
    expect(mapSetSpy).toHaveBeenCalledTimes(0);

    // Source redline & boundary guards
    const src = fs.readFileSync(creaturesPath, 'utf8');
    expect(findForbiddenTerm(src)).toBeNull();
    expect(src).not.toContain('=>');
    expect(src).not.toContain('shadow' + 'Blur');
    expect(src).not.toContain('Math.' + 'random');
    expect(src).not.toMatch(/['"`]#(?:000000|ffffff|000|fff)['"`]/i);
    expect(src).not.toMatch(/setLineDash\s*\(\s*\[/);
    expect(src).not.toMatch(/from\s+['"]\.\.\/data/);
    expect(src).toContain('AFFIX_ROLE_CACHE');
    expect(src).toContain('while (\n    CREATURE_BITMAP_CACHE.has(key) ||');

    // Verify full live roster exists so test stays coupled to live roster
    expect(CONTENT_PACK.species.length).toBeGreaterThanOrEqual(84);
  });

  it('M3-3: >128-char unknown affixes never pollute or evict AFFIX_HASH_CACHE / AFFIX_ROLE_CACHE / AFFIX_VISUAL_META_CACHE', () => {
    disposeCreatureCaches();
    const noop = (): void => {};
    const fastCtx = {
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

    // 1) Pre-warm regular short affixes (both keyword-matched and hash-fallback) across all affix caches
    const warmedAffixes = ['affix_stone_shell', 'affix_zzz_probe_alpha', 'affix_zzz_probe_beta'] as const;
    const baseSpec: CreatureRenderSpec = {
      speciesId: 'seal_stele',
      clan: 'seal',
      element: 'earth',
      affixes: [warmedAffixes[0], warmedAffixes[1]],
    };
    const secondSpec: CreatureRenderSpec = {
      speciesId: 'seal_stele',
      clan: 'seal',
      element: 'earth',
      affixes: [warmedAffixes[2]],
    };
    drawCreature(fastCtx, baseSpec, 48, 48, 96, 0);
    drawCreature(fastCtx, secondSpec, 48, 48, 96, 0);
    for (const id of warmedAffixes) {
      classifyAffixVisualRole(id);
    }

    // 2) Flood 260 distinct 140-char unknown affixes (no regex match -> hash fallback)
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    const oversizedIds: string[] = [];
    for (let i = 0; i < 260; i += 1) {
      const longId = `affix_zzz_${String(i).padStart(4, '0')}_${'q'.repeat(125)}`;
      expect(longId.length).toBe(140);
      oversizedIds.push(longId);
      const role = classifyAffixVisualRole(longId);
      expect(role).toBe(hashVisualSeed(longId.slice(0, 128)) % 4);
    }
    expect(
      mapSetSpy,
      '140-char unknown affixes in classifyAffixVisualRole must NEVER write to AFFIX_HASH_CACHE or AFFIX_ROLE_CACHE',
    ).toHaveBeenCalledTimes(0);
    expect(
      mapDeleteSpy,
      '140-char unknown affixes must NEVER evict cached entries from affix maps',
    ).toHaveBeenCalledTimes(0);

    // 3) Draw with an oversized unknown affix on the already-warmed ctx: zero cache pollution or eviction
    drawCreature(
      fastCtx,
      {
        speciesId: 'seal_stele',
        clan: 'seal',
        element: 'earth',
        affixes: [oversizedIds[0]!, oversizedIds[1]!],
      },
      48,
      48,
      96,
      0.1,
    );
    expect(mapSetSpy).toHaveBeenCalledTimes(0);
    expect(mapDeleteSpy).toHaveBeenCalledTimes(0);

    // 4) Re-querying pre-warmed short affixes must stay 100% cache-hit (zero Map.set refills)
    for (const id of warmedAffixes) {
      classifyAffixVisualRole(id);
    }
    drawCreature(fastCtx, baseSpec, 48, 48, 96, 0.2);
    drawCreature(fastCtx, secondSpec, 48, 48, 96, 0.2);
    expect(
      mapSetSpy,
      'Pre-warmed regular affixes must remain cached without eviction after 260 oversized probes',
    ).toHaveBeenCalledTimes(0);
  });

  it('M3-4: Boss crown glow & Ember rim gradients are strictly order-independent within quantization buckets and Ember isTiny builds spire crown path only once', () => {
    interface CapturedGrad {
      readonly kind: 'linear' | 'radial';
      readonly coords: readonly number[];
      readonly stops: Array<{ readonly offset: number; readonly color: string }>;
      addColorStop(offset: number, color: string): void;
    }

    const createGradProbeCtx = () => {
      let fillStyle: unknown = PALETTE.inkDeep;
      let strokeStyle: unknown = PALETTE.inkDeep;
      const radialFills: Array<{ readonly arcR: number; readonly grad: CapturedGrad }> = [];
      const linearStrokes: Array<{ readonly grad: CapturedGrad }> = [];
      const builtPathSigs: string[] = [];
      let curPathTokens: string[] = [];
      let lastArcR: number | null = null;
      const noop = (): void => {};
      const fmt = (n: number): string => (Math.abs(n) < 1e-6 ? '0.00' : n.toFixed(2));

      const ctx = {
        get fillStyle() {
          return fillStyle;
        },
        set fillStyle(v: unknown) {
          fillStyle = v;
        },
        get strokeStyle() {
          return strokeStyle;
        },
        set strokeStyle(v: unknown) {
          strokeStyle = v;
        },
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
        beginPath(): void {
          if (curPathTokens.length > 0) {
            builtPathSigs.push(curPathTokens.join('|'));
          }
          curPathTokens = [];
          lastArcR = null;
        },
        closePath(): void {
          curPathTokens.push('Z');
        },
        moveTo(x: number, y: number): void {
          curPathTokens.push(`M(${fmt(x)},${fmt(y)})`);
        },
        lineTo(x: number, y: number): void {
          curPathTokens.push(`L(${fmt(x)},${fmt(y)})`);
        },
        quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
          curPathTokens.push(`Q(${fmt(cpx)},${fmt(cpy)};${fmt(x)},${fmt(y)})`);
        },
        bezierCurveTo(
          cp1x: number,
          cp1y: number,
          cp2x: number,
          cp2y: number,
          x: number,
          y: number,
        ): void {
          curPathTokens.push(`C(${fmt(cp1x)},${fmt(cp1y)};${fmt(cp2x)},${fmt(cp2y)};${fmt(x)},${fmt(y)})`);
        },
        arc(_x: number, _y: number, r: number): void {
          lastArcR = r;
          curPathTokens.push(`A(${fmt(r)})`);
        },
        ellipse(_x: number, _y: number, rx: number, ry: number): void {
          curPathTokens.push(`E(${fmt(rx)},${fmt(ry)})`);
        },
        rect(x: number, y: number, w: number, h: number): void {
          curPathTokens.push(`R(${fmt(x)},${fmt(y)},${fmt(w)},${fmt(h)})`);
        },
        fill(): void {
          if (
            typeof fillStyle === 'object' &&
            fillStyle !== null &&
            (fillStyle as CapturedGrad).kind === 'radial' &&
            lastArcR !== null
          ) {
            radialFills.push({ arcR: lastArcR, grad: fillStyle as CapturedGrad });
          }
        },
        stroke(): void {
          if (
            typeof strokeStyle === 'object' &&
            strokeStyle !== null &&
            (strokeStyle as CapturedGrad).kind === 'linear'
          ) {
            linearStrokes.push({ grad: strokeStyle as CapturedGrad });
          }
        },
        createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
          const stops: Array<{ readonly offset: number; readonly color: string }> = [];
          const grad: CapturedGrad = {
            kind: 'linear',
            coords: [x0, y0, x1, y1],
            stops,
            addColorStop(offset: number, color: string) {
              stops.push({ offset, color });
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
          const stops: Array<{ readonly offset: number; readonly color: string }> = [];
          const grad: CapturedGrad = {
            kind: 'radial',
            coords: [x0, y0, r0, x1, y1, r1],
            stops,
            addColorStop(offset: number, color: string) {
              stops.push({ offset, color });
            },
          };
          return grad as unknown as CanvasGradient;
        },
        getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      } as unknown as CanvasRenderingContext2D;

      return {
        ctx,
        radialFills,
        linearStrokes,
        flushPaths(): readonly string[] {
          if (curPathTokens.length > 0) {
            builtPathSigs.push(curPathTokens.join('|'));
            curPathTokens = [];
          }
          return builtPathSigs;
        },
        clearRecords(): void {
          radialFills.length = 0;
          linearStrokes.length = 0;
          builtPathSigs.length = 0;
          curPathTokens = [];
          lastArcR = null;
        },
      };
    };

    // 1) Order independence:
    //    - Boss crown glow: sizes 95 and 97 share the SAME quantization bucket (floor(s*4)===20 & round(s*2)===10).
    //    - Ember rim gradient: sizes 94 and 95 share the SAME Math.round(peakY*2)===-51 / Math.round(rimBotY*2)===18 bucket.
    const bossEmberSpec: CreatureRenderSpec = {
      speciesId: 'ember_shrine',
      clan: 'ember',
      element: 'fire',
      isBoss: true,
    };

    disposeCreatureCaches();
    const crownAB = createGradProbeCtx();
    drawCreature(crownAB.ctx, bossEmberSpec, 48, 48, 95, 0);
    crownAB.clearRecords();
    drawCreature(crownAB.ctx, bossEmberSpec, 48, 48, 97, 0);
    const crownGlowAB = crownAB.radialFills[crownAB.radialFills.length - 1];

    disposeCreatureCaches();
    const crownBA = createGradProbeCtx();
    drawCreature(crownBA.ctx, bossEmberSpec, 48, 48, 97, 0);
    const crownGlowBA = crownBA.radialFills[crownBA.radialFills.length - 1];

    expect(crownGlowAB, 'Boss crown glow fill must be recorded in [95, 97] order').toBeDefined();
    expect(crownGlowBA, 'Boss crown glow fill must be recorded in [97, 95] order').toBeDefined();
    expect(
      crownGlowAB!.grad.coords,
      'drawBossCrownSeal radial gradient coords must not depend on [A, B] vs [B, A] cache warm order',
    ).toEqual(crownGlowBA!.grad.coords);
    expect(
      crownGlowAB!.arcR,
      'drawBossCrownSeal glow arc radius must match quantized radial gradient outer radius r1',
    ).toBeCloseTo(crownGlowAB!.grad.coords[5]!, 6);
    expect(crownGlowBA!.arcR).toBeCloseTo(crownGlowBA!.grad.coords[5]!, 6);

    disposeCreatureCaches();
    const rimAB = createGradProbeCtx();
    drawCreature(rimAB.ctx, bossEmberSpec, 48, 48, 94, 0);
    rimAB.clearRecords();
    drawCreature(rimAB.ctx, bossEmberSpec, 48, 48, 95, 0);
    const emberRimAB = rimAB.linearStrokes[0];

    disposeCreatureCaches();
    const rimBA = createGradProbeCtx();
    drawCreature(rimBA.ctx, bossEmberSpec, 48, 48, 95, 0);
    const emberRimBA = rimBA.linearStrokes[0];

    expect(emberRimAB, 'Ember rim linear gradient stroke must be recorded in [94, 95] order').toBeDefined();
    expect(emberRimBA, 'Ember rim linear gradient stroke must be recorded in [95, 94] order').toBeDefined();
    expect(
      emberRimAB!.grad.coords,
      'drawEmberClan rim gradient coords must not depend on [A, B] vs [B, A] cache warm order',
    ).toEqual(emberRimBA!.grad.coords);

    // 2) Ember isTiny (size = 32) must construct the tri-spire crown path strictly ONCE (never duplicated)
    disposeCreatureCaches();
    const tinyProbe = createGradProbeCtx();
    drawCreature(
      tinyProbe.ctx,
      { speciesId: 'ember_candle', clan: 'ember', element: 'fire' },
      16,
      16,
      32,
      0,
    );
    const tinyPaths = tinyProbe.flushPaths();
    // Identify any duplicate path signature built twice (specifically the tri-spire crown with >= 7 vertices + Z)
    const spirePaths = tinyPaths.filter((sig) => sig.endsWith('|Z') && (sig.match(/L\(/g)?.length ?? 0) >= 6);
    expect(spirePaths.length).toBeGreaterThanOrEqual(1);
    const seen = new Map<string, number>();
    for (const sig of spirePaths) {
      seen.set(sig, (seen.get(sig) ?? 0) + 1);
    }
    for (const [sig, count] of seen.entries()) {
      expect(count, `Ember isTiny spire crown path built redundantly (${count}x): ${sig}`).toBe(1);
    }
  });

  it('R22C: uses stroke-under-fill (inkDeep 0.72px -> amberPrimary -> amberBright) on isTiny (22/28/40px) Boss crowns across all 4 clans while preserving 96px fill-before-stroke order & geometry', () => {
    // 1) isTiny (22/28/40px): stroke(inkDeep, lw=0.72) MUST precede fill(amberPrimary) which MUST precede fill(amberBright)
    for (const size of [22, 28, 40] as const) {
      const r = size * SPRITE_NORMALIZED.radiusFactor;
      const s = r * 0.12;
      for (const clan of CLANS) {
        const { crownEvents, fullCapture } = captureBossOnlyLayers(clan, size, 'full', 0);
        expect(fullCapture.saveDepth, `${clan}@${size}px saveDepth`).toBe(0);
        expect(fullCapture.nonFiniteCalls, `${clan}@${size}px nonFinite`).toEqual([]);

        const strokeIdx = crownEvents.findIndex(
          (ev) => ev.kind === 'stroke' && ev.style === PALETTE.inkDeep,
        );
        const primaryFillIdx = crownEvents.findIndex(
          (ev) => ev.kind === 'fill' && ev.style === PALETTE.amberPrimary,
        );
        const brightFillIdx = crownEvents.findIndex(
          (ev) => ev.kind === 'fill' && ev.style === PALETTE.amberBright,
        );

        expect(strokeIdx, `${clan}@${size}px must emit inkDeep crown stroke`).toBeGreaterThanOrEqual(0);
        expect(primaryFillIdx, `${clan}@${size}px must emit amberPrimary crown fill`).toBeGreaterThanOrEqual(0);
        expect(brightFillIdx, `${clan}@${size}px must emit amberBright crown heart fill`).toBeGreaterThanOrEqual(0);

        expect(
          strokeIdx,
          `${clan}@${size}px isTiny Boss crown must stroke(inkDeep) BEFORE fill(amberPrimary) so 1x Skia dark outline never eats crown core`,
        ).toBeLessThan(primaryFillIdx);
        expect(
          primaryFillIdx,
          `${clan}@${size}px isTiny Boss crown must fill(amberPrimary) BEFORE fill(amberBright)`,
        ).toBeLessThan(brightFillIdx);

        const strokeEv = crownEvents[strokeIdx]!;
        const primaryEv = crownEvents[primaryFillIdx]!;
        const brightEv = crownEvents[brightFillIdx]!;

        expect(strokeEv.lineWidth, `${clan}@${size}px isTiny crown outline width`).toBeCloseTo(0.72, 6);
        expect(
          strokeEv.pathSignature,
          `${clan}@${size}px isTiny stroke & amberPrimary fill must share exact crown silhouette path`,
        ).toBe(primaryEv.pathSignature);

        // Inner amberBright core stays strictly contained inside outer crown silhouette
        expect(brightEv.minY, `${clan}@${size}px inner core below crown top`).toBeGreaterThan(strokeEv.minY);
        expect(brightEv.maxY, `${clan}@${size}px inner core above crown bottom`).toBeLessThan(strokeEv.maxY);

        if (clan === 'corrode') {
          const rx = (brightEv.maxX - brightEv.minX) * 0.5;
          const ry = (brightEv.maxY - brightEv.minY) * 0.5;
          expect(rx, `corrode@${size}px tiny inner diamond rx >= 0.48s`).toBeGreaterThanOrEqual(s * 0.48 - 1e-3);
          expect(ry, `corrode@${size}px tiny inner diamond ry >= 0.34s`).toBeGreaterThanOrEqual(s * 0.34 - 1e-3);
        }
        if (clan === 'seal') {
          const halfW = (brightEv.maxX - brightEv.minX) * 0.5;
          const halfH = (brightEv.maxY - brightEv.minY) * 0.5;
          expect(halfW, `seal@${size}px tiny inner stamp halfW >= 0.46s`).toBeGreaterThanOrEqual(s * 0.46 - 1e-3);
          expect(halfH, `seal@${size}px tiny inner stamp halfH >= 0.36s`).toBeGreaterThanOrEqual(s * 0.36 - 1e-3);
        }
        if (size === 22) {
          expect(fullCapture.minStrokeY, `${clan}@22px R22C preserves minStrokeY >= 1.0`).toBeGreaterThanOrEqual(1.0);
        }
      }
    }

    // 2) Non-tiny (96px): strictly preserves original fill(amberPrimary) -> stroke(inkDeep) -> fill(amberBright) order & exact inner core geometry
    const r96 = 96 * SPRITE_NORMALIZED.radiusFactor;
    const s96 = r96 * 0.12;
    for (const clan of CLANS) {
      const { crownEvents } = captureBossOnlyLayers(clan, 96, 'full', 0);
      const primaryFillIdx = crownEvents.findIndex(
        (ev) => ev.kind === 'fill' && ev.style === PALETTE.amberPrimary,
      );
      const strokeIdx = crownEvents.findIndex(
        (ev) => ev.kind === 'stroke' && ev.style === PALETTE.inkDeep,
      );
      const brightFillIdx = crownEvents.findIndex(
        (ev) => ev.kind === 'fill' && ev.style === PALETTE.amberBright,
      );

      expect(primaryFillIdx, `${clan}@96px primary fill`).toBeGreaterThanOrEqual(0);
      expect(strokeIdx, `${clan}@96px ink outline`).toBeGreaterThanOrEqual(0);
      expect(brightFillIdx, `${clan}@96px bright core`).toBeGreaterThanOrEqual(0);
      expect(primaryFillIdx, `${clan}@96px keeps fill(amberPrimary) before stroke(inkDeep)`).toBeLessThan(strokeIdx);
      expect(strokeIdx, `${clan}@96px keeps stroke(inkDeep) before fill(amberBright)`).toBeLessThan(brightFillIdx);

      const strokeEv = crownEvents[strokeIdx]!;
      const brightEv = crownEvents[brightFillIdx]!;
      expect(strokeEv.lineWidth).toBeCloseTo(Math.max(1.0, 96 * 0.015), 4);
      if (clan === 'corrode') {
        expect((brightEv.maxX - brightEv.minX) * 0.5).toBeCloseTo(s96 * 0.34, 3);
        expect((brightEv.maxY - brightEv.minY) * 0.5).toBeCloseTo(s96 * 0.28, 3);
      } else if (clan === 'seal') {
        expect((brightEv.maxX - brightEv.minX) * 0.5).toBeCloseTo(s96 * 0.42, 3);
        expect((brightEv.maxY - brightEv.minY) * 0.5).toBeCloseTo(s96 * 0.34, 3);
      } else if (clan === 'echo') {
        expect((brightEv.maxX - brightEv.minX) * 0.5).toBeCloseTo(s96 * 0.32, 3);
      } else {
        expect((brightEv.maxX - brightEv.minX) * 0.5).toBeCloseTo(s96 * 0.44, 3);
        expect((brightEv.maxY - brightEv.minY) * 0.5).toBeCloseTo(s96 * 0.5, 3);
      }
    }
  });

  it('[D4-2] enforces same-source quantized coordinates & [A,B] vs [B,A] warm-order independence across makeInkGradient, makeJadeGradient, makeFlashGradient, and drawFloatingRune', () => {
    interface CapturedGrad {
      readonly kind: 'linear' | 'radial';
      readonly coords: readonly number[];
      readonly stops: Array<{ readonly offset: number; readonly color: string }>;
      addColorStop(offset: number, color: string): void;
    }

    const createGradCaptureCtx = () => {
      let fillStyle: unknown = PALETTE.inkDeep;
      let strokeStyle: unknown = PALETTE.inkDeep;
      const linearFills: CapturedGrad[] = [];
      const linearStrokes: CapturedGrad[] = [];
      const radialFills: Array<{ readonly arcR: number | null; readonly grad: CapturedGrad }> = [];
      let linearCreateCalls = 0;
      let radialCreateCalls = 0;
      let lastArcR: number | null = null;
      const noop = (): void => {};

      const ctx = {
        get fillStyle() {
          return fillStyle;
        },
        set fillStyle(v: unknown) {
          fillStyle = v;
        },
        get strokeStyle() {
          return strokeStyle;
        },
        set strokeStyle(v: unknown) {
          strokeStyle = v;
        },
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
        beginPath(): void {
          lastArcR = null;
        },
        closePath: noop,
        moveTo: noop,
        lineTo: noop,
        quadraticCurveTo: noop,
        bezierCurveTo: noop,
        arc(_x: number, _y: number, r: number): void {
          lastArcR = r;
        },
        ellipse: noop,
        rect: noop,
        fill(): void {
          if (typeof fillStyle === 'object' && fillStyle !== null) {
            const grad = fillStyle as CapturedGrad;
            if (grad.kind === 'linear') {
              linearFills.push(grad);
            } else if (grad.kind === 'radial') {
              radialFills.push({ arcR: lastArcR, grad });
            }
          }
        },
        stroke(): void {
          if (typeof strokeStyle === 'object' && strokeStyle !== null) {
            const grad = strokeStyle as CapturedGrad;
            if (grad.kind === 'linear') {
              linearStrokes.push(grad);
            }
          }
        },
        createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
          linearCreateCalls += 1;
          const stops: Array<{ readonly offset: number; readonly color: string }> = [];
          const grad: CapturedGrad = {
            kind: 'linear',
            coords: [x0, y0, x1, y1],
            stops,
            addColorStop(offset: number, color: string) {
              stops.push({ offset, color });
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
          radialCreateCalls += 1;
          const stops: Array<{ readonly offset: number; readonly color: string }> = [];
          const grad: CapturedGrad = {
            kind: 'radial',
            coords: [x0, y0, r0, x1, y1, r1],
            stops,
            addColorStop(offset: number, color: string) {
              stops.push({ offset, color });
            },
          };
          return grad as unknown as CanvasGradient;
        },
        getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      } as unknown as CanvasRenderingContext2D;

      return {
        ctx,
        linearFills,
        linearStrokes,
        radialFills,
        getCreateCounts: () => ({ linear: linearCreateCalls, radial: radialCreateCalls }),
        clear(): void {
          linearFills.length = 0;
          linearStrokes.length = 0;
          radialFills.length = 0;
          linearCreateCalls = 0;
          radialCreateCalls = 0;
          lastArcR = null;
        },
      };
    };

    // Sizes 64 and 64.05 land inside the exact SAME 0.5px quantization bucket for ink/jade/flash
    // and the exact SAME 0.25px floor quantization bucket for drawFloatingRune on corrode_moss.
    const sizeA = 64;
    const sizeB = 64.05;
    const corrodeSpec: CreatureRenderSpec = {
      speciesId: 'corrode_moss',
      clan: 'corrode',
      element: 'wood',
    };

    const runOrder = (spec: CreatureRenderSpec, first: number, second: number) => {
      disposeCreatureCaches();
      const probe = createGradCaptureCtx();
      drawCreature(probe.ctx, spec, first * 0.5, first * 0.5, first, 0);
      probe.clear();
      drawCreature(probe.ctx, spec, second * 0.5, second * 0.5, second, 0);
      return {
        linearFills: [...probe.linearFills],
        radialFills: [...probe.radialFills],
        secondDrawCreates: probe.getCreateCounts(),
      };
    };

    // 1) makeInkGradient, makeJadeGradient, and drawFloatingRune (full pass)
    const fullAB = runOrder(corrodeSpec, sizeA, sizeB);
    const fullBA = runOrder(corrodeSpec, sizeB, sizeA);
    // Confirm the 2nd draw actually HIT the shared quantization bucket (0 new gradients created)
    expect(fullAB.secondDrawCreates).toEqual({ linear: 0, radial: 0 });
    expect(fullBA.secondDrawCreates).toEqual({ linear: 0, radial: 0 });

    const inkAB = fullAB.linearFills.find((g) => g.stops.some((s) => s.color === PALETTE.inkMid));
    const inkBA = fullBA.linearFills.find((g) => g.stops.some((s) => s.color === PALETTE.inkMid));
    expect(inkAB, 'makeInkGradient must emit inkMid linear gradient').toBeDefined();
    expect(inkBA, 'makeInkGradient must emit inkMid linear gradient in reverse order').toBeDefined();
    expect(
      inkAB!.coords,
      'makeInkGradient coords must be identical for [A, B] vs [B, A] warm order',
    ).toEqual(inkBA!.coords);

    const jadeAB = fullAB.linearFills.find((g) => g.stops.some((s) => s.color === PALETTE.jadeBright));
    const jadeBA = fullBA.linearFills.find((g) => g.stops.some((s) => s.color === PALETTE.jadeBright));
    expect(jadeAB, 'makeJadeGradient must emit jadeBright linear gradient').toBeDefined();
    expect(jadeBA, 'makeJadeGradient must emit jadeBright linear gradient in reverse order').toBeDefined();
    expect(
      jadeAB!.coords,
      'makeJadeGradient coords must be identical for [A, B] vs [B, A] warm order',
    ).toEqual(jadeBA!.coords);

    expect(fullAB.radialFills.length, 'drawFloatingRune must emit radial glow fills').toBeGreaterThanOrEqual(2);
    expect(fullBA.radialFills.length).toBe(fullAB.radialFills.length);
    for (let i = 0; i < fullAB.radialFills.length; i += 1) {
      const rAB = fullAB.radialFills[i]!;
      const rBA = fullBA.radialFills[i]!;
      expect(
        rAB.grad.coords,
        `drawFloatingRune[${i}] radial gradient coords must be order-independent ([A, B] vs [B, A])`,
      ).toEqual(rBA.grad.coords);
      expect(
        rAB.arcR,
        `drawFloatingRune[${i}] arc radius must match quantized gradient outer radius r1`,
      ).toBeCloseTo(rAB.grad.coords[5]!, 6);
      expect(rBA.arcR).toBeCloseTo(rBA.grad.coords[5]!, 6);
    }
    // Verify floor-quantization never exceeds unquantized effectiveRad * 1.52
    const bead1RadB = sizeB * SPRITE_NORMALIZED.radiusFactor * 0.16;
    expect(
      fullAB.radialFills[0]!.arcR!,
      'drawFloatingRune floor-quantized glow radius must never exceed effectiveRad * 1.52',
    ).toBeLessThanOrEqual(bead1RadB * 1.52 + 1e-9);

    // 2) makeFlashGradient (vector flash pass)
    const flashSpec: CreatureRenderSpec = { ...corrodeSpec, hitFlash: 0.85 };
    const flashAB = runOrder(flashSpec, sizeA, sizeB);
    const flashBA = runOrder(flashSpec, sizeB, sizeA);
    expect(flashAB.secondDrawCreates).toEqual({ linear: 0, radial: 0 });
    expect(flashBA.secondDrawCreates).toEqual({ linear: 0, radial: 0 });
    const fGradAB = flashAB.radialFills.find((r) =>
      r.grad.stops.some((s) => s.color.includes('255, 246, 223')),
    );
    const fGradBA = flashBA.radialFills.find((r) =>
      r.grad.stops.some((s) => s.color.includes('255, 246, 223')),
    );
    expect(fGradAB, 'makeFlashGradient must emit warm ivory radial gradient').toBeDefined();
    expect(fGradBA, 'makeFlashGradient must emit warm ivory radial gradient in reverse order').toBeDefined();
    expect(
      fGradAB!.grad.coords,
      'makeFlashGradient coords must be identical for [A, B] vs [B, A] warm order',
    ).toEqual(fGradBA!.grad.coords);

    // 3) Degenerate ultra-tiny size must guard zero-length & -0 across ink/jade/ember-rim gradients
    disposeCreatureCaches();
    const tinyProbe = createGradCaptureCtx();
    drawCreature(tinyProbe.ctx, corrodeSpec, 1, 1, 0.05, 0);
    expect(
      tinyProbe.linearFills.length,
      'tiny corrode draw at size=0.05 must emit linearFills so loop cannot pass vacuously',
    ).toBeGreaterThan(0);
    for (const lg of tinyProbe.linearFills) {
      expect(
        lg.coords[1] !== lg.coords[3],
        'makeInkGradient/makeJadeGradient must guard against degenerate qTopY === qBotY',
      ).toBe(true);
      expect(
        Object.is(lg.coords[1], -0),
        'makeInkGradient/makeJadeGradient y0 must normalize -0 to +0',
      ).toBe(false);
      expect(
        Object.is(lg.coords[3], -0),
        'makeInkGradient/makeJadeGradient y1 must normalize -0 to +0',
      ).toBe(false);
    }

    disposeCreatureCaches();
    const emberSpec: CreatureRenderSpec = {
      speciesId: 'ember_kiln',
      clan: 'ember',
      element: 'fire',
    };
    const tinyEmberProbe = createGradCaptureCtx();
    drawCreature(tinyEmberProbe.ctx, emberSpec, 1, 1, 0.05, 0);
    expect(
      tinyEmberProbe.linearFills.length,
      'tiny ember draw at size=0.05 must emit linearFills',
    ).toBeGreaterThan(0);
    expect(
      tinyEmberProbe.linearStrokes.length,
      'tiny ember draw at size=0.05 must emit linearStrokes (GRAD_KIND_EMBER_RIM)',
    ).toBeGreaterThan(0);
    for (const lg of tinyEmberProbe.linearFills) {
      expect(
        lg.coords[1] !== lg.coords[3],
        'ember linearFills must guard against degenerate y0 === y1',
      ).toBe(true);
      expect(Object.is(lg.coords[1], -0), 'ember linearFills y0 must not be -0').toBe(false);
      expect(Object.is(lg.coords[3], -0), 'ember linearFills y1 must not be -0').toBe(false);
    }
    for (const lg of tinyEmberProbe.linearStrokes) {
      expect(
        lg.coords[1] !== lg.coords[3],
        'drawEmberClan GRAD_KIND_EMBER_RIM must guard against degenerate qPeakY === qRimBotY',
      ).toBe(true);
      expect(
        Object.is(lg.coords[1], -0),
        'drawEmberClan GRAD_KIND_EMBER_RIM y0 must normalize -0 to +0',
      ).toBe(false);
      expect(
        Object.is(lg.coords[3], -0),
        'drawEmberClan GRAD_KIND_EMBER_RIM y1 must normalize -0 to +0',
      ).toBe(false);
    }
  });

  it('[D4-3] guards prewarmCreatureRenderer targetCtx against throwing save/rect/clip/draw/restore (saveDepth=0, bypassCache restored) and preserves cross-LOD dedup keys ([40, 40.2], [63.8, 64], [95.8, 96])', () => {
    disposeCreatureCaches();
    disposeEmblemCaches();
    const prevOffscreen = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');

    const createTrackableCtx = (
      overrides?: Partial<Record<'save' | 'restore' | 'rect' | 'clip' | 'fill', () => void>>,
    ) => {
      let saveDepth = 0;
      let minSaveDepth = 0;
      let restoreCalls = 0;
      const noop = (): void => {};
      const ctx = {
        fillStyle: PALETTE.inkDeep,
        strokeStyle: PALETTE.inkDeep,
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        miterLimit: 10,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        save(): void {
          if (overrides?.save) {
            overrides.save();
          }
          saveDepth += 1;
        },
        restore(): void {
          restoreCalls += 1;
          if (overrides?.restore) {
            overrides.restore();
          }
          saveDepth -= 1;
          if (saveDepth < minSaveDepth) {
            minSaveDepth = saveDepth;
          }
        },
        translate: noop,
        scale: noop,
        rotate: noop,
        setLineDash: noop,
        clearRect: noop,
        beginPath: noop,
        closePath: noop,
        moveTo: noop,
        lineTo: noop,
        quadraticCurveTo: noop,
        bezierCurveTo: noop,
        arc: noop,
        ellipse: noop,
        rect(): void {
          if (overrides?.rect) {
            overrides.rect();
          }
        },
        clip(): void {
          if (overrides?.clip) {
            overrides.clip();
          }
        },
        fill(): void {
          if (overrides?.fill) {
            overrides.fill();
          }
        },
        stroke: noop,
        fillRect: noop,
        strokeRect: noop,
        drawImage: noop,
        createLinearGradient: () => ({ addColorStop: noop }),
        createRadialGradient: () => ({ addColorStop: noop }),
        getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      } as unknown as CanvasRenderingContext2D;

      return {
        ctx,
        getSaveDepth: () => saveDepth,
        getMinSaveDepth: () => minSaveDepth,
        getRestoreCalls: () => restoreCalls,
      };
    };

    const specs: readonly CreatureRenderSpec[] = [
      { speciesId: 'seal_stele', clan: 'seal', element: 'earth', isBoss: true },
      { speciesId: 'ember_kiln', clan: 'ember', element: 'fire', isBoss: true },
    ];

    try {
      // 1) Hostile targetCtx.save() throws -> 0 throws, returns 0, saveDepth === 0, restore NOT called
      const throwingSave = createTrackableCtx({
        save() {
          throw new Error('hostile targetCtx.save');
        },
      });
      let warmedSave = -1;
      expect(() => {
        warmedSave = prewarmCreatureRenderer(specs, [64], throwingSave.ctx);
      }).not.toThrow();
      expect(warmedSave).toBe(0);
      expect(throwingSave.getSaveDepth()).toBe(0);
      expect(throwingSave.getMinSaveDepth()).toBe(0);
      expect(throwingSave.getRestoreCalls()).toBe(0);

      // 2) Hostile targetCtx.rect() throws -> 0 throws, returns 0, saveDepth === 0 (restore called once)
      const throwingRect = createTrackableCtx({
        rect() {
          throw new Error('hostile targetCtx.rect');
        },
      });
      let warmedRect = -1;
      expect(() => {
        warmedRect = prewarmCreatureRenderer(specs, [64], throwingRect.ctx);
      }).not.toThrow();
      expect(warmedRect).toBe(0);
      expect(throwingRect.getSaveDepth()).toBe(0);
      expect(throwingRect.getMinSaveDepth()).toBe(0);
      expect(throwingRect.getRestoreCalls()).toBe(1);

      // 3) Hostile targetCtx.clip() throws -> 0 throws, returns 0, saveDepth === 0 (restore called once)
      const throwingClip = createTrackableCtx({
        clip() {
          throw new Error('hostile targetCtx.clip');
        },
      });
      let warmedClip = -1;
      expect(() => {
        warmedClip = prewarmCreatureRenderer(specs, [64], throwingClip.ctx);
      }).not.toThrow();
      expect(warmedClip).toBe(0);
      expect(throwingClip.getSaveDepth()).toBe(0);
      expect(throwingClip.getMinSaveDepth()).toBe(0);
      expect(throwingClip.getRestoreCalls()).toBe(1);

      // 4) Hostile targetCtx.restore() throws after clip() throws -> still zero uncaught exceptions
      const throwingClipAndRestore = createTrackableCtx({
        clip() {
          throw new Error('hostile targetCtx.clip');
        },
        restore() {
          throw new Error('hostile targetCtx.restore');
        },
      });
      expect(() => {
        expect(prewarmCreatureRenderer(specs, [64], throwingClipAndRestore.ctx)).toBe(0);
      }).not.toThrow();

      // 4b) Hostile drawCreatureDirect throws on 2nd spec -> returns partial warmed === 1, saveDepth === 0
      let fillCount = 0;
      const throwingSecondDraw = createTrackableCtx({
        fill() {
          fillCount += 1;
          if (fillCount > 25) {
            throw new Error('hostile fill during 2nd spec draw');
          }
        },
      });
      let warmedPartial = -1;
      expect(() => {
        warmedPartial = prewarmCreatureRenderer(specs, [64], throwingSecondDraw.ctx);
      }).not.toThrow();
      expect(warmedPartial).toBe(1);
      expect(throwingSecondDraw.getSaveDepth()).toBe(0);
      expect(throwingSecondDraw.getMinSaveDepth()).toBe(0);

      // 5) Verify SCRATCH_ELEMENT_EMBLEM_OPTS.bypassCache was unconditionally restored to false
      class MinimalOffscreenCanvas {
        width: number;
        height: number;
        private readonly rec = createTrackableCtx();
        constructor(w: number, h: number) {
          this.width = w;
          this.height = h;
        }
        getContext(kind: string): CanvasRenderingContext2D | null {
          return kind === '2d' ? this.rec.ctx : null;
        }
      }
      Object.defineProperty(globalThis, 'OffscreenCanvas', {
        configurable: true,
        writable: true,
        value: MinimalOffscreenCanvas,
      });
      disposeEmblemCaches();
      const stageRec = createTrackableCtx();
      drawCreature(stageRec.ctx, specs[0]!, 64, 64, 128, 0);
      expect(
        getEmblemCacheStats().size,
        'SCRATCH_ELEMENT_EMBLEM_OPTS.bypassCache must be restored to false after targetCtx errors',
      ).toBeGreaterThan(0);

      // 6) Cross-LOD dedup keys sharing identical 0.5px quantized bucket Math.round(s * 2):
      //    [40, 40.2] (bucket 80, lodTier 0 vs 1), [63.8, 64] (bucket 128, lodTier 1 vs 2),
      //    [95.8, 96] (bucket 192, lodTier 2 vs 3), plus exact-duplicate dedup [64, 64].
      expect(Math.round(40 * 2)).toBe(Math.round(40.2 * 2));
      expect(Math.round(63.8 * 2)).toBe(Math.round(64 * 2));
      expect(Math.round(95.8 * 2)).toBe(Math.round(96 * 2));
      const dedupCtx = createTrackableCtx();
      expect(
        prewarmCreatureRenderer([specs[0]!], [40, 40.2], dedupCtx.ctx),
        'sizes [40, 40.2] share Math.round(s*2)===80 yet cross isTiny LOD (0 vs 1) and must both be warmed',
      ).toBe(2);
      expect(
        prewarmCreatureRenderer([specs[0]!], [63.8, 64], dedupCtx.ctx),
        'sizes [63.8, 64] share Math.round(s*2)===128 yet cross 64px detail LOD (1 vs 2) and must both be warmed',
      ).toBe(2);
      expect(
        prewarmCreatureRenderer([specs[0]!], [95.8, 96], dedupCtx.ctx),
        'sizes [95.8, 96] share Math.round(s*2)===192 yet cross isLarge LOD (2 vs 3) and must both be warmed',
      ).toBe(2);
      expect(
        prewarmCreatureRenderer([specs[0]!], [64, 64], dedupCtx.ctx),
        'exact duplicate sizes [64, 64] must deduplicate to 1',
      ).toBe(1);
      expect(dedupCtx.getSaveDepth()).toBe(0);
    } finally {
      disposeEmblemCaches();
      disposeCreatureCaches();
      if (prevOffscreen === undefined) {
        Reflect.deleteProperty(globalThis, 'OffscreenCanvas');
      } else {
        Object.defineProperty(globalThis, 'OffscreenCanvas', prevOffscreen);
      }
    }
  });

  it('[D4-5] tightens isTiny (22/28/40px) Boss crown flash & undiscovered stroke width to 0.72px so all 4 Boss clans align with full envelope (minStrokeY >= 1.0 even under conservative miter bound on seal@22px flash tNeg) while leaving >40px bit-identical', () => {
    const fourClanBosses: readonly CreatureRenderSpec[] = [
      { speciesId: 'corrode_abyss', clan: 'corrode', element: 'water', isBoss: true },
      { speciesId: 'seal_stele', clan: 'seal', element: 'earth', isBoss: true },
      { speciesId: 'echo_knell', clan: 'echo', element: 'metal', isBoss: true },
      { speciesId: 'ember_kiln', clan: 'ember', element: 'fire', isBoss: true },
    ];
    const twoPi = Math.PI * 2;
    const sealMiterFactor = 1 / Math.cos(Math.PI / 8); // 135-deg chamfer miter ratio (~1.082392)

    for (const boss of fourClanBosses) {
      const phase = createVisualRng(hashVisualSeed(boss.speciesId))() * twoPi;
      const tPos = ((((Math.PI * 0.5 - phase) % twoPi) + twoPi) % twoPi) / 2.1;
      const tNeg = ((((Math.PI * 1.5 - phase) % twoPi) + twoPi) % twoPi) / 2.1;

      for (const t of [tNeg, tPos] as const) {
        const fullCap = captureDetailedDraw(boss, 11, 11, 22, t);
        for (const pass of ['full', 'undiscovered', 'flash'] as const) {
          const spec: CreatureRenderSpec =
            pass === 'undiscovered'
              ? { ...boss, undiscovered: true }
              : pass === 'flash'
                ? { ...boss, hitFlash: 0.85 }
                : boss;
          const cap = captureDetailedDraw(spec, 11, 11, 22, t);
          expect(cap.saveDepth).toBe(0);
          expect(cap.nonFiniteCalls).toEqual([]);
          expect(
            cap.minStrokeY,
            `${boss.clan}@22px(${pass}) t=${t.toFixed(3)} minStrokeY >= 1.0`,
          ).toBeGreaterThanOrEqual(1.0);
          expect(
            cap.minStrokeY,
            `${boss.clan}@22px(${pass}) t=${t.toFixed(3)} top envelope must match full pass (${fullCap.minStrokeY.toFixed(4)})`,
          ).toBeCloseTo(fullCap.minStrokeY, 4);

          // Check the actual top-most crown stroke event for THIS pass (not the underlying full pass on flash!)
          const passStrokes = cap.events.filter(
            (ev) => ev.kind === 'stroke' && (pass !== 'flash' || isFlashOverlayEvent(ev)),
          );
          expect(passStrokes.length, `${boss.clan}@22px(${pass}) must emit stroke ops`).toBeGreaterThan(0);
          const topStrokeEv = passStrokes.reduce((best, ev) => (ev.minY < best.minY ? ev : best));
          const conservativeMiterTopY =
            topStrokeEv.minY - topStrokeEv.lineWidth * 0.5 * (boss.clan === 'seal' ? sealMiterFactor : 1);
          expect(
            conservativeMiterTopY,
            `${boss.clan}@22px(${pass}) t=${t.toFixed(3)} conservative miter topY (${conservativeMiterTopY.toFixed(4)}) must be >= 1.0`,
          ).toBeGreaterThanOrEqual(1.0);
          expect(
            topStrokeEv.lineWidth,
            `${boss.clan}@22px(${pass}) crown stroke lineWidth must be tightened to 0.72px`,
          ).toBeCloseTo(0.72, 6);

          if (pass === 'undiscovered') {
            for (const color of cap.paintColors) {
              const rgb = parseColorRgbKey(color);
              expect(rgb).not.toBeNull();
              expect(
                ALLOWED_UNDISCOVERED_RGB.has(rgb!),
                `${boss.clan}@22px undiscovered leaked non-neutral color "${color}"`,
              ).toBe(true);
            }
          }
          if (pass === 'flash') {
            expect(
              isFlashOverlayEvent(topStrokeEv),
              `${boss.clan}@22px flash crown stroke must preserve warm ivory flash tint`,
            ).toBe(true);
          }
        }
      }
    }

    // Verify > 40px (96px) flash & undiscovered crown strokes remain 100% untouched
    const expectedRim96 = Math.max(1.5, 96 * 0.025);
    for (const clan of CLANS) {
      const { crownEvents: flash96 } = captureBossOnlyLayers(clan, 96, 'flash', 0);
      const flashStroke96 = flash96.find((ev) => ev.kind === 'stroke');
      expect(flashStroke96, `${clan}@96px flash crown stroke`).toBeDefined();
      expect(flashStroke96!.lineWidth).toBeCloseTo(Math.max(1.5, expectedRim96), 4);

      const { crownEvents: undisc96 } = captureBossOnlyLayers(clan, 96, 'undiscovered', 0);
      const undiscStroke96 = undisc96.find((ev) => ev.kind === 'stroke');
      expect(undiscStroke96, `${clan}@96px undiscovered crown stroke`).toBeDefined();
      expect(undiscStroke96!.lineWidth).toBeCloseTo(Math.max(1.4, expectedRim96 * 0.92), 4);
    }
  });

  it('[A6-3] deduplicates prewarmCreatureRenderer on exact size and length-prefixed speciesId so sub-0.5px variants ([127.8, 128.2]) incur 0 lazy gradient cache misses on live drawCreature', () => {
    disposeCreatureCaches();
    disposeEmblemCaches();

    const createGradTrackingCtx = () => {
      let linearGradCalls = 0;
      let radialGradCalls = 0;
      let saveDepth = 0;
      const noop = (): void => {};
      const ctx = {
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
        },
        translate: noop,
        scale: noop,
        rotate: noop,
        setLineDash: noop,
        clearRect: noop,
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
        fill: noop,
        stroke: noop,
        fillRect: noop,
        strokeRect: noop,
        drawImage: noop,
        createLinearGradient(): { addColorStop: () => void } {
          linearGradCalls += 1;
          return { addColorStop: noop };
        },
        createRadialGradient(): { addColorStop: () => void } {
          radialGradCalls += 1;
          return { addColorStop: noop };
        },
        getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      } as unknown as CanvasRenderingContext2D;

      return {
        ctx,
        getLinearGradCalls: () => linearGradCalls,
        getRadialGradCalls: () => radialGradCalls,
        getSaveDepth: () => saveDepth,
      };
    };

    try {
      const spec = {
        speciesId: 'corrode_ash',
        clan: 'corrode',
        element: 'metal',
        isBoss: true,
      } as const;

      // Confirm 127.8 and 128.2 share the legacy Math.round(s * 2) === 256 bucket & lodTier === 3
      expect(Math.round(127.8 * 2)).toBe(Math.round(128.2 * 2));

      const rec = createGradTrackingCtx();
      const warmed = prewarmCreatureRenderer([spec], [127.8, 128.2], rec.ctx);
      expect(rec.getSaveDepth()).toBe(0);

      const linearAfterPrewarm = rec.getLinearGradCalls();
      const radialAfterPrewarm = rec.getRadialGradCalls();
      expect(linearAfterPrewarm + radialAfterPrewarm).toBeGreaterThan(0);

      // Live draw at 128.2 must hit 100% prewarmed gradients (0 lazy linear & 0 lazy radial misses)
      drawCreature(rec.ctx, spec, 100, 100, 128.2, 0);
      const lazyLinear128_2 = rec.getLinearGradCalls() - linearAfterPrewarm;
      const lazyRadial128_2 = rec.getRadialGradCalls() - radialAfterPrewarm;
      expect(
        { warmed, lazyLinear128_2, lazyRadial128_2 },
        'prewarmCreatureRenderer([spec], [127.8, 128.2]) must warm both exact sizes (2) and incur 0 lazy linear/radial gradient misses on live drawCreature@128.2',
      ).toEqual({ warmed: 2, lazyLinear128_2: 0, lazyRadial128_2: 0 });

      // Live draw at 127.8 must also incur 0 lazy gradient creations
      drawCreature(rec.ctx, spec, 100, 100, 127.8, 0);
      expect(rec.getLinearGradCalls() - linearAfterPrewarm).toBe(0);
      expect(rec.getRadialGradCalls() - radialAfterPrewarm).toBe(0);
      expect(rec.getSaveDepth()).toBe(0);

      // Exact duplicate sizes must still deduplicate to 1
      const exactDedupRec = createGradTrackingCtx();
      expect(
        prewarmCreatureRenderer([spec], [64, 64], exactDedupRec.ctx),
        'exact duplicate sizes [64, 64] must deduplicate to 1',
      ).toBe(1);
      expect(exactDedupRec.getSaveDepth()).toBe(0);

      // Length-prefixed speciesId collision immunity with pipe '|' delimiters
      const pipeSpecA: CreatureRenderSpec = {
        speciesId: 'corrode_ash|seal|fire|1',
        clan: 'corrode',
        element: 'metal',
        isBoss: false,
      };
      const pipeSpecB: CreatureRenderSpec = {
        speciesId: 'corrode_ash',
        clan: 'seal',
        element: 'fire',
        isBoss: true,
      };
      const pipeSpecC: CreatureRenderSpec = {
        speciesId: 'a|corrode',
        clan: 'corrode',
        element: 'metal',
        isBoss: true,
      };
      const pipeSpecD: CreatureRenderSpec = {
        speciesId: 'a',
        clan: 'corrode',
        element: 'metal',
        isBoss: true,
      };
      const pipeRec = createGradTrackingCtx();
      expect(
        prewarmCreatureRenderer([pipeSpecA, pipeSpecB], [64], pipeRec.ctx),
        'distinct pipe-delimited speciesIds must never collide during prewarm dedup',
      ).toBe(2);
      expect(
        prewarmCreatureRenderer([pipeSpecC, pipeSpecD], [64], pipeRec.ctx),
        'pipe-containing speciesId prefix must never collide with shorter speciesId',
      ).toBe(2);
      expect(
        prewarmCreatureRenderer([pipeSpecA, { ...pipeSpecA }], [64], pipeRec.ctx),
        'identical pipe-delimited specs at same exact size must still deduplicate to 1',
      ).toBe(1);
      expect(pipeRec.getSaveDepth()).toBe(0);
    } finally {
      disposeEmblemCaches();
      disposeCreatureCaches();
    }
  });
});
