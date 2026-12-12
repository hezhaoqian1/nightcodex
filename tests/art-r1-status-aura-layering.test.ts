import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

interface CapturedSceneAuraCall {
  readonly layer: StatusAuraLayer | undefined;
  readonly hp: number | undefined;
  readonly maxHp: number;
  readonly shield: number;
  readonly paints: readonly RecordedPaint[];
}

let activeSceneAuraCapture: {
  readonly recorder: LayerRecorder;
  readonly calls: CapturedSceneAuraCall[];
  readonly order: string[];
} | null = null;

vi.mock('../src/render/statusAura', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/statusAura')>();
  return {
    ...actual,
    drawUnitStatusAuras: (ctx: CanvasRenderingContext2D, input: UnitStatusAuraInput) => {
      const cap = activeSceneAuraCapture;
      if (cap === null) {
        actual.drawUnitStatusAuras(ctx, input);
        return;
      }
      cap.order.push(`aura:${input.layer ?? 'all'}`);
      const startIdx = cap.recorder.paints.length;
      actual.drawUnitStatusAuras(ctx, input);
      cap.calls.push({
        layer: input.layer,
        hp: input.hp,
        maxHp: input.maxHp,
        shield: input.shield,
        paints: cap.recorder.paints.slice(startIdx),
      });
    },
  };
});

vi.mock('../src/render/creatures', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/creatures')>();
  return {
    ...actual,
    drawCreature: (...args: Parameters<typeof actual.drawCreature>) => {
      if (activeSceneAuraCapture !== null) {
        activeSceneAuraCapture.order.push(`creature:${args[1].speciesId}`);
      }
      actual.drawCreature(...args);
    },
  };
});

import { BATTLE_STAGE_SLOTS } from '../src/render/coords';
import { hexToRgb, PALETTE } from '../src/render/palette';
import {
  drawUnitStatusAuras,
  hasVisibleStatusAura,
  isLowHpCrisis,
  LOW_HP_CRISIS_THRESHOLD,
  type StatusAuraLayer,
  type UnitStatusAuraInput,
} from '../src/render/statusAura';
import { ExploreScene } from '../src/scenes/ExploreScene';
import type { StatusEffectView, UnitClanTelemetryView, UnitView } from '../src/ui/viewModel';

interface Point {
  readonly x: number;
  readonly y: number;
}

interface SubpathSegment {
  readonly a: Point;
  readonly b: Point;
}

interface RecordedPath {
  readonly points: readonly Point[];
  readonly segments: readonly SubpathSegment[];
  readonly arcs: ReadonlyArray<{
    readonly x: number;
    readonly y: number;
    readonly r: number;
    readonly start: number;
    readonly end: number;
  }>;
  readonly ellipses: ReadonlyArray<{
    readonly x: number;
    readonly y: number;
    readonly rx: number;
    readonly ry: number;
    readonly start: number;
    readonly end: number;
  }>;
  readonly closed: boolean;
}

interface RecordedPaint {
  readonly kind: 'fill' | 'stroke';
  readonly style: string;
  readonly lineWidth: number;
  readonly globalAlpha: number;
  readonly lineDash: readonly number[];
  readonly path: RecordedPath;
}

interface LayerRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opLog: string[];
  readonly paints: RecordedPaint[];
  readonly dashArraysPassed: number[][];
  readonly nonFiniteViolations: string[];
  readonly domainViolations: string[];
  readonly saveDepth: () => number;
  readonly saveCount: () => number;
  readonly restoreCount: () => number;
  readonly maxShadowBlur: () => number;
}

const ZERO_TELEMETRY: UnitClanTelemetryView = {
  corrodeStacks: 0,
  corrodeDefShred: 0,
  corrodeEotDamage: 0,
  sealStacks: 0,
  sealSlow: 0,
  echoStacks: 0,
  pendingEcho: 0,
  emberStacks: 0,
  emberBonusPct: 0,
};

const ALLOWED_PALETTE_RGBS = new Set<string>(
  Object.values(PALETTE).map((hex) => {
    const { r, g, b } = hexToRgb(hex);
    return `${r},${g},${b}`;
  }),
);

function matchesPaletteHex(style: string, hex: string): boolean {
  const { r, g, b } = hexToRgb(hex);
  const s = style.trim().toLowerCase();
  if (s === hex.toLowerCase()) {
    return true;
  }
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*[0-9.]+)?\s*\)$/i.exec(s);
  return m !== null && Number(m[1]) === r && Number(m[2]) === g && Number(m[3]) === b;
}

function isLockedPaletteColor(style: string): boolean {
  const s = style.trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) {
    const { r, g, b } = hexToRgb(s);
    return ALLOWED_PALETTE_RGBS.has(`${r},${g},${b}`);
  }
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*[0-9.]+)?\s*\)$/i.exec(s);
  return m !== null && ALLOWED_PALETTE_RGBS.has(`${m[1]},${m[2]},${m[3]}`);
}

function parseStyleAlpha(style: string): number {
  const m = /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)$/i.exec(style.trim());
  return m !== null ? Number(m[1]) : 1;
}

function effectivePaintAlpha(paint: RecordedPaint): number {
  return parseStyleAlpha(paint.style) * paint.globalAlpha;
}

function isPureWhiteOrBlack(style: string): boolean {
  const s = style.trim().toLowerCase().replace(/\s+/g, '');
  return (
    s === '#fff' ||
    s === '#ffffff' ||
    s === 'white' ||
    s === 'rgb(255,255,255)' ||
    s.startsWith('rgba(255,255,255,') ||
    s === '#000' ||
    s === '#000000' ||
    s === 'black' ||
    s === 'rgb(0,0,0)' ||
    s.startsWith('rgba(0,0,0,')
  );
}

