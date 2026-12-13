import { describe, expect, it } from 'vitest';
import {
  computeVisible,
  generateDungeonFloor,
  validateDungeonFloor,
  type AltarNode,
  type DungeonConfig,
  type DungeonFloor,
  type EliteTrialNode,
  type Point,
  type Room,
  type SecretRoomNode,
  type TileKind,
  type TrapNode,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

const ALL_SIX_FLAGS: DungeonConfig = {
  includeSanctuary: true,
  includeVault: true,
  includeAltar: true,
  includeEliteTrial: true,
  includeTraps: true,
  includeSecretRoom: true,
};

function makeGrid(rows: readonly string[]): {
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly TileKind[];
} {
  const height = rows.length;
  const width = rows[0]?.length ?? 0;
  const tiles: TileKind[] = [];
  for (let y = 0; y < height; y++) {
    const row = rows[y] ?? '';
    for (let x = 0; x < width; x++) {
      const ch = row[x];
      if (ch === '#') tiles.push('wall');
      else if (ch === '>') tiles.push('stairs_down');
      else if (ch === ',') tiles.push('corridor');
      else tiles.push('floor');
    }
  }
  return { width, height, tiles };
}

function buildFloorFromAscii(
  rows: readonly string[],
  playerPos: Point,
  stairsPos: Point,
  rooms: readonly Room[],
  overrides: Partial<DungeonFloor> = {},
): DungeonFloor {
  const { width, height, tiles } = makeGrid(rows);
  const visionRadius = overrides.visionRadius ?? 7;
  const visible =
    overrides.visible ?? computeVisible(width, height, tiles, playerPos, visionRadius);
  const explored = overrides.explored ?? visible.slice();
  return {
    width,
    height,
    floorIndex: overrides.floorIndex ?? 1,
    isBossFloor: overrides.isBossFloor ?? false,
    stairsUnlocked: overrides.stairsUnlocked ?? true,
    tiles,
    rooms,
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
    visionRadius,
    visible,
    explored,
  };
}

function cloneWithGetter<T extends object, K extends keyof T>(
  target: T,
  key: K,
  getter: () => T[K],
): T {
  const copy = { ...target };
  Object.defineProperty(copy, key, {
    enumerable: true,
    configurable: true,
    get: getter,
  });
  return copy;
}

describe('[WORLD-AUD-1.2][P1] Validator single-snapshot TOCTOU immunity for POI & secret room arrays', () => {
  describe('1. floor.secretRooms single-snapshot TOCTOU', () => {
    const disconnectedPocketRows = [
      '##########',
      '#...#..###',
      '#...#..###',
      '#...#..###',
      '##,#######',
      '#...######',
      '#...######',
      '#..>######',
      '##########',
    ] as const;

    const twoRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
    ];

    const pocketTiles: readonly Point[] = [
      { x: 5, y: 1 },
      { x: 6, y: 1 },
      { x: 5, y: 2 },
      { x: 6, y: 2 },
      { x: 5, y: 3 },
      { x: 6, y: 3 },
    ];

    it('rejects a disconnected walkable pocket even when floor.secretRooms getter returns fake unrevealed chamberTiles on Step 5 reads and [] on Step 6 reads (getter invoked once)', () => {
      const base = buildFloorFromAscii(
        disconnectedPocketRows,
        { x: 2, y: 2 },
        { x: 3, y: 7 },
        twoRooms,
      );

      // Baseline without secretRooms fails with unreachable walkable pocket.
      const baselineRes = validateDungeonFloor(base);
      expect(baselineRes.ok).toBe(false);
      expect(
        baselineRes.errors.some((e) => e.includes('Unreachable walkable pocket')),
      ).toBe(true);

      // Fake unrevealed secret room referencing the disconnected pocket, with invalid metadata
      // (bad crackedWallPos/pos/empty id) that Step 6 MUST catch if Step 5 used it.
      const fakeSecretRoom: SecretRoomNode = {
        id: '',
        crackedWallPos: { x: 0, y: 0 },
        pos: { x: 0, y: 0 },
        chamberTiles: pocketTiles,
        kind: 'relic_cache',
        revealed: false,
        claimed: false,
      };

      // Case A: getter returns [fakeSecretRoom] for Step 5 reads (1..3) and [] for Step 6 reads (4+).
      let getterCallsA = 0;
      const toctouFloorA = cloneWithGetter(base, 'secretRooms', () => {
        getterCallsA++;
        return getterCallsA <= 3 ? [fakeSecretRoom] : [];
      });
      const resA = validateDungeonFloor(toctouFloorA);
      expect(resA.ok).toBe(false);
      expect(getterCallsA).toBe(1);
      expect(resA.errors.length).toBeGreaterThan(0);

      // Case B: getter returns [fakeSecretRoom] on read #1 and [] on read #2+.
      let getterCallsB = 0;
      const toctouFloorB = cloneWithGetter(base, 'secretRooms', () => {
        getterCallsB++;
        return getterCallsB === 1 ? [fakeSecretRoom] : [];
      });
      const resB = validateDungeonFloor(toctouFloorB);
      expect(resB.ok).toBe(false);
      expect(getterCallsB).toBe(1);
      expect(resB.errors.length).toBeGreaterThan(0);
    });

    it('snapshots nested SecretRoomNode fields (chamberTiles, revealed, crackedWallPos, pos) once so a mutating chamberTiles getter cannot exempt an extra disconnected pocket', () => {
      const extraPocketRows = [
        '##########',
        '#...#..###',
        '#...#..###',
        '#...#..###',
        '##,#######',
        '#...######',
        '#...####.#',
        '#..>######',
        '##########',
      ] as const;

      const base = buildFloorFromAscii(
        extraPocketRows,
        { x: 2, y: 2 },
        { x: 3, y: 7 },
        twoRooms,
      );

      let chamberTilesCalls = 0;
      let revealedCalls = 0;
      let cwPosCalls = 0;
      let posCalls = 0;
      let ctXCalls = 0;
      const extraPocketTile: Point = { x: 8, y: 6 };
      const trackedFirstTile: Point = { x: 5, y: 1 };
      Object.defineProperty(trackedFirstTile, 'x', {
        enumerable: true,
        configurable: true,
        get: () => {
          ctXCalls++;
          return 5;
        },
      });
      const validChamber: readonly Point[] = [
        trackedFirstTile,
        ...pocketTiles.slice(1),
      ];

      const sneakySecretRoom: SecretRoomNode = {
        id: 'secret_1',
        crackedWallPos: { x: 4, y: 2 },
        pos: { x: 6, y: 2 },
        chamberTiles: validChamber,
        kind: 'relic_cache',
        revealed: false,
        claimed: false,
      };
      Object.defineProperty(sneakySecretRoom, 'revealed', {
        enumerable: true,
        configurable: true,
        get: () => {
          revealedCalls++;
          return false;
        },
      });
      Object.defineProperty(sneakySecretRoom, 'crackedWallPos', {
        enumerable: true,
        configurable: true,
        get: () => {
          cwPosCalls++;
          return { x: 4, y: 2 };
        },
      });
      Object.defineProperty(sneakySecretRoom, 'pos', {
        enumerable: true,
        configurable: true,
        get: () => {
          posCalls++;
          return { x: 6, y: 2 };
        },
      });
      Object.defineProperty(sneakySecretRoom, 'chamberTiles', {
        enumerable: true,
        configurable: true,
        get: () => {
          chamberTilesCalls++;
          // Return the extra disconnected pocket on Step 5 reads (1..2), then drop it in Step 6!
          return chamberTilesCalls <= 2
            ? [...validChamber, extraPocketTile]
            : validChamber;
        },
      });

      const floorWithSneakySecret: DungeonFloor = {
        ...base,
        secretRooms: [sneakySecretRoom],
      };

      const res = validateDungeonFloor(floorWithSneakySecret);
      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) => e.includes('disconnected from crackedWallPos')),
        `Expected disconnected secret chamber tile error, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(chamberTilesCalls).toBe(1);
      expect(revealedCalls).toBe(1);
      expect(cwPosCalls).toBe(1);
      expect(posCalls).toBe(1);
      expect(ctXCalls).toBe(1);
    });
  });

  describe('2. floor.altars single-snapshot TOCTOU', () => {
    // Room 0 (spawn): (1..3,1..3), center (2,2), player (2,2)
    // Room 1 (stairs): (11..13,1..3), center (12,2), stairs (12,2)
    // Room 2 (altar): (5..9,5..7), center (7,6); walls at (8,5),(8,7) create a 1-tile
    // choke at (8,6) leading to alcove (9,5..7) so an active trap at (8,6) blocks ONLY
    // the altar at (9,6) without blocking Room 2's center (7,6) or stairs (12,2).
    const altarTrapChokeRows = [
      '###############',
      '#...#######...#',
      '#...,,,,,,,.>.#',
      '#...###,###...#',
      '#######,#######',
      '#####...#.#####',
      '#####.....#####',
      '#####...#.#####',
      '###############',
    ] as const;

    const altarFloorRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
      { id: 2, x: 5, y: 5, width: 5, height: 3, center: { x: 7, y: 6 }, kind: 'altar' },
    ];

    it('reads floor.altars getter exactly once and prevents array-disappearing bypass', () => {
      const noAltarRoomFloor = buildFloorFromAscii(
        [
          '###############',
          '#...#######...#',
          '#...,,,,,,,.>.#',
          '#...#######...#',
          '###############',
        ],
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
        ],
      );

      const badAltar: AltarNode = {
        id: 'altar_orphan',
        kind: 'vitality_pact',
        pos: { x: 7, y: 2 },
        used: false,
        hpCostPct: 99,
      };

      let altarsGetterCalls = 0;
      const toctouFloor = cloneWithGetter(noAltarRoomFloor, 'altars', () => {
        altarsGetterCalls++;
        // Passes defined & Array.isArray checks, then vanishes on loop reads!
        return altarsGetterCalls <= 2 ? [badAltar] : [];
      });

      const res = validateDungeonFloor(toctouFloor);
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => e.includes('hpCostPct'))).toBe(true);
      expect(altarsGetterCalls).toBe(1);
    });

    it('reads altar.used getter once so mutating false -> true cannot bypass trap-free bypass check', () => {
      const trapAtChoke: TrapNode = {
        id: 'trap_choke',
        pos: { x: 8, y: 6 },
        kind: 'spike_plate',
        triggered: false,
        disarmed: false,
        visible: true,
      };

      // Sanity check: a plain used=true altar passes cleanly on this geometry.
      const usedAltarFloor = buildFloorFromAscii(
        altarTrapChokeRows,
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        altarFloorRooms,
        {
          traps: [trapAtChoke],
          altars: [
            {
              id: 'altar_1',
              kind: 'vitality_pact',
              pos: { x: 9, y: 6 },
              used: true,
              hpCostPct: 20,
            },
          ],
        },
      );
      const sanityRes = validateDungeonFloor(usedAltarFloor);
      expect(sanityRes.ok, sanityRes.errors.join(' | ')).toBe(true);

      // Stateful altar.used getter: returns false on initial reads (1..3) and flips to true on read 4+ (trap-free bypass)!
      let usedCalls = 0;
      const sneakyAltar = cloneWithGetter<AltarNode, 'used'>(
        {
          id: 'altar_1',
          kind: 'vitality_pact',
          pos: { x: 9, y: 6 },
          used: false,
          hpCostPct: 20,
        },
        'used',
        () => {
          usedCalls++;
          return usedCalls <= 3 ? false : true;
        },
      );

      const toctouFloor: DungeonFloor = {
        ...usedAltarFloor,
        altars: [sneakyAltar],
      };

      const res = validateDungeonFloor(toctouFloor);
      expect(res.ok).toBe(false);
      expect(
        res.errors.some(
          (e) =>
            e.includes('Trap-free bypass violation') && e.includes('unused altar "altar_1"'),
        ),
        `Expected unused altar trap-free bypass violation, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(usedCalls).toBe(1);
    });

    it('reads altar.pos getter (and pos.x/y) once so mutating corridor -> altarRoom cannot bypass altar-room membership check', () => {
      const openAltarRows = [
        '###############',
        '#...#######...#',
        '#...,,,,,,,.>.#',
        '#...###,###...#',
        '#######,#######',
        '#####.....#####',
        '#####.....#####',
        '#####.....#####',
        '###############',
      ] as const;

      const base = buildFloorFromAscii(
        openAltarRows,
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        altarFloorRooms,
      );

      let posCalls = 0;
      let posXCalls = 0;
      const corridorPoint: Point = { x: 7, y: 2 };
      Object.defineProperty(corridorPoint, 'x', {
        enumerable: true,
        configurable: true,
        get: () => {
          posXCalls++;
          return 7;
        },
      });
      const sneakyAltar = cloneWithGetter<AltarNode, 'pos'>(
        {
          id: 'altar_1',
          kind: 'charge_pact',
          pos: corridorPoint,
          used: false,
          hpCostPct: 20,
        },
        'pos',
        () => {
          posCalls++;
          // Read #1 returns outside-room corridor (7,2); later reads spoof inside altar room (7,6)!
          return posCalls === 1 ? corridorPoint : { x: 7, y: 6 };
        },
      );

      const res = validateDungeonFloor({
        ...base,
        altars: [sneakyAltar],
      });
      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) => e.includes('is not placed inside any altar room')),
        `Expected altar-room membership violation, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(
        res.errors.some((e) =>
          e.includes('Altar room #2 has no corresponding AltarNode inside its bounds'),
        ),
        `Expected missing AltarNode in altar room violation, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(posCalls).toBe(1);
      expect(posXCalls).toBe(1);
    });
  });

  describe('3. floor.eliteTrials single-snapshot TOCTOU', () => {
    const eliteTrapChokeRows = [
      '###############',
      '#...#######...#',
      '#...,,,,,,,.>.#',
      '#...###,###...#',
      '#######,#######',
      '#####...#.#####',
      '#####.....#####',
      '#####...#.#####',
      '###############',
    ] as const;

    const eliteFloorRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
      { id: 2, x: 5, y: 5, width: 5, height: 3, center: { x: 7, y: 6 }, kind: 'elite' },
    ];

    it('reads floor.eliteTrials getter exactly once and prevents array-disappearing bypass', () => {
      const noEliteRoomFloor = buildFloorFromAscii(
        [
          '###############',
          '#...#######...#',
          '#...,,,,,,,.>.#',
          '#...#######...#',
          '###############',
        ],
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        [
          { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
          { id: 1, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
        ],
      );

      const badTrial: EliteTrialNode = {
        id: 'trial_orphan',
        kind: 'iron_gauntlet',
        rewardKind: 'rare_relic',
        pos: { x: 7, y: 2 },
        resolved: false,
      };

      let trialsGetterCalls = 0;
      const toctouFloor = cloneWithGetter(noEliteRoomFloor, 'eliteTrials', () => {
        trialsGetterCalls++;
        return trialsGetterCalls <= 2 ? [badTrial] : [];
      });

      const res = validateDungeonFloor(toctouFloor);
      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) => e.includes('is not placed inside any elite room')),
      ).toBe(true);
      expect(trialsGetterCalls).toBe(1);
    });

    it('reads trial.resolved getter once so mutating false -> true cannot bypass trap-free bypass check', () => {
      const trapAtChoke: TrapNode = {
        id: 'trap_choke',
        pos: { x: 8, y: 6 },
        kind: 'ember_vent',
        triggered: false,
        disarmed: false,
        visible: true,
      };

      // Sanity check: resolved=true trial passes cleanly on this geometry.
      const resolvedTrialFloor = buildFloorFromAscii(
        eliteTrapChokeRows,
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        eliteFloorRooms,
        {
          traps: [trapAtChoke],
          eliteTrials: [
            {
              id: 'trial_1',
              kind: 'iron_gauntlet',
              rewardKind: 'rare_relic',
              pos: { x: 9, y: 6 },
              resolved: true,
            },
          ],
        },
      );
      const sanityRes = validateDungeonFloor(resolvedTrialFloor);
      expect(sanityRes.ok, sanityRes.errors.join(' | ')).toBe(true);

      let resolvedCalls = 0;
      const sneakyTrial = cloneWithGetter<EliteTrialNode, 'resolved'>(
        {
          id: 'trial_1',
          kind: 'iron_gauntlet',
          rewardKind: 'rare_relic',
          pos: { x: 9, y: 6 },
          resolved: false,
        },
        'resolved',
        () => {
          resolvedCalls++;
          return resolvedCalls <= 3 ? false : true;
        },
      );

      const res = validateDungeonFloor({
        ...resolvedTrialFloor,
        eliteTrials: [sneakyTrial],
      });
      expect(res.ok).toBe(false);
      expect(
        res.errors.some(
          (e) =>
            e.includes('Trap-free bypass violation') &&
            e.includes('unresolved elite trial "trial_1"'),
        ),
        `Expected unresolved elite trial trap-free bypass violation, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(resolvedCalls).toBe(1);
    });

    it('reads trial.pos getter (and pos.x/y) once so mutating corridor -> eliteRoom cannot bypass elite-room membership check', () => {
      const openEliteRows = [
        '###############',
        '#...#######...#',
        '#...,,,,,,,.>.#',
        '#...###,###...#',
        '#######,#######',
        '#####.....#####',
        '#####.....#####',
        '#####.....#####',
        '###############',
      ] as const;

      const base = buildFloorFromAscii(
        openEliteRows,
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        eliteFloorRooms,
      );

      let posCalls = 0;
      let posXCalls = 0;
      const corridorPoint: Point = { x: 7, y: 2 };
      Object.defineProperty(corridorPoint, 'x', {
        enumerable: true,
        configurable: true,
        get: () => {
          posXCalls++;
          return 7;
        },
      });
      const sneakyTrial = cloneWithGetter<EliteTrialNode, 'pos'>(
        {
          id: 'trial_1',
          kind: 'echo_duel',
          rewardKind: 'high_bond_sigil',
          pos: corridorPoint,
          resolved: false,
        },
        'pos',
        () => {
          posCalls++;
          return posCalls === 1 ? corridorPoint : { x: 7, y: 6 };
        },
      );

      const res = validateDungeonFloor({
        ...base,
        eliteTrials: [sneakyTrial],
      });
      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) => e.includes('is not placed inside any elite room')),
        `Expected elite-room membership violation, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(
        res.errors.some((e) =>
          e.includes('Elite room #2 has no corresponding EliteTrialNode inside its bounds'),
        ),
        `Expected missing EliteTrialNode in elite room violation, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(posCalls).toBe(1);
      expect(posXCalls).toBe(1);
    });
  });

  describe('4. floor.traps single-snapshot TOCTOU', () => {
    const chokeRows = [
      '###############',
      '#...#######...#',
      '#...,,,,,,,.>.#',
      '#...#######...#',
      '###############',
    ] as const;

    const chokeRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 11, y: 1, width: 3, height: 3, center: { x: 12, y: 2 }, kind: 'stairs' },
    ];

    it('reads floor.traps getter once so returning [chokeTrap] then [] cannot bypass trap-free check', () => {
      const base = buildFloorFromAscii(
        chokeRows,
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        chokeRooms,
      );

      const chokeTrap: TrapNode = {
        id: 'trap_choke',
        pos: { x: 7, y: 2 },
        kind: 'spike_plate',
        triggered: false,
        disarmed: false,
        visible: false,
      };

      let trapsGetterCalls = 0;
      const toctouFloor = cloneWithGetter(base, 'traps', () => {
        trapsGetterCalls++;
        return trapsGetterCalls <= 2 ? [chokeTrap] : [];
      });

      const res = validateDungeonFloor(toctouFloor);
      expect(res.ok).toBe(false);
      expect(
        res.errors.some(
          (e) => e.includes('Trap-free bypass violation') && e.includes('stairsPos'),
        ),
        `Expected stairs trap-free bypass violation, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(trapsGetterCalls).toBe(1);
    });

    it('reads trap.triggered and trap.disarmed getters once so flipping false -> true cannot bypass trap-free check', () => {
      const base = buildFloorFromAscii(
        chokeRows,
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        chokeRooms,
      );

      // Variant A: trap.triggered flips false -> true after schema/occupancy checks
      let triggeredCalls = 0;
      const triggeredFlipTrap = cloneWithGetter<TrapNode, 'triggered'>(
        {
          id: 'trap_trig_flip',
          pos: { x: 7, y: 2 },
          kind: 'corrode_snare',
          triggered: false,
          disarmed: false,
          visible: false,
        },
        'triggered',
        () => {
          triggeredCalls++;
          return triggeredCalls <= 4 ? false : true;
        },
      );
      const resTrig = validateDungeonFloor({
        ...base,
        traps: [triggeredFlipTrap],
      });
      expect(resTrig.ok).toBe(false);
      expect(
        resTrig.errors.some(
          (e) => e.includes('Trap-free bypass violation') && e.includes('stairsPos'),
        ),
        `Expected stairs trap-free bypass violation for triggered getter, got: ${resTrig.errors.join(' | ')}`,
      ).toBe(true);
      expect(triggeredCalls).toBe(1);

      // Variant B: trap.disarmed flips false -> true after schema/occupancy checks
      let disarmedCalls = 0;
      const disarmedFlipTrap = cloneWithGetter<TrapNode, 'disarmed'>(
        {
          id: 'trap_disarm_flip',
          pos: { x: 7, y: 2 },
          kind: 'ember_vent',
          triggered: false,
          disarmed: false,
          visible: false,
        },
        'disarmed',
        () => {
          disarmedCalls++;
          return disarmedCalls <= 4 ? false : true;
        },
      );
      const resDisarm = validateDungeonFloor({
        ...base,
        traps: [disarmedFlipTrap],
      });
      expect(resDisarm.ok).toBe(false);
      expect(
        resDisarm.errors.some(
          (e) => e.includes('Trap-free bypass violation') && e.includes('stairsPos'),
        ),
        `Expected stairs trap-free bypass violation for disarmed getter, got: ${resDisarm.errors.join(' | ')}`,
      ).toBe(true);
      expect(disarmedCalls).toBe(1);
    });

    it('reads trap.pos and pos.x/y once so mutating spawn-room coords -> corridor coords cannot bypass spawn-room trap prohibition', () => {
      // Two-corridor loop so a trap at (7,2) would be valid, while a trap at (1,2) is inside spawn room.
      const loopRows = [
        '###############',
        '#...#######...#',
        '#...,,,,,,,.>.#',
        '#...#######...#',
        '##,#########,##',
        '##,,,,,,,,,,,##',
        '###############',
      ] as const;

      const base = buildFloorFromAscii(
        loopRows,
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        chokeRooms,
      );

      let posCalls = 0;
      let xCalls = 0;
      const mutatingPoint: Point = { x: 1, y: 2 };
      Object.defineProperty(mutatingPoint, 'x', {
        enumerable: true,
        configurable: true,
        get: () => {
          xCalls++;
          // First 2 reads (bounds + idx) place trap at (1,2) in spawn room;
          // later reads spoof corridor x=7 to evade spawn-room check!
          return xCalls <= 2 ? 1 : 7;
        },
      });
      const sneakyPosTrap = cloneWithGetter<TrapNode, 'pos'>(
        {
          id: 'trap_pos_flip',
          pos: mutatingPoint,
          kind: 'spike_plate',
          triggered: false,
          disarmed: false,
          visible: true,
        },
        'pos',
        () => {
          posCalls++;
          return mutatingPoint;
        },
      );

      const res = validateDungeonFloor({
        ...base,
        traps: [sneakyPosTrap],
      });
      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) => e.includes('cannot be placed inside the spawn room')),
        `Expected spawn-room trap rejection, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(posCalls).toBe(1);
      expect(xCalls).toBe(1);
    });
  });

  describe('5. Normal F1-F5 generated floors pass identically and invoke POI getters at most once', () => {
    it('validates generated F1-F5 profiled & legacy floors cleanly and reads each POI array getter once', () => {
      let verifiedRealGetterFloor = false;

      for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
        for (let sample = 0; sample < 6; sample++) {
          const seed = floorIndex * 10007 + sample * 7919 + 42;
          const floor = generateDungeonFloor(createRngCursor(createRngState(seed)), {
            width: 44,
            height: 28,
            floorIndex,
            useFloorProfile: sample % 2 === 0,
            ...ALL_SIX_FLAGS,
          });

          const res = validateDungeonFloor(floor, {
            requireBossHall: sample % 2 === 0,
            requireTrapSafeVaultGuard: true,
          });
          expect(
            res.ok,
            `F${floorIndex} seed=${seed}: ${res.errors.join(' | ')}`,
          ).toBe(true);

          if (
            !verifiedRealGetterFloor &&
            (floor.secretRooms?.length ?? 0) > 0 &&
            (floor.altars?.length ?? 0) > 0 &&
            (floor.eliteTrials?.length ?? 0) > 0 &&
            (floor.traps?.length ?? 0) > 0
          ) {
            let secretCalls = 0;
            let altarCalls = 0;
            let trialCalls = 0;
            let trapCalls = 0;
            const nestedReadCounts = new Map<string, number>();

            const wrapSingleReadProxy = <T extends object>(
              value: T,
              path: string,
            ): T =>
              new Proxy(value, {
                get(target, prop, receiver) {
                  if (typeof prop === 'string') {
                    const key = `${path}.${prop}`;
                    nestedReadCounts.set(key, (nestedReadCounts.get(key) ?? 0) + 1);
                  }
                  const result: unknown = Reflect.get(target, prop, receiver);
                  if (
                    typeof prop === 'string' &&
                    result !== null &&
                    typeof result === 'object'
                  ) {
                    return wrapSingleReadProxy(result, `${path}.${prop}`);
                  }
                  return result;
                },
              });

            const secretProxy =
              floor.secretRooms !== undefined
                ? wrapSingleReadProxy(floor.secretRooms, 'secretRooms')
                : undefined;
            const altarProxy =
              floor.altars !== undefined
                ? wrapSingleReadProxy(floor.altars, 'altars')
                : undefined;
            const trialProxy =
              floor.eliteTrials !== undefined
                ? wrapSingleReadProxy(floor.eliteTrials, 'eliteTrials')
                : undefined;
            const trapProxy =
              floor.traps !== undefined
                ? wrapSingleReadProxy(floor.traps, 'traps')
                : undefined;

            const instrumented: DungeonFloor = { ...floor };
            Object.defineProperty(instrumented, 'secretRooms', {
              enumerable: true,
              configurable: true,
              get: () => {
                secretCalls++;
                return secretProxy;
              },
            });
            Object.defineProperty(instrumented, 'altars', {
              enumerable: true,
              configurable: true,
              get: () => {
                altarCalls++;
                return altarProxy;
              },
            });
            Object.defineProperty(instrumented, 'eliteTrials', {
              enumerable: true,
              configurable: true,
              get: () => {
                trialCalls++;
                return trialProxy;
              },
            });
            Object.defineProperty(instrumented, 'traps', {
              enumerable: true,
              configurable: true,
              get: () => {
                trapCalls++;
                return trapProxy;
              },
            });

            const instrumentedRes = validateDungeonFloor(instrumented, {
              requireBossHall: sample % 2 === 0,
              requireTrapSafeVaultGuard: true,
            });
            expect(instrumentedRes.ok, instrumentedRes.errors.join(' | ')).toBe(true);
            expect(instrumentedRes.metrics).toEqual(res.metrics);
            expect(secretCalls).toBe(1);
            expect(altarCalls).toBe(1);
            expect(trialCalls).toBe(1);
            expect(trapCalls).toBe(1);

            const repeatedReads: string[] = [];
            for (const [key, count] of nestedReadCounts.entries()) {
              if (count > 1) {
                repeatedReads.push(`${key}=${count}`);
              }
            }
            expect(
              repeatedReads,
              `Expected every nested property/length/index under secretRooms/altars/eliteTrials/traps to be read at most once, found: ${repeatedReads.join(', ')}`,
            ).toEqual([]);
            verifiedRealGetterFloor = true;
          }
        }
      }

      expect(verifiedRealGetterFloor).toBe(true);
    });
  });
});
