import { afterEach, describe, expect, it } from 'vitest';

import {
  BattleEntranceDirector,
  type BattleEntranceStartOptions,
} from '../src/render/battleEntrance';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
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
  readonly fillStyle?: unknown;
  readonly strokeStyle?: unknown;
  readonly rectW?: number;
  readonly rectH?: number;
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
  readonly omitArc?: boolean;
  readonly omitEllipse?: boolean;
  readonly omitQuadraticCurveTo?: boolean;
  readonly omitClearRect?: boolean;
  readonly omitFillRect?: boolean;
  readonly omitStrokeRect?: boolean;
  readonly omitCreateLinearGradient?: boolean;
  readonly omitCreateRadialGradient?: boolean;
  readonly createLinearGradientImpl?: () => unknown;
  readonly createRadialGradientImpl?: () => unknown;
  readonly throwOnFillRect?: boolean;
  readonly throwOnDrawImage?: boolean;
  readonly readOnlyFont?: boolean;
  readonly initialFont?: string;
  readonly measureTextImpl?: (text: string, font: string) => unknown;
}

interface RecordingMock {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  getSaveDepth: () => number;
  getMaxSaveDepth: () => number;
  getMinSaveDepth: () => number;
  getSaveCalls: () => number;
  getRestoreCalls: () => number;
  getLastDash: () => readonly number[];
  getDrawImageCalls: () => number;
  getRadialGradientCalls: () => number;
  getLinearGradientCalls: () => number;
  getMeasureTextCalls: () => number;
  getStrokeCount: () => number;
  getFillCount: () => number;
  getEllipseCalls: () => number;
  setReadOnlyFont: (readOnly: boolean) => void;
}

