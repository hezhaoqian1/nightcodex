import { describe, expect, it } from 'vitest';
import {
  advanceEncounters,
  alertEncountersNear,
  computeVisible,
  generateDungeonFloor,
  markEncounterResolved,
  markVaultOpened,
  movePlayer,
  renderDungeonAscii,
  validateDungeonBatch,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import type {
  DungeonFloor,
  DungeonRng,
  EncounterNode,
  Point,
  Room,
  TileKind,
  VaultNode,
} from '../src/sim/dungeon';

/** Self-contained deterministic Mulberry32 PRNG for isolated validator tests. */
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
      return nextUint32() / 0x1_0000_0000;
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
    for (const prop of Object.values(value as Record<string, unknown>)) {
      deepFreeze(prop);
    }
  }
  return value;
}

function makeEncounter(
  overrides: Partial<EncounterNode> & { readonly id: string; readonly pos: Point },
): EncounterNode {
  return {
    id: overrides.id,
    speciesId: overrides.speciesId ?? 'wild_corrode_01',
    pos: overrides.pos,
    tier: overrides.tier ?? 'common',
    aiState: overrides.aiState ?? 'idle',
    aggroRadius: overrides.aggroRadius ?? 6,
    resolved: overrides.resolved ?? false,
  };
}

function makeSyntheticFloor(
  rows: readonly string[],
  playerPos: Point,
  options?: {
    readonly visionRadius?: number;
    readonly rooms?: readonly Room[];
    readonly encounters?: readonly EncounterNode[];
    readonly vaults?: readonly VaultNode[];
    readonly isBossFloor?: boolean;
    readonly stairsUnlocked?: boolean;
  },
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

  const visionRadius = options?.visionRadius ?? 6;
  const isBossFloor = options?.isBossFloor ?? false;
  const stairsUnlocked = options?.stairsUnlocked ?? !isBossFloor;
  const visible = computeVisible(width, height, tiles, playerPos, visionRadius);
  const rooms: readonly Room[] = options?.rooms ?? [
    {
      id: 0,
      x: 1,
      y: 1,
      width: Math.max(1, width - 2),
      height: Math.max(1, height - 2),
      center: playerPos,
      kind: 'spawn',
    },
  ];

  return {
    width,
    height,
    floorIndex: 1,
    isBossFloor,
    stairsUnlocked,
    tiles,
    rooms,
    playerPos,
    stairsPos,
    encounters: options?.encounters ?? [],
    shrines: [],
    ...(options?.vaults !== undefined ? { vaults: options.vaults } : {}),
    visionRadius,
    visible,
    explored: visible.slice(),
  };
}

