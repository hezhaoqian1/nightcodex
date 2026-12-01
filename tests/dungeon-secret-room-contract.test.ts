import { describe, expect, it } from 'vitest';
import * as dungeonModule from '../src/sim/dungeon';
import {
  advanceEncounters,
  findPath,
  generateDungeonFloor,
  markSecretRoomClaimed,
  movePlayer,
  renderDungeonAscii,
  revealSecretRoom,
  updateFloorVisibility,
  validateDungeonBatch,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import type {
  AltarNode,
  DungeonConfig,
  DungeonFloor,
  DungeonRng,
  EliteTrialNode,
  EncounterNode,
  Point,
  RevealSecretRoomResult,
  Room,
  SanctuaryNode,
  SecretRoomKind,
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

function makeSparseWithEntry<T>(entry: T): readonly T[] {
  const arr = new Array<T>(2);
  arr[1] = entry;
  return arr;
}

interface SyntheticOverrides {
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
  readonly secretRooms?: readonly SecretRoomNode[];
}

function makeSyntheticFloor(
  rows: readonly string[],
  playerPos: Point,
  overrides: SyntheticOverrides = {},
): DungeonFloor {
  const height = rows.length;
  const width = rows[0]?.length ?? 0;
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
        center: playerPos,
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
    ...(overrides.secretRooms !== undefined ? { secretRooms: overrides.secretRooms } : {}),
    visionRadius: overrides.visionRadius ?? 7,
    visible: new Array<boolean>(total).fill(false),
    explored: new Array<boolean>(total).fill(false),
  };

  return updateFloorVisibility(base);
}

/**
 * Standard valid 10x9 2-room floor (spawn + stairs) plus an isolated 2x3 secret
 * chamber behind a cracked wall at (4, 2):
 *
 *   0123456789
 * 0 ##########
 * 1 #...#..###  spawn (1..3, 1..3), wall (4, 1..3), secret chamber (5..6, 1..3)
 * 2 #...#..###  crackedWall at (4, 2), secret reward pos at (6, 2)
 * 3 #...#..###
 * 4 ##,#######  corridor at (2, 4)
 * 5 #...######  stairs room (1..3, 5..7)
 * 6 #...######
 * 7 #..>######  stairs_down at (3, 7)
 * 8 ##########
 */
function makeStandardSecretFloor(
  secretOverrides: Partial<SecretRoomNode> = {},
  floorOverrides: Partial<SyntheticOverrides> & { readonly playerPos?: Point } = {},
): DungeonFloor {
  const rows = [
    '##########',
    '#...#..###',
    '#...#..###',
    '#...#..###',
    '##,#######',
    '#...######',
    '#...######',
    '#..>######',
    '##########',
  ];
  const rooms: readonly Room[] = floorOverrides.rooms ?? [
    { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
    { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
  ];
  const defaultChamber: readonly Point[] = [
    { x: 5, y: 1 },
    { x: 6, y: 1 },
    { x: 5, y: 2 },
    { x: 6, y: 2 },
    { x: 5, y: 3 },
    { x: 6, y: 3 },
  ];
  const secretRoom: SecretRoomNode = {
    id: 'id' in secretOverrides ? (secretOverrides.id as string) : 'secret_1',
    crackedWallPos:
      'crackedWallPos' in secretOverrides
        ? (secretOverrides.crackedWallPos as Point)
        : { x: 4, y: 2 },
    pos: 'pos' in secretOverrides ? (secretOverrides.pos as Point) : { x: 6, y: 2 },
    chamberTiles:
      'chamberTiles' in secretOverrides
        ? (secretOverrides.chamberTiles as readonly Point[])
        : defaultChamber,
    kind:
      'kind' in secretOverrides
        ? (secretOverrides.kind as SecretRoomKind)
        : 'relic_cache',
    revealed:
      'revealed' in secretOverrides ? (secretOverrides.revealed as boolean) : false,
    claimed:
      'claimed' in secretOverrides ? (secretOverrides.claimed as boolean) : false,
  };

  return makeSyntheticFloor(rows, floorOverrides.playerPos ?? { x: 2, y: 2 }, {
    ...floorOverrides,
    rooms,
    secretRooms: floorOverrides.secretRooms ?? [secretRoom],
  });
}

function makeEncounter(overrides: Partial<EncounterNode> = {}): EncounterNode {
  return {
    id: overrides.id ?? 'enc_1',
    speciesId: overrides.speciesId ?? 'corrode_moss',
    pos: overrides.pos ?? { x: 2, y: 6 },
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

function makeTrap(overrides: Partial<TrapNode> = {}): TrapNode {
  return {
    id: overrides.id ?? 'trap_1',
    pos: overrides.pos ?? { x: 2, y: 4 },
    kind: overrides.kind ?? 'spike_plate',
    triggered: overrides.triggered ?? false,
    disarmed: overrides.disarmed ?? false,
    visible: overrides.visible ?? true,
  };
}

describe('Round 4B Split 1: Barrel re-exports & opt-in config contract', () => {
  it('re-exports revealSecretRoom and markSecretRoomClaimed from src/sim/dungeon', () => {
    expect(typeof dungeonModule.revealSecretRoom).toBe('function');
    expect(typeof dungeonModule.markSecretRoomClaimed).toBe('function');
    expect(dungeonModule.revealSecretRoom).toBe(revealSecretRoom);
    expect(dungeonModule.markSecretRoomClaimed).toBe(markSecretRoomClaimed);
  });

  it('accepts includeSecretRoom?: boolean on DungeonConfig and keeps default secretRoomCount at 0', () => {
    const cfgFalse: DungeonConfig = { floorIndex: 1, includeSecretRoom: false };
    const cfgOmitted: DungeonConfig = { floorIndex: 1 };
    const fFalse = generateDungeonFloor(createTestRng(4242), cfgFalse);
    const fOmitted = generateDungeonFloor(createTestRng(4242), cfgOmitted);

    expect(fFalse).toEqual(fOmitted);
    expect(fOmitted.secretRooms).toBeUndefined();

    const val = validateDungeonFloor(fOmitted);
    expect(val.ok).toBe(true);
    expect(val.metrics.secretRoomCount).toBe(0);

    const batch = validateDungeonBatch([101, 202, 303], (seed) =>
      generateDungeonFloor(createTestRng(seed), { floorIndex: 1 }),
    );
    expect(batch.failedSeeds).toBe(0);
    expect(batch.secretRoomCount).toEqual({ min: 0, max: 0, avg: 0 });
  });

  it('supports all three SecretRoomKind values cleanly in validateDungeonFloor', () => {
    const kinds: readonly SecretRoomKind[] = [
      'relic_cache',
      'shrine_alcove',
      'lore_vault',
    ];
    for (const kind of kinds) {
      const floor = makeStandardSecretFloor({ kind });
      const res = validateDungeonFloor(floor);
      expect(res.ok, `kind=${kind}: ${res.errors.join('; ')}`).toBe(true);
      expect(res.errors).toEqual([]);
      expect(res.metrics.secretRoomCount).toBe(1);
    }
  });
});

describe('Round 4B Split 1: Validator valid unrevealed, revealed, claimed & batch metrics', () => {
  it('accepts a valid unrevealed secret room without flagging its isolated chamberTiles as an unreachable walkable pocket', () => {
    const floor = deepFreeze(makeStandardSecretFloor());
    const res = validateDungeonFloor(floor);
    expect(res.ok, res.errors.join('; ')).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.metrics.secretRoomCount).toBe(1);
  });

  it('still catches a stray disconnected walkable tile outside chamberTiles even when a valid unrevealed secret room exists', () => {
    const base = makeStandardSecretFloor();
    const tiles = base.tiles.slice();
    // (8, 7) is isolated in the wall mass and NOT listed in chamberTiles
    tiles[7 * base.width + 8] = 'floor';
    const withStray: DungeonFloor = { ...base, tiles };

    const res = validateDungeonFloor(withStray);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => /unreachable walkable pocket/i.test(e))).toBe(true);
  });

  it('validates multiple secret rooms (unrevealed + revealed) and aggregates secretRoomCount in validateDungeonBatch', () => {
    const cleanRows = [
      '#########',
      '#...#..##',
      '#...#..##',
      '#...#..##',
      '##,######',
      '#...#..##',
      '#...#..##',
      '#..>#..##',
      '#########',
    ];
    const rooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
    ];
    const sr1: SecretRoomNode = {
      id: 'sr_top',
      crackedWallPos: { x: 4, y: 2 },
      pos: { x: 6, y: 2 },
      chamberTiles: [
        { x: 5, y: 1 },
        { x: 6, y: 1 },
        { x: 5, y: 2 },
        { x: 6, y: 2 },
        { x: 5, y: 3 },
        { x: 6, y: 3 },
      ],
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };
    const sr2: SecretRoomNode = {
      id: 'sr_bottom',
      crackedWallPos: { x: 4, y: 6 },
      pos: { x: 6, y: 6 },
      chamberTiles: [
        { x: 5, y: 5 },
        { x: 6, y: 5 },
        { x: 5, y: 6 },
        { x: 6, y: 6 },
        { x: 5, y: 7 },
        { x: 6, y: 7 },
      ],
      kind: 'lore_vault',
      revealed: false,
      claimed: false,
    };
    const twoSecretFloor = makeSyntheticFloor(cleanRows, { x: 2, y: 2 }, {
      rooms,
      secretRooms: [sr1, sr2],
    });
    const res2 = validateDungeonFloor(twoSecretFloor);
    expect(res2.ok, res2.errors.join('; ')).toBe(true);
    expect(res2.metrics.secretRoomCount).toBe(2);

    // Reveal only the top room -> still valid with 1 revealed + 1 unrevealed
    const rev1 = revealSecretRoom(twoSecretFloor, 'sr_top');
    expect(rev1.revealed).toBe(true);
    const valRev1 = validateDungeonFloor(rev1.floor);
    expect(valRev1.ok, valRev1.errors.join('; ')).toBe(true);
    expect(valRev1.metrics.secretRoomCount).toBe(2);

    // Batch aggregation across 0, 1, and 2 secret rooms
    const zeroFloor = generateDungeonFloor(createTestRng(77), { floorIndex: 1 });
    const oneFloor = makeStandardSecretFloor();
    const floors = [zeroFloor, oneFloor, rev1.floor];
    const batch = validateDungeonBatch([0, 1, 2], (_seed, idx) => floors[idx] ?? zeroFloor);
    expect(batch.failedSeeds).toBe(0);
    expect(batch.secretRoomCount).toEqual({ min: 0, max: 2, avg: 1 });
  });

  it('passes trap-free bypass and non-elite bypass cleanly when combined with unrevealed or revealed secret rooms', () => {
    // 13x9 floor:
    // Spawn: x=1..3, y=1..3
    // Normal: x=6..8, y=1..3 (loop via top corridor y=1 with trap at (4,1) and bottom corridor y=3)
    // Stairs: x=1..3, y=5..7 (connected via corridor x=2,y=4)
    // Elite side room: x=6..8, y=5..7 (connected via x=4..5, y=6 and x=6, y=4)
    // Secret room: x=10..11, y=1..3 behind crackedWall (9,2)
    const exactRows = [
      '#############',
      '#...,,...#..#',
      '#...##...#..#',
      '#...,,...#..#',
      '##,###,######',
      '#...##...####',
      '#...,,...####',
      '#..>##...####',
      '#############',
    ];
    const rooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 6, y: 1, width: 3, height: 3, center: { x: 7, y: 2 }, kind: 'normal' },
      { id: 2, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
      { id: 3, x: 6, y: 5, width: 3, height: 3, center: { x: 7, y: 6 }, kind: 'elite' },
    ];
    const trial: EliteTrialNode = {
      id: 'trial_1',
      pos: { x: 7, y: 6 },
      kind: 'iron_gauntlet',
      rewardKind: 'rare_relic',
      resolved: false,
    };
    const trap = makeTrap({ id: 'trap_top', pos: { x: 4, y: 1 } });
    const secret: SecretRoomNode = {
      id: 'sr_side',
      crackedWallPos: { x: 9, y: 2 },
      pos: { x: 11, y: 2 },
      chamberTiles: [
        { x: 10, y: 1 },
        { x: 11, y: 1 },
        { x: 10, y: 2 },
        { x: 11, y: 2 },
        { x: 10, y: 3 },
        { x: 11, y: 3 },
      ],
      kind: 'shrine_alcove',
      revealed: false,
      claimed: false,
    };

    const floor = makeSyntheticFloor(exactRows, { x: 2, y: 2 }, {
      rooms,
      eliteTrials: [trial],
      traps: [trap],
      secretRooms: [secret],
    });
    const valUnrevealed = validateDungeonFloor(floor);
    expect(valUnrevealed.ok, valUnrevealed.errors.join('; ')).toBe(true);

    const rev = revealSecretRoom(floor, 'sr_side');
    expect(rev.revealed).toBe(true);
    const valRevealed = validateDungeonFloor(rev.floor);
    expect(valRevealed.ok, valRevealed.errors.join('; ')).toBe(true);

    // Mid-run with player standing inside the revealed secret room
    const playerInside = updateFloorVisibility({
      ...rev.floor,
      playerPos: { x: 11, y: 2 },
    });
    const valInside = validateDungeonFloor(playerInside, {
      allowPlayerOutsideSpawn: true,
    });
    expect(valInside.ok, valInside.errors.join('; ')).toBe(true);

    // Mid-run with player standing on opened crackedWallPos (9, 2)
    const playerOnDoor = updateFloorVisibility({
      ...rev.floor,
      playerPos: { x: 9, y: 2 },
    });
    const valOnDoor = validateDungeonFloor(playerOnDoor, {
      allowPlayerOutsideSpawn: true,
    });
    expect(valOnDoor.ok, valOnDoor.errors.join('; ')).toBe(true);

    // Mid-run with player standing directly on the active trap (4, 1) while
    // active trap + elite trial + revealed secret room coexist simultaneously
    const playerOnTrap = updateFloorVisibility({
      ...rev.floor,
      playerPos: { x: 4, y: 1 },
    });
    const valOnTrap = validateDungeonFloor(playerOnTrap, {
      allowPlayerOutsideSpawn: true,
    });
    expect(valOnTrap.ok, valOnTrap.errors.join('; ')).toBe(true);
  });

  it('supports a minimal 1-tile secret chamber (chamberTiles: [pos]) across full reveal -> move -> claim lifecycle', () => {
    const rows = [
      '########',
      '#...####',
      '#...#.##',
      '#...####',
      '##,#####',
      '#...####',
      '#...####',
      '#..>####',
      '########',
    ];
    const rooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
    ];
    const sr: SecretRoomNode = {
      id: 'sr_tiny',
      crackedWallPos: { x: 4, y: 2 },
      pos: { x: 5, y: 2 },
      chamberTiles: [{ x: 5, y: 2 }],
      kind: 'lore_vault',
      revealed: false,
      claimed: false,
    };
    const floor = deepFreeze(
      makeSyntheticFloor(rows, { x: 3, y: 2 }, { rooms, secretRooms: [sr] }),
    );
    expect(validateDungeonFloor(floor).ok).toBe(true);

    const rev = revealSecretRoom(floor, { x: 4, y: 2 });
    expect(rev.revealed).toBe(true);
    expect(validateDungeonFloor(rev.floor).ok).toBe(true);

    const step1 = movePlayer(rev.floor, 'right');
    expect(step1.outcome).toBe('moved');
    const step2 = movePlayer(step1.floor, 'right');
    expect(step2.outcome).toBe('secret');
    expect(step2.secretRoomId).toBe('sr_tiny');

    const claimed = markSecretRoomClaimed(step2.floor, 'sr_tiny');
    expect(validateDungeonFloor(claimed, { allowPlayerOutsideSpawn: true }).ok).toBe(true);
    const stepOut = movePlayer(claimed, 'left').floor;
    expect(movePlayer(stepOut, 'right').outcome).toBe('moved');
  });
});

