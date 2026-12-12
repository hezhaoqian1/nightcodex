import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { BattleVfxDirector } from '../src/render/vfx';
import { WARM_IVORY_GLOW } from '../src/render/vfxElements';
import type { BattleEventView } from '../src/ui/viewModel';

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  auxX: number;
  auxY: number;
  targetId: string | null;
  isCrit?: boolean;
  suppressCoreFlare?: boolean;
}

interface InternalParticleSlot {
  active: boolean;
  kind: string;
  ageMs: number;
  x: number;
  y: number;
  color: string;
  accentColor: string;
  alpha: number;
  suppressCoreFlare: boolean;
  isLevelUpMote: boolean;
}

interface InternalCallout {
  text: string;
  baseText: string;
  ageMs: number;
  targetId: string | null;
}

interface InternalPendingBindClear {
  delayRemainingMs: number;
  targetId: string | null;
}

interface InternalUnitMotion {
  unitId: string;
  kind: string;
  ageMs: number;
  delayMs: number;
  durationMs: number;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  particles: InternalParticleSlot[];
  activeParticleCount: number;
  callouts: InternalCallout[];
  pendingBindClearTimers: InternalPendingBindClear[];
  unitMotions: InternalUnitMotion[];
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
    value: 28,
    effectiveness: 'neutral',
    label: '',
    ...overrides,
  };
}

interface RecordedPaint {
  readonly op: 'stroke' | 'fill' | 'fillRect' | 'strokeRect' | 'fillText';
  readonly style: string;
  readonly effectiveAlpha: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly text?: string;
}

interface RecordedArc {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
}

interface TestRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly arcs: RecordedArc[];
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

function isPureWhiteRgb(style: string): boolean {
  const rgb = parseRgb(style);
  return rgb !== null && rgb[0] === 255 && rgb[1] === 255 && rgb[2] === 255;
}

function isWarmIvoryOrWhite(style: string): boolean {
  return matchesHexRgb(style, WARM_IVORY_GLOW) || isPureWhiteRgb(style);
}

function createRecorder(): TestRecorder {
  const paints: RecordedPaint[] = [];
  const arcs: RecordedArc[] = [];
  const nonFiniteCalls: string[] = [];
  const shadowBlurViolations: number[] = [];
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
      const center = toWorld(x, y);
      arcs.push({ cx: center.x, cy: center.y, r });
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
      recordPoint(cp1x, cp1y);
      recordPoint(cp2x, cp2y);
      recordPoint(x, y);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      recordPoint(cpx, cpy);
      recordPoint(x, y);
    },
    stroke(): void {
      const halfLw = state.lineWidth * 0.5;
      paints.push({
        op: 'stroke',
        style: state.strokeStyle,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
        minX: pathMinX - halfLw,
        maxX: pathMaxX + halfLw,
        minY: pathMinY - halfLw,
        maxY: pathMaxY + halfLw,
      });
    },
    fill(): void {
      paints.push({
        op: 'fill',
        style: state.fillStyle,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
        minX: pathMinX,
        maxX: pathMaxX,
        minY: pathMinY,
        maxY: pathMaxY,
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y + h);
      paints.push({
        op: 'fillRect',
        style: state.fillStyle,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
        minX: Math.min(p0.x, p1.x),
        maxX: Math.max(p0.x, p1.x),
        minY: Math.min(p0.y, p1.y),
        maxY: Math.max(p0.y, p1.y),
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y + h);
      paints.push({
        op: 'strokeRect',
        style: state.strokeStyle,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.strokeStyle),
        minX: Math.min(p0.x, p1.x),
        maxX: Math.max(p0.x, p1.x),
        minY: Math.min(p0.y, p1.y),
        maxY: Math.max(p0.y, p1.y),
      });
    },
    fillText(text: string, x: number, y: number): void {
      checkFinite('fillText', [x, y]);
      const p = toWorld(x, y);
      paints.push({
        op: 'fillText',
        style: state.fillStyle,
        effectiveAlpha: state.globalAlpha * parseColorAlpha(state.fillStyle),
        minX: p.x,
        maxX: p.x,
        minY: p.y,
        maxY: p.y,
        text,
      });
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
    arcs,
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
    expect(isPureWhiteRgb(p.style), `${label}: zero pure white`).toBe(false);
  }
}

