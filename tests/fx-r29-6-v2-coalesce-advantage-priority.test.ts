import { describe, expect, it } from 'vitest';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import type { SkillVisualTier } from '../src/render/fxSkillCatalog';
import { ELEMENT_COLORS, PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import {
  WARM_IVORY_GLOW,
  isAdvantageStrike,
  type ElementalEffectView,
} from '../src/render/vfxElements';
import type { BattleEventView } from '../src/ui/viewModel';

interface InspectableStageEffect extends ElementalEffectView {
  kind: string;
  targetId: string | null;
  sourceId?: string | null;
  isShieldBreak?: boolean;
  hasShieldOverlay?: boolean;
  multiHitIndex?: number;
}

interface DirectorInternals {
  stageEffects: InspectableStageEffect[];
}

function getInternals(dir: BattleVfxDirector): DirectorInternals {
  return dir as unknown as DirectorInternals;
}

const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];

function makeEvent(
  overrides: Partial<BattleEventView> & { id: string; kind: BattleEventView['kind'] },
): BattleEventView {
  return {
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 32,
    label: '',
    effectiveness: 'neutral',
    ...overrides,
  };
}

function parseRgb(style: string): readonly [number, number, number] | null {
  const s = style.trim().toLowerCase();
  if (s.startsWith('#') && s.length === 7) {
    return [
      Number.parseInt(s.slice(1, 3), 16),
      Number.parseInt(s.slice(3, 5), 16),
      Number.parseInt(s.slice(5, 7), 16),
    ];
  }
  const m = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)/.exec(s);
  if (m) {
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  return null;
}

function isHexStyle(style: string, hex: string): boolean {
  const a = parseRgb(style);
  const b = parseRgb(hex);
  if (!a || !b) return false;
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function createCanvasRecorder() {
  const strokeStyles: string[] = [];
  const fillStyles: string[] = [];
  const nonFinite: string[] = [];
  let depth = 0;
  let minDepth = 0;
  let shadowBlurMax = 0;

  let state = {
    fillStyle: PALETTE.inkDeep as string,
    strokeStyle: PALETTE.inkDeep as string,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    shadowBlur: 0,
  };
  const stack: Array<typeof state> = [];

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      if (!Number.isFinite(vals[i])) {
        nonFinite.push(`${label}[${i}]=${String(vals[i])}`);
      }
    }
  };

  const ctx = {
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
      if (v > shadowBlurMax) shadowBlurMax = v;
    },
    font: '14px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    miterLimit: 10,
    globalCompositeOperation: 'source-over',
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
    translate(tx: number, ty: number): void {
      checkFinite('translate', [tx, ty]);
    },
    scale(sx: number, sy: number): void {
      checkFinite('scale', [sx, sy]);
    },
    rotate(ang: number): void {
      checkFinite('rotate', [ang]);
    },
    beginPath(): void {},
    closePath(): void {},
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
    },
    bezierCurveTo(
      c1x: number,
      c1y: number,
      c2x: number,
      c2y: number,
      x: number,
      y: number,
    ): void {
      checkFinite('bezierCurveTo', [c1x, c1y, c2x, c2y, x, y]);
    },
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      checkFinite('arc', [x, y, r, sa, ea]);
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      sa: number,
      ea: number,
    ): void {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      fillStyles.push(state.fillStyle);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      strokeStyles.push(state.strokeStyle);
    },
    setLineDash(): void {},
    fill(): void {
      fillStyles.push(state.fillStyle);
    },
    stroke(): void {
      strokeStyles.push(state.strokeStyle);
    },
    measureText(text: string): { width: number } {
      return { width: text.length * 10 };
    },
    fillText(): void {},
    strokeText(): void {},
    createRadialGradient(): { addColorStop: () => void } {
      return { addColorStop: () => {} };
    },
    createLinearGradient(): { addColorStop: () => void } {
      return { addColorStop: () => {} };
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    strokeStyles,
    fillStyles,
    nonFinite,
    getDepth: () => depth,
    getMinDepth: () => minDepth,
    getShadowBlurMax: () => shadowBlurMax,
    countAmberStrokes: () => strokeStyles.filter((s) => isHexStyle(s, PALETTE.amberBright)).length,
    countIvoryPaints: () =>
      [...strokeStyles, ...fillStyles].filter((s) => isHexStyle(s, WARM_IVORY_GLOW)).length,
  };
}

function isolateEffectKind(dir: BattleVfxDirector, kind: string): InspectableStageEffect[] {
  const internals = getInternals(dir);
  internals.stageEffects = internals.stageEffects.filter((fx) => fx.kind === kind);
  return internals.stageEffects;
}

