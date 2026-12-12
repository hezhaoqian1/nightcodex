import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { ELEMENT_COLORS, PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import { WARM_IVORY_GLOW } from '../src/render/vfxElements';
import type { BattleEventView } from '../src/ui/viewModel';

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  sourceX: number;
  sourceY: number;
  scale: number;
  targetId: string | null;
  sourceId?: string | null;
  label: string;
  element?: ElementId | null;
  suppressCoreFlare?: boolean;
  isBackRow?: boolean;
}

interface InternalParticleSlot {
  active: boolean;
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  ay: number;
  startX: number;
  startY: number;
  ctrlX: number;
  ctrlY: number;
  endX: number;
  endY: number;
  size: number;
  color: string;
  accentColor: string;
  alpha: number;
  suppressCoreFlare: boolean;
  isLevelUpMote?: boolean;
}

interface InternalCallout {
  text: string;
  ageMs: number;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  particles: InternalParticleSlot[];
  activeParticleCount: number;
  callouts: InternalCallout[];
  elapsedClockMs: number;
  pushStageEffect: (effect: Record<string, unknown>) => void;
}

function getInternals(director: BattleVfxDirector): DirectorInternals {
  return director as unknown as DirectorInternals;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventView['kind'] },
): BattleEventView {
  return {
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 24,
    effectiveness: 'neutral',
    label: '',
    ...overrides,
  };
}

interface RecordedPaint {
  readonly op: 'stroke' | 'fill' | 'fillRect' | 'fillText';
  readonly style: string;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minX: number;
  readonly maxX: number;
  readonly text?: string;
}

interface TestRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly fillTexts: RecordedPaint[];
  readonly beziers: () => number;
  readonly quadratics: () => number;
  readonly nonFiniteCalls: string[];
  readonly shadowBlurViolations: number[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

interface Transform2D {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

interface CanvasState {
  globalAlpha: number;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  font: string;
  textAlign: string;
  textBaseline: string;
  shadowBlur: number;
  tf: Transform2D;
}

function parseRgb(style: string): readonly [number, number, number] | null {
  const s = style.trim().toLowerCase();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 6) {
      return [
        Number.parseInt(hex.slice(0, 2), 16),
        Number.parseInt(hex.slice(2, 4), 16),
        Number.parseInt(hex.slice(4, 6), 16),
      ];
    }
  }
  const m = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)/.exec(s);
  if (m) {
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  return null;
}

function parseColorAlpha(style: string): number {
  const m = /^rgba\(\s*[0-9.]+\s*,\s*[0-9.]+\s*,\s*[0-9.]+\s*,\s*([0-9.]+)\s*\)$/.exec(
    style.trim().toLowerCase(),
  );
  return m ? Number(m[1]) : 1;
}