describe('R23 Track A — AUD-F1 [P1]: Retroactive <3Hz flare-suppression allowlists & zero #FFF6DF verification', () => {
  it('Path A: recordExternalFlash(0) retroactively suppresses queued crit (strike_arc isCrit) and shield_break (frost_ring) at 200ms with 0 #FFF6DF paints while preserving 400ms unsuppressed', () => {
    // 1. Queued crit at 200ms -> recordExternalFlash(0) suppresses core flare & strips #FFF6DF
    const critDir = new BattleVfxDirector({ maxParticles: 80 });
    const critInt = getInternals(critDir);
    critDir.trigger(
      makeEvent({ id: 'audf1_ext_crit_200', kind: 'crit', targetId: 'foe_1', value: 92 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 200,
      },
    );
    expect(critInt.stageEffects.find((fx) => fx.kind === 'strike_arc' && fx.isCrit)?.suppressCoreFlare).toBe(
      false,
    );

    critDir.recordExternalFlash(0);

    const critArc = critInt.stageEffects.find((fx) => fx.kind === 'strike_arc' && fx.isCrit);
    expect(critArc?.suppressCoreFlare, 'crit strike_arc at 200ms must suppress core flare').toBe(true);
    expect(
      critInt.stageEffects.filter((fx) => fx.kind === 'impact_flash'),
      'crit impact_flash at 200ms pruned by recordExternalFlash(0)',
    ).toHaveLength(0);

    critDir.update(0.21);
    const critRec = createRecorder();
    critDir.draw(critRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(critRec, 'AUD-F1 Path A crit@200ms');
    expect(critRec.paints.length).toBeGreaterThan(0);
    expect(
      critRec.paints.filter((p) => isWarmIvoryOrWhite(p.style)),
      'suppressed crit at t=210ms must emit 0 #FFF6DF paints',
    ).toEqual([]);

    // 2. Queued shield_break at 200ms -> recordExternalFlash(0) suppresses frost_ring & strips #FFF6DF
    const breakDir = new BattleVfxDirector({ maxParticles: 80 });
    const breakInt = getInternals(breakDir);
    breakDir.trigger(
      makeEvent({ id: 'audf1_ext_break_200', kind: 'shield_break', targetId: 'foe_1', value: null }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 200,
      },
    );
    expect(breakInt.stageEffects.find((fx) => fx.kind === 'frost_ring')?.suppressCoreFlare).toBe(false);

    breakDir.recordExternalFlash(0);

    const breakRing = breakInt.stageEffects.find((fx) => fx.kind === 'frost_ring');
    expect(breakRing?.suppressCoreFlare, 'shield_break frost_ring at 200ms must suppress core flare').toBe(
      true,
    );
    expect(breakInt.stageEffects.filter((fx) => fx.kind === 'impact_flash')).toHaveLength(0);

    breakDir.update(0.21);
    const breakRec = createRecorder();
    breakDir.draw(breakRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(breakRec, 'AUD-F1 Path A shield_break@200ms');
    expect(breakRec.paints.length).toBeGreaterThan(0);
    expect(
      breakRec.paints.filter((p) => isWarmIvoryOrWhite(p.style)),
      'suppressed shield_break at t=210ms must emit 0 #FFF6DF paints',
    ).toEqual([]);

    // 3. Outside refractory window (delayMs = 400 >= 334): crit & shield_break remain unsuppressed
    const crit400 = new BattleVfxDirector({ maxParticles: 80 });
    crit400.trigger(
      makeEvent({ id: 'audf1_ext_crit_400', kind: 'crit', targetId: 'foe_1', value: 92 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 400,
      },
    );
    crit400.recordExternalFlash(0);
    expect(
      getInternals(crit400).stageEffects.find((fx) => fx.kind === 'strike_arc' && fx.isCrit)
        ?.suppressCoreFlare,
      'crit at 400ms (>=334ms) remains unsuppressed',
    ).toBe(false);
    crit400.update(0.41);
    const crit400Rec = createRecorder();
    crit400.draw(crit400Rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(crit400Rec, 'AUD-F1 Path A crit@400ms');
    expect(
      crit400Rec.paints.filter((p) => matchesHexRgb(p.style, WARM_IVORY_GLOW)).length,
      'unsuppressed crit at 400ms still renders #FFF6DF core flare',
    ).toBeGreaterThan(0);

    const break400 = new BattleVfxDirector({ maxParticles: 80 });
    break400.trigger(
      makeEvent({ id: 'audf1_ext_break_400', kind: 'shield_break', targetId: 'foe_1', value: null }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 400,
      },
    );
    break400.recordExternalFlash(0);
    expect(
      getInternals(break400).stageEffects.find((fx) => fx.kind === 'frost_ring')?.suppressCoreFlare,
      'shield_break at 400ms (>=334ms) remains unsuppressed',
    ).toBe(false);
    break400.update(0.41);
    const break400Rec = createRecorder();
    break400.draw(break400Rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(break400Rec, 'AUD-F1 Path A shield_break@400ms');
    expect(
      break400Rec.paints.filter((p) => matchesHexRgb(p.style, WARM_IVORY_GLOW)).length,
      'unsuppressed shield_break at 400ms still renders #FFF6DF core flare',
    ).toBeGreaterThan(0);

    // 4. Queued level_up & bind_success at 200ms -> recordExternalFlash(0) suppresses with 0 #FFF6DF, while 400ms stays unsuppressed
    const lv200 = new BattleVfxDirector({ maxParticles: 80 });
    lv200.triggerLevelUp(3, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 200);
    lv200.recordExternalFlash(0);
    expect(getInternals(lv200).stageEffects.find((fx) => fx.kind === 'level_up')?.suppressCoreFlare).toBe(
      true,
    );
    lv200.update(0.45); // crosses 200ms onset into active ring-1 chevron window
    const lv200Rec = createRecorder();
    lv200.draw(lv200Rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(lv200Rec, 'AUD-F1 Path A level_up@200ms');
    expect(lv200Rec.paints.length).toBeGreaterThan(0);
    expect(lv200Rec.paints.filter((p) => isWarmIvoryOrWhite(p.style))).toEqual([]);

    const bs200 = new BattleVfxDirector({ maxParticles: 80 });
    bs200.trigger(
      makeEvent({ id: 'audf1_ext_bs_200', kind: 'bind_success', targetId: 'foe_1', value: 88 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 200 },
    );
    bs200.recordExternalFlash(0);
    expect(
      getInternals(bs200).stageEffects.find((fx) => fx.kind === 'bind_success')?.suppressCoreFlare,
    ).toBe(true);
    bs200.update(0.24);
    const bs200Rec = createRecorder();
    bs200.draw(bs200Rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(bs200Rec, 'AUD-F1 Path A bind_success@200ms');
    expect(bs200Rec.paints.length).toBeGreaterThan(0);
    expect(bs200Rec.paints.filter((p) => isWarmIvoryOrWhite(p.style))).toEqual([]);

    // Positive controls at 400ms (>=334ms outside refractory) remain unsuppressed
    const lv400 = new BattleVfxDirector({ maxParticles: 80 });
    lv400.triggerLevelUp(3, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 400);
    lv400.recordExternalFlash(0);
    expect(getInternals(lv400).stageEffects.find((fx) => fx.kind === 'level_up')?.suppressCoreFlare).toBe(
      false,
    );

    const bs400 = new BattleVfxDirector({ maxParticles: 80 });
    bs400.trigger(
      makeEvent({ id: 'audf1_ext_bs_400', kind: 'bind_success', targetId: 'foe_1', value: 88 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 400 },
    );
    bs400.recordExternalFlash(0);
    expect(
      getInternals(bs400).stageEffects.find((fx) => fx.kind === 'bind_success')?.suppressCoreFlare,
    ).toBe(false);
  });

  it('Path B: impact_flash pull-forward suppresses left-behind crit (strike_arc), shield_break (frost_ring), level_up, and bind_success with 0 #FFF6DF paints', () => {
    // 1. Crit at 70ms pulled forward to 0ms by incoming hit at 0ms
    const critDir = new BattleVfxDirector({ maxParticles: 80 });
    const critInt = getInternals(critDir);
    critDir.trigger(
      makeEvent({ id: 'audf1_pf_crit_70', kind: 'crit', targetId: 'foe_1', value: 88 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 70,
      },
    );
    critDir.trigger(
      makeEvent({ id: 'audf1_pf_hit_0', kind: 'hit', targetId: 'foe_1', value: 24 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 0,
      },
    );
    const supersededCrit = critInt.stageEffects.find(
      (fx) => fx.kind === 'strike_arc' && fx.isCrit === true && fx.ageMs === -70,
    );
    expect(supersededCrit?.suppressCoreFlare, 'left-behind crit strike_arc at -70ms suppressed').toBe(
      true,
    );
    // Isolate left-behind -70ms crit effect & particles and draw after crossing 70ms onset
    critInt.stageEffects = critInt.stageEffects.filter((fx) => fx.ageMs === -70);
    for (const p of critInt.particles) {
      if (p.active && p.ageMs !== -70) {
        p.active = false;
        critInt.activeParticleCount = Math.max(0, critInt.activeParticleCount - 1);
      }
    }
    // Advance past Beat-0 45ms hitstop + 70ms synced delay (115ms) so suppressed left-behind crit draws
    critDir.update(0.14);
    const critRec = createRecorder();
    critDir.draw(critRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(critRec, 'AUD-F1 Path B crit pull-forward');
    expect(critRec.paints.length).toBeGreaterThan(0);
    expect(critRec.paints.filter((p) => isWarmIvoryOrWhite(p.style))).toEqual([]);

    // 2. shield_break (frost_ring) at 70ms pulled forward to 0ms by incoming crit at 0ms
    const breakDir = new BattleVfxDirector({ maxParticles: 80 });
    const breakInt = getInternals(breakDir);
    breakDir.trigger(
      makeEvent({ id: 'audf1_pf_break_70', kind: 'shield_break', targetId: 'foe_1', value: null }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 70,
      },
    );
    breakDir.trigger(
      makeEvent({ id: 'audf1_pf_crit_0', kind: 'crit', targetId: 'foe_1', value: 76 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 0,
      },
    );
    const supersededBreak = breakInt.stageEffects.find(
      (fx) => fx.kind === 'frost_ring' && fx.ageMs === -70,
    );
    expect(supersededBreak?.suppressCoreFlare, 'left-behind shield_break frost_ring at -70ms suppressed').toBe(
      true,
    );
    breakInt.stageEffects = breakInt.stageEffects.filter((fx) => fx.ageMs === -70);
    for (const p of breakInt.particles) {
      if (p.active && p.ageMs !== -70) {
        p.active = false;
        breakInt.activeParticleCount = Math.max(0, breakInt.activeParticleCount - 1);
      }
    }
    // Advance past Beat-0 75ms crit hitstop + 70ms synced delay (145ms) so suppressed left-behind shield_break draws
    breakDir.update(0.17);
    const breakRec = createRecorder();
    breakDir.draw(breakRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(breakRec, 'AUD-F1 Path B shield_break pull-forward');
    expect(breakRec.paints.length).toBeGreaterThan(0);
    expect(breakRec.paints.filter((p) => isWarmIvoryOrWhite(p.style))).toEqual([]);

    // 3. level_up paired on beat 70ms with hit's impact_flash -> incoming 0ms crit pulls impact_flash to 0ms
    //    and MUST retroactively suppress level_up & its #FFF6DF ascension motes at -70ms!
    const lvDir = new BattleVfxDirector({ maxParticles: 80 });
    const lvInt = getInternals(lvDir);
    lvDir.trigger(
      makeEvent({ id: 'audf1_pf_lv_hit_70', kind: 'hit', targetId: 'foe_1', value: 30 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 70,
      },
    );
    lvDir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 70);
    expect(
      lvInt.stageEffects.find((fx) => fx.kind === 'level_up')?.suppressCoreFlare,
      'same-beat level_up starts unsuppressed',
    ).toBe(false);

    lvDir.trigger(
      makeEvent({ id: 'audf1_pf_lv_crit_0', kind: 'crit', targetId: 'foe_1', value: 84 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 0,
      },
    );

    const pulledLvFlash = lvInt.stageEffects.find(
      (fx) => fx.kind === 'impact_flash' && fx.targetId === 'foe_1',
    );
    expect(pulledLvFlash?.ageMs, 'impact_flash pulled forward from -70ms to 0ms').toBe(0);
    const supersededLv = lvInt.stageEffects.find((fx) => fx.kind === 'level_up');
    expect(
      supersededLv?.suppressCoreFlare,
      'superseded level_up at -70ms must set suppressCoreFlare=true when paired impact_flash pulls forward',
    ).toBe(true);
    const lvMotes = lvInt.particles.filter((p) => p.active && p.isLevelUpMote && p.ageMs === -70);
    expect(lvMotes.length).toBeGreaterThan(0);
    for (const m of lvMotes) {
      expect(m.suppressCoreFlare, 'superseded level_up mote suppresses core flare').toBe(true);
      expect(m.color).not.toBe(WARM_IVORY_GLOW);
      expect(m.alpha).toBeLessThanOrEqual(0.65);
    }
    // Isolate superseded -70ms level_up + motes and sample across ring-1 chevron window (t ~ 0.25 -> 290ms after onset)
    lvInt.stageEffects = lvInt.stageEffects.filter((fx) => fx.kind === 'level_up');
    for (const p of lvInt.particles) {
      if (p.active && !(p.isLevelUpMote && p.ageMs === -70)) {
        p.active = false;
        lvInt.activeParticleCount = Math.max(0, lvInt.activeParticleCount - 1);
      }
    }
    lvDir.update(0.32);
    const lvRec = createRecorder();
    lvDir.draw(lvRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(lvRec, 'AUD-F1 Path B level_up pull-forward');
    expect(lvRec.paints.length).toBeGreaterThan(0);
    expect(
      lvRec.paints.filter((p) => isWarmIvoryOrWhite(p.style)),
      'superseded level_up must emit 0 #FFF6DF paints',
    ).toEqual([]);

    // 4. bind_success paired on beat 70ms with hit's impact_flash -> incoming 0ms crit pulls impact_flash to 0ms
    //    and MUST retroactively suppress bind_success & its particles at -70ms (even on a different target slot)!
    const bindDir = new BattleVfxDirector({ maxParticles: 80 });
    const bindInt = getInternals(bindDir);
    bindDir.trigger(
      makeEvent({ id: 'audf1_pf_bind_hit_70', kind: 'hit', targetId: 'foe_1', value: 30 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 70,
      },
    );
    bindDir.trigger(
      makeEvent({ id: 'audf1_pf_bind_70', kind: 'bind_success', targetId: 'foe_2', value: 90 }),
      {
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        codexButtonPos: { x: 1060, y: 24 },
        delayMs: 70,
      },
    );
    expect(
      bindInt.stageEffects.find((fx) => fx.kind === 'bind_success')?.suppressCoreFlare,
      'same-beat bind_success starts unsuppressed',
    ).toBe(false);

    bindDir.trigger(
      makeEvent({ id: 'audf1_pf_bind_crit_0', kind: 'crit', targetId: 'foe_1', value: 84 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 0,
      },
    );

    const pulledBindFlash = bindInt.stageEffects.find(
      (fx) => fx.kind === 'impact_flash' && fx.targetId === 'foe_1',
    );
    expect(pulledBindFlash?.ageMs, 'impact_flash pulled forward from -70ms to 0ms').toBe(0);
    const supersededBind = bindInt.stageEffects.find((fx) => fx.kind === 'bind_success');
    expect(
      supersededBind?.suppressCoreFlare,
      'superseded bind_success at -70ms must set suppressCoreFlare=true when paired impact_flash pulls forward',
    ).toBe(true);
    const bindParticles = bindInt.particles.filter(
      (p) => p.active && p.ageMs === -70 && (p.kind === 'diamond' || p.kind === 'codex_shard'),
    );
    expect(bindParticles.length).toBeGreaterThan(0);
    for (const bp of bindParticles) {
      expect(bp.suppressCoreFlare, 'superseded bind_success particle suppresses core flare').toBe(
        true,
      );
      expect(bp.alpha).toBeLessThanOrEqual(0.65);
    }
    bindInt.stageEffects = bindInt.stageEffects.filter((fx) => fx.kind === 'bind_success');
    for (const p of bindInt.particles) {
      if (p.active && p.ageMs !== -70) {
        p.active = false;
        bindInt.activeParticleCount = Math.max(0, bindInt.activeParticleCount - 1);
      }
    }
    bindDir.update(0.11);
    const bindRec = createRecorder();
    bindDir.draw(bindRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(bindRec, 'AUD-F1 Path B bind_success pull-forward');
    expect(bindRec.paints.length).toBeGreaterThan(0);
    expect(
      bindRec.paints.filter((p) => isWarmIvoryOrWhite(p.style)),
      'superseded bind_success must emit 0 #FFF6DF paints',
    ).toEqual([]);

    // 5. Unpaired level_up at 200ms (no impact_flash at 200ms) STILL blocks conflicting 0ms crit flash
    const unpairedDir = new BattleVfxDirector({ maxParticles: 80 });
    unpairedDir.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront, '气血+4', 200);
    unpairedDir.trigger(
      makeEvent({ id: 'audf1_unpaired_crit_0', kind: 'crit', targetId: 'foe_1', value: 80 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 0,
      },
    );
    const unpairedInt = getInternals(unpairedDir);
    expect(
      unpairedInt.stageEffects.find((fx) => fx.kind === 'level_up')?.suppressCoreFlare,
      'unpaired level_up at 200ms stays unsuppressed',
    ).toBe(false);
    expect(
      unpairedInt.stageEffects.find((fx) => fx.kind === 'strike_arc' && fx.isCrit)
        ?.suppressCoreFlare,
      'conflicting 0ms crit against unpaired 200ms level_up must suppress core flare',
    ).toBe(true);

    // 6. [REV-A1] Boundary <=30ms pull-forward (hit@30 + level_up@60 -> crit@0):
    //    60ms gap would strobe at 16.7Hz unless short pull-forwards ALSO suppress left-behind paired level_up & motes!
    const boundaryDir = new BattleVfxDirector({ maxParticles: 80 });
    const boundaryInt = getInternals(boundaryDir);
    boundaryDir.trigger(
      makeEvent({ id: 'reva1_hit_30', kind: 'hit', targetId: 'foe_1', value: 24 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 30 },
    );
    boundaryDir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '气血+4', 60);
    expect(boundaryInt.stageEffects.find((fx) => fx.kind === 'level_up')?.suppressCoreFlare).toBe(false);
    boundaryDir.trigger(
      makeEvent({ id: 'reva1_crit_0', kind: 'crit', targetId: 'foe_1', value: 72 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    expect(boundaryInt.stageEffects.find((fx) => fx.kind === 'impact_flash')?.ageMs).toBe(0);
    expect(
      boundaryInt.stageEffects.find((fx) => fx.kind === 'level_up')?.suppressCoreFlare,
      'REV-A1 boundary 30ms pull-forward must suppress level_up@60ms (60ms gap > 30ms)',
    ).toBe(true);
    const boundaryMotes = boundaryInt.particles.filter(
      (p) => p.active && p.isLevelUpMote && p.ageMs === -60,
    );
    expect(boundaryMotes.length).toBeGreaterThan(0);
    for (const m of boundaryMotes) {
      expect(m.suppressCoreFlare).toBe(true);
      expect(m.color).not.toBe(WARM_IVORY_GLOW);
      expect(m.alpha).toBeLessThanOrEqual(0.65);
    }

    // 7. [REV-A1] Chained <=30ms pull-forwards from exact same beat (hit@70 + level_up@70 -> crit@50 -> crit@30):
    //    Step 1 (-70 -> -50, delta 20 <= 30) stays same-beat; Step 2 (-50 -> -30, total 40ms gap) MUST suppress level_up@70!
    const chainDir = new BattleVfxDirector({ maxParticles: 80 });
    const chainInt = getInternals(chainDir);
    chainDir.trigger(
      makeEvent({ id: 'reva1_ch_hit_70', kind: 'hit', targetId: 'foe_1', value: 24 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 70 },
    );
    chainDir.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront, '气血+4', 70);
    chainDir.trigger(
      makeEvent({ id: 'reva1_ch_crit_50', kind: 'crit', targetId: 'foe_1', value: 66 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 50 },
    );
    expect(chainInt.stageEffects.find((fx) => fx.kind === 'impact_flash')?.ageMs).toBe(-50);
    expect(
      chainInt.stageEffects.find((fx) => fx.kind === 'level_up')?.suppressCoreFlare,
      'within <=30ms same-beat window after first 20ms pull',
    ).toBe(false);
    chainDir.trigger(
      makeEvent({ id: 'reva1_ch_crit_30', kind: 'crit', targetId: 'foe_1', value: 78 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 30 },
    );
    expect(chainInt.stageEffects.find((fx) => fx.kind === 'impact_flash')?.ageMs).toBe(-30);
    expect(
      chainInt.stageEffects.find((fx) => fx.kind === 'level_up')?.suppressCoreFlare,
      'REV-A1 chained <=30ms pull-forward leaving 40ms gap must suppress level_up@70ms',
    ).toBe(true);
    const chainMotes = chainInt.particles.filter(
      (p) => p.active && p.isLevelUpMote && p.ageMs === -70,
    );
    expect(chainMotes.length).toBeGreaterThan(0);
    for (const m of chainMotes) {
      expect(m.suppressCoreFlare).toBe(true);
      expect(m.color).not.toBe(WARM_IVORY_GLOW);
    }
  });
});

describe('R23 Track A — AUD-F2 [P1]: Live setReducedMotion(true) re-timing of queued bind VFX', () => {
  it('re-times queued bind_success (440ms -> 160ms), pendingBindClearTimers, bind_dissolve motion, and callout so bind_attempt clears on beat and codex arrival ripple renders before 0.62s outro end', () => {
    const codexPos = { x: 1060, y: 24 };
    const dir = new BattleVfxDirector({ maxParticles: 80 });
    const internals = getInternals(dir);

    dir.trigger(
      makeEvent({ id: 'audf2_attempt', kind: 'bind_attempt', targetId: 'foe_1', value: 78 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 78 },
    );
    dir.trigger(
      makeEvent({ id: 'audf2_success', kind: 'bind_success', targetId: 'foe_1', value: 78 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, codexButtonPos: codexPos, delayMs: 440 },
    );

    // Advance 0.02s (20ms) into the staged pact outro before toggling reduced motion ON
    dir.update(0.02);
    expect(internals.stageEffects.find((fx) => fx.kind === 'bind_success')?.ageMs).toBeCloseTo(
      -420,
      4,
    );
    expect(internals.pendingBindClearTimers[0]?.delayRemainingMs).toBeCloseTo(420, 4);

    // Live toggle reduced motion ON mid-outro
    dir.setReducedMotion(true);

    const bindFx = internals.stageEffects.find((fx) => fx.kind === 'bind_success');
    expect(bindFx?.ageMs, 'bind_success ageMs clamped to -160ms').toBe(-160);
    expect(bindFx?.suppressCoreFlare, 'bind_success suppresses core flare').toBe(true);

    expect(
      internals.pendingBindClearTimers[0]?.delayRemainingMs,
      'pendingBindClearTimers[0] clamped to 160ms',
    ).toBe(160);

    const dissolve = internals.unitMotions.find(
      (m) => m.kind === 'bind_dissolve' && m.unitId === 'foe_1',
    );
    expect(dissolve, 'bind_dissolve motion present').toBeDefined();
    expect(
      dissolve!.delayMs - dissolve!.ageMs,
      'bind_dissolve remaining delay clamped to 160ms',
    ).toBeCloseTo(160, 4);

    const bindCallout = internals.callouts.find((c) => c.text === '结契成功 · 入谱');
    expect(bindCallout?.ageMs, '结契成功 · 入谱 callout clamped to -160ms').toBe(-160);

    // Before 160ms elapses (at +0.08s), bind_attempt is still active and foe has not started dissolving yet
    dir.update(0.08);
    expect(internals.stageEffects.some((fx) => fx.kind === 'bind_attempt')).toBe(true);
    expect(dir.getUnitTransform('foe_1').alpha).toBe(1);

    // Advance the remaining 0.08s (total +0.16s since toggle): bind_attempt clears right on beat with bind_success onset!
    dir.update(0.08);
    expect(
      internals.stageEffects.some((fx) => fx.kind === 'bind_attempt'),
      'bind_attempt cleared immediately on the 160ms beat',
    ).toBe(false);
    expect(
      internals.stageEffects.find((fx) => fx.kind === 'bind_success')?.ageMs,
      'bind_success reaches onset (ageMs=0) on the 160ms beat',
    ).toBeCloseTo(0, 4);
    expect(
      internals.callouts.find((c) => c.text === '结契成功 · 入谱')?.ageMs,
      '结契成功 · 入谱 callout becomes visible right on beat',
    ).toBeCloseTo(0, 4);

    // Advance to t = 0.44s (+0.26s after onset -> ageMs = 260ms, t = 260/430 = 0.605 >= 0.50):
    // foe dissolve is underway and codex arrival ripple draws at codexPos well before 0.62s outro end
    dir.update(0.26); // total t = 0.44s
    expect(dir.getUnitTransform('foe_1').alpha, 'foe_1 actively dissolving after 160ms onset').toBeLessThan(
      0.5,
    );
    const midRec = createRecorder();
    dir.draw(midRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(midRec, 'AUD-F2 codex arrival ripple @0.44s');
    const codexArcsMid = midRec.arcs.filter(
      (a) => Math.hypot(a.cx - codexPos.x, a.cy - codexPos.y) <= 1,
    );
    expect(
      codexArcsMid.length,
      'codex arrival triple-ring ripple draws at codexPos well before 0.62s outro end',
    ).toBe(3);

    dir.update(0.16); // total t = 0.60s (< 0.62s outro end; bind_success ageMs = 420 < 430)
    const lateRec = createRecorder();
    dir.draw(lateRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(lateRec, 'AUD-F2 codex arrival ripple @0.60s');
    const codexArcsLate = lateRec.arcs.filter(
      (a) => Math.hypot(a.cx - codexPos.x, a.cy - codexPos.y) <= 1,
    );
    expect(
      codexArcsLate.length,
      'codex arrival triple-ring ripple still draws cleanly at t=0.60s before 0.62s outro end',
    ).toBe(3);
    expect(
      lateRec.paints.filter((p) => isWarmIvoryOrWhite(p.style)),
      'reducedMotion bind_success emits 0 #FFF6DF paints',
    ).toEqual([]);
  });

  it('never inflates shorter remaining bind delays (<160ms) or already-active bind effects, and also re-times queued bind_fail_rage (440ms -> 160ms) + direct orphaned bind callouts', () => {
    // 1. Shorter remaining delay (80ms) must NEVER be inflated to 160ms
    const shortDir = new BattleVfxDirector({ maxParticles: 80 });
    const shortInt = getInternals(shortDir);
    shortDir.trigger(
      makeEvent({ id: 'audf2_short_attempt', kind: 'bind_attempt', targetId: 'foe_1', value: 70 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 70 },
    );
    shortDir.trigger(
      makeEvent({ id: 'audf2_short_success', kind: 'bind_success', targetId: 'foe_1', value: 70 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 80 },
    );
    shortDir.setReducedMotion(true);

    expect(shortInt.stageEffects.find((fx) => fx.kind === 'bind_success')?.ageMs).toBe(-80);
    expect(shortInt.pendingBindClearTimers[0]?.delayRemainingMs).toBe(80);
    const shortDissolve = shortInt.unitMotions.find((m) => m.kind === 'bind_dissolve')!;
    expect(shortDissolve.delayMs - shortDissolve.ageMs).toBe(80);
    expect(shortInt.callouts.find((c) => c.text === '结契成功 · 入谱')?.ageMs).toBe(-80);

    // 2. Already-active bind_success (delayMs = 0, ageMs = 25ms) stays untouched
    const activeDir = new BattleVfxDirector({ maxParticles: 80 });
    const activeInt = getInternals(activeDir);
    activeDir.trigger(
      makeEvent({ id: 'audf2_active_success', kind: 'bind_success', targetId: 'foe_1', value: 70 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    activeDir.update(0.025);
    activeDir.setReducedMotion(true);
    expect(activeInt.stageEffects.find((fx) => fx.kind === 'bind_success')?.ageMs).toBeCloseTo(
      25,
      4,
    );
    expect(activeInt.callouts.find((c) => c.text === '结契成功 · 入谱')?.ageMs).toBeCloseTo(25, 4);

    // 3. Queued bind_fail_rage at 440ms re-times to 160ms across stage effect, clear timer, paired rage_surge, and callout
    //    while leaving an unrelated ember_recoil rage_surge at 440ms on another unit untouched!
    const failDir = new BattleVfxDirector({ maxParticles: 80 });
    const failInt = getInternals(failDir);
    failDir.trigger(
      makeEvent({ id: 'audf2_fail_attempt', kind: 'bind_attempt', targetId: 'foe_1', value: 45 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 45 },
    );
    failDir.trigger(
      makeEvent({ id: 'audf2_fail_rage', kind: 'bind_fail_rage', targetId: 'foe_1', value: 45 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
    );
    failDir.trigger(
      makeEvent({ id: 'audf2_unrelated_ember', kind: 'ember_recoil', targetId: 'ally_1', value: 12 }),
      { targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 440 },
    );
    failDir.update(0.02);
    failDir.setReducedMotion(true);

    expect(failInt.stageEffects.find((fx) => fx.kind === 'bind_fail_rage')?.ageMs).toBe(-160);
    expect(failInt.pendingBindClearTimers[0]?.delayRemainingMs).toBe(160);
    const failSurge = failInt.unitMotions.find(
      (m) => m.kind === 'rage_surge' && m.unitId === 'foe_1',
    );
    expect(failSurge, 'bind_fail_rage rage_surge present').toBeDefined();
    expect(failSurge!.delayMs - failSurge!.ageMs).toBeCloseTo(160, 4);
    const emberSurge = failInt.unitMotions.find(
      (m) => m.kind === 'rage_surge' && m.unitId === 'ally_1',
    );
    expect(emberSurge, 'unrelated ember_recoil rage_surge present').toBeDefined();
    expect(
      emberSurge!.delayMs - emberSurge!.ageMs,
      'unrelated ember_recoil rage_surge is not spuriously clamped',
    ).toBeCloseTo(420, 4);
    expect(failInt.callouts.find((c) => c.text === '结契失败 · 激怒')?.ageMs).toBe(-160);

    // 4. Even if the bind_success stage effect was evicted, the orphaned queued '结契成功 · 入谱' callout still clamps to -160ms
    const orphanDir = new BattleVfxDirector({ maxParticles: 80 });
    const orphanInt = getInternals(orphanDir);
    orphanDir.trigger(
      makeEvent({ id: 'audf2_orphan_success', kind: 'bind_success', targetId: 'foe_1', value: 90 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
    );
    orphanInt.stageEffects.length = 0; // simulate stage-effect eviction
    orphanDir.setReducedMotion(true);
    expect(orphanInt.callouts.find((c) => c.text === '结契成功 · 入谱')?.ageMs).toBe(-160);

    // 5. [REV-A2] Unrelated same-beat damage callout on the same targetId MUST NOT be clamped when bind_success clamps
    const scopeDir = new BattleVfxDirector({ maxParticles: 80 });
    const scopeInt = getInternals(scopeDir);
    scopeDir.trigger(
      makeEvent({ id: 'reva2_dmg', kind: 'hit', targetId: 'foe_1', value: 27 }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
    );
    scopeDir.trigger(
      makeEvent({ id: 'reva2_bind', kind: 'bind_success', targetId: 'foe_1', value: 90 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
    );
    scopeDir.setReducedMotion(true);
    expect(scopeInt.callouts.find((c) => c.text === '结契成功 · 入谱')?.ageMs).toBe(-160);
    expect(
      scopeInt.callouts.find((c) => c.text === '27')?.ageMs,
      'REV-A2: same-beat damage callout is not spuriously clamped by bind re-timing',
    ).toBe(-440);
  });

  it('f80fc018 P2-2: never clamps unrelated same-beat miss ("闪避") callouts on the same targetId when bind_fail_rage or bind_success re-times under setReducedMotion(true)', () => {
    const failDir = new BattleVfxDirector({ maxParticles: 80 });
    const failInt = getInternals(failDir);
    failDir.trigger(
      makeEvent({ id: 'p22_miss_fail', kind: 'miss', targetId: 'foe_1', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 440,
      },
    );
    failDir.trigger(
      makeEvent({ id: 'p22_bind_fail', kind: 'bind_fail_rage', targetId: 'foe_1', value: 45 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
    );
    failDir.setReducedMotion(true);

    expect(failInt.callouts.find((c) => c.text === '结契失败 · 激怒')?.ageMs).toBe(-160);
    expect(
      failInt.callouts.find((c) => c.text === '闪避')?.ageMs,
      'f80fc018 P2-2: same-beat miss callout is not spuriously clamped by bind_fail_rage re-timing',
    ).toBe(-440);

    const successDir = new BattleVfxDirector({ maxParticles: 80 });
    const successInt = getInternals(successDir);
    successDir.trigger(
      makeEvent({ id: 'p22_miss_success', kind: 'miss', targetId: 'foe_1', value: 0 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 440,
      },
    );
    successDir.trigger(
      makeEvent({ id: 'p22_bind_success', kind: 'bind_success', targetId: 'foe_1', value: 90 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
    );
    successDir.setReducedMotion(true);

    expect(successInt.callouts.find((c) => c.text === '结契成功 · 入谱')?.ageMs).toBe(-160);
    expect(
      successInt.callouts.find((c) => c.text === '闪避')?.ageMs,
      'f80fc018 P2-2: same-beat miss callout is not spuriously clamped by bind_success re-timing',
    ).toBe(-440);
  });
});