describe('[R29-6][P2] pushStageEffect same-beat coalescing advantage & heavy highlight priority', () => {
  it('preserves PALETTE.amberBright & advantage semantics symmetrically for neutral standard + advantage standard across all 5 elements and untyped hits', () => {
    const baseCtx: VfxTriggerContext = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    };

    for (const element of [...ALL_ELEMENTS, undefined] as const) {
      type OrderSnapshot = {
        strike: InspectableStageEffect;
        proj?: InspectableStageEffect;
        residue?: InspectableStageEffect;
        sigil?: InspectableStageEffect;
        flash: InspectableStageEffect;
      };
      const resultsByOrder: Partial<Record<'neutralFirst' | 'advantageFirst', OrderSnapshot>> = {};

      for (const order of ['neutralFirst', 'advantageFirst'] as const) {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        const neutralSpec = {
          ev: makeEvent({
            id: `r29_6_std_neu_${element ?? 'untyped'}_${order}`,
            kind: 'hit',
            effectiveness: 'neutral',
            value: 28,
          }),
          ctx: { ...baseCtx, element },
        };
        const advSpec = {
          ev: makeEvent({
            id: `r29_6_std_adv_${element ?? 'untyped'}_${order}`,
            kind: 'hit',
            effectiveness: 'advantage',
            value: 42,
          }),
          ctx: { ...baseCtx, element },
        };
        const seq = order === 'neutralFirst' ? [neutralSpec, advSpec] : [advSpec, neutralSpec];
        dir.trigger(seq[0]!.ev, { ...seq[0]!.ctx, delayMs: 0 });
        dir.trigger(seq[1]!.ev, { ...seq[1]!.ctx, delayMs: 10 });

        const effects = getInternals(dir).stageEffects;
        const strikes = effects.filter((e) => e.kind === 'strike_arc');
        const flashes = effects.filter((e) => e.kind === 'impact_flash');
        expect(strikes, `${element ?? 'untyped'} ${order}: 1 coalesced strike_arc`).toHaveLength(1);
        expect(flashes, `${element ?? 'untyped'} ${order}: 1 coalesced impact_flash`).toHaveLength(1);

        const strike = strikes[0]!;
        const flash = flashes[0]!;
        expect(strike.color, `${element ?? 'untyped'} ${order}: strike_arc amberBright`).toBe(
          PALETTE.amberBright,
        );
        expect(strike.isHeavy, `${element ?? 'untyped'} ${order}: strike_arc isHeavy`).toBe(true);
        expect(strike.isDisadvantage, `${element ?? 'untyped'} ${order}: strike_arc unresisted`).not.toBe(
          true,
        );
        expect(
          isAdvantageStrike(strike),
          `${element ?? 'untyped'} ${order}: isAdvantageStrike(strike_arc) must be true`,
        ).toBe(true);
        expect(flash.color, `${element ?? 'untyped'} ${order}: impact_flash amberBright`).toBe(
          PALETTE.amberBright,
        );
        expect(flash.isHeavy, `${element ?? 'untyped'} ${order}: impact_flash isHeavy`).toBe(true);

        let proj: InspectableStageEffect | undefined;
        let residue: InspectableStageEffect | undefined;
        let sigil: InspectableStageEffect | undefined;
        if (element !== undefined) {
          const projs = effects.filter((e) => e.kind === 'element_projectile');
          const residues = effects.filter((e) => e.kind === 'element_residue');
          const sigils = effects.filter((e) => e.kind === 'cast_sigil');
          expect(projs, `${element} ${order}: 1 coalesced element_projectile`).toHaveLength(1);
          expect(residues, `${element} ${order}: 1 coalesced element_residue`).toHaveLength(1);
          expect(sigils, `${element} ${order}: 1 coalesced cast_sigil`).toHaveLength(1);

          proj = projs[0]!;
          residue = residues[0]!;
          sigil = sigils[0]!;
          expect(proj.color, `${element} ${order}: element_projectile amberBright`).toBe(
            PALETTE.amberBright,
          );
          expect(proj.secondaryColor, `${element} ${order}: element_projectile element secondary`).toBe(
            ELEMENT_COLORS[element],
          );
          expect(residue.color, `${element} ${order}: element_residue amberBright`).toBe(
            PALETTE.amberBright,
          );
          expect(residue.isDisadvantage, `${element} ${order}: residue unresisted`).not.toBe(true);
          expect(sigil.color, `${element} ${order}: cast_sigil amberBright`).toBe(
            PALETTE.amberBright,
          );
        }

        resultsByOrder[order] = { strike, proj, residue, sigil, flash };
      }

      const neutralFirst = resultsByOrder.neutralFirst;
      const advantageFirst = resultsByOrder.advantageFirst;
      expect(neutralFirst).toBeDefined();
      expect(advantageFirst).toBeDefined();
      if (!neutralFirst || !advantageFirst) {
        throw new Error('Expected both neutralFirst and advantageFirst coalescing snapshots');
      }

      // Order symmetry check: neutralFirst vs advantageFirst must agree on all semantic & magnitude fields
      expect(neutralFirst.strike.color).toBe(advantageFirst.strike.color);
      expect(neutralFirst.strike.secondaryColor).toBe(advantageFirst.strike.secondaryColor);
      expect(neutralFirst.strike.isHeavy).toBe(advantageFirst.strike.isHeavy);
      expect(neutralFirst.strike.scale).toBeCloseTo(advantageFirst.strike.scale, 5);
      expect(neutralFirst.strike.durationMs).toBe(advantageFirst.strike.durationMs);
      if (element !== undefined) {
        expect(neutralFirst.proj!.color).toBe(advantageFirst.proj!.color);
        expect(neutralFirst.residue!.color).toBe(advantageFirst.residue!.color);
        expect(neutralFirst.sigil!.color).toBe(advantageFirst.sigil!.color);
      }
    }
  });

  it('preserves PALETTE.amberBright AND ultimate tier/scale/duration symmetrically when coalescing neutral ultimate + advantage standard/light/heavy', () => {
    for (const advTier of ['light', undefined, 'heavy'] as readonly (SkillVisualTier | undefined)[]) {
      for (const element of ['water', 'wood', 'fire', 'metal', 'earth'] as const) {
        const snapshots: Array<{
          strike: InspectableStageEffect;
          proj: InspectableStageEffect;
          residue: InspectableStageEffect;
          sigil: InspectableStageEffect;
        }> = [];

        for (const ultFirst of [true, false] as const) {
          const dir = new BattleVfxDirector({ maxParticles: 0 });
          const ultHit = {
            ev: makeEvent({
              id: `r29_6_ult_neu_${element}_${advTier ?? 'std'}_${String(ultFirst)}`,
              kind: 'hit',
              effectiveness: 'neutral',
              value: 76,
            }),
            ctx: {
              sourcePos: BATTLE_STAGE_SLOTS.allyFront,
              targetPos: BATTLE_STAGE_SLOTS.foeFront,
              element,
              skillTier: 'ultimate' as const,
            },
          };
          const advHit = {
            ev: makeEvent({
              id: `r29_6_adv_${element}_${advTier ?? 'std'}_${String(ultFirst)}`,
              kind: 'hit',
              effectiveness: 'advantage',
              value: 44,
            }),
            ctx: {
              sourcePos: BATTLE_STAGE_SLOTS.allyFront,
              targetPos: BATTLE_STAGE_SLOTS.foeFront,
              element,
              skillTier: advTier,
            },
          };
          const pair = ultFirst ? [ultHit, advHit] : [advHit, ultHit];
          dir.trigger(pair[0]!.ev, { ...pair[0]!.ctx, delayMs: 0 });
          dir.trigger(pair[1]!.ev, { ...pair[1]!.ctx, delayMs: 12 });

          const fx = getInternals(dir).stageEffects;
          const strike = fx.find((e) => e.kind === 'strike_arc')!;
          const proj = fx.find((e) => e.kind === 'element_projectile')!;
          const residue = fx.find((e) => e.kind === 'element_residue')!;
          const sigil = fx.find((e) => e.kind === 'cast_sigil')!;
          const tag = `${element} ult+${advTier ?? 'std'} ultFirst=${String(ultFirst)}`;

          // Must preserve gold advantage highlight on ALL choreography phases
          expect(strike.color, `${tag}: strike_arc color`).toBe(PALETTE.amberBright);
          expect(strike.isHeavy, `${tag}: strike_arc isHeavy`).toBe(true);
          expect(strike.isDisadvantage, `${tag}: strike_arc unresisted`).not.toBe(true);
          expect(isAdvantageStrike(strike), `${tag}: isAdvantageStrike`).toBe(true);
          expect(strike.skillTier, `${tag}: strike_arc keeps ultimate tier`).toBe('ultimate');
          expect(strike.durationMs, `${tag}: strike_arc keeps ultimate duration`).toBe(340);
          expect(strike.scale, `${tag}: strike_arc keeps >= ultimate scale`).toBeGreaterThanOrEqual(
            1.24,
          );

          expect(proj.color, `${tag}: element_projectile color`).toBe(PALETTE.amberBright);
          expect(proj.skillTier, `${tag}: element_projectile keeps ultimate tier`).toBe('ultimate');
          expect(proj.isHeavy, `${tag}: element_projectile keeps isHeavy`).toBe(true);
          expect(proj.durationMs, `${tag}: element_projectile keeps ultimate duration`).toBe(185);
          expect(proj.scale, `${tag}: element_projectile keeps >= ultimate scale`).toBeCloseTo(
            1.28,
            4,
          );

          expect(residue.color, `${tag}: element_residue color`).toBe(PALETTE.amberBright);
          expect(residue.skillTier, `${tag}: element_residue keeps ultimate tier`).toBe('ultimate');
          expect(residue.isHeavy, `${tag}: element_residue keeps isHeavy`).toBe(true);
          expect(residue.isDisadvantage, `${tag}: element_residue unresisted`).not.toBe(true);
          expect(residue.durationMs, `${tag}: element_residue keeps ultimate duration`).toBe(760);
          expect(residue.scale, `${tag}: element_residue keeps ultimate scale`).toBeCloseTo(
            1.24,
            4,
          );

          expect(sigil.color, `${tag}: cast_sigil color`).toBe(PALETTE.amberBright);
          expect(sigil.skillTier, `${tag}: cast_sigil keeps ultimate tier`).toBe('ultimate');
          expect(sigil.isHeavy, `${tag}: cast_sigil keeps isHeavy`).toBe(true);

          snapshots.push({ strike, proj, residue, sigil });
        }

        // Strict arrival-order symmetry between ultFirst=true and ultFirst=false
        const [a, b] = snapshots;
        expect(a!.strike.color).toBe(b!.strike.color);
        expect(a!.strike.skillTier).toBe(b!.strike.skillTier);
        expect(a!.strike.scale).toBeCloseTo(b!.strike.scale, 5);
        expect(a!.strike.durationMs).toBe(b!.strike.durationMs);
        expect(a!.proj.color).toBe(b!.proj.color);
        expect(a!.proj.skillTier).toBe(b!.proj.skillTier);
        expect(a!.residue.color).toBe(b!.residue.color);
        expect(a!.residue.skillTier).toBe(b!.residue.skillTier);
        expect(a!.residue.durationMs).toBe(b!.residue.durationMs);
      }
    }
  });

  it('preserves PALETTE.amberBright, clears isDisadvantage, and prunes resisted_deflect symmetrically for resisted (light/heavy/ultimate) + advantage light', () => {
    for (const disTier of ['light', 'heavy', 'ultimate'] as const) {
      for (const disFirst of [true, false] as const) {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        const disHit = {
          ev: makeEvent({
            id: `r29_6_dis_${disTier}_${String(disFirst)}`,
            kind: 'hit',
            effectiveness: 'disadvantage',
            value: 14,
          }),
          ctx: {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'water' as const,
            skillTier: disTier,
          },
        };
        const advHit = {
          ev: makeEvent({
            id: `r29_6_adv_vs_dis_${disTier}_${String(disFirst)}`,
            kind: 'hit',
            effectiveness: 'advantage',
            value: 36,
          }),
          ctx: {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'water' as const,
            skillTier: 'light' as const,
          },
        };
        const pair = disFirst ? [disHit, advHit] : [advHit, disHit];
        dir.trigger(pair[0]!.ev, { ...pair[0]!.ctx, delayMs: 0 });
        dir.trigger(pair[1]!.ev, { ...pair[1]!.ctx, delayMs: 8 });

        const fx = getInternals(dir).stageEffects;
        const tag = `dis(${disTier})+adv(light) disFirst=${String(disFirst)}`;
        expect(
          fx.filter((e) => e.kind === 'resisted_deflect'),
          `${tag}: 0 resisted_deflect after advantage coalesce`,
        ).toHaveLength(0);

        const strike = fx.find((e) => e.kind === 'strike_arc')!;
        const proj = fx.find((e) => e.kind === 'element_projectile')!;
        const residue = fx.find((e) => e.kind === 'element_residue')!;

        expect(strike.color, `${tag}: strike_arc amberBright`).toBe(PALETTE.amberBright);
        expect(strike.isHeavy, `${tag}: strike_arc isHeavy`).toBe(true);
        expect(strike.isDisadvantage, `${tag}: strike_arc clears isDisadvantage`).toBe(false);
        expect(isAdvantageStrike(strike), `${tag}: isAdvantageStrike`).toBe(true);
        expect(strike.skillTier, `${tag}: strike_arc keeps max tier`).toBe(disTier);

        expect(proj.color, `${tag}: projectile amberBright`).toBe(PALETTE.amberBright);
        expect(proj.skillTier, `${tag}: projectile keeps max tier`).toBe(disTier);

        expect(residue.color, `${tag}: residue amberBright`).toBe(PALETTE.amberBright);
        expect(residue.isDisadvantage, `${tag}: residue clears isDisadvantage`).not.toBe(true);
        expect(residue.skillTier, `${tag}: residue keeps max tier`).toBe(disTier);
      }
    }
  });

  it('preserves PALETTE.amberBright when smaller-scale advantage AoE coalesces with larger-scale neutral single-target hit (and on dual-target aoe_sweep)', () => {
    // 1. Neutral single-target (scale 1.0 / flash 1.064) + Advantage AoE (scale 0.8x)
    for (const neutralFirst of [true, false] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      const neutralSingle = {
        ev: makeEvent({
          id: `r29_6_aoe_neu_${String(neutralFirst)}`,
          kind: 'hit',
          effectiveness: 'neutral',
          value: 45,
        }),
        ctx: {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'wood' as const,
          skillTier: 'ultimate' as const,
          isAoe: false,
        },
      };
      const advAoe = {
        ev: makeEvent({
          id: `r29_6_aoe_adv_${String(neutralFirst)}`,
          kind: 'hit',
          effectiveness: 'advantage',
          value: 34,
        }),
        ctx: {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'wood' as const,
          isAoe: true,
        },
      };
      const pair = neutralFirst ? [neutralSingle, advAoe] : [advAoe, neutralSingle];
      dir.trigger(pair[0]!.ev, { ...pair[0]!.ctx, delayMs: 0 });
      dir.trigger(pair[1]!.ev, { ...pair[1]!.ctx, delayMs: 10 });

      const fx = getInternals(dir).stageEffects;
      const strike = fx.find((e) => e.kind === 'strike_arc')!;
      const proj = fx.find((e) => e.kind === 'element_projectile')!;
      const residue = fx.find((e) => e.kind === 'element_residue')!;
      const flash = fx.find((e) => e.kind === 'impact_flash')!;

      expect(strike.color, `neutralFirst=${String(neutralFirst)}: strike_arc`).toBe(
        PALETTE.amberBright,
      );
      expect(isAdvantageStrike(strike)).toBe(true);
      expect(proj.color, `neutralFirst=${String(neutralFirst)}: element_projectile`).toBe(
        PALETTE.amberBright,
      );
      expect(residue.color, `neutralFirst=${String(neutralFirst)}: element_residue`).toBe(
        PALETTE.amberBright,
      );
      expect(flash.color, `neutralFirst=${String(neutralFirst)}: impact_flash`).toBe(
        PALETTE.amberBright,
      );
      expect(flash.isHeavy, `neutralFirst=${String(neutralFirst)}: impact_flash isHeavy`).toBe(
        true,
      );
    }

    // 2. Dual-target AoE sweep: Front enemy neutral/resisted + Back enemy advantage (both orders, elemental & untyped)
    for (const element of ['water', undefined] as const) {
      for (const neutralFirst of [true, false] as const) {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        const frontTarget = {
          ev: makeEvent({
            id: `r29_6_sweep_front_${element ?? 'untyped'}_${String(neutralFirst)}`,
            kind: 'hit',
            sourceId: 'ally_1',
            targetId: 'foe_front',
            effectiveness: 'neutral',
            value: 30,
          }),
          ctx: {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            isAoe: true,
            aoeTargetCount: 2,
            aoeSpanPos: BATTLE_STAGE_SLOTS.foeBack,
          },
        };
        const backAdvTarget = {
          ev: makeEvent({
            id: `r29_6_sweep_back_${element ?? 'untyped'}_${String(neutralFirst)}`,
            kind: 'hit',
            sourceId: 'ally_1',
            targetId: 'foe_back',
            effectiveness: 'advantage',
            value: 48,
          }),
          ctx: {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeBack,
            element,
            isAoe: true,
            aoeTargetCount: 2,
            aoeSpanPos: BATTLE_STAGE_SLOTS.foeFront,
          },
        };
        const pair = neutralFirst
          ? [frontTarget, backAdvTarget]
          : [backAdvTarget, frontTarget];
        dir.trigger(pair[0]!.ev, { ...pair[0]!.ctx, delayMs: 0 });
        dir.trigger(pair[1]!.ev, { ...pair[1]!.ctx, delayMs: 0 });

        const sweeps = getInternals(dir).stageEffects.filter((e) => e.kind === 'aoe_sweep');
        expect(sweeps, `aoe_sweep ${element ?? 'untyped'} coalesces to 1`).toHaveLength(1);
        expect(
          sweeps[0]!.color,
          `aoe_sweep ${element ?? 'untyped'} neutralFirst=${String(neutralFirst)} must preserve amberBright`,
        ).toBe(PALETTE.amberBright);
      }
    }
  });

  it('handles dual-ally cross-element same-beat residue coalescing and all 6 permutations of 3-way coalescing with exact order invariance', () => {
    // 1. Dual-ally cross-element combo on same target: Ally Front Fire Neutral Ultimate + Ally Back Water Advantage Light
    const dualSnapshots: InspectableStageEffect[] = [];
    for (const fireFirst of [true, false] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      const fireUlt = {
        ev: makeEvent({
          id: `r29_6_dual_fire_${String(fireFirst)}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          effectiveness: 'neutral',
          value: 80,
        }),
        ctx: {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire' as const,
          skillTier: 'ultimate' as const,
        },
      };
      const waterAdv = {
        ev: makeEvent({
          id: `r29_6_dual_water_${String(fireFirst)}`,
          kind: 'hit',
          sourceId: 'ally_2',
          targetId: 'foe_1',
          effectiveness: 'advantage',
          value: 46,
        }),
        ctx: {
          sourcePos: BATTLE_STAGE_SLOTS.allyBack,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'water' as const,
          skillTier: 'light' as const,
        },
      };
      const pair = fireFirst ? [fireUlt, waterAdv] : [waterAdv, fireUlt];
      dir.trigger(pair[0]!.ev, { ...pair[0]!.ctx, delayMs: 0 });
      dir.trigger(pair[1]!.ev, { ...pair[1]!.ctx, delayMs: 12 });

      const residues = getInternals(dir).stageEffects.filter((e) => e.kind === 'element_residue');
      expect(residues).toHaveLength(1);
      const res = residues[0]!;
      expect(res.color).toBe(PALETTE.amberBright);
      expect(res.element).toBe('water');
      expect(res.secondaryColor).toBe(PALETTE.elWater);
      expect(res.skillTier).toBe('ultimate');
      expect(res.durationMs).toBe(760);
      expect(res.scale).toBeCloseTo(1.24, 4);
      expect(res.isHeavy).toBe(true);
      expect(res.isDisadvantage).not.toBe(true);
      dualSnapshots.push(res);
    }
    expect(dualSnapshots[0]!.element).toBe(dualSnapshots[1]!.element);
    expect(dualSnapshots[0]!.color).toBe(dualSnapshots[1]!.color);
    expect(dualSnapshots[0]!.skillTier).toBe(dualSnapshots[1]!.skillTier);

    // 2. All 6 permutations of 3 same-beat hits: Neutral Ultimate, Advantage Light, Disadvantage Heavy
    const specs = [
      { key: 'neuUlt', effectiveness: 'neutral' as const, skillTier: 'ultimate' as const },
      { key: 'advLight', effectiveness: 'advantage' as const, skillTier: 'light' as const },
      { key: 'disHeavy', effectiveness: 'disadvantage' as const, skillTier: 'heavy' as const },
    ];
    const perms = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ] as const;

    for (const perm of perms) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      const label = perm.map((idx) => specs[idx]!.key).join('->');
      for (let step = 0; step < perm.length; step += 1) {
        const s = specs[perm[step]!]!;
        dir.trigger(
          makeEvent({
            id: `r29_6_perm_${label}_${step}`,
            kind: 'hit',
            effectiveness: s.effectiveness,
            value: 30 + step * 5,
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'water',
            skillTier: s.skillTier,
            delayMs: step * 8,
          },
        );
      }
      const fx = getInternals(dir).stageEffects;
      const strike = fx.find((e) => e.kind === 'strike_arc')!;
      const proj = fx.find((e) => e.kind === 'element_projectile')!;
      const residue = fx.find((e) => e.kind === 'element_residue')!;

      expect(strike.color, `${label}: strike_arc`).toBe(PALETTE.amberBright);
      expect(strike.skillTier, `${label}: strike_arc tier`).toBe('ultimate');
      expect(strike.isHeavy, `${label}: strike_arc isHeavy`).toBe(true);
      expect(strike.isDisadvantage, `${label}: strike_arc unresisted`).toBe(false);
      expect(isAdvantageStrike(strike), `${label}: isAdvantageStrike`).toBe(true);
      expect(strike.durationMs, `${label}: strike_arc duration`).toBe(340);

      expect(proj.color, `${label}: projectile`).toBe(PALETTE.amberBright);
      expect(proj.skillTier, `${label}: projectile tier`).toBe('ultimate');
      expect(proj.isHeavy, `${label}: projectile isHeavy`).toBe(true);
      expect(proj.durationMs, `${label}: projectile duration`).toBe(185);

      expect(residue.color, `${label}: residue`).toBe(PALETTE.amberBright);
      expect(residue.skillTier, `${label}: residue tier`).toBe('ultimate');
      expect(residue.isHeavy, `${label}: residue isHeavy`).toBe(true);
      expect(residue.isDisadvantage, `${label}: residue unresisted`).not.toBe(true);
      expect(residue.durationMs, `${label}: residue duration`).toBe(760);
    }
  });

  it('renders actual PALETTE.amberBright breakthrough chevron and residue notches on Canvas2D in BOTH arrival orders and preserves calm-mode multi-hit advantage parity', () => {
    // 1. Water & Wood have 0 inherent PALETTE.amberBright strokes on neutral ultimate strike_arc & residue,
    //    so amberBright strokes prove drawAdvantageBreakthroughAccent + star + drawAdvantageResidueNotches actually rendered.
    for (const element of ['water', 'wood'] as const) {
      const neutralOnly = new BattleVfxDirector({ maxParticles: 0 });
      neutralOnly.trigger(
        makeEvent({ id: `r29_6_base_neu_${element}`, kind: 'hit', effectiveness: 'neutral', value: 70 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element,
          skillTier: 'ultimate',
        },
      );
      const baseStrikeDir = new BattleVfxDirector({ maxParticles: 0 });
      baseStrikeDir.trigger(
        makeEvent({ id: `r29_6_base_s_${element}`, kind: 'hit', effectiveness: 'neutral', value: 70 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element,
          skillTier: 'ultimate',
        },
      );
      isolateEffectKind(baseStrikeDir, 'strike_arc');
      baseStrikeDir.update(0.06);
      const baseStrikeRec = createCanvasRecorder();
      baseStrikeDir.draw(baseStrikeRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

      isolateEffectKind(neutralOnly, 'element_residue');
      neutralOnly.update(0.25);
      const baseResidueRec = createCanvasRecorder();
      neutralOnly.draw(baseResidueRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(baseResidueRec.strokeStyles.length, `${element} neutral residue actually draws`).toBeGreaterThan(0);
      expect(baseResidueRec.countAmberStrokes(), `${element} neutral residue has 0 amber strokes`).toBe(0);

      for (const ultFirst of [true, false] as const) {
        // Strike Canvas2D check
        const strikeDir = new BattleVfxDirector({ maxParticles: 0 });
        const ult = {
          ev: makeEvent({
            id: `r29_6_draw_s_ult_${element}_${String(ultFirst)}`,
            kind: 'hit',
            effectiveness: 'neutral',
            value: 70,
          }),
          ctx: {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            skillTier: 'ultimate' as const,
          },
        };
        const adv = {
          ev: makeEvent({
            id: `r29_6_draw_s_adv_${element}_${String(ultFirst)}`,
            kind: 'hit',
            effectiveness: 'advantage',
            value: 38,
          }),
          ctx: {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element,
            skillTier: 'light' as const,
          },
        };
        const seq = ultFirst ? [ult, adv] : [adv, ult];
        strikeDir.trigger(seq[0]!.ev, { ...seq[0]!.ctx, delayMs: 0 });
        strikeDir.trigger(seq[1]!.ev, { ...seq[1]!.ctx, delayMs: 10 });
        isolateEffectKind(strikeDir, 'strike_arc');
        strikeDir.update(0.06);
        const sRec = createCanvasRecorder();
        strikeDir.draw(sRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(sRec.nonFinite).toEqual([]);
        expect(sRec.getDepth()).toBe(0);
        expect(sRec.getMinDepth()).toBe(0);
        expect(sRec.getShadowBlurMax()).toBe(0);
        expect(
          sRec.countAmberStrokes(),
          `${element} ultFirst=${String(ultFirst)} coalesced strike_arc must render amberBright breakthrough + star strokes`,
        ).toBeGreaterThan(baseStrikeRec.countAmberStrokes());

        // Residue Canvas2D check (advance past combined hitstop + 55ms residue onset so residue blooms)
        const resDir = new BattleVfxDirector({ maxParticles: 0 });
        resDir.trigger(seq[0]!.ev, { ...seq[0]!.ctx, delayMs: 0 });
        resDir.trigger(seq[1]!.ev, { ...seq[1]!.ctx, delayMs: 10 });
        isolateEffectKind(resDir, 'element_residue');
        resDir.update(0.25);
        const rRec = createCanvasRecorder();
        resDir.draw(rRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(rRec.nonFinite).toEqual([]);
        expect(rRec.getDepth()).toBe(0);
        expect(rRec.getMinDepth()).toBe(0);
        expect(
          rRec.countAmberStrokes(),
          `${element} ultFirst=${String(ultFirst)} coalesced element_residue must render amberBright piercing notches`,
        ).toBeGreaterThan(0);
      }
    }

    // 2. Calm modes (reducedMotion & reducedStimulus): 0ms-stagger multi-hit where hit #0 is neutral and hit #1 is advantage (and vice versa)
    for (const mode of [
      { label: 'reducedMotion', opts: { reducedMotion: true, reducedStimulus: false, maxParticles: 0 } },
      { label: 'reducedStimulus', opts: { reducedMotion: false, reducedStimulus: true, maxParticles: 0 } },
    ] as const) {
      for (const advSecond of [true, false] as const) {
        const dir = new BattleVfxDirector(mode.opts);
        const eff0 = advSecond ? ('neutral' as const) : ('advantage' as const);
        const eff1 = advSecond ? ('advantage' as const) : ('neutral' as const);
        dir.trigger(
          makeEvent({
            id: `r29_6_calm_mh0_${mode.label}_${String(advSecond)}`,
            kind: 'hit',
            effectiveness: eff0,
            value: 20,
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'water',
            skillTier: 'light',
            multiHitIndex: 0,
            multiHitTotal: 2,
            delayMs: 0,
          },
        );
        dir.trigger(
          makeEvent({
            id: `r29_6_calm_mh1_${mode.label}_${String(advSecond)}`,
            kind: 'hit',
            effectiveness: eff1,
            value: 30,
          }),
          {
            sourcePos: BATTLE_STAGE_SLOTS.allyFront,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'water',
            skillTier: 'light',
            multiHitIndex: 1,
            multiHitTotal: 2,
            delayMs: 0,
          },
        );

        const fx = getInternals(dir).stageEffects;
        const strikes = fx.filter((e) => e.kind === 'strike_arc');
        const projs = fx.filter((e) => e.kind === 'element_projectile');
        expect(strikes, `${mode.label} advSecond=${String(advSecond)}: 1 coalesced strike_arc`).toHaveLength(1);
        expect(projs, `${mode.label} advSecond=${String(advSecond)}: 1 coalesced projectile`).toHaveLength(1);
        if (mode.opts.reducedMotion) {
          expect(fx.filter((e) => e.kind === 'impact_flash')).toHaveLength(0);
        }
        expect(strikes[0]!.color).toBe(PALETTE.amberBright);
        expect(strikes[0]!.isHeavy).toBe(true);
        expect(isAdvantageStrike(strikes[0]!)).toBe(true);
        expect(projs[0]!.color).toBe(PALETTE.amberBright);

        dir.update(0.06);
        const rec = createCanvasRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(rec.nonFinite).toEqual([]);
        expect(rec.getDepth()).toBe(0);
        expect(rec.countAmberStrokes()).toBeGreaterThan(0);
        if (mode.opts.reducedMotion) {
          expect(rec.countIvoryPaints(), 'reducedMotion must emit 0 #FFF6DF').toBe(0);
        }
      }
    }
  });

  it('keeps non-coalesced single calls, crit/resisted-crit precedence, shield_break flash priority, and >30ms separate beats completely intact', () => {
    const pos: { sourcePos: Point2D; targetPos: Point2D } = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    };

    // 1. Non-coalesced single calls remain untouched
    const neuLightDir = new BattleVfxDirector({ maxParticles: 0 });
    neuLightDir.trigger(
      makeEvent({ id: 'r29_6_single_neu_light', kind: 'hit', effectiveness: 'neutral', value: 20 }),
      { ...pos, element: 'water', skillTier: 'light' },
    );
    const neuStrike = getInternals(neuLightDir).stageEffects.find((e) => e.kind === 'strike_arc')!;
    const neuProj = getInternals(neuLightDir).stageEffects.find((e) => e.kind === 'element_projectile')!;
    const neuRes = getInternals(neuLightDir).stageEffects.find((e) => e.kind === 'element_residue')!;
    expect(neuStrike.color).toBe(PALETTE.elWater);
    expect(neuStrike.isHeavy).toBe(false);
    expect(isAdvantageStrike(neuStrike)).toBe(false);
    expect(neuProj.color).toBe(PALETTE.elWater);
    expect(neuProj.isHeavy).toBe(false);
    expect(neuRes.color).toBe(PALETTE.elWater);
    expect(neuRes.isHeavy).toBe(false);

    const advLightDir = new BattleVfxDirector({ maxParticles: 0 });
    advLightDir.trigger(
      makeEvent({ id: 'r29_6_single_adv_light', kind: 'hit', effectiveness: 'advantage', value: 32 }),
      { ...pos, element: 'water', skillTier: 'light' },
    );
    const advStrike = getInternals(advLightDir).stageEffects.find((e) => e.kind === 'strike_arc')!;
    const advProj = getInternals(advLightDir).stageEffects.find((e) => e.kind === 'element_projectile')!;
    const advRes = getInternals(advLightDir).stageEffects.find((e) => e.kind === 'element_residue')!;
    expect(advStrike.color).toBe(PALETTE.amberBright);
    expect(advStrike.isHeavy).toBe(true);
    expect(isAdvantageStrike(advStrike)).toBe(true);
    expect(advProj.color).toBe(PALETTE.amberBright);
    expect(advProj.isHeavy).toBe(false);
    expect(advRes.color).toBe(PALETTE.amberBright);
    expect(advRes.isHeavy).toBe(false);

    // 2. Resisted crit + resisted ultimate hit (both orders) keeps isCrit, isDisadvantage, amberBright, ultimate tier, 0 resisted_deflect
    for (const critFirst of [true, false] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      const resCrit = {
        ev: makeEvent({
          id: `r29_6_res_crit_${String(critFirst)}`,
          kind: 'crit',
          effectiveness: 'disadvantage',
          value: 40,
        }),
        ctx: { ...pos, element: 'fire' as const, skillTier: 'light' as const },
      };
      const resUlt = {
        ev: makeEvent({
          id: `r29_6_res_ult_${String(critFirst)}`,
          kind: 'hit',
          effectiveness: 'disadvantage',
          value: 35,
        }),
        ctx: { ...pos, element: 'fire' as const, skillTier: 'ultimate' as const },
      };
      const pair = critFirst ? [resCrit, resUlt] : [resUlt, resCrit];
      dir.trigger(pair[0]!.ev, { ...pair[0]!.ctx, delayMs: 0 });
      dir.trigger(pair[1]!.ev, { ...pair[1]!.ctx, delayMs: 10 });

      const fx = getInternals(dir).stageEffects;
      expect(fx.filter((e) => e.kind === 'resisted_deflect')).toHaveLength(0);
      const strike = fx.find((e) => e.kind === 'strike_arc')!;
      const res = fx.find((e) => e.kind === 'element_residue')!;
      expect(strike.isCrit).toBe(true);
      expect(strike.isDisadvantage).toBe(true);
      expect(strike.color).toBe(PALETTE.amberBright);
      expect(strike.skillTier).toBe('ultimate');
      expect(res.isCrit).toBe(true);
      expect(res.isDisadvantage).toBe(true);
      expect(res.color).toBe(PALETTE.amberBright);
      expect(res.skillTier).toBe('ultimate');
    }

    // 3. Same-beat shield_break + advantage/crit impact_flash preserves shield_break elWater in BOTH arrival orders
    for (const breakFirst of [true, false] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      const advHit = {
        ev: makeEvent({ id: `r29_6_sb_adv_${String(breakFirst)}`, kind: 'crit', effectiveness: 'advantage', value: 60 }),
        ctx: { ...pos, element: 'fire' as const, skillTier: 'heavy' as const },
      };
      const sb = {
        ev: makeEvent({ id: `r29_6_sb_brk_${String(breakFirst)}`, kind: 'shield_break', value: 0, label: '破盾' }),
        ctx: { targetPos: pos.targetPos },
      };
      const pair = breakFirst ? [sb, advHit] : [advHit, sb];
      dir.trigger(pair[0]!.ev, { ...pair[0]!.ctx, delayMs: 0 });
      dir.trigger(pair[1]!.ev, { ...pair[1]!.ctx, delayMs: 0 });
      const flashes = getInternals(dir).stageEffects.filter((e) => e.kind === 'impact_flash');
      expect(flashes).toHaveLength(1);
      expect(flashes[0]!.color).toBe(PALETTE.elWater);
      expect(flashes[0]!.isShieldBreak).toBe(true);
      expect(flashes[0]!.scale).toBeCloseTo(1.65, 4);
    }

    // 4. Separate beats (> 30ms apart) do NOT falsely coalesce strike_arc or element_projectile
    const sepDir = new BattleVfxDirector({ maxParticles: 0 });
    sepDir.trigger(
      makeEvent({ id: 'r29_6_sep_neu', kind: 'hit', effectiveness: 'neutral', value: 24 }),
      { ...pos, element: 'wood', skillTier: 'light', delayMs: 0 },
    );
    sepDir.trigger(
      makeEvent({ id: 'r29_6_sep_adv', kind: 'hit', effectiveness: 'advantage', value: 38 }),
      { ...pos, element: 'wood', skillTier: 'light', delayMs: 45 },
    );
    const sepStrikes = getInternals(sepDir).stageEffects.filter((e) => e.kind === 'strike_arc');
    const sepProjs = getInternals(sepDir).stageEffects.filter((e) => e.kind === 'element_projectile');
    expect(sepStrikes).toHaveLength(2);
    expect(sepProjs).toHaveLength(2);
    expect(sepStrikes[0]!.color).toBe(PALETTE.elWood);
    expect(sepStrikes[1]!.color).toBe(PALETTE.amberBright);
    expect(sepProjs[0]!.color).toBe(PALETTE.elWood);
    expect(sepProjs[1]!.color).toBe(PALETTE.amberBright);
  });

  it('[Regression A] preserves impact_flash isCrit and crit secondaryColor (elFire) over larger-scale water advantage ultimate in both arrival orders', () => {
    const pos: { sourcePos: Point2D; targetPos: Point2D } = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    };

    for (const critEffectiveness of ['neutral', 'disadvantage'] as const) {
      const snapshots: InspectableStageEffect[] = [];
      for (const critFirst of [true, false] as const) {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        const fireAoeCritLight = {
          ev: makeEvent({
            id: `r29_6_v2_regA_crit_${critEffectiveness}_${String(critFirst)}`,
            kind: 'crit',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            effectiveness: critEffectiveness,
            value: 48,
          }),
          ctx: {
            ...pos,
            element: 'fire' as const,
            skillTier: 'light' as const,
            isAoe: true,
          },
        };
        const waterSingleAdvUlt = {
          ev: makeEvent({
            id: `r29_6_v2_regA_adv_${critEffectiveness}_${String(critFirst)}`,
            kind: 'hit',
            sourceId: 'ally_2',
            targetId: 'foe_1',
            effectiveness: 'advantage',
            value: 84,
          }),
          ctx: {
            sourcePos: BATTLE_STAGE_SLOTS.allyBack,
            targetPos: BATTLE_STAGE_SLOTS.foeFront,
            element: 'water' as const,
            skillTier: 'ultimate' as const,
            isAoe: false,
          },
        };

        const seq = critFirst
          ? [fireAoeCritLight, waterSingleAdvUlt]
          : [waterSingleAdvUlt, fireAoeCritLight];
        dir.trigger(seq[0]!.ev, { ...seq[0]!.ctx, delayMs: 0 });
        dir.trigger(seq[1]!.ev, { ...seq[1]!.ctx, delayMs: 10 });

        const flashes = getInternals(dir).stageEffects.filter((e) => e.kind === 'impact_flash');
        const tag = `regA eff=${critEffectiveness} critFirst=${String(critFirst)}`;
        expect(flashes, `${tag}: coalesces to 1 impact_flash`).toHaveLength(1);
        const flash = flashes[0]!;
        expect(flash.isCrit, `${tag}: impact_flash keeps isCrit=true`).toBe(true);
        expect(flash.isDisadvantage, `${tag}: unresisted advantage clears isDisadvantage`).not.toBe(
          true,
        );
        expect(flash.color, `${tag}: impact_flash keeps amberBright`).toBe(PALETTE.amberBright);
        expect(
          flash.secondaryColor,
          `${tag}: impact_flash keeps fire crit secondaryColor (elFire) instead of water elWater`,
        ).toBe(PALETTE.elFire);
        expect(flash.element, `${tag}: impact_flash keeps fire element`).toBe('fire');
        expect(flash.scale, `${tag}: impact_flash keeps max scale 1.288`).toBeCloseTo(1.288, 3);
        expect(flash.durationMs, `${tag}: impact_flash keeps max duration 145`).toBe(145);
        expect(flash.isHeavy, `${tag}: impact_flash isHeavy`).toBe(true);
        snapshots.push(flash);
      }

      // Bidirectional arrival-order invariance
      expect(snapshots[0]!.isCrit).toBe(snapshots[1]!.isCrit);
      expect(snapshots[0]!.isDisadvantage).toBe(snapshots[1]!.isDisadvantage);
      expect(snapshots[0]!.color).toBe(snapshots[1]!.color);
      expect(snapshots[0]!.secondaryColor).toBe(snapshots[1]!.secondaryColor);
      expect(snapshots[0]!.element).toBe(snapshots[1]!.element);
      expect(snapshots[0]!.scale).toBeCloseTo(snapshots[1]!.scale, 5);
      expect(snapshots[0]!.durationMs).toBe(snapshots[1]!.durationMs);
    }

    // Standalone crit impact_flash metadata propagation (both neutral & resisted crit)
    for (const eff of ['neutral', 'disadvantage'] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.trigger(
        makeEvent({
          id: `r29_6_v2_regA_single_crit_${eff}`,
          kind: 'crit',
          effectiveness: eff,
          value: 44,
        }),
        { ...pos, element: 'fire', skillTier: 'light', isAoe: true },
      );
      const flash = getInternals(dir).stageEffects.find((e) => e.kind === 'impact_flash')!;
      expect(flash.scale).toBeCloseTo(1.2, 4);
      expect(flash.isCrit).toBe(true);
      if (eff === 'disadvantage') {
        expect(flash.isDisadvantage).toBe(true);
      } else {
        expect(flash.isDisadvantage).toBeUndefined();
      }
    }
  });

  it('[Regression B] untyped aoe_sweep preserves unresisted textPrimary over resisted ultimate AND preserves crit secondaryColor over advantage ultimate in both arrival orders', () => {
    const sweepBase = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      element: undefined,
      isAoe: true,
      aoeTargetCount: 2,
    };

    // B1: Untyped resisted ultimate (PALETTE.textMuted, isDisadvantage=true) + untyped neutral light (PALETTE.textPrimary)
    const b1Snapshots: InspectableStageEffect[] = [];
    for (const resistedFirst of [true, false] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      const resistedUlt = {
        ev: makeEvent({
          id: `r29_6_v2_regB1_res_ult_${String(resistedFirst)}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_front',
          effectiveness: 'disadvantage',
          value: 28,
        }),
        ctx: {
          ...sweepBase,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          aoeSpanPos: BATTLE_STAGE_SLOTS.foeBack,
          skillTier: 'ultimate' as const,
        },
      };
      const neutralLight = {
        ev: makeEvent({
          id: `r29_6_v2_regB1_neu_light_${String(resistedFirst)}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_back',
          effectiveness: 'neutral',
          value: 24,
        }),
        ctx: {
          ...sweepBase,
          targetPos: BATTLE_STAGE_SLOTS.foeBack,
          aoeSpanPos: BATTLE_STAGE_SLOTS.foeFront,
          skillTier: 'light' as const,
        },
      };

      const seq = resistedFirst ? [resistedUlt, neutralLight] : [neutralLight, resistedUlt];
      dir.trigger(seq[0]!.ev, { ...seq[0]!.ctx, delayMs: 0 });
      dir.trigger(seq[1]!.ev, { ...seq[1]!.ctx, delayMs: 8 });

      const sweeps = getInternals(dir).stageEffects.filter((e) => e.kind === 'aoe_sweep');
      const tag = `regB1 resistedFirst=${String(resistedFirst)}`;
      expect(sweeps, `${tag}: coalesces to 1 aoe_sweep`).toHaveLength(1);
      const sweep = sweeps[0]!;
      expect(sweep.color, `${tag}: unresisted textPrimary beats resisted textMuted`).toBe(
        PALETTE.textPrimary,
      );
      expect(sweep.isDisadvantage, `${tag}: clears isDisadvantage`).not.toBe(true);
      expect(sweep.skillTier, `${tag}: retains ultimate tier`).toBe('ultimate');
      expect(sweep.durationMs, `${tag}: retains ultimate duration 380`).toBe(380);
      expect(sweep.isHeavy, `${tag}: retains isHeavy=true`).toBe(true);
      b1Snapshots.push(sweep);
    }
    expect(b1Snapshots[0]!.color).toBe(b1Snapshots[1]!.color);
    expect(b1Snapshots[0]!.isDisadvantage).toBe(b1Snapshots[1]!.isDisadvantage);
    expect(b1Snapshots[0]!.skillTier).toBe(b1Snapshots[1]!.skillTier);
    expect(b1Snapshots[0]!.scale).toBeCloseTo(b1Snapshots[1]!.scale, 5);
    expect(b1Snapshots[0]!.durationMs).toBe(b1Snapshots[1]!.durationMs);

    // B2: Untyped crit light (amberBright / elFire, isCrit=true) + untyped advantage ultimate (amberBright / jadeBright)
    const b2Snapshots: InspectableStageEffect[] = [];
    for (const critFirst of [true, false] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      const critLight = {
        ev: makeEvent({
          id: `r29_6_v2_regB2_crit_light_${String(critFirst)}`,
          kind: 'crit',
          sourceId: 'ally_1',
          targetId: 'foe_front',
          effectiveness: 'neutral',
          value: 46,
        }),
        ctx: {
          ...sweepBase,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          aoeSpanPos: BATTLE_STAGE_SLOTS.foeBack,
          skillTier: 'light' as const,
        },
      };
      const advUlt = {
        ev: makeEvent({
          id: `r29_6_v2_regB2_adv_ult_${String(critFirst)}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_back',
          effectiveness: 'advantage',
          value: 72,
        }),
        ctx: {
          ...sweepBase,
          targetPos: BATTLE_STAGE_SLOTS.foeBack,
          aoeSpanPos: BATTLE_STAGE_SLOTS.foeFront,
          skillTier: 'ultimate' as const,
        },
      };

      const seq = critFirst ? [critLight, advUlt] : [advUlt, critLight];
      dir.trigger(seq[0]!.ev, { ...seq[0]!.ctx, delayMs: 0 });
      dir.trigger(seq[1]!.ev, { ...seq[1]!.ctx, delayMs: 8 });

      const sweeps = getInternals(dir).stageEffects.filter((e) => e.kind === 'aoe_sweep');
      const tag = `regB2 critFirst=${String(critFirst)}`;
      expect(sweeps, `${tag}: coalesces to 1 aoe_sweep`).toHaveLength(1);
      const sweep = sweeps[0]!;
      expect(sweep.isCrit, `${tag}: preserves isCrit=true`).toBe(true);
      expect(sweep.color, `${tag}: preserves amberBright`).toBe(PALETTE.amberBright);
      expect(
        sweep.secondaryColor,
        `${tag}: preserves untyped crit secondaryColor (elFire) instead of jadeBright`,
      ).toBe(PALETTE.elFire);
      expect(sweep.skillTier, `${tag}: retains ultimate tier`).toBe('ultimate');
      expect(sweep.durationMs, `${tag}: retains ultimate duration 380`).toBe(380);
      expect(sweep.scale, `${tag}: retains ultimate scale 1.18`).toBeCloseTo(1.18, 4);
      b2Snapshots.push(sweep);
    }
    expect(b2Snapshots[0]!.isCrit).toBe(b2Snapshots[1]!.isCrit);
    expect(b2Snapshots[0]!.color).toBe(b2Snapshots[1]!.color);
    expect(b2Snapshots[0]!.secondaryColor).toBe(b2Snapshots[1]!.secondaryColor);
    expect(b2Snapshots[0]!.skillTier).toBe(b2Snapshots[1]!.skillTier);
    expect(b2Snapshots[0]!.scale).toBeCloseTo(b2Snapshots[1]!.scale, 5);
    expect(b2Snapshots[0]!.durationMs).toBe(b2Snapshots[1]!.durationMs);
  });

  it('[Regression C] propagates isDisadvantage and isCrit onto cast_sigil and element_projectile and exercises their coalescing merge branches symmetrically', () => {
    const pos: { sourcePos: Point2D; targetPos: Point2D } = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    };

    // C1: Standalone triggerHit resisted heavy & ultimate propagate isDisadvantage=true to cast_sigil & element_projectile
    for (const tier of ['heavy', 'ultimate'] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.trigger(
        makeEvent({
          id: `r29_6_v2_regC_res_${tier}`,
          kind: 'hit',
          effectiveness: 'disadvantage',
          value: 22,
        }),
        { ...pos, element: 'water', skillTier: tier },
      );
      const fx = getInternals(dir).stageEffects;
      const sigil = fx.find((e) => e.kind === 'cast_sigil')!;
      const proj = fx.find((e) => e.kind === 'element_projectile')!;
      expect(sigil.isDisadvantage, `resisted ${tier} cast_sigil.isDisadvantage`).toBe(true);
      expect(sigil.isCrit, `resisted ${tier} cast_sigil.isCrit`).toBeUndefined();
      expect(proj.isDisadvantage, `resisted ${tier} element_projectile.isDisadvantage`).toBe(true);
      expect(proj.isCrit, `resisted ${tier} element_projectile.isCrit`).toBeUndefined();
    }

    // C2: Standalone triggerCrit (neutral & resisted) propagates isCrit=true (and isDisadvantage when resisted)
    for (const eff of ['neutral', 'disadvantage'] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      dir.trigger(
        makeEvent({
          id: `r29_6_v2_regC_crit_${eff}`,
          kind: 'crit',
          effectiveness: eff,
          value: 52,
        }),
        { ...pos, element: 'fire', skillTier: 'light' },
      );
      const fx = getInternals(dir).stageEffects;
      const sigil = fx.find((e) => e.kind === 'cast_sigil')!;
      const proj = fx.find((e) => e.kind === 'element_projectile')!;
      expect(sigil.isCrit, `crit (${eff}) cast_sigil.isCrit`).toBe(true);
      expect(proj.isCrit, `crit (${eff}) element_projectile.isCrit`).toBe(true);
      if (eff === 'disadvantage') {
        expect(sigil.isDisadvantage, `resisted crit cast_sigil.isDisadvantage`).toBe(true);
        expect(proj.isDisadvantage, `resisted crit element_projectile.isDisadvantage`).toBe(true);
      } else {
        expect(sigil.isDisadvantage, `neutral crit cast_sigil.isDisadvantage`).toBeUndefined();
        expect(proj.isDisadvantage, `neutral crit element_projectile.isDisadvantage`).toBeUndefined();
      }
    }

    // C3: Same-beat coalescing of resisted ultimate + resisted crit light preserves isCrit=true,
    //     isDisadvantage=true, amberBright, and ultimate tier symmetrically on cast_sigil & element_projectile
    for (const critFirst of [true, false] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      const resCrit = {
        ev: makeEvent({
          id: `r29_6_v2_regC3_crit_${String(critFirst)}`,
          kind: 'crit',
          effectiveness: 'disadvantage',
          value: 40,
        }),
        ctx: { ...pos, element: 'fire' as const, skillTier: 'light' as const },
      };
      const resUlt = {
        ev: makeEvent({
          id: `r29_6_v2_regC3_ult_${String(critFirst)}`,
          kind: 'hit',
          effectiveness: 'disadvantage',
          value: 34,
        }),
        ctx: { ...pos, element: 'fire' as const, skillTier: 'ultimate' as const },
      };
      const seq = critFirst ? [resCrit, resUlt] : [resUlt, resCrit];
      dir.trigger(seq[0]!.ev, { ...seq[0]!.ctx, delayMs: 0 });
      dir.trigger(seq[1]!.ev, { ...seq[1]!.ctx, delayMs: 10 });

      const fx = getInternals(dir).stageEffects;
      const sigil = fx.find((e) => e.kind === 'cast_sigil')!;
      const proj = fx.find((e) => e.kind === 'element_projectile')!;
      const tag = `regC3 critFirst=${String(critFirst)}`;
      expect(sigil.isCrit, `${tag}: cast_sigil isCrit`).toBe(true);
      expect(sigil.isDisadvantage, `${tag}: cast_sigil keeps isDisadvantage`).toBe(true);
      expect(sigil.color, `${tag}: cast_sigil upgrades to amberBright`).toBe(PALETTE.amberBright);
      expect(sigil.secondaryColor, `${tag}: cast_sigil keeps elFire`).toBe(PALETTE.elFire);
      expect(sigil.skillTier, `${tag}: cast_sigil keeps ultimate tier`).toBe('ultimate');
      expect(proj.isCrit, `${tag}: element_projectile isCrit`).toBe(true);
      expect(proj.isDisadvantage, `${tag}: element_projectile keeps isDisadvantage`).toBe(true);
      expect(proj.color, `${tag}: element_projectile upgrades to amberBright`).toBe(
        PALETTE.amberBright,
      );
      expect(proj.skillTier, `${tag}: element_projectile keeps ultimate tier`).toBe('ultimate');
    }

    // C4: Same-beat coalescing of resisted ultimate + neutral light clears isDisadvantage on cast_sigil & element_projectile
    for (const resistedFirst of [true, false] as const) {
      const dir = new BattleVfxDirector({ maxParticles: 0 });
      const resUlt = {
        ev: makeEvent({
          id: `r29_6_v2_regC4_res_${String(resistedFirst)}`,
          kind: 'hit',
          effectiveness: 'disadvantage',
          value: 26,
        }),
        ctx: { ...pos, element: 'water' as const, skillTier: 'ultimate' as const },
      };
      const neuLight = {
        ev: makeEvent({
          id: `r29_6_v2_regC4_neu_${String(resistedFirst)}`,
          kind: 'hit',
          effectiveness: 'neutral',
          value: 24,
        }),
        ctx: { ...pos, element: 'water' as const, skillTier: 'light' as const },
      };
      const seq = resistedFirst ? [resUlt, neuLight] : [neuLight, resUlt];
      dir.trigger(seq[0]!.ev, { ...seq[0]!.ctx, delayMs: 0 });
      dir.trigger(seq[1]!.ev, { ...seq[1]!.ctx, delayMs: 10 });

      const fx = getInternals(dir).stageEffects;
      const sigil = fx.find((e) => e.kind === 'cast_sigil')!;
      const proj = fx.find((e) => e.kind === 'element_projectile')!;
      const tag = `regC4 resistedFirst=${String(resistedFirst)}`;
      expect(sigil.isDisadvantage, `${tag}: cast_sigil clears isDisadvantage`).toBeUndefined();
      expect(sigil.skillTier, `${tag}: cast_sigil retains ultimate tier`).toBe('ultimate');
      expect(proj.isDisadvantage, `${tag}: element_projectile clears isDisadvantage`).toBeUndefined();
      expect(proj.skillTier, `${tag}: element_projectile retains ultimate tier`).toBe('ultimate');
    }
  });
});