function matchesHexRgb(style: string, hex: string): boolean {
  const a = parseRgb(style);
  const b = parseRgb(hex);
  if (!a || !b) return false;
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function isWarmIvoryOrWhite(style: string): boolean {
  return matchesHexRgb(style, WARM_IVORY_GLOW) || matchesHexRgb(style, '#FFFFFF');
}

function createRecorder(): TestRecorder {
  const paints: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const fillTexts: RecordedPaint[] = [];
  const nonFiniteCalls: string[] = [];
  const shadowBlurViolations: number[] = [];
  let bezierCount = 0;
  let quadraticCount = 0;
  let depth = 0;
  let minDepth = 0;

  let pathMinX = Number.POSITIVE_INFINITY;
  let pathMaxX = Number.NEGATIVE_INFINITY;
  let pathMinY = Number.POSITIVE_INFINITY;
  let pathMaxY = Number.NEGATIVE_INFINITY;

  const state: CanvasState = {
    globalAlpha: 1,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowBlur: 0,
    tf: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
  };
  const stack: CanvasState[] = [];

  const checkFinite = (name: string, vals: readonly number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) {
        nonFiniteCalls.push(`${name}:${String(v)}`);
      }
    }
  };

  const toWorld = (x: number, y: number): { x: number; y: number } => ({
    x: state.tf.a * x + state.tf.c * y + state.tf.e,
    y: state.tf.b * x + state.tf.d * y + state.tf.f,
  });

  const recordPoint = (x: number, y: number): void => {
    const p = toWorld(x, y);
    if (p.x < pathMinX) pathMinX = p.x;
    if (p.x > pathMaxX) pathMaxX = p.x;
    if (p.y < pathMinY) pathMinY = p.y;
    if (p.y > pathMaxY) pathMaxY = p.y;
  };

  const resetPath = (): void => {
    pathMinX = Number.POSITIVE_INFINITY;
    pathMaxX = Number.NEGATIVE_INFINITY;
    pathMinY = Number.POSITIVE_INFINITY;
    pathMaxY = Number.NEGATIVE_INFINITY;
  };

  const ctxObj: Record<string, unknown> = {
    get globalAlpha(): number {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      state.globalAlpha = v;
    },
    get fillStyle(): string {
      return state.fillStyle;
    },
    set fillStyle(v: unknown) {
      state.fillStyle = typeof v === 'string' ? v : '[gradient]';
    },
    get strokeStyle(): string {
      return state.strokeStyle;
    },
    set strokeStyle(v: unknown) {
      state.strokeStyle = typeof v === 'string' ? v : '[gradient]';
    },
    get lineWidth(): number {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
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
    get shadowBlur(): number {
      return state.shadowBlur;
    },
    set shadowBlur(v: number) {
      state.shadowBlur = v;
      if (v > 0) shadowBlurViolations.push(v);
    },
    save(): void {
      depth += 1;
      stack.push({ ...state, tf: { ...state.tf } });
    },
    restore(): void {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const top = stack.pop();
      if (top) {
        Object.assign(state, top);
        state.tf = { ...top.tf };
      }
    },
    translate(x: number, y: number): void {
      checkFinite('translate', [x, y]);
      const { a, b, c, d, e, f } = state.tf;
      state.tf = { a, b, c, d, e: a * x + c * y + e, f: b * x + d * y + f };
    },
    rotate(rad: number): void {
      checkFinite('rotate', [rad]);
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const { a, b, c, d, e, f } = state.tf;
      state.tf = {
        a: a * cos + c * sin,
        b: b * cos + d * sin,
        c: c * cos - a * sin,
        d: d * cos - b * sin,
        e,
        f,
      };
    },
    scale(sx: number, sy: number): void {
      checkFinite('scale', [sx, sy]);
      const { a, b, c, d, e, f } = state.tf;
      state.tf = { a: a * sx, b: b * sx, c: c * sy, d: d * sy, e, f };
    },
    beginPath(): void {
      resetPath();
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      recordPoint(x, y);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      recordPoint(x, y);
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      checkFinite('arc', [x, y, r, startAngle, endAngle]);
      const steps = 16;
      for (let i = 0; i <= steps; i += 1) {
        const ang = startAngle + ((endAngle - startAngle) * i) / steps;
        recordPoint(x + Math.cos(ang) * r, y + Math.sin(ang) * r);
      }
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
      const steps = 16;
      const cr = Math.cos(rot);
      const sr = Math.sin(rot);
      for (let i = 0; i <= steps; i += 1) {
        const ang = startAngle + ((endAngle - startAngle) * i) / steps;
        const lx = Math.cos(ang) * rx;
        const ly = Math.sin(ang) * ry;
        recordPoint(x + lx * cr - ly * sr, y + lx * sr + ly * cr);
      }
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      bezierCount += 1;
      recordPoint(cp1x, cp1y);
      recordPoint(cp2x, cp2y);
      recordPoint(x, y);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      quadraticCount += 1;
      recordPoint(cpx, cpy);
      recordPoint(x, y);
    },
    stroke(): void {
      const halfLw = state.lineWidth * 0.5;
      const rec: RecordedPaint = {
        op: 'stroke',
        style: state.strokeStyle,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
        lineWidth: state.lineWidth,
        minX: pathMinX - halfLw,
        maxX: pathMaxX + halfLw,
        minY: pathMinY - halfLw,
        maxY: pathMaxY + halfLw,
      };
      paints.push(rec);
      strokes.push(rec);
    },
    fill(): void {
      const rec: RecordedPaint = {
        op: 'fill',
        style: state.fillStyle,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
        lineWidth: state.lineWidth,
        minX: pathMinX,
        maxX: pathMaxX,
        minY: pathMinY,
        maxY: pathMaxY,
      };
      paints.push(rec);
      fills.push(rec);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y + h);
      const rec: RecordedPaint = {
        op: 'fillRect',
        style: state.fillStyle,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
        lineWidth: state.lineWidth,
        minX: Math.min(p0.x, p1.x),
        maxX: Math.max(p0.x, p1.x),
        minY: Math.min(p0.y, p1.y),
        maxY: Math.max(p0.y, p1.y),
      };
      paints.push(rec);
      fills.push(rec);
    },
    fillText(text: string, x: number, y: number): void {
      checkFinite('fillText', [x, y]);
      const p = toWorld(x, y);
      const rec: RecordedPaint = {
        op: 'fillText',
        style: state.fillStyle,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
        lineWidth: state.lineWidth,
        minX: p.x,
        maxX: p.x,
        minY: p.y,
        maxY: p.y,
        text,
      };
      paints.push(rec);
      fillTexts.push(rec);
    },
    strokeText(_text: string, x: number, y: number): void {
      checkFinite('strokeText', [x, y]);
    },
    measureText(text: string): { readonly width: number } {
      return { width: text.length * 10 };
    },
    setLineDash(): void {},
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      checkFinite('linearGradient', [x0, y0, x1, y1]);
      return { addColorStop(): void {} };
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      checkFinite('radialGradient', [x0, y0, r0, x1, y1, r1]);
      return { addColorStop(): void {} };
    },
  };

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    paints,
    strokes,
    fills,
    fillTexts,
    beziers: () => bezierCount,
    quadratics: () => quadraticCount,
    nonFiniteCalls,
    shadowBlurViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanRecorder(rec: TestRecorder, label: string): void {
  expect(rec.saveDepth(), `${label}: balanced save/restore`).toBe(0);
  expect(rec.minSaveDepth(), `${label}: never underflow save stack`).toBe(0);
  expect(rec.nonFiniteCalls, `${label}: zero non-finite coords`).toEqual([]);
  expect(rec.shadowBlurViolations, `${label}: zero shadowBlur`).toEqual([]);
  for (const p of rec.paints) {
    expect(matchesHexRgb(p.style, '#FFFFFF'), `${label}: zero #FFFFFF`).toBe(false);
  }
}

