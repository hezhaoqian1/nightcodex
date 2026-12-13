import { describe, expect, it } from 'vitest';
import { BATTLE_FIXED_ANCHORS, BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { BattleVfxDirector } from '../src/render/vfx';
import { getElementalDrawOptions, type ElementalDrawOptions } from '../src/render/vfxElements';
import type { BattleEventView } from '../src/ui/viewModel';

interface RecordedStroke {
  readonly style: string;
  readonly lineWidth: number;
  readonly effectiveAlpha: number;
  readonly arcCount: number;
  readonly lineDash: readonly number[];
}

interface RecordedCalloutDraw {
  readonly text: string;
  readonly drawX: number;
  readonly drawY: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface AuditRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokes: RecordedStroke[];
  readonly calloutDraws: RecordedCalloutDraw[];
  readonly domainViolations: string[];
}

interface InternalCallout {
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
  text: string;
  fontSize: number;
  banner: boolean;
  element: string | null;
  tier: 'major' | 'minor';
}

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  sourceX: number;
  sourceY: number;
  color: string;
  secondaryColor: string;
  scale: number;
  isHeavy: boolean;
  isCrit?: boolean;
  isBackRow?: boolean;
  suppressCoreFlare?: boolean;
}

interface VfxInternals {
  callouts: InternalCallout[];
  stageEffects: InternalStageEffect[];
  calloutCacheX: Float32Array;
  calloutCacheRefY: Float32Array;
  hudSampleOffsetY: Float32Array;
  drawCritImpactOverlay(
    ctx: CanvasRenderingContext2D,
    effect: InternalStageEffect,
    t: number,
    e: number,
    alpha: number,
    opts: ElementalDrawOptions,
  ): void;
}

function getInternals(dir: BattleVfxDirector): VfxInternals {
  return dir as unknown as VfxInternals;
}

function makeEvent(overrides: Partial<BattleEventView> & { id: string }): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind ?? 'hit',
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_1',
    value: overrides.value !== undefined ? overrides.value : 28,
    effectiveness: overrides.effectiveness ?? 'neutral',
    label: overrides.label ?? '',
  };
}

function parseStyleAlpha(style: string): number {
  const m = /rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i.exec(style);
  if (m !== null && m[1] !== undefined) {
    const a = Number.parseFloat(m[1]);
    return Number.isFinite(a) ? a : 1;
  }
  return 1;
}

