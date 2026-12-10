import { describe, expect, it } from 'vitest';
import { hexToRgb, PALETTE } from '../src/render/palette';
import {
  drawUnitStatusAuras,
  type StatusAuraLayer,
  type UnitStatusAuraInput,
} from '../src/render/statusAura';
import type { UnitClanTelemetryView } from '../src/ui/viewModel';

interface Point {
  readonly x: number;
  readonly y: number;
}

interface RecordedPath {
  readonly points: readonly Point[];
  readonly quadratics: ReadonlyArray<{
    readonly cpx: number;
    readonly cpy: number;
    readonly x: number;
    readonly y: number;
  }>;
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

interface AuraRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opLog: string[];
  readonly paints: RecordedPaint[];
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

function matchesPaletteHex(style: string, hex: string): boolean {
  const { r, g, b } = hexToRgb(hex);
  const s = style.trim().toLowerCase();
  if (s === hex.toLowerCase()) {
    return true;
  }
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*[0-9.]+)?\s*\)$/i.exec(s);
  return m !== null && Number(m[1]) === r && Number(m[2]) === g && Number(m[3]) === b;
}

function parseStyleAlpha(style: string): number {
  const m = /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)$/i.exec(style.trim());
  return m !== null ? Number(m[1]) : 1;
}

function effectiveAlpha(paint: RecordedPaint): number {
  return parseStyleAlpha(paint.style) * paint.globalAlpha;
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

function createAuraRecorder(): AuraRecorder {
  const opLog: string[] = [];
  const paints: RecordedPaint[] = [];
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
  let quadratics: Array<{ cpx: number; cpy: number; x: number; y: number }> = [];
  let arcs: Array<{ x: number; y: number; r: number; start: number; end: number }> = [];
  let ellipses: Array<{
    x: number;
    y: number;
    rx: number;
    ry: number;
    start: number;
    end: number;
  }> = [];
  let closed = false;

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
    ellipses: ellipses.slice(),
    closed,
  });

  const ctxObj: Record<string, unknown> = {
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = typeof v === 'string' ? v : '<grad>';
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = typeof v === 'string' ? v : '<grad>';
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
    get shadowBlur(): number {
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
      ellipses = [];
      closed = false;
      opLog.push('beginPath');
    },
    closePath() {
      closed = true;
      opLog.push('closePath');
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      points.push({ x, y });
      opLog.push(`moveTo(${fmt(x)},${fmt(y)})`);
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      points.push({ x, y });
      opLog.push(`lineTo(${fmt(x)},${fmt(y)})`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      quadratics.push({ cpx, cpy, x, y });
      opLog.push(`quadTo(${fmt(cpx)},${fmt(cpy)},${fmt(x)},${fmt(y)})`);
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
      ellipses.push({ x, y, rx, ry, start, end });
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
        globalAlpha,
        lineDash: lineDash.slice(),
        path: snapshotPath(),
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
        path: snapshotPath(),
      });
      opLog.push(
        `stroke(${strokeStyle},lw=${fmt(lineWidth)},a=${fmt(globalAlpha)},dash=${lineDash.join(':')})`,
      );
    },
  };

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    opLog,
    paints,
    nonFiniteViolations,
    domainViolations,
    saveDepth: () => depth,
    saveCount: () => saves,
    restoreCount: () => restores,
    maxShadowBlur: () => maxShadow,
  };
}

function assertCleanRecorder(rec: AuraRecorder, label: string): void {
  expect(rec.saveDepth(), `${label}: saveDepth`).toBe(0);
  expect(rec.saveCount(), `${label}: balanced saves`).toBe(rec.restoreCount());
  expect(rec.maxShadowBlur(), `${label}: zero shadowBlur`).toBe(0);
  expect(rec.nonFiniteViolations, `${label}: non-finite`).toEqual([]);
  expect(rec.domainViolations, `${label}: domain violations`).toEqual([]);
}

function isFullCircleArc(paint: RecordedPaint): boolean {
  const arc = paint.path.arcs[0];
  return (
    paint.path.arcs.length === 1 &&
    arc !== undefined &&
    Math.abs(arc.end - arc.start - Math.PI * 2) < 1e-4
  );
}