describe('R22 Track A — AUD-1 [P1]: Coalesced suppressCoreFlare preserves <3Hz refractory guard', () => {
  const coalescedKinds = [
    'cast_sigil',
    'element_projectile',
    'aoe_sweep',
    'strike_arc',
    'element_residue',
  ] as const;

  it('keeps suppressCoreFlare=true when coalescing -315ms (refractory) and -340ms (allowed) in BOTH arrival orders across all 5 stage-effect kinds', () => {
    for (const order of ['suppressed-first', 'allowed-first'] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      const internals = getInternals(dir);

      // Anchor a t=0 flash so delayMs=315 falls strictly inside (30ms, 334ms) while delayMs=340 is allowed
      dir.recordExternalFlash(0);
      expect(dir.wouldExceedFlashRateAt(315)).toBe(true);
      expect(dir.wouldExceedFlashRateAt(340)).toBe(false);

      const firstDelay = order === 'suppressed-first' ? 315 : 340;
      const secondDelay = order === 'suppressed-first' ? 340 : 315;

      const commonCtx: VfxTriggerContext = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        aoeSpanPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        aoeTargetCount: 2,
        element: 'fire',
        skillTier: 'ultimate',
      };

      dir.trigger(
        makeEvent({ id: `aud1_${order}_1`, kind: 'crit', value: 72, effectiveness: 'advantage' }),
        { ...commonCtx, delayMs: firstDelay },
      );
      dir.trigger(
        makeEvent({ id: `aud1_${order}_2`, kind: 'crit', value: 78, effectiveness: 'advantage' }),
        { ...commonCtx, delayMs: secondDelay },
      );

      for (const kind of coalescedKinds) {
        const matching = internals.stageEffects.filter((fx) => fx.kind === kind);
        expect(matching, `${order} ${kind}: coalesced into 1 effect`).toHaveLength(1);
        expect(matching[0]!.ageMs, `${order} ${kind}: merged ageMs pulled to -315`).toBe(-315);
        expect(
          matching[0]!.suppressCoreFlare,
          `${order} ${kind}: MUST stay suppressed at 315ms (<334ms after t=0 flash)`,
        ).toBe(true);
      }

      // Advance to t=325ms (only the coalesced -315ms effects are active; -340ms impact_flash has not started yet)
      dir.update(0.325);
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(rec, `AUD-1 ${order} @325ms`);
      expect(rec.paints.length, `${order}: coalesced effects draw visibly at 325ms`).toBeGreaterThan(0);
      expect(
        rec.paints.filter((p) => isWarmIvoryOrWhite(p.style)),
        `${order}: strictly 0 #FFF6DF/#FFFFFF core flares inside <334ms refractory band`,
      ).toEqual([]);
    }
  });

  it('still allows same-beat upgrade when light (suppressed) + heavy (unsuppressed) coalesce outside any refractory window', () => {
    const dir = new BattleVfxDirector({ maxParticles: 0 });
    const internals = getInternals(dir);
    const baseCtx: VfxTriggerContext = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'water',
    };

    dir.trigger(makeEvent({ id: 'aud1_up_light', kind: 'hit', value: 14 }), {
      ...baseCtx,
      skillTier: 'light',
      delayMs: 0,
    });
    expect(internals.stageEffects.find((fx) => fx.kind === 'strike_arc')?.suppressCoreFlare).toBe(true);

    dir.trigger(makeEvent({ id: 'aud1_up_heavy', kind: 'crit', value: 66 }), {
      ...baseCtx,
      skillTier: 'heavy',
      delayMs: 0,
    });
    const strike = internals.stageEffects.find((fx) => fx.kind === 'strike_arc');
    expect(strike?.suppressCoreFlare, 'same-beat heavy hit upgrades light strike flare when <3Hz budget permits').toBe(
      false,
    );
  });
});

describe('R22 Track A — AUD-2 [P1]: Pull-forward impact_flash suppresses orphaned unshown particles at superseded beat', () => {
  it('suppresses queued shield_break hex_shard particles at -400ms when an incoming -340ms impact_flash pulls forward while leaving distant targets untouched', () => {
    const dir = new BattleVfxDirector({ maxParticles: 80 });
    const internals = getInternals(dir);

    // 1. Delayed shield_break at 400ms on foeFront (spawns 24 hex_shards, 6 of which are #FFF6DF @ alpha 1)
    dir.trigger(
      makeEvent({ id: 'aud2_break_400', kind: 'shield_break', targetId: 'foe_1', value: null }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 400,
      },
    );
    // Unrelated distant target burst at 400ms on allyFront (well outside 72px proximity, no UnitHitFlash)
    dir.trigger(
      makeEvent({ id: 'aud2_ally_400', kind: 'heal', targetId: 'ally_1', value: 24 }),
      {
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
        delayMs: 400,
      },
    );

    const foeShardsBefore = internals.particles.filter(
      (p) =>
        p.active &&
        p.kind === 'hex_shard' &&
        Math.hypot(p.x - BATTLE_STAGE_SLOTS.foeFront.x, p.y - BATTLE_STAGE_SLOTS.foeFront.y) <= 72,
    );
    expect(foeShardsBefore.length).toBeGreaterThanOrEqual(12);
    expect(foeShardsBefore.some((p) => p.color === WARM_IVORY_GLOW && p.alpha === 1)).toBe(true);

    // 2. Incoming crit at 340ms on foeFront pulls foe_1 impact_flash forward from -400 to -340 (diff=60ms > 30ms)
    dir.trigger(
      makeEvent({ id: 'aud2_pull_340', kind: 'crit', targetId: 'foe_1', value: 84 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 340,
      },
    );

    const pulledFlash = internals.stageEffects.find(
      (fx) => fx.kind === 'impact_flash' && fx.targetId === 'foe_1',
    );
    expect(pulledFlash?.ageMs, 'impact_flash pulled forward to -340ms').toBe(-340);

    // All queued foeFront hex_shards still at -400ms MUST be suppressed (no #FFF6DF, alpha <= 0.65)
    const foeShardsAfter = internals.particles.filter(
      (p) =>
        p.active &&
        p.kind === 'hex_shard' &&
        p.ageMs === -400 &&
        Math.hypot(p.x - BATTLE_STAGE_SLOTS.foeFront.x, p.y - BATTLE_STAGE_SLOTS.foeFront.y) <= 72,
    );
    expect(foeShardsAfter.length).toBeGreaterThanOrEqual(12);
    for (const p of foeShardsAfter) {
      expect(p.suppressCoreFlare, 'pulled-forward superseded hex_shard sets suppressCoreFlare=true').toBe(true);
      expect(p.color, 'superseded hex_shard strips #FFF6DF color').not.toBe(WARM_IVORY_GLOW);
      expect(p.accentColor, 'superseded hex_shard strips #FFF6DF accentColor').not.toBe(WARM_IVORY_GLOW);
      expect(p.alpha, 'superseded hex_shard clamps alpha <= 0.65').toBeLessThanOrEqual(0.65);
    }

    // Distant allyFront heal diamonds at -400ms remain unsuppressed (alpha = 0.95, suppressCoreFlare = false)
    const allyParticlesAfter = internals.particles.filter(
      (p) =>
        p.active &&
        p.kind === 'diamond' &&
        p.ageMs === -400 &&
        Math.hypot(p.x - BATTLE_STAGE_SLOTS.allyFront.x, p.y - BATTLE_STAGE_SLOTS.allyFront.y) <= 72,
    );
    expect(allyParticlesAfter.length).toBeGreaterThan(0);
    expect(allyParticlesAfter.every((p) => p.suppressCoreFlare === false && p.alpha > 0.65)).toBe(true);

    // Isolate the superseded foeFront -400ms hex_shards and render at t=410ms: 0 #FFF6DF paints
    internals.stageEffects.length = 0;
    for (const p of internals.particles) {
      if (
        p.active &&
        !(
          p.kind === 'hex_shard' &&
          p.ageMs === -400 &&
          Math.hypot(p.x - BATTLE_STAGE_SLOTS.foeFront.x, p.y - BATTLE_STAGE_SLOTS.foeFront.y) <= 72
        )
      ) {
        p.active = false;
        internals.activeParticleCount = Math.max(0, internals.activeParticleCount - 1);
      }
    }
    dir.update(0.41);
    const rec = createRecorder();
    dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rec, 'AUD-2 superseded hex_shards draw');
    expect(rec.paints.length).toBeGreaterThan(0);
    expect(rec.paints.filter((p) => isWarmIvoryOrWhite(p.style))).toEqual([]);
  });

  it('suppresses queued elemental ember_spark / metal_gleam hot-tip particles when their -400ms impact_flash is pulled forward to -340ms', () => {
    for (const element of ['fire', 'metal'] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 80 });
      const internals = getInternals(dir);

      dir.trigger(
        makeEvent({ id: `aud2_${element}_400`, kind: 'crit', targetId: 'foe_1', value: 70 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element,
          skillTier: 'heavy',
          delayMs: 400,
        },
      );
      dir.trigger(
        makeEvent({ id: `aud2_${element}_340`, kind: 'crit', targetId: 'foe_1', value: 75 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'heavy',
          delayMs: 340,
        },
      );

      const expectedKind = element === 'fire' ? 'ember_spark' : 'metal_gleam';
      const superseded = internals.particles.filter(
        (p) => p.active && p.kind === expectedKind && p.ageMs === -400,
      );
      expect(superseded.length).toBeGreaterThan(0);
      for (const p of superseded) {
        expect(p.suppressCoreFlare, `${element}: superseded ${expectedKind} suppresses core flare`).toBe(true);
        expect(p.color).not.toBe(WARM_IVORY_GLOW);
        expect(p.alpha).toBeLessThanOrEqual(0.65);
      }

      // Render isolated superseded particles after crossing 400ms: hot-tip/streak #FFF6DF must be 0
      internals.stageEffects.length = 0;
      for (const p of internals.particles) {
        if (p.active && !(p.kind === expectedKind && p.ageMs === -400)) {
          p.active = false;
          internals.activeParticleCount = Math.max(0, internals.activeParticleCount - 1);
        }
      }
      dir.update(0.42);
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(rec, `AUD-2 ${element} draw`);
      expect(rec.paints.length).toBeGreaterThan(0);
      expect(rec.paints.filter((p) => isWarmIvoryOrWhite(p.style))).toEqual([]);
    }
  });
});