describe('1000-seed deterministic dungeon validation', () => {
  const SEEDS_1000: readonly number[] = Array.from(
    { length: 1000 },
    (_, i) => (i + 1) * 7919 + 17,
  );

  it('passes 1000/1000 default-mode floors across Floors 1..5 with >=95% detour loops', () => {
    const report = validateDungeonBatch(SEEDS_1000, (seed, index) =>
      generateDungeonFloor(createTestRng(seed), {
        floorIndex: (index % 5) + 1,
      }),
    );

    expect(report.totalSeeds).toBe(1000);
    expect(report.failedSeeds).toBe(0);
    expect(report.passedSeeds).toBe(1000);
    expect(report.firstFailures).toEqual([]);

    // 100% reachability & healthy structural distribution
    expect(report.stairsDistance.min).toBeGreaterThan(0);
    expect(report.roomCount.min).toBeGreaterThanOrEqual(5);
    expect(report.roomCount.max).toBeLessThanOrEqual(9);
    expect(report.roomKindTotals.spawn).toBe(1000);
    expect(report.roomKindTotals.stairs).toBe(1000);
    expect(report.roomKindTotals.shrine).toBeGreaterThanOrEqual(1000);
    expect(report.roomKindTotals.vault).toBe(0);
    expect(report.vaultCount).toEqual({ min: 0, max: 0, avg: 0 });
    expect(report.sanctuaryCount).toEqual({ min: 0, max: 0, avg: 0 });
    expect(report.encounterCount.min).toBeGreaterThanOrEqual(4);
    expect(report.encounterCount.max).toBeLessThanOrEqual(6);
    expect(report.shrineCount.min).toBeGreaterThanOrEqual(1);
    expect(report.shrineCount.max).toBeLessThanOrEqual(2);

    // Tactical flanking loops
    expect(report.detourLoopRatePct).toBeGreaterThanOrEqual(95);
  });

  it('passes 1000/1000 vault+sanctuary floors across Floors 1..5 with >=990 vaults, 0 overlap, and full determinism', () => {
    const generateVaultSanctuary = (seed: number, index: number): DungeonFloor =>
      generateDungeonFloor(createTestRng(seed), {
        floorIndex: (index % 5) + 1,
        includeSanctuary: true,
        includeVault: true,
      });

    const reportA = validateDungeonBatch(SEEDS_1000, generateVaultSanctuary);
    const reportB = validateDungeonBatch(SEEDS_1000, generateVaultSanctuary);

    // Strict batch determinism
    expect(reportA).toEqual(reportB);

    expect(reportA.totalSeeds).toBe(1000);
    expect(reportA.failedSeeds).toBe(0);
    expect(reportA.passedSeeds).toBe(1000);
    expect(reportA.firstFailures).toEqual([]);

    // Vault placement coverage & integrity
    expect(reportA.roomKindTotals.vault).toBeGreaterThanOrEqual(990);
    expect(reportA.vaultCount.avg).toBeGreaterThanOrEqual(0.99);
    expect(reportA.vaultCount.max).toBe(1);
    expect(reportA.stairsDistance.min).toBeGreaterThan(0);
    expect(reportA.detourLoopRatePct).toBeGreaterThanOrEqual(95);

    // Sanctuaries appear on Floors 2..5 (800 of 1000 floors)
    expect(reportA.sanctuaryCount.min).toBe(0);
    expect(reportA.sanctuaryCount.max).toBe(1);
    expect(reportA.sanctuaryCount.avg).toBe(0.8);
  });

  it('keeps compact 18x14 and pathological constant-RNG floors valid with vault+sanctuary enabled', () => {
    const zeroRng: DungeonRng = { nextFloat: () => 0, nextInt: (min) => min };
    const maxRng: DungeonRng = { nextFloat: () => 0.999999, nextInt: (_min, max) => max };

    for (const rng of [zeroRng, maxRng]) {
      for (const floorIndex of [1, 2, 3]) {
        const floor = generateDungeonFloor(rng, {
          width: 18,
          height: 14,
          floorIndex,
          includeSanctuary: true,
          includeVault: true,
        });
        const res = validateDungeonFloor(floor);
        expect(res.ok).toBe(true);
        expect(res.errors).toEqual([]);
        expect(floor.vaults).toBeDefined();
      }
    }

    // Tight 5-room floors with both sanctuary & vault + vault-only mode (sanctuaries omitted)
    for (let i = 0; i < 40; i++) {
      const seed = (i + 1) * 7919 + 17;
      const tightFloor = generateDungeonFloor(createTestRng(seed), {
        floorIndex: (i % 5) + 1,
        targetRooms: 5,
        includeSanctuary: true,
        includeVault: true,
      });
      expect(validateDungeonFloor(tightFloor).ok).toBe(true);
      expect(tightFloor.vaults?.length).toBe(1);

      const vaultOnly = generateDungeonFloor(createTestRng(seed), {
        floorIndex: (i % 5) + 1,
        includeVault: true,
      });
      expect(validateDungeonFloor(vaultOnly).ok).toBe(true);
      expect(vaultOnly.vaults?.length).toBe(1);
      expect('sanctuaries' in vaultOnly).toBe(false);
    }
  });
});

describe('backward-compatibility & zero RNG drift', () => {
  it('produces byte-identical JSON between default config and includeVault: false and omits vaults', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const floorIndex = (seed % 5) + 1;
      const defaultFloor = generateDungeonFloor(createTestRng(seed * 101), { floorIndex });
      const explicitFalseFloor = generateDungeonFloor(createTestRng(seed * 101), {
        floorIndex,
        includeVault: false,
      });

      expect(JSON.stringify(defaultFloor)).toBe(JSON.stringify(explicitFalseFloor));
      expect('vaults' in defaultFloor).toBe(false);
      expect(defaultFloor.vaults).toBeUndefined();
      expect(defaultFloor.rooms.some((r) => r.kind === 'vault')).toBe(false);
    }
  });

  it('consumes zero extra RNG when includeVault: true (preserves tiles, encounters, shrines, sanctuaries)', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const floorIndex = (seed % 5) + 1;
      const rngBase = createTestRng(seed * 313);
      const rngVault = createTestRng(seed * 313);

      const withoutVault = generateDungeonFloor(rngBase, {
        floorIndex,
        includeSanctuary: true,
      });
      const withVault = generateDungeonFloor(rngVault, {
        floorIndex,
        includeSanctuary: true,
        includeVault: true,
      });

      // Exact RNG stream position preserved after generation
      expect(rngVault.nextInt(0, 1_000_000)).toBe(rngBase.nextInt(0, 1_000_000));

      // All non-vault state remains identical
      expect(withVault.tiles).toEqual(withoutVault.tiles);
      expect(withVault.playerPos).toEqual(withoutVault.playerPos);
      expect(withVault.stairsPos).toEqual(withoutVault.stairsPos);
      expect(withVault.shrines).toEqual(withoutVault.shrines);
      expect(withVault.encounters).toEqual(withoutVault.encounters);
      expect(withVault.sanctuaries).toEqual(withoutVault.sanctuaries);
      expect(withVault.visible).toEqual(withoutVault.visible);
      expect(withVault.explored).toEqual(withoutVault.explored);
    }
  });
});

