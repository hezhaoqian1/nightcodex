import { describe, expect, it } from 'vitest';
import {
  advanceEncounters,
  alertEncountersNear,
  findPath,
  generateDungeonFloor,
  markAltarUsed,
  markEliteTrialResolved,
  markEncounterResolved,
  markSanctuaryUsed,
  markShrineClaimed,
  markTrapDisarmed,
  markTrapTriggered,
  markVaultOpened,
  movePlayer,
  renderDungeonAscii,
  updateFloorVisibility,
} from '../src/sim/dungeon';
import type {
  AltarNode,
  DungeonFloor,
  DungeonRng,
  EliteTrialNode,
  EncounterNode,
  FindPathOptions,
  Point,
  Room,
  SanctuaryNode,
  SecretRoomNode,
  ShrineNode,
  TileKind,
  TrapNode,
  VaultNode,
} from '../src/sim/dungeon';

function createTestRng(seed: number): DungeonRng {
  let state = seed >>> 0;
  const nextUint32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  return {
    nextFloat(): number {
      return nextUint32() / 0x100000000;
    },
    nextInt(min: number, maxInclusive: number): number {
      if (maxInclusive <= min) return min;
      const span = maxInclusive - min + 1;
      return min + (nextUint32() % span);
    },
  };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function makeSyntheticFloor(
  rows: readonly string[],
  playerPos: Point,
  overrides: {
    readonly floorIndex?: number;
    readonly isBossFloor?: boolean;
    readonly stairsUnlocked?: boolean;
    readonly visionRadius?: number;
    readonly rooms?: readonly Room[];
    readonly encounters?: readonly EncounterNode[];
    readonly shrines?: readonly ShrineNode[];
    readonly sanctuaries?: readonly SanctuaryNode[];
    readonly vaults?: readonly VaultNode[];
    readonly altars?: readonly AltarNode[];
    readonly eliteTrials?: readonly EliteTrialNode[];
    readonly traps?: readonly TrapNode[];
  } = {},
): DungeonFloor {
  const height = rows.length;
  const firstRow = rows[0] ?? '';
  const width = firstRow.length;
  const tiles: TileKind[] = [];
  let stairsPos: Point = { x: Math.max(1, width - 2), y: Math.max(1, height - 2) };

  for (let y = 0; y < height; y++) {
    const row = rows[y] ?? '';
    for (let x = 0; x < width; x++) {
      const ch = row[x];
      if (ch === '#') {
        tiles.push('wall');
      } else if (ch === ',') {
        tiles.push('corridor');
      } else if (ch === '>') {
        tiles.push('stairs_down');
        stairsPos = { x, y };
      } else {
        tiles.push('floor');
      }
    }
  }

  const total = width * height;
  const base: DungeonFloor = {
    width,
    height,
    floorIndex: overrides.floorIndex ?? 1,
    isBossFloor: overrides.isBossFloor ?? false,
    stairsUnlocked: overrides.stairsUnlocked ?? true,
    tiles,
    rooms: overrides.rooms ?? [
      {
        id: 0,
        x: 1,
        y: 1,
        width: Math.max(1, width - 2),
        height: Math.max(1, height - 2),
        center: { x: Math.floor(width / 2), y: Math.floor(height / 2) },
        kind: 'spawn',
      },
    ],
    playerPos,
    stairsPos,
    encounters: overrides.encounters ?? [],
    shrines: overrides.shrines ?? [],
    ...(overrides.sanctuaries !== undefined ? { sanctuaries: overrides.sanctuaries } : {}),
    ...(overrides.vaults !== undefined ? { vaults: overrides.vaults } : {}),
    ...(overrides.altars !== undefined ? { altars: overrides.altars } : {}),
    ...(overrides.eliteTrials !== undefined ? { eliteTrials: overrides.eliteTrials } : {}),
    ...(overrides.traps !== undefined ? { traps: overrides.traps } : {}),
    visionRadius: overrides.visionRadius ?? 7,
    visible: new Array<boolean>(total).fill(false),
    explored: new Array<boolean>(total).fill(false),
  };

  return updateFloorVisibility(base);
}

function makeEncounter(overrides: Partial<EncounterNode> = {}): EncounterNode {
  return {
    id: overrides.id ?? 'enc_1',
    speciesId: overrides.speciesId ?? 'wild_corrode_01',
    pos: overrides.pos ?? { x: 2, y: 1 },
    tier: overrides.tier ?? 'common',
    aiState: overrides.aiState ?? 'idle',
    aggroRadius: overrides.aggroRadius ?? 5,
    resolved: overrides.resolved ?? false,
  };
}

function makeShrine(overrides: Partial<ShrineNode> = {}): ShrineNode {
  return {
    id: overrides.id ?? 'shrine_1',
    pos: overrides.pos ?? { x: 2, y: 1 },
    claimed: overrides.claimed ?? false,
  };
}

function makeSanctuary(overrides: Partial<SanctuaryNode> = {}): SanctuaryNode {
  return {
    id: overrides.id ?? 'sanctuary_1',
    pos: overrides.pos ?? { x: 2, y: 1 },
    used: overrides.used ?? false,
  };
}

function makeVault(overrides: Partial<VaultNode> = {}): VaultNode {
  return {
    id: overrides.id ?? 'vault_1',
    pos: overrides.pos ?? { x: 2, y: 1 },
    opened: overrides.opened ?? false,
    alertRadius: overrides.alertRadius ?? 6,
  };
}

function makeAltar(overrides: Partial<AltarNode> = {}): AltarNode {
  return {
    id: overrides.id ?? 'altar_1',
    pos: overrides.pos ?? { x: 2, y: 1 },
    kind: overrides.kind ?? 'vitality_pact',
    used: overrides.used ?? false,
    hpCostPct: overrides.hpCostPct ?? 20,
  };
}

function makeEliteTrial(overrides: Partial<EliteTrialNode> = {}): EliteTrialNode {
  return {
    id: overrides.id ?? 'trial_1',
    pos: overrides.pos ?? { x: 2, y: 1 },
    kind: overrides.kind ?? 'iron_gauntlet',
    rewardKind: overrides.rewardKind ?? 'rare_relic',
    resolved: overrides.resolved ?? false,
  };
}

function makeTrap(overrides: Partial<TrapNode> = {}): TrapNode {
  return {
    id: overrides.id ?? 'trap_1',
    pos: overrides.pos ?? { x: 2, y: 1 },
    kind: overrides.kind ?? 'spike_plate',
    triggered: overrides.triggered ?? false,
    disarmed: overrides.disarmed ?? false,
    visible: overrides.visible ?? true,
  };
}

function makeSparseWithEntry<T>(entry: T): readonly T[] {
  const arr = new Array<T>(2);
  arr[1] = entry;
  return arr;
}

describe('Finding 2: movePlayer trap softlock prevention & malformed entity array hardening', () => {
  it('breaks the infinite trap-trigger softlock by ignoring corrupted non-boolean trap flags that markTrapTriggered rejects', () => {
    const base = makeSyntheticFloor(['######', '#.,,.#', '######'], { x: 1, y: 1 });
    const corruptedTraps: readonly Record<string, unknown>[] = [
      { id: 'bad_trig_undef', pos: { x: 2, y: 1 }, kind: 'spike_plate', triggered: undefined, disarmed: false, visible: true },
      { id: 'bad_disarm_undef', pos: { x: 2, y: 1 }, kind: 'spike_plate', triggered: false, disarmed: undefined, visible: true },
      { id: 'bad_both_undef', pos: { x: 2, y: 1 }, kind: 'spike_plate', visible: true },
      { id: 'bad_zero_empty', pos: { x: 2, y: 1 }, kind: 'spike_plate', triggered: 0, disarmed: '', visible: true },
      { id: 'bad_null_flags', pos: { x: 2, y: 1 }, kind: 'spike_plate', triggered: null, disarmed: null, visible: true },
      { id: 'bad_empty_zero', pos: { x: 2, y: 1 }, kind: 'spike_plate', triggered: '', disarmed: 0, visible: true },
    ];

    for (const badTrap of corruptedTraps) {
      const floor = deepFreeze({
        ...base,
        traps: [badTrap as unknown as TrapNode],
      });
      const trapId = String(badTrap['id']);
      // markTrapTriggered fails closed on non-boolean triggered/disarmed flags
      expect(markTrapTriggered(floor, trapId)).toBe(floor);
      // movePlayer must also fail closed so the player never enters an infinite trigger loop
      const res = movePlayer(floor, 'right');
      expect(res.moved).toBe(true);
      expect(res.outcome).toBe('moved');
      expect(res.trapId).toBeUndefined();
      expect(res.floor.playerPos).toEqual({ x: 2, y: 1 });
    }

    // Valid trap still triggers once and is cleanly consumed by markTrapTriggered
    const validFloor = deepFreeze({
      ...base,
      traps: [makeTrap({ id: 'valid_trap', pos: { x: 2, y: 1 } })],
    });
    const firstStep = movePlayer(validFloor, 'right');
    expect(firstStep.moved).toBe(true);
    expect(firstStep.outcome).toBe('trap');
    expect(firstStep.trapId).toBe('valid_trap');
    const consumed = markTrapTriggered(firstStep.floor, 'valid_trap');
    expect(consumed.traps?.[0]?.triggered).toBe(true);
    const stepBack = movePlayer(consumed, 'left').floor;
    const secondStep = movePlayer(stepBack, 'right');
    expect(secondStep.moved).toBe(true);
    expect(secondStep.outcome).toBe('moved');
    expect(secondStep.trapId).toBeUndefined();
  });

  it('survives malformed traps arrays (non-array, null, sparse, missing pos, array entry, non-string id) and still triggers valid traps after bad entries', () => {
    const base = makeSyntheticFloor(['######', '#.,,.#', '######'], { x: 1, y: 1 });
    const arrayTrap = Object.assign([], {
      id: 'arr_trap',
      pos: { x: 2, y: 1 },
      triggered: false,
      disarmed: false,
      visible: true,
    });
    const arrayPosTrap = {
      id: 'arr_pos_trap',
      pos: Object.assign([2, 1], { x: 2, y: 1 }),
      triggered: false,
      disarmed: false,
      visible: true,
    };

    const badTrapContainers: readonly unknown[] = [
      {},
      null,
      42,
      [null],
      [undefined],
      new Array<TrapNode>(2),
      [{ id: 'no_pos', triggered: false, disarmed: false }],
      [{ id: 'null_pos', pos: null, triggered: false, disarmed: false }],
      [{ id: 123, pos: { x: 2, y: 1 }, triggered: false, disarmed: false }],
      [arrayTrap],
      [arrayPosTrap],
    ];

    for (const container of badTrapContainers) {
      const floor = {
        ...base,
        traps: container as unknown as readonly TrapNode[],
      };
      const res = movePlayer(floor, 'right');
      expect(res.moved).toBe(true);
      expect(res.outcome).toBe('moved');
      expect(res.trapId).toBeUndefined();
    }

    // Sparse array and leading-null array still trigger the valid trap cleanly
    const validTrap = makeTrap({ id: 'trap_after_bad', pos: { x: 2, y: 1 } });
    for (const mixed of [
      makeSparseWithEntry(validTrap),
      [null as unknown as TrapNode, arrayTrap as unknown as TrapNode, validTrap],
    ]) {
      const floor = { ...base, traps: mixed };
      const res = movePlayer(floor, 'right');
      expect(res.moved).toBe(true);
      expect(res.outcome).toBe('trap');
      expect(res.trapId).toBe('trap_after_bad');
    }
  });

  it('hardens movePlayer against malformed containers, null/sparse/array entries, missing pos, non-string id, and non-boolean state across encounters, shrines, sanctuaries, vaults, and altars', () => {
    const base = makeSyntheticFloor(['######', '#....#', '######'], { x: 1, y: 1 });

    type EntitySpec = {
      readonly key: 'encounters' | 'shrines' | 'sanctuaries' | 'vaults' | 'altars';
      readonly flag: 'resolved' | 'claimed' | 'used' | 'opened';
      readonly expectedOutcome: 'encounter' | 'shrine' | 'sanctuary' | 'vault' | 'altar';
      readonly idField: 'encounterId' | 'shrineId' | 'sanctuaryId' | 'vaultId' | 'altarId';
      readonly expectedMoved: boolean;
      readonly makeValid: () => EncounterNode | ShrineNode | SanctuaryNode | VaultNode | AltarNode;
    };

    const specs: readonly EntitySpec[] = [
      {
        key: 'encounters',
        flag: 'resolved',
        expectedOutcome: 'encounter',
        idField: 'encounterId',
        expectedMoved: false,
        makeValid: () => makeEncounter({ id: 'e_ok', pos: { x: 2, y: 1 } }),
      },
      {
        key: 'shrines',
        flag: 'claimed',
        expectedOutcome: 'shrine',
        idField: 'shrineId',
        expectedMoved: true,
        makeValid: () => makeShrine({ id: 'sh_ok', pos: { x: 2, y: 1 } }),
      },
      {
        key: 'sanctuaries',
        flag: 'used',
        expectedOutcome: 'sanctuary',
        idField: 'sanctuaryId',
        expectedMoved: true,
        makeValid: () => makeSanctuary({ id: 'sa_ok', pos: { x: 2, y: 1 } }),
      },
      {
        key: 'vaults',
        flag: 'opened',
        expectedOutcome: 'vault',
        idField: 'vaultId',
        expectedMoved: true,
        makeValid: () => makeVault({ id: 'va_ok', pos: { x: 2, y: 1 } }),
      },
      {
        key: 'altars',
        flag: 'used',
        expectedOutcome: 'altar',
        idField: 'altarId',
        expectedMoved: true,
        makeValid: () => makeAltar({ id: 'al_ok', pos: { x: 2, y: 1 } }),
      },
    ];

    for (const spec of specs) {
      const arrayEntry = Object.assign([], {
        id: 'arr_entry',
        pos: { x: 2, y: 1 },
        [spec.flag]: false,
      });
      const arrayPosEntry = {
        id: 'arr_pos',
        pos: Object.assign([2, 1], { x: 2, y: 1 }),
        [spec.flag]: false,
      };

      const badContainers: readonly unknown[] = [
        {},
        null,
        undefined,
        42,
        [null],
        [undefined],
        new Array(2),
        [{ id: 'missing_pos', [spec.flag]: false }],
        [{ id: 'null_pos', pos: null, [spec.flag]: false }],
        [{ id: 999, pos: { x: 2, y: 1 }, [spec.flag]: false }],
        [{ pos: { x: 2, y: 1 }, [spec.flag]: false }],
        [{ id: 'undef_flag', pos: { x: 2, y: 1 } }],
        [{ id: 'zero_flag', pos: { x: 2, y: 1 }, [spec.flag]: 0 }],
        [{ id: 'empty_str_flag', pos: { x: 2, y: 1 }, [spec.flag]: '' }],
        [{ id: 'null_flag', pos: { x: 2, y: 1 }, [spec.flag]: null }],
        [arrayEntry],
        [arrayPosEntry],
      ];

      for (const bad of badContainers) {
        const floor = {
          ...base,
          [spec.key]: bad,
        } as unknown as DungeonFloor;
        const res = movePlayer(floor, 'right');
        expect(res.moved, `${spec.key} malformed container should allow plain move`).toBe(true);
        expect(res.outcome, `${spec.key} malformed container should yield moved`).toBe('moved');
        expect(res[spec.idField]).toBeUndefined();
      }

      // Valid entry following null / sparse hole / malformed entry still triggers properly
      const valid = spec.makeValid();
      const mixedSparse = makeSparseWithEntry(valid);
      const mixedNull = [null, { id: 'bad', pos: null, [spec.flag]: false }, valid];
      for (const list of [mixedSparse, mixedNull]) {
        const floor = {
          ...base,
          [spec.key]: list,
        } as unknown as DungeonFloor;
        const res = movePlayer(floor, 'right');
        expect(res.moved).toBe(spec.expectedMoved);
        expect(res.outcome).toBe(spec.expectedOutcome);
        expect(res[spec.idField]).toBe(valid.id);
      }
    }
  });
});

describe('Finding 2: mark* helpers malformed & non-boolean fail-closed hardening', () => {
  it('fails closed without throwing for non-object floor, non-string id, non-array lists, null/sparse/array entries, and non-boolean flags across all mark* helpers', () => {
    const base = makeSyntheticFloor(['######', '#....#', '######'], { x: 1, y: 1 });

    type MarkCase = {
      readonly name: string;
      readonly key: 'encounters' | 'shrines' | 'sanctuaries' | 'vaults' | 'altars' | 'eliteTrials';
      readonly flag: 'resolved' | 'claimed' | 'used' | 'opened';
      readonly fn: (floor: DungeonFloor, id: string) => DungeonFloor;
      readonly makeValid: (id: string) => Record<string, unknown>;
    };

    const cases: readonly MarkCase[] = [
      {
        name: 'markEncounterResolved',
        key: 'encounters',
        flag: 'resolved',
        fn: markEncounterResolved,
        makeValid: (id) => ({ ...makeEncounter({ id }) }),
      },
      {
        name: 'markShrineClaimed',
        key: 'shrines',
        flag: 'claimed',
        fn: markShrineClaimed,
        makeValid: (id) => ({ ...makeShrine({ id }) }),
      },
      {
        name: 'markSanctuaryUsed',
        key: 'sanctuaries',
        flag: 'used',
        fn: markSanctuaryUsed,
        makeValid: (id) => ({ ...makeSanctuary({ id }) }),
      },
      {
        name: 'markVaultOpened',
        key: 'vaults',
        flag: 'opened',
        fn: markVaultOpened,
        makeValid: (id) => ({ ...makeVault({ id }) }),
      },
      {
        name: 'markAltarUsed',
        key: 'altars',
        flag: 'used',
        fn: markAltarUsed,
        makeValid: (id) => ({ ...makeAltar({ id }) }),
      },
      {
        name: 'markEliteTrialResolved',
        key: 'eliteTrials',
        flag: 'resolved',
        fn: markEliteTrialResolved,
        makeValid: (id) => ({ ...makeEliteTrial({ id }) }),
      },
    ];

    for (const c of cases) {
      // Non-object floors fail closed
      for (const badFloor of [null, undefined, 42, 'bad', []]) {
        const result = c.fn(badFloor as unknown as DungeonFloor, 'any_id');
        expect(result, `${c.name} bad floor`).toBe(badFloor);
      }

      // Non-string ids fail closed
      const validFloor = deepFreeze({
        ...base,
        [c.key]: [c.makeValid('target_1')],
      } as unknown as DungeonFloor);
      for (const badId of [undefined, null, 123, {}, []]) {
        expect(c.fn(validFloor, badId as unknown as string), `${c.name} bad id`).toBe(validFloor);
      }

      // Non-array entity containers fail closed
      for (const badList of [{}, null, undefined, 99, 'not_array']) {
        const floor = {
          ...base,
          [c.key]: badList,
        } as unknown as DungeonFloor;
        expect(c.fn(floor, 'target_1'), `${c.name} bad list`).toBe(floor);
      }

      // Corrupted non-boolean flags fail closed without mutating
      for (const badFlag of [undefined, null, 0, '', 'false', 1, 'true']) {
        const corrupted = {
          ...c.makeValid('corrupt_flag'),
          [c.flag]: badFlag,
        };
        const floor = deepFreeze({
          ...base,
          [c.key]: [corrupted],
        } as unknown as DungeonFloor);
        expect(c.fn(floor, 'corrupt_flag'), `${c.name} bad flag ${String(badFlag)}`).toBe(floor);
      }

      // Array entry mimicking object fails closed
      const arrayEntry = Object.assign([], c.makeValid('arr_id'));
      const arrFloor = deepFreeze({
        ...base,
        [c.key]: [arrayEntry],
      } as unknown as DungeonFloor);
      expect(c.fn(arrFloor, 'arr_id'), `${c.name} array entry`).toBe(arrFloor);

      // Leading null / sparse hole / malformed entries are skipped and valid target is updated cleanly without mutating frozen input
      const validTarget = c.makeValid('valid_after_null');
      const mixedFloor = deepFreeze({
        ...base,
        [c.key]: [null, 42, arrayEntry, validTarget],
      } as unknown as DungeonFloor);
      const updated = c.fn(mixedFloor, 'valid_after_null');
      expect(updated, `${c.name} mixed update`).not.toBe(mixedFloor);
      const updatedList = (updated as unknown as Record<string, readonly Record<string, unknown>[]>)[c.key];
      expect(updatedList?.[3]?.[c.flag]).toBe(true);
      // Idempotent second call
      expect(c.fn(deepFreeze(updated), 'valid_after_null')).toBe(updated);

      // Sparse array skips hole and updates valid target
      const sparseFloor = {
        ...base,
        [c.key]: makeSparseWithEntry(validTarget),
      } as unknown as DungeonFloor;
      const updatedSparse = c.fn(sparseFloor, 'valid_after_null');
      expect(updatedSparse).not.toBe(sparseFloor);
      const updatedSparseList = (updatedSparse as unknown as Record<string, readonly Record<string, unknown>[]>)[c.key];
      expect(updatedSparseList?.[1]?.[c.flag]).toBe(true);
    }
  });

  it('markEncounterResolved safely recomputes stairsUnlocked when encounters contains null or sparse entries alongside bosses', () => {
    const bossA = makeEncounter({ id: 'boss_a', tier: 'boss', pos: { x: 2, y: 1 } });
    const bossB = makeEncounter({ id: 'boss_b', tier: 'boss', pos: { x: 3, y: 1 } });
    const floor = deepFreeze({
      ...makeSyntheticFloor(['######', '#...>#', '######'], { x: 1, y: 1 }, {
        isBossFloor: true,
        stairsUnlocked: false,
      }),
      encounters: [null as unknown as EncounterNode, bossA, bossB],
    });

    const afterA = markEncounterResolved(floor, 'boss_a');
    expect(afterA.encounters[1]?.resolved).toBe(true);
    expect(afterA.stairsUnlocked).toBe(false);

    const afterB = markEncounterResolved(afterA, 'boss_b');
    expect(afterB.encounters[2]?.resolved).toBe(true);
    expect(afterB.stairsUnlocked).toBe(true);
  });

  it('prevents duplicate-ID trap softlock when a corrupted or already-spent trap precedes an active trap with the same id', () => {
    const base = makeSyntheticFloor(['######', '#.,,.#', '######'], { x: 1, y: 1 });
    const leadingVariants: readonly Record<string, unknown>[] = [
      { id: 'dup_trap', pos: { x: 4, y: 1 }, kind: 'spike_plate', triggered: undefined, disarmed: false, visible: true },
      { id: 'dup_trap', pos: { x: 4, y: 1 }, kind: 'spike_plate', triggered: true, disarmed: false, visible: true },
      { id: 'dup_trap', pos: { x: 4, y: 1 }, kind: 'spike_plate', triggered: false, disarmed: true, visible: true },
    ];

    for (const leading of leadingVariants) {
      const floor = deepFreeze({
        ...base,
        traps: [
          leading as unknown as TrapNode,
          makeTrap({ id: 'dup_trap', pos: { x: 2, y: 1 }, visible: true }),
        ],
      });

      const step1 = movePlayer(floor, 'right');
      expect(step1.moved).toBe(true);
      expect(step1.outcome).toBe('trap');
      expect(step1.trapId).toBe('dup_trap');

      // markTrapTriggered must consume the active trailing entry rather than stopping on the leading entry
      const triggered = markTrapTriggered(step1.floor, 'dup_trap');
      expect(triggered).not.toBe(step1.floor);
      expect(triggered.traps?.[1]?.triggered).toBe(true);
      expect(triggered.traps?.[1]?.visible).toBe(true);
      const back = movePlayer(triggered, 'left').floor;
      const step2 = movePlayer(back, 'right');
      expect(step2.outcome).toBe('moved');
      expect(step2.trapId).toBeUndefined();

      // markTrapDisarmed must likewise disarm the active trailing entry cleanly
      const disarmed = markTrapDisarmed(step1.floor, 'dup_trap');
      expect(disarmed).not.toBe(step1.floor);
      expect(disarmed.traps?.[1]?.disarmed).toBe(true);
      expect(disarmed.traps?.[1]?.visible).toBe(true);
      const back2 = movePlayer(disarmed, 'left').floor;
      expect(movePlayer(back2, 'right').outcome).toBe('moved');
    }
  });

  it('markEncounterResolved unlocks stairs when only an unresolvable non-string-id boss entry remains', () => {
    const validBoss = makeEncounter({ id: 'boss_real', tier: 'boss', pos: { x: 2, y: 1 } });
    const badIdBoss = {
      ...makeEncounter({ id: 'unused', tier: 'boss', pos: { x: 3, y: 1 } }),
      id: 999,
    } as unknown as EncounterNode;
    const floor = deepFreeze({
      ...makeSyntheticFloor(['######', '#...>#', '######'], { x: 1, y: 1 }, {
        isBossFloor: true,
        stairsUnlocked: false,
      }),
      encounters: [validBoss, badIdBoss],
    });

    const afterKill = markEncounterResolved(floor, 'boss_real');
    expect(afterKill.encounters[0]?.resolved).toBe(true);
    expect(afterKill.stairsUnlocked).toBe(true);
  });

  it('hardens advanceEncounters against malformed floor.visible, corrupted non-boolean resolved (preventing infinite trigger loop), non-string id, and non-number aggroRadius', () => {
    const base = makeSyntheticFloor(['########', '#......#', '########'], { x: 1, y: 1 });

    // 1. Malformed floor.visible must not throw TypeError on idle encounters
    const badVisFloor = deepFreeze({
      ...base,
      visible: null as unknown as readonly boolean[],
      encounters: [makeEncounter({ id: 'idle_1', pos: { x: 3, y: 1 }, aiState: 'idle' })],
    });
    expect(() => advanceEncounters(badVisFloor)).not.toThrow();
    const badVisRes = advanceEncounters(badVisFloor);
    expect(badVisRes.floor).toBe(badVisFloor);
    expect(badVisRes.triggeredEncounterId).toBeUndefined();

    // 2. Adjacent chasing encounter with non-boolean resolved must NOT trigger combat loop
    //    because markEncounterResolved refuses to resolve it
    for (const badResolved of [undefined, null, 0, '']) {
      const corruptChaser = {
        ...makeEncounter({ id: 'corrupt_chaser', pos: { x: 2, y: 1 }, aiState: 'chasing' }),
        resolved: badResolved,
      } as unknown as EncounterNode;
      const floor = deepFreeze({
        ...base,
        encounters: [corruptChaser],
      });
      expect(markEncounterResolved(floor, 'corrupt_chaser')).toBe(floor);
      const adv = advanceEncounters(floor);
      expect(adv.triggeredEncounterId).toBeUndefined();
      expect(adv.movedEncounters).toEqual([]);
      expect(adv.floor).toBe(floor);
    }

    // 3. Adjacent chasing encounter with non-string id must be skipped so later valid encounters still advance
    const badIdChaser = {
      ...makeEncounter({ id: 'x', pos: { x: 2, y: 1 }, aiState: 'chasing' }),
      id: undefined,
    } as unknown as EncounterNode;
    const validFollower = makeEncounter({ id: 'valid_follower', pos: { x: 5, y: 1 }, aiState: 'chasing' });
    const mixedFloor = deepFreeze({
      ...base,
      encounters: [badIdChaser, validFollower],
    });
    const mixedAdv = advanceEncounters(mixedFloor);
    expect(mixedAdv.triggeredEncounterId).toBeUndefined();
    expect(mixedAdv.movedEncounters).toEqual([
      {
        encounterId: 'valid_follower',
        from: { x: 5, y: 1 },
        to: { x: 4, y: 1 },
        aiState: 'chasing',
      },
    ]);

    // 4. Coerced non-number aggroRadius ('10', true) must not aggro an idle encounter
    for (const badRadius of ['10', true, null, undefined]) {
      const coercedIdle = {
        ...makeEncounter({ id: 'coerced_idle', pos: { x: 2, y: 1 }, aiState: 'idle' }),
        aggroRadius: badRadius,
      } as unknown as EncounterNode;
      const coercedFloor = deepFreeze({
        ...base,
        encounters: [coercedIdle],
      });
      const coercedAdv = advanceEncounters(coercedFloor);
      expect(coercedAdv.floor).toBe(coercedFloor);
      expect(coercedAdv.triggeredEncounterId).toBeUndefined();
    }
  });
});

describe('Finding 2: alertEncountersNear malformed encounters fail-closed hardening', () => {
  it('fails closed on non-object floor, non-array encounters, and skips null/sparse/malformed entries while alerting valid idle encounters', () => {
    const base = makeSyntheticFloor(['########', '#......#', '########'], { x: 1, y: 1 });

    // Non-object floor fails closed
    for (const badFloor of [null, undefined, [], 42]) {
      const res = alertEncountersNear(badFloor as unknown as DungeonFloor, { x: 1, y: 1 }, 5);
      expect(res.floor).toBe(badFloor);
      expect(res.alertedIds).toEqual([]);
    }

    // Non-array floor.encounters fails closed without throwing
    for (const badList of [{}, { length: 2 }, null, undefined, 'bad', 7]) {
      const floor = {
        ...base,
        encounters: badList as unknown as readonly EncounterNode[],
      };
      const res = alertEncountersNear(floor, { x: 1, y: 1 }, 5);
      expect(res.floor).toBe(floor);
      expect(res.alertedIds).toEqual([]);
    }

    // Malformed entries (null, sparse, primitive, array, missing/null/array/non-int pos, non-string id, non-boolean resolved)
    const arrayEnc = Object.assign([], makeEncounter({ id: 'arr_e', pos: { x: 3, y: 1 } }));
    const badEntries: readonly unknown[] = [
      null,
      undefined,
      42,
      arrayEnc,
      { id: 'no_pos', tier: 'common', aiState: 'idle', resolved: false },
      { id: 'null_pos', pos: null, tier: 'common', aiState: 'idle', resolved: false },
      { id: 'arr_pos', pos: Object.assign([3, 1], { x: 3, y: 1 }), tier: 'common', aiState: 'idle', resolved: false },
      { id: 'frac_pos', pos: { x: 2.5, y: 1 }, tier: 'common', aiState: 'idle', resolved: false },
      { id: 'nan_pos', pos: { x: Number.NaN, y: 1 }, tier: 'common', aiState: 'idle', resolved: false },
      { id: 'inf_pos', pos: { x: Number.POSITIVE_INFINITY, y: 1 }, tier: 'common', aiState: 'idle', resolved: false },
      { id: 123, pos: { x: 3, y: 1 }, tier: 'common', aiState: 'idle', resolved: false },
      { id: 'undef_res', pos: { x: 3, y: 1 }, tier: 'common', aiState: 'idle', resolved: undefined },
      { id: 'zero_res', pos: { x: 3, y: 1 }, tier: 'common', aiState: 'idle', resolved: 0 },
      { id: 'empty_res', pos: { x: 3, y: 1 }, tier: 'common', aiState: 'idle', resolved: '' },
    ];

    const allBadFloor = deepFreeze({
      ...base,
      encounters: badEntries as unknown as readonly EncounterNode[],
    });
    const badRes = alertEncountersNear(allBadFloor, { x: 1, y: 1 }, 5);
    expect(badRes.floor).toBe(allBadFloor);
    expect(badRes.alertedIds).toEqual([]);

    // Mixed array with leading malformed entries + valid idle encounter alerts only the valid entry
    const validEnc = makeEncounter({ id: 'enc_valid', pos: { x: 3, y: 1 }, aiState: 'idle' });
    const mixedFloor = deepFreeze({
      ...base,
      encounters: [...badEntries, validEnc] as unknown as readonly EncounterNode[],
    });
    const mixedRes = alertEncountersNear(mixedFloor, { x: 1, y: 1 }, 5);
    expect(mixedRes.alertedIds).toEqual(['enc_valid']);
    expect(mixedRes.floor).not.toBe(mixedFloor);
    expect(mixedRes.floor.encounters[badEntries.length]?.aiState).toBe('chasing');

    // Sparse array with valid idle encounter at index 1
    const sparseFloor = {
      ...base,
      encounters: makeSparseWithEntry(validEnc),
    };
    const sparseRes = alertEncountersNear(sparseFloor, { x: 1, y: 1 }, 5);
    expect(sparseRes.alertedIds).toEqual(['enc_valid']);
    expect(sparseRes.floor.encounters[1]?.aiState).toBe('chasing');
  });
});

describe('Finding 5: renderDungeonAscii Rest Sanctuary "H" rendering & malformed input hardening', () => {
  it('renders unused Rest Sanctuary as "H" in full mode and visible/explored fog mode, and hides it in hidden fog or once used', () => {
    const base = makeSyntheticFloor(
      [
        '############',
        '#.........>#',
        '############',
      ],
      { x: 1, y: 1 },
      {
        visionRadius: 2,
        sanctuaries: [makeSanctuary({ id: 'sanc_vis', pos: { x: 5, y: 1 } })],
      },
    );

    // Full mode renders 'H'
    expect(renderDungeonAscii(base, 'full').split('\n')[1]?.[5]).toBe('H');

    // Fog mode beyond visionRadius 2 hides sanctuary as ' '
    const fogHidden = renderDungeonAscii(base, 'fog');
    expect(fogHidden).not.toContain('H');
    expect(fogHidden.split('\n')[1]?.[5]).toBe(' ');

    // Move right twice to (3, 1): sanctuary at (5, 1) is visible -> 'H'
    let cur = movePlayer(base, 'right').floor;
    cur = movePlayer(cur, 'right').floor;
    expect(cur.visible[1 * cur.width + 5]).toBe(true);
    expect(renderDungeonAscii(cur, 'fog').split('\n')[1]?.[5]).toBe('H');

    // Move left back to (1, 1): sanctuary at (5, 1) is explored-but-not-visible -> 'H',
    // while explored-but-not-visible wall at (4, 0) renders as '+' (distinct from 'H')
    cur = movePlayer(cur, 'left').floor;
    cur = movePlayer(cur, 'left').floor;
    expect(cur.visible[1 * cur.width + 5]).toBe(false);
    expect(cur.explored[1 * cur.width + 5]).toBe(true);
    expect(cur.visible[0 * cur.width + 4]).toBe(false);
    expect(cur.explored[0 * cur.width + 4]).toBe(true);
    const fogExplored = renderDungeonAscii(cur, 'fog');
    expect(fogExplored.split('\n')[1]?.[5]).toBe('H');
    expect(fogExplored.split('\n')[0]?.[4]).toBe('+');

    // Once marked used, 'H' disappears in both explored fog (':') and full mode ('.')
    const used = markSanctuaryUsed(cur, 'sanc_vis');
    expect(renderDungeonAscii(used, 'fog').split('\n')[1]?.[5]).toBe(':');
    expect(renderDungeonAscii(used, 'full').split('\n')[1]?.[5]).toBe('.');
    expect(renderDungeonAscii(used, 'full')).not.toContain('H');
  });

  it('renders "H" on generated floors with includeSanctuary: true at every unused sanctuary tile', () => {
    let checkedSanctuaries = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const floor = generateDungeonFloor(createTestRng(seed * 997 + 31), {
        floorIndex: 2,
        includeSanctuary: true,
      });
      const lines = renderDungeonAscii(floor, 'full').split('\n');
      for (const sanc of floor.sanctuaries ?? []) {
        if (!sanc.used) {
          expect(lines[sanc.pos.y]?.[sanc.pos.x]).toBe('H');
          checkedSanctuaries++;
        }
      }
    }
    expect(checkedSanctuaries).toBeGreaterThan(0);
  });

  it('respects ASCII precedence for "H": @/E/X/! beat "H"; "H" beats ^/./, and stays visible in explored fog', () => {
    const floor = makeSyntheticFloor(
      [
        '###########',
        '#.....,,,>#',
        '###########',
      ],
      { x: 1, y: 1 },
      {
        encounters: [
          makeEncounter({ id: 'e0', pos: { x: 2, y: 1 }, tier: 'common' }),
          makeEncounter({ id: 'e1', pos: { x: 3, y: 1 }, tier: 'elite' }),
        ],
        shrines: [makeShrine({ id: 'sh0', pos: { x: 4, y: 1 } })],
        sanctuaries: [
          makeSanctuary({ id: 'sa_p', pos: { x: 1, y: 1 } }),
          makeSanctuary({ id: 'sa_e', pos: { x: 2, y: 1 } }),
          makeSanctuary({ id: 'sa_x', pos: { x: 3, y: 1 } }),
          makeSanctuary({ id: 'sa_sh', pos: { x: 4, y: 1 } }),
          makeSanctuary({ id: 'sa_floor', pos: { x: 5, y: 1 } }),
          makeSanctuary({ id: 'sa_corr', pos: { x: 6, y: 1 } }),
          makeSanctuary({ id: 'sa_trap', pos: { x: 7, y: 1 } }),
        ],
        traps: [makeTrap({ id: 't_7', pos: { x: 7, y: 1 }, visible: true })],
      },
    );

    const fullRow = renderDungeonAscii(floor, 'full').split('\n')[1] ?? '';
    expect(fullRow[1]).toBe('@');
    expect(fullRow[2]).toBe('E');
    expect(fullRow[3]).toBe('X');
    expect(fullRow[4]).toBe('!');
    expect(fullRow[5]).toBe('H');
    expect(fullRow[6]).toBe('H');
    expect(fullRow[7]).toBe('H');
    expect(fullRow[8]).toBe(',');
    expect(fullRow[9]).toBe('>');

    const exploredOnly: DungeonFloor = {
      ...floor,
      visible: floor.tiles.map(() => false),
      explored: floor.tiles.map(() => true),
    };
    const fogRow = renderDungeonAscii(exploredOnly, 'fog').split('\n')[1] ?? '';
    expect(fogRow[1]).toBe('H');
    expect(fogRow[2]).toBe('H');
    expect(fogRow[3]).toBe('H');
    expect(fogRow[4]).toBe('!');
    expect(fogRow[5]).toBe('H');
    expect(fogRow[6]).toBe('H');
    expect(fogRow[7]).toBe('H');
    expect(fogRow[8]).toBe(':');
    expect(fogRow[9]).toBe('>');
  });

  it('never crashes or renders phantom glyphs on malformed encounters, shrines, sanctuaries, vaults, altars, eliteTrials, traps, rooms, tiles, visible, explored, playerPos, or non-object floor', () => {
    const base = makeSyntheticFloor(['######', '#.,..#', '######'], { x: 1, y: 1 });

    // Non-object / invalid dimension floors return '' without throwing
    for (const badFloor of [
      null,
      undefined,
      42,
      [],
      { ...base, width: 0 },
      { ...base, height: -2 },
      { ...base, width: 3.5 },
      { ...base, height: Number.NaN },
    ]) {
      expect(() => renderDungeonAscii(badFloor as unknown as DungeonFloor, 'full')).not.toThrow();
      expect(() => renderDungeonAscii(badFloor as unknown as DungeonFloor, 'fog')).not.toThrow();
      expect(renderDungeonAscii(badFloor as unknown as DungeonFloor, 'full')).toBe('');
    }

    // Malformed tiles (null / non-array / wrong length / huge-dimension DoS) fail closed to ''
    for (const badTilesFloor of [
      { ...base, tiles: null },
      { ...base, tiles: {} },
      { ...base, tiles: ['wall'] },
      { ...base, width: 100, height: 100, tiles: [] },
      { ...base, width: 50000, height: 50000, tiles: null },
      { ...base, width: 50000, height: 50000, tiles: [] },
    ]) {
      expect(renderDungeonAscii(badTilesFloor as unknown as DungeonFloor, 'full')).toBe('');
      expect(renderDungeonAscii(badTilesFloor as unknown as DungeonFloor, 'fog')).toBe('');
    }

    // Valid tiles with malformed rooms, visible, explored, playerPos never crash
    const badStructuralFloor = {
      ...base,
      rooms: null,
      visible: {},
      explored: null,
      playerPos: null,
    } as unknown as DungeonFloor;
    expect(() => renderDungeonAscii(badStructuralFloor, 'full')).not.toThrow();
    expect(() => renderDungeonAscii(badStructuralFloor, 'fog')).not.toThrow();
    expect(renderDungeonAscii(badStructuralFloor, 'full').split('\n')).toHaveLength(base.height);
    expect(renderDungeonAscii(badStructuralFloor, 'fog').split('\n')).toHaveLength(base.height);

    // Corrupted non-TileKind entries in floor.tiles fail closed as walls ('#' full/visible, '+' explored fog)
    const corruptTileTiles = base.tiles.slice() as unknown[];
    corruptTileTiles[1 * base.width + 3] = 'bogus_tile';
    corruptTileTiles[1 * base.width + 4] = 42;
    const corruptTileFloor = {
      ...base,
      tiles: corruptTileTiles as unknown as readonly TileKind[],
      visible: base.tiles.map(() => false),
      explored: base.tiles.map(() => true),
    };
    const corruptFullRow = renderDungeonAscii(corruptTileFloor, 'full').split('\n')[1] ?? '';
    expect(corruptFullRow[3]).toBe('#');
    expect(corruptFullRow[4]).toBe('#');
    const corruptFogRow = renderDungeonAscii(corruptTileFloor, 'fog').split('\n')[1] ?? '';
    expect(corruptFogRow[3]).toBe('+');
    expect(corruptFogRow[4]).toBe('+');

    // Duplicate-coordinate encounters: first valid entry wins (matching movePlayer's .find())
    const dupEncFloor = {
      ...base,
      encounters: [
        makeEncounter({ id: 'enc_common_first', pos: { x: 2, y: 1 }, tier: 'common' }),
        makeEncounter({ id: 'enc_boss_second', pos: { x: 2, y: 1 }, tier: 'boss' }),
      ],
    };
    expect(movePlayer(dupEncFloor, 'right').encounterId).toBe('enc_common_first');
    expect(renderDungeonAscii(dupEncFloor, 'full').split('\n')[1]?.[2]).toBe('E');

    // Malformed entity arrays for every entity collection
    const entityKeys: readonly (
      | 'encounters'
      | 'shrines'
      | 'sanctuaries'
      | 'vaults'
      | 'altars'
      | 'eliteTrials'
      | 'traps'
    )[] = [
      'encounters',
      'shrines',
      'sanctuaries',
      'vaults',
      'altars',
      'eliteTrials',
      'traps',
    ];

    for (const key of entityKeys) {
      const malformedLists: readonly unknown[] = [
        {},
        { length: 2 },
        null,
        undefined,
        42,
        [null],
        [undefined],
        new Array(2),
        [42],
        [{ id: 'no_pos', resolved: false, claimed: false, used: false, opened: false, triggered: false, disarmed: false, visible: true }],
        [{ id: 'null_pos', pos: null, resolved: false, claimed: false, used: false, opened: false, triggered: false, disarmed: false, visible: true }],
        [{ id: 'arr_pos', pos: Object.assign([2, 1], { x: 2, y: 1 }), resolved: false, claimed: false, used: false, opened: false, triggered: false, disarmed: false, visible: true }],
        [{ id: 'frac_pos', pos: { x: 2.5, y: 1 }, resolved: false, claimed: false, used: false, opened: false, triggered: false, disarmed: false, visible: true }],
        [{ id: 'oob_pos', pos: { x: -1, y: 99 }, resolved: false, claimed: false, used: false, opened: false, triggered: false, disarmed: false, visible: true }],
        [{ id: 123, pos: { x: 2, y: 1 }, resolved: false, claimed: false, used: false, opened: false, triggered: false, disarmed: false, visible: true }],
        [{ id: 'corrupt_flags', pos: { x: 2, y: 1 }, resolved: 0, claimed: '', used: undefined, opened: null, triggered: 0, disarmed: '', visible: 1 }],
        [Object.assign([], { id: 'arr_node', pos: { x: 2, y: 1 }, resolved: false, claimed: false, used: false, opened: false, triggered: false, disarmed: false, visible: true })],
      ];

      for (const bad of malformedLists) {
        const badFloor = {
          ...base,
          [key]: bad,
        } as unknown as DungeonFloor;
        const full = renderDungeonAscii(badFloor, 'full');
        const fog = renderDungeonAscii(badFloor, 'fog');
        // Must not throw and must not render phantom glyph at (2, 1) which is ','
        expect(full.split('\n')[1]?.[2], `${key} full should keep corridor ','`).toBe(',');
        expect(fog.split('\n')[1]?.[2], `${key} fog should keep corridor ','`).toBe(',');
      }
    }
  });
});

