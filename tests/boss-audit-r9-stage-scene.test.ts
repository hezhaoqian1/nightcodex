import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  BOSS_PRESENTATION_CATALOG,
  BossStageDirector,
  drawBossHudBar,
  formatInterruptInstruction,
  getBossPresentationMeta,
  type BossStageHudView,
} from '../src/render/bossStage';
import * as paletteModule from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import { createRun, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';
import * as bossCapture from '../tools/playtest/boss-capture';

interface RecordedText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly font: string;
  readonly maxWidth: number | undefined;
}

interface MockCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: RecordedText[];
  readonly fonts: string[];
  readonly colors: string[];
  measureCalls: number;
  saveDepth: number;
  minSaveDepth: number;
  measureWidth(text: string): number;
}

function measureMockTextWidth(text: string): number {
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    width += text.charCodeAt(i) > 0x2e7f ? 12 : 7.2;
  }
  return width;
}

function createMockCanvas(): MockCanvasRecorder {
  const texts: RecordedText[] = [];
  const fonts: string[] = [];
  const colors: string[] = [];
  const stack: Array<{ tx: number; ty: number; font: string }> = [];
  let tx = 0;
  let ty = 0;
  let fillStyle = '#0E1422';
  let strokeStyle = '#0E1422';
  let font = '12px sans-serif';
  const noop = (): void => {};
  const grad = { addColorStop: noop };

  const rec: MockCanvasRecorder = {
    ctx: null as unknown as CanvasRenderingContext2D,
    texts,
    fonts,
    colors,
    measureCalls: 0,
    saveDepth: 0,
    minSaveDepth: 0,
    measureWidth: (text: string) => Math.ceil(measureMockTextWidth(text)),
  };

  const raw = {
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
      fonts.push(v);
    },
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    globalAlpha: 1,
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
      if (typeof v === 'string') colors.push(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
      if (typeof v === 'string') colors.push(v);
    },
    save: () => {
      rec.saveDepth += 1;
      stack.push({ tx, ty, font });
    },
    restore: () => {
      rec.saveDepth -= 1;
      if (rec.saveDepth < rec.minSaveDepth) rec.minSaveDepth = rec.saveDepth;
      const prev = stack.pop();
      if (prev) {
        tx = prev.tx;
        ty = prev.ty;
        font = prev.font;
      }
    },
    translate: (dx: number, dy: number) => {
      tx += dx;
      ty += dy;
    },
    scale: noop,
    rotate: noop,
    beginPath: noop,
    closePath: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    setLineDash: noop,
    strokeText: noop,
    drawImage: noop,
    clearRect: noop,
    setTransform: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    moveTo: noop,
    lineTo: noop,
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    fillRect: noop,
    strokeRect: noop,
    measureText: (text: string) => {
      rec.measureCalls += 1;
      return { width: measureMockTextWidth(text) };
    },
    fillText: (text: string, x: number, y: number, maxWidth?: number) => {
      texts.push({ text, x: x + tx, y: y + ty, font, maxWidth });
    },
  };
  (rec as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return rec;
}

function assertArtCompliance(rec: MockCanvasRecorder): void {
  expect(rec.saveDepth).toBe(0);
  expect(rec.minSaveDepth).toBe(0);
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

interface SceneAccess {
  bossStageDirector: BossStageDirector;
  pendingBossCeremonies: Array<{ remainingSec: number; run: () => void }>;
  currentVm: UiViewModel;
  runState: RunState | null;
  stageCtx: CanvasRenderingContext2D | null;
  stageTexture: { refresh: () => void } | null;
  scheduleBossCeremony(delayMs: number, run: () => void): void;
  updatePresentationState(
    input: unknown,
    prev: RunState,
    next: RunState,
    prevBattle: BattleView | null,
  ): void;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattle: BattleView | null,
    flush?: boolean,
  ): void;
  redrawStage(): void;
  dispose(): void;
}

