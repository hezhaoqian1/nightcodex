import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = { exists: () => false, remove: () => {}, createCanvas: () => null };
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
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import {
  ExploreScene,
  projectFallbackBattleRewardOffer,
} from '../src/scenes/ExploreScene';
import {
  dischargePendingEcho,
  executeStructuredSkillEffects,
} from '../src/sim/battle/effects';
import { BOSS_ARCHETYPE_REGISTRY } from '../src/sim/boss/registry';
import {
  STATUS_EMBER,
  STATUS_PENDING_ECHO,
  addStatusStacks,
  getStatusStacks,
} from '../src/sim/battle/statuses';
import {
  createRun,
  step,
  type AltarNode,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type Input,
  type Point,
  type RelicInstance,
  type RunState,
  type SanctuaryNode,
  type SimEvent,
  type TrapNode,
  type VaultNode,
} from '../src/sim/index';
import type { BattleView, RelicToastView, UiViewModel } from '../src/ui/viewModel';

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  public removeItem(key: string): void {
    this.map.delete(key);
  }
}

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function makeRelic(id: string): RelicInstance {
  return {
    id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
}

function makeUnit(overrides: Partial<CreatureInstance> = {}): CreatureInstance {
  return {
    uid: 'u_test_0',
    speciesId: 'echo_eave',
    clan: 'echo',
    element: 'metal',
    level: 1,
    hp: 60,
    maxHp: 100,
    atk: 24,
    def: 12,
    spd: 14,
    shield: 0,
    charge: 1,
    maxCharge: 4,
    hostility: 40,
    weakness: 0,
    row: 'front',
    statuses: [],
    affixes: [],
    skillIds: ['echo_bell'],
    ...overrides,
  };
}

function enterFloor3Boss(
  seed: number,
  leadSpeciesId: 'corrode_abyss' | 'ember_kiln' | 'corrode_fume',
  partySpeciesIds: readonly string[],
  prepareBeforeEnter?: (state: RunState) => RunState,
): RunState {
  let state = createRun(seed, {
    starterParty: partySpeciesIds.map((speciesId) => ({ speciesId })),
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  for (let floor = 1; floor < 3; floor += 1) {
    const encounters = state.dungeon.encounters.map((e) =>
      e.tier === 'boss' ? { ...e, resolved: true } : e,
    );
    state = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: state.dungeon.stairsPos,
          stairsUnlocked: true,
          encounters,
        },
      },
      { type: 'interact' },
      CONTENT_PACK,
    );
  }
  if (prepareBeforeEnter !== undefined) {
    state = prepareBeforeEnter(state);
  }
  const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (rawBoss === undefined) {
    throw new Error(`No Floor 3 boss encounter for seed=${seed}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId: leadSpeciesId };
  const encounters = state.dungeon.encounters.map((e) =>
    e.id === bossNode.id ? bossNode : { ...e, resolved: true },
  );
  const shrines = state.dungeon.shrines.map((s) => ({ ...s, claimed: true }));
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = bossNode.pos.x - d.dx;
    const py = bossNode.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height || tiles[py * width + px] === 'wall') {
      continue;
    }
    const entered = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          encounters,
          shrines,
        },
      },
      { type: 'move', dir: d.dir },
      CONTENT_PACK,
    );
    if (entered.phase === 'battle' && entered.battle !== null) {
      return entered;
    }
  }
  throw new Error(`Could not enter Floor 3 boss ${leadSpeciesId} on seed=${seed}`);
}

interface ExploreSceneTestAccess {
  runState: RunState | null;
  currentVm: UiViewModel;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  playerGlideTo: Point | null;
  relicToast: RelicToastView | null;
  shrineBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
  altarBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
  trapBurst: { x: number; y: number; kind: string; elapsedSec: number; durationSec: number } | null;
  tideSurgeBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
  audio: {
    playCue: (cue: string, opts?: Record<string, unknown>) => void;
    playSecretRevealSfx: () => void;
    isMuted: () => boolean;
  };
  hasPendingRewardOffer: () => boolean;
  selectBattleTarget: (targetIndex: number) => void;
  updatePresentationState: (
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: BattleView | null,
    glideCarryoverSec?: number,
  ) => void;
  triggerFeedbackForStep: (
    state: RunState,
    vm: UiViewModel,
    prevBattleView: BattleView | null,
    isDeferredBattleStartFlush?: boolean,
  ) => void;
  renderExploreStage: (
    ctx: CanvasRenderingContext2D,
    vm: UiViewModel,
    width: number,
    height: number,
  ) => void;
  drawTrapLandmark: (
    ctx: CanvasRenderingContext2D,
    dungeon: DungeonFloor,
    metrics: { tileSize: number; originX: number; originY: number },
    animTime: number,
  ) => void;
  dispose: () => void;
}

function createMockCanvasCtx(): { ctx: CanvasRenderingContext2D; saveDepth: () => number } {
  let depth = 0;
  const ctx = {
    save() {
      depth += 1;
    },
    restore() {
      depth -= 1;
    },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    ellipse() {},
    rect() {},
    roundRect() {},
    fill() {},
    stroke() {},
    fillRect() {},
    strokeRect() {},
    clearRect() {},
    translate() {},
    scale() {},
    rotate() {},
    clip() {},
    setLineDash() {},
    drawImage() {},
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
    measureText(text: string) {
      return { width: text.length * 8 };
    },
    fillText() {},
    strokeText() {},
    globalAlpha: 1,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
  } as unknown as CanvasRenderingContext2D;
  return { ctx, saveDepth: () => depth };
}

function makeHeadlessScene(): ExploreSceneTestAccess {
  return new ExploreScene() as unknown as ExploreSceneTestAccess;
}

describe('R46 Red-Team Audit Fixes (R46-1, R46-3, R46-4, R46-5) & R45 Tamper Tightening', () => {
  describe('R46-5 [P1]: Sparse-null ([null]) & non-finite HP safety in src/sim/battle/effects.ts', () => {
    it('survives sparse [null] and NaN-HP slots across shield, heal, apply_status, detonate_status, gain_charge, calm_hostility, damage, strip_shield, and dischargePendingEcho', () => {
      const caster = addStatusStacks(
        makeUnit({ uid: 'p0', hp: 50, maxHp: 100, shield: 0, charge: 1, maxCharge: 4 }),
        STATUS_EMBER,
        2,
      ).updatedUnit;
      const allyValid = makeUnit({ uid: 'p2', hp: 40, maxHp: 100, shield: 0, charge: 0, maxCharge: 4 });
      const allyNaN = makeUnit({ uid: 'p3', hp: Number.NaN, maxHp: 100, shield: 0, charge: 0, maxCharge: 4 });
      const sparseAllies = [
        caster,
        null as unknown as CreatureInstance,
        allyValid,
        allyNaN,
      ];

      const enemyValid = addStatusStacks(
        makeUnit({ uid: 'e1', hp: 80, maxHp: 100, shield: 12, hostility: 50, row: 'front' }),
        STATUS_EMBER,
        2,
      ).updatedUnit;
      const enemyNaN = makeUnit({ uid: 'e2', hp: Number.NaN, maxHp: 100, shield: 10, hostility: 50, row: 'back' });
      const sparseEnemies = [
        null as unknown as CreatureInstance,
        enemyValid,
        enemyNaN,
      ];

      const baseParams = {
        casterSide: 'player' as const,
        casterIndex: 0,
        skillId: 'test_skill',
        skillElement: 'fire' as const,
        partyMembers: sparseAllies,
        activeIndex: 0,
        enemies: sparseEnemies,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
      };

      // 1. shield (ally_all)
      const shieldEvents: SimEvent[] = [];
      let shieldRes!: ReturnType<typeof executeStructuredSkillEffects>;
      expect(() => {
        shieldRes = executeStructuredSkillEffects({
          ...baseParams,
          skillTarget: 'ally_all',
          targetIndices: [0, 1],
          effects: [{ kind: 'shield', power: 15 }],
          events: shieldEvents,
        });
      }).not.toThrow();
      expect(shieldRes.partyMembers[0]?.shield).toBe(15);
      expect(shieldRes.partyMembers[2]?.shield).toBe(15);
      expect(shieldRes.partyMembers[3]?.shield).toBe(0);

      // 2. heal (ally_all)
      const healEvents: SimEvent[] = [];
      let healRes!: ReturnType<typeof executeStructuredSkillEffects>;
      expect(() => {
        healRes = executeStructuredSkillEffects({
          ...baseParams,
          skillTarget: 'ally_all',
          targetIndices: [0, 1],
          effects: [{ kind: 'heal', power: 20 }],
          events: healEvents,
        });
      }).not.toThrow();
      expect(healRes.partyMembers[0]?.hp).toBe(70);
      expect(healRes.partyMembers[2]?.hp).toBe(60);

      // 3. apply_status (ally_all, enemy_all, enemy_single targeting [0, 1])
      const statusEvents: SimEvent[] = [];
      let statusRes!: ReturnType<typeof executeStructuredSkillEffects>;
      expect(() => {
        statusRes = executeStructuredSkillEffects({
          ...baseParams,
          skillTarget: 'enemy_active',
          targetIndices: [0, 1, 2],
          effects: [
            { kind: 'apply_status', target: 'ally_all', statusId: STATUS_EMBER, stacks: 1 },
            { kind: 'apply_status', target: 'enemy_all', statusId: 'weakness', stacks: 1 },
            { kind: 'apply_status', target: 'target', statusId: 'corrode', stacks: 2 },
          ],
          events: statusEvents,
        });
      }).not.toThrow();
      expect(getStatusStacks(statusRes.enemies[1]!, 'weakness')).toBeGreaterThanOrEqual(1);
      expect(getStatusStacks(statusRes.enemies[1]!, 'corrode')).toBeGreaterThanOrEqual(2);

      // 4. detonate_status (from: 'self' and from: 'target' with null at targetIndices[0])
      const detEvents: SimEvent[] = [];
      let detRes!: ReturnType<typeof executeStructuredSkillEffects>;
      expect(() => {
        detRes = executeStructuredSkillEffects({
          ...baseParams,
          skillTarget: 'enemy_all',
          targetIndices: [0, 1, 2],
          effects: [
            { kind: 'detonate_status', from: 'self', statusId: STATUS_EMBER, powerPerStack: 6, consumeAll: true, bonusEffect: 'damage' },
            { kind: 'detonate_status', from: 'target', statusId: STATUS_EMBER, powerPerStack: 6, consumeAll: true, bonusEffect: 'weakness' },
          ],
          events: detEvents,
        });
      }).not.toThrow();
      expect(detRes.damageDealt + detRes.enemies[1]!.shield).toBeGreaterThanOrEqual(0);
      expect(detRes.consumedByDetonate.length).toBe(2);

      // 5. gain_charge (ally_all)
      const chargeEvents: SimEvent[] = [];
      let chargeRes!: ReturnType<typeof executeStructuredSkillEffects>;
      expect(() => {
        chargeRes = executeStructuredSkillEffects({
          ...baseParams,
          skillTarget: 'ally_all',
          targetIndices: [0, 1],
          effects: [{ kind: 'gain_charge', amount: 2 }],
          events: chargeEvents,
        });
      }).not.toThrow();
      expect(chargeRes.partyMembers[0]?.charge).toBe(3);
      expect(chargeRes.partyMembers[2]?.charge).toBe(2);
      expect(chargeRes.partyMembers[3]?.charge).toBe(0);

      // 6. calm_hostility (ally_all -> scans opponents, and enemy_single -> targetIndices [0, 1])
      const calmEvents: SimEvent[] = [];
      let calmRes!: ReturnType<typeof executeStructuredSkillEffects>;
      expect(() => {
        calmRes = executeStructuredSkillEffects({
          ...baseParams,
          skillTarget: 'ally_all',
          targetIndices: [0, 1, 2],
          effects: [{ kind: 'calm_hostility', delta: -15 }],
          events: calmEvents,
        });
      }).not.toThrow();
      expect(calmRes.enemies[1]?.hostility).toBe(35);
      expect(calmRes.enemies[2]?.hostility).toBe(50);

      let calmTargetRes!: ReturnType<typeof executeStructuredSkillEffects>;
      expect(() => {
        calmTargetRes = executeStructuredSkillEffects({
          ...baseParams,
          skillTarget: 'enemy_active',
          targetIndices: [0, 1, 2],
          effects: [{ kind: 'calm_hostility', delta: -10 }],
          events: [],
        });
      }).not.toThrow();
      expect(calmTargetRes.enemies[1]?.hostility).toBe(40);

      // 7. damage & strip_shield with null caster or null target slots
      expect(() => {
        executeStructuredSkillEffects({
          ...baseParams,
          casterIndex: 1, // null slot!
          skillTarget: 'enemy_active',
          targetIndices: [0, 1],
          effects: [{ kind: 'damage', power: 20 }],
          events: [],
        });
        executeStructuredSkillEffects({
          ...baseParams,
          skillTarget: 'enemy_active',
          targetIndices: [0, 1, 2],
          effects: [{ kind: 'strip_shield', power: 20 }, { kind: 'damage', power: 20, echoRatioBp: 2500 }],
          events: [],
        });
      }).not.toThrow();

      // 8. dischargePendingEcho with null source slot or sparse opponents
      const echoSource = addStatusStacks(caster, STATUS_PENDING_ECHO, 10).updatedUnit;
      expect(() => {
        dischargePendingEcho({
          sourceSide: 'player',
          sourceIndex: 1, // null slot!
          partyMembers: [echoSource, null as unknown as CreatureInstance],
          activeIndex: 0,
          enemies: sparseEnemies,
          enemyShieldBroken: false,
          damageDealt: 0,
          damageTaken: 0,
          creaturesLost: 0,
          events: [],
        });
      }).not.toThrow();
    });
  });

  describe('R46-1 [P1]: ExploreScene gates ALL reads of pendingBattleReward on battleRewardMode === true', () => {
    it('suppresses projectFallbackBattleRewardOffer, hasPendingRewardOffer, and explore glide cancellation when battleRewardMode !== true', () => {
      const baseRun = createRun(4601, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      const sampleRelicId = CONTENT_PACK.relics[0]!.id;
      const staleOffer = {
        encounterId: 'enc_f1_elite_stale',
        source: 'elite' as const,
        relicIds: [sampleRelicId],
      };

      const modeOmittedState: RunState = {
        ...baseRun,
        phase: 'explore',
        pendingBattleReward: staleOffer,
      };
      const modeFalseState: RunState = {
        ...baseRun,
        phase: 'explore',
        battleRewardMode: false,
        pendingBattleReward: staleOffer,
      };
      const modeTrueState: RunState = {
        ...baseRun,
        phase: 'explore',
        battleRewardMode: true,
        pendingBattleReward: staleOffer,
      };

      // 1. projectFallbackBattleRewardOffer
      expect(projectFallbackBattleRewardOffer(modeOmittedState)).toBeNull();
      expect(projectFallbackBattleRewardOffer(modeFalseState)).toBeNull();
      const projected = projectFallbackBattleRewardOffer(modeTrueState);
      expect(projected).not.toBeNull();
      expect(projected!.shrineId).toBe('battle_reward:enc_f1_elite_stale');

      // 2. hasPendingRewardOffer & explore glide checks in updatePresentationState
      const scene = makeHeadlessScene();
      try {
        scene.runState = modeOmittedState;
        expect(scene.hasPendingRewardOffer()).toBe(false);

        scene.runState = modeFalseState;
        expect(scene.hasPendingRewardOffer()).toBe(false);

        scene.runState = modeTrueState;
        expect(scene.hasPendingRewardOffer()).toBe(true);

        // Explore 1-tile move with stale pendingBattleReward when battleRewardMode !== true MUST still glide!
        const startPos = baseRun.dungeon.playerPos;
        const nextPos = { x: startPos.x + 1, y: startPos.y };
        const movedModeOff: RunState = {
          ...modeFalseState,
          tick: modeFalseState.tick + 1,
          dungeon: {
            ...modeFalseState.dungeon,
            playerPos: nextPos,
          },
          lastEvents: [{ type: 'moved', from: startPos, to: nextPos, dir: 'right', floor: baseRun.floor }],
        };
        scene.playerGlideTo = null;
        scene.updatePresentationState({ type: 'move', dir: 'right' }, modeFalseState, movedModeOff, null);
        expect(scene.playerGlideTo).toEqual(nextPos);

        // With battleRewardMode === true, pendingBattleReward MUST cancel explore glide!
        const movedModeOn: RunState = {
          ...modeTrueState,
          tick: modeTrueState.tick + 1,
          dungeon: {
            ...modeTrueState.dungeon,
            playerPos: nextPos,
          },
          lastEvents: [{ type: 'moved', from: startPos, to: nextPos, dir: 'right', floor: baseRun.floor }],
        };
        scene.updatePresentationState({ type: 'move', dir: 'right' }, modeTrueState, movedModeOn, null);
        expect(scene.playerGlideTo).toBeNull();
      } finally {
        scene.dispose();
      }
    });
  });

  describe('R46-3 [P1]: ExploreScene sparse-null ([null]) safety across battle target, altar_resolved, explore->battle transition, renderExploreStage, and drawTrapLandmark', () => {
    it('survives sparse [null] entries across selectBattleTarget, altar_resolved, explore->battle transition, renderExploreStage, and drawTrapLandmark', () => {
      const baseRun = createRun(4603, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        altarMode: true,
        trapMode: true,
        vaultMode: true,
        sanctuaryMode: true,
      });
      const validEnemy = makeUnit({ uid: 'e_valid', speciesId: 'corrode_moss', hp: 50, maxHp: 50 });
      const validAltar: AltarNode = {
        id: 'altar_valid',
        pos: baseRun.dungeon.playerPos,
        kind: 'vitality_pact',
        used: false,
        hpCostPct: 20,
      };
      const validTrap: TrapNode = {
        id: 'trap_valid',
        pos: baseRun.dungeon.playerPos,
        kind: 'spike_plate',
        triggered: false,
        disarmed: false,
        visible: true,
      };
      const validEnc = baseRun.dungeon.encounters[0]!;

      const scene = makeHeadlessScene();
      try {
        // 1. selectBattleTarget with [null, validEnemy]
        scene.selectedTargetIndex = 1;
        scene.hasManualTargetSelection = false;
        scene.runState = {
          ...baseRun,
          phase: 'battle',
          battle: {
            encounterId: 'enc_sparse',
            turn: 1,
            isBoss: false,
            awaitingAction: 'player',
            enemies: [null as unknown as CreatureInstance, validEnemy],
            enemyIntents: [],
            enemyEnrageStacks: 0,
            enemyShieldBroken: false,
            enemyAdvantageHits: 0,
            skillCooldowns: {},
            pactAttempts: 0,
            maxPactAttempts: 3,
            pactTargetUid: 'e_valid',
            pactFactors: {
              weakness: 0,
              sameClanCount: 0,
              hostility: 0,
              chanceBp: 2000,
              breakdown: { baseBp: 2000, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
              bondCondition: null,
              conditionMet: true,
            },
          },
        };
        expect(() => scene.selectBattleTarget(0)).not.toThrow();
        expect(scene.selectedTargetIndex).toBe(1);

        // 2. triggerFeedbackForStep case 'altar_resolved' with sparse [null, validAltar]
        const sparseAltarState: RunState = {
          ...baseRun,
          phase: 'explore',
          altarMode: true,
          dungeon: {
            ...baseRun.dungeon,
            altars: [null as unknown as AltarNode, validAltar],
          },
          lastEvents: [
            {
              type: 'altar_resolved',
              altarId: 'altar_valid',
              kind: 'vitality_pact',
              choice: 'offer',
              hpSacrificed: 8,
              effect: 'vitality_boost',
            },
          ],
        };
        scene.altarBurst = null;
        expect(() => scene.triggerFeedbackForStep(sparseAltarState, scene.currentVm, null)).not.toThrow();
        expect(scene.altarBurst).not.toBeNull();

        // 3. updatePresentationState explore -> battle with sparse [null, validEnc] and non-array encounters
        const sparsePrevExplore: RunState = {
          ...baseRun,
          phase: 'explore',
          dungeon: {
            ...baseRun.dungeon,
            encounters: [null as unknown as EncounterNode, validEnc],
          },
        };
        const nextBattleState: RunState = {
          ...scene.runState,
          phase: 'battle',
          lastEvents: [],
        };
        expect(() =>
          scene.updatePresentationState({ type: 'move', dir: 'right' }, sparsePrevExplore, nextBattleState, null),
        ).not.toThrow();

        const nonArrayPrevExplore: RunState = {
          ...baseRun,
          phase: 'explore',
          dungeon: {
            ...baseRun.dungeon,
            encounters: null as unknown as readonly EncounterNode[],
          },
        };
        expect(() =>
          scene.updatePresentationState({ type: 'move', dir: 'right' }, nonArrayPrevExplore, nextBattleState, null),
        ).not.toThrow();

        // 4. renderExploreStage & drawTrapLandmark with sparse [null] landmarks
        const sparseDungeon: DungeonFloor = {
          ...baseRun.dungeon,
          traps: [null as unknown as TrapNode, validTrap],
          vaults: [null as unknown as VaultNode],
          sanctuaries: [null as unknown as SanctuaryNode],
          altars: [null as unknown as AltarNode, validAltar],
          encounters: [null as unknown as EncounterNode, { ...validEnc, resolved: true }],
        };
        scene.runState = {
          ...baseRun,
          phase: 'explore',
          dungeon: sparseDungeon,
        };
        const { ctx, saveDepth } = createMockCanvasCtx();
        expect(() =>
          scene.drawTrapLandmark(ctx, sparseDungeon, { tileSize: 32, originX: 0, originY: 0 }, 0),
        ).not.toThrow();
        expect(saveDepth()).toBe(0);

        expect(() =>
          scene.renderExploreStage(ctx, { ...scene.currentVm, phase: 'explore', battle: null }, 1280, 720),
        ).not.toThrow();
        expect(saveDepth()).toBe(0);
      } finally {
        scene.dispose();
      }
    });
  });

  describe('R46-4 [P2]: ExploreScene removes duplicate ungated secret_room_claimed toast clause and gates mode SFX/VFX/relicToast', () => {
    it('suppresses relicToast, shrineBurst, SFX, and explore bursts when corresponding opt-in mode flags are not true', () => {
      const baseRun = createRun(4604, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      const firstRelic = CONTENT_PACK.relics[0]!;
      const pPos = baseRun.dungeon.playerPos;
      const prevNoRelic: RunState = { ...baseRun, phase: 'explore', relics: [] };
      const withRelic: readonly RelicInstance[] = [makeRelic(firstRelic.id)];

      const scene = makeHeadlessScene();
      try {
        const cueSpy = vi.spyOn(scene.audio, 'playCue');
        const exploreVm: UiViewModel = { ...scene.currentVm, phase: 'explore', battle: null };

        // 1. relicToast MUST NOT trigger when mode flags are off (including duplicate secret_room_claimed bypass!)
        const disabledToastCases: ReadonlyArray<{ label: string; event: SimEvent }> = [
          {
            label: 'secret_room_claimed without secretRoomMode',
            event: {
              type: 'secret_room_claimed',
              secretRoomId: 'sec_off',
              kind: 'relic_cache',
              pos: pPos,
              relicId: firstRelic.id,
            },
          },
          {
            label: 'vault_resolved without vaultMode',
            event: {
              type: 'vault_resolved',
              vaultId: 'vault_off',
              choice: 'plunder',
              relicId: firstRelic.id,
              hostilityDelta: 10,
            },
          },
          {
            label: 'altar_resolved without altarMode',
            event: {
              type: 'altar_resolved',
              altarId: 'altar_off',
              kind: 'charge_pact',
              choice: 'offer',
              hpSacrificed: 12,
              effect: 'charge_and_relic',
              relicId: firstRelic.id,
            },
          },
          {
            label: 'elite_trial_resolved without eliteTrialMode',
            event: {
              type: 'elite_trial_resolved',
              eliteTrialId: 'et_off',
              kind: 'echo_duel',
              rewardKind: 'rare_relic',
              choice: 'accept',
              relicId: firstRelic.id,
            },
          },
        ];

        for (const tc of disabledToastCases) {
          scene.relicToast = null;
          scene.shrineBurst = null;
          const nextState: RunState = {
            ...baseRun,
            phase: 'explore',
            relics: withRelic,
            lastEvents: [tc.event],
          };
          scene.updatePresentationState({ type: 'interact' }, prevNoRelic, nextState, null);
          expect(scene.relicToast, `relicToast must stay null for ${tc.label}`).toBeNull();
          expect(scene.shrineBurst, `shrineBurst must stay null for ${tc.label}`).toBeNull();
        }

        // Positive control: secret_room_claimed WITH secretRoomMode: true DOES show relicToast
        scene.relicToast = null;
        scene.updatePresentationState(
          { type: 'interact' },
          prevNoRelic,
          {
            ...baseRun,
            phase: 'explore',
            secretRoomMode: true,
            relics: withRelic,
            lastEvents: [
              {
                type: 'secret_room_claimed',
                secretRoomId: 'sec_on',
                kind: 'relic_cache',
                pos: pPos,
                relicId: firstRelic.id,
              },
            ],
          },
          null,
        );
        const toastAfterSecret = scene.relicToast as RelicToastView | null;
        expect(toastAfterSecret?.id).toBe(firstRelic.id);

        // 2. triggerFeedbackForStep MUST NOT play cues or spawn altarBurst/trapBurst/tideSurgeBurst when modes are off
        cueSpy.mockClear();
        scene.altarBurst = null;
        scene.trapBurst = null;
        scene.tideSurgeBurst = null;
        const disabledFeedbackState: RunState = {
          ...baseRun,
          phase: 'explore',
          lastEvents: [
            { type: 'battle_reward_claimed', encounterId: 'e1', source: 'elite', relicId: firstRelic.id },
            { type: 'battle_reward_skipped', encounterId: 'e2', source: 'boss' },
            { type: 'sanctuary_entered', sanctuaryId: 's1', pos: pPos },
            { type: 'sanctuary_resolved', sanctuaryId: 's1', choice: 'kindle', hostilityDelta: 0 },
            { type: 'vault_entered', vaultId: 'v1', pos: pPos, alertRadius: 4 },
            { type: 'vault_resolved', vaultId: 'v1', choice: 'plunder', relicId: firstRelic.id, hostilityDelta: 10 },
            { type: 'altar_entered', altarId: 'a1', kind: 'vitality_pact', pos: pPos, hpCostPct: 20 },
            { type: 'altar_resolved', altarId: 'a1', kind: 'vitality_pact', choice: 'offer', hpSacrificed: 8, effect: 'vitality_boost' },
            { type: 'elite_trial_entered', eliteTrialId: 'et1', kind: 'echo_duel', rewardKind: 'rare_relic', pos: pPos },
            { type: 'elite_trial_resolved', eliteTrialId: 'et1', kind: 'echo_duel', rewardKind: 'rare_relic', choice: 'accept', relicId: firstRelic.id },
            { type: 'trap_triggered', trapId: 't1', kind: 'spike_plate', pos: pPos, actorUid: 'a0', damage: 6, chargeGained: 0, hostilityDelta: 0 },
            { type: 'corrode_tide_surge', pos: pPos, actorUid: 'a0', damage: 4, floorTurn: 3 },
          ],
        };
        scene.triggerFeedbackForStep(disabledFeedbackState, exploreVm, null);
        expect(cueSpy).not.toHaveBeenCalled();
        expect(scene.altarBurst).toBeNull();
        expect(scene.trapBurst).toBeNull();
        expect(scene.tideSurgeBurst).toBeNull();

        // Positive control: enabling trapMode + floorThemeMode + altarMode spawns bursts & plays cues
        const enabledFeedbackState: RunState = {
          ...disabledFeedbackState,
          battleRewardMode: true,
          sanctuaryMode: true,
          vaultMode: true,
          altarMode: true,
          eliteTrialMode: true,
          trapMode: true,
          floorThemeMode: true,
        };
        scene.triggerFeedbackForStep(enabledFeedbackState, exploreVm, null);
        expect(cueSpy).toHaveBeenCalled();
        expect(scene.altarBurst).not.toBeNull();
        expect(scene.trapBurst).not.toBeNull();
        expect(scene.tideSurgeBurst).not.toBeNull();
      } finally {
        scene.dispose();
      }
    });
  });

  describe('R45 P2 Bonus (4e144900): Tighten Turn-1 Phase-2 boss save validation in src/save/storage.ts', () => {
    it('accepts legitimate Turn-1 Phase-2 f3_abyss save while rejecting tampered shield < shieldGain or wrong fromPhase', () => {
      const entered = enterFloor3Boss(4605, 'corrode_abyss', ['echo_chime', 'seal_jade', 'corrode_moss'], (st) => ({
        ...st,
        party: {
          ...st.party,
          members: st.party.members.map((m, idx) =>
            idx === 0 ? { ...m, atk: m.atk + 36 } : m,
          ),
        },
        relics: [
          ...st.relics,
          makeRelic('relic_loess_seal'),
          makeRelic('relic_wutong_se'),
          makeRelic('relic_ruin_pestle'),
          makeRelic('relic_bronze_plectrum'),
        ],
      }));

      const expectedShieldGain =
        BOSS_ARCHETYPE_REGISTRY.f3_abyss?.phaseTransitions.find((t) => t.phase === 2)?.shieldGain ??
        88;
      expect(entered.battle?.turn).toBe(1);
      expect(entered.battle?.bossState?.phase).toBe(2);
      expect(entered.battle!.enemies[0]!.shield).toBeGreaterThanOrEqual(expectedShieldGain);

      // Legitimate save still passes
      const memOk = new MemoryStorage();
      expect(saveRunState(entered, memOk).ok).toBe(true);
      expect(loadRunSave(memOk).status).toBe('ok');

      // Forged shield below turn1Phase2Tr.shieldGain MUST FAIL
      const strippedShieldState: RunState = {
        ...entered,
        battle: {
          ...entered.battle!,
          enemies: entered.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, shield: 0 } : e,
          ),
        },
      };
      expect(
        saveRunState(strippedShieldState, new MemoryStorage()).ok,
        `Turn-1 Phase-2 save with bossEnemy.shield < shieldGain (0 < ${expectedShieldGain}) must be rejected`,
      ).toBe(false);

      const partialShield = Math.max(0, expectedShieldGain - 1);
      const partialShieldState: RunState = {
        ...entered,
        battle: {
          ...entered.battle!,
          enemies: entered.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, shield: partialShield } : e,
          ),
        },
      };
      expect(
        saveRunState(partialShieldState, new MemoryStorage()).ok,
        `Turn-1 Phase-2 save with bossEnemy.shield === ${partialShield} (< ${expectedShieldGain}) must be rejected`,
      ).toBe(false);

      // Forged fromPhase !== 1 (e.g. fromPhase: 2, toPhase: 2) MUST FAIL
      const wrongFromPhaseState: RunState = {
        ...entered,
        lastEvents: entered.lastEvents.map((ev) =>
          ev.type === 'boss_phase_changed' ? { ...ev, fromPhase: 2, toPhase: 2 } : ev,
        ),
      };
      expect(
        saveRunState(wrongFromPhaseState, new MemoryStorage()).ok,
        'Turn-1 Phase-2 save with fromPhase !== 1 must be rejected',
      ).toBe(false);
    });
  });
});