describe('Audit Defect #2: strict boolean & string-id blocking parity in markActiveStaticPois, findPath, and advanceEncounters', () => {
  const CORRIDOR_ROWS: readonly string[] = [
    '#######',
    '#.....#',
    '#####>#',
    '#######',
  ];

  const STRAIGHT_PATH_1_TO_4: readonly Point[] = [
    { x: 1, y: 1 },
    { x: 2, y: 1 },
    { x: 3, y: 1 },
    { x: 4, y: 1 },
  ];

  it('findPath same-tile (startIdx === goalIdx) with avoidEncounters ignores corrupted non-boolean resolved and non-string id while blocking valid active encounters', () => {
    const base = makeSyntheticFloor(CORRIDOR_ROWS, { x: 1, y: 1 });
    const target: Point = { x: 2, y: 1 };
    const arrayEnc = Object.assign([], makeEncounter({ id: 'arr_enc', pos: target }));

    const corruptedEncounters: readonly unknown[] = [
      { ...makeEncounter({ id: 'e_undef', pos: target }), resolved: undefined },
      { ...makeEncounter({ id: 'e_null', pos: target }), resolved: null },
      { ...makeEncounter({ id: 'e_zero', pos: target }), resolved: 0 },
      { ...makeEncounter({ id: 'e_empty', pos: target }), resolved: '' },
      { ...makeEncounter({ id: 'unused', pos: target, resolved: false }), id: 123 },
      { ...makeEncounter({ id: 'unused', pos: target, resolved: false }), id: null },
      { ...makeEncounter({ id: 'unused', pos: target, resolved: false }), id: undefined },
      { ...makeEncounter({ id: 'unused', pos: target, resolved: false }), id: {} },
      arrayEnc,
    ];

    for (const badEnc of corruptedEncounters) {
      const floor = deepFreeze({
        ...base,
        encounters: [badEnc as unknown as EncounterNode],
      });
      expect(
        findPath(floor, target, target, { avoidEncounters: true }),
        `same-tile without ignoreEncounterId for ${JSON.stringify(badEnc)}`,
      ).toEqual([target]);
      expect(
        findPath(floor, target, target, {
          avoidEncounters: true,
          ignoreEncounterId: 'other_id',
        }),
        `same-tile with ignoreEncounterId for ${JSON.stringify(badEnc)}`,
      ).toEqual([target]);
    }

    // Positive control: valid unresolved encounter blocks same-tile unless ignored or resolved
    const validFloor = deepFreeze({
      ...base,
      encounters: [makeEncounter({ id: 'real_enc', pos: target, resolved: false })],
    });
    expect(findPath(validFloor, target, target, { avoidEncounters: true })).toBeNull();
    expect(
      findPath(validFloor, target, target, {
        avoidEncounters: true,
        ignoreEncounterId: 'real_enc',
      }),
    ).toEqual([target]);

    const resolvedFloor = deepFreeze({
      ...base,
      encounters: [makeEncounter({ id: 'real_enc', pos: target, resolved: true })],
    });
    expect(findPath(resolvedFloor, target, target, { avoidEncounters: true })).toEqual([target]);
  });

  it('findPath multi-tile with avoidEncounters ignores corrupted encounters on both intermediate and goal tiles while blocking valid active encounters', () => {
    const base = makeSyntheticFloor(CORRIDOR_ROWS, { x: 1, y: 1 });
    const mid: Point = { x: 3, y: 1 };

    const corruptedEncounters: readonly unknown[] = [
      { ...makeEncounter({ id: 'e_undef', pos: mid }), resolved: undefined },
      { ...makeEncounter({ id: 'e_null', pos: mid }), resolved: null },
      { ...makeEncounter({ id: 'e_zero', pos: mid }), resolved: 0 },
      { ...makeEncounter({ id: 'e_empty', pos: mid }), resolved: '' },
      { ...makeEncounter({ id: 'unused', pos: mid, resolved: false }), id: 123 },
      { ...makeEncounter({ id: 'unused', pos: mid, resolved: false }), id: null },
      { ...makeEncounter({ id: 'unused', pos: mid, resolved: false }), id: undefined },
      { ...makeEncounter({ id: 'unused', pos: mid, resolved: false }), id: {} },
    ];

    for (const badEnc of corruptedEncounters) {
      const floor = deepFreeze({
        ...base,
        encounters: [badEnc as unknown as EncounterNode],
      });
      // Intermediate tile must remain passable
      expect(
        findPath(floor, { x: 1, y: 1 }, { x: 4, y: 1 }, { avoidEncounters: true }),
      ).toEqual(STRAIGHT_PATH_1_TO_4);
      expect(
        findPath(floor, { x: 1, y: 1 }, { x: 4, y: 1 }, {
          avoidEncounters: true,
          ignoreEncounterId: 'other_id',
        }),
      ).toEqual(STRAIGHT_PATH_1_TO_4);
      // Goal tile must also remain passable
      expect(
        findPath(floor, { x: 1, y: 1 }, mid, {
          avoidEncounters: true,
          ignoreEncounterId: 'other_id',
        }),
      ).toEqual([
        { x: 1, y: 1 },
        { x: 2, y: 1 },
        mid,
      ]);
    }

    // Positive control: valid unresolved encounter still blocks intermediate and goal tiles
    const validFloor = deepFreeze({
      ...base,
      encounters: [makeEncounter({ id: 'real_blocker', pos: mid, resolved: false })],
    });
    expect(
      findPath(validFloor, { x: 1, y: 1 }, { x: 4, y: 1 }, { avoidEncounters: true }),
    ).toBeNull();
    expect(
      findPath(validFloor, { x: 1, y: 1 }, mid, { avoidEncounters: true }),
    ).toBeNull();
    expect(
      findPath(validFloor, { x: 1, y: 1 }, { x: 4, y: 1 }, {
        avoidEncounters: true,
        ignoreEncounterId: 'real_blocker',
      }),
    ).toEqual(STRAIGHT_PATH_1_TO_4);
  });

  it('findPath with avoidTraps ignores corrupted non-boolean trap flags and non-string id while blocking valid armed traps', () => {
    const base = makeSyntheticFloor(CORRIDOR_ROWS, { x: 1, y: 1 });
    const mid: Point = { x: 3, y: 1 };

    const corruptedTraps: readonly Record<string, unknown>[] = [
      { id: 't_trig_undef', pos: mid, kind: 'spike_plate', triggered: undefined, disarmed: false, visible: true },
      { id: 't_dis_undef', pos: mid, kind: 'spike_plate', triggered: false, disarmed: undefined, visible: true },
      { id: 't_both_missing', pos: mid, kind: 'spike_plate', visible: true },
      { id: 't_zero_empty', pos: mid, kind: 'spike_plate', triggered: 0, disarmed: '', visible: true },
      { id: 't_null_flags', pos: mid, kind: 'spike_plate', triggered: null, disarmed: null, visible: true },
      { id: 't_str_true', pos: mid, kind: 'spike_plate', triggered: 'true', disarmed: false, visible: true },
      { id: 't_num_one', pos: mid, kind: 'spike_plate', triggered: false, disarmed: 1, visible: true },
      { id: 123, pos: mid, kind: 'spike_plate', triggered: false, disarmed: false, visible: true },
      { id: undefined, pos: mid, kind: 'spike_plate', triggered: false, disarmed: false, visible: true },
      { id: null, pos: mid, kind: 'spike_plate', triggered: false, disarmed: false, visible: true },
    ];

    for (const badTrap of corruptedTraps) {
      const floor = deepFreeze({
        ...base,
        traps: [badTrap as unknown as TrapNode],
      });
      expect(
        findPath(floor, { x: 1, y: 1 }, { x: 4, y: 1 }, { avoidTraps: true }),
        `corrupted trap should not block findPath: ${JSON.stringify(badTrap)}`,
      ).toEqual(STRAIGHT_PATH_1_TO_4);
    }

    // Positive control: valid armed trap still blocks intermediate tiles, while triggered/disarmed traps do not
    const armedFloor = deepFreeze({
      ...base,
      traps: [makeTrap({ id: 'armed_trap', pos: mid, triggered: false, disarmed: false })],
    });
    expect(
      findPath(armedFloor, { x: 1, y: 1 }, { x: 4, y: 1 }, { avoidTraps: true }),
    ).toBeNull();
    // Endpoint passability preserved when armed trap sits on goal tile
    expect(
      findPath(armedFloor, { x: 1, y: 1 }, mid, { avoidTraps: true }),
    ).toEqual([
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      mid,
    ]);

    const triggeredFloor = deepFreeze({
      ...base,
      traps: [makeTrap({ id: 'spent_trig', pos: mid, triggered: true, disarmed: false })],
    });
    expect(
      findPath(triggeredFloor, { x: 1, y: 1 }, { x: 4, y: 1 }, { avoidTraps: true }),
    ).toEqual(STRAIGHT_PATH_1_TO_4);

    const disarmedFloor = deepFreeze({
      ...base,
      traps: [makeTrap({ id: 'spent_disarm', pos: mid, triggered: false, disarmed: true })],
    });
    expect(
      findPath(disarmedFloor, { x: 1, y: 1 }, { x: 4, y: 1 }, { avoidTraps: true }),
    ).toEqual(STRAIGHT_PATH_1_TO_4);
  });

  it('findPath with avoidStaticPois (markActiveStaticPois) ignores corrupted non-boolean flags and non-string id across all 5 static POI types while blocking valid active POIs', () => {
    const base = makeSyntheticFloor(CORRIDOR_ROWS, { x: 1, y: 1 });
    const mid: Point = { x: 3, y: 1 };

    type PoiSpec = {
      readonly key: 'shrines' | 'sanctuaries' | 'vaults' | 'altars' | 'eliteTrials';
      readonly flag: 'claimed' | 'used' | 'opened' | 'resolved';
      readonly makeValid: () => Record<string, unknown>;
    };

    const specs: readonly PoiSpec[] = [
      { key: 'shrines', flag: 'claimed', makeValid: () => ({ ...makeShrine({ id: 'sh_1', pos: mid }) }) },
      { key: 'sanctuaries', flag: 'used', makeValid: () => ({ ...makeSanctuary({ id: 'sa_1', pos: mid }) }) },
      { key: 'vaults', flag: 'opened', makeValid: () => ({ ...makeVault({ id: 'va_1', pos: mid }) }) },
      { key: 'altars', flag: 'used', makeValid: () => ({ ...makeAltar({ id: 'al_1', pos: mid }) }) },
      { key: 'eliteTrials', flag: 'resolved', makeValid: () => ({ ...makeEliteTrial({ id: 'et_1', pos: mid }) }) },
    ];

    for (const spec of specs) {
      // Corrupted non-boolean flags must NOT block
      for (const badFlag of [undefined, null, 0, '', 'false', 1, 'true']) {
        const corrupted = { ...spec.makeValid(), [spec.flag]: badFlag };
        const floor = deepFreeze({
          ...base,
          [spec.key]: [corrupted],
        } as unknown as DungeonFloor);
        expect(
          findPath(floor, { x: 1, y: 1 }, { x: 4, y: 1 }, { avoidStaticPois: true }),
          `${spec.key} with ${spec.flag}=${String(badFlag)} should not block`,
        ).toEqual(STRAIGHT_PATH_1_TO_4);
      }

      // Corrupted non-string id with strict false flag must NOT block
      for (const badId of [123, undefined, null, {}]) {
        const corrupted = { ...spec.makeValid(), id: badId, [spec.flag]: false };
        const floor = deepFreeze({
          ...base,
          [spec.key]: [corrupted],
        } as unknown as DungeonFloor);
        expect(
          findPath(floor, { x: 1, y: 1 }, { x: 4, y: 1 }, { avoidStaticPois: true }),
          `${spec.key} with id=${String(badId)} should not block`,
        ).toEqual(STRAIGHT_PATH_1_TO_4);
      }

      // Positive control: valid active POI still blocks intermediate tile, while spent POI (flag: true) is passable
      const activeFloor = deepFreeze({
        ...base,
        [spec.key]: [spec.makeValid()],
      } as unknown as DungeonFloor);
      expect(
        findPath(activeFloor, { x: 1, y: 1 }, { x: 4, y: 1 }, { avoidStaticPois: true }),
        `${spec.key} valid active POI should block`,
      ).toBeNull();

      const spentFloor = deepFreeze({
        ...base,
        [spec.key]: [{ ...spec.makeValid(), [spec.flag]: true }],
      } as unknown as DungeonFloor);
      expect(
        findPath(spentFloor, { x: 1, y: 1 }, { x: 4, y: 1 }, { avoidStaticPois: true }),
        `${spec.key} spent POI should not block`,
      ).toEqual(STRAIGHT_PATH_1_TO_4);
    }
  });

  it('advanceEncounters does not let corrupted encounters (occupiedByOther), traps (activeTrapMask), or static POIs (activeStaticPoiMask) act as ghost walls, while valid active entities still block chasing beasts', () => {
    const base = makeSyntheticFloor(CORRIDOR_ROWS, { x: 1, y: 1 });
    const chaser = makeEncounter({
      id: 'chaser_1',
      pos: { x: 4, y: 1 },
      aiState: 'chasing',
      resolved: false,
    });
    const mid: Point = { x: 3, y: 1 };

    const expectChaserStepsOntoMid = (floor: DungeonFloor, label: string): void => {
      const res = advanceEncounters(deepFreeze(floor));
      expect(res.triggeredEncounterId, label).toBeUndefined();
      expect(res.movedEncounters, label).toEqual([
        {
          encounterId: 'chaser_1',
          from: { x: 4, y: 1 },
          to: mid,
          aiState: 'chasing',
        },
      ]);
    };

    const expectChaserBlocked = (floor: DungeonFloor, label: string): void => {
      const res = advanceEncounters(deepFreeze(floor));
      expect(res.triggeredEncounterId, label).toBeUndefined();
      expect(res.movedEncounters, label).toEqual([]);
    };

    // 1. Corrupted encounter on (3, 1) must not block chaser via occupiedByOther or findPath
    const corruptBlockers: readonly unknown[] = [
      { ...makeEncounter({ id: 'ghost_undef', pos: mid }), resolved: undefined },
      { ...makeEncounter({ id: 'ghost_null', pos: mid }), resolved: null },
      { ...makeEncounter({ id: 'ghost_zero', pos: mid }), resolved: 0 },
      { ...makeEncounter({ id: 'ghost_empty', pos: mid }), resolved: '' },
      { ...makeEncounter({ id: 'unused', pos: mid, resolved: false }), id: 123 },
      { ...makeEncounter({ id: 'unused', pos: mid, resolved: false }), id: undefined },
      { ...makeEncounter({ id: 'unused', pos: mid, resolved: false }), id: null },
    ];
    for (const ghost of corruptBlockers) {
      expectChaserStepsOntoMid(
        {
          ...base,
          encounters: [ghost as unknown as EncounterNode, chaser],
        },
        `corrupt encounter ${JSON.stringify(ghost)}`,
      );
    }
    // Positive control: valid unresolved idle encounter on (3, 1) still blocks chaser
    expectChaserBlocked(
      {
        ...base,
        encounters: [
          makeEncounter({
            id: 'live_blocker',
            pos: mid,
            aiState: 'idle',
            aggroRadius: 0,
            resolved: false,
          }),
          chaser,
        ],
      },
      'valid unresolved encounter blocker',
    );

    // 2. Corrupted trap on (3, 1) must not block chaser via activeTrapMask or findPath
    //    (tested both alone and alongside a real active trap at (5, 1) so activeTrapMask is non-null)
    const distantArmedTrap = makeTrap({
      id: 'distant_armed',
      pos: { x: 5, y: 1 },
      triggered: false,
      disarmed: false,
    });
    const corruptTraps: readonly Record<string, unknown>[] = [
      { id: 't_undef', pos: mid, kind: 'spike_plate', triggered: undefined, disarmed: false, visible: true },
      { id: 't_dis_undef', pos: mid, kind: 'spike_plate', triggered: false, disarmed: undefined, visible: true },
      { id: 't_zero', pos: mid, kind: 'spike_plate', triggered: 0, disarmed: '', visible: true },
      { id: 't_str_true', pos: mid, kind: 'spike_plate', triggered: 'true', disarmed: false, visible: true },
      { id: 123, pos: mid, kind: 'spike_plate', triggered: false, disarmed: false, visible: true },
      { id: undefined, pos: mid, kind: 'spike_plate', triggered: false, disarmed: false, visible: true },
    ];
    for (const badTrap of corruptTraps) {
      expectChaserStepsOntoMid(
        {
          ...base,
          encounters: [chaser],
          traps: [badTrap as unknown as TrapNode],
        },
        `corrupt trap alone ${JSON.stringify(badTrap)}`,
      );
      expectChaserStepsOntoMid(
        {
          ...base,
          encounters: [chaser],
          traps: [distantArmedTrap, badTrap as unknown as TrapNode],
        },
        `corrupt trap alongside distant armed trap ${JSON.stringify(badTrap)}`,
      );
    }
    // Positive control: valid armed trap on (3, 1) still blocks chaser
    expectChaserBlocked(
      {
        ...base,
        encounters: [chaser],
        traps: [makeTrap({ id: 'armed_mid', pos: mid, triggered: false, disarmed: false })],
      },
      'valid armed trap blocker',
    );

    // 3. Corrupted static POIs on (3, 1) across all 5 POI collections must not block chaser
    const poiCases: readonly {
      readonly key: 'shrines' | 'sanctuaries' | 'vaults' | 'altars' | 'eliteTrials';
      readonly flag: 'claimed' | 'used' | 'opened' | 'resolved';
      readonly makeValid: () => Record<string, unknown>;
    }[] = [
      { key: 'shrines', flag: 'claimed', makeValid: () => ({ ...makeShrine({ id: 'sh_mid', pos: mid }) }) },
      { key: 'sanctuaries', flag: 'used', makeValid: () => ({ ...makeSanctuary({ id: 'sa_mid', pos: mid }) }) },
      { key: 'vaults', flag: 'opened', makeValid: () => ({ ...makeVault({ id: 'va_mid', pos: mid }) }) },
      { key: 'altars', flag: 'used', makeValid: () => ({ ...makeAltar({ id: 'al_mid', pos: mid }) }) },
      { key: 'eliteTrials', flag: 'resolved', makeValid: () => ({ ...makeEliteTrial({ id: 'et_mid', pos: mid }) }) },
    ];

    for (const poi of poiCases) {
      for (const badFlag of [undefined, null, 0, '', 'true']) {
        expectChaserStepsOntoMid(
          {
            ...base,
            encounters: [chaser],
            [poi.key]: [{ ...poi.makeValid(), [poi.flag]: badFlag }],
          } as unknown as DungeonFloor,
          `advanceEncounters ${poi.key} ${poi.flag}=${String(badFlag)}`,
        );
      }
      for (const badId of [123, undefined, null]) {
        expectChaserStepsOntoMid(
          {
            ...base,
            encounters: [chaser],
            [poi.key]: [{ ...poi.makeValid(), id: badId, [poi.flag]: false }],
          } as unknown as DungeonFloor,
          `advanceEncounters ${poi.key} id=${String(badId)}`,
        );
      }
      // Positive control: valid active POI still blocks chaser
      expectChaserBlocked(
        {
          ...base,
          encounters: [chaser],
          [poi.key]: [poi.makeValid()],
        } as unknown as DungeonFloor,
        `advanceEncounters valid active ${poi.key}`,
      );
    }
  });

  it('keeps movePlayer/findPath/advanceEncounters parity on mixed [corrupted, valid] same-tile entries, sparse/array entries, 2-lane chases, fallback occupiedByOther, spent/secret POIs, and non-plain-object findPath options', () => {
    const corridor = makeSyntheticFloor(CORRIDOR_ROWS, { x: 2, y: 1 });
    const twoLane = makeSyntheticFloor(
      [
        '#######',
        '#.....#',
        '#.....#',
        '#####>#',
        '#######',
      ],
      { x: 1, y: 1 },
    );
    const mid: Point = { x: 3, y: 1 };
    const chaser = makeEncounter({
      id: 'chaser_main',
      pos: { x: 4, y: 1 },
      aiState: 'chasing',
      resolved: false,
    });

    // 1. Direct movePlayer <-> findPath / advanceEncounters parity on corrupted vs valid entities
    const corruptEnc = {
      ...makeEncounter({ id: 'ghost_parity', pos: mid }),
      resolved: undefined,
    } as unknown as EncounterNode;
    const corruptEncFloor = deepFreeze({
      ...corridor,
      encounters: [corruptEnc],
    });
    const moveOverGhostEnc = movePlayer(corruptEncFloor, 'right');
    expect(moveOverGhostEnc.moved).toBe(true);
    expect(moveOverGhostEnc.outcome).toBe('moved');
    expect(
      findPath(corruptEncFloor, { x: 1, y: 1 }, { x: 4, y: 1 }, { avoidEncounters: true }),
    ).toEqual(STRAIGHT_PATH_1_TO_4);

    // 2. Mixed [corrupted, valid] on the same tile: leading corrupted/null/array/sparse entries
    //    must NEVER shadow a trailing valid active blocker in findPath or advanceEncounters
    const validEncAtMid = makeEncounter({
      id: 'real_mid_enc',
      pos: mid,
      aiState: 'idle',
      aggroRadius: 0,
      resolved: false,
    });
    const arrayEncAtMid = Object.assign([], validEncAtMid) as unknown as EncounterNode;
    const mixedEncFloor = deepFreeze({
      ...corridor,
      playerPos: { x: 1, y: 1 },
      encounters: [null as unknown as EncounterNode, corruptEnc, arrayEncAtMid, validEncAtMid, chaser],
    });
    expect(
      findPath(mixedEncFloor, mid, mid, { avoidEncounters: true }),
    ).toBeNull();
    expect(
      findPath(mixedEncFloor, { x: 1, y: 1 }, { x: 4, y: 1 }, {
        avoidEncounters: true,
        ignoreEncounterId: chaser.id,
      }),
    ).toBeNull();
    expect(
      findPath(mixedEncFloor, { x: 1, y: 1 }, mid, { avoidEncounters: true }),
    ).toBeNull();
    expect(advanceEncounters(mixedEncFloor).movedEncounters).toEqual([]);

    // Leading sparse hole + valid trap/POI still blocks
    const validTrapAtMid = makeTrap({ id: 'real_mid_trap', pos: mid, triggered: false, disarmed: false });
    const corruptTrapAtMid = {
      id: 'corrupt_mid_trap',
      pos: mid,
      kind: 'spike_plate',
      triggered: undefined,
      disarmed: false,
      visible: true,
    } as unknown as TrapNode;
    const arrayTrapAtMid = Object.assign([], validTrapAtMid) as unknown as TrapNode;
    const mixedTrapFloor = deepFreeze({
      ...corridor,
      playerPos: { x: 1, y: 1 },
      encounters: [chaser],
      traps: [null as unknown as TrapNode, corruptTrapAtMid, arrayTrapAtMid, validTrapAtMid],
    });
    expect(
      findPath(mixedTrapFloor, { x: 1, y: 1 }, { x: 4, y: 1 }, { avoidTraps: true }),
    ).toBeNull();
    expect(advanceEncounters(mixedTrapFloor).movedEncounters).toEqual([]);
    // Start-endpoint passability when armed trap sits on `from`
    const trapOnStartFloor = deepFreeze({
      ...corridor,
      traps: [makeTrap({ id: 'trap_on_start', pos: { x: 1, y: 1 }, triggered: false, disarmed: false })],
    });
    expect(
      findPath(trapOnStartFloor, { x: 1, y: 1 }, { x: 4, y: 1 }, { avoidTraps: true }),
    ).toEqual(STRAIGHT_PATH_1_TO_4);

    // Sparse trap array still blocks in findPath and advanceEncounters
    const sparseTrapFloor: DungeonFloor = {
      ...corridor,
      playerPos: { x: 1, y: 1 },
      encounters: [chaser],
      traps: makeSparseWithEntry(validTrapAtMid),
    };
    expect(
      findPath(sparseTrapFloor, { x: 1, y: 1 }, { x: 4, y: 1 }, { avoidTraps: true }),
    ).toBeNull();
    expect(advanceEncounters(sparseTrapFloor).movedEncounters).toEqual([]);

    // Static POIs (all 5 + secretRooms): mixed [corrupted, valid], array-mimicking, movePlayer parity, endpoint passability, and spent POIs in advanceEncounters
    const validShrineAtMid = makeShrine({ id: 'real_mid_shrine', pos: mid });
    const corruptShrineAtMid = { id: 'corrupt_mid_shrine', pos: mid, claimed: undefined } as unknown as ShrineNode;
    const arrayShrineAtMid = Object.assign([], validShrineAtMid) as unknown as ShrineNode;
    const corruptShrineOnlyFloor = deepFreeze({
      ...corridor,
      stairsPos: null as unknown as Point,
      shrines: [corruptShrineAtMid, arrayShrineAtMid],
      encounters: [chaser],
    });
    expect(movePlayer(corruptShrineOnlyFloor, 'right').outcome).toBe('moved');
    expect(
      findPath(corruptShrineOnlyFloor, { x: 1, y: 1 }, { x: 4, y: 1 }, { avoidStaticPois: true }),
    ).toEqual(STRAIGHT_PATH_1_TO_4);
    expect(advanceEncounters({ ...corruptShrineOnlyFloor, playerPos: { x: 1, y: 1 } }).movedEncounters).toEqual([
      { encounterId: 'chaser_main', from: { x: 4, y: 1 }, to: mid, aiState: 'chasing' },
    ]);

    const mixedShrineFloor = deepFreeze({
      ...corridor,
      playerPos: { x: 1, y: 1 },
      shrines: [null as unknown as ShrineNode, corruptShrineAtMid, arrayShrineAtMid, validShrineAtMid],
      encounters: [chaser],
    });
    expect(
      findPath(mixedShrineFloor, { x: 1, y: 1 }, { x: 4, y: 1 }, { avoidStaticPois: true }),
    ).toBeNull();
    expect(advanceEncounters(mixedShrineFloor).movedEncounters).toEqual([]);
    // Endpoint passability: valid active POI on `from` or `to` remains passable
    expect(
      findPath(mixedShrineFloor, { x: 1, y: 1 }, mid, { avoidStaticPois: true }),
    ).toEqual([{ x: 1, y: 1 }, { x: 2, y: 1 }, mid]);
    expect(
      findPath(mixedShrineFloor, mid, { x: 4, y: 1 }, { avoidStaticPois: true }),
    ).toEqual([mid, { x: 4, y: 1 }]);

    // Secret rooms parity in markActiveStaticPois
    const validSecretAtMid: SecretRoomNode = {
      id: 'sec_mid',
      crackedWallPos: { x: 3, y: 0 },
      pos: mid,
      chamberTiles: [mid],
      kind: 'relic_cache',
      revealed: true,
      claimed: false,
    };
    const corruptSecretFloor = deepFreeze({
      ...corridor,
      playerPos: { x: 1, y: 1 },
      secretRooms: [
        { ...validSecretAtMid, revealed: 'true' } as unknown as SecretRoomNode,
        { ...validSecretAtMid, claimed: undefined } as unknown as SecretRoomNode,
        { ...validSecretAtMid, id: 777 } as unknown as SecretRoomNode,
      ],
      encounters: [chaser],
    });
    expect(
      findPath(corruptSecretFloor, { x: 1, y: 1 }, { x: 4, y: 1 }, { avoidStaticPois: true }),
    ).toEqual(STRAIGHT_PATH_1_TO_4);
    expect(advanceEncounters(corruptSecretFloor).movedEncounters).toEqual([
      { encounterId: 'chaser_main', from: { x: 4, y: 1 }, to: mid, aiState: 'chasing' },
    ]);
    const validSecretFloor = deepFreeze({
      ...corruptSecretFloor,
      secretRooms: [...(corruptSecretFloor.secretRooms ?? []), validSecretAtMid],
    });
    expect(
      findPath(validSecretFloor, { x: 1, y: 1 }, { x: 4, y: 1 }, { avoidStaticPois: true }),
    ).toBeNull();
    expect(advanceEncounters(validSecretFloor).movedEncounters).toEqual([]);

    // Spent trap and spent static POI remain passable in advanceEncounters
    const spentObstacleFloor = deepFreeze({
      ...corridor,
      playerPos: { x: 1, y: 1 },
      encounters: [chaser],
      traps: [
        makeTrap({ id: 't_spent_1', pos: mid, triggered: true, disarmed: false }),
        makeTrap({ id: 't_spent_2', pos: mid, triggered: false, disarmed: true }),
      ],
      shrines: [makeShrine({ id: 'sh_spent', pos: mid, claimed: true })],
      sanctuaries: [makeSanctuary({ id: 'sa_spent', pos: mid, used: true })],
      vaults: [makeVault({ id: 'va_spent', pos: mid, opened: true })],
      altars: [makeAltar({ id: 'al_spent', pos: mid, used: true })],
      eliteTrials: [makeEliteTrial({ id: 'et_spent', pos: mid, resolved: true })],
    });
    expect(advanceEncounters(spentObstacleFloor).movedEncounters).toEqual([
      { encounterId: 'chaser_main', from: { x: 4, y: 1 }, to: mid, aiState: 'chasing' },
    ]);

    // 3. 2-lane room: advanceEncounters must step straight onto (3, 1) and NEVER detour to (4, 2)
    //    around a corrupted encounter, trap, or static POI (catches findPath regressions during chase)
    const twoLaneGhostEnc = deepFreeze({
      ...twoLane,
      encounters: [corruptEnc, chaser],
    });
    expect(advanceEncounters(twoLaneGhostEnc).movedEncounters).toEqual([
      { encounterId: 'chaser_main', from: { x: 4, y: 1 }, to: mid, aiState: 'chasing' },
    ]);

    const twoLaneGhostTrap = deepFreeze({
      ...twoLane,
      encounters: [chaser],
      traps: [
        makeTrap({ id: 'armed_far', pos: { x: 5, y: 2 }, triggered: false, disarmed: false }),
        corruptTrapAtMid,
      ],
    });
    expect(advanceEncounters(twoLaneGhostTrap).movedEncounters).toEqual([
      { encounterId: 'chaser_main', from: { x: 4, y: 1 }, to: mid, aiState: 'chasing' },
    ]);

    const twoLaneGhostPoi = deepFreeze({
      ...twoLane,
      encounters: [chaser],
      vaults: [{ ...makeVault({ id: 'v_ghost', pos: mid }), opened: undefined } as unknown as VaultNode],
    });
    expect(advanceEncounters(twoLaneGhostPoi).movedEncounters).toEqual([
      { encounterId: 'chaser_main', from: { x: 4, y: 1 }, to: mid, aiState: 'chasing' },
    ]);

    // 4. 1-lane queued behind a real idle blocker at (2, 1): forces primaryOptions -> null and
    //    directly exercises the fallbackOptions -> occupiedByOther path across a corrupted ghost at (3, 1)
    const liveAt2 = makeEncounter({
      id: 'live_at_2',
      pos: { x: 2, y: 1 },
      aiState: 'idle',
      aggroRadius: 0,
      resolved: false,
    });
    const queuedFallbackFloor = deepFreeze({
      ...corridor,
      playerPos: { x: 1, y: 1 },
      encounters: [liveAt2, corruptEnc, chaser],
    });
    expect(
      findPath(queuedFallbackFloor, chaser.pos, { x: 1, y: 1 }, {
        avoidEncounters: true,
        ignoreEncounterId: chaser.id,
      }),
    ).toBeNull();
    expect(advanceEncounters(queuedFallbackFloor).movedEncounters).toEqual([
      { encounterId: 'chaser_main', from: { x: 4, y: 1 }, to: mid, aiState: 'chasing' },
    ]);

    // 5. findPath ignores non-plain-object options (arrays/functions with attached properties),
    //    matching alertEncountersNear's safeOptions hardening
    const validBlockersFloor = deepFreeze({
      ...corridor,
      playerPos: { x: 1, y: 1 },
      encounters: [validEncAtMid],
      traps: [validTrapAtMid],
      shrines: [validShrineAtMid],
    });
    const arrayOptions = Object.assign([], {
      avoidEncounters: true,
      avoidTraps: true,
      avoidStaticPois: true,
    }) as unknown as FindPathOptions;
    const fnOptions = Object.assign(() => undefined, {
      avoidEncounters: true,
      avoidTraps: true,
      avoidStaticPois: true,
    }) as unknown as FindPathOptions;
    for (const nonPlainOpts of [arrayOptions, fnOptions]) {
      expect(findPath(validBlockersFloor, mid, mid, nonPlainOpts)).toEqual([mid]);
      expect(findPath(validBlockersFloor, { x: 1, y: 1 }, { x: 4, y: 1 }, nonPlainOpts)).toEqual(
        STRAIGHT_PATH_1_TO_4,
      );
    }
  });
});

