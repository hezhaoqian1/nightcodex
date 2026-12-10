import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import type { SkillVisualTier } from '../src/render/fxSkillCatalog';
import { ELEMENT_COLORS, PALETTE, hexToRgb, type ElementId, type RgbTuple } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  WARM_IVORY_GLOW,
  drawElementResidue,
  getElementalDrawOptions,
  type ElementalEffectView,
} from '../src/render/vfxElements';
import type { BattleEventView } from '../src/ui/viewModel';

interface PaintOp {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
}

interface ResidueCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: PaintOp[];
  readonly fills: PaintOp[];
  readonly strokes: PaintOp[];
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

const ALL_ELEMENTS: readonly ElementId[] = ['water', 'metal', 'wood', 'fire', 'earth'];
const ALL_TIERS: readonly SkillVisualTier[] = ['light', 'heavy', 'ultimate'];
const EXPECTED_WATER_BEADS: Record<SkillVisualTier, { total: number; fullModeIvory: number }> = {
  light: { total: 3, fullModeIvory: 1 },
  heavy: { total: 4, fullModeIvory: 2 },
  ultimate: { total: 5, fullModeIvory: 2 },
};

const JADE_BRIGHT_RGB = hexToRgb(PALETTE.jadeBright);
const WARM_IVORY_RGB = hexToRgb(WARM_IVORY_GLOW);

function parseColorAlpha(style: string): number {
  const rgba = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i.exec(style);
  if (rgba?.[1]) {
    return Number(rgba[1]);
  }
  return 1;
}

function matchesRgbColor(style: string, hex: string, rgb: RgbTuple): boolean {
  const low = style.trim().toLowerCase().replace(/\s+/g, '');
  const rgbPrefix = `${rgb.r},${rgb.g},${rgb.b}`;
  return (
    low === hex.toLowerCase() ||
    low === `rgb(${rgbPrefix})` ||
    low.startsWith(`rgba(${rgbPrefix},`)
  );
}

function isWarmIvoryStyle(style: string): boolean {
  return matchesRgbColor(style, WARM_IVORY_GLOW, WARM_IVORY_RGB);
}

function isJadeBrightStyle(style: string): boolean {
  return matchesRgbColor(style, PALETTE.jadeBright, JADE_BRIGHT_RGB);
}

