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
  readonly setReadOnlyFont: (readOnly: boolean) => void;
  readonly resetFrame: () => void;
}

function createBossMock(options: BossMockOptions = {}): BossMockRecorder {
  const restoreAlpha = options.restoreAlpha ?? true;
  let readOnlyFont = options.readOnlyFont === true;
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
      if (readOnlyFont) {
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
    setReadOnlyFont: (next: boolean) => {
      readOnlyFont = next;
    },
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
        // [FX-R37-5]: reducedStimulus attenuates shard alpha to 0.65x (ageMs === 0 -> 0.65).
        expect(sh.alpha, 'fresh reduced-stimulus shards must have 0.65 initial alpha (ageMs === 0)').toBeCloseTo(0.65, 5);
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
        // [FX-R37-5]: reducedStimulus attenuates shard alpha to 0.65x.
        expect(sh.alpha).toBeCloseTo(0.65, 5);
      }
    });
  });

  describe('[5f42-P2-4][5f42-P2-6] bossStage.ts measurePx fontReady guard prevents stale 10px WIDTH_CACHE poisoning', () => {
    it('skips measureText when read-only 10px ctx.font rejects 24px font, uses uncached heuristic, and recovers true 24px width once writable', () => {
      const phaseTitle = 'Ⅱ · 渊潮翻涌镇庭神坛终幕威压'; // length = 16; 24px exact = 384 -> boxW = 384 + 108 = 492
      const seenFontsDuringMeasure: string[] = [];
      const rec = createBossMock({
        initialFont: '600 10px sans-serif',
        readOnlyFont: true,
        measureTextImpl: (text, activeFont) => {
          seenFontsDuringMeasure.push(activeFont);
          return { width: text.length * (activeFont.includes('24px') ? 24 : 10) };
        },
      });

      const dir = new BossStageDirector({ reducedMotion: true });
      dir.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle,
        detailTag: '',
      });
      dir.update(220);

      // Frame 1: read-only 10px font -> setFontSafe fails -> MUST NOT invoke measureText or poison 24px WIDTH_CACHE
      expect(() => dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
      expect(rec.getMeasureTextCalls(), 'read-only font mismatch must skip measureText').toBe(0);
      expect(rec.chamferBoxes.length, 'phase card drew shadow + outer + inner chamfers').toBeGreaterThanOrEqual(3);
      const frame1CardW = rec.chamferBoxes[1]!.width;
      // Heuristic: 4 ASCII/symbol (0.62) + 12 CJK (1.0) = 14.48 -> ceil(14.48 * 24) = 348; +108 seal pad = 456
      expect(frame1CardW, 'frame 1 uses 24px heuristic rather than stale 10px minW=340').toBe(456);
      expect(rec.getSaveDepth()).toBe(0);

      // Frame 2: ctx.font becomes writable -> MUST measure at true 24px font and expand card to 16 * 24 + 108 = 492
      rec.setReadOnlyFont(false);
      rec.resetFrame();
      expect(() => dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
      expect(rec.getMeasureTextCalls(), 'frame 2 measures once font becomes writable').toBe(1);
      expect(seenFontsDuringMeasure).toHaveLength(1);
      expect(seenFontsDuringMeasure[0]).toContain('24px');
      expect(rec.chamferBoxes[1]!.width, 'frame 2 recovers genuine 24px measured card width').toBe(
        phaseTitle.length * 24 + 108,
      );
      expect(rec.ctx.font, 'ctx.font restored after drawOverlay').toBe('600 10px sans-serif');

      // Frame 3: steady-state WIDTH_CACHE hit -> zero additional measureText calls and same 492px width
      rec.resetFrame();
      dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(rec.getMeasureTextCalls(), 'frame 3 hits cached genuine 24px width').toBe(1);
      expect(rec.chamferBoxes[1]!.width).toBe(phaseTitle.length * 24 + 108);
    });
  });

  describe('@mon-fx [FX-R25-P1-1-bossStage][P1] live setReducedMotion / setReducedStimulus clamps pending unleash.delayMs', () => {
    it('clamps pending delayed unleash to ageMs + 160ms on setReducedMotion(true) and never re-inflates on subsequent setReducedStimulus(true)', () => {
      const dir = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
      dir.triggerUltimateUnleashed({
        archetypeId: 'f3_abyss',
        ultimateId: 'abyss_deluge',
        element: 'water',
        totalDamage: 48,
        targetsHit: 3,
        delayMs: 650,
      });
      dir.update(100); // ageMs = 100, remaining = 550ms

      dir.setReducedMotion(true); // clamps delayMs -> 100 + 160 = 260
      dir.setReducedStimulus(true); // mirrors ExploreScene.syncMotionStimulusMode: must stay 260

      const beforeRec = createBossMock();
      dir.update(150); // ageMs = 250 < 260
      dir.drawOverlay(beforeRec.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(
        beforeRec.fillTexts.some((t) => t.includes('绝技倾泻')),
        'unleash banner stays hidden 10ms before clamped 260ms trigger',
      ).toBe(false);

      const atTriggerRec = createBossMock();
      dir.update(20); // ageMs = 270 -> effAge = 10ms (>0.02 fade-in alpha; unclamped 650ms would still be hidden)
      dir.drawOverlay(atTriggerRec.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(
        atTriggerRec.fillTexts.some((t) => t.includes('绝技倾泻 · 承伤 48')),
        'unleash banner reveals right after ageMs + 160ms clamp (260ms)',
      ).toBe(true);
      expect(dir.getShakeOffset()).toEqual({ x: 0, y: 0 });
    });

    it('clamps pending delayed unleash to ageMs + 280ms on setReducedStimulus(true) and further clamps to ageMs + 160ms if escalated to reducedMotion', () => {
      // 1) Pure reducedStimulus clamp (280ms)
      const rsDir = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
      rsDir.triggerUltimateUnleashed({
        archetypeId: 'f3_kiln',
        ultimateId: 'kiln_inferno',
        element: 'fire',
        totalDamage: 52,
        targetsHit: 3,
        delayMs: 700,
      });
      rsDir.update(100); // ageMs = 100, remaining = 600ms
      rsDir.setReducedStimulus(true); // clamps delayMs -> 100 + 280 = 380

      const rsBefore = createBossMock();
      rsDir.update(270); // ageMs = 370 < 380
      rsDir.drawOverlay(rsBefore.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(rsBefore.fillTexts.some((t) => t.includes('绝技倾泻'))).toBe(false);

      const rsAt = createBossMock();
      rsDir.update(20); // ageMs = 390 -> effAge = 10ms after clamped 380ms trigger
      rsDir.drawOverlay(rsAt.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(rsAt.fillTexts.some((t) => t.includes('绝技倾泻 · 承伤 52'))).toBe(true);
      const shake = rsDir.getShakeOffset();
      expect(Math.abs(shake.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(shake.y)).toBeLessThanOrEqual(1);

      // 2) Live escalation: reducedStimulus(true) -> ageMs +50 -> reducedMotion(true) clamps further to ageMs + 160
      const escDir = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
      escDir.triggerUltimateUnleashed({
        archetypeId: 'f3_abyss',
        ultimateId: 'abyss_deluge',
        element: 'water',
        totalDamage: 44,
        targetsHit: 3,
        delayMs: 700,
      });
      escDir.update(100); // ageMs = 100
      escDir.setReducedStimulus(true); // delayMs -> 380
      escDir.update(50); // ageMs = 150, remaining = 230ms
      escDir.setReducedMotion(true); // clamps delayMs -> min(380, 150 + 160) = 310

      const escBefore = createBossMock();
      escDir.update(150); // ageMs = 300 < 310
      escDir.drawOverlay(escBefore.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(escBefore.fillTexts.some((t) => t.includes('绝技倾泻'))).toBe(false);

      const escAt = createBossMock();
      escDir.update(20); // ageMs = 320 -> effAge = 10ms after clamped 310ms trigger
      escDir.drawOverlay(escAt.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(escAt.fillTexts.some((t) => t.includes('绝技倾泻 · 承伤 44'))).toBe(true);
    });

    it('never inflates shorter remaining delays and never disturbs already-visible unleash banners', () => {
      // 1) Shorter remaining delay (100ms < 160ms) stays 200ms
      const shortDir = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
      shortDir.triggerUltimateUnleashed({
        archetypeId: 'f3_fume',
        ultimateId: 'fume_blight',
        element: 'wood',
        totalDamage: 30,
        targetsHit: 1,
        delayMs: 200,
      });
      shortDir.update(100); // remaining = 100ms
      shortDir.setReducedMotion(true);
      shortDir.setReducedStimulus(true);

      const shortBefore = createBossMock();
      shortDir.update(90); // ageMs = 190 < 200
      shortDir.drawOverlay(shortBefore.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(shortBefore.fillTexts.some((t) => t.includes('绝技倾泻'))).toBe(false);

      const shortRec = createBossMock();
      shortDir.update(20); // ageMs = 210 -> effAge = 10ms (would still be hidden if inflated to 260ms)
      shortDir.drawOverlay(shortRec.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(shortRec.fillTexts.some((t) => t.includes('绝技倾泻 · 承伤 30'))).toBe(true);

      // 2) Already-visible unleash (ageMs >= delayMs) stays visible cleanly
      const activeDir = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
      activeDir.triggerUltimateUnleashed({
        archetypeId: 'f3_abyss',
        ultimateId: 'abyss_deluge',
        element: 'water',
        totalDamage: 36,
        targetsHit: 2,
        delayMs: 120,
      });
      activeDir.update(200); // already active for 80ms
      activeDir.setReducedStimulus(true);
      activeDir.setReducedMotion(true);

      const activeRec = createBossMock();
      activeDir.drawOverlay(activeRec.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(activeRec.fillTexts.some((t) => t.includes('绝技倾泻 · 承伤 36'))).toBe(true);
    });
  });

  describe('[A9B-5][P2] bossStage.ts triggerUltimateUnleashed caps delayMs when reducedStimulus is already enabled', () => {
    it('caps delayMs to 280ms when setReducedStimulus(true) is called before triggerUltimateUnleashed (matching mid-delay order-independence)', () => {
      for (const initMode of ['setter', 'constructor'] as const) {
        const dir =
          initMode === 'constructor'
            ? new BossStageDirector({ reducedMotion: false, reducedStimulus: true })
            : new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
        if (initMode === 'setter') {
          dir.setReducedStimulus(true);
        }

        dir.triggerUltimateUnleashed({
          archetypeId: 'f3_abyss',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 48,
          targetsHit: 3,
          delayMs: 650,
        });

        // Just before 280ms cap: banner remains hidden
        const beforeRec = createBossMock();
        dir.update(270);
        dir.drawOverlay(beforeRec.ctx, VIEWPORT.width, VIEWPORT.height);
        expect(
          beforeRec.fillTexts.some((t) => t.includes('绝技倾泻')),
          `${initMode}: unleash banner stays hidden before 280ms cap`,
        ).toBe(false);

        // Advance to 300ms (past 280ms cap; would still be hidden under 650ms): banner reveals!
        const afterRec = createBossMock();
        dir.update(30);
        dir.drawOverlay(afterRec.ctx, VIEWPORT.width, VIEWPORT.height);
        expect(
          afterRec.fillTexts.some((t) => t.includes('绝技倾泻 · 承伤 48')),
          `${initMode}: unleash banner reveals once update passes 280ms reducedStimulus cap`,
        ).toBe(true);

        const shake = dir.getShakeOffset();
        expect(Math.abs(shake.x), `${initMode}: shake x capped <= 1`).toBeLessThanOrEqual(1);
        expect(Math.abs(shake.y), `${initMode}: shake y capped <= 1`).toBeLessThanOrEqual(1);
      }
    });

    it('preserves shorter delays (<= 280ms) under pre-existing reducedStimulus and keeps 0ms under reducedMotion', () => {
      const shortDir = new BossStageDirector({ reducedMotion: false, reducedStimulus: true });
      shortDir.triggerUltimateUnleashed({
        archetypeId: 'f3_kiln',
        ultimateId: 'kiln_inferno',
        element: 'fire',
        totalDamage: 40,
        targetsHit: 2,
        delayMs: 180,
      });

      const beforeRec = createBossMock();
      shortDir.update(170);
      shortDir.drawOverlay(beforeRec.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(beforeRec.fillTexts.some((t) => t.includes('绝技倾泻'))).toBe(false);

      const afterRec = createBossMock();
      shortDir.update(30); // total 200ms -> 20ms past 180ms
      shortDir.drawOverlay(afterRec.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(afterRec.fillTexts.some((t) => t.includes('绝技倾泻 · 承伤 40'))).toBe(true);

      // reducedMotion + reducedStimulus together still clamps initial delayMs to 0
      const rmDir = new BossStageDirector({ reducedMotion: true, reducedStimulus: true });
      rmDir.triggerUltimateUnleashed({
        archetypeId: 'f3_abyss',
        ultimateId: 'abyss_deluge',
        element: 'water',
        totalDamage: 36,
        targetsHit: 3,
        delayMs: 650,
      });
      rmDir.update(20);
      const rmRec = createBossMock();
      rmDir.drawOverlay(rmRec.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(rmRec.fillTexts.some((t) => t.includes('绝技倾泻 · 承伤 36'))).toBe(true);
    });
  });
});