function renderAllLayers(input: UnitStatusAuraInput): {
  readonly all: AuraRecorder;
  readonly underlay: AuraRecorder;
  readonly overlay: AuraRecorder;
} {
  const all = createAuraRecorder();
  const underlay = createAuraRecorder();
  const overlay = createAuraRecorder();
  const layers: ReadonlyArray<readonly [StatusAuraLayer, AuraRecorder]> = [
    ['all', all],
    ['underlay', underlay],
    ['overlay', overlay],
  ];
  for (const [layer, rec] of layers) {
    drawUnitStatusAuras(rec.ctx, { ...input, layer });
    assertCleanRecorder(rec, `layer=${layer}`);
  }
  expect(underlay.paints.length + overlay.paints.length).toBe(all.paints.length);
  return { all, underlay, overlay };
}

describe('AUD5-3: Low-HP Crisis Aura counted in statusAura activeCount density gates', () => {
  it('triggers dense + calmDense trimming for low-HP (hp=20/100) + shield=40 + corrodeStacks=3 under reducedStimulus & reducedMotion, matching a 3-aura dense unit', () => {
    for (const mode of [
      { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
      { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
    ] as const) {
      const lowHpCombo = makeInput({
        hp: 20,
        maxHp: 100,
        shield: 40,
        clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 3 },
        reducedMotion: mode.reducedMotion,
        reducedStimulus: mode.reducedStimulus,
      });

      const healthyTwoAura = makeInput({
        hp: 80,
        maxHp: 100,
        shield: 40,
        clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 3 },
        reducedMotion: mode.reducedMotion,
        reducedStimulus: mode.reducedStimulus,
      });

      const healthyThreeAuraDense = makeInput({
        hp: 80,
        maxHp: 100,
        shield: 40,
        weakness: 1,
        clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 3 },
        reducedMotion: mode.reducedMotion,
        reducedStimulus: mode.reducedStimulus,
      });

      const lowHpRecs = renderAllLayers(lowHpCombo);
      const healthyTwoRec = createAuraRecorder();
      drawUnitStatusAuras(healthyTwoRec.ctx, { ...healthyTwoAura, layer: 'all' });
      assertCleanRecorder(healthyTwoRec, `${mode.label}-healthy-2`);

      const healthyThreeRec = createAuraRecorder();
      drawUnitStatusAuras(healthyThreeRec.ctx, { ...healthyThreeAuraDense, layer: 'all' });
      assertCleanRecorder(healthyThreeRec, `${mode.label}-healthy-3-dense`);

      // 1. Even with 8 Low-HP Crisis strokes added, dense compression reduces total draw ops below non-dense 2-aura healthy unit
      expect(
        lowHpRecs.all.paints.length,
        `${mode.label}: dense low-HP+shield+corrode should emit fewer total paints than non-dense healthy shield+corrode`,
      ).toBeLessThan(healthyTwoRec.paints.length);

      // 2. Crisis underlay dashed dangerCoral plinth arcs use dense style (0.76 <= 0.80, not non-dense 0.88)
      const crisisUnderCoral = lowHpRecs.underlay.paints.filter(
        (p) =>
          p.kind === 'stroke' &&
          p.path.ellipses.length === 1 &&
          p.lineDash.length > 0 &&
          matchesPaletteHex(p.style, PALETTE.dangerCoral),
      );
      expect(crisisUnderCoral, `${mode.label}: 2 crisis underlay coral arcs`).toHaveLength(2);
      for (const p of crisisUnderCoral) {
        expect(effectiveAlpha(p), `${mode.label}: dense crisis ring coral <= 0.80`).toBeLessThanOrEqual(
          0.8 + 1e-6,
        );
      }

      // 3. Crisis overlay shoulder chevrons (2 inkDeep + 2 dangerCoral) use calmDense styles (<= 0.80)
      const crisisOverlayChevrons = lowHpRecs.overlay.paints.filter(
        (p) => p.kind === 'stroke' && !p.path.closed && p.path.points.length === 3,
      );
      const crisisInkChevrons = crisisOverlayChevrons.filter((p) =>
        matchesPaletteHex(p.style, PALETTE.inkDeep),
      );
      const crisisCoralChevrons = crisisOverlayChevrons.filter((p) =>
        matchesPaletteHex(p.style, PALETTE.dangerCoral),
      );
      expect(crisisInkChevrons, `${mode.label}: 2 crisis ink chevrons`).toHaveLength(2);
      expect(crisisCoralChevrons, `${mode.label}: 2 crisis coral chevrons`).toHaveLength(2);
      for (const p of [...crisisInkChevrons, ...crisisCoralChevrons]) {
        expect(effectiveAlpha(p), `${mode.label}: calmDense crisis chevron <= 0.80`).toBeLessThanOrEqual(
          0.8 + 1e-6,
        );
      }

      // 4. Shield uses exact dense + calmDense rendering matching the healthy 3-aura dense reference unit:
      //    4 total strokes (all <= 0.80 alpha) and 0 corner crystal diamond fills
      const extractShieldStrokes = (paints: readonly RecordedPaint[]) =>
        paints.filter(
          (p) =>
            p.kind === 'stroke' &&
            (matchesPaletteHex(p.style, PALETTE.elWater) ||
              matchesPaletteHex(p.style, PALETTE.jadeBright)),
        );
      const lowHpShieldStrokes = extractShieldStrokes(lowHpRecs.all.paints);
      const refDenseShieldStrokes = extractShieldStrokes(healthyThreeRec.paints);
      expect(lowHpShieldStrokes, `${mode.label}: exact 4 dense shield strokes`).toHaveLength(4);
      expect(lowHpShieldStrokes.map((p) => p.style)).toEqual(
        refDenseShieldStrokes.map((p) => p.style),
      );
      for (const st of lowHpShieldStrokes) {
        expect(effectiveAlpha(st), `${mode.label}: calmDense shield stroke <= 0.80`).toBeLessThanOrEqual(
          0.8 + 1e-6,
        );
      }

      const lowHpShieldDiamonds = lowHpRecs.overlay.paints.filter(
        (p) =>
          p.kind === 'fill' &&
          p.path.closed &&
          p.path.points.length === 4 &&
          matchesPaletteHex(p.style, PALETTE.jadeBright),
      );
      expect(lowHpShieldDiamonds, `${mode.label}: dense shield omits 6 vertex diamonds`).toHaveLength(0);

      // 5. Corrode matches dense 3-aura reference: drops capped to 2 (vs 3) and 4 dashed miasma arcs (vs 8 solid)
      const countCorrodeDrops = (paints: readonly RecordedPaint[]) =>
        paints.filter((p) => p.kind === 'fill' && p.path.quadratics.length === 4).length;
      const countDashedMiasmaArcs = (paints: readonly RecordedPaint[]) =>
        paints.filter(
          (p) =>
            p.kind === 'stroke' &&
            p.path.arcs.length === 1 &&
            !isFullCircleArc(p) &&
            p.lineDash.length > 0,
        ).length;

      expect(countCorrodeDrops(lowHpRecs.all.paints)).toBe(2);
      expect(countCorrodeDrops(lowHpRecs.all.paints)).toBe(countCorrodeDrops(healthyThreeRec.paints));
      expect(countDashedMiasmaArcs(lowHpRecs.all.paints)).toBe(4);
      expect(countDashedMiasmaArcs(lowHpRecs.all.paints)).toBe(
        countDashedMiasmaArcs(healthyThreeRec.paints),
      );
    }

    // Exact 30% low-HP threshold boundary: hp=30/100 triggers dense, hp=31/100 stays non-dense
    const atBoundaryRec = createAuraRecorder();
    const aboveBoundaryRec = createAuraRecorder();
    drawUnitStatusAuras(
      atBoundaryRec.ctx,
      makeInput({
        hp: 30,
        maxHp: 100,
        shield: 40,
        clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 3 },
        reducedStimulus: true,
      }),
    );
    drawUnitStatusAuras(
      aboveBoundaryRec.ctx,
      makeInput({
        hp: 31,
        maxHp: 100,
        shield: 40,
        clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 3 },
        reducedStimulus: true,
      }),
    );
    assertCleanRecorder(atBoundaryRec, 'boundary-hp-30');
    assertCleanRecorder(aboveBoundaryRec, 'boundary-hp-31');
    expect(
      atBoundaryRec.paints.filter((p) => p.kind === 'fill' && p.path.quadratics.length === 4),
    ).toHaveLength(2);
    expect(
      aboveBoundaryRec.paints.filter((p) => p.kind === 'fill' && p.path.quadratics.length === 4),
    ).toHaveLength(3);
  });

  it('triggers calmTrim (activeCount === 2, non-dense) for low-HP (hp=20/100) + 1 status under reducedMotion & reducedStimulus', () => {
    for (const mode of [
      { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
      { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
    ] as const) {
      // 1. Low-HP + corrodeStacks=2: calmTrim trims all 4 jadeBright pinpoint glints on droplets & bubbles
      const lowHpCorrodeCalm = createAuraRecorder();
      const lowHpCorrodeNormal = createAuraRecorder();
      const healthySoloCorrodeCalm = createAuraRecorder();

      drawUnitStatusAuras(
        lowHpCorrodeCalm.ctx,
        makeInput({
          hp: 20,
          maxHp: 100,
          clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 2 },
          reducedMotion: mode.reducedMotion,
          reducedStimulus: mode.reducedStimulus,
        }),
      );
      drawUnitStatusAuras(
        lowHpCorrodeNormal.ctx,
        makeInput({
          hp: 20,
          maxHp: 100,
          clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 2 },
          reducedMotion: false,
          reducedStimulus: false,
        }),
      );
      drawUnitStatusAuras(
        healthySoloCorrodeCalm.ctx,
        makeInput({
          hp: 80,
          maxHp: 100,
          clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 2 },
          reducedMotion: mode.reducedMotion,
          reducedStimulus: mode.reducedStimulus,
        }),
      );

      assertCleanRecorder(lowHpCorrodeCalm, `${mode.label}-lowhp-corrode-calm`);
      assertCleanRecorder(lowHpCorrodeNormal, `${mode.label}-lowhp-corrode-normal`);
      assertCleanRecorder(healthySoloCorrodeCalm, `${mode.label}-healthy-corrode-calm`);

      const countJadeGlints = (paints: readonly RecordedPaint[]) =>
        paints.filter(
          (p) =>
            p.kind === 'fill' &&
            isFullCircleArc(p) &&
            matchesPaletteHex(p.style, PALETTE.jadeBright),
        ).length;

      expect(
        countJadeGlints(lowHpCorrodeCalm.paints),
        `${mode.label}: calmTrim must omit all corrode teardrop & bubble specular glints`,
      ).toBe(0);
      expect(countJadeGlints(lowHpCorrodeNormal.paints)).toBe(4);
      expect(countJadeGlints(healthySoloCorrodeCalm.paints)).toBe(4);
      expect(lowHpCorrodeCalm.paints.length).toBeLessThan(lowHpCorrodeNormal.paints.length);

      // Still activeCount === 2 (NOT dense): keeps all 2 teardrops, 2 bubbles, and bright non-dense crisis chevrons
      expect(
        lowHpCorrodeCalm.paints.filter((p) => p.kind === 'fill' && p.path.quadratics.length === 4),
      ).toHaveLength(2);
      expect(
        lowHpCorrodeCalm.paints.filter(
          (p) => p.kind === 'stroke' && isFullCircleArc(p) && matchesPaletteHex(p.style, PALETTE.clanCorrode),
        ),
      ).toHaveLength(2);
      const crisisCoralChevrons = lowHpCorrodeCalm.paints.filter(
        (p) =>
          p.kind === 'stroke' &&
          !p.path.closed &&
          p.path.points.length === 3 &&
          matchesPaletteHex(p.style, PALETTE.dangerCoral),
      );
      expect(crisisCoralChevrons).toHaveLength(2);
      expect(effectiveAlpha(crisisCoralChevrons[0]!)).toBeGreaterThan(0.88);

      // 2. Low-HP + emberStacks=2: calmTrim trims rising ambient diamond cinders (0 vs 2 in normal motion)
      const lowHpEmberCalm = createAuraRecorder();
      const lowHpEmberNormal = createAuraRecorder();
      drawUnitStatusAuras(
        lowHpEmberCalm.ctx,
        makeInput({
          hp: 20,
          maxHp: 100,
          clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 2 },
          reducedMotion: mode.reducedMotion,
          reducedStimulus: mode.reducedStimulus,
        }),
      );
      drawUnitStatusAuras(
        lowHpEmberNormal.ctx,
        makeInput({
          hp: 20,
          maxHp: 100,
          clanTelemetry: { ...ZERO_TELEMETRY, emberStacks: 2 },
          reducedMotion: false,
          reducedStimulus: false,
        }),
      );
      assertCleanRecorder(lowHpEmberCalm, `${mode.label}-lowhp-ember-calm`);
      assertCleanRecorder(lowHpEmberNormal, `${mode.label}-lowhp-ember-normal`);

      const countDiamondCinders = (paints: readonly RecordedPaint[]) =>
        paints.filter((p) => p.kind === 'fill' && p.path.closed && p.path.points.length === 4).length;

      expect(countDiamondCinders(lowHpEmberCalm.paints)).toBe(0);
      expect(countDiamondCinders(lowHpEmberNormal.paints)).toBe(2);
    }
  });

  it('triggers veryDense, heavyCalmTrim, and reducedVeryDense when low-HP (hp=20/100) stacks with 3 statuses (activeCount === 4)', () => {
    const lowHpFourRec = createAuraRecorder();
    const healthyThreeRec = createAuraRecorder();

    const sharedStatuses = {
      clanTelemetry: {
        ...ZERO_TELEMETRY,
        corrodeStacks: 3,
        emberStacks: 3,
        echoStacks: 2,
      },
      reducedMotion: true,
      reducedStimulus: false,
    };

    drawUnitStatusAuras(lowHpFourRec.ctx, makeInput({ ...sharedStatuses, hp: 20, maxHp: 100 }));
    drawUnitStatusAuras(healthyThreeRec.ctx, makeInput({ ...sharedStatuses, hp: 80, maxHp: 100 }));
    assertCleanRecorder(lowHpFourRec, 'lowhp-4-veryDense');
    assertCleanRecorder(healthyThreeRec, 'healthy-3-dense');

    // heavyCalmTrim: corrode bubbles drop from 3 to 0
    const countBubbles = (paints: readonly RecordedPaint[]) =>
      paints.filter(
        (p) => p.kind === 'stroke' && isFullCircleArc(p) && matchesPaletteHex(p.style, PALETTE.clanCorrode),
      ).length;
    expect(countBubbles(healthyThreeRec.paints)).toBe(3);
    expect(countBubbles(lowHpFourRec.paints)).toBe(0);

    // veryDense: ember flame tongues drop from 3 to 2
    const countOuterFlames = (paints: readonly RecordedPaint[]) =>
      paints.filter((p) => p.kind === 'fill' && p.path.quadratics.length === 3).length;
    expect(countOuterFlames(healthyThreeRec.paints)).toBe(3);
    expect(countOuterFlames(lowHpFourRec.paints)).toBe(2);

    // reducedVeryDense: echo rings drop from 2 (includes jadeBright 2nd ring) to 1 (0 jadeBright arcs)
    const countEchoSecondaryArcs = (paints: readonly RecordedPaint[]) =>
      paints.filter(
        (p) =>
          p.kind === 'stroke' &&
          p.path.arcs.length === 1 &&
          !isFullCircleArc(p) &&
          matchesPaletteHex(p.style, PALETTE.jadeBright),
      ).length;
    expect(countEchoSecondaryArcs(healthyThreeRec.paints)).toBe(2);
    expect(countEchoSecondaryArcs(lowHpFourRec.paints)).toBe(0);
  });

  it('positive controls: healthy shield+corrode stays non-dense (activeCount === 2), solo low-HP renders full non-dense crisis aura (activeCount === 1), and clean/defeated units early-exit', () => {
    // 1. Healthy (hp=80/100) + shield=40 + corrodeStacks=3 stays activeCount === 2 (NOT dense)
    for (const mode of [
      { label: 'normal', reducedMotion: false, reducedStimulus: false },
      { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
    ] as const) {
      const healthyRec = createAuraRecorder();
      drawUnitStatusAuras(
        healthyRec.ctx,
        makeInput({
          hp: 80,
          maxHp: 100,
          shield: 40,
          clanTelemetry: { ...ZERO_TELEMETRY, corrodeStacks: 3 },
          reducedMotion: mode.reducedMotion,
          reducedStimulus: mode.reducedStimulus,
        }),
      );
      assertCleanRecorder(healthyRec, `healthy-control-${mode.label}`);

      // Keeps full non-dense shield (6 crystal corner diamonds + bright outer elWater hex rim > 0.85)
      const shieldDiamonds = healthyRec.paints.filter(
        (p) =>
          p.kind === 'fill' &&
          p.path.closed &&
          p.path.points.length === 4 &&
          matchesPaletteHex(p.style, PALETTE.jadeBright),
      );
      expect(shieldDiamonds, `${mode.label}: healthy 2-status keeps 6 shield diamonds`).toHaveLength(6);

      const outerShieldRim = healthyRec.paints.find(
        (p) =>
          p.kind === 'stroke' &&
          p.path.closed &&
          p.path.points.length === 6 &&
          p.lineDash.length === 0 &&
          matchesPaletteHex(p.style, PALETTE.elWater),
      );
      expect(outerShieldRim).toBeDefined();
      expect(effectiveAlpha(outerShieldRim!)).toBeGreaterThan(0.85);

      // Keeps full non-dense corrode (all 3 acid teardrops and 8 un-dashed miasma crescent strokes)
      const corrodeDrops = healthyRec.paints.filter(
        (p) => p.kind === 'fill' && p.path.quadratics.length === 4,
      );
      expect(corrodeDrops, `${mode.label}: healthy 2-status keeps all 3 corrode drops`).toHaveLength(3);

      const solidMiasmaArcs = healthyRec.paints.filter(
        (p) =>
          p.kind === 'stroke' &&
          p.path.arcs.length === 1 &&
          !isFullCircleArc(p) &&
          p.lineDash.length === 0,
      );
      expect(solidMiasmaArcs, `${mode.label}: healthy 2-status keeps 8 solid miasma strokes`).toHaveLength(8);
    }

    // 2. Solo low-HP (hp=20/100, 0 other statuses) stays activeCount === 1 (full non-dense crisis aura)
    for (const mode of [
      { label: 'normal', reducedMotion: false, reducedStimulus: false },
      { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
      { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
    ] as const) {
      const soloRecs = renderAllLayers(
        makeInput({
          hp: 20,
          maxHp: 100,
          shield: 0,
          weakness: 0,
          statuses: [],
          clanTelemetry: ZERO_TELEMETRY,
          reducedMotion: mode.reducedMotion,
          reducedStimulus: mode.reducedStimulus,
        }),
      );

      expect(soloRecs.underlay.paints, `${mode.label}: 4 crisis underlay strokes`).toHaveLength(4);
      expect(soloRecs.overlay.paints, `${mode.label}: 4 crisis overlay strokes`).toHaveLength(4);
      expect(soloRecs.all.paints, `${mode.label}: 8 solo crisis paints`).toHaveLength(8);

      // Under calm modes, solo crisis preserves full non-dense bright styles (> 0.85)
      if (mode.reducedMotion || mode.reducedStimulus) {
        const underCoral = soloRecs.underlay.paints.filter((p) =>
          matchesPaletteHex(p.style, PALETTE.dangerCoral),
        );
        const overInk = soloRecs.overlay.paints.filter((p) =>
          matchesPaletteHex(p.style, PALETTE.inkDeep),
        );
        const overCoral = soloRecs.overlay.paints.filter((p) =>
          matchesPaletteHex(p.style, PALETTE.dangerCoral),
        );
        expect(underCoral).toHaveLength(2);
        expect(overInk).toHaveLength(2);
        expect(overCoral).toHaveLength(2);
        expect(effectiveAlpha(underCoral[0]!)).toBeGreaterThan(0.85);
        expect(effectiveAlpha(overInk[0]!)).toBeGreaterThan(0.85);
        expect(effectiveAlpha(overCoral[0]!)).toBeGreaterThan(0.88);
      }
    }

    // 3. Clean healthy & defeated units with 0 statuses early-exit cleanly (activeCount === 0)
    for (const hp of [80, 31, 0, -5, undefined] as const) {
      const cleanRec = createAuraRecorder();
      drawUnitStatusAuras(
        cleanRec.ctx,
        makeInput({
          hp,
          maxHp: 100,
          shield: 0,
          weakness: 0,
          statuses: [],
          clanTelemetry: ZERO_TELEMETRY,
        }),
      );
      expect(cleanRec.paints, `hp=${String(hp)} emits 0 paints`).toHaveLength(0);
      expect(cleanRec.saveCount(), `hp=${String(hp)} emits 0 saves`).toBe(0);
    }
  });
});