function createAuditRecorder(): AuditRecorder {
  const strokes: RecordedStroke[] = [];
  const calloutDraws: RecordedCalloutDraw[] = [];
  const domainViolations: string[] = [];

  interface State {
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
    lineWidth: number;
    font: string;
    textAlign: string;
    textBaseline: string;
    lineCap: string;
    lineJoin: string;
    lineDash: number[];
    tx: number;
    ty: number;
    sx: number;
    sy: number;
  }

  let state: State = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    globalAlpha: 1,
    lineWidth: 1,
    font: '16px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    lineCap: 'butt',
    lineJoin: 'miter',
    lineDash: [],
    tx: 0,
    ty: 0,
    sx: 1,
    sy: 1,
  };
  const stack: State[] = [];

  let pathArcCount = 0;
  let pathMinX = Number.POSITIVE_INFINITY;
  let pathMaxX = Number.NEGATIVE_INFINITY;
  let pathMinY = Number.POSITIVE_INFINITY;
  let pathMaxY = Number.NEGATIVE_INFINITY;

  let activePillMinX = Number.POSITIVE_INFINITY;
  let activePillMaxX = Number.NEGATIVE_INFINITY;
  let activePillMinY = Number.POSITIVE_INFINITY;
  let activePillMaxY = Number.NEGATIVE_INFINITY;
  let hasActivePill = false;

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) {
        domainViolations.push(`${label}: non-finite ${String(v)}`);
      }
    }
  };

  const recordPoint = (lx: number, ly: number): void => {
    const wx = state.tx + lx * state.sx;
    const wy = state.ty + ly * state.sy;
    if (wx < pathMinX) pathMinX = wx;
    if (wx > pathMaxX) pathMaxX = wx;
    if (wy < pathMinY) pathMinY = wy;
    if (wy > pathMaxY) pathMaxY = wy;
  };

  const resetPath = (): void => {
    pathArcCount = 0;
    pathMinX = Number.POSITIVE_INFINITY;
    pathMaxX = Number.NEGATIVE_INFINITY;
    pathMinY = Number.POSITIVE_INFINITY;
    pathMaxY = Number.NEGATIVE_INFINITY;
  };

  const ctxStub = {
    get fillStyle(): string {
      return state.fillStyle;
    },
    set fillStyle(v: string | CanvasGradient) {
      state.fillStyle = typeof v === 'string' ? v : '[gradient]';
    },
    get strokeStyle(): string {
      return state.strokeStyle;
    },
    set strokeStyle(v: string | CanvasGradient) {
      state.strokeStyle = typeof v === 'string' ? v : '[gradient]';
    },
    get globalAlpha(): number {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      if (v < -1e-6 || v > 1 + 1e-6) {
        domainViolations.push(`globalAlpha out of [0,1]: ${v}`);
      }
      state.globalAlpha = v;
    },
    get lineWidth(): number {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      if (v <= 0) {
        domainViolations.push(`lineWidth non-positive: ${v}`);
      }
      state.lineWidth = v;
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
    save(): void {
      stack.push({ ...state, lineDash: [...state.lineDash] });
      hasActivePill = false;
      activePillMinX = Number.POSITIVE_INFINITY;
      activePillMaxX = Number.NEGATIVE_INFINITY;
      activePillMinY = Number.POSITIVE_INFINITY;
      activePillMaxY = Number.NEGATIVE_INFINITY;
    },
    restore(): void {
      const prev = stack.pop();
      if (prev !== undefined) {
        state = prev;
      }
      hasActivePill = false;
    },
    translate(x: number, y: number): void {
      checkFinite('translate', [x, y]);
      state.tx += x * state.sx;
      state.ty += y * state.sy;
    },
    scale(x: number, y: number): void {
      checkFinite('scale', [x, y]);
      state.sx *= x;
      state.sy *= y;
    },
    rotate(angle: number): void {
      checkFinite('rotate', [angle]);
    },
    setLineDash(segments: number[]): void {
      state.lineDash = [...segments];
    },
    beginPath(): void {
      resetPath();
    },
    closePath(): void {
      // no-op
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      recordPoint(x, y);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      recordPoint(x, y);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      recordPoint(cpx, cpy);
      recordPoint(x, y);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      recordPoint(cp1x, cp1y);
      recordPoint(cp2x, cp2y);
      recordPoint(x, y);
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      checkFinite('arc', [x, y, r, startAngle, endAngle]);
      if (r < 0) {
        domainViolations.push(`arc negative radius: ${r}`);
      }
      pathArcCount += 1;
      recordPoint(x - r, y - r);
      recordPoint(x + r, y + r);
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      startAngle: number,
      endAngle: number,
    ): void {
      checkFinite('ellipse', [x, y, rx, ry, rot, startAngle, endAngle]);
      if (rx < 0 || ry < 0) {
        domainViolations.push(`ellipse negative radius: ${rx}, ${ry}`);
      }
      pathArcCount += 1;
      recordPoint(x - rx, y - ry);
      recordPoint(x + rx, y + ry);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      recordPoint(x, y);
      recordPoint(x + w, y + h);
    },
    clip(): void {
      // no-op
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      const wx0 = state.tx + x * state.sx;
      const wy0 = state.ty + y * state.sy;
      const wx1 = state.tx + (x + w) * state.sx;
      const wy1 = state.ty + (y + h) * state.sy;
      if (!hasActivePill && w > 12 && h > 12) {
        hasActivePill = true;
        activePillMinX = Math.min(wx0, wx1);
        activePillMaxX = Math.max(wx0, wx1);
        activePillMinY = Math.min(wy0, wy1);
        activePillMaxY = Math.max(wy0, wy1);
      }
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      strokes.push({
        style: state.strokeStyle,
        lineWidth: state.lineWidth,
        effectiveAlpha: state.globalAlpha * parseStyleAlpha(state.strokeStyle),
        arcCount: 0,
        lineDash: [...state.lineDash],
      });
    },
    fill(): void {
      if (
        !hasActivePill &&
        Number.isFinite(pathMinX) &&
        Number.isFinite(pathMaxX) &&
        pathMaxX - pathMinX > 12 &&
        pathMaxY - pathMinY > 10
      ) {
        hasActivePill = true;
        activePillMinX = pathMinX;
        activePillMaxX = pathMaxX;
        activePillMinY = pathMinY;
        activePillMaxY = pathMaxY;
      }
    },
    stroke(): void {
      strokes.push({
        style: state.strokeStyle,
        lineWidth: state.lineWidth,
        effectiveAlpha: state.globalAlpha * parseStyleAlpha(state.strokeStyle),
        arcCount: pathArcCount,
        lineDash: [...state.lineDash],
      });
    },
    measureText(text: string): TextMetrics {
      const m = /(\d+(?:\.\d+)?)px/.exec(state.font);
      const fs = m !== null && m[1] !== undefined ? Number.parseFloat(m[1]) : 16;
      let units = 0;
      for (let i = 0; i < text.length; i += 1) {
        units += text.charCodeAt(i) > 0x2e7f ? 1.0 : 0.62;
      }
      return { width: units * fs } as TextMetrics;
    },
    strokeText(text: string, x: number, y: number): void {
      checkFinite('strokeText', [x, y]);
      void text;
    },
    fillText(text: string, x: number, y: number): void {
      checkFinite('fillText', [x, y]);
      const fallbackHalfW = Math.max(20, text.length * 8);
      const fallbackHalfH = 12;
      calloutDraws.push({
        text,
        drawX: state.tx,
        drawY: state.ty,
        scaleX: state.sx,
        scaleY: state.sy,
        minX: hasActivePill ? activePillMinX : state.tx - fallbackHalfW,
        maxX: hasActivePill ? activePillMaxX : state.tx + fallbackHalfW,
        minY: hasActivePill ? activePillMinY : state.ty - fallbackHalfH,
        maxY: hasActivePill ? activePillMaxY : state.ty + fallbackHalfH,
      });
    },
    createRadialGradient(): CanvasGradient {
      return { addColorStop(): void {} } as unknown as CanvasGradient;
    },
    createLinearGradient(): CanvasGradient {
      return { addColorStop(): void {} } as unknown as CanvasGradient;
    },
  };

  return {
    ctx: ctxStub as unknown as CanvasRenderingContext2D,
    strokes,
    calloutDraws,
    domainViolations,
  };
}