function pointToSegmentDist(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function makeStatus(id: string, stacks = 1): StatusEffectView {
  return {
    id,
    shortLabel: id,
    stacks,
    duration: 2,
    tone: id === 'corrode' || id === 'seal' || id === 'echo' || id === 'ember' ? id : 'debuff',
  };
}

function makeInput(overrides: Partial<UnitStatusAuraInput> = {}): UnitStatusAuraInput {
  const size = overrides.size ?? 128;
  const x = overrides.x ?? 420;
  const y = overrides.y ?? 320;
  return {
    x,
    y,
    plinthX: overrides.plinthX ?? x,
    plinthY: overrides.plinthY ?? y + size * 0.37,
    size,
    isFront: overrides.isFront ?? true,
    shield: overrides.shield ?? 0,
    hp: overrides.hp,
    maxHp: overrides.maxHp ?? 100,
    weakness: overrides.weakness ?? 0,
    statuses: overrides.statuses,
    clanTelemetry: overrides.clanTelemetry,
    animTimeSec: overrides.animTimeSec ?? 0.5,
    reducedMotion: overrides.reducedMotion ?? false,
    reducedStimulus: overrides.reducedStimulus,
    layer: overrides.layer,
  };
}

function createLayerRecorder(options?: {
  readonly omitEllipse?: boolean;
  readonly omitSetLineDash?: boolean;
  readonly throwOnSetLineDash?: boolean;
  readonly omitQuadraticCurveTo?: boolean;
  readonly allowSceneOps?: boolean;
  readonly initialGlobalAlpha?: number;
}): LayerRecorder {
  const opLog: string[] = [];
  const paints: RecordedPaint[] = [];
  const dashArraysPassed: number[][] = [];
  const nonFiniteViolations: string[] = [];
  const domainViolations: string[] = [];

  let saves = 0;
  let restores = 0;
  let depth = 0;
  let shadowBlur = 0;
  let maxShadow = 0;

  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let miterLimit = 10;
  let globalAlpha = options?.initialGlobalAlpha ?? 1;
  let lineDash: number[] = [];
  let lineDashOffset = 0;

  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
    miterLimit: number;
    globalAlpha: number;
    lineDash: number[];
    lineDashOffset: number;
  }> = [];

  let points: Point[] = [];
  let segments: SubpathSegment[] = [];
  let arcs: Array<{ x: number; y: number; r: number; start: number; end: number }> = [];
  let ellipses: Array<{ x: number; y: number; rx: number; ry: number; start: number; end: number }> = [];
  let closed = false;
  let cursor: Point | null = null;
  let subpathStart: Point | null = null;

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteViolations.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const fmt = (n: number): string => (Number.isFinite(n) ? n.toFixed(4) : String(n));

  const ctxObj: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = typeof v === 'string' ? v : '<grad>';
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = typeof v === 'string' ? v : '<grad>';
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      if (v <= 0) domainViolations.push(`lineWidth<=0:${v}`);
      lineWidth = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: string) {
      lineCap = v;
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: string) {
      lineJoin = v;
    },
    get miterLimit() {
      return miterLimit;
    },
    set miterLimit(v: number) {
      checkFinite('miterLimit', [v]);
      miterLimit = v;
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      if (v < 0 || v > 1) domainViolations.push(`globalAlpha:${v}`);
      globalAlpha = v;
    },
    get lineDashOffset() {
      return lineDashOffset;
    },
    set lineDashOffset(v: number) {
      checkFinite('lineDashOffset', [v]);
      lineDashOffset = v;
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      if (v > maxShadow) maxShadow = v;
    },
    save() {
      saves += 1;
      depth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        globalAlpha,
        lineDash: lineDash.slice(),
        lineDashOffset,
      });
      opLog.push('save');
    },
    restore() {
      restores += 1;
      depth -= 1;
      const prev = stack.pop();
      if (prev) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        miterLimit = prev.miterLimit;
        globalAlpha = prev.globalAlpha;
        lineDash = prev.lineDash;
        lineDashOffset = prev.lineDashOffset;
      }
      opLog.push('restore');
    },
    beginPath() {
      points = [];
      segments = [];
      arcs = [];
      ellipses = [];
      closed = false;
      cursor = null;
      subpathStart = null;
      opLog.push('beginPath');
    },
    closePath() {
      closed = true;
      if (cursor !== null && subpathStart !== null) {
        segments.push({ a: cursor, b: subpathStart });
        cursor = subpathStart;
      }
      opLog.push('closePath');
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      const pt = { x, y };
      points.push(pt);
      cursor = pt;
      subpathStart = pt;
      opLog.push(`moveTo(${fmt(x)},${fmt(y)})`);
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      const pt = { x, y };
      points.push(pt);
      if (cursor !== null) {
        segments.push({ a: cursor, b: pt });
      }
      cursor = pt;
      opLog.push(`lineTo(${fmt(x)},${fmt(y)})`);
    },
    arc(x: number, y: number, r: number, start: number, end: number) {
      checkFinite('arc', [x, y, r, start, end]);
      if (r < 0) domainViolations.push(`arc-r:${r}`);
      arcs.push({ x, y, r, start, end });
      opLog.push(`arc(${fmt(x)},${fmt(y)},${fmt(r)},${fmt(start)},${fmt(end)})`);
    },
    fill() {
      paints.push({
        kind: 'fill',
        style: fillStyle,
        lineWidth,
        globalAlpha,
        lineDash: lineDash.slice(),
        path: {
          points: points.slice(),
          segments: segments.slice(),
          arcs: arcs.slice(),
          ellipses: ellipses.slice(),
          closed,
        },
      });
      opLog.push(`fill(${fillStyle},a=${fmt(globalAlpha)})`);
    },
    stroke() {
      paints.push({
        kind: 'stroke',
        style: strokeStyle,
        lineWidth,
        globalAlpha,
        lineDash: lineDash.slice(),
        path: {
          points: points.slice(),
          segments: segments.slice(),
          arcs: arcs.slice(),
          ellipses: ellipses.slice(),
          closed,
        },
      });
      opLog.push(
        `stroke(${strokeStyle},lw=${fmt(lineWidth)},a=${fmt(globalAlpha)},dash=${lineDash.join(':')})`,
      );
    },
  };

  if (!options?.omitEllipse) {
    ctxObj.ellipse = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      start: number,
      end: number,
    ) => {
      checkFinite('ellipse', [x, y, rx, ry, rot, start, end]);
      if (rx < 0 || ry < 0) domainViolations.push(`ellipse-r:${rx},${ry}`);
      ellipses.push({ x, y, rx, ry, start, end });
      opLog.push(`ellipse(${fmt(x)},${fmt(y)},${fmt(rx)},${fmt(ry)},${fmt(start)},${fmt(end)})`);
    };
  }

  if (options?.throwOnSetLineDash) {
    ctxObj.setLineDash = () => {
      throw new Error('setLineDash unsupported');
    };
  } else if (!options?.omitSetLineDash) {
    ctxObj.setLineDash = (segs: number[]) => {
      checkFinite('setLineDash', segs);
      dashArraysPassed.push(segs);
      lineDash = segs.slice();
      opLog.push(`setLineDash(${segs.join(',')})`);
    };
    ctxObj.getLineDash = () => lineDash.slice();
  }

  if (!options?.omitQuadraticCurveTo) {
    ctxObj.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      const pt = { x, y };
      if (cursor !== null) {
        segments.push({ a: cursor, b: pt });
      }
      cursor = pt;
      opLog.push(`quadTo(${fmt(cpx)},${fmt(cpy)},${fmt(x)},${fmt(y)})`);
    };
  }

  if (options?.allowSceneOps) {
    const mockGrad = () => ({ addColorStop: () => {} });
    ctxObj.translate = (x: number, y: number) => checkFinite('translate', [x, y]);
    ctxObj.scale = (x: number, y: number) => checkFinite('scale', [x, y]);
    ctxObj.rotate = (a: number) => checkFinite('rotate', [a]);
    ctxObj.arcTo = (x1: number, y1: number, x2: number, y2: number, r: number) =>
      checkFinite('arcTo', [x1, y1, x2, y2, r]);
    ctxObj.bezierCurveTo = (cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) =>
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
    ctxObj.fillRect = (x: number, y: number, w: number, h: number) => checkFinite('fillRect', [x, y, w, h]);
    ctxObj.strokeRect = (x: number, y: number, w: number, h: number) => checkFinite('strokeRect', [x, y, w, h]);
    ctxObj.rect = (x: number, y: number, w: number, h: number) => checkFinite('rect', [x, y, w, h]);
    ctxObj.clip = () => {};
    ctxObj.createLinearGradient = (x0: number, y0: number, x1: number, y1: number) => {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      return mockGrad();
    };
    ctxObj.createRadialGradient = (
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ) => {
      checkFinite('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      return mockGrad();
    };
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    opLog,
    paints,
    dashArraysPassed,
    nonFiniteViolations,
    domainViolations,
    saveDepth: () => depth,
    saveCount: () => saves,
    restoreCount: () => restores,
    maxShadowBlur: () => maxShadow,
  };
}

