import { describe, expect, it } from 'vitest';

import {
  BossStageDirector,
  drawBossEntranceWarning,
  drawBossHudBar,
  type BossStageHudView,
} from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { ELEMENT_COLORS, PALETTE } from '../src/render/palette';

interface DrawnShardRecord {
  readonly x: number;
  readonly y: number;
  readonly fillStyle: unknown;
  readonly alpha: number;
}

interface BossMockOptions {
  readonly initialAlpha?: number;
  readonly restoreAlpha?: boolean;
  readonly readOnlyFont?: boolean;
  readonly initialFont?: string;
  readonly measureTextImpl?: (text: string, font: string) => unknown;
}

interface BossMockRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly fillTexts: string[];
  readonly drawnShards: DrawnShardRecord[];
  readonly chamferBoxes: Array<{ readonly minX: number; readonly maxX: number; readonly width: number }>;
  readonly getSaveDepth: () => number;
  readonly getMeasureTextCalls: () => number;
  readonly getFontHistory: () => readonly string[];
  readonly resetFrame: () => void;
}

function createBossMock(options: BossMockOptions = {}): BossMockRecorder {
  const restoreAlpha = options.restoreAlpha ?? true;
  const fillTexts: string[] = [];
  const drawnShards: DrawnShardRecord[] = [];
  const chamferBoxes: Array<{ readonly minX: number; readonly maxX: number; readonly width: number }> = [];
  const fontHistory: string[] = [];

  let saveDepth = 0;
  let globalAlpha = options.initialAlpha ?? 1;
  let font = options.initialFont ?? '600 12px sans-serif';
  let fillStyle: unknown = PALETTE.bgAbyss;
  let strokeStyle: unknown = PALETTE.inkDeep;
  let tx = 0;
  let ty = 0;
  let rotated = false;
  let measureTextCalls = 0;

  let pathPts: Array<{ readonly x: number; readonly y: number }> = [];

  const stack: Array<{
    alpha: number;
    font: string;
    tx: number;
    ty: number;
    rotated: boolean;
  }> = [];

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
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    save: () => {
      saveDepth += 1;
      stack.push({ alpha: globalAlpha, font, tx, ty, rotated });
    },
    restore: () => {
      saveDepth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        if (restoreAlpha) globalAlpha = top.alpha;
        font = top.font;
        tx = top.tx;
        ty = top.ty;
        rotated = top.rotated;
      }
    },
    translate: (x: number, y: number) => {
      tx += x;
      ty += y;
    },
    scale: () => {},
    rotate: (angle: number) => {
      if (Number.isFinite(angle)) {
        rotated = true;
      }
    },
    setLineDash: () => {},
    beginPath: () => {
      pathPts = [];
    },
    moveTo: (x: number, y: number) => {
      pathPts.push({ x, y });
    },
    lineTo: (x: number, y: number) => {
      pathPts.push({ x, y });
    },
    closePath: () => {
      if (pathPts.length === 8) {
        let minX = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        for (const p of pathPts) {
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
        }
        chamferBoxes.push({ minX, maxX, width: maxX - minX });
      }
    },
    arc: () => {},
    rect: () => {},
    clip: () => {},
    fill: () => {
      if (rotated && pathPts.length === 4) {
        drawnShards.push({ x: tx, y: ty, fillStyle, alpha: globalAlpha });
      }
    },
    stroke: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    fillText: (text: string) => {
      fillTexts.push(text);
    },
    strokeText: () => {},
    measureText: (text: string) => {
      measureTextCalls += 1;
      if (options.measureTextImpl !== undefined) {
        return options.measureTextImpl(text, font);
      }
      return { width: text.length * 10 };
    },
  };

  Object.defineProperty(raw, 'font', {
    configurable: true,
    enumerable: true,
    get() {
      return font;
    },
    set(v: string) {
      if (options.readOnlyFont) {
        throw new TypeError('Cannot set read-only property font');
      }
      font = v;
      fontHistory.push(v);
    },
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    fillTexts,
    drawnShards,
    chamferBoxes,
    getSaveDepth: () => saveDepth,
    getMeasureTextCalls: () => measureTextCalls,
    getFontHistory: () => fontHistory,
    resetFrame: () => {
      fillTexts.length = 0;
      drawnShards.length = 0;
      chamferBoxes.length = 0;
    },
  };
}

