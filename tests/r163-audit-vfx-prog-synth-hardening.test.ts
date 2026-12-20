import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  AMBIENCE_FLOOR_THEMES,
  AUDIO_GAIN_DEFAULTS,
  NightcodexAudio,
  PENTATONIC_A_HZ,
  PENTATONIC_D_HZ,
} from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { BATTLE_STAGE_SLOTS } from '../src/render/coords';
import {
  BattleVfxDirector,
  DEFEAT_TERMINAL_POSE,
  VFX_TIMING_MS,
  releaseVfxContextCaches,
  type MutableUnitVfxTransform,
} from '../src/render/vfx';
import {
  DEFAULT_DIFFICULTIES,
  DEFAULT_STARTER_SPECIES_IDS,
  DEFAULT_UNLOCK_RULES,
  createDefaultMetaProgress,
  evaluateMetaProgress,
  resolveDefaultStarterSpeciesIds,
  resolvePackDifficulties,
  resolvePackUnlockRules,
} from '../src/save/progression';
import type { ContentPack } from '../src/sim/index';
import type { BattleEventView } from '../src/ui/viewModel';

function makeRevokedProxy<T extends object = Record<string, unknown>>(target: T = {} as T): T {
  const { proxy, revoke } = Proxy.revocable(target, {});
  revoke();
  return proxy;
}

function expectDeeplyFrozen(value: unknown, path = 'root', seen = new Set<unknown>()): void {
  if (value === null || typeof value !== 'object') {
    return;
  }
  if (seen.has(value)) {
    return;
  }
  seen.add(value);
  expect(Object.isFrozen(value), `${path} must be frozen`).toBe(true);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      expectDeeplyFrozen(value[i], `${path}[${i}]`, seen);
    }
    return;
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    expectDeeplyFrozen((value as Record<string, unknown>)[key], `${path}.${key}`, seen);
  }
}

interface MockVfxCanvasState {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokeTexts: string[];
  readonly fillTexts: string[];
  readonly dashCalls: number[][];
  readonly gradientCalls: number[];
  readonly getSaveBalance: () => { readonly saves: number; readonly restores: number };
}

function createInstrumentedVfxCtx(
  overrides: Partial<Record<string, PropertyDescriptor>> = {},
): MockVfxCanvasState {
  let saves = 0;
  let restores = 0;
  const strokeTexts: string[] = [];
  const fillTexts: string[] = [];
  const dashCalls: number[][] = [];
  const gradientCalls: number[] = [];
  const noop = (): void => {};

  const raw: Record<string, unknown> = {
    globalAlpha: 1,
    fillStyle: '#0E1422',
    strokeStyle: '#0E1422',
    font: '700 14px "Noto Sans SC", sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'round',
    lineCap: 'round',
    miterLimit: 2,
    lineDashOffset: 0,
    globalCompositeOperation: 'source-over',
    save: () => {
      saves += 1;
    },
    restore: () => {
      restores += 1;
    },
    translate: noop,
    scale: noop,
    rotate: noop,
    setTransform: noop,
    resetTransform: noop,
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    clip: noop,
    clearRect: noop,
    strokeRect: noop,
    fillRect: noop,
    fill: noop,
    stroke: noop,
    setLineDash: (segments: number[]) => {
      dashCalls.push([...segments]);
    },
    createRadialGradient: (...args: number[]) => {
      gradientCalls.push(args.length);
      return { addColorStop: noop };
    },
    measureText: (text: string) => ({ width: Math.max(8, text.length * 8) }),
    strokeText: (text: string) => {
      strokeTexts.push(text);
    },
    fillText: (text: string) => {
      fillTexts.push(text);
    },
  };

  for (const [prop, desc] of Object.entries(overrides)) {
    if (desc !== undefined) {
      Object.defineProperty(raw, prop, {
        configurable: true,
        enumerable: true,
        ...desc,
      });
    }
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    strokeTexts,
    fillTexts,
    dashCalls,
    gradientCalls,
    getSaveBalance: () => ({ saves, restores }),
  };
}

function makeEvent(overrides: Partial<BattleEventView> = {}): BattleEventView {
  return {
    id: 'ev_r163_base',
    kind: 'crit',
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 48,
    effectiveness: 'advantage',
    label: '48 暴击',
    ...overrides,
  };
}

function seedDirectorWithAllOptionalCtxPaths(): BattleVfxDirector {
  const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
  const srcPos = BATTLE_STAGE_SLOTS.allyFront;
  const dstPos = BATTLE_STAGE_SLOTS.foeFront;

  // Impact flash (createRadialGradient) + callout (strokeText / fillText) + shake + recoil
  dir.trigger(
    makeEvent({ id: 'ev_r163_crit', kind: 'crit', value: 52, label: '52 暴击' }),
    { sourcePos: srcPos, targetPos: dstPos, element: 'fire', skillTier: 'heavy' },
  );
  // Bind attempt + miss + defeat (setLineDashSafe)
  dir.trigger(
    makeEvent({ id: 'ev_r163_bind', kind: 'bind_attempt', value: null, label: '结契中' }),
    { sourcePos: srcPos, targetPos: dstPos, element: 'wood', bindChancePct: 65 },
  );
  dir.trigger(
    makeEvent({ id: 'ev_r163_miss', kind: 'miss', value: null, label: '闪避' }),
    { sourcePos: srcPos, targetPos: dstPos, element: 'metal' },
  );
  dir.triggerUnitDefeat('foe_2', BATTLE_STAGE_SLOTS.foeBack, 0, { element: 'water' });
  // Boss intro (vignette createRadialGradient + badge fillText + title drawOutlinedText)
  dir.trigger(
    makeEvent({ id: 'ev_r163_boss', kind: 'boss_intro', value: null, label: '镇庭古兽' }),
    { sourcePos: dstPos, targetPos: dstPos, element: 'earth' },
  );

  // Advance past hitstop & into boss title band (~450ms) while keeping fresh crit/defeat active
  for (let i = 0; i < 9; i += 1) {
    dir.update(0.05);
  }
  dir.trigger(
    makeEvent({ id: 'ev_r163_crit_live', kind: 'crit', value: 64, label: '64 暴击' }),
    { sourcePos: srcPos, targetPos: dstPos, element: 'fire', skillTier: 'heavy' },
  );
  dir.triggerUnitDefeat('foe_1', dstPos, 0, { element: 'fire' });
  dir.update(0.016);
  return dir;
}

