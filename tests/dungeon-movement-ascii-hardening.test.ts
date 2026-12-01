import { describe, expect, it } from 'vitest';
import {
  advanceEncounters,
  alertEncountersNear,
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
  Point,
  Room,
  SanctuaryNode,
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
