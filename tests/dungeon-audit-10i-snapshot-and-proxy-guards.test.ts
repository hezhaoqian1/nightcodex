import { describe, expect, it } from 'vitest';
import {
  advanceEncounters,
  alertEncountersNear,
  computeVisible,
  findPath,
  generateDungeonFloor,
  markAltarUsed,
  markEliteTrialResolved,
  markEncounterResolved,
  markSanctuaryUsed,
  markShrineClaimed,
  markSecretRoomClaimed,
  markTrapDisarmed,
  markTrapTriggered,
  markVaultOpened,
  movePlayer,
  revealSecretRoom,
  updateFloorVisibility,
  validateDungeonFloor,
  type DungeonConfig,
  type DungeonFloor,
  type DungeonRng,
  type EncounterNode,
  type Point,
  type SecretRoomNode,
  type TileKind,
  type TrapNode,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

function makeRng(seed: number): DungeonRng {
  return createRngCursor(createRngState(seed));
}

function asFloor(value: unknown): DungeonFloor {
  return value as unknown as DungeonFloor;
}

function asConfig(value: unknown): DungeonConfig {
  return value as unknown as DungeonConfig;
}

function asTiles(value: unknown): readonly TileKind[] {
  return value as unknown as readonly TileKind[];
}

function asPoint(value: unknown): Point {
  return value as unknown as Point;
}

function makeGridFromAscii(rows: readonly string[]): {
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
      if (ch === '#') {
        tiles.push('wall');
      } else if (ch === '>') {
        tiles.push('stairs_down');
      } else if (ch === ',') {
        tiles.push('corridor');
      } else {
        tiles.push('floor');
      }
    }
  }
  return { width, height, tiles };
}

function makeFloorFromAscii(
  rows: readonly string[],
  playerPos: Point,
  overrides: Partial<DungeonFloor> = {},
): DungeonFloor {
  const { width, height, tiles } = makeGridFromAscii(rows);
  const visionRadius = overrides.visionRadius ?? 7;
  const visible =
    overrides.visible ??
    computeVisible(width, height, tiles, playerPos, visionRadius);
  const explored = overrides.explored ?? visible.slice();
  return {
    width,
    height,
    floorIndex: overrides.floorIndex ?? 1,
    isBossFloor: overrides.isBossFloor ?? false,
    stairsUnlocked: overrides.stairsUnlocked ?? true,
    tiles,
    rooms: overrides.rooms ?? [],
    playerPos,
    stairsPos: overrides.stairsPos ?? { x: width - 2, y: height - 2 },
    encounters: overrides.encounters ?? [],
    shrines: overrides.shrines ?? [],
    ...(overrides.sanctuaries !== undefined
      ? { sanctuaries: overrides.sanctuaries }
      : {}),
    ...(overrides.vaults !== undefined ? { vaults: overrides.vaults } : {}),
    ...(overrides.altars !== undefined ? { altars: overrides.altars } : {}),
    ...(overrides.eliteTrials !== undefined
      ? { eliteTrials: overrides.eliteTrials }
      : {}),
    ...(overrides.traps !== undefined ? { traps: overrides.traps } : {}),
    ...(overrides.secretRooms !== undefined
      ? { secretRooms: overrides.secretRooms }
      : {}),
    visionRadius,
    visible,
    explored,
  };
}

interface GridReadCounts {
  width: number;
  height: number;
  tiles: number;
}

function instrumentGridProps(
  base: DungeonFloor,
  mode: 'count' | 'flip-on-2' | 'throw-on-2' = 'count',
): { readonly floor: DungeonFloor; readonly counts: GridReadCounts } {
  const counts: GridReadCounts = { width: 0, height: 0, tiles: 0 };
  const tracked: Record<string, unknown> = { ...base };

  const attach = <K extends 'width' | 'height' | 'tiles'>(
    prop: K,
    validVal: DungeonFloor[K],
    flippedVal: unknown,
  ): void => {
    Object.defineProperty(tracked, prop, {
      configurable: true,
      enumerable: true,
      get(): unknown {
        counts[prop] += 1;
        if (counts[prop] >= 2) {
          if (mode === 'throw-on-2') {
            throw new Error(`unexpected second read of floor.${prop}`);
          }
          if (mode === 'flip-on-2') {
            return flippedVal;
          }
        }
        return validVal;
      },
    });
  };

  attach('width', base.width, 999);
  attach('height', base.height, 999);
  attach('tiles', base.tiles, new Array<TileKind>(base.tiles.length).fill('wall'));

  return { floor: asFloor(tracked), counts };
}

function makeEncounter(
  overrides: Partial<EncounterNode> & {
    readonly id: string;
    readonly pos: Point;
  },
): EncounterNode {
  return {
    id: overrides.id,
    speciesId: overrides.speciesId ?? 'night_hound',
    pos: overrides.pos,
    tier: overrides.tier ?? 'common',
    aiState: overrides.aiState ?? 'idle',
    aggroRadius: overrides.aggroRadius ?? 6,
    resolved: overrides.resolved ?? false,
    ...(overrides.disengageGraceSteps !== undefined
      ? { disengageGraceSteps: overrides.disengageGraceSteps }
      : {}),
  };
}

