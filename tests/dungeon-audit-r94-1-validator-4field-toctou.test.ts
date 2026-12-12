import { describe, expect, it } from 'vitest';
import {
  computeVisible,
  generateDungeonFloor,
  validateDungeonFloor,
  type DungeonConfig,
  type DungeonFloor,
  type EncounterNode,
  type Point,
  type Room,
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

function makeEncounter(
  overrides: Partial<EncounterNode> & { readonly id: string; readonly pos: Point },
): EncounterNode {
  return {
    id: overrides.id,
    speciesId: overrides.speciesId ?? 'night_hound',
    pos: overrides.pos,
    tier: overrides.tier ?? 'common',
    aiState: overrides.aiState ?? 'idle',
    aggroRadius: overrides.aggroRadius ?? 6,
    resolved: overrides.resolved ?? false,
  };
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

function makePointWithGetters(getX: () => number, getY: () => number): Point {
  const pt = {} as { x: number; y: number };
  Object.defineProperty(pt, 'x', {
    enumerable: true,
    configurable: true,
    get: getX,
  });
  Object.defineProperty(pt, 'y', {
    enumerable: true,
    configurable: true,
    get: getY,
  });
  return pt;
}

describe('[R94-1][P1] Validator 4-field single-snapshot TOCTOU immunity & null/primitive Point safety', () => {
  describe('1. Null, undefined, primitive, and array playerPos / stairsPos inputs never throw TypeError', () => {
    const simpleRows = [
      '#############',
      '#...#####...#',
      '#...,,,,,.>.#',
      '#...#####...#',
      '#############',
    ] as const;

    const simpleRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
      { id: 1, x: 9, y: 1, width: 3, height: 3, center: { x: 10, y: 2 }, kind: 'stairs' },
    ];

    const malformedInputs: ReadonlyArray<{ readonly label: string; readonly value: unknown }> = [
      { label: 'null', value: null },
      { label: 'undefined', value: undefined },
      { label: 'number 42', value: 42 },
      { label: 'string "bad"', value: 'bad' },
      { label: 'empty array []', value: [] },
    ];

    it('rejects null/undefined/primitive/array playerPos cleanly with { ok: false } and zero TypeError', () => {
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );
      expect(validateDungeonFloor(base).ok).toBe(true);

      for (const { label, value } of malformedInputs) {
        const broken: DungeonFloor = {
          ...base,
          playerPos: value as Point,
        };
        let threw: unknown = null;
        let result: ReturnType<typeof validateDungeonFloor> | undefined;
        try {
          result = validateDungeonFloor(broken);
        } catch (err) {
          threw = err;
        }
        expect(threw, `playerPos=${label} should not throw`).toBeNull();
        expect(result?.ok, `playerPos=${label} must fail validation`).toBe(false);
        expect(
          result?.errors.some((e) => e.includes('playerPos')),
          `playerPos=${label} must report a playerPos error, got: ${result?.errors.join(' | ') ?? ''}`,
        ).toBe(true);
      }
    });

    it('rejects null/undefined/primitive/array stairsPos cleanly with { ok: false } and zero TypeError', () => {
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );

      for (const { label, value } of malformedInputs) {
        const broken: DungeonFloor = {
          ...base,
          stairsPos: value as Point,
        };
        let threw: unknown = null;
        let result: ReturnType<typeof validateDungeonFloor> | undefined;
        try {
          result = validateDungeonFloor(broken);
        } catch (err) {
          threw = err;
        }
        expect(threw, `stairsPos=${label} should not throw`).toBeNull();
        expect(result?.ok, `stairsPos=${label} must fail validation`).toBe(false);
        expect(
          result?.errors.some((e) => e.includes('stairsPos')),
          `stairsPos=${label} must report a stairsPos error, got: ${result?.errors.join(' | ') ?? ''}`,
        ).toBe(true);
      }
    });

    it('handles null playerPos & null stairsPos simultaneously even when active traps trigger bypass BFS', () => {
      const trapOnCorridor: TrapNode = {
        id: 'trap_1',
        pos: { x: 6, y: 2 },
        kind: 'spike_plate',
        triggered: false,
        disarmed: false,
        visible: true,
      };
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
        { traps: [trapOnCorridor] },
      );

      const broken: DungeonFloor = {
        ...base,
        playerPos: null as unknown as Point,
        stairsPos: undefined as unknown as Point,
      };
      const res = validateDungeonFloor(broken);
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => e.includes('playerPos'))).toBe(true);
      expect(res.errors.some((e) => e.includes('stairsPos'))).toBe(true);
    });

    it('preserves exact out-of-bounds error formatting for plain-object playerPos / stairsPos', () => {
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );
      const res = validateDungeonFloor({
        ...base,
        playerPos: { x: -1, y: 1 },
        stairsPos: { x: 1.5, y: 2 },
      });
      expect(res.ok).toBe(false);
      expect(res.errors).toContain('playerPos (-1, 1) is out of bounds');
      expect(res.errors).toContain('stairsPos (1.5, 2) is out of bounds');
    });
  });

  describe('2. floor.floorIndex single-snapshot TOCTOU immunity', () => {
    it('reads floor.floorIndex once so flipping 5 -> 1 cannot bypass 5F bell_echo extended Turn-0 LOS', () => {
      const bellEchoRows = [
        '##############',
        '#...######...#',
        '#...,,,,,,.>.#',
        '#...######...#',
        '##############',
      ] as const;

      const bellEchoRooms: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 10, y: 1, width: 3, height: 3, center: { x: 11, y: 2 }, kind: 'stairs' },
      ];

      // Boss sits at (10, 2): manhattan=8 from player (2, 2), outside visionRadius=7
      // but inside 5F bell_echo extended LOS (7 + 1 = 8) with aggroRadius=8.
      const base5F = buildFloorFromAscii(
        bellEchoRows,
        { x: 2, y: 2 },
        { x: 11, y: 2 },
        bellEchoRooms,
        {
          floorIndex: 5,
          visionRadius: 7,
          isBossFloor: true,
          stairsUnlocked: false,
          encounters: [
            makeEncounter({
              id: 'boss_bell_echo',
              speciesId: 'boss_abyss_bell',
              pos: { x: 10, y: 2 },
              tier: 'boss',
              aiState: 'idle',
              aggroRadius: 8,
            }),
          ],
        },
      );

      // Baseline sanity: on 1F (no bell_echo), distance 8 > visionRadius 7 passes;
      // on 5F (bell_echo delta=+1), distance 8 <= echoLosRadius 8 fails Turn-0 aggro.
      expect(validateDungeonFloor({ ...base5F, floorIndex: 1 }).ok).toBe(true);
      const baseline5F = validateDungeonFloor(base5F);
      expect(baseline5F.ok).toBe(false);
      expect(
        baseline5F.errors.some((e) => e.includes('Turn-0 aggro violation')),
        `Expected 5F bell_echo Turn-0 aggro error, got: ${baseline5F.errors.join(' | ')}`,
      ).toBe(true);

      // Adversarial getter: returns 5 on Step 1 reads (1..2), then flips to 1 on Step 9 LOS reads!
      let floorIndexCalls = 0;
      const toctouFloor = cloneWithGetter(base5F, 'floorIndex', () => {
        floorIndexCalls++;
        return floorIndexCalls <= 2 ? 5 : 1;
      });

      const res = validateDungeonFloor(toctouFloor);
      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) => e.includes('Turn-0 aggro violation')),
        `5F bell_echo TOCTOU flip must be blocked, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(floorIndexCalls).toBe(1);
    });

    it('reads floor.floorIndex once so flipping 3 -> 1 cannot bypass Boss Hall validation', () => {
      // 15x11 grid (>= 9+4 by 7+4 so 3F bossHall spec applies), but stairs room is only 3x3.
      const smallHallRows = [
        '###############',
        '#...###########',
        '#...,,,,#######',
        '#...###,#######',
        '#######,#######',
        '#######,#######',
        '#######,#######',
        '#######,###...#',
        '#######,,,,.>.#',
        '###########...#',
        '###############',
      ] as const;

      const smallHallRooms: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 11, y: 7, width: 3, height: 3, center: { x: 12, y: 8 }, kind: 'stairs' },
      ];

      const base3F = buildFloorFromAscii(
        smallHallRows,
        { x: 2, y: 2 },
        { x: 12, y: 8 },
        smallHallRooms,
        {
          floorIndex: 3,
          visionRadius: 7,
          isBossFloor: true,
          stairsUnlocked: false,
          encounters: [
            makeEncounter({
              id: 'boss_hall_guard',
              speciesId: 'boss_ruin_warden',
              pos: { x: 13, y: 8 },
              tier: 'boss',
              aiState: 'idle',
              aggroRadius: 7,
            }),
          ],
        },
      );

      // Baseline sanity: 1F has bossHall=null so passes; 3F requires >= 9x7 so fails.
      expect(
        validateDungeonFloor({ ...base3F, floorIndex: 1 }, { requireBossHall: true }).ok,
      ).toBe(true);
      const baseline3F = validateDungeonFloor(base3F, { requireBossHall: true });
      expect(baseline3F.ok).toBe(false);
      expect(baseline3F.errors.some((e) => e.includes('Boss hall room'))).toBe(true);

      // Adversarial getter: returns 3 on initial reads (1..2), then flips to 1 before Boss Hall check!
      let floorIndexCalls = 0;
      const toctouFloor = cloneWithGetter(base3F, 'floorIndex', () => {
        floorIndexCalls++;
        return floorIndexCalls <= 2 ? 3 : 1;
      });

      const res = validateDungeonFloor(toctouFloor, { requireBossHall: true });
      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) => e.includes('Boss hall room')),
        `Boss hall TOCTOU flip must be blocked, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(floorIndexCalls).toBe(1);
    });
  });

  describe('3. floor.visionRadius single-snapshot TOCTOU immunity', () => {
    it('reads floor.visionRadius once so flipping 7 -> 1 cannot shrink Turn-0 Spawn LOS', () => {
      const losRows = [
        '#############',
        '#.....###...#',
        '#.....,,,..>#',
        '#.....###...#',
        '#############',
      ] as const;

      const losRooms: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 5, height: 3, center: { x: 3, y: 2 }, kind: 'spawn' },
        { id: 1, x: 9, y: 1, width: 3, height: 3, center: { x: 10, y: 2 }, kind: 'stairs' },
      ];

      // Encounter at (9, 2) is manhattan=4 from player (5, 2) in straight LOS.
      const base = buildFloorFromAscii(
        losRows,
        { x: 5, y: 2 },
        { x: 11, y: 2 },
        losRooms,
        {
          floorIndex: 1,
          visionRadius: 7,
          encounters: [
            makeEncounter({
              id: 'enc_los_watch',
              pos: { x: 9, y: 2 },
              aggroRadius: 6,
            }),
          ],
        },
      );

      // Baseline sanity: with visionRadius=7, Turn-0 aggro rejects it.
      const baselineRes = validateDungeonFloor(base);
      expect(baselineRes.ok).toBe(false);
      expect(
        baselineRes.errors.some((e) => e.includes('Turn-0 aggro violation')),
      ).toBe(true);

      // Adversarial getter: returns 7 on Step 1 reads (1..2), then flips to 1 for Step 9 LOS!
      let visionRadiusCalls = 0;
      const toctouFloor = cloneWithGetter(base, 'visionRadius', () => {
        visionRadiusCalls++;
        return visionRadiusCalls <= 2 ? 7 : 1;
      });

      const res = validateDungeonFloor(toctouFloor);
      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) => e.includes('Turn-0 aggro violation')),
        `visionRadius TOCTOU shrink must be blocked, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(visionRadiusCalls).toBe(1);
    });
  });

  describe('4. floor.playerPos (top-level & .x/.y) single-snapshot TOCTOU immunity', () => {
    const spawnLosRows = [
      '#############',
      '#.....###...#',
      '#.....,,,..>#',
      '#.....###...#',
      '#############',
    ] as const;

    const spawnLosRooms: readonly Room[] = [
      { id: 0, x: 1, y: 1, width: 5, height: 3, center: { x: 3, y: 2 }, kind: 'spawn' },
      { id: 1, x: 9, y: 1, width: 3, height: 3, center: { x: 10, y: 2 }, kind: 'stairs' },
    ];

    it('reads floor.playerPos once so flipping (5,2) -> (1,2) cannot bypass Turn-0 Spawn LOS', () => {
      const base = buildFloorFromAscii(
        spawnLosRows,
        { x: 5, y: 2 },
        { x: 11, y: 2 },
        spawnLosRooms,
        {
          floorIndex: 1,
          visionRadius: 7,
          encounters: [
            makeEncounter({
              id: 'enc_spawn_sight',
              pos: { x: 9, y: 2 },
              aggroRadius: 6,
            }),
          ],
        },
      );

      // Baseline sanity: (1, 2) is distance 8 > aggroRadius 6 (passes); (5, 2) is distance 4 <= 6 (fails).
      expect(validateDungeonFloor({ ...base, playerPos: { x: 1, y: 2 } }).ok).toBe(true);
      expect(validateDungeonFloor(base).ok).toBe(false);

      // Top-level getter flips from (5, 2) to (1, 2) after Step 8 FOV reads (on read 7+).
      let playerPosCalls = 0;
      const toctouFloor = cloneWithGetter(base, 'playerPos', () => {
        playerPosCalls++;
        return playerPosCalls <= 6 ? { x: 5, y: 2 } : { x: 1, y: 2 };
      });

      const res = validateDungeonFloor(toctouFloor);
      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) => e.includes('Turn-0 aggro violation')),
        `playerPos top-level TOCTOU flip must be blocked, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(playerPosCalls).toBe(1);
    });

    it('snapshots playerPos.x and playerPos.y once so flipping .x on the same Point object cannot bypass Turn-0 Spawn LOS', () => {
      const base = buildFloorFromAscii(
        spawnLosRows,
        { x: 5, y: 2 },
        { x: 11, y: 2 },
        spawnLosRooms,
        {
          floorIndex: 1,
          visionRadius: 7,
          encounters: [
            makeEncounter({
              id: 'enc_coord_sight',
              pos: { x: 9, y: 2 },
              aggroRadius: 6,
            }),
          ],
        },
      );

      // Same object reference returned every time, but .x flips 5 -> 1 on later coordinate reads!
      let xCalls = 0;
      let yCalls = 0;
      const sneakyPlayerPos = makePointWithGetters(
        () => {
          xCalls++;
          return xCalls <= 12 ? 5 : 1;
        },
        () => {
          yCalls++;
          return 2;
        },
      );

      let topCalls = 0;
      const toctouFloor = cloneWithGetter(base, 'playerPos', () => {
        topCalls++;
        return sneakyPlayerPos;
      });

      const res = validateDungeonFloor(toctouFloor);
      expect(res.ok).toBe(false);
      expect(
        res.errors.some((e) => e.includes('Turn-0 aggro violation')),
        `playerPos.x TOCTOU flip must be blocked, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(topCalls).toBe(1);
      expect(xCalls).toBe(1);
      expect(yCalls).toBe(1);
    });

    it('blocks playerPos top-level and .x TOCTOU flips attempting to bypass Step 8 FOV playerPos visibility check', () => {
      const base = buildFloorFromAscii(
        spawnLosRows,
        { x: 5, y: 2 },
        { x: 11, y: 2 },
        spawnLosRooms,
      );
      const brokenVisible = base.visible.slice();
      // Mark (5, 2) invisible while keeping (1, 2) visible.
      brokenVisible[2 * base.width + 5] = false;
      expect(brokenVisible[2 * base.width + 1]).toBe(true);
      const brokenFovFloor: DungeonFloor = {
        ...base,
        visible: brokenVisible,
      };

      expect(validateDungeonFloor(brokenFovFloor).ok).toBe(false);

      // Case A: top-level floor.playerPos getter flips (5, 2) -> (1, 2) before Step 8 FOV check.
      let topCalls = 0;
      const topToctouFloor = cloneWithGetter(brokenFovFloor, 'playerPos', () => {
        topCalls++;
        return topCalls <= 6 ? { x: 5, y: 2 } : { x: 1, y: 2 };
      });
      const topRes = validateDungeonFloor(topToctouFloor);
      expect(topRes.ok).toBe(false);
      expect(
        topRes.errors.some(
          (e) => e.includes('FOV inconsistency') && e.includes('playerPos (5, 2)'),
        ),
        `Expected FOV playerPos (5, 2) error on top-level flip, got: ${topRes.errors.join(' | ')}`,
      ).toBe(true);
      expect(topCalls).toBe(1);

      // Case B: coordinate getter flips x: 5 -> 1 before Step 8 FOV check.
      let xCalls = 0;
      let yCalls = 0;
      const sneakyPos = makePointWithGetters(
        () => {
          xCalls++;
          return xCalls <= 10 ? 5 : 1;
        },
        () => {
          yCalls++;
          return 2;
        },
      );
      const toctouFloor: DungeonFloor = {
        ...brokenFovFloor,
        playerPos: sneakyPos,
      };

      const res = validateDungeonFloor(toctouFloor);
      expect(res.ok).toBe(false);
      expect(
        res.errors.some(
          (e) => e.includes('FOV inconsistency') && e.includes('playerPos (5, 2)'),
        ),
        `Expected FOV playerPos (5, 2) error, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(xCalls).toBe(1);
      expect(yCalls).toBe(1);
    });
  });

  describe('5. floor.stairsPos (top-level & .x/.y) single-snapshot TOCTOU immunity', () => {
    it('blocks floor.stairsPos and stairsPos.x TOCTOU flips attempting to bypass Step 6 trap-free bypass', () => {
      // Room 1 (stairs) spans x=7..12, y=1..3 with interior wall x=9 splitting it:
      // - Left half x=7..8 contains room.center=(8,2) reachable trap-free via top corridor.
      // - Right half x=10..12 contains stairsPos=(12,2) reachable ONLY through bottom corridor
      //   which holds an active trap at (6,5) outside both rooms.
      const trapStairsRows = [
        '##############',
        '#...###..#...#',
        '#...,,,..#..>#',
        '#...###..#...#',
        '##,########,##',
        '##,,,,,,,,,,##',
        '##############',
      ] as const;

      const trapStairsRooms: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 7, y: 1, width: 6, height: 3, center: { x: 8, y: 2 }, kind: 'stairs' },
      ];

      const activeChokeTrap: TrapNode = {
        id: 'trap_stairs_choke',
        pos: { x: 6, y: 5 },
        kind: 'spike_plate',
        triggered: false,
        disarmed: false,
        visible: true,
      };

      const base = buildFloorFromAscii(
        trapStairsRows,
        { x: 2, y: 2 },
        { x: 12, y: 2 },
        trapStairsRooms,
        { traps: [activeChokeTrap] },
      );

      // Baseline sanity: disarmed trap passes cleanly; active trap fails ONLY on stairsPos trap bypass.
      expect(
        validateDungeonFloor({
          ...base,
          traps: [{ ...activeChokeTrap, disarmed: true }],
        }).ok,
      ).toBe(true);
      const baselineRes = validateDungeonFloor(base);
      expect(baselineRes.ok).toBe(false);
      expect(baselineRes.errors).toHaveLength(1);
      expect(
        baselineRes.errors.some(
          (e) =>
            e.includes('Trap-free bypass violation') && e.includes('stairsPos (12, 2)'),
        ),
        `Expected stairsPos trap-free bypass error, got: ${baselineRes.errors.join(' | ')}`,
      ).toBe(true);

      // Case A: top-level floor.stairsPos getter flips (12, 2) -> (8, 2) before trap-free bypass!
      let topCalls = 0;
      const topToctouFloor = cloneWithGetter(base, 'stairsPos', () => {
        topCalls++;
        return topCalls <= 7 ? { x: 12, y: 2 } : { x: 8, y: 2 };
      });
      const topRes = validateDungeonFloor(topToctouFloor);
      expect(topRes.ok).toBe(false);
      expect(
        topRes.errors.some(
          (e) =>
            e.includes('Trap-free bypass violation') && e.includes('stairsPos (12, 2)'),
        ),
        `stairsPos top-level trap bypass TOCTOU must be blocked, got: ${topRes.errors.join(' | ')}`,
      ).toBe(true);
      expect(topCalls).toBe(1);

      // Case B: stairsPos.x coordinate getter flips 12 -> 8 on the same Point object!
      let xCalls = 0;
      let yCalls = 0;
      const sneakyStairsPos = makePointWithGetters(
        () => {
          xCalls++;
          return xCalls <= 12 ? 12 : 8;
        },
        () => {
          yCalls++;
          return 2;
        },
      );
      const coordRes = validateDungeonFloor({
        ...base,
        stairsPos: sneakyStairsPos,
      });
      expect(coordRes.ok).toBe(false);
      expect(
        coordRes.errors.some(
          (e) =>
            e.includes('Trap-free bypass violation') && e.includes('stairsPos (12, 2)'),
        ),
        `stairsPos.x trap bypass TOCTOU must be blocked, got: ${coordRes.errors.join(' | ')}`,
      ).toBe(true);
      expect(xCalls).toBe(1);
      expect(yCalls).toBe(1);
    });

    it('blocks floor.stairsPos and stairsPos.y TOCTOU flips attempting to bypass Step 6 Vault obstacle mask', () => {
      // Vault at (2, 6) with alertRadius=5 (maxWalk=9). Sentinel at (7, 6) (manhattan=5).
      // Direct 5-step path passes through stairsPos=(5, 6), while vertical walls at (5,5) and (5,7)
      // force any stairs-avoiding walk onto the 15-step top corridor detour (> 9) -> Unguarded vault.
      const vaultMaskRows = [
        '###########',
        '#...#######',
        '#...,,,,,##',
        '#...####,##',
        '##,#####,##',
        '#....#....#',
        '#....>....#',
        '#....#....#',
        '###########',
      ] as const;

      const vaultMaskRooms: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 4, y: 5, width: 3, height: 3, center: { x: 5, y: 6 }, kind: 'stairs' },
        { id: 2, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'vault' },
        { id: 3, x: 7, y: 5, width: 3, height: 3, center: { x: 8, y: 6 }, kind: 'normal' },
      ];

      const base = buildFloorFromAscii(
        vaultMaskRows,
        { x: 2, y: 2 },
        { x: 5, y: 6 },
        vaultMaskRooms,
        {
          floorIndex: 1,
          visionRadius: 7,
          vaults: [
            { id: 'vault_stairs_choke', pos: { x: 2, y: 6 }, opened: false, alertRadius: 5 },
          ],
          encounters: [
            makeEncounter({
              id: 'enc_vault_sentinel',
              pos: { x: 7, y: 6 },
              aggroRadius: 6,
            }),
          ],
        },
      );

      // Baseline sanity: opened vault passes; unopened vault fails ONLY because stairsPos blocks the 5-step path.
      expect(
        validateDungeonFloor({
          ...base,
          vaults: [
            { id: 'vault_stairs_choke', pos: { x: 2, y: 6 }, opened: true, alertRadius: 5 },
          ],
        }).ok,
      ).toBe(true);
      const baselineRes = validateDungeonFloor(base);
      expect(baselineRes.ok).toBe(false);
      expect(baselineRes.errors).toHaveLength(1);
      expect(
        baselineRes.errors.some(
          (e) => e.includes('Unguarded vault') && e.includes('vault_stairs_choke'),
        ),
        `Expected Unguarded vault error, got: ${baselineRes.errors.join(' | ')}`,
      ).toBe(true);

      // Case A: top-level floor.stairsPos flips (5, 6) -> (5, 5) before getVaultObstacleMask() runs!
      let topCalls = 0;
      const topToctouFloor = cloneWithGetter(base, 'stairsPos', () => {
        topCalls++;
        return topCalls <= 7 ? { x: 5, y: 6 } : { x: 5, y: 5 };
      });
      const topRes = validateDungeonFloor(topToctouFloor);
      expect(topRes.ok).toBe(false);
      expect(
        topRes.errors.some(
          (e) => e.includes('Unguarded vault') && e.includes('vault_stairs_choke'),
        ),
        `stairsPos top-level Vault obstacle mask TOCTOU must be blocked, got: ${topRes.errors.join(' | ')}`,
      ).toBe(true);
      expect(topCalls).toBe(1);

      // Case B: stairsPos.y flips 6 -> 5 on the same Point object before getVaultObstacleMask() runs!
      let xCalls = 0;
      let yCalls = 0;
      const sneakyStairsPos = makePointWithGetters(
        () => {
          xCalls++;
          return 5;
        },
        () => {
          yCalls++;
          return yCalls <= 12 ? 6 : 5;
        },
      );
      const coordRes = validateDungeonFloor({
        ...base,
        stairsPos: sneakyStairsPos,
      });
      expect(coordRes.ok).toBe(false);
      expect(
        coordRes.errors.some(
          (e) => e.includes('Unguarded vault') && e.includes('vault_stairs_choke'),
        ),
        `stairsPos.y Vault obstacle mask TOCTOU must be blocked, got: ${coordRes.errors.join(' | ')}`,
      ).toBe(true);
      expect(xCalls).toBe(1);
      expect(yCalls).toBe(1);
    });
  });

  describe('6. Recursive Proxy single-read verification & non-regression across generated F1..F5 floors', () => {
    function wrapSingleReadProxy(floor: DungeonFloor): {
      readonly proxy: DungeonFloor;
      readonly topCounts: Map<string, number>;
      readonly playerPosCounts: Map<string, number>;
      readonly stairsPosCounts: Map<string, number>;
    } {
      const topCounts = new Map<string, number>();
      const playerPosCounts = new Map<string, number>();
      const stairsPosCounts = new Map<string, number>();

      const makePointProxy = (pt: Point, counter: Map<string, number>): Point =>
        new Proxy(pt, {
          get(target, prop, receiver): unknown {
            if (typeof prop === 'string') {
              counter.set(prop, (counter.get(prop) ?? 0) + 1);
            }
            return Reflect.get(target, prop, receiver);
          },
        });

      const playerPosProxy = makePointProxy(floor.playerPos, playerPosCounts);
      const stairsPosProxy = makePointProxy(floor.stairsPos, stairsPosCounts);

      const proxy = new Proxy(floor, {
        get(target, prop, receiver): unknown {
          if (typeof prop === 'string') {
            topCounts.set(prop, (topCounts.get(prop) ?? 0) + 1);
          }
          if (prop === 'playerPos') return playerPosProxy;
          if (prop === 'stairsPos') return stairsPosProxy;
          return Reflect.get(target, prop, receiver);
        },
      });

      return { proxy, topCounts, playerPosCounts, stairsPosCounts };
    }

    it('reads floorIndex, visionRadius, playerPos, stairsPos (and .x/.y) at most once across F1..F5 with zero regressions', () => {
      const seeds = [101, 2026, 7777] as const;

      for (const seed of seeds) {
        for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
          const rng = createRngCursor(createRngState(seed * 97 + floorIndex * 31));
          const generated = generateDungeonFloor(rng, {
            ...ALL_SIX_FLAGS,
            floorIndex,
            useFloorProfile: true,
          });

          // Turn-0 strict validation (Boss Hall + Trap-safe Vault guard)
          const turn0Spy = wrapSingleReadProxy(generated);
          const turn0Res = validateDungeonFloor(turn0Spy.proxy, {
            requireBossHall: true,
            requireTrapSafeVaultGuard: true,
          });
          expect(
            turn0Res.errors,
            `seed=${seed} F${floorIndex} Turn-0 validation failed`,
          ).toEqual([]);
          expect(turn0Res.ok).toBe(true);

          for (const key of ['floorIndex', 'visionRadius', 'playerPos', 'stairsPos'] as const) {
            expect(
              turn0Spy.topCounts.get(key) ?? 0,
              `seed=${seed} F${floorIndex} Turn-0 floor.${key} read count`,
            ).toBeLessThanOrEqual(1);
          }
          for (const axis of ['x', 'y'] as const) {
            expect(
              turn0Spy.playerPosCounts.get(axis) ?? 0,
              `seed=${seed} F${floorIndex} Turn-0 playerPos.${axis} read count`,
            ).toBeLessThanOrEqual(1);
            expect(
              turn0Spy.stairsPosCounts.get(axis) ?? 0,
              `seed=${seed} F${floorIndex} Turn-0 stairsPos.${axis} read count`,
            ).toBeLessThanOrEqual(1);
          }

          // Mid-run validation (allowPlayerOutsideSpawn: true)
          const midRunSpy = wrapSingleReadProxy(generated);
          const midRunRes = validateDungeonFloor(midRunSpy.proxy, {
            allowPlayerOutsideSpawn: true,
            requireBossHall: true,
          });
          expect(
            midRunRes.errors,
            `seed=${seed} F${floorIndex} mid-run validation failed`,
          ).toEqual([]);
          expect(midRunRes.ok).toBe(true);

          for (const key of ['floorIndex', 'visionRadius', 'playerPos', 'stairsPos'] as const) {
            expect(
              midRunSpy.topCounts.get(key) ?? 0,
              `seed=${seed} F${floorIndex} mid-run floor.${key} read count`,
            ).toBeLessThanOrEqual(1);
          }
          for (const axis of ['x', 'y'] as const) {
            expect(
              midRunSpy.playerPosCounts.get(axis) ?? 0,
              `seed=${seed} F${floorIndex} mid-run playerPos.${axis} read count`,
            ).toBeLessThanOrEqual(1);
            expect(
              midRunSpy.stairsPosCounts.get(axis) ?? 0,
              `seed=${seed} F${floorIndex} mid-run stairsPos.${axis} read count`,
            ).toBeLessThanOrEqual(1);
          }
        }
      }
    });
  });
});
