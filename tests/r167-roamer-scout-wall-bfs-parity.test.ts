import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import type { FogState } from '../src/render/coords';
import {
  resolveNearbyRoamerScout,
  type NearbyRoamerScoutInput,
  type RoamerScoutEncounterCandidate,
} from '../src/scenes/sceneHelpers';
import { createRun, type TileKind } from '../src/sim/index';

const WORKTREE_ROOT = path.resolve(__dirname, '..');

function makeTilesGrid(
  width: number,
  height: number,
  wallCoords: ReadonlyArray<readonly [number, number]> = [],
  overrides: ReadonlyArray<readonly [number, number, string]> = [],
): TileKind[] {
  const tiles = new Array<TileKind>(width * height).fill('floor');
  for (const [wx, wy] of wallCoords) {
    if (wx >= 0 && wx < width && wy >= 0 && wy < height) {
      tiles[wy * width + wx] = 'wall';
    }
  }
  for (const [ox, oy, kind] of overrides) {
    if (ox >= 0 && ox < width && oy >= 0 && oy < height) {
      tiles[oy * width + ox] = kind as TileKind;
    }
  }
  return tiles;
}

function makeAllVisible(width: number, height: number): boolean[] {
  return new Array<boolean>(width * height).fill(true);
}

function makeVisibleFog(
  width: number,
  height: number,
  coords: ReadonlyArray<readonly [number, number]>,
): FogState[] {
  const fog = new Array<FogState>(width * height).fill('hidden');
  for (const [x, y] of coords) {
    if (x >= 0 && x < width && y >= 0 && y < height) {
      fog[y * width + x] = 'visible';
    }
  }
  return fog;
}

function makeRoamer(
  overrides: Partial<RoamerScoutEncounterCandidate> = {},
): RoamerScoutEncounterCandidate {
  return {
    id: 'enc_roamer_1',
    speciesId: 'echo_knell',
    pos: { x: 7, y: 5 },
    tier: 'common',
    aiState: 'idle',
    resolved: false,
    ...overrides,
  };
}

function makeScoutInput(
  overrides: Partial<NearbyRoamerScoutInput> = {},
): NearbyRoamerScoutInput {
  const width = overrides.width ?? 16;
  const height = overrides.height ?? 16;
  const needsDefaultVisible =
    !('visible' in overrides) && !('fog' in overrides) && !('isTileVisible' in overrides);
  return {
    phase: 'explore',
    modalOpen: false,
    playerPos: { x: 5, y: 5 },
    width,
    height,
    ...(needsDefaultVisible ? { visible: makeAllVisible(width, height) } : {}),
    encounters: [makeRoamer()],
    party: {
      activeIndex: 0,
      members: [
        { speciesId: 'echo_eave', element: 'metal', hp: 60 },
        { speciesId: 'corrode_moss', element: 'wood', hp: 65 },
        { speciesId: 'ember_candle', element: 'fire', hp: 55 },
      ],
    },
    codex: { discoveredSpeciesIds: ['echo_knell', 'seal_inscribe', 'corrode_moss'] },
    content: CONTENT_PACK,
    ...overrides,
  };
}

