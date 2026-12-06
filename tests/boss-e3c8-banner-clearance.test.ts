import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import {
  BossStageDirector,
  drawBossEntranceWarning,
  drawBossHudBar,
  resolveBossHudLayout,
  type BossStageHudView,
} from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import * as paletteModule from '../src/render/palette';

interface Box2D {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface RecordedText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly cardBox: Box2D | null;
}

interface GeometryCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: RecordedText[];
  readonly filledPolys: Box2D[];
  readonly colors: string[];
  measureCalls: number;
  minY: number;
  maxY: number;
}

/**
 * Tracks exact world-space bounding boxes through translate/scale/save/restore
 * so card geometry assertions validate the actual painted chamfer polygons,
 * not approximations.
 */
function createGeometryCanvas(): GeometryCanvas {
  const texts: RecordedText[] = [];
  const filledPolys: Box2D[] = [];
  const colors: string[] = [];

  interface FrameState {
    tx: number;
    ty: number;
    sx: number;
    sy: number;
    font: string;
    cardBox: Box2D | null;
  }

  const stack: FrameState[] = [];
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let font = '12px sans-serif';
  let fillStyle = '#0E1422';
  let strokeStyle = '#0E1422';
  let frameCardBox: Box2D | null = null;

  let pathMinX = Infinity;
  let pathMaxX = -Infinity;
  let pathMinY = Infinity;
  let pathMaxY = -Infinity;
  let pathHasPts = false;

  const rec: GeometryCanvas = {
    ctx: null as unknown as CanvasRenderingContext2D,
    texts,
    filledPolys,
    colors,
    measureCalls: 0,
    minY: Infinity,
    maxY: -Infinity,
  };

  const trackPt = (x: number, y: number): void => {
    const gx = tx + x * sx;
    const gy = ty + y * sy;
    if (gy < rec.minY) rec.minY = gy;
    if (gy > rec.maxY) rec.maxY = gy;
    if (gx < pathMinX) pathMinX = gx;
    if (gx > pathMaxX) pathMaxX = gx;
    if (gy < pathMinY) pathMinY = gy;
    if (gy > pathMaxY) pathMaxY = gy;
    pathHasPts = true;
  };

  const resetPath = (): void => {
    pathMinX = Infinity;
    pathMaxX = -Infinity;
    pathMinY = Infinity;
    pathMaxY = -Infinity;
    pathHasPts = false;
  };

  const noop = (): void => {};
  const grad = { addColorStop: noop };

  const raw = {
    get font() { return font; },
    set font(v: string) { font = v; },
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    globalAlpha: 1,
    get fillStyle() { return fillStyle; },
    set fillStyle(v: string) {
      fillStyle = v;
      if (typeof v === 'string') colors.push(v);
    },
    get strokeStyle() { return strokeStyle; },
    set strokeStyle(v: string) {
      strokeStyle = v;
      if (typeof v === 'string') colors.push(v);
    },
    save: () => {
      stack.push({ tx, ty, sx, sy, font, cardBox: frameCardBox });
      frameCardBox = null;
    },
    restore: () => {
      const prev = stack.pop();
      if (prev) {
        tx = prev.tx;
        ty = prev.ty;
        sx = prev.sx;
        sy = prev.sy;
        font = prev.font;
        frameCardBox = prev.cardBox;
      }
    },
    translate: (dx: number, dy: number) => {
      tx += dx * sx;
      ty += dy * sy;
    },
    scale: (nsx: number, nsy: number) => {
      sx *= nsx;
      sy *= nsy;
    },
    rotate: noop,
    beginPath: resetPath,
    closePath: noop,
    clip: noop,
    fill: () => {
      if (!pathHasPts) return;
      const box: Box2D = { minX: pathMinX, maxX: pathMaxX, minY: pathMinY, maxY: pathMaxY };
      filledPolys.push(box);
      // drawCard paints the drop shadow first (larger offset box) and main chamfered card second (BANNER_BG).
      // Track the main card chamfer polygon (height >= 48 && width >= 200) for card texts in this save() frame.
      const h = box.maxY - box.minY;
      const w = box.maxX - box.minX;
      if (w >= 200 && h >= 48 && fillStyle.includes('0.9')) {
        frameCardBox = box;
      }
    },
    stroke: noop,
    setLineDash: noop,
    strokeText: noop,
    drawImage: noop,
    clearRect: noop,
    setTransform: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    moveTo: trackPt,
    lineTo: trackPt,
    bezierCurveTo: (_1: number, _2: number, _3: number, _4: number, x: number, y: number) => trackPt(x, y),
    quadraticCurveTo: (_1: number, _2: number, x: number, y: number) => trackPt(x, y),
    arc: (cx: number, cy: number, r: number) => {
      trackPt(cx - r, cy - r);
      trackPt(cx + r, cy + r);
    },
    ellipse: (cx: number, cy: number, rx: number, ry: number) => {
      trackPt(cx - rx, cy - ry);
      trackPt(cx + rx, cy + ry);
    },
    rect: (x: number, y: number, w: number, h: number) => {
      trackPt(x, y);
      trackPt(x + w, y + h);
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      trackPt(x, y);
      trackPt(x + w, y + h);
    },
    strokeRect: (x: number, y: number, w: number, h: number) => {
      trackPt(x, y);
      trackPt(x + w, y + h);
    },
    measureText: (text: string) => {
      rec.measureCalls += 1;
      let width = 0;
      for (let i = 0; i < text.length; i += 1) width += text.charCodeAt(i) > 0x2e7f ? 12 : 7.2;
      return { width };
    },
    fillText: (text: string, x: number, y: number) => {
      texts.push({
        text,
        x: tx + x * sx,
        y: ty + y * sy,
        cardBox: frameCardBox,
      });
    },
  };

  (rec as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return rec;
}

function makeChargingBossHudView(): BossStageHudView {
  return {
    archetypeId: 'f5_warden_brazier',
    bossName: '炉烬兽',
    bossTitle: '镇渊古炉 · 炉烬兽',
    clan: 'ember',
    element: 'fire',
    hp: 180,
    maxHp: 300,
    shield: 40,
    phase: 2,
    maxPhases: 3,
    phaseTitle: '赤炉焚渊',
    phaseThresholdsBp: [6500, 3000],
    weakness: 2,
    enrageStacks: 1,
    effectiveHostility: 45,
    intentSummary: null,
    charge: {
      ultimateId: 'brazier_cataclysm',
      ultimateName: '焚渊赤炉',
      element: 'fire',
      remainingTurns: 1,
      interruptLabel: '任一打断：水行命中 或 施加封能',
      targetSummary: '全阵',
      estimatedPower: 52,
      pierceShield: true,
    },
  };
}

const VIEWPORTS: ReadonlyArray<readonly [number, number]> = [
  [1280, 720],
  [1024, 640],
];

describe('[e3c8-4][P1] BossStage banner vertical clearance & same-turn stacking', () => {
  it('Defect #1: interrupt card strictly clears Boss HUD + charge strip (top >= 192) at 1280x720 and 1024x640, including scaled bossPos and simultaneous phase', () => {
    for (const [w, h] of VIEWPORTS) {
      const hudLayout = resolveBossHudLayout(w);
      const hudBottom = hudLayout.chargeStripY + hudLayout.chargeHeight; // 186
      const safeTop = hudBottom + 6; // 192

      // Verify Boss HUD actual painted bounds match layout [102..186]
      const hudRec = createGeometryCanvas();
      drawBossHudBar(hudRec.ctx, makeChargingBossHudView(), 0.5, true, w);
      expect(hudRec.minY).toBeGreaterThanOrEqual(hudLayout.y);
      expect(hudRec.maxY).toBeLessThanOrEqual(hudBottom + 1);

      // Test both canonical foeFront (y=312) and viewport-scaled foeFront (y=277.33 at 640)
      const scaledBossPos = {
        x: BATTLE_STAGE_SLOTS.foeFront.x * (w / VIEWPORT.width),
        y: BATTLE_STAGE_SLOTS.foeFront.y * (h / VIEWPORT.height),
      };

      for (const bossPos of [BATTLE_STAGE_SLOTS.foeFront, scaledBossPos]) {
        const dir = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
        dir.triggerChargeInterrupt({
          ultimateName: '焚渊赤炉',
          selfDamage: 18,
          vulnerableApplied: 2,
          bossPos,
          seed: 42,
        });
        // Check settled frame (t = 220ms) AND early pop-in frame (t = 40ms)
        for (const stepMs of [40, 180]) {
          dir.update(stepMs);
          const rec = createGeometryCanvas();
          dir.drawOverlay(rec.ctx, w, h);
          const head = rec.texts.find((t) => t.text.includes('打断成功'));
          expect(head, `missing interrupt card at ${w}x${h}`).toBeDefined();
          expect(head!.cardBox, `missing interrupt card polygon at ${w}x${h}`).not.toBeNull();
          const box = head!.cardBox!;
          if (stepMs === 180) {
            // Settled card top MUST be >= BOSS_HUD_SAFE_TOP_Y (192)
            expect(box.minY, `interrupt top ${box.minY} overlaps Boss HUD safe top ${safeTop} at ${w}x${h}`).toBeGreaterThanOrEqual(safeTop);
          } else {
            // Even at early pop-in scale (<= 1.12x), card MUST NOT overlap Boss HUD bottom (186)
            expect(box.minY, `interrupt pop-in top ${box.minY} overlaps Boss HUD bottom ${hudBottom} at ${w}x${h}`).toBeGreaterThan(hudBottom);
          }
          expect(box.maxY, `interrupt bottom ${box.maxY} clips bottom HUD at ${w}x${h}`).toBeLessThanOrEqual(h - 180);
        }
      }

      // Simultaneous interrupt + phase (including mid-canvas bossPos that triggers nudge branch)
      for (const bossPos of [BATTLE_STAGE_SLOTS.foeFront, scaledBossPos, { x: 780, y: 420 }]) {
        const comboDir = new BossStageDirector();
        comboDir.beginStep();
        comboDir.triggerChargeInterrupt({
          ultimateName: '焚渊赤炉',
          selfDamage: 18,
          vulnerableApplied: 2,
          bossPos,
          seed: 43,
        });
        comboDir.triggerPhaseChange({
          fromPhase: 1,
          toPhase: 2,
          phaseTitle: '赤炉焚渊',
          detailTag: '护盾 +24 · 速度 +2',
          bossPos,
          viewportWidth: w,
          viewportHeight: h,
          seed: 43,
        });
        comboDir.update(200);
        const comboRec = createGeometryCanvas();
        comboDir.drawOverlay(comboRec.ctx, w, h);
        const intHead = comboRec.texts.find((t) => t.text.includes('打断成功'));
        const phHead = comboRec.texts.find((t) => t.text.includes('赤炉焚渊'));
        expect(intHead?.cardBox).toBeTruthy();
        expect(phHead?.cardBox).toBeTruthy();
        expect(intHead!.cardBox!.minY, `interrupt+phase top ${intHead!.cardBox!.minY} < ${safeTop} at ${w}x${h}`).toBeGreaterThanOrEqual(safeTop);
        expect(phHead!.cardBox!.minY, `phase top ${phHead!.cardBox!.minY} overlaps interrupt bottom ${intHead!.cardBox!.maxY} at ${w}x${h}`).toBeGreaterThanOrEqual(intHead!.cardBox!.maxY + 8);
        expect(phHead!.cardBox!.maxY).toBeLessThanOrEqual(h - 180);
      }

      // Entrance warning banner also remains strictly below Boss HUD [102..186]
      const entRec = createGeometryCanvas();
      drawBossEntranceWarning(entRec.ctx, 'f5_warden_brazier', 0.4, false, w, h, 1);
      expect(entRec.minY).toBeGreaterThanOrEqual(safeTop);
    }
  });

  it('Defect #2: unleash + phase same-turn banners both clear Boss HUD (top >= 192), maintain >= 8px vertical gap, and stay above bottom HUD at 1280x720 and 1024x640', () => {
    for (const [w, h] of VIEWPORTS) {
      const hudLayout = resolveBossHudLayout(w);
      const safeTop = hudLayout.chargeStripY + hudLayout.chargeHeight + 6; // 192

      // 2a. Solo unleash must also clear Boss HUD safe top (including at 1024x640 where h*0.34-33 was 184.6!)
      const soloDir = new BossStageDirector();
      soloDir.triggerUltimateUnleashed({
        archetypeId: 'f5_warden_brazier',
        ultimateId: 'brazier_cataclysm',
        ultimateName: '焚渊赤炉',
        element: 'fire',
        totalDamage: 64,
        targetsHit: 3,
      });
      soloDir.update(180);
      const soloRec = createGeometryCanvas();
      soloDir.drawOverlay(soloRec.ctx, w, h);
      const soloUlt = soloRec.texts.find((t) => t.text.includes('绝技倾泻'));
      expect(soloUlt?.cardBox).toBeTruthy();
      expect(soloUlt!.cardBox!.minY, `solo unleash top ${soloUlt!.cardBox!.minY} < ${safeTop} at ${w}x${h}`).toBeGreaterThanOrEqual(safeTop);
      expect(soloUlt!.cardBox!.maxY).toBeLessThanOrEqual(h - 180);

      // 2b. Simultaneous unleash + phase
      const dir = new BossStageDirector();
      dir.beginStep();
      dir.triggerUltimateUnleashed({
        archetypeId: 'f5_warden_brazier',
        ultimateId: 'brazier_cataclysm',
        ultimateName: '焚渊赤炉',
        element: 'fire',
        totalDamage: 64,
        targetsHit: 3,
      });
      dir.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '赤炉焚渊',
        detailTag: '护盾 +24 · 速度 +2',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        viewportWidth: w,
        viewportHeight: h,
        seed: 77,
      });
      dir.update(200);
      const rec = createGeometryCanvas();
      dir.drawOverlay(rec.ctx, w, h);

      const ultHead = rec.texts.find((t) => t.text.includes('绝技倾泻'));
      const phaseHead = rec.texts.find((t) => t.text.includes('赤炉焚渊'));
      expect(ultHead?.cardBox, `missing unleash card at ${w}x${h}`).toBeTruthy();
      expect(phaseHead?.cardBox, `missing phase card at ${w}x${h}`).toBeTruthy();

      const ultBox = ultHead!.cardBox!;
      const phaseBox = phaseHead!.cardBox!;

      expect(ultBox.minY, `unleash top ${ultBox.minY} overlaps Boss HUD at ${w}x${h}`).toBeGreaterThanOrEqual(safeTop);
      expect(phaseBox.minY, `phase top ${phaseBox.minY} must sit >= 8px below unleash bottom ${ultBox.maxY} at ${w}x${h}`).toBeGreaterThanOrEqual(ultBox.maxY + 8);
      expect(phaseBox.maxY, `phase bottom ${phaseBox.maxY} clips bottom HUD at ${w}x${h}`).toBeLessThanOrEqual(h - 180);
    }
  });

  it('Defect #3: same-turn phase + defeat NEVER overlap (triggerBossDefeated clears phase and drawOverlay guards !defeat.active), while same-turn interrupt + defeat stacks cleanly', () => {
    for (const [w, h] of VIEWPORTS) {
      const hudLayout = resolveBossHudLayout(w);
      const safeTop = hudLayout.chargeStripY + hudLayout.chargeHeight + 6; // 192

      // 3a. Same-turn phase threshold crossed by lethal hit -> triggerPhaseChange then triggerBossDefeated
      const dir = new BossStageDirector();
      dir.beginStep();
      dir.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '浊渊唤潮',
        detailTag: '护盾 +18 · 速度 +1',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        viewportWidth: w,
        viewportHeight: h,
        seed: 91,
      });
      dir.triggerBossDefeated({
        isFinalBoss: false,
        archetypeId: 'f3_abyss',
        maxPhases: 2,
        outcome: 'slain',
        bossName: '渊蚀守坛 · 渊蚀兽',
        rewardSummary: '全队回血 +24 · 获赠「蚀甲残印」',
        viewportWidth: w,
        viewportHeight: h,
      });
      dir.update(240);
      const rec = createGeometryCanvas();
      dir.drawOverlay(rec.ctx, w, h);

      expect(rec.texts.some((t) => t.text.includes('镇守伏诛'))).toBe(true);
      expect(rec.texts.some((t) => t.text.includes('浊渊唤潮'))).toBe(false);

      const defHead = rec.texts.find((t) => t.text.includes('镇守伏诛'));
      expect(defHead?.cardBox).toBeTruthy();
      expect(defHead!.cardBox!.minY).toBeGreaterThanOrEqual(safeTop);
      expect(defHead!.cardBox!.maxY).toBeLessThanOrEqual(h - 180);

      // 3b. Even if triggerPhaseChange fires AFTER triggerBossDefeated on the same turn, drawOverlay suppresses phase
      const revDir = new BossStageDirector();
      revDir.beginStep();
      revDir.triggerBossDefeated({
        isFinalBoss: true,
        archetypeId: 'f5_warden_brazier',
        maxPhases: 3,
        outcome: 'slain',
        bossName: '镇渊古炉 · 炉烬兽',
        rewardSummary: '全队回血 +36',
        viewportWidth: w,
        viewportHeight: h,
      });
      revDir.triggerPhaseChange({
        fromPhase: 2,
        toPhase: 3,
        phaseTitle: '终夜融炉',
        detailTag: '护盾 +20 · 速度 +2',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        viewportWidth: w,
        viewportHeight: h,
        seed: 92,
      });
      revDir.update(240);
      const revRec = createGeometryCanvas();
      revDir.drawOverlay(revRec.ctx, w, h);
      expect(revRec.texts.some((t) => t.text.includes('终夜伏诛'))).toBe(true);
      expect(revRec.texts.some((t) => t.text.includes('终夜融炉'))).toBe(false);

      // 3c. Same-turn lethal backlash: interrupt + defeat coexist cleanly with >= 8px vertical gap at BOTH 1280x720 and 1024x640
      const backlashDir = new BossStageDirector();
      backlashDir.beginStep();
      backlashDir.triggerChargeInterrupt({
        ultimateName: '赤瘴狙阵',
        selfDamage: 12,
        vulnerableApplied: 2,
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        seed: 93,
      });
      backlashDir.update(60);
      backlashDir.triggerBossDefeated({
        isFinalBoss: false,
        archetypeId: 'f3_fume',
        maxPhases: 2,
        outcome: 'slain',
        bossName: '赤瘴荆坛 · 瘴蚀兽',
        rewardSummary: '全队回血 +33',
        viewportWidth: w,
        viewportHeight: h,
      });
      backlashDir.update(220);
      const backlashRec = createGeometryCanvas();
      backlashDir.drawOverlay(backlashRec.ctx, w, h);
      const intHead = backlashRec.texts.find((t) => t.text.includes('打断成功'));
      const bDefHead = backlashRec.texts.find((t) => t.text.includes('镇守伏诛'));
      expect(intHead?.cardBox, `missing interrupt card in backlash at ${w}x${h}`).toBeTruthy();
      expect(bDefHead?.cardBox, `missing defeat card in backlash at ${w}x${h}`).toBeTruthy();
      expect(intHead!.cardBox!.minY).toBeGreaterThanOrEqual(safeTop);
      expect(bDefHead!.cardBox!.minY, `defeat top ${bDefHead!.cardBox!.minY} overlaps interrupt bottom ${intHead!.cardBox!.maxY} at ${w}x${h}`).toBeGreaterThanOrEqual(intHead!.cardBox!.maxY + 8);
      expect(bDefHead!.cardBox!.maxY).toBeLessThanOrEqual(h - 180);
    }
  });

  it('locks exact painted Y-ranges [top..bottom] of Boss HUD, entrance, interrupt, unleash, phase, and defeat at 1280x720 and 1024x640', () => {
    const expectedByViewport = {
      '1280x720': {
        hudBar: [102, 156],
        hudCharge: [158, 186],
        entrance: [336, 386],
        interruptSolo: [192, 258],
        unleashSolo: [211.8, 277.8],
        phaseSolo: [270.6, 348.6],
        unleashWithPhase: [192, 258],
        phaseWithUnleash: [313.8, 391.8],
        defeatSolo: [265.8, 367.8],
        interruptWithDefeat: [192, 258],
        defeatWithInterrupt: [268, 370],
      },
      '1024x640': {
        hudBar: [102, 156],
        hudCharge: [158, 186],
        entrance: [315, 365],
        interruptSolo: [192, 258],
        unleashSolo: [192, 258],
        phaseSolo: [236.2, 314.2],
        unleashWithPhase: [192, 258],
        phaseWithUnleash: [274.6, 352.6],
        defeatSolo: [230.6, 332.6],
        interruptWithDefeat: [192, 258],
        defeatWithInterrupt: [268, 370],
      },
    } as const;

    const assertRange = (actual: Box2D, exp: readonly [number, number], label: string): void => {
      expect(actual.minY, `${label} minY`).toBeCloseTo(exp[0], 1);
      expect(actual.maxY, `${label} maxY`).toBeCloseTo(exp[1], 1);
    };

    for (const [w, h] of VIEWPORTS) {
      const key = `${w}x${h}` as keyof typeof expectedByViewport;
      const exp = expectedByViewport[key];

      const hud = resolveBossHudLayout(w);
      expect([hud.y, hud.y + hud.barHeight]).toEqual(exp.hudBar);
      expect([hud.chargeStripY, hud.chargeStripY + hud.chargeHeight]).toEqual(exp.hudCharge);

      const entRec = createGeometryCanvas();
      drawBossEntranceWarning(entRec.ctx, 'f5_warden_brazier', 0.4, false, w, h, 1);
      expect(entRec.minY).toBeCloseTo(exp.entrance[0], 1);
      expect(entRec.maxY).toBeCloseTo(exp.entrance[1], 1);

      const dInt = new BossStageDirector();
      dInt.triggerChargeInterrupt({ ultimateName: '焚渊赤炉', selfDamage: 18, vulnerableApplied: 2, bossPos: BATTLE_STAGE_SLOTS.foeFront });
      dInt.update(200);
      const rInt = createGeometryCanvas();
      dInt.drawOverlay(rInt.ctx, w, h);
      assertRange(rInt.texts.find((t) => t.text.includes('打断成功'))!.cardBox!, exp.interruptSolo, `${key} interruptSolo`);

      const dUlt = new BossStageDirector();
      dUlt.triggerUltimateUnleashed({ archetypeId: 'f5_warden_brazier', ultimateId: 'brazier_cataclysm', element: 'fire', totalDamage: 64, targetsHit: 3 });
      dUlt.update(200);
      const rUlt = createGeometryCanvas();
      dUlt.drawOverlay(rUlt.ctx, w, h);
      assertRange(rUlt.texts.find((t) => t.text.includes('绝技倾泻'))!.cardBox!, exp.unleashSolo, `${key} unleashSolo`);

      const dPh = new BossStageDirector();
      dPh.triggerPhaseChange({ fromPhase: 1, toPhase: 2, phaseTitle: '赤炉焚渊', detailTag: '护盾 +24', bossPos: BATTLE_STAGE_SLOTS.foeFront });
      dPh.update(200);
      const rPh = createGeometryCanvas();
      dPh.drawOverlay(rPh.ctx, w, h);
      assertRange(rPh.texts.find((t) => t.text.includes('赤炉焚渊'))!.cardBox!, exp.phaseSolo, `${key} phaseSolo`);

      const dCombo = new BossStageDirector();
      dCombo.beginStep();
      dCombo.triggerUltimateUnleashed({ archetypeId: 'f5_warden_brazier', ultimateId: 'brazier_cataclysm', element: 'fire', totalDamage: 64, targetsHit: 3 });
      dCombo.triggerPhaseChange({ fromPhase: 1, toPhase: 2, phaseTitle: '赤炉焚渊', detailTag: '护盾 +24', bossPos: BATTLE_STAGE_SLOTS.foeFront });
      dCombo.update(200);
      const rCombo = createGeometryCanvas();
      dCombo.drawOverlay(rCombo.ctx, w, h);
      assertRange(rCombo.texts.find((t) => t.text.includes('绝技倾泻'))!.cardBox!, exp.unleashWithPhase, `${key} unleashWithPhase`);
      assertRange(rCombo.texts.find((t) => t.text.includes('赤炉焚渊'))!.cardBox!, exp.phaseWithUnleash, `${key} phaseWithUnleash`);

      const dDef = new BossStageDirector();
      dDef.triggerBossDefeated({ isFinalBoss: true, archetypeId: 'f5_warden_brazier', maxPhases: 3, outcome: 'slain', bossName: '镇渊古炉 · 炉烬兽', rewardSummary: '全队回血 +36' });
      dDef.update(240);
      const rDef = createGeometryCanvas();
      dDef.drawOverlay(rDef.ctx, w, h);
      assertRange(rDef.texts.find((t) => t.text.includes('终夜伏诛'))!.cardBox!, exp.defeatSolo, `${key} defeatSolo`);

      const dBack = new BossStageDirector();
      dBack.beginStep();
      dBack.triggerChargeInterrupt({ ultimateName: '赤瘴狙阵', selfDamage: 12, vulnerableApplied: 2, bossPos: BATTLE_STAGE_SLOTS.foeFront });
      dBack.update(60);
      dBack.triggerBossDefeated({ isFinalBoss: false, archetypeId: 'f3_fume', maxPhases: 2, outcome: 'slain', bossName: '赤瘴荆坛 · 瘴蚀兽', rewardSummary: '全队回血 +33' });
      dBack.update(220);
      const rBack = createGeometryCanvas();
      dBack.drawOverlay(rBack.ctx, w, h);
      assertRange(rBack.texts.find((t) => t.text.includes('打断成功'))!.cardBox!, exp.interruptWithDefeat, `${key} interruptWithDefeat`);
      assertRange(rBack.texts.find((t) => t.text.includes('镇守伏诛'))!.cardBox!, exp.defeatWithInterrupt, `${key} defeatWithInterrupt`);
    }
  });

  it('preserves zero animated withAlpha(), zero steady-state measureText, and zero forbidden terms', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      const rec = createGeometryCanvas();
      const dir = new BossStageDirector();
      dir.beginStep();
      dir.triggerChargeInterrupt({
        ultimateName: '焚渊赤炉',
        selfDamage: 18,
        vulnerableApplied: 2,
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        seed: 101,
      });
      dir.triggerUltimateUnleashed({
        archetypeId: 'f5_warden_brazier',
        ultimateId: 'brazier_cataclysm',
        ultimateName: '焚渊赤炉',
        element: 'fire',
        totalDamage: 64,
        targetsHit: 3,
      });
      dir.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '赤炉焚渊',
        detailTag: '护盾 +24 · 速度 +2',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        seed: 102,
      });
      dir.update(180);
      dir.drawOverlay(rec.ctx, 1280, 720);
      const afterFrame1 = rec.measureCalls;
      for (let f = 0; f < 5; f += 1) {
        dir.update(16);
        dir.drawOverlay(rec.ctx, 1280, 720);
      }
      expect(rec.measureCalls).toBe(afterFrame1);
      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
    expect(findForbiddenTerm(fs.readFileSync(path.resolve(process.cwd(), 'src/render/bossStage.ts'), 'utf8'))).toBeNull();
  });
});