describe('@mon-core [AUD-10I-3][P2] movement.ts single-snapshot grid guards', () => {
  const obstacleArenaRows = [
    '#########',
    '#.......#',
    '#.......#',
    '#.......#',
    '#.......#',
    '#.......#',
    '#########',
  ] as const;

  function makeObstacleFloor(): DungeonFloor {
    const trap: TrapNode = {
      id: 'trap-mid',
      pos: { x: 3, y: 2 },
      kind: 'spike_plate',
      triggered: false,
      disarmed: false,
      visible: true,
    };
    const secret: SecretRoomNode = {
      id: 'sec-1',
      crackedWallPos: { x: 4, y: 0 },
      pos: { x: 4, y: 4 },
      chamberTiles: [{ x: 4, y: 4 }],
      kind: 'relic_cache',
      revealed: true,
      claimed: false,
    };
    return makeFloorFromAscii(obstacleArenaRows, { x: 1, y: 2 }, {
      stairsPos: { x: 7, y: 5 },
      traps: [trap],
      shrines: [{ id: 'shrine-1', pos: { x: 4, y: 2 }, claimed: false }],
      sanctuaries: [{ id: 'sanc-1', pos: { x: 5, y: 2 }, used: false }],
      vaults: [{ id: 'vault-1', pos: { x: 3, y: 3 }, opened: false, alertRadius: 8 }],
      altars: [
        {
          id: 'altar-1',
          pos: { x: 4, y: 3 },
          kind: 'vitality_pact',
          used: false,
          hpCostPct: 15,
        },
      ],
      eliteTrials: [
        {
          id: 'trial-1',
          pos: { x: 5, y: 3 },
          kind: 'iron_gauntlet',
          rewardKind: 'rare_relic',
          resolved: false,
        },
      ],
      secretRooms: [secret],
      encounters: [
        makeEncounter({
          id: 'enc-blocker',
          pos: { x: 3, y: 1 },
          aiState: 'idle',
        }),
        makeEncounter({
          id: 'enc-target',
          pos: { x: 6, y: 2 },
          aiState: 'idle',
        }),
      ],
    });
  }

  it('findPath with avoidTraps + avoidStaticPois + avoidEncounters reads floor.width/height/tiles exactly once and resists read-#2 flip/throw', () => {
    const base = makeObstacleFloor();
    const from: Point = { x: 1, y: 2 };
    const to: Point = { x: 6, y: 2 };
    const opts = {
      avoidEncounters: true,
      ignoreEncounterId: 'enc-target',
      avoidTraps: true,
      avoidStaticPois: true,
    } as const;

    // Positive baseline: direct path crosses (3,2) trap when avoid flags are off;
    // with avoid flags on, path detours around active trap, POIs, and encounter.
    const directPath = findPath(base, from, to);
    expect(directPath).not.toBeNull();
    expect(directPath?.some((p) => p.x === 3 && p.y === 2)).toBe(true);

    const baselineAvoid = findPath(base, from, to, opts);
    expect(baselineAvoid).not.toBeNull();
    expect(baselineAvoid?.some((p) => p.x === 3 && p.y === 2)).toBe(false);
    expect(baselineAvoid?.some((p) => p.x === 4 && p.y === 2)).toBe(false);
    expect(baselineAvoid?.some((p) => p.x === 3 && p.y === 1)).toBe(false);

    // Count reads === 1
    const counted = instrumentGridProps(base, 'count');
    const countedPath = findPath(counted.floor, from, to, opts);
    expect(countedPath).toEqual(baselineAvoid);
    expect(counted.counts).toEqual({ width: 1, height: 1, tiles: 1 });

    // Flipping on read #2 must not corrupt result
    const flipped = instrumentGridProps(base, 'flip-on-2');
    const flippedPath = findPath(flipped.floor, from, to, opts);
    expect(flippedPath).toEqual(baselineAvoid);
    expect(flipped.counts).toEqual({ width: 1, height: 1, tiles: 1 });

    // Throwing on read #2 must not throw
    const throwing = instrumentGridProps(base, 'throw-on-2');
    let thrownPath: readonly Point[] | null = null;
    expect(() => {
      thrownPath = findPath(throwing.floor, from, to, opts);
    }).not.toThrow();
    expect(thrownPath).toEqual(baselineAvoid);
    expect(throwing.counts).toEqual({ width: 1, height: 1, tiles: 1 });
  });

  it('alertEncountersNear (via computeWalkDistances with active traps + active static POIs) reads floor.width/height/tiles exactly once and resists read-#2 flip/throw', () => {
    const base = makeObstacleFloor();
    const origin: Point = { x: 1, y: 2 };

    // Positive baseline: enc-target at (6,2) is reachable within maxWalkDistance=12 detouring around traps+POIs
    const baseline = alertEncountersNear(base, origin, 8, {
      maxWalkDistance: 14,
      avoidTraps: true,
      avoidStaticPois: true,
    });
    expect(baseline.alertedIds).toContain('enc-target');

    const counted = instrumentGridProps(base, 'count');
    const resCounted = alertEncountersNear(counted.floor, origin, 8, {
      maxWalkDistance: 14,
      avoidTraps: true,
      avoidStaticPois: true,
    });
    expect(resCounted.alertedIds).toEqual(baseline.alertedIds);
    expect(counted.counts).toEqual({ width: 1, height: 1, tiles: 1 });

    const flipped = instrumentGridProps(base, 'flip-on-2');
    const resFlipped = alertEncountersNear(flipped.floor, origin, 8, {
      maxWalkDistance: 14,
      avoidTraps: true,
      avoidStaticPois: true,
    });
    expect(resFlipped.alertedIds).toEqual(baseline.alertedIds);
    expect(resFlipped.floor.width).toBe(base.width);
    expect(resFlipped.floor.height).toBe(base.height);
    expect(resFlipped.floor.tiles).toBe(base.tiles);
    expect(flipped.counts).toEqual({ width: 1, height: 1, tiles: 1 });

    const throwing = instrumentGridProps(base, 'throw-on-2');
    let resThrowing: ReturnType<typeof alertEncountersNear> | undefined;
    expect(() => {
      resThrowing = alertEncountersNear(throwing.floor, origin, 8, {
        maxWalkDistance: 14,
        avoidTraps: true,
        avoidStaticPois: true,
      });
    }).not.toThrow();
    expect(resThrowing?.alertedIds).toEqual(baseline.alertedIds);
    expect(throwing.counts).toEqual({ width: 1, height: 1, tiles: 1 });
  });

  it('movePlayer and revealSecretRoom read floor.width/height/tiles exactly once and resist read-#2 flip/throw', () => {
    const moveRows = [
      '#####',
      '#..>#',
      '#...#',
      '#####',
    ] as const;
    const baseMove = makeFloorFromAscii(moveRows, { x: 1, y: 1 }, {
      stairsPos: { x: 3, y: 1 },
      encounters: [
        makeEncounter({ id: 'enc-south', pos: { x: 1, y: 2 } }),
      ],
    });

    // Normal step right onto floor
    const countedStep = instrumentGridProps(baseMove, 'count');
    const stepRes = movePlayer(countedStep.floor, 'right');
    expect(stepRes.moved).toBe(true);
    expect(stepRes.outcome).toBe('moved');
    expect(stepRes.floor.playerPos).toEqual({ x: 2, y: 1 });
    expect(countedStep.counts).toEqual({ width: 1, height: 1, tiles: 1 });

    // Throw on read #2 while stepping right onto stairs
    const stairsBase = makeFloorFromAscii(moveRows, { x: 2, y: 1 }, {
      stairsPos: { x: 3, y: 1 },
    });
    const throwingStairs = instrumentGridProps(stairsBase, 'throw-on-2');
    let stairsRes: ReturnType<typeof movePlayer> | undefined;
    expect(() => {
      stairsRes = movePlayer(throwingStairs.floor, 'right');
    }).not.toThrow();
    expect(stairsRes?.moved).toBe(true);
    expect(stairsRes?.outcome).toBe('stairs');
    expect(stairsRes?.floor.width).toBe(stairsBase.width);
    expect(throwingStairs.counts).toEqual({ width: 1, height: 1, tiles: 1 });

    // Blocked by wall + bump-to-engage encounter
    const countedWall = instrumentGridProps(baseMove, 'throw-on-2');
    expect(movePlayer(countedWall.floor, 'up').outcome).toBe('blocked');
    expect(countedWall.counts).toEqual({ width: 1, height: 1, tiles: 1 });

    const countedBump = instrumentGridProps(baseMove, 'throw-on-2');
    const bumpRes = movePlayer(countedBump.floor, 'down');
    expect(bumpRes.outcome).toBe('encounter');
    expect(bumpRes.encounterId).toBe('enc-south');
    expect(countedBump.counts).toEqual({ width: 1, height: 1, tiles: 1 });

    // revealSecretRoom by id & by crackedWallPos
    const secretRows = [
      '#######',
      '#..#..#',
      '#..#..#',
      '#######',
    ] as const;
    const baseSecret = makeFloorFromAscii(secretRows, { x: 1, y: 1 }, {
      secretRooms: [
        {
          id: 'secret-1',
          crackedWallPos: { x: 3, y: 1 },
          pos: { x: 5, y: 1 },
          chamberTiles: [
            { x: 4, y: 1 },
            { x: 5, y: 1 },
            { x: 4, y: 2 },
            { x: 5, y: 2 },
          ],
          kind: 'relic_cache',
          revealed: false,
          claimed: false,
        },
      ],
    });

    const countedSecretById = instrumentGridProps(baseSecret, 'throw-on-2');
    const revealedById = revealSecretRoom(countedSecretById.floor, 'secret-1');
    expect(revealedById.revealed).toBe(true);
    expect(revealedById.floor.tiles[1 * baseSecret.width + 3]).toBe('floor');
    expect(countedSecretById.counts).toEqual({ width: 1, height: 1, tiles: 1 });

    const countedSecretByPos = instrumentGridProps(baseSecret, 'flip-on-2');
    const revealedByPos = revealSecretRoom(countedSecretByPos.floor, { x: 3, y: 1 });
    expect(revealedByPos.revealed).toBe(true);
    expect(revealedByPos.floor.width).toBe(baseSecret.width);
    expect(countedSecretByPos.counts).toEqual({ width: 1, height: 1, tiles: 1 });
  });

  it('advanceEncounters reads floor.width/height/tiles exactly once across wakeup, chase around traps/POIs, leash de-aggro, and Pass-1 engagement', () => {
    // Case A: Idle wakeup + chasing encounter routing around active trap & active shrine
    const chaseBase = makeFloorFromAscii(obstacleArenaRows, { x: 1, y: 2 }, {
      stairsPos: { x: 7, y: 5 },
      traps: [
        {
          id: 'trap-1',
          pos: { x: 3, y: 2 },
          kind: 'spike_plate',
          triggered: false,
          disarmed: false,
          visible: true,
        },
      ],
      shrines: [{ id: 'shrine-1', pos: { x: 4, y: 2 }, claimed: false }],
      encounters: [
        makeEncounter({
          id: 'enc-idle-wake',
          pos: { x: 1, y: 4 },
          aiState: 'idle',
          aggroRadius: 5,
        }),
        makeEncounter({
          id: 'enc-chaser',
          pos: { x: 5, y: 2 },
          aiState: 'chasing',
          aggroRadius: 6,
        }),
      ],
    });

    const baselineChase = advanceEncounters(chaseBase);
    expect(baselineChase.movedEncounters.length).toBeGreaterThanOrEqual(1);
    expect(
      baselineChase.floor.encounters.find((e) => e.id === 'enc-idle-wake')
        ?.aiState,
    ).toBe('chasing');

    const countedChase = instrumentGridProps(chaseBase, 'count');
    const chaseCountedRes = advanceEncounters(countedChase.floor);
    expect(chaseCountedRes.movedEncounters).toEqual(baselineChase.movedEncounters);
    expect(countedChase.counts).toEqual({ width: 1, height: 1, tiles: 1 });

    const throwingChase = instrumentGridProps(chaseBase, 'throw-on-2');
    let chaseThrowRes: ReturnType<typeof advanceEncounters> | undefined;
    expect(() => {
      chaseThrowRes = advanceEncounters(throwingChase.floor);
    }).not.toThrow();
    expect(chaseThrowRes?.movedEncounters).toEqual(baselineChase.movedEncounters);
    expect(throwingChase.counts).toEqual({ width: 1, height: 1, tiles: 1 });

    // Case B: Leash de-aggro around solid wall (triggers fullLos + leashPath)
    const leashRows = [
      '#####################',
      '#.........#.........#',
      '#.........#.........#',
      '#####################',
    ] as const;
    const leashBase = makeFloorFromAscii(leashRows, { x: 1, y: 1 }, {
      stairsPos: { x: 2, y: 2 },
      encounters: [
        makeEncounter({
          id: 'enc-far',
          pos: { x: 19, y: 1 },
          aiState: 'chasing',
          aggroRadius: 5,
        }),
      ],
    });
    const throwingLeash = instrumentGridProps(leashBase, 'throw-on-2');
    const leashRes = advanceEncounters(throwingLeash.floor);
    expect(leashRes.floor.encounters[0]?.aiState).toBe('idle');
    expect(throwingLeash.counts).toEqual({ width: 1, height: 1, tiles: 1 });

    // Case C: Pass-1 immediate engagement (adjacent chasing encounter)
    const engageBase = makeFloorFromAscii(obstacleArenaRows, { x: 1, y: 2 }, {
      encounters: [
        makeEncounter({
          id: 'enc-adj',
          pos: { x: 2, y: 2 },
          aiState: 'chasing',
        }),
      ],
    });
    const throwingEngage = instrumentGridProps(engageBase, 'throw-on-2');
    const engageRes = advanceEncounters(throwingEngage.floor);
    expect(engageRes.triggeredEncounterId).toBe('enc-adj');
    expect(throwingEngage.counts).toEqual({ width: 1, height: 1, tiles: 1 });
  });

  it('movement.ts entry points fail closed without throwing on revoked Proxy floor', () => {
    const base = makeObstacleFloor();
    const pair = Proxy.revocable(base, {});
    pair.revoke();
    const revoked = pair.proxy;

    expect(() => findPath(revoked, { x: 1, y: 1 }, { x: 2, y: 1 })).not.toThrow();
    expect(findPath(revoked, { x: 1, y: 1 }, { x: 2, y: 1 })).toBeNull();

    expect(() => alertEncountersNear(revoked, { x: 1, y: 1 }, 5)).not.toThrow();
    expect(alertEncountersNear(revoked, { x: 1, y: 1 }, 5).alertedIds).toEqual([]);

    expect(() => movePlayer(revoked, 'right')).not.toThrow();
    expect(movePlayer(revoked, 'right').outcome).toBe('blocked');

    expect(() => revealSecretRoom(revoked, 'sec-1')).not.toThrow();
    expect(revealSecretRoom(revoked, 'sec-1').revealed).toBe(false);

    expect(() => advanceEncounters(revoked)).not.toThrow();
    expect(advanceEncounters(revoked).movedEncounters).toEqual([]);

    expect(() => markEncounterResolved(revoked, 'enc-blocker')).not.toThrow();
    expect(markEncounterResolved(revoked, 'enc-blocker')).toBe(revoked);

    expect(() => markTrapTriggered(revoked, 'trap-mid')).not.toThrow();
    expect(markTrapTriggered(revoked, 'trap-mid')).toBe(revoked);
  });
});