describe('[Wave R167-Scout] Wall-separated roamer scout BFS parity & honest walkable distance', () => {
  it('suppresses wall-separated visible roamers across solid dividing walls, diagonal pinches, and long detours', () => {
    const width = 16;
    const height = 16;

    // 1. Solid vertical dividing wall at x=6 (y=0..15): player (5,5), visible roamer (7,5), directDist=2
    const solidWall: Array<readonly [number, number]> = [];
    for (let y = 0; y < height; y += 1) {
      solidWall.push([6, y]);
    }
    const solidWallTiles = makeTilesGrid(width, height, solidWall);
    const blockedStraight = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        playerPos: { x: 5, y: 5 },
        tiles: solidWallTiles,
        encounters: [makeRoamer({ id: 'enc_solid', pos: { x: 7, y: 5 }, aiState: 'chasing' })],
      }),
    );
    expect(blockedStraight).toBeNull();

    // 2. Diagonal sightline across solid wall: player (5,5), roamer (7,6), directDist=3, visible=true
    const blockedDiagSight = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        playerPos: { x: 5, y: 5 },
        tiles: solidWallTiles,
        encounters: [makeRoamer({ id: 'enc_diag_wall', pos: { x: 7, y: 6 }, aiState: 'chasing' })],
      }),
    );
    expect(blockedDiagSight).toBeNull();

    // 3. Minimal 2-wall diagonal pinch: walls at (6,5) and (5,6), roamer at (6,6) -> directDist=2, walkDist=6 > 2+2
    const pinchTiles = makeTilesGrid(width, height, [
      [6, 5],
      [5, 6],
    ]);
    const blockedPinch = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        playerPos: { x: 5, y: 5 },
        tiles: pinchTiles,
        encounters: [makeRoamer({ id: 'enc_pinch', pos: { x: 6, y: 6 }, aiState: 'chasing' })],
      }),
    );
    expect(blockedPinch).toBeNull();

    // 4. Long detour through far doorway at (6,1): wall x=6 for y=2..15, player (5,5), roamer (7,5) -> directDist=2, walkDist=10 > 2+2
    const longDetourWall: Array<readonly [number, number]> = [];
    for (let y = 2; y < height; y += 1) {
      longDetourWall.push([6, y]);
    }
    const longDetourTiles = makeTilesGrid(width, height, longDetourWall);
    const blockedLongDetour = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        playerPos: { x: 5, y: 5 },
        tiles: longDetourTiles,
        encounters: [makeRoamer({ id: 'enc_detour_10', pos: { x: 7, y: 5 }, aiState: 'chasing' })],
      }),
    );
    expect(blockedLongDetour).toBeNull();

    // 5. Exact detour tolerance boundary: directDist=2, walkDist=6 (> 2+2) suppressed vs walkDist=4 (<= 2+2) allowed
    // Player (5,5), roamer (7,5) -> wall at (6,5) only -> walkDist=4 (5,5->5,4->6,4->7,4->7,5) == 2+2 -> ALLOWED!
    const exactToleranceTiles = makeTilesGrid(width, height, [[6, 5]]);
    const allowedAtTolerance = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        playerPos: { x: 5, y: 5 },
        tiles: exactToleranceTiles,
        encounters: [makeRoamer({ id: 'enc_tol_4', pos: { x: 7, y: 5 } })],
      }),
    );
    expect(allowedAtTolerance).not.toBeNull();
    expect(allowedAtTolerance!.encounterId).toBe('enc_tol_4');
    expect(allowedAtTolerance!.distance).toBe(4);
  });

  it('prevents a wall-separated chasing roamer from stealing priority over a reachable roamer in the same room', () => {
    const width = 16;
    const height = 16;
    const solidWall: Array<readonly [number, number]> = [];
    for (let y = 0; y < height; y += 1) {
      solidWall.push([6, y]);
    }
    const tiles = makeTilesGrid(width, height, solidWall);

    // Wall-separated chasing roamer at directDist=2 (7,5) vs reachable idle roamer at directDist=4 (1,5)
    const scout = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        playerPos: { x: 5, y: 5 },
        tiles,
        encounters: [
          makeRoamer({
            id: 'enc_wall_chaser',
            speciesId: 'seal_inscribe',
            pos: { x: 7, y: 5 },
            tier: 'elite',
            aiState: 'chasing',
          }),
          makeRoamer({
            id: 'enc_room_idle',
            speciesId: 'corrode_moss',
            pos: { x: 1, y: 5 },
            tier: 'common',
            aiState: 'idle',
          }),
        ],
      }),
    );

    expect(scout).not.toBeNull();
    expect(scout!.encounterId).toBe('enc_room_idle');
    expect(scout!.speciesId).toBe('corrode_moss');
    expect(scout!.isChasing).toBe(false);
    expect(scout!.distance).toBe(4);

    // Between two reachable idle roamers, honest walkable distance decides priority:
    // Pillar-obstructed roamer (directDist=3, walkDist=5) loses to straight-path roamer (directDist=4, walkDist=4)
    const pillarTiles = makeTilesGrid(width, height, [[6, 5]]);
    const honestPriority = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        playerPos: { x: 5, y: 5 },
        tiles: pillarTiles,
        encounters: [
          makeRoamer({
            id: 'enc_pillar_5',
            speciesId: 'echo_knell',
            pos: { x: 8, y: 5 }, // directDist=3, walkDist=5
            aiState: 'idle',
          }),
          makeRoamer({
            id: 'enc_open_4',
            speciesId: 'corrode_moss',
            pos: { x: 1, y: 5 }, // directDist=4, walkDist=4
            aiState: 'idle',
          }),
        ],
      }),
    );
    expect(honestPriority).not.toBeNull();
    expect(honestPriority!.encounterId).toBe('enc_open_4');
    expect(honestPriority!.distance).toBe(4);
  });

  it('allows single-pillar detour (directDist=3, walkDist=5) and reports honest walkable distance across floor/corridor/stairs_down', () => {
    const width = 16;
    const height = 16;
    // Player (5,5), single pillar at (6,5), roamer at (8,5): directDist=3, walkDist=5 <= 3+2
    const pillarTiles = makeTilesGrid(
      width,
      height,
      [[6, 5]],
      [
        [5, 4, 'corridor'],
        [6, 4, 'corridor'],
        [7, 4, 'stairs_down'],
        [8, 5, 'corridor'],
      ],
    );

    const scout = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        playerPos: { x: 5, y: 5 },
        tiles: pillarTiles,
        encounters: [makeRoamer({ id: 'enc_pillar', pos: { x: 8, y: 5 } })],
      }),
    );

    expect(scout).not.toBeNull();
    expect(scout!.encounterId).toBe('enc_pillar');
    expect(scout!.distance).toBe(5);

    // Boundary maxRange=6 with single pillar: directDist=6 (11,5), walkDist=8 <= 6+2 -> allowed with distance=8
    const maxRangePillar = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        playerPos: { x: 5, y: 5 },
        tiles: pillarTiles,
        maxRange: 6,
        encounters: [makeRoamer({ id: 'enc_pillar_edge', pos: { x: 11, y: 5 } })],
      }),
    );
    expect(maxRangePillar).not.toBeNull();
    expect(maxRangePillar!.encounterId).toBe('enc_pillar_edge');
    expect(maxRangePillar!.distance).toBe(8);

    // Also works when visibility is provided via `isTileVisible` callback alongside `tiles` + `width` + `height`
    const viaCallback = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        playerPos: { x: 5, y: 5 },
        tiles: pillarTiles,
        visible: undefined,
        fog: undefined,
        isTileVisible: () => true,
        encounters: [makeRoamer({ id: 'enc_cb_pillar', pos: { x: 8, y: 5 } })],
      }),
    );
    expect(viaCallback).not.toBeNull();
    expect(viaCallback!.distance).toBe(5);

    // Also works with `fog` grid alongside `tiles`
    const viaFog = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        playerPos: { x: 5, y: 5 },
        tiles: pillarTiles,
        visible: undefined,
        fog: makeVisibleFog(width, height, [[8, 5]]),
        encounters: [makeRoamer({ id: 'enc_fog_pillar', pos: { x: 8, y: 5 } })],
      }),
    );
    expect(viaFog).not.toBeNull();
    expect(viaFog!.distance).toBe(5);
  });

  it('preserves 100% backwards compatibility when tiles is omitted', () => {
    const scoutWithoutTiles = resolveNearbyRoamerScout(
      makeScoutInput({
        width: 16,
        height: 16,
        playerPos: { x: 5, y: 5 },
        tiles: undefined,
        encounters: [
          makeRoamer({ id: 'enc_chaser', pos: { x: 7, y: 5 }, aiState: 'chasing' }),
          makeRoamer({ id: 'enc_other', pos: { x: 1, y: 5 }, aiState: 'idle' }),
        ],
      }),
    );
    expect(scoutWithoutTiles).not.toBeNull();
    expect(scoutWithoutTiles!.encounterId).toBe('enc_chaser');
    expect(scoutWithoutTiles!.distance).toBe(2);
  });

  it('verifies real createRun dungeon BFS parity and ExploreScene.ts source wiring', () => {
    const run = createRun(20261128, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
      trapMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      floorThemeMode: true,
    });
    const d = run.dungeon;
    const px = d.playerPos.x;
    const py = d.playerPos.y;

    // Build a realistic wall-separated pocket by carving a floor cell behind a solid stone wall
    // relative to the real createRun spawn room, plus placing a real reachable floor roamer in spawn room.
    const tilesCopy = [...d.tiles];
    // On seed 20261128, spawn is at (7,23); north wall is y=20 (`wall`). Carve an isolated floor pocket at (7,19)
    // surrounded on all 4 sides by walls so directDist=4 but completely unreachable behind the real room wall!
    const pocketX = px;
    const pocketY = py - 4;
    expect(pocketY).toBeGreaterThanOrEqual(2);
    tilesCopy[pocketY * d.width + pocketX] = 'floor';
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      tilesCopy[(pocketY + dy) * d.width + (pocketX + dx)] = 'wall';
    }
    const visibleCopy = [...d.visible];
    visibleCopy[pocketY * d.width + pocketX] = true;
    visibleCopy[py * d.width + (px + 2)] = true;

    // Wall-separated roamer alone -> suppressed (null)
    const blockedReal = resolveNearbyRoamerScout({
      phase: run.phase,
      modalOpen: false,
      playerPos: d.playerPos,
      encounters: [
        {
          id: 'enc_real_behind_wall',
          speciesId: 'seal_inscribe',
          pos: { x: pocketX, y: pocketY },
          tier: 'elite',
          aiState: 'chasing',
          resolved: false,
        },
      ],
      width: d.width,
      height: d.height,
      visible: visibleCopy,
      tiles: tilesCopy,
      party: run.party,
      codex: run.codex,
      content: CONTENT_PACK,
    });
    expect(blockedReal).toBeNull();

    // Wall-separated chaser + reachable spawn-room roamer -> selects spawn-room roamer!
    const mixedReal = resolveNearbyRoamerScout({
      phase: run.phase,
      modalOpen: false,
      playerPos: d.playerPos,
      encounters: [
        {
          id: 'enc_real_behind_wall',
          speciesId: 'seal_inscribe',
          pos: { x: pocketX, y: pocketY },
          tier: 'elite',
          aiState: 'chasing',
          resolved: false,
        },
        {
          id: 'enc_real_in_room',
          speciesId: 'echo_knell',
          pos: { x: px + 2, y: py },
          tier: 'common',
          aiState: 'idle',
          resolved: false,
        },
      ],
      width: d.width,
      height: d.height,
      visible: visibleCopy,
      tiles: tilesCopy,
      party: run.party,
      codex: run.codex,
      content: CONTENT_PACK,
    });
    expect(mixedReal).not.toBeNull();
    expect(mixedReal!.encounterId).toBe('enc_real_in_room');
    expect(mixedReal!.distance).toBe(2);

    // ExploreScene.ts source-wiring parity check: resolveCachedNearbyRoamerScout must pass `tiles`
    const exploreSrc = fs.readFileSync(
      path.join(WORKTREE_ROOT, 'src', 'scenes', 'ExploreScene.ts'),
      'utf8',
    );
    const fnStart = exploreSrc.indexOf('private resolveCachedNearbyRoamerScout(');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = exploreSrc.indexOf('private collectVisibleEncounterSprites(', fnStart);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = exploreSrc.slice(fnStart, fnEnd);
    expect(fnBody).toContain('resolveNearbyRoamerScout({');
    expect(fnBody).toMatch(/tiles:\s*this\.runState\.dungeon\.tiles/);
  });

  it('hardens against hostile tiles inputs (revoked Proxy, throwing getters, re-entrancy, sparse 1e7, invalid tile kinds, NaN/Infinity maxRange, 256 roamers < 5ms)', () => {
    const width = 16;
    const height = 16;
    const cleanTiles = makeTilesGrid(width, height);

    // 1. Revoked tiles Proxy -> fails closed (null, no throw)
    const revTiles = Proxy.revocable(cleanTiles, {});
    revTiles.revoke();
    expect(() =>
      resolveNearbyRoamerScout(makeScoutInput({ width, height, tiles: revTiles.proxy })),
    ).not.toThrow();
    expect(
      resolveNearbyRoamerScout(makeScoutInput({ width, height, tiles: revTiles.proxy })),
    ).toBeNull();

    // 2. Non-array tiles / mismatched length -> fails closed (null)
    expect(
      resolveNearbyRoamerScout(
        makeScoutInput({
          width,
          height,
          tiles: null as unknown as readonly TileKind[],
        }),
      ),
    ).toBeNull();
    expect(
      resolveNearbyRoamerScout(
        makeScoutInput({
          width,
          height,
          tiles: cleanTiles.slice(0, 10),
        }),
      ),
    ).toBeNull();

    // 3. Throwing element getter on tiles (both player tile and BFS neighbor tile) -> fails closed, never leaks lock
    const throwPlayerTiles = [...cleanTiles];
    Object.defineProperty(throwPlayerTiles, 5 * width + 5, {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('BOOM_player_tile');
      },
    });
    expect(
      resolveNearbyRoamerScout(makeScoutInput({ width, height, tiles: throwPlayerTiles })),
    ).toBeNull();

    const throwNeighborTiles = [...cleanTiles];
    Object.defineProperty(throwNeighborTiles, 5 * width + 6, {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('BOOM_neighbor_tile');
      },
    });
    expect(
      resolveNearbyRoamerScout(makeScoutInput({ width, height, tiles: throwNeighborTiles })),
    ).toBeNull();

    // Subsequent valid call MUST still work (BFS lock cleanly released in finally!)
    const afterThrow = resolveNearbyRoamerScout(makeScoutInput({ width, height, tiles: cleanTiles }));
    expect(afterThrow).not.toBeNull();
    expect(afterThrow!.distance).toBe(2);

    // 4. Re-entrant tiles Proxy: nested call inside tiles getter fails closed without clobbering outer BFS or infinite recursion
    let innerFromTilesResult: unknown = 'UNSET';
    let reenteredTiles = false;
    const reentrantTilesProxy = new Proxy(cleanTiles, {
      get(target, prop, receiver) {
        if (!reenteredTiles && prop === String(5 * width + 6)) {
          reenteredTiles = true;
          innerFromTilesResult = resolveNearbyRoamerScout(
            makeScoutInput({
              width,
              height,
              tiles: cleanTiles,
              encounters: [makeRoamer({ id: 'enc_nested', pos: { x: 6, y: 5 } })],
            }),
          );
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const outerTilesRes = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        tiles: reentrantTilesProxy,
        encounters: [makeRoamer({ id: 'enc_outer', pos: { x: 7, y: 5 } })],
      }),
    );
    expect(reenteredTiles).toBe(true);
    expect(innerFromTilesResult).toBeNull();
    expect(outerTilesRes).not.toBeNull();
    expect(outerTilesRes!.encounterId).toBe('enc_outer');
    expect(outerTilesRes!.distance).toBe(2);

    // 4b. Re-entrant encounter getter AFTER BFS has populated scratch buffers MUST NOT clobber outer scratch buffers
    let innerFromEncResult: unknown = 'UNSET';
    let reenteredEnc = false;
    const hostileEnc2 = Object.defineProperty(
      makeRoamer({ id: 'enc_second_closer', pos: { x: 6, y: 5 } }),
      'pos',
      {
        configurable: true,
        enumerable: true,
        get() {
          if (!reenteredEnc) {
            reenteredEnc = true;
            innerFromEncResult = resolveNearbyRoamerScout(
              makeScoutInput({
                width,
                height,
                playerPos: { x: 1, y: 1 },
                tiles: cleanTiles,
                encounters: [makeRoamer({ id: 'enc_clobber', pos: { x: 2, y: 1 } })],
              }),
            );
          }
          return { x: 6, y: 5 };
        },
      },
    );
    const outerEncRes = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        playerPos: { x: 5, y: 5 },
        tiles: cleanTiles,
        encounters: [
          makeRoamer({ id: 'enc_first_farther', pos: { x: 8, y: 5 } }),
          hostileEnc2,
        ],
      }),
    );
    expect(reenteredEnc).toBe(true);
    expect(innerFromEncResult).toBeNull();
    expect(outerEncRes).not.toBeNull();
    expect(outerEncRes!.encounterId).toBe('enc_second_closer');
    expect(outerEncRes!.distance).toBe(1);

    // 5. 1e7 sparse tiles array -> fails closed in < 10ms (both mismatched length and oversized dimensions)
    const sparseTiles = new Array<TileKind>(10_000_000);
    const sparseInput1 = makeScoutInput({ width, height, tiles: sparseTiles });
    const tSparse1 = performance.now();
    expect(resolveNearbyRoamerScout(sparseInput1)).toBeNull();
    expect(performance.now() - tSparse1).toBeLessThan(10);

    const sparseInput2 = makeScoutInput({
      width: 10_000,
      height: 1_000,
      visible: undefined,
      isTileVisible: () => true,
      tiles: sparseTiles,
    });
    const tSparse2 = performance.now();
    expect(resolveNearbyRoamerScout(sparseInput2)).toBeNull();
    expect(performance.now() - tSparse2).toBeLessThan(10);

    // 5b. In-size sparse tiles array with holes / non-string cells -> fails closed (null)
    const holeTiles = new Array<TileKind>(width * height);
    expect(resolveNearbyRoamerScout(makeScoutInput({ width, height, tiles: holeTiles }))).toBeNull();

    const holeNeighborTiles = [...cleanTiles];
    delete holeNeighborTiles[5 * width + 6];
    expect(
      resolveNearbyRoamerScout(makeScoutInput({ width, height, tiles: holeNeighborTiles })),
    ).toBeNull();

    const nonStringNeighborTiles: unknown[] = [...cleanTiles];
    nonStringNeighborTiles[5 * width + 6] = 42;
    expect(
      resolveNearbyRoamerScout(makeScoutInput({ width, height, tiles: nonStringNeighborTiles })),
    ).toBeNull();

    // 5c. maxRange = 0 works cleanly for same-tile roamer and skips neighbors
    const sameTileRes = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        playerPos: { x: 5, y: 5 },
        tiles: cleanTiles,
        maxRange: 0,
        encounters: [makeRoamer({ id: 'enc_zero', pos: { x: 5, y: 5 } })],
      }),
    );
    expect(sameTileRes).not.toBeNull();
    expect(sameTileRes!.distance).toBe(0);
    expect(
      resolveNearbyRoamerScout(
        makeScoutInput({
          width,
          height,
          playerPos: { x: 5, y: 5 },
          tiles: cleanTiles,
          maxRange: 0,
          encounters: [makeRoamer({ id: 'enc_one', pos: { x: 6, y: 5 } })],
        }),
      ),
    ).toBeNull();

    // 5d. Zero cross-call caching on mutable tiles array: mutating a doorway tile in-place reflects immediately
    const mutableWall: Array<readonly [number, number]> = [];
    for (let y = 0; y < height; y += 1) {
      if (y !== 5) mutableWall.push([6, y]);
    }
    const mutableTiles = makeTilesGrid(width, height, mutableWall);
    const mutableInput = makeScoutInput({
      width,
      height,
      playerPos: { x: 5, y: 5 },
      tiles: mutableTiles,
      encounters: [makeRoamer({ id: 'enc_mut', pos: { x: 7, y: 5 } })],
    });
    const openCall = resolveNearbyRoamerScout(mutableInput);
    expect(openCall).not.toBeNull();
    expect(openCall!.distance).toBe(2);
    mutableTiles[5 * width + 6] = 'wall';
    expect(resolveNearbyRoamerScout(mutableInput)).toBeNull();
    mutableTiles[5 * width + 6] = 'corridor';
    const reopenedCall = resolveNearbyRoamerScout(mutableInput);
    expect(reopenedCall).not.toBeNull();
    expect(reopenedCall!.distance).toBe(2);

    // 6. Non-walkable unknown tiles ('void', '', 'WALL') fail closed at dist=1 AND at playerPos
    for (const badKind of ['void', '', 'WALL'] as const) {
      const badTargetTiles = makeTilesGrid(width, height, [], [[6, 5, badKind]]);
      expect(
        resolveNearbyRoamerScout(
          makeScoutInput({
            width,
            height,
            playerPos: { x: 5, y: 5 },
            tiles: badTargetTiles,
            encounters: [makeRoamer({ id: `enc_${badKind}`, pos: { x: 6, y: 5 } })],
          }),
        ),
        `roamer on non-walkable tile "${badKind}" must be rejected`,
      ).toBeNull();

      const badPlayerTiles = makeTilesGrid(width, height, [], [[5, 5, badKind]]);
      expect(
        resolveNearbyRoamerScout(
          makeScoutInput({
            width,
            height,
            playerPos: { x: 5, y: 5 },
            tiles: badPlayerTiles,
            encounters: [makeRoamer({ id: `enc_p_${badKind}`, pos: { x: 6, y: 5 } })],
          }),
        ),
        `player on non-walkable tile "${badKind}" must fail closed`,
      ).toBeNull();
    }

    // 6b. Synthetic roamer placed on 'wall' BEHIND a dividing wall is still suppressed (null)
    const wallAndTargetWall: Array<readonly [number, number]> = [[8, 5]];
    for (let y = 0; y < height; y += 1) {
      wallAndTargetWall.push([6, y]);
    }
    expect(
      resolveNearbyRoamerScout(
        makeScoutInput({
          width,
          height,
          playerPos: { x: 5, y: 5 },
          tiles: makeTilesGrid(width, height, wallAndTargetWall),
          encounters: [makeRoamer({ id: 'enc_wall_behind_wall', pos: { x: 8, y: 5 } })],
        }),
      ),
    ).toBeNull();

    // 7. NaN / Infinity / huge maxRange handled safely
    const nanRange = resolveNearbyRoamerScout(
      makeScoutInput({ width, height, tiles: cleanTiles, maxRange: Number.NaN }),
    );
    expect(nanRange).not.toBeNull();
    expect(nanRange!.distance).toBe(2);

    const infRange = resolveNearbyRoamerScout(
      makeScoutInput({ width, height, tiles: cleanTiles, maxRange: Number.POSITIVE_INFINITY }),
    );
    expect(infRange).not.toBeNull();
    expect(infRange!.distance).toBe(2);

    // [1646d47f P1-2] Distant malformed/hole/throwing tile outside candidate 1-tile padded box MUST NOT
    // abort the scout and hide clean adjacent roamers (R169-5 parity with liveAdapter WALL_BFS_STEP_CTX).
    const distantNullTiles: unknown[] = [...cleanTiles];
    distantNullTiles[11 * width + 5] = null;
    const distantNullRes = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        playerPos: { x: 5, y: 5 },
        tiles: distantNullTiles,
        encounters: [makeRoamer({ id: 'enc_clean_east', pos: { x: 7, y: 5 } })],
      }),
    );
    expect(distantNullRes, 'distant null tile at (5,11) must not hide clean roamer at (7,5)').not.toBeNull();
    expect(distantNullRes!.encounterId).toBe('enc_clean_east');
    expect(distantNullRes!.distance).toBe(2);

    const distantHoleTiles = [...cleanTiles];
    delete distantHoleTiles[11 * width + 5];
    const distantHoleRes = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        playerPos: { x: 5, y: 5 },
        tiles: distantHoleTiles,
        encounters: [makeRoamer({ id: 'enc_clean_hole', pos: { x: 6, y: 5 } })],
      }),
    );
    expect(distantHoleRes, 'distant sparse hole at (5,11) must not hide clean adjacent roamer').not.toBeNull();
    expect(distantHoleRes!.distance).toBe(1);

    const distantNumTiles: unknown[] = [...cleanTiles];
    distantNumTiles[5 * width + 0] = 42;
    const distantNumRes = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        playerPos: { x: 5, y: 5 },
        tiles: distantNumTiles,
        encounters: [makeRoamer({ id: 'enc_clean_west_mal', pos: { x: 6, y: 5 } })],
      }),
    );
    expect(distantNumRes, 'distant non-string tile at (0,5) must not hide clean east roamer').not.toBeNull();
    expect(distantNumRes!.distance).toBe(1);

    const distantThrowTiles = [...cleanTiles];
    Object.defineProperty(distantThrowTiles, 11 * width + 5, {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('BOOM_distant_tile');
      },
    });
    const distantThrowRes = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        playerPos: { x: 5, y: 5 },
        tiles: distantThrowTiles,
        encounters: [makeRoamer({ id: 'enc_clean_throw_far', pos: { x: 7, y: 5 } })],
      }),
    );
    expect(distantThrowRes, 'distant throwing tile must not hide clean roamer').not.toBeNull();
    expect(distantThrowRes!.distance).toBe(2);

    // Corrupted tile on an earlier behind-wall encounter skips ONLY that candidate, keeping later clean roamer
    const behindWallCorruptWalls: Array<readonly [number, number]> = [];
    for (let y = 0; y < height; y += 1) {
      behindWallCorruptWalls.push([8, y]);
    }
    const behindWallCorruptTiles: unknown[] = makeTilesGrid(width, height, behindWallCorruptWalls);
    behindWallCorruptTiles[5 * width + 10] = null;
    const behindWallCorruptRes = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height,
        playerPos: { x: 5, y: 5 },
        tiles: behindWallCorruptTiles,
        encounters: [
          makeRoamer({ id: 'enc_corrupt_behind_wall', pos: { x: 10, y: 5 } }),
          makeRoamer({ id: 'enc_clean_after_corrupt', pos: { x: 6, y: 5 } }),
        ],
      }),
    );
    expect(
      behindWallCorruptRes,
      'corrupted tile on behind-wall encounter #1 must not hide clean encounter #2',
    ).not.toBeNull();
    expect(behindWallCorruptRes!.encounterId).toBe('enc_clean_after_corrupt');
    expect(behindWallCorruptRes!.distance).toBe(1);

    // [1646d47f P2-1] Position-independent 64x64 BFS capacity (4096 cells) + optional height inference
    const bigTiles = makeTilesGrid(64, 64);
    const bigVisible = makeAllVisible(64, 64);
    const cornerBigRes = resolveNearbyRoamerScout(
      makeScoutInput({
        width: 64,
        height: 64,
        playerPos: { x: 2, y: 2 },
        tiles: bigTiles,
        visible: bigVisible,
        maxRange: 22,
        encounters: [makeRoamer({ id: 'enc_big_corner', pos: { x: 3, y: 2 } })],
      }),
    );
    const centerBigRes = resolveNearbyRoamerScout(
      makeScoutInput({
        width: 64,
        height: 64,
        playerPos: { x: 32, y: 32 },
        tiles: bigTiles,
        visible: bigVisible,
        maxRange: 22,
        encounters: [makeRoamer({ id: 'enc_big_center', pos: { x: 33, y: 32 } })],
      }),
    );
    const centerHugeRangeRes = resolveNearbyRoamerScout(
      makeScoutInput({
        width: 64,
        height: 64,
        playerPos: { x: 32, y: 32 },
        tiles: bigTiles,
        visible: bigVisible,
        maxRange: 1000,
        encounters: [makeRoamer({ id: 'enc_big_huge_range', pos: { x: 34, y: 32 } })],
      }),
    );
    expect(cornerBigRes?.distance).toBe(1);
    expect(centerBigRes?.distance).toBe(1);
    expect(centerHugeRangeRes?.distance).toBe(2);

    // Truly oversized grid (65x65 = 4225 > 4096) still fails closed safely
    expect(
      resolveNearbyRoamerScout(
        makeScoutInput({
          width: 65,
          height: 65,
          playerPos: { x: 32, y: 32 },
          tiles: makeTilesGrid(65, 65),
          visible: makeAllVisible(65, 65),
          maxRange: 6,
          encounters: [makeRoamer({ id: 'enc_over_4096', pos: { x: 33, y: 32 } })],
        }),
      ),
    ).toBeNull();

    // Omitting optional height when tiles.length is evenly divisible by width infers tileGridHeight cleanly
    const inferredOpenRes = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height: undefined,
        playerPos: { x: 5, y: 5 },
        tiles: cleanTiles,
        visible: makeAllVisible(width, height),
        encounters: [makeRoamer({ id: 'enc_infer_open', pos: { x: 7, y: 5 } })],
      }),
    );
    expect(inferredOpenRes, 'omitted height with evenly divisible tiles must infer height').not.toBeNull();
    expect(inferredOpenRes!.distance).toBe(2);

    const inferredWallRes = resolveNearbyRoamerScout(
      makeScoutInput({
        width,
        height: undefined,
        playerPos: { x: 5, y: 5 },
        tiles: makeTilesGrid(width, height, behindWallCorruptWalls),
        visible: makeAllVisible(width, height),
        encounters: [makeRoamer({ id: 'enc_infer_wall', pos: { x: 9, y: 5 } })],
      }),
    );
    expect(inferredWallRes, 'omitted height still filters wall-separated roamers').toBeNull();

    // Non-divisible tiles length with omitted height still fails closed
    expect(
      resolveNearbyRoamerScout(
        makeScoutInput({
          width,
          height: undefined,
          playerPos: { x: 5, y: 5 },
          tiles: cleanTiles.slice(0, 250),
          visible: makeAllVisible(width, height),
          encounters: [makeRoamer({ id: 'enc_infer_bad_len', pos: { x: 7, y: 5 } })],
        }),
      ),
    ).toBeNull();

    // 8. 256 roamers performance check (< 5ms)
    const manyEncounters: RoamerScoutEncounterCandidate[] = [];
    for (let i = 0; i < 256; i += 1) {
      manyEncounters.push(
        makeRoamer({
          id: `enc_many_${i}`,
          pos: { x: 5 + ((i % 6) + 1), y: 5 + ((i >> 3) % 4) },
          aiState: i === 120 ? 'chasing' : 'idle',
        }),
      );
    }
    const pillar44x28 = makeTilesGrid(44, 28, [[6, 5]]);
    const visible44x28 = makeAllVisible(44, 28);
    const tPerf = performance.now();
    const perfRes = resolveNearbyRoamerScout(
      makeScoutInput({
        width: 44,
        height: 28,
        playerPos: { x: 5, y: 5 },
        tiles: pillar44x28,
        visible: visible44x28,
        encounters: manyEncounters,
      }),
    );
    const elapsedMs = performance.now() - tPerf;
    expect(elapsedMs).toBeLessThan(5);
    expect(perfRes).not.toBeNull();
  });

  it('keeps sceneHelpers.ts, ExploreScene.ts, and this test free of hard redlines and deep sim imports', () => {
    const anyRe = new RegExp(':\\s*a' + 'ny\\b|\\bas\\s+a' + 'ny\\b');
    const pragmaRe = new RegExp('@ts-ig' + 'nore|@ts-expect-er' + 'ror|eslint-dis' + 'able');
    const mathRandStr = 'Math.' + 'random';
    const bwHexRe = new RegExp('#FFF' + 'FFF|#000' + '000', 'i');
    const starGlyph = '\u2605';
    const rawSlang = '\u6389\u8840';
    const innerHtmlStr = 'inner' + 'HTML';

    for (const relPath of [
      'src/scenes/sceneHelpers.ts',
      'src/scenes/ExploreScene.ts',
      'tests/r167-roamer-scout-wall-bfs-parity.test.ts',
    ] as const) {
      const src = fs.readFileSync(path.join(WORKTREE_ROOT, relPath), 'utf8');
      expect(src, `${relPath} must have no explicit any`).not.toMatch(anyRe);
      expect(src, `${relPath} must have no suppression pragmas`).not.toMatch(pragmaRe);
      expect(src, `${relPath} must not call random`).not.toContain(mathRandStr);
      expect(src, `${relPath} must not use pure black/white hex`).not.toMatch(bwHexRe);
      expect(src, `${relPath} must not contain star glyph`).not.toContain(starGlyph);
      expect(src, `${relPath} must not contain raw hp-loss slang`).not.toContain(rawSlang);
      expect(src, `${relPath} must not use inner-html`).not.toContain(innerHtmlStr);
      expect(findForbiddenTerm(src), `${relPath} forbidden term`).toBeNull();

      if (relPath.startsWith('src/')) {
        const simImports = src.match(/from\s+['"]\.\.\/sim\/[^'"]+['"]/g) ?? [];
        for (const imp of simImports) {
          expect(imp, `${relPath} must only import from ../sim/index`).toBe("from '../sim/index'");
        }
      }
    }
  });
});
