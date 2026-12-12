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
  type SecretRoomNode,
  type TileKind,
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
  readonly tiles: TileKind[];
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

function makeArrayLikeObject<T>(arr: readonly T[]): Record<string | number, unknown> {
  const obj: Record<string | number, unknown> = { length: arr.length };
  for (let i = 0; i < arr.length; i++) {
    obj[i] = arr[i];
  }
  return obj;
}

describe('[WORLD-AUD-5.2][P1] Validator tiles/visible/explored crash guards, single-snapshot TOCTOU safety & Step 8 boolean enforcement', () => {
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

  describe('1. Crash guards & non-array rejection (Bugs 1 & 2)', () => {
    function buildBadNonArrayInputs<T>(validArr: readonly T[]): ReadonlyArray<{
      readonly label: string;
      readonly value: unknown;
    }> {
      const nullProto: unknown = Object.create(null);
      return [
        { label: 'null', value: null },
        { label: 'undefined', value: undefined },
        { label: 'number 42', value: 42 },
        { label: 'string "grid"', value: 'grid' },
        { label: 'boolean true', value: true },
        { label: 'plain object {}', value: {} },
        { label: 'array-like object { length: N, ... }', value: makeArrayLikeObject(validArr) },
        { label: 'Symbol("grid")', value: Symbol('grid') },
        { label: 'Object.create(null)', value: nullProto },
      ];
    }

    it('rejects non-array floor.tiles cleanly with { ok: false }, zero TypeError, and no spurious cascading length/FOV errors', () => {
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );
      expect(validateDungeonFloor(base).ok).toBe(true);

      for (const { label, value } of buildBadNonArrayInputs(base.tiles)) {
        let threw: unknown = null;
        let res: ReturnType<typeof validateDungeonFloor> | undefined;
        try {
          res = validateDungeonFloor({
            ...base,
            tiles: value as readonly TileKind[],
          });
        } catch (err) {
          threw = err;
        }

        expect(threw, `tiles=${label} must not throw`).toBeNull();
        expect(res?.ok, `tiles=${label} must fail validation`).toBe(false);
        expect(res?.metrics.walkableTiles, `tiles=${label} walkableTiles`).toBe(0);
        expect(res?.metrics.stairsDistance, `tiles=${label} stairsDistance`).toBe(-1);
        expect(
          res?.errors.some((e) => e.includes('Invalid tiles: expected array')),
          `tiles=${label} expected Invalid tiles error, got: ${res?.errors.join(' | ') ?? ''}`,
        ).toBe(true);
        expect(
          res?.errors.some(
            (e) =>
              e.includes('visible.length') ||
              e.includes('explored.length') ||
              e.includes('FOV inconsistency'),
          ),
          `tiles=${label} must not emit spurious visible/explored/FOV errors, got: ${res?.errors.join(' | ') ?? ''}`,
        ).toBe(false);
      }
    });

    it('rejects non-array floor.visible cleanly with { ok: false }, zero TypeError, and skips Step 8 FOV errors', () => {
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );

      for (const { label, value } of buildBadNonArrayInputs(base.visible)) {
        let threw: unknown = null;
        let res: ReturnType<typeof validateDungeonFloor> | undefined;
        try {
          res = validateDungeonFloor({
            ...base,
            visible: value as readonly boolean[],
          });
        } catch (err) {
          threw = err;
        }

        expect(threw, `visible=${label} must not throw`).toBeNull();
        expect(res?.ok, `visible=${label} must fail validation`).toBe(false);
        expect(
          res?.errors.some((e) => e.includes('Invalid visible: expected array')),
          `visible=${label} expected Invalid visible error, got: ${res?.errors.join(' | ') ?? ''}`,
        ).toBe(true);
        expect(
          res?.errors.some((e) => e.includes('FOV inconsistency')),
          `visible=${label} must not emit spurious Step 8 FOV errors, got: ${res?.errors.join(' | ') ?? ''}`,
        ).toBe(false);
      }
    });

    it('rejects non-array floor.explored cleanly with { ok: false }, zero TypeError, and skips Step 8 FOV errors', () => {
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );

      for (const { label, value } of buildBadNonArrayInputs(base.explored)) {
        let threw: unknown = null;
        let res: ReturnType<typeof validateDungeonFloor> | undefined;
        try {
          res = validateDungeonFloor({
            ...base,
            explored: value as readonly boolean[],
          });
        } catch (err) {
          threw = err;
        }

        expect(threw, `explored=${label} must not throw`).toBeNull();
        expect(res?.ok, `explored=${label} must fail validation`).toBe(false);
        expect(
          res?.errors.some((e) => e.includes('Invalid explored: expected array')),
          `explored=${label} expected Invalid explored error, got: ${res?.errors.join(' | ') ?? ''}`,
        ).toBe(true);
        expect(
          res?.errors.some((e) => e.includes('FOV inconsistency')),
          `explored=${label} must not emit spurious Step 8 FOV errors, got: ${res?.errors.join(' | ') ?? ''}`,
        ).toBe(false);
      }
    });

    it('blocks simultaneous non-array plain-object and array-like-object bypass across tiles, visible, and explored (Bug 2)', () => {
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );

      // Case A: plain objects {} (previously `undefined !== undefined` skipped visible/explored checks!)
      const plainObjRes = validateDungeonFloor({
        ...base,
        tiles: {} as unknown as readonly TileKind[],
        visible: {} as unknown as readonly boolean[],
        explored: {} as unknown as readonly boolean[],
      });
      expect(plainObjRes.ok).toBe(false);
      expect(
        plainObjRes.errors.some((e) => e.includes('Invalid tiles: expected array')),
        plainObjRes.errors.join(' | '),
      ).toBe(true);
      expect(
        plainObjRes.errors.some((e) => e.includes('Invalid visible: expected array')),
        plainObjRes.errors.join(' | '),
      ).toBe(true);
      expect(
        plainObjRes.errors.some((e) => e.includes('Invalid explored: expected array')),
        plainObjRes.errors.join(' | '),
      ).toBe(true);

      // Case B: array-like objects with matching length & valid element keys (previously passed with { ok: true }!)
      const arrayLikeRes = validateDungeonFloor({
        ...base,
        tiles: makeArrayLikeObject(base.tiles) as unknown as readonly TileKind[],
        visible: makeArrayLikeObject(base.visible) as unknown as readonly boolean[],
        explored: makeArrayLikeObject(base.explored) as unknown as readonly boolean[],
      });
      expect(arrayLikeRes.ok).toBe(false);
      expect(
        arrayLikeRes.errors.some((e) => e.includes('Invalid tiles: expected array')),
        arrayLikeRes.errors.join(' | '),
      ).toBe(true);
      expect(
        arrayLikeRes.errors.some((e) => e.includes('Invalid visible: expected array')),
        arrayLikeRes.errors.join(' | '),
      ).toBe(true);
      expect(
        arrayLikeRes.errors.some((e) => e.includes('Invalid explored: expected array')),
        arrayLikeRes.errors.join(' | '),
      ).toBe(true);

      // Case C: all three null/Symbol/Object.create(null) simultaneously without throwing
      const weirdRes = validateDungeonFloor({
        ...base,
        tiles: null as unknown as readonly TileKind[],
        visible: Symbol('vis') as unknown as readonly boolean[],
        explored: Object.create(null) as unknown as readonly boolean[],
      });
      expect(weirdRes.ok).toBe(false);
      expect(weirdRes.errors.some((e) => e.includes('Invalid tiles: expected array'))).toBe(true);
      expect(weirdRes.errors.some((e) => e.includes('Invalid visible: expected array'))).toBe(true);
      expect(weirdRes.errors.some((e) => e.includes('Invalid explored: expected array'))).toBe(true);
    });

    it('handles null-prototype object and Symbol entries inside tiles array without throwing during Step 2/4 formatting', () => {
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );
      const corruptTiles = base.tiles.slice();
      corruptTiles[0] = Object.create(null) as unknown as TileKind;
      corruptTiles[2 * base.width + 10] = Symbol('stairs') as unknown as TileKind;

      let threw: unknown = null;
      let res: ReturnType<typeof validateDungeonFloor> | undefined;
      try {
        res = validateDungeonFloor({
          ...base,
          tiles: corruptTiles,
        });
      } catch (err) {
        threw = err;
      }

      expect(threw).toBeNull();
      expect(res?.ok).toBe(false);
      expect(res?.errors.some((e) => e.includes('invalid tile kind'))).toBe(true);
      expect(res?.errors.some((e) => e.includes('Outer wall border breached'))).toBe(true);
      expect(res?.errors.some((e) => e.includes('expected "stairs_down"'))).toBe(true);
    });
  });

  describe('2. Adversarial index-getter & top-level getter TOCTOU blocking (Bug 3)', () => {
    it('reads tiles[0] once so flipping "floor" -> "wall" after Step 1 cannot bypass Step 2 border breach check', () => {
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );
      expect(validateDungeonFloor(base).ok).toBe(true);

      let tile0Calls = 0;
      const sneakyTiles = base.tiles.slice();
      Object.defineProperty(sneakyTiles, '0', {
        enumerable: true,
        configurable: true,
        get: (): TileKind => {
          tile0Calls++;
          // Read #1 (Step 1 tile-kind scan) returns 'floor'; Read #2+ (Step 2 border check) flips to 'wall'!
          return tile0Calls === 1 ? 'floor' : 'wall';
        },
      });

      let topTilesCalls = 0;
      const toctouFloor = cloneWithGetter(base, 'tiles', () => {
        topTilesCalls++;
        return sneakyTiles;
      });

      const res = validateDungeonFloor(toctouFloor);
      expect(res.ok).toBe(false);
      expect(
        res.errors.some(
          (e) => e.includes('Outer wall border breached') && e.includes('(0, 0)'),
        ),
        `tiles[0] border breach TOCTOU must be blocked, got: ${res.errors.join(' | ')}`,
      ).toBe(true);
      expect(topTilesCalls).toBe(1);
      expect(tile0Calls).toBe(1);
    });

    it('reads tiles[stairsIdx] and extra stairs slots once so flipping tile kinds after Step 1 cannot bypass Step 4 stairs checks', () => {
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );
      const stairsIdx = 2 * base.width + 10;

      // Case A: tiles[stairsIdx] returns 'floor' on read #1, then flips to 'stairs_down' on read #2+!
      let stairsIdxCalls = 0;
      const sneakyMissingStairs = base.tiles.slice();
      Object.defineProperty(sneakyMissingStairs, String(stairsIdx), {
        enumerable: true,
        configurable: true,
        get: (): TileKind => {
          stairsIdxCalls++;
          return stairsIdxCalls === 1 ? 'floor' : 'stairs_down';
        },
      });

      const resMissing = validateDungeonFloor({
        ...base,
        tiles: sneakyMissingStairs,
      });
      expect(resMissing.ok).toBe(false);
      expect(
        resMissing.errors.some((e) => e.includes('expected "stairs_down"')),
        `tiles[stairsIdx] TOCTOU flip must be blocked, got: ${resMissing.errors.join(' | ')}`,
      ).toBe(true);
      expect(stairsIdxCalls).toBe(1);

      // Case B: an extra slot returns 'stairs_down' on read #1 (Step 1), then flips to 'floor' on read #2+ (Step 4 count)!
      const extraIdx = 2 * base.width + 9;
      let extraIdxCalls = 0;
      const sneakyExtraStairs = base.tiles.slice();
      Object.defineProperty(sneakyExtraStairs, String(extraIdx), {
        enumerable: true,
        configurable: true,
        get: (): TileKind => {
          extraIdxCalls++;
          return extraIdxCalls === 1 ? 'stairs_down' : 'floor';
        },
      });

      const resExtra = validateDungeonFloor({
        ...base,
        tiles: sneakyExtraStairs,
      });
      expect(resExtra.ok).toBe(false);
      expect(
        resExtra.errors.some((e) => e.includes('Expected exactly 1 "stairs_down" tile, found 2')),
        `extra stairs_down TOCTOU flip must be blocked, got: ${resExtra.errors.join(' | ')}`,
      ).toBe(true);
      expect(extraIdxCalls).toBe(1);
    });

    it('reads tiles[corridorIdx] once so walkable->wall flip after Step 1 cannot bypass Step 9 Turn-0 LOS or Step 5 pocket checks', () => {
      // Case A: corridor tile between spawn player (5, 2) and encounter (9, 2) flips 'corridor' -> 'wall' before Step 9 LOS!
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
      const baseLos = buildFloorFromAscii(
        losRows,
        { x: 5, y: 2 },
        { x: 11, y: 2 },
        losRooms,
        {
          floorIndex: 1,
          visionRadius: 7,
          encounters: [
            makeEncounter({
              id: 'enc_corridor_los',
              pos: { x: 9, y: 2 },
              aggroRadius: 6,
            }),
          ],
        },
      );

      // Baseline sanity: unobstructed corridor fails Turn-0 aggro violation.
      const baselineLos = validateDungeonFloor(baseLos);
      expect(baselineLos.ok).toBe(false);
      expect(
        baselineLos.errors.some((e) => e.includes('Turn-0 aggro violation')),
        baselineLos.errors.join(' | '),
      ).toBe(true);

      const corridorIdx = 2 * baseLos.width + 7;
      let corridorCalls = 0;
      const sneakyCorridorTiles = baseLos.tiles.slice();
      Object.defineProperty(sneakyCorridorTiles, String(corridorIdx), {
        enumerable: true,
        configurable: true,
        get: (): TileKind => {
          corridorCalls++;
          // Returns 'corridor' during Steps 1..5 (valid + BFS connected), then flips to 'wall' before Step 9 computeVisible!
          return corridorCalls <= 4 ? 'corridor' : 'wall';
        },
      });

      const resLos = validateDungeonFloor({
        ...baseLos,
        tiles: sneakyCorridorTiles,
      });
      expect(resLos.ok).toBe(false);
      expect(
        resLos.errors.some((e) => e.includes('Turn-0 aggro violation')),
        `corridor walkable->wall TOCTOU flip must be blocked, got: ${resLos.errors.join(' | ')}`,
      ).toBe(true);
      expect(corridorCalls).toBe(1);

      // Case B: isolated interior tile flips 'floor' -> 'wall' after Step 1 to hide an unreachable walkable pocket!
      const baseSimple = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );
      const isolatedRows = [
        '#############',
        '#...#####...#',
        '#...#####...#',
        '#...,,,,,.>.#',
        '#...#####...#',
        '#############',
      ] as const;
      const isolatedRooms: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 4, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 9, y: 1, width: 3, height: 4, center: { x: 10, y: 3 }, kind: 'stairs' },
      ];
      const baseIsolated = buildFloorFromAscii(
        isolatedRows,
        { x: 2, y: 2 },
        { x: 10, y: 3 },
        isolatedRooms,
      );
      expect(validateDungeonFloor(baseIsolated).ok).toBe(true);
      const isolatedIdx = 1 * baseIsolated.width + 6; // (6, 1) surrounded on all 4 sides by walls

      let isolatedCalls = 0;
      const sneakyPocketTiles = baseIsolated.tiles.slice();
      Object.defineProperty(sneakyPocketTiles, String(isolatedIdx), {
        enumerable: true,
        configurable: true,
        get: (): TileKind => {
          isolatedCalls++;
          // Returns 'floor' on Step 1 read, then flips to 'wall' on Step 4/5 reads!
          return isolatedCalls === 1 ? 'floor' : 'wall';
        },
      });

      const resPocket = validateDungeonFloor({
        ...baseIsolated,
        tiles: sneakyPocketTiles,
      });
      expect(resPocket.ok).toBe(false);
      expect(
        resPocket.errors.some((e) => e.includes('Unreachable walkable pocket')),
        `isolated walkable->wall TOCTOU flip must be blocked, got: ${resPocket.errors.join(' | ')}`,
      ).toBe(true);
      expect(isolatedCalls).toBe(1);

      // Case C: choke bridge flips 'wall' (Step 1) -> 'corridor' (Step 5 BFS) to mask disconnected stairs!
      const bridgeIdx = 2 * baseSimple.width + 6;
      let bridgeCalls = 0;
      const sneakyBridgeTiles = baseSimple.tiles.slice();
      Object.defineProperty(sneakyBridgeTiles, String(bridgeIdx), {
        enumerable: true,
        configurable: true,
        get: (): TileKind => {
          bridgeCalls++;
          return bridgeCalls === 1 ? 'wall' : 'corridor';
        },
      });

      const resBridge = validateDungeonFloor({
        ...baseSimple,
        tiles: sneakyBridgeTiles,
      });
      expect(resBridge.ok).toBe(false);
      expect(
        resBridge.errors.some((e) => e.includes('stairsPos (10, 2) is unreachable')),
        `bridge wall->corridor TOCTOU flip must be blocked, got: ${resBridge.errors.join(' | ')}`,
      ).toBe(true);
      expect(bridgeCalls).toBe(1);
    });

    it('reads visible[idx] and explored[idx] once so Step 8 intra-step flips cannot bypass player visibility or secret-room FOV checks', () => {
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );
      const playerIdx = 2 * base.width + 2;

      // Case A: explored[playerIdx] is false, while visible[playerIdx] returns true on read #1 (player check)
      // and flips to false on read #2 (visible => explored loop)!
      const brokenExplored = base.explored.slice();
      brokenExplored[playerIdx] = false;
      let visPlayerCalls = 0;
      const sneakyVisible = base.visible.slice();
      Object.defineProperty(sneakyVisible, String(playerIdx), {
        enumerable: true,
        configurable: true,
        get: (): boolean => {
          visPlayerCalls++;
          return visPlayerCalls === 1 ? true : false;
        },
      });

      let topVisibleCalls = 0;
      let topExploredCalls = 0;
      let toctouFovFloor: DungeonFloor = cloneWithGetter(base, 'visible', () => {
        topVisibleCalls++;
        return sneakyVisible;
      });
      toctouFovFloor = cloneWithGetter(toctouFovFloor, 'explored', () => {
        topExploredCalls++;
        return brokenExplored;
      });

      const resVis = validateDungeonFloor(toctouFovFloor);
      expect(resVis.ok).toBe(false);
      expect(
        resVis.errors.some((e) => e.includes('visible tile(s) are not marked explored')),
        `visible[playerIdx] TOCTOU flip must be blocked, got: ${resVis.errors.join(' | ')}`,
      ).toBe(true);
      expect(topVisibleCalls).toBe(1);
      expect(topExploredCalls).toBe(1);
      expect(visPlayerCalls).toBe(1);

      // Case B: unrevealed secret room chamber tile flips explored[tIdx] (and visible[tIdx]) true -> false
      // between Step 8 loop #1 (mismatch check) and Step 8 loop #2 (secret-room leak check)!
      const secretRows = [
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
      const secretBaseRooms: readonly Room[] = [
        { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
        { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
      ];
      const secretNode: SecretRoomNode = {
        id: 'secret_fov_1',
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
      const secretFloor = buildFloorFromAscii(
        secretRows,
        { x: 2, y: 2 },
        { x: 3, y: 7 },
        secretBaseRooms,
        { secretRooms: [secretNode] },
      );
      expect(validateDungeonFloor(secretFloor).ok).toBe(true);

      const chamberIdx = 2 * secretFloor.width + 6; // (6, 2) inside unrevealed secret chamber
      let secretExpCalls = 0;
      const sneakySecretExplored = secretFloor.explored.slice();
      Object.defineProperty(sneakySecretExplored, String(chamberIdx), {
        enumerable: true,
        configurable: true,
        get: (): boolean => {
          secretExpCalls++;
          // Read #1 (Step 8 mismatch loop) returns true; Read #2 (Step 8 secret leak loop) flips to false!
          return secretExpCalls === 1 ? true : false;
        },
      });

      const resSecret = validateDungeonFloor({
        ...secretFloor,
        explored: sneakySecretExplored,
      });
      expect(resSecret.ok).toBe(false);
      expect(
        resSecret.errors.some(
          (e) =>
            e.includes('FOV inconsistency') &&
            e.includes('unrevealed secret room "secret_fov_1"'),
        ),
        `explored[chamberIdx] TOCTOU flip must be blocked, got: ${resSecret.errors.join(' | ')}`,
      ).toBe(true);
      expect(secretExpCalls).toBe(1);
    });
  });

  describe('3. Step 8 non-boolean FOV entry rejection (Bug 4)', () => {
    it('rejects non-boolean values (1, 0, "yes", "", null, undefined, NaN, {}, Symbol, Object.create(null), sparse holes) in visible', () => {
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );
      expect(validateDungeonFloor(base).ok).toBe(true);

      const corruptIdx = 0; // (0, 0) outer wall, not playerPos
      expect(corruptIdx).not.toBe(base.playerPos.y * base.width + base.playerPos.x);

      const badValues: ReadonlyArray<{ readonly label: string; readonly value: unknown }> = [
        { label: 'number 1', value: 1 },
        { label: 'number 0', value: 0 },
        { label: 'string "yes"', value: 'yes' },
        { label: 'empty string ""', value: '' },
        { label: 'null', value: null },
        { label: 'undefined', value: undefined },
        { label: 'NaN', value: Number.NaN },
        { label: 'plain object {}', value: {} },
        { label: 'Symbol("v")', value: Symbol('v') },
        { label: 'Object.create(null)', value: Object.create(null) },
      ];

      for (const { label, value } of badValues) {
        const badVisible: unknown[] = base.visible.slice();
        badVisible[corruptIdx] = value;

        let threw: unknown = null;
        let res: ReturnType<typeof validateDungeonFloor> | undefined;
        try {
          res = validateDungeonFloor({
            ...base,
            visible: badVisible as readonly boolean[],
          });
        } catch (err) {
          threw = err;
        }

        expect(threw, `visible[0]=${label} must not throw`).toBeNull();
        expect(res?.ok, `visible[0]=${label} must fail Step 8`).toBe(false);
        expect(
          res?.errors.some(
            (e) =>
              e.includes('visible') &&
              e.includes('non-boolean') &&
              e.includes('index 0') &&
              e.includes('(0, 0)'),
          ),
          `visible[0]=${label} expected non-boolean visible error at index 0 (0, 0), got: ${res?.errors.join(' | ') ?? ''}`,
        ).toBe(true);
      }

      // Sparse hole via `new Array(n)` with only playerPos marked true and explored all true
      const total = base.width * base.height;
      const sparseVisible = new Array<boolean>(total);
      sparseVisible[base.playerPos.y * base.width + base.playerPos.x] = true;
      const allTrueExplored = new Array<boolean>(total).fill(true);

      const sparseRes = validateDungeonFloor({
        ...base,
        visible: sparseVisible,
        explored: allTrueExplored,
      });
      expect(sparseRes.ok).toBe(false);
      expect(
        sparseRes.errors.some(
          (e) =>
            e.includes('visible') &&
            e.includes(`${total - 1} non-boolean`) &&
            e.includes('index 0'),
        ),
        `sparse visible expected ${total - 1} non-boolean error, got: ${sparseRes.errors.join(' | ')}`,
      ).toBe(true);
    });

    it('rejects non-boolean values (1, 0, "corrupt", "", null, undefined, NaN, {}, Symbol, Object.create(null), sparse holes) in explored', () => {
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );
      expect(validateDungeonFloor(base).ok).toBe(true);

      // Pick a tile where visible[idx] === false so `visible[i] === true && explored[i] !== true` would NOT catch it!
      const hiddenIdx = base.visible.findIndex((v) => v === false);
      expect(hiddenIdx).toBeGreaterThanOrEqual(0);
      const hx = hiddenIdx % base.width;
      const hy = Math.trunc(hiddenIdx / base.width);

      const badValues: ReadonlyArray<{ readonly label: string; readonly value: unknown }> = [
        { label: 'number 1', value: 1 },
        { label: 'number 0', value: 0 },
        { label: 'string "corrupt"', value: 'corrupt' },
        { label: 'empty string ""', value: '' },
        { label: 'null', value: null },
        { label: 'undefined', value: undefined },
        { label: 'NaN', value: Number.NaN },
        { label: 'plain object {}', value: {} },
        { label: 'Symbol("e")', value: Symbol('e') },
        { label: 'Object.create(null)', value: Object.create(null) },
      ];

      for (const { label, value } of badValues) {
        const badExplored: unknown[] = base.explored.slice();
        badExplored[hiddenIdx] = value;

        let threw: unknown = null;
        let res: ReturnType<typeof validateDungeonFloor> | undefined;
        try {
          res = validateDungeonFloor({
            ...base,
            explored: badExplored as readonly boolean[],
          });
        } catch (err) {
          threw = err;
        }

        expect(threw, `explored[${hiddenIdx}]=${label} must not throw`).toBeNull();
        expect(res?.ok, `explored[${hiddenIdx}]=${label} must fail Step 8`).toBe(false);
        expect(
          res?.errors.some(
            (e) =>
              e.includes('explored') &&
              e.includes('non-boolean') &&
              e.includes(`index ${hiddenIdx}`) &&
              e.includes(`(${hx}, ${hy})`),
          ),
          `explored[${hiddenIdx}]=${label} expected non-boolean explored error, got: ${res?.errors.join(' | ') ?? ''}`,
        ).toBe(true);
      }

      // Sparse hole via `new Array(n)` with ONLY visible tiles marked true and hidden tiles left as holes
      const total = base.width * base.height;
      const sparseExplored = new Array<boolean>(total);
      let holeCount = 0;
      for (let i = 0; i < total; i++) {
        if (base.visible[i] === true) {
          sparseExplored[i] = true;
        } else {
          holeCount++;
        }
      }
      expect(holeCount).toBeGreaterThan(0);

      const sparseRes = validateDungeonFloor({
        ...base,
        explored: sparseExplored,
      });
      expect(sparseRes.ok).toBe(false);
      expect(
        sparseRes.errors.some(
          (e) =>
            e.includes('explored') &&
            e.includes(`${holeCount} non-boolean`) &&
            e.includes(`index ${hiddenIdx}`),
        ),
        `sparse explored expected ${holeCount} non-boolean error, got: ${sparseRes.errors.join(' | ')}`,
      ).toBe(true);
    });

    it('reports exact count and first offending index/coords when both visible and explored have multiple non-boolean entries', () => {
      const base = buildFloorFromAscii(
        simpleRows,
        { x: 2, y: 2 },
        { x: 10, y: 2 },
        simpleRooms,
      );
      const visCorrupt: unknown[] = base.visible.slice();
      const expCorrupt: unknown[] = base.explored.slice();

      // Corrupt indices 3 (3, 0) and 15 (2, 1) in visible; indices 6 (6, 0), 7 (7, 0), 8 (8, 0) in explored
      visCorrupt[3] = 'yes';
      visCorrupt[15] = 1;
      expCorrupt[6] = null;
      expCorrupt[7] = 'corrupt';
      expCorrupt[8] = 0;

      const res = validateDungeonFloor({
        ...base,
        visible: visCorrupt as readonly boolean[],
        explored: expCorrupt as readonly boolean[],
      });
      expect(res.ok).toBe(false);
      expect(
        res.errors.some(
          (e) =>
            e.includes('visible contains 2 non-boolean') &&
            e.includes('index 3') &&
            e.includes('(3, 0)'),
        ),
        res.errors.join(' | '),
      ).toBe(true);
      expect(
        res.errors.some(
          (e) =>
            e.includes('explored contains 3 non-boolean') &&
            e.includes('index 6') &&
            e.includes('(6, 0)'),
        ),
        res.errors.join(' | '),
      ).toBe(true);
    });
  });

  describe('4. Recursive Proxy single-read verification across real generated F1..F5 floors', () => {
    function instrumentGridArrays(floor: DungeonFloor): {
      readonly instrumented: DungeonFloor;
      readonly topReads: Map<string, number>;
      readonly slotReads: Map<string, number>;
    } {
      const topReads = new Map<string, number>();
      const slotReads = new Map<string, number>();

      const wrapRecursive = <T extends object>(value: T, path: string): T =>
        new Proxy(value, {
          get(target, prop, receiver): unknown {
            if (typeof prop === 'string') {
              const key = `${path}.${prop}`;
              slotReads.set(key, (slotReads.get(key) ?? 0) + 1);
            }
            const out: unknown = Reflect.get(target, prop, receiver);
            if (typeof prop === 'string' && out !== null && typeof out === 'object') {
              return wrapRecursive(out, `${path}.${prop}`);
            }
            return out;
          },
        });

      const tilesProxy = wrapRecursive(floor.tiles, 'tiles');
      const visibleProxy = wrapRecursive(floor.visible, 'visible');
      const exploredProxy = wrapRecursive(floor.explored, 'explored');

      let instrumented: DungeonFloor = cloneWithGetter(floor, 'tiles', () => {
        topReads.set('tiles', (topReads.get('tiles') ?? 0) + 1);
        return tilesProxy;
      });
      instrumented = cloneWithGetter(instrumented, 'visible', () => {
        topReads.set('visible', (topReads.get('visible') ?? 0) + 1);
        return visibleProxy;
      });
      instrumented = cloneWithGetter(instrumented, 'explored', () => {
        topReads.set('explored', (topReads.get('explored') ?? 0) + 1);
        return exploredProxy;
      });

      return { instrumented, topReads, slotReads };
    }

    it('reads floor.tiles, floor.visible, floor.explored top-level getters, .length, and every [i] slot <= 1 time across F1..F5', () => {
      const seeds = [101, 2026, 7777] as const;

      for (const seed of seeds) {
        for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
          for (const useFloorProfile of [true, false] as const) {
            const rng = createRngCursor(
              createRngState(seed * 97 + floorIndex * 31 + (useFloorProfile ? 7 : 0)),
            );
            const floor = generateDungeonFloor(rng, {
              ...ALL_SIX_FLAGS,
              floorIndex,
              useFloorProfile,
            });

            const baselineRes = validateDungeonFloor(floor, {
              requireBossHall: useFloorProfile,
              requireTrapSafeVaultGuard: true,
            });
            expect(
              baselineRes.errors,
              `seed=${seed} F${floorIndex} profile=${String(useFloorProfile)} baseline failed`,
            ).toEqual([]);
            expect(baselineRes.ok).toBe(true);

            // Turn-0 strict validation
            const turn0Spy = instrumentGridArrays(floor);
            const turn0Res = validateDungeonFloor(turn0Spy.instrumented, {
              requireBossHall: useFloorProfile,
              requireTrapSafeVaultGuard: true,
            });
            expect(turn0Res.ok, turn0Res.errors.join(' | ')).toBe(true);
            expect(turn0Res.metrics).toEqual(baselineRes.metrics);

            for (const topKey of ['tiles', 'visible', 'explored'] as const) {
              expect(
                turn0Spy.topReads.get(topKey) ?? 0,
                `seed=${seed} F${floorIndex} Turn-0 floor.${topKey} top reads`,
              ).toBe(1);
              expect(
                turn0Spy.slotReads.get(`${topKey}.length`) ?? 0,
                `seed=${seed} F${floorIndex} Turn-0 ${topKey}.length reads`,
              ).toBeLessThanOrEqual(1);
            }

            const repeatedTurn0: string[] = [];
            for (const [key, count] of turn0Spy.slotReads.entries()) {
              if (count > 1) {
                repeatedTurn0.push(`${key}=${count}`);
              }
            }
            expect(
              repeatedTurn0.slice(0, 10),
              `seed=${seed} F${floorIndex} profile=${String(useFloorProfile)} Turn-0 repeated grid reads (total ${repeatedTurn0.length})`,
            ).toEqual([]);

            // Mid-run validation (allowPlayerOutsideSpawn: true)
            const midRunSpy = instrumentGridArrays(floor);
            const midRunRes = validateDungeonFloor(midRunSpy.instrumented, {
              allowPlayerOutsideSpawn: true,
              requireBossHall: useFloorProfile,
            });
            expect(midRunRes.ok, midRunRes.errors.join(' | ')).toBe(true);

            for (const topKey of ['tiles', 'visible', 'explored'] as const) {
              expect(
                midRunSpy.topReads.get(topKey) ?? 0,
                `seed=${seed} F${floorIndex} mid-run floor.${topKey} top reads`,
              ).toBe(1);
              expect(
                midRunSpy.slotReads.get(`${topKey}.length`) ?? 0,
                `seed=${seed} F${floorIndex} mid-run ${topKey}.length reads`,
              ).toBeLessThanOrEqual(1);
            }

            const repeatedMidRun: string[] = [];
            for (const [key, count] of midRunSpy.slotReads.entries()) {
              if (count > 1) {
                repeatedMidRun.push(`${key}=${count}`);
              }
            }
            expect(
              repeatedMidRun.slice(0, 10),
              `seed=${seed} F${floorIndex} profile=${String(useFloorProfile)} mid-run repeated grid reads (total ${repeatedMidRun.length})`,
            ).toEqual([]);
          }
        }
      }
    });
  });
});
