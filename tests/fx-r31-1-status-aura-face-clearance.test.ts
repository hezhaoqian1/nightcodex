import { describe, expect, it } from 'vitest';
import { hexToRgb, PALETTE } from '../src/render/palette';
import {
  drawUnitStatusAuras,
  type StatusAuraLayer,
  type UnitStatusAuraInput,
} from '../src/render/statusAura';
import type { StatusEffectView, UnitClanTelemetryView } from '../src/ui/viewModel';

interface Point {
  readonly x: number;
  readonly y: number;
}

interface QuadraticCurveOp {
  readonly start: Point;
  readonly cpx: number;
  readonly cpy: number;
  readonly x: number;
  readonly y: number;
}

interface ArcOp {
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly start: number;
  readonly end: number;
}

interface RecordedPath {
  readonly points: readonly Point[];
  readonly quadratics: readonly QuadraticCurveOp[];
  readonly arcs: readonly ArcOp[];
  readonly closed: boolean;
}

interface RecordedPaint {
  readonly kind: 'fill' | 'stroke';
  readonly style: string;
  readonly lineWidth: number;
  readonly lineDash: readonly number[];
  readonly path: RecordedPath;
}

interface ClearanceRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opLog: string[];
  readonly paints: RecordedPaint[];
  readonly nonFiniteViolations: string[];
  readonly domainViolations: string[];
  readonly saveDepth: () => number;
  readonly saveCount: () => number;
  readonly restoreCount: () => number;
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

function isLockedPaletteColor(style: string): boolean {
  const s = style.trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) {
    const { r, g, b } = hexToRgb(s);
    return ALLOWED_PALETTE_RGBS.has(`${r},${g},${b}`);
  }
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*[0-9.]+)?\s*\)$/i.exec(s);
  return m !== null && ALLOWED_PALETTE_RGBS.has(`${m[1]},${m[2]},${m[3]}`);
}

function matchesPaletteHex(style: string, hex: string): boolean {
  const { r, g, b } = hexToRgb(hex);
  const s = style.trim().toLowerCase();
  if (s === hex.toLowerCase()) {
    return true;
  }
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*[0-9.]+)?\s*\)$/i.exec(s);
  return m !== null && Number(m[1]) === r && Number(m[2]) === g && Number(m[3]) === b;
}

function isFullCircleArc(arc: ArcOp): boolean {
  return Math.abs(arc.end - arc.start - Math.PI * 2) < 1e-4;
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
    reducedStimulus: overrides.reducedStimulus ?? false,
    layer: overrides.layer,
  };
}