describe('Audit #4 [P1]: advanceEncounters blind-corner idle wake telegraph (no same-turn enemy ambush)', () => {
  it('alerts a newly-exposed adjacent idle encounter to chasing without triggering same-turn combat, then engages on the next turn if player stays adjacent', () => {
    // 5x5 L-corridor:
    //   01234
    // 0 #####
    // 1 ##.##  <- player starts at (2, 1), wall at (3, 1)
    // 2 ##,,#  <- corridor at (2, 2), idle encounter 'enc-blind' at (3, 2)
    // 3 #####
    // 4 #####
    // With visionRadius 1, visible computed from (2, 1) hides (3, 2) initially (dx^2 + dy^2 = 2 > 1).
    const floor = deepFreeze(
      makeSyntheticFloor(
        [
          '#####',
          '##.##',
          '##,,#',
          '#####',
          '#####',
        ],
        { x: 2, y: 1 },
        {
          visionRadius: 1,
          encounters: [
            makeEncounter({
              id: 'enc-blind',
              pos: { x: 3, y: 2 },
              aiState: 'idle',
              aggroRadius: 5,
            }),
          ],
        },
      ),
    );

    // Precondition: enc-blind at (3, 2) is initially hidden from player at (2, 1)
    expect(floor.visible[2 * floor.width + 3]).toBe(false);

    // Turn 1: player steps down around the blind corner onto (2, 2), exposing enc-blind at dist === 1
    const m = movePlayer(floor, 'down');
    expect(m.moved).toBe(true);
    expect(m.outcome).toBe('moved');
    expect(m.floor.playerPos).toEqual({ x: 2, y: 2 });
    expect(m.floor.visible[2 * m.floor.width + 3]).toBe(true);

    const adv1 = advanceEncounters(deepFreeze(m.floor));
    // Must alert/telegraph to 'chasing' without instant same-turn enemy-initiated combat or stepping onto player
    expect(adv1.triggeredEncounterId).toBeUndefined();
    expect(adv1.floor.encounters[0]?.aiState).toBe('chasing');
    expect(adv1.floor.encounters[0]?.pos).toEqual({ x: 3, y: 2 });
    expect(adv1.movedEncounters).toEqual([]);

    // Turn 2: player stays/waits adjacent while enc-blind is now ALREADY 'chasing' -> engages promptly
    const adv2 = advanceEncounters(deepFreeze(adv1.floor));
    expect(adv2.triggeredEncounterId).toBe('enc-blind');
    expect(adv2.floor.encounters[0]?.pos).toEqual({ x: 3, y: 2 });
    expect(adv2.movedEncounters).toEqual([]);
  });

  it('still triggers immediately for an already-chasing adjacent encounter and wakes & steps an idle encounter at dist === 3 cleanly', () => {
    const base = makeSyntheticFloor(
      [
        '#######',
        '#.....#',
        '#######',
      ],
      { x: 1, y: 1 },
      { visionRadius: 6 },
    );

    // Already-'chasing' encounter at dist === 1 triggers immediately on the same turn
    const alreadyChasingFloor = deepFreeze({
      ...base,
      encounters: [
        makeEncounter({
          id: 'enc-ready',
          pos: { x: 2, y: 1 },
          aiState: 'chasing',
          aggroRadius: 5,
        }),
      ],
    });
    const chaseRes = advanceEncounters(alreadyChasingFloor);
    expect(chaseRes.triggeredEncounterId).toBe('enc-ready');
    expect(chaseRes.movedEncounters).toEqual([]);
    expect(chaseRes.floor.encounters[0]?.pos).toEqual({ x: 2, y: 1 });

    // 'idle' encounter waking at dist === 3 transitions to 'chasing' and steps 1 tile closer without triggering
    const idleDist3Floor = deepFreeze({
      ...base,
      encounters: [
        makeEncounter({
          id: 'enc-dist3',
          pos: { x: 4, y: 1 },
          aiState: 'idle',
          aggroRadius: 5,
        }),
      ],
    });
    const dist3Res = advanceEncounters(idleDist3Floor);
    expect(dist3Res.triggeredEncounterId).toBeUndefined();
    expect(dist3Res.floor.encounters[0]?.aiState).toBe('chasing');
    expect(dist3Res.floor.encounters[0]?.pos).toEqual({ x: 3, y: 1 });
    expect(dist3Res.movedEncounters).toEqual([
      {
        encounterId: 'enc-dist3',
        from: { x: 4, y: 1 },
        to: { x: 3, y: 1 },
        aiState: 'chasing',
      },
    ]);

    // Multi-encounter ordering: an idle encounter waking at dist === 1 does NOT block subsequent encounters from advancing
    const multiFloor = deepFreeze({
      ...base,
      encounters: [
        makeEncounter({
          id: 'enc-wake-adj',
          pos: { x: 2, y: 1 },
          aiState: 'idle',
          aggroRadius: 5,
        }),
        makeEncounter({
          id: 'enc-far-follower',
          pos: { x: 5, y: 1 },
          aiState: 'idle',
          aggroRadius: 5,
        }),
      ],
    });
    const multiRes = advanceEncounters(multiFloor);
    expect(multiRes.triggeredEncounterId).toBeUndefined();
    expect(multiRes.floor.encounters[0]?.aiState).toBe('chasing');
    expect(multiRes.floor.encounters[0]?.pos).toEqual({ x: 2, y: 1 });
    expect(multiRes.floor.encounters[1]?.aiState).toBe('chasing');
    expect(multiRes.floor.encounters[1]?.pos).toEqual({ x: 4, y: 1 });
    expect(multiRes.movedEncounters).toEqual([
      {
        encounterId: 'enc-far-follower',
        from: { x: 5, y: 1 },
        to: { x: 4, y: 1 },
        aiState: 'chasing',
      },
    ]);
  });

  it('[R42-3 P2] still triggers immediately when an idle encounter shares the exact same tile (dist === 0) with the player', () => {
    const base = makeSyntheticFloor(
      [
        '#####',
        '#...#',
        '#####',
      ],
      { x: 2, y: 1 },
      { visionRadius: 6 },
    );
    const sameTileIdleFloor = deepFreeze({
      ...base,
      encounters: [
        makeEncounter({
          id: 'enc-same-tile-idle',
          pos: { x: 2, y: 1 },
          aiState: 'idle',
          aggroRadius: 5,
        }),
      ],
    });
    const res = advanceEncounters(sameTileIdleFloor);
    expect(res.triggeredEncounterId).toBe('enc-same-tile-idle');
    expect(res.floor.encounters[0]?.aiState).toBe('chasing');
    expect(res.movedEncounters).toEqual([]);
  });
});

