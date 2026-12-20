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
  resolveBossHudLayout,
  type BossStageHudView,
} from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import * as paletteModule from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  advanceBossTurnEnd,
  applyBossPhaseTransitionIfNeeded,
  clearBossChargeIfDefeated,
  createInitialBossBattleState,
  evaluateBossChargeInterrupt,
  getBossHpFloor,
  isBossPhaseLockedForPact,
  isBossReleasingUltimateThisTurn,
  resolveBossUltimateExecution,
} from '../src/sim/boss/mechanics';
import { resolveBossArchetype } from '../src/sim/boss/registry';
import type { BossBattleState, BossSimEvent } from '../src/sim/boss/types';
import {
  createRun,
  type CreatureInstance,
  type Element,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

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
  readonly fillStyle: unknown;
  readonly cardBox: Box2D | null;
}

interface GeometryRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: RecordedText[];
  readonly fillStyles: unknown[];
  readonly strokeStyles: unknown[];
  readonly fonts: string[];
  measureCalls: number;
  minY: number;
  maxY: number;
}

function createGeometryRecorder(): GeometryRecorder {
  const texts: RecordedText[] = [];
  const fillStyles: unknown[] = [];
  const strokeStyles: unknown[] = [];
  const fonts: string[] = [];

  interface Frame {
    tx: number;
    ty: number;
    sx: number;
    sy: number;
    font: string;
    cardBox: Box2D | null;
  }

  const stack: Frame[] = [];
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let font = '12px sans-serif';
  let fillStyle: unknown = '#0E1422';
  let strokeStyle: unknown = '#0E1422';
  let frameCardBox: Box2D | null = null;

  let pathMinX = Infinity;
  let pathMaxX = -Infinity;
  let pathMinY = Infinity;
  let pathMaxY = -Infinity;
  let pathHasPts = false;

  const rec: GeometryRecorder = {
    ctx: null as unknown as CanvasRenderingContext2D,
    texts,
    fillStyles,
    strokeStyles,
    fonts,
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
    set fillStyle(v: unknown) {
      fillStyle = v;
      fillStyles.push(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
      strokeStyles.push(v);
    },
    save: () => {
      stack.push({ tx, ty, sx, sy, font, cardBox: frameCardBox });
      frameCardBox = null;
    },
    restore: () => {
      const prev = stack.pop();
      if (prev !== undefined) {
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
      const h = box.maxY - box.minY;
      const w = box.maxX - box.minX;
      if (w >= 120 && h >= 24 && typeof fillStyle === 'string' && fillStyle.includes('0.9')) {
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
      for (let i = 0; i < text.length; i += 1) {
        width += text.charCodeAt(i) > 0x2e7f ? 12 : 7.2;
      }
      return { width };
    },
    fillText: (text: string, x: number, y: number) => {
      texts.push({
        text,
        x: tx + x * sx,
        y: ty + y * sy,
        fillStyle,
        cardBox: frameCardBox,
      });
    },
  };

  (rec as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return rec;
}

function assertArtCompliance(rec: GeometryRecorder): void {
  for (const f of rec.fonts) {
    const m = f.match(/(\d+(?:\.\d+)?)px/);
    if (m !== null) {
      expect(Number(m[1]), `font < 12px: ${f}`).toBeGreaterThanOrEqual(12);
    }
  }
  for (const c of [...rec.fillStyles, ...rec.strokeStyles]) {
    expect(typeof c, `non-string canvas style: ${String(c)}`).toBe('string');
    if (typeof c === 'string') {
      const norm = c.trim().toLowerCase();
      expect(['#000000', '#ffffff', 'rgb(0, 0, 0)', 'rgb(255, 255, 255)']).not.toContain(norm);
    }
  }
}

function makeFloor3BossBattleState(opts?: {
  readonly bossHp?: number;
  readonly addHp?: number;
  readonly charging?: boolean;
  readonly enrageStacks?: number;
  readonly weakness?: number;
  readonly archetypeId?: string;
}): RunState {
  const base = createRun(42, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_rust' }],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const baseUnit = base.party.members[0]!;
  const boss: CreatureInstance = {
    ...baseUnit,
    uid: 'foe_boss_abyss',
    speciesId: 'corrode_abyss',
    clan: 'corrode',
    element: 'water',
    row: 'front',
    hp: opts?.bossHp ?? 40,
    maxHp: 140,
    shield: opts?.bossHp === 0 ? 0 : 12,
    weakness: opts?.weakness ?? 3,
    hostility: 20,
    skillIds: ['corrode_spore', 'corrode_miasma', 'corrode_seep'],
    statuses: [
      { id: 'charge_lock', stacks: 1, duration: 1 },
      { id: 'vulnerable', stacks: 2, duration: 2 },
    ],
  };
  const escort: CreatureInstance = {
    ...baseUnit,
    uid: 'foe_add_silt',
    speciesId: 'corrode_silt',
    clan: 'corrode',
    element: 'water',
    row: 'back',
    hp: opts?.addHp ?? 0,
    maxHp: 60,
    shield: 0,
    weakness: 0,
    hostility: 10,
    skillIds: ['corrode_spore'],
    statuses: [],
  };
  const enemies = opts?.addHp !== undefined ? [boss, escort] : [boss];
  return {
    ...base,
    floor: 3,
    phase: 'battle',
    battle: {
      encounterId: 'enc_f3_boss_abyss',
      turn: 4,
      awaitingAction: 'player',
      enemies,
      enemyIntents: [
        {
          actorUid: boss.uid,
          skillId: 'corrode_spore',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 10,
        },
      ],
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactTargetUid: boss.uid,
      pactAttempts: 0,
      maxPactAttempts: 2,
      enemyEnrageStacks: opts?.enrageStacks ?? 2,
      pactFactors: {
        weakness: boss.weakness,
        sameClanCount: 1,
        hostility: 20,
        chanceBp: 5500,
        breakdown: { baseBp: 2500, weaknessBp: 2000, sameClanBp: 1000, hostilityPenaltyBp: 0 },
        bondCondition: { kind: 'min_weakness', value: 2 },
        conditionMet: true,
      },
      isBoss: true,
      allowEvade: false,
      bossState: {
        archetypeId: (opts?.archetypeId ?? 'f3_abyss') as BossBattleState['archetypeId'],
        bossUid: boss.uid,
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 1,
        summonCount: 1,
        charge:
          opts?.charging === true
            ? {
                ultimateId: 'abyss_deluge',
                element: 'water',
                targetRow: 'all',
                basePower: 210,
                pierceShield: false,
                remainingTurns: 1,
                totalTurns: 2,
                interruptKinds: ['shield_break', 'counter_element', 'charge_lock'],
                backlashDamageBp: 2000,
                backlashWeakness: 2,
                backlashVulnerable: 2,
              }
            : null,
      },
    },
  };
}

function makeLiveBossHudView(overrides?: Partial<BossStageHudView>): BossStageHudView {
  return {
    archetypeId: 'f3_abyss',
    bossName: '渊蚀兽',
    bossTitle: '渊蚀守坛',
    clan: 'corrode',
    element: 'water',
    hp: 96,
    maxHp: 140,
    shield: 25,
    phase: 2,
    maxPhases: 2,
    phaseTitle: '浊渊唤潮',
    phaseThresholdsBp: [5000],
    weakness: 3,
    enrageStacks: 2,
    effectiveHostility: 40,
    statuses: [
      { id: 'vulnerable', label: '易伤', stacks: 2 },
      { id: 'charge_lock', label: '封能', stacks: 1 },
    ],
    isSelectedTarget: true,
    hasLivingAdds: false,
    charge: null,
    intentSummary: '▶ 前锋 10伤',
    ...overrides,
  };
}

interface SceneOutroAccess {
  battleOutroView: BattleView | null;
  battleOutroHideFoePlate: boolean;
  bossStageDirector: BossStageDirector;
  vfx: { setBossHudActive(active: boolean): void };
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
  dispose(): void;
}

describe('R13 #2 [P1 · HOURLY_BRIEF §3.1]: Clean Defeated / Pacted Boss HUD across liveAdapter, ExploreScene & bossStage', () => {
  it('liveAdapter.projectBossStageView clears statuses, weakness, enrageStacks, charge, isSelectedTarget and sets 已伏诛 / resolvedOutcome:slain when boss hp <= 0 mid-battle', () => {
    const deadBossWithLivingAdd = makeFloor3BossBattleState({
      bossHp: 0,
      addHp: 45,
      charging: true,
      enrageStacks: 2,
      weakness: 3,
    });
    const vm = projectRunStateToViewModel(deadBossWithLivingAdd, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    const bs = vm.battle?.bossStage;
    expect(bs).toBeDefined();
    expect(bs!.hp).toBe(0);
    expect(bs!.shield).toBe(0);
    expect(bs!.charge).toBeNull();
    expect(bs!.weakness).toBe(0);
    expect(bs!.enrageStacks).toBe(0);
    expect(bs!.statuses).toEqual([]);
    expect(bs!.isSelectedTarget).toBe(false);
    expect(bs!.intentSummary).toBe('已伏诛');
    expect(bs!.resolvedOutcome).toBe('slain');
  });

  it('ExploreScene battle outro clears stale combat fields for slain boss, pacted boss (also setting vfx.setBossHudActive(false)), and add-survivor already-dead boss', () => {
    // 1. Slain boss outro
    {
      const scene = new ExploreScene() as unknown as SceneOutroAccess;
      try {
        const prevState = makeFloor3BossBattleState({ bossHp: 40, charging: false, enrageStacks: 2, weakness: 3 });
        const prevVm = projectRunStateToViewModel(prevState, { content: CONTENT_PACK, selectedTargetIndex: 0 });
        expect(prevVm.battle?.bossStage?.intentSummary).toBeTruthy();
        expect(prevVm.battle?.bossStage?.statuses?.length).toBeGreaterThan(0);

        const slainExplore: RunState = {
          ...prevState,
          tick: prevState.tick + 1,
          phase: 'explore',
          battle: null,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: prevState.party.members[0]!.uid,
              targetUid: 'foe_boss_abyss',
              skillId: 'echo_bell',
              damage: 50,
              blockedByShield: 0,
              relation: 'advantage',
              isCrit: false,
            },
            { type: 'unit_fainted', uid: 'foe_boss_abyss', side: 'enemy' },
            {
              type: 'boss_defeated',
              bossUid: 'foe_boss_abyss',
              archetypeId: 'f3_abyss',
              floor: 3,
              finalPhase: 2,
              outcome: 'slain',
              partyHealAmount: 24,
              relicRewardGranted: false,
            },
          ],
        };
        scene.updatePresentationState({ type: 'use_skill', skillIndex: 0 }, prevState, slainExplore, prevVm.battle);
        const outroBs = scene.battleOutroView?.bossStage;
        expect(outroBs).toBeDefined();
        expect(outroBs!.hp).toBe(0);
        expect(outroBs!.shield).toBe(0);
        expect(outroBs!.charge).toBeNull();
        expect(outroBs!.weakness).toBe(0);
        expect(outroBs!.enrageStacks).toBe(0);
        expect(outroBs!.statuses).toEqual([]);
        expect(outroBs!.isSelectedTarget).toBe(false);
        expect(outroBs!.intentSummary).toBe('已伏诛');
        expect(outroBs!.resolvedOutcome).toBe('slain');
      } finally {
        scene.dispose();
      }
    }

    // 2. Pacted boss outro -> hp: 0, resolvedOutcome: 'pacted', intentSummary: '已结契', vfx.setBossHudActive(false)
    {
      const scene = new ExploreScene() as unknown as SceneOutroAccess;
      try {
        const prevState = makeFloor3BossBattleState({ bossHp: 40, charging: true, enrageStacks: 2, weakness: 3 });
        const prevVm = projectRunStateToViewModel(prevState, { content: CONTENT_PACK, selectedTargetIndex: 0 });
        const pactedExplore: RunState = {
          ...prevState,
          tick: prevState.tick + 1,
          phase: 'explore',
          battle: null,
          lastEvents: [
            { type: 'pact_attempted', speciesId: 'corrode_abyss', targetUid: 'foe_boss_abyss', chanceBp: 8500 },
            { type: 'pact_resolved', speciesId: 'corrode_abyss', succeeded: true, chanceBp: 8500, enraged: false },
            {
              type: 'boss_defeated',
              bossUid: 'foe_boss_abyss',
              archetypeId: 'f3_abyss',
              floor: 3,
              finalPhase: 2,
              outcome: 'pacted',
              partyHealAmount: 24,
              relicRewardGranted: false,
            },
          ],
        };
        const pactedVm = projectRunStateToViewModel(pactedExplore, { content: CONTENT_PACK });
        const bossHudSpy = vi.spyOn(scene.vfx, 'setBossHudActive');
        scene.updatePresentationState({ type: 'attempt_pact' }, prevState, pactedExplore, prevVm.battle);
        scene.triggerFeedbackForStep(pactedExplore, pactedVm, prevVm.battle);

        const outroBs = scene.battleOutroView?.bossStage;
        expect(outroBs).toBeDefined();
        expect(outroBs!.hp).toBe(0);
        expect(outroBs!.shield).toBe(0);
        expect(outroBs!.charge).toBeNull();
        expect(outroBs!.weakness).toBe(0);
        expect(outroBs!.enrageStacks).toBe(0);
        expect(outroBs!.statuses).toEqual([]);
        expect(outroBs!.isSelectedTarget).toBe(false);
        expect(outroBs!.intentSummary).toBe('已结契');
        expect(outroBs!.resolvedOutcome).toBe('pacted');
        expect(bossHudSpy).toHaveBeenCalledWith(false);
        expect(bossHudSpy).not.toHaveBeenCalledWith(true);
      } finally {
        scene.dispose();
      }
    }

    // 3. Add-survivor case: boss was ALREADY dead (hp: 0) before final add died
    {
      const scene = new ExploreScene() as unknown as SceneOutroAccess;
      try {
        const prevState = makeFloor3BossBattleState({ bossHp: 0, addHp: 25, charging: false });
        const prevVm = projectRunStateToViewModel(prevState, { content: CONTENT_PACK, selectedTargetIndex: 1 });
        // Simulate legacy/stale prevBattleView.bossStage carrying stale combat telemetry while hp === 0
        const staleDeadPrevBattle: BattleView = {
          ...prevVm.battle!,
          bossStage: makeLiveBossHudView({ hp: 0, shield: 10, weakness: 3, enrageStacks: 2, isSelectedTarget: true, intentSummary: '▶ 前锋 10伤' }),
        };
        const addKillExplore: RunState = {
          ...prevState,
          tick: prevState.tick + 1,
          phase: 'explore',
          battle: null,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: prevState.party.members[0]!.uid,
              targetUid: 'foe_add_silt',
              skillId: 'echo_bell',
              damage: 30,
              blockedByShield: 0,
              relation: 'neutral',
              isCrit: false,
            },
            { type: 'unit_fainted', uid: 'foe_add_silt', side: 'enemy' },
            {
              type: 'boss_defeated',
              bossUid: 'foe_boss_abyss',
              archetypeId: 'f3_abyss',
              floor: 3,
              finalPhase: 2,
              outcome: 'slain',
              partyHealAmount: 24,
              relicRewardGranted: false,
            },
          ],
        };
        scene.updatePresentationState({ type: 'use_skill', skillIndex: 0 }, prevState, addKillExplore, staleDeadPrevBattle);
        const outroBs = scene.battleOutroView?.bossStage;
        expect(outroBs).toBeDefined();
        expect(outroBs!.hp).toBe(0);
        expect(outroBs!.shield).toBe(0);
        expect(outroBs!.weakness).toBe(0);
        expect(outroBs!.enrageStacks).toBe(0);
        expect(outroBs!.statuses).toEqual([]);
        expect(outroBs!.isSelectedTarget).toBe(false);
        expect(outroBs!.intentSummary).toBe('已伏诛');
        expect(outroBs!.resolvedOutcome).toBe('slain');
      } finally {
        scene.dispose();
      }
    }
  });

  it('drawBossHudBar renders calm defeated/pacted state (已伏诛 / 已结契, 0/maxHp) suppressing all live combat tags, statuses, ◎, weakness, enrage, and charge strip across viewports & motion modes with 0 withAlpha()', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      const staleSlainView = makeLiveBossHudView({
        hp: 0,
        shield: 25,
        weakness: 3,
        enrageStacks: 2,
        isSelectedTarget: true,
        intentSummary: '▶ 前锋 10伤',
        charge: {
          ultimateId: 'abyss_deluge',
          ultimateName: '渊潮覆坛',
          element: 'water',
          remainingTurns: 1,
          interruptLabel: '打断：击破护盾',
          targetSummary: '全阵',
          estimatedPower: 26,
        },
        resolvedOutcome: 'slain',
      });
      const pactedView = makeLiveBossHudView({
        hp: 0,
        shield: 0,
        weakness: 2,
        enrageStacks: 1,
        isSelectedTarget: true,
        intentSummary: '已结契',
        charge: null,
        resolvedOutcome: 'pacted',
      });

      for (const vw of [1280, 1024] as const) {
        const layout = resolveBossHudLayout(vw);
        for (const reducedMotion of [false, true] as const) {
          for (const [view, expectedBadge] of [
            [staleSlainView, '已伏诛'],
            [pactedView, '已结契'],
          ] as const) {
            const rec = createGeometryRecorder();
            drawBossHudBar(rec.ctx, view, 0.5, reducedMotion, vw);
            const texts = rec.texts.map((t) => t.text);
            const joined = texts.join(' | ');

            expect(texts).toContain('气血 0/140');
            expect(texts).toContain(expectedBadge);
            expect(joined).not.toContain('◎');
            expect(joined).not.toContain('▶ 前锋 10伤');
            expect(joined).not.toContain('易伤×2');
            expect(joined).not.toContain('封能×1');
            expect(joined).not.toContain('激怒×');
            expect(joined).not.toContain('虚弱 ');
            expect(joined).not.toContain('盾 +');
            expect(joined).not.toContain('蓄力');
            expect(joined).not.toContain('敌意 ');
            expect(joined).not.toContain('惧土');
            expect(rec.minY).toBeGreaterThanOrEqual(layout.y);
            expect(rec.maxY).toBeLessThanOrEqual(layout.y + layout.barHeight + 1);
            assertArtCompliance(rec);

            const m1 = rec.measureCalls;
            drawBossHudBar(rec.ctx, view, 0.7, reducedMotion, vw);
            expect(rec.measureCalls).toBe(m1);
          }
        }
      }
      // Also verify live -> dead strCache transition on the same canvas context immediately clears ◎ and updates HP to 0
      const sharedRec = createGeometryRecorder();
      drawBossHudBar(sharedRec.ctx, makeLiveBossHudView({ hp: 96, isSelectedTarget: true }), 0.4, false, 1280);
      expect(sharedRec.texts.some((t) => t.text.includes('◎'))).toBe(true);
      sharedRec.texts.length = 0;
      drawBossHudBar(sharedRec.ctx, staleSlainView, 0.5, false, 1280);
      const afterTexts = sharedRec.texts.map((t) => t.text).join(' | ');
      expect(afterTexts).toContain('气血 0/140');
      expect(afterTexts).toContain('已伏诛');
      expect(afterTexts).not.toContain('◎');

      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });
});

describe('R13 #5 [P2] & HOURLY_BRIEF §3.2: Defeat Clears elemShift + Single-Turn Double-Phase P1->P2->P3 Coalescing', () => {
  it('R13 #5: triggerBossDefeated unconditionally clears same-turn elemShift, and drawOverlay suppresses elemShift rings & badge even if triggered after defeat', () => {
    // 1. Same-turn shift -> defeat clears elemShift immediately
    const dir = new BossStageDirector();
    dir.beginStep();
    dir.triggerElementShift({ fromElement: 'water', toElement: 'wood', bossPos: BATTLE_STAGE_SLOTS.foeFront, seed: 11 });
    dir.triggerBossDefeated({
      isFinalBoss: true,
      archetypeId: 'f5_abyss_fume',
      maxPhases: 3,
      outcome: 'slain',
      bossName: '双瘴渊主 · 瘴蚀兽',
      rewardSummary: '全队回血 +30',
      viewportWidth: 1280,
      viewportHeight: 720,
    });
    dir.update(120);
    const rec1 = createGeometryRecorder();
    dir.drawOverlay(rec1.ctx, 1280, 720);
    const joined1 = rec1.texts.map((t) => t.text).join(' | ');
    expect(joined1).toContain('终夜伏诛');
    expect(joined1).not.toContain('五行转相');

    // 2. Even if triggerElementShift fires AFTER triggerBossDefeated, drawOverlay draws ZERO elemShift badge/rings
    const dirRev = new BossStageDirector();
    dirRev.beginStep();
    dirRev.triggerBossDefeated({
      isFinalBoss: true,
      archetypeId: 'f5_abyss_fume',
      maxPhases: 3,
      outcome: 'slain',
      bossName: '双瘴渊主 · 瘴蚀兽',
      rewardSummary: '全队回血 +30',
      viewportWidth: 1280,
      viewportHeight: 720,
    });
    dirRev.triggerElementShift({ fromElement: 'water', toElement: 'wood', bossPos: BATTLE_STAGE_SLOTS.foeFront, seed: 12 });
    dirRev.update(120);
    const rec2 = createGeometryRecorder();
    const arcSpy = vi.spyOn(rec2.ctx, 'arc');
    dirRev.drawOverlay(rec2.ctx, 1280, 720);
    const joined2 = rec2.texts.map((t) => t.text).join(' | ');
    expect(joined2).toContain('终夜伏诛');
    expect(joined2).not.toContain('五行转相');
    expect(arcSpy).toHaveBeenCalledTimes(0);
  });

  it('HOURLY_BRIEF §3.2: BossStageDirector coalesces same-turn P1->P2->P3 phase banners (merging shield/spd deltas) and fire->water->wood shift chain with 0px overlap at 1280x720 & 1024x640', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      const dir = new BossStageDirector();
      dir.beginStep();
      dir.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '浊潮返噬',
        detailTag: '护盾 +92 · 速度 +2',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        viewportWidth: 1280,
        viewportHeight: 720,
        seed: 101,
      });
      dir.triggerElementShift({
        fromElement: 'fire',
        toElement: 'water',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        seed: 101,
      });
      // Staggered 260ms later in the same turn (stepGen unchanged)
      dir.update(260);
      dir.triggerPhaseChange({
        fromPhase: 2,
        toPhase: 3,
        phaseTitle: '终夜归瘴',
        detailTag: '护盾 +44 · 速度 +2',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        viewportWidth: 1280,
        viewportHeight: 720,
        seed: 102,
      });
      dir.triggerElementShift({
        fromElement: 'water',
        toElement: 'wood',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        seed: 102,
      });
      dir.update(140);

      for (const [w, h] of [
        [1280, 720],
        [1024, 640],
      ] as const) {
        const rec = createGeometryRecorder();
        dir.drawOverlay(rec.ctx, w, h);
        const phaseTitle = rec.texts.find((t) => t.text.includes('连破二/三阶') && t.text.includes('终夜归瘴'));
        const phaseDetail = rec.texts.find((t) => t.text === '护盾 +136 · 速度 +4');
        const shiftBadge = rec.texts.find((t) => t.text === '五行转相 · 火→水→木（改惧金）');

        expect(phaseTitle, `missing coalesced phase title at ${w}x${h}`).toBeDefined();
        expect(phaseDetail, `missing merged phase detail at ${w}x${h}`).toBeDefined();
        expect(shiftBadge, `missing chained shift badge at ${w}x${h}`).toBeDefined();
        expect(phaseTitle!.cardBox).not.toBeNull();
        expect(shiftBadge!.cardBox).not.toBeNull();

        const safeTop = resolveBossHudLayout(w).chargeStripY + resolveBossHudLayout(w).chargeHeight + 6;
        expect(shiftBadge!.cardBox!.minY).toBeGreaterThanOrEqual(safeTop);
        expect(phaseTitle!.cardBox!.minY).toBeGreaterThanOrEqual(safeTop);
        // Zero vertical overlap between shift badge and phase card
        const separated =
          shiftBadge!.cardBox!.maxY <= phaseTitle!.cardBox!.minY - 6 ||
          shiftBadge!.cardBox!.minY >= phaseTitle!.cardBox!.maxY + 6;
        expect(separated, `shift badge overlaps phase card at ${w}x${h}`).toBe(true);
        assertArtCompliance(rec);
        expect(findForbiddenTerm(`${phaseTitle!.text} ${phaseDetail!.text} ${shiftBadge!.text}`)).toBeNull();
      }

      // Reset clears chain so a subsequent standalone shift renders normal 2-element arrow
      dir.reset();
      dir.beginStep();
      dir.triggerElementShift({ fromElement: 'earth', toElement: 'fire', bossPos: BATTLE_STAGE_SLOTS.foeFront, seed: 5 });
      dir.update(80);
      const recSingle = createGeometryRecorder();
      dir.drawOverlay(recSingle.ctx, 1280, 720);
      expect(recSingle.texts.some((t) => t.text === '五行转相 · 土→火（改惧水）')).toBe(true);
      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });

  it('HOURLY_BRIEF §3.2: liveAdapter combined whisper reports 连破二/三阶 with summed shield/spd deltas and chained 火→水→木（改惧金）', () => {
    const base = makeFloor3BossBattleState({ bossHp: 80 });
    const doublePhaseEvents: SimEvent[] = [
      {
        type: 'boss_phase_changed',
        bossUid: 'foe_boss_abyss',
        archetypeId: 'f5_abyss_fume',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 92,
        spdDelta: 2,
      } satisfies BossSimEvent,
      {
        type: 'boss_element_shifted',
        bossUid: 'foe_boss_abyss',
        fromElement: 'fire',
        toElement: 'water',
        phase: 2,
      } satisfies BossSimEvent,
      {
        type: 'boss_summoned',
        bossUid: 'foe_boss_abyss',
        summonedUid: 'add_moss',
        speciesId: 'corrode_moss',
        row: 'back',
        scaleBp: 7200,
      } satisfies BossSimEvent,
      {
        type: 'boss_phase_changed',
        bossUid: 'foe_boss_abyss',
        archetypeId: 'f5_abyss_fume',
        fromPhase: 2,
        toPhase: 3,
        shieldGained: 44,
        spdDelta: 2,
      } satisfies BossSimEvent,
      {
        type: 'boss_element_shifted',
        bossUid: 'foe_boss_abyss',
        fromElement: 'water',
        toElement: 'wood',
        phase: 3,
      } satisfies BossSimEvent,
    ];
    const vm = projectRunStateToViewModel(
      { ...base, lastEvents: doublePhaseEvents },
      { content: CONTENT_PACK },
    );
    const line = vm.latestEventLine ?? '';
    expect(line).toContain('连破二/三阶');
    expect(line).toContain('终夜归瘴');
    expect(line).toContain('护盾 +136');
    expect(line).toContain('速度 +4');
    expect(line).toContain('火→水→木（改惧金）');
    expect(findForbiddenTerm(line)).toBeNull();

    // Also verify end-to-end ExploreScene.triggerFeedbackForStep + 260ms stagger coalesces inside BossStageDirector
    const scene = new ExploreScene() as unknown as SceneOutroAccess & {
      update(t: number, dt: number): void;
    };
    try {
      const doublePhaseState: RunState = { ...base, lastEvents: doublePhaseEvents };
      scene.triggerFeedbackForStep(doublePhaseState, vm, null, true);
      // Advance across the 260ms stagger in <=50ms chunks (matching ExploreScene update clamping)
      for (let i = 1; i <= 7; i += 1) {
        scene.update(1000 + i * 50, 50);
      }
      const rec = createGeometryRecorder();
      scene.bossStageDirector.drawOverlay(rec.ctx, 1280, 720);
      const drawn = rec.texts.map((t) => t.text);
      expect(drawn.some((t) => t.includes('连破二/三阶') && t.includes('终夜归瘴'))).toBe(true);
      expect(drawn).toContain('护盾 +136 · 速度 +4 · 净异留虚弱');
      expect(drawn).toContain('五行转相 · 火→水→木（改惧金）');
    } finally {
      scene.dispose();
    }
  });
});