describe('@mon-core [AUD-10I-4][P2] Part A — generator.ts single-snapshot config guards', () => {
  it('reads config.visionRadius exactly once inside try/catch (immune to 5->5->NaN flipping TOCTOU and throwing getters)', () => {
    // Flipping getter: 5 -> 5 -> NaN (previously read 3x and wrote NaN into floor.visionRadius!)
    let flipReads = 0;
    const flippingConfig = {
      width: 28,
      height: 20,
      floorIndex: 1,
      useFloorProfile: false,
      get visionRadius(): number {
        flipReads += 1;
        return flipReads <= 2 ? 5 : Number.NaN;
      },
    };
    const flippedFloor = generateDungeonFloor(makeRng(20701), asConfig(flippingConfig));
    expect(flipReads).toBe(1);
    expect(flippedFloor.visionRadius).toBe(5);
    expect(Number.isFinite(flippedFloor.visionRadius)).toBe(true);
    expect(validateDungeonFloor(flippedFloor).ok).toBe(true);

    // Flipping getter: read #1 returns 4.8, read #2 throws
    let throwOn2Reads = 0;
    const throwOn2Config = {
      width: 28,
      height: 20,
      floorIndex: 2,
      useFloorProfile: true,
      get visionRadius(): number {
        throwOn2Reads += 1;
        if (throwOn2Reads >= 2) {
          throw new Error('unexpected second read of config.visionRadius');
        }
        return 4.8;
      },
    };
    const floorThrowOn2 = generateDungeonFloor(makeRng(20702), asConfig(throwOn2Config));
    expect(throwOn2Reads).toBe(1);
    expect(floorThrowOn2.visionRadius).toBe(4);
    expect(validateDungeonFloor(floorThrowOn2).ok).toBe(true);

    // Throwing visionRadius getter on read #1 fails closed to exact default/profile fallback
    for (const useFloorProfile of [false, true]) {
      for (const floorIndex of [1, 5]) {
        const baseline = generateDungeonFloor(makeRng(20710 + floorIndex), {
          width: 28,
          height: 20,
          floorIndex,
          useFloorProfile,
        });
        const throwingConfig = {
          width: 28,
          height: 20,
          floorIndex,
          useFloorProfile,
          get visionRadius(): number {
            throw new Error('boom-visionRadius');
          },
        };
        let generated: DungeonFloor | undefined;
        expect(() => {
          generated = generateDungeonFloor(
            makeRng(20710 + floorIndex),
            asConfig(throwingConfig),
          );
        }).not.toThrow();
        expect(generated).toEqual(baseline);
        expect(generated !== undefined && validateDungeonFloor(generated).ok).toBe(true);
      }
    }

    // Positive baseline: valid finite visionRadius values preserved and floored/clamped to >= 1
    expect(
      generateDungeonFloor(makeRng(20720), {
        width: 28,
        height: 20,
        visionRadius: 9.7,
      }).visionRadius,
    ).toBe(9);
    expect(
      generateDungeonFloor(makeRng(20720), {
        width: 28,
        height: 20,
        visionRadius: 0,
      }).visionRadius,
    ).toBe(1);
    expect(
      generateDungeonFloor(makeRng(20720), {
        width: 28,
        height: 20,
        visionRadius: Number.NaN,
      }).visionRadius,
    ).toBe(
      generateDungeonFloor(makeRng(20720), {
        width: 28,
        height: 20,
      }).visionRadius,
    );
  });

  it('snapshots all DungeonConfig fields once inside try/catch and survives throwing getters and revoked Proxy configs', () => {
    const configKeys = [
      'width',
      'height',
      'floorIndex',
      'visionRadius',
      'targetRooms',
      'isBossFloor',
      'includeSanctuary',
      'includeVault',
      'includeAltar',
      'includeEliteTrial',
      'includeTraps',
      'includeSecretRoom',
      'useFloorProfile',
      'speciesPool',
      'eliteSpeciesPool',
      'bossSpeciesId',
    ] as const;

    const baseValues: Record<(typeof configKeys)[number], unknown> = {
      width: 28,
      height: 20,
      floorIndex: 3,
      visionRadius: 6,
      targetRooms: 7,
      isBossFloor: true,
      includeSanctuary: true,
      includeVault: true,
      includeAltar: true,
      includeEliteTrial: true,
      includeTraps: true,
      includeSecretRoom: true,
      useFloorProfile: true,
      speciesPool: ['ember_hound', 'ash_moth'],
      eliteSpeciesPool: ['iron_warden'],
      bossSpeciesId: 'dusk_colossus',
    };

    // 1. Read-count === 1 for EVERY DungeonConfig property
    const readCounts: Record<string, number> = {};
    const trackedConfig: Record<string, unknown> = {};
    for (const key of configKeys) {
      readCounts[key] = 0;
      const val = baseValues[key];
      Object.defineProperty(trackedConfig, key, {
        configurable: true,
        enumerable: true,
        get(): unknown {
          readCounts[key] = (readCounts[key] ?? 0) + 1;
          return val;
        },
      });
    }
    const baseline = generateDungeonFloor(
      makeRng(20730),
      asConfig(baseValues),
    );
    const trackedFloor = generateDungeonFloor(
      makeRng(20730),
      asConfig(trackedConfig),
    );
    expect(trackedFloor).toEqual(baseline);
    for (const key of configKeys) {
      expect(readCounts[key], `config.${key} read count`).toBe(1);
    }

    // 2. Flipping targetRooms (7 -> 7 -> NaN) and bossSpeciesId ('dusk_colossus' -> 123)
    let trReads = 0;
    let bossIdReads = 0;
    const flippingExtra = {
      width: 28,
      height: 20,
      floorIndex: 3,
      isBossFloor: true,
      get targetRooms(): number {
        trReads += 1;
        return trReads <= 2 ? 7 : Number.NaN;
      },
      get bossSpeciesId(): unknown {
        bossIdReads += 1;
        return bossIdReads === 1 ? 'dusk_colossus' : 123;
      },
    };
    const flipExtraFloor = generateDungeonFloor(
      makeRng(20731),
      asConfig(flippingExtra),
    );
    expect(trReads).toBe(1);
    expect(bossIdReads).toBe(1);
    expect(
      flipExtraFloor.encounters.some(
        (e) => e.tier === 'boss' && e.speciesId === 'dusk_colossus',
      ),
    ).toBe(true);
    expect(validateDungeonFloor(flipExtraFloor).ok).toBe(true);

    // 3. Throwing getter on each config property individually never throws
    for (const key of configKeys) {
      const cfg: Record<string, unknown> = {
        width: 28,
        height: 20,
        floorIndex: 2,
      };
      Object.defineProperty(cfg, key, {
        configurable: true,
        enumerable: true,
        get(): unknown {
          throw new Error(`boom-config-${key}`);
        },
      });
      let floor: DungeonFloor | undefined;
      expect(() => {
        floor = generateDungeonFloor(makeRng(20740), asConfig(cfg));
      }, `throwing config.${key}`).not.toThrow();
      expect(
        floor !== undefined && validateDungeonFloor(floor).ok,
        `valid floor when config.${key} throws`,
      ).toBe(true);
    }

    // 4. Revoked Proxy config & hostile speciesPool Proxy never throw
    const revokedCfgPair = Proxy.revocable<DungeonConfig>({ width: 28, height: 20 }, {});
    revokedCfgPair.revoke();
    const defaultBaseline = generateDungeonFloor(makeRng(20750));
    let fromRevokedCfg: DungeonFloor | undefined;
    expect(() => {
      fromRevokedCfg = generateDungeonFloor(makeRng(20750), revokedCfgPair.proxy);
    }).not.toThrow();
    expect(fromRevokedCfg).toEqual(defaultBaseline);

    const throwingPool = new Proxy(['ember_hound'], {
      get(target, prop, receiver) {
        if (prop === 'length') {
          throw new Error('boom-speciesPool-length');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(() =>
      generateDungeonFloor(
        makeRng(20751),
        asConfig({ width: 28, height: 20, speciesPool: throwingPool }),
      ),
    ).not.toThrow();
  });
});

describe('@mon-core [AUD-10I-4][P2] Part B — fov.ts Proxy & single-snapshot guards', () => {
  const hallwayRows = [
    '#######',
    '#.....#',
    '#######',
  ] as const;

  it('computeVisible fails closed without throwing on revoked Proxy tiles, throwing tiles.length, throwing tiles[idx], and revoked/throwing origin', () => {
    const { width, height, tiles } = makeGridFromAscii(hallwayRows);
    const total = width * height;

    // Positive baseline
    const baseline = computeVisible(width, height, tiles, { x: 1, y: 1 }, 5);
    expect(baseline.length).toBe(total);
    expect(baseline[1 * width + 1]).toBe(true);
    expect(baseline[1 * width + 5]).toBe(true);

    // Revoked Proxy tiles -> does not throw, returns []
    const revokedTilesPair = Proxy.revocable(tiles.slice(), {});
    revokedTilesPair.revoke();
    expect(() =>
      computeVisible(width, height, revokedTilesPair.proxy, { x: 1, y: 1 }, 5),
    ).not.toThrow();
    expect(
      computeVisible(width, height, revokedTilesPair.proxy, { x: 1, y: 1 }, 5),
    ).toEqual([]);

    // Proxy tiles throwing on .length -> does not throw, returns []
    const throwingLenTiles = new Proxy(tiles.slice(), {
      get(target, prop, receiver) {
        if (prop === 'length') {
          throw new Error('boom-tiles-length');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(() =>
      computeVisible(width, height, throwingLenTiles, { x: 1, y: 1 }, 5),
    ).not.toThrow();
    expect(
      computeVisible(width, height, throwingLenTiles, { x: 1, y: 1 }, 5),
    ).toEqual([]);

    // Proxy tiles throwing on element index access -> treats tile as opaque wall without throwing
    const wallAt3 = tiles.slice();
    wallAt3[1 * width + 3] = 'wall';
    const expectedWallMask = computeVisible(width, height, wallAt3, { x: 1, y: 1 }, 5);
    const throwingElemTiles = new Proxy(tiles.slice(), {
      get(target, prop, receiver) {
        if (prop === String(1 * width + 3)) {
          throw new Error('boom-tile-index');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(() =>
      computeVisible(width, height, throwingElemTiles, { x: 1, y: 1 }, 5),
    ).not.toThrow();
    expect(
      computeVisible(width, height, throwingElemTiles, { x: 1, y: 1 }, 5),
    ).toEqual(expectedWallMask);

    // Revoked Proxy origin -> does not throw, returns all-false boolean array of length total
    const revokedOriginPair = Proxy.revocable<Point>({ x: 1, y: 1 }, {});
    revokedOriginPair.revoke();
    let revokedOriginRes: boolean[] = [];
    expect(() => {
      revokedOriginRes = computeVisible(
        width,
        height,
        tiles,
        revokedOriginPair.proxy,
        5,
      );
    }).not.toThrow();
    expect(revokedOriginRes.length).toBe(total);
    expect(revokedOriginRes.every((v) => v === false)).toBe(true);

    // Throwing origin.x / origin.y -> does not throw, returns all-false boolean array of length total
    const throwingOriginX = asPoint({
      get x(): number {
        throw new Error('boom-origin-x');
      },
      y: 1,
    });
    const throwingOriginRes = computeVisible(width, height, tiles, throwingOriginX, 5);
    expect(throwingOriginRes.length).toBe(total);
    expect(throwingOriginRes.every((v) => v === false)).toBe(true);

    // Invalid dimensions + revoked Proxy tiles -> returns [] without throwing
    expect(
      computeVisible(0, height, revokedTilesPair.proxy, { x: 1, y: 1 }, 5),
    ).toEqual([]);
  });

  it('updateFloorVisibility fails closed without throwing on revoked Proxy floor/tiles/explored and throwing getters', () => {
    const base = makeFloorFromAscii(hallwayRows, { x: 1, y: 1 }, { visionRadius: 5 });

    // 1. Revoked Proxy floor -> returns floor without throwing
    const revokedFloorPair = Proxy.revocable(base, {});
    revokedFloorPair.revoke();
    const revokedFloor = revokedFloorPair.proxy;
    expect(() => updateFloorVisibility(revokedFloor)).not.toThrow();
    expect(updateFloorVisibility(revokedFloor)).toBe(revokedFloor);

    // 2. Floor with revoked Proxy tiles -> returns floor without throwing
    const revokedTilesPair = Proxy.revocable(base.tiles.slice(), {});
    revokedTilesPair.revoke();
    const floorWithRevokedTiles = asFloor({
      ...base,
      tiles: asTiles(revokedTilesPair.proxy),
    });
    expect(() => updateFloorVisibility(floorWithRevokedTiles)).not.toThrow();
    expect(updateFloorVisibility(floorWithRevokedTiles)).toBe(floorWithRevokedTiles);

    // 3. Floor with Proxy tiles throwing on .length -> returns floor without throwing
    const throwingLenTiles = new Proxy(base.tiles.slice(), {
      get(target, prop, receiver) {
        if (prop === 'length') {
          throw new Error('boom-floor-tiles-length');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const floorWithThrowingLen = asFloor({
      ...base,
      tiles: asTiles(throwingLenTiles),
    });
    expect(() => updateFloorVisibility(floorWithThrowingLen)).not.toThrow();
    expect(updateFloorVisibility(floorWithThrowingLen)).toBe(floorWithThrowingLen);

    // 4. Throwing getter on width / height / tiles / playerPos / visionRadius -> returns floor safely
    for (const prop of [
      'width',
      'height',
      'tiles',
      'playerPos',
      'visionRadius',
    ] as const) {
      const broken: Record<string, unknown> = { ...base };
      Object.defineProperty(broken, prop, {
        configurable: true,
        enumerable: true,
        get(): unknown {
          throw new Error(`boom-floor-${prop}`);
        },
      });
      const brokenFloor = asFloor(broken);
      expect(() => updateFloorVisibility(brokenFloor), `throwing floor.${prop}`).not.toThrow();
      expect(updateFloorVisibility(brokenFloor), `return ref floor.${prop}`).toBe(brokenFloor);
    }

    // 5. Revoked Proxy explored / throwing explored.length / throwing explored[i] / throwing floor.explored / throwing floor.visible -> never throws
    const revokedExploredPair = Proxy.revocable(base.explored.slice(), {});
    revokedExploredPair.revoke();
    const floorWithRevokedExplored = asFloor({
      ...base,
      explored: revokedExploredPair.proxy,
    });
    expect(() => updateFloorVisibility(floorWithRevokedExplored)).not.toThrow();
    expect(updateFloorVisibility(floorWithRevokedExplored).visible).toEqual(base.visible);

    const throwingExploredLen = new Proxy(base.explored.slice(), {
      get(target, prop, receiver) {
        if (prop === 'length') {
          throw new Error('boom-explored-length');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(() =>
      updateFloorVisibility(asFloor({ ...base, explored: throwingExploredLen })),
    ).not.toThrow();

    const throwingExploredElem = new Proxy(base.explored.slice(), {
      get(target, prop, receiver) {
        if (prop === '0') {
          throw new Error('boom-explored-0');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(() =>
      updateFloorVisibility(asFloor({ ...base, explored: throwingExploredElem })),
    ).not.toThrow();

    const throwingExploredProp: Record<string, unknown> = { ...base };
    Object.defineProperty(throwingExploredProp, 'explored', {
      configurable: true,
      enumerable: true,
      get(): unknown {
        throw new Error('boom-floor-explored');
      },
    });
    expect(() => updateFloorVisibility(asFloor(throwingExploredProp))).not.toThrow();

    const throwingVisibleProp: Record<string, unknown> = { ...base };
    Object.defineProperty(throwingVisibleProp, 'visible', {
      configurable: true,
      enumerable: true,
      get(): unknown {
        throw new Error('boom-floor-visible');
      },
    });
    expect(() => updateFloorVisibility(asFloor(throwingVisibleProp))).not.toThrow();
  });

  it('updateFloorVisibility snapshots floor.width/height/tiles/playerPos/visionRadius/explored exactly once and preserves positive baseline', () => {
    const base = makeFloorFromAscii(hallwayRows, { x: 1, y: 1 }, {
      visionRadius: 5,
      explored: new Array<boolean>(21).fill(false),
    });
    const baseline = updateFloorVisibility(base);
    expect(baseline.visible[1 * base.width + 1]).toBe(true);
    expect(baseline.visible[1 * base.width + 5]).toBe(true);
    expect(baseline.explored).toEqual(baseline.visible);

    const props = [
      'width',
      'height',
      'tiles',
      'playerPos',
      'visionRadius',
      'explored',
    ] as const;
    const counts: Record<(typeof props)[number], number> = {
      width: 0,
      height: 0,
      tiles: 0,
      playerPos: 0,
      visionRadius: 0,
      explored: 0,
    };
    const tracked: Record<string, unknown> = { ...base };
    for (const prop of props) {
      const val = base[prop];
      Object.defineProperty(tracked, prop, {
        configurable: true,
        enumerable: true,
        get(): unknown {
          counts[prop] += 1;
          if (counts[prop] >= 2) {
            throw new Error(`unexpected second read of floor.${prop}`);
          }
          return val;
        },
      });
    }

    let updated: DungeonFloor | undefined;
    expect(() => {
      updated = updateFloorVisibility(asFloor(tracked));
    }).not.toThrow();
    expect(counts).toEqual({
      width: 1,
      height: 1,
      tiles: 1,
      playerPos: 1,
      visionRadius: 1,
      explored: 1,
    });
    expect(updated?.visible).toEqual(baseline.visible);
    expect(updated?.explored).toEqual(baseline.explored);
    expect(updated?.width).toBe(base.width);
    expect(updated?.height).toBe(base.height);
    expect(updated?.tiles).toBe(base.tiles);
  });
});

describe('@mon-core [AUD-10I-R2] movement.ts Red Team regression guards (Defects 1-5)', () => {
  const arenaRows = [
    '#########',
    '#.......#',
    '#.......#',
    '#.......#',
    '#.......#',
    '#########',
  ] as const;

  function withThrowingProp(
    base: DungeonFloor,
    prop: string,
    message = `boom-${prop}`,
  ): DungeonFloor {
    const obj: Record<string, unknown> = { ...base };
    Object.defineProperty(obj, prop, {
      configurable: true,
      enumerable: true,
      get(): unknown {
        throw new Error(message);
      },
    });
    return asFloor(obj);
  }

  it('[P1][Defect 1] advanceEncounters fails closed with zero state/event desync when cloneFloorSafe returns null across Pass 1 grace, Pass 1 idle-same-tile, and Pass 2 movement', () => {
    // Branch A: Pass 1 disengageGraceSteps === 1 && dist === 0
    const graceBase = makeFloorFromAscii(arenaRows, { x: 2, y: 2 }, {
      encounters: [
        makeEncounter({
          id: 'enc-grace-1',
          pos: { x: 2, y: 2 },
          aiState: 'idle',
          disengageGraceSteps: 1,
        }),
      ],
    });
    // Positive baseline: valid floor clears grace and triggers encounter
    const graceBaseline = advanceEncounters(graceBase);
    expect(graceBaseline.triggeredEncounterId).toBe('enc-grace-1');
    expect(graceBaseline.floor.encounters[0]?.aiState).toBe('chasing');
    expect(graceBaseline.floor.encounters[0]?.disengageGraceSteps).toBeUndefined();

    const graceHostile = withThrowingProp(graceBase, 'rooms');
    const graceRes = advanceEncounters(graceHostile);
    expect(graceRes.floor).toBe(graceHostile);
    expect(graceRes.movedEncounters).toEqual([]);
    expect(graceRes.triggeredEncounterId).toBeUndefined();

    // Branch B: Pass 1 idle && dist === 0
    const idleSameBase = makeFloorFromAscii(arenaRows, { x: 2, y: 2 }, {
      encounters: [
        makeEncounter({
          id: 'enc-idle-same',
          pos: { x: 2, y: 2 },
          aiState: 'idle',
          aggroRadius: 5,
        }),
      ],
    });
    const idleSameBaseline = advanceEncounters(idleSameBase);
    expect(idleSameBaseline.triggeredEncounterId).toBe('enc-idle-same');
    expect(idleSameBaseline.floor.encounters[0]?.aiState).toBe('chasing');

    const idleSameHostile = withThrowingProp(idleSameBase, 'rooms');
    const idleSameRes = advanceEncounters(idleSameHostile);
    expect(idleSameRes.floor).toBe(idleSameHostile);
    expect(idleSameRes.movedEncounters).toEqual([]);
    expect(idleSameRes.triggeredEncounterId).toBeUndefined();

    // Branch C: Pass 2 chasing movement
    const chaseBase = makeFloorFromAscii(arenaRows, { x: 1, y: 2 }, {
      encounters: [
        makeEncounter({
          id: 'enc-chaser',
          pos: { x: 5, y: 2 },
          aiState: 'chasing',
          aggroRadius: 6,
        }),
      ],
    });
    const chaseBaseline = advanceEncounters(chaseBase);
    expect(chaseBaseline.movedEncounters.length).toBe(1);

    const chaseHostile = withThrowingProp(chaseBase, 'rooms');
    const chaseRes = advanceEncounters(chaseHostile);
    expect(chaseRes.floor).toBe(chaseHostile);
    expect(chaseRes.movedEncounters).toEqual([]);
    expect(chaseRes.triggeredEncounterId).toBeUndefined();
  });

  it('[P1][Defect 2] discriminated tryReadProp prevents cloneFloorSafe from corrupting fields to undefined on throwing getters in movePlayer, alertEncountersNear, and advanceEncounters', () => {
    // 1. movePlayer with throwing floor.encounters -> fails closed (blocked, unchanged floor)
    const moveBase = makeFloorFromAscii(arenaRows, { x: 2, y: 2 });
    const moveThrowingEnc = withThrowingProp(moveBase, 'encounters');
    let moveRes: ReturnType<typeof movePlayer> | undefined;
    expect(() => {
      moveRes = movePlayer(moveThrowingEnc, 'right');
    }).not.toThrow();
    expect(moveRes?.moved).toBe(false);
    expect(moveRes?.outcome).toBe('blocked');
    expect(moveRes?.floor).toBe(moveThrowingEnc);

    // 2. alertEncountersNear with throwing floor.playerPos -> fails closed (alertedIds: [], unchanged floor)
    const alertBase = makeFloorFromAscii(arenaRows, { x: 1, y: 2 }, {
      encounters: [
        makeEncounter({
          id: 'enc-alertable',
          pos: { x: 4, y: 2 },
          aiState: 'idle',
        }),
      ],
    });
    expect(alertEncountersNear(alertBase, { x: 2, y: 2 }, 5).alertedIds).toEqual([
      'enc-alertable',
    ]);
    const alertThrowingPlayer = withThrowingProp(alertBase, 'playerPos');
    let alertRes: ReturnType<typeof alertEncountersNear> | undefined;
    expect(() => {
      alertRes = alertEncountersNear(alertThrowingPlayer, { x: 2, y: 2 }, 5);
    }).not.toThrow();
    expect(alertRes?.alertedIds).toEqual([]);
    expect(alertRes?.floor).toBe(alertThrowingPlayer);

    // 3. advanceEncounters with throwing visible / visionRadius / floorIndex / traps -> fails closed
    const advBase = makeFloorFromAscii(arenaRows, { x: 1, y: 2 }, {
      traps: [
        {
          id: 'trap-1',
          pos: { x: 6, y: 3 },
          kind: 'spike_plate',
          triggered: false,
          disarmed: false,
          visible: true,
        },
      ],
      encounters: [
        makeEncounter({
          id: 'enc-mover',
          pos: { x: 5, y: 2 },
          aiState: 'chasing',
          aggroRadius: 6,
        }),
      ],
    });
    expect(advanceEncounters(advBase).movedEncounters.length).toBe(1);

    for (const prop of ['visible', 'visionRadius', 'floorIndex', 'traps'] as const) {
      const broken = withThrowingProp(advBase, prop);
      let advRes: ReturnType<typeof advanceEncounters> | undefined;
      expect(() => {
        advRes = advanceEncounters(broken);
      }, `advanceEncounters throwing floor.${prop}`).not.toThrow();
      expect(advRes?.floor, `unchanged floor for throwing floor.${prop}`).toBe(broken);
      expect(advRes?.movedEncounters, `empty movedEncounters for throwing floor.${prop}`).toEqual([]);
      expect(advRes?.triggeredEncounterId, `no trigger for throwing floor.${prop}`).toBeUndefined();
    }
  });

  it('[P2][Defect 3] movePlayer survives revoked sub-array Proxies and throwing element getters across encounters and all 7 post-move POI scans', () => {
    const base = makeFloorFromAscii(arenaRows, { x: 2, y: 2 });

    // A. Encounters: revoked Proxy sub-array, Proxy throwing on [0], and element with throwing getters
    const revokedEncPair = Proxy.revocable<EncounterNode[]>([], {});
    revokedEncPair.revoke();
    expect(() =>
      movePlayer(asFloor({ ...base, encounters: revokedEncPair.proxy }), 'right'),
    ).not.toThrow();

    const throwingIndexEnc = new Proxy(
      [
        makeEncounter({ id: 'enc-0', pos: { x: 6, y: 3 } }),
        makeEncounter({ id: 'enc-target', pos: { x: 3, y: 2 } }),
      ],
      {
        get(target, prop, receiver) {
          if (prop === '0') {
            throw new Error('boom-enc-index-0');
          }
          return Reflect.get(target, prop, receiver);
        },
      },
    );
    let encIdxRes: ReturnType<typeof movePlayer> | undefined;
    expect(() => {
      encIdxRes = movePlayer(asFloor({ ...base, encounters: throwingIndexEnc }), 'right');
    }).not.toThrow();
    expect(encIdxRes?.outcome).toBe('encounter');
    expect(encIdxRes?.encounterId).toBe('enc-target');

    const hostileEncElem = {
      get id(): string {
        throw new Error('boom-enc-elem-id');
      },
      pos: { x: 3, y: 2 },
      resolved: false,
    };
    let encElemRes: ReturnType<typeof movePlayer> | undefined;
    expect(() => {
      encElemRes = movePlayer(
        asFloor({
          ...base,
          encounters: [
            hostileEncElem,
            makeEncounter({ id: 'enc-valid', pos: { x: 3, y: 2 } }),
          ],
        }),
        'right',
      );
    }).not.toThrow();
    expect(encElemRes?.outcome).toBe('encounter');
    expect(encElemRes?.encounterId).toBe('enc-valid');

    // B. All 7 post-move POI scans: revoked Proxy sub-array + throwing element before valid POI
    const poiCases: readonly {
      readonly key:
        | 'shrines'
        | 'sanctuaries'
        | 'vaults'
        | 'altars'
        | 'eliteTrials'
        | 'secretRooms'
        | 'traps';
      readonly expectedOutcome: string;
      readonly idField:
        | 'shrineId'
        | 'sanctuaryId'
        | 'vaultId'
        | 'altarId'
        | 'eliteTrialId'
        | 'secretRoomId'
        | 'trapId';
      readonly validItem: Record<string, unknown>;
      readonly expectedId: string;
    }[] = [
      {
        key: 'shrines',
        expectedOutcome: 'shrine',
        idField: 'shrineId',
        validItem: { id: 'shrine-ok', pos: { x: 3, y: 2 }, claimed: false },
        expectedId: 'shrine-ok',
      },
      {
        key: 'sanctuaries',
        expectedOutcome: 'sanctuary',
        idField: 'sanctuaryId',
        validItem: { id: 'sanc-ok', pos: { x: 3, y: 2 }, used: false },
        expectedId: 'sanc-ok',
      },
      {
        key: 'vaults',
        expectedOutcome: 'vault',
        idField: 'vaultId',
        validItem: { id: 'vault-ok', pos: { x: 3, y: 2 }, opened: false, alertRadius: 8 },
        expectedId: 'vault-ok',
      },
      {
        key: 'altars',
        expectedOutcome: 'altar',
        idField: 'altarId',
        validItem: {
          id: 'altar-ok',
          pos: { x: 3, y: 2 },
          kind: 'vitality_pact',
          used: false,
          hpCostPct: 15,
        },
        expectedId: 'altar-ok',
      },
      {
        key: 'eliteTrials',
        expectedOutcome: 'elite_trial',
        idField: 'eliteTrialId',
        validItem: {
          id: 'trial-ok',
          pos: { x: 3, y: 2 },
          kind: 'iron_gauntlet',
          rewardKind: 'rare_relic',
          resolved: false,
        },
        expectedId: 'trial-ok',
      },
      {
        key: 'secretRooms',
        expectedOutcome: 'secret',
        idField: 'secretRoomId',
        validItem: {
          id: 'secret-ok',
          crackedWallPos: { x: 3, y: 1 },
          pos: { x: 3, y: 2 },
          chamberTiles: [{ x: 3, y: 2 }],
          kind: 'relic_cache',
          revealed: true,
          claimed: false,
        },
        expectedId: 'secret-ok',
      },
      {
        key: 'traps',
        expectedOutcome: 'trap',
        idField: 'trapId',
        validItem: {
          id: 'trap-ok',
          pos: { x: 3, y: 2 },
          kind: 'spike_plate',
          triggered: false,
          disarmed: false,
          visible: true,
        },
        expectedId: 'trap-ok',
      },
    ];

    for (const tc of poiCases) {
      // 1. Revoked Proxy sub-array does not crash movePlayer
      const revokedPair = Proxy.revocable<unknown[]>([], {});
      revokedPair.revoke();
      let revRes: ReturnType<typeof movePlayer> | undefined;
      expect(() => {
        revRes = movePlayer(asFloor({ ...base, [tc.key]: revokedPair.proxy }), 'right');
      }, `revoked ${tc.key}`).not.toThrow();
      expect(revRes?.moved).toBe(true);
      expect(revRes?.outcome).toBe('moved');

      // 2. Hostile element with throwing getters skipped, valid sibling POI still detected
      const hostileElem = {
        get id(): string {
          throw new Error(`boom-${tc.key}-id`);
        },
        get pos(): Point {
          throw new Error(`boom-${tc.key}-pos`);
        },
      };
      const revokedElemPair = Proxy.revocable<Record<string, unknown>>({}, {});
      revokedElemPair.revoke();
      const throwingIdxProxy = new Proxy([hostileElem, revokedElemPair.proxy, tc.validItem], {
        get(target, prop, receiver) {
          if (prop === '0') {
            throw new Error(`boom-${tc.key}-idx-0`);
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      let poiRes: ReturnType<typeof movePlayer> | undefined;
      expect(() => {
        poiRes = movePlayer(asFloor({ ...base, [tc.key]: throwingIdxProxy }), 'right');
      }, `hostile elements in ${tc.key}`).not.toThrow();
      expect(poiRes?.moved).toBe(true);
      expect(poiRes?.outcome).toBe(tc.expectedOutcome);
      expect(poiRes?.[tc.idField]).toBe(tc.expectedId);
    }
  });

  it('[P2][Defect 4] all 9 mark* mutation helpers fail closed on throwing getters, revoked sub-arrays, throwing stairsUnlocked, and throwing clone spreads', () => {
    const base = makeFloorFromAscii(arenaRows, { x: 1, y: 1 }, {
      stairsUnlocked: false,
      encounters: [
        makeEncounter({ id: 'enc-1', pos: { x: 2, y: 1 }, tier: 'boss' }),
      ],
      shrines: [{ id: 'shrine-1', pos: { x: 2, y: 2 }, claimed: false }],
      sanctuaries: [{ id: 'sanc-1', pos: { x: 3, y: 2 }, used: false }],
      vaults: [{ id: 'vault-1', pos: { x: 4, y: 2 }, opened: false, alertRadius: 8 }],
      altars: [
        {
          id: 'altar-1',
          pos: { x: 5, y: 2 },
          kind: 'vitality_pact',
          used: false,
          hpCostPct: 15,
        },
      ],
      eliteTrials: [
        {
          id: 'trial-1',
          pos: { x: 6, y: 2 },
          kind: 'iron_gauntlet',
          rewardKind: 'rare_relic',
          resolved: false,
        },
      ],
      secretRooms: [
        {
          id: 'secret-1',
          crackedWallPos: { x: 3, y: 1 },
          pos: { x: 4, y: 1 },
          chamberTiles: [{ x: 4, y: 1 }],
          kind: 'relic_cache',
          revealed: true,
          claimed: false,
        },
      ],
      traps: [
        {
          id: 'trap-1',
          pos: { x: 5, y: 1 },
          kind: 'spike_plate',
          triggered: false,
          disarmed: false,
          visible: false,
        },
      ],
    });

    const markCases: readonly {
      readonly name: string;
      readonly key:
        | 'encounters'
        | 'shrines'
        | 'sanctuaries'
        | 'vaults'
        | 'altars'
        | 'eliteTrials'
        | 'secretRooms'
        | 'traps';
      readonly id: string;
      readonly fn: (floor: DungeonFloor, id: string) => DungeonFloor;
      readonly verifyUpdated: (floor: DungeonFloor) => boolean;
    }[] = [
      {
        name: 'markEncounterResolved',
        key: 'encounters',
        id: 'enc-1',
        fn: markEncounterResolved,
        verifyUpdated: (f) =>
          f.encounters.some((e) => {
            try {
              return e.id === 'enc-1' && e.resolved === true;
            } catch {
              return false;
            }
          }) && f.stairsUnlocked === true,
      },
      {
        name: 'markShrineClaimed',
        key: 'shrines',
        id: 'shrine-1',
        fn: markShrineClaimed,
        verifyUpdated: (f) =>
          f.shrines.some((s) => {
            try {
              return s.id === 'shrine-1' && s.claimed === true;
            } catch {
              return false;
            }
          }),
      },
      {
        name: 'markSanctuaryUsed',
        key: 'sanctuaries',
        id: 'sanc-1',
        fn: markSanctuaryUsed,
        verifyUpdated: (f) =>
          (f.sanctuaries ?? []).some((s) => {
            try {
              return s.id === 'sanc-1' && s.used === true;
            } catch {
              return false;
            }
          }),
      },
      {
        name: 'markVaultOpened',
        key: 'vaults',
        id: 'vault-1',
        fn: markVaultOpened,
        verifyUpdated: (f) =>
          (f.vaults ?? []).some((v) => {
            try {
              return v.id === 'vault-1' && v.opened === true;
            } catch {
              return false;
            }
          }),
      },
      {
        name: 'markAltarUsed',
        key: 'altars',
        id: 'altar-1',
        fn: markAltarUsed,
        verifyUpdated: (f) =>
          (f.altars ?? []).some((a) => {
            try {
              return a.id === 'altar-1' && a.used === true;
            } catch {
              return false;
            }
          }),
      },
      {
        name: 'markEliteTrialResolved',
        key: 'eliteTrials',
        id: 'trial-1',
        fn: markEliteTrialResolved,
        verifyUpdated: (f) =>
          (f.eliteTrials ?? []).some((t) => {
            try {
              return t.id === 'trial-1' && t.resolved === true;
            } catch {
              return false;
            }
          }),
      },
      {
        name: 'markSecretRoomClaimed',
        key: 'secretRooms',
        id: 'secret-1',
        fn: markSecretRoomClaimed,
        verifyUpdated: (f) =>
          (f.secretRooms ?? []).some((s) => {
            try {
              return s.id === 'secret-1' && s.claimed === true;
            } catch {
              return false;
            }
          }),
      },
      {
        name: 'markTrapTriggered',
        key: 'traps',
        id: 'trap-1',
        fn: markTrapTriggered,
        verifyUpdated: (f) =>
          (f.traps ?? []).some((t) => {
            try {
              return t.id === 'trap-1' && t.triggered === true && t.visible === true;
            } catch {
              return false;
            }
          }),
      },
      {
        name: 'markTrapDisarmed',
        key: 'traps',
        id: 'trap-1',
        fn: markTrapDisarmed,
        verifyUpdated: (f) =>
          (f.traps ?? []).some((t) => {
            try {
              return t.id === 'trap-1' && t.disarmed === true && t.visible === true;
            } catch {
              return false;
            }
          }),
      },
    ];

    const revokedFloorPair = Proxy.revocable(base, {});
    revokedFloorPair.revoke();

    for (const tc of markCases) {
      // Positive baseline
      expect(tc.verifyUpdated(tc.fn(base, tc.id)), `${tc.name} baseline`).toBe(true);

      // 1. Revoked floor Proxy
      expect(() => tc.fn(revokedFloorPair.proxy, tc.id), `${tc.name} revoked floor`).not.toThrow();
      expect(tc.fn(revokedFloorPair.proxy, tc.id)).toBe(revokedFloorPair.proxy);

      // 2. Throwing getter on the helper's own list property
      const throwingList = withThrowingProp(base, tc.key);
      expect(() => tc.fn(throwingList, tc.id), `${tc.name} throwing floor.${tc.key}`).not.toThrow();
      expect(tc.fn(throwingList, tc.id)).toBe(throwingList);

      // 3. Revoked Proxy sub-array
      const revokedSubPair = Proxy.revocable<unknown[]>([], {});
      revokedSubPair.revoke();
      const withRevokedSub = asFloor({ ...base, [tc.key]: revokedSubPair.proxy });
      expect(() => tc.fn(withRevokedSub, tc.id), `${tc.name} revoked sub-array`).not.toThrow();
      expect(tc.fn(withRevokedSub, tc.id)).toBe(withRevokedSub);

      // 4. Throwing unrelated floor property during clone (guards raw { ...floor } spread)
      const throwingClone = withThrowingProp(base, 'rooms');
      expect(() => tc.fn(throwingClone, tc.id), `${tc.name} throwing clone spread`).not.toThrow();
      expect(tc.fn(throwingClone, tc.id)).toBe(throwingClone);

      // 5. Hostile element with throwing .id before valid target element
      const hostileElem = {
        get id(): string {
          throw new Error(`boom-${tc.name}-elem-id`);
        },
      };
      const origArr = base[tc.key] as readonly unknown[];
      const withHostileElem = asFloor({
        ...base,
        [tc.key]: [hostileElem, ...origArr],
      });
      let updated: DungeonFloor | undefined;
      expect(() => {
        updated = tc.fn(withHostileElem, tc.id);
      }, `${tc.name} hostile element`).not.toThrow();
      expect(updated !== undefined && tc.verifyUpdated(updated)).toBe(true);
    }

    // 6. markEncounterResolved with throwing floor.stairsUnlocked fails closed
    const throwingStairs = withThrowingProp(base, 'stairsUnlocked');
    expect(() => markEncounterResolved(throwingStairs, 'enc-1')).not.toThrow();
    expect(markEncounterResolved(throwingStairs, 'enc-1')).toBe(throwingStairs);
  });

  it('[P2][Defect 5] residual proxy and secondary-read guards in alertEncountersNear, findPath, revealSecretRoom, and advanceEncounters', () => {
    const base = makeFloorFromAscii(arenaRows, { x: 1, y: 2 }, {
      traps: [
        {
          id: 'trap-mid',
          pos: { x: 3, y: 2 },
          kind: 'spike_plate',
          triggered: false,
          disarmed: false,
          visible: true,
        },
      ],
      encounters: [
        makeEncounter({ id: 'enc-a', pos: { x: 4, y: 2 }, aiState: 'idle' }),
        makeEncounter({ id: 'enc-b', pos: { x: 5, y: 2 }, aiState: 'chasing' }),
      ],
    });

    // A. alertEncountersNear: Proxy encounters throwing on 2nd .length read, throwing enc getters, throwing options
    let alertLenReads = 0;
    const singleLenEncounters = new Proxy(
      [makeEncounter({ id: 'enc-wake', pos: { x: 4, y: 2 }, aiState: 'idle' })],
      {
        get(target, prop, receiver) {
          if (prop === 'length') {
            alertLenReads += 1;
            if (alertLenReads >= 2) {
              throw new Error('boom-encounters-length-read-2');
            }
          }
          return Reflect.get(target, prop, receiver);
        },
      },
    );
    let alertSingleLenRes: ReturnType<typeof alertEncountersNear> | undefined;
    expect(() => {
      alertSingleLenRes = alertEncountersNear(
        asFloor({ ...base, encounters: singleLenEncounters }),
        { x: 2, y: 2 },
        5,
      );
    }).not.toThrow();
    expect(alertLenReads).toBe(1);
    expect(alertSingleLenRes?.alertedIds).toEqual(['enc-wake']);

    const throwingAlertOpts = {
      get maxWalkDistance(): number {
        throw new Error('boom-opt-maxWalk');
      },
    };
    expect(() =>
      alertEncountersNear(base, { x: 2, y: 2 }, 5, throwingAlertOpts),
    ).not.toThrow();
    expect(alertEncountersNear(base, { x: 2, y: 2 }, 5, throwingAlertOpts).alertedIds).toEqual([]);

    const throwingEncElem = {
      get id(): string {
        throw new Error('boom-alert-enc-id');
      },
    };
    expect(() =>
      alertEncountersNear(
        asFloor({
          ...base,
          encounters: [
            throwingEncElem,
            makeEncounter({ id: 'enc-wake-2', pos: { x: 4, y: 2 }, aiState: 'idle' }),
          ],
        }),
        { x: 2, y: 2 },
        5,
      ),
    ).not.toThrow();

    // B. findPath: throwing options getters & throwing encounter element getters (start===goal & start!==goal)
    const throwingPathOpts = {
      get avoidEncounters(): boolean {
        throw new Error('boom-opt-avoidEncounters');
      },
    };
    expect(() =>
      findPath(base, { x: 1, y: 2 }, { x: 5, y: 2 }, throwingPathOpts),
    ).not.toThrow();
    expect(findPath(base, { x: 1, y: 2 }, { x: 5, y: 2 }, throwingPathOpts)).toBeNull();

    const hostilePathEnc = {
      id: 'enc-bad-grace',
      resolved: false,
      pos: { x: 3, y: 1 },
      get disengageGraceSteps(): number {
        throw new Error('boom-enc-grace');
      },
    };
    const pathFloorWithHostile = asFloor({
      ...base,
      encounters: [throwingEncElem, hostilePathEnc],
    });
    expect(() =>
      findPath(pathFloorWithHostile, { x: 1, y: 2 }, { x: 5, y: 2 }, {
        avoidEncounters: true,
        allowDisengagedPassThrough: true,
      }),
    ).not.toThrow();
    expect(() =>
      findPath(pathFloorWithHostile, { x: 3, y: 1 }, { x: 3, y: 1 }, {
        avoidEncounters: true,
        allowDisengagedPassThrough: true,
      }),
    ).not.toThrow();

    // C. revealSecretRoom: throwing element before valid room & id snapshotted once (no secondary read)
    const secretRows = [
      '#######',
      '#..#..#',
      '#..#..#',
      '#######',
    ] as const;
    let secretIdReads = 0;
    const trackedSecret: Record<string, unknown> = {
      crackedWallPos: { x: 3, y: 1 },
      pos: { x: 5, y: 1 },
      chamberTiles: [{ x: 4, y: 1 }, { x: 5, y: 1 }],
      kind: 'relic_cache',
      revealed: false,
      claimed: false,
    };
    Object.defineProperty(trackedSecret, 'id', {
      configurable: true,
      enumerable: true,
      get(): string {
        secretIdReads += 1;
        if (secretIdReads >= 2) {
          throw new Error('unexpected second read of secretRoom.id');
        }
        return 'secret-once';
      },
    });
    const secretFloor = makeFloorFromAscii(secretRows, { x: 1, y: 1 }, {
      secretRooms: [
        {
          get id(): string {
            throw new Error('boom-secret-0-id');
          },
        } as unknown as SecretRoomNode,
        trackedSecret as unknown as SecretRoomNode,
      ],
    });
    let revealRes: ReturnType<typeof revealSecretRoom> | undefined;
    expect(() => {
      revealRes = revealSecretRoom(secretFloor, 'secret-once');
    }).not.toThrow();
    expect(revealRes?.revealed).toBe(true);
    expect(revealRes?.secretRoomId).toBe('secret-once');
    expect(secretIdReads).toBe(1);

    // D. advanceEncounters: floor.traps read at most once across Pass 2 + findPathInternal,
    //    plus Proxy floor.visible throwing on [idx] and Proxy encounters throwing on [i]/slice
    let trapsReads = 0;
    const singleReadTrapsFloorObj: Record<string, unknown> = { ...base };
    Object.defineProperty(singleReadTrapsFloorObj, 'traps', {
      configurable: true,
      enumerable: true,
      get(): unknown {
        trapsReads += 1;
        if (trapsReads >= 2) {
          throw new Error('unexpected second read of floor.traps');
        }
        return base.traps;
      },
    });
    let advTrapsRes: ReturnType<typeof advanceEncounters> | undefined;
    expect(() => {
      advTrapsRes = advanceEncounters(asFloor(singleReadTrapsFloorObj));
    }).not.toThrow();
    const advBaseline = advanceEncounters(base);
    expect(trapsReads).toBe(1);
    expect(advTrapsRes?.movedEncounters).toEqual(advBaseline.movedEncounters);
    expect(advTrapsRes?.movedEncounters.length).toBeGreaterThanOrEqual(1);

    const throwingVisibleIdx = new Proxy(base.visible.slice(), {
      get(target, prop, receiver) {
        if (prop === String(2 * base.width + 4)) {
          throw new Error('boom-visible-idx');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(() =>
      advanceEncounters(asFloor({ ...base, visible: throwingVisibleIdx })),
    ).not.toThrow();

    const throwingSliceEncounters = new Proxy(base.encounters.slice(), {
      get(target, prop, receiver) {
        if (prop === '0') {
          throw new Error('boom-adv-enc-0');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(() =>
      advanceEncounters(asFloor({ ...base, encounters: throwingSliceEncounters })),
    ).not.toThrow();
  });
});
