import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import {
  applyEnemyHostilityDelta,
  serializeHostilityReliefByUid,
} from '../src/sim/battle/hostilityRelief';
import { applyBattleStartRelicAndAffixHooks } from '../src/sim/battle/relics';
import { buildEnemyIntents, computePactFactors } from '../src/sim/battle/combat';
import { updateFloorVisibility } from '../src/sim/dungeon/fov';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type Point,
  type RelicInstance,
  type RunState,
} from '../src/sim/index';

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();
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

function writeHashValidSave(storage: StorageLike, state: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796800000000,
      stateHash: stateHash(state),
      state,
    }),
  );
}

function makeRelic(id: string): RelicInstance {
  return {
    id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
}

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function findAdjacentMoveToTarget(
  dungeon: DungeonFloor,
  target: Point,
): { readonly from: Point; readonly dir: Direction } {
  for (const d of DIRS) {
    const x = target.x - d.dx;
    const y = target.y - d.dy;
    if (
      x >= 0 &&
      y >= 0 &&
      x < dungeon.width &&
      y < dungeon.height &&
      dungeon.tiles[y * dungeon.width + x] !== 'wall' &&
      !dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
    ) {
      return { from: { x, y }, dir: d.dir };
    }
  }
  throw new Error(`No walkable neighbor around (${target.x}, ${target.y})`);
}

function enterFirstNormalBattle(
  seed: number,
  partySpecies: readonly string[] = ['corrode_moss', 'echo_eave', 'ember_candle'],
  relicIds: readonly string[] = [],
): RunState {
  const baseRun = createRun(seed, {
    starterParty: partySpecies.map((speciesId) => ({ speciesId })),
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const run: RunState =
    relicIds.length > 0
      ? {
          ...baseRun,
          relics: relicIds.map(makeRelic),
        }
      : baseRun;
  const enc = run.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss');
  expect(enc).toBeDefined();
  const { from, dir } = findAdjacentMoveToTarget(run.dungeon, enc!.pos);
  const inBattle = step(
    {
      ...run,
      dungeon: updateFloorVisibility({
        ...run.dungeon,
        playerPos: from,
      }),
    },
    { type: 'move', dir },
    CONTENT_PACK,
  );
  expect(inBattle.phase).toBe('battle');
  expect(inBattle.battle).not.toBeNull();
  return inBattle;
}

function runGuaranteedFailedPact(state: RunState, targetIndex = 0): RunState {
  // Keep party healthy enough to survive enemy counterattack after failed pact
  const hardy: RunState = {
    ...state,
    party: {
      ...state.party,
      members: state.party.members.map((m) => ({
        ...m,
        hp: Math.max(m.hp, 400),
        maxHp: Math.max(m.maxHp, 400),
      })),
    },
    battle: {
      ...state.battle!,
      enemies: state.battle!.enemies.map((e, idx) =>
        idx === targetIndex
          ? {
              ...e,
              hp: Math.max(e.hp, 120),
              maxHp: Math.max(e.maxHp, 120),
              shield: 0,
              statuses: [],
            }
          : e,
      ),
    },
  };
  for (let lane = 1; lane <= 120; lane += 1) {
    const candidate = step(
      {
        ...hardy,
        rngState: [lane * 17 + 3, lane * 31 + 5, lane * 47 + 7, lane * 61 + 11],
      },
      { type: 'attempt_pact', targetIndex },
      CONTENT_PACK,
    );
    const resolved = candidate.lastEvents.find((ev) => ev.type === 'pact_resolved');
    if (
      resolved !== undefined &&
      resolved.type === 'pact_resolved' &&
      resolved.succeeded === false &&
      candidate.phase === 'battle'
    ) {
      return candidate;
    }
  }
  throw new Error('Failed to find deterministic failed-pact RNG state');
}

describe('[R75-1][P1] hostility-relief buffer prevents premature zero-clamp waste', () => {
  it('preserves unused relic_soothe_chime (-48) relief credit at battle start and absorbs subsequent failed-pact hostility (+15)', () => {
    // Use relic_soothe_chime (-48 battle-start hostility) against Floor-1 normal encounter
    const baseNoRelic = enterFirstNormalBattle(86001, ['corrode_moss', 'echo_eave', 'ember_candle']);
    const withSoothe = enterFirstNormalBattle(
      86001,
      ['corrode_moss', 'echo_eave', 'ember_candle'],
      ['relic_soothe_chime'],
    );

    const baseTarget = baseNoRelic.battle!.enemies[0]!;
    const sootheTarget = withSoothe.battle!.enemies[0]!;
    expect(baseTarget.hostility).toBeGreaterThan(0);
    expect(baseTarget.hostility).toBeLessThan(48);

    const expectedInitialRelief = 48 - baseTarget.hostility;
    expect(sootheTarget.hostility).toBe(0);
    expect(withSoothe.battle!.hostilityReliefByUid?.[sootheTarget.uid]).toBe(expectedInitialRelief);

    // First failed pact (+15 enemy hostility): should consume from relief buffer instead of jumping to 15!
    const afterFail1 = runGuaranteedFailedPact(withSoothe, 0);
    const targetAfterFail1 = afterFail1.battle!.enemies[0]!;
    const expectedAfterFail1Hostility = Math.max(0, 15 - expectedInitialRelief);
    const expectedAfterFail1Relief = Math.max(0, expectedInitialRelief - 15);
    expect(targetAfterFail1.hostility).toBe(expectedAfterFail1Hostility);
    if (expectedAfterFail1Relief > 0) {
      expect(afterFail1.battle!.hostilityReliefByUid?.[targetAfterFail1.uid]).toBe(
        expectedAfterFail1Relief,
      );
    } else {
      expect(afterFail1.battle!.hostilityReliefByUid?.[targetAfterFail1.uid]).toBeUndefined();
    }

    // Second failed pact (+15 enemy hostility): exhausts remaining buffer and leaks only the remainder!
    const afterFail2 = runGuaranteedFailedPact(afterFail1, 0);
    const targetAfterFail2 = afterFail2.battle!.enemies[0]!;
    const expectedAfterFail2Hostility = Math.max(0, 30 - expectedInitialRelief);
    const expectedAfterFail2Relief = Math.max(0, expectedInitialRelief - 30);
    expect(targetAfterFail2.hostility).toBe(expectedAfterFail2Hostility);
    if (expectedAfterFail2Relief > 0) {
      expect(afterFail2.battle!.hostilityReliefByUid?.[targetAfterFail2.uid]).toBe(
        expectedAfterFail2Relief,
      );
    } else {
      expect(afterFail2.battle!.hostilityReliefByUid?.[targetAfterFail2.uid]).toBeUndefined();
    }

    // Direct hook check when enemy starts at hostility === 0: full 48 relief preserved (48 -> 33 after +15)
    const zeroHostilityEnemy: CreatureInstance = {
      ...baseTarget,
      hostility: 0,
    };
    const hookRes = applyBattleStartRelicAndAffixHooks({
      party: baseNoRelic.party,
      enemies: [zeroHostilityEnemy],
      relics: [makeRelic('relic_soothe_chime')],
      events: [],
      content: CONTENT_PACK,
    });
    expect(hookRes.enemies[0]!.hostility).toBe(0);
    expect(hookRes.hostilityReliefByUid).toEqual({ [zeroHostilityEnemy.uid]: 48 });

    // Without hostility-relief relics, hostilityReliefByUid MUST be strictly omitted (zero stateHash drift)
    expect(baseNoRelic.battle!.hostilityReliefByUid).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(baseNoRelic.battle!, 'hostilityReliefByUid')).toBe(
      false,
    );
  });

  it('banks excess calm_hostility reduction below 0 into hostilityReliefByUid and consumes it on subsequent pact failure, while ignoring enemy calm_hostility on party', () => {
    // corrode_moss has uni_moss_dew at skillIndex 2 (calm_hostility delta -10, cost none)
    const battleStart = enterFirstNormalBattle(86002, ['corrode_moss', 'seal_stele']);
    const enemy0 = battleStart.battle!.enemies[0]!;
    const prepared: RunState = {
      ...battleStart,
      party: {
        ...battleStart.party,
        members: battleStart.party.members.map((m) => ({
          ...m,
          hp: 300,
          maxHp: 300,
          spd: 99,
        })),
      },
      battle: {
        ...battleStart.battle!,
        enemies: battleStart.battle!.enemies.map((e, idx) =>
          idx === 0
            ? {
                ...e,
                hp: 200,
                maxHp: 200,
                shield: 0,
                hostility: 4,
              }
            : { ...e, hp: 0, shield: 0 },
        ),
      },
    };

    // Cast uni_moss_dew (calm_hostility -10) on enemy with hostility 4 -> hostility becomes 0, excess 6 banked!
    const afterCalm = step(
      prepared,
      { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterCalm.phase).toBe('battle');
    expect(afterCalm.battle!.enemies[0]!.hostility).toBe(0);
    expect(afterCalm.battle!.hostilityReliefByUid).toEqual({ [enemy0.uid]: 6 });

    // Subsequent failed pact (+15) consumes the 6 banked relief -> enemy.hostility rises to 9 (not 15!) and buffer clears
    const afterFail = runGuaranteedFailedPact(afterCalm, 0);
    expect(afterFail.battle!.enemies[0]!.hostility).toBe(9);
    expect(afterFail.battle!.hostilityReliefByUid).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(afterFail.battle!, 'hostilityReliefByUid')).toBe(
      false,
    );

    // Negative control: enemy casting calm_hostility (ember_spring's ember_boil / ember_bath) on party MUST NOT add player UIDs
    const emberSpring = CONTENT_PACK.species.find((s) => s.id === 'ember_spring')!;
    const enemyCalmSetup: RunState = {
      ...prepared,
      party: {
        ...prepared.party,
        members: prepared.party.members.map((m) => ({ ...m, hostility: 0, spd: 1 })),
      },
      battle: {
        ...prepared.battle!,
        enemies: [
          {
            ...enemy0,
            speciesId: emberSpring.id,
            clan: emberSpring.clan,
            element: emberSpring.element,
            hp: 200,
            maxHp: 200,
            spd: 99,
            hostility: 18,
            skillIds: [...emberSpring.skillIds],
          },
        ],
      },
    };
    const afterEnemyCalm = step(
      enemyCalmSetup,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterEnemyCalm.phase).toBe('battle');
    expect(afterEnemyCalm.battle!.hostilityReliefByUid).toBeUndefined();
  });

  it('round-trips hostilityReliefByUid cleanly through save/load with deterministic stateHash and rejects forged/corrupted saves', () => {
    const withSoothe = enterFirstNormalBattle(
      86003,
      ['corrode_moss', 'echo_eave', 'ember_candle'],
      ['relic_soothe_chime'],
    );
    expect(withSoothe.battle!.hostilityReliefByUid).toBeDefined();
    const reliefKeys = Object.keys(withSoothe.battle!.hostilityReliefByUid!);
    expect(reliefKeys.length).toBeGreaterThanOrEqual(1);

    // 1. Genuine save/load round-trip preserves hostilityReliefByUid & produces bit-identical stateHash and subsequent gameplay
    const store = new MemoryStorage();
    const writeRes = saveRunState(withSoothe, store);
    expect(writeRes.ok).toBe(true);
    const loaded = loadRunSave(store);
    expect(loaded.status).toBe('ok');
    if (loaded.status !== 'ok') {
      throw new Error('Expected ok save load');
    }
    expect(stateHash(loaded.data.state)).toBe(stateHash(withSoothe));
    expect(loaded.data.state.battle!.hostilityReliefByUid).toEqual(
      withSoothe.battle!.hostilityReliefByUid,
    );

    const directAfterFail = runGuaranteedFailedPact(withSoothe, 0);
    const resumedAfterFail = runGuaranteedFailedPact(loaded.data.state, 0);
    expect(stateHash(resumedAfterFail)).toBe(stateHash(directAfterFail));

    // Save/load round-trip AFTER partial relief consumption (e.g. post-failed-pact battle state)
    const storePostFail = new MemoryStorage();
    expect(saveRunState(directAfterFail, storePostFail).ok).toBe(true);
    const loadedPostFail = loadRunSave(storePostFail);
    expect(loadedPostFail.status).toBe('ok');
    if (loadedPostFail.status === 'ok') {
      expect(stateHash(loadedPostFail.data.state)).toBe(stateHash(directAfterFail));
    }

    // stateHash changes deterministically when relief buffer value changes
    const targetUid = withSoothe.battle!.enemies[0]!.uid;
    const origRelief = withSoothe.battle!.hostilityReliefByUid![targetUid]!;
    const mutatedRelief: RunState = {
      ...withSoothe,
      battle: {
        ...withSoothe.battle!,
        hostilityReliefByUid: {
          ...withSoothe.battle!.hostilityReliefByUid!,
          [targetUid]: origRelief + 1,
        },
      },
    };
    expect(stateHash(mutatedRelief)).not.toBe(stateHash(withSoothe));

    // 2. Forged/corrupted hostilityReliefByUid saves (even with matching stateHash) MUST be rejected as 'corrupted'
    const livingEnemy0 = withSoothe.battle!.enemies[0]!;
    const partyUid = withSoothe.party.members[0]!.uid;
    const protoPolluted = Object.defineProperty(
      { [livingEnemy0.uid]: 10 },
      '__proto__',
      { value: 10, enumerable: true, configurable: true, writable: true },
    ) as unknown as Readonly<Record<string, number>>;

    const corruptedCases: readonly { readonly name: string; readonly state: RunState }[] = [
      {
        name: 'empty object {}',
        state: { ...withSoothe, battle: { ...withSoothe.battle!, hostilityReliefByUid: {} } },
      },
      {
        name: 'zero value',
        state: {
          ...withSoothe,
          battle: { ...withSoothe.battle!, hostilityReliefByUid: { [livingEnemy0.uid]: 0 } },
        },
      },
      {
        name: 'negative value',
        state: {
          ...withSoothe,
          battle: { ...withSoothe.battle!, hostilityReliefByUid: { [livingEnemy0.uid]: -5 } },
        },
      },
      {
        name: 'fractional float value',
        state: {
          ...withSoothe,
          battle: { ...withSoothe.battle!, hostilityReliefByUid: { [livingEnemy0.uid]: 12.5 } },
        },
      },
      {
        name: 'out-of-bounds value (> 1000)',
        state: {
          ...withSoothe,
          battle: { ...withSoothe.battle!, hostilityReliefByUid: { [livingEnemy0.uid]: 1001 } },
        },
      },
      {
        name: 'unknown ghost enemy UID',
        state: {
          ...withSoothe,
          battle: { ...withSoothe.battle!, hostilityReliefByUid: { enemy_ghost_uid: 10 } },
        },
      },
      {
        name: 'party member UID instead of enemy UID',
        state: {
          ...withSoothe,
          battle: { ...withSoothe.battle!, hostilityReliefByUid: { [partyUid]: 10 } },
        },
      },
      {
        name: 'living enemy with hostility > 0 and non-zero relief',
        state: {
          ...withSoothe,
          battle: {
            ...withSoothe.battle!,
            enemies: withSoothe.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hostility: 5 } : e,
            ),
            pactFactors: {
              ...withSoothe.battle!.pactFactors,
              hostility: withSoothe.floorHostility + 5,
              breakdown: {
                ...withSoothe.battle!.pactFactors.breakdown,
                hostilityPenaltyBp: (withSoothe.floorHostility + 5) * 50,
              },
            },
            hostilityReliefByUid: { [livingEnemy0.uid]: 10 },
          },
        },
      },
      {
        name: 'array instead of plain object',
        state: {
          ...withSoothe,
          battle: {
            ...withSoothe.battle!,
            hostilityReliefByUid: [10] as unknown as Readonly<Record<string, number>>,
          },
        },
      },
      {
        name: 'prototype-polluting __proto__ key',
        state: {
          ...withSoothe,
          battle: {
            ...withSoothe.battle!,
            hostilityReliefByUid: protoPolluted,
          },
        },
      },
      {
        name: 'constructor key',
        state: {
          ...withSoothe,
          battle: {
            ...withSoothe.battle!,
            hostilityReliefByUid: { constructor: 10 } as unknown as Readonly<Record<string, number>>,
          },
        },
      },
    ];

    for (const tc of corruptedCases) {
      const badStore = new MemoryStorage();
      writeHashValidSave(badStore, tc.state);
      expect(loadRunSave(badStore).status, `Expected corrupted for: ${tc.name}`).toBe('corrupted');
    }

    // Dead enemy with relief MUST also be rejected
    if (withSoothe.battle!.enemies.length >= 2) {
      const deadUid = withSoothe.battle!.enemies[1]!.uid;
      const deadEnemyState: RunState = {
        ...withSoothe,
        battle: {
          ...withSoothe.battle!,
          enemies: withSoothe.battle!.enemies.map((e, idx) =>
            idx === 1 ? { ...e, hp: 0, shield: 0, hostility: 0 } : e,
          ),
          enemyIntents: withSoothe.battle!.enemyIntents.filter((i) => i.actorUid !== deadUid),
          hostilityReliefByUid: { [deadUid]: 10 },
        },
      };
      const deadStore = new MemoryStorage();
      writeHashValidSave(deadStore, deadEnemyState);
      expect(loadRunSave(deadStore).status).toBe('corrupted');

      // Unsorted keys when 2 enemies have relief MUST be rejected
      const [u0, u1] = [withSoothe.battle!.enemies[0]!.uid, withSoothe.battle!.enemies[1]!.uid];
      const [lo, hi] = u0 < u1 ? [u0, u1] : [u1, u0];
      const unsortedRecord: Record<string, number> = {};
      unsortedRecord[hi] = 10;
      unsortedRecord[lo] = 10;
      const unsortedState: RunState = {
        ...withSoothe,
        battle: {
          ...withSoothe.battle!,
          hostilityReliefByUid: unsortedRecord,
        },
      };
      const unsortedStore = new MemoryStorage();
      writeHashValidSave(unsortedStore, unsortedState);
      expect(loadRunSave(unsortedStore).status).toBe('corrupted');
    }
  });

  it('prunes dead enemies from hostilityReliefByUid, stays safe under empty-party/sole-KO, and keeps simApi exports strict', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    // 1. Killing an enemy with relief prunes its UID cleanly
    const withSoothe = enterFirstNormalBattle(
      86004,
      ['corrode_moss', 'echo_eave', 'ember_candle'],
      ['relic_soothe_chime'],
    );
    expect(withSoothe.battle!.enemies.length).toBeGreaterThanOrEqual(2);
    const enemy0 = withSoothe.battle!.enemies[0]!;
    const enemy1 = withSoothe.battle!.enemies[1]!;
    const oneShotSetup: RunState = {
      ...withSoothe,
      party: {
        ...withSoothe.party,
        members: withSoothe.party.members.map((m) => ({
          ...m,
          hp: 400,
          maxHp: 400,
          atk: 500,
          spd: 99,
        })),
      },
      battle: {
        ...withSoothe.battle!,
        enemies: withSoothe.battle!.enemies.map((e, idx) =>
          idx === 0
            ? { ...e, hp: 1, shield: 0 }
            : { ...e, hp: 500, maxHp: 500, shield: 0 },
        ),
      },
    };
    const afterKill0 = step(
      oneShotSetup,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterKill0.phase).toBe('battle');
    expect(afterKill0.battle!.enemies[0]!.hp).toBe(0);
    expect(afterKill0.battle!.hostilityReliefByUid?.[enemy0.uid]).toBeUndefined();
    if ((withSoothe.battle!.hostilityReliefByUid?.[enemy1.uid] ?? 0) > 0) {
      expect(afterKill0.battle!.hostilityReliefByUid?.[enemy1.uid]).toBe(
        withSoothe.battle!.hostilityReliefByUid![enemy1.uid],
      );
    }

    // 2. Sole-KO transitions cleanly to gameover with battle: null
    const solePartyBattle = enterFirstNormalBattle(86005, ['corrode_moss'], ['relic_soothe_chime']);
    const lethalSetup: RunState = {
      ...solePartyBattle,
      party: {
        ...solePartyBattle.party,
        members: solePartyBattle.party.members.map((m) => ({
          ...m,
          hp: 1,
          shield: 0,
          spd: 1,
        })),
      },
      battle: {
        ...solePartyBattle.battle!,
        enemies: solePartyBattle.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 200, maxHp: 200, atk: 500, spd: 99, skillIds: ['basic_strike'] } : e,
        ),
      },
    };
    const afterSoleKo = step(
      lethalSetup,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterSoleKo.phase).toBe('gameover');
    expect(afterSoleKo.battle).toBeNull();

    // 3. Empty party in applyBattleStartRelicAndAffixHooks does not throw or assign relief to dead enemies
    const deadEnemy: CreatureInstance = { ...enemy0, hp: 0, hostility: 0 };
    const hookEmptyParty = applyBattleStartRelicAndAffixHooks({
      party: { activeIndex: 0, maxSize: 3, members: [] },
      enemies: [deadEnemy],
      relics: [makeRelic('relic_soothe_chime')],
      events: [],
      content: CONTENT_PACK,
    });
    expect(hookEmptyParty.enemies[0]!.hp).toBe(0);
    expect(hookEmptyParty.hostilityReliefByUid).toBeUndefined();
  });

  it('accumulates excess relief across forced-switch on_enter calm_hostility passives (handleBattleSwitch)', () => {
    // seal_stele has on_enter passive `seal_decree` (calm_hostility delta -10) — verify bench forced-switch banks relief!
    const sealDecreeOwner = CONTENT_PACK.species.find((sp) =>
      sp.skillIds.some((sid) => {
        const sk = CONTENT_PACK.skills.find((k) => k.id === sid);
        return (
          sk !== undefined &&
          sk.trigger === 'on_enter' &&
          sk.effects?.some((ef) => ef.kind === 'calm_hostility') === true
        );
      }),
    );
    expect(sealDecreeOwner).toBeDefined();
    const calmSkill = CONTENT_PACK.skills.find(
      (sk) =>
        sealDecreeOwner!.skillIds.includes(sk.id) &&
        sk.trigger === 'on_enter' &&
        sk.effects?.some((ef) => ef.kind === 'calm_hostility') === true,
    )!;
    const calmAmount = calmSkill.effects!.reduce(
      (sum, ef) => (ef.kind === 'calm_hostility' ? sum + Math.abs(ef.delta) : sum),
      0,
    );
    expect(calmAmount).toBeGreaterThan(0);

    const baseBattle = enterFirstNormalBattle(86006, ['corrode_moss', sealDecreeOwner!.id]);
    const enemy0 = baseBattle.battle!.enemies[0]!;
    // Simulate fainted active member (slot 0) forcing a free switch to slot 1 with on_enter calm_hostility
    const forcedSwitchState: RunState = {
      ...baseBattle,
      party: {
        ...baseBattle.party,
        activeIndex: 0,
        members: baseBattle.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 0, shield: 0 } : { ...m, hp: 300, maxHp: 300 },
        ),
      },
      battle: {
        ...baseBattle.battle!,
        enemies: baseBattle.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 200, maxHp: 200, shield: 0, hostility: 2 } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const afterSwitch = step(
      forcedSwitchState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterSwitch.phase).toBe('battle');
    expect(afterSwitch.party.activeIndex).toBe(1);
    expect(afterSwitch.battle!.enemies[0]!.hostility).toBe(0);
    expect(afterSwitch.battle!.hostilityReliefByUid).toEqual({
      [enemy0.uid]: calmAmount - 2,
    });
  });

  it('[R75-1][P2] normalizes synthetic enemy.hostility === -0 to +0 across all applyEnemyHostilityDelta paths', () => {
    const baseBattle = enterFirstNormalBattle(86007, ['corrode_moss']);
    const enemy0 = baseBattle.battle!.enemies[0]!;
    const negZeroEnemy: CreatureInstance = { ...enemy0, hostility: -0 };
    expect(Object.is(negZeroEnemy.hostility, -0)).toBe(true);

    // 1. Negative delta below 0 banks relief AND normalizes -0 -> +0
    const reliefMap = new Map<string, number>();
    const afterNeg = applyEnemyHostilityDelta(negZeroEnemy, -12, reliefMap);
    expect(afterNeg.hostility).toBe(0);
    expect(Object.is(afterNeg.hostility, -0)).toBe(false);
    expect(reliefMap.get(enemy0.uid)).toBe(12);

    // 2. Positive delta fully absorbed by relief keeps hostility at +0 (never preserves -0!)
    const afterAbsorbedPos = applyEnemyHostilityDelta(negZeroEnemy, 5, reliefMap);
    expect(afterAbsorbedPos.hostility).toBe(0);
    expect(Object.is(afterAbsorbedPos.hostility, -0)).toBe(false);
    expect(reliefMap.get(enemy0.uid)).toBe(7);

    // 3. Zero-net negative delta (safeHostility >= reduction where both are 0) cannot exist since delta < 0 => reduction >= 1,
    //    and positive delta exceeding relief raises hostility to positive integer (> 0, not -0)
    const afterExceedPos = applyEnemyHostilityDelta(negZeroEnemy, 10, reliefMap);
    expect(afterExceedPos.hostility).toBe(3);
    expect(Object.is(afterExceedPos.hostility, -0)).toBe(false);
    expect(reliefMap.has(enemy0.uid)).toBe(false);
  });

  it('[R90-2][P2] serializes numeric & mixed UIDs in ECMA-262 OrdinaryOwnPropertyKeys order and round-trips cleanly', () => {
    // 1. Standard mixed numeric + non-numeric UIDs ['10', '2', 'enemy_1']
    const mixedMap = new Map<string, number>([
      ['enemy_1', 7],
      ['10', 12],
      ['2', 5],
    ]);
    const serializedMixed = serializeHostilityReliefByUid(mixedMap);
    expect(serializedMixed).toBeDefined();
    expect(Object.keys(serializedMixed!)).toEqual(['2', '10', 'enemy_1']);
    expect(Object.keys(JSON.parse(JSON.stringify(serializedMixed!)) as Record<string, number>)).toEqual([
      '2',
      '10',
      'enemy_1',
    ]);

    // 2. Full ECMA-262 array-index boundary cases:
    //    - canonical array indices: '0', '2', '10', '4294967294' (2^32 - 2) ordered numerically FIRST
    //    - non-index strings: '!bang' (< '0' in UTF-16), '01' (leading zero), '4294967295' (2^32 - 1), 'enemy_1' ordered by UTF-16 AFTER
    const boundaryMap = new Map<string, number>([
      ['enemy_1', 1],
      ['4294967295', 2],
      ['!bang', 3],
      ['01', 4],
      ['10', 5],
      ['4294967294', 6],
      ['2', 7],
      ['0', 8],
    ]);
    const serializedBoundary = serializeHostilityReliefByUid(boundaryMap);
    expect(serializedBoundary).toBeDefined();
    const expectedOrder = ['0', '2', '10', '4294967294', '!bang', '01', '4294967295', 'enemy_1'];
    expect(Object.keys(serializedBoundary!)).toEqual(expectedOrder);
    expect(
      Object.keys(JSON.parse(JSON.stringify(serializedBoundary!)) as Record<string, number>),
    ).toEqual(expectedOrder);

    // 3. Full save/load round-trip with numeric UIDs ['10', '2', 'enemy_1'] in live battle state
    const withSoothe = enterFirstNormalBattle(
      86008,
      ['corrode_moss', 'echo_eave'],
      ['relic_soothe_chime'],
    );
    const tplEnemy = withSoothe.battle!.enemies[0]!;
    const legitCredit = withSoothe.battle!.hostilityReliefByUid![tplEnemy.uid]!;
    expect(legitCredit).toBeGreaterThan(0);
    const numEnemies: readonly CreatureInstance[] = [
      { ...tplEnemy, uid: '10', hostility: 0, row: 'front' },
      { ...tplEnemy, uid: '2', hostility: 0, row: 'back' },
      { ...tplEnemy, uid: 'enemy_1', hostility: 0, row: 'back' },
    ];
    const numRelief = serializeHostilityReliefByUid(
      new Map<string, number>([
        ['10', legitCredit],
        ['2', legitCredit],
        ['enemy_1', legitCredit],
      ]),
      numEnemies,
    );
    expect(Object.keys(numRelief!)).toEqual(['2', '10', 'enemy_1']);
    const numState: RunState = {
      ...withSoothe,
      battle: {
        ...withSoothe.battle!,
        enemies: numEnemies,
        enemyIntents: buildEnemyIntents(
          numEnemies,
          withSoothe.party.members[withSoothe.party.activeIndex],
          withSoothe.battle!.turn,
          CONTENT_PACK,
          withSoothe.battle!.skillCooldowns,
          2,
          withSoothe.party.members,
        ),
        pactTargetUid: numEnemies[0]!.uid,
        pactFactors: computePactFactors(
          numEnemies[0]!,
          withSoothe.party,
          withSoothe.floorHostility,
          false,
          withSoothe.battle!.enemyShieldBroken,
          numEnemies.length,
          CONTENT_PACK,
          withSoothe.battle!.enemyAdvantageHits,
          0,
          withSoothe.battle!.brokenEnemyUids,
          withSoothe.battle!.enemyAdvantageHitsByUid,
        ),
        hostilityReliefByUid: numRelief!,
      },
    };
    const numStore = new MemoryStorage();
    writeHashValidSave(numStore, numState);
    const loadedNum = loadRunSave(numStore);
    expect(loadedNum.status).toBe('ok');
    if (loadedNum.status === 'ok') {
      expect(Object.keys(loadedNum.data.state.battle!.hostilityReliefByUid!)).toEqual([
        '2',
        '10',
        'enemy_1',
      ]);
      expect(loadedNum.data.state.battle!.hostilityReliefByUid).toEqual(numRelief);
    }
  });
});