describe('validator negative invariant tests & detour loop detection', () => {
  it('catches disconnected stairs and unreachable rooms', () => {
    const valid = generateDungeonFloor(createTestRng(4242), { floorIndex: 1 });
    expect(validateDungeonFloor(valid).ok).toBe(true);

    // Wall off every cardinal neighbor of stairsPos
    const sealedTiles = valid.tiles.slice();
    const { x: sx, y: sy } = valid.stairsPos;
    for (const [dx, dy] of [
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0],
    ] as const) {
      const nx = sx + dx;
      const ny = sy + dy;
      if (nx >= 0 && nx < valid.width && ny >= 0 && ny < valid.height) {
        sealedTiles[ny * valid.width + nx] = 'wall';
      }
    }

    const res = validateDungeonFloor({ ...valid, tiles: sealedTiles });
    expect(res.ok).toBe(false);
    expect(res.metrics.stairsDistance).toBe(-1);
    expect(res.errors.some((e) => e.includes('stairsPos') && e.includes('unreachable'))).toBe(true);
    expect(res.errors.some((e) => e.includes('center') && e.includes('unreachable'))).toBe(true);
  });

  it('catches breached outer wall border', () => {
    const valid = generateDungeonFloor(createTestRng(1001), { floorIndex: 1 });
    const breachedTiles = valid.tiles.slice();
    breachedTiles[0] = 'floor';

    const res = validateDungeonFloor({ ...valid, tiles: breachedTiles });
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('Outer wall border breached'))).toBe(true);
  });

  it('catches overlapping entity coordinates (vault on shrine, encounter on stairs)', () => {
    const base = generateDungeonFloor(createTestRng(2026), {
      floorIndex: 2,
      includeSanctuary: true,
      includeVault: true,
    });
    expect(validateDungeonFloor(base).ok).toBe(true);

    const shrine0 = base.shrines[0]!;
    const vault0 = base.vaults![0]!;
    const vaultOnShrine: DungeonFloor = {
      ...base,
      vaults: [{ ...vault0, pos: { ...shrine0.pos } }],
    };
    const resVaultShrine = validateDungeonFloor(vaultOnShrine);
    expect(resVaultShrine.ok).toBe(false);
    expect(
      resVaultShrine.errors.some(
        (e) => e.includes('Entity overlap') && e.includes('vault') && e.includes('shrine'),
      ),
    ).toBe(true);

    const enc0 = base.encounters[0]!;
    const encOnStairs: DungeonFloor = {
      ...base,
      encounters: [{ ...enc0, pos: { ...base.stairsPos } }, ...base.encounters.slice(1)],
    };
    const resEncStairs = validateDungeonFloor(encOnStairs);
    expect(resEncStairs.ok).toBe(false);
    expect(
      resEncStairs.errors.some(
        (e) => e.includes('Entity overlap') && e.includes('encounter') && e.includes('stairs'),
      ),
    ).toBe(true);

    // Vault colliding with sanctuary
    const sanc0 = base.sanctuaries![0]!;
    const vaultOnSanctuary: DungeonFloor = {
      ...base,
      vaults: [{ ...vault0, pos: { ...sanc0.pos } }],
    };
    const resVaultSanc = validateDungeonFloor(vaultOnSanctuary);
    expect(resVaultSanc.ok).toBe(false);
    expect(
      resVaultSanc.errors.some(
        (e) => e.includes('Entity overlap') && e.includes('vault') && e.includes('sanctuary'),
      ),
    ).toBe(true);
  });

  it('catches invalid dimensions, array mismatches, empty/duplicate rooms, and duplicate entity IDs', () => {
    const base = generateDungeonFloor(createTestRng(7171), {
      floorIndex: 2,
      includeSanctuary: true,
      includeVault: true,
    });

    const badDims = validateDungeonFloor({
      ...base,
      width: 0,
      tiles: [],
      visible: [true],
      explored: [],
    });
    expect(badDims.ok).toBe(false);
    expect(badDims.errors.some((e) => e.includes('Invalid floor width'))).toBe(true);
    expect(badDims.errors.some((e) => e.includes('visible.length'))).toBe(true);

    const emptyRooms = validateDungeonFloor({ ...base, rooms: [] });
    expect(emptyRooms.ok).toBe(false);
    expect(emptyRooms.errors.some((e) => e.includes('zero rooms'))).toBe(true);

    const room0 = base.rooms[0]!;
    const room1 = base.rooms[1]!;
    const dupRoomId = validateDungeonFloor({
      ...base,
      rooms: [room0, { ...room1, id: room0.id }, ...base.rooms.slice(2)],
    });
    expect(dupRoomId.ok).toBe(false);
    expect(dupRoomId.errors.some((e) => e.includes('Duplicate room id'))).toBe(true);

    const borderRoom = validateDungeonFloor({
      ...base,
      rooms: [{ ...room0, x: 0 }, ...base.rooms.slice(1)],
    });
    expect(borderRoom.ok).toBe(false);
    expect(borderRoom.errors.some((e) => e.includes('violate outer wall border'))).toBe(true);

    const shrine0 = base.shrines[0]!;
    const dupShrine = validateDungeonFloor({
      ...base,
      shrines: [shrine0, { ...shrine0 }],
    });
    expect(dupShrine.ok).toBe(false);
    expect(dupShrine.errors.some((e) => e.includes('Duplicate shrine id'))).toBe(true);

    const vault0 = base.vaults![0]!;
    const dupVault = validateDungeonFloor({
      ...base,
      vaults: [vault0, { ...vault0 }],
    });
    expect(dupVault.ok).toBe(false);
    expect(dupVault.errors.some((e) => e.includes('Duplicate vault id'))).toBe(true);

    // Vault room present when vaults array is omitted
    const { vaults: _dropped, ...withoutVaultsField } = base;
    const missingVaultNode = validateDungeonFloor(withoutVaultsField);
    expect(missingVaultNode.ok).toBe(false);
    expect(missingVaultNode.errors.some((e) => e.includes('no corresponding VaultNode'))).toBe(true);
  });

  it('catches boss floor contract violations and accepts boss floor once boss is resolved', () => {
    const bossFloor = generateDungeonFloor(createTestRng(3030), { floorIndex: 3 });
    expect(validateDungeonFloor(bossFloor).ok).toBe(true);

    // Resolving the boss unlocks stairs and remains valid
    const boss = bossFloor.encounters.find((e) => e.tier === 'boss')!;
    const defeatedBossFloor = markEncounterResolved(bossFloor, boss.id);
    expect(defeatedBossFloor.stairsUnlocked).toBe(true);
    expect(validateDungeonFloor(defeatedBossFloor).ok).toBe(true);

    // 1. Boss floor with stairsUnlocked: true while boss is unresolved
    const unlockedEarly = validateDungeonFloor({ ...bossFloor, stairsUnlocked: true });
    expect(unlockedEarly.ok).toBe(false);
    expect(unlockedEarly.errors.some((e) => e.includes('stairsUnlocked'))).toBe(true);

    // 2. Boss floor missing any boss encounter
    const withoutBoss = validateDungeonFloor({
      ...bossFloor,
      encounters: bossFloor.encounters.filter((e) => e.tier !== 'boss'),
      stairsUnlocked: true,
    });
    expect(withoutBoss.ok).toBe(false);
    expect(withoutBoss.errors.some((e) => e.includes('missing a tier="boss"'))).toBe(true);

    // 3. Non-boss floor containing a boss encounter or locked stairs
    const normalFloor = generateDungeonFloor(createTestRng(3031), { floorIndex: 1 });
    const enc0 = normalFloor.encounters[0]!;
    const rogueBoss = validateDungeonFloor({
      ...normalFloor,
      encounters: [{ ...enc0, tier: 'boss' }, ...normalFloor.encounters.slice(1)],
      stairsUnlocked: false,
    });
    expect(rogueBoss.ok).toBe(false);
    expect(rogueBoss.errors.some((e) => e.includes('Non-boss floor contains'))).toBe(true);
    expect(rogueBoss.errors.some((e) => e.includes('Non-boss floor must have stairsUnlocked'))).toBe(true);
  });

  it('catches FOV inconsistencies (visible without explored, playerPos not visible)', () => {
    const base = generateDungeonFloor(createTestRng(5050), { floorIndex: 1 });
    const playerIdx = base.playerPos.y * base.width + base.playerPos.x;

    const badExplored = base.explored.slice();
    badExplored[playerIdx] = false;
    const resExplored = validateDungeonFloor({ ...base, explored: badExplored });
    expect(resExplored.ok).toBe(false);
    expect(resExplored.errors.some((e) => e.includes('not marked explored'))).toBe(true);

    const badVisible = base.visible.slice();
    badVisible[playerIdx] = false;
    const resVisible = validateDungeonFloor({ ...base, visible: badVisible });
    expect(resVisible.ok).toBe(false);
    expect(resVisible.errors.some((e) => e.includes('playerPos') && e.includes('not marked visible'))).toBe(true);
  });

  it('catches vault integrity violations (vault in spawn room, vault room without VaultNode, vault on stairs, invalid alertRadius) and does not mutate frozen floors', () => {
    const base = deepFreeze(
      generateDungeonFloor(createTestRng(6060), {
        floorIndex: 1,
        includeVault: true,
      }),
    );
    expect(validateDungeonFloor(base).ok).toBe(true);

    const spawnRoom = base.rooms.find((r) => r.kind === 'spawn')!;
    const vault0 = base.vaults![0]!;

    // Pick a free tile inside spawnRoom (not playerPos)
    const spawnTile: Point =
      spawnRoom.x !== base.playerPos.x || spawnRoom.y !== base.playerPos.y
        ? { x: spawnRoom.x, y: spawnRoom.y }
        : { x: spawnRoom.x + 1, y: spawnRoom.y };

    const inSpawn = validateDungeonFloor({
      ...base,
      vaults: [{ ...vault0, pos: spawnTile }],
    });
    expect(inSpawn.ok).toBe(false);
    expect(inSpawn.errors.some((e) => e.includes('inside the spawn room'))).toBe(true);
    expect(inSpawn.errors.some((e) => e.includes('no corresponding VaultNode'))).toBe(true);

    const onStairs = validateDungeonFloor({
      ...base,
      vaults: [{ ...vault0, pos: { ...base.stairsPos } }],
    });
    expect(onStairs.ok).toBe(false);
    expect(onStairs.errors.some((e) => e.includes('stairs_down'))).toBe(true);

    // Negative and non-integer alertRadius
    const negAlert = validateDungeonFloor({
      ...base,
      vaults: [{ ...vault0, alertRadius: -1 }],
    });
    expect(negAlert.ok).toBe(false);
    expect(negAlert.errors.some((e) => e.includes('invalid alertRadius'))).toBe(true);

    const fracAlert = validateDungeonFloor({
      ...base,
      vaults: [{ ...vault0, alertRadius: 2.5 }],
    });
    expect(fracAlert.ok).toBe(false);
    expect(fracAlert.errors.some((e) => e.includes('invalid alertRadius'))).toBe(true);

    // Orphan VaultNode placed inside a normal room when no room has kind === 'vault'
    const noVaultRoomKinds = base.rooms.map((r) =>
      r.kind === 'vault' ? { ...r, kind: 'normal' as const } : r,
    );
    const orphanVault = validateDungeonFloor({
      ...base,
      rooms: noVaultRoomKinds,
    });
    expect(orphanVault.ok).toBe(false);
    expect(orphanVault.errors.some((e) => e.includes('not placed inside any vault room'))).toBe(true);
  });

  it('catches overlapping rooms, non-integer coordinates, and invalid tile kinds blocking BFS', () => {
    // 1. Overlapping distinct room rectangles
    const overlapFloor = makeSyntheticFloor(
      [
        '##########',
        '#........#',
        '#......>.#',
        '#........#',
        '##########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 5, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 4, y: 1, width: 5, height: 3, center: { x: 7, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const overlapRes = validateDungeonFloor(overlapFloor);
    expect(overlapRes.ok).toBe(false);
    expect(overlapRes.errors.some((e) => e.includes('overlaps room'))).toBe(true);

    // 2. Non-integer / negative coordinates
    const base = generateDungeonFloor(createTestRng(8080), {
      floorIndex: 1,
      includeVault: true,
    });
    const vault0 = base.vaults![0]!;
    const badCoords = validateDungeonFloor({
      ...base,
      playerPos: { x: -1, y: 1 },
      stairsPos: { x: 1.5, y: 2 },
      vaults: [{ ...vault0, pos: { x: vault0.pos.x + 0.5, y: vault0.pos.y } }],
    });
    expect(badCoords.ok).toBe(false);
    expect(badCoords.errors.some((e) => e.includes('playerPos') && e.includes('out of bounds'))).toBe(true);
    expect(badCoords.errors.some((e) => e.includes('stairsPos') && e.includes('out of bounds'))).toBe(true);
    expect(badCoords.errors.some((e) => e.includes('no corresponding VaultNode'))).toBe(true);

    // 3. Invalid tile kind is not walkable and breaks BFS reachability
    const narrowBridge = makeSyntheticFloor(
      [
        '###########',
        '#...#.....#',
        '#...,...>.#',
        '#...#.....#',
        '###########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const corruptTiles = narrowBridge.tiles.slice();
    corruptTiles[2 * narrowBridge.width + 4] = 'lava' as TileKind;
    const corruptRes = validateDungeonFloor({ ...narrowBridge, tiles: corruptTiles });
    expect(corruptRes.ok).toBe(false);
    expect(corruptRes.metrics.stairsDistance).toBe(-1);
    expect(corruptRes.errors.some((e) => e.includes('invalid tile kind'))).toBe(true);
    expect(corruptRes.errors.some((e) => e.includes('stairsPos') && e.includes('unreachable'))).toBe(true);
  });

  it('distinguishes acyclic tree floors and room pillars from genuine tactical detour loops', () => {
    // 1. Two rooms connected by a single corridor (pure tree) -> hasDetourLoop === false
    const treeFloor = makeSyntheticFloor(
      [
        '###########',
        '#...#.....#',
        '#...,...>.#',
        '#...#.....#',
        '###########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const treeRes = validateDungeonFloor(treeFloor);
    expect(treeRes.ok).toBe(true);
    expect(treeRes.metrics.hasDetourLoop).toBe(false);

    // 2. Single room with an interior pillar (1x1 or 2x2) -> hasDetourLoop === false
    const pillarFloor = makeSyntheticFloor(
      [
        '#########',
        '#.......#',
        '#...#...#',
        '#.....>.#',
        '#########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 7, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        ],
      },
    );
    const pillarRes = validateDungeonFloor(pillarFloor);
    expect(pillarRes.ok).toBe(true);
    expect(pillarRes.metrics.hasDetourLoop).toBe(false);

    const widePillarFloor = makeSyntheticFloor(
      [
        '##########',
        '#........#',
        '#...##...#',
        '#...##...#',
        '#......>.#',
        '##########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 8, height: 4, center: { x: 2, y: 2 }, kind: 'spawn' },
        ],
      },
    );
    const widePillarRes = validateDungeonFloor(widePillarFloor);
    expect(widePillarRes.ok).toBe(true);
    expect(widePillarRes.metrics.hasDetourLoop).toBe(false);

    // 3. Two rooms connected by two distinct corridors (top & bottom loop) -> hasDetourLoop === true
    const loopFloor = makeSyntheticFloor(
      [
        '###########',
        '#...,.....#',
        '#...#...>.#',
        '#...,.....#',
        '###########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 5, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const loopRes = validateDungeonFloor(loopFloor);
    expect(loopRes.ok).toBe(true);
    expect(loopRes.metrics.hasDetourLoop).toBe(true);

    // 4. Single corridor ring enclosing an interior wall block -> hasDetourLoop === true
    const corridorRingFloor = makeSyntheticFloor(
      [
        '#############',
        '#...#,,,#...#',
        '#...,,#,,.>.#',
        '#...#,,,#...#',
        '#############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 9, y: 1, width: 3, height: 3, center: { x: 10, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const ringRes = validateDungeonFloor(corridorRingFloor);
    expect(ringRes.ok).toBe(true);
    expect(ringRes.metrics.hasDetourLoop).toBe(true);

    // 5. Adversarial pure tree with 1-tile dead-end alcove next to diagonal wall -> false
    const deadEndAlcoveFloor = makeSyntheticFloor(
      [
        '##########',
        '#....,.>.#',
        '#....#...#',
        '#....,####',
        '##########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 4, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 6, y: 1, width: 3, height: 2, center: { x: 7, y: 1 }, kind: 'stairs' },
        ],
      },
    );
    const alcoveRes = validateDungeonFloor(deadEndAlcoveFloor);
    expect(alcoveRes.ok).toBe(true);
    expect(alcoveRes.metrics.hasDetourLoop).toBe(false);

    // 6. Adversarial pure tree with room-edge wall diagonally touching outer wall -> false
    const edgePillarTree = makeSyntheticFloor(
      [
        '###########',
        '#......,.>#',
        '#.....#,..#',
        '#......#..#',
        '###########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 6, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 8, y: 1, width: 2, height: 3, center: { x: 9, y: 1 }, kind: 'stairs' },
        ],
      },
    );
    const edgePillarRes = validateDungeonFloor(edgePillarTree);
    expect(edgePillarRes.ok).toBe(true);
    expect(edgePillarRes.metrics.hasDetourLoop).toBe(false);

    // 7. Player component is a pure tree while an unreachable island has a corridor ring -> false
    const disconnectedLoopFloor = makeSyntheticFloor(
      [
        '###############',
        '#...#...##,,,##',
        '#...,>.###,#,##',
        '#...#...##,,,##',
        '###############',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 5, y: 1, width: 3, height: 3, center: { x: 6, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const disconnectedRes = validateDungeonFloor(disconnectedLoopFloor);
    expect(disconnectedRes.metrics.hasDetourLoop).toBe(false);

    // 8. Two touching rooms with partial wall divider (2 doorways) -> true; open shared edge -> false
    const dividedRoomsFloor = makeSyntheticFloor(
      [
        '#########',
        '#.......#',
        '#..#..>.#',
        '#.......#',
        '#########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 4, y: 1, width: 4, height: 3, center: { x: 6, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const dividedRes = validateDungeonFloor(dividedRoomsFloor);
    expect(dividedRes.ok).toBe(true);
    expect(dividedRes.metrics.hasDetourLoop).toBe(true);

    const openTouchingRooms = makeSyntheticFloor(
      [
        '#########',
        '#.......#',
        '#.....>.#',
        '#.......#',
        '#########',
      ],
      { x: 2, y: 2 },
      {
        rooms: [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 4, y: 1, width: 4, height: 3, center: { x: 6, y: 2 }, kind: 'stairs' },
        ],
      },
    );
    const openTouchingRes = validateDungeonFloor(openTouchingRooms);
    expect(openTouchingRes.ok).toBe(true);
    expect(openTouchingRes.metrics.hasDetourLoop).toBe(false);
  });

  it('handles validateDungeonBatch edge cases (empty seed list and failure cap at 10)', () => {
    const emptyReport = validateDungeonBatch([], () =>
      generateDungeonFloor(createTestRng(1)),
    );
    expect(emptyReport.totalSeeds).toBe(0);
    expect(emptyReport.passedSeeds).toBe(0);
    expect(emptyReport.failedSeeds).toBe(0);
    expect(emptyReport.firstFailures).toEqual([]);
    expect(emptyReport.roomCount).toEqual({ min: 0, max: 0, avg: 0 });
    expect(emptyReport.stairsDistance).toEqual({ min: 0, max: 0, avg: 0 });
    expect(emptyReport.detourLoopRatePct).toBe(0);

    const fifteenSeeds = Array.from({ length: 15 }, (_, i) => i + 1);
    const failedReport = validateDungeonBatch(fifteenSeeds, (seed) => {
      const f = generateDungeonFloor(createTestRng(seed));
      const badTiles = f.tiles.slice();
      badTiles[0] = 'floor';
      return { ...f, tiles: badTiles };
    });
    expect(failedReport.totalSeeds).toBe(15);
    expect(failedReport.passedSeeds).toBe(0);
    expect(failedReport.failedSeeds).toBe(15);
    expect(failedReport.firstFailures.length).toBe(10);
    expect(failedReport.firstFailures[0]?.seed).toBe(1);
    expect(failedReport.firstFailures[9]?.seed).toBe(10);
  });
});

describe('vault gameplay interactions & ASCII rendering', () => {
  it('triggers outcome="vault" when stepping onto unopened vault and becomes "moved" once opened (immutable & idempotent)', () => {
    const base = makeSyntheticFloor(
      [
        '#######',
        '#....>#',
        '#######',
      ],
      { x: 1, y: 1 },
      {
        vaults: [{ id: 'vault_f1_0', pos: { x: 2, y: 1 }, opened: false, alertRadius: 9 }],
      },
    );
    const frozen = deepFreeze(base);

    const enterRes = movePlayer(frozen, 'right');
    expect(enterRes.moved).toBe(true);
    expect(enterRes.outcome).toBe('vault');
    expect(enterRes.vaultId).toBe('vault_f1_0');
    expect(enterRes.floor.playerPos).toEqual({ x: 2, y: 1 });
    expect(frozen.playerPos).toEqual({ x: 1, y: 1 });

    // markVaultOpened is pure & immutable
    const enteredFrozen = deepFreeze(enterRes.floor);
    const opened = markVaultOpened(enteredFrozen, 'vault_f1_0');
    expect(opened).not.toBe(enteredFrozen);
    expect(opened.vaults?.[0]?.opened).toBe(true);
    expect(enteredFrozen.vaults?.[0]?.opened).toBe(false);

    // Idempotent on already-opened vault and unknown ID / absent vaults
    const openedFrozen = deepFreeze(opened);
    expect(markVaultOpened(openedFrozen, 'vault_f1_0')).toBe(openedFrozen);
    expect(markVaultOpened(openedFrozen, 'vault_missing')).toBe(openedFrozen);

    const noVaultFloor = deepFreeze(
      makeSyntheticFloor(['#####', '#..>#', '#####'], { x: 1, y: 1 }),
    );
    expect(markVaultOpened(noVaultFloor, 'vault_f1_0')).toBe(noVaultFloor);

    // Stepping away and back onto an opened vault produces normal 'moved'
    const back = movePlayer(openedFrozen, 'left');
    expect(back.moved).toBe(true);
    expect(back.outcome).toBe('moved');

    const reenter = movePlayer(deepFreeze(back.floor), 'right');
    expect(reenter.moved).toBe(true);
    expect(reenter.outcome).toBe('moved');
    expect(reenter.vaultId).toBeUndefined();
  });

  it('alertEncountersNear wakes idle beasts within Manhattan radius, ignores far/resolved/chasing, and never mutates frozen input', () => {
    const origin: Point = { x: 2, y: 2 };
    const base = makeSyntheticFloor(
      [
        '############',
        '#..........#',
        '#....#.....#',
        '#..........#',
        '#.........>#',
        '############',
      ],
      { x: 1, y: 2 },
      {
        visionRadius: 3,
        encounters: [
          // Manhattan dist 0 -> alerts
          makeEncounter({ id: 'enc_at_origin', pos: { x: 2, y: 2 }, aiState: 'idle' }),
          // Manhattan dist 4 === radius (even behind wall at (5,2)!) -> alerts
          makeEncounter({ id: 'enc_boundary', pos: { x: 6, y: 2 }, aiState: 'idle' }),
          // Manhattan dist 5 > radius -> stays idle
          makeEncounter({ id: 'enc_too_far', pos: { x: 7, y: 2 }, aiState: 'idle' }),
          // Dist 2 but already chasing -> untouched, not reported in alertedIds
          makeEncounter({ id: 'enc_already_chasing', pos: { x: 4, y: 2 }, aiState: 'chasing' }),
          // Dist 1 but resolved -> untouched, not reported in alertedIds
          makeEncounter({ id: 'enc_resolved', pos: { x: 3, y: 2 }, aiState: 'idle', resolved: true }),
        ],
      },
    );
    const frozen = deepFreeze(base);

    const res = alertEncountersNear(frozen, origin, 4);
    expect(res.alertedIds).toEqual(['enc_at_origin', 'enc_boundary']);
    expect(res.floor).not.toBe(frozen);

    const byId = (f: DungeonFloor, id: string) => f.encounters.find((e) => e.id === id)!;
    expect(byId(res.floor, 'enc_at_origin').aiState).toBe('chasing');
    expect(byId(res.floor, 'enc_boundary').aiState).toBe('chasing');
    expect(byId(res.floor, 'enc_too_far').aiState).toBe('idle');
    expect(byId(res.floor, 'enc_already_chasing').aiState).toBe('chasing');
    expect(byId(res.floor, 'enc_resolved').aiState).toBe('idle');

    // Original frozen floor untouched
    expect(byId(frozen, 'enc_at_origin').aiState).toBe('idle');
    expect(byId(frozen, 'enc_boundary').aiState).toBe('idle');

    // Calling again is a no-op returning the same floor reference
    const second = alertEncountersNear(deepFreeze(res.floor), origin, 4);
    expect(second.alertedIds).toEqual([]);
    expect(second.floor).toBe(res.floor);

    // Negative / NaN radius or non-finite origin is a safe no-op
    expect(alertEncountersNear(frozen, origin, -1)).toEqual({ floor: frozen, alertedIds: [] });
    expect(alertEncountersNear(frozen, origin, Number.NaN)).toEqual({ floor: frozen, alertedIds: [] });
    expect(
      alertEncountersNear(frozen, { x: Number.POSITIVE_INFINITY, y: 0 }, Number.POSITIVE_INFINITY),
    ).toEqual({ floor: frozen, alertedIds: [] });

    // Boundary radii: radius = 0 wakes only origin tile; radius = Infinity wakes all unresolved idle beasts
    const radiusZero = alertEncountersNear(frozen, origin, 0);
    expect(radiusZero.alertedIds).toEqual(['enc_at_origin']);
    const radiusInf = alertEncountersNear(frozen, origin, Number.POSITIVE_INFINITY);
    expect(radiusInf.alertedIds).toEqual(['enc_at_origin', 'enc_boundary', 'enc_too_far']);

    // Alerted beast behind wall immediately chases along BFS path on advanceEncounters
    // (enc_at_origin is adjacent to playerPos, so resolve it first to observe enc_boundary's move).
    const advAdjacent = advanceEncounters(deepFreeze(res.floor));
    expect(advAdjacent.triggeredEncounterId).toBe('enc_at_origin');

    const afterOriginResolved = markEncounterResolved(res.floor, 'enc_at_origin');
    const advBehindWall = advanceEncounters(deepFreeze(afterOriginResolved));
    expect(advBehindWall.movedEncounters.some((m) => m.encounterId === 'enc_boundary')).toBe(true);
  });

  it('renders "$" for unopened vault in visible and explored fog, and hides it in hidden fog or once opened', () => {
    const base = makeSyntheticFloor(
      [
        '############',
        '#.........>#',
        '############',
      ],
      { x: 1, y: 1 },
      {
        visionRadius: 2,
        vaults: [{ id: 'vault_f1_0', pos: { x: 5, y: 1 }, opened: false, alertRadius: 9 }],
      },
    );

    // Full mode always shows '$'
    expect(renderDungeonAscii(base, 'full')).toContain('$');

    // Fog mode when vault at (5,1) is beyond visionRadius 2 from (1,1) -> hidden in fog!
    const fogUnseen = renderDungeonAscii(base, 'fog');
    expect(fogUnseen).not.toContain('$');
    expect(fogUnseen.split('\n')[1]?.[5]).toBe(' ');

    // Move right twice to (3,1): vault at (5,1) is now visible -> '$' shown!
    let cur = base;
    cur = movePlayer(cur, 'right').floor;
    cur = movePlayer(cur, 'right').floor;
    expect(cur.playerPos).toEqual({ x: 3, y: 1 });
    expect(cur.visible[1 * cur.width + 5]).toBe(true);
    const fogVisible = renderDungeonAscii(cur, 'fog');
    expect(fogVisible.split('\n')[1]?.[5]).toBe('$');

    // Move left back to (1,1): vault at (5,1) is explored but no longer visible -> '$' remains in explored memory!
    cur = movePlayer(cur, 'left').floor;
    cur = movePlayer(cur, 'left').floor;
    expect(cur.visible[1 * cur.width + 5]).toBe(false);
    expect(cur.explored[1 * cur.width + 5]).toBe(true);
    const fogExplored = renderDungeonAscii(cur, 'fog');
    expect(fogExplored.split('\n')[1]?.[5]).toBe('$');

    // Once opened, '$' disappears in both explored fog (':') and full mode ('.')
    const opened = markVaultOpened(cur, 'vault_f1_0');
    expect(renderDungeonAscii(opened, 'fog').split('\n')[1]?.[5]).toBe(':');
    expect(renderDungeonAscii(opened, 'full').split('\n')[1]?.[5]).toBe('.');
    expect(renderDungeonAscii(opened, 'full')).not.toContain('$');
  });
});
