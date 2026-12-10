import { afterEach, describe, expect, it } from 'vitest';

import {
  BattleEntranceDirector,
  type BattleEntranceStartOptions,
} from '../src/render/battleEntrance';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import {
  drawUnitStatusAuras,
  type UnitStatusAuraInput,
} from '../src/render/statusAura';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import type {
  BattleEventView,
  StatusEffectView,
  UnitClanTelemetryView,
} from '../src/ui/viewModel';

interface RecordedOp {
  readonly op: string;
  readonly alpha: number;
  readonly text?: string;
}

interface MockCanvasOptions {
  readonly initialAlpha?: number;
  readonly restoreAlpha?: boolean;
  readonly restoreDash?: boolean;
  readonly throwOnSetLineDash?: boolean;
  readonly throwStrokeWhenDashed?: boolean;
  readonly throwOnDashedStrokeIndex?: number;
  readonly throwOnStrokeCount?: number;
  readonly throwOnFillCount?: number;
  readonly omitSave?: boolean;
  readonly omitRestore?: boolean;
  readonly omitSetLineDash?: boolean;
  readonly omitEllipse?: boolean;
  readonly omitQuadraticCurveTo?: boolean;
  readonly measureTextImpl?: (text: string) => unknown;
}

interface RecordingMock {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  getSaveDepth: () => number;
  getMinSaveDepth: () => number;
  getSaveCalls: () => number;
  getRestoreCalls: () => number;
  getLastDash: () => readonly number[];
  getDrawImageCalls: () => number;
  getRadialGradientCalls: () => number;
  getMeasureTextCalls: () => number;
}

function createRecordingMock(options: MockCanvasOptions = {}): RecordingMock {
  const restoreAlpha = options.restoreAlpha ?? true;
  const restoreDash = options.restoreDash ?? true;
  const ops: RecordedOp[] = [];

  let saveDepth = 0;
  let minSaveDepth = 0;
  let saveCalls = 0;
  let restoreCalls = 0;
  let globalAlpha = options.initialAlpha ?? 1;
  let fillStyle: unknown = '#0E1422';
  let strokeStyle: unknown = '#0E1422';
  let font = '600 12px sans-serif';
  let lastDash: number[] = [];
  let drawImageCalls = 0;
  let radialGradientCalls = 0;
  let measureTextCalls = 0;
  let dashedStrokeCount = 0;
  let strokeCount = 0;
  let fillCount = 0;

  const stack: Array<{ alpha: number; dash: number[]; font: string }> = [];
  const noop = (): void => {};
  const grad = { addColorStop: noop };

  const recordOp = (op: string, text?: string): void => {
    ops.push({
      op,
      alpha: globalAlpha,
      ...(text !== undefined ? { text } : {}),
    });
  };

  const raw: Record<string, unknown> = {
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
    },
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
    translate: noop,
    scale: noop,
    rotate: noop,
    setTransform: noop,
    resetTransform: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    rect: noop,
    clip: noop,
    clearRect: noop,
    drawImage: () => {
      drawImageCalls += 1;
      recordOp('drawImage');
    },
    createLinearGradient: () => grad,
    createRadialGradient: () => {
      radialGradientCalls += 1;
      return grad;
    },
    fill: () => {
      fillCount += 1;
      if (options.throwOnFillCount !== undefined && fillCount === options.throwOnFillCount) {
        throw new Error('fill failed mid-draw');
      }
      recordOp('fill');
    },
    stroke: () => {
      strokeCount += 1;
      if (lastDash.length > 0) {
        dashedStrokeCount += 1;
        if (options.throwStrokeWhenDashed) {
          const targetIdx = options.throwOnDashedStrokeIndex ?? 1;
          if (dashedStrokeCount === targetIdx) {
            throw new Error('stroke failed while dashed');
          }
        }
      }
      if (options.throwOnStrokeCount !== undefined && strokeCount === options.throwOnStrokeCount) {
        throw new Error('stroke failed mid-draw');
      }
      recordOp('stroke');
    },
    fillRect: () => recordOp('fillRect'),
    strokeRect: () => recordOp('strokeRect'),
    fillText: (text: string) => recordOp('fillText', text),
    strokeText: (text: string) => recordOp('strokeText', text),
    measureText: (text: string) => {
      measureTextCalls += 1;
      if (options.measureTextImpl) {
        return options.measureTextImpl(text);
      }
      return { width: text.length * 10 };
    },
  };

  if (!options.omitSave) {
    raw.save = () => {
      saveCalls += 1;
      saveDepth += 1;
      stack.push({ alpha: globalAlpha, dash: lastDash.slice(), font });
    };
  }
  if (!options.omitRestore) {
    raw.restore = () => {
      restoreCalls += 1;
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) {
        minSaveDepth = saveDepth;
      }
      const top = stack.pop();
      if (top) {
        if (restoreAlpha) globalAlpha = top.alpha;
        if (restoreDash) lastDash = top.dash;
        font = top.font;
      }
    };
  }
  if (!options.omitSetLineDash) {
    raw.setLineDash = (segs: number[]) => {
      if (options.throwOnSetLineDash) {
        throw new Error('setLineDash unsupported');
      }
      lastDash = Array.isArray(segs) ? segs.slice() : [];
    };
  }
  if (!options.omitEllipse) {
    raw.ellipse = noop;
  }
  if (!options.omitQuadraticCurveTo) {
    raw.quadraticCurveTo = noop;
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getSaveCalls: () => saveCalls,
    getRestoreCalls: () => restoreCalls,
    getLastDash: () => lastDash,
    getDrawImageCalls: () => drawImageCalls,
    getRadialGradientCalls: () => radialGradientCalls,
    getMeasureTextCalls: () => measureTextCalls,
  };
}

