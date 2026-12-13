import { describe, expect, it } from 'vitest';
import {
  STELE_BRAZIER_ALERT_RADIUS,
  STELE_BRAZIER_LIGHT_RADIUS,
  advanceEncounters,
  alertEncountersNear,
  computeVisible,
  igniteSteleBrazier,
  markVaultOpened,
  movePlayer,
} from '../src/sim/dungeon';
import type {
  DungeonFloor,
  EncounterNode,
  Point,
  Room,
  SteleBrazierNode,
  TileKind,
  VaultNode,
} from '../src/sim/dungeon';

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function makeEncounter(
  overrides: Partial<EncounterNode> & { readonly id: string; readonly pos: Point },
): EncounterNode {
  return {
    id: overrides.id,
    speciesId: overrides.speciesId ?? 'corrode_moss',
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
  overrides: {
    readonly floorIndex?: number;
    readonly visionRadius?: number;
    readonly rooms?: readonly Room[];
    readonly encounters?: readonly EncounterNode[];
    readonly vaults?: readonly VaultNode[];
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

  const visionRadius = overrides.visionRadius ?? 5;
  const visible = computeVisible(width, height, tiles, playerPos, visionRadius);
  const explored = visible.slice();
  const rooms: readonly Room[] = overrides.rooms ?? [
    {
      id: 0,
      x: 1,
      y: 1,
      width: Math.max(1, width - 2),
      height: Math.max(1, height - 2),
      center: { x: Math.floor(width / 2), y: Math.floor(height / 2) },
      kind: 'vault',
    },
  ];

  return {
    width,
    height,
    floorIndex: overrides.floorIndex ?? 2,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms,
    playerPos,
    stairsPos,
    encounters: overrides.encounters ?? [],
    shrines: [],
    ...(overrides.vaults !== undefined ? { vaults: overrides.vaults } : {}),
    visionRadius,
    visible,
    explored,
  };
}

function findEncounter(
  floor: DungeonFloor,
  id: string,
): EncounterNode | undefined {
  return floor.encounters.find((e) => e.id === id);
}

describe('[WORLD-AUD-7.1][P1] alertEncountersNear preserves 1-turn blind-corner telegraph guard', () => {
  it('Vault opening + alertEncountersNear + advanceEncounters with adjacent (manhattan=1) idle enemy behind pillar preserves 1-turn telegraph and engages only on the NEXT turn if player stays adjacent', () => {
    // Pillar at (2, 1) hides idle enemy at (3, 1) from player starting at (1, 1) (visionRadius=2).
    // Vault sits at (2, 2). Player steps right/down onto (2, 2), exposing idle enemy at (3, 2) or (2, 1) at dist=1.
    // Layout:
    //   0123456789
    // 0 ##########
    // 1 #.#......#   <- player starts at (1, 1); pillar wall at (2, 1)
    // 2 #..$....>#   <- Vault at (3, 2); adjacent idle enemy at (3, 1) (manhattan=1 to (3,2)!)
    // 3 #........#      plus non-adjacent idle sentinel at (6, 2) (manhattan=3 to (3,2))
    // 4 ##########
    const vaultPos: Point = { x: 3, y: 2 };
    const startFloor = deepFreeze(
      makeSyntheticFloor(
        [
          '##########',
          '#.#......#',
          '#........#',
          '#.......>#',
          '##########',
        ],
        { x: 2, y: 2 },
        {
          visionRadius: 4,
          vaults: [
            {
              id: 'vault_pillar_0',
              pos: vaultPos,
              opened: false,
              alertRadius: 9,
            },
          ],
          encounters: [
            // Hidden behind pillar at (2,1) before player steps right onto vault (3,2);
            // once player stands at vault (3,2), manhattan((3,1), (3,2)) === 1!
            makeEncounter({
              id: 'enc_adj_behind_pillar',
              pos: { x: 3, y: 1 },
              aiState: 'idle',
              aggroRadius: 6,
            }),
            // Non-adjacent sentinel within alertRadius (manhattan === 3) -> MUST alert immediately
            makeEncounter({
              id: 'enc_far_guard',
              pos: { x: 6, y: 2 },
              aiState: 'idle',
              aggroRadius: 2,
            }),
          ],
        },
      ),
    );

    // Precondition: pillar (2,1) hides enc_adj_behind_pillar at (3,1) from (2,2) or enemy starts idle
    expect(findEncounter(startFloor, 'enc_adj_behind_pillar')?.aiState).toBe('idle');

    // Step 1: Player steps right onto unopened Vault at (3, 2)
    const moveRes = movePlayer(startFloor, 'right');
    expect(moveRes.moved).toBe(true);
    expect(moveRes.outcome).toBe('vault');
    expect(moveRes.vaultId).toBe('vault_pillar_0');
    expect(moveRes.floor.playerPos).toEqual(vaultPos);

    // Step 2: Open Vault and plunder (markVaultOpened + alertEncountersNear)
    const openedFloor = deepFreeze(markVaultOpened(moveRes.floor, 'vault_pillar_0'));
    const alertRes = alertEncountersNear(openedFloor, vaultPos, 9);

    // Non-adjacent guard at manhattan=3 MUST be alerted; adjacent idle enemy at manhattan=1 MUST NOT be flipped early!
    expect(alertRes.alertedIds).toEqual(['enc_far_guard']);
    expect(findEncounter(alertRes.floor, 'enc_adj_behind_pillar')?.aiState).toBe('idle');
    expect(findEncounter(alertRes.floor, 'enc_far_guard')?.aiState).toBe('chasing');

    // Step 3: Immediate advanceEncounters on the same turn MUST NOT trigger 0-telegraph ambush!
    // Instead Pass 2 wakes enc_adj_behind_pillar to 'chasing' in place (1-turn telegraph),
    // while enc_far_guard advances 1 tile toward the player.
    const sameTurnAdv = advanceEncounters(deepFreeze(alertRes.floor));
    expect(sameTurnAdv.triggeredEncounterId).toBeUndefined();
    const adjAfterTurn0 = findEncounter(sameTurnAdv.floor, 'enc_adj_behind_pillar');
    expect(adjAfterTurn0?.aiState).toBe('chasing');
    expect(adjAfterTurn0?.pos).toEqual({ x: 3, y: 1 });
    expect(sameTurnAdv.movedEncounters.map((m) => m.encounterId)).toEqual(['enc_far_guard']);
    expect(findEncounter(sameTurnAdv.floor, 'enc_far_guard')?.pos).toEqual({ x: 5, y: 2 });

    // Step 4a: If player stays put on the NEXT turn, the now-telegraphed adjacent enemy engages cleanly
    const nextTurnStay = advanceEncounters(deepFreeze(sameTurnAdv.floor));
    expect(nextTurnStay.triggeredEncounterId).toBe('enc_adj_behind_pillar');
    expect(nextTurnStay.movedEncounters).toEqual([]);

    // Step 4b: If player uses the 1-turn telegraph to retreat down to (3, 3) (dist=2),
    // combat is avoided on that turn and the alerted enemies pursue cleanly!
    const retreatMove = movePlayer(deepFreeze(sameTurnAdv.floor), 'down');
    expect(retreatMove.moved).toBe(true);
    expect(retreatMove.floor.playerPos).toEqual({ x: 3, y: 3 });
    const afterRetreatAdv = advanceEncounters(deepFreeze(retreatMove.floor));
    expect(afterRetreatAdv.triggeredEncounterId).toBeUndefined();
    expect(findEncounter(afterRetreatAdv.floor, 'enc_adj_behind_pillar')?.pos).toEqual({
      x: 3,
      y: 2,
    });
  });

  it('still alerts all non-adjacent (manhattan >= 2) idle enemies within alertRadius, leaves already-chasing adjacent enemies intact, and enforces the telegraph guard even with includeBoss or Infinity walk cap', () => {
    const vaultPos: Point = { x: 2, y: 2 };
    const floor = deepFreeze(
      makeSyntheticFloor(
        [
          '##############',
          '#............#',
          '#............#',
          '#...........>#',
          '##############',
        ],
        vaultPos,
        {
          visionRadius: 4,
          vaults: [{ id: 'v_multi', pos: vaultPos, opened: true, alertRadius: 9 }],
          encounters: [
            // Adjacent idle (manhattan=1) -> skipped by telegraph guard
            makeEncounter({ id: 'enc_adj_idle', pos: { x: 3, y: 2 }, aiState: 'idle' }),
            // Adjacent idle boss (manhattan=1) -> skipped even when includeBoss: true
            makeEncounter({
              id: 'enc_adj_boss',
              pos: { x: 2, y: 1 },
              tier: 'boss',
              aiState: 'idle',
            }),
            // Adjacent already-chasing (manhattan=1) -> untouched ('chasing'), not in alertedIds
            makeEncounter({ id: 'enc_adj_chasing', pos: { x: 1, y: 2 }, aiState: 'chasing' }),
            // Exact non-adjacent boundary (manhattan=2) -> ALERTED
            makeEncounter({ id: 'enc_dist2_idle', pos: { x: 4, y: 2 }, aiState: 'idle' }),
            // Mid-range sentinel (manhattan=6) -> ALERTED
            makeEncounter({ id: 'enc_dist6_idle', pos: { x: 8, y: 2 }, aiState: 'idle' }),
            // Exact alertRadius boundary (manhattan=9) -> ALERTED
            makeEncounter({ id: 'enc_dist9_idle', pos: { x: 11, y: 2 }, aiState: 'idle' }),
            // Out of alertRadius (manhattan=10) -> stays idle
            makeEncounter({ id: 'enc_dist10_idle', pos: { x: 12, y: 2 }, aiState: 'idle' }),
          ],
        },
      ),
    );

    const res = alertEncountersNear(floor, vaultPos, 9);
    expect(res.alertedIds).toEqual(['enc_dist2_idle', 'enc_dist6_idle', 'enc_dist9_idle']);
    expect(findEncounter(res.floor, 'enc_adj_idle')?.aiState).toBe('idle');
    expect(findEncounter(res.floor, 'enc_adj_boss')?.aiState).toBe('idle');
    expect(findEncounter(res.floor, 'enc_adj_chasing')?.aiState).toBe('chasing');
    expect(findEncounter(res.floor, 'enc_dist2_idle')?.aiState).toBe('chasing');
    expect(findEncounter(res.floor, 'enc_dist6_idle')?.aiState).toBe('chasing');
    expect(findEncounter(res.floor, 'enc_dist9_idle')?.aiState).toBe('chasing');
    expect(findEncounter(res.floor, 'enc_dist10_idle')?.aiState).toBe('idle');

    // Even with includeBoss: true and maxWalkDistance: Infinity, manhattan <= 1 telegraph guard MUST hold
    const resBossNoBfs = alertEncountersNear(floor, vaultPos, 9, {
      includeBoss: true,
      maxWalkDistance: Number.POSITIVE_INFINITY,
    });
    expect(resBossNoBfs.alertedIds).toEqual([
      'enc_dist2_idle',
      'enc_dist6_idle',
      'enc_dist9_idle',
    ]);
    expect(findEncounter(resBossNoBfs.floor, 'enc_adj_boss')?.aiState).toBe('idle');
    expect(findEncounter(resBossNoBfs.floor, 'enc_adj_idle')?.aiState).toBe('idle');

    // Already-chasing adjacent enemy is unaffected and still engages immediately on advanceEncounters
    const advWithChasing = advanceEncounters(deepFreeze(res.floor));
    expect(advWithChasing.triggeredEncounterId).toBe('enc_adj_chasing');
  });

  it('guards against playerPos (NOT origin) when origin !== playerPos, and handles same-tile (manhattan=0) cleanly', () => {
    // playerPos at (2, 2), alert origin at (5, 2):
    // - enc_same_as_player at (2, 2): manhattan to origin=3, manhattan to player=0 -> SKIPPED
    // - enc_adj_to_player at (3, 2): manhattan to origin=2, manhattan to player=1 -> SKIPPED
    // - enc_at_origin at (5, 2): manhattan to origin=0, manhattan to player=3 -> ALERTED!
    const playerPos: Point = { x: 2, y: 2 };
    const origin: Point = { x: 5, y: 2 };
    const floor = deepFreeze(
      makeSyntheticFloor(
        [
          '##########',
          '#........#',
          '#........#',
          '#.......>#',
          '##########',
        ],
        playerPos,
        {
          encounters: [
            makeEncounter({ id: 'enc_same_as_player', pos: { x: 2, y: 2 }, aiState: 'idle' }),
            makeEncounter({ id: 'enc_adj_to_player', pos: { x: 3, y: 2 }, aiState: 'idle' }),
            makeEncounter({ id: 'enc_at_origin', pos: { x: 5, y: 2 }, aiState: 'idle' }),
          ],
        },
      ),
    );

    const res = alertEncountersNear(floor, origin, 5);
    expect(res.alertedIds).toEqual(['enc_at_origin']);
    expect(findEncounter(res.floor, 'enc_same_as_player')?.aiState).toBe('idle');
    expect(findEncounter(res.floor, 'enc_adj_to_player')?.aiState).toBe('idle');
    expect(findEncounter(res.floor, 'enc_at_origin')?.aiState).toBe('chasing');

    // radius=0 / maxWalkDistance=0 still works cleanly when origin is >= 2 tiles from playerPos
    const resZero = alertEncountersNear(floor, origin, 0, { maxWalkDistance: 0 });
    expect(resZero.alertedIds).toEqual(['enc_at_origin']);

    // When the only in-radius encounters are at manhattan <= 1 from playerPos, returns identical floor ref (no allocation)
    const onlyCloseFloor = deepFreeze(
      makeSyntheticFloor(
        [
          '########',
          '#......#',
          '#.....>#',
          '########',
        ],
        { x: 2, y: 1 },
        {
          encounters: [
            makeEncounter({ id: 'enc_same_tile', pos: { x: 2, y: 1 }, aiState: 'idle' }),
            makeEncounter({ id: 'enc_adj_tile', pos: { x: 3, y: 1 }, aiState: 'idle' }),
          ],
        },
      ),
    );
    const noopRes = alertEncountersNear(onlyCloseFloor, { x: 2, y: 1 }, 9);
    expect(noopRes.alertedIds).toEqual([]);
    expect(noopRes.floor).toBe(onlyCloseFloor);
  });

  it('degrades safely on malformed/out-of-bounds floor.playerPos and enforces single-snapshot getter immunity', () => {
    const origin: Point = { x: 2, y: 2 };
    const base = makeSyntheticFloor(
      [
        '##########',
        '#........#',
        '#........#',
        '#.......>#',
        '##########',
      ],
      origin,
      {
        encounters: [
          makeEncounter({ id: 'enc_near', pos: { x: 3, y: 2 }, aiState: 'idle' }),
          makeEncounter({ id: 'enc_far', pos: { x: 6, y: 2 }, aiState: 'idle' }),
        ],
      },
    );

    const malformedPlayerPositions: readonly unknown[] = [
      undefined,
      null,
      42,
      [2, 2],
      { x: -1, y: 2 },
      { x: base.width, y: 2 },
      { x: 2, y: -1 },
      { x: 2, y: base.height },
      { x: 2.5, y: 2 },
      { x: Number.NaN, y: 2 },
      { x: Number.POSITIVE_INFINITY, y: 2 },
      { x: '2', y: 2 },
    ];

    for (const badPlayerPos of malformedPlayerPositions) {
      const floorWithBadPlayer = deepFreeze({
        ...base,
        playerPos: badPlayerPos as Point,
      });
      const res = alertEncountersNear(floorWithBadPlayer, origin, 9);
      // Must not crash; with invalid playerPos the proximity guard degrades off and valid encounters still alert
      expect(res.alertedIds).toEqual(['enc_near', 'enc_far']);
    }

    // Single-snapshot TOCTOU immunity on floor.playerPos getter:
    // 1) When only adjacent encounters are in range, alertEncountersNear returns the input
    //    floor directly with strictly 1 read of floor.playerPos across multiple loop iterations.
    let onlyNearReads = 0;
    const toctouOnlyNearBase = makeSyntheticFloor(
      [
        '##########',
        '#........#',
        '#........#',
        '#.......>#',
        '##########',
      ],
      origin,
      {
        encounters: [
          makeEncounter({ id: 'enc_adj_east', pos: { x: 3, y: 2 }, aiState: 'idle' }),
          makeEncounter({ id: 'enc_adj_north', pos: { x: 2, y: 1 }, aiState: 'idle' }),
        ],
      },
    );
    const toctouOnlyNear: DungeonFloor = { ...toctouOnlyNearBase };
    Object.defineProperty(toctouOnlyNear, 'playerPos', {
      enumerable: true,
      configurable: true,
      get(): Point {
        onlyNearReads += 1;
        return onlyNearReads === 1 ? { x: 2, y: 2 } : { x: 8, y: 2 };
      },
    });
    const onlyNearRes = alertEncountersNear(toctouOnlyNear, origin, 9);
    expect(onlyNearReads).toBe(1);
    expect(onlyNearRes.alertedIds).toEqual([]);
    expect(onlyNearRes.floor).toBe(toctouOnlyNear);

    // 2) Even with mixed adjacent + far encounters and flipping playerPos/x/y getters,
    //    ALL loop iterations honor the single initial snapshot (2, 2) without re-reading x/y!
    let mixedPosReads = 0;
    let xReads = 0;
    let yReads = 0;
    const flippingPoint = {} as Point;
    Object.defineProperty(flippingPoint, 'x', {
      enumerable: true,
      configurable: true,
      get(): number {
        xReads += 1;
        return xReads === 1 ? 2 : 8;
      },
    });
    Object.defineProperty(flippingPoint, 'y', {
      enumerable: true,
      configurable: true,
      get(): number {
        yReads += 1;
        return yReads === 1 ? 2 : 2;
      },
    });
    const toctouMixed: DungeonFloor = {
      ...base,
      encounters: [
        makeEncounter({ id: 'enc_near', pos: { x: 3, y: 2 }, aiState: 'idle' }),
        makeEncounter({ id: 'enc_near_2', pos: { x: 2, y: 1 }, aiState: 'idle' }),
        makeEncounter({ id: 'enc_far', pos: { x: 6, y: 2 }, aiState: 'idle' }),
      ],
    };
    Object.defineProperty(toctouMixed, 'playerPos', {
      enumerable: true,
      configurable: true,
      get(): Point {
        mixedPosReads += 1;
        return mixedPosReads === 1 ? flippingPoint : { x: 8, y: 2 };
      },
    });
    const toctouRes = alertEncountersNear(toctouMixed, origin, 9);
    expect(xReads).toBe(1);
    expect(yReads).toBe(1);
    expect(toctouRes.alertedIds).toEqual(['enc_far']);
    expect(findEncounter(toctouRes.floor, 'enc_near')?.aiState).toBe('idle');
    expect(findEncounter(toctouRes.floor, 'enc_near_2')?.aiState).toBe('idle');
    expect(findEncounter(toctouRes.floor, 'enc_far')?.aiState).toBe('chasing');

    // Negative zero (-0) coordinates behave identically to +0
    const negZeroFloor = deepFreeze(
      makeSyntheticFloor(
        [
          '########',
          '.......#',
          '#.....>#',
          '########',
        ],
        { x: -0, y: 1 },
        {
          encounters: [
            makeEncounter({ id: 'enc_adj_zero', pos: { x: 1, y: 1 }, aiState: 'idle' }),
            makeEncounter({ id: 'enc_dist2_zero', pos: { x: 2, y: 1 }, aiState: 'idle' }),
          ],
        },
      ),
    );
    const negZeroRes = alertEncountersNear(negZeroFloor, { x: -0, y: 1 }, 5);
    expect(negZeroRes.alertedIds).toEqual(['enc_dist2_zero']);
  });

  it('maintains pure immutability, strict determinism, and 1:1 parity with igniteSteleBrazier on adjacent dist=1 idle encounters', () => {
    const floor = deepFreeze(
      makeSyntheticFloor(
        [
          '############',
          '#..........#',
          '#..........#',
          '#.........>#',
          '############',
        ],
        { x: 3, y: 2 },
        {
          floorIndex: 2,
          visionRadius: 5,
          encounters: [
            makeEncounter({ id: 'enc_adj_idle', pos: { x: 4, y: 2 }, aiState: 'idle' }),
            makeEncounter({ id: 'enc_mid_idle', pos: { x: 7, y: 2 }, aiState: 'idle' }),
            makeEncounter({ id: 'enc_out_of_range', pos: { x: 10, y: 1 }, aiState: 'idle' }),
          ],
        },
      ),
    );

    const braziers: readonly SteleBrazierNode[] = deepFreeze([
      {
        id: 'stele_brazier_f2_0',
        pos: { x: 3, y: 2 },
        roomId: 0,
        state: 'unlit',
        turnsRemaining: 0,
        lightRadius: STELE_BRAZIER_LIGHT_RADIUS,
        alertRadius: STELE_BRAZIER_ALERT_RADIUS,
      },
    ]);

    const runA = alertEncountersNear(floor, { x: 3, y: 2 }, STELE_BRAZIER_ALERT_RADIUS);
    const runB = alertEncountersNear(floor, { x: 3, y: 2 }, STELE_BRAZIER_ALERT_RADIUS);
    expect(runA).toEqual(runB);
    expect(runA.alertedIds).toEqual(['enc_mid_idle']);

    // Input floor remains completely unmutated
    expect(findEncounter(floor, 'enc_adj_idle')?.aiState).toBe('idle');
    expect(findEncounter(floor, 'enc_mid_idle')?.aiState).toBe('idle');

    // Exact 1:1 parity with 2F igniteSteleBrazier alert semantics
    const brazierRes = igniteSteleBrazier(floor, braziers, { x: 3, y: 2 });
    expect(brazierRes.ignitedId).toBe('stele_brazier_f2_0');
    expect(runA.alertedIds).toEqual(brazierRes.alertedIds);
    expect(runA.floor.encounters).toEqual(brazierRes.floor.encounters);
  });
});