describe('Round 4B Split 1: revealSecretRoom pure helper', () => {
  it('reveals by ID, carves wall -> floor, recomputes FOV/explored, preserves immutability, is idempotent, and validates cleanly', () => {
    const base = deepFreeze(makeStandardSecretFloor({}, { playerPos: { x: 3, y: 2 }, visionRadius: 6 }));
    const wallIdx = 2 * base.width + 4;
    const interiorIdx = 2 * base.width + 5;
    const rewardIdx = 2 * base.width + 6;

    // Before reveal: cracked wall is opaque 'wall'; interior chamber is hidden from FOV
    expect(base.tiles[wallIdx]).toBe('wall');
    expect(base.visible[wallIdx]).toBe(true);
    expect(base.visible[interiorIdx]).toBe(false);
    expect(base.explored[interiorIdx]).toBe(false);
    expect(base.visible[rewardIdx]).toBe(false);
    expect(base.explored[rewardIdx]).toBe(false);

    const res: RevealSecretRoomResult = revealSecretRoom(base, 'secret_1');
    expect(res.revealed).toBe(true);
    expect(res.secretRoomId).toBe('secret_1');
    expect(res.floor).not.toBe(base);

    // Cracked wall became 'floor', secret room marked revealed: true, claimed still false
    expect(res.floor.tiles[wallIdx]).toBe('floor');
    expect(res.floor.secretRooms?.[0]?.revealed).toBe(true);
    expect(res.floor.secretRooms?.[0]?.claimed).toBe(false);

    // FOV & explored immediately updated through the opened passage
    expect(res.floor.visible[wallIdx]).toBe(true);
    expect(res.floor.visible[interiorIdx]).toBe(true);
    expect(res.floor.explored[interiorIdx]).toBe(true);
    expect(res.floor.visible[rewardIdx]).toBe(true);
    expect(res.floor.explored[rewardIdx]).toBe(true);

    // Input remained untouched
    expect(base.tiles[wallIdx]).toBe('wall');
    expect(base.secretRooms?.[0]?.revealed).toBe(false);

    // Revealed floor passes validator in mid-run and fresh mode
    const val = validateDungeonFloor(res.floor, { allowPlayerOutsideSpawn: true });
    expect(val.ok, val.errors.join('; ')).toBe(true);

    // Idempotent second call (by ID and by Point) returns exact same reference
    const frozenRevealed = deepFreeze(res.floor);
    const secondById = revealSecretRoom(frozenRevealed, 'secret_1');
    expect(secondById.revealed).toBe(false);
    expect(secondById.secretRoomId).toBeUndefined();
    expect(secondById.floor).toBe(frozenRevealed);

    const secondByPos = revealSecretRoom(frozenRevealed, { x: 4, y: 2 });
    expect(secondByPos.revealed).toBe(false);
    expect(secondByPos.secretRoomId).toBeUndefined();
    expect(secondByPos.floor).toBe(frozenRevealed);
  });

  it('reveals identically when addressed by crackedWallPos Point', () => {
    const base = deepFreeze(makeStandardSecretFloor({}, { playerPos: { x: 3, y: 2 } }));
    const byId = revealSecretRoom(base, 'secret_1');
    const byPos = revealSecretRoom(base, { x: 4, y: 2 });

    expect(byPos.revealed).toBe(true);
    expect(byPos.secretRoomId).toBe('secret_1');
    expect(byPos.floor).toEqual(byId.floor);

    // Non-matching point (e.g. pos instead of crackedWallPos) fails closed
    const wrongPos = revealSecretRoom(base, { x: 6, y: 2 });
    expect(wrongPos.revealed).toBe(false);
    expect(wrongPos.secretRoomId).toBeUndefined();
    expect(wrongPos.floor).toBe(base);
  });

  it('refuses outer-perimeter border crackedWallPos, non-wall tiles, already-claimed nodes, and malformed inputs without throwing or mutating', () => {
    const base = makeStandardSecretFloor();

    // Outer perimeter coordinates (all 4 borders)
    const borderPoints: readonly Point[] = [
      { x: 0, y: 2 },
      { x: base.width - 1, y: 2 },
      { x: 4, y: 0 },
      { x: 4, y: base.height - 1 },
    ];
    for (const bp of borderPoints) {
      const borderFloor = deepFreeze(makeStandardSecretFloor({ crackedWallPos: bp }));
      const resId = revealSecretRoom(borderFloor, 'secret_1');
      expect(resId.revealed).toBe(false);
      expect(resId.floor).toBe(borderFloor);
      expect(resId.floor.tiles[bp.y * base.width + bp.x]).toBe('wall');

      const resPos = revealSecretRoom(borderFloor, bp);
      expect(resPos.revealed).toBe(false);
      expect(resPos.floor).toBe(borderFloor);
    }

    // Non-wall crackedWallPos fails closed
    const nonWallTiles = base.tiles.slice();
    nonWallTiles[2 * base.width + 4] = 'floor';
    const alreadyOpenFloor = deepFreeze({ ...base, tiles: nonWallTiles });
    expect(revealSecretRoom(alreadyOpenFloor, 'secret_1').revealed).toBe(false);
    expect(revealSecretRoom(alreadyOpenFloor, 'secret_1').floor).toBe(alreadyOpenFloor);

    // Corrupted claimed: true while revealed: false fails closed
    const corruptClaimed = deepFreeze(makeStandardSecretFloor({ revealed: false, claimed: true }));
    expect(revealSecretRoom(corruptClaimed, 'secret_1').revealed).toBe(false);
    expect(revealSecretRoom(corruptClaimed, 'secret_1').floor).toBe(corruptClaimed);

    // Corrupted non-boolean flags fail closed
    for (const badFlag of [undefined, null, 0, '', 'false', 1]) {
      const badRev = deepFreeze({
        ...base,
        secretRooms: [{ ...base.secretRooms?.[0], revealed: badFlag } as unknown as SecretRoomNode],
      });
      expect(revealSecretRoom(badRev, 'secret_1').revealed).toBe(false);
      expect(revealSecretRoom(badRev, 'secret_1').floor).toBe(badRev);

      const badClm = deepFreeze({
        ...base,
        secretRooms: [{ ...base.secretRooms?.[0], claimed: badFlag } as unknown as SecretRoomNode],
      });
      expect(revealSecretRoom(badClm, 'secret_1').revealed).toBe(false);
      expect(revealSecretRoom(badClm, 'secret_1').floor).toBe(badClm);
    }

    // Malformed floor / argument / container inputs fail closed without throwing
    for (const badFloor of [null, undefined, 42, 'bad', []]) {
      const res = revealSecretRoom(badFloor as unknown as DungeonFloor, 'secret_1');
      expect(res.revealed).toBe(false);
      expect(res.floor).toBe(badFloor);
    }
    const frozenBase = deepFreeze(base);
    for (const badArg of [
      null,
      undefined,
      123,
      true,
      [4, 2],
      Object.assign([4, 2], { x: 4, y: 2 }),
      { x: 4.5, y: 2 },
      { x: Number.NaN, y: 2 },
      { x: -1, y: 2 },
      'unknown_id',
    ]) {
      const res = revealSecretRoom(frozenBase, badArg as unknown as string);
      expect(res.revealed).toBe(false);
      expect(res.floor).toBe(frozenBase);
    }
    for (const badList of [undefined, null, {}, 42, [null], new Array(2)]) {
      const f = { ...base, secretRooms: badList as unknown as readonly SecretRoomNode[] };
      const res = revealSecretRoom(f, 'secret_1');
      expect(res.revealed).toBe(false);
      expect(res.floor).toBe(f);
    }

    // Leading null / sparse / array entries are skipped to reveal a valid trailing secret room
    const validSr = base.secretRooms?.[0];
    expect(validSr).toBeDefined();
    if (validSr !== undefined) {
      const arraySr = Object.assign([], validSr);
      const mixedFloor = deepFreeze({
        ...base,
        secretRooms: [null, arraySr, validSr] as unknown as readonly SecretRoomNode[],
      });
      const mixedRes = revealSecretRoom(mixedFloor, 'secret_1');
      expect(mixedRes.revealed).toBe(true);
      expect(mixedRes.secretRoomId).toBe('secret_1');
      expect(mixedRes.floor.secretRooms?.[2]?.revealed).toBe(true);

      const sparseFloor = {
        ...base,
        secretRooms: makeSparseWithEntry(validSr),
      };
      const sparseRes = revealSecretRoom(sparseFloor, { x: 4, y: 2 });
      expect(sparseRes.revealed).toBe(true);
      expect(sparseRes.secretRoomId).toBe('secret_1');
    }
  });
});

describe('Round 4B Split 1: movePlayer ("secret") & markSecretRoomClaimed', () => {
  it('blocks walking into unrevealed cracked wall, then after reveal triggers outcome "secret" on pos and clears after markSecretRoomClaimed', () => {
    const base = deepFreeze(makeStandardSecretFloor({}, { playerPos: { x: 3, y: 2 } }));

    // Unrevealed cracked wall blocks movement
    const blocked = movePlayer(base, 'right');
    expect(blocked.moved).toBe(false);
    expect(blocked.outcome).toBe('blocked');
    expect(blocked.secretRoomId).toBeUndefined();

    // Cannot claim while unrevealed
    expect(markSecretRoomClaimed(base, 'secret_1')).toBe(base);

    // Reveal cracked wall at (4, 2)
    const rev = revealSecretRoom(base, { x: 4, y: 2 });
    expect(rev.revealed).toBe(true);

    // Step into opened doorway (4, 2) -> 'moved'
    const stepDoor = movePlayer(rev.floor, 'right');
    expect(stepDoor.moved).toBe(true);
    expect(stepDoor.outcome).toBe('moved');
    expect(stepDoor.floor.playerPos).toEqual({ x: 4, y: 2 });
    expect(
      validateDungeonFloor(stepDoor.floor, { allowPlayerOutsideSpawn: true }).ok,
    ).toBe(true);

    // Step into non-pos interior chamber tile (5, 2) -> 'moved'
    const stepChamber = movePlayer(stepDoor.floor, 'right');
    expect(stepChamber.moved).toBe(true);
    expect(stepChamber.outcome).toBe('moved');
    expect(stepChamber.secretRoomId).toBeUndefined();
    expect(stepChamber.floor.playerPos).toEqual({ x: 5, y: 2 });

    // Step onto secretRoom.pos (6, 2) -> 'secret' with secretRoomId
    const stepReward = movePlayer(stepChamber.floor, 'right');
    expect(stepReward.moved).toBe(true);
    expect(stepReward.outcome).toBe('secret');
    expect(stepReward.secretRoomId).toBe('secret_1');
    expect(stepReward.floor.playerPos).toEqual({ x: 6, y: 2 });
    expect(stepReward.floor.secretRooms?.[0]?.claimed).toBe(false);
    expect(
      validateDungeonFloor(stepReward.floor, { allowPlayerOutsideSpawn: true }).ok,
    ).toBe(true);

    // Claim immutably via markSecretRoomClaimed
    const frozenAtReward = deepFreeze(stepReward.floor);
    const claimed = markSecretRoomClaimed(frozenAtReward, 'secret_1');
    expect(claimed).not.toBe(frozenAtReward);
    expect(claimed.secretRooms?.[0]?.claimed).toBe(true);
    expect(frozenAtReward.secretRooms?.[0]?.claimed).toBe(false);
    expect(
      validateDungeonFloor(claimed, { allowPlayerOutsideSpawn: true }).ok,
    ).toBe(true);

    // Idempotent second claim returns exact same reference
    const frozenClaimed = deepFreeze(claimed);
    expect(markSecretRoomClaimed(frozenClaimed, 'secret_1')).toBe(frozenClaimed);

    // Stepping off and back onto claimed pos yields plain 'moved'
    const stepBack = movePlayer(claimed, 'left').floor;
    const reStep = movePlayer(stepBack, 'right');
    expect(reStep.moved).toBe(true);
    expect(reStep.outcome).toBe('moved');
    expect(reStep.secretRoomId).toBeUndefined();
  });

  it('respects movePlayer outcome precedence: encounter and stairs beat secret; secret beats trap', () => {
    const base = makeSyntheticFloor(
      [
        '#######',
        '#....>#',
        '#######',
      ],
      { x: 1, y: 1 },
    );

    const makeRevealedSr = (id: string, pos: Point): SecretRoomNode => ({
      id,
      crackedWallPos: { x: 1, y: 1 },
      pos,
      chamberTiles: [pos],
      kind: 'relic_cache',
      revealed: true,
      claimed: false,
    });

    // Encounter beats secret
    const encFloor: DungeonFloor = {
      ...base,
      encounters: [makeEncounter({ id: 'e_top', pos: { x: 2, y: 1 } })],
      secretRooms: [makeRevealedSr('sr_enc', { x: 2, y: 1 })],
    };
    const encRes = movePlayer(encFloor, 'right');
    expect(encRes.moved).toBe(false);
    expect(encRes.outcome).toBe('encounter');
    expect(encRes.encounterId).toBe('e_top');

    // Stairs beat secret
    const stairsFloor: DungeonFloor = {
      ...base,
      playerPos: { x: 4, y: 1 },
      secretRooms: [makeRevealedSr('sr_stairs', { x: 5, y: 1 })],
    };
    const stairsRes = movePlayer(stairsFloor, 'right');
    expect(stairsRes.moved).toBe(true);
    expect(stairsRes.outcome).toBe('stairs');
    expect(stairsRes.secretRoomId).toBeUndefined();

    // Secret beats active trap
    const trapFloor: DungeonFloor = {
      ...base,
      traps: [makeTrap({ id: 't_under', pos: { x: 2, y: 1 } })],
      secretRooms: [makeRevealedSr('sr_trap', { x: 2, y: 1 })],
    };
    const trapRes = movePlayer(trapFloor, 'right');
    expect(trapRes.moved).toBe(true);
    expect(trapRes.outcome).toBe('secret');
    expect(trapRes.secretRoomId).toBe('sr_trap');
  });

  it('hardens movePlayer and markSecretRoomClaimed against malformed containers, non-boolean flags, and duplicate-ID leading entries', () => {
    const base = makeSyntheticFloor(['######', '#....#', '######'], { x: 1, y: 1 });
    const validSr: SecretRoomNode = {
      id: 'sr_valid',
      crackedWallPos: { x: 1, y: 1 },
      pos: { x: 2, y: 1 },
      chamberTiles: [{ x: 2, y: 1 }],
      kind: 'relic_cache',
      revealed: true,
      claimed: false,
    };
    const arraySr = Object.assign([], validSr);
    const arrayPosSr = {
      ...validSr,
      id: 'arr_pos_sr',
      pos: Object.assign([2, 1], { x: 2, y: 1 }),
    };

    const badContainers: readonly unknown[] = [
      {},
      null,
      undefined,
      42,
      [null],
      [undefined],
      new Array(2),
      [{ id: 'no_pos', revealed: true, claimed: false }],
      [{ id: 'null_pos', pos: null, revealed: true, claimed: false }],
      [{ id: 123, pos: { x: 2, y: 1 }, revealed: true, claimed: false }],
      [{ id: 'unrev', pos: { x: 2, y: 1 }, revealed: false, claimed: false }],
      [{ id: 'undef_rev', pos: { x: 2, y: 1 }, claimed: false }],
      [{ id: 'num_rev', pos: { x: 2, y: 1 }, revealed: 1, claimed: false }],
      [{ id: 'undef_clm', pos: { x: 2, y: 1 }, revealed: true }],
      [{ id: 'zero_clm', pos: { x: 2, y: 1 }, revealed: true, claimed: 0 }],
      [{ id: 'empty_clm', pos: { x: 2, y: 1 }, revealed: true, claimed: '' }],
      [arraySr],
      [arrayPosSr],
    ];

    for (const bad of badContainers) {
      const floor = {
        ...base,
        secretRooms: bad as unknown as readonly SecretRoomNode[],
      };
      const stepRes = movePlayer(floor, 'right');
      expect(stepRes.moved).toBe(true);
      expect(stepRes.outcome).toBe('moved');
      expect(stepRes.secretRoomId).toBeUndefined();

      expect(markSecretRoomClaimed(floor, 'sr_valid')).toBe(floor);
    }

    // Corrupted non-boolean flags & unrevealed state fail closed on markSecretRoomClaimed
    // (preventing infinite trigger softlock with movePlayer)
    for (const corruptNode of [
      { ...validSr, revealed: false, claimed: false },
      { ...validSr, revealed: undefined, claimed: false },
      { ...validSr, revealed: 1, claimed: false },
      { ...validSr, revealed: true, claimed: undefined },
      { ...validSr, revealed: true, claimed: 0 },
      { ...validSr, revealed: true, claimed: '' },
    ]) {
      const f = deepFreeze({
        ...base,
        secretRooms: [corruptNode as unknown as SecretRoomNode],
      });
      expect(markSecretRoomClaimed(f, 'sr_valid')).toBe(f);
      const stepRes = movePlayer(f, 'right');
      expect(stepRes.outcome).toBe('moved');
      expect(stepRes.secretRoomId).toBeUndefined();
    }

    // Bad floor & bad id fail closed on markSecretRoomClaimed
    for (const badFloor of [null, undefined, 42, 'x', []]) {
      expect(markSecretRoomClaimed(badFloor as unknown as DungeonFloor, 'sr_valid')).toBe(badFloor);
    }
    const validFloor = deepFreeze({ ...base, secretRooms: [validSr] });
    for (const badId of [null, undefined, 123, {}, []]) {
      expect(markSecretRoomClaimed(validFloor, badId as unknown as string)).toBe(validFloor);
    }

    // Leading null / sparse / already-claimed duplicate skipped so trailing valid entry triggers & claims cleanly
    const leadingClaimed: SecretRoomNode = {
      ...validSr,
      pos: { x: 4, y: 1 },
      claimed: true,
    };
    const mixedFloor = deepFreeze({
      ...base,
      secretRooms: [null, arraySr, leadingClaimed, validSr] as unknown as readonly SecretRoomNode[],
    });
    const res = movePlayer(mixedFloor, 'right');
    expect(res.outcome).toBe('secret');
    expect(res.secretRoomId).toBe('sr_valid');
    const claimed = markSecretRoomClaimed(res.floor, 'sr_valid');
    expect(claimed).not.toBe(res.floor);
    expect(claimed.secretRooms?.[3]?.claimed).toBe(true);
  });
});

