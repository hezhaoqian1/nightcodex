import { afterEach, describe, expect, it } from 'vitest';

import {
  BattleEntranceDirector,
  type BattleEntranceStartOptions,
} from '../src/render/battleEntrance';
import {
  BossStageDirector,
  drawBossEntranceWarning,
  drawBossHudBar,
  formatInterruptInstruction,
  getBossPresentationMeta,
  type BossStageHudView,
} from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import {
  drawClanEmblem,
  drawElementEmblem,
  drawRelicCategoryEmblem,
  drawRoomMarker,
  drawStatusGlyph,
} from '../src/render/emblems';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import {
  disposeTileCaches,
  drawCorridorDepthPass,
  drawCorrodeTideOverlay,
  drawDungeonTile,
  drawDungeonViewport,
  drawPatrolLanternBeacon,
  drawPlayerToken,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import type { BattleEventView } from '../src/ui/viewModel';

interface RecordedOp {
  readonly op: string;
  readonly alpha: number;
  readonly fillStyle: unknown;
  readonly strokeStyle: unknown;
  readonly text?: string;
  readonly maxWidth?: number;
}

interface ClearRectRecord {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface MockCanvasOptions {
  readonly initialAlpha?: number;
  readonly restoreAlpha?: boolean;
  readonly restoreDash?: boolean;
  readonly throwOnSetLineDash?: boolean;
  readonly throwOnArc?: boolean;
  readonly throwStrokeWhenDashed?: boolean;
  readonly throwOnFillTextMatch?: string;
  readonly throwOnMeasureText?: boolean;
  readonly measureTextWidth?: number;
  readonly omitRect?: boolean;
  readonly omitClip?: boolean;
  readonly omitCreateRadialGradient?: boolean;
  readonly omitQuadraticCurveTo?: boolean;
  readonly initialCompositeOp?: GlobalCompositeOperation;
  readonly restoreCompositeOp?: boolean;
  readonly throwOnDrawImage?: boolean;
  readonly throwOnRadialGradientAfter?: number;
  readonly throwRadialGradientWhenCompositeOp?: GlobalCompositeOperation;
}

interface RecordingMock {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly events: string[];
  readonly assignedStyles: unknown[];
  readonly clearRects: ClearRectRecord[];
  getSaveDepth: () => number;
  getMinSaveDepth: () => number;
  getLastDash: () => readonly number[];
  getRectCalls: () => number;
  getClipCalls: () => number;
  getLineToCalls: () => number;
  getQuadraticCurveToCalls: () => number;
  getDrawImageAttempts: () => number;
  getRadialGradientCalls: () => number;
  getCompositeOpHistory: () => readonly GlobalCompositeOperation[];
}

function createRecordingMock(options: MockCanvasOptions = {}): RecordingMock {
  const restoreAlpha = options.restoreAlpha ?? true;
  const restoreDash = options.restoreDash ?? true;
  const restoreCompositeOp = options.restoreCompositeOp ?? true;
  const ops: RecordedOp[] = [];
  const events: string[] = [];
  const assignedStyles: unknown[] = [];
  const clearRects: ClearRectRecord[] = [];

  let saveDepth = 0;
  let minSaveDepth = 0;
  let globalAlpha = options.initialAlpha ?? 1;
  let globalCompositeOperation: GlobalCompositeOperation =
    options.initialCompositeOp ?? 'source-over';
  let fillStyle: unknown = '#0E1422';
  let strokeStyle: unknown = '#0E1422';
  let font = '600 12px sans-serif';
  let lastDash: number[] = [];
  let rectCalls = 0;
  let clipCalls = 0;
  let lineToCalls = 0;
  let quadraticCurveToCalls = 0;
  let drawImageAttempts = 0;
  let radialGradientCalls = 0;
  const compositeOpHistory: GlobalCompositeOperation[] = [globalCompositeOperation];

  const stack: Array<{
    alpha: number;
    dash: number[];
    font: string;
    compositeOp: GlobalCompositeOperation;
  }> = [];
  const noop = (): void => {};
  const grad = { addColorStop: noop };

  const recordOp = (op: string, text?: string, maxWidth?: number): void => {
    ops.push({
      op,
      alpha: globalAlpha,
      fillStyle,
      strokeStyle,
      ...(text !== undefined ? { text } : {}),
      ...(maxWidth !== undefined ? { maxWidth } : {}),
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
      assignedStyles.push(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
      assignedStyles.push(v);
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
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      globalCompositeOperation = v;
      compositeOpHistory.push(v);
    },
    save: () => {
      saveDepth += 1;
      stack.push({
        alpha: globalAlpha,
        dash: lastDash.slice(),
        font,
        compositeOp: globalCompositeOperation,
      });
      events.push('save');
    },
    restore: () => {
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
      const top = stack.pop();
      if (top) {
        if (restoreAlpha) globalAlpha = top.alpha;
        if (restoreDash) lastDash = top.dash;
        if (restoreCompositeOp) globalCompositeOperation = top.compositeOp;
        font = top.font;
      }
      events.push('restore');
    },
    translate: noop,
    scale: noop,
    rotate: noop,
    setTransform: noop,
    resetTransform: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: () => {
      lineToCalls += 1;
    },
    bezierCurveTo: noop,
    arc: () => {
      if (options.throwOnArc) {
        throw new Error('arc unsupported');
      }
    },
    ellipse: noop,
    clearRect: (x: number, y: number, w: number, h: number) => {
      clearRects.push({ x, y, w, h });
    },
    drawImage: () => {
      drawImageAttempts += 1;
      if (options.throwOnDrawImage) {
        throw new Error('drawImage failed in mock');
      }
    },
    createLinearGradient: () => grad,
    setLineDash: (segs: number[]) => {
      if (options.throwOnSetLineDash) {
        throw new Error('setLineDash unsupported');
      }
      lastDash = Array.isArray(segs) ? segs.slice() : [];
      events.push(`setLineDash:[${lastDash.join(',')}]`);
    },
    fill: () => recordOp('fill'),
    stroke: () => {
      if (options.throwStrokeWhenDashed && lastDash.length > 0) {
        throw new Error('stroke failed while dashed');
      }
      recordOp('stroke');
    },
    fillRect: () => recordOp('fillRect'),
    strokeRect: () => recordOp('strokeRect'),
    fillText: (text: string, _x?: number, _y?: number, maxWidth?: number) => {
      if (options.throwOnFillTextMatch !== undefined && text === options.throwOnFillTextMatch) {
        throw new Error(`fillText failed for ${text}`);
      }
      recordOp('fillText', text, maxWidth);
    },
    strokeText: (text: string, _x?: number, _y?: number, maxWidth?: number) =>
      recordOp('strokeText', text, maxWidth),
    measureText: (text: string) => {
      if (options.throwOnMeasureText) {
        throw new Error('measureText unsupported');
      }
      if (options.measureTextWidth !== undefined) {
        return { width: options.measureTextWidth };
      }
      return { width: text.length * 10 };
    },
  };

  if (!options.omitRect) {
    raw.rect = () => {
      rectCalls += 1;
    };
  }
  if (!options.omitClip) {
    raw.clip = () => {
      clipCalls += 1;
    };
  }
  if (!options.omitCreateRadialGradient) {
    raw.createRadialGradient = () => {
      radialGradientCalls += 1;
      if (
        options.throwRadialGradientWhenCompositeOp !== undefined &&
        globalCompositeOperation === options.throwRadialGradientWhenCompositeOp
      ) {
        throw new Error(`createRadialGradient failed while ${globalCompositeOperation}`);
      }
      if (
        options.throwOnRadialGradientAfter !== undefined &&
        radialGradientCalls >= options.throwOnRadialGradientAfter
      ) {
        throw new Error('createRadialGradient failed in mock');
      }
      return grad;
    };
  }
  if (!options.omitQuadraticCurveTo) {
    raw.quadraticCurveTo = () => {
      quadraticCurveToCalls += 1;
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    events,
    assignedStyles,
    clearRects,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getLastDash: () => lastDash,
    getRectCalls: () => rectCalls,
    getClipCalls: () => clipCalls,
    getLineToCalls: () => lineToCalls,
    getQuadraticCurveToCalls: () => quadraticCurveToCalls,
    getDrawImageAttempts: () => drawImageAttempts,
    getRadialGradientCalls: () => radialGradientCalls,
    getCompositeOpHistory: () => compositeOpHistory,
  };
}

function makeBossHudView(overrides: Partial<BossStageHudView> = {}): BossStageHudView {
  return {
    archetypeId: 'f3_abyss',
    bossName: '渊蚀兽',
    bossTitle: '渊蚀守坛',
    clan: 'corrode',
    element: 'water',
    hp: 96,
    maxHp: 140,
    shield: 25,
    phase: 1,
    maxPhases: 2,
    phaseTitle: '渊潮凝盾',
    phaseThresholdsBp: [5000],
    weakness: 2,
    enrageStacks: 0,
    effectiveHostility: 15,
    intentSummary: null,
    charge: {
      ultimateId: 'abyss_deluge',
      ultimateName: '渊潮覆坛',
      element: 'water',
      remainingTurns: 1,
      interruptLabel: '打断：击破护盾',
      targetSummary: '全阵',
      estimatedPower: 26,
    },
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
    seed: 1337,
    ...overrides,
  };
}

function makeDungeonFixture(
  floor: 1 | 3 | 4 = 1,
  opts?: { readonly includeMarkers?: boolean; readonly walls?: boolean },
): DungeonRenderView {
  const includeMarkers = opts?.includeMarkers ?? true;
  const includeWalls = opts?.walls ?? true;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < 5; y += 1) {
    for (let x = 0; x < 5; x += 1) {
      const isWall = includeWalls && (x === 0 || y === 0 || x === 4 || y === 4);
      cells.push({
        x,
        y,
        walkable: !isWall,
        fog: 'visible',
        marker: !includeMarkers
          ? 'none'
          : x === 2 && y === 0
            ? 'boss'
            : x === 3 && y === 2
              ? 'exit'
              : x === 1 && y === 2
                ? 'relic'
                : 'none',
        hasLantern: (x === 1 && y === 0) || (x === 2 && y === 1),
      });
    }
  }
  const floodedMask = new Array<boolean>(25).fill(false);
  floodedMask[2 * 5 + 2] = true;
  floodedMask[2 * 5 + 3] = true;

  return {
    width: 5,
    height: 5,
    floor,
    playerX: 2,
    playerY: 2,
    cells,
    ...(floor === 3
      ? {
          patrolLanterns: [
            { x: 2, y: 2, lightRadius: 2.4 },
          ],
        }
      : {}),
    ...(floor === 4
      ? {
          corrodeTide: {
            phase: 'warning' as const,
            floodedMask,
          },
        }
      : {}),
  };
}

afterEach(() => {
  disposeTileCaches();
});

describe('Track 4 — Live Render P1/P2 Hardening', () => {
  describe('1. bossStage.ts (P1-1, P1-2, P1-4, P2-1, P2-2, P2-3)', () => {
    it('[P1-1] preserves and multiplies caller globalAlpha across drawBossHudBar/chargeStrip, drawBossEntranceWarning, and all BossStageDirector ceremonies', () => {
      // 1a. drawBossHudBar + drawBossChargeStrip (including on lightweight mock whose restore() does not restore globalAlpha)
      const hudRec = createRecordingMock({ initialAlpha: 0.4, restoreAlpha: false });
      drawBossHudBar(hudRec.ctx, makeBossHudView(), 0.5, true, 1280);
      expect(hudRec.ops.length).toBeGreaterThan(10);
      for (const op of hudRec.ops) {
        expect(
          op.alpha,
          `drawBossHudBar op ${op.op} (${op.text ?? ''}) blew away caller globalAlpha=0.4 (got ${op.alpha})`,
        ).toBeLessThanOrEqual(0.4 + 1e-6);
      }
      expect(hudRec.ctx.globalAlpha).toBeCloseTo(0.4, 6);
      expect(hudRec.getSaveDepth()).toBe(0);

      // 1b. drawBossEntranceWarning
      const warnRec = createRecordingMock({ initialAlpha: 0.4, restoreAlpha: false });
      drawBossEntranceWarning(warnRec.ctx, 'f3_abyss', 0.5, true, 1280, 720, 0.8);
      expect(warnRec.ops.length).toBeGreaterThan(4);
      for (const op of warnRec.ops) {
        expect(
          op.alpha,
          `drawBossEntranceWarning op ${op.op} must multiply caller alpha (0.4 * 0.8 = 0.32), got ${op.alpha}`,
        ).toBeCloseTo(0.32, 5);
      }
      expect(warnRec.ctx.globalAlpha).toBeCloseTo(0.4, 6);
      expect(warnRec.getSaveDepth()).toBe(0);

      // 1c. BossStageDirector ceremonies: shards, card (phase/interrupt/defeat), elementShift rings+badge, summon, unleash (normal/reducedStimulus/reducedMotion)
      const scenarios: Array<{
        readonly label: string;
        readonly opts?: { reducedMotion?: boolean; reducedStimulus?: boolean };
        readonly setup: (d: BossStageDirector) => void;
      }> = [
        {
          label: 'phase+elemShift+summon+interrupt+shards',
          setup: (d) => {
            d.triggerPhaseChange({
              fromPhase: 1,
              toPhase: 2,
              phaseTitle: '开窑焚火',
              detailTag: '火力转相',
              bossPos: BATTLE_STAGE_SLOTS.foeFront,
            });
            d.triggerElementShift({
              fromElement: 'earth',
              toElement: 'fire',
              bossPos: BATTLE_STAGE_SLOTS.foeFront,
            });
            d.triggerSummonArrival({
              speciesName: '淤蚀兽',
              slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
            });
            d.triggerChargeInterrupt({
              ultimateName: '窑烬焚坛',
              selfDamage: 24,
              vulnerableApplied: 1,
              bossPos: BATTLE_STAGE_SLOTS.foeFront,
            });
            d.update(260);
          },
        },
        {
          label: 'unleash-normal',
          setup: (d) => {
            d.triggerUltimateUnleashed({
              archetypeId: 'f3_abyss',
              ultimateId: 'abyss_deluge',
              element: 'water',
              totalDamage: 38,
              targetsHit: 3,
            });
            d.update(220);
          },
        },
        {
          label: 'unleash+elemShift-reducedStimulus',
          opts: { reducedStimulus: true },
          setup: (d) => {
            d.triggerElementShift({
              fromElement: 'water',
              toElement: 'wood',
              bossPos: BATTLE_STAGE_SLOTS.foeFront,
            });
            d.triggerUltimateUnleashed({
              archetypeId: 'f3_fume',
              ultimateId: 'fume_blight',
              element: 'fire',
              totalDamage: 22,
              targetsHit: 1,
              targetRow: 'back',
            });
            d.update(220);
          },
        },
        {
          label: 'unleash+defeat-reducedMotion',
          opts: { reducedMotion: true },
          setup: (d) => {
            d.triggerUltimateUnleashed({
              archetypeId: 'f3_kiln',
              ultimateId: 'kiln_inferno',
              element: 'fire',
              totalDamage: 30,
              targetsHit: 2,
            });
            d.triggerBossDefeated({
              archetypeId: 'f3_kiln',
              outcome: 'slain',
              bossName: '窑烬兽',
              rewardSummary: '残印 +1',
            });
            d.update(240);
          },
        },
      ];

      for (const sc of scenarios) {
        const dir = new BossStageDirector(sc.opts);
        sc.setup(dir);
        const rec = createRecordingMock({ initialAlpha: 0.35, restoreAlpha: false });
        dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);
        expect(rec.ops.length, `${sc.label} must render ops`).toBeGreaterThan(3);
        for (const op of rec.ops) {
          expect(
            op.alpha,
            `${sc.label} op ${op.op} exceeded caller globalAlpha=0.35 (got ${op.alpha})`,
          ).toBeLessThanOrEqual(0.35 + 1e-6);
        }
        expect(rec.ctx.globalAlpha, `${sc.label} leaked globalAlpha`).toBeCloseTo(0.35, 6);
        expect(rec.getSaveDepth()).toBe(0);
      }
    });

    it('[P1-2] degrades cleanly when setLineDash throws and resets DASH_EMPTY inside finally before restore in drawElementShiftRings and drawSummon', () => {
      // 2a. Throwing setLineDash never crashes bossStage's own setDash callers
      const dashThrowRec = createRecordingMock({ throwOnSetLineDash: true });
      const dirOk = new BossStageDirector();
      dirOk.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '浊渊唤潮',
        detailTag: '唤援合围',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      dirOk.triggerSummonArrival({
        speciesName: '淤蚀兽',
        slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      });
      dirOk.triggerChargeInterrupt({
        ultimateName: '渊潮覆坛',
        selfDamage: 20,
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      dirOk.update(200);

      expect(() =>
        drawBossEntranceWarning(dashThrowRec.ctx, 'f3_abyss', 0.5, false, 1280, 720, 1),
      ).not.toThrow();
      expect(() => dirOk.drawOverlay(dashThrowRec.ctx, 1280, 720)).not.toThrow();
      expect(dashThrowRec.getSaveDepth()).toBe(0);
      expect(dashThrowRec.ops.length).toBeGreaterThan(10);

      // 2b. Mid-draw throw in drawElementShiftRings while [5,4] dash is active resets setLineDash([]) in finally BEFORE restore()
      const shiftDir = new BossStageDirector();
      shiftDir.triggerElementShift({
        fromElement: 'earth',
        toElement: 'fire',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      shiftDir.update(320); // t ~ 0.39 -> tt > 0.01 so DASH_SUMMON [5,4] is applied
      const shiftRec = createRecordingMock({ restoreDash: false, throwStrokeWhenDashed: true });
      expect(() => shiftDir.drawOverlay(shiftRec.ctx, 1280, 720)).toThrow('stroke failed while dashed');
      expect(shiftRec.getSaveDepth()).toBe(0);
      expect(shiftRec.getLastDash()).toEqual([]);
      const shiftDashSetIdx = shiftRec.events.lastIndexOf('setLineDash:[5,4]');
      const shiftDashClearIdx = shiftRec.events.lastIndexOf('setLineDash:[]');
      const shiftRestoreAfterClear = shiftRec.events.indexOf('restore', shiftDashClearIdx + 1);
      expect(shiftDashSetIdx).toBeGreaterThan(-1);
      expect(shiftDashClearIdx).toBeGreaterThan(shiftDashSetIdx);
      expect(shiftRestoreAfterClear).toBeGreaterThan(shiftDashClearIdx);

      // 2c. Mid-draw throw in drawSummon while [5,4] dash is active resets setLineDash([]) in finally BEFORE restore()
      const summonDir = new BossStageDirector();
      summonDir.triggerSummonArrival({
        speciesName: '淤蚀兽',
        slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      });
      summonDir.update(180);
      const summonRec = createRecordingMock({ restoreDash: false, throwStrokeWhenDashed: true });
      expect(() => summonDir.drawOverlay(summonRec.ctx, 1280, 720)).toThrow('stroke failed while dashed');
      expect(summonRec.getSaveDepth()).toBe(0);
      expect(summonRec.getLastDash()).toEqual([]);
      const sumDashSetIdx = summonRec.events.lastIndexOf('setLineDash:[5,4]');
      const sumDashClearIdx = summonRec.events.lastIndexOf('setLineDash:[]');
      const sumRestoreAfterClear = summonRec.events.indexOf('restore', sumDashClearIdx + 1);
      expect(sumDashSetIdx).toBeGreaterThan(-1);
      expect(sumDashClearIdx).toBeGreaterThan(sumDashSetIdx);
      expect(sumRestoreAfterClear).toBeGreaterThan(sumDashClearIdx);
    });

    it('[P2-1] guards drawBossHudBar, drawBossEntranceWarning, and BossStageDirector.drawOverlay against null/undefined ctx or view', () => {
      const rec = createRecordingMock();
      const dir = new BossStageDirector();
      dir.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '二阶',
        detailTag: '详述',
      });

      expect(() =>
        drawBossHudBar(null as unknown as CanvasRenderingContext2D, makeBossHudView(), 0.2, false),
      ).not.toThrow();
      expect(() =>
        drawBossHudBar(undefined as unknown as CanvasRenderingContext2D, makeBossHudView(), 0.2, false),
      ).not.toThrow();
      expect(() =>
        drawBossHudBar(rec.ctx, null as unknown as BossStageHudView, 0.2, false),
      ).not.toThrow();
      expect(() =>
        drawBossHudBar(rec.ctx, undefined as unknown as BossStageHudView, 0.2, false),
      ).not.toThrow();
      expect(() =>
        drawBossEntranceWarning(null as unknown as CanvasRenderingContext2D, 'f3_abyss', 0.2, false),
      ).not.toThrow();
      expect(() =>
        dir.drawOverlay(null as unknown as CanvasRenderingContext2D, 1280, 720),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
    });

    it('[P2-2] blocks Object.prototype keys (toString/constructor/valueOf) from leaking functions into styles or text', () => {
      const rec = createRecordingMock();
      const protoHud = makeBossHudView({
        archetypeId: 'toString' as unknown as BossStageHudView['archetypeId'],
        clan: 'toString' as unknown as BossStageHudView['clan'],
        element: 'constructor' as unknown as BossStageHudView['element'],
        charge: {
          ultimateId: 'valueOf',
          ultimateName: '渊潮覆坛',
          element: 'toString' as unknown as NonNullable<BossStageHudView['charge']>['element'],
          remainingTurns: 1,
          interruptLabel: '打断：击破护盾',
          targetSummary: '全阵',
          estimatedPower: 20,
        },
      });

      expect(() => drawBossHudBar(rec.ctx, protoHud, 0.3, false, 1280)).not.toThrow();
      expect(() => drawBossEntranceWarning(rec.ctx, 'toString', 0.3, false, 1280, 720, 1)).not.toThrow();

      const meta = getBossPresentationMeta('toString', 1, 'constructor', 'valueOf' as never);
      expect(typeof meta.bossTitle).toBe('string');
      expect(typeof meta.ultimateName).toBe('string');
      expect(meta.ultimateName).not.toContain('function');
      expect(formatInterruptInstruction(['toString' as never], 'constructor' as never)).not.toContain(
        'function',
      );

      const dir = new BossStageDirector();
      dir.triggerElementShift({
        fromElement: 'toString' as never,
        toElement: 'valueOf' as never,
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      dir.triggerUltimateUnleashed({
        archetypeId: 'toString' as never,
        ultimateId: 'constructor',
        element: 'valueOf' as never,
        totalDamage: 12,
        targetsHit: 1,
      });
      dir.update(240);
      expect(() => dir.drawOverlay(rec.ctx, 1280, 720)).not.toThrow();

      for (const style of rec.assignedStyles) {
        expect(typeof style, `Leaked non-string/non-gradient style: ${String(style)}`).not.toBe('function');
        if (typeof style === 'string') {
          expect(style).not.toContain('function ');
          expect(style).not.toContain('[native code]');
        }
      }
      for (const op of rec.ops) {
        if (op.text !== undefined) {
          expect(op.text).not.toContain('function ');
          expect(op.text).not.toContain('[native code]');
        }
      }
      expect(rec.getSaveDepth()).toBe(0);
    });

    it('[R84-3] guards drawBossHudBar, drawBossEntranceWarning, and BossStageDirector.drawOverlay against minimal save/restore-only and incomplete Canvas2D stubs', () => {
      const basicMethods = [
        'save',
        'restore',
        'beginPath',
        'moveTo',
        'lineTo',
        'closePath',
        'fill',
        'stroke',
        'fillRect',
        'strokeRect',
        'fillText',
      ] as const;
      const overlayOnlyMethods = ['translate', 'scale', 'rotate', 'arc'] as const;

      const makeStub = (included: readonly string[]) => {
        let saveCalls = 0;
        let restoreCalls = 0;
        const noop = (): void => {};
        const obj: Record<string, unknown> = { globalAlpha: 1 };
        for (const method of included) {
          if (method === 'save') {
            obj.save = () => {
              saveCalls += 1;
            };
          } else if (method === 'restore') {
            obj.restore = () => {
              restoreCalls += 1;
            };
          } else {
            obj[method] = noop;
          }
        }
        return {
          ctx: obj as unknown as CanvasRenderingContext2D,
          getSaveCalls: () => saveCalls,
          getRestoreCalls: () => restoreCalls,
        };
      };

      const makeActiveDirector = (): BossStageDirector => {
        const dir = new BossStageDirector();
        dir.triggerPhaseChange({
          fromPhase: 1,
          toPhase: 2,
          phaseTitle: '开窑焚火',
          detailTag: '火力转相',
          bossPos: BATTLE_STAGE_SLOTS.foeFront,
        });
        dir.triggerElementShift({
          fromElement: 'earth',
          toElement: 'fire',
          bossPos: BATTLE_STAGE_SLOTS.foeFront,
        });
        dir.triggerSummonArrival({
          speciesName: '淤蚀兽',
          slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        });
        dir.triggerChargeInterrupt({
          ultimateName: '窑烬焚坛',
          selfDamage: 24,
          vulnerableApplied: 1,
          bossPos: BATTLE_STAGE_SLOTS.foeFront,
        });
        dir.triggerUltimateUnleashed({
          archetypeId: 'f3_abyss',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 30,
          targetsHit: 2,
        });
        dir.update(220);
        return dir;
      };

      const hudView = makeBossHudView();
      const activeDir = makeActiveDirector();

      // 1. Minimal { save() {}, restore() {} } stub across all 3 draw entry points -> no throw, 0 save/restore calls
      const minHudStub = makeStub(['save', 'restore']);
      expect(() => drawBossHudBar(minHudStub.ctx, hudView, 0.5, false, 1280)).not.toThrow();
      expect(minHudStub.getSaveCalls()).toBe(0);
      expect(minHudStub.getRestoreCalls()).toBe(0);

      const minWarnStub = makeStub(['save', 'restore']);
      expect(() =>
        drawBossEntranceWarning(minWarnStub.ctx, 'f3_abyss', 0.5, false, 1280, 720, 1),
      ).not.toThrow();
      expect(minWarnStub.getSaveCalls()).toBe(0);
      expect(minWarnStub.getRestoreCalls()).toBe(0);

      const minOverlayStub = makeStub(['save', 'restore']);
      expect(() => activeDir.drawOverlay(minOverlayStub.ctx, 1280, 720)).not.toThrow();
      expect(minOverlayStub.getSaveCalls()).toBe(0);
      expect(minOverlayStub.getRestoreCalls()).toBe(0);

      // 2. Omitting any single basic Canvas2D method guards cleanly across all 3 entry points
      for (const missing of basicMethods) {
        const partial = makeStub(basicMethods.filter((m) => m !== missing));
        expect(() => drawBossHudBar(partial.ctx, hudView, 0.5, false, 1280), `HUD missing ${missing}`).not.toThrow();
        expect(
          () => drawBossEntranceWarning(partial.ctx, 'f3_abyss', 0.5, false, 1280, 720, 1),
          `Warning missing ${missing}`,
        ).not.toThrow();
        expect(() => activeDir.drawOverlay(partial.ctx, 1280, 720), `Overlay missing ${missing}`).not.toThrow();
        expect(partial.getSaveCalls(), `saveCalls missing ${missing}`).toBe(0);
        expect(partial.getRestoreCalls(), `restoreCalls missing ${missing}`).toBe(0);
      }

      // 3. Omitting any overlay-required transform/arc method guards BossStageDirector.drawOverlay cleanly
      const allOverlayMethods = [...basicMethods, ...overlayOnlyMethods];
      for (const missing of overlayOnlyMethods) {
        const partialOverlay = makeStub(allOverlayMethods.filter((m) => m !== missing));
        expect(
          () => activeDir.drawOverlay(partialOverlay.ctx, 1280, 720),
          `Overlay missing ${missing}`,
        ).not.toThrow();
        expect(partialOverlay.getSaveCalls(), `overlay saveCalls missing ${missing}`).toBe(0);
        expect(partialOverlay.getRestoreCalls(), `overlay restoreCalls missing ${missing}`).toBe(0);
      }

      // 4. Valid minimal Canvas2D stub (omitting optional setLineDash/measureText/strokeText/rect/clip) renders cleanly
      const validBasicStub = makeStub(basicMethods);
      expect(() => drawBossHudBar(validBasicStub.ctx, hudView, 0.5, false, 1280)).not.toThrow();
      expect(() =>
        drawBossEntranceWarning(validBasicStub.ctx, 'f3_abyss', 0.5, false, 1280, 720, 1),
      ).not.toThrow();
      expect(validBasicStub.getSaveCalls()).toBeGreaterThan(0);
      expect(validBasicStub.getSaveCalls()).toBe(validBasicStub.getRestoreCalls());

      const validOverlayStub = makeStub(allOverlayMethods);
      expect(() => activeDir.drawOverlay(validOverlayStub.ctx, 1280, 720)).not.toThrow();
      expect(validOverlayStub.getSaveCalls()).toBeGreaterThan(0);
      expect(validOverlayStub.getSaveCalls()).toBe(validOverlayStub.getRestoreCalls());
    });

    it('[P1-4a] measurePx degrades cleanly when ctx.measureText throws across drawBossHudBar, drawBossEntranceWarning, and BossStageDirector.drawOverlay', () => {
      const multiRouteHud = makeBossHudView({
        element: 'water',
        shield: 25,
        charge: {
          ultimateId: 'abyss_deluge',
          ultimateName: '渊潮覆坛',
          element: 'water',
          remainingTurns: 1,
          interruptLabel: '任一打断：击破护盾 或 土行命中 或 施加封能',
          targetSummary: '全阵',
          estimatedPower: 26,
        },
      });

      const activeDir = new BossStageDirector();
      activeDir.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '浊渊唤潮',
        detailTag: '唤援合围',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      activeDir.triggerElementShift({
        fromElement: 'water',
        toElement: 'wood',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      activeDir.triggerSummonArrival({
        speciesName: '淤蚀兽',
        slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
      });
      activeDir.triggerChargeInterrupt({
        ultimateName: '渊潮覆坛',
        selfDamage: 20,
        vulnerableApplied: 1,
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      activeDir.update(220);

      const throwRec = createRecordingMock({ throwOnMeasureText: true });
      expect(() => drawBossHudBar(throwRec.ctx, multiRouteHud, 0.5, false, 1280)).not.toThrow();
      expect(() =>
        drawBossEntranceWarning(throwRec.ctx, 'f3_abyss', 0.5, false, 1280, 720, 1),
      ).not.toThrow();
      expect(() => activeDir.drawOverlay(throwRec.ctx, 1280, 720)).not.toThrow();
      expect(throwRec.getSaveDepth()).toBe(0);
      expect(throwRec.ops.filter((op) => op.op === 'fillText').length).toBeGreaterThan(8);
    });

    it('[P1-4b] measurePx rejects width === 0 for non-empty text so multi-route charge interrupt pill switches to compact non-collapsed layout and counterW > 12', () => {
      const multiRouteHud = makeBossHudView({
        element: 'water',
        shield: 25,
        charge: {
          ultimateId: 'abyss_deluge',
          ultimateName: '渊潮覆坛',
          element: 'water',
          remainingTurns: 1,
          interruptLabel: '任一打断：击破护盾 或 土行命中 或 施加封能',
          targetSummary: '全阵',
          estimatedPower: 26,
        },
      });

      const zeroRec = createRecordingMock({ measureTextWidth: 0 });
      drawBossHudBar(zeroRec.ctx, multiRouteHud, 0.5, false, 1280);
      expect(zeroRec.getSaveDepth()).toBe(0);

      // drawPill passes maxW = Math.max(8, w - 6): when counterW collapses to 12px, maxW is 8;
      // with CJK heuristic fallback ('惧土' -> 24px), counterW = 36px > 12 and maxW = 30.
      const counterOp = zeroRec.ops.find((op) => op.op === 'fillText' && op.text === '惧土');
      expect(counterOp, 'Element counter pill must render').toBeDefined();
      expect(counterOp!.maxWidth).toBeGreaterThan(8);
      expect(counterOp!.maxWidth! + 6).toBeGreaterThan(12);

      // With CJK/ASCII heuristic fallback, raw multi-route width exceeds maxPillW - 6 -> useCompactInt = true
      // and pillW = clamp(intTextW + 18, 88, maxPillW) > 88 (maxW = pillW - 6 > 82).
      const intOp = zeroRec.ops.find(
        (op) =>
          op.op === 'fillText' &&
          op.text !== undefined &&
          (op.text.startsWith('任一打断：') || op.text.startsWith('任一断：')),
      );
      expect(intOp, 'Multi-route charge interrupt pill must render').toBeDefined();
      expect(intOp!.text).toBe('任一断：破盾(25)/土克/封能');
      expect(intOp!.maxWidth).toBeGreaterThan(82);
      expect(intOp!.maxWidth! + 6).toBeGreaterThan(88);
    });

    it('[P2-3] floors status stacks before filtering so fractional positive stacks (< 1) never render "×0" while >= 1 renders floored count', () => {
      const fracOnlyRec = createRecordingMock();
      drawBossHudBar(
        fracOnlyRec.ctx,
        makeBossHudView({
          statuses: [{ id: 'vulnerable', label: '易伤', stacks: 0.5 }],
        }),
        0.5,
        false,
        1280,
      );
      expect(fracOnlyRec.getSaveDepth()).toBe(0);
      const fracTexts = fracOnlyRec.ops
        .filter((op) => (op.op === 'fillText' || op.op === 'strokeText') && op.text !== undefined)
        .map((op) => op.text!);
      expect(fracTexts.length).toBeGreaterThan(0);
      expect(fracTexts).not.toContain('易伤×0');
      expect(fracTexts.some((t) => t.includes('×0'))).toBe(false);

      const mixedRec = createRecordingMock();
      drawBossHudBar(
        mixedRec.ctx,
        makeBossHudView({
          statuses: [
            { id: 'vulnerable', label: '易伤', stacks: 0.5 },
            { id: 'vulnerable', label: '易伤', stacks: 1.9 },
          ],
        }),
        0.5,
        false,
        1280,
      );
      expect(mixedRec.getSaveDepth()).toBe(0);
      const mixedFillTexts = mixedRec.ops
        .filter((op) => op.op === 'fillText' && op.text !== undefined)
        .map((op) => op.text!);
      expect(mixedFillTexts).not.toContain('易伤×0');
      expect(mixedFillTexts).toContain('易伤×1');
    });
  });

  describe('2. battleEntrance.ts (P1-3, P1-4, P2-3, P2-4)', () => {
    it('[P1-3] prewarm() clears bannerMeasureCtx and stale PREWARM_BOSS_SUBTITLE measure cache in finally even if warmup throws mid-banner', () => {
      const dir = new BattleEntranceDirector();
      const throwingWarmup = createRecordingMock({
        throwOnFillTextMatch: '镇守遭遇 · 第 1 回合',
      });

      expect(() => dir.prewarm(throwingWarmup.ctx, VIEWPORT.width, VIEWPORT.height)).toThrow(
        'fillText failed',
      );

      const internal = dir as unknown as {
        bannerMeasureCtx: CanvasRenderingContext2D | null;
        bannerMainText: string;
        bannerSubText: string;
        bannerMainWidth: number;
        bannerSubWidth: number;
      };
      expect(internal.bannerMeasureCtx).toBeNull();
      expect(internal.bannerMainText).toBe('');
      expect(internal.bannerSubText).toBe('');
      expect(internal.bannerMainWidth).toBe(-1);
      expect(internal.bannerSubWidth).toBe(-1);
      expect(dir.isActive()).toBe(false);
      expect(throwingWarmup.getSaveDepth()).toBe(0);

      // Happy-path prewarm also leaves bannerMeasureCtx null and measure cache clean
      const cleanWarmup = createRecordingMock();
      dir.prewarm(cleanWarmup.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(internal.bannerMeasureCtx).toBeNull();
      expect(internal.bannerSubText).toBe('');
      expect(dir.isActive()).toBe(false);
    });

    it('[P1-4] setLineDashSafe degrades cleanly when ctx.setLineDash throws', () => {
      const rec = createRecordingMock({ throwOnSetLineDash: true });
      const dir = new BattleEntranceDirector();

      expect(() => dir.prewarm(rec.ctx, VIEWPORT.width, VIEWPORT.height)).not.toThrow();

      dir.start(makeEntranceOptions({ isBoss: true }));
      dir.update(0.1);
      expect(() => dir.drawExploreAlert(rec.ctx, 640, 360, 48, 1280, 720)).not.toThrow();

      dir.update(0.45);
      expect(dir.getSnapshot().phase).toBe('wipe');
      expect(() => dir.drawOverlay(rec.ctx, 1280, 720)).not.toThrow();

      dir.update(0.5);
      expect(dir.getSnapshot().phase).toBe('arrive');
      expect(() => dir.drawOverlay(rec.ctx, 1280, 720)).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ops.length).toBeGreaterThan(20);
    });

    it('[P2-3] multiplies caller globalAlpha instead of overwriting it in drawReducedWipe, drawInkWashWipe, and drawArriveBanner', () => {
      // 3a. Reduced wipe seam (wp = 0.5)
      const reducedDir = new BattleEntranceDirector();
      reducedDir.start(makeEntranceOptions({ reducedMotion: true }));
      while (
        reducedDir.getSnapshot().phase !== 'wipe' ||
        reducedDir.getSnapshot().wipeProgress < 0.5
      ) {
        reducedDir.update(0.005);
      }
      const redRec = createRecordingMock({ initialAlpha: 0.4, restoreAlpha: false });
      reducedDir.drawOverlay(redRec.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(redRec.ops.length).toBeGreaterThan(0);
      for (const op of redRec.ops) {
        expect(op.alpha).toBeCloseTo(0.4, 5);
      }
      expect(redRec.ctx.globalAlpha).toBeCloseTo(0.4, 6);
      expect(redRec.getSaveDepth()).toBe(0);

      // 3b. Ink-wash wipe seam (wp = 0.5, covers both seam fillRect and 7 bands)
      const wipeDir = new BattleEntranceDirector();
      wipeDir.start(makeEntranceOptions({ isBoss: false }));
      while (wipeDir.getSnapshot().phase !== 'wipe' || wipeDir.getSnapshot().wipeProgress < 0.5) {
        wipeDir.update(0.005);
      }
      const wipeRec = createRecordingMock({ initialAlpha: 0.4, restoreAlpha: false });
      wipeDir.drawOverlay(wipeRec.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(wipeRec.ops.length).toBeGreaterThan(5);
      for (const op of wipeRec.ops) {
        expect(op.alpha).toBeLessThanOrEqual(0.4 + 1e-6);
      }
      expect(wipeRec.ctx.globalAlpha).toBeCloseTo(0.4, 6);
      expect(wipeRec.getSaveDepth()).toBe(0);

      // 3c. Arrive banner (bannerAlpha === 1)
      const arriveDir = new BattleEntranceDirector();
      arriveDir.start(makeEntranceOptions({ isBoss: true, enemyName: '渊蚀兽' }));
      arriveDir.update(1.1);
      expect(arriveDir.getSnapshot().phase).toBe('arrive');
      expect(arriveDir.getSnapshot().bannerAlpha).toBeGreaterThan(0.8);
      const arriveRec = createRecordingMock({ initialAlpha: 0.35, restoreAlpha: false });
      arriveDir.drawOverlay(arriveRec.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(arriveRec.ops.length).toBeGreaterThan(5);
      for (const op of arriveRec.ops) {
        expect(op.alpha).toBeLessThanOrEqual(0.35 + 1e-6);
      }
      expect(arriveRec.ctx.globalAlpha).toBeCloseTo(0.35, 6);
      expect(arriveRec.getSaveDepth()).toBe(0);
    });

    it('[P2-4] guards drawExploreAlert, drawOverlay, and prewarm against null/undefined ctx', () => {
      const dir = new BattleEntranceDirector();
      expect(() =>
        dir.prewarm(null as unknown as CanvasRenderingContext2D, 1280, 720),
      ).not.toThrow();

      dir.start(makeEntranceOptions({ isBoss: false }));
      dir.update(0.08);
      expect(() =>
        dir.drawExploreAlert(null as unknown as CanvasRenderingContext2D, 640, 360, 48, 1280, 720),
      ).not.toThrow();

      dir.update(0.25);
      expect(dir.getSnapshot().phase).toBe('wipe');
      expect(() =>
        dir.drawOverlay(null as unknown as CanvasRenderingContext2D, 1280, 720),
      ).not.toThrow();

      dir.update(0.4);
      expect(dir.getSnapshot().phase).toBe('arrive');
      expect(() =>
        dir.drawOverlay(undefined as unknown as CanvasRenderingContext2D, 1280, 720),
      ).not.toThrow();
    });
  });

  describe('3. tiles.ts (minimal-mock setLineDash & rect/clip hardenings)', () => {
    it('[tiles-P2-1] degrades cleanly when setLineDash throws across viewport, tile, player token, patrol lantern, and corrodeTide', () => {
      const rec = createRecordingMock({ throwOnSetLineDash: true });
      const f1 = makeDungeonFixture(1, { includeMarkers: false });
      const f3 = makeDungeonFixture(3, { includeMarkers: false });
      const f4 = makeDungeonFixture(4, { includeMarkers: false });

      expect(() => drawDungeonViewport(rec.ctx, f1, 640, 480, 0.5)).not.toThrow();
      expect(() => drawDungeonViewport(rec.ctx, f3, 640, 480, 0.5)).not.toThrow();
      expect(() => drawDungeonViewport(rec.ctx, f4, 640, 480, 0.5)).not.toThrow();
      expect(() =>
        drawDungeonTile(
          rec.ctx,
          { floor: 1, gridX: 2, gridY: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: true },
          0,
          0,
          48,
          0.5,
        ),
      ).not.toThrow();
      expect(() => drawPlayerToken(rec.ctx, 100, 100, 48, 0.5)).not.toThrow();
      expect(() =>
        drawPatrolLanternBeacon(rec.ctx, 100, 100, 48, FLOOR_THEMES[3], 0.5, 0, 1),
      ).not.toThrow();
      expect(() =>
        drawCorrodeTideOverlay(
          rec.ctx,
          { phase: 'surge', floodedMask: f4.corrodeTide!.floodedMask },
          f4.width,
          f4.height,
          f4.cells,
          0,
          0,
          48,
          FLOOR_THEMES[4],
          0.5,
        ),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ops.length).toBeGreaterThan(20);
    });

    it('[tiles-P2-2] degrades cleanly without throwing or leaking saveDepth on minimal mocks omitting ctx.rect / ctx.clip while preserving rect+clip calls when present', () => {
      const f1 = makeDungeonFixture(1);
      const floodedMask = new Array<boolean>(25).fill(false);
      floodedMask[2 * 5 + 2] = true;
      floodedMask[2 * 5 + 3] = true;
      const f1WithPatrolAndWarning: DungeonRenderView = {
        ...f1,
        patrolLanterns: [{ x: 2, y: 2, lightRadius: 2.4 }],
        corrodeTide: { phase: 'warning', floodedMask },
      };
      const f1WithPatrolAndSurge: DungeonRenderView = {
        ...f1,
        patrolLanterns: [{ x: 2, y: 2, lightRadius: 2.4 }],
        corrodeTide: { phase: 'surge', floodedMask },
      };
      const f3Full = makeDungeonFixture(3);
      const f4Full = makeDungeonFixture(4);

      for (const mockCfg of [
        { omitRect: true, omitClip: true },
        { omitRect: true, omitClip: false },
        { omitRect: false, omitClip: true },
      ]) {
        const minRec = createRecordingMock(mockCfg);
        expect(() => drawDungeonViewport(minRec.ctx, f1, 640, 480, 0.4)).not.toThrow();
        expect(() => drawDungeonViewport(minRec.ctx, f1WithPatrolAndWarning, 640, 480, 0.4)).not.toThrow();
        expect(() => drawDungeonViewport(minRec.ctx, f1WithPatrolAndSurge, 640, 480, 0.4)).not.toThrow();
        expect(() =>
          drawCorrodeTideOverlay(
            minRec.ctx,
            { phase: 'warning', floodedMask },
            f4Full.width,
            f4Full.height,
            f4Full.cells,
            0,
            0,
            48,
            FLOOR_THEMES[4],
            0.4,
          ),
        ).not.toThrow();
        expect(() =>
          drawCorrodeTideOverlay(
            minRec.ctx,
            { phase: 'surge', floodedMask },
            f4Full.width,
            f4Full.height,
            f4Full.cells,
            0,
            0,
            48,
            FLOOR_THEMES[4],
            0.4,
          ),
        ).not.toThrow();
        expect(() =>
          drawDungeonTile(
            minRec.ctx,
            { floor: 1, gridX: 0, gridY: 0, walkable: false, fog: 'visible', marker: 'relic', hasLantern: true },
            0,
            0,
            48,
            0.4,
          ),
        ).not.toThrow();
        expect(minRec.getSaveDepth()).toBe(0);
        expect(minRec.getMinSaveDepth()).toBe(0);
        expect(minRec.ops.length).toBeGreaterThan(20);
      }

      // Omitting clip only on full 3F & 4F viewports (with walls + patrol beacons + tide + light pools) also degrades cleanly
      const noClipRec = createRecordingMock({ omitClip: true });
      expect(() => drawDungeonViewport(noClipRec.ctx, f3Full, 640, 480, 0.4)).not.toThrow();
      expect(() => drawDungeonViewport(noClipRec.ctx, f4Full, 640, 480, 0.4)).not.toThrow();
      expect(noClipRec.getSaveDepth()).toBe(0);

      // When rect & clip ARE present, normal clipping path executes identically
      const fullRec = createRecordingMock();
      drawDungeonViewport(fullRec.ctx, f3Full, 640, 480, 0.4);
      expect(fullRec.getRectCalls()).toBeGreaterThan(5);
      expect(fullRec.getClipCalls()).toBeGreaterThan(3);
      expect(fullRec.getSaveDepth()).toBe(0);
    });

    it('[tiles-P2-3] tryIncrementalStaticPatch clears only individual dirty tiles (never clean tiles between them) when staticCtx omits rect/clip', () => {
      const makeGrid = (dirtyVis: boolean): DungeonRenderView => {
        const cells: DungeonRenderCell[] = [];
        for (let y = 0; y < 7; y += 1) {
          for (let x = 0; x < 7; x += 1) {
            const isWall = x === 0 || y === 0 || x === 6 || y === 6;
            const isDirtyTarget = (x === 1 && y === 1) || (x === 5 && y === 5);
            cells.push({
              x,
              y,
              walkable: !isWall,
              fog: isDirtyTarget ? (dirtyVis ? 'visible' : 'explored') : 'visible',
              marker: 'none',
              hasLantern: false,
            });
          }
        }
        return {
          width: 7,
          height: 7,
          floor: 1,
          playerX: 3,
          playerY: 3,
          cells,
        };
      };

      const staticMock = createRecordingMock({ omitRect: true, omitClip: true });
      const mainMock = createRecordingMock();
      const prevDocument = (globalThis as { document?: unknown }).document;
      let createdCanvases = 0;
      (globalThis as { document?: unknown }).document = {
        createElement: () => {
          createdCanvases += 1;
          const ctxForCanvas = createdCanvases === 1 ? staticMock.ctx : createRecordingMock().ctx;
          return {
            width: 0,
            height: 0,
            getContext: () => ctxForCanvas,
          };
        },
      };

      try {
        const width = 640;
        const height = 480;
        // Frame 1: initial full static cache bake
        drawDungeonViewport(mainMock.ctx, makeGrid(false), width, height, 0, { skipPlayerToken: true });
        staticMock.clearRects.length = 0;

        // Frame 2: toggle ONLY two non-adjacent cells (1,1) and (5,5); clean interior tile (3,3) sits directly between them
        drawDungeonViewport(mainMock.ctx, makeGrid(true), width, height, 0, { skipPlayerToken: true });

        // Compute exact tile geometry inside the padded static cache buffer
        const rawTileSize = Math.floor(Math.min((width * 0.72) / 7, (height * 0.76) / 7));
        const tileSize = Math.max(48, Math.min(64, rawTileSize));
        const pad = tileSize * 2;
        const cacheOriginX = Math.round(width * 0.5 - 3.5 * tileSize);
        const cacheOriginY = Math.round(height * 0.5 - 3.5 * tileSize);
        const effOriginX = cacheOriginX + pad;
        const effOriginY = cacheOriginY + pad;

        const cleanX = effOriginX + 3 * tileSize;
        const cleanY = effOriginY + 3 * tileSize;
        const dirty1X = effOriginX + 1 * tileSize;
        const dirty1Y = effOriginY + 1 * tileSize;
        const dirty2X = effOriginX + 5 * tileSize;
        const dirty2Y = effOriginY + 5 * tileSize;

        expect(staticMock.clearRects.length).toBeGreaterThanOrEqual(2);
        for (const cr of staticMock.clearRects) {
          expect(cr.w).toBe(tileSize);
          expect(cr.h).toBe(tileSize);
          const overlapsCleanCenter =
            cr.x < cleanX + tileSize &&
            cr.x + cr.w > cleanX &&
            cr.y < cleanY + tileSize &&
            cr.y + cr.h > cleanY;
          expect(
            overlapsCleanCenter,
            `Clean interior tile (3,3) was erased by clearRect(${cr.x},${cr.y},${cr.w},${cr.h})`,
          ).toBe(false);
        }
        expect(
          staticMock.clearRects.some((cr) => cr.x === dirty1X && cr.y === dirty1Y),
          'Dirty tile (1,1) must be cleared individually',
        ).toBe(true);
        expect(
          staticMock.clearRects.some((cr) => cr.x === dirty2X && cr.y === dirty2Y),
          'Dirty tile (5,5) must be cleared individually',
        ).toBe(true);
        expect(staticMock.getSaveDepth()).toBe(0);
        expect(mainMock.getSaveDepth()).toBe(0);
      } finally {
        disposeTileCaches();
        if (prevDocument === undefined) {
          delete (globalThis as { document?: unknown }).document;
        } else {
          (globalThis as { document?: unknown }).document = prevDocument;
        }
      }
    });

    it('[tiles-P2-4] drawDungeonViewport degrades cleanly on no-createRadialGradient mock across exit/boss seals, lanterns, and Pass 5 drawPlayerToken', () => {
      const noGradRec = createRecordingMock({ omitCreateRadialGradient: true });
      const f1WithSeals = makeDungeonFixture(1, { includeMarkers: true });

      expect(() => drawDungeonViewport(noGradRec.ctx, f1WithSeals, 640, 480, 0.35)).not.toThrow();
      expect(() => drawPlayerToken(noGradRec.ctx, 120, 120, 48, 0.35)).not.toThrow();
      expect(() =>
        drawDungeonTile(
          noGradRec.ctx,
          { floor: 1, gridX: 3, gridY: 2, walkable: true, fog: 'visible', marker: 'exit', hasLantern: true },
          0,
          0,
          48,
          0.35,
        ),
      ).not.toThrow();
      expect(() =>
        drawDungeonTile(
          noGradRec.ctx,
          { floor: 1, gridX: 2, gridY: 0, walkable: false, fog: 'visible', marker: 'boss', hasLantern: false },
          0,
          0,
          48,
          0.35,
        ),
      ).not.toThrow();
      expect(noGradRec.getSaveDepth()).toBe(0);
      expect(noGradRec.ops.length).toBeGreaterThan(20);
    });

    it('[tiles-P1-2] 5F doorway sills fall back cleanly to lineTo when quadraticCurveTo is absent on minimal mocks', () => {
      // 5x5 Floor 5 cross-doorway layout: central room (2,2) joined by 4 wall-flanked cardinal corridor arms,
      // firing all 4 doorway sills (E, W, N, S) -> 8 thresholdQuadCurveTo calls!
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 5; y += 1) {
        for (let x = 0; x < 5; x += 1) {
          const isCenterRoom = x === 2 && y === 2;
          const isCardinalCorridor =
            (x === 1 && y === 2) ||
            (x === 3 && y === 2) ||
            (x === 2 && y === 1) ||
            (x === 2 && y === 3);
          cells.push({
            x,
            y,
            walkable: isCenterRoom || isCardinalCorridor,
            fog: 'visible',
            marker: 'none',
            hasLantern: false,
            isCorridor: isCardinalCorridor,
          });
        }
      }
      const f5Doorway: DungeonRenderView = {
        width: 5,
        height: 5,
        floor: 5,
        playerX: 2,
        playerY: 2,
        cells,
      };

      const fullQuadRec = createRecordingMock();
      drawDungeonViewport(fullQuadRec.ctx, f5Doorway, 640, 480, 0.25);
      expect(fullQuadRec.getQuadraticCurveToCalls()).toBe(8);
      expect(fullQuadRec.getSaveDepth()).toBe(0);

      const noQuadRec = createRecordingMock({ omitQuadraticCurveTo: true });
      expect(() => drawDungeonViewport(noQuadRec.ctx, f5Doorway, 640, 480, 0.25)).not.toThrow();
      expect(noQuadRec.getSaveDepth()).toBe(0);
      expect(noQuadRec.getLineToCalls()).toBe(fullQuadRec.getLineToCalls() + 8);
    });

    it('[83b670dd P1-7a] guards drawCorridorDepthPass and drawCorrodeTideOverlay against null, undefined, non-object, and save/restore-only stub ctx', () => {
      const f4 = makeDungeonFixture(4);
      const makeSaveOnlyStub = () => {
        let saveCalls = 0;
        let restoreCalls = 0;
        return {
          ctx: {
            save() {
              saveCalls += 1;
            },
            restore() {
              restoreCalls += 1;
            },
          } as unknown as CanvasRenderingContext2D,
          getSaveCalls: () => saveCalls,
          getRestoreCalls: () => restoreCalls,
        };
      };

      const invalidContexts: Array<{ label: string; ctx: CanvasRenderingContext2D }> = [
        { label: 'null', ctx: null as unknown as CanvasRenderingContext2D },
        { label: 'undefined', ctx: undefined as unknown as CanvasRenderingContext2D },
        { label: 'primitive', ctx: 'bad-ctx' as unknown as CanvasRenderingContext2D },
      ];
      for (const item of invalidContexts) {
        expect(
          () => drawCorridorDepthPass(item.ctx, f4.cells, f4.cells, 5, 5, null, 0, 0, 48, 4),
          `drawCorridorDepthPass(${item.label})`,
        ).not.toThrow();
        expect(
          () =>
            drawCorrodeTideOverlay(
              item.ctx,
              f4.corrodeTide!,
              5,
              5,
              f4.cells,
              0,
              0,
              48,
              FLOOR_THEMES[4],
              0.25,
            ),
          `drawCorrodeTideOverlay(${item.label})`,
        ).not.toThrow();
      }

      const depthStub = makeSaveOnlyStub();
      expect(() =>
        drawCorridorDepthPass(depthStub.ctx, f4.cells, f4.cells, 5, 5, null, 0, 0, 48, 4),
      ).not.toThrow();
      expect(depthStub.getSaveCalls()).toBe(0);
      expect(depthStub.getRestoreCalls()).toBe(0);

      const tideStub = makeSaveOnlyStub();
      expect(() =>
        drawCorrodeTideOverlay(
          tideStub.ctx,
          f4.corrodeTide!,
          5,
          5,
          f4.cells,
          0,
          0,
          48,
          FLOOR_THEMES[4],
          0.25,
        ),
      ).not.toThrow();
      expect(tideStub.getSaveCalls()).toBe(0);
      expect(tideStub.getRestoreCalls()).toBe(0);

      // 9-method partial stub omitting closePath must also exit cleanly without throwing on 1F doorways
      let nineMethodSaves = 0;
      const nineMethodNoClosePath = {
        save() {
          nineMethodSaves += 1;
        },
        restore() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        fill() {},
        fillRect() {},
        translate() {},
      } as unknown as CanvasRenderingContext2D;
      expect(() =>
        drawCorridorDepthPass(nineMethodNoClosePath, f4.cells, f4.cells, 5, 5, null, 0, 0, 48, 1),
      ).not.toThrow();
      expect(nineMethodSaves).toBe(0);
    });

    it('[83b670dd P1-7b] restores ctx.globalCompositeOperation in drawLightPoolsForClip finally before restore() so non-snapshotting mocks never leak lighter', () => {
      const f1 = makeDungeonFixture(1);

      // Normal completion with restoreCompositeOp=false (initial 'screen')
      const normalRec = createRecordingMock({
        initialCompositeOp: 'screen',
        restoreCompositeOp: false,
      });
      expect(() => drawDungeonViewport(normalRec.ctx, f1, 640, 480, 0.25)).not.toThrow();
      expect(normalRec.getCompositeOpHistory()).toContain('lighter');
      expect(normalRec.ctx.globalCompositeOperation).toBe('screen');
      expect(normalRec.getSaveDepth()).toBe(0);

      // Mid-draw throw STRICTLY INSIDE drawLightPoolsForClip (while globalCompositeOperation === 'lighter')
      // -> composite op must still be restored to caller's 'screen' before restore()!
      const throwRec = createRecordingMock({
        initialCompositeOp: 'screen',
        restoreCompositeOp: false,
        throwRadialGradientWhenCompositeOp: 'lighter',
      });
      const prevDoc = (globalThis as { document?: unknown }).document;
      delete (globalThis as { document?: unknown }).document;
      try {
        expect(() => drawDungeonViewport(throwRec.ctx, f1, 640, 480, 0.25)).toThrow(
          'createRadialGradient failed while lighter',
        );
        expect(throwRec.getCompositeOpHistory()).toContain('lighter');
        expect(throwRec.ctx.globalCompositeOperation).toBe('screen');
        expect(throwRec.getSaveDepth()).toBe(0);
      } finally {
        if (prevDoc !== undefined) {
          (globalThis as { document?: unknown }).document = prevDoc;
        }
      }
    });

    it('[83b670dd P1-7c] falls through cleanly to direct radial gradients when cached sprite drawImage throws across all 6 glow/vignette sites', () => {
      disposeTileCaches();
      const prevDoc = (globalThis as { document?: unknown }).document;
      const stubOffscreenCanvas = () => {
        const offRec = createRecordingMock();
        return {
          width: 0,
          height: 0,
          getContext(type: string) {
            return type === '2d' ? offRec.ctx : null;
          },
        };
      };
      try {
        // First canvas is static dungeon buffer in drawDungeonViewport -> return null ctx so static draws directly,
        // while lantern glow & viewport vignette offscreen sprites are built normally.
        let canvasCreateIndex = 0;
        (globalThis as { document?: unknown }).document = {
          createElement(tag: string) {
            if (tag !== 'canvas') return null;
            canvasCreateIndex += 1;
            if (canvasCreateIndex === 1) {
              return { width: 0, height: 0, getContext: () => null };
            }
            return stubOffscreenCanvas();
          },
        };

        // 1. Full viewport with markers enabled (exercises drawLanternLightPool, drawViewportVignette,
        // drawPlayerToken aura + chest core, and visible floor exit seal!)
        const f1 = makeDungeonFixture(1, { includeMarkers: true });
        const throwDrawImgRec = createRecordingMock({
          initialAlpha: 0.7,
          restoreAlpha: false,
          restoreCompositeOp: false,
          throwOnDrawImage: true,
        });
        expect(() => drawDungeonViewport(throwDrawImgRec.ctx, f1, 640, 480, 0.25)).not.toThrow();
        expect(throwDrawImgRec.getDrawImageAttempts()).toBeGreaterThanOrEqual(4);
        expect(throwDrawImgRec.getRadialGradientCalls()).toBeGreaterThanOrEqual(4);
        expect(throwDrawImgRec.getSaveDepth()).toBe(0);
        expect(throwDrawImgRec.ctx.globalAlpha).toBeCloseTo(0.7, 6);
        expect(throwDrawImgRec.ctx.globalCompositeOperation).toBe('source-over');

        // 2. Direct drawFloorRoomSeal (visible floor exit tile) & drawWallRoomSeal (visible wall exit tile)
        // — guarantees both room-seal amberPrimary cachedGlow drawImage sites fall through & preserve alpha!
        const floorExitRec = createRecordingMock({
          initialAlpha: 0.7,
          restoreAlpha: false,
          throwOnDrawImage: true,
        });
        expect(() =>
          drawDungeonTile(
            floorExitRec.ctx,
            { floor: 1, gridX: 1, gridY: 1, walkable: true, fog: 'visible', marker: 'exit', hasLantern: false },
            0,
            0,
            48,
            0.25,
          ),
        ).not.toThrow();
        expect(floorExitRec.getDrawImageAttempts()).toBe(1);
        expect(floorExitRec.getRadialGradientCalls()).toBeGreaterThanOrEqual(1);
        expect(floorExitRec.getSaveDepth()).toBe(0);
        expect(floorExitRec.ctx.globalAlpha).toBeCloseTo(0.7, 6);

        const wallExitRec = createRecordingMock({
          initialAlpha: 0.7,
          restoreAlpha: false,
          throwOnDrawImage: true,
        });
        expect(() =>
          drawDungeonTile(
            wallExitRec.ctx,
            { floor: 1, gridX: 2, gridY: 0, walkable: false, fog: 'visible', marker: 'exit', hasLantern: false },
            0,
            0,
            48,
            0.25,
          ),
        ).not.toThrow();
        expect(wallExitRec.getDrawImageAttempts()).toBe(1);
        expect(wallExitRec.getRadialGradientCalls()).toBeGreaterThanOrEqual(1);
        expect(wallExitRec.getSaveDepth()).toBe(0);
        expect(wallExitRec.ctx.globalAlpha).toBeCloseTo(0.7, 6);

        // 3. Direct drawPlayerToken (aura + chest core = 2 drawImage attempts -> 2 radial fallbacks)
        const tokenRec = createRecordingMock({
          initialAlpha: 0.7,
          restoreAlpha: false,
          throwOnDrawImage: true,
        });
        expect(() => drawPlayerToken(tokenRec.ctx, 64, 64, 20, 0.25)).not.toThrow();
        expect(tokenRec.getDrawImageAttempts()).toBe(2);
        expect(tokenRec.getRadialGradientCalls()).toBeGreaterThanOrEqual(2);
        expect(tokenRec.getSaveDepth()).toBe(0);
        expect(tokenRec.ctx.globalAlpha).toBeCloseTo(0.7, 6);
      } finally {
        disposeTileCaches();
        if (prevDoc === undefined) {
          delete (globalThis as { document?: unknown }).document;
        } else {
          (globalThis as { document?: unknown }).document = prevDoc;
        }
      }
    });
  });

  describe('5. emblems.ts (Batch 4K fillRectSafe / strokeRectSafe minimal-mock compatibility)', () => {
    it('[Batch-4K] renders seal/vault/dungeon and all 5 emblem entry points on minimal 10-method Canvas2D mocks omitting fillRect & strokeRect via path fallback while preserving native rect calls and save/restore-only no-op guard', () => {
      const makeTenMethodMock = (opts?: { includeFillRect?: boolean; includeStrokeRect?: boolean }) => {
        const ops: string[] = [];
        let saveDepth = 0;
        let saveCalls = 0;
        let restoreCalls = 0;
        const raw: Record<string, unknown> = {
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 1,
          lineCap: 'butt',
          lineJoin: 'miter',
          miterLimit: 10,
          globalAlpha: 1,
          save() {
            saveDepth += 1;
            saveCalls += 1;
          },
          restore() {
            saveDepth -= 1;
            restoreCalls += 1;
          },
          translate() {},
          beginPath() {
            ops.push('beginPath');
          },
          moveTo() {
            ops.push('moveTo');
          },
          lineTo() {
            ops.push('lineTo');
          },
          closePath() {
            ops.push('closePath');
          },
          stroke() {
            ops.push('stroke');
          },
          fill() {
            ops.push('fill');
          },
          arc() {
            ops.push('arc');
          },
        };
        if (opts?.includeFillRect) {
          raw.fillRect = () => {
            ops.push('fillRect');
          };
        }
        if (opts?.includeStrokeRect) {
          raw.strokeRect = () => {
            ops.push('strokeRect');
          };
        }
        return {
          ctx: raw as unknown as CanvasRenderingContext2D,
          ops,
          getSaveDepth: () => saveDepth,
          getSaveCalls: () => saveCalls,
          getRestoreCalls: () => restoreCalls,
        };
      };

      // 1. Minimal 10-method mock omitting BOTH fillRect & strokeRect (like createEmblemRecorder in closed-bugs-r50)
      const noRectMock = makeTenMethodMock();
      expect(() => drawClanEmblem(noRectMock.ctx, 'seal', 24, 24, 24)).not.toThrow();
      expect(() => drawRoomMarker(noRectMock.ctx, 'vault', 24, 24, 24)).not.toThrow();
      expect(() => drawRelicCategoryEmblem(noRectMock.ctx, 'dungeon', 24, 24, 24)).not.toThrow();
      expect(() => drawElementEmblem(noRectMock.ctx, 'metal', 24, 24, 12)).not.toThrow();
      expect(() => drawStatusGlyph(noRectMock.ctx, 'shield', 24, 24, 16)).not.toThrow();
      expect(noRectMock.getSaveDepth()).toBe(0);
      expect(noRectMock.getSaveCalls()).toBe(5);
      expect(noRectMock.getRestoreCalls()).toBe(5);
      expect(noRectMock.ops.filter((op) => op === 'closePath').length).toBeGreaterThanOrEqual(4);
      expect(noRectMock.ops.filter((op) => op === 'fill').length).toBeGreaterThanOrEqual(2);
      expect(noRectMock.ops.filter((op) => op === 'stroke').length).toBeGreaterThanOrEqual(4);

      // 2. Mock having fillRect but omitting strokeRect (like r63-audit-fixes)
      const fillOnlyMock = makeTenMethodMock({ includeFillRect: true });
      expect(() => drawClanEmblem(fillOnlyMock.ctx, 'seal', 24, 24, 24)).not.toThrow();
      expect(() => drawElementEmblem(fillOnlyMock.ctx, 'metal', 24, 24, 12)).not.toThrow();
      expect(fillOnlyMock.getSaveDepth()).toBe(0);
      expect(fillOnlyMock.ops).toContain('fillRect');
      expect(fillOnlyMock.ops).not.toContain('strokeRect');
      expect(fillOnlyMock.ops).toContain('stroke');

      // 3. Full mock with both fillRect & strokeRect still delegates to native fillRect/strokeRect
      const nativeRectMock = makeTenMethodMock({ includeFillRect: true, includeStrokeRect: true });
      drawClanEmblem(nativeRectMock.ctx, 'seal', 24, 24, 24);
      drawRoomMarker(nativeRectMock.ctx, 'vault', 24, 24, 24);
      drawRelicCategoryEmblem(nativeRectMock.ctx, 'dungeon', 24, 24, 24);
      expect(nativeRectMock.ops.filter((op) => op === 'fillRect')).toHaveLength(1);
      expect(nativeRectMock.ops.filter((op) => op === 'strokeRect')).toHaveLength(3);

      // 4. Minimal { save() {}, restore() {} } stub STILL safely no-ops without calling save/restore
      let minSaves = 0;
      let minRestores = 0;
      const minStub = {
        save() {
          minSaves += 1;
        },
        restore() {
          minRestores += 1;
        },
      } as unknown as CanvasRenderingContext2D;
      expect(() => drawClanEmblem(minStub, 'seal', 24, 24, 24)).not.toThrow();
      expect(() => drawRoomMarker(minStub, 'vault', 24, 24, 24)).not.toThrow();
      expect(() => drawRelicCategoryEmblem(minStub, 'dungeon', 24, 24, 24)).not.toThrow();
      expect(minSaves).toBe(0);
      expect(minRestores).toBe(0);
    });
  });

  describe('4. vfx.ts (drawBossIntro & drawCallout alpha composition & try/finally)', () => {
    function makeVfxContext(element: 'fire' | 'water' = 'fire'): VfxTriggerContext {
      return {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element,
      };
    }

    it('[vfx-P2-1] multiplies caller baseAlpha in drawBossIntro (bandAlpha) and drawCallout (major & minor clarity pill)', () => {
      // Boss intro bandAlpha at ageMs = 550 (bandAlpha === 1)
      const introDir = new BattleVfxDirector();
      const introEvent: BattleEventView = {
        id: 'ev_boss_intro',
        kind: 'boss_intro',
        sourceId: 'foe_1',
        targetId: 'foe_1',
        value: 0,
        effectiveness: 'neutral',
        label: '渊蚀守坛 · 渊蚀兽',
      };
      introDir.trigger(introEvent, makeVfxContext('water'));
      introDir.update(0.55);

      const introRec = createRecordingMock({ initialAlpha: 0.4, restoreAlpha: false });
      introDir.draw(introRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      const titleOp = introRec.ops.find((o) => o.text === '渊蚀守坛 · 渊蚀兽');
      expect(titleOp).toBeDefined();
      for (const op of introRec.ops) {
        expect(
          op.alpha,
          `drawBossIntro op ${op.op} (${op.text ?? ''}) exceeded caller globalAlpha=0.4 (got ${op.alpha})`,
        ).toBeLessThanOrEqual(0.4 + 1e-6);
      }
      expect(titleOp!.alpha).toBeCloseTo(0.4, 5);
      expect(introRec.ctx.globalAlpha).toBeCloseTo(0.4, 6);
      expect(introRec.getSaveDepth()).toBe(0);

      // Major elemental callout + minor status callout with calloutClarity enabled
      const calloutDir = new BattleVfxDirector({ calloutClarity: true });
      const dmgEvent: BattleEventView = {
        id: 'ev_dmg_major',
        kind: 'hit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 42,
        effectiveness: 'advantage',
        label: '火',
      };
      const statusEvent: BattleEventView = {
        id: 'ev_status_minor',
        kind: 'weakness_add',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 1,
        effectiveness: 'neutral',
        label: '虚弱 +1',
      };
      calloutDir.trigger(dmgEvent, makeVfxContext('fire'));
      calloutDir.trigger(statusEvent, makeVfxContext('water'));
      calloutDir.update(0.16);

      const calloutRec = createRecordingMock({ initialAlpha: 0.35, restoreAlpha: false });
      calloutDir.draw(calloutRec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(calloutRec.ops.length).toBeGreaterThan(6);
      for (const op of calloutRec.ops) {
        expect(
          op.alpha,
          `drawCallout op ${op.op} (${op.text ?? ''}) exceeded caller globalAlpha=0.35 (got ${op.alpha})`,
        ).toBeLessThanOrEqual(0.35 + 1e-6);
      }
      expect(calloutRec.ctx.globalAlpha).toBeCloseTo(0.35, 6);
      expect(calloutRec.getSaveDepth()).toBe(0);
    });

    it('[vfx-P2-2] wraps drawCallout save/restore in try/finally so a throw inside drawCallout/drawElementEmblem never leaks saveDepth', () => {
      const dir = new BattleVfxDirector();
      const dmgEvent: BattleEventView = {
        id: 'ev_emblem_throw',
        kind: 'hit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 28,
        effectiveness: 'advantage',
        label: '火',
      };
      dir.trigger(dmgEvent, makeVfxContext('fire'));
      // Advance into callout fade-out phase (alpha < 1, composedAlpha < 0.5) so restoreAlpha=false
      // strictly proves finally's ctx.globalAlpha = baseAlpha restoration on mid-draw throw.
      dir.update(0.62);

      // Force an unswallowed throw inside drawCallout (arc backing circle / drawElementEmblem)
      // after drawCallout's ctx.save() — independent of emblems.ts catching setLineDash.
      const rec = createRecordingMock({
        initialAlpha: 0.5,
        restoreAlpha: false,
        throwOnArc: true,
      });
      expect(() => dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay')).toThrow(
        'arc unsupported',
      );
      expect(rec.ops.length).toBeGreaterThan(0);
      expect(rec.ops.some((op) => op.alpha < 0.5 - 1e-3)).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ctx.globalAlpha).toBeCloseTo(0.5, 6);
    });
  });
});