describe('R13 #6 [P2]: src/sim/boss/mechanics.ts nullish charge/target & sparse array safety', () => {
  it('never throws TypeError on charge: undefined, target: undefined, or sparse [null] enemies/partyMembers arrays', () => {
    const baseState = makeFloor3BossBattleState({ bossHp: 65, addHp: 30, charging: false });
    const boss = baseState.battle!.enemies[0]!;
    const ally = baseState.party.members[0]!;
    const undefinedChargeState = {
      ...baseState.battle!.bossState!,
      phase: 1 as const,
      charge: undefined,
    } as unknown as BossBattleState;
    const sparseEnemies = [null as unknown as CreatureInstance, boss, undefined as unknown as CreatureInstance];
    const sparseParty = [null as unknown as CreatureInstance, ally, undefined as unknown as CreatureInstance];

    expect(() => clearBossChargeIfDefeated(undefinedChargeState, sparseEnemies)).not.toThrow();
    expect(() => isBossReleasingUltimateThisTurn(undefinedChargeState, sparseEnemies)).not.toThrow();
    expect(isBossReleasingUltimateThisTurn(undefinedChargeState, sparseEnemies)).toBe(false);
    expect(() =>
      resolveBossUltimateExecution({
        bossState: undefinedChargeState,
        enemies: sparseEnemies,
        partyMembers: sparseParty,
        activeIndex: 0,
        defenseBp: 10_000,
      }),
    ).not.toThrow();
    expect(() =>
      advanceBossTurnEnd({
        bossState: undefinedChargeState,
        enemies: sparseEnemies,
        battleTurn: 3,
      }),
    ).not.toThrow();
    expect(() =>
      applyBossPhaseTransitionIfNeeded({
        bossState: undefinedChargeState,
        enemies: sparseEnemies.map((e) => (e != null ? { ...e, hp: 60 } : e)),
        floor: 3,
        content: CONTENT_PACK,
        nextUidSeed: () => 99,
      }),
    ).not.toThrow();
    expect(() =>
      evaluateBossChargeInterrupt({
        bossState: {
          ...baseState.battle!.bossState!,
          charge: {
            ultimateId: 'fume_blight',
            element: 'fire',
            targetRow: 'back',
            basePower: 180,
            pierceShield: false,
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: ['clear_adds'],
            backlashDamageBp: 1200,
            backlashWeakness: 1,
            backlashVulnerable: 1,
          },
        },
        enemies: sparseEnemies,
        bossShieldBrokenThisAction: false,
        counterElementHitThisAction: false,
        addDefeatedThisAction: true,
      }),
    ).not.toThrow();
    expect(() =>
      advanceBossTurnEnd({
        bossState: undefinedChargeState,
        enemies: [null as unknown as CreatureInstance, { ...boss, hp: 0 }, { ...boss, uid: 'add_live', hp: 20, shield: 10 }],
        battleTurn: 4,
      }),
    ).not.toThrow();
    expect(() =>
      resolveBossUltimateExecution({
        bossState: {
          ...baseState.battle!.bossState!,
          charge: {
            ultimateId: 'abyss_deluge',
            element: 'water',
            targetRow: 'front',
            basePower: 150,
            pierceShield: false,
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: ['shield_break'],
            backlashDamageBp: 1200,
            backlashWeakness: 1,
            backlashVulnerable: 1,
          },
        },
        enemies: sparseEnemies,
        partyMembers: [null as unknown as CreatureInstance, { ...ally, hp: 90 }],
        activeIndex: 0,
        defenseBp: 10_000,
      }),
    ).not.toThrow();
    expect(() =>
      isBossPhaseLockedForPact(undefinedChargeState, undefined as unknown as CreatureInstance | null),
    ).not.toThrow();
    expect(isBossPhaseLockedForPact(undefinedChargeState, undefined as unknown as CreatureInstance | null)).toBe(false);
  });
});