describe('R22 Track A — AUD-3 [P2]: triggerLevelUp replaces prior level-up motes cleanly without orphaned #FFF6DF strobing', () => {
  it('deactivates prior delayed level_up motes when superseded by a later delayed triggerLevelUp so strictly 14 motes exist and 0 #FFF6DF paints occur at the cancelled beat', () => {
    const dir = new BattleVfxDirector({ maxParticles: 80 });
    const internals = getInternals(dir);

    // Spawn an unrelated heal diamond burst to ensure non-level-up diamonds are preserved
    dir.trigger(makeEvent({ id: 'aud3_heal', kind: 'heal', targetId: 'ally_1', value: 18 }), {
      targetPos: BATTLE_STAGE_SLOTS.allyFront,
    });
    const healCount = dir.getActiveParticleCount();
    expect(healCount).toBe(9);

    dir.triggerLevelUp(2, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 400);
    expect(dir.getActiveParticleCount()).toBe(healCount + 14);

    // Supersede delayed Lv.2 (400ms) with delayed Lv.3 (550ms)
    dir.triggerLevelUp(3, BATTLE_STAGE_SLOTS.allyFront, '气血+4', 550);
    expect(
      dir.getActiveParticleCount(),
      'replacing delayed level_up must keep strictly 14 level-up motes (+9 unrelated heal diamonds), never 28 stacked',
    ).toBe(healCount + 14);

    const orphanedAt400 = internals.particles.filter((p) => p.active && p.ageMs === -400);
    expect(orphanedAt400, 'zero orphaned motes remain at superseded -400ms beat').toHaveLength(0);

    const lv3Motes = internals.particles.filter((p) => p.active && p.ageMs === -550);
    expect(lv3Motes).toHaveLength(14);

    // Advance to t=420ms (after heal expires at 360ms, right on the cancelled 400ms beat): 0 world paints
    dir.update(0.42);
    const cancelledBeatRec = createRecorder();
    dir.draw(cancelledBeatRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(cancelledBeatRec, 'AUD-3 cancelled 400ms beat');
    expect(cancelledBeatRec.paints, 'cancelled 400ms level_up renders 0 pixels').toHaveLength(0);

    // Advance to t=570ms (Lv.3 onset): renders cleanly
    dir.update(0.15);
    const lv3Rec = createRecorder();
    dir.draw(lv3Rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(lv3Rec, 'AUD-3 Lv.3 @570ms');
    expect(lv3Rec.paints.length).toBeGreaterThan(0);
  });

  it('deactivates prior active level_up motes on rapid <334ms replacement and enforces suppressCoreFlare=true with 0 #FFF6DF paints', () => {
    const dir = new BattleVfxDirector({ maxParticles: 80 });
    const internals = getInternals(dir);

    dir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 0);
    expect(dir.getActiveParticleCount()).toBe(14);

    dir.update(0.18); // 180ms < 334ms refractory band
    dir.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront, '气血+4', 0);

    expect(dir.getActiveParticleCount(), 'strictly 14 motes (prior Lv.4 motes deactivated)').toBe(14);
    const lv5 = internals.stageEffects.find((fx) => fx.kind === 'level_up');
    expect(lv5?.suppressCoreFlare).toBe(true);

    const rec = createRecorder();
    dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rec, 'AUD-3 rapid active replacement');
    expect(rec.paints.filter((p) => isWarmIvoryOrWhite(p.style))).toEqual([]);
  });

  it('clears isLevelUpMote across same-beat dedupe, clear, beginTurnStep, and setReducedMotion(true)', () => {
    const dir = new BattleVfxDirector({ maxParticles: 80 });
    dir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront);
    dir.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront);
    expect(dir.getActiveParticleCount(), 'same-beat repeated triggerLevelUp keeps 14 motes, not 28').toBe(14);

    dir.clear();
    expect(getInternals(dir).particles.every((p) => p.isLevelUpMote !== true)).toBe(true);

    dir.triggerLevelUp(6, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 250);
    dir.beginTurnStep();
    expect(dir.getActiveParticleCount()).toBe(0);
    expect(getInternals(dir).particles.every((p) => p.isLevelUpMote !== true)).toBe(true);

    dir.triggerLevelUp(7, BATTLE_STAGE_SLOTS.allyFront);
    dir.setReducedMotion(true);
    expect(dir.getActiveParticleCount()).toBe(0);
    expect(getInternals(dir).particles.every((p) => p.isLevelUpMote !== true)).toBe(true);
  });
});

