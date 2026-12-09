import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hexToRgb, PALETTE, withAlpha } from '../src/render/palette';
import {
  drawUnitStatusAuras,
  hasVisibleStatusAura,
  type StatusAuraLayer,
  type UnitStatusAuraInput,
} from '../src/render/statusAura';
import type { StatusEffectView, UnitClanTelemetryView } from '../src/ui/viewModel';

interface Point {
  readonly x: number;
  readonly y: number;
}

interface RecordedPath {
  readonly points: Point[];
  readonly quadratics: Array<{ readonly cpx: number; readonly cpy: number; readonly x: number; readonly y: number }>;
  readonly arcs: Array<{ readonly x: number; readonly y: number; readonly r: number; readonly start: number; readonly end: number }>;
  readonly ellipses: Array<{ readonly x: number; readonly y: number; readonly rx: number; readonly ry: number; readonly start: number; readonly end: number }>;
  readonly closed: boolean;
}

interface RecordedPaint {
  readonly kind: 'fill' | 'stroke';
  readonly style: string;
  readonly lineWidth: number;
  readonly lineJoin: string;
  readonly lineDash: readonly number[];
  readonly path: RecordedPath;
}

interface CanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opLog: string[];
  readonly paints: RecordedPaint[];
  readonly dashArraysPassed: number[][];
  readonly nonFiniteViolations: string[];
  readonly domainViolations: string[];
  readonly saveCount: () => number;
  readonly restoreCount: () => number;
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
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

function makeBaseInput(overrides: Partial<UnitStatusAuraInput> = {}): UnitStatusAuraInput {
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

function makeStatus(id: string, stacks = 1): StatusEffectView {
  return {
    id,
    shortLabel: id,
    stacks,
    duration: 2,
    tone: id === 'corrode' || id === 'seal' || id === 'echo' || id === 'ember' ? id : 'debuff',
  };
}

function makeAllEightInput(overrides: Partial<UnitStatusAuraInput> = {}): UnitStatusAuraInput {
  return makeBaseInput({
    shield: 40,
    maxHp: 100,
    weakness: 3,
    clanTelemetry: {
      ...ZERO_TELEMETRY,
      corrodeStacks: 3,
      corrodeDefShred: 4,
      corrodeEotDamage: 9,
      sealStacks: 4,
      sealSlow: 2,
      echoStacks: 2,
      pendingEcho: 12,
      emberStacks: 3,
      emberBonusPct: 24,
    },
    statuses: [makeStatus('vulnerable', 2), makeStatus('charge_lock', 1)],
    ...overrides,
  });
}

function isPureWhiteOrBlack(style: string): boolean {
  const s = style.trim().toLowerCase().replace(/\s+/g, '');
  if (
    s === '#fff' ||
    s === '#ffff' ||
    s === '#ffffff' ||
    s === 'white' ||
    s === 'rgb(255,255,255)' ||
    s.startsWith('rgba(255,255,255,')
  ) {
    return true;
  }
  if (
    s === '#000' ||
    s === '#0000' ||
    s === '#000000' ||
    s === 'black' ||
    s === 'rgb(0,0,0)' ||
    s.startsWith('rgba(0,0,0,')
  ) {
    return true;
  }
  return false;
}

function extractAlpha(style: string): number {
  const m = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i.exec(style);
  return m?.[1] !== undefined ? Number(m[1]) : 1;
}

function createCanvasRecorder(options?: {
  readonly omitEllipse?: boolean;
  readonly omitSetLineDash?: boolean;
  readonly omitQuadraticCurveTo?: boolean;
  readonly initialGlobalAlpha?: number;
}): CanvasRecorder {
  const opLog: string[] = [];
  const paints: RecordedPaint[] = [];
  const dashArraysPassed: number[][] = [];
  const nonFiniteViolations: string[] = [];
  const domainViolations: string[] = [];

  let saves = 0;
  let restores = 0;
  let depth = 0;
  let minDepth = 0;

  let fillStyle = PALETTE.inkDeep as string;
  let strokeStyle = PALETTE.inkDeep as string;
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

  let currentPath: {
    points: Point[];
    quadratics: Array<{ cpx: number; cpy: number; x: number; y: number }>;
    arcs: Array<{ x: number; y: number; r: number; start: number; end: number }>;
    ellipses: Array<{ x: number; y: number; rx: number; ry: number; start: number; end: number }>;
    closed: boolean;
  } = { points: [], quadratics: [], arcs: [], ellipses: [], closed: false };

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteViolations.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const fmt = (n: number): string => (Number.isFinite(n) ? n.toFixed(4) : String(n));

  const snapshotPath = (): RecordedPath => ({
    points: currentPath.points.slice(),
    quadratics: currentPath.quadratics.slice(),
    arcs: currentPath.arcs.slice(),
    ellipses: currentPath.ellipses.slice(),
    closed: currentPath.closed,
  });

  const ctxObj: Record<string, unknown> = {
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      if (v <= 0) {
        domainViolations.push(`lineWidth<=0: ${v}`);
      }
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
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      if (v < 0 || v > 1) {
        domainViolations.push(`globalAlpha out of range: ${v}`);
      }
      globalAlpha = v;
    },
    get lineDashOffset(): number {
      return lineDashOffset;
    },
    set lineDashOffset(v: number) {
      checkFinite('lineDashOffset', [v]);
      lineDashOffset = v;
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
      if (depth < minDepth) {
        minDepth = depth;
      }
      const prev = stack.pop();
      if (prev !== undefined) {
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
      currentPath = { points: [], quadratics: [], arcs: [], ellipses: [], closed: false };
      opLog.push('beginPath');
    },
    closePath() {
      currentPath.closed = true;
      opLog.push('closePath');
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      currentPath.points.push({ x, y });
      opLog.push(`moveTo(${fmt(x)},${fmt(y)})`);
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      currentPath.points.push({ x, y });
      opLog.push(`lineTo(${fmt(x)},${fmt(y)})`);
    },
    arc(x: number, y: number, r: number, start: number, end: number) {
      checkFinite('arc', [x, y, r, start, end]);
      if (r < 0) {
        domainViolations.push(`arc negative radius: ${r}`);
      }
      currentPath.arcs.push({ x, y, r, start, end });
      opLog.push(`arc(${fmt(x)},${fmt(y)},${fmt(r)},${fmt(start)},${fmt(end)})`);
    },
    fill() {
      paints.push({
        kind: 'fill',
        style: fillStyle,
        lineWidth,
        lineJoin,
        lineDash: lineDash.slice(),
        path: snapshotPath(),
      });
      opLog.push(`fill(${fillStyle})`);
    },
    stroke() {
      paints.push({
        kind: 'stroke',
        style: strokeStyle,
        lineWidth,
        lineJoin,
        lineDash: lineDash.slice(),
        path: snapshotPath(),
      });
      opLog.push(`stroke(${strokeStyle},lw=${fmt(lineWidth)},dash=${lineDash.join(':')})`);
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
      if (rx < 0 || ry < 0) {
        domainViolations.push(`ellipse negative radius: rx=${rx},ry=${ry}`);
      }
      currentPath.ellipses.push({ x, y, rx, ry, start, end });
      opLog.push(
        `ellipse(${fmt(x)},${fmt(y)},${fmt(rx)},${fmt(ry)},${fmt(rot)},${fmt(start)},${fmt(end)})`,
      );
    };
  }

  if (!options?.omitSetLineDash) {
    ctxObj.setLineDash = (segments: number[]) => {
      checkFinite('setLineDash', segments);
      dashArraysPassed.push(segments);
      lineDash = segments.slice();
      opLog.push(`setLineDash(${segments.join(',')})`);
    };
    ctxObj.getLineDash = () => lineDash.slice();
  }

  if (!options?.omitQuadraticCurveTo) {
    ctxObj.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      currentPath.quadratics.push({ cpx, cpy, x, y });
      opLog.push(`quadTo(${fmt(cpx)},${fmt(cpy)},${fmt(x)},${fmt(y)})`);
    };
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    opLog,
    paints,
    dashArraysPassed,
    nonFiniteViolations,
    domainViolations,
    saveCount: () => saves,
    restoreCount: () => restores,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

const ALLOWED_PALETTE_RGBS = new Set<string>(
  Object.values(PALETTE).map((hex) => {
    const { r, g, b } = hexToRgb(hex);
    return `${r},${g},${b}`;
  }),
);

function isLockedPaletteColor(style: string): boolean {
  const s = style.trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) {
    const { r, g, b } = hexToRgb(s);
    return ALLOWED_PALETTE_RGBS.has(`${r},${g},${b}`);
  }
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*[0-9.]+)?\s*\)$/i.exec(s);
  if (m !== null) {
    return ALLOWED_PALETTE_RGBS.has(`${m[1]},${m[2]},${m[3]}`);
  }
  return false;
}