function rectsOverlap(
  a: { minX: number; maxX: number; minY: number; maxY: number },
  b: { minX: number; maxX: number; minY: number; maxY: number },
): boolean {
  return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
}

function assertCalloutsClearAndDisjoint(
  draws: readonly RecordedCalloutDraw[],
  label: string,
  options?: { readonly bossHudActive?: boolean },
): void {
  const foePlate = {
    minX: BATTLE_FIXED_ANCHORS.foePrimaryPlate.cx - BATTLE_FIXED_ANCHORS.foePrimaryPlate.width * 0.5,
    maxX: BATTLE_FIXED_ANCHORS.foePrimaryPlate.cx + BATTLE_FIXED_ANCHORS.foePrimaryPlate.width * 0.5,
    minY: BATTLE_FIXED_ANCHORS.foePrimaryPlate.y,
    maxY: BATTLE_FIXED_ANCHORS.foePrimaryPlate.y + BATTLE_FIXED_ANCHORS.foePrimaryPlate.height + 24,
  };
  const bossHud = { minX: 234, maxX: 946, minY: 96, maxY: 192 };
  const foeFrontCrown = { minX: 712, maxX: 848, minY: 244, maxY: 382 };
  const allyFrontCrown = { minX: 368, maxX: 492, minY: 248, maxY: 376 };

  // Check pairwise callout non-overlap first so pixel-stacking bugs surface directly
  for (let i = 0; i < draws.length; i += 1) {
    const d = draws[i]!;
    for (let j = i + 1; j < draws.length; j += 1) {
      const other = draws[j]!;
      expect(
        rectsOverlap(d, other),
        `${label}: "${d.text}" (${d.drawX.toFixed(1)},${d.drawY.toFixed(1)}) overlaps "${other.text}" (${other.drawX.toFixed(1)},${other.drawY.toFixed(1)})`,
      ).toBe(false);
    }
  }

  for (let i = 0; i < draws.length; i += 1) {
    const d = draws[i]!;
    expect(Number.isFinite(d.drawX) && Number.isFinite(d.drawY), `${label}[${i}] finite`).toBe(true);
    expect(d.minY, `${label}[${i}] "${d.text}" top safe bound >= 56`).toBeGreaterThanOrEqual(55);
    expect(d.maxY, `${label}[${i}] "${d.text}" above bottom dock`).toBeLessThanOrEqual(
      VIEWPORT.height - 147,
    );
    expect(
      rectsOverlap(d, foePlate),
      `${label}[${i}] "${d.text}" must not overlap foePrimaryPlate`,
    ).toBe(false);
    expect(
      rectsOverlap(d, foeFrontCrown),
      `${label}[${i}] "${d.text}" must not overlap foeFront crown`,
    ).toBe(false);
    expect(
      rectsOverlap(d, allyFrontCrown),
      `${label}[${i}] "${d.text}" must not overlap allyFront crown`,
    ).toBe(false);
    if (options?.bossHudActive === true) {
      expect(
        rectsOverlap(d, bossHud),
        `${label}[${i}] "${d.text}" must not overlap bossHud`,
      ).toBe(false);
    }
  }
}

function isolateStageKind(dir: BattleVfxDirector, kind: string): InternalStageEffect {
  const internals = getInternals(dir);
  internals.stageEffects = internals.stageEffects.filter((fx) => fx.kind === kind);
  expect(internals.stageEffects.length, `expected 1 ${kind} stageEffect`).toBe(1);
  return internals.stageEffects[0]!;
}