describe('R22 Track A — AUD-4 [P2]: Back-row bind_attempt converge_spark particles stay inside HUD-clear band', () => {
  it('tightens back-row converge_spark start/end radii, bend, and size to stay inside y in [288, 384] and clear of foeFront while keeping front-row bit-identical', () => {
    const backPos = BATTLE_STAGE_SLOTS.foeBackSlots[0]; // (966, 334)
    const frontPos = BATTLE_STAGE_SLOTS.foeFront; // (846, 312)

    // Back-row sweep across multiple seeds and timestamps
    for (let seed = 0; seed < 6; seed += 1) {
      const dir = new BattleVfxDirector({ maxParticles: 80 });
      const internals = getInternals(dir);
      dir.trigger(
        makeEvent({ id: `aud4_back_${seed}`, kind: 'bind_attempt', targetId: 'foe_b0', value: 72 }),
        { targetPos: backPos, bindChancePct: 72 },
      );

      const sparks = internals.particles.filter((p) => p.active && p.kind === 'converge_spark');
      expect(sparks).toHaveLength(12);
      for (const s of sparks) {
        const startR = Math.hypot(s.startX - backPos.x, s.startY - backPos.y);
        const endR = Math.hypot(s.endX - backPos.x, s.endY - backPos.y);
        expect(startR, `seed=${seed}: back-row startRadius <= 40px`).toBeLessThanOrEqual(40.01);
        expect(startR, `seed=${seed}: back-row startRadius >= 28px`).toBeGreaterThanOrEqual(28);
        expect(endR, `seed=${seed}: back-row endRadius scaled by 0.74`).toBeCloseTo(28 * 0.74, 2);
        expect(s.size, `seed=${seed}: back-row spark size scaled by 0.74`).toBeLessThanOrEqual(5.7 * 0.74 + 0.01);
      }

      // Render both rings AND all 12 converge_sparks across converge lifetime
      for (const dtSec of [0, 0.06, 0.14, 0.18]) {
        if (dtSec > 0) dir.update(dtSec);
        const rec = createRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanRecorder(rec, `AUD-4 back seed=${seed} dt=${dtSec}`);
        for (const p of rec.paints) {
          expect(p.minY, `seed=${seed} dt=${dtSec}: clears [J]/[K] pills (y >= 288)`).toBeGreaterThanOrEqual(288);
          expect(p.maxY, `seed=${seed} dt=${dtSec}: clears mini-plates (y <= 384)`).toBeLessThanOrEqual(384);
          expect(p.minX, `seed=${seed} dt=${dtSec}: clears foeFront (x > 910)`).toBeGreaterThan(910);
        }
      }
    }

    // Front-row stays full scale (startRadius 110..154, endRadius 28)
    const frontDir = new BattleVfxDirector({ maxParticles: 80 });
    frontDir.trigger(
      makeEvent({ id: 'aud4_front', kind: 'bind_attempt', targetId: 'foe_1', value: 72 }),
      { targetPos: frontPos, bindChancePct: 72 },
    );
    const frontSparks = getInternals(frontDir).particles.filter(
      (p) => p.active && p.kind === 'converge_spark',
    );
    expect(frontSparks).toHaveLength(12);
    for (const s of frontSparks) {
      const startR = Math.hypot(s.startX - frontPos.x, s.startY - frontPos.y);
      const endR = Math.hypot(s.endX - frontPos.x, s.endY - frontPos.y);
      expect(startR).toBeGreaterThanOrEqual(110 - 0.01);
      expect(startR).toBeLessThanOrEqual(154 + 0.01);
      expect(endR).toBeCloseTo(28, 3);
    }
  });
});