function assertCleanRecorder(rec: CanvasRecorder, label: string): void {
  expect(rec.saveDepth(), `${label}: unbalanced save/restore depth`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: restore exceeded save`).toBeGreaterThanOrEqual(0);
  expect(rec.saveCount(), `${label}: saveCount === restoreCount`).toBe(rec.restoreCount());
  expect(rec.nonFiniteViolations, `${label}: non-finite values`).toEqual([]);
  expect(rec.domainViolations, `${label}: domain violations`).toEqual([]);
  for (const p of rec.paints) {
    expect(isPureWhiteOrBlack(p.style), `${label}: forbidden pure white/black ${p.style}`).toBe(
      false,
    );
    expect(isLockedPaletteColor(p.style), `${label}: non-PALETTE color ${p.style}`).toBe(true);
  }
}

describe('On-Creature Status Aura Renderer (src/render/statusAura.ts)', () => {
  describe('1. hasVisibleStatusAura O(1) gating', () => {
    it('returns false on clean units, empty/unknown statuses, and non-positive or NaN values', () => {
      expect(hasVisibleStatusAura({ shield: 0, weakness: 0 })).toBe(false);
      expect(
        hasVisibleStatusAura({
          shield: 0,
          weakness: 0,
          statuses: [],
          clanTelemetry: ZERO_TELEMETRY,
        }),
      ).toBe(false);
      expect(
        hasVisibleStatusAura({
          shield: -10,
          weakness: Number.NaN,
          statuses: [
            makeStatus('corrode', 0),
            makeStatus('vulnerable', -2),
            makeStatus('charge_lock', Number.NaN),
            makeStatus('unknown_status', 5),
          ],
          clanTelemetry: {
            ...ZERO_TELEMETRY,
            corrodeStacks: Number.NaN,
            sealStacks: -1,
            emberBonusPct: Number.POSITIVE_INFINITY,
          },
        }),
      ).toBe(false);

      // Clean unit skips drawing altogether (zero ops, zero save/restore)
      const rec = createCanvasRecorder();
      drawUnitStatusAuras(
        rec.ctx,
        makeBaseInput({ statuses: [], clanTelemetry: ZERO_TELEMETRY }),
      );
      expect(rec.opLog).toHaveLength(0);
      expect(rec.saveCount()).toBe(0);
    });

    it('returns true for each of the 8 individual statuses across direct fields, telemetry, and status entries', () => {
      expect(hasVisibleStatusAura({ shield: 12, weakness: 0 })).toBe(true);
      expect(hasVisibleStatusAura({ shield: 0, weakness: 1 })).toBe(true);
      expect(
        hasVisibleStatusAura({ shield: 0, weakness: 0, statuses: [makeStatus('weakness', 1)] }),
      ).toBe(true);

      // Corrode via telemetry and via statuses
      expect(
        hasVisibleStatusAura({
          shield: 0,
          weakness: 0,
          clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 1 },
        }),
      ).toBe(true);
      expect(
        hasVisibleStatusAura({ shield: 0, weakness: 0, statuses: [makeStatus('corrode', 1)] }),
      ).toBe(true);

      // Ember via emberStacks, emberBonusPct, and statuses
      expect(
        hasVisibleStatusAura({
          shield: 0,
          weakness: 0,
          clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 1 },
        }),
      ).toBe(true);
      expect(
        hasVisibleStatusAura({
          shield: 0,
          weakness: 0,
          clanTelemetry: { ...ZERO_TELEMETRY, emberBonusPct: 12 },
        }),
      ).toBe(true);
      expect(
        hasVisibleStatusAura({ shield: 0, weakness: 0, statuses: [makeStatus('ember', 2)] }),
      ).toBe(true);

      // Seal via sealStacks, sealSlow, and statuses
      expect(
        hasVisibleStatusAura({
          shield: 0,
          weakness: 0,
          clanTelemetry: { ...ZERO_TELEMETRY, sealStacks: 2 },
        }),
      ).toBe(true);
      expect(
        hasVisibleStatusAura({
          shield: 0,
          weakness: 0,
          clanTelemetry: { ...ZERO_TELEMETRY, sealSlow: 1 },
        }),
      ).toBe(true);
      expect(
        hasVisibleStatusAura({ shield: 0, weakness: 0, statuses: [makeStatus('seal', 1)] }),
      ).toBe(true);

      // Echo via echoStacks, pendingEcho, and statuses
      expect(
        hasVisibleStatusAura({
          shield: 0,
          weakness: 0,
          clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 1 },
        }),
      ).toBe(true);
      expect(
        hasVisibleStatusAura({
          shield: 0,
          weakness: 0,
          clanTelemetry: { ...ZERO_TELEMETRY, pendingEcho: 8 },
        }),
      ).toBe(true);
      expect(
        hasVisibleStatusAura({ shield: 0, weakness: 0, statuses: [makeStatus('echo', 1)] }),
      ).toBe(true);
      expect(
        hasVisibleStatusAura({ shield: 0, weakness: 0, statuses: [makeStatus('pending_echo', 4)] }),
      ).toBe(true);

      // Vulnerable & Charge Lock
      expect(
        hasVisibleStatusAura({ shield: 0, weakness: 0, statuses: [makeStatus('vulnerable', 1)] }),
      ).toBe(true);
      expect(
        hasVisibleStatusAura({ shield: 0, weakness: 0, statuses: [makeStatus('charge_lock', 1)] }),
      ).toBe(true);
    });
  });

  describe('2. All 8 statuses render distinctly, cleanly, and stack simultaneously', () => {
    const individualCases: ReadonlyArray<{
      readonly name: string;
      readonly input: UnitStatusAuraInput;
    }> = [
      { name: 'shield', input: makeBaseInput({ shield: 30, maxHp: 100 }) },
      {
        name: 'corrode',
        input: makeBaseInput({ clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 3 } }),
      },
      {
        name: 'ember',
        input: makeBaseInput({
          clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 3, emberBonusPct: 18 },
        }),
      },
      { name: 'weakness', input: makeBaseInput({ weakness: 3 }) },
      { name: 'vulnerable', input: makeBaseInput({ statuses: [makeStatus('vulnerable', 2)] }) },
      { name: 'charge_lock', input: makeBaseInput({ statuses: [makeStatus('charge_lock', 1)] }) },
      {
        name: 'seal',
        input: makeBaseInput({
          clanTelemetry: { ...ZERO_TELEMETRY, sealStacks: 4, sealSlow: 2 },
        }),
      },
      {
        name: 'echo',
        input: makeBaseInput({
          clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 2, pendingEcho: 10 },
        }),
      },
    ];

    it('renders each of the 8 statuses with non-empty distinct draw calls, balanced save/restore, and zero forbidden colors', () => {
      const signatures = new Map<string, string>();

      for (const c of individualCases) {
        const rec = createCanvasRecorder();
        drawUnitStatusAuras(rec.ctx, c.input);

        expect(rec.paints.length, `${c.name}: should emit paint operations`).toBeGreaterThan(0);
        expect(rec.saveCount(), `${c.name}: should save once`).toBe(1);
        assertCleanRecorder(rec, c.name);

        const sig = rec.opLog.join('|');
        for (const [otherName, otherSig] of signatures) {
          expect(sig, `${c.name} should differ from ${otherName}`).not.toBe(otherSig);
        }
        signatures.set(c.name, sig);
      }

      expect(signatures.size).toBe(8);
    });

    it('stacks all 8 statuses cleanly on both front (128px) and back (86px) units without dash allocation churn', () => {
      for (const isFront of [true, false]) {
        const size = isFront ? 128 : 86;
        const rec = createCanvasRecorder();
        const input = makeAllEightInput({ size, isFront });
        drawUnitStatusAuras(rec.ctx, input);

        assertCleanRecorder(rec, `all-8-${isFront ? 'front' : 'back'}`);
        expect(rec.paints.length).toBeGreaterThan(35);

        // Verify all coordinates remain tightly integrated near creature silhouette & plinth
        // (never flying outside generous local envelope that could collide with outer HUD plates)
        const maxOffsetX = size * 0.9;
        const maxOffsetY = size * 0.95;
        for (const p of rec.paints) {
          for (const pt of p.path.points) {
            expect(Math.abs(pt.x - input.x)).toBeLessThanOrEqual(maxOffsetX);
            expect(Math.abs(pt.y - input.y)).toBeLessThanOrEqual(maxOffsetY);
          }
          for (const a of p.path.arcs) {
            expect(a.r).toBeGreaterThan(0);
            expect(Math.abs(a.x - input.x)).toBeLessThanOrEqual(maxOffsetX);
            expect(Math.abs(a.y - input.y)).toBeLessThanOrEqual(maxOffsetY);
          }
        }
      }

      // Verify zero per-frame array allocations for setLineDash (same references reused across frames)
      const frameA = createCanvasRecorder();
      const frameB = createCanvasRecorder();
      drawUnitStatusAuras(frameA.ctx, makeAllEightInput({ animTimeSec: 0.2 }));
      drawUnitStatusAuras(frameB.ctx, makeAllEightInput({ animTimeSec: 0.9 }));
      expect(frameA.dashArraysPassed.length).toBeGreaterThan(0);
      expect(frameA.dashArraysPassed.length).toBe(frameB.dashArraysPassed.length);
      for (let i = 0; i < frameA.dashArraysPassed.length; i += 1) {
        expect(frameA.dashArraysPassed[i]).toBe(frameB.dashArraysPassed[i]);
      }
    });
  });

  describe('3. Geometry & scaling verification per status', () => {
    it('shield draws regular hexagonal dome + 135° hatch lines + 6 corner crystal nodes and scales smoothly with shield amount', () => {
      const lowRec = createCanvasRecorder();
      const midRec = createCanvasRecorder();
      const highRec = createCanvasRecorder();

      const lowInput = makeBaseInput({ shield: 5, maxHp: 100, reducedMotion: true });
      const midInput = makeBaseInput({ shield: 25, maxHp: 100, reducedMotion: true });
      const highInput = makeBaseInput({ shield: 60, maxHp: 100, reducedMotion: true });

      drawUnitStatusAuras(lowRec.ctx, lowInput);
      drawUnitStatusAuras(midRec.ctx, midInput);
      drawUnitStatusAuras(highRec.ctx, highInput);

      assertCleanRecorder(lowRec, 'shield-low');
      assertCleanRecorder(midRec, 'shield-mid');
      assertCleanRecorder(highRec, 'shield-high');

      // Verify closed 6-vertex regular hexagon centered at (x, y) with radius r * 1.14
      const expectedHexR = highInput.size * 0.46 * 1.14;
      const hexFill = highRec.paints.find(
        (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 6,
      );
      expect(hexFill).toBeDefined();
      for (const pt of hexFill!.path.points) {
        const dist = Math.hypot(pt.x - highInput.x, pt.y - highInput.y);
        expect(dist).toBeCloseTo(expectedHexR, 2);
      }

      // Verify fill alpha scales monotonically with shield strength (0.10 + strength * 0.08)
      const lowHexFill = lowRec.paints.find(
        (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 6,
      )!;
      const midHexFill = midRec.paints.find(
        (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 6,
      )!;
      const lowAlpha = extractAlpha(lowHexFill.style);
      const midAlpha = extractAlpha(midHexFill.style);
      const highAlpha = extractAlpha(hexFill!.style);
      expect(lowAlpha).toBeCloseTo(0.116, 2);
      expect(midAlpha).toBeGreaterThan(lowAlpha);
      expect(highAlpha).toBeGreaterThan(midAlpha);
      expect(highAlpha).toBeCloseTo(0.18, 2);

      // Verify 135° diagonal shimmer hatch ticks (2-point strokes with dx > 0, dy < 0, |dx + dy| < 1e-6)
      const findHatches = (rec: CanvasRecorder) =>
        rec.paints.filter((p) => {
          if (p.kind !== 'stroke' || p.path.closed || p.path.points.length !== 2) {
            return false;
          }
          const a = p.path.points[0]!;
          const b = p.path.points[1]!;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          return dx > 1 && dy < -1 && Math.abs(dx + dy) < 1e-3;
        });

      const lowHatches = findHatches(lowRec);
      const midHatches = findHatches(midRec);
      const highHatches = findHatches(highRec);
      expect(lowHatches.length).toBeGreaterThanOrEqual(2);
      expect(midHatches.length).toBeGreaterThanOrEqual(lowHatches.length);
      expect(highHatches.length).toBeGreaterThan(lowHatches.length);

      // Verify 6 vertex crystal diamond nodes (4-vertex closed fills)
      const vertexDiamonds = highRec.paints.filter(
        (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 4,
      );
      expect(vertexDiamonds.length).toBe(6);

      // Verify outer rim uses exact PALETTE.elWater and spec front lineWidth 2.2
      const outerRim = highRec.paints.find(
        (p) => p.kind === 'stroke' && p.path.closed && p.path.points.length === 6 && p.lineDash.length === 0,
      );
      expect(outerRim).toBeDefined();
      expect(outerRim!.lineWidth).toBeCloseTo(2.2, 2);
    });

    it('weakness scales downward chevron count strictly from 1 to 5 stacks and caps at 5', () => {
      const counts: number[] = [];
      for (const stacks of [1, 2, 3, 4, 5, 8]) {
        const rec = createCanvasRecorder();
        drawUnitStatusAuras(rec.ctx, makeBaseInput({ weakness: stacks, reducedMotion: true }));
        assertCleanRecorder(rec, `weakness-${stacks}`);

        // Downward chevrons (`▼`) are 4-point closed fills whose bottom vertex is strictly lowest (largest Y)
        const chevrons = rec.paints.filter((p) => {
          if (p.kind !== 'fill' || !p.path.closed || p.path.points.length !== 4) {
            return false;
          }
          const pts = p.path.points;
          const bottomY = pts[3]!.y;
          return bottomY > pts[0]!.y && bottomY > pts[1]!.y && bottomY > pts[2]!.y;
        });
        counts.push(chevrons.length);

        // Inner dashed fracture arc appears at stacks >= 3
        const hasInnerDashedArc = rec.paints.some(
          (p) => p.kind === 'stroke' && p.lineDash.length > 0 && p.path.ellipses.length > 0,
        );
        expect(hasInnerDashedArc).toBe(stacks >= 3);
      }

      expect(counts).toEqual([1, 2, 3, 4, 5, 5]);
    });

    it('corrode scales acid teardrops (1..5) and hollow venom bubbles (1..3) and works from statuses alone', () => {
      const rec1 = createCanvasRecorder();
      const rec5 = createCanvasRecorder();
      drawUnitStatusAuras(
        rec1.ctx,
        makeBaseInput({ statuses: [makeStatus('corrode', 1)], reducedMotion: true }),
      );
      drawUnitStatusAuras(
        rec5.ctx,
        makeBaseInput({ statuses: [makeStatus('corrode', 7)], reducedMotion: true }),
      );
      assertCleanRecorder(rec1, 'corrode-1');
      assertCleanRecorder(rec5, 'corrode-7');

      // Teardrops use 4 quadraticCurveTo segments and are filled with clanCorrode
      const drops1 = rec1.paints.filter((p) => p.kind === 'fill' && p.path.quadratics.length === 4);
      const drops5 = rec5.paints.filter((p) => p.kind === 'fill' && p.path.quadratics.length === 4);
      expect(drops1.length).toBe(1);
      expect(drops5.length).toBe(5);

      // Hollow bubbles are full-circle (2π) stroked arcs
      const bubbles1 = rec1.paints.filter(
        (p) =>
          p.kind === 'stroke' &&
          p.path.arcs.length === 1 &&
          Math.abs(p.path.arcs[0]!.end - p.path.arcs[0]!.start - Math.PI * 2) < 1e-4,
      );
      const bubbles5 = rec5.paints.filter(
        (p) =>
          p.kind === 'stroke' &&
          p.path.arcs.length === 1 &&
          Math.abs(p.path.arcs[0]!.end - p.path.arcs[0]!.start - Math.PI * 2) < 1e-4,
      );
      expect(bubbles1.length).toBe(1);
      expect(bubbles5.length).toBe(3);
    });

    it('ember renders hearth glow, min(4, max(2, emberStacks)) flame tongues, and diamond cinders (including emberBonusPct-only)', () => {
      const bonusOnlyRec = createCanvasRecorder();
      drawUnitStatusAuras(
        bonusOnlyRec.ctx,
        makeBaseInput({
          clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 0, emberBonusPct: 18 },
          reducedMotion: true,
        }),
      );
      assertCleanRecorder(bonusOnlyRec, 'ember-bonus-only');

      // Outer flame tongues have 3 quadratic curves; inner cores have 2 quadratic curves -> 2 tongues for stacks=0
      const outerTongues0 = bonusOnlyRec.paints.filter(
        (p) => p.kind === 'fill' && p.path.quadratics.length === 3,
      );
      expect(outerTongues0.length).toBe(2);

      const stacks4Rec = createCanvasRecorder();
      drawUnitStatusAuras(
        stacks4Rec.ctx,
        makeBaseInput({
          clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 5, emberBonusPct: 30 },
          reducedMotion: true,
        }),
      );
      assertCleanRecorder(stacks4Rec, 'ember-stacks-5');
      const outerTongues4 = stacks4Rec.paints.filter(
        (p) => p.kind === 'fill' && p.path.quadratics.length === 3,
      );
      const innerCores4 = stacks4Rec.paints.filter(
        (p) => p.kind === 'fill' && p.path.quadratics.length === 2,
      );
      const cinders4 = stacks4Rec.paints.filter(
        (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 4,
      );
      expect(outerTongues4.length).toBe(4);
      expect(innerCores4.length).toBe(4);
      expect(cinders4.length).toBe(5);
    });

    it('seal draws chamfered seal tablets along plinth and adds dashed amber shackle ellipse only when sealSlow > 0', () => {
      const noSlowRec = createCanvasRecorder();
      const slowRec = createCanvasRecorder();

      drawUnitStatusAuras(
        noSlowRec.ctx,
        makeBaseInput({ clanTelemetry: { ...ZERO_TELEMETRY, sealStacks: 2, sealSlow: 0 } }),
      );
      drawUnitStatusAuras(
        slowRec.ctx,
        makeBaseInput({ clanTelemetry: { ...ZERO_TELEMETRY, sealStacks: 5, sealSlow: 3 } }),
      );

      assertCleanRecorder(noSlowRec, 'seal-no-slow');
      assertCleanRecorder(slowRec, 'seal-slow');

      // Chamfered squares are 8-point closed polygons
      const tablets2 = noSlowRec.paints.filter(
        (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 8,
      );
      const tablets5 = slowRec.paints.filter(
        (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 8,
      );
      expect(tablets2.length).toBe(2);
      expect(tablets5.length).toBe(5);

      const shackleNoSlow = noSlowRec.paints.some(
        (p) => p.kind === 'stroke' && p.lineDash.length > 0 && p.path.ellipses.length > 0,
      );
      const shackleSlow = slowRec.paints.some(
        (p) => p.kind === 'stroke' && p.lineDash.length > 0 && p.path.ellipses.length > 0,
      );
      expect(shackleNoSlow).toBe(false);
      expect(shackleSlow).toBe(true);
    });

    it('echo renders flanking concentric resonance arcs and adds 4 diamond nodes only when pendingEcho > 0', () => {
      const noPendingRec = createCanvasRecorder();
      const pendingRec = createCanvasRecorder();

      drawUnitStatusAuras(
        noPendingRec.ctx,
        makeBaseInput({ clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 2, pendingEcho: 0 } }),
      );
      drawUnitStatusAuras(
        pendingRec.ctx,
        makeBaseInput({ clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 2, pendingEcho: 14 } }),
      );

      assertCleanRecorder(noPendingRec, 'echo-no-pending');
      assertCleanRecorder(pendingRec, 'echo-pending');

      const diamondsNoPending = noPendingRec.paints.filter(
        (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 4,
      );
      const diamondsPending = pendingRec.paints.filter(
        (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 4,
      );
      expect(diamondsNoPending.length).toBe(0);
      expect(diamondsPending.length).toBe(4);
    });

    it('vulnerable draws inward-pointing coral breach chevrons and charge_lock draws crossed bronze-coral lock clasps', () => {
      const vulnRec = createCanvasRecorder();
      drawUnitStatusAuras(
        vulnRec.ctx,
        makeBaseInput({ statuses: [makeStatus('vulnerable', 2)], reducedMotion: true }),
      );
      assertCleanRecorder(vulnRec, 'vulnerable');
      const coralBreachStrokes = vulnRec.paints.filter(
        (p) => p.kind === 'stroke' && p.style === withAlpha(PALETTE.dangerCoral, 0.96),
      );
      expect(coralBreachStrokes.length).toBe(2);

      const lockRec = createCanvasRecorder();
      drawUnitStatusAuras(
        lockRec.ctx,
        makeBaseInput({ statuses: [makeStatus('charge_lock', 1)], reducedMotion: true }),
      );
      assertCleanRecorder(lockRec, 'charge_lock');
      // 3 square lock clasps (left, right, center) + 5 amber rivets (2 left + 2 right + 1 center)
      const claspRects = lockRec.paints.filter(
        (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 4,
      );
      const amberRivets = lockRec.paints.filter(
        (p) => p.kind === 'fill' && p.style === PALETTE.amberPrimary && p.path.arcs.length === 1,
      );
      expect(claspRects.length).toBe(3);
      expect(amberRivets.length).toBe(5);
    });
    it('renders every status via statuses[] alone (without clanTelemetry) and preserves caller Canvas2D state', () => {
      const statusIds = [
        'corrode',
        'ember',
        'seal',
        'echo',
        'pending_echo',
        'weakness',
        'vulnerable',
        'charge_lock',
      ] as const;

      for (const id of statusIds) {
        const rec = createCanvasRecorder();
        rec.ctx.fillStyle = PALETTE.amberBright;
        rec.ctx.strokeStyle = PALETTE.allyTeal;
        rec.ctx.lineWidth = 3.5;
        rec.ctx.lineCap = 'butt';
        rec.ctx.lineJoin = 'bevel';
        rec.ctx.globalAlpha = 0.75;

        const input = makeBaseInput({ statuses: [makeStatus(id, 2)] });
        expect(hasVisibleStatusAura(input), `${id}: hasVisibleStatusAura`).toBe(true);
        drawUnitStatusAuras(rec.ctx, input);

        assertCleanRecorder(rec, `status-only-${id}`);
        expect(rec.paints.length, `${id}: should draw`).toBeGreaterThan(0);

        // Caller state must be identically restored after drawUnitStatusAuras
        expect(rec.ctx.fillStyle).toBe(PALETTE.amberBright);
        expect(rec.ctx.strokeStyle).toBe(PALETTE.allyTeal);
        expect(rec.ctx.lineWidth).toBe(3.5);
        expect(rec.ctx.lineCap).toBe('butt');
        expect(rec.ctx.lineJoin).toBe('bevel');
        expect(rec.ctx.globalAlpha).toBe(0.75);
      }
    });

    it('scales front (128px) vs back (86px) shield rim and seal tablet dimensions per spec', () => {
      const frontShield = createCanvasRecorder();
      const backShield = createCanvasRecorder();
      drawUnitStatusAuras(
        frontShield.ctx,
        makeBaseInput({ size: 128, isFront: true, shield: 30, reducedMotion: true }),
      );
      drawUnitStatusAuras(
        backShield.ctx,
        makeBaseInput({ size: 86, isFront: false, shield: 30, reducedMotion: true }),
      );
      const frontRim = frontShield.paints.find(
        (p) => p.kind === 'stroke' && p.path.closed && p.path.points.length === 6 && p.lineDash.length === 0,
      )!;
      const backRim = backShield.paints.find(
        (p) => p.kind === 'stroke' && p.path.closed && p.path.points.length === 6 && p.lineDash.length === 0,
      )!;
      expect(frontRim.lineWidth).toBeCloseTo(2.2, 2);
      expect(backRim.lineWidth).toBeCloseTo(1.5, 2);

      const frontSeal = createCanvasRecorder();
      const backSeal = createCanvasRecorder();
      drawUnitStatusAuras(
        frontSeal.ctx,
        makeBaseInput({
          size: 128,
          isFront: true,
          clanTelemetry: { ...ZERO_TELEMETRY, sealStacks: 1 },
        }),
      );
      drawUnitStatusAuras(
        backSeal.ctx,
        makeBaseInput({
          size: 86,
          isFront: false,
          clanTelemetry: { ...ZERO_TELEMETRY, sealStacks: 1 },
        }),
      );
      const measurePolySpanX = (rec: CanvasRecorder): number => {
        const poly = rec.paints.find(
          (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 8,
        )!;
        const xs = poly.path.points.map((pt) => pt.x);
        return Math.max(...xs) - Math.min(...xs);
      };
      expect(measurePolySpanX(frontSeal)).toBeCloseTo(8.5, 2);
      expect(measurePolySpanX(backSeal)).toBeCloseTo(6.0, 2);
    });
  });

  describe('4. reducedMotion: true determinism & static readability', () => {
    it('produces byte-identical Canvas2D draw ops across arbitrary animTimeSec values when reducedMotion is true (all-8 and each individual status)', () => {
      const times = [0, 0.13, 0.77, 3.45, 19.2, -5.8];
      let baseline: string[] | null = null;

      for (const t of times) {
        const rec = createCanvasRecorder();
        drawUnitStatusAuras(
          rec.ctx,
          makeAllEightInput({ animTimeSec: t, reducedMotion: true }),
        );
        assertCleanRecorder(rec, `reducedMotion-t=${t}`);
        expect(rec.paints.length).toBeGreaterThan(35);

        if (baseline === null) {
          baseline = rec.opLog;
        } else {
          expect(rec.opLog, `reducedMotion frame drift at animTimeSec=${t}`).toEqual(baseline);
        }
      }

      // Also verify every individual status stays non-empty and byte-identical in reducedMotion
      const singleInputs: ReadonlyArray<Partial<UnitStatusAuraInput>> = [
        { shield: 30 },
        { weakness: 4 },
        { clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 3 } },
        { clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 3, emberBonusPct: 18 } },
        { clanTelemetry: { ...ZERO_TELEMETRY, sealStacks: 4, sealSlow: 2 } },
        { clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 2, pendingEcho: 8 } },
        { statuses: [makeStatus('vulnerable', 2)] },
        { statuses: [makeStatus('charge_lock', 1)] },
      ];
      for (const ov of singleInputs) {
        const rec0 = createCanvasRecorder();
        const rec1 = createCanvasRecorder();
        drawUnitStatusAuras(rec0.ctx, makeBaseInput({ ...ov, animTimeSec: 0, reducedMotion: true }));
        drawUnitStatusAuras(rec1.ctx, makeBaseInput({ ...ov, animTimeSec: 7.3, reducedMotion: true }));
        assertCleanRecorder(rec0, 'single-reduced-0');
        assertCleanRecorder(rec1, 'single-reduced-1');
        expect(rec0.paints.length).toBeGreaterThan(0);
        expect(rec0.opLog).toEqual(rec1.opLog);
      }
    });

    it('animates smoothly across time when reducedMotion is false', () => {
      const recA = createCanvasRecorder();
      const recB = createCanvasRecorder();
      drawUnitStatusAuras(recA.ctx, makeAllEightInput({ animTimeSec: 0.1, reducedMotion: false }));
      drawUnitStatusAuras(recB.ctx, makeAllEightInput({ animTimeSec: 0.65, reducedMotion: false }));
      assertCleanRecorder(recA, 'animated-A');
      assertCleanRecorder(recB, 'animated-B');
      expect(recA.opLog).not.toEqual(recB.opLog);
    });
  });

  describe('5. Minimal Canvas2D fallback & degenerate input hardening', () => {
    it('renders all 8 statuses gracefully on a minimal Canvas2D mock missing ellipse, setLineDash, and quadraticCurveTo', () => {
      const minimal = createCanvasRecorder({
        omitEllipse: true,
        omitSetLineDash: true,
        omitQuadraticCurveTo: true,
      });
      expect(() =>
        drawUnitStatusAuras(minimal.ctx, makeAllEightInput({ animTimeSec: 1.25 })),
      ).not.toThrow();

      assertCleanRecorder(minimal, 'minimal-canvas-mock');
      expect(minimal.paints.length).toBeGreaterThan(35);
    });

    it('never throws or emits non-finite/domain violations on degenerate inputs', () => {
      const badInputs: ReadonlyArray<{ readonly label: string; readonly input: UnitStatusAuraInput }> = [
        { label: 'size=0', input: makeAllEightInput({ size: 0 }) },
        { label: 'size=-64', input: makeAllEightInput({ size: -64 }) },
        { label: 'size=NaN', input: makeAllEightInput({ size: Number.NaN }) },
        { label: 'size=Infinity', input: makeAllEightInput({ size: Number.POSITIVE_INFINITY }) },
        { label: 'size=0.5 tiny', input: makeAllEightInput({ size: 0.5 }) },
        { label: 'x=NaN', input: makeAllEightInput({ x: Number.NaN }) },
        { label: 'y=Infinity', input: makeAllEightInput({ y: Number.POSITIVE_INFINITY }) },
        {
          label: 'plinth=NaN/Inf',
          input: makeAllEightInput({ plinthX: Number.NaN, plinthY: Number.NEGATIVE_INFINITY }),
        },
        {
          label: 'NaN/negative shield/maxHp/weakness/animTime',
          input: makeAllEightInput({
            shield: Number.NaN,
            maxHp: 0,
            weakness: Number.POSITIVE_INFINITY,
            animTimeSec: Number.NaN,
          }),
        },
        {
          label: 'negative animTimeSec',
          input: makeAllEightInput({ animTimeSec: -12.345 }),
        },
        {
          label: 'shield>0 with maxHp=NaN',
          input: makeBaseInput({ shield: 25, maxHp: Number.NaN, animTimeSec: Number.NEGATIVE_INFINITY }),
        },
        {
          label: 'fractional stacks < 1',
          input: makeBaseInput({
            shield: 0.5,
            weakness: 0.4,
            statuses: [makeStatus('corrode', 0.2), makeStatus('vulnerable', 0.5)],
          }),
        },
      ];

      for (const c of badInputs) {
        const rec = createCanvasRecorder({ initialGlobalAlpha: Number.NaN });
        expect(() => drawUnitStatusAuras(rec.ctx, c.input), c.label).not.toThrow();
        assertCleanRecorder(rec, c.label);
      }
    });

    it('handles null runtime clanTelemetry/statuses/elements and huge finite animTimeSec/coords without throwing or emitting NaN', () => {
      // Runtime null safety in both hasVisibleStatusAura and drawUnitStatusAuras
      const nullTelemetry = {
        shield: 0,
        weakness: 0,
        clanTelemetry: null as unknown as UnitClanTelemetryView,
      };
      const nullStatuses = {
        shield: 0,
        weakness: 0,
        statuses: null as unknown as readonly StatusEffectView[],
      };
      const nullElemStatuses = {
        shield: 0,
        weakness: 0,
        statuses: [null as unknown as StatusEffectView, makeStatus('vulnerable', 1)],
      };

      expect(() => hasVisibleStatusAura(nullTelemetry)).not.toThrow();
      expect(hasVisibleStatusAura(nullTelemetry)).toBe(false);
      expect(() => hasVisibleStatusAura(nullStatuses)).not.toThrow();
      expect(hasVisibleStatusAura(nullStatuses)).toBe(false);
      expect(() => hasVisibleStatusAura(nullElemStatuses)).not.toThrow();
      expect(hasVisibleStatusAura(nullElemStatuses)).toBe(true);

      for (const [label, input] of [
        ['null clanTelemetry draw', makeBaseInput({ clanTelemetry: null as unknown as UnitClanTelemetryView, shield: 15 })],
        ['null statuses draw', makeBaseInput({ statuses: null as unknown as readonly StatusEffectView[], shield: 15 })],
        ['null element in statuses draw', makeBaseInput({ statuses: [null as unknown as StatusEffectView, makeStatus('vulnerable', 2)] })],
        ['huge finite animTimeSec=1e308', makeAllEightInput({ animTimeSec: 1e308, reducedMotion: false })],
        ['huge negative animTimeSec=-1e308', makeAllEightInput({ animTimeSec: -1e308, reducedMotion: false })],
        ['overflowing coords+size=1e308', makeAllEightInput({ x: 1e308, y: 1e308, size: 1e308 })],
        [
          'duplicate huge finite stacks summing past MAX_VALUE',
          makeBaseInput({
            statuses: [makeStatus('corrode', 1e308), makeStatus('corrode', 1e308)],
            reducedMotion: true,
          }),
        ],
        ['boss size=160 all-8', makeAllEightInput({ size: 160, isFront: true })],
      ] as const) {
        const rec = createCanvasRecorder();
        expect(() => drawUnitStatusAuras(rec.ctx, input), label).not.toThrow();
        assertCleanRecorder(rec, label);
      }
    });

    it('isolates solid strokes from stale caller setLineDash/lineDashOffset and restores caller state cleanly', () => {
      const rec = createCanvasRecorder();
      rec.ctx.setLineDash([8, 4]);
      rec.ctx.lineDashOffset = 12;

      drawUnitStatusAuras(
        rec.ctx,
        makeBaseInput({
          shield: 40,
          weakness: 2,
          statuses: [makeStatus('vulnerable', 2), makeStatus('charge_lock', 1)],
          reducedMotion: true,
        }),
      );
      assertCleanRecorder(rec, 'stale-caller-dash');

      // Shield outer rim (closed 6-vertex stroke) must be solid, NOT inheriting caller's [8, 4]
      const outerShieldRim = rec.paints.find(
        (p) => p.kind === 'stroke' && p.path.closed && p.path.points.length === 6,
      );
      expect(outerShieldRim).toBeDefined();
      expect(outerShieldRim!.lineDash).toEqual([]);

      // Vulnerable coral breach chevrons must be solid, NOT dashed
      const vulnCoralStrokes = rec.paints.filter(
        (p) => p.kind === 'stroke' && p.style === withAlpha(PALETTE.dangerCoral, 0.96),
      );
      expect(vulnCoralStrokes.length).toBe(2);
      for (const s of vulnCoralStrokes) {
        expect(s.lineDash).toEqual([]);
      }

      // Caller's lineDash and lineDashOffset must be restored after drawUnitStatusAuras
      expect(rec.ctx.getLineDash()).toEqual([8, 4]);
      expect(rec.ctx.lineDashOffset).toBe(12);
    });

    it('keeps creature-attached flames/bubbles synced with creature Y during vertical VFX offset while plinth layers stay grounded', () => {
      const rec = createCanvasRecorder();
      // Simulate vertical jump/recoil: creature body lifted 60px above rest while pedestal stays at plinthY=367
      const input = makeBaseInput({
        x: 500,
        y: 260,
        plinthX: 420,
        plinthY: 367,
        size: 128,
        isFront: true,
        reducedMotion: true,
        clanTelemetry: {
          ...ZERO_TELEMETRY,
          emberStacks: 3,
          corrodeStacks: 3,
          sealStacks: 2,
          sealSlow: 1,
        },
      });
      drawUnitStatusAuras(rec.ctx, input);
      assertCleanRecorder(rec, 'vertical-lunge-offset');

      // Ground pedestal ember halo & seal slow shackle remain anchored to plinth (420, 367)
      const plinthEllipses = rec.paints.filter((p) => p.path.ellipses.length > 0);
      expect(plinthEllipses.length).toBeGreaterThanOrEqual(4);
      for (const pe of plinthEllipses) {
        expect(pe.path.ellipses[0]!.x).toBeCloseTo(420, 1);
        expect(pe.path.ellipses[0]!.y).toBeCloseTo(367, 1);
      }

      // Flame tongues (3 quadraticCurveTo fills) must follow creature body base (y + size*0.37 = 307.36), NOT stale plinthY (367)
      const outerFlames = rec.paints.filter(
        (p) => p.kind === 'fill' && p.path.quadratics.length === 3,
      );
      expect(outerFlames.length).toBe(3);
      const expectedBodyBaseY = input.y + input.size * 0.37;
      for (const fl of outerFlames) {
        const startY = fl.path.points[0]!.y;
        expect(Math.abs(startY - expectedBodyBaseY)).toBeLessThan(12);
        expect(Math.abs(startY - input.plinthY)).toBeGreaterThan(40);
      }

      // Corrode hollow rising venom bubbles also track creature bodyBaseY, NOT stale plinthY
      const venomBubbles = rec.paints.filter(
        (p) =>
          p.kind === 'stroke' &&
          p.path.arcs.length === 1 &&
          Math.abs(p.path.arcs[0]!.end - p.path.arcs[0]!.start - Math.PI * 2) < 1e-4,
      );
      expect(venomBubbles.length).toBe(3);
      for (const vb of venomBubbles) {
        const by = vb.path.arcs[0]!.y;
        // Raised creature center is y=260, bodyBaseY=307.36 -> bubbles rise above bodyBaseY (y in ~240..295), well above plinthY=367
        expect(by).toBeLessThan(expectedBodyBaseY);
        expect(input.plinthY - by).toBeGreaterThan(60);
      }
    });

    it('verifies upper-left shield hatch corner placement, Shield-behind-Echo layering, inward vulnerable chevrons, and charge_lock clasp containment', () => {
      // 1. Shield 135° hatch ticks stay tucked strictly inside the upper-left corner of the hexagon (not over creature center)
      const shieldRec = createCanvasRecorder();
      const shieldIn = makeBaseInput({ shield: 80, maxHp: 100, reducedMotion: true });
      drawUnitStatusAuras(shieldRec.ctx, shieldIn);
      const innerR = shieldIn.size * 0.46 * 1.14 * 0.89;
      const hatches = shieldRec.paints.filter((p) => {
        if (p.kind !== 'stroke' || p.path.closed || p.path.points.length !== 2) return false;
        const dx = p.path.points[1]!.x - p.path.points[0]!.x;
        const dy = p.path.points[1]!.y - p.path.points[0]!.y;
        return dx > 1 && dy < -1 && Math.abs(dx + dy) < 1e-3;
      });
      expect(hatches.length).toBe(4);
      for (const h of hatches) {
        for (const pt of h.path.points) {
          const rx = (pt.x - shieldIn.x) / innerR;
          const ry = (pt.y - shieldIn.y) / innerR;
          // Strictly in upper-left quadrant and clear of central body
          expect(rx).toBeLessThan(-0.2);
          expect(ry).toBeLessThan(-0.25);
          // Strictly inside flat-top hexagon interior
          expect(Math.abs(ry)).toBeLessThan(0.866);
          expect(Math.sqrt(3) * Math.abs(rx) + Math.abs(ry)).toBeLessThan(1.732);
        }
      }

      // 2. When Shield and Echo stack, Shield's translucent fill paints BEFORE Echo's arcs & pendingEcho diamond nodes
      const comboRec = createCanvasRecorder();
      drawUnitStatusAuras(
        comboRec.ctx,
        makeBaseInput({
          shield: 40,
          clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 2, pendingEcho: 10 },
          reducedMotion: true,
        }),
      );
      const hexFillIdx = comboRec.paints.findIndex(
        (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 6,
      );
      const echoArcIdx = comboRec.paints.findIndex(
        (p) => p.kind === 'stroke' && p.path.arcs.length === 1 && p.style.startsWith('rgba(140, 180, 236,'),
      );
      expect(hexFillIdx).toBeGreaterThanOrEqual(0);
      expect(echoArcIdx).toBeGreaterThan(hexFillIdx);

      // 3. Vulnerable primary breach chevrons point inward (`>` on left flank, `<` on right flank)
      const vulnRec = createCanvasRecorder();
      const vulnIn = makeBaseInput({ statuses: [makeStatus('vulnerable', 2)], reducedMotion: true });
      drawUnitStatusAuras(vulnRec.ctx, vulnIn);
      const primaryBreaches = vulnRec.paints.filter(
        (p) => p.kind === 'stroke' && p.style === withAlpha(PALETTE.dangerCoral, 0.96),
      );
      expect(primaryBreaches.length).toBe(2);
      for (const b of primaryBreaches) {
        const tailX = b.path.points[0]!.x;
        const tipX = b.path.points[3]!.x;
        if (tipX < vulnIn.x) {
          // Left flank `>`: tip is strictly closer to cx (larger X) than tails
          expect(tipX).toBeGreaterThan(tailX);
        } else {
          // Right flank `<`: tip is strictly closer to cx (smaller X) than tails
          expect(tipX).toBeLessThan(tailX);
        }
      }

      // 4. Charge Lock crossed bars terminate vertically inside the end lock clasps (zero overhang)
      const lockRec = createCanvasRecorder();
      drawUnitStatusAuras(
        lockRec.ctx,
        makeBaseInput({ statuses: [makeStatus('charge_lock', 1)], isFront: true, size: 128, reducedMotion: true }),
      );
      const crossedBarStroke = lockRec.paints.find(
        (p) => p.kind === 'stroke' && !p.path.closed && p.path.points.length === 4,
      )!;
      const claspRects = lockRec.paints.filter(
        (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 4,
      );
      const barMinY = Math.min(...crossedBarStroke.path.points.map((pt) => pt.y));
      const barMaxY = Math.max(...crossedBarStroke.path.points.map((pt) => pt.y));
      const endClasp = claspRects[0]!;
      const claspMinY = Math.min(...endClasp.path.points.map((pt) => pt.y));
      const claspMaxY = Math.max(...endClasp.path.points.map((pt) => pt.y));
      expect(barMinY).toBeGreaterThanOrEqual(claspMinY + 1);
      expect(barMaxY).toBeLessThanOrEqual(claspMaxY - 1);
    });

    it('keeps src/render/statusAura.ts free of pure white/black hex strings, Math.random, shadowBlur, and inline setLineDash allocations', () => {
      const src = readFileSync(resolve(process.cwd(), 'src/render/statusAura.ts'), 'utf8');
      expect(src).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
      expect(src).not.toMatch(/\bMath\.random\b/);
      expect(src).not.toMatch(/\bshadowBlur\b/);
      expect(src).not.toMatch(/setLineDash\s*\(\s*\[/);
    });
  });

  describe('6. Layer split, high-stack density budget, back-row clearance, and reducedStimulus contract', () => {
    it('splits layer="underlay" (plinth ground rings + shield backing hex) and layer="overlay" (foreground body auras only) whose paint counts sum cleanly to layer="all"', () => {
      const layers: readonly StatusAuraLayer[] = ['underlay', 'overlay', 'all'];
      expect(layers).toHaveLength(3);

      for (const isFront of [true, false]) {
        const size = isFront ? 128 : 86;
        const base = makeAllEightInput({ size, isFront, reducedMotion: true });

        const underlayRec = createCanvasRecorder();
        const overlayRec = createCanvasRecorder();
        const allRec = createCanvasRecorder();

        drawUnitStatusAuras(underlayRec.ctx, { ...base, layer: 'underlay' });
        drawUnitStatusAuras(overlayRec.ctx, { ...base, layer: 'overlay' });
        drawUnitStatusAuras(allRec.ctx, { ...base, layer: 'all' });

        assertCleanRecorder(underlayRec, `layer-underlay-${isFront ? 'front' : 'back'}`);
        assertCleanRecorder(overlayRec, `layer-overlay-${isFront ? 'front' : 'back'}`);
        assertCleanRecorder(allRec, `layer-all-${isFront ? 'front' : 'back'}`);

        // Underlay draws plinth ground rings/halos + shield hexagonal backing behind creature silhouette
        expect(underlayRec.paints.length).toBeGreaterThan(0);
        let underlayPlinthEllipses = 0;
        let underlayShieldHexes = 0;
        for (const p of underlayRec.paints) {
          if (p.path.ellipses.length === 1) {
            expect(p.path.points).toHaveLength(0);
            expect(p.path.arcs).toHaveLength(0);
            expect(p.path.quadratics).toHaveLength(0);
            expect(p.path.ellipses[0]!.x).toBeCloseTo(base.plinthX, 1);
            expect(p.path.ellipses[0]!.y).toBeCloseTo(base.plinthY, 1);
            underlayPlinthEllipses += 1;
          } else {
            expect(p.path.closed).toBe(true);
            expect(p.path.points).toHaveLength(6);
            expect(p.path.arcs).toHaveLength(0);
            expect(p.path.quadratics).toHaveLength(0);
            const avgX = p.path.points.reduce((acc, pt) => acc + pt.x, 0) / 6;
            const avgY = p.path.points.reduce((acc, pt) => acc + pt.y, 0) / 6;
            expect(avgX).toBeCloseTo(base.x, 1);
            expect(avgY).toBeCloseTo(base.y, 1);
            underlayShieldHexes += 1;
          }
        }
        expect(underlayPlinthEllipses).toBeGreaterThan(0);
        expect(underlayShieldHexes).toBe(3);

        // Overlay draws ONLY foreground body auras (0 plinth ellipses anchored at plinthY, 0 full-face closed shield hexes)
        expect(overlayRec.paints.length).toBeGreaterThan(0);
        const overlayPlinthEllipses = overlayRec.paints.filter((p) =>
          p.path.ellipses.some((e) => Math.abs(e.y - base.plinthY) < 1),
        );
        expect(overlayPlinthEllipses).toHaveLength(0);
        const overlayClosedHexes = overlayRec.paints.filter(
          (p) => p.path.closed && p.path.points.length === 6,
        );
        expect(overlayClosedHexes).toHaveLength(0);

        // Underlay + Overlay paint counts sum cleanly to layer="all"
        expect(underlayRec.paints.length + overlayRec.paints.length).toBe(allRec.paints.length);
      }

      // Overlay-only statuses (without shield/plinth auras) emit 0 ops when layer="underlay"
      const overlayOnlyUnderlay = createCanvasRecorder();
      drawUnitStatusAuras(
        overlayOnlyUnderlay.ctx,
        makeBaseInput({
          weakness: 2,
          statuses: [makeStatus('vulnerable', 2), makeStatus('charge_lock', 1)],
          layer: 'underlay',
        }),
      );
      expect(overlayOnlyUnderlay.paints).toHaveLength(0);
      expect(overlayOnlyUnderlay.saveCount()).toBe(0);

      // Shield renders hexagonal crystal backing in layer="underlay"
      const shieldUnderlay = createCanvasRecorder();
      drawUnitStatusAuras(
        shieldUnderlay.ctx,
        makeBaseInput({
          shield: 30,
          layer: 'underlay',
        }),
      );
      expect(shieldUnderlay.paints).toHaveLength(3);
      expect(shieldUnderlay.saveCount()).toBe(1);

      // sealSlow-only unit emits 0 ops when layer="overlay"
      const plinthOnlyOverlay = createCanvasRecorder();
      drawUnitStatusAuras(
        plinthOnlyOverlay.ctx,
        makeBaseInput({
          clanTelemetry: { ...ZERO_TELEMETRY, sealSlow: 2 },
          layer: 'overlay',
        }),
      );
      expect(plinthOnlyOverlay.paints).toHaveLength(0);
      expect(plinthOnlyOverlay.saveCount()).toBe(0);
    });

    it('keeps 8-status stack bounded strictly in (35, 70] paint ops and preserves back-row plinth & crown clearance', () => {
      const maxStacksAllEight = makeBaseInput({
        shield: 100,
        maxHp: 100,
        weakness: 5,
        clanTelemetry: {
          ...ZERO_TELEMETRY,
          corrodeStacks: 5,
          corrodeDefShred: 10,
          corrodeEotDamage: 20,
          sealStacks: 5,
          sealSlow: 3,
          echoStacks: 5,
          pendingEcho: 24,
          emberStacks: 5,
          emberBonusPct: 60,
        },
        statuses: [makeStatus('vulnerable', 5), makeStatus('charge_lock', 2)],
      });

      for (const [label, input] of [
        ['all-8-front', makeAllEightInput({ size: 128, isFront: true })],
        ['all-8-back', makeAllEightInput({ size: 84, isFront: false, y: 334 })],
        ['max-8-front', { ...maxStacksAllEight, size: 128, isFront: true }],
        ['max-8-back', { ...maxStacksAllEight, size: 84, isFront: false, y: 334, plinthY: 334 + 84 * 0.37 }],
        ['all-8-reducedMotion', makeAllEightInput({ size: 128, isFront: true, reducedMotion: true })],
      ] as const) {
        const rec = createCanvasRecorder();
        drawUnitStatusAuras(rec.ctx, input);
        assertCleanRecorder(rec, label);
        expect(rec.paints.length, `${label}: keep signature density > 35`).toBeGreaterThan(35);
        expect(rec.paints.length, `${label}: stay strictly bounded <= 70`).toBeLessThanOrEqual(70);
      }

      // Back-row plinth clearance: size=84, isFront=false, y=334 -> sealSlow shackle bottom edge <= 379.5 (>= 4.5px above pillY=384)
      const backInput = makeBaseInput({
        size: 84,
        isFront: false,
        x: 640,
        y: 334,
        plinthX: 640,
        plinthY: 334 + 84 * 0.37,
        weakness: 5,
        clanTelemetry: {
          ...ZERO_TELEMETRY,
          emberStacks: 3,
          corrodeStacks: 3,
          sealStacks: 4,
          sealSlow: 2,
        },
        reducedMotion: true,
      });
      const backPlinthRec = createCanvasRecorder();
      drawUnitStatusAuras(backPlinthRec.ctx, { ...backInput, layer: 'underlay' });
      assertCleanRecorder(backPlinthRec, 'back-row-plinth-clearance');

      const shackleStrokes = backPlinthRec.paints.filter(
        (p) => p.kind === 'stroke' && p.lineDash.length > 0 && p.path.ellipses.length === 1,
      );
      expect(shackleStrokes.length).toBeGreaterThanOrEqual(2);
      for (const p of backPlinthRec.paints) {
        const e = p.path.ellipses[0]!;
        const halfStroke = p.kind === 'stroke' ? p.lineWidth * 0.5 : 0;
        const bottomEdge = e.y + e.ry + halfStroke;
        expect(bottomEdge, 'plinth bottom edge must clear back-row mini plate pillY=384').toBeLessThanOrEqual(
          379.5,
        );
      }

      // Back-row upper weakness crown stays compact below slot-0 badge clearance
      const backCrownRec = createCanvasRecorder();
      drawUnitStatusAuras(
        backCrownRec.ctx,
        makeBaseInput({
          size: 84,
          isFront: false,
          x: 640,
          y: 334,
          weakness: 5,
          reducedMotion: true,
        }),
      );
      assertCleanRecorder(backCrownRec, 'back-row-crown-clearance');
      let minCrownY = Number.POSITIVE_INFINITY;
      for (const p of backCrownRec.paints) {
        for (const pt of p.path.points) {
          if (pt.y < minCrownY) minCrownY = pt.y;
        }
        for (const e of p.path.ellipses) {
          const topY = e.y - e.ry;
          if (topY < minCrownY) minCrownY = topY;
        }
      }
      expect(minCrownY).toBeGreaterThanOrEqual(334 - 35);
    });

    it('freezes all animation deterministically when reducedStimulus=true even if reducedMotion=false (OS prefers-reduced-motion contract)', () => {
      const times = [0, 0.17, 0.83, 4.12, 19.7, -3.4];
      let baseline: string[] | null = null;
      let stimulusAllEightPaintCount = 0;

      for (const t of times) {
        const rec = createCanvasRecorder();
        drawUnitStatusAuras(
          rec.ctx,
          makeAllEightInput({
            animTimeSec: t,
            reducedMotion: false,
            reducedStimulus: true,
          }),
        );
        assertCleanRecorder(rec, `reducedStimulus-t=${t}`);
        expect(rec.paints.length).toBeGreaterThan(35);
        expect(rec.paints.length).toBeLessThanOrEqual(70);
        stimulusAllEightPaintCount = rec.paints.length;

        if (baseline === null) {
          baseline = rec.opLog;
        } else {
          expect(rec.opLog, `reducedStimulus frame drift at animTimeSec=${t}`).toEqual(baseline);
        }
      }

      // Every individual animated status is also 100% static under reducedStimulus=true, reducedMotion=false
      const singleCases: ReadonlyArray<Partial<UnitStatusAuraInput>> = [
        { shield: 30 },
        { weakness: 4 },
        { clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 3 } },
        { clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 3, emberBonusPct: 18 } },
        { clanTelemetry: { ...ZERO_TELEMETRY, sealStacks: 4, sealSlow: 2 } },
        { clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 2, pendingEcho: 8 } },
        { statuses: [makeStatus('vulnerable', 2)] },
        { statuses: [makeStatus('charge_lock', 1)] },
      ];
      for (const ov of singleCases) {
        const rec0 = createCanvasRecorder();
        const rec1 = createCanvasRecorder();
        drawUnitStatusAuras(
          rec0.ctx,
          makeBaseInput({ ...ov, animTimeSec: 0.1, reducedMotion: false, reducedStimulus: true }),
        );
        drawUnitStatusAuras(
          rec1.ctx,
          makeBaseInput({ ...ov, animTimeSec: 6.7, reducedMotion: false, reducedStimulus: true }),
        );
        assertCleanRecorder(rec0, 'single-stimulus-0');
        assertCleanRecorder(rec1, 'single-stimulus-1');
        expect(rec0.paints.length).toBeGreaterThan(0);
        expect(rec0.opLog).toEqual(rec1.opLog);
      }

      // Heavy multi-status stack with reducedMotion=true trims ambient debris vs reducedStimulus-only
      const rmRec = createCanvasRecorder();
      drawUnitStatusAuras(rmRec.ctx, makeAllEightInput({ animTimeSec: 0.5, reducedMotion: true }));
      assertCleanRecorder(rmRec, 'all-8-reducedMotion-declutter');
      expect(rmRec.paints.length).toBeLessThan(stimulusAllEightPaintCount);
      expect(rmRec.paints.length).toBeGreaterThan(35);
    });

    it('applies R1 P2 polish: miter join on pendingEcho diamonds, non-duplicate closed ellipse fallback, and Array.isArray statuses guard', () => {
      // pendingEcho diamond nodes stroke with lineJoin === 'miter'
      const echoRec = createCanvasRecorder();
      drawUnitStatusAuras(
        echoRec.ctx,
        makeBaseInput({ clanTelemetry: { ...ZERO_TELEMETRY, echoStacks: 2, pendingEcho: 10 }, reducedMotion: true }),
      );
      const diamondStrokes = echoRec.paints.filter(
        (p) => p.kind === 'stroke' && p.path.closed && p.path.points.length === 4,
      );
      expect(diamondStrokes.length).toBe(4);
      for (const ds of diamondStrokes) {
        expect(ds.lineJoin).toBe('miter');
      }

      // Closed ellipse fallback (omitEllipse) emits 18 distinct vertices without duplicating the start vertex
      const fallbackRec = createCanvasRecorder({ omitEllipse: true });
      drawUnitStatusAuras(
        fallbackRec.ctx,
        makeBaseInput({ clanTelemetry: { ...ZERO_TELEMETRY, sealSlow: 2 }, reducedMotion: true }),
      );
      const closedFallbacks = fallbackRec.paints.filter((p) => p.path.closed && p.path.points.length > 10);
      expect(closedFallbacks.length).toBe(2);
      for (const fb of closedFallbacks) {
        expect(fb.path.points).toHaveLength(18);
      }

      // Non-array string statuses passed at runtime are safely rejected by Array.isArray guard
      const badStatuses = 'corrode' as unknown as readonly StatusEffectView[];
      expect(hasVisibleStatusAura({ shield: 0, weakness: 0, statuses: badStatuses })).toBe(false);
      const badRec = createCanvasRecorder();
      drawUnitStatusAuras(badRec.ctx, makeBaseInput({ statuses: badStatuses }));
      expect(badRec.paints).toHaveLength(0);
    });
  });

  describe('7. RedTeam 8d9efd84 reduced-stimulus restraint & 3-status clarity fixes', () => {
    it('attenuates frozen acid droplets, venom bubbles, diamond cinders, and flame tongues in calmMotion (both reducedMotion and reducedStimulus) below normal sine average (~0.63)', () => {
      for (const mode of [
        { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
        { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
      ] as const) {
        // 1. Corrode single status: frozen droplets <= 0.55 and frozen bubbles <= 0.55 (still readable >= 0.40)
        const corrRec = createCanvasRecorder();
        drawUnitStatusAuras(
          corrRec.ctx,
          makeBaseInput({
            clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 3 },
            reducedMotion: mode.reducedMotion,
            reducedStimulus: mode.reducedStimulus,
          }),
        );
        assertCleanRecorder(corrRec, `${mode.label}-corrode`);
        const drops = corrRec.paints.filter((p) => p.kind === 'fill' && p.path.quadratics.length === 4);
        const bubbles = corrRec.paints.filter(
          (p) =>
            p.kind === 'stroke' &&
            p.path.arcs.length === 1 &&
            Math.abs(p.path.arcs[0]!.end - p.path.arcs[0]!.start - Math.PI * 2) < 1e-4,
        );
        expect(drops.length).toBe(3);
        expect(bubbles.length).toBe(3);
        for (const d of drops) {
          const a = extractAlpha(d.style);
          expect(a, `${mode.label} drop alpha`).toBeLessThanOrEqual(0.55);
          expect(a, `${mode.label} drop readable`).toBeGreaterThanOrEqual(0.4);
        }
        for (const b of bubbles) {
          const a = extractAlpha(b.style);
          expect(a, `${mode.label} bubble alpha`).toBeLessThanOrEqual(0.55);
          expect(a, `${mode.label} bubble readable`).toBeGreaterThanOrEqual(0.4);
        }

        // 2. Ember single status: frozen flame tongues <= 0.60 and frozen cinders <= 0.55
        const emberRec = createCanvasRecorder();
        drawUnitStatusAuras(
          emberRec.ctx,
          makeBaseInput({
            clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 3, emberBonusPct: 24 },
            reducedMotion: mode.reducedMotion,
            reducedStimulus: mode.reducedStimulus,
          }),
        );
        assertCleanRecorder(emberRec, `${mode.label}-ember`);
        const outerFlames = emberRec.paints.filter(
          (p) => p.kind === 'fill' && p.path.quadratics.length === 3,
        );
        const innerFlames = emberRec.paints.filter(
          (p) => p.kind === 'fill' && p.path.quadratics.length === 2,
        );
        const cinders = emberRec.paints.filter(
          (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 4,
        );
        expect(outerFlames.length).toBe(3);
        expect(innerFlames.length).toBe(3);
        expect(cinders.length).toBe(3);
        for (const f of outerFlames) {
          const a = extractAlpha(f.style);
          expect(a, `${mode.label} outer flame alpha`).toBeLessThanOrEqual(0.58);
          expect(a, `${mode.label} outer flame readable`).toBeGreaterThanOrEqual(0.45);
        }
        for (const f of innerFlames) {
          const a = extractAlpha(f.style);
          expect(a, `${mode.label} inner flame alpha`).toBeLessThanOrEqual(0.6);
          expect(a, `${mode.label} inner flame readable`).toBeGreaterThanOrEqual(0.45);
        }
        for (const c of cinders) {
          const a = extractAlpha(c.style);
          expect(a, `${mode.label} cinder alpha`).toBeLessThanOrEqual(0.55);
          expect(a, `${mode.label} cinder readable`).toBeGreaterThanOrEqual(0.4);
        }
      }
    });

    it('trims ambient debris under calmMotion (including reducedStimulus) at activeCount >= 2 and preserves reducedMotion < reducedStimulus < normal ordering on all-8 stacks', () => {
      // 2-status combo: corrode + ember
      const twoNormal = createCanvasRecorder();
      const twoStimulus = createCanvasRecorder();
      const twoReduced = createCanvasRecorder();

      const twoBase = makeBaseInput({
        clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 3, emberStacks: 3, emberBonusPct: 24 },
      });
      drawUnitStatusAuras(twoNormal.ctx, { ...twoBase, reducedMotion: false, reducedStimulus: false });
      drawUnitStatusAuras(twoStimulus.ctx, { ...twoBase, reducedMotion: false, reducedStimulus: true });
      drawUnitStatusAuras(twoReduced.ctx, { ...twoBase, reducedMotion: true, reducedStimulus: false });

      assertCleanRecorder(twoNormal, 'two-normal');
      assertCleanRecorder(twoStimulus, 'two-reducedStimulus');
      assertCleanRecorder(twoReduced, 'two-reducedMotion');

      // Both reducedStimulus and reducedMotion emit visibly calmer auras (strictly fewer paint ops & 0 ambient cinders)
      expect(twoStimulus.paints.length).toBeLessThan(twoNormal.paints.length);
      expect(twoReduced.paints.length).toBeLessThan(twoNormal.paints.length);

      const cindersNormal = twoNormal.paints.filter(
        (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 4,
      );
      const cindersStimulus = twoStimulus.paints.filter(
        (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 4,
      );
      expect(cindersNormal.length).toBeGreaterThanOrEqual(2);
      expect(cindersStimulus.length).toBe(0);

      // All-8 stack: reducedMotion < reducedStimulus < normal, and all <= 64 paint ops
      const allNormal = createCanvasRecorder();
      const allStimulus = createCanvasRecorder();
      const allReduced = createCanvasRecorder();
      drawUnitStatusAuras(allNormal.ctx, makeAllEightInput({ reducedMotion: false, reducedStimulus: false }));
      drawUnitStatusAuras(allStimulus.ctx, makeAllEightInput({ reducedMotion: false, reducedStimulus: true }));
      drawUnitStatusAuras(allReduced.ctx, makeAllEightInput({ reducedMotion: true, reducedStimulus: false }));

      expect(allNormal.paints.length).toBeLessThanOrEqual(64);
      expect(allStimulus.paints.length).toBeLessThan(allNormal.paints.length);
      expect(allReduced.paints.length).toBeLessThan(allStimulus.paints.length);
      expect(allReduced.paints.length).toBeGreaterThan(35);
    });

    it('activates dense compression at activeCount >= 3 and softens chest-crossing charge_lock bar/clasp alpha on common 3-status stacks', () => {
      // 1. Common 3-status stack: shield + ember + charge_lock
      const threeLockRec = createCanvasRecorder();
      drawUnitStatusAuras(
        threeLockRec.ctx,
        makeBaseInput({
          shield: 40,
          maxHp: 100,
          clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 3 },
          statuses: [makeStatus('charge_lock', 1)],
          reducedMotion: false,
        }),
      );
      assertCleanRecorder(threeLockRec, 'three-shield-ember-chargelock');

      // Shield in dense 3-status mode omits the 6 vertex crystal diamond fills
      const shieldSoloRec = createCanvasRecorder();
      drawUnitStatusAuras(shieldSoloRec.ctx, makeBaseInput({ shield: 40, maxHp: 100 }));
      const soloDiamonds = shieldSoloRec.paints.filter(
        (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 4,
      );
      expect(soloDiamonds.length).toBe(6);

      // Only ember's 2 dense cinders (not 6 shield diamonds!) appear as 4-vertex closed non-clasp fills
      const threeDiamondsAndClasps = threeLockRec.paints.filter(
        (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 4,
      );
      // In dense mode: clasps are batched into 1 single path (12 points), so only the 2 cinders have length === 4!
      expect(threeDiamondsAndClasps.length).toBe(2);

      // Chest-crossing charge_lock bars (4-point unclosed strokes) and batched clasps are softened (<= 0.80 alpha)
      const soloLockRec = createCanvasRecorder();
      drawUnitStatusAuras(
        soloLockRec.ctx,
        makeBaseInput({ statuses: [makeStatus('charge_lock', 1)], reducedMotion: false }),
      );
      const soloBarStrokes = soloLockRec.paints.filter(
        (p) => p.kind === 'stroke' && !p.path.closed && p.path.points.length === 4,
      );
      const denseBarStrokes = threeLockRec.paints.filter(
        (p) =>
          p.kind === 'stroke' &&
          !p.path.closed &&
          p.path.points.length === 4 &&
          p.path.points[0]!.y > 320,
      );
      expect(soloBarStrokes).toHaveLength(3);
      expect(denseBarStrokes).toHaveLength(3);
      for (let i = 0; i < 3; i += 1) {
        expect(extractAlpha(denseBarStrokes[i]!.style)).toBeLessThan(
          extractAlpha(soloBarStrokes[i]!.style),
        );
        expect(extractAlpha(denseBarStrokes[i]!.style)).toBeLessThanOrEqual(0.78);
      }

      // Batched clasps (12 points = 3 square subpaths) softened <= 0.80 alpha & 3 compact rivets instead of 5
      const denseClaspFill = threeLockRec.paints.find(
        (p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 12,
      );
      expect(denseClaspFill).toBeDefined();
      expect(extractAlpha(denseClaspFill!.style)).toBeLessThanOrEqual(0.8);

      const denseRivets = threeLockRec.paints.filter(
        (p) => p.kind === 'fill' && p.path.arcs.length === 1,
      );
      expect(denseRivets).toHaveLength(3);

      // 2. Common 3-status stack: corrode + ember + vulnerable compresses cleanly (drops vulnerable outer echo chevrons & corrode droplet cap <= 2)
      const threeDebuffRec = createCanvasRecorder();
      drawUnitStatusAuras(
        threeDebuffRec.ctx,
        makeBaseInput({
          clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 4, emberStacks: 3 },
          statuses: [makeStatus('vulnerable', 2)],
        }),
      );
      assertCleanRecorder(threeDebuffRec, 'three-corrode-ember-vulnerable');
      const corrodeDrops = threeDebuffRec.paints.filter(
        (p) => p.kind === 'fill' && p.path.quadratics.length === 4,
      );
      expect(corrodeDrops.length).toBe(2);
      // Vulnerable outer echo chevrons (3-point open strokes) omitted in dense 3-status stacks
      const vulnOuterEchoes = threeDebuffRec.paints.filter(
        (p) => p.kind === 'stroke' && !p.path.closed && p.path.points.length === 3,
      );
      expect(vulnOuterEchoes.length).toBe(0);
    });

    it('[P2-1] keeps ember cinders below cy - 0.40*r (clear of drawWeaknessCrown on front & back units) and skips cinders when veryDense (4+ statuses)', () => {
      const amberRgb = hexToRgb(PALETTE.amberBright);
      const emberRgb = hexToRgb(PALETTE.clanEmber);
      const isEmberCinderFill = (p: RecordedPaint): boolean => {
        if (p.kind !== 'fill' || !p.path.closed || p.path.points.length !== 4) {
          return false;
        }
        return (
          p.style.includes(`${amberRgb.r}, ${amberRgb.g}, ${amberRgb.b}`) ||
          p.style.includes(`${emberRgb.r}, ${emberRgb.g}, ${emberRgb.b}`) ||
          p.style.toLowerCase() === PALETTE.amberBright.toLowerCase() ||
          p.style.toLowerCase() === PALETTE.clanEmber.toLowerCase()
        );
      };

      // 1. Sweep full animation cycle on front (128px) and back (86px) units with ember + weakness (2-status & 3-status)
      for (const { label, size, isFront } of [
        { label: 'front', size: 128, isFront: true },
        { label: 'back', size: 86, isFront: false },
      ]) {
        const cy = 320;
        const r = size * 0.46;
        const maxAllowedCenterY = cy - r * 0.4;
        const crownBaseY = cy - r * (isFront ? 0.72 : 0.6);
        let sawAnyCinder = false;

        for (let k = 0; k < 24; k += 1) {
          const animTimeSec = k / 17;
          const rec = createCanvasRecorder();
          drawUnitStatusAuras(
            rec.ctx,
            makeBaseInput({
              x: 420,
              y: cy,
              size,
              isFront,
              weakness: 4,
              clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 5, emberBonusPct: 48 },
              animTimeSec,
              reducedMotion: false,
              reducedStimulus: false,
            }),
          );
          assertCleanRecorder(rec, `ember-weakness-${label}-k=${k}`);

          const cinders = rec.paints.filter(isEmberCinderFill);
          expect(cinders.length, `${label} k=${k}: 2-status ember must still emit cinders`).toBeGreaterThanOrEqual(2);
          for (const c of cinders) {
            sawAnyCinder = true;
            const ys = c.path.points.map((pt) => pt.y);
            const minY = Math.min(...ys);
            const maxY = Math.max(...ys);
            const centerY = (minY + maxY) * 0.5;
            expect(
              centerY,
              `${label} k=${k}: cinder center ey=${centerY.toFixed(2)} crossed above cy - 0.40*r (${maxAllowedCenterY.toFixed(2)})`,
            ).toBeGreaterThanOrEqual(maxAllowedCenterY - 1e-4);
            expect(
              minY,
              `${label} k=${k}: cinder top vertex minY=${minY.toFixed(2)} rose too close to weakness crown (${crownBaseY.toFixed(2)})`,
            ).toBeGreaterThan(crownBaseY + r * 0.15);
          }
        }
        expect(sawAnyCinder).toBe(true);
      }

      // 2. veryDense (activeCount >= 4): skips ember cinders completely even in normal motion while keeping 2 flame tongues
      for (const [label, input] of [
        [
          '4-status-normal',
          makeBaseInput({
            weakness: 3,
            clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 4, emberBonusPct: 36, corrodeStacks: 3 },
            statuses: [makeStatus('vulnerable', 2)],
            reducedMotion: false,
            reducedStimulus: false,
          }),
        ],
        [
          'all-8-normal',
          makeAllEightInput({ reducedMotion: false, reducedStimulus: false }),
        ],
      ] as const) {
        const rec = createCanvasRecorder();
        drawUnitStatusAuras(rec.ctx, input);
        assertCleanRecorder(rec, label);
        const cinders = rec.paints.filter(isEmberCinderFill);
        expect(cinders.length, `${label}: veryDense must skip ember cinders`).toBe(0);
        const outerFlames = rec.paints.filter(
          (p) => p.kind === 'fill' && p.path.quadratics.length === 3,
        );
        expect(outerFlames.length, `${label}: veryDense still keeps 2 ember flame tongues`).toBe(2);
      }
    });
  });
});