describe('R13 #7 [P2]: f3_abyss.warningSummary accuracy, minWeakness cap, charge.element normalization & liveAdapter prototype-key guards', () => {
  it('updates f3_abyss.warningSummary to distinguish Phase 1 shield_break from Phase 2 counter_element/charge_lock (<= 32 chars, 0 forbidden terms)', () => {
    const summary = BOSS_PRESENTATION_CATALOG.f3_abyss.warningSummary;
    expect(summary).toBe('一阶破盾打断「渊潮覆坛」，半血唤淤蚀兽并增土克/封能打断');
    expect(summary.length).toBeLessThanOrEqual(32);
    expect(findForbiddenTerm(summary)).toBeNull();
  });

  it('caps formatInterruptInstruction minWeakness to 5', () => {
    expect(formatInterruptInstruction(['min_weakness'], 'fire', 99)).toBe('打断：施弱至≥5');
    expect(formatInterruptInstruction(['min_weakness'], 'fire', 6)).toBe('打断：施弱至≥5');
    expect(formatInterruptInstruction(['min_weakness'], 'fire', 3)).toBe('打断：施弱至≥3');
  });

  it('normalizes invalid/prototype-key charge.element in drawBossHudBar so drawElementEmblem never receives non-element strings or sets non-string canvas styles', () => {
    const protoElementView = makeLiveBossHudView({
      hp: 96,
      charge: {
        ultimateId: 'abyss_deluge',
        ultimateName: '渊潮覆坛',
        element: 'toString' as unknown as Element,
        remainingTurns: 1,
        interruptLabel: '打断：击破护盾',
        targetSummary: '全阵',
        estimatedPower: 26,
      },
    });
    const rec = createGeometryRecorder();
    expect(() => drawBossHudBar(rec.ctx, protoElementView, 0.5, true, 1280)).not.toThrow();
    assertArtCompliance(rec);

    const nullProtoView = makeLiveBossHudView({
      hp: 96,
      charge: {
        ultimateId: 'abyss_deluge',
        ultimateName: '渊潮覆坛',
        element: Object.create(null) as unknown as Element,
        remainingTurns: 1,
        interruptLabel: '打断：击破护盾',
        targetSummary: '全阵',
        estimatedPower: 26,
      },
    });
    const rec2 = createGeometryRecorder();
    expect(() => drawBossHudBar(rec2.ctx, nullProtoView, 0.5, true, 1280)).not.toThrow();
    assertArtCompliance(rec2);
  });

  it('guards BOSS_PHASE_TRANSITION_PREVIEWS and BOSS_CARRIED_CHARGE_PREVIEWS in liveAdapter against prototype keys and null-prototype archetypeId', () => {
    const base = makeFloor3BossBattleState({ bossHp: 71, charging: true });
    // Bench echo_torch has on_enter damage skill echo_spark_in that pushes boss from 71 -> <=70 (50% of 140), exercising lines 6463 & 6517!
    const onEnterBench: CreatureInstance = {
      ...base.party.members[1]!,
      uid: 'ally_on_enter_guard_test',
      speciesId: 'echo_torch',
      clan: 'echo',
      element: 'fire',
      row: 'back',
      hp: 150,
      maxHp: 150,
      atk: 30,
      def: 12,
      spd: 20,
      shield: 0,
      skillIds: ['echo_spark_in', 'echo_shatter'],
    };

    const withArch = (arch: unknown): RunState => ({
      ...base,
      party: { ...base.party, activeIndex: 0, members: [base.party.members[0]!, onEnterBench] },
      battle: {
        ...base.battle!,
        enemies: [{ ...base.battle!.enemies[0]!, hp: 71, maxHp: 140, shield: 0, def: 5 }],
        bossState: {
          ...base.battle!.bossState!,
          archetypeId: arch as BossBattleState['archetypeId'],
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
        },
      },
    });

    // 1. Null-prototype archetypeId must never throw TypeError on bracket lookup
    expect(() =>
      projectRunStateToViewModel(withArch(Object.create(null)), { content: CONTENT_PACK }),
    ).not.toThrow();

    // 2. Prototype-key archetypeId ('toString') must NOT read inherited Function.prototype properties
    const desc = Object.getOwnPropertyDescriptor(Function.prototype, 2);
    Object.defineProperty(Function.prototype, 2, {
      configurable: true,
      writable: true,
      value: {
        shieldGain: 99999,
        shiftElementTo: 'metal',
        element: 'metal',
        targetRow: 'all',
        basePower: 9999,
        pierceShield: true,
        interruptKinds: ['shield_break'],
        backlashDamageBp: 1000,
        backlashWeakness: 0,
        backlashVulnerable: 0,
      },
    });
    try {
      const vmProto = projectRunStateToViewModel(withArch('toString'), { content: CONTENT_PACK });
      const vmUnknown = projectRunStateToViewModel(withArch('unknown_custom_boss'), { content: CONTENT_PACK });
      const protoDmg = vmProto.party[1]?.switchForecast?.estimatedIncomingDamage;
      const unknownDmg = vmUnknown.party[1]?.switchForecast?.estimatedIncomingDamage;
      expect(protoDmg).toBeDefined();
      expect(protoDmg).toBeGreaterThan(0);
      expect(protoDmg).toBeLessThan(500);
      expect(protoDmg).toBe(unknownDmg);
    } finally {
      if (desc !== undefined) {
        Object.defineProperty(Function.prototype, 2, desc);
      } else {
        delete (Function.prototype as unknown as Record<number, unknown>)[2];
      }
    }

    // Architectural check: src/ui/** never imports ../sim/battle/* or ../sim/boss/*
    const liveAdapterSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/liveAdapter.ts'), 'utf8');
    expect(liveAdapterSrc).not.toMatch(/from\s+['"]\.\.\/sim\/(?:battle|boss)\//);
  });
});

describe('[R78-2][P2] & [R78-3][P2]: BossStage null/undefined guards & invisible/delayed banner clearance', () => {
  it('[R78-2]: drawBossHudBar safely no-ops on null ctx/view and does not throw when view.charge is undefined', () => {
    const validView = makeLiveBossHudView({ hp: 96, charge: null });
    expect(() =>
      drawBossHudBar(null as unknown as CanvasRenderingContext2D, validView, 0.5, false, 1280),
    ).not.toThrow();
    expect(() =>
      drawBossHudBar(undefined as unknown as CanvasRenderingContext2D, validView, 0.5, false, 1280),
    ).not.toThrow();

    const rec = createGeometryRecorder();
    expect(() =>
      drawBossHudBar(rec.ctx, null as unknown as BossStageHudView, 0.5, false, 1280),
    ).not.toThrow();
    expect(() =>
      drawBossHudBar(rec.ctx, undefined as unknown as BossStageHudView, 0.5, false, 1280),
    ).not.toThrow();

    const undefinedChargeView = {
      ...validView,
      charge: undefined,
    } as unknown as BossStageHudView;
    const recUndefCharge = createGeometryRecorder();
    expect(() => drawBossHudBar(recUndefCharge.ctx, undefinedChargeView, 0.5, false, 1280)).not.toThrow();
    expect(recUndefCharge.texts.some((t) => t.text === '气血 96/140')).toBe(true);
    assertArtCompliance(recUndefCharge);
  });

  it('[R78-3]: invisible fading interrupt (alpha <= 0.02) does not activate interruptRect or push phase/defeat off-center, and delayed unleash (ageMs < delayMs) does not offset phase/defeat banners', () => {
    const W = 1280;
    const H = 720;

    // Baseline centered phase card Y (solo phase at ageMs=200)
    const soloPhase = new BossStageDirector();
    soloPhase.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '赤炉焚渊',
      detailTag: '护盾 +24',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      viewportWidth: W,
      viewportHeight: H,
      seed: 1,
    });
    soloPhase.update(200);
    const soloPhaseRec = createGeometryRecorder();
    soloPhase.drawOverlay(soloPhaseRec.ctx, W, H);
    const soloPhaseBox = soloPhaseRec.texts.find((t) => t.text.includes('赤炉焚渊'))!.cardBox!;

    // Baseline centered defeat card Y (solo defeat at ageMs=240)
    const soloDefeat = new BossStageDirector();
    soloDefeat.triggerBossDefeated({
      isFinalBoss: false,
      archetypeId: 'f3_abyss',
      maxPhases: 2,
      outcome: 'slain',
      bossName: '渊蚀守坛 · 渊蚀兽',
      rewardSummary: '全队回血 +24',
      viewportWidth: W,
      viewportHeight: H,
    });
    soloDefeat.update(240);
    const soloDefeatRec = createGeometryRecorder();
    soloDefeat.drawOverlay(soloDefeatRec.ctx, W, H);
    const soloDefeatBox = soloDefeatRec.texts.find((t) => t.text.includes('镇守伏诛'))!.cardBox!;

    // 1. Fading-out interrupt (ageMs=676 of 680 -> alpha <= 0.02, NOT drawn) must NOT activate interruptRect or push phase card
    const fadeIntPhase = new BossStageDirector();
    fadeIntPhase.beginStep();
    fadeIntPhase.triggerChargeInterrupt({
      ultimateName: '焚渊赤炉',
      selfDamage: 18,
      vulnerableApplied: 1,
      bossPos: { x: 800, y: 420 },
      seed: 2,
    });
    fadeIntPhase.update(476); // interrupt ageMs = 476
    fadeIntPhase.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '赤炉焚渊',
      detailTag: '护盾 +24',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      viewportWidth: W,
      viewportHeight: H,
      seed: 2,
    });
    fadeIntPhase.update(200); // interrupt ageMs = 676 (alpha <= 0.02), phase ageMs = 200
    const fadeRec = createGeometryRecorder();
    fadeIntPhase.drawOverlay(fadeRec.ctx, W, H);
    expect(fadeRec.texts.some((t) => t.text.includes('打断成功'))).toBe(false);
    const fadePhaseBox = fadeRec.texts.find((t) => t.text.includes('赤炉焚渊'))!.cardBox!;
    const fadeIntRect = (fadeIntPhase as unknown as { interruptRect: { active: boolean } }).interruptRect;
    expect(fadeIntRect.active).toBe(false);
    expect(fadePhaseBox.minY).toBeCloseTo(soloPhaseBox.minY, 1);

    // 2. Delayed unleash (delayMs=500, ageMs=200 < delayMs -> NOT visible yet) must NOT offset phase OR defeat banners
    const delUnleashPhase = new BossStageDirector();
    delUnleashPhase.beginStep();
    delUnleashPhase.triggerUltimateUnleashed({
      archetypeId: 'f5_warden_brazier',
      ultimateId: 'brazier_cataclysm',
      ultimateName: '焚渊赤炉',
      element: 'fire',
      totalDamage: 64,
      targetsHit: 3,
      delayMs: 500,
    });
    delUnleashPhase.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '赤炉焚渊',
      detailTag: '护盾 +24',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      viewportWidth: W,
      viewportHeight: H,
      seed: 3,
    });
    delUnleashPhase.update(200);
    const delPhaseRec = createGeometryRecorder();
    delUnleashPhase.drawOverlay(delPhaseRec.ctx, W, H);
    expect(delPhaseRec.texts.some((t) => t.text.includes('绝技倾泻'))).toBe(false);
    const delPhaseBox = delPhaseRec.texts.find((t) => t.text.includes('赤炉焚渊'))!.cardBox!;
    expect(delPhaseBox.minY).toBeCloseTo(soloPhaseBox.minY, 1);

    const delUnleashDefeat = new BossStageDirector();
    delUnleashDefeat.beginStep();
    delUnleashDefeat.triggerUltimateUnleashed({
      archetypeId: 'f3_abyss',
      ultimateId: 'abyss_deluge',
      ultimateName: '渊潮覆坛',
      element: 'water',
      totalDamage: 48,
      targetsHit: 2,
      delayMs: 500,
    });
    delUnleashDefeat.triggerBossDefeated({
      isFinalBoss: false,
      archetypeId: 'f3_abyss',
      maxPhases: 2,
      outcome: 'slain',
      bossName: '渊蚀守坛 · 渊蚀兽',
      rewardSummary: '全队回血 +24',
      viewportWidth: W,
      viewportHeight: H,
    });
    delUnleashDefeat.update(240);
    const delDefeatRec = createGeometryRecorder();
    delUnleashDefeat.drawOverlay(delDefeatRec.ctx, W, H);
    expect(delDefeatRec.texts.some((t) => t.text.includes('绝技倾泻'))).toBe(false);
    const delDefeatBox = delDefeatRec.texts.find((t) => t.text.includes('镇守伏诛'))!.cardBox!;
    expect(delDefeatBox.minY).toBeCloseTo(soloDefeatBox.minY, 1);
  });
});