function makeFloor5ExploreState(): RunState {
  const base = createRun(77, {
    starterParty: [{ speciesId: 'seal_vermilion' }, { speciesId: 'echo_well' }],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  return {
    ...base,
    floor: 5,
    phase: 'explore',
    battle: null,
    dungeon: {
      ...base.dungeon,
      playerPos: base.dungeon.stairsPos,
      stairsUnlocked: true,
    },
  };
}

function makeFloor5BossBattleState(baseExplore: RunState): RunState {
  const baseUnit = baseExplore.party.members[0]!;
  const boss = {
    ...baseUnit,
    uid: 'foe_boss_brazier',
    speciesId: 'ember_brazier',
    clan: 'ember' as const,
    element: 'earth' as const,
    skillIds: ['ember_forge', 'ember_slag', 'ember_sear'],
    row: 'front' as const,
    hp: 30,
    maxHp: 210,
    shield: 0,
    weakness: 2,
    statuses: [],
  };
  return {
    ...baseExplore,
    phase: 'battle',
    battle: {
      encounterId: 'enc_f5_boss_brazier',
      turn: 9,
      awaitingAction: 'player',
      enemies: [boss],
      enemyIntents: [],
      enemyShieldBroken: true,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactTargetUid: boss.uid,
      pactAttempts: 0,
      maxPactAttempts: 2,
      enemyEnrageStacks: 0,
      pactFactors: {
        weakness: 2,
        sameClanCount: 0,
        hostility: 20,
        chanceBp: 3500,
        breakdown: { baseBp: 2500, weaknessBp: 1600, sameClanBp: 0, hostilityPenaltyBp: 600 },
        bondCondition: { kind: 'min_weakness', value: 3 },
        conditionMet: false,
      },
      isBoss: true,
      allowEvade: false,
      bossState: {
        archetypeId: 'f5_warden_brazier',
        bossUid: boss.uid,
        phase: 3,
        maxPhases: 3,
        phaseThresholdsBp: [6500, 3000],
        charge: {
          ultimateId: 'brazier_cataclysm',
          element: 'earth',
          targetRow: 'all',
          basePower: 300,
          pierceShield: true,
          remainingTurns: 1,
          totalTurns: 2,
          interruptKinds: ['counter_element', 'shield_break', 'charge_lock'],
          backlashDamageBp: 900,
          backlashWeakness: 2,
          backlashVulnerable: 1,
        },
        turnsSinceCharge: 0,
        summonCount: 2,
      },
    },
  };
}

function makeAbyssP2ChargingState(options?: {
  readonly escortElement?: 'metal' | 'water' | 'wood' | 'fire' | 'earth';
  readonly bossShield?: number;
}): RunState {
  const base = createRun(91, {
    starterParty: [{ speciesId: 'seal_vermilion' }, { speciesId: 'echo_well' }],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const baseUnit = base.party.members[0]!;
  const boss = {
    ...baseUnit,
    uid: 'foe_boss_abyss_p2',
    speciesId: 'corrode_abyss',
    clan: 'corrode' as const,
    element: 'water' as const,
    skillIds: ['corrode_spore', 'corrode_miasma', 'corrode_seep'],
    row: 'front' as const,
    hp: 68,
    maxHp: 140,
    shield: options?.bossShield ?? 84,
    weakness: 0,
    statuses: [],
  };
  const escort = {
    ...baseUnit,
    uid: 'foe_escort_metal',
    speciesId: 'echo_eave',
    clan: 'echo' as const,
    element: options?.escortElement ?? 'metal',
    skillIds: ['echo_bell'],
    row: 'back' as const,
    hp: 48,
    maxHp: 60,
    shield: 0,
    weakness: 0,
    statuses: [],
  };
  return {
    ...base,
    floor: 3,
    phase: 'battle',
    party: {
      ...base.party,
      activeIndex: 0,
      members: base.party.members.map((m, idx) =>
        idx === 0 ? { ...m, hp: 90, maxHp: 90, charge: 4 } : { ...m, hp: 85, maxHp: 85, charge: 0 },
      ),
    },
    battle: {
      encounterId: 'enc_f3_boss_abyss',
      turn: 5,
      awaitingAction: 'player',
      enemies: [boss, escort],
      enemyIntents: [
        {
          actorUid: boss.uid,
          skillId: 'abyss_deluge',
          targetSide: 'player',
          targetRow: 'all',
          estimatedDamage: 26,
        },
      ],
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactTargetUid: boss.uid,
      pactAttempts: 0,
      maxPactAttempts: 2,
      enemyEnrageStacks: 0,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 20,
        chanceBp: 2200,
        breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 300 },
        bondCondition: { kind: 'min_weakness', value: 3 },
        conditionMet: false,
      },
      isBoss: true,
      allowEvade: false,
      bossState: {
        archetypeId: 'f3_abyss',
        bossUid: boss.uid,
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 1,
        charge: {
          ultimateId: 'abyss_deluge',
          element: 'water',
          targetRow: 'all',
          basePower: 52,
          pierceShield: false,
          remainingTurns: 1,
          totalTurns: 2,
          interruptKinds: ['shield_break', 'counter_element', 'charge_lock'],
          backlashDamageBp: 900,
          backlashWeakness: 2,
          backlashVulnerable: 1,
        },
      },
    },
  };
}

describe('R9 Audit #2 [P1 · Class 2]: ExploreScene explore -> victory clears lingering boss defeat banner & pending ceremonies', () => {
  it('resets bossStageDirector and pendingBossCeremonies on Floor 5 explore -> victory and draws zero 终夜伏诛 text over victory settlement', () => {
    const scene = new ExploreScene() as unknown as SceneAccess;
    try {
      const exploreF5 = makeFloor5ExploreState();
      const victoryF5: RunState = {
        ...exploreF5,
        tick: exploreF5.tick + 1,
        floor: 5,
        phase: 'victory',
        battle: null,
        lastEvents: [
          {
            type: 'phase_changed',
            from: 'explore',
            to: 'victory',
          },
        ],
      };

      // Defeating Floor 5 f5_warden_brazier leaves the 1.25s boss defeat banner active on explore
      scene.bossStageDirector.triggerBossDefeated({
        isFinalBoss: true,
        archetypeId: 'f5_warden_brazier',
        maxPhases: 3,
        outcome: 'slain',
        bossName: '镇渊古炉 · 炉烬兽',
        rewardSummary: '全队气血 +36 · 古庭清朗',
        viewportWidth: 1280,
        viewportHeight: 720,
      });
      let staleCeremonyRan = false;
      scene.scheduleBossCeremony(400, () => {
        staleCeremonyRan = true;
      });
      expect(scene.bossStageDirector.isActive()).toBe(true);
      expect(scene.pendingBossCeremonies.length).toBe(1);

      // Player interacts with 5F stairs within 1.25s -> explore -> victory (floor stays 5)
      scene.updatePresentationState(
        { type: 'interact' },
        exploreF5,
        victoryF5,
        null,
      );

      expect(scene.bossStageDirector.isActive()).toBe(false);
      expect(scene.pendingBossCeremonies.length).toBe(0);
      expect(staleCeremonyRan).toBe(false);

      // Render Victory settlement screen and assert zero boss defeat overlay leaks over it
      const rec = createMockCanvas();
      scene.stageCtx = rec.ctx;
      scene.stageTexture = { refresh: () => {} };
      scene.runState = victoryF5;
      scene.currentVm = projectRunStateToViewModel(victoryF5, { content: CONTENT_PACK });
      scene.redrawStage();

      const drawnText = rec.texts.map((t) => t.text).join(' | ');
      expect(drawnText).not.toContain('终夜伏诛');
      expect(drawnText).not.toContain('破晓归亭');
      expect(drawnText).not.toContain('镇守伏诛');
    } finally {
      scene.dispose();
    }
  });

  it('positive controls: battle -> explore boss_defeated still keeps 终夜伏诛 banner, and battle -> gameover boss_ultimate_unleashed still keeps 绝技倾泻 banner', () => {
    const scene = new ExploreScene() as unknown as SceneAccess;
    try {
      const exploreF5 = makeFloor5ExploreState();
      const battleF5 = makeFloor5BossBattleState(exploreF5);
      const battleF5Vm = projectRunStateToViewModel(battleF5, { content: CONTENT_PACK });

      const afterDefeatExplore: RunState = {
        ...exploreF5,
        tick: battleF5.tick + 1,
        lastEvents: [
          {
            type: 'boss_defeated',
            bossUid: 'foe_boss_brazier',
            archetypeId: 'f5_warden_brazier',
            floor: 5,
            finalPhase: 3,
            outcome: 'slain',
            partyHealAmount: 36,
            relicRewardGranted: false,
          },
          {
            type: 'phase_changed',
            from: 'battle',
            to: 'explore',
          },
        ],
      };
      const afterDefeatVm = projectRunStateToViewModel(afterDefeatExplore, { content: CONTENT_PACK });

      scene.updatePresentationState(
        { type: 'use_skill', skillIndex: 0 },
        battleF5,
        afterDefeatExplore,
        battleF5Vm.battle,
      );
      scene.triggerFeedbackForStep(afterDefeatExplore, afterDefeatVm, battleF5Vm.battle);
      expect(scene.bossStageDirector.isActive()).toBe(true);

      const recExplore = createMockCanvas();
      scene.stageCtx = recExplore.ctx;
      scene.stageTexture = { refresh: () => {} };
      scene.runState = afterDefeatExplore;
      scene.currentVm = afterDefeatVm;
      scene.bossStageDirector.update(120);
      scene.redrawStage();
      expect(recExplore.texts.some((t) => t.text.includes('终夜伏诛'))).toBe(true);

      // Now verify battle -> gameover with boss_ultimate_unleashed remains intact
      const ultWipeState: RunState = {
        ...battleF5,
        tick: battleF5.tick + 2,
        phase: 'gameover',
        battle: null,
        party: {
          ...battleF5.party,
          members: battleF5.party.members.map((m) => ({ ...m, hp: 0 })),
        },
        lastEvents: [
          {
            type: 'boss_ultimate_unleashed',
            bossUid: 'foe_boss_brazier',
            ultimateId: 'brazier_cataclysm',
            element: 'earth',
            totalDamage: 140,
            targetsHit: 2,
          },
          {
            type: 'phase_changed',
            from: 'battle',
            to: 'gameover',
          },
        ],
      };
      const ultWipeVm = projectRunStateToViewModel(ultWipeState, { content: CONTENT_PACK });
      scene.updatePresentationState(
        { type: 'use_skill', skillIndex: 0 },
        battleF5,
        ultWipeState,
        battleF5Vm.battle,
      );
      scene.triggerFeedbackForStep(ultWipeState, ultWipeVm, battleF5Vm.battle);
      expect(scene.bossStageDirector.isActive()).toBe(true);

      const recWipe = createMockCanvas();
      scene.stageCtx = recWipe.ctx;
      scene.stageTexture = { refresh: () => {} };
      scene.runState = ultWipeState;
      scene.currentVm = ultWipeVm;
      scene.bossStageDirector.update(80);
      scene.redrawStage();
      expect(recWipe.texts.some((t) => t.text.includes('绝技倾泻'))).toBe(true);
    } finally {
      scene.dispose();
    }
  });
});

describe('R9 Audit #5 [P2 · Class 3]: Boss Charge Strip 3-Route Compaction, 1024x640 Target Pill & Cross-Element Tactical Coach Fallback', () => {
  it('tightens f3_abyss.warningSummary to <= 32 chars while preserving key tactical cues and zero forbidden terms', () => {
    const summary = BOSS_PRESENTATION_CATALOG.f3_abyss.warningSummary;
    expect(summary.length).toBeLessThanOrEqual(32);
    expect(summary).toContain('渊潮覆坛');
    expect(summary).toContain('破盾');
    expect(summary).toContain('土克');
    expect(summary).toContain('封能');
    expect(findForbiddenTerm(summary)).toBeNull();
  });

  it('compacts 3-route shield_break charge strip labels with zero horizontal squash and renders 全阵 target pill at both 1280x720 and 1024x640', () => {
    const abyssP2View: BossStageHudView = {
      archetypeId: 'f3_abyss',
      bossName: '渊蚀兽',
      bossTitle: '渊蚀守坛',
      clan: 'corrode',
      element: 'water',
      hp: 68,
      maxHp: 140,
      shield: 84,
      phase: 2,
      maxPhases: 2,
      phaseTitle: '浊渊唤潮',
      phaseThresholdsBp: [5000],
      weakness: 1,
      enrageStacks: 0,
      effectiveHostility: 30,
      isSelectedTarget: true,
      hasLivingAdds: true,
      intentSummary: null,
      charge: {
        ultimateId: 'abyss_deluge',
        ultimateName: '渊潮覆坛',
        element: 'water',
        remainingTurns: 1,
        interruptLabel: formatInterruptInstruction(['shield_break', 'counter_element', 'charge_lock'], 'water'),
        targetSummary: '全阵',
        targetRow: 'all',
        estimatedPower: 26,
        pierceShield: false,
      },
    };

    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      for (const vw of [1280, 1024] as const) {
        const rec = createMockCanvas();
        drawBossHudBar(rec.ctx, abyssP2View, 0.5, false, vw);

        // Right-hand interrupt pill must preserve all 3 routes + shield count AND fit with ZERO horizontal squash!
        const intDraw = rec.texts.find(
          (t) => (t.text.includes('破盾') || t.text.includes('护盾')) && t.text.includes('封能'),
        );
        expect(intDraw, `Missing interrupt pill at vw=${vw}`).toBeDefined();
        expect(intDraw!.text).toBe('任一断：破盾(84)/土克/封能');
        expect(intDraw!.maxWidth).toBeDefined();
        expect(rec.measureWidth(intDraw!.text)).toBeLessThanOrEqual(intDraw!.maxWidth!);

        // 全阵 target pill MUST render even at 1024x640 (sw = 600)!
        const targetPill = rec.texts.find((t) => t.text === '全阵');
        expect(targetPill, `Missing 全阵 target pill at vw=${vw}`).toBeDefined();

        // Charge headline must also fit without squashing
        const chargeHead = rec.texts.find((t) => t.text.includes('渊潮覆坛'));
        expect(chargeHead).toBeDefined();
        expect(rec.measureWidth(chargeHead!.text)).toBeLessThanOrEqual(chargeHead!.maxWidth!);

        assertArtCompliance(rec);

        // Zero steady-state measureText on subsequent frames
        const callsAfterF1 = rec.measureCalls;
        for (let f = 2; f <= 5; f += 1) {
          drawBossHudBar(rec.ctx, abyssP2View, 0.5 + f * 0.016, false, vw);
        }
        expect(rec.measureCalls).toBe(callsAfterF1);
      }

      // Also verify Floor 5 f5_warden_brazier P1 (shield 56, 3-route with shield_break) at 1280x720 & 1024x640
      const b1Meta = getBossPresentationMeta('f5_warden_brazier', 1, 'brazier_cataclysm', 'metal');
      const brazierP1View: BossStageHudView = {
        archetypeId: 'f5_warden_brazier',
        bossName: b1Meta.bossName,
        bossTitle: b1Meta.bossTitle,
        clan: 'ember',
        element: 'metal',
        hp: 76,
        maxHp: 76,
        shield: 56,
        phase: 1,
        maxPhases: 3,
        phaseTitle: b1Meta.phaseTitle,
        phaseThresholdsBp: [6500, 3000],
        weakness: 0,
        enrageStacks: 0,
        effectiveHostility: 20,
        isSelectedTarget: true,
        hasLivingAdds: true,
        intentSummary: null,
        charge: {
          ultimateId: 'brazier_cataclysm',
          ultimateName: b1Meta.ultimateName,
          element: 'metal',
          remainingTurns: 1,
          interruptLabel: formatInterruptInstruction(['shield_break', 'counter_element', 'charge_lock'], 'metal'),
          targetSummary: '全阵',
          targetRow: 'all',
          estimatedPower: 30,
          pierceShield: false,
        },
      };
      for (const vw of [1280, 1024] as const) {
        const rec = createMockCanvas();
        drawBossHudBar(rec.ctx, brazierP1View, 0.5, false, vw);
        const intDraw = rec.texts.find(
          (t) => (t.text.includes('破盾') || t.text.includes('护盾')) && t.text.includes('封能'),
        );
        expect(intDraw).toBeDefined();
        expect(intDraw!.text).toBe('任一断：破盾(56)/火克/封能');
        expect(rec.measureWidth(intDraw!.text)).toBeLessThanOrEqual(intDraw!.maxWidth!);
        expect(rec.texts.some((t) => t.text === '全阵')).toBe(true);
        assertArtCompliance(rec);
      }

      // Also verify f5_warden_brazier P3 (shield 20, counter_element + shield_break + charge_lock, wood counter)
      const b3Meta = getBossPresentationMeta('f5_warden_brazier', 3, 'brazier_cataclysm', 'earth');
      const brazierP3View: BossStageHudView = {
        archetypeId: 'f5_warden_brazier',
        bossName: b3Meta.bossName,
        bossTitle: b3Meta.bossTitle,
        clan: 'ember',
        element: 'earth',
        hp: 50,
        maxHp: 210,
        shield: 20,
        phase: 3,
        maxPhases: 3,
        phaseTitle: b3Meta.phaseTitle,
        phaseThresholdsBp: [6500, 3000],
        weakness: 1,
        enrageStacks: 0,
        effectiveHostility: 40,
        isSelectedTarget: true,
        hasLivingAdds: false,
        intentSummary: null,
        charge: {
          ultimateId: 'brazier_cataclysm',
          ultimateName: b3Meta.ultimateName,
          element: 'earth',
          remainingTurns: 1,
          interruptLabel: formatInterruptInstruction(['counter_element', 'shield_break', 'charge_lock'], 'earth'),
          targetSummary: '全阵',
          targetRow: 'all',
          estimatedPower: 42,
          pierceShield: true,
        },
      };
      for (const vw of [1280, 1024] as const) {
        const rec = createMockCanvas();
        drawBossHudBar(rec.ctx, brazierP3View, 0.5, false, vw);
        const intDraw = rec.texts.find(
          (t) => (t.text.includes('破盾') || t.text.includes('护盾')) && t.text.includes('封能'),
        );
        expect(intDraw).toBeDefined();
        expect(intDraw!.text).toBe('任一断：木克/破盾(20)/封能');
        expect(rec.measureWidth(intDraw!.text)).toBeLessThanOrEqual(intDraw!.maxWidth!);
        assertArtCompliance(rec);
      }

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });

  it('detects cross-element counter skill (Fire seal_vermilion Earth [J] 落碑刻纹) when content is omitted and boss is targeted, without false-positive when targeting another foe or back-locked', () => {
    const state = makeAbyssP2ChargingState({ escortElement: 'metal', bossShield: 84 });

    // (a) Targeting Water boss (selectedTargetIndex: 0) with content OMITTED -> must still recommend [J] 落碑刻纹 via impactPreview.matchupTone === 'advantage'
    const vmOnBoss = projectRunStateToViewModel(state, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    const slot0 = vmOnBoss.party[0]?.skills?.[0];
    expect(slot0?.id).toBe('seal_etch');
    expect(slot0?.name).toBe('落碑刻纹');
    expect(slot0?.impactPreview?.matchupTone).toBe('advantage');

    const hintNoContent = resolveBossBattleTacticalHint(state, vmOnBoss);
    expect(hintNoContent).not.toBeNull();
    expect(hintNoContent?.stepTag).toBe('蓄力打断');
    expect(hintNoContent?.text).toContain('[J]');
    expect(hintNoContent?.text).toContain('落碑刻纹');
    expect(hintNoContent?.text).toContain('土行克制技');
    expect(hintNoContent?.highlightAction).toBe('skill0');

    // (b) Negative control: targeting Metal escort (selectedTargetIndex: 1 -> targetingOtherFoe === true)
    // Fire skills (seal_cinnabar / uni_cinder_thrust) have impactPreview.matchupTone === 'advantage' against the METAL escort, NOT the Water boss!
    // Without content, we MUST NOT trust impactPreview against another foe!
    const vmOnMetalEscort = projectRunStateToViewModel(state, { content: CONTENT_PACK, selectedTargetIndex: 1 });
    const escortSlot2 = vmOnMetalEscort.party[0]?.skills?.[2];
    expect(escortSlot2?.impactPreview?.matchupTone).toBe('advantage');
    const hintOnEscortNoContent = resolveBossBattleTacticalHint(state, vmOnMetalEscort);
    expect(hintOnEscortNoContent?.text ?? '').not.toContain('残火穿锋');
    expect(hintOnEscortNoContent?.text ?? '').not.toContain('朱砂裂印');

    // (c) Negative control: uncastable [J] slot must not be recommended
    const patchActiveSkill0 = (
      vm: UiViewModel,
      patch: Partial<NonNullable<UiViewModel['party'][number]['skills']>[number]>,
    ): UiViewModel => {
      const patchUnits = (units: UiViewModel['party']): UiViewModel['party'] =>
        units.map((u, idx) =>
          idx === 0
            ? {
                ...u,
                skills: (u.skills ?? []).map((sk, sIdx) => (sIdx === 0 ? { ...sk, ...patch } : sk)),
              }
            : u,
        );
      return {
        ...vm,
        party: patchUnits(vm.party),
        battle: vm.battle ? { ...vm.battle, allies: patchUnits(vm.battle.allies) } : null,
      };
    };

    const vmUncastable = patchActiveSkill0(vmOnBoss, { castable: false });
    const hintUncastable = resolveBossBattleTacticalHint(state, vmUncastable);
    expect(hintUncastable?.text ?? '').not.toContain('落碑刻纹');

    // (d) Negative control: back-row locked skill hitting back add with advantage must not be treated as hitting front boss
    const vmBackLocked = patchActiveSkill0(vmOnBoss, { rowTarget: 'back' as const });
    const hintBackLocked = resolveBossBattleTacticalHint(state, vmBackLocked);
    expect(hintBackLocked?.text ?? '').not.toContain('落碑刻纹');
  });

  it('NEW #3a [P2 · Class 3]: compacts 3-route non-shield_break charge pills (f3_kiln / f3_fume) whenever full pill would squash charge headline or drop target pill at 1280x720 & 1024x640', () => {
    const cases: readonly BossStageHudView[] = [
      {
        archetypeId: 'f3_kiln',
        bossName: '窑烬兽',
        bossTitle: '古窑残主 · 窑烬兽',
        clan: 'ember',
        element: 'fire',
        hp: 30,
        maxHp: 68,
        shield: 60,
        phase: 2,
        maxPhases: 2,
        phaseTitle: '开窑焚火',
        phaseThresholdsBp: [5000],
        weakness: 0,
        enrageStacks: 0,
        effectiveHostility: 40,
        isSelectedTarget: true,
        hasLivingAdds: false,
        intentSummary: null,
        charge: {
          ultimateId: 'kiln_inferno',
          ultimateName: '窑烬焚坛',
          element: 'fire',
          remainingTurns: 2,
          interruptLabel: formatInterruptInstruction(['counter_element', 'min_weakness', 'charge_lock'], 'fire', 2),
          targetSummary: '全阵',
          targetRow: 'all',
          estimatedPower: 148,
          pierceShield: true,
        },
      },
      {
        archetypeId: 'f3_fume',
        bossName: '瘴蚀兽',
        bossTitle: '赤瘴荆坛 · 瘴蚀兽',
        clan: 'corrode',
        element: 'fire',
        hp: 30,
        maxHp: 64,
        shield: 32,
        phase: 2,
        maxPhases: 2,
        phaseTitle: '焦瘴合围',
        phaseThresholdsBp: [5000],
        weakness: 0,
        enrageStacks: 0,
        effectiveHostility: 40,
        isSelectedTarget: true,
        hasLivingAdds: true,
        intentSummary: null,
        charge: {
          ultimateId: 'fume_blight',
          ultimateName: '焦瘴覆阵',
          element: 'fire',
          remainingTurns: 2,
          interruptLabel: formatInterruptInstruction(['clear_adds', 'min_weakness', 'charge_lock'], 'fire', 2, true),
          targetSummary: '全阵',
          targetRow: 'all',
          estimatedPower: 130,
          pierceShield: false,
        },
      },
    ];
    for (const view of cases) {
      for (const vw of [1280, 1024] as const) {
        const rec = createMockCanvas();
        drawBossHudBar(rec.ctx, view, 0.5, false, vw);
        const chgDraw = rec.texts.find((t) => t.text.includes('蓄力'));
        expect(chgDraw, `${view.archetypeId} vw=${vw} missing charge headline`).toBeDefined();
        expect(chgDraw!.maxWidth).toBeDefined();
        expect(
          rec.measureWidth(chgDraw!.text),
          `${view.archetypeId} vw=${vw} charge headline must not squash`,
        ).toBeLessThanOrEqual(chgDraw!.maxWidth!);
        expect(
          rec.texts.some((t) => t.text === '全阵'),
          `${view.archetypeId} vw=${vw} must preserve 全阵 target pill`,
        ).toBe(true);
        assertArtCompliance(rec);
      }
    }
  });

  it('NEW #3b [P2 · Class 3]: wantsShieldBreak detects cross-element counter skill (Fire seal_vermilion Earth [J] 落碑刻纹) on f3_abyss P1 when content is omitted, without false-positive on another foe or back-locked skill', () => {
    const base = makeAbyssP2ChargingState({ escortElement: 'metal', bossShield: 46 });
    const p1State: RunState = {
      ...base,
      battle: {
        ...base.battle!,
        bossState: {
          ...base.battle!.bossState!,
          phase: 1,
          charge: {
            ...base.battle!.bossState!.charge!,
            interruptKinds: ['shield_break'],
          },
        },
      },
    };
    const vmOnBoss = projectRunStateToViewModel(p1State, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    const hintNoContent = resolveBossBattleTacticalHint(p1State, vmOnBoss);
    expect(hintNoContent).not.toBeNull();
    expect(hintNoContent?.stepTag).toBe('蓄力打断');
    expect(hintNoContent?.text).toContain('[J]');
    expect(hintNoContent?.text).toContain('落碑刻纹');
    expect(hintNoContent?.text).toContain('优先压盾破壁');
    expect(hintNoContent?.highlightAction).toBe('skill0');

    // Negative control: targeting Metal escort must NOT treat Fire skills' advantage vs escort as countering Water boss
    const vmOnEscort = projectRunStateToViewModel(p1State, { content: CONTENT_PACK, selectedTargetIndex: 1 });
    const hintOnEscort = resolveBossBattleTacticalHint(p1State, vmOnEscort);
    expect(hintOnEscort?.text ?? '').not.toContain('残火穿锋');
    expect(hintOnEscort?.text ?? '').not.toContain('朱砂裂印');
  });
});

describe('R9 Audit #4 [P1 · Class 4]: tools/playtest/boss-capture.ts screenshot pause/resume LongTask hygiene', () => {
  it('runs waitAnimationFrame inside the paused perf window before resumePerfRecording and merges entrance screenshot + verifyCanvasNonBlank into one pause block', async () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'tools/playtest/boss-capture.ts'), 'utf8');

    // 1. Zero post-resume waitAnimationFrame() calls anywhere in pause/resume blocks
    expect(src).not.toMatch(/resumePerfRecording\([^)]*\);\s*await\s+livePage\.waitAnimationFrame\(\)/);

    // 2. Entrance screenshot and verifyCanvasNonBlank are merged inside one runPausedPerfAction block
    const entranceStart = src.indexOf('await endBattleEntry(livePage);');
    const entranceEnd = src.indexOf("if (!canvasNonBlank) desyncErrors.push('boss-enter: canvas detected blank');", entranceStart);
    expect(entranceStart).toBeGreaterThan(-1);
    expect(entranceEnd).toBeGreaterThan(entranceStart);
    const entranceBlock = src.slice(entranceStart, entranceEnd);
    expect(entranceBlock).toContain('runPausedPerfAction');
    expect(entranceBlock).toContain('-entrance.png');
    expect(entranceBlock).toContain('verifyCanvasNonBlank(livePage)');
    expect((entranceBlock.match(/\bpausePerfRecording\(/g) ?? []).length).toBe(1);
    expect((entranceBlock.match(/\bresumePerfRecording\(/g) ?? []).length).toBe(1);
    expect(entranceBlock).not.toContain('await shot(');

    // 3. Exported runPausedPerfAction helper executes exact sequence:
    //    pause -> captureScreenshot -> verifyCanvasNonBlank -> waitAnimationFrame -> resume
    const helper = (bossCapture as Record<string, unknown>).runPausedPerfAction as
      | ((
          page: { captureScreenshot(p: string): Promise<void>; waitAnimationFrame(): Promise<void> },
          action: () => Promise<void>,
          hooks: { pause(): Promise<void>; resume(): Promise<void> },
        ) => Promise<void>)
      | undefined;
    expect(typeof helper).toBe('function');

    const events: string[] = [];
    await helper!(
      {
        captureScreenshot: async () => {
          events.push('captureScreenshot');
        },
        waitAnimationFrame: async () => {
          events.push('waitAnimationFrame');
        },
      },
      async () => {
        events.push('captureScreenshot');
        events.push('verifyCanvasNonBlank');
      },
      {
        pause: async () => {
          events.push('pause');
        },
        resume: async () => {
          events.push('resume');
        },
      },
    );
    expect(events).toEqual([
      'pause',
      'captureScreenshot',
      'verifyCanvasNonBlank',
      'waitAnimationFrame',
      'resume',
    ]);

    // 4. Error recovery: resume() still runs if action() throws
    const errEvents: string[] = [];
    await expect(
      helper!(
        {
          captureScreenshot: async () => {},
          waitAnimationFrame: async () => {
            errEvents.push('waitAnimationFrame');
          },
        },
        async () => {
          errEvents.push('action_throw');
          throw new Error('capture boom');
        },
        {
          pause: async () => {
            errEvents.push('pause');
          },
          resume: async () => {
            errEvents.push('resume');
          },
        },
      ),
    ).rejects.toThrow('capture boom');
    expect(errEvents).toEqual(['pause', 'action_throw', 'resume']);
  });
});
