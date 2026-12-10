import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { hexToRgb, PALETTE, type ElementId, type RgbTuple } from '../src/render/palette';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface RecordedArc {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRadius: number;
  readonly startAngle: number;
  readonly endAngle: number;
  readonly sampleWorldPts: readonly Point2D[];
}

interface RecordedPaint {
  readonly seq: number;
  readonly op: 'fill' | 'stroke';
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
  readonly vertices: readonly Point2D[];
  readonly isArcPath: boolean;
  readonly arcRadius: number;
}

interface ShieldCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly arcs: RecordedArc[];
  readonly pathVertices: Point2D[];
  readonly nonFiniteCalls: string[];
  readonly shadowBlurViolations: number[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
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
  isBackRow?: boolean;
  targetId: string | null;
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
  angle: number;
  color: string;
  accentColor: string;
  alpha: number;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  particles: InternalParticle[];
  activeParticleCount: number;
}

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

function isolateShieldAbsorb(dir: BattleVfxDirector): InternalStageEffect {
  const internals = getInternals(dir);
  internals.stageEffects = internals.stageEffects.filter((e) => e.kind === 'shield_absorb');
  internals.activeParticleCount = 0;
  for (const p of internals.particles) {
    p.active = false;
  }
  expect(internals.stageEffects.length).toBe(1);
  return internals.stageEffects[0]!;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind,
    sourceId: overrides.sourceId ?? 'ally_1',
    targetId: overrides.targetId ?? 'foe_1',
    value: overrides.value !== undefined ? overrides.value : 0,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'disadvantage',
    label: overrides.label ?? '盾 -16',
  };
}

function parseStyleAlpha(style: string): number {
  const m = style.match(/rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i);
  if (m?.[1] !== undefined) {
    const a = Number(m[1]);
    return Number.isFinite(a) ? a : 1;
  }
  return 1;
}

function parseStyleRgb(style: string): RgbTuple | null {
  const trimmed = style.trim();
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) {
    return hexToRgb(trimmed);
  }
  const m = trimmed.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (m?.[1] !== undefined && m[2] !== undefined && m[3] !== undefined) {
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
  }
  return null;
}

function matchesHexRgb(style: string, hex: string): boolean {
  const rgb = parseStyleRgb(style);
  if (rgb === null) return false;
  const target = hexToRgb(hex);
  return rgb.r === target.r && rgb.g === target.g && rgb.b === target.b;
}

function isForbiddenIvoryOrWhiteStyle(style: string): boolean {
  const rgb = parseStyleRgb(style);
  if (rgb === null) return false;
  const isWarmIvory = rgb.r === 255 && rgb.g === 246 && rgb.b === 223;
  const isPureWhite = rgb.r === 255 && rgb.g === 255 && rgb.b === 255;
  return isWarmIvory || isPureWhite;
}

interface RecorderOptions {
  readonly initialGlobalAlpha?: number;
  readonly restoreAlpha?: boolean;
  readonly throwOnStrokeIndex?: number;
}