function createRecordingMock(options: MockCanvasOptions = {}): RecordingMock {
  const restoreAlpha = options.restoreAlpha ?? true;
  const restoreDash = options.restoreDash ?? true;
  let readOnlyFont = options.readOnlyFont === true;
  const ops: RecordedOp[] = [];

  let saveDepth = 0;
  let maxSaveDepth = 0;
  let minSaveDepth = 0;
  let saveCalls = 0;
  let restoreCalls = 0;
  let globalAlpha = options.initialAlpha ?? 1;
  let fillStyle: unknown = '#0E1422';
  let strokeStyle: unknown = '#0E1422';
  let font = options.initialFont ?? '600 12px sans-serif';
  let lastDash: number[] = [];
  let drawImageCalls = 0;
  let radialGradientCalls = 0;
  let linearGradientCalls = 0;
  let measureTextCalls = 0;
  let dashedStrokeCount = 0;
  let strokeCount = 0;
  let fillCount = 0;
  let ellipseCalls = 0;

  const stack: Array<{ alpha: number; dash: number[]; font: string }> = [];
  const noop = (): void => {};
  const grad = { addColorStop: noop };

  const recordOp = (
    op: string,
    extra?: { readonly text?: string; readonly rectW?: number; readonly rectH?: number },
  ): void => {
    ops.push({
      op,
      alpha: globalAlpha,
      fillStyle,
      strokeStyle,
      ...(extra?.text !== undefined ? { text: extra.text } : {}),
      ...(extra?.rectW !== undefined ? { rectW: extra.rectW } : {}),
      ...(extra?.rectH !== undefined ? { rectH: extra.rectH } : {}),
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
      if (readOnlyFont) {
        throw new TypeError('Cannot set read-only property font');
      }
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
    rect: noop,
    clip: noop,
    drawImage: () => {
      drawImageCalls += 1;
      if (options.throwOnDrawImage) {
        throw new Error('drawImage failed');
      }
      recordOp('drawImage');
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
    fillText: (text: string) => recordOp('fillText', { text }),
    strokeText: (text: string) => recordOp('strokeText', { text }),
    measureText: (text: string) => {
      measureTextCalls += 1;
      if (options.measureTextImpl) {
        return options.measureTextImpl(text, font);
      }
      return { width: text.length * 10 };
    },
  };

  if (!options.omitClearRect) {
    raw.clearRect = noop;
  }
  if (!options.omitFillRect) {
    raw.fillRect = (_x: number, _y: number, w: number, h: number) => {
      if (options.throwOnFillRect) {
        throw new Error('fillRect failed');
      }
      recordOp('fillRect', { rectW: w, rectH: h });
    };
  }
  if (!options.omitStrokeRect) {
    raw.strokeRect = () => recordOp('strokeRect');
  }
  if (!options.omitCreateLinearGradient) {
    raw.createLinearGradient = () => {
      linearGradientCalls += 1;
      if (options.createLinearGradientImpl) {
        return options.createLinearGradientImpl();
      }
      return grad;
    };
  }
  if (!options.omitCreateRadialGradient) {
    raw.createRadialGradient = () => {
      radialGradientCalls += 1;
      if (options.createRadialGradientImpl) {
        return options.createRadialGradientImpl();
      }
      return grad;
    };
  }
  if (!options.omitSave) {
    raw.save = () => {
      saveCalls += 1;
      saveDepth += 1;
      if (saveDepth > maxSaveDepth) {
        maxSaveDepth = saveDepth;
      }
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
  if (!options.omitArc) {
    raw.arc = noop;
  }
  if (!options.omitEllipse) {
    raw.ellipse = () => {
      ellipseCalls += 1;
    };
  }
  if (!options.omitQuadraticCurveTo) {
    raw.quadraticCurveTo = noop;
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    getSaveDepth: () => saveDepth,
    getMaxSaveDepth: () => maxSaveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getSaveCalls: () => saveCalls,
    getRestoreCalls: () => restoreCalls,
    getLastDash: () => lastDash,
    getDrawImageCalls: () => drawImageCalls,
    getRadialGradientCalls: () => radialGradientCalls,
    getLinearGradientCalls: () => linearGradientCalls,
    getMeasureTextCalls: () => measureTextCalls,
    getStrokeCount: () => strokeCount,
    getFillCount: () => fillCount,
    getEllipseCalls: () => ellipseCalls,
    setReadOnlyFont: (next: boolean) => {
      readOnlyFont = next;
    },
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

describe('Deep Audit f3be14ab Fixes — vfx.ts, battleEntrance.ts, statusAura.ts (5 defects)', () => {
  describe('[P1-3] vfx.ts ensureBossVignetteCache stale resize detachment, degraded offCtx & hostile setters', () => {
    it('detaches cache before resize, zeroes backing canvas, and falls back to direct vignette without crashing across degraded offCtx modes', () => {
      const degradedOffCtxModes: ReadonlyArray<{
        readonly label: string;
        readonly makeOffCtx: () => unknown;
      }> = [
        {
          label: 'offCtx lacks fillRect',
          makeOffCtx: () => createRecordingMock({ omitFillRect: true }).ctx,
        },
        {
          label: 'offCtx.createRadialGradient returns null',
          makeOffCtx: () =>
            createRecordingMock({ createRadialGradientImpl: () => null }).ctx,
        },
        {
          label: 'offCtx.createRadialGradient returns object missing addColorStop',
          makeOffCtx: () =>
            createRecordingMock({ createRadialGradientImpl: () => ({}) }).ctx,
        },
        {
          label: 'offCtx.createRadialGradient throws',
          makeOffCtx: () =>
            createRecordingMock({
              createRadialGradientImpl: () => {
                throw new Error('radial gradient failed');
              },
            }).ctx,
        },
        {
          label: 'offCtx grad.addColorStop throws',
          makeOffCtx: () =>
            createRecordingMock({
              createRadialGradientImpl: () => ({
                addColorStop: () => {
                  throw new Error('addColorStop failed');
                },
              }),
            }).ctx,
        },
        {
          label: 'offCtx.fillRect throws',
          makeOffCtx: () => createRecordingMock({ throwOnFillRect: true }).ctx,
        },
      ];

      for (const mode of degradedOffCtxModes) {
        let degraded = false;
        const createdCanvases: Array<{
          width: number;
          height: number;
          getContext: (type: string) => unknown;
        }> = [];
        const healthyOff = createRecordingMock();

        setGlobalDocument({
          createElement: () => {
            const canvas = {
              width: 0,
              height: 0,
              getContext: () => (degraded ? mode.makeOffCtx() : healthyOff.ctx),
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
        expect(frame1.getDrawImageCalls(), mode.label).toBe(1);

        // Frame 2 resized to 800x600 while offCtx degrades
        degraded = true;
        const frame2 = createRecordingMock();
        expect(() => dir.draw(frame2.ctx, 800, 600, 'overlay'), mode.label).not.toThrow();
        expect(createdCanvases[0]!.width, mode.label).toBe(0);
        expect(createdCanvases[0]!.height, mode.label).toBe(0);
        expect(frame2.getDrawImageCalls(), mode.label).toBe(0);
        expect(frame2.ops.some((op) => op.op === 'fillRect'), mode.label).toBe(true);
        expect(frame2.getSaveDepth(), mode.label).toBe(0);

        // Frame 3 back at original 1280x720 MUST NOT hit stale cache from Frame 1
        const frame3 = createRecordingMock();
        expect(() => dir.draw(frame3.ctx, 1280, 720, 'overlay'), mode.label).not.toThrow();
        expect(frame3.getDrawImageCalls(), mode.label).toBe(0);
        expect(frame3.ops.some((op) => op.op === 'fillRect'), mode.label).toBe(true);
        for (const c of createdCanvases) {
          expect(c.width, mode.label).toBe(0);
          expect(c.height, mode.label).toBe(0);
        }
      }
    });

    it('succeeds when offCtx omits clearRect, and survives hostile canvas setters and throwing/null document.createElement', () => {
      // 1. Minimal offCtx omitting clearRect still bakes & blits cleanly
      const minimalOff = createRecordingMock({ omitClearRect: true });
      setGlobalDocument({
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: () => minimalOff.ctx,
        }),
      });
      const minDir = new BattleVfxDirector();
      minDir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
      minDir.update(0.25);
      const minOut = createRecordingMock();
      expect(() => minDir.draw(minOut.ctx, 1280, 720, 'overlay')).not.toThrow();
      expect(minOut.getDrawImageCalls()).toBe(1);

      // 2. Hostile resize width setter must detach stale cache BEFORE throwing and survive hostile zeroing
      let throwOnResize = false;
      let throwOnZero = false;
      let wVal = 0;
      let hVal = 0;
      const healthyOff = createRecordingMock();
      const hostileCanvas = {
        get width() {
          return wVal;
        },
        set width(v: number) {
          if (v > 0 && throwOnResize) throw new Error('width resize denied');
          if (v === 0 && throwOnZero) throw new Error('width zero denied');
          wVal = v;
        },
        get height() {
          return hVal;
        },
        set height(v: number) {
          if (v === 0 && throwOnZero) throw new Error('height zero denied');
          hVal = v;
        },
        getContext: () => healthyOff.ctx,
      };
      setGlobalDocument({ createElement: () => hostileCanvas });

      const hostileDir = new BattleVfxDirector();
      hostileDir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
      hostileDir.update(0.25);
      const firstPass = createRecordingMock();
      hostileDir.draw(firstPass.ctx, 1280, 720, 'overlay');
      expect(firstPass.getDrawImageCalls()).toBe(1);

      // Resize throws on width=800 and also throws when attempting to zero
      throwOnResize = true;
      throwOnZero = true;
      const resizePass = createRecordingMock();
      expect(() => hostileDir.draw(resizePass.ctx, 800, 600, 'overlay')).not.toThrow();
      expect(resizePass.getDrawImageCalls()).toBe(0);
      expect(resizePass.ops.some((op) => op.op === 'fillRect')).toBe(true);

      // Cache must already be detached so drawing at 1280x720 again attempts fresh creation (and fails safely) instead of blitting stale cache
      const retryPass = createRecordingMock();
      expect(() => hostileDir.draw(retryPass.ctx, 1280, 720, 'overlay')).not.toThrow();
      expect(retryPass.getDrawImageCalls()).toBe(0);

      // 3. Throwing / null document.createElement('canvas')
      for (const createElement of [
        () => {
          throw new Error('createElement blocked');
        },
        () => null,
      ]) {
        setGlobalDocument({ createElement });
        const dir = new BattleVfxDirector();
        expect(() => dir.prewarm(1280, 720)).not.toThrow();
        dir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
        dir.update(0.25);
        const rec = createRecordingMock();
        expect(() => dir.draw(rec.ctx, 1280, 720, 'overlay')).not.toThrow();
        expect(rec.getDrawImageCalls()).toBe(0);
        expect(rec.ops.some((op) => op.op === 'fillRect')).toBe(true);
      }
    });
  });

  describe('[P1-4] vfx.ts measureTextWidthSafe guards throws and rejects negative/zero width for non-empty text', () => {
    it('survives throwing/null/non-positive measureText in boss intro badge and banner callouts without negative or collapsed widths', () => {
      const badMeasureImpls: ReadonlyArray<{
        readonly label: string;
        readonly impl: (text: string) => unknown;
      }> = [
        {
          label: 'throws Error',
          impl: () => {
            throw new Error('measureText unavailable');
          },
        },
        { label: 'returns null', impl: () => null },
        { label: 'returns undefined', impl: () => undefined },
        { label: 'returns missing width', impl: () => ({}) },
        { label: 'returns negative width', impl: () => ({ width: -120 }) },
        { label: 'returns zero width for non-empty text', impl: () => ({ width: 0 }) },
        { label: 'returns NaN width', impl: () => ({ width: Number.NaN }) },
        { label: 'returns Infinity width', impl: () => ({ width: Number.POSITIVE_INFINITY }) },
      ];

      for (const cfg of badMeasureImpls) {
        // 1. Banner callout (via triggerLevelUp) exercises drawCallout -> measureTextWidthSafe
        const calloutDir = new BattleVfxDirector();
        calloutDir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront);
        calloutDir.update(0.15);

        const calloutRec = createRecordingMock({
          initialAlpha: 0.7,
          restoreAlpha: false,
          measureTextImpl: cfg.impl,
        });
        expect(
          () => calloutDir.draw(calloutRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay'),
          `callout:${cfg.label}`,
        ).not.toThrow();
        expect(calloutRec.getMeasureTextCalls(), `callout:${cfg.label}`).toBeGreaterThanOrEqual(1);
        expect(calloutRec.getSaveDepth(), `callout:${cfg.label}`).toBe(0);
        expect(calloutRec.ctx.globalAlpha, `callout:${cfg.label}`).toBeCloseTo(0.7, 6);

        // Banner box fillRect width MUST reflect heuristic positive textW + padX*2 (> 60), never negative or collapsed to 36
        const bannerRects = calloutRec.ops.filter(
          (op) => op.op === 'fillRect' && op.rectW !== undefined && op.rectH !== undefined && op.rectH > 2,
        );
        expect(bannerRects.length, `callout:${cfg.label}`).toBeGreaterThanOrEqual(1);
        for (const r of bannerRects) {
          expect(r.rectW, `callout:${cfg.label} produced collapsed/negative banner rectW=${r.rectW}`).toBeGreaterThan(60);
        }

        // 2. Boss intro badge exercises drawBossIntro -> measureTextWidthSafe
        const bossDir = new BattleVfxDirector();
        bossDir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
        bossDir.update(0.5);

        const bossRec = createRecordingMock({
          initialAlpha: 0.6,
          restoreAlpha: false,
          measureTextImpl: cfg.impl,
        });
        expect(
          () => bossDir.draw(bossRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay'),
          `bossIntro:${cfg.label}`,
        ).not.toThrow();
        expect(bossRec.getMeasureTextCalls(), `bossIntro:${cfg.label}`).toBeGreaterThanOrEqual(1);
        expect(bossRec.getSaveDepth(), `bossIntro:${cfg.label}`).toBe(0);
        expect(bossRec.ctx.globalAlpha, `bossIntro:${cfg.label}`).toBeCloseTo(0.6, 6);
      }
    });
  });

  describe('[P1-5] vfx.ts drawImpactFlash gradient fallback & try/finally alpha/saveDepth safety', () => {
    function setupImpactFlashDirector(): BattleVfxDirector {
      const dir = new BattleVfxDirector();
      dir.trigger(
        {
          id: 'ev_impact_flash_audit',
          kind: 'crit',
          sourceId: 'ally_1',
          targetId: 'foe_1',
          value: 42,
          effectiveness: 'advantage',
          label: '暴击',
        },
        makeVfxContext({ element: 'fire', skillTier: 'heavy' }),
      );
      dir.update(0.09);
      return dir;
    }

    it('falls back cleanly to solid circle when createRadialGradient returns null, lacks addColorStop, or throws', () => {
      const badGradModes: ReadonlyArray<{
        readonly label: string;
        readonly opts: MockCanvasOptions;
      }> = [
        { label: 'createRadialGradient returns null', opts: { createRadialGradientImpl: () => null } },
        {
          label: 'createRadialGradient returns object missing addColorStop',
          opts: { createRadialGradientImpl: () => ({}) },
        },
        {
          label: 'createRadialGradient throws',
          opts: {
            createRadialGradientImpl: () => {
              throw new Error('createRadialGradient failed');
            },
          },
        },
        {
          label: 'grad.addColorStop throws',
          opts: {
            createRadialGradientImpl: () => ({
              addColorStop: () => {
                throw new Error('addColorStop failed');
              },
            }),
          },
        },
        {
          label: 'omit createRadialGradient',
          opts: { omitCreateRadialGradient: true },
        },
      ];

      for (const mode of badGradModes) {
        const dir = setupImpactFlashDirector();
        const rec = createRecordingMock({
          initialAlpha: 0.45,
          restoreAlpha: false,
          ...mode.opts,
        });
        expect(
          () => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world'),
          mode.label,
        ).not.toThrow();
        expect(rec.ops.some((op) => op.op === 'fill'), mode.label).toBe(true);
        expect(rec.ops.some((op) => op.op === 'stroke'), mode.label).toBe(true);
        expect(rec.getSaveDepth(), mode.label).toBe(0);
        expect(rec.getMinSaveDepth(), mode.label).toBe(0);
        expect(rec.ctx.globalAlpha, mode.label).toBeCloseTo(0.45, 6);
      }
    });

    it('restores globalAlpha and unwinds both outer and inner ctx.save() blocks on normal draw and on any mid-draw fill/stroke throw with restoreAlpha: false', () => {
      const dir = setupImpactFlashDirector();

      // Normal draw with restoreAlpha: false must NOT leak drawImpactFlash inner globalAlpha
      const baseline = createRecordingMock({ initialAlpha: 0.45, restoreAlpha: false });
      dir.draw(baseline.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(baseline.getMaxSaveDepth()).toBeGreaterThanOrEqual(3);
      expect(baseline.getSaveDepth()).toBe(0);
      expect(baseline.ctx.globalAlpha).toBeCloseTo(0.45, 6);

      const totalFills = baseline.getFillCount();
      const totalStrokes = baseline.getStrokeCount();
      expect(totalFills).toBeGreaterThan(0);
      expect(totalStrokes).toBeGreaterThan(0);

      for (let f = 1; f <= totalFills; f += 1) {
        const rec = createRecordingMock({
          initialAlpha: 0.45,
          restoreAlpha: false,
          throwOnFillCount: f,
        });
        expect(
          () => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world'),
          `impactFlash fill#${f}`,
        ).toThrow('fill failed mid-draw');
        expect(rec.getSaveDepth(), `impactFlash fill#${f}`).toBe(0);
        expect(rec.getMinSaveDepth(), `impactFlash fill#${f}`).toBe(0);
        expect(rec.ctx.globalAlpha, `impactFlash fill#${f}`).toBeCloseTo(0.45, 6);
      }

      for (let s = 1; s <= totalStrokes; s += 1) {
        const rec = createRecordingMock({
          initialAlpha: 0.45,
          restoreAlpha: false,
          throwOnStrokeCount: s,
        });
        expect(
          () => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world'),
          `impactFlash stroke#${s}`,
        ).toThrow('stroke failed mid-draw');
        expect(rec.getSaveDepth(), `impactFlash stroke#${s}`).toBe(0);
        expect(rec.getMinSaveDepth(), `impactFlash stroke#${s}`).toBe(0);
        expect(rec.ctx.globalAlpha, `impactFlash stroke#${s}`).toBeCloseTo(0.45, 6);
      }
    });
  });

  describe('[P2-1] statusAura.ts restores globalAlpha on mid-draw throw when !hasSaveRestore or restoreAlpha: false', () => {
    const auraThrowScenarios: ReadonlyArray<{
      readonly name: string;
      readonly input: UnitStatusAuraInput;
    }> = [
      {
        name: 'drawLowHpCrisisUnderlay (normal motion breathing alpha)',
        input: {
          x: 420,
          y: 320,
          plinthX: 420,
          plinthY: 367,
          size: 128,
          isFront: true,
          hp: 15,
          maxHp: 100,
          shield: 0,
          weakness: 0,
          clanTelemetry: ZERO_TELEMETRY,
          statuses: [],
          animTimeSec: 0.3,
          reducedMotion: false,
          layer: 'underlay',
        },
      },
      {
        name: 'drawLowHpCrisisOverlay (normal motion breathing alpha)',
        input: {
          x: 420,
          y: 320,
          plinthX: 420,
          plinthY: 367,
          size: 128,
          isFront: true,
          hp: 15,
          maxHp: 100,
          shield: 0,
          weakness: 0,
          clanTelemetry: ZERO_TELEMETRY,
          statuses: [],
          animTimeSec: 0.3,
          reducedMotion: false,
          layer: 'overlay',
        },
      },
      {
        name: 'drawVulnerableBreachMarks (calmDense 0.85x alpha attenuation)',
        input: makeAllStatusesInput({
          hp: 100,
          maxHp: 100,
          reducedMotion: true,
          layer: 'overlay',
        }),
      },
    ];

    it.each(auraThrowScenarios)(
      'restores caller globalAlpha=0.65 and resets dash across every mid-draw stroke throw: $name',
      (sc) => {
        const dryRun = createRecordingMock({ initialAlpha: 0.65 });
        drawUnitStatusAuras(dryRun.ctx, sc.input);
        const totalStrokes = dryRun.getStrokeCount();
        expect(totalStrokes, sc.name).toBeGreaterThan(0);

        const mockVariants: ReadonlyArray<{
          readonly label: string;
          readonly opts: MockCanvasOptions;
        }> = [
          {
            label: 'omitSave+omitRestore',
            opts: { initialAlpha: 0.65, omitSave: true, omitRestore: true },
          },
          {
            label: 'restoreAlpha:false',
            opts: { initialAlpha: 0.65, restoreAlpha: false, restoreDash: false },
          },
        ];

        for (const variant of mockVariants) {
          for (let s = 1; s <= totalStrokes; s += 1) {
            const rec = createRecordingMock({
              ...variant.opts,
              throwOnStrokeCount: s,
            });
            expect(
              () => drawUnitStatusAuras(rec.ctx, sc.input),
              `${sc.name} [${variant.label}] stroke#${s}`,
            ).toThrow('stroke failed mid-draw');
            expect(
              rec.ctx.globalAlpha,
              `${sc.name} [${variant.label}] stroke#${s} leaked globalAlpha`,
            ).toBeCloseTo(0.65, 6);
            expect(
              rec.getLastDash(),
              `${sc.name} [${variant.label}] stroke#${s} leaked dash`,
            ).toEqual([]);
            expect(rec.getSaveDepth(), `${sc.name} [${variant.label}] stroke#${s}`).toBe(0);
          }
        }
      },
    );
  });

  describe('[P2-2] battleEntrance.ts & vfx.ts secondary gradient guards and non-dashed world save/restore try/finally', () => {
    it('battleEntrance getCachedBannerBgGradient falls back to PALETTE.bgPanel when createLinearGradient is missing, returns null/invalid, or throws', () => {
      const badLinearModes: ReadonlyArray<{
        readonly label: string;
        readonly opts: MockCanvasOptions;
      }> = [
        { label: 'returns null', opts: { createLinearGradientImpl: () => null } },
        { label: 'returns object missing addColorStop', opts: { createLinearGradientImpl: () => ({}) } },
        {
          label: 'createLinearGradient throws',
          opts: {
            createLinearGradientImpl: () => {
              throw new Error('linearGradient failed');
            },
          },
        },
        {
          label: 'grad.addColorStop throws',
          opts: {
            createLinearGradientImpl: () => ({
              addColorStop: () => {
                throw new Error('addColorStop failed');
              },
            }),
          },
        },
        { label: 'omitCreateLinearGradient', opts: { omitCreateLinearGradient: true } },
      ];

      for (const mode of badLinearModes) {
        const dir = new BattleEntranceDirector();
        dir.start(makeEntranceOptions({ isBoss: true, enemyName: '渊蚀兽' }));
        dir.update(1.1);
        expect(dir.getSnapshot().phase, mode.label).toBe('arrive');
        expect(dir.getSnapshot().bannerAlpha, mode.label).toBeGreaterThan(0.01);

        const rec = createRecordingMock(mode.opts);
        expect(
          () => dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height),
          mode.label,
        ).not.toThrow();
        expect(
          rec.ops.some((op) => op.op === 'fill' && op.fillStyle === '#192238'),
          `${mode.label}: expected solid PALETTE.bgPanel (#192238) fallback fill`,
        ).toBe(true);
        expect(rec.ops.some((op) => op.op === 'fillText' && op.text === '渊蚀兽'), mode.label).toBe(
          true,
        );
        expect(rec.getSaveDepth(), mode.label).toBe(0);
      }
    });

    it('vfx.ts drawBossIntro direct vignette fallback handles null/invalid/throwing createRadialGradient without crashing', () => {
      setGlobalDocument(null);

      const badRadialModes: ReadonlyArray<{
        readonly label: string;
        readonly opts: MockCanvasOptions;
      }> = [
        { label: 'returns null', opts: { createRadialGradientImpl: () => null } },
        { label: 'missing addColorStop', opts: { createRadialGradientImpl: () => ({}) } },
        {
          label: 'createRadialGradient throws',
          opts: {
            createRadialGradientImpl: () => {
              throw new Error('radial failed');
            },
          },
        },
        {
          label: 'grad.addColorStop throws',
          opts: {
            createRadialGradientImpl: () => ({
              addColorStop: () => {
                throw new Error('stop failed');
              },
            }),
          },
        },
      ];

      for (const mode of badRadialModes) {
        const dir = new BattleVfxDirector();
        dir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
        dir.update(0.25);

        const rec = createRecordingMock({
          initialAlpha: 0.55,
          restoreAlpha: false,
          ...mode.opts,
        });
        expect(
          () => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay'),
          mode.label,
        ).not.toThrow();
        expect(
          rec.ops.some((op) => op.op === 'fillRect' && typeof op.fillStyle === 'string'),
          mode.label,
        ).toBe(true);
        expect(rec.getSaveDepth(), mode.label).toBe(0);
        expect(rec.ctx.globalAlpha, mode.label).toBeCloseTo(0.55, 6);
      }
    });

    interface NonDashedWorldScenario {
      readonly name: string;
      readonly minExpectedSaveDepth: number;
      readonly directorOpts?: { readonly reducedMotion?: boolean; readonly reducedStimulus?: boolean };
      readonly setup: (dir: BattleVfxDirector) => void;
    }

    const nonDashedWorldScenarios: readonly NonDashedWorldScenario[] = [
      {
        name: 'drawResistedDeflectMark (L9752)',
        minExpectedSaveDepth: 2,
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_resisted_deflect',
              kind: 'hit',
              sourceId: 'ally_1',
              targetId: 'foe_1',
              value: 6,
              effectiveness: 'disadvantage',
              label: '',
            },
            makeVfxContext({ element: 'water', skillTier: 'light' }),
          );
          dir.update(0.05);
        },
      },
      {
        name: 'drawCalmElementalHitTick (L9789 nested save)',
        minExpectedSaveDepth: 3,
        directorOpts: { reducedMotion: true },
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_calm_tick',
              kind: 'hit',
              sourceId: 'ally_1',
              targetId: 'foe_1',
              value: 12,
              effectiveness: 'neutral',
              label: '',
            },
            makeVfxContext({ element: 'metal', skillTier: 'light' }),
          );
          dir.update(0.05);
        },
      },
      {
        name: 'drawDefeatElementalAccent normal (L10314 nested save)',
        minExpectedSaveDepth: 3,
        setup: (dir) => {
          dir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, {
            element: 'fire',
            isBoss: false,
          });
          dir.update(0.08);
        },
      },
      {
        name: 'drawDefeatElementalAccent reducedStimulus early-return (L10314 nested save)',
        minExpectedSaveDepth: 3,
        directorOpts: { reducedStimulus: true },
        setup: (dir) => {
          dir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, {
            element: 'metal',
            isBoss: false,
          });
          dir.update(0.08);
        },
      },
      {
        name: 'drawShieldAbsorb (L10807)',
        minExpectedSaveDepth: 2,
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_shield_absorb',
              kind: 'hit',
              sourceId: 'ally_1',
              targetId: 'foe_1',
              value: 0,
              effectiveness: 'neutral',
              label: '',
            },
            makeVfxContext({ element: 'water', shieldAbsorbed: 18 }),
          );
          dir.update(0.05);
        },
      },
      {
        name: 'drawShieldPierce (L10884)',
        minExpectedSaveDepth: 2,
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_shield_pierce',
              kind: 'hit',
              sourceId: 'ally_1',
              targetId: 'foe_1',
              value: 20,
              effectiveness: 'neutral',
              label: '',
            },
            makeVfxContext({ element: 'metal', piercesShield: true }),
          );
          dir.update(0.05);
        },
      },
      {
        name: 'drawFrostRing (L10963)',
        minExpectedSaveDepth: 2,
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_frost_ring',
              kind: 'shield_break',
              sourceId: 'ally_1',
              targetId: 'foe_1',
              value: 0,
              effectiveness: 'neutral',
              label: '破盾',
            },
            makeVfxContext({ element: 'water' }),
          );
          dir.update(0.05);
        },
      },
      {
        name: 'drawEmberFlare (L11566)',
        minExpectedSaveDepth: 2,
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_ember_flare',
              kind: 'ember_recoil',
              sourceId: 'ally_1',
              targetId: 'ally_1',
              value: 8,
              effectiveness: 'neutral',
              label: '烬灼',
            },
            makeVfxContext({ element: 'fire' }),
          );
          dir.update(0.06);
        },
      },
      {
        name: 'drawHealRipple (L11650)',
        minExpectedSaveDepth: 2,
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_heal_ripple',
              kind: 'heal',
              sourceId: 'ally_1',
              targetId: 'ally_1',
              value: 24,
              effectiveness: 'neutral',
              label: '+24',
            },
            makeVfxContext({ element: 'wood' }),
          );
          dir.update(0.06);
        },
      },
      {
        name: 'drawBindAttempt (L12085, L12131, L12155 outer + 2 nested saves)',
        minExpectedSaveDepth: 3,
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_bind_attempt',
              kind: 'bind_attempt',
              sourceId: 'ally_1',
              targetId: 'foe_1',
              value: 0,
              effectiveness: 'neutral',
              label: '缔契',
            },
            makeVfxContext({ bindChancePct: 68 }),
          );
          dir.update(0.15);
        },
      },
      {
        name: 'drawBindFailRage (L12451, L12465 outer + nested save)',
        minExpectedSaveDepth: 3,
        setup: (dir) => {
          dir.trigger(
            {
              id: 'ev_bind_fail_rage',
              kind: 'bind_fail_rage',
              sourceId: 'ally_1',
              targetId: 'foe_1',
              value: 0,
              effectiveness: 'neutral',
              label: '挣脱',
            },
            makeVfxContext({ element: 'fire' }),
          );
          dir.update(0.1);
        },
      },
    ];

    it.each(nonDashedWorldScenarios)(
      'unwinds every ctx.save() frame in try/finally on any mid-draw stroke/fill throw: $name',
      (sc) => {
        const dir = new BattleVfxDirector(sc.directorOpts);
        sc.setup(dir);

        const dryRun = createRecordingMock({ initialAlpha: 0.5, restoreAlpha: false });
        dir.draw(dryRun.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        const totalStrokes = dryRun.getStrokeCount();
        const totalFills = dryRun.getFillCount();
        expect(totalStrokes, sc.name).toBeGreaterThan(0);
        expect(dryRun.getMaxSaveDepth(), sc.name).toBeGreaterThanOrEqual(sc.minExpectedSaveDepth);
        expect(dryRun.getSaveDepth(), sc.name).toBe(0);

        for (let s = 1; s <= totalStrokes; s += 1) {
          const rec = createRecordingMock({
            initialAlpha: 0.5,
            restoreAlpha: false,
            restoreDash: false,
            throwOnStrokeCount: s,
          });
          expect(
            () => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world'),
            `${sc.name} stroke#${s}`,
          ).toThrow('stroke failed mid-draw');
          expect(rec.getSaveDepth(), `${sc.name} stroke#${s} leaked saveDepth`).toBe(0);
          expect(rec.getMinSaveDepth(), `${sc.name} stroke#${s} underflowed saveDepth`).toBe(0);
          expect(rec.getLastDash(), `${sc.name} stroke#${s} leaked dash`).toEqual([]);
          expect(rec.ctx.globalAlpha, `${sc.name} stroke#${s} leaked globalAlpha`).toBeCloseTo(
            0.5,
            6,
          );
        }

        for (let f = 1; f <= totalFills; f += 1) {
          const rec = createRecordingMock({
            initialAlpha: 0.5,
            restoreAlpha: false,
            restoreDash: false,
            throwOnFillCount: f,
          });
          expect(
            () => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world'),
            `${sc.name} fill#${f}`,
          ).toThrow('fill failed mid-draw');
          expect(rec.getSaveDepth(), `${sc.name} fill#${f} leaked saveDepth`).toBe(0);
          expect(rec.getMinSaveDepth(), `${sc.name} fill#${f} underflowed saveDepth`).toBe(0);
          expect(rec.ctx.globalAlpha, `${sc.name} fill#${f} leaked globalAlpha`).toBeCloseTo(
            0.5,
            6,
          );
        }
      },
    );

    it('[62ab881f P2-2] BattleVfxDirector.clear(true) detaches bossVignetteCache first, zeroes canvas safely on hostile width/height setters, and still clears active particles', () => {
      for (const throwOnHeight of [false, true] as const) {
        let w = 0;
        let h = 0;
        let throwZeroW = false;
        let throwZeroH = false;
        const offRec = createRecordingMock();
        const hostileCanvas = {
          get width() {
            return w;
          },
          set width(v: number) {
            if (v === 0 && throwZeroW) {
              throw new Error('hostile-vignette-width-zero');
            }
            w = v;
          },
          get height() {
            return h;
          },
          set height(v: number) {
            if (v === 0 && throwZeroH) {
              throw new Error('hostile-vignette-height-zero');
            }
            h = v;
          },
          getContext: (kind: string) => (kind === '2d' ? offRec.ctx : null),
        };
        setGlobalDocument({
          createElement: () => hostileCanvas,
        });

        const dir = new BattleVfxDirector();
        dir.prewarm(1280, 720);
        expect(w).toBe(1280);
        expect(h).toBe(720);

        // Spawn active particles so we prove clear(true) still resets particle pool after hostile cache teardown
        dir.trigger(
          {
            id: `ev_clear_hostile_${String(throwOnHeight)}`,
            kind: 'hit',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            value: 18,
            effectiveness: 'neutral',
            label: '',
          },
          makeVfxContext({ element: 'fire', skillTier: 'heavy' }),
        );
        expect(dir.getActiveParticleCount()).toBeGreaterThan(0);

        throwZeroW = true;
        throwZeroH = throwOnHeight;
        expect(() => dir.clear(true)).not.toThrow();

        if (!throwOnHeight) {
          expect(h, 'height=0 must still run when width=0 throws').toBe(0);
        }
        expect(dir.getActiveParticleCount(), 'particles must still be cleared after hostile cache release').toBe(0);

        // Verify bossVignetteCache was detached: subsequent boss_intro with document=null falls back directly (0 drawImage)
        setGlobalDocument(null);
        dir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
        dir.update(0.25);
        const drawRec = createRecordingMock();
        expect(() => dir.draw(drawRec.ctx, 1280, 720, 'overlay')).not.toThrow();
        expect(drawRec.getDrawImageCalls()).toBe(0);
        expect(drawRec.getRadialGradientCalls()).toBeGreaterThanOrEqual(1);
        expect(drawRec.getSaveDepth()).toBe(0);
      }
    });
  });

  describe('[83b670dd P1-6] vfx.ts drawBossIntro drawImage try/catch fallback and strokeRectSafe guards in drawBossIntro & drawBindSuccess', () => {
    it('falls back cleanly from throwing ctx.drawImage in drawBossIntro to direct radial/solid fill without crashing, double-attenuating globalAlpha, or leaking saveDepth', () => {
      for (const omitRadial of [false, true] as const) {
        const offRec = createRecordingMock();
        setGlobalDocument({
          createElement: () => ({
            width: 0,
            height: 0,
            getContext: () => offRec.ctx,
          }),
        });

        const dir = new BattleVfxDirector();
        dir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
        // age = 120ms (< 350ms vignette ramp, so vignetteAlpha / 0.72 < 1 to detect double-attenuation)
        dir.update(0.12);

        const rec = createRecordingMock({
          initialAlpha: 0.6,
          restoreAlpha: false,
          throwOnDrawImage: true,
          omitCreateRadialGradient: omitRadial,
        });

        expect(
          () => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay'),
          `throwing drawImage (omitRadial=${String(omitRadial)})`,
        ).not.toThrow();
        expect(rec.getDrawImageCalls(), `attempted cached drawImage first`).toBe(1);
        expect(rec.getSaveDepth(), `balanced ctx.save()`).toBe(0);
        expect(rec.getMinSaveDepth(), `no save underflow`).toBe(0);
        expect(rec.ctx.globalAlpha, `globalAlpha restored`).toBeCloseTo(0.6, 6);

        const vignetteFills = rec.ops.filter(
          (op) => op.op === 'fillRect' && op.rectW === VIEWPORT.width && op.rectH === VIEWPORT.height,
        );
        expect(vignetteFills, `fallback fillRect executed`).toHaveLength(1);
        expect(
          vignetteFills[0]!.alpha,
          `fallback fillRect must restore vignetteBaseAlpha (0.6) instead of double-attenuating`,
        ).toBeCloseTo(0.6, 6);
        if (!omitRadial) {
          expect(rec.getRadialGradientCalls(), `direct radial gradient fallback used`).toBeGreaterThanOrEqual(1);
        } else {
          expect(typeof vignetteFills[0]!.fillStyle, `solid fillStyle fallback when createRadialGradient missing`).toBe(
            'string',
          );
        }
      }
    });

    it('guards ctx.strokeRect in drawBossIntro and drawBindSuccess (normal + reducedMotion) on minimal Canvas2D mocks omitting strokeRect', () => {
      // 1) drawBossIntro badge frame (age=500ms renders band + badge border)
      setGlobalDocument(null);
      const bossDir = new BattleVfxDirector();
      bossDir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
      bossDir.update(0.5);

      const bossFull = createRecordingMock({ initialAlpha: 0.75, restoreAlpha: false });
      bossDir.draw(bossFull.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      const bossFullStrokeRects = bossFull.ops.filter((op) => op.op === 'strokeRect').length;
      expect(bossFullStrokeRects, 'drawBossIntro uses native strokeRect when available').toBe(1);

      const bossMinimal = createRecordingMock({
        initialAlpha: 0.75,
        restoreAlpha: false,
        omitStrokeRect: true,
      });
      expect(() => bossDir.draw(bossMinimal.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).not.toThrow();
      expect(bossMinimal.getStrokeCount(), 'drawBossIntro falls back to path stroke when strokeRect omitted').toBe(
        bossFull.getStrokeCount() + bossFullStrokeRects,
      );
      expect(bossMinimal.getSaveDepth()).toBe(0);
      expect(bossMinimal.getMinSaveDepth()).toBe(0);
      expect(bossMinimal.ctx.globalAlpha).toBeCloseTo(0.75, 6);

      // 2) drawBindSuccess seal frames (normal mode has 2 strokeRects; reducedMotion has 3 strokeRects)
      for (const reducedMotion of [false, true] as const) {
        const bindDir = new BattleVfxDirector({ reducedMotion });
        bindDir.trigger(
          {
            id: `ev_bind_success_stroke_rect_${String(reducedMotion)}`,
            kind: 'bind_success',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            value: 0,
            effectiveness: 'neutral',
            label: '缔契成功',
          },
          makeVfxContext({ element: 'wood' }),
        );
        bindDir.update(0.18);

        const bindFull = createRecordingMock({ initialAlpha: 0.7, restoreAlpha: false, restoreDash: false });
        bindDir.draw(bindFull.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        const fullStrokeRects = bindFull.ops.filter((op) => op.op === 'strokeRect').length;
        expect(
          fullStrokeRects,
          `drawBindSuccess(reducedMotion=${String(reducedMotion)}) native strokeRect count`,
        ).toBe(reducedMotion ? 3 : 2);

        const bindMin = createRecordingMock({
          initialAlpha: 0.7,
          restoreAlpha: false,
          restoreDash: false,
          omitStrokeRect: true,
        });
        expect(
          () => bindDir.draw(bindMin.ctx, VIEWPORT.width, VIEWPORT.height, 'world'),
          `drawBindSuccess(reducedMotion=${String(reducedMotion)}) without strokeRect`,
        ).not.toThrow();
        expect(
          bindMin.getStrokeCount(),
          `drawBindSuccess(reducedMotion=${String(reducedMotion)}) stroke fallback replaces all strokeRects`,
        ).toBe(bindFull.getStrokeCount() + fullStrokeRects);
        expect(bindMin.getSaveDepth()).toBe(0);
        expect(bindMin.getMinSaveDepth()).toBe(0);
        expect(bindMin.getLastDash()).toEqual([]);
        expect(bindMin.ctx.globalAlpha).toBeCloseTo(0.7, 6);
      }
    });
  });

  describe('[e72b-P2-7] vfx.ts drawBossIntro & drawCallout do not poison cachedBadgeWidth / cachedTextWidth on transient measureText failure', () => {
    const transientFaults: ReadonlyArray<{
      readonly label: string;
      readonly fail: () => unknown;
    }> = [
      {
        label: 'throws Error',
        fail: () => {
          throw new Error('transient measureText failure');
        },
      },
      { label: 'returns null', fail: () => null },
      { label: 'returns zero width', fail: () => ({ width: 0 }) },
      { label: 'returns negative width', fail: () => ({ width: -90 }) },
      { label: 'returns NaN width', fail: () => ({ width: Number.NaN }) },
    ];

    it('recovers drawBossIntro cachedBadgeWidth after frame-1 measureText failure and caches genuine width on frame 2+', () => {
      setGlobalDocument(null);

      for (const fault of transientFaults) {
        let shouldFail = true;
        const recoveredBadgeTextW = 132;
        const dir = new BattleVfxDirector();
        dir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
        dir.update(0.5);

        const rec = createRecordingMock({
          initialAlpha: 0.8,
          restoreAlpha: false,
          measureTextImpl: () => (shouldFail ? fault.fail() : { width: recoveredBadgeTextW }),
        });

        // Frame 1: transient measureText fault -> uses deterministic fallback (badgeW = max(82, round(56 + 22)) = 82)
        expect(
          () => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay'),
          `bossIntro frame 1 (${fault.label})`,
        ).not.toThrow();
        expect(rec.getMeasureTextCalls(), `bossIntro frame 1 (${fault.label})`).toBe(1);
        const frame1Badges = rec.ops.filter(
          (op) => op.op === 'fillRect' && op.rectH === 24 && op.fillStyle === PALETTE.dangerCoral,
        );
        expect(frame1Badges, `bossIntro frame 1 badge (${fault.label})`).toHaveLength(1);
        expect(frame1Badges[0]!.rectW, `bossIntro frame 1 fallback badgeW (${fault.label})`).toBe(82);

        // Frame 2: measureText recovers -> MUST re-measure and expand badgeW to round(132 + 22) = 154
        shouldFail = false;
        rec.ops.length = 0;
        dir.update(0.016);
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(
          rec.getMeasureTextCalls(),
          `bossIntro frame 2 must re-measure after transient fault (${fault.label})`,
        ).toBe(2);
        const frame2Badges = rec.ops.filter(
          (op) => op.op === 'fillRect' && op.rectH === 24 && op.fillStyle === PALETTE.dangerCoral,
        );
        expect(frame2Badges, `bossIntro frame 2 badge (${fault.label})`).toHaveLength(1);
        expect(frame2Badges[0]!.rectW, `bossIntro frame 2 recovered badgeW (${fault.label})`).toBe(
          Math.round(recoveredBadgeTextW + 22),
        );

        // Frame 3: steady-state cache hit -> zero additional measureText calls, badgeW stays 154
        rec.ops.length = 0;
        dir.update(0.016);
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(
          rec.getMeasureTextCalls(),
          `bossIntro frame 3 hits cached genuine badge width (${fault.label})`,
        ).toBe(2);
        const frame3Badges = rec.ops.filter(
          (op) => op.op === 'fillRect' && op.rectH === 24 && op.fillStyle === PALETTE.dangerCoral,
        );
        expect(frame3Badges[0]!.rectW, `bossIntro frame 3 cached badgeW (${fault.label})`).toBe(
          Math.round(recoveredBadgeTextW + 22),
        );
      }
    });

    it('recovers drawCallout cachedTextWidth on both banner and pill callouts after frame-1 measureText failure and caches genuine width on frame 2+', () => {
      for (const fault of transientFaults) {
        // 1) Banner callout (via triggerLevelUp; pass empty statsNote for single clean banner or track exact callout count)
        let shouldFail = true;
        const recoveredBannerTextW = 224;
        const bannerDir = new BattleVfxDirector();
        bannerDir.triggerLevelUp(4, BATTLE_STAGE_SLOTS.allyFront, '');
        bannerDir.update(0.15);

        const bannerRec = createRecordingMock({
          initialAlpha: 0.75,
          restoreAlpha: false,
          measureTextImpl: () => (shouldFail ? fault.fail() : { width: recoveredBannerTextW }),
        });

        bannerDir.draw(bannerRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        const frame1BannerCalls = bannerRec.getMeasureTextCalls();
        expect(frame1BannerCalls, `banner frame 1 (${fault.label})`).toBeGreaterThanOrEqual(1);
        const frame1Rects = bannerRec.ops.filter(
          (op) => op.op === 'fillRect' && op.rectW !== undefined && op.rectH !== undefined && op.rectH > 2,
        );
        expect(frame1Rects.length, `banner frame 1 rect (${fault.label})`).toBeGreaterThanOrEqual(1);
        expect(frame1Rects[0]!.rectW, `banner frame 1 fallback width (${fault.label})`).not.toBe(
          recoveredBannerTextW + 36,
        );

        shouldFail = false;
        bannerRec.ops.length = 0;
        bannerDir.update(0.016);
        bannerDir.draw(bannerRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(
          bannerRec.getMeasureTextCalls(),
          `banner frame 2 must re-measure after transient fault (${fault.label})`,
        ).toBe(frame1BannerCalls * 2);
        const frame2Rects = bannerRec.ops.filter(
          (op) => op.op === 'fillRect' && op.rectW !== undefined && op.rectH !== undefined && op.rectH > 2,
        );
        expect(frame2Rects[0]!.rectW, `banner frame 2 recovered boxW (${fault.label})`).toBe(
          recoveredBannerTextW + 36,
        );

        bannerRec.ops.length = 0;
        bannerDir.update(0.016);
        bannerDir.draw(bannerRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(
          bannerRec.getMeasureTextCalls(),
          `banner frame 3 hits cached genuine width (${fault.label})`,
        ).toBe(frame1BannerCalls * 2);
        const frame3Rects = bannerRec.ops.filter(
          (op) => op.op === 'fillRect' && op.rectW !== undefined && op.rectH !== undefined && op.rectH > 2,
        );
        expect(frame3Rects[0]!.rectW, `banner frame 3 cached boxW (${fault.label})`).toBe(
          recoveredBannerTextW + 36,
        );

        // 2) Standard damage pill callout
        let pillFail = true;
        const pillDir = new BattleVfxDirector();
        pillDir.trigger(
          {
            id: `ev_callout_recover_${fault.label}`,
            kind: 'hit',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            value: 38,
            effectiveness: 'neutral',
            label: '',
          },
          makeVfxContext({ element: 'fire', skillTier: 'light' }),
        );
        pillDir.update(0.08);

        const pillRec = createRecordingMock({
          measureTextImpl: () => (pillFail ? fault.fail() : { width: 148 }),
        });
        pillDir.draw(pillRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(pillRec.getMeasureTextCalls(), `pill frame 1 (${fault.label})`).toBe(1);

        pillFail = false;
        pillDir.update(0.016);
        pillDir.draw(pillRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(
          pillRec.getMeasureTextCalls(),
          `pill frame 2 must re-measure after transient fault (${fault.label})`,
        ).toBe(2);

        pillDir.update(0.016);
        pillDir.draw(pillRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(
          pillRec.getMeasureTextCalls(),
          `pill frame 3 hits cached genuine width (${fault.label})`,
        ).toBe(2);
      }
    });
  });

  describe('Deep Audit 5f42aed7 Fixes — vfx.ts & statusAura.ts (P1-1, P1-2, P1-3)', () => {
    describe('[5f42-P1-1] vfx.ts read-only ctx.font safety without poisoning badge/callout width caches', () => {
      it('does not crash on read-only ctx.font in drawBossIntro, skips stale-font measureText, and recovers exact badge width once writable', () => {
        setGlobalDocument(null);
        const dir = new BattleVfxDirector();
        dir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
        dir.update(0.5);

        const rec = createRecordingMock({
          initialAlpha: 0.72,
          restoreAlpha: false,
          initialFont: '600 10px sans-serif',
          readOnlyFont: true,
          measureTextImpl: (text, activeFont) => ({
            width: text.length * (activeFont.includes('14px') ? 32 : 10),
          }),
        });

        // Frame 1: read-only 10px font -> must not throw, must skip measureText, must draw badge & title with fallback width (82)
        expect(() => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).not.toThrow();
        expect(rec.getMeasureTextCalls(), 'read-only font skips stale-font measureText').toBe(0);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getMinSaveDepth()).toBe(0);
        expect(rec.ctx.globalAlpha).toBeCloseTo(0.72, 6);
        expect(rec.ops.some((op) => op.op === 'fillText' && op.text === '镇庭首领')).toBe(true);
        expect(rec.ops.some((op) => op.op === 'fillText' && op.text === '渊蚀守坛 · 渊蚀兽')).toBe(true);
        const frame1Badges = rec.ops.filter(
          (op) => op.op === 'fillRect' && op.rectH === 24 && op.fillStyle === PALETTE.dangerCoral,
        );
        expect(frame1Badges).toHaveLength(1);
        expect(frame1Badges[0]!.rectW).toBe(82);

        // Frame 2: ctx.font becomes writable -> must measure exact 14px badge width (4 * 32 = 128 -> badgeW = 150)
        rec.setReadOnlyFont(false);
        rec.ops.length = 0;
        dir.update(0.016);
        expect(() => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).not.toThrow();
        expect(rec.getMeasureTextCalls(), 'frame 2 measures badge once font is writable').toBe(1);
        const frame2Badges = rec.ops.filter(
          (op) => op.op === 'fillRect' && op.rectH === 24 && op.fillStyle === PALETTE.dangerCoral,
        );
        expect(frame2Badges).toHaveLength(1);
        expect(frame2Badges[0]!.rectW).toBe(4 * 32 + 22);

        // Frame 3: steady-state cache hit
        rec.ops.length = 0;
        dir.update(0.016);
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(rec.getMeasureTextCalls()).toBe(1);
      });

      it('does not crash on read-only ctx.font in drawCallout (banner & pill), skips stale-font measureText, and recovers once writable', () => {
        // 1) Banner callout
        const bannerDir = new BattleVfxDirector();
        bannerDir.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront, '');
        bannerDir.update(0.15);

        let lastMeasuredBannerText = '';
        const bannerRec = createRecordingMock({
          initialAlpha: 0.68,
          restoreAlpha: false,
          initialFont: '600 10px sans-serif',
          readOnlyFont: true,
          measureTextImpl: (text, activeFont) => {
            lastMeasuredBannerText = text;
            return { width: text.length * (activeFont.includes('10px') ? 8 : 28) };
          },
        });

        expect(() => bannerDir.draw(bannerRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).not.toThrow();
        expect(bannerRec.getMeasureTextCalls(), 'read-only banner font skips stale measureText').toBe(0);
        expect(bannerRec.getSaveDepth()).toBe(0);
        expect(bannerRec.ctx.globalAlpha).toBeCloseTo(0.68, 6);
        const f1Rects = bannerRec.ops.filter(
          (op) => op.op === 'fillRect' && op.rectW !== undefined && op.rectH !== undefined && op.rectH > 2,
        );
        expect(f1Rects.length).toBeGreaterThanOrEqual(1);

        bannerRec.setReadOnlyFont(false);
        bannerRec.ops.length = 0;
        bannerDir.update(0.016);
        expect(() => bannerDir.draw(bannerRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).not.toThrow();
        expect(bannerRec.getMeasureTextCalls()).toBe(1);
        const f2Rects = bannerRec.ops.filter(
          (op) => op.op === 'fillRect' && op.rectW !== undefined && op.rectH !== undefined && op.rectH > 2,
        );
        expect(f2Rects[0]!.rectW).toBe(lastMeasuredBannerText.length * 28 + 36);

        // Frame 3: cache hit
        bannerDir.update(0.016);
        bannerDir.draw(bannerRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(bannerRec.getMeasureTextCalls()).toBe(1);

        // 2) Standard pill callout
        const pillDir = new BattleVfxDirector();
        pillDir.trigger(
          {
            id: 'ev_callout_readonly_font',
            kind: 'hit',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            value: 46,
            effectiveness: 'advantage',
            label: '',
          },
          makeVfxContext({ element: 'fire', skillTier: 'heavy' }),
        );
        pillDir.update(0.08);

        const pillRec = createRecordingMock({
          initialAlpha: 0.74,
          restoreAlpha: false,
          initialFont: '600 10px sans-serif',
          readOnlyFont: true,
          measureTextImpl: (text, activeFont) => ({
            width: text.length * (activeFont.includes('10px') ? 8 : 26),
          }),
        });

        expect(() => pillDir.draw(pillRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).not.toThrow();
        expect(pillRec.getMeasureTextCalls(), 'read-only pill font skips stale measureText').toBe(0);
        expect(pillRec.getSaveDepth()).toBe(0);
        expect(pillRec.ctx.globalAlpha).toBeCloseTo(0.74, 6);

        pillRec.setReadOnlyFont(false);
        pillDir.update(0.016);
        pillDir.draw(pillRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(pillRec.getMeasureTextCalls()).toBe(1);

        pillDir.update(0.016);
        pillDir.draw(pillRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(pillRec.getMeasureTextCalls()).toBe(1);
      });
    });

    describe('[5f42-P1-2] vfx.ts ensureBossVignetteCache 5-failure circuit breaker', () => {
      it('latches after 5 consecutive offscreen failures with zero further allocations until clear(true), while preserving direct vignette fallback', () => {
        const failureModes: ReadonlyArray<{
          readonly label: string;
          readonly makeDoc: (onAttempt: () => void, shouldFail: () => boolean, healthyOff: CanvasRenderingContext2D) => unknown;
        }> = [
          {
            label: 'createElement throws',
            makeDoc: (onAttempt, shouldFail, healthyOff) => ({
              createElement: () => {
                onAttempt();
                if (shouldFail()) {
                  throw new Error('offscreen allocation failed');
                }
                return { width: 0, height: 0, getContext: () => healthyOff };
              },
            }),
          },
          {
            label: 'getContext returns null',
            makeDoc: (onAttempt, shouldFail, healthyOff) => ({
              createElement: () => {
                onAttempt();
                return {
                  width: 0,
                  height: 0,
                  getContext: () => (shouldFail() ? null : healthyOff),
                };
              },
            }),
          },
          {
            label: 'canvas width setter throws',
            makeDoc: (onAttempt, shouldFail, healthyOff) => ({
              createElement: () => {
                onAttempt();
                let w = 0;
                let h = 0;
                return {
                  get width() {
                    return w;
                  },
                  set width(v: number) {
                    if (shouldFail() && v > 0) {
                      throw new Error('canvas resize blocked');
                    }
                    w = v;
                  },
                  get height() {
                    return h;
                  },
                  set height(v: number) {
                    h = v;
                  },
                  getContext: () => healthyOff,
                };
              },
            }),
          },
        ];

        for (const mode of failureModes) {
          let createElementCalls = 0;
          let failing = true;
          const healthyOff = createRecordingMock();
          setGlobalDocument(
            mode.makeDoc(
              () => {
                createElementCalls += 1;
              },
              () => failing,
              healthyOff.ctx,
            ),
          );

          const dir = new BattleVfxDirector();
          dir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
          dir.update(0.25);

          // 5 consecutive failed attempts latch the breaker
          for (let i = 0; i < 5; i += 1) {
            const rec = createRecordingMock();
            expect(() => dir.draw(rec.ctx, 1280, 720, 'overlay'), `${mode.label} attempt ${i + 1}`).not.toThrow();
            expect(rec.getDrawImageCalls(), `${mode.label} attempt ${i + 1}`).toBe(0);
            expect(rec.ops.some((op) => op.op === 'fillRect'), `${mode.label} attempt ${i + 1}`).toBe(true);
            expect(rec.getSaveDepth(), `${mode.label} attempt ${i + 1}`).toBe(0);
          }
          expect(createElementCalls, `${mode.label}: exactly 5 attempts before latch`).toBe(5);

          // Subsequent 10 frames MUST short-circuit with 0 additional createElement allocations
          for (let i = 0; i < 10; i += 1) {
            const rec = createRecordingMock();
            expect(() => dir.draw(rec.ctx, 1280, 720, 'overlay'), `${mode.label} latched frame ${i + 1}`).not.toThrow();
            expect(rec.getDrawImageCalls(), `${mode.label} latched frame ${i + 1}`).toBe(0);
            expect(rec.ops.some((op) => op.op === 'fillRect'), `${mode.label} latched frame ${i + 1}`).toBe(true);
            expect(rec.getSaveDepth(), `${mode.label} latched frame ${i + 1}`).toBe(0);
          }
          expect(createElementCalls, `${mode.label}: 0 allocations after 5-failure latch`).toBe(5);

          // clear(false) MUST NOT reset the latch
          dir.clear(false);
          dir.prewarm(1280, 720);
          expect(createElementCalls, `${mode.label}: clear(false) preserves latch`).toBe(5);

          // clear(true) resets the latch so recovered factory succeeds
          failing = false;
          dir.clear(true);
          dir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
          dir.update(0.25);
          const recovered = createRecordingMock();
          dir.draw(recovered.ctx, 1280, 720, 'overlay');
          expect(createElementCalls, `${mode.label}: clear(true) resets latch and retries once`).toBe(6);
          expect(recovered.getDrawImageCalls(), `${mode.label}: recovered cache blits via drawImage`).toBe(1);
        }
      });

      it('recovers from 1-4 transient failures without clear(true) and resets latch immediately on document.createElement factory swap', () => {
        // 1) 4 consecutive transient failures then 5th attempt succeeds on the same factory
        let callsA = 0;
        let failCount = 4;
        const healthyOff = createRecordingMock();
        setGlobalDocument({
          createElement: () => {
            callsA += 1;
            if (failCount > 0) {
              failCount -= 1;
              return { width: 0, height: 0, getContext: () => null };
            }
            return { width: 0, height: 0, getContext: () => healthyOff.ctx };
          },
        });

        const dir = new BattleVfxDirector();
        dir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
        dir.update(0.25);

        for (let i = 0; i < 4; i += 1) {
          const rec = createRecordingMock();
          dir.draw(rec.ctx, 1280, 720, 'overlay');
          expect(rec.getDrawImageCalls()).toBe(0);
        }
        expect(callsA).toBe(4);

        const frame5 = createRecordingMock();
        dir.draw(frame5.ctx, 1280, 720, 'overlay');
        expect(callsA, '5th attempt retries after 4 transient failures without clear(true)').toBe(5);
        expect(frame5.getDrawImageCalls(), '5th attempt bakes and blits cached vignette').toBe(1);

        // 2) Latch on broken factory B, then swap to healthy factory C -> immediately retries and succeeds
        let callsB = 0;
        setGlobalDocument({
          createElement: () => {
            callsB += 1;
            return { width: 0, height: 0, getContext: () => null };
          },
        });
        const dir2 = new BattleVfxDirector();
        dir2.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
        dir2.update(0.25);
        for (let i = 0; i < 7; i += 1) {
          dir2.draw(createRecordingMock().ctx, 1280, 720, 'overlay');
        }
        expect(callsB, 'factory B latched after 5 failures').toBe(5);

        let callsC = 0;
        setGlobalDocument({
          createElement: () => {
            callsC += 1;
            return { width: 0, height: 0, getContext: () => healthyOff.ctx };
          },
        });
        const afterSwap = createRecordingMock();
        dir2.draw(afterSwap.ctx, 1280, 720, 'overlay');
        expect(callsC, 'factory swap resets latch immediately without clear(true)').toBe(1);
        expect(afterSwap.getDrawImageCalls()).toBe(1);
      });
    });

    describe('[5f42-P1-3] statusAura.ts & vfx.ts public render entry-point primitive and partial-context guards', () => {
      it('drawUnitStatusAuras safely no-ops on primitive contexts, partial stubs lacking Canvas2D path ops, or primitive input with 0 save/restore calls', () => {
        let saveCalls = 0;
        let restoreCalls = 0;
        const saveRestoreOnly = {
          save: () => {
            saveCalls += 1;
          },
          restore: () => {
            restoreCalls += 1;
          },
        };
        const missingArc = {
          save: () => {
            saveCalls += 1;
          },
          restore: () => {
            restoreCalls += 1;
          },
          beginPath: () => {},
          moveTo: () => {},
          lineTo: () => {},
          closePath: () => {},
          stroke: () => {},
          fill: () => {},
        };

        const badContexts: readonly unknown[] = [
          null,
          undefined,
          'bad',
          42,
          true,
          {},
          saveRestoreOnly,
          missingArc,
        ];
        const validInput = makeAllStatusesInput();
        for (const badCtx of badContexts) {
          expect(
            () => drawUnitStatusAuras(badCtx as unknown as CanvasRenderingContext2D, validInput),
            `drawUnitStatusAuras(${String(badCtx)})`,
          ).not.toThrow();
        }
        expect(saveCalls, 'invalid partial ctx must not trigger ctx.save()').toBe(0);
        expect(restoreCalls, 'invalid partial ctx must not trigger ctx.restore()').toBe(0);

        const validRec = createRecordingMock();
        expect(() =>
          drawUnitStatusAuras(validRec.ctx, 'bad' as unknown as UnitStatusAuraInput),
        ).not.toThrow();
        expect(validRec.getSaveCalls()).toBe(0);
        expect(validRec.getRestoreCalls()).toBe(0);
      });

      it('BattleVfxDirector.draw safely no-ops on primitive contexts and partial stubs lacking required Canvas2D methods with 0 save/restore calls', () => {
        const dir = new BattleVfxDirector();
        dir.trigger(
          {
            id: 'ev_vfx_guard_hit',
            kind: 'hit',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            value: 28,
            effectiveness: 'advantage',
            label: '',
          },
          makeVfxContext({ element: 'fire', skillTier: 'heavy' }),
        );
        dir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
        dir.update(0.45);

        let saveCalls = 0;
        let restoreCalls = 0;
        const saveRestoreOnly = {
          save: () => {
            saveCalls += 1;
          },
          restore: () => {
            restoreCalls += 1;
          },
        };
        const missingTransform = {
          save: () => {
            saveCalls += 1;
          },
          restore: () => {
            restoreCalls += 1;
          },
          beginPath: () => {},
          moveTo: () => {},
          lineTo: () => {},
          closePath: () => {},
          stroke: () => {},
          fill: () => {},
          arc: () => {},
        };
        const missingPathOps = {
          save: () => {
            saveCalls += 1;
          },
          restore: () => {
            restoreCalls += 1;
          },
          translate: () => {},
          scale: () => {},
          rotate: () => {},
        };

        const badContexts: readonly unknown[] = [
          null,
          undefined,
          'bad',
          42,
          true,
          {},
          saveRestoreOnly,
          missingTransform,
          missingPathOps,
        ];
        for (const layer of ['all', 'world', 'overlay'] as const) {
          for (const badCtx of badContexts) {
            expect(
              () => dir.draw(badCtx as unknown as CanvasRenderingContext2D, VIEWPORT.width, VIEWPORT.height, layer),
              `BattleVfxDirector.draw(${String(badCtx)}, layer=${layer})`,
            ).not.toThrow();
          }
        }
        expect(saveCalls, 'invalid partial ctx must not trigger ctx.save()').toBe(0);
        expect(restoreCalls, 'invalid partial ctx must not trigger ctx.restore()').toBe(0);
      });
    });

    describe('[A9B-2.3][P1] vfx.ts hasVfxCanvasContext single-missing-primitive guards (arc / fillRect)', () => {
      it('safely no-ops with 0 save() calls when ctx omits arc on world/all hit and arc-dependent stage effects', () => {
        const dir = new BattleVfxDirector();
        dir.trigger(
          {
            id: 'ev_a9b_missing_arc_hit',
            kind: 'hit',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            value: 32,
            effectiveness: 'advantage',
            label: '',
          },
          makeVfxContext({ element: 'fire', skillTier: 'heavy' }),
        );
        dir.trigger(
          {
            id: 'ev_a9b_missing_arc_corrode',
            kind: 'corrode_tick',
            sourceId: 'foe_1',
            targetId: 'foe_1',
            value: 10,
            effectiveness: 'neutral',
            label: '蚀',
          },
          makeVfxContext({ element: 'water' }),
        );
        dir.trigger(
          {
            id: 'ev_a9b_missing_arc_echo',
            kind: 'echo_discharge',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            value: 16,
            effectiveness: 'neutral',
            label: '余响',
          },
          makeVfxContext({ element: 'water' }),
        );
        dir.trigger(
          {
            id: 'ev_a9b_missing_arc_bind',
            kind: 'bind_attempt',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            value: 0,
            effectiveness: 'neutral',
            label: '缔契',
          },
          makeVfxContext({ element: 'earth' }),
        );
        dir.update(0.05);

        let saveCalls = 0;
        let restoreCalls = 0;
        const missingArc = {
          save: () => {
            saveCalls += 1;
          },
          restore: () => {
            restoreCalls += 1;
          },
          translate: () => {},
          scale: () => {},
          rotate: () => {},
          stroke: () => {},
          fill: () => {},
          beginPath: () => {},
          moveTo: () => {},
          lineTo: () => {},
          closePath: () => {},
          fillRect: () => {},
          ellipse: () => {},
        };

        for (const layer of ['world', 'all'] as const) {
          expect(
            () => dir.draw(missingArc as unknown as CanvasRenderingContext2D, VIEWPORT.width, VIEWPORT.height, layer),
            `missingArc on layer=${layer}`,
          ).not.toThrow();
        }
        expect(saveCalls, 'missingArc on world/all must not call ctx.save()').toBe(0);
        expect(restoreCalls, 'missingArc on world/all must not call ctx.restore()').toBe(0);

        // Even when defeat_ring is active, omitting BOTH arc and ellipse must still no-op with 0 save() calls
        const defeatDir = new BattleVfxDirector({ maxParticles: 0 });
        defeatDir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'water' });
        defeatDir.update(0.08);
        const missingArcAndEllipse = {
          save: () => {
            saveCalls += 1;
          },
          restore: () => {
            restoreCalls += 1;
          },
          translate: () => {},
          scale: () => {},
          rotate: () => {},
          stroke: () => {},
          fill: () => {},
          beginPath: () => {},
          moveTo: () => {},
          lineTo: () => {},
          closePath: () => {},
          fillRect: () => {},
        };
        expect(() =>
          defeatDir.draw(missingArcAndEllipse as unknown as CanvasRenderingContext2D, VIEWPORT.width, VIEWPORT.height, 'world'),
        ).not.toThrow();
        expect(saveCalls, 'missingArc without ellipse on defeat_ring must not call ctx.save()').toBe(0);
        expect(restoreCalls, 'missingArc without ellipse on defeat_ring must not call ctx.restore()').toBe(0);
      });

      it('safely no-ops with 0 save() calls when ctx omits fillRect on overlay/all boss_intro and banner callout, and does not crash bind_success on world', () => {
        const bossDir = new BattleVfxDirector();
        bossDir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
        bossDir.update(0.45);

        const bannerDir = new BattleVfxDirector();
        bannerDir.triggerLevelUp(5, BATTLE_STAGE_SLOTS.allyFront, '');
        bannerDir.update(0.15);

        let saveCalls = 0;
        let restoreCalls = 0;
        const missingFillRect = {
          save: () => {
            saveCalls += 1;
          },
          restore: () => {
            restoreCalls += 1;
          },
          translate: () => {},
          scale: () => {},
          rotate: () => {},
          stroke: () => {},
          fill: () => {},
          beginPath: () => {},
          moveTo: () => {},
          lineTo: () => {},
          closePath: () => {},
          arc: () => {},
        };

        for (const layer of ['overlay', 'all'] as const) {
          expect(
            () => bossDir.draw(missingFillRect as unknown as CanvasRenderingContext2D, VIEWPORT.width, VIEWPORT.height, layer),
            `missingFillRect boss_intro on layer=${layer}`,
          ).not.toThrow();
          expect(
            () => bannerDir.draw(missingFillRect as unknown as CanvasRenderingContext2D, VIEWPORT.width, VIEWPORT.height, layer),
            `missingFillRect banner callout on layer=${layer}`,
          ).not.toThrow();
        }
        expect(saveCalls, 'missingFillRect on overlay/all must not call ctx.save()').toBe(0);
        expect(restoreCalls, 'missingFillRect on overlay/all must not call ctx.restore()').toBe(0);

        // World-only draw with path+arc ops and no fillRect must also render bind_success cleanly via fillRectSafe
        const bindDir = new BattleVfxDirector();
        bindDir.trigger(
          {
            id: 'ev_a9b_bind_no_fillrect',
            kind: 'bind_success',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            value: 0,
            effectiveness: 'neutral',
            label: '缔契成功',
          },
          makeVfxContext({ element: 'earth' }),
        );
        bindDir.update(0.15);
        const worldRec = createRecordingMock({ omitFillRect: true });
        expect(() => bindDir.draw(worldRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world')).not.toThrow();
        expect(worldRec.getSaveDepth()).toBe(0);
        expect(worldRec.getFillCount()).toBeGreaterThan(0);
      });
    });

    describe('[F6D-3][P1] vfx.ts arc-free defeat_ring + ash particles + overlay on world/all layers', () => {
      it('renders water defeat_ring, >= 10 defeat ash particles, and overlay callout/boss_intro on layer = all when ctx omits only arc', () => {
        const dir = new BattleVfxDirector();
        dir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'water' });
        dir.trigger(
          {
            id: 'ev_f6d3_all_callout',
            kind: 'miss',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            value: 0,
            effectiveness: 'neutral',
            label: '闪避',
          },
          makeVfxContext(),
        );
        dir.update(0.08);

        const allRec = createRecordingMock({ omitArc: true });
        expect(() => dir.draw(allRec.ctx, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
        expect(allRec.getEllipseCalls(), 'water defeat_ring ellipses drawn on layer=all').toBeGreaterThanOrEqual(2);
        expect(allRec.getStrokeCount(), 'water defeat_ring + ash strokes drawn on layer=all').toBeGreaterThan(0);
        expect(allRec.getFillCount(), '>= 10 defeat ash particles + callout pill drawn on layer=all').toBeGreaterThanOrEqual(11);
        expect(
          allRec.ops.some((op) => op.op === 'fillText' && op.text === '闪避'),
          'overlay callout rendered on arc-free layer=all',
        ).toBe(true);
        expect(allRec.getSaveDepth()).toBe(0);
        expect(allRec.getMinSaveDepth()).toBe(0);

        // Coexisting arc-dependent hit stage effects + boss_intro + water defeat_ring on layer = 'all'
        const comboDir = new BattleVfxDirector();
        comboDir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
        comboDir.update(0.32);
        comboDir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'water' });
        comboDir.trigger(
          {
            id: 'ev_f6d3_combo_hit',
            kind: 'hit',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            value: 42,
            effectiveness: 'advantage',
            label: '',
          },
          makeVfxContext({ element: 'water', skillTier: 'heavy' }),
        );
        comboDir.update(0.08);

        const comboRec = createRecordingMock({ omitArc: true });
        expect(() => comboDir.draw(comboRec.ctx, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
        expect(comboRec.getEllipseCalls()).toBeGreaterThanOrEqual(2);
        expect(comboRec.getFillCount()).toBeGreaterThanOrEqual(10);
        expect(comboRec.ops.some((op) => op.op === 'fillText' && op.text === '镇庭首领')).toBe(true);
        expect(comboRec.ops.some((op) => op.op === 'fillText' && (op.text?.includes('42') ?? false))).toBe(true);
        expect(comboRec.getSaveDepth()).toBe(0);
        expect(comboRec.getMinSaveDepth()).toBe(0);
      });

      it('renders both water defeat_ring and >= 10 defeat ash particles on layer = world when ctx omits only arc', () => {
        const dir = new BattleVfxDirector();
        dir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'water' });
        dir.trigger(
          {
            id: 'ev_f6d3_world_callout',
            kind: 'miss',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            value: 0,
            effectiveness: 'neutral',
            label: '闪避',
          },
          makeVfxContext(),
        );
        dir.update(0.08);

        const worldRec = createRecordingMock({ omitArc: true });
        expect(() => dir.draw(worldRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world')).not.toThrow();
        expect(worldRec.getEllipseCalls(), 'water defeat_ring ellipses drawn on layer=world').toBeGreaterThanOrEqual(2);
        expect(worldRec.getStrokeCount(), 'water defeat_ring strokes drawn on layer=world').toBeGreaterThan(0);
        expect(worldRec.getFillCount(), '>= 10 defeat ash particles drawn on arc-free layer=world').toBeGreaterThanOrEqual(10);
        expect(
          worldRec.ops.some((op) => op.op === 'fillText'),
          'world-only draw does not emit overlay callouts',
        ).toBe(false);
        expect(worldRec.getSaveDepth()).toBe(0);
        expect(worldRec.getMinSaveDepth()).toBe(0);
      });

      it('returns early with 0 save() calls on layer = all when ctx omits BOTH arc and fillRect even with active defeat_ring and callout', () => {
        const dir = new BattleVfxDirector();
        dir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0, { element: 'water' });
        dir.trigger(
          {
            id: 'ev_f6d3_neg_callout',
            kind: 'miss',
            sourceId: 'ally_1',
            targetId: 'foe_1',
            value: 0,
            effectiveness: 'neutral',
            label: '闪避',
          },
          makeVfxContext(),
        );
        dir.trigger(makeBossIntroEvent(), makeVfxContext({ element: 'water' }));
        dir.update(0.08);

        const noArcNoFillRect = createRecordingMock({ omitArc: true, omitFillRect: true });
        expect(() => dir.draw(noArcNoFillRect.ctx, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
        expect(noArcNoFillRect.getSaveCalls(), 'missing arc + fillRect on layer=all must not call ctx.save()').toBe(0);
        expect(noArcNoFillRect.getRestoreCalls(), 'missing arc + fillRect on layer=all must not call ctx.restore()').toBe(0);
        expect(noArcNoFillRect.getEllipseCalls()).toBe(0);
        expect(noArcNoFillRect.ops).toHaveLength(0);
      });
    });
  });
});
