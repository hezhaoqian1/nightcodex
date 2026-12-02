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
import type { BossStageDirector } from '../src/render/bossStage';
import {
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { handleAttemptPact, isBossTargetEnemy } from '../src/sim/battle/combat';
import { resolveRowTargetIndices } from '../src/sim/battle/effects';
import {
  createRun,
  stateHash,
  step,
  type BossSimEvent,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type Input,
  type PactFactors,
  type RelicInstance,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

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

function enterFloor1Battle(seed: number, partySpeciesIds: readonly string[]): RunState {
  const state = createRun(seed, {
    starterParty: partySpeciesIds.map((speciesId) => ({ speciesId })),
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const enc = state.dungeon.encounters.find((e) => !e.resolved);
  if (enc === undefined) {
    throw new Error(`No Floor 1 encounter for seed=${seed}`);
  }
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = enc.pos.x - d.dx;
    const py = enc.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height || tiles[py * width + px] === 'wall') {
      continue;
    }
    const entered = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
        },
      },
      { type: 'move', dir: d.dir },
      CONTENT_PACK,
    );
    if (entered.phase === 'battle' && entered.battle !== null) {
      return entered;
    }
  }
  throw new Error(`Could not enter Floor 1 battle for seed=${seed}`);
}

function enterFloor3Boss(
  seed: number,
  leadSpeciesId: 'corrode_abyss' | 'ember_kiln' | 'corrode_fume',
  partySpeciesIds: readonly string[],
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

describe('R44 Red-Team Audit Fixes (AUDIT-4, AUDIT-8, AUDIT-1)', () => {
  describe('AUDIT-4 [P1]: bossState:null, sparse battle.enemies:[null], sparse state.relics:[null]', () => {
    it('does not crash when battle.bossState is null on use_skill, attempt_pact, and switch_active (normal & forced)', () => {
      const battleState = enterFloor1Battle(4401, ['echo_eave', 'corrode_moss', 'ember_candle']);
      expect(battleState.battle).not.toBeNull();

      const validEnemy = battleState.battle!.enemies[0]!;
      const pactReadyEnemy: CreatureInstance = {
        ...validEnemy,
        hp: Math.max(1, Math.floor(validEnemy.maxHp * 0.25)),
        shield: 0,
        weakness: 3,
      };
      const stateWithNullBoss: RunState = {
        ...battleState,
        battle: {
          ...battleState.battle!,
          enemies: [pactReadyEnemy],
          enemyShieldBroken: true,
          bossState: null as unknown as undefined,
        },
      };

      const afterSkill = step(stateWithNullBoss, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(afterSkill.tick).toBe(stateWithNullBoss.tick + 1);
      if (afterSkill.battle !== null) {
        expect(afterSkill.battle.bossState).toBeUndefined();
      }

      const afterPact = step(stateWithNullBoss, { type: 'attempt_pact' }, CONTENT_PACK);
      expect(afterPact.tick).toBe(stateWithNullBoss.tick + 1);
      if (afterPact.battle !== null) {
        expect(afterPact.battle.bossState).toBeUndefined();
      }

      const afterSwitch = step(
        stateWithNullBoss,
        { type: 'switch_active', memberIndex: 1 },
        CONTENT_PACK,
      );
      expect(afterSwitch.tick).toBe(stateWithNullBoss.tick + 1);
      if (afterSwitch.battle !== null) {
        expect(afterSwitch.battle.bossState).toBeUndefined();
      }

      // Forced switch branch (active creature fainted) with bossState: null
      const forcedSwitchState: RunState = {
        ...stateWithNullBoss,
        party: {
          ...stateWithNullBoss.party,
          activeIndex: 0,
          members: stateWithNullBoss.party.members.map((m, idx) =>
            idx === 0 ? { ...m, hp: 0 } : m,
          ),
        },
      };
      const afterForcedSwitch = step(
        forcedSwitchState,
        { type: 'switch_active', memberIndex: 1 },
        CONTENT_PACK,
      );
      expect(afterForcedSwitch.tick).toBe(forcedSwitchState.tick + 1);
      if (afterForcedSwitch.battle !== null) {
        expect(afterForcedSwitch.battle.bossState).toBeUndefined();
      }
    });

    it('guards sparse opponents:[null, validEnemy] in resolveRowTargetIndices and sparse battle.enemies in use_skill, attempt_pact, and switch_active', () => {
      const battleState = enterFloor1Battle(4402, ['echo_eave', 'corrode_moss', 'ember_candle']);
      const baseEnemy = battleState.battle!.enemies[0]!;
      const backEnemy: CreatureInstance = {
        ...baseEnemy,
        uid: 'enemy_sparse_valid',
        row: 'back',
        hp: Math.max(1, Math.floor(baseEnemy.maxHp * 0.25)),
        shield: 0,
        weakness: 3,
      };
      const sparseOpponents = [null as unknown as CreatureInstance, backEnemy];

      expect(resolveRowTargetIndices(sparseOpponents, 'enemy_all')).toEqual([1]);
      expect(resolveRowTargetIndices(sparseOpponents, 'enemy_active', 'front', 0)).toEqual([1]);
      expect(resolveRowTargetIndices(sparseOpponents, 'enemy_active', 'back')).toEqual([1]);
      expect(resolveRowTargetIndices(sparseOpponents, 'enemy_active', 'front')).toEqual([1]);
      expect(resolveRowTargetIndices(sparseOpponents, 'enemy_active')).toEqual([1]);

      const stateWithSparseEnemies: RunState = {
        ...battleState,
        battle: {
          ...battleState.battle!,
          enemies: sparseOpponents,
          enemyShieldBroken: true,
        },
      };

      // Explicit null target index -> clean action_ignored (target_fainted), no crash
      const skillNullTarget = step(
        stateWithSparseEnemies,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(skillNullTarget.lastEvents[0]).toEqual({
        type: 'action_ignored',
        inputType: 'use_skill',
        reason: 'target_fainted',
      });

      // Implicit target & explicit valid index -> resolves cleanly and compacts enemies
      const skillAutoTarget = step(
        stateWithSparseEnemies,
        { type: 'use_skill', skillIndex: 0 },
        CONTENT_PACK,
      );
      expect(skillAutoTarget.tick).toBe(stateWithSparseEnemies.tick + 1);
      if (skillAutoTarget.battle !== null) {
        expect(skillAutoTarget.battle.enemies.every((e) => e != null)).toBe(true);
      }

      const skillValidTarget = step(
        stateWithSparseEnemies,
        { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
        CONTENT_PACK,
      );
      expect(skillValidTarget.tick).toBe(stateWithSparseEnemies.tick + 1);

      // attempt_pact with explicit null slot -> target_fainted, no crash
      const pactNullTarget = step(
        stateWithSparseEnemies,
        { type: 'attempt_pact', targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(pactNullTarget.lastEvents[0]).toEqual({
        type: 'action_ignored',
        inputType: 'attempt_pact',
        reason: 'target_fainted',
      });

      // attempt_pact with implicit target -> targets validEnemy, no crash
      const pactAutoTarget = step(
        stateWithSparseEnemies,
        { type: 'attempt_pact' },
        CONTENT_PACK,
      );
      expect(pactAutoTarget.tick).toBe(stateWithSparseEnemies.tick + 1);

      // switch_active (normal & forced) with sparse enemies -> no crash
      const switchNormal = step(
        stateWithSparseEnemies,
        { type: 'switch_active', memberIndex: 1 },
        CONTENT_PACK,
      );
      expect(switchNormal.tick).toBe(stateWithSparseEnemies.tick + 1);

      const forcedSparseSwitch = step(
        {
          ...stateWithSparseEnemies,
          party: {
            ...stateWithSparseEnemies.party,
            activeIndex: 0,
            members: stateWithSparseEnemies.party.members.map((m, idx) =>
              idx === 0 ? { ...m, hp: 0 } : m,
            ),
          },
        },
        { type: 'switch_active', memberIndex: 1 },
        CONTENT_PACK,
      );
      expect(forcedSparseSwitch.tick).toBe(stateWithSparseEnemies.tick + 1);
    });

    it('guards sparse or non-array state.relics on restart', () => {
      const run = createRun(4403, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
      });

      const sparseRelicRun: RunState = {
        ...run,
        relics: [
          null as unknown as RelicInstance,
          { id: 123 as unknown as string, active: true, charges: 0, maxCharges: 0, triggeredCount: 0 },
          { id: 'ember_tinder', active: true, charges: 0, maxCharges: 0, triggeredCount: 0 },
        ],
      };
      const restartedSparse = step(sparseRelicRun, { type: 'restart', seed: 4404 }, CONTENT_PACK);
      expect(restartedSparse.phase).toBe('explore');
      expect(restartedSparse.floor).toBe(1);
      expect(restartedSparse.seed).toBe(4404);

      const nonArrayRelicRun: RunState = {
        ...run,
        relics: null as unknown as readonly RelicInstance[],
      };
      const restartedNullRelics = step(
        nonArrayRelicRun,
        { type: 'restart', seed: 4405 },
        CONTENT_PACK,
      );
      expect(restartedNullRelics.phase).toBe('explore');
      expect(restartedNullRelics.floor).toBe(1);
      expect(restartedNullRelics.seed).toBe(4405);
    });
  });

  describe('AUDIT-8 [P2]: boss_ultimate_unleashed omitted-phase validation in storage.ts', () => {
    function makeRawStorageWithState(state: RunState): MemoryStorage {
      const storage = new MemoryStorage();
      storage.setItem(
        RUN_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: SAVE_SCHEMA_VERSION,
          savedAt: 1700000000000,
          stateHash: stateHash(state),
          state,
        }),
      );
      return storage;
    }

    function withTurnForUnleash(state: RunState, turn = 4): RunState {
      return {
        ...state,
        battle: {
          ...state.battle!,
          turn,
          ...(state.battle?.bossState !== undefined
            ? {
                bossState: {
                  ...state.battle.bossState,
                  turnsSinceCharge: 1,
                },
              }
            : {}),
        },
      };
    }

    it('rejects forged element and Phase-2 ultimate on Phase-1 saves even when phase (and targetRow) are omitted', () => {
      const kilnState = withTurnForUnleash(enterFloor3Boss(4411, 'ember_kiln', ['echo_eave', 'corrode_moss']));
      expect(kilnState.battle?.bossState?.archetypeId).toBe('f3_kiln');
      expect(kilnState.battle?.bossState?.phase).toBe(1);
      const kilnUid = kilnState.battle!.bossState!.bossUid;

      // 1. Forged element ('water') with omitted phase & omitted targetRow on Phase-1 f3_kiln battle save
      const forgedElementNoRow: RunState = {
        ...kilnState,
        lastEvents: [
          {
            type: 'boss_ultimate_unleashed',
            bossUid: kilnUid,
            ultimateId: 'kiln_inferno',
            element: 'water',
            totalDamage: 24,
            targetsHit: 1,
          } satisfies BossSimEvent,
        ],
      };
      expect(saveRunState(forgedElementNoRow, new MemoryStorage())).toEqual({
        ok: false,
        reason: 'invalid_run_fields',
      });
      expect(loadRunSave(makeRawStorageWithState(forgedElementNoRow))).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // 2. Forged element ('water') with omitted phase AND provided targetRow ('all')
      const forgedElementWithRow: RunState = {
        ...kilnState,
        lastEvents: [
          {
            type: 'boss_ultimate_unleashed',
            bossUid: kilnUid,
            ultimateId: 'kiln_inferno',
            element: 'water',
            targetRow: 'all',
            totalDamage: 24,
            targetsHit: 1,
          } satisfies BossSimEvent,
        ],
      };
      expect(saveRunState(forgedElementWithRow, new MemoryStorage())).toEqual({
        ok: false,
        reason: 'invalid_run_fields',
      });

      // 3. Phase-2 element ('fire') on a Phase-1 f3_kiln save (pinnedMaxPhase=1) with omitted phase
      const phase2ElementOnPhase1: RunState = {
        ...kilnState,
        lastEvents: [
          {
            type: 'boss_ultimate_unleashed',
            bossUid: kilnUid,
            ultimateId: 'kiln_inferno',
            element: 'fire',
            totalDamage: 30,
            targetsHit: 2,
          } satisfies BossSimEvent,
        ],
      };
      expect(saveRunState(phase2ElementOnPhase1, new MemoryStorage())).toEqual({
        ok: false,
        reason: 'invalid_run_fields',
      });
      expect(loadRunSave(makeRawStorageWithState(phase2ElementOnPhase1))).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // 4. Phase-2 targetRow ('all') on a Phase-1 f3_fume save (pinnedMaxPhase=1; P1 is 'back', P2 is 'all') with omitted phase
      const fumeState = withTurnForUnleash(enterFloor3Boss(4412, 'corrode_fume', ['echo_eave', 'corrode_moss']));
      expect(fumeState.battle?.bossState?.archetypeId).toBe('f3_fume');
      expect(fumeState.battle?.bossState?.phase).toBe(1);
      const fumeUid = fumeState.battle!.bossState!.bossUid;
      const phase2RowOnPhase1Fume: RunState = {
        ...fumeState,
        lastEvents: [
          {
            type: 'boss_ultimate_unleashed',
            bossUid: fumeUid,
            ultimateId: 'fume_blight',
            element: 'fire',
            targetRow: 'all',
            totalDamage: 26,
            targetsHit: 2,
          } satisfies BossSimEvent,
        ],
      };
      expect(saveRunState(phase2RowOnPhase1Fume, new MemoryStorage())).toEqual({
        ok: false,
        reason: 'invalid_run_fields',
      });

      // 5. Forged element on a Floor-3 gameover save (unpinned boss spec) with omitted phase
      const gameoverForgedElement: RunState = {
        ...kilnState,
        phase: 'gameover',
        battle: null,
        party: {
          ...kilnState.party,
          members: kilnState.party.members.map((m) => ({ ...m, hp: 0 })),
        },
        stats: {
          ...kilnState.stats,
          deathFloor: 3,
          deathCause: 'ember_kiln',
        },
        lastEvents: [
          {
            type: 'boss_ultimate_unleashed',
            bossUid: kilnUid,
            ultimateId: 'kiln_inferno',
            element: 'water',
            totalDamage: 35,
            targetsHit: 2,
          } satisfies BossSimEvent,
        ],
      };
      expect(saveRunState(gameoverForgedElement, new MemoryStorage())).toEqual({
        ok: false,
        reason: 'invalid_run_fields',
      });
      expect(loadRunSave(makeRawStorageWithState(gameoverForgedElement))).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    });

    it('still accepts legitimate boss_ultimate_unleashed events with or without phase', () => {
      const kilnState = withTurnForUnleash(enterFloor3Boss(4413, 'ember_kiln', ['echo_eave', 'corrode_moss']));
      const kilnUid = kilnState.battle!.bossState!.bossUid;

      // Legitimate Phase-1 f3_kiln (element: 'earth') without phase & without targetRow
      const legitP1NoPhase: RunState = {
        ...kilnState,
        lastEvents: [
          {
            type: 'boss_ultimate_unleashed',
            bossUid: kilnUid,
            ultimateId: 'kiln_inferno',
            element: 'earth',
            totalDamage: 22,
            targetsHit: 2,
          } satisfies BossSimEvent,
        ],
      };
      const storage1 = new MemoryStorage();
      expect(saveRunState(legitP1NoPhase, storage1)).toEqual({ ok: true });
      expect(loadRunSave(storage1).status).toBe('ok');

      // Legitimate Phase-1 f3_kiln with explicit phase: 1 and targetRow: 'all'
      const legitP1WithPhase: RunState = {
        ...kilnState,
        lastEvents: [
          {
            type: 'boss_ultimate_unleashed',
            bossUid: kilnUid,
            ultimateId: 'kiln_inferno',
            element: 'earth',
            phase: 1,
            targetRow: 'all',
            totalDamage: 22,
            targetsHit: 2,
          } satisfies BossSimEvent,
        ],
      };
      const storage2 = new MemoryStorage();
      expect(saveRunState(legitP1WithPhase, storage2)).toEqual({ ok: true });
      expect(loadRunSave(storage2).status).toBe('ok');

      // Legitimate Phase-1 f3_fume without phase (element: 'fire', targetRow: 'back')
      const fumeState = withTurnForUnleash(enterFloor3Boss(4414, 'corrode_fume', ['echo_eave', 'corrode_moss']));
      const fumeUid = fumeState.battle!.bossState!.bossUid;
      const legitFumeP1: RunState = {
        ...fumeState,
        lastEvents: [
          {
            type: 'boss_ultimate_unleashed',
            bossUid: fumeUid,
            ultimateId: 'fume_blight',
            element: 'fire',
            targetRow: 'back',
            totalDamage: 18,
            targetsHit: 1,
          } satisfies BossSimEvent,
        ],
      };
      const storage3 = new MemoryStorage();
      expect(saveRunState(legitFumeP1, storage3)).toEqual({ ok: true });
      expect(loadRunSave(storage3).status).toBe('ok');

      // Legitimate Phase-2 f3_kiln wipe on Floor-3 gameover save without phase passes shape check
      const legitGameover: RunState = {
        ...kilnState,
        phase: 'gameover',
        battle: null,
        party: {
          ...kilnState.party,
          members: kilnState.party.members.map((m) => ({ ...m, hp: 0 })),
        },
        stats: {
          ...kilnState.stats,
          deathFloor: 3,
          deathCause: 'ember_kiln',
        },
        lastEvents: [
          {
            type: 'boss_ultimate_unleashed',
            bossUid: kilnUid,
            ultimateId: 'kiln_inferno',
            element: 'fire',
            totalDamage: 48,
            targetsHit: 2,
          } satisfies BossSimEvent,
        ],
      };
      // Shape passes -> rejected only for terminal phase (NOT invalid_run_fields)
      expect(saveRunState(legitGameover, new MemoryStorage())).toEqual({
        ok: false,
        reason: 'invalid_phase',
      });
      expect(loadRunSave(makeRawStorageWithState(legitGameover))).toEqual({
        status: 'empty',
        reason: 'terminal_phase',
      });
    });
  });

  describe('AUDIT-1 [P1]: ExploreScene Game Over boss stage ceremonies & sparse null safety', () => {
    interface SceneAuditAccess {
      bossStageDirector: BossStageDirector;
      pendingBossCeremonies: Array<{ remainingMs: number; fn: () => void }>;
      scratchLastHitDelayMsByUid: Map<string, number>;
      audio: {
        playCue(cue: string, opts?: unknown): void;
        playElementalCombatSfx(opts: unknown): void;
      };
      updatePresentationState(
        input: Input,
        prevState: RunState,
        nextState: RunState,
        prevBattleView: BattleView | null,
        glideCarryoverSec?: number,
      ): void;
      triggerFeedbackForStep(
        state: RunState,
        vm: UiViewModel,
        prevBattleView: BattleView | null,
        isDeferredBattleStartFlush?: boolean,
      ): void;
      dispose(): void;
    }

    it('suppresses phase/summon/element-shift/interrupt ceremonies and boss-gong on gameover while preserving boss_ultimate_unleashed wipe banner', () => {
      const bossBattleState = enterFloor3Boss(4421, 'corrode_fume', ['echo_eave', 'corrode_moss']);
      const bossUid = bossBattleState.battle!.bossState!.bossUid;
      const prevVm = projectRunStateToViewModel(bossBattleState, { content: CONTENT_PACK });

      const wipeEvents: readonly SimEvent[] = [
        {
          type: 'boss_phase_changed',
          bossUid,
          archetypeId: 'f3_fume',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 22,
          spdDelta: 1,
        } satisfies BossSimEvent,
        {
          type: 'boss_summoned',
          bossUid,
          summonedUid: 'enemy_summon_1_audit',
          speciesId: 'corrode_moss',
          row: 'back',
          scaleBp: 7200,
        } satisfies BossSimEvent,
        {
          type: 'boss_element_shifted',
          bossUid,
          fromElement: 'earth',
          toElement: 'fire',
          phase: 2,
        } satisfies BossSimEvent,
        {
          type: 'boss_charge_started',
          bossUid,
          ultimateId: 'fume_blight',
          element: 'fire',
          remainingTurns: 2,
          shieldGained: 12,
          interruptKinds: ['clear_adds'],
        } satisfies BossSimEvent,
        {
          type: 'boss_ultimate_unleashed',
          bossUid,
          ultimateId: 'fume_blight',
          element: 'fire',
          totalDamage: 52,
          targetsHit: 2,
        } satisfies BossSimEvent,
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ];

      const wipeState: RunState = {
        ...bossBattleState,
        tick: bossBattleState.tick + 1,
        phase: 'gameover',
        battle: null,
        party: {
          ...bossBattleState.party,
          members: bossBattleState.party.members.map((m) => ({ ...m, hp: 0 })),
        },
        lastEvents: wipeEvents,
      };
      const wipeVm = projectRunStateToViewModel(wipeState, { content: CONTENT_PACK });

      const scene = new ExploreScene() as unknown as SceneAuditAccess;
      try {
        const phaseSpy = vi.spyOn(scene.bossStageDirector, 'triggerPhaseChange');
        const summonSpy = vi.spyOn(scene.bossStageDirector, 'triggerSummonArrival');
        const shiftSpy = vi.spyOn(scene.bossStageDirector, 'triggerElementShift');
        const interruptSpy = vi.spyOn(scene.bossStageDirector, 'triggerChargeInterrupt');
        const ultSpy = vi.spyOn(scene.bossStageDirector, 'triggerUltimateUnleashed');
        const cueSpy = vi.spyOn(scene.audio, 'playCue');

        scene.bossStageDirector.reset();
        scene.updatePresentationState(
          { type: 'use_skill', skillIndex: 0 },
          bossBattleState,
          wipeState,
          prevVm.battle,
          0,
        );
        scene.triggerFeedbackForStep(wipeState, wipeVm, prevVm.battle, true);

        // Ultimate wipe banner MUST still be triggered (with Phase-2 '焦瘴覆阵' & targetRow 'all')
        expect(ultSpy).toHaveBeenCalledTimes(1);
        expect(ultSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            ultimateId: 'fume_blight',
            ultimateName: '焦瘴覆阵',
            targetRow: 'all',
          }),
        );

        // Non-ultimate boss stage ceremonies MUST NEVER fire or queue on Game Over
        expect(phaseSpy).not.toHaveBeenCalled();
        expect(summonSpy).not.toHaveBeenCalled();
        expect(shiftSpy).not.toHaveBeenCalled();
        expect(interruptSpy).not.toHaveBeenCalled();
        expect(scene.pendingBossCeremonies).toHaveLength(0);

        // boss-gong and unit-swap audio MUST NOT play for skipped ceremonies on Game Over
        const playedCues = cueSpy.mock.calls.map((call) => call[0]);
        expect(playedCues).not.toContain('boss-gong');
        expect(playedCues).not.toContain('unit-swap');

        // Game Over with phase/summon/shift events and NO ultimate also triggers zero ceremonies & zero boss-gong
        phaseSpy.mockClear();
        summonSpy.mockClear();
        shiftSpy.mockClear();
        ultSpy.mockClear();
        cueSpy.mockClear();
        const nonUltWipeState: RunState = {
          ...wipeState,
          lastEvents: wipeEvents.filter((e) => e.type !== 'boss_ultimate_unleashed'),
        };
        const nonUltWipeVm = projectRunStateToViewModel(nonUltWipeState, { content: CONTENT_PACK });
        scene.triggerFeedbackForStep(nonUltWipeState, nonUltWipeVm, prevVm.battle, true);
        expect(phaseSpy).not.toHaveBeenCalled();
        expect(summonSpy).not.toHaveBeenCalled();
        expect(shiftSpy).not.toHaveBeenCalled();
        expect(ultSpy).not.toHaveBeenCalled();
        expect(scene.pendingBossCeremonies).toHaveLength(0);
        expect(cueSpy.mock.calls.map((call) => call[0])).not.toContain('boss-gong');
      } finally {
        scene.dispose();
      }
    });

    it('handles sparse lastEvents:[null] and party.members:[null] in gameover/boss ceremony paths without crashing', () => {
      const bossBattleState = enterFloor3Boss(4422, 'corrode_abyss', ['echo_eave', 'corrode_moss']);
      const bossUid = bossBattleState.battle!.bossState!.bossUid;
      const actorUid = bossBattleState.party.members[0]!.uid;
      const prevVm = projectRunStateToViewModel(bossBattleState, { content: CONTENT_PACK });

      const sparseGameoverState: RunState = {
        ...bossBattleState,
        tick: bossBattleState.tick + 1,
        phase: 'gameover',
        battle: null,
        party: {
          ...bossBattleState.party,
          members: [
            null as unknown as CreatureInstance,
            { ...bossBattleState.party.members[0]!, hp: 0 },
          ],
        },
        lastEvents: [
          null as unknown as SimEvent,
          {
            type: 'boss_phase_changed',
            bossUid,
            archetypeId: 'f3_abyss',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 20,
            spdDelta: 1,
          } satisfies BossSimEvent,
          {
            type: 'boss_ultimate_unleashed',
            bossUid,
            ultimateId: 'abyss_deluge',
            element: 'water',
            totalDamage: 40,
            targetsHit: 1,
          } satisfies BossSimEvent,
        ],
      };
      const safeVm = projectRunStateToViewModel(
        {
          ...bossBattleState,
          phase: 'gameover',
          battle: null,
          lastEvents: [],
        },
        { content: CONTENT_PACK },
      );

      // Ongoing battle step with attack_resolved populating scratchLastHitDelayMsByUid + sparse party.members:[null]
      const battleHitEvents: readonly SimEvent[] = [
        {
          type: 'attack_resolved',
          actorUid,
          targetUid: bossUid,
          skillId: 'echo_toll',
          damage: 18,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'boss_phase_changed',
          bossUid,
          archetypeId: 'f3_abyss',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 20,
          spdDelta: 1,
        } satisfies BossSimEvent,
      ];
      const battleHitVm = projectRunStateToViewModel(
        {
          ...bossBattleState,
          tick: bossBattleState.tick + 1,
          lastEvents: battleHitEvents,
        },
        { content: CONTENT_PACK },
      );
      const sparseBattleHitState: RunState = {
        ...bossBattleState,
        tick: bossBattleState.tick + 1,
        party: {
          ...bossBattleState.party,
          members: [
            null as unknown as CreatureInstance,
            bossBattleState.party.members[0]!,
          ],
        },
        lastEvents: [null as unknown as SimEvent, ...battleHitEvents],
      };

      const scene = new ExploreScene() as unknown as SceneAuditAccess;
      try {
        expect(() => {
          scene.updatePresentationState(
            { type: 'use_skill', skillIndex: 0 },
            bossBattleState,
            sparseGameoverState,
            prevVm.battle,
            0,
          );
          scene.triggerFeedbackForStep(sparseGameoverState, safeVm, prevVm.battle, false);
          scene.triggerFeedbackForStep(sparseBattleHitState, battleHitVm, prevVm.battle, true);
        }).not.toThrow();
      } finally {
        scene.dispose();
      }
    });
  });

  describe('REAUDIT-1 [P1]: ExploreScene.persistProgressAfterStep sparse lastEvents guard', () => {
    interface PersistSceneAccess {
      persistRun: boolean;
      persistMeta: boolean;
      persistProgressAfterStep(prevState: RunState, nextState: RunState, input: Input): void;
      dispose(): void;
    }

    it('handles sparse lastEvents ([null] and [{ type: moved }, null]) in persistProgressAfterStep without throwing', () => {
      const baseRun = createRun(4431, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      const movedEv: SimEvent = {
        type: 'moved',
        dir: 'right',
        from: baseRun.dungeon.playerPos,
        to: baseRun.dungeon.playerPos,
        floor: baseRun.floor,
      };
      const pactEv: SimEvent = {
        type: 'pact_resolved',
        speciesId: 'corrode_moss',
        succeeded: true,
        chanceBp: 8000,
        enraged: false,
      };

      const onlyNullState: RunState = {
        ...baseRun,
        tick: baseRun.tick + 1,
        lastEvents: [null as unknown as SimEvent],
      };
      const movedThenNullState: RunState = {
        ...baseRun,
        tick: baseRun.tick + 2,
        lastEvents: [movedEv, null as unknown as SimEvent],
      };
      const nullThenPactState: RunState = {
        ...baseRun,
        tick: baseRun.tick + 3,
        lastEvents: [null as unknown as SimEvent, pactEv],
      };

      const scene = new ExploreScene() as unknown as PersistSceneAccess;
      scene.persistRun = true;
      scene.persistMeta = false;
      try {
        expect(() => {
          scene.persistProgressAfterStep(baseRun, onlyNullState, { type: 'move', dir: 'right' });
        }).not.toThrow();

        expect(() => {
          scene.persistProgressAfterStep(baseRun, movedThenNullState, { type: 'move', dir: 'right' });
        }).not.toThrow();

        expect(() => {
          scene.persistProgressAfterStep(baseRun, nullThenPactState, { type: 'attempt_pact' });
        }).not.toThrow();
      } finally {
        scene.dispose();
      }
    });
  });

  describe('REAUDIT-2 [P1]: ExploreScene prewarmFloorAssets, requestAttemptPact, and updatePresentationState sparse/null safety', () => {
    interface Reaudit2SceneAccess {
      isPreview: boolean;
      runState: RunState | null;
      currentVm: UiViewModel;
      pactReplaceModal: {
        open(opts: unknown): void;
        isOpen(): boolean;
        destroy(): void;
      } | null;
      foeTrailHpByUid: Map<string, number>;
      pactReplacedMemberName: string | null;
      prewarmFloorAssets(): void;
      requestAttemptPact(): void;
      dispatch(input: Input): void;
      updatePresentationState(
        input: Input,
        prevState: RunState,
        nextState: RunState,
        prevBattleView: BattleView | null,
        glideCarryoverSec?: number,
      ): void;
      dispose(): void;
    }

    it('guards sparse or non-array party.members in prewarmFloorAssets', () => {
      const baseRun = createRun(4432, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
      const prevDocument = globalThis.document;
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: {
          addEventListener: () => {},
          removeEventListener: () => {},
          createElement: () => ({
            width: 0,
            height: 0,
            getContext: () => null,
          }),
        },
      });

      const scene = new ExploreScene() as unknown as Reaudit2SceneAccess;
      try {
        scene.runState = {
          ...baseRun,
          party: {
            ...baseRun.party,
            members: [
              null as unknown as CreatureInstance,
              baseRun.party.members[1]!,
            ],
          },
        };
        expect(() => scene.prewarmFloorAssets()).not.toThrow();

        scene.runState = {
          ...baseRun,
          party: {
            ...baseRun.party,
            members: null as unknown as readonly CreatureInstance[],
          },
        };
        expect(() => scene.prewarmFloorAssets()).not.toThrow();
      } finally {
        try {
          scene.dispose();
        } finally {
          if (hadDocument) {
            Object.defineProperty(globalThis, 'document', {
              configurable: true,
              writable: true,
              value: prevDocument,
            });
          } else {
            Reflect.deleteProperty(globalThis, 'document');
          }
        }
      }
    });

    it('guards sparse battle.enemies, null pactFactors, and null party members in requestAttemptPact (dispatch and picker paths)', () => {
      const battleState = enterFloor1Battle(4433, ['echo_eave', 'corrode_moss', 'ember_candle']);
      const validEnemy = battleState.battle!.enemies[0]!;
      const vm = projectRunStateToViewModel(battleState, { content: CONTENT_PACK });

      const scene = new ExploreScene() as unknown as Reaudit2SceneAccess;
      const dispatchSpy = vi.spyOn(scene, 'dispatch').mockImplementation(() => {});
      const openPickerSpy = vi.fn();
      try {
        scene.isPreview = false;
        scene.pactReplaceModal = { open: openPickerSpy, isOpen: () => false, destroy: () => {} };

        // 1. Dispatch path: sparse enemies [null, validEnemy], null pactFactors, null activeMember, no vm.battle
        scene.currentVm = { ...vm, battle: null };
        scene.runState = {
          ...battleState,
          party: {
            ...battleState.party,
            activeIndex: 0,
            members: [
              null as unknown as CreatureInstance,
              battleState.party.members[1]!,
              battleState.party.members[2]!,
            ],
          },
          battle: {
            ...battleState.battle!,
            enemies: [null as unknown as CreatureInstance, validEnemy],
            pactTargetUid: validEnemy.uid,
            pactFactors: null as unknown as PactFactors,
          },
        };
        expect(() => scene.requestAttemptPact()).not.toThrow();
        expect(dispatchSpy).toHaveBeenCalledWith({ type: 'attempt_pact', targetIndex: 1 });

        // 2. Fallback living enemy scan when pactTargetUid does not match any living foe
        dispatchSpy.mockClear();
        scene.runState = {
          ...scene.runState,
          battle: {
            ...scene.runState.battle!,
            pactTargetUid: 'nonexistent_uid',
          },
        };
        expect(() => scene.requestAttemptPact()).not.toThrow();
        expect(dispatchSpy).toHaveBeenCalledWith({ type: 'attempt_pact', targetIndex: 1 });

        // 3. Picker open path: full party with null bench slot, sparse enemies, null pactFactors with undefined bindingView.chancePct
        openPickerSpy.mockClear();
        scene.currentVm = {
          ...vm,
          battle: vm.battle
            ? {
                ...vm.battle,
                binding: vm.battle.binding
                  ? {
                      ...vm.battle.binding,
                      conditionMet: true,
                      chancePct: undefined as unknown as number,
                    }
                  : null,
              }
            : null,
        };
        scene.runState = {
          ...battleState,
          party: {
            ...battleState.party,
            activeIndex: 0,
            maxSize: 3,
            members: [
              battleState.party.members[0]!,
              null as unknown as CreatureInstance,
              battleState.party.members[1]!,
              battleState.party.members[2]!,
            ],
          },
          battle: {
            ...battleState.battle!,
            enemies: [null as unknown as CreatureInstance, validEnemy],
            pactTargetUid: validEnemy.uid,
            pactAttempts: 0,
            maxPactAttempts: 2,
            pactFactors: null as unknown as PactFactors,
          },
        };
        expect(() => scene.requestAttemptPact()).not.toThrow();
        expect(openPickerSpy).toHaveBeenCalledTimes(1);
        expect(openPickerSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            targetIndex: 1,
            chancePct: 0,
          }),
        );
      } finally {
        scene.dispose();
      }
    });

    it('guards sparse battle.enemies in updatePresentationState foe trail init and sparse party.members in pact_resolved', () => {
      const battleState = enterFloor1Battle(4434, ['echo_eave', 'corrode_moss']);
      const validEnemy = battleState.battle!.enemies[0]!;
      const prevMember0 = battleState.party.members[0]!;
      const prevMember1 = battleState.party.members[1]!;

      const sparseBattleInitState: RunState = {
        ...battleState,
        battle: {
          ...battleState.battle!,
          enemies: [null as unknown as CreatureInstance, validEnemy],
        },
      };

      const prevPactState: RunState = {
        ...battleState,
        party: {
          ...battleState.party,
          members: [null as unknown as CreatureInstance, prevMember0, prevMember1],
        },
      };
      const newRecruit: CreatureInstance = {
        ...validEnemy,
        uid: 'ally_recruited_sparse',
      };
      const nextPactState: RunState = {
        ...battleState,
        tick: battleState.tick + 1,
        phase: 'explore',
        battle: null,
        party: {
          ...battleState.party,
          members: [null as unknown as CreatureInstance, prevMember0, newRecruit],
        },
        lastEvents: [
          {
            type: 'pact_resolved',
            speciesId: validEnemy.speciesId,
            succeeded: true,
            chanceBp: 9000,
            enraged: false,
          },
        ],
      };

      const scene = new ExploreScene() as unknown as Reaudit2SceneAccess;
      try {
        // Foe trail init (prevBattleView = null, nextState.phase = 'battle', enemies = [null, validEnemy])
        expect(() => {
          scene.updatePresentationState(
            { type: 'move', dir: 'right' },
            { ...battleState, phase: 'explore', battle: null },
            sparseBattleInitState,
            null,
            0,
          );
        }).not.toThrow();
        expect(scene.foeTrailHpByUid.get(validEnemy.uid)).toBe(validEnemy.hp);

        // pact_resolved with sparse prev/next party.members
        expect(() => {
          scene.updatePresentationState(
            { type: 'attempt_pact' },
            prevPactState,
            nextPactState,
            null,
            0,
          );
        }).not.toThrow();
        expect(scene.pactReplacedMemberName).not.toBeNull();
      } finally {
        scene.dispose();
      }
    });
  });

  describe('REAUDIT-3 [P2]: isBossTargetEnemy sparse boss slot & acquireExploreRelic sparse state.relics', () => {
    it('recognizes boss target in sparse enemies:[null, bossEnemy] so handleAttemptPact enforces boss pact rules consistently with compacted state', () => {
      const bossBattleState = enterFloor3Boss(4435, 'corrode_abyss', ['echo_eave', 'corrode_moss']);
      expect(bossBattleState.battle?.isBoss).toBe(true);
      const bossEnemy: CreatureInstance = {
        ...bossBattleState.battle!.enemies[0]!,
        shield: 12,
      };

      const sparseEnemies = [null as unknown as CreatureInstance, bossEnemy];
      expect(isBossTargetEnemy(true, sparseEnemies, bossEnemy)).toBe(true);
      expect(isBossTargetEnemy(true, [bossEnemy], bossEnemy)).toBe(true);
      expect(isBossTargetEnemy(true, sparseEnemies, null)).toBe(false);

      // Without explicit species bondCondition (content omitted), isBossTargetEnemy is the gate enforcing { kind: 'shield_broken' }.
      // Sparse [null, bossEnemy] must match compacted [bossEnemy] and reject with pact_condition_not_met.
      const sparseBossState: RunState = {
        ...bossBattleState,
        battle: {
          ...bossBattleState.battle!,
          isBoss: true,
          enemies: sparseEnemies,
          enemyShieldBroken: false,
          brokenEnemyUids: [],
          bossState: undefined,
        },
      };
      const compactedBossState: RunState = {
        ...sparseBossState,
        battle: {
          ...sparseBossState.battle!,
          enemies: [bossEnemy],
        },
      };

      const sparseRes = handleAttemptPact(
        sparseBossState,
        { type: 'attempt_pact' },
        sparseBossState.tick + 1,
      );
      const compactedRes = handleAttemptPact(
        compactedBossState,
        { type: 'attempt_pact' },
        compactedBossState.tick + 1,
      );

      expect(compactedRes.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'attempt_pact', reason: 'pact_condition_not_met' },
      ]);
      expect(sparseRes.lastEvents).toEqual(compactedRes.lastEvents);
    });

    it('guards sparse relics:[null] and non-array relics:null when claiming a battle reward relic via choose_reward', () => {
      const run = createRun(4436, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        battleRewardMode: true,
      });

      const sparseRewardState: RunState = {
        ...run,
        battleRewardMode: true,
        pendingBattleReward: {
          encounterId: 'enc_reaudit3',
          source: 'elite',
          relicIds: ['ember_tinder'],
        },
        relics: [null as unknown as RelicInstance],
      };

      const claimed = step(
        sparseRewardState,
        { type: 'choose_reward', optionIndex: 0 },
        CONTENT_PACK,
      );
      expect(claimed.pendingBattleReward).toBeUndefined();
      expect(claimed.relics.some((r) => r != null && r.id === 'ember_tinder')).toBe(true);
      expect(claimed.relics.every((r) => r != null)).toBe(true);
      expect(claimed.lastEvents).toContainEqual({
        type: 'battle_reward_claimed',
        encounterId: 'enc_reaudit3',
        source: 'elite',
        relicId: 'ember_tinder',
      });

      // Already held after a null slot -> no throw, no duplicate
      const alreadyHeldSparseState: RunState = {
        ...sparseRewardState,
        relics: [
          null as unknown as RelicInstance,
          { id: 'ember_tinder', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
      };
      const claimedDuplicate = step(
        alreadyHeldSparseState,
        { type: 'choose_reward', optionIndex: 0 },
        CONTENT_PACK,
      );
      expect(
        claimedDuplicate.relics.filter((r) => r != null && r.id === 'ember_tinder'),
      ).toHaveLength(1);

      // Non-array relics -> no throw, cleanly grants relic
      const nullRelicsState: RunState = {
        ...sparseRewardState,
        relics: null as unknown as readonly RelicInstance[],
      };
      const claimedFromNull = step(
        nullRelicsState,
        { type: 'choose_reward', optionIndex: 0 },
        CONTENT_PACK,
      );
      expect(claimedFromNull.relics.map((r) => r.id)).toEqual(['ember_tinder']);
    });
  });
});
