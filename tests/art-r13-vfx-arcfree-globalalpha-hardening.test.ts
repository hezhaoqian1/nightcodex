import { describe, expect, it } from 'vitest';

import { BATTLE_STAGE_SLOTS } from '../src/render/coords';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import type { BattleEventView } from '../src/ui/viewModel';

type GlobalAlphaMode = 'normal' | 'getterOnly' | 'throwingGetter' | 'throwingSetter';

interface RecordedOp {
  readonly op: string;
  readonly text?: string;
}

interface HardeningMockOptions {
  readonly omitArc?: boolean;
  readonly omitEllipse?: boolean;
  readonly omitFillRect?: boolean;
  readonly globalAlphaMode?: GlobalAlphaMode;
  readonly initialAlpha?: number;
}

interface HardeningRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  getSaveDepth: () => number;
  getMinSaveDepth: () => number;
  getSaveCalls: () => number;
  getRestoreCalls: () => number;
  getFillCount: () => number;
  getStrokeCount: () => number;
  getEllipseCalls: () => number;
  getArcCalls: () => number;
}

function createHardeningMock(options: HardeningMockOptions = {}): HardeningRecorder {
  const ops: RecordedOp[] = [];
  const alphaMode: GlobalAlphaMode = options.globalAlphaMode ?? 'normal';
  let alphaValue = options.initialAlpha ?? 0.85;
  let saveDepth = 0;
  let minSaveDepth = 0;
  let saveCalls = 0;
  let restoreCalls = 0;
  let fillCount = 0;
  let strokeCount = 0;
  let ellipseCalls = 0;
  let arcCalls = 0;
  let font = '600 12px sans-serif';

  const noop = (): void => {};
  const grad = { addColorStop: noop };
  const recordOp = (op: string, text?: string): void => {
    ops.push(text !== undefined ? { op, text } : { op });
  };

  const raw: Record<string, unknown> = {
    fillStyle: '#0E1422',
    strokeStyle: '#0E1422',
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    lineDashOffset: 0,
    globalCompositeOperation: 'source-over',
    save: () => {
      saveCalls += 1;
      saveDepth += 1;
    },
    restore: () => {
      restoreCalls += 1;
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) {
        minSaveDepth = saveDepth;
      }
    },
    translate: noop,
    scale: noop,
    rotate: noop,
    setTransform: noop,
    resetTransform: noop,
    setLineDash: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    rect: noop,
    clip: noop,
    clearRect: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    drawImage: () => recordOp('drawImage'),
    fill: () => {
      fillCount += 1;
      recordOp('fill');
    },
    stroke: () => {
      strokeCount += 1;
      recordOp('stroke');
    },
    strokeRect: () => recordOp('strokeRect'),
    fillText: (text: string) => recordOp('fillText', text),
    strokeText: (text: string) => recordOp('strokeText', text),
    measureText: (text: string) => ({ width: text.length * 10 }),
  };

  if (!options.omitFillRect) {
    raw.fillRect = () => recordOp('fillRect');
  }
  if (!options.omitArc) {
    raw.arc = () => {
      arcCalls += 1;
      recordOp('arc');
    };
  }
  if (!options.omitEllipse) {
    raw.ellipse = () => {
      ellipseCalls += 1;
      recordOp('ellipse');
    };
  }

  if (alphaMode === 'getterOnly') {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get() {
        return alphaValue;
      },
    });
  } else if (alphaMode === 'throwingGetter') {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('globalAlpha getter denied');
      },
      set(v: number) {
        alphaValue = v;
      },
    });
  } else if (alphaMode === 'throwingSetter') {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get() {
        return alphaValue;
      },
      set() {
        throw new TypeError('globalAlpha setter denied');
      },
    });
  } else {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get() {
        return alphaValue;
      },
      set(v: number) {
        alphaValue = v;
      },
    });
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getSaveCalls: () => saveCalls,
    getRestoreCalls: () => restoreCalls,
    getFillCount: () => fillCount,
    getStrokeCount: () => strokeCount,
    getEllipseCalls: () => ellipseCalls,
    getArcCalls: () => arcCalls,
  };
}