function createShieldRecorder(opts: RecorderOptions = {}): ShieldCanvasRecorder {
  const restoreAlpha = opts.restoreAlpha !== false;
  const paints: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const arcs: RecordedArc[] = [];
  const pathVertices: Point2D[] = [];
  const nonFiniteCalls: string[] = [];
  const shadowBlurViolations: number[] = [];

  interface Mat {
    a: number;
    b: number;
    c: number;
    d: number;
    e: number;
    f: number;
  }

  interface Snap {
    mat: Mat;
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
    lineWidth: number;
  }

  let cur: Snap = {
    mat: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: opts.initialGlobalAlpha ?? 1,
    lineWidth: 1,
  };
  const stack: Snap[] = [];
  let depth = 0;
  let minDepth = 0;
  let seq = 0;
  let strokeCalls = 0;
  let curPathPts: Point2D[] = [];
  let curPathIsArc = false;
  let curArcRadius = 0;

  const toWorld = (x: number, y: number): Point2D => ({
    x: cur.mat.a * x + cur.mat.c * y + cur.mat.e,
    y: cur.mat.b * x + cur.mat.d * y + cur.mat.f,
  });

  const scaleMag = (): number => Math.hypot(cur.mat.a, cur.mat.b);

  const checkNums = (op: string, ...nums: number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) {
        nonFiniteCalls.push(`${op}:${String(n)}`);
      }
    }
  };

  const rawCtx: Record<string, unknown> = {
    get fillStyle() {
      return cur.fillStyle;
    },
    set fillStyle(v: unknown) {
      cur.fillStyle = typeof v === 'string' ? v : 'gradient';
    },
    get strokeStyle() {
      return cur.strokeStyle;
    },
    set strokeStyle(v: unknown) {
      cur.strokeStyle = typeof v === 'string' ? v : 'gradient';
    },
    get globalAlpha() {
      return cur.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkNums('globalAlpha', v);
      cur.globalAlpha = v;
    },
    get lineWidth() {
      return cur.lineWidth;
    },
    set lineWidth(v: number) {
      checkNums('lineWidth', v);
      cur.lineWidth = v;
    },
    get shadowBlur() {
      return 0;
    },
    set shadowBlur(v: number) {
      checkNums('shadowBlur', v);
      if (v > 0) shadowBlurViolations.push(v);
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    save() {
      depth += 1;
      stack.push({
        mat: { ...cur.mat },
        fillStyle: cur.fillStyle,
        strokeStyle: cur.strokeStyle,
        globalAlpha: cur.globalAlpha,
        lineWidth: cur.lineWidth,
      });
    },
    restore() {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev) {
        const preservedAlpha = cur.globalAlpha;
        cur = prev;
        if (!restoreAlpha) {
          cur.globalAlpha = preservedAlpha;
        }
      }
    },
    translate(x: number, y: number) {
      checkNums('translate', x, y);
      cur.mat = {
        ...cur.mat,
        e: cur.mat.a * x + cur.mat.c * y + cur.mat.e,
        f: cur.mat.b * x + cur.mat.d * y + cur.mat.f,
      };
    },
    scale(sx: number, sy: number) {
      checkNums('scale', sx, sy);
      cur.mat = {
        a: cur.mat.a * sx,
        b: cur.mat.b * sx,
        c: cur.mat.c * sy,
        d: cur.mat.d * sy,
        e: cur.mat.e,
        f: cur.mat.f,
      };
    },
    rotate(rad: number) {
      checkNums('rotate', rad);
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const { a, b, c, d, e, f } = cur.mat;
      cur.mat = {
        a: a * cos + c * sin,
        b: b * cos + d * sin,
        c: -a * sin + c * cos,
        d: -b * sin + d * cos,
        e,
        f,
      };
    },
    beginPath() {
      curPathPts = [];
      curPathIsArc = false;
      curArcRadius = 0;
    },
    closePath() {},
    moveTo(x: number, y: number) {
      checkNums('moveTo', x, y);
      const wp = toWorld(x, y);
      curPathPts.push(wp);
      pathVertices.push(wp);
    },
    lineTo(x: number, y: number) {
      checkNums('lineTo', x, y);
      const wp = toWorld(x, y);
      curPathPts.push(wp);
      pathVertices.push(wp);
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number) {
      checkNums('arc', x, y, r, startAngle, endAngle);
      const center = toWorld(x, y);
      const worldRadius = r * scaleMag();
      const samples: Point2D[] = [];
      for (let i = 0; i <= 4; i += 1) {
        const a = startAngle + ((endAngle - startAngle) * i) / 4;
        const pt = toWorld(x + Math.cos(a) * r, y + Math.sin(a) * r);
        samples.push(pt);
        curPathPts.push(pt);
        pathVertices.push(pt);
      }
      curPathIsArc = true;
      curArcRadius = worldRadius;
      arcs.push({
        worldX: center.x,
        worldY: center.y,
        worldRadius,
        startAngle,
        endAngle,
        sampleWorldPts: samples,
      });
    },
    fill() {
      const rec: RecordedPaint = {
        seq: (seq += 1),
        op: 'fill',
        style: cur.fillStyle,
        globalAlpha: cur.globalAlpha,
        effectiveAlpha: cur.globalAlpha * parseStyleAlpha(cur.fillStyle),
        lineWidth: cur.lineWidth,
        vertices: [...curPathPts],
        isArcPath: curPathIsArc,
        arcRadius: curArcRadius,
      };
      paints.push(rec);
      fills.push(rec);
    },
    stroke() {
      strokeCalls += 1;
      if (opts.throwOnStrokeIndex !== undefined && strokeCalls === opts.throwOnStrokeIndex) {
        throw new Error(`simulated stroke failure #${strokeCalls}`);
      }
      const rec: RecordedPaint = {
        seq: (seq += 1),
        op: 'stroke',
        style: cur.strokeStyle,
        globalAlpha: cur.globalAlpha,
        effectiveAlpha: cur.globalAlpha * parseStyleAlpha(cur.strokeStyle),
        lineWidth: cur.lineWidth,
        vertices: [...curPathPts],
        isArcPath: curPathIsArc,
        arcRadius: curArcRadius,
      };
      paints.push(rec);
      strokes.push(rec);
    },
    setLineDash() {},
  };

  return {
    ctx: rawCtx as unknown as CanvasRenderingContext2D,
    paints,
    fills,
    strokes,
    arcs,
    pathVertices,
    nonFiniteCalls,
    shadowBlurViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanRecorder(rec: ShieldCanvasRecorder): void {
  expect(rec.nonFiniteCalls, 'zero non-finite Canvas2D calls').toEqual([]);
  expect(rec.shadowBlurViolations, 'zero shadowBlur usage').toEqual([]);
  expect(rec.saveDepth(), 'balanced ctx.save()/restore()').toBe(0);
  expect(rec.minSaveDepth(), 'no ctx.restore() underflow').toBeGreaterThanOrEqual(0);
  for (const paint of rec.paints) {
    expect(
      isForbiddenIvoryOrWhiteStyle(paint.style),
      `shield_absorb must never emit #FFF6DF/#FFFFFF (got ${paint.style})`,
    ).toBe(false);
  }
}

describe('Moment A2: Tactile Shield-Absorb Impact Feel (drawShieldAbsorb + rebound shards)', () => {
  it('draws ink-backed contrast separation + incoming-face glancing wedge & 3 graze ticks oriented strictly on the incoming hemisphere (ally->foe & foe->ally) and bounded <= 56/74px even at stress scale=2.0', () => {
    const directionalCases: ReadonlyArray<{
      readonly label: string;
      readonly sourcePos: Point2D;
      readonly targetPos: Point2D;
      readonly isBackRow: boolean;
      readonly maxRadiusBound: number;
    }> = [
      {
        label: 'allyFront -> foeFront',
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        isBackRow: false,
        maxRadiusBound: 74,
      },
      {
        label: 'foeFront -> allyFront',
        sourcePos: BATTLE_STAGE_SLOTS.foeFront,
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
        isBackRow: false,
        maxRadiusBound: 74,
      },
      {
        label: 'allyFront -> foeBack0',
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        isBackRow: true,
        maxRadiusBound: 56,
      },
    ];

    for (const tc of directionalCases) {
      const dir = new BattleVfxDirector();
      dir.trigger(
        makeEvent({
          id: `a2_dir_${tc.label}`,
          kind: 'hit',
          value: 0,
          effectiveness: 'disadvantage',
        }),
        {
          sourcePos: tc.sourcePos,
          targetPos: tc.targetPos,
          element: 'water' as ElementId,
          skillTier: 'light',
          shieldAbsorbed: 18,
        },
      );
      isolateShieldAbsorb(dir);
      dir.update(0.08);

      const rec = createShieldRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(rec);

      // 1) Crisp PALETTE.inkDeep contrast-backing strokes behind hex, primary arc, chevron & graze ticks
      const inkStrokes = rec.strokes.filter((s) => matchesHexRgb(s.style, PALETTE.inkDeep));
      expect(
        inkStrokes.length,
        `${tc.label}: drawShieldAbsorb must emit inkDeep contrast-backing strokes (hex + primary arc + chevron + ticks)`,
      ).toBeGreaterThanOrEqual(4);

      const inkArcStroke = inkStrokes.find((s) => s.isArcPath);
      const waterArcStroke = rec.strokes.find(
        (s) => s.isArcPath && matchesHexRgb(s.style, PALETTE.elWater),
      );
      expect(inkArcStroke, `${tc.label}: primary facing arc must have inkDeep backing`).toBeDefined();
      expect(waterArcStroke, `${tc.label}: primary facing arc must draw elWater stroke`).toBeDefined();
      expect(inkArcStroke!.lineWidth).toBeGreaterThan(waterArcStroke!.lineWidth + 1.5);
      expect(inkArcStroke!.seq).toBeLessThan(waterArcStroke!.seq);

      const inkHexStroke = inkStrokes.find((s) => !s.isArcPath && s.vertices.length === 6);
      const waterHexStroke = rec.strokes.find(
        (s) => !s.isArcPath && s.vertices.length === 6 && matchesHexRgb(s.style, PALETTE.elWater),
      );
      expect(inkHexStroke, `${tc.label}: hex ripple must have inkDeep backing`).toBeDefined();
      expect(waterHexStroke, `${tc.label}: hex ripple must draw elWater stroke`).toBeDefined();
      expect(inkHexStroke!.lineWidth).toBeGreaterThan(waterHexStroke!.lineWidth + 1.2);
      expect(inkHexStroke!.seq).toBeLessThan(waterHexStroke!.seq);

      // 2) High-contrast glancing contact highlight (PALETTE.amberPrimary chevron + 3 outward graze ticks)
      const amberStrokes = rec.strokes.filter((s) => matchesHexRgb(s.style, PALETTE.amberPrimary));
      const jadeTickStrokes = rec.strokes.filter(
        (s) => !s.isArcPath && s.vertices.length === 2 && matchesHexRgb(s.style, PALETTE.jadeBright),
      );
      const amberTickStrokes = amberStrokes.filter((s) => !s.isArcPath && s.vertices.length === 2);
      const chevronStrokes = amberStrokes.filter((s) => !s.isArcPath && s.vertices.length === 3);

      expect(
        chevronStrokes.length,
        `${tc.label}: full mode must draw incoming-face amberPrimary glancing chevron`,
      ).toBeGreaterThanOrEqual(1);
      expect(
        jadeTickStrokes.length + amberTickStrokes.length,
        `${tc.label}: full mode must draw 3 outward rebounding graze ticks ([-0.56, 0, +0.56] rad)`,
      ).toBe(3);
      expect(amberTickStrokes.length, `${tc.label}: center graze tick must highlight in amberPrimary`).toBe(1);
      expect(jadeTickStrokes.length, `${tc.label}: flanking graze ticks must highlight in jadeBright`).toBe(2);

      // 3) Strictly oriented on the incoming impact hemisphere (facing attacker)
      const dx = tc.sourcePos.x - tc.targetPos.x;
      const dy = tc.sourcePos.y - tc.targetPos.y;
      const dist = Math.hypot(dx, dy);
      const inX = dx / dist;
      const inY = dy / dist;

      const directionalStrokes = [...chevronStrokes, ...amberTickStrokes, ...jadeTickStrokes];
      for (const stroke of directionalStrokes) {
        expect(stroke.vertices.length).toBeGreaterThanOrEqual(2);
        for (const pt of stroke.vertices) {
          const proj = (pt.x - tc.targetPos.x) * inX + (pt.y - tc.targetPos.y) * inY;
          expect(
            proj,
            `${tc.label}: contact highlight & graze ticks must stay strictly on the incoming impact hemisphere`,
          ).toBeGreaterThan(0);
        }
      }

      // 4) Strict radius cap <= 56 (back-row) / <= 74 (front-row) even at stress scale = 2.0
      const fx = isolateShieldAbsorb(dir);
      fx.scale = 2.0;
      for (const ageMs of [16, 90, 220, 300]) {
        fx.ageMs = ageMs;
        const stressRec = createShieldRecorder();
        dir.draw(stressRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        assertCleanRecorder(stressRec);
        for (const pt of stressRec.pathVertices) {
          const r = Math.hypot(pt.x - tc.targetPos.x, pt.y - tc.targetPos.y);
          expect(
            r,
            `${tc.label} stress scale=2.0 age=${ageMs}ms vertex radius must stay <= ${tc.maxRadiusBound}px`,
          ).toBeLessThanOrEqual(tc.maxRadiusBound + 0.01);
        }
        for (const arc of stressRec.arcs) {
          const maxArcExtent =
            Math.hypot(arc.worldX - tc.targetPos.x, arc.worldY - tc.targetPos.y) + arc.worldRadius;
          expect(
            maxArcExtent,
            `${tc.label} stress scale=2.0 age=${ageMs}ms arc radius must stay <= ${tc.maxRadiusBound}px`,
          ).toBeLessThanOrEqual(tc.maxRadiusBound + 0.01);
        }
      }
    }
  });

  it('enforces stroke-only reducedMotion (0 fills, 0 particles) and statically frozen reducedStimulus (50ms vs 200ms identical geometry, 0 fills, 0 #FFF6DF/#FFFFFF)', () => {
    const baseCtx: VfxTriggerContext = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
      shieldAbsorbed: 20,
    };

    // 1) reducedMotion: true -> strictly stroke-only (0 fills, 0 particles)
    const rmDir = new BattleVfxDirector({ reducedMotion: true, reducedStimulus: false });
    rmDir.trigger(makeEvent({ id: 'a2_rm', kind: 'hit', value: 0 }), baseCtx);
    expect(rmDir.getActiveParticleCount(), 'reducedMotion must emit 0 rebound particles').toBe(0);
    isolateShieldAbsorb(rmDir);
    rmDir.update(0.08);
    const rmRec = createShieldRecorder();
    rmDir.draw(rmRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rmRec);
    expect(rmRec.fills.length, 'reducedMotion shield_absorb must be strictly stroke-only').toBe(0);
    expect(rmRec.strokes.length).toBeGreaterThanOrEqual(3);
    expect(rmRec.arcs.length).toBe(2);

    // 2) reducedStimulus: true -> 0 fills, ink-backed facing arc + static incoming chevron, identical geometry at 50ms vs 200ms
    const rsDirA = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    const rsDirB = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    rsDirA.trigger(makeEvent({ id: 'a2_rs', kind: 'hit', value: 0 }), baseCtx);
    rsDirB.trigger(makeEvent({ id: 'a2_rs', kind: 'hit', value: 0 }), baseCtx);
    isolateShieldAbsorb(rsDirA);
    isolateShieldAbsorb(rsDirB);
    rsDirA.update(0.05);
    rsDirB.update(0.2);

    const rsRecA = createShieldRecorder();
    const rsRecB = createShieldRecorder();
    rsDirA.draw(rsRecA.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    rsDirB.draw(rsRecB.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rsRecA);
    assertCleanRecorder(rsRecB);

    expect(rsRecA.fills.length, 'reducedStimulus shield_absorb must emit 0 fills').toBe(0);
    expect(rsRecB.fills.length, 'reducedStimulus shield_absorb must emit 0 fills').toBe(0);
    expect(
      rsRecA.strokes.some((s) => matchesHexRgb(s.style, PALETTE.inkDeep)),
      'reducedStimulus shield_absorb must preserve inkDeep contrast backing',
    ).toBe(true);
    expect(
      rsRecA.strokes.some(
        (s) => !s.isArcPath && s.vertices.length === 3 && matchesHexRgb(s.style, PALETTE.amberPrimary),
      ),
      'reducedStimulus shield_absorb must render static incoming chevron',
    ).toBe(true);

    // Identical static geometry across 50ms vs 200ms (all vertices, all arcs, stroke counts & widths)
    expect(rsRecA.arcs.length).toBe(2);
    expect(rsRecB.arcs.length).toBe(2);
    for (let i = 0; i < rsRecA.arcs.length; i += 1) {
      expect(rsRecA.arcs[i]!.worldRadius).toBeCloseTo(rsRecB.arcs[i]!.worldRadius, 4);
      expect(rsRecA.arcs[i]!.worldX).toBeCloseTo(rsRecB.arcs[i]!.worldX, 4);
      expect(rsRecA.arcs[i]!.worldY).toBeCloseTo(rsRecB.arcs[i]!.worldY, 4);
    }
    expect(rsRecA.pathVertices.length).toBe(rsRecB.pathVertices.length);
    for (let i = 0; i < rsRecA.pathVertices.length; i += 1) {
      expect(rsRecA.pathVertices[i]!.x).toBeCloseTo(rsRecB.pathVertices[i]!.x, 4);
      expect(rsRecA.pathVertices[i]!.y).toBeCloseTo(rsRecB.pathVertices[i]!.y, 4);
    }
    expect(rsRecA.strokes.length).toBe(rsRecB.strokes.length);
    for (let i = 0; i < rsRecA.strokes.length; i += 1) {
      expect(rsRecA.strokes[i]!.lineWidth).toBeCloseTo(rsRecB.strokes[i]!.lineWidth, 4);
    }
    // Alpha still decays calmly past peak (after 45ms light hitstop: 200ms -> 290ms)
    rsDirB.update(0.09);
    const rsRecLate = createShieldRecorder();
    rsDirB.draw(rsRecLate.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rsRecLate);
    expect(rsRecLate.fills.length).toBe(0);
    expect(rsRecLate.strokes[0]!.effectiveAlpha).toBeLessThan(rsRecB.strokes[0]!.effectiveAlpha);

    // reducedStimulus also stays strictly bounded <= 56px (back-row) / <= 74px (front-row) at stress scale=2.0
    for (const boundCase of [
      { pos: BATTLE_STAGE_SLOTS.foeFront, maxR: 74 },
      { pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], maxR: 56 },
    ]) {
      const rsStress = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
      rsStress.trigger(makeEvent({ id: `a2_rs_stress_${boundCase.maxR}`, kind: 'hit', value: 0 }), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: boundCase.pos,
        element: 'water',
        shieldAbsorbed: 20,
      });
      const rsFx = isolateShieldAbsorb(rsStress);
      rsFx.scale = 2.0;
      rsFx.ageMs = 120;
      const rsStressRec = createShieldRecorder();
      rsStress.draw(rsStressRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(rsStressRec);
      expect(rsStressRec.fills.length).toBe(0);
      for (const pt of rsStressRec.pathVertices) {
        expect(Math.hypot(pt.x - boundCase.pos.x, pt.y - boundCase.pos.y)).toBeLessThanOrEqual(
          boundCase.maxR + 0.01,
        );
      }
    }
  });

  it('composes and restores caller globalAlpha=0.4 cleanly even on minimal mocks (restoreAlpha: false) and safely guards degenerate/non-finite fields', () => {
    const dir = new BattleVfxDirector();
    dir.trigger(makeEvent({ id: 'a2_alpha', kind: 'hit', value: 0 }), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'water',
      shieldAbsorbed: 16,
    });
    const fx = isolateShieldAbsorb(dir);
    dir.update(0.08);

    const recFull = createShieldRecorder({ initialGlobalAlpha: 1, restoreAlpha: false });
    const recScaled = createShieldRecorder({ initialGlobalAlpha: 0.4, restoreAlpha: false });
    dir.draw(recFull.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    dir.draw(recScaled.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(recFull);
    assertCleanRecorder(recScaled);

    expect(recScaled.paints.length).toBe(recFull.paints.length);
    expect(recScaled.paints.length).toBeGreaterThan(0);
    for (let i = 0; i < recFull.paints.length; i += 1) {
      expect(recScaled.paints[i]!.effectiveAlpha).toBeCloseTo(
        recFull.paints[i]!.effectiveAlpha * 0.4,
        4,
      );
    }
    // Explicitly restored in finally even when ctx.restore() does not restore globalAlpha
    expect(recScaled.ctx.globalAlpha).toBeCloseTo(0.4, 5);

    // Even if stroke() throws mid-draw, globalAlpha & saveDepth must unwind cleanly
    const throwingRec = createShieldRecorder({
      initialGlobalAlpha: 0.4,
      restoreAlpha: false,
      throwOnStrokeIndex: 2,
    });
    expect(() => dir.draw(throwingRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world')).toThrow(
      /simulated stroke failure/,
    );
    expect(throwingRec.ctx.globalAlpha).toBeCloseTo(0.4, 5);
    expect(throwingRec.saveDepth()).toBe(0);

    // Non-finite angle degrades cleanly to 0 with zero non-finite Canvas2D calls
    const validSnap = { ...fx };
    fx.angle = Number.NaN;
    const nanAngleRec = createShieldRecorder();
    dir.draw(nanAngleRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(nanAngleRec);
    expect(nanAngleRec.strokes.length).toBeGreaterThan(0);

    // Degenerate / non-finite required fields safely no-op
    const degenerateMutations: ReadonlyArray<Partial<InternalStageEffect>> = [
      { x: Number.NaN },
      { y: Number.POSITIVE_INFINITY },
      { ageMs: -1 },
      { ageMs: Number.NaN },
      { durationMs: 0 },
      { durationMs: -50 },
      { durationMs: Number.NaN },
      { scale: 0 },
      { scale: -1 },
      { scale: Number.NaN },
    ];
    for (const mut of degenerateMutations) {
      Object.assign(fx, validSnap, mut);
      const degRec = createShieldRecorder();
      dir.draw(degRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(degRec);
      expect(degRec.strokes.length, `degenerate ${JSON.stringify(mut)} must no-op`).toBe(0);
      expect(degRec.fills.length, `degenerate ${JSON.stringify(mut)} must no-op`).toBe(0);
    }
  });

  it('keeps exact 4 rebound shard sparks with PALETTE.inkDeep contrast accent, amberBright glancing spark on i=0, zero #FFF6DF/#FFFFFF, and readable size >= 3.0 across front and back rows', () => {
    const rowCases: ReadonlyArray<{
      readonly label: string;
      readonly targetPos: Point2D;
      readonly shieldAbsorbed: number;
    }> = [
      { label: 'frontRow', targetPos: BATTLE_STAGE_SLOTS.foeFront, shieldAbsorbed: 16 },
      { label: 'backRow', targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0], shieldAbsorbed: 6 },
    ];

    for (const rc of rowCases) {
      const dir = new BattleVfxDirector();
      dir.trigger(
        makeEvent({ id: `a2_shards_${rc.label}`, kind: 'hit', value: 0, effectiveness: 'disadvantage' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: rc.targetPos,
          element: 'water',
          skillTier: 'light',
          shieldAbsorbed: rc.shieldAbsorbed,
        },
      );
      const shards = getInternals(dir).particles.filter((p) => p.active && p.kind === 'shard');
      expect(shards.length, `${rc.label}: exact 4 rebound shard sparks`).toBe(4);
      expect(shards[0]!.color, `${rc.label}: shard[0] must be amberBright glancing spark`).toBe(
        PALETTE.amberBright,
      );

      for (let i = 0; i < shards.length; i += 1) {
        const s = shards[i]!;
        expect(s.accentColor, `${rc.label} shard[${i}] accentColor must be inkDeep`).toBe(
          PALETTE.inkDeep,
        );
        expect(s.size, `${rc.label} shard[${i}] readable size >= 3.0`).toBeGreaterThanOrEqual(3.0);
        expect(isForbiddenIvoryOrWhiteStyle(s.color)).toBe(false);
        expect(isForbiddenIvoryOrWhiteStyle(s.accentColor)).toBe(false);
        if (i > 0) {
          expect(
            s.color === PALETTE.jadeBright || s.color === PALETTE.elWater,
            `${rc.label} shard[${i}] must be jadeBright or elWater`,
          ).toBe(true);
        }
      }

      // Render particles cleanly and verify inkDeep outline + amberBright fill are emitted
      getInternals(dir).stageEffects = [];
      dir.update(0.06);
      const rec = createShieldRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      assertCleanRecorder(rec);
      expect(
        rec.fills.some((f) => matchesHexRgb(f.style, PALETTE.amberBright)),
        `${rc.label}: drawn rebound shards must include amberBright glancing spark`,
      ).toBe(true);
      expect(
        rec.strokes.some((s) => matchesHexRgb(s.style, PALETTE.inkDeep)),
        `${rc.label}: drawn rebound shards must include inkDeep contrast outline`,
      ).toBe(true);
    }

    // Coalesced multi-hit under reducedStimulus still keeps exact 4 shards total
    const rsMulti = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    for (let i = 0; i < 2; i += 1) {
      rsMulti.trigger(
        makeEvent({ id: `a2_multi_${i}`, kind: 'hit', value: 0 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water',
          skillTier: 'light',
          multiHitIndex: i,
          multiHitTotal: 2,
          shieldAbsorbed: 12,
        },
      );
    }
    const rsShards = getInternals(rsMulti).particles.filter((p) => p.active && p.kind === 'shard');
    expect(rsShards.length, 'coalesced 2-hit reducedStimulus must keep exact 4 rebound shards').toBe(4);
    expect(rsShards[0]!.color).toBe(PALETTE.amberBright);
  });
});