afterEach(() => {
  releaseVfxContextCaches(null);
});

// =============================================================================
// [R163-4a] src/render/vfx.ts — deep-frozen exported timing/config singletons
// =============================================================================

describe('[R163-4a] src/render/vfx.ts — deep-frozen VFX_TIMING_MS & exported config singletons', () => {
  it('deep-freezes VFX_TIMING_MS and DEFEAT_TERMINAL_POSE and rejects runtime mutation', () => {
    expectDeeplyFrozen(VFX_TIMING_MS, 'VFX_TIMING_MS');
    expectDeeplyFrozen(DEFEAT_TERMINAL_POSE, 'DEFEAT_TERMINAL_POSE');

    const snapshot = { ...VFX_TIMING_MS };
    for (const key of Object.keys(VFX_TIMING_MS) as (keyof typeof VFX_TIMING_MS)[]) {
      expect(() => {
        (VFX_TIMING_MS as Record<string, number>)[key] = 999_999;
      }, `mutating VFX_TIMING_MS.${key} must throw TypeError`).toThrow(TypeError);
    }
    expect(() => {
      (VFX_TIMING_MS as Record<string, number>).extraTiming = 123;
    }).toThrow(TypeError);

    expect(VFX_TIMING_MS).toEqual(snapshot);
    expect(VFX_TIMING_MS.hitFlash).toBe(33);
    expect(VFX_TIMING_MS.hitstopLight).toBe(45);
    expect(VFX_TIMING_MS.hitstopCrit).toBe(75);
    expect(VFX_TIMING_MS.hitstopBreak).toBe(95);

    const dir = new BattleVfxDirector();
    dir.trigger(
      makeEvent({
        id: 'ev_r163_hitstop_check',
        kind: 'hit',
        value: 20,
        effectiveness: 'neutral',
        label: '20',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
      },
    );
    expect(dir.getHitstopRemainingMs()).toBe(VFX_TIMING_MS.hitstopLight);
  });
});

// =============================================================================
// [R163-6] src/render/vfx.ts — throwing optional ctx getters & *Into hardening
// =============================================================================

describe('[R163-6] src/render/vfx.ts — BattleVfxDirector.draw throwing optional ctx getters', () => {
  it('never crashes BattleVfxDirector.draw when createRadialGradient, setLineDash, strokeText, fillText, or getTransform getters throw', () => {
    const optionalGetters = [
      'createRadialGradient',
      'setLineDash',
      'strokeText',
      'fillText',
      'getTransform',
    ] as const;

    for (const prop of optionalGetters) {
      const dir = seedDirectorWithAllOptionalCtxPaths();
      const mock = createInstrumentedVfxCtx({
        [prop]: {
          get() {
            throw new Error(`hostile getter exploded on ctx.${prop}`);
          },
        },
      });

      expect(() => {
        dir.draw(mock.ctx, 1280, 720, 'all');
      }, `draw() crashed when ctx.${prop} getter threw`).not.toThrow();

      const { saves, restores } = mock.getSaveBalance();
      expect(saves, `draw() should have run for ctx.${prop}`).toBeGreaterThan(0);
      expect(restores, `save/restore imbalance when ctx.${prop} threw`).toBe(saves);

      // Verify independent degradation: throwing strokeText still lets fillText draw, and vice versa
      if (prop === 'strokeText') {
        expect(mock.fillTexts.length).toBeGreaterThan(0);
      } else if (prop === 'fillText') {
        expect(mock.strokeTexts.length).toBeGreaterThan(0);
      }
    }

    // All optional getters throwing simultaneously
    const dirAll = seedDirectorWithAllOptionalCtxPaths();
    const allThrowingOverrides: Record<string, PropertyDescriptor> = {};
    for (const prop of [...optionalGetters, 'measureText'] as const) {
      allThrowingOverrides[prop] = {
        get() {
          throw new Error(`all-throwing getter on ctx.${prop}`);
        },
      };
    }
    const allMock = createInstrumentedVfxCtx(allThrowingOverrides);
    expect(() => {
      dirAll.draw(allMock.ctx, 1280, 720, 'all');
    }).not.toThrow();
    const allBal = allMock.getSaveBalance();
    expect(allBal.saves).toBeGreaterThan(0);
    expect(allBal.restores).toBe(allBal.saves);
  });

  it('single-reads optional ctx methods into locals so TOCTOU getters flipping after 1st read never throw and healthy contexts still render normally', () => {
    // 1. Single-read TOCTOU for createRadialGradient (impact_flash)
    const gradDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    gradDir.trigger(
      makeEvent({ id: 'ev_r163_toctou_grad', kind: 'crit', value: 44, label: '44 暴击' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
      },
    );
    let gradReads = 0;
    const toctouGrad = createInstrumentedVfxCtx({
      createRadialGradient: {
        get() {
          gradReads += 1;
          if (gradReads > 1) {
            throw new Error('TOCTOU double read on createRadialGradient');
          }
          return () => ({ addColorStop: () => {} });
        },
      },
    });
    expect(() => gradDir.draw(toctouGrad.ctx, 1280, 720, 'world')).not.toThrow();
    expect(gradReads).toBe(1);

    // 2. Single-read TOCTOU for strokeText & fillText on a single callout
    const textDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    textDir.trigger(
      makeEvent({ id: 'ev_r163_toctou_text', kind: 'heal', value: 18, label: '+18' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.allyFront,
        element: 'water',
      },
    );
    let strokeReads = 0;
    let fillReads = 0;
    const toctouText = createInstrumentedVfxCtx({
      strokeText: {
        get() {
          strokeReads += 1;
          if (strokeReads > 1) {
            throw new Error('TOCTOU double read on strokeText');
          }
          return (text: string) => {
            toctouText.strokeTexts.push(text);
          };
        },
      },
      fillText: {
        get() {
          fillReads += 1;
          if (fillReads > 1) {
            throw new Error('TOCTOU double read on fillText');
          }
          return (text: string) => {
            toctouText.fillTexts.push(text);
          };
        },
      },
    });
    expect(() => textDir.draw(toctouText.ctx, 1280, 720, 'overlay')).not.toThrow();
    expect(strokeReads).toBe(1);
    expect(fillReads).toBe(1);
    expect(toctouText.strokeTexts).toEqual(['+18']);
    expect(toctouText.fillTexts).toEqual(['+18']);

    // 3. Single-read TOCTOU for setLineDash (defeat_ring calls setLineDashSafe twice: dash + reset;
    //    each call must read ctx.setLineDash only once, never twice per call)
    const dashDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    dashDir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'metal' });
    let dashReads = 0;
    let dashCalls = 0;
    const toctouDash = createInstrumentedVfxCtx({
      setLineDash: {
        get() {
          dashReads += 1;
          return () => {
            dashCalls += 1;
          };
        },
      },
    });
    expect(() => dashDir.draw(toctouDash.ctx, 1280, 720, 'world')).not.toThrow();
    expect(dashCalls).toBeGreaterThan(0);
    expect(dashReads).toBe(dashCalls);

    // 4. Positive control: healthy context exercises gradients, dashes, strokeText, and fillText
    const healthyDir = seedDirectorWithAllOptionalCtxPaths();
    const healthy = createInstrumentedVfxCtx();
    expect(() => healthyDir.draw(healthy.ctx, 1280, 720, 'all')).not.toThrow();
    expect(healthy.gradientCalls.length).toBeGreaterThan(0);
    expect(healthy.dashCalls.length).toBeGreaterThan(0);
    expect(healthy.strokeTexts.length).toBeGreaterThan(0);
    expect(healthy.fillTexts.length).toBeGreaterThan(0);
    expect(healthy.getSaveBalance().saves).toBe(healthy.getSaveBalance().restores);
  });

  it('[R2 P1-1] single-reads ctx.setTransform on multi-callout frames (TOCTOU safe), survives throwing setTransform calls, and leaks zero method refs', () => {
    const seedTwoCallouts = (): BattleVfxDirector => {
      const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      dir.trigger(
        makeEvent({
          id: 'ev_r163_st_1',
          kind: 'heal',
          sourceId: 'ally_1',
          targetId: 'ally_1',
          value: 22,
          effectiveness: 'neutral',
          label: '+22',
        }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.allyFront, element: 'water' },
      );
      dir.trigger(
        makeEvent({
          id: 'ev_r163_st_2',
          kind: 'crit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 55,
          effectiveness: 'advantage',
          label: '55 暴击',
        }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
      );
      expect(dir.getVisibleCalloutCount()).toBeGreaterThanOrEqual(2);
      return dir;
    };

    // 1. TOCTOU 2nd-read throwing getter on ctx.setTransform
    const dirToctou = seedTwoCallouts();
    let setTransformReads = 0;
    let setTransformCalls = 0;
    const toctouCtx = createInstrumentedVfxCtx({
      setTransform: {
        get() {
          setTransformReads += 1;
          if (setTransformReads > 1) {
            throw new Error('TOCTOU double read on ctx.setTransform');
          }
          return () => {
            setTransformCalls += 1;
          };
        },
      },
    });
    expect(() => dirToctou.draw(toctouCtx.ctx, 1280, 720, 'overlay')).not.toThrow();
    expect(setTransformReads).toBe(1);
    expect(setTransformCalls).toBeGreaterThanOrEqual(1);
    expect(toctouCtx.fillTexts.length).toBeGreaterThanOrEqual(2);
    expect(toctouCtx.getSaveBalance().saves).toBe(toctouCtx.getSaveBalance().restores);

    // 2. Subsequent draw on a context without setTransform never invokes stale cached method ref
    const prevCalls = setTransformCalls;
    const noSetTransformCtx = createInstrumentedVfxCtx({
      setTransform: { value: undefined },
    });
    expect(() => dirToctou.draw(noSetTransformCtx.ctx, 1280, 720, 'overlay')).not.toThrow();
    expect(setTransformCalls).toBe(prevCalls);
    expect(noSetTransformCtx.getSaveBalance().saves).toBe(
      noSetTransformCtx.getSaveBalance().restores,
    );

    // 3. Throwing setTransform call during multi-callout frame degrades cleanly without crash
    const dirThrowCall = seedTwoCallouts();
    dirThrowCall.trigger(
      makeEvent({
        id: 'ev_r163_st_3',
        kind: 'shield_break',
        sourceId: 'ally_1',
        targetId: 'foe_2',
        value: null,
        effectiveness: 'neutral',
        label: '破盾',
      }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBack, element: 'metal' },
    );
    let throwCalls = 0;
    const throwingCallCtx = createInstrumentedVfxCtx({
      setTransform: {
        value: () => {
          throwCalls += 1;
          throw new Error('ctx.setTransform call boom');
        },
      },
    });
    expect(() => dirThrowCall.draw(throwingCallCtx.ctx, 1280, 720, 'overlay')).not.toThrow();
    expect(throwCalls).toBe(1);
    expect(throwingCallCtx.fillTexts.length).toBeGreaterThanOrEqual(2);
    expect(throwingCallCtx.getSaveBalance().saves).toBe(throwingCallCtx.getSaveBalance().restores);
  });

  it('[R2 P2-1] single-reads ctx.measureText inside measureTextWidthExact (reads === 1, calls === 1 under TOCTOU)', () => {
    const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    dir.trigger(
      makeEvent({
        id: 'ev_r163_mt_toctou',
        kind: 'heal',
        sourceId: 'ally_1',
        targetId: 'ally_1',
        value: 24,
        effectiveness: 'neutral',
        label: '+24',
      }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.allyFront, element: 'water' },
    );

    let measureReads = 0;
    let measureCalls = 0;
    const toctouMeasureCtx = createInstrumentedVfxCtx({
      measureText: {
        get() {
          measureReads += 1;
          if (measureReads > 1) {
            throw new Error('TOCTOU double read on ctx.measureText');
          }
          return () => {
            measureCalls += 1;
            return { width: 42 };
          };
        },
      },
    });

    expect(() => dir.draw(toctouMeasureCtx.ctx, 1280, 720, 'overlay')).not.toThrow();
    expect(measureReads).toBe(1);
    expect(measureCalls).toBe(1);
    expect(toctouMeasureCtx.fillTexts).toEqual(['+24']);
    expect(toctouMeasureCtx.getSaveBalance().saves).toBe(toctouMeasureCtx.getSaveBalance().restores);
  });

  it('[R2 P2-2] guards optional ctx.rect, ctx.clip, ctx.quadraticCurveTo, ctx.strokeRect, and grad.addColorStop against throwing getters, throwing calls, and TOCTOU', () => {
    // 1. drawBossIntro: ctx.rect, ctx.clip, ctx.strokeRect (throwing getter, throwing call, TOCTOU)
    const seedBossBand = (): BattleVfxDirector => {
      const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      dir.trigger(
        makeEvent({ id: 'ev_r163_boss_opt', kind: 'boss_intro', value: null, label: '镇庭玄兽' }),
        { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'earth' },
      );
      for (let i = 0; i < 9; i += 1) {
        dir.update(0.05);
      }
      return dir;
    };

    for (const prop of ['rect', 'clip', 'strokeRect'] as const) {
      // Throwing getter
      const getterMock = createInstrumentedVfxCtx({
        [prop]: {
          get() {
            throw new Error(`hostile getter on ctx.${prop}`);
          },
        },
      });
      expect(() => seedBossBand().draw(getterMock.ctx, 1280, 720, 'overlay')).not.toThrow();
      expect(getterMock.fillTexts).toContain('镇庭玄兽');
      expect(getterMock.getSaveBalance().saves).toBe(getterMock.getSaveBalance().restores);

      // Throwing call
      const callMock = createInstrumentedVfxCtx({
        [prop]: {
          value: () => {
            throw new Error(`hostile call on ctx.${prop}`);
          },
        },
      });
      expect(() => seedBossBand().draw(callMock.ctx, 1280, 720, 'overlay')).not.toThrow();
      expect(callMock.fillTexts).toContain('镇庭玄兽');
      expect(callMock.getSaveBalance().saves).toBe(callMock.getSaveBalance().restores);

      // TOCTOU 2nd-read
      let propReads = 0;
      let propCalls = 0;
      const toctouMock = createInstrumentedVfxCtx({
        [prop]: {
          get() {
            propReads += 1;
            if (propReads > 1) {
              throw new Error(`TOCTOU double read on ctx.${prop}`);
            }
            return () => {
              propCalls += 1;
            };
          },
        },
      });
      expect(() => seedBossBand().draw(toctouMock.ctx, 1280, 720, 'overlay')).not.toThrow();
      expect(propReads, `single-read failed on ctx.${prop}`).toBe(1);
      expect(propCalls, `call count failed on ctx.${prop}`).toBe(1);
    }

    // 2. All 4 quadraticCurveTo sites in src/render/vfx.ts
    //    (water_drop, leaf_blade, wood defeat_ring accent, water swap_pedestal arc)
    const seedAllQuadPaths = (): BattleVfxDirector => {
      const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      dir.trigger(
        makeEvent({ id: 'ev_r163_q_water', kind: 'hit', value: 24, effectiveness: 'neutral', label: '24' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water' },
      );
      dir.trigger(
        makeEvent({ id: 'ev_r163_q_wood', kind: 'hit', value: 26, effectiveness: 'neutral', label: '26' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBack, element: 'wood' },
      );
      dir.triggerUnitDefeat('foe_2', BATTLE_STAGE_SLOTS.foeBack, 0, { element: 'wood' });
      dir.trigger(
        makeEvent({ id: 'ev_r163_q_swap', kind: 'swap', value: null, label: '换位' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyBack, targetPos: BATTLE_STAGE_SLOTS.allyFront, element: 'water' },
      );
      dir.update(0.06);
      return dir;
    };

    // Throwing quadraticCurveTo getter -> clean lineTo polygon fallback across all 4 sites
    let lineToOnGetterThrow = 0;
    const quadGetterMock = createInstrumentedVfxCtx({
      quadraticCurveTo: {
        get() {
          throw new Error('hostile getter on ctx.quadraticCurveTo');
        },
      },
      lineTo: {
        value: () => {
          lineToOnGetterThrow += 1;
        },
      },
    });
    expect(() => seedAllQuadPaths().draw(quadGetterMock.ctx, 1280, 720, 'world')).not.toThrow();
    expect(lineToOnGetterThrow).toBeGreaterThan(0);
    expect(quadGetterMock.getSaveBalance().saves).toBe(quadGetterMock.getSaveBalance().restores);

    // Throwing quadraticCurveTo call -> clean lineTo polygon fallback on all 4 vfx.ts sites:
    // (a) water_drop + leaf_blade particles + wood defeat_ring on arc-free world pass
    let particleQuadThrows = 0;
    let particleLineTo = 0;
    const particleQuadCallMock = createInstrumentedVfxCtx({
      arc: { value: undefined },
      quadraticCurveTo: {
        value: () => {
          particleQuadThrows += 1;
          throw new Error('hostile call on ctx.quadraticCurveTo (particles/defeat)');
        },
      },
      lineTo: {
        value: () => {
          particleLineTo += 1;
        },
      },
    });
    expect(() => seedAllQuadPaths().draw(particleQuadCallMock.ctx, 1280, 720, 'all')).not.toThrow();
    expect(particleQuadThrows).toBeGreaterThan(0);
    expect(particleLineTo).toBeGreaterThan(0);
    expect(particleQuadCallMock.getSaveBalance().saves).toBe(
      particleQuadCallMock.getSaveBalance().restores,
    );

    // (b) wood defeat_ring accent + water swap_pedestal arc on full world pass
    const stageQuadDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    stageQuadDir.triggerUnitDefeat('foe_2', BATTLE_STAGE_SLOTS.foeBack, 0, { element: 'wood' });
    stageQuadDir.trigger(
      makeEvent({ id: 'ev_r163_q_swap_only', kind: 'swap', value: null, label: '换位' }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyBack, targetPos: BATTLE_STAGE_SLOTS.allyFront, element: 'water' },
    );
    stageQuadDir.update(0.06);
    let stageQuadThrows = 0;
    let stageLineTo = 0;
    const stageQuadCallMock = createInstrumentedVfxCtx({
      quadraticCurveTo: {
        value: () => {
          stageQuadThrows += 1;
          throw new Error('hostile call on ctx.quadraticCurveTo (stage effects)');
        },
      },
      lineTo: {
        value: () => {
          stageLineTo += 1;
        },
      },
    });
    expect(() => stageQuadDir.draw(stageQuadCallMock.ctx, 1280, 720, 'world')).not.toThrow();
    expect(stageQuadThrows).toBeGreaterThanOrEqual(2);
    expect(stageLineTo).toBeGreaterThan(0);
    expect(stageQuadCallMock.getSaveBalance().saves).toBe(
      stageQuadCallMock.getSaveBalance().restores,
    );

    // 3. grad.addColorStop (impact_flash + boss vignette: throwing getter, throwing call, TOCTOU)
    for (const mode of ['getter', 'call', 'toctou'] as const) {
      let addStopReads = 0;
      let addStopCalls = 0;
      const gradMock = createInstrumentedVfxCtx({
        createRadialGradient: {
          value: () => {
            if (mode === 'getter') {
              return {
                get addColorStop() {
                  throw new Error('hostile getter on grad.addColorStop');
                },
              };
            }
            if (mode === 'call') {
              return {
                addColorStop() {
                  throw new Error('hostile call on grad.addColorStop');
                },
              };
            }
            return {
              get addColorStop() {
                addStopReads += 1;
                if (addStopReads > 1) {
                  throw new Error('TOCTOU double read on grad.addColorStop');
                }
                return () => {
                  addStopCalls += 1;
                };
              },
            };
          },
        },
      });
      const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      dir.trigger(
        makeEvent({ id: `ev_r163_acs_${mode}`, kind: 'crit', value: 48, label: '48 暴击' }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: 'heavy',
        },
      );
      expect(() => dir.draw(gradMock.ctx, 1280, 720, 'world')).not.toThrow();
      expect(gradMock.getSaveBalance().saves).toBe(gradMock.getSaveBalance().restores);
      if (mode === 'toctou') {
        expect(addStopReads).toBe(1);
        expect(addStopCalls).toBe(3);
      }
    }
  });

  it('[R3] propagates throwing fillText/strokeText method calls while unwinding save/restore balance cleanly', () => {
    for (const throwOn of ['strokeText', 'fillText'] as const) {
      const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      dir.trigger(
        makeEvent({
          id: `ev_r163_r3_${throwOn}`,
          kind: 'heal',
          sourceId: 'ally_1',
          targetId: 'ally_1',
          value: 30,
          effectiveness: 'neutral',
          label: '+30',
        }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.allyFront, element: 'water' },
      );
      const mock = createInstrumentedVfxCtx({
        [throwOn]: {
          value: () => {
            throw new Error(`injected ${throwOn} call failure`);
          },
        },
      });
      expect(() => dir.draw(mock.ctx, 1280, 720, 'overlay')).toThrow(
        `injected ${throwOn} call failure`,
      );
      const bal = mock.getSaveBalance();
      expect(bal.saves).toBeGreaterThan(0);
      expect(bal.restores).toBe(bal.saves);
    }
  });
});

describe('[R163-6] src/render/vfx.ts — getCameraOffsetInto & getUnitTransformInto fail-closed out guards', () => {
  const makeHostileCameraOuts = (): readonly { readonly label: string; readonly value: unknown }[] => {
    const readOnlyXY = Object.defineProperties(
      {},
      {
        x: { value: 99, writable: false, enumerable: true, configurable: false },
        y: { value: 99, writable: false, enumerable: true, configurable: false },
      },
    );
    const throwingSetterObj = {
      set x(_v: number) {
        throw new Error('throwing x setter');
      },
    };
    return [
      { label: 'null', value: null },
      { label: 'undefined', value: undefined },
      { label: 'number 0', value: 0 },
      { label: 'number 42', value: 42 },
      { label: 'string', value: 'out' },
      { label: 'boolean true', value: true },
      { label: 'Symbol', value: Symbol('out') },
      { label: 'BigInt', value: BigInt(1) },
      { label: 'function', value: () => {} },
      { label: 'frozen empty object', value: Object.freeze({}) },
      { label: 'frozen camera object', value: Object.freeze({ x: 99, y: 99 }) },
      { label: 'non-writable x/y object', value: readOnlyXY },
      { label: 'throwing x setter object', value: throwingSetterObj },
      { label: 'revoked Proxy', value: makeRevokedProxy() },
    ];
  };

  const makeHostileTransformOuts = (): readonly {
    readonly label: string;
    readonly value: unknown;
  }[] => {
    const throwingSetterObj = {
      set offsetX(_v: number) {
        throw new Error('throwing offsetX setter');
      },
    };
    const lockedFaintingObj: Record<string, unknown> = {
      offsetX: 0,
      offsetY: 0,
      scaleX: 1,
      scaleY: 1,
      hitFlash: 0,
      alpha: 1,
    };
    Object.defineProperty(lockedFaintingObj, 'isFainting', {
      value: true,
      writable: false,
      configurable: false,
      enumerable: true,
    });
    return [
      { label: 'null', value: null },
      { label: 'undefined', value: undefined },
      { label: 'number 0', value: 0 },
      { label: 'number 42', value: 42 },
      { label: 'string', value: 'out' },
      { label: 'boolean true', value: true },
      { label: 'Symbol', value: Symbol('out') },
      { label: 'BigInt', value: BigInt(1) },
      { label: 'function', value: () => {} },
      { label: 'frozen empty object', value: Object.freeze({}) },
      {
        label: 'frozen transform object',
        value: Object.freeze({
          offsetX: 9,
          offsetY: 9,
          scaleX: 9,
          scaleY: 9,
          hitFlash: 9,
          alpha: 9,
        }),
      },
      { label: 'throwing offsetX setter object', value: throwingSetterObj },
      { label: 'non-configurable isFainting object', value: lockedFaintingObj },
      { label: 'revoked Proxy', value: makeRevokedProxy() },
    ];
  };

  it('fails closed cleanly on null, primitives, frozen objects, throwing setters, and revoked Proxies in getCameraOffsetInto (idle & active shake)', () => {
    // Idle director
    const idleDir = new BattleVfxDirector();
    for (const { label, value } of makeHostileCameraOuts()) {
      let result: { x: number; y: number } | undefined;
      expect(() => {
        result = idleDir.getCameraOffsetInto(value as unknown as { x: number; y: number });
      }, `idle getCameraOffsetInto threw on ${label}`).not.toThrow();
      expect(result, `idle result on ${label}`).toEqual({ x: 0, y: 0 });
    }

    // Active shake director
    const activeDir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    activeDir.trigger(
      makeEvent({ id: 'ev_r163_shake', kind: 'shield_break', value: null, label: '破盾' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
      },
    );
    activeDir.update(0.016);
    const expectedCam = activeDir.getCameraOffset();
    expect(Math.hypot(expectedCam.x, expectedCam.y)).toBeGreaterThan(0);

    for (const { label, value } of makeHostileCameraOuts()) {
      let result: { x: number; y: number } | undefined;
      expect(() => {
        result = activeDir.getCameraOffsetInto(value as unknown as { x: number; y: number });
      }, `active getCameraOffsetInto threw on ${label}`).not.toThrow();
      expect(result, `active result on ${label}`).toEqual(expectedCam);
    }

    // Positive control: mutable out is written in-place and returned by reference (zero-GC)
    const mutableOut = { x: 123, y: 456 };
    const ref = activeDir.getCameraOffsetInto(mutableOut);
    expect(ref).toBe(mutableOut);
    expect(mutableOut).toEqual(expectedCam);
  });

  it('fails closed cleanly on null, primitives, frozen objects, throwing setters, and revoked Proxies in getUnitTransformInto (idle, active & invalid unitId)', () => {
    const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    dir.trigger(
      makeEvent({ id: 'ev_r163_xf', kind: 'crit', value: 42, label: '42 暴击' }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
      },
    );
    dir.triggerUnitDefeat('foe_2', BATTLE_STAGE_SLOTS.foeBack, 0, { element: 'wood' });
    dir.update(0.016);

    const expectedActive = dir.getUnitTransform('foe_1');
    const expectedFainting = dir.getUnitTransform('foe_2');
    const expectedIdle = dir.getUnitTransform('unseen_unit');
    expect(expectedActive.hitFlash).toBeGreaterThan(0);
    expect(expectedFainting.isFainting).toBe(true);
    expect(expectedIdle).toEqual({
      offsetX: 0,
      offsetY: 0,
      scaleX: 1,
      scaleY: 1,
      hitFlash: 0,
      alpha: 1,
    });

    for (const { label, value } of makeHostileTransformOuts()) {
      for (const [uidLabel, uid, expected] of [
        ['active foe_1', 'foe_1', expectedActive],
        ['fainting foe_2', 'foe_2', expectedFainting],
        ['idle unseen_unit', 'unseen_unit', expectedIdle],
        ['invalid Symbol unitId', Symbol('unit') as unknown as string, expectedIdle],
      ] as const) {
        let result: ReturnType<BattleVfxDirector['getUnitTransformInto']> | undefined;
        expect(() => {
          result = dir.getUnitTransformInto(uid, value as unknown as MutableUnitVfxTransform);
        }, `getUnitTransformInto(${uidLabel}) threw on ${label}`).not.toThrow();
        expect(result, `result mismatch for ${uidLabel} on ${label}`).toEqual(expected);
      }
    }

    // Positive control: mutable out is written in-place and returned by reference (zero-GC)
    const scratch: MutableUnitVfxTransform = {
      offsetX: 99,
      offsetY: 99,
      scaleX: 99,
      scaleY: 99,
      hitFlash: 99,
      alpha: 99,
      isFainting: true,
    };
    expect(dir.getUnitTransformInto('foe_1', scratch)).toBe(scratch);
    expect(scratch).toEqual(expectedActive);
    expect('isFainting' in scratch).toBe(false);

    expect(dir.getUnitTransformInto('foe_2', scratch)).toBe(scratch);
    expect(scratch).toEqual(expectedFainting);
    expect(scratch.isFainting).toBe(true);
  });
});

// =============================================================================
// [R163-3] src/save/progression.ts — deep-frozen exported default arrays
// =============================================================================

describe('[R163-3] src/save/progression.ts — deep-frozen DEFAULT_STARTER_SPECIES_IDS, DEFAULT_DIFFICULTIES & DEFAULT_UNLOCK_RULES', () => {
  it('recursively freezes DEFAULT_STARTER_SPECIES_IDS, DEFAULT_DIFFICULTIES, and DEFAULT_UNLOCK_RULES (including every nested object/array)', () => {
    expectDeeplyFrozen(DEFAULT_STARTER_SPECIES_IDS, 'DEFAULT_STARTER_SPECIES_IDS');
    expectDeeplyFrozen(DEFAULT_DIFFICULTIES, 'DEFAULT_DIFFICULTIES');
    expectDeeplyFrozen(DEFAULT_UNLOCK_RULES, 'DEFAULT_UNLOCK_RULES');
  });

  it('throws TypeError on any attempt to mutate exported defaults and keeps resolvePackDifficulties / resolvePackUnlockRules unpoisoned across runs', () => {
    // 1. DEFAULT_STARTER_SPECIES_IDS
    const startersBefore = [...DEFAULT_STARTER_SPECIES_IDS];
    expect(() => {
      (DEFAULT_STARTER_SPECIES_IDS as unknown as string[])[0] = 'tampered_species';
    }).toThrow(TypeError);
    expect(() => {
      (DEFAULT_STARTER_SPECIES_IDS as unknown as string[]).push('tampered_species');
    }).toThrow(TypeError);
    expect(DEFAULT_STARTER_SPECIES_IDS).toEqual(startersBefore);
    expect(resolveDefaultStarterSpeciesIds({} as unknown as ContentPack)).toEqual(startersBefore);

    // 2. DEFAULT_DIFFICULTIES (top-level array & nested DifficultyDef objects)
    const diffsBefore = DEFAULT_DIFFICULTIES.map((d) => ({ ...d }));
    expect(() => {
      (DEFAULT_DIFFICULTIES as unknown as unknown[]).push({ id: 'hacked', order: 0 });
    }).toThrow(TypeError);
    expect(() => {
      (DEFAULT_DIFFICULTIES[0] as { enemyScaleBp: number }).enemyScaleBp = 1;
    }).toThrow(TypeError);
    expect(() => {
      (DEFAULT_DIFFICULTIES[1] as { badgeLabel?: string }).badgeLabel = 'tampered';
    }).toThrow(TypeError);
    expect(DEFAULT_DIFFICULTIES).toEqual(diffsBefore);
    expect(resolvePackDifficulties({} as unknown as ContentPack)).toEqual(diffsBefore);

    // 3. DEFAULT_UNLOCK_RULES (top-level array, rule objects, nested reward & condition objects)
    const rulesBefore = DEFAULT_UNLOCK_RULES.map((r) => ({
      ...r,
      reward: { ...r.reward },
      condition: { ...r.condition },
    }));
    expect(() => {
      (DEFAULT_UNLOCK_RULES as unknown as unknown[]).push({ id: 'hacked' });
    }).toThrow(TypeError);
    expect(() => {
      (DEFAULT_UNLOCK_RULES[0] as { title: string }).title = 'tampered';
    }).toThrow(TypeError);
    expect(() => {
      (DEFAULT_UNLOCK_RULES[0]!.reward as { kind: string }).kind = 'difficulty';
    }).toThrow(TypeError);
    const codexRule = DEFAULT_UNLOCK_RULES.find((r) => r.condition.kind === 'codex_bound_count')!;
    expect(codexRule).toBeDefined();
    expect(() => {
      (codexRule.condition as { count: number }).count = 0;
    }).toThrow(TypeError);

    expect(DEFAULT_UNLOCK_RULES).toEqual(rulesBefore);
    const resolvedRules = resolvePackUnlockRules({} as unknown as ContentPack);
    expect(resolvedRules).toHaveLength(rulesBefore.length);
    expect(resolvedRules[0]?.title).toBe(rulesBefore[0]?.title);

    // Positive control: default meta progression & evaluation remain intact
    const meta = createDefaultMetaProgress(CONTENT_PACK);
    const evaluated = evaluateMetaProgress(meta, CONTENT_PACK);
    expect(evaluated.unlockedStarterIds).toEqual(startersBefore);
    expect(evaluated.unlockedDifficultyIds).toEqual(['standard']);
  });
});

// =============================================================================
// [R163-4b] src/audio/synth.ts — deep-frozen AUDIO_GAIN_DEFAULTS
// =============================================================================

describe('[R163-4b] src/audio/synth.ts — deep-frozen AUDIO_GAIN_DEFAULTS & static audio catalogs', () => {
  it('deep-freezes AUDIO_GAIN_DEFAULTS (alongside sibling exported static catalogs) and rejects runtime mutation', () => {
    expectDeeplyFrozen(AUDIO_GAIN_DEFAULTS, 'AUDIO_GAIN_DEFAULTS');
    expectDeeplyFrozen(AMBIENCE_FLOOR_THEMES, 'AMBIENCE_FLOOR_THEMES');
    expectDeeplyFrozen(PENTATONIC_D_HZ, 'PENTATONIC_D_HZ');
    expectDeeplyFrozen(PENTATONIC_A_HZ, 'PENTATONIC_A_HZ');

    const snapshot = { ...AUDIO_GAIN_DEFAULTS };
    expect(() => {
      (AUDIO_GAIN_DEFAULTS as { master: number }).master = 1;
    }).toThrow(TypeError);
    expect(() => {
      (AUDIO_GAIN_DEFAULTS as { sfx: number }).sfx = 0;
    }).toThrow(TypeError);
    expect(() => {
      (AUDIO_GAIN_DEFAULTS as { ambience: number }).ambience = 1;
    }).toThrow(TypeError);
    expect(() => {
      (AUDIO_GAIN_DEFAULTS as { throttleMs: number }).throttleMs = 0;
    }).toThrow(TypeError);
    expect(() => {
      (AUDIO_GAIN_DEFAULTS as Record<string, number>).extraGain = 0.9;
    }).toThrow(TypeError);

    expect(AUDIO_GAIN_DEFAULTS).toEqual(snapshot);
    expect(AUDIO_GAIN_DEFAULTS).toEqual({
      master: 0.55,
      sfx: 0.7,
      ambience: 0.25,
      throttleMs: 45,
    });

    const audio = new NightcodexAudio();
    expect(audio.getMasterVolume()).toBe(0.55);
    audio.dispose();
  });
});

// =============================================================================
// Hygiene: zero forbidden terms, zero star glyph, zero global/window leaks
// =============================================================================

describe('[R163] Hygiene — zero forbidden terms, zero star glyph, zero global leaks', () => {
  it('has zero forbidden terms, zero star glyph in this suite, and leaks zero globalThis keys', () => {
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/r163-audit-vfx-prog-synth-hardening.test.ts'),
      'utf8',
    );
    expect(testSrc.includes('\u2605')).toBe(false);
    expect(findForbiddenTerm(testSrc)).toBeNull();

    const keysBefore = new Set(Object.getOwnPropertyNames(globalThis));
    const dir = seedDirectorWithAllOptionalCtxPaths();
    const healthy = createInstrumentedVfxCtx();
    dir.draw(healthy.ctx, 1280, 720, 'all');
    dir.getCameraOffsetInto(null as unknown as { x: number; y: number });
    dir.getUnitTransformInto('foe_1', null as unknown as MutableUnitVfxTransform);
    const audio = new NightcodexAudio();
    audio.dispose();
    const keysAfter = Object.getOwnPropertyNames(globalThis);
    const leaked = keysAfter.filter((k) => !keysBefore.has(k));
    expect(leaked).toEqual([]);
  });
});
