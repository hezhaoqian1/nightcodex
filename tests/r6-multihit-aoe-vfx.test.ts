import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import {
  drawAoeSweepEffect,
  drawElementProjectile,
  getElementalDrawOptions,
  type ElementalEffectView,
} from '../src/render/vfxElements';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface RecordedGradientStop {
  readonly offset: number;
  readonly color: string;
}

interface MockGradient {
  readonly kind: 'linear' | 'radial';
  readonly stops: RecordedGradientStop[];
  addColorStop(offset: number, color: string): void;
}

type PaintStyle = string | MockGradient;

interface PaintOpRecord {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: PaintStyle;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
}

interface AffineMatrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface CanvasState {
  fillStyle: PaintStyle;
  strokeStyle: PaintStyle;
  font: string;
  globalAlpha: number;
  globalCompositeOperation: string;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  miterLimit: number;
  textAlign: string;
  textBaseline: string;
}

interface RecordedArc {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRadius: number;
  readonly worldRadiusX: number;
  readonly worldRadiusY: number;
}

interface RecordedEllipse {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRx: number;
  readonly worldRy: number;
}

interface TestCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opNames: string[];
  readonly paints: PaintOpRecord[];
  readonly rotations: number[];
  readonly worldPts: Point2D[];
  readonly quadCtrlPts: Point2D[];
  readonly bezierCtrlPts: Point2D[];
  readonly arcs: RecordedArc[];
  readonly ellipses: RecordedEllipse[];
  readonly beziers: number;
  readonly quadratics: number;
  readonly lineTos: number;
  readonly fills: PaintStyle[];
  readonly strokes: number;
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

interface InternalStageEffect {
  readonly kind: string;
  readonly ageMs: number;
  readonly durationMs: number;
  readonly x: number;
  readonly y: number;
  readonly sourceX: number;
  readonly sourceY: number;
  readonly color: string;
  readonly secondaryColor: string;
  readonly scale: number;
  readonly element?: ElementId | null;
  readonly suppressCoreFlare?: boolean;
  readonly arcCurvature?: number;
  readonly strikeTiltOffsetRad?: number;
  readonly spanX?: number;
  readonly spanY?: number;
  readonly sourceId?: string | null;
}

interface InternalUnitMotion {
  readonly unitId: string;
  readonly kind: string;
  readonly delayMs: number;
  readonly durationMs: number;
  readonly distance: number;
}

interface InternalCameraShake {
  readonly ageMs: number;
  readonly durationMs: number;
  readonly amplitude: number;
}

interface InternalParticle {
  readonly active: boolean;
  readonly kind: string;
  readonly ageMs: number;
}

interface DirectorInternals {
  readonly stageEffects: InternalStageEffect[];
  readonly unitMotions: InternalUnitMotion[];
  readonly hitFlashes: Array<{ readonly unitId: string; readonly ageMs: number; readonly durationMs: number }>;
  readonly shakes: InternalCameraShake[];
  readonly pendingHitstops: Array<{ readonly delayRemainingMs: number; readonly durationMs: number }>;
  readonly particles: InternalParticle[];
}

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];

function parseColorAlpha(style: PaintStyle): number {
  if (typeof style !== 'string') {
    let maxStop = 0;
    for (const s of style.stops) {
      const a = parseColorAlpha(s.color);
      if (a > maxStop) maxStop = a;
    }
    return maxStop;
  }
  const rgba = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i.exec(style);
  if (rgba?.[1]) {
    return Number(rgba[1]);
  }
  return 1;
}

function isPureWhite(style: PaintStyle): boolean {
  if (typeof style !== 'string') {
    return style.stops.some((s) => isPureWhite(s.color));
  }
  const c = style.trim().toLowerCase().replace(/\s+/g, '');
  return (
    c === '#fff' ||
    c === '#ffff' ||
    c === '#ffffff' ||
    c === 'white' ||
    c === 'rgb(255,255,255)' ||
    c.startsWith('rgba(255,255,255,')
  );
}

function isWarmIvoryStyle(style: PaintStyle): boolean {
  if (typeof style !== 'string') {
    return style.stops.some((s) => isWarmIvoryStyle(s.color));
  }
  const low = style.trim().toLowerCase().replace(/\s+/g, '');
  return low === '#fff6df' || low.startsWith('rgba(255,246,223,') || low === 'rgb(255,246,223)';
}

