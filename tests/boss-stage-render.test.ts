import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = { exists: () => false, remove: () => {}, createCanvas: () => null };
      public readonly add = { image: () => null };
      public readonly input = { on: () => {}, off: () => {}, keyboard: { on: () => {}, off: () => {} } };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  BOSS_PRESENTATION_CATALOG,
  BossStageDirector,
  drawBossEntranceWarning,
  drawBossHudBar,
  formatChargeTargetSummary,
  formatInterruptInstruction,
  getBossPresentationMeta,
  getCounterElement,
  getElementCounterLabel,
  resolveBossHudLayout,
  resolveBossUltimateDisplayName,
  type BossStageHudView,
} from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS } from '../src/render/coords';
import * as paletteModule from '../src/render/palette';
import { PALETTE } from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import { createRun, type BossSimEvent, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';
import { decideBossBattleAction } from '../tools/playtest/boss-capture';
import { BattleUiMirror } from '../tools/playtest/strategy';

interface TextDraw { readonly text: string; readonly x: number; readonly y: number; readonly font: string }
interface MockCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: TextDraw[];
  readonly fonts: string[];
  readonly colors: string[];
  readonly scales: Array<{ readonly sx: number; readonly sy: number }>;
  readonly arcs: Array<{ readonly cx: number; readonly cy: number; readonly r: number }>;
  measureCalls: number;
  saveDepth: number;
  minSaveDepth: number;
  minX: number; maxX: number; minY: number; maxY: number;
}

