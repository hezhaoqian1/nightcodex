import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { ELEMENT_COLORS, PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import {
  drawEarthStrike,
  drawFireStrike,
  drawMetalStrike,
  drawWaterStrike,
  drawWoodStrike,
  getElementalDrawOptions,
  type ElementalDrawOptions,
  type ElementalEffectView,
} from '../src/render/vfxElements';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface AffineMatrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface CanvasState {
  fillStyle: string;
  strokeStyle: string;
  globalAlpha: number;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  miterLimit: number;
  mat: AffineMatrix;
}

interface ParityRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly rotations: number[];
  readonly worldPts: Point2D[];
  readonly commands: string[];
  readonly nonFiniteCalls: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

interface InternalStageEffect {
  readonly kind: string;
  ageMs: number;
  readonly durationMs: number;
  readonly element?: ElementId | null;
  readonly multiHitIndex?: number;
  seedPhase: number;
  arcCurvature?: number;
  strikeTiltOffsetRad?: number;
  suppressCoreFlare?: boolean;
}

interface DirectorInternals {
  readonly stageEffects: InternalStageEffect[];
  drawStageEffect(
    ctx: CanvasRenderingContext2D,
    effect: InternalStageEffect,
    width: number,
    height: number,
  ): void;
}

const ALL_ELEMENTS: readonly ElementId[] = ['fire', 'water', 'wood', 'metal', 'earth'];
const ALL_STRIKE_KINDS: readonly (ElementId | null)[] = [
  'fire',
  'water',
  'wood',
  'metal',
  'earth',
  null,
];

function normNum(v: number): number {
  if (!Number.isFinite(v)) return v;
  const rounded = Number(v.toFixed(9));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function fmtNum(v: number): string {
  return String(normNum(v));
}

function createParityRecorder(): ParityRecorder {
  let state: CanvasState = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    mat: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  };
  const stack: CanvasState[] = [];
  let depth = 0;
  let minDepth = 0;
  const rotations: number[] = [];
  const worldPts: Point2D[] = [];
  const commands: string[] = [];
  const nonFiniteCalls: string[] = [];

  const checkFinite = (op: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${op}[${i}]=${String(v)}`);
      }
    }
  };

  const toWorld = (x: number, y: number): Point2D => {
    const m = state.mat;
    return {
      x: normNum(m.a * x + m.c * y + m.e),
      y: normNum(m.b * x + m.d * y + m.f),
    };
  };

  const recordPt = (x: number, y: number): Point2D => {
    const p = toWorld(x, y);
    worldPts.push(p);
    return p;
  };

  const rawCtx: Record<string, unknown> = {
    get fillStyle(): string {
      return state.fillStyle;
    },
    set fillStyle(val: string) {
      state.fillStyle = String(val);
    },
    get strokeStyle(): string {
      return state.strokeStyle;
    },
    set strokeStyle(val: string) {
      state.strokeStyle = String(val);
    },
    get globalAlpha(): number {
      return state.globalAlpha;
    },
    set globalAlpha(val: number) {
      checkFinite('globalAlpha', [val]);
      state.globalAlpha = val;
    },
    get lineWidth(): number {
      return state.lineWidth;
    },
    set lineWidth(val: number) {
      checkFinite('lineWidth', [val]);
      state.lineWidth = val;
    },
    get lineCap(): string {
      return state.lineCap;
    },
    set lineCap(val: string) {
      state.lineCap = String(val);
    },
    get lineJoin(): string {
      return state.lineJoin;
    },
    set lineJoin(val: string) {
      state.lineJoin = String(val);
    },
    get miterLimit(): number {
      return state.miterLimit;
    },
    set miterLimit(val: number) {
      checkFinite('miterLimit', [val]);
      state.miterLimit = val;
    },
    save(): void {
      stack.push({
        fillStyle: state.fillStyle,
        strokeStyle: state.strokeStyle,
        globalAlpha: state.globalAlpha,
        lineWidth: state.lineWidth,
        lineCap: state.lineCap,
        lineJoin: state.lineJoin,
        miterLimit: state.miterLimit,
        mat: { ...state.mat },
      });
      depth += 1;
      commands.push('save');
    },
    restore(): void {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev !== undefined) {
        state = prev;
      }
      commands.push('restore');
    },
    translate(x: number, y: number): void {
      checkFinite('translate', [x, y]);
      const m = state.mat;
      state.mat = {
        a: m.a,
        b: m.b,
        c: m.c,
        d: m.d,
        e: m.a * x + m.c * y + m.e,
        f: m.b * x + m.d * y + m.f,
      };
      commands.push(`translate(${fmtNum(x)},${fmtNum(y)})`);
    },
    rotate(angle: number): void {
      checkFinite('rotate', [angle]);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const m = state.mat;
      state.mat = {
        a: m.a * cos + m.c * sin,
        b: m.b * cos + m.d * sin,
        c: m.a * -sin + m.c * cos,
        d: m.b * -sin + m.d * cos,
        e: m.e,
        f: m.f,
      };
      rotations.push(normNum(angle));
      commands.push(`rotate(${fmtNum(angle)})`);
    },
    scale(sx: number, sy: number): void {
      checkFinite('scale', [sx, sy]);
      const m = state.mat;
      state.mat = {
        a: m.a * sx,
        b: m.b * sx,
        c: m.c * sy,
        d: m.d * sy,
        e: m.e,
        f: m.f,
      };
      commands.push(`scale(${fmtNum(sx)},${fmtNum(sy)})`);
    },
    setLineDash(segments: readonly number[]): void {
      commands.push(`setLineDash(${segments.map(fmtNum).join(',')})`);
    },
    beginPath(): void {
      commands.push('beginPath');
    },
    closePath(): void {
      commands.push('closePath');
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      const p = recordPt(x, y);
      commands.push(`moveTo(${fmtNum(p.x)},${fmtNum(p.y)})`);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      const p = recordPt(x, y);
      commands.push(`lineTo(${fmtNum(p.x)},${fmtNum(p.y)})`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      const cp = recordPt(cpx, cpy);
      const p = recordPt(x, y);
      commands.push(`quad(${fmtNum(cp.x)},${fmtNum(cp.y)},${fmtNum(p.x)},${fmtNum(p.y)})`);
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
      const cp1 = recordPt(cp1x, cp1y);
      const cp2 = recordPt(cp2x, cp2y);
      const p = recordPt(x, y);
      commands.push(
        `bezier(${fmtNum(cp1.x)},${fmtNum(cp1.y)},${fmtNum(cp2.x)},${fmtNum(cp2.y)},${fmtNum(p.x)},${fmtNum(p.y)})`,
      );
    },
    arc(
      x: number,
      y: number,
      radius: number,
      startAngle: number,
      endAngle: number,
      counterclockwise = false,
    ): void {
      checkFinite('arc', [x, y, radius, startAngle, endAngle]);
      const center = recordPt(x, y);
      const startPt = recordPt(
        x + radius * Math.cos(startAngle),
        y + radius * Math.sin(startAngle),
      );
      const endPt = recordPt(
        x + radius * Math.cos(endAngle),
        y + radius * Math.sin(endAngle),
      );
      commands.push(
        `arc(${fmtNum(center.x)},${fmtNum(center.y)},${fmtNum(radius)},s=${fmtNum(startPt.x)},${fmtNum(startPt.y)},e=${fmtNum(endPt.x)},${fmtNum(endPt.y)},${String(counterclockwise)})`,
      );
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rotation: number,
      startAngle: number,
      endAngle: number,
      counterclockwise = false,
    ): void {
      checkFinite('ellipse', [x, y, rx, ry, rotation, startAngle, endAngle]);
      const p = recordPt(x, y);
      commands.push(
        `ellipse(${fmtNum(p.x)},${fmtNum(p.y)},${fmtNum(rx)},${fmtNum(ry)},${fmtNum(rotation)},${fmtNum(startAngle)},${fmtNum(endAngle)},${String(counterclockwise)})`,
      );
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      const p = recordPt(x, y);
      commands.push(`rect(${fmtNum(p.x)},${fmtNum(p.y)},${fmtNum(w)},${fmtNum(h)})`);
    },
    fill(): void {
      commands.push(
        `fill(${state.fillStyle},a=${fmtNum(state.globalAlpha)})`,
      );
    },
    stroke(): void {
      commands.push(
        `stroke(${state.strokeStyle},lw=${fmtNum(state.lineWidth)},a=${fmtNum(state.globalAlpha)})`,
      );
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      const p = recordPt(x, y);
      commands.push(
        `fillRect(${fmtNum(p.x)},${fmtNum(p.y)},${fmtNum(w)},${fmtNum(h)},${state.fillStyle},a=${fmtNum(state.globalAlpha)})`,
      );
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      const p = recordPt(x, y);
      commands.push(
        `strokeRect(${fmtNum(p.x)},${fmtNum(p.y)},${fmtNum(w)},${fmtNum(h)},${state.strokeStyle},lw=${fmtNum(state.lineWidth)},a=${fmtNum(state.globalAlpha)})`,
      );
    },
  };

  return {
    ctx: rawCtx as unknown as CanvasRenderingContext2D,
    rotations,
    worldPts,
    commands,
    nonFiniteCalls,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanRecorder(rec: ParityRecorder, label: string, requireNonEmpty = true): void {
  expect(rec.nonFiniteCalls, `${label}: nonFiniteCalls`).toEqual([]);
  expect(rec.saveDepth(), `${label}: saveDepth`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: minSaveDepth`).toBe(0);
  if (requireNonEmpty) {
    expect(rec.commands.length, `${label}: expected non-empty canvas commands`).toBeGreaterThan(0);
    expect(rec.worldPts.length, `${label}: expected non-empty world geometry`).toBeGreaterThan(0);
  }
}

function getDirectorInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function drawElementStrikeById(
  element: ElementId,
  ctx: CanvasRenderingContext2D,
  effect: ElementalEffectView,
  t: number,
  e: number,
  alpha: number,
  opts: ElementalDrawOptions,
): void {
  switch (element) {
    case 'fire':
      drawFireStrike(ctx, effect, t, e, alpha, opts);
      break;
    case 'water':
      drawWaterStrike(ctx, effect, t, e, alpha, opts);
      break;
    case 'wood':
      drawWoodStrike(ctx, effect, t, e, alpha, opts);
      break;
    case 'metal':
      drawMetalStrike(ctx, effect, t, e, alpha, opts);
      break;
    case 'earth':
      drawEarthStrike(ctx, effect, t, e, alpha, opts);
      break;
  }
}

function makeStrikeEffect(
  element: ElementId,
  tilt: number | undefined,
  backRow = false,
): ElementalEffectView {
  const source = BATTLE_STAGE_SLOTS.allyFront;
  const target = backRow ? BATTLE_STAGE_SLOTS.foeBack : BATTLE_STAGE_SLOTS.foeFront;
  const dx = target.x - source.x;
  const dy = target.y - source.y;
  return {
    ageMs: 90,
    durationMs: 300,
    x: target.x,
    y: target.y,
    sourceX: source.x,
    sourceY: source.y,
    color: ELEMENT_COLORS[element],
    secondaryColor: PALETTE.amberBright,
    angle: Math.atan2(dy, dx),
    scale: 1.08,
    seedPhase: 1.25,
    isHeavy: false,
    element,
    skillTier: 'heavy',
    isBackRow: backRow,
    suppressCoreFlare: true,
    strikeTiltOffsetRad: tilt,
  };
}

function makeEvent(
  id: string,
  kind: BattleEventKind = 'hit',
): BattleEventView {
  return {
    id,
    kind,
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 28,
    effectiveness: 'neutral',
    label: '',
  };
}

function makeMultiHitTriggerContext(
  element: ElementId | null,
  multiHitIndex: number,
  multiHitTotal: number,
  delayMs = 0,
  backRow = false,
): VfxTriggerContext {
  return {
    sourcePos: BATTLE_STAGE_SLOTS.allyFront,
    targetPos: backRow ? BATTLE_STAGE_SLOTS.foeBack : BATTLE_STAGE_SLOTS.foeFront,
    element: element ?? undefined,
    skillTier: 'heavy',
    delayMs,
    multiHitIndex,
    multiHitTotal,
  };
}

function syncStageEffectSeedPhases(source: BattleVfxDirector, target: BattleVfxDirector): void {
  const srcFx = getDirectorInternals(source).stageEffects;
  const dstFx = getDirectorInternals(target).stageEffects;
  expect(dstFx.length).toBe(srcFx.length);
  for (let i = 0; i < srcFx.length; i += 1) {
    const s = srcFx[i];
    const d = dstFx[i];
    if (s !== undefined && d !== undefined) {
      expect(d.kind).toBe(s.kind);
      d.seedPhase = s.seedPhase;
    }
  }
}

function renderStrikeArcEffectsOnly(dir: BattleVfxDirector): ParityRecorder {
  const rec = createParityRecorder();
  const internals = getDirectorInternals(dir);
  for (const fx of internals.stageEffects) {
    if (fx.kind === 'strike_arc' && fx.ageMs >= 0) {
      internals.drawStageEffect(rec.ctx, fx, VIEWPORT.width, VIEWPORT.height);
    }
  }
  assertCleanRecorder(rec, 'renderStrikeArcEffectsOnly');
  return rec;
}

describe('R28-3 — Multi-hit strikeTiltOffsetRad live reducedMotion / reducedStimulus parity', () => {
  describe('Direct draw*Strike helpers (all 5 elements)', () => {
    const calmConfigs: ReadonlyArray<{
      readonly label: string;
      readonly opts: ElementalDrawOptions;
    }> = [
      { label: 'reducedMotion=true', opts: getElementalDrawOptions(true, false) },
      { label: 'reducedStimulus=true', opts: getElementalDrawOptions(false, true) },
      { label: 'both calm flags=true', opts: getElementalDrawOptions(true, true) },
    ];

    it.each(ALL_ELEMENTS)(
      'gates non-zero strikeTiltOffsetRad to exact 0 for %s across front/back row and all calm modes',
      (element) => {
        for (const backRow of [false, true]) {
          for (const { label, opts } of calmConfigs) {
            const baselineZero = createParityRecorder();
            drawElementStrikeById(
              element,
              baselineZero.ctx,
              makeStrikeEffect(element, 0, backRow),
              0.3,
              0.55,
              0.92,
              opts,
            );
            assertCleanRecorder(baselineZero, `${element}/${label}/zero`);

            const baselineUndef = createParityRecorder();
            drawElementStrikeById(
              element,
              baselineUndef.ctx,
              makeStrikeEffect(element, undefined, backRow),
              0.3,
              0.55,
              0.92,
              opts,
            );
            assertCleanRecorder(baselineUndef, `${element}/${label}/undef`);
            expect(baselineUndef.commands).toEqual(baselineZero.commands);

            for (const tilt of [0.34, -0.34, 0.18, -0.18, 2.5, -2.5]) {
              const rec = createParityRecorder();
              drawElementStrikeById(
                element,
                rec.ctx,
                makeStrikeEffect(element, tilt, backRow),
                0.3,
                0.55,
                0.92,
                opts,
              );
              assertCleanRecorder(rec, `${element}/backRow=${String(backRow)}/${label}/tilt=${tilt}`);
              expect(
                rec.rotations,
                `${element} backRow=${String(backRow)} ${label} tilt=${tilt}: rotations must match 0-tilt calm baseline`,
              ).toEqual(baselineZero.rotations);
              expect(
                rec.worldPts,
                `${element} backRow=${String(backRow)} ${label} tilt=${tilt}: world geometry must match 0-tilt calm baseline`,
              ).toEqual(baselineZero.worldPts);
              expect(
                rec.commands,
                `${element} backRow=${String(backRow)} ${label} tilt=${tilt}: full canvas command stream must match 0-tilt calm baseline`,
              ).toEqual(baselineZero.commands);
            }
          }
        }
      },
    );

    it.each(ALL_ELEMENTS)(
      'preserves full-mode non-zero tilt distinction, ±π/2 clamping, non-finite fallback, and non-destructive toggle symmetry for %s',
      (element) => {
        const fullOpts = getElementalDrawOptions(false, false);
        const rmOpts = getElementalDrawOptions(true, false);
        const rsOpts = getElementalDrawOptions(false, true);

        const zeroEffect = makeStrikeEffect(element, 0, false);
        const posEffect = makeStrikeEffect(element, 0.34, false);
        const negEffect = makeStrikeEffect(element, -0.34, false);

        const recZero = createParityRecorder();
        drawElementStrikeById(element, recZero.ctx, zeroEffect, 0.3, 0.55, 0.92, fullOpts);
        assertCleanRecorder(recZero, `${element}/full/0`);

        const recPos = createParityRecorder();
        drawElementStrikeById(element, recPos.ctx, posEffect, 0.3, 0.55, 0.92, fullOpts);
        assertCleanRecorder(recPos, `${element}/full/+0.34`);

        const recNeg = createParityRecorder();
        drawElementStrikeById(element, recNeg.ctx, negEffect, 0.3, 0.55, 0.92, fullOpts);
        assertCleanRecorder(recNeg, `${element}/full/-0.34`);

        expect(
          recPos.rotations,
          `${element}: full mode +0.34 tilt must produce distinct rotation from 0 tilt`,
        ).not.toEqual(recZero.rotations);
        expect(
          recNeg.rotations,
          `${element}: full mode -0.34 tilt must produce distinct rotation from 0 tilt`,
        ).not.toEqual(recZero.rotations);
        expect(
          recPos.rotations,
          `${element}: full mode +0.34 tilt must differ from -0.34 tilt`,
        ).not.toEqual(recNeg.rotations);
        expect(recPos.worldPts).not.toEqual(recZero.worldPts);

        // Extreme tilt clamping parity (±4.0 clamps identically to ±π/2)
        const recClampMax = createParityRecorder();
        drawElementStrikeById(
          element,
          recClampMax.ctx,
          makeStrikeEffect(element, Math.PI * 0.5, false),
          0.3,
          0.55,
          0.92,
          fullOpts,
        );
        const recOverflow = createParityRecorder();
        drawElementStrikeById(
          element,
          recOverflow.ctx,
          makeStrikeEffect(element, 4.0, false),
          0.3,
          0.55,
          0.92,
          fullOpts,
        );
        expect(recOverflow.commands).toEqual(recClampMax.commands);

        // Non-finite tilts safely fall back to 0 in full mode
        for (const badTilt of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
          const recBad = createParityRecorder();
          drawElementStrikeById(
            element,
            recBad.ctx,
            makeStrikeEffect(element, badTilt, false),
            0.3,
            0.55,
            0.92,
            fullOpts,
          );
          assertCleanRecorder(recBad, `${element}/full/nonFinite`);
          expect(recBad.commands).toEqual(recZero.commands);
        }

        // Non-destructive full -> calm -> full on the same effect object
        const recDuringRm = createParityRecorder();
        drawElementStrikeById(element, recDuringRm.ctx, posEffect, 0.3, 0.55, 0.92, rmOpts);
        const recDuringRs = createParityRecorder();
        drawElementStrikeById(element, recDuringRs.ctx, posEffect, 0.3, 0.55, 0.92, rsOpts);
        const recRestored = createParityRecorder();
        drawElementStrikeById(element, recRestored.ctx, posEffect, 0.3, 0.55, 0.92, fullOpts);

        expect(posEffect.strikeTiltOffsetRad).toBe(0.34);
        expect(recRestored.commands).toEqual(recPos.commands);
      },
    );
  });

  describe('BattleVfxDirector live calm parity (all 5 elements + untyped)', () => {
    it.each(ALL_STRIKE_KINDS.map((el) => [el ?? 'untyped', el] as const))(
      'matches steady-state setReducedMotion(true) with 1:1 parity on full public draw() after live toggle for %s (hit & crit, front & back row)',
      (elemLabel, element) => {
        for (const kind of ['hit', 'crit'] as const) {
          for (const backRow of [false, true]) {
            for (const multiHitIndex of [1, 2] as const) {
              const ctx = makeMultiHitTriggerContext(element, multiHitIndex, 3, 0, backRow);
              const event = makeEvent(`r28_rm_${elemLabel}_${kind}_${multiHitIndex}`, kind);

              // Live-switched: enqueue in full mode, then toggle reducedMotion(true)
              const liveDir = new BattleVfxDirector();
              liveDir.trigger(event, ctx);

              const liveStrikes = getDirectorInternals(liveDir).stageEffects.filter(
                (fx) => fx.kind === 'strike_arc',
              );
              expect(liveStrikes.length, `${elemLabel}/${kind}: expected 1 strike_arc`).toBe(1);
              const expectedTilt = multiHitIndex === 1 ? 0.34 : -0.34;
              expect(
                liveStrikes[0]?.strikeTiltOffsetRad,
                `${elemLabel}/${kind}: full-mode enqueue must record non-zero strikeTiltOffsetRad`,
              ).toBe(expectedTilt);

              liveDir.setReducedMotion(true);
              // Non-destructive: strikeTiltOffsetRad must remain preserved in data
              expect(
                liveStrikes[0]?.strikeTiltOffsetRad,
                `${elemLabel}/${kind}: setReducedMotion(true) must not destructively zero strikeTiltOffsetRad`,
              ).toBe(expectedTilt);

              liveDir.update(0.04);
              const liveRec = createParityRecorder();
              liveDir.draw(liveRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
              assertCleanRecorder(liveRec, `${elemLabel}/${kind}/live-rm`);

              // Steady-state: setReducedMotion(true) BEFORE enqueue
              const steadyDir = new BattleVfxDirector();
              steadyDir.setReducedMotion(true);
              steadyDir.trigger(event, ctx);
              const steadyStrikes = getDirectorInternals(steadyDir).stageEffects.filter(
                (fx) => fx.kind === 'strike_arc',
              );
              expect(steadyStrikes[0]?.strikeTiltOffsetRad).toBe(0);

              // First verify untouched rotation parity before aligning RNG seedPhase
              // (full-mode addCameraShake advances the per-event visual RNG ahead of strikeSeedPhase)
              steadyDir.update(0.04);
              const steadyRawRec = createParityRecorder();
              steadyDir.draw(steadyRawRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
              assertCleanRecorder(steadyRawRec, `${elemLabel}/${kind}/steady-rm-raw`);
              expect(
                liveRec.rotations,
                `${elemLabel}/${kind} backRow=${String(backRow)} hit#${multiHitIndex}: live RM rotations must match steady-state RM`,
              ).toEqual(steadyRawRec.rotations);

              // Align only seedPhase (leaving strikeTiltOffsetRad = 0 on steadyDir) to verify 1:1 geometry & command parity
              syncStageEffectSeedPhases(liveDir, steadyDir);
              const steadyRec = createParityRecorder();
              steadyDir.draw(steadyRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
              assertCleanRecorder(steadyRec, `${elemLabel}/${kind}/steady-rm`);

              expect(
                liveRec.rotations,
                `${elemLabel}/${kind} backRow=${String(backRow)} hit#${multiHitIndex}: live RM rotations must match steady-state RM`,
              ).toEqual(steadyRec.rotations);
              expect(
                liveRec.worldPts,
                `${elemLabel}/${kind} backRow=${String(backRow)} hit#${multiHitIndex}: live RM worldPts must match steady-state RM`,
              ).toEqual(steadyRec.worldPts);
              expect(
                liveRec.commands,
                `${elemLabel}/${kind} backRow=${String(backRow)} hit#${multiHitIndex}: live RM full draw() commands must match steady-state RM`,
              ).toEqual(steadyRec.commands);
            }
          }
        }
      },
    );

    it.each(ALL_STRIKE_KINDS.map((el) => [el ?? 'untyped', el] as const))(
      'matches steady-state setReducedStimulus(true) with 1:1 parity for %s (strike_arc parity + full public draw() zero-tilt parity)',
      (elemLabel, element) => {
        for (const backRow of [false, true]) {
          for (const multiHitIndex of [1, 2] as const) {
            const ctx = makeMultiHitTriggerContext(element, multiHitIndex, 3, 0, backRow);
            const event = makeEvent(`r28_rs_${elemLabel}_${multiHitIndex}`, 'hit');

            // 1. Live-switched reducedStimulus(true)
            const liveDir = new BattleVfxDirector();
            liveDir.trigger(event, ctx);
            const liveStrikes = getDirectorInternals(liveDir).stageEffects.filter(
              (fx) => fx.kind === 'strike_arc',
            );
            const expectedTilt = multiHitIndex === 1 ? 0.34 : -0.34;
            expect(liveStrikes[0]?.strikeTiltOffsetRad).toBe(expectedTilt);

            liveDir.setReducedStimulus(true);
            // Non-destructive check
            expect(
              liveStrikes[0]?.strikeTiltOffsetRad,
              `${elemLabel}: setReducedStimulus(true) must not destructively zero strikeTiltOffsetRad`,
            ).toBe(expectedTilt);
            liveDir.update(0.04);

            // 2. Steady-state reducedStimulus(true)
            const steadyDir = new BattleVfxDirector();
            steadyDir.setReducedStimulus(true);
            steadyDir.trigger(event, ctx);
            const steadyStrikes = getDirectorInternals(steadyDir).stageEffects.filter(
              (fx) => fx.kind === 'strike_arc',
            );
            expect(steadyStrikes[0]?.strikeTiltOffsetRad).toBe(0);
            steadyDir.update(0.04);

            // Direct strike_arc draw parity against steady-state reducedStimulus
            const liveStrikeRec = renderStrikeArcEffectsOnly(liveDir);
            const steadyRawStrikeRec = renderStrikeArcEffectsOnly(steadyDir);
            expect(
              liveStrikeRec.rotations,
              `${elemLabel} backRow=${String(backRow)} hit#${multiHitIndex}: live RS strike rotations must match steady-state RS`,
            ).toEqual(steadyRawStrikeRec.rotations);

            // Align only seedPhase (leaving strikeTiltOffsetRad = 0 on steadyDir) to verify 1:1 geometry & command parity
            syncStageEffectSeedPhases(liveDir, steadyDir);
            const steadyStrikeRec = renderStrikeArcEffectsOnly(steadyDir);
            expect(
              liveStrikeRec.rotations,
              `${elemLabel} backRow=${String(backRow)} hit#${multiHitIndex}: live RS strike rotations must match steady-state RS`,
            ).toEqual(steadyStrikeRec.rotations);
            expect(
              liveStrikeRec.worldPts,
              `${elemLabel} backRow=${String(backRow)} hit#${multiHitIndex}: live RS strike worldPts must match steady-state RS`,
            ).toEqual(steadyStrikeRec.worldPts);
            expect(
              liveStrikeRec.commands,
              `${elemLabel} backRow=${String(backRow)} hit#${multiHitIndex}: live RS strike commands must match steady-state RS`,
            ).toEqual(steadyStrikeRec.commands);

            // 3. Full public draw() parity against identical director with zeroed tilt & curvature
            const zeroTiltDir = new BattleVfxDirector();
            zeroTiltDir.trigger(event, ctx);
            for (const fx of getDirectorInternals(zeroTiltDir).stageEffects) {
              if (fx.kind === 'strike_arc') fx.strikeTiltOffsetRad = 0;
              if (fx.kind === 'element_projectile') fx.arcCurvature = 0;
            }
            zeroTiltDir.setReducedStimulus(true);
            zeroTiltDir.update(0.04);

            const liveDrawRec = createParityRecorder();
            liveDir.draw(liveDrawRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
            assertCleanRecorder(liveDrawRec, `${elemLabel}/live-rs-draw`);

            const zeroDrawRec = createParityRecorder();
            zeroTiltDir.draw(zeroDrawRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
            assertCleanRecorder(zeroDrawRec, `${elemLabel}/zero-rs-draw`);

            expect(
              liveDrawRec.commands,
              `${elemLabel} backRow=${String(backRow)} hit#${multiHitIndex}: live RS full draw() must match zero-tilt reference`,
            ).toEqual(zeroDrawRec.commands);
          }
        }
      },
    );

    it.each(ALL_STRIKE_KINDS.map((el) => [el ?? 'untyped', el] as const))(
      'gates all 3 staggered hits (0/45/90ms) when live-switching mid-combo for %s and restores exact tilt on same-frame false -> true -> false',
      (elemLabel, element) => {
        const delays = [0, 45, 90] as const;

        // Build full-mode 3-hit combo
        const dir = new BattleVfxDirector();
        for (let i = 0; i < delays.length; i += 1) {
          dir.trigger(
            makeEvent(`r28_combo_${elemLabel}_${i}`, 'hit'),
            makeMultiHitTriggerContext(element, i, 3, delays[i]),
          );
        }
        // Advance 160ms in seconds so hitstop completes and all 3 strikes are simultaneously active
        dir.update(0.16);

        const strikes = getDirectorInternals(dir).stageEffects.filter(
          (fx) => fx.kind === 'strike_arc',
        );
        expect(strikes.length, `${elemLabel}: expected 3 active strikes`).toBe(3);
        for (const s of strikes) {
          expect(s.ageMs, `${elemLabel}: every strike must be active (ageMs >= 0)`).toBeGreaterThanOrEqual(0);
        }
        expect(strikes.map((s) => s.strikeTiltOffsetRad)).toEqual([0, 0.34, -0.34]);

        // Full mode before calm toggle
        const fullBefore = renderStrikeArcEffectsOnly(dir);

        // Zero-tilt reference in full mode to verify tilt actually takes effect in full mode
        const zeroFullDir = new BattleVfxDirector();
        for (let i = 0; i < delays.length; i += 1) {
          zeroFullDir.trigger(
            makeEvent(`r28_combo_${elemLabel}_${i}`, 'hit'),
            makeMultiHitTriggerContext(element, i, 3, delays[i]),
          );
        }
        for (const fx of getDirectorInternals(zeroFullDir).stageEffects) {
          if (fx.kind === 'strike_arc') fx.strikeTiltOffsetRad = 0;
        }
        zeroFullDir.update(0.16);
        const zeroFullRec = renderStrikeArcEffectsOnly(zeroFullDir);

        expect(
          fullBefore.rotations,
          `${elemLabel}: full-mode 3-hit combo rotations must differ from 0-tilt baseline`,
        ).not.toEqual(zeroFullRec.rotations);
        expect(
          fullBefore.worldPts,
          `${elemLabel}: full-mode 3-hit combo world geometry must differ from 0-tilt baseline`,
        ).not.toEqual(zeroFullRec.worldPts);

        // Same-frame toggle cycle: false -> reducedMotion(true) -> false
        dir.setReducedMotion(true);
        expect(strikes.map((s) => s.strikeTiltOffsetRad)).toEqual([0, 0.34, -0.34]);
        const duringRm = renderStrikeArcEffectsOnly(dir);

        zeroFullDir.setReducedMotion(true);
        const zeroDuringRm = renderStrikeArcEffectsOnly(zeroFullDir);
        expect(
          duringRm.commands,
          `${elemLabel}: mid-combo live RM must match 0-tilt RM baseline`,
        ).toEqual(zeroDuringRm.commands);

        dir.setReducedMotion(false);
        expect(strikes.map((s) => s.strikeTiltOffsetRad)).toEqual([0, 0.34, -0.34]);
        const afterRmReturn = renderStrikeArcEffectsOnly(dir);
        expect(
          afterRmReturn.rotations,
          `${elemLabel}: same-frame RM false->true->false must preserve exact rotations`,
        ).toEqual(fullBefore.rotations);

        // Same-frame toggle cycle: false -> reducedStimulus(true) -> false
        dir.setReducedStimulus(true);
        expect(strikes.map((s) => s.strikeTiltOffsetRad)).toEqual([0, 0.34, -0.34]);
        const duringRs = renderStrikeArcEffectsOnly(dir);

        zeroFullDir.setReducedMotion(false);
        zeroFullDir.setReducedStimulus(true);
        const zeroDuringRs = renderStrikeArcEffectsOnly(zeroFullDir);
        expect(
          duringRs.commands,
          `${elemLabel}: mid-combo live RS must match 0-tilt RS baseline`,
        ).toEqual(zeroDuringRs.commands);

        dir.setReducedStimulus(false);
        expect(strikes.map((s) => s.strikeTiltOffsetRad)).toEqual([0, 0.34, -0.34]);
        const afterRsReturn = renderStrikeArcEffectsOnly(dir);
        expect(
          afterRsReturn.rotations,
          `${elemLabel}: same-frame RS false->true->false must preserve exact rotations`,
        ).toEqual(fullBefore.rotations);
      },
    );

    it('clamps extreme untyped fallback strikeTiltOffsetRad consistently with resolveStrikeTiltOffset and zeroes it in calm modes', () => {
      const makeUntypedDirector = (tilt: number): BattleVfxDirector => {
        const dir = new BattleVfxDirector();
        dir.trigger(
          makeEvent('r28_untyped_edge', 'hit'),
          makeMultiHitTriggerContext(null, 1, 3, 0, false),
        );
        const strike = getDirectorInternals(dir).stageEffects.find(
          (fx) => fx.kind === 'strike_arc',
        );
        expect(strike).toBeDefined();
        if (strike !== undefined) {
          strike.strikeTiltOffsetRad = tilt;
        }
        dir.update(0.03);
        return dir;
      };

      const fullZero = renderStrikeArcEffectsOnly(makeUntypedDirector(0));
      const fullHalfPi = renderStrikeArcEffectsOnly(makeUntypedDirector(Math.PI * 0.5));
      const fullOverflow = renderStrikeArcEffectsOnly(makeUntypedDirector(4.0));
      const fullNegHalfPi = renderStrikeArcEffectsOnly(makeUntypedDirector(-Math.PI * 0.5));
      const fullUnderflow = renderStrikeArcEffectsOnly(makeUntypedDirector(-4.0));
      const fullNaN = renderStrikeArcEffectsOnly(makeUntypedDirector(Number.NaN));

      expect(fullOverflow.rotations).toEqual(fullHalfPi.rotations);
      expect(fullUnderflow.rotations).toEqual(fullNegHalfPi.rotations);
      expect(fullNaN.rotations).toEqual(fullZero.rotations);
      expect(fullHalfPi.rotations).not.toEqual(fullZero.rotations);

      // Live calm switches on extreme untyped tilt must zero out tilt completely
      const rmOverflow = makeUntypedDirector(4.0);
      rmOverflow.setReducedMotion(true);
      const rmZero = makeUntypedDirector(0);
      rmZero.setReducedMotion(true);
      expect(renderStrikeArcEffectsOnly(rmOverflow).commands).toEqual(
        renderStrikeArcEffectsOnly(rmZero).commands,
      );

      const rsOverflow = makeUntypedDirector(-4.0);
      rsOverflow.setReducedStimulus(true);
      const rsZero = makeUntypedDirector(0);
      rsZero.setReducedStimulus(true);
      expect(renderStrikeArcEffectsOnly(rsOverflow).commands).toEqual(
        renderStrikeArcEffectsOnly(rsZero).commands,
      );
    });
  });
});