function makeBossIntroEvent(): BattleEventView {
  return {
    id: 'ev_boss_intro_audit',
    kind: 'boss_intro',
    sourceId: 'foe_boss',
    targetId: 'foe_boss',
    value: 0,
    effectiveness: 'neutral',
    label: '渊蚀守坛 · 渊蚀兽',
  };
}

function makeVfxContext(overrides: Partial<VfxTriggerContext> = {}): VfxTriggerContext {
  return {
    sourcePos: BATTLE_STAGE_SLOTS.allyFront,
    targetPos: BATTLE_STAGE_SLOTS.foeFront,
    codexButtonPos: { x: 1120, y: 620 },
    ...overrides,
  };
}

function makeEntranceOptions(
  overrides: Partial<BattleEntranceStartOptions> = {},
): BattleEntranceStartOptions {
  return {
    isBoss: false,
    reducedMotion: false,
    enemyWorldPos: { x: 8, y: 5 },
    playerWorldPos: { x: 5, y: 5 },
    enemyName: '渊蚀兽',
    seed: 2026,
    ...overrides,
  };
}

const ZERO_TELEMETRY: UnitClanTelemetryView = {
  corrodeStacks: 0,
  corrodeDefShred: 0,
  corrodeEotDamage: 0,
  sealStacks: 0,
  sealSlow: 0,
  echoStacks: 0,
  pendingEcho: 0,
  emberStacks: 0,
  emberBonusPct: 0,
};

function makeStatus(id: string, stacks = 1): StatusEffectView {
  return {
    id,
    shortLabel: id,
    stacks,
    duration: 2,
    tone: id === 'corrode' || id === 'seal' || id === 'echo' || id === 'ember' ? id : 'debuff',
  };
}

function makeAllStatusesInput(overrides: Partial<UnitStatusAuraInput> = {}): UnitStatusAuraInput {
  return {
    x: 420,
    y: 320,
    plinthX: 420,
    plinthY: 367,
    size: 128,
    isFront: true,
    hp: 20,
    maxHp: 100,
    shield: 40,
    weakness: 2,
    clanTelemetry: {
      ...ZERO_TELEMETRY,
      corrodeStacks: 3,
      corrodeDefShred: 4,
      corrodeEotDamage: 9,
      sealStacks: 3,
      sealSlow: 2,
      echoStacks: 2,
      pendingEcho: 10,
      emberStacks: 2,
      emberBonusPct: 16,
    },
    statuses: [makeStatus('vulnerable', 2), makeStatus('charge_lock', 1)],
    animTimeSec: 0.45,
    reducedMotion: false,
    ...overrides,
  };
}

const originalDocumentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');

function setGlobalDocument(value: unknown): void {
  Object.defineProperty(globalThis, 'document', {
    value,
    configurable: true,
    writable: true,
    enumerable: true,
  });
}

function restoreGlobalDocument(): void {
  if (originalDocumentDescriptor) {
    Object.defineProperty(globalThis, 'document', originalDocumentDescriptor);
  } else {
    delete (globalThis as { document?: unknown }).document;
  }
}

afterEach(() => {
  restoreGlobalDocument();
});

describe('Audit Fixes — vfx.ts, battleEntrance.ts, statusAura.ts (7 defects)', () => {
  describe('[P1-1] vfx.ts document === null / missing createElement guard', () => {
    it('does not crash in prewarm() or drawBossIntro() when globalThis.document is null or lacks createElement, and falls back to direct vignette draw', () => {
      for (const badDoc of [null, {}]) {
        setGlobalDocument(badDoc);
        const dir = new BattleVfxDirector();
        expect(() => dir.prewarm(VIEWPORT.width, VIEWPORT.height)).not.toThrow();

        dir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
        dir.update(0.25);

        const rec = createRecordingMock({ initialAlpha: 0.5, restoreAlpha: false });
        expect(() =>
          dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay'),
        ).not.toThrow();
        expect(rec.getDrawImageCalls()).toBe(0);
        expect(rec.getRadialGradientCalls()).toBeGreaterThanOrEqual(1);
        expect(rec.ops.some((op) => op.op === 'fillRect')).toBe(true);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.globalAlpha).toBeCloseTo(0.5, 6);
      }
    });
  });

  describe('[P1-2] vfx.ts bossVignetteCache resize corruption & cold-miss canvas leak', () => {
    it('zeroes and invalidates an existing bossVignetteCache on resize when getContext fails, and falls back to direct vignette instead of blitting a blank resized canvas', () => {
      const failureModes: ReadonlyArray<{
        readonly label: string;
        readonly failCtx: () => unknown;
      }> = [
        { label: 'getContext returns null', failCtx: () => null },
        {
          label: 'offCtx lacks createRadialGradient',
          failCtx: () => ({ clearRect: () => {}, fillRect: () => {} }),
        },
        {
          label: 'getContext throws',
          failCtx: () => {
            throw new Error('context lost');
          },
        },
      ];

      for (const mode of failureModes) {
        let shouldFail = false;
        const createdCanvases: Array<{
          width: number;
          height: number;
          getContext: (type: string) => unknown;
        }> = [];
        const offRec = createRecordingMock();

        setGlobalDocument({
          createElement: (tag: string) => {
            expect(tag).toBe('canvas');
            const canvas = {
              width: 0,
              height: 0,
              getContext: (_type: string) => (shouldFail ? mode.failCtx() : offRec.ctx),
            };
            createdCanvases.push(canvas);
            return canvas;
          },
        });

        const dir = new BattleVfxDirector();
        dir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
        dir.update(0.25);

        // Frame 1 at 1280x720: valid offscreen bake & cached blit
        const frame1 = createRecordingMock();
        dir.draw(frame1.ctx, 1280, 720, 'overlay');
        expect(createdCanvases.length, mode.label).toBe(1);
        expect(createdCanvases[0]!.width, mode.label).toBe(1280);
        expect(createdCanvases[0]!.height, mode.label).toBe(720);
        expect(frame1.getDrawImageCalls(), mode.label).toBe(1);

        // Frame 2 resized to 800x600 while offscreen 2D context acquisition fails
        shouldFail = true;
        const frame2 = createRecordingMock();
        expect(() => dir.draw(frame2.ctx, 800, 600, 'overlay'), mode.label).not.toThrow();

        // Resized canvas MUST be zeroed (never left blank 800x600) and NOT blitted via drawImage
        expect(createdCanvases[0]!.width, mode.label).toBe(0);
        expect(createdCanvases[0]!.height, mode.label).toBe(0);
        expect(frame2.getDrawImageCalls(), mode.label).toBe(0);
        expect(frame2.getRadialGradientCalls(), mode.label).toBeGreaterThanOrEqual(1);
        expect(frame2.ops.some((op) => op.op === 'fillRect'), mode.label).toBe(true);
        expect(frame2.getSaveDepth(), mode.label).toBe(0);
      }
    });

    it('zeroes newly created offscreen canvas on cold miss (null ctx, missing createRadialGradient, throwing getContext, or missing getContext)', () => {
      const coldMissFactories: ReadonlyArray<{
        readonly label: string;
        readonly makeCanvas: () => { width: number; height: number; getContext?: (t: string) => unknown };
      }> = [
        {
          label: 'null getContext',
          makeCanvas: () => ({ width: 0, height: 0, getContext: () => null }),
        },
        {
          label: 'missing createRadialGradient',
          makeCanvas: () => ({
            width: 0,
            height: 0,
            getContext: () => ({ clearRect: () => {}, fillRect: () => {} }),
          }),
        },
        {
          label: 'throwing getContext',
          makeCanvas: () => ({
            width: 0,
            height: 0,
            getContext: () => {
              throw new Error('canvas ctx unavailable');
            },
          }),
        },
        {
          label: 'canvas missing getContext',
          makeCanvas: () => ({ width: 0, height: 0 }),
        },
      ];

      for (const cfg of coldMissFactories) {
        const canvases: Array<{ width: number; height: number }> = [];
        setGlobalDocument({
          createElement: () => {
            const c = cfg.makeCanvas();
            canvases.push(c);
            return c;
          },
        });

        const dir = new BattleVfxDirector();
        expect(() => dir.prewarm(1280, 720), cfg.label).not.toThrow();
        expect(canvases.length, cfg.label).toBe(1);
        expect(canvases[0]!.width, cfg.label).toBe(0);
        expect(canvases[0]!.height, cfg.label).toBe(0);

        dir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
        dir.update(0.25);
        const rec = createRecordingMock();
        expect(() => dir.draw(rec.ctx, 1280, 720, 'overlay'), cfg.label).not.toThrow();
        expect(rec.getDrawImageCalls(), cfg.label).toBe(0);
        expect(rec.getRadialGradientCalls(), cfg.label).toBeGreaterThanOrEqual(1);
        for (const c of canvases) {
          expect(c.width, cfg.label).toBe(0);
          expect(c.height, cfg.label).toBe(0);
        }
      }
    });
  });

  describe('[P1-4] vfx.ts setLineDashSafe catch & try/finally across all 8 dashed world renderers', () => {
    interface DashedRendererScenario {
      readonly name: string;
      readonly dashedStrokeIndex?: number;
      readonly directorOpts?: { readonly reducedStimulus?: boolean };
      readonly setup: (dir: BattleVfxDirector) => void;
    }

    const scenarios: readonly DashedRendererScenario[] = [
      {
        name: 'drawStrikeArc (untyped DASH_TELEGRAPH)',
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_untyped_strike',
              kind: 'hit',
              sourceId: 'ally_1',
              targetId: 'foe_1',
              value: 14,
              effectiveness: 'neutral',
              label: '',
            },
            makeVfxContext({ element: undefined }),
          );
          dir.update(0.05);
        },
      },
      {
        name: 'drawDefeatRing (inner DASH_DEFEAT_SEAL)',
        dashedStrokeIndex: 1,
        setup: (dir) => {
          dir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, {
            element: 'water',
            isBoss: false,
          });
          dir.update(0.08);
        },
      },
      {
        name: 'drawDefeatRing (boss outer DASH_BIND_SEAL)',
        dashedStrokeIndex: 2,
        setup: (dir) => {
          dir.triggerUnitDefeat('foe_boss', BATTLE_STAGE_SLOTS.foeFront, 0, {
            element: 'fire',
            isBoss: true,
          });
          dir.update(0.08);
        },
      },
      {
        name: 'drawLevelUp (DASH_BIND_SEAL)',
        setup: (dir) => {
          dir.triggerLevelUp(3, BATTLE_STAGE_SLOTS.allyFront);
          dir.update(0.15);
        },
      },
      {
        name: 'drawMissGhost (DASH_MISS_GHOST)',
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_miss_dash',
              kind: 'miss',
              sourceId: 'ally_1',
              targetId: 'foe_1',
              value: 0,
              effectiveness: 'neutral',
              label: '闪避',
            },
            makeVfxContext(),
          );
          dir.update(0.05);
        },
      },
      {
        name: 'drawEchoWave (tether DASH_BIND_SEAL)',
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_echo_dash',
              kind: 'echo_discharge',
              sourceId: 'ally_1',
              targetId: 'foe_1',
              value: 18,
              effectiveness: 'neutral',
              label: '余响',
            },
            makeVfxContext({ element: 'water' }),
          );
          dir.update(0.05);
        },
      },
      {
        name: 'drawSwapPedestal (DASH_DEFEAT_SEAL)',
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_swap_pedestal',
              kind: 'swap',
              sourceId: 'ally_front',
              targetId: 'ally_back_1',
              value: 0,
              effectiveness: 'neutral',
              label: '换阵',
            },
            {
              sourcePos: BATTLE_STAGE_SLOTS.allyFront,
              targetPos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
              element: 'wood',
            },
          );
          dir.update(0.08);
        },
      },
      {
        name: 'drawSwapTrajectoryRibbon (reducedStimulus DASH_DEFEAT_SEAL)',
        directorOpts: { reducedStimulus: true },
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_swap_ribbon_rs',
              kind: 'swap',
              sourceId: 'ally_front',
              targetId: 'ally_back_1',
              value: 0,
              effectiveness: 'neutral',
              label: '换阵',
            },
            {
              sourcePos: BATTLE_STAGE_SLOTS.allyFront,
              targetPos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
              element: 'fire',
            },
          );
          dir.update(0.08);
        },
      },
      {
        name: 'drawBindSuccess (nested save + DASH_BIND_SEAL)',
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_bind_ok_dash',
              kind: 'bind_success',
              sourceId: 'ally_1',
              targetId: 'foe_1',
              value: 0,
              effectiveness: 'neutral',
              label: '缔契成功',
            },
            makeVfxContext({ element: 'earth' }),
          );
          dir.update(0.15);
        },
      },
    ];

    it.each(scenarios)(
      'swallows throwing ctx.setLineDash cleanly in setLineDashSafe without leaking saveDepth: $name',
      (sc) => {
        const dir = new BattleVfxDirector(sc.directorOpts);
        sc.setup(dir);
        const rec = createRecordingMock({ throwOnSetLineDash: true });
        expect(
          () => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world'),
          sc.name,
        ).not.toThrow();
        expect(rec.ops.length, sc.name).toBeGreaterThan(0);
        expect(rec.getSaveDepth(), sc.name).toBe(0);
        expect(rec.getMinSaveDepth(), sc.name).toBe(0);
      },
    );

    it.each(scenarios)(
      'resets DASH_EMPTY and unwinds all ctx.save() frames in try/finally when stroke() throws while dashed: $name',
      (sc) => {
        const dir = new BattleVfxDirector(sc.directorOpts);
        sc.setup(dir);
        const rec = createRecordingMock({
          initialAlpha: 0.45,
          restoreAlpha: false,
          restoreDash: false,
          throwStrokeWhenDashed: true,
          throwOnDashedStrokeIndex: sc.dashedStrokeIndex ?? 1,
        });
        expect(
          () => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world'),
          sc.name,
        ).toThrow('stroke failed while dashed');
        expect(rec.getSaveDepth(), `${sc.name}: leaked saveDepth`).toBe(0);
        expect(rec.getMinSaveDepth(), `${sc.name}: underflowed saveDepth`).toBe(0);
        expect(rec.getLastDash(), `${sc.name}: leaked non-empty dash`).toEqual([]);
        expect(rec.ctx.globalAlpha, `${sc.name}: leaked globalAlpha`).toBeCloseTo(0.45, 6);
      },
    );
  });

  describe('[P1-5] vfx.ts world-layer renderers multiply & restore caller baseAlpha', () => {
    interface WorldAlphaScenario {
      readonly name: string;
      readonly throwOnFill?: boolean;
      readonly setup: (dir: BattleVfxDirector) => void;
    }

    const alphaScenarios: readonly WorldAlphaScenario[] = [
      {
        name: 'drawParticles',
        throwOnFill: true,
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_particles_alpha',
              kind: 'hit',
              sourceId: 'ally_1',
              targetId: 'foe_1',
              value: 16,
              effectiveness: 'neutral',
              label: '',
            },
            makeVfxContext({ element: undefined, skillTier: 'light' }),
          );
          dir.update(0.06);
        },
      },
      {
        name: 'drawWeaknessGlyph (including full-mode wing bracket alpha)',
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_weakness_alpha',
              kind: 'weakness_add',
              sourceId: 'ally_1',
              targetId: 'foe_1',
              value: 2,
              effectiveness: 'neutral',
              label: '',
            },
            makeVfxContext(),
          );
          dir.update(0.08);
        },
      },
      {
        name: 'drawCorrodeBurst',
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_corrode_alpha',
              kind: 'weakness_add',
              sourceId: 'ally_1',
              targetId: 'foe_1',
              value: 2,
              effectiveness: 'neutral',
              label: '蚀+2',
            },
            makeVfxContext(),
          );
          dir.update(0.08);
        },
      },
      {
        name: 'drawSealStamp',
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_seal_alpha',
              kind: 'weakness_add',
              sourceId: 'ally_1',
              targetId: 'foe_1',
              value: 2,
              effectiveness: 'neutral',
              label: '印+2',
            },
            makeVfxContext(),
          );
          dir.update(0.08);
        },
      },
      {
        name: 'drawBindSuccess',
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_bind_alpha',
              kind: 'bind_success',
              sourceId: 'ally_1',
              targetId: 'foe_1',
              value: 0,
              effectiveness: 'neutral',
              label: '缔契成功',
            },
            makeVfxContext({ element: 'earth' }),
          );
          dir.update(0.15);
        },
      },
    ];

    it.each(alphaScenarios)(
      'multiplies caller baseAlpha=0.4 and restores ctx.globalAlpha even when restore() does not snapshot globalAlpha: $name',
      (sc) => {
        const dir = new BattleVfxDirector();
        sc.setup(dir);
        const rec = createRecordingMock({ initialAlpha: 0.4, restoreAlpha: false });
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

        expect(rec.ops.length, sc.name).toBeGreaterThan(0);
        for (const op of rec.ops) {
          expect(
            op.alpha,
            `${sc.name}: op ${op.op} overwrote caller globalAlpha=0.4 with ${op.alpha}`,
          ).toBeLessThanOrEqual(0.4 + 1e-6);
        }
        expect(
          rec.ops.some((op) => op.alpha > 0.01 && op.alpha <= 0.4 + 1e-6),
          sc.name,
        ).toBe(true);
        expect(rec.ctx.globalAlpha, sc.name).toBeCloseTo(0.4, 6);
        expect(rec.getSaveDepth(), sc.name).toBe(0);
      },
    );

    it('composes drawWeaknessGlyph full-mode wing bracket alpha against caller baseAlpha', () => {
      const weakDir = new BattleVfxDirector();
      weakDir.trigger(
        {
          id: 'ev_weak_wings',
          kind: 'weakness_add',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 1,
          effectiveness: 'neutral',
          label: '',
        },
        makeVfxContext(),
      );
      weakDir.update(0.08);
      const weakRec = createRecordingMock({ initialAlpha: 0.4, restoreAlpha: false });
      weakDir.draw(weakRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      const strokes = weakRec.ops.filter((op) => op.op === 'stroke');
      expect(strokes.length).toBeGreaterThanOrEqual(4);
      // Strokes 0..2 are the fractured diamond halo/halves/chevron (baseAlpha * alpha = 0.4);
      // stroke 3 is the full-mode flanking wing bracket (baseAlpha * alpha * 0.88 = 0.352).
      const wingStroke = strokes[3]!;
      expect(wingStroke.alpha).toBeCloseTo(0.4 * 0.88, 5);
      expect(weakRec.ctx.globalAlpha).toBeCloseTo(0.4, 6);
    });

    it.each(alphaScenarios)(
      'restores caller globalAlpha and saveDepth in try/finally if a draw call throws mid-render: $name',
      (sc) => {
        const dir = new BattleVfxDirector();
        sc.setup(dir);
        const rec = createRecordingMock({
          initialAlpha: 0.35,
          restoreAlpha: false,
          ...(sc.throwOnFill ? { throwOnFillCount: 1 } : { throwOnStrokeCount: 1 }),
        });
        expect(
          () => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world'),
          sc.name,
        ).toThrow(sc.throwOnFill ? 'fill failed mid-draw' : 'stroke failed mid-draw');
        expect(rec.getSaveDepth(), sc.name).toBe(0);
        expect(rec.ctx.globalAlpha, sc.name).toBeCloseTo(0.35, 6);
      },
    );
  });

  describe('[P2-1] battleEntrance.ts measureTextWidthSafe null/undefined/throwing measureText', () => {
    it('degrades cleanly without throwing when ctx.measureText returns null, undefined, missing width, or throws during arrive banner draw', () => {
      const badMeasureImpls: ReadonlyArray<{
        readonly label: string;
        readonly impl: (text: string) => unknown;
      }> = [
        { label: 'returns null', impl: () => null },
        { label: 'returns undefined', impl: () => undefined },
        { label: 'returns object missing width', impl: () => ({}) },
        {
          label: 'throws Error',
          impl: () => {
            throw new Error('measureText unavailable');
          },
        },
      ];

      for (const cfg of badMeasureImpls) {
        const dir = new BattleEntranceDirector();
        dir.start(makeEntranceOptions({ isBoss: true, enemyName: '渊蚀兽' }));
        // Advance into arrive phase (boss wipeEndMs = 880ms) where bannerAlpha > 0.01
        dir.update(1.1);
        expect(dir.getSnapshot().phase, cfg.label).toBe('arrive');
        expect(dir.getSnapshot().bannerAlpha, cfg.label).toBeGreaterThan(0.01);

        const rec = createRecordingMock({ measureTextImpl: cfg.impl });
        expect(
          () => dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height),
          cfg.label,
        ).not.toThrow();
        expect(rec.getMeasureTextCalls(), cfg.label).toBeGreaterThanOrEqual(2);
        expect(rec.ops.some((op) => op.op === 'fillText' && op.text === '渊蚀兽'), cfg.label).toBe(
          true,
        );
        expect(rec.getSaveDepth(), cfg.label).toBe(0);
      }
    });
  });

  describe('[P2-2] battleEntrance.ts releases bannerMeasureCtx on update() completion & skip()', () => {
    it('clears bannerMeasureCtx when update() reaches totalMs and when skip() ends the sequence', () => {
      // 1. Natural completion via update()
      const completeDir = new BattleEntranceDirector();
      completeDir.start(makeEntranceOptions({ enemyName: '渊蚀兽' }));
      completeDir.update(0.7);
      expect(completeDir.getSnapshot().phase).toBe('arrive');
      const recA = createRecordingMock();
      completeDir.drawOverlay(recA.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(recA.getMeasureTextCalls()).toBeGreaterThanOrEqual(1);
      expect(
        (completeDir as unknown as { bannerMeasureCtx: unknown }).bannerMeasureCtx,
      ).toBe(recA.ctx);

      completeDir.update(5);
      expect(completeDir.isActive()).toBe(false);
      expect(
        (completeDir as unknown as { bannerMeasureCtx: unknown }).bannerMeasureCtx,
      ).toBeNull();

      // 2. Early termination via skip()
      const skipDir = new BattleEntranceDirector();
      skipDir.start(makeEntranceOptions({ enemyName: '窑烬守卫' }));
      skipDir.update(0.7);
      expect(skipDir.getSnapshot().phase).toBe('arrive');
      const recB = createRecordingMock();
      skipDir.drawOverlay(recB.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(recB.getMeasureTextCalls()).toBeGreaterThanOrEqual(1);
      expect(
        (skipDir as unknown as { bannerMeasureCtx: unknown }).bannerMeasureCtx,
      ).toBe(recB.ctx);

      expect(skipDir.skip()).toBe(true);
      expect(skipDir.isActive()).toBe(false);
      expect(
        (skipDir as unknown as { bannerMeasureCtx: unknown }).bannerMeasureCtx,
      ).toBeNull();
    });
  });

  describe('[R82-5][P2] statusAura.ts guarded ctx.save()/ctx.restore() on minimal stubs', () => {
    it('renders all 8 statuses + low-HP crisis cleanly without throwing on minimal stub ctx omitting save/restore/setLineDash/ellipse/quadraticCurveTo', () => {
      const minRec = createRecordingMock({
        omitSave: true,
        omitRestore: true,
        omitSetLineDash: true,
        omitEllipse: true,
        omitQuadraticCurveTo: true,
      });
      for (const reducedMotion of [false, true]) {
        for (const layer of ['all', 'underlay', 'overlay'] as const) {
          expect(() =>
            drawUnitStatusAuras(
              minRec.ctx,
              makeAllStatusesInput({ reducedMotion, layer }),
            ),
          ).not.toThrow();
        }
      }
      expect(minRec.ops.length).toBeGreaterThan(20);
      expect(minRec.getSaveCalls()).toBe(0);
      expect(minRec.getRestoreCalls()).toBe(0);

      // Asymmetric stubs: only save (no restore) or only restore (no save) must not throw or unbalance
      const saveOnly = createRecordingMock({ omitRestore: true });
      expect(() => drawUnitStatusAuras(saveOnly.ctx, makeAllStatusesInput())).not.toThrow();
      expect(saveOnly.getSaveCalls()).toBe(0);
      expect(saveOnly.ops.length).toBeGreaterThan(10);

      const restoreOnly = createRecordingMock({ omitSave: true });
      expect(() => drawUnitStatusAuras(restoreOnly.ctx, makeAllStatusesInput())).not.toThrow();
      expect(restoreOnly.getRestoreCalls()).toBe(0);
      expect(restoreOnly.ops.length).toBeGreaterThan(10);

      // Full ctx with save & restore preserves balanced saveDepth === 0 on normal draw and mid-draw throw
      const fullRec = createRecordingMock();
      drawUnitStatusAuras(fullRec.ctx, makeAllStatusesInput());
      expect(fullRec.getSaveCalls()).toBe(1);
      expect(fullRec.getRestoreCalls()).toBe(1);
      expect(fullRec.getSaveDepth()).toBe(0);

      const throwRec = createRecordingMock({
        restoreDash: false,
        throwStrokeWhenDashed: true,
      });
      expect(() => drawUnitStatusAuras(throwRec.ctx, makeAllStatusesInput())).toThrow(
        'stroke failed while dashed',
      );
      expect(throwRec.getSaveCalls()).toBe(1);
      expect(throwRec.getRestoreCalls()).toBe(1);
      expect(throwRec.getSaveDepth()).toBe(0);
      expect(throwRec.getLastDash()).toEqual([]);
    });
  });
});