function createMockCanvas(): MockCanvas {
  const texts: TextDraw[] = []; const fonts: string[] = []; const colors: string[] = [];
  const scales: Array<{ readonly sx: number; readonly sy: number }> = [];
  const arcs: Array<{ readonly cx: number; readonly cy: number; readonly r: number }> = [];
  const stack: Array<{ tx: number; ty: number; font: string }> = [];
  let tx = 0; let ty = 0; let font = '12px sans-serif'; let fillStyle = '#0E1422'; let strokeStyle = '#0E1422';
  const rec: MockCanvas = {
    ctx: null as unknown as CanvasRenderingContext2D,
    texts, fonts, colors, scales, arcs, measureCalls: 0, saveDepth: 0, minSaveDepth: 0,
    minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity,
  };
  const pt = (x: number, y: number): void => {
    const gx = x + tx; const gy = y + ty;
    if (gx < rec.minX) rec.minX = gx; if (gx > rec.maxX) rec.maxX = gx;
    if (gy < rec.minY) rec.minY = gy; if (gy > rec.maxY) rec.maxY = gy;
  };
  const rect = (x: number, y: number, w: number, h: number): void => { pt(x, y); pt(x + w, y + h); };
  const noop = (): void => {};
  const grad = { addColorStop: noop };
  const raw = {
    get font() { return font; }, set font(v: string) { font = v; fonts.push(v); },
    textAlign: 'left', textBaseline: 'middle', lineWidth: 1, lineJoin: 'miter', lineCap: 'butt', miterLimit: 10, globalAlpha: 1,
    get fillStyle() { return fillStyle; }, set fillStyle(v: string) { fillStyle = v; if (typeof v === 'string') colors.push(v); },
    get strokeStyle() { return strokeStyle; }, set strokeStyle(v: string) { strokeStyle = v; if (typeof v === 'string') colors.push(v); },
    save: () => { rec.saveDepth += 1; stack.push({ tx, ty, font }); },
    restore: () => {
      rec.saveDepth -= 1; if (rec.saveDepth < rec.minSaveDepth) rec.minSaveDepth = rec.saveDepth;
      const p = stack.pop(); if (p) { tx = p.tx; ty = p.ty; font = p.font; }
    },
    translate: (dx: number, dy: number) => { tx += dx; ty += dy; },
    scale: (sx: number, sy: number) => { scales.push({ sx, sy }); },
    rotate: noop, beginPath: noop, closePath: noop, clip: noop, fill: noop, stroke: noop,
    setLineDash: noop, strokeText: noop, drawImage: noop, clearRect: noop, setTransform: noop,
    createLinearGradient: () => grad, createRadialGradient: () => grad,
    moveTo: pt, lineTo: pt,
    bezierCurveTo: (_1: number, _2: number, _3: number, _4: number, x: number, y: number) => pt(x, y),
    quadraticCurveTo: (_1: number, _2: number, x: number, y: number) => pt(x, y),
    arc: (cx: number, cy: number, r: number) => { arcs.push({ cx: cx + tx, cy: cy + ty, r }); pt(cx - r, cy - r); pt(cx + r, cy + r); },
    ellipse: (cx: number, cy: number, rx: number, ry: number) => { pt(cx - rx, cy - ry); pt(cx + rx, cy + ry); },
    rect, fillRect: rect, strokeRect: rect,
    measureText: (text: string) => {
      rec.measureCalls += 1;
      let width = 0; for (let i = 0; i < text.length; i += 1) width += text.charCodeAt(i) > 0x2e7f ? 12 : 7.2;
      return { width };
    },
    fillText: (text: string, x: number, y: number) => { texts.push({ text, x: x + tx, y: y + ty, font }); },
  };
  (rec as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return rec;
}

function makeAbyssHudView(overrides: Partial<BossStageHudView> = {}): BossStageHudView {
  return {
    archetypeId: 'f3_abyss', bossName: '渊蚀兽', bossTitle: '渊蚀守坛', clan: 'corrode', element: 'water',
    hp: 96, maxHp: 140, shield: 25, phase: 1, maxPhases: 2, phaseTitle: '渊潮凝盾', phaseThresholdsBp: [5000],
    weakness: 2, enrageStacks: 0, effectiveHostility: 15, intentSummary: null,
    charge: { ultimateId: 'abyss_deluge', ultimateName: '渊潮覆坛', element: 'water', remainingTurns: 1, interruptLabel: '打断：击破护盾', targetSummary: '全阵', estimatedPower: 26 },
    ...overrides,
  };
}

function makeBossRunFixture(overrides?: {
  readonly bossHp?: number; readonly bossShield?: number; readonly bossWeakness?: number;
  readonly bossStatuses?: readonly { readonly id: string; readonly stacks: number; readonly duration: number }[];
  readonly addHp?: number; readonly brokenEnemyUids?: readonly string[];
  readonly charging?: boolean; readonly intentEstDmg?: number;
}): RunState {
  const base = createRun(42, {
    starterParty: [{ speciesId: 'corrode_rust' }, { speciesId: 'echo_eave' }],
    content: CONTENT_PACK,
  });
  const baseUnit = base.party.members[0]!;
  const boss = {
    ...baseUnit, uid: 'foe_boss', speciesId: 'corrode_abyss', clan: 'corrode' as const, element: 'water' as const,
    skillIds: ['corrode_spore', 'corrode_miasma', 'corrode_seep'],
    row: 'front' as const, hp: overrides?.bossHp ?? 96, maxHp: 140, shield: overrides?.bossShield ?? 25,
    weakness: overrides?.bossWeakness ?? 2, statuses: [...(overrides?.bossStatuses ?? [])],
  };
  const add = {
    ...baseUnit, uid: 'foe_add', speciesId: 'corrode_rust', clan: 'corrode' as const, element: 'earth' as const,
    row: 'back' as const, hp: overrides?.addHp ?? 45, maxHp: 60, shield: 8, weakness: 0, statuses: [],
  };
  return {
    ...base, floor: 3, phase: 'battle',
    battle: {
      encounterId: 'enc_f3_boss', turn: 2, awaitingAction: 'player', enemies: [boss, add],
      enemyIntents: overrides?.intentEstDmg !== undefined
        ? [{ actorUid: 'foe_boss', skillId: 'abyss_deluge', targetSide: 'player', targetRow: 'all', estimatedDamage: overrides.intentEstDmg }]
        : [],
      enemyShieldBroken: (overrides?.brokenEnemyUids?.length ?? 0) > 0,
      ...(overrides?.brokenEnemyUids !== undefined ? { brokenEnemyUids: overrides.brokenEnemyUids } : {}),
      enemyAdvantageHits: 0, skillCooldowns: {}, pactTargetUid: 'foe_boss',
      pactAttempts: 0, maxPactAttempts: 2, enemyEnrageStacks: 0,
      pactFactors: {
        weakness: boss.weakness, sameClanCount: 1, hostility: 10, chanceBp: 4800,
        breakdown: { baseBp: 2500, weaknessBp: 1600, sameClanBp: 800, hostilityPenaltyBp: 500 },
        bondCondition: { kind: 'min_weakness', value: 3 }, conditionMet: boss.weakness >= 3,
      },
      isBoss: true,
      bossState: {
        archetypeId: 'f3_abyss', bossUid: 'foe_boss', phase: 1, maxPhases: 2, phaseThresholdsBp: [5000],
        turnsSinceCharge: 0, summonCount: 0,
        charge: overrides?.charging === false ? null : {
          ultimateId: 'abyss_deluge', element: 'water', targetRow: 'all', basePower: 44, pierceShield: false,
          remainingTurns: 1, totalTurns: 1, interruptKinds: ['shield_break'],
          backlashDamageBp: 800, backlashWeakness: 2, backlashVulnerable: 1,
        },
      },
    },
  };
}

function assertArtCompliance(rec: MockCanvas): void {
  expect(rec.saveDepth).toBe(0); expect(rec.minSaveDepth).toBe(0);
  for (const f of rec.fonts) {
    const m = /(?:^|\s)(\d+(?:\.\d+)?)px/i.exec(f);
    expect(m, `Font missing px size: ${f}`).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThanOrEqual(12);
  }
  for (const c of rec.colors) {
    const norm = c.trim().toLowerCase();
    expect(['#000000', '#ffffff', 'rgb(0, 0, 0)', 'rgb(255, 255, 255)']).not.toContain(norm);
  }
}

describe('Boss Stage Presentation (`f3_abyss`, `f3_kiln`, & `f3_fume` Floor 3 bosses)', () => {
  it('exposes f3_abyss, f3_kiln, f3_fume, and f5_warden_brazier catalog metadata with safe fallback for unknown archetypeIds', () => {
    expect(Object.keys(BOSS_PRESENTATION_CATALOG)).toEqual(['f3_abyss', 'f3_kiln', 'f3_fume', 'f5_warden_brazier', 'f5_abyss_fume']);
    const p1 = getBossPresentationMeta('f3_abyss', 1, 'abyss_deluge', 'water');
    const p2 = getBossPresentationMeta('f3_abyss', 2, 'abyss_deluge', 'water');
    expect(p1).toMatchObject({ bossTitle: '渊蚀守坛', bossName: '渊蚀兽', phaseTitle: '渊潮凝盾', ultimateName: '渊潮覆坛', elementCounterLabel: '惧土' });
    expect(p2.phaseTitle).toBe('浊渊唤潮');

    const k1 = getBossPresentationMeta('f3_kiln', 1, 'kiln_inferno', 'earth');
    const k2 = getBossPresentationMeta('f3_kiln', 2, 'kiln_inferno', 'fire');
    expect(k1).toMatchObject({
      archetypeId: 'f3_kiln',
      floor: 3,
      bossTitle: '古窑残主',
      bossName: '窑烬兽',
      entranceSubtitleTag: '第 3 层 · 古窑残主',
      phaseTitle: '古窑封土',
      ultimateName: '窑烬焚坛',
      elementCounterLabel: '惧木',
    });
    expect(k1.warningSummary).toContain('半血转火');
    expect(k1.warningSummary).toContain('窑烬焚坛');
    expect(k2).toMatchObject({ phaseTitle: '开窑焚火', ultimateName: '窑烬焚坛', elementCounterLabel: '惧水' });

    const f1 = getBossPresentationMeta('f3_fume', 1, 'fume_blight', 'fire');
    const f2 = getBossPresentationMeta('f3_fume', 2, 'fume_blight', 'fire');
    expect(f1).toMatchObject({
      archetypeId: 'f3_fume',
      floor: 3,
      bossTitle: '赤瘴荆坛',
      bossName: '瘴蚀兽',
      entranceSubtitleTag: '第 3 层 · 赤瘴荆坛',
      phaseTitle: '赤瘴布阵',
      ultimateName: '赤瘴狙阵',
      elementCounterLabel: '惧水',
    });
    expect(f2).toMatchObject({
      archetypeId: 'f3_fume',
      floor: 3,
      bossTitle: '赤瘴荆坛',
      bossName: '瘴蚀兽',
      phaseTitle: '焦瘴合围',
      ultimateName: '焦瘴覆阵',
      elementCounterLabel: '惧水',
    });
    expect(resolveBossUltimateDisplayName('abyss_deluge')).toBe('渊潮覆坛');
    expect(resolveBossUltimateDisplayName('kiln_inferno')).toBe('窑烬焚坛');
    expect(resolveBossUltimateDisplayName('fume_blight')).toBe('赤瘴狙阵');
    expect(resolveBossUltimateDisplayName('fume_blight', 2)).toBe('焦瘴覆阵');

    expect(getCounterElement('water')).toBe('earth');
    expect(getElementCounterLabel('water')).toBe('惧土');
    expect(formatChargeTargetSummary('all')).toBe('全阵');
    expect(formatChargeTargetSummary('back')).toBe('后排');
    expect(formatInterruptInstruction(['shield_break'], 'water')).toBe('打断：击破护盾');
    expect(formatInterruptInstruction(['counter_element', 'min_weakness', 'charge_lock'], 'earth', 2)).toBe('任一打断：木行命中 或 施弱至≥2 或 施加封能');
    expect(formatInterruptInstruction(['counter_element', 'min_weakness', 'charge_lock'], 'fire', 2)).toBe('任一打断：水行命中 或 施弱至≥2 或 施加封能');
    expect(formatInterruptInstruction(['clear_adds', 'min_weakness', 'charge_lock'], 'fire', 2)).toBe('任一打断：清除护卫 或 施弱至≥2 或 施加封能');
    const fb = getBossPresentationMeta('unknown_boss', 2, 'unknown_ult', 'fire');
    expect(fb.bossTitle.length).toBeGreaterThan(0);
    expect(fb.elementCounterLabel).toBe('惧水');
  });

  it('resolves y=102 HUD layout, statuses, target marker, stat priority, shield chip, phase total, and 50% notch with 0 steady-state measureText', () => {
    expect(resolveBossHudLayout(1280)).toMatchObject({ x: 240, y: 102, width: 700, chargeStripY: 158 });
    expect(resolveBossHudLayout(1024)).toMatchObject({ x: 220, y: 102, width: 600, chargeStripY: 158 });

    const view = makeAbyssHudView({
      effectiveHostility: 80,
      statuses: [{ id: 'vulnerable', label: '易伤', stacks: 1 }, { id: 'charge_lock', label: '封能', stacks: 1 }],
      isSelectedTarget: true,
    });
    for (const [vw, maxRight] of [[1280, 1060], [1024, 842]] as const) {
      const rec = createMockCanvas();
      drawBossHudBar(rec.ctx, view, 0.4, false, vw);
      expect(rec.minY).toBeGreaterThanOrEqual(102);
      expect(rec.maxX).toBeLessThan(maxRight);

      const labels = rec.texts.map((t) => t.text);
      expect(labels).toContain('Ⅰ/Ⅱ');
      expect(labels).toContain('惧土');
      expect(labels).toContain('50%');
      expect(labels).toContain('易伤×1');
      expect(labels).toContain('封能×1');
      expect(labels.some((s) => s.includes('◎'))).toBe(true);
      expect(labels.some((s) => s.includes('气血 96/140'))).toBe(true);
      expect(labels.some((s) => s.includes('盾 +25'))).toBe(true);
      expect(labels.some((s) => s.includes('虚弱 2/5'))).toBe(true);
      expect(labels.some((s) => s.includes('渊潮覆坛') && s.includes('预计 26 伤'))).toBe(true);
      expect(labels).toContain('打断：击破护盾（余 25）');
      expect(rec.texts.find((t) => t.text.includes('气血'))!.y - rec.texts.find((t) => t.text === '惧土')!.y).toBeGreaterThanOrEqual(14);
      assertArtCompliance(rec);

      const afterFrame1 = rec.measureCalls;
      for (let f = 2; f <= 5; f += 1) drawBossHudBar(rec.ctx, view, 0.4 + f * 0.016, false, vw);
      expect(rec.measureCalls).toBe(afterFrame1);
    }

    // Narrow bar priority: drops 敌意 before ever dropping 盾 +25; remainingTurns=0 shows 本回合释放
    const narrow = createMockCanvas();
    drawBossHudBar(narrow.ctx, makeAbyssHudView({
      effectiveHostility: 80,
      charge: { ultimateId: 'abyss_deluge', ultimateName: '渊潮覆坛', element: 'water', remainingTurns: 0, interruptLabel: '打断：击破护盾', targetSummary: '全阵', estimatedPower: 26 },
    }), 0.2, true, 520);
    const nLabels = narrow.texts.map((t) => t.text);
    expect(nLabels.some((s) => s.includes('盾 +25'))).toBe(true);
    expect(nLabels.some((s) => s.includes('本回合释放') && !s.includes('剩余 0'))).toBe(true);
  });

  it('anchors entrance warning banner cleanly below arrive tablet and above binding bar at 1280x720 and 1024x640', () => {
    for (const arch of ['f3_abyss', 'f3_kiln', 'f3_fume', 'f5_warden_brazier'] as const) {
      const rec1280 = createMockCanvas();
      drawBossEntranceWarning(rec1280.ctx, arch, 0.5, false, 1280, 720);
      expect(rec1280.minY).toBeGreaterThanOrEqual(324);
      // Strictly above drawTargetLockPill (actual pillY = 397 at 1280x720) & binding dock (Y >= 424)
      expect(rec1280.maxY).toBeLessThanOrEqual(396);
      assertArtCompliance(rec1280);

      const rec1024 = createMockCanvas();
      drawBossEntranceWarning(rec1024.ctx, arch, 0.5, false, 1024, 640);
      expect(rec1024.minY).toBeGreaterThanOrEqual(312);
      expect(rec1024.maxY).toBeLessThanOrEqual(386);
      assertArtCompliance(rec1024);
    }

    const recAbyss = createMockCanvas();
    drawBossEntranceWarning(recAbyss.ctx, 'f3_abyss', 0.5, false, 1280, 720);
    expect(recAbyss.texts.some((t) => t.text.includes('渊潮覆坛'))).toBe(true);
    const recBrazier = createMockCanvas();
    drawBossEntranceWarning(recBrazier.ctx, 'f5_warden_brazier', 0.5, false, 1280, 720);
    expect(recBrazier.texts.some((t) => t.text.includes('第 5 层 · 镇渊古炉'))).toBe(true);
    expect(recBrazier.texts.some((t) => t.text.includes('金→火→土三阶熔变'))).toBe(true);
  });

  it('runs all 5 live BossStageDirector ceremonies with interrupt 易伤 +1 and responsive burst coordinates', () => {
    const triggerCombat = (dir: BossStageDirector): void => {
      dir.triggerPhaseChange({ fromPhase: 1, toPhase: 2, phaseTitle: '浊渊唤潮', detailTag: '护盾 +18 · 速度 +1', viewportWidth: 1024, viewportHeight: 640, seed: 7 });
      dir.triggerSummonArrival({ speciesName: '淤蚀兽', slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[0] });
      dir.triggerChargeInterrupt({ ultimateName: '渊潮覆坛', selfDamage: 12, vulnerableApplied: 1, bossPos: BATTLE_STAGE_SLOTS.foeFront, seed: 11 });
      dir.triggerUltimateUnleashed({ archetypeId: 'f3_abyss', ultimateId: 'abyss_deluge', element: 'water', totalDamage: 38, targetsHit: 2 });
    };
    const triggerDefeat = (dir: BossStageDirector): void => {
      dir.triggerBossDefeated({ isFinalBoss: false, outcome: 'slain', bossName: '渊蚀守坛 · 渊蚀兽', rewardSummary: '全队回血 +24 · 获赠「蚀甲残印」', viewportWidth: 1024, viewportHeight: 640 });
    };

    const normal = new BossStageDirector();
    const recCombat = createMockCanvas();
    triggerCombat(normal);
    expect(normal.isActive()).toBe(true);
    expect(normal.getActiveShardCount()).toBeGreaterThan(0);
    normal.update(80);
    expect(Math.hypot(normal.getShakeOffset().x, normal.getShakeOffset().y)).toBeGreaterThan(0);
    normal.drawOverlay(recCombat.ctx, 1024, 640);
    const combatTexts = recCombat.texts.map((t) => t.text).join(' | ');
    expect(combatTexts).toContain('浊渊唤潮');
    expect(combatTexts).toContain('淤蚀兽');
    expect(combatTexts).toContain('打断成功 · 反噬 -12 · 易伤 +1');
    expect(combatTexts).toContain('绝技倾泻');
    assertArtCompliance(recCombat);

    // Defeat ceremony clears phase banner unconditionally so victory plaque never overlaps phase plaque
    const recDefeat = createMockCanvas();
    triggerDefeat(normal);
    normal.update(80);
    normal.drawOverlay(recDefeat.ctx, 1024, 640);
    const defeatTexts = recDefeat.texts.map((t) => t.text).join(' | ');
    expect(defeatTexts).toContain('镇守伏诛');
    expect(defeatTexts).not.toContain('浊渊唤潮');
    assertArtCompliance(recDefeat);
    normal.update(2000);
    expect(normal.isActive()).toBe(false);

    const stim = new BossStageDirector({ reducedStimulus: true });
    triggerCombat(stim);
    triggerDefeat(stim);
    expect(stim.getActiveShardCount()).toBeLessThanOrEqual(6);
    stim.update(60);
    expect(Math.abs(stim.getShakeOffset().x)).toBeLessThanOrEqual(1);
    expect(Math.abs(stim.getShakeOffset().y)).toBeLessThanOrEqual(1);

    const red = new BossStageDirector({ reducedMotion: true });
    triggerCombat(red);
    triggerDefeat(red);
    expect(red.getActiveShardCount()).toBe(0);
    red.update(60);
    expect(red.getShakeOffset()).toEqual({ x: 0, y: 0 });
    red.reset();
    expect(red.isActive()).toBe(false);
  });

  it('enforces zero animated withAlpha(), clean liveAdapter projection (statuses, target, intent dmg, whispers, relic name), and P1-1 charging coach', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      const rec = createMockCanvas();
      const dir = new BossStageDirector();
      dir.triggerPhaseChange({ fromPhase: 1, toPhase: 2, phaseTitle: '浊渊唤潮', detailTag: '护盾 +18' });
      dir.triggerUltimateUnleashed({ archetypeId: 'f3_abyss', ultimateId: 'abyss_deluge', element: 'water', totalDamage: 30, targetsHit: 1 });
      dir.update(50);
      drawBossHudBar(rec.ctx, makeAbyssHudView(), 1.2, false, 1280);
      drawBossEntranceWarning(rec.ctx, 'f3_abyss', 1.2, false, 1280, 720);
      dir.drawOverlay(rec.ctx, 1280, 720);
      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
    expect(findForbiddenTerm(fs.readFileSync(path.resolve(process.cwd(), 'src/render/bossStage.ts'), 'utf8'))).toBeNull();

    const state = makeBossRunFixture({
      bossShield: 25, bossWeakness: 3, brokenEnemyUids: ['foe_boss'], intentEstDmg: 26,
      bossStatuses: [{ id: 'vulnerable', stacks: 1, duration: 2 }, { id: 'charge_lock', stacks: 1, duration: 1 }],
    });
    const vmBossSel = projectRunStateToViewModel(state, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    const bs = vmBossSel.battle?.bossStage;
    expect(bs?.isSelectedTarget).toBe(true);
    expect(bs?.charge?.estimatedPower).toBe(26);
    expect(bs?.statuses?.map((s) => `${s.id}:${s.label}:${s.stacks}`)).toEqual(['vulnerable:易伤:1', 'charge_lock:封能:1']);
    const vmAddSel = projectRunStateToViewModel(state, { content: CONTENT_PACK, selectedTargetIndex: 1 });
    expect(vmAddSel.battle?.bossStage?.isSelectedTarget).toBe(false);

    // [P1-1] Charging boss overrides brokenEnemyUids + high weakness — NEVER says 破盾契机
    const chargeHint = resolveBossBattleTacticalHint(state, vmBossSel, CONTENT_PACK);
    expect(chargeHint?.stepTag).toBe('蓄力打断');
    expect(chargeHint?.text).toContain('25');
    expect(chargeHint?.stepTag).not.toBe('破盾契机');

    // Whispers: interrupt includes 易伤 +1, phase2+summon combined, boss_defeated names real relic
    const sampleRelic = CONTENT_PACK.relics[0]!;
    const intVm = projectRunStateToViewModel({
      ...state,
      lastEvents: [{ type: 'boss_charge_interrupted', bossUid: 'foe_boss', ultimateId: 'abyss_deluge', reason: 'shield_break', selfDamage: 12, weaknessApplied: 2, vulnerableApplied: 1 } satisfies BossSimEvent],
    }, { content: CONTENT_PACK });
    expect(intVm.latestEventLine).toContain('易伤 +1');

    const comboVm = projectRunStateToViewModel({
      ...state,
      lastEvents: [
        { type: 'boss_phase_changed', bossUid: 'foe_boss', archetypeId: 'f3_abyss', fromPhase: 1, toPhase: 2, shieldGained: 18, spdDelta: 1 },
        { type: 'boss_summoned', bossUid: 'foe_boss', summonedUid: 'add2', speciesId: 'corrode_silt', row: 'back', scaleBp: 7200 },
      ],
    }, { content: CONTENT_PACK });
    expect(comboVm.latestEventLine).toContain('浊渊唤潮');
    expect(comboVm.latestEventLine).toContain('淤蚀兽');
    expect(findForbiddenTerm(comboVm.latestEventLine!)).toBeNull();

    // Also verify Priority 3 guard: brokenEnemyUids with fresh shield (not charging) NEVER shows 破盾契机
    const nonChargeFreshShield = makeBossRunFixture({ bossShield: 18, bossWeakness: 3, brokenEnemyUids: ['foe_boss'], charging: false });
    const nonChargeVm = projectRunStateToViewModel(nonChargeFreshShield, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    expect(resolveBossBattleTacticalHint(nonChargeFreshShield, nonChargeVm, CONTENT_PACK)?.stepTag).not.toBe('破盾契机');

    const defeatVm = projectRunStateToViewModel({
      ...state, phase: 'explore', battle: null, relics: [{ id: sampleRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
      lastEvents: [{ type: 'boss_defeated', bossUid: 'foe_boss', archetypeId: 'f3_abyss', floor: 3, finalPhase: 2, outcome: 'slain', partyHealAmount: 24, relicRewardGranted: true, relicId: sampleRelic.id }],
    }, { content: CONTENT_PACK });
    expect(defeatVm.latestEventLine).toContain(`获赠「${sampleRelic.name}」`);
  });

  it('fixes P0-1 promoted living add plate, P1-3 defeat persistence/gameover redraw/deferred cues, P2 audio, and P1-6 bench guard', () => {
    interface SceneAccess {
      bossStageDirector: BossStageDirector; currentVm: UiViewModel;
      relicToast: { readonly id: string; readonly name: string } | null;
      battleEntrance: { start(o: unknown): void; isActive(): boolean };
      pendingBattleStartFeedback: unknown;
      audio: { playCue(cue: string, opts?: unknown): void };
      renderBattleStage(ctx: CanvasRenderingContext2D, battle: BattleView, w: number, h: number): void;
      updatePresentationState(input: unknown, prev: RunState, next: RunState, prevBattle: BattleView | null): void;
      triggerFeedbackForStep(state: RunState, vm: UiViewModel, prevBattle: BattleView | null, flush?: boolean): void;
      redrawStage(): void; update(t: number, dt: number): void; dispose(): void;
    }

    const scene = new ExploreScene() as unknown as SceneAccess;
    try {
      // [P0-1] Dead boss (hp=0) + living add (corrode_rust, hp=45) -> draws enemy plate for promoted add, skips boss bar
      const deadBossVm = projectRunStateToViewModel(makeBossRunFixture({ bossHp: 0, bossShield: 0, addHp: 45, charging: false }), { content: CONTENT_PACK });
      expect(deadBossVm.battle?.bossStage?.hp).toBe(0);
      const recAdd = createMockCanvas();
      scene.renderBattleStage(recAdd.ctx, deadBossVm.battle!, 1280, 720);
      const addTexts = recAdd.texts.map((t) => t.text).join(' | ');
      expect(addTexts).toContain('锈蚀兽');
      expect(addTexts).not.toContain('渊蚀守坛');

      // [P0-1b] Final-kill outro (boss & add both hp=0 -> primaryFoe.isBoss===true) STILL draws boss bar draining to 0
      const finalKillVm = projectRunStateToViewModel(makeBossRunFixture({ bossHp: 0, bossShield: 0, addHp: 0, charging: false }), { content: CONTENT_PACK });
      const recOutro = createMockCanvas();
      scene.renderBattleStage(recOutro.ctx, finalKillVm.battle!, 1280, 720);
      expect(recOutro.texts.some((t) => t.text.includes('气血 0/140'))).toBe(true);

      // [P1-3a] boss_defeated sets relicToast AND survives subsequent explore->explore move
      const sampleRelic = CONTENT_PACK.relics[0]!;
      const prevBattleState = makeBossRunFixture({ bossHp: 10, addHp: 0, charging: false });
      const postDefeatState: RunState = {
        ...prevBattleState, phase: 'explore', battle: null,
        relics: [...prevBattleState.relics, { id: sampleRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
        lastEvents: [{ type: 'boss_defeated', bossUid: 'foe_boss', archetypeId: 'f3_abyss', floor: 3, finalPhase: 2, outcome: 'slain', partyHealAmount: 24, relicRewardGranted: true, relicId: sampleRelic.id }],
      };
      const postDefeatVm = projectRunStateToViewModel(postDefeatState, { content: CONTENT_PACK });
      scene.updatePresentationState({ type: 'use_skill', skillIndex: 0 }, prevBattleState, postDefeatState, deadBossVm.battle);
      scene.triggerFeedbackForStep(postDefeatState, postDefeatVm, deadBossVm.battle);
      expect(scene.relicToast?.id).toBe(sampleRelic.id);
      expect(scene.bossStageDirector.isActive()).toBe(true);
      scene.updatePresentationState({ type: 'move', dir: 'right' }, postDefeatState, { ...postDefeatState, tick: postDefeatState.tick + 1, lastEvents: [] }, null);
      expect(scene.bossStageDirector.isActive()).toBe(true);

      // [P1-3b] Lethal abyss_deluge on gameover still redraws while bossStageDirector is active
      scene.currentVm = { ...postDefeatVm, phase: 'gameover' };
      scene.bossStageDirector.triggerUltimateUnleashed({ archetypeId: 'f3_abyss', ultimateId: 'abyss_deluge', element: 'water', totalDamage: 90, targetsHit: 2 });
      const redrawSpy = vi.spyOn(scene, 'redrawStage');
      scene.update(1000, 16.67);
      expect(redrawSpy).toHaveBeenCalled();
      redrawSpy.mockRestore();

      // [P1-3c] boss_phase_changed during battleEntrance alert is deferred until flush; [P2] boss-gong dedup & summon unit-swap
      scene.bossStageDirector.reset();
      scene.battleEntrance.start({ isBoss: true, reducedMotion: false, enemyWorldPos: { x: 2, y: 2 }, playerWorldPos: { x: 1, y: 2 }, seed: 1 });
      const comboState: RunState = {
        ...prevBattleState,
        lastEvents: [
          { type: 'boss_phase_changed', bossUid: 'foe_boss', archetypeId: 'f3_abyss', fromPhase: 1, toPhase: 2, shieldGained: 18, spdDelta: 1 },
          { type: 'boss_charge_started', bossUid: 'foe_boss', ultimateId: 'abyss_deluge', element: 'water', remainingTurns: 1, shieldGained: 25, interruptKinds: ['shield_break'] },
          { type: 'boss_summoned', bossUid: 'foe_boss', summonedUid: 'add2', speciesId: 'corrode_silt', row: 'back', scaleBp: 7200 },
        ],
      };
      const comboVm = projectRunStateToViewModel(comboState, { content: CONTENT_PACK });
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      scene.triggerFeedbackForStep(comboState, comboVm, null, false);
      expect(scene.bossStageDirector.isActive()).toBe(false);
      expect(scene.pendingBattleStartFeedback).not.toBeNull();
      scene.triggerFeedbackForStep(comboState, comboVm, null, true);
      expect(scene.bossStageDirector.isActive()).toBe(true);
      expect(cueSpy.mock.calls.filter(([c]) => c === 'boss-gong')).toHaveLength(1);
      expect(cueSpy.mock.calls.some(([c]) => c === 'unit-swap')).toBe(true);
      cueSpy.mockRestore();
    } finally {
      scene.dispose();
    }

    // [P1-6] decideBossBattleAction throws cleanly when active is fainted and no living bench exists
    const base = makeBossRunFixture();
    const deadParty: RunState = { ...base, party: { ...base.party, members: base.party.members.map((m) => ({ ...m, hp: 0 })) } };
    expect(() => decideBossBattleAction(deadParty, new BattleUiMirror())).toThrow();

    // [P1-2] 1-turn charge must NOT bait switching to bench breaker; ember_kiln Fire skill must NOT be mislabeled 克制技 vs Water
    const oneTurnBait: RunState = {
      ...base,
      party: {
        ...base.party,
        members: [
          { ...base.party.members[0]!, speciesId: 'echo_eave', element: 'metal', skillIds: ['echo_bell', 'echo_wind', 'echo_shatter'], hp: 80, maxHp: 84 },
          { ...base.party.members[1]!, speciesId: 'corrode_rust', element: 'metal', skillIds: ['corrode_rend', 'corrode_dissolve', 'uni_iron_break'], hp: 100, maxHp: 106 },
        ],
      },
    };
    const baitVm = projectRunStateToViewModel(oneTurnBait, { content: CONTENT_PACK });
    const baitHint = resolveBossBattleTacticalHint(oneTurnBait, baitVm, CONTENT_PACK);
    expect(baitHint?.stepTag).toBe('蓄力打断');
    expect(baitHint?.text).not.toContain('切出');

    const kilnState: RunState = {
      ...base,
      party: {
        ...base.party,
        members: [
          { ...base.party.members[0]!, speciesId: 'ember_kiln', element: 'earth', skillIds: ['ember_kindle', 'ember_flare', 'ember_pyre'], hp: 90, maxHp: 90, charge: 0 },
        ],
      },
    };
    const kilnVm = projectRunStateToViewModel(kilnState, { content: CONTENT_PACK });
    const kilnHint = resolveBossBattleTacticalHint(kilnState, kilnVm, CONTENT_PACK);
    expect(kilnHint?.text).not.toContain('挑灯引薪');

    // [P1-3] Switch forecast defers release-turn abyss_deluge AFTER switch_active and includes corrode EOT (detects lethal switch-in)
    const lethalSwitchState: RunState = {
      ...base,
      party: {
        ...base.party,
        members: [
          { ...base.party.members[0]!, speciesId: 'seal_stele', element: 'earth', spd: 8, hp: 90, maxHp: 110, shield: 0 },
          { ...base.party.members[1]!, speciesId: 'echo_eave', element: 'metal', spd: 14, hp: 26, maxHp: 84, def: 9, shield: 0 },
        ],
      },
      battle: {
        ...base.battle!,
        enemies: [
          { ...base.battle!.enemies[0]!, spd: 15, atk: 11, powerScaleBp: 5900, hp: 59, maxHp: 59, shield: 24, weakness: 0, statuses: [] },
        ],
        enemyIntents: [
          { actorUid: 'foe_boss', skillId: 'abyss_deluge', targetSide: 'player', targetRow: 'all', estimatedDamage: 27 },
        ],
        bossState: {
          ...base.battle!.bossState!,
          charge: {
            ...base.battle!.bossState!.charge!,
            applyCorrode: 2,
            applyWeakness: 1,
          },
        },
      },
    };
    const lethalVm = projectRunStateToViewModel(lethalSwitchState, { content: CONTENT_PACK });
    const benchSwitch = lethalVm.party[1]?.switchForecast;
    expect(benchSwitch).toBeDefined();
    expect(benchSwitch!.estimatedNetDamage).toBeGreaterThanOrEqual(26);
    expect(benchSwitch!.lethalRisk).toBe(true);
  });

  it('[SpotCheck Repro F2/F3/F4/F5] deferred turnOrder, 0-shield-dmg coach guard, on_enter interrupt switch forecast, Chinese ultimate name & synced unleash ceremony', () => {
    const base = makeBossRunFixture({
      bossHp: 59,
      bossShield: 24,
      intentEstDmg: 27,
      charging: true,
    });
    // [F2] On remainingTurns === 1, slower ally (SPD 11) appears BEFORE deferred boss (SPD 15) in turnOrder!
    const turnOrderState: RunState = {
      ...base,
      party: {
        ...base.party,
        members: base.party.members.map((m, idx) =>
          idx === 0 ? { ...m, speciesId: 'corrode_rust', spd: 11, hp: 90, maxHp: 106 } : m,
        ),
      },
      battle: {
        ...base.battle!,
        enemies: base.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, spd: 15, hp: 59, maxHp: 59, shield: 24 } : { ...e, spd: 12, hp: 40 },
        ),
      },
    };
    const turnOrderVm = projectRunStateToViewModel(turnOrderState, { content: CONTENT_PACK });
    const turnOrderList = turnOrderVm.battle!.turnOrder ?? [];
    const orderIds = turnOrderList.map((s) => s.instanceId);
    expect(orderIds[orderIds.length - 1]).toBe('foe_boss');
    expect(turnOrderList[orderIds.length - 1]?.isBossUltimateDeferred).toBe(true);

    // [F5a] EnemyIntentView.skillName resolves boss ultimate to Chinese '渊潮覆坛', NEVER raw 'abyss_deluge'
    const bossIntentView = (turnOrderVm.battle!.enemyIntents ?? []).find((i) => i.actorUid === 'foe_boss');
    expect(bossIntentView?.skillName).toBe('渊潮覆坛');

    // [F3a] Coach MUST NOT recommend echo_shatter when boss has 0 echo stacks
    const echoZeroState: RunState = {
      ...base,
      party: {
        ...base.party,
        members: [
          {
            ...base.party.members[0]!,
            speciesId: 'echo_eave',
            element: 'metal',
            clan: 'echo',
            skillIds: ['echo_bell', 'echo_shatter', 'echo_wind'],
            charge: 2,
            hp: 84,
            maxHp: 84,
          },
        ],
      },
      battle: {
        ...base.battle!,
        enemies: [{ ...base.battle!.enemies[0]!, shield: 24, statuses: [] }],
      },
    };
    const echoZeroVm = projectRunStateToViewModel(echoZeroState, { content: CONTENT_PACK });
    const echoZeroHint = resolveBossBattleTacticalHint(echoZeroState, echoZeroVm, CONTENT_PACK);
    expect(echoZeroHint?.text).not.toContain('余音震律');

    // [F3b] Coach MUST NOT recommend pierceShield ember_furnace to "压盾破防"
    const furnaceState: RunState = {
      ...base,
      party: {
        ...base.party,
        members: [
          {
            ...base.party.members[0]!,
            speciesId: 'ember_kiln',
            element: 'earth',
            clan: 'ember',
            skillIds: ['ember_kindle', 'ember_furnace', 'ember_pyre'],
            charge: 4,
            hp: 90,
            maxHp: 90,
          },
        ],
      },
      battle: {
        ...base.battle!,
        enemies: [{ ...base.battle!.enemies[0]!, shield: 24, statuses: [] }],
      },
    };
    const furnaceVm = projectRunStateToViewModel(furnaceState, { content: CONTENT_PACK });
    const furnaceHint = resolveBossBattleTacticalHint(furnaceState, furnaceVm, CONTENT_PACK);
    expect(furnaceHint?.text).not.toContain('开窑焚夜');

    // [F4] Switching in ember_forge (on_enter ember_quench strips 10 shield) breaks boss's 10 shield -> interrupts abyss_deluge -> 0 boss damage & lethalRisk: false!
    const forgeInterruptState: RunState = {
      ...base,
      party: {
        ...base.party,
        members: [
          { ...base.party.members[0]!, speciesId: 'seal_stele', element: 'earth', spd: 12, hp: 90, maxHp: 110 },
          {
            ...base.party.members[1]!,
            speciesId: 'ember_forge',
            element: 'fire',
            clan: 'ember',
            skillIds: ['ember_kindle', 'ember_quench', 'ember_flare'],
            spd: 13,
            hp: 25,
            maxHp: 95,
            def: 8,
            shield: 0,
          },
        ],
      },
      battle: {
        ...base.battle!,
        enemies: [
          { ...base.battle!.enemies[0]!, spd: 15, atk: 11, powerScaleBp: 5900, hp: 59, maxHp: 59, shield: 10, weakness: 0, statuses: [] },
        ],
        enemyIntents: [
          { actorUid: 'foe_boss', skillId: 'abyss_deluge', targetSide: 'player', targetRow: 'all', estimatedDamage: 27 },
        ],
      },
    };
    const forgeVm = projectRunStateToViewModel(forgeInterruptState, { content: CONTENT_PACK });
    const forgeForecast = forgeVm.party[1]?.switchForecast;
    expect(forgeForecast).toBeDefined();
    // Interrupt cancels abyss_deluge (0 ult dmg) + applies +2 backlash weakness, while real corrode_seep EOT STILL ticks (~3-5 Water dmg vs Fire)!
    expect(forgeForecast!.estimatedNetDamage).toBeGreaterThan(0);
    expect(forgeForecast!.estimatedNetDamage).toBeLessThanOrEqual(8);
    expect(forgeForecast!.lethalRisk).toBe(false);

    // [P1-1b] Turn 2 channeling (remainingTurns: 2, estimatedDamage: 0) still includes real corrode_seep EOT lethal risk on low-HP Fire bench!
    const t2ChannelLethal: RunState = {
      ...forgeInterruptState,
      party: {
        ...forgeInterruptState.party,
        members: forgeInterruptState.party.members.map((m, idx) =>
          idx === 1 ? { ...m, hp: 5, shield: 0 } : m,
        ),
      },
      battle: {
        ...forgeInterruptState.battle!,
        enemies: [{ ...forgeInterruptState.battle!.enemies[0]!, shield: 24 }],
        enemyIntents: [
          { actorUid: 'foe_boss', skillId: 'abyss_deluge', targetSide: 'player', targetRow: 'all', estimatedDamage: 0 },
        ],
        bossState: {
          ...forgeInterruptState.battle!.bossState!,
          charge: { ...forgeInterruptState.battle!.bossState!.charge!, remainingTurns: 2, totalTurns: 2 },
        },
      },
    };
    const t2ChannelVm = projectRunStateToViewModel(t2ChannelLethal, { content: CONTENT_PACK });
    expect(t2ChannelVm.party[1]?.switchForecast?.estimatedNetDamage).toBeGreaterThanOrEqual(5);
    expect(t2ChannelVm.party[1]?.switchForecast?.lethalRisk).toBe(true);

    // [P1-2] Turn 2 channeling estimatedPower computes exact WuXing/DEF-adjusted damage (higher vs Fire ember_candle than Earth seal_stele)!
    const t2FireActive: RunState = {
      ...t2ChannelLethal,
      party: {
        ...t2ChannelLethal.party,
        members: [
          { ...t2ChannelLethal.party.members[0]!, speciesId: 'ember_candle', element: 'fire', def: 9, hp: 60, maxHp: 84 },
          t2ChannelLethal.party.members[1]!,
        ],
      },
    };
    const t2EarthActive: RunState = {
      ...t2ChannelLethal,
      party: {
        ...t2ChannelLethal.party,
        members: [
          { ...t2ChannelLethal.party.members[0]!, speciesId: 'seal_stele', element: 'earth', def: 15, hp: 90, maxHp: 110 },
          t2ChannelLethal.party.members[1]!,
        ],
      },
    };
    const t2FirePower = projectRunStateToViewModel(t2FireActive, { content: CONTENT_PACK }).battle!.bossStage!.charge!.estimatedPower;
    const t2EarthPower = projectRunStateToViewModel(t2EarthActive, { content: CONTENT_PACK }).battle!.bossStage!.charge!.estimatedPower;
    expect(t2FirePower).toBeGreaterThan(30);
    expect(t2EarthPower).toBeLessThan(22);

    // Turn 2 estimatedPower also honors top-level boss.weakness (5 stacks -> -35% vs 0 stacks)!
    const t2WeakFireActive: RunState = {
      ...t2FireActive,
      battle: {
        ...t2FireActive.battle!,
        enemies: t2FireActive.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, weakness: 5 } : e,
        ),
      },
    };
    const t2WeakFirePower = projectRunStateToViewModel(t2WeakFireActive, { content: CONTENT_PACK }).battle!.bossStage!.charge!.estimatedPower!;
    expect(t2WeakFirePower).toBeLessThan((t2FirePower ?? 0) - 8);
    expect(t2WeakFirePower).toBeGreaterThanOrEqual(20);
    expect(t2WeakFirePower).toBeLessThanOrEqual(26);

    // [P1-3] Turn 2 bench-breaker coach skips lethalRisk: true bench ally instead of walking player into lethal swap!
    const t2LethalBenchCoach: RunState = {
      ...t2ChannelLethal,
      party: {
        ...t2ChannelLethal.party,
        members: [
          { ...t2ChannelLethal.party.members[0]!, speciesId: 'echo_eave', element: 'metal', clan: 'echo', skillIds: ['echo_bell', 'echo_shatter', 'echo_wind'], charge: 0, hp: 80, maxHp: 84 },
          { ...t2ChannelLethal.party.members[1]!, speciesId: 'corrode_rust', element: 'metal', clan: 'corrode', skillIds: ['corrode_rend', 'corrode_dissolve', 'uni_iron_break'], hp: 2, maxHp: 106, shield: 0 },
        ],
      },
    };
    const t2CoachVm = projectRunStateToViewModel(t2LethalBenchCoach, { content: CONTENT_PACK });
    expect(t2CoachVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
    const t2CoachHint = resolveBossBattleTacticalHint(t2LethalBenchCoach, t2CoachVm, CONTENT_PACK);
    expect(t2CoachHint?.text).not.toContain('切出');

    // [F5b] Delayed unleash ceremony waits for delayMs (400ms) before rendering/shaking, and stays readable for >= 700ms!
    const dir = new BossStageDirector();
    dir.triggerUltimateUnleashed({
      archetypeId: 'f3_abyss',
      ultimateId: 'abyss_deluge',
      element: 'water',
      totalDamage: 42,
      targetsHit: 3,
      delayMs: 400,
    });
    dir.update(200);
    const earlyRec = createMockCanvas();
    dir.drawOverlay(earlyRec.ctx, 1280, 720);
    expect(earlyRec.texts.some((t) => t.text.includes('绝技倾泻'))).toBe(false);
    expect(dir.getShakeOffset()).toEqual({ x: 0, y: 0 });

    dir.update(350); // total 550ms -> 150ms into the 760ms ceremony
    const liveRec = createMockCanvas();
    dir.drawOverlay(liveRec.ctx, 1280, 720);
    expect(liveRec.texts.some((t) => t.text.includes('绝技倾泻'))).toBe(true);
    expect(Math.hypot(dir.getShakeOffset().x, dir.getShakeOffset().y)).toBeGreaterThan(0);

    dir.update(400); // total 950ms -> 550ms into ceremony (still readable!)
    expect(dir.isActive()).toBe(true);
  });

  it('renders f3_kiln HUD bar, 穿盾 charge badge, dynamic earth->fire interrupt/counter switch, entrance banner, and zero withAlpha()', () => {
    const base = makeBossRunFixture({ charging: false });
    const makeKilnRun = (phase: 1 | 2): RunState => {
      const el = phase === 1 ? ('earth' as const) : ('fire' as const);
      const kilnBoss = {
        ...base.battle!.enemies[0]!,
        uid: 'foe_kiln',
        speciesId: 'ember_kiln',
        clan: 'ember' as const,
        element: el,
        hp: phase === 1 ? 110 : 62,
        maxHp: 148,
        shield: phase === 1 ? 12 : 14,
        weakness: 1,
      };
      return {
        ...base,
        battle: {
          ...base.battle!,
          encounterId: 'enc_f3_boss_kiln',
          enemies: [kilnBoss],
          enemyIntents: [
            { actorUid: 'foe_kiln', skillId: 'kiln_inferno', targetSide: 'player', targetRow: 'all', estimatedDamage: 28 },
          ],
          pactTargetUid: 'foe_kiln',
          bossState: {
            archetypeId: 'f3_kiln',
            bossUid: 'foe_kiln',
            phase,
            maxPhases: 2,
            phaseThresholdsBp: [5000],
            turnsSinceCharge: 0,
            summonCount: 0,
            charge: {
              ultimateId: 'kiln_inferno',
              element: el,
              targetRow: 'all',
              basePower: 42,
              pierceShield: true,
              remainingTurns: 1,
              totalTurns: 2,
              interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
              interruptMinWeakness: 2,
              backlashDamageBp: 900,
              backlashWeakness: 2,
              backlashVulnerable: 1,
            },
          },
        },
      };
    };

    // Phase 1 (earth -> 惧木, 木行命中, 穿盾)
    const vmP1 = projectRunStateToViewModel(makeKilnRun(1), { content: CONTENT_PACK, selectedTargetIndex: 0 });
    const bsP1 = vmP1.battle!.bossStage!;
    expect(bsP1.bossTitle).toBe('古窑残主');
    expect(bsP1.phaseTitle).toBe('古窑封土');
    expect(bsP1.charge?.pierceShield).toBe(true);
    expect(bsP1.charge?.ultimateName).toBe('窑烬焚坛');
    expect(bsP1.charge?.interruptLabel).toBe('任一打断：木行命中 或 施弱至≥2 或 施加封能');
    expect(vmP1.battle!.enemyIntents?.find((i) => i.actorUid === 'foe_kiln')?.skillName).toBe('窑烬焚坛');

    for (const vw of [1280, 1024] as const) {
      const rec = createMockCanvas();
      drawBossHudBar(rec.ctx, bsP1, 0.5, false, vw);
      const labels = rec.texts.map((t) => t.text);
      expect(labels).toContain('Ⅰ/Ⅱ');
      expect(labels).toContain('惧木');
      expect(labels).toContain('穿盾');
      expect(
        labels.includes('任一打断：木行命中 或 施弱至≥2 或 施加封能') ||
          labels.includes('任一断：木克/弱≥2/封能'),
      ).toBe(true);
      expect(labels.some((s) => s.includes('古窑残主'))).toBe(true);
      expect(labels.some((s) => s.includes('窑烬焚坛') && (s.includes('预计 28 伤') || s.includes('28伤')))).toBe(true);
      assertArtCompliance(rec);

      const afterFrame1 = rec.measureCalls;
      drawBossHudBar(rec.ctx, bsP1, 0.55, false, vw);
      expect(rec.measureCalls).toBe(afterFrame1);
    }

    // Non-pierce boss (`f3_abyss`) does NOT show 穿盾 badge
    const recAbyss = createMockCanvas();
    drawBossHudBar(recAbyss.ctx, makeAbyssHudView(), 0.5, false, 1280);
    expect(recAbyss.texts.map((t) => t.text)).not.toContain('穿盾');

    // Phase 2 (fire -> 惧水, 水行命中, 开窑焚火, 穿盾)
    const vmP2 = projectRunStateToViewModel(makeKilnRun(2), { content: CONTENT_PACK, selectedTargetIndex: 0 });
    const bsP2 = vmP2.battle!.bossStage!;
    expect(bsP2.phaseTitle).toBe('开窑焚火');
    expect(bsP2.charge?.pierceShield).toBe(true);
    expect(bsP2.charge?.interruptLabel).toBe('任一打断：水行命中 或 施弱至≥2 或 施加封能');

    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      const recP2 = createMockCanvas();
      drawBossHudBar(recP2.ctx, bsP2, 0.8, false, 1280);
      const labelsP2 = recP2.texts.map((t) => t.text);
      expect(labelsP2).toContain('Ⅱ/Ⅱ');
      expect(labelsP2).toContain('惧水');
      expect(labelsP2).toContain('穿盾');
      expect(
        labelsP2.includes('任一打断：水行命中 或 施弱至≥2 或 施加封能') ||
          labelsP2.includes('任一断：水克/弱≥2/封能'),
      ).toBe(true);
      expect(labelsP2.some((s) => s.includes('开窑焚火'))).toBe(true);
      assertArtCompliance(recP2);

      const recWarn = createMockCanvas();
      drawBossEntranceWarning(recWarn.ctx, 'f3_kiln', 0.4, false, 1280, 720);
      expect(recWarn.texts.some((t) => t.text.includes('古窑残主'))).toBe(true);
      expect(recWarn.texts.some((t) => t.text.includes('窑烬焚坛'))).toBe(true);
      assertArtCompliance(recWarn);

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });

  it('runs BossStageDirector.triggerElementShift across normal, reducedStimulus, reducedMotion modes with zero withAlpha(), zero phase-card overlap, and clean reset()', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      // Normal mode + simultaneous triggerPhaseChange overlap check at 1280x720 and 1024x640
      const normal = new BossStageDirector();
      normal.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '开窑焚火',
        detailTag: '护盾 +14 · 速度 +1',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        viewportWidth: 1280,
        viewportHeight: 720,
        seed: 19,
      });
      normal.triggerElementShift({
        fromElement: 'earth',
        toElement: 'fire',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        seed: 23,
      });
      expect(normal.isActive()).toBe(true);
      expect(normal.getActiveShardCount()).toBeGreaterThan(0);
      expect(normal.getActiveShardCount()).toBeLessThanOrEqual(24);
      normal.update(120);
      expect(Math.hypot(normal.getShakeOffset().x, normal.getShakeOffset().y)).toBeGreaterThan(0);

      for (const [w, h] of [[1280, 720], [1024, 640]] as const) {
        const rec = createMockCanvas();
        normal.drawOverlay(rec.ctx, w, h);
        const shiftText = rec.texts.find((t) => t.text === '五行转相 · 土→火（改惧水）');
        const phaseText = rec.texts.find((t) => t.text.includes('开窑焚火'));
        expect(shiftText).toBeDefined();
        expect(phaseText).toBeDefined();
        // Badge sits cleanly above phase card (phase card top = phaseCenterY - 39; badge bottom = shiftText.y + 14)
        const phaseTop = h * 0.43 - 39;
        expect(shiftText!.y + 14).toBeLessThanOrEqual(phaseTop - 8);
        expect(rec.colors.some((c) => c.trim().toLowerCase() === '#fff6df')).toBe(false);
        assertArtCompliance(rec);
      }

      normal.update(1000);
      expect(normal.isActive()).toBe(false);

      // reducedStimulus: soft ring, <= 6 shards, <= 1px shake, zero #FFF6DF fills
      const stim = new BossStageDirector({ reducedStimulus: true });
      stim.triggerElementShift({
        fromElement: 'earth',
        toElement: 'fire',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        seed: 29,
      });
      expect(stim.getActiveShardCount()).toBeLessThanOrEqual(6);
      stim.update(80);
      expect(Math.abs(stim.getShakeOffset().x)).toBeLessThanOrEqual(1);
      expect(Math.abs(stim.getShakeOffset().y)).toBeLessThanOrEqual(1);
      const recStim = createMockCanvas();
      stim.drawOverlay(recStim.ctx, 1280, 720);
      expect(recStim.texts.some((t) => t.text === '五行转相 · 土→火（改惧水）')).toBe(true);
      expect(recStim.colors.some((c) => c.trim().toLowerCase() === '#fff6df')).toBe(false);
      assertArtCompliance(recStim);

      // reducedMotion: static badge only (0 rings/arcs, 0 shards, 0 shake), clean reset()
      const red = new BossStageDirector({ reducedMotion: true });
      red.triggerElementShift({
        fromElement: 'earth',
        toElement: 'fire',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        seed: 31,
      });
      expect(red.isActive()).toBe(true);
      expect(red.getActiveShardCount()).toBe(0);
      expect(red.getShakeOffset()).toEqual({ x: 0, y: 0 });
      const recRed = createMockCanvas();
      const arcSpy = vi.spyOn(recRed.ctx, 'arc');
      red.drawOverlay(recRed.ctx, 1280, 720);
      expect(recRed.texts.some((t) => t.text === '五行转相 · 土→火（改惧水）')).toBe(true);
      expect(arcSpy).toHaveBeenCalledTimes(0);
      assertArtCompliance(recRed);
      red.update(60);
      expect(red.getShakeOffset()).toEqual({ x: 0, y: 0 });
      red.reset();
      expect(red.isActive()).toBe(false);

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });

  it('formats boss_element_shifted & combined phase+shift whispers in liveAdapter and wires ExploreScene.triggerFeedbackForStep', () => {
    const base = makeBossRunFixture({ charging: false });
    const kilnBattleBase: RunState = {
      ...base,
      battle: {
        ...base.battle!,
        encounterId: 'enc_f3_boss_kiln',
        enemies: [{ ...base.battle!.enemies[0]!, uid: 'foe_kiln', speciesId: 'ember_kiln', clan: 'ember', element: 'fire' }],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: 'foe_kiln',
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
      },
    };

    // Standalone boss_element_shifted whisper
    const soloShiftVm = projectRunStateToViewModel({
      ...kilnBattleBase,
      lastEvents: [
        { type: 'boss_element_shifted', bossUid: 'foe_kiln', fromElement: 'earth', toElement: 'fire', phase: 2 } satisfies BossSimEvent,
      ],
    }, { content: CONTENT_PACK });
    expect(soloShiftVm.latestEventLine).toContain('「古窑残主」五行转相：土行 → 火行（现改惧水）！');
    expect(findForbiddenTerm(soloShiftVm.latestEventLine!)).toBeNull();

    // Combined boss_phase_changed + boss_element_shifted whisper
    const comboShiftState: RunState = {
      ...kilnBattleBase,
      lastEvents: [
        { type: 'boss_phase_changed', bossUid: 'foe_kiln', archetypeId: 'f3_kiln', fromPhase: 1, toPhase: 2, shieldGained: 14, spdDelta: 1 } satisfies BossSimEvent,
        { type: 'boss_element_shifted', bossUid: 'foe_kiln', fromElement: 'earth', toElement: 'fire', phase: 2 } satisfies BossSimEvent,
      ],
    };
    const comboShiftVm = projectRunStateToViewModel(comboShiftState, { content: CONTENT_PACK });
    expect(comboShiftVm.latestEventLine).toContain('古窑残主转入二阶段「开窑焚火」（护盾 +14 · 速度 +1 · 净异留虚弱），五行转为火行（改惧水）！');
    expect(findForbiddenTerm(comboShiftVm.latestEventLine!)).toBeNull();

    // ExploreScene.triggerFeedbackForStep wiring for boss_element_shifted (standalone + combined + deferred entrance)
    interface SceneShiftAccess {
      bossStageDirector: BossStageDirector;
      battleEntrance: { start(o: unknown): void };
      pendingBattleStartFeedback: unknown;
      audio: { playCue(cue: string, opts?: unknown): void };
      triggerFeedbackForStep(state: RunState, vm: UiViewModel, prevBattle: BattleView | null, flush?: boolean): void;
      dispose(): void;
    }

    const scene = new ExploreScene() as unknown as SceneShiftAccess;
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');

      // Standalone boss_element_shifted deferred during battleEntrance alert, then flushed
      const soloShiftState: RunState = {
        ...kilnBattleBase,
        lastEvents: [
          { type: 'boss_element_shifted', bossUid: 'foe_kiln', fromElement: 'earth', toElement: 'fire', phase: 2 } satisfies BossSimEvent,
        ],
      };
      scene.battleEntrance.start({ isBoss: true, reducedMotion: false, enemyWorldPos: { x: 2, y: 2 }, playerWorldPos: { x: 1, y: 2 }, seed: 2 });
      scene.triggerFeedbackForStep(soloShiftState, soloShiftVm, null, false);
      expect(scene.bossStageDirector.isActive()).toBe(false);
      expect(scene.pendingBattleStartFeedback).not.toBeNull();

      scene.triggerFeedbackForStep(soloShiftState, soloShiftVm, null, true);
      expect(scene.bossStageDirector.isActive()).toBe(true);
      expect(cueSpy.mock.calls.filter(([c]) => c === 'boss-gong')).toHaveLength(1);
      scene.bossStageDirector.update(100);
      const recSolo = createMockCanvas();
      scene.bossStageDirector.drawOverlay(recSolo.ctx, 1280, 720);
      expect(recSolo.texts.some((t) => t.text === '五行转相 · 土→火（改惧水）')).toBe(true);

      // Combined boss_phase_changed + boss_element_shifted fires both ceremonies & deduplicates boss-gong to 1 call
      cueSpy.mockClear();
      scene.bossStageDirector.reset();
      scene.triggerFeedbackForStep(comboShiftState, comboShiftVm, null, true);
      expect(scene.bossStageDirector.isActive()).toBe(true);
      expect(cueSpy.mock.calls.filter(([c]) => c === 'boss-gong')).toHaveLength(1);
      scene.bossStageDirector.update(120);
      const recCombo = createMockCanvas();
      scene.bossStageDirector.drawOverlay(recCombo.ctx, 1280, 720);
      const comboTexts = recCombo.texts.map((t) => t.text);
      expect(comboTexts.some((t) => t.includes('开窑焚火'))).toBe(true);
      expect(comboTexts).toContain('五行转相 · 土→火（改惧水）');

      // Simultaneous interrupt + phase change + element shift keeps elemShift badge ABOVE interrupt card (zero occlusion!)
      scene.bossStageDirector.reset();
      scene.bossStageDirector.triggerChargeInterrupt({
        ultimateName: '窑烬焚坛',
        selfDamage: 5,
        vulnerableApplied: 1,
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        seed: 176,
      });
      scene.bossStageDirector.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '开窑焚火',
        detailTag: '护盾 +14 · 速度 +1',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        viewportWidth: 1280,
        viewportHeight: 720,
        seed: 176,
      });
      scene.bossStageDirector.triggerElementShift({
        fromElement: 'earth',
        toElement: 'fire',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        seed: 176,
      });
      scene.bossStageDirector.update(180);
      const recTriple = createMockCanvas();
      scene.bossStageDirector.drawOverlay(recTriple.ctx, 1280, 720);
      const shiftText = recTriple.texts.find((t) => t.text === '五行转相 · 土→火（改惧水）');
      const intText = recTriple.texts.find((t) => t.text.includes('打断成功'));
      const phaseText = recTriple.texts.find((t) => t.text.includes('开窑焚火'));
      expect(shiftText).toBeDefined();
      expect(intText).toBeDefined();
      expect(phaseText).toBeDefined();
      // Badge never clips Boss HP Bar (y - 14 >= 162) AND never overlaps interrupt card or phase card!
      const shiftTop = shiftText!.y - 14;
      const shiftBot = shiftText!.y + 14;
      const intTop = intText!.y - 23;
      const intBot = intText!.y + 43;
      const phaseTop = phaseText!.y - 26;
      const phaseBot = phaseText!.y + 52;
      expect(shiftTop).toBeGreaterThanOrEqual(162);
      expect(shiftBot <= intTop || shiftTop >= intBot).toBe(true);
      expect(shiftBot <= phaseTop || shiftTop >= phaseBot).toBe(true);
      expect(recTriple.texts.indexOf(shiftText!)).toBeGreaterThan(recTriple.texts.indexOf(intText!));

      // [Audit P2-2b] Simultaneous unleash + phase + elementShift keeps badge clear of Charge Strip (>=192) & unleash/phase cards!
      scene.bossStageDirector.reset();
      scene.bossStageDirector.triggerUltimateUnleashed({
        ultimateName: '窑烬焚坛',
        ultimateId: 'kiln_inferno',
        archetypeId: 'f3_kiln',
        element: 'fire',
        totalDamage: 42,
        targetsHit: 3,
      });
      scene.bossStageDirector.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '开窑焚火',
        detailTag: '护盾 +22 · 速度 +1',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        viewportWidth: 1280,
        viewportHeight: 720,
        seed: 177,
      });
      scene.bossStageDirector.triggerElementShift({
        fromElement: 'earth',
        toElement: 'fire',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        seed: 177,
      });
      scene.bossStageDirector.update(180);
      const recUnleashCombo = createMockCanvas();
      scene.bossStageDirector.drawOverlay(recUnleashCombo.ctx, 1280, 720);
      const uShift = recUnleashCombo.texts.find((t) => t.text === '五行转相 · 土→火（改惧水）');
      const uUlt = recUnleashCombo.texts.find((t) => t.text.includes('绝技倾泻'));
      const uPhase = recUnleashCombo.texts.find((t) => t.text.includes('开窑焚火'));
      expect(uShift && uUlt && uPhase).toBeTruthy();
      const uShiftTop = uShift!.y - 14;
      const uShiftBot = uShift!.y + 14;
      const uUltTop = uUlt!.y - 23;
      const uUltBot = uUlt!.y + 43;
      const uPhaseTop = uPhase!.y - 26;
      const uPhaseBot = uPhase!.y + 52;
      expect(uShiftTop).toBeGreaterThanOrEqual(192);
      expect(uShiftBot <= uUltTop || uShiftTop >= uUltBot).toBe(true);
      expect(uShiftBot <= uPhaseTop || uShiftTop >= uPhaseBot).toBe(true);

      // Simultaneous Phase 1 interrupt + Phase 1->2 transition on f3_fume shows Phase 1 ultimate name 「赤瘴狙阵」
      const fumeP1InterruptState: RunState = {
        ...kilnBattleBase,
        battle: {
          ...kilnBattleBase.battle!,
          bossState: {
            ...kilnBattleBase.battle!.bossState!,
            archetypeId: 'f3_fume',
            phase: 2,
          },
        },
        lastEvents: [
          {
            type: 'boss_charge_interrupted',
            bossUid: 'foe_kiln',
            ultimateId: 'fume_blight',
            reason: 'charge_lock',
            selfDamage: 0,
            weaknessApplied: 2,
            vulnerableApplied: 1,
          } satisfies BossSimEvent,
          {
            type: 'boss_phase_changed',
            bossUid: 'foe_kiln',
            archetypeId: 'f3_fume',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 22,
            spdDelta: 1,
          } satisfies BossSimEvent,
        ],
      };
      scene.bossStageDirector.reset();
      scene.triggerFeedbackForStep(
        fumeP1InterruptState,
        projectRunStateToViewModel(fumeP1InterruptState, { content: CONTENT_PACK }),
        null,
        true,
      );
      scene.bossStageDirector.update(180);
      const recFumeInt = createMockCanvas();
      scene.bossStageDirector.drawOverlay(recFumeInt.ctx, 1280, 720);
      expect(recFumeInt.texts.some((t) => t.text.includes('赤瘴狙阵'))).toBe(true);
      expect(recFumeInt.texts.some((t) => t.text.includes('焦瘴覆阵'))).toBe(false);
      cueSpy.mockRestore();
    } finally {
      scene.dispose();
    }
  });

  it('renders f3_fume HUD bar (后排狙击 badge, 清除护卫 copy), projects back-snipe / carriedCharge / clear_adds in liveAdapter, and coaches clear_adds + rowTarget + back-snipe', () => {
    const base = makeBossRunFixture({ charging: false });
    const makeFumeRun = (opts?: {
      readonly phase?: 1 | 2;
      readonly remainingTurns?: number;
      readonly intentEstDmg?: number;
      readonly bossHp?: number;
      readonly addHp?: number;
      readonly party?: RunState['party']['members'];
    }): RunState => {
      const phase = opts?.phase ?? 1;
      const targetRow = phase === 1 ? ('back' as const) : ('all' as const);
      const basePower = phase === 1 ? 46 : 44;
      const fumeBoss = {
        ...base.battle!.enemies[0]!,
        uid: 'foe_fume',
        speciesId: 'corrode_fume',
        clan: 'corrode' as const,
        element: 'fire' as const,
        skillIds: ['corrode_haze', 'corrode_sulfur', 'corrode_seep'],
        row: 'front' as const,
        hp: opts?.bossHp ?? (phase === 1 ? 110 : 54),
        maxHp: 120,
        atk: 18,
        powerScaleBp: 6000,
        shield: 18,
        weakness: 0,
        statuses: [],
      };
      const escort = {
        ...base.battle!.enemies[1]!,
        uid: 'foe_escort',
        speciesId: phase === 1 ? 'corrode_thorn' : 'corrode_moss',
        clan: 'corrode' as const,
        element: 'wood' as const,
        row: 'back' as const,
        hp: opts?.addHp ?? 42,
        maxHp: 50,
        shield: 0,
        weakness: 0,
        statuses: [],
      };
      return {
        ...base,
        party: opts?.party !== undefined ? { ...base.party, activeIndex: 0, members: opts.party } : base.party,
        battle: {
          ...base.battle!,
          encounterId: 'enc_f3_boss_fume',
          enemies: [fumeBoss, escort],
          enemyIntents: [
            {
              actorUid: 'foe_fume',
              skillId: 'fume_blight',
              targetSide: 'player',
              targetRow,
              estimatedDamage: opts?.intentEstDmg ?? 29,
            },
          ],
          pactTargetUid: 'foe_fume',
          bossState: {
            archetypeId: 'f3_fume',
            bossUid: 'foe_fume',
            phase,
            maxPhases: 2,
            phaseThresholdsBp: [5000],
            turnsSinceCharge: 0,
            summonCount: phase === 2 ? 1 : 0,
            charge: {
              ultimateId: 'fume_blight',
              element: 'fire',
              targetRow,
              basePower,
              pierceShield: false,
              remainingTurns: opts?.remainingTurns ?? 1,
              totalTurns: 2,
              interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
              interruptMinWeakness: 2,
              backlashDamageBp: 800,
              backlashWeakness: 2,
              backlashVulnerable: 1,
              applyCorrode: 2,
              applyWeakness: 1,
            },
          },
        },
      };
    };

    // 1. P1 HUD bar renders 后排狙击 badge, 赤瘴狙阵, 清除护卫 copy, zero steady-state measureText & zero withAlpha
    const vmP1 = projectRunStateToViewModel(makeFumeRun({ phase: 1 }), { content: CONTENT_PACK, selectedTargetIndex: 0 });
    const bsP1 = vmP1.battle!.bossStage!;
    expect(bsP1.bossTitle).toBe('赤瘴荆坛');
    expect(bsP1.bossName).toBe('瘴蚀兽');
    expect(bsP1.phaseTitle).toBe('赤瘴布阵');
    expect(bsP1.charge?.targetRow).toBe('back');
    expect(bsP1.charge?.ultimateName).toBe('赤瘴狙阵');
    expect(bsP1.charge?.interruptLabel).toBe('任一打断：清除护卫 或 施弱至≥2 或 施加封能');
    expect(vmP1.battle!.enemyIntents?.find((i) => i.actorUid === 'foe_fume')?.skillName).toBe('赤瘴狙阵');

    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      for (const vw of [1280, 1024] as const) {
        const rec = createMockCanvas();
        drawBossHudBar(rec.ctx, bsP1, 0.4, false, vw);
        const labels = rec.texts.map((t) => t.text);
        expect(labels).toContain('后排狙击');
        expect(labels).toContain('惧水');
        expect(
          labels.includes('任一打断：清除护卫 或 施弱至≥2 或 施加封能') ||
            labels.includes('任一断：清卫/弱≥2/封能'),
        ).toBe(true);
        expect(labels.some((s) => s.includes('赤瘴荆坛'))).toBe(true);
        expect(labels.some((s) => s.includes('赤瘴狙阵') && s.includes('预计 29 伤'))).toBe(true);
        assertArtCompliance(rec);

        const afterFrame1 = rec.measureCalls;
        drawBossHudBar(rec.ctx, bsP1, 0.45, false, vw);
        expect(rec.measureCalls).toBe(afterFrame1);
      }

      // P2 switches to 焦瘴合围 / 焦瘴覆阵 (targetRow: 'all') and does NOT render 后排狙击
      const vmP2 = projectRunStateToViewModel(makeFumeRun({ phase: 2 }), { content: CONTENT_PACK, selectedTargetIndex: 0 });
      const bsP2 = vmP2.battle!.bossStage!;
      expect(bsP2.phaseTitle).toBe('焦瘴合围');
      expect(bsP2.charge?.targetRow).toBe('all');
      expect(bsP2.charge?.ultimateName).toBe('焦瘴覆阵');
      expect(vmP2.battle!.enemyIntents?.find((i) => i.actorUid === 'foe_fume')?.skillName).toBe('焦瘴覆阵');

      const recP2 = createMockCanvas();
      drawBossHudBar(recP2.ctx, bsP2, 0.5, false, 1280);
      expect(recP2.texts.map((t) => t.text)).not.toContain('后排狙击');
      expect(recP2.texts.some((t) => t.text.includes('焦瘴覆阵'))).toBe(true);
      assertArtCompliance(recP2);

      const recWarn = createMockCanvas();
      drawBossEntranceWarning(recWarn.ctx, 'f3_fume', 0.4, false, 1280, 720);
      expect(recWarn.texts.some((t) => t.text.includes('赤瘴荆坛'))).toBe(true);
      expect(recWarn.texts.some((t) => t.text.includes('赤瘴狙阵'))).toBe(true);
      assertArtCompliance(recWarn);

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }

    // 2. Turn-1 channeling (estimatedDamage=0) with targetRow='back' estimates against FIRST living back-row ally (100% FRONT_ROW_DAMAGE_BP)
    const frontAnchor = { ...base.party.members[0]!, speciesId: 'seal_stele', element: 'earth' as const, row: 'front' as const, def: 12, hp: 100, maxHp: 100 };
    const metalBench = { ...base.party.members[1]!, speciesId: 'echo_eave', element: 'metal' as const, row: 'back' as const, def: 10, hp: 80, maxHp: 80 };
    const waterBench = { ...base.party.members[1]!, speciesId: 'echo_well', element: 'water' as const, row: 'back' as const, def: 10, hp: 80, maxHp: 80 };
    const metalBackPower = projectRunStateToViewModel(
      makeFumeRun({ phase: 1, remainingTurns: 2, intentEstDmg: 0, party: [frontAnchor, metalBench] }),
      { content: CONTENT_PACK },
    ).battle!.bossStage!.charge!.estimatedPower!;
    const waterBackPower = projectRunStateToViewModel(
      makeFumeRun({ phase: 1, remainingTurns: 2, intentEstDmg: 0, party: [frontAnchor, waterBench] }),
      { content: CONTENT_PACK },
    ).battle!.bossStage!.charge!.estimatedPower!;
    expect(metalBackPower).toBeGreaterThan(waterBackPower + 8);

    // 3. Switch forecast §2.5: P1 back-snipe hits outgoing front ally (not incoming front), while crossedIntoPhase2 upgrades back/46 -> all/44 hitting incoming front!
    const safeSwitchIn = { ...base.party.members[1]!, speciesId: 'echo_well', element: 'water' as const, row: 'back' as const, spd: 12, def: 10, hp: 80, maxHp: 80, shield: 0, skillIds: ['echo_ripple', 'echo_lullaby', 'uni_night_tide'] };
    const chimeSwitchIn = { ...base.party.members[1]!, speciesId: 'echo_chime', clan: 'echo' as const, element: 'earth' as const, row: 'back' as const, spd: 12, atk: 24, def: 10, hp: 80, maxHp: 80, shield: 0, skillIds: ['uni_stone_step', 'echo_toll', 'echo_shatter'] };
    const p1BackSnipeVm = projectRunStateToViewModel(
      makeFumeRun({ phase: 1, remainingTurns: 1, bossHp: 110, addHp: 45, party: [frontAnchor, safeSwitchIn] }),
      { content: CONTENT_PACK },
    );
    // Incoming echo_well moves to front; P1 fume_blight snipes outgoing front (now back slot 1), so echo_well only takes corrode_seep EOT (~4 dmg), NOT the ~29pt ultimate!
    expect(p1BackSnipeVm.party[1]?.switchForecast?.estimatedNetDamage).toBeLessThan(12);

    // If on_enter (echo_toll) pushes f3_fume across 50% HP (bossHp 62 -> <=60, shield 0) without clearing the 45-HP escort, carriedCharge upgrades to P2 all/44 -> hits incoming front ally!
    const crossedPhase2State = makeFumeRun({
      phase: 1,
      remainingTurns: 1,
      bossHp: 62,
      addHp: 45,
      party: [frontAnchor, chimeSwitchIn],
    });
    const crossedNoShield: RunState = {
      ...crossedPhase2State,
      battle: {
        ...crossedPhase2State.battle!,
        enemies: crossedPhase2State.battle!.enemies.map((e, idx) => (idx === 0 ? { ...e, shield: 0 } : e)),
      },
    };
    const crossedPhase2Vm = projectRunStateToViewModel(crossedNoShield, { content: CONTENT_PACK });
    expect(crossedPhase2Vm.party[1]?.switchForecast?.estimatedNetDamage).toBeGreaterThanOrEqual(20);

    // 4. Switch forecast §2.4: on_enter (echo_toll) killing last living 3-HP escort interrupts f3_fume via clear_adds -> 0 ult damage!
    const clearAddInterruptVm = projectRunStateToViewModel(
      makeFumeRun({ phase: 1, remainingTurns: 1, bossHp: 110, addHp: 3, party: [frontAnchor, chimeSwitchIn] }),
      { content: CONTENT_PACK },
    );
    expect(clearAddInterruptVm.party[1]?.switchForecast?.estimatedNetDamage).toBeLessThan(10);

    // 5. Tactical Coach: clear_adds respects rowTarget, recommends [Tab] for flexible single-target, direct cast for back/AoE, and 后排狙击 fallback when only front-row skills exist
    const singleTargetAlly = {
      ...frontAnchor,
      speciesId: 'ember_candle',
      clan: 'ember' as const,
      element: 'fire' as const,
      skillIds: ['ember_kindle', 'ember_sear', 'ember_pyre'], // ember_kindle is enemy_single (rowTarget undefined)
      charge: 0,
    };
    const tabCoachState = makeFumeRun({ phase: 1, party: [singleTargetAlly, metalBench] });
    const tabCoachVm = projectRunStateToViewModel(tabCoachState, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    const tabHint = resolveBossBattleTacticalHint(tabCoachState, tabCoachVm, CONTENT_PACK);
    expect(tabHint?.stepTag).toBe('蓄力打断');
    expect(tabHint?.text).toContain('[Tab]');
    expect(tabHint?.text).toContain('清除护卫「棘蚀兽」打断蓄力');

    const backReachAlly = {
      ...frontAnchor,
      speciesId: 'echo_eave',
      clan: 'echo' as const,
      element: 'metal' as const,
      skillIds: ['echo_bell', 'echo_shatter', 'echo_wind'], // echo_bell has rowTarget='back', echo_wind is enemy_all
      charge: 0,
    };
    const directCoachState = makeFumeRun({ phase: 1, party: [backReachAlly, waterBench] });
    const directCoachVm = projectRunStateToViewModel(directCoachState, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    const directHint = resolveBossBattleTacticalHint(directCoachState, directCoachVm, CONTENT_PACK);
    expect(directHint?.stepTag).toBe('蓄力打断');
    expect(directHint?.text).toContain('清除护卫「棘蚀兽」打断蓄力');
    expect(directHint?.text).not.toContain('[Tab]');
    expect(directHint?.highlightAction).toBe('skill0');

    // Front-row active skills (corrode_rend / corrode_dissolve: enemy_front) CAN hit back-row escort via manual [Tab]
    // (combat.ts:3889-3902), so coach guides [Tab] to escort + [J] with highlightAction: null!
    const frontOnlyAlly = {
      ...frontAnchor,
      speciesId: 'corrode_rust',
      clan: 'corrode' as const,
      element: 'metal' as const,
      skillIds: ['corrode_rend', 'corrode_dissolve'],
      charge: 1,
    };
    const frontTabState = makeFumeRun({ phase: 1, party: [frontOnlyAlly, metalBench] });
    const frontTabVm = projectRunStateToViewModel(frontTabState, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    const frontTabHint = resolveBossBattleTacticalHint(frontTabState, frontTabVm, CONTENT_PACK);
    expect(frontTabHint?.stepTag).toBe('蓄力打断');
    expect(frontTabHint?.highlightAction).toBeNull();
    expect(frontTabHint?.text).toContain('[Tab]');
    expect(frontTabHint?.text).toContain('锈牙裂甲');
    expect(frontTabHint?.text).toContain('清除护卫「棘蚀兽」打断蓄力');
    expect(findForbiddenTerm(frontTabHint!.text)).toBeNull();

    // Pure non-attacking active skill (seal_bulwark) cannot hit escort -> falls through to 后排狙击 fallback naming bench ally!
    const shieldOnlyAlly = {
      ...frontAnchor,
      speciesId: 'seal_stele',
      clan: 'seal' as const,
      element: 'earth' as const,
      skillIds: ['seal_bulwark'],
      charge: 0,
    };
    const fallbackState = makeFumeRun({ phase: 1, party: [shieldOnlyAlly, metalBench] });
    const fallbackVm = projectRunStateToViewModel(fallbackState, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    const fallbackHint = resolveBossBattleTacticalHint(fallbackState, fallbackVm, CONTENT_PACK);
    expect(fallbackHint?.stepTag).toBe('蓄力打断');
    expect(fallbackHint?.text).toContain('后排狙击');
    expect(fallbackHint?.text).toContain('檐鸣兽');
    expect(fallbackHint?.text).not.toContain('镇石覆印');
    expect(findForbiddenTerm(fallbackHint!.text)).toBeNull();
  });

  it('[@mon-fx handoff] enforces monotonic non-oscillating reducedStimulus shake (<=1px, 0 sign flips) and <3Hz drawUnleash flash throttle', () => {
    // (a) reducedStimulus shake: monotonic non-oscillating decay, zero sign flips, <= 1px across seeds
    for (const seed of [1, 7, 19, 42, 137]) {
      const stim = new BossStageDirector({ reducedStimulus: true });
      stim.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '焦瘴合围',
        detailTag: '护盾 +20 · 速度 +1',
        viewportWidth: 1280,
        viewportHeight: 720,
        seed,
      });

      let signX = 0;
      let signY = 0;
      let prevAbsX = Infinity;
      let prevAbsY = Infinity;
      let sawNonZero = false;

      for (let frame = 0; frame < 20; frame += 1) {
        stim.update(16);
        const off = stim.getShakeOffset();
        expect(Math.abs(off.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(off.y)).toBeLessThanOrEqual(1);
        if (off.x !== 0) {
          sawNonZero = true;
          const sx = Math.sign(off.x);
          if (signX === 0) signX = sx;
          else expect(sx).toBe(signX);
        }
        if (off.y !== 0) {
          const sy = Math.sign(off.y);
          if (signY === 0) signY = sy;
          else expect(sy).toBe(signY);
        }
        expect(Math.abs(off.x)).toBeLessThanOrEqual(prevAbsX + 1e-9);
        expect(Math.abs(off.y)).toBeLessThanOrEqual(prevAbsY + 1e-9);
        prevAbsX = Math.abs(off.x);
        prevAbsY = Math.abs(off.y);
      }
      expect(sawNonZero).toBe(true);
      expect(stim.getShakeOffset()).toEqual({ x: 0, y: 0 });
    }

    // (b) drawUnleash <3Hz flash throttle: back-to-back triggers within <334ms suppress repeated bright WAVE_FILLS sweep
    const fireWaveFill = paletteModule.withAlpha(paletteModule.ELEMENT_COLORS.fire, 0.24);
    const dir = new BossStageDirector();

    // Flash #1 at t=0: allowed bright sweep fill
    dir.triggerUltimateUnleashed({
      archetypeId: 'f3_fume',
      ultimateId: 'fume_blight',
      element: 'fire',
      totalDamage: 32,
      targetsHit: 1,
      targetRow: 'back',
    });
    dir.update(50); // t=50
    const rec1 = createMockCanvas();
    dir.drawOverlay(rec1.ctx, 1280, 720);
    expect(rec1.colors).toContain(fireWaveFill);
    assertArtCompliance(rec1);

    // Flash #2 at t=150ms (< 334ms since t=0): MUST suppress bright sweep fill and render calm outline ring
    dir.update(100); // t=150
    dir.triggerUltimateUnleashed({
      archetypeId: 'f3_fume',
      ultimateId: 'fume_blight',
      element: 'fire',
      totalDamage: 34,
      targetsHit: 1,
      targetRow: 'back',
    });
    dir.update(50); // t=200
    const rec2 = createMockCanvas();
    const arcSpy2 = vi.spyOn(rec2.ctx, 'arc');
    dir.drawOverlay(rec2.ctx, 1280, 720);
    expect(rec2.colors).not.toContain(fireWaveFill);
    expect(arcSpy2).toHaveBeenCalledTimes(1);
    // Calm back-snipe ring centers on allyBackSlots[0]
    expect(arcSpy2.mock.calls[0]?.[0]).toBeCloseTo(BATTLE_STAGE_SLOTS.allyBackSlots[0].x, 1);
    expect(arcSpy2.mock.calls[0]?.[1]).toBeCloseTo(BATTLE_STAGE_SLOTS.allyBackSlots[0].y, 1);
    assertArtCompliance(rec2);

    // Flash #3 at t=400ms (>= 334ms since t=0): allowed bright sweep fill again
    dir.update(200); // t=400
    dir.triggerUltimateUnleashed({
      archetypeId: 'f3_fume',
      ultimateId: 'fume_blight',
      element: 'fire',
      totalDamage: 36,
      targetsHit: 2,
      targetRow: 'all',
    });
    dir.update(50); // t=450
    const rec3 = createMockCanvas();
    dir.drawOverlay(rec3.ctx, 1280, 720);
    expect(rec3.colors).toContain(fireWaveFill);
    assertArtCompliance(rec3);

    // reset() resets visual clock & lastUnleashFlashMs so next fresh battle unleash flashes normally
    dir.reset();
    dir.triggerUltimateUnleashed({
      archetypeId: 'f3_fume',
      ultimateId: 'fume_blight',
      element: 'fire',
      totalDamage: 28,
      targetsHit: 1,
      targetRow: 'back',
    });
    dir.update(50);
    const recAfterReset = createMockCanvas();
    dir.drawOverlay(recAfterReset.ctx, 1280, 720);
    expect(recAfterReset.colors).toContain(fireWaveFill);
    assertArtCompliance(recAfterReset);
  });

  it('[f3_fume Red-Team P1/P2] enforces [Tab] when manually targeting boss with back-snipe skill, respects targeted second guard, passes explicit targetRow & wipe phase in ExploreScene/whispers, and avoids lethal bench swap advice', () => {
    const base = createRun(77, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'echo_well' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const bossUid = 'enemy_fume_audit';
    const add1Uid = 'enemy_thorn_audit';
    const add2Uid = 'enemy_summon_1_audit';
    const fumeState: RunState = {
      ...base,
      phase: 'battle',
      floor: 3,
      party: {
        ...base.party,
        activeIndex: 0,
        members: [
          { ...base.party.members[0]!, speciesId: 'echo_eave', element: 'metal', row: 'front', hp: 70, maxHp: 70, charge: 1, skillIds: ['echo_bell', 'echo_shatter', 'echo_wind'] },
          { ...base.party.members[1]!, speciesId: 'corrode_moss', element: 'wood', row: 'back', hp: 12, maxHp: 80, shield: 0, charge: 0 },
          { ...base.party.members[2]!, speciesId: 'echo_well', element: 'water', row: 'back', hp: 90, maxHp: 90, shield: 0, charge: 0 },
        ],
      },
      battle: {
        encounterId: 'enc_f3_boss_fume',
        isBoss: true,
        turn: 2,
        enemies: [
          {
            uid: bossUid, speciesId: 'corrode_fume', element: 'fire', clan: 'corrode', row: 'front',
            level: 3, hp: 50, maxHp: 58, atk: 14, def: 8, spd: 17, shield: 18,
            weakness: 0, hostility: 45, charge: 1, maxCharge: 4, powerScaleBp: 6000,
            skillIds: ['corrode_haze', 'corrode_sulfur', 'corrode_seep'], statuses: [], affixes: [],
          },
          {
            uid: add1Uid, speciesId: 'corrode_thorn', element: 'wood', clan: 'corrode', row: 'back',
            level: 3, hp: 46, maxHp: 46, atk: 12, def: 7, spd: 14, shield: 7,
            weakness: 0, hostility: 34, charge: 0, maxCharge: 4, powerScaleBp: 5200,
            skillIds: ['corrode_briar', 'corrode_gall'], statuses: [], affixes: [],
          },
          {
            uid: add2Uid, speciesId: 'corrode_moss', element: 'wood', clan: 'corrode', row: 'back',
            level: 3, hp: 36, maxHp: 36, atk: 8, def: 6, spd: 14, shield: 0,
            weakness: 0, hostility: 18, charge: 0, maxCharge: 4, powerScaleBp: 4320,
            skillIds: ['corrode_spore', 'corrode_bloom'], statuses: [], affixes: [],
          },
        ],
        enemyIntents: [
          { actorUid: bossUid, skillId: 'fume_blight', targetSide: 'player', targetRow: 'back', estimatedDamage: 28 },
          { actorUid: add1Uid, skillId: 'corrode_briar', targetSide: 'player', targetRow: 'front', estimatedDamage: 12 },
          { actorUid: add2Uid, skillId: 'corrode_spore', targetSide: 'player', targetRow: 'front', estimatedDamage: 8 },
        ],
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        skillCooldowns: {},
        awaitingAction: 'player',
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: bossUid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 30,
          chanceBp: 500,
          breakdown: { baseBp: 2200, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 1700 },
          bondCondition: { kind: 'min_weakness', value: 2 },
          conditionMet: false,
        },
        bossState: {
          archetypeId: 'f3_fume',
          bossUid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: {
            ultimateId: 'fume_blight',
            element: 'fire',
            targetRow: 'back',
            basePower: 46,
            pierceShield: false,
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
            interruptMinWeakness: 2,
            backlashDamageBp: 800,
            backlashWeakness: 2,
            backlashVulnerable: 1,
            applyCorrode: 2,
            applyVulnerable: 2,
          },
        },
      },
      lastEvents: [],
    };

    // [P1a] When player manually targeted boss (idx 0), back-snipe skill echo_bell MUST demand [Tab] (highlightAction: null)!
    const bossTargetedVm = projectRunStateToViewModel(fumeState, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    const manualHint = (resolveBossBattleTacticalHint as (s: RunState, v: UiViewModel, c?: typeof CONTENT_PACK, m?: boolean) => ReturnType<typeof resolveBossBattleTacticalHint>)(
      fumeState,
      bossTargetedVm,
      CONTENT_PACK,
      true,
    );
    expect(manualHint?.highlightAction).toBeNull();
    expect(manualHint?.text ?? '').toContain('[Tab]');

    // [P1b] When player manually targeted the SECOND living guard (add2Uid, idx 2), coach MUST highlight direct cast without [Tab]!
    const add2TargetedVm = projectRunStateToViewModel(fumeState, { content: CONTENT_PACK, selectedTargetIndex: 2 });
    const add2Hint = (resolveBossBattleTacticalHint as (s: RunState, v: UiViewModel, c?: typeof CONTENT_PACK, m?: boolean) => ReturnType<typeof resolveBossBattleTacticalHint>)(
      fumeState,
      add2TargetedVm,
      CONTENT_PACK,
      true,
    );
    expect(add2Hint?.highlightAction).toBe('skill0');
    expect(add2Hint?.text ?? '').not.toContain('[Tab]');
    expect(add2Hint?.text ?? '').toContain('苔蚀兽');

    // [P2-coach] Back-snipe fallback when bench ally [2] is lethalRisk MUST NOT advise switching into [2]!
    const noAddLethalState: RunState = {
      ...fumeState,
      party: {
        ...fumeState.party,
        members: [
          { ...fumeState.party.members[0]!, speciesId: 'seal_stele', element: 'earth', skillIds: ['seal_bulwark'] },
          { ...fumeState.party.members[1]!, hp: 10, maxHp: 80 },
          { ...fumeState.party.members[2]!, hp: 0 },
        ],
      },
      battle: {
        ...fumeState.battle!,
        enemies: [fumeState.battle!.enemies[0]!],
        enemyIntents: [fumeState.battle!.enemyIntents[0]!],
      },
    };
    const noAddVm = projectRunStateToViewModel(noAddLethalState, { content: CONTENT_PACK });
    const patchedVm: UiViewModel = {
      ...noAddVm,
      party: noAddVm.party.map((u, idx) =>
        idx === 1 && u.switchForecast !== undefined
          ? { ...u, switchForecast: { ...u.switchForecast, estimatedIncomingDamage: 40, estimatedNetDamage: 40, lethalRisk: true } }
          : u,
      ),
    };
    const lethalFallback = resolveBossBattleTacticalHint(noAddLethalState, patchedVm, CONTENT_PACK);
    expect(lethalFallback?.text ?? '').toContain('后排狙击');
    expect(lethalFallback?.text ?? '').not.toContain('按 [2] 换阵');

    // [P2-whisper] Simultaneous P1 interrupt + P1->P2 whisper shows 「赤瘴狙阵」, and P2 wipe whisper shows 「焦瘴覆阵」!
    const simIntWhisperVm = projectRunStateToViewModel({
      ...fumeState,
      battle: { ...fumeState.battle!, bossState: { ...fumeState.battle!.bossState!, phase: 2, charge: null } },
      lastEvents: [
        { type: 'boss_phase_changed', bossUid, archetypeId: 'f3_fume', fromPhase: 1, toPhase: 2, shieldGained: 22, spdDelta: 1 } satisfies BossSimEvent,
        { type: 'boss_charge_interrupted', bossUid, ultimateId: 'fume_blight', reason: 'charge_lock', selfDamage: 0, weaknessApplied: 2, vulnerableApplied: 1 } satisfies BossSimEvent,
      ],
    }, { content: CONTENT_PACK });
    expect(simIntWhisperVm.latestEventLine ?? '').toContain('打断成功');
    expect(simIntWhisperVm.latestEventLine ?? '').toContain('赤瘴狙阵');

    const p2WipeWhisperVm = projectRunStateToViewModel({
      ...fumeState,
      phase: 'gameover',
      battle: null,
      lastEvents: [
        { type: 'boss_phase_changed', bossUid, archetypeId: 'f3_fume', fromPhase: 1, toPhase: 2, shieldGained: 22, spdDelta: 1 } satisfies BossSimEvent,
        { type: 'boss_ultimate_unleashed', bossUid, ultimateId: 'fume_blight', element: 'fire', totalDamage: 48, targetsHit: 1 } satisfies BossSimEvent,
      ],
    }, { content: CONTENT_PACK });
    expect(p2WipeWhisperVm.latestEventLine ?? '').toContain('焦瘴覆阵');

    // [P2-ExploreScene] Phase 2 single-survivor 焦瘴覆阵 wipe passes targetRow:'all' (NOT back-snipe!) & phase 2 name
    interface SceneUltAccess {
      bossStageDirector: BossStageDirector;
      audio: { playCue(c: string, o?: unknown): void; playElementalCombatSfx(o: unknown): void };
      triggerFeedbackForStep(s: RunState, v: UiViewModel, p: BattleView | null, flush?: boolean): void;
      dispose(): void;
    }
    const scene = new ExploreScene() as unknown as SceneUltAccess;
    try {
      const ultSpy = vi.spyOn(scene.bossStageDirector, 'triggerUltimateUnleashed');
      const prevP2Vm = projectRunStateToViewModel({
        ...fumeState,
        battle: {
          ...fumeState.battle!,
          bossState: { ...fumeState.battle!.bossState!, phase: 2, charge: { ...fumeState.battle!.bossState!.charge!, targetRow: 'all' } },
        },
      }, { content: CONTENT_PACK });
      const wipeState: RunState = {
        ...fumeState,
        phase: 'gameover',
        battle: null,
        lastEvents: [
          { type: 'boss_phase_changed', bossUid, archetypeId: 'f3_fume', fromPhase: 1, toPhase: 2, shieldGained: 22, spdDelta: 1 } satisfies BossSimEvent,
          { type: 'boss_ultimate_unleashed', bossUid, ultimateId: 'fume_blight', element: 'fire', totalDamage: 44, targetsHit: 1 } satisfies BossSimEvent,
        ],
      };
      scene.bossStageDirector.reset();
      scene.triggerFeedbackForStep(wipeState, projectRunStateToViewModel(wipeState, { content: CONTENT_PACK }), prevP2Vm.battle, true);
      expect(ultSpy).toHaveBeenCalledWith(expect.objectContaining({ ultimateName: '焦瘴覆阵', targetRow: 'all' }));
      ultSpy.mockRestore();
    } finally {
      scene.dispose();
    }
  });

  it('renders f5_warden_brazier 3-phase climax HUD (Ⅰ/Ⅲ→Ⅱ/Ⅲ→Ⅲ/Ⅲ, 65% & 30% notches, crimson-gold P3 accent, 终夜伏诛 · 破晓归亭) with zero steady-state measureText & zero withAlpha()', () => {
    const b1 = getBossPresentationMeta('f5_warden_brazier', 1, 'brazier_cataclysm', 'metal');
    const b2 = getBossPresentationMeta('f5_warden_brazier', 2, 'brazier_cataclysm', 'fire');
    const b3 = getBossPresentationMeta('f5_warden_brazier', 3, 'brazier_cataclysm', 'earth');
    expect(b1).toMatchObject({
      archetypeId: 'f5_warden_brazier',
      floor: 5,
      bossName: '炉烬兽',
      bossTitle: '镇渊古炉 · 炉烬兽',
      entranceSubtitleTag: '第 5 层 · 镇渊古炉',
      defeatTitle: '终夜伏诛 · 破晓归亭',
      phase: 1,
      maxPhases: 3,
      phaseTitle: '铸铜镇殿',
      phaseThresholdsBp: [6500, 3000],
      ultimateName: '熔铜镇压',
      elementCounterLabel: '惧火',
    });
    expect(b1.warningSummary.length).toBeLessThanOrEqual(28);
    expect(findForbiddenTerm(`${b1.bossTitle} ${b1.warningSummary} ${b1.defeatTitle}`)).toBeNull();
    expect(b2).toMatchObject({ phase: 2, phaseTitle: '赤炉焚渊', ultimateName: '焚渊赤炉', elementCounterLabel: '惧水' });
    expect(b3).toMatchObject({ phase: 3, phaseTitle: '终夜融炉', ultimateName: '破晓熔灾', elementCounterLabel: '惧木' });
    expect(resolveBossUltimateDisplayName('brazier_cataclysm', 1)).toBe('熔铜镇压');
    expect(resolveBossUltimateDisplayName('brazier_cataclysm', 2)).toBe('焚渊赤炉');
    expect(resolveBossUltimateDisplayName('brazier_cataclysm', 3)).toBe('破晓熔灾');
    expect(getBossPresentationMeta('f3_abyss', 2).defeatTitle).toBe('镇守伏诛 · 古庭解封');

    const makeBrazierHud = (phase: 1 | 2 | 3): BossStageHudView => {
      const el = phase === 1 ? 'metal' : phase === 2 ? 'fire' : 'earth';
      const hp = phase === 1 ? 190 : phase === 2 ? 110 : 52;
      const meta = getBossPresentationMeta('f5_warden_brazier', phase, 'brazier_cataclysm', el);
      return {
        archetypeId: 'f5_warden_brazier',
        bossName: meta.bossName,
        bossTitle: meta.bossTitle,
        clan: 'ember',
        element: el,
        hp,
        maxHp: 210,
        shield: phase === 1 ? 24 : phase === 2 ? 24 : 20,
        phase,
        maxPhases: 3,
        phaseTitle: meta.phaseTitle,
        phaseThresholdsBp: [6500, 3000],
        weakness: 1,
        enrageStacks: 0,
        effectiveHostility: 50,
        isSelectedTarget: true,
        hasLivingAdds: false,
        intentSummary: null,
        charge: {
          ultimateId: 'brazier_cataclysm',
          ultimateName: meta.ultimateName,
          element: el,
          remainingTurns: 1,
          interruptLabel: formatInterruptInstruction(['counter_element', 'min_weakness', 'charge_lock'], el, 2),
          targetSummary: '全阵',
          targetRow: 'all',
          estimatedPower: phase === 1 ? 30 : phase === 2 ? 36 : 42,
          pierceShield: phase >= 2,
        },
      };
    };

    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      // Phase 1: Ⅰ/Ⅲ + BOTH 65% and 30% threshold labels drawn without overlap, no double "炉烬兽 · 炉烬兽"
      for (const vw of [1280, 1024] as const) {
        const recP1 = createMockCanvas();
        drawBossHudBar(recP1.ctx, makeBrazierHud(1), 0.3, false, vw);
        const labels1 = recP1.texts.map((t) => t.text);
        expect(labels1).toContain('Ⅰ/Ⅲ');
        expect(labels1).toContain('惧火');
        expect(labels1).toContain('65%');
        expect(labels1).toContain('30%');
        expect(labels1).not.toContain('穿盾');
        expect(labels1.some((s) => s.includes('镇渊古炉 · 炉烬兽') && !s.includes('炉烬兽 · 炉烬兽'))).toBe(true);
        const t30 = recP1.texts.find((t) => t.text === '30%')!;
        const t65 = recP1.texts.find((t) => t.text === '65%')!;
        expect(t65.x).toBeGreaterThan(t30.x + 24);
        assertArtCompliance(recP1);
        const afterF1 = recP1.measureCalls;
        drawBossHudBar(recP1.ctx, makeBrazierHud(1), 0.35, false, vw);
        expect(recP1.measureCalls).toBe(afterF1);
      }

      // Phase 2: Ⅱ/Ⅲ + 65% dimmed (hidden), 30% still bright, 穿盾 + 焚渊赤炉 + 惧水
      const recP2 = createMockCanvas();
      drawBossHudBar(recP2.ctx, makeBrazierHud(2), 0.5, false, 1280);
      const labels2 = recP2.texts.map((t) => t.text);
      expect(labels2).toContain('Ⅱ/Ⅲ');
      expect(labels2).toContain('惧水');
      expect(labels2).toContain('穿盾');
      expect(labels2).toContain('30%');
      expect(labels2).not.toContain('65%');
      expect(labels2.some((s) => s.includes('焚渊赤炉'))).toBe(true);
      assertArtCompliance(recP2);

      // Phase 3: Ⅲ/Ⅲ + molten crimson-gold climax accent (dangerCoral + amberBright) + 终夜融炉 + 破晓熔灾 + 惧木
      const recP3 = createMockCanvas();
      drawBossHudBar(recP3.ctx, makeBrazierHud(3), 0.7, true, 1280);
      const labels3 = recP3.texts.map((t) => t.text);
      expect(labels3).toContain('Ⅲ/Ⅲ');
      expect(labels3).toContain('惧木');
      expect(labels3).toContain('穿盾');
      expect(labels3).not.toContain('65%');
      expect(labels3).not.toContain('30%');
      expect(labels3.some((s) => s.includes('终夜融炉'))).toBe(true);
      expect(labels3.some((s) => s.includes('破晓熔灾'))).toBe(true);
      expect(recP3.colors).toContain(paletteModule.PALETTE.dangerCoral);
      expect(recP3.colors).toContain(paletteModule.PALETTE.amberBright);
      assertArtCompliance(recP3);

      // Floor 5 climax defeat ceremony renders 终夜伏诛 · 破晓归亭 (slain) & 终夜归契 · 破晓归亭 (pacted)
      const dir = new BossStageDirector();
      dir.triggerBossDefeated({
        archetypeId: 'f5_warden_brazier',
        maxPhases: 3,
        outcome: 'slain',
        bossName: '镇渊古炉 · 炉烬兽',
        rewardSummary: '全队回血 +36',
      });
      dir.update(240);
      const recDefeat = createMockCanvas();
      dir.drawOverlay(recDefeat.ctx, 1280, 720);
      expect(recDefeat.texts.some((t) => t.text === '终夜伏诛 · 破晓归亭')).toBe(true);
      assertArtCompliance(recDefeat);

      dir.reset();
      dir.triggerBossDefeated({
        archetypeId: 'f5_warden_brazier',
        maxPhases: 3,
        outcome: 'pacted',
        bossName: '镇渊古炉 · 炉烬兽',
        rewardSummary: '全队回血 +36',
      });
      dir.update(240);
      const recPactDefeat = createMockCanvas();
      dir.drawOverlay(recPactDefeat.ctx, 1280, 720);
      expect(recPactDefeat.texts.some((t) => t.text === '终夜归契 · 破晓归亭')).toBe(true);
      assertArtCompliance(recPactDefeat);

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });

  it('[Live-16792 Polish] lifts summon arrival floating badge cleanly above back-row [J] 越排满伤 unit tag and below Boss HUD charge strip', () => {
    const backPillTopY = BATTLE_STAGE_SLOTS.foeBackSlots[0].y - 84 * 0.5 - 20 - 10; // 262
    const hudChargeBottomY = resolveBossHudLayout(1280).chargeStripY + resolveBossHudLayout(1280).chargeHeight; // 186

    for (const slotPos of BATTLE_STAGE_SLOTS.foeBackSlots) {
      for (const opts of [
        { reducedMotion: false, reducedStimulus: false },
        { reducedMotion: false, reducedStimulus: true },
        { reducedMotion: true, reducedStimulus: false },
      ] as const) {
        const dir = new BossStageDirector(opts);
        dir.triggerSummonArrival({ speciesName: '苔蚀兽', slotPos });
        for (const stepMs of [20, 220, 180] as const) {
          dir.update(stepMs);
          for (const [w, h] of [[1280, 720], [1024, 640]] as const) {
            const rec = createMockCanvas();
            dir.drawOverlay(rec.ctx, w, h);
            const badgeText = rec.texts.find((t) => t.text === '增援入阵 · 苔蚀兽');
            expect(badgeText).toBeDefined();
            const badgeTop = badgeText!.y - 13.5;
            const badgeBottom = badgeTop + 26;
            expect(badgeTop).toBeGreaterThanOrEqual(hudChargeBottomY + 16);
            expect(badgeBottom).toBeLessThanOrEqual(backPillTopY - 2);
            assertArtCompliance(rec);
          }
        }
      }
    }
  });

  it('[R37-5] enforces zero per-frame heap allocation in drawElementShiftBadge and validates P2 metal->fire & P3 fire->earth bounds', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/render/bossStage.ts'), 'utf8');
    const fnStart = src.indexOf('private drawElementShiftBadge(');
    const fnEnd = src.indexOf('private drawSummon(', fnStart);
    expect(fnStart).toBeGreaterThan(0);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const shiftBadgeSrc = src.slice(fnStart, fnEnd);
    expect(shiftBadgeSrc).not.toContain('resolveBossHudLayout(');
    expect(shiftBadgeSrc).not.toContain('const blockers');
    expect(shiftBadgeSrc).not.toContain('const candidates');
    expect(shiftBadgeSrc).not.toContain('.some(');
    expect(shiftBadgeSrc).not.toContain('.filter(');

    for (const [fromEl, toEl, expectedText, toPhase, title] of [
      ['metal', 'fire', '五行转相 · 金→火（改惧水）', 2, '赤炉焚渊'],
      ['fire', 'earth', '五行转相 · 火→土（改惧木）', 3, '终夜融炉'],
    ] as const) {
      const dir = new BossStageDirector();
      dir.triggerUltimateUnleashed({
        archetypeId: 'f5_warden_brazier',
        ultimateId: 'brazier_cataclysm',
        ultimateName: toPhase === 2 ? '焚渊赤炉' : '破晓熔灾',
        element: toEl,
        totalDamage: 48,
        targetsHit: 3,
      });
      dir.triggerPhaseChange({
        fromPhase: toPhase === 2 ? 1 : 2,
        toPhase,
        phaseTitle: title,
        detailTag: toPhase === 2 ? '护盾 +24 · 速度 +2' : '护盾 +20 · 速度 +2',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        viewportWidth: 1280,
        viewportHeight: 720,
        seed: 55,
      });
      dir.triggerElementShift({
        fromElement: fromEl,
        toElement: toEl,
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        seed: 55,
      });
      dir.update(180);

      for (const [w, h] of [[1280, 720], [1024, 640]] as const) {
        const rec = createMockCanvas();
        dir.drawOverlay(rec.ctx, w, h);
        const shiftText = rec.texts.find((t) => t.text === expectedText);
        const phaseText = rec.texts.find((t) => t.text.includes(title));
        const ultText = rec.texts.find((t) => t.text.includes('绝技倾泻'));
        expect(shiftText).toBeDefined();
        expect(phaseText).toBeDefined();
        expect(ultText).toBeDefined();
        const shiftTop = shiftText!.y - 14;
        const shiftBot = shiftText!.y + 14;
        const ultTop = ultText!.y - 23;
        const ultBot = ultText!.y + 43;
        const phaseTop = phaseText!.y - 26;
        const phaseBot = phaseText!.y + 52;
        expect(shiftTop).toBeGreaterThanOrEqual(192);
        expect(shiftBot <= ultTop || shiftTop >= ultBot).toBe(true);
        expect(shiftBot <= phaseTop || shiftTop >= phaseBot).toBe(true);
        assertArtCompliance(rec);
      }
    }
  });

  it('[Live-Playtest 0-Adds Fix] omits 清除护卫 from interrupt strip & whisper when hasLivingAdds=false and coaches bench charge_lock interrupter with lethalRisk guard', () => {
    expect(formatInterruptInstruction(['clear_adds', 'min_weakness', 'charge_lock'], 'fire', 2, true)).toBe(
      '任一打断：清除护卫 或 施弱至≥2 或 施加封能',
    );
    expect(formatInterruptInstruction(['clear_adds', 'min_weakness', 'charge_lock'], 'fire', 2, false)).toBe(
      '任一打断：施弱至≥2 或 施加封能',
    );
    expect(formatInterruptInstruction(['clear_adds', 'charge_lock'], 'fire', 2, false)).toBe('打断：施加封能');
    expect(formatInterruptInstruction(['clear_adds'], 'fire', 2, false)).toBe('打断：清除护卫');

    const base = createRun(88, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'echo_well' }, { speciesId: 'seal_jade' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const bossUid = 'foe_fume_zero_adds';
    const deadAddUid = 'foe_thorn_dead';
    const zeroAddFumeState: RunState = {
      ...base,
      floor: 3,
      phase: 'battle',
      party: {
        ...base.party,
        activeIndex: 0,
        members: [
          { ...base.party.members[0]!, speciesId: 'echo_eave', element: 'metal', row: 'front', hp: 78, maxHp: 84, charge: 0, skillIds: ['echo_bell', 'echo_shatter', 'echo_wind'] },
          { ...base.party.members[1]!, speciesId: 'echo_well', element: 'water', row: 'back', hp: 84, maxHp: 84, shield: 0, charge: 0, skillIds: ['echo_ripple', 'echo_lullaby', 'uni_night_tide'] },
          { ...base.party.members[2]!, speciesId: 'seal_jade', element: 'wood', row: 'back', hp: 82, maxHp: 82, shield: 0, charge: 0 },
        ],
      },
      battle: {
        encounterId: 'enc_f3_boss_fume',
        isBoss: true,
        turn: 2,
        awaitingAction: 'player',
        enemies: [
          {
            uid: bossUid, speciesId: 'corrode_fume', element: 'fire', clan: 'corrode', row: 'front',
            level: 3, hp: 92, maxHp: 120, atk: 16, def: 8, spd: 14, shield: 18,
            weakness: 0, hostility: 35, charge: 1, maxCharge: 4, powerScaleBp: 6000,
            skillIds: ['corrode_haze', 'corrode_sulfur', 'corrode_seep'], statuses: [], affixes: [],
          },
          {
            uid: deadAddUid, speciesId: 'corrode_thorn', element: 'wood', clan: 'corrode', row: 'back',
            level: 3, hp: 0, maxHp: 46, atk: 12, def: 7, spd: 12, shield: 0,
            weakness: 0, hostility: 20, charge: 0, maxCharge: 4, powerScaleBp: 5200,
            skillIds: ['corrode_briar', 'corrode_gall'], statuses: [], affixes: [],
          },
        ],
        enemyIntents: [
          { actorUid: bossUid, skillId: 'fume_blight', targetSide: 'player', targetRow: 'back', estimatedDamage: 0 },
        ],
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        skillCooldowns: {},
        pactAttempts: 0,
        maxPactAttempts: 2,
        pactTargetUid: bossUid,
        pactFactors: {
          weakness: 0, sameClanCount: 0, hostility: 20, chanceBp: 1500,
          breakdown: { baseBp: 2200, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 700 },
          bondCondition: { kind: 'min_weakness', value: 2 }, conditionMet: false,
        },
        bossState: {
          archetypeId: 'f3_fume',
          bossUid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: {
            ultimateId: 'fume_blight',
            element: 'fire',
            targetRow: 'back',
            basePower: 46,
            pierceShield: false,
            remainingTurns: 2,
            totalTurns: 2,
            interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
            interruptMinWeakness: 2,
            backlashDamageBp: 800,
            backlashWeakness: 2,
            backlashVulnerable: 1,
          },
        },
      },
      lastEvents: [
        {
          type: 'boss_charge_started',
          bossUid,
          ultimateId: 'fume_blight',
          element: 'fire',
          remainingTurns: 2,
          shieldGained: 18,
          interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
        } satisfies BossSimEvent,
      ],
    };

    const vmZero = projectRunStateToViewModel(zeroAddFumeState, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    expect(vmZero.battle?.bossStage?.hasLivingAdds).toBe(false);
    expect(vmZero.battle?.bossStage?.charge?.interruptLabel).toBe('任一打断：施弱至≥2 或 施加封能');
    expect(vmZero.latestEventLine).toContain('任一打断：施弱至≥2 或 施加封能');
    expect(vmZero.latestEventLine).not.toContain('清除护卫');

    const recHud = createMockCanvas();
    drawBossHudBar(recHud.ctx, {
      ...vmZero.battle!.bossStage!,
      hasLivingAdds: false,
      charge: {
        ...vmZero.battle!.bossStage!.charge!,
        interruptLabel: '任一打断：清除护卫 或 施弱至≥2 或 施加封能',
      },
    }, 0.4, false, 1280);
    const hudTexts = recHud.texts.map((t) => t.text);
    expect(hudTexts).toContain('任一打断：施弱至≥2 或 施加封能');
    expect(hudTexts.some((s) => s.includes('清除护卫'))).toBe(false);

    const coachHint = resolveBossBattleTacticalHint(zeroAddFumeState, vmZero, CONTENT_PACK);
    expect(coachHint?.stepTag).toBe('蓄力打断');
    expect(coachHint?.text).toContain('[2]');
    expect(coachHint?.text).toContain('井鸣兽');
    expect(coachHint?.text).toContain('夜泉敛气');
    expect(coachHint?.text).toContain('施加封能');

    const lethalBenchVm: UiViewModel = {
      ...vmZero,
      party: vmZero.party.map((u, idx) =>
        idx === 1 && u.switchForecast !== undefined
          ? { ...u, switchForecast: { ...u.switchForecast, estimatedIncomingDamage: 90, estimatedNetDamage: 90, lethalRisk: true } }
          : u,
      ),
    };
    const safeHint = resolveBossBattleTacticalHint(zeroAddFumeState, lethalBenchVm, CONTENT_PACK);
    expect(safeHint?.text ?? '').not.toContain('切出「井鸣兽」');
    expect(safeHint?.text ?? '').not.toContain('按 [2] 换阵');
  });

  it('supports f5_warden_brazier 3-phase switch forecasts (P1->P2 & P2->P3 carried charges), whispers, ExploreScene wiring, 3-phase pact lock, and P1->P2->P3 element-pivot coach', () => {
    const base = createRun(99, {
      starterParty: [{ speciesId: 'ember_candle' }, { speciesId: 'echo_well' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const bossUid = 'foe_brazier_f5';
    const makeBrazierRun = (opts: {
      readonly phase: 1 | 2 | 3;
      readonly bossHp?: number;
      readonly bossShield?: number;
      readonly remainingTurns?: number;
      readonly charging?: boolean;
      readonly party?: RunState['party']['members'];
      readonly lastEvents?: RunState['lastEvents'];
      readonly runPhase?: RunState['phase'];
      readonly noBattle?: boolean;
    }): RunState => {
      const el = opts.phase === 1 ? ('metal' as const) : opts.phase === 2 ? ('fire' as const) : ('earth' as const);
      const basePower = opts.phase === 1 ? 220 : opts.phase === 2 ? 280 : 360;
      const pierceShield = opts.phase >= 2;
      const bossUnit = {
        uid: bossUid, speciesId: 'ember_brazier', element: el, clan: 'ember' as const, row: 'front' as const,
        level: 5, hp: opts.bossHp ?? (opts.phase === 1 ? 180 : opts.phase === 2 ? 110 : 50), maxHp: 210,
        atk: 20, def: 11, spd: opts.phase === 1 ? 8 : opts.phase === 2 ? 10 : 12,
        shield: opts.bossShield ?? 20, weakness: 0, hostility: 50, charge: 1, maxCharge: 4, powerScaleBp: 6800,
        skillIds: ['ember_kindle', 'ember_molten', 'ember_stoke'], statuses: [], affixes: [],
      };
      return {
        ...base,
        floor: 5,
        maxFloors: 5,
        phase: opts.runPhase ?? 'battle',
        party: opts.party !== undefined ? { ...base.party, activeIndex: 0, members: opts.party } : base.party,
        battle: opts.noBattle ? null : {
          encounterId: 'enc_f5_elite_warden_brazier',
          isBoss: true,
          turn: 3,
          awaitingAction: 'player',
          enemies: [bossUnit],
          enemyIntents: [
            {
              actorUid: bossUid,
              skillId: 'brazier_cataclysm',
              targetSide: 'player',
              targetRow: 'all',
              estimatedDamage: opts.remainingTurns === 2 ? 0 : 132,
            },
          ],
          enemyShieldBroken: (opts.bossShield ?? 20) === 0,
          brokenEnemyUids: (opts.bossShield ?? 20) === 0 ? [bossUid] : [],
          enemyAdvantageHits: 0,
          enemyEnrageStacks: 0,
          skillCooldowns: {},
          pactAttempts: 0,
          maxPactAttempts: 2,
          pactTargetUid: bossUid,
          pactFactors: {
            weakness: 0, sameClanCount: 0, hostility: 30, chanceBp: 1200,
            breakdown: { baseBp: 1900, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 700 },
            bondCondition: { kind: 'hp_below_pct', value: 50 },
            conditionMet: opts.phase >= 3 && bossUnit.hp * 100 < bossUnit.maxHp * 50,
          },
          bossState: {
            archetypeId: 'f5_warden_brazier',
            bossUid,
            phase: opts.phase,
            maxPhases: 3,
            phaseThresholdsBp: [6500, 3000],
            turnsSinceCharge: 0,
            summonCount: 0,
            charge: opts.charging === false ? null : {
              ultimateId: 'brazier_cataclysm',
              element: el,
              targetRow: 'all',
              basePower,
              pierceShield,
              remainingTurns: opts.remainingTurns ?? 1,
              totalTurns: 2,
              interruptKinds:
                opts.phase === 1
                  ? ['shield_break', 'counter_element', 'charge_lock']
                  : opts.phase === 2
                    ? ['counter_element', 'min_weakness', 'charge_lock']
                    : ['counter_element', 'shield_break', 'charge_lock'],
              ...(opts.phase === 2 ? { interruptMinWeakness: 2 } : {}),
              backlashDamageBp: opts.phase === 1 ? 800 : opts.phase === 2 ? 900 : 1000,
              backlashWeakness: 2,
              backlashVulnerable: opts.phase === 1 ? 1 : 2,
              applyVulnerable: 2,
              applySelfEmber: opts.phase === 1 ? 1 : 2,
            },
          },
        },
        lastEvents: opts.lastEvents ?? [],
      };
    };

    // 1. Mid-switch P1->P2 carried-charge upgrade: crossing 65% HP upgrades Metal non-pierce (220) -> Fire PIERCE (280, +2 ember) bypassing shield!
    const anchor = { ...base.party.members[0]!, speciesId: 'seal_stele', element: 'earth' as const, row: 'front' as const, hp: 110, maxHp: 110, spd: 12, shield: 0 };
    const metalShieldOnEnter = {
      ...base.party.members[1]!,
      speciesId: 'echo_chime',
      clan: 'echo' as const,
      element: 'metal' as const,
      row: 'back' as const,
      hp: 90,
      maxHp: 90,
      def: 10,
      atk: 26,
      spd: 12,
      shield: 160,
      skillIds: ['uni_stone_step', 'echo_toll', 'echo_shatter'],
    };
    const p1StayVm = projectRunStateToViewModel(
      makeBrazierRun({ phase: 1, bossHp: 195, bossShield: 0, remainingTurns: 1, party: [anchor, metalShieldOnEnter] }),
      { content: CONTENT_PACK },
    );
    const p1CrossP2Vm = projectRunStateToViewModel(
      makeBrazierRun({ phase: 1, bossHp: 138, bossShield: 0, remainingTurns: 1, party: [anchor, metalShieldOnEnter] }),
      { content: CONTENT_PACK },
    );
    expect(p1StayVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(0);
    expect(p1CrossP2Vm.party[1]?.switchForecast?.estimatedNetDamage).toBeGreaterThanOrEqual(200);

    // 2. Mid-switch P2->P3 carried-charge upgrade: crossing 30% HP shifts Fire (280) -> Earth PIERCE (360, +3 transition ember) hitting Water for 1.35x!
    const waterOnEnter = { ...metalShieldOnEnter, element: 'water' as const, shield: 40 };
    const p2StayVm = projectRunStateToViewModel(
      makeBrazierRun({ phase: 2, bossHp: 110, bossShield: 0, remainingTurns: 1, party: [anchor, waterOnEnter] }),
      { content: CONTENT_PACK },
    );
    const p2CrossP3Vm = projectRunStateToViewModel(
      makeBrazierRun({ phase: 2, bossHp: 65, bossShield: 0, remainingTurns: 1, party: [anchor, waterOnEnter] }),
      { content: CONTENT_PACK },
    );
    expect(p2CrossP3Vm.party[1]!.switchForecast!.estimatedNetDamage).toBeGreaterThan(
      p2StayVm.party[1]!.switchForecast!.estimatedNetDamage + 120,
    );

    // 3. 3-phase pact lock HUD & tactical coach (Phase 1 & Phase 2 locked -> 1/3 阶 & 2/3 阶; Phase 3 unlocked!)
    const p1LockedState = makeBrazierRun({ phase: 1, bossHp: 180, bossShield: 0, charging: false });
    const p1LockedVm = projectRunStateToViewModel(p1LockedState, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    expect(p1LockedVm.battle?.binding?.conditionMet).toBe(false);
    const p1LockHint = resolveBossBattleTacticalHint(p1LockedState, p1LockedVm, CONTENT_PACK);
    expect(p1LockHint?.text ?? '').toContain('压入终阶');

    const p2LockedLowHpState = makeBrazierRun({ phase: 2, bossHp: 90, bossShield: 0, charging: false });
    const p2LockedVm = projectRunStateToViewModel(p2LockedLowHpState, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    expect(p2LockedVm.battle?.binding?.conditionMet).toBe(false);
    expect(p2LockedVm.battle?.binding?.bondConditionLabel).toContain('2/3 阶');
    const p2LockHint = resolveBossBattleTacticalHint(p2LockedLowHpState, p2LockedVm, CONTENT_PACK);
    expect(p2LockHint?.text ?? '').toContain('2/3 阶');
    expect(p2LockHint?.text ?? '').not.toContain('先将镇守压入终阶（需先将镇守压入终阶');

    const p3UnlockedState = makeBrazierRun({ phase: 3, bossHp: 50, bossShield: 0, charging: false });
    const p3UnlockedVm = projectRunStateToViewModel(p3UnlockedState, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    expect(p3UnlockedVm.battle?.binding?.conditionMet).toBe(true);
    const p3UnlockHint = resolveBossBattleTacticalHint(p3UnlockedState, p3UnlockedVm, CONTENT_PACK);
    expect(p3UnlockHint?.stepTag).toBe('破盾契机');

    // 4. Whispers for P2->P3 phase+element shift (R5 改惧木, no 改惧木行), P2 charge_started 穿盾, P3 wipe, P2 interrupt, and Floor 5 climax defeat
    const p3ShiftWhisperVm = projectRunStateToViewModel(
      makeBrazierRun({
        phase: 3,
        lastEvents: [
          { type: 'boss_phase_changed', bossUid, archetypeId: 'f5_warden_brazier', fromPhase: 2, toPhase: 3, shieldGained: 36, spdDelta: 2 } satisfies BossSimEvent,
          { type: 'boss_element_shifted', bossUid, fromElement: 'fire', toElement: 'earth', phase: 3 } satisfies BossSimEvent,
        ],
      }),
      { content: CONTENT_PACK },
    );
    expect(p3ShiftWhisperVm.latestEventLine).toContain('转入三阶段「终夜融炉」');
    expect(p3ShiftWhisperVm.latestEventLine).toContain('五行转为土行（改惧木）！');
    expect(p3ShiftWhisperVm.latestEventLine).not.toContain('改惧木行');
    expect(findForbiddenTerm(p3ShiftWhisperVm.latestEventLine!)).toBeNull();

    const p2ChargeWhisperVm = projectRunStateToViewModel(
      makeBrazierRun({
        phase: 2,
        lastEvents: [
          { type: 'boss_charge_started', bossUid, ultimateId: 'brazier_cataclysm', element: 'fire', remainingTurns: 2, shieldGained: 36, interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'] } satisfies BossSimEvent,
        ],
      }),
      { content: CONTENT_PACK },
    );
    expect(p2ChargeWhisperVm.latestEventLine).toContain('焚渊赤炉');
    expect(p2ChargeWhisperVm.latestEventLine).toContain('穿盾');

    const p3WipeWhisperVm = projectRunStateToViewModel(
      makeBrazierRun({
        phase: 3,
        runPhase: 'gameover',
        noBattle: true,
        lastEvents: [
          { type: 'boss_ultimate_unleashed', bossUid, ultimateId: 'brazier_cataclysm', element: 'earth', totalDamage: 92, targetsHit: 3 } satisfies BossSimEvent,
        ],
      }),
      { content: CONTENT_PACK },
    );
    expect(p3WipeWhisperVm.latestEventLine).toContain('破晓熔灾');

    const p2IntWhisperVm = projectRunStateToViewModel(
      makeBrazierRun({
        phase: 3,
        lastEvents: [
          { type: 'boss_phase_changed', bossUid, archetypeId: 'f5_warden_brazier', fromPhase: 2, toPhase: 3, shieldGained: 36, spdDelta: 2 } satisfies BossSimEvent,
          { type: 'boss_charge_interrupted', bossUid, ultimateId: 'brazier_cataclysm', reason: 'counter_element', selfDamage: 16, weaknessApplied: 2, vulnerableApplied: 2 } satisfies BossSimEvent,
        ],
      }),
      { content: CONTENT_PACK },
    );
    expect(p2IntWhisperVm.latestEventLine).toContain('焚渊赤炉');

    const f5DefeatWhisperVm = projectRunStateToViewModel(
      makeBrazierRun({
        phase: 3,
        runPhase: 'victory',
        noBattle: true,
        lastEvents: [
          { type: 'boss_defeated', bossUid, archetypeId: 'f5_warden_brazier', floor: 5, finalPhase: 3, outcome: 'slain', partyHealAmount: 30, relicRewardGranted: false } satisfies BossSimEvent,
        ],
      }),
      { content: CONTENT_PACK },
    );
    expect(f5DefeatWhisperVm.latestEventLine).toContain('终夜伏诛 · 破晓归亭');
    expect(f5DefeatWhisperVm.latestEventLine).not.toContain('石阶解封');

    // 5. ExploreScene.triggerFeedbackForStep 3-phase wiring (P3 wipe -> 破晓熔灾, Floor 5 defeat -> 终夜伏诛 · 破晓归亭 without duplicate bossName)
    interface SceneBrazierAccess {
      bossStageDirector: BossStageDirector;
      triggerFeedbackForStep(s: RunState, v: UiViewModel, p: BattleView | null, flush?: boolean): void;
      dispose(): void;
    }
    const scene = new ExploreScene() as unknown as SceneBrazierAccess;
    try {
      const ultSpy = vi.spyOn(scene.bossStageDirector, 'triggerUltimateUnleashed');
      const defeatSpy = vi.spyOn(scene.bossStageDirector, 'triggerBossDefeated');

      const wipeState = makeBrazierRun({
        phase: 3,
        runPhase: 'gameover',
        noBattle: true,
        lastEvents: [
          { type: 'boss_ultimate_unleashed', bossUid, ultimateId: 'brazier_cataclysm', element: 'earth', totalDamage: 92, targetsHit: 3 } satisfies BossSimEvent,
        ],
      });
      scene.bossStageDirector.reset();
      scene.triggerFeedbackForStep(wipeState, p3WipeWhisperVm, null, true);
      expect(ultSpy).toHaveBeenCalledWith(expect.objectContaining({ ultimateName: '破晓熔灾', archetypeId: 'f5_warden_brazier' }));

      const defeatState = makeBrazierRun({
        phase: 3,
        runPhase: 'victory',
        noBattle: true,
        lastEvents: [
          { type: 'boss_defeated', bossUid, archetypeId: 'f5_warden_brazier', floor: 5, finalPhase: 3, outcome: 'slain', partyHealAmount: 30, relicRewardGranted: false } satisfies BossSimEvent,
        ],
      });
      scene.bossStageDirector.reset();
      scene.triggerFeedbackForStep(defeatState, f5DefeatWhisperVm, null, true);
      expect(defeatSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          isFinalBoss: true,
          bossName: '镇渊古炉 · 炉烬兽',
        }),
      );
      ultSpy.mockRestore();
      defeatSpy.mockRestore();
    } finally {
      scene.dispose();
    }

    // 6. P1->P2->P3 element-pivot coach & pierceShield warnings (Metal->Fire, Fire->Water+pierce, Earth->Wood+pierce)
    const neutralActive = { ...base.party.members[0]!, speciesId: 'seal_stele', element: 'earth' as const, row: 'front' as const, hp: 110, maxHp: 110, skillIds: ['seal_bulwark'] };
    const fireBench = { ...base.party.members[0]!, uid: 'ally_fire', speciesId: 'ember_candle', element: 'fire' as const, row: 'back' as const, hp: 84, maxHp: 84, charge: 1, skillIds: ['ember_kindle', 'ember_sear', 'ember_pyre'] };
    const waterBench = { ...base.party.members[1]!, uid: 'ally_water', speciesId: 'echo_well', element: 'water' as const, row: 'back' as const, hp: 84, maxHp: 84, charge: 1, skillIds: ['echo_ripple', 'echo_lullaby', 'uni_night_tide'] };
    const woodBench = { ...base.party.members[2]!, uid: 'ally_wood', speciesId: 'corrode_moss', element: 'wood' as const, row: 'back' as const, hp: 82, maxHp: 82, charge: 1, skillIds: ['corrode_spore', 'corrode_bloom'] };

    const coachP1State = makeBrazierRun({ phase: 1, remainingTurns: 2, party: [neutralActive, fireBench, waterBench] });
    const coachP1Hint = resolveBossBattleTacticalHint(coachP1State, projectRunStateToViewModel(coachP1State, { content: CONTENT_PACK }), CONTENT_PACK);
    expect(coachP1Hint?.stepTag).toBe('蓄力打断');
    expect(coachP1Hint?.text).toContain('烛烬兽');
    expect(coachP1Hint?.text).toContain('火行克制技');

    const coachP2State = makeBrazierRun({ phase: 2, remainingTurns: 2, party: [neutralActive, waterBench, woodBench] });
    const coachP2Hint = resolveBossBattleTacticalHint(coachP2State, projectRunStateToViewModel(coachP2State, { content: CONTENT_PACK }), CONTENT_PACK);
    expect(coachP2Hint?.stepTag).toBe('蓄力打断');
    expect(coachP2Hint?.text).toContain('穿盾');
    expect(coachP2Hint?.text).toContain('井鸣兽');
    expect(coachP2Hint?.text).toContain('水行克制技');

    const coachP3State = makeBrazierRun({ phase: 3, remainingTurns: 2, party: [neutralActive, fireBench, woodBench] });
    const coachP3Hint = resolveBossBattleTacticalHint(coachP3State, projectRunStateToViewModel(coachP3State, { content: CONTENT_PACK }), CONTENT_PACK);
    expect(coachP3Hint?.stepTag).toBe('蓄力打断');
    expect(coachP3Hint?.text).toContain('穿盾');
    expect(coachP3Hint?.text).toContain('苔蚀兽');
    expect(coachP3Hint?.text).toContain('木行克制技');

    const coachP3FallbackState = makeBrazierRun({ phase: 3, remainingTurns: 1, party: [neutralActive] });
    const coachP3FallbackHint = resolveBossBattleTacticalHint(
      coachP3FallbackState,
      projectRunStateToViewModel(coachP3FallbackState, { content: CONTENT_PACK }),
      CONTENT_PACK,
    );
    expect(coachP3FallbackHint?.text).toContain('穿盾绝技');
    expect(coachP3FallbackHint?.text).toContain('切忌叠盾硬扛');
    expect(coachP3FallbackHint?.text).toContain('木行');
    expect(findForbiddenTerm(coachP3FallbackHint!.text)).toBeNull();
  });

  it('hardens resolveBossBattleTacticalHint against party: null, undefined bossCharge.interruptKinds, and sparse [null, living] members/enemies without throwing', () => {
    const validRun = makeBossRunFixture({ charging: true });
    const validVm = projectRunStateToViewModel(validRun, { content: CONTENT_PACK });
    const livingAlly = validRun.party.members[0]!;
    const livingBoss = validRun.battle!.enemies[0]!;

    // 0. bossCharge.interruptKinds: undefined -> returns safe charging hint without throwing
    const undefinedKindsRun = {
      ...validRun,
      battle: {
        ...validRun.battle!,
        bossState: {
          ...validRun.battle!.bossState!,
          charge: {
            ...validRun.battle!.bossState!.charge!,
            interruptKinds: undefined,
          },
        },
      },
    } as unknown as RunState;
    expect(() => resolveBossBattleTacticalHint(undefinedKindsRun, validVm, CONTENT_PACK)).not.toThrow();
    expect(resolveBossBattleTacticalHint(undefinedKindsRun, validVm, CONTENT_PACK)?.stepTag).toBe('蓄力打断');

    // 1. party: null -> returns null cleanly
    const nullPartyRun = { ...validRun, party: null } as unknown as RunState;
    expect(() => resolveBossBattleTacticalHint(nullPartyRun, validVm, CONTENT_PACK)).not.toThrow();
    expect(resolveBossBattleTacticalHint(nullPartyRun, validVm, CONTENT_PACK)).toBeNull();

    // 2. Sparse members: [null, living] with activeIndex=0 -> returns null cleanly
    const sparseActiveNullRun = {
      ...validRun,
      party: { ...validRun.party, activeIndex: 0, members: [null, livingAlly] },
    } as unknown as RunState;
    expect(() => resolveBossBattleTacticalHint(sparseActiveNullRun, validVm, CONTENT_PACK)).not.toThrow();
    expect(resolveBossBattleTacticalHint(sparseActiveNullRun, validVm, CONTENT_PACK)).toBeNull();

    // 3. Sparse members: [null, fainted] with activeIndex=1 -> returns null cleanly
    const sparseBenchNullRun = {
      ...validRun,
      party: { ...validRun.party, activeIndex: 1, members: [null, { ...livingAlly, hp: 0 }] },
    } as unknown as RunState;
    expect(() => resolveBossBattleTacticalHint(sparseBenchNullRun, validVm, CONTENT_PACK)).not.toThrow();
    expect(resolveBossBattleTacticalHint(sparseBenchNullRun, validVm, CONTENT_PACK)).toBeNull();

    // 4. Sparse enemies: [null, living] with & without bossState -> zero crash
    const sparseEnemiesWithBossState = {
      ...validRun,
      battle: { ...validRun.battle!, enemies: [null, livingBoss] },
    } as unknown as RunState;
    expect(() => resolveBossBattleTacticalHint(sparseEnemiesWithBossState, validVm, CONTENT_PACK)).not.toThrow();
    expect(resolveBossBattleTacticalHint(sparseEnemiesWithBossState, validVm, CONTENT_PACK)).not.toBeNull();

    const sparseEnemiesNoBossState = {
      ...validRun,
      battle: { ...validRun.battle!, enemies: [null, livingBoss], bossState: undefined },
    } as unknown as RunState;
    expect(() => resolveBossBattleTacticalHint(sparseEnemiesNoBossState, validVm, CONTENT_PACK)).not.toThrow();
    expect(resolveBossBattleTacticalHint(sparseEnemiesNoBossState, validVm, CONTENT_PACK)).toBeNull();
  });

  it('unifies reducedStimulus with reducedMotion on interrupt/phase pop scale, summon ring growth, and element-shift badge Y drift', () => {
    const stim = new BossStageDirector({ reducedMotion: false, reducedStimulus: true });
    stim.triggerChargeInterrupt({
      ultimateName: '焚渊赤炉',
      selfDamage: 18,
      vulnerableApplied: 2,
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      seed: 11,
    });
    stim.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '赤炉焚渊',
      detailTag: '护盾 +24 · 速度 +2',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      viewportWidth: 1280,
      viewportHeight: 720,
      seed: 11,
    });
    stim.update(40);
    const popRec = createMockCanvas();
    stim.drawOverlay(popRec.ctx, 1280, 720);
    expect(popRec.scales).toHaveLength(0);
    expect(popRec.texts.some((t) => t.text.includes('打断成功'))).toBe(true);
    expect(popRec.texts.some((t) => t.text.includes('赤炉焚渊'))).toBe(true);
    assertArtCompliance(popRec);

    const normalPop = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
    normalPop.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '赤炉焚渊',
      detailTag: '护盾 +24 · 速度 +2',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      viewportWidth: 1280,
      viewportHeight: 720,
      seed: 11,
    });
    normalPop.update(40);
    const normalPopRec = createMockCanvas();
    normalPop.drawOverlay(normalPopRec.ctx, 1280, 720);
    expect(normalPopRec.scales.some((s) => s.sx > 1.001)).toBe(true);

    const stimSummon = new BossStageDirector({ reducedMotion: false, reducedStimulus: true });
    stimSummon.triggerSummonArrival({ speciesName: '烛烬兽', slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[0] });
    stimSummon.update(30);
    const sumEarly = createMockCanvas();
    stimSummon.drawOverlay(sumEarly.ctx, 1280, 720);
    stimSummon.update(260);
    const sumLate = createMockCanvas();
    stimSummon.drawOverlay(sumLate.ctx, 1280, 720);
    expect(sumEarly.minX).toBe(sumLate.minX);
    expect(sumEarly.maxX).toBe(sumLate.maxX);
    expect(sumEarly.texts[0]?.y).toBe(sumLate.texts[0]?.y);
    assertArtCompliance(sumEarly);
    assertArtCompliance(sumLate);

    const stimShift = new BossStageDirector({ reducedMotion: false, reducedStimulus: true });
    stimShift.triggerElementShift({
      fromElement: 'fire',
      toElement: 'earth',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      seed: 23,
    });
    stimShift.update(30);
    const shiftEarly = createMockCanvas();
    stimShift.drawOverlay(shiftEarly.ctx, 1280, 720);
    stimShift.update(360);
    const shiftLate = createMockCanvas();
    stimShift.drawOverlay(shiftLate.ctx, 1280, 720);
    const earlyBadge = shiftEarly.texts.find((t) => t.text.includes('五行转相'));
    const lateBadge = shiftLate.texts.find((t) => t.text.includes('五行转相'));
    expect(earlyBadge).toBeDefined();
    expect(lateBadge).toBeDefined();
    expect(earlyBadge!.y).toBe(lateBadge!.y);
    assertArtCompliance(shiftEarly);
    assertArtCompliance(shiftLate);
  });

  it('[Audit e2d6ee0a P1-1 + P2-3 + 077fbb60 P2-6] wires ExploreScene Boss HUD delayed HP trail (hit & corrode, u.isBoss lookup, calm suppression), fixes empty-archetype entrance banner & guards fractional/malformed status pills', async () => {
    interface TrailSceneAccess {
      reducedMotion: boolean;
      reducedStimulus: boolean;
      renderBattleStage(ctx: CanvasRenderingContext2D, battle: BattleView, w: number, h: number): void;
      updatePresentationState(
        input: unknown,
        prev: RunState,
        next: RunState,
        prevBattle: BattleView | null,
      ): void;
      dispose(): void;
    }

    const createTrailCapturingCanvas = () => {
      const base = createMockCanvas();
      const fillRects: Array<{ x: number; y: number; w: number; h: number; fillStyle: string }> = [];
      const rawCtx = base.ctx as unknown as {
        fillStyle: string;
        fillRect: (x: number, y: number, w: number, h: number) => void;
      };
      const origFillRect = rawCtx.fillRect;
      rawCtx.fillRect = (x: number, y: number, w: number, h: number): void => {
        fillRects.push({ x, y, w, h, fillStyle: rawCtx.fillStyle });
        origFillRect(x, y, w, h);
      };
      return { ...base, fillRects };
    };

    const layout = resolveBossHudLayout(1280);
    const barY = layout.y + 33;
    const barH = 14;
    const findBossTrailRects = (
      rects: ReadonlyArray<{ x: number; y: number; w: number; h: number; fillStyle: string }>,
      color: string,
    ) =>
      rects.filter(
        (r) =>
          Math.abs(r.y - barY) <= 1 &&
          Math.abs(r.h - barH) <= 1 &&
          r.w > 0 &&
          r.fillStyle === color,
      );

    // 1. Live ExploreScene Boss HUD trail wiring (direct hit -> textPrimary, corrode -> jadeBright, calm -> none)
    const scene = new ExploreScene() as unknown as TrailSceneAccess;
    try {
      const prevRun = makeBossRunFixture({ bossHp: 140, bossShield: 0, addHp: 45, charging: false });
      const prevVm = projectRunStateToViewModel(prevRun, { content: CONTENT_PACK });
      const hitRun = makeBossRunFixture({ bossHp: 90, bossShield: 0, addHp: 45, charging: false });
      const hitVm = projectRunStateToViewModel(hitRun, { content: CONTENT_PACK });

      scene.updatePresentationState({ type: 'use_skill', skillIndex: 0 }, prevRun, hitRun, prevVm.battle);
      const hitRec = createTrailCapturingCanvas();
      scene.renderBattleStage(hitRec.ctx, hitVm.battle!, 1280, 720);
      expect(findBossTrailRects(hitRec.fillRects, PALETTE.textPrimary).length).toBeGreaterThan(0);

      // Even when foes array places an add before the boss (non-primaryFoe slot), lookup by foe.isBoss still draws Boss trail
      const reorderedBattle: BattleView = {
        ...hitVm.battle!,
        foes: [...hitVm.battle!.foes].reverse(),
      };
      const reorderedRec = createTrailCapturingCanvas();
      scene.renderBattleStage(reorderedRec.ctx, reorderedBattle, 1280, 720);
      expect(findBossTrailRects(reorderedRec.fillRects, PALETTE.textPrimary).length).toBeGreaterThan(0);

      // Corrode tick damage uses PALETTE.jadeBright trail tone on Boss HUD bar
      const corrodeRun: RunState = {
        ...makeBossRunFixture({ bossHp: 74, bossShield: 0, addHp: 45, charging: false }),
        lastEvents: [
          {
            type: 'status_damage',
            targetUid: 'foe_boss',
            statusId: 'corrode',
            damage: 16,
            blockedByShield: 0,
            remainingHp: 74,
            stacks: 2,
          },
        ],
      };
      const corrodeVm = projectRunStateToViewModel(corrodeRun, { content: CONTENT_PACK });
      scene.updatePresentationState({ type: 'use_skill', skillIndex: 0 }, hitRun, corrodeRun, hitVm.battle);
      const corrodeRec = createTrailCapturingCanvas();
      scene.renderBattleStage(corrodeRec.ctx, corrodeVm.battle!, 1280, 720);
      expect(findBossTrailRects(corrodeRec.fillRects, PALETTE.jadeBright).length).toBeGreaterThan(0);

      // Calm mode (reducedMotion or reducedStimulus) suppresses Boss HUD trail
      scene.reducedMotion = true;
      const calmRec = createTrailCapturingCanvas();
      scene.renderBattleStage(calmRec.ctx, corrodeVm.battle!, 1280, 720);
      expect(findBossTrailRects(calmRec.fillRects, PALETTE.jadeBright)).toHaveLength(0);
      expect(findBossTrailRects(calmRec.fillRects, PALETTE.textPrimary)).toHaveLength(0);
    } finally {
      scene.dispose();
    }

    // 2. [P2-3] Fresh module drawBossEntranceWarning with empty archetypeId '' MUST populate fallback banner text
    vi.resetModules();
    const freshBossStage = await import('../src/render/bossStage');
    const emptyArchRec = createMockCanvas();
    freshBossStage.drawBossEntranceWarning(emptyArchRec.ctx, '', 0, true, 1280, 720, 1);
    expect(emptyArchRec.texts.some((t) => t.text.includes('镇守首领'))).toBe(true);
    expect(emptyArchRec.texts.some((t) => t.text.includes('⚠'))).toBe(true);

    // 3. [P2-6] drawBossHudBar skips fractional (0, 1) stacks and non-string status ids without drawing ×0 / undefined
    const statusRec = createMockCanvas();
    drawBossHudBar(
      statusRec.ctx,
      makeAbyssHudView({
        statuses: [
          { id: 'vulnerable', label: '易伤', stacks: 0.5 },
          { id: 123 as unknown as string, label: '', stacks: 2 },
          { id: 'charge_lock', label: '封能', stacks: 1.9 },
        ],
      }),
      0.4,
      false,
      1280,
    );
    const statusLabels = statusRec.texts.map((t) => t.text);
    expect(statusLabels.some((s) => s.includes('×0'))).toBe(false);
    expect(statusLabels.some((s) => s.includes('123×') || s.includes('undefined×'))).toBe(false);
    expect(statusLabels).toContain('封能×1');
  });

  it('[Audit b99e49dd P1-1 + P2-2] guards sparse/undefined lastEvents, battle.enemies, and foes arrays in boss_charge_interrupted feedback and foe trail loops', () => {
    interface SparseSceneAccess {
      bossStageDirector: BossStageDirector;
      audio: { playCue: (cue: string, opts?: unknown) => void };
      currentVm: UiViewModel;
      foeTrailHpByUid: Map<string, number>;
      hasActiveFoeTrail: boolean;
      reducedMotion: boolean;
      reducedStimulus: boolean;
      triggerFeedbackForStep(
        s: RunState,
        v: UiViewModel,
        p: BattleView | null,
        flush?: boolean,
      ): void;
      updatePresentationState(
        input: unknown,
        prev: RunState,
        next: RunState,
        prevBattle: BattleView | null,
      ): void;
      update(time: number, delta: number): void;
      dispose(): void;
    }

    const scene = new ExploreScene() as unknown as SparseSceneAccess;
    try {
      const interruptSpy = vi.spyOn(scene.bossStageDirector, 'triggerChargeInterrupt');
      const cueSpy = vi.spyOn(scene.audio, 'playCue');

      const baseRun = makeBossRunFixture({ bossHp: 120, bossShield: 0, addHp: 45, charging: false });
      const baseVm = projectRunStateToViewModel(baseRun, { content: CONTENT_PACK });
      const bossUnit = baseRun.battle!.enemies[0]!;
      const bossView = baseVm.battle!.foes[0]!;
      const interruptEv: BossSimEvent = {
        type: 'boss_charge_interrupted',
        bossUid: 'foe_boss',
        ultimateId: 'abyss_deluge',
        reason: 'shield_break',
        selfDamage: 12,
        weaknessApplied: 2,
        vulnerableApplied: 1,
      };
      const defeatedEv: BossSimEvent = {
        type: 'boss_defeated',
        bossUid: 'foe_boss',
        archetypeId: 'f3_abyss',
        floor: 3,
        finalPhase: 2,
        outcome: 'slain',
        partyHealAmount: 20,
        relicRewardGranted: false,
      };

      // 1a. Sparse lastEvents with leading undefined + sparse state.battle.enemies (hits L13417 & L13475)
      const sparseEvents = new Array<RunState['lastEvents'][number]>(3);
      sparseEvents[1] = interruptEv;
      sparseEvents[2] = defeatedEv;
      const sparseEnemies = new Array<typeof bossUnit>(2);
      sparseEnemies[1] = bossUnit;
      const runSparseEventsAndEnemies = {
        ...baseRun,
        lastEvents: sparseEvents,
        battle: { ...baseRun.battle!, enemies: sparseEnemies },
      } as unknown as RunState;
      const cleanEmptyRecentVm: UiViewModel = {
        ...baseVm,
        battle: { ...baseVm.battle!, recentEvents: [] },
      };

      expect(() =>
        scene.triggerFeedbackForStep(runSparseEventsAndEnemies, cleanEmptyRecentVm, null, true),
      ).not.toThrow();
      expect(interruptSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy).toHaveBeenCalledWith(
        'shield-break',
        expect.objectContaining({ element: 'water' }),
      );

      // 1b. Non-array state.battle.enemies + sparse feedbackBattle.foes (hits L13475 Array.isArray & L13476)
      cueSpy.mockClear();
      interruptSpy.mockClear();
      const sparseFeedbackFoes = new Array<typeof bossView>(2);
      sparseFeedbackFoes[1] = bossView;
      const runNonArrayEnemies = {
        ...baseRun,
        lastEvents: [undefined, interruptEv],
        battle: { ...baseRun.battle!, enemies: null },
      } as unknown as RunState;
      const vmSparseFeedbackFoes = {
        ...baseVm,
        battle: { ...baseVm.battle!, recentEvents: [], foes: sparseFeedbackFoes },
      } as unknown as UiViewModel;

      expect(() =>
        scene.triggerFeedbackForStep(runNonArrayEnemies, vmSparseFeedbackFoes, null, true),
      ).not.toThrow();
      expect(interruptSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy).toHaveBeenCalledWith(
        'shield-break',
        expect.objectContaining({ element: 'water' }),
      );

      // 1c. Empty enemies & feedbackBattle.foes, fallback to sparse prevBattleView.foes (hits L13477)
      cueSpy.mockClear();
      interruptSpy.mockClear();
      const sparsePrevFoes = new Array<typeof bossView>(2);
      sparsePrevFoes[1] = bossView;
      const runEmptyEnemies = {
        ...baseRun,
        lastEvents: [undefined, interruptEv],
        battle: { ...baseRun.battle!, enemies: [] },
      } as unknown as RunState;
      const vmEmptyFoes: UiViewModel = {
        ...baseVm,
        battle: { ...baseVm.battle!, recentEvents: [], foes: [] },
      };
      const prevBattleSparseFoes = {
        ...baseVm.battle!,
        foes: sparsePrevFoes,
      } as unknown as BattleView;

      expect(() =>
        scene.triggerFeedbackForStep(runEmptyEnemies, vmEmptyFoes, prevBattleSparseFoes, true),
      ).not.toThrow();
      expect(interruptSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy).toHaveBeenCalledWith(
        'shield-break',
        expect.objectContaining({ element: 'water' }),
      );

      // 2. [P2-2] Sparse/nullish foes in updatePresentationState (L11642) and update trail loop (L8168)
      scene.reducedMotion = false;
      scene.reducedStimulus = false;
      const damagedRun = makeBossRunFixture({ bossHp: 80, bossShield: 0, addHp: 45, charging: false });
      const damagedVm = projectRunStateToViewModel(damagedRun, { content: CONTENT_PACK });
      expect(() =>
        scene.updatePresentationState(
          { type: 'use_skill', skillIndex: 0 },
          baseRun,
          damagedRun,
          prevBattleSparseFoes,
        ),
      ).not.toThrow();
      expect(scene.foeTrailHpByUid.get('foe_boss')).toBe(120);

      const sparseActiveFoes = new Array<typeof bossView>(2);
      sparseActiveFoes[1] = damagedVm.battle!.foes[0]!;
      scene.currentVm = {
        ...damagedVm,
        battle: { ...damagedVm.battle!, foes: sparseActiveFoes },
      } as unknown as UiViewModel;
      scene.hasActiveFoeTrail = true;
      expect(() => scene.update(16, 16)).not.toThrow();
    } finally {
      scene.dispose();
    }
  });

  it('[Audit b99e49dd P1-2] forwards boss defeatDelayMs into promoted back-add triggerUnitSwap on no-direct-hit interrupt backlash and Beat-0 boss kill', () => {
    interface PromoteSceneAccess {
      vfx: {
        triggerUnitDefeat: (uid: string, pos: unknown, delayMs?: number, opts?: unknown) => void;
        triggerUnitSwap: (
          uid: string,
          dir: 'in' | 'out',
          opts?: { fromPos?: unknown; toPos?: unknown; delayMs?: number },
        ) => void;
      };
      triggerFeedbackForStep(
        s: RunState,
        v: UiViewModel,
        p: BattleView | null,
        flush?: boolean,
      ): void;
      dispose(): void;
    }

    const scene = new ExploreScene() as unknown as PromoteSceneAccess;
    try {
      const defeatSpy = vi.spyOn(scene.vfx, 'triggerUnitDefeat');
      const swapSpy = vi.spyOn(scene.vfx, 'triggerUnitSwap');

      const prevRun = makeBossRunFixture({ bossHp: 12, bossShield: 0, addHp: 45, charging: true });
      const prevVm = projectRunStateToViewModel(prevRun, { content: CONTENT_PACK });
      const allyUid = prevRun.party.members[0]!.uid;

      const bossDeadRun = makeBossRunFixture({ bossHp: 0, bossShield: 0, addHp: 45, charging: false });
      const bossDeadVmBase = projectRunStateToViewModel(bossDeadRun, { content: CONTENT_PACK });
      const prevBossView = prevVm.battle!.foes[0]!;
      const prevAddView = prevVm.battle!.foes[1]!;
      const promotedFoes = [
        { ...prevAddView, row: 'front' as const, isActive: true, hp: 45 },
        { ...prevBossView, row: 'back' as const, isActive: false, hp: 0 },
      ];

      // 1. Boss dies from no-direct-hit interrupt backlash on Beat 1 (add hit at Beat 1 -> motionDelayMs=200, defeatDelayMs=235)
      const backlashBeat1State: RunState = {
        ...bossDeadRun,
        tick: 91,
        phase: 'battle',
        lastEvents: [
          {
            type: 'boss_charge_interrupted',
            bossUid: 'foe_boss',
            ultimateId: 'abyss_deluge',
            reason: 'clear_adds',
            selfDamage: 12,
            weaknessApplied: 2,
            vulnerableApplied: 1,
          } satisfies BossSimEvent,
          { type: 'unit_fainted', uid: 'foe_boss', side: 'enemy' },
        ],
      };
      const backlashBeat1Vm: UiViewModel = {
        ...bossDeadVmBase,
        phase: 'battle',
        battle: {
          ...bossDeadVmBase.battle!,
          foes: promotedFoes,
          recentEvents: [
            {
              id: 'b99_backlash_b0',
              kind: 'hit',
              sourceId: 'foe_add',
              targetId: allyUid,
              value: 6,
              effectiveness: 'neutral',
              label: '6',
            },
            {
              id: 'b99_backlash_b1',
              kind: 'hit',
              sourceId: allyUid,
              targetId: 'foe_add',
              value: 10,
              effectiveness: 'neutral',
              label: '10',
            },
          ],
        },
      };
      scene.triggerFeedbackForStep(backlashBeat1State, backlashBeat1Vm, prevVm.battle, true);
      expect(defeatSpy).toHaveBeenCalledWith('foe_boss', expect.anything(), 235, expect.anything());
      expect(swapSpy).toHaveBeenCalledWith(
        'foe_add',
        'in',
        expect.objectContaining({ delayMs: 235 }),
      );

      // 2. Boss dies from no-direct-hit interrupt backlash on Beat 0 (defeatDelayMs=35)
      defeatSpy.mockClear();
      swapSpy.mockClear();
      const backlashBeat0Vm: UiViewModel = {
        ...bossDeadVmBase,
        phase: 'battle',
        battle: {
          ...bossDeadVmBase.battle!,
          foes: promotedFoes,
          recentEvents: [],
        },
      };
      scene.triggerFeedbackForStep(
        { ...backlashBeat1State, tick: 92 },
        backlashBeat0Vm,
        prevVm.battle,
        true,
      );
      expect(defeatSpy).toHaveBeenCalledWith('foe_boss', expect.anything(), 35, expect.anything());
      expect(swapSpy).toHaveBeenCalledWith(
        'foe_add',
        'in',
        expect.objectContaining({ delayMs: 35 }),
      );

      // 3. Boss dies from Beat-0 direct lethal hit (motionDelayMs=0, defeatDelayMs=35)
      defeatSpy.mockClear();
      swapSpy.mockClear();
      const beat0BossKillState: RunState = {
        ...bossDeadRun,
        tick: 93,
        phase: 'battle',
        lastEvents: [{ type: 'unit_fainted', uid: 'foe_boss', side: 'enemy' }],
      };
      const beat0BossKillVm: UiViewModel = {
        ...bossDeadVmBase,
        phase: 'battle',
        battle: {
          ...bossDeadVmBase.battle!,
          foes: promotedFoes,
          recentEvents: [
            {
              id: 'b99_beat0_boss',
              kind: 'hit',
              sourceId: allyUid,
              targetId: 'foe_boss',
              value: 20,
              effectiveness: 'advantage',
              label: '20',
            },
          ],
        },
      };
      scene.triggerFeedbackForStep(beat0BossKillState, beat0BossKillVm, prevVm.battle, true);
      expect(defeatSpy).toHaveBeenCalledWith('foe_boss', expect.anything(), 35, expect.anything());
      expect(swapSpy).toHaveBeenCalledWith(
        'foe_add',
        'in',
        expect.objectContaining({ delayMs: 35 }),
      );
    } finally {
      scene.dispose();
    }
  });

  it('[Audit 3ac64cc7 P1-2] safely handles sparse/nullish prevBattleView.foes & allies in post-battle keepOutro snapshot', () => {
    interface OutroSceneAccess {
      reducedMotion: boolean;
      reducedStimulus: boolean;
      battleOutroView: BattleView | null;
      foeTrailHpByUid: Map<string, number>;
      foeTrailToneByUid: Map<string, 'hit' | 'corrode'>;
      updatePresentationState(
        input: unknown,
        prev: RunState,
        next: RunState,
        prevBattle: BattleView | null,
      ): void;
      dispose(): void;
    }

    const scene = new ExploreScene() as unknown as OutroSceneAccess;
    try {
      scene.reducedMotion = false;
      scene.reducedStimulus = false;

      const prevRun = makeBossRunFixture({ bossHp: 24, bossShield: 10, addHp: 0, charging: true });
      const prevVm = projectRunStateToViewModel(prevRun, { content: CONTENT_PACK });
      const ally0 = prevRun.party.members[0]!;
      const bossView = prevVm.battle!.foes.find((f) => f.instanceId === 'foe_boss')!;
      const allyView = prevVm.battle!.allies.find((a) => a.instanceId === ally0.uid)!;

      // 1. Sparse hole + null in both prevBattleView.foes and prevBattleView.allies (with boss marked isBoss=true)
      const sparseFoes = new Array<typeof bossView>(3);
      sparseFoes[1] = null as unknown as typeof bossView;
      sparseFoes[2] = bossView;
      const sparseAllies = new Array<typeof allyView>(3);
      sparseAllies[0] = undefined as unknown as typeof allyView;
      sparseAllies[1] = null as unknown as typeof allyView;
      sparseAllies[2] = allyView;

      const prevBattleSparse = {
        ...prevVm.battle!,
        foes: sparseFoes,
        allies: sparseAllies,
      } as unknown as BattleView;

      const postVictoryState: RunState = {
        ...prevRun,
        tick: prevRun.tick + 1,
        phase: 'explore',
        battle: null,
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: ally0.uid,
            targetUid: 'foe_boss',
            damage: 34,
            relation: 'advantage',
            skillId: 'basic_strike',
            isCrit: false,
            blockedByShield: 0,
          },
          { type: 'unit_fainted', uid: 'foe_boss', side: 'enemy' },
          { type: 'unit_fainted', uid: ally0.uid, side: 'player' },
        ],
      };

      expect(() =>
        scene.updatePresentationState(
          { type: 'use_skill', skillIndex: 0 },
          prevRun,
          postVictoryState,
          prevBattleSparse,
        ),
      ).not.toThrow();

      expect(scene.battleOutroView).not.toBeNull();
      expect(scene.battleOutroView!.foes).toHaveLength(1);
      expect(scene.battleOutroView!.foes[0]).toMatchObject({
        instanceId: 'foe_boss',
        hp: 0,
        shield: 0,
      });
      expect(scene.battleOutroView!.allies).toHaveLength(1);
      expect(scene.battleOutroView!.allies[0]).toMatchObject({
        instanceId: ally0.uid,
        hp: 0,
        shield: 0,
      });
      expect(scene.foeTrailHpByUid.get('foe_boss')).toBe(24);
      expect(scene.foeTrailToneByUid.get('foe_boss')).toBe('hit');
      expect(scene.battleOutroView!.bossStage).toMatchObject({
        hp: 0,
        shield: 0,
        charge: null,
      });

      // 2. Fallback bossFoeUid lookup when no foe has isBoss=true and foes[0] is a sparse hole
      const fallbackSparseFoes = new Array<typeof bossView>(2);
      fallbackSparseFoes[1] = { ...bossView, isBoss: false };
      const prevBattleFallbackSparse = {
        ...prevVm.battle!,
        foes: fallbackSparseFoes,
        allies: sparseAllies,
      } as unknown as BattleView;

      expect(() =>
        scene.updatePresentationState(
          { type: 'use_skill', skillIndex: 0 },
          prevRun,
          { ...postVictoryState, tick: postVictoryState.tick + 1 },
          prevBattleFallbackSparse,
        ),
      ).not.toThrow();
      expect(scene.battleOutroView!.bossStage).toMatchObject({
        hp: 0,
        shield: 0,
        charge: null,
      });
    } finally {
      scene.dispose();
    }
  });
});