describe('Round 4B Split 1: findPath & advanceEncounters secret room avoidance', () => {
  it('blocks monster entry while unrevealed, detours around revealed unclaimed pos, walks over claimed pos, and allows stepping onto opened crackedWallPos', () => {
    // 10x7 floor with open room on left (1..4, 1..5), wall col x=5 (cracked at 5,3),
    // and 3x3 secret chamber on right (6..8, 2..4) with reward pos at (7, 3).
    const cleanRows = [
      '##########',
      '#....#####',
      '#....#...#',
      '#....#...#',
      '#....#...#',
      '#..>.#####',
      '##########',
    ];
    const chamberTiles: readonly Point[] = [
      { x: 6, y: 2 },
      { x: 7, y: 2 },
      { x: 8, y: 2 },
      { x: 6, y: 3 },
      { x: 7, y: 3 },
      { x: 8, y: 3 },
      { x: 6, y: 4 },
      { x: 7, y: 4 },
      { x: 8, y: 4 },
    ];
    const sr: SecretRoomNode = {
      id: 'sr_chase',
      crackedWallPos: { x: 5, y: 3 },
      pos: { x: 7, y: 3 },
      chamberTiles,
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };
    const chaser = makeEncounter({
      id: 'enc_chaser',
      pos: { x: 4, y: 3 },
      aiState: 'chasing',
    });
    const base = makeSyntheticFloor(cleanRows, { x: 2, y: 3 }, {
      rooms: [
        { id: 0, x: 1, y: 1, width: 4, height: 5, center: { x: 2, y: 3 }, kind: 'spawn' },
      ],
      encounters: [chaser],
      secretRooms: [sr],
    });

    // While unrevealed: path into chamber is null
    expect(findPath(base, { x: 4, y: 3 }, { x: 8, y: 3 })).toBeNull();

    // Reveal the secret room and place player at (8, 3) behind unclaimed pos (7, 3)
    const rev = revealSecretRoom(base, 'sr_chase');
    expect(rev.revealed).toBe(true);
    const chaseFloor = updateFloorVisibility({
      ...rev.floor,
      playerPos: { x: 8, y: 3 },
    });

    // findPath with avoidStaticPois: true MUST detour around unclaimed pos (7, 3)
    const detourPath = findPath(chaseFloor, { x: 6, y: 3 }, { x: 8, y: 3 }, {
      avoidStaticPois: true,
    });
    expect(detourPath).not.toBeNull();
    expect(detourPath?.some((p) => p.x === 7 && p.y === 3)).toBe(false);

    // Step 1: chaser at (4, 3) legally steps onto opened crackedWallPos (5, 3)!
    const tick1 = advanceEncounters(chaseFloor);
    expect(tick1.movedEncounters).toHaveLength(1);
    expect(tick1.movedEncounters[0]?.to).toEqual({ x: 5, y: 3 });
    // Mid-run validator MUST accept chasing encounter crossing opened crackedWallPos
    const valTick1 = validateDungeonFloor(tick1.floor, {
      allowPlayerOutsideSpawn: true,
      allowEncountersInSpawn: true,
    });
    expect(valTick1.ok, valTick1.errors.join('; ')).toBe(true);

    // Step 2: chaser steps into (6, 3)
    const tick2 = advanceEncounters(tick1.floor);
    expect(tick2.movedEncounters[0]?.to).toEqual({ x: 6, y: 3 });

    // Step 3: chaser at (6, 3) MUST NOT step onto unclaimed secretRoom.pos (7, 3) — detours to (6, 2) or (6, 4)
    const tick3 = advanceEncounters(tick2.floor);
    expect(tick3.movedEncounters).toHaveLength(1);
    const step3To = tick3.movedEncounters[0]?.to;
    expect(step3To).toBeDefined();
    expect(step3To).not.toEqual({ x: 7, y: 3 });
    expect(step3To?.x).toBe(6);

    // Once claimed, chaser at (6, 3) walks straight over (7, 3) toward player at (8, 3)!
    const claimedAtTick2 = markSecretRoomClaimed(tick2.floor, 'sr_chase');
    expect(claimedAtTick2.secretRooms?.[0]?.claimed).toBe(true);
    const directPath = findPath(claimedAtTick2, { x: 6, y: 3 }, { x: 8, y: 3 }, {
      avoidStaticPois: true,
    });
    expect(directPath).toEqual([
      { x: 6, y: 3 },
      { x: 7, y: 3 },
      { x: 8, y: 3 },
    ]);
    const tickClaimed = advanceEncounters(claimedAtTick2);
    expect(tickClaimed.movedEncounters[0]?.to).toEqual({ x: 7, y: 3 });
    expect(
      validateDungeonFloor(tickClaimed.floor, {
        allowPlayerOutsideSpawn: true,
        allowEncountersInSpawn: true,
      }).ok,
    ).toBe(true);
  });

  it('approaches a player standing on unclaimed secretRoom.pos without stepping onto it, waits in a 1-wide choke, and ignores malformed non-boolean/non-string secretRooms', () => {
    // 1-wide secret corridor: (4,2) doorway -> (5,2) -> (6,2) reward pos -> (7,2) back alcove
    const rows = [
      '##########',
      '#...######',
      '#...#...##',
      '#...######',
      '##,#######',
      '#...######',
      '#...######',
      '#..>######',
      '##########',
    ];
    const rooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
    ];
    const sr: SecretRoomNode = {
      id: 'sr_choke',
      crackedWallPos: { x: 4, y: 2 },
      pos: { x: 6, y: 2 },
      chamberTiles: [
        { x: 5, y: 2 },
        { x: 6, y: 2 },
        { x: 7, y: 2 },
      ],
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };
    const base = makeSyntheticFloor(rows, { x: 2, y: 2 }, { rooms, secretRooms: [sr] });
    const rev = revealSecretRoom(base, 'sr_choke').floor;

    // 1. Player standing ON unclaimed pos (6,2), chaser at (4,2): chaser steps to (5,2), then engages without trampling (6,2)
    const onPosFloor = updateFloorVisibility({
      ...rev,
      playerPos: { x: 6, y: 2 },
      encounters: [makeEncounter({ id: 'e_on', pos: { x: 4, y: 2 }, aiState: 'chasing' })],
    });
    const t1 = advanceEncounters(onPosFloor);
    expect(t1.movedEncounters[0]?.to).toEqual({ x: 5, y: 2 });
    const t2 = advanceEncounters(t1.floor);
    expect(t2.triggeredEncounterId).toBe('e_on');
    expect(t2.floor.encounters[0]?.pos).toEqual({ x: 5, y: 2 });

    // 2. Player behind unclaimed pos at (7,2), chaser at (5,2) in 1-wide choke: no detour -> waits at (5,2)
    const behindPosFloor = updateFloorVisibility({
      ...rev,
      playerPos: { x: 7, y: 2 },
      encounters: [makeEncounter({ id: 'e_wait', pos: { x: 5, y: 2 }, aiState: 'chasing' })],
    });
    expect(
      findPath(behindPosFloor, { x: 5, y: 2 }, { x: 7, y: 2 }, { avoidStaticPois: true }),
    ).toBeNull();
    const waitTick = advanceEncounters(behindPosFloor);
    expect(waitTick.movedEncounters).toEqual([]);
    expect(waitTick.floor.encounters[0]?.pos).toEqual({ x: 5, y: 2 });

    // 3. Corrupted non-boolean claimed or non-string id MUST NOT create an invisible, unclaimable ghost blocker
    for (const corruptSr of [
      { ...sr, revealed: true, claimed: undefined },
      { ...sr, revealed: true, claimed: null },
      { ...sr, revealed: true, claimed: 0 },
      { ...sr, revealed: true, claimed: '' },
      { ...sr, id: 123, revealed: true, claimed: false },
    ]) {
      const corruptFloor = updateFloorVisibility({
        ...behindPosFloor,
        secretRooms: [corruptSr as unknown as SecretRoomNode],
      });
      // movePlayer & renderDungeonAscii already ignore it; findPath & advanceEncounters must agree!
      expect(renderDungeonAscii(corruptFloor, 'full')).not.toContain('?');
      const path = findPath(
        corruptFloor,
        { x: 5, y: 2 },
        { x: 7, y: 2 },
        { avoidStaticPois: true },
      );
      expect(path).toEqual([
        { x: 5, y: 2 },
        { x: 6, y: 2 },
        { x: 7, y: 2 },
      ]);
      const adv = advanceEncounters(corruptFloor);
      expect(adv.movedEncounters[0]?.to).toEqual({ x: 6, y: 2 });
    }
  });
});

