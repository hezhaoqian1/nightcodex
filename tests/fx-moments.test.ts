import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { resolveSimEventBlockedByShield } from '../src/render/fxSkillCatalog';
import { ELEMENT_COLORS, PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector, DEFEAT_TERMINAL_POSE, VFX_TIMING_MS } from '../src/render/vfx';
import type { SimEvent } from '../src/sim/index';
import {
  WARM_IVORY_GLOW,
  drawCastSigil,
  drawEarthStrike,
  drawElementProjectile,
  drawElementResidue,
  drawFireStrike,
  drawMetalStrike,
  drawUltimateSealRing,
  drawWaterStrike,
  drawWoodStrike,
  getElementalDrawOptions,
  isValidElementId,
  type ElementalEffectView,
} from '../src/render/vfxElements';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

interface RecordedEllipse {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRx: number;
  readonly worldRy: number;
}

interface RecordedArc {
  readonly worldX: number;
  readonly worldY: number;
  readonly worldRadius: number;
}

interface RecordedStrokeSegment {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly style: string;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
}

interface RecordedPaint {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly effectiveAlpha: number;
  readonly lineWidth: number;
}

interface RecordedText {
  readonly text: string;
  readonly font: string;
  readonly fontSize: number;
  readonly fillStyle: string;
  readonly globalAlpha: number;
}

interface MomentsRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly fills: string[];
  readonly strokes: number;
  readonly ellipses: RecordedEllipse[];
  readonly arcs: RecordedArc[];
  readonly fillRects: Array<{ readonly x: number; readonly y: number; readonly w: number; readonly h: number }>;
  readonly strokeSegments: RecordedStrokeSegment[];
  readonly pathVertices: Point2D[];
  readonly paints: RecordedPaint[];
  readonly fillTexts: RecordedText[];
  readonly nonFiniteCalls: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
}

interface RecorderFeatures {
  readonly ellipse?: boolean;
  readonly setLineDash?: boolean;
  readonly createRadialGradient?: boolean;
}

function parseColorAlpha(style: string): number {
  const rgba = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i.exec(style);
  if (rgba) {
    return Number.parseFloat(rgba[1]!);
  }
  return 1;
}

function isWarmIvoryStyle(style: string): boolean {
  const lower = style.toLowerCase();
  return lower.includes('#fff6df') || lower.includes('255, 246, 223');
}

function isColorTokenMatch(style: string, hex: string): boolean {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  const num = Number.parseInt(clean, 16);
  const r = (num >> 16) & 0xff;
  const g = (num >> 8) & 0xff;
  const b = num & 0xff;
  const lower = style.toLowerCase();
  return lower === hex.toLowerCase() || lower.includes(`rgba(${r}, ${g}, ${b},`);
}

function parseFontSize(font: string): number {
  const m = /(\d+(?:\.\d+)?)px/.exec(font);
  return m ? Number.parseFloat(m[1]!) : 0;
}

function createMomentsRecorder(features: RecorderFeatures = {}): MomentsRecorder {
  const includeEllipse = features.ellipse !== false;
  const includeSetLineDash = features.setLineDash !== false;
  const includeRadialGradient = features.createRadialGradient !== false;

  const fills: string[] = [];
  let strokes = 0;
  const ellipses: RecordedEllipse[] = [];
  const arcs: RecordedArc[] = [];
  const fillRects: Array<{ readonly x: number; readonly y: number; readonly w: number; readonly h: number }> = [];
  const strokeSegments: RecordedStrokeSegment[] = [];
  const pathVertices: Point2D[] = [];
  const paints: RecordedPaint[] = [];
  const fillTexts: RecordedText[] = [];
  const nonFiniteCalls: string[] = [];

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
    font: string;
  }

  let cur: Snap = {
    mat: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    font: '700 14px sans-serif',
  };
  const stack: Snap[] = [];
  let depth = 0;
  let minDepth = 0;
  let curPathPts: Point2D[] = [];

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
    get font() {
      return cur.font;
    },
    set font(v: string) {
      cur.font = v;
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    textAlign: 'center',
    textBaseline: 'middle',
    save() {
      depth += 1;
      stack.push({
        mat: { ...cur.mat },
        fillStyle: cur.fillStyle,
        strokeStyle: cur.strokeStyle,
        globalAlpha: cur.globalAlpha,
        lineWidth: cur.lineWidth,
        font: cur.font,
      });
    },
    restore() {
      depth -= 1;
      if (depth < minDepth) {
        minDepth = depth;
      }
      const prev = stack.pop();
      if (prev) {
        cur = prev;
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
    quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
      checkNums('quadraticCurveTo', cx, cy, x, y);
      const wp = toWorld(x, y);
      curPathPts.push(wp);
      pathVertices.push(wp);
    },
    bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number) {
      checkNums('bezierCurveTo', c1x, c1y, c2x, c2y, x, y);
      const wp = toWorld(x, y);
      curPathPts.push(wp);
      pathVertices.push(wp);
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      checkNums('arc', x, y, r, s, e);
      const wp = toWorld(x, y);
      arcs.push({ worldX: wp.x, worldY: wp.y, worldRadius: r * scaleMag() });
    },
    rect(x: number, y: number, w: number, h: number) {
      checkNums('rect', x, y, w, h);
    },
    clip() {},
    fill() {
      fills.push(cur.fillStyle);
      paints.push({
        op: 'fill',
        style: cur.fillStyle,
        effectiveAlpha: cur.globalAlpha * parseColorAlpha(cur.fillStyle),
        lineWidth: cur.lineWidth,
      });
    },
    stroke() {
      strokes += 1;
      const effAlpha = cur.globalAlpha * parseColorAlpha(cur.strokeStyle);
      paints.push({
        op: 'stroke',
        style: cur.strokeStyle,
        effectiveAlpha: effAlpha,
        lineWidth: cur.lineWidth,
      });
      if (curPathPts.length === 2) {
        strokeSegments.push({
          x0: curPathPts[0]!.x,
          y0: curPathPts[0]!.y,
          x1: curPathPts[1]!.x,
          y1: curPathPts[1]!.y,
          style: cur.strokeStyle,
          effectiveAlpha: effAlpha,
          lineWidth: cur.lineWidth,
        });
      }
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkNums('fillRect', x, y, w, h);
      const wp = toWorld(x, y);
      fillRects.push({ x: wp.x, y: wp.y, w: w * Math.abs(cur.mat.a), h: h * Math.abs(cur.mat.d) });
      paints.push({
        op: 'fillRect',
        style: cur.fillStyle,
        effectiveAlpha: cur.globalAlpha * parseColorAlpha(cur.fillStyle),
        lineWidth: cur.lineWidth,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkNums('strokeRect', x, y, w, h);
      paints.push({
        op: 'strokeRect',
        style: cur.strokeStyle,
        effectiveAlpha: cur.globalAlpha * parseColorAlpha(cur.strokeStyle),
        lineWidth: cur.lineWidth,
      });
    },
    measureText(text: string) {
      const fs = Math.max(12, parseFontSize(cur.font));
      let units = 0;
      for (let i = 0; i < text.length; i += 1) {
        units += text.charCodeAt(i) > 0x2e7f ? 1.0 : 0.62;
      }
      return { width: units * fs };
    },
    fillText(text: string, x: number, y: number) {
      checkNums('fillText', x, y);
      fillTexts.push({
        text,
        font: cur.font,
        fontSize: parseFontSize(cur.font),
        fillStyle: cur.fillStyle,
        globalAlpha: cur.globalAlpha,
      });
    },
    strokeText(text: string, x: number, y: number) {
      checkNums('strokeText', x, y);
      void text;
    },
  };

  if (includeEllipse) {
    rawCtx.ellipse = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      s: number,
      e: number,
    ) => {
      checkNums('ellipse', x, y, rx, ry, rot, s, e);
      const wp = toWorld(x, y);
      const scX = Math.hypot(cur.mat.a, cur.mat.b);
      const scY = Math.hypot(cur.mat.c, cur.mat.d);
      ellipses.push({
        worldX: wp.x,
        worldY: wp.y,
        worldRx: rx * scX,
        worldRy: ry * scY,
      });
    };
  }

  if (includeSetLineDash) {
    rawCtx.setLineDash = (segs: number[]) => {
      for (const s of segs) {
        checkNums('setLineDash', s);
      }
    };
  }

  if (includeRadialGradient) {
    rawCtx.createRadialGradient = (
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ) => {
      checkNums('createRadialGradient', x0, y0, r0, x1, y1, r1);
      return {
        addColorStop(offset: number, color: string) {
          checkNums('addColorStop', offset);
          void color;
        },
      };
    };
  }

  return {
    ctx: rawCtx as unknown as CanvasRenderingContext2D,
    fills,
    get strokes() {
      return strokes;
    },
    ellipses,
    arcs,
    fillRects,
    strokeSegments,
    pathVertices,
    paints,
    fillTexts,
    nonFiniteCalls,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
  };
}