describe('Audit 6abb5136 Defect #5 [P2]: advanceEncounters 2-pass order-invariant combat trigger', () => {
  const HALLWAY_ROWS: readonly string[] = [
    '#########',
    '#.......#',
    '#########',
  ];

  it('prevents free chase steps regardless of array order when a later chasing encounter engages at dist === 1', () => {
    // Player at (3, 1); encB at (2, 1) (dist=1, left of player); encA at (5, 1) (dist=2, right of player with open (4, 1))
    const base = makeSyntheticFloor(HALLWAY_ROWS, { x: 3, y: 1 }, { visionRadius: 6 });
    const encA = makeEncounter({
      id: 'enc-a',
      pos: { x: 5, y: 1 }, // dist = 2, clear path to (4, 1)
      aiState: 'chasing',
      aggroRadius: 5,
    });
    const encB = makeEncounter({
      id: 'enc-b',
      pos: { x: 2, y: 1 }, // dist = 1
      aiState: 'chasing',
      aggroRadius: 5,
    });

    const floorAB = deepFreeze({ ...base, encounters: [encA, encB] });
    const floorBA = deepFreeze({ ...base, encounters: [encB, encA] });

    const resAB = advanceEncounters(floorAB);
    const resBA = advanceEncounters(floorBA);

    // Order [encA(dist=2), encB(dist=1)] must match [encB(dist=1), encA(dist=2)]:
    // zero free steps for encA, immediate combat with encB, and reference-equal floor.
    expect(resAB.triggeredEncounterId).toBe('enc-b');
    expect(resAB.movedEncounters).toEqual([]);
    expect(resAB.floor.encounters[0]?.pos).toEqual({ x: 5, y: 1 });
    expect(resAB.floor.encounters[1]?.pos).toEqual({ x: 2, y: 1 });
    expect(resAB.floor).toBe(floorAB);

    expect(resBA.triggeredEncounterId).toBe('enc-b');
    expect(resBA.movedEncounters).toEqual([]);
    expect(resBA.floor.encounters[0]?.pos).toEqual({ x: 2, y: 1 });
    expect(resBA.floor.encounters[1]?.pos).toEqual({ x: 5, y: 1 });
    expect(resBA.floor).toBe(floorBA);

    // Multi-chaser leading malformed/resolved entries before trailing engager must also move zero beasts.
    const encFar = makeEncounter({
      id: 'enc-far',
      pos: { x: 7, y: 1 }, // dist = 4, clear path to (6, 1)
      aiState: 'chasing',
      aggroRadius: 5,
    });
    const resolvedAdj = makeEncounter({
      id: 'enc-resolved',
      pos: { x: 2, y: 1 },
      aiState: 'chasing',
      resolved: true,
    });
    const corruptIdAdj = {
      ...makeEncounter({ id: 'unused', pos: { x: 2, y: 1 }, aiState: 'chasing' }),
      id: 404,
    } as unknown as EncounterNode;
    const mixedFloor = deepFreeze({
      ...base,
      encounters: [null as unknown as EncounterNode, resolvedAdj, corruptIdAdj, encFar, encA, encB],
    });
    const mixedRes = advanceEncounters(mixedFloor);
    expect(mixedRes.triggeredEncounterId).toBe('enc-b');
    expect(mixedRes.movedEncounters).toEqual([]);
    expect(mixedRes.floor.encounters[3]?.pos).toEqual({ x: 7, y: 1 });
    expect(mixedRes.floor.encounters[4]?.pos).toEqual({ x: 5, y: 1 });
    expect(mixedRes.floor).toBe(mixedFloor);
  });

  it('wakes and immediately engages a same-tile idle encounter (dist === 0) in Pass 1 without granting preceding chasers a free step', () => {
    const base = makeSyntheticFloor(HALLWAY_ROWS, { x: 3, y: 1 }, { visionRadius: 6 });
    const encA = makeEncounter({
      id: 'enc-chaser',
      pos: { x: 5, y: 1 }, // dist = 2, clear path to (4, 1)
      aiState: 'chasing',
      aggroRadius: 5,
    });
    const encB = makeEncounter({
      id: 'enc-overlap-idle',
      pos: { x: 3, y: 1 }, // dist = 0
      aiState: 'idle',
      aggroRadius: 5,
    });

    const floorAB = deepFreeze({ ...base, encounters: [encA, encB] });
    const resAB = advanceEncounters(floorAB);
    expect(resAB.triggeredEncounterId).toBe('enc-overlap-idle');
    expect(resAB.movedEncounters).toEqual([]);
    expect(resAB.floor).not.toBe(floorAB);
    expect(resAB.floor.encounters[0]?.pos).toEqual({ x: 5, y: 1 });
    expect(resAB.floor.encounters[1]?.aiState).toBe('chasing');
    expect(resAB.floor.encounters[1]?.pos).toEqual({ x: 3, y: 1 });

    // Symmetric order [encB(idle, dist=0), encA(chasing, dist=2)] yields identical outcome
    const floorBA = deepFreeze({ ...base, encounters: [encB, encA] });
    const resBA = advanceEncounters(floorBA);
    expect(resBA.triggeredEncounterId).toBe('enc-overlap-idle');
    expect(resBA.movedEncounters).toEqual([]);
    expect(resBA.floor.encounters[0]?.aiState).toBe('chasing');
    expect(resBA.floor.encounters[1]?.pos).toEqual({ x: 5, y: 1 });

    // Fail-closed guard: same-tile idle encounter with negative/malformed aggroRadius or malformed visible must NOT trigger
    const negativeAggroFloor = deepFreeze({
      ...base,
      encounters: [
        makeEncounter({
          id: 'enc-neg-aggro',
          pos: { x: 3, y: 1 },
          aiState: 'idle',
          aggroRadius: -1,
        }),
      ],
    });
    const negRes = advanceEncounters(negativeAggroFloor);
    expect(negRes.triggeredEncounterId).toBeUndefined();
    expect(negRes.movedEncounters).toEqual([]);
    expect(negRes.floor).toBe(negativeAggroFloor);

    const badVisSameTileFloor = deepFreeze({
      ...base,
      visible: null as unknown as readonly boolean[],
      encounters: [encB],
    });
    const badVisRes = advanceEncounters(badVisSameTileFloor);
    expect(badVisRes.triggeredEncounterId).toBeUndefined();
    expect(badVisRes.movedEncounters).toEqual([]);
    expect(badVisRes.floor).toBe(badVisSameTileFloor);
  });

  it('triggers chasing dist === 1 encounter immediately without mutating a preceding idle dist === 1 encounter, while non-combat turns still telegraph idle dist === 1 and step far encounters closer', () => {
    const base = makeSyntheticFloor(
      [
        '########',
        '#......#',
        '#......#',
        '########',
      ],
      { x: 1, y: 1 },
      { visionRadius: 6 },
    );

    const encIdleAdj = makeEncounter({
      id: 'enc-idle-adj',
      pos: { x: 1, y: 2 }, // dist = 1
      aiState: 'idle',
      aggroRadius: 5,
    });
    const encChasingAdj = makeEncounter({
      id: 'enc-chasing-adj',
      pos: { x: 2, y: 1 }, // dist = 1
      aiState: 'chasing',
      aggroRadius: 5,
    });

    // [encA(idle, dist=1), encB(chasing, dist=1)] -> encB engages immediately in Pass 1
    const floorIdleFirst = deepFreeze({ ...base, encounters: [encIdleAdj, encChasingAdj] });
    const resIdleFirst = advanceEncounters(floorIdleFirst);
    expect(resIdleFirst.triggeredEncounterId).toBe('enc-chasing-adj');
    expect(resIdleFirst.movedEncounters).toEqual([]);
    expect(resIdleFirst.floor.encounters[0]?.aiState).toBe('idle');
    expect(resIdleFirst.floor).toBe(floorIdleFirst);

    // Symmetric order [encB(chasing, dist=1), encA(idle, dist=1)] produces the same result
    const floorChasingFirst = deepFreeze({ ...base, encounters: [encChasingAdj, encIdleAdj] });
    const resChasingFirst = advanceEncounters(floorChasingFirst);
    expect(resChasingFirst.triggeredEncounterId).toBe('enc-chasing-adj');
    expect(resChasingFirst.movedEncounters).toEqual([]);
    expect(resChasingFirst.floor.encounters[1]?.aiState).toBe('idle');
    expect(resChasingFirst.floor).toBe(floorChasingFirst);

    // Non-combat turn: [encA(idle, dist=1), encB(idle, dist=4)] STILL wakes encA without combat AND steps encB closer
    const encFarIdle = makeEncounter({
      id: 'enc-far-idle',
      pos: { x: 5, y: 1 }, // dist = 4
      aiState: 'idle',
      aggroRadius: 5,
    });
    const noCombatFloor = deepFreeze({ ...base, encounters: [encIdleAdj, encFarIdle] });
    const noCombatRes = advanceEncounters(noCombatFloor);
    expect(noCombatRes.triggeredEncounterId).toBeUndefined();
    expect(noCombatRes.floor.encounters[0]?.aiState).toBe('chasing');
    expect(noCombatRes.floor.encounters[0]?.pos).toEqual({ x: 1, y: 2 });
    expect(noCombatRes.floor.encounters[1]?.aiState).toBe('chasing');
    expect(noCombatRes.floor.encounters[1]?.pos).toEqual({ x: 4, y: 1 });
    expect(noCombatRes.movedEncounters).toEqual([
      {
        encounterId: 'enc-far-idle',
        from: { x: 5, y: 1 },
        to: { x: 4, y: 1 },
        aiState: 'chasing',
      },
    ]);
  });
});

