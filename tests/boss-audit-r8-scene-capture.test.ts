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
import { BossStageDirector } from '../src/render/bossStage';
import { RUN_STORAGE_KEY, loadRunSave, type StorageLike } from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, stateHash, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';
import { prepareFloor3BossCheckpoint } from '../tools/playtest/boss-capture';

interface RecordedText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
}

interface MockCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: RecordedText[];
}

function createMockCanvas(): MockCanvasRecorder {
  const texts: RecordedText[] = [];
  let fillStyle = '#0E1422';
  let strokeStyle = '#0E1422';
  let font = '12px sans-serif';
  const noop = (): void => {};
  const grad = { addColorStop: noop };
  const raw = {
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
    globalAlpha: 1,
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    save: noop,
    restore: noop,
    translate: noop,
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
    measureText: (text: string) => ({ width: text.length * 10 }),
    fillText: (text: string, x: number, y: number) => {
      texts.push({ text, x, y });
    },
  };
  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    texts,
  };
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

function makeFloor3ExploreState(): RunState {
  const base = createRun(42, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_rust' }],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  return {
    ...base,
    floor: 3,
    phase: 'explore',
    battle: null,
  };
}

function makeFloor3BattleState(baseExplore: RunState): RunState {
  const baseUnit = baseExplore.party.members[0]!;
  const boss = {
    ...baseUnit,
    uid: 'foe_boss_abyss',
    speciesId: 'corrode_abyss',
    clan: 'corrode' as const,
    element: 'water' as const,
    skillIds: ['corrode_spore', 'corrode_miasma', 'corrode_seep'],
    row: 'front' as const,
    hp: 96,
    maxHp: 140,
    shield: 25,
    weakness: 0,
    statuses: [],
  };
  return {
    ...baseExplore,
    phase: 'battle',
    battle: {
      encounterId: 'enc_f3_boss_abyss',
      turn: 4,
      awaitingAction: 'player',
      enemies: [boss],
      enemyIntents: [],
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactTargetUid: boss.uid,
      pactAttempts: 0,
      maxPactAttempts: 2,
      enemyEnrageStacks: 0,
      pactFactors: {
        weakness: 0,
        sameClanCount: 1,
        hostility: 10,
        chanceBp: 2500,
        breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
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
        charge: {
          ultimateId: 'abyss_deluge',
          element: 'water',
          targetRow: 'all',
          basePower: 260,
          pierceShield: false,
          remainingTurns: 1,
          totalTurns: 2,
          interruptKinds: ['shield_break'],
          backlashDamageBp: 1200,
          backlashWeakness: 2,
          backlashVulnerable: 2,
        },
        turnsSinceCharge: 0,
        summonCount: 1,
      },
    },
  };
}