describe('R22 Track A — AUD-5 [P2]: Back-row particle burst rowScale (0.74) & anchor parity', () => {
  const ROW_SCALE = 0.74;

  function captureActiveParticles(
    setup: (dir: BattleVfxDirector, pos: Point2D) => void,
    pos: Point2D,
    kindFilter?: string,
  ): InternalParticleSlot[] {
    const dir = new BattleVfxDirector({ maxParticles: 80 });
    setup(dir, pos);
    return getInternals(dir).particles.filter(
      (p) => p.active && (kindFilter === undefined || p.kind === kindFilter),
    );
  }

  it('scales back-row shield_break hex_shard spawn radius, velocity, gravity, and size by 0.74', () => {
    const backPos = BATTLE_STAGE_SLOTS.foeBackSlots[0];
    const frontPos = BATTLE_STAGE_SLOTS.foeFront;
    const run = (dir: BattleVfxDirector, pos: Point2D): void => {
      dir.trigger(makeEvent({ id: 'aud5_break', kind: 'shield_break', targetId: 'u1', value: null }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: pos,
      });
    };
    const back = captureActiveParticles(run, backPos, 'hex_shard');
    const front = captureActiveParticles(run, frontPos, 'hex_shard');
    expect(back).toHaveLength(24);
    expect(front).toHaveLength(24);
    for (let i = 0; i < back.length; i += 1) {
      expect(back[i]!.x - backPos.x).toBeCloseTo((front[i]!.x - frontPos.x) * ROW_SCALE, 3);
      expect(back[i]!.y - backPos.y).toBeCloseTo((front[i]!.y - frontPos.y) * ROW_SCALE, 3);
      expect(back[i]!.vx).toBeCloseTo(front[i]!.vx * ROW_SCALE, 3);
      expect(back[i]!.vy).toBeCloseTo(front[i]!.vy * ROW_SCALE, 3);
      expect(back[i]!.ay).toBeCloseTo(front[i]!.ay * ROW_SCALE, 3);
      expect(back[i]!.size).toBeCloseTo(front[i]!.size * ROW_SCALE, 3);
    }
  });

  it('anchors back-row weakness_add micro-diamonds at targetPos.y - 2 (matching weakness_glyph) and scales spread, speed, gravity, and size by 0.74', () => {
    const backPos = BATTLE_STAGE_SLOTS.foeBackSlots[0];
    const frontPos = BATTLE_STAGE_SLOTS.foeFront;
    const run = (dir: BattleVfxDirector, pos: Point2D): void => {
      dir.trigger(makeEvent({ id: 'aud5_weak', kind: 'weakness_add', targetId: 'u1', value: 1 }), {
        targetPos: pos,
      });
    };
    const back = captureActiveParticles(run, backPos, 'diamond');
    const front = captureActiveParticles(run, frontPos, 'diamond');
    expect(back).toHaveLength(6);
    expect(front).toHaveLength(6);
    for (let i = 0; i < back.length; i += 1) {
      expect(back[i]!.x - backPos.x).toBeCloseTo((front[i]!.x - frontPos.x) * ROW_SCALE, 3);
      expect(back[i]!.y - (backPos.y - 2)).toBeCloseTo((front[i]!.y - (frontPos.y - 34)) * ROW_SCALE, 3);
      expect(back[i]!.vx).toBeCloseTo(front[i]!.vx * ROW_SCALE, 3);
      expect(back[i]!.vy).toBeCloseTo(front[i]!.vy * ROW_SCALE, 3);
      expect(back[i]!.ay).toBeCloseTo(front[i]!.ay * ROW_SCALE, 3);
      expect(back[i]!.size).toBeCloseTo(front[i]!.size * ROW_SCALE, 3);
    }
  });

  it('scales back-row corrode_tick ink_drop vy and ay by 0.74', () => {
    const backPos = BATTLE_STAGE_SLOTS.allyBackSlots[1];
    const frontPos = BATTLE_STAGE_SLOTS.allyFront;
    const run = (dir: BattleVfxDirector, pos: Point2D): void => {
      dir.trigger(
        makeEvent({ id: 'aud5_corrode', kind: 'corrode_tick', sourceId: null, targetId: 'u1', value: 5, label: '蚀 -5' }),
        { targetPos: pos },
      );
    };
    const back = captureActiveParticles(run, backPos, 'ink_drop');
    const front = captureActiveParticles(run, frontPos, 'ink_drop');
    expect(back).toHaveLength(9);
    expect(front).toHaveLength(9);
    for (let i = 0; i < back.length; i += 1) {
      expect(back[i]!.vy).toBeCloseTo(front[i]!.vy * ROW_SCALE, 3);
      expect(back[i]!.ay).toBeCloseTo(front[i]!.ay * ROW_SCALE, 3);
    }
  });

  it('scales back-row sibling bursts (triggerUnitDefeat, triggerHeal, triggerBindSuccess, triggerBindFailRage, triggerEmberRecoil) by 0.74', () => {
    const backPos = BATTLE_STAGE_SLOTS.foeBackSlots[0];
    const frontPos = BATTLE_STAGE_SLOTS.foeFront;

    // 1. triggerUnitDefeat (note RNG seeds on pos.x, so compare bounds, ay, and span/means)
    const runDefeat = (dir: BattleVfxDirector, pos: Point2D): void => {
      dir.triggerUnitDefeat('foe_1', pos, 0, { element: 'fire' });
    };
    const backDefeat = captureActiveParticles(runDefeat, backPos);
    const frontDefeat = captureActiveParticles(runDefeat, frontPos);
    expect(backDefeat).toHaveLength(10);
    const backDefeatSpanX =
      Math.max(...backDefeat.map((p) => p.x)) - Math.min(...backDefeat.map((p) => p.x));
    const frontDefeatSpanX =
      Math.max(...frontDefeat.map((p) => p.x)) - Math.min(...frontDefeat.map((p) => p.x));
    expect(backDefeatSpanX).toBeLessThan(frontDefeatSpanX * 0.82);
    for (const p of backDefeat) {
      expect(Math.abs(p.x - backPos.x)).toBeLessThanOrEqual(37 * ROW_SCALE + 0.01);
      expect(Math.abs(p.y - (backPos.y + 8 * ROW_SCALE))).toBeLessThanOrEqual(13 * ROW_SCALE + 0.01);
      expect(Math.abs(p.vx)).toBeLessThanOrEqual(16 * ROW_SCALE + 0.01);
      expect(Math.abs(p.vy)).toBeLessThanOrEqual(112 * ROW_SCALE + 0.01);
      expect(p.ay).toBeCloseTo(-26 * ROW_SCALE, 3);
      expect(p.size).toBeLessThanOrEqual(7.0 * ROW_SCALE + 0.01);
    }

    // 2. triggerHeal
    const runHeal = (dir: BattleVfxDirector, pos: Point2D): void => {
      dir.trigger(makeEvent({ id: 'aud5_heal', kind: 'heal', targetId: 'u1', value: 22 }), {
        targetPos: pos,
      });
    };
    const backHeal = captureActiveParticles(runHeal, BATTLE_STAGE_SLOTS.allyBackSlots[1], 'diamond');
    const frontHeal = captureActiveParticles(runHeal, BATTLE_STAGE_SLOTS.allyFront, 'diamond');
    expect(backHeal).toHaveLength(9);
    for (let i = 0; i < backHeal.length; i += 1) {
      expect(backHeal[i]!.x - BATTLE_STAGE_SLOTS.allyBackSlots[1].x).toBeCloseTo(
        (frontHeal[i]!.x - BATTLE_STAGE_SLOTS.allyFront.x) * ROW_SCALE,
        3,
      );
      expect(backHeal[i]!.y - BATTLE_STAGE_SLOTS.allyBackSlots[1].y).toBeCloseTo(
        (frontHeal[i]!.y - BATTLE_STAGE_SLOTS.allyFront.y) * ROW_SCALE,
        3,
      );
      expect(backHeal[i]!.vx).toBeCloseTo(frontHeal[i]!.vx * ROW_SCALE, 3);
      expect(backHeal[i]!.vy).toBeCloseTo(frontHeal[i]!.vy * ROW_SCALE, 3);
      expect(backHeal[i]!.ay).toBeCloseTo(frontHeal[i]!.ay * ROW_SCALE, 3);
      expect(backHeal[i]!.size).toBeCloseTo(frontHeal[i]!.size * ROW_SCALE, 3);
    }

    // 3. triggerBindSuccess (diamond motes + codex_shard start spread & size)
    const runBindOk = (dir: BattleVfxDirector, pos: Point2D): void => {
      dir.trigger(makeEvent({ id: 'aud5_bind_ok', kind: 'bind_success', targetId: 'u1', value: 90 }), {
        targetPos: pos,
      });
    };
    const backBindMotes = captureActiveParticles(runBindOk, backPos, 'diamond');
    const frontBindMotes = captureActiveParticles(runBindOk, frontPos, 'diamond');
    expect(backBindMotes).toHaveLength(14);
    for (let i = 0; i < backBindMotes.length; i += 1) {
      expect(backBindMotes[i]!.x - backPos.x).toBeCloseTo((frontBindMotes[i]!.x - frontPos.x) * ROW_SCALE, 3);
      expect(backBindMotes[i]!.y - backPos.y).toBeCloseTo((frontBindMotes[i]!.y - frontPos.y) * ROW_SCALE, 3);
      expect(backBindMotes[i]!.vx).toBeCloseTo(frontBindMotes[i]!.vx * ROW_SCALE, 3);
      expect(backBindMotes[i]!.vy).toBeCloseTo(frontBindMotes[i]!.vy * ROW_SCALE, 3);
      expect(backBindMotes[i]!.ay).toBeCloseTo(frontBindMotes[i]!.ay * ROW_SCALE, 3);
      expect(backBindMotes[i]!.size).toBeCloseTo(frontBindMotes[i]!.size * ROW_SCALE, 3);
    }
    const backCodex = captureActiveParticles(runBindOk, backPos, 'codex_shard');
    const frontCodex = captureActiveParticles(runBindOk, frontPos, 'codex_shard');
    expect(backCodex).toHaveLength(14);
    for (let i = 0; i < backCodex.length; i += 1) {
      expect(backCodex[i]!.startX - backPos.x).toBeCloseTo((frontCodex[i]!.startX - frontPos.x) * ROW_SCALE, 3);
      expect(backCodex[i]!.startY - backPos.y).toBeCloseTo((frontCodex[i]!.startY - frontPos.y) * ROW_SCALE, 3);
      expect(backCodex[i]!.size).toBeCloseTo(frontCodex[i]!.size * ROW_SCALE, 3);
    }

    // 4. triggerBindFailRage
    const runBindFail = (dir: BattleVfxDirector, pos: Point2D): void => {
      dir.trigger(makeEvent({ id: 'aud5_bind_fail', kind: 'bind_fail_rage', targetId: 'u1', value: 35 }), {
        targetPos: pos,
      });
    };
    const backFail = captureActiveParticles(runBindFail, backPos, 'shard');
    const frontFail = captureActiveParticles(runBindFail, frontPos, 'shard');
    expect(backFail).toHaveLength(8);
    for (let i = 0; i < backFail.length; i += 1) {
      expect(backFail[i]!.x - backPos.x).toBeCloseTo((frontFail[i]!.x - frontPos.x) * ROW_SCALE, 3);
      expect(backFail[i]!.y - backPos.y).toBeCloseTo((frontFail[i]!.y - frontPos.y) * ROW_SCALE, 3);
      expect(backFail[i]!.vx).toBeCloseTo(frontFail[i]!.vx * ROW_SCALE, 3);
      expect(backFail[i]!.vy).toBeCloseTo(frontFail[i]!.vy * ROW_SCALE, 3);
      expect(backFail[i]!.ay).toBeCloseTo(frontFail[i]!.ay * ROW_SCALE, 3);
      expect(backFail[i]!.size).toBeCloseTo(frontFail[i]!.size * ROW_SCALE, 3);
    }

    // 5. triggerEmberRecoil ay parity
    const runEmber = (dir: BattleVfxDirector, pos: Point2D): void => {
      dir.trigger(
        makeEvent({ id: 'aud5_ember', kind: 'ember_recoil', targetId: 'u1', value: 4, label: '燃血 -4' }),
        { targetPos: pos },
      );
    };
    const backEmber = captureActiveParticles(runEmber, BATTLE_STAGE_SLOTS.allyBackSlots[1], 'shard');
    const frontEmber = captureActiveParticles(runEmber, BATTLE_STAGE_SLOTS.allyFront, 'shard');
    expect(backEmber).toHaveLength(8);
    for (let i = 0; i < backEmber.length; i += 1) {
      expect(backEmber[i]!.ay).toBeCloseTo(frontEmber[i]!.ay * ROW_SCALE, 3);
    }
  });
});