describe('Round 4B Split 1: Validator rejects every broken secret-room state', () => {
  it('rejects claimed && !revealed and non-boolean revealed/claimed', () => {
    const claimedUnrev = makeStandardSecretFloor({ revealed: false, claimed: true });
    const res1 = validateDungeonFloor(claimedUnrev);
    expect(res1.ok).toBe(false);
    expect(res1.errors.some((e) => /claimed.*unrevealed/i.test(e))).toBe(true);

    const nonBoolRev = makeStandardSecretFloor({
      revealed: 'false' as unknown as boolean,
    });
    expect(validateDungeonFloor(nonBoolRev).ok).toBe(false);

    const nonBoolClaimed = makeStandardSecretFloor({
      claimed: 0 as unknown as boolean,
    });
    expect(validateDungeonFloor(nonBoolClaimed).ok).toBe(false);
  });

  it('rejects empty, untrimmed, duplicate IDs and invalid or prototype-key kinds', () => {
    expect(validateDungeonFloor(makeStandardSecretFloor({ id: '' })).ok).toBe(false);
    expect(validateDungeonFloor(makeStandardSecretFloor({ id: '  secret_1 ' })).ok).toBe(false);
    expect(
      validateDungeonFloor(makeStandardSecretFloor({ id: 99 as unknown as string })).ok,
    ).toBe(false);

    // Duplicate IDs
    const base = makeStandardSecretFloor();
    const sr = base.secretRooms?.[0];
    expect(sr).toBeDefined();
    if (sr !== undefined) {
      const dupFloor: DungeonFloor = { ...base, secretRooms: [sr, sr] };
      const dupRes = validateDungeonFloor(dupFloor);
      expect(dupRes.ok).toBe(false);
      expect(dupRes.errors.some((e) => /duplicate secret room id/i.test(e))).toBe(true);
    }

    // Invalid kinds including prototype properties
    for (const badKind of ['treasure', '', 'toString', 'constructor', 42, null]) {
      const f = makeStandardSecretFloor({ kind: badKind as unknown as SecretRoomKind });
      const res = validateDungeonFloor(f);
      expect(res.ok, `badKind=${String(badKind)}`).toBe(false);
      expect(res.errors.some((e) => /invalid kind/i.test(e))).toBe(true);
    }
  });

  it('rejects outer-border, out-of-bounds, wrong-tile, or detached crackedWallPos', () => {
    const base = makeStandardSecretFloor();

    // Outer-border crackedWallPos
    for (const bp of [
      { x: 0, y: 2 },
      { x: base.width - 1, y: 2 },
      { x: 4, y: 0 },
      { x: 4, y: base.height - 1 },
    ]) {
      const res = validateDungeonFloor(makeStandardSecretFloor({ crackedWallPos: bp }));
      expect(res.ok, `border (${bp.x},${bp.y})`).toBe(false);
      expect(res.errors.some((e) => /outer wall border/i.test(e))).toBe(true);
    }

    // Out-of-bounds crackedWallPos
    expect(
      validateDungeonFloor(makeStandardSecretFloor({ crackedWallPos: { x: -1, y: 2 } })).ok,
    ).toBe(false);

    // Non-wall crackedWallPos while unrevealed
    const openTiles = base.tiles.slice();
    openTiles[2 * base.width + 4] = 'floor';
    const openUnrevRes = validateDungeonFloor({ ...base, tiles: openTiles });
    expect(openUnrevRes.ok).toBe(false);
    expect(openUnrevRes.errors.some((e) => /must be "wall" while unrevealed/i.test(e))).toBe(true);

    // Wall crackedWallPos while revealed
    const wallRevRes = validateDungeonFloor(makeStandardSecretFloor({ revealed: true }));
    expect(wallRevRes.ok).toBe(false);
    expect(
      wallRevRes.errors.some((e) => /must be walkable "floor" or "corridor" while revealed/i.test(e)),
    ).toBe(true);

    // Corridor tile IS accepted on crackedWallPos when revealed === true
    const corrTiles = base.tiles.slice();
    corrTiles[2 * base.width + 4] = 'corridor';
    const corrRevFloor = updateFloorVisibility({
      ...makeStandardSecretFloor({ revealed: true }),
      tiles: corrTiles,
    });
    const corrRevRes = validateDungeonFloor(corrRevFloor);
    expect(corrRevRes.ok, corrRevRes.errors.join('; ')).toBe(true);

    // stairs_down is REJECTED on crackedWallPos when revealed === true
    const stairsWallTiles = base.tiles.slice();
    stairsWallTiles[2 * base.width + 4] = 'stairs_down';
    const stairsWallRes = validateDungeonFloor(
      updateFloorVisibility({
        ...makeStandardSecretFloor({ revealed: true }),
        tiles: stairsWallTiles,
      }),
    );
    expect(stairsWallRes.ok).toBe(false);

    // crackedWallPos not adjacent to main graph (e.g. (7, 2) on far side of chamber)
    const farWallRes = validateDungeonFloor(
      makeStandardSecretFloor({ crackedWallPos: { x: 7, y: 2 } }),
    );
    expect(farWallRes.ok).toBe(false);
    expect(farWallRes.errors.some((e) => /not adjacent to any reachable main-graph/i.test(e))).toBe(true);

    // crackedWallPos adjacent to main graph but NOT adjacent to chamberTiles (e.g. (4, 5))
    const detachedWallRes = validateDungeonFloor(
      makeStandardSecretFloor({ crackedWallPos: { x: 4, y: 5 } }),
    );
    expect(detachedWallRes.ok).toBe(false);
    expect(detachedWallRes.errors.some((e) => /not adjacent to any tile in chamberTiles/i.test(e))).toBe(true);
  });

  it('rejects leaked unrevealed chamber, unreachable revealed chamber, and internally disconnected chamberTiles', () => {
    const base = makeStandardSecretFloor();

    // Leaked unrevealed chamber: punch a second opening at (4, 1) while crackedWallPos (4, 2) stays 'wall'
    const leakedTiles = base.tiles.slice();
    leakedTiles[1 * base.width + 4] = 'floor';
    const leakedRes = validateDungeonFloor({ ...base, tiles: leakedTiles });
    expect(leakedRes.ok).toBe(false);
    expect(leakedRes.errors.some((e) => /not isolated while unrevealed/i.test(e))).toBe(true);

    // Unreachable chamber after reveal: wall off (5, 1), (5, 2), (5, 3) leaving (6, 2) unreachable
    const rev = revealSecretRoom(base, 'secret_1').floor;
    const blockedRevTiles = rev.tiles.slice();
    blockedRevTiles[1 * rev.width + 5] = 'wall';
    blockedRevTiles[2 * rev.width + 5] = 'wall';
    blockedRevTiles[3 * rev.width + 5] = 'wall';
    const unreachRevRes = validateDungeonFloor({
      ...rev,
      tiles: blockedRevTiles,
      secretRooms: [
        {
          id: 'secret_1',
          crackedWallPos: { x: 4, y: 2 },
          pos: { x: 6, y: 2 },
          chamberTiles: [{ x: 6, y: 2 }],
          kind: 'relic_cache',
          revealed: true,
          claimed: false,
        },
      ],
    });
    expect(unreachRevRes.ok).toBe(false);
    expect(unreachRevRes.errors.some((e) => /unreachable/i.test(e))).toBe(true);

    // Internally disconnected chamberTiles while unrevealed: add isolated tile (8, 2) separated by wall at (7, 2)
    const splitTiles = base.tiles.slice();
    splitTiles[2 * base.width + 8] = 'floor';
    const splitFloor: DungeonFloor = {
      ...base,
      tiles: splitTiles,
      secretRooms: [
        {
          id: 'secret_1',
          crackedWallPos: { x: 4, y: 2 },
          pos: { x: 6, y: 2 },
          chamberTiles: [
            { x: 5, y: 1 },
            { x: 6, y: 1 },
            { x: 5, y: 2 },
            { x: 6, y: 2 },
            { x: 5, y: 3 },
            { x: 6, y: 3 },
            { x: 8, y: 2 },
          ],
          kind: 'relic_cache',
          revealed: false,
          claimed: false,
        },
      ],
    };
    const splitRes = validateDungeonFloor(splitFloor);
    expect(splitRes.ok).toBe(false);
    expect(splitRes.errors.some((e) => /disconnected from crackedWallPos/i.test(e))).toBe(true);
  });

  it('rejects pos outside chamberTiles, empty/duplicate/non-floor chamberTiles, room bbox overlap, and crackedWall overlap', () => {
    const base = makeStandardSecretFloor();

    // pos outside chamberTiles
    const posOutside = makeStandardSecretFloor({
      pos: { x: 6, y: 2 },
      chamberTiles: [
        { x: 5, y: 1 },
        { x: 6, y: 1 },
        { x: 5, y: 2 },
        { x: 5, y: 3 },
        { x: 6, y: 3 },
      ],
    });
    const posOutRes = validateDungeonFloor(posOutside);
    expect(posOutRes.ok).toBe(false);
    expect(posOutRes.errors.some((e) => /not contained in chamberTiles/i.test(e))).toBe(true);

    // Empty chamberTiles
    const emptyRes = validateDungeonFloor(makeStandardSecretFloor({ chamberTiles: [] }));
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.errors.some((e) => /non-empty array/i.test(e))).toBe(true);

    // Duplicate coordinate in chamberTiles
    const dupTileRes = validateDungeonFloor(
      makeStandardSecretFloor({
        chamberTiles: [
          { x: 5, y: 2 },
          { x: 6, y: 2 },
          { x: 6, y: 2 },
        ],
      }),
    );
    expect(dupTileRes.ok).toBe(false);
    expect(dupTileRes.errors.some((e) => /duplicate tile/i.test(e))).toBe(true);

    // chamberTiles overlapping crackedWallPos
    const overlapCwRes = validateDungeonFloor(
      makeStandardSecretFloor({
        chamberTiles: [
          { x: 4, y: 2 },
          { x: 5, y: 2 },
          { x: 6, y: 2 },
        ],
      }),
    );
    expect(overlapCwRes.ok).toBe(false);
    expect(overlapCwRes.errors.some((e) => /cannot overlap crackedWallPos/i.test(e))).toBe(true);

    // Non-floor tile in chamberTiles (corridor)
    const corrChamberTiles = base.tiles.slice();
    corrChamberTiles[2 * base.width + 5] = 'corridor';
    const nonFloorRes = validateDungeonFloor({ ...base, tiles: corrChamberTiles });
    expect(nonFloorRes.ok).toBe(false);
    expect(nonFloorRes.errors.some((e) => /expected "floor"/i.test(e))).toBe(true);

    // chamberTiles overlapping a Room bounding box
    const overlapRoomRes = validateDungeonFloor(
      makeStandardSecretFloor(
        {},
        {
          rooms: [
            { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
            { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
            // Bogus overlapping room covering (5..6, 1..3)
            { id: 2, x: 5, y: 1, width: 2, height: 3, center: { x: 5, y: 2 }, kind: 'normal' },
          ],
        },
      ),
    );
    expect(overlapRoomRes.ok).toBe(false);
    expect(overlapRoomRes.errors.some((e) => /overlaps room #2/i.test(e))).toBe(true);
  });

  it('rejects overlap between secret room pos/crackedWallPos and other POIs, encounters, or another secret room', () => {
    const rev = revealSecretRoom(makeStandardSecretFloor(), 'secret_1').floor;

    // Shrine overlapping secret room pos
    const shrineOverlap = validateDungeonFloor({
      ...rev,
      shrines: [makeShrine({ id: 'sh_col', pos: { x: 6, y: 2 } })],
    });
    expect(shrineOverlap.ok).toBe(false);
    expect(shrineOverlap.errors.some((e) => /entity overlap/i.test(e))).toBe(true);

    // Trap overlapping secret room pos
    const trapPosOverlap = validateDungeonFloor({
      ...rev,
      traps: [makeTrap({ id: 't_col', pos: { x: 6, y: 2 } })],
    });
    expect(trapPosOverlap.ok).toBe(false);
    expect(trapPosOverlap.errors.some((e) => /entity overlap/i.test(e))).toBe(true);

    // Trap overlapping revealed crackedWallPos
    const trapCwOverlap = validateDungeonFloor({
      ...rev,
      traps: [makeTrap({ id: 't_cw', pos: { x: 4, y: 2 } })],
    });
    expect(trapCwOverlap.ok).toBe(false);
    expect(trapCwOverlap.errors.some((e) => /entity overlap/i.test(e))).toBe(true);

    // Unresolved encounter overlapping revealed unclaimed secret room pos (fresh AND mid-run!)
    const encPosFloor: DungeonFloor = {
      ...rev,
      encounters: [makeEncounter({ id: 'e_col', pos: { x: 6, y: 2 } })],
    };
    expect(validateDungeonFloor(encPosFloor).ok).toBe(false);
    expect(
      validateDungeonFloor(encPosFloor, { allowPlayerOutsideSpawn: true }).ok,
    ).toBe(false);

    // Unresolved encounter overlapping revealed crackedWallPos on FRESH floor is rejected
    const encCwFresh: DungeonFloor = {
      ...rev,
      encounters: [makeEncounter({ id: 'e_cw', pos: { x: 4, y: 2 } })],
    };
    const encCwFreshRes = validateDungeonFloor(encCwFresh);
    expect(encCwFreshRes.ok).toBe(false);
    expect(encCwFreshRes.errors.some((e) => /entity overlap/i.test(e))).toBe(true);

    // Two secret rooms sharing chamberTiles
    const base = makeStandardSecretFloor();
    const sr1 = base.secretRooms?.[0];
    expect(sr1).toBeDefined();
    if (sr1 !== undefined) {
      const sr2Overlap: SecretRoomNode = {
        ...sr1,
        id: 'secret_2',
        crackedWallPos: { x: 4, y: 1 },
        pos: { x: 5, y: 1 },
      };
      const overlapRes = validateDungeonFloor({
        ...base,
        secretRooms: [sr1, sr2Overlap],
      });
      expect(overlapRes.ok).toBe(false);
      expect(overlapRes.errors.some((e) => /overlaps secret room "secret_1"/i.test(e))).toBe(true);

      // Secret room B's crackedWallPos overlapping secret room A's chamberTiles (both array orders)
      const srCwInChamber: SecretRoomNode = {
        id: 'secret_cw_overlap',
        crackedWallPos: { x: 5, y: 1 },
        pos: { x: 7, y: 1 },
        chamberTiles: [{ x: 7, y: 1 }],
        kind: 'lore_vault',
        revealed: false,
        claimed: false,
      };
      for (const pair of [
        [sr1, srCwInChamber],
        [srCwInChamber, sr1],
      ]) {
        const cwRes = validateDungeonFloor({
          ...base,
          secretRooms: pair,
        });
        expect(cwRes.ok).toBe(false);
        expect(
          cwRes.errors.some((e) => /crackedWallPos .* overlaps secret room "secret_1" chamberTiles/i.test(e)),
        ).toBe(true);
      }
    }
  });

  it('rejects malformed floor.secretRooms containers and entries without throwing', () => {
    const base = makeStandardSecretFloor();

    for (const badList of [{}, null, 42, 'secret']) {
      const res = validateDungeonFloor({
        ...base,
        secretRooms: badList as unknown as readonly SecretRoomNode[],
      });
      expect(res.ok).toBe(false);
      expect(res.metrics.secretRoomCount).toBe(0);
      expect(res.errors.some((e) => /floor\.secretRooms must be an array/i.test(e))).toBe(true);
    }

    const badEntries = [
      null,
      undefined,
      42,
      Object.assign([], { id: 'arr_sr' }),
      { id: 'missing_fields', kind: 'relic_cache', revealed: false, claimed: false },
      {
        id: 'bad_points',
        kind: 'relic_cache',
        revealed: false,
        claimed: false,
        crackedWallPos: null,
        pos: Object.assign([6, 2], { x: 6, y: 2 }),
        chamberTiles: [null, { x: 5.5, y: 2 }],
      },
    ];
    const resBadEntries = validateDungeonFloor({
      ...base,
      secretRooms: badEntries as unknown as readonly SecretRoomNode[],
    });
    expect(resBadEntries.ok).toBe(false);
    expect(resBadEntries.metrics.secretRoomCount).toBe(2);
  });

  it('rejects chained secret rooms (behind another chamber or another crackedWallPos) both before and after revealing the outer room', () => {
    // 1. Room B behind Room A's chamberTiles: cwB=(7,2) touches ONLY A's chamber (6,2) and B's chamber (8,2)
    const chainedChamberRows = [
      '###########',
      '#...#..#..#',
      '#...#..#..#',
      '#...#..#..#',
      '##,########',
      '#...#######',
      '#...#######',
      '#..>#######',
      '###########',
    ];
    const rooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
    ];
    const roomA: SecretRoomNode = {
      id: 'sr_outer',
      crackedWallPos: { x: 4, y: 2 },
      pos: { x: 5, y: 2 },
      chamberTiles: [
        { x: 5, y: 1 },
        { x: 6, y: 1 },
        { x: 5, y: 2 },
        { x: 6, y: 2 },
        { x: 5, y: 3 },
        { x: 6, y: 3 },
      ],
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };
    const roomB: SecretRoomNode = {
      id: 'sr_nested',
      crackedWallPos: { x: 7, y: 2 },
      pos: { x: 9, y: 2 },
      chamberTiles: [
        { x: 8, y: 1 },
        { x: 9, y: 1 },
        { x: 8, y: 2 },
        { x: 9, y: 2 },
        { x: 8, y: 3 },
        { x: 9, y: 3 },
      ],
      kind: 'lore_vault',
      revealed: false,
      claimed: false,
    };
    const nestedFloor = makeSyntheticFloor(chainedChamberRows, { x: 2, y: 2 }, {
      rooms,
      secretRooms: [roomA, roomB],
    });

    // Rejected while unrevealed
    expect(validateDungeonFloor(nestedFloor).ok).toBe(false);

    // STILL rejected after revealing Room A (Room B must NOT magically become "adjacent to main graph"!)
    const afterRevealA = revealSecretRoom(nestedFloor, 'sr_outer');
    expect(afterRevealA.revealed).toBe(true);
    const valAfterA = validateDungeonFloor(afterRevealA.floor);
    expect(valAfterA.ok).toBe(false);
    expect(
      valAfterA.errors.some((e) => /not adjacent to any reachable main-graph/i.test(e)),
    ).toBe(true);

    // STILL rejected when both A and B are revealed
    const afterRevealB = revealSecretRoom(afterRevealA.floor, 'sr_nested');
    expect(afterRevealB.revealed).toBe(true);
    const valAfterBoth = validateDungeonFloor(afterRevealB.floor);
    expect(valAfterBoth.ok).toBe(false);
    expect(
      valAfterBoth.errors.some((e) => /not adjacent to any reachable main-graph/i.test(e)),
    ).toBe(true);

    // 2. Room B's crackedWallPos (4,2) touches ONLY Room A's crackedWallPos (4,3) and Room B's chamber (4,1)
    const chainedWallRows = [
      '#########',
      '####.####',
      '#########',
      '#...#..##',
      '#...#####',
      '#...#####',
      '##,######',
      '#..>#####',
      '#########',
    ];
    const chainedWallRooms: readonly Room[] = [
      { id: 0, x: 1, y: 3, width: 3, height: 3, center: { x: 2, y: 4 }, kind: 'spawn' },
      { id: 1, x: 1, y: 7, width: 3, height: 1, center: { x: 2, y: 7 }, kind: 'stairs' },
    ];
    const wallA: SecretRoomNode = {
      id: 'sr_wall_a',
      crackedWallPos: { x: 4, y: 3 },
      pos: { x: 6, y: 3 },
      chamberTiles: [
        { x: 5, y: 3 },
        { x: 6, y: 3 },
      ],
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };
    const wallB: SecretRoomNode = {
      id: 'sr_wall_b',
      crackedWallPos: { x: 4, y: 2 },
      pos: { x: 4, y: 1 },
      chamberTiles: [{ x: 4, y: 1 }],
      kind: 'shrine_alcove',
      revealed: false,
      claimed: false,
    };
    const chainedWallFloor = makeSyntheticFloor(chainedWallRows, { x: 2, y: 4 }, {
      rooms: chainedWallRooms,
      secretRooms: [wallA, wallB],
    });
    expect(validateDungeonFloor(chainedWallFloor).ok).toBe(false);
    const revWallA = revealSecretRoom(chainedWallFloor, 'sr_wall_a');
    expect(revWallA.revealed).toBe(true);
    const valRevWallA = validateDungeonFloor(revWallA.floor);
    expect(valRevWallA.ok).toBe(false);
    expect(
      valRevWallA.errors.some((e) => /not adjacent to any reachable main-graph/i.test(e)),
    ).toBe(true);
  });

  it('rejects touching unrevealed secret chambers and cross-doorway chamber contact to preserve closure under revealSecretRoom', () => {
    // 1. Two unrevealed chambers sharing a 4-adjacent border (no wall between row 1 and row 2)
    const touchingRows = [
      '#########',
      '#...#..##',
      '#...#..##',
      '#...#####',
      '##,######',
      '#...#####',
      '#...#####',
      '#..>#####',
      '#########',
    ];
    const rooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
    ];
    const touchA: SecretRoomNode = {
      id: 'sr_touch_a',
      crackedWallPos: { x: 4, y: 1 },
      pos: { x: 6, y: 1 },
      chamberTiles: [
        { x: 5, y: 1 },
        { x: 6, y: 1 },
      ],
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };
    const touchB: SecretRoomNode = {
      id: 'sr_touch_b',
      crackedWallPos: { x: 4, y: 2 },
      pos: { x: 6, y: 2 },
      chamberTiles: [
        { x: 5, y: 2 },
        { x: 6, y: 2 },
      ],
      kind: 'lore_vault',
      revealed: false,
      claimed: false,
    };
    const touchingFloor = makeSyntheticFloor(touchingRows, { x: 2, y: 2 }, {
      rooms,
      secretRooms: [touchA, touchB],
    });
    const touchRes = validateDungeonFloor(touchingFloor);
    expect(touchRes.ok).toBe(false);
    expect(
      touchRes.errors.some((e) => /adjacent to secret room .* without a separating wall/i.test(e)),
    ).toBe(true);

    // 2. Zero chamber-to-chamber contact, but chamberA (5,2) is 4-adjacent to room B's crackedWallPos (4,2)
    const crossDoorRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 2, center: { x: 2, y: 1 }, kind: 'spawn' },
      { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
    ];
    const crossA: SecretRoomNode = {
      id: 'sr_cross_a',
      crackedWallPos: { x: 4, y: 1 },
      pos: { x: 6, y: 1 },
      chamberTiles: [
        { x: 5, y: 1 },
        { x: 6, y: 1 },
        { x: 5, y: 2 },
      ],
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };
    const cleanCrossRows = [
      '#########',
      '#...#..##',
      '#...#.###',
      '##,#.####',
      '##,######',
      '#...#####',
      '#...#####',
      '#..>#####',
      '#########',
    ];
    const cleanCrossB: SecretRoomNode = {
      id: 'sr_cross_b',
      crackedWallPos: { x: 4, y: 2 },
      pos: { x: 4, y: 3 },
      chamberTiles: [{ x: 4, y: 3 }],
      kind: 'shrine_alcove',
      revealed: false,
      claimed: false,
    };
    const crossDoorFloor = makeSyntheticFloor(cleanCrossRows, { x: 2, y: 1 }, {
      rooms: crossDoorRooms,
      secretRooms: [crossA, cleanCrossB],
    });
    const crossRes = validateDungeonFloor(crossDoorFloor);
    expect(crossRes.ok).toBe(false);
    expect(
      crossRes.errors.some((e) =>
        /crackedWallPos .* is adjacent to secret room "sr_cross_a" chamberTiles/i.test(e),
      ),
    ).toBe(true);

    // 3. Duplicate IDs must NOT mask cross-room crackedWallPos-vs-chamberTiles overlap
    const base = makeStandardSecretFloor();
    const sr1 = base.secretRooms?.[0];
    expect(sr1).toBeDefined();
    if (sr1 !== undefined) {
      const dupIdOverlapCw: SecretRoomNode = {
        id: sr1.id, // same ID as sr1!
        crackedWallPos: { x: 5, y: 1 }, // overlaps sr1's chamberTiles!
        pos: { x: 7, y: 1 },
        chamberTiles: [{ x: 7, y: 1 }],
        kind: 'lore_vault',
        revealed: false,
        claimed: false,
      };
      const dupCwRes = validateDungeonFloor({
        ...base,
        secretRooms: [sr1, dupIdOverlapCw],
      });
      expect(dupCwRes.ok).toBe(false);
      expect(dupCwRes.errors.some((e) => /duplicate secret room id/i.test(e))).toBe(true);
      expect(
        dupCwRes.errors.some((e) =>
          /crackedWallPos .* overlaps secret room "secret_1" chamberTiles/i.test(e),
        ),
      ).toBe(true);
    }
  });

  it('rejects non-pos chamberTiles overlap with sanctuaries, traps, fresh-floor unresolved encounters, and fresh-floor player while allowing mid-run encounter/player traversal', () => {
    const rev = revealSecretRoom(makeStandardSecretFloor(), 'secret_1').floor;
    const nonPosChamberTile: Point = { x: 5, y: 2 };

    // 1. Sanctuary (unused and used) on non-pos chamber tile rejected in both fresh & mid-run modes
    for (const used of [false, true]) {
      const san: SanctuaryNode = {
        id: used ? 'san_used' : 'san_unused',
        pos: nonPosChamberTile,
        used,
      };
      const sanFloor: DungeonFloor = { ...rev, sanctuaries: [san] };
      const freshRes = validateDungeonFloor(sanFloor);
      expect(freshRes.ok, `fresh sanctuary used=${String(used)}`).toBe(false);
      expect(
        freshRes.errors.some((e) => /chamber tile \(5, 2\) overlaps sanctuary/i.test(e)),
      ).toBe(true);

      const midRunRes = validateDungeonFloor(sanFloor, { allowPlayerOutsideSpawn: true });
      expect(midRunRes.ok, `mid-run sanctuary used=${String(used)}`).toBe(false);
      expect(
        midRunRes.errors.some((e) => /chamber tile \(5, 2\) overlaps sanctuary/i.test(e)),
      ).toBe(true);
    }

    // 2. Trap (active, triggered, disarmed) on non-pos chamber tile rejected in both fresh & mid-run modes
    const trapVariants: readonly TrapNode[] = [
      makeTrap({ id: 't_chamber_active', pos: nonPosChamberTile }),
      makeTrap({
        id: 't_chamber_triggered',
        pos: nonPosChamberTile,
        triggered: true,
        visible: true,
      }),
      makeTrap({
        id: 't_chamber_disarmed',
        pos: nonPosChamberTile,
        disarmed: true,
        visible: true,
      }),
    ];
    for (const trap of trapVariants) {
      const trapFloor: DungeonFloor = { ...rev, traps: [trap] };
      const freshTrapRes = validateDungeonFloor(trapFloor);
      expect(freshTrapRes.ok, `fresh ${trap.id}`).toBe(false);
      expect(
        freshTrapRes.errors.some((e) => /secret room "secret_1".*chamber/i.test(e)),
      ).toBe(true);

      const midTrapRes = validateDungeonFloor(trapFloor, { allowPlayerOutsideSpawn: true });
      expect(midTrapRes.ok, `mid-run ${trap.id}`).toBe(false);
      expect(
        midTrapRes.errors.some((e) => /secret room "secret_1".*chamber/i.test(e)),
      ).toBe(true);
    }

    // 3. Unresolved encounter on non-pos chamber tile: rejected on fresh floor, ALLOWED mid-run
    const encChamberFloor: DungeonFloor = {
      ...rev,
      encounters: [makeEncounter({ id: 'e_chamber', pos: nonPosChamberTile })],
    };
    const encFreshRes = validateDungeonFloor(encChamberFloor);
    expect(encFreshRes.ok).toBe(false);
    expect(
      encFreshRes.errors.some((e) => /secret room "secret_1".*chamber/i.test(e)),
    ).toBe(true);

    const encMidRunRes = validateDungeonFloor(encChamberFloor, {
      allowPlayerOutsideSpawn: true,
    });
    expect(encMidRunRes.ok, encMidRunRes.errors.join('; ')).toBe(true);

    // 4. Fresh-floor player on non-pos chamber tile rejected with explicit chamber collision; mid-run ALLOWED
    const playerInChamber = updateFloorVisibility({
      ...rev,
      playerPos: nonPosChamberTile,
    });
    const playerFreshRes = validateDungeonFloor(playerInChamber);
    expect(playerFreshRes.ok).toBe(false);
    expect(
      playerFreshRes.errors.some((e) =>
        /Entity overlap at \(5, 2\): secret room "secret_1" chamber tile collides with player/i.test(
          e,
        ),
      ),
    ).toBe(true);

    const playerMidRunRes = validateDungeonFloor(playerInChamber, {
      allowPlayerOutsideSpawn: true,
    });
    expect(playerMidRunRes.ok, playerMidRunRes.errors.join('; ')).toBe(true);
  });

  it('enforces chamber perimeter seal on revealed secret rooms against back-door openings, truncated chamberTiles, and bridge-tile chained rooms', () => {
    const rev = revealSecretRoom(makeStandardSecretFloor(), 'secret_1').floor;

    // 1. Back-door opening on revealed chamber: punch (4, 1) into spawn room
    const backdoorSpawnTiles = rev.tiles.slice();
    backdoorSpawnTiles[1 * rev.width + 4] = 'floor';
    const backdoorSpawnRes = validateDungeonFloor(
      updateFloorVisibility({ ...rev, tiles: backdoorSpawnTiles }),
    );
    expect(backdoorSpawnRes.ok).toBe(false);
    expect(
      backdoorSpawnRes.errors.some((e) =>
        /adjacent to walkable tile \(4, 1\) outside chamberTiles and crackedWallPos/i.test(e),
      ),
    ).toBe(true);

    // Back-door opening on far wall: punch (7, 2) to floor
    const backdoorFarTiles = rev.tiles.slice();
    backdoorFarTiles[2 * rev.width + 7] = 'floor';
    const backdoorFarRes = validateDungeonFloor(
      updateFloorVisibility({ ...rev, tiles: backdoorFarTiles }),
    );
    expect(backdoorFarRes.ok).toBe(false);
    expect(
      backdoorFarRes.errors.some((e) =>
        /adjacent to walkable tile \(7, 2\) outside chamberTiles and crackedWallPos/i.test(e),
      ),
    ).toBe(true);

    // 2. Truncated chamberTiles on revealed chamber: keep (5..6, 1..3) walkable but list only y=2
    const srRev = rev.secretRooms?.[0];
    expect(srRev).toBeDefined();
    if (srRev !== undefined) {
      const truncatedFloor: DungeonFloor = {
        ...rev,
        secretRooms: [
          {
            ...srRev,
            chamberTiles: [
              { x: 5, y: 2 },
              { x: 6, y: 2 },
            ],
          },
        ],
      };
      const truncRes = validateDungeonFloor(truncatedFloor);
      expect(truncRes.ok).toBe(false);
      expect(
        truncRes.errors.some((e) =>
          /adjacent to walkable tile .* outside chamberTiles and crackedWallPos/i.test(e),
        ),
      ).toBe(true);
    }

    // 3. Bridge-tile chained secret room behind a revealed outer chamber (both 'floor' and 'corridor' bridge)
    for (const bridgeChar of ['.', ','] as const) {
      const bridgeRows = [
        '############',
        '#...#..##..#',
        `#...#..${bridgeChar}#..#`,
        '#...#..##..#',
        '##,#########',
        '#...########',
        '#...########',
        '#..>########',
        '############',
      ];
      const bridgeRooms: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
      ];
      const outerSr: SecretRoomNode = {
        id: 'sr_bridge_outer',
        crackedWallPos: { x: 4, y: 2 },
        pos: { x: 5, y: 2 },
        chamberTiles: [
          { x: 5, y: 1 },
          { x: 6, y: 1 },
          { x: 5, y: 2 },
          { x: 6, y: 2 },
          { x: 5, y: 3 },
          { x: 6, y: 3 },
        ],
        kind: 'relic_cache',
        revealed: false,
        claimed: false,
      };
      const innerSr: SecretRoomNode = {
        id: 'sr_bridge_inner',
        crackedWallPos: { x: 8, y: 2 },
        pos: { x: 10, y: 2 },
        chamberTiles: [
          { x: 9, y: 1 },
          { x: 10, y: 1 },
          { x: 9, y: 2 },
          { x: 10, y: 2 },
          { x: 9, y: 3 },
          { x: 10, y: 3 },
        ],
        kind: 'lore_vault',
        revealed: false,
        claimed: false,
      };
      const bridgeFloor = makeSyntheticFloor(bridgeRows, { x: 2, y: 2 }, {
        rooms: bridgeRooms,
        secretRooms: [outerSr, innerSr],
      });
      const revOuter = revealSecretRoom(bridgeFloor, 'sr_bridge_outer');
      expect(revOuter.revealed).toBe(true);
      const valBridgeOuter = validateDungeonFloor(revOuter.floor);
      expect(valBridgeOuter.ok, `bridgeChar=${bridgeChar} outer revealed`).toBe(false);
      expect(
        valBridgeOuter.errors.some((e) =>
          /adjacent to walkable tile \(7, 2\) outside chamberTiles and crackedWallPos/i.test(e),
        ),
      ).toBe(true);

      const revBoth = revealSecretRoom(revOuter.floor, 'sr_bridge_inner');
      expect(revBoth.revealed).toBe(true);
      const valBridgeBoth = validateDungeonFloor(revBoth.floor);
      expect(valBridgeBoth.ok, `bridgeChar=${bridgeChar} both revealed`).toBe(false);
      expect(
        valBridgeBoth.errors.some((e) =>
          /adjacent to walkable tile \(7, 2\) outside chamberTiles and crackedWallPos/i.test(e),
        ),
      ).toBe(true);
    }
  });

  it('enforces trap-free bypass for unclaimed secretRooms (unrevealed crackedWallPos and revealed pos) while allowing bypasses, spent traps, claimed rooms, and allowTrapOnCriticalPath', () => {
    // 11x9 floor with a sole 1-wide spur (4,1)-(5,1)-(6,1) leading to crackedWallPos (7,1):
    //   01234567890
    // 0 ###########
    // 1 #...,,,#..#
    // 2 #...####..#
    // 3 #...####..#
    // 4 ##,########
    // 5 #...#######
    // 6 #...#######
    // 7 #..>#######
    // 8 ###########
    const spurRows = [
      '###########',
      '#...,,,#..#',
      '#...####..#',
      '#...####..#',
      '##,########',
      '#...#######',
      '#...#######',
      '#..>#######',
      '###########',
    ];
    const spurRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
    ];
    const spurSecret: SecretRoomNode = {
      id: 'sr_spur',
      crackedWallPos: { x: 7, y: 1 },
      pos: { x: 9, y: 2 },
      chamberTiles: [
        { x: 8, y: 1 },
        { x: 9, y: 1 },
        { x: 8, y: 2 },
        { x: 9, y: 2 },
        { x: 8, y: 3 },
        { x: 9, y: 3 },
      ],
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };

    // Baseline without traps is valid
    const cleanSpur = makeSyntheticFloor(spurRows, { x: 2, y: 2 }, {
      rooms: spurRooms,
      secretRooms: [spurSecret],
    });
    expect(validateDungeonFloor(cleanSpur).ok).toBe(true);

    // 1. Active trap directly adjacent to unrevealed crackedWallPos at (6, 1) seals sole approach
    const adjTrapFloor: DungeonFloor = {
      ...cleanSpur,
      traps: [makeTrap({ id: 'trap_adj_cw', pos: { x: 6, y: 1 } })],
    };
    const adjTrapRes = validateDungeonFloor(adjTrapFloor);
    expect(adjTrapRes.ok).toBe(false);
    expect(
      adjTrapRes.errors.some((e) =>
        /trap-free bypass violation: secret room "sr_spur" crackedWallPos \(7, 1\)/i.test(e),
      ),
    ).toBe(true);

    // 2. Active trap upstream in sole spur at (4, 1) seals unrevealed crackedWallPos
    const upstreamTrapFloor: DungeonFloor = {
      ...cleanSpur,
      traps: [makeTrap({ id: 'trap_spur_entry', pos: { x: 4, y: 1 } })],
    };
    const upstreamUnrevRes = validateDungeonFloor(upstreamTrapFloor);
    expect(upstreamUnrevRes.ok).toBe(false);
    expect(
      upstreamUnrevRes.errors.some((e) =>
        /trap-free bypass violation: secret room "sr_spur" crackedWallPos \(7, 1\)/i.test(e),
      ),
    ).toBe(true);

    // 3. Same active trap seals revealed unclaimed secret room pos (9, 2)
    const revTrapped = revealSecretRoom(upstreamTrapFloor, 'sr_spur');
    expect(revTrapped.revealed).toBe(true);
    const upstreamRevRes = validateDungeonFloor(revTrapped.floor);
    expect(upstreamRevRes.ok).toBe(false);
    expect(
      upstreamRevRes.errors.some((e) =>
        /trap-free bypass violation: secret room "sr_spur" at \(9, 2\)/i.test(e),
      ),
    ).toBe(true);

    // 4. Passes under allowTrapOnCriticalPath: true (both unrevealed and revealed)
    const allowUnrevRes = validateDungeonFloor(upstreamTrapFloor, {
      allowTrapOnCriticalPath: true,
    });
    expect(allowUnrevRes.ok, allowUnrevRes.errors.join('; ')).toBe(true);
    const allowRevRes = validateDungeonFloor(revTrapped.floor, {
      allowTrapOnCriticalPath: true,
    });
    expect(allowRevRes.ok, allowRevRes.errors.join('; ')).toBe(true);

    // 5. Passes when trap is disarmed or triggered (both unrevealed and revealed)
    for (const spentTrap of [
      makeTrap({ id: 'trap_disarmed', pos: { x: 4, y: 1 }, disarmed: true, visible: true }),
      makeTrap({ id: 'trap_triggered', pos: { x: 4, y: 1 }, triggered: true, visible: true }),
    ]) {
      const spentUnrev = validateDungeonFloor({ ...cleanSpur, traps: [spentTrap] });
      expect(spentUnrev.ok, `${spentTrap.id} unrevealed`).toBe(true);
      const spentRev = validateDungeonFloor({
        ...revTrapped.floor,
        traps: [spentTrap],
      });
      expect(spentRev.ok, `${spentTrap.id} revealed`).toBe(true);
    }

    // 6. Passes once revealed secret room is claimed
    const claimedTrapped = markSecretRoomClaimed(revTrapped.floor, 'sr_spur');
    const claimedRes = validateDungeonFloor(claimedTrapped);
    expect(claimedRes.ok, claimedRes.errors.join('; ')).toBe(true);

    // 7. Passes when a trap-free bypass loop connects around the active trap at (4, 1)
    const bypassRows = [
      '###########',
      '#...,,,#..#',
      '#...##,#..#',
      '#...,,,#..#',
      '##,########',
      '#...#######',
      '#...#######',
      '#..>#######',
      '###########',
    ];
    const bypassUnrev = makeSyntheticFloor(bypassRows, { x: 2, y: 2 }, {
      rooms: spurRooms,
      traps: [makeTrap({ id: 'trap_bypassed', pos: { x: 4, y: 1 } })],
      secretRooms: [spurSecret],
    });
    const bypassUnrevRes = validateDungeonFloor(bypassUnrev);
    expect(bypassUnrevRes.ok, bypassUnrevRes.errors.join('; ')).toBe(true);

    const bypassRev = revealSecretRoom(bypassUnrev, 'sr_spur');
    expect(bypassRev.revealed).toBe(true);
    const bypassRevRes = validateDungeonFloor(bypassRev.floor);
    expect(bypassRevRes.ok, bypassRevRes.errors.join('; ')).toBe(true);
  });

  it('enforces single-elite and multi-elite joint optional bypass for unclaimed secretRooms (unrevealed and revealed) while allowing non-elite bypasses and claimed rooms', () => {
    // 1. Single elite room (#2) is the sole path to unclaimed secret room "sr_behind_elite":
    //   0123456789012
    // 0 #############
    // 1 #...##...#..#  spawn(1..3,1..3), elite(6..8,1..3), secret(10..11,1..3)
    // 2 #...,,...#..#  corridor(4..5,2), cw=(9,2), pos=(11,2)
    // 3 #...##...#..#
    // 4 ##,##########  corridor(2,4)
    // 5 #...#########  stairs(1..3,5..7)
    // 6 #...#########
    // 7 #..>#########
    // 8 #############
    const singleEliteRows = [
      '#############',
      '#...##...#..#',
      '#...,,...#..#',
      '#...##...#..#',
      '##,##########',
      '#...#########',
      '#...#########',
      '#..>#########',
      '#############',
    ];
    const singleEliteRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
      { id: 2, x: 6, y: 1, width: 3, height: 3, center: { x: 7, y: 2 }, kind: 'elite' },
    ];
    const trialTop: EliteTrialNode = {
      id: 'trial_top',
      pos: { x: 7, y: 2 },
      kind: 'iron_gauntlet',
      rewardKind: 'rare_relic',
      resolved: false,
    };
    const srBehindElite: SecretRoomNode = {
      id: 'sr_behind_elite',
      crackedWallPos: { x: 9, y: 2 },
      pos: { x: 11, y: 2 },
      chamberTiles: [
        { x: 10, y: 1 },
        { x: 11, y: 1 },
        { x: 10, y: 2 },
        { x: 11, y: 2 },
        { x: 10, y: 3 },
        { x: 11, y: 3 },
      ],
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };

    const singleEliteUnrev = makeSyntheticFloor(singleEliteRows, { x: 2, y: 2 }, {
      rooms: singleEliteRooms,
      eliteTrials: [trialTop],
      secretRooms: [srBehindElite],
    });
    const singleUnrevRes = validateDungeonFloor(singleEliteUnrev);
    expect(singleUnrevRes.ok).toBe(false);
    expect(
      singleUnrevRes.errors.some((e) =>
        /elite room #2 blocks the critical path.*secret room "sr_behind_elite" crackedWallPos \(9, 2\)/i.test(
          e,
        ),
      ),
    ).toBe(true);

    const singleEliteRev = revealSecretRoom(singleEliteUnrev, 'sr_behind_elite');
    expect(singleEliteRev.revealed).toBe(true);
    const singleRevRes = validateDungeonFloor(singleEliteRev.floor);
    expect(singleRevRes.ok).toBe(false);
    expect(
      singleRevRes.errors.some((e) =>
        /elite room #2 blocks the critical path.*secret room "sr_behind_elite" at \(11, 2\)/i.test(
          e,
        ),
      ),
    ).toBe(true);

    // Claimed secret room behind an elite room is no longer an unclaimed mandatory bypass target
    const singleClaimed = markSecretRoomClaimed(singleEliteRev.floor, 'sr_behind_elite');
    const singleClaimedRes = validateDungeonFloor(singleClaimed);
    expect(singleClaimedRes.ok, singleClaimedRes.errors.join('; ')).toBe(true);

    // 2. Alternative non-elite bypass corridor around elite room #2 makes both unrevealed & revealed valid:
    //   012345678901234
    // 0 ###############
    // 1 #...##...###..#  spawn(1..3,1..3), elite(6..8,1..3), secret(12..13,1..3)
    // 2 #...,,...,,#..#  corr(4..5,2), corr(9..10,2), cw=(11,2), pos=(13,2)
    // 3 #...##...#,#..#  corr(10,3)
    // 4 ##,#######,####  corr(2,4), corr(10,4)
    // 5 #...,,,,,,,####  stairs(1..3,5..7), bypass corr(4..10,5)
    // 6 #...###########
    // 7 #..>###########
    // 8 ###############
    const nonEliteBypassRows = [
      '###############',
      '#...##...###..#',
      '#...,,...,,#..#',
      '#...##...#,#..#',
      '##,#######,####',
      '#...,,,,,,,####',
      '#...###########',
      '#..>###########',
      '###############',
    ];
    const srBypassed: SecretRoomNode = {
      id: 'sr_bypassed',
      crackedWallPos: { x: 11, y: 2 },
      pos: { x: 13, y: 2 },
      chamberTiles: [
        { x: 12, y: 1 },
        { x: 13, y: 1 },
        { x: 12, y: 2 },
        { x: 13, y: 2 },
        { x: 12, y: 3 },
        { x: 13, y: 3 },
      ],
      kind: 'shrine_alcove',
      revealed: false,
      claimed: false,
    };
    const bypassedUnrev = makeSyntheticFloor(nonEliteBypassRows, { x: 2, y: 2 }, {
      rooms: singleEliteRooms,
      eliteTrials: [trialTop],
      secretRooms: [srBypassed],
    });
    const bypassedUnrevRes = validateDungeonFloor(bypassedUnrev);
    expect(bypassedUnrevRes.ok, bypassedUnrevRes.errors.join('; ')).toBe(true);

    const bypassedRev = revealSecretRoom(bypassedUnrev, 'sr_bypassed');
    expect(bypassedRev.revealed).toBe(true);
    const bypassedRevRes = validateDungeonFloor(bypassedRev.floor);
    expect(bypassedRevRes.ok, bypassedRevRes.errors.join('; ')).toBe(true);

    // 3. Multi-elite joint bypass: two parallel elite rooms (#2 and #3) both lead to "sr_dual_elite".
    // Removing either single elite room leaves the other path open, but removing both cuts off the secret room!
    const dualEliteRows = [
      '###############',
      '#...##...###..#',
      '#...,,...,,#..#',
      '#...##...#,#..#',
      '##,#######,####',
      '#...##...#,####',
      '#...,,...,,####',
      '#..>##...######',
      '###############',
    ];
    const dualEliteRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
      { id: 2, x: 6, y: 1, width: 3, height: 3, center: { x: 7, y: 2 }, kind: 'elite' },
      { id: 3, x: 6, y: 5, width: 3, height: 3, center: { x: 7, y: 6 }, kind: 'elite' },
    ];
    const trialBottom: EliteTrialNode = {
      id: 'trial_bottom',
      pos: { x: 7, y: 6 },
      kind: 'ember_crucible',
      rewardKind: 'high_bond_sigil',
      resolved: false,
    };
    const srDualElite: SecretRoomNode = {
      ...srBypassed,
      id: 'sr_dual_elite',
    };

    const dualUnrev = makeSyntheticFloor(dualEliteRows, { x: 2, y: 2 }, {
      rooms: dualEliteRooms,
      eliteTrials: [trialTop, trialBottom],
      secretRooms: [srDualElite],
    });
    const dualUnrevRes = validateDungeonFloor(dualUnrev);
    expect(dualUnrevRes.ok).toBe(false);
    expect(
      dualUnrevRes.errors.some((e) =>
        /elite rooms \(#2, #3\) jointly block all non-elite critical paths.*secret room "sr_dual_elite" crackedWallPos \(11, 2\)/i.test(
          e,
        ),
      ),
    ).toBe(true);
    expect(
      dualUnrevRes.errors.some((e) =>
        /elite room #\d+ blocks the critical path.*sr_dual_elite/i.test(e),
      ),
    ).toBe(false);

    const dualRev = revealSecretRoom(dualUnrev, 'sr_dual_elite');
    expect(dualRev.revealed).toBe(true);
    const dualRevRes = validateDungeonFloor(dualRev.floor);
    expect(dualRevRes.ok).toBe(false);
    expect(
      dualRevRes.errors.some((e) =>
        /elite rooms \(#2, #3\) jointly block all non-elite critical paths.*secret room "sr_dual_elite" at \(13, 2\)/i.test(
          e,
        ),
      ),
    ).toBe(true);
    expect(
      dualRevRes.errors.some((e) =>
        /elite room #\d+ blocks the critical path.*sr_dual_elite/i.test(e),
      ),
    ).toBe(false);

    const dualClaimed = markSecretRoomClaimed(dualRev.floor, 'sr_dual_elite');
    const dualClaimedRes = validateDungeonFloor(dualClaimed);
    expect(dualClaimedRes.ok, dualClaimedRes.errors.join('; ')).toBe(true);
  });

  it('enforces joint activeTrap + eliteRoom bypass for unclaimed secretRooms without double-reporting trap-only blocks', () => {
    const jointRows = [
      '###############',
      '#...##...###..#',
      '#...,,...,,#..#',
      '#...##...#,#..#',
      '##,#######,####',
      '#...,,,,,,,####',
      '#...###########',
      '#..>###########',
      '###############',
    ];
    const jointRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
      { id: 2, x: 6, y: 1, width: 3, height: 3, center: { x: 7, y: 2 }, kind: 'elite' },
    ];
    const trial: EliteTrialNode = {
      id: 'trial_joint',
      pos: { x: 7, y: 2 },
      kind: 'iron_gauntlet',
      rewardKind: 'rare_relic',
      resolved: false,
    };
    const srJoint: SecretRoomNode = {
      id: 'sr_joint',
      crackedWallPos: { x: 11, y: 2 },
      pos: { x: 13, y: 2 },
      chamberTiles: [
        { x: 12, y: 1 },
        { x: 13, y: 1 },
        { x: 12, y: 2 },
        { x: 13, y: 2 },
        { x: 12, y: 3 },
        { x: 13, y: 3 },
      ],
      kind: 'lore_vault',
      revealed: false,
      claimed: false,
    };

    // 1. Active trap at (7, 5) blocks the sole non-elite bypass while elite room #2 remains trap-free:
    // neither trap alone nor elite room alone disconnects "sr_joint", but jointly they block every safe non-elite path!
    const jointTrapUnrev = makeSyntheticFloor(jointRows, { x: 2, y: 2 }, {
      rooms: jointRooms,
      eliteTrials: [trial],
      traps: [makeTrap({ id: 'trap_bypass_choke', pos: { x: 7, y: 5 } })],
      secretRooms: [srJoint],
    });
    const jointUnrevRes = validateDungeonFloor(jointTrapUnrev);
    expect(jointUnrevRes.ok).toBe(false);
    expect(
      jointUnrevRes.errors.some((e) =>
        /trap-free & non-elite bypass violation:.*active traps and elite room\(s\) \(#2\).*secret room "sr_joint" crackedWallPos \(11, 2\)/i.test(
          e,
        ),
      ),
    ).toBe(true);
    expect(
      jointUnrevRes.errors.some((e) => /trap-free bypass violation/i.test(e)),
    ).toBe(false);
    expect(
      jointUnrevRes.errors.some((e) => /elite room #2 blocks the critical path/i.test(e)),
    ).toBe(false);

    // Same joint trap + elite violation after revealing the unclaimed secret room
    const jointTrapRev = revealSecretRoom(jointTrapUnrev, 'sr_joint');
    expect(jointTrapRev.revealed).toBe(true);
    const jointRevRes = validateDungeonFloor(jointTrapRev.floor);
    expect(jointRevRes.ok).toBe(false);
    expect(
      jointRevRes.errors.some((e) =>
        /trap-free & non-elite bypass violation:.*active traps and elite room\(s\) \(#2\).*secret room "sr_joint" at \(13, 2\)/i.test(
          e,
        ),
      ),
    ).toBe(true);
    expect(
      jointRevRes.errors.some((e) => /trap-free bypass violation/i.test(e)),
    ).toBe(false);
    expect(
      jointRevRes.errors.some((e) => /elite room #2 blocks the critical path/i.test(e)),
    ).toBe(false);

    // Passes when allowTrapOnCriticalPath is enabled, trap is spent, or secret room is claimed
    expect(
      validateDungeonFloor(jointTrapUnrev, { allowTrapOnCriticalPath: true }).ok,
    ).toBe(true);
    expect(
      validateDungeonFloor(jointTrapRev.floor, { allowTrapOnCriticalPath: true }).ok,
    ).toBe(true);
    expect(
      validateDungeonFloor({
        ...jointTrapUnrev,
        traps: [makeTrap({ id: 'trap_disarmed', pos: { x: 7, y: 5 }, disarmed: true })],
      }).ok,
    ).toBe(true);
    expect(
      validateDungeonFloor(markSecretRoomClaimed(jointTrapRev.floor, 'sr_joint')).ok,
    ).toBe(true);

    // 2. Active trap at (10, 2) blocks BOTH branches alone (sole choke before crackedWallPos (11, 2)):
    // MUST report ONLY trap-free bypass violation and MUST NOT duplicate a joint trap+elite error!
    const trapAloneUnrev = makeSyntheticFloor(jointRows, { x: 2, y: 2 }, {
      rooms: jointRooms,
      eliteTrials: [trial],
      traps: [makeTrap({ id: 'trap_sole_choke', pos: { x: 10, y: 2 } })],
      secretRooms: [srJoint],
    });
    const trapAloneUnrevRes = validateDungeonFloor(trapAloneUnrev);
    expect(trapAloneUnrevRes.ok).toBe(false);
    expect(
      trapAloneUnrevRes.errors.some((e) =>
        /trap-free bypass violation: secret room "sr_joint" crackedWallPos \(11, 2\)/i.test(
          e,
        ),
      ),
    ).toBe(true);
    expect(
      trapAloneUnrevRes.errors.some((e) =>
        /trap-free & non-elite bypass violation/i.test(e),
      ),
    ).toBe(false);

    const trapAloneRev = revealSecretRoom(trapAloneUnrev, 'sr_joint');
    expect(trapAloneRev.revealed).toBe(true);
    const trapAloneRevRes = validateDungeonFloor(trapAloneRev.floor);
    expect(trapAloneRevRes.ok).toBe(false);
    expect(
      trapAloneRevRes.errors.some((e) =>
        /trap-free bypass violation: secret room "sr_joint" at \(13, 2\)/i.test(e),
      ),
    ).toBe(true);
    expect(
      trapAloneRevRes.errors.some((e) =>
        /trap-free & non-elite bypass violation/i.test(e),
      ),
    ).toBe(false);
  });

  it('rejects 10x7 diagonal wall-pinch secret chambers via 8-way perimeter seal and unrevealed FOV leak guard, plus diagonal cross-secret contact', () => {
    // Exact 10x7 diagonal wall-pinch repro:
    //   0123456789
    // 0 ##########
    // 1 #...##...#  spawn(1..3,1..3), stairs(6..8,1..3)
    // 2 #...,,..>#  corridor(4..5,2), stairs(8,2)
    // 3 #...##...#  player at (3,3), crackedWallPos at (4,3)
    // 4 ####.#####  chamberTiles[0] at (4,4) touches walkable (3,3) diagonally across walls (3,4) and (4,3)!
    // 5 ####.#####  chamberTiles[1] = pos at (4,5)
    // 6 ##########
    const pinchRows = [
      '##########',
      '#...##...#',
      '#...,,..>#',
      '#...##...#',
      '####.#####',
      '####.#####',
      '##########',
    ];
    const pinchRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 6, y: 1, width: 3, height: 3, center: { x: 7, y: 2 }, kind: 'stairs' },
    ];
    const pinchSecret: SecretRoomNode = {
      id: 'sr_pinch',
      crackedWallPos: { x: 4, y: 3 },
      pos: { x: 4, y: 5 },
      chamberTiles: [
        { x: 4, y: 4 },
        { x: 4, y: 5 },
      ],
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };

    const pinchFloor = makeSyntheticFloor(pinchRows, { x: 3, y: 3 }, {
      rooms: pinchRooms,
      visionRadius: 6,
      secretRooms: [pinchSecret],
    });
    const idx44 = 4 * pinchFloor.width + 4;
    const idx45 = 5 * pinchFloor.width + 4;
    // Confirm bevelled-wall shadowcasting actually leaks both unrevealed chamber tiles through the diagonal pinch
    expect(pinchFloor.visible[idx44]).toBe(true);
    expect(pinchFloor.explored[idx44]).toBe(true);
    expect(pinchFloor.visible[idx45]).toBe(true);
    expect(pinchFloor.explored[idx45]).toBe(true);

    const pinchRes = validateDungeonFloor(pinchFloor);
    expect(pinchRes.ok).toBe(false);
    expect(
      pinchRes.errors.some((e) =>
        /secret room "sr_pinch" chamber tile \(4, 4\) is adjacent to walkable tile \(3, 3\) outside chamberTiles and crackedWallPos/i.test(
          e,
        ),
      ),
    ).toBe(true);
    expect(
      pinchRes.errors.some((e) =>
        /fov inconsistency: unrevealed secret room "sr_pinch" has 2 visible\/explored chamber tile\(s\) \(first at \(4, 4\)\)/i.test(
          e,
        ),
      ),
    ).toBe(true);

    // Even when FOV has NOT reached the pinch yet (visionRadius=1 at (1,1)), the 8-way perimeter seal still rejects it
    const farPinchFloor = makeSyntheticFloor(pinchRows, { x: 1, y: 1 }, {
      rooms: pinchRooms,
      visionRadius: 1,
      secretRooms: [pinchSecret],
    });
    expect(farPinchFloor.visible[idx44]).toBe(false);
    expect(farPinchFloor.explored[idx44]).toBe(false);
    const farPinchRes = validateDungeonFloor(farPinchFloor);
    expect(farPinchRes.ok).toBe(false);
    expect(
      farPinchRes.errors.some((e) =>
        /chamber tile \(4, 4\) is adjacent to walkable tile \(3, 3\) outside chamberTiles and crackedWallPos/i.test(
          e,
        ),
      ),
    ).toBe(true);

    // Standalone Section 8 FOV guard on a geometrically clean unrevealed secret room:
    // catches both stale explored-only leaks and visible+explored leaks
    const cleanBase = makeStandardSecretFloor();
    const cleanChamberIdx = 2 * cleanBase.width + 5;
    const tamperedExplored = cleanBase.explored.slice();
    tamperedExplored[cleanChamberIdx] = true;
    const exploredLeakRes = validateDungeonFloor({
      ...cleanBase,
      explored: tamperedExplored,
    });
    expect(exploredLeakRes.ok).toBe(false);
    expect(
      exploredLeakRes.errors.some((e) =>
        /fov inconsistency: unrevealed secret room "secret_1" has 1 visible\/explored chamber tile\(s\) \(first at \(5, 2\)\)/i.test(
          e,
        ),
      ),
    ).toBe(true);

    const tamperedVisible = cleanBase.visible.slice();
    tamperedVisible[cleanChamberIdx] = true;
    const visibleLeakRes = validateDungeonFloor({
      ...cleanBase,
      visible: tamperedVisible,
      explored: tamperedExplored,
    });
    expect(visibleLeakRes.ok).toBe(false);
    expect(
      visibleLeakRes.errors.some((e) =>
        /fov inconsistency: unrevealed secret room "secret_1" has 1 visible\/explored chamber tile\(s\) \(first at \(5, 2\)\)/i.test(
          e,
        ),
      ),
    ).toBe(true);

    // Diagonal chamber-to-chamber contact between two secret rooms (zero 4-way contact) is rejected:
    //   0123456789
    // 0 ##########
    // 1 #...#.####  spawn(1..3,1..3), sr_diag_a: cw=(4,1), chamber=[(5,1)]
    // 2 #...##.###  sr_diag_b: chamber=[(6,2)] touches (5,1) ONLY diagonally across walls (6,1) & (5,2)
    // 3 #...######  sr_diag_b: cw=(6,3)
    // 4 ##,###...#  corr(2,4), stairs(6..8,4..6)
    // 5 ##,,,,...#  corr(2..5,5)
    // 6 ######..>#  stairs_down(8,6)
    // 7 ##########
    const diagPairRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 6, y: 4, width: 3, height: 3, center: { x: 7, y: 5 }, kind: 'stairs' },
    ];
    const diagPairCleanRows = [
      '##########',
      '#...#.####',
      '#...##.###',
      '#...######',
      '##,###...#',
      '##,,,,...#',
      '######..>#',
      '##########',
    ];
    const diagSrA: SecretRoomNode = {
      id: 'sr_diag_a',
      crackedWallPos: { x: 4, y: 1 },
      pos: { x: 5, y: 1 },
      chamberTiles: [{ x: 5, y: 1 }],
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };
    const diagSrB: SecretRoomNode = {
      id: 'sr_diag_b',
      crackedWallPos: { x: 6, y: 3 },
      pos: { x: 6, y: 2 },
      chamberTiles: [{ x: 6, y: 2 }],
      kind: 'lore_vault',
      revealed: false,
      claimed: false,
    };
    const diagPairFloor = makeSyntheticFloor(diagPairCleanRows, { x: 2, y: 2 }, {
      rooms: diagPairRooms,
      secretRooms: [diagSrA, diagSrB],
    });
    const diagPairRes = validateDungeonFloor(diagPairFloor);
    expect(diagPairRes.ok).toBe(false);
    expect(
      diagPairRes.errors.some((e) =>
        /secret room "sr_diag_a" chamber tile \(5, 1\) is adjacent to secret room "sr_diag_b" chamberTiles without a separating wall/i.test(
          e,
        ),
      ),
    ).toBe(true);
  });

  it('keeps straight-through clean unrevealed secret chambers dark in FOV and valid even with player right next to crackedWallPos and room corners', () => {
    const vantagePoints: readonly Point[] = [
      { x: 3, y: 2 }, // directly west of crackedWallPos (4, 2)
      { x: 3, y: 1 }, // NE corner of spawn room
      { x: 3, y: 3 }, // SE corner of spawn room
    ];
    for (const playerPos of vantagePoints) {
      const floor = makeStandardSecretFloor({}, { playerPos, visionRadius: 10 });
      const cwIdx = 2 * floor.width + 4;
      expect(floor.visible[cwIdx]).toBe(true);

      const sr = floor.secretRooms?.[0];
      expect(sr).toBeDefined();
      if (sr !== undefined) {
        for (const ct of sr.chamberTiles) {
          const tIdx = ct.y * floor.width + ct.x;
          expect(
            floor.visible[tIdx],
            `visible leak at (${ct.x},${ct.y}) from player (${playerPos.x},${playerPos.y})`,
          ).toBe(false);
          expect(
            floor.explored[tIdx],
            `explored leak at (${ct.x},${ct.y}) from player (${playerPos.x},${playerPos.y})`,
          ).toBe(false);
        }
      }

      const res = validateDungeonFloor(floor);
      expect(
        res.ok,
        `player (${playerPos.x},${playerPos.y}): ${res.errors.join('; ')}`,
      ).toBe(true);
      expect(res.errors).toEqual([]);
    }
  });

  it('rejects crackedWallPos overlapping any room (including elite rooms) before reveal so revealSecretRoom preserves validator closure', () => {
    // 1. crackedWallPos (5,2) lies inside elite room #2 (x=5..8, y=2..2), while both its
    //    main-graph neighbor (5,1) and its chamber tile (5,3) lie strictly outside room #2.
    //    Without rejecting crackedWallPos room overlap and checking cwIdx against eliteMask,
    //    the unrevealed floor would pass validation and then fail Step 9 after revealSecretRoom!
    //   01234567890
    // 0 ###########
    // 1 #...,,,,,##  spawn(1..3,1..3), corridor(4..8,1)
    // 2 #...###..##  elite#2(5..8,2..2): (5,2)=cwPos('#'), (6,2)='#', (7,2)='.'(trial), (8,2)='.'
    // 3 #...#.#####  secret chamber=[(5,3)], pos=(5,3)
    // 4 ##,########
    // 5 #...#######  stairs(1..3,5..7)
    // 6 #...#######
    // 7 #..>#######
    // 8 ###########
    const cwInEliteRows = [
      '###########',
      '#...,,,,,##',
      '#...###..##',
      '#...#.#####',
      '##,########',
      '#...#######',
      '#...#######',
      '#..>#######',
      '###########',
    ];
    const cwInEliteRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
      { id: 2, x: 5, y: 2, width: 4, height: 1, center: { x: 7, y: 2 }, kind: 'elite' },
    ];
    const cwInEliteTrial: EliteTrialNode = {
      id: 'trial_cw_overlap',
      pos: { x: 7, y: 2 },
      kind: 'iron_gauntlet',
      rewardKind: 'rare_relic',
      resolved: false,
    };
    const srCwInElite: SecretRoomNode = {
      id: 'sr_cw_in_elite',
      crackedWallPos: { x: 5, y: 2 },
      pos: { x: 5, y: 3 },
      chamberTiles: [{ x: 5, y: 3 }],
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };
    const cwInEliteFloor = makeSyntheticFloor(cwInEliteRows, { x: 2, y: 2 }, {
      rooms: cwInEliteRooms,
      eliteTrials: [cwInEliteTrial],
      secretRooms: [srCwInElite],
    });

    const cwEliteUnrevRes = validateDungeonFloor(cwInEliteFloor);
    expect(cwEliteUnrevRes.ok).toBe(false);
    expect(
      cwEliteUnrevRes.errors.some((e) =>
        /secret room "sr_cw_in_elite" crackedWallPos \(5, 2\) overlaps room #2/i.test(e),
      ),
    ).toBe(true);
    expect(
      cwEliteUnrevRes.errors.some((e) =>
        /elite room #2 blocks the critical path.*secret room "sr_cw_in_elite" crackedWallPos \(5, 2\)/i.test(
          e,
        ),
      ),
    ).toBe(true);

    // 2. crackedWallPos overlapping a non-elite room (#2 normal) is also rejected upfront
    const cwInNormalRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
      { id: 2, x: 5, y: 2, width: 4, height: 1, center: { x: 7, y: 2 }, kind: 'normal' },
    ];
    const cwInNormalFloor = makeSyntheticFloor(cwInEliteRows, { x: 2, y: 2 }, {
      rooms: cwInNormalRooms,
      secretRooms: [srCwInElite],
    });
    const cwNormalRes = validateDungeonFloor(cwInNormalFloor);
    expect(cwNormalRes.ok).toBe(false);
    expect(
      cwNormalRes.errors.some((e) =>
        /secret room "sr_cw_in_elite" crackedWallPos \(5, 2\) overlaps room #2/i.test(e),
      ),
    ).toBe(true);
  });

  it('handles mid-run allowPlayerOutsideSpawn trap+elite secret-room fallbacks, 2-elite+trap joint blocks, and diagonal cross-room crackedWallPos contact', () => {
    const jointRows = [
      '###############',
      '#...##...###..#',
      '#...,,...,,#..#',
      '#...##...#,#..#',
      '##,#######,####',
      '#...,,,,,,,####',
      '#...###########',
      '#..>###########',
      '###############',
    ];
    const jointRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
      { id: 2, x: 6, y: 1, width: 3, height: 3, center: { x: 7, y: 2 }, kind: 'elite' },
    ];
    const trial: EliteTrialNode = {
      id: 'trial_midrun',
      pos: { x: 7, y: 2 },
      kind: 'iron_gauntlet',
      rewardKind: 'rare_relic',
      resolved: false,
    };
    const srMidRun: SecretRoomNode = {
      id: 'sr_midrun',
      crackedWallPos: { x: 11, y: 2 },
      pos: { x: 13, y: 2 },
      chamberTiles: [
        { x: 12, y: 1 },
        { x: 13, y: 1 },
        { x: 12, y: 2 },
        { x: 13, y: 2 },
        { x: 12, y: 3 },
        { x: 13, y: 3 },
      ],
      kind: 'lore_vault',
      revealed: false,
      claimed: false,
    };

    // 1. Mid-run player inside revealed secret room behind a sole-choke trap at (10,2):
    //    spawnTrapOnlyDist fallback must NOT emit a false joint trap+elite error for sr_midrun
    const revSoleTrapBase = revealSecretRoom(
      makeSyntheticFloor(jointRows, { x: 2, y: 2 }, {
        rooms: jointRooms,
        eliteTrials: [trial],
        traps: [makeTrap({ id: 't_sole_midrun', pos: { x: 10, y: 2 } })],
        secretRooms: [srMidRun],
      }),
      'sr_midrun',
    ).floor;
    const playerInsideBehindSoleTrap = updateFloorVisibility({
      ...revSoleTrapBase,
      playerPos: { x: 12, y: 2 },
    });
    const soleMidRunRes = validateDungeonFloor(playerInsideBehindSoleTrap, {
      allowPlayerOutsideSpawn: true,
    });
    expect(soleMidRunRes.ok).toBe(false);
    expect(
      soleMidRunRes.errors.some((e) => /trap-free & non-elite bypass violation/i.test(e)),
    ).toBe(false);

    // 2. Mid-run player inside revealed secret room when trap at (7,5) blocks only the non-elite bypass:
    //    joint trap+elite violation MUST still fire for sr_midrun
    const revBypassTrapBase = revealSecretRoom(
      makeSyntheticFloor(jointRows, { x: 2, y: 2 }, {
        rooms: jointRooms,
        eliteTrials: [trial],
        traps: [makeTrap({ id: 't_byp_midrun', pos: { x: 7, y: 5 } })],
        secretRooms: [srMidRun],
      }),
      'sr_midrun',
    ).floor;
    const playerInsideWithBypassTrap = updateFloorVisibility({
      ...revBypassTrapBase,
      playerPos: { x: 12, y: 2 },
    });
    const bypassMidRunRes = validateDungeonFloor(playerInsideWithBypassTrap, {
      allowPlayerOutsideSpawn: true,
    });
    expect(bypassMidRunRes.ok).toBe(false);
    expect(
      bypassMidRunRes.errors.some((e) =>
        /trap-free & non-elite bypass violation:.*secret room "sr_midrun" at \(13, 2\)/i.test(e),
      ),
    ).toBe(true);

    // 3. Mid-run player standing directly ON sole-choke trap (10,2) with unrevealed secret room:
    //    switchedBypassOrigin reports trap-only violation and NO duplicate joint trap+elite violation
    const playerOnSoleTrap = makeSyntheticFloor(jointRows, { x: 10, y: 2 }, {
      rooms: jointRooms,
      eliteTrials: [trial],
      traps: [makeTrap({ id: 't_on_sole', pos: { x: 10, y: 2 } })],
      secretRooms: [srMidRun],
    });
    const onSoleRes = validateDungeonFloor(playerOnSoleTrap, {
      allowPlayerOutsideSpawn: true,
    });
    expect(onSoleRes.ok).toBe(false);
    expect(
      onSoleRes.errors.some((e) =>
        /trap-free bypass violation: secret room "sr_midrun" crackedWallPos \(11, 2\)/i.test(e),
      ),
    ).toBe(true);
    expect(
      onSoleRes.errors.some((e) => /trap-free & non-elite bypass violation/i.test(e)),
    ).toBe(false);

    // 4. Two elite rooms (#2, #3) + active trap on 3rd non-elite corridor jointly block sr_midrun:
    const triPathRows = [
      '###############',
      '#...##...###..#',
      '#...,,...,,#..#',
      '#...##...#,#..#',
      '##,#######,####',
      '#...##...#,####',
      '#...,,...,,####',
      '#..>##...#,####',
      '##,#######,####',
      '##,,,,,,,,,####',
      '###############',
    ];
    const triPathRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
      { id: 2, x: 6, y: 1, width: 3, height: 3, center: { x: 7, y: 2 }, kind: 'elite' },
      { id: 3, x: 6, y: 5, width: 3, height: 3, center: { x: 7, y: 6 }, kind: 'elite' },
    ];
    const triPathTrials: readonly EliteTrialNode[] = [
      trial,
      {
        id: 'trial_midrun_3',
        pos: { x: 7, y: 6 },
        kind: 'ember_crucible',
        rewardKind: 'high_bond_sigil',
        resolved: false,
      },
    ];
    const triClean = makeSyntheticFloor(triPathRows, { x: 2, y: 2 }, {
      rooms: triPathRooms,
      eliteTrials: triPathTrials,
      secretRooms: [srMidRun],
    });
    expect(validateDungeonFloor(triClean).ok).toBe(true);

    const triTrappedUnrev = makeSyntheticFloor(triPathRows, { x: 2, y: 2 }, {
      rooms: triPathRooms,
      eliteTrials: triPathTrials,
      traps: [makeTrap({ id: 't_tri_3rd', pos: { x: 6, y: 9 } })],
      secretRooms: [srMidRun],
    });
    const triUnrevRes = validateDungeonFloor(triTrappedUnrev);
    expect(triUnrevRes.ok).toBe(false);
    expect(
      triUnrevRes.errors.some((e) =>
        /trap-free & non-elite bypass violation:.*active traps and elite room\(s\) \(#2, #3\).*secret room "sr_midrun" crackedWallPos \(11, 2\)/i.test(
          e,
        ),
      ),
    ).toBe(true);

    const triTrappedRev = revealSecretRoom(triTrappedUnrev, 'sr_midrun').floor;
    const triRevRes = validateDungeonFloor(triTrappedRev);
    expect(triRevRes.ok).toBe(false);
    expect(
      triRevRes.errors.some((e) =>
        /trap-free & non-elite bypass violation:.*active traps and elite room\(s\) \(#2, #3\).*secret room "sr_midrun" at \(13, 2\)/i.test(
          e,
        ),
      ),
    ).toBe(true);

    // 5. Diagonal crackedWallPos-to-other-chamberTiles contact (0 cardinal contact) rejected upfront
    const diagCwRows = [
      '###########',
      '#...#.#####',
      '#...###,###',
      '#...##.,###',
      '##,########',
      '#...#######',
      '#...#######',
      '#..>#######',
      '###########',
    ];
    const diagCwRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
    ];
    const diagCwSrA: SecretRoomNode = {
      id: 'sr_diag_cw_a',
      crackedWallPos: { x: 4, y: 1 },
      pos: { x: 5, y: 1 },
      chamberTiles: [{ x: 5, y: 1 }],
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };
    const diagCwSrB: SecretRoomNode = {
      id: 'sr_diag_cw_b',
      crackedWallPos: { x: 6, y: 2 },
      pos: { x: 6, y: 3 },
      chamberTiles: [{ x: 6, y: 3 }],
      kind: 'lore_vault',
      revealed: false,
      claimed: false,
    };
    const diagCwFloor = makeSyntheticFloor(diagCwRows, { x: 2, y: 2 }, {
      rooms: diagCwRooms,
      secretRooms: [diagCwSrA, diagCwSrB],
    });
    const diagCwRes = validateDungeonFloor(diagCwFloor);
    expect(diagCwRes.ok).toBe(false);
    expect(
      diagCwRes.errors.some((e) =>
        /secret room "sr_diag_cw_b" crackedWallPos \(6, 2\) is adjacent to secret room "sr_diag_cw_a" chamberTiles/i.test(
          e,
        ),
      ),
    ).toBe(true);
  });
});