function createRecorder(minimal = false): ResidueCanvasRecorder {
  const paints: PaintOp[] = [];
  const fills: PaintOp[] = [];
  const strokes: PaintOp[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];

  let depth = 0;
  let minDepth = 0;
  let state = {
    fillStyle: PALETTE.inkDeep as string,
    strokeStyle: PALETTE.inkDeep as string,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '12px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    globalCompositeOperation: 'source-over',
  };
  const stack: Array<typeof state> = [];

  const checkFinite = (label: string, values: readonly number[]): void => {
    for (let i = 0; i < values.length; i += 1) {
      const v = values[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const recordPaint = (op: PaintOp['op'], style: string): void => {
    const styleAlpha = parseColorAlpha(style);
    if (!Number.isFinite(styleAlpha)) {
      nonFiniteCalls.push(`${op}.styleAlpha=${style}`);
    }
    const rec: PaintOp = {
      op,
      style,
      globalAlpha: state.globalAlpha,
      effectiveAlpha: state.globalAlpha * styleAlpha,
    };
    paints.push(rec);
    if (op === 'fill' || op === 'fillRect') {
      fills.push(rec);
    } else {
      strokes.push(rec);
    }
  };

  const ctxObj: Record<string, unknown> = {
    get fillStyle(): string {
      return state.fillStyle;
    },
    set fillStyle(v: string) {
      state.fillStyle = String(v);
    },
    get strokeStyle(): string {
      return state.strokeStyle;
    },
    set strokeStyle(v: string) {
      state.strokeStyle = String(v);
    },
    get globalAlpha(): number {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      state.globalAlpha = v;
    },
    get lineWidth(): number {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      if (v < 0) domainViolations.push(`negative lineWidth=${v}`);
      state.lineWidth = v;
    },
    get lineCap(): string {
      return state.lineCap;
    },
    set lineCap(v: string) {
      state.lineCap = v;
    },
    get lineJoin(): string {
      return state.lineJoin;
    },
    set lineJoin(v: string) {
      state.lineJoin = v;
    },
    get font(): string {
      return state.font;
    },
    set font(v: string) {
      state.font = v;
    },
    get textAlign(): string {
      return state.textAlign;
    },
    set textAlign(v: string) {
      state.textAlign = v;
    },
    get textBaseline(): string {
      return state.textBaseline;
    },
    set textBaseline(v: string) {
      state.textBaseline = v;
    },
    get globalCompositeOperation(): string {
      return state.globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      state.globalCompositeOperation = v;
    },
    save(): void {
      depth += 1;
      stack.push({ ...state });
    },
    restore(): void {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev) state = prev;
    },
    translate(x: number, y: number): void {
      checkFinite('translate', [x, y]);
    },
    rotate(angle: number): void {
      checkFinite('rotate', [angle]);
    },
    scale(x: number, y: number): void {
      checkFinite('scale', [x, y]);
    },
    beginPath(): void {},
    closePath(): void {},
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
    },
    arc(x: number, y: number, r: number, start: number, end: number): void {
      checkFinite('arc', [x, y, r, start, end]);
      if (r < 0) domainViolations.push(`negative arc radius=${r}`);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
    },
    fill(): void {
      recordPaint('fill', state.fillStyle);
    },
    stroke(): void {
      recordPaint('stroke', state.strokeStyle);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      recordPaint('fillRect', state.fillStyle);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      recordPaint('strokeRect', state.strokeStyle);
    },
    fillText(_text: string, x: number, y: number): void {
      checkFinite('fillText', [x, y]);
    },
    strokeText(_text: string, x: number, y: number): void {
      checkFinite('strokeText', [x, y]);
    },
    measureText: (text: string) => ({ width: text.length * 10 }),
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      return { addColorStop() {} };
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      checkFinite('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      if (r0 < 0 || r1 < 0) domainViolations.push(`negative radial gradient radius`);
      return { addColorStop() {} };
    },
  };

  if (!minimal) {
    ctxObj.ellipse = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      start: number,
      end: number,
    ): void => {
      checkFinite('ellipse', [x, y, rx, ry, rot, start, end]);
      if (rx < 0 || ry < 0) domainViolations.push(`negative ellipse radius=(${rx},${ry})`);
    };
    ctxObj.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number): void => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
    };
    ctxObj.bezierCurveTo = (
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void => {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
    };
    ctxObj.setLineDash = (): void => {};
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    paints,
    fills,
    strokes,
    nonFiniteCalls,
    domainViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanCanvas(rec: ResidueCanvasRecorder, label: string): void {
  expect(rec.saveDepth(), `${label}: save/restore stack must close cleanly at depth 0`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: restore must never underflow save stack`).toBe(0);
  expect(rec.nonFiniteCalls, `${label}: all canvas coordinates/alphas must be finite`).toEqual([]);
  expect(rec.domainViolations, `${label}: zero negative radii/domain violations`).toEqual([]);
}

function makeResidueEffect(
  element: ElementId,
  overrides: Partial<ElementalEffectView> = {},
): ElementalEffectView {
  const isBackRow = overrides.isBackRow ?? false;
  const anchor = isBackRow ? BATTLE_STAGE_SLOTS.foeBack : BATTLE_STAGE_SLOTS.foeFront;
  const tier = overrides.skillTier ?? 'heavy';
  return {
    ageMs: 140,
    durationMs: tier === 'ultimate' ? 760 : tier === 'heavy' ? 560 : 440,
    x: anchor.x,
    y: anchor.y,
    sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
    sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
    color: ELEMENT_COLORS[element],
    secondaryColor: PALETTE.jadeBright,
    angle: 0.15,
    scale: 1,
    seedPhase: 0.75,
    isHeavy: tier !== 'light',
    element,
    skillTier: tier,
    isDetonate: tier === 'ultimate',
    isBackRow,
    suppressCoreFlare: false,
    ...overrides,
  };
}

describe('[F1-water][P1] drawElementResidue warm-ivory suppression under steady-state reducedStimulus', () => {
  it('emits 0 #FFF6DF (WARM_IVORY_GLOW) paints across all 5 elements under steady-state reducedStimulus (suppressCoreFlare: false)', () => {
    const stimOpts = getElementalDrawOptions(false, true);

    for (const element of ALL_ELEMENTS) {
      for (const skillTier of ALL_TIERS) {
        for (const isBackRow of [false, true]) {
          for (const ageMs of [90, 140, 260]) {
            const label = `${element} tier=${skillTier} backRow=${isBackRow} ageMs=${ageMs} reducedStimulus`;
            const rec = createRecorder();
            drawElementResidue(
              rec.ctx,
              makeResidueEffect(element, { skillTier, isBackRow, ageMs, suppressCoreFlare: false }),
              stimOpts,
            );
            assertCleanCanvas(rec, label);
            expect(rec.paints.length, `${label}: residue must remain visible`).toBeGreaterThan(0);

            const ivoryPaints = rec.paints.filter((p) => isWarmIvoryStyle(p.style));
            expect(
              ivoryPaints.length,
              `${label}: must emit 0 #FFF6DF / WARM_IVORY_GLOW paints under reducedStimulus`,
            ).toBe(0);
          }
        }
      }
    }
  });

  it('preserves exact water bead fill-count parity (comfortFills === fullFills) while replacing ivory beads with attenuated PALETTE.jadeBright', () => {
    const fullOpts = getElementalDrawOptions(false, false);
    const stimOpts = getElementalDrawOptions(false, true);
    const suppressedOpts = getElementalDrawOptions(false, false);

    for (const skillTier of ALL_TIERS) {
      const expected = EXPECTED_WATER_BEADS[skillTier];
      const baseEffect = makeResidueEffect('water', {
        skillTier,
        ageMs: 140,
        suppressCoreFlare: false,
      });

      // Positive control: full mode (reducedStimulus: false, suppressCoreFlare: false) STILL emits warm ivory beads
      const fullRec = createRecorder();
      drawElementResidue(fullRec.ctx, baseEffect, fullOpts);
      assertCleanCanvas(fullRec, `water full ${skillTier}`);
      expect(fullRec.fills.length, `water full ${skillTier} bead count`).toBe(expected.total);
      const fullIvoryFills = fullRec.fills.filter((p) => isWarmIvoryStyle(p.style));
      expect(
        fullIvoryFills.length,
        `water full ${skillTier} positive control must still emit warm-ivory beads`,
      ).toBe(expected.fullModeIvory);

      // Steady-state reducedStimulus: 0 warm-ivory beads, exact same fill count, all beads PALETTE.jadeBright
      const stimRec = createRecorder();
      drawElementResidue(stimRec.ctx, baseEffect, stimOpts);
      assertCleanCanvas(stimRec, `water reducedStimulus ${skillTier}`);
      expect(
        stimRec.fills.length,
        `water reducedStimulus ${skillTier} must preserve exact fill-count parity with full mode`,
      ).toBe(fullRec.fills.length);
      expect(
        stimRec.fills.filter((p) => isWarmIvoryStyle(p.style)).length,
        `water reducedStimulus ${skillTier} must emit 0 #FFF6DF fills`,
      ).toBe(0);
      expect(
        stimRec.fills.every((p) => isJadeBrightStyle(p.style)),
        `water reducedStimulus ${skillTier} beads must fall back cleanly to PALETTE.jadeBright`,
      ).toBe(true);
      for (const fill of stimRec.fills) {
        expect(fill.effectiveAlpha).toBeGreaterThan(0);
        expect(fill.effectiveAlpha).toBeLessThan(0.25);
      }

      // Governor suppressCoreFlare: true in full mode also suppresses ivory beads with exact fill-count parity
      const supRec = createRecorder();
      drawElementResidue(supRec.ctx, { ...baseEffect, suppressCoreFlare: true }, suppressedOpts);
      assertCleanCanvas(supRec, `water suppressCoreFlare ${skillTier}`);
      expect(supRec.fills.length).toBe(fullRec.fills.length);
      expect(supRec.fills.filter((p) => isWarmIvoryStyle(p.style)).length).toBe(0);
    }

    // Positive control for metal parity: full mode early scar (t < 0.35) emits warm ivory, reducedStimulus emits 0
    const metalEarly = makeResidueEffect('metal', {
      skillTier: 'ultimate',
      ageMs: 90,
      durationMs: 760,
      suppressCoreFlare: false,
    });
    const metalFullRec = createRecorder();
    drawElementResidue(metalFullRec.ctx, metalEarly, fullOpts);
    assertCleanCanvas(metalFullRec, 'metal full early');
    expect(metalFullRec.paints.filter((p) => isWarmIvoryStyle(p.style)).length).toBeGreaterThan(0);

    const metalStimRec = createRecorder();
    drawElementResidue(metalStimRec.ctx, metalEarly, stimOpts);
    assertCleanCanvas(metalStimRec, 'metal reducedStimulus early');
    expect(metalStimRec.paints.filter((p) => isWarmIvoryStyle(p.style)).length).toBe(0);
  });

  it('stays clean on minimal Canvas2D mocks and via BattleVfxDirector water residue phase under steady-state reducedStimulus', () => {
    const stimOpts = getElementalDrawOptions(false, true);
    const minRec = createRecorder(true);
    drawElementResidue(
      minRec.ctx,
      makeResidueEffect('water', { skillTier: 'ultimate', ageMs: 180, suppressCoreFlare: false }),
      stimOpts,
    );
    assertCleanCanvas(minRec, 'water minimal mock reducedStimulus');
    expect(minRec.fills.length).toBe(EXPECTED_WATER_BEADS.ultimate.total);
    expect(minRec.paints.filter((p) => isWarmIvoryStyle(p.style)).length).toBe(0);

    // End-to-end through BattleVfxDirector in residue-only phase after a water ultimate hit
    const makeWaterUltEvent = (): BattleEventView => ({
      id: 'f1_water_ult_rs',
      kind: 'hit',
      sourceId: 'ally_1',
      targetId: 'foe_1',
      value: 64,
      effectiveness: 'advantage',
      label: '64 克▲',
    });

    const stimDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    stimDir.trigger(makeWaterUltEvent(), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'water',
      skillTier: 'ultimate',
    });
    // Advance past cast/projectile/strike/hitstop into the pure water residue phase
    stimDir.update(0.45);
    const e2eRec = createRecorder();
    stimDir.draw(e2eRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(e2eRec, 'BattleVfxDirector water residue reducedStimulus');
    expect(e2eRec.fills.length).toBeGreaterThanOrEqual(EXPECTED_WATER_BEADS.ultimate.total);
    expect(
      e2eRec.paints.filter((p) => isWarmIvoryStyle(p.style)).length,
      'BattleVfxDirector water residue phase under reducedStimulus must emit 0 #FFF6DF paints',
    ).toBe(0);
  });
});