function assertCleanRecorder(rec: LayerRecorder, label: string): void {
  expect(rec.saveDepth(), `${label}: saveDepth`).toBe(0);
  expect(rec.saveCount(), `${label}: balanced saves`).toBe(rec.restoreCount());
  expect(rec.maxShadowBlur(), `${label}: zero shadowBlur`).toBe(0);
  expect(rec.nonFiniteViolations, `${label}: non-finite`).toEqual([]);
  expect(rec.domainViolations, `${label}: domain violations`).toEqual([]);
  for (const p of rec.paints) {
    expect(isPureWhiteOrBlack(p.style), `${label}: forbidden pure hex ${p.style}`).toBe(false);
    expect(isLockedPaletteColor(p.style), `${label}: non-PALETTE style ${p.style}`).toBe(true);
  }
}

describe('Art R1 Top 1: Shield Foreground/Background Layering Split & Low-HP Crisis Aura', () => {
  describe('1. Shield underlay vs overlay vs all separation', () => {
    it('moves full hexagonal crystal fill & outer backing frame into underlay and keeps overlay strictly outside the 0.75 * r creature face core', () => {
      for (const { label, size, isFront, dense } of [
        { label: 'front-solo', size: 128, isFront: true, dense: false },
        { label: 'back-solo', size: 86, isFront: false, dense: false },
        { label: 'front-dense', size: 128, isFront: true, dense: true },
        { label: 'back-dense', size: 86, isFront: false, dense: true },
      ] as const) {
        const extraStatuses = dense
          ? [makeStatus('weakness', 2), makeStatus('vulnerable', 2)]
          : undefined;

        for (const animTimeSec of [0, 0.7, 1.45, 2.2]) {
          const base = makeInput({
            size,
            isFront,
            shield: 60,
            maxHp: 100,
            statuses: extraStatuses,
            animTimeSec,
            reducedMotion: false,
          });
          const r = size * 0.46;
          const faceCoreR = 0.75 * r;
          const center: Point = { x: base.x, y: base.y };

          const underlayRec = createLayerRecorder();
          const overlayRec = createLayerRecorder();
          const allRec = createLayerRecorder();

          drawUnitStatusAuras(underlayRec.ctx, { ...base, layer: 'underlay' });
          drawUnitStatusAuras(overlayRec.ctx, { ...base, layer: 'overlay' });
          drawUnitStatusAuras(allRec.ctx, { ...base, layer: 'all' });

          assertCleanRecorder(underlayRec, `${label}-underlay-t=${animTimeSec}`);
          assertCleanRecorder(overlayRec, `${label}-overlay-t=${animTimeSec}`);
          assertCleanRecorder(allRec, `${label}-all-t=${animTimeSec}`);

          // Underlay MUST provide the translucent elWater hexagonal backing fill + outer hex frame
          const underlayHexFill = underlayRec.paints.find(
            (p) =>
              p.kind === 'fill' &&
              p.path.closed &&
              p.path.points.length === 6 &&
              matchesPaletteHex(p.style, PALETTE.elWater),
          );
          expect(underlayHexFill, `${label}: underlay elWater hex fill`).toBeDefined();

          const underlayOuterRim = underlayRec.paints.find(
            (p) =>
              p.kind === 'stroke' &&
              p.path.closed &&
              p.path.points.length === 6 &&
              p.lineDash.length === 0 &&
              matchesPaletteHex(p.style, PALETTE.elWater),
          );
          expect(underlayOuterRim, `${label}: underlay outer solid hex frame`).toBeDefined();

          // Overlay MUST have ZERO full-face closed polygon fills and ZERO closed 6-vertex perimeter cages
          const overlayShieldPaints = overlayRec.paints.filter(
            (p) =>
              matchesPaletteHex(p.style, PALETTE.elWater) ||
              matchesPaletteHex(p.style, PALETTE.jadeBright),
          );
          expect(overlayShieldPaints.length, `${label}: overlay specular highlights`).toBeGreaterThan(0);

          const overlayClosedHexes = overlayRec.paints.filter(
            (p) => p.path.closed && p.path.points.length === 6,
          );
          expect(overlayClosedHexes, `${label}: zero closed 6-vertex hex in overlay`).toHaveLength(0);

          // Every vertex and every segment of EVERY shield overlay paint stays strictly outside 0.75 * r face core
          for (const p of overlayShieldPaints) {
            for (const pt of p.path.points) {
              const dist = Math.hypot(pt.x - center.x, pt.y - center.y);
              expect(
                dist,
                `${label} t=${animTimeSec}: shield overlay vertex intruded inside 0.75*r (${dist.toFixed(2)} <= ${faceCoreR.toFixed(2)})`,
              ).toBeGreaterThan(faceCoreR);
            }
            for (const seg of p.path.segments) {
              const segDist = pointToSegmentDist(center, seg.a, seg.b);
              expect(
                segDist,
                `${label} t=${animTimeSec}: shield overlay segment crossed inside 0.75*r (${segDist.toFixed(2)} <= ${faceCoreR.toFixed(2)})`,
              ).toBeGreaterThan(faceCoreR);
            }
          }

          // Underlay + Overlay paints combine identically into layer='all' (deep paint parity, underlay before overlay)
          expect([...underlayRec.paints, ...overlayRec.paints]).toEqual(allRec.paints);
        }
      }
    });

    it('renders underlay backing followed by overlay specular bevels + 135° CVD ticks when layer="all" or omitted', () => {
      const allRec = createLayerRecorder();
      const defaultRec = createLayerRecorder();
      const base = makeInput({ shield: 80, maxHp: 100, reducedMotion: true });

      drawUnitStatusAuras(allRec.ctx, { ...base, layer: 'all' });
      drawUnitStatusAuras(defaultRec.ctx, { ...base, layer: undefined });

      assertCleanRecorder(allRec, 'shield-all');
      assertCleanRecorder(defaultRec, 'shield-default');
      expect(defaultRec.opLog).toEqual(allRec.opLog);

      const hexFillIdx = allRec.paints.findIndex(
        (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 6,
      );
      const hatches = allRec.paints
        .map((p, idx) => ({ p, idx }))
        .filter(({ p }) => {
          if (p.kind !== 'stroke' || p.path.closed || p.path.points.length !== 2) return false;
          const dx = p.path.points[1]!.x - p.path.points[0]!.x;
          const dy = p.path.points[1]!.y - p.path.points[0]!.y;
          return dx > 1 && dy < -1 && Math.abs(dx + dy) < 1e-3;
        });

      expect(hexFillIdx).toBe(0);
      expect(hatches).toHaveLength(4);
      for (const h of hatches) {
        expect(h.idx).toBeGreaterThan(hexFillIdx);
      }
    });

    it('expands drawEchoAura base radius to 1.06 * r so resonance arcs frame creature outlines cleanly', () => {
      const rec = createLayerRecorder();
      const input = makeInput({
        size: 128,
        isFront: true,
        clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 2, pendingEcho: 10 },
        reducedMotion: true,
      });
      drawUnitStatusAuras(rec.ctx, input);
      assertCleanRecorder(rec, 'echo-expanded-radius');

      const r = input.size * 0.46;
      const echoArcs = rec.paints.filter(
        (p) => p.kind === 'stroke' && p.path.arcs.length === 1 && matchesPaletteHex(p.style, PALETTE.clanEcho),
      );
      expect(echoArcs.length).toBeGreaterThanOrEqual(2);
      const primaryArcR = echoArcs[0]!.path.arcs[0]!.r;
      expect(primaryArcR).toBeCloseTo(r * 1.06, 2);
      expect(primaryArcR).toBeGreaterThan(r);
    });
  });

  describe('2. isLowHpCrisis pure boundary predicate & hasVisibleStatusAura gating', () => {
    it('evaluates exact 0 < hp / maxHp <= 0.30 boundary values safely', () => {
      expect(LOW_HP_CRISIS_THRESHOLD).toBe(0.3);

      // True crisis cases
      expect(isLowHpCrisis(19, 78)).toBe(true);
      expect(isLowHpCrisis(12, 51)).toBe(true);
      expect(isLowHpCrisis(30, 100)).toBe(true);
      expect(isLowHpCrisis(1, 100)).toBe(true);
      expect(isLowHpCrisis(3, 10)).toBe(true);
      expect(isLowHpCrisis(15, 50)).toBe(true);

      // False healthy / dead / degenerate cases
      expect(isLowHpCrisis(31, 100)).toBe(false);
      expect(isLowHpCrisis(30.01, 100)).toBe(false);
      expect(isLowHpCrisis(100, 100)).toBe(false);
      expect(isLowHpCrisis(0, 100)).toBe(false);
      expect(isLowHpCrisis(-5, 100)).toBe(false);
      expect(isLowHpCrisis(undefined, 100)).toBe(false);
      expect(isLowHpCrisis(10, undefined)).toBe(false);
      expect(isLowHpCrisis(undefined, undefined)).toBe(false);
      expect(isLowHpCrisis(Number.NaN, 100)).toBe(false);
      expect(isLowHpCrisis(10, Number.NaN)).toBe(false);
      expect(isLowHpCrisis(10, 0)).toBe(false);
      expect(isLowHpCrisis(10, -50)).toBe(false);
      expect(isLowHpCrisis(10, Number.POSITIVE_INFINITY)).toBe(false);
      expect(isLowHpCrisis(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)).toBe(false);
      expect(isLowHpCrisis(Number.NEGATIVE_INFINITY, 100)).toBe(false);
    });

    it('gates hasVisibleStatusAura true for low-HP crisis even when shield === 0 and statuses are empty', () => {
      expect(hasVisibleStatusAura({ shield: 0, weakness: 0, hp: 19, maxHp: 78, statuses: [] })).toBe(true);
      expect(hasVisibleStatusAura({ shield: 0, weakness: 0, hp: 30, maxHp: 100 })).toBe(true);

      // Healthy, defeated, or omitted hp remains false
      expect(hasVisibleStatusAura({ shield: 0, weakness: 0, hp: 31, maxHp: 100, statuses: [] })).toBe(false);
      expect(hasVisibleStatusAura({ shield: 0, weakness: 0, hp: 0, maxHp: 100, statuses: [] })).toBe(false);
      expect(hasVisibleStatusAura({ shield: 0, weakness: 0, maxHp: 100, statuses: [] })).toBe(false);

      // Healthy / defeated / omitted-hp clean units also early-exit drawUnitStatusAuras with 0 paints & 0 saves
      for (const hp of [31, 100, 0, -5, undefined] as const) {
        const rec = createLayerRecorder();
        drawUnitStatusAuras(
          rec.ctx,
          makeInput({ hp, maxHp: 100, shield: 0, weakness: 0, statuses: [], clanTelemetry: ZERO_TELEMETRY }),
        );
        expect(rec.paints, `hp=${String(hp)} should emit 0 paints`).toHaveLength(0);
        expect(rec.saveCount(), `hp=${String(hp)} should emit 0 saves`).toBe(0);
      }
    });
  });

  describe('3. Low-HP Crisis Aura rendering, plinth bounds, shoulder clearance & calm determinism', () => {
    it('renders in underlay, overlay, and all even with shield=0 and statuses=[] while keeping shoulders outside 0.75*r (including negative inward breath peak t=2.14) and plinth clear of back-row mini-plates', () => {
      // Confirm animTimeSec=2.14 hits the negative inward breath peak (sin(2.14 * 2.2) ≈ -1 -> drift ≈ -0.018 * r)
      expect(Math.sin(2.14 * 2.2)).toBeLessThan(-0.999);

      for (const { label, size, isFront, y } of [
        { label: 'front-128', size: 128, isFront: true, y: 320 },
        { label: 'back-84', size: 84, isFront: false, y: 334 },
        { label: 'back-86', size: 86, isFront: false, y: 334 },
      ] as const) {
        for (const animTimeSec of [0.4, 2.14] as const) {
          const base = makeInput({
            x: 640,
            y,
            plinthX: 640,
            plinthY: y + size * 0.37,
            size,
            isFront,
            shield: 0,
            weakness: 0,
            statuses: [],
            clanTelemetry: ZERO_TELEMETRY,
            hp: 19,
            maxHp: 78,
            animTimeSec,
            reducedMotion: false,
          });
          const r = size * 0.46;
          const faceCoreR = 0.75 * r;
          const center: Point = { x: base.x, y: base.y };

          const layers: readonly StatusAuraLayer[] = ['underlay', 'overlay', 'all'];
          const recs: Record<StatusAuraLayer, LayerRecorder> = {
            underlay: createLayerRecorder(),
            overlay: createLayerRecorder(),
            all: createLayerRecorder(),
          };
          for (const layer of layers) {
            drawUnitStatusAuras(recs[layer].ctx, { ...base, layer });
            assertCleanRecorder(recs[layer], `crisis-${label}-t=${animTimeSec}-${layer}`);
          }

          // Underlay: broken plinth ring in dangerCoral backed by wider inkDeep stroke
          const underCoral = recs.underlay.paints.filter(
            (p) => p.kind === 'stroke' && matchesPaletteHex(p.style, PALETTE.dangerCoral),
          );
          const underInk = recs.underlay.paints.filter(
            (p) => p.kind === 'stroke' && matchesPaletteHex(p.style, PALETTE.inkDeep),
          );
          expect(underCoral).toHaveLength(2);
          expect(underInk).toHaveLength(2);
          expect(underInk[0]!.lineWidth).toBeGreaterThan(underCoral[0]!.lineWidth);
          for (const p of recs.underlay.paints) {
            expect(p.path.ellipses).toHaveLength(1);
            expect(p.lineDash.length).toBeGreaterThan(0);
            const e = p.path.ellipses[0]!;
            expect(e.x).toBeCloseTo(base.plinthX, 1);
            expect(e.y).toBeCloseTo(base.plinthY, 1);
            // Tight vertical footprint: back-row stays strictly above mini-plate pillY=384 (>= 4.5px margin)
            if (!isFront) {
              const bottomEdge = e.y + e.ry + p.lineWidth * 0.5;
              expect(bottomEdge, `${label} t=${animTimeSec} crisis ring must clear back-row mini-plate`).toBeLessThanOrEqual(
                379.5,
              );
            }
          }

          // Overlay: 2 crisp mirrored shoulder fracture/warning chevron ticks strictly outside 0.75 * r
          const overCoral = recs.overlay.paints.filter(
            (p) => p.kind === 'stroke' && matchesPaletteHex(p.style, PALETTE.dangerCoral),
          );
          const overInk = recs.overlay.paints.filter(
            (p) => p.kind === 'stroke' && matchesPaletteHex(p.style, PALETTE.inkDeep),
          );
          expect(overCoral).toHaveLength(2);
          expect(overInk).toHaveLength(2);
          expect(overInk[0]!.lineWidth).toBeGreaterThan(overCoral[0]!.lineWidth);

          // One chevron on upper-left shoulder (x < cx, y < cy), one on upper-right shoulder (x > cx, y < cy)
          const leftShoulder = overCoral.filter((p) => p.path.points.every((pt) => pt.x < center.x && pt.y < center.y));
          const rightShoulder = overCoral.filter((p) => p.path.points.every((pt) => pt.x > center.x && pt.y < center.y));
          expect(leftShoulder).toHaveLength(1);
          expect(rightShoulder).toHaveLength(1);

          for (const p of recs.overlay.paints) {
            expect(p.path.points).toHaveLength(3);
            for (const pt of p.path.points) {
              expect(Math.hypot(pt.x - center.x, pt.y - center.y)).toBeGreaterThan(faceCoreR);
              if (!isFront) {
                expect(pt.y).toBeGreaterThanOrEqual(y - 35);
              }
            }
            for (const seg of p.path.segments) {
              expect(pointToSegmentDist(center, seg.a, seg.b)).toBeGreaterThan(faceCoreR);
            }
          }

          expect([...recs.underlay.paints, ...recs.overlay.paints]).toEqual(recs.all.paints);
        }
      }
    });

    it('caps Low-HP Crisis Aura alphas <= 0.80 on both inkDeep backing and dangerCoral strokes under calmDense (reducedMotion & reducedStimulus) while keeping solo calm bright', () => {
      for (const mode of [
        { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
        { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
      ] as const) {
        const denseBase = makeInput({
          hp: 15,
          maxHp: 100,
          shield: 40,
          weakness: 2,
          statuses: [makeStatus('vulnerable', 2)],
          animTimeSec: 0.5,
          reducedMotion: mode.reducedMotion,
          reducedStimulus: mode.reducedStimulus,
        });

        const underRec = createLayerRecorder();
        const overRec = createLayerRecorder();
        drawUnitStatusAuras(underRec.ctx, { ...denseBase, layer: 'underlay' });
        drawUnitStatusAuras(overRec.ctx, { ...denseBase, layer: 'overlay' });
        assertCleanRecorder(underRec, `crisis-calmDense-underlay-${mode.label}`);
        assertCleanRecorder(overRec, `crisis-calmDense-overlay-${mode.label}`);

        // Underlay: crisis dashed plinth ellipses (2 inkDeep + 2 dangerCoral) all <= 0.80
        const crisisUnderPaints = underRec.paints.filter(
          (p) =>
            p.kind === 'stroke' &&
            p.path.ellipses.length === 1 &&
            p.lineDash.length > 0 &&
            (matchesPaletteHex(p.style, PALETTE.inkDeep) || matchesPaletteHex(p.style, PALETTE.dangerCoral)),
        );
        expect(crisisUnderPaints, `${mode.label}: 4 crisis underlay strokes`).toHaveLength(4);
        for (const p of crisisUnderPaints) {
          expect(effectivePaintAlpha(p), `${mode.label} underlay crisis (${p.style}) <= 0.80`).toBeLessThanOrEqual(
            0.8 + 1e-6,
          );
          expect(effectivePaintAlpha(p)).toBeGreaterThanOrEqual(0.7);
        }

        // Overlay: 2 inkDeep backing chevrons + 2 dangerCoral chevrons (3-point open shoulder strokes) all <= 0.80
        const crisisChevrons = overRec.paints.filter(
          (p) => p.kind === 'stroke' && !p.path.closed && p.path.points.length === 3,
        );
        const inkChevrons = crisisChevrons.filter((p) => matchesPaletteHex(p.style, PALETTE.inkDeep));
        const coralChevrons = crisisChevrons.filter((p) => matchesPaletteHex(p.style, PALETTE.dangerCoral));
        expect(inkChevrons, `${mode.label}: 2 inkDeep crisis chevrons`).toHaveLength(2);
        expect(coralChevrons, `${mode.label}: 2 dangerCoral crisis chevrons`).toHaveLength(2);
        for (const p of [...inkChevrons, ...coralChevrons]) {
          expect(effectivePaintAlpha(p), `${mode.label} overlay chevron (${p.style}) <= 0.80`).toBeLessThanOrEqual(
            0.8 + 1e-6,
          );
          expect(effectivePaintAlpha(p)).toBeGreaterThanOrEqual(0.7);
        }
      }

      // Solo calm crisis (dense=false) keeps bright high-contrast chevron backing (0.88) & coral (0.92)
      const soloCalm = createLayerRecorder();
      drawUnitStatusAuras(
        soloCalm.ctx,
        makeInput({
          hp: 15,
          maxHp: 100,
          shield: 0,
          weakness: 0,
          statuses: [],
          reducedMotion: true,
          layer: 'overlay',
        }),
      );
      assertCleanRecorder(soloCalm, 'crisis-solo-calm-overlay');
      const soloInk = soloCalm.paints.filter((p) => matchesPaletteHex(p.style, PALETTE.inkDeep));
      const soloCoral = soloCalm.paints.filter((p) => matchesPaletteHex(p.style, PALETTE.dangerCoral));
      expect(soloInk).toHaveLength(2);
      expect(soloCoral).toHaveLength(2);
      expect(effectivePaintAlpha(soloInk[0]!)).toBeGreaterThan(0.85);
      expect(effectivePaintAlpha(soloCoral[0]!)).toBeGreaterThan(0.88);
    });

    it('stays 100% static and deterministic under reducedMotion and reducedStimulus, and breathes gently via globalAlpha without animated withAlpha strings in normal mode', () => {
      for (const mode of [
        { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
        { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
      ] as const) {
        let baseline: string[] | null = null;
        for (const t of [0, 0.25, 1.13, 4.7, 15.9]) {
          const rec = createLayerRecorder();
          drawUnitStatusAuras(
            rec.ctx,
            makeInput({
              hp: 12,
              maxHp: 51,
              animTimeSec: t,
              reducedMotion: mode.reducedMotion,
              reducedStimulus: mode.reducedStimulus,
            }),
          );
          assertCleanRecorder(rec, `${mode.label}-t=${t}`);
          expect(rec.paints.length).toBe(8);
          if (baseline === null) {
            baseline = rec.opLog;
          } else {
            expect(rec.opLog, `${mode.label} drift at t=${t}`).toEqual(baseline);
          }
        }
      }

      // Normal mode: style strings remain fixed pre-quantized constants across frames while globalAlpha breathes gently
      const recA = createLayerRecorder({ initialGlobalAlpha: 0.65 });
      const recB = createLayerRecorder({ initialGlobalAlpha: 0.65 });
      drawUnitStatusAuras(
        recA.ctx,
        makeInput({ hp: 12, maxHp: 51, animTimeSec: 0, reducedMotion: false, reducedStimulus: false }),
      );
      drawUnitStatusAuras(
        recB.ctx,
        makeInput({ hp: 12, maxHp: 51, animTimeSec: 0.72, reducedMotion: false, reducedStimulus: false }),
      );
      assertCleanRecorder(recA, 'crisis-normal-A');
      assertCleanRecorder(recB, 'crisis-normal-B');

      // Exact same fixed style strings across frames -> zero animated float strings in withAlpha()
      expect(recA.paints.map((p) => p.style)).toEqual(recB.paints.map((p) => p.style));
      // Gentle breath modulates globalAlpha smoothly without flashing to 0
      expect(recA.paints[0]!.globalAlpha).not.toBeCloseTo(recB.paints[0]!.globalAlpha, 3);
      for (const p of [...recA.paints, ...recB.paints]) {
        expect(p.globalAlpha).toBeGreaterThanOrEqual(0.45);
      }
      // Caller globalAlpha restored cleanly
      expect(recA.ctx.globalAlpha).toBeCloseTo(0.65, 6);
      expect(recB.ctx.globalAlpha).toBeCloseTo(0.65, 6);
    });

    it('composes low-HP crisis + shield cleanly across underlay & overlay with zero intrusion inside 0.75 * r face core', () => {
      const base = makeInput({
        shield: 45,
        hp: 19,
        maxHp: 78,
        size: 128,
        isFront: true,
        animTimeSec: 0.6,
        reducedMotion: false,
      });
      const r = base.size * 0.46;
      const faceCoreR = 0.75 * r;
      const center: Point = { x: base.x, y: base.y };

      const underRec = createLayerRecorder();
      const overRec = createLayerRecorder();
      const allRec = createLayerRecorder();
      drawUnitStatusAuras(underRec.ctx, { ...base, layer: 'underlay' });
      drawUnitStatusAuras(overRec.ctx, { ...base, layer: 'overlay' });
      drawUnitStatusAuras(allRec.ctx, { ...base, layer: 'all' });

      assertCleanRecorder(underRec, 'crisis-shield-underlay');
      assertCleanRecorder(overRec, 'crisis-shield-overlay');
      assertCleanRecorder(allRec, 'crisis-shield-all');

      // Underlay has BOTH crisis plinth broken ring AND shield hex backing
      expect(
        underRec.paints.some((p) => p.path.ellipses.length === 1 && matchesPaletteHex(p.style, PALETTE.dangerCoral)),
      ).toBe(true);
      expect(
        underRec.paints.some(
          (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 6 && matchesPaletteHex(p.style, PALETTE.elWater),
        ),
      ).toBe(true);

      // Every vertex and segment in combined overlay stays strictly outside 0.75 * r face core
      expect(overRec.paints.some((p) => matchesPaletteHex(p.style, PALETTE.dangerCoral))).toBe(true);
      expect(overRec.paints.some((p) => matchesPaletteHex(p.style, PALETTE.jadeBright))).toBe(true);
      for (const p of overRec.paints) {
        for (const pt of p.path.points) {
          expect(Math.hypot(pt.x - center.x, pt.y - center.y)).toBeGreaterThan(faceCoreR);
        }
        for (const seg of p.path.segments) {
          expect(pointToSegmentDist(center, seg.a, seg.b)).toBeGreaterThan(faceCoreR);
        }
      }
      expect([...underRec.paints, ...overRec.paints]).toEqual(allRec.paints);
    });
  });

  describe('4. Minimal Canvas2D mocks, redlines, and zero WITH_ALPHA_CACHE / dash allocation churn', () => {
    it('renders shield + low-HP crisis safely on minimal mocks missing setLineDash, ellipse, and quadraticCurveTo with saveDepth === 0 and maxShadowBlur === 0', () => {
      const minimal = createLayerRecorder({
        omitSetLineDash: true,
        omitEllipse: true,
        omitQuadraticCurveTo: true,
      });
      expect(() =>
        drawUnitStatusAuras(
          minimal.ctx,
          makeInput({
            shield: 36,
            hp: 15,
            maxHp: 100,
            weakness: 2,
            clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 2, emberStacks: 2, echoStacks: 2, pendingEcho: 6 },
            animTimeSec: 1.2,
          }),
        ),
      ).not.toThrow();

      assertCleanRecorder(minimal, 'minimal-mock-shield-crisis');
      expect(minimal.paints.length).toBeGreaterThan(20);
    });

    it('degrades cleanly without throwing or leaking ctx.save() when ctx.setLineDash throws', () => {
      for (const layer of ['all', 'underlay', 'overlay'] as const) {
        const throwingDashRec = createLayerRecorder({ throwOnSetLineDash: true });
        expect(() =>
          drawUnitStatusAuras(
            throwingDashRec.ctx,
            makeInput({
              shield: 36,
              hp: 15,
              maxHp: 100,
              weakness: 3,
              clanTelemetry: {
                ...ZERO_TELEMETRY,
                corrodeStacks: 2,
                sealStacks: 2,
                sealSlow: 2,
                emberStacks: 2,
              },
              animTimeSec: 0.75,
              layer,
            }),
          ),
        ).not.toThrow();

        assertCleanRecorder(throwingDashRec, `throwing-setLineDash-${layer}`);
        expect(throwingDashRec.saveDepth()).toBe(0);
        expect(throwingDashRec.paints.length).toBeGreaterThan(0);
      }
    });

    it('reuses frozen module-level dash arrays and keeps zero forbidden patterns or non-PALETTE colors across 120 animated frames', () => {
      let firstDashRefs: number[][] | null = null;
      const seenStyles = new Set<string>();

      for (let frame = 0; frame < 120; frame += 1) {
        const rec = createLayerRecorder();
        drawUnitStatusAuras(
          rec.ctx,
          makeInput({
            shield: 35,
            hp: 18,
            maxHp: 100,
            animTimeSec: frame * 0.05,
            reducedMotion: false,
          }),
        );
        assertCleanRecorder(rec, `frame-${frame}`);
        for (const p of rec.paints) {
          seenStyles.add(p.style);
        }
        if (firstDashRefs === null) {
          firstDashRefs = rec.dashArraysPassed;
          expect(firstDashRefs.length).toBeGreaterThan(0);
          for (const arr of firstDashRefs) {
            expect(Object.isFrozen(arr)).toBe(true);
          }
        } else {
          expect(rec.dashArraysPassed.length).toBe(firstDashRefs.length);
          for (let i = 0; i < firstDashRefs.length; i += 1) {
            expect(rec.dashArraysPassed[i]).toBe(firstDashRefs[i]);
          }
        }
      }

      // Crisis styles never vary by animated frame; every emitted style is a Tier-1 PALETTE RGB token
      for (const s of seenStyles) {
        expect(isLockedPaletteColor(s)).toBe(true);
      }

      const src = readFileSync(resolve(process.cwd(), 'src/render/statusAura.ts'), 'utf8');
      expect(src).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
      expect(src).not.toMatch(/\bMath\.random\b/);
      expect(src).not.toMatch(/\bshadowBlur\b/);
      expect(src).not.toMatch(/setLineDash\s*\(\s*\[/);
    });
  });

  describe('5. ExploreScene integration: unit.hp pass-through wiring & Frame-0 crisis prewarm', () => {
    it('wires unit.hp into SCRATCH_STATUS_AURA_UNDERLAY & SCRATCH_STATUS_AURA_OVERLAY so a pure low-HP unit (hp=20/100) renders Low-HP Crisis Aura in ExploreScene', () => {
      interface SceneDrawPedestalAccess {
        drawBattleUnitWithPedestal(
          ctx: CanvasRenderingContext2D,
          entry: {
            readonly unit: UnitView;
            readonly slotIndex: number;
            readonly pos: { readonly x: number; readonly y: number };
            readonly size: number;
            readonly isFront: boolean;
          },
          entrance?: null,
        ): void;
        dispose(): void;
      }

      const scene = new ExploreScene();
      const access = scene as unknown as SceneDrawPedestalAccess;
      try {
        const lowHpUnit: UnitView = {
          instanceId: 'ally_low_hp_crisis',
          speciesId: 'echo_eave',
          name: '檐鸣兽',
          clan: 'echo',
          element: 'metal',
          side: 'ally',
          row: 'front',
          isActive: true,
          isBoss: false,
          hp: 20,
          maxHp: 100,
          shield: 0,
          weakness: 0,
          hostility: 0,
          charge: 1,
          maxCharge: 3,
          spd: 12,
          statuses: [],
          clanTelemetry: undefined,
          affixes: [],
        };

        const rec = createLayerRecorder({ allowSceneOps: true });
        const capture = {
          recorder: rec,
          calls: [] as CapturedSceneAuraCall[],
          order: [] as string[],
        };
        activeSceneAuraCapture = capture;
        try {
          access.drawBattleUnitWithPedestal(
            rec.ctx,
            {
              unit: lowHpUnit,
              slotIndex: 0,
              pos: BATTLE_STAGE_SLOTS.allyFront,
              size: 128,
              isFront: true,
            },
            null,
          );
        } finally {
          activeSceneAuraCapture = null;
        }

        expect(rec.saveDepth()).toBe(0);
        expect(rec.nonFiniteViolations).toEqual([]);
        expect(capture.order).toEqual(['aura:underlay', 'creature:echo_eave', 'aura:overlay']);
        expect(capture.calls).toHaveLength(2);

        const [underCall, overCall] = capture.calls;
        expect(underCall!.layer).toBe('underlay');
        expect(underCall!.hp).toBe(20);
        expect(underCall!.maxHp).toBe(100);
        expect(underCall!.paints).toHaveLength(4);
        expect(
          underCall!.paints.filter((p) => matchesPaletteHex(p.style, PALETTE.dangerCoral)),
        ).toHaveLength(2);
        expect(
          underCall!.paints.filter((p) => matchesPaletteHex(p.style, PALETTE.inkDeep)),
        ).toHaveLength(2);

        expect(overCall!.layer).toBe('overlay');
        expect(overCall!.hp).toBe(20);
        expect(overCall!.maxHp).toBe(100);
        expect(overCall!.paints).toHaveLength(4);
        expect(
          overCall!.paints.filter((p) => matchesPaletteHex(p.style, PALETTE.dangerCoral)),
        ).toHaveLength(2);
        expect(
          overCall!.paints.filter((p) => matchesPaletteHex(p.style, PALETTE.inkDeep)),
        ).toHaveLength(2);

        // Healthy unit with zero statuses/shield still skips both status-aura passes cleanly
        const healthyRec = createLayerRecorder({ allowSceneOps: true });
        const healthyCapture = {
          recorder: healthyRec,
          calls: [] as CapturedSceneAuraCall[],
          order: [] as string[],
        };
        activeSceneAuraCapture = healthyCapture;
        try {
          access.drawBattleUnitWithPedestal(
            healthyRec.ctx,
            {
              unit: { ...lowHpUnit, instanceId: 'ally_healthy', hp: 80 },
              slotIndex: 0,
              pos: BATTLE_STAGE_SLOTS.allyFront,
              size: 128,
              isFront: true,
            },
            null,
          );
        } finally {
          activeSceneAuraCapture = null;
        }
        expect(healthyCapture.calls).toHaveLength(0);
        expect(healthyCapture.order).toEqual(['creature:echo_eave']);

        // Static confirmation: ExploreScene wires hp on both scratch buffers and Frame-0 prewarmFloorAssets
        const exploreSrc = readFileSync(resolve(process.cwd(), 'src/scenes/ExploreScene.ts'), 'utf8');
        expect(exploreSrc).toContain('SCRATCH_STATUS_AURA_UNDERLAY.hp = unit.hp;');
        expect(exploreSrc).toContain('SCRATCH_STATUS_AURA_OVERLAY.hp = unit.hp;');
        const warmupIdx = exploreSrc.indexOf('drawUnitStatusAuras(wCtx, {');
        expect(warmupIdx).toBeGreaterThan(-1);
        const warmupBlock = exploreSrc.slice(warmupIdx, warmupIdx + 420);
        expect(warmupBlock).toMatch(/\bhp:\s*20\b/);
      } finally {
        access.dispose();
      }
    });
  });
});
