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
  measureCalls: number;
  saveDepth: number;
  minSaveDepth: number;
  minX: number; maxX: number; minY: number; maxY: number;
}

function createMockCanvas(): MockCanvas {
  const texts: TextDraw[] = []; const fonts: string[] = []; const colors: string[] = [];
  const stack: Array<{ tx: number; ty: number; font: string }> = [];
  let tx = 0; let ty = 0; let font = '12px sans-serif'; let fillStyle = '#0E1422'; let strokeStyle = '#0E1422';
  const rec: MockCanvas = {
    ctx: null as unknown as CanvasRenderingContext2D,
    texts, fonts, colors, measureCalls: 0, saveDepth: 0, minSaveDepth: 0,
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
    scale: noop, rotate: noop, beginPath: noop, closePath: noop, clip: noop, fill: noop, stroke: noop,
    setLineDash: noop, strokeText: noop, drawImage: noop, clearRect: noop, setTransform: noop,
    createLinearGradient: () => grad, createRadialGradient: () => grad,
    moveTo: pt, lineTo: pt,
    bezierCurveTo: (_1: number, _2: number, _3: number, _4: number, x: number, y: number) => pt(x, y),
    quadraticCurveTo: (_1: number, _2: number, x: number, y: number) => pt(x, y),
    arc: (cx: number, cy: number, r: number) => { pt(cx - r, cy - r); pt(cx + r, cy + r); },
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
  it('exposes f3_abyss, f3_kiln, and f3_fume catalog metadata with safe fallback for unknown archetypeIds', () => {
    expect(Object.keys(BOSS_PRESENTATION_CATALOG)).toEqual(['f3_abyss', 'f3_kiln', 'f3_fume']);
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
    const rec1280 = createMockCanvas();
    drawBossEntranceWarning(rec1280.ctx, 'f3_abyss', 0.5, false, 1280, 720);
    expect(rec1280.minY).toBeGreaterThanOrEqual(324);
    expect(rec1280.maxY).toBeLessThanOrEqual(388);
    expect(rec1280.texts.some((t) => t.text.includes('渊潮覆坛'))).toBe(true);
    assertArtCompliance(rec1280);

    const rec1024 = createMockCanvas();
    drawBossEntranceWarning(rec1024.ctx, 'f3_abyss', 0.5, false, 1024, 640);
    expect(rec1024.minY).toBeGreaterThanOrEqual(312);
    expect(rec1024.maxY).toBeLessThanOrEqual(386);
    assertArtCompliance(rec1024);
  });

  it('runs all 5 live BossStageDirector ceremonies with interrupt 易伤 +1 and responsive burst coordinates', () => {
    const triggerAll = (dir: BossStageDirector): void => {
      dir.triggerPhaseChange({ fromPhase: 1, toPhase: 2, phaseTitle: '浊渊唤潮', detailTag: '护盾 +18 · 速度 +1', viewportWidth: 1024, viewportHeight: 640, seed: 7 });
      dir.triggerSummonArrival({ speciesName: '淤蚀兽', slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[0] });
      dir.triggerChargeInterrupt({ ultimateName: '渊潮覆坛', selfDamage: 12, vulnerableApplied: 1, bossPos: BATTLE_STAGE_SLOTS.foeFront, seed: 11 });
      dir.triggerUltimateUnleashed({ archetypeId: 'f3_abyss', ultimateId: 'abyss_deluge', element: 'water', totalDamage: 38, targetsHit: 2 });
      dir.triggerBossDefeated({ isFinalBoss: false, outcome: 'slain', bossName: '渊蚀守坛 · 渊蚀兽', rewardSummary: '全队回血 +24 · 获赠「蚀甲残印」', viewportWidth: 1024, viewportHeight: 640 });
    };

    const normal = new BossStageDirector();
    const recN = createMockCanvas();
    triggerAll(normal);
    expect(normal.isActive()).toBe(true);
    expect(normal.getActiveShardCount()).toBeGreaterThan(0);
    normal.update(80);
    expect(Math.hypot(normal.getShakeOffset().x, normal.getShakeOffset().y)).toBeGreaterThan(0);
    normal.drawOverlay(recN.ctx, 1024, 640);
    const allTexts = recN.texts.map((t) => t.text).join(' | ');
    expect(allTexts).toContain('浊渊唤潮');
    expect(allTexts).toContain('淤蚀兽');
    expect(allTexts).toContain('打断成功 · 反噬 -12 · 易伤 +1');
    expect(allTexts).toContain('大招倾泻');
    expect(allTexts).toContain('镇守伏诛');
    assertArtCompliance(recN);
    normal.update(2000);
    expect(normal.isActive()).toBe(false);

    const stim = new BossStageDirector({ reducedStimulus: true });
    triggerAll(stim);
    expect(stim.getActiveShardCount()).toBeLessThanOrEqual(6);
    stim.update(60);
    expect(Math.abs(stim.getShakeOffset().x)).toBeLessThanOrEqual(1);
    expect(Math.abs(stim.getShakeOffset().y)).toBeLessThanOrEqual(1);

    const red = new BossStageDirector({ reducedMotion: true });
    triggerAll(red);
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
    expect(earlyRec.texts.some((t) => t.text.includes('大招倾泻'))).toBe(false);
    expect(dir.getShakeOffset()).toEqual({ x: 0, y: 0 });

    dir.update(350); // total 550ms -> 150ms into the 760ms ceremony
    const liveRec = createMockCanvas();
    dir.drawOverlay(liveRec.ctx, 1280, 720);
    expect(liveRec.texts.some((t) => t.text.includes('大招倾泻'))).toBe(true);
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
      expect(labels).toContain('任一打断：木行命中 或 施弱至≥2 或 施加封能');
      expect(labels.some((s) => s.includes('古窑残主'))).toBe(true);
      expect(labels.some((s) => s.includes('窑烬焚坛') && s.includes('预计 28 伤'))).toBe(true);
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
      expect(labelsP2).toContain('任一打断：水行命中 或 施弱至≥2 或 施加封能');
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
    expect(soloShiftVm.latestEventLine).toContain('「古窑残主」五行转相：土行 → 火行（现改惧水行）！');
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
    expect(comboShiftVm.latestEventLine).toContain('古窑残主转入二阶段「开窑焚火」（护盾 +14 · 速度 +1），五行转为火行（改惧水行）！');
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
      const uUlt = recUnleashCombo.texts.find((t) => t.text.includes('大招倾泻'));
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
        expect(labels).toContain('任一打断：清除护卫 或 施弱至≥2 或 施加封能');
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

    // Front-only active skills (corrode_rend / corrode_dissolve: enemy_front) CANNOT hit back-row escort while boss is in front -> falls through to 后排狙击 fallback naming bench ally!
    const frontOnlyAlly = {
      ...frontAnchor,
      speciesId: 'corrode_rust',
      clan: 'corrode' as const,
      element: 'metal' as const,
      skillIds: ['corrode_rend', 'corrode_dissolve'],
      charge: 1,
    };
    const fallbackState = makeFumeRun({ phase: 1, party: [frontOnlyAlly, metalBench] });
    const fallbackVm = projectRunStateToViewModel(fallbackState, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    const fallbackHint = resolveBossBattleTacticalHint(fallbackState, fallbackVm, CONTENT_PACK);
    expect(fallbackHint?.stepTag).toBe('蓄力打断');
    expect(fallbackHint?.text).toContain('后排狙击');
    expect(fallbackHint?.text).toContain('檐鸣兽');
    expect(fallbackHint?.text).not.toContain('锈牙裂甲');
    expect(fallbackHint?.text).not.toContain('化盾溶骨');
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
});