function assertCleanRecorder(rec: MomentsRecorder): void {
  expect(rec.nonFiniteCalls, 'Zero NaN/Infinity Canvas2D calls').toEqual([]);
  expect(rec.saveDepth(), 'Balanced ctx.save()/ctx.restore() depth').toBe(0);
  expect(rec.minSaveDepth(), 'Never underflow ctx.restore()').toBeGreaterThanOrEqual(0);
  for (const t of rec.fillTexts) {
    expect(t.fontSize, `Canvas font >= 12px for "${t.text}"`).toBeGreaterThanOrEqual(12);
  }
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind,
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_1',
    value: overrides.value !== undefined ? overrides.value : null,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : null,
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

function makeElementalView(element: ElementId): ElementalEffectView {
  return {
    ageMs: 90,
    durationMs: 260,
    x: BATTLE_STAGE_SLOTS.foeFront.x,
    y: BATTLE_STAGE_SLOTS.foeFront.y,
    sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
    sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
    color: PALETTE.amberBright,
    secondaryColor: PALETTE.jadeBright,
    angle: 0.15,
    scale: 1,
    seedPhase: 0.7,
    isHeavy: true,
    element,
    skillTier: 'heavy',
  };
}

describe('VFX Split 3 — Runtime ELEMENT_COLORS Guard (mon-core [13:36] P2)', () => {
  const INVALID_ELEMENTS = ['unknown_el', '__proto__', 'constructor', 'toString'] as const;

  it('validates only own ElementId keys via isValidElementId', () => {
    for (const valid of ['metal', 'wood', 'water', 'fire', 'earth'] as const) {
      expect(isValidElementId(valid)).toBe(true);
    }
    for (const bad of [...INVALID_ELEMENTS, 'valueOf', '', null, undefined, 42, {}]) {
      expect(isValidElementId(bad)).toBe(false);
    }
  });

  it('guards drawCastSigil, drawElementProjectile, drawElementResidue, all strike renderers, and drawUltimateSealRing against invalid/prototype strings in normal and reducedMotion', () => {
    for (const reducedMotion of [false, true]) {
      const opts = getElementalDrawOptions(reducedMotion, false);
      for (const bad of INVALID_ELEMENTS) {
        const view = makeElementalView(bad as unknown as ElementId);

        for (const drawFn of [drawCastSigil, drawElementProjectile, drawElementResidue]) {
          const rec = createMomentsRecorder();
          expect(() => drawFn(rec.ctx, view, opts)).not.toThrow();
          assertCleanRecorder(rec);
          expect(rec.strokes).toBe(0);
          expect(rec.fills.length).toBe(0);
        }

        for (const strikeFn of [
          drawMetalStrike,
          drawWoodStrike,
          drawWaterStrike,
          drawFireStrike,
          drawEarthStrike,
          drawUltimateSealRing,
        ]) {
          const rec = createMomentsRecorder();
          expect(() => strikeFn(rec.ctx, view, 0.35, 0.65, 0.9, opts)).not.toThrow();
          assertCleanRecorder(rec);
        }
      }
    }
  });

  it('normalizes invalid/prototype element strings safely at BattleVfxDirector.trigger() and triggerUnitDefeat() in normal and reducedMotion', () => {
    for (const reducedMotion of [false, true]) {
      for (const bad of INVALID_ELEMENTS) {
        const badElement = bad as unknown as ElementId;
        const dir = new BattleVfxDirector({ reducedMotion });

        expect(() => {
          dir.trigger(
            makeEvent({
              id: `bad_hit_${bad}_${String(reducedMotion)}`,
              kind: 'hit',
              value: 28,
              effectiveness: 'advantage',
            }),
            {
              sourcePos: BATTLE_STAGE_SLOTS.allyFront,
              targetPos: BATTLE_STAGE_SLOTS.foeFront,
              element: badElement,
            },
          );
          dir.trigger(
            makeEvent({
              id: `bad_crit_${bad}_${String(reducedMotion)}`,
              kind: 'crit',
              value: 52,
            }),
            {
              sourcePos: BATTLE_STAGE_SLOTS.allyFront,
              targetPos: BATTLE_STAGE_SLOTS.foeFront,
              element: badElement,
            },
          );
          dir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, {
            element: badElement,
            isBoss: true,
          });
        }).not.toThrow();

        dir.update(0.08);
        const worldRec = createMomentsRecorder();
        const overlayRec = createMomentsRecorder();
        expect(() => {
          dir.draw(worldRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          dir.draw(overlayRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        }).not.toThrow();
        assertCleanRecorder(worldRec);
        assertCleanRecorder(overlayRec);
        expect(worldRec.strokes).toBeGreaterThan(0);
      }
    }
  });
});

describe('VFX Split 3 — Enhanced Defeat Ceremony (triggerUnitDefeat & drawDefeatRing)', () => {
  it('renders normal, boss, elemental, and back-row defeat ceremonies with stroke-only defeat_ring and bounded stage geometry', () => {
    // 1. Normal defeat (backward-compatible 3-arg signature)
    const normalDir = new BattleVfxDirector();
    normalDir.triggerUnitDefeat('foe_norm', BATTLE_STAGE_SLOTS.foeFront, 0);
    expect(normalDir.getActiveParticleCount()).toBe(10);
    normalDir.update(0.06);
    const normRec = createMomentsRecorder();
    normalDir.draw(normRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(normRec);
    expect(normRec.fills.length).toBe(10);
    expect(normRec.ellipses.length).toBeGreaterThanOrEqual(2);
    expect(normRec.strokes).toBeGreaterThanOrEqual(30);
    expect(normRec.paints.filter((p) => isWarmIvoryStyle(p.style)).length).toBe(0);

    // Verify drawDefeatRing itself is 100% stroke-only (0 fills when particles are disabled via cap=0)
    const ringOnlyDir = new BattleVfxDirector({ maxParticles: 0 });
    ringOnlyDir.triggerUnitDefeat('foe_ring', BATTLE_STAGE_SLOTS.foeFront, 0, { isBoss: true });
    ringOnlyDir.update(0.08);
    const ringOnlyRec = createMomentsRecorder();
    ringOnlyDir.draw(ringOnlyRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(ringOnlyRec);
    expect(ringOnlyRec.fills.length, 'drawDefeatRing must emit strictly 0 ctx.fill() calls').toBe(0);

    // 2. Boss defeat adds extra concentric boss seal rings + extra columns (7 vs 5) + larger radius
    const bossDir = new BattleVfxDirector();
    bossDir.triggerUnitDefeat('foe_boss', BATTLE_STAGE_SLOTS.foeFront, 0, { isBoss: true });
    expect(bossDir.getActiveParticleCount()).toBe(10);
    bossDir.update(0.06);
    const bossRec = createMomentsRecorder();
    bossDir.draw(bossRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(bossRec);
    expect(bossRec.fills.length).toBe(10);
    expect(bossRec.ellipses.length).toBeGreaterThanOrEqual(normRec.ellipses.length + 2);
    expect(bossRec.strokes).toBeGreaterThan(normRec.strokes);
    const normMaxRx = Math.max(...normRec.ellipses.map((e) => e.worldRx));
    const bossMaxRx = Math.max(...bossRec.ellipses.map((e) => e.worldRx));
    expect(bossMaxRx).toBeGreaterThan(normMaxRx);

    // 3. Elemental defeat tints ring & particles with ELEMENT_COLORS.fire
    const fireDir = new BattleVfxDirector();
    fireDir.triggerUnitDefeat('foe_fire', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'fire' });
    fireDir.update(0.06);
    const fireRec = createMomentsRecorder();
    fireDir.draw(fireRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(fireRec);
    expect(
      fireRec.paints.some((p) => isColorTokenMatch(p.style, ELEMENT_COLORS.fire)),
      'Fire defeat must paint with ELEMENT_COLORS.fire',
    ).toBe(true);
    expect(
      normRec.paints.some((p) => isColorTokenMatch(p.style, ELEMENT_COLORS.fire)),
      'Default defeat must not use fire pigment',
    ).toBe(false);

    // 4. Back-row defeat scales cleanly via targetRowScale and stays inside viewport/below top HUD
    const backDir = new BattleVfxDirector();
    backDir.triggerUnitDefeat('foe_back', BATTLE_STAGE_SLOTS.foeBackSlots[1], 0, { isBoss: true });
    backDir.update(0.18);
    const backRec = createMomentsRecorder();
    backDir.draw(backRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(backRec);
    const backMaxRx = Math.max(...backRec.ellipses.map((e) => e.worldRx));
    expect(backMaxRx).toBeLessThan(bossMaxRx);
    for (const el of backRec.ellipses) {
      expect(el.worldX + el.worldRx).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT.safePadding);
      expect(el.worldX - el.worldRx).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
    }

    // Upper ally back-row defeat columns/motes stay clear below top HUD band (y >= 60)
    const upperBackDir = new BattleVfxDirector();
    upperBackDir.triggerUnitDefeat('ally_back_0', BATTLE_STAGE_SLOTS.allyBackSlots[0], 0);
    upperBackDir.update(0.22);
    const upperBackRec = createMomentsRecorder();
    upperBackDir.draw(upperBackRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(upperBackRec);
    for (const v of upperBackRec.pathVertices) {
      expect(v.y, 'Back-row defeat motes/columns stay below top bar HUD').toBeGreaterThanOrEqual(60);
    }

    // 5. Terminal defeat pose & full expiry to 0 active effects/particles
    normalDir.update(0.32); // 380ms total
    const terminal = normalDir.getUnitTransform('foe_norm');
    expect(terminal.offsetY).toBeCloseTo(DEFEAT_TERMINAL_POSE.offsetY, 2);
    expect(terminal.alpha).toBeCloseTo(DEFEAT_TERMINAL_POSE.alpha, 2);
    normalDir.update(0.65); // > 900ms
    expect(normalDir.getActiveEffectCount()).toBe(0);
    expect(normalDir.getActiveParticleCount()).toBe(0);
  });

  it('enforces reducedMotion (0 particles, 0 fills, 0 ivory, frozen rotation, alpha <= 0.55) and reducedStimulus (frozen rotation, 0 sway, damped alpha, 0 ivory)', () => {
    // 1. reducedMotion
    const rmDir = new BattleVfxDirector({ reducedMotion: true });
    rmDir.triggerUnitDefeat('foe_rm', BATTLE_STAGE_SLOTS.foeFront, 0, { isBoss: true, element: 'water' });
    expect(rmDir.getActiveParticleCount()).toBe(0);

    rmDir.update(0.05);
    const rmRec1 = createMomentsRecorder();
    rmDir.draw(rmRec1.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rmRec1);
    expect(rmRec1.fills.length).toBe(0);
    expect(rmRec1.paints.filter((p) => isWarmIvoryStyle(p.style)).length).toBe(0);
    for (const p of rmRec1.paints) {
      expect(p.effectiveAlpha, 'reducedMotion defeat alpha must stay <= 0.55').toBeLessThanOrEqual(0.551);
    }

    rmDir.update(0.18);
    const rmRec2 = createMomentsRecorder();
    rmDir.draw(rmRec2.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rmRec2);
    expect(rmRec2.fills.length).toBe(0);
    // Static geometry & frozen rotation in reducedMotion -> pathVertices identical across time
    expect(rmRec2.pathVertices).toEqual(rmRec1.pathVertices);

    // 2. reducedStimulus (!reducedMotion)
    const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    rsDir.triggerUnitDefeat('foe_rs', BATTLE_STAGE_SLOTS.foeFront, 0, { isBoss: true });
    expect(rsDir.getActiveParticleCount()).toBe(10);

    const rsRingOnly = new BattleVfxDirector({
      reducedMotion: false,
      reducedStimulus: true,
      maxParticles: 0,
    });
    rsRingOnly.triggerUnitDefeat('foe_rs_ring', BATTLE_STAGE_SLOTS.foeFront, 0);
    const normRingOnly = new BattleVfxDirector({ maxParticles: 0 });
    normRingOnly.triggerUnitDefeat('foe_rs_ring', BATTLE_STAGE_SLOTS.foeFront, 0);

    rsRingOnly.update(0.06);
    normRingOnly.update(0.06);
    const rsRec1 = createMomentsRecorder();
    const normRec1 = createMomentsRecorder();
    rsRingOnly.draw(rsRec1.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    normRingOnly.draw(normRec1.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rsRec1);

    // 0 #FFF6DF paints under reducedStimulus
    expect(rsRec1.paints.filter((p) => isWarmIvoryStyle(p.style)).length).toBe(0);
    // Overall alpha damped by ~0.65x vs normal
    const maxRsAlpha = Math.max(...rsRec1.paints.map((p) => p.effectiveAlpha));
    const maxNormAlpha = Math.max(...normRec1.paints.map((p) => p.effectiveAlpha));
    expect(maxRsAlpha).toBeLessThan(maxNormAlpha * 0.72);

    // Vertical ascending light-columns & rising motes have alpha <= 0.55 and 0 horizontal sway
    const verticalColSegs1 = rsRec1.strokeSegments.filter(
      (seg) => Math.abs(seg.x0 - seg.x1) < 0.01 && Math.abs(seg.y1 - seg.y0) > 15,
    );
    expect(verticalColSegs1.length).toBe(5);
    for (const col of verticalColSegs1) {
      expect(col.effectiveAlpha, 'reducedStimulus light-column alpha <= 0.55').toBeLessThanOrEqual(0.551);
    }

    // Extract cleave streak angles in ellipse-normalized space at t=60ms vs t=220ms
    const groundY = BATTLE_STAGE_SLOTS.foeFront.y + 30;
    const cx = BATTLE_STAGE_SLOTS.foeFront.x;
    const getCleaveAngles = (rec: MomentsRecorder): number[] =>
      rec.strokeSegments
        .filter((s) => Math.abs(s.x0 - s.x1) > 0.5 && Math.abs(s.y0 - groundY) < 40 && Math.abs(s.y1 - groundY) < 40)
        .map((s) => Number(Math.atan2((s.y1 - groundY) / 0.36, s.x1 - cx).toFixed(4)));

    const rsCleaveAngles1 = getCleaveAngles(rsRec1);
    const normCleaveAngles1 = getCleaveAngles(normRec1);
    expect(rsCleaveAngles1.length).toBe(16); // 8 streaks * 2 strokes (ink + color)

    rsRingOnly.update(0.16);
    normRingOnly.update(0.16);
    const rsRec2 = createMomentsRecorder();
    const normRec2 = createMomentsRecorder();
    rsRingOnly.draw(rsRec2.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    normRingOnly.draw(normRec2.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rsRec2);

    expect(getCleaveAngles(rsRec2), 'reducedStimulus must freeze cleave streak rotation').toEqual(rsCleaveAngles1);
    expect(getCleaveAngles(normRec2), 'Normal defeat rotates cleave streaks').not.toEqual(normCleaveAngles1);

    // Rising motes X positions remain strictly fixed (swayX === 0) across frames in reducedStimulus
    // Rising motes draw 4 vertices per mote (vertical bar + horizontal cross), right after the 5 columns
    const moteVerts1 = rsRec1.pathVertices.slice(-16 * 4);
    const moteVerts2 = rsRec2.pathVertices.slice(-16 * 4);
    const moteCenterXs1 = Array.from({ length: 16 }, (_, idx) => Number(moteVerts1[idx * 4]!.x.toFixed(3)));
    const moteCenterXs2 = Array.from({ length: 16 }, (_, idx) => Number(moteVerts2[idx * 4]!.x.toFixed(3)));
    expect(moteCenterXs2, 'reducedStimulus rising motes must have 0 horizontal sway').toEqual(moteCenterXs1);

    // Rising mote strokes (last 16 paints) have alpha <= 0.55 under reducedStimulus
    const motePaints1 = rsRec1.paints.slice(-16);
    for (const mp of motePaints1) {
      expect(mp.effectiveAlpha, 'reducedStimulus rising mote alpha <= 0.55').toBeLessThanOrEqual(0.551);
    }
  });

  it('caps front-boss and back-row defeat_ring radii/column heights at peak expansion (dt = 0.40) and records effect.isBackRow', () => {
    // 1. Front-row boss at peak expansion (dt = 0.40 of 440ms): columns stay cleanly below y = 230 (zero overlap with 199..219 telemetry sub-ribbon)
    const frontBossDir = new BattleVfxDirector({ maxParticles: 0 });
    frontBossDir.triggerUnitDefeat('foe_boss_peak', BATTLE_STAGE_SLOTS.foeFront, 0, {
      isBoss: true,
      element: 'fire',
    });
    const frontInternal = frontBossDir as unknown as {
      stageEffects: Array<{ kind: string; isBackRow?: boolean }>;
    };
    const frontDefeatEffect = frontInternal.stageEffects.find((e) => e.kind === 'defeat_ring');
    expect(frontDefeatEffect?.isBackRow).toBe(false);

    frontBossDir.update(0.4);
    const frontBossRec = createMomentsRecorder();
    frontBossDir.draw(frontBossRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(frontBossRec);
    expect(frontBossRec.ellipses.length).toBeGreaterThanOrEqual(4);
    expect(frontBossRec.ellipses[0]!.worldRx).toBeLessThanOrEqual(96.001);
    expect(Math.max(...frontBossRec.ellipses.map((e) => e.worldRx))).toBeLessThanOrEqual(128.001);

    const frontBossCols = frontBossRec.strokeSegments.filter(
      (seg) => Math.abs(seg.x0 - seg.x1) < 0.01 && Math.abs(seg.y1 - seg.y0) > 15,
    );
    expect(frontBossCols.length).toBe(7);
    for (const col of frontBossCols) {
      const colTopY = Math.min(col.y0, col.y1);
      const colHeight = Math.abs(col.y1 - col.y0);
      expect(
        colTopY,
        'Front-boss defeat light-columns must stay cleanly below y = 230 (clear of 199..219 telemetry sub-ribbon)',
      ).toBeGreaterThanOrEqual(230);
      expect(colHeight).toBeLessThanOrEqual(108.001);
    }

    // 2. Back-row boss & normal at peak expansion (dt = 0.40): outerRx <= 68, bossRx <= 86, colH <= 82
    const backBossDir = new BattleVfxDirector({ maxParticles: 0 });
    backBossDir.triggerUnitDefeat('foe_back_boss', BATTLE_STAGE_SLOTS.foeBackSlots[1], 0, {
      isBoss: true,
      element: 'water',
    });
    const backInternal = backBossDir as unknown as {
      stageEffects: Array<{ kind: string; isBackRow?: boolean }>;
    };
    const backDefeatEffect = backInternal.stageEffects.find((e) => e.kind === 'defeat_ring');
    expect(backDefeatEffect?.isBackRow).toBe(true);

    backBossDir.update(0.4);
    const backBossRec = createMomentsRecorder();
    backBossDir.draw(backBossRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(backBossRec);
    expect(backBossRec.ellipses.length).toBeGreaterThanOrEqual(4);
    expect(backBossRec.ellipses[0]!.worldRx, 'Back-row defeat outerRx must stay <= 68').toBeLessThanOrEqual(68.001);
    expect(
      Math.max(...backBossRec.ellipses.map((e) => e.worldRx)),
      'Back-row boss defeat bossRx must stay <= 86',
    ).toBeLessThanOrEqual(86.001);
    for (const el of backBossRec.ellipses) {
      expect(el.worldX + el.worldRx).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT.safePadding);
      expect(el.worldX - el.worldRx).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
    }

    const backBossCols = backBossRec.strokeSegments.filter(
      (seg) => Math.abs(seg.x0 - seg.x1) < 0.01 && Math.abs(seg.y1 - seg.y0) > 15,
    );
    expect(backBossCols.length).toBe(7);
    for (const col of backBossCols) {
      expect(Math.abs(col.y1 - col.y0), 'Back-row defeat column height must stay <= 82').toBeLessThanOrEqual(82.001);
    }

    // Back-row normal unit at peak expansion also obeys outerRx <= 68
    const backNormDir = new BattleVfxDirector({ maxParticles: 0 });
    backNormDir.triggerUnitDefeat('ally_back_norm', BATTLE_STAGE_SLOTS.allyBackSlots[0], 0);
    backNormDir.update(0.4);
    const backNormRec = createMomentsRecorder();
    backNormDir.draw(backNormRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(backNormRec);
    expect(backNormRec.ellipses[0]!.worldRx).toBeLessThanOrEqual(68.001);
  });
});

describe('VFX Split 3 — Staged 2-Phase Bind (bind_attempt -> delayed bind_success / bind_fail_rage)', () => {
  it('holds bind_attempt alive during 0..439ms then cleanly transitions to bind_success at >= 440ms via pendingBindClear', () => {
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({ id: 'bind_att_1', kind: 'bind_attempt', targetId: 'foe_1', value: 72 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 72 },
    );
    dir.trigger(
      makeEvent({ id: 'bind_ok_1', kind: 'bind_success', targetId: 'foe_1', value: 72 }),
      {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        codexButtonPos: { x: 1060, y: 24 },
        delayMs: 440,
      },
    );

    // At t = 200ms: bind_attempt draws, bind_success has NOT started yet
    dir.update(0.2);
    expect(dir.getUnitTransform('foe_1').alpha).toBe(1);
    expect(dir.getUnitTransform('foe_1').scaleX).toBe(1);
    expect(dir.getVisibleCalloutCount()).toBe(0);

    const midWorld = createMomentsRecorder();
    const midOverlay = createMomentsRecorder();
    dir.draw(midWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    dir.draw(midOverlay.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanRecorder(midWorld);
    assertCleanRecorder(midOverlay);
    expect(midWorld.arcs.length, 'bind_attempt rings must be drawing at t=200ms').toBeGreaterThanOrEqual(2);
    expect(midWorld.fillRects.length, 'bind_success square seal must NOT draw before 440ms').toBe(0);
    expect(midOverlay.fillTexts.length, 'bind_success banner must NOT draw before 440ms').toBe(0);

    // At t = 435ms (just before 440ms): converge_spark (420ms) finished, bind_success particles still waiting
    dir.update(0.235);
    expect(dir.getUnitTransform('foe_1').alpha).toBe(1);
    expect(dir.getVisibleCalloutCount()).toBe(0);
    const preWorld = createMomentsRecorder();
    dir.draw(preWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(preWorld.fillRects.length).toBe(0);

    // Cross 440ms -> t = 460ms: pendingBindClear removes bind_attempt, bind_success activates!
    dir.update(0.025);
    const internal = dir as unknown as {
      stageEffects: Array<{ kind: string }>;
      unitMotions: Array<{ kind: string }>;
    };
    expect(internal.stageEffects.some((e) => e.kind === 'bind_attempt')).toBe(false);
    expect(internal.stageEffects.some((e) => e.kind === 'bind_success')).toBe(true);
    expect(internal.unitMotions.some((m) => m.kind === 'bind_tremor')).toBe(false);
    expect(dir.getVisibleCalloutCount()).toBe(1);
    expect(dir.getUnitTransform('foe_1').alpha).toBeLessThan(1);

    const postWorld = createMomentsRecorder();
    const postOverlay = createMomentsRecorder();
    dir.draw(postWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    dir.draw(postOverlay.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanRecorder(postWorld);
    assertCleanRecorder(postOverlay);
    expect(postWorld.fillRects.length, 'bind_success square seal draws at t=460ms').toBeGreaterThanOrEqual(2);
    expect(postWorld.fills.length, 'bind_success 28 particles draw at t=460ms').toBeGreaterThanOrEqual(24);
    expect(postOverlay.fillTexts.some((t) => t.text.includes('结契成功'))).toBe(true);

    // Full expiry
    dir.update(1.2);
    expect(dir.getActiveEffectCount()).toBe(0);
    expect(dir.getActiveParticleCount()).toBe(0);
  });

  it('holds bind_attempt alive during 0..439ms then cleanly transitions to bind_fail_rage (delayed shake, rage_surge, callout) at >= 440ms', () => {
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({ id: 'bind_att_2', kind: 'bind_attempt', targetId: 'foe_2', value: 35 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 35 },
    );
    dir.trigger(
      makeEvent({ id: 'bind_fail_2', kind: 'bind_fail_rage', targetId: 'foe_2', value: 35 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
    );

    // Before 440ms: zero camera shake, zero rage_surge scale, zero callout
    dir.update(0.18);
    expect(dir.getCameraOffset()).toEqual({ x: 0, y: 0 });
    expect(dir.getUnitTransform('foe_2').scaleX).toBe(1);
    expect(dir.getVisibleCalloutCount()).toBe(0);

    dir.update(0.25); // 430ms
    expect(dir.getCameraOffset()).toEqual({ x: 0, y: 0 });
    expect(dir.getVisibleCalloutCount()).toBe(0);

    // Cross 440ms -> t = 460ms: bind_attempt cleared, rage shake + surge + callout active
    dir.update(0.03);
    const internal = dir as unknown as { stageEffects: Array<{ kind: string }> };
    expect(internal.stageEffects.some((e) => e.kind === 'bind_attempt')).toBe(false);
    expect(internal.stageEffects.some((e) => e.kind === 'bind_fail_rage')).toBe(true);
    const cam = dir.getCameraOffset();
    expect(Math.hypot(cam.x, cam.y), 'Delayed bind_fail_rage shake activates at >= 440ms').toBeGreaterThan(0.1);
    expect(dir.getUnitTransform('foe_2').scaleX).toBeGreaterThan(1);
    expect(dir.getVisibleCalloutCount()).toBe(1);

    const rageOverlay = createMomentsRecorder();
    dir.draw(rageOverlay.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanRecorder(rageOverlay);
    expect(rageOverlay.fillTexts.some((t) => t.text.includes('激怒'))).toBe(true);

    // Full expiry
    dir.update(1.0);
    expect(dir.getActiveEffectCount()).toBe(0);
    expect(dir.getActiveParticleCount()).toBe(0);
    expect(dir.getCameraOffset()).toEqual({ x: 0, y: 0 });
  });

  it('preserves immediate (delayMs: 0) bind_success behavior, null targetId inheritance, and giant-dt pendingBindClear', () => {
    // 1. Immediate delayMs=0 clears bind_attempt immediately and emits >= 24 particles
    const immDir = new BattleVfxDirector();
    immDir.trigger(
      makeEvent({ id: 'imm_att', kind: 'bind_attempt', targetId: 'foe_1', value: 80 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    immDir.trigger(
      makeEvent({ id: 'imm_ok', kind: 'bind_success', targetId: 'foe_1', value: 80 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    const immInternal = immDir as unknown as { stageEffects: Array<{ kind: string }> };
    expect(immInternal.stageEffects.some((e) => e.kind === 'bind_attempt')).toBe(false);
    expect(immDir.getActiveParticleCount()).toBeGreaterThanOrEqual(24);

    // 2. Null targetId on delayed bind_success inherits targetId from active bind_attempt
    const inheritDir = new BattleVfxDirector();
    inheritDir.trigger(
      makeEvent({ id: 'inh_att', kind: 'bind_attempt', targetId: 'foe_inherit', value: 75 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    inheritDir.trigger(
      makeEvent({ id: 'inh_ok', kind: 'bind_success', targetId: null, value: 75 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
    );
    const inhInternal = inheritDir as unknown as { stageEffects: Array<{ kind: string }> };
    inheritDir.update(0.2);
    expect(inhInternal.stageEffects.some((e) => e.kind === 'bind_attempt')).toBe(true);
    expect(inheritDir.getUnitTransform('foe_inherit').alpha).toBe(1);
    inheritDir.update(0.3);
    expect(inheritDir.getUnitTransform('foe_inherit').alpha).toBeLessThan(1);
    expect(inhInternal.stageEffects.some((e) => e.kind === 'bind_attempt')).toBe(false);

    // 3. Giant dt step jumping completely past a delayed bind_fail_rage still executes pendingBindClear
    const giantDir = new BattleVfxDirector();
    giantDir.trigger(
      makeEvent({ id: 'giant_att', kind: 'bind_attempt', targetId: 'foe_g', value: 50 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    giantDir.trigger(
      makeEvent({ id: 'giant_fail', kind: 'bind_fail_rage', targetId: 'foe_g', value: 50 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 200 },
    );
    // bind_attempt lasts 720ms; bind_fail_rage spans 200..600ms; a single 650ms step leaps past bind_fail_rage
    expect(VFX_TIMING_MS.bindAttemptTotal).toBe(720);
    const giantInternal = giantDir as unknown as {
      stageEffects: Array<{ kind: string }>;
      unitMotions: Array<{ kind: string }>;
    };
    expect(giantInternal.stageEffects.some((e) => e.kind === 'bind_attempt')).toBe(true);
    giantDir.update(0.65);
    expect(giantInternal.stageEffects.some((e) => e.kind === 'bind_attempt')).toBe(false);
    expect(giantInternal.unitMotions.some((m) => m.kind === 'bind_tremor')).toBe(false);
  });

  it('cancels superseded delayed bind clear timers when a newer bind_attempt starts on the same target (P1-1A)', () => {
    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({ id: 'p1_1a_att_1', kind: 'bind_attempt', targetId: 'foe_1', value: 45 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 45 },
    );
    dir.trigger(
      makeEvent({ id: 'p1_1a_fail_1', kind: 'bind_fail_rage', targetId: 'foe_1', value: 45 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
    );

    // Advance 200ms, then start a second bind_attempt on the same target before the first outcome fires
    dir.update(0.2);
    dir.trigger(
      makeEvent({ id: 'p1_1a_att_2', kind: 'bind_attempt', targetId: 'foe_1', value: 78 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 78 },
    );

    // Advance 250ms (450ms total, 10ms past the superseded bind_fail_rage delay)
    dir.update(0.25);

    const internal = dir as unknown as {
      stageEffects: Array<{ kind: string; targetId: string | null }>;
      unitMotions: Array<{ kind: string; unitId: string }>;
      particles: Array<{ active: boolean; kind: string }>;
    };
    expect(
      internal.stageEffects.some((e) => e.kind === 'bind_attempt' && e.targetId === 'foe_1'),
      'Newer bind_attempt must remain alive after superseded delayed outcome crosses 440ms',
    ).toBe(true);
    expect(
      internal.unitMotions.some((m) => m.kind === 'bind_tremor' && m.unitId === 'foe_1'),
      'Newer bind_tremor must remain alive after superseded delayed outcome crosses 440ms',
    ).toBe(true);
    const activeConvergeSparks = internal.particles.filter(
      (p) => p.active && p.kind === 'converge_spark',
    );
    expect(
      activeConvergeSparks.length,
      'Newer converge_spark particles must remain alive after superseded delayed outcome crosses 440ms',
    ).toBe(12);

    const rec = createMomentsRecorder();
    dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rec);
  });

  it('still clears bind_attempt via decoupled timer even when MAX_STAGE_EFFECTS evicts the delayed bind_success StageEffect (P1-1B)', () => {
    const dir = new BattleVfxDirector();
    // Fill 22 Tier-4 stageEffects (defeat_ring)
    for (let i = 0; i < 22; i += 1) {
      dir.triggerUnitDefeat(`filler_${i}`, BATTLE_STAGE_SLOTS.foeBackSlots[0], 0);
    }
    // 23rd Tier-4: bind_attempt('foe_1'), 24th Tier-4: delayed bind_success('foe_1', 440ms)
    dir.trigger(
      makeEvent({ id: 'p1_1b_att', kind: 'bind_attempt', targetId: 'foe_1', value: 88 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 88 },
    );
    dir.trigger(
      makeEvent({ id: 'p1_1b_ok', kind: 'bind_success', targetId: 'foe_1', value: 88 }),
      {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        codexButtonPos: { x: 1060, y: 24 },
        delayMs: 440,
      },
    );

    const internal = dir as unknown as {
      stageEffects: Array<{ kind: string; targetId: string | null }>;
      unitMotions: Array<{ kind: string; unitId: string }>;
    };
    expect(internal.stageEffects.length).toBe(24);
    expect(internal.stageEffects.some((e) => e.kind === 'bind_success')).toBe(true);

    // 25th Tier-4 effect evicts the negative-age delayed bind_success StageEffect
    dir.triggerUnitDefeat('filler_evict', BATTLE_STAGE_SLOTS.foeBackSlots[1], 0);
    expect(internal.stageEffects.some((e) => e.kind === 'bind_success')).toBe(false);
    expect(internal.stageEffects.some((e) => e.kind === 'bind_attempt')).toBe(true);

    // Cross 440ms -> decoupled pendingBindClearTimer must still clear bind_attempt & bind_tremor
    dir.update(0.46);
    expect(
      internal.stageEffects.some((e) => e.kind === 'bind_attempt'),
      'Decoupled timer must clear bind_attempt even if bind_success StageEffect was evicted',
    ).toBe(false);
    expect(
      internal.unitMotions.some((m) => m.kind === 'bind_tremor'),
      'Decoupled timer must clear bind_tremor even if bind_success StageEffect was evicted',
    ).toBe(false);
    expect(
      dir.getUnitTransform('foe_1').alpha,
      'bind_dissolve still proceeds cleanly without lingering bind_attempt underneath',
    ).toBeLessThan(1);

    // Full expiry
    dir.update(1.2);
    expect(dir.getActiveEffectCount()).toBe(0);
    expect(dir.getActiveParticleCount()).toBe(0);
  });

  it('enforces staged 2-phase bind under reducedMotion (0 particles, 0 shake, clean handoff) and reducedStimulus (damped monotonic delayed recoil, 0 slam, clean handoff)', () => {
    // 1. reducedMotion: delayed bind_fail_rage
    const rmFail = new BattleVfxDirector({ reducedMotion: true });
    rmFail.trigger(
      makeEvent({ id: 'rm_att_f', kind: 'bind_attempt', targetId: 'foe_rm1', value: 40 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 40 },
    );
    rmFail.trigger(
      makeEvent({ id: 'rm_fail', kind: 'bind_fail_rage', targetId: 'foe_rm1', value: 40 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
    );
    expect(rmFail.getActiveParticleCount()).toBe(0);

    rmFail.update(0.2);
    expect(rmFail.getActiveParticleCount()).toBe(0);
    expect(rmFail.getCameraOffset()).toEqual({ x: 0, y: 0 });
    const rmFailInternal = rmFail as unknown as {
      stageEffects: Array<{ kind: string }>;
      unitMotions: Array<{ kind: string }>;
    };
    expect(rmFailInternal.stageEffects.some((e) => e.kind === 'bind_attempt')).toBe(true);

    rmFail.update(0.26); // 460ms
    expect(rmFail.getActiveParticleCount()).toBe(0);
    expect(rmFail.getCameraOffset()).toEqual({ x: 0, y: 0 });
    expect(rmFailInternal.stageEffects.some((e) => e.kind === 'bind_attempt')).toBe(false);
    expect(rmFailInternal.stageEffects.some((e) => e.kind === 'bind_fail_rage')).toBe(true);
    expect(rmFailInternal.unitMotions.some((m) => m.kind === 'bind_tremor')).toBe(false);

    const rmFailWorld = createMomentsRecorder();
    const rmFailOverlay = createMomentsRecorder();
    rmFail.draw(rmFailWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    rmFail.draw(rmFailOverlay.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanRecorder(rmFailWorld);
    assertCleanRecorder(rmFailOverlay);
    expect(rmFailWorld.fills.length).toBe(0);
    expect(rmFailOverlay.fillTexts.some((t) => t.text.includes('激怒'))).toBe(true);

    // 2. reducedMotion: delayed bind_success
    const rmOk = new BattleVfxDirector({ reducedMotion: true });
    rmOk.trigger(
      makeEvent({ id: 'rm_att_ok', kind: 'bind_attempt', targetId: 'foe_rm2', value: 82 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 82 },
    );
    rmOk.trigger(
      makeEvent({ id: 'rm_ok', kind: 'bind_success', targetId: 'foe_rm2', value: 82 }),
      {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        codexButtonPos: { x: 1060, y: 24 },
        delayMs: 440,
      },
    );
    expect(rmOk.getActiveParticleCount()).toBe(0);
    rmOk.update(0.2);
    expect(rmOk.getUnitTransform('foe_rm2').alpha).toBe(1);
    rmOk.update(0.26); // 460ms
    expect(rmOk.getActiveParticleCount()).toBe(0);
    const rmOkInternal = rmOk as unknown as { stageEffects: Array<{ kind: string }> };
    expect(rmOkInternal.stageEffects.some((e) => e.kind === 'bind_attempt')).toBe(false);
    expect(rmOkInternal.stageEffects.some((e) => e.kind === 'bind_success')).toBe(true);
    expect(rmOk.getUnitTransform('foe_rm2').alpha).toBeLessThan(1);

    const rmOkWorld = createMomentsRecorder();
    rmOk.draw(rmOkWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rmOkWorld);
    expect(rmOkWorld.paints.filter((p) => isWarmIvoryStyle(p.style)).length).toBe(0);

    // 3. reducedStimulus (!reducedMotion): damped monotonic delayed recoil shake on bind_fail_rage
    const rsFail = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    const normFail = new BattleVfxDirector();
    for (const d of [rsFail, normFail]) {
      d.trigger(
        makeEvent({ id: 'rs_att_f', kind: 'bind_attempt', targetId: 'foe_rs1', value: 38 }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 38 },
      );
      d.trigger(
        makeEvent({ id: 'rs_fail', kind: 'bind_fail_rage', targetId: 'foe_rs1', value: 38 }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
      );
    }

    rsFail.update(0.2);
    normFail.update(0.2);
    expect(rsFail.getCameraOffset()).toEqual({ x: 0, y: 0 });

    // Cross 440ms -> 450ms, 470ms, 490ms, 510ms: strictly damped and monotonic with zero oscillatory sign reversal
    rsFail.update(0.25); // 450ms
    normFail.update(0.25);
    const rsFailInternal = rsFail as unknown as {
      stageEffects: Array<{ kind: string }>;
      unitMotions: Array<{ kind: string }>;
    };
    expect(rsFailInternal.stageEffects.some((e) => e.kind === 'bind_attempt')).toBe(false);
    expect(rsFailInternal.stageEffects.some((e) => e.kind === 'bind_fail_rage')).toBe(true);
    expect(rsFailInternal.unitMotions.some((m) => m.kind === 'bind_tremor')).toBe(false);

    const cam0 = rsFail.getCameraOffset();
    const normCam0 = normFail.getCameraOffset();
    const mag0 = Math.hypot(cam0.x, cam0.y);
    const normMag0 = Math.hypot(normCam0.x, normCam0.y);
    expect(mag0).toBeGreaterThan(0.01);
    expect(mag0).toBeLessThan(normMag0 * 0.5);

    let prevMag = mag0;
    for (let step = 0; step < 3; step += 1) {
      rsFail.update(0.02);
      const cam = rsFail.getCameraOffset();
      const mag = Math.hypot(cam.x, cam.y);
      expect(mag, 'reducedStimulus delayed recoil must decay monotonically').toBeLessThanOrEqual(prevMag + 0.0001);
      // Same direction (no oscillatory sign flip)
      expect(cam.x * cam0.x + cam.y * cam0.y).toBeGreaterThanOrEqual(0);
      prevMag = mag;
    }

    // 4. reducedStimulus (!reducedMotion): bind_success has 0 stamp-slam (stampScale === 1) + clean handoff
    const rsOk = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    const normOk = new BattleVfxDirector();
    for (const d of [rsOk, normOk]) {
      d.trigger(
        makeEvent({ id: 'rs_att_ok', kind: 'bind_attempt', targetId: 'foe_rs2', value: 84 }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 84 },
      );
      d.trigger(
        makeEvent({ id: 'rs_ok', kind: 'bind_success', targetId: 'foe_rs2', value: 84 }),
        {
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          codexButtonPos: { x: 1060, y: 24 },
          delayMs: 440,
        },
      );
    }
    rsOk.update(0.45); // 10ms into bind_success (peak slam window in normal mode)
    normOk.update(0.45);
    const rsOkInternal = rsOk as unknown as { stageEffects: Array<{ kind: string }> };
    expect(rsOkInternal.stageEffects.some((e) => e.kind === 'bind_attempt')).toBe(false);
    expect(rsOkInternal.stageEffects.some((e) => e.kind === 'bind_success')).toBe(true);

    const rsOkWorld = createMomentsRecorder();
    const normOkWorld = createMomentsRecorder();
    rsOk.draw(rsOkWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    normOk.draw(normOkWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rsOkWorld);
    assertCleanRecorder(normOkWorld);
    // Carved seal outer border rect is 52x52 at scale=1 (no slam); normal mode slams down from > 52
    expect(rsOkWorld.fillRects[0]!.w, 'reducedStimulus bind_success must emit 0 slam (stampScale === 1)').toBeCloseTo(52, 2);
    expect(normOkWorld.fillRects[0]!.w, 'Normal bind_success slams from > 1x scale').toBeGreaterThan(58);

    // Full expiry for all staged instances
    for (const d of [rmFail, rmOk, rsFail, rsOk]) {
      d.update(1.2);
      expect(d.getActiveEffectCount()).toBe(0);
      expect(d.getActiveParticleCount()).toBe(0);
    }
  });
});

describe('VFX Split 3 — Level-Up Ceremony (triggerLevelUp & drawLevelUp)', () => {
  it('renders plinth ellipses, flanking columns, chevrons, 14 pooled particles, and both callouts in normal and calloutClarity modes, with dedupe and clean expiry', () => {
    for (const calloutClarity of [false, true]) {
      const dir = new BattleVfxDirector({ calloutClarity });
      dir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront);
      expect(dir.getActiveParticleCount()).toBe(14);
      expect(dir.getVisibleCalloutCount()).toBe(2);

      dir.update(0.22);
      const worldRec = createMomentsRecorder();
      const overlayRec = createMomentsRecorder();
      dir.draw(worldRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      dir.draw(overlayRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanRecorder(worldRec);
      assertCleanRecorder(overlayRec);

      // Plinth ellipses (>= 3), flanking ascent columns at |dx| = 34..42, center wash <= 0.16, rising chevrons + diamonds
      expect(worldRec.ellipses.length).toBeGreaterThanOrEqual(3);
      const anchorX = BATTLE_STAGE_SLOTS.allyFront.x;
      const flankingCols = worldRec.strokeSegments.filter((seg) => {
        const dx = Math.abs(seg.x0 - anchorX);
        return Math.abs(seg.x0 - seg.x1) < 0.1 && Math.abs(seg.y1 - seg.y0) > 40 && dx >= 33 && dx <= 43;
      });
      expect(flankingCols.length, 'Expected 4 flanking golden-jade columns at |dx|=34..42px').toBe(4);
      const centerWash = worldRec.strokeSegments.find(
        (seg) => Math.abs(seg.x0 - anchorX) < 0.5 && Math.abs(seg.x1 - anchorX) < 0.5 && Math.abs(seg.y1 - seg.y0) > 40,
      );
      expect(centerWash).toBeDefined();
      expect(centerWash!.effectiveAlpha).toBeLessThanOrEqual(0.17);
      expect(worldRec.fills.length, '14 particles + flanking jade chevron diamonds').toBeGreaterThan(14);

      // Both banner and statsNote callouts render cleanly even under calloutClarity: true
      const renderedTexts = overlayRec.fillTexts.map((t) => t.text);
      expect(renderedTexts).toContain('全队晋阶 · Lv.4');
      expect(renderedTexts).toContain('气血+3 · 攻+1 · 防+1');

      // Full expiry
      dir.update(1.1);
      expect(dir.getActiveEffectCount()).toBe(0);
      expect(dir.getActiveParticleCount()).toBe(0);
    }

    // Dedupe on repeated triggerLevelUp calls so beams never double-stack
    const dedupeDir = new BattleVfxDirector();
    dedupeDir.triggerLevelUp(4);
    dedupeDir.triggerLevelUp(5);
    const internal = dedupeDir as unknown as { stageEffects: Array<{ kind: string; label: string }> };
    const levelUpEffects = internal.stageEffects.filter((e) => e.kind === 'level_up');
    expect(levelUpEffects.length).toBe(1);
    expect(levelUpEffects[0]?.label).toBe('Lv.5');

    // Empty statsNote & non-finite fallback inputs stay clean (1 callout only, safe Lv.1)
    const fallbackDir = new BattleVfxDirector({ calloutClarity: true });
    fallbackDir.triggerLevelUp(Number.NaN, { x: Number.NaN, y: Number.POSITIVE_INFINITY }, '   ');
    expect(fallbackDir.getVisibleCalloutCount()).toBe(1);
    fallbackDir.update(0.15);
    const fbOverlay = createMomentsRecorder();
    const fbWorld = createMomentsRecorder();
    fallbackDir.draw(fbWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    fallbackDir.draw(fbOverlay.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanRecorder(fbWorld);
    assertCleanRecorder(fbOverlay);
    expect(fbOverlay.fillTexts.map((t) => t.text)).toEqual(['全队晋阶 · Lv.1']);
  });

  it('enforces reducedMotion (0 fills, 0 particles, 0 ivory, calm ellipses <= 0.45) and reducedStimulus (attenuated <= 0.45 columns, 0 ivory)', () => {
    // 1. reducedMotion
    const rmDir = new BattleVfxDirector({ reducedMotion: true });
    rmDir.triggerLevelUp(3, BATTLE_STAGE_SLOTS.allyFront);
    expect(rmDir.getActiveParticleCount()).toBe(0);
    rmDir.update(0.2);
    const rmWorld = createMomentsRecorder();
    rmDir.draw(rmWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rmWorld);
    expect(rmWorld.fills.length).toBe(0);
    expect(rmWorld.ellipses.length).toBe(2);
    expect(rmWorld.paints.filter((p) => isWarmIvoryStyle(p.style)).length).toBe(0);
    for (const p of rmWorld.paints) {
      expect(p.effectiveAlpha, 'reducedMotion level_up alpha <= 0.45').toBeLessThanOrEqual(0.451);
    }

    // 2. reducedStimulus (!reducedMotion)
    const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    rsDir.triggerLevelUp(6, BATTLE_STAGE_SLOTS.allyFront);
    expect(rsDir.getActiveParticleCount()).toBe(14);
    rsDir.update(0.22);
    const rsWorld = createMomentsRecorder();
    rsDir.draw(rsWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(rsWorld);
    expect(rsWorld.fills.length, 'reducedStimulus still renders 14 pooled particles + accents').toBeGreaterThanOrEqual(14);
    expect(
      rsWorld.paints.filter((p) => isWarmIvoryStyle(p.style)).length,
      'reducedStimulus level_up + particles must emit 0 #FFF6DF paints',
    ).toBe(0);
    // Verify ivory particles were substituted with PALETTE.amberBright (not inkDeep)
    expect(
      rsWorld.fills.some((f) => isColorTokenMatch(f, PALETTE.amberBright)),
      'Ivory particles under reducedStimulus substitute PALETTE.amberBright',
    ).toBe(true);

    const anchorX = BATTLE_STAGE_SLOTS.allyFront.x;
    const rsFlankingCols = rsWorld.strokeSegments.filter((seg) => {
      const dx = Math.abs(seg.x0 - anchorX);
      return Math.abs(seg.x0 - seg.x1) < 0.1 && Math.abs(seg.y1 - seg.y0) > 40 && dx >= 33 && dx <= 43;
    });
    expect(rsFlankingCols.length).toBe(4);
    for (const col of rsFlankingCols) {
      expect(col.effectiveAlpha, 'reducedStimulus flanking columns must stay <= 0.45 alpha').toBeLessThanOrEqual(0.451);
    }
  });

  it('renders cleanly on minimal Canvas2D mocks lacking ellipse, setLineDash, and createRadialGradient with zero NaN', () => {
    for (const opts of [
      {},
      { reducedMotion: true },
      { reducedMotion: false, reducedStimulus: true },
    ]) {
      const dir = new BattleVfxDirector(opts);
      dir.triggerLevelUp(2, BATTLE_STAGE_SLOTS.allyFront, '全属性+1');
      dir.triggerUnitDefeat('foe_min', BATTLE_STAGE_SLOTS.foeFront, 0, {
        element: 'metal',
        isBoss: true,
      });
      dir.update(0.18);
      const minRec = createMomentsRecorder({
        ellipse: false,
        setLineDash: false,
        createRadialGradient: false,
      });
      expect(() => {
        dir.draw(minRec.ctx, VIEWPORT.width, VIEWPORT.height, 'all');
      }).not.toThrow();
      assertCleanRecorder(minRec);
      expect(minRec.strokes).toBeGreaterThan(0);
    }
  });

  it('dedupes prior level-up callouts on repeated triggerLevelUp() in both modes and respects calloutClarity visible budget (P1-2)', () => {
    // 1. Repeated triggerLevelUp(4) -> triggerLevelUp(5) leaves strictly 2 callouts in BOTH modes
    for (const calloutClarity of [false, true]) {
      const dir = new BattleVfxDirector({ calloutClarity });
      dir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront);
      dir.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront);

      expect(
        dir.getVisibleCalloutCount(),
        `Repeated triggerLevelUp must leave strictly 2 callouts (calloutClarity=${String(calloutClarity)})`,
      ).toBe(2);

      dir.update(0.12);
      const overlayRec = createMomentsRecorder();
      dir.draw(overlayRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanRecorder(overlayRec);

      const texts = overlayRec.fillTexts.map((t) => t.text);
      expect(texts.length).toBe(2);
      expect(texts).toContain('全队晋阶 · Lv.5');
      expect(texts).toContain('气血+3 · 攻+1 · 防+1');
      expect(texts.some((t) => t.includes('Lv.4')), 'No stale Lv.4 callout').toBe(false);
      expect(texts.some((t) => t.includes('×2')), 'No coalesced ×2 duplicate statsNote').toBe(false);
    }

    // 2. Under 4 pre-existing combat callouts in calloutClarity: true, triggerLevelUp(5) keeps visible <= 4 and shows Lv.5
    const busyDir = new BattleVfxDirector({ calloutClarity: true });
    const combatTargets: ReadonlyArray<{ readonly id: string; readonly pos: Point2D; readonly dmg: number }> = [
      { id: 'foe_1', pos: BATTLE_STAGE_SLOTS.foeFront, dmg: 24 },
      { id: 'foe_2', pos: BATTLE_STAGE_SLOTS.foeBackSlots[0], dmg: 19 },
      { id: 'foe_3', pos: BATTLE_STAGE_SLOTS.foeBackSlots[1], dmg: 21 },
      { id: 'ally_2', pos: BATTLE_STAGE_SLOTS.allyBackSlots[0], dmg: 16 },
    ];
    for (let i = 0; i < combatTargets.length; i += 1) {
      const t = combatTargets[i]!;
      busyDir.trigger(
        makeEvent({ id: `pre_hit_${i}`, kind: 'hit', targetId: t.id, value: t.dmg }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: t.pos },
      );
    }
    expect(busyDir.getVisibleCalloutCount()).toBe(4);

    busyDir.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront);
    expect(busyDir.getVisibleCalloutCount()).toBeLessThanOrEqual(4);

    busyDir.update(0.1);
    const busyOverlay = createMomentsRecorder();
    busyDir.draw(busyOverlay.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanRecorder(busyOverlay);
    expect(busyDir.getVisibleCalloutCount()).toBeLessThanOrEqual(4);
    expect(busyOverlay.fillTexts.length).toBeLessThanOrEqual(4);
    expect(busyOverlay.fillTexts.some((t) => t.text === '全队晋阶 · Lv.5')).toBe(true);
  });

  it('[df3d5bb6 P1-1.1] centers explore-stage isLevelUp callouts cleanly above anchorPos and excludes explore minimap without battle-only shoves', () => {
    for (const calloutClarity of [false, true]) {
      // 1. Center explore stage (640, 360): banner stays centered near x ≈ 640 (NOT shoved +481px behind minimap!)
      const centerDir = new BattleVfxDirector({ calloutClarity });
      centerDir.triggerLevelUp(2, { x: 640, y: 360 });
      const centerCallouts = (
        centerDir as unknown as {
          callouts: Array<{ text: string; x: number; y: number; fontSize: number; banner: boolean }>;
        }
      ).callouts;
      expect(centerCallouts).toHaveLength(2);
      const banner = centerCallouts.find((c) => c.text === '全队晋阶 · Lv.2')!;
      const note = centerCallouts.find((c) => c.text === '气血+3 · 攻+1 · 防+1')!;
      expect(banner).toBeDefined();
      expect(note).toBeDefined();
      expect(
        Math.abs(banner.x - 640),
        `clarity=${calloutClarity} explore level-up banner drifted to x=${banner.x} instead of staying centered near 640`,
      ).toBeLessThanOrEqual(60);
      expect(Math.abs(note.x - 640)).toBeLessThanOrEqual(60);
      const bannerHalfW = Math.max(28, Math.ceil(banner.text.length * banner.fontSize * 0.48) + 6) + 20;
      expect(banner.x + bannerHalfW, 'center explore banner must stay strictly clear of minimap (x<=1050)').toBeLessThanOrEqual(1050);
      expect(Math.abs(banner.y - note.y), 'banner and statsNote must not overlap vertically').toBeGreaterThanOrEqual(34);

      // 2. Right-edge near top-right minimap (1160, 180): both banner and statsNote shift clear of minimap (x > 1050 && y < 316) & top bar (y < 56)
      const edgeDir = new BattleVfxDirector({ calloutClarity });
      edgeDir.triggerLevelUp(2, { x: 1160, y: 180 });
      const edgeCallouts = (
        edgeDir as unknown as {
          callouts: Array<{ text: string; x: number; y: number; fontSize: number; banner: boolean }>;
        }
      ).callouts;
      expect(edgeCallouts).toHaveLength(2);
      const edgeBanner = edgeCallouts.find((c) => c.text === '全队晋阶 · Lv.2')!;
      const edgeNote = edgeCallouts.find((c) => c.text === '气血+3 · 攻+1 · 防+1')!;
      for (const c of [edgeBanner, edgeNote]) {
        const halfW =
          Math.max(28, Math.ceil(c.text.length * c.fontSize * 0.48) + 6) + (c.banner ? 20 : 0);
        const halfH = Math.ceil(c.fontSize * 0.6) + 4;
        // Check both start (y) and peak rise (y - 48)
        for (const drawY of [c.y, c.y - 48]) {
          const topY = drawY - halfH;
          const botY = drawY + halfH;
          expect(topY, `"${c.text}" must clear top bar (y >= 56)`).toBeGreaterThanOrEqual(56);
          expect(botY, `"${c.text}" must clear bottom party dock (y <= 572)`).toBeLessThanOrEqual(572);
          const hitsMinimap = c.x + halfW > 1050 && topY < 316;
          expect(
            hitsMinimap,
            `clarity=${calloutClarity} right-edge "${c.text}" at (${c.x}, ${drawY}) collided with explore minimap (x>1050, y<316)`,
          ).toBe(false);
        }
      }
      const sepX = Math.abs(edgeBanner.x - edgeNote.x);
      const sepY = Math.abs(edgeBanner.y - edgeNote.y);
      expect(sepX >= 120 || sepY >= 34, 'right-edge banner and statsNote must not overlap').toBe(true);
    }
  });

  it('[df3d5bb6 P0-3.1] freezes drawLevelUp expanding plinth radii, column heights, and chevron liftY under reducedStimulus', () => {
    const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true, maxParticles: 0 });
    dir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront);

    // Sample at t = 0.15 (172.5ms) vs t = 0.55 (632.5ms) of 1150ms duration
    dir.update(0.1725);
    const earlyRec = createMomentsRecorder();
    dir.draw(earlyRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(earlyRec);

    dir.update(0.46); // total 632.5ms (t = 0.55)
    const lateRec = createMomentsRecorder();
    dir.draw(lateRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(lateRec);

    expect(earlyRec.ellipses.length).toBeGreaterThanOrEqual(3);
    expect(lateRec.ellipses.length).toBe(earlyRec.ellipses.length);
    expect(
      lateRec.ellipses.map((el) => ({ rx: Number(el.worldRx.toFixed(2)), ry: Number(el.worldRy.toFixed(2)) })),
      'reducedStimulus level_up plinth radii must remain static between t=0.15 and t=0.55',
    ).toEqual(
      earlyRec.ellipses.map((el) => ({ rx: Number(el.worldRx.toFixed(2)), ry: Number(el.worldRy.toFixed(2)) })),
    );

    // Static vertical column segments & static chevron path vertices (zero expanding rise)
    const earlyVertYs = earlyRec.pathVertices.map((pt) => Number(pt.y.toFixed(2)));
    const lateVertYs = lateRec.pathVertices.map((pt) => Number(pt.y.toFixed(2)));
    expect(earlyVertYs.length).toBeGreaterThan(10);
    expect(
      lateVertYs,
      'reducedStimulus level_up columns and chevrons must stay at static Y between t=0.15 and t=0.55',
    ).toEqual(earlyVertYs);

    // Zero #FFF6DF and flanking columns <= 0.45 alpha
    expect(earlyRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
    expect(lateRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
    const anchorX = BATTLE_STAGE_SLOTS.allyFront.x;
    for (const rec of [earlyRec, lateRec]) {
      const cols = rec.strokeSegments.filter((seg) => {
        const dx = Math.abs(seg.x0 - anchorX);
        return Math.abs(seg.x0 - seg.x1) < 0.1 && Math.abs(seg.y1 - seg.y0) > 40 && dx >= 33 && dx <= 43;
      });
      expect(cols.length).toBe(4);
      for (const col of cols) {
        expect(col.effectiveAlpha).toBeLessThanOrEqual(0.451);
      }
    }
  });

  it('[P2-3] schedules triggerLevelUp stage effect, 14 ascension particles, and both callouts with optional clamped delayMs while keeping isActive() true and delayMs=0 bit-for-bit identical', () => {
    // 1. Delayed level-up (delayMs = 420): stays active while delayed, emits 0 visible draws before 420ms, then renders cleanly after 420ms
    const delayed = new BattleVfxDirector();
    delayed.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront, '气血+3 · 攻+1 · 防+1', 420);

    expect(delayed.isActive(), 'isActive() must be true while level-up is delayed (ageMs < 0)').toBe(true);
    expect(delayed.getActiveEffectCount()).toBe(3);
    expect(delayed.getActiveParticleCount()).toBe(14);
    expect(delayed.getVisibleCalloutCount()).toBe(0);

    // At t = 0ms and t = 200ms (< 420ms): zero world/overlay draws
    for (const dt of [0, 0.2]) {
      if (dt > 0) delayed.update(dt);
      expect(delayed.isActive()).toBe(true);
      expect(delayed.getVisibleCalloutCount()).toBe(0);
      const wRec = createMomentsRecorder();
      const oRec = createMomentsRecorder();
      delayed.draw(wRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      delayed.draw(oRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanRecorder(wRec);
      assertCleanRecorder(oRec);
      expect(wRec.strokes, `t=${dt * 1000}ms world strokes must be 0 before delayMs`).toBe(0);
      expect(wRec.fills.length, `t=${dt * 1000}ms world fills must be 0 before delayMs`).toBe(0);
      expect(oRec.fillTexts.length, `t=${dt * 1000}ms overlay callouts must be 0 before delayMs`).toBe(0);
    }

    // Advance +260ms -> t = 460ms (40ms into level-up): renders plinth ellipses, columns, particles, and both callouts
    delayed.update(0.26);
    expect(delayed.isActive()).toBe(true);
    expect(delayed.getVisibleCalloutCount()).toBe(2);
    const activeWorld = createMomentsRecorder();
    const activeOverlay = createMomentsRecorder();
    delayed.draw(activeWorld.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    delayed.draw(activeOverlay.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanRecorder(activeWorld);
    assertCleanRecorder(activeOverlay);
    expect(activeWorld.ellipses.length).toBeGreaterThanOrEqual(3);
    expect(activeWorld.fills.length).toBeGreaterThan(14);
    expect(activeOverlay.fillTexts.map((t) => t.text)).toContain('全队晋阶 · Lv.5');
    expect(activeOverlay.fillTexts.map((t) => t.text)).toContain('气血+3 · 攻+1 · 防+1');

    // Expire cleanly after full 420 + 1150ms lifetime
    delayed.update(1.2);
    expect(delayed.isActive()).toBe(false);
    expect(delayed.getActiveEffectCount()).toBe(0);
    expect(delayed.getActiveParticleCount()).toBe(0);

    // 2. delayMs = 0 (explicit) vs omitted 4th arg are 100% bit-for-bit identical
    const omittedDir = new BattleVfxDirector();
    const zeroDir = new BattleVfxDirector();
    omittedDir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '气血+3 · 攻+1 · 防+1');
    zeroDir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '气血+3 · 攻+1 · 防+1', 0);
    omittedDir.update(0.22);
    zeroDir.update(0.22);
    const omW = createMomentsRecorder();
    const zrW = createMomentsRecorder();
    const omO = createMomentsRecorder();
    const zrO = createMomentsRecorder();
    omittedDir.draw(omW.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    zeroDir.draw(zrW.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    omittedDir.draw(omO.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    zeroDir.draw(zrO.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(zrW.ellipses).toStrictEqual(omW.ellipses);
    expect(zrW.pathVertices).toStrictEqual(omW.pathVertices);
    expect(zrW.fills).toStrictEqual(omW.fills);
    expect(zrO.fillTexts).toStrictEqual(omO.fillTexts);

    // 3. Clamping: > 800ms clamps to 800ms; negative / NaN / Infinity clamp to 0ms
    const clampedHi = new BattleVfxDirector();
    clampedHi.triggerLevelUp(6, BATTLE_STAGE_SLOTS.allyFront, '攻+2', 1500);
    clampedHi.update(0.75); // 750ms < 800ms
    expect(clampedHi.isActive()).toBe(true);
    expect(clampedHi.getVisibleCalloutCount()).toBe(0);
    clampedHi.update(0.08); // 830ms > 800ms
    expect(clampedHi.getVisibleCalloutCount()).toBe(2);

    for (const badDelay of [-120, Number.NaN, Number.POSITIVE_INFINITY]) {
      const badDir = new BattleVfxDirector();
      badDir.triggerLevelUp(3, BATTLE_STAGE_SLOTS.allyFront, '防+1', badDelay);
      expect(badDir.isActive()).toBe(true);
      expect(badDir.getVisibleCalloutCount()).toBe(2);
    }

    // 4. reducedMotion: true keeps isActive() true while delayed and renders calm static effect after delay
    const rmDelayed = new BattleVfxDirector({ reducedMotion: true });
    rmDelayed.triggerLevelUp(3, BATTLE_STAGE_SLOTS.allyFront, '气血+3', 300);
    expect(rmDelayed.isActive()).toBe(true);
    expect(rmDelayed.getActiveParticleCount()).toBe(0);
    expect(rmDelayed.getVisibleCalloutCount()).toBe(0);
    rmDelayed.update(0.15);
    const rmEarly = createMomentsRecorder();
    rmDelayed.draw(rmEarly.ctx, VIEWPORT.width, VIEWPORT.height, 'all');
    expect(rmEarly.strokes).toBe(0);
    expect(rmEarly.fillTexts).toHaveLength(0);
    rmDelayed.update(0.2); // 350ms
    expect(rmDelayed.getVisibleCalloutCount()).toBe(2);
    const rmActive = createMomentsRecorder();
    rmDelayed.draw(rmActive.ctx, VIEWPORT.width, VIEWPORT.height, 'all');
    assertCleanRecorder(rmActive);
    expect(rmActive.ellipses.length).toBe(2);
    expect(rmActive.fillTexts.map((t) => t.text)).toContain('全队晋阶 · Lv.3');
  });

  it('[P1-4b] forwards safeDelay into BattleVfxDirector.trigger("swap") for unit motions, swap_pedestal, particles, and callout with zero-delay bit-for-bit parity', () => {
    const swapEv = makeEvent({
      id: 'p14b_swap_delayed',
      kind: 'swap',
      sourceId: 'ally_1',
      targetId: 'ally_2',
    });
    const swapCtx = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.allyBack,
    };

    // 1. Delayed swap (delayMs = 240): silent & identity transforms before 240ms, then active after 240ms
    const delayed = new BattleVfxDirector();
    delayed.trigger(swapEv, { ...swapCtx, delayMs: 240 });
    expect(delayed.isActive()).toBe(true);
    expect(delayed.getVisibleCalloutCount()).toBe(0);

    for (const dt of [0, 0.12]) {
      if (dt > 0) delayed.update(dt);
      expect(delayed.getUnitTransform('ally_1')).toEqual({
        offsetX: 0,
        offsetY: 0,
        scaleX: 1,
        scaleY: 1,
        hitFlash: 0,
        alpha: 1,
      });
      expect(delayed.getUnitTransform('ally_2')).toEqual({
        offsetX: 0,
        offsetY: 0,
        scaleX: 1,
        scaleY: 1,
        hitFlash: 0,
        alpha: 1,
      });
      expect(delayed.getVisibleCalloutCount()).toBe(0);
      const wRec = createMomentsRecorder();
      const oRec = createMomentsRecorder();
      delayed.draw(wRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      delayed.draw(oRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      assertCleanRecorder(wRec);
      assertCleanRecorder(oRec);
      expect(wRec.strokes, `swap world strokes must be 0 at t=${dt * 1000}ms (< 240ms)`).toBe(0);
      expect(wRec.fills.length, `swap particles must be 0 at t=${dt * 1000}ms (< 240ms)`).toBe(0);
      expect(oRec.fillTexts.length, `swap callout must be 0 at t=${dt * 1000}ms (< 240ms)`).toBe(0);
    }

    // Advance +180ms -> t = 300ms (60ms into swap): matches immediate swap at t = 60ms!
    delayed.update(0.18);
    const immediate = new BattleVfxDirector();
    immediate.trigger(swapEv, swapCtx);
    immediate.update(0.06);

    expect(delayed.getVisibleCalloutCount()).toBe(1);
    const delRetreat = delayed.getUnitTransform('ally_1');
    const immRetreat = immediate.getUnitTransform('ally_1');
    const delEnter = delayed.getUnitTransform('ally_2');
    const immEnter = immediate.getUnitTransform('ally_2');
    expect(Math.hypot(delRetreat.offsetX, delRetreat.offsetY)).toBeGreaterThan(2);
    expect(Math.hypot(delEnter.offsetX, delEnter.offsetY)).toBeGreaterThan(2);
    expect(delRetreat.offsetX).toBeCloseTo(immRetreat.offsetX, 4);
    expect(delRetreat.offsetY).toBeCloseTo(immRetreat.offsetY, 4);
    expect(delEnter.offsetX).toBeCloseTo(immEnter.offsetX, 4);
    expect(delEnter.offsetY).toBeCloseTo(immEnter.offsetY, 4);

    const delW = createMomentsRecorder();
    const delO = createMomentsRecorder();
    delayed.draw(delW.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    delayed.draw(delO.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    assertCleanRecorder(delW);
    assertCleanRecorder(delO);
    expect(delW.ellipses.length).toBeGreaterThanOrEqual(2);
    expect(delW.fills.length).toBeGreaterThanOrEqual(6);
    expect(delO.fillTexts.map((t) => t.text)).toContain('换阵');

    // Clean expiry
    delayed.update(1.0);
    expect(delayed.isActive()).toBe(false);
    expect(delayed.getActiveEffectCount()).toBe(0);
    expect(delayed.getActiveParticleCount()).toBe(0);

    // 2. delayMs = 0 (explicit) vs omitted delayMs are bit-for-bit identical (no -0 artifacts)
    const swapZero = new BattleVfxDirector();
    const swapOmit = new BattleVfxDirector();
    swapZero.trigger(swapEv, { ...swapCtx, delayMs: 0 });
    swapOmit.trigger(swapEv, swapCtx);
    swapZero.update(0.06);
    swapOmit.update(0.06);
    expect(swapZero.getUnitTransform('ally_1')).toStrictEqual(swapOmit.getUnitTransform('ally_1'));
    expect(swapZero.getUnitTransform('ally_2')).toStrictEqual(swapOmit.getUnitTransform('ally_2'));
    const zW = createMomentsRecorder();
    const oW = createMomentsRecorder();
    swapZero.draw(zW.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    swapOmit.draw(oW.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(zW.ellipses).toStrictEqual(oW.ellipses);
    expect(zW.fills).toStrictEqual(oW.fills);

    // 3. beginTurnStep() discards unshown delayed swap before it starts
    const cancelDir = new BattleVfxDirector();
    cancelDir.trigger(swapEv, { ...swapCtx, delayMs: 300 });
    cancelDir.update(0.05);
    cancelDir.beginTurnStep();
    expect(cancelDir.getActiveEffectCount()).toBe(0);
    expect(cancelDir.getActiveParticleCount()).toBe(0);
  });
});

// Keep WARM_IVORY_GLOW imported & verified against Tier-1 constant
describe('VFX Split 3 — Token Sanity', () => {
  it('locks WARM_IVORY_GLOW to #FFF6DF', () => {
    expect(WARM_IVORY_GLOW).toBe('#FFF6DF');
  });
});

describe('R7 — Shield-Absorb Ripple Bounce, Shield-Pierce Lance & Blocked-Shield Resolver', () => {
  it('resolves exact positive blockedByShield from attack_resolved and status_damage events with safe 0 fallbacks', () => {
    const events: SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: 'a0',
        targetUid: 'f0',
        skillId: 'echo_bell',
        damage: 4,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 9,
      },
      {
        type: 'status_damage',
        targetUid: 'f0',
        statusId: 'corrode',
        damage: 0,
        blockedByShield: 6,
        remainingHp: 40,
        stacks: 2,
      },
      {
        type: 'shield_broken',
        targetUid: 'f0',
      },
    ];

    expect(resolveSimEventBlockedByShield('sim_12_0', events)).toBe(9);
    expect(resolveSimEventBlockedByShield('sim_12_1', events)).toBe(6);
    expect(resolveSimEventBlockedByShield('sim_12_2', events)).toBe(0);
    expect(resolveSimEventBlockedByShield('sim_12_99', events)).toBe(0);
    expect(resolveSimEventBlockedByShield('custom_ev', events)).toBe(0);
    expect(resolveSimEventBlockedByShield('sim_12_0', [])).toBe(0);
  });

  it('spawns shield_absorb world ripple + rebounding jade sparks on shielded hits with full reducedMotion/reducedStimulus & delayMs parity', () => {
    const hitEv: BattleEventView = {
      id: 'r7_shield_absorb_hit',
      kind: 'hit',
      sourceId: 'ally_1',
      targetId: 'foe_1',
      value: 0,
      effectiveness: 'neutral',
      label: '盾 -12',
    };
    const baseCtx = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal' as ElementId,
    };

    // 1) Full mode: shieldAbsorbed > 0 adds 1 stage effect + extra rebounding jade sparks vs plain hit
    const plain = new BattleVfxDirector();
    plain.trigger(hitEv, baseCtx);
    const plainFxCount = plain.getActiveEffectCount();
    const plainParticles = plain.getActiveParticleCount();

    const absorbed = new BattleVfxDirector();
    absorbed.trigger(hitEv, { ...baseCtx, shieldAbsorbed: 12 });
    expect(absorbed.getActiveEffectCount()).toBe(plainFxCount + 1);
    expect(absorbed.getActiveParticleCount()).toBeGreaterThan(plainParticles);

    absorbed.update(0.08);
    const recFull = createMomentsRecorder();
    absorbed.draw(recFull.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(recFull);
    // Shield absorb draws crisp jade/water hexagonal ripple + directional facing deflection arc
    const hasShieldIcePaint = recFull.paints.some(
      (p) =>
        p.style.toUpperCase().includes('7AD4C8') ||
        p.style.includes('122, 212, 200') ||
        p.style.toUpperCase().includes('6DBAE0') ||
        p.style.includes('109, 186, 224'),
    );
    expect(hasShieldIcePaint, 'shield_absorb must paint jade/elWater strokes').toBe(true);
    expect(recFull.arcs.length).toBeGreaterThanOrEqual(1);

    // Clean expiry
    absorbed.update(0.8);
    expect(absorbed.getActiveEffectCount()).toBe(0);
    expect(absorbed.getActiveParticleCount()).toBe(0);

    // 2) reducedMotion: true -> shield_absorb itself is strictly stroke-only (0 extra fills, 0 particles), zero #FFF6DF/#FFFFFF
    const plainRm = new BattleVfxDirector({ reducedMotion: true });
    plainRm.trigger(hitEv, baseCtx);
    plainRm.update(0.08);
    const recPlainRm = createMomentsRecorder();
    plainRm.draw(recPlainRm.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    const rmDir = new BattleVfxDirector({ reducedMotion: true });
    rmDir.trigger(hitEv, { ...baseCtx, shieldAbsorbed: 12 });
    expect(rmDir.getActiveParticleCount()).toBe(0);
    rmDir.update(0.08);
    const recRm = createMomentsRecorder();
    rmDir.draw(recRm.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(recRm);
    expect(recRm.fills.length).toBe(recPlainRm.fills.length);
    expect(recRm.strokes).toBeGreaterThan(recPlainRm.strokes);

    // 3) reducedStimulus: true -> static radius (same geometry at 50ms vs 200ms) and zero #FFF6DF/#FFFFFF
    const rsDirA = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    const rsDirB = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    const corrodeEv: BattleEventView = {
      id: 'r7_corrode_absorb',
      kind: 'corrode_tick',
      sourceId: null,
      targetId: 'foe_1',
      value: 0,
      effectiveness: null,
      label: '盾 -6',
    };
    rsDirA.trigger(corrodeEv, { targetPos: BATTLE_STAGE_SLOTS.foeFront, shieldAbsorbed: 6 });
    rsDirB.trigger(corrodeEv, { targetPos: BATTLE_STAGE_SLOTS.foeFront, shieldAbsorbed: 6 });
    rsDirA.update(0.05);
    rsDirB.update(0.2);
    const recRsA = createMomentsRecorder();
    const recRsB = createMomentsRecorder();
    rsDirA.draw(recRsA.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    rsDirB.draw(recRsB.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(recRsA);
    assertCleanRecorder(recRsB);
    expect(
      recRsA.paints.some(
        (p) => p.style.toUpperCase().includes('FFF6DF') || p.style.includes('255, 246, 223'),
      ),
    ).toBe(false);
    // Shield absorb's two facing deflection arcs stay calm/static under reducedStimulus
    expect(recRsA.arcs.length).toBeGreaterThanOrEqual(2);
    expect(recRsB.arcs.length).toBeGreaterThanOrEqual(2);
    expect(recRsA.arcs[recRsA.arcs.length - 2]!.worldRadius).toBeCloseTo(
      recRsB.arcs[recRsB.arcs.length - 2]!.worldRadius,
      3,
    );
    expect(recRsA.arcs[recRsA.arcs.length - 1]!.worldRadius).toBeCloseTo(
      recRsB.arcs[recRsB.arcs.length - 1]!.worldRadius,
      3,
    );

    // 4) Delayed shield_absorb stays invisible until delayMs elapses
    const delayed = new BattleVfxDirector();
    delayed.trigger(corrodeEv, {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      shieldAbsorbed: 8,
      delayMs: 200,
    });
    delayed.update(0.1);
    const preRec = createMomentsRecorder();
    delayed.draw(preRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(preRec.strokes).toBe(0);
    delayed.update(0.16);
    const postRec = createMomentsRecorder();
    delayed.draw(postRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(postRec);
    expect(postRec.strokes).toBeGreaterThan(0);

    // 5) shieldAbsorbed: 0 vs omitted is identical
    const zeroAbs = new BattleVfxDirector();
    zeroAbs.trigger(hitEv, { ...baseCtx, shieldAbsorbed: 0 });
    expect(zeroAbs.getActiveEffectCount()).toBe(plainFxCount);
    expect(zeroAbs.getActiveParticleCount()).toBe(plainParticles);
  });

  it('spawns shield_pierce sheared-hexagon + piercing lance on piercesShield (taking precedence over shieldAbsorbed) with calm/back-row parity', () => {
    const hitEv: BattleEventView = {
      id: 'r7_shield_pierce_hit',
      kind: 'hit',
      sourceId: 'ally_1',
      targetId: 'foe_2',
      value: 24,
      effectiveness: 'advantage',
      label: '24',
    };
    const backCtx = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      element: 'fire' as ElementId,
    };

    const plain = new BattleVfxDirector();
    plain.trigger(hitEv, backCtx);
    const plainFxCount = plain.getActiveEffectCount();
    const plainParticles = plain.getActiveParticleCount();

    const pierced = new BattleVfxDirector();
    pierced.trigger(hitEv, {
      ...backCtx,
      piercesShield: true,
      shieldAbsorbed: 10, // piercesShield takes precedence (adds exactly 1 stage effect, NOT 2!)
    });
    expect(pierced.getActiveEffectCount()).toBe(plainFxCount + 1);
    expect(pierced.getActiveParticleCount()).toBeGreaterThan(plainParticles);

    pierced.update(0.08);
    const recFull = createMomentsRecorder();
    pierced.draw(recFull.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(recFull);
    // Must paint both amber-gold piercing lance and split jade shield halves
    const hasAmber = recFull.paints.some(
      (p) =>
        p.style.toUpperCase().includes('F2C57C') ||
        p.style.includes('242, 197, 124'),
    );
    const hasJadeShield = recFull.paints.some(
      (p) =>
        p.style.toUpperCase().includes('7AD4C8') ||
        p.style.includes('122, 212, 200') ||
        p.style.toUpperCase().includes('6DBAE0') ||
        p.style.includes('109, 186, 224'),
    );
    expect(hasAmber, 'shield_pierce must paint amber-gold lance').toBe(true);
    expect(hasJadeShield, 'shield_pierce must paint bisected shield halves').toBe(true);

    // Clean expiry
    pierced.update(0.9);
    expect(pierced.getActiveEffectCount()).toBe(0);
    expect(pierced.getActiveParticleCount()).toBe(0);

    // reducedMotion: true -> shield_pierce itself adds 0 fills & 0 particles, balanced save/restore
    const plainRm = new BattleVfxDirector({ reducedMotion: true });
    plainRm.trigger(hitEv, backCtx);
    plainRm.update(0.08);
    const recPlainRm = createMomentsRecorder();
    plainRm.draw(recPlainRm.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    const rmDir = new BattleVfxDirector({ reducedMotion: true });
    rmDir.trigger(hitEv, { ...backCtx, piercesShield: true });
    expect(rmDir.getActiveParticleCount()).toBe(0);
    rmDir.update(0.08);
    const recRm = createMomentsRecorder();
    rmDir.draw(recRm.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(recRm);
    expect(recRm.fills.length).toBe(recPlainRm.fills.length);
    expect(recRm.strokes).toBeGreaterThan(recPlainRm.strokes);

    // reducedStimulus: true -> shield_pierce adds zero #FFF6DF/#FFFFFF flares & clean strokes
    const plainRs = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    plainRs.trigger(hitEv, backCtx);
    plainRs.update(0.08);
    const recPlainRs = createMomentsRecorder();
    plainRs.draw(recPlainRs.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    const isIvoryPaint = (style: string): boolean =>
      style.toUpperCase().includes('FFF6DF') || style.includes('255, 246, 223');

    const rsDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    rsDir.trigger(hitEv, { ...backCtx, piercesShield: true });
    rsDir.update(0.08);
    const recRs = createMomentsRecorder();
    rsDir.draw(recRs.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    assertCleanRecorder(recRs);
    expect(recRs.paints.filter((p) => isIvoryPaint(p.style)).length).toBe(
      recPlainRs.paints.filter((p) => isIvoryPaint(p.style)).length,
    );
    expect(recRs.strokes).toBeGreaterThan(recPlainRs.strokes);
  });

  it('[R7 P2-2 & P2-3] coalesces same-target same-beat shield_absorb/shield_pierce on multi-hit strikes and aims corrode_tick deflection toward arena center', () => {
    // 1. Multi-hit same-beat shield_absorb coalesces into a single StageEffect while distinct beats stay separate
    const absDir = new BattleVfxDirector();
    const absInternal = absDir as unknown as {
      stageEffects: Array<{ kind: string; targetId: string | null; angle: number; scale: number }>;
    };
    const multiHitA: BattleEventView = {
      id: 'r7_coal_abs_1',
      kind: 'hit',
      sourceId: 'ally_1',
      targetId: 'foe_1',
      value: 0,
      effectiveness: 'neutral',
      label: '盾 -4',
    };
    const multiHitB: BattleEventView = { ...multiHitA, id: 'r7_coal_abs_2', label: '盾 -14' };
    absDir.trigger(multiHitA, {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
      shieldAbsorbed: 4,
    });
    absDir.trigger(multiHitB, {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
      shieldAbsorbed: 14,
    });
    expect(absInternal.stageEffects.filter((e) => e.kind === 'shield_absorb').length).toBe(1);
    // Distinct beat (delayMs: 200) remains its own StageEffect
    absDir.trigger({ ...multiHitA, id: 'r7_coal_abs_3' }, {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
      shieldAbsorbed: 8,
      delayMs: 200,
    });
    expect(absInternal.stageEffects.filter((e) => e.kind === 'shield_absorb').length).toBe(2);

    // 2. Multi-hit same-beat shield_pierce coalesces into a single StageEffect
    const prcDir = new BattleVfxDirector();
    const prcInternal = prcDir as unknown as {
      stageEffects: Array<{ kind: string; targetId: string | null }>;
    };
    prcDir.trigger(
      { ...multiHitA, id: 'r7_coal_prc_1', value: 12, label: '12' },
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        piercesShield: true,
      },
    );
    prcDir.trigger(
      { ...multiHitA, id: 'r7_coal_prc_2', value: 12, label: '12' },
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        piercesShield: true,
      },
    );
    expect(prcInternal.stageEffects.filter((e) => e.kind === 'shield_pierce').length).toBe(1);

    // 3. corrode_tick shield_absorb faces center stage (Math.PI on right-side foe, 0 on left-side ally)
    const dirCenter = new BattleVfxDirector();
    const centerInternal = dirCenter as unknown as {
      stageEffects: Array<{ kind: string; targetId: string | null; angle: number }>;
    };
    dirCenter.trigger(
      {
        id: 'r7_corrode_foe_center',
        kind: 'corrode_tick',
        sourceId: null,
        targetId: 'foe_1',
        value: 0,
        effectiveness: null,
        label: '盾 -5',
      },
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, shieldAbsorbed: 5 },
    );
    dirCenter.trigger(
      {
        id: 'r7_corrode_ally_center',
        kind: 'corrode_tick',
        sourceId: null,
        targetId: 'ally_1',
        value: 0,
        effectiveness: null,
        label: '盾 -5',
      },
      { targetPos: BATTLE_STAGE_SLOTS.allyFront, shieldAbsorbed: 5 },
    );
    const foeFx = centerInternal.stageEffects.find(
      (e) => e.kind === 'shield_absorb' && e.targetId === 'foe_1',
    );
    const allyFx = centerInternal.stageEffects.find(
      (e) => e.kind === 'shield_absorb' && e.targetId === 'ally_1',
    );
    expect(foeFx?.angle).toBeCloseTo(Math.PI, 5);
    expect(allyFx?.angle).toBeCloseTo(0, 5);
  });
});