function makeVfxContext(overrides: Partial<VfxTriggerContext> = {}): VfxTriggerContext {
  return {
    sourcePos: BATTLE_STAGE_SLOTS.allyFront,
    targetPos: BATTLE_STAGE_SLOTS.foeFront,
    codexButtonPos: { x: 740, y: 540 },
    ...overrides,
  };
}

function makeMissEvent(id = 'ev_r13_miss'): BattleEventView {
  return {
    id,
    kind: 'miss',
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 0,
    effectiveness: 'neutral',
    label: '闪避',
  };
}

function makeBossIntroEvent(id = 'ev_r13_boss_intro'): BattleEventView {
  return {
    id,
    kind: 'boss_intro',
    sourceId: 'foe_boss',
    targetId: 'foe_boss',
    value: 0,
    effectiveness: 'neutral',
    label: '渊蚀守坛 · 渊蚀兽',
  };
}

describe('Audit Finding 4 [P1] — VFX arc-free layer=all continuity & hostile globalAlpha hardening', () => {
  describe('(a) omitArc: true continues rendering callouts, boss_intro, and remaining arc-free particles on layer=all after defeat_ring expires at 440ms', () => {
    it('renders miss callout and boss_intro on layer=all after dir.update(0.5) expires defeat_ring', () => {
      const dir = new BattleVfxDirector();
      dir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'water' });
      dir.trigger(makeMissEvent(), makeVfxContext());
      dir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));

      // Advance 500ms: defeat_ring (440ms) has expired, while miss callout (720ms) & boss_intro (1450ms) remain active
      dir.update(0.5);

      const rec = createHardeningMock({ omitArc: true });
      expect(() => dir.draw(rec.ctx, 800, 600, 'all')).not.toThrow();

      expect(rec.getEllipseCalls(), 'defeat_ring should already be expired at 500ms').toBe(0);
      expect(rec.getArcCalls(), 'arc-free draw must never call ctx.arc').toBe(0);
      expect(
        rec.ops.some((op) => op.op === 'fillText' && op.text === '闪避'),
        'miss callout must still render on layer=all after defeat_ring expires',
      ).toBe(true);
      expect(
        rec.ops.some((op) => op.op === 'fillText' && op.text === '镇庭首领'),
        'boss_intro badge must still render on layer=all after defeat_ring expires',
      ).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getMinSaveDepth()).toBe(0);
      expect(rec.getSaveCalls()).toBe(rec.getRestoreCalls());
    });

    it('also renders remaining long-lived arc-free particles alongside callout and boss_intro on layer=all after defeat_ring expires', () => {
      const dir = new BattleVfxDirector();
      dir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'water' });
      // Rising level-up diamond motes last 820..1080ms and are strictly arc-free particles
      dir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '');
      dir.trigger(makeMissEvent('ev_r13_miss_particles'), makeVfxContext());
      dir.trigger(makeBossIntroEvent('ev_r13_boss_particles'), makeVfxContext({ element: 'water' }));

      dir.update(0.5);

      const rec = createHardeningMock({ omitArc: true });
      expect(() => dir.draw(rec.ctx, 800, 600, 'all')).not.toThrow();

      expect(rec.getEllipseCalls(), 'defeat_ring expired & arc-dependent level_up stage effect skipped').toBe(0);
      expect(rec.getArcCalls()).toBe(0);
      expect(
        rec.ops.some((op) => op.op === 'fillText' && op.text === '闪避'),
        'miss callout rendered at 500ms',
      ).toBe(true);
      expect(
        rec.ops.some((op) => op.op === 'fillText' && op.text === '镇庭首领'),
        'boss_intro badge rendered at 500ms',
      ).toBe(true);
      // Level-up spawns >= 10 rising diamond particles (each emits 1 fill + 1 stroke); pill adds 1 fill
      expect(
        rec.getFillCount(),
        'remaining arc-free particles must still draw on layer=all after defeat_ring expires',
      ).toBeGreaterThanOrEqual(10);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getMinSaveDepth()).toBe(0);
      expect(rec.getSaveCalls()).toBe(rec.getRestoreCalls());
    });
  });

  describe('(b) omitArc: true renders overlay callout on layer=all when no defeat_ring was ever triggered', () => {
    it('renders miss callout cleanly on layer=all with omitArc: true (and even when ellipse is also omitted)', () => {
      const dir = new BattleVfxDirector();
      dir.trigger(makeMissEvent('ev_r13_miss_only'), makeVfxContext());
      dir.update(0.05);

      const rec = createHardeningMock({ omitArc: true });
      expect(() => dir.draw(rec.ctx, 800, 600, 'all')).not.toThrow();
      expect(
        rec.ops.some((op) => op.op === 'fillText' && op.text === '闪避'),
        'miss callout must render on layer=all without defeat_ring',
      ).toBe(true);
      expect(rec.getArcCalls()).toBe(0);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getMinSaveDepth()).toBe(0);

      // Even when ellipse is also omitted (overlay-only arc-free ctx), layer=all still renders overlay safely
      const noEllipseRec = createHardeningMock({ omitArc: true, omitEllipse: true });
      expect(() => dir.draw(noEllipseRec.ctx, 800, 600, 'all')).not.toThrow();
      expect(
        noEllipseRec.ops.some((op) => op.op === 'fillText' && op.text === '闪避'),
        'miss callout renders on layer=all even when both arc and ellipse are omitted',
      ).toBe(true);
      expect(noEllipseRec.getSaveDepth()).toBe(0);
      expect(noEllipseRec.getMinSaveDepth()).toBe(0);
    });
  });

  describe('(c) 0-save() early returns on omitArc + omitFillRect and idle omitArc contexts', () => {
    it('exits cleanly with 0 save() calls when omitArc and omitFillRect are both set on layer=all', () => {
      const dir = new BattleVfxDirector();
      dir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'water' });
      dir.trigger(makeMissEvent('ev_r13_no_fillrect'), makeVfxContext());
      dir.trigger(makeBossIntroEvent('ev_r13_boss_no_fillrect'), makeVfxContext({ element: 'water' }));
      dir.update(0.4);

      const rec = createHardeningMock({ omitArc: true, omitFillRect: true });
      expect(() => dir.draw(rec.ctx, 800, 600, 'all')).not.toThrow();
      expect(rec.getSaveCalls(), 'omitArc + omitFillRect on layer=all must not call save()').toBe(0);
      expect(rec.getRestoreCalls()).toBe(0);
      expect(rec.ops).toHaveLength(0);
    });

    it('exits cleanly with 0 save() calls on idle omitArc: true context with no active arc-free work', () => {
      const idleDir = new BattleVfxDirector();
      for (const layer of ['all', 'world'] as const) {
        const rec = createHardeningMock({ omitArc: true });
        expect(() => idleDir.draw(rec.ctx, 800, 600, layer)).not.toThrow();
        expect(rec.getSaveCalls(), `idle omitArc on layer=${layer} must not call save()`).toBe(0);
        expect(rec.getRestoreCalls()).toBe(0);
        expect(rec.ops).toHaveLength(0);
      }

      // Also verify after all previously active effects have completely expired
      const expiredDir = new BattleVfxDirector();
      expiredDir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'water' });
      expiredDir.trigger(makeMissEvent('ev_r13_expired'), makeVfxContext());
      expiredDir.trigger(makeBossIntroEvent('ev_r13_boss_expired'), makeVfxContext({ element: 'water' }));
      expiredDir.update(3.0);

      for (const layer of ['all', 'world'] as const) {
        const rec = createHardeningMock({ omitArc: true });
        expect(() => expiredDir.draw(rec.ctx, 800, 600, layer)).not.toThrow();
        expect(rec.getSaveCalls(), `expired omitArc on layer=${layer} must not call save()`).toBe(0);
        expect(rec.getRestoreCalls()).toBe(0);
        expect(rec.ops).toHaveLength(0);
      }
    });
  });

  describe('(d) read-only / throwing ctx.globalAlpha never throws or leaks saveDepth on omitArc or full contexts', () => {
    const hostileModes: readonly GlobalAlphaMode[] = [
      'getterOnly',
      'throwingGetter',
      'throwingSetter',
    ];
    const layers = ['world', 'overlay', 'all'] as const;

    for (const omitArc of [false, true] as const) {
      for (const globalAlphaMode of hostileModes) {
        for (const layer of layers) {
          it(`survives globalAlpha=${globalAlphaMode} on ${omitArc ? 'omitArc' : 'full'} ctx for layer=${layer} with 0 saveDepth leak and non-zero paint ops`, () => {
            const dir = new BattleVfxDirector();
            dir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'water' });
            dir.trigger(makeMissEvent(`ev_r13_alpha_${globalAlphaMode}_${String(omitArc)}_${layer}`), makeVfxContext());
            dir.trigger(
              makeBossIntroEvent(`ev_r13_boss_${globalAlphaMode}_${String(omitArc)}_${layer}`),
              makeVfxContext({ element: 'water' }),
            );

            // On full ctx, also include alpha-modulating world stage effects (impact_flash, weakness_glyph, corrode_burst, bind_success)
            if (!omitArc) {
              dir.trigger(
                {
                  id: `ev_r13_weak_${globalAlphaMode}_${layer}`,
                  kind: 'weakness_add',
                  sourceId: 'ally_1',
                  targetId: 'foe_1',
                  value: 1,
                  effectiveness: 'neutral',
                  label: '虚弱 +1',
                },
                makeVfxContext({ element: 'fire' }),
              );
              dir.trigger(
                {
                  id: `ev_r13_corrode_${globalAlphaMode}_${layer}`,
                  kind: 'corrode_tick',
                  sourceId: 'foe_1',
                  targetId: 'foe_1',
                  value: 8,
                  effectiveness: 'neutral',
                  label: '蚀',
                },
                makeVfxContext({ element: 'water' }),
              );
              dir.trigger(
                {
                  id: `ev_r13_bind_${globalAlphaMode}_${layer}`,
                  kind: 'bind_success',
                  sourceId: 'ally_1',
                  targetId: 'foe_1',
                  value: 0,
                  effectiveness: 'neutral',
                  label: '缔契成功',
                },
                makeVfxContext({ element: 'earth' }),
              );
            }

            // 400ms: defeat_ring (440ms), defeat particles (440ms), miss callout (720ms), and boss_intro band (>=350ms) are all live
            dir.update(0.4);

            const rec = createHardeningMock({ omitArc, globalAlphaMode });
            expect(
              () => dir.draw(rec.ctx, 800, 600, layer),
              `globalAlpha=${globalAlphaMode}, omitArc=${String(omitArc)}, layer=${layer}`,
            ).not.toThrow();

            expect(rec.getSaveDepth(), 'saveDepth must return to 0').toBe(0);
            expect(rec.getMinSaveDepth(), 'saveDepth must never underflow').toBe(0);
            expect(rec.getSaveCalls(), 'balanced save/restore calls').toBe(rec.getRestoreCalls());
            expect(rec.getSaveCalls(), 'must have entered draw pass').toBeGreaterThan(0);
            expect(rec.ops.length, 'must emit non-zero paint ops').toBeGreaterThan(0);

            if (layer === 'world' || layer === 'all') {
              expect(rec.getFillCount(), 'world/all must paint particles').toBeGreaterThan(0);
              expect(rec.getStrokeCount(), 'world/all must stroke defeat_ring & particles').toBeGreaterThan(0);
            }
            if (layer === 'overlay' || layer === 'all') {
              expect(
                rec.ops.some((op) => op.op === 'fillText' && op.text === '闪避'),
                'overlay/all must still render miss callout under hostile globalAlpha',
              ).toBe(true);
              expect(
                rec.ops.some((op) => op.op === 'fillText' && op.text === '镇庭首领'),
                'overlay/all must still render boss_intro badge under hostile globalAlpha',
              ).toBe(true);
            }
          });
        }
      }
    }
  });
});