function createRecorder(options?: { readonly omitQuadraticCurveTo?: boolean }): ClearanceRecorder {
  const opLog: string[] = [];
  const paints: RecordedPaint[] = [];
  const nonFiniteViolations: string[] = [];
  const domainViolations: string[] = [];

  let saves = 0;
  let restores = 0;
  let depth = 0;

  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let miterLimit = 10;
  let globalAlpha = 1;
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
  let quadratics: QuadraticCurveOp[] = [];
  let arcs: ArcOp[] = [];
  let closed = false;
  let cursor: Point = { x: 0, y: 0 };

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
    points: points.slice(),
    quadratics: quadratics.slice(),
    arcs: arcs.slice(),
    closed,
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
      if (v <= 0) domainViolations.push(`lineWidth<=0:${v}`);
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
      if (v < 0 || v > 1) domainViolations.push(`globalAlpha:${v}`);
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
      points = [];
      quadratics = [];
      arcs = [];
      closed = false;
      opLog.push('beginPath');
    },
    closePath() {
      closed = true;
      opLog.push('closePath');
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      const pt = { x, y };
      points.push(pt);
      cursor = pt;
      opLog.push(`moveTo(${fmt(x)},${fmt(y)})`);
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      const pt = { x, y };
      points.push(pt);
      cursor = pt;
      opLog.push(`lineTo(${fmt(x)},${fmt(y)})`);
    },
    arc(x: number, y: number, r: number, start: number, end: number) {
      checkFinite('arc', [x, y, r, start, end]);
      if (r < 0) domainViolations.push(`arc-r:${r}`);
      arcs.push({ x, y, r, start, end });
      opLog.push(`arc(${fmt(x)},${fmt(y)},${fmt(r)},${fmt(start)},${fmt(end)})`);
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      start: number,
      end: number,
    ) {
      checkFinite('ellipse', [x, y, rx, ry, rot, start, end]);
      if (rx < 0 || ry < 0) domainViolations.push(`ellipse-r:${rx},${ry}`);
      opLog.push(`ellipse(${fmt(x)},${fmt(y)},${fmt(rx)},${fmt(ry)},${fmt(start)},${fmt(end)})`);
    },
    setLineDash(segs: number[]) {
      checkFinite('setLineDash', segs);
      lineDash = segs.slice();
      opLog.push(`setLineDash(${segs.join(',')})`);
    },
    getLineDash() {
      return lineDash.slice();
    },
    fill() {
      paints.push({
        kind: 'fill',
        style: fillStyle,
        lineWidth,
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
        lineDash: lineDash.slice(),
        path: snapshotPath(),
      });
      opLog.push(`stroke(${strokeStyle},lw=${fmt(lineWidth)},dash=${lineDash.join(':')})`);
    },
  };

  if (!options?.omitQuadraticCurveTo) {
    ctxObj.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      quadratics.push({ start: cursor, cpx, cpy, x, y });
      cursor = { x, y };
      opLog.push(`quadTo(${fmt(cpx)},${fmt(cpy)},${fmt(x)},${fmt(y)})`);
    };
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    opLog,
    paints,
    nonFiniteViolations,
    domainViolations,
    saveDepth: () => depth,
    saveCount: () => saves,
    restoreCount: () => restores,
  };
}

function assertCleanRecorder(rec: ClearanceRecorder, label: string): void {
  expect(rec.saveDepth(), `${label}: unbalanced save/restore`).toBe(0);
  expect(rec.saveCount(), `${label}: saveCount === restoreCount`).toBe(rec.restoreCount());
  expect(rec.nonFiniteViolations, `${label}: non-finite values`).toEqual([]);
  expect(rec.domainViolations, `${label}: domain violations`).toEqual([]);
  for (const p of rec.paints) {
    expect(isLockedPaletteColor(p.style), `${label}: non-PALETTE color ${p.style}`).toBe(true);
  }
}

function evalQuadratic(q: QuadraticCurveOp, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * q.start.x + 2 * u * t * q.cpx + t * t * q.x,
    y: u * u * q.start.y + 2 * u * t * q.cpy + t * t * q.y,
  };
}

const UNIT_GEOMETRIES = [
  { label: 'front-128', size: 128, isFront: true },
  { label: 'back-86', size: 86, isFront: false },
  { label: 'back-84', size: 84, isFront: false },
  { label: 'boss-160', size: 160, isFront: true },
] as const;