function makeBossHudView(): BossStageHudView {
  return {
    archetypeId: 'f3_abyss',
    bossName: '渊蚀兽',
    bossTitle: '渊蚀守坛',
    clan: 'corrode',
    element: 'water',
    hp: 180,
    maxHp: 300,
    shield: 40,
    phase: 1,
    maxPhases: 2,
    phaseTitle: '渊潮凝盾',
    phaseThresholdsBp: [5000],
    weakness: 1,
    enrageStacks: 1,
    effectiveHostility: 12,
    statuses: [{ id: 'vulnerable', label: '易伤', stacks: 2 }],
    isSelectedTarget: true,
    hasLivingAdds: true,
    charge: {
      ultimateId: 'abyss_deluge',
      ultimateName: '渊潮覆坛',
      element: 'water',
      remainingTurns: 1,
      interruptLabel: '任一打断：击破护盾 或 土行命中',
      targetSummary: '全阵',
      estimatedPower: 42,
      pierceShield: true,
    },
    intentSummary: '蓄力凝盾',
  };
}

describe('Deep Audit e72b8f8a + FX-AUD-F6 — bossStage.ts measurePx & trimShards fixes', () => {
  describe('[e72b-P1-2] bossStage.ts measurePx read-only ctx.font safety & non-poisoning transient fallback', () => {
    it('does not throw on read-only ctx.font across drawBossEntranceWarning, drawBossHudBar, and BossStageDirector.drawOverlay', () => {
      const rec = createBossMock({
        initialAlpha: 0.72,
        restoreAlpha: false,
        readOnlyFont: true,
      });

      expect(() =>
        drawBossEntranceWarning(rec.ctx, 'f3_abyss', 0.25, true, VIEWPORT.width, VIEWPORT.height, 0.9),
      ).not.toThrow();
      expect(rec.fillTexts.length).toBeGreaterThanOrEqual(2);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ctx.globalAlpha).toBeCloseTo(0.72, 6);

      rec.resetFrame();
      expect(() =>
        drawBossHudBar(rec.ctx, makeBossHudView(), 0.4, true, VIEWPORT.width),
      ).not.toThrow();
      expect(rec.fillTexts.length).toBeGreaterThanOrEqual(4);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ctx.globalAlpha).toBeCloseTo(0.72, 6);

      rec.resetFrame();
      const dir = new BossStageDirector({ reducedMotion: false });
      dir.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '浊渊唤潮',
        detailTag: '半血转阶',
      });
      dir.triggerElementShift({
        fromElement: 'water',
        toElement: 'fire',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      dir.triggerSummonArrival({
        speciesName: '淤蚀兽',
        slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      });
      dir.update(180);

      expect(() => dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
      expect(rec.fillTexts.length).toBeGreaterThanOrEqual(3);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ctx.globalAlpha).toBeCloseTo(0.72, 6);
    });

    it('does not poison WIDTH_CACHE when ctx.measureText transiently fails, then recovers and caches genuine widths on subsequent draws', () => {
      const faultModes: ReadonlyArray<{
        readonly label: string;
        readonly fail: () => unknown;
      }> = [
        {
          label: 'throws Error',
          fail: () => {
            throw new Error('transient measureText fault');
          },
        },
        { label: 'returns null', fail: () => null },
        { label: 'returns undefined', fail: () => undefined },
        { label: 'returns zero width', fail: () => ({ width: 0 }) },
        { label: 'returns negative width', fail: () => ({ width: -64 }) },
        { label: 'returns NaN width', fail: () => ({ width: Number.NaN }) },
        { label: 'returns Infinity width', fail: () => ({ width: Number.POSITIVE_INFINITY }) },
      ];

      for (const mode of faultModes) {
        let shouldFail = true;
        const recoveredMeasuredW = 310.3; // ceil -> 311, plus 24 badge pad = 335 (far wider than fallback ~131)
        const rec = createBossMock({
          initialFont: '500 11px sans-serif',
          measureTextImpl: () => (shouldFail ? mode.fail() : { width: recoveredMeasuredW }),
        });

        const dir = new BossStageDirector({ reducedMotion: true });
        dir.triggerSummonArrival({
          speciesName: '淤蚀兽',
          slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        });
        dir.update(250);

        // Frame 1: transient failure -> falls back deterministically without poisoning WIDTH_CACHE
        expect(() => dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height), mode.label).not.toThrow();
        expect(rec.getMeasureTextCalls(), `${mode.label}: frame 1 attempted measureText`).toBe(1);
        expect(rec.chamferBoxes.length, `${mode.label}: frame 1 drew summon badge`).toBe(1);
        const fallbackBadgeW = rec.chamferBoxes[0]!.width;
        expect(fallbackBadgeW, `${mode.label}: fallback width is positive and narrow`).toBeGreaterThanOrEqual(104);
        expect(fallbackBadgeW, `${mode.label}: fallback width distinct from recovered width`).toBeLessThan(200);

        // Frame 2: measureText recovers -> MUST re-measure and expand badge to ceil(310.3) + 24 = 335
        shouldFail = false;
        rec.resetFrame();
        dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);
        expect(
          rec.getMeasureTextCalls(),
          `${mode.label}: frame 2 must retry measureText instead of hitting poisoned cache`,
        ).toBe(2);
        expect(rec.chamferBoxes[0]!.width, `${mode.label}: frame 2 uses recovered exact width`).toBe(
          Math.ceil(recoveredMeasuredW) + 24,
        );

        // Frame 3: steady-state cache hit -> zero additional measureText calls and same 335 width
        rec.resetFrame();
        dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);
        expect(
          rec.getMeasureTextCalls(),
          `${mode.label}: frame 3 hits cached genuine positive width`,
        ).toBe(2);
        expect(rec.chamferBoxes[0]!.width, `${mode.label}: frame 3 retains cached width`).toBe(
          Math.ceil(recoveredMeasuredW) + 24,
        );
      }
    });

    it('recovers drawBossEntranceWarning banner width after transient measureText failure on both subtitle & warning lines', () => {
      let shouldFail = true;
      const rec = createBossMock({
        measureTextImpl: () => {
          if (shouldFail) {
            throw new Error('transient entrance measureText fault');
          }
          return { width: 540.2 }; // ceil -> 541; stripW = 541 + 64 = 605
        },
      });

      // Frame 1: fault on both measured strings (entTag + entWarn)
      drawBossEntranceWarning(rec.ctx, 'f3_abyss', 0.1, true, VIEWPORT.width, VIEWPORT.height, 1);
      expect(rec.getMeasureTextCalls()).toBe(2);
      const frame1W = rec.chamferBoxes[0]!.width;
      expect(frame1W).not.toBe(Math.ceil(540.2) + 64);

      // Frame 2: recover -> re-measures both strings and uses exact width 605
      shouldFail = false;
      rec.resetFrame();
      drawBossEntranceWarning(rec.ctx, 'f3_abyss', 0.2, true, VIEWPORT.width, VIEWPORT.height, 1);
      expect(rec.getMeasureTextCalls()).toBe(4);
      expect(rec.chamferBoxes[0]!.width).toBe(Math.ceil(540.2) + 64);

      // Frame 3: cache hit -> zero additional measureText calls
      rec.resetFrame();
      drawBossEntranceWarning(rec.ctx, 'f3_abyss', 0.3, true, VIEWPORT.width, VIEWPORT.height, 1);
      expect(rec.getMeasureTextCalls()).toBe(4);
      expect(rec.chamferBoxes[0]!.width).toBe(Math.ceil(540.2) + 64);
    });
  });

  describe('@mon-fx [FX-AUD-F6][P2] bossStage.ts trimShards preserves fresh 0..cap-1 shards under reducedStimulus', () => {
    it('preserves all 6 freshly spawned reduced-stimulus shards after full burst(16) -> setReducedStimulus(true) -> reduced burst(6)', () => {
      const dir = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });

      // Step 1: Full-motion 16-shard defeat burst centered at (640, 316.8) with amberBright / jadeBright
      dir.triggerBossDefeated({
        outcome: 'slain',
        bossName: '渊蚀兽',
        rewardSummary: '古庭解封',
        viewportWidth: VIEWPORT.width,
        viewportHeight: VIEWPORT.height,
      });
      expect(dir.getActiveShardCount()).toBe(16);

      // Step 2: Age full-motion shards so they are measurably stale (ageMs = 150)
      dir.update(150);
      expect(dir.getActiveShardCount()).toBe(16);

      // Step 3: Switch to reducedStimulus (shard cap 16 -> 6)
      dir.setReducedStimulus(true);
      expect(dir.getActiveShardCount()).toBe(6);

      // Step 4: Spawn a fresh reduced-stimulus burst (writes 6 shards at 0..5 near (980, 240) with fire/amberBright)
      const freshOrigin = { x: 980, y: 240 };
      dir.triggerElementShift({
        fromElement: 'water',
        toElement: 'fire',
        bossPos: freshOrigin,
        seed: 2026,
      });
      expect(dir.getActiveShardCount()).toBe(6);

      // Step 5: Render overlay and inspect every drawn shard
      const rec = createBossMock();
      dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);

      expect(rec.drawnShards).toHaveLength(6);
      const fireShards = rec.drawnShards.filter((s) => s.fillStyle === ELEMENT_COLORS.fire);
      const amberShards = rec.drawnShards.filter((s) => s.fillStyle === PALETTE.amberBright);
      const staleJadeShards = rec.drawnShards.filter((s) => s.fillStyle === PALETTE.jadeBright);

      expect(fireShards, 'fresh reduced-stimulus fire shards must survive trimShards(6)').toHaveLength(3);
      expect(amberShards, 'fresh reduced-stimulus amberBright shards must survive trimShards(6)').toHaveLength(3);
      expect(staleJadeShards, 'stale defeat jadeBright shards must be evicted').toHaveLength(0);

      for (const sh of rec.drawnShards) {
        expect(Math.abs(sh.x - freshOrigin.x), `shard x=${sh.x} must originate near fresh burst`).toBeLessThanOrEqual(8);
        expect(Math.abs(sh.y - freshOrigin.y), `shard y=${sh.y} must originate near fresh burst`).toBeLessThanOrEqual(8);
        expect(sh.alpha, 'fresh shards must have full initial alpha (ageMs === 0)').toBeCloseTo(1, 5);
      }
    });

    it('evicts out-of-cap slots (>= cap) first even when early slots 0..5 expired before setReducedStimulus(true)', () => {
      const dir = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });

      // Trigger 16 defeat shards with varied durations (~640ms..920ms), then age until early low-index shards expire
      // while > 6 shards remain alive (leaving high-index slots >= 6 active after setReducedStimulus(true)).
      dir.triggerBossDefeated({
        outcome: 'pacted',
        bossName: '窑烬兽',
        rewardSummary: '归契',
        viewportWidth: VIEWPORT.width,
        viewportHeight: VIEWPORT.height,
      });
      expect(dir.getActiveShardCount()).toBe(16);

      // Advance in small steps until 7..12 shards remain (some low-index shards expired, high indices still alive)
      let safetySteps = 0;
      while (dir.getActiveShardCount() > 11 && safetySteps < 60) {
        dir.update(25);
        safetySteps += 1;
      }
      expect(dir.getActiveShardCount()).toBeGreaterThan(6);
      expect(dir.getActiveShardCount()).toBeLessThanOrEqual(11);

      dir.setReducedStimulus(true);
      expect(dir.getActiveShardCount()).toBe(6);

      // Fresh reduced burst writes into 0..5 -> trimShards(6) must evict any surviving slots >= 6 first
      const freshOrigin = { x: 260, y: 210 };
      dir.triggerElementShift({
        fromElement: 'earth',
        toElement: 'wood',
        bossPos: freshOrigin,
        seed: 777,
      });
      expect(dir.getActiveShardCount()).toBe(6);

      const rec = createBossMock();
      dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);

      expect(rec.drawnShards).toHaveLength(6);
      const woodShards = rec.drawnShards.filter((s) => s.fillStyle === ELEMENT_COLORS.wood);
      const staleJadeShards = rec.drawnShards.filter((s) => s.fillStyle === PALETTE.jadeBright);
      expect(woodShards).toHaveLength(3);
      expect(staleJadeShards).toHaveLength(0);
      for (const sh of rec.drawnShards) {
        expect(Math.abs(sh.x - freshOrigin.x)).toBeLessThanOrEqual(8);
        expect(Math.abs(sh.y - freshOrigin.y)).toBeLessThanOrEqual(8);
        expect(sh.alpha).toBeCloseTo(1, 5);
      }
    });
  });
});
