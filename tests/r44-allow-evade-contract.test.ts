import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { findPath } from '../src/sim/dungeon/movement';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type Direction,
  type FloorEncounterEntry,
  type RunState,
} from '../src/sim/index';

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();

  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

function stepDir(from: { x: number; y: number }, to: { x: number; y: number }): Direction | null {
  if (to.x > from.x) return 'right';
  if (to.x < from.x) return 'left';
  if (to.y > from.y) return 'down';
  if (to.y < from.y) return 'up';
  return null;
}

function makeFloor1Pack(
  transformEntry: (entry: FloorEncounterEntry) => FloorEncounterEntry,
): ContentPack {
  return {
    ...CONTENT_PACK,
    encounters: CONTENT_PACK.encounters.map((entry) =>
      entry.floorMin <= 1 && entry.floorMax >= 1 ? transformEntry(entry) : entry,
    ),
  };
}

function advanceIntoFirstBattle(seed: number, content: ContentPack): RunState {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content,
  });

  for (let i = 0; i < 120 && state.phase === 'explore'; i += 1) {
    const enc = state.dungeon.encounters.find((e) => !e.resolved);
    if (enc === undefined) break;
    const path = findPath(state.dungeon, state.dungeon.playerPos, enc.pos);
    if (path === null || path.length < 2) break;
    const dir = stepDir(state.dungeon.playerPos, path[1]!);
    if (dir === null) break;
    state = step(state, { type: 'move', dir }, content);
  }

  return state;
}