describe('R22 Track A — [R74-11a][P2]: Malformed/null/non-string event.label guards across all event kinds', () => {
  it('guards boss_intro and every event.label consumer against null, undefined, number, object, and boolean without throwing', () => {
    const badLabels: readonly unknown[] = [null, undefined, 12345, { bad: true }, true, '   '];
    const kinds: ReadonlyArray<BattleEventView['kind']> = [
      'boss_intro',
      'weakness_add',
      'corrode_tick',
      'echo_discharge',
      'ember_recoil',
      'hit',
    ];

    for (const badLabel of badLabels) {
      for (const kind of kinds) {
        for (const calloutClarity of [false, true] as const) {
          const dir = new BattleVfxDirector({ calloutClarity, maxParticles: 0 });
          const malformedEvent: BattleEventView = {
            ...makeEvent({
              id: `r74_${kind}_${String(badLabel)}_${String(calloutClarity)}`,
              kind,
              value: null,
            }),
            label: badLabel as unknown as string,
          };

          expect(
            () =>
              dir.trigger(malformedEvent, {
                sourcePos: BATTLE_STAGE_SLOTS.allyFront,
                targetPos: BATTLE_STAGE_SLOTS.foeFront,
              }),
            `${kind} clarity=${String(calloutClarity)} label=${String(badLabel)} must not throw`,
          ).not.toThrow();

          if (kind === 'boss_intro') {
            const intro = getInternals(dir).stageEffects.find((fx) => fx.kind === 'boss_intro');
            expect(intro?.label, 'boss_intro falls back to 镇庭首领').toBe('镇庭首领');
          } else {
            const callouts = getInternals(dir).callouts;
            expect(callouts.length, `${kind}: emits valid fallback callout`).toBeGreaterThan(0);
            expect(typeof callouts[0]!.text).toBe('string');
            expect(callouts[0]!.text.trim().length).toBeGreaterThan(0);
          }

          dir.update(0.05);
          const rec = createRecorder();
          dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'all');
          assertCleanRecorder(rec, `R74-11a ${kind} label=${String(badLabel)}`);
        }
      }
    }
  });
});