describe('[R43-2][P1] Dynamic setReducedStimulus / setReducedMotion callout de-overlap reconciliation', () => {
  it('separates staggered active callouts immediately on the same frame after setReducedStimulus(true) and setReducedMotion(true) with zero HUD overlap', () => {
    for (const toggleMode of ['reducedStimulus', 'reducedMotion'] as const) {
      // Scenario 1: Direct staggered pair where A spawned at t=0 (risen -36px by t=120ms) and B landed at identical (x, y) at t=120ms,
      // followed by dynamic toggle at t=130ms -> same-frame draw must have zero overlap & full HUD clearance.
      const dir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: false,
        calloutClarity: false,
      });
      dir.trigger(makeEvent({ id: `r43_2_a_${toggleMode}`, kind: 'hit', targetId: 'foe_1', value: 32 }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      dir.update(0.12); // t=120ms: A is risen -36px
      dir.trigger(makeEvent({ id: `r43_2_b_${toggleMode}`, kind: 'hit', targetId: 'foe_1', value: 44 }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      });

      const internals = getInternals(dir);
      expect(internals.callouts.length).toBe(2);
      const cA = internals.callouts[0]!;
      const cB = internals.callouts[1]!;
      // Reproduce exact R43-2 audit anchor where A & B share the same base (x, 240) because A had already floated -36px
      cA.x = 780;
      cA.y = 240;
      cB.x = 780;
      cB.y = 240;

      dir.update(0.01); // t=130ms
      if (toggleMode === 'reducedStimulus') {
        dir.setReducedStimulus(true);
      } else {
        dir.setReducedMotion(true);
      }

      const rec = createAuditRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(rec.domainViolations).toEqual([]);
      expect(rec.calloutDraws.length).toBe(2);
      assertCalloutsClearAndDisjoint(rec.calloutDraws, `staggered-anchor-${toggleMode}`);

      // Also check natural public-API late-rise stagger (no manual mutation):
      // A spawns at t=0, B spawns at t=695ms (A remaining=25ms, risen -47.7px, so B legitimately lands on A's exact base (x, y)),
      // then toggle at t=700ms while both are simultaneously visible!
      const natDir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: false,
        calloutClarity: true,
      });
      natDir.setBossHudActive(true);
      natDir.trigger(
        makeEvent({ id: `r43_2_nat_a_${toggleMode}`, kind: 'hit', targetId: 'foe_1', value: 27 }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      natDir.update(0.695);
      natDir.trigger(
        makeEvent({ id: `r43_2_nat_b_${toggleMode}`, kind: 'hit', targetId: 'foe_1', value: 39 }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      natDir.update(0.005); // t=700ms: both A (age=700) and B (age=5) visible simultaneously
      if (toggleMode === 'reducedStimulus') {
        natDir.setReducedStimulus(true);
      } else {
        natDir.setReducedMotion(true);
      }

      const natRec = createAuditRecorder();
      natDir.draw(natRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(natRec.domainViolations).toEqual([]);
      expect(natRec.calloutDraws.length).toBe(2);
      assertCalloutsClearAndDisjoint(natRec.calloutDraws, `natural-late-stagger-${toggleMode}`, {
        bossHudActive: true,
      });
    }
  });

  it('keeps queued delayed multi-hit and clamped bind callouts zero-overlap across their entire display window after dynamic setReducedStimulus(true) / setReducedMotion(true)', () => {
    for (const toggleMode of ['reducedStimulus', 'reducedMotion'] as const) {
      const dir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: false,
        calloutClarity: true,
      });
      // Beat 0: minor status callout (400ms lifetime) + multi-hit damage hits at delayMs = 0, 140, 375
      // In full mode, delay=375 overlaps the minor callout only for 25ms when minor has risen -46px,
      // so without R43-2 reconciliation they collapse onto the exact same pixel under offsetY=0.
      dir.trigger(
        makeEvent({
          id: `r43_2_q0_${toggleMode}`,
          kind: 'weakness_add',
          targetId: 'foe_1',
          value: 1,
          label: '印+1',
        }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
      );
      dir.trigger(
        makeEvent({ id: `r43_2_q1_${toggleMode}`, kind: 'hit', targetId: 'foe_1', value: 18 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          delayMs: 0,
          multiHitIndex: 0,
          multiHitTotal: 3,
        },
      );
      dir.trigger(
        makeEvent({ id: `r43_2_q2_${toggleMode}`, kind: 'hit', targetId: 'foe_1', value: 21 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          delayMs: 140,
          multiHitIndex: 1,
          multiHitTotal: 3,
        },
      );
      dir.trigger(
        makeEvent({ id: `r43_2_q3_${toggleMode}`, kind: 'hit', targetId: 'foe_1', value: 25 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          delayMs: 375,
          multiHitIndex: 2,
          multiHitTotal: 3,
        },
      );

      // Toggle dynamically while hits 2 & 3 are still queued (ageMs < 0)
      dir.update(0.06); // t=60ms
      if (toggleMode === 'reducedStimulus') {
        dir.setReducedStimulus(true);
      } else {
        dir.setReducedMotion(true);
      }

      let multiVisibleFrames = 0;
      for (let step = 0; step <= 50; step += 1) {
        const rec = createAuditRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(rec.domainViolations).toEqual([]);
        if (rec.calloutDraws.length >= 2) {
          multiVisibleFrames += 1;
        }
        assertCalloutsClearAndDisjoint(rec.calloutDraws, `queued-${toggleMode}-step${step}`);
        dir.update(0.02);
      }
      expect(multiVisibleFrames).toBeGreaterThanOrEqual(15);

      // Pure public-API delayed overlap repro: Beat 0 is a 400ms minor callout ('印+1') and Beat 1 is a queued
      // hit at delayMs=376ms (overlaps Beat 0 for 24ms while Beat 0 is risen -46.8px in full mode, so full-mode
      // findClearPosition places Beat 1 directly on Beat 0's base lane). Toggling at t=60ms while Beat 1 is still
      // queued MUST separate them before t=380ms so they never stack pixel-on-pixel!
      const delayedPairDir = new BattleVfxDirector({
        reducedMotion: false,
        reducedStimulus: false,
        calloutClarity: true,
      });
      delayedPairDir.trigger(
        makeEvent({
          id: `r43_2_dp0_${toggleMode}`,
          kind: 'weakness_add',
          targetId: 'foe_1',
          value: 1,
          label: '印+1',
        }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
      );
      delayedPairDir.trigger(
        makeEvent({ id: `r43_2_dp1_${toggleMode}`, kind: 'hit', targetId: 'foe_1', value: 36 }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 376 },
      );
      delayedPairDir.update(0.06); // t=60ms (Beat 1 still queued at ageMs=-316ms)
      if (toggleMode === 'reducedStimulus') {
        delayedPairDir.setReducedStimulus(true);
      } else {
        delayedPairDir.setReducedMotion(true);
      }
      delayedPairDir.update(0.32); // t=380ms: Beat 0 (age=380ms < 400ms) and Beat 1 (age=4ms) BOTH visible!
      const dpRec = createAuditRecorder();
      delayedPairDir.draw(dpRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(dpRec.domainViolations).toEqual([]);
      expect(dpRec.calloutDraws.length).toBe(2);
      assertCalloutsClearAndDisjoint(dpRec.calloutDraws, `queued-late-pair-${toggleMode}`);
    }

    // Clamped bind_success callout (delayMs=440 -> clamped to -160ms by setReducedMotion(true))
    // must also avoid overlapping an active callout even when reducedStimulusExplicit was already true!
    const bindDir = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: true,
      calloutClarity: true,
    });
    bindDir.trigger(
      makeEvent({ id: 'r43_2_bind_hit', kind: 'hit', targetId: 'foe_1', value: 33 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    bindDir.trigger(
      makeEvent({ id: 'r43_2_bind_ok', kind: 'bind_success', targetId: 'foe_1', value: 90 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
    );
    bindDir.update(0.02);
    bindDir.setReducedMotion(true); // clamps bind_success from -420ms -> -160ms
    bindDir.update(0.17); // both active simultaneously (hit age=190ms, bind age=10ms)
    const bindRec = createAuditRecorder();
    bindDir.draw(bindRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(bindRec.domainViolations).toEqual([]);
    expect(bindRec.calloutDraws.length).toBe(2);
    assertCalloutsClearAndDisjoint(bindRec.calloutDraws, 'clamped-bind-reducedMotion');
  });

  it('is strictly idempotent across repeated setReducedStimulus(true) / setReducedMotion(true) calls with zero drift and zero cache reallocation', () => {
    const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    const internals = getInternals(dir);
    const origCacheX = internals.calloutCacheX;
    const origCacheRefY = internals.calloutCacheRefY;
    const origHudSample = internals.hudSampleOffsetY;

    dir.trigger(makeEvent({ id: 'r43_2_idem_a', kind: 'hit', targetId: 'foe_1', value: 29 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    dir.update(0.13);
    dir.trigger(makeEvent({ id: 'r43_2_idem_b', kind: 'hit', targetId: 'foe_1', value: 41 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 120,
    });

    dir.setReducedStimulus(true);
    const snapshot = internals.callouts.map((c) => ({ x: c.x, y: c.y, text: c.text }));
    const firstRec = createAuditRecorder();
    dir.draw(firstRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');

    for (let k = 0; k < 6; k += 1) {
      dir.setReducedStimulus(true);
    }
    dir.setReducedMotion(true);
    dir.setReducedMotion(true);

    const after = internals.callouts.map((c) => ({ x: c.x, y: c.y, text: c.text }));
    expect(after).toEqual(snapshot);

    const secondRec = createAuditRecorder();
    dir.draw(secondRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(secondRec.calloutDraws).toEqual(firstRec.calloutDraws);

    // Pre-allocated collision caches are reused in-place (zero new TypedArrays)
    expect(internals.calloutCacheX).toBe(origCacheX);
    expect(internals.calloutCacheRefY).toBe(origCacheRefY);
    expect(internals.hudSampleOffsetY).toBe(origHudSample);
  });

  it('stays finite, HUD-bounded, and drift-free across repeated setReducedStimulus(true) <-> setReducedStimulus(false) toggle cycles', () => {
    const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    const internals = getInternals(dir);
    dir.trigger(makeEvent({ id: 'r43_2_cyc_a', kind: 'hit', targetId: 'foe_1', value: 35 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    dir.update(0.13);
    dir.trigger(makeEvent({ id: 'r43_2_cyc_b', kind: 'hit', targetId: 'foe_1', value: 47 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 120,
    });

    const initialFullPos = internals.callouts.map((c) => ({ x: c.x, y: c.y }));
    const initialRec = createAuditRecorder();
    dir.draw(initialRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    const initialDrawY = initialRec.calloutDraws[0]!.drawY;

    // Same-frame toggle true -> false must restore original full-mode coordinates cleanly (no compounding shift)
    dir.setReducedStimulus(true);
    dir.setReducedStimulus(false);
    for (let i = 0; i < internals.callouts.length; i += 1) {
      expect(internals.callouts[i]!.x).toBeCloseTo(initialFullPos[i]!.x, 3);
      expect(internals.callouts[i]!.y).toBeCloseTo(initialFullPos[i]!.y, 3);
    }

    // 10 multi-frame toggle cycles: zero NaN, zero out-of-bounds, zero runaway upward drift, zero overlap
    for (let cycle = 0; cycle < 10; cycle += 1) {
      dir.setReducedStimulus(true);
      const recTrue = createAuditRecorder();
      dir.draw(recTrue.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(recTrue.domainViolations).toEqual([]);
      assertCalloutsClearAndDisjoint(recTrue.calloutDraws, `cycle-${cycle}-true`);

      dir.update(0.016);
      dir.setReducedStimulus(false);
      const recFalse = createAuditRecorder();
      dir.draw(recFalse.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(recFalse.domainViolations).toEqual([]);
      assertCalloutsClearAndDisjoint(recFalse.calloutDraws, `cycle-${cycle}-false`);
      dir.update(0.016);
    }

    const finalRec = createAuditRecorder();
    dir.draw(finalRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    const finalA = finalRec.calloutDraws.find((d) => d.text === '35');
    expect(finalA).toBeDefined();
    // Must not drift upward by hundreds of pixels across 10 cycles (stays within <= 24px of original flight)
    expect(Math.abs(finalA!.drawY - initialDrawY)).toBeLessThan(24);
  });
});

describe('[R43-5b][P1] Calm-mode frozen lineWidth (t=0.1 vs t=0.85) with zero full-mode regression', () => {
  const calmModes = [
    { label: 'reducedMotion', rm: true, rs: false },
    { label: 'reducedStimulus', rm: false, rs: true },
  ] as const;

  it('freezes all drawCritImpactOverlay lineWidths identically at t=0.1 vs t=0.85 in calm modes while preserving full-mode tapering', () => {
    const slots = [
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront },
      { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0] },
    ] as const;

    for (const slot of slots) {
      for (const mode of calmModes) {
        const dir = new BattleVfxDirector({
          reducedMotion: mode.rm,
          reducedStimulus: mode.rs,
          maxParticles: 0,
        });
        dir.trigger(makeEvent({ id: `r43_5b_crit_${mode.label}_${slot.label}`, kind: 'crit', value: 52 }), {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: slot.pos,
          element: 'fire',
        });
        const fx = isolateStageKind(dir, 'strike_arc');
        const opts = getElementalDrawOptions(mode.rm, dir.isReducedStimulus());

        const recEarly = createAuditRecorder();
        getInternals(dir).drawCritImpactOverlay(recEarly.ctx, fx, 0.1, 0.45, 0.9, opts);
        const recLate = createAuditRecorder();
        getInternals(dir).drawCritImpactOverlay(recLate.ctx, fx, 0.85, 0.45, 0.35, opts);

        expect(recEarly.domainViolations).toEqual([]);
        expect(recLate.domainViolations).toEqual([]);
        expect(recEarly.strokes.length).toBe(3);
        expect(recLate.strokes.length).toBe(3);
        for (let i = 0; i < recEarly.strokes.length; i += 1) {
          expect(
            recLate.strokes[i]!.lineWidth,
            `drawCritImpactOverlay ${mode.label} ${slot.label} stroke#${i} lineWidth must stay frozen`,
          ).toBe(recEarly.strokes[i]!.lineWidth);
        }
        const expectedOuter = Math.max(1.2, (mode.rm ? 2.0 : 3.4) * (1 - 0.45 * 0.55));
        const expectedInner = Math.max(1, (mode.rm ? 1.4 : 2.0) * (1 - 0.45 * 0.5));
        expect(recEarly.strokes[0]!.lineWidth).toBeCloseTo(expectedOuter, 6);
        expect(recEarly.strokes[1]!.lineWidth).toBeCloseTo(expectedInner, 6);
        expect(recEarly.strokes[2]!.lineWidth).toBeCloseTo(mode.rm ? 1.2 : 1.6, 6);
      }

      // Full mode preserves exact original tapering
      const fullDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 0 });
      fullDir.trigger(makeEvent({ id: `r43_5b_crit_full_${slot.label}`, kind: 'crit', value: 52 }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: slot.pos,
        element: 'fire',
      });
      const fullFx = isolateStageKind(fullDir, 'strike_arc');
      const fullOpts = getElementalDrawOptions(false, false);
      const fullEarly = createAuditRecorder();
      getInternals(fullDir).drawCritImpactOverlay(fullEarly.ctx, fullFx, 0.1, 0.271, 1.0, fullOpts);
      const fullLate = createAuditRecorder();
      getInternals(fullDir).drawCritImpactOverlay(fullLate.ctx, fullFx, 0.85, 0.996, 0.3, fullOpts);

      expect(fullEarly.strokes[0]!.lineWidth).toBeCloseTo(Math.max(1.2, 3.4 * (1 - 0.1 * 0.55)), 6);
      expect(fullLate.strokes[0]!.lineWidth).toBeCloseTo(Math.max(1.2, 3.4 * (1 - 0.85 * 0.55)), 6);
      expect(fullEarly.strokes[1]!.lineWidth).toBeCloseTo(Math.max(1, 2.0 * (1 - 0.1 * 0.5)), 6);
      expect(fullLate.strokes[1]!.lineWidth).toBeCloseTo(Math.max(1, 2.0 * (1 - 0.85 * 0.5)), 6);
      expect(fullLate.strokes[0]!.lineWidth).toBeLessThan(fullEarly.strokes[0]!.lineWidth);
      expect(fullLate.strokes[1]!.lineWidth).toBeLessThan(fullEarly.strokes[1]!.lineWidth);
    }
  });

  it('freezes all drawEchoWave ring lineWidths identically at t=0.1 vs t=0.85 in calm modes (routine & heavy) while preserving full-mode tapering', () => {
    const tiers = [
      { label: 'routine', value: 8, isHeavy: false },
      { label: 'heavy', value: 32, isHeavy: true },
    ] as const;

    for (const tier of tiers) {
      for (const mode of calmModes) {
        const dir = new BattleVfxDirector({
          reducedMotion: mode.rm,
          reducedStimulus: mode.rs,
          maxParticles: 0,
        });
        dir.trigger(
          makeEvent({
            id: `r43_5b_echo_${tier.label}_${mode.label}`,
            kind: 'echo_discharge',
            value: tier.value,
          }),
          { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
        );
        const fx = isolateStageKind(dir, 'echo_wave');
        expect(fx.isHeavy).toBe(tier.isHeavy);

        fx.ageMs = fx.durationMs * 0.1;
        const recEarly = createAuditRecorder();
        dir.draw(recEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

        fx.ageMs = fx.durationMs * 0.85;
        const recLate = createAuditRecorder();
        dir.draw(recLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

        expect(recEarly.domainViolations).toEqual([]);
        expect(recLate.domainViolations).toEqual([]);

        const earlyRings = recEarly.strokes.filter((s) => s.arcCount > 0);
        const lateRings = recLate.strokes.filter((s) => s.arcCount > 0);
        expect(earlyRings.length).toBe(2);
        expect(lateRings.length).toBe(2);
        for (let i = 0; i < earlyRings.length; i += 1) {
          expect(
            lateRings[i]!.lineWidth,
            `drawEchoWave(${tier.label}) ${mode.label} ring#${i} lineWidth must stay frozen`,
          ).toBe(earlyRings[i]!.lineWidth);
        }
        expect(earlyRings[0]!.lineWidth).toBeCloseTo(
          Math.max(1, (tier.isHeavy ? 3.0 : 2.0) * (1 - 0.45 * 0.45)),
          6,
        );
        expect(earlyRings[1]!.lineWidth).toBeCloseTo(Math.max(0.9, 1.6 * (1 - 0.45 * 0.4)), 6);
        expect(lateRings[0]!.effectiveAlpha).toBeLessThan(earlyRings[0]!.effectiveAlpha);
      }

      // Full mode preserves exact original tapering
      const fullDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 0 });
      fullDir.trigger(
        makeEvent({ id: `r43_5b_echo_full_${tier.label}`, kind: 'echo_discharge', value: tier.value }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront },
      );
      const fullFx = isolateStageKind(fullDir, 'echo_wave');
      fullFx.ageMs = fullFx.durationMs * 0.1;
      const fullEarly = createAuditRecorder();
      fullDir.draw(fullEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      fullFx.ageMs = fullFx.durationMs * 0.85;
      const fullLate = createAuditRecorder();
      fullDir.draw(fullLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      const fullEarlyRings = fullEarly.strokes.filter((s) => s.arcCount === 1);
      const fullLateRings = fullLate.strokes.filter((s) => s.arcCount === 1);
      expect(fullEarlyRings[0]!.lineWidth).toBeCloseTo(
        Math.max(1, (tier.isHeavy ? 3.0 : 2.0) * (1 - 0.1 * 0.45)),
        6,
      );
      expect(fullLateRings[0]!.lineWidth).toBeCloseTo(
        Math.max(1, (tier.isHeavy ? 3.0 : 2.0) * (1 - 0.85 * 0.45)),
        6,
      );
      expect(fullEarlyRings[1]!.lineWidth).toBeCloseTo(Math.max(0.9, 1.6 * (1 - 0.1 * 0.4)), 6);
      expect(fullLateRings[1]!.lineWidth).toBeCloseTo(Math.max(0.9, 1.6 * (1 - 0.85 * 0.4)), 6);
      expect(fullLateRings[0]!.lineWidth).toBeLessThan(fullEarlyRings[0]!.lineWidth);
      expect(fullLateRings[1]!.lineWidth).toBeLessThan(fullEarlyRings[1]!.lineWidth);
    }
  });

  it('freezes all drawEmberFlare lineWidths identically at t=0.1 vs t=0.85 in calm modes while preserving full-mode tapering', () => {
    for (const mode of calmModes) {
      const dir = new BattleVfxDirector({
        reducedMotion: mode.rm,
        reducedStimulus: mode.rs,
        maxParticles: 0,
      });
      dir.trigger(makeEvent({ id: `r43_5b_ember_${mode.label}`, kind: 'ember_recoil', value: 14 }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      const fx = isolateStageKind(dir, 'ember_flare');

      fx.ageMs = fx.durationMs * 0.1;
      const recEarly = createAuditRecorder();
      dir.draw(recEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      fx.ageMs = fx.durationMs * 0.85;
      const recLate = createAuditRecorder();
      dir.draw(recLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      expect(recEarly.domainViolations).toEqual([]);
      expect(recLate.domainViolations).toEqual([]);
      expect(recEarly.strokes.length).toBe(2);
      expect(recLate.strokes.length).toBe(2);
      for (let i = 0; i < recEarly.strokes.length; i += 1) {
        expect(
          recLate.strokes[i]!.lineWidth,
          `drawEmberFlare ${mode.label} stroke#${i} lineWidth must stay frozen`,
        ).toBe(recEarly.strokes[i]!.lineWidth);
      }
      expect(recEarly.strokes[0]!.lineWidth).toBeCloseTo(Math.max(1, 2.2 * (1 - 0.45 * 0.45)), 6);
      expect(recEarly.strokes[1]!.lineWidth).toBeCloseTo(1.8, 6);
    }

    const fullDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 0 });
    fullDir.trigger(makeEvent({ id: 'r43_5b_ember_full', kind: 'ember_recoil', value: 14 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    const fullFx = isolateStageKind(fullDir, 'ember_flare');
    fullFx.ageMs = fullFx.durationMs * 0.1;
    const fullEarly = createAuditRecorder();
    fullDir.draw(fullEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    fullFx.ageMs = fullFx.durationMs * 0.85;
    const fullLate = createAuditRecorder();
    fullDir.draw(fullLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    expect(fullEarly.strokes[0]!.lineWidth).toBeCloseTo(Math.max(1, 2.2 * (1 - 0.1 * 0.45)), 6);
    expect(fullLate.strokes[0]!.lineWidth).toBeCloseTo(Math.max(1, 2.2 * (1 - 0.85 * 0.45)), 6);
    expect(fullLate.strokes[0]!.lineWidth).toBeLessThan(fullEarly.strokes[0]!.lineWidth);
  });

  it('freezes all drawHealRipple lineWidths identically at t=0.1 vs t=0.85 in calm modes while preserving full-mode tapering', () => {
    for (const mode of calmModes) {
      const dir = new BattleVfxDirector({
        reducedMotion: mode.rm,
        reducedStimulus: mode.rs,
        maxParticles: 0,
      });
      dir.trigger(makeEvent({ id: `r43_5b_heal_${mode.label}`, kind: 'heal', targetId: 'ally_1', value: 24 }), {
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
      });
      const fx = isolateStageKind(dir, 'heal_ripple');

      fx.ageMs = fx.durationMs * 0.1;
      const recEarly = createAuditRecorder();
      dir.draw(recEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      fx.ageMs = fx.durationMs * 0.85;
      const recLate = createAuditRecorder();
      dir.draw(recLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      expect(recEarly.domainViolations).toEqual([]);
      expect(recLate.domainViolations).toEqual([]);
      expect(recEarly.strokes.length).toBe(2);
      expect(recLate.strokes.length).toBe(2);
      for (let i = 0; i < recEarly.strokes.length; i += 1) {
        expect(
          recLate.strokes[i]!.lineWidth,
          `drawHealRipple ${mode.label} stroke#${i} lineWidth must stay frozen`,
        ).toBe(recEarly.strokes[i]!.lineWidth);
      }
      expect(recEarly.strokes[0]!.lineWidth).toBeCloseTo(Math.max(1, 2.2 * (1 - 0.45 * 0.45)), 6);
      expect(recEarly.strokes[1]!.lineWidth).toBeCloseTo(1.3, 6);
    }

    const fullDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 0 });
    fullDir.trigger(makeEvent({ id: 'r43_5b_heal_full', kind: 'heal', targetId: 'ally_1', value: 24 }), {
      targetPos: BATTLE_STAGE_SLOTS.allyFront,
    });
    const fullFx = isolateStageKind(fullDir, 'heal_ripple');
    fullFx.ageMs = fullFx.durationMs * 0.1;
    const fullEarly = createAuditRecorder();
    fullDir.draw(fullEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    fullFx.ageMs = fullFx.durationMs * 0.85;
    const fullLate = createAuditRecorder();
    fullDir.draw(fullLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    expect(fullEarly.strokes[0]!.lineWidth).toBeCloseTo(Math.max(1, 2.2 * (1 - 0.1 * 0.45)), 6);
    expect(fullLate.strokes[0]!.lineWidth).toBeCloseTo(Math.max(1, 2.2 * (1 - 0.85 * 0.45)), 6);
    expect(fullLate.strokes[0]!.lineWidth).toBeLessThan(fullEarly.strokes[0]!.lineWidth);
  });
});