describe('R8 Audit #4 [Class 2 · P2]: ExploreScene gameover clears lingering explore boss victory banner', () => {
  it('resets bossStageDirector and pendingBossCeremonies on explore -> gameover and draws zero 镇守伏诛 text', () => {
    const scene = new ExploreScene() as unknown as SceneAccess;
    try {
      const exploreState = makeFloor3ExploreState();
      const gameoverState: RunState = {
        ...exploreState,
        tick: exploreState.tick + 1,
        phase: 'gameover',
        battle: null,
        party: {
          ...exploreState.party,
          members: exploreState.party.members.map((m) => ({ ...m, hp: 0 })),
        },
        lastEvents: [
          {
            type: 'phase_changed',
            from: 'explore',
            to: 'gameover',
          },
        ],
      };

      // Simulate active Floor 3 boss victory banner still playing in explore (within 1250ms DEFEAT_MS)
      // plus a queued delayed boss ceremony.
      scene.bossStageDirector.triggerBossDefeated({
        isFinalBoss: false,
        archetypeId: 'f3_abyss',
        maxPhases: 2,
        outcome: 'slain',
        bossName: '渊蚀守坛 · 渊蚀兽',
        rewardSummary: '全队气血 +24 · 获赠遗物',
        viewportWidth: 1280,
        viewportHeight: 720,
      });
      let staleCeremonyRan = false;
      scene.scheduleBossCeremony(400, () => {
        staleCeremonyRan = true;
      });
      expect(scene.bossStageDirector.isActive()).toBe(true);
      expect(scene.pendingBossCeremonies.length).toBe(1);

      // Step onto lethal trap / corrode tide in explore -> gameover
      scene.updatePresentationState(
        { type: 'move', dir: 'right' },
        exploreState,
        gameoverState,
        null,
      );

      expect(scene.bossStageDirector.isActive()).toBe(false);
      expect(scene.pendingBossCeremonies.length).toBe(0);
      expect(staleCeremonyRan).toBe(false);

      // Render gameover stage via redrawStage() and confirm zero victory banner text leaks over settlement
      const rec = createMockCanvas();
      scene.stageCtx = rec.ctx;
      scene.stageTexture = { refresh: () => {} };
      scene.runState = gameoverState;
      scene.currentVm = projectRunStateToViewModel(gameoverState, { content: CONTENT_PACK });
      scene.redrawStage();

      const drawnText = rec.texts.map((t) => t.text).join(' | ');
      expect(drawnText).not.toContain('镇守伏诛');
      expect(drawnText).not.toContain('古庭解封');
    } finally {
      scene.dispose();
    }
  });

  it('positive control: battle -> gameover with boss_ultimate_unleashed still keeps and draws 绝技倾泻 banner', () => {
    const scene = new ExploreScene() as unknown as SceneAccess;
    try {
      const exploreState = makeFloor3ExploreState();
      const prevBattleState = makeFloor3BattleState(exploreState);
      const prevBattleVm = projectRunStateToViewModel(prevBattleState, { content: CONTENT_PACK });
      const ultGameoverState: RunState = {
        ...prevBattleState,
        tick: prevBattleState.tick + 1,
        phase: 'gameover',
        battle: null,
        party: {
          ...prevBattleState.party,
          members: prevBattleState.party.members.map((m) => ({ ...m, hp: 0 })),
        },
        lastEvents: [
          {
            type: 'boss_ultimate_unleashed',
            bossUid: 'foe_boss_abyss',
            ultimateId: 'abyss_deluge',
            element: 'water',
            totalDamage: 112,
            targetsHit: 2,
          },
          {
            type: 'phase_changed',
            from: 'battle',
            to: 'gameover',
          },
        ],
      };
      const ultGameoverVm = projectRunStateToViewModel(ultGameoverState, { content: CONTENT_PACK });

      scene.updatePresentationState(
        { type: 'use_skill', skillIndex: 0 },
        prevBattleState,
        ultGameoverState,
        prevBattleVm.battle,
      );
      scene.triggerFeedbackForStep(ultGameoverState, ultGameoverVm, prevBattleVm.battle);

      expect(scene.bossStageDirector.isActive()).toBe(true);

      const rec = createMockCanvas();
      scene.stageCtx = rec.ctx;
      scene.stageTexture = { refresh: () => {} };
      scene.runState = ultGameoverState;
      scene.currentVm = ultGameoverVm;
      scene.bossStageDirector.update(60);
      scene.redrawStage();

      const drawnText = rec.texts.map((t) => t.text).join(' | ');
      expect(drawnText).toContain('绝技倾泻');
    } finally {
      scene.dispose();
    }
  });

  it('negative control: battle -> gameover without boss_ultimate_unleashed still clears bossStageDirector', () => {
    const scene = new ExploreScene() as unknown as SceneAccess;
    try {
      const exploreState = makeFloor3ExploreState();
      const prevBattleState = makeFloor3BattleState(exploreState);
      const prevBattleVm = projectRunStateToViewModel(prevBattleState, { content: CONTENT_PACK });
      const normalGameoverState: RunState = {
        ...prevBattleState,
        tick: prevBattleState.tick + 1,
        phase: 'gameover',
        battle: null,
        party: {
          ...prevBattleState.party,
          members: prevBattleState.party.members.map((m) => ({ ...m, hp: 0 })),
        },
        lastEvents: [
          {
            type: 'phase_changed',
            from: 'battle',
            to: 'gameover',
          },
        ],
      };

      scene.bossStageDirector.triggerBossDefeated({
        isFinalBoss: false,
        archetypeId: 'f3_abyss',
        maxPhases: 2,
        outcome: 'slain',
        bossName: '渊蚀守坛 · 渊蚀兽',
        rewardSummary: '全队气血 +24',
        viewportWidth: 1280,
        viewportHeight: 720,
      });
      expect(scene.bossStageDirector.isActive()).toBe(true);

      scene.updatePresentationState(
        { type: 'use_skill', skillIndex: 0 },
        prevBattleState,
        normalGameoverState,
        prevBattleVm.battle,
      );
      expect(scene.bossStageDirector.isActive()).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});

describe('R8 Audit #3 [Class 4 · P1]: boss-capture Floor 5 f5_warden_brazier deterministic checkpoint', () => {
  it('prepareFloor3BossCheckpoint(null, f5_warden_brazier) returns valid Floor 5 checkpoint with all 3-phase milestones and valid runSaveJson', () => {
    const cp = prepareFloor3BossCheckpoint(null, 'f5_warden_brazier');

    expect(cp.seed).toBeGreaterThan(0);
    expect(cp.seed).toBeLessThanOrEqual(800);
    expect(cp.preBossState.floor).toBe(5);
    expect(cp.preBossState.phase).toBe('explore');
    expect(cp.preBossState.party.members.every((m) => m.hp > 0)).toBe(true);
    expect(cp.dryRunTurns).toBeGreaterThan(0);
    expect(cp.dryRunInterrupted).toBe(true);
    expect(cp.dryRunMilestones.sawCharge).toBe(true);
    expect(cp.dryRunMilestones.sawPhase2).toBe(true);
    expect(cp.dryRunMilestones.sawPhase3).toBe(true);
    expect(cp.dryRunMilestones.sawSummon).toBe(true);
    expect(cp.dryRunMilestones.sawElementShift).toBe(true);
    expect(cp.dryRunMilestones.sawDefeat).toBe(true);

    expect(typeof cp.runSaveJson).toBe('string');
    expect(cp.runSaveJson.length).toBeGreaterThan(0);
    const store = new Map<string, string>([[RUN_STORAGE_KEY, cp.runSaveJson]]);
    const mem: StorageLike = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
      removeItem: (k) => {
        store.delete(k);
      },
    };
    const loaded = loadRunSave(mem);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.state.floor).toBe(5);
      expect(stateHash(loaded.data.state)).toBe(stateHash(cp.preBossState));
    }
  }, 45_000);
});