describe('[R34-P0-1] FloorEncounterEntry & BattleState allowEvade contract', () => {
  it('propagates allowEvade: false from explicit enemySlots encounters, rejects flee with action_ignored, and preserves across turns', () => {
    const noFleePack = makeFloor1Pack((entry) => ({
      ...entry,
      allowEvade: false,
    }));

    const battleState = advanceIntoFirstBattle(20261202, noFleePack);
    expect(battleState.phase).toBe('battle');
    expect(battleState.battle).not.toBeNull();
    expect(battleState.battle?.isBoss).toBe(false);
    expect(battleState.battle?.allowEvade).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(battleState.battle, 'allowEvade')).toBe(true);

    const afterFlee = step(battleState, { type: 'flee' }, noFleePack);
    expect(afterFlee.phase).toBe('battle');
    expect(afterFlee.tick).toBe(battleState.tick + 1);
    expect(afterFlee.lastEvents).toEqual([
      {
        type: 'action_ignored',
        inputType: 'flee',
        reason: 'cannot_flee_encounter',
      },
    ]);
    // Zero state corruption: battle, party, rngState, hostility, dungeon, stats untouched
    expect(afterFlee.battle).toEqual(battleState.battle);
    expect(afterFlee.party).toEqual(battleState.party);
    expect(afterFlee.rngState).toEqual(battleState.rngState);
    expect(afterFlee.floorHostility).toBe(battleState.floorHostility);
    expect(afterFlee.stats).toEqual(battleState.stats);
    expect(afterFlee.dungeon).toEqual(battleState.dungeon);

    // Persists across switch_active and use_skill turns without losing allowEvade: false
    const afterSwitch = step(afterFlee, { type: 'switch_active', memberIndex: 1 }, noFleePack);
    expect(afterSwitch.phase).toBe('battle');
    expect(afterSwitch.battle?.allowEvade).toBe(false);

    const afterSkill = step(afterSwitch, { type: 'use_skill', skillIndex: 0 }, noFleePack);
    if (afterSkill.phase === 'battle') {
      expect(afterSkill.battle?.allowEvade).toBe(false);
      const afterTurn2Flee = step(afterSkill, { type: 'flee' }, noFleePack);
      expect(afterTurn2Flee.phase).toBe('battle');
      expect(afterTurn2Flee.lastEvents).toEqual([
        {
          type: 'action_ignored',
          inputType: 'flee',
          reason: 'cannot_flee_encounter',
        },
      ]);
      expect(afterTurn2Flee.stats.encountersAvoided).toBe(0);
    }
  });

  it('propagates allowEvade: false on fallback encounters without enemySlots (solo and partnerSpeciesId)', () => {
    const soloNoSlotsPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        {
          floorMin: 1,
          floorMax: 5,
          speciesId: 'corrode_moss',
          weight: 10,
          tier: 'common',
          allowEvade: false,
        },
      ],
    };

    const soloBattle = advanceIntoFirstBattle(20261203, soloNoSlotsPack);
    expect(soloBattle.phase).toBe('battle');
    expect(soloBattle.battle?.allowEvade).toBe(false);
    const soloFlee = step(soloBattle, { type: 'flee' }, soloNoSlotsPack);
    expect(soloFlee.phase).toBe('battle');
    expect(soloFlee.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'flee', reason: 'cannot_flee_encounter' },
    ]);

    const partnerNoSlotsPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        {
          floorMin: 1,
          floorMax: 5,
          speciesId: 'corrode_moss',
          partnerSpeciesId: 'seal_stele',
          weight: 10,
          tier: 'common',
          allowEvade: false,
        },
      ],
    };

    const partnerBattle = advanceIntoFirstBattle(20261203, partnerNoSlotsPack);
    expect(partnerBattle.phase).toBe('battle');
    expect(partnerBattle.battle?.enemies).toHaveLength(2);
    expect(partnerBattle.battle?.allowEvade).toBe(false);
    const partnerFlee = step(partnerBattle, { type: 'flee' }, partnerNoSlotsPack);
    expect(partnerFlee.phase).toBe('battle');
    expect(partnerFlee.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'flee', reason: 'cannot_flee_encounter' },
    ]);
  });

  it('keeps zero-drift legacy BattleState and identical stateHash when allowEvade is omitted or true, and lets flee succeed', () => {
    const omittedPack = CONTENT_PACK;
    const explicitTruePack = makeFloor1Pack((entry) => ({
      ...entry,
      allowEvade: true,
    }));

    const battleOmitted = advanceIntoFirstBattle(20261204, omittedPack);
    const battleTrue = advanceIntoFirstBattle(20261204, explicitTruePack);

    expect(battleOmitted.phase).toBe('battle');
    expect(battleTrue.phase).toBe('battle');
    expect('allowEvade' in battleOmitted.battle!).toBe(false);
    expect('allowEvade' in battleTrue.battle!).toBe(false);
    expect(battleOmitted.battle?.allowEvade).toBeUndefined();
    expect(battleTrue.battle?.allowEvade).toBeUndefined();
    expect(stateHash(battleTrue)).toBe(stateHash(battleOmitted));

    const fledOmitted = step(battleOmitted, { type: 'flee' }, omittedPack);
    const fledTrue = step(battleTrue, { type: 'flee' }, explicitTruePack);
    expect(fledOmitted.phase).toBe('explore');
    expect(fledOmitted.battle).toBeNull();
    expect(fledOmitted.stats.encountersAvoided).toBe(1);
    expect(fledOmitted.lastEvents).toContainEqual({
      type: 'fled',
      succeeded: true,
      hostilityDelta: 10,
    });
    expect(stateHash(fledTrue)).toBe(stateHash(fledOmitted));
  });

  it('produces a distinct deterministic stateHash for allowEvade: false vs omitted', () => {
    const omittedBattle = advanceIntoFirstBattle(20261205, CONTENT_PACK);
    const noFleePack = makeFloor1Pack((entry) => ({
      ...entry,
      allowEvade: false,
    }));
    const noFleeBattleA = advanceIntoFirstBattle(20261205, noFleePack);
    const noFleeBattleB = advanceIntoFirstBattle(20261205, noFleePack);

    expect(omittedBattle.phase).toBe('battle');
    expect(noFleeBattleA.phase).toBe('battle');
    expect(noFleeBattleA.battle?.allowEvade).toBe(false);
    expect('allowEvade' in omittedBattle.battle!).toBe(false);

    // Deterministic across runs
    expect(stateHash(noFleeBattleA)).toBe(stateHash(noFleeBattleB));
    // Distinct from omitted BattleState
    expect(stateHash(noFleeBattleA)).not.toBe(stateHash(omittedBattle));

    // Reversed encounter array preserves permutation invariance
    const reversedNoFleePack: ContentPack = {
      ...noFleePack,
      encounters: [...noFleePack.encounters].reverse(),
    };
    const noFleeBattleReversed = advanceIntoFirstBattle(20261205, reversedNoFleePack);
    expect(stateHash(noFleeBattleReversed)).toBe(stateHash(noFleeBattleA));
  });

  it('preserves boss flee event semantics even when a boss FloorEncounterEntry marks allowEvade: false', () => {
    const bossNoFleePack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        {
          floorMin: 1,
          floorMax: 5,
          speciesId: 'corrode_moss',
          weight: 10,
          tier: 'boss',
          allowEvade: false,
        },
        {
          floorMin: 1,
          floorMax: 5,
          speciesId: 'corrode_moss',
          weight: 10,
          tier: 'common',
          allowEvade: false,
        },
      ],
    };

    const battleState = advanceIntoFirstBattle(20261206, bossNoFleePack);
    expect(battleState.phase).toBe('battle');
    // Force a synthetic boss battle state with allowEvade: false to verify isBoss precedence
    const bossBattleState: RunState = {
      ...battleState,
      battle: {
        ...battleState.battle!,
        isBoss: true,
        allowEvade: false,
      },
    };
    const afterBossFlee = step(bossBattleState, { type: 'flee' }, bossNoFleePack);
    expect(afterBossFlee.phase).toBe('battle');
    expect(afterBossFlee.lastEvents).toEqual([
      { type: 'fled', succeeded: false, hostilityDelta: 0 },
    ]);
  });

  it('round-trips battle.allowEvade === false through saveRunState/loadRunSave and rejects malformed allowEvade types', () => {
    const noFleePack = makeFloor1Pack((entry) => ({
      ...entry,
      allowEvade: false,
    }));

    const battleState = advanceIntoFirstBattle(20261207, noFleePack);
    expect(battleState.phase).toBe('battle');
    expect(battleState.battle?.allowEvade).toBe(false);

    // Also verify saving right after an action_ignored flee event round-trips cleanly
    const afterRejectedFlee = step(battleState, { type: 'flee' }, noFleePack);
    expect(afterRejectedFlee.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'flee', reason: 'cannot_flee_encounter' },
    ]);

    const storage = new MemoryStorage();
    const writeRes = saveRunState(afterRejectedFlee, storage, () => 1795910400000);
    expect(writeRes).toEqual({ ok: true });

    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.state.battle?.allowEvade).toBe(false);
      expect(stateHash(loaded.data.state)).toBe(stateHash(afterRejectedFlee));

      const fleeAfterLoad = step(loaded.data.state, { type: 'flee' }, noFleePack);
      expect(fleeAfterLoad.phase).toBe('battle');
      expect(fleeAfterLoad.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'flee', reason: 'cannot_flee_encounter' },
      ]);
    }

    // Reject malformed / non-canonical allowEvade values on BOTH saveRunState and re-signed loadRunSave
    const malformedValues: readonly unknown[] = ['false', 'no', 0, 1, null, true, {}, []];
    for (const badValue of malformedValues) {
      const tamperedState = {
        ...battleState,
        battle: {
          ...battleState.battle!,
          allowEvade: badValue,
        },
      } as unknown as RunState;

      const badWriteStorage = new MemoryStorage();
      const badWrite = saveRunState(tamperedState, badWriteStorage, () => 1795910400000);
      expect(badWrite, `saveRunState should reject allowEvade=${JSON.stringify(badValue)}`).toEqual(
        { ok: false, reason: 'invalid_run_fields' },
      );

      const badLoadStorage = new MemoryStorage();
      const resignedPayload = {
        schemaVersion: SAVE_SCHEMA_VERSION,
        savedAt: 1795910400000,
        stateHash: stateHash(tamperedState),
        state: tamperedState,
      };
      badLoadStorage.setItem(RUN_STORAGE_KEY, JSON.stringify(resignedPayload));
      const badLoad = loadRunSave(badLoadStorage);
      expect(
        badLoad.status,
        `loadRunSave should reject re-signed allowEvade=${JSON.stringify(badValue)}`,
      ).toBe('corrupted');
    }
  });
});