describe('R13b Strict Audit Fixes (#1 Pacted Boss HUD, #2 Interrupt+ElemShift+Summon Clearance, #4 NaN & Registry Guards)', () => {
  it('R13b #1 [P1 · Class 2/3]: projectBossStageView labels boss as 已结契 / resolvedOutcome:pacted when bossState.bossPacted===true while adds remain alive', () => {
    const base = makeFloor3BossBattleState({ bossHp: 0, charging: false });
    const pactedMidBattle: RunState = {
      ...base,
      battle: {
        ...base.battle!,
        bossState: {
          ...base.battle!.bossState!,
          phase: 2,
          bossPacted: true,
        },
      },
    };
    const vm = projectRunStateToViewModel(pactedMidBattle, { content: CONTENT_PACK });
    expect(vm.battle?.bossStage).toBeDefined();
    expect(vm.battle!.bossStage!.hp).toBe(0);
    expect(vm.battle!.bossStage!.intentSummary).toBe('已结契');
    expect(vm.battle!.bossStage!.resolvedOutcome).toBe('pacted');
    expect(vm.battle!.bossStage!.charge).toBeNull();
    expect(vm.battle!.bossStage!.isSelectedTarget).toBe(false);
    expect(vm.battle!.bossStage!.statuses ?? []).toHaveLength(0);
  });

  it('R13b #2 [P1 · Class 3]: simultaneous interrupt + phase + elemShift + summon badges have 0px overlap at BOTH 1280x720 and 1024x640', () => {
    for (const [W, H] of [
      [1280, 720],
      [1024, 640],
    ] as const) {
      const dir = new BossStageDirector();
      dir.beginStep();
      dir.triggerChargeInterrupt({
        ultimateName: '冥渊覆潮',
        selfDamage: 24,
        vulnerableApplied: 0,
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      dir.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '水瘴涌渊',
        detailTag: '护盾 +40 · 速度 +2',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        viewportWidth: W,
        viewportHeight: H,
      });
      dir.triggerPhaseChange({
        fromPhase: 2,
        toPhase: 3,
        phaseTitle: '终夜归瘴',
        detailTag: '护盾 +24 · 速度 +2',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        viewportWidth: W,
        viewportHeight: H,
      });
      dir.triggerElementShift({
        fromElement: 'fire',
        toElement: 'water',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      dir.triggerElementShift({
        fromElement: 'water',
        toElement: 'wood',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      dir.triggerSummonArrival({
        speciesName: '苔蚀兽',
        slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      });
      dir.update(220);

      const rec = createGeometryRecorder();
      dir.drawOverlay(rec.ctx, W, H);
      assertArtCompliance(rec);

      const intBox = rec.texts.find((t) => t.text.includes('打断成功'))?.cardBox;
      const phaseBox = rec.texts.find((t) => t.text.includes('连破二/三阶'))?.cardBox;
      const shiftBox = rec.texts.find((t) => t.text.includes('五行转相'))?.cardBox;
      const sumBox = rec.texts.find((t) => t.text.includes('增援入阵'))?.cardBox;
      expect(intBox, `interrupt box at ${W}x${H}`).toBeDefined();
      expect(phaseBox, `phase box at ${W}x${H}`).toBeDefined();
      expect(shiftBox, `elemShift box at ${W}x${H}`).toBeDefined();
      expect(sumBox, `summon box at ${W}x${H}`).toBeDefined();

      expect(intBox!.minY, `interrupt >= 192 at ${W}x${H}`).toBeGreaterThanOrEqual(192);
      expect(phaseBox!.minY, `phase >= 192 at ${W}x${H}`).toBeGreaterThanOrEqual(192);
      expect(shiftBox!.minY, `elemShift >= 192 at ${W}x${H}`).toBeGreaterThanOrEqual(192);
      expect(sumBox!.minY, `summon >= 192 at ${W}x${H}`).toBeGreaterThanOrEqual(192);

      type Box2D = { readonly minX: number; readonly maxX: number; readonly minY: number; readonly maxY: number };
      const overlaps = (a: Box2D, b: Box2D): boolean =>
        a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
      expect(overlaps(shiftBox!, sumBox!), `elemShift & summon must have 0px overlap at ${W}x${H}`).toBe(false);
      expect(overlaps(phaseBox!, sumBox!), `phase & summon must have 0px overlap at ${W}x${H}`).toBe(false);
      expect(overlaps(intBox!, sumBox!), `interrupt & summon must have 0px overlap at ${W}x${H}`).toBe(false);
      expect(overlaps(intBox!, shiftBox!), `interrupt & elemShift must have 0px overlap at ${W}x${H}`).toBe(false);

      // Also verify interrupt + elemShift + summon when phase is absent (e.g. phase faded or pure shift+summon):
      const dirNoPhase = new BossStageDirector();
      dirNoPhase.beginStep();
      dirNoPhase.triggerChargeInterrupt({
        ultimateName: '冥渊覆潮',
        selfDamage: 24,
        vulnerableApplied: 0,
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      dirNoPhase.triggerElementShift({
        fromElement: 'fire',
        toElement: 'water',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      dirNoPhase.triggerElementShift({
        fromElement: 'water',
        toElement: 'wood',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
      });
      dirNoPhase.triggerSummonArrival({
        speciesName: '苔蚀兽',
        slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      });
      dirNoPhase.update(220);
      const rec2 = createGeometryRecorder();
      dirNoPhase.drawOverlay(rec2.ctx, W, H);
      const shiftBox2 = rec2.texts.find((t) => t.text.includes('五行转相'))?.cardBox;
      const sumBox2 = rec2.texts.find((t) => t.text.includes('增援入阵'))?.cardBox;
      expect(shiftBox2, `elemShift box (no phase) at ${W}x${H}`).toBeDefined();
      expect(sumBox2, `summon box (no phase) at ${W}x${H}`).toBeDefined();
      expect(
        overlaps(shiftBox2!, sumBox2!),
        `elemShift & summon (no phase) must have 0px overlap at ${W}x${H}`,
      ).toBe(false);
    }
  });

  it('R13b #4 [P2 · Class 4]: mechanics.ts blocks NaN HP/shield/stat leakage and resolveBossArchetype guards non-string inputs', () => {
    // Registry non-string safety
    expect(() =>
      resolveBossArchetype(3, null as unknown as string, undefined as unknown as string),
    ).not.toThrow();
    expect(resolveBossArchetype(3, null as unknown as string, 'corrode_abyss')).toBeUndefined();
    expect(() =>
      createInitialBossBattleState(3, null as unknown as string, {
        ...makeFloor3BossBattleState().battle!.enemies[0]!,
        speciesId: undefined as unknown as string,
      }),
    ).not.toThrow();

    const base = makeFloor3BossBattleState({ bossHp: 140, charging: true });
    const boss = base.battle!.enemies[0]!;
    const bossState: BossBattleState = { ...base.battle!.bossState!, phase: 1 };
    const nanHpBoss: CreatureInstance = { ...boss, hp: Number.NaN };
    const nanStatBoss: CreatureInstance = {
      ...boss,
      hp: 60,
      shield: Number.NaN,
      spd: Number.NaN,
      def: Number.NaN,
    };

    // 1. NaN hp boss MUST NOT trigger phantom phase transition, interrupt selfDamage:NaN, hpFloor:NaN, or ultimate
    const phRes = applyBossPhaseTransitionIfNeeded({
      bossState,
      enemies: [nanHpBoss],
      floor: 3,
      nextUidSeed: () => 1,
      content: CONTENT_PACK,
    });
    expect(phRes.transitioned).toBe(false);
    expect(getBossHpFloor(bossState, [nanHpBoss])).toBeUndefined();
    const intRes = evaluateBossChargeInterrupt({
      bossState,
      enemies: [nanHpBoss],
      bossShieldBrokenThisAction: true,
      counterElementHitThisAction: true,
    });
    expect(intRes.interrupted).toBe(false);
    expect(Number.isFinite(intRes.selfDamage)).toBe(true);

    // 2. Living boss with NaN shield/spd/def transitioning phases MUST NOT emit NaN stats or event deltas
    const phStatRes = applyBossPhaseTransitionIfNeeded({
      bossState,
      enemies: [nanStatBoss],
      floor: 3,
      nextUidSeed: () => 1,
      content: CONTENT_PACK,
    });
    expect(phStatRes.transitioned).toBe(true);
    const updatedBoss = phStatRes.enemies[0]!;
    expect(Number.isFinite(updatedBoss.shield)).toBe(true);
    expect(Number.isFinite(updatedBoss.spd)).toBe(true);
    expect(Number.isFinite(updatedBoss.def)).toBe(true);
    const phEv = phStatRes.events.find((e) => e.type === 'boss_phase_changed');
    expect(phEv && phEv.type === 'boss_phase_changed' && Number.isFinite(phEv.shieldGained)).toBe(true);
    expect(phEv && phEv.type === 'boss_phase_changed' && Number.isFinite(phEv.spdDelta)).toBe(true);

    // 3. Ultimate vs NaN-shield party member MUST NOT corrupt hp or damageTaken to NaN
    const nanShieldAlly: CreatureInstance = {
      ...base.party.members[0]!,
      hp: 80,
      maxHp: 100,
      shield: Number.NaN,
    };
    const ultRes = resolveBossUltimateExecution({
      bossState: {
        ...bossState,
        charge: { ...bossState.charge!, remainingTurns: 1 },
      },
      enemies: [boss],
      partyMembers: [nanShieldAlly],
      activeIndex: 0,
      defenseBp: 10000,
    });
    expect(Number.isFinite(ultRes.damageTaken)).toBe(true);
    expect(Number.isFinite(ultRes.partyMembers[0]!.hp)).toBe(true);
    expect(Number.isFinite(ultRes.partyMembers[0]!.shield)).toBe(true);

    // 4. advanceBossTurnEnd with NaN shield MUST NOT produce NaN shield on charge start
    const turnEndRes = advanceBossTurnEnd({
      bossState: { ...bossState, charge: null, turnsSinceCharge: 5 },
      enemies: [{ ...boss, shield: Number.NaN }],
      battleTurn: 4,
    });
    expect(Number.isFinite(turnEndRes.enemies[0]!.shield)).toBe(true);
  });
});