function createRecorder(minimal = false): TestCanvasRecorder {
  const opNames: string[] = [];
  const paints: PaintOpRecord[] = [];
  const rotations: number[] = [];
  const worldPts: Point2D[] = [];
  const quadCtrlPts: Point2D[] = [];
  const bezierCtrlPts: Point2D[] = [];
  const arcs: RecordedArc[] = [];
  const ellipses: RecordedEllipse[] = [];
  const fills: PaintStyle[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];

  let depth = 0;
  let minDepth = 0;
  let beziers = 0;
  let quadratics = 0;
  let lineTos = 0;
  let strokes = 0;

  let m: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let state: CanvasState = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    font: '12px sans-serif',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    textAlign: 'start',
    textBaseline: 'alphabetic',
  };
  const stack: Array<{ state: CanvasState; mat: AffineMatrix }> = [];

  const toWorld = (x: number, y: number): Point2D => ({
    x: m.a * x + m.c * y + m.e,
    y: m.b * x + m.d * y + m.f,
  });

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const makeGrad = (kind: 'linear' | 'radial', coords: readonly number[]): MockGradient => {
    checkFinite(`${kind}Gradient`, coords);
    if (kind === 'radial' && ((coords[2] ?? 0) < 0 || (coords[5] ?? 0) < 0)) {
      domainViolations.push(`radialGradient negative radius: ${coords.join(',')}`);
    }
    const stops: RecordedGradientStop[] = [];
    opNames.push(`${kind}Gradient`);
    return {
      kind,
      stops,
      addColorStop(offset: number, color: string) {
        checkFinite('addColorStop', [offset]);
        if (offset < 0 || offset > 1) {
          domainViolations.push(`addColorStop out of range: ${offset}`);
        }
        stops.push({ offset, color });
      },
    };
  };

  const ctxObj: Record<string, unknown> = {
    get fillStyle(): PaintStyle {
      return state.fillStyle;
    },
    set fillStyle(v: PaintStyle) {
      state.fillStyle = v;
    },
    get strokeStyle(): PaintStyle {
      return state.strokeStyle;
    },
    set strokeStyle(v: PaintStyle) {
      state.strokeStyle = v;
    },
    get font(): string {
      return state.font;
    },
    set font(v: string) {
      state.font = v;
    },
    get globalAlpha(): number {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      if (v < 0 || v > 1) {
        domainViolations.push(`globalAlpha out of range: ${v}`);
      }
      state.globalAlpha = v;
    },
    get globalCompositeOperation(): string {
      return state.globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      state.globalCompositeOperation = v;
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
    get miterLimit(): number {
      return state.miterLimit;
    },
    set miterLimit(v: number) {
      checkFinite('miterLimit', [v]);
      state.miterLimit = v;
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
    save() {
      depth += 1;
      stack.push({ state: { ...state }, mat: { ...m } });
      opNames.push('save');
    },
    restore() {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev) {
        state = prev.state;
        m = prev.mat;
      }
      opNames.push('restore');
    },
    translate(tx: number, ty: number) {
      checkFinite('translate', [tx, ty]);
      m = { ...m, e: m.a * tx + m.c * ty + m.e, f: m.b * tx + m.d * ty + m.f };
      opNames.push('translate');
    },
    scale(sx: number, sy: number) {
      checkFinite('scale', [sx, sy]);
      m = { ...m, a: m.a * sx, b: m.b * sx, c: m.c * sy, d: m.d * sy };
      opNames.push('scale');
    },
    rotate(ang: number) {
      checkFinite('rotate', [ang]);
      rotations.push(ang);
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      m = {
        a: m.a * cos + m.c * sin,
        b: m.b * cos + m.d * sin,
        c: m.c * cos - m.a * sin,
        d: m.d * cos - m.b * sin,
        e: m.e,
        f: m.f,
      };
      opNames.push('rotate');
    },
    beginPath() {
      opNames.push('beginPath');
    },
    closePath() {
      opNames.push('closePath');
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      worldPts.push(toWorld(x, y));
      opNames.push('moveTo');
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      lineTos += 1;
      worldPts.push(toWorld(x, y));
      opNames.push('lineTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      checkFinite('arc', [x, y, r, sa, ea]);
      if (r < 0) domainViolations.push(`arc negative radius: ${r}`);
      const wCenter = toWorld(x, y);
      const scaleFactor = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      const worldRadiusX = r * Math.hypot(m.a, m.c);
      const worldRadiusY = r * Math.hypot(m.b, m.d);
      arcs.push({
        worldX: wCenter.x,
        worldY: wCenter.y,
        worldRadius: r * scaleFactor,
        worldRadiusX,
        worldRadiusY,
      });
      opNames.push('arc');
    },
    rect(x: number, y: number, w: number, h: number) {
      checkFinite('rect', [x, y, w, h]);
      opNames.push('rect');
    },
    clip() {
      opNames.push('clip');
    },
    stroke() {
      strokes += 1;
      paints.push({
        op: 'stroke',
        style: state.strokeStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
      });
      opNames.push('stroke');
    },
    fill() {
      fills.push(state.fillStyle);
      paints.push({
        op: 'fill',
        style: state.fillStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
      });
      opNames.push('fill');
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite('strokeRect', [x, y, w, h]);
      strokes += 1;
      paints.push({
        op: 'strokeRect',
        style: state.strokeStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
      });
      opNames.push('strokeRect');
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
      fills.push(state.fillStyle);
      paints.push({
        op: 'fillRect',
        style: state.fillStyle,
        globalAlpha: state.globalAlpha,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
      });
      opNames.push('fillRect');
    },
    clearRect(x: number, y: number, w: number, h: number) {
      checkFinite('clearRect', [x, y, w, h]);
      opNames.push('clearRect');
    },
    fillText(text: string, x: number, y: number) {
      checkFinite('fillText', [x, y]);
      void text;
      opNames.push('fillText');
    },
    strokeText(text: string, x: number, y: number) {
      checkFinite('strokeText', [x, y]);
      void text;
      opNames.push('strokeText');
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      return makeGrad('linear', [x0, y0, x1, y1]);
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      return makeGrad('radial', [x0, y0, r0, x1, y1, r1]);
    },
  };

  if (!minimal) {
    ctxObj.ellipse = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      sa: number,
      ea: number,
    ) => {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      if (rx < 0 || ry < 0) domainViolations.push(`ellipse negative radius: ${rx},${ry}`);
      const wCenter = toWorld(x, y);
      ellipses.push({
        worldX: wCenter.x,
        worldY: wCenter.y,
        worldRx: Math.hypot(m.a * rx, m.c * ry),
        worldRy: Math.hypot(m.b * rx, m.d * ry),
      });
      opNames.push('ellipse');
    };
    ctxObj.bezierCurveTo = (
      c1x: number,
      c1y: number,
      c2x: number,
      c2y: number,
      x: number,
      y: number,
    ) => {
      checkFinite('bezierCurveTo', [c1x, c1y, c2x, c2y, x, y]);
      beziers += 1;
      const wcp1 = toWorld(c1x, c1y);
      const wcp2 = toWorld(c2x, c2y);
      bezierCtrlPts.push(wcp1, wcp2);
      worldPts.push(wcp1, wcp2, toWorld(x, y));
      opNames.push('bezierCurveTo');
    };
    ctxObj.quadraticCurveTo = (cx: number, cy: number, x: number, y: number) => {
      checkFinite('quadraticCurveTo', [cx, cy, x, y]);
      quadratics += 1;
      const wcp = toWorld(cx, cy);
      quadCtrlPts.push(wcp);
      worldPts.push(wcp, toWorld(x, y));
      opNames.push('quadraticCurveTo');
    };
    ctxObj.setLineDash = (seg: readonly number[]) => {
      checkFinite('setLineDash', seg);
    };
    ctxObj.measureText = (text: string) => ({ width: text.length * 10 });
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    opNames,
    paints,
    rotations,
    worldPts,
    quadCtrlPts,
    bezierCtrlPts,
    arcs,
    ellipses,
    get beziers() {
      return beziers;
    },
    get quadratics() {
      return quadratics;
    },
    get lineTos() {
      return lineTos;
    },
    fills,
    get strokes() {
      return strokes;
    },
    nonFiniteCalls,
    domainViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function getInternals(director: BattleVfxDirector): DirectorInternals {
  return director as unknown as DirectorInternals;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind,
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_1',
    value: overrides.value !== undefined ? overrides.value : 28,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'neutral',
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

function assertCleanCanvas(rec: TestCanvasRecorder): void {
  expect(rec.saveDepth()).toBe(0);
  expect(rec.minSaveDepth()).toBe(0);
  expect(rec.nonFiniteCalls).toEqual([]);
  expect(rec.domainViolations).toEqual([]);
  for (const p of rec.paints) {
    expect(isPureWhite(p.style), 'Pure white paint is forbidden').toBe(false);
  }
}

describe('R6 Track A — Multi-Hit Staggered Trajectories', () => {
  it('spawns 3 distinct non-coalesced projectiles & strikes with alternating clamped arcCurvature and strikeTiltOffsetRad across 0/45/90ms', () => {
    for (const element of ALL_ELEMENTS) {
      const dir = new BattleVfxDirector();
      const delays = [0, 45, 90] as const;
      for (let i = 0; i < delays.length; i += 1) {
        dir.trigger(
          makeEvent({ id: `mh_${element}_${i}`, kind: 'hit', value: 18 }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            skillTier: 'heavy',
            delayMs: delays[i],
            multiHitIndex: i,
            multiHitTotal: 3,
          },
        );
      }

      const internals = getInternals(dir);
      const projectiles = internals.stageEffects.filter((e) => e.kind === 'element_projectile');
      const strikes = internals.stageEffects.filter((e) => e.kind === 'strike_arc');

      expect(projectiles.length, `${element}: expected 3 distinct projectiles`).toBe(3);
      expect(strikes.length, `${element}: expected 3 distinct strikes`).toBe(3);

      const curvatures = projectiles.map((p) => p.arcCurvature ?? 0);
      const tilts = strikes.map((s) => s.strikeTiltOffsetRad ?? 0);

      // Clamped safely within [-46, 46]
      for (const c of curvatures) {
        expect(Math.abs(c)).toBeLessThanOrEqual(46);
      }
      // Hit 1 and hit 2 must alternate signs and all 3 curvatures must be distinct
      expect(Math.abs(curvatures[1]!)).toBeGreaterThanOrEqual(20);
      expect(Math.abs(curvatures[2]!)).toBeGreaterThanOrEqual(20);
      expect(Math.sign(curvatures[1]!)).toBe(-Math.sign(curvatures[2]!));
      expect(new Set(curvatures).size).toBe(3);

      // Consecutive strikes form a crossing combo with alternating tilt offsets
      expect(tilts[1]).not.toBe(0);
      expect(tilts[2]).not.toBe(0);
      expect(Math.sign(tilts[1]!)).toBe(-Math.sign(tilts[2]!));
      expect(new Set(tilts).size).toBe(3);

      // Even tightly spaced multi-hit (<= 20ms apart) with distinct multiHitIndex does not coalesce
      const tightDir = new BattleVfxDirector();
      for (let i = 0; i < 3; i += 1) {
        tightDir.trigger(
          makeEvent({ id: `mh_tight_${element}_${i}`, kind: 'hit', value: 16 }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            skillTier: 'light',
            delayMs: i * 18,
            multiHitIndex: i,
            multiHitTotal: 3,
          },
        );
      }
      const tightInternals = getInternals(tightDir);
      expect(tightInternals.stageEffects.filter((e) => e.kind === 'element_projectile').length).toBe(3);
      expect(tightInternals.stageEffects.filter((e) => e.kind === 'strike_arc').length).toBe(3);
    }
  });

  it('enforces metal strictly 0 bezierCurveTo & 0 quadraticCurveTo on curved ricochet projectiles while non-metal uses smooth curved arcs & minimal-mock fallback', () => {
    const normalOpts = getElementalDrawOptions(false, false);

    // 1. Metal curved ricochet projectile: strictly 0 bezierCurveTo & 0 quadraticCurveTo, bends through midpoint + normal * (arcCurvature * 0.5)
    for (const curvature of [18, -34, 38]) {
      const metalEffect: ElementalEffectView = {
        ageMs: 55,
        durationMs: 165,
        x: BATTLE_STAGE_SLOTS.foeFront.x,
        y: BATTLE_STAGE_SLOTS.foeFront.y,
        sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
        sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
        color: PALETTE.elMetal,
        secondaryColor: PALETTE.amberBright,
        angle: 0,
        scale: 1,
        seedPhase: 0.6,
        isHeavy: false,
        element: 'metal',
        skillTier: 'heavy',
        arcCurvature: curvature,
      };
      const metalRec = createRecorder(false);
      drawElementProjectile(metalRec.ctx, metalEffect, normalOpts);
      assertCleanCanvas(metalRec);
      expect(metalRec.beziers, 'metal curved projectile must emit 0 bezierCurveTo').toBe(0);
      expect(metalRec.quadratics, 'metal curved projectile must emit 0 quadraticCurveTo').toBe(0);
      expect(metalRec.lineTos).toBeGreaterThanOrEqual(4);

      const midX = (BATTLE_STAGE_SLOTS.allyFront.x + BATTLE_STAGE_SLOTS.foeFront.x) * 0.5;
      const expectedBendY = BATTLE_STAGE_SLOTS.allyFront.y + curvature * 0.5;
      const nearBend = metalRec.worldPts.some(
        (p) => Math.abs(p.x - midX) <= 4 && Math.abs(p.y - expectedBendY) <= 4,
      );
      expect(
        nearBend,
        `metal ricochet projectile should bend through (${midX}, ${expectedBendY})`,
      ).toBe(true);
    }

    // 2. Non-metal elements (wood, water, fire, earth): smooth quadratic curved arcs on full ctx + clean fallback on minimal mock
    for (const element of ['wood', 'water', 'fire', 'earth'] as const) {
      const posRec = createRecorder(false);
      const negRec = createRecorder(false);
      const minRec = createRecorder(true);

      const baseEffect: ElementalEffectView = {
        ageMs: 55,
        durationMs: 165,
        x: BATTLE_STAGE_SLOTS.foeFront.x,
        y: BATTLE_STAGE_SLOTS.foeFront.y,
        sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
        sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
        color: PALETTE.amberBright,
        secondaryColor: PALETTE.elFire,
        angle: 0,
        scale: 1,
        seedPhase: 1.1,
        isHeavy: true,
        element,
        skillTier: 'heavy',
        arcCurvature: 34,
      };

      drawElementProjectile(posRec.ctx, baseEffect, normalOpts);
      drawElementProjectile(negRec.ctx, { ...baseEffect, arcCurvature: -34 }, normalOpts);
      drawElementProjectile(minRec.ctx, baseEffect, normalOpts);

      assertCleanCanvas(posRec);
      assertCleanCanvas(negRec);
      assertCleanCanvas(minRec);

      expect(posRec.quadratics, `${element} curved projectile must use quadraticCurveTo`).toBeGreaterThanOrEqual(1);
      expect(minRec.quadratics).toBe(0);
      expect(minRec.lineTos, `${element} minimal mock must fall back to lineTo`).toBeGreaterThanOrEqual(2);

      // Opposite curvature signs deflect mid-lane trajectory on opposite sides of baseline Y
      const avgY = (pts: readonly Point2D[]): number => {
        const mid = pts.filter((p) => p.x > 490 && p.x < 720);
        expect(mid.length, `${element} should emit mid-lane curved points`).toBeGreaterThan(0);
        return mid.reduce((acc, p) => acc + p.y, 0) / mid.length;
      };
      expect(avgY(posRec.worldPts)).toBeGreaterThan(avgY(negRec.worldPts) + 12);
    }
  });

  it('enforces anti-clutter & <3Hz guarantees for multiHitIndex > 0 (sigil/residue/flash/lunge/recoil/hitstop/shake/particles/caps)', () => {
    // 1. 3-hit heavy fire sequence on foe_1 at 0/45/90ms
    const dir = new BattleVfxDirector();
    for (let i = 0; i < 3; i += 1) {
      dir.trigger(
        makeEvent({
          id: `anti_clutter_${i}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 22,
          effectiveness: 'advantage',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: 'heavy',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 3,
        },
      );
    }

    const internals = getInternals(dir);

    // Hit #0 owns cast_sigil, element_residue, impact_flash, UnitHitFlash, attacker lunge
    expect(internals.stageEffects.filter((e) => e.kind === 'cast_sigil').length).toBe(1);
    expect(internals.stageEffects.filter((e) => e.kind === 'element_residue').length).toBe(1);
    expect(internals.stageEffects.filter((e) => e.kind === 'impact_flash').length).toBe(1);
    expect(internals.hitFlashes.length).toBe(1);
    expect(internals.unitMotions.filter((m) => m.kind === 'lunge').length).toBe(1);

    // Follow-up strikes/projectiles suppress core flare for <3Hz safety
    const followUpStrikes = internals.stageEffects.filter(
      (e) => e.kind === 'strike_arc' && e.ageMs < 0,
    );
    expect(followUpStrikes.length).toBe(2);
    for (const s of followUpStrikes) {
      expect(s.suppressCoreFlare).toBe(true);
    }

    // Target recoils: hit #0 full recoil (14px, 160ms), follow-ups compact (~8px, ~110ms)
    const recoils = internals.unitMotions.filter((m) => m.kind === 'recoil');
    expect(recoils.length).toBe(3);
    expect(recoils[0]!.distance).toBe(14);
    expect(recoils[0]!.durationMs).toBe(160);
    for (let i = 1; i < recoils.length; i += 1) {
      expect(recoils[i]!.distance).toBeLessThanOrEqual(9);
      expect(recoils[i]!.distance).toBeGreaterThanOrEqual(6);
      expect(recoils[i]!.durationMs).toBeLessThanOrEqual(120);
    }

    // Non-crit follow-ups skip scheduleHitstop (0 pending hitstops queued for 45ms/90ms)
    expect(internals.pendingHitstops.length).toBe(0);

    // Shake amplitude scaled by 0.55x on follow-ups
    expect(internals.shakes.length).toBe(3);
    expect(internals.shakes[1]!.amplitude).toBeCloseTo(internals.shakes[0]!.amplitude * 0.55, 4);
    expect(internals.shakes[2]!.amplitude).toBeCloseTo(internals.shakes[0]!.amplitude * 0.55, 4);

    // Particle scaling: heavy advantage = 15 on hit #0, round(15 * 0.55) = 8 on hits #1 and #2 => 31 total
    expect(dir.getActiveParticleCount()).toBe(15 + 8 + 8);

    // 2. Crit follow-up retains crit hitstop while still suppressing duplicate flash/sigil/residue/lunge
    const critDir = new BattleVfxDirector();
    critDir.trigger(
      makeEvent({ id: 'mc_0', kind: 'hit', value: 20 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'light',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    critDir.trigger(
      makeEvent({ id: 'mc_1', kind: 'crit', value: 48 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'light',
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 2,
      },
    );
    const critInternals = getInternals(critDir);
    expect(critInternals.pendingHitstops.length).toBe(1);
    expect(critInternals.stageEffects.filter((e) => e.kind === 'cast_sigil').length).toBe(1);
    expect(critInternals.stageEffects.filter((e) => e.kind === 'element_residue').length).toBe(1);
    expect(critInternals.stageEffects.filter((e) => e.kind === 'impact_flash').length).toBe(0);
    expect(critInternals.hitFlashes.length).toBe(1);
    expect(critInternals.unitMotions.filter((m) => m.kind === 'lunge').length).toBe(1);

    // 3. Hard caps strictly respected under extreme 12-hit multi-hit barrage
    const barrageDir = new BattleVfxDirector();
    for (let i = 0; i < 12; i += 1) {
      barrageDir.trigger(
        makeEvent({ id: `barrage_${i}`, kind: i % 3 === 0 ? 'crit' : 'hit', value: 30 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: ALL_ELEMENTS[i % ALL_ELEMENTS.length],
          skillTier: 'ultimate',
          delayMs: i * 40,
          multiHitIndex: i,
          multiHitTotal: 12,
        },
      );
    }
    expect(barrageDir.getActiveParticleCount()).toBeLessThanOrEqual(80);
    expect(getInternals(barrageDir).stageEffects.length).toBeLessThanOrEqual(24);
  });
});

describe('R6 Track A — AoE Cross-Row Sweeping Wave (aoe_sweep)', () => {
  it('coalesces 3-target same-beat AoE into exactly 1 unified aoe_sweep spanning front->back with 0 extra particles', () => {
    const foeTargets: readonly Point2D[] = [
      BATTLE_STAGE_SLOTS.foeFront,
      BATTLE_STAGE_SLOTS.foeBackSlots[0],
      BATTLE_STAGE_SLOTS.foeBackSlots[1],
    ];

    // 1. Explicit aoeSpanPos + aoeTargetCount: 3
    const aoeDir = new BattleVfxDirector();
    for (let i = 0; i < foeTargets.length; i += 1) {
      aoeDir.trigger(
        makeEvent({ id: `aoe_sweep_${i}`, kind: 'hit', sourceId: 'ally_1', targetId: `foe_${i + 1}`, value: 36 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: foeTargets[i],
          element: 'water',
          skillTier: 'ultimate',
          isAoe: true,
          aoeTargetIndex: i,
          aoeTargetCount: 3,
          aoeSpanPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        },
      );
    }
    const sweeps = getInternals(aoeDir).stageEffects.filter((e) => e.kind === 'aoe_sweep');
    expect(sweeps.length, '3-target AoE must coalesce into exactly 1 aoe_sweep').toBe(1);
    expect(sweeps[0]!.x).toBe(BATTLE_STAGE_SLOTS.foeFront.x);
    expect(sweeps[0]!.y).toBe(BATTLE_STAGE_SLOTS.foeFront.y);
    expect(sweeps[0]!.spanX).toBe(BATTLE_STAGE_SLOTS.foeBackSlots[1].x);
    expect(sweeps[0]!.spanY).toBe(BATTLE_STAGE_SLOTS.foeBackSlots[1].y);
    // Strict particle budget lock: 0 extra particles from aoe_sweep (exact 30 total)
    expect(aoeDir.getActiveParticleCount()).toBe(30);

    // 2. Without explicit aoeSpanPos, triggered in reverse order (back -> mid -> front) within <= 30ms
    const revDir = new BattleVfxDirector();
    const reversedTargets = [foeTargets[2]!, foeTargets[1]!, foeTargets[0]!];
    for (let i = 0; i < reversedTargets.length; i += 1) {
      revDir.trigger(
        makeEvent({ id: `aoe_rev_${i}`, kind: 'hit', sourceId: 'ally_1', targetId: `foe_r_${i}`, value: 30 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: reversedTargets[i],
          element: 'fire',
          skillTier: 'heavy',
          isAoe: true,
          delayMs: i * 10,
          aoeTargetIndex: i,
          aoeTargetCount: 3,
        },
      );
    }
    const revSweeps = getInternals(revDir).stageEffects.filter((e) => e.kind === 'aoe_sweep');
    expect(revSweeps.length).toBe(1);
    expect(revSweeps[0]!.x).toBe(BATTLE_STAGE_SLOTS.foeFront.x);
    expect(revSweeps[0]!.spanX).toBe(BATTLE_STAGE_SLOTS.foeBackSlots[1].x);

    // 3. Different element or different sourceId or >30ms apart does NOT erroneously merge
    const sepDir = new BattleVfxDirector();
    sepDir.trigger(
      makeEvent({ id: 'sep_1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 25 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        aoeTargetCount: 2,
        aoeSpanPos: BATTLE_STAGE_SLOTS.foeBack,
      },
    );
    sepDir.trigger(
      makeEvent({ id: 'sep_2', kind: 'hit', sourceId: 'ally_2', targetId: 'foe_1', value: 25 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyBack,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        aoeTargetCount: 2,
        aoeSpanPos: BATTLE_STAGE_SLOTS.foeBack,
      },
    );
    sepDir.trigger(
      makeEvent({ id: 'sep_3', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 25 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        aoeTargetCount: 2,
        aoeSpanPos: BATTLE_STAGE_SLOTS.foeBack,
      },
    );
    expect(getInternals(sepDir).stageEffects.filter((e) => e.kind === 'aoe_sweep').length).toBe(3);

    // 4. Priority 2 protection: aoe_sweep never evicts priority-3 stage effects when at MAX_STAGE_EFFECTS (24)
    const prioDir = new BattleVfxDirector();
    for (let i = 0; i < 24; i += 1) {
      prioDir.trigger(
        makeEvent({ id: `fill_heal_${i}`, kind: 'heal', targetId: `ally_${i}`, value: 10 }),
        { targetPos: BATTLE_STAGE_SLOTS.allyFront },
      );
    }
    prioDir.trigger(
      makeEvent({ id: 'aoe_prio_test', kind: 'hit', targetId: 'foe_1', value: 32 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        skillTier: 'heavy',
        isAoe: true,
        aoeTargetCount: 3,
        aoeSpanPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      },
    );
    const prioEffects = getInternals(prioDir).stageEffects;
    expect(prioEffects.length).toBe(24);
    expect(prioEffects.some((e) => e.kind === 'aoe_sweep')).toBe(false);
    expect(prioEffects.filter((e) => e.kind === 'heal_ripple').length).toBe(23);
    expect(prioEffects.filter((e) => e.kind === 'strike_arc').length).toBe(1);
  });

  it('draws 5 pairwise-distinct elemental signatures in drawAoeSweepEffect with metal 0 curves, vertical half-span <= 86px, and minimal mock safety', () => {
    const opts = getElementalDrawOptions(false, false);
    const sigs = new Map<ElementId, string>();

    for (const element of ALL_ELEMENTS) {
      const effect: ElementalEffectView = {
        ageMs: 95,
        durationMs: 340,
        x: BATTLE_STAGE_SLOTS.foeFront.x,
        y: BATTLE_STAGE_SLOTS.foeFront.y,
        sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
        sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
        spanX: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
        spanY: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
        color: PALETTE.amberBright,
        secondaryColor: PALETTE.elWater,
        angle: 0,
        scale: 1.1,
        seedPhase: 0.7,
        isHeavy: true,
        element,
        skillTier: 'ultimate',
      };

      const fullRec = createRecorder(false);
      drawAoeSweepEffect(fullRec.ctx, effect, opts);
      assertCleanCanvas(fullRec);
      expect(fullRec.opNames.length, `${element} aoe_sweep must render visible ops`).toBeGreaterThan(6);
      sigs.set(element, fullRec.opNames.join(','));

      if (element === 'metal') {
        expect(fullRec.beziers, 'metal aoe_sweep must emit 0 bezierCurveTo').toBe(0);
        expect(fullRec.quadratics, 'metal aoe_sweep must emit 0 quadraticCurveTo').toBe(0);
      }

      // Minimal Canvas2D mock missing ellipse / quadraticCurveTo / bezierCurveTo / setLineDash
      const minRec = createRecorder(true);
      drawAoeSweepEffect(minRec.ctx, effect, opts);
      assertCleanCanvas(minRec);
      expect(minRec.opNames.length).toBeGreaterThan(4);

      // Centered fallback when spanX/spanY omitted AND foe->ally reverse direction
      const fallbackRec = createRecorder(false);
      drawAoeSweepEffect(
        fallbackRec.ctx,
        {
          ...effect,
          x: BATTLE_STAGE_SLOTS.allyFront.x,
          y: BATTLE_STAGE_SLOTS.allyFront.y,
          sourceX: BATTLE_STAGE_SLOTS.foeFront.x,
          sourceY: BATTLE_STAGE_SLOTS.foeFront.y,
          spanX: undefined,
          spanY: undefined,
        },
        opts,
      );
      assertCleanCanvas(fallbackRec);
      expect(fallbackRec.opNames.length).toBeGreaterThan(4);
      if (element === 'metal') {
        expect(fallbackRec.beziers).toBe(0);
        expect(fallbackRec.quadratics).toBe(0);
      }

      // Strict vertical height bound <= 86px half-span even at giant scale = 3.0
      const giantRec = createRecorder(false);
      drawAoeSweepEffect(giantRec.ctx, { ...effect, scale: 3.0 }, opts);
      assertCleanCanvas(giantRec);
      const minSpineY = Math.min(effect.y, effect.spanY!);
      const maxSpineY = Math.max(effect.y, effect.spanY!);
      for (const p of giantRec.worldPts) {
        expect(
          p.y,
          `${element} aoe_sweep top excursion must stay within 86px of spine`,
        ).toBeGreaterThanOrEqual(minSpineY - 86);
        expect(
          p.y,
          `${element} aoe_sweep bottom excursion must stay within 86px of spine`,
        ).toBeLessThanOrEqual(maxSpineY + 86);
      }
      for (const a of giantRec.arcs) {
        expect(a.worldY - a.worldRadius).toBeGreaterThanOrEqual(minSpineY - 86);
        expect(a.worldY + a.worldRadius).toBeLessThanOrEqual(maxSpineY + 86);
      }
      for (const el of giantRec.ellipses) {
        expect(el.worldY - el.worldRy).toBeGreaterThanOrEqual(minSpineY - 86);
        expect(el.worldY + el.worldRy).toBeLessThanOrEqual(maxSpineY + 86);
      }
    }

    expect(new Set(sigs.values()).size, 'Expected 5 distinct elemental aoe_sweep signatures').toBe(5);
  });

  it('[P1] keeps drawAoeSweepEffect geometry (including Bezier/quadratic control points, arcs & ellipses) strictly inside y ∈ (288, 384) over x >= 860 for front->back and back->back corridors at scale 1.18 & 1.25', () => {
    const corridors: readonly { readonly label: string; readonly start: Point2D; readonly end: Point2D }[] = [
      {
        label: 'foeFront->foeBack[1]',
        start: BATTLE_STAGE_SLOTS.foeFront,
        end: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      },
      {
        label: 'foeBack[0]->foeBack[1]',
        start: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        end: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      },
    ];
    const elements: readonly (ElementId | null)[] = [...ALL_ELEMENTS, null];
    const scales = [1.18, 1.25] as const;
    const ages = [20, 75, 130, 195, 270] as const;
    const modeList = [
      { label: 'normal', opts: getElementalDrawOptions(false, false) },
      { label: 'reducedMotion', opts: getElementalDrawOptions(true, false) },
      { label: 'reducedStimulus', opts: getElementalDrawOptions(false, true) },
    ] as const;

    let sawFireBezierCtrlPts = false;
    let sawWoodQuadCtrlPts = false;
    let sawBackRowPoints = false;

    for (const corridor of corridors) {
      for (const element of elements) {
        for (const scale of scales) {
          for (const ageMs of ages) {
            for (const mode of modeList) {
              for (const minimal of [false, true] as const) {
                const rec = createRecorder(minimal);
                drawAoeSweepEffect(
                  rec.ctx,
                  {
                    ageMs,
                    durationMs: 340,
                    x: corridor.start.x,
                    y: corridor.start.y,
                    sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
                    sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
                    spanX: corridor.end.x,
                    spanY: corridor.end.y,
                    color: PALETTE.amberBright,
                    secondaryColor: PALETTE.elWater,
                    angle: Math.atan2(
                      corridor.end.y - corridor.start.y,
                      corridor.end.x - corridor.start.x,
                    ),
                    scale,
                    seedPhase: 0.7,
                    isHeavy: true,
                    element,
                    skillTier: 'ultimate',
                    isDetonate: true,
                  },
                  mode.opts,
                );
                assertCleanCanvas(rec);

                if (element === 'metal') {
                  expect(rec.beziers, 'metal aoe_sweep must stay strictly 0 bezierCurveTo').toBe(0);
                  expect(
                    rec.quadratics,
                    'metal aoe_sweep must stay strictly 0 quadraticCurveTo',
                  ).toBe(0);
                }
                if (
                  !minimal &&
                  element === 'fire' &&
                  mode.label === 'normal' &&
                  rec.bezierCtrlPts.length > 0
                ) {
                  sawFireBezierCtrlPts = true;
                }
                if (
                  !minimal &&
                  element === 'wood' &&
                  mode.label === 'normal' &&
                  rec.quadCtrlPts.length > 0
                ) {
                  sawWoodQuadCtrlPts = true;
                }

                const ctxTag = `${corridor.label} ${String(element)} scale=${scale} age=${ageMs} ${mode.label} min=${String(minimal)}`;
                const allPts = [...rec.worldPts, ...rec.quadCtrlPts, ...rec.bezierCtrlPts];
                for (const p of allPts) {
                  if (p.x >= 860) {
                    sawBackRowPoints = true;
                  }
                  expect(
                    p.y,
                    `${ctxTag}: point (${p.x.toFixed(1)}, ${p.y.toFixed(1)}) clips [J]/[K] snipe pill band (y <= 288)`,
                  ).toBeGreaterThan(288);
                  expect(
                    p.y,
                    `${ctxTag}: point (${p.x.toFixed(1)}, ${p.y.toFixed(1)}) clips back-row mini-plate band (y >= 384)`,
                  ).toBeLessThan(384);
                }
                for (const a of rec.arcs) {
                  if (a.worldX + a.worldRadiusX >= 860) {
                    sawBackRowPoints = true;
                  }
                  expect(
                    a.worldY - a.worldRadiusY,
                    `${ctxTag}: arc top clips [J]/[K] snipe pill band (y <= 288)`,
                  ).toBeGreaterThan(288);
                  expect(
                    a.worldY + a.worldRadiusY,
                    `${ctxTag}: arc bottom clips back-row mini-plate band (y >= 384)`,
                  ).toBeLessThan(384);
                }
                for (const el of rec.ellipses) {
                  if (el.worldX + el.worldRx >= 860) {
                    sawBackRowPoints = true;
                  }
                  expect(
                    el.worldY - el.worldRy,
                    `${ctxTag}: ellipse top clips [J]/[K] snipe pill band (y <= 288)`,
                  ).toBeGreaterThan(288);
                  expect(
                    el.worldY + el.worldRy,
                    `${ctxTag}: ellipse bottom clips back-row mini-plate band (y >= 384)`,
                  ).toBeLessThan(384);
                }
              }
            }
          }
        }
      }
    }

    expect(sawBackRowPoints, 'aoe_sweep must exercise geometry over back-row x >= 860').toBe(true);
    expect(sawFireBezierCtrlPts, 'mock bezierCurveTo must record Bezier control points').toBe(true);
    expect(sawWoodQuadCtrlPts, 'mock quadraticCurveTo must record quadratic control points').toBe(true);
  });

  it('echo_toll (3 targets x 2 hits at 0ms & 45ms) coalesces into exact 1 aoe_sweep with 0 extra particles and hit #1 does not spawn a second aoe_sweep', () => {
    const foeTargets: readonly Point2D[] = [
      BATTLE_STAGE_SLOTS.foeFront,
      BATTLE_STAGE_SLOTS.foeBackSlots[0],
      BATTLE_STAGE_SLOTS.foeBackSlots[1],
    ];
    const delays = [0, 45] as const;

    const withSweepDir = new BattleVfxDirector();
    const baselineDir = new BattleVfxDirector();

    for (let hitIdx = 0; hitIdx < delays.length; hitIdx += 1) {
      for (let t = 0; t < foeTargets.length; t += 1) {
        const ev = makeEvent({
          id: `echo_toll_h${hitIdx}_t${t}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: `foe_${t + 1}`,
          value: 6,
          effectiveness: 'neutral',
        });
        const commonCtx: VfxTriggerContext = {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: foeTargets[t],
          element: 'earth',
          skillTier: 'light',
          isAoe: true,
          delayMs: delays[hitIdx],
          multiHitIndex: hitIdx,
          multiHitTotal: 2,
        };
        withSweepDir.trigger(ev, {
          ...commonCtx,
          aoeTargetIndex: t,
          aoeTargetCount: 3,
          aoeSpanPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        });
        baselineDir.trigger(ev, commonCtx);
      }
    }

    const sweeps = getInternals(withSweepDir).stageEffects.filter((e) => e.kind === 'aoe_sweep');
    expect(sweeps.length, 'echo_toll 3x2 must produce exact 1 coalesced aoe_sweep').toBe(1);
    expect(sweeps[0]!.ageMs, 'coalesced aoe_sweep must belong to hit #0 (0ms), not hit #1 (45ms)').toBe(0);
    expect(sweeps[0]!.x).toBe(BATTLE_STAGE_SLOTS.foeFront.x);
    expect(sweeps[0]!.y).toBe(BATTLE_STAGE_SLOTS.foeFront.y);
    expect(sweeps[0]!.spanX).toBe(BATTLE_STAGE_SLOTS.foeBackSlots[1].x);
    expect(sweeps[0]!.spanY).toBe(BATTLE_STAGE_SLOTS.foeBackSlots[1].y);

    // 0 extra particles from aoe_sweep: exact match against baseline (3*5 + 3*3 = 24)
    expect(withSweepDir.getActiveParticleCount()).toBe(24);
    expect(withSweepDir.getActiveParticleCount()).toBe(baselineDir.getActiveParticleCount());

    const rec = createRecorder(false);
    withSweepDir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec);
  });

  it('[P2] sets aoe_sweep.suppressCoreFlare = true when a delayed back-row impact_flash is pulled forward by > 30ms', () => {
    // Case 1: Same caster (sourceId + sourcePos) back-row hit/crit pulls forward delayed AoE flash
    // where aoe_sweep is anchored at foeFront (186px away from foeBack) with targetId = null.
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({
        id: 'p2_aoe_delayed_back',
        kind: 'hit',
        sourceId: 'ally_1',
        targetId: 'foe_back_1',
        value: 34,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'metal',
        skillTier: 'ultimate',
        isAoe: true,
        delayMs: 60,
        aoeTargetIndex: 0,
        aoeTargetCount: 2,
        aoeSpanPos: BATTLE_STAGE_SLOTS.foeFront,
      },
    );

    const beforeSweeps = getInternals(dir).stageEffects.filter((e) => e.kind === 'aoe_sweep');
    expect(beforeSweeps.length).toBe(1);
    expect(beforeSweeps[0]!.x).toBe(BATTLE_STAGE_SLOTS.foeFront.x);
    expect(beforeSweeps[0]!.spanX).toBe(BATTLE_STAGE_SLOTS.foeBackSlots[0].x);
    expect(beforeSweeps[0]!.suppressCoreFlare).toBe(false);

    // Pull delayed back-row impact_flash forward by 60ms (> 30ms)
    dir.trigger(
      makeEvent({
        id: 'p2_pull_forward_crit',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_back_1',
        value: 52,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'metal',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );

    const afterSweep = getInternals(dir).stageEffects.find((e) => e.kind === 'aoe_sweep')!;
    const afterFlash = getInternals(dir).stageEffects.find((e) => e.kind === 'impact_flash')!;
    expect(afterFlash.ageMs).toBe(0);
    expect(
      afterSweep.suppressCoreFlare,
      'pulled-forward back-row impact_flash must suppress superseded-beat aoe_sweep core flare',
    ).toBe(true);

    // Case 2: Null sourceId falls back to sourceX/sourceY proximity (< 2px)
    const anonDir = new BattleVfxDirector();
    anonDir.trigger(
      makeEvent({
        id: 'p2_anon_aoe_delayed',
        kind: 'hit',
        sourceId: null,
        targetId: 'foe_back_1',
        value: 30,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'fire',
        skillTier: 'ultimate',
        isAoe: true,
        delayMs: 60,
        aoeTargetIndex: 0,
        aoeTargetCount: 2,
        aoeSpanPos: BATTLE_STAGE_SLOTS.foeFront,
      },
    );
    anonDir.trigger(
      makeEvent({
        id: 'p2_anon_pull_forward',
        kind: 'crit',
        sourceId: null,
        targetId: 'foe_back_1',
        value: 44,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'fire',
        delayMs: 0,
      },
    );
    const anonSweep = getInternals(anonDir).stageEffects.find((e) => e.kind === 'aoe_sweep')!;
    expect(anonSweep.suppressCoreFlare).toBe(true);

    // Case 3: Earlier shield_break on foe_back_1 (where effect.sourceX = targetPos.x) still suppresses
    // the superseded-beat aoe_sweep via existing impact_flash's caster sourceId / sourcePos.
    const breakDir = new BattleVfxDirector();
    breakDir.trigger(
      makeEvent({
        id: 'p2_break_aoe_ally1',
        kind: 'hit',
        sourceId: 'ally_1',
        targetId: 'foe_back_1',
        value: 28,
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'water',
        skillTier: 'heavy',
        isAoe: true,
        delayMs: 60,
        aoeTargetIndex: 0,
        aoeTargetCount: 2,
        aoeSpanPos: BATTLE_STAGE_SLOTS.foeFront,
      },
    );
    breakDir.trigger(
      makeEvent({
        id: 'p2_break_shield_pull',
        kind: 'shield_break',
        sourceId: null,
        targetId: 'foe_back_1',
        value: 0,
      }),
      {
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        delayMs: 0,
      },
    );
    const breakSweep = getInternals(breakDir).stageEffects.find((e) => e.kind === 'aoe_sweep')!;
    expect(breakSweep.suppressCoreFlare).toBe(true);
  });
});

describe('R6 Track A — Calm Modes, Backwards Compatibility & Zero-Leak Lifecycle', () => {
  it('enforces calm modes (reducedMotion & reducedStimulus): arcCurvature=0, restrained aoe_sweep <=0.38, zero lunge/shake/hitstop/strobe', () => {
    for (const mode of [
      { label: 'reducedMotion', opts: { reducedMotion: true, reducedStimulus: false } },
      { label: 'reducedStimulus', opts: { reducedMotion: false, reducedStimulus: true } },
    ] as const) {
      const dir = new BattleVfxDirector(mode.opts);

      // 1. Multi-hit under calm mode
      for (let i = 0; i < 3; i += 1) {
        dir.trigger(
          makeEvent({ id: `calm_mh_${mode.label}_${i}`, kind: i === 2 ? 'crit' : 'hit', value: 24 }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'metal',
            skillTier: 'heavy',
            delayMs: i * 45,
            multiHitIndex: i,
            multiHitTotal: 3,
          },
        );
      }
      const internals = getInternals(dir);
      const projectiles = internals.stageEffects.filter((e) => e.kind === 'element_projectile');
      expect(projectiles.length).toBe(3);
      for (const p of projectiles) {
        expect(p.arcCurvature ?? 0, `${mode.label}: arcCurvature must be 0`).toBe(0);
      }
      expect(internals.unitMotions.filter((m) => m.kind === 'lunge').length).toBe(0);
      expect(dir.getCameraOffset()).toEqual({ x: 0, y: 0 });
      expect(internals.shakes.length).toBe(0);
      expect(dir.getHitstopRemainingMs()).toBe(0);
      expect(internals.pendingHitstops.length).toBe(0);
      expect(internals.stageEffects.filter((e) => e.kind === 'impact_flash').length).toBe(0);
      expect(internals.hitFlashes.length).toBe(0);

      // Renders cleanly with 0 metal curves
      const mhRec = createRecorder(false);
      dir.draw(mhRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(mhRec);
      expect(mhRec.beziers).toBe(0);
      expect(mhRec.quadratics).toBe(0);

      // 2. aoe_sweep restrained alpha <= 0.38, zero bright ivory flare, zero rotation drift, shorter fade
      const elemOpts = getElementalDrawOptions(mode.opts.reducedMotion, mode.opts.reducedStimulus);
      for (const element of ALL_ELEMENTS) {
        const sweepBase: ElementalEffectView = {
          ageMs: 40,
          durationMs: 340,
          x: BATTLE_STAGE_SLOTS.foeFront.x,
          y: BATTLE_STAGE_SLOTS.foeFront.y,
          sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
          sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
          spanX: BATTLE_STAGE_SLOTS.foeBackSlots[1].x,
          spanY: BATTLE_STAGE_SLOTS.foeBackSlots[1].y,
          color: PALETTE.amberBright,
          secondaryColor: PALETTE.elWater,
          angle: 0,
          scale: 1.2,
          seedPhase: 0.4,
          isHeavy: true,
          element,
          skillTier: 'ultimate',
        };
        const rEarly = createRecorder(false);
        drawAoeSweepEffect(rEarly.ctx, sweepBase, elemOpts);
        assertCleanCanvas(rEarly);
        expect(rEarly.paints.length).toBeGreaterThan(0);

        const rMid = createRecorder(false);
        drawAoeSweepEffect(rMid.ctx, { ...sweepBase, ageMs: 140 }, elemOpts);
        assertCleanCanvas(rMid);
        expect(rMid.rotations).toEqual(rEarly.rotations);

        for (const p of [...rEarly.paints, ...rMid.paints]) {
          expect(
            p.effectiveAlpha,
            `${mode.label} ${element} aoe_sweep alpha must stay <= 0.38`,
          ).toBeLessThanOrEqual(0.38 + 1e-4);
          expect(
            isWarmIvoryStyle(p.style),
            `${mode.label} ${element} aoe_sweep must emit 0 bright ivory flares`,
          ).toBe(false);
          if (mode.opts.reducedMotion && p.op === 'fill') {
            expect(p.effectiveAlpha).toBeLessThanOrEqual(0.25 + 1e-4);
          }
        }
        if (element === 'metal') {
          expect(rEarly.beziers).toBe(0);
          expect(rEarly.quadratics).toBe(0);
        }

        // Shorter clean fade: already faded out cleanly before 85% of duration
        const rLate = createRecorder(false);
        drawAoeSweepEffect(rLate.ctx, { ...sweepBase, ageMs: 290 }, elemOpts);
        assertCleanCanvas(rLate);
        expect(rLate.paints.length).toBe(0);
      }
    }
  });

  it('preserves 100% backwards compatibility when optional fields are omitted and has zero leaks after clear() & marathon update', () => {
    // 1. Backwards compatibility: omitted vs multiHitTotal=1 & aoeTargetCount=1 match identically
    const legacyDir = new BattleVfxDirector();
    const explicitOneDir = new BattleVfxDirector();
    const baseCtx: VfxTriggerContext = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'wood',
      skillTier: 'heavy',
    };
    legacyDir.trigger(makeEvent({ id: 'compat_1', kind: 'hit', value: 42 }), baseCtx);
    explicitOneDir.trigger(makeEvent({ id: 'compat_1', kind: 'hit', value: 42 }), {
      ...baseCtx,
      multiHitIndex: 0,
      multiHitTotal: 1,
      aoeTargetIndex: 0,
      aoeTargetCount: 1,
    });

    const legInternals = getInternals(legacyDir);
    const oneInternals = getInternals(explicitOneDir);
    expect(legInternals.stageEffects.map((e) => e.kind)).toEqual(
      oneInternals.stageEffects.map((e) => e.kind),
    );
    expect(legInternals.stageEffects.some((e) => e.kind === 'aoe_sweep')).toBe(false);
    expect(legacyDir.getActiveParticleCount()).toBe(explicitOneDir.getActiveParticleCount());
    const legProj = legInternals.stageEffects.find((e) => e.kind === 'element_projectile')!;
    const oneProj = oneInternals.stageEffects.find((e) => e.kind === 'element_projectile')!;
    expect(legProj.arcCurvature ?? 0).toBe(0);
    expect(oneProj.arcCurvature ?? 0).toBe(0);

    // 2. clear() wipes all multi-hit + AoE state completely
    const clearDir = new BattleVfxDirector();
    for (let i = 0; i < 3; i += 1) {
      clearDir.trigger(
        makeEvent({ id: `clr_mh_${i}`, kind: 'hit', value: 20 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 3,
          aoeTargetIndex: 0,
          aoeTargetCount: 2,
          aoeSpanPos: BATTLE_STAGE_SLOTS.foeBack,
        },
      );
    }
    clearDir.clear();
    expect(clearDir.getActiveEffectCount()).toBe(0);
    expect(clearDir.getActiveParticleCount()).toBe(0);
    expect(clearDir.getHitstopRemainingMs()).toBe(0);
    expect(clearDir.getCameraOffset()).toEqual({ x: 0, y: 0 });
    expect(getInternals(clearDir).stageEffects.length).toBe(0);
    expect(getInternals(clearDir).unitMotions.length).toBe(0);
    expect(getInternals(clearDir).hitFlashes.length).toBe(0);

    // 3. Marathon 40-turn mixed multi-hit + AoE run stays bounded and expires strictly to 0
    const marathon = new BattleVfxDirector();
    for (let turn = 0; turn < 40; turn += 1) {
      const elem = ALL_ELEMENTS[turn % ALL_ELEMENTS.length]!;
      if (turn % 2 === 0) {
        for (let h = 0; h < 3; h += 1) {
          marathon.trigger(
            makeEvent({ id: `mar_mh_${turn}_${h}`, kind: h === 2 ? 'crit' : 'hit', value: 18 }),
            {
              sourcePos: BATTLE_STAGE_SLOTS.allyFront,
              targetPos: BATTLE_STAGE_SLOTS.foeFront,
              element: elem,
              skillTier: 'heavy',
              delayMs: h * 45,
              multiHitIndex: h,
              multiHitTotal: 3,
            },
          );
        }
      } else {
        const targets = [
          BATTLE_STAGE_SLOTS.foeFront,
          BATTLE_STAGE_SLOTS.foeBackSlots[0],
          BATTLE_STAGE_SLOTS.foeBackSlots[1],
        ] as const;
        for (let t = 0; t < targets.length; t += 1) {
          marathon.trigger(
            makeEvent({ id: `mar_aoe_${turn}_${t}`, kind: 'hit', targetId: `foe_${t}`, value: 26 }),
            {
              sourcePos: BATTLE_STAGE_SLOTS.allyFront,
              targetPos: targets[t],
              element: elem,
              skillTier: 'ultimate',
              isAoe: true,
              aoeTargetIndex: t,
              aoeTargetCount: 3,
              aoeSpanPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
            },
          );
        }
      }
      for (let f = 0; f < 10; f += 1) {
        marathon.update(0.016);
      }
      const frameRec = createRecorder(false);
      marathon.draw(frameRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(frameRec);
      expect(marathon.getActiveParticleCount()).toBeLessThanOrEqual(80);
      expect(getInternals(marathon).stageEffects.length).toBeLessThanOrEqual(24);
    }

    for (let f = 0; f < 130; f += 1) {
      marathon.update(0.016);
    }
    expect(marathon.getActiveEffectCount()).toBe(0);
    expect(marathon.getActiveParticleCount()).toBe(0);
    expect(marathon.getHitstopRemainingMs()).toBe(0);
    expect(marathon.getCameraOffset()).toEqual({ x: 0, y: 0 });
  });

  it('handles degenerate NaN/negative/coincident multi-hit & AoE inputs and dynamic calm-mode toggles cleanly without NaN or curves on metal', () => {
    const dir = new BattleVfxDirector();

    // Malformed / degenerate fields never produce NaN or domain errors
    dir.trigger(
      makeEvent({ id: 'deg_1', kind: 'hit', value: 22 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.foeFront,
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
        element: 'metal',
        multiHitIndex: Number.NaN,
        multiHitTotal: Number.POSITIVE_INFINITY,
        aoeTargetIndex: -3,
        aoeTargetCount: Number.NaN,
        aoeSpanPos: { x: Number.NaN, y: Number.POSITIVE_INFINITY },
      },
    );
    // Large multiHitIndex still clamps arcCurvature within [-46, 46] and renders foe->ally curved metal cleanly
    dir.trigger(
      makeEvent({ id: 'deg_2', kind: 'crit', value: 44 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.foeFront,
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
        element: 'metal',
        delayMs: 45,
        multiHitIndex: 17,
        multiHitTotal: 20,
        aoeTargetCount: 3,
        aoeSpanPos: BATTLE_STAGE_SLOTS.allyFront, // coincident with targetPos
      },
    );

    const recFull = createRecorder(false);
    dir.update(0.05);
    dir.draw(recFull.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(recFull);
    expect(recFull.beziers).toBe(0);
    expect(recFull.quadratics).toBe(0);

    const projs = getInternals(dir).stageEffects.filter((e) => e.kind === 'element_projectile');
    for (const p of projs) {
      expect(Math.abs(p.arcCurvature ?? 0)).toBeLessThanOrEqual(46);
    }

    // Dynamic toggle to reducedStimulus & reducedMotion mid-flight renders cleanly with restrained alpha
    dir.setReducedStimulus(true);
    const recStim = createRecorder(false);
    dir.draw(recStim.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(recStim);
    expect(recStim.beziers).toBe(0);
    expect(recStim.quadratics).toBe(0);

    dir.setReducedMotion(true);
    const recMotion = createRecorder(false);
    dir.draw(recMotion.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(recMotion);
    expect(recMotion.beziers).toBe(0);
    expect(recMotion.quadratics).toBe(0);
  });
});

describe('R7 Audit Regression Fixes (26b3d6e7)', () => {
  it('[R7-2][P1] coalesces 0ms-stagger calm-mode multi-hit (reducedMotion & reducedStimulus) into exact 1 element_projectile and 1 strike_arc without pixel-on-pixel stacking', () => {
    for (const mode of [
      { label: 'reducedMotion', opts: { reducedMotion: true, reducedStimulus: false } },
      { label: 'reducedStimulus', opts: { reducedMotion: false, reducedStimulus: true } },
    ] as const) {
      const dir = new BattleVfxDirector(mode.opts);
      for (let i = 0; i < 3; i += 1) {
        dir.trigger(
          makeEvent({
            id: `r7_2_echo_flute_${mode.label}_${i}`,
            kind: 'hit',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            value: 14,
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'water',
            skillTier: 'light',
            delayMs: 0,
            multiHitIndex: i,
            multiHitTotal: 3,
          },
        );
      }

      const internals = getInternals(dir);
      const projectiles = internals.stageEffects.filter((e) => e.kind === 'element_projectile');
      const strikes = internals.stageEffects.filter((e) => e.kind === 'strike_arc');

      expect(
        projectiles.length,
        `${mode.label}: 0ms-stagger 3-hit echo_flute must coalesce into exact 1 element_projectile`,
      ).toBe(1);
      expect(
        strikes.length,
        `${mode.label}: 0ms-stagger 3-hit echo_flute must coalesce into exact 1 strike_arc`,
      ).toBe(1);
      expect(projectiles[0]!.arcCurvature ?? 0).toBe(0);
      expect(strikes[0]!.strikeTiltOffsetRad ?? 0).toBe(0);

      const rec = createRecorder(false);
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanCanvas(rec);
    }

    // Regression guard: non-calm staggered 3-hit multi-hit (0/45/90ms) stays strictly NON-coalesced
    const nonCalmDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    for (let i = 0; i < 3; i += 1) {
      nonCalmDir.trigger(
        makeEvent({
          id: `r7_2_normal_flute_${i}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 14,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 3,
        },
      );
    }
    const nonCalmInternals = getInternals(nonCalmDir);
    expect(nonCalmInternals.stageEffects.filter((e) => e.kind === 'element_projectile').length).toBe(3);
    expect(nonCalmInternals.stageEffects.filter((e) => e.kind === 'strike_arc').length).toBe(3);
  });

  it('[R7-4][P2] aligns curved Metal ricochet bend to 0.5x arcCurvature so foePrimaryPlate, [J]/[K] snipe pill, and foeFront target-lock pill stay 100% clear with visible bend (>6px) and 0 curve ops', () => {
    const opts = getElementalDrawOptions(false, false);
    const corridors: readonly {
      readonly label: string;
      readonly source: Point2D;
      readonly target: Point2D;
    }[] = [
      {
        label: 'foeBack[1]->allyBack[0]',
        source: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        target: BATTLE_STAGE_SLOTS.allyBackSlots[0],
      },
      {
        label: 'foeBack[1]->allyFront',
        source: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        target: BATTLE_STAGE_SLOTS.allyFront,
      },
      {
        label: 'allyFront->foeBack[1]',
        source: BATTLE_STAGE_SLOTS.allyFront,
        target: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      },
    ];
    const curvatures = [18, -34, 38, -42, 46, -46] as const;
    const sampleAgesMs = [10, 35, 55, 80, 110, 145] as const;

    const hudZones = [
      { name: 'foePrimaryPlate', xMin: 646, xMax: 914, yMin: Number.NEGATIVE_INFINITY, yMax: 219 },
      { name: 'snipePill0', xMin: 892, xMax: 1040, yMin: 256, yMax: 288 },
      { name: 'foeFrontLockPill', xMin: 712, xMax: 848, yMin: 382, yMax: 422 },
    ] as const;

    for (const corridor of corridors) {
      const dx = corridor.target.x - corridor.source.x;
      const dy = corridor.target.y - corridor.source.y;
      const dist = Math.hypot(dx, dy);
      const nx = -dy / dist;
      const ny = dx / dist;

      for (const curv of curvatures) {
        let maxPerpDevAtMidFlight = 0;

        for (const ageMs of sampleAgesMs) {
          const rec = createRecorder(false);
          drawElementProjectile(
            rec.ctx,
            {
              ageMs,
              durationMs: 185,
              x: corridor.target.x,
              y: corridor.target.y,
              sourceX: corridor.source.x,
              sourceY: corridor.source.y,
              color: PALETTE.elMetal,
              secondaryColor: PALETTE.amberBright,
              angle: Math.atan2(dy, dx),
              scale: 1.28,
              seedPhase: 0.5,
              isHeavy: true,
              element: 'metal',
              skillTier: 'ultimate',
              arcCurvature: curv,
            },
            opts,
          );
          assertCleanCanvas(rec);
          expect(rec.beziers, `${corridor.label} curv=${curv}: Metal must emit 0 bezierCurveTo`).toBe(0);
          expect(
            rec.quadratics,
            `${corridor.label} curv=${curv}: Metal must emit 0 quadraticCurveTo`,
          ).toBe(0);

          // Sample both recorded worldPts and interpolated moveTo->lineTo polyline segments
          const checkPts: Point2D[] = [...rec.worldPts];
          let ptIdx = 0;
          let prevPt: Point2D | null = null;
          for (const op of rec.opNames) {
            if (op === 'moveTo') {
              prevPt = rec.worldPts[ptIdx] ?? null;
              ptIdx += 1;
            } else if (op === 'lineTo') {
              const nextPt = rec.worldPts[ptIdx] ?? null;
              ptIdx += 1;
              if (prevPt !== null && nextPt !== null) {
                for (let step = 1; step < 12; step += 1) {
                  const u = step / 12;
                  checkPts.push({
                    x: prevPt.x + (nextPt.x - prevPt.x) * u,
                    y: prevPt.y + (nextPt.y - prevPt.y) * u,
                  });
                }
              }
              prevPt = nextPt;
            } else if (op === 'beginPath' || op === 'closePath') {
              prevPt = null;
            }
          }

          const ctxTag = `${corridor.label} curv=${curv} age=${ageMs}`;
          for (const p of checkPts) {
            for (const z of hudZones) {
              const inside = p.x >= z.xMin && p.x <= z.xMax && p.y >= z.yMin && p.y <= z.yMax;
              expect(
                inside,
                `${ctxTag}: Metal ricochet point (${p.x.toFixed(1)}, ${p.y.toFixed(1)}) clipped ${z.name}`,
              ).toBe(false);
            }
          }

          if (ageMs === 55) {
            for (const p of rec.worldPts) {
              const perp = Math.abs((p.x - corridor.source.x) * nx + (p.y - corridor.source.y) * ny);
              if (perp > maxPerpDevAtMidFlight) {
                maxPerpDevAtMidFlight = perp;
              }
            }
          }
        }

        expect(
          maxPerpDevAtMidFlight,
          `${corridor.label} curv=${curv}: Metal ricochet must still visibly bend (> 6px)`,
        ).toBeGreaterThan(6);
      }
    }
  });

  it('[R7-5][P2] prevents Hit #1 (45ms) shield_break from hijacking Hit #0 (0ms) fire crit impact_flash while keeping strictly 1 <3Hz-safe impact_flash', () => {
    // 1. Multi-hit Hit #0 (0ms heavy fire crit) + Hit #1 (45ms shield_break)
    const mhDir = new BattleVfxDirector();
    mhDir.trigger(
      makeEvent({
        id: 'r7_5_mh_hit0',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 56,
        effectiveness: 'advantage',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    const beforeFlash = getInternals(mhDir).stageEffects.find((e) => e.kind === 'impact_flash')!;
    expect(beforeFlash).toBeDefined();
    const origColor = beforeFlash.color;
    const origSecondary = beforeFlash.secondaryColor;
    const origElement = beforeFlash.element;
    const origScale = beforeFlash.scale;
    const origDuration = beforeFlash.durationMs;

    mhDir.trigger(
      makeEvent({
        id: 'r7_5_mh_break1',
        kind: 'shield_break',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 0,
        label: '破盾',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 45,
      },
    );

    const afterInternals = getInternals(mhDir);
    const afterFlashes = afterInternals.stageEffects.filter((e) => e.kind === 'impact_flash');
    expect(afterFlashes.length, 'must emit strictly 1 <3Hz-safe impact_flash').toBe(1);
    expect(afterFlashes[0]!.color, 'Hit #0 impact_flash color must NOT be mutated to PALETTE.elWater').toBe(
      origColor,
    );
    expect(afterFlashes[0]!.color).not.toBe(PALETTE.elWater);
    expect(afterFlashes[0]!.secondaryColor).toBe(origSecondary);
    expect(afterFlashes[0]!.element).toBe(origElement);
    expect(afterFlashes[0]!.scale, 'Hit #0 impact_flash scale must NOT be mutated to 1.65').toBeCloseTo(
      origScale,
      4,
    );
    expect(afterFlashes[0]!.durationMs).toBe(origDuration);
    expect(afterFlashes[0]!.ageMs).toBe(0);
    const breakFrost = afterInternals.stageEffects.find((e) => e.kind === 'frost_ring')!;
    expect(breakFrost).toBeDefined();
    expect(breakFrost.ageMs).toBe(-45);
    expect(breakFrost.suppressCoreFlare).toBe(true);

    // 2. Standalone (no multiHitIndex) 0ms fire crit + 45ms shield_break also leaves 0ms flash untouched
    const standaloneDir = new BattleVfxDirector();
    standaloneDir.trigger(
      makeEvent({ id: 'r7_5_sa_hit0', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 52 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    const saBefore = getInternals(standaloneDir).stageEffects.find((e) => e.kind === 'impact_flash')!;
    const saOrigColor = saBefore.color;
    const saOrigScale = saBefore.scale;

    standaloneDir.trigger(
      makeEvent({ id: 'r7_5_sa_break1', kind: 'shield_break', sourceId: 'ally_1', targetId: 'foe_1', value: 0 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 45 },
    );
    const saFlashes = getInternals(standaloneDir).stageEffects.filter((e) => e.kind === 'impact_flash');
    expect(saFlashes.length).toBe(1);
    expect(saFlashes[0]!.color).toBe(saOrigColor);
    expect(saFlashes[0]!.scale).toBeCloseTo(saOrigScale, 4);

    // 3. Delayed Beat-1 multi-hit Hit #0 (200ms) + Hit #1 shield_break (245ms) leaves -200ms flash untouched
    const beat1Dir = new BattleVfxDirector();
    beat1Dir.trigger(
      makeEvent({ id: 'r7_5_b1_hit0', kind: 'crit', sourceId: 'foe_1', targetId: 'ally_1', value: 44 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.foeFront,
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 200,
        multiHitIndex: 0,
        multiHitTotal: 2,
      },
    );
    const b1Before = getInternals(beat1Dir).stageEffects.find((e) => e.kind === 'impact_flash')!;
    const b1OrigColor = b1Before.color;
    const b1OrigScale = b1Before.scale;

    beat1Dir.trigger(
      makeEvent({ id: 'r7_5_b1_break1', kind: 'shield_break', sourceId: 'foe_1', targetId: 'ally_1', value: 0 }),
      { targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 245 },
    );
    const b1Flashes = getInternals(beat1Dir).stageEffects.filter((e) => e.kind === 'impact_flash');
    expect(b1Flashes.length).toBe(1);
    expect(b1Flashes[0]!.ageMs).toBe(-200);
    expect(b1Flashes[0]!.color).toBe(b1OrigColor);
    expect(b1Flashes[0]!.scale).toBeCloseTo(b1OrigScale, 4);

    // 4. Regression guard: same-beat (<= 30ms) crit + shield_break STILL coalesces cleanly into 1 shield_break flash
    const sameBeatDir = new BattleVfxDirector();
    sameBeatDir.trigger(
      makeEvent({ id: 'r7_5_sb_crit', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_1', value: 52 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 0,
      },
    );
    sameBeatDir.trigger(
      makeEvent({ id: 'r7_5_sb_break', kind: 'shield_break', sourceId: 'ally_1', targetId: 'foe_1', value: 0 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    const sbFlashes = getInternals(sameBeatDir).stageEffects.filter((e) => e.kind === 'impact_flash');
    expect(sbFlashes.length).toBe(1);
    expect(sbFlashes[0]!.color).toBe(PALETTE.elWater);
    expect(sbFlashes[0]!.scale).toBeCloseTo(1.65, 4);
  });
});

describe('R8 Audit Regression Fixes (e1424aec)', () => {
  it('[R8-Cat3-1][P1] suppresses duplicate follow-up impact & shield-overlay particles on calm-mode (reducedStimulus) multi-hit while preserving full-motion staggered bursts', () => {
    const calmOpts = { reducedMotion: false, reducedStimulus: true } as const;
    const fullOpts = { reducedMotion: false, reducedStimulus: false } as const;

    // 1. Single-hit neutral baseline vs 3-hit echo_flute neutral (delayMs: 0) under reducedStimulus
    const singleHitDir = new BattleVfxDirector(calmOpts);
    singleHitDir.trigger(
      makeEvent({
        id: 'r8_single_neutral',
        kind: 'hit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 14,
        effectiveness: 'neutral',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
      },
    );
    const singleHitCount = singleHitDir.getActiveParticleCount();
    expect(singleHitCount).toBe(8);

    const calmFluteNeutralDir = new BattleVfxDirector(calmOpts);
    for (let i = 0; i < 3; i += 1) {
      calmFluteNeutralDir.trigger(
        makeEvent({
          id: `r8_calm_flute_hit_${i}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 14,
          effectiveness: 'neutral',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 0,
          multiHitIndex: i,
          multiHitTotal: 3,
        },
      );
    }
    expect(
      calmFluteNeutralDir.getActiveParticleCount(),
      'reducedStimulus 3-hit echo_flute neutral at delayMs=0 must spawn exact single-hit particle count (8, not 16)',
    ).toBe(singleHitCount);
    expect(
      getInternals(calmFluteNeutralDir).stageEffects.filter((e) => e.kind === 'strike_arc').length,
    ).toBe(1);

    // 1b. echo_toll 3-foe x 2-hit AoE neutral under reducedStimulus (delayMs: 0): 15, not 24
    const foeTargets: readonly Point2D[] = [
      BATTLE_STAGE_SLOTS.foeFront,
      BATTLE_STAGE_SLOTS.foeBackSlots[0],
      BATTLE_STAGE_SLOTS.foeBackSlots[1],
    ];
    const calmTollNeutralDir = new BattleVfxDirector(calmOpts);
    for (let hitIdx = 0; hitIdx < 2; hitIdx += 1) {
      for (let t = 0; t < foeTargets.length; t += 1) {
        calmTollNeutralDir.trigger(
          makeEvent({
            id: `r8_calm_toll_hit_${hitIdx}_${t}`,
            kind: 'hit',
            sourceId: 'ally_1',
            targetId: `foe_${t + 1}`,
            value: 6,
            effectiveness: 'neutral',
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: foeTargets[t],
            element: 'earth',
            skillTier: 'light',
            isAoe: true,
            delayMs: 0,
            multiHitIndex: hitIdx,
            multiHitTotal: 2,
            aoeTargetIndex: t,
            aoeTargetCount: 3,
            aoeSpanPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
          },
        );
      }
    }
    expect(
      calmTollNeutralDir.getActiveParticleCount(),
      'reducedStimulus echo_toll 3-foe x 2-hit neutral must spawn exact single-wave count (15, not 24)',
    ).toBe(15);

    // 2. Single-crit baseline vs 3-hit echo_flute crit (delayMs: 0) under reducedStimulus
    const singleCritDir = new BattleVfxDirector(calmOpts);
    singleCritDir.trigger(
      makeEvent({
        id: 'r8_single_crit',
        kind: 'crit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 28,
        effectiveness: 'neutral',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
      },
    );
    const singleCritCount = singleCritDir.getActiveParticleCount();
    expect(singleCritCount).toBe(18);

    const calmFluteCritDir = new BattleVfxDirector(calmOpts);
    for (let i = 0; i < 3; i += 1) {
      calmFluteCritDir.trigger(
        makeEvent({
          id: `r8_calm_flute_crit_${i}`,
          kind: 'crit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 28,
          effectiveness: 'neutral',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 0,
          multiHitIndex: i,
          multiHitTotal: 3,
        },
      );
    }
    expect(
      calmFluteCritDir.getActiveParticleCount(),
      'reducedStimulus 3-hit echo_flute crit at delayMs=0 must spawn exact single-crit particle count (18, not 38)',
    ).toBe(singleCritCount);

    // 2b. echo_toll 3-foe x 2-hit AoE crit under reducedStimulus (delayMs: 0): 36, not 57
    const calmTollCritDir = new BattleVfxDirector(calmOpts);
    for (let hitIdx = 0; hitIdx < 2; hitIdx += 1) {
      for (let t = 0; t < foeTargets.length; t += 1) {
        calmTollCritDir.trigger(
          makeEvent({
            id: `r8_calm_toll_crit_${hitIdx}_${t}`,
            kind: 'crit',
            sourceId: 'ally_1',
            targetId: `foe_${t + 1}`,
            value: 14,
            effectiveness: 'neutral',
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: foeTargets[t],
            element: 'earth',
            skillTier: 'light',
            isAoe: true,
            delayMs: 0,
            multiHitIndex: hitIdx,
            multiHitTotal: 2,
            aoeTargetIndex: t,
            aoeTargetCount: 3,
            aoeSpanPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
          },
        );
      }
    }
    expect(
      calmTollCritDir.getActiveParticleCount(),
      'reducedStimulus echo_toll 3-foe x 2-hit crit must spawn exact single-wave count (36, not 57)',
    ).toBe(36);

    // 3. 2-hit echo_seven_chords pierce (piercesShield: true, delayMs: 0) under reducedStimulus
    const singlePierceDir = new BattleVfxDirector(calmOpts);
    singlePierceDir.trigger(
      makeEvent({
        id: 'r8_single_pierce',
        kind: 'hit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 18,
        effectiveness: 'neutral',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 0,
        piercesShield: true,
      },
    );
    const singlePierceTotal = singlePierceDir.getActiveParticleCount();
    const singlePierceSparks = getInternals(singlePierceDir).particles.filter(
      (p) => p.active && p.kind === 'metal_gleam',
    ).length;
    expect(singlePierceSparks).toBe(4);
    expect(singlePierceTotal).toBe(12);

    const calmChordsPierceDir = new BattleVfxDirector(calmOpts);
    for (let i = 0; i < 2; i += 1) {
      calmChordsPierceDir.trigger(
        makeEvent({
          id: `r8_calm_chords_pierce_${i}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 18,
          effectiveness: 'neutral',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 0,
          multiHitIndex: i,
          multiHitTotal: 2,
          piercesShield: true,
        },
      );
    }
    const calmPierceSparks = getInternals(calmChordsPierceDir).particles.filter(
      (p) => p.active && p.kind === 'metal_gleam',
    ).length;
    expect(
      calmPierceSparks,
      'reducedStimulus 2-hit echo_seven_chords pierce must spawn exact 4 metal_gleam pierce sparks (not 8)',
    ).toBe(4);
    expect(
      calmChordsPierceDir.getActiveParticleCount(),
      'reducedStimulus 2-hit echo_seven_chords pierce total must match single-hit total (12)',
    ).toBe(singlePierceTotal);
    expect(
      getInternals(calmChordsPierceDir).stageEffects.filter((e) => e.kind === 'shield_pierce').length,
    ).toBe(1);

    // 3b. 2-hit crit pierce & 2-hit shield-absorb rebound under reducedStimulus
    const calmChordsCritPierceDir = new BattleVfxDirector(calmOpts);
    for (let i = 0; i < 2; i += 1) {
      calmChordsCritPierceDir.trigger(
        makeEvent({
          id: `r8_calm_chords_crit_pierce_${i}`,
          kind: 'crit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 32,
          effectiveness: 'neutral',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 0,
          multiHitIndex: i,
          multiHitTotal: 2,
          piercesShield: true,
        },
      );
    }
    expect(
      getInternals(calmChordsCritPierceDir).particles.filter(
        (p) => p.active && p.kind === 'metal_gleam',
      ).length,
    ).toBe(4);
    expect(calmChordsCritPierceDir.getActiveParticleCount()).toBe(22);

    const calmAbsorbMultiDir = new BattleVfxDirector(calmOpts);
    for (let i = 0; i < 2; i += 1) {
      calmAbsorbMultiDir.trigger(
        makeEvent({
          id: `r8_calm_absorb_${i}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 12,
          effectiveness: 'neutral',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 0,
          multiHitIndex: i,
          multiHitTotal: 2,
          shieldAbsorbed: 12,
        },
      );
    }
    expect(
      getInternals(calmAbsorbMultiDir).particles.filter((p) => p.active && p.kind === 'shard').length,
      'reducedStimulus 2-hit shield absorb must spawn exact 4 rebound shard sparks (not 8)',
    ).toBe(4);
    expect(calmAbsorbMultiDir.getActiveParticleCount()).toBe(12);
    expect(
      getInternals(calmAbsorbMultiDir).stageEffects.filter((e) => e.kind === 'shield_absorb').length,
    ).toBe(1);

    // 3b. [R8-Cat3-1-Edge][P2] Real-combat uni_rubble_ward: Hit #0 unshielded -> Hit #1 & Hit #2 shielded under reducedStimulus
    // Hit #1 pushes the FIRST shield_absorb overlay (must emit its 4 rebound shard sparks), while Hit #2 coalesces (0 duplicate sparks).
    const rubbleWardDir = new BattleVfxDirector(calmOpts);
    for (let i = 0; i < 3; i += 1) {
      rubbleWardDir.trigger(
        makeEvent({
          id: `r8_rubble_ward_hit_${i}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: i === 0 ? 14 : 6,
          effectiveness: 'neutral',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 0,
          multiHitIndex: i,
          multiHitTotal: 3,
          shieldAbsorbed: i === 0 ? 0 : 7,
        },
      );
    }
    expect(
      getInternals(rubbleWardDir).stageEffects.filter((e) => e.kind === 'shield_absorb').length,
    ).toBe(1);
    expect(
      getInternals(rubbleWardDir).particles.filter((p) => p.active && p.kind === 'shard').length,
      'uni_rubble_ward Hit #1 first shield_absorb overlay must emit 4 shard sparks while Hit #2 coalesced follow-up emits 0',
    ).toBe(4);
    expect(rubbleWardDir.getActiveParticleCount()).toBe(12);

    // 3c. reducedMotion: true emits strictly 0 particles across multi-hit + shield overlay
    const rmDir = new BattleVfxDirector({ reducedMotion: true, reducedStimulus: false });
    for (let i = 0; i < 3; i += 1) {
      rmDir.trigger(
        makeEvent({
          id: `r8_rm_hit_${i}`,
          kind: 'crit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 28,
          effectiveness: 'neutral',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 0,
          multiHitIndex: i,
          multiHitTotal: 3,
          shieldAbsorbed: i === 0 ? 0 : 7,
        },
      );
    }
    expect(rmDir.getActiveParticleCount()).toBe(0);

    // 4. Full motion (reducedMotion: false, reducedStimulus: false) 3-hit staggered (0/45/90ms) stays 100% unchanged
    const fullFluteNeutralDir = new BattleVfxDirector(fullOpts);
    for (let i = 0; i < 3; i += 1) {
      fullFluteNeutralDir.trigger(
        makeEvent({
          id: `r8_full_flute_hit_${i}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 14,
          effectiveness: 'neutral',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 3,
        },
      );
    }
    expect(fullFluteNeutralDir.getActiveParticleCount()).toBe(16);
    expect(fullFluteNeutralDir.getActiveParticleCount()).toBeGreaterThan(singleHitCount);

    const fullFluteCritDir = new BattleVfxDirector(fullOpts);
    for (let i = 0; i < 3; i += 1) {
      fullFluteCritDir.trigger(
        makeEvent({
          id: `r8_full_flute_crit_${i}`,
          kind: 'crit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 28,
          effectiveness: 'neutral',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 3,
        },
      );
    }
    expect(fullFluteCritDir.getActiveParticleCount()).toBe(38);
    expect(fullFluteCritDir.getActiveParticleCount()).toBeGreaterThan(singleCritCount);

    const fullChordsPierceDir = new BattleVfxDirector(fullOpts);
    for (let i = 0; i < 2; i += 1) {
      fullChordsPierceDir.trigger(
        makeEvent({
          id: `r8_full_chords_pierce_${i}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 18,
          effectiveness: 'neutral',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: i * 45,
          multiHitIndex: i,
          multiHitTotal: 2,
          piercesShield: true,
        },
      );
    }
    expect(
      getInternals(fullChordsPierceDir).particles.filter(
        (p) => p.active && p.kind === 'metal_gleam',
      ).length,
    ).toBe(8);
    expect(fullChordsPierceDir.getActiveParticleCount()).toBe(20);
    expect(fullChordsPierceDir.getActiveParticleCount()).toBeGreaterThan(singlePierceTotal);

    // Clean render check on calm pierce director
    const rec = createRecorder(false);
    calmChordsPierceDir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanCanvas(rec);
  });
});