describe('Audit 98eef05c Defect #2 [P1]: advanceEncounters distance leash & LOS-loss de-aggro', () => {
  // Walled L-baffle layout (21x5):
  // Player at (1, 1) has solid walls at (2, 1) and (2, 2), blocking all symmetric LOS
  // to every tile with x >= 3, while an open lower corridor along y = 3 preserves a
  // full walkable BFS path between (1, 1) and every tile on the right wing.
  const WALLED_BAFFLE_ROWS: readonly string[] = [
    '#####################',
    '#.#.................#',
    '#.#.................#',
    '#...................#',
    '#####################',
  ];

  // Open straight corridor (21x3): wall-free direct geometric sightline from (1, 1)
  // to every tile on y = 1 even well beyond visionRadius and aggroRadius.
  const OPEN_CORRIDOR_ROWS: readonly string[] = [
    '#####################',
    '#...................#',
    '#####################',
  ];

  it('de-aggros a chasing non-boss encounter past leashRadius when LOS is broken, stays idle for 20 turns, and re-aggros if the player returns', () => {
    const base = makeSyntheticFloor(WALLED_BAFFLE_ROWS, { x: 1, y: 1 }, { visionRadius: 6 });

    // 1. Common encounter at manhattan = 18 (x=19, y=1) with aggroRadius = 6 -> leashRadius = 10.
    //    No LOS behind walls -> de-aggros to 'idle' immediately without moving.
    const farFloor = deepFreeze({
      ...base,
      encounters: [
        makeEncounter({
          id: 'enc-far-lost',
          pos: { x: 19, y: 1 },
          tier: 'common',
          aiState: 'chasing',
          aggroRadius: 6,
        }),
      ],
    });
    expect(farFloor.visible[1 * farFloor.width + 19]).toBe(false);

    const turn1 = advanceEncounters(farFloor);
    expect(turn1.triggeredEncounterId).toBeUndefined();
    expect(turn1.movedEncounters).toEqual([]);
    expect(turn1.floor).not.toBe(farFloor);
    expect(turn1.floor.encounters[0]?.aiState).toBe('idle');
    expect(turn1.floor.encounters[0]?.pos).toEqual({ x: 19, y: 1 });
    // Input floor remains untouched
    expect(farFloor.encounters[0]?.aiState).toBe('chasing');

    // Stays idle and unmoved across 20 subsequent turns (reference-equal floor)
    let cur = deepFreeze(turn1.floor);
    for (let tick = 0; tick < 20; tick++) {
      const next = advanceEncounters(cur);
      expect(next.triggeredEncounterId).toBeUndefined();
      expect(next.movedEncounters).toEqual([]);
      expect(next.floor).toBe(cur);
      expect(next.floor.encounters[0]?.aiState).toBe('idle');
      expect(next.floor.encounters[0]?.pos).toEqual({ x: 19, y: 1 });
      cur = deepFreeze(next.floor);
    }

    // 2. Exact boundary dist === leashRadius + 1 (manhattan = 11 for aggroRadius = 6) also de-aggros,
    //    and elite encounters leash under the same rule as common encounters.
    const boundaryAndEliteFloor = deepFreeze({
      ...base,
      encounters: [
        makeEncounter({
          id: 'enc-boundary-11',
          pos: { x: 12, y: 1 }, // manhattan = 11 > 10
          tier: 'common',
          aiState: 'chasing',
          aggroRadius: 6,
        }),
        makeEncounter({
          id: 'enc-elite-far',
          pos: { x: 18, y: 1 }, // manhattan = 17 > 10
          tier: 'elite',
          aiState: 'chasing',
          aggroRadius: 6,
        }),
      ],
    });
    const bRes = advanceEncounters(boundaryAndEliteFloor);
    expect(bRes.triggeredEncounterId).toBeUndefined();
    expect(bRes.movedEncounters).toEqual([]);
    expect(bRes.floor.encounters[0]?.aiState).toBe('idle');
    expect(bRes.floor.encounters[0]?.pos).toEqual({ x: 12, y: 1 });
    expect(bRes.floor.encounters[1]?.aiState).toBe('idle');
    expect(bRes.floor.encounters[1]?.pos).toEqual({ x: 18, y: 1 });

    // 3. Re-aggro: if player later moves within visible aggroRadius of the calmed encounter, it wakes and chases again.
    const returned = updateFloorVisibility({
      ...turn1.floor,
      playerPos: { x: 15, y: 1 }, // manhattan = 4 <= 6, direct LOS
    });
    const reAggro = advanceEncounters(deepFreeze(returned));
    expect(reAggro.triggeredEncounterId).toBeUndefined();
    expect(reAggro.floor.encounters[0]?.aiState).toBe('chasing');
    expect(reAggro.floor.encounters[0]?.pos).toEqual({ x: 18, y: 1 });
    expect(reAggro.movedEncounters).toEqual([
      {
        encounterId: 'enc-far-lost',
        from: { x: 19, y: 1 },
        to: { x: 18, y: 1 },
        aiState: 'chasing',
      },
    ]);
  });

  it('keeps chasing around corners without LOS when dist <= leashRadius (e.g. alerted vault sentinels at manhattan === 10)', () => {
    const base = makeSyntheticFloor(WALLED_BAFFLE_ROWS, { x: 1, y: 1 }, { visionRadius: 6 });

    // Encounter at (9, 3): manhattan = |9 - 1| + |3 - 1| = 10 === leashRadius (aggroRadius = 6), no LOS.
    const cornerChaserFloor = deepFreeze({
      ...base,
      encounters: [
        makeEncounter({
          id: 'enc-vault-sentinel',
          pos: { x: 9, y: 3 },
          tier: 'common',
          aiState: 'chasing',
          aggroRadius: 6,
        }),
      ],
    });
    expect(cornerChaserFloor.visible[3 * cornerChaserFloor.width + 9]).toBe(false);

    // Chases step-by-step around the corner along y = 3 toward playerPos (1, 1)
    const step1 = advanceEncounters(cornerChaserFloor);
    expect(step1.triggeredEncounterId).toBeUndefined();
    expect(step1.floor.encounters[0]?.aiState).toBe('chasing');
    expect(step1.floor.encounters[0]?.pos).toEqual({ x: 8, y: 3 });
    expect(step1.movedEncounters).toEqual([
      {
        encounterId: 'enc-vault-sentinel',
        from: { x: 9, y: 3 },
        to: { x: 8, y: 3 },
        aiState: 'chasing',
      },
    ]);

    const step2 = advanceEncounters(deepFreeze(step1.floor));
    expect(step2.floor.encounters[0]?.aiState).toBe('chasing');
    expect(step2.floor.encounters[0]?.pos).toEqual({ x: 7, y: 3 });

    // Also verify exact boundary dist === 10 at (11, 1) (hidden behind wall column) stays chasing on this turn
    const upperCornerFloor = deepFreeze({
      ...base,
      encounters: [
        makeEncounter({
          id: 'enc-boundary-10',
          pos: { x: 11, y: 1 }, // manhattan = 10 === leashRadius
          tier: 'common',
          aiState: 'chasing',
          aggroRadius: 6,
        }),
      ],
    });
    const upperStep = advanceEncounters(upperCornerFloor);
    expect(upperStep.floor.encounters[0]?.aiState).toBe('chasing');
    expect(upperStep.movedEncounters.length).toBe(1);
    expect(upperStep.movedEncounters[0]?.encounterId).toBe('enc-boundary-10');
  });

  it('continues chasing past leashRadius when unobstructed full-map geometric LOS exists (straight corridor and long open diagonal)', () => {
    // 1. Straight open corridor: visionRadius = 6 so floor.visible is false at dist = 12 and dist = 18,
    //    yet wall-free geometric sightline exists -> both keep chasing (proves LOS is NOT truncated to aggroRadius/visionRadius).
    const corridorBase = makeSyntheticFloor(OPEN_CORRIDOR_ROWS, { x: 1, y: 1 }, { visionRadius: 6 });
    const straightFloor = deepFreeze({
      ...corridorBase,
      encounters: [
        makeEncounter({
          id: 'enc-open-12',
          pos: { x: 13, y: 1 }, // manhattan = 12 > leashRadius 10
          aiState: 'chasing',
          aggroRadius: 6,
        }),
        makeEncounter({
          id: 'enc-open-18',
          pos: { x: 19, y: 1 }, // manhattan = 18 > leashRadius 10
          aiState: 'chasing',
          aggroRadius: 6,
        }),
      ],
    });
    expect(straightFloor.visible[1 * straightFloor.width + 13]).toBe(false);
    expect(straightFloor.visible[1 * straightFloor.width + 19]).toBe(false);

    const straightRes = advanceEncounters(straightFloor);
    expect(straightRes.triggeredEncounterId).toBeUndefined();
    expect(straightRes.floor.encounters[0]?.aiState).toBe('chasing');
    expect(straightRes.floor.encounters[0]?.pos).toEqual({ x: 12, y: 1 });
    expect(straightRes.floor.encounters[1]?.aiState).toBe('chasing');
    expect(straightRes.floor.encounters[1]?.pos).toEqual({ x: 18, y: 1 });
    expect(straightRes.movedEncounters).toEqual([
      { encounterId: 'enc-open-12', from: { x: 13, y: 1 }, to: { x: 12, y: 1 }, aiState: 'chasing' },
      { encounterId: 'enc-open-18', from: { x: 19, y: 1 }, to: { x: 18, y: 1 }, aiState: 'chasing' },
    ]);

    // 2. Long open diagonal where Euclidean dist (sqrt(12^2 + 12^2) = 16.97) exceeds max(width, height) = 15:
    //    must still recognize unobstructed geometric sightline via width + height radius!
    const openRoomRows: string[] = [
      '###############',
      ...Array.from({ length: 13 }, () => '#.............#'),
      '###############',
    ];
    const diagBase = makeSyntheticFloor(openRoomRows, { x: 1, y: 1 }, { visionRadius: 6 });
    const diagFloor = deepFreeze({
      ...diagBase,
      encounters: [
        makeEncounter({
          id: 'enc-open-diag',
          pos: { x: 13, y: 13 }, // manhattan = 24, Euclidean = 16.97 > max(15, 15) = 15
          aiState: 'chasing',
          aggroRadius: 6,
        }),
      ],
    });
    const diagRes = advanceEncounters(diagFloor);
    expect(diagRes.floor.encounters[0]?.aiState).toBe('chasing');
    expect(diagRes.movedEncounters.length).toBe(1);
    expect(diagRes.movedEncounters[0]?.encounterId).toBe('enc-open-diag');
  });

  it('applies fallback leashRadius = 10 for missing/non-finite/negative aggroRadius and scales leashRadius = aggroRadius + 4 for high aggroRadius', () => {
    const base = makeSyntheticFloor(WALLED_BAFFLE_ROWS, { x: 1, y: 1 }, { visionRadius: 6 });

    // Non-finite, missing, and negative aggroRadius all fall back to effAggroRadius = 6 -> leashRadius = 10
    const malformedAggroValues: readonly unknown[] = [
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -5,
      '9',
    ];
    for (const badAggro of malformedAggroValues) {
      const atLeash = deepFreeze({
        ...base,
        encounters: [
          {
            ...makeEncounter({ id: 'enc-mal-10', pos: { x: 9, y: 3 }, aiState: 'chasing' }),
            aggroRadius: badAggro as number,
          },
        ],
      });
      const resAt = advanceEncounters(atLeash);
      expect(resAt.floor.encounters[0]?.aiState, `aggroRadius=${String(badAggro)} at dist=10`).toBe('chasing');
      expect(resAt.movedEncounters.length, `aggroRadius=${String(badAggro)} at dist=10 moved`).toBe(1);

      const pastLeash = deepFreeze({
        ...base,
        encounters: [
          {
            ...makeEncounter({ id: 'enc-mal-11', pos: { x: 10, y: 3 }, aiState: 'chasing' }),
            aggroRadius: badAggro as number,
          },
        ],
      });
      const resPast = advanceEncounters(pastLeash);
      expect(resPast.floor.encounters[0]?.aiState, `aggroRadius=${String(badAggro)} at dist=11`).toBe('idle');
      expect(resPast.movedEncounters, `aggroRadius=${String(badAggro)} at dist=11 moved`).toEqual([]);
    }

    // High aggroRadius = 9 -> leashRadius = Math.max(9 + 4, 10) = 13
    const highAt13 = deepFreeze({
      ...base,
      encounters: [
        makeEncounter({
          id: 'enc-high-13',
          pos: { x: 12, y: 3 }, // manhattan = |12-1| + |3-1| = 13 === leashRadius
          aiState: 'chasing',
          aggroRadius: 9,
        }),
      ],
    });
    const res13 = advanceEncounters(highAt13);
    expect(res13.floor.encounters[0]?.aiState).toBe('chasing');
    expect(res13.floor.encounters[0]?.pos).toEqual({ x: 11, y: 3 });
    expect(res13.movedEncounters.length).toBe(1);

    const highAt14 = deepFreeze({
      ...base,
      encounters: [
        makeEncounter({
          id: 'enc-high-14',
          pos: { x: 13, y: 3 }, // manhattan = |13-1| + |3-1| = 14 > 13
          aiState: 'chasing',
          aggroRadius: 9,
        }),
      ],
    });
    const res14 = advanceEncounters(highAt14);
    expect(res14.floor.encounters[0]?.aiState).toBe('idle');
    expect(res14.floor.encounters[0]?.pos).toEqual({ x: 13, y: 3 });
    expect(res14.movedEncounters).toEqual([]);
  });

  it('keeps boss encounters exempt from leash de-aggro once awakened', () => {
    const base = makeSyntheticFloor(WALLED_BAFFLE_ROWS, { x: 1, y: 1 }, {
      isBossFloor: true,
      stairsUnlocked: false,
      visionRadius: 6,
    });
    const bossFloor = deepFreeze({
      ...base,
      encounters: [
        makeEncounter({
          id: 'boss-relentless',
          speciesId: 'boss_ruin_warden',
          pos: { x: 17, y: 3 }, // manhattan = 18 > leashRadius, no LOS
          tier: 'boss',
          aiState: 'chasing',
          aggroRadius: 7,
        }),
      ],
    });

    const res = advanceEncounters(bossFloor);
    expect(res.triggeredEncounterId).toBeUndefined();
    expect(res.floor.encounters[0]?.aiState).toBe('chasing');
    expect(res.floor.encounters[0]?.pos).toEqual({ x: 16, y: 3 });
    expect(res.movedEncounters).toEqual([
      {
        encounterId: 'boss-relentless',
        from: { x: 17, y: 3 },
        to: { x: 16, y: 3 },
        aiState: 'chasing',
      },
    ]);
  });

  it('preserves 2-pass order-invariance when a far encounter would de-aggro on the same turn another encounter triggers combat or moves', () => {
    const base = makeSyntheticFloor(WALLED_BAFFLE_ROWS, { x: 1, y: 1 }, { visionRadius: 6 });

    const encFar = makeEncounter({
      id: 'enc-far-leash',
      pos: { x: 19, y: 1 }, // manhattan = 18 > 10, no LOS -> would de-aggro in Pass 2
      aiState: 'chasing',
      aggroRadius: 6,
    });
    const encAdj = makeEncounter({
      id: 'enc-adj-trigger',
      pos: { x: 1, y: 2 }, // manhattan = 1 -> triggers immediate combat in Pass 1
      aiState: 'chasing',
      aggroRadius: 6,
    });

    // 1. Combat-trigger turn: Pass 1 short-circuits identically in both array orders without mutating encFar
    const combatAB = deepFreeze({ ...base, encounters: [encFar, encAdj] });
    const combatBA = deepFreeze({ ...base, encounters: [encAdj, encFar] });
    const resCombatAB = advanceEncounters(combatAB);
    const resCombatBA = advanceEncounters(combatBA);

    expect(resCombatAB.triggeredEncounterId).toBe('enc-adj-trigger');
    expect(resCombatAB.movedEncounters).toEqual([]);
    expect(resCombatAB.floor).toBe(combatAB);
    expect(resCombatAB.floor.encounters[0]?.aiState).toBe('chasing');

    expect(resCombatBA.triggeredEncounterId).toBe('enc-adj-trigger');
    expect(resCombatBA.movedEncounters).toEqual([]);
    expect(resCombatBA.floor).toBe(combatBA);
    expect(resCombatBA.floor.encounters[1]?.aiState).toBe('chasing');

    // 2. Non-combat turn: encFar de-aggros while encNear moves identically regardless of array order
    const encNear = makeEncounter({
      id: 'enc-near-move',
      pos: { x: 5, y: 3 }, // manhattan = 6 <= 10, no LOS -> chases left to (4, 3)
      aiState: 'chasing',
      aggroRadius: 6,
    });
    const moveAB = deepFreeze({ ...base, encounters: [encFar, encNear] });
    const moveBA = deepFreeze({ ...base, encounters: [encNear, encFar] });
    const resMoveAB = advanceEncounters(moveAB);
    const resMoveBA = advanceEncounters(moveBA);

    expect(resMoveAB.triggeredEncounterId).toBeUndefined();
    expect(resMoveAB.movedEncounters).toEqual([
      { encounterId: 'enc-near-move', from: { x: 5, y: 3 }, to: { x: 4, y: 3 }, aiState: 'chasing' },
    ]);
    expect(resMoveAB.floor.encounters[0]).toEqual({ ...encFar, aiState: 'idle' });
    expect(resMoveAB.floor.encounters[1]).toEqual({ ...encNear, pos: { x: 4, y: 3 } });

    expect(resMoveBA.triggeredEncounterId).toBeUndefined();
    expect(resMoveBA.movedEncounters).toEqual([
      { encounterId: 'enc-near-move', from: { x: 5, y: 3 }, to: { x: 4, y: 3 }, aiState: 'chasing' },
    ]);
    expect(resMoveBA.floor.encounters[0]).toEqual({ ...encNear, pos: { x: 4, y: 3 } });
    expect(resMoveBA.floor.encounters[1]).toEqual({ ...encFar, aiState: 'idle' });
  });
});
