import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import {
  resolveBossVictoryRewards,
  resolveEliteTrialVictoryRewards,
} from '../src/sim/battle/combat';
import { updateFloorVisibility } from '../src/sim/dungeon/fov';
import {
  createRun,
  stateHash,
  step,
  type BossBattleState,
  type Direction,
  type Point,
  type RelicInstance,
  type RunState,
  type SimEvent,
} from '../src/sim/index';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function writeSignedSave(
  storage: StorageLike,
  state: RunState,
): ReturnType<typeof loadRunSave> {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796600200000,
      stateHash: stateHash(state),
      state,
    }),
  );
  return loadRunSave(storage);
}

function findAdjacentMove(
  dungeon: RunState['dungeon'],
  target: Point,
): { readonly from: Point; readonly dir: Direction } {
  const dirs: ReadonlyArray<{ readonly dx: number; readonly dy: number; readonly dir: Direction }> =
    [
      { dx: -1, dy: 0, dir: 'right' },
      { dx: 1, dy: 0, dir: 'left' },
      { dx: 0, dy: -1, dir: 'down' },
      { dx: 0, dy: 1, dir: 'up' },
    ];
  for (const d of dirs) {
    const x = target.x + d.dx;
    const y = target.y + d.dy;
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
  throw new Error(`No walkable neighbor for (${target.x}, ${target.y})`);
}

function enterFirstBattle(seed = 71001): RunState {
  const run = createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const enc = run.dungeon.encounters[0]!;
  const { from, dir } = findAdjacentMove(run.dungeon, enc.pos);
  const preparedFloor = updateFloorVisibility({
    ...run.dungeon,
    playerPos: from,
    encounters: run.dungeon.encounters.map((e, idx) =>
      idx === 0
        ? { ...e, resolved: false, aiState: 'idle' as const }
        : { ...e, resolved: true },
    ),
  });
  const inBattle = step({ ...run, dungeon: preparedFloor }, { type: 'move', dir }, CONTENT_PACK);
  expect(inBattle.phase).toBe('battle');
  expect(inBattle.battle).not.toBeNull();
  return inBattle;
}

function descendToFloor(initial: RunState, targetFloor: number): RunState {
  let current = initial;
  while (current.floor < targetFloor) {
    const clearedDungeon = updateFloorVisibility({
      ...current.dungeon,
      playerPos: current.dungeon.stairsPos,
      encounters: current.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
    });
    const next = step(
      { ...current, dungeon: clearedDungeon },
      { type: 'descend' },
      CONTENT_PACK,
    );
    expect(next.floor).toBe(current.floor + 1);
    current = next;
  }
  return current;
}

function makeSparseRelics(existing: RelicInstance): readonly RelicInstance[] {
  const sparse: RelicInstance[] = [];
  sparse[1] = existing;
  return sparse;
}

function assertDenseNonNullRelics(relics: readonly RelicInstance[]): void {
  expect(Array.isArray(relics)).toBe(true);
  for (let i = 0; i < relics.length; i += 1) {
    expect(Object.prototype.hasOwnProperty.call(relics, i)).toBe(true);
    expect(relics[i]).not.toBeNull();
    expect(relics[i]).not.toBeUndefined();
    expect(typeof relics[i]!.id).toBe('string');
  }
}

describe('[R71] mon-core quality audit fixes (R71-1, R71-2, R71-3, R71-4, R71-8)', () => {
  describe('[R71-1][P1] combat.ts battle tracking & triggeredOnceKeys runtime guards', () => {
    it('handles null/non-array brokenEnemyUids and null/primitive/array enemyAdvantageHitsByUid in use_skill turn resolution', () => {
      const battleRun = enterFirstBattle(71101);

      const badBrokenValues: readonly unknown[] = [null, 42, { a: 1 }, 'enemy_1'];
      for (const bad of badBrokenValues) {
        const corrupted: RunState = {
          ...battleRun,
          battle: {
            ...battleRun.battle!,
            brokenEnemyUids: bad as unknown as readonly string[],
          },
        };
        const next = step(
          corrupted,
          { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
          CONTENT_PACK,
        );
        expect(next.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);
        expect(() => stateHash(next)).not.toThrow();
      }

      const badAdvValues: readonly unknown[] = [null, 42, ['enemy_1'], 'bad'];
      for (const bad of badAdvValues) {
        const corrupted: RunState = {
          ...battleRun,
          battle: {
            ...battleRun.battle!,
            enemyAdvantageHitsByUid: bad as unknown as Readonly<Record<string, number>>,
          },
        };
        const next = step(
          corrupted,
          { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
          CONTENT_PACK,
        );
        expect(next.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);
        expect(() => stateHash(next)).not.toThrow();
      }
    });

    it('handles null/non-array brokenEnemyUids & enemyAdvantageHitsByUid inside evaluateBondCondition during attempt_pact', () => {
      const battleRun = enterFirstBattle(71102);
      const shieldBrokenSpecies = CONTENT_PACK.species.find(
        (sp) => sp.bondCondition?.kind === 'shield_broken',
      );
      const advHitsSpecies = CONTENT_PACK.species.find(
        (sp) => sp.bondCondition?.kind === 'advantage_hits',
      );
      expect(shieldBrokenSpecies).toBeDefined();
      expect(advHitsSpecies).toBeDefined();

      const baseEnemy = battleRun.battle!.enemies[0]!;

      for (const badBroken of [null, 42, { uid: true }] as const) {
        const corrupted: RunState = {
          ...battleRun,
          battle: {
            ...battleRun.battle!,
            enemyShieldBroken: false,
            brokenEnemyUids: badBroken as unknown as readonly string[],
            enemies: [{ ...baseEnemy, speciesId: shieldBrokenSpecies!.id }],
          },
        };
        const next = step(corrupted, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
        expect(next.lastEvents).toContainEqual({
          type: 'action_ignored',
          inputType: 'attempt_pact',
          reason: 'pact_condition_not_met',
        });
      }

      for (const badAdv of [null, 42, ['enemy_0']] as const) {
        const corrupted: RunState = {
          ...battleRun,
          battle: {
            ...battleRun.battle!,
            enemyAdvantageHits: 0,
            enemyAdvantageHitsByUid: badAdv as unknown as Readonly<Record<string, number>>,
            enemies: [{ ...baseEnemy, speciesId: advHitsSpecies!.id }],
          },
        };
        const next = step(corrupted, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
        expect(next.lastEvents).toContainEqual({
          type: 'action_ignored',
          inputType: 'attempt_pact',
          reason: 'pact_condition_not_met',
        });
      }

      // Positive control: valid per-enemy tracking still passes bond condition.
      const validBroken: RunState = {
        ...battleRun,
        battle: {
          ...battleRun.battle!,
          enemyShieldBroken: true,
          brokenEnemyUids: [baseEnemy.uid],
          enemies: [{ ...baseEnemy, speciesId: shieldBrokenSpecies!.id }],
        },
      };
      const validNext = step(validBroken, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
      expect(validNext.lastEvents.some((e) => e.type === 'pact_attempted')).toBe(true);
    });

    it('handles non-iterable truthy triggeredOnceKeys across use_skill, turn resolution, and fainted forced switch_active', () => {
      const battleRun = enterFirstBattle(71103);

      for (const badKeys of [42, { k: true }, 'relic:x', [123, null, 'relic:valid']] as const) {
        const corruptedUse: RunState = {
          ...battleRun,
          battle: {
            ...battleRun.battle!,
            triggeredOnceKeys: badKeys as unknown as readonly string[],
          },
        };
        const afterUse = step(
          corruptedUse,
          { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
          CONTENT_PACK,
        );
        expect(afterUse.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);
        expect(() => stateHash(afterUse)).not.toThrow();

        const corruptedSwitch: RunState = {
          ...battleRun,
          party: {
            ...battleRun.party,
            activeIndex: 0,
            members: [
              { ...battleRun.party.members[0]!, hp: 0 },
              battleRun.party.members[1]!,
            ],
          },
          battle: {
            ...battleRun.battle!,
            triggeredOnceKeys: badKeys as unknown as readonly string[],
            brokenEnemyUids: null as unknown as readonly string[],
            enemyAdvantageHitsByUid: null as unknown as Readonly<Record<string, number>>,
          },
        };
        const afterSwitch = step(
          corruptedSwitch,
          { type: 'switch_active', memberIndex: 1 },
          CONTENT_PACK,
        );
        expect(afterSwitch.party.activeIndex).toBe(1);
        expect(() => stateHash(afterSwitch)).not.toThrow();
      }
    });
  });

  describe('[R71-2][P1] relics null/non-array/sparse guards in altar, boss, and elite trial rewards', () => {
    const existingRelic: RelicInstance = {
      id: CONTENT_PACK.relics[0]!.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    };

    it('normalizes null, non-array, dense-null, and sparse relics in handleChooseAltar (charge_pact)', () => {
      const base = createRun(71201, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        altarMode: true,
      });
      const altarPos = base.dungeon.playerPos;
      const altarState: RunState = {
        ...base,
        pendingAltarId: 'altar_r71',
        dungeon: {
          ...base.dungeon,
          altars: [
            {
              id: 'altar_r71',
              kind: 'charge_pact',
              pos: altarPos,
              hpCostPct: 20,
              used: false,
            },
          ],
        },
      };

      const badRelicInputs: readonly { readonly label: string; readonly value: unknown; readonly expectHeld: boolean }[] =
        [
          { label: 'null', value: null, expectHeld: false },
          { label: 'plain object', value: { id: 'bad' }, expectHeld: false },
          { label: 'dense null', value: [null, existingRelic], expectHeld: true },
          { label: 'sparse hole', value: makeSparseRelics(existingRelic), expectHeld: true },
        ];

      for (const tc of badRelicInputs) {
        const next = step(
          { ...altarState, relics: tc.value as unknown as readonly RelicInstance[] },
          { type: 'choose_altar', choice: 'offer' },
          CONTENT_PACK,
        );
        assertDenseNonNullRelics(next.relics);
        expect(next.relics.length, tc.label).toBe(tc.expectHeld ? 2 : 1);
        if (tc.expectHeld) {
          expect(next.relics[0]!.id).toBe(existingRelic.id);
          expect(next.relics[1]!.id).not.toBe(existingRelic.id);
        }
        expect(() => stateHash(next)).not.toThrow();
      }

      // Fallback branch (no content pack -> charge_and_atk) also cleans null/sparse relics
      const fallbackNull = step(
        { ...altarState, relics: null as unknown as readonly RelicInstance[] },
        { type: 'choose_altar', choice: 'offer' },
      );
      assertDenseNonNullRelics(fallbackNull.relics);
      expect(fallbackNull.relics).toEqual([]);
      expect(() => stateHash(fallbackNull)).not.toThrow();

      const fallbackSparse = step(
        { ...altarState, relics: makeSparseRelics(existingRelic) },
        { type: 'choose_altar', choice: 'offer' },
      );
      assertDenseNonNullRelics(fallbackSparse.relics);
      expect(fallbackSparse.relics.length).toBe(1);
      expect(() => stateHash(fallbackSparse)).not.toThrow();
    });

    it('normalizes null, non-array, dense-null, and sparse relics in resolveBossVictoryRewards', () => {
      const base = createRun(71202, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      const bossState: BossBattleState = {
        bossUid: 'boss_r71',
        archetypeId: 'f3_kiln',
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 0,
        charge: null,
      };

      const badInputs: readonly { readonly label: string; readonly value: unknown; readonly expectHeld: boolean }[] =
        [
          { label: 'null', value: null, expectHeld: false },
          { label: 'number', value: 42, expectHeld: false },
          { label: 'dense null', value: [null, existingRelic], expectHeld: true },
          { label: 'sparse hole', value: makeSparseRelics(existingRelic), expectHeld: true },
        ];

      for (const tc of badInputs) {
        const events: SimEvent[] = [];
        const res = resolveBossVictoryRewards({
          bossState,
          party: base.party,
          relics: tc.value as unknown as readonly RelicInstance[],
          rngState: base.rngState,
          floor: 1,
          maxFloors: 5,
          floorHostility: 15,
          bossPacted: false,
          standardHealAmount: 0,
          events,
          content: CONTENT_PACK,
          dungeon: base.dungeon,
          floorThemeMode: false,
        });
        assertDenseNonNullRelics(res.relics);
        expect(res.relics.length, tc.label).toBe(tc.expectHeld ? 2 : 1);
        if (tc.expectHeld) {
          expect(res.relics[0]!.id).toBe(existingRelic.id);
          expect(res.relics[1]!.id).not.toBe(existingRelic.id);
        }
      }

      // Also clean when no trophy relic is granted (battleRewardMode: true)
      const eventsNoAward: SimEvent[] = [];
      const noAward = resolveBossVictoryRewards({
        bossState,
        party: base.party,
        relics: null as unknown as readonly RelicInstance[],
        rngState: base.rngState,
        floor: 1,
        maxFloors: 5,
        floorHostility: 15,
        bossPacted: false,
        standardHealAmount: 0,
        events: eventsNoAward,
        content: CONTENT_PACK,
        dungeon: base.dungeon,
        floorThemeMode: false,
        battleRewardMode: true,
      });
      assertDenseNonNullRelics(noAward.relics);
      expect(noAward.relics).toEqual([]);
    });

    it('normalizes null, non-array, dense-null, and sparse relics in resolveEliteTrialVictoryRewards', () => {
      const base = createRun(71203, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        eliteTrialMode: true,
      });
      const dungeonWithTrial = {
        ...base.dungeon,
        eliteTrials: [
          {
            id: 'trial_r71',
            kind: 'iron_gauntlet' as const,
            rewardKind: 'rare_relic' as const,
            pos: base.dungeon.playerPos,
            resolved: false,
          },
        ],
      };

      const badInputs: readonly { readonly label: string; readonly value: unknown; readonly expectHeld: boolean }[] =
        [
          { label: 'null', value: null, expectHeld: false },
          { label: 'number', value: 99, expectHeld: false },
          { label: 'dense null', value: [null, existingRelic], expectHeld: true },
          { label: 'sparse hole', value: makeSparseRelics(existingRelic), expectHeld: true },
        ];

      for (const tc of badInputs) {
        const events: SimEvent[] = [];
        const res = resolveEliteTrialVictoryRewards({
          battle: {
            eliteTrialId: 'trial_r71',
            eliteTrialKind: 'iron_gauntlet',
            eliteTrialRewardKind: 'rare_relic',
          },
          seed: base.seed,
          floor: 2,
          floorHostility: 10,
          dungeon: dungeonWithTrial,
          party: base.party,
          relics: tc.value as unknown as readonly RelicInstance[],
          events,
          content: CONTENT_PACK,
          floorThemeMode: false,
        });
        assertDenseNonNullRelics(res.relics);
        expect(res.relics.length, tc.label).toBe(tc.expectHeld ? 2 : 1);
        if (tc.expectHeld) {
          expect(res.relics[0]!.id).toBe(existingRelic.id);
          expect(res.relics[1]!.id).not.toBe(existingRelic.id);
        }
      }
    });
  });

  describe('[R71-3][P1] POI list non-array & malformed pos guards', () => {
    it('safely ignores non-array POI lists and malformed node.pos in vault, altar, elite trial, and sanctuary handlers', () => {
      const base = createRun(71301, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        vaultMode: true,
        altarMode: true,
        eliteTrialMode: true,
        sanctuaryMode: true,
      });

      // Vault: non-array & null/non-integer pos
      for (const badVaults of [
        { v: 1 },
        42,
        [{ id: 'v_bad', opened: false, alertRadius: 4, pos: null }],
        [{ id: 'v_bad', opened: false, alertRadius: 4, pos: { x: Number.NaN, y: 1 } }],
      ] as const) {
        const res = step(
          {
            ...base,
            pendingVaultId: 'v_bad',
            dungeon: { ...base.dungeon, vaults: badVaults as unknown as RunState['dungeon']['vaults'] },
          },
          { type: 'choose_vault', choice: 'leave' },
          CONTENT_PACK,
        );
        expect(res.lastEvents).toEqual([
          { type: 'action_ignored', inputType: 'choose_vault', reason: 'vault_not_found' },
        ]);
      }

      // Altar: non-array & null/non-integer pos
      for (const badAltars of [
        { a: 1 },
        42,
        [{ id: 'a_bad', kind: 'vitality_pact', hpCostPct: 20, used: false, pos: null }],
        [{ id: 'a_bad', kind: 'vitality_pact', hpCostPct: 20, used: false, pos: { x: 1.5, y: 2 } }],
      ] as const) {
        const res = step(
          {
            ...base,
            pendingAltarId: 'a_bad',
            dungeon: { ...base.dungeon, altars: badAltars as unknown as RunState['dungeon']['altars'] },
          },
          { type: 'choose_altar', choice: 'leave' },
          CONTENT_PACK,
        );
        expect(res.lastEvents).toEqual([
          { type: 'action_ignored', inputType: 'choose_altar', reason: 'altar_not_found' },
        ]);
      }

      // Elite trial: non-array & null/non-integer pos
      for (const badTrials of [
        { t: 1 },
        42,
        [{ id: 't_bad', kind: 'iron_gauntlet', rewardKind: 'rare_relic', resolved: false, pos: null }],
        [
          {
            id: 't_bad',
            kind: 'iron_gauntlet',
            rewardKind: 'rare_relic',
            resolved: false,
            pos: { x: Number.POSITIVE_INFINITY, y: 1 },
          },
        ],
      ] as const) {
        const res = step(
          {
            ...base,
            pendingEliteTrialId: 't_bad',
            dungeon: {
              ...base.dungeon,
              eliteTrials: badTrials as unknown as RunState['dungeon']['eliteTrials'],
            },
          },
          { type: 'choose_elite_trial', choice: 'leave' },
          CONTENT_PACK,
        );
        expect(res.lastEvents).toEqual([
          {
            type: 'action_ignored',
            inputType: 'choose_elite_trial',
            reason: 'elite_trial_not_found',
          },
        ]);
      }

      // Sanctuary: non-array & null/non-integer pos
      for (const badSanctuaries of [
        { s: 1 },
        42,
        [{ id: 's_bad', used: false, pos: null }],
        [{ id: 's_bad', used: false, pos: { x: Number.NaN, y: 0 } }],
      ] as const) {
        const res = step(
          {
            ...base,
            pendingSanctuaryId: 's_bad',
            dungeon: {
              ...base.dungeon,
              sanctuaries: badSanctuaries as unknown as RunState['dungeon']['sanctuaries'],
            },
          },
          { type: 'choose_sanctuary', choice: 'leave' },
          CONTENT_PACK,
        );
        expect(res.lastEvents).toEqual([
          {
            type: 'action_ignored',
            inputType: 'choose_sanctuary',
            reason: 'sanctuary_not_found',
          },
        ]);
      }
    });

    it('guards non-array POI collections in handleChooseAltar sight_pact reveal loops', () => {
      const base = createRun(71302, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        sanctuaryMode: true,
        vaultMode: true,
        altarMode: true,
        eliteTrialMode: true,
        secretRoomMode: true,
      });
      const sightState: RunState = {
        ...base,
        pendingAltarId: 'altar_sight_r71',
        dungeon: {
          ...base.dungeon,
          altars: [
            {
              id: 'altar_sight_r71',
              kind: 'sight_pact',
              pos: base.dungeon.playerPos,
              hpCostPct: 15,
              used: false,
            },
            null as unknown as NonNullable<RunState['dungeon']['altars']>[number],
          ],
          shrines: { bad: true } as unknown as RunState['dungeon']['shrines'],
          sanctuaries: 42 as unknown as RunState['dungeon']['sanctuaries'],
          vaults: { bad: true } as unknown as RunState['dungeon']['vaults'],
          eliteTrials: 'not-array' as unknown as RunState['dungeon']['eliteTrials'],
          secretRooms: 99 as unknown as RunState['dungeon']['secretRooms'],
        },
      };

      const res = step(sightState, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
      expect(
        res.lastEvents.some(
          (e) => e.type === 'altar_resolved' && e.kind === 'sight_pact' && e.choice === 'offer',
        ),
      ).toBe(true);
    });

    it('guards non-array dungeon.eliteTrials in resolveEliteTrialVictoryRewards', () => {
      const base = createRun(71303, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        eliteTrialMode: true,
      });

      for (const badTrials of [{ bad: 1 }, 42, 'oops'] as const) {
        const events: SimEvent[] = [];
        const res = resolveEliteTrialVictoryRewards({
          battle: {
            eliteTrialId: 'trial_non_array',
            eliteTrialKind: 'iron_gauntlet',
            eliteTrialRewardKind: 'high_bond_sigil',
          },
          seed: base.seed,
          floor: 2,
          floorHostility: 20,
          dungeon: {
            ...base.dungeon,
            eliteTrials: badTrials as unknown as RunState['dungeon']['eliteTrials'],
          },
          party: base.party,
          relics: base.relics,
          events,
          content: CONTENT_PACK,
          floorThemeMode: false,
        });
        expect(res.floorHostility).toBe(5);
        expect(events.some((e) => e.type === 'elite_trial_resolved')).toBe(true);
      }
    });
  });

  describe('[R71-4][P1] advanceFloorThemeStep & non-finite floorHostility sanitization', () => {
    it('guards non-object/null/array floorTheme and malformed corrodeTide in advanceFloorThemeStep', () => {
      const base = createRun(71401, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        floorThemeMode: true,
      });
      const expectedTiles = base.dungeon.width * base.dungeon.height;

      for (const badTheme of [null, 42, 'corrode_tide', []] as const) {
        const next = step(
          { ...base, floorTheme: badTheme as unknown as RunState['floorTheme'] },
          { type: 'wait' },
          CONTENT_PACK,
        );
        expect(next.tick).toBe(base.tick + 1);
      }

      const badTides: readonly unknown[] = [
        null,
        42,
        [],
        { period: 4, turn: 1, phase: 'calm', floodedMask: null },
        { period: 4, turn: 1, phase: 'calm', floodedMask: { length: expectedTiles } },
        {
          period: Number.POSITIVE_INFINITY,
          turn: 1,
          phase: 'calm',
          floodedMask: new Array<boolean>(expectedTiles).fill(false),
        },
        {
          period: Number.NaN,
          turn: 1,
          phase: 'calm',
          floodedMask: new Array<boolean>(expectedTiles).fill(false),
        },
      ];
      for (const badTide of badTides) {
        const next = step(
          {
            ...base,
            floorTheme: {
              ruleId: 'corrode_tide',
              turn: 1,
              corrodeTide: badTide as unknown as NonNullable<
                RunState['floorTheme']
              >['corrodeTide'],
            },
          },
          { type: 'wait' },
          CONTENT_PACK,
        );
        expect(next.floorTheme?.corrodeTide).toBeDefined();
        expect(Array.isArray(next.floorTheme?.corrodeTide?.floodedMask)).toBe(true);
        expect(next.floorTheme?.corrodeTide?.floodedMask.length).toBe(expectedTiles);
        expect(() => stateHash(next)).not.toThrow();
      }
    });

    it('normalizes non-finite floorHostility to 0 so stateHash(next) never throws, while preserving finite negative & positive values', () => {
      const base = createRun(71402, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        sanctuaryMode: true,
      });

      for (const badHostility of [
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        'corrupt',
      ] as const) {
        const next = step(
          { ...base, floorHostility: badHostility as unknown as number },
          { type: 'wait' },
          CONTENT_PACK,
        );
        expect(next.floorHostility).toBe(0);
        expect(() => stateHash(next)).not.toThrow();
      }

      // Sanctuary meditate with NaN floorHostility also emits finite hostilityDelta & hashable state.
      const sanctuaryPending: RunState = {
        ...base,
        floorHostility: Number.NaN,
        pendingSanctuaryId: 's_nan',
        dungeon: {
          ...base.dungeon,
          sanctuaries: [{ id: 's_nan', pos: base.dungeon.playerPos, used: false }],
        },
      };
      const afterMeditate = step(
        sanctuaryPending,
        { type: 'choose_sanctuary', choice: 'meditate' },
        CONTENT_PACK,
      );
      expect(Number.isFinite(afterMeditate.floorHostility)).toBe(true);
      expect(() => stateHash(afterMeditate)).not.toThrow();

      // Vault plunder with NaN floorHostility also emits finite hostilityDelta & hashable state.
      const vaultPending: RunState = {
        ...base,
        vaultMode: true,
        floorHostility: Number.NaN,
        pendingVaultId: 'v_nan',
        dungeon: {
          ...base.dungeon,
          vaults: [{ id: 'v_nan', pos: base.dungeon.playerPos, opened: false, alertRadius: 4 }],
        },
      };
      const afterPlunder = step(
        vaultPending,
        { type: 'choose_vault', choice: 'plunder' },
        CONTENT_PACK,
      );
      expect(Number.isFinite(afterPlunder.floorHostility)).toBe(true);
      expect(() => stateHash(afterPlunder)).not.toThrow();

      // Positive control: finite negative and positive floorHostility stay 100% untouched.
      const negNext = step({ ...base, floorHostility: -5 }, { type: 'wait' }, CONTENT_PACK);
      expect(negNext.floorHostility).toBe(-5);
      const posNext = step({ ...base, floorHostility: 17 }, { type: 'wait' }, CONTENT_PACK);
      expect(posNext.floorHostility).toBe(17);
    });
  });

  describe('[R71-8][P2] save validation rejects contradictory lastEvents without false rejections', () => {
    it('rejects self-transition phase_changed, self-switch active_switched, non-zero leave/unknown sanctuary_resolved, and mismatched floor_descended', () => {
      const storage = createMemoryStorage();
      const base = createRun(71801, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        sanctuaryMode: true,
      });
      const floor2 = descendToFloor(base, 2);
      const realSanctuary = floor2.dungeon.sanctuaries![0]!;

      const invalidCases: readonly { readonly label: string; readonly state: RunState }[] = [
        {
          label: 'phase_changed explore -> explore',
          state: {
            ...floor2,
            lastEvents: [{ type: 'phase_changed', from: 'explore', to: 'explore' }],
          },
        },
        {
          label: 'active_switched 0 -> 0',
          state: {
            ...floor2,
            lastEvents: [{ type: 'active_switched', fromIndex: 0, toIndex: 0 }],
          },
        },
        {
          label: 'active_switched 1 -> 1',
          state: {
            ...floor2,
            lastEvents: [{ type: 'active_switched', fromIndex: 1, toIndex: 1 }],
          },
        },
        {
          label: 'sanctuary_resolved leave with positive hostilityDelta',
          state: {
            ...floor2,
            lastEvents: [
              {
                type: 'sanctuary_resolved',
                sanctuaryId: realSanctuary.id,
                choice: 'leave',
                hostilityDelta: 10,
              },
            ],
          },
        },
        {
          label: 'sanctuary_resolved leave with negative hostilityDelta',
          state: {
            ...floor2,
            lastEvents: [
              {
                type: 'sanctuary_resolved',
                sanctuaryId: realSanctuary.id,
                choice: 'leave',
                hostilityDelta: -5,
              },
            ],
          },
        },
        {
          label: 'sanctuary_resolved with non-existent sanctuaryId',
          state: {
            ...floor2,
            lastEvents: [
              {
                type: 'sanctuary_resolved',
                sanctuaryId: 'sanctuary_phantom_999',
                choice: 'leave',
                hostilityDelta: 0,
              },
            ],
          },
        },
        {
          label: 'sanctuary_resolved when sanctuaryMode is omitted',
          state: (() => {
            const noSanct = createRun(71899, {
              starterParty: [{ speciesId: 'echo_eave' }],
              content: CONTENT_PACK,
              maxFloors: 5,
            });
            return {
              ...noSanct,
              lastEvents: [
                {
                  type: 'sanctuary_resolved',
                  sanctuaryId: 's_ghost',
                  choice: 'leave',
                  hostilityDelta: 0,
                },
              ],
            };
          })(),
        },
        {
          label: 'floor_descended with floor > state.floor',
          state: {
            ...floor2,
            lastEvents: [{ type: 'floor_descended', floor: 3, isBossFloor: false }],
          },
        },
        {
          label: 'floor_descended with floor < state.floor',
          state: {
            ...floor2,
            lastEvents: [{ type: 'floor_descended', floor: 1, isBossFloor: false }],
          },
        },
      ];

      for (const tc of invalidCases) {
        expect(writeSignedSave(storage, tc.state), tc.label).toEqual({
          status: 'corrupted',
          reason: 'invalid_run_fields',
        });
      }

      // Positive controls: legitimate events round-trip cleanly with exact stateHash.
      const validDescendLoad = loadRunSave(
        (() => {
          const s = createMemoryStorage();
          expect(saveRunState(floor2, s).ok).toBe(true);
          return s;
        })(),
      );
      expect(validDescendLoad.status).toBe('ok');

      const switched = step(floor2, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      expect(switched.lastEvents).toEqual([{ type: 'active_switched', fromIndex: 0, toIndex: 1 }]);
      expect(saveRunState(switched, storage).ok).toBe(true);
      expect(loadRunSave(storage).status).toBe('ok');

      // Real sanctuary leave & kindle round-trips across multiple seeds
      for (const seed of [71802, 71803, 71804]) {
        const s = createMemoryStorage();
        const run = createRun(seed, {
          starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
          content: CONTENT_PACK,
          maxFloors: 5,
          sanctuaryMode: true,
        });
        expect(saveRunState(run, s).ok).toBe(true);
        expect(loadRunSave(s).status).toBe('ok');

        const f2 = descendToFloor(run, 2);
        expect(saveRunState(f2, s).ok).toBe(true);
        const f2Loaded = loadRunSave(s);
        expect(f2Loaded.status).toBe('ok');

        const sanct = f2.dungeon.sanctuaries![0]!;
        const { from, dir } = findAdjacentMove(f2.dungeon, sanct.pos);
        const prep = updateFloorVisibility({
          ...f2.dungeon,
          playerPos: from,
          encounters: f2.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        });
        const entered = step({ ...f2, dungeon: prep }, { type: 'move', dir }, CONTENT_PACK);
        expect(entered.pendingSanctuaryId).toBe(sanct.id);
        expect(saveRunState(entered, s).ok).toBe(true);
        expect(loadRunSave(s).status).toBe('ok');

        const left = step(entered, { type: 'choose_sanctuary', choice: 'leave' }, CONTENT_PACK);
        expect(saveRunState(left, s).ok).toBe(true);
        const leftLoaded = loadRunSave(s);
        expect(leftLoaded.status).toBe('ok');
        if (leftLoaded.status === 'ok') {
          expect(stateHash(leftLoaded.data.state)).toBe(stateHash(left));
        }

        const kindled = step(
          entered,
          { type: 'choose_sanctuary', choice: 'kindle' },
          CONTENT_PACK,
        );
        expect(saveRunState(kindled, s).ok).toBe(true);
        expect(loadRunSave(s).status).toBe('ok');

        const inBattle = enterFirstBattle(seed);
        expect(saveRunState(inBattle, s).ok).toBe(true);
        expect(loadRunSave(s).status).toBe('ok');
      }
    });
  });
});