describe('Round 4B Split 1: renderDungeonAscii "?" glyph & hardening', () => {
  it('renders "?" on unrevealed crackedWallPos in full and visible/explored fog, moves "?" to pos after reveal, and clears once claimed', () => {
    // Wide floor so player can walk away and leave crackedWallPos explored-but-not-visible!
    const rows = [
      '#############',
      '#.......#..##',
      '#.......#..##',
      '#.......#..##',
      '##,##########',
      '#...#########',
      '#...#########',
      '#..>#########',
      '#############',
    ];
    const rooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 7, height: 3, center: { x: 4, y: 2 }, kind: 'spawn' },
      { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
    ];
    const sr: SecretRoomNode = {
      id: 'sr_ascii',
      crackedWallPos: { x: 8, y: 2 },
      pos: { x: 10, y: 2 },
      chamberTiles: [
        { x: 9, y: 1 },
        { x: 10, y: 1 },
        { x: 9, y: 2 },
        { x: 10, y: 2 },
        { x: 9, y: 3 },
        { x: 10, y: 3 },
      ],
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };

    const startFloor = makeSyntheticFloor(rows, { x: 1, y: 2 }, {
      rooms,
      visionRadius: 3,
      secretRooms: [sr],
    });

    // 1. Full mode renders '?' on unrevealed crackedWallPos (8,2) and '.' on pos (10,2)
    const fullInitial = renderDungeonAscii(startFloor, 'full').split('\n');
    expect(fullInitial[2]?.[8]).toBe('?');
    expect(fullInitial[2]?.[10]).toBe('.');

    // 2. Fog mode while (8,2) is unexplored: renders ' ' (no '?' leaked through fog!)
    const fogUnexplored = renderDungeonAscii(startFloor, 'fog');
    expect(fogUnexplored).not.toContain('?');
    expect(fogUnexplored.split('\n')[2]?.[8]).toBe(' ');

    // 3. Walk right until (8,2) is visible (player at x=6, dist=2 <= visionRadius 3)
    let cur = startFloor;
    for (let i = 0; i < 5; i++) {
      cur = movePlayer(cur, 'right').floor;
    }
    expect(cur.playerPos).toEqual({ x: 6, y: 2 });
    expect(cur.visible[2 * cur.width + 8]).toBe(true);
    expect(renderDungeonAscii(cur, 'fog').split('\n')[2]?.[8]).toBe('?');

    // 4. Walk back left so (8,2) is explored-but-not-visible -> STILL renders '?'!
    let backed = cur;
    for (let i = 0; i < 5; i++) {
      backed = movePlayer(backed, 'left').floor;
    }
    expect(backed.visible[2 * backed.width + 8]).toBe(false);
    expect(backed.explored[2 * backed.width + 8]).toBe(true);
    expect(renderDungeonAscii(backed, 'fog').split('\n')[2]?.[8]).toBe('?');

    // 5. Reveal while standing near (6,2): crackedWallPos (8,2) becomes '.', pos (10,2) becomes '?'!
    const nearWall = movePlayer(cur, 'right').floor; // player at (7,2), dist to (10,2) = 3 <= visionRadius 3
    const revealed = revealSecretRoom(nearWall, 'sr_ascii').floor;
    expect(revealed.visible[2 * revealed.width + 10]).toBe(true);
    const fogRevealed = renderDungeonAscii(revealed, 'fog').split('\n');
    expect(fogRevealed[2]?.[8]).toBe('.');
    expect(fogRevealed[2]?.[10]).toBe('?');
    const fullRevealed = renderDungeonAscii(revealed, 'full').split('\n');
    expect(fullRevealed[2]?.[8]).toBe('.');
    expect(fullRevealed[2]?.[10]).toBe('?');

    // 6. Walk away so revealed chamber is explored-but-not-visible:
    //    crackedWallPos (8,2) renders ':', unclaimed pos (10,2) STILL renders '?'!
    let farAfterReveal = revealed;
    for (let i = 0; i < 5; i++) {
      farAfterReveal = movePlayer(farAfterReveal, 'left').floor;
    }
    expect(farAfterReveal.visible[2 * farAfterReveal.width + 10]).toBe(false);
    expect(farAfterReveal.explored[2 * farAfterReveal.width + 10]).toBe(true);
    const fogExploredRevealed = renderDungeonAscii(farAfterReveal, 'fog').split('\n');
    expect(fogExploredRevealed[2]?.[8]).toBe(':');
    expect(fogExploredRevealed[2]?.[10]).toBe('?');

    // 7. Claim via markSecretRoomClaimed: '?' vanishes in both fog and full mode
    const claimed = markSecretRoomClaimed(farAfterReveal, 'sr_ascii');
    expect(renderDungeonAscii(claimed, 'full')).not.toContain('?');
    expect(renderDungeonAscii(claimed, 'fog')).not.toContain('?');
    expect(renderDungeonAscii(claimed, 'full').split('\n')[2]?.[10]).toBe('.');
    expect(renderDungeonAscii(claimed, 'fog').split('\n')[2]?.[10]).toBe(':');
  });

  it('respects ASCII precedence for "?" and fails closed on malformed secretRooms', () => {
    const base = makeSyntheticFloor(
      [
        '##########',
        '#......,.#',
        '##########',
      ],
      { x: 1, y: 1 },
    );

    // Precedence: @/E/X/!/>/&/* beat '?'; '?' beats ^ and floor/wall
    const precFloor: DungeonFloor = {
      ...base,
      encounters: [makeEncounter({ id: 'e0', pos: { x: 2, y: 1 }, tier: 'common' })],
      shrines: [makeShrine({ id: 'sh0', pos: { x: 3, y: 1 } })],
      altars: [
        {
          id: 'al0',
          pos: { x: 4, y: 1 },
          kind: 'vitality_pact',
          used: false,
          hpCostPct: 20,
        },
      ],
      eliteTrials: [
        {
          id: 'tr0',
          pos: { x: 5, y: 1 },
          kind: 'iron_gauntlet',
          rewardKind: 'rare_relic',
          resolved: false,
        },
      ],
      traps: [makeTrap({ id: 'trap0', pos: { x: 6, y: 1 }, visible: true })],
      secretRooms: [1, 2, 3, 4, 5, 6].map((x) => ({
        id: `sr_${x}`,
        crackedWallPos: { x: 7, y: 1 },
        pos: { x, y: 1 },
        chamberTiles: [{ x, y: 1 }],
        kind: 'relic_cache' as const,
        revealed: true,
        claimed: false,
      })),
    };
    const row = renderDungeonAscii(precFloor, 'full').split('\n')[1] ?? '';
    expect(row[1]).toBe('@');
    expect(row[2]).toBe('E');
    expect(row[3]).toBe('!');
    expect(row[4]).toBe('&');
    expect(row[5]).toBe('*');
    expect(row[6]).toBe('?');

    // Malformed secretRooms never crash and never render phantom '?'
    const malformedLists: readonly unknown[] = [
      {},
      null,
      undefined,
      42,
      [null],
      [undefined],
      new Array(2),
      [{ id: 'corrupt_claimed_unrev', crackedWallPos: { x: 2, y: 1 }, pos: { x: 3, y: 1 }, revealed: false, claimed: true }],
      [{ id: 'corrupt_rev', crackedWallPos: { x: 2, y: 1 }, pos: { x: 3, y: 1 }, revealed: 0, claimed: false }],
      [{ id: 'corrupt_clm', crackedWallPos: { x: 2, y: 1 }, pos: { x: 3, y: 1 }, revealed: true, claimed: '' }],
      [{ id: 999, crackedWallPos: { x: 2, y: 1 }, pos: { x: 3, y: 1 }, revealed: false, claimed: false }],
      [{ id: 'bad_cw', crackedWallPos: Object.assign([2, 1], { x: 2, y: 1 }), pos: null, revealed: false, claimed: false }],
      [{ id: 'oob', crackedWallPos: { x: -1, y: 99 }, pos: { x: 99, y: 1 }, revealed: false, claimed: false }],
      [{ id: 'frac', crackedWallPos: { x: 2.5, y: 1 }, pos: { x: 3.5, y: 1 }, revealed: true, claimed: false }],
      [Object.assign([], { id: 'arr', crackedWallPos: { x: 2, y: 1 }, pos: { x: 3, y: 1 }, revealed: false, claimed: false })],
    ];
    for (const bad of malformedLists) {
      const f = {
        ...base,
        secretRooms: bad as unknown as readonly SecretRoomNode[],
      };
      expect(() => renderDungeonAscii(f, 'full')).not.toThrow();
      expect(() => renderDungeonAscii(f, 'fog')).not.toThrow();
      expect(renderDungeonAscii(f, 'full')).not.toContain('?');
      expect(renderDungeonAscii(f, 'fog')).not.toContain('?');
    }
  });
});
