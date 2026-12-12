import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { classifySkillVfxProfile } from '../src/render/fxSkillCatalog';
import { ELEMENT_COLORS, PALETTE, hexToRgb, type ElementId } from '../src/render/palette';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import type { SkillDef } from '../src/sim/index';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface StrokeSegment {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

interface RecordedArc {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRadius: number;
  readonly startAngle: number;
  readonly endAngle: number;
}

interface PaintOpRecord {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly lineCap: string;
  readonly segments: readonly StrokeSegment[];
  readonly arcs: readonly RecordedArc[];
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
  fillStyle: string;
  strokeStyle: string;
  globalAlpha: number;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  shadowBlur: number;
  font: string;
}

interface TestRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: PaintOpRecord[];
  readonly fills: PaintOpRecord[];
  readonly strokes: PaintOpRecord[];
  readonly beziers: () => number;
  readonly quadratics: () => number;
  readonly nonFiniteCalls: string[];
  readonly shadowBlurViolations: number[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

interface InternalParticle {
  active: boolean;
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  color: string;
}

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  freezeDuringHitstop: boolean;
  x: number;
  y: number;
  sourceX: number;
  sourceY: number;
  auxX: number;
  auxY: number;
  color: string;
  secondaryColor: string;
  angle: number;
  scale: number;
  seedPhase: number;
  bindChancePct: number;
  targetId: string | null;
  label: string;
  isHeavy: boolean;
  suppressCoreFlare?: boolean;
  isBackRow?: boolean;
  element?: ElementId | null;
  skillTier?: 'light' | 'heavy' | 'ultimate';
}

interface DirectorInternals {
  hasRelicSynergyHudBounds: boolean;
  stageEffects: InternalStageEffect[];
  particles: InternalParticle[];
  activeParticleCount: number;
  hitFlashes: Array<{ unitId: string; ageMs: number; durationMs: number }>;
  pendingDroppedFlashClocksMs: number[];
  pendingDroppedGlobalFlashClocksMs: number[];
  lastShownImpactFlashClockMs: number;
  lastShownGlobalFlashClockMs: number;
  pushStageEffect: (effect: InternalStageEffect) => void;
}

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const BACK_ROW_SCALE = 0.74;

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind,
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_1',
    value: overrides.value !== undefined ? overrides.value : 20,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'neutral',
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

function parseColorAlpha(style: string): number {
  const m = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i.exec(style);
  return m?.[1] !== undefined ? Number(m[1]) : 1;
}

function matchesHexRgb(style: string, hex: string): boolean {
  const clean = style.trim().toLowerCase().replace(/\s+/g, '');
  if (clean === hex.trim().toLowerCase()) {
    return true;
  }
  const { r, g, b } = hexToRgb(hex);
  const m = /^rgba?\((\d+),(\d+),(\d+)/.exec(clean);
  return m !== null && Number(m[1]) === r && Number(m[2]) === g && Number(m[3]) === b;
}

function isForbiddenWhiteOrIvory(style: string): boolean {
  const low = style.trim().toLowerCase().replace(/\s+/g, '');
  if (low === '#fff' || low === '#ffffff' || low === 'white' || low === '#fff6df') {
    return true;
  }
  return matchesHexRgb(style, '#FFFFFF') || matchesHexRgb(style, '#FFF6DF');
}

function createRecorder(minimal = false): TestRecorder {
  let state: CanvasState = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    shadowBlur: 0,
    font: '12px sans-serif',
  };
  let mat: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const stack: Array<{ state: CanvasState; mat: AffineMatrix }> = [];

  const paints: PaintOpRecord[] = [];
  const fills: PaintOpRecord[] = [];
  const strokes: PaintOpRecord[] = [];
  const nonFiniteCalls: string[] = [];
  const shadowBlurViolations: number[] = [];

  let depth = 0;
  let minDepth = 0;
  let bezierCount = 0;
  let quadraticCount = 0;

  let curSegments: StrokeSegment[] = [];
  let curArcs: RecordedArc[] = [];
  let penX = 0;
  let penY = 0;
  let subStartX = 0;
  let subStartY = 0;
  let hasPen = false;

  const toWorld = (x: number, y: number): Point2D => ({
    x: mat.a * x + mat.c * y + mat.e,
    y: mat.b * x + mat.d * y + mat.f,
  });

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const pushPaint = (op: PaintOpRecord['op'], style: string): void => {
    const rec: PaintOpRecord = {
      op,
      style,
      effectiveAlpha: state.globalAlpha * parseColorAlpha(style),
      lineWidth: state.lineWidth,
      lineCap: state.lineCap,
      segments: curSegments.slice(),
      arcs: curArcs.slice(),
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
    get shadowBlur(): number {
      return state.shadowBlur;
    },
    set shadowBlur(v: number) {
      checkFinite('shadowBlur', [v]);
      state.shadowBlur = v;
      if (v > 0) {
        shadowBlurViolations.push(v);
      }
    },
    get font(): string {
      return state.font;
    },
    set font(v: string) {
      state.font = String(v);
    },
    textAlign: 'center',
    textBaseline: 'middle',
    miterLimit: 10,
    globalCompositeOperation: 'source-over',
    save(): void {
      depth += 1;
      stack.push({ state: { ...state }, mat: { ...mat } });
    },
    restore(): void {
      depth -= 1;
      if (depth < minDepth) {
        minDepth = depth;
      }
      const prev = stack.pop();
      if (prev !== undefined) {
        state = prev.state;
        mat = prev.mat;
      }
    },
    translate(tx: number, ty: number): void {
      checkFinite('translate', [tx, ty]);
      mat = {
        ...mat,
        e: mat.a * tx + mat.c * ty + mat.e,
        f: mat.b * tx + mat.d * ty + mat.f,
      };
    },
    scale(sx: number, sy: number): void {
      checkFinite('scale', [sx, sy]);
      mat = {
        ...mat,
        a: mat.a * sx,
        b: mat.b * sx,
        c: mat.c * sy,
        d: mat.d * sy,
      };
    },
    rotate(rad: number): void {
      checkFinite('rotate', [rad]);
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      mat = {
        a: mat.a * c + mat.c * s,
        b: mat.b * c + mat.d * s,
        c: mat.c * c - mat.a * s,
        d: mat.d * c - mat.b * s,
        e: mat.e,
        f: mat.f,
      };
    },
    beginPath(): void {
      curSegments = [];
      curArcs = [];
      hasPen = false;
    },
    closePath(): void {
      if (hasPen && (penX !== subStartX || penY !== subStartY)) {
        curSegments.push({ x0: penX, y0: penY, x1: subStartX, y1: subStartY });
        penX = subStartX;
        penY = subStartY;
      }
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      const p = toWorld(x, y);
      penX = p.x;
      penY = p.y;
      subStartX = p.x;
      subStartY = p.y;
      hasPen = true;
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      const p = toWorld(x, y);
      if (hasPen) {
        curSegments.push({ x0: penX, y0: penY, x1: p.x, y1: p.y });
      }
      penX = p.x;
      penY = p.y;
      hasPen = true;
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      checkFinite('arc', [x, y, r, startAngle, endAngle]);
      const p = toWorld(x, y);
      const scale = Math.hypot(mat.a, mat.b);
      curArcs.push({
        worldX: p.x,
        worldY: p.y,
        worldRadius: r * scale,
        startAngle,
        endAngle,
      });
      const endPt = toWorld(x + Math.cos(endAngle) * r, y + Math.sin(endAngle) * r);
      penX = endPt.x;
      penY = endPt.y;
      hasPen = true;
    },
    stroke(): void {
      pushPaint('stroke', state.strokeStyle);
    },
    fill(): void {
      pushPaint('fill', state.fillStyle);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      pushPaint('fillRect', state.fillStyle);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      pushPaint('strokeRect', state.strokeStyle);
    },
    fillText(): void {},
    strokeText(): void {},
    measureText(txt: string): { width: number } {
      return { width: txt.length * 10 };
    },
  };

  if (!minimal) {
    ctxObj.setLineDash = (): void => {};
    ctxObj.bezierCurveTo = (
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void => {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      bezierCount += 1;
      const p = toWorld(x, y);
      penX = p.x;
      penY = p.y;
      hasPen = true;
    };
    ctxObj.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number): void => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      quadraticCount += 1;
      const p = toWorld(x, y);
      penX = p.x;
      penY = p.y;
      hasPen = true;
    };
    ctxObj.ellipse = (x: number, y: number, rx: number, ry: number, rot: number): void => {
      checkFinite('ellipse', [x, y, rx, ry, rot]);
    };
    ctxObj.createLinearGradient = (x0: number, y0: number, x1: number, y1: number) => {
      checkFinite('linearGradient', [x0, y0, x1, y1]);
      return { addColorStop: (): void => {} };
    };
    ctxObj.createRadialGradient = (
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ) => {
      checkFinite('radialGradient', [x0, y0, r0, x1, y1, r1]);
      return { addColorStop: (): void => {} };
    };
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    paints,
    fills,
    strokes,
    beziers: () => bezierCount,
    quadratics: () => quadraticCount,
    nonFiniteCalls,
    shadowBlurViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function isolateStrikeArc(dir: BattleVfxDirector): InternalStageEffect {
  const internals = getInternals(dir);
  internals.stageEffects = internals.stageEffects.filter((e) => e.kind === 'strike_arc');
  internals.activeParticleCount = 0;
  for (const p of internals.particles) {
    p.active = false;
  }
  const strike = internals.stageEffects[0];
  if (strike === undefined) {
    throw new Error('Expected strike_arc stage effect');
  }
  return strike;
}

function floodTwentyFourBindAttempts(dir: BattleVfxDirector, prefix: string): void {
  for (let i = 0; i < 24; i += 1) {
    dir.trigger(
      makeEvent({
        id: `${prefix}_${i}`,
        kind: 'bind_attempt',
        sourceId: 'ally_1',
        targetId: `${prefix}_unit_${i}`,
        value: 55,
      }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
  }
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

describe('R21 Track A — Deliverable 1: [R69-8] Null/Malformed API Guards', () => {
  it('guards BattleVfxDirector.trigger against null, undefined, primitive events, and non-string event.id', () => {
    const dir = new BattleVfxDirector();

    for (const badEvent of [null, undefined, 'bad', 42, true]) {
      expect(() => dir.trigger(badEvent as unknown as BattleEventView)).not.toThrow();
    }
    expect(dir.getActiveEffectCount()).toBe(0);
    expect(dir.getActiveParticleCount()).toBe(0);

    const baseline = new BattleVfxDirector();
    baseline.trigger(
      makeEvent({ id: '', kind: 'hit', value: 18, effectiveness: 'neutral' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
      },
    );
    const baselineParticles = getInternals(baseline)
      .particles.filter((p) => p.active)
      .map((p) => ({ x: p.x, y: p.y, vx: p.vx, vy: p.vy, size: p.size }));

    for (const badId of [null, undefined, 12345, {}, []]) {
      const testDir = new BattleVfxDirector();
      const malformed = {
        ...makeEvent({ id: 'placeholder', kind: 'hit', value: 18, effectiveness: 'neutral' }),
        id: badId as unknown as string,
      };
      expect(() =>
        testDir.trigger(malformed, {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
        }),
      ).not.toThrow();
      const gotParticles = getInternals(testDir)
        .particles.filter((p) => p.active)
        .map((p) => ({ x: p.x, y: p.y, vx: p.vx, vy: p.vy, size: p.size }));
      expect(gotParticles).toEqual(baselineParticles);
    }
  });

  it('guards isFinitePoint callers against null and primitive point objects', () => {
    const dir = new BattleVfxDirector();
    expect(() =>
      dir.trigger(
        makeEvent({ id: 'r69_8_pts', kind: 'hit', value: 20, effectiveness: 'neutral' }),
        {
          sourcePos: null as unknown as Point2D,
          targetPos: null as unknown as Point2D,
          codexButtonPos: 'bad' as unknown as Point2D,
          aoeSpanPos: 99 as unknown as Point2D,
          element: 'metal',
          skillTier: 'light',
        },
      ),
    ).not.toThrow();
    expect(() => dir.triggerLevelUp(2, null as unknown as Point2D)).not.toThrow();
    expect(() => dir.triggerLevelUp(3, 'bad' as unknown as Point2D)).not.toThrow();

    const rec = createRecorder();
    dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'all');
    assertCleanRecorder(rec, 'null points fallback draw');
    expect(rec.strokes.length).toBeGreaterThan(0);
  });

  it('guards setRelicSynergyHudBounds against null, undefined, primitives, and non-finite rects', () => {
    const dir = new BattleVfxDirector();
    const internals = getInternals(dir);

    dir.setRelicSynergyHudBounds({ x: 10, y: 20, width: 120, height: 32 });
    expect(internals.hasRelicSynergyHudBounds).toBe(true);

    expect(() => dir.setRelicSynergyHudBounds(undefined)).not.toThrow();
    expect(internals.hasRelicSynergyHudBounds).toBe(false);

    dir.setRelicSynergyHudBounds({ x: 10, y: 20, width: 120, height: 32 });
    expect(() => dir.setRelicSynergyHudBounds(null)).not.toThrow();
    expect(internals.hasRelicSynergyHudBounds).toBe(false);

    for (const badRect of [42, 'rect', true, { x: Number.NaN, y: 0, width: 10, height: 10 }]) {
      dir.setRelicSynergyHudBounds({ x: 10, y: 20, width: 120, height: 32 });
      expect(() =>
        dir.setRelicSynergyHudBounds(
          badRect as unknown as Parameters<BattleVfxDirector['setRelicSynergyHudBounds']>[0],
        ),
      ).not.toThrow();
      expect(internals.hasRelicSynergyHudBounds).toBe(false);
    }
  });

  it('guards BattleVfxDirector.draw against null and undefined ctx', () => {
    const dir = new BattleVfxDirector();
    dir.trigger(makeEvent({ id: 'r69_8_draw', kind: 'hit', value: 15 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    expect(() =>
      dir.draw(null as unknown as CanvasRenderingContext2D, VIEWPORT.width, VIEWPORT.height),
    ).not.toThrow();
    expect(() =>
      dir.draw(undefined as unknown as CanvasRenderingContext2D, VIEWPORT.width, VIEWPORT.height),
    ).not.toThrow();
  });

  it('guards classifySkillVfxProfile against null, undefined, primitive, array, and malformed object inputs', () => {
    for (const badSkill of [null, undefined, 0, 'slash', false, [], ['not_a_skill']]) {
      const profile = classifySkillVfxProfile(badSkill as unknown as SkillDef);
      expect(Object.isFrozen(profile)).toBe(true);
      expect(profile).toEqual({
        skillId: '',
        element: 'metal',
        tier: 'light',
        isAoe: false,
        isDetonate: false,
        isMultiHit: false,
        piercesShield: false,
      });
    }

    const emptyObj = classifySkillVfxProfile({} as unknown as SkillDef);
    expect(emptyObj).toEqual({
      skillId: '',
      element: 'metal',
      tier: 'light',
      isAoe: false,
      isDetonate: false,
      isMultiHit: false,
      piercesShield: false,
    });

    const protoAndBadEffects = classifySkillVfxProfile({
      id: 123,
      element: '__proto__',
      trigger: 'active',
      effect: 'damage',
      cost: 42,
      effects: [
        null,
        undefined,
        'bad_entry',
        99,
        { kind: 'damage', hits: '5', power: 10 },
        { kind: 'damage', hits: Number.NaN, power: Number.POSITIVE_INFINITY },
        { kind: 'damage', hits: Number.POSITIVE_INFINITY, power: 20 },
      ],
    } as unknown as SkillDef);
    expect(protoAndBadEffects.skillId).toBe('');
    expect(protoAndBadEffects.element).toBe('metal');
    expect(protoAndBadEffects.isMultiHit).toBe(false);
    expect(protoAndBadEffects.tier).toBe('light');

    const badStripSingleHit = classifySkillVfxProfile({
      id: 'strip_bad_hits',
      element: 'fire',
      trigger: 'active',
      effect: 'strip_shield',
      effects: [
        { kind: 'strip_shield', power: 16 },
        { kind: 'damage', hits: '3', power: 18 },
      ],
    } as unknown as SkillDef);
    expect(badStripSingleHit.skillId).toBe('strip_bad_hits');
    expect(badStripSingleHit.element).toBe('fire');
    expect(badStripSingleHit.isMultiHit).toBe(false);
    expect(badStripSingleHit.tier).toBe('heavy');
  });
});

describe('R21 Track A — Deliverable 2: Audit 71951337 Findings (F-1, F-2, F-3)', () => {
  it('F-1: scales back-row diamond shard spawn radius, speed, and size by 0.74 in triggerEchoDischarge while preserving exact counts and front-row parity', () => {
    const cases = [
      { label: 'heavy', value: 16, expectedCount: 10 },
      { label: 'routine', value: 6, expectedCount: 6 },
    ] as const;

    for (const c of cases) {
      const frontPos = BATTLE_STAGE_SLOTS.foeFront;
      const frontDir = new BattleVfxDirector();
      frontDir.trigger(
        makeEvent({
          id: `f1_echo_${c.label}`,
          kind: 'echo_discharge',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: c.value,
          label: `回声 ${c.value}`,
        }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: frontPos },
      );
      const frontShards = getInternals(frontDir).particles.filter(
        (p) => p.active && p.kind === 'diamond',
      );
      expect(frontShards).toHaveLength(c.expectedCount);

      for (const p of frontShards) {
        expect(Math.hypot(p.x - frontPos.x, p.y - frontPos.y)).toBeCloseTo(16, 6);
      }

      for (const backPos of [BATTLE_STAGE_SLOTS.foeBackSlots[0], BATTLE_STAGE_SLOTS.allyBackSlots[1]]) {
        const backDir = new BattleVfxDirector();
        backDir.trigger(
          makeEvent({
            id: `f1_echo_${c.label}`,
            kind: 'echo_discharge',
            sourceId: 'ally_1',
            targetId: 'back_u',
            value: c.value,
            label: `回声 ${c.value}`,
          }),
          { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: backPos },
        );
        const backShards = getInternals(backDir).particles.filter(
          (p) => p.active && p.kind === 'diamond',
        );
        expect(backShards).toHaveLength(c.expectedCount);

        for (let i = 0; i < c.expectedCount; i += 1) {
          const f = frontShards[i]!;
          const b = backShards[i]!;
          expect(Math.hypot(b.x - backPos.x, b.y - backPos.y)).toBeCloseTo(16 * BACK_ROW_SCALE, 5);
          expect(Math.hypot(b.vx, b.vy)).toBeCloseTo(Math.hypot(f.vx, f.vy) * BACK_ROW_SCALE, 5);
          expect(b.size).toBeCloseTo(f.size * BACK_ROW_SCALE, 5);
        }
      }
    }
  });

  it('F-1: scales back-row shard spark spreadX, vertical jitter, vx, vy, size by 0.74 and anchors base Y to groundOffsetY - 4 * rowScale in triggerEmberRecoil', () => {
    const frontPos = BATTLE_STAGE_SLOTS.allyFront;
    const frontDir = new BattleVfxDirector();
    frontDir.trigger(
      makeEvent({
        id: 'f1_ember_recoil',
        kind: 'ember_recoil',
        sourceId: 'ally_1',
        targetId: 'ally_1',
        value: 9,
        label: '燃血 -9',
      }),
      { targetPos: frontPos },
    );
    const frontSparks = getInternals(frontDir).particles.filter(
      (p) => p.active && p.kind === 'shard',
    );
    expect(frontSparks).toHaveLength(8);
    const frontBaseY = frontPos.y + 26; // groundOffsetY(30) - 4 * 1 === 26

    for (const backPos of [BATTLE_STAGE_SLOTS.allyBackSlots[1], BATTLE_STAGE_SLOTS.foeBackSlots[0]]) {
      const backDir = new BattleVfxDirector();
      backDir.trigger(
        makeEvent({
          id: 'f1_ember_recoil',
          kind: 'ember_recoil',
          sourceId: 'back_u',
          targetId: 'back_u',
          value: 9,
          label: '燃血 -9',
        }),
        { targetPos: backPos },
      );
      const backSparks = getInternals(backDir).particles.filter(
        (p) => p.active && p.kind === 'shard',
      );
      expect(backSparks).toHaveLength(8);

      const backGroundOffsetY = Math.round(30 * BACK_ROW_SCALE);
      const backBaseY = backPos.y + backGroundOffsetY - 4 * BACK_ROW_SCALE;

      for (let i = 0; i < 8; i += 1) {
        const f = frontSparks[i]!;
        const b = backSparks[i]!;
        expect(b.x - backPos.x).toBeCloseTo((f.x - frontPos.x) * BACK_ROW_SCALE, 5);
        expect(backBaseY - b.y).toBeCloseTo((frontBaseY - f.y) * BACK_ROW_SCALE, 5);
        expect(b.vx).toBeCloseTo(f.vx * BACK_ROW_SCALE, 5);
        expect(b.vy).toBeCloseTo(f.vy * BACK_ROW_SCALE, 5);
        expect(b.size).toBeCloseTo(f.size * BACK_ROW_SCALE, 5);
      }
    }
  });

  it('F-2: preserves <3Hz flash reservation when an unshown delayed hitFlash is evicted at MAX_HIT_FLASHES (16)', () => {
    const dir = new BattleVfxDirector({ maxParticles: 0 });
    const internals = getInternals(dir);

    // 1. Schedule delayed hitFlash on u_0 at 200ms (light neutral -> no impact_flash emitted)
    dir.trigger(
      makeEvent({ id: 'f2_u0', kind: 'hit', targetId: 'u_0', value: 12, effectiveness: 'neutral' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 200,
      },
    );
    expect(internals.stageEffects.some((fx) => fx.kind === 'impact_flash')).toBe(false);

    // 2. Schedule 15 delayed hitFlashes on distinct units u_1..u_15 at 600ms (400ms later -> allowed)
    for (let i = 1; i <= 15; i += 1) {
      dir.trigger(
        makeEvent({
          id: `f2_u${i}`,
          kind: 'hit',
          targetId: `u_${i}`,
          value: 12,
          effectiveness: 'neutral',
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          delayMs: 600,
        },
      );
    }
    expect(internals.hitFlashes).toHaveLength(16);
    expect(internals.hitFlashes[0]!.unitId).toBe('u_0');
    expect(internals.hitFlashes[0]!.ageMs).toBe(-200);

    // 3. Schedule 17th delayed hitFlash on u_16 at 600ms -> evicts u_0 (-200ms)
    dir.trigger(
      makeEvent({ id: 'f2_u16', kind: 'hit', targetId: 'u_16', value: 12, effectiveness: 'neutral' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 600,
      },
    );
    expect(internals.hitFlashes).toHaveLength(16);
    expect(internals.hitFlashes.some((hf) => hf.unitId === 'u_0')).toBe(false);

    // Evicted delayed hitFlash clock at 200ms MUST be preserved in pendingDroppedGlobalFlashClocksMs
    // without polluting the impact_flash-exclusive pendingDroppedFlashClocksMs list.
    expect(internals.pendingDroppedGlobalFlashClocksMs).toContain(200);
    expect(internals.pendingDroppedFlashClocksMs).toHaveLength(0);
    expect(dir.wouldExceedFlashRateAt(40)).toBe(true);
    expect(dir.wouldExceedFlashRateAt(360)).toBe(true);
    // Same-beat (<=30ms) pairing with the evicted 200ms hitFlash remains allowed
    expect(dir.wouldExceedFlashRateAt(200)).toBe(false);
    expect(dir.wouldExceedFlashRateAt(225)).toBe(false);

    // A new unit hitFlash inside (30ms, 334ms) of the evicted 200ms slot must be rejected
    dir.trigger(
      makeEvent({
        id: 'f2_probe',
        kind: 'hit',
        targetId: 'u_probe',
        value: 12,
        effectiveness: 'neutral',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'light',
        delayMs: 360,
      },
    );
    expect(internals.hitFlashes.some((hf) => hf.unitId === 'u_probe')).toBe(false);

    // Same-beat untyped impact_flash at delayMs = 200 MUST still pair cleanly (clear unrelated water stageEffects first so 24-cap doesn't mask clock check)
    internals.stageEffects.length = 0;
    dir.trigger(
      makeEvent({
        id: 'f2_pair_crit',
        kind: 'crit',
        targetId: 'u_pair',
        value: 30,
        effectiveness: 'neutral',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 200,
      },
    );
    expect(
      internals.stageEffects.some((fx) => fx.kind === 'impact_flash' && fx.ageMs === -200),
    ).toBe(true);

    // Advancing across 200ms commits evicted hitFlash into globalFlashClock ONLY (not lastShownImpactFlashClockMs)
    const expireDir = new BattleVfxDirector({ maxParticles: 0 });
    const expireInt = getInternals(expireDir);
    expireDir.trigger(
      makeEvent({ id: 'f2_exp_0', kind: 'hit', targetId: 'e_0', value: 12 }),
      { skillTier: 'light', delayMs: 200 },
    );
    for (let i = 1; i <= 16; i += 1) {
      expireDir.trigger(
        makeEvent({ id: `f2_exp_${i}`, kind: 'hit', targetId: `e_${i}`, value: 12 }),
        { skillTier: 'light', delayMs: 600 },
      );
    }
    expect(expireInt.pendingDroppedGlobalFlashClocksMs).toEqual([200]);
    for (let step = 0; step < 4; step += 1) {
      expireDir.update(0.05);
    }
    expect(expireInt.pendingDroppedGlobalFlashClocksMs).toHaveLength(0);
    expect(expireInt.lastShownGlobalFlashClockMs).toBeCloseTo(200, 5);
    expect(expireInt.lastShownImpactFlashClockMs).toBe(Number.NEGATIVE_INFINITY);
    // Same-beat untyped impact_flash right at t=200 still allowed after expiry commit
    expireDir.trigger(
      makeEvent({ id: 'f2_exp_crit', kind: 'crit', targetId: 'e_pair', value: 28 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 0,
      },
    );
    expect(expireInt.stageEffects.some((fx) => fx.kind === 'impact_flash')).toBe(true);

    // 17th same-beat AoE untyped crit MUST NOT suppress its own impact_flash when evicting the 1st same-beat hitFlash
    const aoeDir = new BattleVfxDirector({ maxParticles: 0 });
    const aoeInt = getInternals(aoeDir);
    for (let i = 0; i < 16; i += 1) {
      aoeDir.trigger(
        makeEvent({ id: `f2_aoe_${i}`, kind: 'hit', targetId: `aoe_${i}`, value: 10 }),
        { skillTier: 'light', delayMs: 200 },
      );
    }
    aoeDir.trigger(
      makeEvent({ id: 'f2_aoe_16_crit', kind: 'crit', targetId: 'aoe_16', value: 32 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 200,
      },
    );
    expect(aoeInt.pendingDroppedGlobalFlashClocksMs).toContain(200);
    expect(
      aoeInt.stageEffects.some((fx) => fx.kind === 'impact_flash' && fx.ageMs === -200),
    ).toBe(true);

    // Prune symmetry: recordExternalFlash (selective), setReducedStimulus(true), beginTurnStep(), clear()
    const pruneDir = new BattleVfxDirector({ maxParticles: 0 });
    const pruneInt = getInternals(pruneDir);
    pruneDir.trigger(makeEvent({ id: 'p_0', kind: 'hit', targetId: 'p_0', value: 10 }), {
      element: 'water',
      skillTier: 'light',
      delayMs: 200,
    });
    for (let i = 1; i <= 16; i += 1) {
      pruneDir.trigger(makeEvent({ id: `p_${i}`, kind: 'hit', targetId: `p_${i}`, value: 10 }), {
        element: 'water',
        skillTier: 'light',
        delayMs: 600,
      });
    }
    expect(pruneInt.pendingDroppedGlobalFlashClocksMs).toEqual([200]);
    pruneDir.recordExternalFlash(0); // diff=200 inside (30, 334) -> selectively pruned
    expect(pruneInt.pendingDroppedGlobalFlashClocksMs).toHaveLength(0);

    pruneDir.clear();
    pruneDir.trigger(makeEvent({ id: 'ps_0', kind: 'hit', targetId: 'ps_0', value: 10 }), {
      element: 'water',
      skillTier: 'light',
      delayMs: 200,
    });
    for (let i = 1; i <= 16; i += 1) {
      pruneDir.trigger(makeEvent({ id: `ps_${i}`, kind: 'hit', targetId: `ps_${i}`, value: 10 }), {
        element: 'water',
        skillTier: 'light',
        delayMs: 600,
      });
    }
    pruneDir.setReducedStimulus(true);
    expect(pruneInt.pendingDroppedGlobalFlashClocksMs).toHaveLength(0);
    pruneDir.setReducedStimulus(false);

    pruneDir.clear();
    pruneDir.trigger(makeEvent({ id: 'pt_0', kind: 'hit', targetId: 'pt_0', value: 10 }), {
      element: 'water',
      skillTier: 'light',
      delayMs: 200,
    });
    for (let i = 1; i <= 16; i += 1) {
      pruneDir.trigger(makeEvent({ id: `pt_${i}`, kind: 'hit', targetId: `pt_${i}`, value: 10 }), {
        element: 'water',
        skillTier: 'light',
        delayMs: 600,
      });
    }
    pruneDir.beginTurnStep();
    expect(pruneInt.pendingDroppedGlobalFlashClocksMs).toHaveLength(0);

    // Verify evicting an already-active (ageMs >= 0) hitFlash does not push a pending dropped clock
    const activeDir = new BattleVfxDirector({ maxParticles: 0 });
    const activeInt = getInternals(activeDir);
    activeDir.trigger(
      makeEvent({ id: 'f2_act_0', kind: 'hit', targetId: 'a_0', value: 12 }),
      { element: 'water', skillTier: 'light', delayMs: 0 },
    );
    for (let i = 1; i <= 16; i += 1) {
      activeDir.trigger(
        makeEvent({ id: `f2_act_${i}`, kind: 'hit', targetId: `a_${i}`, value: 12 }),
        { element: 'water', skillTier: 'light', delayMs: 400 },
      );
    }
    expect(activeInt.hitFlashes.some((hf) => hf.unitId === 'a_0')).toBe(false);
    expect(activeInt.pendingDroppedFlashClocksMs).toHaveLength(0);
    expect(activeInt.pendingDroppedGlobalFlashClocksMs).toHaveLength(0);
  });

  it('F-3: preserves <3Hz flash reservation when unshown delayed level_up or bind_success is evicted or dropped at the 24-cap (full mode, unsuppressed only)', () => {
    for (const kind of ['level_up', 'bind_success'] as const) {
      // 1. Eviction path in full mode with suppressCoreFlare === false
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      const internals = getInternals(dir);
      if (kind === 'level_up') {
        dir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 200);
      } else {
        dir.trigger(
          makeEvent({ id: 'f3_bs', kind: 'bind_success', targetId: 'foe_1', value: 90 }),
          { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 200 },
        );
      }
      expect(
        internals.stageEffects.some(
          (fx) => fx.kind === kind && fx.ageMs === -200 && fx.suppressCoreFlare === false,
        ),
        `${kind}: queued delayed unsuppressed effect`,
      ).toBe(true);

      floodTwentyFourBindAttempts(dir, `f3_flood_${kind}`);
      expect(
        internals.stageEffects.some((fx) => fx.kind === kind),
        `${kind}: evicted by 24 active Tier-4 bind_attempt effects`,
      ).toBe(false);
      expect(internals.pendingDroppedGlobalFlashClocksMs).toContain(200);
      expect(internals.pendingDroppedFlashClocksMs).toHaveLength(0);
      expect(dir.wouldExceedFlashRateAt(40)).toBe(true);
      expect(dir.wouldExceedFlashRateAt(360)).toBe(true);
      // Same-beat untyped impact_flash at 200ms remains pairable, while cross-beat 360ms is rejected
      expect(dir.wouldExceedFlashRateAt(200)).toBe(false);
      expect(internals.lastShownImpactFlashClockMs).toBe(Number.NEGATIVE_INFINITY);
      internals.stageEffects.length = 0;
      dir.trigger(
        makeEvent({ id: `f3_cross_beat_${kind}`, kind: 'crit', targetId: 'foe_1', value: 30 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          delayMs: 360,
        },
      );
      expect(internals.stageEffects.some((fx) => fx.kind === 'impact_flash')).toBe(false);
      dir.trigger(
        makeEvent({ id: `f3_pair_open_${kind}`, kind: 'crit', targetId: 'foe_1', value: 30 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          delayMs: 200,
        },
      );
      expect(
        internals.stageEffects.some((fx) => fx.kind === 'impact_flash' && fx.ageMs === -200),
      ).toBe(true);

      // 2. Eviction path under reducedStimulus must NOT record a flash clock
      const rsDir = new BattleVfxDirector({ reducedStimulus: true, maxParticles: 0 });
      const rsInt = getInternals(rsDir);
      if (kind === 'level_up') {
        rsDir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 200);
      } else {
        rsDir.trigger(
          makeEvent({ id: 'f3_rs_bs', kind: 'bind_success', targetId: 'foe_1', value: 90 }),
          { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 200 },
        );
      }
      floodTwentyFourBindAttempts(rsDir, `f3_rs_flood_${kind}`);
      expect(rsInt.pendingDroppedFlashClocksMs).toHaveLength(0);
      expect(rsInt.pendingDroppedGlobalFlashClocksMs).toHaveLength(0);

      // 3. Eviction path when suppressCoreFlare === true must NOT record a flash clock
      const supDir = new BattleVfxDirector({ maxParticles: 0 });
      const supInt = getInternals(supDir);
      supInt.pushStageEffect({
        kind,
        ageMs: -200,
        durationMs: 800,
        freezeDuringHitstop: false,
        x: BATTLE_STAGE_SLOTS.foeFront.x,
        y: BATTLE_STAGE_SLOTS.foeFront.y,
        sourceX: BATTLE_STAGE_SLOTS.foeFront.x,
        sourceY: BATTLE_STAGE_SLOTS.foeFront.y,
        auxX: 0,
        auxY: 0,
        color: PALETTE.amberBright,
        secondaryColor: PALETTE.jadeBright,
        angle: 0,
        scale: 1,
        seedPhase: 0,
        bindChancePct: 0,
        targetId: null,
        label: '',
        isHeavy: true,
        suppressCoreFlare: true,
      });
      floodTwentyFourBindAttempts(supDir, `f3_sup_flood_${kind}`);
      expect(supInt.pendingDroppedFlashClocksMs).toHaveLength(0);
      expect(supInt.pendingDroppedGlobalFlashClocksMs).toHaveLength(0);

      // 4. Incoming drop path at 24-cap (evictIdx < 0) records unsuppressed delayed clock in full mode only
      const dropDir = new BattleVfxDirector({ maxParticles: 0 });
      const dropInt = getInternals(dropDir);
      dropInt.stageEffects = new Array<InternalStageEffect>(24);
      dropInt.pushStageEffect({
        kind,
        ageMs: -240,
        durationMs: 800,
        freezeDuringHitstop: false,
        x: BATTLE_STAGE_SLOTS.foeFront.x,
        y: BATTLE_STAGE_SLOTS.foeFront.y,
        sourceX: BATTLE_STAGE_SLOTS.foeFront.x,
        sourceY: BATTLE_STAGE_SLOTS.foeFront.y,
        auxX: 0,
        auxY: 0,
        color: PALETTE.amberBright,
        secondaryColor: PALETTE.jadeBright,
        angle: 0,
        scale: 1,
        seedPhase: 0,
        bindChancePct: 0,
        targetId: null,
        label: '',
        isHeavy: true,
        suppressCoreFlare: false,
      });
      expect(dropInt.pendingDroppedGlobalFlashClocksMs).toContain(240);
      expect(dropInt.pendingDroppedFlashClocksMs).toHaveLength(0);
      expect(dropDir.wouldExceedFlashRateAt(80)).toBe(true);
      expect(dropDir.wouldExceedFlashRateAt(400)).toBe(true);
      expect(dropDir.wouldExceedFlashRateAt(240)).toBe(false);
    }
  });

  it('[P1-2] Gap A: preserves <3Hz flash reservation when triggerLevelUp replaces an unshown delayed level_up', () => {
    // 1. Cross-beat replacement (delayMs=200 -> delayMs=360, diff=160ms = 6.25Hz) MUST suppress core flare
    const dir = new BattleVfxDirector();
    const internals = getInternals(dir);

    dir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 200);
    expect(
      internals.stageEffects.some(
        (fx) => fx.kind === 'level_up' && fx.ageMs === -200 && fx.suppressCoreFlare === false,
      ),
    ).toBe(true);
    const firstBurstIvory = internals.particles.filter(
      (p) => p.active && p.ageMs === -200 && matchesHexRgb(p.color, '#FFF6DF'),
    );
    expect(firstBurstIvory.length).toBeGreaterThan(0);

    dir.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 360);
    const levelUps = internals.stageEffects.filter((fx) => fx.kind === 'level_up');
    expect(levelUps).toHaveLength(1);
    expect(levelUps[0]!.ageMs).toBe(-360);
    expect(levelUps[0]!.suppressCoreFlare).toBe(true);
    expect(internals.pendingDroppedGlobalFlashClocksMs).toContain(200);
    expect(internals.pendingDroppedFlashClocksMs).toHaveLength(0);
    expect(dir.wouldExceedFlashRateAt(360)).toBe(true);
    expect(dir.wouldExceedFlashRateAt(40)).toBe(true);
    expect(dir.wouldExceedFlashRateAt(200)).toBe(false);
    // Replacement burst particles at -360ms MUST NOT emit warm ivory (#FFF6DF) flash motes
    const secondBurstIvory = internals.particles.filter(
      (p) => p.active && p.ageMs === -360 && matchesHexRgb(p.color, '#FFF6DF'),
    );
    expect(secondBurstIvory).toHaveLength(0);

    // 2. Same-beat replacement (delayMs=200 -> delayMs=200) keeps core flare allowed
    const sameBeatDir = new BattleVfxDirector({ maxParticles: 0 });
    const sameBeatInt = getInternals(sameBeatDir);
    sameBeatDir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 200);
    sameBeatDir.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 200);
    const sameBeatLu = sameBeatInt.stageEffects.find((fx) => fx.kind === 'level_up');
    expect(sameBeatLu).toBeDefined();
    expect(sameBeatLu!.suppressCoreFlare).toBe(false);
    expect(sameBeatInt.pendingDroppedGlobalFlashClocksMs).toContain(200);

    // 3. Guardrails: reducedStimulus, already-suppressed delayed level_up, or already-active (ageMs >= 0) level_up
    const rsDir = new BattleVfxDirector({ reducedStimulus: true, maxParticles: 0 });
    const rsInt = getInternals(rsDir);
    rsDir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 200);
    rsDir.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 360);
    expect(rsInt.pendingDroppedGlobalFlashClocksMs).toHaveLength(0);

    const supDir = new BattleVfxDirector({ maxParticles: 0 });
    const supInt = getInternals(supDir);
    supInt.pushStageEffect({
      kind: 'level_up',
      ageMs: -200,
      durationMs: 1150,
      freezeDuringHitstop: false,
      x: BATTLE_STAGE_SLOTS.allyFront.x,
      y: BATTLE_STAGE_SLOTS.allyFront.y + 38,
      sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
      sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
      auxX: 0,
      auxY: 0,
      color: PALETTE.amberBright,
      secondaryColor: PALETTE.jadeBright,
      angle: 0,
      scale: 1,
      seedPhase: 0,
      bindChancePct: 0,
      targetId: null,
      label: 'Lv.4',
      isHeavy: true,
      suppressCoreFlare: true,
    });
    supDir.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 360);
    expect(supInt.pendingDroppedGlobalFlashClocksMs).toHaveLength(0);
    expect(supInt.stageEffects.find((fx) => fx.kind === 'level_up')?.suppressCoreFlare).toBe(
      false,
    );

    const activeDir = new BattleVfxDirector({ maxParticles: 0 });
    const activeInt = getInternals(activeDir);
    activeDir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 0);
    activeDir.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 160);
    expect(activeInt.pendingDroppedGlobalFlashClocksMs).toHaveLength(0);
    expect(activeInt.lastShownGlobalFlashClockMs).toBe(0);
    expect(activeInt.stageEffects.find((fx) => fx.kind === 'level_up')?.suppressCoreFlare).toBe(
      true,
    );
  });

  it('[P1-2] Gap B: records global flash clock when delayMs=0 level_up or bind_success is dropped at 24-cap (full mode, unsuppressed only)', () => {
    for (const kind of ['level_up', 'bind_success'] as const) {
      // 1. Full mode incoming drop at 24-cap with ageMs=0 (delayMs=0) & suppressCoreFlare=false
      const dropDir = new BattleVfxDirector({ maxParticles: 0 });
      const dropInt = getInternals(dropDir);
      dropInt.stageEffects = new Array<InternalStageEffect>(24);
      dropInt.pushStageEffect({
        kind,
        ageMs: 0,
        durationMs: 800,
        freezeDuringHitstop: false,
        x: BATTLE_STAGE_SLOTS.foeFront.x,
        y: BATTLE_STAGE_SLOTS.foeFront.y,
        sourceX: BATTLE_STAGE_SLOTS.foeFront.x,
        sourceY: BATTLE_STAGE_SLOTS.foeFront.y,
        auxX: 0,
        auxY: 0,
        color: PALETTE.amberBright,
        secondaryColor: PALETTE.jadeBright,
        angle: 0,
        scale: 1,
        seedPhase: 0,
        bindChancePct: 0,
        targetId: null,
        label: '',
        isHeavy: true,
        suppressCoreFlare: false,
      });
      expect(dropInt.lastShownGlobalFlashClockMs, `${kind}: records global flash clock at t=0`).toBe(
        0,
      );
      expect(
        dropInt.lastShownImpactFlashClockMs,
        `${kind}: must not pollute impact_flash clock`,
      ).toBe(Number.NEGATIVE_INFINITY);
      expect(dropInt.pendingDroppedGlobalFlashClocksMs).toHaveLength(0);
      expect(dropInt.pendingDroppedFlashClocksMs).toHaveLength(0);
      expect(dropDir.wouldExceedFlashRateAt(160), `${kind}: blocks 160ms cross-beat flash`).toBe(
        true,
      );
      expect(dropDir.wouldExceedFlashRateAt(0), `${kind}: allows same-beat pairing`).toBe(false);
      expect(dropDir.wouldExceedFlashRateAt(334), `${kind}: allows >=334ms next beat`).toBe(false);

      // 2. Reduced-stimulus mode MUST NOT record global flash clock on incoming drop
      const rsDropDir = new BattleVfxDirector({ reducedStimulus: true, maxParticles: 0 });
      const rsDropInt = getInternals(rsDropDir);
      rsDropInt.stageEffects = new Array<InternalStageEffect>(24);
      rsDropInt.pushStageEffect({
        kind,
        ageMs: 0,
        durationMs: 800,
        freezeDuringHitstop: false,
        x: BATTLE_STAGE_SLOTS.foeFront.x,
        y: BATTLE_STAGE_SLOTS.foeFront.y,
        sourceX: BATTLE_STAGE_SLOTS.foeFront.x,
        sourceY: BATTLE_STAGE_SLOTS.foeFront.y,
        auxX: 0,
        auxY: 0,
        color: PALETTE.amberBright,
        secondaryColor: PALETTE.jadeBright,
        angle: 0,
        scale: 1,
        seedPhase: 0,
        bindChancePct: 0,
        targetId: null,
        label: '',
        isHeavy: true,
        suppressCoreFlare: false,
      });
      expect(rsDropInt.lastShownGlobalFlashClockMs).toBe(Number.NEGATIVE_INFINITY);
      expect(rsDropDir.wouldExceedFlashRateAt(160)).toBe(false);

      // 3. Suppressed core flare MUST NOT record global flash clock on incoming drop
      const supDropDir = new BattleVfxDirector({ maxParticles: 0 });
      const supDropInt = getInternals(supDropDir);
      supDropInt.stageEffects = new Array<InternalStageEffect>(24);
      supDropInt.pushStageEffect({
        kind,
        ageMs: 0,
        durationMs: 800,
        freezeDuringHitstop: false,
        x: BATTLE_STAGE_SLOTS.foeFront.x,
        y: BATTLE_STAGE_SLOTS.foeFront.y,
        sourceX: BATTLE_STAGE_SLOTS.foeFront.x,
        sourceY: BATTLE_STAGE_SLOTS.foeFront.y,
        auxX: 0,
        auxY: 0,
        color: PALETTE.amberBright,
        secondaryColor: PALETTE.jadeBright,
        angle: 0,
        scale: 1,
        seedPhase: 0,
        bindChancePct: 0,
        targetId: null,
        label: '',
        isHeavy: true,
        suppressCoreFlare: true,
      });
      expect(supDropInt.lastShownGlobalFlashClockMs).toBe(Number.NEGATIVE_INFINITY);
      expect(supDropDir.wouldExceedFlashRateAt(160)).toBe(false);
    }
  });
});

describe('R21 Track A — Deliverable 3: Crisp Neutral Plain-Hit Contact Notch', () => {
  it('renders a dual directional contact-notch batched into the existing follow-through stroke on full-mode untyped and elemental light neutral hits with 0 extra strokes/fills/flash/#FFF6DF and back-row radius <= 32px', () => {
    const slots = [
      { label: 'foeFront', pos: BATTLE_STAGE_SLOTS.foeFront, isBack: false },
      { label: 'foeBack0', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], isBack: true },
      { label: 'foeBack1', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], isBack: true },
      { label: 'allyBack0', pos: BATTLE_STAGE_SLOTS.allyBackSlots[0], isBack: true },
      { label: 'allyBack1', pos: BATTLE_STAGE_SLOTS.allyBackSlots[1], isBack: true },
    ] as const;

    const elements: ReadonlyArray<ElementId | undefined> = [undefined, ...ALL_ELEMENTS];

    for (const slot of slots) {
      for (const element of elements) {
        const tag = `${slot.label}_${element ?? 'untyped'}`;
        const sourcePos = slot.label.startsWith('ally')
          ? BATTLE_STAGE_SLOTS.foeFront
          : BATTLE_STAGE_SLOTS.allyFront;
        const baseCtx: VfxTriggerContext = {
          sourcePos,
          targetPos: slot.pos,
          ...(element !== undefined ? { element, skillTier: 'light' as const } : {}),
        };

        const normDir = new BattleVfxDirector({ maxParticles: 0 });
        const rsDir = new BattleVfxDirector({ reducedStimulus: true, maxParticles: 0 });
        const rmDir = new BattleVfxDirector({ reducedMotion: true, maxParticles: 0 });
        const ev = makeEvent({
          id: `r21_notch_${tag}`,
          kind: 'hit',
          value: 18,
          effectiveness: 'neutral',
        });

        normDir.trigger(ev, baseCtx);
        rsDir.trigger(ev, baseCtx);
        rmDir.trigger(ev, baseCtx);

        // Elemental light neutral keeps exact 4 slots and zero impact_flash
        if (element !== undefined) {
          expect(getInternals(normDir).stageEffects.some((e) => e.kind === 'impact_flash')).toBe(
            false,
          );
          expect(getInternals(normDir).stageEffects).toHaveLength(4);
        }

        const normStrike = isolateStrikeArc(normDir);
        const rsStrike = isolateStrikeArc(rsDir);
        const rmStrike = isolateStrikeArc(rmDir);

        // Early impact window: ageMs = 25 (t ≈ 0.089 < 0.55)
        normStrike.ageMs = 25;
        rsStrike.ageMs = 25;
        rmStrike.ageMs = 25;

        const normRec = createRecorder();
        const rsRec = createRecorder();
        const rmRec = createRecorder();
        normDir.draw(normRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        rsDir.draw(rsRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        rmDir.draw(rmRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

        assertCleanRecorder(normRec, `${tag} full`);
        assertCleanRecorder(rsRec, `${tag} rs`);
        assertCleanRecorder(rmRec, `${tag} rm`);

        // Strictly zero extra fills & zero #FFF6DF on light/untyped contact stroke
        const lastNormStroke = normRec.strokes.at(-1);
        const lastRsStroke = rsRec.strokes.at(-1);
        const lastRmStroke = rmRec.strokes.at(-1);
        expect(lastNormStroke, `${tag}: follow-through stroke exists`).toBeDefined();
        expect(lastRsStroke, `${tag}: rs follow-through stroke exists`).toBeDefined();
        expect(lastRmStroke, `${tag}: rm stroke exists`).toBeDefined();
        expect(isForbiddenWhiteOrIvory(lastNormStroke!.style), `${tag}: no white/ivory`).toBe(false);
        // reducedMotion omits the entire dynamic !rm follow-through + contact-notch branch
        expect(
          rmRec.strokes.every((s) => !(s.arcs.length > 0 && s.segments.length > 0)),
          `${tag}: rm omits batched arc+notch`,
        ).toBe(true);
        if (element !== undefined) {
          expect(rmRec.strokes.length, `${tag}: rm fewer strokes than full`).toBeLessThan(
            normRec.strokes.length,
          );
        }
        rmStrike.ageMs = 84;
        const rmLateRec = createRecorder();
        rmDir.draw(rmLateRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(
          rmLateRec.strokes.map((s) => s.segments),
          `${tag}: rm stays geometrically frozen`,
        ).toEqual(rmRec.strokes.map((s) => s.segments));
        rmStrike.ageMs = 25;

        const expectedColor =
          element !== undefined ? ELEMENT_COLORS[element] : PALETTE.textPrimary;
        expect(matchesHexRgb(lastNormStroke!.style, expectedColor), `${tag}: palette color`).toBe(
          true,
        );

        // Untyped locks exact stroke-count parity + <=0.72x reducedStimulus attenuation
        if (element === undefined) {
          expect(rsRec.strokes.length, `${tag}: untyped batched into existing stroke`).toBe(
            normRec.strokes.length,
          );
          for (let i = 0; i < normRec.strokes.length; i += 1) {
            expect(rsRec.strokes[i]!.effectiveAlpha).toBeLessThanOrEqual(
              normRec.strokes[i]!.effectiveAlpha * 0.72 + 1e-4,
            );
          }
          expect(lastNormStroke!.segments).toHaveLength(2);
          expect(lastRsStroke!.segments).toHaveLength(0);
        } else if (element === 'metal') {
          expect(normRec.beziers(), `${tag}: 0 beziers`).toBe(0);
          expect(normRec.quadratics(), `${tag}: 0 quadratics`).toBe(0);
          expect(lastNormStroke!.arcs, `${tag}: 0 arcs`).toHaveLength(0);
          expect(lastNormStroke!.lineCap, `${tag}: crisp butt cap`).toBe('butt');
          // 2 chevron segments + 2 batched contact-notch segments = 4; rs stays at 2 chevron segments
          expect(lastNormStroke!.segments).toHaveLength(4);
          expect(lastRsStroke!.segments).toHaveLength(2);
          // Backing inkDeep stroke also carries the 2 contact-notch segments
          const inkStroke = normRec.strokes.at(-2)!;
          expect(matchesHexRgb(inkStroke.style, PALETTE.inkDeep)).toBe(true);
          expect(inkStroke.segments).toHaveLength(4);
        } else {
          // Non-metal elemental: follow-through arc + 2 batched contact-notch segments; rs has 0 segments
          expect(lastNormStroke!.segments).toHaveLength(2);
          expect(lastRsStroke!.segments).toHaveLength(0);
          const inkStroke = normRec.strokes.at(-2)!;
          expect(matchesHexRgb(inkStroke.style, PALETTE.inkDeep)).toBe(true);
          expect(inkStroke.segments).toHaveLength(2);
        }

        // Spatial bounds: every contact-notch vertex stays strictly within <= 14px back / <= 18px front
        // both early (ageMs = 25) and at peak reach right before expiry (ageMs = 151)
        const maxNotchRadius = slot.isBack ? 14 : 18;
        const notchSegs =
          element === 'metal'
            ? lastNormStroke!.segments.slice(2, 4)
            : lastNormStroke!.segments.slice(0, 2);
        expect(notchSegs).toHaveLength(2);
        for (const seg of notchSegs) {
          const r0 = Math.hypot(seg.x0 - slot.pos.x, seg.y0 - slot.pos.y);
          const r1 = Math.hypot(seg.x1 - slot.pos.x, seg.y1 - slot.pos.y);
          expect(r0, `${tag}: notch inner vertex <= ${maxNotchRadius}px`).toBeLessThanOrEqual(
            maxNotchRadius,
          );
          expect(r1, `${tag}: notch outer vertex <= ${maxNotchRadius}px`).toBeLessThanOrEqual(
            maxNotchRadius,
          );
          expect(Math.hypot(seg.x1 - seg.x0, seg.y1 - seg.y0)).toBeGreaterThan(3);
          if (slot.label === 'foeBack0') {
            expect(Math.min(seg.y0, seg.y1)).toBeGreaterThan(288);
            expect(Math.max(seg.y0, seg.y1)).toBeLessThan(384);
          } else if (slot.label === 'foeFront') {
            expect(Math.min(seg.y0, seg.y1)).toBeGreaterThan(219);
            expect(Math.max(seg.y0, seg.y1)).toBeLessThan(382);
          }
        }

        // Verify exact active contact-notch segments never appear in reducedMotion strokes
        const hasExactSegment = (rec: TestRecorder, target: StrokeSegment): boolean =>
          rec.strokes.some((st) =>
            st.segments.some(
              (seg) =>
                Math.abs(seg.x0 - target.x0) < 1e-3 &&
                Math.abs(seg.y0 - target.y0) < 1e-3 &&
                Math.abs(seg.x1 - target.x1) < 1e-3 &&
                Math.abs(seg.y1 - target.y1) < 1e-3,
            ),
          );
        for (const seg of notchSegs) {
          expect(hasExactSegment(rmRec, seg), `${tag}: rm omits exact notch segment`).toBe(false);
        }

        // Peak visible expansion check right before arcAlpha fades below 0.01 (t = 0.44 < 0.55)
        normStrike.ageMs = Math.round(normStrike.durationMs * 0.44);
        const peakRec = createRecorder();
        normDir.draw(peakRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanRecorder(peakRec, `${tag} peak`);
        const peakLastStroke = peakRec.strokes.at(-1)!;
        const peakNotchSegs =
          element === 'metal'
            ? peakLastStroke.segments.slice(2, 4)
            : peakLastStroke.segments.slice(0, 2);
        expect(peakNotchSegs, `${tag}: still active at peak t=0.44`).toHaveLength(2);
        for (const seg of peakNotchSegs) {
          expect(
            Math.hypot(seg.x0 - slot.pos.x, seg.y0 - slot.pos.y),
            `${tag} peak inner <= ${maxNotchRadius}px`,
          ).toBeLessThanOrEqual(maxNotchRadius);
          expect(
            Math.hypot(seg.x1 - slot.pos.x, seg.y1 - slot.pos.y),
            `${tag} peak outer <= ${maxNotchRadius}px`,
          ).toBeLessThanOrEqual(maxNotchRadius);
        }

        // Minimal Canvas2D mock safety
        normStrike.ageMs = 25;
        const minRec = createRecorder(true);
        expect(() => normDir.draw(minRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world')).not.toThrow();
        assertCleanRecorder(minRec, `${tag} minimal`);

        // Expires strictly at t >= 0.55 for BOTH untyped and elemental strikes
        normStrike.ageMs = Math.ceil(normStrike.durationMs * 0.55);
        const expRec = createRecorder();
        normDir.draw(expRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanRecorder(expRec, `${tag} expired`);
        if (element === undefined) {
          expect(expRec.strokes.every((s) => s.segments.length === 0)).toBe(true);
        } else if (element === 'metal') {
          const countButt4 = (rec: TestRecorder): number =>
            rec.strokes.filter((s) => s.lineCap === 'butt' && s.segments.length === 4).length;
          expect(countButt4(expRec), `${tag}: expired drops both 4-seg chevron+notch strokes`).toBe(
            countButt4(normRec) - 2,
          );
          expect(expRec.strokes.length, `${tag}: expired drops follow-through strokes`).toBeLessThan(
            normRec.strokes.length,
          );
        } else {
          expect(
            expRec.strokes.every((s) => !(s.arcs.length > 0 && s.segments.length === 2)),
            `${tag}: expired omits batched arc+notch`,
          ).toBe(true);
          expect(expRec.strokes.length, `${tag}: expired drops follow-through stroke`).toBeLessThan(
            normRec.strokes.length,
          );
        }

        // reducedStimulus stays geometrically frozen across time
        rsStrike.ageMs = 84; // t = 0.30
        const rsLateRec = createRecorder();
        rsDir.draw(rsLateRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(rsLateRec.strokes.at(-1)!.segments).toEqual(lastRsStroke!.segments);
        expect(rsLateRec.strokes.at(-1)!.arcs).toEqual(lastRsStroke!.arcs);
      }
    }
  });

  it('omits the contact-notch on disadvantage, advantage, crit, shielded, piercing, multi-hit follow-up, heavy, and ultimate strikes', () => {
    const captureBatchedNotchSegCount = (
      evOverrides: Partial<BattleEventView>,
      ctxOverrides: Partial<VfxTriggerContext>,
    ): number => {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.trigger(
        makeEvent({
          id: 'r21_gate',
          kind: 'hit',
          value: 18,
          effectiveness: 'neutral',
          ...evOverrides,
        }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          ...ctxOverrides,
        },
      );
      const strike = isolateStrikeArc(dir);
      strike.ageMs = 25;
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(rec, 'gate');
      return rec.strokes
        .filter((s) => s.arcs.length > 0 && s.segments.length > 0)
        .reduce((sum, s) => sum + s.segments.length, 0);
    };

    // Baseline untyped light neutral batches 2 contact-notch segments onto its follow-through arc stroke
    expect(captureBatchedNotchSegCount({}, {})).toBe(2);
    // Disadvantage, advantage, crit, shielded, piercing, multi-hit follow-up, heavy & ultimate all have 0 batched notch segments
    expect(captureBatchedNotchSegCount({ effectiveness: 'disadvantage' }, {})).toBe(0);
    expect(captureBatchedNotchSegCount({ effectiveness: 'advantage' }, {})).toBe(0);
    expect(captureBatchedNotchSegCount({ kind: 'crit' }, {})).toBe(0);
    expect(captureBatchedNotchSegCount({}, { shieldAbsorbed: 12 })).toBe(0);
    expect(captureBatchedNotchSegCount({}, { piercesShield: true })).toBe(0);
    expect(captureBatchedNotchSegCount({}, { multiHitIndex: 1, multiHitTotal: 2 })).toBe(0);
    expect(captureBatchedNotchSegCount({}, { skillTier: 'heavy' })).toBe(0);
    expect(captureBatchedNotchSegCount({}, { skillTier: 'ultimate' })).toBe(0);
  });

  it('mirrors contact-notch orientation cleanly for opposing strike directions', () => {
    const sampleNotch = (sourcePos: Point2D, targetPos: Point2D): readonly StrokeSegment[] => {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.trigger(
        makeEvent({ id: 'r21_dir', kind: 'hit', value: 16, effectiveness: 'neutral' }),
        { sourcePos, targetPos },
      );
      const strike = isolateStrikeArc(dir);
      strike.ageMs = 25;
      const rec = createRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      return rec.strokes.at(-1)!.segments;
    };

    const ltr = sampleNotch(BATTLE_STAGE_SLOTS.allyFront, BATTLE_STAGE_SLOTS.foeFront);
    const rtl = sampleNotch(BATTLE_STAGE_SLOTS.foeFront, BATTLE_STAGE_SLOTS.allyFront);
    expect(ltr).toHaveLength(2);
    expect(rtl).toHaveLength(2);
    for (const seg of ltr) {
      expect(seg.x0).toBeGreaterThan(BATTLE_STAGE_SLOTS.foeFront.x);
      expect(seg.x0).toBeGreaterThan(seg.x1);
    }
    for (const seg of rtl) {
      expect(seg.x0).toBeLessThan(BATTLE_STAGE_SLOTS.allyFront.x);
      expect(seg.x0).toBeLessThan(seg.x1);
    }
  });
});