const MOTION_MODES = [
  { label: 'normal', reducedMotion: false, reducedStimulus: false },
  { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
  { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
] as const;

describe('[R31-1][P1] statusAura creature face core (> 0.75 * r) clearance for Ember & Corrode', () => {
  it('keeps all Ember diamond cinders strictly in bilateral outer lanes (|ex - cx| >= 0.76*r, hypot >= 0.76*r, vertices > 0.75*r) across stacks 1..5, bonusPct-only, all phases, sizes & calm modes', () => {
    const emberConfigs: ReadonlyArray<{
      readonly label: string;
      readonly emberStacks: number;
      readonly emberBonusPct: number;
      readonly expectedCinders: number;
    }> = [
      { label: 'stacks=1', emberStacks: 1, emberBonusPct: 0, expectedCinders: 2 },
      { label: 'stacks=2', emberStacks: 2, emberBonusPct: 0, expectedCinders: 2 },
      { label: 'stacks=3', emberStacks: 3, emberBonusPct: 24, expectedCinders: 3 },
      { label: 'stacks=4', emberStacks: 4, emberBonusPct: 36, expectedCinders: 4 },
      { label: 'stacks=5', emberStacks: 5, emberBonusPct: 60, expectedCinders: 5 },
      { label: 'bonusPct-only-36', emberStacks: 0, emberBonusPct: 36, expectedCinders: 3 },
      { label: 'bonusPct-only-60', emberStacks: 0, emberBonusPct: 60, expectedCinders: 5 },
    ];

    for (const geom of UNIT_GEOMETRIES) {
      const r = geom.size * 0.46;
      const faceCoreR = 0.75 * r;
      const minCenterClearance = 0.76 * r;
      const maxOffsetX = geom.size * 0.9;
      const maxOffsetY = geom.size * 0.95;

      for (const cfg of emberConfigs) {
        for (const mode of MOTION_MODES) {
          const phaseCount = mode.reducedMotion || mode.reducedStimulus ? 2 : 20;
          for (let k = 0; k < phaseCount; k += 1) {
            const animTimeSec = k * 0.19;
            const input = makeInput({
              size: geom.size,
              isFront: geom.isFront,
              clanTelemetry: {
                ...ZERO_TELEMETRY,
                emberStacks: cfg.emberStacks,
                emberBonusPct: cfg.emberBonusPct,
              },
              animTimeSec,
              reducedMotion: mode.reducedMotion,
              reducedStimulus: mode.reducedStimulus,
              layer: 'overlay',
            });
            const rec = createRecorder();
            drawUnitStatusAuras(rec.ctx, input);
            assertCleanRecorder(rec, `cinder-${geom.label}-${cfg.label}-${mode.label}-k=${k}`);

            const cinders = rec.paints.filter(
              (p) =>
                p.kind === 'fill' &&
                p.path.closed &&
                p.path.points.length === 4 &&
                (matchesPaletteHex(p.style, PALETTE.amberBright) ||
                  matchesPaletteHex(p.style, PALETTE.clanEmber)),
            );
            expect(
              cinders,
              `${geom.label} ${cfg.label} ${mode.label}: expected ${cfg.expectedCinders} diamond cinders`,
            ).toHaveLength(cfg.expectedCinders);

            for (let ci = 0; ci < cinders.length; ci += 1) {
              const pts = cinders[ci]!.path.points;
              const xs = pts.map((pt) => pt.x);
              const ys = pts.map((pt) => pt.y);
              const ex = (Math.min(...xs) + Math.max(...xs)) * 0.5;
              const ey = (Math.min(...ys) + Math.max(...ys)) * 0.5;

              expect(
                Math.abs(ex - input.x),
                `${geom.label} ${cfg.label} ${mode.label} k=${k} cinder[${ci}]: |ex - cx|=${Math.abs(ex - input.x).toFixed(2)} < 0.76*r (${minCenterClearance.toFixed(2)})`,
              ).toBeGreaterThanOrEqual(minCenterClearance);

              const centerDist = Math.hypot(ex - input.x, ey - input.y);
              expect(
                centerDist,
                `${geom.label} ${cfg.label} ${mode.label} k=${k} cinder[${ci}]: center dist=${centerDist.toFixed(2)} < 0.76*r`,
              ).toBeGreaterThanOrEqual(minCenterClearance);

              // Preserve [P2-1] crown clearance floor (ey >= cy - 0.40 * r)
              expect(ey).toBeGreaterThanOrEqual(input.y - r * 0.4 - 1e-4);

              for (const pt of pts) {
                const vDist = Math.hypot(pt.x - input.x, pt.y - input.y);
                expect(
                  vDist,
                  `${geom.label} ${cfg.label} ${mode.label} k=${k} cinder[${ci}]: vertex dist=${vDist.toFixed(2)} <= 0.75*r (${faceCoreR.toFixed(2)})`,
                ).toBeGreaterThan(faceCoreR);
                expect(Math.abs(pt.x - input.x)).toBeLessThanOrEqual(maxOffsetX);
                expect(Math.abs(pt.y - input.y)).toBeLessThanOrEqual(maxOffsetY);
              }
            }
          }
        }
      }
    }
  });

  it('keeps all Ember flame tongues (primary i=0,1 and outer secondary i=2,3) tips, control points, curve samples & fallback polylines outside 0.75*r face core within local bounds', () => {
    for (const geom of UNIT_GEOMETRIES) {
      const r = geom.size * 0.46;
      const faceCoreR = 0.75 * r;
      const maxOffsetX = geom.size * 0.9;
      const maxOffsetY = geom.size * 0.95;

      for (const emberStacks of [1, 2, 3, 4, 5] as const) {
        const expectedTongues = Math.min(4, Math.max(2, emberStacks));
        for (const mode of MOTION_MODES) {
          const phaseCount = mode.reducedMotion || mode.reducedStimulus ? 2 : 20;
          for (let k = 0; k < phaseCount; k += 1) {
            const animTimeSec = k * 0.17;
            const input = makeInput({
              size: geom.size,
              isFront: geom.isFront,
              clanTelemetry: { ...ZERO_TELEMETRY, emberStacks },
              animTimeSec,
              reducedMotion: mode.reducedMotion,
              reducedStimulus: mode.reducedStimulus,
              layer: 'overlay',
            });
            const rec = createRecorder();
            drawUnitStatusAuras(rec.ctx, input);
            assertCleanRecorder(rec, `flame-${geom.label}-s=${emberStacks}-${mode.label}-k=${k}`);

            const outerFlames = rec.paints.filter(
              (p) => p.kind === 'fill' && p.path.quadratics.length === 3,
            );
            const innerFlames = rec.paints.filter(
              (p) => p.kind === 'fill' && p.path.quadratics.length === 2,
            );
            expect(outerFlames).toHaveLength(expectedTongues);
            expect(innerFlames).toHaveLength(expectedTongues);

            for (const fl of [...outerFlames, ...innerFlames]) {
              for (const pt of fl.path.points) {
                const d = Math.hypot(pt.x - input.x, pt.y - input.y);
                expect(
                  d,
                  `${geom.label} s=${emberStacks} ${mode.label} k=${k}: flame base vertex dist=${d.toFixed(2)} < 0.75*r (${faceCoreR.toFixed(2)})`,
                ).toBeGreaterThanOrEqual(faceCoreR);
                expect(Math.abs(pt.x - input.x)).toBeLessThanOrEqual(maxOffsetX);
                expect(Math.abs(pt.y - input.y)).toBeLessThanOrEqual(maxOffsetY);
              }
              for (const q of fl.path.quadratics) {
                const cpDist = Math.hypot(q.cpx - input.x, q.cpy - input.y);
                const endDist = Math.hypot(q.x - input.x, q.y - input.y);
                expect(
                  cpDist,
                  `${geom.label} s=${emberStacks} ${mode.label} k=${k}: flame control point dist=${cpDist.toFixed(2)} < 0.75*r (${faceCoreR.toFixed(2)})`,
                ).toBeGreaterThanOrEqual(faceCoreR);
                expect(
                  endDist,
                  `${geom.label} s=${emberStacks} ${mode.label} k=${k}: flame endpoint/tip dist=${endDist.toFixed(2)} < 0.75*r (${faceCoreR.toFixed(2)})`,
                ).toBeGreaterThanOrEqual(faceCoreR);
                expect(Math.abs(q.cpx - input.x)).toBeLessThanOrEqual(maxOffsetX);
                expect(Math.abs(q.cpy - input.y)).toBeLessThanOrEqual(maxOffsetY);
                expect(Math.abs(q.x - input.x)).toBeLessThanOrEqual(maxOffsetX);
                expect(Math.abs(q.y - input.y)).toBeLessThanOrEqual(maxOffsetY);

                // Dense curve sample check along quadratic Bezier arc
                for (let step = 1; step <= 9; step += 1) {
                  const sample = evalQuadratic(q, step / 10);
                  const sDist = Math.hypot(sample.x - input.x, sample.y - input.y);
                  expect(
                    sDist,
                    `${geom.label} s=${emberStacks} ${mode.label} k=${k}: flame Bezier sample t=${step / 10} dist=${sDist.toFixed(2)} <= 0.75*r`,
                  ).toBeGreaterThan(faceCoreR);
                }
              }
            }
          }
        }
      }

      // Minimal Canvas2D fallback without quadraticCurveTo also keeps every polyline vertex outside 0.75*r
      const fallbackRec = createRecorder({ omitQuadraticCurveTo: true });
      const fallbackInput = makeInput({
        size: geom.size,
        isFront: geom.isFront,
        clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 5, emberBonusPct: 60 },
        animTimeSec: 0.91,
        layer: 'overlay',
      });
      drawUnitStatusAuras(fallbackRec.ctx, fallbackInput);
      assertCleanRecorder(fallbackRec, `flame-fallback-${geom.label}`);
      for (const p of fallbackRec.paints) {
        for (const pt of p.path.points) {
          expect(Math.hypot(pt.x - fallbackInput.x, pt.y - fallbackInput.y)).toBeGreaterThan(
            faceCoreR,
          );
        }
      }
    }
  });

  it('keeps all Corrode acid teardrops (stacks 1..5), specular glints, and hollow venom bubbles strictly in outer flank lanes (|x - cx| >= 0.76*r, geometry > 0.75*r) across all phases, sizes & calm modes', () => {
    for (const geom of UNIT_GEOMETRIES) {
      const r = geom.size * 0.46;
      const faceCoreR = 0.75 * r;
      const minCenterClearance = 0.76 * r;
      const maxOffsetX = geom.size * 0.9;
      const maxOffsetY = geom.size * 0.95;

      for (const corrodeStacks of [1, 2, 3, 4, 5] as const) {
        const expectedDrops = corrodeStacks;
        const expectedBubbles = Math.min(3, corrodeStacks);
        for (const mode of MOTION_MODES) {
          const phaseCount = mode.reducedMotion || mode.reducedStimulus ? 2 : 20;
          for (let k = 0; k < phaseCount; k += 1) {
            const animTimeSec = k * 0.21;
            const input = makeInput({
              size: geom.size,
              isFront: geom.isFront,
              clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks },
              animTimeSec,
              reducedMotion: mode.reducedMotion,
              reducedStimulus: mode.reducedStimulus,
              layer: 'overlay',
            });
            const rec = createRecorder();
            drawUnitStatusAuras(rec.ctx, input);
            assertCleanRecorder(rec, `corrode-${geom.label}-s=${corrodeStacks}-${mode.label}-k=${k}`);

            // 1. Acid teardrops (4 quadratic segments)
            const drops = rec.paints.filter(
              (p) => p.kind === 'fill' && p.path.quadratics.length === 4,
            );
            expect(drops).toHaveLength(expectedDrops);

            for (let di = 0; di < drops.length; di += 1) {
              const dPaint = drops[di]!;
              const tip = dPaint.path.points[0]!;
              const dx = tip.x;
              const botY = dPaint.path.quadratics[1]!.y;
              const dy = (tip.y + botY) * 0.5;

              expect(
                Math.abs(dx - input.x),
                `${geom.label} s=${corrodeStacks} ${mode.label} k=${k} drop[${di}]: |dx - cx|=${Math.abs(dx - input.x).toFixed(2)} < 0.76*r (${minCenterClearance.toFixed(2)})`,
              ).toBeGreaterThanOrEqual(minCenterClearance);

              expect(
                Math.hypot(dx - input.x, dy - input.y),
                `${geom.label} s=${corrodeStacks} ${mode.label} k=${k} drop[${di}]: center dist < 0.76*r`,
              ).toBeGreaterThanOrEqual(minCenterClearance);

              for (const q of dPaint.path.quadratics) {
                expect(
                  Math.hypot(q.cpx - input.x, q.cpy - input.y),
                  `${geom.label} s=${corrodeStacks} drop[${di}]: teardrop control point intruded <= 0.75*r`,
                ).toBeGreaterThan(faceCoreR);
                expect(
                  Math.hypot(q.x - input.x, q.y - input.y),
                  `${geom.label} s=${corrodeStacks} drop[${di}]: teardrop vertex intruded <= 0.75*r`,
                ).toBeGreaterThan(faceCoreR);
                expect(Math.abs(q.cpx - input.x)).toBeLessThanOrEqual(maxOffsetX);
                expect(Math.abs(q.cpy - input.y)).toBeLessThanOrEqual(maxOffsetY);
                expect(Math.abs(q.x - input.x)).toBeLessThanOrEqual(maxOffsetX);
                expect(Math.abs(q.y - input.y)).toBeLessThanOrEqual(maxOffsetY);
              }
            }

            // 2. Hollow rising venom bubbles (full-circle 2*PI stroked arcs)
            const bubbles = rec.paints.filter(
              (p) =>
                p.kind === 'stroke' &&
                p.path.arcs.length === 1 &&
                isFullCircleArc(p.path.arcs[0]!) &&
                matchesPaletteHex(p.style, PALETTE.clanCorrode),
            );
            expect(bubbles).toHaveLength(expectedBubbles);

            for (let bi = 0; bi < bubbles.length; bi += 1) {
              const a = bubbles[bi]!.path.arcs[0]!;
              expect(
                Math.abs(a.x - input.x),
                `${geom.label} s=${corrodeStacks} ${mode.label} k=${k} bubble[${bi}]: |bx - cx|=${Math.abs(a.x - input.x).toFixed(2)} < 0.76*r (${minCenterClearance.toFixed(2)})`,
              ).toBeGreaterThanOrEqual(minCenterClearance);

              const centerDist = Math.hypot(a.x - input.x, a.y - input.y);
              expect(centerDist).toBeGreaterThanOrEqual(minCenterClearance);
              expect(
                centerDist - a.r,
                `${geom.label} s=${corrodeStacks} ${mode.label} k=${k} bubble[${bi}]: inner rim (${(centerDist - a.r).toFixed(2)}) <= 0.75*r (${faceCoreR.toFixed(2)})`,
              ).toBeGreaterThan(faceCoreR);

              expect(Math.abs(a.x - input.x) + a.r).toBeLessThanOrEqual(maxOffsetX);
              expect(Math.abs(a.y - input.y) + a.r).toBeLessThanOrEqual(maxOffsetY);
            }

            // 3. Jade specular pinpoints on droplets & bubbles stay strictly outside 0.75*r
            const glints = rec.paints.filter(
              (p) =>
                p.kind === 'fill' &&
                p.path.arcs.length === 1 &&
                isFullCircleArc(p.path.arcs[0]!) &&
                matchesPaletteHex(p.style, PALETTE.jadeBright),
            );
            expect(glints).toHaveLength(expectedDrops + expectedBubbles);
            for (const g of glints) {
              const a = g.path.arcs[0]!;
              expect(Math.hypot(a.x - input.x, a.y - input.y) - a.r).toBeGreaterThan(faceCoreR);
            }
          }
        }
      }

      // Minimal Canvas2D fallback without quadraticCurveTo keeps every corrode vertex outside 0.75*r
      const fallbackRec = createRecorder({ omitQuadraticCurveTo: true });
      const fallbackInput = makeInput({
        size: geom.size,
        isFront: geom.isFront,
        clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 5 },
        animTimeSec: 0.73,
        layer: 'overlay',
      });
      drawUnitStatusAuras(fallbackRec.ctx, fallbackInput);
      assertCleanRecorder(fallbackRec, `corrode-fallback-${geom.label}`);
      for (const p of fallbackRec.paints) {
        for (const pt of p.path.points) {
          expect(Math.hypot(pt.x - fallbackInput.x, pt.y - fallbackInput.y)).toBeGreaterThan(
            faceCoreR,
          );
        }
      }
    }
  });

  it('preserves underlay/overlay layer parity, calm determinism, dense 3-status cinders/drops clearance, and locked reducedMotion < reducedStimulus < normal ordering', () => {
    // 1. Combined Corrode + Ember + Shield + Low-HP Crisis overlay clearance & layer parity
    const combinedInput = makeInput({
      size: 128,
      isFront: true,
      hp: 20,
      maxHp: 100,
      shield: 45,
      clanTelemetry: {
        ...ZERO_TELEMETRY,
        corrodeStacks: 5,
        emberStacks: 5,
        emberBonusPct: 60,
      },
      animTimeSec: 0.85,
      reducedMotion: false,
      reducedStimulus: false,
    });
    const r = combinedInput.size * 0.46;
    const faceCoreR = 0.75 * r;

    const layers: readonly StatusAuraLayer[] = ['underlay', 'overlay', 'all'];
    const recs: Record<StatusAuraLayer, ClearanceRecorder> = {
      underlay: createRecorder(),
      overlay: createRecorder(),
      all: createRecorder(),
    };
    for (const layer of layers) {
      drawUnitStatusAuras(recs[layer].ctx, { ...combinedInput, layer });
      assertCleanRecorder(recs[layer], `combined-${layer}`);
    }
    expect([...recs.underlay.paints, ...recs.overlay.paints]).toEqual(recs.all.paints);

    // Every overlay vertex, quadratic control point, and full-circle bubble/glint center stays > 0.75*r
    for (const p of recs.overlay.paints) {
      for (const pt of p.path.points) {
        expect(Math.hypot(pt.x - combinedInput.x, pt.y - combinedInput.y)).toBeGreaterThan(faceCoreR);
      }
      for (const q of p.path.quadratics) {
        expect(Math.hypot(q.cpx - combinedInput.x, q.cpy - combinedInput.y)).toBeGreaterThan(faceCoreR);
        expect(Math.hypot(q.x - combinedInput.x, q.y - combinedInput.y)).toBeGreaterThan(faceCoreR);
      }
      for (const a of p.path.arcs) {
        if (isFullCircleArc(a)) {
          expect(Math.hypot(a.x - combinedInput.x, a.y - combinedInput.y) - a.r).toBeGreaterThan(
            faceCoreR,
          );
        }
      }
    }

    // 2. Dense 3-status stack (corrode + ember + vulnerable) keeps dense 2 cinders & 2 drops outside 0.76*r
    const denseRec = createRecorder();
    const denseInput = makeInput({
      clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 5, emberStacks: 5, emberBonusPct: 48 },
      statuses: [makeStatus('vulnerable', 2)],
      animTimeSec: 1.15,
      layer: 'overlay',
    });
    drawUnitStatusAuras(denseRec.ctx, denseInput);
    assertCleanRecorder(denseRec, 'dense-3-corrode-ember-vuln');
    const denseCinders = denseRec.paints.filter(
      (p) =>
        p.kind === 'fill' &&
        p.path.closed &&
        p.path.points.length === 4 &&
        (matchesPaletteHex(p.style, PALETTE.amberBright) ||
          matchesPaletteHex(p.style, PALETTE.clanEmber)),
    );
    expect(denseCinders).toHaveLength(2);
    for (const c of denseCinders) {
      const xs = c.path.points.map((pt) => pt.x);
      const ex = (Math.min(...xs) + Math.max(...xs)) * 0.5;
      expect(Math.abs(ex - denseInput.x)).toBeGreaterThanOrEqual(0.76 * r);
    }

    // 3. Calm determinism under reducedMotion & reducedStimulus for max-stack Ember + Corrode
    for (const mode of [
      { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
      { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
    ] as const) {
      const a = createRecorder();
      const b = createRecorder();
      const calmBase = makeInput({
        clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 5, emberStacks: 5, emberBonusPct: 60 },
        reducedMotion: mode.reducedMotion,
        reducedStimulus: mode.reducedStimulus,
      });
      drawUnitStatusAuras(a.ctx, { ...calmBase, animTimeSec: 0.1 });
      drawUnitStatusAuras(b.ctx, { ...calmBase, animTimeSec: 9.7 });
      assertCleanRecorder(a, `calm-det-a-${mode.label}`);
      assertCleanRecorder(b, `calm-det-b-${mode.label}`);
      expect(a.opLog).toEqual(b.opLog);
    }

    // 4. statuses[]-only path (without clanTelemetry) also keeps all Ember + Corrode primitives strictly outside 0.75*r
    const statusOnlyRec = createRecorder();
    const statusOnlyInput = makeInput({
      statuses: [makeStatus('ember', 5), makeStatus('corrode', 5)],
      animTimeSec: 1.42,
      layer: 'overlay',
    });
    drawUnitStatusAuras(statusOnlyRec.ctx, statusOnlyInput);
    assertCleanRecorder(statusOnlyRec, 'statuses-only-ember-corrode');
    expect(statusOnlyRec.paints.length).toBeGreaterThan(20);
    for (const p of statusOnlyRec.paints) {
      for (const pt of p.path.points) {
        expect(Math.hypot(pt.x - statusOnlyInput.x, pt.y - statusOnlyInput.y)).toBeGreaterThan(
          faceCoreR,
        );
      }
      for (const q of p.path.quadratics) {
        expect(Math.hypot(q.cpx - statusOnlyInput.x, q.cpy - statusOnlyInput.y)).toBeGreaterThan(
          faceCoreR,
        );
        expect(Math.hypot(q.x - statusOnlyInput.x, q.y - statusOnlyInput.y)).toBeGreaterThan(
          faceCoreR,
        );
      }
      for (const a of p.path.arcs) {
        if (isFullCircleArc(a)) {
          expect(Math.hypot(a.x - statusOnlyInput.x, a.y - statusOnlyInput.y) - a.r).toBeGreaterThan(
            faceCoreR,
          );
        }
      }
    }

    // 5. Preserve locked 3-tier veryDense ordering contract (reducedMotion < reducedStimulus < normal)
    const allEightBase = makeInput({
      shield: 40,
      maxHp: 100,
      weakness: 3,
      clanTelemetry: {
        ...ZERO_TELEMETRY,
        corrodeStacks: 3,
        sealStacks: 4,
        sealSlow: 2,
        echoStacks: 2,
        pendingEcho: 12,
        emberStacks: 3,
        emberBonusPct: 24,
      },
      statuses: [makeStatus('vulnerable', 2), makeStatus('charge_lock', 1)],
    });
    const allNormal = createRecorder();
    const allStimulus = createRecorder();
    const allReduced = createRecorder();
    drawUnitStatusAuras(allNormal.ctx, { ...allEightBase, reducedMotion: false, reducedStimulus: false });
    drawUnitStatusAuras(allStimulus.ctx, { ...allEightBase, reducedMotion: false, reducedStimulus: true });
    drawUnitStatusAuras(allReduced.ctx, { ...allEightBase, reducedMotion: true, reducedStimulus: false });
    expect(allNormal.paints.length).toBeLessThanOrEqual(64);
    expect(allStimulus.paints.length).toBeLessThan(allNormal.paints.length);
    expect(allReduced.paints.length).toBeLessThan(allStimulus.paints.length);
    expect(allReduced.paints.length).toBeGreaterThan(35);
  });
});