describe('R22 Track A — Calm Neutral Plain-Hit Readability Micro-Check', () => {
  it('raises reducedStimulus plain-hit follow-through contact mark lineWidth to 1.8*(1-t*0.45) with 0 extra strokes, <=0.72x untyped alpha parity, <=0.36 raw alpha, and 0 curves on metal', () => {
    const elements: ReadonlyArray<ElementId | undefined> = [
      undefined,
      'fire',
      'water',
      'wood',
      'metal',
      'earth',
    ];

    for (const element of elements) {
      const normDir = new BattleVfxDirector({ maxParticles: 0 });
      const rsDir = new BattleVfxDirector({ reducedStimulus: true, maxParticles: 0 });
      const ev = makeEvent({
        id: `r22_calm_lw_${element ?? 'untyped'}`,
        kind: 'hit',
        value: 18,
        effectiveness: 'neutral',
      });
      const ctx: VfxTriggerContext = {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        ...(element !== undefined ? { element, skillTier: 'light' as const } : {}),
      };

      normDir.trigger(ev, ctx);
      rsDir.trigger(ev, ctx);

      const normInt = getInternals(normDir);
      const rsInt = getInternals(rsDir);
      normInt.stageEffects = normInt.stageEffects.filter((fx) => fx.kind === 'strike_arc');
      rsInt.stageEffects = rsInt.stageEffects.filter((fx) => fx.kind === 'strike_arc');

      const normStrike = normInt.stageEffects[0]!;
      const rsStrike = rsInt.stageEffects[0]!;
      normStrike.ageMs = 25;
      rsStrike.ageMs = 25;

      const normRec = createRecorder();
      const rsRec = createRecorder();
      normDir.draw(normRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      rsDir.draw(rsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(normRec, `norm ${element ?? 'untyped'}`);
      assertCleanRecorder(rsRec, `rs ${element ?? 'untyped'}`);

      const t = 25 / rsStrike.durationMs;
      const expectedRsLw = Math.max(1.1, 1.8 * (1 - t * 0.45));
      const rsMark = rsRec.strokes.at(-1)!;
      const normMark = normRec.strokes.at(-1)!;
      const expectedColor = element !== undefined ? ELEMENT_COLORS[element] : PALETTE.textPrimary;

      expect(matchesHexRgb(rsMark.style, expectedColor)).toBe(true);
      expect(rsMark.lineWidth, `${element ?? 'untyped'}: calm contact mark lineWidth raised to ~1.73px`).toBeCloseTo(
        expectedRsLw,
        4,
      );
      expect(rsMark.lineWidth, `${element ?? 'untyped'}: calm lineWidth remains strictly <= full`).toBeLessThan(
        normMark.lineWidth,
      );
      expect(rsMark.effectiveAlpha, `${element ?? 'untyped'}: calm alpha stays <= 0.36`).toBeLessThanOrEqual(
        0.36 + 1e-4,
      );
      expect(isWarmIvoryOrWhite(rsMark.style)).toBe(false);

      if (element === undefined) {
        expect(rsRec.strokes.length, 'untyped stroke count parity preserved').toBe(normRec.strokes.length);
        for (let i = 0; i < normRec.strokes.length; i += 1) {
          expect(rsRec.strokes[i]!.effectiveAlpha).toBeLessThanOrEqual(
            normRec.strokes[i]!.effectiveAlpha * 0.72 + 1e-4,
          );
        }
      } else if (element === 'metal') {
        expect(rsRec.beziers()).toBe(0);
        expect(rsRec.quadratics()).toBe(0);
      }
    }
  });
});
